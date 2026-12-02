---
slug: "/ai/thousand-gpu-cluster/ai-scheduling-pain-points-and-slurm-vs-k8s"
title: "25 | AI基础架构调度痛点剖析与底层调度器选型：Slurm对比云原生Kubernetes生态"
hide_title: true
keywords:
  - 千卡集群实战
  - AI算力调度
  - 调度痛点剖析
  - Gang成组调度
  - 资源碎片化
  - 多租户配额借用
  - 优先级抢占
  - Slurm调度器
  - Kubernetes批调度
  - Volcano
  - Kueue
  - Koordinator
  - Slurm on Kubernetes
  - Slinky
  - 网络拓扑感知
  - NUMA亲和性
description: "多团队共享千卡算力池时，传统默认调度器常因逐实例盲派引发部分就绪死锁、算力碎片化与跨交换机通信骤降。系统剖析六大核心调度痛点，深度对比超算Slurm、云原生Kubernetes批调度栈与融合过渡架构的选型边界。"
toc_max_heading_level: 3
last_update:
  date: "2026-12-01"
---

## 千卡集群六大调度痛点

![千卡智算集群六大调度痛点与底层调度器选型全景：串联成组死锁、算力碎片、多租借用、高优抢占、异构错配与高网拓扑失配六大痛点，横向对比Slurm超算栈与云原生Kubernetes批调度生态](<assets/AI基础架构调度痛点剖析与底层调度器选型：Slurm对比云原生Kubernetes生态/image.webp>)

许多从互联网微服务转型做`AI Infra`的工程师，在刚接手千卡集群时会产生一个疑惑：**“`Kubernetes`自带的默认调度器（`kube-scheduler`）每秒钟能调度几百个`Pod`，为什么跑大模型训推非要大动干戈引入专用批调度器？”**

答案藏在工作负载的物理基因差异里。传统无状态`Web`服务每个`Pod`彼此独立，起`3`个副本能抗流、少起`1`个也能凑合响应；而大模型分布式作业是由几十上百个强耦合计算节点组成的“命运共同体”。一旦用“逐个`Pod`独立评估、先到先得”的通用调度逻辑接管千卡算力池，生产现场立刻会爆发**六大典型业务痛点**：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 440, "nodeSpacing": 16, "rankSpacing": 28, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart LR
    Root["通用逐 Pod 调度器失灵根源<br/>仅感知单 Pod 与单节点标量<br/>缺乏全局成组与物理拓扑视角"]
    subgraph G1 ["<span style='white-space:nowrap'>作业协同与多租配额失灵</span>"]
        direction TB
        P1["① 部分就绪互锁死锁<br/>两作业各抢半数机器干等饿死"]
        P3["③ 部门静态配额孤岛<br/>忙队排长队 · 闲队空转难借还"]
        P4["④ 紧急任务抢占无门<br/>线上救火被迫手停在途长训"]
    end
    subgraph G2 ["<span style='white-space:nowrap'>硬件异构与物理拓扑失配</span>"]
        direction TB
        P2["② 整机被碎卡打散<br/>余 21 卡却凑不出 2 台八卡机"]
        P5["⑤ 多代异构卡木桶效应<br/>新老卡混编被慢卡拖慢一半"]
        P6["⑥ 拓扑盲派通信降速<br/>跨叶脊交换机散落推高耗时"]
    end
    Root ==> G1 & G2
