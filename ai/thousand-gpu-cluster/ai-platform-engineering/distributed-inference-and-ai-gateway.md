---
title: "5.7 推理服务与AI网关平台建设"
url: "https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-inference-and-ai-gateway"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-inference-and-ai-gateway.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-09"
updated: "2026-12-09"
description: "模型通过评测准入后，在线生产推理直面显存碎片、长提示词抢占解码时延、流式长连接计费防透支及前缀缓存失配等核心挑战。围绕无状态引擎调优、PD分离多机编排、企业级流式AI网关与双层智能路由展开平台建设实践。"
keywords: ["千卡集群实战", "平台建设", "推理服务平台", "无状态推理服务", "Continuous Batching", "PagedAttention", "vLLM与SGLang", "PD分离架构", "NVIDIA Dynamo", "Kthena编排", "企业级AI网关", "流式Token计费", "KVCache感知路由", "混合模型语义路由", "线上数据飞轮", "大仓模块化建设"]
---

# 5.7 推理服务与AI网关平台建设

## 栏目定位与核心问题

在[模型评测与安全准入平台建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/model-evaluation-and-safety-platform)中，候选模型已经历能力基准、安全红队、防注水私域盲测与`Goodput`阶梯压测的三维硬门禁检验，并在[统一AI资产平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/unified-asset-platform)正式晋升为`Released`不可变制品。接下来，定稿模型正式进入面向终端业务`7×24`小时高并发调用的第五大核心业务子平台——**推理服务与`AI`网关平台（大仓`apps/backend/internal/service/inference`与`aigateway`模块）**。

与挂载`XSKY MeshFS`高速共享网盘运行批作业的训练态截然不同，生产推理与南北向流量网关平台建设必须严守**“仅消费`Released`不可变制品、纯无状态免挂共享网盘”**的铁律，系统性攻克三大核心矛盾：

- **自回归双阶段物理冲突与无状态快速拉起难题**：大模型推理前段`Prefill`属重度算力受限，后段`Decode`属重度显存带宽受限；若缺乏分页`KV Cache`管理、量化投机加速以及脱离共享网盘的无状态本地`CAS`高速权重加载，不仅显存利用率低迷，弹性扩容时还会触发严重的冷启动阻塞与单点共享存储耦合风险；
- **单机承载不下超大模型与一体化混跑时延毛刺**：面对单机八卡装不下的百亿/千亿参数旗舰模型或超长上下文推理，如何通过`Prefill / Decode`分离（`PD`分离）与跨机高速`RDMA KV Cache`直传消除长提示词对吐词平滑度的抢占干扰，并结合分时段潮汐护栏、并发队列深度与缓存水位实现安全弹性扩缩容？
- **高并发`SSE`流式连接下的计费防穿、前缀缓存失配与大小模型浪费**：传统七层网关看不懂流式`Token`边界与模型显存前缀位置——不做前置预冻会导致长连接恶意透支预算，断连不透传会让后端显卡空烧废词，盲目轮询会让宝贵的`Prefix KV Cache`命中率归零，而所有简单请求无脑打向昂贵旗舰模型更会让算力消耗翻倍。

同时，本平台在全局架构中承担两条关键闭环出口：一是将实结流式`Token`与缓存命中明细实时输出至下一节[智算FinOps成本与效能运营平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/ai-finops-and-cost-governance)完成单百万`Token`真实成本穿透归因；二是将线上真实困难交互样本（`Badcase`）经`PII`脱敏后自动回流至[AI数据处理平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/data-processing-platform)与[模型评测与安全准入平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/model-evaluation-and-safety-platform)，闭合企业大模型持续演进的数据飞轮。

## 知识递进脉络

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 440, "nodeSpacing": 22, "rankSpacing": 48, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Serving ["<span style='white-space:nowrap'><b>① 无状态推理服务平台建设（单机内核调优 → 跨机 PD 分离弹性编排）</b></span>"]
        direction LR
        I1["<b>单实例推理引擎与调优篇</b><br/>Continuous Batching · PagedAttention<br/>量化投机加速 · 无状态本地 CAS 加载"] ==> I2["<b>PD 分离与多机推理平台建设篇</b><br/>NIXL 高速 KV 传输 · Kthena 拓扑编排<br/>融合潮汐护栏与缓存水位弹性伸缩"]
    end

    subgraph Gateway ["<span style='white-space:nowrap'><b>② 企业级 AI 网关平台建设（南北向流式治理 → 双层智能推理路由）</b></span>"]
        direction LR
        I3["<b>企业级流式 AI 网关建设篇</b><br/>虚拟密钥鉴权 · 两阶段 Token 预扣对账<br/>断连级联取消 · 灰度与 Badcase 回流"] ==> I4["<b>双层智能推理路由建设实战篇</b><br/>ExtProc 混合模型复杂度语义路由<br/>KVCache 前缀亲和软评分端点选择"]
    end

    Serving ==>|"<span style='white-space:nowrap'>高弹性无状态推理池就绪后，统一收口南北向流式治理与双层智能路由</span>"| Gateway

    classDef s1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef s2 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class I1,I2 s1;
    class I3,I4 s2;

    style Serving fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Gateway fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

