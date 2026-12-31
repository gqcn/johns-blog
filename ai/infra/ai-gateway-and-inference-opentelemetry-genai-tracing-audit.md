---
title: "80 | AI网关与推理链路追踪：OpenTelemetry语义与Token审计"
url: "https://johng.cn/ai/infra/ai-gateway-and-inference-opentelemetry-genai-tracing-audit"
markdown_url: "https://johng.cn/ai/infra/ai-gateway-and-inference-opentelemetry-genai-tracing-audit.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 六、稳定护航：全栈可观测性与千卡容错自愈研发 / 6.1 五维立体监控与全链路性能追踪"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-13"
updated: "2026-12-25"
description: "线上流式推理跨越AI网关、智能路由器与PD分离引擎多跳节点，传统HTTP监控难以定界首字延迟抖动与核对租户Token扣费。对比三类采样追踪路线，遵循OpenTelemetry语义打通全链路Span透传与Ubuntu 26.04审计管线。"
keywords: ["千卡集群实战", "AI网关链路追踪", "OpenTelemetry GenAI", "GenAI语义约定", "W3C TraceContext", "traceparent透传", "PD分离链路追踪", "TTFT首字延迟剖析", "尾部智能采样", "Tail Sampling", "Envoy AI Gateway", "vLLM链路追踪", "SGLang链路追踪", "租户Token审计", "Ubuntu 26.04实战"]
---

# 80 | AI网关与推理链路追踪：OpenTelemetry语义与Token审计

## 多跳流式推理延迟黑盒与审计痛点