```

结合真实企业智算中心运营事故，我们将这六大痛点的触发场景与调度诉求浓缩对照如下：

| 核心痛点维度 | 真实生产故障场景还原 | 对底层调度系统的刚性能力要求 |
| :--- | :--- | :--- |
| **1. 成组就绪死锁** | 集群仅剩`2`台空闲八卡机，算法组同时提交`A`、`B`两个均需`2`机`16`卡才能启动的训练作业；默认调度器给`A`、`B`各分`1`台机器，双方都凑不齐`WORLD_SIZE=16`（分布式训练全局总进程数）卡死在握手阶段，白白占死`16`张卡 | **全或无成组调度（`Gang Scheduling`）**：不凑齐最小并发副本数（`minAvailable`）绝不实际占用物理卡 |
| **2. 算力碎片化困局** | `3`台八卡服务器每台都被一个单卡调试容器占掉了`1`张卡（各剩`7`卡）；账面明明空闲`21`张卡，一个申请`2 × 8`整机全互联的任务却永远`Pending` | **紧密装箱（`Binpack`）与重调度整合**：小任务优先塞满同一台机器，腾出完整八卡大节点 |
| **3. 静态配额忙闲割裂** | 财务将`1,000`卡固定划给预训练组`600`卡、多模态组`400`卡；月底多模态冲刺发版缺卡排队，预训练组恰逢清洗语料空出`300`卡却借不过来 | **层级队列弹性借用与回收**：空闲时允许兄弟部门超额借卡，原主新交任务时精准按配额收回 |
| **4. 应急抢占与有损中断** | 线上核心模型突发坏例需`24`小时内重训热修，但集群已被为期两周的低优探索实验占满；人工强杀实验会导致对方整组进程异常残留 | **多级优先级抢占（`Preempt / Reclaim`）**：支持按任务/队列优先级整组优雅驱逐低优作业让位 |
| **5. 多代异构木桶效应** | 集群混有`H200`与上一代算力减半的卡型，调度器只认`nvidia.com/gpu`将一个`16`卡同步作业分在两代卡上，快卡每步都被迫停下等慢卡 | **精细硬件画像同构亲和与按卡型号控额**：确保同一同步作业严格落在同型号算力池并独立核算配额 |
| **6. 跨网跨`NUMA`（非统一内存访问架构）通信劣化** | `16`节点训练作业被随机撒在横跨`4`个`SU`（可扩展网络单元）、`8`台不同`Leaf`（叶接入）交换机的零散机柜里，跨核心交换机拥塞令有效加速比跌破`65%` | **机内`NUMA`对齐 + 跨机网络拓扑感知**：优先将同一作业聚拢在同一`Leaf`交换机或同一`SU`性能域内 |

:::info 延伸阅读
更多关于训推失衡、存储`I/O`争抢及精细成本归因的真实行业案例，可进一步参考站内总结文档[AI基础架构中常见业务场景痛点](/ai/ai-training-inference-scenarios)。
:::

## 三大底层调度底座选型

面对上述严苛诉求，当前全球建设千卡至万卡智算集群主要存在**三条主流底层调度技术路线**：源自超算中心的经典**`Slurm`裸金属/轻量容器路线**、面向训推一体的**云原生`Kubernetes + 批调度器`路线**，以及兼顾过渡诉求的**`Slurm-on-Kubernetes`融合路线**。

![集群编排底座三大主流架构对比：横向拆解传统Slurm裸金属架构、云原生Kubernetes统一池化架构及基于Slinky的融合过渡架构特点与适用场景](<../../100-一、引言：AI演进脉络与千卡基础设施全景/200- 1.2 千卡智算基础设施全局蓝图/assets/千卡智算中心四层软件平台栈与全栈协同机制：从驱动通信、云原生调度到训推与智能体底座/image-1.webp>)

### 传统超算霸主：Slurm裸金属与Pyxis/Enroot架构

`Slurm`（`Simple Linux Utility for Resource Management`）由`SchedMD`主导研发（现已并入`NVIDIA`体系深度协同），统治全球超级计算中心二十余年，由中心控制器`slurmctld`、账本库`slurmdbd`与各计算节点守护进程`slurmd`组成极简架构。

![大规模纯预训练超算集群典型形态：高密液冷机柜内整齐排布八卡全互联节点与400G/800G无损交换光纤矩阵，传统HPC团队常在此类单一训练集群直接运行Slurm调度器](<assets/AI基础架构调度痛点剖析与底层调度器选型：Slurm对比云原生Kubernetes生态/image-1.webp>)

- **架构特点**：
  1. **天生围绕多机批作业与高网拓扑设计**：原生以“多节点成组作业（`sbatch / srun`）”为一等公民，内置极其成熟的`topology/tree`（胖树交换机就近聚拢）与`GRES`（通用硬件资源调度插件）`AutoDetect=nvml`（通过`NVIDIA`管理库自动探测机内`NVLink`权重矩阵）；
  2. **极简轻量零通用容器网络包袱**：进程直接在宿主机（或配合`NVIDIA Pyxis + Enroot`无守护进程根文件系统沙箱）拉起，直接走物理`InfiniBand / RoCE`网口，几乎零编排开销；
  3. **致命短板在于在线服务与云原生生态割裂**：**`Slurm`完全不具备托管`7×24`小时高可用在线推理微服务的能力**（无`Service`负载均衡、无滚动灰度升级、无毫秒级弹性伸缩与`API`网关集成），多租户网络隔离与现代可观测声明式运维能力薄弱。
- **适用场景**：**高校科研院所、国家超算中心，或企业内部`100%`只跑纯离线基座大模型预训练、绝不混跑在线推理服务且拥有资深`HPC`（高性能计算）运维团队的独立专有集群**。

### 云原生统一底座：Kubernetes协同批调度器生态

为了打破“训练一套`Slurm`集群、推理另一套`K8s`集群”引发的双倍运维负担与算力孤岛，现代企业级智算中心普遍选择**以`Kubernetes`作为唯一算力底座，通过挂载云原生专用批调度组件补齐`HPC`成组与队列短板**。

目前云原生社区在`Kubernetes`之上演化出了三个最具代表性的开源批调度与混部项目，选型侧重点各异：

| 云原生调度项目 | 社区归属与架构定位 | 核心技术强项 | 局限与适用场景边界 |
| :---: | :--- | :--- | :--- |
| **`Volcano`** | **`CNCF`孵化级全功能独立批调度器**（直接替代或并行于`kube-scheduler`） | 原生内置`PodGroup`、`Actions/Plugins`会话引擎、层级队列、`DRF`（主导资源公平共享）、`Gang`、跨队列`Reclaim`（闲置借用回收）、`HyperNode`（网络性能域拓扑抽象）及`HAMi`（用户态`vGPU`软切卡）深度协同 | **国内千卡智算平台装机量最高的事实标准**，一栈式覆盖离线分布式训练与队列抢占治理 |
| **`Kueue`** | `Kubernetes SIG`（特别兴趣小组）官方维护的**作业级队列准入控制器**（不替代`kube-scheduler`，在之上做挂起放行） | 架构极其轻量正交，与原生`kube-scheduler`、`DRA`（动态资源分配）及`Kubeflow Trainer / JobSet`无缝咬合，支持队列借用与`TAS`（拓扑感知调度） | 仅管“何时放行作业入池”，单`Pod`精细打分与单机微观隔离仍依赖底层调度器插件配合；适合偏云原生标准栈团队 |
| **`Koordinator`** | `CNCF`沙箱级**大规模在线离线混部调度系统**（源于阿里生产混部实践） | 擅长单机微观`QoS`（服务质量）干扰抑制（`CPU`缓存/内存带宽隔离、负载感知重调度）与大规模在线微服务混部压榨 | 在线推理与通用大数据/微服务极度重度混部的大型互联网算力池 |

- **云原生路线整体适用场景**：**需要同一套千卡算力池同时承载“交互式开发 + 分布式预训练/后训练 + 高并发在线推理 + 智能体沙箱”、追求全天潮汐混部高利用率的企业级训推一体平台**。

### 融合过渡形态：Slurm-on-Kubernetes（Slinky）架构

如果公司刚招进一批习惯每天敲`sbatch train.sh`跑实验的资深算法研究员，强推写`YAML`会遭遇巨大团队阻力，但底层基础设施团队又坚决要求统一`Kubernetes`底座怎么办？

- **架构特点**：采用`SchedMD / NVIDIA`官方开源的**`Slinky`（`Slurm-on-K8s Operator`）**方案——将`slurmctld`与运行作业的`slurmd`计算池直接封装为`Kubernetes StatefulSet / Pod`运行在云原生集群内部，并通过桥接器打通两边的自动扩缩容。算法侧保留原汁原味的`sbatch / squeue`命令行手感，运维侧则在底层共享同一套`K8s`监控、存储与弹性推理池；代价是叠加了两层调度控制面，排障链路变长。
- **适用场景**：**存量重度依赖`Slurm`脚本资产的算法团队向云原生统一算力平台平滑迁移的阶段性过渡方案**。

## 高网训练三大核心场景对比

选定云原生`Kubernetes`大方向后，我们绝不能盲目乐观，必须清醒直面一个硬核工程问题：**在`400G/800G`无损高性能网络环境下，`Slurm`开箱即用的三大看家本领，在`Kubernetes`生态里究竟追平到了什么程度、需要靠哪些组件补齐**？

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 450, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart LR
    subgraph SlurmStack ["<span style='white-space:nowrap'>Slurm 原生一体化高网栈</span>"]
        direction TB
        ST1["跨机拓扑：topology.conf (tree/block)<br/>--switches 强控最小叶交换机跨度"] --> ST2["单机 NUMA：gres.conf + enforce-binding<br/>按 Socket 硬绑 CPU 核心"] --> ST3["卡间互联：AutoDetect=nvml 自动填 Links<br/>调度层直选 NVLink 紧密子集"]
    end

    subgraph K8sStack ["<span style='white-space:nowrap'>Kubernetes 云原生分层拼装栈</span>"]
        direction TB
        KT1["跨机拓扑：Volcano HyperNode CRD<br/>对接 UFM/LLDP 或标签树聚拢调度"] --> KT2["单机 NUMA：Kubelet Topology Manager<br/>联合对齐 CPU + RAM + GPU + RDMA NIC"] --> KT3["卡间互联：DRA (v1) matchAttribute<br/>或 DevicePlugin GetPreferredAllocation"]
    end

    SlurmStack ~~~ K8sStack
```

