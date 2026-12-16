---
slug: "/ai/thousand-gpu-cluster/experiment-tracking-templates-tensorboard-and-lineage"
title: "54 | 实验跟踪与配置复现：版本化模板、按需TensorBoard与离线血缘闭环"
hide_title: true
keywords:
  - 千卡集群实战
  - 实验跟踪管理
  - 训练配置复现
  - 版本化参数模板
  - 超参Diff对比
  - 一键克隆重跑
  - TensorBoard按需代理
  - Scale-to-Zero缩零
  - SwanLab实验看板
  - MLflow Tracking
  - Weights and Biases
  - W&B离线同步
  - 最优Checkpoint绑定
  - 模型实验血缘
  - Project与Run实验模型
  - tfevents标量解析
  - 跨基座不可比预警
  - 有界超参搜索HPO
  - Agent实验闭环
  - Ubuntu 26.04实践
description: "高频训练迭代中，手工记目录、伴生常驻看板与隔离断网易致超参失溯、标量黑盒与跨基座误判。对比主流跟踪方案，设计版本化模板与Project/Run模型、按需缩零看板与tfevents异步解析、有界超参搜索及Agent实验闭环。"
toc_max_heading_level: 3
date: "2026-12-15"
last_update:
  date: "2026-12-16"
---

## 实验失溯痛点与跟踪方案选型

![大模型高频算法迭代三大实验失溯痛点、五大主流实验跟踪工具横向选型对比及平台开放双模跟踪架构收敛定位](<assets/实验跟踪与配置复现：版本化模板、按需TensorBoard与离线血缘闭环/image.webp>)

上一篇解决了单次多机分布式训练作业“跑得通、查得清”的排障诊断问题。但在真实的大模型算法迭代中，**好模型从来不是跑一次跑出来的，而是从几十乃至上百组不同学习率退火策略、语料混合配比（`Data Mixing`）、`LoRA Rank`与`GRPO`奖励权重的对比实验中筛选出来的**。

### 高频迭代中的三类实验失溯痛点

若平台缺乏体系化的**实验跟踪与配置复现模块（大仓`apps/backend/internal/service/template`与`training/tracker`模块）**，算法团队在高频实验期很快就会陷入三类管理混乱：

- **手工目录命名导致“最优模型三个月后无法复现”**：工程师习惯靠文件夹命名记录实验（如`qwen_sft_lr2e5_v3_fix_final2`），一旦人员变动或时隔数周，根本查不清当时究竟用了哪个`Git Commit`、哪版语料快照、哪个容器镜像标签以及修改了哪几个隐蔽环境变量；
- **为每个训练任务伴生常驻`TensorBoard Sidecar`造成海量资源空耗**：不少早期平台每提交一个训练作业就顺带拉起一个专属`TensorBoard`容器并分配独立端口——几百个历史实验挂在集群里长期无人查看，白白消耗数百核`CPU`、内存与集群`Service / Pod IP`配额；
- **断网安全隔离算力池中实验曲线与产出权重彻底脱钩**：核心预训练与对齐集群出于数据安全合规往往严禁访问公网，云端托管实验服务直接断联；同时实验看板里的`Loss / Reward`最低点与共享网盘上十几个阶段的`step-xxxx`检查点目录全靠人工肉眼对照，极易在注册资产时选错步数版本。

### 五大主流实验跟踪与可视化工具选型对比

围绕训练指标曲线可视化与多实验超参对比，开源社区与工业界主要有五类代表性方案：

