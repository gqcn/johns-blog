---
title: "09 | 概率性规范与确定性门禁如何选型：Rules与静态分析工具的职责划分矩阵"
url: "https://johng.cn/ai/engineering/probabilistic-rules-vs-deterministic-static-gates"
markdown_url: "https://johng.cn/ai/engineering/probabilistic-rules-vs-deterministic-static-gates.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI工程化设计与实践 / 三、渐进式AI规范体系与静态工具协同治理"
column: "专栏：AI工程化设计与实践"
published: "2026-12-29"
updated: "2026-12-29"
description: "将代码格式、未检查错误或目录命名等机械规则塞进自然语言提示词管束，既白白消耗上下文Token又无法杜绝模型偶发漏检。深入剖析概率性Rules与确定性静态工具的能力边界，给出四维对比与可直接套用的四层工程约束分流矩阵。"
keywords: ["AI工程化设计与实践", "AI编码规范", "Rules与静态工具", "概率性遵循", "确定性质量门禁", "静态代码分析", "Linter选型", "类型系统约束", "AST语法树检查", "自定义校验脚本", "Token成本优化", "职责划分矩阵", "架构语义规范", "反模式规避", "golangci-lint", "TypeScript类型检查"]
---

# 09 | 概率性规范与确定性门禁如何选型：Rules与静态分析工具的职责划分矩阵

## 概率性遵循与确定性阻断的鸿沟

![大模型多规则叠加下的概率性遵循衰减效应与编译器和静态门禁100%确定性零Token阻断对比](https://johng.cn/assets/images/image-d8ca641eaf086ac7afe32f2762ebc0f6.webp)

### 多规则叠加下的概率乘法衰减定律

不少团队在搭建`AI`工程规范之初，最容易陷入一种“万物皆写提示词”的惯性：代码缩进用空格还是制表符写进`Rules`，不允许忽略函数返回的`error`写进`Rules`，导入包分组排序写进`Rules`，数据库脚本三位序号命名也写进`Rules`。单独拿某一条规则在简单对话中测试时，前沿大模型似乎每次都能乖乖照做，于是团队误以为自然语言规范已经足够可靠。

然而，一旦放到真实生产级代码库的复杂变更中，多规则叠加的**联合违约放大效应**就会无情显现：即便按理想化的独立概率估算（真实长上下文中注意力竞争往往使衰减更剧烈），假设大模型对单条自然语言细则的遵循率高达`97%`，当一次全栈需求同时叠加`30`条平铺的格式与语法细则、跨越十余个文件修改时，全部细则一次零违约的联合概率也会骤降至`0.97^30 ≈ 40.1%`。只要存在哪怕`3%`的概率波动，在高频并行提交的工程节奏下，漏检查的错误返回值、越界导入的内部包或命名失序的脚本就必然会混入主干。

### 软性文本规范与刚性程序门禁的四维能力对照

之所以要将**自然语言规范（`Rules`）**与**确定性静态工具（编译器、类型系统、`Linter`及自定义校验脚本）**严格区分，是因为两者在底层工程属性上完全互补：

| 评估维度 | 自然语言规范（`Rules`） | 确定性静态工具（`Static Gates`） | 工程选型启示 |
| :---: | :--- | :--- | :--- |
| **执行确定性** | **概率性软引导**（受上下文长度与注意力干扰） | **`100%`刚性物理阻断**（违规即返回非零退出码） | 红线底线绝不能单赌模型自觉 |
| **`Token`开销** | **常驻或按需占用上下文预算** | **平时零`Token`消耗**（仅违规时向终端输出报错） | 下沉到工具每多一条，上下文就清净一分 |
| **语义表达上限** | **极高**（可表达业务意图、抽象时机与架构权衡） | **局限于语法树、类型签名与文件拓扑结构** | 工具看不懂业务耦合与过度设计 |
| **跨会话一致性** | 随模型版本升级或提示词微调可能漂移 | 本地开发、提交钩子与远端流水线字节级一致 | 机械事实校验必须沉淀为可执行代码 |

由此可以提炼出`AI`规范治理的第一铁律：**凡是能由确定性程序客观判定对错的工程约束，一律下沉至静态工具拦截，绝不占用大模型宝贵的注意力预算；只把必须依赖语义理解与架构权衡的高阶准则留给`Rules`**。

## 四维权衡与四层工程约束分流矩阵

![编译器类型系统、分诊Linter、自定义守卫脚本与领域语义Rules四层工程约束分流矩阵](https://johng.cn/assets/images/image-1-ef0c3526897e852c2e132ac74f0b88c0.webp)

### 以客观可编程判定为分水岭的分流标尺

当团队新增一条工程约束时，只需先后追问三个问题即可在十秒内定准归属：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 16, "rankSpacing": 34, "padding": 10}}}%%
flowchart TD
    RuleIn["待落地的团队工程约束"] --> Q1{{"① 能否靠类型签名或编译器<br/>在编译期直接锁死？"}}
    Q1 -->|"能"| L1["第一层：编译器与强类型系统<br/>strict类型 · 强类型枚举 · 显式构造签名"]
    Q1 -->|"否"| Q2{{"② 能否靠格式化器、AST静态规则<br/>或仓库CLI/守卫脚本客观判定？"}}
    Q2 -->|"生态原生能力"| L2["第二层：格式化器与成熟分析器<br/>gofmt/Prettier · golangci-lint · ESLint · gitleaks"]
    Q2 -->|"仓库定制与契约漂移"| L3["第三层：仓库强类型CLI与守卫<br/>appctl守卫 · 迁移门禁 · make gen漂移校验"]
    Q2 -->|"否，依赖业务与架构语义"| L4["第四层：分领域 AI Rules<br/>模块职责边界 · 批量防N+1 · 动态降级契约"]

    classDef inNode fill:#F1F5F9,stroke:#475569,stroke-width:1.5px,color:#0F172A;
    classDef qNode fill:#FFFBEB,stroke:#D97706,stroke-width:1.4px,color:#0F172A;
    classDef detNode fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    classDef ruleNode fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    class RuleIn inNode;
    class Q1,Q2 qNode;
    class L1,L2,L3 detNode;
    class L4 ruleNode;
