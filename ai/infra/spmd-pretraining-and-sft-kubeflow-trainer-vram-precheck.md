---
title: "50 | 同步预训练与微调：VolcanoJob编排、5D显存预检与统一作业注入"
url: "https://johng.cn/ai/infra/spmd-pretraining-and-sft-kubeflow-trainer-vram-precheck"
markdown_url: "https://johng.cn/ai/infra/spmd-pretraining-and-sft-kubeflow-trainer-vram-precheck.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.5 开发训练平台与模型流水线建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-09-30"
updated: "2026-10-04"
description: "多机同步预训练若仅做YAML透传，易因低估激活显存或跨机张量并行导致排队数小时后秒级OOM。对比VolcanoJob与Kubeflow Trainer架构权衡，贯通两阶段通信、5D显存拓扑预检、五道基线注入与单任务VolcanoJob实战。"
keywords: ["千卡集群实战", "同步预训练", "监督微调SFT", "离线偏好对齐DPO", "VolcanoJob", "Volcano插件", "Kubeflow Trainer对比", "提交前显存预检", "5D并行拓扑校验", "激活重计算公式", "Rendezvous两阶段通信", "多机Rank映射", "HyperNode拓扑调度", "抢占整组止损", "高速共享网盘注入", "POSIX身份对齐", "NCCL环境变量基线", "Ubuntu 26.04实战"]
---

# 50 | 同步预训练与微调：VolcanoJob编排、5D显存预检与统一作业注入

## 同步训练提单痛点与算子选型