| 评估维度 | **[`TensorBoard`](https://github.com/tensorflow/tensorboard)** | **[`SwanLab`](https://github.com/SwanHubX/SwanLab)** | **[`MLflow Tracking`](https://github.com/mlflow/mlflow)** | **[`Aim`](https://github.com/aimhubio/aim)** | **[`Weights & Biases`](https://github.com/wandb/wandb)** (`W&B`) |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **底层存储与依赖** | **纯无状态进程**，零数据库直接扫描共享盘`tfevents`文件 | 支持本地/离线目录看板与自托管服务端，轻量易部署 | 依赖关系库（`MySQL / PG`）加对象存储归档服务 | 基于嵌入式高性能列式存储，单机可承载万级序列 | 商业私有化重型服务或本地`offline`文件归档同步 |
| **多实验超参对比** | 基础标量叠加，多维超参交叉过滤较弱 | **现代交互体验好**，中文与主流微调框架（如[`LLaMA-Factory`](https://github.com/hiyouga/LlamaFactory)）原生集成深 | 参数、指标与模型注册表结构严谨，传统`MLOps`普及广 | **擅长大规模超参平行坐标图与数千条长曲线毫秒检索** | 行业生态丰富，`PyTorch / Megatron / verl`原生内置钩子 |
| **纯断网隔离池适配** | **天然原生支持**（只读挂载共享网盘即看） | **原生支持离线目录直接启动本地看板或事后同步** | 需在隔离网内部署可达的`Tracking Server` | 需挂载共享`Aim Repo`目录或内网采集服务 | 原生支持`WANDB_MODE=offline`落盘，辅助节点事后`wandb sync` |
| **集成定位与策略** | **全工作空间默认兜底（按需只读共享代理）** | **现代轻量自托管与离线看板优选集成生态** | 兼容已有`MLflow`习惯团队的内网对接 | 大规模超参搜索（`HPP`）专项分析可选工具 | **通过标准化环境变量双模兼容企业自建与离线同步** |

综合上表特性，本模块采取**“控制面原生托管不可变配置快照 + 内嵌零常驻按需`TensorBoard`共享代理兜底 + 标准化环境变量无缝兼容`SwanLab / MLflow / W&B`内网直连与断网离线双模”**的开放架构，既不绑死算法工程师偏好的可视化习惯，又保证平台底账拥有`100%`可复现的配置与权重血缘。

## 版本化配置模板与超参Diff复现

![带JSON Schema约束的版本化配置模板、提单瞬间冻结的实验复现五元组不可变快照与跨实验结构化超参Diff及一键克隆重跑机制](<assets/实验跟踪与配置复现：版本化模板、按需TensorBoard与离线血缘闭环/image-1.webp>)

在大仓`apps/backend/internal/service/template`模块中，我们将易变且容易拼写出错的命令行长参数收敛为两层不可变工程实体：

1. **带`JSON Schema`约束的版本化启动模板（`TemplateRevision`）**：平台与团队负责人将[`Megatron-LM`](https://github.com/NVIDIA/Megatron-LM)、[`DeepSpeed`](https://github.com/deepspeedai/DeepSpeed)、[`LLaMA-Factory`](https://github.com/hiyouga/LlamaFactory)与[`verl`](https://github.com/verl-project/verl)的经过验证的启动配方固化为不可变模板版本（如`llama-factory-sft:v3`）。前端基于模板声明的`Schema`自动渲染带类型范围校验的表单，同时保留受控的“高级覆盖参数字典”满足探索需求。
2. **提单瞬间冻结五元组实验复现快照（`Immutable Run Snapshot`）**：无论作业从模板表单、`CLI`还是流水线发起，控制面在落库时强制拍下不可篡改的**实验复现五元组**：
   - **代码与模板锚点**：`template_revision_id` + 用户代码仓`git_repo_url & git_commit_sha`（若从开发工作台未提交目录发起，自动提示或打包工作区补丁摘要）；
   - **运行环境锚点**：经`registry`模块冻结的容器镜像`repo@sha256:...`不可变摘要；
   - **输入物料锚点**：`asset`模块中的基座模型`model_version_id`与全部就绪语料集`dataset_version_ids`；
   - **完整超参树**：归一化排序后的全量超参键值`JSON`（学习率、热身步数、并行度、随机种子`seed`等）；
   - **并行与硬件池契约**：节点数、单机卡数及目标队列拓扑摘要。

依托这份五元组底账，控制台原生提供**跨实验一键结构化`Diff`**（勾选实验`A`与实验`B`，自动过滤相同项，仅高亮展示*“实验`B`将`lr`从`2e-5`调至`1e-5`、并将数据集从`domain-sft:v2`升级为`v3`”*）以及**一键克隆复现（`Clone & Rerun`）**——一键回填历史任意高分实验的全套冻结锚点，仅改一个目标变量即可发起严格控制变量的消融实验（`Ablation Study`）。

## 按需只读TensorBoard共享代理设计

![按需唤醒与30分钟自动缩零的只读TensorBoard共享查看器架构、内网在线与纯断网离线双模实验同步及最优Checkpoint模型血缘绑定闭环](<assets/实验跟踪与配置复现：版本化模板、按需TensorBoard与离线血缘闭环/image-2.webp>)

### 工作空间级按需缩零只读看板

为彻底消灭“数百个伴生`TensorBoard Sidecar`常驻空转”的资源浪费，平台利用所有训练容器均挂载同一工作空间`XSKY MeshFS`高速共享网盘的架构优势，构建**工作空间级按需唤醒、闲置自动缩零（`Scale-to-Zero`）的只读共享查看器**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 22, "rankSpacing": 48, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph TrainWrite ["<span style='white-space:nowrap'><b>① 训练运行期规范目录自动落盘（零伴生 Sidecar）</b></span>"]
        direction LR
        Jobs["<b>多组历史与在跑训练作业</b><br/>服务端统一注入 PLATFORM_TENSORBOARD_DIR<br/>与 WANDB_DIR / SWANLAB_LOG_DIR"] ==>|"Rank-0 写入"| ExpFS["<b>XSKY MeshFS 规范实验根路径</b><br/>/workspace/.platform-experiments/&lt;job-id&gt;/<br/>├── tb_logs/ · ├── tracker_offline/ · └── ckpts/"]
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

这套机制同时带来三重工程收益：
1. **单空间百场实验自然同屏叠加对比**：由于同一工作空间的所有训练任务均按规范子目录`/workspace/.platform-experiments/<job-id>/tb_logs`写入事件文件，单个只读查看器启动`--logdir=/experiments`后，团队成员即可在网页左侧直接勾选任意多场历史与在跑实验把`Loss`曲线叠在同一张坐标系下横向比对；
2. **严格只读挂载与零算力侵占**：查看器容器固定调度在通用纯`CPU`节点池（`0-GPU`），且以`readOnly: true`挂载实验目录，绝无篡改训练检查点的风险；
3. **复用七层泛域名代理与`30`分钟无访问自动缩零**：直接复用[交互式开发工作台](/ai/thousand-gpu-cluster/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway)已建成的七层泛域名内存代理完成团队成员会话鉴权；当无人打开看板超过`30`分钟，`master_only`巡检器自动将其`Deployment`副本缩回`0`，平时常驻资源消耗严格为零。

### Project/Run模型与tfevents标量异步解析

按需只读`TensorBoard`很好地解决了“人眼对比曲线且零常驻浪费”的问题，但它存在一项关键局限：**`tfevents`二进制事件文件停留在共享网盘里，控制面后端无法直接读取结构化数值**——因此控制台列表无法按`eval_loss`排序，作业诊断模块也拿不到实时`Loss`流去触发早停识别，更无法喂给`AI Agent`做跨实验自动分析。

为此，大仓`training/tracker`模块在按需查看器之外，同步落地**两层实验数据模型与无侵入标量解析管线**：

1. **`Project / Run`两层实验组织模型**：在工作空间之下建立`Project`（对应一项具体模型研发课题，如`qwen-code-sft-q4`）与`Run`（对应单次训练执行）两层实体。每个`Run`通过唯一约束与训练作业`job_id`（或开发工作台小样本试跑记录）幂等绑定，自动挂接前文冻结的五元组不可变快照，确保同课题下的数十轮迭代天然成组沉淀。
2. **后台无侵入异步解析`tfevents`标量**：控制面无需强制算法脚本改写任何埋点`SDK`，只要作业按默认约定将事件日志写入共享网盘规范路径`/workspace/.platform-experiments/<job-id>/tb_logs`，即由`master_only`轻量解析协程按文件字节游标（`byte_offset`）以低频轮询（如每`15 ~ 30`秒，避免对`MeshFS`元数据面制造高频扫描风暴）增量尾追解析`tfevents`记录，将关键标量（`train/loss`、`eval/loss`、`grad_norm`、`lr`，以及强化学习的`rl/reward_mean`、`rl/kl`、`rl/entropy`）写入结构化指标表。这份沉淀下来的结构化标量流一方面支撑控制台实验列表直出关键指标与最优步数排行，另一方面直接向上一篇的**训练动力学早停检测器**供数，实现“零代码侵入的实时`Loss`尖峰与过拟合监测”。

## 双模离线同步与最优权重血缘绑定

针对偏好`SwanLab`、`MLflow`或`W&B`高级超参看板的团队，注入器根据目标算力队列所在集群的网络连通画像执行**在线/离线双模自动适配**，并在实验末端闭合模型资产血缘：

1. **内网连通池自动注入确定性`Run ID`免查直跳**：若算力池可达企业内网自托管的`SwanLab / W&B / MLflow Server`，注入器自动填入服务端地址、从命名空间`Secret`引用的`API Key`、`PROJECT=<workspace>`以及**确定性的`RUN_ID=<job-id>`**——如此控制面无需轮询外部实验库接口，任务详情页一创建即可直接拼出精准的深度跳转链接`https://tracker.ai.internal/<workspace>/runs/<job-id>`。
2. **纯断网隔离池自动切`offline`落盘与事后异步补传**：在严禁访问外部服务的纯隔离高密预训练池中，注入器自动写入`WANDB_MODE=offline`与`SWANLAB_MODE=offline`，将全量指标与硬件遥测落盘至共享网盘规范目录；待作业结束或阶段里程碑到达时，在具备跨网白名单的辅助管理节点执行一行批量补传即可完整还原全部交互图表。
3. **从实验曲线直选最优`Checkpoint`固化资产血缘**：训练过程中往往每隔`500 Step`保存一次检查点（如`checkpoint-1500`、`checkpoint-2000`），而最后一步未必是验证集效果最好的一步（可能已开始过拟合）。平台打通`tracker`与`asset`契约——用户在实验详情页对比`eval_loss`或`reward_mean`选定最优步数目录（如`checkpoint-1500`）点击“注册候选模型”时，后端自动将该任务的**五元组复现快照摘要、实验`run_id`与该步关键指标快照**一并写入`asset_versions`不可变血缘树中，供下游评测流水线精准提测。

## Agent驱动的智能实验管理与超参闭环

当不可变五元组快照、`Project / Run`实验账本与后台异步解析的结构化标量流全部就位后，实验管理模块便具备了向**`AI Agent`协同自动化实验闭环**演进的数据底座，重点补齐三项高杠杆工程能力。

### 跨实验差异归纳与跨基座不可比预警

在多轮对比实验中，确定性的超参`Diff`可以列出所有参数差异，但一线研发高频踩中的一类“隐形认知陷阱”是**跨不可比基线直接横向比`Loss`**——例如拿基于`Base-A`微调的实验`Run-1`和换了新词表或不同基座`Base-B`的实验`Run-2`直接比较`token-level eval_loss`，或者在迭代中途悄悄换了验证集版本却仍以为`Loss`下降代表模型变强。

因此，平台在多实验对比接口与`Agent`分析工具中内置**可比性护栏（`Comparability Guard`）**，在执行指标横向排序或自动生成消融总结前，强制核对所有入选`Run`五元组快照中的**三道基线锚点**：

- **父基座模型版本一致（`base_model_version_id`）**：不同参数量或不同预训练基座的原始损失分布不可直接划等号；
- **分词器与词表摘要一致（`tokenizer_digest`）**：词表大小或切词规则变化会直接改变单`Token`信息熵，`token-level Loss`数值失去直接可比性；
- **验证集快照一致（`eval_dataset_version_id`）**：验证集样本构成变动会导致`eval_loss`基线漂移。

一旦任意锚点不一致，控制台对比视图与`Agent`实验分析报告均会强制展示醒目的**「跨基座 / 跨词表 / 跨验证集不可比风险预警」**，并提示改用统一的下游任务评测基准（如独立`eval`平台得分）进行跨基座裁决。

### 有界超参搜索矩阵编排与早剪枝熔断

针对学习率、权重衰减、`LoRA Rank`或`GRPO`采样组大小等需要多组探索的场景，平台基于版本化模板支持**有界超参搜索矩阵（`Bounded HPO Sweep`）**编排（底层算法策略可按需集成开源[`Optuna`](https://github.com/optuna/optuna)贝叶斯/网格采样器，或对接云原生[`Kubeflow Katib`](https://github.com/kubeflow/katib)试验控制器）。为防止一次超参扫描把整个团队队列打爆或无上限空烧算力，控制面强制施加四重有界护栏：

1. **最大并发试验数限制（`max_concurrency`）**：例如矩阵共`12`组候选超参，但限定同时仅在队列运行`2`组，按需滚动递补，避免独占整机训练池饿死队友作业；
2. **总卡时预算硬熔断（`max_gpu_hours`）**：联动`FinOps`计量底账实时累计该`Sweep`已消耗等效卡时，一旦触达预算上限立即停止派发新试验；
3. **单试验最大步数与显存前置预检**：所有子试验入队前均自动复用`5D`显存拓扑预检器，杜绝某一组合因放大微批引发批量`OOM`；
4. **联动早停引擎实施早剪枝（`Early Pruning`）**：依托后台异步解析的`eval_loss`曲线，采用`Successive Halving / ASHA`思路在预设里程碑步数横向比较在跑试验——在用户创建`Sweep`显式授权的前提下，对表现显著落后于当前领先分位且无追赶趋势的劣质试验执行**自动早停剪枝**，立即释放显卡供下一组候选超参接力。

### DevBox到批量训练的Agent实验闭环

打通`DevBox`交互工作台、`platform-cli`双流契约、`Plan-Confirm-Apply`受控自治以及异步标量早停监控后，算法工程师可以与`AI Agent`协同运转起一条**“假设验证 → 规模探索 → 早停止损 → 归纳定稿”**的端到端实验闭环：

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

整个闭环中，`Agent`负责繁琐的配置组装、干跑校验、曲线盯盘与多轮差异总结，而队列配额校验、预算熔断、不可比拦截以及最终写操作批复全部由控制面确定性代码与人类工程师共同守住边界，既放大单人实验吞吐，又不牺牲工程可控性。

## 实验复现、可比性校验与预算熔断参考代码

### 超参Diff与按需缩零共享看板代理

下面给出大仓`apps/backend/internal/service/template`与`training/tracker`中，实现**两次实验结构化超参`Diff`计算**以及**带并发防击穿与`30`分钟自动缩零的按需`TensorBoard`共享代理控制器**核心`Go 1.24+`参考代码：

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

下面给出大仓`apps/backend/internal/service/training/tracker/sweep_guard_ref.go`中，实现**多实验跨基座/跨词表/跨验证集不可比主动预警**以及**有界超参搜索并发上限与总卡时预算硬熔断**的**核心`Go 1.24+`参考代码**：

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

在`Ubuntu 26.04 LTS`辅助管理节点中，可将纯断网隔离算力池落盘共享网盘的离线实验记录一键批量补传至内网实验中心：

```bash
# 1. 将隔离训练池离线落盘的 W&B 实验目录批量补传至企业内网自托管服务
export WANDB_BASE_URL="https://wandb.ai.internal"
wandb sync --include-offline /data/hpc/workspaces/ws-llm/.platform-experiments/job-20261215-72b/wandb/offline-run-*

# 2. 或在开发工作台直接对共享网盘离线目录一键拉起 SwanLab 本地多实验对比看板（经七层泛域名代理即开即看）
swanlab watch /workspace/.platform-experiments --host 0.0.0.0 --port 5092
```

## 总结

实验跟踪与配置复现模块让高频迭代的模型研发彻底告别了“手抄目录、盲目重跑与常驻浪费”的草莽阶段：

1. **以五元组不可变快照锁死每一次实验的复现锚点**：将版本化模板、代码`Git Commit`、冻结`@sha256`镜像、输入语料快照与归一化超参字典原子落库，原生支撑结构化超参`Diff`与一键控制变量`Clone & Rerun`。
2. **用工作空间级按需缩零共享查看器与后台标量解析双管齐下**：统一规范`/workspace/.platform-experiments/<job-id>`落盘路径，既通过纯`CPU`只读按需代理实现闲置`30`分钟自动缩零，又经`Project / Run`模型与后台增量`tfevents`标量解析为早停监测、排行榜与`Agent`分析提供结构化数据底座。
3. **打通在线/离线双模同步及最优`Checkpoint`资产血缘**：连通池注入确定性`RUN_ID`免查直跳、断网隔离池自动切`offline`事后批量补传，并将选定的最优步数检查点连同实验曲线与超参证据一并锚定至`asset`模型版本血缘中。
4. **落地可比性护栏与`Agent`有界超参实验闭环**：通过跨基座/跨词表/跨验证集不可比主动预警阻断伪消融结论，依托并发上限、卡时预算熔断与早剪枝机制安全编排有界超参搜索矩阵，打通从`DevBox`小样本验证到批量选优的人机协同实验飞轮。

至此，从单点交互开发、同步预训练微调、强化学习异构后训练，到运行期排障与多实验选优的全套单环节模块均已完备。最后一环便是将这颗颗珍珠串成昼夜自动运转的工业化产线——下一篇我们将收官开发训练栏目，拆解串联语料、多阶段训练与独立评测准入的**端到端模型生产流水线（`Pipeline`）**。

## 参考资料

- [TensorBoard Official Repository & PyTorch SummaryWriter Guide](https://github.com/tensorflow/tensorboard)
- [SwanLab: Open-Source AI Experiment Tracking & Offline Dashboard](https://github.com/SwanHubX/SwanLab)
- [Weights & Biases Documentation: Self-Managed Server & Offline Sync Workflow](https://docs.wandb.ai/guides/hosting/)
- [MLflow Tracking: Open-Source Experiment Parameters & Metrics Management](https://mlflow.org/docs/latest/ml/tracking/)
- [Aim: Supercharged Open-Source AI Metadata & High-Dimensional Run Explorer](https://github.com/aimhubio/aim)
- [LLaMA-Factory: Unified Efficient Fine-Tuning of 100+ LLMs & Experiment Loggers](https://github.com/hiyouga/LlamaFactory)
- [Optuna: A Next-Generation Hyperparameter Optimization Framework](https://github.com/optuna/optuna)
- [Kubeflow Katib: Cloud-Native Hyperparameter Tuning & Early Stopping](https://github.com/kubeflow/katib)
