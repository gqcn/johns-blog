---
slug: "/ai/thousand-gpu-cluster/infiniband-vs-rocev2-and-ofed-topology-practice"
title: "13 | RDMA网络技术路线对比与硬件实操：InfiniBand对比RoCEv2及OFED拓扑管理"
hide_title: true
keywords:
  - 千卡集群实战
  - InfiniBand
  - RoCEv2
  - iWARP
  - 信用流控
  - 无损以太网
  - Quantum-2 QM9700
  - Spectrum-4
  - Broadcom Tomahawk 5
  - OSFP光模块
  - Ubuntu 26.04 LTS
  - DOCA-OFED
  - mlxconfig
  - mlxlink
  - ibv_devinfo
  - ibnetdiscover
  - lldpctl
  - perftest压测
description: "千卡建群面临原生InfiniBand与无损以太网RoCEv2的路线抉择，上架交付更常受困于驱动冲突、固件失配与光模块降速。系统对比主流协议栈、流控延迟与建网成本边界，基于Ubuntu 26.04实操驱动部署、拓扑发现与线速压测。"
toc_max_heading_level: 3
last_update:
  date: "2026-11-30"
---

## 三大RDMA技术路线演进

![RDMA网络技术路线对比与硬件实操全景：涵盖三大协议栈演进、原生InfiniBand信用流控与无损以太网RoCEv2核心差异、交换机与光模块防坑要点及Ubuntu 26.04四步交付体检工具链](<assets/RDMA网络技术路线对比与硬件实操：InfiniBand对比RoCEv2及OFED拓扑管理/image.webp>)

在[RDMA技术架构深度解析](/ai/thousand-gpu-cluster/rdma-architecture-kernel-bypass-zero-copy-verbs)中，我们搞清楚了上层应用是如何通过统一的`Verbs API`、队列对（`QP`）与`Doorbell`门铃机制实现内核旁路和零拷贝的。但落到机房采购清单上，架构师立刻会面对一道决定数千万元预算走向的选择题：**底层物理交换网到底该买原生的`InfiniBand`，还是基于高速以太网的`RoCEv2`**？

从工业标准演进来看，承载同一套上层`Verbs API`的底层硬件协议共有三条技术路线——**`InfiniBand`（简称`IB`）**、**`RoCE`（`RDMA over Converged Ethernet`，含`v1`与`v2`两代）**以及**`iWARP`（`Internet Wide Area RDMA Protocol`）**。它们在软件接口上高度统一，但在传输层、网络层与链路层封装上走出了截然不同的分野：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420, "nodeSpacing": 20, "rankSpacing": 34, "padding": 16, "subGraphTitleMargin": {"top": 12, "bottom": 20}}}}%%
flowchart TB
    TopAPI["统一上层软件接口：libibverbs / librdmacm（NCCL · UCX · MPI 无感调用）"]

    subgraph IB_Stack ["<span style='white-space:nowrap'>① 原生 InfiniBand</span>"]
        direction TB
        IB4["传输层：原生 IB Transport（BTH）"]
        IB3["网络层：IB GRH（跨子网可选）"]
        IB2["链路层：原生 IB L2（16位 LID + 信用流控）"]
        IB1["物理层：专用 IB 网卡 + 专用 IB 交换机"]
        IB4 --- IB3 --- IB2 --- IB1
    end

    subgraph RoCE_Stack ["<span style='white-space:nowrap'>② 以太网融合 RoCEv2（主流）</span>"]
        direction TB
        R4["传输层：复用 IB Transport（BTH）"]
        R3["网络与封装：UDP（端口 4791）+ IPv4/IPv6"]
        R2["链路层：无损以太网 L2（MAC + PFC/ECN）"]
        R1["物理层：RoCE 网卡 + 数据中心无损以太网交换机"]
        R4 --- R3 --- R2 --- R1
    end

    subgraph iWARP_Stack ["<span style='white-space:nowrap'>③ 广域以太网 iWARP</span>"]
        direction TB
        W4["传输适配层：RDMA / DDP / MPA"]
        W3["传输与网络层：硬件卸载 TCP/IP 协议栈"]
        W2["链路层：普通有损标准以太网 L2"]
        W1["物理层：专用 iWARP 网卡 + 普通以太网交换机"]
        W4 --- W3 --- W2 --- W1
    end

    TopAPI --> IB_Stack & RoCE_Stack & iWARP_Stack
