---
title: "51 | 强化学习异构后训练：混合引擎、KubeRay成组编排与转译实战"
url: "https://johng.cn/ai/infra/rlhf-post-training-kuberay-hybrid-engine-and-verifier"
markdown_url: "https://johng.cn/ai/infra/rlhf-post-training-kuberay-hybrid-engine-and-verifier.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.5 开发训练平台与模型流水线建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-10-03"
updated: "2026-10-03"
description: "强化学习后训练交织在线采样、判分与梯度更新，单同构脚本难以承载，缺成组调度更易引发算力死锁。循序拆解四大角色与混合及分离双范式，权衡VolcanoJob与KubeRay三类编排路线，落地无卡Head成组护栏、转译代码与实操。"
keywords: ["千卡集群实战", "强化学习后训练", "RLHF与GRPO", "PPO与RLVR", "MPMD异构编排", "KubeRay编排", "VolcanoJob多Task编排", "Ray编排选型", "RayJob与RayCluster", "Volcano成组调度", "verl框架", "OpenRLHF", "Hybrid Engine混合引擎", "分离式采样与训练", "无卡Head成组护栏", "RayJob转译代码", "Ubuntu 26.04实战"]
---

# 51 | 强化学习异构后训练：混合引擎、KubeRay成组编排与转译实战

## 强化学习后训练入门与角色分工

