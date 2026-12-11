---
title: "49 | 分布式训练组件选型与实践：Kubeflow Trainer与KubeRay后训练"
url: "https://johng.cn/ai/thousand-gpu-cluster/kubeflow-trainer-and-kuberay-distributed-training-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/kubeflow-trainer-and-kuberay-distributed-training-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.5 开发训练平台与模型流水线建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-10"
description: "单一批作业难以兼顾同步预训练模板化复用与强化学习多角色异构编排，跨机容器寻址与双平面通信亦易混淆。对比三大云原生训练组件，拆解多机Rank映射与两阶段握手直连机理，落地Kubeflow Trainer与KubeRay异构后训练实战。"
keywords: ["千卡集群实战", "Kubeflow Trainer", "TrainJob", "ClusterTrainingRuntime", "JobSet", "KubeRay", "RayJob", "RayCluster", "Volcano成组调度", "分布式预训练", "RLHF异构编排", "GRPO后训练", "verl框架", "HyperNode拓扑感知", "Rendezvous主从寻址", "NCCL两阶段通信", "Ubuntu 26.04实战"]
---

# 49 | 分布式训练组件选型与实践：Kubeflow Trainer与KubeRay后训练

## 训练负载演进与组件对比

![大模型分布式训练范式分化与三大云原生组件选型：SPMD与MPMD负载特征及VolcanoJob、Kubeflow Trainer v2与KubeRay双引擎收敛格局](https://johng.cn/assets/images/image-650cb2d1078167ba8e8ebc04cd713be0.webp)

在前面的文章中完成训练队列治理与交互式开发工作台建设之后，算法团队已经能够基于隔离的调试队列完成代码验证、环境镜像固化与小样本试跑。当训练规模从单机调试跃升至数十乃至上千张加速卡的正式作业时，平台底座首先需要解决的核心基础设施问题是：**在[`Kubernetes`](https://kubernetes.io/) + [`Volcano`](https://github.com/volcano-sh/volcano)云原生底座之上，究竟应当选用哪套分布式训练控制器来承载大模型全生命周期的训练负载**？

在大模型技术演进中，集群承载的训练作业已明显分化为两类截然不同的计算范式：

1. **同构对等同步训练（`SPMD`范式）**：涵盖基座预训练、继续预训练（`CPT`）与监督微调（`SFT`）。所有`Worker`副本加载完全相同的镜像与启动入口，按`Rank`对称切分计算图并通过[`NCCL`](https://github.com/NVIDIA/nccl)锁步同步。核心诉求是**平台管理员能统一收敛底层网络、存储与拓扑模板，算法人员只需轻量声明节点数、代码与超参**。
2. **多角色异构协同训练（`MPMD / Actor`范式）**：以`PPO`、`GRPO`等强化学习后训练（`RLHF`）以及多模态在线数据预处理为代表。单个作业内部同时包含高吞吐自回归采样池（`Rollout`，基于[`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang)）、策略梯度更新池（`Actor`）、参考模型（`Reference`）与奖励/价值模型（`Reward / Critic`）——不同角色不仅加速卡规格、并行度各异，还需通过分布式共享对象存储与远程`Actor`高频交互。

围绕上述两类范式，云原生社区目前主要提供**三种主流分布式训练编排组件**。

### 原生VolcanoJob批作业架构

直接采用[`Volcano`](https://github.com/volcano-sh/volcano)自带的`batch.volcano.sh/v1alpha1 Job`（配合内置`svc`自动创建无头寻址服务、`pytorch / mpi`注入`MASTER_ADDR / RANK`环境变量，并声明`PodEvicted / PodFailed`触发`TerminateJob`整组止损策略以杜绝单机故障后其余节点空转占卡）拉起多副本训练`Pod`。

- **架构特点**：调度链路最短，与`Volcano`队列借还、`Gang`成组调度及`HyperNode`交换机拓扑感知零缝隙原生融合；但缺乏面向平台管理员与算法用户职责分离的“运行时蓝图模板”抽象，且内置`ray`插件存在启动命令定制受限与作业生命周期解耦不足等局限。
- **适用场景**：**底层网络压测（如多机[`NCCL Tests`](https://github.com/NVIDIA/nccl-tests)）、自定义`MPI`高性能计算脚本，以及平台早期极简同步训练作业**。

### Kubeflow Trainer v2运行时模板解耦架构

[`Kubeflow Trainer v2`](https://github.com/kubeflow/trainer)（`trainer.kubeflow.org/v1alpha1`）彻底重构了早期按框架割裂的`PyTorchJob / TFJob / MPIJob`老旧体系，以[`Kubernetes SIGs JobSet`](https://github.com/kubernetes-sigs/jobset)为执行底座，创新引入了**管理员维护`ClusterTrainingRuntime`（集群运行时蓝图）+ 算法侧提交极简`TrainJob`（训练实例）**的双层解耦模型：

![Kubeflow Trainer v2全栈能力分层架构：上层统一承接PyTorch、DeepSpeed与HuggingFace生态，中层内聚多节点同步训练、成组调度与数据初始化能力，底层运行于Kubernetes异构加速池之上](https://johng.cn/assets/images/image-1-e0eb575e8941b62ee722a3e9b3b348c6.webp)

- **架构特点**：将繁琐的[`Multus`](https://github.com/k8snetworkplumbingwg/multus-cni) `RDMA`网卡注解、共享内存挂载与[`torchrun`](https://docs.pytorch.org/docs/stable/elastic/run.html)寻址策略封装在集群级`ClusterTrainingRuntime`中，支持与`Volcano PodGroup`及网络拓扑策略原生联动；但本质上仍面向结构规整的`SPMD`同步步进任务，不擅长细粒度动态`Actor`远程编排。
- **适用场景**：**企业级千卡预训练、继续预训练（`CPT`）、全参`SFT`与`LoRA`微调的主力标准引擎**。

### KubeRay分布式计算与异构编排架构

依托`CNCF`生态[`KubeRay Operator`](https://github.com/kuberay-project/kuberay)（`ray.io/v1`）管理`RayCluster`与一次性批处理`RayJob`，在容器集群之上构建由单个`Head`协调节点与多组异构`WorkerGroup`组成的动态分布式`Actor`计算网格：

![Ray集群核心节点架构：Head节点承载全局控制存储GCS、驱动器进程与自动扩缩器，多个Worker节点通过本地Raylet调度器与共享内存Object Store协同执行异构计算任务](https://johng.cn/assets/images/image-1-425b8fcdd271329d0bde700fc6179185.webp)

- **架构特点**：允许在同一个`RayJob`下声明多组资源配比完全不同的`workerGroupSpecs`（如`Rollout`组与`Trainer`组），天然契合[`verl`](https://github.com/verl-project/verl)、[`OpenRLHF`](https://github.com/OpenRLHF/OpenRLHF)等主流强化学习框架与[`Ray Data`](https://docs.ray.io/en/latest/data/index.html)多模态流式清洗；配合`--batch-scheduler=volcano`即可为整套异构集群注入`Gang`成组防死锁保护。
- **适用场景**：**`RLHF / PPO / GRPO`强化学习后训练、超参搜索（[`Ray Tune`](https://docs.ray.io/en/latest/tune/index.html)）及`CPU + GPU`混合流水线数据处理**。

三大组件的选型对比矩阵如下：

| 评估维度 | 原生[`VolcanoJob`](https://github.com/volcano-sh/volcano) | **[`Kubeflow Trainer v2`](https://github.com/kubeflow/trainer)** (`TrainJob`) | **[`KubeRay`](https://github.com/kuberay-project/kuberay)** (`RayJob`) |
| :---: | :--- | :--- | :--- |
| **核心计算模型** | 多角色静态批容器组 | **模板化`SPMD`同步锁步训练** | **动态分布式`Actor`与异构进程图** |
| **职责分离体验** | 无内置运行时模板抽象 | **极佳（`ClusterTrainingRuntime` + `TrainJob`）** | 良好（`RayCluster`规格 + 提交器解耦） |
| **`Volcano`协同度** | 原生内置 | **原生支持`volcano PodGroupPolicy`与拓扑约束** | **支持`--batch-scheduler=volcano`成组调度** |
| **平台主力定位** | **集群验收压测与原生自定义脚本** | **[`PyTorch`](https://github.com/pytorch/pytorch) / [`Megatron`](https://github.com/NVIDIA/Megatron-LM) / [`DeepSpeed`](https://github.com/deepspeedai/DeepSpeed)预训练与微调** | **[`verl`](https://github.com/verl-project/verl) / [`OpenRLHF`](https://github.com/OpenRLHF/OpenRLHF)强化学习后训练与数据流** |

生产级训推一体平台的最佳实践并非“三选一”，而是**在集群底座同时部署[`Kubeflow Trainer v2`](https://github.com/kubeflow/trainer)与[`KubeRay`](https://github.com/kuberay-project/kuberay)并统一对接[`Volcano`](https://github.com/volcano-sh/volcano)调度器**：前者承接`90%`常规同步预训练与微调，后者专攻强化学习后训练与异构计算。

## 多机同步训练进程寻址与两阶段通信原理

![多机同步训练进程三级Rank映射与两阶段双平面通信原理：控制网eth0 Rendezvous签到寻址与数据网RDMA NCCL对等直传分工](https://johng.cn/assets/images/image-1-2d832c7a7fce001cbe76923906f88759.webp)

在正式部署与配置分布式训练控制器之前，必须先看透一个核心底层问题：**隔离在不同计算节点容器沙箱内的训练进程组，究竟如何互相发现、分配全局身份并建立高速通信通道**？下文以最典型的`4`节点 × `8`张`GPU`（共`32`卡）`PyTorch`同步训练任务为例，拆解跨容器进程寻址与两阶段建连机制。

### 节点、Pod与进程Rank三级映射

在多机整卡分布式训练规范中，云原生训练控制器普遍遵循**“一节点一`Worker Pod`、一`Pod`一`torchrun`守护进程、一`GPU`一训练子进程”**的标准映射拓扑。以`4`节点、`32`卡作业为例：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 38, "padding": 14}}}%%
flowchart TB
    Job["<b>多机同步训练作业（TrainJob / VolcanoJob · WORLD_SIZE = 32）</b>"]
    Job --> P0["<b>Node-0 Pod</b><br/>NODE_RANK = 0<br/>torchrun 守护进程"]
    Job --> P1["<b>Node-1 Pod</b><br/>NODE_RANK = 1<br/>torchrun 守护进程"]
    Job --> P2["<b>Node-2 Pod</b><br/>NODE_RANK = 2<br/>torchrun 守护进程"]
    Job --> P3["<b>Node-3 Pod</b><br/>NODE_RANK = 3<br/>torchrun 守护进程"]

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

无论是`Kubeflow Trainer`的内置`Torch`插件还是`Volcano`的`svc + pytorch`插件，本质上都是在自动为各副本注入节点级引导环境变量（如`PET_NNODES / NNODES`、`PET_NPROC_PER_NODE / NPROC_PER_NODE`、`PET_NODE_RANK / NODE_RANK`、`PET_MASTER_ADDR / MASTER_ADDR`与`MASTER_PORT`）；容器启动后由`torchrun`拉起`8`个子进程，按公式`RANK = NODE_RANK × NPROC_PER_NODE + LOCAL_RANK`计算全局唯一`RANK (0..31)`，并通过`torch.cuda.set_device(LOCAL_RANK)`绑定对应的本地加速卡。

### 控制网Rendezvous握手与参数网NCCL直连分工

在分布式通信排障中，一个常见的认知误区是认为“既然`Node-0`被设为`MASTER_ADDR`，所有`32`张卡计算出的百`GB`梯度都要汇集到主节点的`eth0`网口中转”。**事实上，分布式集合通信严格拆分为走不同网络平面的两个独立阶段**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 26, "width": 152, "height": 54, "messageMargin": 36, "boxMargin": 14, "noteMargin": 12, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant DNS as CoreDNS 与<br/>Headless Service
    participant W0 as 主节点 Pod<br/>(eth0 + 高速参数网)
    participant WN as 从节点 Pod<br/>(eth0 + 高速参数网)
    participant Fabric as 机内高速互联与<br/>跨机 RDMA 交换网络

    rect rgb(239, 246, 255)
        Note over DNS,WN: 阶段一：控制面 Rendezvous 签到寻址（走 eth0 带内管理网 · 仅 KB 级元数据）
        W0->>W0: 在 MASTER_PORT (29500) 启动<br/>TCPStore / c10d 协调端点
        WN->>DNS: 查询 Headless Service 域名<br/>解析主节点 eth0 Pod IP
        DNS-->>WN: 返回主节点容器 IP 地址
        WN->>W0: 经 eth0 TCP 签到，交换<br/>NCCL UniqueId 与 RDMA GID
        W0-->>WN: 全体 32 Rank 集结完毕<br/>广播全局通信拓扑握手包
    end

    rect rgb(240, 253, 250)
        Note over W0,Fabric: 阶段二：数据面集合通信传输（绕开 eth0 与 APIServer · 直走高速互联与 RDMA）
        W0->>Fabric: 机内卡间走高速 P2P 互联<br/>跨机经 uverbs 建立 RDMA QP
        WN->>Fabric: 按 Ring / Tree 拓扑对等直传<br/>海量梯度与激活张量 (AllReduce / AllToAll)
    end
```

1. **第一阶段：控制面`Rendezvous`集合签到（走`eth0`带内管理网）**：控制器关联创建的无头服务（`Headless Service`，`clusterIP: None`）为每个`Pod`赋予稳定的集群内`DNS`域名并填入主节点地址。所有节点的`torchrun`通过`eth0`管理网（对应`NCCL_SOCKET_IFNAME=eth0`）连接主节点的`TCPStore / c10d`协调端口完成签到，交换彼此的`NCCL UniqueId`与高速网卡`GID / QP`寻址元数据，总流量仅数`KB`。
2. **第二阶段：数据面`NCCL`对等直连通信（走机内高速互联与跨机`RDMA`参数网）**：一旦全体`Rank`完成通信组初始化，主节点`MASTER_ADDR`的协调使命即告结束。后续每一轮迭代的百`GB`级`AllReduce / AllGather / AllToAll`张量同步，全部由各训练进程按照`Ring`或`Tree`拓扑**直接通过机内高速通道和跨机`RDMA`无损网络（对应`NCCL_IB_HCA`）对等直传**，既不经过`Kubernetes APIServer`，也不会将主节点`eth0`变成带宽瓶颈。

:::info 延伸阅读
若希望结合单机入门视角对照理解镜像分层构建与超算作业概念映射，可一并参阅站内基础文档[基于云原生的训练平台容器、资源与分布式通信原理](https://johng.cn/ai/k8s-training-container-resources-distributed-communication)。
:::

## Kubeflow同步训练实战

![Kubeflow Trainer v2双层资源协同与生产实战：ClusterTrainingRuntime蓝图命名不变量、Volcano成组与HyperNode拓扑感知及TrainJob提交链路](https://johng.cn/assets/images/image-2-d2f7e33b7dded69d15d92b9726e21aa8.webp)

下面以已就绪`Volcano v1.15+`调度器、`XSKY MeshFS`高速共享网盘与多轨`RDMA`网络的**`Ubuntu 26.04 LTS`**智算集群为例，演示`Kubeflow Trainer v2`的生产部署与模板化多机训练落地。

### 双层资源协同机理与关键命名约束

如下图所示，平台管理员预先定义`ClusterTrainingRuntime`集群蓝图，用户或上层平台后端只需下发轻量的`TrainJob`引用该蓝图，控制器便会自动将其展开为底层`JobSet`、无头寻址`Service`与关联`Volcano`的`PodGroup`：

![Kubeflow Trainer v2角色职责分离与资源收敛链路：平台管理员维护TrainingRuntime基础设施模板，算法工程师提交轻量TrainJob，由控制器统一编排为底层JobSet作业簇](https://johng.cn/assets/images/image-2-3fdc774f4ec37947bedeec3327c96327.webp)

:::warning 生产定制ClusterTrainingRuntime必知命名不变量
在编写`PyTorch`类型的`ClusterTrainingRuntime`时，`Kubeflow Trainer`内置的`Torch`插件强依赖以下三项命名契约以生成主节点域名`PET_MASTER_ADDR={trainjob-name}-node-0-0.{trainjob-name}`并注入`PET_NNODES / PET_NPROC_PER_NODE / PET_NODE_RANK`：
1. `spec.template.spec.replicatedJobs`中承载训练的作业项名称**必须固定为`node`**；
2. 该`replicatedJob`的元数据必须携带标签`trainer.kubeflow.org/trainjob-ancestor-step: trainer`；
3. `Pod`模板内的主训练容器名称**必须固定为`node`**，否则`TrainJob.spec.trainer`中的镜像、命令与资源覆盖将无法命中目标容器！
:::

### Ubuntu 26.04部署与多机同步训练实操

首先在`Ubuntu 26.04 LTS`运维终端通过官方`OCI Helm Chart`安装`Kubeflow Trainer`控制器（自动包含`JobSet`依赖）：

```bash
# 1. 部署 Kubeflow Trainer v2 控制器体系至 kubeflow-system 命名空间
helm upgrade --install kubeflow-trainer \
  oci://ghcr.io/kubeflow/charts/kubeflow-trainer \
  --version 2.1.0 \
  --namespace kubeflow-system \
  --create-namespace \
  --wait

# 2. 核验核心控制器与 CRD 就绪状态
kubectl get pods -n kubeflow-system
kubectl get crd trainjobs.trainer.kubeflow.org clustertrainingruntimes.trainer.kubeflow.org
```

接着，由平台管理员下发绑定`Volcano`成组调度、`HyperNode`交换机拓扑约束与大容量`/dev/shm`的标准`ClusterTrainingRuntime`蓝图，并提交一个双机`16`卡同步微调`TrainJob`验证：

```yaml
# torch-volcano-rdma-runtime.yaml —— 平台预置的多机 RDMA 同步训练集群蓝图
apiVersion: trainer.kubeflow.org/v1alpha1
kind: ClusterTrainingRuntime
metadata:
  name: torch-distributed-rdma
spec:
  mlPolicy:
    numNodes: 1
    torch:
      numProcPerNode: auto # 自动对齐单节点申请的加速卡数量拉起 torchrun 子进程
  podGroupPolicy:
    volcano:
      # 联动 Volcano HyperNode 拓扑感知，优先将多机作业聚拢在最小交换机跳数域内
      networkTopology:
        mode: soft
        highestTierAllowed: 2
  template:
    spec:
      replicatedJobs:
        - name: node
          template:
            metadata:
              labels:
                trainer.kubeflow.org/trainjob-ancestor-step: trainer
            spec:
              template:
                metadata:
                  annotations:
                    k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0,ai-net-system/rdma-rail-1"
                spec:
                  schedulerName: volcano
                  volumes:
                    - name: dshm
                      emptyDir:
                        medium: Memory
                        sizeLimit: 64Gi
                  containers:
                    - name: node
                      image: harbor.ai.internal/base/pytorch:2.7-ubuntu26.04
                      env:
                        - name: NCCL_IB_HCA
                          value: "mlx5"
                        - name: NCCL_SOCKET_IFNAME
                          value: "eth0"
                      volumeMounts:
                        - name: dshm
                          mountPath: /dev/shm
```

基于上述集群蓝图，提交`2`节点`16`卡训练任务时，清单高度简洁清晰：

```yaml
# sft-qwen-trainjob.yaml —— 引用集群运行时蓝图提交双机 16 卡同步微调任务
apiVersion: trainer.kubeflow.org/v1alpha1
kind: TrainJob
metadata:
  name: qwen-sft-2x8
  namespace: ws-llm
  annotations:
    scheduling.volcano.sh/queue-name: "llm-pretrain"
spec:
  runtimeRef:
    name: torch-distributed-rdma
  podTemplateOverrides:
    - targetJobs:
        - name: node
      spec:
        securityContext:
          runAsNonRoot: true
          runAsUser: 10001
          runAsGroup: 10001
        volumes:
          - name: shared-work
            persistentVolumeClaim:
              claimName: pvc-ws-llm-work
        containers:
          - name: node
            volumeMounts:
              - name: shared-work
                mountPath: /workspace
  trainer:
    numNodes: 2
    resourcesPerNode:
      requests:
        cpu: "64"
        memory: "512Gi"
        nvidia.com/gpu: "8"
        rdma/rdma_hca: "2"
      limits:
        cpu: "64"
        memory: "512Gi"
        nvidia.com/gpu: "8"
        rdma/rdma_hca: "2"
    command: ["torchrun"]
    args: ["/workspace/scripts/train_sft.py", "--output_dir=/workspace/checkpoints/qwen-sft"]
```

应用配置并核验`PodGroup`成组放行与`PET_*`自动寻址生效：

```bash
kubectl apply -f torch-volcano-rdma-runtime.yaml
kubectl apply -f sft-qwen-trainjob.yaml

# 查看 TrainJob 状态、关联 Volcano PodGroup 与 Rank 0 同步日志
kubectl get trainjob,podgroup -n ws-llm
kubectl logs -n ws-llm -l jobset.sigs.k8s.io/jobset-name=qwen-sft-2x8,batch.kubernetes.io/job-completion-index=0 -f
```

## KubeRay异构后训练编排实战

![KubeRay异构强化学习后训练编排实战：无卡Head控制节点、多WorkerGroup异构采样训练池、Volcano成组防死锁与任务完成后自动回收](https://johng.cn/assets/images/image-3-61836af003fc838eb79074bd4a79ed99.webp)

当算法进入`RLHF / PPO / GRPO`强化学习对齐阶段（如使用字节跳动开源的[`verl`](https://github.com/verl-project/verl)或[`OpenRLHF`](https://github.com/OpenRLHF/OpenRLHF)框架），如果让`Head`协调节点白占一整张加速卡，或者未开启成组调度导致`Actor`组已占卡而`Rollout`组卡在排队，就会造成严重的资源浪费与死锁。

### 多角色异构编排拓扑设计

在`KubeRay + Volcano`生产架构中，我们严格遵循三项工程准则：
1. **`Head Pod`强制声明`num-gpus: "0"`纯`CPU`运行**：仅承载`GCS`全局控制存储、`Dashboard (:8265)`与驱动控制脚本，零算力卡浪费；
2. **按计算特征拆分多组`workerGroupSpecs`**：分别定义承载高并发推理采样的`rollout-group`与承载梯度更新/奖励打分的`trainer-group`，并由`KubeRay Operator`统一注册进同一个`Volcano PodGroup`实现原子成组启动；
3. **开启`shutdownAfterJobFinishes: true`自动回收**：后训练跑完落盘权重后自动销毁临时`RayCluster`，释放全部加速卡配额。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 28, "rankSpacing": 50, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph JobCtrl ["<span style='white-space:nowrap'><b>成组提交与生命周期护栏</b></span>"]
        direction LR
        RJ["<b>RayJob（shutdownAfterJobFinishes=true）</b><br/>绑定 Volcano Queue 与统一 PodGroup 成组护栏"]
    end

    subgraph Cluster ["<span style='white-space:nowrap'><b>临时异构 RayCluster</b>（全员齐备后由 Volcano 一次性原子放行）</span>"]
        direction TB
        Head["<b>Head Pod（0 GPU · 纯 CPU 控制节点）</b><br/>GCS (:6379) · Dashboard (:8265) · verl Driver"]
        subgraph Workers ["<span style='white-space:nowrap'><b>异构算力工作池（Ray RPC 与分布式对象引用驱动）</b></span>"]
            direction LR
            WG1["<b>WorkerGroup 1：rollout-group</b><br/>运行 vLLM / SGLang 高吞吐推理采样池"] <==>|"<span style='white-space:nowrap'>NCCL / 共享存储<br/>高速同步最新策略权重</span>"| WG2["<b>WorkerGroup 2：trainer-group</b><br/>运行 FSDP / Megatron 策略更新与参考/奖励打分"]
        end
        Head ==>|"<span style='white-space:nowrap'>Ray RPC 调度与分布式对象引用</span>"| Workers
    end

    JobCtrl ==>|"<span style='white-space:nowrap'>声明式拉起并托管生命周期</span>"| Cluster

    classDef ctrl fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef head fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef wg1 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef wg2 fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    class RJ ctrl;
    class Head head;
    class WG1 wg1;
    class WG2 wg2;

    style JobCtrl fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Cluster fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#1E293B;
    style Workers fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
```

### Ubuntu 26.04部署KubeRay与RLHF作业实操

在`Ubuntu 26.04 LTS`终端安装开启`Volcano`批调度集成的`KubeRay Operator`：

```bash
# 1. 添加 KubeRay Helm 仓库并开启 Volcano 成组调度插件安装
helm repo add kuberay https://ray-project.github.io/kuberay-helm/
helm repo update

helm upgrade --install kuberay-operator kuberay/kuberay-operator \
  --version 1.5.1 \
  --namespace kuberay-system \
  --create-namespace \
  --set batchScheduler.name=volcano \
  --wait

# 2. 验证 KubeRay Operator 运行状态
kubectl get pods -n kuberay-system
```

随后下发编排`verl GRPO`后训练任务的异构`RayJob`清单（挂载高速共享网盘读取`SFT`产出权重与奖励数据集）：

```yaml
# verl-grpo-rayjob.yaml —— 联动 Volcano 成组调度的多角色异构强化学习后训练作业
apiVersion: ray.io/v1
kind: RayJob
metadata:
  name: qwen-grpo-rlhf
  namespace: ws-llm
  labels:
    volcano.sh/queue-name: "llm-posttrain"
spec:
  submissionMode: K8sJobMode
  shutdownAfterJobFinishes: true
  ttlSecondsAfterFinished: 300
  entrypoint: >-
    python3 -m verl.trainer.main_ppo
    algorithm.adv_estimator=grpo
    data.train_files=/workspace/datasets/math-rl/train.parquet
    actor_rollout_ref.model.path=/workspace/checkpoints/qwen-sft
    trainer.default_local_dir=/workspace/checkpoints/qwen-grpo
    trainer.n_gpus_per_node=8 trainer.nnodes=2
  rayClusterSpec:
    rayVersion: "2.46.0"
    headGroupSpec:
      rayStartParams:
        dashboard-host: "0.0.0.0"
        num-gpus: "0" # 铁律：Head 节点禁止占用 GPU，专职承担 GCS 与 Driver 编排
      template:
        spec:
          schedulerName: volcano
          securityContext:
            runAsNonRoot: true
            runAsUser: 10001
            runAsGroup: 10001
          volumes:
            - name: shared-work
              persistentVolumeClaim:
                claimName: pvc-ws-llm-work
          containers:
            - name: ray-head
              image: harbor.ai.internal/rlhf/verl:0.4-ubuntu26.04
              resources:
                requests: { cpu: "8", memory: "32Gi" }
                limits:   { cpu: "8", memory: "32Gi" }
              volumeMounts:
                - name: shared-work
                  mountPath: /workspace
    workerGroupSpecs:
      - groupName: actor-rollout-group
        replicas: 2
        minReplicas: 2
        maxReplicas: 2
        rayStartParams: {}
        template:
          metadata:
            annotations:
              k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0,ai-net-system/rdma-rail-1"
          spec:
            schedulerName: volcano
            securityContext:
              runAsNonRoot: true
              runAsUser: 10001
              runAsGroup: 10001
            volumes:
              - name: dshm
                emptyDir: { medium: Memory, sizeLimit: 64Gi }
              - name: shared-work
                persistentVolumeClaim: { claimName: pvc-ws-llm-work }
            containers:
              - name: ray-worker
                image: harbor.ai.internal/rlhf/verl:0.4-ubuntu26.04
                resources:
                  requests: { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
                  limits:   { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
                volumeMounts:
                  - name: dshm
                    mountPath: /dev/shm
                  - name: shared-work
                    mountPath: /workspace
```

提交并验证`RayJob`生命周期流转：

```bash
kubectl apply -f verl-grpo-rayjob.yaml

# 检查 RayJob 提交状态（Initializing -> Running -> Complete）及自动回收行为
kubectl get rayjob,raycluster,podgroup -n ws-llm
```

## 总结

选准并落地云原生分布式训练底座组件，核心在于根据计算图通信形态“各司其职、统一调度”：

1. **双引擎并立覆盖全训练谱系**：以[`Kubeflow Trainer v2`](https://github.com/kubeflow/trainer)承接结构对称的[`PyTorch`](https://github.com/pytorch/pytorch) / [`Megatron`](https://github.com/NVIDIA/Megatron-LM) / [`DeepSpeed`](https://github.com/deepspeedai/DeepSpeed)同步预训练与微调，以[`KubeRay`](https://github.com/kuberay-project/kuberay)承接多角色异构的`RLHF / GRPO`后训练与分布式数据处理，彻底告别单一算子削足适履的窘境。
2. **厘清两阶段双平面通信并用`ClusterTrainingRuntime`锁住复杂度**：理解`eth0`带内`Headless Service Rendezvous`签到与`RDMA`参数网`NCCL`对等直传的正交分工，严格遵守`node`命名契约，将`RDMA`多轨网卡、`/dev/shm`共享内存与`HyperNode`拓扑规则沉淀进集群级运行时蓝图，让上层`TrainJob`保持纯粹的业务语义。
3. **坚持异构作业[`Volcano`](https://github.com/volcano-sh/volcano)成组调度与无卡`Head`规范**：开启`KubeRay --batch-scheduler=volcano`将`Head`与全部异构`WorkerGroup`纳入统一`PodGroup`原子放行，强制`Head`节点`num-gpus: "0"`并启用完成后自动销毁，杜绝算力死锁与空置浪费。

## 参考资料

- [Kubeflow Trainer v2: Cloud-Native Distributed Training Operator & Runtime](https://github.com/kubeflow/trainer)
- [Kubeflow Trainer v2 Official Documentation: Architecture, TrainJob & TrainingRuntime](https://www.kubeflow.org/docs/components/trainer/)
- [PyTorch Elastic Distributed Launch (torchrun) & Rendezvous Architecture](https://docs.pytorch.org/docs/stable/elastic/run.html)
- [Kubernetes SIGs JobSet: Unified Replicated Batch Workloads API](https://github.com/kubernetes-sigs/jobset)
- [KubeRay: A Toolkit to Run Ray Applications & RayJob on Kubernetes](https://github.com/kuberay-project/kuberay)
- [CNCF Volcano: Cloud-Native Batch, Gang & HyperNode Topology Scheduling](https://github.com/volcano-sh/volcano)
- [verl (Volcano Engine Reinforcement Learning for LLMs) Repository](https://github.com/verl-project/verl)
- [OpenRLHF: An Easy-to-Use, Scalable and High-Performance RLHF Framework Based on Ray](https://github.com/OpenRLHF/OpenRLHF)
- [NVIDIA NCCL & nccl-tests: Collective Communications Primitives and Benchmarks](https://github.com/NVIDIA/nccl)