```

先用三句话帮大家理清这三条路线在现代智算集群中的真实江湖地位：

1. **`iWARP`为何在千卡大模型训练中难觅踪影**：`iWARP`为了兼容普通有损以太网（无需交换机支持无损流控），把沉重的完整`TCP/IP`状态机硬塞进了网卡芯片。这不仅导致网卡硬件复杂度高、单端口延迟偏大（常见`3 ~ 5`微秒以上），且对大规模多对多并发连接与多播支持薄弱，因此在现代`400G/800G`大模型智算集群中基本已被淘汰，仅见于少量跨地域广域存储复制场景。
2. **`RoCEv1`为何全面让位于`RoCEv2`**：早期的`RoCEv1`直接在二层以太网帧头（`EtherType 0x8915`）里塞入`IB`报文，没有`IP`头，导致数据包根本无法跨越三层路由器，只能在小规模二层广播域里打转。而**`RoCEv2`**在`IB`传输头（`BTH`）外面标准封装了**`UDP`头（固定目的端口`4791`，源端口由网卡哈希生成以支持多路径均衡）+ `IP`头 + 以太网帧头**，天然支持三层`IP`路由大规模组网，成为以太网路线的一统标准。
3. **真正的巅峰对决只在原生`InfiniBand`与`RoCEv2`之间展开**：两者共享完全相同的上层`IB`传输层逻辑，核心差异全部浓缩在“如何保证不丢包”、“如何寻址路由”与“软硬件生态成本”三大维度上。

## IB与RoCEv2核心差异

要理解为什么一线团队常说“`IB`省心但贵、`RoCEv2`性价比高但吃网络内功”，只需把两者的三大底层基因拆开对照。

### 无损流控哲学：信用预约制对比刹车通知制

`RDMA`网卡为了极致精简片上硬件逻辑，早期普遍采用极其朴素的回退`N`帧（`Go-Back-N`）重传机制——链路上哪怕只丢掉千分之一的数据包，吞吐量也会断崖式暴跌。因此无论选哪条路线，**底层物理网络都必须做到零拥塞丢包（无损传输）**，但两者的实现哲学截然相反：

- **`InfiniBand`采用链路层原生“信用流控（`Credit-Based Flow Control`——先占座再发车）”**：每对相连端口在初始化时就互报自家接收缓冲区还剩多少空位（称为信用额度`Credit`）。发送端硬件每发出一批字节就扣减信用，如果算出来对端缓冲快满了，**发送端根本不会把包发上光纤**；直到对端把包转走腾出空位、顺着反向控制帧捎回新的信用额度后，发送端才继续发包。从物理机制上就杜绝了缓冲区溢出的可能，完全无需人工调参。

![InfiniBand链路层基于信用的无损流量控制机制：接收端实时向发送端反馈剩余接收缓冲区信用额度（Credits Returned），发送端据此严格受控发包从而物理杜绝溢出丢包](<../../../../800-基础架构/200-RDMA/assets/2000-InfiniBand vs RoCE/image-2.webp>)

- **`RoCEv2`采用无损以太网“反应式暂停与拥塞降速（`PFC + ECN/DCQCN`——看水线踩刹车）”**：标准以太网天生是“闭着眼先发、满了就丢”的有损协议。为了不丢包，`RoCEv2`必须在以太网交换机上配置两道防线：先靠`ECN`（显式拥塞通知）在队列半满时给报文打标，通知源网卡平滑降速（`DCQCN`）；万一突发洪峰太猛快要溢出了，下游交换机立刻向上游发送`IEEE 802.1Qbb PFC`暂停帧紧急踩死刹车。这套机制性能同样强劲，但非常考验交换机水线、光缆延迟预留与防死锁调优功底。

### 寻址控制面：集中式总调度对比分布式自治

- **`InfiniBand`是“全局高德地图总控（集中式子网管理器`SM`）”**：`IB`交换机本身极其纯粹轻巧，不跑复杂的`OSPF`或`BGP`分布式路由协议，而是由集群里运行的集中式**子网管理器（`Subnet Manager`，如开源`OpenSM`或企业级`NVIDIA UFM`）**统一扫描全网拓扑，为每个端口下发精简的`16`位本地地址（`LID`），并直接把算好的线性转发表刷入所有交换机。由于报头极短且纯二层`LID`查表极快，单台`IB`交换机的端口转发延迟仅约**`130`纳秒**！
- **`RoCEv2`是“分布式路口自治（标准`BGP`路由）”**：完全复用云数据中心最成熟的分布式三层`IP`架构（普遍采用`eBGP`路由协议），每台交换机独立维护路由表并按`UDP/IP`五元组做等价多路径（`ECMP`）转发。单跳交换机切通（`Cut-Through`）延迟通常在**`400 ~ 800`纳秒**左右，略高于`IB`，但胜在与现有云网络运维体系一脉相承。

将`InfiniBand`与`RoCEv2`在千卡集群选型中的核心指标汇总对比如下：

| 选型评估维度 | 原生`InfiniBand`（`NDR 400G / XDR 800G`） | 无损以太网`RoCEv2`（`400GbE / 800GbE`） |
| :---: | :--- | :--- |
| **底层封装与寻址** | 原生`IB`帧，基于`16`位`LID`与`64`位`GUID`查表转发 | `UDP(4791) + IP + Ethernet`帧，基于`IP / MAC / GID`路由 |
| **无损保证机制** | 物理/链路层原生**信用流控（`Credit-Based`）**，开箱零丢包 | 依赖**`PFC`暂停帧 + `ECN / DCQCN`**端网协同，需精细调参 |
| **单跳交换机延迟** | **极致超低（约`130 ns`）** | 亚微秒级（约`400 ~ 800 ns`） |
| **控制平面与高级特性** | 集中式子网管理器（`OpenSM / UFM`），原生支持逐包自适应路由与**`SHARP`网内计算加速** | 分布式三层路由（`BGP`）；传统`ECMP`易哈希极化，新一代`AI`以太网（如`Spectrum-X`或`Tomahawk 5 DLB`）已补齐动态路由 |
| **硬件生态与总成本** | 单一厂商（`NVIDIA`）闭环生态，交换机与专用光模块造价高昂 | 开放多厂商生态（`Broadcom`、`NVIDIA`、`Arista`、新华三、华为、锐捷等），**整网采购成本通常低`25% ~ 45%`** |
| **典型适用场景** | 预算充裕、追求极致`MFU`与极速交付的旗舰基座预训练集群 | 具备扎实网络工程团队的大中型企业智算中心、训推一体云平台 |

## 交换芯片与高速光互连选型

敲定了协议路线，机柜里具体要上架哪些交换机与光模块硬件？这里带大家认准当前千卡集群最核心的三类物理设备。

### 两大阵营主力交换机硬件

在**原生`InfiniBand`阵营**，绝对统治千卡集群的是`NVIDIA Quantum-2 QM9700`（`400Gb/s NDR`）及其演进代`Quantum-X800`（`800Gb/s XDR`）。以`1U`紧凑机身交付的`QM9700`为例，前面板整齐排布了`32`个双通道（`Twin-Port`）`OSFP`高速笼位——每个笼位内含两组独立光电通道，合计单机提供**`64`个`400Gb/s NDR`无阻塞端口**（双向交换容量高达**`51.2 Tb/s`**），并内置第`3`代`SHARP`硬件归约引擎：

![NVIDIA Quantum-2 QM9700 400Gb/s NDR InfiniBand交换机硬件实拍：1U标准机架机身前面板紧凑排布32个双端口OSFP光模块笼（合计提供64个400G无阻塞端口），右侧集成带外管理口与状态指示灯](<assets/RDMA网络技术路线对比与硬件实操：InfiniBand对比RoCEv2及OFED拓扑管理/image-1.webp>)

而在**无损以太网`RoCEv2`阵营**，交换机的灵魂在于内部的商用转发`ASIC`芯片。当前`51.2 Tb/s`世代（单机支持`64 × 800GbE`或一分二拆分为`128 × 400GbE`）主要由两大主力芯片领衔：

1. **`Broadcom Tomahawk 5`开放生态阵营**：从早期的`Tomahawk 3`（`12.8T`）、`Tomahawk 4`（`25.6T`）一路演进至`5nm`工艺的**`Tomahawk 5`（`51.2 Tb/s`）**，被`Arista`、思科以及国内主流白盒与品牌交换机广泛采用，支持认知路由（`Cognitive Routing` / `DLB`动态负载均衡）以破解`RoCEv2`多路径不均难题；
2. **`NVIDIA Spectrum-4`专精以太网阵营**：代表机型为`2U`高度的**`Spectrum-4 SN5600`**（提供`64`个`800GbE OSFP`端口与`160 MB`全共享吸收缓存），配合`ConnectX-7 / SuperNIC`网卡组成`Spectrum-X`无损`AI`以太网平台，在以太网帧上实现了逐包喷洒（`Packet Spraying`）与网卡乱序重组。

![数据中心以太网交换芯片容量演进路线：从早期Trident系列逐步跃升至12.8T Tomahawk 3、25.6T Tomahawk 4及当前千卡RoCEv2主力51.2T（64×800GE）Tomahawk 5](<../../../../800-基础架构/200-RDMA/assets/2000-InfiniBand vs RoCE/image-5.webp>)

![搭载Spectrum-4芯片的NVIDIA SN5600高密无损以太网交换机前面板实拍：2U机身密集排布64个800GbE OSFP光模块笼，具备51.2Tb/s双向交换容量](<../../100-一、引言：AI演进脉络与千卡基础设施全景/200- 1.2 千卡智算基础设施全局蓝图/assets/千卡智算中心硬件资源谱系全景：异构算力节点、四网隔离、分级存储与高密液冷机房/image-4.webp>)

### 高速光模块与线缆选型防坑：Finned-Top对比Flat-Top

在`400G / 800G`超高频`PAM4`信号时代，光模块与光纤早已不是不起眼的“配件”——它们往往占到整张参数计算网硬件采购成本的**`35% ~ 50%`**，更是日后线上发生链路闪断（`Link Flapping`）和降速的头号故障源！选型时务必分清介质距离与散热壳体形态：

![插入高密交换机笼位的带散热鳍片顶盖（Finned-Top）OSFP高速光模块实拍：模块顶部直接一体成型纵向金属散热齿以导出高功率DSP与激光器热量，前端配备蓝色拉环与MPO光纤接口](<assets/RDMA网络技术路线对比与硬件实操：InfiniBand对比RoCEv2及OFED拓扑管理/image-2.webp>)

| 互连介质类别 | 典型接口规格示例 | 适用传输距离 | 功耗与成本特征 | 机房典型布线位置 |
| :---: | :--- | :---: | :---: | :--- |
| **无源/有源高速铜缆**<br/>（`DAC` / `ACC`） | `OSFP / QSFP112`直连铜缆 | **`0.5 ~ 3`米** | **零光电转换功耗（`<0.1W`）、零延迟、成本极低** | 同机柜内服务器至柜顶（`ToR`）交换机超短距直连 |
| **有源光缆 / 多模短距光模块**<br/>（`AOC` / `SR4·SR8`） | `850nm`多模 + `OM4`光纤<br/>（`MPO-12 APC`斜面头） | **`3 ~ 50`米**（最高`100m`） | 单模块功耗`9 ~ 16W`，性价比适中 | **同一个`SU`单元内邻近机柜服务器至居中`Leaf`交换机** |
| **单模中长距硅光模块**<br/>（`DR4 / DR8 / FR4`） | `1310nm`单模 + `OS2`黄纤 | **`100 ~ 500`米**（至`2km`） | 单模块功耗`12 ~ 18W+`，造价最为昂贵 | **跨机柜列`Leaf`至`Spine`核心层、跨机房模块互联** |

:::warning 硬件上架避坑：切勿混插Finned-Top（带鳍片）与Flat-Top（平顶）OSFP光模块！
采购`OSFP`光模块时有一个极易踩中导致无法插拔甚至烧毁过热的物理细节（如上图所示）：
- **交换机侧通常要求`Finned-Top`（顶部自带一体成型金属散热鳍片）**：风冷`Quantum-2`或`Spectrum-4`交换机笼位上方预留了风道，直接靠模块自带鳍片散热；
- **服务器网卡侧（如`ConnectX-7 / ConnectX-8`）及液冷交换机则要求`Flat-Top`（平顶无鳍片）**：因为网卡笼位内部自带弹性骑跨式散热器贴合模块平顶！如果买错型号，带鳍片的模块根本塞不进平顶网卡笼位；反之把平顶模块插进风冷交换机则会因贴不到散热片瞬间过热关断。此外，多模与单模`MPO`光纤普遍采用防反射的**`APC`（绿色`8°`斜面研磨头）**，严禁与普通平面头（`UPC`）强行混插以免刮伤光端面！
:::

## Ubuntu 26.04驱动栈部署

硬件上架连好光纤后，进入裸机软件交付环节。在`Linux`服务器上驱动`NVIDIA ConnectX`高速网卡，通常有两条路线可选：**操作系统内核自带驱动（`Inbox Driver` + `rdma-core`）**，或者安装官方完整的**`NVIDIA DOCA-OFED`（即`DOCA-Host`网络栈，已全面接替传统的`MLNX_OFED`独立安装包）**。

在千卡生产集群中，**强烈推荐统一部署`DOCA-OFED`驱动栈**：它不仅包含最新优化的`mlx5_core / mlx5_ib`内核模块与`GPUDirect RDMA`桥接组件（`nvidia-peermem`及完善的新内核`DMA-BUF`支持），还一次性配齐了固件管理、链路诊断与`QoS`流控工具链。更棒的是，在**`Ubuntu 26.04 LTS`（`Resolute Raccoon`）**上，`Canonical`已与`NVIDIA`深度合作提供了按内核分支预匹配的官方仓库支持，彻底告别了过去手工解压源码包编译翻车的历史。

下面给出在`Ubuntu 26.04 LTS`八卡裸金属节点上安装并锁定`DOCA-OFED`及配套硬件诊断套件的标准操作流程：

```bash
# 1. 确认系统版本、运行内核及 PCIe 总线上识别到的 Mellanox/NVIDIA 高速网卡数量
lsb_release -a && uname -r
lspci | grep -iE "Mellanox|Infiniband|ConnectX"

