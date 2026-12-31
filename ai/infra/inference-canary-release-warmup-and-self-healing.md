---
title: "68 | 在线推理灰度发布与假死自愈：ServingGroup原子升级、前向预热与熔断闭环"
url: "https://johng.cn/ai/infra/inference-canary-release-warmup-and-self-healing"
markdown_url: "https://johng.cn/ai/infra/inference-canary-release-warmup-and-self-healing.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-14"
updated: "2026-11-19"
description: "单Pod滚动发版会撕裂跨机与PD分离通信组，端口就绪也不等于计算图已热，而/health返200常掩盖底层GPU步进死锁假活。设计ServingGroup原子灰度与分层前向预热探针，并落地双Token假死判定与防雪崩熔断自愈闭环。"
keywords: ["千卡集群实战", "在线推理灰度发布", "ServingGroup原子升级", "组级金丝雀灰度", "前向预热就绪探针", "startupProbe隔离", "readinessProbe防雪崩", "引擎步进假死检测", "双Token推进计数", "假死自愈防雪崩熔断", "异常副本组摘流", "NVIDIA Xid故障隔离", "DCGM Exporter", "Node Problem Detector", "Kthena发布治理", "Ubuntu 26.04实战"]
---

# 68 | 在线推理灰度发布与假死自愈：ServingGroup原子升级、前向预热与熔断闭环

## 在线发版与假活死锁痛点及治理边界

