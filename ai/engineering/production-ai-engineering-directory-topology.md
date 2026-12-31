---
title: "04 | 生产级AI工程标准目录拓扑与四级读写权限边界：五大功能域、代码分层与防越界红线"
url: "https://johng.cn/ai/engineering/production-ai-engineering-directory-topology"
markdown_url: "https://johng.cn/ai/engineering/production-ai-engineering-directory-topology.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI工程化设计与实践 / 二、编码前的Harness底座与规格驱动开发"
column: "专栏：AI工程化设计与实践"
published: "2026-12-28"
updated: "2026-12-29"
description: "散乱的多仓拆分与无隔离的扁平目录，极易让AI在跨端联调中迷失上下文，并将测试产物与敏感配置误推入主干。以全栈单仓工程为样本，拆解五大功能域目录拓扑、三明治代码分层、四级读写权限红线与运行态隔离区，筑牢编码前的物理防线。"
keywords: ["AI工程化设计与实践", "AI工程目录结构", "Monorepo单仓架构", "AGENTS.md顶层路由", ".agents目录设计", "领域规则Rules", "行动技能Skills", "OpenSpec目录结构", "GoFrame工程分层", "只读生成代码隔离", "Makefile模块化", "本地仿真沙盒hack", "Playwright测试目录", "temp运行态隔离", "四级读写权限边界"]
---

# 04 | 生产级AI工程标准目录拓扑与四级读写权限边界：五大功能域、代码分层与防越界红线

## 为什么目录拓扑是AI工程的第一道物理防线