# 2. 添加 Canonical 与 NVIDIA 联合维护的 DOCA 稳定软件源（离线机房也可挂载官方 doca-host ubuntu2604 本地 deb 仓库）
sudo apt-get update
sudo apt-get install -y software-properties-common linux-headers-$(uname -r) dkms
sudo add-apt-repository -y ppa:canonical-nvidia/doca-stable
sudo apt-get update

# 3. 安装匹配 generic 内核的 DOCA-OFED 核心栈，以及固件、链路诊断、拓扑发现与压测工具包
sudo apt-get install -y \
  doca-ofed-generic \
  infiniband-diags \
  perftest \
  mstflint \
  mlnx-tools \
  lldpd

# 4. 冻结 DOCA-OFED 核心元包版本，与 GPU 驱动一样防止后台自动升级引发模块失配
sudo apt-mark hold doca-ofed-generic

# 5. 重启服务器加载新版 mlx5_core / mlx5_ib 内核驱动模块，并启用开源/服务守护进程
sudo reboot
```

重启上线后，第一时间核验驱动栈版本与开机服务状态：

```bash
# 核验 mlx5_core 驱动版本（确保已切换为 DOCA-OFED 版本而非旧版 Inbox 驱动）及核心模块加载
modinfo mlx5_core | grep -E "^filename|^version"
lsmod | grep -E "mlx5_ib|ib_uverbs|rdma_cm"

