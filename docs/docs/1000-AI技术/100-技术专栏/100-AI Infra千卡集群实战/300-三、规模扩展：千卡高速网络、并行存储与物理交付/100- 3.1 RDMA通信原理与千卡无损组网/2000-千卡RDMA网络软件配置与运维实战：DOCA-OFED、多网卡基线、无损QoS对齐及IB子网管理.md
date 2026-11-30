---
slug: "/ai/thousand-gpu-cluster/rdma-software-configuration-qos-and-subnet-ops-practice"
title: "11 | 千卡RDMA网络软件配置与运维实战：DOCA-OFED、多网卡基线、无损QoS对齐及IB子网管理"
hide_title: true
keywords:
  - 千卡集群实战
  - Ubuntu 26.04 LTS
  - DOCA-OFED
  - VPI模式切换
  - mlxconfig
  - systemd.link
  - Netplan多网卡配置
  - ARP串扰防护
  - ibv_devinfo
  - mlxlink
  - perftest压测
  - RoCEv2无损调优
  - mlnx_qos
  - DCQCN
  - NCCL网络参数
  - OpenSM
  - NVIDIA UFM
  - PKey分区隔离
  - SHARP网内计算
description: "物理交换机与光纤上架连通后，驱动漂移、多网卡错轨串扰、端网QoS失配及子网管理缺位仍会导致千卡通信丢包降速。基于Ubuntu 26.04贯通DOCA-OFED部署、四平面编址、链路验收、RoCEv2无损对齐及IB子网运维。"
toc_max_heading_level: 3
last_update:
  date: "2026-11-30"
---

## 物理交付后的五阶段软件交付全景

![千卡RDMA网络软件配置与运维实战全景：串联Ubuntu 26.04 DOCA-OFED锁版与VPI初始化、四平面八轨多网卡防串扰基线、双通道与perftest线速验收、RoCEv2无损QoS对齐及IB子网管理与SHARP加速](<assets/千卡RDMA网络软件配置与运维实战：DOCA-OFED、多网卡基线、无损QoS对齐及IB子网管理/image.webp>)

理解了[RDMA通信原理与千卡无损网络架构](/ai/thousand-gpu-cluster/rdma-principles-and-lossless-network-architecture)后，当机房完成服务器物理上架、交换机连线与光纤布放并交付裸金属节点，真正的软件工程主战场才刚刚拉开帷幕。

在生产现场，绝大多数“单卡正常、跨机通信炸裂”的故障并非硬件损坏，而是软件层未按严格顺序收口所致：驱动版本漂移、重启后八轨网卡名错乱、多网口同子网`ARP`串扰、宿主机`DSCP`标记与交换机无损队列失配，或是`InfiniBand`子网管理器乱起多实例抢主。建议统一以**`Ubuntu 26.04 LTS`**裸金属节点为基线，严格遵循以下**五阶段软件交付流水线**完成全网落地：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 520, "nodeSpacing": 14, "rankSpacing": 20, "padding": 14}}}%%
flowchart LR
    S1["驱动与模式初始化<br/>DOCA-OFED 锁版<br/>VPI 切模式 · 核固件"] ==> S2["多网卡平面基线<br/>systemd.link 固名<br/>Netplan · 防 ARP 串扰"] ==> S3["自检与线速验收<br/>uverbs / GID 核判<br/>光衰拓扑 · perftest"]
    S3 ==>|"RoCEv2 集群"| S4["RoCEv2 无损对齐<br/>mlnx_qos / ToS / ECN<br/>NCCL 参数 · 计数器排障"]
    S3 ==>|"InfiniBand 集群"| S5["IB 子网与加速运维<br/>OpenSM / UFM 高可用<br/>PKey 分区 · SHARP 归约"]
```

:::tip 阅读导航
前三个阶段（驱动部署、多网卡基线、自检与基准验收）为**`RoCEv2`与`InfiniBand`通用流程**；完成单口线速验收后，再按所在集群实际路线分别落地后两个专属运维章节即可。
:::

## 驱动部署、VPI模式切换与固件对齐

### 安装DOCA-OFED栈并锁定版本

生产集群统一部署已全面接替旧版`MLNX_OFED`的官方**`NVIDIA DOCA-OFED`**软件栈，一次配齐`mlx5`高速内核驱动、`DMA-BUF / nvidia-peermem`桥接及全套固件、光模块与基准压测工具。`Ubuntu 26.04 LTS`提供按内核分支预匹配的官方仓库，无需耗时源码编译：

```bash
# 1. 核验操作系统内核与 PCIe 总线识别到的全部高速 RDMA 网卡
lsb_release -ds && uname -r
lspci | grep -iE "Mellanox|Infiniband|ConnectX"

