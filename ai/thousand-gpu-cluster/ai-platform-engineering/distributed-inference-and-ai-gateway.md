---
title: "5.7 推理服务与AI网关平台建设"
url: "https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-inference-and-ai-gateway"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-inference-and-ai-gateway.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-09"
updated: "2026-12-18"
description: "定稿模型进入在线生产后，直面显存碎片、长提示词打断解码、扩缩滞后、流式计费防穿与前缀缓存失配等挑战。先自顶向下立住入口网关至无状态推理池全景架构，再拆解引擎调优、PD分离、弹性灰度自愈、流式AI网关与双层智能路由。"
keywords: ["千卡集群实战", "平台建设", "推理与网关架构", "无状态模型部署", "Continuous Batching", "PagedAttention", "本地NVMe CAS缓存", "单基座多LoRA复用", "PD分离编排", "NIXL与Kthena", "推理弹性伸缩与自愈", "企业级AI网关", "流式Token计费", "KVCache感知路由", "混合模型语义路由", "线上数据飞轮"]
---

# 5.7 推理服务与AI网关平台建设

## 栏目定位与核心问题

在[模型评测与安全准入平台建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/model-evaluation-and-safety-platform)中，候选模型已经历能力基准、安全红队、防注水私域盲测与`Goodput`阶梯压测的三维硬门禁检验，并在[统一AI资产平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/unified-asset-platform)正式晋升为`Released`不可变制品。接下来，定稿模型正式进入面向终端业务`7×24`小时高并发调用的第五大核心业务子平台——**推理服务与`AI`网关建设域（大仓`apps/backend/internal/service/inference`与`aigateway`模块）**。

与挂载`XSKY MeshFS`高速共享网盘运行批作业的开发训练态不同，在线推理与南北向流量网关严格遵循**“仅消费`Released`不可变制品、纯无状态免挂跨节点共享网盘”**的架构原则，重点解决四大核心业务矛盾：

- **端到端请求流向复杂与无状态单机高效部署难题**：从外部`API`入口到后端显存块横跨四层组件；单实例内部前段`Prefill`算力受限、后段`Decode`显存带宽受限，需组合分页`KV Cache`、量化投机加速、本地`NVMe CAS`防冲突加载与单基座多`LoRA`不可变复用消除显存碎片与冷启动阻塞；
- **超大模型装不进单机与一体化混跑吐词卡顿难题**：面对单机八卡难以容纳的百亿/千亿`MoE`旗舰模型或超长上下文流量，需通过`Prefill / Decode`分离（`PD`分离）与`NIXL / Mooncake`跨机`RDMA KV Cache`零拷贝直传消除长提示词穿插干扰；
- **分钟级冷启动扩缩滞后、跨机灰度撕裂与假活死锁难题**：原生`HPA`利用率失真且单`Pod`发版会拆散`xPyD`通信组，需在控制面落地日历潮汐护栏加等待队列/`KV`双水位弹性扩缩、`ServingGroup`组级原子灰度、步进假死自动摘流与在途`SSE`归零优雅排水；
- **高并发`SSE`长连接计费防穿、前缀缓存失配与大小模型浪费**：传统七层网关看不懂流式`Token`与显存前缀位置，需建设多租虚拟密钥、两阶段`Token`预扣冲正、断连级联取消、双向`PII`护栏，并串联混合模型语义选模与`ZMQ`事件驱动的`KVCache`软亲和选点。

同时，本栏目在全局架构中承担两条关键闭环出口：一是将实结流式`Token`与缓存命中明细实时输出至下一节[智算FinOps成本与效能运营平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/ai-finops-and-cost-governance)完成单百万`Token`真实成本穿透归因；二是将线上真实困难交互样本（`Badcase`）经`PII`脱敏后自动回流至[AI数据处理平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/data-processing-platform)与[模型评测与安全准入平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/model-evaluation-and-safety-platform)，闭合企业大模型持续演进的数据飞轮。

作为整套`AI Infra`中与[开发训练平台与模型流水线建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-training-and-pipeline)并列的**两大高复杂度核心主战场之一**，本栏目采用**“首篇自顶向下鸟瞰完整请求链路与模块矩阵，后六篇按引擎原理调优 → 无状态模型部署 → 多机`PD`分离 → 弹性灰度自愈 → 流式`AI`网关 → 双层智能路由因果递进”**的结构，投入**七篇专章**逐一深挖，建议重点精读核心工程实践篇章。

