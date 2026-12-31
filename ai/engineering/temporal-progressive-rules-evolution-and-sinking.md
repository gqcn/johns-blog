---
title: "12 | 时间维度的渐进式规范生长：从反过度设计基线到缺陷复盘驱动的规则下沉闭环"
url: "https://johng.cn/ai/engineering/temporal-progressive-rules-evolution-and-sinking"
markdown_url: "https://johng.cn/ai/engineering/temporal-progressive-rules-evolution-and-sinking.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI工程化设计与实践 / 三、渐进式AI规范体系与静态工具协同治理"
column: "专栏：AI工程化设计与实践"
published: "2026-12-29"
updated: "2026-12-29"
description: "项目首日闭门造车制定几百条繁琐教条，往往既束缚正常迭代又挡不住真实线上暗礁。阐述时间维度的渐进式规范演进：从遏制模型通病的四大反过度设计行为基线起步，随每次缺陷复盘沉淀领域规则并向确定性静态脚本持续下沉硬化。"
keywords: ["AI工程化设计与实践", "渐进式规范生长", "时间维度演进", "反过度设计", "简约优先原则", "手术刀式修改", "暴露隐含假设", "目标可验证", "规范演进飞轮", "缺陷复盘沉淀", "规则下沉硬化", "静态门禁转化", "规范防膨胀", "免疫系统架构", "代码审查复盘", "工程自进化"]
---

# 12 | 时间维度的渐进式规范生长：从反过度设计基线到缺陷复盘驱动的规则下沉闭环

## 告别首日教条：确立最小反过度设计基线