```

### 生产级全栈工程四层约束落点对照矩阵

衔接前文确立的三层工具选型准则（生态原生能力优先 → 极薄胶水 → 强类型仓库`CLI`），全栈工程各类高频研发约束的标准落点如下：

| 约束承载层级 | 代表工具与载体 | 应当归入本层的典型工程约束 | 为何不放进其他层 |
| :--- | :--- | :--- | :--- |
| **① 编译器与类型门禁** | `Go`编译器、[`TypeScript`](https://www.typescriptlang.org/)（`strict: true`、`noUncheckedIndexedAccess`） | 拦截隐式`any`与空值越界、强类型领域枚举替代裸字符串、服务层构造函数显式依赖参数签名 | 编译期毫秒级拦截，连运行静态扫描脚本都无需等待 |
| **② 格式化器与成熟静态分析器** | 自动格式化器（`gofmt` / [`Prettier`](https://prettier.io/)）；诊断分析器（[`golangci-lint`](https://github.com/golangci/golangci-lint)、[`ESLint`](https://eslint.org/)、[`gitleaks`](https://github.com/gitleaks/gitleaks)） | 排版缩进由格式化器静默自动修复（零`Agent`介入）；诊断器锁死显式`any`逃逸（`@typescript-eslint/no-explicit-any`）、未检查`error`、句柄泄漏、全栈包依赖边界（`depguard` / `no-restricted-imports`）与硬编码密钥 | 复用成熟`AST`与安全引擎，零自研脚本维护成本 |
| **③ 仓库强类型`CLI`与守卫脚本** | `hack/tools/appctl`子命令、`hack/scripts/*.sh`及`make gen && git diff --exit-code` | 目录包命名守卫（`appctl check boundary`）、工作区卫生双模式拦截、`L2`生成产物漂移检测，以及项目特异约束（如采用裸`SQL`演进仓时的历史脚本不可变与顺延守卫） | 与本项目目录约定、生成管线及[`Git`](https://git-scm.com/)基线强绑定，通用`Linter`未内置 |
| **④ 分领域`AI Rules`** | `.agents/rules/*.md`唯一事实源 | 何时值得抽离公共抽象、列表接口如何做批量投影防`N+1`、部署裁剪与运行期故障降级的交互契约 | 高度依赖业务上下文与设计意图权衡，纯语法树无法机械判定 |

把前三层确定性防线立稳后，原本臃肿不堪的提示词手册立刻可以大幅削减机械琐碎条款，只留下高含金量的架构与领域设计准则。

## 规避两类典型错配与边界治理原则

![规避把提示词当弱编译器与用脆弱正则强行卡架构判断两类错配反模式及协同互补原则](https://johng.cn/assets/images/image-2-0cf3ef202bc9e5fb05fa3b7f4d00f688.webp)

### 反模式一：把自然语言提示词当成“弱编译器”使唤

在规范审查中最常见的第一种错配，是在`.agents/rules/`里连篇累牍地描写代码每行不超过多少字符、花括号怎么换行、不用到的局部变量必须删掉。这类条款对大模型而言纯粹是**高消耗、低收益的上下文噪音**：一方面，自动格式化器（如`gofmt`或`Prettier`）属于**零`Agent`介入的自动修复层**，通过`make fmt`或保存钩子即可在十毫秒内自动规范排版，根本无需劳烦百亿参数的大模型逐个`Token`对齐空格；另一方面，这类细碎教条越多，真正关乎系统生死的幂等性、事务边界与权限隔离条款被模型漏读的概率就越高。

### 反模式二：用脆弱的文本正则强卡需语义权衡的架构设计

走向另一个极端的第二种错配，是试图用粗糙的字符串正则脚本去硬卡本需要架构语义判断的软性边界。例如：为了防止`N+1`循环查库，有人写了一个简单正则脚本，只要扫描到`for`关键字后面出现`Service`或`Dao`字样就一律报错阻断。结果遇到合法的低频初始化批处理或内存字典遍历调用时频频误报，`AI Agent`为了绕过死板的正则匹配，反而把原本直观的`for`循环拆成晦涩难懂的递归或无意义包装函数，严重劣化了代码可读性。

需要指出的是，在“脆弱正则”与“纯自然语言`Rules`”之间，还存在一层极高性价比的中间武器——**基于`AST`或语义的声明式自定义规则**（如`golangci-lint`的`forbidigo`与`depguard`、`ESLint`的`no-restricted-syntax`、`go/analysis`或`Semgrep`）。像禁用裸`g.Map`、禁止业务包直接读取全局环境变量或禁止隐式全局单例，都能在`AST`层零误报地确定性拦截，既不脆弱也无需退回概率性`Rules`。

因此，正确的工程姿态是让**`Rules`的事前语义引导**与**多层确定性门禁的事后刚性兜底**各安其位、协同闭环：

1. **优先评估`AST`/语义规则表达力**：凡能通过`depguard`、`forbidigo`、`ESLint` `AST`规则或`make gen`漂移门禁无误报判定的结构约束，优先以声明式确定性门禁落地；
2. **高阶架构权衡靠`Rules`给足正反范式**：对真正依赖跨函数业务语义的约束（如防`N+1`批量装配、合理抽象时机与动态降级体验），在分领域`Rules`中清晰阐明意图与标准范式；
3. **高返工核心红线采用“薄提要 + 硬门禁”双保险**：对于像“严禁手改`L2`只读生成层代码”或“严禁回改历史已合入迁移脚本”这类一旦违约就会引发大面积返工的铁律，可以在领域`Rules`中用一句话声明原则避免`AI`白跑弯路，同时在静态门禁与`CI`中做物理兜底拦截，兼顾一次成型效率与安全底线。

## 参考资料

- [golangci-lint — Fast Linters Runner for Go](https://github.com/golangci/golangci-lint)
- [TypeScript Compiler Options — Strict Type-Checking](https://www.typescriptlang.org/tsconfig/#strict)
- [ESLint — Pluggable JavaScript and TypeScript Linter](https://eslint.org/)
- [Prettier — Opinionated Code Formatter](https://prettier.io/)
- [Harness engineering: leveraging Codex in an agent-first world (OpenAI Engineering)](https://openai.com/index/harness-engineering/)