![强化学习后训练四类异构计算角色分化、三大生产事故与同卡分时混合引擎及跨池解耦分离编排横向对比](https://johng.cn/assets/images/image-b3754ec7f7f27e12dd1af709f7ee024b.webp)

如果把大模型训练比作培养一名解题高手，上一篇介绍的预训练（`PT`）、监督微调（`SFT`，含`LoRA`微调）与离线偏好优化（`DPO / ORPO / KTO`），本质上都像**“拿着提前印好的教材与参考卷子刷题”**——样本是静态准备好的，所有加速卡在同一时刻执行完全相同的前向与反向计算，属于整齐划一的**`SPMD`（单程序多数据）同构范式**，因此可以统一交由原生[`VolcanoJob`](https://github.com/volcano-sh/volcano)单同构任务配合`torchrun`承接。

但当模型需要攻克复杂数学证明、大型代码工程与多步骤智能体规划时，光靠背诵静态范文远远不够，还必须进入**在线强化学习后训练**阶段。它更像一场**“现场闭卷做题 → 实时批改打分 → 当场复盘改脑子 → 用新脑子再做下一批题”**的动态循环：模型一边在训练过程中实时生成新回答，一边根据裁判或判题器的即时反馈调整自身参数。正因如此，单次迭代里同时穿插了推理答题、判分体检与梯度训练等截然不同的计算任务，彻底打破了同构锁步假设，在运行时需要面向**`MPMD`（多程序多数据）**的多角色异构分布式执行框架（如[`Ray`](https://github.com/ray-project/ray)）来协同承接。

### 一张表理清RLHF、PPO、GRPO与RLVR

初学者接触强化学习后训练时，最容易被`RLHF`、`PPO`、`GRPO`、`RLVR`这四个高频缩写绕晕。其实它们并不是四个互相替代的并列算法，而是分别落在**两个正交维度**上——**“谁来打分（奖励来源）”**与**“怎么根据分数改参数（策略优化算法）”**：

| 术语缩写 | 所属维度 | 通俗理解 | 典型特点与工程搭配 |
| :---: | :---: | :--- | :--- |
| **`RLHF`**<br/>基于人类反馈的强化学习 | 奖励来源<br/>（谁来打分） | 请“人工智能阅卷老师”按人类喜好主观打分 | 先用人类偏好标注数据训练一个独立的神经网络**奖励模型（`RM`）**充当裁判，擅长通用对话流畅度、风格与安全性对齐 |
| **`RLVR`**<br/>可验证奖励强化学习 | 奖励来源<br/>（谁来打分） | 请“客观判题机”按确定性对错自动判分 | 面向数学推导、代码编写等有标准对错的任务，由数学符号校验器或代码单元测试沙箱（**`Verifier`**）直接判定对错并回传精确分值，常用于激发深度思考能力 |
| **`PPO`**<br/>近端策略优化 | 优化算法<br/>（怎么改参数） | 稳扎稳打的经典四角色策略更新法 | 通过限制单步策略更新幅度防止训练震荡崩塌；落地时通常需同时维护`Actor`、`Reference`、`Reward`与`Critic`四个模型角色，显存开销较大 |
| **[`GRPO`](https://arxiv.org/abs/2402.03300)**<br/>组相对策略优化 | 优化算法<br/>（怎么改参数） | “同题多答、组内比拼”的轻量更新法 | 由`DeepSeekMath`提出，直接省去与主模型体积相当的`Critic`价值网络，改为对同一道题并发生成一组（`G`条）候选回答，以组内平均分为基准比拼相对优劣，显存更省，工程中常与`RLVR`组合训练推理模型 |

一句话总结两者的组合规律：**开放对话与风格安全对齐常采用`RLHF + PPO / GRPO`，而数学推理与代码工程对齐常采用`RLVR + GRPO`**。

### 一道题如何走完一轮强化学习：四大角色全链路

搞清算法名词后，再来看一轮真实的强化学习迭代（`1 Step`）究竟发生了什么。假设我们从题库里抽出一道编程题——*“编写一个支持并发读写的`LRU`缓存并通过边界测试”*，它会在集群中顺次经过**四大计算角色**与**一次参数刷新**，跑完一个完整闭环：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 28, "rankSpacing": 30, "padding": 12}}}%%
flowchart TB
    P["<b>题库输入 Prompt</b> · 例如：实现并发 LRU 缓存并通过边界测试"]
    R1["<b>① Rollout 在线答题采样</b><br/>策略模型切至推理引擎（vLLM / SGLang），并发写出 G 条候选草稿"]
    R2["<b>② Reward / Verifier 批改打分</b><br/>RM 裁判主观打分，或外置无网沙箱跑单测给出精确得分"]
    R3["<b>③ Reference / Critic 防跑偏体检</b><br/>对照初始冻结底稿算 KL 散度，并计算每条答卷的组内优势 Advantage"]
    R4["<b>④ Actor Trainer 复盘更新参数</b><br/>切回训练引擎（FSDP / Megatron），强化高分路径、压低低分路径"]

    P --> R1
    R1 --> R2
    R2 --> R3
    R3 --> R4
    R4 -.->|"<span style='white-space:nowrap'><b>⑤ 权重在线热同步</b><br/>将新参数刷新回考场</span>"| R1

    classDef inNode fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    classDef roll fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef rew fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef ref fill:#F0FDFA,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef trn fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    class P inNode;
    class R1 roll;
    class R2 rew;
    class R3 ref;
    class R4 trn;
```

沿着上面的闭环，把每个环节干的活和它对底层硬件的“脾气”逐一拆开，就一目了然了：

1. **第`1`步：`Rollout`（在线轨迹采样）——“考生现场打草稿做题”**。当前正在接受训练的策略模型先切换到**推理引擎形态**（借助[`vLLM`](https://github.com/vllm-project/vllm)或[`SGLang`](https://github.com/sgl-project/sglang)等连续批处理引擎），一口气针对这道题独立写出`G`份（如`8 ~ 64`份）不同思路的思维链草稿与代码，每一份完整作答过程称为一条**轨迹（`Trajectory`）**。这一步需要逐个`Token`自回归吐字，频繁搬运显存中的权重与缓存，属于典型的**显存带宽受限推理负载**，往往吃掉整场强化学习`60% ~ 80%`的墙钟耗时。
2. **第`2`步：`Reward / Verifier`（奖励与环境判分）——“阅卷老师或判题机批改”**。把这`G`份答卷送去打分：如果是开放问答，交给神经网络奖励模型（`Reward Model`）做一次轻量前向推演打综合分；如果是代码或数学题，则交给确定性验证器（`Verifier`）——例如把生成代码塞进隔离无网代码沙箱编译跑单元测试，全部通过得`1`分、报错或超时得`0`分。这一步属于**高突发`CPU`沙箱或轻量异构推理负载**。
3. **第`3`步：`Reference / Critic`（防跑偏体检与算基准分）——“对照初始底稿防走火入魔”**。如果只看分数盲目改模型，模型可能钻空子输出一堆乱码骗高分（即奖励作弊，却丢掉了原本流畅说话的能力）。因此必须拿训练开始前**冻结存档的初始`SFT`副本**——即**参考模型（`Reference`）**——把这`G`份回答也算一遍概率，计算新旧输出分布的差距，也就是**`KL`散度惩罚项**（相当于拴在模型身上的安全绳）。此外还要算出每份答卷“比预期平均水平好多少还是差多少”，即**优势值（`Advantage`）**：`PPO`算法需额外维护一个**价值网络（`Critic`）**充当“估分助教”来算基准，而`GRPO`算法直接拿这`G`份答卷的组内平均分当基准，彻底省掉了`Critic`的显存与算力。
4. **第`4`步：`Actor Trainer`（策略梯度反向更新）——“考生拿红笔批注的卷子复盘改脑子”**。同一个策略模型切回**训练引擎形态**（基于[`PyTorch FSDP`](https://docs.pytorch.org/docs/stable/fsdp.html)全分片数据并行或[`Megatron-LM`](https://github.com/NVIDIA/Megatron-LM)多维并行），对优势值为正的高分草稿“强化记忆（提高以后这样答的概率）”，对优势值为负的低分草稿“削弱记忆（压低出错思路的概率）”，同时叠加`KL`偏离约束执行混合精度反向传播与优化器步进。这一步属于重度的**矩阵算力与跨机`RDMA`集合通信密集负载**。
5. **第`5`步：`Weight Sync`（权重在线热同步）——“把刚更新的新脑子刷新给下一轮考场”**。参数改完后，必须立刻把新权重同步回`Rollout`推理引擎，再开启下一轮抽题作答。

为了方便随时对照查阅，下表浓缩了四大核心计算角色的职责与硬件特征：

| 计算角色与通俗比喻 | 核心职责 | 参数是否更新 | 硬件负载特征与常用引擎 | `PPO` / `GRPO` |
| :---: | :--- | :---: | :--- | :---: |
| **`Rollout`**<br/>在线采样 · 现场答题考生 | 对每道题并发自回归生成`G`条完整草稿与回答 | 否（接收新权重） | 显存带宽受限、占总耗时`60% ~ 80%`；`vLLM / SGLang` | 均必需 |
| **`Reward / Verifier`**<br/>奖励判分 · 阅卷机 / 老师 | 给每条候选回答打分（主观`RM`或客观沙箱单测） | 否（只读判分） | 高突发`CPU`沙箱编译或轻量`GPU`前向推理 | 均必需 |
| **`Reference`**<br/>参考模型 · 冻结入学底稿 | 只算前向输出`KL`散度，防止模型钻漏洞跑偏 | 否（永久冻结） | 纯前向矩阵计算、无优化器与梯度显存开销 | 均必需 |
| **`Critic`**<br/>价值网络 · 估分助教 | 预测各步骤预期累计回报，降低策略更新方差 | **是**（反向更新） | 与主模型体量相近的重度训练负载 | `PPO`需 / `GRPO`省去 |
| **`Actor Trainer`**<br/>策略训练 · 复盘改脑考生 | 结合优势值与`KL`约束做反向传播、更新主模型权重 | **是**（反向更新） | 算力与`RDMA`通信双密集；`FSDP / Megatron-LM` | 均必需 |

:::tip 避坑辨析：文章里两个同名的“Actor”千万别混淆
初学者阅读强化学习与分布式系统资料时，经常在**`Actor`**这个词上卡壳，因为它在本领域有两个截然不同的身份：
- **强化学习算法里的`Actor`（策略模型）**：源于经典`Actor-Critic`（行动者-评论家）理论，指**正在接受训练、负责对外作答的大模型本身**。注意`Rollout`采样引擎和`Actor Trainer`训练引擎操作的是**同一个策略模型**，只是前者用它做推理答题、后者对它做反向改参。
- **分布式引擎`Ray`里的`Ray Actor`（远程有状态工作进程）**：指[`Ray`](https://github.com/ray-project/ray)框架中常驻在某台节点上、长期持有显存对象（如一个`vLLM`实例或一份`FSDP`模型分片）并可被远程调用的`Python`类实例。

后文凡指代待训练的大模型时，均明确写作**策略模型 / `Actor Trainer`**；凡指代`Ray`分布式对象时，均明确写作**`Ray Actor`**。
:::

### 为什么SPMD扛不住与三大生产痛点

看懂了上面的单步循环，也就能直觉理解**`SPMD`**与**`MPMD`**的根本差异：

- **`SPMD`（单程序多数据，如预训练 / `SFT`）像“千人广播体操”**：所有`GPU`运行同一份脚本、同一步前向、同一步通信同步梯度，节奏与硬件诉求完全一致，用上一篇的单同构`VolcanoJob`加`torchrun`就能高效编排。
- **`MPMD`（多程序多数据，如在线强化学习）像“多工种协作流水线”**：同一轮训练里同时存在高吞吐推理引擎、无网代码沙箱、只读前向参考模型与重度分布式训练器，不同工种对`GPU`显存、张量并行切分、`CPU`核数和网络隔离的要求大相径庭，甚至同一批卡还要在推理引擎与训练引擎之间来回变身。

如果强行拿传统单同构`SPMD`锁步脚本硬塞上述四类角色，或者缺乏针对性的平台编排护栏，生产集群立刻会撞上三类典型事故：

1. **跨角色非原子调度引发算力死锁**：训练角色组率先抢到`32`张卡启动干等，而负责出题采样的`Rollout`组却因队列资源紧张卡在`Pending`挂起状态，双方互不相让、白白空烧数小时卡时。
2. **每步落盘中转权重拖垮迭代吞吐**：每轮`Actor Trainer`更新完上百`GB`策略参数后，如果通过写入共享存储再由推理引擎重新读盘来同步权重，单步磁盘`I/O`停顿就长达数分钟，直接拖垮整场实验节奏。
3. **长思维链尾部慢样本拖空整群算力**：深度思考训练中，同一批`64`道题里可能`90%`的题目写`2,000 Token`就已交卷，唯独个别难题反复自我推翻、一路写到`32K Token`，导致整批加速卡在采样尾段陷入大面积空转等待（业界称为**`Rollout Straggler`**，采样拖尾掉队现象）。

## 两大资源编排范式选型与对比

![强化学习两大资源编排范式选型与对比：同卡分时混合引擎与跨池解耦分离编排的运行机理、五维工程权衡与控制面双模统一路由](https://johng.cn/assets/images/image-1-bfd24c23206e4649d6d3a7cd9ae8ea46.webp)

看清了四个角色的分工，基础设施工程师马上会面临第一道核心架构选择题：**集群里宝贵的`GPU`卡，到底该怎样分配给`Rollout`（采样考场）和`Actor Trainer`（复盘教室）**？

围绕这一核心问题，以[`verl`](https://github.com/verl-project/verl)（火山引擎开源的`HybridFlow`架构强化学习框架）和[`OpenRLHF`](https://github.com/OpenRLHF/OpenRLHF)（基于`Ray`与`vLLM`的开源强化学习框架）为代表的现代后训练体系，演化出**两种主流资源编排范式**。

### 同卡分时混合引擎与跨池解耦分离解析

为了瞬间建立画面感，不妨用两种常见的场地经营方式来类比这两套架构：

1. **范式一：同卡分时混合引擎（`Colocated / Hybrid Engine`）——“一套场地、分时段翻台”**
   - **怎么运转**：好比一家餐厅共用同一片大厅，上午全员摆成考场、下午全员翻台成自习室。假设作业申请了`16`张卡（`2`台八卡整机），系统不把卡拆成两拨，而是先让**全部`16`张卡**启动`vLLM / SGLang`全速答题采样（`Rollout`）；本批题目答完后，立刻让推理引擎“收摊腾显存（`Sleep`睡眠释放`KV Cache`）”，同一批`16`张卡原地唤醒`FSDP / Megatron`做梯度反向更新（`Actor Trainer`）；学完后再在**本机显存内部**原地完成参数视图切换并唤醒推理引擎，直接开写下一批题。
   - **为什么切换时需要权重重排（`Resharding`）**：推理引擎和训练引擎拆分模型权重的习惯不一样——例如推理时`8`张卡常按**张量并行（`TP`）**切分矩阵层，训练时则常按**`FSDP`**把参数均匀摊平到全部`16`张卡上。好比同一套教材，考试时按章节分给`4`人拿着，复盘时按页码均匀拆给`16`人拿着；在两阶段切换瞬间，框架按目标切分方式把显存里的参数重新拼装一遍，这个动作就叫**权重重排（`Resharding`）**。因为都在同一批卡的显存里完成，无需跨池搬运数据，耗时极短。
   - **特点与边界**：不存在“采样卡闲着等训练卡”或“训练卡闲着等采样卡”的池间空转，**单卡综合利用率高**，且天然严格满足**同策略（`On-Policy`）**要求——考场用的永远是刚刚学完的最新一版参数，没有任何策略滞后偏差；但短板在于必须等整批所有题全答完才能统一翻台，遇到超长思维链尾段时容易集体空等。

2. **范式二：跨池解耦分离编排（`Disaggregated Rollout & Trainer`）——“前店后厂、流水线错峰并行”**
   - **怎么运转**：把集群物理拆成两拨专属算力池，例如`16`张卡组成`rollout-group`当“前店考场”专职不停答题，另`16`张卡组成`trainer-group`当“后厂教室”专职不停复盘改参数。后厂每算完一轮新权重，就通过跨机高速`RDMA`参数网发起**`NCCL Broadcast`**（一对多显存直传广播），秒级把新权重推给前店考场显存。
   - **怎么靠一步异步（`One-Step Off-Policy / Async Rollout`）化解拖尾**：前店与后厂物理分开后，就可以打破严格的“你干完我再干”，跑出流水线重叠——**当后厂教室正在用第`N`批试卷做反向更新时，前店考场已经用略滞后一轮的参数提前开写第`N+1`批试卷**！长题和短题在持续流动的采样池里自动错峰，训练池几乎不会断粮空等。
   - **特点与边界**：既能按需为采样池和训练池配置不同型号的加速卡或并行切分策略，又能用异步流水线大幅缓解`32K ~ 64K`超长思维链与多轮工具调用（**`Agent RL`**）的拖尾瓶颈；代价是两池卡数配比（如`Rollout : Trainer = 2:1`还是`3:1`）需结合实测耗时精细调平，同时异步采样会引入一轮轻微的策略滞后，需在算法侧通过重要性采样裁剪保证收敛稳定。

通过下面这张运行节奏图，可以一眼看清“同卡分时翻台”与“跨池流水线并行”的时间轴差别：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 36, "padding": 14, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart TD
    subgraph ModeA ["<span style='white-space:nowrap'><b>范式一：同卡分时混合引擎（同一批 GPU 交替翻台 · 严格 On-Policy）</b></span>"]
        direction LR
        A1["<b>阶段 1 · 全卡采样</b><br/>vLLM / SGLang 占满显存<br/>生成第 N 批候选轨迹"] --> A2["<b>显存睡眠与机内重排</b><br/>Sleep 释放 KV Cache<br/>原地完成 Resharding"] --> A3["<b>阶段 2 · 全卡训练</b><br/>唤醒 FSDP / Megatron<br/>更新参数后切回采样"]
    end

    subgraph ModeB ["<span style='white-space:nowrap'><b>范式二：跨池解耦分离编排（双池流水重叠 · 支持一步异步）</b></span>"]
        direction LR
        B1["<b>前店 Rollout 采样池</b><br/>持续生成第 N+1 批长思维链<br/>短题出队立即补入新题"] <==>|"<span style='white-space:nowrap'>持续喂入新轨迹 / 跨机 NCCL 显存广播权重</span>"| B2["<b>后厂 Trainer 训练池</b><br/>同步复盘第 N 批轨迹<br/>执行反向传播与参数步进"]
    end

    ModeA ~~~ ModeB

    classDef p1 fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef sw fill:#F0FDFA,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef p2 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    class A1,B1 p1;
    class A2 sw;
    class A3,B2 p2;
    style ModeA fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#1E293B;
    style ModeB fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
```

### 双范式横向对比与选型决策建议

把两种范式放到同一张评估矩阵中横向比较，各自的技术边界与工程权衡便非常清晰：

| 评估维度 | **同卡分时混合引擎**<br/>（`Colocated / Hybrid Engine`，如`verl`） | **跨池解耦分离编排**<br/>（`Disaggregated`，如`OpenRLHF / 异步RL`） |
| :---: | :--- | :--- |
| **物理资源排布** | 同一组八卡整机分时复用：采样期跑`vLLM / SGLang`，训练期卸载`KV Cache`原地唤醒`FSDP / Megatron` | 物理拆分为独立的`rollout-group`与`trainer-group`两套工作节点组，可绑定不同卡型与并行度 |
| **权重热同步路径** | **机内显存零跨网重排（`Resharding`）**，配合睡眠唤醒（`Sleep / Wakeup`）快速切换视图 | 经跨机`RDMA`高速参数网发起`NCCL Broadcast`，显存到显存广播最新策略权重 |
| **抗长尾与同步策略** | 严格锁步交替（纯粹`On-Policy`），超长思维链尾段易出现短题空等长题 | **支持一步异步流水重叠（`One-Step Off-Policy / Async Rollout`）**，持续平滑削峰填谷 |
| **主要工程挑战** | 需严防推理与训练切换时的显存碎片与`OOM`，长尾问题依赖引擎连续批处理与截断控制 | 需动态平衡两池卡数比例避免一端饥饿，并控制异步滞后步数维持算法收敛 |
| **典型适用场景** | **常规长度（如`4K ~ 16K`）`On-Policy GRPO / PPO`对齐**，追求高单卡复用率与极简配置 | **超长思维链（`32K ~ 64K`）、多轮工具交互`Agent RL`或需异构卡型配比的大规模后训练** |

基于上述场景差异，企业训练平台不必把架构写死在单一模式上：**后文的控制面`Go`转译器同时支持同卡分时混合引擎（`hybrid_colocated`）与跨池解耦分离（`disaggregated`）双模式按需切换**；文末的`Ubuntu 26.04`集群实操则选取常规`GRPO`对齐中资源复用效率较高的`verl`同卡混合引擎模式演示完整落地链路，遇到超长思维链或智能体异步后训练场景时，可沿同一转译契约切换至分离池模式。

## 云原生编排选型与成组调度

![云原生Ray编排方案选型与成组调度护栏：容器内运行时与K8s编排底座两层解耦、三种云原生Ray编排路线横向权衡及三条通用成组护栏](https://johng.cn/assets/images/image-2-d8653db76332f0c877e1662e81512441.webp)

搞懂了角色分工与双编排范式，接下来进入云原生落地层：**在已部署[`Volcano`](https://github.com/volcano-sh/volcano)的`Kubernetes`算力集群上，究竟有哪些可选方案把`verl / OpenRLHF`这一堆异构进程组安全、原子地拉起来**？

### 拆清两层依赖：为什么需要Ray而非必须KubeRay

很多熟悉同步训练的读者都会产生两个递进疑问：**第一，既然`VolcanoJob + torchrun`已经把多机同步训练跑得很稳了，为什么强化学习后训练要引入`Ray`？第二，既然底层已经有`VolcanoJob`及其插件，能否直接用`VolcanoJob`运行`verl`，是否必须额外引入`KubeRay`**？

要避免把技术选型混为一谈，必须先把**容器内分布式运行时**与**`Kubernetes`侧编排控制器**这两层依赖拆清楚：

1. **容器内运行时层面（`Ray`对比`torchrun`）**：`torchrun`天生面向“所有节点齐步执行同一份程序”的`SPMD`场景，缺乏在单次作业里同时编排**多个不同角色进程组**、按步骤动态发起远程方法调用并在进程间零拷贝传递大批量采样轨迹的能力。而[`Ray`](https://github.com/ray-project/ray)作为面向`Python`与`AI`负载的开源分布式计算引擎，原生提供远程有状态`Ray Actor`与分布式共享内存对象存储（`Object Store`），天然契合“一个主循环指挥多拨异构工人干活”的后训练模式——主流强化学习框架（如`verl`的`RayWorkerGroup / RayResourcePool`与`OpenRLHF`）的多机分布式调度均构建在`Ray`集群之上。
2. **`Kubernetes`编排层面（`VolcanoJob`对比`KubeRay`）**：[`KubeRay`](https://github.com/kuberay-project/kuberay)只是在`Kubernetes`上拉起并托管`Ray`集群与批作业的云原生`Operator`之一，**并非运行`verl`的唯一路径**。只要能在`Kubernetes`里把`Ray Head`与各组`Worker`进程成组拉起并完成作业生命周期回收，无论是直接复用`VolcanoJob`还是引入`KubeRay`，都可以正常驱动`verl`运行。

在对比具体编排方案前，先看清`Ray`集群内部`Head`协调节点与多个`Worker`算力节点如何通过`GCS`（全局控制存储，负责登记所有节点与`Ray Actor`位置的名册）、本地`Raylet`调度器与共享内存`Object Store`协同运转：

![Ray集群核心节点架构：Head节点承载全局控制存储GCS、驱动器进程与自动扩缩器，多个Worker节点通过本地Raylet调度器与共享内存Object Store协同执行异构计算任务](https://johng.cn/assets/images/image-1-425b8fcdd271329d0bde700fc6179185.webp)

### 三种Ray编排方案横向对比与选型取舍

围绕“如何在`Kubernetes + Volcano`底座上拉起`Ray`集群并运行`verl`等在线强化学习任务”，工程落地主要有**三种可选方案**。下面先逐一拆解各自的实现方式与能力边界，再进行横向对比与落地取舍。

#### 方案一：VolcanoJob内置ray插件

- **实现方式**：在`VolcanoJob`的`spec.plugins`中启用内置`ray`插件（自动联动`svc`插件），由`Volcano`为`head`和`worker`注入`ray start`指令、开放`6379 / 8265 / 10001`端口并生成`<job-name>-head-svc`（具体机制与测试踩坑可参考[通过Volcano Job插件部署使用Ray Cluster](https://johng.cn/ai/volcano-ray-plugin)与[Volcano Job Plugin详解](https://johng.cn/cloud-native/volcano-job-plugin)）。
- **核心局限**：该插件**只提供常驻`RayCluster`语义，不具备一次性批作业（`RayJob`）语义**——`ray start --block`会持续阻塞，必须另起提交`Pod`或`kubectl exec`手动触发`verl.trainer.main_ppo`，训练结束后也不会自动销毁作业释放显卡；同时插件参数仅支持单一`--head`与单一`--worker`任务名，难以直接建模分离式后训练的多组异构`WorkerGroup`；此外自定义`command`灵活性受限，且隐式启用的`svc`插件默认会生成同作业`Ingress NetworkPolicy`，易拦截外部提交器与`Dashboard`代理访问（需显式配置`svc: ["--disable-network-policy=true"]`或补充放行策略）。

#### 方案二：纯VolcanoJob多Task与svc/env插件

- **实现方式**：绕开约束较多的内置`ray`插件，直接把`VolcanoJob`当作通用多角色容器编排原语——仅开启最成熟稳定的`svc`（提供`Headless Service`固定域名）与`env`插件，在同一个`VolcanoJob`内声明`1`个`0-GPU`的`head`任务与`1`个或多个异构`worker`任务（如分离式下的`rollout-worker`与`trainer-worker`）。由`head`容器脚本后台启动`ray start --head --num-gpus=0`、轮询等待`Worker`总卡数就绪后**前台直跑`python3 -m verl.trainer.main_ppo`**，再给`head`任务配置**`TaskCompleted -> CompleteJob`**策略，实现“主进程结束即原子销毁全部`Worker`并秒级归还队列卡时”。
- **优劣边界**：最大优势是**零新增`Operator`与`CRD`**，与同步训练彻底统一在单一`VolcanoJob`可观测与`HyperNode`拓扑体系内，无跨控制器版本滞后；短板在于平台需自行维护`Shell`启动与探活胶水（例如区分`Worker`久等超时、节点失联与业务报错，防范`Driver`与`GCS`同容器`OOM`连带崩溃），且`VolcanoJob`天生为静态批作业模型，不支持运行时动态扩缩容、单`Worker`故障就地重建而不杀`Head`及`GCS`高可用持久化。

若团队追求零新增`Operator / CRD`、仅在纯`Volcano`底座上运行固定节点批式`verl`作业，可参考以下核心骨架（生产落地时同样由控制面统一补齐非`root`身份、共享网盘、`/dev/shm`与多轨`RDMA`注解等五道公共基线）：

```yaml
# verl-grpo-vcjob.yaml —— 零新增 Operator：纯 VolcanoJob 多 Task + svc/env 运行 verl 的核心骨架
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: qwen-grpo-vcjob
  namespace: ws-llm
spec:
  minAvailable: 3                  # 1 Head + 2 Worker 绑定同一 PodGroup 原子成组放行
  schedulerName: volcano
  queue: llm-posttrain
  ttlSecondsAfterFinished: 300
  plugins:
    env: []
    svc: []                        # 如需跨 Job 访问 Dashboard，可改为 ["--disable-network-policy=true"]
  policies:
    - event: PodEvicted
      action: RestartJob
    - event: PodFailed
      action: RestartJob
  tasks:
    - name: head
      replicas: 1
      policies:
        - event: TaskCompleted     # 关键：verl 主进程正常退出即整组完结，立即回收全部 Worker GPU
          action: CompleteJob
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: ray-head
              image: harbor.ai.internal/rlhf/verl:0.4-ubuntu26.04
              command: ["/bin/bash", "-c"]
              args:
                - |
                  set -euo pipefail
                  ray start --head --port=6379 --dashboard-host=0.0.0.0 --num-gpus=0
                  python3 -c 'import time, ray
                  ray.init(address="auto")
                  while ray.cluster_resources().get("GPU", 0) < 16:
                      time.sleep(3)
                  ray.shutdown()'
                  python3 -m verl.trainer.main_ppo algorithm.adv_estimator=grpo \
                    trainer.n_gpus_per_node=8 trainer.nnodes=2 ...
              resources:
                requests: { cpu: "8", memory: "32Gi" }
                limits:   { cpu: "8", memory: "32Gi" }
    - name: worker                 # 分离式模式可继续追加 rollout-worker / trainer-worker 多个 Task
      replicas: 2
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: ray-worker
              image: harbor.ai.internal/rlhf/verl:0.4-ubuntu26.04
              command: ["/bin/bash", "-c"]
              args:
                - |
                  set -euo pipefail
                  HEAD_ADDR="qwen-grpo-vcjob-head-0.qwen-grpo-vcjob:6379"
                  until ray health-check --address="${HEAD_ADDR}" >/dev/null 2>&1; do sleep 3; done
                  exec ray start --address="${HEAD_ADDR}" --block
              resources:
                requests: { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
                limits:   { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
```

#### 方案三：KubeRay联动Volcano批调度集成

- **实现方式**：在集群中部署`CNCF`生态的[`KubeRay Operator`](https://github.com/kuberay-project/kuberay)并开启`batchScheduler.name=volcano`集成，通过`RayJob`声明`headGroupSpec`、一组或多组异构`workerGroupSpecs`与`entrypoint`，同时联动`Volcano`队列和单一`PodGroup`完成全员成组调度。
- **四层组件职责分工**：初次接触`KubeRay`的读者容易混淆`Ray`、`KubeRay Operator`、`RayJob / RayCluster`与`Volcano`谁管谁，用工地施工来类比，四者边界其实非常清晰：

| 组件 / 资源对象 | 通俗比喻 | 核心职责与协作边界 |
| :---: | :---: | :--- |
| **[`Ray`](https://github.com/ray-project/ray)**<br/>分布式执行引擎 | 工地内部的施工总管 | 运行在容器内部：由`Driver`主循环统一下发指令，调度分布在不同节点上的`Ray Actor`（`Rollout`、`Reference`、`Trainer`等）协同干活，并通过分布式共享内存（`Object Store`）高效流转轨迹批次 |
| **[`KubeRay Operator`](https://github.com/kuberay-project/kuberay)**<br/>云原生控制器 | `K8s`场地搭建管家 | 运行在`Kubernetes`控制面的`CNCF`开源控制器（`ray.io/v1`），听懂`RayJob / RayCluster`声明文件，自动拉起`Head Pod`和各组异构`WorkerGroup Pod`并维护其生命周期 |
| **`RayJob`与`RayCluster`**<br/>两种声明资源 | 一次性临时工棚与常驻办公楼 | `RayCluster`是长期常驻的共享`Ray`集群；`RayJob`则面向**单次批处理作业**——自动建临时`RayCluster` → 独立提交器运行入口脚本 → 写完最终检查点后自动拆楼退还算力 |
| **[`Volcano`](https://github.com/volcano-sh/volcano)（`PodGroup`）**<br/>批调度器与团票 | 算力入场门卫与团票 | 负责多租队列配额、整机拓扑与**成组调度（`Gang Scheduling`）**——把`Head`与全部`WorkerGroup`锁进同一张团票（`PodGroup`），全员资源凑齐才一次性放行点火 |

#### 三种方案横向对比与落地取舍

把上述三种方案放到同一张评估矩阵中横向比较，各自的技术权衡与适用场景一目了然：

| 评估维度 | **方案一：`VolcanoJob` + 内置`ray`插件** | **方案二：纯`VolcanoJob`多`Task` + `svc / env`** | **方案三：`KubeRay`（`RayJob`）+ `Volcano`集成** |
| :---: | :--- | :--- | :--- |
| **新增组件与`CRD`** | **零新增**（直接复用`Volcano`） | **零新增**（与同步训练统一为单一`VolcanoJob`） | 需额外运维`KubeRay Operator`与`ray.io/v1` `CRD` |
| **批作业提交与回收** | 仅建集群，需外部手工提交且完结不自动删集群 | 靠`head`脚本直跑 + `TaskCompleted -> CompleteJob`自动回收 | **原生`RayJob`状态机**（独立`K8sJobMode`提交 + `shutdownAfterJobFinishes`自动拆集群） |
| **多异构`WorkerGroup`** | 较弱（仅单一`--worker`参数） | 支持（按角色追加多个`Task`并手动注入自定义资源标签） | **一等公民建模**（`workerGroupSpecs`原生隔离不同卡型、副本与启动参数） |
| **编排胶水与排障成本** | 受限于插件`command`覆盖与默认`NetworkPolicy` | 需自研维护`Shell`等待、退出码归因及防`Driver / GCS`共崩逻辑 | **免手写状态机胶水**，内置健康探针、`Dashboard Service`及标准化`jobStatus` |
| **弹性扩缩与细粒度容错** | 静态副本，通常整组重启 | 静态副本，通常整组`RestartJob`止损 | 原生支持**`Ray Autoscaler`动态扩缩**、**单`Worker`就地重建**与`GCS`高可用 |
| **`Volcano`特性同步** | 原生零滞后 | **原生零滞后**（直享`HyperNode`、`policies`等新特性） | 依赖`KubeRay`版本集成适配（如`v1.5.1+`支持队列与拓扑调度标签） |
| **典型适用场景** | 仅适合临时拉起手工调试的轻量`RayCluster` | **仅有`Volcano`底座、追求零新增`Operator`、以固定节点批式`verl`同卡训练为主的精简平台** | **追求低胶水标准化落地、已有语料清洗/常驻`Ray`集群复用诉求，或需分离式异步`RL`弹性扩缩的平台** |

从工程落地取舍来看，**并没有必须二选一的绝对答案**：
- 如果集群尚未部署`KubeRay`、业务形态聚焦于固定节点数的离线批式`verl`训练且希望把全部训练执行面严格收敛到单一`VolcanoJob`，直接采用**方案二**（以上方`YAML`骨架为基础接入控制面公共基线）即可稳定投产；
- 而在本专栏整体平台架构中，前文[大规模语料清洗与合成蒸馏](https://johng.cn/ai/infra/distributed-corpus-curation-and-synthetic-distillation-kuberay-data-juicer)已经引入了`KubeRay`底座，后训练直接复用既能摊薄组件维护成本，又免去了在控制面反复打磨`Shell`探活与异常状态机胶水的负担，同时与`verl`、`OpenRLHF`上游社区清单无缝对齐，**整体落地阻力更低、演进路径更平滑**。
- 因此，后文的专属护栏示例、`Go`转译器参考实现及`Ubuntu 26.04`实战均以**方案三（`KubeRay RayJob + Volcano`成组集成）**为主线展开，采用方案二的团队同样可复用下文全部安全基线与成组护栏。

### 强化学习异构后训练的三项专属编排护栏

![KubeRay异构强化学习后训练编排实战：无卡Head控制节点、多WorkerGroup异构采样训练池、Volcano成组防死锁与任务完成后自动回收](https://johng.cn/assets/images/image-3-8ed94209d5787e887f6aa18c841866f8.webp)

在平台大仓`training`模块将业务提单转译为`RayJob`时，除了直接复用上一篇`BuildCommonVolumesAndEnvs`构建的**五道公共安全通信基线**（只读影子资产`PVC`、非`root`数字身份、大容量`/dev/shm`、多轨`RDMA`注解与镜像`@sha256`摘要冻结）外，还必须额外强制施加三项**强化学习专属编排护栏**（这三条工程红线同样适用于纯`VolcanoJob`多`Task`落地路线）：

1. **`Head Pod`强制声明`num-gpus: "0"`纯`CPU`运行**：
   - **为什么必须这样**：`Ray Head`只负责运行全局元数据名册`GCS (:6379)`、可视化看板`Dashboard (:8265)`与发号施令的`Driver`主控循环，不执行任何重度张量计算。
   - **不做会怎样**：若不主动剥离显卡申请，不仅会白白浪费一张昂贵的旗舰加速卡，还可能导致单张残卡切碎整机拓扑。因此控制面转译器硬性禁止`Head`申请`nvidia.com/gpu`与`RDMA`，并显式注入`rayStartParams.num-gpus="0"`（纯`VolcanoJob`路线则在`head`任务启动参数中显式传入`--num-gpus=0`）。
2. **跨全部`Head + WorkerGroups`绑定单一`Volcano PodGroup`原子成组放行**：
   - **为什么必须这样**：在`Helm`部署`KubeRay Operator`时开启`batchScheduler.name=volcano`集成，并在`RayJob`顶层打上`volcano.sh/queue-name`标签后，控制器会自动把`Head`节点与所有角色组（例如`rollout-group`与`trainer-group`）捆绑进同一个`PodGroup`（`minMember = 1 + 全部 Worker 副本数`）；纯`VolcanoJob`路线则通过`spec.minAvailable`自然满足同等语义。
   - **不做会怎样**：缺了这张“团票”，`Trainer`可能先拿到`32`张卡干等，而`Rollout`长期排队，酿成整片算力池死锁空转；开启原子成组后，唯有全角色资源同时齐备才一次性点火。
3. **统一采用一次性批作业语义并在完结后自动回收**：
   - **为什么必须这样**：`KubeRay`路线开启`shutdownAfterJobFinishes: true`与`ttlSecondsAfterFinished: 300`（`TTL`即完结后对象保留时限，此处保留`5`分钟供排障回看事件）；纯`VolcanoJob`路线则通过`head`任务级`TaskCompleted -> CompleteJob`与作业级`ttlSecondsAfterFinished`达成一致闭环。
   - **不做会怎样**：若让算法人员手动维护常驻共享`RayCluster`，极易出现实验跑完忘记释放占卡、多实验环境依赖互相污染以及账单归因混乱；改用一次性批作业语义后，检查点落盘即自动销毁计算容器、秒级释放全部队列配额。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 24, "rankSpacing": 62, "padding": 18, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart TB
    subgraph JobCtrl ["<span style='white-space:nowrap'><b>① 控制面规格转译与成组调度护栏</b></span>"]
        direction LR
        RJ["<b>RayJob（shutdownAfterJobFinishes=true）</b><br/>绑定 Volcano 整机队列与单一 PodGroup 原子成组门禁"]
    end

    subgraph Cluster ["<span style='white-space:nowrap'><b>② 临时异构 RayCluster</b>（全角色齐备后一次性放行）</span>"]
        direction TB
        Head["<b>Head Pod（强制 0-GPU · 纯 CPU 控制节点）</b><br/>GCS (:6379) · Dashboard (:8265) · verl / OpenRLHF Driver"]
        subgraph Workers ["<span style='white-space:nowrap'><b>异构算力工作池（支持同组 Hybrid 复用或双组分离编排）</b></span>"]
            direction LR
            WG1["<b>Rollout 采样角色组</b><br/>vLLM / SGLang 连续批处理自回归生成"] <==>|"<span style='white-space:nowrap'>NCCL 显存级权重热广播<br/>零磁盘中转开销</span>"| WG2["<b>Actor / Ref / Critic 训练角色组</b><br/>FSDP / Megatron 梯度更新与 KL 约束"]
        end
        Head ==>|"<span style='white-space:nowrap'>Ray Actor RPC 编排与轨迹分发</span>"| Workers
    end

    subgraph ExtVer ["<span style='white-space:nowrap'><b>③ 外部无卡判题与沙箱资源池（RLVR 异步限流调用）</b></span>"]
        direction LR
        Sandbox["<b>隔离代码单测沙箱 / 数学符号 Verifier 服务池</b><br/>独立部署于无网高密 CPU 沙箱池 · 严禁在 GPU 训练容器内直跑不可信生成代码"]
    end

    RJ ==>|"<span style='white-space:nowrap'>Server-Side Apply 下发托管</span>"| Head
    Workers -.->|"<span style='white-space:nowrap'>异步批量提交生成代码/答案获取确定性 Reward</span>"| Sandbox

    classDef ctrl fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef head fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef wg1 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef wg2 fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef sb fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class RJ ctrl;
    class Head head;
    class WG1 wg1;
    class WG2 wg2;
    class Sandbox sb;

    style JobCtrl fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Cluster fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#1E293B;
    style Workers fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style ExtVer fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

:::info 从“能启动不死锁”到“跑得稳炸不穿”的衔接说明
上述成组编排与三条红线解决的是强化学习作业**“怎么拉起来、不死锁、用完自动还卡”**的编排调度难题。作业真正进入多轮迭代后，还会迎面撞上**百`GB`权重在线热同步（`vLLM Sleep Mode`与跨池`NCCL`直推）**、**长思维链采样拖尾治理**以及**外置无网`Verifier`安全判题沙箱**三道运行期深水区高墙——后文`Go`转译器与`YAML`清单中预埋的`free_cache_engine=True`、大容量`/dev/shm`、分离池`RDMA`判定及`PLATFORM_VERIFIER_ENDPOINT`注入，正是为承接这三项能力留好的平台接口，其底层机理、平台治理职责与安全隔离实操将在下一篇[强化学习后训练运行期治理：权重热同步、长尾削峰与外置Verifier沙箱](https://johng.cn/ai/infra/rlhf-runtime-weight-sync-straggler-and-verifier-sandbox)中专门拆解。
:::

## 强化学习规格校验与RayJob转译代码

在阅读下方`Go`控制面参考代码前，初学者可以先抓住转译器完成的**四条核心主线**，再对照代码细节会非常轻松：

1. **入口安全与模式防呆校验**：禁止`root (UID=0)`提单，并校验编排模式与角色组数量是否自洽（`hybrid_colocated`同卡模式必须恰好`1`组对称整机，`disaggregated`分离模式至少需声明`rollout`与`trainer`两组）；
2. **构造强制`0-GPU`的纯`CPU Head`**：复用公共安全挂载基线`BuildCommonVolumesAndEnvs`，显式注入外部判题器地址`PLATFORM_VERIFIER_ENDPOINT`，并锁死`num-gpus: "0"`且不分配显卡与`RDMA`；
3. **装配异构`WorkerGroup`列表**：预先汇总全部节点数以准确判断是否需要跨机网络，自动配齐大容量`/dev/shm`以及跨机/分离模式下的多轨`RDMA`网卡注解与设备配额；
4. **打标联动`Volcano`成组与完结自动回收**：在`RayJob`顶层注入`volcano.sh/queue-name`触发`PodGroup`原子放行，同时开启`shutdownAfterJobFinishes: true`与`ttlSecondsAfterFinished: 300`。

下面给出大仓`apps/backend/internal/service/training/rlhf_adapter_ref.go`的完整参考实现：

```go
// apps/backend/internal/service/training/rlhf_adapter_ref.go —— 强化学习异构后训练规格校验与 RayJob 转译参考示例
package training

import (
	"fmt"
	"strconv"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type RLHFPlacementMode string

const (
	PlacementHybridColocated RLHFPlacementMode = "hybrid_colocated" // 同卡分时复用 (如 verl 3D-HybridEngine)
	PlacementDisaggregated   RLHFPlacementMode = "disaggregated"    // 独立 Rollout 采样池 + Actor 训练池
)

type RoleGroupSpec struct {
	GroupName   string // 如 "hybrid-actor-rollout" 或 "rollout-group" / "actor-trainer-group"
	NumNodes    int32
	GPUsPerNode int32
	CPUsPerNode string
	MemPerNode  string
	RDMAPorts   int32
}

type RLHFJobSpec struct {
	JobID            string
	WorkspaceNS      string
	QueueName        string
	Mode             RLHFPlacementMode
	ImmutableImage   string
	RayVersion       string
	EntrypointCmd    string
	VerifierEndpoint string // 外部隔离无网代码/数学判题沙箱服务地址
	CreatorUID       int64
	CreatorGID       int64
	NetworkAnnot     string
	WorkPVCName      string
	ReadOnlyPVCs     map[string]string
	WorkerGroups     []RoleGroupSpec
	ExtraEnvs        []map[string]any
}

// RenderKubeRayRLHFJob 校验异构角色拓扑、强制锁定无卡 Head 并生成联动 Volcano 成组调度的 RayJob
func RenderKubeRayRLHFJob(spec RLHFJobSpec) (*unstructured.Unstructured, error) {
	if spec.CreatorUID <= 0 {
		return nil, fmt.Errorf("严禁以 root (UID=0) 身份运行 RLHF 后训练容器")
	}
	if spec.Mode == PlacementHybridColocated && len(spec.WorkerGroups) != 1 {
		return nil, fmt.Errorf("同卡混合引擎模式 (hybrid_colocated) 仅需声明 1 组对称整机 WorkerGroup")
	}
	if spec.Mode == PlacementDisaggregated && len(spec.WorkerGroups) < 2 {
		return nil, fmt.Errorf("分离式强化学习模式 (disaggregated) 至少需独立声明 rollout 与 trainer 两组 WorkerGroup")
	}

	// 预先校验各组节点数并汇总总规模，避免后续跨机 RDMA 判断受角色组遍历顺序影响
	var totalNodes int32
	for _, wg := range spec.WorkerGroups {
		if wg.NumNodes < 1 || wg.GPUsPerNode < 1 {
			return nil, fmt.Errorf("角色组 %q 节点数与每节点 GPU 数均须 >= 1", wg.GroupName)
		}
		totalNodes += wg.NumNodes
	}

	secCtx := map[string]any{
		"runAsNonRoot": true, "runAsUser": spec.CreatorUID, "runAsGroup": spec.CreatorGID,
	}
	extra := append([]map[string]any{}, spec.ExtraEnvs...)
	if spec.VerifierEndpoint != "" {
		extra = append(extra, map[string]any{"name": "PLATFORM_VERIFIER_ENDPOINT", "value": spec.VerifierEndpoint})
	}

	// 1. 构造强制 0-GPU 的纯 CPU Head 协调节点（仅挂载工作区与只读资产，不申请 GPU 与 RDMA）
	headVols, headMnts, headEnvs, err := BuildCommonVolumesAndEnvs(
		spec.JobID, spec.WorkPVCName, spec.ReadOnlyPVCs, "32Gi", extra,
	)
	if err != nil {
		return nil, err
	}
	headSpec := map[string]any{
		"rayStartParams": map[string]any{
			"dashboard-host": "0.0.0.0",
			"num-gpus":       "0", // 铁律：禁止 Head 协调进程占用任何加速卡
		},
		"template": map[string]any{
			"spec": map[string]any{
				"schedulerName":   "volcano",
				"securityContext": secCtx,
				"volumes":         headVols,
				"containers": []any{map[string]any{
					"name":         "ray-head",
					"image":        spec.ImmutableImage,
					"env":          headEnvs,
					"volumeMounts": headMnts,
					"resources": map[string]any{
						"requests": map[string]any{"cpu": "8", "memory": "32Gi"},
						"limits":   map[string]any{"cpu": "8", "memory": "32Gi"},
					},
				}},
			},
		},
	}

	// 2. 按角色组构造异构 WorkerGroups，自动配齐大容量 /dev/shm 与跨机多轨 RDMA
	workerSpecs := make([]any, 0, len(spec.WorkerGroups))
	needCrossNodeRDMA := totalNodes > 1 || spec.Mode == PlacementDisaggregated
	for _, wg := range spec.WorkerGroups {
		vols, mnts, envs, err := BuildCommonVolumesAndEnvs(
			spec.JobID, spec.WorkPVCName, spec.ReadOnlyPVCs, wg.MemPerNode, extra,
		)
		if err != nil {
			return nil, fmt.Errorf("角色组 %q 构造公共基线失败: %w", wg.GroupName, err)
		}
		res := map[string]any{
			"cpu":            wg.CPUsPerNode,
			"memory":         wg.MemPerNode,
			"nvidia.com/gpu": strconv.Itoa(int(wg.GPUsPerNode)),
		}
		annots := map[string]any{}
		if needCrossNodeRDMA && wg.RDMAPorts > 0 {
			res["rdma/rdma_hca"] = strconv.Itoa(int(wg.RDMAPorts))
			annots["k8s.v1.cni.cncf.io/networks"] = spec.NetworkAnnot
		}

		workerSpecs = append(workerSpecs, map[string]any{
			"groupName":      wg.GroupName,
			"replicas":       wg.NumNodes,
			"minReplicas":    wg.NumNodes,
			"maxReplicas":    wg.NumNodes,
			"rayStartParams": map[string]any{},
			"template": map[string]any{
				"metadata": map[string]any{"annotations": annots},
				"spec": map[string]any{
					"schedulerName":   "volcano",
					"securityContext": secCtx,
					"volumes":         vols,
					"containers": []any{map[string]any{
						"name":         "ray-worker",
						"image":        spec.ImmutableImage,
						"env":          envs,
						"volumeMounts": mnts,
						"resources":    map[string]any{"requests": res, "limits": res},
					}},
				},
			},
		})
	}

	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "ray.io/v1",
		"kind":       "RayJob",
		"metadata": map[string]any{
			"name":      spec.JobID,
			"namespace": spec.WorkspaceNS,
			"labels": map[string]any{
				"platform.ai/managed-by": "true",
				"platform.ai/job-id":     spec.JobID,
				"volcano.sh/queue-name":  spec.QueueName, // 驱动 KubeRay Volcano 插件绑定目标队列与同一 PodGroup
			},
		},
		"spec": map[string]any{
			"submissionMode":           "K8sJobMode",
			"shutdownAfterJobFinishes": true,
			"ttlSecondsAfterFinished":  300,
			"entrypoint":               spec.EntrypointCmd,
			"rayClusterSpec": map[string]any{
				"rayVersion":       spec.RayVersion,
				"headGroupSpec":    headSpec,
				"workerGroupSpecs": workerSpecs,
			},
		},
	}}, nil
}
```

## Ubuntu 26.04异构GRPO训练实操

下面在已就绪`Volcano`队列、`XSKY MeshFS`共享网盘与多轨`RDMA`网络的`Ubuntu 26.04 LTS`集群上，按“安装控制器 → 下发`GRPO`作业 → 核验成组调度与自动回收”三步完成落地实操。

第一步，在运维节点通过`Helm`安装`KubeRay Operator`，关键是通过`--set batchScheduler.name=volcano`打开`Volcano`批调度集成开关：

```bash
# 1. 安装开启 Volcano Gang 成组调度插件的 KubeRay Operator
helm repo add kuberay https://ray-project.github.io/kuberay-helm/
helm repo update

helm upgrade --install kuberay-operator kuberay/kuberay-operator \
  --version 1.5.1 \
  --namespace kuberay-system \
  --create-namespace \
  --set batchScheduler.name=volcano \
  --wait

kubectl get pods -n kuberay-system
```

第二步，下发基于`verl`同卡混合引擎执行双机`16`卡`GRPO`代码与数学对齐后训练的`RayJob`清单（直接读取`XSKY MeshFS`共享网盘上的`SFT`产出权重，并对接外置安全判题服务）：

```yaml
# verl-grpo-rayjob.yaml —— 联动 Volcano 成组调度与外部沙箱判题器的 GRPO 后训练作业清单
apiVersion: ray.io/v1
kind: RayJob
metadata:
  name: qwen-grpo-rlvr
  namespace: ws-llm
  labels:
    platform.ai/job-id: "job-grpo-20261215"
    volcano.sh/queue-name: "llm-posttrain"
spec:
  submissionMode: K8sJobMode
  shutdownAfterJobFinishes: true
  ttlSecondsAfterFinished: 300
  entrypoint: >-
    python3 -m verl.trainer.main_ppo
    algorithm.adv_estimator=grpo
    data.train_files=/workspace/datasets/math-code-rl/train.parquet
    actor_rollout_ref.model.path=/workspace/checkpoints/qwen-sft
    actor_rollout_ref.rollout.name=vllm
    actor_rollout_ref.rollout.free_cache_engine=True
    trainer.default_local_dir=/workspace/checkpoints/qwen-grpo
    trainer.n_gpus_per_node=8 trainer.nnodes=2
  rayClusterSpec:
    rayVersion: "2.46.0"
    headGroupSpec:
      rayStartParams:
        dashboard-host: "0.0.0.0"
        num-gpus: "0"
      template:
        spec:
          schedulerName: volcano
          securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001 }
          volumes:
            - name: dshm
              emptyDir: { medium: Memory, sizeLimit: 16Gi } # 按 Head 内存限额 1/2 显式设定
            - name: shared-work
              persistentVolumeClaim: { claimName: pvc-ws-llm-work }
          containers:
            - name: ray-head
              image: harbor.ai.internal/rlhf/verl:0.4-ubuntu26.04
              env:
                - { name: PLATFORM_VERIFIER_ENDPOINT, value: "http://verifier-sandbox.ai-eval.svc:8080" }
              resources:
                requests: { cpu: "8", memory: "32Gi" }
                limits:   { cpu: "8", memory: "32Gi" }
              volumeMounts:
                - { name: dshm, mountPath: /dev/shm }
                - { name: shared-work, mountPath: /workspace }
    workerGroupSpecs:
      - groupName: hybrid-actor-rollout
        replicas: 2
        minReplicas: 2
        maxReplicas: 2
        rayStartParams: {}
        template:
          metadata:
            annotations:
              k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0,ai-net-system/rdma-rail-1"
          spec:
            schedulerName: volcano
            securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001 }
            volumes:
              - name: dshm
                emptyDir: { medium: Memory, sizeLimit: 256Gi } # 按 Worker 内存限额 1/2 显式设定
              - name: shared-work
                persistentVolumeClaim: { claimName: pvc-ws-llm-work }
            containers:
              - name: ray-worker
                image: harbor.ai.internal/rlhf/verl:0.4-ubuntu26.04
                env:
                  - { name: PLATFORM_VERIFIER_ENDPOINT, value: "http://verifier-sandbox.ai-eval.svc:8080" }
                  - { name: TORCH_NCCL_ASYNC_ERROR_HANDLING, value: "1" }
                resources:
                  requests: { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
                  limits:   { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
                volumeMounts:
                  - { name: dshm, mountPath: /dev/shm }
                  - { name: shared-work, mountPath: /workspace }
```

清单里每一个关键字段都精准对应前文拆解的架构护栏，可按以下速查表快速对照理解：

| 关键配置字段 | 作用与对应设计要点 |
| :---: | :--- |
| `volcano.sh/queue-name: "llm-posttrain"` | 绑定目标`Volcano`队列，驱动`KubeRay`自动生成同名队列下的单一`PodGroup`实现全员成组放行 |
| `submissionMode: K8sJobMode` | 由独立的轻量`K8s Job`向`Ray Head`提交入口任务并跟踪退出状态，避免脚本阻塞控制器 |
| `shutdownAfterJobFinishes` & `ttlSecondsAfterFinished` | 任务完结自动销毁临时`RayCluster`退还`16`张卡，同时保留`300`秒元数据供快速回查 |
| `verl.trainer.main_ppo` + `algorithm.adv_estimator=grpo` | `verl`中`GRPO`与`PPO`共用统一入口`main_ppo`，通过将优势估计器切换为`grpo`即可自动省去`Critic`网络 |
| `actor_rollout_ref.rollout.free_cache_engine=True` | 开启采样期结束后的`vLLM KV Cache`与显存释放机制，腾出显存给原地唤醒的训练引擎防`OOM`（底层机理详见下一篇） |
| `num-gpus: "0"`（位于`headGroupSpec`） | 锁死`Head`节点纯`CPU`运行`GCS`与`Driver`主循环，绝不白占旗舰`GPU` |
| `PLATFORM_VERIFIER_ENDPOINT` | 指向独立无网`CPU`安全判题沙箱服务，阻断容器内直接执行不可信生成代码（网关与隔离清单详见下一篇） |
| `dshm`（`256Gi`）与`TORCH_NCCL_ASYNC_ERROR_HANDLING=1` | 按`Pod`内存限额`1/2`显式扩容`/dev/shm`（按需分配，承接`Ray Object Store`默认`30%`配额与多进程`IPC`），同时防止单卡异常拖垮全群僵死 |

第三步，提交清单并观察`Head + 2 Worker`共`3`个`Pod`经同一`Volcano PodGroup`一次性原子放行：

```bash
kubectl apply -f verl-grpo-rayjob.yaml
kubectl get rayjob,raycluster,podgroup -n ws-llm

# 预期输出示意（重点核验 PodGroup 的 MINMEMBER=3 与 PHASE=Running）：
# NAME                               JOB STATUS   DEPLOYMENT STATUS   START TIME
# rayjob.ray.io/qwen-grpo-rlvr       RUNNING      Running             2026-12-15T10:12:08Z
#
# NAME                                               DESIRED WORKERS   AVAILABLE WORKERS   STATUS
# raycluster.ray.io/qwen-grpo-rlvr-raycluster-xxxx   2                 2                   ready
#
# NAME                                            STATUS    MINMEMBER   RUNNINGS   QUEUE
# podgroup.scheduling.volcano.sh/ray-xxxx         Running   3           3          llm-posttrain
```

如果`PodGroup`长时间停留在`Inqueue`或`Pending`状态，说明目标队列剩余整机资源尚不足以同时满足`1 Head + 2 Worker`的成组门槛，此时`Volcano`已成功拦下“半残启动”，不会出现先占部分卡白白空等的死锁现象；待作业`JOB STATUS`变为`SUCCEEDED`后，临时`RayCluster`与计算`Pod`会自动销毁，队列卡时即时归还。

## 核心术语速查表

读完前文仍对部分缩写拿不准时，可以直接用下面这张速查表在`1`分钟内完成全篇核心概念复盘：

| 术语 / 缩写 | 中文含义 | 一句话通俗理解 |
| :---: | :---: | :--- |
| **`SPMD` / `MPMD`** | 单程序多数据 / 多程序多数据 | 前者是所有卡齐步跑同一份代码（预训练 / `SFT`）；后者是不同节点组并发跑职责各异的程序（在线强化学习） |
| **`RLHF` / `RLVR`** | 人类反馈 / 可验证奖励强化学习 | 决定“谁来打分”：`RLHF`靠神经网络裁判主观打分，`RLVR`靠代码单测沙箱或数学规则客观判分 |
| **`PPO` / `GRPO`** | 近端策略优化 / 组相对策略优化 | 决定“怎么改参”：`PPO`需配独立`Critic`估分网络，`GRPO`同题生成一组回答靠组内平均分比拼、更省显存 |
| **`Rollout` / `Trajectory`** | 在线采样 / 生成轨迹 | 策略模型切至推理引擎针对每道题现场生成多条完整解题草稿与答案的过程及产物 |
| **`Advantage` / `KL`散度** | 优势值 / 分布偏离惩罚 | 优势值衡量某条回答比平均分好多少；`KL`散度像安全绳，防止模型为骗高分偏离原有正常语言能力 |
| **`Hybrid Engine` / `Resharding`** | 混合引擎 / 权重重排 | 同一批卡在推理与训练形态间分时翻台；切换瞬间按目标并行切分方式原地重新整理显存中的参数分片 |
| **`On-Policy` / `Async Rollout`** | 同策略 / 异步采样流水 | 同策略要求严格用最新版参数答题、无滞后偏差；异步采样允许采样池用略滞后一轮的参数错峰提前答题抗长尾 |
| **`KV Cache` / `Sleep Mode`** | 键值缓存 / 显存睡眠模式 | 推理逐词生成时缓存在显存里的历史注意力中间结果；`Sleep Mode`靠`CUDA VMM`解绑物理显存页实现秒级腾显存 |
| **`Long-CoT` / `Straggler`** | 长思维链 / 拖尾掉队 | 推理模型先写数千至数万`Token`草稿再给结论；个别超长慢样本拖住整批卡尾段空转的现象即`Straggler` |
| **`Ray Actor` / `GCS` / `PodGroup`** | 远程有状态对象 / 元数据中枢 / 成组团票 | `Ray Actor`是`Ray`中常驻持态的远程进程；`GCS`是`Head`上的节点名册；`PodGroup`是`Volcano`全员齐备才放行的团票 |

## 总结

强化学习异构后训练编排模块填补了单同构`SPMD`锁步训练难以承载多角色在线推理对齐的空白，其资源编排与作业转译紧扣三条核心准则：

1. **看清`MPMD`四角色分化并按序列特征适配双编排范式**：常规长度`On-Policy GRPO / PPO`可采用`verl`同卡混合引擎提升单卡复用率；超长思维链与多轮工具交互则切换跨池解耦分离式`Rollout + Trainer`池，由平台同一转译契约按需路由。
2. **按运维复杂度与生态复用权衡`Ray`编排路线**：仅靠纯`VolcanoJob`多`Task`加`svc / env`与`TaskCompleted`策略即可零新增`Operator`运行固定节点批式`verl`作业；在已有`KubeRay`底座或需要多异构`WorkerGroup`与弹性扩缩时，采用`KubeRay RayJob + Volcano`成组集成能大幅降低状态机胶水与运维成本。
3. **严守强化学习三大成组编排护栏**：无论采用哪条底层编排路线，均须在控制面硬性锁死`Head`纯`CPU`（`0-GPU`）、全角色绑定单一`Volcano PodGroup`原子成组放行，以及作业完结后自动销毁临时集群退还卡时三条红线。

通过成组调度与转译护栏把多机`GRPO / RLVR`作业稳妥拉起来，只是走完了“能启动、不死锁”的第一步。作业真正进入连续多步迭代后，立刻会撞上百`GB`权重每步热同步、`Long-CoT`长尾拖空算力以及不可信代码判题击穿集群防线三道运行期高墙——下一篇我们将深入[强化学习后训练运行期治理：权重热同步、长尾削峰与外置Verifier沙箱](https://johng.cn/ai/infra/rlhf-runtime-weight-sync-straggler-and-verifier-sandbox)，拆解底层机理并落地平台侧限流熔断代码与无网隔离清单。

## 参考资料

- [KubeRay: A Kubernetes Operator for Ray Clusters & RayJob Workloads](https://github.com/kuberay-project/kuberay)
- [Ray: An Open Source Framework for Scaling AI and Python Applications](https://github.com/ray-project/ray)
- [verl (Volcano Engine Reinforcement Learning for LLMs): HybridEngine Architecture](https://github.com/verl-project/verl)
- [HybridFlow: A Flexible and Efficient RLHF Framework (EuroSys Paper)](https://arxiv.org/abs/2409.19256)
- [OpenRLHF: Scalable and High-Performance RLHF Framework Based on Ray & vLLM](https://github.com/OpenRLHF/OpenRLHF)
- [DeepSeekMath: Pushing the Limits of Mathematical Reasoning with GRPO](https://arxiv.org/abs/2402.03300)
- [vLLM: High-Throughput LLM Inference Engine](https://github.com/vllm-project/vllm)
- [SGLang: Fast Serving Framework for Large Language Models](https://github.com/sgl-project/sglang)
- [PyTorch FSDP (Fully Sharded Data Parallel) Documentation](https://docs.pytorch.org/docs/stable/fsdp.html)
- [NVIDIA Megatron-LM: Ongoing Research Training Transformer Models at Scale](https://github.com/NVIDIA/Megatron-LM)
- [NVIDIA NCCL: Optimized Primitives for Collective Multi-GPU Communication](https://github.com/NVIDIA/nccl)
- [CNCF Volcano: A Cloud Native Batch System](https://github.com/volcano-sh/volcano)
- [Volcano Job Concepts & Task Lifecycle Policies](https://volcano.sh/docs/concepts/volcanojob/)
- [Volcano Ecosystem: Running Ray on Volcano](https://volcano.sh/docs/ecosystem/rayonvolcano/)
- [Volcano User Guide: How to Use Ray Plugin](https://github.com/volcano-sh/volcano/blob/master/docs/user-guide/how_to_use_ray_plugin.md)
- [KubeRay + Volcano: Batch & Gang Scheduling Integration Guide](https://docs.ray.io/en/latest/kuberay/ecosystem/volcano.html)
