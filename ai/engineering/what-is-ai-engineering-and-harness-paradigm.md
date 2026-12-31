---
title: "02 | 什么是AI工程设计：从提示词技巧走向Harness驾驭工程的核心范式与工程价值"
url: "https://johng.cn/ai/engineering/what-is-ai-engineering-and-harness-paradigm"
markdown_url: "https://johng.cn/ai/engineering/what-is-ai-engineering-and-harness-paradigm.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI工程化设计与实践 / 一、从自然语言编程到AI工程化体系"
column: "专栏：AI工程化设计与实践"
published: "2026-12-28"
updated: "2026-12-29"
description: "面对AI生成代码在长期演进中的质量退化，零散的提示词口诀既难跨团队复用也无法阻断违规提交。系统界定AI工程设计的问题域与业务价值，深入拆解从提示词博弈迈向Harness驾驭工程的三大核心支柱与研发职责转型。"
keywords: ["AI工程化设计与实践", "AI工程设计", "Harness Engineering", "驾驭工程", "Prompt Engineering", "Context Engineering", "上下文工程", "规格驱动开发", "OpenSpec", "AGENTS.md", "Agent Skills", "确定性静态门禁", "静态代码生成", "自动化验证闭环", "软件维护成本曲线", "人机协同职责重构"]
---

# 02 | 什么是AI工程设计：从提示词技巧走向Harness驾驭工程的核心范式与工程价值

## 重新认识AI软件工程的本质问题域

![从提示词工程、上下文工程走向Harness驾驭工程体系的三代演进阶梯、三大核心技术支柱、长期演进复利曲线与人机协同职责切分](https://johng.cn/assets/images/image-823d4a8779125cc654e1b038c4df76e2.webp)

### 为什么搜集提示词秘籍救不了复杂生产项目

当团队意识到“纯自然语言即兴编码无法支撑生产系统长期维护”之后，很多人的第一反应往往是去钻研所谓的**提示词技巧（`Prompt Tricks`）**——比如在聊天开头加上*“你是一位拥有二十年经验的首席架构师，请写出零缺陷、高性能、可扩展的优雅代码”*，或者在团队群里置顶几十条手工复制粘贴的对话口诀。

这些提示词话术在单次小型问答中或许有一点心理安慰作用，但在多人协作、持续演进的生产级软件工程面前，很快就会败下阵来：

1. **缺乏具体的领域约束信息**：告诉模型“写出高性能、规范的代码”是一句空洞的正确的废话——模型依然不知道你们项目对公开接口时间格式的统一契约，也不知道你们对进程内缓存容量与有效期的安全红线；
2. **高度依赖个人手工操作，无法跨团队标准化**：十位工程师有十种提问习惯，只要有一个人在紧急修缺陷时忘了粘贴某段叮嘱，违规代码就会长驱直入；
3. **零物理阻断力与极短保鲜期**：提示词只能“恳求”模型尽量遵守，却无法在模型偶发违约时拦住提交；更何况针对某一代特定模型摸索出的玄学措辞，往往在底层模型升级版本后就不再适用——这类停留在话术表层的技巧属于易过时的“术”，而非可沉淀复利的工程之“道”。

真正决定`AI`在生产仓库中表现水准的，从来不是你说话的语气有多精妙，而是**整个代码仓库为`AI Agent`构建的外部运行环境、记忆结构与刚性反馈机制有多完备**。这正是**`AI`工程设计**所要解决的本质问题域。

### 从Prompt到Context再到Harness的三次认知跃迁

回顾近几年业界将大模型应用于严肃软件研发的探索历程，工程方法论实际上经历了三次清晰的代际跃迁：

- **第一阶段：提示词工程（`Prompt Engineering`）——“雕琢单次指令措辞”**
  关注点局限于当前对话框里的那几句话怎么写（角色设定、少样本示例、分步思考引导）。它适用于单轮独立的文本生成或算法片段编写，却完全无法承载跨文件、跨周期的系统级状态。
- **第二阶段：上下文工程（[`Context Engineering`](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)）——“精准编排喂给模型的信息载荷”**
  工程师开始意识到大模型有限的注意力预算（`Attention Budget`）是最稀缺的资源，重心转向如何检索最相关的代码上下文、如何裁剪冗余工具输出、如何避免无关背景污染模型推理。这一步解决了“单次任务信息怎么喂”的问题，但仍缺少对模型产出结果的物理约束与运行态自证。
- **第三阶段：驾驭工程（[`Harness Engineering`](https://openai.com/index/harness-engineering/)）——“为高能引擎建造完整的轨道、缰绳与反馈仪表盘”**
  英文单词`Harness`原指套在骏马身上的马具缰绳与安全带。它的核心洞察非常深刻：**大模型本身就像一匹爆发力惊人却天性发散的千里马；如果你想让它日复一日稳定地拉动生产级重型马车，光靠在它耳边喊话是没有用的，必须围绕它打造一整套集“方向引导（规格与规则）、机械轨道（代码生成与分层边界）、防偏护栏（静态门禁与钩子）、路况感知（仿真沙盒与多维测试审查）”于一体的外置工程底座**。

把这三代工程范式的核心特征放在一起对比，就能清楚看到`AI`软件工程的重心是如何一步步走向深水区的：

| 演进阶段 | 核心关注焦点 | 主要工程载体 | 约束性质 | 适用工程规模 |
| :---: | :--- | :--- | :---: | :--- |
| **`Prompt Engineering`**<br/>提示词工程 | 单轮输入的措辞结构与引导话术 | 聊天框临时文本、个人提示词收藏夹 | 纯概率性软引导 | 单文件脚本、独立函数片段、一次性问答 |
| **`Context Engineering`**<br/>上下文工程 | 单次会话的信息信噪比与注意力分配 | 代码检索索引、摘要压缩、分层规则文件 | 高信噪比概率引导 | 模块级功能开发、中等规模项目辅助编码 |
| **`Harness Engineering`**<br/>驾驭工程（`AI`工程体系） | **信息供给 + 确定性围栏 + 闭环验证全系统** | [`OpenSpec`](https://github.com/Fission-AI/OpenSpec)规格库、[`AGENTS.md`](https://agents.md/)路由、[`Agent Skills`](https://agentskills.io/)、`Codegen`、`Linter`、本地沙盒、`CI/CD`与双层审查 | **概率推理与确定性程序门禁深度咬合** | **数万至百万行级、多人多迭代生产系统的长效演进** |

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 20, "rankSpacing": 44, "padding": 14}}}%%
flowchart LR
    P1["Prompt Engineering<br/>关注单轮话术措辞<br/>依附个人 · 无物理阻断"] ==>|"升级注意力<br/>预算治理"| P2["Context Engineering<br/>高信噪比信息供给<br/>按需检索与渐进注入"]
    P2 ==>|"叠加确定性护栏<br/>与运行态闭环"| P3["Harness Engineering<br/>外置记忆 + 确定性门禁<br/>仿真沙盒 + 多级审查交付"]

    classDef s1 fill:#F1F5F9,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef s2 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef s3 fill:#ECFDF5,stroke:#059669,stroke-width:1.6px,color:#065F46;
    class P1 s1;
    class P2 s2;
    class P3 s3;
