---
title: "67 | 在线推理弹性伸缩与无损缩容：潮汐双水位、防过冲与SSE优雅排水"
url: "https://johng.cn/ai/infra/inference-autoscaling-and-sse-graceful-draining"
markdown_url: "https://johng.cn/ai/infra/inference-autoscaling-and-sse-graceful-draining.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-11"
updated: "2026-11-14"
description: "原生HPA利用率失真难扛大模型分钟级冷启动，直接缩容更会撕裂PD通信组并掐断数十秒在途SSE长连接。设计日历潮汐护栏与队列/KV双水位防过冲弹性控制，并落地两阶段SSE归零优雅排水、洪峰原地复活与三档删除成本精准退卡。"
keywords: ["千卡集群实战", "推理弹性伸缩", "潮汐容量护栏", "KVCache水位指标", "等待队列深度", "WarmingGroups防过冲", "非对称快扩慢缩", "TTL保底锁", "监控断流降级", "SSE长连接优雅排水", "缩容原地复活", "pod-deletion-cost", "Kthena缩容排序", "VictoriaMetrics", "PodDisruptionBudget", "Ubuntu 26.04实战"]
---

# 67 | 在线推理弹性伸缩与无损缩容：潮汐双水位、防过冲与SSE优雅排水

## 在线推理扩缩痛点与闭环边界