# 若为 RoCEv2 以太网集群，确保 lldpd 邻居发现守护进程已自启就绪
sudo systemctl enable --now lldpd
```

## 网卡模式、固件与光模块巡检

驱动跑起来之后，新节点入群前必须闯过三道硬件体检关：**确认`VPI`协议模式一致、对齐网卡固件版本、筛查光模块衰耗与误码**。

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 500, "nodeSpacing": 18, "rankSpacing": 24, "padding": 14}}}%%
flowchart LR
    S1["① 模式与固件对齐<br/>mst / mlxconfig 切 IB·ETH<br/>mlxfwmanager 核对固件"] ==> S2["② 协议设备自检<br/>ibv_devinfo / ibstat<br/>核对 PORT_ACTIVE 与 MTU"] ==> S3["③ 光模块物理诊断<br/>mlxlink 查收发光功率<br/>核对 BER 误码与 FEC"] ==> S4["④ 拓扑与线速验收<br/>ibnetdiscover / lldpctl<br/>perftest 压满线速与 GDR"]
```

### 切换VPI双模网卡类型与固件一致性巡检

`NVIDIA ConnectX-6 / ConnectX-7 / ConnectX-8`中的`VPI`（`Virtual Protocol Interconnect`）型号天生是“双面手”——同一块物理网卡既能跑原生`InfiniBand`，也能跑以太网`RoCEv2`！很多新服务器到货时，出厂默认处于`IB(1)`模式，插进`RoCEv2`以太网交换机后灯死活不亮，此时只需用`mlxconfig`（或开源版`mstconfig`）修改非易失配置并冷重启即可：