![同步训练提单三道高频陷阱与算子选型权衡：对比原生VolcanoJob单级同构编排与Kubeflow Trainer v2四级蓝图解耦的五维工程边界](https://johng.cn/assets/images/image-37a5e8011a04241114a0b63ddf6dfb0a.webp)

当算法工程师在上一篇的个人开发工作台中完成模型结构调试、分词验证与单步前向试跑后，便进入整个训练体系中消耗算力卡时占比最高的常规主航道——提交数十至上千张加速卡规模的**同构对等同步训练**，即**`SPMD`（`Single Program, Multiple Data`，单程序多数据）范式**，统一涵盖基座预训练`PT`、继续预训练`CPT`、全参监督微调`SFT`、`LoRA`微调，以及离线偏好对齐（`DPO / ORPO / KTO`）与奖励模型（`RM`）训练。

:::info 编排视角说明
训练平台建设按**分布式计算图与编排范式**（而非算法生命周期阶段）划分底座。算法上`SFT / LoRA`、`DPO / ORPO / KTO`与`RM`训练均属后训练，但因无在线推理采样环、与预训练同属同构锁步的`SPMD`范式，故统一归入本篇编排；引入在线`Rollout`与判分闭环的强化学习后训练属`MPMD`异构范式，在下一篇单独展开。
:::

### 同步训练提单的三道高频陷阱

在`SPMD`训练中，所有`Worker`副本加载完全相同的容器镜像与入口脚本，按全局`Rank`对称切分计算图并通过[`NCCL`](https://github.com/NVIDIA/nccl)集合通信锁步迭代。若上层控制面不做业务抽象与前置门禁，仅让研发人员手写原生`Kubernetes YAML`透传下发，生产研发立刻就会掉入三道高频陷阱：

- **排队数小时出队后第`1`步秒级`OOM`或通信退化**：算法人员低估混合精度优化器状态与长序列动态激活显存，或在八卡主机上误将高频阻塞的张量并行（`TP`）跨机铺设，导致`64`卡作业好不容易凑齐整机成组点火，却在首个`Step`集体`CUDA OOM`或算力利用率跌破`15%`；
- **管理员基础设施基线与算法业务参数耦合缠绕**：多轨[`Multus`](https://github.com/k8snetworkplumbingwg/multus-cni) `RDMA`网卡注解、`HyperNode`交换机拓扑策略与大容量`/dev/shm`本属基础设施运维范畴，若散落在每个算法项目的提单清单中，一次集群网口升级就要全员改脚本；
- **底层安全与存储契约漏配引发连锁故障**：手写清单稍有疏忽漏配非`root`数字身份、`/dev/shm`内存卷或将共享网盘`hostPath`误写为`DirectoryOrCreate`，就会引发`Checkpoint`属主污染、`DataLoader Bus error`崩溃甚至节点掉挂载时写爆宿主机系统盘。

### 原生VolcanoJob与Kubeflow Trainer v2选型权衡

围绕如何在[`Kubernetes`](https://kubernetes.io/) + [`Volcano`](https://github.com/volcano-sh/volcano)底座之上编排`SPMD`同步训练任务，社区主要有两条成熟路线：

1. **原生[`VolcanoJob`](https://github.com/volcano-sh/volcano)单任务同构编排架构**：直接采用`batch.volcano.sh/v1alpha1 Job`，在现代[`PyTorch`](https://github.com/pytorch/pytorch) `2.x` + [`torchrun`](https://docs.pytorch.org/docs/stable/elastic/run.html)范式下，无需拆分冗余的`master / worker`双`Task`角色，也无需依赖易受版本差异影响的框架专用插件——只需定义**单个同构`worker`任务**，开启`Volcano`最成熟稳定的`env`（自动注入`VC_TASK_INDEX`）与`svc`（自动创建无头寻址`Headless Service`）两个基础插件，配合原生`minAvailable`成组、`networkTopology` `HyperNode`拓扑聚拢与`policies`（`PodEvicted / PodFailed -> RestartJob`）整组止损策略即可完成全生命周期编排。在具备自研控制面的平台中，基础设施基线与业务参数模板由控制面统一收口转译，无需额外引入外围训练`Operator`。
2. **[`Kubeflow Trainer v2`](https://github.com/kubeflow/trainer)运行时蓝图解耦架构**：`trainer.kubeflow.org/v1alpha1`重构了早期按框架碎片化割裂的`PyTorchJob / TFJob / MPIJob`体系，以[`Kubernetes SIGs JobSet`](https://github.com/kubernetes-sigs/jobset)为执行底座，引入**管理员维护`ClusterTrainingRuntime`（集群运行时蓝图）+ 算法侧提交轻量`TrainJob`（训练作业实例）**的双层模型，并提供官方`Python SDK`（`TrainerClient`）与数据集/模型`Initializer`声明式预拉取能力。

当平台已经自研了统一控制面并深度依托`Volcano`调度体系时，两者在控制面复杂度、对象级联深度与抢占容错一致性上的差异会非常明显：

| 评估维度 | **原生[`VolcanoJob`](https://github.com/volcano-sh/volcano)**（自研控制面收口） | [`Kubeflow Trainer v2`](https://github.com/kubeflow/trainer)（`TrainJob`） |
| :---: | :--- | :--- |
| **新增组件与`CRD`开销** | **零新增控制器、零新增`CRD`**（直接复用已有`Volcano`底座） | 需额外运维`kubeflow-trainer`与`jobset`两套控制器及`4`类`CRD`（`TrainJob`、`TrainingRuntime`、`ClusterTrainingRuntime`、`JobSet`） |
| **对象展开与排障链路** | **单级展开**（`VolcanoJob → Pod`，原子联动同名`PodGroup`与`Service`） | 四级展开（`TrainJob → JobSet → batch/v1 Job → Pod`），并跨层同步维护`PodGroup`与`Service` |
| **基线模板事实源** | **单一事实源收口在控制面转译器与版本化模板库**，多集群升级零漂移 | 若同时存在自研控制面注入器，易出现“一半配置在集群`ClusterTrainingRuntime`、一半靠`podTemplateOverrides`覆盖”的双处分裂 |
| **抢占回收与容错止损** | **原生`spec.policies`一步原子响应**（`PodEvicted / PodFailed -> RestartJob / TerminateJob`），天然契合跨队列`Reclaim`与`HyperNode`演进 | 驱逐与失败信号需跨`vc-scheduler → K8s Job → JobSet → Trainer`多层异步传导，`Volcano`新字段依赖上游`CRD Schema`适配 |
| **工程适用边界** | **已建自研控制面、深度依赖`Volcano`队列/抢占/`HyperNode`及共享并行存储的平台，统一承载`PyTorch / Megatron / DeepSpeed / LLaMA-Factory`同步训练、原生`MPI`及`NCCL`压测** | **无自研控制面（直接向算法开放`kubectl`或`TrainerClient SDK`）、底层走`kube-scheduler + Kueue`标准`SIGs`生态、或依赖内置`Initializer`与多框架预置配方的团队** |

结合本专栏“自研薄控制面统一转译注入 + 深度复用`Volcano v1.15+`队列抢占与`HyperNode`拓扑 + `XSKY MeshFS`高速共享网盘”的整体架构，为最大限度减少冗余`CRD`维护成本、缩短多机排障与状态监听链路，**本专栏同步预训练与微调主线及后文转译代码、集群部署实操均以原生`VolcanoJob`（单同构`worker`任务 + `env / svc`基础插件）为落地路线展开**；若团队未构建自研控制面，或采用`kube-scheduler + Kueue`调度栈，则可依托`WorkloadOrchestrator`防腐层无缝对接`Kubeflow Trainer v2`路线。

## 多机Rank映射与两阶段双平面通信

![多机同步训练进程三级Rank映射与两阶段双平面通信原理：控制网eth0 Rendezvous签到寻址与数据网RDMA NCCL对等直传分工](https://johng.cn/assets/images/image-1-6968f57060aaed980e3cce6bed9778ba.webp)

无论是平台转译器还是排障工程师，都必须先厘清一个核心底层机理：**分散在不同计算节点容器沙箱内的训练进程，究竟如何互相寻址、分配全局`Rank`并建立高速集合通信通道**？

### 节点、Pod与进程Rank三级映射

在八卡整机分布式训练规范中，普遍遵循**“一节点一`Worker Pod`、一`Pod`一[`torchrun`](https://docs.pytorch.org/docs/stable/elastic/run.html)弹性守护进程、一`GPU`一训练子进程”**的标准三级拓扑。以`4`节点 × `8`卡（`WORLD_SIZE = 32`）同步训练任务为例：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 38, "padding": 14}}}%%
flowchart TB
    Job["<b>多机同步训练作业（VolcanoJob · 单同构 worker Task · WORLD_SIZE = 32）</b>"]
    Job --> P0["<b>worker-0 Pod</b><br/>VC_TASK_INDEX = 0<br/>torchrun 守护进程"]
    Job --> P1["<b>worker-1 Pod</b><br/>VC_TASK_INDEX = 1<br/>torchrun 守护进程"]
    Job --> P2["<b>worker-2 Pod</b><br/>VC_TASK_INDEX = 2<br/>torchrun 守护进程"]
    Job --> P3["<b>worker-3 Pod</b><br/>VC_TASK_INDEX = 3<br/>torchrun 守护进程"]

    P0 --> R0["8 个子进程 · LOCAL_RANK 0~7<br/><b>全局 RANK 0 ~ 7</b>"]
    P1 --> R1["8 个子进程 · LOCAL_RANK 0~7<br/><b>全局 RANK 8 ~ 15</b>"]
    P2 --> R2["8 个子进程 · LOCAL_RANK 0~7<br/><b>全局 RANK 16 ~ 23</b>"]
    P3 --> R3["8 个子进程 · LOCAL_RANK 0~7<br/><b>全局 RANK 24 ~ 31</b>"]

    classDef root fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    classDef pod fill:#F0FDFA,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef rank fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    class Job root;
    class P0,P1,P2,P3 pod;
    class R0,R1,R2,R3 rank;
```

在`VolcanoJob`单同构`worker`任务模式下，`Volcano`内置`env`插件会自动为每个`Pod`注入从`0`递增的节点索引`VC_TASK_INDEX`（天然充当`NODE_RANK`），控制面转译器则统一写入`NNODES`、`NPROC_PER_NODE`、`MASTER_ADDR={job-name}-worker-0.{job-name}`与`MASTER_PORT=29500`（若采用`Kubeflow Trainer v2`则由其`Torch`插件对应注入`PET_*`前缀变量）。容器启动后通过`exec torchrun`拉起`8`个本地子进程，按`RANK = NODE_RANK × NPROC_PER_NODE + LOCAL_RANK`推导全局唯一`RANK (0..31)`，并通过`torch.cuda.set_device(LOCAL_RANK)`锁定对应物理加速卡。

### 控制网Rendezvous握手与参数网NCCL直传分工

拿到各自的`RANK`编号后，分散在`4`台物理机容器沙箱内的`32`个训练进程仍处于“彼此失联”状态——谁也不知道其他`31`个同伴位于哪台宿主机、各自的`RDMA`网卡地址是什么，更无法确认所有节点是否已经拉完镜像全部启动。要让它们在训练开始前顺利组队，就需要借助**`Rendezvous`机制**。

**`Rendezvous`**（读作`/ˈrɑːndeɪvuː/`，近似“朗代乌”，其中`z`与词尾`s`均不发音）一词源自法语，原意为**“约定的会合/集结”**，在分布式训练（如[`PyTorch Elastic Rendezvous`](https://docs.pytorch.org/docs/stable/elastic/rendezvous.html)）中特指**多机训练正式起步前，全体进程前往同一约定入口完成“节点发现 + 齐员等待栅栏（`Barrier`）+ 初始元数据交换”的控制面协调过程**。如果把`32`张`GPU`比作分乘多辆车出发的施工队，`Rendezvous`就是**“开工前先在指定大厅集合点名、等全员到齐并互换联系方式”**的环节，它核心解决三件事：

- **约定碰头点（节点发现）**：所有`Pod`通过统一地址找到临时协调中心，无需人工提前抄写每台机器的动态`Pod IP`——固定规模`SPMD`作业直接将`worker-0`的`MASTER_ADDR:MASTER_PORT`设为碰头点；弹性扩缩容模式（`--rdzv-backend=c10d`或`etcd`）则通过`--rdzv-endpoint`指定独立的集结入口。
- **齐员放行栅栏（`Barrier`同步）**：多机拉取数十`GB`镜像存在天然快慢差，先启动的进程会在碰头点阻塞等待，直到预期的全部节点与`Rank`报到完毕才统一放行，避免先启动节点建链直接超时失败。
- **交换建群名片（共享键值存储）**：全员集结后，各进程依托`PyTorch`内置的`c10d TCPStore`（轻量临时键值表）交换启动通信组所需的极少量引导信息（如`Rank 0`生成的全局通信组标识`NCCL UniqueId`），随后`NCCL`经控制网互换各卡拓扑与`RDMA`建链信息，正式拉起高速通信群。

理解了`Rendezvous`的“会合点名”定位，也就自然打破了初学者最常见的一条误区——**误以为“既然`worker-0`被指定为`MASTER_ADDR`，所有`32`张卡算出的百`GB`梯度都要汇集到主节点`eth0`网卡中转”**。事实上，**分布式集合通信严格解耦为走不同物理网络平面的两个独立阶段**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 26, "width": 152, "height": 54, "messageMargin": 36, "boxMargin": 14, "noteMargin": 12, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant DNS as CoreDNS 与<br/>Headless Service
    participant W0 as 主节点 Pod<br/>(eth0 + 高速参数网)
    participant WN as 从节点 Pod<br/>(eth0 + 高速参数网)
    participant Fabric as 机内 NVLink 与<br/>跨机 RDMA 交换网

    rect rgb(239, 246, 255)
        Note over DNS,WN: 阶段一：控制面 Rendezvous 会合签到（走 eth0 带内管理网 · 仅 KB 级元数据）
        W0->>W0: 在 MASTER_PORT (29500) 启动<br/>c10d TCPStore 临时签到台
        WN->>DNS: 查询 Headless Service 域名<br/>解析主节点 eth0 Pod IP
        DNS-->>WN: 返回主节点容器 IP 地址
        WN->>W0: 经 eth0 TCP 报到等齐人<br/>交换 NCCL UniqueId 与 RDMA GID
        W0-->>WN: 全体 32 Rank 集结完毕<br/>广播全局通信拓扑握手包
    end

    rect rgb(240, 253, 250)
        Note over W0,Fabric: 阶段二：数据面集合通信传输（绕开 eth0 与 APIServer · 直走 NVLink 与 RDMA）
        W0->>Fabric: 机内卡间走高速 P2P 互联<br/>跨机经 uverbs 建立 RDMA QP
        WN->>Fabric: 按 Ring / Tree 拓扑对等直传<br/>海量梯度与激活张量 (AllReduce / AllGather)
    end
```

1. **第一阶段（控制面`Rendezvous`会合签到，走`eth0`带内管理网）**：`Volcano svc`插件自动创建的同名`Headless Service`（`clusterIP: None`）赋予各`Pod`确定性集群域名`{job-name}-worker-{index}.{job-name}`。在固定规模`SPMD`启动模式下，`torchrun`先为各卡子进程分配静态`Rank`并注入`MASTER_ADDR / MASTER_PORT`，随后各进程调用`init_process_group`经`eth0`连接`worker-0`上的`c10d TCPStore`完成齐员报到与`NCCL UniqueId`分发，再由`NCCL`控制通道（对应`NCCL_SOCKET_IFNAME=eth0`）交换各卡`RDMA GID / QP`寻址描述符，全程通信量仅数`KB`。
2. **第二阶段（数据面`NCCL`张量同步，走机内`NVLink`与跨机`RDMA`参数网）**：`Rendezvous`签到与通信组初始化一旦完成，`MASTER_ADDR`临时签到台的协调职责即告结束。后续每步迭代的百`GB`级`AllReduce / ReduceScatter / AllGather`流量完全绕开`eth0`与`APIServer`，由各训练进程经机内高速互联与跨机`GPUDirect RDMA`（对应`NCCL_IB_HCA`）对等线速直传。

:::info 延伸阅读
若希望结合单机入门视角对照理解容器资源映射，可一并参阅站内基础文档[基于云原生的训练平台容器、资源与分布式通信原理](https://johng.cn/ai/k8s-training-container-resources-distributed-communication)。
:::

## 提交前显存测算与5D拓扑预检

![提交前单卡峰值显存定量测算与5D并行拓扑预检门禁：三端同源纯函数与PoolTopology解耦、16Ψ与ZeRO静态分片、长序列激活重计算、Scale-Up物理域红线及72B 64卡干跑验证](https://johng.cn/assets/images/image-1-96cbe253ca0cc866b61b373be74972b4.webp)

理顺了多机`Rank`坐标与两阶段双平面通信，作业便具备了在集群中拉起并建立高速互联的条件。但**“任务能成功拉起”并不代表“显存装得下、多机跑得快”**。在多租户共享的大规模算力池中，同步训练强依赖`Volcano`整机成组调度（`Gang Scheduling`），作业从提交到凑齐全部物理节点往往需要等待数十分钟甚至数小时。如果平台缺乏入队前的定量校验，仅凭人工经验填单提交，生产环境极易集中爆发三类高代价问题：

- **隐性显存算不清，苦等排完队却在第`1`步秒级`OOM`**：算法人员估算显存时，往往容易只盯着模型权重本身的体积（例如`72B`模型按`BF16`每参数`2`字节估算仅约`144 GiB`），却忽略了两笔远超权重本身的隐性开销——一是混合精度`AdamW`训练时，权重、梯度与`FP32`优化器状态叠加形成的**静态状态显存**（未分片`DDP`下高达`16Ψ`字节，其中`Ψ`即模型总参数量，前序基础篇章亦记作`N`）；二是上下文拉长至`32K ~ 128K`后，随层数、微批大小与序列长度急剧膨胀的**动态激活张量（`Activation`）**，以及`CUDA / NCCL`运行时缓存与显存碎片。一旦算漏，数十上百张卡好不容易凑齐整机、拉完大镜像并完成`Rendezvous`握手，刚进入首个`Step`前反向传播就会全员`CUDA OOM`崩盘，此前消耗的排队时间与点火卡时彻底归零。
- **`5D`并行切分与物理拓扑错配，不报错却沦为低效“算力黑洞”**：大规模模型训练通常会联合切分五个并行维度（简称**`5D`并行**）——数据并行（`DP`）、张量并行（`TP`，常配合序列并行`SP`切分非矩阵层激活）、流水线并行（`PP`）、上下文并行（`CP`）与专家并行（`EP`）。这五类并行的通信频率差异悬殊，而底层集群天然存在**机内`Scale-Up`高速全互联域**（如常规八卡主机`NVLink`或超节点高速互联域）与**跨机`Scale-Out RDMA`参数网**两级带宽落差，部分调试或推理队列甚至未配备无损`RDMA`。一旦配置违背物理边界，例如把每层前反向都要阻塞同步的`TP`跨机铺设（八卡机设`TP=16`，或设无法整除`8`的`TP=6`导致某组横跨两机）、在无`RDMA`队列误提跨机同步任务、层数不能整除`PP`或微批数偏小造成严重流水线空等气泡（`Bubble`），亦或在多机规模下盲目开启全局`ZeRO-3`引发跨机`AllGather`风暴，作业往往不会立刻报错退出，而是静默跑在极低的算力利用率（`MFU`）下，白白吞噬昂贵算力。
- **人工把关难复用，硬件假设硬编码与多端校验口径分裂**：单靠资深工程师在提单群里肉眼估算，既跟不上高频实验迭代，也难免百密一疏；若把“单机`8`卡、单卡`80 GiB`”等特定卡型假设硬编码在页面或训练脚本中，一旦集群混部多代加速卡或引入`Scale-Up`域更大的超节点便立刻失效；同时，若`Web`提单表单、后端接口与命令行各自维护一套校验规则，还会频繁出现“页面提示通过、后端提交被拒”或“脚本直调`API`绕过检查”的治理缺口。

为把“排完队占上真卡才试错”的高昂代价彻底拦截在入队之前，大仓控制面将显存核算与拓扑校验**整体左移为提交前准入门禁**，由此引出一套**“硬件画像解耦 + 四维定量建模 + 硬拦软警分级 + 三端同源纯函数”**的提交前预检方案：

1. **用队列拓扑画像（`PoolTopology`）解耦具体硬件型号**：不把某款加速卡规格写死在规则中，而是把任意目标训练队列抽象为四个硬件无关的物理边界——单节点物理卡数（`GPUsPerNode`）、单卡可用显存上限（`VRAMGiB`）、`Scale-Up`全互联域最大卡数（`MaxScaleUpSize`）与是否配备跨机无损`RDMA`参数网（`HasLosslessNet`）。同一套预检规则即可无感适配常规八卡机、多代混部资源池乃至超节点集群。
2. **构建覆盖显存、拓扑与效率的四维定量模型**：将前序基础篇章推导过的混合精度`16N`显存账本（见[为什么AI演进强依赖底层硬件资源](https://johng.cn/ai/infra/why-ai-depends-on-hardware-walls-and-thousand-gpu-cluster)）与[`ZeRO`](https://www.deepspeed.ai/tutorials/zero/) / [`FSDP`](https://docs.pytorch.org/docs/stable/fsdp.html)通信特征（见[NCCL集合通信核心原理解析](https://johng.cn/ai/infra/nccl-collective-communication-principles-and-tuning)）转化为确定性计算公式，补全长序列动态激活（结合`CP`、`SP`与激活重计算开关）及运行时碎片余量测算，并围绕**“通信越密越放机内`Scale-Up`、通信越疏越放跨机`Scale-Out`”**的物理规律校验`5D`并行红线与流水线气泡率。
3. **实行“硬拦截守底线 + 软告警引调优”两级准入反馈**：对必然触发`OOM`或严重违背物理拓扑的致命配置（峰值显存超上限、跨机`TP`、无`RDMA`跨机、层数不能整除`PP`）执行**硬拦截**拒绝入队，同时直接给出改法建议（如开启激活重计算、调高`ZeRO`分片或`PP`）；对能够跑通但存在显著吞吐损耗的配置（如`PP`高气泡率、多机全局`ZeRO-3`）输出**软告警**引导调优，在守住算力底线的同时保留实验探索灵活性。
4. **沉淀为无副作用纯函数子包，实现三端同源复用**：将整套预检逻辑收敛进大仓控制面纯函数子包**`apps/backend/internal/service/training/estimator`**（仅依赖输入规格与队列画像，不访问数据库或集群状态），统一供给**前端提单页实时试算回显**（边调并行参数边看预估显存与告警提示）、**后端提交接口强门禁拦截**（阻断绕过页面直调`API`的问题作业）以及**`platform-cli`本地零算力干跑**（提交前在开发机终端一键自检）三端共用，彻底消除多入口校验口径漂移。

### 定量预估模型与两级物理拓扑红线

基于上述方案，预检器读取目标队列的`PoolTopology`拓扑画像与作业并行配置，执行四维确定性准入核验（下表中静态状态以模型总参数量`Ψ`计；动态激活系数`34`与`2`对应启用[`FlashAttention`](https://github.com/Dao-AILab/flash-attention)消除注意力分数二次项后、未开与全量开启激活重计算时的单层`BF16`经验字节系数；拓扑排布按通信密集度从高到低依次由机内向跨机展开）：

| 预检规则维度 | 定量建模与代码校验准则 | 拦截与软预警动作 |
| :---: | :--- | :--- |
| **维度一**<br/>**静态模型状态分片** | 设模型参数量为`Ψ`、张量/流水线并行度`t / p`、数据并行分片度`d`：<br/>• `DDP`：`16Ψ / (t×p)`；`ZeRO-1`：`4Ψ/(t×p) + 12Ψ/(t×p×d)`<br/>• `ZeRO-2`：`2Ψ/(t×p) + 14Ψ/(t×p×d)`；`ZeRO-3`：`16Ψ/(t×p×d) + 3 GiB`<br/>• `BF16 LoRA`：`(2Ψ_base + 16Ψ_lora) / (t×p)`<br/>• 离线`DPO`：未预缓存参考概率时额外叠加冻结参考权重`2Ψ_ref/(t×p)`（`ZeRO-3 / FSDP`下再按`d`分片，`LoRA-DPO`可复用冻结基座），且正负样本成对输入令微批激活翻倍 | 叠加动态激活与`6 GiB`运行时缓冲（`CUDA / NCCL`）再乘`1.10`碎片安全系数；若`M_peak > VRAMGiB`直接拒绝提单并给出重计算或分片调优建议 |
| **维度二**<br/>**长序列动态激活测算** | 设层数`L`、隐藏维`h`、微批`b`、序列长`s`（上下文并行`cp`切分后为`s/cp`）：<br/>• 未开重计算（开`SP`）：`M_act ≈ 34 × L × b × (s/cp) × h / t`<br/>• 全量激活重计算（开`SP`）：`M_act ≈ 2 × L × b × (s/cp) × h / t` | 提前拦下`32K ~ 128K`长上下文微调中极易忽视的激活张量显存爆炸 |
| **维度三**<br/>**两级物理域拓扑红线** | • 逐层阻塞同步的`TP / SP`严格锁死在`Scale-Up`域内（`TP <= MaxScaleUpSize`且整除`GPUsPerNode`）<br/>• 跨节点强同步任务要求目标队列具备无损`RDMA`网；层数`L`须被`PP`整除<br/>• 进程通信组遵循**由内向外排布**：`TP/SP → EP → CP → PP → DP` | 跨机`TP`或无`RDMA`池提跨机训练**硬拦截报错**；多机全局`ZeRO-3`触发**软告警**（提示优先评估机内`HSDP`或`ZeRO-1 + PP`） |
| **维度四**<br/>**流水线气泡率预警** | 流水线气泡率`Bubble = (PP - 1) / GradAccumSteps` | 当`PP > 1`且梯度累积微批数`< 4 × PP`时在提单界面高亮高气泡率预警 |

:::info 小提示
维度四所校验的**流水线气泡率**（`Pipeline Bubble Ratio`），衡量的是流水线并行（`PP`）中加速卡因等待上下游传递数据而空转的效率损耗。在`PP`模式下，模型按层切分为多个顺序接力的阶段（`Stage`），每步迭代会将全局批次拆分为多个微批（`MicroBatch`，数量即`GradAccumSteps`）依次送入流水线：如同装配线在**开机预热（后道工位等前道送来半成品）**与**收尾排空（前道工位等后道回传反向梯度）**期间无法满员运转一样，这段时间内部分`GPU`只能空等计算，在时间轴上形似空洞，故称为**流水线气泡**（`Bubble`）。在经典`GPipe / 1F1B`流水线调度中，单步迭代的空等开销与有效计算耗时之比约为`(PP - 1) / GradAccumSteps`（更严格的墙钟时间占比为`(PP - 1) / (GradAccumSteps + PP - 1)`，当微批数远大于`PP`时两者趋近）。

微批数越少、`PP`级数越大，气泡率越高、算力空耗越严重；因此平台以`GradAccumSteps >= 4 × PP`作为经验警戒线（将气泡开销控制在`25%`以内），不足时触发软告警引导调优。
:::

### 提交前显存与拓扑校验参考代码

以下给出`apps/backend/internal/service/training/estimator/validator_ref.go`核心参考实现：

```go
// apps/backend/internal/service/training/estimator/validator_ref.go —— 提交前 5D 并行拓扑拦截与峰值显存预估参考示例
package estimator

import (
	"fmt"
	"math"
)

type PoolTopology struct {
	GPUsPerNode    int     // 单节点物理卡数，如 8
	VRAMGiB        float64 // 单卡可用显存上限 (GiB)
	MaxScaleUpSize int     // Scale-Up 高速全互联域上限（常规八卡主机为 8，超节点可为 72）
	HasLosslessNet bool    // 是否配备跨机无损 RDMA 参数网
}

type ParallelJobSpec struct {
	TotalParamsBillion  float64
	HiddenSize          int
	NumLayers           int
	SeqLen              int
	MicroBatchSize      int
	GradAccumSteps      int
	TP, PP, DP, CP, EP  int
	ZeROStage           int // 0 / 1 / 2 / 3
	ActivationRecompute bool
	SequenceParallel    bool
}

type CheckReport struct {
	EstimatedVRAMGiB float64  `json:"estimatedVramGiB"`
	BubbleRatio      float64  `json:"bubbleRatio"`
	Warnings         []string `json:"warnings,omitempty"`
}

func ValidateAndEstimate(spec ParallelJobSpec, pool PoolTopology) (*CheckReport, error) {
	if spec.TP < 1 || spec.PP < 1 || spec.DP < 1 || spec.CP < 1 || spec.EP < 1 {
		return nil, fmt.Errorf("所有并行维度参数均须 >= 1")
	}
	worldSize := spec.TP * spec.PP * spec.DP * spec.CP
	if worldSize > pool.GPUsPerNode && !pool.HasLosslessNet {
		return nil, fmt.Errorf("目标队列未配备跨机无损 RDMA 参数网，禁止提交跨节点 (%d 卡) 强同步训练任务", worldSize)
	}
	if spec.TP > pool.MaxScaleUpSize {
		return nil, fmt.Errorf("TP=%d 超出资源池 Scale-Up 高速互联域上限 (%d)，跨节点 TP 会引发严重通信阻塞", spec.TP, pool.MaxScaleUpSize)
	}
	if spec.TP <= pool.GPUsPerNode && pool.GPUsPerNode%spec.TP != 0 {
		return nil, fmt.Errorf("TP=%d 必须整除单节点卡数 (%d)，防止单个 TP 组横跨两台机器", spec.TP, pool.GPUsPerNode)
	}
	if spec.NumLayers%spec.PP != 0 {
		return nil, fmt.Errorf("模型层数 (%d) 无法被 PP=%d 整除，会导致流水线 Stage 负载失衡", spec.NumLayers, spec.PP)
	}

	report := &CheckReport{}
	if spec.PP > 1 {
		report.BubbleRatio = float64(spec.PP-1) / float64(max(spec.GradAccumSteps, 1))
		if spec.GradAccumSteps < 4*spec.PP {
			report.Warnings = append(report.Warnings,
				fmt.Sprintf("PP=%d 下微批数 (%d) 偏小，预估气泡率达 %.1f%%，建议调高至 >= %d",
					spec.PP, spec.GradAccumSteps, report.BubbleRatio*100, 4*spec.PP))
		}
	}
	if spec.ZeROStage == 3 && spec.DP*spec.PP*spec.CP > 4 && spec.EP == 1 {
		report.Warnings = append(report.Warnings, "多机规模下开启全局 ZeRO-3 会增加跨机 AllGather 流量，建议评估机内混合分片 (HSDP) 或 ZeRO-1 + PP")
	}

	psi := spec.TotalParamsBillion * 1e9
	modelShard, dpShard := float64(spec.TP*spec.PP), float64(spec.DP*spec.CP)
	var staticBytes float64
	switch spec.ZeROStage {
	case 1:
		staticBytes = (4*psi)/modelShard + (12*psi)/(modelShard*dpShard)
	case 2:
		staticBytes = (2*psi)/modelShard + (14*psi)/(modelShard*dpShard)
	case 3:
		staticBytes = (16*psi)/(modelShard*dpShard) + 3.0*(1<<30)
	default:
		staticBytes = (16 * psi) / modelShard
	}

	tokensPerShard := float64(spec.MicroBatchSize*spec.SeqLen) / float64(spec.CP)
	var actBytes float64
	if spec.ActivationRecompute {
		spDiv := 1.0
		if spec.SequenceParallel {
			spDiv = float64(spec.TP)
		}
		actBytes = 2.0 * float64(spec.NumLayers) * tokensPerShard * float64(spec.HiddenSize) / spDiv
	} else {
		factor := 10.0 + 24.0/float64(spec.TP)
		if spec.SequenceParallel {
			factor = 34.0 / float64(spec.TP)
		}
		actBytes = float64(spec.NumLayers) * tokensPerShard * float64(spec.HiddenSize) * factor
	}

	report.EstimatedVRAMGiB = math.Round(((staticBytes+actBytes+6.0*(1<<30))*1.10/(1<<30))*10) / 10
	if report.EstimatedVRAMGiB > pool.VRAMGiB {
		return report, fmt.Errorf("预估单卡峰值显存 %.1f GiB 超出资源池上限 %.0f GiB，请开启激活重计算或增大 ZeRO/PP 切分",
			report.EstimatedVRAMGiB, pool.VRAMGiB)
	}
	return report, nil
}
```

在`Ubuntu 26.04 LTS`开发工作台终端中，算法人员可在正式入队前调用`platform-cli`零算力干跑校验：

```bash
# 在 Ubuntu 26.04 LTS 开发容器内执行提交前 5D 并行拓扑与显存干跑预检
platform-cli train validate \
  --queue llm-pretrain \
  --params-billion 72 --layers 80 --hidden-size 8192 \
  --seq-len 8192 --micro-batch 1 --grad-accum 32 \
  --tp 8 --pp 2 --dp 4 --zero-stage 1 \
  --sequence-parallel --activation-recompute

# 预期输出：
# [PASS] 拓扑校验通过：总卡数 64 (8 节点 × 8 卡)，TP=8 收敛于单机 Scale-Up 域内
# [INFO] 流水线气泡率预估：3.1% (PP=2, MicroBatches=32)
# [PASS] 单卡峰值显存预估：63.4 GiB / 80.0 GiB (安全余量 20.8%)
```

## 统一规格转译与五道强制基线注入

![同步训练容器双账本边界与五道强制基线注入：区分宿主机系统内存与GPU硬件显存、呈现SPMDTrainSpec经Go控制面转译为原生VolcanoJob的确定性链路与五道不可绕过安全通信基线](https://johng.cn/assets/images/image-2-8a0c839b5544f89d3ebd70496687645e.webp)

通过预检门禁后，大仓`apps/backend/internal/service/training`模块的转译器（`translator`）与注入器（`injector`）将高层业务表单统一渲染为**原生`VolcanoJob`单同构`worker`任务**，同时严守容器资源账本与五道服务端安全底线，避免客户端直接透传原始`PodSpec`。

### 容器系统内存与设备显存双账本边界

转译器在生成`Pod`资源声明时须严守三条资源账本准则：
1. **严格区分宿主机系统内存与`GPU`硬件显存，并锁定`Guaranteed QoS`**：前文`estimator`保护的是加速卡`HBM`显存（超限抛`CUDA out of memory`）；`Pod`中的`resources.limits.memory`受宿主机`cgroups v2`管辖，约束的是**宿主机系统内存**（超限触发内核`OOM Killer`返回`ExitCode 137`）。所有训练容器的`cpu`与`memory`必须满足**`requests == limits`**（锁定`Guaranteed QoS`），避免节点承压时退化为`Burstable`被优先驱逐，同时杜绝多租混部超卖或同步训练节点间资源不对称。
2. **同池异配按最小有效规格折算，并采用固定额度预留**：同卡型节点常因批次差异存在`CPU`/内存不一致。小幅差异在同一调度池内按**池内节点最小有效规格**向下对齐，保障多机成组调度不卡`Pending`；跨档大差异（如`512 GiB`与`1280 GiB`、`2048 GiB`并存）则应按`卡型 + 主机规格档位`打`SKU`标签拆分子池，避免高配机主机资源闲置。单节点有效额度应在`Node.Status.Allocatable`基础上扣除**固定预留额度**（不按百分比扣减——大规格节点按比例预留会造成数十上百`GiB`无谓浪费），默认参考预留**`5C / 10 GiB`**承接常驻`DaemonSet`与系统波动，各团队可按实际组件开销合理调整；随后除以整机卡数并乘以申请卡数得到`Pod`配额（例如池内最小有效节点内存为`1200 GiB`的八卡机，单卡配`150 GiB`）。
3. **扩展设备独占锁定与物理`UUID`对齐**：`nvidia.com/gpu`与`rdma/*`扩展资源同样满足`requests == limits`整数声明；且容器内看到的`GPU 0..7`仅为`CDI`重映射后的局部逻辑序号，控制面监控与异常归因统一绑定不可变的物理`GPU UUID`。

### 五道不可绕过的服务端强制注入规则

严禁客户端直接上传原始`PodSpec`，所有分布式训练作业（含下一篇的强化学习异构后训练）均由服务端注入器统一覆盖以下五项强制基线：

1. **高速共享网盘强校验与开发同路径对齐**：调用`asset`模块将所引用的就绪语料与基座权重以**只读影子`PVC`**挂载入容器（若底层使用宿主机预挂载路径映射，强制指定`hostPath.type: Directory`而严禁`DirectoryOrCreate`，阻断掉挂载时写爆本地系统盘）；同时挂载与个人开发机完全一致的`/workspace`读写目录。
2. **真实非`root`数字身份锁死**：从`iam`模块读取提交人的[`OpenLDAP`](https://www.openldap.org/) `2.6`全局数字`UID/GID`，强制写入`securityContext`（`runAsNonRoot: true`），杜绝`root`进程污染共享网盘`Checkpoint`文件属主。
3. **按`Pod`内存限额的`1/2`显式扩容`/dev/shm`**：突破容器默认`64 MiB`限制，由转译器按`Pod`实际内存`limits`的`1/2`显式设置内存型`emptyDir`的`sizeLimit`（标准套餐下即`池内最小有效节点内存 / 整机卡数 × 申请卡数 × 1/2`；如`512 GiB`内存限额的八卡`Pod`设`256 GiB`，`1200 GiB`有效内存八卡机单卡`150 GiB`对应`75 GiB`）。内存型`tmpfs`采用按需分配（未写入不预占物理页），但已写数据计入同一`cgroup`内存账本：定在`1/2`既对齐`Linux`原生`tmpfs`惯例，足以承接多进程`DataLoader`、机内`IPC`与`Ray Object Store`（默认申请容器内存`30%`）消除`SIGBUS`与磁盘溢写，又可在单卡混部场景显式守住护栏（不省略`sizeLimit`以免被`kubelet`放开至`100% Pod`限额），防止共享内存泄漏反向挤压进程匿名内存触发`ExitCode 137`。
4. **双平面`RDMA`成对装配与`NCCL`防挂死环境注入**：跨节点作业强制成对注入`Multus`高速参数网注解与`rdma/rdma_hca`字符设备请求（缺一即退化走慢速`eth0 TCP`），并默认写入`NCCL_SOCKET_IFNAME=eth0`、`NCCL_IB_HCA`（按资源池硬件画像注入）、`TORCH_NCCL_ASYNC_ERROR_HANDLING=1`（单`Rank`超时主动中断止损而非无限僵死占卡）与`PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`（缓解变长序列显存块碎片）。
5. **不可变镜像摘要冻结**：提单瞬间调用`registry`模块将`:v1`等可变标签解析冻结为`repo@sha256:...`写入工作负载规格与实验记录。

下面给出将统一训练规格（`SPMDTrainSpec`）注入五道基线并确定性渲染为**原生`VolcanoJob`单同构`worker`任务**的**核心`Go`参考实现**：

```go
// apps/backend/internal/service/training/spmd_adapter_ref.go —— SPMD 同步训练安全基线注入与 VolcanoJob 转译参考示例
package training

import (
	"fmt"
	"strconv"
	"strings"

	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type SPMDTrainSpec struct {
	JobID          string
	WorkspaceNS    string
	QueueName      string
	PriorityClass  string // 如 "train-normal" 或潮汐队列 "train-preemptible"
	TopologyMode   string // HyperNode 模式："soft" 或 "hard"
	HighestTier    int32  // HyperNode 允许的最高交换机层级，如 2
	MaxRetry       int32  // 单机失败或抢占驱逐后的最大整组重试次数，如 3
	ImmutableImage string // 已冻结为 repo@sha256:... 不可变摘要
	CreatorUID     int64  // OpenLDAP 映射的非 root 数字 UID
	CreatorGID     int64
	NumNodes       int32
	GPUsPerNode    int32
	CPUsPerNode    string            // 按池内最小有效规格（扣固定预留如 5C/10Gi）按卡等比折算
	MemPerNode     string            // 同步作为 /dev/shm (1/2) 计算基准，且 requests == limits 锁定 Guaranteed QoS
	RDMAPorts      int32
	NetworkAnnot   string // 资源池对应的 Multus RDMA 网卡清单
	IBHCAFilter    string // 资源池对应的 NCCL_IB_HCA 过滤前缀，如 "mlx5"
	WorkPVCName    string
	ReadOnlyPVCs   map[string]string // mountPath -> 只读影子资产 PVC
	EntryScript    string            // 训练入口脚本路径，如 "/workspace/scripts/train_sft.py"
	ScriptArgs     []string          // 训练脚本参数列表
	ExtraEnvs      []map[string]any  // 由实验跟踪模块附加的标准目录变量
}

// BuildCommonVolumesAndEnvs 封装五道通用安全挂载与通信防挂死基线（供 SPMD 与 RLHF 转译器共同复用）
// /dev/shm 按 Pod 实际内存限额的 1/2 显式设定 sizeLimit（tmpfs 按需分配，与进程匿名内存共用 cgroup 账本）
func BuildCommonVolumesAndEnvs(
	jobID, workPVC string, roPVCs map[string]string, memLimit string, extraEnvs []map[string]any,
) (volumes, mounts, envs []any, err error) {
	qty, err := resource.ParseQuantity(memLimit)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("解析容器内存限额 %q 失败: %w", memLimit, err)
	}
	if qty.Value() <= 0 {
		return nil, nil, nil, fmt.Errorf("容器内存限额 %q 必须大于 0", memLimit)
	}
	shmLimit := resource.NewQuantity(qty.Value()/2, resource.BinarySI).String()
	volumes = []any{
		map[string]any{"name": "dshm", "emptyDir": map[string]any{"medium": "Memory", "sizeLimit": shmLimit}},
		map[string]any{"name": "workspace", "persistentVolumeClaim": map[string]any{"claimName": workPVC}},
	}
	mounts = []any{
		map[string]any{"name": "dshm", "mountPath": "/dev/shm"},
		map[string]any{"name": "workspace", "mountPath": "/workspace"},
	}
	idx := 0
	for mntPath, pvc := range roPVCs {
		volName := fmt.Sprintf("ro-asset-%d", idx)
		idx++
		volumes = append(volumes, map[string]any{
			"name": volName, "persistentVolumeClaim": map[string]any{"claimName": pvc, "readOnly": true},
		})
		mounts = append(mounts, map[string]any{"name": volName, "mountPath": mntPath, "readOnly": true})
	}

	envs = []any{
		map[string]any{"name": "PLATFORM_JOB_ID", "value": jobID},
		map[string]any{"name": "NCCL_SOCKET_IFNAME", "value": "eth0"},
		map[string]any{"name": "TORCH_NCCL_ASYNC_ERROR_HANDLING", "value": "1"},
		map[string]any{"name": "PYTORCH_CUDA_ALLOC_CONF", "value": "expandable_segments:True"},
	}
	for _, e := range extraEnvs {
		envs = append(envs, e)
	}
	return volumes, mounts, envs, nil
}

// RenderVolcanoJob 将同步预训练 / 微调业务规格确定性转译为原生 VolcanoJob（单同构 worker Task + env/svc 插件）
func RenderVolcanoJob(spec SPMDTrainSpec) (*unstructured.Unstructured, error) {
	if spec.CreatorUID <= 0 {
		return nil, fmt.Errorf("严禁以 root (UID=0) 身份运行分布式训练容器")
	}
	if spec.NumNodes < 1 || spec.GPUsPerNode < 1 {
		return nil, fmt.Errorf("节点数与单节点卡数均须 >= 1")
	}
	volumes, mounts, envs, err := BuildCommonVolumesAndEnvs(
		spec.JobID, spec.WorkPVCName, spec.ReadOnlyPVCs, spec.MemPerNode, spec.ExtraEnvs,
	)
	if err != nil {
		return nil, err
	}

	// 注入控制面确定性分布式引导变量，配合 env 插件生成的 VC_TASK_INDEX 组成完整 Rank 坐标
	masterAddr := fmt.Sprintf("%s-worker-0.%s", spec.JobID, spec.JobID)
	envs = append(envs,
		map[string]any{"name": "NNODES", "value": strconv.Itoa(int(spec.NumNodes))},
		map[string]any{"name": "NPROC_PER_NODE", "value": strconv.Itoa(int(spec.GPUsPerNode))},
		map[string]any{"name": "MASTER_ADDR", "value": masterAddr},
		map[string]any{"name": "MASTER_PORT", "value": "29500"},
	)

	resMap := map[string]any{
		"cpu":            spec.CPUsPerNode,
		"memory":         spec.MemPerNode,
		"nvidia.com/gpu": strconv.Itoa(int(spec.GPUsPerNode)),
	}
	podAnnots := map[string]any{}
	if spec.NumNodes > 1 && spec.RDMAPorts > 0 {
		resMap["rdma/rdma_hca"] = strconv.Itoa(int(spec.RDMAPorts))
		podAnnots["k8s.v1.cni.cncf.io/networks"] = spec.NetworkAnnot
		if spec.IBHCAFilter != "" {
			envs = append(envs, map[string]any{"name": "NCCL_IB_HCA", "value": spec.IBHCAFilter})
		}
	}

	// 生产 svc 插件必配参数：放开未就绪 DNS 解析与默认 NetworkPolicy 隔离；大规模作业关闭大环境变量注入
	svcArgs := []any{"--publish-not-ready-addresses=true", "--disable-network-policy=true"}
	if spec.NumNodes >= 32 {
		svcArgs = append(svcArgs, "--inject-hosts-env=false")
	}

	// 通过 exec 直接替换为 torchrun 进程，确保驱逐/抢占时的 SIGTERM 信号直达训练主进程
	launchCmd := fmt.Sprintf(
		`exec torchrun --nnodes="${NNODES}" --nproc_per_node="${NPROC_PER_NODE}" --node_rank="${VC_TASK_INDEX}" --master_addr="${MASTER_ADDR}" --master_port="${MASTER_PORT}" %q %s`,
		spec.EntryScript, strings.Join(spec.ScriptArgs, " "),
	)

	jobSpec := map[string]any{
		"minAvailable":  spec.NumNodes,
		"schedulerName": "volcano",
		"queue":         spec.QueueName,
		"maxRetry":      spec.MaxRetry,
		"plugins": map[string]any{
			"env": []any{},
			"svc": svcArgs,
		},
		// 原生整组止损策略：任一副本被抢占驱逐或异常退出，立即整组回退重入队列，杜绝半残占卡
		"policies": []any{
			map[string]any{"event": "PodEvicted", "action": "RestartJob"},
			map[string]any{"event": "PodFailed", "action": "RestartJob"},
			map[string]any{"event": "TaskCompleted", "action": "CompleteJob"},
		},
		"tasks": []any{map[string]any{
			"name":     "worker",
			"replicas": spec.NumNodes,
			"template": map[string]any{
				"metadata": map[string]any{
					"labels": map[string]any{
						"platform.ai/managed-by": "true",
						"platform.ai/job-id":     spec.JobID,
					},
					"annotations": podAnnots,
				},
				"spec": map[string]any{
					"restartPolicy": "Never", // 单进程崩溃立即令 Pod 失败，交由 VolcanoJob 整组策略处理
					"securityContext": map[string]any{
						"runAsNonRoot": true, "runAsUser": spec.CreatorUID, "runAsGroup": spec.CreatorGID,
					},
					"volumes": volumes,
					"containers": []any{map[string]any{
						"name":         "trainer",
						"image":        spec.ImmutableImage,
						"command":      []any{"/bin/bash", "-lc"},
						"args":         []any{launchCmd},
						"env":          envs,
						"resources":    map[string]any{"requests": resMap, "limits": resMap}, // 强制 requests == limits 锁定 Guaranteed QoS
						"volumeMounts": mounts,
					}},
				},
			},
		}},
	}
	if spec.PriorityClass != "" {
		jobSpec["priorityClassName"] = spec.PriorityClass
	}
	if spec.NumNodes > 1 && spec.TopologyMode != "" {
		jobSpec["networkTopology"] = map[string]any{
			"mode":               spec.TopologyMode,
			"highestTierAllowed": spec.HighestTier,
		}
	}

	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "batch.volcano.sh/v1alpha1",
		"kind":       "Job",
		"metadata": map[string]any{
			"name":      spec.JobID,
			"namespace": spec.WorkspaceNS,
			"labels":    map[string]any{"platform.ai/managed-by": "true", "platform.ai/job-id": spec.JobID},
		},
		"spec": jobSpec,
	}}, nil
}
```

## Ubuntu 26.04同步训练落地实操

下面在已就绪`Volcano v1.15+`、`XSKY MeshFS`共享网盘与多轨`RDMA`网络的**`Ubuntu 26.04 LTS`**集群上，直接验证零新增控制器、零新增`CRD`的原生`VolcanoJob`双机`16`卡同步微调落地链路。

在正式下发清单前，生产环境启用`Volcano`内置`svc`插件时须重点规避三项高频陷阱：

:::warning 生产启用Volcano svc插件必知三项避坑参数
1. **必开`--publish-not-ready-addresses=true`**：`Headless Service`默认仅发布已通过`Readiness`检查的`Pod IP`；多机训练容器在`Rendezvous`签到阶段尚未对外就绪，若不开启此参数，从节点查询`{job-name}-worker-0.{job-name}`会出现间歇性`DNS NXDOMAIN`解析超时。
2. **按需配置`--disable-network-policy=true`**：`Volcano svc`插件默认会为每个作业自动创建同名`Ingress NetworkPolicy`，仅放行本作业内部`Pod`互访，在启用[`Calico`](https://github.com/projectcalico/calico)或[`Cilium`](https://github.com/cilium/cilium)的集群中会直接拦截`Prometheus`指标抓取、平台诊断探针或外部服务访问（详细源码排查路径可参阅站内[Volcano Job Plugin详解](https://johng.cn/cloud-native/volcano-job-plugin)）。
3. **大规模多机作业（如`32`节点及以上）建议加`--inject-hosts-env=false`**：`svc`插件默认向容器注入包含全部节点域名的`VC_WORKER_HOSTS`环境变量，节点规模较大时易触碰环境变量长度限制；单同构`torchrun`作业仅依赖`worker-0`主域名，关闭后仍保留`/etc/volcano/worker.host`挂载文件供`MPI`脚本按需读取。
:::

接着核验集群`Volcano`队列与`HyperNode`拓扑就绪状态，并下发经控制面转译注入后的双机`16`卡同步微调`VolcanoJob`清单：

```yaml
# sft-qwen-volcanojob.yaml —— 单同构 worker Task + HyperNode 拓扑 + 整组止损的双机 16 卡同步微调清单
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: qwen-sft-2x8
  namespace: ws-llm
  labels:
    platform.ai/managed-by: "true"
    platform.ai/job-id: "qwen-sft-2x8"
spec:
  minAvailable: 2
  schedulerName: volcano
  queue: llm-pretrain
  maxRetry: 3
  networkTopology:
    mode: soft
    highestTierAllowed: 2 # 优先将多机作业聚拢于最小交换机跳数域内
  plugins:
    env: [] # 自动注入 VC_TASK_INDEX (0..N-1) 作为节点 Rank
    svc:
      - "--publish-not-ready-addresses=true"
      - "--disable-network-policy=true"
  policies:
    - event: PodEvicted
      action: RestartJob
    - event: PodFailed
      action: RestartJob
    - event: TaskCompleted
      action: CompleteJob
  tasks:
    - name: worker
      replicas: 2
      template:
        metadata:
          labels:
            platform.ai/managed-by: "true"
            platform.ai/job-id: "qwen-sft-2x8"
          annotations:
            k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0,ai-net-system/rdma-rail-1"
        spec:
          restartPolicy: Never
          securityContext:
            runAsNonRoot: true
            runAsUser: 10001
            runAsGroup: 10001
          volumes:
            - name: dshm
              emptyDir: { medium: Memory, sizeLimit: 256Gi } # 按 Pod 内存限额 1/2 显式设定
            - name: workspace
              persistentVolumeClaim: { claimName: pvc-ws-llm-work }
            - name: ro-base-model
              persistentVolumeClaim: { claimName: model-qwen25-72b-v1, readOnly: true }
          containers:
            - name: trainer
              image: harbor.ai.internal/base/pytorch@sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
              command: ["/bin/bash", "-lc"]
              args:
                - |
                  exec torchrun \
                    --nnodes="${NNODES}" \
                    --nproc_per_node="${NPROC_PER_NODE}" \
                    --node_rank="${VC_TASK_INDEX}" \
                    --master_addr="${MASTER_ADDR}" \
                    --master_port="${MASTER_PORT}" \
                    /workspace/scripts/train_sft.py \
                    --model_name_or_path=/models/base \
                    --output_dir=/workspace/checkpoints/qwen-sft
              env:
                - { name: NNODES, value: "2" }
                - { name: NPROC_PER_NODE, value: "8" }
                - { name: MASTER_ADDR, value: "qwen-sft-2x8-worker-0.qwen-sft-2x8" }
                - { name: MASTER_PORT, value: "29500" }
                - { name: NCCL_SOCKET_IFNAME, value: "eth0" }
                - { name: NCCL_IB_HCA, value: "mlx5" }
                - { name: TORCH_NCCL_ASYNC_ERROR_HANDLING, value: "1" }
                - { name: PYTORCH_CUDA_ALLOC_CONF, value: "expandable_segments:True" }
              resources:
                requests: { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
                limits:   { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
              volumeMounts:
                - { name: dshm, mountPath: /dev/shm }
                - { name: workspace, mountPath: /workspace }
                - { name: ro-base-model, mountPath: /models/base, readOnly: true }
```

应用配置并核验`VolcanoJob`原子成组出队、`PodGroup`状态以及`Rank 0`（`worker-0`）训练步进日志：

```bash
kubectl apply -f sft-qwen-volcanojob.yaml

# 核验 VolcanoJob 与底层同名 PodGroup 成组调度状态
kubectl get vcjob,podgroup -n ws-llm

# 直接追踪主节点 worker-0 (Global Rank 0~7) 实时步进日志
kubectl logs -n ws-llm qwen-sft-2x8-worker-0 -f
```

## 总结

构建企业级同步预训练与微调模块，核心在于从“架构减法、提交前拦截、转译期兜底”三环打通端到端工程体验：

1. **在有自研控制面与深度`Volcano`底座时坚持执行面减法**：对比`VolcanoJob`与`Kubeflow Trainer v2`的维护边界，采用“原生`VolcanoJob`单同构`worker`任务 + `env / svc`基础插件”统一承接`SPMD`预训练、微调、离线偏好对齐（`DPO / KTO`）、`RM`训练与`MPI / NCCL`压测，零新增`CRD`与外围控制器，将模板事实源统一收口至控制面并原生承接`HyperNode`拓扑与`PodEvicted / PodFailed`整组止损。
2. **将`16Ψ`显存账本与`5D`拓扑红线前置固化为代码门禁**：通过无副作用`estimator`子包在任务入队前精确拦下长序列激活`OOM`、跨机`TP`错配与高流水线气泡配置，消除无效成组排队浪费。
3. **服务端强制覆盖五道安全通信基线**：严格区分宿主机`cgroup`内存与设备显存双账本，统一注入只读影子资产卷、非`root`数字身份、按`Pod`内存限额`1/2`显式扩容`/dev/shm`、成对`RDMA`资源与镜像`@sha256`不可变摘要，并在启用`svc`插件时按生产规范避开默认`NetworkPolicy`与未就绪解析陷阱。

模型完成监督微调（`SFT`）与常规离线偏好对齐、具备基础指令遵循能力后，若需进一步通过在线交互试错激发长思维链推理与复杂任务规划能力，便要进入打破同构`SPMD`假设的多角色异构训练深水区——接下来我们将用两篇专章纵向拆解**强化学习异构后训练**：下一篇先聚焦**混合引擎与跨池分离范式、`KubeRay`成组编排与控制面转译实战**，再进一步深挖权重在线热同步、长尾治理与外置`Verifier`安全判题沙箱。

## 参考资料

- [CNCF Volcano: Cloud-Native Batch, Gang & HyperNode Topology Scheduling](https://github.com/volcano-sh/volcano)
- [Volcano Official Documentation: Volcano Job, Plugins & Lifecycle Policies](https://volcano.sh/en/docs/)
- [PyTorch Elastic Distributed Launch (torchrun)](https://docs.pytorch.org/docs/stable/elastic/run.html)
- [PyTorch Elastic Rendezvous: Peer Discovery, Barrier & c10d Backend](https://docs.pytorch.org/docs/stable/elastic/rendezvous.html)
- [PyTorch CUDA Semantics: Memory Management & expandable_segments](https://docs.pytorch.org/docs/stable/notes/cuda.html#memory-management)
- [DeepSpeed ZeRO & PyTorch FSDP Sharded Training Reference](https://www.deepspeed.ai/tutorials/zero/)
- [Reducing Activation Recomputation in Large Transformer Models (Megatron-LM SP)](https://arxiv.org/abs/2205.05198)
- [FlashAttention: Fast and Memory-Efficient Exact Attention](https://github.com/Dao-AILab/flash-attention)
- [Kubeflow Trainer v2: Cloud-Native Distributed Training Operator & Runtime](https://github.com/kubeflow/trainer)
- [Kubernetes SIGs JobSet: Unified Replicated Batch Workloads API](https://github.com/kubernetes-sigs/jobset)
