---
title: "08 | 软件长期演进防失忆机制：全局基线规格库、迭代归档与定期高价值压缩治理"
url: "https://johng.cn/ai/engineering/long-term-spec-baseline-archive-and-compaction"
markdown_url: "https://johng.cn/ai/engineering/long-term-spec-baseline-archive-and-compaction.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI工程化设计与实践 / 二、编码前的Harness底座与规格驱动开发"
column: "专栏：AI工程化设计与实践"
published: "2026-12-29"
updated: "2026-12-29"
description: "单次迭代规格若不沉淀归档，多轮演进后新启动的Agent会话仍会因丢失全局业务契约而破坏既有逻辑；但只增不减堆砌历史文档又会引发严重上下文膨胀。详解双层规格分离存储、增量归档合流与定期高价值压缩的长期记忆治理闭环。"
keywords: ["AI工程化设计与实践", "工程长期记忆", "跨会话防失忆", "OpenSpec基线库", "双层规格架构", "全局现行基线", "增量规格合流", "迭代归档Archive", "规格高价值压缩", "Spec Compaction", "文档膨胀治理", "能力域建模", "架构决策沉淀", "上下文信噪比", "契约生命周期", "记忆保鲜机制"]
---

# 08 | 软件长期演进防失忆机制：全局基线规格库、迭代归档与定期高价值压缩治理

## 跨周期演进的失忆与膨胀困局

