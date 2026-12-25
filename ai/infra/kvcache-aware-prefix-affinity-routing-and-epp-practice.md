---
title: "69 | 大模型KVCache感知前缀亲和路由：事件目录、EPP协议与防热点打分"
url: "https://johng.cn/ai/infra/kvcache-aware-prefix-affinity-routing-and-epp-practice"
markdown_url: "https://johng.cn/ai/infra/kvcache-aware-prefix-affinity-routing-and-epp-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-16"
updated: "2026-11-16"
description: "多副本推理沿用传统轮询会把前缀KV缓存命中率打散，盲目硬亲和又易引发热点排队雪崩。系统剖析前缀复用物理边界与Token命中度量，对比主流开源路由方案，详述ZMQ事件目录、EPP协议、PD分离适配与防热点软亲和参考实现。"
keywords: ["千卡集群实战", "KVCache感知路由", "前缀亲和路由", "Prefix Caching", "会话保持策略", "Gateway API Inference Extension", "InferencePool", "Endpoint Picker", "EPP协议", "ZMQ缓存事件", "llm-d Router", "Kthena Router", "AIBrix", "NVIDIA Dynamo", "软亲和联合打分", "PD分离路由", "LMCache与Mooncake", "Ubuntu 26.04实战"]
---

# 69 | 大模型KVCache感知前缀亲和路由：事件目录、EPP协议与防热点打分

## 轮询撕裂缓存与双层路由定位

