---
title: "16 | 从提示词片段到确定性工程Skill：标准作业编排、内置脚本封装与反模式设计"
url: "https://johng.cn/ai/engineering/deterministic-agent-skills-and-anti-patterns"
markdown_url: "https://johng.cn/ai/engineering/deterministic-agent-skills-and-anti-patterns.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI工程化设计与实践 / 四、契约先行、静态代码生成与行动技能封装"
column: "专栏：AI工程化设计与实践"
published: "2026-12-29"
updated: "2026-12-29"
description: "将异步流水线等待、版本递增等复杂多步作业仅写成模糊提示词，极易让AI在终端盲目拼凑循环命令并陷入超时误判。厘清Rules与Skills职责分界，详解带指数退避与结构化错误码的脚本化Skill封装及高频反模式防呆设计。"
keywords: ["AI工程化设计与实践", "Agent Skills", "工程技能封装", "SKILL.md规范", "标准作业程序SOP", "确定性内置脚本", "异步轮询退避", "指数退避算法", "结构化错误码", "反模式对照表", "Rules与Skills边界", "按需懒加载", "单向引用原则", "语义化版本计算", "防盲目试错", "工程自动化"]
---

# 16 | 从提示词片段到确定性工程Skill：标准作业编排、内置脚本封装与反模式设计

## 划清静态规则与动态工程技能的边界