# 2. 添加 Canonical 与 NVIDIA 联合维护的 DOCA 稳定源（离线机房改为指向内网 doca-host 仓库）
sudo apt-get update
sudo apt-get install -y software-properties-common linux-headers-$(uname -r) dkms
sudo add-apt-repository -y ppa:canonical-nvidia/doca-stable && sudo apt-get update

# 3. 安装 DOCA-OFED 核心栈及诊断、固件、拓扑探测与压测套件，并锁死版本防止自动升级漂移
sudo apt-get install -y doca-ofed-generic infiniband-diags perftest mstflint mlnx-tools lldpd
sudo apt-mark hold doca-ofed-generic
sudo reboot

# 4. 重启后确认已加载 DOCA-OFED 驱动（非系统旧版 Inbox）并启用 LLDP 链路发现守护进程
modinfo mlx5_core | grep -E "^filename|^version"
sudo systemctl enable --now lldpd
```

### VPI链路模式切换与全集群固件核查

`ConnectX-6 / 7 / 8`的`VPI`型号支持在软件侧自由切换`InfiniBand`与`Ethernet (RoCE)`工作模式。若出厂默认`IB`模式的网卡接入以太网交换机后端口不亮灯，或批次交付节点的网卡固件版本参差不齐，须通过`mst`工具链统一对齐：

```bash
# 1. 启动 MST 设备映射服务并批量核查全机网卡型号（PSID）与固件版本（fw_ver）一致性
sudo mst start && sudo mst status -v
sudo mlxfwmanager --query

# 2. 查看当前链路工作模式（LINK_TYPE_P1：1=InfiniBand，2=Ethernet/RoCE）及虚拟化开关
sudo mlxconfig -d /dev/mst/mt4129_pciconf0 query | grep -E "LINK_TYPE|SRIOV_EN|NUM_OF_VFS"

# 3. 【按需执行】将 VPI 网卡切换为 RoCE 以太网模式（执行后冷重启或运行 mlxfwreset 生效）
sudo mlxconfig -d /dev/mst/mt4129_pciconf0 -y set LINK_TYPE_P1=2
```

## 多网卡槽位固名、四平面编址与防ARP串扰

驱动就绪后，在执行跨机压测与`GID`核验之前，必须先把宿主机内部十余个网口的命名、网段与内核转发行为彻底固化。否则立刻会撞上两类经典生产事故：

- **网卡名漂移错轨**：内核枚举顺序变动或升级主板`BIOS`后，原本挂在`GPU 0`同侧`PCIe Switch`下的`Rail 0`网卡突然换了名字，导致静态`IP`和轨道彻底错配；
- **多网卡`ARP`串扰（`ARP Flux`）**：若把`8`张`RoCEv2`算力网卡偷懒塞进同一个大二层子网，`Linux`默认弱主机模型会让`rail0`抢答发往`rail3`的`ARP`请求，造成交换机与网卡硬件`GID`寻址表彻底紊乱。

![八卡智算服务器后窗右侧算力网卡仓近景实拍：PCIe 4至PCIe 7四个槽位竖向整齐排列4张400Gb/s ConnectX-7单口OSFP网卡，左侧独立分隔带外IPMI管理口](<assets/千卡RDMA网络软件配置与运维实战：DOCA-OFED、多网卡基线、无损QoS对齐及IB子网管理/image-1.webp>)

### 基于systemd.link按PCIe总线固定八轨网卡名

先用`nvidia-smi topo -m`查清与`GPU 0 ~ 7`处于`PIX`就近配对的`8`张算力网卡，再用`ethtool -i <网口>`取出各自的`PCIe BDF`物理总线地址（例如`0000:1b:00.0`对应`Rail 0`），在`Ubuntu 26.04 LTS`写入`/etc/systemd/network/10-rail0.link`（其余`rail1 ~ rail7`与`stor0`同理，生产环境通过`Ansible`模板批量下发）：

```ini
# /etc/systemd/network/10-rail0.link —— 将与 GPU 0 就近配对的 PCIe 网卡永久锁定命名为 rail0
[Match]
Path=pci-0000:1b:00.0