我们将两大体系在高性能网络训练三大决定性场景下的实现机制与工程成熟度客观对照如下：

| 高网核心评估场景 | `Slurm`实现机制与优劣势 | 云原生`Kubernetes`生态实现机制与补齐路径 |
| :--- | :--- | :--- |
| **场景一：跨`Leaf / Spine`（叶接入/脊骨干）交换机多机网络拓扑调度** | **极度成熟**：通过静态`topology.conf`（配合`slurmibtopology`扫描生成）内置`Best-Fit`最低交换机树算法，用户一行`--switches=2`即可严控跨机柜跳数 | **依靠批调度`CRD`（自定义资源定义）补齐**：原生调度器缺失，生产通过**`Volcano HyperNode`**（支持`UFM`统一网络管理平台自动发现与`Hard/Soft`层级约束）或`Kueue TAS`还原交换机树聚拢能力 |
| **场景二：单节点`CPU + 内存 + GPU + 网卡`同`NUMA`亲和** | **局部成熟但欠缺网卡纳管**：`gres.conf`支持`GPU-CPU`同`Socket`（处理器物理插槽）硬绑定，但调度器不直接分配`RDMA NIC`，需靠用户`MPI`（消息传递接口）`/ NCCL`启动脚本自行对齐网卡 | **组件协同更全面但分两阶段**：通过`Kubelet Topology Manager`同时汇聚`CPU`、内存、`GPU`与**`RDMA`网卡插件**四方`NUMA Hint`（亲和位掩码提示）做严格本地对齐（或由`DRA`前置） |
| **场景三：单机非对称多卡（`NVLink Bridge`）最优子集挑选** | **开箱即用**：设置`AutoDetect=nvml`自动构建卡间`Links`连接权重矩阵，调度阶段直接挑出带桥接器的双卡/四卡组合 | **整机`NVSwitch`（板载全互联交换芯片）无感，半机靠`DRA`演进**：八卡`SXM`（高速专用模组接口）全互联节点任意子集等速无差异；`PCIe`局部桥接机型靠`GetPreferredAllocation`（设备插件优选分配接口）推荐或`DRA`约束对齐 |

