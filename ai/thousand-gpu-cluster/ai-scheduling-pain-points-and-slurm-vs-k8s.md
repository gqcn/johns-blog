---
title: "28 | AI算力调度痛点与选型：Slurm对比云原生Kubernetes调度生态"
url: "https://johng.cn/ai/thousand-gpu-cluster/ai-scheduling-pain-points-and-slurm-vs-k8s"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/ai-scheduling-pain-points-and-slurm-vs-k8s.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.4 大规模批调度、拓扑感知与潮汐混部"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-02"
updated: "2026-12-11"
description: "千卡集群若沿用默认逐Pod调度器易陷入成组死锁与拓扑降速，脱离训推负载差异谈调度选型更易踩坑。剖析六大调度痛点，先行划清推理多由Kubernetes承载、Slurm系专攻训练的场景边界，对比高网训练能力与演进路径。"
keywords: ["千卡集群实战", "AI算力调度", "调度痛点剖析", "Gang成组调度", "资源碎片化", "多租户配额借用", "优先级抢占", "Slurm调度器", "Kubernetes批调度", "Volcano", "Kueue", "Koordinator", "Slurm on Kubernetes", "Slinky", "训推场景划分", "在线推理调度", "网络拓扑感知", "NUMA亲和性"]
---

# 28 | AI算力调度痛点与选型：Slurm对比云原生Kubernetes调度生态

## 千卡集群六大调度痛点