[Link]
Name=rail0
MTUBytes=4200
```

### 编写Ubuntu 26.04四平面Netplan静态网络配置

接着创建`/etc/netplan/60-ai-cluster-fabrics.yaml`（权限收紧为`600`），一次性编排**带内双口聚合`bond0`（全机唯一默认网关）**、**独立存储网`stor0`**以及**分属`8`个独立`/24`三层网段（`10.200.<rail_id>.<node_id>/24`）的`rail0 ~ rail7`参数专网**：

```yaml
# /etc/netplan/60-ai-cluster-fabrics.yaml （以第 11 号计算节点为例，RoCEv2 三层分轨模板）
network:
  version: 2
  renderer: networkd
  ethernets:
    eno1: {}
    eno2: {}
    # 平面二：高速存储专网（开启巨型帧，仅配置发往并行存储集群的明细路由，不设默认网关）
    stor0:
      mtu: 9000
      addresses:
        - 10.210.1.11/24
      routes:
        - to: 10.210.0.0/16
          via: 10.210.1.1
    # 平面一：参数计算专网（8 轨分属 10.200.0.0/24 ~ 10.200.7.0/24 独立子网，MTU 4200 承载 4096 IB 载荷）
    rail0:
      mtu: 4200
      addresses: [10.200.0.11/24]
      routes:
        - {to: 10.200.0.0/16, via: 10.200.0.1}
    rail1:
      mtu: 4200
      addresses: [10.200.1.11/24]
      routes:
        - {to: 10.200.0.0/16, via: 10.200.1.1}
    # ... rail2 至 rail6 按 10.200.<2..6>.11/24 同理配置 ...
    rail7:
      mtu: 4200
      addresses: [10.200.7.11/24]
      routes:
        - {to: 10.200.0.0/16, via: 10.200.7.1}
  bonds:
    # 平面三：带内业务与管控网（双口 25G/100G LACP 动态聚合，承载节点唯一默认路由）
    bond0:
      interfaces: [eno1, eno2]
      mtu: 1500
      parameters:
        mode: 802.3ad
        lacp-rate: fast
        transmit-hash-policy: layer3+4
        mii-monitor-interval: 100
      addresses:
        - 172.16.10.11/24
      routes:
        - to: default
          via: 172.16.10.1
      nameservers:
        addresses: [172.16.0.53]
```

:::tip 原生InfiniBand节点的IPoIB编址说明
原生`InfiniBand`数据面依托`LID`转发，不依赖三层网关路由，但仍须为`IPoIB`控制面网口（默认数据报模式`MTU 4092`）配置静态`IP`以支撑`rdma_cm`与带外建连握手；同样须保证**仅带内`bond0`持有默认路由**，避免管控或外网流量误闯参数网。
:::

### 固化防ARP串扰内核参数并应用核验

写入`/etc/sysctl.d/90-ai-multi-nic.conf`，在内核层锁定每张网卡仅响应并通告绑定在自身接口上的`IP`地址，同时放宽多路径反向路由校验避免非对称路由误丢包：

```bash
# 1. 固化多网卡防 ARP 串扰基线与进程锁页内存无限制配额（支撑 RDMA MR 锁页注册）
cat <<'EOF' | sudo tee /etc/sysctl.d/90-ai-multi-nic.conf
net.ipv4.conf.all.arp_ignore = 2
net.ipv4.conf.default.arp_ignore = 2
net.ipv4.conf.all.arp_announce = 2
net.ipv4.conf.default.arp_announce = 2
net.ipv4.conf.all.rp_filter = 0
net.ipv4.conf.default.rp_filter = 0
EOF

cat <<'EOF' | sudo tee /etc/security/limits.d/99-rdma-memlock.conf
* soft memlock unlimited
* hard memlock unlimited
EOF

# 2. 收紧 Netplan 权限、刷新 initramfs（使 systemd.link 生效）并应用网络与内核配置
sudo chmod 600 /etc/netplan/60-ai-cluster-fabrics.yaml
sudo sysctl --system
sudo update-initramfs -u
sudo netplan apply