:::info 延伸阅读
若需进一步查阅`Slurm topology.conf / gres.conf`完整语法与两者在三种高网场景下的配置逐行对照，可参考站内深度调研[Slurm与Kubernetes在AI训练高网场景下的差异对比](/ai/slurm-vs-k8s-high-performance-network)。
:::

## 大规模云原生调度演进路径

为什么像`OpenAI`（公开披露在单一`Kubernetes`集群扩展至`7,500+`高配节点承载旗舰大模型预训练）以及国内众多头部大模型团队，明知原生`K8s`存在高网拓扑短板，依然坚定不移地用`Kubernetes`承载千卡乃至万卡训练？

拆解头部团队的工程实践，可以提炼出一条极具实操指导意义的**“化繁为简、分层补齐”生产演进路径**：

1. **大作业坚持“八卡整节点独占”消除机内碎片博弈**：对于`16`卡至`1,024`卡规模的分布式预训练与全参微调，强制以**`8 GPU + 8 RDMA NIC`整机大`Pod`**为最小调度粒度——如此一来，机箱内`NVSwitch`全互联与`1:1 PCIe Switch`（`PCIe`硬件交换芯片）直通天然100%生效，根本无需调度器在单机内费力挑选哪两张卡连得更近！
2. **用无阻塞同轨胖树（`Rail-Optimized Fat-Tree`）耦合`Volcano`批调度栈**：底层物理网络保障`1:1`无收敛带宽降低跨机柜敏感度，上层部署**`Volcano`**一举补齐**`Gang`成组防死锁、部门层级队列弹性借还与`HyperNode`叶脊交换机聚拢调度**三大核心拼图。
3. **小作业收拢至专属切分池与混部池精细装箱**：将不满`8`卡的交互式开发、微调与弹性推理引导至特定节点池，开启`Kubelet Topology Manager`单机`NUMA`对齐与`Binpack`紧密装箱，严防小容器把主力八卡整机打成筛子。