![千卡集群沿用默认逐Pod调度器在成组死锁、静态配额割裂、应急抢占、算力碎片、异构木桶效应与跨网跨NUMA降速上的六大痛点及刚性调度诉求](https://johng.cn/assets/images/image-38b0d5e060b5633f68da109c12665a31.webp)

在常规无状态微服务以及单机独立副本的在线推理场景中，`Kubernetes`自带的默认调度器（`kube-scheduler`）每秒可调度数百个`Pod`，足以支撑日常线上高并发扩缩容；但一旦进入**千卡大规模分布式训练**、**跨机多节点/`PD`（预填充与解码）分离成组推理**以及**多团队训推共池混部**场景，这套默认机制便频频失灵，往往不得不引入专用批调度与拓扑编排组件。为什么会出现如此鲜明的反差？

答案藏在工作负载的物理基因差异里。常规无状态服务或独立单机推理每个`Pod`彼此解耦，起`3`个副本能抗流、少起`1`个也能继续响应；而大模型分布式训练（以及跨机强耦合推理组）是由几十上百个计算节点组成的“命运共同体”。一旦用“逐个`Pod`独立评估、先到先得”的通用调度逻辑接管千卡算力池，生产现场立刻会爆发**六大典型业务痛点**：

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
| **成组就绪死锁** | 集群仅剩`2`台空闲八卡机，算法组同时提交`A`、`B`两个均需`2`机`16`卡才能启动的训练作业；默认调度器给`A`、`B`各分`1`台机器，双方都凑不齐`WORLD_SIZE=16`（分布式训练全局总进程数）卡死在握手阶段，白白占死`16`张卡 | **全或无成组调度（`Gang Scheduling`）**：不凑齐最小并发副本数（`minAvailable`）绝不实际占用物理卡 |
| **算力碎片化困局** | `3`台八卡服务器每台都被一个单卡调试容器占掉了`1`张卡（各剩`7`卡）；账面明明空闲`21`张卡，一个申请`2 × 8`整机全互联的任务却永远`Pending` | **紧密装箱（`Binpack`）与重调度整合**：小任务优先塞满同一台机器，腾出完整八卡大节点 |
| **静态配额忙闲割裂** | 财务将`1,000`卡固定划给预训练组`600`卡、多模态组`400`卡；月底多模态冲刺发版缺卡排队，预训练组恰逢清洗语料空出`300`卡却借不过来 | **层级队列弹性借用与回收**：空闲时允许兄弟部门超额借卡，原主新交任务时精准按配额收回 |
| **应急抢占与有损中断** | 线上核心模型突发坏例需`24`小时内重训热修，但集群已被为期两周的低优探索实验占满；人工强杀实验会导致对方整组进程异常残留 | **多级优先级抢占（`Preempt / Reclaim`）**：支持按任务/队列优先级整组优雅驱逐低优作业让位 |
| **多代异构木桶效应** | 集群混有`H200`与上一代算力减半的卡型，调度器只认`nvidia.com/gpu`将一个`16`卡同步作业分在两代卡上，快卡每步都被迫停下等慢卡 | **精细硬件画像同构亲和与按卡型号控额**：确保同一同步作业严格落在同型号算力池并独立核算配额 |
| **跨网跨`NUMA`（非统一内存访问架构）通信劣化** | `16`节点训练作业被随机撒在横跨`4`个`SU`（可扩展网络单元）、`8`台不同`Leaf`（叶接入）交换机的零散机柜里，跨核心交换机拥塞令有效加速比跌破`65%` | **机内`NUMA`对齐 + 跨机网络拓扑感知**：优先将同一作业聚拢在同一`Leaf`交换机或同一`SU`性能域内 |

:::info 延伸阅读
更多关于训推失衡、存储`I/O`争抢及精细成本归因的真实行业案例，可进一步参考站内总结文档[AI基础架构中常见业务场景痛点](https://johng.cn/ai/ai-training-inference-scenarios)。
:::

## 选型前提：先划分训练与推理场景

![在线推理由Kubernetes生态承载且不适用Slurm系、大规模训练双栈对比及训推一体共池向统一云原生底座收敛的场景划分原则](https://johng.cn/assets/images/image-2-7f33541ccad52e9d3929e1dcefcaf6d7.webp)

在评估底层调度器之前，最容易踩入的架构误区就是**脱离业务负载形态，笼统地对整座`AI`集群做“一刀切”的统一调度器选型**。事实上，**大模型训练（长周期强耦合批作业）与大模型在线推理（`7×24`小时高可用常驻服务）的运行基因截然不同，工业界在两大场景下的调度器版图早已泾渭分明**：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 450, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart LR
    Root["千卡集群调度选型<br/>必须先按业务场景切分"]
    subgraph InfDomain ["<span style='white-space:nowrap'>在线推理场景（生态分工明确）</span>"]
        direction TB
        I1["主流方案：Kubernetes 生态<br/>原生网关路由 · 灰度升级 · 秒级弹性<br/>多机/PD 分离叠加 LWS + 批调度插件"]
        I2["排除项：Slurm 与 Slurm-on-K8s<br/>面向批作业设计 · 不承载在线推理服务"]
    end
    subgraph TrnDomain ["<span style='white-space:nowrap'>大规模训练与共池场景（路线分野焦点）</span>"]
        direction TB
        T1["纯训练超算专群：Slurm + Pyxis/Enroot<br/>（若有推理业务需另建独立 K8s 集群）"]
        T2["训练平滑过渡：Slurm-on-K8s (Slinky)<br/>（仅跑训练批作业 · 在线推理仍走原生 K8s）"]
        T3["训推统一共池：K8s + Volcano/Kueue<br/>（同一套云原生调度栈承载训练与推理）"]
    end
    Root ==> InfDomain & TrnDomain
```

只有先把“推理”与“训练”的边界拆开，底层调度底座的选型逻辑才会真正清晰严谨：

| 核心业务负载场景 | 工作负载特征与核心编排诉求 | 行业真实调度器选型格局 |
| :--- | :--- | :--- |
| **在线推理场景**（高并发`API`、`RAG / Agent`线上服务、跨机`PD`分离推理） | `7×24`小时常驻在线服务，流量呈昼夜潮汐波动；刚性依赖服务注册发现、七层`AI`网关路由（如`KV Cache`前缀亲和）、无损滚动灰度、健康探针自愈及秒级自动扩缩容（`HPA / KEDA`） | **工业界普遍采用`Kubernetes`承载**。单机推理直接用默认调度器；跨机多节点或`PD`分离推理在`K8s`上通过`LeaderWorkerSet`（`LWS`）、`Dynamo / Kthena`配合云原生批调度插件编排。**`Slurm`与`Slurm-on-K8s`均不用于在线推理** |
| **大规模训练场景**（基座预训练、全参微调、`RLHF / GRPO`后训练） | 数十至上千张`GPU`强同步批处理作业，所有节点须同时就绪握手，对机内`NVLink / NUMA`亲和与跨机`InfiniBand / RoCEv2`交换机跳数高度敏感 | **`Slurm`超算栈与`Kubernetes`批调度栈并存的核心场景**。纯训练超算集群广泛采用`Slurm`；基础设施向`K8s`统一过渡期可用`Slurm-on-K8s`专跑训练；云原生智算平台则多采用`K8s + Volcano / Kueue` |
| **训推一体共池场景**（日间保在线推理洪峰、夜间退卡喂饱离线训练） | 需打破训推独立建群的物理隔离孤岛，在同一套千卡资源池内实现高低优队列借还、细粒度切卡与昼夜潮汐混部 | **通常收敛至`Kubernetes`统一底座**——既然推理侧普遍依托`K8s`运行，将训练与推理纳入同一套`K8s`底座更便于消除跨集群算力闲置 |

## 训练与共池场景三大架构路线对比

明确了“在线推理普遍依托`Kubernetes`承载、调度路线差异主要集中在大规模训练及训推共池方式”这一前提后，我们再来深入拆解围绕训练与训推协同演化出的**三大底层架构路线**。

![集群编排底座三大主流架构对比：横向拆解专攻纯离线训练的Slurm裸金属架构、统管训练与在线推理的云原生Kubernetes统一池化架构，以及Slinky仅托管训练作业且在线推理由原生K8s承载的融合过渡架构](https://johng.cn/assets/images/image-1-483e0862b936941bb29e6809e3659e14.webp)

### 纯训练超算专群：Slurm裸金属与Pyxis/Enroot架构

`Slurm`（`Simple Linux Utility for Resource Management`）由`SchedMD`主导研发（现已并入`NVIDIA`体系深度协同），在全球超级计算中心广泛运行二十余年，由中心控制器`slurmctld`、账本库`slurmdbd`与各计算节点守护进程`slurmd`组成极简架构。**与`Slurm`相关联的超算集群核心定位于大规模模型训练与科学计算批处理，而非在线推理服务**（即便偶有运行离线静态数据集批量跑分，本质也是批处理脚本作业）。

![大规模纯预训练超算集群典型形态：高密液冷机柜内整齐排布八卡全互联节点与400G/800G无损交换光纤矩阵，传统HPC团队常在此类单一训练专群直接运行Slurm调度器](https://johng.cn/assets/images/image-1-8e6d063f3f84b7998d3a5d92d4c17f41.webp)

- **架构特点**：
  - **天生围绕多机训练批作业与高网拓扑设计**：原生以“多节点成组作业（`sbatch / srun`）”为一等公民，内置极其成熟的`topology/tree`（胖树交换机就近聚拢）与`GRES`（通用硬件资源调度插件）`AutoDetect=nvml`（通过`NVIDIA`管理库自动探测机内`NVLink`权重矩阵）；
  - **极简轻量零通用容器网络包袱**：进程直接在宿主机（或配合`NVIDIA Pyxis + Enroot`、`Apptainer SIF`无守护进程沙箱）拉起，直接走物理`InfiniBand / RoCE`网口，几乎零编排开销；
  - **不承载在线推理且易形成训推双栈孤岛**：`Slurm`完全不具备托管`7×24`小时高可用在线推理微服务的能力（无服务发现负载均衡、无滚动灰度升级、无毫秒级弹性伸缩与`AI`网关集成）。因此，**若企业采用独立`Slurm`超算集群跑训练，同时又存在线上推理业务，就必须额外建设并维护另一套独立的`Kubernetes`推理集群**，导致运维体系双倍割裂且夜间闲置推理卡无法跨集群借给训练。
- **适用场景**：**国家超算中心、高校科研院所，或企业内部算力常年`100%`饱和只跑纯离线基座预训练、与在线推理完全物理隔离且拥有资深`HPC`（高性能计算）运维团队的独立训练专群**。

### 训练平滑过渡架构：Slurm-on-Kubernetes（Slinky）方案

当企业希望将底层物理服务器统一收口至`Kubernetes`底座管理，但训练算法团队长期重度依赖存量`sbatch train.sh`脚本资产、短期难以全量重写为`YAML`编排时，业界衍生出了`Slurm-on-Kubernetes`过渡方案。需要特别明确的是：**与传统`Slurm`超算集群同理，`Slurm-on-K8s`依然纯粹用于承载“训练批作业”，绝非用来跑在线推理**！

- **架构特点与分工边界**：
  - **训练走虚拟`Slurm`、推理走原生`K8s`的双轨分工**：以`SchedMD / NVIDIA`官方开源的**`Slinky`**（含`slurm-operator`与`slurm-bridge`）为代表，底层机器统一由`Kubernetes`纳管；上层将`slurmctld`与运行作业的`slurmd`节点池封装为`Kubernetes Pod`**专门承接算法团队提交的`sbatch / srun`训练任务**，而集群内的**在线推理服务依然直接以原生`Kubernetes Deployment / LWS`形态由`K8s`调度器直接承载**；
  - **折中代价与混部局限**：该方案兼顾了算法侧的`Slurm`操作习惯与运维侧的`K8s`底座统一，但叠加两层调度控制面拉长了网络与设备排障链路；同时承载`slurmd`的`Pod`在空闲时默认仍占着整机资源，向原生`K8s`推理池腾退算力需依赖节点级扩缩容排空或分时独占切换，难以实现纯云原生体系下的细粒度切卡共享与敏捷`Pod`级潮汐抢占。
- **适用场景**：**存量重度依赖`Slurm`脚本体系的训练团队，向云原生统一基础设施平滑迁移时期的阶段性训练承载方案**。

### 训推统一共池底座：云原生Kubernetes协同批调度生态

既然**在线推理场景普遍基于`Kubernetes`构建**，那么在`Kubernetes`底座之上挂载专用云原生批调度组件，补齐大规模训练所需的成组防死锁、层级队列配额与高网拓扑感知能力后，企业便可**依托同一套云原生调度栈同时管理分布式训练与在线推理**，有效缓解“训练一套`Slurm`、推理一套`K8s`”带来的资源割裂。

目前云原生社区在`Kubernetes`之上演化出了三个最具代表性的开源批调度与混部项目，分工侧重点各异：

| 开源项目 | 社区归属与架构定位 | 核心技术强项 | 局限与适用场景边界 |
| :---: | :--- | :--- | :--- |
| **`Volcano`** | **`CNCF`孵化级全功能独立批调度器**（直接替代或并行于`kube-scheduler`） | 原生内置`PodGroup`、`Actions/Plugins`会话引擎、层级队列、`DRF`（主导资源公平共享）、`Gang`、跨队列`Reclaim`（闲置借用回收）与`HyperNode`（网络性能域拓扑抽象）等全栈能力 | 国内云原生智算平台中应用较广的批调度方案，可统一覆盖分布式训练、多机成组推理与训推队列抢占治理；独立维护调度器内核，版本升级与定制成本略高于轻量插件 |
| **`Kueue`** | `Kubernetes SIG`（特别兴趣小组）官方维护的**作业级队列准入控制器**（不替代`kube-scheduler`，在之上做挂起放行） | 架构极其轻量正交，与原生`kube-scheduler`、`DRA`（动态资源分配）及`Kubeflow Trainer / JobSet / LWS`无缝咬合，支持队列借用与`TAS`（拓扑感知调度） | 仅管“何时放行作业入池”，单`Pod`精细打分与单机微观隔离仍依赖底层调度器插件配合；适合偏云原生标准栈团队 |
| **`Koordinator`** | `CNCF`沙箱级**大规模在线离线混部调度系统**（源于阿里生产混部实践） | 擅长单机微观`QoS`（服务质量）干扰抑制（`CPU`缓存/内存带宽隔离、负载感知重调度）与大规模在线微服务混部压榨 | 在线推理与通用大数据/微服务极度重度混部的大型互联网算力池 |

- **适用场景**：**需要同一套千卡算力池同时承载“交互式开发 + 分布式预训练/后训练 + `7×24`小时高并发在线推理 + 智能体沙箱”、追求全天潮汐混部高利用率的企业级训推一体平台**。

## 高网训练三大核心场景对比

![400G与800G高网训练下Slurm原生栈与云原生Kubernetes分层栈在跨叶脊交换机聚拢、单机四维NUMA对齐及非对称NVLink子集挑选上的深度对比](https://johng.cn/assets/images/image-3-fa9685265118c2d56c047cce22ef07a3.webp)

明确了推理侧普遍运行在`Kubernetes`之上后，焦点自然落回对调度能力要求较高的**大规模高网训练场景**：在`400G/800G`无损高性能网络环境下，传统超算调度器`Slurm`开箱即用的三大核心能力，在云原生`Kubernetes`训练生态里究竟演进到了什么程度、需要靠哪些组件补齐？

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 450, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart LR
    subgraph SlurmStack ["<span style='white-space:nowrap'>Slurm 原生一体化高网训练栈</span>"]
        direction TB
        ST1["跨机拓扑：topology.conf (tree/block)<br/>--switches 强控最小叶交换机跨度"] --> ST2["单机 NUMA：gres.conf + enforce-binding<br/>按 Socket 硬绑 CPU 核心"] --> ST3["卡间互联：AutoDetect=nvml 自动填 Links<br/>调度层直选 NVLink 紧密子集"]
    end

    subgraph K8sStack ["<span style='white-space:nowrap'>Kubernetes 云原生分层拼装训练栈</span>"]
        direction TB
        KT1["跨机拓扑：Volcano HyperNode CRD<br/>对接 UFM/LLDP 或标签树聚拢调度"] --> KT2["单机 NUMA：Kubelet Topology Manager<br/>联合对齐 CPU + RAM + GPU + RDMA NIC"] --> KT3["卡间互联：DRA (v1) matchAttribute<br/>或 DevicePlugin GetPreferredAllocation"]
    end

    SlurmStack ~~~ K8sStack
```

我们将两大体系在高性能网络训练三大决定性场景下的实现机制与工程成熟度客观对照如下：

| 高网训练核心评估场景 | `Slurm`实现机制与优劣势 | 云原生`Kubernetes`生态实现机制与补齐路径 |
| :--- | :--- | :--- |
| **场景一：跨`Leaf / Spine`（叶接入/脊骨干）交换机多机网络拓扑调度** | **极度成熟**：通过静态`topology.conf`（配合`slurmibtopology`扫描生成）内置`Best-Fit`最低交换机树算法，用户一行`--switches=2`即可严控跨机柜跳数 | **依靠批调度`CRD`（自定义资源定义）补齐**：原生调度器缺失，生产通过**`Volcano HyperNode`**（支持`UFM`统一网络管理平台自动发现与`Hard/Soft`层级约束）或`Kueue TAS`还原交换机树聚拢能力 |
| **场景二：单节点`CPU + 内存 + GPU + 网卡`同`NUMA`亲和** | **局部成熟但欠缺网卡纳管**：`gres.conf`支持`GPU-CPU`同`Socket`（处理器物理插槽）硬绑定，但调度器不直接分配`RDMA NIC`，需靠用户`MPI`（消息传递接口）`/ NCCL`启动脚本自行对齐网卡 | **组件协同更全面但分两阶段**：通过`Kubelet Topology Manager`同时汇聚`CPU`、内存、`GPU`与**`RDMA`网卡插件**四方`NUMA Hint`（亲和位掩码提示）做严格本地对齐（或由`DRA`前置） |
| **场景三：单机非对称多卡（`NVLink Bridge`）最优子集挑选** | **开箱即用**：设置`AutoDetect=nvml`自动构建卡间`Links`连接权重矩阵，调度阶段直接挑出带桥接器的双卡/四卡组合 | **整机`NVSwitch`（板载全互联交换芯片）无感，半机靠`DRA`演进**：八卡`SXM`（高速专用模组接口）全互联节点任意子集等速无差异；`PCIe`局部桥接机型靠`GetPreferredAllocation`（设备插件优选分配接口）辅助优选或`DRA`约束对齐 |

:::info 延伸阅读
若需进一步查阅`Slurm topology.conf / gres.conf`完整语法与两者在三种高网训练场景下的配置逐行对照，可参考站内深度调研[Slurm与Kubernetes在AI训练高网场景下的差异对比](https://johng.cn/ai/slurm-vs-k8s-high-performance-network)。
:::

## 分场景选型决策与云原生演进路径

![四大核心AI负载场景调度选型决策矩阵与八卡整机独占跑大训、同轨胖树配Volcano及分池装箱防碎卡的云原生生产演进法则](https://johng.cn/assets/images/image-4-797d5e412417723d513145ffe2c4ef4d.webp)

综合以上训推场景边界与高网能力对比，企业在做集群调度底座规划时，应严格按自身**核心业务负载场景**对号入座，切忌脱离场景混谈选型：

| 核心业务负载场景 | 适用底层调度架构组合 | 核心选型依据与边界说明 |
| :--- | :--- | :--- |
| **纯在线推理服务场景**（高并发在线`API`、`Agent`推理、多机`PD`分离推理） | **云原生`Kubernetes`**：单机推理用原生`kube-scheduler + HPA/KEDA`；跨机多节点/`PD`分离推理叠加`LWS + Volcano / Kueue` | 微服务流量治理、灰度自愈与秒级弹性扩缩容是`K8s`的核心强项；**`Slurm`与`Slurm-on-K8s`均不适用于在线推理** |
| **纯离线大规模训练专群**（超算中心、科研院所，或与推理物理隔离的独立预训练集群） | **`Slurm + Pyxis / Enroot`**（传统超算栈）或**`Kubernetes + Volcano / Kueue`**（云原生训练栈） | `100%`纯批处理训练无在线服务诉求；资深`HPC`团队可沿用`Slurm`发挥原生高网拓扑成熟度（若有推理业务需另建独立`K8s`集群），云原生团队可直接用`K8s`批调度栈承载 |
| **存量`Slurm`训练团队向云原生底座迁移过渡** | **统一`Kubernetes`底座**：`Slinky (Slurm-on-K8s)`**仅跑训练批作业** + 原生`K8s`**直接跑在线推理** | `Slurm-on-K8s`专供兼容算法侧存量`sbatch`训练脚本，在线推理仍走原生`K8s`编排，先行实现底层物理机与监控存储统一收口 |
| **企业级千卡训推一体与潮汐混部集群**（本专栏后续实操场景） | **云原生`Kubernetes v1.35` + `Volcano` + `Kubelet Topology Manager`**（亦可按团队技术栈选用`Kueue`等组件） | 顺应推理侧普遍基于`K8s`运行的现状，将分布式训练与在线推理统一至同一套云原生调度体系，便于打通队列借还与昼夜潮汐混部 |

为什么像`OpenAI`（公开披露在单一`Kubernetes`集群扩展至`7,500+`高配节点承载旗舰大模型预训练）以及国内众多头部大模型团队，即便在大规模训练场景中也越来越坚定地收敛至纯云原生`Kubernetes`体系？拆解头部团队的工程实践，可以提炼出一条极具实操指导意义的**“化繁为简、分层补齐”生产演进路径**：

1. **大训练坚持“八卡整节点独占”消除机内碎片博弈**：对于`16`卡至`1,024`卡规模的分布式预训练与全参微调，强制以**`8 GPU + 8 RDMA NIC`整机大`Pod`**为最小调度粒度——如此一来，机箱内`NVSwitch`全互联与`1:1 PCIe Switch`（`PCIe`硬件交换芯片）直通天然`100%`生效，根本无需调度器在单机内费力挑选哪两张卡连得更近！
2. **用无阻塞同轨胖树（`Rail-Optimized Fat-Tree`）耦合`Volcano`批调度栈**：底层物理网络保障`1:1`无收敛带宽降低跨机柜敏感度，上层部署**`Volcano`**一举补齐**`Gang`成组防死锁、部门层级队列弹性借还与`HyperNode`叶脊交换机聚拢调度**三大核心训练拼图。
3. **在线推理与小作业收拢至专属池与潮汐混部池精细治理**：在线推理基线稳居`Kubernetes`专属推理池，不满`8`卡的交互式开发、微调与弹性扩容推理引导至切分池与潮汐混部池，开启`Kubelet Topology Manager`单机`NUMA`对齐与`Binpack`紧密装箱，避免小容器把八卡整机训练节点打散成碎片。

## 总结

选准千卡智算集群的调度底座，核心在于打破“不分场景盲目对比调度器”的思维定式，在负载特征与全局算力利用率之间算清工程总账：

1. **看透六大痛点，拒绝在分布式训练与混部池裸跑默认调度器**：成组就绪死锁、碎片卡空转、静态配额孤岛、紧急任务无抢占、异构慢卡拖累与跨交换机散落，决定了多团队共享的千卡集群必须引入具备全局成组与硬件拓扑视角的调度引擎。
2. **坚持“先分清训推场景、再选定调度底座”的选型原则**：在线推理场景普遍基于`Kubernetes`生态承载；`Slurm`超算集群及`Slurm-on-K8s`（`Slinky`）均面向大规模训练批作业而非在线推理。独立纯训练专群可视团队背景选择`Slurm`或`K8s`批调度栈；而兼顾大规模训练与`7×24`小时在线推理的企业级千卡集群，**基于`Kubernetes`统一底座搭配`Volcano`等云原生批调度组件**，是实现训推池化与潮汐混部的可行工程路径。
3. **遵循“整机跑大训、分池管推理、分层对齐拓扑”实践路径**：通过整节点调度化解机内拓扑复杂度，依托`Volcano`与`Kubelet`协同补齐成组队列、机内`NUMA`绑核与跨机交换机聚拢能力，让云原生底座兼顾接近传统超算的训练通信效率与敏捷的在线推理弹性。

## 参考资料

- [OpenAI Engineering Blog: Scaling Kubernetes to 7,500 Nodes](https://openai.com/index/scaling-kubernetes-to-7500-nodes/)
- [SchedMD Official Documentation: Slurm High-Performance Topology & GRES Guide](https://slurm.schedmd.com/topology.html)
- [CNCF Volcano Official Documentation: Cloud-Native Batch System for AI/HPC](https://volcano.sh/en/docs/)
- [SchedMD Slinky Project: Running Slurm Workloads Natively on Kubernetes](https://github.com/SchedMD/slinky-operator)
