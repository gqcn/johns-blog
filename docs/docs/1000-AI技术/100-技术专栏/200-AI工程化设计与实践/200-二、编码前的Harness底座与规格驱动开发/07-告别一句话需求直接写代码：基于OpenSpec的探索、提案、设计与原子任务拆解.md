---
slug: "/ai/engineering/openspec-explore-propose-design-tasks"
title: "07 | 告别一句话需求直接写代码：基于OpenSpec的探索、提案、设计与原子任务拆解"
hide_title: true
keywords:
  - AI工程化设计与实践
  - 规格驱动开发
  - Spec-Driven Development
  - SDD
  - OpenSpec
  - 需求探索Explore
  - 变更提案Propose
  - 技术设计Design
  - 原子任务拆解Tasks
  - 增量规格契约
  - Delta Specs
  - 静默假设暴露
  - openspec配置
  - 受控编码
  - 非目标边界
  - 验收标准定义
description: "仅凭一句话模糊诉求直接驱动AI改代码，极易因隐含假设未对齐而陷入推倒重来的返工泥潭。对比即兴编码与规格驱动开发的适用边界，详解基于OpenSpec的探索澄清、变更提案、技术权衡设计与可验收原子任务拆解全流程。"
toc_max_heading_level: 3
date: "2026-12-29"
last_update:
  date: "2026-12-29"
---

## 告别一句话需求即兴写代码

![即兴对话编码的静默假设返工陷阱、规格驱动开发的编码前收敛机制与需求分级准入边界](<assets/告别一句话需求直接写代码：基于OpenSpec的探索、提案、设计与原子任务拆解/image.webp>)

### 一句话需求背后的静默假设与返工黑洞

在日常研发中，许多工程师习惯打开终端或编辑器对话框，直接输入一句高度概括的业务诉求——例如*“给资源队列管理页增加配额超限告警通知功能”*——然后立刻让`AI Coding Agent`动手改代码。短短几分钟后，`Agent`确实能一次性改动十几个前后端文件，但当你仔细检视代码逻辑时，往往会发现一连串令人头疼的偏差：

- 业务预期只在队列使用率连续`5`分钟超过阈值时静默推送一条站内通知，`AI`却自行脑补了一套无节流机制的同步邮件发送逻辑；
- 系统原本已有统一的异步事件总线，`AI`没有先检索全局架构，而是直接在业务控制器里新起了一个后台轮询协程；
- 当通知模块在系统配置中被管理员动态禁用时，前端页面依然裸露着告警配置入口，点击后直接抛出接口异常。

这类“写得越快、返工越重”的乱象，根源并不在于编码能力不足，而在于**跳过了设计收敛环节，强行让大模型用静默猜测去填补自然语言需求中的巨大信息留白**。在软件工程中，越早发现假设偏差，纠偏成本越低：改一行设计提案只需几秒钟，而等数千行跨端代码、数据表结构与测试用例全部成型后再推倒重来，不仅浪费大量`Token`，还会因多轮对话上下文叠加报错而诱发新的回归缺陷。

### 即兴对话编码与规格驱动开发的分级准入边界

引入**规格驱动开发（`Spec-Driven Development`，简称`SDD`）**，核心理念是在写第一行业务代码之前，先与`AI`共同产出一组**轻量、结构化、可人工快速审阅的规格契约文件**，把“猜测需求直接编码”改造为“先对齐规格、再确定性实施”。

当然，工程实践讲究投入产出比，并非改一个错别字都要走完整的规格立项。在生产级仓库中，应当按变更的复杂度与爆炸半径建立清晰的分流标尺：