![在线推理生产运维四大高频高危事故、跨池混部潮汐底座协同分工与上层推理控制面四大高可用自愈闭环](https://johng.cn/assets/images/image-1ab672db88c13592b2f6810154fc8877.webp)

在前面完成单机无状态部署、企业级流式`AI`网关收口与跨机`PD`分离编排后，在线推理集群已经能够高吞吐承载旗舰大模型。但把服务真正推入`7×24`小时昼夜波峰波谷交替的生产运维环境时，业务控制面（大仓`apps/backend/internal/service/inference`）面临的第一道大关就是**“怎么扩得快而不雪崩，以及怎么缩得准而不断流”**：

- **裸`GPU`利用率`HPA`失灵与分钟级冷启动过冲**：[`vLLM`](https://github.com/vllm-project/vllm)与[`SGLang`](https://github.com/sgl-project/sglang)启动即预占`90%+`显存且高频轮询`CUDA Graph`，一旦分页`KV Cache`塞满触发换出重计算，算力利用率反而逆势下跌；等流量洪峰打爆排队再被动拉起百`GB`模型（耗时`2 ~ 5`分钟）早已超时，而如果在途新组尚未就绪就重复翻倍扩容，短短两分钟便会把算力池预算打光；
- **粗暴缩容撕裂`PD`组并掐断在途`SSE`长连接**：一段代码生成或长思维链推理`SSE`连接往往持续`20 ~ 90`秒，且在`1P2D`分离架构下跨机`Prefill`与`Decode`正实时移交`KV Cache`。如果缩容时直接调小`replicas`发`SIGTERM`，客户端屏幕上的回答会半截中断报`502 / Premature EOF`，也容易误杀`inference`专属保底池实例，令夜间混部退卡落空。

## 潮汐护栏与双水位复合弹性伸缩

![潮汐护栏与队列及KV多信号复合弹性伸缩设计：原生GPU HPA失灵剖析、30秒复合控制引擎、昼夜潮汐预热曲线与非对称快扩慢缩腾退](https://johng.cn/assets/images/image-3-3155f3b11b443409c60e0ef4adf8b712.webp)

大仓`inference/autoscaler`摒弃挂载原生`HPA`（避免多控制器并发改写`replicas`引发震荡），由控制面`master_only`主副本运行`30`秒周期的复合弹性控制环，直接读取[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)实时聚合的引擎原生拥塞信号驱动**整组（`ServingGroup`）粒度**扩缩：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 24, "rankSpacing": 46, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Signals ["<span style='white-space:nowrap'><b>① 三路输入基线与实时拥塞信号</b></span>"]
        direction LR
        Tidal["<b>日历分时段潮汐护栏</b><br/>工作日/假日 [minGroups, maxGroups]<br/>早高峰前 20min 主动抬升保底预热"]
        VM["<b>VictoriaMetrics 双拥塞水位</b><br/>等待队列深度（首字排队压力）<br/>分页 KV 占用率（显存块压力）"]
        Card["<b>准入压测容量锚点</b><br/>继承 eval 签发的 CertifiedMaxQPS<br/>换算单组初始承载基线"]
        Tidal ~~~ VM ~~~ Card
    end

    subgraph Engine ["<span style='white-space:nowrap'><b>② 控制面复合弹性决策器（master_only 30s 控制环）</b></span>"]
        direction LR
        Calc["<b>MAX 双压力比 + 在途防过冲 + 非对称防抖</b><br/>计入 WarmingGroups 防重复扩容 · 45s 快扩 / 600s 慢缩 · 夹逼于潮汐护栏与 TTL 锁内"]
    end

    subgraph Exec ["<span style='white-space:nowrap'><b>③ 组级原子扩缩与混部池优先排水</b></span>"]
        direction LR
        Up["<b>原子扩容组</b><br/>调增 ModelServing / Deployment 副本组<br/>经真实前向预热探针就绪后接流"]
        Down["<b>无损缩容退卡</b><br/>锁定 hybrid 混部池且在途连接最少组<br/>先摘流排空 SSE 再同步 deletion-cost 下调"]
        Up ~~~ Down
    end

    Signals ==>|"<span style='white-space:nowrap'>汇聚实时负载与时段边界</span>"| Engine
    Engine ==>|"<span style='white-space:nowrap'>下发组级扩缩与排水指令</span>"| Exec

    classDef sig fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef mid fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef act fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class Tidal,VM,Card sig;
    class Calc mid;
    class Up,Down act;

    style Signals fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Engine fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style Exec fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

### 双拥塞水位机理与多引擎指标聚合

大模型在线服务存在两类截然不同的业务拥塞画像，任何单一指标都会留下盲区：

1. **短输入高并发画像（排队优先爆表）**：例如客服问答、搜索改写场景，每条请求占用的`KV Cache`很小，显存占用率可能长期停留在`45%`以下，但瞬时请求涌入早已把等待队列塞爆，用户直观感受到首字延迟（`TTFT`）从`300ms`飙升到数秒。此时必须靠**等待队列深度**率先触发扩容。
2. **低并发超长上下文画像（显存块优先爆表）**：例如`32K ~ 128K`代码库理解或多轮`Agent`工具调用，并发请求可能只有十几条、等待队列仍为`0`，但长序列已把分页`KV Cache`占用率推过`82%`。一旦逼近`90% ~ 95%`，引擎为了给正在解码的新`Token`腾出块空间，不得不触发**块抢占（`Preemption`）——将部分在途请求的`KV`换出至主存或直接丢弃重算**，导致正在流式吐词的相邻词间隔（`ITL`）瞬间恶化数倍。因此，必须将`KV`警戒线前置设定在`80% ~ 85%`区间留出安全余量，并按双压力比取最大值驱动扩容：

	```text
	pressure = max(AvgWaitingReqs / TargetWaitingReqs, AvgKVCacheUsage / TargetKVUsage)
	```

在多引擎并存的生产集群中，`autoscaler`在`VictoriaMetrics`查询层做了一层**统一指标适配**，屏蔽不同引擎间的命名差异（注意`SGLang`需在启动参数显式开启`--enable-metrics`；若存量集群仍有旧版`vLLM`镜像，适配层对`KV Cache`水位可同时回退兼容历史指标`vllm:gpu_cache_usage_perc`）：

| 语义维度 | `vLLM` | `SGLang`（`--enable-metrics`） | 组级聚合与`PD`分离角色语义 |
| :--- | :--- | :--- | :--- |
| **等待队列深度** | `vllm:num_requests_waiting` | `sglang:num_queue_reqs` | 一体化取组均值；`PD`分离优先取`Prefill`角色均值 |
| **活跃运行请求** | `vllm:num_requests_running` | `sglang:num_running_reqs` | 用于优雅排水选组（最少流优先）与在途归零确认 |
| **`KV Cache`占用率** | `vllm:kv_cache_usage_perc` | `sglang:token_usage` | 一体化取组均值；`PD`分离优先取`Decode`角色高分位（`p90`） |

针对架构图中引入的**准入压测容量锚点（`CertifiedMaxQPS`）**，其工程价值在于解决新上线模型“首次配阈值无从下手”的冷启动难题：在模型晋升`Released`前，评测准入流水线已在`Goodput`阶梯压测中测出了单组满足`TTFT / ITL SLO`的最大可持续并发与`CertifiedMaxQPS`。控制面自动继承这份基线——当运维未手工覆盖`TargetWaitingReqs`时，按`CertifiedMaxQPS × 目标首字缓冲窗口`（并钳制在合理安全区间内）自动派生默认排队阈值，避免新服务盲目套用拍脑袋常数导致过早抖动或过晚扩容。

### 潮汐护栏夹逼、防过冲与非对称防抖

拿到聚合压力比后，控制面`30`秒控制环按严格顺序执行四步裁决：**计入在途容量算期望 → 非对称冷却与步长限幅 → 日历潮汐护栏夹逼 → `TTL`保底豁免锁覆写**。

这其中最容易在线上酿成算力雪崩的隐蔽陷阱，是**“忽略在途冷启动组（`WarmingGroups`）引发的连续扩容过冲”**：

> **过冲事故还原**：假设`09:00`早高峰突发流量打满现有的`4`个就绪组（`ReadyGroups = 4`），双水位压力比飙升至`2.0`，控制器立刻下发扩容至`8`组（新增`4`个`WarmingGroups`开始拉取百`GB`权重与预热，耗时约`3`分钟）。`45`秒后扩容冷却结束，新拉起的`4`组仍在加载权重、尚未分担一滴流量，原有`4`组的压力比依然高达`2.0`。如果控制器此时仍拿`CurrentGroups = 8`直接乘以`2.0`，就会错误算出需要`16`组，短短两分钟内把整池预算打光！

解决过冲的核心公式非常直观：**算需求总量时，只以当前真实承接流量的`ReadyGroups`为基数估算出总需求组数`neededGroups = ceil(ReadyGroups × pressure)`；而在决定是否继续追加扩容时，拿`neededGroups`与当前已声明的总组数`totalAllocated = ReadyGroups + WarmingGroups`比对**。沿用上面的例子：第`45`秒时`neededGroups = ceil(4 × 2.0) = 8`，此时`totalAllocated`已经是`4 + 4 = 8`，控制器立刻明白“在途新增的`4`组就绪后正好够扛住当前流量”，于是按兵不动，彻底杜绝冷启动滞后期反复倍增。

同时，扩缩两侧执行**“快扩慢缩”非对称防抖策略**，核心调优参数参考如下：

| 控制参数 | 默认建议值 | 核心设计意图与调参边界 |
| :--- | :---: | :--- |
| **控制环调谐周期** | `30s` | 兼顾`VictoriaMetrics`抓取间隔（`15s`）与`Kubernetes API`写入开销，单主副本`master_only`执行 |
| **排队深度目标线** | `8.0`（或由锚点派生） | 对应`TTFT`进入爬坡拐点前的警戒排队数，短耗时小模型可适当放宽至`12 ~ 16` |
| **`KV Cache`警戒线** | `0.82`（`82%`） | 为在途序列持续增长与前缀缓存保留`15%+`安全缓冲，严防逼近`90%`引发块抢占重算 |
| **扩容冷却与单步上限** | `45s` / 最高`2×` | 突发洪峰允许快速成倍扩容，但限制单步不超过当前总组数的`2`倍以防瞬时毛刺过冲 |
| **缩容稳态观察窗** | `600s`（`10min`） | 必须连续`10`分钟双指标同时低于安全阈值才允许缩容，过滤午休短暂波谷防止反复重载百`GB`权重 |
| **单步最大缩容步长** | `1`组/次 | 每次仅平稳回收`1`组并走完`SSE`优雅排水，避免批量下线导致剩余组`KV Cache`瞬间被打穿 |

### 大促TTL保底锁与指标异常降级兜底

常规潮汐曲线覆盖工作日与法定节假日规律，但线上业务仍会频繁遭遇大促活动、新品发布会或上游客户集中压测，以及底层监控链路的偶发抖动。因此控制面内建了两道兜底机制：

- **带强制过期时间（`TTL`）的临时保底豁免锁**：运维或业务方可通过平台一键提高某模型池的临时最低组数（如提前锁定`minGroups = 6`），但接口**强制要求填写过期倒计时（`TTL`，例如`4h`）与变更原因**；若同一时段存在多条有效锁，自动取保底组数最大值并按各自到期时间自然失效。锁到期后控制器自动恢复常规日历潮汐护栏并顺滑退卡，从机制上根除“活动结束忘改配置、昂贵显卡连夜空转数周”的运营漏洞。
- **监控断流与脏数据`Fail-Safe`保护**：若`VictoriaMetrics`临时网络抖动、抓取任务延迟导致最新样本超过新鲜度窗口（如`> 90s`），或查询返回空序列，控制面严禁将空值折算为`0`负载而把线上副本全部缩光——此时立即进入**指标降级保护态**：冻结一切缩容决策，保持当前已分配副本不低于当前潮汐`minGroups`（与生效中的`TTL`锁保底），并向值班告警通道推送监控链路失联事件，待遥测指标恢复连续有效后再重新放开自动缩容。

## SSE长连接无损优雅排水工程实践

![SSE长连接无损优雅排水工程实践：传统缩容三大竞态裂口、四阶段归零排水与突发洪峰秒级原地复活闭环、三档删除成本优先级梯度及三种缩容方案生产效果对照](https://johng.cn/assets/images/image-66d603ecc6d853c587db8a12de955bea.webp)

当晚间潮汐退卡释放`hybrid`混部池、或低负载稳态窗口确认缩容（以及下一篇灰度升级尾声清理旧版`ServingGroup`）时，传统微服务习以为常的“直接调小`replicas`”在大模型流式推理场景下几乎等同于主动制造线上断流事故。

### 传统缩容掐断SSE的三大竞态根因

常规业务`API`单次请求往往在`20 ~ 200ms`内结束，而大模型代码生成、文档总结或长思维链推理的`SSE`（`Server-Sent Events`）流式连接动辄持续`20 ~ 90`秒。直接缩容之所以必然导致终端用户屏幕上回答吐到一半突然弹出`502 Bad Gateway`或`Premature EOF`，根源在于全链路存在三道竞态裂口：

1. **控制面删`Pod`与网关摘除端点的异步竞态**：当`Pod`进入`Terminating`状态时，`kubelet`向主进程发送`SIGTERM`与`EndpointSlice`变更通知同步至`AI`网关/`EPP`、`kube-proxy`是两条异步并发路径。在`1 ~ 3`秒的传播时间差里，上游网关仍会把新到的`SSE`请求路由给已经开始退出的实例，直接撞上连接拒绝。
2. **固定时长`preStop sleep`难以适配高离散的长`SSE`流**：传统做法是在容器`lifecycle.preStop`里写死`sleep 15`缓冲。但大模型流式请求时长极度不均匀——设成`15s`会拦腰斩断所有`30 ~ 90s`的长思考生成；若为了迁就最慢的长尾强行把`preStop`写死成`90s`，哪怕某组当前`0`负载空闲，每次缩容也要白等一分半钟，严重拖慢混部退卡与故障切换效率。
3. **`PID 1`信号吞噬、长连接复用与`PD`组内撕裂**：
   - **`Shell`吞信号坑**：很多镜像习惯用`command: ["sh", "-c", "vllm serve ..."]`启动推理引擎。如果不加`exec`，容器内`PID 1`是`sh`而不是`Python`推理进程，`SIGTERM`被`sh`静默吞掉，引擎根本不知道要优雅退场，直到耗尽`terminationGracePeriodSeconds`被内核`SIGKILL`强杀；
   - **长连接复用坑**：网关与后端推理池之间通常开启了`HTTP/1.1 Keep-Alive`或`HTTP/2`连接池复用，若网关路由层未明确感知逻辑摘流状态，复用通道上仍可能滑入新请求；
   - **`PD`组撕裂坑**：在`1P2D`分离组中，缩容必须将整组`Prefill + Decode`作为一个整体同步摘流，否则先删掉任意`Decode`实例都会令正在跨机`NIXL`移交`KV`的在途请求当场失败。

### 两阶段SSE归零优雅排水与原地复活

为彻底堵死上述三道裂口，控制面在缩容执行层落地了一套**“状态机主动排空在前、删除成本精准回收在后、容器级停机兜底殿后”**的两阶段无损优雅排水流程，全链路协作时序如下：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorderColor": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 22, "width": 144, "height": 52, "messageMargin": 30, "boxMargin": 12, "noteMargin": 10, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant Ctrl as 控制面 autoscaler<br/>缩容排水状态机
    participant GW as AI 网关 / EPP 路由器
    participant SG as 目标 ServingGroup<br/>（hybrid 池最少流组）
    participant K8s as Kubernetes / Kthena<br/>副本与缩容排序器

    Ctrl->>SG: ① 选组：hybrid 池优先 + 在途 SSE 最少
    Ctrl->>GW: 写入 Draining 摘流标注（停止派发任何新请求）
    Note over GW,SG: 既有已建 TCP / SSE 长连接保持畅通，持续流式吐词直至 [DONE]
    loop 每 2~5s 轮询在途活跃流（上限 maxDrainWait = 75s）
        Ctrl->>SG: 查询 num_requests_running
        alt 突发流量反弹不再需要缩容
            Ctrl->>GW: 秒级移除 Draining 标注（原地复活重新接流！）
        end
    end
    SG-->>Ctrl: ② 在途活跃流自然归零（或达 75s 硬兜底上限）
    Ctrl->>K8s: ③ 写入 pod-deletion-cost="-500" 并下调 replicas
    K8s->>SG: 100% 精准选中该已排空组触发 Terminating
    Note over SG: ④ 容器 preStop 10s 兜底路由传播 + 引擎优雅退出释放显存
```

这套两阶段无损排水闭环的关键工程设计体现在四个细节上：

1. **阶段一：优先混部池选组与逻辑摘流锁门**：缩容决策触发后，控制器绝不直接下调`replicas`，而是先按**“位于`hybrid`混部池绝对优先于`inference`保底池 → 同池内在途`num_requests_running`最少者优先”**锁定唯一候选组，遵循前文[企业级`AI`网关流量控制与容错](https://johng.cn/ai/infra/enterprise-ai-gateway-traffic-control-resilience-and-isolation)确立的摘流契约，为其打上`platform.ai/draining: "true"`并同步将正向路由选择标签`serving.platform.ai/traffic-ready`翻为`"false"`。上游`AI`网关、`EndpointSlice`与`EPP`感知后立即停止向该组派发新请求，但对已经建立的长连接不发强切指令，保障正在吐词的用户毫无察觉。
2. **阶段二：动态轮询归零、超时兜底与“原地复活”**：控制器每`2 ~ 5`秒轮询该组`num_requests_running`：
   - **按需快退、从容等长流**：如果该组原本空闲，数秒内归零立即放行回收；如果有长思考请求在途，则耐心等待所有响应吐出`[DONE]`归零；
   - **硬上限防僵死**：强制设定`maxDrainWait`（默认`75s`），一旦个别异常客户端断网挂死不消费响应导致连接久久不关，到点立即放行回收，杜绝单条僵尸连接锁死全集群潮汐退卡；
   - **突发洪峰原地复活（`Abort Drain`）**：在几十秒排空等待窗口内，若线上突然涌入流量脉冲、复合弹性控制器重新判定不再需要缩容，控制面直接摘除该组的`Draining`标记即可**秒级原地恢复接流**，省去数分钟拉权重与预热开销。
3. **阶段三：三档删除成本对齐，兼容`Deployment`与`Kthena`**：确认该组已排空后，控制面为其关联的所有`Pod`统一写入最低删除成本`controller.kubernetes.io/pod-deletion-cost: "-500"`，与前序潮汐混部治理篇章的分池策略衔接为清晰的**三档优先级梯度**：
   - **`inference`专属保底池**：`+1000`（最高保护，绝不误删）；
   - **`hybrid`混部池常规活跃组**：`-100`（夜间潮汐优先于保底池腾退）；
   - **已完成`SSE`排空的待回收组**：`-500`（绝对最低分，确保下调`replicas`时`100%`先删这组空实例）。
   随后再下调副本数——在单机`Deployment`场景下，`ReplicaSet`的`ActivePodsWithRanks`直接选中`-500`的已排空`Pod`；在多机`PD`分离场景下，[`Kthena`](https://github.com/volcano-sh/kthena) `ModelServingController`内建的缩容排序逻辑（`binpack_scaledown`）同样读取标准`pod-deletion-cost`注解并逐层汇总计算`Role`与`ServingGroup`级总分，精准优先删除这组得分最低的已排空`ServingGroup`。
4. **阶段四：容器与引擎侧最后一道兜底防线**：即使控制面观测到在途流已归零，在多跳网络传播下仍可能存在毫秒级边缘请求，因此容器清单仍配合四项底层保护：`preStop`短休眠`10s`覆盖路由刷新尾巴、引擎直启`PID 1`（或脚本用`exec`转发`SIGTERM`）并配置优雅停机等待窗口（如新版`vLLM`支持`--shutdown-timeout`控制`SIGTERM`后的内部在途排空）、`terminationGracePeriodSeconds: 120`提供充裕收尾空间，以及配套`PodDisruptionBudget`（`PDB`）阻止集群维护等自愿驱逐一次性打穿在线底线。

三种缩容方案的生产效果对比如下：

| 对比维度 | 原生直接`scale`缩容 | 仅配置固定`preStop sleep` | 两阶段`SSE`归零优雅排水 |
| :--- | :--- | :--- | :--- |
| **长思考`SSE`断流率** | 高（在途长连接几乎必断） | 中（超过固定休眠即被强截） | **趋近于`0`（自然吐完`[DONE]`才回收）** |
| **空闲组回收耗时** | 秒级 | 被迫白等固定休眠上限 | **数秒确认归零即收，不空等** |
| **混部池定向腾退精度** | 易误杀`inference`保底池 | 无池与活跃流感知 | **三档`deletion-cost`精准先退`hybrid`空组** |
| **缩容中途洪峰应对** | 已销毁，需重走分钟级冷启动 | 容器已入`Terminating`无法挽回 | **未删前摘掉`Draining`秒级原地复活** |

## 复合弹性与优雅排水实战落地

### 容器优雅停机与PDB护栏YAML配置

下面给出在`Ubuntu 26.04 LTS`集群中，可直接嵌入`Kthena ModelServing`（或单机无状态`Deployment`）`PodTemplate`的生产级**容器无损退场与`PDB`护栏**核心清单片段（容器启动期的真实前向预热探针配置将在下一篇完整展开）：

```yaml
# 1. PodTemplate 优雅停机核心片段：exec 防 PID 1 吞信号 + preStop 路由传播缓冲 + 充裕宽限期
spec:
  terminationGracePeriodSeconds: 120
  containers:
    - name: inference-engine
      image: vllm/vllm-openai:v0.11.0
      # 务必使用 exec 让推理引擎直占 PID 1，防止 sh 吞掉 SIGTERM 导致优雅退出失效
      command:
        - /bin/sh
        - -c
        - |
          exec vllm serve /models/deepseek-r1-distill-70b \
            --host 0.0.0.0 --port 8000 \
            --served-model-name deepseek-r1-distill-70b \
            --max-model-len 32768
      ports:
        - name: http
          containerPort: 8000
      lifecycle:
        preStop:
          exec:
            # 兜底控制面与数据面最后的 EndpointSlice / 网关路由同步延迟
            command: ["/bin/sh", "-c", "sleep 10"]
---
# 2. PodDisruptionBudget 硬护栏：集群维护等自愿驱逐时刻至少保留 75% 就绪容量
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: deepseek-r1-70b-online-pdb
  namespace: ai-inference
spec:
  minAvailable: "75%"
  selector:
    matchLabels:
      app.kubernetes.io/name: deepseek-r1-distill-70b-pd
```

落地上述优雅停机配置时需重点核对两项时间预算：
- **引擎内部停机窗口与`terminationGracePeriodSeconds`对齐**：若所用引擎版本支持原生的`SIGTERM`排水超时参数（如新版`vLLM`的`--shutdown-timeout`或`Uvicorn`优雅关闭窗口），建议设为`60 ~ 80s`，严格保持`preStop (10s) + 引擎停机窗口 (80s) < terminationGracePeriodSeconds (120s)`，确保在内核发送`SIGKILL`前留足安全收尾空间；
- **与控制面排空上限解耦**：控制面`maxDrainWait`（`75s`）发生在下调`replicas`之前，容器侧`120s`宽限期发生在真正进入`Terminating`之后，两道防线顺序衔接、各司其职，既保证空闲组几秒即退，也确保边缘长连接不被腰斩。

### 复合弹性决策与无损排水Go参考代码

下面给出大仓`apps/backend/internal/service/inference/autoscaler_drain_ref.go`的核心`Go`参考实现，将**在途防过冲复合弹性决策（含`TTL`锁与指标断流降级）**以及**两阶段`SSE`归零优雅排水与原地复活**收口为清晰的无副作用纯决策函数：

```go
// apps/backend/internal/service/inference/autoscaler_drain_ref.go
// 复合水位防过冲弹性决策（含 TTL 锁与指标断流降级）及两阶段 SSE 优雅排水与原地复活参考实现
package inference

import (
	"math"
	"sort"
	"time"
)

const (
	defaultTargetWaitingReqs = 8.0
	defaultTargetKVUsage     = 0.82
	scaleUpCooldown          = 45 * time.Second
	scaleDownWindow          = 10 * time.Minute

	DeletionCostInferencePool = 1000 // inference 保底池高分保护
	DeletionCostHybridActive  = -100 // hybrid 混部池常规活跃组
	DeletionCostDrainedTarget = -500 // 已排空在途 SSE、待立即精准回收的目标组
)

type TidalWindow struct {
	MinGroups        int32     // 当前日历时段保底组数（早高峰前 20min 抬升预热）
	MaxGroups        int32     // 当前日历时段最大扩容上限
	TTLLockMinGroups int32     // 大促临时保底豁免锁组数（未配置或已过期为 0）
	TTLLockExpiresAt time.Time // 大促保底锁到期时间
}

type PoolSignals struct {
	ReadyGroups       int32   // 已就绪并承接线上流量的 ServingGroup 数量
	WarmingGroups     int32   // 已扩容但仍在拉权重/前向预热中的在途组数量（防过冲关键）
	CertifiedMaxQPS   float64 // 准入压测签发的单组基线 QPS（用于派生默认排队阈值）
	AvgWaitingReqs    float64 // 聚合等待队列深度（PD 分离取 Prefill 侧）
	AvgKVCachePercent float64 // 聚合分页 KV 占用率 0.0~1.0（PD 分离取 Decode 侧 p90）
	MetricsStale      bool    // VictoriaMetrics 指标是否超时失联（Fail-Safe 降级开关）
	LastScaleUpAt     time.Time
	LowLoadSince      time.Time
}

// effectiveMinGroups 合并日历保底与未过期的 TTL 大促保底锁
func effectiveMinGroups(now time.Time, win TidalWindow) int32 {
	floor := win.MinGroups
	if win.TTLLockMinGroups > floor && !win.TTLLockExpiresAt.IsZero() && now.Before(win.TTLLockExpiresAt) {
		floor = win.TTLLockMinGroups
	}
	return min(floor, win.MaxGroups)
}

// targetWaitingThreshold 优先按准入压测锚点校准等待队列目标阈值
func targetWaitingThreshold(certifiedMaxQPS float64) float64 {
	if certifiedMaxQPS <= 0 {
		return defaultTargetWaitingReqs
	}
	// 以单组准入 QPS 对应约 0.5 秒排队缓冲作为参考基线，并钳制在 [4, 16] 区间内
	derived := certifiedMaxQPS * 0.5
	return math.Max(4.0, math.Min(16.0, derived))
}

// ComputeDesiredGroups 融合潮汐护栏、TTL 锁、双水位 MAX 压力比与在途防过冲计算目标组数
func ComputeDesiredGroups(now time.Time, win TidalWindow, sig PoolSignals) int32 {
	floor := effectiveMinGroups(now, win)
	totalAllocated := sig.ReadyGroups + sig.WarmingGroups
	if totalAllocated <= 0 {
		return floor
	}
	// Fail-Safe：指标失联或过期时严禁触发缩容，仅保证不低于当前生效保底护栏
	if sig.MetricsStale {
		return max(floor, min(win.MaxGroups, totalAllocated))
	}

	waitTarget := targetWaitingThreshold(sig.CertifiedMaxQPS)
	pressure := math.Max(sig.AvgWaitingReqs/waitTarget, sig.AvgKVCachePercent/defaultTargetKVUsage)

	// 以当前真实承压的 ReadyGroups 计算总需求量，再与含 WarmingGroups 的已分配总量比对，杜绝冷启动期重复翻倍
	activeBase := max(int32(1), sig.ReadyGroups)
	neededGroups := int32(math.Ceil(float64(activeBase) * pressure))
	desired := totalAllocated

	switch {
	case neededGroups > totalAllocated:
		if now.Sub(sig.LastScaleUpAt) >= scaleUpCooldown {
			desired = min(neededGroups, totalAllocated*2) // 单步最高翻倍防瞬时过冲
		}
	case neededGroups < totalAllocated && sig.WarmingGroups == 0:
		// 仅当无在途冷启动组且连续 10 分钟低负载确认后，每次平稳回收 1 组
		if !sig.LowLoadSince.IsZero() && now.Sub(sig.LowLoadSince) >= scaleDownWindow {
			desired = max(neededGroups, totalAllocated-1)
		}
	}
	return max(floor, min(win.MaxGroups, desired))
}

type GroupDrainState struct {
	GroupID           string
	InHybridPool      bool      // 是否运行在可抢占潮汐混部节点池
	Draining          bool      // 是否已处于摘流排空态
	Isolated          bool      // 是否已被故障自愈隔离（隔离组不参与原地复活）
	ActiveSSERequests int       // 当前在途运行请求数 (num_requests_running)
	DrainingStartedAt time.Time
}

type DrainAction struct {
	AbortDrainIDs   []string // 流量反弹无需缩容，秒级原地复活恢复接流的组
	ReadyToDeleteID string   // 已排空归零（或超时），可打 -500 成本并物理缩容的组
	StartDrainID    string   // 本轮新选出进入 Draining 逻辑摘流态的候选组
}

// ReconcileScaleDownDrain 两阶段 SSE 优雅排水调度：支持原地复活、归零放行与混部池优先选组
func ReconcileScaleDownDrain(now time.Time, groups []GroupDrainState, needScaleDown bool, maxDrainWait time.Duration) DrainAction {
	var act DrainAction

	// 场景 A：突发流量反弹不再需要缩容，立即摘除 Draining 标注原地复活，免去分钟级冷启动
	if !needScaleDown {
		for _, g := range groups {
			if g.Draining && !g.Isolated {
				act.AbortDrainIDs = append(act.AbortDrainIDs, g.GroupID)
			}
		}
		return act
	}

	// 场景 B：检查已在排空中的组，若在途 SSE 已自然归零（或达 75s 兜底上限），立即放行物理回收
	for _, g := range groups {
		if g.Draining {
			if g.ActiveSSERequests == 0 || now.Sub(g.DrainingStartedAt) >= maxDrainWait {
				act.ReadyToDeleteID = g.GroupID
			}
			// 每次仅平稳排空回收 1 组，当前已有排空中的组则不再叠加新排空目标
			return act
		}
	}

	// 场景 C：挑选最佳待摘流候选组：hybrid 混部池绝对优先，同池选在途连接最少者
	candidates := make([]GroupDrainState, 0, len(groups))
	for _, g := range groups {
		if !g.Draining && !g.Isolated {
			candidates = append(candidates, g)
		}
	}
	if len(candidates) == 0 {
		return act
	}
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].InHybridPool != candidates[j].InHybridPool {
			return candidates[i].InHybridPool // true（混部池）优先腾退
		}
		return candidates[i].ActiveSSERequests < candidates[j].ActiveSSERequests
	})
	act.StartDrainID = candidates[0].GroupID
	return act
}
```

### Ubuntu 26.04弹性与排水演练验收

在`Ubuntu 26.04 LTS`运维终端中，建议每次上线新核心模型池或变更弹性策略后，通过`platform-cli`与`kubectl`执行三步生产演练验收：

```bash
# 1. 为线上核心推理池开启带 4 小时自动过期 TTL 的大促临时保底豁免锁（到期自动恢复日常潮汐退卡）
platform-cli infer autoscale-lock deepseek-r1-distill-70b-pd \
  --min-groups 6 --ttl 4h --reason "企业年度开发者大会高峰保障"

# 2. 核查控制面复合弹性双水位、在途 WarmingGroups 计数与当前 Draining 排空队列状态
platform-cli infer autoscale-status deepseek-r1-distill-70b-pd --show-draining

# 3. 优雅排水零断流演练：在持续发起 60s 长 SSE 压测流的同时触发减容 1 组，验证全链路状态流转
# 预期结果：仅 hybrid 池最少流组进入 Draining -> 在途流自然吐出 [DONE] 归零 -> 写入 -500 成本 -> 精准回收且压测端 0 报错
kubectl get pods -n ai-inference -l app.kubernetes.io/name=deepseek-r1-distill-70b-pd -w \
  -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName,DRAIN:.metadata.labels.platform\\.ai/draining,COST:.metadata.annotations.controller\\.kubernetes\\.io/pod-deletion-cost
```

## 总结

在线推理弹性伸缩与无损缩容闭环把“昼夜扛峰”与“安全退卡”两件看似矛盾的运维目标拧成了一股绳：

1. **以日历潮汐护栏加双水位防过冲决策替代原生`HPA`**：通过多引擎等待队列与分页`KV`占用的`MAX`压力比无死角守住`TTFT / ITL`双维度`SLO`，结合`WarmingGroups`防过冲、`45s`快扩/`600s`慢缩、`TTL`大促保底锁与指标断流`Fail-Safe`，兼顾高峰扛压能力与夜间混部退卡效率。
2. **用两阶段`SSE`归零优雅排水堵死缩容断流裂口**：缩容坚持先在网关/`EPP`侧逻辑摘流、动态轮询在途`SSE`自然归零（兼顾`75s`超时兜底与洪峰秒级原地复活），彻底消除异步路由竞态与固定`preStop`两难困境。
3. **靠三档`pod-deletion-cost`与容器优雅停机精准兜底**：以`+1000 / -100 / -500`梯度同时兼容单机`Deployment`与多机`Kthena`缩容排序，确保优先腾退`hybrid`混部池已排空副本，配合`exec PID 1`、`preStop`与`PDB`守住零`502`体验。

打通了弹性扩缩与无损退场之后，在线生产运维还有两道同样致命的高可用深水关：**当新微调模型权重发版时，如何以完整`ServingGroup`为单位无损灰度、并在接流前用真实前向推理把计算图热透而不引发探针雪崩；一旦某组多卡底层`NCCL`或显卡发生隐性死锁、外层`/health`却继续撒谎返回`200`，平台又该如何防误判精准摘流并熔断自愈**？下一篇我们将深入拆解**在线推理灰度发布与假死自愈**。

## 参考资料

- [CNCF Volcano Kthena: ModelServing Binpack Scale-Down & Pod Deletion Cost](https://github.com/volcano-sh/kthena)
- [vLLM Official Documentation: Production Metrics Design & Monitoring](https://docs.vllm.ai/en/latest/design/metrics/)
- [SGLang Official Repository: OpenAI-Compatible Serving & Prometheus Metrics](https://github.com/sgl-project/sglang)
- [VictoriaMetrics Official Documentation: High-Availability Metrics Aggregation](https://docs.victoriametrics.com/)
- [Kubernetes Pod Deletion Cost & ReplicaSet Scale-Down Ordering](https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/#pod-deletion-cost)
- [Kubernetes Pod Lifecycle: preStop Hooks, Graceful Termination & PDB](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination)
