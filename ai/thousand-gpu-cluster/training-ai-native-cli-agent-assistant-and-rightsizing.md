---
title: "57 | 训练平台AI Native协同与受控自治：CLI契约、进程内小助手与规格推荐"
url: "https://johng.cn/ai/thousand-gpu-cluster/training-ai-native-cli-agent-assistant-and-rightsizing"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/training-ai-native-cli-agent-assistant-and-rightsizing.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.5 开发训练平台与模型流水线建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-16"
updated: "2026-12-17"
description: "传统训练平台只面向网页点击，缺少机器可读CLI契约、AI Agent接入护栏与写操作红线，易致超规盲提与隐性资源虚占。拆解CLI双流与语义退出码、Skill护栏、进程内小助手与确认门禁、历史画像规格推荐及三端漏斗实现。"
keywords: ["千卡集群实战", "AI Native平台", "AI Agent操作面", "platform-cli", "CLI双流隔离", "语义退出码", "Agent Skill护栏", "Plan-Confirm-Apply", "受控自治契约", "进程内小助手", "Eino编排框架", "多模态排障诊断", "版本化知识中心", "历史画像规格推荐", "三端运营漏斗", "确认令牌防重放", "Model Context Protocol", "Ubuntu 26.04实践"]
---

# 57 | 训练平台AI Native协同与受控自治：CLI契约、进程内小助手与规格推荐

## AI Native操作面演进与选型

