---
title: "54 | 多机分布式推理平台建设：PD分离、Dynamo与Kthena编排及弹性伸缩"
url: "https://johng.cn/ai/thousand-gpu-cluster/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-10"
description: "超大模型单机八卡无法容纳，传统一体化混跑更会因长提示词插入导致解码吐词剧烈卡顿。详解PD分离与高速KV缓存直传机制，对比Dynamo与Kthena等多机编排架构，并提供融合潮汐与缓存水位的弹性伸缩参考实现。"
keywords: ["千卡集群实战", "PD分离架构", "Prefill与Decode分离", "多机分布式推理", "NIXL传输引擎", "Mooncake缓存传输", "GPUDirect RDMA", "LeaderWorkerSet", "AIBrix架构", "NVIDIA Dynamo", "Kthena编排", "Volcano成组调度", "推理弹性伸缩", "潮汐容量护栏", "无状态推理平台"]
---

# 54 | 多机分布式推理平台建设：PD分离、Dynamo与Kthena编排及弹性伸缩

## 一体化推理痛点与PD分离原理

![一体化混跑瓶颈与PD分离高速KV直传机理：单机显存与算力访存冲突、Prefill与Decode分离池及NIXL与Mooncake跨机RDMA零拷贝直传](https://johng.cn/assets/images/image-189d9681f94642107081e0421c28b6b5.webp)

在前面的文章中，我们已经基于[`vLLM`](https://github.com/vllm-project/vllm)与[`SGLang`](https://github.com/sgl-project/sglang)构建了单节点无状态推理服务。然而，当企业开始上线参数量达数百亿至数千亿的旗舰大模型（如`671B`全量稀疏`MoE`模型）或承接`32K ~ 128K`超长上下文生产流量时，传统的“单副本一体化（`Colocated`）部署”立刻撞上两堵硬墙：

1. **单机显存与专家通信规模超限**：即便采用`FP8`量化，数百`GB`权重叠加高并发`KV Cache`依然远超单台八卡节点的物理显存总和，推理服务自身必须跨越`2 ~ 8`台节点成组执行张量并行（`TP`）、流水线并行（`PP`）或大专家并行（`Wide EP`）。
2. **`Prefill`与`Decode`同卡争抢引发严重吐词卡顿（`TBT`毛刺）**：在一体化实例中，算力密集型的`Prefill`与带宽密集型的`Decode`共享同一组加速卡。如下图所示，每当调度器插入新的长提示词请求（`P5`、`P6`），正在流式吐词的活跃请求（`D2 ~ D4`）就会被迫停顿等待矩阵重计算，导致客户端感知的词间延迟（`ITL / TBT`）出现数百毫秒的剧烈抽搐，且无法针对两阶段截然不同的硬件瓶颈独立扩缩配比。

![传统一体化推理资源竞争时延分析：新到达的Prefill计算块P5与P6频繁穿插打断正在进行的Decode迭代步，导致在线流式生成尾延迟剧烈劣化](https://johng.cn/assets/images/image-2-ecf46efb2b38019db7b5b42fb1e72a8a.webp)

### PD分离架构与高速KV Cache传输机理

为彻底化解双阶段干扰，工业界大规模转向**`Prefill / Decode`分离式推理架构（`Disaggregated Serving`，简称`PD`分离或`xPyD`配比）**：将集群无状态推理池物理拆分为专司提示词并行计算的**`Prefill Worker`组**与专司大批量自回归吐词的**`Decode Worker`组**。

![传统一体化推理与PD分离式推理架构对比：左侧一体化实例混跑算力受限Prefill与访存受限Decode互相掣肘，右侧拆分为独立Prefill专用池与高带宽Decode专用池并通过高速通道单向移交KV Cache](https://johng.cn/assets/images/image-6-85cc920600d1ed76356cdfe33ef6f533.webp)

在`PD`分离模式下，单条请求的完整生命轨迹变为：**智能路由将新请求派发至`Prefill`实例算出第`1`个`Token`及全量输入`KV Cache` → 底层传输引擎（如[`NVIDIA NIXL`](https://github.com/ai-dynamo/nixl)或[`Mooncake Transfer Engine`](https://github.com/kvcache-ai/Mooncake)）绕开`CPU`直接通过机内`NVLink`或跨机`GPUDirect RDMA`将`KV Block`零拷贝推送至目标`Decode`实例显存 → `Decode`实例接棒持续流式吐完剩余`Token`**。

在容器网络与进程建连层面，单节点多卡推理仅需在单`Pod`沙箱内通过机内`NVLink / PCIe`与大容量`/dev/shm`完成张量同步，并仅经`eth0`暴露南北向`Service`；而一旦升级为**跨机多节点`TP / EP`推理或`PD`分离式推理**，东西向跨容器协同便严格遵循与[多机分布式训练](https://johng.cn/ai/thousand-gpu-cluster/kubeflow-trainer-and-kuberay-distributed-training-practice)同源的**“控制网轻量握手 + 参数网`RDMA`直传”两阶段双平面分工**：第一阶段借助编排器创建的`Headless Service`在`eth0`带内管理网完成角色组节点发现（如[`Ray`](https://github.com/ray-project/ray) / [`torch.distributed`](https://docs.pytorch.org/docs/stable/distributed.html)集群组网，或`NIXL / Mooncake`交换彼此的`RDMA GID / QP`与显存页内存描述符）；第二阶段在数据面彻底绕开`eth0`（要求`Pod`同时装配[`Multus`](https://github.com/k8snetworkplumbingwg/multus-cni)高速参数网口与`rdma/rdma_hca`字符设备访问权），直接通过机内高速互联与跨机`GPUDirect RDMA`传输层间激活值、`AllToAll`专家路由`Token`或零拷贝推送分页`KV Cache`块。

要让跨节点`KV Cache`移交延迟收敛在数毫秒以内而不拖累`TTFT`，计算节点内部必须具备高带宽低延迟的硬件互联底座。例如在现代高密超节点计算板卡中，多颗加速芯片与处理器在同一基板上通过高速`NVLink`总线紧耦合构建机内大带宽并行域，同时通过高密`MCIO / PCIe`高速接口配对高吞吐`RDMA`网卡支撑跨节点分页`KV`块异步并发直传：

![高密多芯片协同推理计算主板实拍：NVIDIA GB200 Grace Blackwell NVL4计算主板在同一基板上集成上方4颗Blackwell加速芯片与下方2颗Grace处理器及LPDDR5X内存阵列，底部排布高密MCIO高速扩展接口对接RDMA网卡，为跨实例低延迟KV Cache直传提供硬件支撑](https://johng.cn/assets/images/image-1-a52733a2a2fd394c07dfef0ed455c20b.webp)

:::warning 在线推理无状态底线重申
即便升级为跨机多节点推理或`PD`分离架构，**所有`Prefill`与`Decode Pod`依然是`100%`不挂载`XSKY MeshFS`等任何跨节点共享网盘的无状态服务**！模型权重统一从`XSKY XEOS`对象存储拉取并经节点本地`NVMe CAS`缓存盘加载，而跨实例传递的`KV Cache`完全走内存与显存间点对点`RDMA`流转，绝不落盘污染训练共享文件系统。
:::

## 多机分布式推理编排架构对比

![多机分布式推理编排架构选型与平台五大核心模块：LWS、AIBrix、NVIDIA Dynamo与Kthena联动Volcano对比及三层ModelServing拓扑](https://johng.cn/assets/images/image-2-75e61603378611837688e35919d4e231.webp)

原生的[`Kubernetes`](https://kubernetes.io/) `Deployment`以“单个`Pod`为独立弹性单元”，一旦某个推理副本本身由`2`台机器（`2`个`Pod`）组成，或者包含`2`组`Prefill`配`4`组`Decode`的多角色拓扑，滚动更新或单点重启就会拆散通信组引发线上断服。围绕如何声明式编排多机与分离式推理，社区演化出**四种代表性架构方案**。

### LeaderWorkerSet原子副本组底座

`Kubernetes SIGs`推出的**[`LeaderWorkerSet`](https://github.com/kubernetes-sigs/lws)（`LWS`）**将“`1`个`Leader Pod` + `N`个`Worker Pod`”抽象为一个不可分割的原子扩缩与滚动升级单元，自动分配确定性索引与无头服务域名。

- **架构特点**：极度轻量纯粹，已成为多机张量并行推理的事实底层原语；但自身不包含多角色`xPyD`拓扑协同、无内置`KV`感知网关，也未深度绑定交换机级拓扑调度。
- **适用场景**：**单角色跨双机/四机张量并行（如双机跑单实例超大模型）的极简编排底座**。

### AIBrix云原生vLLM控制面架构

`vLLM`生态孵化的[`AIBrix`](https://github.com/vllm-project/aibrix)套件围绕单机与分布式`vLLM`提供模型元数据管理、冷启动加载`Sidecar`、分布式`KV Cache`共享以及面向`LLM`指标的定制扩缩容控制器。

- **架构特点**：与`vLLM`指标与动态`LoRA`生态贴合紧密；但多机编排层偏重`RayClusterFleet`，在已全面以[`Volcano`](https://github.com/volcano-sh/volcano)及`HyperNode`网络拓扑为核心的千卡集群中存在调度栈重叠。
- **适用场景**：**以单机`vLLM`多`LoRA`高密度复用与`Ray`技术栈为主的推理专群**。

### NVIDIA Dynamo分离式推理运行时框架

`NVIDIA`开源的**[`Dynamo`](https://github.com/ai-dynamo/dynamo)**位于底层推理引擎（支持[`vLLM`](https://github.com/vllm-project/vllm)、[`SGLang`](https://github.com/sgl-project/sglang)、[`TRT-LLM`](https://github.com/NVIDIA/TensorRT-LLM)）之上，提供原生面向`PD`分离与多级缓存卸载的分布式服务框架：

![NVIDIA Dynamo模块化分布式推理架构：整合Smart Router前缀感知路由、GPU Planner动态配比规划器、Prefill与Decode分离工作池、多级KV缓存管理器及底层NIXL统一高速传输库](https://johng.cn/assets/images/image-63910598b3c21e8231a9ae8b7ef5ec9a.webp)

- **架构特点**：内置基于[`NIXL`](https://github.com/ai-dynamo/nixl)的异构显存/主机内存高速`KV`搬运引擎，且独创`GPU Planner`能根据线上输入输出长度比（`ISL / OSL`）动态调整`Prefill`与`Decode`实例卡数配比；但在企业多租命名空间治理与`Volcano`成组拓扑队列融合上仍需上层平台编排衔接。
- **适用场景**：**对`TTFT / TPOT`双指标极其严苛、重度依赖跨节点`NIXL`高速`KV`传输与动态`xPyD`配比调优的核心推理池**。

### Kthena云原生拓扑感知多角色编排架构

[`Volcano`](https://github.com/volcano-sh/volcano)社区推出的**[`Kthena`](https://github.com/volcano-sh/kthena) `v1.1.0`（`serving.volcano.sh`）**专为大规模多机与`PD`分离推理打造，围绕`ModelServing`核心`CRD`定义了**`ServingGroup > Role (prefill / decode) > Entry + Worker Pods`**三级声明式层级模型：

![Kthena云原生分布式推理全景架构：Kthena-router执行流控与KV感知负载均衡，Kthena控制器组统一调谐AutoScalingPolicy与ModelServing多角色Prefill/Decode实例簇](https://johng.cn/assets/images/image-e6cfe2ce77bcb41e414368fbf79b3667.webp)

- **架构特点**：原生复用`Volcano v1.15+ subGroupPolicy`成组调度与`HyperNode`网络拓扑约束（确保同一`ServingGroup`内的`Prefill`与`Decode`紧邻在同一叶交换机下跑满`RDMA`带宽），并自带`Downloader`无状态拉取器、`RuntimeAgent`与原生兼容[`Gateway API InferencePool`](https://github.com/kubernetes-sigs/gateway-api-inference-extension)的`Kthena Router`。
- **适用场景**：**已采用`Volcano v1.15+`作为统一批与拓扑调度底座、需一体化管理单机、多机`TP/EP`及`PD`分离服务的企业级训推一体平台**。

四种分布式推理编排方案横向对比如下：

| 评估维度 | [`LeaderWorkerSet`](https://github.com/kubernetes-sigs/lws) (`LWS`) | [`AIBrix`](https://github.com/vllm-project/aibrix) | [`NVIDIA Dynamo`](https://github.com/ai-dynamo/dynamo) | **[`Kthena v1.1.0`](https://github.com/volcano-sh/kthena)** |
| :---: | :--- | :--- | :--- | :--- |
| **`PD`分离与多角色拓扑** | 需自行拼装多套`LWS` | 实验性支持 | 原生支持（含`Planner`动态调配） | **原生三级`Group/Role`模型** |
| **高速`KV`传输抽象** | 由引擎内部自行处理 | 分布式`KV`缓存池 | 内置[`NIXL`](https://github.com/ai-dynamo/nixl)零拷贝统一传输层 | **直驱引擎原生`NIXL` / [`Mooncake`](https://github.com/kvcache-ai/Mooncake)** |
| **`Volcano`成组与拓扑联动** | 基础`PodGroup`适配 | 偏弱（基于`Ray`栈） | 需上层编排器托管拉起 | **原生深度融合`subGroup`与`HyperNode`** |
| **平台选型与集成定位** | 社区单角色原语对照 | 单机多`LoRA`生态参考 | 独立容器内框架参考（未引入） | **平台统一无状态与`PD`分离编排底座** |

放眼整个**分布式推理服务平台**的技术栈，除了上表的多机与分离式编排层外，平台在**单机执行引擎、通用云原生模型托管与分布式`KV`缓存传输层**的主流开源组件协同选型如下：

| 推理技术层级 | 主流开源方案与核心特性 | 平台集成策略与选型定位 |
| :---: | :--- | :--- |
| **单实例与多卡推理引擎** | • **[`vLLM`](https://github.com/vllm-project/vllm)**：模型生态最全，通用部署与社区迭代速度领先<br/>• **[`SGLang`](https://github.com/sgl-project/sglang)**：凭借`RadixAttention`与零开销调度器，在`MoE`与多轮`Agent`场景吞吐领先<br/>• **[`TensorRT-LLM`](https://github.com/NVIDIA/TensorRT-LLM) / [`Triton`](https://github.com/triton-inference-server/server)**：`NVIDIA`原生极致编译加速与通用多框架服务化底座 | 以**`vLLM + SGLang`双主力预置镜像**覆盖`95%`场景（详见上一篇专章） |
| **云原生模型服务控制面** | • **[`Kthena`](https://github.com/volcano-sh/kthena)**：`Volcano`生态原生大模型编排控制面，原生支持单机、多机`TP/EP`与`PD`分离<br/>• **[`KServe`](https://github.com/kserve/kserve)**：强耦合[`Knative`](https://github.com/knative/serving) / [`Istio`](https://github.com/istio/istio)，适合传统轻量`Serverless`小模型<br/>• **[`NVIDIA Dynamo`](https://github.com/ai-dynamo/dynamo) / [`LWS`](https://github.com/kubernetes-sigs/lws)**：分别侧重容器内分离推理框架与`Kubernetes`单角色多机编排原语 | 千卡大模型场景统一选定**`Kthena v1.1.0` + [`Volcano`](https://github.com/volcano-sh/volcano)**闭环单机、多机`TP/EP`与`PD`分离编排 |
| **跨级与跨机`KV`传输引擎** | • **[`NVIDIA NIXL`](https://github.com/ai-dynamo/nixl) / [`Mooncake`](https://github.com/kvcache-ai/Mooncake)**：支持基于`GPUDirect RDMA`的显存与内存零拷贝`KV Block`直传<br/>• **[`LMCache`](https://github.com/LMCache/LMCache)**：擅长跨会话与跨节点远端`KV`缓存卸载复用 | 直接复用推理引擎内建的**`NIXL / Mooncake`连接器**承担跨机高速`KV`搬运 |

在大仓推理模块（`apps/backend/internal/service/inference`）研发中，核心建设目标是：**坚持`100%`无共享网盘挂载的纯无状态服务架构，屏蔽单机张量并行与跨机`PD`分离拓扑复杂度，结合昼夜潮汐与实时负载信号实现零断流弹性扩缩容，最大化单卡有效吞吐（`Goodput`）**。整个分布式推理服务平台划分为**五大核心功能模块**与**十四个二级子模块**：

| 核心功能模块 | 二级子模块 | 主要功能职责与关键技术实现 | 核心建设目标 |
| :---: | :--- | :--- | :--- |
| **无状态部署与权重加速**<br/>（`model-serving`） | 定稿准入校验与推荐参数回填 | 强制校验仅允许部署资产库`Released`态[`Safetensors`](https://github.com/safetensors/safetensors)模型，自动读取`Model Card`回填推荐`TP/EP`与`FP8`配置 | 守住生产推理无状态底线，消除弹性扩容时并发拉取百`GB`权重的冷启动阻塞 |
| | 本地`NVMe CAS`缓存无状态加载 | 彻底剥离`MeshFS`共享网盘挂载，通过初始化容器从`XSKY XEOS`并发拉取分片至节点本地高速缓存盘只读映射 | |
| | 多`LoRA`热挂载与底座复用 | 支持在同一组基座推理实例上动态注册与卸载多个业务线`LoRA`增量适配器，共享单份基座`HBM`显存 | |
| **多机与`PD`分离编排**<br/>（`topology-orch`） | 单机/多机与`xPyD`统一规格转译 | 将平台统一推理规格按模型体量自动渲染为标准`Deployment`或[`Kthena`](https://github.com/volcano-sh/kthena) `ModelServing`三级（`Group/Role/Pod`）清单 | 攻克百亿至千亿`MoE`超大模型装不进单机及长提示词打断解码吐词的时延毛刺 |
| | 同交换机拓扑聚拢与双网注入 | 联动[`Volcano`](https://github.com/volcano-sh/volcano) `subGroup`成组调度、`HyperNode`同叶交换机亲和与[`Multus`](https://github.com/k8snetworkplumbingwg/multus-cni) `RDMA`参数网注入，保障毫秒级`KV`传输 | |
| **潮汐与复合弹性伸缩**<br/>（`autoscaler`） | 分时段潮汐容量护栏预热 | 按业务早晚峰时刻表动态调节`[minGroups, maxGroups]`上下限，高峰前提前预热扩容、夜间释放混部池卡给训练 | 破解原生`GPU`利用率`HPA`失真与滞后难题，兼顾早高峰零排队与夜间零空烧 |
| | 排队深度与`KV`水位联合扩缩 | 基于[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)采集的等待请求队列与`KV Cache`显存占用率取`MAX`触发快速扩容，长窗口防抖平滑缩容 | |
| | 混部池优先排空与优雅下线 | 缩容时结合`pod-deletion-cost`优先摘除混部池空闲副本，配合`preStop`排水钩子等待在途`SSE`长连接自然吐完 | |
| **发布治理与在线自愈**<br/>（`release-ops`） | 组级原子滚动升级与秒级回滚 | 以完整`ServingGroup`为最小批次执行蓝绿或金丝雀替换，新组通过真实前向预热探针（`readinessProbe`）后才切流 | 确保生产模型版本迭代与底层硬件闪断期间客户端零`502`报错、零半截断流 |
| | 引擎卡死检测与异常副本隔离 | 监控解码步进心跳与硬件`Xid`告警，对陷入`NCCL`通信死锁的副本组整组摘流重建并封锁故障宿主机 | |
| **在线压测与容量标定**<br/>（`benchmark`） | 阶梯并发压测与`Goodput`寻优 | 内置[`vllm bench serve`](https://docs.vllm.ai/en/latest/cli/bench/serve/) / [`AIPerf`](https://github.com/ai-dynamo/aiperf)自动化阶梯扫描任务，绘出满足`TTFT / TPOT SLA`红线的最大并发拐点报告 | 用真实压测数据替代拍脑袋配卡，为网关限流阈值与`FinOps`成本核算提供基线 |

在大仓控制面具体实现上，同样遵循高性价比的**控制面`SharedInformer`编排基线**——无需重复编写自定义推理`Operator`或额外叠加容器内运行时框架，**集群编排层统一采用`Kthena v1.1.0`联动`Volcano v1.15+`保障多机与多角色成组拓扑及滚动升级，副本状态由控制面`DynamicSharedInformer`与`SlimPodInformer`实时汇聚，容器运行时层直接运行原生集成`NIXL / Mooncake`高速`KV`连接器的`vLLM`或`SGLang`推理引擎**。

## 潮汐与多信号复合弹性伸缩设计

![潮汐护栏与队列及KV多信号复合弹性伸缩设计：原生GPU HPA失灵剖析、30秒复合控制引擎、昼夜潮汐预热曲线与非对称快扩慢缩腾退](https://johng.cn/assets/images/image-3-3155f3b11b443409c60e0ef4adf8b712.webp)

为什么在线推理绝不能直接套用`Kubernetes`原生的`CPU / GPU`利用率`HPA`？原因有二：其一，开启连续批处理与自旋轮询后，即便只有少量请求，`GPU`利用率也常虚高显示，而当显存`KV Cache`已被长文本塞满至`95%`开始频繁触发重计算抢占（`Preemption`）时，算力利用率反而下跌；其二，大模型冷启动加载数十`GB`权重与捕获`CUDA Graph`通常需要`60 ~ 180`秒，纯被动滞后扩容根本赶不上早高峰流量洪峰。

因此，平台`inference`模块基于[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)实时汇聚的推理引擎负载信号（替代基于[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter) `v4.x`裸算力利用率的粗放`HPA`），构建了**“分时段潮汐容量护栏 + 实时并发队列深度与`KV Cache`水位联合驱动 + 混部池优先安全缩容”**复合弹性控制器：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 28, "rankSpacing": 48, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Signals ["<span style='white-space:nowrap'><b>① 双源复合伸缩输入信号</b></span>"]
        direction LR
        Cron["<b>分时段潮汐护栏表</b><br/>白昼 [4, 16] · 夜间 [2, 6]<br/>早高峰前 15 分钟提前预热抬升下限"]
        Metrics["<b>VictoriaMetrics 实时双核心信号</b><br/>num_requests_waiting（排队积压）<br/>gpu_cache_usage_perc（KV 显存水位）"]
        Cron ~~~ Metrics
    end

    subgraph Engine ["<span style='white-space:nowrap'><b>② 平台复合弹性决策中枢</b></span>"]
        direction LR
        Calc["<b>平台复合弹性决策器（master_only 30s 控制环）</b><br/>融合潮汐上下限护栏与实时排队 / KV 水位信号执行平滑扩缩"]
    end

    subgraph Actions ["<span style='white-space:nowrap'><b>③ 差异化弹性执行动作</b></span>"]
        direction LR
        ScaleUp["<b>弹性扩容动作</b><br/>突破任一水位且 ≤ maxGroups<br/>调增 Kthena ModelServing 副本组数"]
        Drain["<b>错峰缩容与混部归还</b><br/>连续 10 分钟双低谷且 ≥ minGroups<br/>负向 pod-deletion-cost 优先释放空闲副本给训练"]
        ScaleUp ~~~ Drain
    end

    Signals ==>|"<span style='white-space:nowrap'>定时护栏 + 实时水位汇总</span>"| Engine
    Engine ==>|"<span style='white-space:nowrap'>输出目标副本数与优先摘除策略</span>"| Actions

    classDef sig fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef mid fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef up fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef down fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class Cron,Metrics sig;
    class Calc mid;
    class ScaleUp up;
    class Drain down;

    style Signals fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Engine fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style Actions fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

核心控制要点包括：
1. **分时段动态夹逼`[minGroups, maxGroups]`**：衔接[在线推理与离线训练潮汐调度治理](https://johng.cn/ai/thousand-gpu-cluster/tidal-scheduling-governance-autoscaler-and-scale-down-control)设计，在白昼业务高峰到来前主动抬高保底副本数完成预热，夜间低谷下调上限把潮汐混部池算力让渡给离线训练任务。
2. **等待队列与`KV`显存水位“或（`MAX`）触发”扩容**：只要单实例平均等待请求数超阈值（预示`TTFT`即将劣化）**或**`KV Cache`占用率突破`82%`（预示即将发生显存换出抢占导致`ITL`毛刺），立即按最大期望比例快速扩容。
3. **非对称防抖冷却与安全缩容保护**：扩容冷却窗口设为极短的`45`秒以快速扛峰，缩容稳定观察窗口设为`600`秒防止反复震荡；缩容前优先将落入弹性混部池（`hybrid`）且在途流式连接最少的实例置为低`controller.kubernetes.io/pod-deletion-cost`，待网关排空后再优雅回收。

## 多机编排与弹性控制器参考实现

### Ubuntu 26.04环境Kthena分离式无状态推理清单

在已安装`Kthena v1.1.0`与`Volcano v1.15+`的`Ubuntu 26.04 LTS`推理集群中，下发一套**`1`个双卡`Prefill`节点配`1`个四卡`Decode`节点（`1P1D`）**、从`XSKY XEOS`拉取至节点本地`NVMe CAS`缓存无状态加载且强制聚拢于同一叶交换机的`ModelServing`参考配置如下：

```yaml
# kthena-pd-disagg-serving.yaml —— 无共享网盘挂载、同交换机拓扑聚拢的 Kthena v1.1.0 1P1D 分离式推理清单
apiVersion: workload.serving.volcano.sh/v1alpha1
kind: ModelServing
metadata:
  name: deepseek-r1-distill-70b-pd
  namespace: ws-infer-prod
spec:
  replicas: 2 # 部署 2 组独立的 1P1D 完整服务单元 (ServingGroup)
  schedulerName: volcano
  gangPolicy:
    minRoleReplicas:
      prefill: 1
      decode: 1
  # 强制将同一 ServingGroup 内的 Prefill 与 Decode 聚拢于同一叶交换机下，保障 NIXL RDMA KV 传输线速
  networkTopology:
    groupPolicy:
      mode: hard
      highestTierAllowed: 1
  template:
    roles:
      - name: prefill
        replicas: 1
        entryTemplate:
          metadata:
            annotations:
              k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0"
          spec:
            volumes:
              - name: dshm
                emptyDir: { medium: Memory, sizeLimit: 32Gi }
              - name: local-model-cache
                hostPath: { path: /var/lib/ai-platform/model-cache, type: DirectoryOrCreate }
            initContainers:
              - name: model-fetcher
                image: harbor.ai.internal/platform/model-fetcher:1.4-ubuntu26.04
                args: ["--artifact-uri=s3://ai-artifacts/cas/models/ds-70b-fp8@sha256:7a1e...", "--cache-root=/cache"]
                volumeMounts: [{ name: local-model-cache, mountPath: /cache }]
            containers:
              - name: prefill-engine
                image: harbor.ai.internal/infer/vllm-openai:ubuntu26.04
                args:
                  - "vllm serve /models/ds-70b-fp8@sha256:7a1e... --tensor-parallel-size 2 --kv-transfer-config '{\"kv_connector\":\"NixlConnector\",\"kv_role\":\"kv_producer\"}'"
                resources:
                  requests: { cpu: "16", memory: "96Gi", nvidia.com/gpu: "2", rdma/rdma_hca: "1" }
                  limits:   { cpu: "16", memory: "96Gi", nvidia.com/gpu: "2", rdma/rdma_hca: "1" }
                volumeMounts:
                  - { name: dshm, mountPath: /dev/shm }
                  - { name: local-model-cache, mountPath: /models, readOnly: true }
      - name: decode
        replicas: 1
        entryTemplate:
          metadata:
            annotations:
              k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0"
          spec:
            volumes:
              - name: dshm
                emptyDir: { medium: Memory, sizeLimit: 32Gi }
              - name: local-model-cache
                hostPath: { path: /var/lib/ai-platform/model-cache, type: DirectoryOrCreate }
            initContainers:
              - name: model-fetcher
                image: harbor.ai.internal/platform/model-fetcher:1.4-ubuntu26.04
                args: ["--artifact-uri=s3://ai-artifacts/cas/models/ds-70b-fp8@sha256:7a1e...", "--cache-root=/cache"]
                volumeMounts: [{ name: local-model-cache, mountPath: /cache }]
            containers:
              - name: decode-engine
                image: harbor.ai.internal/infer/vllm-openai:ubuntu26.04
                args:
                  - "vllm serve /models/ds-70b-fp8@sha256:7a1e... --tensor-parallel-size 4 --kv-transfer-config '{\"kv_connector\":\"NixlConnector\",\"kv_role\":\"kv_consumer\"}'"
                resources:
                  requests: { cpu: "32", memory: "160Gi", nvidia.com/gpu: "4", rdma/rdma_hca: "1" }
                  limits:   { cpu: "32", memory: "160Gi", nvidia.com/gpu: "4", rdma/rdma_hca: "1" }
                volumeMounts:
                  - { name: dshm, mountPath: /dev/shm }
                  - { name: local-model-cache, mountPath: /models, readOnly: true }
```

### 潮汐与缓存水位复合弹性计算参考代码

下面给出大仓`apps/backend/internal/service/inference`模块中，综合分时段潮汐边界、排队队列深度与`KV Cache`显存水位计算目标`ServingGroup`副本数的**核心`Go`参考代码**：

```go
// apps/backend/internal/service/inference/autoscaler_ref.go —— 融合潮汐护栏、排队深度与 KV 水位的弹性决策核心参考示例
package inference

import (
	"math"
	"time"
)

type TidalWindow struct {
	MinGroups int32 // 当前时段保底副本组数（早高峰前自动抬升完成预热）
	MaxGroups int32 // 当前时段最高扩容上限（夜间下调以腾退混部池算力）
}

type RuntimeSignals struct {
	CurrentGroups     int32
	AvgWaitingReqs    float64 // VictoriaMetrics 聚合的单组平均排队等待请求数，目标阈值如 8.0
	AvgKVCachePercent float64 // VictoriaMetrics 聚合的单组平均 KV Cache 显存占用率 (0.0~1.0)，警戒水位如 0.82
	LastScaleUpAt     time.Time
	LowLoadSince      time.Time // 连续处于缩容低水位的起始时间
}

const (
	targetWaitingReqs = 8.0
	targetKVUsage     = 0.82
	scaleUpCooldown   = 45 * time.Second
	scaleDownWindow   = 10 * time.Minute
)

// ComputeDesiredGroups 结合分时段潮汐护栏与双核心实时负载信号输出目标副本组数
func ComputeDesiredGroups(now time.Time, win TidalWindow, sig RuntimeSignals) int32 {
	if sig.CurrentGroups <= 0 {
		return win.MinGroups
	}
	// 1. 分别计算等待队列与 KV 缓存压力比，取最大值防止任一维度率先打爆 SLO
	qRatio := sig.AvgWaitingReqs / targetWaitingReqs
	kvRatio := sig.AvgKVCachePercent / targetKVUsage
	pressure := math.Max(qRatio, kvRatio)

	rawDesired := int32(math.Ceil(float64(sig.CurrentGroups) * pressure))
	desired := sig.CurrentGroups

	switch {
	case rawDesired > sig.CurrentGroups:
		// 扩容分支：突破阈值且已度过 45s 短冷却窗口时立即放大（单次最多翻倍防过冲）
		if now.Sub(sig.LastScaleUpAt) >= scaleUpCooldown {
			desired = min(rawDesired, sig.CurrentGroups*2)
		}
	case rawDesired < sig.CurrentGroups:
		// 缩容分支：必须连续 10 分钟稳定低于安全水位才允许平稳阶梯回收
		if !sig.LowLoadSince.IsZero() && now.Sub(sig.LowLoadSince) >= scaleDownWindow {
			desired = max(rawDesired, sig.CurrentGroups-1)
		}
	}

	// 2. 最终强制夹逼在当前分时段潮汐护栏 [MinGroups, MaxGroups] 区间内
	return max(win.MinGroups, min(win.MaxGroups, desired))
}
```

## 总结

设计分离式与多机分布式推理系统，核心在于将单节点无状态服务平滑演进为“拓扑内聚、阶段解耦、感知业务语义弹性伸缩”的高可用推理集群：

1. **以`PD`分离与高速`RDMA`直传破解时延吞吐悖论**：将算力密集型`Prefill`与访存密集型`Decode`拆分至独立无状态池，依托[`NIXL`](https://github.com/ai-dynamo/nixl) / [`Mooncake`](https://github.com/kvcache-ai/Mooncake)经机内高速互联或跨机`GPUDirect RDMA`移交`KV Cache`，彻底消灭长提示词对吐词平滑度的抢占毛刺。
2. **统一收敛于[`Kthena`](https://github.com/volcano-sh/kthena) `v1.1.0` + [`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang)无状态分离推理栈**：利用`Kthena v1.1.0`三级角色模型联动[`Volcano`](https://github.com/volcano-sh/volcano) `v1.15+ subGroup`成组调度与`HyperNode`同叶交换机约束管住多机生命周期，容器内直接驱动原生集成`NIXL / Mooncake`连接器的`vLLM`与`SGLang`引擎。
3. **摒弃裸算力利用率`HPA`，落地潮汐加[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)双信号复合伸缩**：以分时段`[minGroups, maxGroups]`护栏前置预热并协同昼夜潮汐让渡算力，基于`VictoriaMetrics`汇聚的排队等待数与`KV Cache`显存占用率双信号驱动快扩慢缩，守住在线推理尾延迟`SLO`。

## 参考资料

- [DistServe: Disaggregating Prefill and Decoding for Goodput-Optimized Large Language Model Serving](https://arxiv.org/abs/2401.09670)
- [NVIDIA Dynamo: Datacenter-Scale Distributed LLM Inference Framework](https://github.com/ai-dynamo/dynamo)
- [NVIDIA NIXL: High-Performance Point-to-Point Inference Transfer Library](https://github.com/ai-dynamo/nixl)
- [Mooncake: Distributed KV Cache Storage and Transfer Engine](https://github.com/kvcache-ai/Mooncake)
- [LMCache: AI-Native Distributed KV Cache Management Layer](https://github.com/LMCache/LMCache)
- [CNCF Volcano Kthena: Kubernetes-Native LLM Disaggregated & Multi-Node Serving](https://github.com/volcano-sh/kthena)
- [Kubernetes SIGs LeaderWorkerSet (LWS): Atomic Multi-Node Inference Workloads](https://github.com/kubernetes-sigs/lws)
- [vLLM AIBrix: Cloud-Native Control Plane for Enterprise vLLM Serving](https://github.com/vllm-project/aibrix)
- [KServe: Standardized Serverless & Generative AI Inference Platform on Kubernetes](https://github.com/kserve/kserve)