```bash
# 1. 启动 MST 设备映射服务并查看整机所有高速网卡的 PCI 地址与设备路径（若用开源 mstflint 则无需 mst start，直接用 PCI 号如 1b:00.0）
sudo mst start
sudo mst status -v

# 2. 批量核查整机所有网卡的型号（PSID）与当前固件版本（fw_ver）是否全集群严格一致
sudo mlxfwmanager --query
# （或使用 mstflint 工具查询单卡：sudo mstflint -d 1b:00.0 q）

# 3. 查询指定网卡当前的链路层工作模式（LINK_TYPE_P1：1 代表 InfiniBand，2 代表 Ethernet/RoCE）
sudo mlxconfig -d /dev/mst/mt4129_pciconf0 query | grep -E "LINK_TYPE|SRIOV_EN|NUM_OF_VFS"

# 4. 【按需执行】若需将 VPI 网卡从默认 IB 模式切换为 RoCE 以太网模式（执行后需冷重启或 mlxfwreset 生效）：
sudo mlxconfig -d /dev/mst/mt4129_pciconf0 -y set LINK_TYPE_P1=2
```

### 解读ibv_devinfo设备状态与常见疑问

接下来，使用通用工具`ibv_devinfo`核查本机所有`RDMA`端口的协议激活状态（不论`IB`还是`RoCEv2`皆适用）：

