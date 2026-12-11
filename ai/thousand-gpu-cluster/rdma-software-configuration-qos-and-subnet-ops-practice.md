---
title: "13 | 千卡RDMA网络配置与运维实战：DOCA-OFED、无损QoS与IB子网管理"
url: "https://johng.cn/ai/thousand-gpu-cluster/rdma-software-configuration-qos-and-subnet-ops-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/rdma-software-configuration-qos-and-subnet-ops-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 三、规模扩展：千卡高速网络、并行存储与物理交付 / 3.1 RDMA通信原理与千卡无损组网"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-30"
updated: "2026-12-10"
description: "物理交换机与光纤上架连通后，驱动漂移、多网卡错轨串扰、端网QoS失配及子网管理缺位仍会导致千卡通信丢包降速。基于Ubuntu 26.04贯通DOCA-OFED部署、四平面编址、链路验收、RoCEv2无损对齐及IB子网运维。"
keywords: ["千卡集群实战", "Ubuntu 26.04 LTS", "DOCA-OFED", "VPI模式切换", "mlxconfig", "systemd.link", "Netplan多网卡配置", "ARP串扰防护", "ibv_devinfo", "mlxlink", "perftest压测", "RoCEv2无损调优", "mlnx_qos", "DCQCN", "NCCL网络参数", "OpenSM", "NVIDIA UFM", "PKey分区隔离", "SHARP网内计算"]
---

# 13 | 千卡RDMA网络配置与运维实战：DOCA-OFED、无损QoS与IB子网管理

## 物理交付后的五阶段软件交付全景