将上述架构选型决策归纳为以下工程速查表：

| 企业与集群业务画像 | 推荐底层调度架构组合 | 核心选型依据 |
| :--- | :--- | :--- |
| **纯离线超算实验室 / 单一基座预训练专群** | **`Slurm` + `Pyxis / Enroot`** | `100%`批作业无在线微服务负担，极致发挥`HPC`原生高网拓扑成熟度 |
| **企业级千卡训推一体主力集群（本书标准底座）** | **`Kubernetes v1.35` + `Volcano` + `Kubelet Topology Manager`** | **同一资源池通吃分布式训练、在线推理与细粒度切卡，支持潮汐混部盘活全天利用率** |
| **重度`Slurm`历史脚本包袱团队向云原生转型** | **`Kubernetes` + `Slinky (Slurm-on-K8s)`** | 保留算法侧`sbatch`使用习惯，底层基础设施先行实现容器化池化收口 |

## 总结

选准千卡智算集群的调度底座，本质是在“极致单点超算惯性”与“全栈训推池化弹性”之间算清总体工程账：

1. **看透六大痛点拒绝裸跑默认调度器**：成组就绪死锁、碎片卡空转、静态配额孤岛、紧急任务无抢占、异构慢卡拖累与跨交换机散落，决定了任何多团队共享的智算集群都必须引入具备全局作业与拓扑视角的批调度引擎。
2. **因地制宜选定三大架构路线**：纯离线单一训练专群可沿用`Slurm`；而兼顾开发、训练与`7×24`小时在线推理的现代企业级千卡集群，**以`Kubernetes`统一底座搭载`Volcano`批调度栈**是兼具高网性能与全天资源利用率的黄金组合。
3. **遵循“整机跑大训、分池管小推、分层对齐拓扑”演进法则**：通过整节点调度化解机内拓扑复杂度，依托`Volcano`与`Kubelet`联手补齐成组队列、机内`NUMA`绑核与跨机交换机聚拢能力，让云原生集群真正跑出不逊于传统超算的硬核通信效率。

## 参考资料

- [OpenAI Engineering Blog: Scaling Kubernetes to 7,500 Nodes](https://openai.com/index/scaling-kubernetes-to-7500-nodes/)
- [SchedMD Official Documentation: Slurm High-Performance Topology & GRES Guide](https://slurm.schedmd.com/topology.html)
- [CNCF Volcano Official Documentation: Cloud-Native Batch System for AI/HPC](https://volcano.sh/en/docs/)
- [SchedMD Slinky Project: Running Slurm Workloads Natively on Kubernetes](https://github.com/SchedMD/slinky-operator)