```bash
# 查看整机所有 RDMA 设备摘要列表，并打印第 0 号算力网卡详情
ibv_devices
ibv_devinfo -d mlx5_0
```

健康就绪的`400Gb/s`端口在**原生`InfiniBand`环境**与**`RoCEv2`以太网环境**下的关键字段差异十分鲜明，一眼就能分辨：

| `ibv_devinfo`关键输出项 | 原生`InfiniBand`健康基线值 | `RoCEv2`以太网健康基线值 | 异常状态与排障线索提示 |
| :---: | :--- | :--- | :--- |
| **`transport`** | `InfiniBand (0)` | **`InfiniBand (0)`（正常！）** | 两者共用同一套`IB Verbs`传输层，故`RoCE`此处亦恒显示`InfiniBand` |
| **`link_layer`** | **`InfiniBand`** | **`Ethernet`** | **区分`IB`与`RoCE`的唯一铁证字段**；若与交换机类型不符需用`mlxconfig`切换 |
| **`state`** | **`PORT_ACTIVE (4)`** | **`PORT_ACTIVE (4)`** | `PORT_DOWN (1)`表示物理光路未通；`IB`下卡在`PORT_INIT (2)`说明子网管理器（`SM`）未运行！ |
| **`active_mtu`** | `4096 (5)` | **`4096 (5)`** | 若`RoCE`显示`1024 (3)`，说明宿主机以太网口`MTU`仍停留在默认`1500`，未开启巨型帧（需设为`4200`或`9000`）！ |
| **`sm_lid` / `port_lid`** | 均大于`0`（如`sm_lid: 1, port_lid: 42`） | 恒为`0`（以太网靠`IP/GID`寻址） | `IB`环境下`port_lid: 65535`或`sm_lid: 0`代表未拿到子网管理器下发的地址 |

### 使用mlxlink透视光模块收发光衰与误码（一线排障杀手锏）

机房里最隐蔽的“亚健康杀手”莫过于光纤端面沾灰或弯折过大——端口表面上看是`PORT_ACTIVE`，但光功率逼近接收下限、底层误码狂飙，跑千卡训练时就会偶发超时断连。使用`mlxlink`（开源`mstflint`对应`mstlink`）即可直接读取光模块内部的数字诊断监控（`DDM / DOM`）传感器：

```bash
# 读取 mlx5_0 网卡的光模块型号、通道速率、收发光功率（dBm）、信噪比与误码/FEC 统计
sudo mlxlink -d mlx5_0 -m -c -e
```

巡检输出时重点盯住以下四个核心物理层指标：

