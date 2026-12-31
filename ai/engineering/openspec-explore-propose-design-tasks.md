---
title: "07 | 告别一句话需求直接写代码：基于OpenSpec的探索、提案、设计与原子任务拆解"
url: "https://johng.cn/ai/engineering/openspec-explore-propose-design-tasks"
markdown_url: "https://johng.cn/ai/engineering/openspec-explore-propose-design-tasks.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI工程化设计与实践 / 二、编码前的Harness底座与规格驱动开发"
column: "专栏：AI工程化设计与实践"
published: "2026-12-29"
updated: "2026-12-29"
description: "仅凭一句话模糊诉求直接驱动AI改代码，极易因隐含假设未对齐而陷入推倒重来的返工泥潭。对比即兴编码与规格驱动开发的适用边界，详解基于OpenSpec的探索澄清、变更提案、技术权衡设计与可验收原子任务拆解全流程。"
keywords: ["AI工程化设计与实践", "规格驱动开发", "Spec-Driven Development", "SDD", "OpenSpec", "需求探索Explore", "变更提案Propose", "技术设计Design", "原子任务拆解Tasks", "增量规格契约", "Delta Specs", "静默假设暴露", "openspec配置", "受控编码", "非目标边界", "验收标准定义"]
---

# 07 | 告别一句话需求直接写代码：基于OpenSpec的探索、提案、设计与原子任务拆解

## 告别一句话需求即兴写代码