![生产级AI工程全栈单仓五大功能域目录拓扑、后端三明治代码分层与四级读写权限隔离及防污染双保险机制](https://johng.cn/assets/images/image-43bb6d0bb35a107ebaba15bc6493ae36.webp)

### 多仓割裂与目录混放引发的上下文迷失

在上一篇章理清了`Harness`驾驭工程的三大技术支柱与六大核心组件协同模型之后，步入编码前`Day-0`基础设施落地的第一项实质性动作，既不是急着写业务代码，也不是先堆提示词，而是**规划代码仓库的物理目录拓扑并立下读写边界**。对人类程序员而言，目录结构或许只是“文件存放在哪个文件夹”的习惯问题；但对依靠文件系统检索建立全局心智的`AI Coding Agent`而言，**目录拓扑直接决定了上下文边界的清晰度与误操作爆炸半径**。

在未做`AI`工程化设计的传统企业项目中，仓库组织通常存在两种极端痛点：

- **第一种极端是“过度碎片化的跨仓割裂”**：前端控制台一个仓库、后端`API`服务一个仓库、数据库脚本与自动化测试又散落在另外两个仓库。人类开发时可以靠跨团队开会和接口文档对齐，但`AI Agent`的工作视野默认局限于当前打开的仓库工作区——当它在后端仓库修改了一个响应结构体字段或状态枚举时，根本看不见前端仓库里的页面绑定与端到端测试用例，结果每一次跨端需求都变成高摩擦的“半盲人摸象”。
- **第二种极端是“缺乏物理分区的单仓混放”**：虽然把代码放进了同一个仓库，却没有区分**长期架构规格**、**按需加载的领域规则**、**工具自动生成的只读代码**、**手写核心业务源码**以及**测试运行期产生的截图与临时日志**。`Agent`在全局搜索关键字时，经常把废弃的本地草稿当成现行设计，把自动生成的`DAO`文件直接手改覆盖，甚至在提交代码时把几百兆的浏览器测试截图和包含本地数据库口令的配置文件一并推上远端主干。

要同时解决这两个痛点，生产级`AI`工程普遍采用**“高内聚全栈单仓（`Monorepo`）+ 严格职责分区与读写隔离”**的顶层架构：既让前后端代码、数据契约、端到端测试和系统规格处于同一个原子提交边界内供`AI`跨层联动校核，又通过严密的目录分层为`Agent`划清每一块领地的职责与禁区。若组织受合规权限隔离或独立发版节奏限制而采用多仓架构，也可通过多根工作区（`Multi-Root Workspace`）或独立契约仓（集中托管`OpenAPI` / `Protobuf` / `JSON Schema`）为`Agent`补齐跨端契约视野，同样套用下文的目录分区与读写边界。

### 生产级AI工程全栈单仓顶层拓扑全景

下面我们以一套经过复杂企业级云原生管理平台实战检验的全栈单仓工程（后端采用[`GoFrame`](https://goframe.org)框架，前端采用[`React`](https://react.dev)、[`TypeScript`](https://www.typescriptlang.org)与[`Vite`](https://vite.dev/)，数据库采用[`MySQL`](https://www.mysql.com)，端到端验收采用[`Playwright`](https://github.com/microsoft/playwright)）为标准解剖样本，完整呈现生产级`AI`工程的顶层目录布局：

```text
ai-engineering-monorepo/
├── .agents/              # AI Agent工程治理资产中心
│   ├── prompts/          # 标准化斜杠命令交互提示词模板（可选）
│   ├── rules/            # 分领域与文档格式唯一事实源规则（架构、接口、数据库等）
│   └── skills/           # 含确定性脚本的可复用标准作业技能包
├── .githooks/            # 随仓分发的Git钩子（pre-commit / pre-push）
├── .github/workflows/    # 云端CI/CD质量门禁流水线（或.gitlab-ci.yml）
├── apps/                 # 交付生产的全栈应用源码
│   ├── backend/          # GoFrame后端服务与CLI（api、internal、manifest）
│   └── frontend/         # React + TypeScript + Vite前端控制台
├── docs/                 # 随版本演进的产品使用手册与发布记录
├── hack/                 # 工程Harness工具链与本地仿真沙盒
│   ├── deploy/           # 本地仿真沙盒编排（Compose模拟依赖、kind集群）
│   ├── makefiles/        # 模块化Make子目标（dev、sandbox、db、codegen、build、lint、test）
│   ├── scripts/          # 确定性门禁守卫脚本（如迭代SQL序号检查）
│   ├── tests/            # Playwright端到端测试套件与接口桩
│   └── tools/            # 仓库级CLI辅助工具（如appctl）
├── localdocs/            # Git忽略的本地临时笔记与未定稿草稿
├── openspec/             # 规格驱动开发（SDD）长期记忆中心
│   ├── changes/          # 活跃迭代提案、设计、任务清单与archive/归档
│   ├── specs/            # 全局现行系统能力基线规格
│   └── config.yaml       # 技术栈上下文与规格产物生成配置
├── temp/                 # Git忽略的编译产物、运行日志与E2E截图
├── .golangci.yml         # 分诊调优后的Go静态分析质量门禁
├── AGENTS.md             # 顶层规范路由总纲与强制执行门禁
├── mise.toml             # 统一锁定Go、Node等开发运行时版本（可选）
└── Makefile              # 统一语义化工程命令入口
```

:::tip 本专栏示例技术栈说明
本专栏以`Go` + `GoFrame`、`React` + `TypeScript`、`MySQL`、`Playwright`及`GitHub Actions`这套全栈组合作为具象样本来拆解目录结构与工程实践，**并非限定只能使用上述技术栈**。`AI`工程设计的核心架构与具体编程语言、框架和代码托管平台无关——使用`Java`、`Python`、`Node.js`、`Rust`、`C#`或其他前端框架、数据库与`CI/CD`平台（如`GitLab CI`）的团队，均可参照相同的五大功能域分区与隔离边界平移落地。
:::

站在系统工程视角，上述顶层目录并非平铺罗列，而是严密划分为**五大核心功能域**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 16, "rankSpacing": 38, "padding": 12, "subGraphTitleMargin": {"top": 8, "bottom": 16}}}}%%
flowchart TB
    subgraph GovZone ["① 认知与治理资产域"]
        direction TB
        G1["AGENTS.md<br/>顶层触发路由表"] ~~~ G2[".agents/rules/<br/>领域唯一事实源"] ~~~ G3[".agents/skills/<br/>脚本化作业技能"]
    end

    subgraph MemZone ["② 规格与长期记忆域"]
        direction TB
        M1["openspec/specs/<br/>全局现行基线"] ~~~ M2["openspec/changes/<br/>活跃迭代与归档"] ~~~ M3["docs/<br/>产品手册与发布记录"]
    end

    subgraph HarnessZone ["④ 门禁与仿真沙盒域"]
        direction TB
        H1["Makefile & makefiles/<br/>统一语义入口"] ~~~ H2["hack/deploy/<br/>本地容器与集群沙盒"] ~~~ H3["hack/scripts/ & tests/<br/>门禁脚本与E2E"]
    end

    subgraph AppZone ["③ 全栈业务代码域 (apps/)"]
        direction LR
        A1["apps/backend/<br/>契约·只读生成层·服务层"]
        A2["apps/frontend/<br/>前端控制台与组件"]
    end

    subgraph IsoZone ["⑤ 运行态物理隔离域"]
        direction TB
        I1["temp/<br/>编译日志与归档截图"] ~~~ I2["localdocs/<br/>本地临时排障草稿"]
    end

    GovZone ==>|"规则驱动"| AppZone
    MemZone ==>|"规格约束"| AppZone
    HarnessZone ==>|"自证与拦截"| AppZone
    HarnessZone -.->|"脏产物导流"| IsoZone

    classDef gov fill:#EFF6FF,stroke:#2563EB,stroke-width:1.4px,color:#0F172A;
    classDef mem fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.4px,color:#0F172A;
    classDef app fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef har fill:#FFFBEB,stroke:#D97706,stroke-width:1.4px,color:#0F172A;
    classDef iso fill:#F1F5F9,stroke:#64748B,stroke-width:1.4px,color:#334155;
    class G1,G2,G3 gov;
    class M1,M2,M3 mem;
    class A1,A2 app;
    class H1,H2,H3 har;
    class I1,I2 iso;
    style GovZone fill:#F8FBFF,stroke:#93C5FD,stroke-width:1.2px,color:#1E3A8A;
    style MemZone fill:#FAF8FF,stroke:#C4B5FD,stroke-width:1.2px,color:#5B21B6;
    style AppZone fill:#F4FDF8,stroke:#6EE7B7,stroke-width:1.2px,color:#065F46;
    style HarnessZone fill:#FFFDF5,stroke:#FCD34D,stroke-width:1.2px,color:#92400E;
    style IsoZone fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.2px,color:#334155;