![多跳SSE流式推理耗时黑盒、三种采样追踪架构对比与OpenTelemetry GenAI全链路Span及Token审计](https://johng.cn/assets/images/image-e0c4e24eb85e7e6706bac20504c49cec.webp)

在生产级在线推理平台中，一条大模型`Chat Completions`流式（`SSE`）请求早已不是“客户端直连单台模型容器”的简单一跳调用，而是依次穿越**企业级`AI`网关（鉴权、限流与合规脱敏）→ 混合模型语义路由器 / `KV Cache`前缀亲和路由器（`EPP`）→ `PD`分离架构下的`Prefill`预填充节点 → 跨机高速`KV`传输通道 → `Decode`自回归解码节点**。

在这条长连接多跳链路上，仅依靠传统的`HTTP 200 / 500`状态码与网关总响应耗时统计，平台运维与计费运营团队很快就会遇到三类棘手问题：

- **首字延迟（`TTFT`）长尾无法跨层定界**：某业务方反馈线上`TTFT P99`从`600 ms`飙升至`4.5 s`——究竟是网关合规护栏正则扫描卡顿、`EPP`选错了未命中前缀缓存的冷实例，还是请求落入`Prefill`引擎内部调度等待队列（`Time in Queue`）排了`3.8 s`？没有贯通全链路的分布式`Span`树，各组件团队只能互相排查日志；
- **流式半途中断与客户端慢读取引发责任争议**：长文本生成持续数十秒，若客户端网络抖动断连或下游读取过慢触发网关慢消费端防积压保护，状态码在`HTTP`头发出瞬间早已固定为`200 OK`，传统访问日志难以还原中断发生的具体`Token`位置与责任归属；
- **采样降本与`100%`财务级`Token`审计天然矛盾**：高并发网关每秒涌入数千次调用，若对所有内部细粒度推理`Span`执行`100%`全量持久化，追踪存储成本将急剧膨胀；但若在网关入口按`1%`比例随机丢弃`99%`的追踪数据，多租户`Token`消耗、缓存命中折扣与合规审计流水又会出现严重漏记。

破解上述难题的关键，是依托[**`OpenTelemetry`**](https://opentelemetry.io/)（`OTel`）厂商中立标准与**`GenAI`语义规范（`Semantic Conventions for Generative AI`）**，在采集管道层构建**“慢错请求尾部全留存追踪 + 全量`Token`计量审计双轨分流”**架构。

## 分布式追踪采样与审计架构选型

围绕高并发`LLM`网关与推理集群的追踪数据收集与审计留存，业界常见三种架构形态：

### 全量无采样直写追踪后端架构

网关与后端所有`vLLM / SGLang`实例将每一次请求的全部父子`Span`（含排队、分词、预填充、逐段解码事件）`100%`直写至[`Jaeger`](https://github.com/jaegertracing/jaeger)或[`Grafana Tempo`](https://github.com/grafana/tempo)。

- **架构特点**：零数据丢失，任意历史请求均可随时回放完整火焰图；但每次流式推理往往包含`6 ~ 12`个嵌套`Span`，日均亿级请求下索引与磁盘写入开销极高，且追踪后端并非为财务级多维`SQL`对账聚合设计。
- **适用场景**：**内部低并发研发测试环境，或日调用量在十万级以内的早期私有化小集群**。

### 入口固定比例头部采样架构

在入口网关接收到请求的第一时间按固定比例（如`1%`或`5%`）掷骰子决定`sampled`标志位，通过`W3C traceparent`向下游传播采样决策。

- **架构特点**：资源消耗极低且可控；但致命缺陷是**“发生偶发`TTFT`毛刺、流式超时截断或安全护栏拦截的那`0.2%`高价值异常请求，有`95% ~ 99%`的概率在入口还没执行前就被直接丢弃了”**，同时无法兼顾`100%`不漏单的租户审计需求。
- **适用场景**：**仅关注宏观常态耗时分布、已有完全独立审计日志链路的超大规模通用无状态服务**。

### OTel Collector双轨分流架构

在网关、路由器与推理引擎侧统一输出遵循`GenAI`语义规范的标准`OTLP`（`OpenTelemetry Protocol`）遥测流，汇聚至按`TraceID`一致性哈希路由的[**`OpenTelemetry Collector`**](https://github.com/open-telemetry/opentelemetry-collector-contrib)网关层，在内存管道内一分为二执行**双轨分流**：

1. **审计计量轨（`100%`零丢单）**：提取网关根`Span`上的租户身份、模型名、实结输入/缓存命中/输出`Token`数、首字耗时与结束原因（`finish_reason`），100%批量流式写入列式审计库（如[`ClickHouse`](https://github.com/ClickHouse/ClickHouse)或[`VictoriaLogs`](https://github.com/VictoriaMetrics/VictoriaMetrics)），严禁在链路中混入明文`Prompt`隐私正文（仅在开启合规排障授权时异步脱敏归档）；
2. **深度排障追踪轨（智能尾部采样`Tail Sampling`）**：在同一`Collector`节点等待整条`Trace`收齐后裁决——**凡是包含错误状态、`TTFT > 2s`慢请求、触发流式拦截或跨池降级重试的`Trace`执行`100%`保留**，其余完全健康的常态快请求仅按`1% ~ 2%`抽样写入`Grafana Tempo`供基线对标。

- **架构特点**：在采集管道层将“全量财务级计量审计”与“按需排障火焰图”解耦，既确保租户`Token`账单零漏记、异常与慢请求`100%`留存，又将常态健康流量的追踪存储成本削减`95%`以上；代价是需要在`Collector`前引入按`TraceID`一致性哈希路由的无状态分发层，并合理配置尾部等待内存缓冲窗口。
- **适用场景**：**高并发多租户企业级`AI`网关与大规模在线推理平台，同时存在精确`Token`对账与长尾排障诉求的场景**。

### 三类方案横向对比与选型定位

三种分布式追踪采样与审计架构的关键工程维度对照如下：

| 评估维度 | 全量无采样直写架构 | 入口头部固定采样架构 | **`OTel Collector`双轨分流架构** |
| :---: | :--- | :--- | :--- |
| **偶发长尾毛刺与异常捕获率** | `100%` | 极低（按采样率大概率漏掉） | **`100%`精准捕获全部慢请求与异常链路** |
| **租户`Token`审计完整性** | 完整但聚合查询效率低 | 不完整（无法用于审计对账） | **`100%`完整落入高性能列式审计表** |
| **追踪后端存储综合成本** | 极高 | 极低 | **低（常态健康流量削减`95%+`冗余`Span`）** |
| **典型适用场景** | **低流量测试与演示集群** | **仅看宏观均值的常规Web服务** | **企业级大规模多租户`AI`网关与在线推理平台** |

综合审计完整性、长尾毛刺捕获率与存储经济性，早期低流量测试环境可直接采用全量无采样直写降低搭架成本，已有独立完整计量通道且仅关注宏观耗时的通用服务可采用头部采样；面向企业级多租户`AI`网关与`PD`分离推理集群，下文围绕**`OTel Collector`双轨分流架构**展开语义契约与部署实践。

## GenAI语义规范与PD分离跨跳透传

要让[`Envoy AI Gateway`](https://github.com/envoyproxy/ai-gateway)、自研`Go`控制面网关扩展、[`vLLM`](https://github.com/vllm-project/vllm)与[`SGLang`](https://github.com/sgl-project/sglang)产出的追踪数据拼成同一棵语义清晰的火焰树，全链路必须统一遵循两项核心契约。

### 核心gen_ai语义属性与流式首字事件映射

摒弃各团队私自命名的`llm_model`、`in_tok`等碎片化字段，平台统一对齐`OpenTelemetry GenAI`标准命名空间（叠少量多租扩展前缀`platform.tenant.*`）：

| 语义分类 | 标准属性键名（`Attribute Key`） | 示例取值 | 采集层级与审计排障用途 |
| :---: | :--- | :--- | :--- |
| **操作与模型标识** | `gen_ai.operation.name`<br/>`gen_ai.request.model`<br/>`gen_ai.response.model` | `"chat"`<br/>`"auto-router"`<br/>`"deepseek-v3-fp8"` | 记录客户端原始请求逻辑模型名与经语义路由实际选定的物理底座模型版本 |
| **`Token`用量账本** | `gen_ai.usage.input_tokens`<br/>`gen_ai.usage.output_tokens`<br/>`gen_ai.usage.cache_read_input_tokens` | `4096`<br/>`512`<br/>`3584` | 精确拆分总输入、自回归生成词数以及前缀`KV Cache`命中词数，支撑穿透成本审计 |
| **结束状态与采样** | `gen_ai.response.finish_reasons`<br/>`gen_ai.request.max_tokens` | `["stop"]` / `["content_filter"]`<br/>`2048` | 区分正常完结、长度截断、客户端主动断连（`client_cancelled`）与安全护栏熔断 |
| **引擎内部耗时剖析** | `gen_ai.latency.time_in_queue`<br/>`gen_ai.latency.time_to_first_token`<br/>`gen_ai.latency.time_in_model_prefill` | `0.042` (`s`)<br/>`0.318` (`s`)<br/>`0.251` (`s`) | 由推理引擎内部`Span`上报，秒级定界长尾究竟卡在等待组批队列还是前向计算本身 |
| **多租与路由扩展** | `platform.tenant.team_id`<br/>`platform.routing.kv_affinity_hit` | `"team-search"`<br/>`true` | 绑定虚拟密钥所属租户空间与`EPP`前缀亲和路由命中标记（严禁写入原始密钥明文） |

### 跨网关路由与PD分离引擎的W3C上下文串联

在跨节点调用链中，所有`HTTP / gRPC`跳点统一通过标准**`W3C Trace Context`**请求头（`traceparent: 00-<trace-id>-<parent-span-id>-01`）传递上下文；而在`PD`分离推理池内部，协调器（如`Dynamo / Kthena`路由器）在向`Prefill Worker`下发预填充请求及向`Decode Worker`下发携带远端`KV`元数据句柄的解码请求时，透传同一`trace-id`生成兄弟子`Span`：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorderColor": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#ECFDF5", "noteBorderColor": "#059669", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 20, "width": 144, "height": 48, "messageMargin": 28, "boxMargin": 10, "noteMargin": 8, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant GW as 企业级 AI 网关<br/>(Root Span)
    participant RT as EPP / 语义路由器<br/>(Child Span 1)
    participant PF as Prefill 推理实例<br/>(Child Span 2)
    participant DC as Decode 推理实例<br/>(Child Span 3)
    participant OC as OTel Collector<br/>(双轨分流网关)

    GW->>RT: 注入 traceparent · 鉴权与脱敏耗时 4ms
    RT-->>GW: 语义选模 + KV 前缀打分选点耗时 6ms
    GW->>PF: 携带同一 traceparent 触发预填充
    PF->>DC: 经 NIXL RDMA 直传 KV 块句柄 (记录传输耗时 Event)
    DC-->>GW: 吐出首 Token (打点 first_token Event) 至流式完结
    GW--)OC: 异步批量上报完整 GenAI 属性根 Span
    PF--)OC: 异步上报队列等待与 Prefill 执行 Span
    DC--)OC: 异步上报 KV 拉取与 Decode 迭代 Span
    Note over OC: 轨 1：100% 抽取根 Span Token 流水落 ClickHouse 审计<br/>轨 2：慢请求/报错 100% 留存、常态 2% 抽样入 Tempo
```

当线上触发一次`TTFT = 4.52 s`的长尾慢请求时，尾部采样器（`keep-slow-ttft`）会自动完整保留该条链路并落入`Grafana Tempo`，同时审计轨将其`Token`实结流水`100%`脱敏写入`ClickHouse`。值班工程师在`Grafana Explore`中按`Trace ID`打开火焰瀑布流即可一秒定界：

![AI网关与PD分离推理链路追踪Grafana Tempo瀑布流视图：完整还原跨网关脱敏、EPP路由、Prefill排队阻塞、NIXL跨机KV传输与Decode吐词耗时，并联动展示OpenTelemetry GenAI语义属性与ClickHouse全量审计流水](https://johng.cn/assets/images/grafana-tempo-genai-trace-waterfall-33f28ad12493f46d3480af4b8c3396d4.webp)

从瀑布流与右侧`Span Attributes`抽屉可以清晰看到证据链：网关脱敏与`EPP`语义路由合计仅耗时`42 ms`，但由于`platform.routing.kv_affinity_hit=false`落入了冷实例（`cache_read_input_tokens`仅命中`512 / 4096`），请求在`vllm-deepseek-prefill-pool`内部调度队列足足等待了`3.85 s`（占整条`TTFT`的`85%`），而`Prefill`计算（`550 ms`）与`NIXL RDMA KV`传输（`76 ms`）均正常。由此可直接将排障动作聚焦到`EPP`前缀亲和策略与`Prefill`池扩缩容，避免跨团队盲目扯皮。

## Ubuntu 26.04全链路追踪与审计实践

下面在`Ubuntu 26.04 LTS`集群控制面与推理节点上，落地`OpenTelemetry Collector`双轨分流配置以及`vLLM / SGLang`原生`OTLP`追踪接入。

### 部署双轨分流OpenTelemetry Collector配置

为保证同一`TraceID`的所有父子`Span`汇聚到同一个`Collector`实例完成尾部采样裁决，生产环境需前置一层按`TraceID`做负载均衡（`loadbalancingexporter`）的无状态接入层，随后交由下方核心处理配置`otel-collector-genai-pipeline.yaml`完成隐私剔除、全量审计与智能尾部采样：

```yaml
# otel-collector-genai-pipeline.yaml —— GenAI 全量 Token 审计与慢错请求尾部采样双轨配置
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318

processors:
  # 1. 安全护栏：强制剥离可能误上报的原始对话正文与凭证头，严守零明文隐私红线
  attributes/strip_pii:
    actions:
      - key: gen_ai.prompt
        action: delete
      - key: gen_ai.completion
        action: delete
      - key: http.request.header.authorization
        action: delete

  # 2. 审计轨过滤器：仅保留携带完整租户与实结 Token 账本的 AI 网关入口根 Span
  filter/audit_root_only:
    error_mode: ignore
    traces:
      span:
        - 'attributes["platform.tenant.team_id"] == nil'

  # 3. 排障追踪轨尾部采样器：等待 15s 收齐跨跳 Span 后按四条策略取或裁决
  tail_sampling:
    decision_wait: 15s
    num_traces: 100000
    policies:
      - name: keep-errors
        type: status_code
        status_code: { status_codes: [ERROR] }
      - name: keep-slow-ttft
        type: numeric_attribute
        numeric_attribute:
          key: gen_ai.latency.time_to_first_token
          min_value: 2
      - name: keep-guardrail-blocked
        type: string_attribute
        string_attribute:
          key: finish_reason
          values: ["content_filter", "client_cancelled"]
      - name: baseline-probabilistic
        type: probabilistic
        probabilistic: { sampling_percentage: 2.0 }

  batch:
    send_batch_size: 4096
    timeout: 2s

exporters:
  clickhouse/token_audit:
    endpoint: tcp://clickhouse.observability.svc:9000?dial_timeout=5s&compress=lz4
    database: ai_audit
    traces_table_name: genai_token_audit_spans
  otlp/tempo:
    endpoint: tempo-distributor.observability.svc:4317
    tls:
      insecure: true

service:
  pipelines:
    # 轨道一：100% 零丢单租户级 Token 与延迟审计流水
    traces/audit:
      receivers: [otlp]
      processors: [attributes/strip_pii, filter/audit_root_only, batch]
      exporters: [clickhouse/token_audit]
    # 轨道二：全量慢错链路 + 2% 常态基线火焰图
    traces/debug:
      receivers: [otlp]
      processors: [attributes/strip_pii, tail_sampling, batch]
      exporters: [otlp/tempo]
```

### 接入推理引擎追踪端点与端到端链路核验

在`Ubuntu 26.04 LTS`推理工作节点上，`vLLM`与`SGLang`均已原生支持通过`--otlp-traces-endpoint`自动提取上游网关发来的`traceparent`请求头并上报引擎内部排队与执行子`Span`。以`vLLM`容器启动命令与连通性验证为例：

```bash
# 1. 在 Ubuntu 26.04 推理节点（或 Pod 模板）启动开启原生 OTLP 追踪的 vLLM 实例
export OTEL_SERVICE_NAME="vllm-deepseek-decode-pool"
export OTEL_EXPORTER_OTLP_TRACES_INSECURE="true"

vllm serve /models/cas/sha256-8f3c1a \
  --served-model-name deepseek-v3-fp8 \
  --tensor-parallel-size 8 \
  --otlp-traces-endpoint "grpc://otel-collector.observability.svc:4317"

# 2. 若为 SGLang 推理池，对应开启 --enable-trace 与 --otlp-traces-endpoint：
# python3 -m sglang.launch_server --model-path /models/cas/sha256-8f3c1a \
#   --tp 8 --enable-trace --otlp-traces-endpoint otel-collector.observability.svc:4317

# 3. 在 Ubuntu 26.04 运维终端携带显式 W3C traceparent 发起流式探测请求并核验审计入库
TRACE_ID="$(openssl rand -hex 16)"
SPAN_ID="$(openssl rand -hex 8)"
curl -sN https://ai-gateway.internal.example.com/v1/chat/completions \
  -H "Authorization: Bearer sk-team-search-prod-xxxx" \
  -H "Content-Type: application/json" \
  -H "traceparent: 00-${TRACE_ID}-${SPAN_ID}-01" \
  -d '{"model":"deepseek-v3-fp8","stream":true,"messages":[{"role":"user","content":"简述GPUDirect RDMA原理"}]}' >/dev/null

# 4. 在 ClickHouse 审计库按 TraceID 精确查验实结输入/缓存命中/输出 Token 与首字耗时记录
clickhouse-client --host clickhouse.observability.svc --query \
  "SELECT Timestamp, SpanAttributes['platform.tenant.team_id'] AS team,
          SpanAttributes['gen_ai.response.model'] AS model,
          SpanAttributes['gen_ai.usage.input_tokens'] AS in_tok,
          SpanAttributes['gen_ai.usage.cache_read_input_tokens'] AS cached_tok,
          SpanAttributes['gen_ai.usage.output_tokens'] AS out_tok
   FROM ai_audit.genai_token_audit_spans
   WHERE TraceId = '${TRACE_ID}' FORMAT Vertical"
```

## 总结

面向企业级`AI`网关与大规模分布式推理池的全链路追踪体系，核心价值在于将多跳黑盒透明化并兼顾存储经济性：

1. **采用`OTel Collector`双轨分流化解采样与审计冲突**：审计轨对网关入口根`Span`执行`100%`脱敏落库，保障多租`Token`核销与异常断连追责零漏单；排障轨通过`Tail Sampling`尾部采样`100%`锁定报错与`TTFT`慢请求，将常态健康流量的追踪存储成本降低一个数量级。
2. **统一`OpenTelemetry GenAI`语义规范与`W3C`跨跳上下文**：用标准`gen_ai.*`属性与`traceparent`串联网关鉴权、语义/前缀缓存选点、`PD`分离预填充、跨机`KV`传输与解码吐词全过程，让任何一次首字长尾毛刺都能在单张火焰图上秒级定界到具体组件与排队阶段。

## 参考资料

- [OpenTelemetry Semantic Conventions for Generative AI Systems (`gen_ai`)](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- [OpenTelemetry Collector Contrib: Tail Sampling & Filter Processors](https://github.com/open-telemetry/opentelemetry-collector-contrib)
- [Envoy AI Gateway: Open-Source GenAI Traffic Management & OTel Observability](https://github.com/envoyproxy/ai-gateway)
- [vLLM Documentation: Production Metrics & OpenTelemetry Tracing](https://docs.vllm.ai/en/latest/)
- [SGLang: Fast Serving Framework for Large Language Models & Tracing Guide](https://github.com/sgl-project/sglang)
- [Grafana Tempo: High-Scale Distributed Tracing Backend](https://github.com/grafana/tempo)
- [W3C Trace Context Specification (`traceparent` & `tracestate`)](https://www.w3.org/TR/trace-context/)