![摒弃首日闭门造车八股教条并立住暴露假设、简约优先、手术刀修改与可验证目标四大编码行为基线](https://johng.cn/assets/images/image-b36cb96bc71eb2b4152bad9d4d890c31.webp)

### 为什么项目第一天拍脑袋定的百页规范注定失效

理解了空间维度的三级按需路由架构后，很多技术负责人容易走向另一个极端：在新项目尚未写下几行业务代码的`Day-1`，就召集骨干闭门一周，试图从网上搜罗拼凑出一套涵盖十几个领域、上百条细则的“终极完美规范库”。

这种“一步到位”的静态立法思维在实践中几乎注定碰壁：

- **脱离真实业务痛点的空泛八股**：闭门想象出的教条往往充斥着“高内聚低耦合、合理使用设计模式”等空话，却根本预判不到三个月后你们系统特有的多模块动态隐藏降级或批量指标聚合瓶颈；
- **过早捆死正常架构探索手脚**：初期业务模型尚在快速演进，过于僵化的前置分层教条反而会迫使`AI`为极简单的功能套上三层多余的接口与适配器。

真正富有生命力的规范体系，在**时间维度（项目全生命周期）**上应当像人体的**获得性免疫系统**一样运作：**第一天只植入最精悍的“先天行为基线”，随后在每一次真实的代码审查碰撞与线上故障复盘中，靶向生长出贴合本项目血肉的专属免疫抗体**。

### 克制大模型先天偏置的四大极简行为基线

无论业务领域如何千差万别，大模型在编写代码时都有一套共性的先天行为弱点——喜欢静默乱猜、喜欢过度抽象炫技、喜欢顺手乱改邻近代码、喜欢凭感觉交差。因此，项目起步期只需在顶层行为准则中立稳**四条高杠杆编码行为基线**，就能大幅遏制项目早期最常见的四类通用失控风险：

| 编码前核心行为基线 | 精准克制的模型通病 | 具体工程执行要求 |
| :--- | :--- | :--- |
| **① 暴露假设，拒绝盲猜**<br/>（`Surface Assumptions`） | 顺从偏置与静默脑补需求留白 | 遇到边界不清或存在多种互斥解释时，必须先列出假设与权衡选项请用户确认，严禁带着猜测直接铺开写代码 |
| **② 简约优先，反过度设计**<br/>（`Simplicity First`） | 投机性多层抽象与防御性膨胀 | 只写满足当前规格的最简直观代码；不为单一实现预设冗余接口，不添加未被要求的可配置开关与投机扩展点 |
| **③ 手术刀式精准修改**<br/>（`Surgical Changes`） | 改动半径失控与无关代码扰动 | 每一行变更都必须直接服务于当前需求；严禁顺手重排邻近未触及函数的格式、重命名无关变量或清理无关旧注释 |
| **④ 先定可验证成功判据**<br/>（`Goal-Driven Verification`） | 凭静态语感宣告“修改完成” | 动工前先把模糊任务转化为客观验证目标（如复现单测由红转绿、编译与端到端断言全通），未获实证前绝不交卷 |

立住这四条极简基线加上基础静态编译门禁，团队就能在保持极高敏捷度的同时，稳稳守住早期代码库的干净肌理。

## 缺陷复盘驱动的规范生长与静态下沉飞轮

![从线上故障与审查高频问题转化为分领域Rules再硬化下沉为确定性静态校验脚本的三阶免疫进化飞轮](https://johng.cn/assets/images/image-1-e8c75a2b9e4a855cd9eeccb098901e50.webp)

### 分级沉淀机制与L1审批边界：防止规则过拟合膨胀

随着迭代进入深水区，如何让规范库自然生长又不至于因为一次偶发误解就堆满一次性补丁（`Rule Overfitting`）？成熟工程团队通常实行**缺陷分级沉淀准则 + `L1`治理审批红线**：

- **`P0`高危缺陷与架构安全红线（首次即沉淀，优先直接硬化）**：凡涉及权限越界、数据损毁、密钥泄漏、无界内存`OOM`或连接池雪崩的严重故障，复盘收口绝不停留在修好本次代码，而必须立刻沉淀为通用架构条款，并优先评估直接下沉为自动化回归测试或静态门禁；
- **一般编码风格与上下文偶发偏差（跨任务复现`>= 2`次再入库）**：针对单次提示词表述模糊引发的偶发偏差，先在当次对话修正观察，只有当同类偏差在不同任务或不同成员会话中重复出现两次以上，才说明它属于系统性盲区，值得正式写入`.agents/rules/`；
- **严守`L1`治理权限审批边界**：`.agents/rules/**`与门禁配置属于`L1`治理资产区，常规业务开发与修`Bug`期禁止`Agent`擅自修改规则文件；沉淀新条款须由工程师显式授权、以独立提交或显式治理变更经`CODEOWNERS`人工审核合入，杜绝低质量补丁污染事实源。

编写新增条款时，务必提炼脱离个案的通用工程判据并附极简正反锚点——例如某次运行期缓存故障复盘后，写入`.agents/rules/backend-go.md`的条款应精确限定边界：*“针对运行期动态增长的进程内缓存（区别于启动期一次性加载的只读静态映射表），必须使用带容量上限与过期淘汰策略的有界缓存组件，并依数据一致性级别设定分层`TTL`上界”*，既堵住漏洞又不伤及合法只读场景。

### 沿三层工具阶梯持续下沉硬化：从文本引导到确定性拦截

如果只往`.agents/rules/`里不断追加文本条款，久而久之领域规则文件本身也会变长。因此，时间维度渐进演进的下半场，是将经过实战检验、具备客观判定特征的规则**沿着前文确立的三层工具选型阶梯持续向确定性门禁下沉硬化（`Rule Hardening & Sinking`）**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 40, "padding": 12}}}%%
flowchart LR
    S1["第一阶段：复盘捕获与分级<br/>P0 缺陷首次即入库<br/>一般模式复现 >=2 次沉淀"] ==>|"经 L1 审批<br/>写入领域 SSOT"| S2["第二阶段：领域 Rules 试运行<br/>在 .agents/rules/*.md 引导<br/>验证边界清晰无误伤"]
    S2 ==>|"优先配生态 Linter<br/>其次短脚本或 appctl"| S3["第三阶段：确定性门禁硬化<br/>下沉至 depguard/forbidigo/ESLint<br/>或 appctl 守卫 · 释放 Token"]

    classDef c1 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#92400E;
    classDef c2 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    class S1 c1;
    class S2 c2;
    class S3 c3;
