---
title: "五、平台建设：训推一体平台架构设计与工程实现"
url: "https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-09"
updated: "2026-12-09"
description: "云原生算力池就绪后，若让算法团队直接手写数百行编排清单提单，跨团队协同与多租治理将迅速陷入泥潭。按“一底座、五核心业务平台、双横向公共中枢”分层架构与统一大仓模块化范式推进平台建设，拆解各域核心痛点、模块设计与参考实现。"
keywords: ["千卡集群实战", "训推一体平台", "平台建设", "LLMOps平台建设", "AI平台架构设计", "平台分层全景", "Monorepo大仓架构", "模块化架构设计", "AI Agent自闭环研发", "多集群解耦纳管", "控制面与数据面分离", "多租户RBAC", "统一AI资产平台", "模型评测与安全平台", "推理服务与AI网关", "智算FinOps平台", "GEO生成式引擎优化"]
---

# 五、平台建设：训推一体平台架构设计与工程实现

## 栏目定位与整体分层全景

在[单机基石](https://johng.cn/ai/thousand-gpu-cluster/single-node-foundation)、[规模扩展](https://johng.cn/ai/thousand-gpu-cluster/scale-out-infrastructure)与[云原生化](https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure)三个前序栏目中，我们已经走完了从物理硬件台账准入、高速`RDMA`无损网络与并行存储交付，到`Kubernetes`控制面调优、多平面容器网络、细粒度`vGPU`切分以及`Volcano`拓扑感知与潮汐混部调度的全链路**智算基础设施与算力调度底座（`IaaS`）**建设。

然而，底层云原生算力池就绪绝不意味着可以直接向数百名算法研究员与业务工程师裸露交付。若缺乏领域边界清晰的上层平台建设，要求研发人员自行手写动辄数百行涵盖`Multus`多轨网卡注解、`CDI`设备声明、存储卷挂载与分布式寻址端口的原生`YAML`，或将所有功能揉成职责混杂的“大泥球”系统，企业很快就会撞上六大工程鸿沟：

- **职责边界混杂与建设路线失焦**：将物理硬件台账（`CMDB`）、软件数字制品（语料/模型/镜像）与财务`FinOps`分账混为一谈，或让训练团队“运动员兼裁判”直接把未过刚性门禁的模型推向生产，极易引发架构耦合与跨模块故障传染；
- **多集群算力池与多租配额账本失控**：跨机房并存有盘分布式训练池、潮汐混部池与无盘无状态推理池时，如何建设控制面与数据面解耦的治理中枢，保障多租`RBAC`隔离并让配额账本与`Volcano`队列实时对齐？
- **原始多模态语料提纯与异构算力错配**：`PB`级非结构化文档与线上回流日志掺杂噪声与隐私敏感信息（`PII`），若缺乏专门的数据处理平台协同通用`CPU`池与潮汐`GPU`池清洗、合成蒸馏与脱敏，既浪费昂贵训练卡又从源头拉低模型上限；
- **多维静态制品散落、血缘断链与训推存储形态冲突**：就绪数据集、百`GB`模型权重与数十`GB`运行镜像散落个人目录会导致巨量重复拷贝与血缘失溯；同时有盘训练挂载高速共享网盘，而在线推理要求纯无状态极速分发，亟需统一的静态物料交换与存储编排中枢；
- **交互开发切碎整机拓扑、训练盲配`OOM`与上线质量黑盒**：个人调试随意挤占整机训练节点、异构训练算子提单割裂，且在模型进入生产前缺乏独立客观的能力基准、安全红队、防注水私域盲测与`Goodput`容量压测硬门禁；
- **流式推理路由失配与算力存储成本“大锅饭”**：长连接`SSE`流式调用下传统网关无法感知`Token`配额与`Prefix KV Cache`亲和位置，且管理层算不清硬件折旧电费、冷热存储占用与单百万`Token`背后的真实成本账单。

遵循`AI Infra`行业最佳实践，本章按**领域正交、控制面与数据面分离、生产与运营解耦**原则，将企业级训推一体平台建设规划为**“1个底层智算底座（前序第三、四章）+ 5个核心业务子平台 + 2个横向公共中枢”**的全局分层架构：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 18, "rankSpacing": 44, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph HubA ["<span style='white-space:nowrap'><b>横向中枢 A · 统一控制面与多租治理中枢（5.1 节）</b></span>"]
        direction LR
        HA1["<b>全局全景与统一大仓高可用选主</b>"] --- HA2["<b>全局 IAM / 分层 RBAC · 工作空间隔离与 Volcano 队列配额双向同步</b>"]
    end

    subgraph CoreBiz ["<span style='white-space:nowrap'><b>核心业务层 · 沿大模型生产与消费主线的五大正交子平台</b></span>"]
        direction LR
        P1["<b>① AI 数据处理平台（5.3 节）</b><br/>多模态解析 · 异构清洗去重<br/>合成蒸馏 · PII 脱敏配方"] ==>|"注册不可变<br/>就绪语料"| P2["<b>② 统一 AI 资产平台（5.4 节）</b><br/>数据/模型/镜像/模板目录<br/>CAS 血缘 · 双轨存储编排"]
        P2 <==>|"热盘预热挂载<br/>回写候选权重"| P3["<b>③ 开发与训练平台（5.5 节）</b><br/>无卡工作台 · 5D 拓扑预检<br/>分布式训练与 Pipeline"]
        P3 ==>|"触发准入核验"| P4["<b>④ 模型评测与安全平台（5.6 节）</b><br/>能力基准 · 安全红队<br/>防注水盲测 · Goodput 压测"]
        P4 ==>|"回写准入结论晋升 Released"| P2
        P2 ==>|"无状态极速分发<br/>定稿模型与镜像"| P5["<b>⑤ 推理服务与 AI 网关平台（5.7 节）</b><br/>无状态/PD 分离弹性推理<br/>流式计费 · 缓存与语义路由"]
        P5 -.->|"脱敏回流线上真实 Badcase 反哺数据飞轮"| P1
    end

    subgraph IaaS ["<span style='white-space:nowrap'><b>底层底座 · 智算基础设施纳管与算力资源池平台（5.2 节管控面 + 第三、四章数据面）</b></span>"]
        direction LR
        I1["<b>多集群双通道解耦纳管（5.2 节）</b><br/>异构集群画像 · 反向隧道 · 瘦身 Informer"] --- I2["<b>五级智算 CMDB 与资源池管控（5.2 节）</b><br/>拓扑对账 · 烤机准入 · 三池切卡 · RMA 闭环"] --- I3["<b>物理网存与云原生调度数据面（三、四章）</b><br/>RDMA/并行存储 · K8s + Volcano · 切卡混部"]
    end

    subgraph HubB ["<span style='white-space:nowrap'><b>横向中枢 B · 智算 FinOps 运营平台（5.8 节）与全栈可观测自愈（第六章）</b></span>"]
        direction LR
        HB1["<b>智算 FinOps 成本与效能运营（5.8 节）</b><br/>汇聚 5.2 节硬件 TCO + 多池卡时 + 5.4 节存储 + 网关 Token<br/>精细分账 · 低效空烧治理 · 单百万 Token 成本穿透归因"] --- HB2["<b>全栈可观测与容错自愈（第六章专章）</b><br/>五维遥测监控 · 链路追踪 · 硬件自动隔离与秒级续训"]
    end

    HubA ==>|"<span style='white-space:nowrap'>统一注入身份权限、组织隔离与集群队列配额契约</span>"| CoreBiz
    CoreBiz ==>|"<span style='white-space:nowrap'>经 5.2 节算力底座管控面声明式下发计算与存储负载</span>"| IaaS
    IaaS -.->|"<span style='white-space:nowrap'>汇聚在役硬件 TCO、卡时利用率、冷热存储与 Token 计量事实</span>"| HubB

    classDef hub fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef biz fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef iaas fill:#FFFFFF,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef fin fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class HA1,HA2 hub;
    class P1,P2,P3,P4,P5 biz;
    class I1,I2,I3 iaas;
    class HB1,HB2 fin;

    style HubA fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style CoreBiz fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
    style IaaS fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.5px,color:#334155;
    style HubB fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

围绕上述全景蓝图，本章严格划清**物理硬件资产与节点池归`5.2`节智算底座平台（`CMDB / node`）、静态数字制品归`5.4`节统一`AI`资产平台、质量安全裁决归`5.6`节独立评测平台、成本核算与效能治理归`5.8`节`FinOps`运营中枢**的正交边界，按`5.1 ~ 5.8`八个子栏目逐层推进平台建设（横向中枢`B`的另一翼“全栈可观测性与千卡容错自愈”将在第六章专门展开）。

本章涉及的声明式清单、验证指令与核心参考代码，默认统一以**`Ubuntu 26.04 LTS`**环境为例。若对前序`Multus`多平面`RDMA`容器网络或`Volcano`层级队列与`PodGroup`机制尚不熟悉，建议先回顾[云原生千卡容器网络架构设计](https://johng.cn/ai/thousand-gpu-cluster/cni-selection-and-multus-dual-plane-architecture)与[Volcano批调度核心架构与生产定制](https://johng.cn/ai/thousand-gpu-cluster/volcano-architecture-hierarchical-queue-gang-and-preemption)。

## 编写规范与工程架构定位

企业级训推一体平台横跨统一前端控制台、`CLI`命令行与`Agent Skill`、多业务领域模块、关系型账本库与多集群`SharedInformer`云原生适配底座，完整工程体量极为庞大。为了让内容始终保持高信息密度与长期通用价值，本章严格遵循以下三项核心定位准则：

1. **聚焦关键架构设计与核心参考实现，不堆砌常规业务代码**：本章各篇文章**不会提供完整的项目脚手架与常规`CRUD`业务代码**，而是统一围绕**核心痛点与职责边界**、**子平台开源选型与功能矩阵**、**关键模块工程设计要点**以及**高复杂度机制的关键参考代码**（如配额双向同步、`SharedInformer`裁剪防抖、`S3`分片秒传签名、单端口`SSH`复用、评测拐点准入与时间桶成本归因等）展开。
2. **统一采用大仓（`Monorepo`）模块化架构，赋能`AI Agent`自闭环建设**：平台各业务服务**不拆分为彼此割裂的独立微服务仓库**，而是统一在一个大仓（`Monorepo`）内协同维护——前端呈现为一套统一的动态菜单控制台，底层按上述子平台全景划分为职责正交、通过单向显式接口契约解耦的领域模块（涵盖多租控制面与集群纳管、数据处理、统一资产、开发训练、模型评测、推理网关与`FinOps`运营），并将需求规格、接口契约、前后端代码、单元测试、`E2E`测试与本地`kind`仿真环境收口于同一仓库，让`AI Coding Agent`在单一代码库上下文中高效完成**设计、编码、测试、部署**自闭环。
3. **剥离易过时的硬件型号绑定，聚焦跨代际通用平台架构**：加速卡代际演进极快，本章全面弱化具体服务器型号推荐，基于抽象算力资源池、通用资源规格契约与标准云原生接口推进软件平台建设，确保架构具备跨硬件代际的长期生命力。

:::tip 平台建设建议：结合大仓模式与本站GEO能力驱动AI Agent辅助建设
在实际推进训推一体平台建设时，推荐采用大仓模式组织工程目录，直接让`AI Agent`（如`Claude Code`、`Codex`、`Cursor`、`Antigravity`等智能体）参考本栏目文章中的平台职责边界、模块设计要点与关键参考代码，结合团队既有技术栈自闭环推进模块落地与自动化验收。

本站所有文章均已原生支持[GEO生成式引擎优化](https://johng.cn/ai/generative-engine-optimization)（`Generative Engine Optimization`）：任意文章页面链接直接追加`.md`后缀（或点击文章右上角的复制`Markdown`按钮）即可获取剔除前端导航噪声的纯净`Markdown`原文，完整保留章节脉络、`Mermaid`架构图源码、契约表格与参考代码，同时提供全站机器可读索引（`https://johng.cn/llms.txt`），便于`AI Agent`零折损精准读取。
:::

## 栏目目录

## 目录导航

### 5.1 平台全局架构与多租治理中枢建设

- [5.1 平台全局架构与多租治理中枢建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/platform-global-architecture-and-control-plane.md)：建设训推平台若混淆协同边界、拆散多仓微服务、粗放授权或误配ResourceQuota，极易引发依赖割裂、共享网盘越权与超额排队死锁。围绕横向治理中枢，串联全局架构基线、统一大仓架构与多租角色配额治理建设。
- [37 | LLMOps平台全景与全局架构设计：物料流转闭环、双轨协同边界与全栈组件基线](https://johng.cn/ai/thousand-gpu-cluster/llmops-panorama-and-distributed-task-execution-lifecycle.md)：大模型时代语料、镜像与权重体量剧增，有盘训练与无盘推理状态迥异且应用发版与模型演进节奏错位，缺乏跨层协同边界极易陷入耦合泥潭。系统梳理LLMOps四大物料飞轮与DevOps双轨协同架构，绘出五平面全栈依赖蓝图并锁定生产组件版本基线。
- [38 | 训推平台控制面大仓与高可用设计：Monorepo模块解耦、防退化守则与轻量租约选主](https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-platform-global-architecture-and-monorepo.md)：建设训推平台控制面时，若拆散为碎片化多仓微服务极易陷入分布式事务泥潭并割裂智能体上下文，而职责混写又会导致耦合退化与多副本写竞态。划清五大业务子平台与双横向中枢的大仓边界及防退化守则，提供数据库轻量租约选主实现。
- [39 | 训推平台多租户与配额治理：分层RBAC、安全边界与Volcano队列同步](https://johng.cn/ai/thousand-gpu-cluster/multi-tenant-rbac-and-volcano-quota-governance.md)：多团队共用千卡集群时，粗放授权易引发共享网盘越权与线上误变更，而仅靠数据库加减或误设ResourceQuota又会导致账实失准与排队死锁。设计分层RBAC角色与四道安全边界，落地事务发件箱驱动的Volcano队列配额双向同步。

### 5.2 智算底座纳管与算力资源池平台建设

- [5.2 智算底座纳管与算力资源池平台建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/compute-infrastructure-and-node-pool-platform.md)：物理集群就绪后，若控制面紧耦合单池、穿透轮询底座或手工维护硬件表格，极易引发APIServer雪崩、跨网失联、拓扑漂移与返修机带病入池。串联多集群解耦选型、瘦身Informer状态同步、双通道反向隧道与智算CMDB节点池建设。
- [40 | 多集群智算架构选型与控制面解耦设计：演进驱动力、主流方案对比与实践基线](https://johng.cn/ai/thousand-gpu-cluster/multi-cluster-architecture-selection-and-control-plane-decoupling.md)：将平台控制面同单套算力集群紧耦合部署极易共享维护爆炸半径，而盲目照搬中心联邦层又会遮蔽训练本地共享网盘与单池拓扑细节。剖析多集群演进三大痛点，横向对比四类主流智算管控架构，确立控制面解耦选型准则与演进基线。
- [41 | 高并发K8s状态同步：SharedInformer瘦身、防雪崩与Operator](https://johng.cn/ai/thousand-gpu-cluster/high-concurrency-k8s-informer-sync-and-custom-operator-design.md)：平台直连轮询千卡集群易打垮APIServer，而起步一刀切自研Operator又会陷入高昂维护泥潭。结合规模与复杂度确立三阶段演进路线，以高性价比控制面裁剪版Informer与防抖限流同步为主力实现，并附Operator下沉参考。
- [42 | 双通道多集群纳管底座与反向隧道实现：异构集群画像、对等网格与路由器设计](https://johng.cn/ai/thousand-gpu-cluster/dual-channel-multi-cluster-management-and-reverse-tunnel-router.md)：跨机房纳管异构算力池时，有盘训练任务易误投无盘推理集群，外租池禁开6443入向端口导致无法直连，单座边缘集群断网更会拖垮全局查询。设计异构集群能力画像、remotedialer对等隧道网格与故障熔断，给出双模路由器实现。
- [43 | 智算硬件CMDB与节点池管控平台建设：拓扑对账、三池切卡与RMA闭环](https://johng.cn/ai/thousand-gpu-cluster/ai-hardware-cmdb-and-node-pool-lifecycle-platform.md)：手工维护设备表格易致叶脊线缆与集群拓扑漂移，带病返修机直入生产池及手工改标切卡更会炸毁千卡长训并令折旧成本失准。拆解智算CMDB五级台账与拓扑自动对账、节点七态RMA闭环、三池与切卡原子编排及参考实现。

### 5.3 AI数据处理平台与语料流水线建设

- [5.3 AI数据处理平台与语料流水线建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/data-processing-platform.md)：原始多模态语料噪声丛生、手写脚本清洗抢占昂贵训练卡及线上坏例回流断链是制约大模型效果的源头瓶颈。围绕AI数据处理平台整体架构、开源选型、功能矩阵及KubeRay异构清洗与合成蒸馏流水线展开平台建设实践。
- [44 | AI数据处理平台架构设计与核心功能建设：开源方案选型、全栈功能矩阵与数据配方编排](https://johng.cn/ai/thousand-gpu-cluster/ai-data-processing-platform-architecture-and-recipe-governance.md)：非结构化文档版面错乱、跨源语料重复、偏好标注低效及隐私泄露易从源头污染模型训练。剖析数据处理平台建设目标，对比五大环节开源方案并锁定当前选型基线，拆解四层架构与功能矩阵，提供版本化配方编排与资产交接参考实现。
- [45 | 大规模语料清洗与合成蒸馏：KubeRay与Data-Juicer异构混跑实践](https://johng.cn/ai/thousand-gpu-cluster/distributed-corpus-curation-and-synthetic-distillation-kuberay-data-juicer.md)：整机GPU混跑正则分词与模型打分易致算力空转，单机脚本处理TB级语料更会频发内存溢出。基于KubeRay与Data-Juicer设计CPU与潮汐GPU异构反压管线、分布式去重与在线合成蒸馏，并落地Ubuntu 26.04实践。

### 5.4 统一AI资产平台与大制品加速建设

- [5.4 统一AI资产平台与大制品加速建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/unified-asset-platform.md)：多租户控制面就绪后，数据集与百GB模型权重散落个人目录、版本血缘断链、训推存储形态冲突与废弃分片堆积成为核心痛点。围绕统一AI资产平台架构治理与底层双轨存储传输加速两篇专章，打通千卡训推静态物料交换闭环。
- [46 | 统一AI资产平台架构设计与核心功能建设：多维资产模型、版本血缘与冷热存储治理](https://johng.cn/ai/thousand-gpu-cluster/unified-ai-asset-platform-architecture-and-governance.md)：模型权重与语料散落个人目录、可变标签导致实验失溯、清理误删及权重投毒是AI资产治理顽疾。对比主流开源方案并锁定当前选型与理由，拆解统一资产平台四层架构、六大功能模块、三层CAS不可变血缘及安全准入与引用计数GC参考实现。
- [47 | 资产平台底层存储编排与大制品加速建设：训推双轨供给、分片秒传与容器在线固化镜像](https://johng.cn/ai/thousand-gpu-cluster/unified-asset-registry-csi-multipart-upload-and-image-commit.md)：百GB模型权重经网关流式中转极易超时断流，混淆训练高速共享网盘挂载与在线推理无状态供给更会引发存储耦合与跨空间冗余。承接资产平台架构，深入拆解训推双轨存储供给编排、S3预签名分片秒传与容器差量在线固化镜像实现。

### 5.5 开发训练平台与模型流水线建设

- [5.5 开发训练平台与模型流水线建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-training-and-pipeline.md)：资产平台就绪后，交互调试切碎多机训练拓扑、僵尸占卡、异构训练算子割裂、盲目配卡OOM及手工串行微调评测仍是核心瓶颈。围绕资源队列与开发工作台、双算子落地、统一作业预检服务与自动化流水线，打通模型规模化建设闭环。
- [48 | 训练平台队列治理与开发工作台建设：多租隔离、WebIDE代理与SSH网关](https://johng.cn/ai/thousand-gpu-cluster/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway.md)：交互调试随意落入多机训练池会切碎整机拓扑，直接开放NodePort会导致端口失控，长挂容器更会造成严重僵尸占卡。拆解训练平台四类资源队列准入治理、默认无卡开发机编排、WebIDE与单端口SSH双网关及四维判闲回收实现。
- [49 | 分布式训练组件选型与实践：Kubeflow Trainer与KubeRay后训练](https://johng.cn/ai/thousand-gpu-cluster/kubeflow-trainer-and-kuberay-distributed-training-practice.md)：单一批作业难以兼顾同步预训练模板化复用与强化学习多角色异构编排，跨机容器寻址与双平面通信亦易混淆。对比三大云原生训练组件，拆解多机Rank映射与两阶段握手直连机理，落地Kubeflow Trainer与KubeRay异构后训练实战。
- [50 | 分布式训练平台统一作业服务建设：提交前显存拓扑预检、多算子规格转译与实验跟踪集成](https://johng.cn/ai/thousand-gpu-cluster/unified-training-job-service-env-injection-and-experiment-tracking.md)：多套训练算子并存易引发提单割裂、盲目配卡OOM、跨机并行拓扑错配与实验指标散落。梳理统一训练模块架构，详解提交前显存与5D拓扑预检引擎、多算子规格转译、通信挂载注入、多Rank日志及TensorBoard与W&B集成实现。
- [51 | 端到端模型生产流水线（Pipeline）建设：串联语料、微调对齐与评测准入](https://johng.cn/ai/thousand-gpu-cluster/end-to-end-model-production-pipeline-dag-and-quality-gate.md)：手工串行执行语料准备、多阶段微调对齐与基准评测不仅造成夜间算力空等，更易让失血缘或未达标的模型权重流入线上。对比三大工作流引擎，设计版本化DAG流水线模块，串联异构训练编排、自动化质量门禁与制品准入参考实现。

### 5.6 模型评测与安全准入平台建设

- [5.6 模型评测与安全准入平台建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/model-evaluation-and-safety-platform.md)：训练团队自测自发易陷入运动员兼裁判误区，仅看公开题库与总吞吐均值更会掩盖题库泄露、越狱合规失守与排队首字崩塌。围绕独立模型评测与安全准入平台建设，打通能力基准、安全红队、防注水盲测与Goodput压测门禁。
- [52 | 模型评测与服务压测平台建设：三维门禁、防注水盲测与Goodput拐点标定](https://johng.cn/ai/thousand-gpu-cluster/llm-api-benchmarking-ttft-tpot-goodput-and-anti-gaming-evaluation.md)：训练与推理自测放行易致刷分注水与越狱风险外溢，仅看总吞吐均值更会掩盖高并发首字延迟崩塌。拆解独立评测与安全平台架构、三维开源选型与功能矩阵，结合Ubuntu 26.04落地防注水盲测与Goodput拐点标定。

### 5.7 推理服务与AI网关平台建设

- [5.7 推理服务与AI网关平台建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-inference-and-ai-gateway.md)：模型通过评测准入后，在线生产推理直面显存碎片、长提示词抢占解码时延、流式长连接计费防透支及前缀缓存失配等核心挑战。围绕无状态引擎调优、PD分离多机编排、企业级流式AI网关与双层智能路由展开平台建设实践。
- [53 | 大模型推理引擎核心原理与调优：连续批处理、PagedAttention与量化加速](https://johng.cn/ai/thousand-gpu-cluster/llm-inference-engines-continuous-batching-pagedattention-and-quantization.md)：传统静态批处理与连续显存预留会让在线推理显存浪费超六成，盲目挂载共享网盘更会引爆冷启动元数据风暴。拆解推理双阶段物理特征、连续批处理、分页注意力与量化机制，对比主流引擎并落地Ubuntu 26.04无状态部署。
- [54 | 多机分布式推理平台建设：PD分离、Dynamo与Kthena编排及弹性伸缩](https://johng.cn/ai/thousand-gpu-cluster/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling.md)：超大模型单机八卡无法容纳，传统一体化混跑更会因长提示词插入导致解码吐词剧烈卡顿。详解PD分离与高速KV缓存直传机制，对比Dynamo与Kthena等多机编排架构，并提供融合潮汐与缓存水位的弹性伸缩参考实现。
- [55 | 企业级AI网关架构设计与建设实践：多租流式鉴权、两阶段Token配额对账与灰度治理](https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice.md)：传统七层网关按请求数限流无法防御超长上下文刷爆预算，流式连接中断未透传更会让后端显卡空烧算力。对比主流AI网关架构，拆解虚拟密钥、两阶段Token预扣对账、断连止损与灰度治理，并落地Ubuntu 26.04实践。
- [56 | 大模型智能推理路由建设实战：KVCache感知前缀亲和路由与混合模型语义路由](https://johng.cn/ai/thousand-gpu-cluster/intelligent-inference-routing-kvcache-affinity-and-semantic-router-practice.md)：多副本推理若采用传统轮询转发会让前缀KV缓存命中率归零，所有简单请求无脑打向百亿旗舰模型更会导致算力成本翻倍。拆解KV缓存感知软亲和打分路由与ExtProc混合模型语义路由，落地Ubuntu 26.04实战与参考代码。

### 5.8 智算FinOps成本与效能运营平台建设

- [5.8 智算FinOps成本与效能运营平台建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/ai-finops-and-cost-governance.md)：千卡智算集群硬件折旧与电费高昂，若将硬件物理台账同成本运营混淆或缺乏穿透归因，算力与存储极易沦为大锅饭黑盒。围绕横向FinOps运营平台建设，汇聚四路计量事实打通卡时账本、低效治理与百万Token成本核算。
- [57 | 智算FinOps成本与运营平台建设：卡时计量、低效治理与百万Token核算](https://johng.cn/ai/thousand-gpu-cluster/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting.md)：千卡智算集群折旧与电费高昂，若混淆硬件物理台账与财务运营或缺乏Token穿透归因，昂贵算力极易沦为大锅饭黑盒。厘清FinOps横向边界，设计时间桶多池卡时与存储账本、低效治理报表及单百万Token成本核算实现。