# 3. 核验四平面网口名称、MTU 巨型帧及分轨路由表
ip -br addr show
ip route show
```

## 双通道自检、链路体检与perftest线速验收

完成驱动与四平面编址后，即可按“**双通道底座核判 → 光衰与防错轨巡检 → `perftest`线速基准压测**”三步验货，把物理虚插、脏污光纤、降速通道和配置缺陷全部拦截在拉起千卡训练之前。

### 双通道底座、GID表与ibv_devinfo健康核判

一次性核验上一篇所述的“控制面`netdev / GID` + 数据面`/dev/infiniband/uverbs*`”双通道与协议状态：

```bash
# 1. 检查内核模块、用户态直通字符设备、锁页内存配额与 netdev 对应关系
lsmod | grep -E "ib_uverbs|ib_core|mlx5_ib|rdma_cm"
ls -l /dev/infiniband/
ulimit -l                  # 必须显示 unlimited，否则注册 MR 时报 ENOMEM
rdma link show             # 核对 mlx5_0..7 <-> rail0..7 全部处于 ACTIVE / LINK_UP

# 2. 读取第 0 号网卡硬件 GID 寻址表与协议类型（确认 RoCEv2 IPv4 索引，生产常见为 index 3）
paste <(cat /sys/class/infiniband/mlx5_0/ports/1/gids/{0..3}) \
      <(cat /sys/class/infiniband/mlx5_0/ports/1/gid_attrs/types/{0..3})

# 3. 查看端口完整协议健康信息（IB 与 RoCEv2 通用）
ibv_devinfo -d mlx5_0
```

对照下表快速核判`ibv_devinfo`健康基线：

| `ibv_devinfo`关键字段 | 原生`InfiniBand`健康基线 | `RoCEv2`健康基线 | 异常定界与处置 |
| :---: | :--- | :--- | :--- |
| **`transport`** | `InfiniBand (0)` | **`InfiniBand (0)`（正常）** | 两者共用`IB Verbs`传输层，故`RoCE`恒显示此值 |
| **`link_layer`** | **`InfiniBand`** | **`Ethernet`** | 区分`IB`与`RoCE`的唯一铁证；不符须用`mlxconfig`切换 |
| **`state`** | **`PORT_ACTIVE (4)`** | **`PORT_ACTIVE (4)`** | `PORT_DOWN`查光路；`IB`卡在`PORT_INIT`说明`SM`未启动 |
| **`active_mtu`** | `4096 (5)` | **`4096 (5)`** | 若`RoCE`退化为`1024 (3)`，说明宿主机网口未开巨型帧（须设`4200`） |
| **`sm_lid` / `port_lid`** | 均大于`0` | 恒为`0`（靠`IP / GID`寻址） | `IB`下`port_lid: 65535`表示未从`SM`分配到地址 |

> **高频报错速查**：`Couldn't get context`多因容器漏挂`/dev/infiniband/uverbs*`或缺失用户态驱动`libmlx5.so`；`Failed to modify QP to RTR`或`transport retry counter exceeded`多因`RoCEv2`两端`-x <GID_INDEX>`误选了二层`RoCEv1`索引、三层路由不通或底层交换机端口丢包。

### 光衰有效误码体检与跨机防错轨拓扑核查

即使`ibv_devinfo`显示`PORT_ACTIVE`，物理链路仍可能隐藏光纤端面脏污导致的隐性降速或误码，以及机房插线把`rail0`插错到`Rail 1 Leaf`交换机的错轨隐患。软件侧只需三条命令即可完成物理验货门禁：

```bash
# 1. 读取 mlx5_0 链路协商速率、光功率与 RS-FEC 后有效误码计数器
sudo mlxlink -d mlx5_0 -m -c -e

# 2. 按路线二选一核对物理连线是否严守八轨同轨规范：
# 【InfiniBand】依托集中式 SM，拉出全网交换机清单与节点对端连线关系
sudo ibswitches
sudo ibnetdiscover -p | head -n 25

# 【RoCEv2】依托二层 LLDP，核查本机 rail0..7 各自直连的对端 Leaf 交换机名与端口号
sudo lldpctl -f keyvalue | grep -E "chassis.name|port.id|port.descr|vlan.vlan-id"
```

