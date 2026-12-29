---
slug: "/ai/engineering/harness-and-sdd"
title: "二、编码前的Harness底座与规格驱动开发"
hide_title: true
keywords:
  - AI工程化设计与实践
  - 编码前准备
  - Harness底座
  - Day-0工程基建
  - 标准目录拓扑
  - 四级读写权限边界
  - Makefile统一入口
  - 本地仿真沙盒
  - kind集群模拟
  - Docker Compose沙盒
  - 工作区隔离
  - 规格驱动开发
  - Spec-Driven Development
  - OpenSpec
  - 规格高价值压缩
  - 工程长期记忆
description: "在目录混放、缺少运行沙盒与清晰设计契约的仓库中直接让AI写业务代码，无异于蒙眼狂奔。聚焦正式编码前的两大奠基工程：一是筑牢单仓目录拓扑、四级读写权限、统一指令集与本地仿真沙盒，二是落地OpenSpec规格驱动与防失忆压缩演进。"
toc_max_heading_level: 3
date: "2026-12-28"
last_update:
  date: "2026-12-29"
---

## 基本介绍

很多团队引入`AI Coding`时最常犯的错误，就是跳过工程底座建设，在目录混放、权限裸奔或者外部依赖复杂的项目里直接输入一句模糊需求让`AI`开写。结果往往是三头受挫：第一，没有清晰的目录分区与读写红线，`AI`会随意手改生成代码、把测试截图和本地密钥配置推上主干；第二，因为本地连不上真实的身份目录、监控库或[`Kubernetes`](https://github.com/kubernetes/kubernetes)集群，`AI`写完代码根本无法自己跑起来验证，只能靠“静态盲猜”交差；第三，每次迭代都没有留下结构化的设计契约，过几轮会话后连当初为什么要做某个降级逻辑都无从考证。

**「编码前的Harness底座与规格驱动开发」**专门解决**“在写第一行业务代码之前必须先做好什么”**这一核心命题——既涵盖项目启动期一次建好的**`Day-0`物理目录拓扑、四级读写边界、统一工具链与本地仿真沙盒**，也涵盖每次需求迭代动工前必走的[`OpenSpec`](https://github.com/Fission-AI/OpenSpec)**规格驱动开发（`SDD`）、基线归档与长期防膨胀压缩机制**。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 20, "rankSpacing": 44, "padding": 14}}}%%
flowchart LR
    Day0["项目级 Day-0 物理底座<br/>标准目录拓扑 · 四级读写边界<br/>统一Makefile · 本地仿真沙盒"] ==>|"提供低摩擦且防越界的<br/>本地自证运行环境"| Feature0["迭代级规格先行<br/>Explore -> Propose<br/>-> Design -> Tasks"]
    Feature0 ==>|"指导受控编码<br/>归档与定期压缩"| LongTerm["系统长期架构记忆<br/>增量合入全局specs/基线<br/>定期压缩保鲜防膨胀"]

    classDef c1 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    class Day0 c1;
    class Feature0 c2;
    class LongTerm c3;
```

:::tip 阅读建议：先立住目录边界与物理沙盒，再跑通规格演进闭环
如果你正在筹备一个全新的企业级项目或准备孵化团队内部的`AI`工程模板，建议将本章作为动工前的硬核核查清单：先定好单仓拓扑与四级读写红线，让`AI`能通过一条`make`命令拉起本地仿真环境闭环自测，再要求每一次功能变更先走结构化规格推演，后续的高速编码才具备可靠的质量基石。
:::

## 核心内容

本章规划收录五篇循序渐进的工程实战（前`3`篇筑牢`Day-0`硬件与沙盒底座，后`2`篇打通`SDD`长期记忆演进闭环）：

| 文章标题 | 核心探讨问题与方案脉络 | 读完后建立的工程认知 |
| :--- | :--- | :--- |
| **[04 \| 生产级AI工程标准目录拓扑与四级读写权限边界：五大功能域、代码分层与防越界红线](/ai/engineering/production-ai-engineering-directory-topology)** | 以企业级全栈单仓工程为样本，完整拆解五大功能域目录拓扑、`.agents/`与`openspec/`目录分工、`apps/`三明治分层、`hack/`底座分区，以及`L1–L4`四级读写权限与`temp/`/`localdocs/`隔离边界 | 掌握一套可直接复用到新项目或存量改造中的标准仓库物理骨架，锁死`AI`误改治理文件、生成代码与脏提交的爆炸半径 |
| **[05 \| 编码前的Day-0工具链与工作区卫生：语义化Make指令集、配置模板与运行态隔离](/ai/engineering/day0-toolchain-makefile-and-workspace-hygiene)** | 实战拆分编写`Makefile`与`hack/makefiles/*.mk`模块化目标集（`dev`、`build`、`lint`、`dao`、`ctrl`、`test`）及`hack/tools/`辅助工具；落地最小导出面与包边界检查、本地`config.template.yaml`引导及`temp/`防误提交双保险脚本 | 掌握用统一语义化命令门面替代碎片化底层参数的标准做法，消除命令拼写偏差、包边界失控与敏感配置泄漏隐患 |
| **[06 \| 构建AI可自主闭环的本地仿真沙盒：容器化依赖模拟、集群仿真与幂等数据底座](/ai/engineering/local-simulation-sandbox-for-autonomous-verification)** | 分析外部异构系统（如`LDAP`、时序监控查询、[`Kubernetes`](https://github.com/kubernetes/kubernetes)调度器）阻塞本地验证的痛点；实战用`Docker Compose`、[`kind`](https://github.com/kubernetes-sigs/kind)及极简`Mock`端点在单机一键构建全功能仿真实验室，配套可重复执行的`DDL/Seed/Mock`分层数据管线 | 学会把复杂的外部分布式依赖折叠进本地轻量沙盒，赋予`AI`从改代码、起服务到跑通端到端用例的完整自证能力 |
| **[07 \| 告别一句话需求直接写代码：基于OpenSpec的探索、提案、设计与原子任务拆解](/ai/engineering/openspec-explore-propose-design-tasks)** | 对比对话即兴编码与`SDD`的适用边界；详解`openspec/config.yaml`上下文配置，以及如何通过探索澄清、变更提案、架构复杂度与性能边界设计记录、带验收标准的`tasks.md`在写代码前消除歧义 | 建立“先对齐可审查规格、再启动确定性编码”的标准研发习惯，大幅降低返工率与架构越界风险 |
| **[08 \| 软件长期演进防失忆机制：全局基线规格库、迭代归档与定期高价值压缩治理](/ai/engineering/long-term-spec-baseline-archive-and-compaction)** | 剖析单靠代码注释或零散文档无法承载系统全局契约的原因；设计`openspec/specs/`全局现行基线与`openspec/changes/`活跃变更分离存储、交付前强制收口与归档合流机制，并落地应对多轮迭代内容膨胀的定期高价值压缩（`Spec Compaction`）治理闭环 | 掌握为大型生产系统构建“既不失忆、又不膨胀”的外置持久化架构大脑的核心方法，确保历经百次迭代后`AI`依然精准掌握现行契约 |

## 栏目文章

import DocCardList from '@theme/DocCardList';

<DocCardList />
