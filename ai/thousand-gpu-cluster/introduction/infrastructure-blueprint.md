---
title: "1.2 千卡智算基础设施全局蓝图"
url: "https://johng.cn/ai/thousand-gpu-cluster/introduction/infrastructure-blueprint"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/introduction/infrastructure-blueprint.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 一、引言：AI演进脉络与千卡基础设施全景 / 1.2 千卡智算基础设施全局蓝图"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-26"
updated: "2026-11-30"
description: "面对成百上千张加速卡、多平面交换矩阵、并行存储与复杂调度软件，初学者往往难以拼出整座智算中心的全貌。从可扩展单元模块化建群切入，全景串联异构服务器、四网隔离、分级存储与液冷机房四大硬件谱系及四层软件平台栈，建立软硬件协同全局坐标。"
keywords: ["千卡集群实战", "千卡智算基础设施", "全局蓝图", "硬件资源谱系", "可扩展单元SU", "异构算力节点", "四网物理隔离", "三级温热存储", "冷板式液冷机房", "四层软件平台栈", "全栈协同机制", "CUDA与NCCL", "云原生调度", "Volcano", "训推一体平台", "AI网关", "容错自愈", "Agent底座"]
---

# 1.2 千卡智算基础设施全局蓝图

## 基本介绍

在前序栏目[AI发展态势与算力依赖成因](https://johng.cn/ai/thousand-gpu-cluster/introduction/ai-evolution-and-compute-demand)算清“为什么必须走向千卡协同”之后，摆在架构师与工程师面前的下一个直观问题是：**一座真正可投产的千卡智算中心，机房里究竟装了哪些硬件设备，上面又叠了哪几层软件系统，它们之间是如何严密咬合运转的**？

本节**「千卡智算基础设施全局蓝图」**专门为你铺开整座千卡智算中心的**“四硬四软”全景沙盘**——先自底向上盘点算力服务器、四网隔离、分级存储与高密液冷机房四大硬件谱系，再逐层勾勒驱动通信、云原生调度、企业级训推平台及智能体与容错自愈四层软件栈，帮你真正做到“先见森林，再见树木”。

:::tip 阅读提示：本节旨在建立软硬件宏观蓝图，各模块深入原理与落地详见后续专章
作为引言栏目的收官模块，本节的核心目标是帮助大家建立千卡集群的**全局建筑蓝图与组件选型坐标**，看懂各层软硬件的职责边界与端到端协同流程。对于本节全景图中出现的每一个关键子系统——如八卡机内拓扑与`NCCL`、`IB / RoCEv2`胖树拥塞调优、全闪并行存储、`Pod`间`RDMA`与`HAMi / Volcano`调度、训推平台编码研发、`NVRx`秒级续训及`Agent`安全沙箱——**本节仅做概念梳理与蓝图定位，真正深入的技术原理解析、命令实操与工程代码实现全部安排在后续专门栏目中展开**。
:::

## 核心内容

本节围绕“物理硬件全景”与“软件平台全景”两大维度展开，最终将软硬件贯通为千卡预训练与在线`Agent`推理两条端到端业务闭环：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 600, "nodeSpacing": 18, "rankSpacing": 34, "padding": 14, "subGraphTitleMargin": {"top": 12, "bottom": 20}}}}%%
flowchart TD
    subgraph HW ["<span style='white-space:nowrap'>L0 物理硬件资源谱系（骨骼与肌肉）</span>"]
        direction LR
        H1["异构算力服务器<br/>八卡SXM · PCIe · 通用CPU"] --- H2["四网物理隔离<br/>参数 · 存储 · 业务 · 带外"] --- H3["三级温热存储<br/>对象湖 · 并行全闪 · 本地NVMe"] --- H4["高密液冷机房<br/>2N配电 · 冷板 · 歧管 · CDU"]
    end

    subgraph SW ["<span style='white-space:nowrap'>L1 ~ L4 四层软件平台栈（神经与大脑）</span>"]
        direction LR
        S1["L1 驱动与通信栈<br/>CUDA · GPUDirect · NCCL"] --- S2["L2 云原生池化调度<br/>K8s · RDMA · vGPU · Volcano"] --- S3["L3 训推一体平台<br/>多集群 · 5D训练 · PD推理 · 网关"] --- S4["L4 自愈与智能体底座<br/>五维监控 · NVRx · 沙箱 · AIOps"]
    end

    Goal["端到端全栈协同沙盘：贯通千卡预训练闭环与在线 Agent 推理闭环"]

    HW <==>|"<span style='white-space:nowrap'>硬件配平释放潜能 · 软件编排消除孤岛</span>"| SW
    SW ==> Goal
```

各篇文章的主要介绍内容如下：

| 栏目文章 | 核心覆盖内容 | 读完后建立的关键认知 |
| :--- | :--- | :--- |
| **[千卡智算中心硬件资源谱系全景：异构算力节点、四网隔离、分级存储与高密液冷机房](https://johng.cn/ai/thousand-gpu-cluster/hardware-architecture-spectrum-compute-network-storage-cooling)** | 介绍可扩展单元（`SU`）积木化建群法则与标准`1,024`卡中心设备清单；拆解八卡`SXM / OAM`、多卡`PCIe`与通用`CPU`三类异构节点定位；阐明参数网、存储网、业务网、带外网四网物理隔离逻辑；解析对象湖、全闪并行存储与本地`NVMe`三级存储金字塔；通俗图解冷板、分集水器、快换接头与`CDU`液冷机房配平法则 | 走进真实千卡机房能一眼认出每类设备与管线的职责，建立“算、网、存、电液四维配平”的整体硬件选型观 |
| **[千卡智算中心四层软件平台栈与全栈协同机制：从驱动通信、云原生调度到训推与智能体底座](https://johng.cn/ai/thousand-gpu-cluster/software-platform-stack-and-full-stack-synergy)** | 由底向上系统勾勒`L1`驱动与`GPUDirect / NCCL`通信栈、`L2`云原生`K8s / Slurm`编排与切卡混部调度栈、`L3`控制面与数据面分离的企业级训推一体平台与`AI`网关栈、`L4`企业级`Agent`微虚机沙箱与五维监控容错自愈栈；推演预训练与自主`Agent`两条端到端协同链路 | 理解为什么买齐高性能硬件仍需全栈软件释放效能，清晰掌握四层软件架构的选型边界与全专栏后续章节的坐标地图 |

## 栏目文章

## 目录导航

- [03 | 千卡智算中心硬件资源谱系全景：异构算力节点、四网隔离、分级存储与高密液冷机房](https://johng.cn/ai/thousand-gpu-cluster/hardware-architecture-spectrum-compute-network-storage-cooling.md)：初入千卡智算机房常被形态各异的服务器、光纤矩阵与液冷管路困住而难窥全局。从可扩展单元模块化建群切入，系统拆解异构算力服务器、四网物理隔离、三级温热存储与冷板液冷机房四大硬件谱系的特点、配平逻辑及适用场景。
- [04 | 千卡智算中心四层软件平台栈与全栈协同机制：从驱动通信、云原生调度到训推与智能体底座](https://johng.cn/ai/thousand-gpu-cluster/software-platform-stack-and-full-stack-synergy.md)：采购高性能千卡硬件后若缺乏全栈软件协同，集群极易沦为低效孤岛与故障黑洞。围绕驱动通信、云原生拓扑混部调度、企业级训推一体平台及智能体与容错自愈四层软件栈，详解主流架构特点、适用边界与软硬件端到端协同机制。
