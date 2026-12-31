---
title: "03 | AI工程六大核心组件与协同链路：路由总纲、领域规则、行动技能、规格与门禁"
url: "https://johng.cn/ai/engineering/six-core-components-and-synergy-pipeline"
markdown_url: "https://johng.cn/ai/engineering/six-core-components-and-synergy-pipeline.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI工程化设计与实践 / 一、从自然语言编程到AI工程化体系"
column: "专栏：AI工程化设计与实践"
published: "2026-12-28"
updated: "2026-12-29"
description: "初建AI工程体系时，团队常将AGENTS.md、Rules、Skills、Specs与静态门禁的概念混为一谈，导致职责重叠与门禁漏检。系统厘清六大核心组件的定位边界与互补关系，并顺着一次完整功能变更推演全组件接力协同闭环。"
keywords: ["AI工程化设计与实践", "AI工程六大组件", "AGENTS.md路由总纲", "领域规则Rules", "按需触发路由", "行动技能Skills", "OpenSpec规格库", "静态代码生成Codegen", "确定性质量门禁", "唯一事实源SSOT", "按需渐进披露", "组件协同工作流", "组件选型决策树", "单向引用原则", "Harness架构协同"]
---

# 03 | AI工程六大核心组件与协同链路：路由总纲、领域规则、行动技能、规格与门禁

## 厘清AI工程中极易混淆的组件概念迷雾

