---
slug: "/ai/thousand-gpu-cluster/four-plane-isolation-fat-tree-and-rail-optimized-network"
title: "14 | 千卡智算集群网络架构设计：四网物理隔离、Spine-Leaf胖树与Rail轨道优化组网"
hide_title: true
keywords:
  - 千卡集群实战
  - 千卡网络架构
  - 四网物理隔离
  - 参数计算网
  - 高速存储网
  - 带内业务网
  - 带外管理网
  - Clos网络
  - Spine-Leaf胖树
  - 无阻塞收敛比
  - Rail-Optimized
  - 轨道优化组网
  - 可扩展单元SU
  - PXN跨轨转发
  - Ubuntu 26.04 LTS
  - Netplan多网卡配置
  - ARP串扰防护
description: "将上百台八卡服务器连成千卡集群时，多流混跑干扰、汇聚带宽收敛与跨柜多跳绕路会让集合通信效率骤降。从流量脾气隔离切入，完整设计四平面物理专网，定量推导两层胖树无阻塞交换配比，落地八轨同轨优化组网与节点多网卡编址基线。"
toc_max_heading_level: 3
last_update:
  date: "2026-11-30"
---

## 四平面物理隔离架构设计

![千卡智算集群网络架构设计全景：串联参数网、存储网、业务网与带外管理网四平面物理隔离，推导两层Clos胖树1:1无阻塞配比，落地八轨同轨优化组网与Ubuntu 26.04多网卡基线](<assets/千卡智算集群网络架构设计：四网物理隔离、Spine-Leaf胖树与Rail轨道优化组网/image.webp>)

在单机实验阶段完成单张`400Gb/s`网卡的驱动调测与`perftest`压测并非难事；真正的工程分水岭在于：**如何把`128`台八卡智算服务器、超过`1,500`个高速网口与数十台核心交换机，编织成一张`1,024`张`GPU`同时全速吞吐也绝不堵车的超级网络**。

在[硬件资源谱系全景](/ai/thousand-gpu-cluster/hardware-architecture-spectrum-compute-network-storage-cooling)中我们曾初识八卡服务器的后窗网口布局。当真正进入千卡集群详细网络规划阶段时，首要铁律就是彻底摒弃传统云计算“一张大网划`VLAN`混跑一切”的省钱思维，严格落地**四网物理隔离架构**。

![八卡智算服务器后窗四平面网口物理隔离实拍：中部竖向排列8张单口400G参数计算网卡，左右两侧分置双口高速存储网卡、双口带内业务管理网卡及独立RJ45 BMC带外网口](<../../100-一、引言：AI演进脉络与千卡基础设施全景/200- 1.2 千卡智算基础设施全局蓝图/assets/千卡智算中心硬件资源谱系全景：异构算力节点、四网隔离、分级存储与高密液冷机房/image-3.webp>)

为什么靠交换机`VLAN`和优先级队列（`QoS`）软隔离在千卡场景下必定翻车？根源在于四类流量的**突发形态、容忍延迟与故障爆炸半径截然对立**：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 520, "nodeSpacing": 18, "rankSpacing": 26, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart LR
    subgraph NodeNICs ["<span style='white-space:nowrap'>单台八卡节点网卡配置</span>"]
        direction TB
        N_Comp["8 × 400G/800G 算力网卡<br/>（rail0 ~ rail7，1:1 配对 GPU）"]
        N_Stor["1~2 × 200G/400G 存储网卡<br/>（stor0 / stor1）"]
        N_Biz["2 × 25G/100G 以太网卡<br/>（LACP 聚合 bond0）"]
        N_BMC["1 × 1GbE RJ45 独立管理口<br/>（直连主板 BMC 芯片）"]
    end

    N_Comp ==>|"1:1 无阻塞 · 微秒级零丢包"| F_Comp["① 参数计算专网（Compute Fabric）<br/>独立 IB / RoCEv2 叶脊矩阵<br/>仅跑跨机 AllReduce · AllToAll · KV Cache"]
    N_Stor ==>|"按存储吞吐配比 · 扛大块突发"| F_Stor["② 高速存储专网（Storage Fabric）<br/>独立 RDMA 存储交换网<br/>专跑语料流式加载与 TB 级 Checkpoint 写盘"]
    N_Biz ==>|"高可用双上联 · 隔离南北杂流"| F_Biz["③ 带内业务与管控网（In-Band Network）<br/>标准 TCP/IP 叶脊以太网<br/>承载调度心跳 · 50GB 镜像拉取 · 在线 API"]
    N_BMC -.->|"物理完全解耦 · 带外应急生命线"| F_BMC["④ 带外管理网（OOB BMC Network）<br/>独立千兆管理交换机<br/>承载 IPMI/Redfish 远程开关机 · 传感器遥测"]
