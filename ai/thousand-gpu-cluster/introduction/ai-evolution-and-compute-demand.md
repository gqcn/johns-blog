---
title: "1.1 AI发展态势与算力依赖成因"
url: "https://johng.cn/ai/thousand-gpu-cluster/introduction/ai-evolution-and-compute-demand"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/introduction/ai-evolution-and-compute-demand.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 一、引言：AI演进脉络与千卡基础设施全景 / 1.1 AI发展态势与算力依赖成因"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-26"
updated: "2026-11-30"
description: "脱离上层算法特征规划智算硬件，极易导致集群算力错配与投资浪费。围绕人工智能四次范式跃迁、六大主流模型架构、三代缩放定律与大模型五道核心工序，进一步用显存与算力账本推演显存、时间、通信、存储四道物理高墙，厘清千卡集群演进的底层必然性。"
keywords: ["千卡集群实战", "AI发展态势", "算力依赖成因", "AI技术演进", "判别式模型", "生成式大模型", "Transformer", "MoE混合专家", "Scaling Law", "大模型全链路", "Prefill与Decode", "KV Cache", "AI Agent", "显存墙", "算力时间墙", "通信墙", "存储墙", "MFU算力利用率"]
---

# 1.1 AI发展态势与算力依赖成因

## 基本介绍

很多基础设施与平台研发工程师初涉智算建设时，最容易陷入的误区就是“脱离上层算法负载去谈服务器、网络与调度”。在传统互联网微服务体系中，绝大多数业务形态趋同；而在`AI Infra`领域，**上层模型的架构演变、参数规模增长与推理交互模式，直接决定了底层算、网、存设施的形态与配比**。

本节**「AI发展态势与算力依赖成因」**作为引言篇章的起点，专门负责把“为什么非建千卡集群不可”这笔账从上到下彻底算清楚：先跳出晦涩数学公式，用通俗视角串联人工智能演进脉络与大模型五道核心工序；再拿起浮点精度与有效算力两把标尺，推演大模型如何一步步撞上显存、时间、通信与存储四道物理高墙。

:::tip 阅读提示：本节侧重建立基础认知与因果直觉，关键技术深挖详见后续专章
本节属于引言栏目的基础认知模块，重点在于帮助大家快速对齐`AI`领域的核心概念、理解上层负载与底层硬件资源之间的定量因果关系。文中涉及的芯片内部微架构、`5D`并行向物理拓扑的映射、`RDMA`无损网络协议、并行文件系统内部机制、`PD`分离推理引擎及`Agent`安全沙箱等关键技术，本节仅从全局视角点明“为什么需要它们”，**更深入的底层原理、调优参数与工程代码实现都将放在后续各专门栏目中系统详述**。
:::

## 核心内容

本节内容环环相扣，沿着**“上层技术演进与业务链路 → 底层定量账本与四道高墙 → 基础设施演进阶梯”**的逻辑展开：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 26, "padding": 16, "subGraphTitleMargin": {"top": 12, "bottom": 16}}}}%%
flowchart LR
    Step1["上层技术全景<br/>四次跃迁 · 六大架构<br/>三代Scaling Law · 五道工序"] ==>|"提炼核心计算与数据流特征"| Step2["底层物理硬账<br/>精度与MFU双标尺<br/>显存/时间/通信/存储四道高墙"]
    Step2 ==>|"倒逼硬件与系统协同升级"| Step3["推导出四代算力演进阶梯<br/>单机PCIe → 八卡全互联<br/>→ 千卡无损集群 → 超节点"]
```

各篇文章的主要介绍内容与核心收获对照如下：

| 栏目文章 | 核心覆盖内容 | 读完后建立的关键认知 |
| :--- | :--- | :--- |
| **[AI技术演进与大模型全链路全景：从判别式小模型、生成式LLM到自主智能体](https://johng.cn/ai/thousand-gpu-cluster/ai-evolution-and-llm-full-lifecycle)** | 回顾`AI`七十年四次范式跃迁及“判别式小模型 → 生成式大模型”转折；通俗拆解`Token`、词向量与六大主流模型架构（`CNN / RNN`、`Encoder-only`、`Encoder-Decoder`、`Dense Decoder-only`、`MoE`、多模态与推理模型）；阐释预训练、后训练与测试时三代`Scaling Law`；完整串联数据工程、预训练、后训练对齐、在线推理（`Prefill / Decode`与`KV Cache`）及`RAG / AI Agent`五道核心工序 | 看懂上层算法术语与业务全链路，明白不同阶段对算力、显存带宽、跨机通信、高并发存储及安全沙箱的差异化底座诉求 |
| **[为什么AI演进强依赖底层硬件资源：显存墙、通信墙、存储墙与千卡集群的必然性](https://johng.cn/ai/thousand-gpu-cluster/why-ai-depends-on-hardware-walls-and-thousand-gpu-cluster)** | 建立浮点精度字节账本（`FP32 / BF16 / FP8 / INT4`）与有效算力利用率（`MFU`）两把尺子；从推理权重、`KV Cache`与训练`16N`显存账本推演**显存墙**；结合`C ≈ 6ND`推演**算力时间墙**；从四种并行拆分策略推演机内与跨机**通信墙**；从多模态读取与高频`Checkpoint`推演**存储墙**；总结四代算力基础设施选型阶梯 | 能够用工程账本定量解释为何千亿模型装不进单卡、单机训练为何耗时数年，理解`Scale-Up + Scale-Out`千卡协同集群为何成为必然 |

## 栏目文章

## 目录导航

- [01 | AI技术演进与大模型全链路全景：从判别式小模型、生成式LLM到自主智能体](https://johng.cn/ai/thousand-gpu-cluster/ai-evolution-and-llm-full-lifecycle.md)：基础设施工程师切入智算建设时，常因算法范式迭代快、模型架构与训推术语繁杂而难以建立全局认知。顺着人工智能七十年四次跃迁与判别式到生成式转折，循序拆解六大主流模型架构演进、三代缩放定律及大模型五道核心工序与千卡底座映射。
- [02 | 为什么AI演进强依赖底层硬件资源：显存墙、通信墙、存储墙与千卡集群的必然性](https://johng.cn/ai/thousand-gpu-cluster/why-ai-depends-on-hardware-walls-and-thousand-gpu-cluster.md)：千亿参数大模型为何装不进单张数据中心显卡、单机训练为何动辄耗时数十年，是规划智算中心前必须算清的底层硬账。从浮点精度与显存账本出发，量化推演显存墙、算力时间墙、通信墙与存储墙的物理成因，图文对比四代算力架构演进与千卡协同必然性。