软件侧验收物理链路牢守三条底线：① `mlxlink`的`Speed`必须跑满标称通道（如`400G / 4x100G`，严防单通道损坏降速至半速）；② 短距多模`Rx Power`处于**`-4.0 ~ +2.0 dBm`**且通道间差值不超过`3 dB`（跌破`-8 ~ -10 dBm`直接报修机房清洁或换纤）；③ 开启`RS-FEC`纠错后，**`Effective Physical Errors`必须严格为`0`**。

### numactl绑核与perftest线速基准验收

脱离上层`PyTorch / NCCL`框架干扰，直接在绑定同侧`NUMA`（假设`mlx5_0`归属`NUMA 0`）的条件下，用`perftest`核验两台节点间纯`RDMA RC`单口吞吐与微秒级延迟：

```bash
# 1. 跨机单口线速吞吐压测（RoCEv2 用 -x 3 锁定 IPv4 RoCEv2 GID，配好 QoS 后可追加 --tclass=106；原生 IB 去掉 -x 3）
# 【节点 A：服务端】
numactl --cpunodebind=0 --membind=0 \
  ib_write_bw -d mlx5_0 -x 3 -q 4 -s 65536 -D 10 --report_gbits -F

# 【节点 B：客户端】（-q 4 开 4 个并发 QP 跑满流水线，-D 10 持续压测 10 秒，-F 忽略 CPU 调频告警）
numactl --cpunodebind=0 --membind=0 \
  ib_write_bw -d mlx5_0 -x 3 -q 4 -s 65536 -D 10 --report_gbits -F 10.200.0.11

# 2. 跨机 2B 小包半往返延迟压测
# 服务端：ib_write_lat -d mlx5_0 -x 3 -s 2 -n 10000 -F
# 客户端：ib_write_lat -d mlx5_0 -x 3 -s 2 -n 10000 -F 10.200.0.11
```

扣除底层协议报头开销，健康网卡有效载荷应达到标称线速的`94% ~ 98%`（如需叠加验证`GPUDirect RDMA`显存直通与`BIOS IOMMU / ACS`状态，按[第08篇四步核验法](/ai/thousand-gpu-cluster/eight-gpu-server-topology-and-gpudirect-zero-copy)追加`--use_cuda=0 --use_cuda_dmabuf`执行即可）：

| 端口代际规格 | 标称线速 | `ib_write_bw`健康有效带宽 | 同`Leaf`下`2B`典型延迟（`t_avg`） | 未达标高频根因 |
| :---: | :---: | :---: | :---: | :--- |
| **`HDR / 200GbE`** | `200 Gb/s` | **`190 ~ 196 Gb/s`**（`23.8 ~ 24.5 GB/s`） | `IB ~1.0–1.3 μs` · `RoCEv2 ~1.5–2.0 μs` | 误插`PCIe Gen4 x8`半速槽位 |
| **`NDR / 400GbE`** | `400 Gb/s` | **`380 ~ 394 Gb/s`**（`47.5 ~ 49.2 GB/s`） | `IB ~0.9–1.2 μs` · `RoCEv2 ~1.4–1.9 μs` | 跨`NUMA`压测、单`QP`深度不足或`RoCE`未开`MTU 4200` |
| **`XDR / 800GbE`** | `800 Gb/s` | **`755 ~ 785 Gb/s`**（`94.5 ~ 98.0 GB/s`） | `IB ~0.8–1.1 μs` · `RoCEv2 ~1.3–1.8 μs` | 宿主机未满足`PCIe Gen6 x16`或链路降速 |

## RoCEv2路线：宿主机无损QoS对齐与拥塞排障

单口`perftest`跑满后，`RoCEv2`集群进入千卡并发前必须完成最核心的一步——把宿主机全部`8`张算力网卡的`QoS`队列、`PFC`、默认`ToS`及硬件`ECN / CNP`标记，与数通网络团队在交换机侧落地的无损策略一字不差对齐（典型契约：`DSCP 26 → Priority 3`无损队列、`DSCP 48 → Priority 6`免暂停`CNP`绿道）。

### 固化mlnx_qos无损队列、ToS与ECN响应基线

