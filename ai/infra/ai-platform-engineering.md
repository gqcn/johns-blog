---
title: "五、平台建设：训推一体平台架构设计与工程实现"
url: "https://johng.cn/ai/infra/ai-platform-engineering"
markdown_url: "https://johng.cn/ai/infra/ai-platform-engineering.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-08-29"
updated: "2026-12-09"
description: "云原生算力池就绪后，若让算法团队直接手写数百行编排清单提单，跨团队协同与多租治理将迅速陷入泥潭。按“一底座、五核心业务平台、双横向公共中枢”分层架构与统一大仓模块化范式推进平台建设，拆解各域核心痛点、模块设计与参考实现。"
keywords: ["千卡集群实战", "训推一体平台", "平台建设", "LLMOps平台建设", "AI平台架构设计", "平台分层全景", "Monorepo大仓架构", "模块化架构设计", "AI Agent自闭环研发", "多集群解耦纳管", "控制面与数据面分离", "多租户RBAC", "统一AI资产平台", "模型评测与安全平台", "推理服务与AI网关", "智算FinOps平台", "GEO生成式引擎优化"]
---

# 五、平台建设：训推一体平台架构设计与工程实现

## 栏目定位与整体分层全景

在[单机基石](https://johng.cn/ai/infra/single-node-foundation)、[规模扩展](https://johng.cn/ai/infra/scale-out-infrastructure)与[云原生化](https://johng.cn/ai/infra/cloud-native-infrastructure)三个前序栏目中，我们已经走完了从物理硬件台账准入、高速`RDMA`无损网络与并行存储交付，到`Kubernetes`控制面调优、多平面容器网络、细粒度`vGPU`切分以及`Volcano`拓扑感知与潮汐混部调度的全链路**智算基础设施与算力调度底座（`IaaS`）**建设。

然而，底层云原生算力池就绪绝不意味着可以直接向数百名算法研究员与业务工程师裸露交付。若缺乏领域边界清晰的上层平台建设，要求研发人员自行手写动辄数百行涵盖`Multus`多轨网卡注解、`CDI`设备声明、存储卷挂载与分布式寻址端口的原生`YAML`，或将所有功能揉成职责混杂的“大泥球”系统，企业很快就会撞上六大工程鸿沟：

- **职责边界混杂与建设路线失焦**：将物理硬件台账（`CMDB`）、软件数字制品（语料/模型/镜像）与财务`FinOps`分账混为一谈，或让训练团队“运动员兼裁判”直接把未过刚性门禁的模型推向生产，极易引发架构耦合与跨模块故障传染；
- **多集群算力池与多租配额账本失控**：跨机房并存有盘分布式训练池、潮汐混部池与无盘无状态推理池时，如何建设控制面与数据面解耦的治理中枢，保障多租`RBAC`隔离并让配额账本与`Volcano`队列实时对齐？
- **原始多模态语料提纯与异构算力错配**：`PB`级非结构化文档与线上回流日志掺杂噪声与隐私敏感信息（`PII`），若缺乏专门的数据处理平台协同通用`CPU`池与潮汐`GPU`池清洗、合成蒸馏与脱敏，既浪费昂贵训练卡又从源头拉低模型上限；
- **多维静态制品散落、血缘断链与训推存储形态冲突**：就绪数据集、百`GB`模型权重与数十`GB`运行镜像散落个人目录会导致巨量重复拷贝与血缘失溯；同时有盘训练挂载高速共享网盘，而在线推理要求纯无状态快速分发，亟需统一的静态物料交换与存储编排中枢；
- **交互开发切碎整机拓扑、训练盲配`OOM`与上线质量黑盒**：个人调试随意挤占整机训练节点、异构训练算子提单割裂，且在模型进入生产前缺乏独立客观的能力基准、安全红队、防注水私域盲测与`Goodput`容量压测硬门禁；
- **流式推理路由失配与算力存储成本“大锅饭”**：长连接`SSE`流式调用下传统网关无法感知`Token`配额与`Prefix KV Cache`亲和位置，且管理层算不清硬件折旧电费、冷热存储占用与单百万`Token`背后的真实成本账单。

遵循`AI Infra`行业最佳实践，本章按**领域正交、控制面与数据面分离、生产与运营解耦**原则，将企业级训推一体平台建设规划为**“1个底层智算底座（前序规模扩展与云原生化栏目）+ 5个核心业务子平台 + 2个横向公共中枢”**的全局分层架构：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 18, "rankSpacing": 44, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph HubA ["<span style='white-space:nowrap'><b>横向中枢 A · 统一控制面与多租治理中枢</b></span>"]
        direction LR
        HA1["<b>全局全景与统一大仓高可用选主</b>"] --- HA2["<b>全局 IAM / 分层 RBAC · 工作空间隔离与 Volcano 队列配额双向同步</b>"]
    end

    subgraph CoreBiz ["<span style='white-space:nowrap'><b>核心业务层 · 沿大模型生产与消费主线的五大正交子平台</b></span>"]
        direction LR
        P1["<b>① AI 数据处理平台</b><br/>多模态解析 · 异构清洗去重<br/>合成蒸馏 · PII 脱敏配方"] ==>|"注册不可变<br/>就绪语料"| P2["<b>② 统一 AI 资产平台</b><br/>数据/模型/镜像/模板目录<br/>CAS 血缘 · 双轨存储编排"]
        P2 <==>|"热盘预热挂载<br/>回写候选权重"| P3["<b>③ 开发与训练平台</b><br/>无卡工作台 · 5D 拓扑预检<br/>分布式训练与 Pipeline"]
        P3 ==>|"触发准入核验"| P4["<b>④ 模型评测与安全平台</b><br/>能力基准 · 安全红队<br/>防注水盲测 · Goodput 压测"]
        P4 ==>|"回写准入结论晋升 Released"| P2
        P2 ==>|"无状态快速分发<br/>定稿模型与镜像"| P5["<b>⑤ 推理服务与 AI 网关平台</b><br/>无状态/PD 分离弹性推理<br/>流式计费 · 缓存与语义路由"]
        P5 -.->|"脱敏回流线上真实 Badcase 反哺数据飞轮"| P1
    end

    subgraph IaaS ["<span style='white-space:nowrap'><b>底层底座 · 智算基础设施纳管与算力资源池平台（管控面 + 底层网存与调度数据面）</b></span>"]
        direction LR
        I1["<b>多集群双通道解耦纳管</b><br/>异构集群画像 · 反向隧道 · 瘦身 Informer"] --- I2["<b>五级智算 CMDB 与资源池管控</b><br/>拓扑对账 · 烤机准入 · 三池切卡 · RMA 闭环"] --- I3["<b>物理网存与云原生调度数据面</b><br/>RDMA/并行存储 · K8s + Volcano · 切卡混部"]
    end

    subgraph HubB ["<span style='white-space:nowrap'><b>横向中枢 B · 智算 FinOps 运营平台与全栈可观测自愈</b></span>"]
        direction LR
        HB1["<b>智算 FinOps 成本与效能运营</b><br/>汇聚硬件 CMDB TCO + 多池卡时 + 资产存储 + 网关 Token<br/>精细分账 · 低效空烧治理 · 单百万 Token 成本穿透归因"] --- HB2["<b>全栈可观测与容错自愈（后续专章）</b><br/>五维遥测监控 · 链路追踪 · 硬件自动隔离与秒级续训"]
    end

    HubA ==>|"<span style='white-space:nowrap'>统一注入身份权限、组织隔离与集群队列配额契约</span>"| CoreBiz
    CoreBiz ==>|"<span style='white-space:nowrap'>经算力底座管控面声明式下发计算与存储负载</span>"| IaaS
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

围绕上述全景蓝图，本章严格划清**物理硬件资产与节点池归智算底座平台（`CMDB / node`）、静态数字制品归统一`AI`资产平台、质量安全裁决归独立评测平台、成本核算与效能治理归`FinOps`运营中枢**的正交边界，按八个子栏目逐层推进平台建设（横向中枢`B`的另一翼“全栈可观测性与千卡容错自愈”将在后续专章展开）。

本章涉及的声明式清单、验证指令与核心参考代码，默认统一以**`Ubuntu 26.04 LTS`**环境为例。若对前序`Multus`多平面`RDMA`容器网络或`Volcano`层级队列与`PodGroup`机制尚不熟悉，建议先回顾[云原生千卡容器网络架构设计](https://johng.cn/ai/infra/cni-selection-and-multus-dual-plane-architecture)与[Volcano批调度核心架构与生产定制](https://johng.cn/ai/infra/volcano-architecture-hierarchical-queue-gang-and-preemption)。

## 阅读优先级与篇幅详略指南

本栏目覆盖八大子平台模块、三十余篇系统工程长文。在整套`AI Infra`训推一体平台中，各子平台的工程复杂度与底层算力耦合深度并非均等——其中**[开发训练平台](https://johng.cn/ai/infra/ai-platform-engineering/distributed-training-and-pipeline)**与**[推理服务与AI网关平台](https://johng.cn/ai/infra/ai-platform-engineering/distributed-inference-and-ai-gateway)**直面整机`RDMA`拓扑保护、异构分布式训练算子、推理引擎内核、`PD`分离与流式智能路由，技术复杂度最高、最难直接套用现成成品，因此专栏投入最大篇幅逐层深挖；其余上下游支撑与横向闭环栏目则更侧重帮助读者立住架构边界、选型坐标与关键契约。建议按以下三档优先级安排阅读节奏：

| 阅读优先级 | 对应子栏目 | 篇幅与定位说明 | 建议阅读方式 |
| :---: | :--- | :--- | :--- |
| **核心主战场** | [开发训练平台与模型流水线](https://johng.cn/ai/infra/ai-platform-engineering/distributed-training-and-pipeline)<br/>[推理服务与AI网关平台](https://johng.cn/ai/infra/ai-platform-engineering/distributed-inference-and-ai-gateway) | 十篇 / 十一篇；整个`AI Infra`平台中复杂度最高、与底层算力通信和流式流量强耦合的两大深水区，按业务功能模块循序拆解 | **重点精读**，深入掌握队列治理、多范式训练、排障实验、运行期止损、无状态部署、`PD`分离与流式路由全链路实现 |
| **骨架与底座** | [平台全局架构与多租治理](https://johng.cn/ai/infra/ai-platform-engineering/platform-global-architecture-and-control-plane)<br/>[智算底座纳管与算力资源池](https://johng.cn/ai/infra/ai-platform-engineering/compute-infrastructure-and-node-pool-platform) | 三篇 / 四篇；定义大仓解耦骨架、多租配额账本与`Kubernetes`高并发状态同步底座 | **通读主线**；智算底座栏目的后两篇（跨网反向隧道与硬件`CMDB`）在单集群起步阶段可先了解思路 |
| **支撑与闭环** | [AI数据处理平台](https://johng.cn/ai/infra/ai-platform-engineering/data-processing-platform)<br/>[统一AI资产平台](https://johng.cn/ai/infra/ai-platform-engineering/unified-asset-platform)<br/>[模型评测与安全准入](https://johng.cn/ai/infra/ai-platform-engineering/model-evaluation-and-safety-platform)<br/>[智算FinOps成本运营](https://johng.cn/ai/infra/ai-platform-engineering/ai-finops-and-cost-governance) | 各两至四篇；完整企业级`LLMOps`不可或缺的上下游支撑与横向经营闭环，早期常可借现成开源工具或轻量方式过渡 | **初读重在通过各栏目首篇了解定位、选型与上下游交接边界**，待团队实际建设到对应模块时再回头精读参考实现 |

## 编写规范与工程架构定位

企业级训推一体平台横跨统一前端控制台、`CLI`命令行与`Agent Skill`、多业务领域模块、关系型账本库与多集群`SharedInformer`云原生适配底座，完整工程体量极为庞大。为了让内容始终保持高信息密度与长期通用价值，本章严格遵循以下三项核心定位准则：

1. **聚焦关键架构设计与核心参考实现，不堆砌常规业务代码**：本章各篇文章**不会提供完整的项目脚手架与常规`CRUD`业务代码**，而是统一围绕**核心痛点与职责边界**、**子平台开源选型与功能矩阵**、**关键模块工程设计要点**以及**高复杂度机制的关键参考代码**（如配额双向同步、`SharedInformer`裁剪防抖、`S3`分片秒传签名、单端口`SSH`复用、评测拐点准入与时间桶成本归因等）展开。
2. **按`2B`控制面场景采用“统一大仓（`Monorepo`） + 模块化单体”设计，赋能`AI Agent`自闭环建设**：代码维护方式（大仓 vs 独立单仓/多仓）与系统运行架构（模块化单体 vs 微服务）属于两个不同维度——微服务同样可以通过大仓维护代码与依赖关系，并非对立概念；鉴于训推控制面属于典型的`2B`管控平台场景，本专栏在代码维护上选用统一大仓、在运行架构上选用模块化单体，前端呈现为一套统一的动态菜单控制台，后端按上述子平台全景划分为职责正交、通过单向显式接口契约解耦的领域模块（涵盖多租控制面与集群纳管、数据处理、统一资产、开发训练、模型评测、推理网关与`FinOps`运营），并将需求规格、接口契约、前后端代码、单元测试、`E2E`测试与本地`kind`仿真环境收口于同一仓库，让`AI Coding Agent`在单一代码库上下文中高效完成**设计、编码、测试、部署**自闭环。
3. **剥离易过时的硬件型号绑定，聚焦跨代际通用平台架构**：加速卡代际演进极快，本章弱化具体服务器型号选型，基于抽象算力资源池、通用资源规格契约与标准云原生接口推进软件平台建设，确保架构具备跨硬件代际的长期生命力。

:::tip 平台建设建议：结合大仓模式与本站GEO能力驱动AI Agent辅助建设
在实际推进训推一体平台建设时，若团队研发协作规模适中且希望降低跨仓契约同步成本，可采用大仓模式组织工程目录，直接让`AI Agent`（如`Claude Code`、`Codex`、`Cursor`、`Antigravity`等智能体）参考本栏目文章中的平台职责边界、模块设计要点与关键参考代码，结合团队既有技术栈自闭环推进模块落地与自动化验收。

本站所有文章均已原生支持[GEO生成式引擎优化](https://johng.cn/ai/generative-engine-optimization)（`Generative Engine Optimization`）：任意文章页面链接直接追加`.md`后缀（或点击文章右上角的复制`Markdown`按钮）即可获取剔除前端导航噪声的纯净`Markdown`原文，完整保留章节脉络、`Mermaid`架构图源码、契约表格与参考代码，同时提供全站机器可读索引（`https://johng.cn/llms.txt`），便于`AI Agent`零折损精准读取。
:::

## 栏目目录

## 目录导航

### 5.1 平台全局架构与多租治理中枢建设

- [37 | LLMOps平台全景与全局架构设计：物料流转闭环、双轨协同边界与全栈组件基线](https://johng.cn/ai/infra/llmops-panorama-and-distributed-task-execution-lifecycle.md)：大模型时代语料、镜像与权重体量剧增，有盘训练与无盘推理状态迥异且应用发版与模型演进节奏错位，缺乏跨层协同边界极易陷入耦合泥潭。系统梳理LLMOps四大物料飞轮与DevOps双轨协同架构，绘出五平面全栈依赖蓝图并锁定生产组件版本基线。
- [38 | 训推平台控制面大仓与高可用设计：Monorepo模块解耦、防退化守则与轻量租约选主](https://johng.cn/ai/infra/enterprise-ai-platform-global-architecture-and-monorepo.md)：建设2B训推平台控制面时，常易混淆代码维护与服务架构边界，过度拆仓或拆微服务会抬高跨仓协同与分布式事务成本，而职责混写又易引发耦合退化与写竞态。厘清大仓与模块化单体选型依据及防退化守则，提供数据库轻量租约选主实现。
- [39 | 训推平台多租户与配额治理：分层RBAC、安全边界与Volcano队列同步](https://johng.cn/ai/infra/multi-tenant-rbac-and-volcano-quota-governance.md)：多团队共用千卡集群时，粗放授权易引发共享网盘越权与线上误变更，而仅靠数据库加减或误设ResourceQuota又会导致账实失准与排队死锁。设计分层RBAC角色与四道安全边界，落地事务发件箱驱动的Volcano队列配额双向同步。
- [5.1 平台全局架构与多租治理中枢建设](https://johng.cn/ai/infra/ai-platform-engineering/platform-global-architecture-and-control-plane.md)：建设2B训推平台若混淆协同边界、盲目分仓拆微服务、粗放授权或误配ResourceQuota，极易引发跨仓割裂、分布式事务沉重、网盘越权与排队死锁。围绕横向治理中枢，串联全局架构基线、大仓模块化单体与多租配额治理。

### 5.2 智算底座纳管与算力资源池平台建设

- [40 | 多集群智算架构选型与控制面解耦设计：演进驱动力、主流方案对比与实践基线](https://johng.cn/ai/infra/multi-cluster-architecture-selection-and-control-plane-decoupling.md)：将平台控制面同单套算力集群紧耦合部署极易共享维护爆炸半径，而盲目照搬中心联邦层又会遮蔽训练本地共享网盘与单池拓扑细节。剖析多集群演进三大痛点，横向对比四类主流智算管控架构，确立控制面解耦选型准则与演进基线。
- [41 | 高并发K8s状态同步：SharedInformer瘦身、防雪崩与Operator](https://johng.cn/ai/infra/high-concurrency-k8s-informer-sync-and-custom-operator-design.md)：平台直连轮询千卡集群易打垮APIServer，而起步一刀切自研Operator又会陷入高昂维护泥潭。结合规模与复杂度确立三阶段演进路线，以高性价比控制面裁剪版Informer与防抖限流同步为核心实现，并附Operator下沉参考。
- [42 | 双通道多集群纳管底座与反向隧道实现：异构集群画像、对等网格与路由器设计](https://johng.cn/ai/infra/dual-channel-multi-cluster-management-and-reverse-tunnel-router.md)：跨机房纳管异构算力池时，有盘训练任务易误投无盘推理集群，外租池禁开6443入向端口导致无法直连，单座边缘集群断网更会拖垮全局查询。设计异构集群能力画像、remotedialer对等隧道网格与故障熔断，给出双模路由器实现。
- [43 | 智算硬件CMDB与节点池管控平台建设：拓扑对账、三池切卡与RMA闭环](https://johng.cn/ai/infra/ai-hardware-cmdb-and-node-pool-lifecycle-platform.md)：手工维护设备表格易致叶脊线缆与集群拓扑漂移，带病返修机直入生产池及手工改标切卡更会炸毁千卡长训并令折旧成本失准。拆解智算CMDB五级台账与拓扑自动对账、节点七态RMA闭环、三池与切卡原子编排及参考实现。
- [5.2 智算底座纳管与算力资源池平台建设](https://johng.cn/ai/infra/ai-platform-engineering/compute-infrastructure-and-node-pool-platform.md)：物理集群就绪后，若控制面紧耦合单池、穿透轮询底座或手工维护硬件表格，极易引发APIServer雪崩、跨网失联、拓扑漂移与返修机带病入池。串联多集群解耦选型、瘦身Informer状态同步、双通道反向隧道与智算CMDB节点池建设。

### 5.3 AI数据处理平台与语料流水线建设

- [44 | AI数据处理平台架构设计与核心功能建设：开源方案选型、全栈功能矩阵与数据配方编排](https://johng.cn/ai/infra/ai-data-processing-platform-architecture-and-recipe-governance.md)：非结构化文档解析失真、跨源语料重复、隐私泄露与私域逻辑难接入易从源头污染训练。剖析数据处理平台建设目标，对比五大环节开源方案并锁定选型基线，拆解四层架构、功能矩阵与三层自定义扩展机制，给出异构分流与资产交接参考实现。
- [45 | 大规模语料清洗与合成蒸馏：KubeRay与Data-Juicer异构混跑实践](https://johng.cn/ai/infra/distributed-corpus-curation-and-synthetic-distillation-kuberay-data-juicer.md)：整机GPU混跑正则分词与模型打分易致算力空转，单机脚本洗数更频发内存溢出。基于KubeRay与Data-Juicer设计CPU与潮汐GPU异构反压管线、分布式去重与合成蒸馏，并落地自定义UDF算子及Ray Data脚本实践。
- [5.3 AI数据处理平台与语料流水线建设](https://johng.cn/ai/infra/ai-platform-engineering/data-processing-platform.md)：原始多模态语料噪声丛生、手写脚本清洗抢占昂贵训练卡及线上坏例回流断链是制约大模型效果的源头瓶颈。围绕AI数据处理平台整体架构、开源选型、功能矩阵及KubeRay异构清洗与合成蒸馏流水线展开平台建设实践。

### 5.4 统一AI资产平台与大制品加速建设

- [46 | 统一AI资产平台架构设计与核心功能建设：多维资产模型、版本血缘与冷热存储治理](https://johng.cn/ai/infra/unified-ai-asset-platform-architecture-and-governance.md)：模型权重与语料散落个人目录、可变标签导致实验失溯、清理误删及权重投毒是AI资产治理顽疾。对比主流开源方案并锁定当前选型与理由，拆解统一资产平台四层架构、六大功能模块、三层CAS不可变血缘及安全准入与引用计数GC参考实现。
- [47 | 资产平台底层存储编排与大制品加速建设：训推双轨供给、分片秒传与容器在线固化镜像](https://johng.cn/ai/infra/unified-asset-registry-csi-multipart-upload-and-image-commit.md)：百GB模型权重经网关流式中转极易超时断流，混淆训练高速共享网盘挂载与在线推理无状态供给更会引发存储耦合与跨空间冗余。承接资产平台架构，深入拆解训推双轨存储供给编排、S3预签名分片秒传与容器差量在线固化镜像实现。
- [5.4 统一AI资产平台与大制品加速建设](https://johng.cn/ai/infra/ai-platform-engineering/unified-asset-platform.md)：多租户控制面就绪后，数据集与百GB模型权重散落个人目录、版本血缘断链、训推存储形态冲突与废弃分片堆积成为核心痛点。围绕统一AI资产平台架构治理与底层双轨存储传输加速两篇专章，打通千卡训推静态物料交换闭环。

### 5.5 开发训练平台与模型流水线建设

- [48 | 开发训练架构设计与队列治理：分层蓝图、开源选型与整机防碎片准入](https://johng.cn/ai/infra/training-architecture-selection-and-queue-governance.md)：一体式开源套件难适配多池RDMA网络，纯白屏点击也脱离算法黑屏研发习惯，零碎调试更会切碎八卡整机拓扑。厘清开发训练四层架构、六层开源选型与CLI基础操作面设计，落地四类队列准入隔离、整机形状校验与整机碎卡双视图。
- [49 | 交互式开发工作台：默认无卡编排、WebIDE泛域名代理与单端口SSH网关](https://johng.cn/ai/infra/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway.md)：粗暴分配常驻带卡容器与静态NodePort极易耗尽端口池、引发路径割裂，锁屏忘关机更会导致僵尸占卡。对比工作台架构及临时NodePort与单端口SSH网关双模接入，详解无卡编排、静态泛域名代理与四维判闲无损休眠。
- [50 | 同步预训练与微调：VolcanoJob编排、5D显存预检与统一作业注入](https://johng.cn/ai/infra/spmd-pretraining-and-sft-kubeflow-trainer-vram-precheck.md)：多机同步预训练若仅做YAML透传，易因低估激活显存或跨机张量并行导致排队数小时后秒级OOM。对比VolcanoJob与Kubeflow Trainer架构权衡，贯通两阶段通信、5D显存拓扑预检、五道基线注入与单任务VolcanoJob实战。
- [51 | 强化学习异构后训练：混合引擎、KubeRay成组编排与转译实战](https://johng.cn/ai/infra/rlhf-post-training-kuberay-hybrid-engine-and-verifier.md)：强化学习后训练交织在线采样、判分与梯度更新，单同构脚本难以承载，缺成组调度更易引发算力死锁。循序拆解四大角色与混合及分离双范式，权衡VolcanoJob与KubeRay三类编排路线，落地无卡Head成组护栏、转译代码与实操。
- [52 | 强化学习后训练运行期治理：权重热同步、长尾削峰与外置Verifier沙箱](https://johng.cn/ai/infra/rlhf-runtime-weight-sync-straggler-and-verifier-sandbox.md)：多机强化学习作业启动后，权重热同步耗时、长思维链采样拖尾、不可信代码判题风险与奖励投机训崩成为核心高墙。拆解显存睡眠唤醒与跨池热广播、三层长尾治理、无网Verifier沙箱及KL与策略熵防线，落地预检与限流清单。
- [53 | 作业可观测与排障诊断：四阶段耗时、多Rank日志与受控排障终端](https://johng.cn/ai/infra/training-job-observability-multirank-logs-and-diagnostics.md)：多机训练卡死崩溃、K8s事件过期丢现场或满屏NCCL超时掩盖首错，会让分布式排障寸步难行。拆解四阶段耗时与事件持久化、双通道多Rank日志与首错聚焦、受控WebShell、假死现场取证及两阶段异步智能排障闭环实现。
- [54 | 实验跟踪与配置复现：版本化模板、按需TensorBoard与离线血缘闭环](https://johng.cn/ai/infra/experiment-tracking-templates-tensorboard-and-lineage.md)：高频训练迭代中，手工记目录、伴生常驻看板与隔离断网易致超参失溯、标量黑盒与跨基座误判。对比主流跟踪方案，设计版本化模板与Project/Run模型、按需缩零看板与tfevents异步解析、有界超参搜索及Agent实验闭环。
- [55 | 训练运行期资源治理与止损：僵死空烧检测、动力学早停与边界熔断](https://johng.cn/ai/infra/training-runtime-resource-governance-and-stop-loss.md)：多机训练进入运行态后，静默僵死、申多用少、Loss发散空烧与Checkpoint写爆网盘极易吞噬高价卡时。拆解分级治理边界、四路无侵入探测、合法窗口豁免降噪、四类浪费治理闭环、L0至L3分级止损与差异化优雅退场及Go实现。
- [56 | 端到端模型生产流水线（Pipeline）：语料衔接、微调对齐与评测准入](https://johng.cn/ai/infra/end-to-end-model-production-pipeline-dag-and-quality-gate.md)：手工串行衔接语料、微调对齐与评测易致夜间算力空窗与失血缘入库。循序对比重型开源引擎、嵌入式库与控制面轻量自研方案的成本收益，落地内置DAG状态机、极简YAML契约、零拷贝断点续跑与独立评测门禁，并给出Go核心参考实现。
- [57 | 训练平台AI Native协同与受控自治：CLI契约、进程内小助手与规格推荐](https://johng.cn/ai/infra/training-ai-native-cli-agent-assistant-and-rightsizing.md)：传统训练平台只面向网页点击，缺少机器可读CLI契约、AI Agent接入护栏与写操作红线，易致超规盲提与隐性资源虚占。拆解CLI双流与语义退出码、Skill护栏、进程内小助手与确认门禁、历史画像规格推荐及三端漏斗实现。
- [5.5 开发训练平台与模型流水线建设](https://johng.cn/ai/infra/ai-platform-engineering/distributed-training-and-pipeline.md)：资产底座就绪后，调试占碎拓扑、僵尸占卡、盲配OOM、后训练失稳、僵死空烧、Loss发散与超参失溯是核心瓶颈。沿算法全流程拆解队列契约、工作台、同步与RL训练、排障取证、智能实验、运行期止损治理及轻量流水线。

### 5.6 模型评测与安全准入平台建设

- [58 | 模型评测与安全准入架构设计：评测价值、主流Benchmark与开源选型](https://johng.cn/ai/infra/model-evaluation-platform-architecture-benchmarks-and-selection.md)：训练产出或外采大模型若缺乏客观标尺，极易陷入刷榜退化、越狱失守与容量盲配。剖析模型评测的核心业务价值与主流Benchmark谱系，对比三种评测平台演进架构与开源框架选型考量，给出容器构建与控制面编排实现。
- [59 | 模型业务评测与安全红队实战：私域黄金盲测、裁判消偏与越狱对抗门禁](https://johng.cn/ai/infra/model-business-evaluation-blind-testing-llm-judge-and-red-teaming.md)：公开排行榜高分常掩盖业务私域长文失真、工具参数错乱与安全对齐软化。围绕企业三层漏斗评测体系，详解加密私域黄金盲测集轮换、LLM裁判位置交换消偏、结构化契约核验及越狱红队与误拒率双向门禁，提供Ubuntu 26.04实操与参考代码。
- [60 | 流式性能压测与容量规划：Goodput拐点标定、资源核算与准入裁决](https://johng.cn/ai/infra/llm-api-benchmarking-ttft-tpot-goodput-and-anti-gaming-evaluation.md)：仅看裸吞吐均值极易掩盖高并发首字排队崩塌，更导致上线申请GPU卡数与扩容水位失去准绳。拆解SSE四维时延分位与Goodput帕累托拐点，建立从业务流量核算算力卡数与扩容阈值的定量模型，结合Ubuntu 26.04落地压测与准入裁决实现。
- [5.6 模型评测与安全准入平台建设](https://johng.cn/ai/infra/ai-platform-engineering/model-evaluation-and-safety-platform.md)：训练团队自测自发易陷入运动员兼裁判误区，仅看公开题库与总吞吐均值更会掩盖题库泄露、越狱合规失守与容量盲配。围绕独立评测与安全准入平台建设，分三篇拆解评测架构与选型、私域业务盲测与安全红队、流式Goodput压测与资源核算。

### 5.7 推理服务与AI网关平台建设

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
- [5.7 推理服务与AI网关平台建设](https://johng.cn/ai/infra/ai-platform-engineering/distributed-inference-and-ai-gateway.md)：定稿模型进入在线生产后，直面显存碎片、长提示词打断解码、扩缩滞后、流式计费防穿与前缀缓存失配等挑战。先自顶向下立住入口网关至推理池全景架构，再按单机闭环到规模进阶拆解引擎调优、流式AI网关、PD分离、弹性自愈与智能路由。

### 5.8 智算FinOps成本与效能运营平台建设

- [72 | 智算FinOps架构设计与选型：成本痛点、四方正交边界与全栈模块矩阵](https://johng.cn/ai/infra/ai-finops-architecture-selection-and-capability-matrix.md)：千卡智算集群折旧电费高昂且自建卡池与外采商业API并存，若混淆硬件台账与财务运营极易沦为算力存储大锅饭。剖析成本黑盒痛点与四方正交职责边界，对比三种分摊架构及OpenCost与FOCUS选型，拆解四层架构、五大模块矩阵与只读计量契约。
- [73 | 物理TCO定价与多态资源账本：空置双轨挂账、时间桶游标与算力存储积分](https://johng.cn/ai/infra/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting.md)：内部卡时单价拍脑袋、空置损耗与业务单价混算及按作业首尾时间粗算，会导致财务审计失据、跨月结转失真与月末删文件逃单。设计机房折旧加液冷PUE电费TCO建模、空置双轨挂账、版本化费率表及5分钟水位游标多态卡时与冷热存储幂等积分账本。
- [74 | 共享推理Token成本穿透归因：双轨空载剥离、PD分离与混合路由分账](https://johng.cn/ai/infra/inference-token-cost-attribution-idle-allocation-and-finops-governance.md)：多租共享在线推理池常面临单百万Token真实成本黑盒、夜间低谷纯按流量分摊单价暴涨千倍，以及自建池与外采商业API账单割裂难题。设计保底固定加流量变动双轨穿透归因，打通PD分离异构池、多LoRA共基座与混合语义路由统一分账实现。
- [75 | 算力效能审计与预算治理闭环：四象限处方、三级软限流与月结对账实战](https://johng.cn/ai/infra/ai-finops-efficiency-audit-budget-guardrails-and-chargeback.md)：算清资源与Token底账后，若效能报表无法驱动配额回收与冷迁，或预算超支一刀切停服误伤线上生产，成本治理仍会落空。设计剔除豁免窗口的四象限效能审计与自动处方引擎、Showback双栏月结，以及严保核心生产的三级预算软限流闭环。
- [5.8 智算FinOps成本与效能运营平台建设](https://johng.cn/ai/infra/ai-platform-engineering/ai-finops-and-cost-governance.md)：千卡智算集群折旧电费高昂且自建卡池与外采商业API并存，若混淆硬件台账与财务运营极易沦为大锅饭黑盒。按首篇立住架构总纲与选型、后续逐篇深挖TCO定价与时间桶账本、双轨Token穿透归因及四象限效能与预算软限流的脉络推进建设。