![基于Ubuntu 26.04 LTS的千卡RDMA物理上架后五阶段软件交付流水线：串联DOCA-OFED锁版与VPI初始化、四平面八轨防串扰基线、双通道与perftest线速验收，再分流RoCEv2无损QoS与IB子网加速运维](https://johng.cn/assets/images/image-e2062ec35fcd69c90a0d038a89ca168e.webp)

在前面的文章中，我们已经理清了`RDMA`的底层通信原理与千卡无损组网架构；当机房完成服务器物理上架、交换机连线与光纤布放并交付裸金属节点后，真正的软件工程主战场才刚刚拉开帷幕。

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

![NVIDIA DOCA-OFED官方驱动栈部署锁版与ConnectX双模网卡硬件初始化：涵盖六大生产诊断调优套件、mlxfwmanager八卡固件拉齐及mlxconfig VPI链路协议切换闭环](https://johng.cn/assets/images/image-2-a23fe8703194ea08e911872c824a1bfd.webp)

新节点物理上架后，第一步并非急着配`IP`通网络，而是先把单机网卡的**驱动软件栈、链路协议模式与硬件固件版本**对齐到全集群统一基线，消除因底层软硬件版本错位埋下的隐性故障。

### 安装DOCA-OFED栈并锁定版本

虽然`Ubuntu 26.04 LTS`内核默认自带了开源`Inbox`网卡驱动（开机即可识别`mlx5`网口收发普通`IP`包），但在千卡生产集群中绝不能直接拿系统自带驱动跑分布式训练，必须统一部署官方**`NVIDIA DOCA-OFED`**软件栈（已全面合并并接替早年的`MLNX_OFED`）。安装这套官方软件栈的核心目的有三点：

1. **打通显存零拷贝直通链路**：补齐系统自带驱动缺失的`nvidia-peermem`内核模块与增强版`DMA-BUF`桥接能力，让`GPUDirect RDMA`跨机直读`GPU`显存真正生效；
2. **解锁硬件级流控与卸载接口**：完整暴露`ConnectX-6 / 7 / 8`网卡底层的`RoCE ECN`拥塞调速开关（`/sys/class/net/*/ecn/`）及硬件通信卸载特性；
3. **一次配齐生产诊断与调优工具箱**：随栈安装固件管理、无损队列配置、光功率体检与底层压测套件，避免后续排障时临时拼凑工具。

本次一并部署的软件包及其具体用途如下：

| 软件包名称 | 安装目的与核心提供的工具 |
| :---: | :--- |
| **`doca-ofed`** | 官方`RDMA`驱动元包，集成新版`mlx5`内核驱动、`libibverbs / libmlx5`用户态库与`nvidia-peermem`模块 |
| **`mft`** | 官方固件与硬件管理套件，提供`mst`设备服务、`mlxfwmanager`固件核查、`mlxconfig`模式切换与`mlxlink`光衰体检 |
| **`mlnx-tools`** | 网卡系统调优脚本集，提供`RoCEv2`无损对齐必需的`mlnx_qos`（队列映射与`PFC`流控）及`cma_roce_tos` |
| <span style={{whiteSpace: 'nowrap'}}><strong>`infiniband-diags`</strong></span> | 子网拓扑与计数器诊断套件，提供`ibswitches`、`ibnetdiscover`、`perfquery`等跨机巡检命令 |
| **`perftest`** | 行业标准`RDMA Verbs`微基准压测工具集，提供`ib_write_bw`、`ib_write_lat`等纯硬件线速验收指令 |
| **`lldpd`** | 二层链路发现协议守护进程，用于在`RoCEv2`以太网集群中核查每张网卡直连的对端交换机与端口号 |

明确各组件职责后，按顺序完成`PCIe`网卡盘点、配置官方`DOCA`软件源、安装上述套件并执行`apt-mark hold`锁死版本（防止系统后台自动更新导致网卡模块与当前内核或`GPU`驱动失配），重启后再确认新版驱动已接管硬件并拉起`lldpd`守护进程：

```bash
# 1. 核验操作系统内核版本与 PCIe 总线识别到的全部高速 RDMA 网卡数量
lsb_release -ds && uname -r
lspci | grep -iE "Mellanox|Infiniband|ConnectX"

# 2. 配置 NVIDIA 官方 DOCA 软件源（离线机房改为指向内网同步镜像源）并准备内核头文件与 DKMS
sudo apt-get update
sudo apt-get install -y linux-headers-$(uname -r) dkms wget gpg ca-certificates

UBUNTU_VER=$(. /etc/os-release && echo "$VERSION_ID")
DOCA_REPO="https://linux.mellanox.com/public/repo/doca/latest/ubuntu${UBUNTU_VER}/x86_64"
wget -qO - "${DOCA_REPO}/doca_keyring.gpg" | sudo gpg --dearmor -o /usr/share/keyrings/doca_keyring.gpg
cat <<EOF | sudo tee /etc/apt/sources.list.d/doca.sources
Types: deb
URIs: ${DOCA_REPO}
Suites: /
Signed-By: /usr/share/keyrings/doca_keyring.gpg
EOF
sudo apt-get update

# 3. 安装 DOCA-OFED 核心栈及固件、流控、诊断与压测套件，并锁定版本防止自动升级漂移
sudo apt-get install -y doca-ofed mft mlnx-tools infiniband-diags perftest lldpd
sudo apt-mark hold doca-ofed mft mlnx-tools
sudo reboot

# 4. 重启后确认已加载 DOCA-OFED 驱动（路径含 updates/dkms 而非系统旧版 Inbox）并启用 LLDP 发现服务
modinfo mlx5_core | grep -E "^filename|^version"
sudo systemctl enable --now lldpd
```

### VPI链路模式切换与全集群固件核查

数据中心主流的`ConnectX-6 / 7 / 8`大多属于**`VPI`（`Virtual Protocol Interconnect`，虚拟协议互联）**双模网卡——同一张物理硬件既支持跑原生`InfiniBand`，也支持切换为以太网模式跑`RoCEv2`。但新卡出厂往往默认处于`InfiniBand`模式（`LINK_TYPE=1`），若在`RoCEv2`集群中直接将其插上以太网交换机，会出现物理端口不亮灯、系统刷不出以太网口的现象；同时，分批次交付的服务器常混杂不同小版本的网卡固件（`fw_ver`），极易在千卡并发时引发局部节点拥塞控制行为不一致或光模块兼容性闪断。

因此初始化阶段需借助前文安装的`mft`套件完成三步硬件基线对齐：
- ① 启动`mst`服务将网卡`PCIe`寄存器映射为`/dev/mst/*`管理设备，并用`mlxfwmanager`批量核验整机`8`张算力卡的硬件代号（`PSID`）与固件版本一致性；
- ② 用`mlxconfig`读取网卡非易失闪存（`NVRAM`）中的端口链路类型；
- ③ 若协议模式与机房交换机路线不符，直接将`LINK_TYPE_P1`改写为目标模式（由于修改的是网卡底层闪存参数，执行后须冷重启节点或运行`mlxfwreset`重置网卡固件方能生效）

```bash
# 1. 启动 MST 设备映射服务并批量核查全机网卡型号（PSID）与固件版本（FW）一致性
sudo mst start && sudo mst status -v
sudo mlxfwmanager --query

# 2. 查看目标网卡当前链路协议模式（LINK_TYPE_P1：1=InfiniBand，2=Ethernet/RoCE）及 SR-IOV 开关
sudo mlxconfig -d /dev/mst/mt4129_pciconf0 query | grep -E "LINK_TYPE|SRIOV_EN|NUM_OF_VFS"

# 3. 【按需执行】将默认 IB 模式的 VPI 网卡切换为 RoCE 以太网模式（执行后冷重启或运行 mlxfwreset -d ... reset 生效）
sudo mlxconfig -d /dev/mst/mt4129_pciconf0 -y set LINK_TYPE_P1=2
```

## 多网卡槽位固名、四平面编址与防ARP串扰

![八卡节点systemd.link按PCIe总线永久固名、Ubuntu 26.04四平面Netplan分轨独立子网编址及sysctl防ARP串扰与memlock无限制锁页基线](https://johng.cn/assets/images/image-3-b94eab0e08b1bc9fafcddc924a50b32b.webp)

驱动就绪后，在执行跨机压测与`GID`核验之前，必须先把宿主机内部十余个网口的命名、网段与内核转发行为彻底固化。否则立刻会撞上两类经典生产事故：

- **网卡名漂移错轨**：内核枚举顺序变动或升级主板`BIOS`后，原本挂在`GPU 0`同侧`PCIe Switch`下的`Rail 0`网卡突然换了名字，导致静态`IP`和轨道彻底错配；
- **多网卡`ARP`串扰（`ARP Flux`）**：若把`8`张`RoCEv2`算力网卡偷懒塞进同一个大二层子网，`Linux`默认弱主机模型会让`rail0`抢答发往`rail3`的`ARP`请求，造成交换机与网卡硬件`GID`寻址表彻底紊乱。

![八卡智算服务器后窗右侧算力网卡仓近景实拍：PCIe 4至PCIe 7四个槽位竖向整齐排列4张400Gb/s ConnectX-7单口OSFP网卡，左侧独立分隔带外IPMI管理口](https://johng.cn/assets/images/image-1-d81d5baeb637bb0adc880826976f2966.webp)

### 基于systemd.link按PCIe总线固定八轨网卡名

在八卡服务器内部，每张算力网卡都通过固定的主板物理插槽（`PCIe BDF`总线地址）与特定编号的`GPU`挂在同一颗`PCIe Switch`下结成`1:1`就近配对（`PIX`）。编写`systemd.link`规则的目的有两点：一是绕开易随内核枚举顺序漂移的默认`ens* / enp*`网口名，将物理`PCIe`插槽地址永久锁定命名为语义清晰的`rail0 ~ rail7`（以及存储口`stor0`），确保`rail0`永远对应直连`GPU 0`与`Rail 0`交换机的那张物理卡；二是在链路层统一预设`MTUBytes=4200`巨型帧，为完整装载`4096`字节`RDMA`载荷加上`RoCEv2`（`UDP/IP`）外层报头留足空间。

实操时先通过`nvidia-smi topo -m`和`ethtool -i`查明与`GPU 0 ~ 7`就近配对的网卡物理总线地址，再在`/etc/systemd/network/`目录下逐一写入`.link`绑定规则（以下以绑定`GPU 0`同侧`0000:1b:00.0`网卡为`rail0`为例，其余`rail1 ~ rail7`与`stor0`在生产中由`Ansible`模板批量下发）：

```bash
# 查清 GPU 0..7 与 mlx5_0..7 的 PIX 拓扑亲和关系，并读取对应网口的 PCIe BDF 物理地址
nvidia-smi topo -m
rdma link show && ethtool -i ens3f0np0 | grep bus-info
```

```ini
# /etc/systemd/network/10-rail0.link —— 将与 GPU 0 就近配对的 PCIe 网卡永久锁定命名为 rail0
[Match]
Path=pci-0000:1b:00.0

[Link]
Name=rail0
MTUBytes=4200
```

### 编写Ubuntu 26.04四平面Netplan静态网络配置

固定好网口名称后，下一步是通过`Netplan`一次性编排整机十余个网口的静态`IP`、巨型帧与路由规则，核心落实三项工程目的：

1. **打通`RDMA`控制面并触发硬件`GID`建表**：呼应上一篇“控制与数据双通道”原理，必须为每张算力网口分配静态`IP`，才能支撑前期建连握手，并让内核自动在网卡硬件中生成`RoCEv2 IPv4 GID`寻址条目；
2. **落实八轨独立三层子网隔离**：将`rail0 ~ rail7`分别划入`8`个互不重叠的`/24`三层网段（`10.200.<rail_id>.<node_id>/24`），各自经本轨`Leaf`交换机网关路由至`10.200.0.0/16`参数大网，从编址源头切碎广播域；
3. **严守四网流量边界与唯一默认网关红线**：仅在双口`LACP`动态聚合的带内业务网`bond0`上设置全机唯一`default`默认路由（承载`Kubelet`管控、拉取镜像及外网通信）；参数专网（`MTU 4200`）与高速存储专网`stor0`（开启`MTU 9000`巨型帧以高吞吐读写样本与`Checkpoint`）均仅配置指向各自专网的明细路由（主板带外`IPMI`口由`BMC`硬件独立接管，不在宿主机系统内编排）。

按上述原则创建`/etc/netplan/60-ai-cluster-fabrics.yaml`：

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

仅在`Netplan`里划分独立子网还不够，`Linux`内核默认的网络转发与内存安全限制仍存在三处不适配多网卡`RDMA`服务器的行为，须通过`sysctl`与`limits.d`配置文件一并修正：

- **禁止弱主机跨口代答（`arp_ignore=2`、`arp_announce=2`）**：强制每张网卡仅响应目标为自身绑定`IP`的`ARP`请求，且外发`ARP`时必须使用本接口源`IP`，彻底根除多网口串扰导致的交换机`ARP`表与网卡`GID`表错乱；
- **关闭严格反向路径过滤（`rp_filter=0`）**：多网卡节点拥有多条内部专网路径，关闭严格源路由校验可避免`NCCL`跨轨通信或非对称回包被内核误判为异常报文而静默丢弃；
- **解除进程锁页内存上限（`memlock unlimited`）**：`RDMA`注册内存区域（`MR`）时必须将物理内存页死死钉在原地禁止换出，而系统默认仅允许普通进程锁页`64 KB`，若不放开会导致后续`perftest`与`NCCL`初始化直接抛出`Cannot allocate memory (ENOMEM)`。

完成上述参数写入后，收紧`Netplan`文件权限为`600`（满足`Netplan`安全校验强制要求），执行`update-initramfs -u`将前文的`systemd.link`网口固名规则打包进开机早期引导镜像，最后应用配置并核验各平面网口与路由表：

```bash
# 1. 固化多网卡防 ARP 串扰内核基线与进程锁页内存无限制配额（支撑 RDMA MR 锁页注册）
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

# 2. 收紧 Netplan 权限、刷新 initramfs（使 systemd.link 开机即生效）并加载内核与网络配置
sudo chmod 600 /etc/netplan/60-ai-cluster-fabrics.yaml
sudo sysctl --system
sudo update-initramfs -u
sudo netplan apply

# 3. 核验四平面网口名称、MTU 巨型帧及分轨路由表（确认仅 bond0 含 default 路由）
ip -br addr show
ip route show
```

## 双通道自检、链路体检与perftest线速验收

![RDMA上线前双通道底座GID索引与ibv_devinfo核判、mlxlink光功率零有效误码与防错轨顺线核查及numactl同侧绑核perftest三代线速验收门禁](https://johng.cn/assets/images/image-4-1a96d15ab3b5cef05bc9f2ed140f0d0b.webp)

完成驱动与四平面编址后，即可按“**双通道底座核判 → 光衰与防错轨巡检 → `perftest`线速基准压测**”三步验货，把物理虚插、脏污光纤、降速通道和配置缺陷全部拦截在拉起千卡训练之前。

### 双通道底座、GID表与ibv_devinfo健康核判

在发起跨机流量压测前，需先在单机侧逐层确认上一篇拆解的“控制面 + 数据面”双通道底座已全部就绪，避免带着环境残缺盲目联调：

- **核验内核旁路与网口映射（`uverbs`与`rdma link`）**：确认`ib_uverbs`等核心模块已加载、用户态直通字符设备`/dev/infiniband/uverbs*`存在、`ulimit -l`锁页限制已解除，且`mlx5_0 ~ mlx5_7`已准确关联至`rail0 ~ rail7`常规网口；
- **查明硬件`GID`寻址表索引（`RoCEv2`必查项）**：`RoCE`网卡硬件内部同时维护了老旧二层`RoCEv1`和可跨三层路由的`RoCEv2`等多条`GID`记录。读取`sysfs`的目的是确认网卡已根据网口`IPv4`地址生成`RoCE v2`条目并记下其索引号（生产环境通常为`index 3`）——后续压测与`NCCL`必须显式锁定该索引，若误用默认的`index 0`（`RoCEv1`），跨子网建连会直接报错；
- **检查端口协议层状态（`ibv_devinfo`）**：通过`rdma-core`自带的`ibv_devinfo`一次性核验网卡传输链路层类型、端口激活状态与实际生效的`RDMA`载荷`MTU`。

依次执行以下单机底座自检指令：

```bash
# 1. 检查内核模块、用户态直通字符设备、锁页内存配额与 netdev 对应关系
lsmod | grep -E "ib_uverbs|ib_core|mlx5_ib|rdma_cm"
ls -l /dev/infiniband/
ulimit -l                  # 必须显示 unlimited（若当前旧会话未刷新，重新登录终端验证）
rdma link show             # 核对 mlx5_0..7 <-> rail0..7 全部处于 ACTIVE / LINK_UP

# 2. 读取第 0 号网卡硬件 GID 寻址表与协议版本（找出含 IPv4 映射地址且类型为 RoCE v2 的索引号，常见为 3）
paste <(cat /sys/class/infiniband/mlx5_0/ports/1/gids/{0..3}) \
      <(cat /sys/class/infiniband/mlx5_0/ports/1/gid_attrs/types/{0..3})

# 3. 查看端口完整协议层健康状态（IB 与 RoCEv2 通用）
ibv_devinfo -d mlx5_0
```

对照下表快速核判`ibv_devinfo`健康基线：

| <span style={{whiteSpace: 'nowrap'}}><strong>`ibv_devinfo`关键字段</strong></span> | 原生`InfiniBand`健康基线 | `RoCEv2`健康基线 | 异常定界与处置 |
| :---: | :--- | :--- | :--- |
| **`transport`** | `InfiniBand (0)` | **`InfiniBand (0)`（正常）** | 两者共用`IB Verbs`传输层，故`RoCE`恒显示此值 |
| **`link_layer`** | **`InfiniBand`** | **`Ethernet`** | 区分`IB`与`RoCE`的唯一铁证；不符须用`mlxconfig`切换 |
| **`state`** | **`PORT_ACTIVE (4)`** | **`PORT_ACTIVE (4)`** | `PORT_DOWN`查光路；`IB`卡在`PORT_INIT`说明`SM`未启动 |
| **`active_mtu`** | `4096 (5)` | **`4096 (5)`** | 若`RoCE`退化为`1024 (3)`，说明宿主机网口未开巨型帧（须设`4200`） |
| <span style={{whiteSpace: 'nowrap'}}><strong>`sm_lid` / `port_lid`</strong></span> | 均大于`0` | 恒为`0`（靠`IP / GID`寻址） | `IB`下`port_lid: 65535`表示未从`SM`分配到地址 |

> **高频报错速查**：`Couldn't get context`多因容器漏挂`/dev/infiniband/uverbs*`或缺失用户态驱动`libmlx5.so`；`Failed to modify QP to RTR`或`transport retry counter exceeded`多因`RoCEv2`两端`-x <GID_INDEX>`误选了二层`RoCEv1`索引、三层路由不通或底层交换机端口丢包。

### 光衰有效误码体检与跨机防错轨拓扑核查

即使`ibv_devinfo`显示`PORT_ACTIVE`，物理层仍常潜伏两类隐患：一是光纤端面沾灰或过度弯折导致光信号衰减、单通道降速乃至持续误码重传；二是机房施工时误将本机`rail0`光纤插到了`Rail 1 Leaf`交换机上（错轨连线）。因此上线前必须在软件侧执行两项物理体检：

- **用`mlxlink`直读光模块物理健康度**：直接查询网卡底层寄存器，读取实际协商速率、多通道收发光功率（`-m`）以及开启`RS-FEC`前向纠错后的有效物理误码计数（`-c -e`）；
- **用`ibnetdiscover`或`lldpctl`防错轨验线**：无需人工进机房顺网线，直接在终端拉取本机`8`张网卡各自连接的对端交换机名称与端口号，验证全集群是否严格遵循“第`i`号网卡全部汇入第`i`轨接入交换机”的同轨设计。

按所在集群网络路线执行对应体检指令：

```bash
# 1. 读取 mlx5_0 链路协商速率、光模块收发光功率（-m）与纠错后物理误码计数器（-c -e）
sudo mlxlink -d mlx5_0 -m -c -e

# 2. 按路线二选一核对物理连线是否严守八轨同轨规范：
# 【InfiniBand】依托集中式 SM，拉出全网交换机清单与各节点端口对端连线拓扑
sudo ibswitches
sudo ibnetdiscover -p | head -n 25

# 【RoCEv2】依托前文启用的 lldpd 守护进程，核查本机 rail0..7 直连的对端 Leaf 交换机名与端口号
sudo lldpctl -f keyvalue | grep -E "chassis.name|port.id|port.descr|vlan.vlan-id"
```

软件侧验收物理链路牢守三条底线：
- ① `mlxlink`的`Speed`必须跑满标称通道（如`400G / 4x100G`，严防单通道损坏降速至半速）；
- ② 短距多模`Rx Power`处于**`-4.0 ~ +2.0 dBm`**且通道间差值不超过`3 dB`（跌破`-8 ~ -10 dBm`直接报修机房清洁或换纤）；
- ③ 开启`RS-FEC`纠错后，**`Effective Physical Errors`必须严格为`0`**。

### numactl绑核与perftest线速基准验收

如果跳过底层基准测试直接拉起`PyTorch`或`NCCL`任务，一旦吞吐偏低，很难判断是网卡硬件降速、跨`NUMA`内存瓶颈还是上层集合通信参数不当。部署`perftest`微基准工具集（核心包含压测单边写带宽的`ib_write_bw`与单边写延迟的`ib_write_lat`）的目的，就是彻底剥离上层深度学习框架干扰，直接调用`Verbs`底层接口测出两台机器网卡硬件的真实线速上限与微秒级延迟基线。

执行压测时务必注意两项关键参数意义：一是先用`cat /sys/class/infiniband/mlx5_0/device/numa_node`查清目标网卡所属的`CPU NUMA`节点（假设为`NUMA 0`），并用`numactl`把测试进程与收发内存严格绑在同一侧`NUMA`上，防止数据跨`CPU`插槽搬运人为拉低带宽；二是通过`-q 4`开启`4`组并发`QP`队列喂饱`400G / 800G`网卡硬件流水线，并在`RoCEv2`下用`-x 3`指定前文核实的`IPv4 RoCEv2 GID`索引：

```bash
# 1. 跨机单口线速吞吐压测（RoCEv2 用 -x 3 锁定 IPv4 RoCEv2 GID，配好 QoS 后可追加 --tclass=106；原生 IB 去掉 -x 3）
# 【节点 A：服务端】（绑定同侧 NUMA 0，监听等待客户端连接，-s 65536 使用 64KB 大消息压满带宽）
numactl --cpunodebind=0 --membind=0 \
  ib_write_bw -d mlx5_0 -x 3 -q 4 -s 65536 -D 10 --report_gbits -F

# 【节点 B：客户端】（向服务端 10.200.0.11 发起 4 个并发 QP 持续压测 10 秒，-F 忽略 CPU 调频告警）
numactl --cpunodebind=0 --membind=0 \
  ib_write_bw -d mlx5_0 -x 3 -q 4 -s 65536 -D 10 --report_gbits -F 10.200.0.11

# 2. 跨机 2B 极小包半往返硬件延迟压测（单 QP 往返 10000 次检验微秒级低延迟基线）
# 服务端：numactl --cpunodebind=0 --membind=0 ib_write_lat -d mlx5_0 -x 3 -s 2 -n 10000 -F
# 客户端：numactl --cpunodebind=0 --membind=0 ib_write_lat -d mlx5_0 -x 3 -s 2 -n 10000 -F 10.200.0.11
```

扣除底层协议报头开销，健康网卡有效载荷应达到标称线速的`94% ~ 98%`（如需叠加验证`GPUDirect RDMA`显存直通与`BIOS IOMMU / ACS`状态，按[第10篇四步核验法](https://johng.cn/ai/thousand-gpu-cluster/gpudirect-zero-copy-p2p-rdma-gds)追加`--use_cuda=0 --use_cuda_dmabuf`执行即可）：

| 端口代际规格 | 标称线速 | `ib_write_bw`健康有效带宽 | 同`Leaf`下`2B`典型延迟（`t_avg`） | 未达标高频根因 |
| :---: | :---: | :---: | :---: | :--- |
| **`HDR / 200GbE`** | `200 Gb/s` | **`190 ~ 196 Gb/s`**（`23.8 ~ 24.5 GB/s`） | `IB ~1.0–1.3 μs` · `RoCEv2 ~1.5–2.0 μs` | 误插`PCIe Gen4 x8`半速槽位 |
| **`NDR / 400GbE`** | `400 Gb/s` | **`380 ~ 394 Gb/s`**（`47.5 ~ 49.2 GB/s`） | `IB ~0.9–1.2 μs` · `RoCEv2 ~1.4–1.9 μs` | 跨`NUMA`压测、单`QP`深度不足或`RoCE`未开`MTU 4200` |
| <span style={{whiteSpace: 'nowrap'}}><strong>`XDR / 800GbE`</strong></span> | <span style={{whiteSpace: 'nowrap'}}><strong>`800 Gb/s`</strong></span> | **`755 ~ 785 Gb/s`**（`94.5 ~ 98.0 GB/s`） | `IB ~0.8–1.1 μs` · `RoCEv2 ~1.3–1.8 μs` | 宿主机未满足`PCIe Gen6 x16`或链路降速 |

## RoCEv2路线：宿主机无损QoS对齐与拥塞排障

![RoCEv2宿主机systemd开机固化mlnx_qos五步无损流控基线、NCCL绕过rdma_cm必配四项服务质量环境变量及ethtool硬件寄存器三态拥塞健康诊断](https://johng.cn/assets/images/image-5-63fdfc516f0a1d477a55149a8fd9ee0e.webp)

单口`perftest`跑满后，`RoCEv2`集群进入千卡并发前必须完成最核心的一步——把宿主机全部`8`张算力网卡的`QoS`队列、`PFC`、默认`ToS`及硬件`ECN / CNP`标记，与数通网络团队在交换机侧落地的无损策略一字不差对齐（典型契约：`DSCP 26 → Priority 3`无损队列、`DSCP 48 → Priority 6`免暂停`CNP`绿道）。

### 固化mlnx_qos无损队列、ToS与ECN响应基线

标准以太网网卡默认以`DSCP=0`发送报文，流量进入交换机后会落入“缓存满即丢包”的普通有损队列；同时，通过`mlnx_qos`与`sysfs`写入网卡的无损流控参数均属于运行态易失配置，**宿主机一旦重启就会全部清零退回默认有损状态**。因此必须将整机`8`张算力网卡的无损调优指令封装为`systemd`开机自启服务，确保每次启动后自动与交换机侧策略对齐。

自启脚本中依次执行的五项配置及其各自目的如下：

| 调优指令项 | 配置目的与底层作用机制 |
| :---: | :--- |
| **`mlnx_qos --trust=dscp`** | 让网卡按`IP`报头中的`DSCP`字段（而非二层`VLAN PCP`）映射硬件发送队列，确保跨三层子网路由后优先级不丢失 |
| **`mlnx_qos --pfc=0,0,0,1,0,0,0,0`** | 仅在承载`RDMA`流量的优先级`3`队列上开启`PFC`暂停流控，其余`7`个队列保持常规转发互不干扰 |
| **`cma_roce_tos -t 106`** | 将经`rdma_cm`建连的默认`ToS`设为`106`（`DSCP 26`左移`2`位得`104`，叠加末尾`10b`声明支持`ECN`打标），精准送入交换机无损队列 |
| **开启`roce_np`与`roce_rp`** | 激活网卡硬件`DCQCN`软调速闭环：接收端（`NP`）见`ECN`拥堵标记立即回发`CNP`告警，发送端（`RP`）收信后自动平滑降速 |
| **设置`cnp_dscp=48`** | 将网卡硬件发出的`CNP`减速告警包标记为高优`DSCP 48`，送入交换机永不暂停的`Priority 6`绿道，防止刹车信被`PFC`堵在半路 |

在`Ubuntu 26.04 LTS`计算节点部署脚本、注册开机服务并验证生效状态：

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

# 2. 注册为 systemd 开机自启服务（确保在网络与 DOCA-OFED openibd 服务就绪后自动执行）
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

宿主机脚本就绪后，为什么拉起训练或推理容器时还必须额外注入一组`NCCL`网络环境变量？原因在于：上一步配置的`cma_roce_tos`仅对走`rdma_cm`建连的程序生效，而**`NCCL`默认通过带外`TCP Socket`交换队列信息并直接调用底层`ibverbs`建连（绕过了`rdma_cm`）**。若不显式指定`NCCL_IB_TC=106`和`NCCL_IB_SL=3`，`NCCL`发出的海量梯度报文依然会带着默认的`ToS=0`误入交换机有损队列引发丢包！此外，还需通过`NCCL_IB_QPS_PER_CONNECTION=2`将单条`400G`巨型连接拆分为双并发`QP`子流，打散源端口哈希以缓解骨干层`ECMP`大象流选路撞车（生产平台通常由作业控制器统一自动注入）：

```bash
# RoCEv2 生产作业配套 NCCL 网络服务质量与多 QP 分流环境变量模板
export NCCL_IB_GID_INDEX=3               # 锁定 IPv4 RoCEv2 GID 索引（须与前文 sysfs 核查结果一致）
export NCCL_IB_TC=106                    # 强制数据面报文打上 ToS=106（DSCP 26 + ECT），落入交换机无损队列
export NCCL_IB_SL=3                      # 服务等级对齐硬件 Priority 3 队列
export NCCL_IB_QPS_PER_CONNECTION=2      # 每连接拆分双 QP 并发，缓解 Spine 层 ECMP 静态哈希极化
```

同时由于`RDMA`流量完全绕开了`Linux`内核协议栈，`sar`、`netstat`等常规系统监控工具根本看不到`RDMA`收发包与流控状态。大规模任务运行期间，运维人员需使用`ethtool -S`直接读取网卡芯片内部的硬件寄存器计数器，秒级验证端网无损闭环是否正健康运转在`DCQCN`软调速区间：

```bash
# 实时抓取第 0 轨网卡硬件寄存器中的无损暂停帧、DCQCN 拥塞通知包（CNP）与物理丢包计数
ethtool -S rail0 | grep -E "prio3_pause|cnp|out_of_buffer|rx_discards_phy"
```

| 硬件计数器变化特征 | 运行健康定界 | 根因定位与排查动作 |
| :--- | :---: | :--- |
| **`np_cnp_sent` / `rp_cnp_handled`温和增长，`prio3_pause`极少或偶发** | **黄金健康态** | `ECN / DCQCN`灵敏触发提前软降速，极少撞上`PFC`硬刹车 |
| **`prio3_pause`暴涨但`cnp`恒为`0`** | **严重配置失配** | 交换机`ECN`水线未启或网卡`roce_np/rp`未开，全网靠`PFC`硬顶，随时诱发死锁 |
| **`rx_out_of_buffer`或`rx_discards_phy`持续大于`0`** | **真实物理丢包** | 网卡`PCIe`侧收包拥堵（排查`BIOS IOMMU / ACS`或跨`NUMA`），或联调网络团队查交换机`Headroom`不足 |

## IB路线：子网管理、硬件分区与SHARP加速

![原生InfiniBand专用管理节点OpenSM主备高可用与UFM选型、PKey多租户零损耗硬件分区隔离与ibdiagnet巡检及SHARP交换机网内硬件归约加速实战](https://johng.cn/assets/images/image-6-00d26a549bbc75ed4c27aa9cad000a7b.webp)

若集群采用原生`InfiniBand`架构，硬件底层的信用机制已天然消除了拥塞丢包，日常软件运维重心随之转向**高可用子网管理器（`SM`）**、**`PKey`硬件多租户分区**以及**`SHARP`网内硬件归约加速**三大环节。

### OpenSM主备高可用部署与企业级UFM选型

原生`InfiniBand`交换机自身不运行分布式路由协议，全网必须依靠集中式子网管理器（`SM`）来扫描拓扑、分配`LID`地址并下发转发表：若缺失活跃`SM`，全网网卡都会卡在`PORT_INIT`状态无法通信；反之，若在多台算力节点上随意启动未设优先级的`OpenSM`，又会引发频繁主控权抢占（`SM Handover`）导致训练断流。因此**严禁在普通算力计算节点上安装运行`opensm`**，必须按集群规模二选一部署在专用管理节点：

- **开源轻量级`OpenSM`（主备两台专用管理节点）**：主节点设最高优先级`15`，备节点设`10`，适合几百卡规模的单租户自用集群；
- **企业级平台`NVIDIA UFM`（`Unified Fabric Manager`）**：千卡至万卡集群工业界标配，底层内置增强型高可用`SM`与`SHARP`管理引擎，上层提供亚健康光模块预警、拥塞热力图及供`Kubernetes`动态编排`PKey`分区的标准`REST API`。

采用开源`OpenSM`方案时，需在两台专用`Ubuntu 26.04 LTS`管理节点生成`/etc/opensm/opensm.conf`并重点调优以下四项核心参数：

| `opensm.conf`核心参数 | 调优目的与生产取值意义 |
| :---: | :--- |
| **`sm_priority 15`** | 设定主备竞选优先级（`0 ~ 15`越大越高）；主设`15`、备设`10`可确保主节点稳居`Master`，故障时备机秒级接管 |
| **`routing_engine ftree,updn`** | 替换易失衡的默认最小跳数路由，优先采用胖树感知算法（`ftree`）均衡打散上下行流量，并以无环`updn`算法兜底 |
| **`ar_sl_mask 0xffff`** | 为全部服务等级（`SL`）开启交换机硬件自适应路由（`Adaptive Routing`），按端口实时负载动态选路化解热点 |
| **`sharp_enabled 2`** | 开启子网管理器对交换机`SHARP`网内计算拓扑的发现与管理支持，为后续启用硬件归约加速铺路 |

在两台专用管理节点执行安装与配置初始化：

```bash
# 1. 仅在两台专用 IB 管理节点安装并生成默认 OpenSM 配置文件（严禁在普通算力节点执行！）
sudo apt-get update && sudo apt-get install -y opensm infiniband-diags
sudo opensm --create-config /etc/opensm/opensm.conf

# 2. 修改 /etc/opensm/opensm.conf 四项生产参数（主管理节点 sm_priority 设 15，备管理节点改为 10）
sudo sed -i 's/^sm_priority.*/sm_priority 15/' /etc/opensm/opensm.conf
sudo sed -i 's/^routing_engine.*/routing_engine ftree,updn/' /etc/opensm/opensm.conf
sudo sed -i 's/^ar_sl_mask.*/ar_sl_mask 0xffff/' /etc/opensm/opensm.conf
sudo sed -i 's/^sharp_enabled.*/sharp_enabled 2/' /etc/opensm/opensm.conf
```

### PKey多租户硬件分区配置与全网健康巡检

原生`InfiniBand`网络没有以太网`VLAN`的概念，默认所有节点都同处`0x7fff`默认分区内无阻拦互通。在多团队共用集群时，为防止跨租户`RDMA`内存越权访问或异常流量相互干扰，需通过`OpenSM`配置**`PKey`（`Partition Key`，分区密钥）**——由网卡和交换机芯片在硬件层直接校验每个报文的分区号，实现零性能损耗的物理级隔离。生产通用策略是将默认分区`0x7fff`设为受限成员（`limited`，算力节点仅能与全权限`full`的管理节点通信、算力节点彼此硬件阻断），再按网卡`Port GUID`为每个租户划分专属全互通（`full`）分区。

在主备管理节点编辑`/etc/opensm/partitions.conf`定义分区策略：

```text
# /etc/opensm/partitions.conf
# 1. 默认管理分区（0x7fff）：算力节点默认受限成员（仅能与全权限管理节点通信，彼此物理隔离）
Default=0x7fff, ipoib, sl=0, defmember=limited : ALL=limited, SELF=full;

# 2. 预训练租户 A 专属全互通硬件分区（PKey 0x0001 -> 全权限位显示为 0x8001）
TenantA_Train=0x0001, ipoib, sl=0, rate=10, mtu=5, defmember=full :
    0xb8e92403004599fe=full,
    0xb8e9240300459bd6=full;
```

配置完成后启动`opensm`自动向全网下发转发表与分区表，并搭配三款核心诊断工具完成日常运维巡检——用`sminfo`确认当前活跃主控`SM`身份，用`perfquery -x`读取端口`64`位扩展误码与流量计数，并用官方全网体检利器`ibdiagnet`一键扫描全子网物理拓扑、路由环路、`PKey`一致性及光信号健康度：

```bash
# 1. 在管理节点启用 OpenSM 服务，并在集群任意节点核验活跃 Master SM 身份与本卡获配的 PKey 表
sudo systemctl enable --now opensm
sudo sminfo
cat /sys/class/infiniband/mlx5_0/ports/1/pkeys/{0..3}

# 2. 读取端口 64 位扩展硬件计数器，或运行 ibdiagnet 一键输出全子网拓扑、路由与光链路体检报告
sudo perfquery -x
sudo ibdiagnet -o /tmp/ibdiag_report
```

### 启用sharp_am与NCCL网内硬件归约验证

在常规千卡`AllReduce`梯度同步中，各节点需把梯度张量发往远端机器逐跳累加，大量重复数据在骨干网来回穿梭；启用**`SHARP`（可扩展分层聚合与归约协议）**后，`Quantum-2 / X800`交换机内置的硬件浮点运算单元会在转发途中直接将下属节点上送的梯度求和汇总后再广播下发，将跨机通信量削减近一半、显著提升大规模预训练扩展效率。

在已完成前文`opensm.conf`中`sharp_enabled 2`配置的基础上，落地该加速能力分为两步：先在主管理节点启动聚合管理器守护进程`sharp_am`（负责按训练作业拓扑向各层交换机动态申请与回收硬件归约树资源），随后在计算节点训练任务中结合预置的`nccl-rdma-sharp-plugin`插件，通过环境变量`NCCL_COLLNET_ENABLE=1`激活网内硬件归约通道并用`nccl-tests`实测验证：

```bash
# 1. 在运行主 SM 的专用管理节点（或 UFM Appliance 内）启动 SHARP 聚合管理器服务
sudo systemctl enable --now sharp_am
sudo systemctl status sharp_am --no-pager

# 2. 在 Ubuntu 26.04 计算节点（已随 HPC-X / NGC 容器镜像预置 nccl-rdma-sharp-plugin）
# 运行跨机 nccl-tests 压测，通过 NCCL_COLLNET_ENABLE=1 请求交换机网内硬件归约并打印初始化日志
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