在`Ubuntu 26.04 LTS`计算节点部署并固化开机自启脚本，避免宿主机重启后网卡回退到默认`DSCP 0`有损队列：

```bash
# 1. 创建全节点统一的 RoCEv2 无损网卡配置脚本（覆盖 rail0 ~ rail7 全部 8 张算力网卡）
cat <<'EOF' | sudo tee /usr/local/sbin/setup-roce-lossless.sh
#!/usr/bin/env bash
set -euo pipefail

for idx in {0..7}; do
  NETDEV="rail${idx}"
  IBDEV="mlx5_${idx}"

  # ① 将网卡 QoS 信任模式设为 DSCP（按 IP 头 DSCP 值自动映射硬件发送队列）
  mlnx_qos -i "${NETDEV}" --trust=dscp

  # ② 仅在 Priority 3 队列上开启收发双向 PFC 无损暂停（0,0,0,1,0,0,0,0）
  mlnx_qos -i "${NETDEV}" --pfc=0,0,0,1,0,0,0,0

  # ③ 将 rdma_cm 建连默认 ToS 设为 106（DSCP 26 左移 2 位 = 104，叠加 ECN ECT 位 10b = 106）
  cma_roce_tos -d "${IBDEV}" -t 106

  # ④ 开启网卡硬件 RoCE ECN 拥塞闭环（NP 产生 CNP 告警、RP 响应 CNP 平滑降速）
  if [ -d "/sys/class/net/${NETDEV}/ecn/roce_np/enable" ]; then
    echo 1 > "/sys/class/net/${NETDEV}/ecn/roce_np/enable/3"
    echo 1 > "/sys/class/net/${NETDEV}/ecn/roce_rp/enable/3"
  fi

  # ⑤ 将网卡硬件发出的 CNP 告警包标记为高优 DSCP 48（进入交换机不暂停绿道 Priority 6）
  if [ -f "/sys/class/net/${NETDEV}/ecn/roce_np/cnp_dscp" ]; then
    echo 48 > "/sys/class/net/${NETDEV}/ecn/roce_np/cnp_dscp"
  fi
done
EOF
sudo chmod +x /usr/local/sbin/setup-roce-lossless.sh

# 2. 注册为 systemd 开机自启服务并立即执行生效
cat <<'EOF' | sudo tee /etc/systemd/system/roce-lossless-qos.service
[Unit]
Description=Configure NVIDIA ConnectX RoCEv2 Lossless PFC/DSCP/ECN Baseline
After=network-online.target openibd.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/setup-roce-lossless.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now roce-lossless-qos.service

# 3. 核验 rail0 网卡的 DSCP 信任模式与 Priority 3 PFC 生效状态
sudo mlnx_qos -i rail0
```

### 配套NCCL网络参数与ethtool计数器健康诊断

拉起分布式训练或推理任务时，同步注入与上述宿主机及交换机契约严丝合缝的`NCCL`网络层环境变量（平台研发阶段可由作业控制器自动注入）：

```bash
# RoCEv2 生产作业配套 NCCL 网络服务质量与多 QP 裂变模板
export NCCL_IB_GID_INDEX=3               # 锁定 IPv4 RoCEv2 GID 索引（须与前文 sysfs 核查结果一致）
export NCCL_IB_TC=106                    # 数据面报文 ToS=106（DSCP 26 + ECT，精准落入交换机无损队列）
export NCCL_IB_SL=3                      # 服务等级对齐 Priority 3
export NCCL_IB_QPS_PER_CONNECTION=2      # 每连接双 QP 裂变，显著缓解 Spine 层 ECMP 静态哈希极化
```

大规模训练跑起来后，直接在计算节点终端采集`ethtool -S`硬件计数器，即可秒级判别无损网络是否正健康运转在`DCQCN`软调速区间：

```bash
# 实时抓取第 0 轨网卡的无损暂停帧、DCQCN 拥塞通知包（CNP）与硬件丢包计数
ethtool -S rail0 | grep -E "prio3_pause|cnp|out_of_buffer|rx_discards_phy"
```

