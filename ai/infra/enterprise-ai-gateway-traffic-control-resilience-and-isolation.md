---
title: "65 | 企业级AI网关流量控制与容错：多维限流、优先级削峰、流式超时与摘流契约"
url: "https://johng.cn/ai/infra/enterprise-ai-gateway-traffic-control-resilience-and-isolation"
markdown_url: "https://johng.cn/ai/infra/enterprise-ai-gateway-traffic-control-resilience-and-isolation.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-06"
updated: "2026-11-09"
description: "高并发大模型入口若仅配单维限流与固定超时，极易遭长文脉冲打穿、长思考误断流及摘流竞态报错。拆解AI网关三维限流、优先级过载削峰、SSE四段超时、全链路摘流契约、首包前重试与跨池降级及灰度影子流量实战落地。"
keywords: ["千卡集群实战", "企业级AI网关", "AI网关流量控制", "Envoy AI Gateway", "多维Token限流", "RPM与TPM协同", "优先级过载削峰", "InferenceObjective", "SSE四段式超时", "ClientTrafficPolicy", "BackendTrafficPolicy", "断连级联取消", "全链路摘流契约", "被动熔断驱逐", "Outlier Detection", "首包前安全重试", "跨池故障降级", "影子流量镜像"]
---

# 65 | 企业级AI网关流量控制与容错：多维限流、优先级削峰、流式超时与摘流契约

## 网关流控痛点与全景防御体系