## 知识递进脉络

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 440, "nodeSpacing": 20, "rankSpacing": 46, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Arch ["<span style='white-space:nowrap'><b>① 全局森林视角：端到端流量沙盘与准入契约</b></span>"]
        direction LR
        A0["<b>推理与网关架构设计</b><br/>业务请求四层流向全景 · 五层开源选型<br/>双域功能矩阵 · Released 准入与容量回填"]
    end

    subgraph Serving ["<span style='white-space:nowrap'><b>② 无状态弹性推理底座（引擎调优 → 无状态部署 → 跨机 PD 分离 → 弹性灰度自愈）</b></span>"]
        direction LR
        I0["<b>推理引擎原理与调优</b><br/>连续批处理 · PagedAttention<br/>FP8 量化与主流引擎选型"] ==> I1["<b>无状态模型部署实战</b><br/>S3 CAS 分发 · 卷挂载决策<br/>本地 NVMe 防冲突与多 LoRA"] ==> I2["<b>多机推理与 PD 分离编排</b><br/>NIXL 跨机 RDMA KV 直传<br/>Dynamo / Kthena 同叶聚拢"] ==> I3["<b>弹性伸缩、灰度与自愈</b><br/>潮汐双水位 · 组级原子灰度<br/>假死摘流与 SSE 优雅排水"]
    end

    subgraph Gateway ["<span style='white-space:nowrap'><b>③ 南北向流式治理与双层智能路由收口</b></span>"]
        direction LR
        G1["<b>企业级 AI 网关流式治理</b><br/>虚拟密钥鉴权 · 两阶段 Token 预扣冲正<br/>断连级联取消 · PII 护栏与 Badcase 回流"] ==> G2["<b>大模型智能推理路由</b><br/>ExtProc 混合模型复杂度语义选模<br/>ZMQ KV 事件驱动软亲和端点打分"]
    end

    Arch ==>|"<span style='white-space:nowrap'>立住全局坐标后，自底向上先筑牢无状态弹性推理服务池</span>"| Serving
    Serving ==>|"<span style='white-space:nowrap'>推理池稳态就绪后，收口南北向流式治理与缓存感知路由</span>"| Gateway

    classDef c0 fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef s1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef s2 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class A0 c0;
    class I0,I1,I2,I3 s1;
    class G1,G2 s2;

    style Arch fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style Serving fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Gateway fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

七篇业务模块专章的架构覆盖范围与关键参考产出对照如下：