| 硬件计数器变化特征 | 运行健康定界 | 根因定位与排查动作 |
| :--- | :---: | :--- |
| **`np_cnp_sent` / `rp_cnp_handled`温和增长，`prio3_pause`极少或偶发** | **黄金健康态** | `ECN / DCQCN`灵敏触发提前软降速，极少撞上`PFC`硬刹车 |
| **`prio3_pause`暴涨但`cnp`恒为`0`** | **严重配置失配** | 交换机`ECN`水线未启或网卡`roce_np/rp`未开，全网靠`PFC`硬顶，随时诱发死锁 |
| **`rx_out_of_buffer`或`rx_discards_phy`持续大于`0`** | **真实物理丢包** | 网卡`PCIe`侧收包拥堵（排查`BIOS IOMMU / ACS`或跨`NUMA`），或联调网络团队查交换机`Headroom`不足 |

## InfiniBand路线：子网管理、硬件分区与SHARP加速

若集群采用原生`InfiniBand`架构，日常软件运维重心集中在**高可用子网管理器（`SM`）**、**`PKey`硬件多租户分区**以及**`SHARP`网内硬件归约加速**三大环节。

### OpenSM主备高可用部署与企业级UFM选型

在`InfiniBand`子网中，若缺失活跃`SM`，全网网卡都会停留在`PORT_INIT`无法建连；而若在多台计算节点上随意启动未设优先级的`OpenSM`，则会引发频繁主控权抢占（`SM Handover`）导致训练断流。因此**严禁在普通算力计算节点上运行`opensm`**，而是按集群规模二选一部署在专用高可用管理节点：

- **开源轻量级`OpenSM`（主备两台专用管理节点）**：主节点设最高优先级`sm_priority 15`，备节点设`sm_priority 10`，适合几百卡规模的单租户自用集群；
- **企业级平台`NVIDIA UFM`（`Unified Fabric Manager`）**：千卡至万卡集群工业界标配，底层内置高性能`SM`与`SHARP`管理引擎，上层提供亚健康光模块预警、拥塞热力图及供`Kubernetes`动态编排`PKey`分区的标准`REST API`。

在两台专用`Ubuntu 26.04 LTS`管理节点部署主备`OpenSM`，并开启**胖树感知路由（`ftree`）**、**自适应路由（`Adaptive Routing`）**与**`SHARP`联动开关**：

```bash
# 1. 仅在两台专用 IB 管理节点安装并初始化 OpenSM 配置（严禁在计算节点执行！）
sudo apt-get update && sudo apt-get install -y opensm infiniband-diags
sudo opensm --create-config /etc/opensm/opensm.conf

# 2. 修改 /etc/opensm/opensm.conf 核心生产项（主节点 sm_priority=15，备节点改为 10）
sudo sed -i 's/^sm_priority.*/sm_priority 15/' /etc/opensm/opensm.conf
sudo sed -i 's/^routing_engine.*/routing_engine ftree,updn/' /etc/opensm/opensm.conf
sudo sed -i 's/^ar_sl_mask.*/ar_sl_mask 0xffff/' /etc/opensm/opensm.conf
sudo sed -i 's/^sharp_enabled.*/sharp_enabled 2/' /etc/opensm/opensm.conf
```

### PKey多租户硬件分区配置与全网健康巡检

在主备管理节点编辑`/etc/opensm/partitions.conf`，即可按网卡`Port GUID`将不同团队的机器框进物理级隔离的硬件分区（全权限成员`full`间可互通，受限成员`limited`间硬件阻断互通）：

```text
# /etc/opensm/partitions.conf
# 1. 默认管理分区（0x7fff）：算力节点默认受限成员（仅能与全权限管理节点通信，彼此物理隔离）
Default=0x7fff, ipoib, sl=0, defmember=limited : ALL=limited, SELF=full;

# 2. 预训练租户 A 专属全互通硬件分区（PKey 0x0001 -> 全权限位显示为 0x8001）
TenantA_Train=0x0001, ipoib, sl=0, rate=10, mtu=5, defmember=full :
    0xb8e92403004599fe=full,
    0xb8e9240300459bd6=full;
```

启动服务并在集群任意节点执行日常健康巡检：

```bash
# 启动 OpenSM 主服务，并在任意节点核验当前活跃 Master SM 身份及本卡分配到的 PKey 表
sudo systemctl enable --now opensm
sudo sminfo
cat /sys/class/infiniband/mlx5_0/ports/1/pkeys/{0..3}

# 日常巡检全网 IB 链路 64 位扩展误码计数，或一键生成全子网拓扑、路由与光功率体检报告
sudo perfquery -x
sudo ibdiagnet -o /tmp/ibdiag_report
```

