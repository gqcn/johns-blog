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
  date: "2026-12-28"
---

## 基本介绍

很多团队引入`AI Coding`时最常犯的错误，就是跳过工程底座建设，在目录混放、权限裸奔或者外部依赖复杂的项目里直接输入一句模糊需求让`AI`开写。结果往往是三头受挫：第一，没有清晰的目录分区与读写红线，`AI`会随意手改生成代码、把测试截图和本地密钥配置推上主干；第二，因为本地连不上真实的身份目录、监控库或[`Kubernetes`](https://github.com/kubernetes/kubernetes)集群，`AI`写完代码根本无法自己跑起来验证，只能靠“静态盲猜”交差；第三，每次迭代都没有留下结构化的设计契约，过几轮会话后连当初为什么要做某个降级逻辑都无从考证。

**「编码前的Harness底座与规格驱动开发」**专门解决**“在写第一行业务代码之前必须先做好什么”**这一核心命题——既涵盖项目启动期一次建好的**`Day-0`物理目录拓扑、四级读写边界、统一工具链与本地仿真沙盒**，也涵盖每次需求迭代动工前必走的**规格驱动开发（`SDD`）、基线归档与长期防膨胀压缩机制**。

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

## 栏目目录

import DocCardList from '@theme/DocCardList';

<DocCardList />
