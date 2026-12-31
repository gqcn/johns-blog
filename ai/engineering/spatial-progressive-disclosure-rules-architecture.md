---
title: "11 | 空间维度的渐进式规范：顶层轻量路由表、领域唯一事实源与按需触发门禁"
url: "https://johng.cn/ai/engineering/spatial-progressive-disclosure-rules-architecture"
markdown_url: "https://johng.cn/ai/engineering/spatial-progressive-disclosure-rules-architecture.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI工程化设计与实践 / 三、渐进式AI规范体系与静态工具协同治理"
column: "专栏：AI工程化设计与实践"
published: "2026-12-29"
updated: "2026-12-29"
description: "将数万字全栈开发规范一股脑塞进单份AGENTS.md，不仅每次会话空耗海量Token，更会因注意力中间塌陷导致关键红线频频失守。详解空间维度的三级渐进披露架构：顶层轻量触发路由表、分领域唯一事实源及强制现读与无影响记录门禁。"
keywords: ["AI工程化设计与实践", "渐进式规范", "Progressive Disclosure", "空间维度上下文", "AGENTS.md架构", "轻量路由表", "领域唯一事实源", "SSOT规则库", "按需触发加载", "注意力稀释治理", "强制现读门禁", "无影响显式声明", "跨工具规范同源", "上下文信噪比", "Token预算优化", "分级披露架构"]
---

# 11 | 空间维度的渐进式规范：顶层轻量路由表、领域唯一事实源与按需触发门禁

## 破解万字巨型规范的注意力稀释悖论

![万字巨型单文件规范引发的Token浪费与中段注意力塌陷对比三级按需渐进披露的高遵循率优势](https://johng.cn/assets/images/image-078c4554322a2b1907f3e9fb655ae235.webp)

### 为什么规范写得越全、大模型反而漏看越多

在完成了静态门禁分流、将机械语法校验全部交由确定性工具接管之后，生产级全栈仓库往往仍保留着数十条高价值的领域架构与语义契约（涵盖服务分层解耦、公开`API`时间与分页约定、数据库幂等建模、前端基准视口适配、自包含测试以及文档排版规范）。此时，如果把这些跨领域细则全部平铺直叙地塞进根目录同一份[`AGENTS.md`](https://agents.md/)中，文件体量很快就会突破两三万字。

实战很快会给这种“大一统手册”泼上一盆冷水：**规范文件越长，模型的实际单条遵循率反而越低**。背后的工程机理非常直接：

- **跨域噪声稀释有效注意力**：当`AI Agent`本次的任务仅仅是调整前端一个弹窗表单的字段校验时，常驻上下文里却同时塞满了后端`ORM`软删除禁令、进程内`LRU`缓存上限与数据库`DDL`迁移规范，绝大部分无关领域细则形成了强烈的背景干扰；
- **长文本中段注意力塌陷**：受制于长上下文注意力呈“首尾强、中段弱”（[`Lost in the Middle`](https://arxiv.org/abs/2307.03172)）的分布特征，夹杂在万字手册中段的领域红线极易在多轮工具调用后被模型选择性遗忘。

### 空间维度渐进披露（Progressive Disclosure）的核心思想

要打破“写全了看漏、写简了不够”的两难悖论，核心解法是借鉴人机交互工程中的**渐进披露（`Progressive Disclosure`）**架构——在单次会话的上下文空间维度上，对工程约束实施**三级按需分级加载**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 440, "nodeSpacing": 18, "rankSpacing": 40, "padding": 12}}}%%
flowchart LR
    L0["L0 常驻轻量路由层<br/>根目录 AGENTS.md (经验预算 ~120行)<br/>仅含触发条件表与全局完成门禁"] ==>|"按路径自动注入<br/>或按域触发读取"| L1["L1 按需领域事实源层<br/>.agents/rules/*.md<br/>命中即完整现读 · 未命中零开销"]
    L1 ==>|"到达特定作业节点<br/>懒加载挂载"| L2["L2 专项作业与记忆层<br/>.agents/skills/ & openspec/<br/>按任务阶段靶向加载"]

    classDef c0 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c1 fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    class L0 c0;
    class L1 c1;
    class L2 c2;