### 启用sharp_am与NCCL网内硬件归约验证

在已完成前文`opensm.conf`中`sharp_enabled 2`配置的基础上，启用并验证基于`Quantum-2 / X800`交换机的`SHARP`网内硬件归约只需两步：

```bash
# 1. 在运行主 SM 的专用管理节点（或 UFM Appliance 内）启用 SHARP 聚合管理器
sudo systemctl enable --now sharp_am
sudo systemctl status sharp_am --no-pager

# 2. 在 Ubuntu 26.04 计算节点（已预置 nccl-rdma-sharp-plugin，随 HPC-X / NGC 镜像提供）
# 运行跨机 nccl-tests 压测，通过 NCCL_COLLNET_ENABLE=1 激活交换机网内硬件归约
NCCL_DEBUG=INFO \
NCCL_DEBUG_SUBSYS=INIT,COLL \
NCCL_COLLNET_ENABLE=1 \
mpirun -np 16 -N 8 \
  ./build/all_reduce_perf -b 8M -e 2G -f 2 -g 1
```

观察初始化日志，若出现`NCCL INFO CollNet : Using SHARP plugin`与`Tree/CollNet`通道建连成功提示，且大包`busbw`相比未开启显著跃升，即标志着交换机网内硬件归约已生效。

:::warning SHARP多租户生产使用边界
每台`IB`交换机硬件内部可并发维护的`SHARP`归约树（`SHARP Trees`）槽位数量存在硬上限。因此在碎卡小任务密集的开发测试池中不建议全局默认强开`NCCL_COLLNET_ENABLE=1`，而应由上层训推平台定向分配给百卡、千卡级旗舰预训练主力大作业独占使用。
:::

## 总结

物理机柜与交换矩阵交付之后，千卡高速参数网能否稳定跑出标称带宽，完全取决于软件交付闭环是否严谨收口：

1. **先把单机底座和四平面锁死**：在`Ubuntu 26.04 LTS`上锁版部署`DOCA-OFED`、对齐`VPI`模式与固件；按`PCIe BDF`物理地址固化`rail0 ~ rail7`网卡名，用`Netplan`落实四平面分轨独立网段与唯一带内默认路由，并固化防`ARP`串扰与`memlock unlimited`基线。
2. **用数据化门禁拦截隐性坏链路**：依次过完`uverbs / GID / ibv_devinfo`双通道核判、`mlxlink`零有效误码与`ibnetdiscover / lldpctl`防错轨巡检，以及`numactl + perftest`单口`94% ~ 98%`线速与微秒延迟验收。
3. **按路线收口全网无损运维**：`RoCEv2`集群务必通过`systemd`固化`mlnx_qos --trust=dscp`、`Priority 3 PFC`、`cma_roce_tos=106`与`cnp_dscp=48`，配齐`NCCL_IB_*`变量并常态巡检`ethtool -S`拥塞计数器；`InfiniBand`集群则管好主备`OpenSM / UFM`、`PKey`硬件隔离分区、`ibdiagnet`体检与面向大作业的`SHARP`网内归约。

## 参考资料

- [NVIDIA DOCA-Host Installation Guide for Ubuntu Linux](https://docs.nvidia.com/doca/sdk/doca+host+installation+and+upgrade/index.html)
- [NVIDIA Firmware Tools (MFT) User Manual: mlxconfig, mlxlink & mlxfwmanager](https://docs.nvidia.com/networking/display/mftv4300)
- [Linux RDMA Perftest Microbenchmarks Repository](https://github.com/linux-rdma/perftest)
- [Ubuntu Server 26.04 Documentation: Netplan & systemd-networkd](https://netplan.readthedocs.io/)
- [NVIDIA Enterprise Support: Lossless RoCE Configuration in DSCP-Based QoS Mode](https://enterprise-support.nvidia.com/s/article/lossless-roce-configuration-for-mellanox-adapters-in-dscp-based-qos-mode)
- [NVIDIA Unified Fabric Manager (UFM), OpenSM & SHARP Documentation](https://docs.nvidia.com/networking/display/sharpv380)
