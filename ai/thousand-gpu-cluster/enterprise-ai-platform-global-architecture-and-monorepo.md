---
title: "38 | 训推平台控制面大仓与高可用设计：Monorepo模块解耦、防退化守则与轻量租约选主"
url: "https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-platform-global-architecture-and-monorepo"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-platform-global-architecture-and-monorepo.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.1 平台全局架构与多租治理中枢建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-07"
updated: "2026-12-17"
description: "建设2B训推平台控制面时，常易混淆代码维护与服务架构边界，过度拆仓或拆微服务会抬高跨仓协同与分布式事务成本，而职责混写又易引发耦合退化与写竞态。厘清大仓与模块化单体选型依据及防退化守则，提供数据库轻量租约选主实现。"
keywords: ["千卡集群实战", "训推一体平台", "控制面架构设计", "Monorepo大仓架构", "大仓与单仓", "模块化单体架构", "2B管控平台选型", "AI Agent自闭环研发", "平台职责边界", "单向显式契约", "depguard依赖守卫", "模块按需启停", "防N+1查询", "高可用控制面", "数据库轻量选主", "分布式租约锁", "GoFrame工程实践", "gcron定时调度", "master_only任务分治", "优雅退位机制"]
---

# 38 | 训推平台控制面大仓与高可用设计：Monorepo模块解耦、防退化守则与轻量租约选主

## 统一大仓模块化架构与平台职责划分