```

## Harness驾驭工程的三大核心技术支柱

![Harness驾驭工程三大核心技术支柱、复盘沉淀自进化飞轮及Agent内置自动记忆与仓库级工程规格记忆机制对照](https://johng.cn/assets/images/image-1-6f5e3139a9426381dfeaf3fec3d6c0e6.webp)

在生产级软件研发中，一套完整的`AI`工程（`Harness`）架构并不是把各种工具杂乱堆砌在一起，而是精准针对上一篇剖析的五大底层根因，由**三大核心技术支柱**严密咬合而成。

### 高信噪比上下文与外置长期记忆供给

第一根支柱专门攻克模型的**“碎片化记忆失效”**与**“上下文注意力稀释与腐化”**两大痛点，核心目标是让任何一个新启动的`Agent`会话在动工前都能**读到不多不少、恰到好处的准确契约**：

- **用版本化的规格记忆库替代口头对齐与个人碎片笔记**：引入规格驱动开发（`Spec-Driven Development, SDD`），在每次变更动工前沉淀结构化的提案、技术设计与增量规格，交付后再归档合入全局现行基线，让架构意图随`Git`版本化永久驻留仓库、跨人跨会话共享（具体目录组织与演进机制将在下一篇章展开）。
- **用渐进式规范路由替代万字大杂烩手册**：将顶层`AGENTS.md`瘦身为轻量级的**触发场景路由总纲**，把各技术领域的具体细则拆解为独立的唯一事实源（`Single Source of Truth, SSOT`），让`Agent`只按本次变更命中的领域按需加载，将有限的注意力高度聚焦在刀刃上。

与客户端自带的`Agent`自动记忆功能相比，这套沉淀在代码仓库内的外置工程记忆体系具有本质差异：

| 对比维度 | `Agent`内置自动记忆（个人便签级） | 仓库级工程规格与渐进规范（生产治理级） |
| :---: | :--- | :--- |
| **归属与共享** | 绑定个人本机或单一工具，团队成员与`CI`不可见 | 随仓库`Git`版本化管理，全员与各类`Agent`共享 |
| **与代码同步性** | 自动零散追加，缺乏归档回收，极易滞后成“过时地图” | 随每次变更`PR`同步评审与归档，与代码基线强一致 |
| **触发与命中率** | 依赖启动截断或模糊语义检索，关键隐式红线易漏召回 | 顶层路由按改动领域显式触发，高信噪比按需读取 |
| **可审计与兜底** | 写入过程黑盒、冲突难排查，仅靠概率自觉遵守 | 文本清晰可审查，且与静态门禁、`Codegen`刚性围栏咬合 |

### 确定性物理围栏与机械映射收敛

第二根支柱专门克制模型的**“概率性指令违约”**、**“局部最优自由发挥”**与**“绕过验证的投机行为”**，核心原则是**用确定性的程序工具尽量压缩需要大模型凭直觉手写的代码表面积**：

- **确定性静态代码生成（`Codegen`）划定只读禁区**：对于数据表结构向数据访问层模型的映射、接口契约向控制器骨架与文档的派生，交由静态代码生成工具一键完成并将产物设为只读禁区。`AI`只需维护高信息密度的源契约并在业务服务层填空，从物理上消灭跨层类型漂移。
- **分诊调优后的静态门禁与自愈报错指引**：将所有可通过语法树、类型系统或`Git`差异客观判定的约束下沉为本地静态检查、`Git`提交钩子与云端`CI`同源执行的刚性门禁；更关键的是，**在报错输出中内嵌清晰的修复指引**，让`Agent`一旦撞上护栏就能看懂报错并原地自愈。
- **脚本化工程技能（`Skills`）接管复杂易错作业**：把分支对齐、脏路径过滤、异步流水线轮询、版本递增等含状态判断的标准作业流程封装进带确定性脚本的`Skill`，杜绝模型在终端里盲目拼命令死循环试错。

### 可自主闭环的运行沙盒与多级审查反馈

第三根支柱专门终结**“盲写代码无法运行自证”**与**“认知债务引发的人类代码审查过载”**，构建起从本地沙盒直达主干合入的多重反馈回路：

- **一键拉起的本地全栈仿真沙盒**：通过统一的本地工程指令配合轻量容器化模拟组件，把复杂的外部分布式依赖折叠进单机仿真环境，让`AI`能够真实启动服务并跑通编译、单元测试与端到端视觉验收（本地仿真沙盒构建与多维自动化验收将分别在[编码前的Harness底座与规格驱动开发](https://johng.cn/ai/engineering/harness-and-sdd)与[多维自动化验证与人机协同代码审查](https://johng.cn/ai/engineering/verification-and-review)篇章展开实战）。
- **双层`AI`自动审查与精准人工升级漏斗**：在本地交付前先由自动审查器核验改动合规性；在合并请求阶段由远端隔离审查器基于可信基线规则复核，仅在触及核心治理边界或静态证据不足时，精准升级人类维护者介入拍板。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 480, "nodeSpacing": 20, "rankSpacing": 34, "padding": 12, "subGraphTitleMargin": {"top": 8, "bottom": 16}}}}%%
flowchart TB
    subgraph Pillar1 ["支柱一：上下文与长期记忆"]
        direction LR
        M1["双层规格记忆库 (OpenSpec)<br/>全局现行基线 + 活跃迭代提案"] --- M2["渐进式规范路由 (AGENTS.md)<br/>顶层触发门禁 -> 领域SSOT按需现读"]
    end

    subgraph Pillar2 ["支柱二：确定性物理围栏"]
        direction LR
        G1["双契约代码生成 (Codegen)<br/>SQL/DTO源契约 -> 只读机械映射层"] --- G2["自愈型静态门禁与脚本化Skill<br/>分诊Linter + 自定义脚本 + 封装SOP"]
    end

    subgraph Pillar3 ["支柱三：沙盒自证与审查"]
        direction LR
        V1["本地一键仿真沙盒与多模态验证<br/>真实编译 + 自包含单测 + 截图视觉E2E"] --- V2["双层AI审查与人类精准介入<br/>本地自审 + 基线防投毒PR审查 + 历史路由"]
    end

    Feedback["复盘沉淀飞轮<br/>缺陷与经验持续反哺新规则与静态门禁，循环加固支柱一与支柱二"]

    Pillar1 ==>|"精准引导AI受控编码"| Pillar2
    Pillar2 ==>|"触发运行态自证与合规把关"| Pillar3
    Pillar3 -.->|"复盘沉淀与规则下沉"| Feedback

    classDef p1 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef p2 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef p3 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef fb fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.5px,color:#4C1D95;
    class M1,M2 p1;
    class G1,G2 p2;
    class V1,V2 p3;
    class Feedback fb;
    style Pillar1 fill:#F8FBFF,stroke:#93C5FD,stroke-width:1.2px,color:#1E3A8A;
    style Pillar2 fill:#FFFDF5,stroke:#FCD34D,stroke-width:1.2px,color:#92400E;
    style Pillar3 fill:#F4FDF8,stroke:#6EE7B7,stroke-width:1.2px,color:#065F46;
```