```

四张物理专网的规划参数、收敛配比与设计边界对照如下：

| 物理网络平面 | 单机典型端口配置 | 协议与`MTU`基线 | 收敛比设计准则 | 物理隔离解决的核心生产痛点 |
| :---: | :--- | :--- | :---: | :--- |
| **参数计算网** | `8 × 400G`（或`800G`） | `IB`或无损`RoCEv2`<br/>`MTU 4096 / 4200+` | **`1 : 1`严格无阻塞** | 杜绝任何非集合通信包抢占微秒级同步交换机芯片缓存，消除千卡锁步空等 |
| **高速存储网** | `1~2 × 200G/400G` | `RDMA`（`IB / RoCEv2`）<br/>`MTU 4096 / 9000` | `1 : 1`至`2 : 1` | 彻底隔离每隔数十分钟爆发一次的数`TB`级`Checkpoint`并发落盘洪峰 |
| **带内业务网** | `2 × 25G/100G`（`Bond`） | 标准`TCP/IP`以太网<br/>`MTU 1500`或`9000` | `2 : 1`至`4 : 1` | 防止批量拉取数十`GB`容器镜像、日志采集或`API`公网流量冲击训练内网；同时承接`NCCL`首阶段`TCP`握手 |
| **带外管理网** | `1 × 1GbE RJ45` | `IPMI / Redfish / SSH`<br/>`MTU 1500` | 独立低速管理网 | 宿主机内核死锁、`OOM`或网卡驱动崩溃失联时，仍可带外看控制台与硬重启 |

## Spine-Leaf胖树与收敛比推导

在四张专网中，设计难度最高、投资占比最大的是**参数计算网**。为什么所有现代千卡集群都众口一词地选择**无阻塞`Spine-Leaf`胖树（`Clos Fat-Tree`）**，而不是传统企业网常见的“接入—汇聚—核心”三层树？

### 算懂网络“收敛比”：为什么传统云网络会卡死大模型

在传统微服务数据中心里，同一机柜里的业务主机很少在同一毫秒齐刷刷对外喷射满速流量。为了节省昂贵的核心交换机，网络工程师普遍采用**`3 : 1`甚至`4 : 1`的超额订阅收敛比（`Oversubscription Ratio = 接入层下行总带宽 ÷ 上联骨干总带宽`）**——就好比小区门口修一条`3`车道马路，就已经足够应付小区里`12`栋楼居民错峰上下班。

但大模型预训练与`MoE`推理恰恰是网络界的极端反例：当`1,024`张`GPU`撞上同步集合通信屏障时，所有机器在同一微秒同时踩满油门向外发包！如果接入交换机下行接了`32 × 400G = 12.8 Tb/s`服务器，上行却只留了`8 × 400G = 3.2 Tb/s`去连汇聚层（`4 : 1`收敛），跨机柜集合通信有效带宽当场就会被削掉**`75%`**，整座价值数亿元的算力集群瞬间变成昂贵的电暖器。

因此，千卡参数计算网必须采用源于电话交换网数学理论的**`Clos`等宽叶脊胖树（`Spine-Leaf Fat-Tree`）**，死守**`1 : 1`无阻塞收敛比**——即每一台接入交换机（`Leaf`）向下连接服务器的总带宽，与向上连接骨干交换机（`Spine`）的总带宽完全相等：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 360, "nodeSpacing": 24, "rankSpacing": 30, "padding": 16, "subGraphTitleMargin": {"top": 12, "bottom": 20}}}}%%
flowchart LR
    subgraph BadTree ["<span style='white-space:nowrap'>反例：传统 4:1 收敛网络（上行收窄瓶颈）</span>"]
        direction TB
        B_Core["上层汇聚交换机"]
        B_Leaf["接入交换机（ToR）<br/>上联仅 8×400G · 下联 32×400G"]
        B_Node["千卡同步突发塞爆上行口<br/>跨柜有效吞吐跌剩 25%"]
        B_Core ===|"仅 3.2 Tb/s"| B_Leaf ===|"12.8 Tb/s 齐发"| B_Node
    end

    subgraph ClosTree ["<span style='white-space:nowrap'>标准基线：1:1 无阻塞 Clos 两层胖树</span>"]
        direction TB
        C_Spine["骨干层（Spine 交换矩阵）<br/>全交叉无阻塞转发"]
        C_Leaf["接入层（Leaf 64 口交换机）<br/>上联 32×400G = 下联 32×400G"]
        C_Node["任意跨柜节点同时满载对发<br/>全网实现 100% 二分带宽"]
        C_Spine <==>|"上行 12.8 Tb/s"| C_Leaf <==>|"下行 12.8 Tb/s"| C_Node
    end

    BadTree ~~~ ClosTree
```