![AI工程六大核心组件职责边界、八步全栈迭代接力闭环与四级工程资产分流决策漏斗及单向引用防腐化机制](https://johng.cn/assets/images/image-eb481a862c71af4dc22af86ee2a16f0b.webp)

### 为什么把规则、技能和规格混写在一起必然失灵

随着主流`AI`编程工具纷纷引入`AGENTS.md`、`Rules`、`Skills`、`Specs`、`Hooks`等一系列配置机制，许多刚开始搭建`AI`工程底座的团队很容易陷入一场“概念混乱”：

- 有人把**某个具体功能迭代的临时业务需求**直接写进了全局`AGENTS.md`，结果这个功能上线三个月后，每次修其他模块的缺陷，模型依然在被动读取这段早已过时的需求背景；
- 有人在开发“创建合并请求”或“自动代码审查”的**`Skill`（技能）**时，又在技能文档里重新手抄了一遍后端编码规范和文档排版要求；等到两个月后团队更新了领域规则文件，却忘了同步改技能里的那份副本，导致编码阶段和审查阶段执行着两套互相打架的标准；
- 还有人把本该交给**静态代码生成（`Codegen`）**或**静态检查工具（`Linter`）**去做的机械校验，写成了几十条苦口婆心的自然语言`Rules`，既白白消耗了上下文`Token`，又挡不住模型偶发的概率性手滑。

之所以会出现上述职责错位，根本原因在于没有从软件工程原理上划清**“长期静态规约”、“动态作业动作”、“系统业务记忆”与“确定性程序工具”**这四类不同性质资产的边界。

### AI工程六大核心组件的定位与职责全景表

在一个设计严密的生产级`AI`工程体系中，支撑研发全生命周期高效运转的核心资产由**六大组件**构成。每一个组件只专注回答一个不可替代的工程问题：

| 核心组件与载体 | 回答的核心问题 | 加载时机与`Token`开销 | 约束确定性 |
| :--- | :--- | :--- | :---: |
| **① 顶层路由总纲**<br/>（`Router`）<br/>`AGENTS.md` | *“当前变更命中了哪些治理域？动工前要去哪读细则、过哪些门禁？”* | **常驻读取 · 极低开销**<br/>会话启动默认加载，仅含触发索引与门禁清单 | 路由引导层 |
| **② 领域规则库**<br/>（`Rules`）<br/>`.agents/rules/*.md` | *“命中某技术域或文件类型时，须遵守哪些架构、契约与文档规范？”* | **按需现读 · 未命中零加载**<br/>按变更范围触发，在设计、编码与审查前强制完整读取 | 高信噪比<br/>概率遵循 |
| **③ 行动技能包**<br/>（`Skills`）<br/>`.agents/skills/*/` | *“执行复杂多步任务（如提`PR`、跑`E2E`、发版）的标准`SOP`与脚本是什么？”* | **懒加载 · 平时仅读摘要**<br/>平时仅暴露百字摘要，显式调用或到达节点时挂载 | **`SOP`编排**<br/>**脚本确定执行** |
| **④ 规格记忆库**<br/>（`Specs`）<br/>`openspec/` | *“系统已具备哪些业务契约？本次迭代为什么改、怎么设计、如何验收？”* | **靶向加载 · 按域按需**<br/>在探索、提案、实施与归档阶段仅读关联能力域与活跃变更 | 结构化<br/>设计契约 |
| **⑤ 契约代码生成器**<br/>（`Codegen`）<br/>如`SQL/ORM`与`OpenAPI/Protobuf`生成 | *“如何将表结构与接口契约一致映射为底层访问层与接口骨架？”* | **事件触发 · 零生成`Token`**<br/>源契约变更后即时运行，省去模型手写样板开销 | **确定性<br/>静态生成** |
| **⑥ 静态门禁与验证沙盒**<br/>（`Gates & Sandbox`）<br/>构建、`Lint`、密钥扫描、测试与沙盒 | *“代码能否真实编译、是否违反机械门禁、沙盒运行态与界面表现是否正确？”* | **卡点触发 · 静态零背景开销**<br/>静态检查与测试仅报错回传摘要；多模态视觉验收按需耗用多模态`Token` | **静态层刚性阻断<br/>运行层分层实证** |

此外，日常实践中常被提及的`Hooks`（包括提交/推送前拦截的`Git Hooks`与代理运行期拦截的`Agent Lifecycle Hooks`）属于组件⑥的**确定性事件触发挂载点**；而`MCP`协议与仓库级辅助`CLI`（如`appctl`）则是支撑`Skills`与`Sandbox`落地的工具执行底座。把这套坐标立在脑海里，任何工程资产该往哪里放就再也不会混淆。

## 六大核心组件的性质辨析与边界分工

为了避免把表面相似的组件再次揉成一团，可以从**约束态、过程态、状态态与确定性工具态**四个维度，抓准六大组件的本质分界（各项组件的深度配置、脚本范式与调优实战将在后续专项篇章逐一拆解）。

### 路由总纲与领域规则：只做分诊台与唯一事实源

顶层[`AGENTS.md`](https://agents.md/)与`.agents/rules/*.md`构成工程的**静态约束层**，两者好比**“门诊分诊台”**与**“各专科权威诊疗指南”**：

- **`AGENTS.md`只做精准分诊与门禁宣告，绝不下场写长篇细则**：顶层入口只保留极轻量的领域索引、触发条件与交付门禁清单，确保任何`AI`客户端每次启动加载都不占宝贵的注意力预算；
- **`.agents/rules/`作为工具中立的规则唯一事实源（`SSOT`）按技术域正交切分**：无论是跨文件的架构解耦、接口契约与性能红线，还是特定文件类型的排版规范，均统一沉淀在此。由于顶层路由表的自然语言指引本身仍属概率性软触发，工程落地时通常组合**“顶层/子目录嵌套`AGENTS.md`路由 + 按客户端配置薄路径通配符（`Glob`）自动注入或`Hook` + 交付自审与静态门禁兜底”**三层保障，显著降低漏读与多副本漂移风险。

### 行动技能与规格记忆：动态作业SOP与跨周期状态锚点

如果说`Rules`回答**“不能踩哪些红线（静态约束）”**，那么`Skills`与`Specs`则分别回答**“复杂动作怎么按步做对（过程编排）”**和**“业务能力的前世今生是什么（状态记忆）”**：

- **行动技能（[`Skills`](https://agentskills.io/)）聚焦“按需执行的标准化动作”**：平时仅以简短触发摘要待命，只有在到达特定工程节点（如本地自审、端到端验证、提单、发版）时才按需挂载。它只编排多步作业流程并把易出错的状态判断与外部平台交互封装进确定性脚本，**绝不在技能文档里另抄一套编码规范**；
- **规格记忆库（[`OpenSpec`](https://github.com/Fission-AI/OpenSpec)）聚焦“跨会话演进的业务事实”**：`Rules`是跨所有需求恒定生效的“工程宪法”，而每个具体业务功能的动机、权衡、状态机与验收标准全部沉淀在`Specs`中。动工前先由`Specs`锁定**“业务要做成什么样”**，编码时再由`Rules`约束**“代码质量要写成什么样”**。

### 代码生成与静态门禁：压缩自由度与分层实证护栏

前四个组件本质上仍作用于模型的上下文供给与流程编排，而第⑤组件**契约代码生成器（`Codegen`）**与第⑥组件**静态门禁与验证沙盒（`Gates & Sandbox`）**则构成了最底层的确定性护栏与物理实证体系：

- **`Codegen`负责把机械劳动从模型的待办清单里直接划掉**：由数据表结构与接口`DTO`/`OpenAPI`源契约确定性派生底层访问层与接口骨架，将只读派生层划为禁改区，从源头压缩模型的自由发挥与幻觉表面积；
- **`Gates & Sandbox`内部清晰划分为静态门禁与运行态沙盒两层**：静态确定性门禁层（编译器、类型检查、[`golangci-lint`](https://github.com/golangci/golangci-lint)与`ESLint`依赖边界守卫、`gitleaks`密钥扫描、生成漂移与守卫脚本）具备可重复执行的硬阻断力且零背景`Token`开销；运行态验证沙盒层（快慢分层的单元测试、集成测试、`Playwright`确定性`DOM`断言以及作为视觉补充的多模态截图审查）负责提供真实运行态反馈，前者保证逻辑回归确定性兜底，后者以概率性多模态研判补齐排版视觉盲区。

## 全组件协同闭环：一次需求变更的四阶段接力

静态厘清六大组件之后，我们可以沿着一次典型全栈功能变更的生命周期，俯瞰六大组件如何分四个阶段无缝咬合、接力运转（具体的命令行实操与端到端沙盘将在后续专项实战章节完整演练）：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 460, "nodeSpacing": 18, "rankSpacing": 22, "padding": 10, "subGraphTitleMargin": {"top": 8, "bottom": 14}}}}%%
flowchart TB
    subgraph PhaseA ["阶段一：编码前收敛"]
        direction LR
        S1["① Specs 规格立项<br/>检索既有全局基线<br/>对齐提案 · 设计 · 验收任务"] --> S2["② Router 精准路由<br/>按本次变更涉及领域<br/>触发按需现读领域 Rules"]
    end

    subgraph PhaseB ["阶段二：契约生成与实现"]
        direction LR
        S3["③ Codegen 派生骨架<br/>先更新数据与接口源契约<br/>一键生成只读映射层"] --> S4["④ 受控业务实现<br/>在核心业务层按 Rules 填空<br/>同步完成横向关联改造"]
    end

    subgraph PhaseC ["阶段三：本地自证与自审"]
        direction LR
        S5["⑤ Gates & Sandbox 实证<br/>静态检查 · 真实编译 · 单测<br/>仿真沙盒端到端与视觉验收"] --> S6["⑥ 本地审查 Skill 把关<br/>对照真实 Diff 重核 Rules<br/>违规原地自愈直至绿灯"]
    end

    subgraph PhaseD ["阶段四：交付与记忆归档"]
        direction LR
        S7["⑦ 协作提单与云端门禁<br/>净化提单 · 云端 CI 重验<br/>隔离复核与按需人工拍板"] --> S8["⑧ Specs 归档合流<br/>增量规格合并回全局基线<br/>完成系统长期记忆刷新"]
    end

    PhaseA ==> PhaseB ==> PhaseC ==> PhaseD

    classDef pA fill:#EFF6FF,stroke:#2563EB,stroke-width:1.4px,color:#0F172A;
    classDef pB fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.4px,color:#0F172A;
    classDef pC fill:#FFFBEB,stroke:#D97706,stroke-width:1.4px,color:#0F172A;
    classDef pD fill:#ECFDF5,stroke:#059669,stroke-width:1.4px,color:#0F172A;
    class S1,S2 pA;
    class S3,S4 pB;
    class S5,S6 pC;
    class S7,S8 pD;
    style PhaseA fill:#F8FBFF,stroke:#93C5FD,stroke-width:1.2px,color:#1E3A8A;
    style PhaseB fill:#FAF8FF,stroke:#C4B5FD,stroke-width:1.2px,color:#5B21B6;
    style PhaseC fill:#FFFDF5,stroke:#FCD34D,stroke-width:1.2px,color:#92400E;
    style PhaseD fill:#F4FDF8,stroke:#6EE7B7,stroke-width:1.2px,color:#065F46;
```

### 编码前收敛与契约生成：先定契约、再受控填空

一次高质量的`AI`协作迭代，绝不是从直接改业务代码开始的，而是先用前两阶段把不确定性压到最低：

1. **阶段一（`Specs` + `Router` + `Rules`锁定输入边界）**：先借助规格记忆库查阅系统既有能力基线，与人类架构师对齐本次变更的边界假设、设计取舍与可验收任务清单；动工前再经顶层路由表识别本次变更涉及的数据、接口、前后端与测试领域，精准加载对应领域规则，确保上下文高信噪比且无遗漏。
2. **阶段二（`Codegen` + 受控业务实现压缩出错表面积）**：先改高信息密度的数据与接口源契约，触发静态代码生成派生只读映射层与控制器骨架，再在核心业务层按领域规则完成业务逻辑与横向关联改造——把“容易拼错的机械映射”交给确定性工具，把“需要业务理解的逻辑编排”留给大模型。

### 本地自证自审与交付归档：刚性把关、无损沉淀记忆

代码写完并不意味着任务结束，后两阶段负责用确定性证据完成质量收口与记忆回流：

1. **阶段三（`Gates & Sandbox` + 本地审查`Skill`完成本地闭环）**：在本地依次通过静态检查、真实构建编译、自动化单元测试以及仿真沙盒内的端到端与界面视觉验收；全部跑通后，在汇报完成前自动触发本地审查技能，基于真实代码差异重读命中规则做合规复核，发现偏差就地自愈修复，避免把低级缺陷推给团队成员。
2. **阶段四（提单`Skill` + 云端`CI`/远端隔离审查 + `Specs`归档收口）**：在三道工作区防污染防线之上，借助标准化提单技能完成基线对齐并附带验证证据发起合并请求；远端流水线与基线隔离审查完成最终合规把关（涉及治理变更、安全鉴权或核心业务高风险改动时升级人工拍板）；规格归档则可按团队并发度选用**同`PR`合入前原子收口归档**或**合入主干后经受控归档`PR`合流**，确保新启动的`Agent`会话及时继承最新全局记忆。

## 组件选型决策树：新增一项工程诉求该落向何处

### 四级分流判断法避免组件错位与重复建设

在项目后续长达数年的日常演进中，每当你在代码审查或线上故障复盘中提炼出一条新的工程诉求（比如*“禁止在业务代码里直接调用底层全局日志单例”*、*“某模块新增了批量导入规则”*、或者*“每次发布测试环境需要先查流水线状态”*），究竟该把它放进六大组件中的哪一个？

你可以直接遵循下面这棵**四级工程资产分流决策树**，按从上到下的优先级一次定准落点：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 14, "rankSpacing": 26, "padding": 10}}}%%
flowchart TD
    NewReq["新增工程治理诉求或团队经验"] --> Q1{{"① 能否由代码生成、静态门禁/钩子<br/>或自动化测试程序化校验？"}}
    Q1 -->|"能"| Out1["Codegen / Gates & Sandbox<br/>优先静态门禁 · 其次分层测试<br/>高返工红线可在 Rules 留薄提要"]
    Q1 -->|"否，需语义<br/>理解"| Q2{{"② 是否属特定业务模块逻辑<br/>或当次迭代设计决策？"}}
    Q2 -->|"是"| Out2["Specs 规格记忆库<br/>changes 提案 -> 归档 specs/"]
    Q2 -->|"否，跨需求<br/>通用准则"| Q3{{"③ 是否属按需触发的多步 SOP<br/>（含命令编排或平台交互）？"}}
    Q3 -->|"是"| Out3["Skills 行动技能包<br/>.agents/skills/{name}/"]
    Q3 -->|"否，静态<br/>规范约束"| Out4["领域 Rules 唯一事实源<br/>.agents/rules/*.md<br/>并在 AGENTS.md 登记触发"]

    classDef start fill:#F1F5F9,stroke:#475569,stroke-width:1.5px,color:#0F172A;
    classDef q fill:#FFFBEB,stroke:#D97706,stroke-width:1.4px,color:#0F172A;
    classDef gate fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    classDef spec fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.5px,color:#4C1D95;
    classDef rule fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    class NewReq start;
    class Q1,Q2,Q3 q;
    class Out1 gate;
    class Out2,Out3 spec;
    class Out4 rule;
```

### 组件间单向引用原则：杜绝多处复述引发的规则腐化

最后，为了保证这六大组件在历经百次迭代后依然清爽一致、绝不互相打架，请务必守住一条黄金架构原则——**`AI`工程资产的单向引用铁律（`Single Source Reference`）**：

- **`AGENTS.md`只做索引指向`.agents/rules/*.md`**，不在顶层总纲里复制粘贴具体编码细则；
- **`.agents/skills/*/SKILL.md`只编排行动步骤，需要遵守编码或测试标准时显式指令去现读`.agents/rules/*.md`**，绝不在技能文件里另立一套平行的规范清单；
- **本地提交钩子与云端`CI`工作流统一调用同一套脚本与构建命令**，配套随仓锁定的工具链版本，以及本地`--staged`预检、云端`--tracked`全量核验加密钥扫描的同源双模式，彻底消除口径漂移与绕过缺口。

至此，我们已经从顶层认知上完整打通了**“为什么生产级系统离不开`AI`工程设计”**、**“什么是`Harness`驾驭工程的核心范式”**以及**“六大核心组件的职责边界与协同闭环”**。从下一篇章开始，我们将正式步入实操深水区——先从写第一行业务代码前必须立稳的**标准仓库目录拓扑与四级读写权限边界、`Day-0`工具链与本地仿真沙盒，以及`OpenSpec`规格驱动开发流程**逐一落地。

## 参考资料

- [AGENTS.md — Open format for guiding coding agents](https://agents.md/)
- [Agent Skills Open Specification](https://agentskills.io/)
- [OpenSpec: Spec-driven development for AI coding assistants](https://github.com/Fission-AI/OpenSpec)
- [Harness engineering: leveraging Codex in an agent-first world (OpenAI Engineering)](https://openai.com/index/harness-engineering/)
- [Effective context engineering for AI agents (Anthropic Engineering)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [golangci-lint — Fast Go Linters Runner](https://github.com/golangci/golangci-lint)
