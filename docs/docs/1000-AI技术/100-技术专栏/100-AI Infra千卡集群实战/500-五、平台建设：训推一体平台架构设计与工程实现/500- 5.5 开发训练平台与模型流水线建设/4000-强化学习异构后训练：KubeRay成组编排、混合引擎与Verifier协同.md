---
slug: "/ai/thousand-gpu-cluster/rlhf-post-training-kuberay-hybrid-engine-and-verifier"
title: "51 | 强化学习异构后训练：KubeRay成组编排、混合引擎与Verifier协同"
hide_title: true
keywords:
  - 千卡集群实战
  - 强化学习后训练
  - RLHF与GRPO
  - RLVR可验证奖励
  - KubeRay编排
  - RayJob与RayCluster
  - Volcano成组调度
  - verl框架
  - OpenRLHF
  - Hybrid Engine混合引擎
  - 分离式采样与训练
  - 权重在线热同步
  - Rollout长尾治理
  - 代码沙箱Verifier
  - Ubuntu 26.04实战
description: "强化学习后训练混跑自回归采样、策略更新与判分，同构算子难以承载，缺成组调度与权重热同步更易引发死锁与吞吐崩塌。对比混合引擎与分离池模式，详解KubeRay联动Volcano成组编排、权重在线同步、长尾治理及Verifier协同实现。"
toc_max_heading_level: 3
date: "2026-12-15"
last_update:
  date: "2026-12-15"
---

## 强化学习后训练痛点与编排范式

![强化学习后训练四类异构计算角色分化、三大生产事故与同卡分时混合引擎及跨池解耦分离编排横向对比](<assets/强化学习异构后训练：KubeRay成组编排、混合引擎与Verifier协同/image.webp>)

沿着平台按**分布式计算图范式**划分底座的思路，监督微调（`SFT`，`Supervised Fine-Tuning`，通过高质量示范问答微调基座模型以习得基础指令遵循能力，含`LoRA`微调）、离线偏好优化（`DPO / ORPO / KTO`）与奖励模型（`RM`）训练等离线后训练任务因同属`SPMD`范式，已在上一篇统一由原生`VolcanoJob`承接。当大模型需要在复杂代码工程、数理逻辑推演与智能体长程规划中展现深度思考能力时，则需进入带在线轨迹采样与实时反馈闭环的**在线强化学习后训练阶段**——此类负载打破了同构锁步假设，在平台建设中通常抽象为独立的`MPMD`异构训练底座。在拆解底层编排之前，先厘清该阶段最常出现的四类核心算法与范式：