```

下沉时优先选择维护成本最低、准确度最高的载体：**能用现有生态`Linter`一行声明式配置下沉的，绝不另写脚本**（例如将“禁用裸`g.Map`”直接下沉进`golangci-lint`的`forbidigo`规则，将“禁止前端跨业务域穿透导入”直接下沉进`ESLint`的`no-restricted-imports`）；仅当涉及项目专属目录拓扑或跨平台逻辑时，才按需下沉为极短`POSIX`脚本或仓库强类型辅助命令（例如早期写在`architecture.md`里的“禁止在`internal/utility/`根目录平铺源码或创建`common/helper`泛化包”，边界稳定后直接下沉为`appctl check boundary`挂入`make lint`并配自愈报错，随后将规则原文浓缩为一句话索引）。**每完成一次下沉，系统的确定性护栏就增厚一分，同时模型的上下文`Token`负担反而减轻一分**。

## 规范库防膨胀治理：合并、淘汰与保鲜

![规范库全生命周期新陈代谢机制：已下沉条款瘦身、同类项合并提纯与过期历史妥协清退](https://johng.cn/assets/images/image-2-049fd76853b25c6bf0602835d339a51c.webp)

### 警惕规则只增不减：下沉即瘦身与同类条款合流

正如业务规格库需要定期压缩，`.agents/rules/`规范库在长周期演进中也必须建立**新陈代谢机制**，防止不同时期由不同成员补充的条款出现语义重叠甚至微妙冲突。在按季度或大版本开展的规范治理中，重点执行两项瘦身手术：

- **已下沉条款的正文剥离**：凡是已经由编译器类型、[`golangci-lint`](https://github.com/golangci/golangci-lint)、[`ESLint`](https://eslint.org/)或`appctl`守卫实现了确定性自动拦截并带有清晰自愈报错的机械规则，从领域`Rules`中删去冗长的格式说教，仅保留核心架构意图；
- **碎片化补丁合流为结构化对照表**：如果某份后端规则文件先后在不同位置散落了三条关于错误码包装、日志上下文和敏感字段脱敏的零碎段落，及时将它们重组为一张高密度的“错误处理与可观测性契约表”，让单文件始终维持在两百行以内的黄金注意力区间。

### 量化度量、守卫单测与模型升级后的安全清退

技术栈与底层基座模型同样在不断进化：半年前为了绕开某旧版第三方库缺陷而写下的临时禁令，在依赖升级后已不再成立；早期模型容易犯的低级语法偏差，在新一代基座模型下可能早已绝迹。为了让规范淘汰做到有据可依、退场不回归，推荐建立三项轻量可观测与验证机制：

1. **监控`CI`规则命中频次与消音豁免率**：定期盘点各静态规则与自定义守卫的真实触发日志——长期零命中的过时规则可评估合并，而`//nolint`或`eslint-disable`豁免率异常偏高的规则，往往说明阈值过严或误报率过高，必须立刻调优或下线；
2. **为自定义守卫配套正反例单元测试**：凡下沉为自定义`AST`分析器（如`Go`的`analysistest`、`ESLint`的`RuleTester`）或`appctl` / 脚本守卫的规则，必须自带“应拦截违例 + 应放行边界例”的自动化单测，防止门禁自身在演进中静默失效或误伤合法代码；
3. **模型大版本切换时的“拐杖规则”删减回归**：每当团队升级新一代基座模型，抽样挑选若干早年为旧模型补短板的拐杖型软规则，在隔离分支临时移除并用典型历史任务跑一轮回归对照——确认新模型已原生稳定遵守后即可安全清退，让工程规范体系在“复盘生长—静态下沉—度量瘦身”的双轮驱动下越用越轻盈、越用越坚固。

## 参考资料

- [AGENTS.md — Open format for guiding coding agents](https://agents.md/)
- [andrej-karpathy-skills (Community distillation of Andrej Karpathy's LLM coding pitfalls)](https://github.com/multica-ai/andrej-karpathy-skills)
- [Harness engineering: leveraging Codex in an agent-first world (OpenAI Engineering)](https://openai.com/index/harness-engineering/)
- [Effective context engineering for AI agents (Anthropic Engineering)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [golangci-lint Official Documentation](https://golangci-lint.run/docs/configuration/file/)