1. **`Operational Info -> Speed`**：确认真正协商到了满速`NDR (400G / 4x100G)`或`400G_4X`，严防因单通道损坏自动降级成`200G_2X`半速运行；
2. **`Rx Power / Tx Power (dBm)`（各通道收发光功率）**：短距光模块正常接收光功率通常在**`-4.0 dBm ~ +2.0 dBm`**之间；一旦某条通道跌破**`-8.0 ~ -10.0 dBm`**或各通道之间相差超过`3 dB`，必须立即用光纤清洁笔清洁`MPO`端面或更换跳线；
3. **`Raw Physical BER`与`Effective Physical Errors`**：现代`400G PAM4`链路必开前向纠错（`RS-FEC`），少量原始物理误码会被`FEC`硬件自动纠回，但**纠错后有效误码（`Effective Errors`）必须严格为`0`**！

## 全网拓扑探测与线速基准压测

### 拓扑发现实操：ibnetdiscover对比lldpctl

当几十上百台八卡服务器共上千根光纤插进机柜后，怎么在终端里瞬间核对“有没有插错交换机端口（错轨）”？这正是`InfiniBand`与`RoCEv2`日常运维体感差异最大的地方：

- **在`InfiniBand`集群中——任意节点一条命令纵览全网（`ibnetdiscover`）**：得益于集中式子网管理器（`SM`）掌握着全网连接图，只需在任意一台计算节点执行`ibnetdiscover`，就能一次性拉出整座集群所有交换机与每张网卡的端口级连线拓扑！
- **在`RoCEv2`以太网集群中——依靠`LLDP`协议逐跳探测直连邻居（`lldpctl`）**：分布式以太网没有全局`SM`，计算节点只能通过二层链路层发现协议（`LLDP`）听到“我对面连着哪台`Leaf`交换机的哪个端口”，跨节点全网拓扑需由运维平台汇总各节点`lldpctl` JSON输出拼装而成。

两套环境下的标准拓扑核查指令如下：

```bash
# 【场景一：InfiniBand 集群】直接向 SM 查询全网交换机与 HCA 端口连接拓扑（加 -p 输出精简端口映射表）
sudo ibnetdiscover -p | head -n 25
sudo ibswitches    # 快速列出全网已识别的所有 Quantum 交换机 GUID 与名称

# 【场景二：RoCEv2 以太网集群】通过 lldpctl 查看本机 8 张算力网口各自对端直连的 Leaf 交换机名、端口号与 VLAN
sudo lldpctl -f keyvalue | grep -E "chassis.name|port.id|port.descr|vlan.vlan-id"
# （自动化巡检脚本推荐输出标准 JSON：sudo lldpctl -f json）
```

### 使用perftest执行单卡线速、延迟与显存直通基准压测

所有链路与拓扑核对无误后，上线前的最后一道硬指标验收是使用行业标准微基准套件**`perftest`**（包含`ib_write_bw`、`ib_read_bw`、`ib_send_bw`及对应的`*_lat`延迟测试），脱离上层复杂业务，直接检验两台服务器网卡之间的纯粹硬件极限。

在`Ubuntu 26.04 LTS`八卡节点上执行`perftest`时，务必绑定网卡同侧的`NUMA`节点，以消除跨`CPU`插槽内存访问干扰（假设`mlx5_0`与`GPU 0`均归属`NUMA 0`）：

```bash
# ==================== 1. 跨机单口线速吞吐压测（ib_write_bw） ====================
# 【节点 A：服务端】（RoCEv2 环境加 -x 3 指定 IPv4 RoCEv2 GID；原生 IB 环境去掉 -x 3 即可）
numactl --cpunodebind=0 --membind=0 \
  ib_write_bw -d mlx5_0 -x 3 -q 4 -s 65536 -D 10 --report_gbits -F

# 【节点 B：客户端】连接节点 A 管理/专网 IP，开启 4 个并发 QP (-q 4) 持续压测 10 秒 (-D 10)，-F 忽略 CPU 降频警告
numactl --cpunodebind=0 --membind=0 \
  ib_write_bw -d mlx5_0 -x 3 -q 4 -s 65536 -D 10 --report_gbits -F 192.168.100.11

# ==================== 2. 跨机小包半往返延迟压测（ib_write_lat） ====================
# 服务端：ib_write_lat -d mlx5_0 -x 3 -s 2 -n 10000 -F
# 客户端：ib_write_lat -d mlx5_0 -x 3 -s 2 -n 10000 -F 192.168.100.11

# ==================== 3. 叠加 GPUDirect RDMA 显存直通压测 ====================
# 在支持 Linux 原生 DMA-BUF 的 Ubuntu 26.04 (nvidia-open 驱动) 上，直接压测“远端 GPU0 显存 -> 本端 GPU0 显存”：
# 服务端：ib_write_bw -d mlx5_0 -x 3 --use_cuda=0 --use_cuda_dmabuf -q 4 --report_gbits -F
# 客户端：ib_write_bw -d mlx5_0 -x 3 --use_cuda=0 --use_cuda_dmabuf -q 4 --report_gbits -F 192.168.100.11
```