![统一大仓Monorepo与控制面正交分层架构：以代码维护与运行架构双维选型矩阵阐明2B控制面选用大仓加模块化单体及五步全链路AI自闭环，展示统一接入多租治理、核心业务与FinOps运营、物料中枢与智算底座及公共技术支撑四层正交职责边界](https://johng.cn/assets/images/image-20c8904ff1db9750f7cfcf99a6de5cc6.webp)

在前面的文章中，我们明确了“上层自研业务控制面 + 下层云原生底座算子”的分层架构范式，并锁定了五大架构平面的全栈组件版本基线。进入上层业务控制面的软件工程建设阶段，团队首先面临两项经常被混为一谈、却决定着研发效能与维护上限的核心决策：**在代码工程维护层面**，前后端、命令行工具、接口契约与测试环境是拆分为多个独立单仓（`Multi-repo`），还是收敛到统一大仓（`Monorepo`）协同维护？**在系统运行架构层面**，控制面涵盖的数据处理、统一资产、开发训练、模型评测、推理网关、多租配额治理与`FinOps`成本运营等业务域，是拆分为独立部署的微服务，还是采用模块化单体设计？

### 厘清大仓维护与模块化单体的双维选型

在讨论平台工程形态之前，先要厘清一个工程实践中极易混淆的概念边界：**“大仓（`Monorepo`）”与“微服务（`Microservices`）”并不处于同一个维度，二者更不是非此即彼的对立关系**。

- **代码工程维护维度（大仓 vs 独立单仓/多仓）**：解决的是源码、契约、构建脚本与依赖关系如何在`Git`仓库中组织。按服务、组件或前后端分别建立独立单仓（多个单仓共同组成`Multi-repo`多仓体系），强调仓库级隔离与团队自治；大仓（`Monorepo`）则将相关应用、公共库与工程配置收口在同一仓库内统一编排。**微服务架构同样可以通过大仓来维护代码并组织服务间依赖关系**——例如`Google`、`Meta`以及[`Kubernetes`](https://kubernetes.io/)等大型多组件或微服务工程，均在大仓内统一管理众多独立服务与公共依赖，并非“做微服务就必须一服务一单仓”，也并非“用大仓就等同于单体应用”。
- **系统运行架构维度（模块化单体 vs 微服务）**：解决的是业务能力在编译交付与运行期如何划分进程边界与通信方式。微服务将不同领域拆分为独立进程分别部署与扩缩，通过`RPC / HTTP`协作；模块化单体（`Modular Monolith`）则在代码层面严格划定高内聚领域模块与单向显式接口契约，而在交付与运行期打包为统一无状态服务进程多副本水平扩展，跨模块协作收口于进程内调用与本地关系型数据库事务。

将这两个正交维度交叉组合，业界常见的四种工程与架构形态及其典型边界如下：

| 组合模式 | 代码维护方式 | 运行部署形态 | 核心特征与典型适用场景 |
| :--- | :---: | :---: | :--- |
| **独立单仓/多仓 + 单体** | 前后端、`CLI`与共享包分拆单仓 | 后端单一服务进程交付 | 结构简单、仓库权限清晰，但跨端契约同步与联调需多仓协同，易割裂`AI`研发上下文 |
| **独立单仓/多仓 + 微服务** | 一服务一单仓（`Multi-repo`） | 多独立服务进程分布式部署 | 契合超大规模多团队强自治与仓库级权限隔离的高并发业务，但跨仓编排与契约治理成本高 |
| **大仓 + 微服务** | 统一大仓组织多服务与共享依赖 | 多独立服务进程分布式部署 | 兼顾微服务独立弹性扩缩、异构技术栈与大仓统一契约/依赖管理，便于`AI Coding Agent`跨服务检索，适合中大型多服务团队 |
| **大仓 + 模块化单体** | 统一大仓收口全栈源码、契约与测试 | 逻辑模块化、运行单一无状态进程多副本 | 交付极简、跨领域强一致事务零`RPC`开销且单工作区上下文完整，高度契合`2B`企业级控制面平台 |

回到本平台的业务控制面工程设计：**我们在代码维护层面没有采用按端或按服务拆分独立单仓的模式，在运行架构层面也没有采用微服务模式，而是选择了“统一大仓（`Monorepo`） + 模块化单体（`Modular Monolith`）”的组合方案**。这一选型与训推一体平台控制面的业务形态及`AI`时代的研发协同方式高度契合：

1. **运行架构选择模块化单体，核心源于`2B`平台业务形态**：训推一体平台控制面本质上是一套面向企业内部算法研究员、平台管理员与业务研发人员的**典型`2B`管控平台与控制台系统**，与面向千万级公众的高并发`2C`互联网业务存在显著差异：
   - **并发与扩缩容画像平稳**：控制面自身的并发`QPS`远低于高并发`2C`业务，数据处理配方托管、资产版本登记、训练提单、配额治理与成本核算等业务域之间，并不存在某一子域需要独立弹性扩容数十倍的极端倾斜；
   - **跨领域强一致事务密集**：平台围绕物料与算力高频发生跨领域联动，一次常规的“核验团队队列状态 → 锁定不可变模型制品版本 → 下发分布式作业并记录审计流水”会同时触及多个业务域。在模块化单体下，进程内显式接口调用配合本地数据库`ACID`事务即可简洁闭环；若为`2B`控制面强行拆分为独立微服务，反而会将其演变为跨服务的`RPC`调用链、分布式事务补偿难题以及沉重的多服务运维与链路排障负担；
   - **企业内网与私有化交付极简**：控制面支持将前端静态产物内嵌至统一无状态二进制`platform-server`中以多副本交付，显著降低企业私有化部署、版本升级回滚与日常运维的心智门槛。
2. **代码维护选择统一大仓，核心源于跨端契约一致与`AI Agent`全链路自闭环**：即便控制面后端采用模块化单体，一套完整平台仍涵盖架构规范、需求规格、`OpenAPI`契约、前端[`React`](https://react.dev/)控制台、后端`Go`服务、命令行`platform-cli`、`Agent Skill`、本地[`kind`](https://kind.sigs.k8s.io/)仿真环境与[`Playwright`](https://playwright.dev/)端到端测试套件。若按传统习惯拆分为前端单仓、后端单仓、`CLI`单仓与测试单仓，契约变更与跨仓联调依然繁琐；尤其在使用`Claude Code`、`Codex`、`Cursor`或`Antigravity`等`AI Coding Agent`推进迭代时，多仓拆分会直接割裂智能体的单一工作区全局上下文，使其无法完整感知契约变更对上下游的影响，自动化测试与联调被迫退回人工跨仓拼凑。收口于统一大仓后，研发人员与智能体便可在单一仓库内端到端完成跨端设计与自动化验收。

:::note 架构选型边界：并非否定微服务在AI时代的价值
控制面选用“大仓 + 模块化单体”，**并非否定微服务在`AI`时代的价值**。面对高并发`2C`业务、多团队自治、异构技术栈或差异化弹性扩缩场景（包括本平台下层推理引擎、`AI`网关等数据面组件），微服务依然不可替代，且同样可按协作边界选用大仓或独立单仓维护。架构与代码组织没有银弹，关键在于匹配业务形态；凭借清晰的模块接口契约，未来若某子域需独立扩展亦可平滑拆分。
:::

落地到工程目录结构上，控制面大仓将规范规格、统一前端控制台、基于[`GoFrame v2`](https://github.com/gogf/gf)构建的模块化单体后端宿主、命令行客户端以及本地`kind` + [`Volcano`](https://github.com/volcano-sh/volcano)仿真验证套件收口于同一仓库，前端呈现为一套统一的动态菜单控制台，后端各领域模块则通过显式`Go Interface`契约解耦：

```text
ai-platform-monorepo/
├── .agents/
│   ├── rules/                    # 全局架构红线、API 契约、前后端与测试门禁规范
│   └── skills/                   # 面向 AI Agent 的可复用研发、仿真验收与平台运维技能包
├── AGENTS.md                     # AI Agent 唯一事实入口与全局协作规范
├── openspec/                     # 需求提案、技术架构设计、增量规格与变更追踪
├── apps/
│   ├── frontend/                 # 统一 React 19 控制台前端（按角色权限与模块开关动态装配导航路由）
│   └── backend/                  # Go 1.24+ / GoFrame v2 模块化控制面宿主与 CLI
│       ├── cmd/
│       │   ├── platform-server/  # 统一控制面服务端入口（支持内嵌前端静态产物编译为单一二进制交付）
│       │   └── platform-cli/     # 面向研发人员与外部 AI Agent 的一等公民命令行客户端
│       ├── api/                  # 按领域拆分的强类型 HTTP/OpenAPI 请求与响应 DTO 契约
│       └── internal/
│           ├── dao/              # GoFrame CLI 自动生成的强类型 DAO（配套 model/do 与 model/entity）
│           └── service/          # 按平台职责边界高内聚划分的领域模块与公共底座（含 locker / election / cron / kube）
├── hack/
│   ├── deploy/
│   │   └── kind/                 # 本地 kind + Volcano 模拟多池 GPU 集群一键拉起脚本
│   └── tests/                    # 单元集成测试与 Playwright 端到端场景回放套件
└── Makefile                      # 统一契约生成、静态依赖边界检查、单测、E2E 验证与构建入口
```

在这一“大仓 + 模块化单体”工程范式下，研发人员与`AI Agent`可在同一代码库内读取`openspec/`规格定义、更新`api/`契约生成代码骨架、同步完成`apps/backend`领域逻辑与`apps/frontend`页面开发，并直接执行`make kind.up && make test.unit && make test.e2e`在真实`Kubernetes + Volcano`仿真环境中闭环验证，打通**“设计 → 契约 → 研发 → 验证 → 部署”全链路工程自闭环**。

### 各核心子平台职责定位与边界划分

在统一门户与`CLI`入口之下，大仓控制面严格遵循**“物理管控归基础设施底座、静态数字制品归`AI`资产平台、质量裁决归独立评测平台、成本与效能归`FinOps`中枢”**的正交分层原则，将全栈能力划分为**两大横向治理与运营中枢、五大核心业务子平台以及底层公共支撑底座**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 540, "nodeSpacing": 18, "rankSpacing": 50, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph L1 ["<span style='white-space:nowrap'><b>① 横向中枢 A · 统一接入与多租配额治理层</b></span>"]
        direction LR
        Entry["<b>多端统一交互入口</b><br/>收敛 Web 门户、CLI / Agent Skill 与机器 Webhook 请求接入"]
        IAM["<b>多租组织、权限与配额治理域 (iam / team / queue / audit)</b><br/>企业身份映射、分层角色守卫、工作空间配额同步与全链路操作审计"]
        Entry --> IAM
    end

    subgraph L2 ["<span style='white-space:nowrap'><b>② 核心业务与横向运营层 · 生产消费子平台与 FinOps 大脑</b></span>"]
        direction LR
        DataP["<b>AI 数据处理平台 (dataops)</b><br/>原始与回流语料提纯加工<br/>向资产平台注册就绪数据集"]
        TrainP["<b>开发与训练平台 (devbox/training/pipeline)</b><br/>无卡工作台与训练流水线编排<br/>委托评测平台核验产出权重"]
        EvalP["<b>模型评测与安全平台 (eval)</b><br/>独立基准评测、安全红队、防注水盲测<br/>与 Goodput 压测上线硬门禁"]
        InferP["<b>推理与 AI 网关平台 (inference/aigateway)</b><br/>无状态/PD 弹性推理服务编排<br/>与南北向流式推理流量治理"]
        FinOpsP["<b>横向中枢 B · 智算 FinOps 平台 (finops)</b><br/>汇聚硬件 TCO、卡时、存储与 Token<br/>执行成本分账与低效算力治理"]
        DataP ~~~ TrainP ~~~ EvalP ~~~ InferP ~~~ FinOpsP
    end

    subgraph L3 ["<span style='white-space:nowrap'><b>③ 静态物料交换中枢与底层算力连接底座层</b></span>"]
        direction LR
        AssetP["<b>统一 AI 资产管理平台 (asset / registry)</b><br/>数据、模型、镜像与模板四大数字制品不可变血缘托管及训推双轨存储编排"]
        InfraP["<b>智算底座纳管与资源池平台 (cmdb / cluster / node / kube)</b><br/>五级硬件 CMDB 与拓扑对账、多集群双通道连接、节点三池切卡/RMA 管控与瘦身 Informer"]
        AssetP ~~~ InfraP
    end

    subgraph L4 ["<span style='white-space:nowrap'><b>④ 底层公共技术支撑底座层</b></span>"]
        direction LR
        DBBase["<b>事务与轻量选主底座</b><br/>ACID 账本持久化、Outbox 投递与租约选主"]
        KubeBase["<b>云原生编排防腐底座</b><br/>Server-Side Apply 调谐与防抖状态汇聚"]
        ObsBase["<b>可观测遥测查询底座</b><br/>跨集群硬件、训练与推理遥测统一检索"]
        DBBase ~~~ KubeBase ~~~ ObsBase
    end

    L1 ==>|"<span style='white-space:nowrap'>注入认证身份、租户空间上下文、配额水位与最小权限守卫</span>"| L2
    L2 ==>|"<span style='white-space:nowrap'>经显式 Service 接口契约交换不可变数字资产、校验集群画像与下发负载</span>"| L3
    L3 ==>|"<span style='white-space:nowrap'>统一依托底层事务租约、K8s 声明式调谐与可观测底座交互外部设施</span>"| L4

    classDef c1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c4 fill:#FFFFFF,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef c5 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;

    class Entry,IAM c1;
    class DataP,TrainP,EvalP,InferP c2;
    class FinOpsP c5;
    class AssetP,InfraP c3;
    class DBBase,KubeBase,ObsBase c4;

    style L1 fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style L2 fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
    style L3 fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style L4 fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.5px,color:#334155;
```

为了保证控制面软件架构的纯洁性与模块化演进秩序，各核心子平台在顶层代码层面严格只对自身领域的职责与上下游契约边界负责：

| 子平台/业务域 | 大仓代码模块边界 | 核心职责定位与上下游契约边界 |
| :---: | :--- | :--- |
| **多租权限与配额治理中枢** | `iam`、`team`、`queue`、`audit` | 横向治理中枢：对接企业目录完成统一认证与非`root`数字身份映射，收敛多租组织分层`RBAC`角色边界，并保障控制面配额账本与底层`Volcano`队列的双向强一致同步 |
| **智算底座纳管与资源池平台** | `cmdb`、`cluster`、`node`、`kube` | 底层`IaaS`管控面：维护五级物理硬件资产台账（`CMDB`）与叶脊拓扑自动对账，通过双通道解耦纳管跨机房异构集群，编排节点烤机准入、三池切卡规格切换、`RMA`返修状态机与瘦身`Informer`状态同步底座，并向`FinOps`输出在役硬件折旧单价事实源 |
| **`AI`数据处理平台** | `dataops` | 核心业务①：接入原始多模态文档与线上脱敏回流样本，调度通用`CPU`池与潮汐`GPU`池完成可复现的数据清洗去重、合成蒸馏与`PII`脱敏，仅向统一资产平台交付不可变就绪语料快照 |
| **统一`AI`资产管理平台** | `asset`、`registry` | 核心业务②：全链路静态数字制品（就绪数据集、模型权重、容器镜像、训练/评测模板）统一交换中枢，负责三层`CAS`不可变血缘、`Safetensors`安全扫描、训推双轨存储编排与引用感知`GC`；**严禁混入物理硬件台账**，并向`FinOps`上报租户存储容量占用 |
| **开发与分布式训练平台** | `devbox`、`training`、`template`、`pipeline` | 核心业务③：供给与整机训练池隔离的云端开发工作台，统一承接`5D`拓扑预检、分布式预训练/后训练与自动化流水线编排；从资产平台挂载物料并将候选权重委托独立评测平台执行准入核验 |
| **模型评测与安全准入平台** | `eval` | 核心业务④：独立充当客观“质量裁判与上线硬门禁”（杜绝训练侧运动员兼裁判），统筹能力基准评测、安全红队对抗、防注水私域黄金盲测与推理服务`Goodput`拐点压测，回写准入结论驱动资产平台晋升`Released` |
| **推理服务与`AI`网关平台** | `inference`、`aigateway` | 核心业务⑤：仅消费已晋升`Released`的不可变模型与镜像，编排纯无状态单机/`PD`分离推理与弹性伸缩；通过流式`AI`网关收口鉴权、两阶段`Token`计费、前缀/语义路由，并将线上脱敏`Badcase`回流数据与评测平台 |
| **智算`FinOps`成本运营平台** | `finops` | 横向运营大脑：只读汇聚底层硬件折旧电费与云账单、调度层多池卡时、资产平台冷热存储占用（`TB-月`）及网关`Token`流水（自身非物理硬件台账事实源），完成精细分账、低效治理与单百万`Token`真实成本穿透归因 |

## 控制面模块解耦与多副本高可用设计

![控制面防退化四大守则与轻量租约高可用架构：展示单向分层depguard守卫、按需启停Noop降级、有界装配防N+1查询与MySQL轻量租约选主四项守则，以及多副本Leader与Standby选主拓扑、GoFrame ORM加gcron三层解耦底座、master_only与all_node任务分治及defer LIFO优雅退位机制](https://johng.cn/assets/images/image-1-0196c4d0a5027984dfbc38c19fd3bf59.webp)

采用大仓与模块化单体设计绝不等于允许各业务代码随意互相穿透调用。为防止模块化单体随团队扩张与需求演进退化为难以维护的“意大利面条式巨石代码”，同时确保无状态控制面在多副本部署下实现零外部协调组件依赖的高可用运行，工程实现须严守以下四项核心设计守则。

### 防退化四大模块化工程守则

1. **单向分层依赖与显式接口契约**：跨模块协作必须遵循自顶向下的有向无环图（`DAG`），在服务初始化阶段通过构造函数显式注入目标模块公开的`Service`接口，且入参与返回值必须使用`api/`或领域契约包定义的纯值对象（`DTO`），**严禁跨模块直接导入对方的私有`dao`包、数据库表`entity`结构体或内部内存缓存**（可通过`golangci-lint`的`depguard`规则在`CI`门禁强制拦截违规包引用）。
2. **模块按需启停与前后端优雅降级**：平台支持通过启动配置按需启用或关闭可选子平台模块（例如早期纯离线研发环境可暂不启用`inference`与`finops`模块）。当某可选模块关闭时，前端根据`/api/v1/system/capabilities`能力清单自动隐藏关联导航菜单与跨模块入口；后端通过空对象模式（`Noop Service`）优雅返回空集合，绝不报错阻塞主流程，亦不破坏既有数据库表结构与历史数据。
3. **有界数据装配与杜绝`N+1`放大查询**：任务列表、资源池水位大盘等高频读取接口将查询复杂度设为硬性契约——跨模块补充关联名称或状态时，必须走批量主键聚合查询（`BatchGetByIDs`）、进程内裁剪版`Informer O(1)`哈希索引或本地定时刷新的只读内存快照，严禁在`for`循环内逐行跨模块查库或穿透请求远端`APIServer`。
4. **数据库轻量租约选主与后台任务主从分治**：控制面服务端（`platform-server`）保持纯无状态水平扩展，无需额外引入`ZooKeeper`或独立`etcd`选主依赖，直接复用平台既有的关系型账本库`MySQL`实现秒级故障切换的轻量租约锁，并将进程内后台周期协程严格划分为两类执行域：
   - **`master_only`（全局唯一主副本执行）**：承载具有外部写副作用或游标推进语义的后台任务，包括`Outbox`事务发件箱异步投递、跨集群工作负载状态差值落库、闲置开发机自动休眠回收以及按`5`分钟时间桶推进的成本计量任务，从根源消除多副本并发写竞态；
   - **`all_node`（所有副本本地独立执行）**：各副本独立维护只读`Informer`监听缓存、每`30`秒刷新本进程内存中的全局资源概览聚合快照以支撑毫秒级读并发，并将高频请求期的会话活跃时间先在本地内存合并后再低频批量刷库，彻底消除热点行锁争抢。

### 数据库轻量租约选主与任务分治参考实现

在生产工程中，若把裸`database/sql`拼接`SQL`、租约续期循环与定时协程全塞进同一个结构体，代码不仅晦涩冗长，也难以被告警去重、日统计防重入等其他分布式互斥场景复用。更优雅的做法是依托`GoFrame`框架内建的数据库`ORM`（`dao / do / entity`）与定时调度组件（`gcron`），将这套高可用底座拆分为三个职责正交的轻量模块：

1. **`service/locker`（通用分布式租约锁）**：所有互斥场景共用同一张锁表`sys_locker`（通过`name`唯一索引区分），选主只占用其中名为`leader`的一条记录，不各自建表；数据库读写全部采用强类型`dao.Locker`与`do.Locker`，零手写裸`SQL`；
2. **`service/election`（轻量租约选主）**：只依赖`locker.Service`接口，维护默认`30s`租约与`10s`续约循环，对外仅暴露原子态`IsLeader()`，并在进程退出时主动让渡租约；
3. **`service/cron`（主从分治调度器）**：封装独立的`gcron.New()`实例，通过`AddSingleton`防慢任务跨周期重叠，仅面向最小接口`Leader`按`master_only / all_node`分治执行回调。

#### 通用租约锁表与`ORM`分布式锁底座

先建立一张共用的分布式租约锁表（执行`make dao`后由`GoFrame CLI`自动生成强类型`dao.Locker`、`do.Locker`与`entity.Locker`，框架会自动维护`created_at / updated_at`）：

```sql
-- 通用分布式租约锁表：选主（name = 'leader'）与其他互斥场景共用同一张表，无需各自建表
CREATE TABLE IF NOT EXISTS sys_locker (
    id          BIGINT       NOT NULL AUTO_INCREMENT COMMENT '锁 ID',
    name        VARCHAR(128) NOT NULL COMMENT '锁名称，全表唯一',
    reason      VARCHAR(255) NOT NULL DEFAULT '' COMMENT '获取原因',
    holder      VARCHAR(128) NOT NULL DEFAULT '' COMMENT '持有者实例标识',
    expire_time DATETIME     NOT NULL COMMENT '过期时间，过期后其他持有者可接任',
    created_at  DATETIME     NULL COMMENT '创建时间（ORM 自动维护）',
    updated_at  DATETIME     NULL COMMENT '更新时间（ORM 自动维护）',
    PRIMARY KEY (id),
    UNIQUE KEY uk_locker_name (name),
    KEY idx_locker_expire_time (expire_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='通用分布式租约锁';
```

基于`dao.Locker`与`do.Locker`实现的通用锁服务非常精炼（省略常规入参校验）：首次抢占依靠唯一索引`uk_locker_name`（捕获`MySQL 1062`冲突）防并发首插；过期接管依靠单条带`expire_time < now`条件的`UPDATE`，由`InnoDB`行锁保证全局仅一个副本胜出：

```go
// internal/service/locker/locker.go —— 基于 GoFrame ORM 的通用分布式租约锁
package locker

import (
	"context"
	"errors"
	"time"

	mysqldriver "github.com/go-sql-driver/mysql"
	"github.com/gogf/gf/v2/errors/gerror"
	"github.com/gogf/gf/v2/os/gtime"

	"platform/internal/dao"
	"platform/internal/model/do"
	"platform/internal/model/entity"
)

// Hold 是一次成功取得的锁凭证，续约与释放均需携带以防误改其他副本持有的锁。
type Hold struct {
	ID     int64  // 锁记录 ID
	Name   string // 锁名称
	Holder string // 持有者实例标识
}

type Service interface {
	Lock(ctx context.Context, name, holder, reason string, lease time.Duration) (*Hold, bool, error)
	Renew(ctx context.Context, hold *Hold, lease time.Duration) error
	Unlock(ctx context.Context, hold *Hold) error
	DeleteExpired(ctx context.Context) (int64, error)
}

var (
	_              Service = (*serviceImpl)(nil)
	errLockNotHeld         = gerror.New("lock not held")
)

type serviceImpl struct{}

func New() Service { return &serviceImpl{} }

// Lock 在锁不存在、仍归本实例持有或已过期时取得租约；未抢到返回 (nil, false, nil)。
func (s *serviceImpl) Lock(ctx context.Context, name, holder, reason string, lease time.Duration) (*Hold, bool, error) {
	var row *entity.Locker
	if err := dao.Locker.Ctx(ctx).Where(do.Locker{Name: name}).Scan(&row); err != nil {
		return nil, false, gerror.Wrap(err, "read lock")
	}

	now := gtime.Now()
	expire := now.Add(lease)

	// 1. 首次创建：依托唯一索引 uk_locker_name（MySQL 1062）防并发首插冲突
	if row == nil {
		id, err := dao.Locker.Ctx(ctx).Data(do.Locker{
			Name: name, Reason: reason, Holder: holder, ExpireTime: expire,
		}).InsertAndGetId()
		if err != nil {
			if isDuplicateKey(err) {
				return nil, false, nil
			}
			return nil, false, gerror.Wrap(err, "insert lock")
		}
		return &Hold{ID: id, Name: name, Holder: holder}, true, nil
	}

	// 2. 同持有者重入：复用带 Holder 约束的续约逻辑，防止过期瞬间误覆写新主
	if row.Holder == holder {
		hold := &Hold{ID: row.Id, Name: name, Holder: holder}
		if err := s.Renew(ctx, hold, lease); err != nil {
			if errors.Is(err, errLockNotHeld) {
				return nil, false, nil
			}
			return nil, false, err
		}
		return hold, true, nil
	}

	// 3. 过期抢占：单条带过期条件的 UPDATE 由 InnoDB 行锁保证全局仅一个副本接任
	affected, err := dao.Locker.Ctx(ctx).
		Where(do.Locker{Id: row.Id}).
		WhereLT(dao.Locker.Columns().ExpireTime, now).
		Data(do.Locker{Reason: reason, Holder: holder, ExpireTime: expire}).
		UpdateAndGetAffected()
	if err != nil {
		return nil, false, gerror.Wrap(err, "take over lock")
	}
	if affected <= 0 {
		return nil, false, nil
	}
	return &Hold{ID: row.Id, Name: name, Holder: holder}, true, nil
}

// Renew 延长当前持有者的锁租约；新过期时间仍在同一秒时通过 Count 二次确认归属。
func (s *serviceImpl) Renew(ctx context.Context, hold *Hold, lease time.Duration) error {
	affected, err := dao.Locker.Ctx(ctx).
		Where(do.Locker{Id: hold.ID, Holder: hold.Holder}).
		Data(do.Locker{ExpireTime: gtime.Now().Add(lease)}).
		UpdateAndGetAffected()
	if err != nil {
		return gerror.Wrap(err, "renew lock")
	}
	if affected > 0 {
		return nil
	}
	// MySQL DATETIME 精度为秒：同一秒内重复续期时受影响行数为 0，需二次确认是否仍归本实例持有
	count, err := dao.Locker.Ctx(ctx).Where(do.Locker{Id: hold.ID, Holder: hold.Holder}).Count()
	if err != nil {
		return gerror.Wrap(err, "verify lock")
	}
	if count == 0 {
		return errLockNotHeld
	}
	return nil
}

// Unlock 将本持有者的锁改成立即过期，使备副本可快速接任而无需等待 TTL 超时。
func (s *serviceImpl) Unlock(ctx context.Context, hold *Hold) error {
	_, err := dao.Locker.Ctx(ctx).
		Where(do.Locker{Id: hold.ID, Holder: hold.Holder}).
		Data(do.Locker{ExpireTime: gtime.Now().Add(-time.Second)}).
		Update()
	return gerror.Wrap(err, "unlock")
}

// DeleteExpired 清理已过期锁记录（注册为 master_only 周期任务）。
func (s *serviceImpl) DeleteExpired(ctx context.Context) (int64, error) {
	res, err := dao.Locker.Ctx(ctx).WhereLT(dao.Locker.Columns().ExpireTime, gtime.Now()).Delete()
	if err != nil {
		return 0, gerror.Wrap(err, "delete expired locks")
	}
	return res.RowsAffected()
}

func isDuplicateKey(err error) bool {
	var myErr *mysqldriver.MySQLError
	return errors.As(err, &myErr) && myErr.Number == 1062
}
```

#### 轻量租约选主与主从分治调度

选主服务`service/election`直接复用`locker.Service`中名为`leader`的锁，完全不触碰底层数据库：启动后立即尝试抢锁，每`10s`续约`30s`租约，续约失败立即降级并重抢；进程退出时调用`Unlock`将租约置为过去时刻，消除`30s`切换空窗：

```go
// internal/service/election/election.go —— 基于通用租约锁的多副本轻量选主服务
package election

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gogf/gf/v2/frame/g"

	"platform/internal/service/locker"
)

const (
	leaderLockName = "leader"
	defaultLease   = 30 * time.Second // 主节点失联后，备副本接任的最长等待时间
	defaultRenew   = 10 * time.Second // 续约周期（须明显短于租约，预留 3x 容错余量）
)

type Service struct {
	locks    locker.Service
	holder   string // 实例唯一标识（优先取 Pod Name，本地回退 Hostname-PID）
	hold     *locker.Hold
	isLeader atomic.Bool
	stop     chan struct{}
	stopped  chan struct{}
	stopOnce sync.Once
}

func New(locks locker.Service, holder string) *Service {
	return &Service{locks: locks, holder: holder, stop: make(chan struct{}), stopped: make(chan struct{})}
}

func (s *Service) IsLeader() bool            { return s.isLeader.Load() }
func (s *Service) Start(ctx context.Context) { go s.run(ctx) }

// Close 通知后台协程退出并等待其主动让渡主锁。
func (s *Service) Close(ctx context.Context) error {
	s.stopOnce.Do(func() { close(s.stop) })
	select {
	case <-s.stopped:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Service) run(ctx context.Context) {
	defer close(s.stopped)
	s.tryAcquire(ctx)

	ticker := time.NewTicker(defaultRenew)
	defer ticker.Stop()
	for {
		select {
		case <-s.stop:
			s.stepDown(ctx)
			return
		case <-ctx.Done():
			s.stepDown(context.WithoutCancel(ctx))
			return
		case <-ticker.C:
			if s.isLeader.Load() {
				if err := s.locks.Renew(ctx, s.hold, defaultLease); err == nil {
					continue
				}
				s.isLeader.Store(false)
				s.hold = nil
			}
			s.tryAcquire(ctx)
		}
	}
}

func (s *Service) tryAcquire(ctx context.Context) {
	hold, ok, err := s.locks.Lock(ctx, leaderLockName, s.holder, "leader-election", defaultLease)
	if err != nil {
		g.Log().Warningf(ctx, "acquire leader lock failed: %v", err)
	}
	if err != nil || !ok {
		s.isLeader.Store(false)
		s.hold = nil
		return
	}
	s.hold = hold
	s.isLeader.Store(true)
}

// stepDown 在滚动升级或退出时主动让渡租约，消除 30s 切换空窗。
func (s *Service) stepDown(ctx context.Context) {
	if s.isLeader.Load() && s.hold != nil {
		releaseCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if err := s.locks.Unlock(releaseCtx, s.hold); err != nil {
			g.Log().Warningf(ctx, "release leader lock failed: %v", err)
		}
	}
	s.hold = nil
	s.isLeader.Store(false)
}
```

定时调度器`service/cron`只依赖最小接口`Leader`（`IsLeader() bool`），借助`GoFrame`的`gcron.AddSingleton`统一调度所有业务模块的周期任务，告别散落各处的手工`time.NewTicker`协程：

```go
// internal/service/cron/cron.go —— 基于 GoFrame gcron 的主从分治定时调度器
package cron

import (
	"context"
	"fmt"
	"time"

	"github.com/gogf/gf/v2/frame/g"
	"github.com/gogf/gf/v2/os/gcron"
)

type Scope string

const (
	ScopeAllNode    Scope = "all_node"    // 全副本独立执行（只读快照预热、本地会话活跃缓冲刷盘）
	ScopeMasterOnly Scope = "master_only" // 仅主副本执行（过期锁清理、状态对账、闲置回收、卡时计量）
)

// Leader 抽象最小选主读取契约，解耦调度器与具体选主实现。
type Leader interface{ IsLeader() bool }

type Scheduler struct {
	leader Leader
	cron   *gcron.Cron // 独立调度器实例，避免污染进程全局默认实例
}

func New(leader Leader) *Scheduler {
	return &Scheduler{leader: leader, cron: gcron.New()}
}

// Add 使用 gcron.AddSingleton 注册周期任务，防止慢任务跨周期重叠，并按 Scope 分治执行。
func (s *Scheduler) Add(ctx context.Context, name string, every time.Duration, scope Scope, run func(context.Context) error) error {
	_, err := s.cron.AddSingleton(ctx, fmt.Sprintf("@every %s", every), func(ctx context.Context) {
		if scope == ScopeMasterOnly && (s.leader == nil || !s.leader.IsLeader()) {
			return
		}
		if err := run(ctx); err != nil {
			g.Log().Errorf(ctx, "cron job %s failed: %v", name, err)
		}
	}, name)
	return err
}

func (s *Scheduler) Close() { s.cron.Close() }
```

#### 宿主装配与优雅退位时序

在控制面宿主入口`internal/cmd/cmd_http.go`中，三个底座按依赖顺序自底向上装配，并利用`Go`的`defer`后进先出（`LIFO`）特性严格控制退出顺序——收到`SIGTERM`后**先停`cronSvc`终止任务派发，再调用`electionSvc.Close`主动让渡主锁**，杜绝滚动发版瞬间新旧主副本重叠执行写任务：

```go
// internal/cmd/cmd_http.go —— 宿主装配与优雅退出顺序（defer LIFO：先停调度器，再让渡主锁）
lockSvc := locker.New()

electionSvc := election.New(lockSvc, nodeHolder())
electionSvc.Start(ctx)
defer func() {
	closeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := electionSvc.Close(closeCtx); err != nil {
		g.Log().Warningf(ctx, "stop leader election: %v", err)
	}
}()

cronSvc := cron.New(electionSvc)
defer cronSvc.Close()

// 各业务模块按 Scope 注册任务，无需感知选主实现细节
if err := cronSvc.Add(ctx, "locker.expire", time.Minute, cron.ScopeMasterOnly, func(ctx context.Context) error {
	_, err := lockSvc.DeleteExpired(ctx)
	return err
}); err != nil {
	return err
}
if err := cronSvc.Add(ctx, "overview.snapshot", 30*time.Second, cron.ScopeAllNode, overviewSvc.Refresh); err != nil {
	return err
}
```

:::tip 工程细节与时钟一致性权衡
上述实现通过`GoFrame ORM`（`do.Locker`）与`gtime.Now()`保持了数据库方言无关的极简可读性，生产集群在启用宿主机`NTP / Chrony`时钟同步的前提下，配合`30s`租约与`10s`续约（`3`倍安全余量）即可稳健覆盖绝大多数故障切换场景。若控制面部署在跨机房弱时钟同步环境，或需针对极端长`GC`停顿防住过期主副本的延迟写穿透，可在`sys_locker`表中增设单调递增纪元号（`fencing_token`）供下游写操作做版本护栏，并将过期比对切换至数据库服务端统一时间（如`UTC_TIMESTAMP(3)`）。
:::

凭借这套三层解耦底座，`platform-server`平时以`3`副本无状态`Deployment`对外均摊`HTTP / CLI`请求流量并由`all_node`本地内存快照承接高频读取；滚动升级时，`defer`逆序先停调度器、再由`stepDown`将租约置为过去时刻，备副本在下一个续期周期即平滑接管`master_only`写任务，既保持了代码精简优雅，又守住了控制面的高可用与数据一致性底线。

## 总结

设计企业级训推一体平台的业务控制面软件底座，核心在于兼顾研发期`AI Agent`全链路自闭环效率与生产期多模块高内聚、多副本无冲突运行：

1. **按`2B`控制面业务形态选用“统一大仓 + 模块化单体”组合**：明确区分代码工程维护（大仓 vs 独立单仓/多仓）与系统运行架构（模块化单体 vs 微服务）两个正交维度——既不否定微服务以及大仓微服务在合适场景下的工程价值，又立足`2B`管控平台跨领域强一致事务密集、交付需简洁的业务特点，通过模块化单体避免非必要的分布式事务与多服务运维开销，同时借助统一大仓（`Monorepo`）将前端控制台、各领域后端模块、一等公民`platform-cli / Skill`、强类型`OpenAPI`契约与`kind`仿真验收收口于单一仓库，赋能`AI Agent`打通“规格设计 → 契约生成 → 代码实现 → 仿真验证”闭环。
2. **按单向分层契约划清七大核心业务域职责边界**：围绕多集群算力底座、多租权限配额、数据处理、统一资产、开发训练、分布式推理及`FinOps`成本运营划定正交代码边界，并通过显式`Service`接口注入、配置化`Noop`按需启停与批量/内存索引防`N+1`查询三大守则严防模块化单体耦合退化。
3. **落地零外部协调依赖的数据库轻量租约高可用控制面**：直接复用平台既有的关系型账本库`MySQL`，依托`GoFrame ORM`通用租约锁、轻量选主与`gcron`单例调度器三层解耦底座，优雅分治`master_only`写对账任务与`all_node`本地只读快照任务，配合`defer`逆序主动退位消除滚动发版空窗。

## 参考资料

- [单体仓库与多仓库都有哪些优势劣势，微服务选择哪种方案比较好？](https://johng.cn/management/monorepo-vs-multirepo)
- [Modular Monolith Architecture & Domain Boundaries (Martin Fowler Patterns)](https://martinfowler.com/bliki/MonolithFirst.html)
- [How to Do Distributed Locking & Fencing Tokens (Martin Kleppmann)](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)
- [GoFrame v2 Official Documentation: Database ORM & Cron Scheduler](https://goframe.org/)（[GitHub Repository](https://github.com/gogf/gf)）
- [Kubernetes Official Documentation](https://kubernetes.io/)
- [Volcano: Cloud Native Batch System](https://github.com/volcano-sh/volcano)
- [kind: Kubernetes IN Docker](https://kind.sigs.k8s.io/)
- [React Official Documentation](https://react.dev/)
- [Playwright End-to-End Testing](https://playwright.dev/)