![盲目轮询两大算力黑洞与双层接力智能路由全景：前缀缓存撕裂与旗舰算力空烧痛点及Envoy ExtProc语义路由接力KVCache感知端点选择](https://johng.cn/assets/images/image-d60e7c9f6aeb1e41a9cf0d8caf74a753.webp)

在前面陆续落地了[企业级`AI`网关鉴权与计量](https://johng.cn/ai/infra/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice)、[企业级`AI`网关流量控制与容错](https://johng.cn/ai/infra/enterprise-ai-gateway-traffic-control-resilience-and-isolation)、[多机推理与`PD`分离编排](https://johng.cn/ai/infra/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling)、[在线推理弹性伸缩与无损缩容](https://johng.cn/ai/infra/inference-autoscaling-and-sse-graceful-draining)以及[在线推理灰度发布与假死自愈](https://johng.cn/ai/infra/inference-canary-release-warmup-and-self-healing)之后，平台已经具备了安全计量入口、多维流控容错、跨机分离池与高可用自愈底座。然而，当请求真正准备转发给后端多副本无状态推理池时，如果沿用传统微服务的随机或轮询（`Round-Robin`）负载均衡，生产集群立刻会面临两处巨大的算力黑洞：

- **轮询打散彻底摧毁多轮对话与`Agent`前缀缓存**：一个部署了`8`个无状态[`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang)副本的推理池，用户第`1`轮携带`20K`代码仓库背景落在`Pod-0`算出了热乎的`Prefix KV Cache`，第`2`轮追问却被轮询甩到显存空空的`Pod-3`——`Pod-3`被迫重新完整执行一遍`20K`提示词的`Prefill`计算，令集群理论前缀命中率骤降至`1/N`（仅`12.5%`），不仅首字延迟（`TTFT`）居高不下，更将宝贵的算力反复消耗在重复读前文上；
- **全量流量无脑打向旗舰模型造成数倍卡时浪费**：线上请求中往往存在大量格式转换、常规摘要或简单问答，轻量模型池即可低延迟承接；若不加甄别统统发往高成本的`72B / MoE`旗舰模型池，整体卡时消耗将成倍抬升。

为此，大仓`aigateway`模块在南北向网关与无状态推理池之间设计了**“先选对模型梯队、再选准最优缓存副本”**的双层智能推理路由体系：上层由混合模型语义路由依据隐私合规与任务复杂度将请求分诊至恰当的逻辑模型池；下层由集群内**`KVCache`感知前缀亲和路由器**在目标模型池的多个健康副本（或`PD`分离角色池）中挑选最合适的执行端点。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 22, "rankSpacing": 44, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    Req["<b>业务流式推理请求</b><br/>穿过网关鉴权与两阶段 Token 预冻"]

    subgraph Upper ["<span style='white-space:nowrap'><b>上层路由（下一篇展开）：混合模型语义路由</b>（跨异构模型池选模）</span>"]
        direction LR
        Sem["<b>合规硬约束 + 复杂度分诊</b><br/>锁定目标逻辑模型池（如 14B 池 / 72B 池 / 内网池）"]
    end

    subgraph Lower ["<span style='white-space:nowrap'><b>下层路由（本篇核心）：集群内 KVCache 感知前缀亲和路由</b>（单模型池内选点）</span>"]
        direction LR
        Idx["<b>ZMQ KV 事件精确目录</b><br/>对齐 Tokenizer 块哈希与在途预测补盲"] --> Filter["<b>硬过滤与 Fail-Open 兜底</b><br/>健康 · 假死隔离 · LoRA · 过载红线"] --> Score["<b>防热点软亲和联合打分</b><br/>有效前缀收益 · 排队 · 显存 · 在途并发"] --> Target["<b>有序候选 Pod 列表</b><br/>首选热缓存健康节点 · 次选首包前重试"]
    end

    Req ==> Upper
    Upper ==>|"<span style='white-space:nowrap'>确定逻辑模型池（InferencePool）后进入集群内端点精选</span>"| Lower

    classDef req fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    classDef up fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#334155;
    classDef lo fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef best fill:#ECFDF5,stroke:#059669,stroke-width:1.8px,color:#065F46;
    class Req req;
    class Sem up;
    class Idx,Filter,Score lo;
    class Target best;

    style Upper fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.2px,color:#475569;
    style Lower fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

紧承前文单池无状态部署、`PD`分离编排与弹性自愈的演进主线，本篇率先深入**单逻辑模型池内的`KVCache`感知前缀亲和路由**，下一篇再进一步抬升至**跨异构模型池的混合模型语义路由**并串联两者的协同治理。

## 前缀复用物理边界与命中度量

![前缀复用物理边界与Token加权命中度量：应用历史与显存物理块辨析、六大破坏暗坑与稳定在前编排及请求命中率陷阱对比](https://johng.cn/assets/images/image-da5eecd8b7873a6ad37053f26dcc00a4.webp)

在设计任何缓存感知路由器之前，必须先把推理引擎内部的物理复用条件和线上评估口径吃透——**路由器只能负责“把请求送到可能存有缓存的实例”，而决定缓存究竟能不能命中的，始终是引擎底层的`Token`序列与显存块生命周期**。

### 聊天历史不等于物理KV缓存

生产排查中最常见的一类认知误区，是把**应用数据库保存的聊天记录**等同于**推理引擎显存里的`Prefix KV Cache`**。兼容`OpenAI API`的在线推理接口本质上是无状态的：第`2`轮追问到达时，应用层把“系统提示词 + 工具声明 + 第`1`轮问答 + 本轮新问题”拼成长提示词发给模型；数据库记住文字只保证模型“知道前文说了什么”，并不会自动免除`GPU`对历史文本的重复`Prefill`计算。

以`vLLM`的自动前缀缓存（`Automatic Prefix Caching`）和`SGLang`的`RadixAttention`为例，引擎将输入的`Token ID`序列按固定分页大小（如每`16`个`Token`为一个物理块）切分，并把**“前序父块哈希 + 当前块`Token ID`序列 + 模型/隔离盐元数据”**联立计算为链式指纹。受自回归因果注意力（`Causal Attention`）约束，只要前面任意一个`Token`发生变化，其后所有物理块的`K/V`张量都会失效。

因此，一次请求想真正复用`Prefix KV Cache`，必须同时满足以下六项物理边界条件，任何一项被破坏都会导致命中率归零：

| 物理复用条件 | 生产常见破坏暗坑 | 工程规避规范 |
| :--- | :--- | :--- |
| **严格字节与`Token`连续前缀一致** | 把每秒跳动的`current_time`、随机`trace_id`或用户状态插在系统提示词最开头 | 严格遵循**“稳定静态内容在前、动态易变内容在后”**，把静态系统提示、长文档与固定规则置顶，将时间戳与动态上下文挪至最后一条用户消息尾部 |
| **结构化声明与模板确定性** | 工具调用（`Tools / Function Calling`）列表顺序随机变化、序列化`JSON`键序不稳定，或聊天模板/`BOS`/`EOS`特殊标记版本不一致 | 客户端与网关统一按字典序规范化序列化工具清单与`JSON`参数，跨灰度版本锁定一致的`Chat Template`与分词器 |
| **历史上下文保持只追加不改写** | 中途对历史对话做滑动窗口裁剪、插入摘要总结或改写早期轮次内容，导致前半段前缀断裂 | 长会话优先采用前缀稳定的分段归档策略，避免每轮微小滑动裁剪破坏整段热前缀 |
| **相同模型执行与`LoRA`身份** | 权重版本、量化精度（`BF16` vs `FP8`）、[`LoRA`](https://github.com/vllm-project/vllm)适配器或租户缓存隔离盐（`cache_salt`）不同 | 块哈希指纹必须绑定模型版本、`LoRA ID`与租户隔离盐，绝不跨适配器或多租安全域混用`KV Cache` |
| **物理块边界完整对齐** | 公共前缀尾部不足一个完整物理块（如`block_size = 16`下多出`7`个零散`Token`） | 尾部不足一整块的部分仍需重算，静态系统提示与共享知识库模板尽量维持高占比长前缀，摊薄边界损耗 |
| **目标副本仍持有该物理块** | 路由打偏至其他`Pod`，或原`Pod`因显存紧张触发`LRU`淘汰、重启缩容 | 依托缓存感知路由将请求导向持有热块的健康副本，并在显存压力过高时及时横向扩容或卸载共享层 |

### 请求命中率陷阱与核心观测指标

上线缓存感知路由后，切忌只盯着“有多少比例的请求触发了缓存命中”来验收效果。工程上必须严格区分两种统计口径：

```text
请求命中率（Request Hit Rate） = 至少命中一个缓存块的请求数 ÷ 可缓存请求总数

Token 加权命中率（Token Hit Rate） = ∑ 所有请求命中的缓存输入 Token 数 ÷ ∑ 所有请求的总输入 Token 数
```

假设线上`100`条请求各带`12,000 Token`输入，由于系统提示词里夹了动态字段，每条请求只在最开头命中了`16 Token`——此时**请求命中率高达`100%`**，看上去一片繁荣，但真实**`Token`加权命中率仅有`0.13%`**，对削减`Prefill`计算量和降低`TTFT`几乎毫无帮助。

在`vLLM`与网关联动观测体系中，平台统一按`Token`加权口径（如直接聚合网关尾帧上报的`cached_tokens / prompt_tokens`）联合底层引擎`Prometheus`指标做闭环验收：

| 观测指标名称 | 所属层级 | 核心诊断含义与调优指向 |
| :--- | :--- | :--- |
| `vllm:prefix_cache_hits_total` / `prefix_cache_queries_total` | 推理引擎 | 两者的增量比值反映引擎侧真实物理块命中率，用于验证路由指引是否真正落袋 |
| `vllm:prompt_tokens_total`与网关`cached_tokens` | 网关 + 引擎 | 核算跨租户真实`Token`加权缓存命中率，并直接驱动前文网关的缓存折扣与下游成本归因 |
| `vllm:kv_cache_usage_perc` | 推理引擎 | 实时反映`HBM`分页缓存占用水位；持续高于`85% ~ 90%`意味着热块正在被高频`LRU`驱逐，即便路由精准也会频频失效 |
| `vllm:num_requests_waiting` | 推理引擎 | 反映副本等待队列积压深度，是路由软亲和惩罚项与防热点雪崩的关键信号 |
| `vllm:time_to_first_token_seconds`（`P50 / P95 / P99`） | 端到端 | 最终用户体验验收指标；若命中率升了但`P99 TTFT`反而恶化，通常说明亲和权重过高引发了单点热点排队 |

## 缓存感知路由演进与主流选型

![缓存感知路由三代演进、六大云原生开源路由能力图谱与LMCache和Mooncake分布式共享缓存协作边界](https://johng.cn/assets/images/image-1-aac853c233ae346aea8f4c7ccdae32b1.webp)

### 从会话粘滞到ZMQ事件目录的三代演进

围绕“怎样把具备相同前缀的请求送到持有热`KV Cache`的副本，同时不打爆单卡”，工业界由浅入深演化出三代技术路线，接入成本与缓存可见精度逐级递进：

| 演进路线 | 核心实现机制 | 核心优势 | 工程局限与失真来源 | 适用场景边界 |
| :--- | :--- | :--- | :--- | :--- |
| **第一代：`Header`一致性哈希粘滞** | 读取`x-session-id`或用户标识，通过`Ring Hash`、`Maglev`或`Rendezvous Hash`固定映射至某`Pod` | 路由器完全无状态、多副本结果天然一致、改造成本最低 | 完全看不懂提示词内容，**无法跨不同用户共享公共系统提示词与长文档前缀**；大客户单会话高并发或热点会话极易打爆单卡 | 常规点对点短对话业务的早期快速止血基线 |
| **第二代：网关近似前缀树路由** | 路由器将输入按固定字符或`Token`块切分，建立带`TTL`与`LRU`容量的近似前缀索引树，根据历史转发记录推测缓存落点 | 无需侵入推理引擎即可支持跨会话共享公共长前缀，天然适配多类异构引擎 | 路由器记下的是“请求曾发往哪”，而非“缓存此刻还在哪”；请求失败未落盘、引擎`LRU`提前淘汰、`Pod`重启或多网关副本各自局部视图都会导致索引漂移 | 中等规模多副本池、`RAG`共享长文档，或引擎暂不支持事件广播的场景 |
| **第三代：`ZMQ KV Events`精确目录** | 推理引擎通过[`ZeroMQ`](https://github.com/zeromq/libzmq)实时向外广播物理块的存入与驱逐事件，路由器或独立索引器维护全集群近似实时的精确前缀分布目录 | **精准掌握跨副本物理前缀块生命周期**，支持任意粒度跨会话前缀复用，极大消除近似索引的淘汰盲区 | 依赖引擎事件广播协议、严格一致的分词器与块哈希规则，需要运维事件通道、序列号重放与冷启动恢复链路 | **长上下文`Agent`高频工具循环、大并发多副本推理池与`PD`分离集群** |

需要注意的是，上述三代路线并非非此即彼的割裂替代，而是可平滑演进的光谱：业务初期无事件通道时可先启用第二代近似前缀索引快速收获大部分跨会话复用收益，待推理池扩大至十余副本以上或`Agent`长前缀占比显著攀升时，再切换至第三代`ZMQ`事件目录消除漂移损耗。

### 六大主流开源方案与共享缓存层边界

在云原生推理生态中，多家开源项目围绕上述路线形成了各有侧重的工程实现。理解它们在“标准接口契约”“调度算法实现”和“跨节点共享缓存层”三个维度上的真实边界，是避免架构拼装踩坑的关键：

| 开源项目 | 架构定位与路由接入形态 | 前缀状态来源 | 负载联合与`PD`分离能力 | 适用场景定位 |
| :--- | :--- | :--- | :--- | :--- |
| **[`Higress`](https://github.com/higress-group/higress)**（`ai-endpoint-picker`） | 运行在网关数据面进程内的`Wasm`插件，通过`override host`直接选定后端，零跨进程`RPC`开销 | 插件本地近似前缀索引（多网关副本间不自动共享） | 支持队列、`KV`利用率、本地并发与`LoRA`联合加权，内置`Fail-Open`降级 | 已采用`Higress`、追求极短接入链路且可接受近似索引的中小规模集群 |
| **[`Gateway API Inference Extension`](https://github.com/kubernetes-sigs/gateway-api-inference-extension)** | **`Kubernetes`官方标准化接口契约**，定义`InferencePool`资源与基于`Envoy ExtProc`的端点选择协议（`EPP`） | 协议本身不绑定算法；官方参考`EPP`默认采用基于字符分块的近似前缀索引 | 协议原生支持返回**有序候选列表**、首包前按序重试及可插拔打分器 | 希望将网关转发与推理调度解耦、兼容多种可替换`EPP`实现的云原生平台 |
| **[`llm-d Router`](https://github.com/llm-d/llm-d-router)** | 遵循`Gateway API EPP`标准的模块化插件流水线（`DataProducer → Filter → Scorer → Picker`） | 同时支持本地近似索引与订阅`vLLM / SGLang` `ZMQ KV Events`的精确前缀插件 | 原生支持软/硬会话亲和插件、多信号加权与**`PD`分离双阶段独立流水线** | 全面拥抱`Kubernetes Gateway API`、需要渐进从近似升级至事件目录与`PD`分离的中大型平台 |
| **[`AIBrix`](https://github.com/vllm-project/aibrix)** | 面向`vLLM`的云原生控制面，其原生网关插件经`Envoy ExtProc`提供路由（亦可切换外接标准`EPP`） | 支持本地`PrefixHashTable`预测与基于`ZMQ +`远程分词器的`KV Event Sync` | 内置`Rendezvous Hash`会话键、基于均值与标准差的负载护栏及容量混合打分 | 以`vLLM`与多`LoRA`复用为主、希望在同一插件内灵活切换多策略的推理专群 |
| **[`NVIDIA Dynamo`](https://github.com/ai-dynamo/dynamo)** | 面向分离式分布式推理的运行时框架与路由层 | 默认消费引擎`KV Events`（支持`--no-router-kv-events`回退预测），**区分`GPU / Host / Disk / Shared`多层缓存** | 以**剩余工作量成本函数**综合估算未命中`Prefill`、积压、`Decode`占用与跨层搬运抵扣，原生适配`PD`分离 | 多级分层缓存、超长上下文且对精细剩余工作量估算与`NIXL`联动要求极高的集群 |
| **[`Kthena Router`](https://github.com/volcano-sh/kthena)** | `Volcano`生态下独立的`Go`高性能推理路由器，围绕`ModelRoute / ModelServer`声明式管理流量 | 支持前缀缓存感知与`KV`显存占用感知打分插件 | 原生深度衔接`Kthena ModelServing`与`xPyD`分离池，支持`NIXL / Mooncake`连接器协调 | 已落地`Volcano + Kthena`统一编排的训推一体集群 |

此外，在架构讨论中还需明确区分**“缓存感知路由层”**与**“分布式分层共享`KV Cache`层”**（典型代表为[`LMCache`](https://github.com/LMCache/LMCache)与[`Mooncake Store`](https://github.com/kvcache-ai/Mooncake)）的互补关系：
- **缓存感知路由层解决的是“把请求搬去缓存所在节点”**：零大体积张量拷贝，直接命中`GPU HBM`本地热块，延迟最低；但受限于单机显存容量，一旦副本重启、缩容或突发高并发跨节点溢流，本地显存块仍会丢失。
- **分布式共享缓存层解决的是“把缓存搬去请求所在节点”**：通过独立多进程服务将低频`KV Cache`异步卸载至主机`DRAM`、本地`NVMe`或跨机`RDMA`内存池，让`KV Cache`脱离单一引擎进程生命周期并支持跨节点`P2P`直读。
- **二者的工程黄金协作原则是“本地路由命中优先 + 远端加载按盈亏线兜底”**：远端加载仍需经历索引查表、网络传输与写回`GPU HBM`，对于只有几百`Token`的短前缀，跨网搬运反而比本地重算更慢；只有当公共前缀足够长（如数千至数万`Token`）且具备高速`RDMA`带宽时，远端加载才具显著正收益。因此即使部署了`LMCache`或`Mooncake`，上层依然必须依靠`KVCache`感知路由优先争取免费、零搬运的`GPU HBM`本地命中。

结合前文已落地的`Envoy AI Gateway`、`InferenceObjective`优先级分级与`Volcano + Kthena`编排体系，**本专栏在集群内`KVCache`感知路由层选用「[`Gateway API Inference Extension`](https://github.com/kubernetes-sigs/gateway-api-inference-extension)（`InferencePool v1 + EPP`）标准接口契约 + [`llm-d Router`](https://github.com/llm-d/llm-d-router)流水线基座（大仓`aigateway/epp`遵循同一`EPP`协议做插件化与定制扩展）」的组合路径**：
- **接口层锚定`Gateway API Inference Extension`（`InferencePool v1 + EPP`）**：与前文南北向`Envoy Gateway` / `Envoy AI Gateway`及`InferenceObjective`声明式治理天然贯通，既将高并发流量转发面与选点算法彻底解耦，又原生具备返回有序候选列表、首包前安全重试与`FailOpen`故障降级能力；
- **实现层基于`llm-d Router`流水线与大仓`Go EPP`扩展落地精确路由**：官方参考`EPP`默认仅提供基于字符分块的近似前缀索引，而长上下文与多副本池需要第三代`ZMQ KV Events`精确目录与`PD`分离双阶段选点——`llm-d Router`严格遵循标准`EPP`协议且原生提供`DataProducer → Filter → Scorer → Picker`模块化流水线与`ZMQ`事件插件，大仓`aigateway/epp`在此标准契约下以`Go`扩展接入平台自有的摘流隔离标签（`platform.ai/traffic-isolated`、`platform.ai/draining`）、多`LoRA`约束与修正版防热点软亲和打分；
- **其余开源方案与共享缓存层的适用边界**：已在`Volcano + Kthena`体系下部署`Kthena ModelServing`（`xPyD`分离池）且希望由同一生态统一承接编排与路由、精简外挂组件栈的集群，可直接选用兼容`InferencePool`的**`Kthena Router`**；已采用`Higress`且偏好零跨进程`Wasm`插件的中小规模集群适用**`Higress`**（`ai-endpoint-picker`）；以`vLLM`多`LoRA`与独立控制面为主的推理专群适用**`AIBrix`**；强依赖多级分层缓存剩余工作量估算与`NIXL`深度联动的分离式专池可评估**`NVIDIA Dynamo`**；而**`LMCache`**与**`Mooncake Store`**则定位为面向超长公共前缀与跨节点溢流场景的**按需扩展共享缓存层**，与本层路由形成“本地命中优先、远端加载兜底”的互补协同。

## ZMQ事件目录、EPP协议与软亲和

![ZMQ精确目录五大工程边界、Gateway API InferencePool v1两阶段防热点软亲和打分及PD分离双阶段路由适配](https://johng.cn/assets/images/image-1-1f54bfe09f588b42f20af3a53d80cc79.webp)

基于上述选型，在大仓`apps/backend/internal/service/aigateway/epp`模块落地中，下文围绕**「`ZMQ KV Events`精确目录 + `Gateway API Inference Extension`（`InferencePool v1 + EPP`） + 防热点软亲和联合打分」**展开核心工程设计——该流水线与`llm-d Router`的`Filter → Scorer → Picker`分层架构保持一致，并可无缝衔接后端`Deployment`单机池与`Kthena ModelServing`分离池。

### ZMQ缓存事件生命周期与五大工程边界

当`vLLM`同时启用`--enable-prefix-caching`与`--kv-events-config`时，引擎内部`BlockManager`会在每个调度步末尾异步汇总物理块变更，经`ZeroMQ PUB`套接字向外发布三类核心事件：
- **`BlockStored`**：记录新写入`HBM`的物理块哈希列表、父块哈希、起始`Token`摘要、块尺寸与所属存储媒介，索引器据此建立`blockHash → Pod`映射；
- **`BlockRemoved`**：记录因显存压力被`LRU`淘汰的物理块哈希集合，索引器立即摘除陈旧记录，避免路由继续往已失配副本导流；
- **`AllBlocksCleared`**：当引擎执行全量缓存重置（如热切权重、异常恢复）时广播清空信号，索引器一次性擦除该`Pod`名下全部映射。

为保障高并发下的事件可靠性，`vLLM`的`KVEventsConfig`提供了多个关键生产参数：

| 参数字段 | 默认值 / 示例 | 生产调优与可靠性作用 |
| :--- | :--- | :--- |
| `enable_kv_cache_events` | `true` | 开启物理块生命周期追踪与事件发射 |
| `publisher` | `"zmq"` | 指定使用`ZeroMQ`异步非阻塞发布通道，不拖慢推理主循环 |
| `endpoint` | `"tcp://*:5557"` | 实时事件广播端口（多数据并行`DP Rank`场景下引擎会按基准端口自动偏移） |
| `replay_endpoint` | `"tcp://*:5558"` | **事件重放端口**（基于`ZMQ ROUTER`）；当索引器检测到事件序列号缺口时可主动拉取历史窗口补齐 |
| `buffer_steps` | `10000` | 引擎内存中保留供`replay_endpoint`重放的最近执行步数窗口 |
| `hwm` / `max_queue_size` | `100000` | `ZMQ`高水位与内部待发队列上限；消费端严重滞后时会主动丢弃旧事件保护引擎显存与主线程不阻塞 |
| `topic` | `"kv-events"` | 订阅过滤主题，便于同一事件总线按逻辑模型池或集群隔离路由订阅 |

在生产落地中，架构师必须清醒认识到一个事实：**“精确事件目录”是相对“历史猜测近似索引”而言的，绝不意味着强一致数据库**。以下五道工程边界必须在控制面代码里显式处理：

1. **事件丢包、乱序与冷启动恢复**：网络瞬断或消费端重启会导致目录出现缺口或空白。索引器必须校验每个`Pod`事件流的单调递增序列号——发现跳号时优先向`replay_endpoint`发起区间重放；若重放窗口已过期或`EPP`全新启动，则将该`Pod`标记为“目录预热中”，等待自然流量与后续事件逐步重建，期间绝不阻塞转发。
2. **在途竞态窗口（`In-Flight Predictive Window`）**：`Pod-0`刚被选定去处理一条携带`32K`共享文档的请求，在它真正完成`Prefill`并经`ZMQ`发出`BlockStored`前的`300 ~ 800ms`空窗期内，若同一份文档又涌来`5`条并发请求，纯事件目录此时还看不到`Pod-0`的新块，就会把这`5`条请求打散到另外`5`台机器各自重复计算一遍。成熟实现（如`llm-d Router`）会在路由成功分派的瞬间，向目录中写入一条带极短`TTL`（如`2 ~ 5s`）的**预测在途占位记录**，待真实的`BlockStored`事件到达后平滑转正，超时未达则自动过期清理。
3. **分词器与块哈希严格对齐（核心暗坑）**：这是自研路由最容易踩空的深坑。引擎发出的`BlockStored`块哈希，是用**模型专属`Tokenizer`产出的`Token ID`序列 + 引擎块大小（如`16 Token`）+ 父块哈希 + `LoRA / cache_salt`**算出来的。如果路由层图省事直接对原始字符串按固定字节（例如每`64`字符）切块做`SHA-256`，算出来的哈希值与`vLLM ZMQ`目录中的块指纹**将`100%`无法匹配**！路由器必须加载与对应模型池完全同版本的分词器（或调用本地轻量化分词服务），按完全一致的`block_size`与哈希契约计算块键；当无法分词或协议不兼容时，必须显式降级跳过前缀分而不是胡乱猜值。
4. **多`EPP`副本的视图一致性**：`EPP`服务本身通常部署`2 ~ 3`个副本保障高可用。在事件驱动模式下，每个`EPP`副本均应独立订阅`InferencePool`内全部推理`Pod`的`ZMQ`广播流（或共用一个集中式轻量索引服务），确保任意`EPP`副本都持有完整的全局视图，避免不同网关流量进入不同`EPP`后看到分裂目录。
5. **非阻塞降级底线**：`ZMQ`通道抖动、索引锁竞争或分词超时，绝不能引发推理主链路`5xx`。路由层必须严守`Fail-Open`底线——缓存信号不可用时直接置零，依靠队列与显存水位平稳完成负载均衡。

### Gateway API EPP协议交互时序

为了让数据面网关（如[`Envoy Proxy`](https://github.com/envoyproxy/envoy) / `Envoy AI Gateway`）与智能端点选择算法彻底解耦，[`Gateway API Inference Extension`](https://github.com/kubernetes-sigs/gateway-api-inference-extension)制定了标准化的**端点选择协议（`Endpoint Picker Protocol`）**。其底层复用[`Envoy External Processing`](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/ext_proc_filter)（`ExtProc`）双向`gRPC`流，一次标准请求的完整交互如下：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorderColor": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 20, "width": 144, "height": 50, "messageMargin": 30, "boxMargin": 12, "noteMargin": 10, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant GW as Envoy 网关数据面
    participant EPP as 端点选择器 (EPP)
    participant Idx as ZMQ 前缀目录与<br/>Pod 指标快照
    participant P1 as 首选推理 Pod-0<br/>（热缓存）
    participant P2 as 备选推理 Pod-2<br/>（次优健康）

    GW->>EPP: 经 Envoy ExtProc 双向 gRPC 流送入请求头与请求体
    EPP->>Idx: 校验健康/假死/LoRA，查询对齐分词后的连续前缀命中与队列水位
    Idx-->>EPP: 返回各候选副本命中块数、等待队列、KV 占用与在途并发
    EPP-->>GW: 写入 x-gateway-destination-endpoint 与 envoy.lb 元数据<br/>返回按得分降序排列的有序端点列表 [Pod-0, Pod-2, ...]
    EPP->>Idx: 递增 Pod-0 在途计数并写入短 TTL 预测占位
    GW->>P1: 优先向 Pod-0 发起上游流式请求
    alt Pod-0 首包前连接失败或返回 503（未吐出首个 SSE 分块）
        GW->>P2: 按有序列表顺位重试备选端点 Pod-2
        P2-->>GW: 流式吐出 SSE 响应与尾帧 usage
    else Pod-0 正常承接
        P1-->>GW: 直接命中 Prefix KV Cache，低 TTFT 吐出流式响应
    end
    GW-->>EPP: 响应结束后通过 ExtProc 回调通知实际提供服务的端点
    EPP->>Idx: 释放对应节点在途计数并更新健康反馈
```

这段协议交互中藏着三个直接影响生产稳定性的关键设计：
- **返回有序候选列表而非单个地址**：`EPP`把按综合分降序排列的端点写入标准协议头`x-gateway-destination-endpoint`与`envoy.lb`动态元数据。配合前文[企业级`AI`网关流量控制与容错](https://johng.cn/ai/infra/enterprise-ai-gateway-traffic-control-resilience-and-isolation)的“首包前安全重试”原则，当首选`Pod-0`恰巧瞬时建连失败或刚进入摘流排水态时，网关无需二次回调`EPP`，直接按序切换至`Pod-2`完成无感容错；
- **明确的流控与过载状态码语义**：当`InferencePool`内无任何健康可用端点时，`EPP`返回`503 Service Unavailable`；当全池均已打满且当前请求属于前文`InferenceObjective`所标记的低优先级可丢弃流量（`Sheddable`）时，可主动返回`429 Too Many Requests`保护高优在线业务；
- **声明式`failureMode: FailOpen`故障降级**：在`InferencePool`清单中配置`endpointPickerRef.failureMode: FailOpen`后，即便`EPP`进程自身短暂重启或超时，`Envoy`也会自动降级为原生负载均衡继续把流量发往池内健康`Pod`，避免智能路由沦为单点故障源。

### 防热点软亲和评分修正与PD分离适配

在设计评分算法前，必须先厘清工程讨论中极易混为一谈的四个“亲和/过滤”概念：

| 概念 | 生效阶段 | 决定对象 | 行为语义 |
| :--- | :--- | :--- | :--- |
| **`Kubernetes`调度软亲和** | 创建或重调度`Pod`时 | `Pod`落在哪台物理服务器 | 仅影响容器部署位置，与线上每次推理请求的转发无关 |
| **请求路由硬过滤** | 每次请求评分之前 | 排除不可用候选副本 | **安全与正确性红线**（不健康、假死隔离、`LoRA`不匹配、严重过载），一票否决 |
| **请求路由硬亲和** | 每次请求选点时 | 把候选池锁死为绑定单副本 | 只要原`Pod`活着就必须发给它；**高并发共享文档场景下极易引发排队雪崩** |
| **请求路由软亲和** | 每次请求选点时 | 给热缓存副本加分并与负载博弈 | **优先选热缓存副本，但排队拥塞时自动溢出至空闲副本孵化新热缓存** |

为什么生产环境**严禁对公共长前缀做无脑硬亲和**？试想某份全公司共用的`20K`规章制度文档恰好缓存在`Pod-0`上，早高峰瞬间涌入`200`名员工同时提问——如果全部硬绑`Pod-0`，第`200`条请求在队列里干等`15`秒的排队耗时，早已远超把它分流到空闲`Pod-1`花`0.4`秒重新`Prefill`一遍的代价。

因此，高可靠`EPP`选择器遵循**“两阶段硬过滤 + 修正版多信号软亲和评分”**决策：

1. **第一阶段（硬门禁过滤与`Fail-Open`兜底）**：
   - **绝对红线剔除**：剔除未就绪、带有前文自愈模块所打步进假死隔离标签`platform.ai/traffic-isolated: "true"`，或未加载目标`LoRA`适配器的副本；
   - **过载红线剔除**：剔除等待队列与显存水位同时触及雪崩阈值的过载副本（典型阈值按压测水线配置为`waiting > 32`且`kv_usage > 95% ~ 96%`）；若全池均超红线，则自动触发`Fail-Open`兜底，退回全部通过绝对红线的健康副本，从中挑选最轻者承接。
2. **第二阶段（修正版多信号归一化联合评分）**：
   很多简单实现直接拿`hitRatio = matchedBlocks / totalBlocks`乘以高权重，这会埋下一个**隐蔽的短提示词数学陷阱**：一条只有`1`块（`16 Token`）的短问候命中`1/1 = 1.0`，节省的`Prefill`不到`5ms`，却和一条`32K`长文档命中`2000/2000 = 1.0`拿到完全一样的满分缓存加分，结果把大量短请求硬往已经开始排队的节点上凑！

   为此，大仓评分器将缓存收益拆为**“连续命中比例 × 有效长度饱和因子”**，并引入**在途请求数（`InFlightReqs`）**防止指标采集间隙的瞬时惊群：

```text
effective_cache_i = 0                                                   (当 matched_blocks < min_blocks)
                  = (matched_blocks / total_blocks) × min(matched_blocks / ref_blocks, 1.0)

queue_pressure_i  = min((waiting_i + α × inflight_i) / max_waiting, 1.0)

Score_i = w_cache × effective_cache_i
        + w_queue × (1 - queue_pressure_i)
        + w_mem   × (1 - kv_usage_i)
        - w_fail  × recent_failure_rate_i
```

以典型参考参数`w_cache = 3.0`、`w_queue = 2.5`、`w_mem = 1.5`、`w_fail = 2.0`、`min_blocks = 4`（`64 Token`）、`ref_blocks = 64`（`1024 Token`饱和点）、`max_waiting = 32`、`α = 0.5`为例，用一组真实场景数值算例验证其动态自平衡行为（假设请求携带`20K`长上下文、`total_blocks = 1280`，两节点近期故障率均为`0`）：

| 流量阶段 | 候选副本状态 | `effective_cache` | `1 - queue_pressure` | `1 - kv_usage` | 综合得分`Score` | 路由决策与集群效果 |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **轻载日常态** | `Pod-0`：命中`1000`块、`waiting=2`、`inflight=2`、`kv=45%` | `0.781` | `0.906` | `0.550` | **`5.43`** | **选中`Pod-0`**，充分享受热前缀缓存复用 |
| | `Pod-1`：冷缓存命中`0`块、`waiting=0`、`inflight=0`、`kv=15%` | `0.000` | `1.000` | `0.850` | `3.78` | 保留为备选重试端点 |
| **热点突增态** | `Pod-0`：命中`1000`块、`waiting=24`、`inflight=8`、`kv=88%` | `0.781` | `0.125` | `0.120` | `2.84` | 排队与显存惩罚压过缓存加分，主动避让 |
| | `Pod-1`：冷缓存命中`0`块、`waiting=1`、`inflight=2`、`kv=20%` | `0.000` | `0.938` | `0.800` | **`3.55`** | **溢出至`Pod-1`**，迅速在集群内孵化出第`2`个热缓存副本 |

当线上进入前文[多机推理与`PD`分离编排](https://johng.cn/ai/infra/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling)落地的**`xPyD`分离式推理架构**时，前缀亲和路由不再只选一个`Pod`，而是演进为**双阶段独立评分流水线**（与`llm-d Router`、`NVIDIA Dynamo`及`Kthena Router`的分离式路由理念一脉相承）：
- **`Prefill`池选点（高缓存权重 + 低计算排队权重）**：`Prefill`实例的核心成本就是重算长提示词，因此重点调高`w_cache`与待处理`Prefill Token`排队权重，优先把请求导向显存中已缓存该前缀且`Prefill`队列较短的`Prefill`副本；
- **`Decode`池选点（高显存裕度权重 + 低并发`Batch`权重）**：`Decode`实例通过`NIXL / Mooncake`经跨机`GPUDirect RDMA`零拷贝接收`Prefill`移交的`KV Cache`，并不依赖本地是否存过历史前缀——因此`Decode`阶段应将`w_cache`降为`0`，把权重集中在**剩余`KV`显存裕度`1 - kv_usage`**、**当前活跃解码序列数**以及**与所选`Prefill`实例位于同一叶交换机（`Same Leaf / HyperNode`）的拓扑亲和加分**上，确保跨机`KV`直传线速稳定且吐词`ITL`零毛刺。

## Ubuntu 26.04部署实战与参考代码

### vLLM事件广播与InferencePool v1清单

在`Ubuntu 26.04 LTS`推理集群中，先为推理引擎开启自动前缀缓存与完整的`ZMQ KV Events`广播（含重放端口与主题隔离），再使用稳定版[`Gateway API Inference Extension`](https://github.com/kubernetes-sigs/gateway-api-inference-extension)（`inference.networking.k8s.io/v1`）声明`InferencePool`与上游`HTTPRoute`绑定清单：

```yaml
# inference-pool-v1-and-route.yaml —— Gateway API Inference Extension v1 推理池与 HTTPRoute 绑定清单
apiVersion: inference.networking.k8s.io/v1
kind: InferencePool
metadata:
  name: qwen25-72b-pool
  namespace: ws-infer-prod
spec:
  selector:
    matchLabels:
      app: qwen25-72b-fp8-infer
      serving.platform.ai/role: colocated # PD 分离场景下分别对应 prefill / decode 角色池
  targetPorts:
    - number: 8000
  appProtocol: http
  endpointPickerRef:
    group: ""
    kind: Service
    name: kv-aware-epp-service # 指向遵循 EPP 协议的 llm-d Router 扩展或大仓 aigateway/epp gRPC 服务
    port:
      number: 9002
    failureMode: FailOpen # EPP 短暂异常时自动降级为 Envoy 默认均衡，守住高可用底线
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: qwen25-72b-route
  namespace: ws-infer-prod
spec:
  parentRefs:
    - name: ai-inference-gateway
      namespace: ai-gateway-system
  rules:
    - matches:
        - headers:
            - name: x-selected-model # 承接上层语义路由或网关解析后的目标逻辑模型名
              value: qwen2.5-72b-instruct
      backendRefs:
        - group: inference.networking.k8s.io
          kind: InferencePool
          name: qwen25-72b-pool
          weight: 100
```

在后端无状态`vLLM`推理容器的启动参数中，同步开启前缀缓存与带重放缓冲区的`ZMQ`事件广播（容器需向集群内`EPP`网段暴露`5557`与`5558`端口）：

```bash
# vLLM 推理引擎开启自动前缀缓存与 ZMQ 精确事件广播（含断线重放端口与主题过滤）
vllm serve /mnt/nvme-cas/models/qwen2.5-72b-fp8 \
  --served-model-name qwen2.5-72b-instruct \
  --port 8000 \
  --block-size 16 \
  --enable-prefix-caching \
  --kv-events-config '{"enable_kv_cache_events":true,"publisher":"zmq","endpoint":"tcp://*:5557","replay_endpoint":"tcp://*:5558","buffer_steps":10000,"hwm":100000,"topic":"kv-events.qwen25-72b"}'
```

在`Ubuntu 26.04 LTS`终端下发资源清单，并通过引擎指标与`EPP`日志闭环验证真实`Token`级前缀命中提升：

```bash
# 1. 下发稳定版 InferencePool v1 与 HTTPRoute 绑定清单
kubectl apply -f inference-pool-v1-and-route.yaml
kubectl get inferencepool -n ws-infer-prod qwen25-72b-pool -o wide

# 2. 观察 EPP 选点日志中的有效命中块数、队列水位与有序候选结果
kubectl logs -n ai-gateway-system deploy/kv-aware-epp --tail=30 | grep "ranked_endpoints"

# 3. 抽检后端 vLLM 副本真实的物理前缀缓存查询与命中计数
kubectl exec -n ws-infer-prod deploy/qwen25-72b-fp8-infer -- \
  curl -s http://127.0.0.1:8000/metrics | grep -E "prefix_cache_(queries|hits)_total|kv_cache_usage_perc"
```

### ZMQ目录同步与多信号软亲和选择器代码

下面给出大仓`apps/backend/internal/service/aigateway/epp/kv_picker_ref.go`的**核心`Go`参考实现**。代码严格围绕第三代`ZMQ KV Events`精确目录展开：输入采用与推理引擎分词器对齐后的`Token ID`序列按`blockSize`（默认`16`）计算链式块哈希，内置线程安全的事件目录更新（`BlockStored / BlockRemoved / AllBlocksCleared`）与在途短`TTL`预测占位，并在选点阶段完整落实健康/假死摘流/`LoRA`过滤、修正短`Prompt`失真的有效缓存收益、防惊群`InFlightReqs`以及返回**有序候选列表**供网关首包前重试：

```go
// apps/backend/internal/service/aigateway/epp/kv_picker_ref.go
// ZMQ KV 事件精确目录同步与防热点软亲和有序端点选择器参考实现
package epp

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"sort"
	"sync"
	"time"
)

const (
	DefaultBlockSize      = 16   // 与推理引擎 --block-size 保持严格一致
	MinEffectiveHitBlocks = 4    // 至少连续命中 64 Token 才计入缓存加分，避免短 Prompt 评分失真
	SaturationHitBlocks   = 64   // 命中达到 1024 Token 后长度增益饱和为 1.0
	OverloadWaitingLimit  = 32   // 单副本排队雪崩红线
	OverloadKVUsageLimit  = 0.95 // 单副本显存过载红线（可按集群压测水位配置为 0.95 ~ 0.96）
)

type KVEventType string

const (
	EventBlockStored      KVEventType = "BlockStored"
	EventBlockRemoved     KVEventType = "BlockRemoved"
	EventAllBlocksCleared KVEventType = "AllBlocksCleared"
)

// KVEvent 对应推理引擎经 ZMQ PUB 广播的物理 KV 块生命周期事件
type KVEvent struct {
	PodIP       string
	SeqID       uint64
	Type        KVEventType
	BlockHashes []uint64
}

// PrefixIndex 维护全池“块哈希 -> 持有副本集合”的实时目录及短 TTL 在途预测占位
type PrefixIndex struct {
	mu           sync.RWMutex
	podBlocks    map[string]map[uint64]struct{}   // podIP -> 已确认物理块集合
	predictive   map[string]map[uint64]time.Time  // podIP -> 在途预测块过期时间（填补 ZMQ 事件空窗）
	lastSeqByPod map[string]uint64
}

func NewPrefixIndex() *PrefixIndex {
	return &PrefixIndex{
		podBlocks:    make(map[string]map[uint64]struct{}),
		predictive:   make(map[string]map[uint64]time.Time),
		lastSeqByPod: make(map[string]uint64),
	}
}

// ApplyKVEvent 消费 ZMQ 事件更新目录；返回 needReplay=true 时调用方应向 replay_endpoint 拉取缺口事件
func (idx *PrefixIndex) ApplyKVEvent(ev KVEvent) (needReplay bool) {
	idx.mu.Lock()
	defer idx.mu.Unlock()

	if prev, ok := idx.lastSeqByPod[ev.PodIP]; ok && ev.SeqID > prev+1 {
		needReplay = true
	}
	if ev.SeqID > idx.lastSeqByPod[ev.PodIP] {
		idx.lastSeqByPod[ev.PodIP] = ev.SeqID
	}

	blocks, ok := idx.podBlocks[ev.PodIP]
	if !ok {
		blocks = make(map[uint64]struct{})
		idx.podBlocks[ev.PodIP] = blocks
	}
	switch ev.Type {
	case EventBlockStored:
		for _, h := range ev.BlockHashes {
			blocks[h] = struct{}{}
			if pred, exists := idx.predictive[ev.PodIP]; exists {
				delete(pred, h) // 真实事件落盘后平滑替换预测占位
			}
		}
	case EventBlockRemoved:
		for _, h := range ev.BlockHashes {
			delete(blocks, h)
		}
	case EventAllBlocksCleared:
		idx.podBlocks[ev.PodIP] = make(map[uint64]struct{})
		delete(idx.predictive, ev.PodIP)
	}
	return needReplay
}

// RecordPredictiveRoute 在请求刚派发给目标 Pod 时写入短 TTL 预测占位，防止并发首包打散
func (idx *PrefixIndex) RecordPredictiveRoute(podIP string, blockHashes []uint64, ttl time.Duration) {
	idx.mu.Lock()
	defer idx.mu.Unlock()

	expireAt := time.Now().Add(ttl)
	pred, ok := idx.predictive[podIP]
	if !ok {
		pred = make(map[uint64]time.Time, len(blockHashes))
		idx.predictive[podIP] = pred
	}
	for _, h := range blockHashes {
		pred[h] = expireAt
	}
}

// CountContinuousPrefixHits 计算从头严格连续命中的物理块数量（融合已确认目录与未过期在途占位）
func (idx *PrefixIndex) CountContinuousPrefixHits(podIP string, prefixBlocks []uint64, now time.Time) int {
	idx.mu.RLock()
	defer idx.mu.RUnlock()

	confirmed := idx.podBlocks[podIP]
	pred := idx.predictive[podIP]
	matched := 0
	for _, blk := range prefixBlocks {
		if _, ok := confirmed[blk]; ok {
			matched++
			continue
		}
		if exp, ok := pred[blk]; ok && now.Before(exp) {
			matched++
			continue
		}
		break // 自回归因果注意力要求严格从头连续匹配，首处失配后续块不可复用
	}
	return matched
}

type PodEndpointState struct {
	PodIP             string
	Healthy           bool
	Isolated          bool                // 是否已被自愈巡检打上 platform.ai/traffic-isolated 标签
	LoadedLoRAs       map[string]struct{} // 已加载的不可变 LoRA 适配器集合
	WaitingReqs       int                 // 引擎上报的等待队列长度
	InFlightReqs      int                 // 路由器侧实时统计的在途请求数（防瞬时惊群）
	KVCacheUsage      float64             // 0.0 ~ 1.0 分页 KV 显存占用率
	RecentFailureRate float64             // 0.0 ~ 1.0 近期滑动窗失败率
}

type ScoredEndpoint struct {
	PodIP         string
	Score         float64
	MatchedBlocks int
}

// ComputeTokenBlockHashes 对齐引擎分词后的 Token ID 序列，按物理块尺寸计算链式前缀指纹
// 注意：必须由与推理引擎版本一致的 Tokenizer 生成 tokenIDs，切忌直接按字符切片替代分词
func ComputeTokenBlockHashes(modelSalt, loraID string, tokenIDs []int32, blockSize int) []uint64 {
	if blockSize <= 0 {
		blockSize = DefaultBlockSize
	}
	fullBlocks := len(tokenIDs) / blockSize // 仅完整分页块参与前缀缓存索引，尾部残块按引擎规则重算
	if fullBlocks == 0 {
		return nil
	}
	hashes := make([]uint64, 0, fullBlocks)
	var parentHash uint64
	for i := 0; i < fullBlocks; i++ {
		h := sha256.New()
		_ = binary.Write(h, binary.LittleEndian, parentHash)
		_, _ = h.Write([]byte(modelSalt))
		_, _ = h.Write([]byte{0})
		_, _ = h.Write([]byte(loraID))
		start := i * blockSize
		for _, tid := range tokenIDs[start : start+blockSize] {
			_ = binary.Write(h, binary.LittleEndian, tid)
		}
		cur := binary.LittleEndian.Uint64(h.Sum(nil)[:8])
		hashes = append(hashes, cur)
		parentHash = cur
	}
	return hashes
}

// PickRankedEndpoints 执行硬门禁过滤与防热点软亲和评分，返回降序有序候选列表供 EPP 首包前重试
func PickRankedEndpoints(
	idx *PrefixIndex,
	modelSalt, requiredLoRA string,
	tokenIDs []int32,
	pods []PodEndpointState,
) ([]ScoredEndpoint, error) {
	prefixBlocks := ComputeTokenBlockHashes(modelSalt, requiredLoRA, tokenIDs, DefaultBlockSize)

	// 1. 第一阶段：执行绝对红线过滤（健康、非假死隔离、LoRA 匹配）与过载红线过滤
	candidates := make([]PodEndpointState, 0, len(pods))
	fallback := make([]PodEndpointState, 0, len(pods))
	for _, p := range pods {
		if !p.Healthy || p.Isolated {
			continue
		}
		if requiredLoRA != "" {
			if _, ok := p.LoadedLoRAs[requiredLoRA]; !ok {
				continue
			}
		}
		fallback = append(fallback, p)
		if !(p.WaitingReqs > OverloadWaitingLimit && p.KVCacheUsage > OverloadKVUsageLimit) {
			candidates = append(candidates, p)
		}
	}
	if len(candidates) == 0 {
		candidates = fallback // Fail-Open 兜底：全池过载时退回全量合法副本挑选最轻者
	}
	if len(candidates) == 0 {
		return nil, fmt.Errorf("no healthy inference endpoint available for lora=%q", requiredLoRA)
	}

	// 2. 第二阶段：融合长度饱和的缓存有效收益、排队与在途防惊群、显存裕度及近期故障惩罚
	now := time.Now()
	ranked := make([]ScoredEndpoint, 0, len(candidates))
	totalBlocks := len(prefixBlocks)
	for _, p := range candidates {
		matched := idx.CountContinuousPrefixHits(p.PodIP, prefixBlocks, now)
		effectiveCache := 0.0
		if totalBlocks > 0 && matched >= MinEffectiveHitBlocks {
			hitRatio := float64(matched) / float64(totalBlocks)
			lengthScale := min(float64(matched)/float64(SaturationHitBlocks), 1.0)
			effectiveCache = hitRatio * lengthScale
		}
		effectiveQueue := float64(p.WaitingReqs) + 0.5*float64(p.InFlightReqs)
		queuePressure := min(effectiveQueue/float64(OverloadWaitingLimit), 1.0)

		score := 3.0*effectiveCache +
			2.5*(1.0-queuePressure) +
			1.5*(1.0-p.KVCacheUsage) -
			2.0*p.RecentFailureRate

		ranked = append(ranked, ScoredEndpoint{
			PodIP:         p.PodIP,
			Score:         score,
			MatchedBlocks: matched,
		})
	}

	sort.Slice(ranked, func(i, j int) bool {
		if ranked[i].Score == ranked[j].Score {
			return ranked[i].PodIP < ranked[j].PodIP // 确定性打破平局，便于观测回放
		}
		return ranked[i].Score > ranked[j].Score
	})
	return ranked, nil
}
```

## 总结

单逻辑模型池内的`KVCache`感知前缀亲和路由，用亚毫秒级的控制面索引与评分计算，换取了长上下文与多轮`Agent`场景下`TTFT`的成倍下降与后端显卡有效吞吐的显著跃升：

1. **守住前缀复用的物理前提与`Token`加权度量口径**：杜绝把动态时间戳和乱序工具定义写在提示词前部，始终以真实`cached_tokens / prompt_tokens`与`P99 TTFT`联合检验路由收益，不被虚高的“请求命中率”误导。
2. **以对齐分词的`ZMQ`事件目录与`Gateway API EPP`标准化选点**：在理解事件丢失重放、在途短`TTL`预测占位、分词器严格一致及多副本视图约束的前提下落地精确目录，依托`InferencePool v1`返回有序候选列表并配置`failureMode: FailOpen`守住高可用底线。
3. **坚持防热点软亲和评分并适配`PD`分离**：用最小命中块门槛修正短提示词评分失真、用在途并发计数防并发惊群，在热点突发时自动溢出孵化多热副本；在`xPyD`分离架构中则按`Prefill`追前缀、`Decode`追显存与同叶拓扑分别评分。

至此，单个逻辑模型池内部已经能够把显存前缀缓存的红利吃干榨净。然而，当企业生产集群同时运行轻量`14B`模型、旗舰`72B / MoE`模型、深度思考模型与内网隐私专用池时，更高一层的调度命题随之浮现：**“面对千差万别的业务请求，如何在毫秒内守住隐私合规底线，并把简单任务精准分流至低成本轻量池、仅让复杂难题动用昂贵旗舰池，同时避免多轮对话跨模型切换把刚建好的`Prefix KV Cache`彻底撕碎？”**下一篇我们将深入拆解**混合模型语义路由架构与跨层缓存协同实践**，为推理服务与`AI`网关平台收官。

## 参考资料

- [Kubernetes Gateway API Inference Extension: InferencePool v1 & Endpoint Picker Protocol](https://github.com/kubernetes-sigs/gateway-api-inference-extension)
- [llm-d Router: Pluggable EPP & Precise Prefix Cache Routing](https://github.com/llm-d/llm-d-router)
- [CNCF Volcano Kthena: ModelRoute & KV-Cache Aware Inference Routing](https://github.com/volcano-sh/kthena)
- [vLLM Prefix Caching & ZeroMQ KV Events Design Guide](https://docs.vllm.ai/en/latest/design/prefix_caching.html)
- [AIBrix: Cloud-Native vLLM Router & KV Event Sync](https://github.com/vllm-project/aibrix)
- [NVIDIA Dynamo: KV-Aware Routing & Multi-Tier Cost Function](https://github.com/ai-dynamo/dynamo)
- [Higress AI Endpoint Picker Wasm Plugin](https://github.com/higress-group/higress)
- [LMCache: Disaggregated Multi-Tier KV Cache Sharing Layer](https://github.com/LMCache/LMCache)
- [Mooncake: KVCache-Centric Transfer Engine & Distributed Store](https://github.com/kvcache-ai/Mooncake)
- [延伸阅读：大模型推理服务会话保持与KV Cache感知路由原理与选型详解](https://johng.cn/ai/llm-session-affinity-and-kv-cache-aware-routing)