![静态领域Rules与动态行动Skills在触发时机、职责焦点上的边界分工及SKILL.md三层目录解剖结构](https://johng.cn/assets/images/image-2ab5c647bf97300ba8269b95a2efd4c7.webp)

### 何时写进领域Rules、何时封装为行动Skill

在构建`.agents/`治理资产中心时，不少开发者容易把**领域规则（`Rules`）**与**行动技能（[`Agent Skills`](https://agentskills.io/)）**的边界弄混——有人把整套提单和发版的多步`Shell`操作塞进编码规范里常驻加载，也有人在开发审查技能时把后端规范又手抄了一遍。

从工程本质上看，两者的分工轴线极其清晰：

| 对比维度 | 分领域规则（`.agents/rules/*.md`） | 可复用行动技能（`.agents/skills/*/`） |
| :---: | :--- | :--- |
| **核心工程隐喻** | **“静态建筑法规与质量标准”** | **“特定工序的标准作业程序（`SOP`）+ 专用工具箱”** |
| **回答的问题** | 改动某技术域源码时，必须遵守哪些架构与契约红线？ | 到达某个具体作业节点时，先执行哪一步、调什么脚本、遇错如何分支处理？ |
| **激活与加载方式** | 按文件变更范围在设计、编码与审查前按需现读 | 平时仅暴露百字`description`摘要，显式调用或命中作业意图时**懒加载挂载** |
| **与规范的引用关系** | 作为代码质量标准的**唯一事实源（`SSOT`）** | **单向引用`Rules`**：只编排步骤，涉及规范核验时显式指向现读对应`rules/*.md` |

简言之：**跨任务恒定生效的“质量红线”归`Rules`；跨多步、含外部交互或状态流转的“专项动作”归`Skill`**。同时要厘清`Skill`内置脚本与前文仓库级`appctl` / `Makefile`的边界：**仓库通用工程原语（构建、测试、数据库探测、沙盒启停）统一收敛在`Makefile`与`appctl`中**；`Skill`的`scripts/`仅作面向`Agent`的薄协议适配层（如长任务退避轮询、参数白名单校验与终态`JSON`封装），避免为每个`Skill`重复造轮子导致工具链分裂。

### 生产级Skill的标准目录拓扑与懒加载触发契约

一个达到工业级可靠性的工程`Skill`，绝不只是几段口语化的提示词片段，而是遵循开放规范组织的一套**“轻量说明手册 + 确定性内置脚本”自包含目录包**：

```text
.agents/skills/ci-status-watch/
├── SKILL.md                 # 顶部触发摘要(name/description) + 分步SOP + 反模式速查表
├── scripts/                 # 封装复杂状态判断、退避轮询与外部API解析的确定性脚本
│   └── watch-pipeline.mjs   # 输出结构化 JSON 终态与 errorCode，屏蔽底层脆弱拼接
└── references/              # 可选：按需查阅的详细参数字典或输出模板
```

其中，`SKILL.md`顶部的`description`字段承担着意图路由的重任——必须直接写清**“做什么能力 + 在什么工程节点或用户诉求下必须触发 + 明确不负责什么边界”**，并配合正负触发样本集定期评测路由准确率，确保`Agent`平时仅凭百字摘要就能高准确率按需唤醒，而在未调用时保持零正文`Token`开销。

## 内置确定性脚本：收编异步轮询与状态计算

![将脆弱的大模型终端手工sleep循环升级为内置指数退避、总超时控制与结构化JSON错误码的确定性脚本执行器](https://johng.cn/assets/images/image-1-03d28e51194ff032a0c50fd96bb48955.webp)

### 为什么绝不能让大模型在终端里手工拼循环轮询

在未做脚本化下沉的初代`Skill`中，最典型的脆弱设计是只用自然语言吩咐模型：*“触发远端构建流水线后，请每隔十秒查询一次运行状态，直到流水线成功或失败，若失败则拉取错误日志分析原因”*。

把这类含循环等待、状态机解析或严谨算术计算（如基于[`Git`](https://git-scm.com/)历史标签递增语义化版本号、在独立临时工作树打包代码快照）的动作直接甩给大模型自由拼`Shell`命令，在生产实战中会频繁引发三类故障：

1. **多轮对话空转烧毁上下文**：一次耗时`4`分钟的构建会让`Agent`连续发起二十多次`sleep 10 && check`工具调用，海量重复的状态轮询日志迅速填满并污染上下文窗口；
2. **非结构化文本解析幻觉**：命令行工具输出的表格或彩色终端字符一旦折行截断，模型极易把“排队等待中”误判为“已成功”，或者在拼凑复杂`jq`与正则过滤参数时连续出现语法报错；
3. **异常中断残留脏状态**：若涉及切换分支或生成临时构建目录，模型一旦中途超时退出，当前开发工作区就会遗留未清理的半成品变更。

### 指数退避、总超时预算与结构化JSON错误码输出契约

工业级`Skill`的核心进阶法则，就是**“大模型只负责一次意图发起与终态决策，中间一切循环轮询、退避等待、隔离清理与精确计算全部收编进`scripts/`确定性脚本”**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 40, "padding": 12}}}%%
flowchart LR
    AgentIn["Agent 单次调用脚本<br/>传入分支/流水线参数"] ==> Script["scripts/ 确定性执行器<br/>参数校验 · 指数退避轮询<br/>总超时熔断 · 异常自动清理"]
    Script ==>|"输出单条结构化 JSON<br/>status + errorCode + 摘要"| AgentOut["Agent 零噪声精准决策<br/>SUCCESS 放行 / FAILED 定位修复"]

    classDef c1 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.5px,color:#4C1D95;
    classDef c3 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    class AgentIn c1;
    class Script c2;
    class AgentOut c3;
```

编写`Skill`内置脚本时，必须将大模型传入参数视作**不可信输入**，严格落实五项工业级安全与工程契约：

- **严防命令注入与参数注入**：禁止通过字符串拼接调用`Shell`（严禁`exec`或`shell=True`），一律使用参数数组调用子进程（如`Node.js`的`execFileSync`或`Python`的`subprocess.run(..., shell=False)`），在可变参数前显式传入`--`选项结束符，并对分支名、流水线`ID`等入参执行严格正则白名单校验；
- **内置带抖动的指数退避与硬超时上限**：轮询间隔从`3s`渐进放大至`30s`封顶，并强制设定总超时预算（如`600s`），既避免高频请求触发平台限流，又杜绝后台无限挂起；
- **隔离状态与信号安全清理**：凡需切分支或计算版本，脚本在系统临时目录创建独立`git worktree`，不仅在`finally`中销毁，还必须注册`SIGINT`/`SIGTERM`信号清理句柄并在启动前执行`git worktree prune`自愈回收，防止超时强杀导致工作树残留锁死分支；
- **零外部依赖与流分离脱敏**：`scripts/`优先仅依赖运行时标准库（避免执行前临时安装依赖），将所有过程日志与子命令输出统一导向`stderr`，仅在结束时向`stdout`打印唯一一行精简`JSON`终态（配合明确的非零退出码）；其中的`logExcerpt`必须强制截断字节上限并经敏感模式脱敏，防止内网凭据随报错喂进大模型上下文；
- **高危副作用默认支持`--dry-run`预览与可测性**：凡涉及发版、部署、覆盖推送等不可逆动作，先提供无副作用的`--dry-run`计划输出供人工二次确认再执行，并对状态机解析、版本号递增与错误码映射编写独立单元测试。

下面是一段遵循上述安全契约的`scripts/watch-pipeline.mjs`精简骨架示例：

```javascript
import { execFileSync } from "node:child_process";

const runId = process.argv[2] ?? "";
if (!/^[0-9]+$/.test(runId)) {
  process.stdout.write(JSON.stringify({ ok: false, errorCode: "INVALID_RUN_ID" }) + "\n");
  process.exit(2);
}

const redact = (s) => s.replace(/(token|password|secret|key)\s*[:=]\s*\S+/gi, "$1=[REDACTED]").slice(-2000);
try {
  // 参数数组调用 + 仅 stdout 承载结构化结果，绝不拼接 Shell 字符串
  const raw = execFileSync("gh", ["run", "view", "--", runId, "--json", "status,conclusion"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15000,
  });
  const { status, conclusion } = JSON.parse(raw);
  process.stdout.write(JSON.stringify({ ok: conclusion === "success", status, conclusion }) + "\n");
  process.exit(conclusion === "success" ? 0 : 1);
} catch (err) {
  process.stdout.write(JSON.stringify({
    ok: false,
    errorCode: "CLI_EXEC_FAILED",
    logExcerpt: redact(String(err.stderr || err.message)),
  }) + "\n");
  process.exit(1);
}
```

借助这类确定性执行器，`Agent`只需消耗极少`Token`即可读取明确的`errorCode`与脱敏摘要，稳定进入对应的排障分支。

## 反模式对照表：提前封堵高频误判歧路

![在SKILL.md中内嵌错误做法与正确做法强对比反模式速查表提前拦截模型高频捷径误判](https://johng.cn/assets/images/image-2-1a74da70111f19be9afd7b797611c5ac.webp)

### 为什么纯正向SOP步骤挡不住大模型的“聪明反被聪明误”

即便`SKILL.md`把正向操作步骤`1 -> 2 -> 3`写得清清楚楚，大模型在遇到边缘报错或耗时等待时，依然经常触发“自作聪明走捷径”的本能——例如内置脚本提示权限校验失败时，模型不去向用户报告缺少凭证，反而试图自己拼一条带`--force`或跳过校验参数的裸命令绕过去。

这是因为纯正向说明只告诉了模型**“标准路径怎么走”**，却没有显式划出**“哪些看似能走通的旁门左道属于绝对禁区”**。

### 在SKILL.md中植入高辨识度「错误做法 vs 正确做法」速查表

经过大量生产级`Skill`迭代验证，提升复杂技能一次执行成功率最有效的结构化技巧，是在`SKILL.md`末尾专门设立一张**高频反模式防呆对照表（`Anti-Patterns Lookup Table`）**，将过往实测中模型曾踩过的捷径歧路显式列为禁令：

| 高频诱发场景 | 严禁的错误做法（`Anti-Pattern`） | 必须执行的正确做法（`Standard Action`） |
| :--- | :--- | :--- |
| **异步任务长耗时等待** | 在终端自行拼写`while true; do sleep 5 ...`或频繁单次拉取状态刷屏 | 统一单次调用内置`scripts/watch-pipeline.mjs`，交由脚本内部退避等待直至返回终态 |
| **当前工作区存在未提交改动** | 为切换分支直接执行`git reset --hard`或无提示`git stash`弄丢用户本地草稿 | 调用内置只读检查或使用独立临时`git worktree`隔离执行，严禁破坏当前工作树状态 |
| **遇到凭证缺失或审批门禁阻断** | 尝试猜测环境变量、降级跳过安全参数或反复盲目重试同一失败命令 | 读取脚本返回的`AUTH_REQUIRED`或`APPROVAL_PENDING`错误码，立即停止重试并向用户清晰汇报待办动作 |
| **执行发版或线上部署等高危操作** | 跳过变更影响确认直接触发不可逆写入，或在脚本里用字符串拼接外部输入 | 先运行`--dry-run`输出待执行计划等待显式确认，全流程采用参数数组调用杜绝命令注入 |

通过“精简正向`SOP`编排 + 确定性内置脚本收编复杂状态 + 反模式对照表封死投机歧路”三者合一，原本脆弱易碎的提示词片段便真正进化成了像标准库函数一样稳定可靠的工程基础设施。

## 参考资料

- [Agent Skills Open Specification (`SKILL.md` & Directory Standard)](https://agentskills.io/)
- [AGENTS.md — Open format for guiding coding agents](https://agents.md/)
- [Git Documentation — `git-worktree` Manage multiple working trees](https://git-scm.com/docs/git-worktree)
- [Effective harnesses for long-running agents (Anthropic Engineering)](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