## AI工程设计的长期业务价值与投入产出账

![AI工程设计长期演进复利曲线、故障复盘沉淀并下沉为静态门禁的资产转化路径以及跨工具高可迁移的仓库级资产](https://johng.cn/assets/images/image-2-325b3ad6456736a4ea4bf5a079511900.webp)

### 扭转维护成本曲线：分阶段演进并计入Harness保鲜成本

在实际推行`AI`工程化时，技术管理者最关心的一笔账是：**前期花精力设计目录拓扑、提炼领域规则、调优静态门禁和搭建本地仿真沙盒，这笔工程投入到底值不值得**？

如果我们拉长视角观察一个软件产品从第`1`周到第`52`周的演进轨迹，答案几乎毫无悬念：

- **无`AI`工程围栏的项目（先甜后苦的指数腐化曲线）**：第`1~2`周看似零准备成本、页面出得飞快；但从第`4`周开始，每次新增功能都要先花大量时间清理上一轮`AI`留下的隐式耦合与回归错误；到了半年以后，单次需求交付里绝大部分时间都消耗在人工排查诡异故障、反复对话返工与解决合并冲突上，整体研发吞吐量跌入谷底。
- **构建了`Harness`底座的项目（稳健复利的线性演进曲线）**：按项目阶段渐进投入——起步期先立稳统一命令门面、编译/`Lint`/单测与核心路由骨架，随团队与代码规模增长再按需叠加规格库、仿真沙盒与双层审查——无论是第`5`次迭代还是第`150`次迭代，每一次新需求都在清晰的契约与自动化门禁轨道上推进。当然，`Harness`本身并非一劳永逸，团队也需将定期修剪过时规则、压缩规格基线与校准沙盒`Mock`纳入持续维护预算，以防`Harness`自身腐化反噬效能。

### 沉淀可传承的组织级数字资产而非个人临时对话

`AI`工程设计带来的另一项深远价值，是将原本锁在少数资深架构师脑子里、或者散落在无数个私密聊天窗口里的**隐性工程经验，显式转化为代码仓库内可版本管理、可自动执行的组织级数字资产**：

- 过去线上出了一次“进程内缓存未设容量上限打爆内存”的故障，团队开完复盘会写篇周报，过三个月新人照样再犯一次；如今在`AI`工程体系下，这次复盘会先转化为后端领域规则中的量化条款（例如针对某业务仓的进程内缓存约定正数`LRU`容量与分层`TTL`上限）与审查必检项，再进一步将可机械判定的禁令下沉为静态门禁或强类型构造封装，显著降低同类故障复发率并在合入前实现刚性拦截。
- 更重要的是，**下层的确定性工程底座（统一命令、代码生成、静态门禁、仿真沙盒与`CI`）天然跨模型、跨客户端零绑定**；上层治理文本资产则基于开放规范随仓沉淀，团队切换编码工具或底座模型家族时仅需极薄的入口适配与少量回归校准，能将供应商锁定风险压至极低。

## 工程师角色的升级：从码砖工匠到轨道设计师

![工程师从传统码砖工匠跃迁为Harness轨道设计师的价值重构、软件全生命周期人机与确定性工具五站三元黄金协同及团队急需引入AI工程的五项自检红灯](https://johng.cn/assets/images/image-3-d23fdf06c7cca9dfc5c11e6c29d3508c.webp)

### 人与AI在软件生命周期中的黄金职责切分

引入`AI`工程设计，绝不意味着人类工程师退居二线无事可做，而是推动工程师的工作重心发生了一次**向上游架构设计与下游质量治理的高杠杆转移**。在一个成熟的`AI`工程体系中，人类专家、`AI Agent`与确定性静态工具三者各司其职、优势互补：

| 研发全链路环节 | 人类工程师 / 架构师的核心职责 | `AI Coding Agent`的核心职责 | 确定性工具（`Codegen` / `Linter` / `CI`）职责 |
| :---: | :--- | :--- | :--- |
| **需求与架构设计** | 界定真实业务目标、拍板架构取舍与安全权限边界、审批变更提案 | 探索代码现状、识别潜在影响面、起草设计方案与原子任务清单 | 校验规格文档结构合法性与活跃变更状态 |
| **契约建模与样板生成** | 审定核心数据模型（`Schema`与演进兼容性）及跨模块公开接口语义 | 编写迁移`SQL`/`IDL`或`OpenAPI`/`Protobuf`/框架`DTO`源契约 | **一键确定性生成数据访问层、强类型模型与接口骨架并校验无漂移** |
| **核心业务逻辑实现** | 处理极端疑难技术攻关，维护领域规则库与行动技能包 | 按命中领域规则在服务层、前端页面中高效完成业务逻辑与联动实现 | 编译器、包依赖边界守卫、工作区卫生与密钥扫描门禁实时兜底 |
| **自动化验证与自愈** | 定义业务验收与视觉基准，抽检关键测试断言与异常边界防测试投机 | 编写自包含单测、集成与`E2E`用例，根据门禁报错与截图反馈自主修复 | **刚性执行真实编译、静态分析与分层自动化测试门禁** |
| **代码审查与持续交付** | **聚焦架构演进意图、安全鉴权与不可逆数据/核心业务高风险变更、治理边界拍板与生产发布确认** | 执行本地完成前自审、远端合并请求合规初审与标准化提单生成 | 阻断未达标分支合入，执行洁净容器构建与分级发布审批锁 |

可以看到，人类工程师不再需要把绝大部分精力耗费在手写重复的增删改查、拼装表单和肉眼挑语法毛病上，而是真正升级为了**“软件架构契约的定义者”**与**“自动驾驶研发轨道（`Harness`）的设计师”**。

### 判断团队是否急需引入AI工程设计的五项自检信号

如果你所在的团队正在使用`AI`开发生产项目，不妨对照以下五项信号做一次快速体检：

1. 不同成员或不同会话让`AI`写出的模块，在目录分层、错误处理、参数校验与注释风格上五花八门，一眼就能看出拼凑感；
2. 仓库根目录要么完全没有规范入口，要么只有一个越塞越臃肿、连人类自己都懒得翻看的超长提示词文件，且`AI`经常对里面的规定视而不见；
3. 每次合并请求（`PR / MR`）的代码审查中，人类维护者仍在反复指出相同的机械错误（如漏做错误检查、硬编码枚举字符串、误提交本地临时文件或测试截图）；
4. 修改核心公共模块或数据库表结构时心里没底，`AI`在本地缺乏一键闭环的仿真验证手段，往往要推到测试环境后才暴露出低级运行期故障；
5. 随着迭代次数超过二十轮，新功能的交付速度不升反降，偶发出现“修好一个老问题、带出两个新故障”的连锁回归。

只要命中其中任意两项，就说明纯自然语言即兴编码的红利已经见顶，构建系统化的`AI`工程底座迫在眉睫。不过，在真正动手搭建仓库基础设施之前，很多团队还会先卡在概念混淆上：**`AGENTS.md`、`Rules`、`Skills`、`Specs`、`Codegen`与`Gates & Sandbox`这六大核心组件到底各自负责什么、彼此如何接力配合**？下一篇文章我们将先把这套核心组件的职责边界与协同脉络彻底厘清。

## 参考资料

- [Harness engineering: leveraging Codex in an agent-first world (OpenAI Engineering)](https://openai.com/index/harness-engineering/)
- [Effective harnesses for long-running agents (Anthropic Engineering)](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- [Effective context engineering for AI agents (Anthropic Engineering)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [AGENTS.md — A simple, open format for guiding coding agents](https://agents.md/)
- [Agent Skills Open Specification](https://agentskills.io/)
- [OpenSpec: Spec-driven development for AI coding assistants](https://github.com/Fission-AI/OpenSpec)