跑完压测后，如何判断手里的这张`200G / 400G / 800G`网卡到底合不合格？由于底层存在协议报头（`Ethernet + IP + UDP + BTH`或`IB LRH + BTH`）开销，有效载荷峰值约为物理标称线速的`94% ~ 98%`。对照下表基线即可一眼定乾坤：

| 网卡端口代际规格 | 物理标称线速 | `ib_write_bw`健康有效带宽基线 | 同`Leaf`交换机下`2B`小包典型延迟（`t_avg`） | 未达标高频根因速查 |
| :---: | :---: | :---: | :---: | :--- |
| **`HDR` / `200GbE`** | `200 Gb/s` | **`190 ~ 196 Gb/s`**（约`23.8 ~ 24.5 GB/s`） | `IB ~1.0–1.3 μs` · `RoCEv2 ~1.5–2.0 μs` | `PCIe`插在了`Gen4 x8`半速槽位 |
| **`NDR` / `400GbE`** | `400 Gb/s` | **`380 ~ 394 Gb/s`**（约`47.5 ~ 49.2 GB/s`） | `IB ~0.9–1.2 μs` · `RoCEv2 ~1.4–1.9 μs` | 1. 跨`NUMA`绑定或`BIOS`未关`IOMMU/ACS`；<br/>2. `RoCE`网口`MTU`未改巨型帧（`1500`导致降速）；<br/>3. 单`QP`流水线深度不足（建议`-q 2`或`-q 4`） |
| **`XDR` / `800GbE`** | `800 Gb/s` | **`755 ~ 785 Gb/s`**（约`94.5 ~ 98.0 GB/s`） | `IB ~0.8–1.1 μs` · `RoCEv2 ~1.3–1.8 μs` | 宿主机未满足`PCIe Gen6 x16`（或双`Gen5 x16`）全带宽 |

## 总结

从技术路线权衡到`Ubuntu 26.04 LTS`单节点网卡验收，我们可以将本篇的核心工程经验提炼为三条实战准则：

1. **按场景理性抉择`IB`与`RoCEv2`**：原生`InfiniBand`赢在链路层信用流控天成、`130ns`级超低交换延迟、集中式`SM`管理与`SHARP`网内归约，是旗舰预训练集群的省心之选；`RoCEv2`则依托开放`51.2T`商用以太网生态（如`Tomahawk 5`与`Spectrum-4`）大幅降低建网成本，只要驯服好无损流控，完全能胜任千卡规模训推重任。
2. **严控物理互连形态与固件一致性**：按机柜间距精准搭配`DAC`铜缆、`AOC / SR`多模光模块与`DR / FR`单模硅光模块，严格区分交换机侧`Finned-Top`与网卡侧`Flat-Top`散热壳体；通过`DOCA-OFED`仓库统一锁版，并用`mlxconfig`与`mlxfwmanager`确保全网协议模式与固件版本零偏差。
3. **坚持光功率、拓扑与线速三重体检**：新机入群绝不能只看网口灯亮，必须依次跑通`ibv_devinfo`（核验`PORT_ACTIVE`与`4096 MTU`）、`mlxlink`（筛查收发光衰与纠后零误码）、`ibnetdiscover / lldpctl`（核对交换机端口连线）以及`perftest`（验证`400G`端口跑上`380 Gb/s+`且`GPUDirect RDMA`满速生效），把单点隐患彻底拦截在集群组网之前。

## 参考资料

- [NVIDIA DOCA-Host Installation Guide for Ubuntu Linux](https://docs.nvidia.com/doca/sdk/doca+host+installation+and+upgrade/index.html)
- [Canonical & NVIDIA DOCA-OFED Integration Documentation on Ubuntu](https://documentation.ubuntu.com/server/how-to/networking/install-doca/)
- [NVIDIA Firmware Tools (MFT) User Manual: mlxconfig, mlxlink & mlxfwmanager](https://docs.nvidia.com/networking/display/mftv4300)
- [Linux RDMA Perftest Microbenchmarks Official Repository](https://github.com/linux-rdma/perftest)