![ServingGroup 1P1D组级原子金丝雀升级与16-Token真实前向推理预热探针、45秒解码步进停滞假死自愈及两阶段在途SSE归零优雅排水流程](https://johng.cn/assets/images/image-1-f32a03fcd438c7fca0e8c4cf8f256191.webp)

在上一篇[在线推理弹性伸缩与无损缩容](https://johng.cn/ai/infra/inference-autoscaling-and-sse-graceful-draining)打通了昼夜潮汐双水位扩缩与两阶段`SSE`归零优雅排水之后，在线推理池已经能随流量波峰波谷丝滑伸缩。然而，一旦进入高频模型版本迭代与长周期`7×24`无人值守运行，平台控制面（大仓`apps/backend/internal/service/inference/release-ops`模块）立刻会撞上两类比流量波动更隐蔽的高危生产事故：

- **单`Pod`滚动更新撕裂`PD`分离通信组，切流首包又撞上冷图长尾**：对于`1P2D`（`1`个`Prefill`配`2`个`Decode`）或双机`TP=16`副本组，若沿用传统微服务逐`Pod`滚动重启，旧权重`Prefill`与新权重`Decode`混在同一组内移交`KV Cache`会当场产出乱码或引发`NCCL / NIXL`通信崩溃；即便整组拉起成功，若只看`:8000`端口连通就放行线上流量，前几条真实请求仍会被迫替全池承担`CUDA Graph`捕获、算子`JIT`编译与跨机`RDMA QP`建连的十几秒超时长尾；
- **`/health`返回`200`但底层已死锁的“假活僵尸组”黑洞吞流**：多卡张量并行或跨机`RDMA`传输中，一旦某张卡偶发底层通信挂死或显存内核卡顿，容器外层`Python FastAPI`事件循环往往仍畅通无阻并持续对`kubelet`的轻量`/health`探针返回`200 OK`，导致网关源源不断把线上请求灌进永远吐不出词的黑洞。

针对上述两类隐蔽故障，`release-ops`模块围绕“**整组原子替换 + 分层真前向预热**”与“**多维步进假死检测 + 防雪崩熔断自愈**”构建了紧密咬合的发布与自愈体系，其职责分工与上下游协同关系如下：

| 生产高危事故 | 常规微服务机制失效原因 | 控制面治理策略 | 核心联动组件与上游复用 |
| :--- | :--- | :--- | :--- |
| **发版撕裂与首包超时** | 逐`Pod`滚动破坏跨机/`PD`组一致性；端口监听不等于计算图与`RDMA`已热；周期真推理探针易高并发雪崩 | `ServingGroup`组级原子灰度 + 探针分层预热 | 依托[`Kthena`](https://github.com/volcano-sh/kthena) `ModelServing`与上游`AI`网关执行组级灰度与门禁观测，`startupProbe`一次性前向预热，旧组退场复用前篇`SSE`归零排水 |
| **假活死锁黑洞吞流** | 外层`API Server`存活仍回`/health 200`，底层`GPU Worker`已卡死；单看生成计数易误杀长`Prefill` | 双`Token`步进检测 + `Xid`分级 + 防雪崩熔断 | 联合[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)双`Token`推进计数与[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter)/[`Node Problem Detector`](https://github.com/kubernetes/node-problem-detector)硬件`Xid`事件，先过熔断器再摘流留证、按需封机并整组重建 |

## ServingGroup组级原子灰度与预热探针

![ServingGroup组级原子灰度与分层前向预热：单Pod滚动更新物理红线、双池网关与Kthena单池分区灰度对照、四维健康观测门禁及startupProbe一次性真前向预热与readinessProbe轻校验防雪崩隔离](https://johng.cn/assets/images/image-9707f97d77cd10ca4cacfd1c46ce16cd.webp)

当新微调模型版本或新版引擎镜像完成评测准入晋升`Released`后，如何把线上正在承载高并发流量的存量版本无感替换为新版本？`release-ops`以**整组原子隔离**、**一次性真前向预热**与**旧组无损排水**串联出如下端到端发布时序：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorderColor": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 24, "width": 146, "height": 52, "messageMargin": 32, "boxMargin": 12, "noteMargin": 10, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant Ctrl as 控制面 release-ops<br/>发布调谐器
    participant NewSG as 新版 ServingGroup (v2)<br/>1P + 1D 完整原子组
    participant Router as AI 网关 / EPP 路由器
    participant OldSG as 旧版 ServingGroup (v1)<br/>存量承载流量中

    Ctrl->>NewSG: 拉起完整新版 1P1D 副本组（Volcano 成组落位）
    NewSG->>NewSG: 本地 CAS 加载权重 · 捕获 CUDA Graph<br/>startupProbe 完成 16-Token 真推理预热
    NewSG-->>Ctrl: 全组 Ready 就绪上报
    Ctrl->>Router: 金丝雀灰度切流 (v1=95%, v2=5% → 25% → 100%)
    Note over Ctrl,Router: 每阶梯观测 10~15min：过门禁则晋级，触红线则秒级切回 v1=100%
    Ctrl->>Router: 放量完成后触发 OldSG 进入 Draining 优雅排水（复用前篇流程）
    OldSG-->>Ctrl: 在途 SSE 自然归零（或达 75s 上限）
    Ctrl->>OldSG: 安全销毁旧版 ServingGroup 释放显卡
```

### 组级原子升级策略与灰度观测门禁

为什么绝不能沿用传统无状态微服务的单`Pod`滚动更新来发布多机并行或`PD`分离推理服务？背后有两条不可违背的物理约束：

1. **跨版本`KV Cache`数学空间不兼容**：即便新旧两个模型共享同一基座（例如都是同一`70B`基座先后迭代出的`v3`与`v4`微调版），只要注意力层的`W_k`、`W_v`投影矩阵权重发生了微小更新，旧版`Prefill`产出的`KV`张量对于新版`Decode`的注意力头就是错位的噪声，移交后会直接输出不可读乱码；
2. **分布式通信域原子性约束**：对于跨机张量并行（`TP`）或大专家并行（`Wide EP`）副本组，任一从节点`Pod`单独重启都会导致`NCCL`通信域句柄失效，拖垮整组在途计算。

因此，发布控制器严守**以完整`ServingGroup`为最小原子替换单元**的铁律。依据集群当前可用显卡余量，生产环境采用两种互补的组级灰度落地模式：

| 组级灰度模式 | 底层编排机制 | 额外显卡余量需求 | 流量切分与回滚 | 适用业务场景 |
| :--- | :--- | :--- | :--- | :--- |
| **双池并存网关灰度** | 新建独立新版`ModelServing`池与老池并行，由前文[企业级`AI`网关流量控制与容错](https://johng.cn/ai/infra/enterprise-ai-gateway-traffic-control-resilience-and-isolation)按权重或白名单分流 | 较高（需至少多出`1`套完整金丝雀组卡位，全量前需双峰余量） | 精准按`5% → 25% → 100%`或租户白名单切流；异常时改权重**秒级零冷启动回滚** | 核心商业模型池、重大版本升级、需长时间对比线上质量与延迟 |
| **单池分区步进升级** | 复用[`Kthena`](https://github.com/volcano-sh/kthena) `ModelServing`的`rolloutStrategy`（支持`ServingGroup`级分区、`maxSurge`与`roleCoordination`步调协同） | 较低（仅需`maxSurge = 1`即`1`组额外腾挪卡位） | 逐组原地替换（每起`1`组新版本、待预热就绪后再排空下线`1`组老版本） | 显卡配额紧张、日常引擎补丁升级或配置微调 |

在双池网关灰度放量阶段（`5% → 25% → 100%`），`release-ops`在每个灰度阶梯强制执行最短`10 ~ 15`分钟观测期，并对照以下自动化健康门禁决策晋级、暂停复核或自动回滚：

| 灰度观测指标 | 自动回滚红线阈值 | 触发后动作 |
| :--- | :--- | :--- |
| **`HTTP 5xx`与流式异常中断率** | 较老版基线上升`> 0.5%`或绝对值`> 1%` | 立即将网关流量权重切回`v1 = 100%`，锁定`v2`留存现场 |
| **`TTFT P99`首字延迟劣化** | 持续`3`分钟高于老版基线`+20%`（超过`+50%`直退） | `+20% ~ +50%`暂停自动晋级并转人工复核，超`+50%`自动回滚 |
| **`ITL P99`吐词间隔劣化** | 持续`3`分钟高于老版基线`+15%` | 检查新版量化/并行配置或`NIXL`链路是否退化，超红线自动回滚 |
| **空回复与安全护栏拦截飙升** | 空回复率`> 0.3%`或异常复读拦截率翻倍 | 判定新权重存在解码退化或模板错配，秒级切回老版 |

### 真实前向预热探针设计与防雪崩隔离

在线上灰度切流与前篇弹性扩容拉起新组时，团队常会遇到一种极具迷惑性的现象：新`Pod`的`HTTP :8000`端口已经顺利通了、`/health`返回了`200`，但网关切入的前几条真实用户请求却直接卡死十几秒甚至超时报错。根源在于**“端口就绪”远不等于“推理数据面就绪”**，首条真实请求往往被迫替全池背负四类隐形初始化长尾：

1. **动态形状`CUDA Graph`补充捕获与显存页表触页**：引擎刚完成静态初始化时，部分输入长度分桶的计算图与`HBM`页表映射尚未完整热身；
2. **`Triton / FlashInfer`算子`JIT`编译**：部分自定义注意力或量化内核会在首次执行前向传播时现场触发编译缓存；
3. **跨机`PD`分离首次`NIXL RDMA QP`建连与显存注册**：在`1P1D`或`1P2D`新组内，`Prefill`与`Decode`往往在第一条实际请求到来时才真正完成跨机`RDMA`队列对（`Queue Pair`）握手与`KV`显存缓冲区注册；
4. **本地`KV`前缀系统提示词冷缓存**：高频通用系统提示词尚未加载进热缓存块。

为了彻底消除切流首包抖动，必须在流量进入前执行**真实前向推理预热（`Synthetic Forward Readiness`）**——向本组统一入口发起真实的短提示词推理（如`16 Token`输入、`max_tokens: 4`输出，并可叠加高频序列档位），确保完整走通`Prefill → NIXL KV 直传 → Decode`全链路且返回`200`后，才准许该组承接线上请求。

但在具体落地`Kubernetes`探针时，存在一个极其致命的工程陷阱，必须通过**探针分层隔离**规避：

:::warning 严禁把真实推理请求直接写进周期性`readinessProbe`
如果把发一次`16-Token`真推理的脚本直接配置成每`5 ~ 10`秒循环执行的`readinessProbe`，上线高并发一旦到来、推理队列出现正常排队，探针请求也会跟着业务请求一起在引擎队列里排队超时。`kubelet`随即会把正在满负荷干活的健康`Pod`误判为`NotReady`并从`Endpoints`中踢出，剩余`Pod`瞬间承接翻倍流量进而全部探针超时——最终演变为**全池被自家就绪探针批量误杀的级联雪崩**！
:::

正确的生产级探针分层设计如下：

- **启动阶段（`startupProbe`一次性真前向预热）**：容器刚启动、尚未接任何线上流量时，由`startupProbe`周期调用预热脚本，向本组入口发送带内部豁免头（`X-Internal-Warmup: true`）的真实短推理请求。一旦首轮真推理全部返回`200`，脚本在容器内存目录落盘就绪哨兵文件`/tmp/engine_warmed`并退出`0`；此后`startupProbe`光荣退休，整个容器生命周期内不再重复向引擎注入推理负载。
- **运行阶段（`readinessProbe`毫秒级非阻塞轻校验）**：日常就绪探针只检查两件几乎零开销的事——`/tmp/engine_warmed`哨兵文件存在且本地轻健康端点（`/health`）返回`200`，绝不抢占推理计算槽位。
- **账单与数据飞轮隔离**：网关与监控管线识别到`X-Internal-Warmup: true`内部预热请求后，自动跳过租户`Token`计费、不计入对外`SLO`延迟大盘，也不采集进`Badcase`数据飞轮；同时网关入口层必须剥离外部客户端伪造的该请求头。

## 引擎步进假死检测与自愈闭环

![引擎步进假死检测与防雪崩自愈闭环：API Server与EngineCore多进程解耦导致的假活盲区、VictoriaMetrics 45秒双Token联合步进防误判、NVIDIA Xid软硬故障三级归因及25%比例熔断与四步摘流留证重建流程](https://johng.cn/assets/images/image-1-3b3405694f51141cd6f43c5257d0cc5f.webp)

上一节为了避免周期探针在高并发下引发全池误踢雪崩，把运行期的`readinessProbe`收敛为了轻量非阻塞的`/health`检查。但这立刻引出了一道极具破坏力的隐患：**当底层多卡推理引擎真发生通信死锁、却被外层`/health 200`掩盖时，谁来兜底揪出这个“假活僵尸组”**？

在千卡规模的分布式推理集群中，最危险的故障从来不是进程直接退出（`OOMKilled`或`CrashLoopBackOff`会被`Kubernetes`秒级摘除并重建），而是表面健康、实则停摆的僵尸副本组——只要有一组`1P2D`副本陷入假活状态且未被及时摘除，网关就会按均衡策略持续将大量线上请求灌入黑洞，把局部单卡故障放大成全池大面积超时事故。

### 假活死锁根因与多维防误判检测

要根治假活，首先必须看清为什么`HTTP /health`在现代大模型推理引擎里经常失效。以[`vLLM`](https://github.com/vllm-project/vllm)与[`SGLang`](https://github.com/sgl-project/sglang)为代表的现代推理框架，为了消除`Python GIL`阻塞网络`I/O`，普遍采用**多进程异步解耦架构**：

- **外层`API Server`进程（`FastAPI / Uvicorn`异步事件循环）**：专职处理`HTTP / SSE`连接、参数校验、响应`/health`与`/metrics`，并将推理任务通过本地`ZMQ / IPC`队列投递给后端；
- **底层`EngineCore / GPU Worker`进程组**：专职调度连续批处理、`CUDA Kernel`发射、多卡`NCCL AllReduce`张量并行同步以及跨机`NIXL RDMA`传输。

当某张显卡发生底层硬件亚健康闪断、跨卡`NCCL`集合通信因单点掉包陷入无限等待、跨机`NIXL QP`挂死或底层显存内核死锁时，**底层`Worker`进程已经彻底停止吐词，但外层`API Server`事件循环依然畅通无阻**——它不仅继续对`kubelet`的`/health`秒回`200 OK`，还会持续接收新请求并塞进后端队列，让用户端死等直至超时。

既然外层健康接口不可信，自愈巡检器就必须盯紧引擎最无法造假的**真实产出进度（`Step Progression`）**，通过[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)采集`vLLM`与`SGLang`统一暴露的双`Token`推进计数（`prompt_tokens_total`与`generation_tokens_total`）及活跃请求数。这里存在一个关键的防误判精度陷阱：**绝不能只看单一的`generation_tokens_total`增量**！原因有二：

1. **超长上下文合法慢`Prefill`误判**：当某组只承接着一条`64K ~ 128K`超长提示词请求时，单次完整`Prefill`计算可能耗时`20 ~ 35`秒；在此期间活跃请求数`> 0`而`generation_tokens_total`尚未开始增长，单看生成计数极易把正常重载推理当成死锁误杀。
2. **`PD`分离下`Prefill`角色的指标特性**：在`1P2D`分离架构中，`Prefill`实例专司读提示词和产首字，主要推进`prompt_tokens_total`而非持续输出大量`generation_tokens_total`。

因此，`release-ops`巡检器每`15`秒拉取各组快照，执行**“双`Token`联合步进检测 + 硬件`Xid`分级”**的多维复合判定：

- **软步进停滞判定**：在`ServingGroup`（或分角色）维度核验——若当前存在活跃推理任务（`activeRequests > 0`），但**连续`3`个采样周期（累计`45`秒）内，`delta(prompt_tokens_total) + delta(generation_tokens_total) == 0`**（在`Decode`专用池中则单独要求`delta(generation_tokens_total) == 0`），即可排除正常长`Prefill`与低谷空闲两种干扰，高置信度判定该组引擎步进已死锁；
- **硬故障信号联合分级**：并行订阅宿主机[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter)与[`Node Problem Detector`](https://github.com/kubernetes/node-problem-detector)上报的[`NVIDIA Xid`](https://docs.nvidia.com/deploy/xid-errors/)内核事件，区分“仅需软件重建”与“必须封锁物理节点”，避免盲目封机或放任坏卡继续害人：

| 故障信号类型 | 典型代表与官方语义 | 是否真死锁/危及宿主 | 平台自愈分级动作 |
| :--- | :--- | :--- | :--- |
| **纯软步进停滞** | 活跃请求`> 0`且连续`45s`双`Token`增量为`0`，无硬件`Xid` | 软件通信死锁（如`NCCL / NIXL`挂起） | 摘流隔离 → 采集现场堆栈日志 → 整组原子重建，**不封锁宿主机** |
| **可隔离内存错** | `Xid 94`（已隔离内存错误）、单次`Xid 63`（`ECC`页退化记录） | 驱动已将坏页隔离于单进程内 | 立即摘流并重建受影响`ServingGroup`；宿主机记入观察窗口，短时频发再升级封锁 |
| **致命硬件与总线故障** | `Xid 48`（不可纠正双比特`ECC`）、`Xid 64`（行重映射失败）、`Xid 79`（`GPU`掉出`PCIe`总线）、`Xid 95`（未隔离内存错误） | 物理显存或总线状态已不可信 | **秒级摘流 + 宿主机`Cordon`与污点隔离 + 触发硬件报修工单**，替补组强制调度至健康节点 |

### 假死四步自愈闭环与防雪崩熔断

识别出异常组后，最忌讳的做法是“检测到异常立刻无脑`delete pod`”——那既会瞬间毁掉排障现场，又可能在监控抖动或共性缺陷爆发时引发全池自杀。生产级自愈器必须严格按以下**四步闭环状态机**运行：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 24, "rankSpacing": 42, "padding": 14}}}%%
flowchart TB
    Detect["<b>① 15s 步进巡检与 Xid 监听</b><br/>activeReqs > 0 且连续 45s 双 Token 零增量<br/>或宿主机上报致命 GPU Xid"]
    Breaker{"<b>防雪崩熔断预检</b><br/>5min 内异常组占比 ≥ 25%<br/>且异常组数 ≥ 2？"}
    Freeze["<b>熔断冻结并升级告警</b><br/>判定为共性网络/监控/版本故障<br/>停止自动摘流，转人工应急接管"]
    Isolate["<b>② 秒级摘流与 30s 现场取证</b><br/>打标签 traffic-isolated=true 退出路由<br/>异步抓取堆栈、nvidia-smi 与 NCCL 日志"]
    CheckHW{"<b>③ 软硬故障归因</b><br/>是否伴生致命 Xid<br/>（48 / 64失败 / 79 / 95）？"}
    Cordon["<b>封锁故障物理节点</b><br/>执行 Cordon + 硬件污点<br/>提报硬件巡检与换卡工单"]
    Rebuild["<b>④ 整组原子替补重建</b><br/>在健康节点拉起完整新 ServingGroup<br/>通过 startupProbe 真实预热后销毁故障组"]

    Detect ==> Breaker
    Breaker ==>|"是（触发熔断）"| Freeze
    Breaker ==>|"否（局部孤立故障）"| Isolate
    Isolate ==> CheckHW
    CheckHW ==>|"是（硬件受损）"| Cordon
    Cordon ==> Rebuild
    CheckHW ==>|"否（软件死锁）"| Rebuild

    classDef norm fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef gate fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#78350F;
    classDef danger fill:#FEF2F2,stroke:#DC2626,stroke-width:1.5px,color:#991B1B;
    classDef ok fill:#F0FDFA,stroke:#0D9488,stroke-width:1.5px,color:#115E59;
    class Detect,Isolate norm;
    class Breaker,CheckHW gate;
    class Freeze,Cordon danger;
    class Rebuild ok;
```

整套闭环落地包含四项关键工程守则：

1. **先过防雪崩熔断器，再动手止损**：如果在`5`分钟滑动窗口内，触发假死或隔离的`ServingGroup`比例达到或超过池总量的`25%`（且至少涉及`2`个以上独立副本组），说明极大概率不是单卡偶发故障，而是`VictoriaMetrics`指标延迟、集群骨干网抖动或新上线模型存在共性死锁缺陷。此时熔断器立即合闸，停止一切自动摘流与重建并拉响最高级人工告警，避免自愈程序把整个线上服务池拆成空壳。
2. **秒级摘流隔离与`30`秒现场留证**：确认是局部孤立故障后，第一时间遵循前文[企业级`AI`网关流量控制与容错](https://johng.cn/ai/infra/enterprise-ai-gateway-traffic-control-resilience-and-isolation)确立的全链路摘流契约，向目标组写入平台自定义的故障摘流隔离标签`platform.ai/traffic-isolated: "true"`（一方面供上游`AI`网关与`EPP`选点器执行绝对红线过滤、同时阻止前篇弹性缩容模块在流量反弹时将其“原地复活”，另一方面同步将正向路由选择标签`serving.platform.ai/traffic-ready`翻为`"false"`，驱动`EndpointSlice`毫秒级摘除端点停止派发新流量止损）；但在真正销毁容器前保留`30`秒静默取证窗，由伴生采集任务将`nvidia-smi`、进程堆栈、引擎日志尾部与宿主机`dmesg`归档至对象存储，确保事后研发能够精准复盘死锁根因。
3. **硬件归因联动节点隔离**：若关联到致命`GPU Xid`，在发起重建前必须先完成故障节点`Cordon`与不可调度污点标记，防止调度器刚删掉故障组又把替补组重新放回同一台坏机器形成无限重启死循环。
4. **整组原子替补重建复用前向预热**：当集群仍有富裕卡位时优先在健康节点拉起完整替补`ServingGroup`，经本篇同一套`startupProbe`真实前向预热就绪接流后再销毁故障隔离组；若集群满载无余卡，则直接释放已摘流的故障组立即触发原位等额重建。

## 灰度发布、预热探针与自愈实战落地

### 分层前向预热探针YAML配置

下面给出在`Ubuntu 26.04 LTS`集群中，可直接嵌入`Kthena ModelServing`（或单机无状态`Deployment`）`PodTemplate`的生产级**分层真实前向预热探针**核心清单片段（容器优雅停机与`PDB`护栏配置见上一篇）：

```yaml
# PodTemplate 分层探针核心片段：startupProbe 一次性 16-Token 真推理预热 + readinessProbe 毫秒级轻校验
spec:
  containers:
    - name: inference-engine
      image: vllm/vllm-openai:v0.11.0
      command:
        - /bin/sh
        - -c
        - |
          rm -f /tmp/engine_warmed
          exec vllm serve /models/deepseek-r1-distill-70b \
            --host 0.0.0.0 --port 8000 \
            --served-model-name deepseek-r1-distill-70b \
            --max-model-len 32768
      ports:
        - name: http
          containerPort: 8000
      # 启动阶段一次性真实前向预热：跑通 16-Token 真推理并落盘哨兵，此后不再重复消耗算力
      startupProbe:
        exec:
          command:
            - /bin/sh
            - -c
            - |
              set -e
              test -f /tmp/engine_warmed && exit 0
              curl -fsS --max-time 25 -X POST http://127.0.0.1:8000/v1/completions \
                -H "Content-Type: application/json" \
                -H "X-Internal-Warmup: true" \
                -d '{"model":"deepseek-r1-distill-70b","prompt":"Summarize distributed inference warmup in one sentence.","max_tokens":4,"temperature":0}' \
                | grep -q '"choices"'
              touch /tmp/engine_warmed
        initialDelaySeconds: 20
        periodSeconds: 10
        timeoutSeconds: 30
        failureThreshold: 36 # 最长容忍 6 分钟大权重冷加载与 CUDA Graph 捕获
      # 运行阶段退化为毫秒级非阻塞轻校验，避免高并发排队时探针超时引发全池误踢雪崩
      readinessProbe:
        exec:
          command:
            - /bin/sh
            - -c
            - "test -f /tmp/engine_warmed && curl -fsS --max-time 2 http://127.0.0.1:8000/health >/dev/null"
        periodSeconds: 5
        timeoutSeconds: 3
        failureThreshold: 2
```

落地上述分层探针清单时需重点核对三处细节：
- **`PD`分离场景下的预热目标地址**：若部署于`Kthena 1P1D / 1P2D`分离组，预热请求应发往本组入口（或协调器地址），确保连同`Prefill → NIXL RDMA → Decode`的跨机`QP`建连与显存注册一次性热透；
- **严格隔离启动超时预算与运行校验开销**：`startupProbe`预留`6`分钟覆盖百`GB`权重加载、算子`JIT`与`CUDA Graph`捕获，`readinessProbe`每次`2s`超时仅查本地文件与轻端点，绝不触碰推理队列；
- **内部豁免头清洗**：网关入口层强制剥离外部客户端伪造的`X-Internal-Warmup`请求头，仅允许集群内预热探针生效，防止绕过计费与限流。

### 灰度门禁、假死判定与熔断Go参考代码

下面给出大仓`apps/backend/internal/service/inference/release_healing_ref.go`的核心`Go`参考实现，将**灰度阶梯自动健康门禁裁决**、**双`Token`联合步进假死防误判识别**与**自愈防雪崩熔断器**收口为清晰的无副作用纯决策函数：

```go
// apps/backend/internal/service/inference/release_healing_ref.go
// 金丝雀灰度自动门禁裁决、双 Token 联合假死防误判识别与自愈防雪崩熔断器参考实现
package inference

const (
	maxHealingTripRatio  = 0.25 // 5 分钟内异常组占比达 25% 且 >= 2 组时熔断自动摘流
	minHealingTripGroups = 2
)

type CanaryDecision string

const (
	CanaryPromote  CanaryDecision = "PROMOTE"  // 观测指标达标，放行进入下一灰度阶梯
	CanaryHold     CanaryDecision = "HOLD"     // 指标出现中度劣化，暂停自动放量转人工复核
	CanaryRollback CanaryDecision = "ROLLBACK" // 触发红线，立即将网关流量切回 v1=100%
)

type CanaryMetrics struct {
	BaseErrorRate  float64 // 老版基线 5xx/断流错误率，如 0.002 (0.2%)
	NewErrorRate   float64 // 新版金丝雀错误率
	BaseTTFTP99Ms  float64 // 老版基线 TTFT P99 (ms)
	NewTTFTP99Ms   float64 // 新版 TTFT P99 (ms)
	BaseITLP99Ms   float64 // 老版基线 ITL P99 (ms)
	NewITLP99Ms    float64 // 新版 ITL P99 (ms)
	NewEmptyRate   float64 // 新版空回复率
	BaseGuardRate  float64 // 老版护栏/异常复读拦截率
	NewGuardRate   float64 // 新版护栏/异常复读拦截率
}

// EvaluateCanaryGate 在每个灰度观察窗结束时裁决晋级、暂停人工复核或秒级自动回滚
func EvaluateCanaryGate(m CanaryMetrics) CanaryDecision {
	// 强红线：错误率飙升、空回复超标、护栏拦截翻倍、ITL 劣化超 15% 或 TTFT 劣化超 50%，直接自动回滚
	if m.NewErrorRate > 0.01 || (m.NewErrorRate-m.BaseErrorRate) > 0.005 {
		return CanaryRollback
	}
	if m.NewEmptyRate > 0.003 || (m.BaseGuardRate > 0 && m.NewGuardRate >= m.BaseGuardRate*2.0) {
		return CanaryRollback
	}
	if m.BaseITLP99Ms > 0 && m.NewITLP99Ms > m.BaseITLP99Ms*1.15 {
		return CanaryRollback
	}
	if m.BaseTTFTP99Ms > 0 && m.NewTTFTP99Ms > m.BaseTTFTP99Ms*1.50 {
		return CanaryRollback
	}
	// 中度预警线：TTFT 劣化位于 +20% ~ +50% 区间，暂停自动放量等待研发复核
	if m.BaseTTFTP99Ms > 0 && m.NewTTFTP99Ms > m.BaseTTFTP99Ms*1.20 {
		return CanaryHold
	}
	return CanaryPromote
}

type GroupHealthSnapshot struct {
	GroupID            string
	DecodeOnlyRole     bool  // 是否为 PD 分离下的 Decode 专用池
	ActiveSSERequests  int   // 当前在途运行请求数 (num_requests_running)
	PromptTokenDelta45 int64 // 过去 45 秒内累计新处理提示词 Token 增量（防超长 Prefill 误判）
	GenTokenDelta45    int64 // 过去 45 秒内累计新吐出生成 Token 增量
	FatalHardwareXid   bool  // 组内节点是否上报致命 Xid（48 / 64失败 / 79 / 95）
}

// IsGroupStalledOrFaulty 多维防误判识别假活僵尸组：联合双 Token 推进增量与致命 Xid 信号
func IsGroupStalledOrFaulty(g GroupHealthSnapshot) (stalled bool, needNodeCordon bool) {
	if g.FatalHardwareXid {
		return true, true
	}
	if g.ActiveSSERequests <= 0 {
		return false, false
	}
	// Decode 专用池盯紧生成词步进；一体化或 Prefill 侧要求双 Token 增量同时归零才判死锁
	if g.DecodeOnlyRole {
		return g.GenTokenDelta45 == 0, false
	}
	return g.PromptTokenDelta45 == 0 && g.GenTokenDelta45 == 0, false
}

// ShouldTripHealingBreaker 自愈防雪崩熔断器：短时大面积触发假死时冻结自动摘流转人工介入
func ShouldTripHealingBreaker(totalGroups, recentFaultyGroups int) bool {
	if totalGroups <= 0 || recentFaultyGroups < minHealingTripGroups {
		return false
	}
	return float64(recentFaultyGroups)/float64(totalGroups) >= maxHealingTripRatio
}
```

### Ubuntu 26.04发版与自愈演练验收

在`Ubuntu 26.04 LTS`运维终端中，建议每次上线新核心模型版本或调整假死自愈阈值后，通过`platform-cli`与`kubectl`执行三步发版与自愈验收：

```bash
# 1. 按完整 ServingGroup 粒度触发新 Released 模型版本无损金丝雀替换（自动执行前向预热、门禁观测与旧组 SSE 优雅排水）
platform-cli infer rollout deepseek-r1-distill-70b-pd \
  --to-model-version model-ds70b-v4-released \
  --canary-steps "5,25,100" --observe-window 15m

# 2. 核验新版组 Pod 是否已完成真实前向预热（/tmp/engine_warmed 哨兵已落盘且 Ready 态稳定）
kubectl exec -n ai-inference deploy/deepseek-r1-distill-70b-pd -- ls -l /tmp/engine_warmed

# 3. 核查控制面步进假死巡检状态、近期摘流隔离记录与 25% 防雪崩熔断器健康状态
platform-cli infer healing-status deepseek-r1-distill-70b-pd --show-breaker --show-isolated
```

## 总结

在线推理灰度发布、分层预热探针与假死自愈闭环，补齐了大模型服务`7×24`高可用防线的最后一块拼图：

1. **坚持`ServingGroup`组级原子灰度与自动观测门禁**：杜绝单`Pod`更新撕裂跨机`TP`或`PD`分离通信组，按显卡余量灵活选用双池网关灰度或`Kthena`单池分区步进，并在每个放量阶梯以错误率、`TTFT / ITL`与空回复红线守护秒级回滚能力，旧组退场无缝衔接前篇的`SSE`无损排水。
2. **落地“`startupProbe`一次性真前向预热 + `readinessProbe`轻量非阻塞校验”分层隔离**：既在接流前把`CUDA Graph`、算子`JIT`与跨机`RDMA QP`彻底热透消除首包超时，又严防周期真推理探针在高并发排队期引发全池误踢雪崩。
3. **建立多维防误判假死自愈与防雪崩熔断闭环**：联合提示词与生成双`Token`推进计数揪出“`/health`返`200`但底层已死锁”的僵尸组并避开超长`Prefill`误判；按软硬`Xid`分级执行摘流留证、节点封锁与整组替补重建，并用比例熔断器防止共性故障把服务池拆空。

至此，平台不仅建成了南北向安全可计量的企业级流式`AI`网关，也在集群内部拥有了一座纯无状态、支持跨机`PD`分离、能随潮汐与负载无损扩缩、安全发版并自动自愈的高弹性推理服务池。然而，当请求顺利穿过网关鉴权与配额预冻后，决定全局延迟与算力性价比最关键的两跳路由尚未闭合：**“在目标模型池的十几个无状态副本中，究竟哪一个健康`Pod`显存里正揣着热乎的前缀`KV Cache`且队列不拥堵？面对异构大小模型与隐私红线，又该如何把简单任务分流给轻量高速池、复杂难题派往旗舰推理池？”**接下来两篇我们将依次拆解**`KVCache`感知前缀亲和路由**与**混合模型语义路由**。

## 参考资料

- [CNCF Volcano Kthena: ModelServing Rollout Strategy & Multi-Node Serving](https://github.com/volcano-sh/kthena)
- [vLLM Official Documentation: Production Metrics Design & Monitoring](https://docs.vllm.ai/en/latest/design/metrics/)
- [SGLang Official Repository: OpenAI-Compatible Serving & Prometheus Metrics](https://github.com/sgl-project/sglang)
- [VictoriaMetrics Official Documentation: High-Availability Metrics Aggregation](https://docs.victoriametrics.com/)
- [NVIDIA Documentation Hub: Xid Errors Catalog & Hardware Fault Containment](https://docs.nvidia.com/deploy/xid-errors/)
- [NVIDIA DCGM Exporter: GPU Telemetry & Xid Health Monitoring for Kubernetes](https://github.com/NVIDIA/dcgm-exporter)
- [Kubernetes Node Problem Detector: Kernel & Hardware Fault Reporting](https://github.com/kubernetes/node-problem-detector)
- [Kubernetes Pod Lifecycle: Configure Liveness, Readiness and Startup Probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)