| 栏目文章 | 核心业务模块与设计覆盖范围 | 关键工程要点与参考产出 |
| :--- | :--- | :--- |
| **[推理与网关架构设计：端到端请求链路、全栈开源选型与核心功能矩阵](https://johng.cn/ai/thousand-gpu-cluster/inference-and-ai-gateway-architecture-and-capability-matrix)** | 在线无状态底线与上下游边界、自顶向下四层业务请求流向、五层开源技术栈选型、后端推理服务与前端`AI`网关核心功能模块矩阵，以及`Released`准入与`Model Card`基线回填 | 先自顶向下建立“网关 → 智能路由 → 推理池”全局认知并消除跨平台压测重复，提供`Released`准入与容量基线自动派生`Go`参考代码 |
| **[大模型推理引擎原理与调优：连续批处理、PagedAttention与主流选型](https://johng.cn/ai/thousand-gpu-cluster/llm-inference-engines-continuous-batching-pagedattention-and-quantization)** | `Prefill / Decode`双阶段物理瓶颈、连续批处理与分块预填充、`PagedAttention`与前缀缓存复用、`FP8`量化与投机采样、`vLLM / SGLang / TRT-LLM`架构选型与单实例核心调优参数 | 吃透现代推理引擎内核加速机理与业务分流选型，梳理`vLLM / SGLang`核心运行参数矩阵、`CUDA Graph`显存预留与`/metrics`避坑护栏 |
| **[无状态模型部署实战：本地NVMe CAS、卷挂载选型与多LoRA复用](https://johng.cn/ai/thousand-gpu-cluster/stateless-model-serving-local-nvme-cas-and-multi-lora)** | `S3 CAS`不可变版本治理与`model-fetcher`并发直拉、`Kubernetes`五类卷挂载选型决策、宿主机本地`NVMe`分层目录与跨`Pod`并发写防冲突设计及单基座多`LoRA`不可变复用 | 落实零共享网盘挂载与`subPath`最小权限只读交付规范，提供`Ubuntu 26.04 LTS`独立`NVMe`初始化与单机`4`卡生产`Deployment`完整清单 |
| **[多机推理与PD分离编排：NIXL高速KV直传、Dynamo与Kthena落地](https://johng.cn/ai/thousand-gpu-cluster/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling)** | 一体化混跑瓶颈、`PD`分离与`NIXL / Mooncake`跨机`GPUDirect RDMA`零拷贝`KV`移交、`LWS / AIBrix / NVIDIA Dynamo / Kthena`对比、按`ISL / OSL`核定`xPyD`配比及叶交换机硬拓扑聚拢 | 打通跨机多角色原子成组调度与双链路`RDMA`注入，提供`Ubuntu 26.04`下`Kthena v1.1.0 1P1D`清单与拓扑规格转译`Go`参考代码 |
| **[在线推理弹性伸缩、灰度发布与自愈：复合水位扩缩、组级升级与优雅排水](https://johng.cn/ai/thousand-gpu-cluster/inference-autoscaling-canary-release-and-self-healing)** | 日历潮汐护栏与等待队列/`KV`双水位`MAX`快扩慢缩、`TTL`临时保底锁、`ServingGroup`组级原子金丝雀升级、真实前向预热就绪探针、解码步进停滞假死自动摘流及在途`SSE`归零优雅排水 | 衔接混部池`pod-deletion-cost`底座守住在线高可用生命线，提供复合水位弹性决策、假死识别与两阶段无损排水选组`Go`参考代码 |
| **[企业级AI网关流式治理：多租虚拟密钥、两阶段Token计费与合规回流](https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice)** | `Envoy AI Gateway / Higress / LiteLLM / Bifrost`选型、单向摘要`sk-plat-*`虚拟密钥与三维白名单、两阶段`SSE Token`预扣冲正与缓存折扣、首包前重试、断连级联取消、双向`PII`护栏及`Badcase`飞轮回流 | 堵死长连接预算超刷与断连空烧漏洞并闭合线上数据飞轮，提供`Ubuntu 26.04`网关`TPM`流控灰度清单与`SSE`两阶段对账代理`Go`参考代码 |
| **[大模型智能推理路由：KVCache前缀亲和路由与混合模型语义路由](https://johng.cn/ai/thousand-gpu-cluster/intelligent-inference-routing-kvcache-affinity-and-semantic-router-practice)** | 会话历史与物理`Prefix KV Cache`辨析、`ZMQ KV Events`精确块目录、防热点排队的`Fail-Open`软亲和联合打分公式，以及基于`Envoy ExtProc`先合规后复杂度分级的混合模型语义路由 | 兼顾长上下文首字延迟成倍削减与大小模型梯队降本，提供`Ubuntu 26.04`推理池路由配置及链式块哈希软亲和端点选择器`Go`参考代码 |

## 栏目文章

## 目录导航

- [61 | 推理与网关架构设计：端到端请求链路、全栈开源选型与核心功能矩阵](https://johng.cn/ai/thousand-gpu-cluster/inference-and-ai-gateway-architecture-and-capability-matrix.md)：在线生产流量若混淆离线共享网盘边界或割裂网关治理与后端引擎，极易引发冷启动雪崩、长连接超刷及容量配置失准。自顶向下绘出入口网关至无状态推理池全链路架构，厘清五层开源选型、双域功能矩阵与Released准入基线回填实现。
- [62 | 大模型推理引擎原理与调优：连续批处理、PagedAttention与主流选型](https://johng.cn/ai/thousand-gpu-cluster/llm-inference-engines-continuous-batching-pagedattention-and-quantization.md)：静态批处理与连续显存预留会让在线推理显存浪费超六成，盲目关闭计算图更会拖垮解码延迟。剖析Prefill与Decode双阶段瓶颈、连续批处理、PagedAttention、FP8量化与投机采样，对比三大主流引擎并梳理核心调优参数与避坑准则。
- [63 | 无状态模型部署实战：本地NVMe CAS、卷挂载选型与多LoRA复用](https://johng.cn/ai/thousand-gpu-cluster/stateless-model-serving-local-nvme-cas-and-multi-lora.md)：在线推理若直接挂载跨节点共享网盘极易引爆扩容冷启动风暴，同机多副本并发拉取权重更暗藏文件写冲突风险。拆解S3 CAS不可变版本治理、Kubernetes五类卷挂载选型决策、本地NVMe防冲突路径规划与单基座多LoRA不可变部署实战。
- [64 | 多机推理与PD分离编排：NIXL高速KV直传、Dynamo与Kthena落地](https://johng.cn/ai/thousand-gpu-cluster/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling.md)：超大模型单机八卡难以容纳，传统一体化混跑更会因长提示词穿插打断解码引发剧烈吐词卡顿。拆解PD分离及NIXL跨机RDMA零拷贝KV直传机制，对比LWS、Dynamo与Kthena多角色编排并落地同交换机拓扑聚拢部署实战。
- [65 | 在线推理弹性伸缩、灰度发布与自愈：复合水位扩缩、组级升级与优雅排水](https://johng.cn/ai/thousand-gpu-cluster/inference-autoscaling-canary-release-and-self-healing.md)：原生HPA指标失真难扛大模型冷启动，单Pod滚动发版与粗暴缩容更会撕裂PD通信组并掐断在途SSE流。设计潮汐护栏与队列KV双水位复合弹性控制器，落地ServingGroup组级原子灰度、前向预热探针、假死自愈与无损排水实现。
- [66 | 企业级AI网关流式治理：多租虚拟密钥、两阶段Token计费与合规回流](https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice.md)：传统七层网关按QPS限流难防长上下文刷爆预算，流式断连未透传更会让显卡空烧废词并暗藏隐私外泄风险。对比主流AI网关方案，拆解多租虚拟密钥、两阶段Token预扣冲正、首包前重试、断连级联取消及PII脱敏回流实现。
- [67 | 大模型智能推理路由：KVCache前缀亲和路由与混合模型语义路由](https://johng.cn/ai/thousand-gpu-cluster/intelligent-inference-routing-kvcache-affinity-and-semantic-router-practice.md)：多副本推理采用传统轮询会让前缀KV缓存命中率骤降，简单请求无脑打向旗舰模型更会导致算力成本翻倍。拆解Envoy ExtProc混合模型语义路由与ZMQ事件驱动的KVCache软亲和联合打分路由，落地Ubuntu 26.04配置与参考代码。