![开发训练平台AI Native操作面三大协同演进痛点、三种接入路线场景边界横向对比及融合CLI双流与进程内小助手的统一受控协同架构蓝图](https://johng.cn/assets/images/image-00f614174d195da62ee8537a06224955.webp)

至此，开发训练域已经贯通了队列防碎片、交互工作台、多范式分布式训练、作业排障取证、实验跟踪复现、运行期资源止损治理以及端到端模型生产流水线全部核心生产主线。然而，平台真正交付一线算法团队规模化使用后，从“功能跑通（`0`到`1`）”走向“高频顺手、持续自进化（`1`到`N`）”，往往还会遇到三类与核心算力编排正交、却直接决定研发体验上限的协同瓶颈：

- **终端智能体“失明与盲操作”**：大量算法工程师已习惯在终端里借助`Coding Agent`辅助改代码、配参数与查报错；若平台只面向浏览器点表单设计，或命令行输出混杂进度条、彩色提示与非结构化文本，智能体就无法可靠解析队列余量与预检结果，极易拼出错误命令或绕过预检盲目提单；
- **接入大模型助手时的“权限越界与误写风险”**：若简单把大模型代理直接挂接到宿主机`Shell`或赋予高权限控制面`Token`，模型一旦产生参数幻觉，就可能在未经人工确认的情况下强杀在跑长训、误改多租队列配额或将`8`卡实验误提交为`64`卡作业；
- **上线即终点，缺少算力画像回流与产品行为度量**：静态显存公式可以拦住入队前确定性`OOM`，却看不清部分微调脚本“申`16`卡实际仅用`8`卡”或“轻量微调长期霸占顶级卡型”的运行期隐性虚占；同时平台团队若看不清`Web`、`CLI`与`AI`小助手三端的真实使用频率与转化阻点，后续版本规划就只能凭感觉拍脑袋。

围绕如何为开发训练平台补齐`AI Native`操作面与受控自治能力（大仓`apps/backend/internal/service/agentops`与`cmd/platform-cli`模块），业界主要有三类接入架构路线，各自的工程边界对比如下：

| 评估维度 | 纯`Web`控制台 + 非结构化脚本 | 独立外挂`Agent / MCP`服务容器 | **`CLI`双流与`Skill` + 控制面进程内小助手** |
| :---: | :--- | :--- | :--- |
| **终端智能体适配** | 弱（靠脆弱正则解析网页或文本输出） | 较好（通过[`MCP`](https://github.com/modelcontextprotocol/modelcontextprotocol)暴露工具集，但需额外维护鉴权桥接） | **自然契合终端工作流**（双流结构化`CLI` + 标准化`Skill`零额外守护进程） |
| **网页内嵌助手延迟** | 无内嵌智能体能力 | 跨进程与网络跳数多，独立容器冷启动开销高 | **毫秒级协程冷启动**，进程内直调大仓只读`Service Interface` |
| **写操作安全边界** | 全靠人工肉眼核对表单 | 若开放`Shell`或直写工具，存在幻觉越权与旁路风险 | **只读诊断与写门禁硬解耦**，高危写操作强制经`Plan-Confirm-Apply`令牌放行 |
| **适用场景定位** | 极早期功能验证阶段 | 多套异构外部系统跨团队统一汇聚接入场景 | **大仓单体控制面下追求低运维负担、强权限隔离与高人机协同体验的训练平台** |

综合安全隔离、冷启动体验与团队维护成本，本专栏采用**“终端侧标准化`CLI`双流与`Skill`护栏 + 控制台侧进程内协程小助手 + 全域统一`Plan-Confirm-Apply`写操作门禁”**的协同架构（当平台需要向更广泛的外部办公或跨系统智能体开放工具能力时，可在同一套确定性后端契约之上再叠加标准[`Model Context Protocol`](https://github.com/modelcontextprotocol/modelcontextprotocol)工具网关）。

## 平台CLI双流隔离与Skill护栏契约

![平台CLI标准流stdout与stderr双流隔离契约、0至8分层语义退出码决策矩阵及Agent Skill三步提单护栏流程](https://johng.cn/assets/images/image-1-dc31850fce82344f6c4e7fd1fd3c3473.webp)

在[开发训练架构设计与队列治理](https://johng.cn/ai/thousand-gpu-cluster/training-architecture-selection-and-queue-governance)中，我们已经确立了“黑屏`CLI`为主、白屏`Web`为辅”的交互分工，并落地了面向算法工程师日常研发的`platform-cli`基础命令树、声明式提单与上下文免密继承体系。当进一步将终端`Coding Agent`与自动化脚本深度纳入训练工作流时，还需在此基础上把`platform-cli`从“人类顺手的命令行工具”升级为**严格面向机器契约设计的确定性操作面**。

### 标准流双流隔离与语义退出码设计

无论是`CI`流水线脚本还是终端`Coding Agent`，在调用命令行时最怕遇到两件事：一是标准输出里夹杂着人类提示语或进度动画导致`JSON`反序列化崩溃；二是所有失败全部笼统返回退出码`1`，上游完全分不清应该修正参数、重新登录、换个队列还是稍后重试。为此，`platform-cli`强制落实两项铁律：

1. **标准输出与错误流彻底分离（`stdout / stderr`双流隔离）**：
   - **`stdout`只承载纯数据载荷**：凡查询队列节点、执行显存干跑预检、查看作业诊断快照与导出实验`Diff`的命令，在结构化模式（`--output json / yaml`）下，`stdout`严禁打印任何日志前缀、进度条或友好提示，确保`jq`与智能体工具解析`100%`确定；
   - **`stderr`专职承载人类诊断与纠偏引导**：包括参数提示、告警高亮、耗时进度与下一步修复建议，人类在终端肉眼可见，管道重定向或智能体捕获`stdout`时天然过滤零污染。
2. **固化`0 ~ 8`分层语义退出码**：将开发训练场景下最高频的拦截与异常收口为确定性退出码契约，让调用方按码分流决策：

| 退出码 | 语义分类 | 典型触发场景 | 上游`Agent`或脚本确定性响应动作 |
| :---: | :--- | :--- | :--- |
| **`0`** | 执行成功 | 查询完成、`--dry-run`预检通过或写操作已确认生效 | 继续下游步骤或汇总结构化结果 |
| **`2`** | 契约与参数非法 | 必填超参缺失、镜像格式错误、层数无法整除`PP` | 解析`stderr`报错字段修正请求参数后重新干跑，绝不盲目重试 |
| **`3`** | 鉴权与属主拒绝 | 令牌过期、无目标工作空间权限、非创建人请求排障终端 | 停止调用并引导用户重新登录或核对空间角色 |
| **`4`** | 队列与配额拦截 | 命中`allow_devbox=false`、总卡数超`capability`或违背整机倍数对齐 | 自动查询`queue nodes`与整机/碎卡双视图，建议切换队列或调整卡数 |
| **`5`** | 显存或拓扑预检拦截 | `5D`显存预估超单卡上限、跨机`TP`或无`RDMA`池提跨机训练 | 读取预检器调优建议（开启激活重计算、调高`ZeRO / PP`）更新配置 |
| **`6`** | 远端底座暂不可达 | 反向隧道瞬断或目标集群`APIServer`限流 | 按指数退避策略有限重试，超限后上报运维 |
| **`7`** | 人工确认门禁阻断 | 非交互模式下发起高危写操作但未携带有效确认令牌 | 退回`Plan`预览卡片并展示摘要，等待人类显式批准后再`Apply` |
| **`8`** | 作业运行终态异常 | `--wait`阻塞追踪模式下训练作业`Failed`或命中确定性早停 | 自动拉取首错节点归因、归档日志与最近合法`Checkpoint`路径 |

### Agent Skill标准化工作流护栏

光有确定性`CLI`还不够——不同研发人员使用的终端智能体提示习惯各异，若不沉淀统一操作守则，智能体依然可能跳过队列上限核对或直接跳过预检强行提交。平台将标准作业流程封装为随大仓版本同步分发的**团队`CLI Skill`规范文件（`SKILL.md`）**，硬性约束智能体在开发训练全流程中遵循三步操作护栏：

1. **先摸清物理上限再填单**：发起带卡作业前，必须先调用`platform-cli queue nodes --queue <name> -o json`，确认目标资源池的单机物理卡数、空闲整机台数与当前队列余量，杜绝盲目填写超规规格；
2. **先零算力干跑再谈提交**：必须先调用`platform-cli train validate --dry-run -f spec.yaml -o json`走完服务端同源的队列准入与`5D`显存拓扑校验，只有退出码为`0`才允许进入提单阶段；
3. **写操作强制预览与二次确认**：向用户清晰呈现目标队列、节点×卡数、冻结镜像摘要、预估峰值显存与卡时成本；仅当人类明确批准并签发确认令牌后，方可执行最终提交。

在`Ubuntu 26.04 LTS`开发工作台终端中，研发人员或`Coding Agent`可直接按双流契约完成“查整机余量 → 干跑预检 → 预览草案 → 凭确认令牌提单”全链路操作：

```bash
# 1. 结构化查询队列空闲整机与单机物理卡数上限（stdout 纯 JSON，供 Agent 或 jq 稳定消费）
platform-cli queue nodes --queue llm-pretrain -o json | jq '{gpusPerNode, freeFullNodes, fragmentedFreeGpus}'

# 2. 零算力干跑 5D 显存与拓扑预检（命中显存或拓扑红线直接返回语义退出码 5）
platform-cli train validate --dry-run -f /workspace/configs/qwen72b-sft.yaml -o json

# 3. 生成只读 Plan 变更草案并获取待确认令牌（非交互下缺少确认令牌时返回退出码 7 阻断直写）
PLAN_JSON=$(platform-cli train submit --plan-only -f /workspace/configs/qwen72b-sft.yaml -o json)
CONFIRM_TOKEN=$(echo "${PLAN_JSON}" | jq -r '.confirmToken')

# 4. 经人类核验确认卡片后，携单次确认令牌完成确定性提交
platform-cli train submit -f /workspace/configs/qwen72b-sft.yaml --confirm-token "${CONFIRM_TOKEN}" -o json
```

## 进程内训练小助手与受控自治契约

![控制面进程内Go协程小助手多模态诊断与研发知识中心架构、Plan-Confirm-Apply三阶写门禁流水闸门及SHA-256防篡改与原子防重放双保险](https://johng.cn/assets/images/image-2-bb1f03c63d74816a346bf745c4f8842c.webp)

除面向终端的`CLI / Skill`外，在平台`Web`控制台内同样需要为不熟悉底层`Kubernetes`与`NCCL`细节的算法人员提供随手可用的交互式智能小助手。要让小助手在多租户生产平台上既快又安全，架构设计紧扣**“进程内协程只读编排”**与**“`Plan-Confirm-Apply`两阶段写门禁”**两大支柱。

### 控制面进程内协程小助手架构与知识中心

不同于另起一套重型独立`Agent`微服务再去反向调接口或挂载集群`Kubeconfig`，大仓控制面可直接选用轻量的`Go`智能体编排框架（例如字节开源的[`Eino`](https://github.com/cloudwego/eino)），以**进程内协程模式**嵌入控制面服务内部，带来四项显著工程优势：

- **毫秒级冷启动与零宿主机`Shell`越权面**：小助手不启动任何子`Shell`进程、不持有集群高权`Kubeconfig`，所有工具调用均严格限定为白名单注册的**大仓内部只读`Go Interface`**（如查作业耗时、拉首错归档日志、查`10`秒事件快照、读异步解析的`Loss`标量与查历史运行画像），从进程边界彻底杜绝提示词注入执行任意系统命令的风险；
- **天然复用当前登录态与多租属主隔离**：每次对话请求直接透传当前用户的`IAM`身份上下文与工作空间`RBAC`集合，小助手永远只能看到“当前用户本来就有权看到的数据”，零跨租户数据泄漏隐患；
- **多模态报错诊断开箱即用**：算法工程师在本地`IDE`或网页终端遇到复杂堆栈或显存波动时，可直接向对话框粘贴报错截图或曲线截图，小助手结合视觉理解与后台拉取的真实归档日志、`Xid`告警事件交叉印证，避免“看图猜错”与“只看文字缺上下文”；
- **对接版本化研发知识中心**：平台内置轻量版本化的研发排障与调优知识库（按`Markdown`随大仓或独立知识表维护，沉淀集群`NCCL`变量基线、框架高频`OOM`配方、常见退出码案例与卡型最佳实践），小助手在诊断时优先检索经团队验证的内部知识条目并附带引用出处，大幅压低通用大模型的“拍脑袋幻觉”。

### Plan-Confirm-Apply两阶段写门禁设计

为了让智能体能力真正服务于排障、早停与实验重跑，同时绝不把生产算力控制权拱手交给不确定的概率模型，平台确立一条铁律：**“智能体只负责只读诊断与起草变更草案，确定性代码与人类确认共同守住权限、配额与写操作红线”**。所有涉及状态变更的动作（提交训练、执行早停、从健康断点回滚续训、发起有界超参搜索矩阵或调整开发机规格）统一走**`Plan-Confirm-Apply`三步闭环**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 44, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph ReadOnly ["<span style='white-space:nowrap'><b>① Plan 阶段：只读取证、规则校验与草案起草（零写入副作用）</b></span>"]
        direction LR
        Req["<b>多模态输入</b><br/>终端 CLI / 控制台小助手<br/>自然语言诉求或报错截图"] ==> Gather["<b>进程内只读工具集</b><br/>拉取日志 · 事件快照 · 标量曲线<br/>检索版本化研发知识中心"] ==> Draft["<b>确定性预检与哈希封存</b><br/>跑队列准入与 5D 显存预检<br/>计算参数 SHA-256 生成草案"]
    end

    subgraph Gate ["<span style='white-space:nowrap'><b>② Confirm 阶段：人类核验确认卡片与短周期单次令牌签发</b></span>"]
        direction LR
        Card["<b>结构化写操作确认卡片</b><br/>展示动作类型 · 目标资源 · 参数 Diff · 预估卡时<br/>由具备权限的操作者显式点击确认（默认 5 分钟过期）"]
    end

    subgraph WritePath ["<span style='white-space:nowrap'><b>③ Apply 阶段：确定性后端接口强核验与审计落盘</b></span>"]
        direction LR
        Exec["<b>确定性写接口执行器</b><br/>二次核验 RBAC · 配额 · 令牌归属与参数哈希<br/>原子消费单次令牌 · 下发 CRD 并写入审计账本"]
    end

    ReadOnly ==> Gate ==> WritePath

    classDef r fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef g fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef w fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class Req,Gather,Draft r;
    class Card g;
    class Exec w;

    style ReadOnly fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Gate fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style WritePath fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

这套两阶段契约最核心的安全护栏在于**防篡改与防重放**：确认令牌在服务端记录了**操作者`UID`、目标工作空间、动作类型、规范化参数的`SHA-256`摘要、短有效期（如`5`分钟）及单次消费状态**。哪怕`Agent`在人类点完“确认”后因上下文错乱企图篡改请求里的卡数或把同一令牌重复提交两次，确定性后端都会在毫秒内比对哈希失配或令牌已消费直接硬拦截，彻底守住企业算力安全底线。

## 历史画像规格优化与三端运营飞轮

![基于FinOps五分钟时间桶的历史运行画像防误判护栏、三类规格错配识别与调优策略、Web与CLI及AI小助手三端转化漏斗和四步闭环数据运营飞轮](https://johng.cn/assets/images/image-3-d7a8a2c6025193142aeca33deb3c4bc6.webp)

一套优秀的开发训练平台在核心流程上线后不能停止演进，还需要用**客观运行画像**帮算法团队省卡省钱，用**三端产品漏斗数据**帮平台研发看清真正值得投入精力的优化方向。

### 基于历史作业画像的规格优化推荐

提交前的`5D`静态公式预检解决的是“别在起步就`OOM`或跨机`TP`错配”，[训练运行期资源治理与止损](https://johng.cn/ai/thousand-gpu-cluster/training-runtime-resource-governance-and-stop-loss)解决的是“当次作业运行期出现僵死、申多用少或训崩时的实时止损”，而跨多轮迭代后仍存在一类温和却持久的隐性浪费——**“单次能顺利跑通，但长期大马拉小车”**。

因此，本节聚焦**跨次迭代的事后历史画像优化**：开发训练域通过单向只读接口消费[智算FinOps成本与效能运营平台建设](https://johng.cn/ai/thousand-gpu-cluster/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting)按`5`分钟时间桶沉淀的历史运行账本（涵盖各作业峰值显存占比、卡均`SM`活跃度、`< 10%`空转卡时占比与`10% ~ 30%`低利用卡时占比），按同模板、同模型量级聚合最近多次成功运行的历史样本，在研发再次克隆提单、打开`CLI`预检或接收周度效能报告时，主动输出三类可执行规格优化建议：

| 历史画像识别特征 | 常见根因判断 | 平台主动输出的规格与调优建议 |
| :---: | :--- | :--- |
| **单机多卡且峰值显存`< 35%`、均`SM < 30%`** | 微调或小样本实验习惯性按上限申满整机，算力与显存双向大幅冗余 | 建议减半申请卡数，或切换至`HAMi / MIG`交互调试切分池与更高性价比卡型，并测算可节省的等效卡时 |
| **多机作业中部分卡长期空转`< 10%`** | 训练脚本硬编码`CUDA_VISIBLE_DEVICES`或并行度乘积小于申请总卡数（如“申`16`卡实际仅用`8`卡”） | 立即标红告警，提示核对`WORLD_SIZE = TP × PP × DP × CP`与申请总卡数是否一致，避免继续双倍空烧 |
| **显存占比高（`> 70%`）但均`SM < 25%`** | 大概率并非算力过剩，而是`DataLoader`主机`CPU`读盘阻塞或跨机通信退化导致的计算饥饿 | **不盲目建议降卡**，而是引导检查共享网盘预读、`num_workers`配置与`RDMA`带宽利用率 |

:::tip 防误判守则：避免基于单次异常运行乱推降配
个别作业可能因中途报错提前退出或仅跑了少量调试步数，其峰值显存与利用率不具代表性。规格推荐器必须过滤运行不足最小稳定时长（如`< 30`分钟）或非`Succeeded`终态的样本，且仅当同模板在近期连续多轮（如`>= 3`次）呈现一致低水位特征时，才在控制台与`CLI`中推送降配建议，并始终以**软提示**形式供用户确认采纳，绝不私自篡改用户申请规格。
:::

### Web、CLI与小助手三端行为转化漏斗

为了打破“凭主观感觉排需求”的迭代惯性，平台控制面在严格遵循最小化匿名聚合原则的前提下，每日通过异步定时任务汇聚`Web`控制台、`platform-cli`与进程内`AI`小助手三大入口的产品运营指标，形成**“量化度量 → 瓶颈洞察 → 一线倾听 → 敏捷迭代”**的良性飞轮：

1. **三端「查看到达 vs 关键写动作」活跃分布**：按业务子域（队列看板、开发工作台、同步训练、强化学习、排障日志、实验对比、流水线）统计日活与关键写动作频次——若某高级页面查看频繁却几乎无人完成提单，往往意味着表单字段过多或预检提示晦涩，应优先化繁为简；若某业务几乎全部通过`CLI`操作，则应把体验打磨资源优先倾注到`CLI Skill`与模板快捷命令上；
2. **`AI`小助手效能转化漏斗**：重点追踪**发起会话数 → 只读工具调用分布 → 生成写操作确认卡片数 → 人类最终点击确认执行数（确认转化率）**。若确认卡片弹出率高但最终转化率长期偏低（例如`< 30%`），说明小助手给出的调参、早停或克隆草案还不够贴合一线实情，应结合低转化案例定向补充版本化研发知识中心条目并优化提示约束，让平台越用越懂团队业务。

## 确认门禁与规格推荐核心参考代码

下面给出大仓`apps/backend/internal/service/agentops`模块中两段最关键的**核心`Go 1.24+`参考实现**：一段用不可篡改的参数哈希与单次消费原子锁守住`Plan-Confirm-Apply`写操作红线，一段基于同模板历史运行画像生成克制准确的规格优化建议。

### Plan-Confirm-Apply单次令牌确认门禁

该确认门禁服务挂在所有高危写接口之前，确保智能体起草的任何写操作草案必须经本人显式确认、参数一字未改且单次消费防重放后方可落地：

```go
// apps/backend/internal/service/agentops/confirm_guard_ref.go —— Plan-Confirm-Apply 参数哈希绑定与单次确认令牌门禁参考示例
package agentops

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sync"
	"time"
)

type WriteAction string

const (
	ActionSubmitTrain   WriteAction = "TRAIN_SUBMIT"
	ActionEarlyStopJob  WriteAction = "TRAIN_EARLY_STOP"
	ActionCloneRerun    WriteAction = "TRAIN_CLONE_RERUN"
	ActionLaunchSweep   WriteAction = "SWEEP_LAUNCH"
)

type PendingConfirm struct {
	Token       string
	ActorUID    int64
	WorkspaceNS string
	Action      WriteAction
	PayloadHash string // 规范化 JSON 参数摘要，防确认后篡改规格
	ExpiresAt   time.Time
	Consumed    bool
}

type ConfirmGuard struct {
	mu      sync.Mutex
	ttl     time.Duration
	records map[string]*PendingConfirm
}

func NewConfirmGuard(ttl time.Duration) *ConfirmGuard {
	if ttl <= 0 {
		ttl = 5 * time.Minute
	}
	return &ConfirmGuard{ttl: ttl, records: make(map[string]*PendingConfirm)}
}

// HashCanonicalPayload 对确定性排序后的业务参数计算 SHA-256 摘要（Go encoding/json 对 map key 自动按字典序排序）
func HashCanonicalPayload(payload any) (string, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", fmt.Errorf("marshal canonical payload: %w", err)
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}

// CreatePlanToken 在 Plan 阶段生成绑定操作者、动作与参数摘要的短周期单次确认令牌
func (g *ConfirmGuard) CreatePlanToken(actorUID int64, wsNS string, action WriteAction, payload any) (*PendingConfirm, error) {
	if actorUID <= 0 {
		return nil, fmt.Errorf("无效操作者 UID")
	}
	digest, err := HashCanonicalPayload(payload)
	if err != nil {
		return nil, err
	}
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return nil, fmt.Errorf("generate token entropy: %w", err)
	}

	rec := &PendingConfirm{
		Token:       "cfm_" + hex.EncodeToString(buf),
		ActorUID:    actorUID,
		WorkspaceNS: wsNS,
		Action:      action,
		PayloadHash: digest,
		ExpiresAt:   time.Now().Add(g.ttl),
	}
	g.mu.Lock()
	g.records[rec.Token] = rec
	g.mu.Unlock()
	return rec, nil
}

// VerifyAndConsume 在 Apply 阶段执行操作者归属、有效期、参数防篡改与原子单次消费四重校验
func (g *ConfirmGuard) VerifyAndConsume(token string, actorUID int64, wsNS string, action WriteAction, payload any, now time.Time) error {
	digest, err := HashCanonicalPayload(payload)
	if err != nil {
		return err
	}

	g.mu.Lock()
	defer g.mu.Unlock()

	rec, ok := g.records[token]
	if !ok {
		return fmt.Errorf("确认令牌不存在或已失效，请重新生成 Plan 草案")
	}
	if rec.Consumed {
		return fmt.Errorf("确认令牌已被消费，拒绝重复重放写操作")
	}
	if now.After(rec.ExpiresAt) {
		delete(g.records, token)
		return fmt.Errorf("确认令牌已超过有效期，请重新核验资源状态并确认")
	}
	if rec.ActorUID != actorUID || rec.WorkspaceNS != wsNS || rec.Action != action {
		return fmt.Errorf("确认令牌与当前操作者、工作空间或动作类型不匹配，拒绝越权执行")
	}
	if rec.PayloadHash != digest {
		return fmt.Errorf("请求参数摘要与已确认 Plan 草案不一致（疑似确认后参数变更），拦截写入")
	}

	rec.Consumed = true
	return nil
}
```

### 基于历史运行画像的规格优化推荐器

下面代码消费同模板近期成功作业的历史运行画像，自动区分“资源双冗余可缩卡”、“部分卡空转疑申多用少”与“高显存低算力疑`I/O`瓶颈”三类场景，避免粗暴误推降配：

```go
// apps/backend/internal/service/agentops/rightsizing_ref.go —— 基于同模板历史运行画像的规格优化推荐参考示例
package agentops

import "fmt"

type JobRuntimeProfile struct {
	JobID             string
	RequestedGPUs     int32
	DurationMinutes   float64
	PeakVRAMRatio     float64 // 峰值显存占用比 (0.0 ~ 1.0)
	AvgSMActiveRatio  float64 // 运行窗口平均 SM 核心活跃度 (0.0 ~ 1.0)
	IdleCardCount     int32   // 窗口内平均利用率长期 < 10% 的空转卡数量
	Succeeded         bool
}

type RightSizingAdvice struct {
	Category       string `json:"category"` // OK / REDUCE_GPUS / FIX_UNUSED_GPUS / CHECK_IO_BOTTLENECK
	SuggestedGPUs  int32  `json:"suggestedGpus"`
	ConfidenceRuns int    `json:"confidenceRuns"`
	Summary        string `json:"summary"`
}

// RecommendRightSizing 过滤短时或失败样本，基于近 N 次同模板稳定运行画像给出规格优化或瓶颈排查建议
func RecommendRightSizing(history []JobRuntimeProfile, minStableMinutes float64) RightSizingAdvice {
	var valid []JobRuntimeProfile
	for _, h := range history {
		if h.Succeeded && h.RequestedGPUs > 0 && h.DurationMinutes >= minStableMinutes {
			valid = append(valid, h)
		}
	}
	if len(valid) < 3 {
		return RightSizingAdvice{
			Category:       "OK",
			ConfidenceRuns: len(valid),
			Summary:        "同模板稳定成功样本不足 3 次，暂不触发规格调整建议",
		}
	}

	var sumVRAM, sumSM float64
	var maxIdleCards int32
	refGPUs := valid[len(valid)-1].RequestedGPUs
	for _, v := range valid {
		sumVRAM += v.PeakVRAMRatio
		sumSM += v.AvgSMActiveRatio
		if v.IdleCardCount > maxIdleCards {
			maxIdleCards = v.IdleCardCount
		}
	}
	n := float64(len(valid))
	avgVRAM, avgSM := sumVRAM/n, sumSM/n

	// 1. 优先识别“申多用少”（部分卡全程空转 <10%）
	if refGPUs >= 2 && maxIdleCards > 0 && maxIdleCards < refGPUs {
		activeGPUs := refGPUs - maxIdleCards
		return RightSizingAdvice{
			Category:       "FIX_UNUSED_GPUS",
			SuggestedGPUs:  activeGPUs,
			ConfidenceRuns: len(valid),
			Summary:        fmt.Sprintf("近 %d 次作业均检测到 %d/%d 张申请显卡长期空转 (<10%%)，请核对并行度配置或直接按 %d 卡申请", len(valid), maxIdleCards, refGPUs, activeGPUs),
		}
	}
	// 2. 高显存占比却低 SM 利用率：属 I/O 或通信受限，不盲目降卡
	if avgVRAM >= 0.70 && avgSM < 0.25 {
		return RightSizingAdvice{
			Category:       "CHECK_IO_BOTTLENECK",
			SuggestedGPUs:  refGPUs,
			ConfidenceRuns: len(valid),
			Summary:        fmt.Sprintf("近 %d 次作业峰值显存占比达 %.0f%% 但平均 SM 活跃度仅 %.0f%%，疑似 DataLoader 读盘或跨机通信阻塞，建议优先排查数据吞吐而非盲目降卡", len(valid), avgVRAM*100, avgSM*100),
		}
	}
	// 3. 显存与算力双低：给出保守折半或切卡池建议
	if refGPUs >= 2 && avgVRAM < 0.35 && avgSM < 0.30 {
		nextGPUs := max(refGPUs/2, 1)
		return RightSizingAdvice{
			Category:       "REDUCE_GPUS",
			SuggestedGPUs:  nextGPUs,
			ConfidenceRuns: len(valid),
			Summary:        fmt.Sprintf("近 %d 次同模板作业平均峰值显存仅 %.0f%% 且平均 SM 利用率仅 %.0f%%，建议收缩至 %d 卡或迁入性价比更高的调试切分池", len(valid), avgVRAM*100, avgSM*100, nextGPUs),
		}
	}

	return RightSizingAdvice{
		Category:       "OK",
		SuggestedGPUs:  refGPUs,
		ConfidenceRuns: len(valid),
		Summary:        fmt.Sprintf("近 %d 次同模板作业资源匹配度良好（均峰值显存 %.0f%%、均 SM %.0f%%）", len(valid), avgVRAM*100, avgSM*100),
	}
}
```

## 总结

作为开发训练与模型流水线建设域的收官能力，将`AI Native`操作面、受控自治护栏与数据运营飞轮工程化沉淀下来，能够让整套平台从“能跑训练的工具集合”跃迁为“安全高效、持续进化的人机协同系统”：

1. **以双流隔离与`0 ~ 8`语义退出码把`CLI`升级为机器一等操作面**：通过`stdout`纯结构化数据与`stderr`诊断分离，配合版本化`CLI Skill`固化“先查上限 → 再干跑预检 → 确认后提单”三步护栏，让终端`Coding Agent`可靠融入日常训练工作流。
2. **以进程内协程小助手与`Plan-Confirm-Apply`守住受控自治红线**：利用大仓进程内只读工具集、多模态报错截图理解与版本化研发知识中心放大排障效率；所有高危写操作通过绑定`UID`、参数`SHA-256`摘要与短周期单次消费锁的确认门禁放行，彻底隔绝幻觉误写与越权风险。
3. **以历史运行画像和三端漏斗驱动平台持续进化**：单向消费`FinOps`沉淀的稳定运行画像精准识别“申多用少”、“双低冗余”与“`I/O`受限”三类场景并克制给出规格优化建议，同时借助`Web / CLI / AI`小助手三端到达与确认转化漏斗，让每一次版本迭代都建立在真实业务反馈之上。

至此，覆盖架构队列、交互工作台、同步预训练微调、强化学习异构后训练、作业排障取证、智能实验管理、运行期资源止损治理、端到端模型生产流水线以及`AI Native`协同受控自治的开发训练全链路均已完备。接下来，我们将跨过训练域边界，进入严守质量与安全红线的下游独立裁判——[模型评测与安全准入平台建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/model-evaluation-and-safety-platform)。

## 参考资料

- [CloudWeGo Eino: LLM Application & Agent Orchestration Framework in Go](https://github.com/cloudwego/eino)
- [Model Context Protocol (MCP): Open Standard for Connecting AI Systems with Tools & Data](https://github.com/modelcontextprotocol/modelcontextprotocol)
- [Command Line Interface Guidelines (CLIG): Modern CLI Design & Streams Contract](https://clig.dev/)
- [CNCF Volcano: Cloud-Native Batch, Queue & Gang Scheduling System](https://github.com/volcano-sh/volcano)
- [Kubernetes Auditing: Tracking & Auditing Control-Plane Write Actions](https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/)
