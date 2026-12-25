---
title: "66 | 多机推理与PD分离编排：NIXL高速KV直传、Dynamo与Kthena落地"
url: "https://johng.cn/ai/infra/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling"
markdown_url: "https://johng.cn/ai/infra/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-09"
updated: "2026-11-09"
description: "超大模型单机显存难容纳，长提示词与解码同卡混跑更会引发吐词卡顿。由浅入深拆解多机协同与PD分离机理、NIXL跨机RDMA零拷贝KV直传、四大编排选型、xPyD配比及同交换机拓扑聚拢，并给出Kthena落地实践。"
keywords: ["千卡集群实战", "PD分离架构", "Prefill与Decode分离", "多机分布式推理", "NIXL传输引擎", "Mooncake缓存传输", "GPUDirect RDMA", "LeaderWorkerSet", "AIBrix架构", "NVIDIA Dynamo", "Kthena编排", "ModelServing", "Volcano成组调度", "HyperNode拓扑聚拢", "xPyD配比调优", "Ubuntu 26.04实战"]
---

# 66 | 多机推理与PD分离编排：NIXL高速KV直传、Dynamo与Kthena落地

## 从单机混跑到多机与PD分离

![一体化混跑瓶颈与PD分离高速KV直传机理：单机显存与算力访存冲突、Prefill与Decode分离池及NIXL与Mooncake跨机RDMA零拷贝直传](https://johng.cn/assets/images/image-d68a904a30497ffda2b913d15f5bd869.webp)

### 单机一体化推理的两道物理瓶颈

在前面的单机无状态部署与企业级`AI`网关实战中，我们已经跑通了基于[`vLLM`](https://github.com/vllm-project/vllm)与[`SGLang`](https://github.com/sgl-project/sglang)的单机在线推理最小闭环：模型完整加载在一台服务器的`4`张或`8`张`GPU`上，同一组显卡既负责一次性读完用户输入的全部提示词（`Prefill`预填充阶段），也负责随后逐字生成回答（`Decode`解码阶段）。在业界，这种“单机内部、由同一组`GPU`同时包揽预填充与解码两个阶段”的常规部署方式，被称为**一体化混跑（`Colocated Serving`）**。

面对`70B`级常规模型和中等长度对话，单机一体化混跑简洁高效。但当企业开始上线数千亿参数的旗舰大模型，或者承接动辄`32K ~ 128K`超长上下文的高并发生产流量时，这种形态很快会撞上**两道绕不开的物理硬墙**：

1. **第一道墙：单台服务器显存装不下，必须跨机协同**：
   以`671B`级大规模稀疏专家模型（`MoE`，即将庞大的前馈网络拆分成上百个独立子网络“专家”，每次推理仅激活其中一小部分）为例：即便启用`FP8`（每参数占`1`字节）压缩，光是模型静态权重就需要近`700 GB`显存，叠加高并发请求持续增长的`KV Cache`与运行期中间激活后，总显存需求早已超过单台八卡主机（如`8 × 80 GB = 640 GB`）的`HBM`显存上限。单机既装不下，**单个逻辑推理实例就必须横跨`2 ~ 8`台节点协同运行**：将单层矩阵切分到多机多卡并行计算的张量并行（`TP`）、按网络层分段接力的流水线并行（`PP`），以及针对`MoE`模型把上百个专家分散部署到多机显卡上各自承载、按需路由的**大专家并行（`Wide EP`）**，正是为了突破单机容量上限而生。
2. **第二道墙：读提示词与逐字吐词挤在同一组卡上互相争抢**：
   即便模型单机装得下（或已通过多机扩展装下），只要高并发业务中频繁涌入数万`Token`的超长上下文，一体化混跑就会暴露出剧烈的内部资源互搏。回顾前文拆解过的自回归物理特征：`Prefill`阶段一次性处理整段提示词，是**算力密集型**任务，一启动就会吃满`GPU`计算单元；而`Decode`阶段每步只生成一个新词，是**显存带宽密集型**任务，依赖较大的并发批次（`Batch`）来摊薄权重读取开销，并要求每步计算节奏平稳。

   尽管单机引擎开启**分块预填充（`Chunked Prefill`）**能缓和中等长度输入的冲击，但在高并发超长提示词场景下，两阶段同卡共享仍难以避免严重干扰。以下图的时间线为例：假设请求`req1 ~ req4`先后完成了各自的`Prefill`计算（`P1 ~ P4`），其中`req2 ~ req4`正在以均匀节奏流式吐词（`D2_1`、`D2_2`……）；此时两条携带超长输入的新请求`req5`与`req6`到达，它们的`Prefill`计算块（`P5`、`P6`）瞬间抢占整组显卡算力，导致正在流式生成的`req2 ~ req4`被迫中途停顿，干等`P5`与`P6`算完才能继续吐出下一个字。反映到终端用户体验上，就是屏幕“打字机”突然卡住数百毫秒甚至数秒——在延迟指标上，即表现为**相邻两个输出词之间的时间间隔（`ITL`，Inter-Token Latency）在高分位（如`P99`）出现剧烈毛刺**。

![传统一体化推理资源竞争时延分析：请求req2至req4正在流式解码时，新到达的长提示词Prefill计算块P5与P6频繁穿插抢占显卡算力，导致在线吐词尾延迟剧烈劣化](https://johng.cn/assets/images/image-2-ecf46efb2b38019db7b5b42fb1e72a8a.webp)

更深一层看，一体化混跑还锁死了两阶段的独立优化空间：`Prefill`偏爱高算力配置与中小并发批次（以压低首字响应时间`TTFT`，Time To First Token），而`Decode`偏爱充裕显存与高并发大`Batch`（以摊薄权重访存、压低单字生成耗时`TPOT`，Time Per Output Token）。把性格截然相反的两个阶段绑在同一组显卡上，顾此必然失彼。

### PD分离的核心思想与角色解耦

既然`Prefill`与`Decode`的硬件诉求截然不同、挤在一起又会互相打断，最直接的架构解法便是**将两阶段从物理上拆开，交给各自专职的工作池分别承载**——这就是工业界广泛采用的**`Prefill / Decode`分离式推理架构（`Disaggregated Serving`，简称`PD`分离）**。

![传统一体化推理与PD分离式推理架构对比：左侧一体化实例混跑算力受限Prefill与访存受限Decode互相掣肘，右侧拆分为独立Prefill专用池与高带宽Decode专用池并通过高速通道单向移交KV Cache](https://johng.cn/assets/images/image-6-85cc920600d1ed76356cdfe33ef6f533.webp)

如上图右侧所示，`PD`分离把原本混在一起的推理过程解耦为两类职责单一的专用实例池：

- **`Prefill`工作池（专司提示词预填充与首字计算）**：专门承接新到达的用户请求，以满载算力并行计算完输入提示词，产出第`1`个输出`Token`以及全量输入的注意力上下文状态（`KV Cache`）；一旦将这份`KV Cache`移交出去，便立刻释放本地显存去处理下一条新请求。
- **`Decode`工作池（专司高并发流畅吐词）**：只负责接管移交过来的`KV Cache`，专注以大`Batch`持续执行自回归逐词生成（第`2..N`个`Token`）。因为不再有突发的长提示词计算穿插进来，`Decode`池的每步吐词节奏保持平滑稳定，彻底根治`P99 ITL`卡顿毛刺。

两阶段物理分离后，运维团队首次获得了**按阶段独立配置硬件、并行度与实例数量**的自由度。在工程实践中，通常用**`xPyD`**来简洁表示单个逻辑服务组内两类角色的数量配比——其中`x`代表`Prefill`实例数、`y`代表`Decode`实例数（例如`1P1D`表示`1`个`Prefill`实例配`1`个`Decode`实例，`2P1D`则表示`2`个`Prefill`配`1`个`Decode`）。

不过，把`Prefill`和`Decode`拆到不同机器上之后，紧接着就会浮现一个核心的数据面难题：**`Prefill`算出来的`KV Cache`动辄数十至数百`MB`（超长上下文场景甚至可达数`GB`），此时它躺在`Prefill`节点的显存里，而真正要继续吐词的`Decode`实例在另一台节点上——怎样才能在几毫秒内把这份`KV Cache`搬过去，避免传输耗时把原本省下的`TTFT`全部吃掉**？

### 跨机高速KV直传：NIXL与Mooncake机理

要回答“跨机`KV Cache`怎么秒传”，首先需要理解为什么常见的两类通信手段在这里都不适用：

1. **为什么不能走普通`eth0`网络与`HTTP / TCP`传输**？走常规内核协议栈发送几百`MB`数据时，数据必须经历“`Prefill`显存 → 主机内存 → 内核`Socket` → 网卡 → 对端内核 → 主机内存 → `Decode`显存”的多次拷贝，不仅会产生数十至上百毫秒的传输延迟（直接击穿`TTFT`目标），还会剧烈消耗宿主机`CPU`。
2. **为什么不能直接套用训练常用的`NCCL`**？`NCCL`是为分布式训练中的**静态、对称集合通信**（如固定一组卡同步执行`AllReduce`）设计的，所有参与进程必须维持固定通信组拓扑，任意节点独立扩缩或重启都会打断整组通信；而`PD`分离需要的是**动态、非对称的点对点搬运**——任意`Prefill`实例按单条请求粒度，随时将分散在**非连续分页显存块（`Paged KV Blocks`）**中的数据异步发送给任意空闲`Decode`实例，同时两侧实例池还能独立增减副本。

正是为了补齐“动态点对点、非连续分页显存、毫秒级零拷贝直传”这三项能力，社区演化出了专用的推理`KV`高速传输引擎，典型代表包括`NVIDIA`开源的**[`NIXL`](https://github.com/ai-dynamo/nixl)（NVIDIA Inference Xfer Library）**以及开源项目**[`Mooncake Transfer Engine`](https://github.com/kvcache-ai/Mooncake)**。它们向下统一屏蔽了机内`NVLink`、跨机`GPUDirect RDMA`（以及主机内存、`NVMe`等异构介质）的底层差异，向上为`vLLM`、`SGLang`等推理引擎提供统一的异步点对点零拷贝读写接口。在引擎侧的角色配置中，负责算出并输出`KV Cache`的`Prefill`实例对应**`KV`生产者（`kv_producer`）**，而接收`KV Cache`并接棒吐词的`Decode`实例对应**`KV`消费者（`kv_consumer`）**。

在网络分工上，`PD`分离的跨容器协作与本专栏[同步预训练两阶段双平面通信](https://johng.cn/ai/infra/spmd-pretraining-and-sft-kubeflow-trainer-vram-precheck)一脉相承，严格遵循**“带内`eth0`轻量握手寻址 + 高速参数网`GPUDirect RDMA`显存直传”**的双平面设计，完整交互流程如下：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorderColor": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 24, "width": 152, "height": 52, "messageMargin": 34, "boxMargin": 12, "noteMargin": 10, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant Router as 请求路由与协调层<br/>Router / Coordinator
    participant PPod as Prefill 实例 (xP)<br/>kv_producer
    participant DPod as Decode 实例 (yD)<br/>kv_consumer

    Router->>PPod: 派发长 Prompt 请求（或由 Decode 协调触发）
    PPod->>PPod: 满载算力并行计算第 1 个 Token<br/>与全量输入分页 KV Blocks
    PPod-->>DPod: 经 eth0 控制通道交换显存块元数据与 RDMA 连接信息 (QP)
    Note over PPod,DPod: 绕开 CPU 与磁盘 · NIXL / Mooncake 经 NVLink 或跨机 GPUDirect RDMA 零拷贝直传显存
    PPod->>DPod: 异步线速搬运分页 KV Cache 至目标 Decode HBM
    PPod-->>Router: 立即释放 Prefill 显存块接纳下一条新请求
    DPod-->>Router: 接棒持续大 Batch 流式吐出第 2..N 个 SSE Token
```

上述过程要将数十至数百`MB`的跨机`KV Cache`移交延迟压进数毫秒以内，需要容器网络配置与底层硬件底座协同就位：

- **容器网络侧的双链路成对配置**：每个参与跨机`KV`传输的`Pod`必须同时配置两项资源——通过[`Multus`](https://github.com/k8snetworkplumbingwg/multus-cni)多网口插件接入独立的高速`RDMA`参数网（避免大流量与`eth0`管理网混跑），同时在容器资源限额中声明`rdma/rdma_hca`设备配额（将宿主机`RDMA`网卡的硬件内核旁路设备透传进容器）。两者缺一不可，否则传输引擎会静默回退到普通`TCP`链路，延迟瞬间飙升。
- **物理硬件侧的高带宽互联底座**：机内多卡需要高速`NVLink`互连，跨机则需要充足的`PCIe`通道直连高性能`RDMA`网卡。例如在现代高密超节点计算板卡中，多颗加速芯片通过机内`NVLink`构建统一大带宽域，主板边缘则通过高密`MCIO`（高速板载扩展接口）直连多张`RDMA`网卡，为跨节点分页`KV`块并发直传提供物理通道：

![高密多芯片协同推理计算主板实拍：NVIDIA GB200 Grace Blackwell NVL4计算主板在同一基板上集成上方4颗Blackwell加速芯片与下方2颗Grace处理器及LPDDR5X内存阵列，底部排布高密MCIO高速扩展接口对接RDMA网卡，为跨实例低延迟KV Cache直传提供硬件支撑](https://johng.cn/assets/images/image-1-a52733a2a2fd394c07dfef0ed455c20b.webp)

:::warning 在线推理无状态底线重申
即便架构升级为跨多机`TP / Wide EP`推理或`PD`分离模式，**所有`Prefill`与`Decode Pod`依然`100%`不挂载`XSKY MeshFS`等任何跨节点共享网盘**。静态模型权重继续沿用前文[无状态模型部署实战](https://johng.cn/ai/infra/stateless-model-serving-local-nvme-cas-and-multi-lora)确立的“节点本地`NVMe CAS`缓存盘只读加载”规范，而运行期动态产生的`KV Cache`完全经[`NVIDIA NIXL`](https://github.com/ai-dynamo/nixl)或[`Mooncake Transfer Engine`](https://github.com/kvcache-ai/Mooncake)在显存/内存间点对点`RDMA`流转，全程不落盘污染训练共享文件系统。
:::

## 四大多机推理编排方案选型对比

![四大多机推理编排方案横向对比、Kthena三级声明式拓扑同叶聚拢架构与基于ISL/OSL画像的xPyD配比准则](https://johng.cn/assets/images/image-7a7796b97e34ec1de9535679696d303b.webp)

理清了数据面的多机协同与`PD`高速直传机理后，下一个绕不开的工程挑战落在**云原生编排控制面**。在单机无状态推理部署中，一个`Pod`就代表一个完整可用的模型副本，标准[`Kubernetes`](https://kubernetes.io/) `Deployment`完全够用；但当单个逻辑推理服务本身由**`2`台以上机器的`Pod`跨机并行组成**，或者内部包含**`2`组`Prefill`配`4`组`Decode`（`2P4D`）等多角色协同组**时，以“单个`Pod`为独立调度与替换单元”的原生`Deployment`会在三个层面直接失效：

1. **缺乏成组调度（`Gang Scheduling`），极易陷入“资源半死锁”**：原生调度器逐个放置`Pod`。如果集群当前空闲显卡只够拉起`Prefill`却不够拉起配对的`Decode`（或只起了一半跨机`TP`节点），先启动的`Pod`就会占着珍贵的`GPU`原地空等，既无法对外服务，又阻塞了其他可运行任务。
2. **缺乏多角色模板与组级原子运维语义**：一个`Deployment`只维护同构的单一`Pod`模板，无法将硬件规格和启动参数各异的`Prefill`与`Decode`纳管到同一个逻辑服务组内协同扩缩；在滚动发版或单点故障恢复时，单`Pod`独立重启更会直接撕裂正在运行的分布式通信组。
3. **缺乏交换机级网络拓扑感知与`PD`协调发现**：如果调度器把需要毫秒级直传`KV Cache`的`Prefill`与`Decode`随手打散到不同机柜甚至跨核心交换机，跨层流量抖动会直接拖垮`RDMA`传输性能；同时多机主从节点间也缺乏开箱即用的地址发现与`PD`协调路由。

围绕如何声明式编排多机并行与`PD`分离推理，开源社区由浅入深演化出了**四种代表性技术路线**。

### LeaderWorkerSet原子副本组原语

`Kubernetes SIGs`推出的**[`LeaderWorkerSet`](https://github.com/kubernetes-sigs/lws)（`LWS`）**定位为轻量级基础工作负载原语，核心做法是将**“`1`个`Leader`主节点`Pod` + `N`个`Worker`从节点`Pod`”**绑定为不可分割的原子副本组，自动为组内节点分配确定性序号与无头服务（`Headless Service`）寻址域名，让各`Worker`启动后能直接定位`Leader`组建跨机通信组，并支持按整组执行扩缩与滚动升级。

- **架构特点**：设计纯粹、学习门槛低，非常适合作为单角色跨机并行的底层积木；但原生仅支持`Leader + Worker`单角色结构，不含`Prefill / Decode`双角色异构模板与内置`PD`协调路由，也未深度绑定交换机级拓扑聚拢调度（若强行拼装`PD`分离，需要运维手工维护多套`LWS`间的协调关系）。
- **适用场景**：**无需`PD`分离、仅需单角色跨双机/四机同构并行（如双机跑单实例超大模型）的极简编排场景**。

### AIBrix云原生vLLM控制面架构

`vLLM`社区孵化的**[`AIBrix`](https://github.com/vllm-project/aibrix)**定位于围绕`vLLM`的云原生推理基础设施工具箱，整合了模型下载与管理`Sidecar`、多`LoRA`路由、分布式`KV`缓存池以及面向推理队列指标的自动扩缩容控制器。

- **架构特点**：与`vLLM`原生指标及单基座多`LoRA`生态贴合紧密；但在多机分布式编排层，它基于`Ray`集群抽象（`RayClusterFleet`）将每个`Ray`集群映射为一个服务副本，在已全面采用[`Volcano`](https://github.com/volcano-sh/volcano)与`HyperNode`（交换机级网络拓扑抽象）统一纳管训推资源的集群中，额外引入`Ray`调度栈会带来调度体系重叠与运维复杂度上升。
- **适用场景**：**以单机`vLLM`多`LoRA`高密复用或`Ray`技术栈为主的独立推理专群**。

### NVIDIA Dynamo分离式推理运行时框架

`NVIDIA`开源的**[`Dynamo`](https://github.com/ai-dynamo/dynamo)**定位在主流推理引擎（兼容`vLLM`、`SGLang`、`TensorRT-LLM`）之上的分布式分离式推理运行时框架，将`PD`分离、智能前缀路由、动态配比规划与多级`KV`缓存管理整合为一套模块化服务层。

- **架构特点**：底层深度集成前文介绍的[`NIXL`](https://github.com/ai-dynamo/nixl)统一高速搬运库，不仅支持`GPU`显存间直传，还能将低频`KV Cache`异步卸载至主机内存、本地`SSD`或对象存储池；同时内置**`GPU Planner`（动态配比规划器）**，持续监测线上请求的平均输入长度（`ISL`，Input Sequence Length）与平均输出长度（`OSL`，Output Sequence Length），在满足`TTFT / TPOT`延迟目标的前提下动态调节`Prefill`与`Decode`的卡数配比。在集群多租队列治理与`Volcano`网络拓扑调度上，通常可配合云原生编排器托管拉起。
- **适用场景**：**线上请求输入输出长度波动剧烈、对动态调整`xPyD`配比与多级`KV`缓存卸载有强诉求的高吞吐核心模型池**。

### Kthena云原生拓扑感知多角色编排架构

[`Volcano`](https://github.com/volcano-sh/volcano)社区推出的**[`Kthena`](https://github.com/volcano-sh/kthena) `v1.1.0`（`workload.serving.volcano.sh`）**专为`Kubernetes`原生大规模多机与`PD`分离推理设计，围绕核心`ModelServing`自定义资源（`CRD`）抽象出清晰的三级声明式拓扑——**`ServingGroup > Role > Entry + Worker Pods`**：

1. **顶层`ModelServing`**：描述一个逻辑推理服务整体，控制集群中运行多少套相互独立的副本组（`replicas`），便于跨机柜容灾打散；
2. **中层`ServingGroup`（原子服务组）**：代表一整套能独立对外提供服务的推理单元（例如`1`套`1P1D`或`2P4D`），是成组调度、同交换机聚拢、扩缩容与滚动升级的最小原子边界；
3. **底层`Role`与`Entry / Worker Pods`**：在单个`ServingGroup`内部可自由声明多类异构角色（如`prefill`角色与`decode`角色）。每个角色副本由`1`个承担入口协调的**`Entry Pod`**加`0`或多个从节点**`Worker Pod`**构成——当某个角色单机装得下（如单机`4`卡）时，仅配置`Entry Pod`即可；当该角色自身需要跨多台机器（如双机`16`卡解码）时，再叠加`Worker Pod`即可平滑扩展，一套模型同时覆盖“单机`PD`分离”与“跨机多卡`PD`分离”。

- **架构特点**：与`Volcano v1.15+`深度原生联动——控制器自动为每个`ServingGroup`创建`PodGroup`，借助`subGroupPolicy`实现角色级细粒度成组调度（避免部分角色`Pending`引发半死锁），并通过`HyperNode`网络拓扑约束将同一`ServingGroup`内的`Prefill`与`Decode`聚拢在同一台叶交换机下跑满`RDMA`线速；此外自带兼容[`Gateway API InferencePool`](https://github.com/kubernetes-sigs/gateway-api-inference-extension)（`Kubernetes`面向推理服务的网关后端池扩展）的`Kthena Router`。
- **适用场景**：**已采用`Volcano v1.15+`作为统一调度底座、需一体化管理单机、跨机并行及`PD`分离服务的训推一体集群**。

### 四大方案横向对比与选型定位

四种编排路线的能力边界与适配场景对照如下：

| 评估维度 | [`LeaderWorkerSet`](https://github.com/kubernetes-sigs/lws)（`LWS`） | [`AIBrix`](https://github.com/vllm-project/aibrix) | [`NVIDIA Dynamo`](https://github.com/ai-dynamo/dynamo) | **[`Kthena v1.1.0`](https://github.com/volcano-sh/kthena)** |
| :---: | :--- | :--- | :--- | :--- |
| **`PD`分离与多角色拓扑** | 需手工拼装多套`LWS` | 依托`Ray`内部协调 | **原生支持（含`Planner`动态配比）** | **原生三级`ServingGroup / Role`模型** |
| **高速`KV`传输引擎** | 由容器内引擎自理 | 分布式`KV`缓存池 | 内置[`NIXL`](https://github.com/ai-dynamo/nixl)统一零拷贝层 | **直驱引擎内建`NIXL` / [`Mooncake`](https://github.com/kvcache-ai/Mooncake)** |
| **`Volcano`成组与拓扑联动** | 基础`PodGroup`适配 | 偏弱（基于`Ray`栈） | 需上层云原生编排器托管 | **原生深度融合`subGroup`与`HyperNode`** |
| **适用定位** | 单角色跨机`TP`轻量底座 | 单机多`LoRA`与`Ray`栈专群 | 动态`xPyD`配比与多级`KV`卸载池 | **`Volcano`体系下多机与`PD`分离统一编排** |

依托本专栏前序已落地的`Volcano v1.15+`分层成组与`HyperNode`交换机拓扑调度底座，**后文的`xPyD`配比设计、控制面`Go`参考代码与`Ubuntu 26.04`部署实战均选用第四种「`Kthena v1.1.0`编排 + 推理引擎内建`NIXL`高速直传」路径展开**；若特定核心模型池对动态调节`xPyD`配比（`Planner`）与多级`KV`卸载有强诉求，可引入`NVIDIA Dynamo`作为运行时扩展；而`LeaderWorkerSet`与`AIBrix`则分别适用于轻量级单角色跨机张量并行或以`Ray / vLLM`栈为主的独立推理专群。

## xPyD配比准则与拓扑聚拢设计

![xPyD配比准则与同叶拓扑聚拢设计：按ISL与OSL业务画像核定2P1D、1P2D及1P1D算力配比，通过Spine-Leaf同叶交换机硬聚拢与跨机柜打散保障NIXL直传线速，并在控制面强制校验Multus RDMA与rdma_hca双链路成对注入](https://johng.cn/assets/images/image-1-4f0ede37fcc9fdbaa05fae6db1da06c8.webp)

选定`Kthena + NIXL`架构后，在大仓`apps/backend/internal/service/inference/topology`多机与`PD`分离编排子模块中，落地前还必须解决两个直接决定线上成本与尾延迟的关键工程设计问题：**一是同一`ServingGroup`内`Prefill`与`Decode`的实例配比（`xPyD`）如何科学核定，二是跨机节点在物理网络拓扑中如何聚拢摆放并守住`RDMA`底线**。

### 按ISL与OSL业务画像核定xPyD配比

`PD`分离最直接的效能红利，在于能够紧贴线上真实流量的**平均输入长度（`ISL`）与平均输出长度（`OSL`）之比**精准分配算力，避免一侧满载排队而另一侧大面积空转：

- **长输入、短输出场景（如`32K`企业知识库`RAG`问答、长文档摘要、代码库理解，`ISL : OSL ≈ 20 : 1`）**：绝大部分算力消耗在读入超长提示词的`Prefill`阶段，最终回答往往只有数百字。此时瓶颈高度集中在`Prefill`算力端，通常配置为**`2P1D`或`3P1D`**，为`Prefill`分配更多高算力卡组以防止首字排队阻塞；
- **短输入、超长思维链输出场景（如深度数学推理、复杂代码生成模型，`ISL : OSL ≈ 1 : 10`）**：用户只输入几十上百字，模型却要持续思考并吐出数千至上万`Token`，`90%`以上耗时消耗在高显存占用的`Decode`阶段。此时通常配置为**`1P2D`或`1P3D`**，扩大`Decode`池的`HBM`总显存与带宽以支撑更大并发解码`Batch`；
- **输入输出大致均衡的常规对话场景**：通常可从**`1P1D`**起步（例如单个`2`卡`Prefill`配单个`4`卡`Decode`），上线压测后再依据两池的等待队列与`KV`显存水位做细粒度微调。

### 同叶交换机硬聚拢与双链路RDMA护栏

在智算中心常见的两层胖树网络中，接入同一台叶交换机（`Leaf Switch`，对应`Volcano HyperNode Tier-1`域）的服务器之间仅隔一跳、无跨层收敛瓶颈；一旦同一`ServingGroup`的`Prefill`与`Decode`被打散到不同叶交换机下，跨机`KV Cache`直传就必须翻越上层脊交换机（`Spine Switch`），不仅增加跳数，还会与跨机柜运行的分布式训练任务争抢骨干带宽，引发`KV`移交延迟抖动并击穿首字延迟目标（`TTFT SLO`）。

因此，平台控制面在屏蔽单机`Deployment`与多机`Kthena ModelServing`清单差异的同时，默认强制执行两项拓扑与网络硬护栏：

1. **组内同叶交换机硬聚拢、组间跨机柜容灾打散**：在渲染`ModelServing`时，默认于`spec.template.networkTopology.groupPolicy`中声明`{mode: hard, highestTierAllowed: 1}`，强制将单个`ServingGroup`内的`Prefill`与`Decode`实例锁定在同一叶交换机（或超节点机柜域）内跑满`RDMA`线速；而多个独立的`ServingGroup`副本之间仍允许跨机柜打散，兼顾低延迟通信与机柜级故障隔离。
2. **双链路`RDMA`强制成对注入校验**：转译器在生成`PD`分离清单前强制校验——必须同时声明`Multus RDMA`参数网注解与`rdma/rdma_hca`硬件字符设备配额，从源头阻断因漏配某一项而引发`NIXL`静默退化回`eth0 TCP`的隐蔽故障。

整套`ModelServing`三级拓扑与同叶聚拢关系如下图所示：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorderColor": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 500, "nodeSpacing": 20, "rankSpacing": 46, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    MS["<b>Kthena ModelServing（逻辑服务顶层 · replicas = N 组）</b>"]
    MS ==> SG1["<b>ServingGroup #0（原子扩缩与叶交换机 Tier-1 硬聚拢单元）</b>"]
    MS ==> SG2["<b>ServingGroup #1（跨机柜容灾打散副本组）</b>"]

    subgraph Group0 ["<span style='white-space:nowrap'><b>ServingGroup #0 内部多角色拓扑（同一 Leaf Switch RDMA 域）</b></span>"]
        direction LR
        PRole["<b>Role: prefill (xP)</b><br/>Entry/Worker Pods · TP=2<br/>NixlConnector: kv_producer"] ==>|"GPUDirect RDMA<br/>毫秒级直推 KV"| DRole["<b>Role: decode (yD)</b><br/>Entry/Worker Pods · TP=4/EP=8<br/>NixlConnector: kv_consumer"]
    end

    SG1 --> Group0

    classDef top fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    classDef grp fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef role fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class MS top;
    class SG1,SG2 grp;
    class PRole,DRole role;

    style Group0 fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

## Ubuntu 26.04分离式推理落地实战

### Kthena 1P1D分离式无状态推理清单

下面以部署`DeepSeek-R1-Distill-70B`（`FP8`量化版）为例，在已安装`Kthena v1.1.0`与`Volcano v1.15+`的`Ubuntu 26.04 LTS`无状态推理集群中，落地一套**`1P1D`分离式推理服务**（单个`ServingGroup`包含`1`个`2`卡`Prefill`角色与`1`个`4`卡`Decode`角色，共部署`2`组独立`ServingGroup`实现高可用）。

在阅读清单时，可重点留意四处与前文设计一一对应的核心配置：

- **成组与同叶拓扑约束**：位于`spec.template.gangPolicy`与`spec.template.networkTopology`，确保单组内的`prefill`与`decode`同时落位在同一叶交换机（`Tier 1`）下；
- **纯无状态本地`NVMe CAS`只读加载**：沿用前文无状态部署规范，先由`model-fetcher InitContainer`校验`.mounted`哨兵并将`XSKY XEOS`上的不可变`@sha256`权重拉入本地缓存盘，主推理容器再通过`subPath`叠加`readOnly: true`精确只读挂载，既不挂共享网盘，也不暴露宿主机其他缓存目录；
- **双链路`RDMA`成对注入**：每个角色模板均同时配置`k8s.v1.cni.cncf.io/networks`参数网注解与`rdma/rdma_hca: "1"`资源配额；
- **`NIXL`生产/消费角色配对**：`prefill`与`decode`单角色均在单机卡数内，因此只定义`entryTemplate`（若未来单个角色跨多机，只需再补充`workerReplicas`与`workerTemplate`），并通过`--kv-transfer-config`分别启用`NixlConnector`的`kv_producer`与`kv_consumer`角色。

```yaml
# kthena-pd-disagg-serving.yaml —— 免挂共享网盘、同叶交换机拓扑聚拢的 Kthena v1.1.0 1P1D 分离式推理清单
apiVersion: workload.serving.volcano.sh/v1alpha1
kind: ModelServing
metadata:
  name: deepseek-r1-distill-70b-pd
  namespace: ws-infer-prod
  labels:
    platform.ai/workload-type: stateless-pd-inference
spec:
  replicas: 2 # 部署 2 组相互独立的 1P1D 原子服务组 (ServingGroup)
  schedulerName: volcano
  template:
    # 角色级成组调度：同一 ServingGroup 内必须同时满足 1 个 prefill + 1 个 decode 才放行，防半调度死锁
    gangPolicy:
      minRoleReplicas:
        prefill: 1
        decode: 1
    # 强制将同一 ServingGroup 内的 Prefill 与 Decode 聚拢于同一叶交换机 (Tier 1) 下，保障 NIXL RDMA 线速
    networkTopology:
      groupPolicy:
        mode: hard
        highestTierAllowed: 1
    roles:
      - name: prefill
        replicas: 1
        entryTemplate:
          metadata:
            annotations:
              k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0"
          spec:
            automountServiceAccountToken: false
            volumes:
              - name: dshm
                emptyDir: { medium: Memory, sizeLimit: 48Gi } # 按 Prefill 内存限额 1/2 显式设定
              - name: node-model-cache
                hostPath: { path: /data/ai-platform/model-cache, type: Directory }
            initContainers:
              - name: model-fetcher
                image: harbor.ai.internal/platform/model-fetcher:1.4-ubuntu26.04
                args:
                  - "--artifact-uri=s3://ai-artifacts/cas/models/ds-70b-fp8@sha256:7a1e..."
                  - "--cache-root=/cache"
                  - "--require-sentinel=/cache/.mounted"
                volumeMounts: [{ name: node-model-cache, mountPath: /cache }]
            containers:
              - name: prefill-engine
                image: harbor.ai.internal/infer/vllm-openai:ubuntu26.04
                command: ["vllm", "serve", "/models/bases/ds-70b-fp8@sha256:7a1e..."]
                args:
                  - "--tensor-parallel-size=2"
                  - "--quantization=fp8"
                  - "--enable-prefix-caching"
                  - "--kv-transfer-config={\"kv_connector\":\"NixlConnector\",\"kv_role\":\"kv_producer\"}"
                resources:
                  requests: { cpu: "16", memory: "96Gi", nvidia.com/gpu: "2", rdma/rdma_hca: "1" }
                  limits:   { cpu: "16", memory: "96Gi", nvidia.com/gpu: "2", rdma/rdma_hca: "1" }
                volumeMounts:
                  - { name: dshm, mountPath: /dev/shm }
                  - name: node-model-cache
                    mountPath: /models/bases/ds-70b-fp8@sha256:7a1e...
                    subPath: bases/ds-70b-fp8@sha256:7a1e...
                    readOnly: true
      - name: decode
        replicas: 1
        entryTemplate:
          metadata:
            annotations:
              k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0"
          spec:
            automountServiceAccountToken: false
            volumes:
              - name: dshm
                emptyDir: { medium: Memory, sizeLimit: 80Gi } # 按 Decode 内存限额 1/2 显式设定
              - name: node-model-cache
                hostPath: { path: /data/ai-platform/model-cache, type: Directory }
            initContainers:
              - name: model-fetcher
                image: harbor.ai.internal/platform/model-fetcher:1.4-ubuntu26.04
                args:
                  - "--artifact-uri=s3://ai-artifacts/cas/models/ds-70b-fp8@sha256:7a1e..."
                  - "--cache-root=/cache"
                  - "--require-sentinel=/cache/.mounted"
                volumeMounts: [{ name: node-model-cache, mountPath: /cache }]
            containers:
              - name: decode-engine
                image: harbor.ai.internal/infer/vllm-openai:ubuntu26.04
                command: ["vllm", "serve", "/models/bases/ds-70b-fp8@sha256:7a1e..."]
                args:
                  - "--tensor-parallel-size=4"
                  - "--quantization=fp8"
                  - "--kv-transfer-config={\"kv_connector\":\"NixlConnector\",\"kv_role\":\"kv_consumer\"}"
                resources:
                  requests: { cpu: "32", memory: "160Gi", nvidia.com/gpu: "4", rdma/rdma_hca: "1" }
                  limits:   { cpu: "32", memory: "160Gi", nvidia.com/gpu: "4", rdma/rdma_hca: "1" }
                volumeMounts:
                  - { name: dshm, mountPath: /dev/shm }
                  - name: node-model-cache
                    mountPath: /models/bases/ds-70b-fp8@sha256:7a1e...
                    subPath: bases/ds-70b-fp8@sha256:7a1e...
                    readOnly: true
```

在`Ubuntu 26.04 LTS`终端提交清单后，核验两项关键结果：一是`Kthena`为每组`ServingGroup`生成的`Volcano PodGroup`均处于`Running`态（证明成组调度生效）；二是同一`ServingGroup`内的`prefill`与`decode Pod`所落宿主机均归属同一叶交换机`HyperNode`域：

```bash
kubectl apply -f kthena-pd-disagg-serving.yaml
kubectl get modelserving,podgroup,pods -n ws-infer-prod -o wide
```

### 统一推理拓扑规格转译参考代码

在平台工程侧，业务人员只需提交高层`xPyD`业务参数（服务组数、`Prefill / Decode`副本数与卡数），由大仓`apps/backend/internal/service/inference/topology/renderer_ref.go`自动校验安全护栏并转译为上述`Kthena ModelServing`清单。核心`Go`参考代码如下：

```go
// apps/backend/internal/service/inference/topology/renderer_ref.go —— PD 分离拓扑校验与 Kthena ModelServing 转译参考示例
package topology

import (
	"fmt"
	"strconv"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type DisaggPDPlan struct {
	ServiceName      string
	Namespace        string
	ArtifactURI      string // 已锁定 @sha256 的 Released 模型 S3 地址
	ModelSubPath     string // 本地 NVMe CAS 中的不可变只读子路径，如 "bases/ds-70b-fp8@sha256:7a1e..."
	ServingGroups    int32  // 完整 xPyD 服务组副本数
	PrefillReplicas  int32  // 单组内 Prefill 实例数 (xP)
	PrefillTP        int32
	DecodeReplicas   int32  // 单组内 Decode 实例数 (yD)
	DecodeTP         int32
	RDMANetworkAnnot string // 集群级 Multus RDMA 参数网注解，如 "ai-net-system/rdma-rail-0"
}

// RenderKthenaPDModelServing 强制执行无共享网盘、双链路 RDMA 成对注入与叶交换机 Tier-1 聚拢约束
func RenderKthenaPDModelServing(plan DisaggPDPlan) (*unstructured.Unstructured, error) {
	if plan.PrefillReplicas < 1 || plan.DecodeReplicas < 1 {
		return nil, fmt.Errorf("PD 分离模式必须同时配置 >=1 个 Prefill 与 >=1 个 Decode 角色实例")
	}
	if plan.RDMANetworkAnnot == "" {
		return nil, fmt.Errorf("跨容器 NIXL KV 直传必须绑定无损 RDMA 参数网注解，防止回退 eth0 TCP 击穿 TTFT")
	}
	if plan.ArtifactURI == "" || plan.ModelSubPath == "" {
		return nil, fmt.Errorf("无状态加载必须指定不可变 S3 ArtifactURI 与本地 NVMe CAS 只读子路径")
	}

	buildRole := func(roleName, kvRole string, replicas, tp int32) map[string]any {
		res := map[string]any{
			"cpu":            strconv.Itoa(int(tp * 8)),
			"memory":         fmt.Sprintf("%dGi", tp*40),
			"nvidia.com/gpu": strconv.Itoa(int(tp)),
			"rdma/rdma_hca":  "1", // 与 Multus 注解严格成对声明内核旁路字符设备
		}
		kvCfg := fmt.Sprintf(`{"kv_connector":"NixlConnector","kv_role":%q}`, kvRole)
		modelMountPath := "/models/" + plan.ModelSubPath
		return map[string]any{
			"name":     roleName,
			"replicas": replicas,
			"entryTemplate": map[string]any{
				"metadata": map[string]any{
					"annotations": map[string]any{"k8s.v1.cni.cncf.io/networks": plan.RDMANetworkAnnot},
				},
				"spec": map[string]any{
					"automountServiceAccountToken": false,
					"volumes": []any{
						map[string]any{
							"name":     "dshm",
							"emptyDir": map[string]any{"medium": "Memory", "sizeLimit": fmt.Sprintf("%dGi", tp*20)},
						},
						map[string]any{
							"name":     "node-model-cache",
							"hostPath": map[string]any{"path": "/data/ai-platform/model-cache", "type": "Directory"},
						},
					},
					"initContainers": []any{map[string]any{
						"name":  "model-fetcher",
						"image": "harbor.ai.internal/platform/model-fetcher:1.4-ubuntu26.04",
						"args": []any{
							"--artifact-uri=" + plan.ArtifactURI,
							"--cache-root=/cache",
							"--require-sentinel=/cache/.mounted",
						},
						"volumeMounts": []any{map[string]any{"name": "node-model-cache", "mountPath": "/cache"}},
					}},
					"containers": []any{map[string]any{
						"name":    roleName + "-engine",
						"image":   "harbor.ai.internal/infer/vllm-openai:ubuntu26.04",
						"command": []any{"vllm", "serve", modelMountPath},
						"args": []any{
							fmt.Sprintf("--tensor-parallel-size=%d", tp),
							"--kv-transfer-config=" + kvCfg,
						},
						"resources": map[string]any{"requests": res, "limits": res},
						"volumeMounts": []any{
							map[string]any{"name": "dshm", "mountPath": "/dev/shm"},
							map[string]any{
								"name":      "node-model-cache",
								"mountPath": modelMountPath,
								"subPath":   plan.ModelSubPath,
								"readOnly":  true,
							},
						},
					}},
				},
			},
		}
	}

	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "workload.serving.volcano.sh/v1alpha1",
		"kind":       "ModelServing",
		"metadata":   map[string]any{"name": plan.ServiceName, "namespace": plan.Namespace},
		"spec": map[string]any{
			"replicas":      plan.ServingGroups,
			"schedulerName": "volcano",
			"template": map[string]any{
				"gangPolicy": map[string]any{
					"minRoleReplicas": map[string]any{"prefill": plan.PrefillReplicas, "decode": plan.DecodeReplicas},
				},
				"networkTopology": map[string]any{
					"groupPolicy": map[string]any{"mode": "hard", "highestTierAllowed": 1},
				},
				"roles": []any{
					buildRole("prefill", "kv_producer", plan.PrefillReplicas, plan.PrefillTP),
					buildRole("decode", "kv_consumer", plan.DecodeReplicas, plan.DecodeTP),
				},
			},
		},
	}}, nil
}
```

## 总结

多机推理与`PD`分离编排模块循序打通了超大模型部署与高并发长上下文下的三层关键瓶颈：

1. **以`PD`角色解耦加`NIXL / Mooncake`零拷贝直传根治同卡争抢**：先将算力受限`Prefill`与访存受限`Decode`拆分为独立角色池，再借`NIXL`或`Mooncake`经机内`NVLink`或跨机`GPUDirect RDMA`毫秒级直传非连续分页`KV Block`，消除长提示词穿插导致的`P99 ITL`吐词卡顿，同时全程严守免挂共享网盘的纯无状态底线。
2. **用`Kthena v1.1.0 + Volcano`三级模型补齐原生编排短板**：依托`ServingGroup > Role > Entry + Worker Pods`声明式抽象，原生联动`Volcano subGroupPolicy`防半调度死锁与`HyperNode Tier-1`同叶交换机硬聚拢，并在控制面强制成对注入`Multus RDMA`参数网与`rdma/rdma_hca`设备，避免静默回退`TCP`。
3. **依据业务`ISL / OSL`画像科学调配`xPyD`配比**：长输入`RAG`场景向`Prefill`算力倾斜（`2P1D / 3P1D`），长思维链推理场景向`Decode`显存带宽倾斜（`1P2D / 1P3D`），实现性能与硬件成本的双向平衡。

当多组`ServingGroup`在生产集群上线承载昼夜波动流量并持续迭代新模型版本时，平台紧接着必须回答线上运维的生死三问：“早高峰怎么提前预热快扩、夜间怎么无损排空`SSE`长连接并安全退卡给训练？新模型发版怎么按完整`ServingGroup`灰度并完成前向预热而不撕裂通信组？万一某组引擎`NCCL`卡死假活怎么防误判自动摘流并熔断自愈？”接下来两篇我们将先拆解**在线推理弹性伸缩与无损缩容**，再深入**在线推理灰度发布与假死自愈**。

## 参考资料

- [DistServe: Disaggregating Prefill and Decoding for Goodput-Optimized LLM Serving](https://arxiv.org/abs/2401.09670)
- [vLLM: High-Throughput and Memory-Efficient Inference Engine for LLMs](https://github.com/vllm-project/vllm)
- [SGLang: Fast Serving Framework for Large Language Models and VLMs](https://github.com/sgl-project/sglang)
- [CNCF Volcano Kthena: Kubernetes-Native LLM Disaggregated & Multi-Node Serving](https://github.com/volcano-sh/kthena)
- [CNCF Volcano: Cloud Native Batch & AI Scheduling System](https://github.com/volcano-sh/volcano)
- [NVIDIA Dynamo: Datacenter-Scale Distributed LLM Inference Framework](https://github.com/ai-dynamo/dynamo)
- [NVIDIA NIXL: High-Performance Point-to-Point Inference Transfer Library](https://github.com/ai-dynamo/nixl)
- [Mooncake: KVCache-Centric Disaggregated Architecture for LLM Serving](https://github.com/kvcache-ai/Mooncake)
- [Kubernetes SIGs LeaderWorkerSet (LWS): Atomic Multi-Node Inference Workloads](https://github.com/kubernetes-sigs/lws)
- [vLLM AIBrix: Cloud-Native Control Plane for Enterprise vLLM Serving](https://github.com/vllm-project/aibrix)
- [Kubernetes Gateway API Inference Extension](https://github.com/kubernetes-sigs/gateway-api-inference-extension)
- [Multus CNI: Multiple Network Interfaces for Kubernetes Pods](https://github.com/k8snetworkplumbingwg/multus-cni)