| 变更场景类型 | 典型工程示例 | 适配研发模式 | 核心判断依据 |
| :--- | :--- | :---: | :--- |
| **确定性微调与局部修补** | 修正文案拼写、调整已知单点样式间距、修复根因明确的空指针或单函数边界缺陷 | **轻量直改模式**<br/>（免建提案） | 需求零歧义、不改公开契约与表结构、改动收敛在`1~2`个局部文件 |
| **跨层功能新增与契约演进** | 新增业务特性、修改数据库`DDL`或公开`API DTO`、调整权限状态机、引入缓存或跨模块联动 | **[`OpenSpec`](https://github.com/Fission-AI/OpenSpec)规格驱动模式**<br/>（强制先立项后编码） | 存在多种技术路径权衡、跨前后端或跨模块耦合、需要沉淀长期业务契约 |

为了让`OpenSpec`在每一次规格推演时自动感知项目底色，无需每次对话重复交代技术栈，项目在初始化阶段只需在`openspec/config.yaml`中声明简洁的全局工程上下文锚点：

```yaml
schema: spec-driven
context: |
  全栈单仓生产工程：后端 GoFrame v2 + MySQL，前端 React + TypeScript。
  架构红线：服务层显式构造函数注入；列表接口防 N+1 批量装配；
  所有公开时间字段统一毫秒时间戳；业务模块须支持动态禁用后前后端优雅隐藏。
rules:
  proposal:
    - 必须显式列出 Non-Goals（本次不做什么），严防范围蔓延
  tasks:
    - 每个原子任务必须绑定可通过编译或测试客观验证的完成判据
```

立住这道工程锚点后，所有跨层业务需求都沿着**`Explore`（探索） $\rightarrow$ `Propose`（提案） $\rightarrow$ `Design`（设计） $\rightarrow$ `Tasks`（拆解）**四步漏斗逐层收敛歧义。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 40, "padding": 12}}}%%
flowchart LR
    E["① Explore 探索<br/>只读扫描代码与基线<br/>主动暴露隐含假设"] ==> P["② Propose 提案<br/>proposal.md<br/>锁定动机·范围·非目标"]
    P ==> D["③ Design 设计<br/>design.md + specs/<br/>敲定权衡与增量契约"]
    D ==> T["④ Tasks 拆解<br/>tasks.md<br/>可自证原子任务清单"]

    classDef c1 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c4 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    class E c1;
    class P c2;
    class D c3;
    class T c4;
```

## 探索与提案：写代码前先对齐假设与边界

![OpenSpec探索阶段只读排雷与提案阶段锁定业务动机、影响半径及非目标边界的收敛流程](<assets/告别一句话需求直接写代码：基于OpenSpec的探索、提案、设计与原子任务拆解/image-1.webp>)

### 探索阶段：只读扫描现状并主动暴露模糊假设

大模型天生带有急于交卷的顺从偏置，一旦直接赋予写文件权限，它往往边猜边改。`OpenSpec`工作流的第一步**`Explore`（探索模式）**专门为此踩下刹车：在这一阶段，**严禁修改任何业务源码**，`Agent`只能以只读调查员的身份完成两项关键排雷动作：

1. **穿透式检索既有基线与代码资产**：自动查阅`openspec/specs/`下的现行能力规格与关联模块源码，摸清系统当前已有的数据表字段、公共缓存封装、权限标签体系以及潜在的横向耦合点，避免重复造轮子；
2. **将静默假设转化为显式选择题**：把需求中未交代清楚的边界（例如超限持续时长窗口、冷却去重周期、模块关闭时的降级表现、历史存量数据默认值）浓缩为`3~5`个结构化决策点，交由人类工程师在十秒内拍板确认。

通过短短一轮只读探索对话，就能把原本潜伏在编码深水区的`80%`理解偏差提前消灭在萌芽期。

### 提案阶段：用变更提案锁死业务动机与非目标红线

关键假设拍板后，正式在`openspec/changes/<feature-name>/`活跃变更目录下生成首份核心契约——**`proposal.md`（变更提案）**。一份高信噪比的工程提案不需要冗长的客套铺垫，必须用极简篇幅钉死四块核心边界：

| `proposal.md`核心板块 | 必须回答的工程问题 | 遏制的`AI`常见失控行为 |
| :--- | :--- | :--- |
| **`Why`（变更动机）** | 当前系统缺失什么能力或存在什么线上痛点？为什么现在必须改？ | 防止脱离真实业务痛点做无意义的炫技重构 |
| **`What Changes`（变更范围）** | 具体新增或调整哪些数据契约、后端接口与前端交互视图？ | 为后续代码变更与自动审查划定明确的合法改动白名单 |
| **`Non-Goals`（非目标边界）** | **本次迭代明确不触碰哪些相邻能力或不做哪些过度扩展**？ | **扼杀模型顺手做投机性抽象、引入计划外中间件的范围蔓延** |
| **`Impact`（影响面评估）** | 触及哪些既有能力域、外部依赖、权限角色与横向关联模块？ | 提前识别跨端、跨模块联动改造项，杜绝遗漏半截工程 |

在实战中，**`Non-Goals`（非目标）**往往是整份提案含金量最高的一栏。例如明确写下*“本次仅对接系统内置站内通知通道，不引入外部短信网关与自定义模板引擎”*，就像给高能发散的模型装上了精准的侧向挡板，人类架构师只需扫一眼这几十行文字即可快速批准立项。

## 设计与任务拆解：锁定架构权衡与验收项

![技术设计文档与结构化增量规格契约联动拆解为可独立自证的原子任务执行清单](<assets/告别一句话需求直接写代码：基于OpenSpec的探索、提案、设计与原子任务拆解/image-2.webp>)

### 技术设计与增量规格：把取舍理由与行为契约说透

提案定好“做什么与不做什么”之后，紧接着通过**`design.md`（技术设计文档）**与**`specs/`（增量规格契约）**两份互补产物，把“技术上怎么实现”和“外部可观察行为遵循什么契约”彻底锁定：

- **`design.md`聚焦内部架构权衡与非功能性底线**：重点记录数据模型演进、并发与性能容量估算（例如列表查询如何通过一次批量投影消除`N+1`、进程内去重缓存的容量上限与过期时长）、异常降级策略，以及**“为什么否决了备选方案B而选用方案A”**。把被否决方案的理由写清楚，能有效阻止后续会话的`Agent`因局部视角重新退回错误老路。
- **`changes/<feature>/specs/<capability>/spec.md`聚焦外部可验证的行为契约**：采用结构化的`ADDED`（新增）、`MODIFIED`（修改）、`REMOVED`（移除）增量段落，配合无歧义的场景条件（`WHEN ... THEN ...`）描述系统外部行为。例如：

```markdown
## ADDED Requirements
### Requirement: 配额超限告警去重与模块降级契约
系统须在资源队列配额持续超限达阈值窗口后触发通知，并在同一冷却周期内抑制重复告警；当告警中心模块处于禁用状态时，须静默跳过评估且前端彻底隐藏告警配置入口。