四篇专章的架构设计覆盖范围与关键参考产出对照如下：

| 栏目文章 | 核心架构与设计覆盖范围 | 关键设计要点与参考产出 |
| :--- | :--- | :--- |
| **[大模型推理引擎核心原理与调优：连续批处理、PagedAttention与量化加速](https://johng.cn/ai/thousand-gpu-cluster/llm-inference-engines-continuous-batching-pagedattention-and-quantization)** | `Prefill / Decode`双阶段`Roofline`特征、连续批处理、分页`KV Cache`、`APC / RadixAttention`前缀复用、`FP8 / AWQ`量化与投机采样，`vLLM / SGLang / TRT-LLM`对比及无状态权重加载 | 严守推理无共享网盘无状态铁律，基于`Ubuntu 26.04 LTS`落地从`XSKY XEOS`并发拉取至本地`CAS`缓存的生产调优清单 |
| **[多机分布式推理平台建设：PD分离、Dynamo与Kthena编排及弹性伸缩](https://johng.cn/ai/thousand-gpu-cluster/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling)** | 分布式推理服务平台整体建设目标、全栈开源方案选型（引擎/编排/`KV`传输层）与五大功能子模块矩阵；`PD`分离与`NIXL / Mooncake`跨机`RDMA KV Cache`直传，`LWS / AIBrix / NVIDIA Dynamo / Kthena`对比及多信号复合弹性伸缩器 | 建立无状态推理平台全局功能矩阵并打通跨机成组调度与无损缩容闭环，提供弹性控制器参考代码及`Kthena v1.1.0`编排清单 |
| **[企业级AI网关架构设计与建设实践：多租流式鉴权、两阶段Token配额对账与灰度治理](https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice)** | 企业级`AI`网关建设目标、三层协同架构、`Envoy AI Gateway / Higress / LiteLLM / Bifrost`选型对比、六大核心功能与子模块矩阵、两阶段`SSE`流式`Token`预扣结算、客户端断连级联取消、多版本灰度与`Badcase`脱敏回流 | 厘清`AI`网关全局职责矩阵并攻克长连接流式防超刷与断连止损难题，提供`Ubuntu 26.04`网关配置清单与流式计量对账`Go`参考实现 |
| **[大模型智能推理路由建设实战：KVCache感知前缀亲和路由与混合模型语义路由](https://johng.cn/ai/thousand-gpu-cluster/intelligent-inference-routing-kvcache-affinity-and-semantic-router-practice)** | 会话历史与`Prefix KV Cache`状态辨析、`ZMQ KV Events`与近似前缀索引、防热点排队的软亲和联合打分公式，以及基于`Envoy ExtProc`的混合模型语义路由管线 | 兼顾首字延迟削减与大小模型分级降本，提供`Ubuntu 26.04`语义路由配置及多信号`KV Cache`亲和端点选择器`Go`参考代码 |

## 栏目文章

## 目录导航

- [53 | 大模型推理引擎核心原理与调优：连续批处理、PagedAttention与量化加速](https://johng.cn/ai/thousand-gpu-cluster/llm-inference-engines-continuous-batching-pagedattention-and-quantization.md)：传统静态批处理与连续显存预留会让在线推理显存浪费超六成，盲目挂载共享网盘更会引爆冷启动元数据风暴。拆解推理双阶段物理特征、连续批处理、分页注意力与量化机制，对比主流引擎并落地Ubuntu 26.04无状态部署。
- [54 | 多机分布式推理平台建设：PD分离、Dynamo与Kthena编排及弹性伸缩](https://johng.cn/ai/thousand-gpu-cluster/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling.md)：超大模型单机八卡无法容纳，传统一体化混跑更会因长提示词插入导致解码吐词剧烈卡顿。详解PD分离与高速KV缓存直传机制，对比Dynamo与Kthena等多机编排架构，并提供融合潮汐与缓存水位的弹性伸缩参考实现。
- [55 | 企业级AI网关架构设计与建设实践：多租流式鉴权、两阶段Token配额对账与灰度治理](https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice.md)：传统七层网关按请求数限流无法防御超长上下文刷爆预算，流式连接中断未透传更会让后端显卡空烧算力。对比主流AI网关架构，拆解虚拟密钥、两阶段Token预扣对账、断连止损与灰度治理，并落地Ubuntu 26.04实践。
- [56 | 大模型智能推理路由建设实战：KVCache感知前缀亲和路由与混合模型语义路由](https://johng.cn/ai/thousand-gpu-cluster/intelligent-inference-routing-kvcache-affinity-and-semantic-router-practice.md)：多副本推理若采用传统轮询转发会让前缀KV缓存命中率归零，所有简单请求无脑打向百亿旗舰模型更会导致算力成本翻倍。拆解KV缓存感知软亲和打分路由与ExtProc混合模型语义路由，落地Ubuntu 26.04实战与参考代码。