### 两层胖树最大规模公式：为什么千卡集群绝不需要三层架构

拿到一款对称交换机（设单台交换机总端口数即基数`Radix = k`），两层`Spine-Leaf`架构在不做收敛（`1 : 1`）的前提下，最多能接入多少张`GPU`网卡？推导只需三步小学算术：

1. 每台`Leaf`交换机必须将`k`个端口对半劈开：**`k / 2`个口向下接服务器网卡，`k / 2`个口向上连`Spine`交换机**；
2. 每一台`Spine`交换机拥有`k`个端口，每个端口连向`1`台不同的`Leaf`交换机（或按倍数捆绑），因此整张两层网络最多可容纳**`k`台`Leaf`交换机**；
3. 于是，两层`1 : 1`无阻塞胖树所能接入的最大服务器网口总数（即最大`GPU`卡数）为：
   > **两层无阻塞最大接入规模：`N_max = k × (k / 2) = k² / 2`**

把这个简洁有力的公式代入主流交换机规格，架构边界豁然开朗：

- **采用`64`端口`400G`交换机（如`Quantum-2 QM9700`，`k = 64`）**：单靠纯粹的两层`Spine-Leaf`架构，最高即可无阻塞容纳**`64² ÷ 2 = 2,048`张`GPU`**！
- **采用`64`端口`800G`交换机一分二拆分为`128`个`400G`口（如`Spectrum-4 SN5600`或`Tomahawk 5`，等效`k = 128`）**：两层`Spine-Leaf`无阻塞上限更是直接跃升至**`128² ÷ 2 = 8,192`张`GPU`**！

**这一结论在工程省钱与降延迟上价值连城**：建设`1,024`卡（乃至`2,048`卡）集群时，**永远只需要干净利落的两层`Spine-Leaf`胖树**，完全不需要画蛇添足引入第三层核心交换机（`Core`层）——不仅让任意跨机通信最多只需经过`Leaf → Spine → Leaf`三跳交换芯片，还直接省下了整整一层的交换机与上千对昂贵光模块！

## Rail轨道优化拓扑核心机理