```

通过这一分层，整个仓库可以沉淀数万字极其严密的工业级细则，但任何一次具体编码会话实际装入上下文窗口的，永远只有**百行顶层路由表 + 本次改动直接命中的那`1~3`份高相关领域规范**，上下文信噪比与遵循准确率同步跃升。

## 轻量路由总纲与分领域唯一事实源架构

![AGENTS.md百行轻量触发路由表精准分诊唤醒.agents/rules分领域唯一事实源的拓扑架构](https://johng.cn/assets/images/image-1-26863855def87cac64f7fc5994c754a3.webp)

### 顶层AGENTS.md瘦身铁律：只保留分诊路由与完成门禁

在渐进式架构下，根目录`AGENTS.md`的角色从“无所不包的百科全书”彻底转型为**“高敏锐度的门诊分诊台”**。为了确保它在任何会话启动时只消耗极微小的`Token`预算，编写顶层`AGENTS.md`应严守“三写三不写”瘦身铁律：

- **只写三件事**：① 极简仓库目录边界与编码前四大行为基线；② **“变更触发条件 → 对应`.agents/rules/*.md`路径”的强制路由映射表**；③ 任务宣告完成前必过的编译、静态检查、测试与自审硬门禁。
- **绝不写三件事**：① 不写任何单一技术领域的长篇代码正反示例；② 不写特定业务模块的功能需求描述；③ 不粘贴容易过期的底层长串命令行参数（统一指向语义化`make`目标）。

以本专栏全栈样本仓库为例，一份控制在百行左右的顶层`AGENTS.md`精简骨架及路由映射表如下：

```markdown
# Project Engineering Guide

## Core Behavior Baseline
- 遇到边界不清先暴露假设与选项，禁止盲猜动工；优先最简直观实现，做手术刀式精准修改。
- 严禁手改 L2 只读生成区与已合入历史迁移 SQL；常规业务期严禁擅改 L1 治理文件。

## Domain Rules Routing (Fresh Read Before Editing)
- 架构/依赖边界/模块降级 -> `.agents/rules/architecture.md`
- `apps/backend/api/**` -> `.agents/rules/api-contract.md`
- `apps/backend/internal/**`、`apps/backend/pkg/**` -> `.agents/rules/backend-go.md`
- `apps/backend/manifest/sql/*.sql` -> `.agents/rules/database-sql.md`
- `apps/frontend/**` -> `.agents/rules/frontend-ui.md`
- `hack/tests/**`、`*_test.go` -> `.agents/rules/testing.md`
- `docs/**` -> `.agents/rules/docs-format.md`

## Mandatory Completion Gates
- 变更前执行 `make setup`（如未初始化）；交付前必过 `make build && make lint && make test.unit`（跨端/UI 变更叠加 `make test.e2e`）及本地 `auto-reviewer`。
```

将各领域触发边界整理为规范表，便可实现全栈变更域的无死角覆盖：

| 领域规则唯一事实源（`SSOT`） | 强制触发条件（以本专栏全栈样本路径为例，命中任一即在动工前读取） |
| :--- | :--- |
| `.agents/rules/architecture.md` | 新增或拆分模块、调整目录包依赖、设计跨模块横向联动或动态启停降级 |
| `.agents/rules/api-contract.md` | 新增或修改`apps/backend/api/**`公开接口`DTO`、错误码、时间契约或权限标签 |
| `.agents/rules/backend-go.md` | 修改`apps/backend/internal/**`或`apps/backend/pkg/**`后端服务逻辑、缓存、并发与日志 |
| `.agents/rules/database-sql.md` | 新增`apps/backend/manifest/sql/*.sql`迁移脚本、调整表结构索引或使用数据层派生对象 |
| `.agents/rules/frontend-ui.md` | 修改`apps/frontend/**`页面组件、状态交互、表单校验或列表布局样式 |
| `.agents/rules/testing.md` | 编写或修改后端单元测试、前端`Vitest`单测、接口桩或`hack/tests/e2e/**`端到端用例 |
| `.agents/rules/docs-format.md` | 新增或修订`docs/**`产品手册、架构说明及版本发布记录等`Markdown`文档 |

### 分领域唯一事实源（SSOT）的正交切分原则

路由表指向的`.agents/rules/`内部各文件，必须严格遵循**正交唯一事实源（`Single Source of Truth`，简称`SSOT`）**原则组织：

1. **按架构职责与文件边界正交归口**：每一条具体规范在全仓有且仅有一个归属文件。例如软删除与`DO`查询约束只写在`database-sql.md`，绝不在`backend-go.md`和`api-contract.md`里重复抄写半截，从源头消灭“改了一处忘改另一处”的规则分叉；
2. **单文件保持高密度可执行条款**：每份领域规则控制在`80~200`行以内，直接用清晰的祈使句与极简正反代码对照表达硬性契约，剔除一切空洞的理论说教。

## 防漏读执行门禁与多工具同源兼容设计

![强制现读禁凭记忆替代与未命中领域显式无影响记录的双重防偷懒门禁及多AI客户端薄转发同源兼容](https://johng.cn/assets/images/image-2-f6f2e88ff35988715a25debe16c4904e.webp)

### 从防偷懒软协议到原生确定性路径注入的硬化防线

仅仅把文件拆开并列出一张路由表还不够——大模型在长会话中为了节省工具调用步数，常会出现两种隐蔽的“偷懒跳过”行为：一是觉得十轮对话前似乎读过某份规则（实际早已被上下文自动摘要压缩得面目全非），于是凭残缺印象直接盲写；二是对潜在关联领域不做核对就直接略过。

为此，团队先在顶层`AGENTS.md`中立下两道**认知防漏读协议（软护栏）**：

- **命中领域强制每次现读（`Fresh Read Only`）**：凡本次设计、编码或审查触及某触发条件，要求模型调用文件读取工具**当场完整读取**对应的`.agents/rules/*.md`原文，严禁凭历史记忆或压缩摘要替代；
- **未命中领域显式记录“无影响判断”**：在规格设计与交付自审检查单中，要求对核心治理域逐项勾选并留存一句客观无影响依据，把“静默跳过”变为“显式声明”。

但正如前文所反复强调的，写在`Markdown`里的指令本质上仍属于**概率性软引导**——在长对话触发上下文压缩后，模型依然可能漏读。要真正把按需触发硬化为高可靠防线，还必须叠加三项确定性工程抓手：① 优先利用各客户端**原生的路径通配符（`Glob`）自动注入**与子目录嵌套`AGENTS.md`，由宿主`Harness`在读写匹配文件时自动塞入上下文，不再纯赌模型自觉；② 在支持代理生命周期钩子（如`PreToolUse` / `PostToolUse`）的环境中挂载路径级拦截提醒；③ 在交付自审（`auto-reviewer`）与远端`CI Review`中**基于真实`git diff`文件路径列表反查必检规则域**，而非轻信`Agent`自己的口头“无影响”声明。

### 主流AI Coding工具规则加载机制与跨平台同源兼容架构

在真实企业研发团队中，不同工程师可能分别使用`Claude Code`、`Cursor`、`GitHub Copilot`、`OpenAI Codex`等不同品牌的`AI`工具。需要清醒认识的一个技术事实是：**`.agents/rules/`是团队约定的工具中立内容仓库，并非所有客户端的原生自动发现目录**，且各主流工具的条件路径注入语法各不相同：

| `AI Coding`客户端 | 顶层入口机制 | 原生确定性路径作用域注入语法 |
| :--- | :--- | :--- |
| **`AGENTS.md`开放生态 / `Codex`** | 根目录与子目录分层嵌套`AGENTS.md`（及`AGENTS.override.md`） | 依靠子目录就近嵌套（如`apps/backend/AGENTS.md`）按编辑目录自动加载 |
| **`Claude Code`** | 优先读取`CLAUDE.md`（存在时会跳过`AGENTS.md`；官方推荐在薄`CLAUDE.md`中用`@AGENTS.md`导入） | `.claude/rules/*.md`，顶部`YAML`头使用`paths:` glob 列表按需触发 |
| **`Cursor`** | 兼容`AGENTS.md`与`.cursor/rules/` | `.cursor/rules/*.mdc`（须为`.mdc`后缀），顶部`YAML`头使用`globs`、`alwaysApply`、`description` |
| **`GitHub Copilot`** | 根`.github/copilot-instructions.md`与嵌套`AGENTS.md` | `.github/instructions/*.instructions.md`，顶部`YAML`头使用`applyTo:` glob |

看清这张对照表后，就能规避一个流传甚广的工程陷阱——**不要用裸`Git`符号软链接把`.agents/rules/*.md`直接链到各客户端规则目录**！原因有二：其一，`Windows`环境下`Git`默认关闭`core.symlinks`，裸软链会被检出为无意义的纯文本路径文件；其二，各客户端需要互不相同的`YAML frontmatter`字段（`paths:` / `globs:` / `applyTo:`），不带对应头的裸软链根本无法激活路径自动注入。

真正跨平台、零分叉的多工具同源架构非常简单：**以`.agents/rules/*.md`作为纯正文唯一事实源（`SSOT`）**，根目录`CLAUDE.md`仅放一行`@AGENTS.md`确定性导入；对需要专属`frontmatter`的客户端规则路径，通过一条轻量同步命令（如`make sync-rules`）从`SSOT`自动生成带合法头部元数据的薄适配器文件，并在`CI`中以`make sync-rules && git diff --exit-code`锁死一致性——既享受各客户端原生确定性路径注入的高可靠性，又彻底守护全团队单一事实源永不分叉。

## 参考资料

- [AGENTS.md — Open format for guiding coding agents](https://agents.md/)
- [Lost in the Middle: How Language Models Use Long Contexts (arXiv 2307.03172)](https://arxiv.org/abs/2307.03172)
- [Effective context engineering for AI agents (Anthropic Engineering)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [Context Rot: How Increasing Input Tokens Impacts LLM Performance (Chroma Research)](https://www.trychroma.com/research/context-rot)