![多轮迭代中源码注释缺失架构意图导致的无状态失忆与只增不减历史文档堆砌引发的信噪比崩塌双重困局](https://johng.cn/assets/images/image-f498d3ec2c7956d07c5c3f95ce66ad70.webp)

### 为什么单靠源码注释与传统Wiki留不住系统契约

单次需求通过探索、提案、设计与任务拆解高质量上线后，真正的长周期考验才刚刚开始：当项目持续演进半年、累计完成五六十轮功能变更后，今天新开启的一个`AI Agent`会话需要修改核心计费或资源队列模块时，**它如何精准知晓这个模块当前生效的全部业务契约与历史禁区**？

很多团队曾尝试用两种传统手段充当系统记忆，结果都在长周期实战中败下阵来：

- **指望“代码即文档”与零散源码注释**：源码只能忠实反映单点函数**“此刻是怎么写的（`What`）”**，却无法承载跨前后端的系统级状态机、当初否决某条捷径的架构考量（`Why Not`）以及跨模块隐式联动契约。当新会话只读到局部几个源文件时，极易为了满足眼前的局部诉求而误拆三个月前专门设计的安全降级护栏。
- **指望外部知识库或传统`PRD`文档仓**：脱离代码仓库独立存放的需求文档，天生缺少与代码合入绑定的同步更新门禁。通常迭代不到十轮，外部文档就已经落后于线上真实逻辑，反而变成误导人类新人与`Agent`的“过期假地图”。

### 只增不减的规格流水账如何演变为新的注意力负担

把规格文档随代码一起纳入[`Git`](https://git-scm.com/)版本管理后，另一个极易踩中的反面陷阱又会浮现——**只增不减的流水账式文档堆砌**。

试想一下：同一个“资源队列管理”模块先后经历了第`1`次初始化建表、第`12`次分页上限调整、第`27`次软删除改造和第`45`次超限告警扩展。如果每一次迭代仅仅在文档目录里新增一份独立的需求记录而不做合流提纯，那么当第`46`次迭代的`Agent`检索队列规格时，它会同时翻出四份彼此覆盖、甚至前后矛盾的历史提案草稿：第一份写着“物理删除队列记录”，第三份又写着“改为软删除并保留审计快照”。

这种碎片化的历史流水账不仅会急剧拉低上下文信噪比、成倍消耗检索`Token`，更会让模型在冲突文本的拉扯下产生严重的注意力混乱。因此，生产级工程的长期记忆底座必须同时攻克两道难题：**既要跨百次无状态会话永不失忆，又要历经多年演进绝不臃肿膨胀**。

## 双层规格库与交付归档合流机制

![OpenSpec全局现行能力基线与活跃迭代增量变更双层分离存储及交付收口归档合流闭环](https://johng.cn/assets/images/image-1-83c4b06eeb000bcaa18bad3fe288bb2a.webp)

### 全局现行基线与活跃变更双轨解耦的目录契约

为了从物理结构上消除“现行事实”与“历史过程”的混淆，[`OpenSpec`](https://github.com/Fission-AI/OpenSpec)在仓库内构建了一套**静态能力基线（`specs/`）与动态变更工作区（`changes/`）双轨分离**的存储架构：

| 记忆层目录 | 组织维度与生命周期 | 承载的核心信息 | `Agent`日常读取策略 |
| :--- | :--- | :--- | :--- |
| **`openspec/specs/<capability>/`**<br/>全局现行能力基线库 | **按业务能力域长期驻留**<br/>（如`resource-queue-management`、`alert-center`） | 系统当前线上预期生效的完整行为契约、核心边界条件与关键设计约束 | **首选设计意图索引**：新迭代探索与影响面评估时靶向读取关联能力域 |
| **`openspec/changes/<feature>/`**<br/>活跃迭代增量工作区 | **按单次变更创建，交付后移走**<br/>（未进`archive/`即代表在研） | 当次变更的`proposal.md`、`design.md`、增量`specs/`与实施进度`tasks.md` | **当次施工图**：仅在当前特性编码、断点续传与交付核验期间高频读取 |
| **`openspec/changes/archive/`**<br/>已完成历史变更归档区 | **按归档日期前缀封存**<br/>（如`2026-12-29-quota-alert/`） | 已完成并合入主干的历史提案与设计快照，供里程碑追溯复盘 | **默认检索屏蔽**：经`.ignore`隔离日常检索，仅里程碑考古时显式查阅 |

同时，团队必须明确**事实源层级（`Hierarchy of Truth`）**以防范**规格漂移（`Spec Drift`）**：**运行态源码与通过的自动化测试是系统此刻实际行为的终极物理真相，`openspec/specs/`是系统设计意图与行为契约的高信噪比索引**。当`Agent`在探索中发现源码实现与`openspec/specs/`存在冲突时，绝不可盲目迷信文档覆盖生产行为，必须先核查真实意图并触发双向对齐；此外，对于前文允许免建提案的轻量直改或线上紧急`Hotfix`，只要改变了对外可观察行为、默认值或错误码边界，必须在同`PR`（或事后补充`PR`）中通过`/opsx:sync`同步微调对应的`openspec/specs/<capability>/spec.md`，防止小修小补日积月累把基线腐蚀成“权威包装的过期假地图”。

### 交付收口归档合流与多人协作并发策略

双层记忆能够长期保持精准同步，关键在于交付与合入阶段的**校验收口与归档合流（`Archive & Merge`）闭环**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 20, "rankSpacing": 44, "padding": 12}}}%%
flowchart LR
    Gate["① 交付收口门禁<br/>openspec validate & /opsx:verify<br/>核验 tasks 全项 [x] 与代码一致"] ==> Merge["② 增量契约合流<br/>ADDED · MODIFIED · REMOVED<br/>与 RENAMED 刷新全局 specs/"]
    Merge ==> Seal["③ 时间戳封存归档<br/>openspec archive / /opsx:archive<br/>迁入 changes/archive/"]

    classDef c1 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    class Gate c1;
    class Merge c2;
    class Seal c3;
```

1. **交付前闭环校验**：收口前运行`openspec validate`与`/opsx:verify`，核查`tasks.md`全项勾选`[x]`、代码实现与增量规格一致，且`MODIFIED`/`REMOVED`/`RENAMED`均与现行基线`### Requirement:`标题精确匹配；
2. **结构化增量合流与封存**：执行`openspec archive <change-name>`（或`/opsx:archive`）时，增量规格按语义原地刷新`openspec/specs/<capability>/spec.md`——`ADDED`并入、`MODIFIED`替换旧条款、`REMOVED`彻底删除、`RENAMED`精准更名——随后原活跃目录自动加日期前缀迁入`changes/archive/`；
3. **受保护主干下的两种协作归档策略**：在启用主干分支保护的团队仓库中，可按并发密度择优落盘——**策略A（同`PR`原子归档，推荐中低并发团队）**：在特性`PR`合入主干前直接于同分支完成归档，代码、测试与全局基线原子合流，主干零漂移，偶发同域并发冲突走常规`rebase`化解；**策略B（合入后独立归档或定期`/opsx:bulk-archive`，适合高并发同域团队）**：特性`PR`仅合入代码与活跃变更，合入主干后立即由维护者或自动化工作流发起归档`PR`批量合流，并配`CI`告警监控超期未归档变更。

## 定期高价值压缩：让长期记忆历久弥新

![面向百次迭代演进的Spec Compaction定期高价值压缩触发信号、基线重写提纯法则与历史归档分级瘦身机制](https://johng.cn/assets/images/image-2-f4a90d856352efc378c30d208e4caca5.webp)

### 识别规格腐化信号与前置对账的基线重写提纯

即便有了归档时的语义合流，当一个核心业务域历经三四十次渐进式添砖加瓦后，单份全局`spec.md`依然可能因为局部补丁层层叠加而变得行文零碎、场景交叠。这就好比日志型存储引擎必须定期执行`Compaction`合并碎片一样，团队需要在`OpenSpec`原生能力之上建立**定期高价值压缩（`Spec Compaction`）**这一长效运维治理实践（属团队周期性工程治理流程，而非`OpenSpec`内置单条`CLI`指令）。

在日常维护中，一旦观测到以下三类信号中的任意一项，就应安排一次专项规格压缩迭代：

- 单一能力域`spec.md`篇幅超过`300~400`行，或内部同一业务实体散落着多段历史追加的零碎补充条款；
- 某业务模块刚完成一次架构重构或职责拆分，原有能力域划分已不能直观映射当前代码模块边界；
- `Agent`在探索阶段频繁对某能力域的边缘场景产生误读，说明条款表述存在歧义或隐含冲突。

执行基线重写提纯前，必须先做一轮**代码—规格对账审计（`Code-to-Spec Reconciliation`）**——对照现行源码与自动化测试核实每一条存量条款的真实性，严防在未对账状态下把过时错误“压缩得越发精炼难察”。确认基线与真实代码一致后，再遵循**“留现行契约、留核心否决理由、去历史演进废话”**三条铁律提纯：

| 规格内容类别 | 高价值压缩处理动作 | 典型改写对照示例 |
| :--- | :--- | :--- |
| **现行有效行为与边界** | **合并同类项，提纯为正交场景表或精简条款** | 将先后三次追加的告警渠道限制整合为一条清晰的能力契约与枚举边界 |
| **高价值架构约束与否决原因** | **浓缩保留能力域内的核心`Why`（防踩坑锚点）** | 保留*“因高频巡检写放大风险，告警去重状态存共享缓存而不落主库”* |
| **已被取代的过渡历史叙述** | **彻底删除，交给`Git`历史留存** | 删除*“早期版本曾采用同步直发，后于某次迭代重构为异步队列”*等叙事冗余 |

此外，对于**跨多个业务能力域的全局不可逆架构决策**（如全站鉴权体系选型、跨服务事件总线方案、分布式事务取舍），不应硬塞进某一个业务域的`openspec/specs/`中导致其他模块检索盲区，而应交由独立沉淀的轻量级架构决策记录（[`ADR`](https://adr.github.io/)，按不可变或`Superseded`状态演进）与`openspec/specs/`（承载单一业务能力域契约与局部取舍）分工协同。

### 检索隔离与历史归档分级瘦身：守护全仓信噪比

除了对`openspec/specs/`现行基线做重写提纯，`openspec/changes/archive/`下的历史变更归档目录若不加治理，哪怕只是近`60`天热窗口内累积的数十个归档文件夹，也会在`Agent`全仓关键字搜索（`grep` / `ripgrep`）时涌入大量过时的`proposal.md`与`design.md`片段干扰定位。

针对历史归档区的长效卫生治理，推荐采用**“即时检索屏蔽 + 滑动窗口清退”**双层策略：

1. **即时检索隔离（`.ignore` / `.rgignore`）**：在仓库根目录维护与`.gitignore`独立的`.ignore`（或`.rgignore`）文件，将`openspec/changes/archive/`列入默认检索忽略清单——既保留[`Git`](https://git-scm.com/)正常版本追踪，又让`ripgrep`及主流`AI Coding Agent`的默认全文搜索自动跳过历史归档，彻底消除热窗口内的检索污染（需要考古时再显式指定路径查阅）；
2. **滑动窗口保留与远期清退**：工作树仅保留最近`1~2`个大版本或近`60`天内的归档目录；对于已稳定运行、核心契约已合流进`openspec/specs/`的陈旧归档，按季度或大版本节点从工作树批量清理。需要考古时（若为`--depth=1`浅克隆则先补拉历史），直接借助`git log --stat --diff-filter=D -- openspec/changes/archive/`定位清理提交，并用`git show <commit>:openspec/changes/archive/<dir>/design.md`免切分支直读历史原文。

依靠“编码前规格收敛 + 交付归档与漂移同步 + 跨周期对账压缩与检索隔离”这套组合拳，无论生产系统演进多少年、跨越多少次`Agent`会话更替，代码仓库都能始终保有一颗清醒、精准且永不发福的“外置架构大脑”。

## 参考资料

- [OpenSpec: Spec-driven development workflow and archive specification](https://github.com/Fission-AI/OpenSpec)
- [Architectural Decision Records (ADR) — Official Community Resource](https://adr.github.io/)
- [Context Rot: How Increasing Input Tokens Impacts LLM Performance (Chroma Research)](https://www.trychroma.com/research/context-rot)
- [Effective context engineering for AI agents (Anthropic Engineering)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [Git Documentation — Viewing the Commit History](https://git-scm.com/book/en/v2/Git-Basics-Viewing-the-Commit-History)