定下了两层`1 : 1`胖树骨架后，接下来是千卡组网最精彩的一步：**一台八卡服务器背后的`8`根`400G`光纤，到底该怎么插进`Leaf`交换机**？

![八卡智算服务器后窗右侧算力网卡仓近景实拍：PCIe 4至PCIe 7四个槽位竖向整齐排列4张400Gb/s ConnectX-7单口OSFP网卡，左侧独立分隔带外IPMI管理口](<assets/千卡智算集群网络架构设计：四网物理隔离、Spine-Leaf胖树与Rail轨道优化组网/image-1.webp>)

### 传统机柜顶置（ToR）接法的跨层绕路痛点

按照传统数据中心的习惯，每个机柜顶部放一台接入交换机（`ToR`），本机柜内`4`台八卡服务器的全部`32`张网卡（`4 × 8`）统统就近插进头顶这台`ToR`交换机。

这种接法布线虽然顺手，却忽视了大模型并行训练最显著的流量规律：在[NCCL集合通信](/ai/thousand-gpu-cluster/nccl-collective-communication-principles-and-tuning)中我们讲过，机内`8`张卡内部有高达`900 GB/s`的`NVSwitch`承担张量并行（`TP`），而跨机数据并行（`DP`）或流水线并行（`PP`）**绝大多数时候都是不同服务器上的“同号显卡”在拉群对话**——即机器`0`的`GPU 0`找机器`1 ~ 31`的`GPU 0`同步，机器`0`的`GPU 1`找其他机器的`GPU 1`同步！

如果按传统`ToR`接法，第`1`柜机器的`GPU 0`找隔壁第`2`柜机器的`GPU 0`同步时，流量**每一趟都必须上穿`Spine`骨干层再折返下来**，不仅平白增加两跳延迟，还极易在`Spine`层诱发多流哈希碰撞！

### Rail-Optimized八轨对齐：让同轨流量一跳直达

为了顺应大模型的通信天性，`NVIDIA DGX SuperPOD`与各大智算中心确立了**同轨优化组网（`Rail-Optimized Topology`）**标准：不再按“物理机柜”归拢网线，而是按**网卡槽位轨道号（`Rail 0 ~ Rail 7`）**横向归拢！

在一个由`32`台八卡服务器（共`256`张`GPU`）组成的标准**可扩展单元（`SU`）**内，配套部署`8`台`Leaf`交换机（分别命名为`Rail 0 Leaf`至`Rail 7 Leaf`）：

- 把全部`32`台服务器的**第`0`号算力网卡（配对`GPU 0`）**统一插进**`Rail 0 Leaf`交换机**的`1 ~ 32`号下行口；
- 把全部`32`台服务器的**第`1`号算力网卡（配对`GPU 1`）**统一插进**`Rail 1 Leaf`交换机**的`1 ~ 32`号下行口；
- ……以此类推，直至全部`32`台服务器的**第`7`号算力网卡**插满**`Rail 7 Leaf`交换机**！

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 440, "nodeSpacing": 22, "rankSpacing": 38, "padding": 16, "subGraphTitleMargin": {"top": 12, "bottom": 20}}}}%%
flowchart TB
    Spine["上层 Spine 骨干交换矩阵（16 台 64 口交换机，承载跨 SU 流量）"]

    subgraph RailLeaves ["<span style='white-space:nowrap'>单 SU 接入层：8 台独立轨道交换机（Rail 0 Leaf ~ Rail 7 Leaf）</span>"]
        direction LR
        L0["Rail 0 Leaf<br/>汇聚 32 台 NIC 0"] --- L1["Rail 1 Leaf<br/>汇聚 32 台 NIC 1"] --- Ldots["...（Rail 2~6）..."] --- L7["Rail 7 Leaf<br/>汇聚 32 台 NIC 7"]
    end

    subgraph Nodes ["<span style='white-space:nowrap'>单 SU 算力层：32 台八卡服务器（机内 NVSwitch PXN 辅助跨轨换乘）</span>"]
        direction LR
        N1["节点 #01（GPU 0–7）<br/>NIC 0–7 对位接入"] --- N2["节点 #02（GPU 0–7）<br/>NIC 0–7 对位接入"] --- N32["... 节点 #32（GPU 0–7）<br/>NIC 0–7 对位接入"]
    end

    Spine <==>|"32 口上联 = 32 口下联（1:1 无阻塞）"| RailLeaves
    RailLeaves <==>|"同号网卡按轨对位直连（SU 内同轨通信一跳直达零上联）"| Nodes
