---
title: "5.7 推理服务与AI网关平台建设"
url: "https://johng.cn/ai/infra/ai-platform-engineering/distributed-inference-and-ai-gateway"
markdown_url: "https://johng.cn/ai/infra/ai-platform-engineering/distributed-inference-and-ai-gateway.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-10-27"
updated: "2026-11-26"
description: "定稿模型进入在线生产后，直面显存碎片、长提示词打断解码、扩缩滞后、流式计费防穿与前缀缓存失配等挑战。先自顶向下立住入口网关至推理池全景架构，再按单机闭环到规模进阶拆解引擎调优、流式AI网关、PD分离、弹性自愈与智能路由。"
keywords: ["千卡集群实战", "平台建设", "推理与网关架构", "无状态模型部署", "Continuous Batching", "PagedAttention", "本地NVMe CAS缓存", "单基座多LoRA复用", "PD分离编排", "NIXL与Kthena", "推理弹性伸缩与自愈", "企业级AI网关", "流式Token计费", "KVCache感知路由", "混合模型语义路由", "线上数据飞轮"]
---

# 5.7 推理服务与AI网关平台建设

## 栏目定位与核心问题

在[模型评测与安全准入平台建设](https://johng.cn/ai/infra/ai-platform-engineering/model-evaluation-and-safety-platform)中，候选模型已经历能力基准、安全红队、防注水私域盲测与`Goodput`阶梯压测的三维硬门禁检验，并在[统一AI资产平台](https://johng.cn/ai/infra/ai-platform-engineering/unified-asset-platform)正式晋升为`Released`不可变制品。接下来，定稿模型正式进入面向终端业务`7×24`小时高并发调用的第五大核心业务子平台——**推理服务与`AI`网关建设域（大仓`apps/backend/internal/service/inference`与`aigateway`模块）**。

与挂载`XSKY MeshFS`高速共享网盘运行批作业的开发训练态不同，在线推理与南北向流量网关严格遵循**“仅消费`Released`不可变制品、纯无状态免挂跨节点共享网盘”**的架构原则，重点解决四大核心业务矛盾：

- **端到端请求流向复杂与无状态单机高效部署难题**：从外部`API`入口到后端显存块横跨四层组件；单实例内部前段`Prefill`算力受限、后段`Decode`显存带宽受限，需组合分页`KV Cache`、量化投机加速、本地`NVMe CAS`防冲突加载与单基座多`LoRA`不可变复用消除显存碎片与冷启动阻塞；
- **超大模型装不进单机与一体化混跑吐词卡顿难题**：面对单机八卡难以容纳的百亿/千亿`MoE`旗舰模型或超长上下文流量，需通过`Prefill / Decode`分离（`PD`分离）与`NIXL / Mooncake`跨机`RDMA KV Cache`零拷贝直传消除长提示词穿插干扰；
- **分钟级冷启动扩缩滞后、跨机灰度撕裂与假活死锁难题**：原生`HPA`利用率失真且单`Pod`发版会拆散`xPyD`通信组，需在控制面落地日历潮汐护栏加等待队列/`KV`双水位弹性扩缩、`ServingGroup`组级原子灰度、步进假死自动摘流与在途`SSE`归零优雅排水；
- **高并发`SSE`长连接计费防穿、前缀缓存失配与大小模型浪费**：传统七层网关看不懂流式`Token`与显存前缀位置，需建设多租虚拟密钥、两阶段`Token`预扣冲正、断连级联取消、双向`PII`护栏，并串联混合模型语义选模与`ZMQ`事件驱动的`KVCache`软亲和选点。

同时，本栏目在全局架构中承担两条关键闭环出口：一是将实结流式`Token`与缓存命中明细实时输出至下一节[智算FinOps成本与效能运营平台](https://johng.cn/ai/infra/ai-platform-engineering/ai-finops-and-cost-governance)完成单百万`Token`真实成本穿透归因；二是将线上真实困难交互样本（`Badcase`）经`PII`脱敏后自动回流至[AI数据处理平台](https://johng.cn/ai/infra/ai-platform-engineering/data-processing-platform)与[模型评测与安全准入平台](https://johng.cn/ai/infra/ai-platform-engineering/model-evaluation-and-safety-platform)，闭合企业大模型持续演进的数据飞轮。

作为整套`AI Infra`中与[开发训练平台与模型流水线建设](https://johng.cn/ai/infra/ai-platform-engineering/distributed-training-and-pipeline)并列的**两大高复杂度核心主战场之一**，本栏目采用**“首篇自顶向下鸟瞰完整请求链路与模块矩阵，中段按引擎原理调优 → 无状态模型部署 → 企业级`AI`网关鉴权计量 → 企业级`AI`网关流控容错先跑通`0`到`1`最小生产闭环，后段再向多机`PD`分离 → 弹性无损缩容 → 灰度发布与假死自愈 → `KVCache`前缀路由 → 混合模型语义路由逐级进阶，末尾按需选装合规护栏与数据飞轮”**的结构，投入**十一篇专章**（十篇核心主干 + 一篇按需选装选修篇）逐一深挖，建议重点精读前十篇核心工程实践，按合规与运营诉求按需选读末篇。

## 知识递进脉络

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 440, "nodeSpacing": 20, "rankSpacing": 46, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Arch ["<span style='white-space:nowrap'><b>① 全局森林视角：端到端流量沙盘与准入契约</b></span>"]
        direction LR
        A0["<b>推理与网关架构设计</b><br/>业务请求四层流向全景 · 五层开源选型<br/>双域功能矩阵 · Released 准入与容量回填"]
    end

    subgraph MVP ["<span style='white-space:nowrap'><b>② 0→1 最小生产闭环（引擎调优 → 无状态单机部署 → AI 网关鉴权计量 → AI 网关流控容错）</b></span>"]
        direction LR
        I0["<b>推理引擎原理与调优</b><br/>连续批处理 · PagedAttention<br/>FP8 量化与主流引擎选型"] ==> I1["<b>无状态模型部署实战</b><br/>S3 CAS 分发 · 卷挂载决策<br/>本地 NVMe 防冲突与多 LoRA"] ==> G1["<b>AI 网关鉴权与计量</b><br/>虚拟密钥鉴权 · 测生环境隔离<br/>两阶段 Token 预冻冲正与缓存折扣"] ==> G1B["<b>AI 网关流控与容错</b><br/>多维限流 · 优先级削峰 · 四段超时<br/>全链路摘流契约 · 重试降级与镜像"]
    end

    subgraph Scale ["<span style='white-space:nowrap'><b>③ 1→N 规模化进阶（多机 PD 分离 → 弹性缩容 → 灰度自愈 → 前缀路由 → 语义路由）</b></span>"]
        direction LR
        I2["<b>多机推理与 PD 分离编排</b><br/>NIXL 跨机 RDMA KV 直传<br/>Dynamo / Kthena 同叶聚拢"] ==> I3["<b>弹性伸缩与无损缩容</b><br/>潮汐双水位 · 防过冲<br/>两阶段 SSE 归零排水"] ==> I4["<b>灰度发布与假死自愈</b><br/>ServingGroup 原子升级<br/>前向预热与熔断闭环"] ==> G2["<b>KVCache 感知前缀路由</b><br/>ZMQ 精确目录 · EPP 协议<br/>防热点打分与 PD 分离适配"] ==> G3["<b>混合模型语义路由</b><br/>ExtProc 合规前置与分级选模<br/>AI 网关去重与多轮防撕裂"]
    end

    subgraph Optional ["<span style='white-space:nowrap'><b>④ 按需选装选修（非 0→1 必选）：合规护栏增强与线上数据运营飞轮</b></span>"]
        direction LR
        G4["<b>AI 网关合规护栏与数据飞轮</b><br/>入向分层 PII 可逆占位脱敏 · 出向重叠滑窗违规拦截<br/>指标正文解耦 · 异步不可逆擦除与训练/盲测互斥双飞轮"]
    end

    Arch ==>|"<span style='white-space:nowrap'>立住全局坐标后，先夯实单机无状态推理并接入流式 AI 网关跑通最小闭环</span>"| MVP
    MVP ==>|"<span style='white-space:nowrap'>最小闭环投产就绪后，面向超大模型与高并发演进分离编排、弹性自愈与智能路由</span>"| Scale
    Scale -.->|"<span style='white-space:nowrap'>外发公有云、公众 C 端强合规或运营闭环按需叠加</span>"| Optional

    classDef c0 fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef s1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef s2 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef opt fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    class A0 c0;
    class I0,I1,G1,G1B s1;
    class I2,I3,I4,G2,G3 s2;
    class G4 opt;

    style Arch fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style MVP fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Scale fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
    style Optional fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
```

十一篇业务模块专章（前十篇为核心主干，末篇为按需选装选修章）的架构覆盖范围与关键参考产出对照如下：

| 栏目文章 | 核心业务模块与设计覆盖范围 | 关键工程要点与参考产出 |
| :--- | :--- | :--- |
| **[推理与网关架构设计：端到端请求链路、全栈开源选型与核心功能矩阵](https://johng.cn/ai/infra/inference-and-ai-gateway-architecture-and-capability-matrix)** | 在线无状态底线与上下游边界、自顶向下四层业务请求流向、五层开源技术栈选型、后端推理服务与前端`AI`网关核心功能模块矩阵，以及`Released`准入与`Model Card`基线回填 | 先自顶向下建立“网关 → 智能路由 → 推理池”全局认知并消除跨平台压测重复，提供`Released`准入与容量基线自动派生`Go`参考代码 |
| **[大模型推理引擎原理与调优：连续批处理、PagedAttention与主流选型](https://johng.cn/ai/infra/llm-inference-engines-continuous-batching-pagedattention-and-quantization)** | `Prefill / Decode`双阶段物理瓶颈、连续批处理与分块预填充、`PagedAttention`与前缀缓存复用、`FP8`量化与投机采样、`vLLM / SGLang / TRT-LLM`架构选型与单实例核心调优参数 | 吃透现代推理引擎内核加速机理与业务分流选型，梳理`vLLM / SGLang`核心运行参数矩阵、`CUDA Graph`显存预留与`/metrics`避坑护栏 |
| **[无状态模型部署实战：本地NVMe CAS、卷挂载选型与多LoRA复用](https://johng.cn/ai/infra/stateless-model-serving-local-nvme-cas-and-multi-lora)** | `S3 CAS`不可变版本治理与`model-fetcher`并发直拉、`Kubernetes`五类卷挂载选型决策、宿主机本地`NVMe`分层目录与跨`Pod`并发写防冲突设计及单基座多`LoRA`不可变复用 | 落实零共享网盘挂载与`subPath`最小权限只读交付规范，提供`Ubuntu 26.04 LTS`独立`NVMe`初始化与单机`4`卡生产`Deployment`完整清单 |
| **[企业级AI网关鉴权与计量：多租虚拟密钥、环境隔离与两阶段Token计费](https://johng.cn/ai/infra/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice)** | `Envoy AI Gateway / Higress / LiteLLM / Bifrost`选型、单向摘要`sk-plat-*`虚拟密钥与出口凭证托管、三维防伪护栏与测生环境分池、高并发缓存秒级吊销与双钥平滑轮换，以及两阶段`SSE Token`预冻冲正与缓存命中折扣 | 守住南北向身份安全边界并堵死长连接预算穿仓漏洞，提供`Ubuntu 26.04`网关`extAuth`隔离清单与虚拟密钥核验及两阶段对账代理`Go`参考代码 |
| **[企业级AI网关流量控制与容错：多维限流、优先级削峰、流式超时与摘流契约](https://johng.cn/ai/infra/enterprise-ai-gateway-traffic-control-resilience-and-isolation)** | `RPM`、输出加权`TPM`与`Max-In-Flight`三维流控及首轮滞后补齐、`InferenceObjective`优先级分层与过载`429`削峰、`SSE`四段式超时与断连级联取消、`draining / traffic-isolated / Outlier Detection`统一三态摘流契约、首包前安全重试与跨池降级及逻辑模型灰度与`RequestMirror`影子流量 | 补齐南北向高可用流控防线并前置立住全链路摘流契约，提供`Ubuntu 26.04`网关流控超时熔断清单及三维限流削峰与摘流容错`Go`参考代码 |
| **[多机推理与PD分离编排：NIXL高速KV直传、Dynamo与Kthena落地](https://johng.cn/ai/infra/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling)** | 一体化混跑瓶颈、`PD`分离与`NIXL / Mooncake`跨机`GPUDirect RDMA`零拷贝`KV`移交、`LWS / AIBrix / NVIDIA Dynamo / Kthena`对比、按`ISL / OSL`核定`xPyD`配比及叶交换机硬拓扑聚拢 | 打通跨机多角色原子成组调度与双链路`RDMA`注入，提供`Ubuntu 26.04`下`Kthena v1.1.0 1P1D`清单与拓扑规格转译`Go`参考代码 |
| **[在线推理弹性伸缩与无损缩容：潮汐双水位、防过冲与SSE优雅排水](https://johng.cn/ai/infra/inference-autoscaling-and-sse-graceful-draining)** | 日历潮汐护栏与多引擎等待队列/`KV`双水位`MAX`快扩慢缩、`WarmingGroups`防过冲、`TTL`临时保底锁与指标断流降级、两阶段`SSE`归零优雅排水、洪峰原地复活及三档`pod-deletion-cost`退卡 | 衔接混部池删除成本底座闭环在线扩缩与无损退场，提供容器优雅停机与`PDB`清单及防过冲弹性与两阶段排水`Go`参考代码 |
| **[在线推理灰度发布与假死自愈：ServingGroup原子升级、前向预热与熔断闭环](https://johng.cn/ai/infra/inference-canary-release-warmup-and-self-healing)** | `ServingGroup`组级原子金丝雀升级（双池网关灰度与`Kthena`单池步进）、自动观测门禁、`startupProbe`一次性真实前向预热与`readinessProbe`防雪崩隔离、双`Token`联合步进假死检测、`Xid`分级及`25%`防雪崩熔断自愈 | 杜绝单`Pod`发版撕裂跨机通信组与`/health`伪健康黑洞吞流，提供分层预热探针清单及灰度门禁、假死判定与熔断`Go`参考代码 |
| **[大模型KVCache感知前缀亲和路由：事件目录、EPP协议与防热点打分](https://johng.cn/ai/infra/kvcache-aware-prefix-affinity-routing-and-epp-practice)** | 聊天历史与物理`Prefix KV Cache`边界、请求与`Token`加权命中率度量、三代演进与六大开源路由及`LMCache / Mooncake`边界、`ZMQ`事件目录与`Gateway API EPP`协议、防热点软亲和打分及`PD`分离路由适配 | 兼顾长上下文首字延迟成倍削减与防热点排队雪崩，提供`Ubuntu 26.04`下`vLLM`事件配置、`InferencePool v1`清单及`ZMQ`目录同步与有序端点选择器`Go`参考代码 |
| **[混合模型语义路由架构与实践：Envoy ExtProc、分级选模与缓存协同](https://johng.cn/ai/infra/hybrid-model-semantic-routing-envoy-extproc-practice)** | 异构模型池选模困局与四层边界、`vLLM Semantic Router`约束优先与八大组件管线、大小模型分级与按需深度思考、`Envoy ExtProc`流式透传、`AI`网关`PII`单次扫描去重与多轮防缓存撕裂粘滞 | 实现隐私不出域与复杂度分级降本的统一控制层并守护底层前缀缓存，提供`v0.3`规范清单、调试预演命令及多轮升级粘滞与安全降级`Go`参考代码 |
| **[AI网关合规护栏与数据飞轮：双向PII脱敏、流式拦截与Badcase回流](https://johng.cn/ai/infra/ai-gateway-pii-guardrails-streaming-moderation-and-badcase-flywheel)**（选修） | 入向正则校验和与`Presidio / LLM Guard`两级`PII`识别及可逆占位脱敏、出向带重叠区滑动窗口拦截与`content_filter`截断、`OpenTelemetry GenAI`指标正文解耦、四类`Badcase`触发捕获与异步不可逆擦除互斥双飞轮 | 按需叠加外发公有云隐私保护、公众`C`端合规拦截与数据评测双飞轮，提供跨`Chunk`流式还原状态机与指纹哈希互斥分流`Go`参考代码 |

## 栏目文章

## 目录导航

- [61 | 推理与网关架构设计：端到端请求链路、全栈开源选型与核心功能矩阵](https://johng.cn/ai/infra/inference-and-ai-gateway-architecture-and-capability-matrix.md)：在线生产流量若混淆离线共享网盘边界或割裂网关治理与后端引擎，极易引发冷启动雪崩、长连接超刷及容量配置失准。自顶向下绘出入口网关至无状态推理池全链路架构，厘清五层开源选型、双域功能矩阵与Released准入基线回填实现。
- [62 | 大模型推理引擎原理与调优：连续批处理、PagedAttention与主流选型](https://johng.cn/ai/infra/llm-inference-engines-continuous-batching-pagedattention-and-quantization.md)：静态批处理与连续显存预留会让在线推理显存浪费超六成，盲目关闭计算图更会拖垮解码延迟。剖析Prefill与Decode双阶段瓶颈、连续批处理、PagedAttention、FP8量化与投机采样，对比三大主流引擎并梳理核心调优参数与避坑准则。
- [63 | 无状态模型部署实战：本地NVMe CAS、卷挂载选型与多LoRA复用](https://johng.cn/ai/infra/stateless-model-serving-local-nvme-cas-and-multi-lora.md)：在线推理若直接挂载跨节点共享网盘极易引爆扩容冷启动风暴，同机多副本并发拉取权重更暗藏文件写冲突风险。拆解S3 CAS不可变版本治理、Kubernetes五类卷挂载选型决策、本地NVMe防冲突路径规划与单基座多LoRA不可变部署实战。
- [64 | 企业级AI网关鉴权与计量：多租虚拟密钥、环境隔离与两阶段Token计费](https://johng.cn/ai/infra/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice.md)：传统七层网关难以防范主密钥泄漏、测生流量串池及长连接流式计费击穿预算。对比主流开源AI网关路线，拆解单向摘要虚拟密钥、三维防伪护栏与测生环境隔离、高并发缓存秒级吊销与双钥轮换，并落地两阶段SSE预冻冲正与缓存折扣对账。
- [65 | 企业级AI网关流量控制与容错：多维限流、优先级削峰、流式超时与摘流契约](https://johng.cn/ai/infra/enterprise-ai-gateway-traffic-control-resilience-and-isolation.md)：高并发大模型入口若仅配单维限流与固定超时，极易遭长文脉冲打穿、长思考误断流及摘流竞态报错。拆解AI网关三维限流、优先级过载削峰、SSE四段超时、全链路摘流契约、首包前重试与跨池降级及灰度影子流量实战落地。
- [66 | 多机推理与PD分离编排：NIXL高速KV直传、Dynamo与Kthena落地](https://johng.cn/ai/infra/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling.md)：超大模型单机显存难容纳，长提示词与解码同卡混跑更会引发吐词卡顿。由浅入深拆解多机协同与PD分离机理、NIXL跨机RDMA零拷贝KV直传、四大编排选型、xPyD配比及同交换机拓扑聚拢，并给出Kthena落地实践。
- [67 | 在线推理弹性伸缩与无损缩容：潮汐双水位、防过冲与SSE优雅排水](https://johng.cn/ai/infra/inference-autoscaling-and-sse-graceful-draining.md)：原生HPA利用率失真难扛大模型分钟级冷启动，直接缩容更会撕裂PD通信组并掐断数十秒在途SSE长连接。设计日历潮汐护栏与队列/KV双水位防过冲弹性控制，并落地两阶段SSE归零优雅排水、洪峰原地复活与三档删除成本精准退卡。
- [68 | 在线推理灰度发布与假死自愈：ServingGroup原子升级、前向预热与熔断闭环](https://johng.cn/ai/infra/inference-canary-release-warmup-and-self-healing.md)：单Pod滚动发版会撕裂跨机与PD分离通信组，端口就绪也不等于计算图已热，而/health返200常掩盖底层GPU步进死锁假活。设计ServingGroup原子灰度与分层前向预热探针，并落地双Token假死判定与防雪崩熔断自愈闭环。
- [69 | 大模型KVCache感知前缀亲和路由：事件目录、EPP协议与防热点打分](https://johng.cn/ai/infra/kvcache-aware-prefix-affinity-routing-and-epp-practice.md)：多副本推理沿用传统轮询会把前缀KV缓存命中率打散，盲目硬亲和又易引发热点排队雪崩。系统剖析前缀复用物理边界与Token命中度量，对比主流开源路由方案，详述ZMQ事件目录、EPP协议、PD分离适配与防热点软亲和参考实现。
- [70 | 混合模型语义路由架构与实践：Envoy ExtProc、分级选模与缓存协同](https://johng.cn/ai/infra/hybrid-model-semantic-routing-envoy-extproc-practice.md)：异构模型并存时，全量流量直打旗舰池会让算力账单翻倍，选模逻辑散落业务代码更易酿成维护失控与隐私漏洞。拆解vLLM Semantic Router分层管线与Envoy ExtProc透传，解决AI网关PII去重与多轮防缓存撕裂。
- [71 | AI网关合规护栏与数据飞轮：双向PII脱敏、流式拦截与Badcase回流](https://johng.cn/ai/infra/ai-gateway-pii-guardrails-streaming-moderation-and-badcase-flywheel.md)：内部隐私外发公有云、流式输出突发违规与线上错题无人沉淀，是AI网关从能用迈向合规演进的三道深水关卡。围绕按需选装的合规增强与运营模块，详解入向分层识别可逆占位脱敏、出向重叠滑窗拦截及脱敏Badcase互斥双飞轮回流实践。