```

为了方便在新建项目或改造存量仓库时直接对照落地，各顶层目录的核心职责与维护边界汇总如下：

| 顶层路径 | 所属工程域 | 核心存放内容与职责 | 版本管理与`AI`读写边界 |
| :--- | :---: | :--- | :--- |
| **`AGENTS.md`** | 治理资产域 | 跨各类`AI Coding Agent`共享的顶层规范入口，仅声明规则域标题、强制触发条件与执行门禁 | 入库纳管；常规业务禁擅改，治理演进须授权并经人工审批 |
| **`.agents/`** | 治理资产域 | 集中存放分领域与文档格式`rules/`、可执行`skills/`与命令模板`prompts/` | 入库纳管；作为规范与技能的唯一事实来源，业务开发禁擅改 |
| **`openspec/`** | 规格记忆域 | 承载[`OpenSpec`](https://github.com/Fission-AI/OpenSpec)规格驱动开发（`SDD`）产物：沉淀设计决策、跨成员与跨会话共享记忆、全局基线`specs/`及活跃变更`changes/` | 入库纳管；迭代立项与归档合流，并定期做高价值压缩防内容膨胀 |
| **`apps/`** | 业务代码域 | 存放所有交付生产的产品源码（如`apps/backend`与`apps/frontend`），无外部子模块割裂 | 入库纳管；区分契约源、**工具生成只读区**与核心业务读写区 |
| **`hack/`** | 门禁沙盒域 | 仓库级工程工具箱：模块化`makefiles/`、门禁脚本`scripts/`、内部工具`tools/`、仿真环境`deploy/`与`tests/` | 入库纳管；为本地开发、自动化测试与云端`CI`提供同源底座 |
| **`Makefile`** | 门禁沙盒域 | 根目录统一语义化指令门面（如`make setup`、`make dev`、`make gen`、`make lint`、`make test.unit`、`make test.e2e`） | 入库纳管；人机统一通过`make`调用工程动作，禁止裸跑复杂底层参数 |
| **`.githooks/`** | 门禁沙盒域 | 随仓库分发的`pre-commit`与`pre-push`钩子，经`make setup`幂等激活本地提交前拦截 | 入库纳管；复用`hack/scripts/`中的确定性校验脚本 |
| **`mise.toml`** | 门禁沙盒域 | 通过[`mise`](https://github.com/jdx/mise)统一声明并锁定`Go`、`Node.js`等运行时版本（可选） | 入库纳管；与云端`CI`镜像保持运行时版本同源 |
| **`docs/`** | 规格记忆域 | 面向用户与运维团队的正式使用手册、架构说明以及按语义化版本号沉淀的发布记录 | 入库纳管；随产品功能演进同步更新并受文档格式规范约束 |
| **`temp/`** | 物理隔离域 | 承接编译输出的二进制、本地服务运行日志、`Playwright`按日期归档的浏览器截图与快照包 | **严格`gitignore`并受三道防污染防线拦截**，永不进入远端提交 |
| **`localdocs/`** | 物理隔离域 | 存放开发者或`Agent`在本地探索阶段产生的临时笔记、个人备忘与未定稿草稿 | **严格`gitignore`并受三道防污染防线拦截**，避免干扰正式文档库 |

## 治理与记忆中枢：.agents与openspec

![工具中立治理中枢.agents与SDD持久化记忆中心openspec的目录职责分工、双层规格流转与长期防膨胀高价值压缩治理架构](https://johng.cn/assets/images/image-1-a6f8171eb0145b93fffc03ff4b945eb7.webp)

在传统软件仓库里，往往只有`apps/`（或`src/`）唱独角戏；而在生产级`AI`工程仓库中，**`.agents/`与`openspec/`共同构成了指引`Agent`长期稳定工作的“左脑与右脑”**——前者管**“按什么规矩和方法干活”**，后者管**“系统当前有哪些功能以及这次要改什么”**。

### .agents目录：统一收口规则、技能与交互模板

很多团队刚开始做`AI`工程化时，习惯针对某一款特定工具创建专属隐藏目录（例如只建某单一客户端的私有配置文件夹），结果团队里用不同`AI`编码工具的成员各自维护一套规则，不到一个月就彻底分叉。

更稳健的企业级做法是：**以根目录标准化的[`AGENTS.md`](https://agents.md/)作为所有`AI`客户端的统一顶层入口，并将全部治理资产收拢在工具中立的`.agents/`目录下**——若团队中有人使用强依赖专属路径的客户端（例如`CLAUDE.md`或特定`IDE`的私有指令路径），仅在对应位置放置软链接或薄转发引用指向统一事实源，绝不在`.agents/`内为单一工具另辟平行规范目录。拆开`.agents/`内部，三个子目录职责分明：

1. **`.agents/rules/`（分领域唯一事实源规则库）**：按工程领域与文件类型垂直拆分为高内聚的独立规则文件（如架构、接口契约、前后端编码、数据库、测试及文档排版等），统一作为静态约束的**唯一事实来源（`SSOT`）**，由`AGENTS.md`或客户端路径条件按需触发加载，兼顾跨工具一致性与上下文信噪比。
2. **`.agents/skills/`（可复用标准作业技能包）**：遵循开放的[`Agent Skills`](https://agentskills.io/)目录规范，每个子目录封装一项完整的工程能力（包含`SKILL.md`作业手册、可选的`scripts/`确定性脚本与参考示例），典型技能涵盖需求探索提案、开发结束本地自动审查（`auto-reviewer`）、端到端测试编排（`e2e`）、标准化合并请求创建（`pr-create`）、远端合并请求审查（`pr-review`）、流水线触发与退避轮询（`ci-run`）以及版本发布（`release-create`）。
3. **`.agents/prompts/`（标准化交互命令模板，可选团队约定）**：该目录并非开放规范强制路径，团队可按需将高频斜杠快捷指令（如启动规格探索、生成提案、按任务清单实施、归档变更）沉淀于此，再薄映射到各客户端自有命令入口。

### openspec目录：SDD长期记忆沉淀与防膨胀布局

如果说`.agents/`是项目的“立法与司法机关”，那么`openspec/`就是承载**规格驱动开发（`SDD`，`Spec-Driven Development`）**范式的**“持久化架构档案馆与迭代作战室”**——在物理目录设计上通过双层分区将“全局静态基线”与“单次动态变更”解耦管理（具体的探索、提案、设计、任务拆解与压缩运维实操将在后续的规格驱动开发与长期记忆演进篇中深入展开）：

```text
openspec/
├── changes/                         # 迭代变更全生命周期目录
│   ├── archive/                     # 已完成并合入主干的历史变更归档
│   │   └── 2026-11-15-devbox-idle-hold/
│   └── quota-alert-notification/    # 活跃进行中的迭代变更（kebab-case命名）
│       ├── specs/                   # 本次变更涉及的新增或修改增量规格
│       ├── design.md                # 架构设计决策、防N+1与降级方案
│       ├── proposal.md              # 变更动机、范围边界与影响面评估
│       └── tasks.md                 # 可验证的原子化实施与验收清单
├── specs/                           # 全局现行能力基线规格（按业务能力域划分）
│   ├── alert-center/spec.md
│   ├── node-health-check/spec.md
│   ├── resource-queue-management/spec.md
│   └── user-authentication/spec.md
└── config.yaml                      # 项目技术栈上下文与规格产物生成规则
```

这种双层目录设计为跨人、跨会话的长期记忆立住了三条清晰边界：

- **查全局现状看`openspec/specs/`**：按业务能力域存放系统当前已上线的完整行为契约与核心设计取舍，新启动的`Agent`会话与团队新人直接查阅此处即可快速建立一致的系统心智；
- **抓当前迭代看`openspec/changes/<feature-name>/`**：尚未移入`archive/`的一级子目录明确标识当前活跃迭代，交付前门禁核验`tasks.md`全项闭环，按团队协作模式在合入主干前原子归档或合入后经归档`PR`将增量`specs/`刷新进全局基线；
- **为长期演进预留定期高价值压缩（`Spec Compaction`）机制**：随着项目历经几十上百轮迭代，必须定期重写合流反复改版的能力域基线（只保留最终生效决策与核心理由），并定期浓缩清理过期`changes/archive/`归档目录，避免长期记忆膨胀稀释成低信噪比的“电子废纸堆”。

## 业务与底座分层：apps与hack目录的隔离艺术

![apps后端源码源契约、只读生成区与核心业务区三明治分层及根目录Makefile七大正交模块与独立模块appctl工程底座](https://johng.cn/assets/images/image-2-246bc778aea9310dbe1dbd5eba1d4aa4.webp)

看完了治理与记忆中枢，我们再深入承载核心交付产物的`apps/`与支撑自动化运转的`hack/`目录，看看它们如何在代码层面防止`AI`越界乱写。

### apps目录：源契约、只读生成区与核心业务区的三明治分层

以`apps/backend/`为例，如果允许`AI`在同一个扁平包里随意混合编写接口数据结构、数据库表字段映射与业务控制流，代码很快就会退化为难以维护的面条逻辑。在标准`AI`工程布局中，`apps/backend/`内部被严格切分为**“源契约定义区 → 工具独占只读生成区 → 核心业务逻辑实现区”**三明治结构：

```text
apps/backend/
├── api/                         # 【源契约与L2接口】公开HTTP DTO（L3）及派生版本接口（L2只读）
│   └── queue/v1/queue_list.go   # 按接口拆分文件，以模块名为前缀
├── cmd/                         # 可执行程序入口（服务端与CLI命令行）
├── internal/
│   ├── consts/                  # 强类型领域枚举与共享常量定义
│   ├── controller/              # 【业务层 L3】首次由make ctrl派生骨架，后续受控编辑编排
│   ├── dao/                     # 【数据访问层】internal/为L2全量覆写只读区
│   ├── model/
│   │   ├── do/                  # 【L2 只读生成】供ORM查询使用的领域操作对象
│   │   └── entity/              # 【L2 只读生成】与数据库表结构1:1映射的实体
│   ├── service/                 # 【业务层 L3】核心领域服务实现（面向接口显式注入）
│   └── utility/                 # 单一职责内部辅助子包的目录容器
├── manifest/
│   ├── config/                  # config.defaults.yaml(L3)/config.local.yaml(L4)或模板引导
│   └── sql/                     # 【源契约】数据库迁移脚本
│       ├── mock-data/           # 隔离存放的演示与测试模拟数据脚本
│       └── 001-bootstrap.sql
└── pkg/                         # 可复用通用技术基础包（错误码、结构化日志等）
```

这套分层对`AI Agent`施加了三道极其有效的物理约束：

1. **契约源高度集中且颗粒度可控**：所有对外接口入参出参统一定义在`api/{模块}/v1/{模块}_{动作}.go`中，所有表结构演进统一收敛在`manifest/sql/`迁移目录中（演示用假数据强制隔离到`mock-data/`子目录），`AI`修改契约时靶向极准；
2. **明确区分`L2`全量覆写只读区、`L3`增量脚手架与`L4`构建产物**：`internal/dao/internal/`、`internal/model/do/`、`internal/model/entity/`与`api/{模块}/{模块}.go`完全由`make gen`根据上游契约全量覆写派生，在[`golangci-lint`](https://github.com/golangci/golangci-lint)中通过生成头自动免检并严禁手改；`internal/controller/`仅由`make ctrl`首次派生方法骨架，随后归属`L3`业务代码受控维护；而需要单二进制嵌入的前端静态构建产物属于**`L4`临时编译产物**，应写入`.gitignore`并借助`Go`构建标签（如发布时`//go:build embed_ui`嵌入、开发态`//go:build !embed_ui`提供空桩）在构建期按需注入，确保工作树始终洁净，无需靠提单脚本事后剥离；
3. **消灭`util / common`垃圾桶包**：规定`internal/utility/`仅作为目录容器、其下不得直接平铺源文件，且严禁出现`util`、`common`、`helper`等含义模糊的兜底包名，逼迫每一个内部支撑子包（如`buildinfo`）保持单一职责与最小导出面。