```

这套“八轨分治”设计一举带来了两项极其优雅的工程红利：

1. **单元内`256`卡同轨通信“零上联、一跳直达”**：同一个`SU`内任意两台机器的同号`GPU`做数据并行`AllReduce`时，数据包进到本轨`Leaf`交换机内部直接掉头就到对端，**压根不经过`Spine`骨干层**，延迟最低且零拥塞风险！
2. **借力机内`NVSwitch`完成跨轨接力（`PXN`机制）**：你可能会问：“万一`MoE`专家并行需要让机器A的`GPU 0`（在`Rail 0`）发数据给机器B的`GPU 3`（在`Rail 3`），岂不是还得绕上`Spine`跨轨？”聪明绝顶的`NCCL`利用了**`PXN`（`PCIe × NVLink`）硬件协同**：机器A的`GPU 0`先走机内超高速`NVSwitch`把包裹秒传给同机的`GPU 3`，再直接借用本机的`NIC 3`顺着`Rail 3 Leaf`一跳直达机器B的`NIC 3`！用机内充裕的`NVSwitch`带宽巧妙替上层`Spine`网络挡下了跨轨洪流（注：在新一代`Spectrum-X`或超大规模架构中，甚至可以进一步将不同`Rail`拆成物理完全互不连通的`8`张独立多平面网络`Multi-Plane Fabric`，彻底省掉跨轨路由开销）。

## 交换机定量核算与布线规划

现在我们把所有公式落到纸面上，为一座标准的**`1,024`卡智算集群（`128`台八卡服务器，划分为`4`个标准`SU`）**开出一份分毫不差的参数计算网工程物料清单（以`64`口`400Gb/s`交换机为例）：

1. **算力接入端口总数**：`128`台节点 × `8`张网卡/台 = **`1,024`个下行端口**；
2. **`Leaf`接入交换机数量**：每台`64`口`Leaf`交换机固定拿`32`个口下行接服务器、拿`32`个口上联`Spine`。因此共需`1,024 ÷ 32 =`**`32`台`Leaf`交换机**（正好对应`4`个`SU`，每个`SU`配备`8`台`Rail Leaf`）；
3. **`Spine`骨干交换机数量**：`32`台`Leaf`总共向上引出`32 × 32 = 1,024`条`400G`上联链路；每台`Spine`交换机拥有`64`个端口（与全部`32`台`Leaf`各连`2`根`400G`光纤实现高可用负载均衡），因此共需`1,024 ÷ 64 =`**`16`台`Spine`交换机**；
4. **全网交换机与线缆总账**：合计仅需**`48`台`64`口`400G`交换机**（`32 Leaf + 16 Spine`），配套**`2,048`条`400G`高速链路**（`1,024`条节点至`Leaf` + `1,024`条`Leaf`至`Spine`）。

:::tip 双通道OSFP一分二分支线缆（Splitter Cable）实操细节
细看前文展示过的`Quantum-2 QM9700`或`Spectrum-4 SN5600`面板，你会发现机身其实只有`32`个双端口`800G OSFP`物理插槽。工程布线时，交换机端插入`1`只`800G`双通道（`2×400G`）模块或无源分支头，通过如下图所示的**一分二分支线缆（`1×800G OSFP 转 2×400G OSFP/QSFP112`）**分别插进两台服务器的`400G`网卡，即可把`32`个物理笼位完美释放为`64`个独立的`400G`无阻塞端口：
:::

![用于高密叶脊组网的NVIDIA 800G OSFP一分二400G无源分支线缆头实拍：交换机侧采用带纵向散热鳍片的800G双通道OSFP连接器，后端分出两路独立400G高速线束](<assets/千卡智算集群网络架构设计：四网物理隔离、Spine-Leaf胖树与Rail轨道优化组网/image-2.webp>)

![千卡集群网络核心柜高密光纤布线实拍：成束青色OM4/MPO高速多模光纤按轨道编号整齐理线并接入居中部署的Leaf与Spine交换机阵列](<../../100-一、引言：AI演进脉络与千卡基础设施全景/100- 1.1 AI发展态势与算力依赖成因/assets/为什么AI演进强依赖底层硬件资源：显存墙、通信墙、存储墙与千卡集群的必然性/image-5.webp>)

在机房机柜排布上，由于`Rail-Optimized`要求一个`SU`内全部`32`台服务器的网线都要汇聚到同组的`8`台`Rail Leaf`交换机上（不再限于本机柜内直连），生产设计必须遵循**“网络交换柜列居中、算力机柜左右对称环绕”**的布局：将`8`台`Leaf`交换机集中部署在整排算力柜的正中央网络柜内，控制左右最远算力柜到中央交换柜的走线距离不超过`25 ~ 35`米，从而让全集群节点至`Leaf`链路全部采用高性价比的有源光缆（`AOC`）或多模`SR`光模块，避免被迫全线升级昂贵的单模光模块。

## 主机多网卡网络基线

网络拓扑连好后，落到每一台**`Ubuntu 26.04 LTS`**八卡裸金属操作系统内部，如果不做好底层多网卡治理，立刻会撞上两个经典运维噩梦：

1. **网卡名漂移错轨**：内核枚举顺序稍有变动或更换主板固件后，原本对应`Rail 0`的网卡名突然变了，导致静态`IP`配错轨道；
2. **同子网多网卡`ARP`串扰（`ARP Flux`）**：若偷懒把一台机器上的`8`张`RoCEv2`算力网卡划分在同一个大二层子网里，`Linux`内核默认的“弱主机模型”会让`rail0`去抢答原本找`rail3`的`ARP`请求，造成对端交换机与硬件`GID`表的`MAC`地址彻底乱套！

生产环境标准解法是：**① 按`PCIe`物理槽位固化网卡名；② 为`Rail 0 ~ Rail 7`划分完全独立的三层`IP`网段（且算力网绝不配默认网关`gateway4`）；③ 开启内核严格`ARP`隔离参数**。

### 第一步：基于systemd.link按PCIe物理地址固定八轨网卡名

首先通过`nvidia-smi topo -m`与`ethtool -i`查清与`GPU 0 ~ 7`一一对应的`8`张算力网卡的`PCIe BDF`总线地址（例如`0000:1b:00.0`对应`Rail 0`），在`Ubuntu 26.04 LTS`中写入`/etc/systemd/network/10-rail0.link`（其余`rail1 ~ rail7`与`stor0`同理，推荐通过`Ansible`模板批量渲染）：

```ini
# /etc/systemd/network/10-rail0.link —— 将 GPU0 同 Switch 的 PCIe 网卡永久锁定命名为 rail0
[Match]
Path=pci-0000:1b:00.0

