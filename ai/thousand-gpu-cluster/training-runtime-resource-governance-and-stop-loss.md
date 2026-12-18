---
title: "55 | 训练运行期资源治理与止损：僵死空烧检测、动力学早停与边界熔断"
url: "https://johng.cn/ai/thousand-gpu-cluster/training-runtime-resource-governance-and-stop-loss"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/training-runtime-resource-governance-and-stop-loss.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.5 开发训练平台与模型流水线建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-17"
updated: "2026-12-17"
description: "多机训练进入运行态后，静默僵死、申多用少、Loss发散空烧与Checkpoint写爆网盘极易吞噬高价卡时。拆解分级治理边界、四路无侵入探测、合法窗口豁免降噪、四类浪费治理闭环、L0至L3分级止损与差异化优雅退场及Go实现。"
keywords: ["千卡集群实战", "运行期资源治理", "算力利用率提升", "僵死作业检测", "静默卡死治理", "申多用少拦截", "DCGM Profiling指标", "SM活跃度与Tensor核心", "防误杀豁免窗口", "训练动力学早停", "Loss尖峰识别", "后训练失稳止损", "ASHA早剪枝", "运行时长熔断", "Checkpoint膨胀治理", "分级处置状态机", "差异化优雅退场", "SIGTERM断点抢存", "存储分级配额", "Ubuntu 26.04实践"]
---

# 55 | 训练运行期资源治理与止损：僵死空烧检测、动力学早停与边界熔断

## 运行期算力空烧痛点与治理边界