#### Scenario: 冷却窗口内重复超限抑制
- **WHEN** 某队列已触发超限通知且距离上次通知不足 30 分钟
- **THEN** 巡检器不得重复写入通知记录，仅刷新最近超限观测时间戳
```

这种脱离具体代码语法的纯行为契约，既是指导业务编码的精确蓝图，也是编写自动化测试用例的直接断言依据。

### 原子任务清单：将宏大方案切分为可自证的执行检查点

设计方案再严密，如果最后丢给`AI`一句“请按上述设计一次性写完所有代码”，长链路执行依然容易在后半程因上下文堆积而丢三落四。因此，编码前的最后一步是将设计拆解为`openspec/changes/<feature-name>/tasks.md`中的**原子任务清单**。

高质量的`tasks.md`遵循三条硬性拆解准则：

1. **按架构依赖分层排序**：严格遵循“源契约与代码派生 $\rightarrow$ 核心服务层逻辑与单测 $\rightarrow$ 前端视图与联动降级 $\rightarrow$ 全链路编译与验收核查”的拓扑顺序，确保每一步都在前一步已编译通过的稳固地基上推进；
2. **颗粒度控制在单次专注窗口内**：每个子任务只聚焦`1~3`个紧密关联的文件改动，完成一项立即勾选`[x]`持久化进度——即便中途主动清空会话上下文或更换另一位成员接手，新启动的`Agent`读取`tasks.md`也能零损耗从断点继续执行；
3. **每项任务自带客观完成判据**：拒绝*“完善后端逻辑”*这类模糊描述，必须写明客观可执行的验证信号（例如*“1.2 运行数据层派生指令并确认强类型实体编译通过”*、*“2.3 补充冷却窗口去重与模块禁用降级两个自包含单元测试并运行通过”*）。

当这套包含`proposal.md`、`design.md`、增量`specs/`与`tasks.md`的编码前四件套就位后，原本充满不确定性的大模型编码过程就彻底蜕变为了按图索骥的确定性填空工程。

## 参考资料

- [OpenSpec: Spec-driven development for AI coding assistants](https://github.com/Fission-AI/OpenSpec)
- [AGENTS.md — Open format for guiding coding agents](https://agents.md/)
- [Effective harnesses for long-running agents (Anthropic Engineering)](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- [Harness engineering: leveraging Codex in an agent-first world (OpenAI Engineering)](https://openai.com/index/harness-engineering/)
- [Effective context engineering for AI agents (Anthropic Engineering)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