![即兴对话编码的静默假设返工陷阱、规格驱动开发的编码前收敛机制与需求分级准入边界](https://johng.cn/assets/images/image-5bcc8d95ec3852339237a6854a070f1b.webp)

### 一句话需求背后的静默假设与返工黑洞

在日常研发中，许多工程师习惯打开终端或编辑器对话框，直接输入一句高度概括的业务诉求——例如*“给资源队列管理页增加配额超限告警通知功能”*——然后立刻让`AI Coding Agent`动手改代码。短短几分钟后，`Agent`确实能一次性改动十几个前后端文件，但当你仔细检视代码逻辑时，往往会发现一连串令人头疼的偏差：

- 业务预期只在队列使用率连续`5`分钟超过阈值时静默推送一条站内通知，`AI`却自行脑补了一套无节流机制的同步邮件发送逻辑；
- 系统原本已有统一的异步事件总线，`AI`没有先检索全局架构，而是直接在业务控制器里新起了一个后台轮询协程；
- 当通知模块在系统配置中被管理员动态禁用时，前端页面依然裸露着告警配置入口，点击后直接抛出接口异常。

这类“写得越快、返工越重”的乱象，根源并不在于编码能力不足，而在于**跳过了设计收敛环节，强行让大模型用静默猜测去填补自然语言需求中的巨大信息留白**。在软件工程中，越早发现假设偏差，纠偏成本越低：改一行设计提案只需几秒钟，而等数千行跨端代码、数据表结构与测试用例全部成型后再推倒重来，不仅浪费大量`Token`，还会因多轮对话上下文叠加报错而诱发新的回归缺陷。

### 即兴对话编码与规格驱动开发的分级准入边界

引入**规格驱动开发（`Spec-Driven Development`，简称`SDD`）**，核心理念是在写第一行业务代码之前，先与`AI`共同产出一组**轻量、结构化、可人工快速审阅的规格契约文件**，把“猜测需求直接编码”改造为“先对齐规格、再受控实施”。在工具选型上，业界存在轻量`RFC / ADR`文档、`Spec Kit`以及[`OpenSpec`](https://github.com/Fission-AI/OpenSpec)等多种形态；本专栏选用`OpenSpec`，是因为它保持工具中立且以增量规格（`Delta Specs`）为核心，尤为擅长**存量生产系统（`Brownfield`）的长期增量演进**。

落地`SDD`最忌滑向业界批判的**“规格剧场（`Specification Theater`）”与变相瀑布流**——既不能连改一个错别字都走全套四文档流程，也不能在技术路径尚高度未知时闭门硬写规格。生产级仓库应当按不确定性与变更爆炸半径建立清晰的三档分流标尺：

| 变更场景类型 | 典型工程示例 | 适配研发模式 | 核心判断依据 |
| :--- | :--- | :---: | :--- |
| **确定性微调与局部修补** | 修正文案拼写、调整单点样式、修复根因明确的空指针或单函数边界缺陷 | **轻量直改模式**<br/>（免建提案） | 需求零歧义、不改公开契约与表结构、改动收敛在`1~2`个局部文件 |
| **技术路径未知的探索实验** | 验证全新底层算法、评估陌生第三方库兼容性、摸清复杂性能瓶颈 | **限时原型`Spike`模式**<br/>（先验证、后沉淀规格） | 先在隔离分支快速写可丢弃原型摸清可行边界，验证后再收敛回正式`SDD`规格 |
| **跨层功能新增与契约演进** | 新增业务特性、修改数据库`DDL`或公开`API DTO`、调整权限状态机、引入缓存或跨模块联动 | **[`OpenSpec`](https://github.com/Fission-AI/OpenSpec)规格驱动模式**<br/>（强制先立项后编码） | 存在多种技术路径权衡、跨前后端或跨模块耦合、需要沉淀长期业务契约 |

为了让`OpenSpec`在每一次规格推演时自动感知项目底色，又不违背`.agents/rules/`的**唯一事实源（`SSOT`）**原则，初始化（`openspec init`）后在`openspec/config.yaml`中只放技术栈画像、指向`.agents/rules/`的索引指针与规格产物格式约束，绝不把具体编码红线再复制一份造成漂移：

```yaml
schema: spec-driven
context: |
  全栈单仓生产工程：后端 GoFrame v2 + MySQL，前端 React + TypeScript。
  全部编码、架构、接口与数据库红线以 `.agents/rules/*.md` 为唯一事实源，起草前须按变更域现读。
rules:
  proposal:
    - 保留原生 Capabilities 映射区块，并追加 Non-Goals（本次不做什么）严防范围蔓延
  specs:
    - 每个 Requirement 至少提供一条可测试的 WHEN / THEN 场景
  tasks:
    - 每个原子任务必须绑定客观可执行验证指令（如 make db.migrate、make test.unit）
```

在日常实操中，最小闭环命令十分精炼：通过`/opsx:explore`做只读调研，用`/opsx:propose`按`spec-driven`依赖图一键起草四件套（复杂变更也可分步推进），用`openspec validate`校验结构与语法，用`/opsx:apply`逐项实施，若实施中发现新约束随时双向同步回写设计/规格，交付前经`/opsx:verify`核验后通过`/opsx:archive`或`openspec archive`归档。其真实的产物依赖拓扑如下（`specs/`与`design.md`在`proposal.md`确立后并行展开，再共同收敛到`tasks.md`）：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 36, "padding": 12}}}%%
flowchart LR
    E["① Explore 探索<br/>/opsx:explore<br/>只读扫描代码与基线"] ==> P["② Propose 提案<br/>proposal.md<br/>动机 · Capabilities · Non-Goals"]
    P ==> S["③a 增量规格<br/>specs/<br/>ADDED/MODIFIED/REMOVED/RENAMED"]
    P ==> D["③b 技术设计<br/>design.md<br/>架构权衡 · 容量 · 降级策略"]
    S ==> T["④ Tasks 拆解<br/>tasks.md<br/>绑定 make 验证的原子清单"]
    D ==> T

    classDef c1 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c4 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    class E c1;
    class P c2;
    class S,D c3;
    class T c4;
```

## 探索与提案：写代码前先对齐假设与边界

![OpenSpec探索阶段只读排雷与提案阶段锁定业务动机、影响半径及非目标边界的收敛流程](https://johng.cn/assets/images/image-1-79dca6acc7addd56df0ef8b47da37c18.webp)

### 探索阶段：只读扫描现状并主动暴露模糊假设

大模型天生带有急于交卷的顺从偏置，一旦直接赋予写文件权限，它往往边猜边改。`OpenSpec`工作流的第一步**`Explore`（探索模式）**专门为此踩下刹车：在这一阶段，**严禁修改任何业务源码**，`Agent`只能以只读调查员的身份完成两项关键排雷动作：

1. **穿透式检索既有基线与代码资产**：自动查阅`openspec/specs/`下的现行能力规格与关联模块源码，摸清系统当前已有的数据表字段、公共缓存封装、权限标签体系以及潜在的横向耦合点，避免重复造轮子；
2. **将静默假设转化为显式选择题**：把需求中未交代清楚的边界（例如超限持续时长窗口、冷却去重周期、模块关闭时的降级表现、历史存量数据默认值）浓缩为`3~5`个结构化决策点，交由人类工程师在十秒内拍板确认。

通过短短一轮只读探索对话，就能把绝大多数高层架构分歧与需求理解偏差提前消灭在萌芽期。

### 提案阶段：用变更提案锁死能力边界与非目标红线

关键假设拍板后，正式在`openspec/changes/<feature-name>/`活跃变更目录下生成首份核心契约——**`proposal.md`（变更提案）**。一份高信噪比的工程提案不需要冗长的客套铺垫，在保留`OpenSpec`原生四个标准区块的基础上，通过`config.yaml`追加`Non-Goals`红线：

| `proposal.md`核心板块 | 必须回答的工程问题 | 遏制的`AI`常见失控行为 |
| :--- | :--- | :--- |
| **`Why`（变更动机）** | 当前系统缺失什么能力或存在什么线上痛点？为什么现在必须改？ | 防止脱离真实业务痛点做无意义的炫技重构 |
| **`What Changes`（变更范围）** | 具体新增或调整哪些数据契约、后端接口与前端交互视图？ | 为后续代码变更与自动审查划定明确的合法改动白名单 |
| **`Capabilities`（能力域映射）** | 列出`New Capabilities`与`Modified Capabilities`，精确绑定下游`specs/<capability>/spec.md` | 确保提案与全局基线规格库建立可校验的拓扑映射 |
| **`Non-Goals`（非目标增强项）** | 通过`config.yaml`强制要求声明**本次不触碰哪些相邻能力或不做哪些过度扩展** | **扼杀模型顺手做投机性抽象、引入计划外中间件的范围蔓延** |
| **`Impact`（影响面评估）** | 触及哪些既有能力域、外部依赖、权限角色与横向关联模块？ | 提前识别跨端、跨模块联动改造项，杜绝遗漏半截工程 |

在实战中，**`Non-Goals`（非目标）**往往是防范围蔓延含金量最高的一栏。例如明确写下*“本次仅对接系统内置站内通知通道，不引入外部短信网关与自定义模板引擎”*，就像给高能发散的模型装上了精准的侧向挡板，人类架构师只需扫一眼这几十行文字即可快速批准立项。

## 设计与任务拆解：锁定架构权衡与验收项

![技术设计文档与结构化增量规格契约联动拆解为可独立自证的原子任务执行清单](https://johng.cn/assets/images/image-2-827852009af92da2dbfd8c21adee23cd.webp)

### 技术设计与增量规格：把取舍理由与行为契约说透

提案定好“做什么与不做什么”之后，紧接着通过**`design.md`（技术设计文档）**与**`specs/`（增量规格契约）**两份互补产物，把“技术上怎么实现”和“外部可观察行为遵循什么契约”彻底锁定：

- **`design.md`聚焦内部架构权衡与非功能性底线**：重点记录数据模型演进、并发与性能容量估算（例如列表查询如何通过一次批量投影消除`N+1`、缓存选型与容量/有效期边界）、异常降级策略，以及**“为什么否决了备选方案B而选用方案A”**。同时切记规格是**活文档**：编码实现过程中一旦发现未预见的底层限制，必须先双向回写更新`design.md`或增量`specs/`再继续实施，绝不让代码与设计背道而驰。
- **`changes/<feature>/specs/<capability>/spec.md`聚焦外部可验证的行为契约**：采用结构化的`ADDED`（新增）、`MODIFIED`（修改）、`REMOVED`（移除）与`RENAMED`（重命名）四种增量段落，配合无歧义的场景条件（`WHEN ... THEN ...`）描述系统外部行为。编写时须注意两条校验硬规则：① `MODIFIED`与`REMOVED`条目必须与既有全局基线中的`### Requirement:`标题逐字精确匹配，否则`openspec validate`与归档会报错；② `OpenSpec`默认校验器通常核验`RFC 2119`规范词（`SHALL` / `MUST`），中文团队可在条款正文显式保留`SHALL` / `MUST`（或按需调整校验口径）：

```markdown
## ADDED Requirements
### Requirement: 配额超限告警去重与模块降级契约
系统 MUST 在资源队列配额持续超限达阈值窗口后触发通知，并在同一冷却周期内抑制重复告警；当告警中心模块处于部署停用状态时，系统 SHALL 静默跳过评估且前端彻底隐藏告警配置入口。

#### Scenario: 冷却窗口内重复超限抑制
- **WHEN** 某队列已触发超限通知且距离上次通知不足 30 分钟
- **THEN** 巡检器 MUST 不重复写入通知记录，仅刷新最近超限观测时间戳
```

这种脱离具体代码语法的纯行为契约，既是指导业务编码的精确蓝图，也是编写自动化测试用例的直接断言依据。

### 原子任务清单：将宏大方案切分为可自证的执行检查点

设计方案再严密，如果最后丢给`AI`一句“请按上述设计一次性写完所有代码”，长链路执行依然容易在后半程因上下文堆积而丢三落四。因此，编码前的最后一步是将设计拆解为`openspec/changes/<feature-name>/tasks.md`中的**原子任务清单**。

高质量的`tasks.md`遵循三条硬性拆解准则：

1. **按架构依赖分层排序**：严格遵循“源契约与代码派生 → 核心服务层逻辑与单测 → 前端视图与联动降级 → 全链路编译与验收核查”的拓扑顺序，确保每一步都在前一步已编译通过的稳固地基上推进；
2. **颗粒度控制在单次专注窗口内**：每个子任务只聚焦`1~3`个紧密关联的文件改动，完成一项立即勾选`[x]`持久化进度——即便中途主动清空会话上下文或更换另一位成员接手，新启动的`Agent`读取`tasks.md`或执行`openspec list`也能零损耗从断点继续执行；
3. **每项任务自带客观完成判据**：拒绝*“完善后端逻辑”*这类模糊描述，直接绑定前文确立的语义化工程指令作为客观验证信号（例如*“1.2 运行`make db.migrate && make dao && make build.be`确认强类型实体编译通过”*、*“2.3 补充冷却窗口去重与模块停用降级自包含单测并执行`make test.unit`通过”*）。

需要清醒认识的是，`Markdown`规格本身依然是“纸面承诺（`Promised`）”，模型在编码阶段仍可能发生局部偏离。真正把纸面契约转化为可执行真相（`Proven`）的，是**“规格四件套收窄设计不确定性 + `WHEN / THEN`场景转化为自动化测试断言 + 编译、静态检查与`/opsx:verify`验收门禁”**的协同闭环。

## 参考资料

- [OpenSpec: Spec-driven development for AI coding assistants](https://github.com/Fission-AI/OpenSpec)
- [AGENTS.md — Open format for guiding coding agents](https://agents.md/)
- [Effective harnesses for long-running agents (Anthropic Engineering)](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- [Harness engineering: leveraging Codex in an agent-first world (OpenAI Engineering)](https://openai.com/index/harness-engineering/)
- [Effective context engineering for AI agents (Anthropic Engineering)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