![运行期四类隐蔽算力空烧痛点、L0至L3治而不滥杀四级分层边界与四阶段端到端运行期治理流水线](https://johng.cn/assets/images/image-2839bfd574360f58ca5ae65896c86e04.webp)

在前面的篇章中，开发训练平台已经建起了**事前准入防线**（四类队列隔离、`allow_devbox`防碎片、整机形状对齐与`5D`显存拓扑预检），打通了交互工作台默认无卡启动与四维判闲休眠，并分别落地了[作业可观测与排障诊断](https://johng.cn/ai/thousand-gpu-cluster/training-job-observability-multirank-logs-and-diagnostics)与[实验跟踪与配置复现](https://johng.cn/ai/thousand-gpu-cluster/experiment-tracking-templates-tensorboard-and-lineage)两大数据底座。然而在真实的大规模生产集群中，仅仅守住“提交前不配错”与“跑完后出账单周报”远远不够——**大量最昂贵的算力损耗，恰恰发生在作业处于`Running`运行态且集群没有任何报错事件的“静默空烧期”**。

### 四类隐蔽的运行期算力空烧痛点

如果把整个开发训练平台比作一座昼夜运转的智算工厂，事前预检挡住了不合格图纸进场，故障排障解决了机器冒烟停机后的维修问题，但仍需一套专门盯守运行期效能的**运行期资源治理与止损中枢（大仓`apps/backend/internal/service/training/governor`模块）**，集中应对四类隐蔽却高代价的运行期浪费：

- **静默僵死与占位空转（算力在睡大觉）**：[`NCCL`](https://github.com/NVIDIA/nccl)超时机制只能兜底集合通信死锁；一旦卡死发生在`DataLoader`数据加载、共享文件系统锁、`Python`多进程队列或用户代码死循环，甚至有人在训练脚本中写入`sleep`长期占位调试，容器始终保持`Running`、没有`ExitCode`异常，数十张加速卡却整夜零产出空转；
- **运行期“申多用少”与隐性低效（算力在磨洋工）**：算法脚本硬编码`CUDA_VISIBLE_DEVICES`或并行度漏算导致“申请`16`张卡实际只跑了`8`张卡”，或者因主机`CPU`读盘阻塞、跨机`RDMA`静默退化回`TCP`致使算力利用率长期跌破`15%`——如果等到作业连续空烧三天跑完再看事后账单报表，高价卡时早已覆水难收；
- **业务态静默训崩与无效迭代（显卡满载却在做无用功）**：这是最反直觉的一类浪费——底层容器全绿、无硬件`Xid`报错、`GPU`利用率甚至高达`95%`以上，但模型内部已经发生连续`Loss = NaN`发散、持续剧烈`Loss Spike`、验证集过拟合，或强化学习后训练陷入奖励投机（`Reward Hacking`）与策略熵坍缩。一个`64`卡作业夜间发散白跑`8`小时，就会凭空烧掉超过`500`张高价卡时；
- **时长失控与存储膨胀越界（算力与存储失控蔓延）**：测试作业忘设最大步数与运行时限连跑数天无人察觉、长期占死整机槽位，或长训未配检查点保留数量上限（`save_total_limit`）导致每数百步狂写`150 GiB`权重，一夜打满个人或团队共享网盘目录配额，不仅在写盘中途触发`EDQUOT`写残崩溃浪费整晚卡时，若缺乏个人与团队存储配额隔离更会连累同空间其他健康作业集体失败。

### 治理边界与分层闭环总览

一提到“运行期资源治理与止损”，一线算法团队最本能的担忧往往是：“平台是不是看到`GPU`利用率掉下来了，就直接把我的训练任务强杀掉？”在展开具体检测算法前，必须先明确一条生产红线：**运行期治理绝非一刀切的自动强杀工具，而是“默认无打扰观测、瓶颈精准提醒、高风险交人拍板、仅极少数确定性场景走授权宽限止损”的分层渐进体系**。整个中枢将处置动作严格收敛为四级梯度（后文将完整展开状态机流转与优雅退场机制）：

- **`L0`静默画像**：零打扰、不动任务，仅沉淀运行期效能画像标签，反哺事后`FinOps`复盘与下次规格推荐；
- **`L1`精准提醒**：只发排查线索、不中断作业，用于`I/O`或通信饥饿、`Tensor Core`低利用、`MaxRuntime`临近到期提醒及目录配额高水位等场景；
- **`L2`确认止损**：先冻结最近健康检查点防被覆写，再推送带证据与改参处方的确认卡片，**必须由任务责任人拍板**（适用于持续`Loss Spike`、过拟合、`RL`失稳与部分卡空转）；
- **`L3`授权宽限止损**：仅覆盖连续`NaN/Inf`发散、长期零步进确认僵死、`MaxRuntime`运行时限触顶或显式开启早剪枝的`HPO`子试验，且受模板级开关约束并附带宽限倒计时（宽限期内支持一键续期或临时`Hold`），到期按权重是否健康走**差异化优雅退场**而非粗暴强杀。

围绕这套“治而不滥杀”的分层边界，运行期治理中枢在控制面构建了一条**四阶段端到端治理流水线**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 44, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Inputs ["<span style='white-space:nowrap'><b>① 四路无侵入旁路探测信号</b>（每 30~60s 汇聚）</span>"]
        direction LR
        S1["<b>DCGM 单卡剖析</b><br/>SM / Tensor / DRAM / VRAM"]
        S2["<b>进程步进心跳</b><br/>日志步号与 tfevents 推进"]
        S3["<b>动力学标量流</b><br/>Loss / Grad / Eval / RL"]
        S4["<b>边界与配额账本</b><br/>运行时长 / 存储目录水位"]
        S1 ~~~ S2 ~~~ S3 ~~~ S4
    end

    subgraph GateLayer ["<span style='white-space:nowrap'><b>② 合法窗口豁免闸门</b>（Exemption Gate · 防误判与误杀）</span>"]
        direction LR
        Gate[["<b>是否命中五类合法低利用窗口？</b><br/>冷启动 / 编译预热 / 大 Checkpoint 写盘<br/>周期 Eval / RL 翻台 / 有效 Hold 白名单"]]
        Skip["<b>暂缓低效与僵死判定</b><br/>标记豁免原因 · 仅保留时长与发散红线"]
        Gate --->|"命中合法窗口"| Skip
    end

    subgraph Classify ["<span style='white-space:nowrap'><b>③ 四类运行期浪费定量研判与连续防抖窗口</b></span>"]
        direction LR
        C1["<b>静默僵死与空占</b><br/>步进停滞 + 算力异常"]
        C2["<b>低效四象限定界</b><br/>申多用少 / I/O 饥饿"]
        C3["<b>训练动力学早停</b><br/>NaN / Spike / 过拟合 / RL"]
        C4["<b>运行时长与存储熔断</b><br/>MaxRuntime / 配额超限"]
        C1 ~~~ C2 ~~~ C3 ~~~ C4
    end

    Act["<b>④ L0 ~ L3 分级处置状态机与差异化优雅退场</b><br/>画像沉淀 · 责任人提醒 · 确认卡片 · 宽限止损（抢存断点 vs 锁定旧档）"]

    Inputs ==> GateLayer
    GateLayer ==>|"非豁免稳态期"| Classify
    Classify ==> Act

    classDef inC fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef gateC fill:#FEF3C7,stroke:#D97706,stroke-width:1.8px,color:#0F172A;
    classDef skipC fill:#F8FAFC,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef clsC fill:#F0FDFA,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef actC fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class S1,S2,S3,S4 inC;
    class Gate gateC;
    class Skip skipC;
    class C1,C2,C3,C4 clsC;
    class Act actC;

    style Inputs fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style GateLayer fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style Classify fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
```

## 四路无侵入探测与合法窗口豁免

![传统GPU-Util单指标双重认知陷阱、四路无侵入旁路探测融合信号与五类合法低利用窗口豁免闸门](https://johng.cn/assets/images/image-1-6551c9632a35bb7f7867cbee5f2bb66f.webp)

要让上述`L0 ~ L3`分级治理真正赢得算法团队信任，首要前提是**“先看准真实负载，再滤掉正常业务波谷”**——指标失真会漏掉“假忙空烧”，而缺乏降噪不仅会用大量虚假`L1/L2`告警制造告警疲劳，在授权场景下更有可能误触`L3`止损。因此，治理流水线的前半段由**四路无侵入旁路探测**与**五类合法窗口豁免闸门**共同筑牢精准感知底座。

### 为什么不能只看GPU利用率：四路信号融合

很多早期训练平台尝试做空转检测时，第一反应就是读取`nvidia-smi`里的传统`GPU-Util`指标（对应[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter)的`DCGM_FI_DEV_GPU_UTIL`）——低于`10%`就频发告警，甚至激进地自动中止任务。但在真实大模型生产环境中，单凭这一指标会同时踩进**“假忙漏判”**与**“正常误判”**两只大坑：

- **传统`GPU-Util`的“假忙幻觉”**：`DCGM_FI_DEV_GPU_UTIL`本质上衡量的是“采样时间窗内，任意时刻是否有至少一个`CUDA Kernel`在显卡上运行”。哪怕某张卡上只跑着一个极微小的空转核函数或极度碎片化的小算子，该指标也会漂亮地显示`95% ~ 100%`，而真正的流式多处理器（`SM`）与矩阵计算单元（`Tensor Core`）却有超过`80%`处于闲置状态；
- **单看算力分不清“真卡死”还是“真干活”**：做大模型长训时，写一次百`GB`级`Checkpoint`、首次执行`torch.compile`算子编译、或者跑周期性单卡`Eval`验证，都会让`SM`活跃度在数分钟内骤降至接近`0%`。如果不结合进程步进进度与宿主机`I/O / CPU`信号交叉印证，盲目判定空转必然酿成频繁误报甚至灾难性误杀。

为此，运行期治理引擎采用**完全无代码侵入的四路旁路探测信号**，由控制面`master_only`巡检协程每隔`30 ~ 60`秒低频汇聚研判（不给算法脚本强加私有心跳`SDK`）：

| 探测信号维度 | 数据采集源与核心指标 | 捕捉的运行期核心事实 |
| :---: | :--- | :--- |
| **硬件细粒度遥测** | 经[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)查询[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter)精细剖析计数器：`DCGM_FI_PROF_SM_ACTIVE`（`SM`活跃周期比）、`DCGM_FI_PROF_PIPE_TENSOR_ACTIVE`（矩阵核活跃比）、`DCGM_FI_PROF_DRAM_ACTIVE`（显存带宽活跃比）、`DCGM_FI_DEV_FB_USED`（单卡显存占用）及节点`CPU / RDMA / MeshFS`吞吐 | 戳穿传统`GPU-Util`假忙表象，按**单卡粒度**精确识别全卡零载、部分卡未分配计算（申多用少）与`I/O`或通信饥饿 |
| **进程步进心跳** | 复用日志归档管道尾部时间戳与轻量正则步号提取（如`step / iter`推进速率），结合共享网盘`tfevents`文件末尾字节游标`byte_offset`更新时刻 | 无需侵入业务代码即可确认训练迭代是否仍在真实向前推进，精准揪出“显存占满或死循环满载但步数纹丝不动”的静默僵死（`Silent Hang`） |
| **训练动力学标量** | 直接消费实验跟踪模块后台异步解析落库的结构化步进标量：`train/loss`、`eval/loss`、`grad_norm`、`lr`，以及强化学习的`rl/reward_mean`、`rl/kl`、`rl/entropy`、`rl/clipfrac` | 穿透“显卡`95%`满载但模型已发散或过拟合”的业务黑盒，为确定性早停与调参处方提供定量依据 |
| **运行时边界账本** | 消费控制面作业状态机里程碑时间戳（运行墙钟时长）与`XSKY MeshFS`个人/团队目录配额实时水位 | 守住单作业最长运行时间红线，以及个人与团队共享盘容量安全水位，无需跨模块强耦合财务计费系统 |

:::tip DCGM Profiling剖析计数器的生产采集注意项
`DCGM_FI_PROF_SM_ACTIVE`、`DCGM_FI_PROF_PIPE_TENSOR_ACTIVE`与`DCGM_FI_PROF_DRAM_ACTIVE`依赖数据中心`GPU`（`Volta`及更新架构）的硬件性能计数器，在默认`dcgm-exporter`配置中常处于注释状态，需在自定义`dcgm-metrics.csv`中显式按需启用；同时切忌把全部剖析字段一股脑打开，以免触发硬件计数器时分复用（`Counter Multiplexing`）拉低精度，并在团队手动运行`NVIDIA Nsight`深度剖析时通过策略临时暂停冲突采集。
:::

### 识别五类合法低利用窗口：从源头防误判与防误杀

在企业生产集群里，**高频虚假提醒会迅速耗尽研发耐心，而哪怕在授权止损场景下出现一次误伤（例如误停连续跑了五天的多机长训作业），就足以让一线算法团队彻底丧失对平台的信任**。因此，治理引擎确立了一条不可动摇的信号降噪铁律：**宁可保守晚判十分钟，绝不把合法业务波谷误判为僵死或低效**。所有四路探测信号在进入异常研判前，必须先经过前文流水线中的**合法低利用窗口豁免闸门（`Exemption Gate`）**，将五类正常低算力阶段显式识别并豁免：

| 合法低利用窗口 | 典型运行特征（如何自动识别） | 豁免与保护策略 |
| :---: | :--- | :--- |
| **冷启动与加载期** | `Running`持续不足起始保护窗（如前`15 ~ 20`分钟），正在顺序读取百`GB`基座权重、分片数据集索引或执行`Rendezvous`握手 | 跳过僵死与低效判定，但保留启动超时兜底（如超`45`分钟仍未出现第`1`步迭代则转人工诊断） |
| **算子编译与图捕获** | 首次运行`torch.compile`、[`Triton`](https://github.com/triton-lang/triton)核函数编译或`CUDA Graph`捕获：`GPU SM`归零，但容器`CPU`负载持续高企（如`> 4 Core`）且标准输出持续滚动编译日志 | 监测到容器`CPU`高活或标准输出活跃刷新时自动重置僵死计时器，严防把编译期误判为卡死 |
| **大`Checkpoint`写盘期** | 同步落盘百`GB`优化器状态期间`GPU`暂停前反向计算，但宿主机写往`XSKY MeshFS`存储带宽骤升且日志打印`Saving checkpoint`等阶段标识 | 在写盘窗口上限内（如`20`分钟）豁免空转告警；若持续远超正常耗时，则转为“存储写盘慢/阻塞”提示而非直接杀任务 |
| **周期`Eval`与`RL`翻台** | 验证集评估阶段常见仅主组或单卡高活、其余卡等待汇总；强化学习混合引擎`vLLM Sleep Mode`切换瞬态亦会出现短时低谷 | 结合任务类型放宽评估周期防抖窗（如连续多个采样周期均无步进推进才触发），过滤周期性合法波谷 |
| **受控`Hold`豁免白名单** | 关键里程碑长训或专项内核剖析作业，经责任人或管理员申请挂载带到期时间（`TTL`）的豁免注解`platform.ai/governor-hold-until` | 在`TTL`有效期内跳过自动止损（仅保留只读提醒与硬安全配额线）；到期自动失效，杜绝永久“免死金牌”泛滥 |

## 四类运行期资源浪费的检测与闭环

### 静默僵死与申多用少的实时定界

![静默僵死双条件检测与非侵入现场栈快照留证闭环、8卡物理槽位申多用少诊断及低效瓶颈四象限定界矩阵](https://johng.cn/assets/images/image-2-e6e9a200cc2db941e545351bd9c0c41a.webp)

越过合法窗口豁免闸门、进入稳定迭代期后，治理引擎首先对**算力硬件态与进程步进态**展开两项高收益实时检测：

1. **静默僵死（`Silent Hang`）与占位脚本识别**：
   当作业处于非豁免稳态期，若同时满足**步进心跳停滞**（日志步号与`tfevents`游标连续超过停滞阈值，如常规微调`>= 30`分钟、大规模预训练`>= 45`分钟零推进）且**算力陷入异常停摆**（全卡`DCGM_FI_PROF_SM_ACTIVE < 2%`且主机存储无大流量写盘；或某几张卡陷入死循环满载却多小时无任何日志与步号产出），即定性为高置信度僵死或空占。
   此时平台不仅会启动通知与宽限倒计时，还会**自动联动排障诊断模块在终止前先执行一次非侵入现场栈快照留证**（如触发`SIGUSR1 faulthandler`或转储`PyTorch Flight Recorder`通信环），既帮集群收回白白锁死的整机，又把卡死代码行原封不动留给算法工程师复盘。
2. **部分卡空转（“申多用少”）与低效瓶颈四象限定界**：
   生产集群中极常见一类浪费：研发在提单页选了`2`机`16`卡，却因启动脚本里残留了旧的`CUDA_VISIBLE_DEVICES=0,1,2,3`或`nproc_per_node=4`，导致每台机器有一半显卡全程`SM < 1%`且显存仅占驱动底噪（`< 5%`）。这类错误绝不需要等到任务跑完才通过历史画像事后提醒——只要稳态运行满`20`分钟且连续检测到固定子集显卡零载，控制面立刻向责任人弹出高优告警卡片，精确列出闲置的物理卡槽位与节点名，建议立即修正重跑。

   而对于“所有卡都在跑、但整体`SM`利用率很低”的作业，切忌粗暴推送“建议降卡”。治理引擎基于**单卡`SM`活跃度、显存占比、矩阵核活跃度与网存吞吐**执行**四象限实时瓶颈定界**：

| 运行期实时信号画像 | 根因定界结论 | 平台实时治理动作（防乱推降配） |
| :---: | :--- | :--- |
| **部分卡`SM < 1%`且显存`< 5%`** | **申多用少配置错误**（脚本并行度小于申请总卡数或硬编码掩码） | 稳态运行`20`分钟即推高优`L2`纠偏止损卡，点名空转卡号，建议终止修正配置重提 |
| **显存`> 70%`但均`SM < 25%`** | **计算饥饿（`DataLoader / I/O`或跨机通信退化）**，而非算力冗余 | 交叉核查主机`CPU`与`RDMA / eth0`流量，**不推降卡**，推`L1`定向调优提示（增大`num_workers`、核验共享盘预读或排查`RDMA`回落`TCP`） |
| **全卡`SM`与显存双低（均`< 30%`）** | **运行期资源显著冗余**（小模型/小批次申请了过大整机规格） | 本次任务若已接近尾声仅记录`L0`画像反哺下次规格推荐；若预计还需长跑数十小时，推`L1`提示评估缩卡或切入调试切分池 |
| **均`SM > 60%`但`Tensor < 20%`** | **算子未吃满矩阵计算单元**（常见于未开混合精度、未用融合算子或序列过短） | 推`L1`效能优化线索（提示核验`BF16 / FP8`、`FlashAttention`与微批大小），提升有效`MFU` |

### 训练动力学早停止损与HPO早剪枝

![零代码侵入训练动力学EMA防抖底座及L3确定性自动早停与ASHA早剪枝、L2冻结断点人工确认五大曲线诊断闭环](https://johng.cn/assets/images/image-3-fc8930bd1a1785d68f7b82a482bff75c.webp)

解决了“显卡睡大觉”和“显卡磨洋工”，紧接着就要攻克大模型训练中最隐蔽的一类空烧——**显卡算力跑满`95%`、日志还在飞快刷屏，但模型的训练轨迹已经崩溃或早已收敛过拟合**。

:::tip 概念说明
这里的**“训练动力学（`Training Dynamics`）”**并非物理学概念，而是机器学习与大模型领域对**模型随训练步数（`Step`）迭代时，内部收敛指标动态演化规律**的统称——涵盖训练损失（`train/loss`）、验证集损失（`eval/loss`）、梯度范数（`grad_norm`）、学习率以及强化学习`Reward / KL / 策略熵`等核心曲线的变化特征。
:::

运行期治理引擎直接消费实验跟踪模块后台异步解析落库的步进标量流（零代码侵入），通过**滑动窗口指数移动平均（`EMA`）+ 相对偏离度阈值 + 连续步数防抖窗口**过滤单步随机小批次抖动，统一承接预训练、监督微调、强化学习后训练以及有界超参搜索矩阵（`Bounded HPO Sweep`）五大早停场景：

| 动力学异常 / 剪枝场景 | 量化判定信号与防抖准则 | 分级处置动作 | 面向算法的自动化处方与衔接 |
| :---: | :--- | :--- | :--- |
| **数值发散<br/>（`Loss / Grad NaN/Inf`）** | 连续`N`步（如`>= 3`步）出现`Loss`或`Grad Norm`为`NaN / Inf`，排除混合精度缩放器（`GradScaler`）单步跳步自愈 | **`L3`确定性自动早停**（可按模板开关授权，立即释放整机算力并严禁覆写发散前健康断点） | 提示核查`BF16 / FP8`精度配置、将学习率调低至`0.5×`、开启梯度裁剪（`max_grad_norm=1.0`）并排查触发步对应语料分片 |
| **持续`Loss`尖峰<br/>（`Sustained Loss Spike`）** | `Loss`瞬时跳升超出滑动基线`EMA × 1.35`（`+35%`）且连续`M`步（如`>= 5`步）未回落，常伴随`Grad Norm`激增 | **`L2`高优早停建议卡片**（走`Plan-Confirm-Apply`确认契约，避免把可自愈尖峰误杀） | 定位尖峰起始步号对应数据批次，生成“跳过坏`Batch` + 从尖峰前健康断点降学习率续训”一键确认草案 |
| **收敛停滞与过拟合<br/>（`Eval Plateau / Overfit`）** | 验证集`eval_loss`连续`P`个评估周期（`Patience`）未优于历史最低点超过`min_delta`，或持续抬头反弹 | **`L2`早停建议卡片**（单体作业待人拍板；显式授权的`HPO`模式可切自动停） | 自动标出历史验证集最优步检查点（如`checkpoint-1500`），引导一键终止无效后续迭代并直接发起独立评测门禁 |
| **强化学习后训练失稳<br/>（`KL`漂移 / 熵坍缩 / 投机）** | `KL`散度连续越界、策略熵骤降至坍缩阈值以下且组内零方差样本骤增，或在线`Reward`虚高而离线黄金校验集停滞 | **`L2`高优早停建议卡片**并锁定漂移前健康检查点（连续`NaN`同走`L3`） | 提示上调`kl_coef`惩罚权重、放宽`Clip`上限、提高采样温度或回滚漂移前检查点并推送高分异常样本人工抽检 |
| **有界超参搜索早剪枝<br/>（`ASHA Early Pruning`）** | 在`200 / 500 / 1000`等预设资源里程碑（`Rung`），参照[`Optuna`](https://github.com/optuna/optuna) `SuccessiveHalvingPruner`异步淘汰机制横向对比同`Sweep`试验表现 | **`L3`策略授权自动早剪枝**（仅在创建`Sweep`显式开启剪枝开关时生效） | 淘汰显著落后于领先分位的劣质超参子试验，秒级腾出并发槽位与卡时预算给下一组高潜力候选配置 |

:::tip 工程原则：为什么不能对所有曲线波动“一刀切自动强杀”？
在大规模预训练中，偶尔出现持续两三步后又能自行回落的小幅`Loss Spike`属常见现象，而验证集轻微波动也可能是余弦学习率退火末期的正常过渡。因此平台必须严格区分**不可逆确定性发散**（如连续多步`NaN / Inf`或显式授权的`HPO`淘汰赛，允许策略化自动早停释卡）与**趋势性异常或疑似过拟合**（一律先冻结发散/过拟合前的最近健康断点并推送`L2`建议卡片，由任务责任人确认后经确定性接口执行）。
:::

### 运行时长熔断与Checkpoint存储治理

![统一控制面MaxRuntime正交定界与三道时长护栏、个人与团队分级目录配额Checkpoint存储防爆四层协同及终态TTL清理与双写裂脑幽灵占卡兜底](https://johng.cn/assets/images/image-4-d6251494c23b106a239818f6d4e46065.webp)

除了算力利用率和训练曲线，生产集群还有两类看似朴素却极易酿成全局事故的**运行期硬边界治理项**：

1. **统一控制面`MaxRuntime`最长运行时间护栏**：
   在原生`Kubernetes`与[`Volcano`](https://github.com/volcano-sh/volcano)体系中，`VolcanoJob`主要通过`spec.policies`（如`PodPending`超时策略）与`ttlSecondsAfterFinished`（完结后清理）管理生命周期，并未在作业顶层提供与`RayJob`的`activeDeadlineSeconds`对齐的运行期倒计时语义；而且原生底层硬超时一到就会直接终止`Pod`，既不支持提前提醒与在线延期，也很难留出抢存断点的缓冲时间。为此，平台先按**“模板/作业给默认时限 + 队列设周转上限”**两层正交规则确定作业生效时限：
   - 由版本化训练模板按任务特征提供默认运行时限（如常规微调模板`72h`、大规模预训练模板`7d`，提单时可按需覆写），所属队列仅按自身资源定位施加单次作业最大时长上限（如调试切分与潮汐可抢占队列限`12h ~ 24h`以保障高周转，整机强同步训练队列给更宽上限，不绑定具体训练范式）；
   - 再通过**“控制面软硬双层计时 + 底层策略兜底”**三道防线落地执行：
	 - **控制面软计时（提前预警与在线续期窗）**：作业进入`Running`态后由控制面统一按墙钟计时，屏蔽`VolcanoJob`与`RayJob`底层差异；在到达生效时限前`30`分钟向责任人推送预警卡片，若模型仍在正常收敛，责任人可在所属队列上限内一键申请延期（直接更新控制面截止时刻，无需重启作业）；
	 - **控制面硬计时（优雅存盘止损线）**：到达`MaxRuntime`生效时限且未续期时，由控制面触发优雅退场（下发`SIGTERM`并在宽限期内抢存最新`Checkpoint`），存盘完成后立即完整释放整机算力，避免原生强杀白白丢掉数小时梯度进度；
	 - **底层策略兜底（失联与终态最后保险丝）**：数据面仍保留原生保护以防控制面单点宕机或断联失控——包括用`VolcanoJob`的`PodPending`超时与`ttlSecondsAfterFinished`防止长期卡排队占坑或终态对象残留，并在提单时为支持截止时间的底层资源（如`RayJob`或`Pod`层的`activeDeadlineSeconds`）一次性写入**所属队列上限外加缓冲余量**作为极限硬熔断线（日常延期在控制面队列上限内闭环，无需热改底层不建议动态变更的截止字段）。
2. **基于“个人 + 团队”分级目录配额的`Checkpoint`存储防爆治理**：
   大模型单份包含优化器状态的完整检查点动辄上百`GB`乃至数`TB`，若算法脚本漏配滚动保留数（`save_total_limit`）且存盘步频过密，很容易在一夜之间打满共享存储。相比把所有作业混入同一个团队大桶、再靠应用层协程高频扫盘救火，工程上更稳妥且低成本的防线是**“底层分级配额硬隔离 + 模板默认保留约束 + 水位提前预警 + 事后冷热生命周期”**四层协同：
   - **个人 + 团队双层目录配额硬隔离（先锁死爆炸半径）**：依托`XSKY MeshFS`原生的目录配额（`Directory Quota`）能力，为个人读写工作目录与团队共享工作空间分别核定独立配额。日常个人调试与微调默认落盘至个人目录，即便脚本漏配保留数，也仅会在内核层触发`EDQUOT`硬拦截并只影响本人任务，彻底切断“一人写爆、全队连坐”的雪崩链条；而需要多人协作与流水线交接的团队正式长训，再归口至团队共享空间配额池；
   - **事前默认保留约束与事中`L1`水位预警（防凌晨撞墙写残）**：静态硬配额虽能隔离队友，但作业凌晨写盘中途突然撞墙仍会留下残缺半成品脏文件并浪费整晚卡时，且个人额度打满还会牵连开发机日志与临时文件写入。为此，平台在版本化训练模板中默认注入合理的`save_total_limit`与存盘步频约束，同时由治理协程周期采集个人与团队目录配额使用率——水位触及`85%`时向责任人及空间负责人推送`L1`预警，提醒提前清理历史旧档或按需申请扩容；
   - **克制使用运行期自动删盘，将清理交给契约化开关或事后生命周期**：不同训练框架（如[`Megatron-LM`](https://github.com/NVIDIA/Megatron-LM)、[`DeepSpeed`](https://github.com/deepspeedai/DeepSpeed)与[`PyTorch Distributed Checkpoint`](https://docs.pytorch.org/docs/stable/distributed.checkpoint.html)）的`Checkpoint`目录布局、异步写盘态及最优评估步映射差异极大，控制面不应在运行期越权删除任意自定义用户目录。仅当作业遵循平台标准输出目录契约且用户显式开启自动滚动清理开关时，才按“**严格保护历史最优`Eval`断点与最新两份完整断点**”规则清理更早的中间检查点；对已结束实验沉淀的存量历史断点，则统一交由资产平台的冷热归档与过期策略事后回收。

在作业终态清理策略上，平台遵循**“成功任务即刻删除、仅失败任务保留`24`小时现场”**的原则：已成功完结的作业在控制面完成指标与日志归档后立即从集群删除，避免大量历史终态对象堆积拖慢`etcd`与调度器；仅失败作业在集群保留`24`小时（`86400`秒）供排查`ExitCode`、`OOMKilled`与事件现场（`VolcanoJob`等批任务`Failed`终态`Pod`已退出，不占用`GPU`算力），到期自动回收。针对不同底层算子的建议`TTL`配置项与对应值如下：

| 底层工作负载类型 | 建议`TTL`配置项与对应值 | 成功即删与失败留`24`小时执行逻辑 |
| :---: | :--- | :--- |
| **`VolcanoJob` /<br/>`batch/v1 Job`** | 提单默认注入：<br/>`spec.ttlSecondsAfterFinished: 86400` | 原生字段不区分成功与失败，统一写入`86400`秒（`24`小时）兜底失败现场自动回收；`SlimInformer`监听到作业成功（`Completed / Succeeded`）且完成归档后，控制面主动立即删除对象（或`Patch`为`0`触发秒级回收） |
| **[`KubeRay`](https://github.com/kuberay-project/kuberay) `RayJob`<br/>（`deletionRules`模式）** | 启用`RayJobDeletionPolicy`后配置`spec.deletionStrategy.deletionRules`：<br/>• `SUCCEEDED`：`policy: DeleteSelf`，`condition.ttlSeconds: 0`<br/>• `FAILED`：先`policy: DeleteWorkers`（或`DeleteCluster`）、`condition.ttlSeconds: 0`立即释卡；再`policy: DeleteSelf`、`condition.ttlSeconds: 86400` | 原生支持按终态分流：成功作业立即整组销毁；失败作业`0`秒回收带卡`Worker`退还全部`GPU`，仅保留失败`RayJob`元信息（及无卡`Head`排障现场，若选用`DeleteWorkers`）`24`小时后自动清除 |
| **`KubeRay RayJob`<br/>（基础兼容模式）** | `spec.shutdownAfterJobFinishes: true`<br/>`spec.ttlSecondsAfterFinished: 0`（或`60`） | 该模式下`ttlSecondsAfterFinished`控制带卡`RayCluster`销毁延迟，**严禁设为`86400`以免故障后白占一整天显卡**；应保持`0 ~ 60`秒完结即刻释卡，成功态由控制面立即删除`RayJob`，失败态保留`RayJob`对象`24`小时后由控制面清理 |

:::tip 架构边界说明：为什么不在运行期治理中另建重型“数据库—集群”双向对账？
正常完结作业的对象清理与伴生资源回收，应直接依托上述`TTL`策略与`Kubernetes`原生机制完成，而无需在训练运行期治理模块重复造轮子：所有临时`Service / ConfigMap`等伴生资源在创建时统一绑定指向顶层工作负载的`OwnerReference`由原生`GC`级联清理；作业提交与取消则通过确定性资源命名、数据库中间态与`Outbox`异步补偿从源头减少双写不一致。

仅针对“跨`MySQL`与`Kubernetes`双写裂脑”（例如提单调用`APIServer`已成功但控制面恰逢重启回滚，或停止指令因跨网闪断丢失导致作业仍处于`Running`且不会触发`ttlSecondsAfterFinished`）这类低概率高代价的**幽灵占卡**场景，由底层`kube`生命周期底座每`15 ~ 30`分钟低频扫描进程内`SlimInformer`本地缓存即可（零`APIServer`读压）：若发现带`platform.ai/managed-by=true`的活跃占卡对象在数据库中无记录或已进入终态超过缓冲宽限期（如`10`分钟），默认先向`SRE`推送高优告警人工核验（仅对明确处于`Cancelling`态的任务自动补删），避免因主从延迟误杀刚提交的健康作业。
:::

## 分级处置状态机与差异化优雅退场

![L0至L3四级渐进式止损状态机与按显存权重健康分流的路径A紧急抢存断点及路径B锁定旧档快速释卡双轨优雅退场](https://johng.cn/assets/images/image-5-c51f6a2c03f7e0ed85cb2960b746da4b.webp)

### L0至L3四级渐进式止损状态机

把上述四类浪费检测全部收口到同一套治理引擎后，前文确立的`L0 ~ L3`四级治理边界需要落地为严密的渐进式处置状态机——遵循**由轻到重、人工可控、审计留痕**的原则，绝不允许低置信度信号越级触发终止动作：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 44, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart LR
    L0["<b>L0 · 静默画像沉淀</b><br/>标记低效时间桶与运行画像<br/>反哺 FinOps 与下次规格推荐"] --> L1["<b>L1 · 责任人精准提醒</b><br/>飞书/站内定向推送瓶颈线索<br/>I/O 饥饿 · 时限/配额预警 · 温和冗余"]
    L1 --> L2["<b>L2 · 冻结断点 + 确认止损卡</b><br/>持续 Spike · 过拟合 · RL 失稳<br/>申多用少 · 走 Plan-Confirm-Apply"]
    L2 -->|"持续无响应升级 / 或高置信度直达"| L3["<b>L3 · 宽限倒计时自动止损</b><br/>连续 NaN · 确认僵死 · 运行时限触顶<br/>宽限内可一键续期豁免 · 到期差异化退场"]

    classDef c0 fill:#F8FAFC,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef c1 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FEF2F2,stroke:#DC2626,stroke-width:1.8px,color:#0F172A;
    class L0 c0;
    class L1 c1;
    class L2 c2;
    class L3 c3;
```

各处置级别的触发边界、人工干预通道与审计要求明确收口如下：

| 处置级别 | 典型命中场景 | 平台执行动作 | 人工干预与安全护栏 |
| :---: | :--- | :--- | :--- |
| **`L0`**<br/>静默画像 | 短时轻度低效、小规模冗余 | 零打扰，写入运行期效能画像标签，单向沉淀供`FinOps`与后续跨次规格推荐消费 | 无运行态干扰 |
| **`L1`**<br/>精准提醒 | `I/O`或通信饥饿、`Tensor Core`低利用、`MaxRuntime`临近到期提醒、个人/团队目录配额`85%`预警 | 按任务合并直达责任人（不刷公共大群），附单卡指标证据与调优排查建议 | 只提示不中断，支持在作业详情页静音已知特性提醒 |
| **`L2`**<br/>确认止损 | 持续`Loss Spike`、验证集过拟合、`RL`失稳、部分卡长期空转（申多用少） | 立即冻结最近健康检查点防被滚动覆盖，推送带诊断证据与改参处方的止损确认卡片 | 遵循`Plan-Confirm-Apply`契约，由责任人确认后经确定性接口停止或回滚续训 |
| **`L3`**<br/>自动止损 | 连续`NaN/Inf`发散、超宽限确认静默僵死、`MaxRuntime`运行时限触顶、授权的`HPO`早剪枝 | 先启动可配置宽限倒计时（僵死与超时类默认`15 ~ 30`分钟，连续`NaN`可即时止损）；到期按退场路径释放算力并写入不可变治理审计日志 | 宽限期内责任人可一键点击“续期 / 临时`Hold`”中止自动回收，且支持按模板级开关精细控制是否启用自动止损 |

### 差异化优雅退场：抢存断点还是锁定旧档

当作业经人工确认（`L2`）或宽限到期（`L3`）进入止损终止阶段，最容易被忽略却决定算力是否真正保值的工程细节，在于**绝不能用同一种粗暴`Delete`动作结束所有作业**。按当前显存中模型权重是否依然健康有效，平台必须严格走**两条截然相反的优雅退场路径**：

1. **路径 A · 进度有效类退场（`SIGTERM`触发紧急`Checkpoint`抢存）**：
   适用于**最长运行时限到期、验证集收敛停滞或潮汐混部高优抢占回收**。此时显卡内存里最新迭代的权重是完全健康的，直接强杀会白白损失自上次常规存盘以来数小时的梯度进度。
   平台在[同步预训练与微调](https://johng.cn/ai/thousand-gpu-cluster/spmd-pretraining-and-sft-kubeflow-trainer-vram-precheck)中已通过`exec torchrun`确保训练主进程占据容器`PID 1`，同时为训练`Pod`配置充裕的[`terminationGracePeriodSeconds`](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination)（如`180 ~ 300`秒）。退场时控制面下发优雅终止信号（`SIGTERM`），由容器内训练框架（如配合[`PyTorch Distributed Checkpoint`](https://docs.pytorch.org/docs/stable/distributed.checkpoint.html)异步快照或信号处理器）抢存一份完整检查点并写入校验清单，随后秒级回收全部整机卡。
2. **路径 B · 状态污染或死锁类退场（严禁覆写，锁定异常前健康断点）**：
   适用于**连续`NaN / Inf`数值发散、严重`KL`漂移训崩或确认静默僵死**。此时显存里的模型参数早已损坏或进程根本无响应——如果沿用路径 A 等待当前进程写盘，不仅白等几分钟浪费整机卡时，更危险的是**可能用充满`NaN`的坏权重覆盖掉网盘里最后一份宝贵的健康检查点**！
   因此路径 B 的原子操作顺序恰好相反：
   - ① 控制面先在元数据账本中将发散前最近一份通过完整性校验的`LastSafeCheckpoint`路径标记为**不可变保护态（`Pinned`）**，阻断任何自动滚动或过期清理任务误删；
   - ② 若属于静默僵死类止损，先触发轻量非侵入现场栈留证（见[作业可观测与排障诊断](https://johng.cn/ai/thousand-gpu-cluster/training-job-observability-multirank-logs-and-diagnostics)）；
   - ③ 随后直接快速终止作业（低宽限期立即释放`PodGroup`），第一时间将完整八卡整机归还给队列中等待的下一个健康任务。

## 运行期治理与分级早停参考代码

下面给出大仓`apps/backend/internal/service/training/governor`模块中两段最核心的`Go 1.24+`参考实现——第一段把**五类合法窗口豁免闸门、静默僵死检测、申多用少识别、四象限低效定界与硬边界熔断**收口为统一的运行期算力研判器；第二段把**四类训练动力学异常早停、强化学习失稳监测与差异化退场契约**沉淀为确定性决策器。

### 合法窗口豁免与僵死低效统一研判器

```go
// apps/backend/internal/service/training/governor/runtime_guard_ref.go —— 运行期合法窗口豁免、僵死空占、低效定界与边界熔断参考示例
package governor

import (
	"fmt"
	"time"
)

type GovLevel string

const (
	LevelL0Observe     GovLevel = "L0_OBSERVE"      // 静默沉淀画像，无打扰
	LevelL1Warn        GovLevel = "L1_WARN"         // 精准提醒责任人，附定界线索
	LevelL2SuggestStop GovLevel = "L2_SUGGEST_STOP" // 冻结安全断点并推 Plan-Confirm-Apply 止损卡
	LevelL3AutoStop    GovLevel = "L3_AUTO_STOP"    // 宽限倒计时后自动止损释放算力
)

type ExitStrategy string

const (
	ExitNone              ExitStrategy = "NONE"
	ExitGracefulSaveCkpt  ExitStrategy = "GRACEFUL_SAVE_CKPT"  // 路径 A：发 SIGTERM 抢存最新健康断点后释卡
	ExitFastKeepLastSafe  ExitStrategy = "FAST_KEEP_LAST_SAFE" // 路径 B：严禁新写覆盖，锁定旧健康断点并快速释卡
)

type CardTelemetry struct {
	GPUUUID       string
	SMActivePct   float64 // DCGM_FI_PROF_SM_ACTIVE (0~100)
	TensorActPct  float64 // DCGM_FI_PROF_PIPE_TENSOR_ACTIVE (0~100)
	VRAMUsedPct   float64 // DCGM_FI_DEV_FB_USED / Total (0~100)
}

type JobRuntimeSnapshot struct {
	JobID                 string
	RunningDuration       time.Duration // 自容器 Running 起累计墙钟时长
	MaxRuntimeLimit       time.Duration // 作业生效最长运行时限（由作业/模板默认值与队列上限合并得出，0 表示不限）
	SinceLastStepProgress time.Duration // 距上次日志步号或 tfevents 游标推进的静默时长
	ContainerCPUCores     float64       // 容器窗口平均 CPU 核占用（用于识别算子编译期）
	StorageWriteMBps      float64       // 写往共享网盘吞吐（用于识别大 Checkpoint 写盘期）
	OutputQuotaScope      string        // 作业输出目录配额归属（"personal" 个人配额 / "workspace" 团队空间配额）
	OutputDiskUsedPct     float64       // 对应个人或团队共享网盘目录配额使用水位 (0~100)
	HoldUntil             *time.Time    // 经审批的临时 Hold 豁免截止时刻
	Cards                 []CardTelemetry
}

type RuntimePolicy struct {
	ColdStartExemptMin  time.Duration // 冷启动保护窗，如 20m
	RuntimeWarnLead     time.Duration // 临近最长运行时限的提前预警窗，如 30m
	CompileCPUThreshold float64       // 视为合法编译期的 CPU 活跃门槛，如 4.0 Core
	CkptWriteMBpsThresh float64       // 视为合法大 Checkpoint 写盘的吞吐门槛，如 300 MB/s
	HangSilenceLimit    time.Duration // 判定静默僵死的连续步进停滞红线，如 35m
	AllowAutoStopOnHang bool          // 是否授权在确认僵死且过宽限期后自动止损
}

type GovernanceDecision struct {
	Level         GovLevel     `json:"level"`
	ReasonCode    string       `json:"reasonCode"`
	ExitStrategy  ExitStrategy `json:"exitStrategy"`
	ExemptedBy    string       `json:"exemptedBy,omitempty"`
	IdleCardUUIDs []string     `json:"idleCardUuids,omitempty"`
	SummaryAdvice string       `json:"summaryAdvice"`
}

// EvaluateRuntimeHealth 先经硬边界与合法窗口豁免闸门，再执行静默僵死、申多用少与低效四象限研判
func EvaluateRuntimeHealth(snap JobRuntimeSnapshot, pol RuntimePolicy, now time.Time) GovernanceDecision {
	// 1. 硬边界优先（不受低利用豁免影响）：运行时限触顶走路径 A（优雅抢存断点后退场）
	if snap.MaxRuntimeLimit > 0 && snap.RunningDuration >= snap.MaxRuntimeLimit {
		return GovernanceDecision{
			Level:         LevelL3AutoStop,
			ReasonCode:    "MAX_RUNTIME_EXCEEDED",
			ExitStrategy:  ExitGracefulSaveCkpt,
			SummaryAdvice: fmt.Sprintf("作业已达最长运行时限 (%s)，已触发优雅退场信号抢存最新 Checkpoint 后释放整机", snap.MaxRuntimeLimit),
		}
	}
	// 软边界预警（存储高水位或临近时限）：先记录而不遮蔽更高等级 L2/L3 僵死或申多用少检测，也不被写盘等低利用豁免吞掉
	var boundaryWarn *GovernanceDecision
	if snap.OutputDiskUsedPct >= 85.0 {
		scope := snap.OutputQuotaScope
		if scope == "" {
			scope = "workspace"
		}
		boundaryWarn = &GovernanceDecision{
			Level:         LevelL1Warn,
			ReasonCode:    "CHECKPOINT_STORAGE_NEAR_FULL",
			ExitStrategy:  ExitNone,
			SummaryAdvice: fmt.Sprintf("当前 %s 目录配额水位已达 %.1f%%，请核查 save_total_limit 配置、清理过期 Checkpoint 或申请扩容，避免写盘中途触发 EDQUOT 失败", scope, snap.OutputDiskUsedPct),
		}
	} else if pol.RuntimeWarnLead > 0 && snap.MaxRuntimeLimit > pol.RuntimeWarnLead && snap.MaxRuntimeLimit-snap.RunningDuration <= pol.RuntimeWarnLead {
		remain := (snap.MaxRuntimeLimit - snap.RunningDuration).Round(time.Minute)
		boundaryWarn = &GovernanceDecision{
			Level:         LevelL1Warn,
			ReasonCode:    "MAX_RUNTIME_APPROACHING",
			ExitStrategy:  ExitNone,
			SummaryAdvice: fmt.Sprintf("作业距最长运行时限仅剩 %s，若仍在正常收敛请在队列上限内提前申请在线续期", remain),
		}
	}

	exempt := func(by string) GovernanceDecision {
		if boundaryWarn != nil {
			return *boundaryWarn
		}
		return GovernanceDecision{Level: LevelL0Observe, ReasonCode: "EXEMPTED", ExemptedBy: by, ExitStrategy: ExitNone}
	}

	// 2. 合法窗口豁免闸门：识别正常低利用波谷与有效人工 Hold，从源头防误判与误杀
	if snap.HoldUntil != nil && now.Before(*snap.HoldUntil) {
		return exempt("ACTIVE_HOLD_TTL")
	}
	if snap.RunningDuration < pol.ColdStartExemptMin {
		return exempt("COLD_START_WINDOW")
	}
	if snap.StorageWriteMBps >= pol.CkptWriteMBpsThresh {
		return exempt("CHECKPOINT_IO_BURST")
	}
	if len(snap.Cards) == 0 {
		if boundaryWarn != nil {
			return *boundaryWarn
		}
		return GovernanceDecision{Level: LevelL0Observe, ReasonCode: "NO_GPU_TELEMETRY", ExitStrategy: ExitNone}
	}

	var sumSM, sumTensor, sumVRAM float64
	var zeroLoadCards []string
	for _, c := range snap.Cards {
		sumSM += c.SMActivePct
		sumTensor += c.TensorActPct
		sumVRAM += c.VRAMUsedPct
		if c.SMActivePct < 1.0 && c.VRAMUsedPct < 5.0 {
			zeroLoadCards = append(zeroLoadCards, c.GPUUUID)
		}
	}
	n := float64(len(snap.Cards))
	avgSM, avgTensor, avgVRAM := sumSM/n, sumTensor/n, sumVRAM/n

	// CPU 高活伴随低 SM 通常是 torch.compile / Triton 编译预热期，豁免僵死判定
	if avgSM < 2.0 && snap.ContainerCPUCores >= pol.CompileCPUThreshold {
		return exempt("CPU_COMPILE_WARMUP")
	}

	// 3. 静默僵死 (Silent Hang)：步进长期停滞 + 全卡近零计算
	if snap.SinceLastStepProgress >= pol.HangSilenceLimit && avgSM < 2.0 {
		lvl := LevelL2SuggestStop
		if pol.AllowAutoStopOnHang {
			lvl = LevelL3AutoStop
		}
		return GovernanceDecision{
			Level:         lvl,
			ReasonCode:    "SILENT_HANG_OR_IDLE_HOLD",
			ExitStrategy:  ExitFastKeepLastSafe,
			SummaryAdvice: fmt.Sprintf("连续 %s 无步进推进且全卡均 SM %.1f%%；将先留存线程栈现场并锁定最近健康断点，避免持续空烧", snap.SinceLastStepProgress.Round(time.Minute), avgSM),
		}
	}

	// 4. 部分卡空转（申多用少）：稳态期存在固定零显存零计算子集卡
	if len(zeroLoadCards) > 0 && len(zeroLoadCards) < len(snap.Cards) {
		return GovernanceDecision{
			Level:         LevelL2SuggestStop,
			ReasonCode:    "PARTIAL_GPUS_UNUSED",
			ExitStrategy:  ExitGracefulSaveCkpt,
			IdleCardUUIDs: zeroLoadCards,
			SummaryAdvice: fmt.Sprintf("检测到 %d/%d 张分配卡全程零计算零显存，疑似脚本硬编码 CUDA_VISIBLE_DEVICES 或并行度漏算；建议止损修正后重提", len(zeroLoadCards), len(snap.Cards)),
		}
	}

	// 未命中高危 L2/L3 异常时，优先输出时限/存储软边界预警
	if boundaryWarn != nil {
		return *boundaryWarn
	}

	// 5. 低效瓶颈四象限定界：高显存低 SM 属 I/O 或通信饥饿，仅 L1 定向引导绝不误杀
	if avgVRAM >= 70.0 && avgSM < 25.0 {
		return GovernanceDecision{
			Level:         LevelL1Warn,
			ReasonCode:    "COMPUTE_STARVED_IO_OR_COMM",
			ExitStrategy:  ExitNone,
			SummaryAdvice: fmt.Sprintf("显存占用 %.0f%% 但均 SM 仅 %.1f%%，属 DataLoader 读盘阻塞或 RDMA 退化导致的计算饥饿，请优先排查数据管道与网络带宽而非盲目降卡", avgVRAM, avgSM),
		}
	}
	if avgSM >= 60.0 && avgTensor < 20.0 {
		return GovernanceDecision{
			Level:         LevelL1Warn,
			ReasonCode:    "LOW_TENSOR_CORE_EFFICIENCY",
			ExitStrategy:  ExitNone,
			SummaryAdvice: fmt.Sprintf("SM 活跃度 %.0f%% 但 Tensor Core 仅 %.1f%%，建议核验 BF16/FP8 混合精度与融合算子是否生效", avgSM, avgTensor),
		}
	}
	return GovernanceDecision{Level: LevelL0Observe, ReasonCode: "HEALTHY", ExitStrategy: ExitNone}
}
```

### 训练动力学早停与差异化退场决策器

下面代码承接并升级了原训练动力学早停算法，同时兼容常规预训练/微调标量与强化学习后训练稳定性信号（`KL`散度与策略熵），并显式输出对应的**差异化优雅退场路径**：

```go
// apps/backend/internal/service/training/governor/earlystop_ref.go —— 训练动力学早停、RL 失稳判定与差异化退场参考示例
package governor

import (
	"fmt"
	"math"
)

type StepScalar struct {
	Step        int64
	TrainLoss   float64
	EvalLoss    *float64 // 仅在评估步上报，非评估步为 nil
	GradNorm    float64
	RLKL        *float64 // 强化学习策略相对参考模型的 KL 散度（非 RL 任务为 nil）
	RLEntropy   *float64 // 强化学习策略熵（非 RL 任务为 nil）
	LastSafeDir string   // 最近通过完整性校验的健康 Checkpoint 路径
}

type EarlyStopPolicy struct {
	MaxConsecutiveNaN   int     // 触发确定性早停的连续 NaN/Inf 步数，如 3
	SpikeRatioThreshold float64 // 相对 EMA 基线的尖峰涨幅红线，如 1.35 (+35%)
	MaxSpikeStreak      int     // 持续不回落触发早停建议的连续步数，如 5
	EvalPatience        int     // 验证集连续无改善评估周期上限，如 4
	EvalMinDelta        float64 // 视为有效改善的最小降幅，如 0.002
	MaxRLKL             float64 // RL KL 散度安全上限，如 0.25
	MinRLEntropy        float64 // RL 策略熵坍缩下限，如 0.05
	RLInstabilityStreak int     // RL 失稳防抖连续步数，如 5
	AllowAutoStopOnNaN  bool    // 是否授权连续 NaN 发散时自动执行 L3 止损
	IsHPOAutoPrune      bool    // 是否属于显式授权早剪枝的有界超参搜索子试验
}

type EarlyStopAdvice struct {
	Level            GovLevel     `json:"level"`
	ReasonCode       string       `json:"reasonCode"`
	ExitStrategy     ExitStrategy `json:"exitStrategy"`
	TriggerStep      int64        `json:"triggerStep"`
	BestSafeStep     int64        `json:"bestSafeStep"`
	RollbackCkptPath string       `json:"rollbackCkptPath"`
	RemediationTips  string       `json:"remediationTips"`
}

// EvaluateEarlyStop 联合评估数值发散、持续 Loss 尖峰、过拟合及 RL 失稳，输出分级早停动作与退场策略
func EvaluateEarlyStop(points []StepScalar, pol EarlyStopPolicy) EarlyStopAdvice {
	if len(points) == 0 {
		return EarlyStopAdvice{Level: LevelL0Observe, ExitStrategy: ExitNone}
	}

	var (
		emaLoss       float64
		hasEMA        bool
		nanStreak     int
		spikeStreak   int
		rlBadStreak   int
		bestEvalLoss  = math.MaxFloat64
		bestEvalStep  int64
		bestEvalCkpt  string
		noImproveEval int
		lastSafeStep  int64
		lastSafeCkpt  string
	)

	for _, pt := range points {
		// 1. 不可逆数值发散 (NaN / Inf) -> 路径 B：严禁新写覆盖，锁定异常前健康断点后快速释卡
		if math.IsNaN(pt.TrainLoss) || math.IsInf(pt.TrainLoss, 0) || math.IsNaN(pt.GradNorm) || math.IsInf(pt.GradNorm, 0) {
			nanStreak++
			if nanStreak >= pol.MaxConsecutiveNaN {
				lvl := LevelL2SuggestStop
				if pol.AllowAutoStopOnNaN {
					lvl = LevelL3AutoStop
				}
				return EarlyStopAdvice{
					Level:            lvl,
					ReasonCode:       "NUMERIC_DIVERGENCE_NAN_INF",
					ExitStrategy:     ExitFastKeepLastSafe,
					TriggerStep:      pt.Step,
					BestSafeStep:     lastSafeStep,
					RollbackCkptPath: lastSafeCkpt,
					RemediationTips:  fmt.Sprintf("连续 %d 步出现 Loss/Grad NaN 或 Inf；已锁定发散前断点 (step=%d) 防覆写，建议降学习率至 0.5× 并开启 max_grad_norm=1.0 后重跑", nanStreak, lastSafeStep),
				}
			}
			continue
		}
		nanStreak = 0

		// 2. 持续 Loss 尖峰 -> L2 建议卡片，由责任人确认回滚跳批
		if !hasEMA {
			emaLoss = pt.TrainLoss
			hasEMA = true
		} else if emaLoss > 0 && pt.TrainLoss > emaLoss*pol.SpikeRatioThreshold {
			spikeStreak++
			if spikeStreak >= pol.MaxSpikeStreak {
				return EarlyStopAdvice{
					Level:            LevelL2SuggestStop,
					ReasonCode:       "SUSTAINED_LOSS_SPIKE",
					ExitStrategy:     ExitFastKeepLastSafe,
					TriggerStep:      pt.Step,
					BestSafeStep:     lastSafeStep,
					RollbackCkptPath: lastSafeCkpt,
					RemediationTips:  fmt.Sprintf("Loss 连续 %d 步高于 EMA 基线 %.0f%% 未回落；建议排查 step=%d 前后数据分片并从断点 (step=%d) 跳过坏批次续训", spikeStreak, (pol.SpikeRatioThreshold-1)*100, pt.Step, lastSafeStep),
				}
			}
		} else {
			spikeStreak = 0
			emaLoss = 0.2*pt.TrainLoss + 0.8*emaLoss
			if pt.LastSafeDir != "" {
				lastSafeStep, lastSafeCkpt = pt.Step, pt.LastSafeDir
			}
		}

		// 3. 强化学习后训练失稳（KL 散度漂移或策略熵坍缩）
		rlAbnormal := (pt.RLKL != nil && pol.MaxRLKL > 0 && (*pt.RLKL > pol.MaxRLKL || *pt.RLKL < -0.05)) ||
			(pt.RLEntropy != nil && pol.MinRLEntropy > 0 && *pt.RLEntropy < pol.MinRLEntropy)
		if rlAbnormal {
			rlBadStreak++
			if pol.RLInstabilityStreak > 0 && rlBadStreak >= pol.RLInstabilityStreak {
				return EarlyStopAdvice{
					Level:            LevelL2SuggestStop,
					ReasonCode:       "RL_KL_OR_ENTROPY_INSTABILITY",
					ExitStrategy:     ExitFastKeepLastSafe,
					TriggerStep:      pt.Step,
					BestSafeStep:     lastSafeStep,
					RollbackCkptPath: lastSafeCkpt,
					RemediationTips:  fmt.Sprintf("连续 %d 步检测到 RL KL 散度越界或策略熵坍缩；建议上调 kl_coef、放宽 Clip 上限或回滚至 step=%d 检查点并抽检样本", rlBadStreak, lastSafeStep),
				}
			}
		} else {
			rlBadStreak = 0
		}

		// 4. 验证集收敛停滞与过拟合（HPO 授权场景走 L3 自动剪枝，常规长训走 L2 建议）
		if pt.EvalLoss != nil && !math.IsNaN(*pt.EvalLoss) {
			if *pt.EvalLoss < bestEvalLoss-pol.EvalMinDelta {
				bestEvalLoss, bestEvalStep = *pt.EvalLoss, pt.Step
				if pt.LastSafeDir != "" {
					bestEvalCkpt = pt.LastSafeDir
				}
				noImproveEval = 0
			} else {
				noImproveEval++
				if pol.EvalPatience > 0 && noImproveEval >= pol.EvalPatience {
					lvl := LevelL2SuggestStop
					if pol.IsHPOAutoPrune {
						lvl = LevelL3AutoStop
					}
					return EarlyStopAdvice{
						Level:            lvl,
						ReasonCode:       "EVAL_PLATEAU_OR_OVERFIT",
						ExitStrategy:     ExitGracefulSaveCkpt,
						TriggerStep:      pt.Step,
						BestSafeStep:     bestEvalStep,
						RollbackCkptPath: bestEvalCkpt,
						RemediationTips:  fmt.Sprintf("验证集 eval_loss 连续 %d 轮未优于历史最优值 (%.4f @ step=%d)，建议停止无效迭代并直接取 step=%d 检查点发起独立评测", noImproveEval, bestEvalLoss, bestEvalStep, bestEvalStep),
					}
				}
			}
		}
	}

	return EarlyStopAdvice{Level: LevelL0Observe, ExitStrategy: ExitNone, BestSafeStep: bestEvalStep, RollbackCkptPath: bestEvalCkpt}
}
```

在`Ubuntu 26.04 LTS`开发工作台终端中，算法工程师可通过`platform-cli`实时查看作业运行期效能研判结果、为专项调优作业申请带`TTL`的临时豁免，或按`Plan-Confirm-Apply`契约执行确认早停并一键回滚健康断点：

```bash
# 1. 查看在跑作业的四路运行期治理画像与当前防误杀豁免状态
platform-cli job governor status qwen72b-sft-r1 -o json

# 2. 为正在执行大规模离线分析的长训作业申请 12 小时受控临时豁免（到期自动失效）
platform-cli job governor hold qwen72b-sft-r1 --ttl 12h --reason "long-context-eval-sweep"

# 3. 核对早停诊断草案后，凭确认令牌执行快速止损并锁定异常前健康 Checkpoint
platform-cli job stop qwen72b-sft-r1 --strategy fast-keep-last-safe --confirm-token cfm_9a82f1...
```

## 总结

运行期资源治理与止损模块补齐了开发训练平台在“事前准入预检”与“事后`FinOps`分账”之间最关键的事中效能防线，使集群有效算力利用率（`Goodput`）真正做到可控可治：

1. **以四路无侵入探测打破传统`GPU-Util`假忙黑盒**：联合`DCGM`细粒度剖析计数器（`SM / Tensor / DRAM`）、日志与`tfevents`步进心跳、异步解析训练动力学标量及边界账本，在零侵入训练脚本前提下穿透运行期空转与静默训崩。
2. **先过五类合法低利用窗口豁免闸门，从源头杜绝误判与误杀**：精准识别并豁免冷启动加载、`CPU`算子编译预热、大体积`Checkpoint`写盘、周期`Eval / RL`翻台与带`TTL`的人工`Hold`白名单，既避免告警疲劳，也彻底打消生产环境启用分级止损的后顾之忧。
3. **统一闭环四类运行期浪费**：将静默僵死留证止损、部分卡空转（申多用少）实时拦截、四象限低效定界（避免`I/O`饥饿误推降卡）、五类训练动力学早停与`HPO`早剪枝，以及`MaxRuntime`运行时长熔断与基于个人/团队分级目录配额的`Checkpoint`防爆治理收口至同一治理框架。
4. **以`L0 ~ L3`分级状态机与差异化退场保住每一张卡时**：严格区分“进度有效类退场（`SIGTERM`抢存最新断点）”与“状态污染类退场（严禁覆写并锁定异常前`LastSafeCheckpoint`后快速释卡）”，把省下来的整机算力秒级交还给健康排队的研发任务。

至此，从单点交互开发、同步与强化学习训练、白盒排障诊断、多实验对比复现到运行期资源止损治理的全部单作业与多试验研发能力均已齐备。接下来，我们将把这些积木串联为昼夜无人值守的工业化产线——下一篇将深入拆解[端到端模型生产流水线（Pipeline）：语料衔接、微调对齐与评测准入](https://johng.cn/ai/thousand-gpu-cluster/end-to-end-model-production-pipeline-dag-and-quality-gate)。

## 参考资料

- [NVIDIA DCGM Exporter: GPU Telemetry & Profiling Metrics for Kubernetes](https://github.com/NVIDIA/dcgm-exporter)
- [NVIDIA Data Center GPU Manager (DCGM) Profiling Metrics Documentation](https://docs.nvidia.com/datacenter/dcgm/latest/user-guide/feature-overview.html#profiling-metrics)
- [VictoriaMetrics Official Documentation: High-Performance Time-Series Monitoring](https://docs.victoriametrics.com/)
- [PyTorch Distributed Checkpoint (DCP): Asynchronous & Elastic Checkpointing](https://docs.pytorch.org/docs/stable/distributed.checkpoint.html)
- [PyTorch Distributed Debugging & NCCL Flight Recorder Guide](https://docs.pytorch.org/docs/stable/distributed.html#debugging-torch-distributed-applications)
- [Kubernetes Pod Lifecycle: Termination of Pods & terminationGracePeriodSeconds](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination)
- [CNCF Volcano: Job Lifecycle Policies & Queue Governance](https://github.com/volcano-sh/volcano)
- [KubeRay: Running Ray Applications & RayJob Lifecycle on Kubernetes](https://github.com/kuberay-project/kuberay)
- [Optuna Pruners: Asynchronous Successive Halving (ASHA) & Hyperband](https://optuna.readthedocs.io/en/stable/reference/pruners.html)
- [NVIDIA Megatron-LM: Ongoing Research Training Transformer Models at Scale](https://github.com/NVIDIA/Megatron-LM)
- [DeepSpeed: Deep Learning Optimization Library](https://github.com/deepspeedai/DeepSpeed)
- [Triton Compiler: Open-Source GPU Programming Language & Kernel Compilation](https://github.com/triton-lang/triton)