[Link]
Name=rail0
MTUBytes=4200
```

### 第二步：编写Ubuntu 26.04四平面Netplan静态网络配置

在`Ubuntu 26.04 LTS`上创建`/etc/netplan/60-ai-cluster-fabrics.yaml`（权限须设为`600`），一次性清晰编排**带内高可用`bond0`（唯一默认路由出口）**、**独立存储网`stor0`**与**分属`8`个独立`/24`网段（`10.200.<rail_id>.<node_id>/24`）的`rail0 ~ rail7`算力专网**：

```yaml
# /etc/netplan/60-ai-cluster-fabrics.yaml （以第 11 号计算节点为例）
network:
  version: 2
  renderer: networkd
  ethernets:
    eno1: {}
    eno2: {}
    # 平面二：高速存储专网（开启巨型帧，仅配置发往并行存储网段的明细路由，不设默认网关）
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
    # 平面三：带内业务与管控网（双口 25G/100G LACP 动态聚合，承载节点唯一默认网关）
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

### 第三步：固化多网卡防ARP串扰内核参数并应用验证

接着写入`/etc/sysctl.d/90-ai-multi-nic.conf`，从内核层面彻底锁死每张网卡只响应和通告绑定在自身接口上的`IP`地址：

```bash
# 1. 写入多网卡防 ARP 串扰与宽松反向路径校验（避免多路径非对称路由误丢包）基线
cat <<'EOF' | sudo tee /etc/sysctl.d/90-ai-multi-nic.conf
net.ipv4.conf.all.arp_ignore = 2
net.ipv4.conf.default.arp_ignore = 2
net.ipv4.conf.all.arp_announce = 2
net.ipv4.conf.default.arp_announce = 2
net.ipv4.conf.all.rp_filter = 0
net.ipv4.conf.default.rp_filter = 0
EOF

# 2. 收紧 Netplan 配置文件权限，立即加载内核参数并平滑启用多平面网络
sudo chmod 600 /etc/netplan/60-ai-cluster-fabrics.yaml
sudo sysctl --system
sudo update-initramfs -u
sudo netplan apply

# 3. 核验四平面网口状态、MTU 巨型帧生效情况及分轨路由表
ip -br addr show
ip route show
```