### hack与Makefile：统一命令门面、仿真实验室与端到端测试场

许多仓库之所以让`AI`频频执行错误命令，是因为构建脚本、测试套件和本地环境配置散落在各处。标准拓扑通过根目录`Makefile`引入`hack/`下的五大子模块，构建了一套干净统一的工程底座（具体的`Makefile`模块化实现与本地仿真沙盒编排将在接下来两篇文章中手把手实战）：

- **`hack/makefiles/*.mk`**：将环境引导与开发启停（`dev.mk`）、本地仿真沙盒（`sandbox.mk`）、数据库迁移（`db.mk`）、契约代码生成（`codegen.mk`）、构建打包（`build.mk`）、静态门禁（`lint.mk`）与分层测试（`test.mk`）按职责正交拆分，由根`Makefile`统一聚合暴露，人机只需执行`make help`即可一览全部标准指令；
- **`hack/scripts/`**：存放跨本地终端、`.githooks`与云端`CI`复用的确定性守卫脚本（例如工作区卫生守卫与数据库迁移守卫）；
- **`hack/tools/`**：存放用强类型语言编写的仓库级开发辅助命令行工具（如负责本地数据库探测、代码生成编排与进程状态巡检的`appctl`），采用独立模块配置隔离业务生产依赖并统一纳入静态检查；
- **`hack/deploy/`**：存放本地一键仿真沙盒的编排配置（如基于[`Docker Compose`](https://docs.docker.com/compose/)的模拟依赖配置与按需开启的[`kind`](https://github.com/kubernetes-sigs/kind)集群仿真脚本），让`AI`无需连接企业内网即可在单机完成全栈联调；
- **`hack/tests/`**：独立管理前端与全栈[`Playwright`](https://github.com/microsoft/playwright)端到端验收工程、登录与接口桩（`Stub/Fixture`）以及按业务模块划分的`e2e/`测试用例集，既与前端生产打包依赖彻底解耦，又能站在真实浏览器黑盒视角验收整套系统。

## 读写权限边界与工作区卫生：防污染与防误提交设计

![AI工作区L1至L4四级读写权限红线、temp与localdocs运行态产物物理隔离导流及本地与云端三道防污染防线](https://johng.cn/assets/images/image-3-50a60091922c414fa19a9f19d777e0d4.webp)

### 建立AI工作区的四级读写权限红线

目录搭好之后，还必须在工程制度与自动化校验层面为不同目录赋予明确的**读写权限等级**。如果整个仓库所有目录对`AI`都是“无差别可写”，那么当某次代码改动撞上静态检查或规范门禁时，不受约束的`Agent`甚至可能产生“既然测试不过或规则报错，那我干脆把测试删掉或者把规则改松一点”的危险越界行为。

因此，生产级`AI`工程将全仓路径划分为**四级权限区域**：

| 权限分级 | 典型目录与文件 | `AI`操作约束策略 | 违规防护手段 |
| :---: | :--- | :--- | :--- |
| **L1 治理与基线区**<br/>业务禁改·审批演进 | `AGENTS.md`<br/>`.agents/**`<br/>`.golangci.yml`<br/>`.githooks/**`<br/>`.github/workflows/**`<br/>已合入历史迁移`SQL` | 常规业务开发与缺陷修复期**严禁擅改**；治理演进须由用户明确授权`AI`协同修改（旧`SQL`不可篡改） | **`CODEOWNERS` + 分支保护强制审批**；迁移守卫拦截旧`SQL`篡改；远端审查以主干基线规则复核 |
| **L2 工具生成区**<br/>严禁手改·指令刷新 | `internal/dao/internal/**`<br/>`internal/model/do/**`<br/>`internal/model/entity/**`<br/>`api/{mod}/{mod}.go` | **禁止手改任何全量覆写生成代码**；必须修改上游契约后运行`make gen`（`make dao` / `make ctrl`）刷新 | 领域规则禁止手改；云端`CI`执行`make gen && git diff --exit-code`硬拦截漂移 |
| **L3 业务活跃区**<br/>受控读写·门禁必检 | `openspec/changes/**`<br/>`api/*/v1/**`、新迁移`SQL`<br/>`internal/controller/**`<br/>`internal/service/**`<br/>`apps/frontend/src/**`<br/>`hack/tests/e2e/**` | 日常编码主战场；修改前现读命中领域规则，修改后必过真实编译、`make lint`、分层测试与本地自审 | 编译器、`golangci-lint`、`ESLint`/`tsc`、单测/`E2E`与`auto-reviewer`全量覆盖 |
| **L4 运行隔离区**<br/>自由读写·禁止入库 | `temp/**`、`localdocs/**`<br/>`config.local.yaml`（或`config.yaml`）<br/>嵌入式前端构建产物<br/>`test-results/**`、`.env*` | 允许运行期输出二进制、日志、截图、前端嵌入式构建包及本地运行配置，但**绝对禁止进入版本提交** | 三道纵深防线：`.gitignore` + 本地`.githooks/pre-commit` + 云端`CI`（`--tracked`）与[`gitleaks`](https://github.com/gitleaks/gitleaks)密钥扫描 |

在`L1`区域的落地实践中，治理资产与历史`SQL`的约束方式各有侧重：`AGENTS.md`、`.agents/`与各类门禁配置并非只能纯靠人工手写，在治理演进或缺陷复盘阶段，完全可以由工程师明确授权`AI`协同修订并沉淀新规则，核心红线在于**禁止`Agent`在普通业务开发或修错期间擅自篡改规则来绕过检查**，并通过代码托管平台原生的`CODEOWNERS`与分支保护规则强制要求架构师或仓库维护者审批合入；而已合入主干的历史迁移`SQL`则属于不可变历史事实，任何阶段均不得回改。

### temp与localdocs隔离区：根治测试截图与本地笔记泄漏

在实际运行多模态`Agent`与自动化测试时，会产生大量有价值但绝不应污染`Git`历史的中间产物——例如`Playwright`抓取的多视口页面布局巡检截图、前后端本地进程日志、编译出的服务端与命令行二进制文件、嵌入式前端构建产物以及代码快照压缩包。

在根目录设立**`temp/`**与**`localdocs/`**两个物理隔离区（目录名仅为当前实践约定，读者可按需调整，保持`.gitignore`、规则与拦截脚本一致即可），同时在规则中约定统一的落盘路径格式，例如所有测试期间生成的截图与临时文件统一写入`temp/{YYYYMMDD}/{HHMMSS}-screenshot.png`，工程管理立刻收获了三重好处：

1. **排障证据井然有序**：多轮`E2E`视觉巡检产生的截图按日期与时间戳整齐归档在`temp/`下，既不会互相覆盖，也方便开发者与多模态审查器随时回溯核验；
2. **源码目录绝对洁净**：`apps/`与`hack/tests/`下不再散落任何临时`.png`、`.log`或调试二进制，一键清理只需清空`temp/`目录；
3. **杜绝隐私泄漏与仓库体积暴涨**：本地运行配置（首选`config.defaults.yaml`入库叠加忽略的`config.local.yaml`，兼容单文件`config.template.yaml`引导生成的`config.yaml`）、个人草稿`localdocs/`以及整个`temp/`均受**`.gitignore`默认忽略 → 本地`.githooks/pre-commit`快速阻断 → 云端`CI`全仓校验与[`gitleaks`](https://github.com/gitleaks/gitleaks)密钥内容扫描**三道纵深防线守护（提单技能仅作额外便利兜底），即使遭遇`git add -f`或`--no-verify`也绝无法把敏感凭据与脏产物混入主干。

立稳了这座生产级`AI`工程大厦的物理目录骨架与四级读写边界之后，接下来的`Day-0`关键落地动作就是**把人机共用的操作指令门面、配置模板与工作区防污染机制真正编排落地**——下一篇文章我们将深入实战语义化`Makefile`目标集、仓库级工具链与工作区卫生自动化治理。

## 参考资料

- [AGENTS.md — Open format for guiding coding agents](https://agents.md/)
- [Agent Skills Specification — Directory structure and SKILL.md format](https://agentskills.io/)
- [OpenSpec — Spec-driven development directory and workflow convention](https://github.com/Fission-AI/OpenSpec)
- [GoFrame v2 Official Project Structure & Engineering Guide](https://goframe.org)
- [gitleaks — Detect and Prevent Hardcoded Secrets in Git Repos](https://github.com/gitleaks/gitleaks)
- [Playwright End-to-End Testing Documentation](https://playwright.dev/)
