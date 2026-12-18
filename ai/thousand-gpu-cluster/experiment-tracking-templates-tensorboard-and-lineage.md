---
title: "54 | 实验跟踪与配置复现：版本化模板、按需TensorBoard与离线血缘闭环"
url: "https://johng.cn/ai/thousand-gpu-cluster/experiment-tracking-templates-tensorboard-and-lineage"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/experiment-tracking-templates-tensorboard-and-lineage.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.5 开发训练平台与模型流水线建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-15"
updated: "2026-12-17"
description: "高频训练迭代中，手工记目录、伴生常驻看板与隔离断网易致超参失溯、标量黑盒与跨基座误判。对比主流跟踪方案，设计版本化模板与Project/Run模型、按需缩零看板与tfevents异步解析、有界超参搜索及Agent实验闭环。"
keywords: ["千卡集群实战", "实验跟踪管理", "训练配置复现", "版本化参数模板", "超参Diff对比", "一键克隆重跑", "TensorBoard按需代理", "Scale-to-Zero缩零", "SwanLab实验看板", "MLflow Tracking", "Weights and Biases", "W&B离线同步", "最优Checkpoint绑定", "模型实验血缘", "Project与Run实验模型", "tfevents标量解析", "跨基座不可比预警", "有界超参搜索HPO", "Agent实验闭环", "Ubuntu 26.04实践"]
---

# 54 | 实验跟踪与配置复现：版本化模板、按需TensorBoard与离线血缘闭环

## 实验失溯痛点与跟踪方案选型