## 总结

从千卡全局网络架构设计到节点多平面配置落地，整套组网方案环环相扣地解决了大规模扩展的三大核心矛盾：

1. **用四平面物理隔离消解流量互扰**：将微秒级强同步的参数计算网、`TB`级突发的高速存储网、复杂多变的带内业务管控网与兜底救命的带外`BMC`管理网在物理交换层彻底拆开，从源头切断杂流对训练同步的冲击。
2. **用两层`1:1`胖树提供无阻塞二分带宽**：牢记两层对称胖树容量公式`N_max = k² / 2`——选用`64`口`400G`（或`800G`拆分`128`口）交换机即可仅凭`32 Leaf + 16 Spine`共`48`台两层交换矩阵实现`1,024`卡`100%`无阻塞互通，省去冗余核心层开销。
3. **用`Rail-Optimized`八轨对齐配合主机严格编址**：按网卡轨道号将同号`GPU`聚合进专属`Rail Leaf`实现`SU`内一跳直达，结合机内`NVSwitch PXN`化解跨轨通信，并在`Ubuntu 26.04 LTS`宿主机落实`systemd.link`槽位固名、按轨独立子网与`ARP`防串扰基线，构筑起秩序井然的千卡通信高速公路网。

## 参考资料

- [NVIDIA DGX H100 / H200 SuperPOD Reference Architecture: Network Fabrics Design](https://docs.nvidia.com/dgx-superpod/reference-architecture-scalable-infrastructure-h100/latest/network-fabrics.html)
- [Meta Engineering: Building Meta's GenAI Infrastructure (RoCEv2 & Rail-Optimized Fabrics)](https://engineering.fb.com/2024/03/12/data-center-engineering/building-metas-genai-infrastructure/)
- [Ubuntu Server 26.04 Documentation: Netplan & systemd-networkd Configuration](https://netplan.readthedocs.io/)
- [NVIDIA Collective Communications Library (NCCL): PXN (PCIe x NVLink) Cross-Rail Optimization](https://developer.nvidia.com/blog/doubling-all2all-performance-with-nvidia-collective-communication-library-2-12/)