![企业级AI网关流控失控痛点与五层防御全景：单维限流盲区、混跑无优先级、固定超时两难和摘流重试失控四大痛点，多维限流至灰度镜像五层递进防线及Envoy与Kubernetes执行载体映射](https://johng.cn/assets/images/image-a7febe20305e926b6964b12c28b01587.webp)

在上一篇[企业级`AI`网关鉴权与计量](https://johng.cn/ai/infra/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice)落地了虚拟密钥摘要鉴权、测生环境强隔离与两阶段`Token`对账账本之后，入口网关已经清楚“来者是谁、有权调哪些模型、余额还剩多少”。然而，真正把推理服务推向全公司数十个线上业务与离线批处理共池混跑时，光靠鉴权和记账依然守不住线上`SLO`——网关数据面很快会撞上四类大模型特有的流量失控事故：

- **单维限流盲区与响应滞后打穿推理池**：只限每秒请求数（`RPS / RPM`），几十条携带`64K ~ 128K`长上下文的并发大包就能把`KV Cache`显存瞬间打满；而仅依赖上游响应尾帧`usage`做`TPM`事后扣减，又会在长流尚未结束的首轮空窗里放进一波突发脉冲；
- **离线批任务与实时对话互抢显卡无优先级保护**：夜间或白天定时触发的文档批量摘要、代码库扫描或回归压测，与线上客服对话打在同一组推理池里；队列一开始积压，所有请求的`TTFT`同步飙升，核心交互业务被迫陪跑超时；
- **单一固定超时配置陷入“误杀长思考”与“死等黑洞”两难**：常规[`Envoy Proxy`](https://github.com/envoyproxy/envoy)默认`15s`的`requestTimeout`会直接把深度思考模型与超长`Prefill`掐成`504`；若一刀切放大到`15`分钟，后端某副本一旦死锁挂起，客户端又会在零吐词的黑洞里干等十几分钟；
- **缩容下线与副本故障引发长流中断、错发与重试乱码**：推理集群弹性缩容、模型发版替换或单副本突发硬件异常假死时，直接停机会把正在逐词输出的`SSE`长对话中途掐断；反过来，一旦后端状态同步滞后或网关`HTTP`长连接池继续复用旧连接，新请求又会持续打向正在退出或已经假死的副本，引发成片`5xx`报错；若此时沿用传统无状态服务的盲目自动重试，已吐出前半段文字的流式回答还会被新副本从头生成的内容拼接成半截乱码。

针对上述痛点，大仓`aigateway/traffic-control`模块依托[`Envoy Gateway`](https://github.com/envoyproxy/gateway)、[`Envoy AI Gateway`](https://github.com/theagentrouter/agent-router)与[`Kubernetes Gateway API Inference Extension`](https://gateway-api-inference-extension.sigs.k8s.io/)，在鉴权准入之后至推理池入口之前构建起**五层递进的流量控制与高可用防御体系**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorderColor": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 44, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    In["<b>已鉴权可信请求</b><br/>x-tenant-workspace · x-app-env · x-gateway-inference-objective"]

    subgraph L1 ["<span style='white-space:nowrap'><b>① 多维限流与公平隔离</b></span>"]
        RL["<b>RPM + 加权 TPM + Max-In-Flight 并发闸门</b><br/>准入估算预扣协同尾帧实结 · 防吵闹邻居饿死同池"]
    end

    subgraph L2 ["<span style='white-space:nowrap'><b>② 优先级分层与过载削峰</b></span>"]
        Prio["<b>InferenceObjective 分级调度</b><br/>Critical 优先放行 · 队列过载主动 429 丢弃 Sheddable"]
    end

    subgraph L3 ["<span style='white-space:nowrap'><b>③ 流式四段超时与断连止损</b></span>"]
        TO["<b>建连 / TTFT 首包 / 帧间空闲 / 总时长四段解耦</b><br/>零缓冲 SSE 透传 · 客户端断连毫秒级级联取消释放显存"]
    end

    subgraph L4 ["<span style='white-space:nowrap'><b>④ 摘流契约、容错降级与流量调度</b></span>"]
        direction LR
        Iso["<b>统一摘流与被动熔断</b><br/>draining 温和排水<br/>traffic-isolated 强摘<br/>Outlier Detection 驱逐"]
        Res["<b>首包前重试与跨池降级</b><br/>仅首块发出前安全切换<br/>受隐私白名单约束溢出"]
        Can["<b>灰度切流与影子流量</b><br/>逻辑模型权重灰度<br/>RequestMirror 旁路对比"]
        Iso ~~~ Res ~~~ Can
    end

    In ==> L1 ==> L2 ==> L3 ==> L4

    classDef src fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    classDef lim fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#92400E;
    classDef prio fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.5px,color:#5B21B6;
    classDef stream fill:#F0FDFA,stroke:#0D9488,stroke-width:1.5px,color:#115E59;
    classDef ctrl fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    class In src;
    class RL lim;
    class Prio prio;
    class TO stream;
    class Iso,Res,Can ctrl;

    style L1 fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.4px,color:#92400E;
    style L2 fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.4px,color:#5B21B6;
    style L3 fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.4px,color:#115E59;
    style L4 fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.4px,color:#334155;
```

五大流控机制与数据面/控制面组件的职责映射关系如下：

| 流量控制机制 | 解决的核心生产风险 | 核心执行载体 |
| :--- | :--- | :--- |
| **三维限流与公平隔离** | 高频短包建连风暴、`100K`长文算力打穿、长`SSE`占满并发槽位 | `BackendTrafficPolicy`（全局限流 + 熔断配额）+ 大仓预扣配额 |
| **优先级分层与过载削峰** | 批处理/压测与实时对话互抢算力导致核心在线`TTFT`雪崩 | `InferenceObjective` + `EPP`集中排队削峰 |
| **四段式超时与断连取消** | 默认`15s`误杀长思考、死锁干等及断连后`GPU`继续空烧废词 | `BackendTrafficPolicy` + `ClientTrafficPolicy` + 流式代理`Context` |
| **全链路摘流与被动熔断** | 缩容断流、假活黑洞吞流、长连接复用滑入已摘流端点 | 控制面标签 + `EndpointSlice` + `EPP`过滤 + `Outlier Detection` |
| **重试降级与灰度镜像** | 首包后重试污染半截输出、单池满载雪崩、新模型上线盲切风险 | `AIGatewayRoute`（`priority` + `weight`）+ `HTTPRoute`（`RequestMirror`） |

## 多维限流与优先级过载削峰

![三维正交限流与优先级过载削峰闭环：RPM、加权TPM与在途并发立体防护、准入预扣协同尾帧校准化解首轮滞后窗口、承诺基线与突发封顶公平隔离，以及InferenceObjective防伪注入与EPP高水位429主动削峰](https://johng.cn/assets/images/image-1-6154de5e2853fc525f9c3e88d4e98ab5.webp)

### RPM、加权TPM与在途并发三维流控

在企业多租户共享推理集群中，仅靠单一维度的速率限制几乎必然留出盲区：只限制请求频率（`RPM`）挡不住单条`64K`超长上下文刷爆显存；只限制`Token`吞吐（`TPM`）又挡不住异常脚本以极短提示词每秒轰炸数千次建连耗尽网关`CPU`；而当某个工作空间同时挂起数百条低速慢思考`SSE`连接时，即便瞬时`RPM`与`TPM`都未触顶，推理引擎的连续批处理槽位与网关文件描述符也已被占满。

因此，网关准入层对每个工作空间（`x-tenant-workspace`）和逻辑模型实施**三维正交限流**：

| 限流维度 | 防御的典型冲击形态 | 关键度量与权重设计 | 落地执行位点 |
| :--- | :--- | :--- | :--- |
| **请求速率（`RPM`）** | 死循环高频短包轰炸、网关解析与建连风暴 | 固定窗口或令牌桶计数，每次请求消耗`1` | `BackendTrafficPolicy`全局`RateLimit`（`cost.request: 1`） |
| **加权吞吐（`Weighted TPM`）** | 超长上下文`Prefill`冲击与长输出解码占卡 | 依托`AIGatewayRoute`的`CEL`表达式按算力加权（如`input + 3 × output`，缓存命中折算`0.25 × cached`） | 准入估算预扣 + `BackendTrafficPolicy`响应`Metadata`扣减 |
| **在途并发（`Max-In-Flight`）** | 长思考`SSE`连接堆积占光引擎`Batch`槽位与显存 | 单工作空间同时活跃的未闭合流式请求上限，流结束立即释放 | `BackendTrafficPolicy`集群级`circuitBreaker` + 控制面租户并发信号量 |

在基于[`Envoy AI Gateway`](https://github.com/theagentrouter/agent-router)落地全局`TPM`限流时，存在一个极易被忽视的**“首轮扣减滞后窗口”**：由于流式响应的实际输出`Token`数只有在尾帧返回后才由`ExtProc`写入动态元数据`io.envoy.ai_gateway`，[`Envoy Gateway`全局限流](https://gateway.envoyproxy.io/docs/tasks/traffic/global-rate-limit/)若仅配置`cost.response`而将`cost.request`设为`0`，那么在某工作空间瞬间同时发起`50`条`32K`长请求的最初几十秒内，全局计数器尚未收到任何尾帧回报，整批脉冲请求会全部绕过`TPM`门槛同时砸向后端推理池。

解决该滞后漏洞的工程方案是**“准入预扣 + 尾帧补偿”双段协同**：
1. **入站先扣底数**：在前篇`ExtProc`单次请求体解析阶段算出的输入`Token`估算值，先以租户并发闸门与两阶段配额预冻结（`Reserve`）在毫秒内完成硬准入拦截，同时在`BackendTrafficPolicy`里可为每条请求设置基础入站权重（或将输入估算写入请求元数据先扣一部分）；
2. **尾帧精确校准**：请求结束后再由`llmRequestCosts`（支持`InputToken`、`OutputToken`、`TotalToken`以及自定义`CEL`加权公式）把精确加权`Token`数写入`io.envoy.ai_gateway`元数据，驱动全局限流器精确更新后续窗口余量；
3. **多租共享池公平保护（防吵闹邻居）**：当多个部门共用同一模型池时，各工作空间除配置**独立承诺基线（`Guaranteed Quota`）**外，集群闲时允许向上弹性借用至**突发封顶（`Burst Cap`）**，但突发封顶严禁超过模型池总安全容量的`40% ~ 50%`，确保任何单一业务突发洪峰都不会把同池其他业务彻底饿死。

### 业务优先级分层与过载削峰协同

即使做好了租户级限流，高峰期所有合法租户的正常流量叠加起来，仍可能短暂超过后端推理池的`Goodput`容量拐点。如果没有流量优先级概念，网关和推理引擎只能按先来后到（`FIFO`）一视同仁地排队——结果往往是后台异步跑着的批量文档总结或评测任务占满了等待队列，导致前台正在和用户实时交互的客服对话、研发助手全线卡顿超时。

针对混跑场景下的高负载保护，[`Kubernetes Gateway API Inference Extension`](https://gateway-api-inference-extension.sigs.k8s.io/)引入了标准化的**`InferenceObjective`**资源，将业务重要性（`spec.priority`）与集群内推理池（`InferencePool`）的集中排队和过载削峰深度联动。落地时需严守**“权威注入、分级调度、主动削峰”**三项原则：

1. **禁止客户端自报优先级，由鉴权层权威覆写**：如同前篇防伪造`x-app-env`一样，网关入口先剥离外部携带的`x-gateway-inference-objective`请求头，再由`consumer-auth`根据虚拟密钥绑定的业务 `SLA` 等级在`extAuth`响应中强覆盖写入目标`InferenceObjective`名称，防止离线批处理脚本擅自伪造`Critical`头插队；
2. **三档清晰优先级梯队**：按业务对延迟的敏感度将流量划分为三档，并通过`InferenceObjective.spec.priority`赋予明确数值优先级（数值越高越优先，默认`0`，负值表示可丢弃低优任务）：

    | 优先级档位 | `InferenceObjective` | 数值 | 典型适用业务 | 推理池饱和过载时的网关行为 |
    | :--- | :--- | :---: | :--- | :--- |
    | **`Critical`（高优实时）** | `chat-critical` | `10` | 在线客服、核心交互对话、实时代码补全 | 队列内优先调度插队，尽最大努力保障`TTFT`达标 |
    | **`Standard`（常规在线）** | `app-standard` | `0` | 常规内部办公助手、常规`API`同步调用 | 按正常队列调度，仅在极端高水位接近崩溃前受限 |
    | **`Sheddable`（可丢弃低优）** | `batch-sheddable` | `-1` | 批量文档摘要、离线数据合成、异步评估与压测 | 当池内等待队列或`KV`水位触及过载红线时**主动快速拒绝**，返回`HTTP 429`并附带`Retry-After`退避建议 |

3. **与`EPP`选点层无缝闭环**：当后端`InferencePool`所有健康副本均进入高负载区间时，网关侧的`Endpoint Picker`（`EPP`，后文`KVCache`感知前缀亲和路由篇将完整展开协议细节）不再盲目把`Sheddable`请求继续灌进已经排长队的推理引擎，而是直接返回`429 Too Many Requests`执行**过载削峰（`Load Shedding`）**，把宝贵的显存与解码算力全部留给`Critical`高优实时会话，同时配合带退避抖动的客户端重试，把批处理流量平滑错峰到波谷消化。

## 流式四段超时、零缓冲与断连止损

![流式四段超时解耦、零缓冲透传与断连级联取消：传统固定超时两难对比、建连与首包TTFT及帧间空闲保活与总时长四段超时、禁压缩防慢客户端积压及客户端断连毫秒回收PagedAttention显存链路](https://johng.cn/assets/images/image-2-7b67e27ea24536d3da31ca0662bb20e5.webp)

### SSE四段式超时解耦与长思考适配

在传统微服务`REST`接口中，给路由配一个`5s`或`30s`的全局超时就能覆盖绝大多数场景；但在大模型流式推理中，**单一固定超时是线上`504`与假死雪崩的头号推手**：
- [`Envoy Proxy`](https://github.com/envoyproxy/envoy)默认`requestTimeout`仅为`15s`，直接套用到大模型上，只要遇到`32K`长上下文`Prefill`或长篇代码生成，第`16`秒就会把正在流畅吐词的正常响应生生掐断；
- 反之，如果简单粗暴地把超时放宽到`15`分钟且不设空闲检测，一旦后端某个副本发生底层死锁静默不吐词，上游网关与客户端就会白白挂死整整`15`分钟，既占满连接池又彻底丧失首包前切换备用副本的机会；
- 此外，[`Envoy Gateway`](https://github.com/envoyproxy/gateway)下游面向客户端的`ClientTrafficPolicy`默认`streamIdleTimeout`为`5`分钟（`300s`），而上游面向后端推理池的超时由`BackendTrafficPolicy`控制——若只改了后端`requestTimeout`却遗漏客户端侧的`streamIdleTimeout`，依然会在长时间思考或慢上传场景下触发莫名断流。

因此，企业级`AI`网关必须把流式请求生命周期精准拆解为**四段相互独立的超时计时器**，并按模型类别（常规对话 vs 深度思考）差异化配置：

| 超时阶段 | 控制对象与物理含义 | `Envoy Gateway`配置位置 | 生产参考阈值 | 触发后的正确治理动作 |
| :--- | :--- | :--- | :--- | :--- |
| **① 建连超时** | 网关与后端推理副本建立`TCP`连接的等待上限 | `BackendTrafficPolicy`<br/>`timeout.tcp.connectTimeout` | `2s ~ 5s` | 立即判定节点不可达，触发**首包前重试**切换候选端点 |
| **② 首包`TTFT`超时** | 请求发出至收到后端响应头/首帧`SSE`的等待上限 | `BackendTrafficPolicy`<br/>`retry.perRetry.timeout` / 代理首帧计时器 | 常规池`15s ~ 30s`<br/>超长上下文池`45s ~ 60s` | 在未向客户端刷出任何字节前触发**首包前安全重试或跨池降级** |
| **③ 帧间空闲超时** | 两个连续`SSE`数据帧之间允许静默的最长间隔 | `ClientTrafficPolicy`<br/>`timeout.http.streamIdleTimeout` | `60s ~ 180s` | 精准揪出“吐到一半突然卡死”的异常流并释放连接；长思考或慢`Prefill`阶段由引擎/代理每`15s`注入`SSE`注释心跳`: keep-alive\n\n`保活 |
| **④ 单次流总时长硬上限** | 单条流式会话从建立到闭合的绝对最大寿命 | `BackendTrafficPolicy`<br/>`timeout.http.requestTimeout` | 常规池`300s ~ 600s`<br/>深度思考池`900s ~ 1200s` | 兜底清理无限复读或异常滞留的僵尸长连接，触发前篇配额兜底冲正 |

:::tip 长思考模型与`SSE`心跳保活要点
对于具备长思维链（`Reasoning / Thinking`）能力的模型，建议优先向客户端流式透传`reasoning_content`增量，保持`SSE`帧持续活跃；若业务前端选择隐藏思考过程仅展示最终正文，或遇超长`128K Prefill`耗时超过`30s`，网关流式代理层可在等待期间每隔`15`秒向下游刷出一条标准`SSE`注释帧（`: keep-alive\n\n`，客户端事件解析器会自动忽略且不污染正文），既防止中间负载均衡与防火墙误杀空闲连接，又能即时探测客户端是否已断开。
:::

### 零缓冲透传、防积压与断连级联取消

流式超时之外，决定流式输出流畅度、网关内存稳定性与后端`GPU`有效利用率的两条底层生命线是**零缓冲透传与防积压**和**客户端断连级联取消**：

1. **端到端禁用响应缓冲与慢客户端防积压保护（`Backpressure`）**：
   - 在网关出向强制写入`X-Accel-Buffering: no`与`Cache-Control: no-cache`，并对`text/event-stream`响应严格禁用`Gzip / Brotli`整包压缩——否则代理层会攒够数`KB`才吐一次，把后端原本`30ms`的丝滑逐词输出劣化为数秒一次的“卡顿大块”；
   - 同时为每条下游连接设置受控写缓冲区上限（如`64 KiB ~ 256 KiB`）与写超时，防范弱网或卡顿客户端长期不读数据导致后端高速生成帧在网关内存里无限积压引发`OOM`（超出上限或写超时即主动断开止损）。
2. **客户端断连毫秒级级联取消（`Context Cancellation Propagation`）**：
   - 终端用户在对话中途点击“停止生成”、关闭网页或上游业务超时放弃等待时，传统代理若继续读完上游响应再丢弃，后端推理引擎会白白继续解码数百至数千个无人消费的`Token`，持续占用宝贵的`HBM KV Cache`与解码批次；
   - 网关数据面（[`Envoy Proxy`](https://github.com/envoyproxy/envoy)原生双向流取消及大仓`Go`代理层将下游`r.Context()`绑定至上游请求）必须在检测到下游写错误或`TCP FIN / HTTP/2 RST_STREAM`后的**数毫秒内主动关闭上游连接**——[`vLLM`](https://github.com/vllm-project/vllm)与[`SGLang`](https://github.com/sgl-project/sglang)感知连接中断后，会在下一个迭代步立即中止该请求序列并回收全部`PagedAttention`物理显存块，同步触发前篇账本按实际已刷出内容完成兜底结算。

## 摘流契约、容错降级与灰度镜像

![统一三态摘流契约、安全容错降级与灰度镜像演进：Draining温和排水与Isolated故障强摘及Outlier Detection被动熔断、EndpointSlice正向标签双轨避坑、首包前安全重试与三级跨池降级及条件泳道、权重金丝雀与RequestMirror旁路影子流量](https://johng.cn/assets/images/image-3-14dcef55f3c3db54b2ebc9f63f94a63e.webp)

### 全链路摘流契约与被动熔断驱逐

在千卡在线推理平台的日常运维中，一个推理副本（或`ServingGroup`）退出流量承接通常来自三类完全不同的触发源：**夜间缩容温和排水**、**步进假死或硬件`Xid`强制隔离**，以及**数据面突发连续`5xx`触发的被动熔断**。为了避免后续弹性伸缩、假死自愈与`KVCache`前缀路由各写各的摘流逻辑导致路由竞态，平台在网关与控制面之间确立了一套**统一的三态端点流控生命周期契约**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorderColor": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 460, "nodeSpacing": 24, "rankSpacing": 46, "padding": 14}}}%%
flowchart LR
    Active["<b>Active 正常接流</b><br/>traffic-ready=true<br/>EPP 与 EndpointSlice 均可见"]
    Draining["<b>Draining 缩容温和排水</b><br/>platform.ai/draining=true<br/>traffic-ready=false<br/>停新流 · 保既有 SSE 归零"]
    Isolated["<b>Isolated 故障强摘隔离</b><br/>platform.ai/traffic-isolated=true<br/>traffic-ready=false<br/>绝对红线剔除 · 禁原地复活"]
    Ejected["<b>Ejected 数据面被动熔断</b><br/>Envoy Outlier Detection<br/>连续 5xx 亚秒级临时驱逐<br/>受 maxEjectionPercent 保护"]
    Gone["<b>安全销毁 / 整组重建</b><br/>在途归零或 30s 取证结束"]

    Active ==>|"缩容选组"| Draining
    Draining -.->|"突发洪峰原地复活"| Active
    Draining ==>|"SSE 归零或达 75s 上限"| Gone

    Active ==>|"步进假死 / 致命 Xid"| Isolated
    Isolated ==>|"30s 现场取证完成"| Gone

    Active ==>|"连续 5xx / 建连失败"| Ejected
    Ejected -.->|"退避窗口期满探活恢复"| Active

    classDef ok fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    classDef drain fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#92400E;
    classDef iso fill:#FEF2F2,stroke:#DC2626,stroke-width:1.5px,color:#991B1B;
    classDef eject fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.5px,color:#5B21B6;
    classDef endnode fill:#F8FAFC,stroke:#64748B,stroke-width:1.5px,color:#334155;
    class Active ok;
    class Draining drain;
    class Isolated iso;
    class Ejected eject;
    class Gone endnode;
```

三类摘流机制的精确职责边界、标签契约与数据面行为对照如下：

| 摘流类型 | 触发方与标签/策略契约 | 既有在途`SSE`处理 | 新请求路由与`EndpointSlice`行为 | 能否原地恢复接流 |
| :--- | :--- | :--- | :--- | :--- |
| **缩容温和排水** | 弹性控制器写入`platform.ai/draining: "true"`，同步将路由标签`serving.platform.ai/traffic-ready`翻为`"false"` | **不强断**，保持长连接自然吐完`[DONE]`归零 | `EPP`停止派发新流，`Service`摘除端点不再承接新连接 | **允许**（排空窗口内遇流量脉冲可移除标签秒级原地复活） |
| **故障强摘隔离** | 自愈巡检器写入`platform.ai/traffic-isolated: "true"`，同步将`serving.platform.ai/traffic-ready`翻为`"false"` | 不再等待归零，保留`30s`静默取证窗归档堆栈与`dmesg` | `EPP`执行**绝对红线剔除**（即便全池过载`Fail-Open`亦不回选），`EndpointSlice`毫秒级摘除 | **严禁**（隔离组绝不参与原地复活，取证后整组销毁重建） |
| **数据面被动熔断** | [`Envoy Outlier Detection`](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/outlier)（`BackendTrafficPolicy`的`healthCheck.passive`） | 仅针对已失败或异常复位连接，不影响其他健康流 | 无需等待控制面`15s`巡检，单端点连续触发`3`次`5xx`或本地建连失败后亚秒级临时驱逐（`baseEjectionTime: 30s`指数退避） | **自动恢复**（退避期满自动回池试探，且受`maxEjectionPercent: 50`防雪崩护栏约束） |

:::warning 原生`Service.spec.selector`的等值匹配约束与连接池细节
很多团队在落地摘流时容易踩进一个隐蔽的`Kubernetes`机制坑：**原生`Service.spec.selector`仅支持等值匹配，不支持`!=`反选表达式**。如果推理池的`Service`只按`app: qwen25-72b`选择`Pod`，那么控制面仅仅往`Pod`上**新增**一个`platform.ai/draining: "true"`或`platform.ai/traffic-isolated: "true"`标签，**并不会自动将该`Pod`从`EndpointSlice`里移除**！

正确做法是**双轨协同**：一方面推理`Service`与`InferencePool`的`selector`固定匹配正向路由标签`serving.platform.ai/traffic-ready: "true"`（`Pod`启动默认带`"true"`，摘流时控制面在同一`Patch`中写入语义标签并将`traffic-ready`翻为`"false"`，或同步切负自定义`ReadinessGate`），从而让`EndpointSlice`毫秒级摘除端点；另一方面`EPP`与网关直接监听语义标签，区分“仅排水可复活”与“故障强摘绝不回选”，并依托`Envoy`端点更新机制立刻停止向已移出端点的`HTTP/1.1 Keep-Alive`与`HTTP/2`长连接池派发新请求，同时温柔保留既有未闭合`SSE`流直至结束。
:::

### 首包前安全重试与跨池跨云故障降级

当首选推理副本刚好瞬时建连失败、进入摘流排水态或触发`502 / 503 / 504`时，网关层必须提供透明容错，但大模型流式响应对重试有着不可逾越的**“首包前红线（`Before First SSE Chunk`）”**：

1. **为什么严禁在首块`SSE`发出后静默重试**：一旦网关已向客户端返回`HTTP 200`并刷出哪怕第一个`data:`分块，客户端界面就已经把前几个词展示给了用户；此时若中途连接断开而网关静默把原请求重发给另一个副本，新副本从头生成的语句会直接拼接在旧文本尾部，引发严重的线上报文拼接污染。
2. **首包前安全重试与有序候选列表联动**：在[`Envoy Gateway`重试策略](https://gateway.envoyproxy.io/docs/tasks/traffic/retry/)中，仅针对`connect-failure`、`reset`以及`502 / 503 / 504`（严禁对`4xx`或业务已超时无脑重试，且通过`circuitBreaker.maxParallelRetries`限制全池并发重试风暴）配置最多`2`次带指数退避的短重试。由于`Envoy`在启用流式转发时一旦向下游写出响应头即锁定不再重试，天然契合“首包前安全重试”铁律；配合后文`EPP`前缀亲和路由返回的**降序有序候选端点列表**，首选热缓存`Pod`瞬时故障时网关无需二次回调`EPP`，直接按序切换至次选副本完成毫秒级无感容错。
3. **跨池与跨云优先级故障降级（`Priority-Based Fallback`）**：当某一推理池整体过载或全池不可用时，依托`Envoy AI Gateway` `AIGatewayRoute`的`backendRefs[].priority`机制实现多级有序降级：
   - **`priority: 0`（主选池）**：机房内网对应版本的主生产推理池；
   - **`priority: 1`（内网备选池）**：同机房备选集群或参数量更小的轻量高速内网降级池（保障核心业务不断服）；
   - **`priority: 2`（受控外部云溢出通道，按需启用）**：仅当请求同时满足**“该虚拟密钥白名单显式授权外发 + 不含禁止出域的内网隐私`PII`”**两道硬约束时，才允许在极端高峰溢出至托管商业公有云`API`（经前篇`BackendSecurityPolicy`动态注入上游真实密钥），绝不允许故障降级成为内网敏感数据外泄的后门。

### 逻辑模型灰度切流与旁路影子流量

在线推理业务往往面临高频的微调权重发版、量化格式切换（如`BF16 → FP8`）以及推理引擎版本升级。如果让几十个业务应用自己改代码切地址，发版协调成本与回滚耗时都难以承受。网关流控层通过**逻辑模型抽象**提供三种递进式发布流量调度手段：

1. **百分比权重金丝雀灰度（`Weighted Canary`）**：业务代码始终固定请求逻辑模型名（如`qwen-enterprise-chat`），网关按`95:5 → 75:25 → 0:100`热更新主备`AIServiceBackend`权重（完美承接后文`ServingGroup`双池并存金丝雀升级）；一旦后文灰度门禁检出错误率或`TTFT / ITL`超红线，改回`100:0`即可实现**秒级零冷启动回滚**。
2. **条件泳道与内部白名单灰度**：在正式放开公网/全员百分比前，通过`AIGatewayRoute`匹配权威内部头（如特定研发工作空间`x-tenant-workspace: ws-ai-qa`或灰度标记头`x-canary-cohort: internal-beta`），先将`100%`内部测试与员工流量精准引入新版推理池验证真实交互体感。
3. **零风险旁路影子流量（`Traffic Mirroring / Shadowing`）**：对于底层引擎跨大版本升级或激进量化上线，直接切`5%`线上用户流量仍存在输出质量退化风险。此时可借助[`Gateway API RequestMirror`](https://gateway.envoyproxy.io/docs/tasks/traffic/http-request-mirroring/)过滤器，将主生产池的真实请求按可控比例（如`5%`）**异步复制（Fire-and-Forget）**一份发往候选新版影子池：
   - **主链路零影响**：影子池的任何延迟抖动、超时或`5xx`报错都会被网关直接丢弃，绝不阻塞主链路响应，也不返回给终端用户；
   - **独立压测与离线对比**：影子池承接真实线上的提示词长度分布与多轮并发特征，验证`KV Cache`水位与`Goodput`稳定性，并将脱敏输出旁路写入评测对比队列；
   - **免重复计费与防伪清洗**：影子副本路径通过内部头标记免除租户预算重复扣费，入口层同样剥离外部伪造标记头防止滥用。

## 流控容错部署清单与参考代码

### Ubuntu 26.04环境流控、超时、熔断与降级清单

下面给出在`Ubuntu 26.04 LTS`集群中，衔接前篇虚拟密钥鉴权后直接落地的**企业级`AI`网关全套流量控制与高可用声明式配置清单**，完整覆盖：
- `AIGatewayRoute`：逻辑模型权重灰度、`priority`跨池故障降级与`CEL`输出加权`Token`成本提取；
- `BackendTrafficPolicy`：全局加权`TPM`与`RPM`限流、建连与流总时长超时、首包前安全重试、集群级并发熔断与`Outlier Detection`被动异常驱逐；
- `ClientTrafficPolicy`：适配长思考模型的下游`SSE`帧间空闲超时；
- `InferenceObjective`：`Critical`高优与`Sheddable`可丢弃优先级分层；
- `HTTPRoute`（`RequestMirror`）：候选新版推理池旁路影子流量镜像。

```yaml
# envoy-ai-gateway-traffic-control.yaml —— 网关多维流控、四段超时、被动熔断、优先级削峰与灰度降级清单
apiVersion: aigateway.envoyproxy.io/v1alpha1
kind: AIGatewayRoute
metadata:
  name: enterprise-llm-traffic-route
  namespace: ai-gateway-system
spec:
  parentRefs:
    - { name: main-ai-gateway, kind: Gateway, group: gateway.networking.k8s.io }
  rules:
    - matches:
        - headers:
            - { type: Exact, name: x-ai-eg-model, value: qwen-enterprise-chat }
            - { type: Exact, name: x-app-env, value: prod }
      backendRefs:
        # Priority 0：主生产池执行 90:10 双版本金丝雀灰度
        - { name: qwen25-72b-v1-backend, weight: 90, priority: 0 }
        - { name: qwen25-72b-v2-canary-backend, weight: 10, priority: 0 }
        # Priority 1：主池全员过载或不可用时，无缝降级至同机房内网轻量高速备用池
        - { name: qwen25-14b-standby-backend, weight: 100, priority: 1 }
  # 使用 CEL 按算力开销对输出 Token 施加 3 倍加权，写入动态元数据供全局加权 TPM 限流消费
  llmRequestCosts:
    - metadataKey: llm_weighted_token
      type: CEL
      cel: "input_tokens + (output_tokens * 3)"
---
apiVersion: gateway.envoyproxy.io/v1alpha1
kind: BackendTrafficPolicy
metadata:
  name: llm-resilience-and-ratelimit
  namespace: ai-gateway-system
spec:
  targetRefs:
    - { group: gateway.networking.k8s.io, kind: Gateway, name: main-ai-gateway }
  # 1. 多维全局限流：RPM 防短包建连风暴 + 加权 TPM 防长文与长输出刷穿算力
  rateLimit:
    type: Global
    global:
      rules:
        - clientSelectors:
            - headers: [{ name: x-tenant-workspace, type: Distinct }]
          limit: { requests: 1200, unit: Minute }
          cost:
            request: { from: Number, number: 1 }
        - clientSelectors:
            - headers: [{ name: x-tenant-workspace, type: Distinct }]
          limit: { requests: 800000, unit: Minute }
          cost:
            request: { from: Number, number: 0 }
            response:
              from: Metadata
              metadata: { namespace: io.envoy.ai_gateway, key: llm_weighted_token }
  # 2. 后端超时治理：放开 Envoy 默认 15s 限制，拆解建连超时与单次流总时长硬上限
  timeout:
    tcp:
      connectTimeout: 3s
    http:
      requestTimeout: 600s
  # 3. 首包前安全重试：仅在响应头/首块未刷出前针对瞬时网络与 502/503/504 退避重试
  retry:
    numRetries: 2
    perRetry:
      timeout: 30s
      backOff: { baseInterval: 100ms, maxInterval: 1s }
    retryOn:
      triggers: ["connect-failure", "reset", "retriable-status-codes"]
      httpStatusCodes: [502, 503, 504]
  # 4. 集群级并发熔断：限制在途并发流与重试风暴，保护后端推理槽位
  circuitBreaker:
    maxConnections: 4096
    maxPendingRequests: 2048
    maxRequests: 4096
    maxParallelRetries: 64
  # 5. 数据面被动熔断（Outlier Detection）：连续 5xx 亚秒级临时驱逐异常端点
  healthCheck:
    passive:
      interval: 10s
      baseEjectionTime: 30s
      maxEjectionPercent: 50
      consecutive5XxErrors: 3
      consecutiveGatewayErrors: 3
      consecutiveLocalOriginFailures: 3
---
apiVersion: gateway.envoyproxy.io/v1alpha1
kind: ClientTrafficPolicy
metadata:
  name: llm-sse-client-timeout
  namespace: ai-gateway-system
spec:
  targetRefs:
    - { group: gateway.networking.k8s.io, kind: Gateway, name: main-ai-gateway }
  # 适配长思考模型与长 Prefill 的帧间空闲超时（配合每 15s SSE keep-alive 注释保活）
  timeout:
    http:
      streamIdleTimeout: 180s
---
# 优先级分层定义：关联至集群内 InferencePool，高负载时优先保护 Critical 并对 Sheddable 返 429
apiVersion: inference.networking.x-k8s.io/v1alpha2
kind: InferenceObjective
metadata:
  name: chat-critical
  namespace: ws-infer-prod
spec:
  priority: 10
  poolRef: { group: inference.networking.k8s.io, kind: InferencePool, name: qwen25-72b-pool }
---
apiVersion: inference.networking.x-k8s.io/v1alpha2
kind: InferenceObjective
metadata:
  name: batch-sheddable
  namespace: ws-infer-prod
spec:
  priority: -1
  poolRef: { group: inference.networking.k8s.io, kind: InferencePool, name: qwen25-72b-pool }
---
# 按需：新引擎/量化候选池上线前，通过标准 RequestMirror 旁路复制 5% 真实流量对比验证
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: qwen25-72b-shadow-mirror
  namespace: ws-infer-prod
spec:
  parentRefs:
    - { name: main-ai-gateway, namespace: ai-gateway-system }
  rules:
    - matches:
        - headers: [{ name: x-selected-model, value: qwen2.5-72b-instruct }]
      filters:
        - type: RequestMirror
          requestMirror:
            backendRef: { name: qwen25-72b-fp8-shadow-svc, port: 8000 }
            fraction: { numerator: 5, denominator: 100 }
      backendRefs:
        - { name: qwen25-72b-prod-svc, port: 8000, weight: 100 }
```

在`Ubuntu 26.04 LTS`终端下发清单，并执行三项核心流控与摘流验收演练：

```bash
kubectl apply -f envoy-ai-gateway-traffic-control.yaml

# 1. 验证四段超时与 SSE 零缓冲流式输出（模拟长输出请求超过 15s 默认值仍平滑吐词）
curl -N --max-time 120 http://gateway.ai.internal/v1/chat/completions \
  -H "Authorization: Bearer sk-plat-a1b2c3d4-98f2..." \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen-enterprise-chat","stream":true,"max_tokens":1024,"messages":[{"role":"user","content":"分步推导PagedAttention内存块表映射过程"}]}'

# 2. 演练全链路摘流契约：对目标副本同步写入故障隔离标签并翻转正向路由选择标签，核验 EndpointSlice 秒级移除
kubectl label pod -n ws-infer-prod qwen25-72b-prod-0 \
  platform.ai/traffic-isolated=true serving.platform.ai/traffic-ready=false --overwrite
kubectl get endpointslice -n ws-infer-prod -l kubernetes.io/service-name=qwen25-72b-prod-svc -o wide

# 3. 过载削峰验收：池高水位期间使用批处理低优密钥调用，核验网关优先返回 429 而核心实时密钥持续 200
curl -i http://gateway.ai.internal/v1/chat/completions \
  -H "Authorization: Bearer sk-plat-batch001-3e9a..." \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen-enterprise-chat","stream":true,"messages":[{"role":"user","content":"批量文档摘要测试"}]}'
```

### 三维限流、优先级削峰与摘流容错Go参考代码

下面给出大仓`apps/backend/internal/service/aigateway/traffic_control_ref.go`的核心`Go`参考实现，将**三维准入限流（`RPM` + 预估加权`TPM` + 租户并发信号量）与过载优先级削峰**、**统一三态端点可路由契约（`draining` / `traffic-isolated` / 被动熔断）**，以及**首包前重试与隐私受控跨云降级裁决**收口为清晰可测的纯决策模块：

```go
// apps/backend/internal/service/aigateway/traffic_control_ref.go
// AI 网关三维限流、优先级过载削峰、统一摘流契约与首包前重试降级参考实现
package aigateway

import "time"

type PriorityTier int

const (
	PrioritySheddable PriorityTier = -1 // 批处理/离线摘要/压测，池饱和时优先 429 削峰
	PriorityStandard  PriorityTier = 0  // 常规在线业务
	PriorityCritical  PriorityTier = 10 // 核心实时交互对话，最高调度保障
)

type TenantTrafficQuota struct {
	MaxRPM          int64
	MaxWeightedTPM  int64 // 输出加权后的每分钟 Token 上限（如 input + 3*output）
	MaxInFlightSSE  int   // 单工作空间最大在途流式长连接数
	CurrentRPM      int64
	CurrentWeighted int64
	CurrentInFlight int
}

type PoolPressure struct {
	AvgWaitingReqs int     // 目标推理池平均等待队列深度
	MaxKVCacheUtil float64 // 目标推理池最高 KV 显存占用率 (0.0 ~ 1.0)
}

type AdmissionResult struct {
	Allowed         bool
	HTTPStatus      int
	RetryAfterSec   int
	RejectionReason string
}

// EvaluateTrafficAdmission 执行三维准入限流与高负载优先级削峰裁决（在扣减前拦截突发冲击）
func EvaluateTrafficAdmission(
	q TenantTrafficQuota,
	estWeightedTokens int64,
	tier PriorityTier,
	pool PoolPressure,
) AdmissionResult {
	// 1. 三维租户限流：防短包风暴（RPM）、防大包冲穿（预估加权 TPM）与防长流占槽（MaxInFlight）
	if q.MaxRPM > 0 && q.CurrentRPM+1 > q.MaxRPM {
		return AdmissionResult{Allowed: false, HTTPStatus: 429, RetryAfterSec: 5, RejectionReason: "tenant rpm limit exceeded"}
	}
	if q.MaxWeightedTPM > 0 && q.CurrentWeighted+estWeightedTokens > q.MaxWeightedTPM {
		return AdmissionResult{Allowed: false, HTTPStatus: 429, RetryAfterSec: 10, RejectionReason: "tenant weighted tpm limit exceeded"}
	}
	if q.MaxInFlightSSE > 0 && q.CurrentInFlight+1 > q.MaxInFlightSSE {
		return AdmissionResult{Allowed: false, HTTPStatus: 429, RetryAfterSec: 3, RejectionReason: "tenant max in-flight sse streams exceeded"}
	}

	// 2. 推理池过载削峰：队列与 KV 水位双高时优先主动丢弃 Sheddable 流量，守住 Critical 在线 TTFT
	poolCongested := pool.AvgWaitingReqs >= 24 || pool.MaxKVCacheUtil >= 0.90
	if poolCongested && tier <= PrioritySheddable {
		return AdmissionResult{Allowed: false, HTTPStatus: 429, RetryAfterSec: 15, RejectionReason: "pool saturated: shedding low-priority traffic"}
	}
	return AdmissionResult{Allowed: true, HTTPStatus: 200}
}

type EndpointTrafficState struct {
	PodIP        string
	TrafficReady bool      // 对应正向路由标签 serving.platform.ai/traffic-ready=true
	Draining     bool      // 对应缩容温和排水标签 platform.ai/draining=true（停新流、保旧流）
	Isolated     bool      // 对应故障强摘隔离标签 platform.ai/traffic-isolated=true（绝对红线禁回选）
	EjectedUntil time.Time // Envoy Outlier Detection 被动熔断驱逐截止时刻
}

// IsEndpointRoutableForNewRequest 按统一三态摘流契约判定端点是否可承接新请求
func IsEndpointRoutableForNewRequest(ep EndpointTrafficState, now time.Time) bool {
	if !ep.TrafficReady || ep.Draining || ep.Isolated {
		return false
	}
	if !ep.EjectedUntil.IsZero() && now.Before(ep.EjectedUntil) {
		return false
	}
	return true
}

type FallbackAction string

const (
	ActionAbortStream       FallbackAction = "ABORT_AND_SETTLE" // 首包已发出，严禁静默重试
	ActionRetrySamePool     FallbackAction = "RETRY_NEXT_POD"   // 首包前重试同池次选候选端点
	ActionFallbackInternal  FallbackAction = "FALLBACK_INTERNAL"// 降级至内网同机房备选/轻量池
	ActionFallbackExternal  FallbackAction = "FALLBACK_EXTERNAL"// 受控溢出至外部商业云通道
)

type RetryFallbackInput struct {
	FirstSSEChunkFlushed bool // 是否已向客户端刷出首个 SSE 分块（红线开关）
	UpstreamStatusCode   int  // 0 表示建连失败/超时
	AttemptsUsed         int
	MaxSamePoolRetries   int
	HasInternalStandby   bool
	AllowExternalCloud   bool // 虚拟密钥白名单是否显式授权外部云溢出
	ContainsPrivatePII   bool // 是否命中禁止出域的机密或内部隐私标签
}

// DecideRetryOrFallback 严格守住“首包前安全重试”与“隐私不出域降级”双底线
func DecideRetryOrFallback(in RetryFallbackInput) FallbackAction {
	if in.FirstSSEChunkFlushed {
		return ActionAbortStream // 已吐出首包后绝不静默重试，防止拼接污染半截正文
	}
	retriable := in.UpstreamStatusCode == 0 ||
		in.UpstreamStatusCode == 502 ||
		in.UpstreamStatusCode == 503 ||
		in.UpstreamStatusCode == 504
	if !retriable {
		return ActionAbortStream // 4xx 参数/权限错直接透传返回，不浪费重试预算
	}
	if in.AttemptsUsed < in.MaxSamePoolRetries {
		return ActionRetrySamePool
	}
	if in.HasInternalStandby {
		return ActionFallbackInternal
	}
	if in.AllowExternalCloud && !in.ContainsPrivatePII {
		return ActionFallbackExternal
	}
	return ActionAbortStream
}
```

## 总结

企业级`AI`网关流量控制与容错模块，补齐了大模型在线服务在南北向入口的最后一道高可用防线：

1. **用“三维限流 + 优先级过载削峰”守护多租共享池`SLO`**：以`RPM`、输出加权`TPM`（准入估算预扣协同尾帧`CEL`实结）和`Max-In-Flight`并发流控堵住长文脉冲与槽位占满漏洞，结合权威注入的`InferenceObjective`在高水位期主动对`Sheddable`流量返回`429`削峰，守住核心实时业务的`TTFT`。
2. **用“四段式`SSE`超时 + 零缓冲断连取消”适配长思考与回收显存**：彻底抛弃常规`15s`单一超时，解耦建连、首包、帧间空闲（配合`keep-alive`保活）与总时长四道防线，并在客户端断连瞬间级联中断上游生成以释放`KV Cache`。
3. **立住全链路三态摘流契约与安全容错灰度闭环**：统一定义`platform.ai/draining`（温和排水）、`platform.ai/traffic-isolated`（故障强摘，配合正向路由标签驱动`EndpointSlice`移除）与`Outlier Detection`（被动驱逐），并将首包前安全重试、受隐私约束的跨池/跨云降级、逻辑模型权重灰度与`RequestMirror`旁路影子流量收敛为标准化声明策略。

至此，企业已经完整打通了“推理引擎调优 → 单机无状态部署 → 企业级`AI`网关鉴权计量 → 企业级`AI`网关流控容错”的在线推理`0`到`1`最小生产闭环，足以稳妥承载中小规模与常规`70B`级模型的生产开放需求。然而，当业务进一步迈入`1`到`N`规模化深水区，上线`671B`全量稀疏`MoE`旗舰大模型或承接`64K ~ 128K`超长上下文高并发流量时，单机显存装不下与`Prefill / Decode`同卡争抢毛刺便会迎面撞来——下一篇我们将深入拆解**多机推理与`PD`分离编排模块**。

## 参考资料

- [Envoy AI Gateway (Agent Router): Priority Fallback, Token Cost & Rate Limiting](https://github.com/theagentrouter/agent-router)
- [Envoy Gateway: Kubernetes Gateway API Control Plane for Envoy Proxy](https://github.com/envoyproxy/gateway)
- [Envoy Gateway Documentation: Global Rate Limit](https://gateway.envoyproxy.io/docs/tasks/traffic/global-rate-limit/)
- [Envoy Gateway Documentation: HTTP Timeouts](https://gateway.envoyproxy.io/docs/tasks/traffic/http-timeouts/)
- [Envoy Gateway Documentation: Retries](https://gateway.envoyproxy.io/docs/tasks/traffic/retry/)
- [Envoy Gateway Documentation: Circuit Breaker](https://gateway.envoyproxy.io/docs/tasks/traffic/circuit-breaker/)
- [Envoy Gateway Documentation: HTTP Request Mirroring](https://gateway.envoyproxy.io/docs/tasks/traffic/http-request-mirroring/)
- [Envoy Proxy Architecture Overview: Outlier Detection](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/outlier)
- [Kubernetes Gateway API Inference Extension: InferencePool & InferenceObjective](https://gateway-api-inference-extension.sigs.k8s.io/)
- [Kubernetes Gateway API: Traffic Splitting Guide](https://gateway-api.sigs.k8s.io/guides/traffic-splitting/)