![大模型高频算法迭代三大实验失溯痛点、五大主流实验跟踪工具横向选型对比及平台开放双模跟踪架构收敛定位](https://johng.cn/assets/images/image-c32c4486f5cd5336bbcdd59060e7202d.webp)

上一篇解决了单次多机分布式训练作业“跑得通、查得清”的排障诊断问题。但在真实的大模型算法研发中，**好模型从来不是跑一次就能撞大运出来的，而是像做对照科学实验一样，从几十乃至上百组不同“训练配方”中一轮轮筛选出来的**——这些需要反复微调的配方开关就是常说的**超参数（`Hyperparameters`，简称超参）**，例如学习率随步数如何衰减（学习率退火策略）、不同来源训练语料的混合比例（`Data Mixing`）、微调时外挂的参数矩阵维度（`LoRA Rank`），以及强化学习对齐阶段的奖励打分权重（`GRPO`奖励权重）。

### 高频迭代中的三类实验失溯痛点

随着实验轮次从几组滚雪球般涨到上百组，如果平台缺乏体系化的**实验跟踪与配置复现模块（大仓`apps/backend/internal/service/template`与`training/tracker`模块）**，研发团队很快就会陷入三类令人头疼的管理混乱：

- **手工起文件夹名，导致“高分模型过三个月就复现不出来”**：很多算法工程师习惯靠给输出目录起长名字来记账（比如`qwen_sft_lr2e5_v3_fix_final2`）。一旦人员交接或时隔数周回头排查，光看目录名根本说不清当时到底拉的是哪一版代码提交（`Git Commit`）、喂的是哪一版语料快照、跑在哪个容器镜像里，更别提启动脚本里临时改过的几个隐蔽环境变量；
- **每个作业伴生常驻`TensorBoard`副容器，造成海量资源空转**：为了方便看`Loss`曲线，不少早期平台每提交一个训练作业，就顺手在旁边多拉起一个专属的`TensorBoard Sidecar`（伴生副容器）并分配独立访问端口。打个比方，这就像每炒一盘菜都单独建一间常年通电开灯的厨房——几百场早已结束的历史实验没人再看，却常驻占着几百核`CPU`、大把内存和宝贵的集群`Service / Pod IP`配额；
- **断网安全隔离池里，“看图”与“选权重”彻底脱钩**：核心预训练与对齐集群出于数据安全合规要求，往往物理断网、严禁访问外部公网，云端托管的实验看板服务直接连不上；更麻烦的是，实验曲线里的最佳拐点（损失值`Loss`最低或奖励分`Reward`最高的步数）与共享网盘上十几个阶段存下来的权重快照目录（检查点`Checkpoint`，如`step-1500`、`step-2000`）全靠人工肉眼对照，上线注册资产时稍不留神就会选错步数版本。

### 算法本地自管与平台建设的价值边界

面对上述痛点，实际建设中常会遇到一个务实疑问：算法工程师本就可以借助`Git`、`YAML`与开源看板在本地自行管理实验，平台再做实验管理模块的价值有多大？

答案取决于**建设定位与集群规模**。如果平台只是重造一个封闭的“画`Loss`曲线工具”，或强迫算法改代码接私有埋点`SDK`，那它的价值确实不大，大概率还会沦为“算法绕开不用、平台自嗨维护”的鸡肋模块；但当团队扩展至数十人以上、进入多租户与物理断网集群后，平台侧**零侵入旁路管账**能提供个人本地自管难以替代的四类系统级能力：

- **数据入控制面**：无侵入解析`tfevents`标量落库，直接供数给运行期早停止损、模型血缘注册、评测准入与`FinOps`成本归因，打破“曲线只进人眼”的断链；
- **组织级强制复现**：提单瞬间旁路冻结代码、镜像、语料与超参快照，用系统底片替代个人自律记账，抵御高强度迭代与人员交接失溯；
- **屏蔽集群隔离运维**：统一承接物理断网池离线落盘、凭证托管与按需只读看板，免去算法切池改配置并消除常驻看板空转；
- **多租户与`Agent`护栏**：在共享集群批量搜参或智能体探索时，通过并发上限、卡时硬熔断、显存预检与跨基座不可比校验兜住预算与结论底线。

因此在落地节奏上，十余张至数十张卡的小规模探索团队直接采用开源自托管看板配合目录规范即可；中大规模多租户集群则应优先补齐**快照、双模注入、按需看板与标量旁路解析**等零侵入高杠杆底座，再按产线成熟度逐步叠加模板、有界`HPO`与`Agent`闭环。

### 五大主流实验跟踪与可视化工具选型对比

为了解决“记不住配方、看不清曲线、比不了实验”的问题，行业里衍生出了专门的**实验跟踪工具（`Experiment Tracker`）**——你可以把它理解成大模型研发的**“电子实验记录本 + 动态曲线仪表盘”**，负责在训练过程中持续记录超参配置、每一步的`Loss`等标量数值与硬件负载，并把多场实验的曲线画在同一张图里方便横向对照。目前开源社区与工业界主要有五类代表性方案：

| 评估维度 | **[`TensorBoard`](https://github.com/tensorflow/tensorboard)** | **[`SwanLab`](https://github.com/SwanHubX/SwanLab)** | **[`MLflow Tracking`](https://github.com/mlflow/mlflow)** | **[`Aim`](https://github.com/aimhubio/aim)** | **[`Weights & Biases`](https://github.com/wandb/wandb)** (`W&B`) |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **底层存储与依赖** | **纯无状态进程**，无需数据库，直接扫描共享盘中的`tfevents`二进制日志文件 | 支持本地离线目录直开看板与自托管服务端，轻量易部署 | 依赖关系型数据库（`MySQL / PG`）加对象存储归档服务 | 基于嵌入式高性能列式存储，单机可承载万级指标序列 | 商业私有化服务端或本地`offline`目录归档再同步 |
| **多实验超参对比** | 基础标量曲线叠加，多维超参交叉筛选能力较弱 | **现代交互体验好**，中文与主流微调框架（如[`LLaMA-Factory`](https://github.com/hiyouga/LlamaFactory)）原生集成深 | 参数、指标与模型注册表结构严谨，传统`MLOps`场景普及广 | **擅长大规模超参平行坐标图与数千条长曲线毫秒检索** | 行业生态成熟，[`PyTorch`](https://github.com/pytorch/pytorch)、[`Megatron-LM`](https://github.com/NVIDIA/Megatron-LM)与[`verl`](https://github.com/verl-project/verl)内置上报钩子 |
| **纯断网隔离池适配** | **天然原生支持**（只读挂载共享网盘目录即可直接看图） | **原生支持离线目录直接拉起本地看板，也可事后同步** | 需在隔离网内部署网络可达的`Tracking Server` | 需挂载共享`Aim Repo`目录或部署内网采集服务 | 原生支持`WANDB_MODE=offline`本地落盘，事后经辅助节点`wandb sync`补传 |
| **平台集成定位** | **全工作空间默认兜底（按需只读共享代理）** | **适配现代轻量自托管与离线看板场景** | 兼容已有`MLflow`使用习惯团队的内网对接 | 适配大规模超参搜索（`HPO`）专项对比分析场景 | **通过标准化环境变量双模兼容企业自建与断网离线同步** |

综合上表不难发现，五类工具各有所长，强行让所有算法团队只用某一款工具往往适得其反。因此，本模块采取**“控制面统一管账、可视化前端开放兼容”**的架构策略：由平台底层原生冻结不可变配置快照，用零常驻的按需`TensorBoard`共享代理做默认兜底，同时借助标准化环境变量无缝兼容`SwanLab / MLflow / W&B`的内网直连与断网离线双模。

沿着一场模型实验从**“准备提交 → 运行看图 → 离线收尾 → 智能批量探索”**的自然生命周期，接下来我们分四步层层拆解这套体系的工程落地：先用版本化模板与五元组快照锁死配方复现，再用按需缩零看板与异步解析打通指标底账，接着用在线/离线双模同步把最优权重接入模型血缘，最后把这套结构化底座升级为`AI Agent`驱动的受控智能实验闭环。

## 版本化配置模板与超参Diff复现

![带JSON Schema约束的版本化配置模板、提单瞬间冻结的实验复现五元组不可变快照与跨实验结构化超参Diff及一键克隆重跑机制](https://johng.cn/assets/images/image-1-2074a422f4db6b9f76f3a064001b50e0.webp)

想让一场三个月前跑出的高分实验能够分毫不差地重现，光靠工程师口头约定“好好写实验笔记”是远远不够的。回顾手工提单之所以频繁翻车，根源在于**启动命令本身既容易手抖写错，又在提交后缺乏一份不可篡改的完整现场底片**。为此，大仓`apps/backend/internal/service/template`模块将零散易变的命令行长参数，收口为**“提单前用模板定规矩”**与**“提单瞬间用快照拍底片”**两道递进防线。

### 从手写命令行到版本化启动模板

在传统集群上跑大模型微调或强化学习，工程师常常需要从聊天记录里复制一段几十行的启动脚本，里面密密麻麻塞满了`--lr`、`--warmup_ratio`、并行切分等几十个命令行参数。一旦少抄一个横杠、多敲一个零把学习率放大十倍，或者某天有人顺手改了公共脚本里的默认值，作业就会在无人察觉的情况下跑偏甚至直接训崩。

为此，平台引入了**带`JSON Schema`约束的版本化启动模板（`TemplateRevision`）**：

- **什么是`JSON Schema`参数约束**：[`JSON Schema`](https://json-schema.org/)是行业通用的数据结构校验规范，通俗来说就是一份机器可读的“参数元数据说明书”，用来定义每个参数的名称、数据类型（数字、布尔值、枚举等）及合法取值上下限。需要说明的是，它只定义参数元数据的约束语义，并不限制具体的表述与管理格式——工程中既可以写成`JSON`，也完全可以用`YAML`来维护`Schema`和训练配置，只要元数据定义符合该行业规范即可；前端控制台与后端校验器读取后，就能自动渲染带实时红字校验的表单（例如将学习率卡在合理区间内），把低级拼写和量级手误挡在提交之前；
- **为什么模板必须“版本化且不可变”**：平台与团队负责人将[`Megatron-LM`](https://github.com/NVIDIA/Megatron-LM)、[`DeepSpeed`](https://github.com/deepspeedai/DeepSpeed)、[`LLaMA-Factory`](https://github.com/hiyouga/LlamaFactory)与[`verl`](https://github.com/verl-project/verl)中经过反复验证的稳定启动配方固化为只读模板版本（例如`llama-factory-sft:v3`）。后续若需调整默认配方，只能新发`v4`版本，绝不原地篡改已发布的`v3`，从而保证历史实验引用的模板永远不漂移；同时表单仍保留受控的“高级覆盖参数字典”，既守住底线又不限制算法人员探索前沿新参数的自由。

下面是一份用`YAML`格式维护、遵循`JSON Schema`规范的微调模板参数约束片段：

```yaml
# llama-factory-sft:v3 参数约束元数据（采用 YAML 格式编写，语义遵循 JSON Schema 规范）
type: object
required: [learning_rate, finetuning_type]
properties:
  learning_rate:
    type: number
    minimum: 1.0e-7
    maximum: 1.0e-2
    default: 2.0e-5
    description: 初始学习率
  finetuning_type:
    type: string
    enum: [full, lora, qlora]
    default: lora
    description: 微调方式
  lora_rank:
    type: integer
    minimum: 4
    maximum: 256
    default: 16
    description: LoRA 低秩矩阵维度
```

拿到这份元数据后，前端控制台就能直接渲染出对应的数字输入框与下拉选单；一旦有人手误将`learning_rate`填成`0.2`（超出`maximum`上限），或把`finetuning_type`拼错成`lroa`（不在`enum`枚举内），无论通过网页表单还是`YAML`配置文件提单，都会在入队前被直接拦截并给出明确提示。

### 提单瞬间冻结五元组快照与控制变量复现

有了稳定模板还不够——即使用着同一份`llama-factory-sft:v3`模板，今天拉的代码分支、底座容器镜像和训练语料版本，可能跟上周已经完全不同。为了把“实验当时究竟用了什么”彻底钉死，无论作业是从网页表单、`CLI`命令行还是自动化流水线提交，控制面在落库瞬间都会强制拍下一张不可篡改的“全景底片”——**实验复现五元组快照（`Immutable Run Snapshot`）**：

1. **代码与模板锚点**：锁死`template_revision_id`与用户代码仓的`git_repo_url & git_commit_sha`（精确到某一次代码提交指纹）；如果算法人员是从交互开发工作台的未提交目录直接发起试跑，系统会自动提醒提交或将本地未入库改动打包为工作区补丁摘要，彻底堵住“本地顺手改了两行没`push`”的复现黑洞；
2. **运行环境锚点**：记录经`registry`镜像仓库模块冻结的不可变摘要`repo@sha256:...`——这里刻意不记`:latest`或`:v1`这类可变标签，因为标签随时可能被覆盖重推，只有`sha256`内容指纹才能确保几个月后拉下来的底层`CUDA / PyTorch`依赖库一字不差；
3. **输入物料锚点**：绑定`asset`资产模块中的基座模型版本`model_version_id`以及全部就绪的训练与验证语料集快照`dataset_version_ids`；
4. **归一化完整超参树**：把模板默认值与本次覆盖值合并后，按统一键名排序展开成规范的完整超参`JSON`（涵盖学习率、热身步数、并行切分策略、随机种子`seed`等）。之所以要提前做“归一化展开与排序”，是为了消除“一个靠隐式默认值、一个靠显式传参”带来的表面差异，让后续自动比对精准无误；
5. **并行与硬件池契约**：冻结本次作业的节点数、单机卡数与目标队列拓扑摘要（在分布式训练里，总卡数变化通常会连带改变全局批大小`Global Batch Size`，直接影响梯度收敛轨迹）。

:::tip 什么是“消融实验（Ablation Study）”？
在算法调优里常听到的**消融实验（`Ablation Study`）**，通俗来说就是中学科学课上的**“控制变量法”**——保持代码、语料、镜像、随机种子等其他所有条件纹丝不动，每次只改动**唯一一个变量**（比如只把学习率从`2e-5`降到`1e-5`，或者只开启某项数据清洗策略），以此确认模型效果提升究竟是谁的功劳，避免同时改了五个地方却不知道哪个起了作用。
:::

依托落库冻结的五元组底账，控制台顺理成章地长出了两把日常提效利器：
- **跨实验一键结构化`Diff`**：在列表里同时勾选实验`A`与实验`B`，系统自动把`95%`完全相同的背景参数折叠隐藏，只把真正不同的变更项高亮标出（例如直接提示：*“实验`B`将`lr`从`2e-5`调至`1e-5`，并将训练语料从`domain-sft:v2`升级为`v3`”*），几秒钟就能看清两轮实验的区别；
- **一键克隆重跑（`Clone & Rerun`）**：选中历史上任意一场表现亮眼的实验点击克隆，它的完整五元组锚点会自动精准回填到提单页，工程师只需修改那唯一想测试的目标变量即可发起一场严谨的消融实验。

## 按需只读TensorBoard共享代理设计

![按需唤醒与30分钟自动缩零的只读TensorBoard共享查看器架构、内网在线与纯断网离线双模实验同步及最优Checkpoint模型血缘绑定闭环](https://johng.cn/assets/images/image-2-a2ae638ac42f1d51cdac871488a0459f.webp)

解决了“实验前把配方锁死”的问题，作业正式跑进集群后，紧接着面临第二道坎：**运行过程中怎么看`Loss`曲线，才能既不浪费集群资源，又能让平台后台读懂这些曲线数据**？

### 工作空间级按需缩零只读看板

回到开头提到的痛点：为每个训练作业配一个常驻`TensorBoard Sidecar`太浪费资源。其实只要换一个视角，解法就非常巧妙——同一工作空间下的所有训练容器，原本就已经挂载了同一份`XSKY MeshFS`高速共享网盘。与其让一百个作业各自启动一百个闲置看板，不如把所有作业的日志统一按规范子目录落盘，再为整个工作空间配一个**“人来秒开、人走熄灯”的按需唤醒只读共享查看器**。

这种机制在云原生架构中叫**闲置自动缩零（`Scale-to-Zero`）**，就像大楼走廊里的**声控感应灯**：平时没人打开看板页面时，后台查看器容器副本数为`0`，一核`CPU`也不占；一旦团队里有人点击“查看训练曲线”，代理层立刻在几秒内唤醒一个共享查看器；等大家看完关闭页面超过`30`分钟无人访问，系统再自动把它缩回`0`副本。整个数据流转与唤醒链路如下：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 22, "rankSpacing": 48, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph TrainWrite ["<span style='white-space:nowrap'><b>① 训练运行期规范目录自动落盘（零伴生 Sidecar）</b></span>"]
        direction LR
        Jobs["<b>多组历史与在跑训练作业</b><br/>服务端统一注入 PLATFORM_TENSORBOARD_DIR<br/>与 WANDB_DIR / SWANLAB_LOG_DIR"] ==>|"Rank-0 写入"| ExpFS["<b>XSKY MeshFS 规范实验根路径</b><br/>/workspace/.platform-experiments/&lt;job-id&gt;/<br/>子目录：tb_logs/ · tracker_offline/ · ckpts/"]
    end

    subgraph OnDemand ["<span style='white-space:nowrap'><b>② 按需唤醒只读共享代理与 30 分钟空闲缩零</b></span>"]
        direction LR
        User["<b>同空间算法成员点击查看曲线</b><br/>请求泛域名代理路由"] ==> GW["<b>七层泛域名动态代理</b><br/>校验工作空间只读权限 · 刷新访问时刻<br/>副本为 0 时加单锁秒级扩容至 1"] ==> TB["<b>工作空间共享 TensorBoard / SwanLab 查看器</b><br/>纯 CPU (0-GPU) · readOnly 挂载 .platform-experiments<br/>闲置满 30 分钟由巡检器自动 Scale-to-Zero"]
    end

    ExpFS -.->|"<span style='white-space:nowrap'>只读投影同时勾选对比十余组实验曲线</span>"| TB

    classDef t fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef fs fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef od fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class Jobs t;
    class ExpFS fs;
    class User,GW,TB od;

    style TrainWrite fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style OnDemand fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

这套看似轻巧的共享代理机制，同时带来了三重立竿见影的工程收益：
1. **单空间百场实验自然同屏叠图对比**：在多机分布式训练中，通常由`0`号主进程（`Rank-0`）统一汇总写入`tfevents`事件日志。因为平台把同一空间下所有训练作业的输出路径都规范到了`/workspace/.platform-experiments/<job-id>/tb_logs`，共享查看器只需以`--logdir=/experiments`启动，团队成员就能在页面左侧直接勾选任意十余场历史和正在跑的实验，把它们的`Loss`曲线叠在同一个坐标系里一眼比高下；
2. **严格只读挂载与零算力侵占**：查看器容器固定调度在便宜的通用纯`CPU`节点池（`0-GPU`），绝不抢占昂贵的计算加速卡，并且以`readOnly: true`只读权限挂载实验目录，从内核层面杜绝误删或污染训练检查点的风险；
3. **复用七层泛域名代理与`30`分钟自动缩零**：直接复用[交互式开发工作台](https://johng.cn/ai/thousand-gpu-cluster/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway)已经建好的七层泛域名内存代理完成团队权限校验；当无人访问超过`30`分钟时，由控制面选主运行的单点后台任务（`master_only`巡检器，确保多副本高可用部署下同一时刻仅主节点执行一次，避免重复操作）自动将其`Deployment`副本数缩回`0`，平时常驻资源消耗严格归零。

### Project/Run模型与tfevents标量异步解析

按需只读`TensorBoard`完美解决了“让人眼低成本看曲线”的问题，但如果你站在平台后端的视角往下多想一层，很快会发现一个隐藏瓶颈：**`tfevents`只是写在共享网盘里的二进制事件文件，平台控制面并不知道里面记录的具体数字是多少**。如果控制面读不到结构化指标，控制台的实验列表就没法直接按`eval_loss`从低到高排序，下一篇的运行期资源治理与早停引擎也拿不到实时`Loss`流去做早停止损，更不可能把历史曲线数据喂给后面的`AI Agent`做跨实验自动归纳。

为此，大仓`training/tracker`模块在按需查看器之外，顺势补齐了**两层实验数据账本**与**后台无侵入标量解析管线**：

1. **用`Project / Run`两层模型把零散作业组织成“课题”**：如果只按底层调度作业号`job_id`平铺展示，一个团队跑了一百个任务后列表很快就会乱成一锅粥。平台在工作空间之下抽象出类似“课题文件夹 + 单次试验记录”的两层实体——**`Project`**对应一项连续的算法攻关课题（比如`qwen-code-sft-q4`），**`Run`**对应课题下的每一次具体训练执行。每个`Run`通过数据库唯一约束与训练作业`job_id`（或开发工作台里的小样本试跑记录）**幂等绑定**（即无论回调重试多少次，都不会重复建出脏记录），并自动挂接前文冻结的五元组不可变快照，让同课题下的数十轮迭代天然成组沉淀；
2. **后台按字节书签无侵入尾追解析`tfevents`标量**：这里最关键的工程原则是**绝不强迫算法工程师改动训练代码去接私有埋点`SDK`**。只要训练框架按默认约定往共享网盘`/workspace/.platform-experiments/<job-id>/tb_logs`写日志，控制面上的`master_only`轻量解析协程就会像给一本正在连载的厚书夹上书签一样，记录每个文件上次读到的**字节游标（`byte_offset`）**，每隔`15 ~ 30`秒低频轮询一次（刻意控制频率，防止对`XSKY MeshFS`元数据面制造高频扫描风暴），只把刚刚新追加的几条记录增量解析出来，写入结构化指标表。
   解析落库的核心标量既覆盖常规预训练与微调的`train/loss`（训练损失）、`eval/loss`（验证集损失）、`grad_norm`（梯度范数，反映参数更新是否剧烈震荡）与`lr`（当前学习率），也覆盖强化学习后训练的`rl/reward_mean`（平均奖励分）、`rl/kl`（新旧策略偏离度`KL`散度）与`rl/entropy`（输出策略熵/多样性）。这份持续沉淀下来的结构化数据流，对上能直接撑起控制台实验排行榜，对下则无缝供数给下一篇的[训练运行期资源治理与止损](https://johng.cn/ai/thousand-gpu-cluster/training-runtime-resource-governance-and-stop-loss)引擎，真正实现“零代码侵入的实时`Loss`尖峰与过拟合监测”。

## 双模离线同步与最优权重血缘绑定

![算力池在线直连确定性Run ID免查直跳、纯断网隔离池offline本地落盘与辅助节点事后补传双模适配及防过拟合最优Checkpoint不可变模型血缘绑定闭环](https://johng.cn/assets/images/image-3-e959cd1d9d08d3b5ce0f2091b014bf65.webp)

前面的按需`TensorBoard`与后台标量解析已经为所有作业托好了底——无需改代码、开箱就能看曲线、还能自动做早停监测。但在真实研发中，许多算法工程师习惯使用交互更现代的[`SwanLab`](https://github.com/SwanHubX/SwanLab)、[`MLflow`](https://github.com/mlflow/mlflow)或[`Weights & Biases`](https://github.com/wandb/wandb)（`W&B`），来做多维超参交叉筛选、查看系统遥测并沉淀团队实验报告。

可一旦把这些第三方跟踪工具搬进企业级多算力池生产集群，立刻会撞上两道非常现实的坎：**一是不同算力池的网络权限天差地别**——日常开发池通常能直连内网自托管看板，而核心高密预训练池往往为了数据防泄漏实行物理断网隔离；**二是“看图”和“选权重”经常两张皮**——曲线看得明明白白，最后去共享网盘挑模型文件注册入库时，全靠人工手动核对目录路径，既容易选错步数，又弄丢了背后的实验证据。围绕这两道坎，平台分两步把网络差异与资产血缘彻底闭合。

### 在线直连与断网离线的双模自动适配

想让算法工程师写同一份训练代码，无论被调度到内网研发池还是纯断网隔离池都能丝滑跑通，核心思路是**把网络环境判断收口到平台侧，由作业注入器按“算力池网络连通画像”自动注入不同的环境变量**。所谓“算力池网络连通画像”，其实就是平台在纳管每个计算集群时预先打好的网络标签——明确标记该集群究竟能不能访问企业内网实验看板服务。在作业启动前，注入器会自动在以下两种模式间无感切换：

- **模式一：内网连通算力池——自动注入确定性`Run ID`，实现“免查直跳”**
  用过第三方实验看板的同学往往遇到过一个尴尬：训练脚本跑起来后，外部看板服务会随机生成一个毫无规律的随机串作为`Run ID`（比如`a7x9k2`），平台控制面必须反复调用外部接口轮询反查，才能在任务详情页里挂上对应的看板链接。
  本平台的做法非常直接——既然作业提交时控制面已经生成了全局唯一的`job-id`，注入器便直接把内网自托管`SwanLab / W&B / MLflow Server`的服务端地址、从当前命名空间加密凭证（`Kubernetes Secret`，防止密钥明文暴露在代码或日志里）引用的`API Key`、`PROJECT=<workspace>`，以及**与作业号严格一致的确定性`RUN_ID=<job-id>`**一并注入训练容器。这就像提前给快递贴好了统一单号：任务刚创建、甚至容器还没拉起，控制台详情页就已经能零轮询地拼出精准直达链接`https://tracker.ai.internal/<workspace>/runs/<job-id>`，工程师一点即达。
- **模式二：纯断网隔离算力池——自动切`offline`本地落盘 + 辅助节点事后补传**
  在严禁访问任何外部服务的纯物理断网预训练池中，如果训练脚本还按默认方式硬连看板服务端，轻则疯狂超时报错、重则拖慢甚至卡死整个训练进程。
  此时注入器会自动写入`WANDB_MODE=offline`与`SWANLAB_MODE=offline`，并把离线输出路径指向共享网盘规范目录`/workspace/.platform-experiments/<job-id>/tracker_offline/`。打个比方，这相当于把**“实时联网直播”自动切换为“本地高清录播”**——训练过程中的全量标量、超参配置和硬件遥测全部安静地落盘到共享存储，零外网依赖、对计算吞吐零干扰。等到作业跑完或到达关键阶段里程碑时，运维或算法人员只需在具备跨网白名单权限的辅助管理节点执行一行批量补传命令（`wandb sync`），或直接在开发工作台拉起本地多实验对比看板（`swanlab watch`），就能`100%`无损还原全部交互图表。

下面用一张对照表直观梳理两种模式的分工差异：

| 适配维度 | 内网连通算力池（在线直连模式） | 纯断网隔离算力池（离线落盘补传模式） |
| :--- | :--- | :--- |
| **注入器自动配置** | 内网服务端地址、`Secret`引用`API Key`、`PROJECT=<workspace>`、确定性`RUN_ID=<job-id>` | `WANDB_MODE=offline`、`SWANLAB_MODE=offline`及共享网盘路径`tracker_offline/` |
| **训练期数据流向** | 标量指标与硬件遥测实时推送至内网自托管`SwanLab / W&B / MLflow`服务 | 全量指标与遥测纯本地高速落盘至`XSKY MeshFS`，零外网依赖、零阻塞风险 |
| **看板查看与还原** | 控制台依据确定性`RUN_ID`免轮询直拼深度链接，作业创建即直达 | 阶段里程碑或完结后，在跨网白名单辅助节点执行`wandb sync`补传或`swanlab watch`原地看图 |

### 从最优实验曲线到模型资产的血缘闭环

曲线看明白了，紧接着就要面对实验收尾最关键的一步：**挑出表现最好的模型权重，正式注册成可评测、可部署的模型资产**。

这里有一个算法新手最容易踩的认知误区——**“训练跑完的最后一步，并不一定是效果最好的一步”**。在持续数天的大模型训练里，框架通常会每隔`500 Step`往共享网盘存一次模型权重快照（检查点`Checkpoint`，例如`checkpoint-1000`、`checkpoint-1500`、`checkpoint-2000`）。随着训练步数拉长，模型很容易进入**过拟合（`Overfitting`）**状态——通俗说就是把训练题死记硬背滚瓜烂熟，导致训练集`train_loss`一路漂亮地往下跌，可一旦拿到没见过的验证集上做测试，`eval_loss`反而在`checkpoint-1500`触底之后掉头向上反弹。如果稀里糊涂把最后的`checkpoint-2000`推去上线，线上真实效果反而更差。

为了彻底消除“看曲线挑一步、切去网盘手动抄目录注册、事后查不清来路”的断层，平台在实验跟踪模块（`tracker`）与模型资产模块（`asset`）之间打通了标准化血缘契约。你可以把**模型资产血缘（`Model Lineage`）**理解成每个候选模型的**“出生证明 + 考试成绩单”**：
- 当工程师在实验详情页横向对比`eval_loss`拐点或`reward_mean`峰值，选中真正最优的那一步检查点（例如`checkpoint-1500`）并点击**“注册候选模型”**时，控制面不仅会登记该权重目录的路径，还会把这次实验的**五元组复现快照摘要**（哪版代码、镜像、基座与语料）、**实验`run_id`**以及**第`1500`步的关键指标成绩单**原子写入`asset_versions`不可变血缘树中；
- 下游独立评测流水线接棒提测时，既能精准拉取这一步权重，又能顺着血缘树一键反查它的完整“前世今生”，让后续线上回溯与合规审计有据可查。

## Agent驱动的智能实验管理与超参闭环

![Agent驱动的智能实验管理与超参闭环：三道基线可比性护栏阻断跨基座与跨词表误判Loss、有界超参搜索矩阵四重熔断与ASHA早剪枝及DevBox到批量训练四阶人机协同飞轮](https://johng.cn/assets/images/image-4-fb5d49a2b56e6f0b8e082e054263d476.webp)

走到这里，单人或小团队日常做实验的三件事——**配方可复现、曲线看得清、最优权重有血缘**——已经全部打通。此时一个顺理成章的新问题摆在了面前：**每天反复改学习率、盯`Loss`曲线、写多轮消融总结这些高重复工作，能不能交给`AI Agent`（智能体）来协助分担**？

好消息是，前几节沉淀下来的“不可变五元组快照 + `Project / Run`实验账本 + 后台异步解析的结构化标量流”，恰好为`AI Agent`铺平了“读得懂参数、看得见曲线”的数据地基。但让`AI Agent`走进昂贵的`GPU`训练集群，绝不能简单接个对话机器人就放任它自由发挥——**既要防止它（也防止人类）拿错基线瞎比`Loss`得出错误结论，又要给自动搜参套上并发与预算的“紧箍咒”防止烧穿算力账单，还要守住“关键写操作由人拍板”的安全红线**。围绕这三层诉求，平台补齐了三项环环相扣的工程能力。

### 跨实验差异归纳与跨基座不可比预警

在多轮对比实验中，前文的超参`Diff`能清晰列出参数变动，但无论是一线算法新人还是自动分析曲线的`AI Agent`，都极容易踩进一个隐蔽的认知陷阱——**把根本不在同一把尺子上的两次实验，直接放在一起比`Loss`大小**。

为什么不能拿所有实验的`eval_loss`直接排座次？用“考场计分口径”打个比方，三类最常见的失真瞬间就能想明白：

- **父基座模型版本不同（`base_model_version_id`不一致）**：不同参数规模或不同预训练底座的初始损失分布起点本就不一样，直接拿`Base-A`微调的`Loss = 1.4`和`Base-B`微调的`Loss = 1.6`比高低，就像拿两套不同难度起跑线的测试分数硬分胜负，毫无意义；
- **分词器与词表摘要不同（`tokenizer_digest`不一致）**：大模型处理文字前，先要由**分词器（`Tokenizer`）**把句子切分成一个个最小编号单元（`Token`）。想象把同一篇`1000`字的文章拿去考试，A老师按“每个字算一题”切分，B老师按“每个词组算一题”切分——词表越大、切分越粗，单个`Token`承载的信息量（专业术语叫**单`Token`信息熵**）就越高，预测下一个`Token`本身就更难，算出来的平均每`Token`损失（`token-level Loss`）数值天然会偏高。如果换了词表还拿`token-level Loss`比大小，很容易把更强的模型误判为更差；
- **验证集快照版本不同（`eval_dataset_version_id`不一致）**：如果迭代到一半悄悄换了一版更简单的验证集，就算模型能力原地踏步，`eval_loss`也会漂亮地下滑——这种由考卷更换导致的假性进步，称为**验证集基线漂移**。

因此，平台在多实验对比接口与`Agent`分析工具中内置了**可比性护栏（`Comparability Guard`）**：只要执行横向排序或让`Agent`生成多轮消融总结，系统会先强制比对所有入选`Run`五元组快照中的上述**三道基线锚点**。一旦发现任意锚点不一致，控制台对比视图与`Agent`实验分析报告都会拉响醒目的**「跨基座 / 跨词表 / 跨验证集不可比风险预警」**，阻止误导性的`Loss`排序选优，并提示改用统一题库的下游独立评测基准（如独立`eval`评测平台的代码通过率、数学解题准确率等端到端业务得分）来做最终裁决。

### 有界超参搜索矩阵编排与早剪枝熔断

理清了“怎么科学地比实验”，下一个高频提效场景就是**批量探索多组超参**。做模型微调或强化学习对齐时，学习率、权重衰减、`LoRA Rank`、`GRPO`采样组大小等超参之间往往互相牵制，靠人工一次改一个、等跑完再改下一个效率太低。行业里把“按预设范围自动生成多组候选参数并批量试错择优”的机制，称为**超参搜索（`HPO`，Hyperparameter Optimization）**。

平台基于版本化启动模板提供**有界超参搜索矩阵（`Bounded HPO Sweep`）**编排能力——底层搜索算法可按需接入开源[`Optuna`](https://github.com/optuna/optuna)（支持网格穷举，也支持根据历史得分智能推断下一组高潜力参数的贝叶斯优化采样器），或对接云原生[`Kubeflow Katib`](https://github.com/kubeflow/katib)试验控制器。

但请注意标题里最核心的两个字——**“有界”**。在共享算力集群里，无边界的自动搜参非常危险：一旦脚本或`Agent`一口气把`12`组多机任务全塞进队列，瞬间就会堵死整个团队的算力通道，甚至整夜空烧上千张卡时。为此，控制面强制给每一次超参搜索矩阵套上**四重“安全紧箍咒”**：

1. **最大并发试验数限制（`max_concurrency`）**：类似餐厅的“限量叫号制”——哪怕搜索矩阵规划了`12`组候选超参，也限定同时在队列里最多只跑`2`组，跑完或淘汰一组后再顺位递补下一组，绝不霸占整个训练池饿死队友作业；
2. **总卡时预算硬熔断（`max_gpu_hours`）**：这里的“卡时”即`使用GPU卡数 × 运行小时数`（例如`8`张卡跑`10`小时就是`80`卡时）。控制器实时联动`FinOps`计量底账，只要该`Sweep`已消耗等效卡时加上下一组预估卡时超出预算上限，立即拉闸熔断、停止派发新试验；
3. **单试验最大步数与`5D`显存前置预检**：所有候选子试验在真正入队占卡前，都会自动过一遍`5D`显存拓扑预检器，把那些因为把微批尺寸（`micro_batch_size`）调太大而必然爆显存（`OOM`）的无效组合提前拦在门外，避免白白排队与冷启动；
4. **联动早停引擎实施早剪枝（`Early Pruning`）**：依托后台异步解析落库的`eval_loss`标量流，借鉴`Successive Halving / ASHA`（连续减半异步淘汰算法）的**“体育淘汰赛”**思路——不必傻等所有`12`名选手都跑完全程马拉松才分胜负，在`200`步、`500`步等预设里程碑节点横向对比当前在跑试验的成绩；在用户创建`Sweep`显式开启授权的前提下，对那些显著落后于领先分位且毫无追赶趋势的劣质试验执行**自动早停剪枝**，立即释放昂贵显卡供下一组更有希望的候选超参接力。

### DevBox到批量训练的Agent实验闭环

把前面每一块拼图全部咬合在一起——从交互式开发工作台（`DevBox`）、供`Agent`稳定解析结构化结果的`platform-cli`双流契约（标准输出吐机器可读`JSON`、标准错误吐人类日志）、“先出计划 → 人类确认 → 再由确定性接口执行”的`Plan-Confirm-Apply`受控自治机制，到后台异步标量解析与早停剪枝——算法工程师就可以与`AI Agent`默契配合，运转起一条**“假设验证 → 规模探索 → 早停止损 → 归纳定稿”**的端到端智能实验飞轮：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 460, "nodeSpacing": 20, "rankSpacing": 40, "padding": 14}}}%%
flowchart LR
    S1["<b>① DevBox 代码改动与冒烟</b><br/>小样本前向与数据加载验证<br/>确认无显存溢出与 NaN"] ==> S2["<b>② 预检与受控提单</b><br/>platform-cli 5D 干跑预检<br/>Plan-Confirm-Apply 批复 Sweep"]
    S2 ==> S3["<b>③ 标量解析与早停监测</b><br/>异步解析 tfevents 标量流<br/>监测 Loss 尖峰与落后试验早剪枝"]
    S3 ==> S4["<b>④ 可比性校验与归档晋升</b><br/>跨基座不可比预警 · 自动超参 Diff<br/>锁定最优 Checkpoint 写入血缘"]
    S4 -.->|"基于消融结论提出下一轮假设"| S1

    classDef c1 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#F0FDFA,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c4 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class S1 c1;
    class S2 c2;
    class S3 c3;
    class S4 c4;
```

沿着上面这四个阶段，我们可以清晰看到一次真实的人机协同实验是如何一步步推进的：
1. **`DevBox`代码改动与小样本冒烟**：所谓“冒烟测试”，源自硬件通电先看会不会冒烟的习惯；在模型研发中指先在开发工作台用极少量样本跑通几步前向与反向传播，确认代码无语法报错、数据能正常读取、没有爆显存或`NaN`数值崩溃，避免把带低级`Bug`的代码直接丢进多机大集群空转；
2. **干跑预检与受控提单**：`Agent`通过`platform-cli`调用平台`5D`干跑（`Dry-Run`，即不真占显卡、先模拟测算显存与配额是否合规）完成校验，整理出附带并发上限与总卡时预估的有界`Sweep`草案（`Plan`），经人类工程师审核确认（`Confirm`）后由确定性接口正式提交（`Apply`）；
3. **标量解析与早停监测**：训练跑起来后，后台持续解析`tfevents`标量流，`Agent`协助盯盘`Loss`尖峰并在授权范围内对落后试验实施早剪枝止损；
4. **可比性校验与归档晋升**：试验陆续收尾后，系统自动先过三道可比性护栏、输出多轮超参`Diff`摘要，辅助工程师锁定验证集最优`Checkpoint`写入不可变模型血缘，并基于本轮消融结论顺势提出下一轮调优假设。

整条飞轮里职责划得非常清楚：**`Agent`负责高重复性的配方组装、干跑校验、曲线盯盘与差异总结，而队列配额校验、卡时预算熔断、跨口径不可比拦截以及最终写操作批复，全部由控制面确定性代码与人类工程师共同守住边界**——既把单人实验吞吐放大数倍，又不牺牲生产集群的工程可控性。

## 实验复现、可比性校验与预算熔断参考代码

### 超参Diff与按需缩零共享看板代理

下面给出大仓`apps/backend/internal/service/template`与`training/tracker`中，实现**两次实验结构化超参`Diff`计算**以及**带并发防击穿与`30`分钟自动缩零的按需`TensorBoard`共享代理控制器**核心`Go 1.24+`参考代码。阅读时可以重点关注两个工程细节：一是`DiffExperimentParams`先对并集键名排序，确保前后端对比展示顺序稳定；二是`ReapIdleViewers`在缩容成功后会加锁做一次**二次活跃时间校验**，防止正在执行缩零的瞬间恰好有新用户点开看板而误删活跃时间戳。

```go
// apps/backend/internal/service/training/tracker/repro_and_hub_ref.go —— 实验超参结构化 Diff 与按需缩零看板代理参考示例
package tracker

import (
	"context"
	"fmt"
	"reflect"
	"sort"
	"sync"
	"time"
)

type ParamDiffItem struct {
	Key      string `json:"key"`
	LeftVal  any    `json:"leftVal"`
	RightVal any    `json:"rightVal"`
}

// DiffExperimentParams 对比两次训练实验的冻结超参字典，仅输出发生变更的关键变量以辅助消融归因
func DiffExperimentParams(left, right map[string]any) []ParamDiffItem {
	keysMap := make(map[string]struct{}, len(left)+len(right))
	for k := range left {
		keysMap[k] = struct{}{}
	}
	for k := range right {
		keysMap[k] = struct{}{}
	}
	keys := make([]string, 0, len(keysMap))
	for k := range keysMap {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	var diffs []ParamDiffItem
	for _, k := range keys {
		lv, lok := left[k]
		rv, rok := right[k]
		if !lok || !rok || !reflect.DeepEqual(lv, rv) {
			diffs = append(diffs, ParamDiffItem{Key: k, LeftVal: lv, RightVal: rv})
		}
	}
	return diffs
}

type ViewerDeployer interface {
	EnsureViewerScaledUp(ctx context.Context, workspaceNS string) (serviceEndpoint string, err error)
	ScaleViewerToZero(ctx context.Context, workspaceNS string) error
}

// OnDemandBoardHub 管理各工作空间只读共享 TensorBoard 实例的按需单锁拉起与闲置 30 分钟自动缩零
type OnDemandBoardHub struct {
	mu         sync.Mutex
	lastAccess map[string]time.Time
	idleTTL    time.Duration
	deployer   ViewerDeployer
}

func NewOnDemandBoardHub(d ViewerDeployer, idleTTL time.Duration) *OnDemandBoardHub {
	if idleTTL <= 0 {
		idleTTL = 30 * time.Minute
	}
	return &OnDemandBoardHub{
		lastAccess: make(map[string]time.Time),
		idleTTL:    idleTTL,
		deployer:   d,
	}
}

// TouchAndResolveUpstream 在七层泛域名代理收到看板请求时刷新活跃时刻，若处于缩零态则透明唤醒只读查看器
func (h *OnDemandBoardHub) TouchAndResolveUpstream(ctx context.Context, workspaceNS string) (string, error) {
	if workspaceNS == "" {
		return "", fmt.Errorf("empty workspace namespace")
	}
	h.mu.Lock()
	h.lastAccess[workspaceNS] = time.Now()
	h.mu.Unlock()

	return h.deployer.EnsureViewerScaledUp(ctx, workspaceNS)
}

// ReapIdleViewers 由控制面 master_only 定时任务每 5 分钟调用，自动将超过 30 分钟无人查看的实例缩容至 0
func (h *OnDemandBoardHub) ReapIdleViewers(ctx context.Context, now time.Time) []string {
	h.mu.Lock()
	var expired []string
	for ws, ts := range h.lastAccess {
		if now.Sub(ts) >= h.idleTTL {
			expired = append(expired, ws)
		}
	}
	h.mu.Unlock()

	var scaledDown []string
	for _, ws := range expired {
		if err := h.deployer.ScaleViewerToZero(ctx, ws); err == nil {
			h.mu.Lock()
			// 二次校验清理期间无新用户请求进入，防止竞态误删活跃标记
			if ts, ok := h.lastAccess[ws]; ok && now.Sub(ts) >= h.idleTTL {
				delete(h.lastAccess, ws)
			}
			h.mu.Unlock()
			scaledDown = append(scaledDown, ws)
		}
	}
	return scaledDown
}
```

### 跨基座不可比预警与有界超参搜索熔断

下面给出大仓`apps/backend/internal/service/training/tracker/sweep_guard_ref.go`中，实现**多实验跨基座、跨词表与跨验证集不可比主动预警**，以及**有界超参搜索并发上限与总卡时预算硬熔断**的核心`Go 1.24+`参考代码。两段校验逻辑均以纯确定性代码运行在控制面，不受模型幻觉影响，是`Agent`自主调优的安全底线。

```go
// apps/backend/internal/service/training/tracker/sweep_guard_ref.go —— 跨基座不可比校验与有界超参搜索预算熔断参考示例
package tracker

import "fmt"

type RunBaselineAnchor struct {
	RunID             string
	BaseModelVersion  string // 五元组冻结的父基座模型版本 ID
	TokenizerDigest   string // 分词器与词表不可变摘要
	EvalDatasetSnapID string // 验证集快照 ID
}

type ComparabilityReport struct {
	Comparable bool     `json:"comparable"`
	Warnings   []string `json:"warnings,omitempty"`
}

// CheckRunComparability 校验多轮实验是否共享一致的基座、词表与验证集基线，阻断跨口径误判 Loss
func CheckRunComparability(runs []RunBaselineAnchor) ComparabilityReport {
	if len(runs) <= 1 {
		return ComparabilityReport{Comparable: true}
	}
	ref := runs[0]
	var warns []string
	var diffBase, diffTok, diffEval bool

	for _, r := range runs[1:] {
		if r.BaseModelVersion != ref.BaseModelVersion && !diffBase {
			diffBase = true
			warns = append(warns, fmt.Sprintf("检测到跨基座模型对比（%s vs %s），不同基座的 Loss 绝对值不可直接横向比较，请改用独立评测基准得分裁决", ref.BaseModelVersion, r.BaseModelVersion))
		}
		if r.TokenizerDigest != ref.TokenizerDigest && !diffTok {
			diffTok = true
			warns = append(warns, "检测到分词器/词表摘要不一致，token-level Loss 与困惑度口径失真，禁止直接按 Loss 排序选优")
		}
		if r.EvalDatasetSnapID != ref.EvalDatasetSnapID && !diffEval {
			diffEval = true
			warns = append(warns, fmt.Sprintf("检测到验证集快照漂移（%s vs %s），eval_loss 指标基线不可比", ref.EvalDatasetSnapID, r.EvalDatasetSnapID))
		}
	}
	return ComparabilityReport{Comparable: len(warns) == 0, Warnings: warns}
}

type BoundedSweepPolicy struct {
	MaxConcurrency int     // 同一超参搜索矩阵允许并发运行的试验上限，防打满团队队列
	MaxTotalTrials int     // 试验总次数上限
	MaxGPUHours    float64 // 联动 FinOps 的总等效卡时硬预算上限
}

type SweepRuntimeState struct {
	RunningTrials   int
	LaunchedTrials  int
	ConsumedGPUHrs  float64
	NextTrialEstHrs float64
}

// CanLaunchNextTrial 在派发下一组候选超参前执行并发数、总试验数与总卡时预算三重硬熔断校验
func CanLaunchNextTrial(pol BoundedSweepPolicy, st SweepRuntimeState) error {
	if pol.MaxConcurrency > 0 && st.RunningTrials >= pol.MaxConcurrency {
		return fmt.Errorf("已达并发上限 (%d/%d)，等待当前在跑试验结束或触发早剪枝后顺位补入", st.RunningTrials, pol.MaxConcurrency)
	}
	if pol.MaxTotalTrials > 0 && st.LaunchedTrials >= pol.MaxTotalTrials {
		return fmt.Errorf("已达矩阵总试验上限 (%d)，停止继续探索", pol.MaxTotalTrials)
	}
	if pol.MaxGPUHours > 0 && st.ConsumedGPUHrs+st.NextTrialEstHrs > pol.MaxGPUHours {
		return fmt.Errorf("总卡时预算硬熔断：已消耗 %.1f 卡时 + 本次预估 %.1f 卡时超出上限 %.1f 卡时",
			st.ConsumedGPUHrs, st.NextTrialEstHrs, pol.MaxGPUHours)
	}
	return nil
}
```

### 隔离池离线实验补传与本地看板拉起

对于运行在纯断网隔离算力池中的训练作业，待任务结束或到达阶段里程碑后，可在具备跨网白名单权限的`Ubuntu 26.04 LTS`辅助管理节点或开发工作台中，用以下两条命令将共享网盘里的离线落盘目录一键还原为完整交互图表：

```bash
# 1. 将隔离训练池离线落盘的 W&B 实验目录批量补传至企业内网自托管服务
export WANDB_BASE_URL="https://wandb.ai.internal"
wandb sync --include-offline /data/hpc/workspaces/ws-llm/.platform-experiments/job-20261215-72b/wandb/offline-run-*

# 2. 或在开发工作台直接对共享网盘离线目录一键拉起 SwanLab 本地多实验对比看板（经七层泛域名代理即开即看）
swanlab watch /workspace/.platform-experiments --host 0.0.0.0 --port 5092
```

## 总结

沿着一场大模型实验从提单、看图、收尾到规模化调优的完整生命周期，实验跟踪与配置复现模块帮助研发团队彻底告别了“手抄目录、盲目重跑与常驻浪费”的草莽阶段：

1. **以版本化模板与五元组快照锁死复现底账**：用`JSON Schema`版本化模板拦截提单手误，并在提交瞬间将代码`Git Commit`、冻结`@sha256`镜像、输入语料快照、归一化超参树与硬件拓扑契约原子落库，原生支撑结构化超参`Diff`与一键控制变量消融重跑（`Clone & Rerun`）。
2. **用按需缩零共享查看器与后台标量解析双管齐下**：统一规范`/workspace/.platform-experiments/<job-id>`共享网盘目录，既借纯`CPU`只读按需代理实现闲置`30`分钟自动缩零，又通过`Project / Run`模型与字节游标增量`tfevents`解析，为早停监测、排行榜与`Agent`分析提供零代码侵入的结构化指标底座。
3. **打通在线/离线双模同步及最优`Checkpoint`资产血缘**：按算力池网络连通画像自动切换模式——内网连通池注入确定性`RUN_ID`免查直跳、纯断网隔离池自动切`offline`落盘并支持事后一键还原；实验收尾时直接从曲线最优拐点锁定防过拟合检查点，连同五元组快照与指标成绩单原子写入`asset`模型血缘树。
4. **落地可比性护栏与`Agent`有界超参实验闭环**：通过跨基座、跨词表与跨验证集三道不可比护栏阻断误导性`Loss`对比，依托并发上限、卡时预算熔断、`5D`显存预检与早剪枝淘汰机制安全编排有界超参搜索矩阵，打通从`DevBox`小样本冒烟到批量选优的人机协同实验飞轮。

至此，前两篇已经分别打通了底层算力态/日志事件可观测，以及业务侧的`tfevents`无侵入标量解析与实验模型。拿到这两路实时数据后，平台便具备了在作业运行期主动识别静默僵死、申多用少、训练动力学发散与时长存储越界的能力——下一篇我们将深入拆解[训练运行期资源治理与止损：僵死空烧检测、动力学早停与边界熔断](https://johng.cn/ai/thousand-gpu-cluster/training-runtime-resource-governance-and-stop-loss)，系统落地防误杀豁免闸门、`L0 ~ L3`分级处置状态机与差异化优雅退场设计。

## 参考资料

- [TensorBoard Official Repository & PyTorch SummaryWriter Guide](https://github.com/tensorflow/tensorboard)
- [SwanLab: Open-Source AI Experiment Tracking & Offline Dashboard](https://github.com/SwanHubX/SwanLab)
- [Weights & Biases Documentation: Self-Managed Server & Offline Sync Workflow](https://docs.wandb.ai/guides/hosting/)
- [MLflow Tracking: Open-Source Experiment Parameters & Metrics Management](https://mlflow.org/docs/latest/ml/tracking/)
- [Aim: Supercharged Open-Source AI Metadata & High-Dimensional Run Explorer](https://github.com/aimhubio/aim)
- [PyTorch Official Repository](https://github.com/pytorch/pytorch)
- [NVIDIA Megatron-LM: Ongoing Research Training Transformer Models at Scale](https://github.com/NVIDIA/Megatron-LM)
- [DeepSpeed: Deep Learning Optimization Library](https://github.com/deepspeedai/DeepSpeed)
- [LLaMA-Factory: Unified Efficient Fine-Tuning of 100+ LLMs & Experiment Loggers](https://github.com/hiyouga/LlamaFactory)
- [verl: Volcano Engine Reinforcement Learning for LLMs](https://github.com/verl-project/verl)
- [Optuna: A Next-Generation Hyperparameter Optimization Framework](https://github.com/optuna/optuna)
- [Kubeflow Katib: Cloud-Native Hyperparameter Tuning & Early Stopping](https://github.com/kubeflow/katib)
- [JSON Schema Official Specification & Documentation](https://json-schema.org/)