- **`RLHF`（`Reinforcement Learning from Human Feedback`，基于人类反馈的强化学习）**：先依据人类偏好标注训练独立的奖励模型充当裁判，再由裁判对大模型生成的回答实时打分并驱动参数优化，是通用对话与安全偏好对齐的经典范式；
- **`PPO`（`Proximal Policy Optimization`，近端策略优化）**：`RLHF`中最具代表性的策略梯度强化学习算法，核心机理是通过裁剪新旧策略输出概率的比值来限制单步更新幅度，避免模型参数剧烈震荡导致训练崩塌；落地大模型后训练时通常需同时维护策略（`Actor`）、参考（`Reference`）、奖励（`Reward`）与价值（`Critic`）四个模型角色；
- **[`GRPO`](https://arxiv.org/abs/2402.03300)（`Group Relative Policy Optimization`，组相对策略优化）**：由`DeepSeekMath`提出，直接省略了显存开销与主模型相当的独立`Critic`价值网络，改为对同一道题并发采样生成一组（`G`条）候选回答，以组内得分的相对高低计算优势值（`Advantage`）来指导策略更新，大幅降低显存占用并十分契合复杂推理训练；
- **`RLVR`（`Reinforcement Learning with Verifiable Rewards`，可验证奖励强化学习）**：面向数学推导、代码编写等具备客观对错标准的任务，不再依赖主观神经网络裁判估分，而是通过数学符号规则校验或代码单元测试沙箱等确定性验证器（`Verifier`）自动判分并回传精确奖励，实践中常与`GRPO`等算法协同激发长思维链自我验算能力。

### 多角色异构负载分化与三大生产痛点

与所有节点锁步执行同一份前反向计算图的`SPMD`（`Single Program, Multiple Data`，单程序多数据）同步训练截然不同，强化学习后训练天然属于**多角色异构协同（`MPMD`，`Multiple Program, Multiple Data`，多程序多数据，即不同进程组并发执行职责各异的计算程序，常借助分布式有状态`Actor`对象模型编排）**——单次迭代步内部同时交织着计算访存特征迥异的四类工作负载：

1. **在线轨迹生成（`Rollout`）**：强化学习中指当前待优化的策略模型针对每道输入题目（`Prompt`），自回归并发采样生成`G`条（如`8 ~ 64`条）完整候选思维链回答（即“轨迹”）的在线推演过程，属于典型的**显存带宽受限推理负载**，强依赖[`vLLM`](https://github.com/vllm-project/vllm)或[`SGLang`](https://github.com/sgl-project/sglang)等连续批处理（`Continuous Batching`，动态插入新请求并即时释放已完工槽位的推理调度机制）推理引擎（往往占整场强化学习后训练`60% ~ 80%`的墙钟耗时）；
2. **奖励与环境判分（`Reward / Verifier`）**：调用神经网络奖励模型（`RM`，`Reward Model`，基于人类偏好数据训练而成的打分模型），或调用确定性验证器/判题器（`Verifier`，含数学符号等价校验器与隔离执行单元测试的无网代码沙箱`Code Sandbox`）对采样轨迹逐条打分，属于**高突发`CPU`沙箱或轻量异构推理负载**；
3. **参考策略对数概率前向与价值估计（`Reference / Critic`）**：`Reference`（参考策略模型，即训练起步前冻结权重的初始`SFT`副本）仅做一次前向计算`KL`散度（`Kullback-Leibler Divergence`，衡量新旧策略输出分布差异的指标，作为惩罚项防止模型过度迎合奖励漏洞而丧失原有语言能力），属于**无反向优化器状态的纯前向矩阵密集负载**；若采用`PPO`，还需同步运行并更新`Critic`（价值网络，用于预测各生成步骤的预期累计回报以降低策略更新方差，`GRPO`已省略该角色）；
4. **策略梯度反向更新（`Actor Trainer`）**：对正在优化的策略大模型本身（强化学习中的`Actor`角色）基于[`FSDP`](https://docs.pytorch.org/docs/stable/fsdp.html)（`Fully Sharded Data Parallel`，全分片数据并行，将参数、梯度与优化器状态均匀分片至多卡的`PyTorch`原生分布式方案）或[`Megatron-LM`](https://github.com/NVIDIA/Megatron-LM)（`NVIDIA`开源的大规模多维并行训练框架）执行混合精度反向传播与优化器步进，属于重度**算力与`RDMA`（`Remote Direct Memory Access`，远程直接内存访问）集合通信密集负载**。

若强行沿用同构`SPMD`算子硬塞上述四类角色，或缺乏针对性的控制面治理，立刻会暴露三类严重事故：
- **跨角色非原子调度引发算力死锁**：`Actor`训练组率先抢到`32`张卡启动干等，而`Rollout`采样组因集群资源紧张卡在`Pending`（等待资源调度的挂起状态）队列，双方互相锁死白烧数小时卡时；
- **每步落盘中转权重拖垮迭代吞吐**：每轮`Actor`更新完百`GB`策略权重后，若通过磁盘读写同步给`Rollout`推理引擎，单步`I/O`停顿就高达数分钟；
- **长思维链（`Long-CoT`，`Long Chain-of-Thought`，指推理模型在给出结论前展开数千至数万`Token`的多步推演与自我验算）尾部慢样本拖空整群算力**：同一批次内`90%`的题目`2000 Token`已答完，个别难题一路推演至`32K Token`，导致整批加速卡在采样尾段陷入大面积空转等待（即`Rollout Straggler`，采样拖尾掉队现象）。

### 同卡混合引擎与跨池分离编排选型对比

围绕如何在分布式集群上排布`Rollout`采样引擎与`Actor`训练引擎，以[`verl`](https://github.com/verl-project/verl)（`Volcano Engine Reinforcement Learning`，火山引擎开源的`HybridFlow`架构强化学习后训练框架，擅长同卡分时混合引擎编排）与[`OpenRLHF`](https://github.com/OpenRLHF/OpenRLHF)（基于`Ray`与`vLLM`的高性能开源强化学习后训练框架，擅长多角色分布式与跨池分离编排）为代表的现代强化学习后训练框架演化出**两种主流资源编排模式**，控制面提单模板需同时支持按模型规模与同步策略灵活选配：

| 评估维度 | **同卡分时混合引擎模式**<br/>（`Colocated / Hybrid Engine`，如`verl 3D-HybridEngine`） | **跨池解耦分离编排模式**<br/>（`Disaggregated Rollout & Trainer`，如`OpenRLHF / 异步RL`） |
| :---: | :--- | :--- |
| **物理资源拓扑** | 同一组八卡整机分时复用：采样期运行`vLLM / SGLang`，训练期卸载`KV Cache`原地唤醒`FSDP / Megatron` | 物理拆分为独立的`rollout-group`与`trainer-group`两套工作节点组（`WorkerGroup`，可绑定不同规格或并行度） |
| **权重热同步路径** | **机内显存零跨网重排（`Resharding`）**，配合睡眠/唤醒（`sleep / wakeup`）毫秒级切换训练与推理视图 | 经跨节点`NCCL Broadcast`高速参数网点对点广播最新策略参数至`Rollout`池 |
| **抗长尾与流水重叠** | 严格锁步交替（`On-Policy`纯粹），超长思维链尾段易出现部分卡空等 | **支持一步异步/流式流水线重叠（`One-Step Off-Policy / Async Rollout`）**，采样池可持续喂满训练池 |
| **典型适用场景** | **中大规模常规`On-Policy GRPO / PPO`对齐**（零角色间互等空闲，单卡有效利用率高） | **超长思维链（`32K ~ 64K`）多轮工具交互`Agent RL`或需异构卡型配比的大规模强化学习后训练** |

:::info 编排对比中的关键术语速览
- **`KV Cache`（`Key-Value Cache`，键值缓存）**：自回归推理逐词生成时缓存在显存中的历史`Token`注意力中间结果，避免每吐一个新词都重算前文，但在训练阶段需及时释放以免挤占反向传播显存；
- **权重重排（`Resharding`）**：推理引擎（常用张量并行`TP`，`Tensor Parallelism`）与训练引擎（如`FSDP`全分片）在多张`GPU`上的权重切分方式不同，两者切换时按目标并行拓扑重新组织显存分片的过程；
- **`NCCL Broadcast`**：基于`NCCL`（`NVIDIA Collective Communications Library`，英伟达集合通信库）执行的一对多显存广播通信原语，用于把训练池更新后的最新参数直接高速同步至采样池显存；
- **`On-Policy`（同策略）与`One-Step Off-Policy / Async Rollout`（一步异步离策略采样）**：`On-Policy`要求采样与训练严格使用同一版本最新权重，无策略滞后偏差但须锁步互等；`One-Step Off-Policy`则允许采样池用略滞后一轮的权重持续异步产出轨迹（`Async Rollout`），与训练池梯度更新形成流水线重叠，以可控的轻微策略滞后换取更高的抗长尾吞吐；
- **`Agent RL`（`Agentic Reinforcement Learning`，智能体强化学习）**：模型在多轮交互中自主调用代码沙箱、检索接口等外部工具完成长程任务，并依据最终执行结果获取奖励的强化学习范式。
:::

由于两种模式分别适配不同序列长度与同步策略，**本专栏控制面转译逻辑（下文`Go`参考代码）同时支持同卡分时混合引擎（`hybrid_colocated`）与跨池解耦分离（`disaggregated`）双模式按需选配**；而文末`Ubuntu 26.04`集群部署实战则以常规`On-Policy GRPO`对齐中资源复用效率较高的**`verl`同卡分时混合引擎模式**为例展开落地，需异步解耦流水线时可按同一转译契约切换至分离编排。

## KubeRay与Volcano异构成组调度

![KubeRay异构强化学习后训练编排实战：无卡Head控制节点、多WorkerGroup异构采样训练池、Volcano成组防死锁与任务完成后自动回收](<assets/分布式训练组件选型与实践：Kubeflow Trainer与KubeRay后训练/image-3.webp>)

无论是同卡混合引擎还是分离式多池协同，底层都需要一套能动态编排远程有状态`Actor`进程组并管理分布式对象引用的执行框架。[`Ray`](https://github.com/ray-project/ray)是面向`Python`与`AI`负载的开源分布式计算引擎，原生擅长有状态远程对象调度与分布式共享内存管理；而`CNCF`（`Cloud Native Computing Foundation`，云原生计算基金会）生态的**[`KubeRay Operator`](https://github.com/kuberay-project/kuberay)（`ray.io/v1`）**作为其在`Kubernetes`上的声明式编排控制器，通过在容器集群上构建由单个`Head`协调节点与多组异构`WorkerGroup`（可按角色独立定义资源规格与副本数的工作节点组）组成的`Ray`计算网格，成为承载强化学习后训练的常用底座：

![Ray集群核心节点架构：Head节点承载全局控制存储GCS、驱动器进程与自动扩缩器，多个Worker节点通过本地Raylet调度器与共享内存Object Store协同执行异构计算任务](<../../../../600-训练微调/200-开发训练组件/300-Ray分布式计算引擎/assets/1000-Ray分布式计算引擎介绍/image-1.webp>)

在大仓`training`模块转译`RayJob`时，除直接复用上一篇`BuildCommonVolumesAndEnvs`构建的**五道公共安全通信基线**（只读影子资产`PVC`、非`root POSIX UID/GID`、大容量`/dev/shm`、多轨`RDMA`注解与镜像`@sha256`冻结，此处不再赘述）外，额外强制施加三项**强化学习异构后训练专属编排护栏**：

1. **`Head Pod`强制声明`num-gpus: "0"`纯`CPU`运行**：`Ray Head`仅运行全局控制存储（`GCS`，`Global Control Store`，`Ray`集群的元数据中枢，负责维护节点状态、`Actor`注册表与对象位置索引）、`Dashboard (:8265)`可视化面板与主控编排驱动脚本（`Driver`，执行强化学习主循环并向各工作组派发采样与训练指令的入口进程），控制面转译器硬性剥离其`nvidia.com/gpu`请求并注入`rayStartParams.num-gpus="0"`，彻底杜绝白占一张旗舰显卡空跑协调循环。
2. **跨全部`Head + WorkerGroups`绑定单一[`Volcano`](https://github.com/volcano-sh/volcano)的`PodGroup`原子成组放行**：`PodGroup`是`Volcano`批调度器实现成组调度（`Gang Scheduling`，“要么全员齐备一起启动、要么全体排队等待”的原子调度策略）的核心抽象对象。开启`KubeRay Operator`的`--batch-scheduler=volcano`集成后，`Head`节点、`rollout-group`与`trainer-group`会被统一纳入同一个`PodGroup`（`minMember = 1 + sum(replicas)`）——唯有当所有角色的资源同时凑齐时才一次性原子点火，从调度根源消灭单边占卡死锁。
3. **一次性临时集群与完结自动回收**：强化学习后训练统一采用面向单次批处理作业的`RayJob`（开启`shutdownAfterJobFinishes: true`与`ttlSecondsAfterFinished`，其中`TTL`即`Time To Live`表示完结后对象保留时限），由控制器自动拉起临时集群并在任务写完最终检查点后自动销毁计算容器、释放全部队列配额，而非人工维护长期常驻的共享`RayCluster`。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 24, "rankSpacing": 48, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph JobCtrl ["<span style='white-space:nowrap'><b>① 控制面规格转译与成组调度护栏</b></span>"]
        direction LR
        RJ["<b>RayJob（shutdownAfterJobFinishes=true）</b><br/>绑定 Volcano 整机队列与单一 PodGroup 原子成组门禁"]
    end

    subgraph Cluster ["<span style='white-space:nowrap'><b>② 临时异构 RayCluster</b>（全角色齐备后一次性放行）</span>"]
        direction TB
        Head["<b>Head Pod（强制 0-GPU · 纯 CPU 控制节点）</b><br/>GCS (:6379) · Dashboard (:8265) · verl / OpenRLHF Driver"]
        subgraph Workers ["<span style='white-space:nowrap'><b>异构算力工作池（支持同组 Hybrid 复用或双组分离编排）</b></span>"]
            direction LR
            WG1["<b>Rollout 采样角色组</b><br/>vLLM / SGLang 连续批处理自回归生成"] <==>|"<span style='white-space:nowrap'>NCCL 显存级权重热广播<br/>零磁盘中转开销</span>"| WG2["<b>Actor / Ref / Critic 训练角色组</b><br/>FSDP / Megatron 梯度更新与 KL 约束"]
        end
        Head ==>|"<span style='white-space:nowrap'>Ray Actor RPC 编排与轨迹分发</span>"| Workers
    end

    subgraph ExtVer ["<span style='white-space:nowrap'><b>③ 外部无卡判题与沙箱资源池（RLVR 异步限流调用）</b></span>"]
        direction LR
        Sandbox["<b>隔离代码单测沙箱 / 数学符号 Verifier 服务池</b><br/>独立部署于无网高密 CPU 沙箱池 · 严禁在 GPU 训练容器内直跑不可信生成代码"]
    end

    JobCtrl ==>|"<span style='white-space:nowrap'>Server-Side Apply 下发托管</span>"| Cluster
    Workers -.->|"<span style='white-space:nowrap'>异步批量提交生成代码/答案获取确定性 Reward</span>"| ExtVer

    classDef ctrl fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef head fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef wg1 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef wg2 fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef sb fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class RJ ctrl;
    class Head head;
    class WG1 wg1;
    class WG2 wg2;
    class Sandbox sb;

    style JobCtrl fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Cluster fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#1E293B;
    style Workers fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style ExtVer fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

## 权重在线热同步、长尾与判题器协同

![强化学习后训练三项深水区工程治理：vLLM显存睡眠唤醒与跨池RDMA权重热广播、Long-CoT长思维链拖尾缓解及无网CPU外置安全沙箱判题隔离](<assets/强化学习异构后训练：KubeRay成组编排、混合引擎与Verifier协同/image-1.webp>)

要让百卡`GRPO / RLVR`后训练跑出高吞吐且不污染集群安全边界，平台预置模板与运行时必须协同解决三项深水区工程细节：

1. **显存睡眠唤醒（`Sleep / Wakeup`）与`NCCL`权重在线热广播**：
   - 在**同卡混合引擎模式**下，若`vLLM`采样结束后不释放`PagedAttention`（`vLLM`借鉴操作系统虚拟内存分页思想，将`KV Cache`切分为固定大小的非连续显存块按需分配以消除碎片的显存管理机制）占用的`KV Cache`和权重副本，`FSDP / Megatron`反向传播必然瞬间触发显存溢出（`OOM`，`Out of Memory`）。预置模板默认开启`vLLM Sleep Mode`（显存睡眠模式，基于`CUDA Virtual Memory Management`即`CUDA VMM`虚拟显存管理接口卸载底层物理显存页，唤醒时毫秒级重新映射，无需销毁重建耗时的`CUDA Context`即`GPU`驱动执行上下文与进程组）；
   - 在**分离池模式**下，`Actor Rank-0`（策略训练分布式通信组中编号为`0`的主进程，或对应分片组）与`Rollout Worker`通过临时组建的跨池`Stateless NCCL ProcessGroup`（无状态`NCCL`通信组，专用于跨独立`Ray`进程组之间执行显存参数直传而不干扰训练框架原有通信拓扑的轻量临时通道）经`RDMA`高速网直接执行显存到显存的参数`Broadcast`，将百`GB`模型每步权重同步耗时压缩至数秒以内，彻底告别写读`XSKY MeshFS`网盘的`I/O`风暴。
2. **长思维链（`Long-CoT`）采样拖尾缓解**：在推理模型训练中，不同提示词生成的思维链长度可相差数十倍。模板层默认启用三项治理手段：① 在`vLLM / SGLang`采样端开启连续批处理与`Chunked Prefill`（分块预填充，将较长输入的预填充阶段切分为固定长度的小块并与正在逐词生成的解码请求交错合批，避免长输入独占算力阻塞其他样本），支持单样本生成完立即动态填入同批待采样`Prompt`；② 对明显陷入死循环复读的异常超长样本设置最大截断长度与重复率提前终止惩罚；③ 超长上下文场景优先选用一步异步采样（`Async Rollout`），用上一轮或当前步连续产出的样本池平滑削峰填谷。
3. **代码与工具`Verifier`沙箱强制外置隔离（安全硬红线）**：在训练代码推理模型（`RLVR`）时，每步都会执行成千上万段由模型探索随机生成的`Python / C++ / Bash`待测代码（经常包含死循环、无限派生子进程耗尽系统资源的`fork`炸弹、`rm -rf /workspace`甚至内网探测指令）！**平台严禁在挂载了`XSKY MeshFS`团队共享网盘和`RDMA`设备的高权限训练容器内部直接`exec()`执行模型生成的代码**，而是强制通过内部`gRPC / HTTP`限流客户端将待测代码异步投递至运行在独立无网`CPU`池的**受控安全沙箱判题服务**（关于万级并发微虚机快照沙箱底座的工程实现，详见后续智能体安全沙箱专章），既保护昂贵训练节点安全，也避免密集编译单测抢占训练容器`CPU`导致`NCCL`心跳超时。

## 强化学习规格校验与RayJob转译代码

下面给出大仓`apps/backend/internal/service/training/rlhf_adapter_ref.go`中，支持**同卡混合引擎**与**分离式多角色组**两种模式前置校验、强制锁死`Head 0-GPU`、复用公共安全挂载基线并渲染`KubeRay RayJob`对象的**核心`Go 1.24+`参考实现**：

```go
// apps/backend/internal/service/training/rlhf_adapter_ref.go —— 强化学习异构后训练规格校验与 RayJob 转译参考示例
package training

import (
	"fmt"
	"strconv"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type RLHFPlacementMode string

const (
	PlacementHybridColocated RLHFPlacementMode = "hybrid_colocated" // 同卡分时复用 (如 verl 3D-HybridEngine)
	PlacementDisaggregated   RLHFPlacementMode = "disaggregated"    // 独立 Rollout 采样池 + Actor 训练池
)

type RoleGroupSpec struct {
	GroupName   string // 如 "hybrid-actor-rollout" 或 "rollout-group" / "actor-trainer-group"
	NumNodes    int32
	GPUsPerNode int32
	CPUsPerNode string
	MemPerNode  string
	RDMAPorts   int32
}

type RLHFJobSpec struct {
	JobID            string
	WorkspaceNS      string
	QueueName        string
	Mode             RLHFPlacementMode
	ImmutableImage   string
	RayVersion       string
	EntrypointCmd    string
	VerifierEndpoint string // 外部隔离无网代码/数学判题沙箱服务地址
	CreatorUID       int64
	CreatorGID       int64
	NetworkAnnot     string
	WorkPVCName      string
	ReadOnlyPVCs     map[string]string
	WorkerGroups     []RoleGroupSpec
	ExtraEnvs        []map[string]any
}

// RenderKubeRayRLHFJob 校验异构角色拓扑、强制锁定无卡 Head 并生成联动 Volcano 成组调度的 RayJob
func RenderKubeRayRLHFJob(spec RLHFJobSpec) (*unstructured.Unstructured, error) {
	if spec.CreatorUID <= 0 {
		return nil, fmt.Errorf("严禁以 root (UID=0) 身份运行 RLHF 后训练容器")
	}
	if spec.Mode == PlacementHybridColocated && len(spec.WorkerGroups) != 1 {
		return nil, fmt.Errorf("同卡混合引擎模式 (hybrid_colocated) 仅需声明 1 组对称整机 WorkerGroup")
	}
	if spec.Mode == PlacementDisaggregated && len(spec.WorkerGroups) < 2 {
		return nil, fmt.Errorf("分离式强化学习模式 (disaggregated) 至少需独立声明 rollout 与 trainer 两组 WorkerGroup")
	}

	secCtx := map[string]any{
		"runAsNonRoot": true, "runAsUser": spec.CreatorUID, "runAsGroup": spec.CreatorGID,
	}
	extra := append([]map[string]any{}, spec.ExtraEnvs...)
	if spec.VerifierEndpoint != "" {
		extra = append(extra, map[string]any{"name": "PLATFORM_VERIFIER_ENDPOINT", "value": spec.VerifierEndpoint})
	}

	// 1. 构造强制 0-GPU 的纯 CPU Head 协调节点（仅挂载工作区与只读资产，不申请 GPU 与 RDMA）
	headVols, headMnts, headEnvs := BuildCommonVolumesAndEnvs(
		spec.JobID, spec.WorkPVCName, spec.ReadOnlyPVCs, 2, extra,
	)
	headSpec := map[string]any{
		"rayStartParams": map[string]any{
			"dashboard-host": "0.0.0.0",
			"num-gpus":       "0", // 铁律：禁止 Head 协调进程占用任何加速卡
		},
		"template": map[string]any{
			"spec": map[string]any{
				"schedulerName":   "volcano",
				"securityContext": secCtx,
				"volumes":         headVols,
				"containers": []any{map[string]any{
					"name":         "ray-head",
					"image":        spec.ImmutableImage,
					"env":          headEnvs,
					"volumeMounts": headMnts,
					"resources": map[string]any{
						"requests": map[string]any{"cpu": "8", "memory": "32Gi"},
						"limits":   map[string]any{"cpu": "8", "memory": "32Gi"},
					},
				}},
			},
		},
	}

	// 2. 按角色组构造异构 WorkerGroups，自动配齐大容量 /dev/shm 与跨机多轨 RDMA
	workerSpecs := make([]any, 0, len(spec.WorkerGroups))
	var totalNodes int32
	for _, wg := range spec.WorkerGroups {
		if wg.NumNodes < 1 || wg.GPUsPerNode < 1 {
			return nil, fmt.Errorf("角色组 %q 节点数与每节点 GPU 数均须 >= 1", wg.GroupName)
		}
		totalNodes += wg.NumNodes
		vols, mnts, envs := BuildCommonVolumesAndEnvs(
			spec.JobID, spec.WorkPVCName, spec.ReadOnlyPVCs, wg.GPUsPerNode, extra,
		)
		res := map[string]any{
			"cpu":            wg.CPUsPerNode,
			"memory":         wg.MemPerNode,
			"nvidia.com/gpu": strconv.Itoa(int(wg.GPUsPerNode)),
		}
		annots := map[string]any{}
		if (totalNodes > 1 || spec.Mode == PlacementDisaggregated) && wg.RDMAPorts > 0 {
			res["rdma/rdma_hca"] = strconv.Itoa(int(wg.RDMAPorts))
			annots["k8s.v1.cni.cncf.io/networks"] = spec.NetworkAnnot
		}

		workerSpecs = append(workerSpecs, map[string]any{
			"groupName":      wg.GroupName,
			"replicas":       wg.NumNodes,
			"minReplicas":    wg.NumNodes,
			"maxReplicas":    wg.NumNodes,
			"rayStartParams": map[string]any{},
			"template": map[string]any{
				"metadata": map[string]any{"annotations": annots},
				"spec": map[string]any{
					"schedulerName":   "volcano",
					"securityContext": secCtx,
					"volumes":         vols,
					"containers": []any{map[string]any{
						"name":         "ray-worker",
						"image":        spec.ImmutableImage,
						"env":          envs,
						"volumeMounts": mnts,
						"resources":    map[string]any{"requests": res, "limits": res},
					}},
				},
			},
		})
	}

	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "ray.io/v1",
		"kind":       "RayJob",
		"metadata": map[string]any{
			"name":      spec.JobID,
			"namespace": spec.WorkspaceNS,
			"labels": map[string]any{
				"platform.ai/managed-by": "true",
				"platform.ai/job-id":     spec.JobID,
				"volcano.sh/queue-name":  spec.QueueName, // 驱动 KubeRay Volcano 插件绑定目标队列与同一 PodGroup
			},
		},
		"spec": map[string]any{
			"submissionMode":           "K8sJobMode",
			"shutdownAfterJobFinishes": true,
			"ttlSecondsAfterFinished":  300,
			"entrypoint":               spec.EntrypointCmd,
			"rayClusterSpec": map[string]any{
				"rayVersion":       spec.RayVersion,
				"headGroupSpec":    headSpec,
				"workerGroupSpecs": workerSpecs,
			},
		},
	}}, nil
}
```

## Ubuntu 26.04异构GRPO训练实操

在`Ubuntu 26.04 LTS`运维节点通过`Helm`安装开启`Volcano`批调度集成的`KubeRay Operator`：

```bash
# 1. 安装开启 Volcano Gang 成组调度插件的 KubeRay Operator
helm repo add kuberay https://ray-project.github.io/kuberay-helm/
helm repo update

helm upgrade --install kuberay-operator kuberay/kuberay-operator \
  --version 1.5.1 \
  --namespace kuberay-system \
  --create-namespace \
  --set batchScheduler.name=volcano \
  --wait

kubectl get pods -n kuberay-system
```

随后下发基于`verl`执行双机`16`卡`GRPO`代码与数学对齐后训练的生产级`RayJob`清单（对接隔离判题器端点与`XSKY MeshFS`共享网盘上的`SFT`产出权重）：

```yaml
# verl-grpo-rayjob.yaml —— 联动 Volcano 成组调度与外部沙箱判题器的 GRPO 后训练作业清单
apiVersion: ray.io/v1
kind: RayJob
metadata:
  name: qwen-grpo-rlvr
  namespace: ws-llm
  labels:
    platform.ai/job-id: "job-grpo-20261215"
    volcano.sh/queue-name: "llm-posttrain"
spec:
  submissionMode: K8sJobMode
  shutdownAfterJobFinishes: true
  ttlSecondsAfterFinished: 300
  entrypoint: >-
    python3 -m verl.trainer.main_ppo
    algorithm.adv_estimator=grpo
    data.train_files=/workspace/datasets/math-code-rl/train.parquet
    actor_rollout_ref.model.path=/workspace/checkpoints/qwen-sft
    actor_rollout_ref.rollout.name=vllm
    actor_rollout_ref.rollout.free_cache_engine=True
    trainer.default_local_dir=/workspace/checkpoints/qwen-grpo
    trainer.n_gpus_per_node=8 trainer.nnodes=2
  rayClusterSpec:
    rayVersion: "2.46.0"
    headGroupSpec:
      rayStartParams:
        dashboard-host: "0.0.0.0"
        num-gpus: "0"
      template:
        spec:
          schedulerName: volcano
          securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001 }
          volumes:
            - name: shared-work
              persistentVolumeClaim: { claimName: pvc-ws-llm-work }
          containers:
            - name: ray-head
              image: harbor.ai.internal/rlhf/verl:0.4-ubuntu26.04
              env:
                - { name: PLATFORM_VERIFIER_ENDPOINT, value: "http://verifier-sandbox.ai-eval.svc:8080" }
              resources:
                requests: { cpu: "8", memory: "32Gi" }
                limits:   { cpu: "8", memory: "32Gi" }
              volumeMounts:
                - { name: shared-work, mountPath: /workspace }
    workerGroupSpecs:
      - groupName: hybrid-actor-rollout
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
            securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001 }
            volumes:
              - name: dshm
                emptyDir: { medium: Memory, sizeLimit: 64Gi }
              - name: shared-work
                persistentVolumeClaim: { claimName: pvc-ws-llm-work }
            containers:
              - name: ray-worker
                image: harbor.ai.internal/rlhf/verl:0.4-ubuntu26.04
                env:
                  - { name: PLATFORM_VERIFIER_ENDPOINT, value: "http://verifier-sandbox.ai-eval.svc:8080" }
                  - { name: TORCH_NCCL_ASYNC_ERROR_HANDLING, value: "1" }
                resources:
                  requests: { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
                  limits:   { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
                volumeMounts:
                  - { name: dshm, mountPath: /dev/shm }
                  - { name: shared-work, mountPath: /workspace }
```

提交清单并核验`Head + 2 Worker`共`3`个`Pod`经同一`Volcano PodGroup`原子放行及完结自动清理行为：

```bash
kubectl apply -f verl-grpo-rayjob.yaml
kubectl get rayjob,raycluster,podgroup -n ws-llm
```

## 总结

强化学习异构后训练模块填补了同构`SPMD`训练难以高效覆盖多角色推理对齐的空白，其工程设计紧扣三条核心准则：

1. **按序列特征灵活适配“同卡混合引擎”与“跨池解耦分离”双范式**：常规长度`On-Policy GRPO / PPO`利用`verl`混合引擎加`Sleep Mode`显存睡眠唤醒压榨单卡利用率；超长思维链与多轮工具交互则切换分离式`Rollout + Trainer`池并通过跨池`NCCL Broadcast`实现零落盘权重热同步。
2. **以`KubeRay + Volcano`统一成组门禁与无卡`Head`规范消灭死锁空烧**：开启`batchScheduler.name=volcano`将`Head`与全部异构`WorkerGroup`锁入同一`PodGroup`原子启动，强制`Head`节点`0-GPU`运行并启用任务结束后自动销毁临时集群。
3. **坚持不可信生成代码判题沙箱外置隔离**：将`RLVR`代码单测与复杂环境验证剥离至独立无网`CPU`安全沙箱池异步调用，严防模型探索期生成的危险代码污染共享网盘或干扰训练容器通信心跳。

无论跑的是百卡`SPMD`同步训练还是强化学习异构后训练，作业一旦提交入群，算法工程师立刻面临最迫切的日常挑战——“任务为什么卡在排队？`256`个进程刷屏到底哪个`Rank`最先报错？`Pod`被自动清理后去哪查案发现场？”下一篇我们将专门拆解面向研发自服务的**作业可观测与排障诊断模块**。

## 参考资料

- [KubeRay: A Kubernetes Operator for Ray Clusters & RayJob Workloads](https://github.com/kuberay-project/kuberay)
- [verl (Volcano Engine Reinforcement Learning for LLMs): HybridEngine Architecture](https://github.com/verl-project/verl)
- [HybridFlow: A Flexible and Efficient RLHF Framework (EuroSys Paper)](https://arxiv.org/abs/2409.19256)
- [OpenRLHF: Scalable and High-Performance RLHF Framework Based on Ray & vLLM](https://github.com/OpenRLHF/OpenRLHF)
- [DeepSeekMath: Pushing the Limits of Mathematical Reasoning with GRPO](https://arxiv.org/abs/2402.03300)
- [vLLM Sleep Mode & Weight Updating Guide for RLHF Post-Training](https://docs.vllm.ai/en/latest/features/sleep_mode.html)
- [CNCF Volcano: Batch & Gang Scheduling Integration with KubeRay](https://docs.ray.io/en/latest/cluster/kubernetes/k8s-ecosystem/volcano.html)
