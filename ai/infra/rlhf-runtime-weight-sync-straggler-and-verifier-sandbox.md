---
title: "52 | 强化学习后训练运行期治理：权重热同步、长尾削峰与外置Verifier沙箱"
url: "https://johng.cn/ai/infra/rlhf-runtime-weight-sync-straggler-and-verifier-sandbox"
markdown_url: "https://johng.cn/ai/infra/rlhf-runtime-weight-sync-straggler-and-verifier-sandbox.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.5 开发训练平台与模型流水线建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-10-05"
updated: "2026-10-11"
description: "多机强化学习作业启动后，权重热同步耗时、长思维链采样拖尾、不可信代码判题风险与奖励投机训崩成为核心高墙。拆解显存睡眠唤醒与跨池热广播、三层长尾治理、无网Verifier沙箱及KL与策略熵防线，落地预检与限流清单。"
keywords: ["千卡集群实战", "强化学习后训练", "权重在线热同步", "vLLM Sleep Mode", "CUDA VMM", "StatelessProcessGroup", "NCCL权重广播", "Long-CoT长思维链", "Rollout Straggler", "采样拖尾治理", "DAPO超长奖励塑形", "Partial Rollout", "RLVR代码判题", "Verifier安全沙箱", "SandboxFusion", "NetworkPolicy断网隔离", "判题网关限流熔断", "奖励投机Reward Hacking", "KL散度漂移", "策略熵坍缩", "Ubuntu 26.04实战"]
---

# 52 | 强化学习后训练运行期治理：权重热同步、长尾削峰与外置Verifier沙箱

## 运行期三大深水区高墙与平台边界

![强化学习后训练三项深水区工程治理：vLLM显存睡眠唤醒与跨池RDMA权重热广播、Long-CoT长思维链拖尾缓解及无网CPU外置安全沙箱判题隔离](https://johng.cn/assets/images/image-8ee99c4ecb971beaa1fca77a68b358bb.webp)

在上一篇[强化学习异构后训练：混合引擎、KubeRay成组编排与转译实战](https://johng.cn/ai/infra/rlhf-post-training-kuberay-hybrid-engine-and-verifier)中，我们已经通过`KubeRay + Volcano`原子成组调度、无卡`Head`护栏与完结自动回收，解决了强化学习作业**“能启动、不死锁、用完自动还卡”**的编排调度问题。

可一旦多机规模的`GRPO / RLVR`作业真正进入连续数百步迭代，工程团队很快就会在运行期撞上三道绕不开的深水区高墙：**每步更新权重慢如蜗牛（权重热同步瓶颈）**、**一两道偏难题拖空整群加速卡（长尾拖尾瓶颈）**，以及**模型乱写代码击穿集群防线（判题沙箱安全红线）**。

看到这三类运行期问题，初学者往往会先产生一个疑问：“每步怎么把新权重刷新给推理引擎、怎么避免少数难题拖慢整批采样、怎么给模型写出的代码跑单测打分，这些听起来都属于推理引擎或算法框架的范畴，**跟我们建设的训练平台有什么关系**？”

用**“造车与修路”**来打比方，两者的职责边界就能先立住：**推理引擎与强化学习框架负责造出高性能“发动机”，解决推理与训练切换、参数同步和采样调度等底层执行机制；而训练平台负责修好配套的“高速公路、信号灯、限速牌与防撞护栏”**。如果平台不把框架能力封装为经过验证的认证镜像与默认参数模板、不在提单前做好显存与主机内存预检、不打通跨机高速`RDMA`与内部通信策略、不统一托管隔离无网的公共判题服务，也不在控制台暴露每步耗时与异常诊断指标，再先进的底层引擎落到多租户生产集群上，也极易演变为频繁`OOM`、通信挂死甚至误删团队共享网盘的安全事故。

下面针对这三大运行期难题逐一拆解，并给出平台侧`Go`参考代码与`Ubuntu 26.04`集群落地清单。

## 显存睡眠唤醒与跨池权重热同步

![显存睡眠唤醒与跨池权重热同步全景：百GB权重写盘与同卡显存两难困局、CUDA VMM深睡与跨池StatelessProcessGroup显存直推双路径及训练平台四项托底基线](https://johng.cn/assets/images/image-1-27b2158008244f7c26f910b6be0fddeb.webp)

### 存在什么问题：百GB权重的两难困局

回想上一篇的四角色闭环：强化学习每推进`1`步迭代（`1 Step`），`Actor Trainer`刚用反向传播改完一遍模型参数，下一秒就必须把这版**最新参数**交给`Rollout`考场，用来回答下一批新题。

在单卡调试`7B`小模型时，这一步看起来平平无奇；可一旦放大到企业级`72B`大模型（采用`BF16`半精度存储，每个参数占`2`字节），**单是模型权重本身就重达约`144 GiB`**。此时如果不做专门优化，立刻会遭遇两重困局：

1. **最直觉的“写盘中转”为什么行不通**：很多人第一反应是让训练器算完一步就把`144 GiB`权重存成`Checkpoint`写到`XSKY MeshFS`共享网盘，再让`vLLM`从网盘重新读回显存。但算一笔时间账就能看出问题：百`GB`级文件的一写一读加上参数反序列化，每走`1`步就要白白卡住**好几分钟**，而真正算一次梯度更新可能只需要几十秒。一整场强化学习通常要连续跑成百上千步，写盘中转不仅会把整套训练吞吐拖垮，还会持续制造海量存储`I/O`风暴，连累同集群其他作业。
2. **就算不写盘，同卡模式还会撞上“显存打架”**：在同卡分时混合引擎模式中，推理引擎和训练引擎共用同一批`GPU`。采样期间，[`vLLM`](https://github.com/vllm-project/vllm)的`PagedAttention`（借鉴操作系统分页机制管理推理上下文缓存**`KV Cache`**的技术）为了尽量多并发答题，通常会把每张卡绝大部分剩余显存都提前预占下来。采样刚结束，如果直接原位启动`FSDP / Megatron`反向传播，显存瞬间就会溢出报错（`CUDA OOM`）；反过来，如果为了腾显存每步都把`vLLM`进程彻底杀掉重启，重新初始化`GPU`驱动上下文（`CUDA Context`）、加载算子并重新捕获`CUDA Graph`又要耗掉几十秒甚至数分钟。

### 两条零落盘显存级热同步路径

为了彻底绕开共享网盘、把每步权重同步从“分钟级”压缩到“秒级”，同卡混合引擎与跨池解耦分离两种编排范式分别演化出了对应的**显存级热同步方案**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 42, "padding": 16, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart TB
    subgraph PathA ["<span style='white-space:nowrap'><b>路径一 · 同卡分时混合引擎（CUDA VMM 留壳腾显存 + 机内原地重排）</b></span>"]
        direction LR
        A1["<b>采样结束</b><br/>vLLM 进入 Sleep Level 2<br/>解绑物理显存页 · 保留进程壳"] --> A2["<b>原地训练</b><br/>FSDP / Megatron 占满显存<br/>完成反向传播与优化器步进"] --> A3["<b>唤醒接管</b><br/>按标签先恢复 weights 显存<br/>原地 Resharding 后分配 KV"]
    end

    subgraph PathB ["<span style='white-space:nowrap'><b>路径二 · 跨池解耦分离编排（StatelessProcessGroup 跨机 RDMA 显存直推）</b></span>"]
        direction LR
        B1["<b>Trainer 训练池</b><br/>更新完最新策略权重<br/>通过 PyNcclCommunicator 发起广播"] ==>|"<span style='white-space:nowrap'>GPUDirect RDMA 高速参数网<br/>NCCL Broadcast 显存直传</span>"| B2["<b>Rollout 采样池</b><br/>独立无状态临时通信组接收<br/>显存原地按层覆写 · 秒级生效"]
    end

    PathA ~~~ PathB

    classDef p1 fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef p2 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef p3 fill:#F0FDFA,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    class A1,B2 p1;
    class A2,B1 p2;
    class A3 p3;
    style PathA fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#1E293B;
    style PathB fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
```

1. **路径一（同卡分时混合引擎）：`vLLM Sleep Mode`显存“假睡”与按需唤醒**
   - **通俗理解“留壳腾显存”**：可以把一张`GPU`显存想象成一张共享办公桌。传统杀进程重启相当于“每换一次工种就把整间办公室拆了重装”；而[`vLLM Sleep Mode`](https://docs.vllm.ai/en/latest/features/sleep_mode.html)（以及[`SGLang`](https://github.com/sgl-project/sglang)对应的显存释放与恢复能力）则是**“人不下班、先把桌面清空”**——底层依托`CUDA Virtual Memory Management`（`CUDA VMM`，虚拟显存管理接口，由`vLLM`的`CuMemAllocator`封装），将张量的“虚拟地址门牌号”与“真实物理显存块”拆开。进入睡眠时，只把物理显存块解绑归还给`GPU`驱动，腾给训练引擎使用；但`vLLM`进程本身、驱动上下文和耗时编译好的算子图全都留在原地不动。等训练算完，只需重新把物理显存映射回原门牌号即可开工，整个切换压至**亚秒至数秒级**。
   - **两档睡眠怎么选（避开主机内存坑）**：`vLLM`提供了两档睡眠深度——**`Level 1`（轻睡）**会丢弃`KV Cache`并把旧权重临时备份到宿主机`CPU`内存，适合稍后原样唤醒复用同一版权重，但非常消耗主机内存；**`Level 2`（深睡）**则直接丢弃旧权重与`KV Cache`，仅在主机内存保留极少量结构初始化缓冲，几乎不占宝贵的主机内存，特别契合强化学习后训练（因为训练步结束后本就要换入全新权重，旧权重已无备份价值）。唤醒时还支持按标签分步恢复（例如先通过`weights`标签只恢复权重显存接收新参数，再通过`kv_cache`标签分配推理缓存），避免新旧显存峰值叠加触发`OOM`。
   - **原地重排零跨网搬运**：训练步完成后，框架（如[`verl`](https://github.com/verl-project/verl)的混合引擎）在同一批卡的显存内部把刚更新的权重按推理引擎的并行切分方式原地整理好（即`Resharding`权重重排），直接交接给刚唤醒的`vLLM`，全程零磁盘中转。

2. **路径二（跨池解耦分离编排）：基于`StatelessProcessGroup`的跨机`NCCL`显存直推**
   - **为什么需要“无状态”临时通信组**：在分离式架构（如[`OpenRLHF`](https://github.com/OpenRLHF/OpenRLHF)及异步`RL`模式）里，训练池（`trainer-group`）内部已经有`FSDP / Megatron`建好的默认分布式通信组，采样池（`rollout-group`）内部也有`vLLM`自己的张量并行通信组——两拨进程互不隶属，且`PyTorch`默认全局通信组（`torch.distributed`）无法在不干扰原有拓扑的前提下直接跨池拼装。
   - **怎么实现秒级跨机直传**：`vLLM`提供了**无状态进程组（`StatelessProcessGroup`）**机制，相当于在训练池与采样池之间单独拉起一条轻量、独立的“点对多点高速专线”。每轮梯度更新完毕，由训练池发送端（如`Actor Rank-0`或对应分片汇聚节点）通过`PyNcclCommunicator`，经跨机`GPUDirect RDMA`高速参数网向采样池全部`Rollout Worker`发起**[`NCCL`](https://github.com/NVIDIA/nccl) `Broadcast`**（显存到显存直接广播）；采样侧各卡在显存中原地覆写新权重（大参数量模型还可按层流式加载以压低峰值显存），将百`GB`级权重同步压缩至数秒内完成。

### 训练平台在权重热同步中的职责

上述睡眠唤醒与显存广播虽然由`vLLM / verl / OpenRLHF`在容器内执行，但如果没有训练平台在镜像、预检、网络和可观测上的配套托底，生产任务几乎寸步难行。平台需要承担四项核心工程职责：

1. **固化版本兼容的认证镜像与默认参数模板**：`vLLM Sleep Mode`底层依赖特定版本的`CUDA`驱动、`PyTorch`、`vLLM`与强化学习框架协同。平台在镜像仓库统一验证并固化官方认证镜像（如上一篇清单中的`verl:0.4-ubuntu26.04`），并在`template`模块的版本化模板中**默认配齐安全参数**（如同卡模式默认开启`free_cache_engine=True`触发显存释放与深睡回收、合理预留`gpu_memory_utilization`切换余量），避免算法人员漏配开关直接炸显存。
2. **提交前校验主机内存配额并按`1/2`显式扩容`/dev/shm`**：强化学习在睡眠卸载、参数整理与`Ray Object Store`（默认申请容器内存的`30%`）轨迹流转期间对宿主机内存和共享内存消耗极大。平台预检器在作业入队前核验节点`CPU`内存是否留足安全冗余（严防`cgroup`内存打满引发`ExitCode 137`容器被杀），并由转译器按`Pod`内存限额的`1/2`显式设置内存盘`/dev/shm`的`sizeLimit`（如`512 GiB`八卡`Pod`配置`256 GiB`，兼顾按需分配、防磁盘溢写与共享内存防泄漏护栏）。
3. **分离池自动注入同平面`RDMA`网卡与跨组通信策略**：哪怕采样池与训练池各自只有`1`台机器，跨池权重广播依然属于跨机通信！因此平台控制面转译器必须自动识别分离模式（对应上一篇转译代码中的`needCrossNodeRDMA`判定），为所有异构`WorkerGroup`同时挂载同一网络平面可达的多轨`RDMA`网卡（`Multus`注解）、注入`TORCH_NCCL_ASYNC_ERROR_HANDLING=1`等防挂死基线，并在`NetworkPolicy`中自动放通同作业内部跨角色组之间的动态握手端口，防止跨池广播静默退化走慢速管理网或被防火墙拦断。
4. **把“单步权重同步耗时”纳入作业观测与异常诊断**：平台在标准启动模板中约定记录每步分阶段耗时（`rollout_time`、`weight_sync_time`、`train_time`）。一旦后台发现`weight_sync_time`异常飙升（例如单步超过`30`秒），诊断模块自动触发预警，提示排查是否误开启了落盘中转或`RDMA`未生效回落`TCP`。

## 长思维链采样拖尾成因与三层治理

![长思维链采样拖尾成因与三层治理：同步批长度失衡导致的集群空转代价、推理引擎填槽与算法控长及跨池异步分段续写三层削峰方案与平台四项护栏职责](https://johng.cn/assets/images/image-2-af208f457f6edc68ad896259d9bf6689.webp)

### 存在什么问题：少数难题拖空整群算力

为了直观理解长尾问题，可以想象一场`64`名考生同时参加的闭卷考试，监考规则规定：**“必须等考场里`64`个人全部交卷，才能统一收卷批改、再发下一场试卷”**。

在传统短对话任务里，每道题回答字数差不多，大家几乎同时交卷；但在深度思考推理模型训练中，模型解题前会展开数千至数万`Token`的多步推导、自我检查甚至推翻重来，这种超长草稿过程称为**长思维链（`Long-CoT`，Long Chain-of-Thought）**。不同题目的思考长度极不均匀：
- 同一批次`64`道题中，可能有`60`道常规题写`1,500 Token`（约`15`秒）就得出结论交卷了；
- 有`3`道较难题写了`8,000 Token`（约`1`分钟）；
- 而最后`1`道偏难题，模型陷入反复自我怀疑甚至“车轱辘复读死循环”，一路写到`32,768 Token`（耗时超过`5`分钟）。

在最朴素的同步批采样下，前面`63`道题早早写完后，腾出来的绝大部分`GPU`算力只能白白亮着灯干等最后那`1`条慢样本收尾，导致采样尾段集群利用率骤降——这种**极少数超长慢样本拖住整批加速卡空转等待的现象**，在分布式系统里称为**采样拖尾掉队（`Rollout Straggler`）**。而在`GRPO`里，同一道题还要并发采样`G`条（如`8 ~ 64`条）回答，只要组内有一两条卡进死循环，整批加速卡都要跟着陪等。

### 由浅入深的三层削峰填谷方案

治理采样拖尾无法靠单一开关包打天下，工程界通常从**单引擎槽位调度 → 算法长度约束 → 架构级异步解耦**逐层发力：

1. **第一层（推理引擎层）：消除“空座位”与重复算力浪费**
   - **连续批处理（`Continuous Batching`）**：把“全班交卷才换下一批”改成**滚动候场制**——只要有一道短题答完离场，[`vLLM`](https://github.com/vllm-project/vllm)或[`SGLang`](https://github.com/sgl-project/sglang)毫秒级从队列里补入同批下一道待测题填满解码槽位，让采样中段持续满载。
   - **分块预填充（`Chunked Prefill`）**：把超长题干（`Prompt`）拆成固定小块，与正在逐词生成答案的其他请求交错合批计算，防止某道超长输入题一口气霸占计算核心卡死别人。
   - **自动前缀缓存（`Automatic Prefix Caching`）**：非常契合`GRPO`同题多答的特征！同一道题并发生成的`G`条候选草稿共享完全相同的前置题干，开启前缀缓存后题干只需计算一次`KV Cache`即可被同组请求复用，直接省去大量重复预填充耗时。

2. **第二层（采样策略与算法层）：掐断“复读机”与无意义长尾**
   - **硬上限截断与复读早停**：为每次生成设定明确的最大回复长度上限（`max_response_length`）及异常高频重复早停检测，避免极个别“复读机”坏样本无限拖死整批加速卡。
   - **平滑超长奖励塑形**：如果一碰长度上限就粗暴直接判`0`分，可能会把思路正确只是还没写完的优质样本误判成负样本，引入训练噪声。以[`DAPO`](https://arxiv.org/abs/2503.14476)的`Overlong Reward Shaping`（超长奖励塑形）为代表的改进方案，会在接近长度上限的缓冲区间施加平滑递增的软性长度惩罚或过滤被截断样本，既温和收敛冗余废话、缩短平均生成长度，又维持训练稳定。

3. **第三层（系统架构层）：异步流水与分段续写（治本之策）**
   - 前两层能榨干单批内部效率，但只要仍受限于“同卡翻台必须全批清零”，面对常态`32K ~ 64K`超长思维链或反复调用工具的多轮智能体后训练（`Agent RL`），尾段仍难免留下少量超长尾巴。
   - **一步异步采样流水（`One-Step Off-Policy / Async Rollout`）**：切换到**跨池解耦分离架构**，在采样池与训练池之间架设持续流动的样本缓冲队列。当训练池专心用第`N`批数据更新参数时，采样池无需停等，直接用略滞后一轮的参数持续生产第`N+1`批轨迹——短题先凑够一批即送入训练，长题在后台继续从容算完，把耗时波动平滑消化在流水线里。
   - **分段续写（`Partial Rollout`）**：针对极个别耗时极长的超长推理样本，前沿异步框架还支持在权重同步边界先**暂停**未写完的长轨迹、待更新完新权重后再衔接已生成的前半段草稿继续往下写，既不丢弃已消耗的数万`Token`算力，也彻底打破“全群死等一条龙”的魔咒。

### 训练平台在长尾治理中的职责

采样算法和推理引擎优化听起来偏算法侧，但如果不借助训练平台把它制度化、工具化、可视化，一线算法团队在日常迭代中很容易掉进“半夜`OOM`或严重换出抖动”和“算力悄悄空转却浑然不知”的盲区。训练平台需要落地四项关键工作：

1. **分场景预置模板并强制设定安全护栏参数**：平台`template`模块针对常规对话对齐（`4K ~ 16K`）与长思维链推理（`32K ~ 64K`）分别提供开箱即用的版本化模板，默认打开连续批处理、分块预填充与前缀缓存复用开关，同时在提单表单中把`max_response_length`设为**带合法上限校验的必填项**，杜绝因忘记设上限导致整批任务被失控样本无限卡死。
2. **提交前按最坏长尾长度预检`KV Cache`显存峰值**：强化学习长思维链有一个非常隐蔽的“温水煮青蛙”现象——训练前几十步模型回答很短、运行丝滑；跑了几小时后模型学会了深度思考，平均输出长度暴涨数倍，`vLLM`预分配的`KV Cache`块池被迅速打满，轻则触发大量请求抢占重算（`Preemption`）导致采样耗时暴涨数倍，重则在切换峰值直接`OOM`中断。平台预检器在作业提交前，必须结合最坏上下文长度（`Prompt`长度加`max_response_length`）、单引擎并发序列数与推理张量并行度测算极端情况下的`KV Cache`峰值显存，提前拦截高危配置或建议调大`Rollout TP`与开启`FP8 KV Cache`。
3. **建设采样拖尾专项可观测面板与空转告警**：平台作业诊断视图不仅展示`Loss`与`Reward`曲线，还专门针对强化学习作业采集展示**每步回复长度分布（`P50 / P95 / P99`）**、**单步阶段耗时拆解（`Rollout`与`Trainer`占比）**以及**采样尾段`GPU`利用率曲线**。当平台监测到某作业连续多步出现`P99`生成耗时远高于`P50`且尾段算力严重空转时，在详情页直接给出排障提示（如排查复读坏样本、调优长度惩罚，或提示切换分离异步模式）。
4. **提供混合与分离模式一键切换及角色组配比托管**：随着业务演进，同一团队的实验可能从`8K`短思维链升级到`32K+`超长推理。训练平台通过统一的编排模式字段（`hybrid_colocated / disaggregated`）与可视化角色组配比表单（如一键调整`Rollout : Trainer = 2:1`或`3:1`），让算法人员无需重写底层`Kubernetes`清单就能平滑切入分离异步架构，并支持结合采样缓冲水位动态伸缩`Rollout`工作组规模。

## 外置代码与数学Verifier安全沙箱

![外置代码与数学Verifier安全沙箱架构：容器内直跑代码三大生产灾难、GPU训练区经限流判题网关对接独立无网纯CPU沙箱池三段式隔离及单次执行四重硬锁](https://johng.cn/assets/images/image-3-65d2adceda2d97b42885c422312176f1.webp)

### 存在什么问题：容器内直跑代码的三大灾难

在代码与数学推理模型的`RLVR`后训练中，为了给`G`条候选答卷给出客观精确的`0`或`1`分，系统必须把模型刚写出来的`Python / C++ / Bash`代码真刀真枪地**编译并运行单元测试**。

必须清醒地认识到：**强化学习探索期的模型写出来的代码完全不可信**！即便题库本身完全合法，模型在随机试错过程中也会频繁吐出包含死循环、无限递归吃光内存、疯狂派生子进程的`fork`炸弹、误执行目录清理的`rm -rf /workspace`，甚至尝试联网拉包或探测内网端口的高危片段。

许多团队在单机做小实验时，图方便直接在`verl`的奖励回调里用`Python`的`exec()`或`subprocess.run()`本地跑代码。一旦把这种写法直接搬上企业级多租户算力集群，就会立刻引爆三层生产灾难：

1. **团队共享资产损毁风险**：训练容器为了读取语料和写入检查点，挂载了团队共用的`XSKY MeshFS`高速共享网盘。模型随机生成的一条递归删除或覆盖指令，就可能波及同工作空间内的语料资产与跑了一周的珍贵`Checkpoint`。
2. **多机训练无辜连坐崩盘**：大量候选代码在八卡训练主机上并发编译、跑死循环，瞬间把宿主机`CPU`与进程表（`PID`）打满。分布式训练依赖后台`NCCL`心跳线程按时交换状态，一旦心跳线程抢不到`CPU`时间片就会触发**`NCCL Watchdog Timeout`**，直接连累整场分布式作业异常退出。
3. **集群内网横向渗透风险**：高密`GPU`训练容器具备集群内网连通能力与多轨`RDMA`设备权限，不可信脚本一旦发起内网端口扫描或探测元数据服务，会直接击穿企业集群安全红线。

### 物理隔离与四重硬锁的外置沙箱池

解决这一问题的核心原则非常干脆——**算力归算力、判题归沙箱、物理边界一刀切**。可以把这套隔离体系想象成化工厂里的**“防爆实验间”**：绝不在昂贵的`GPU`训练主机上点明火，而是把待测代码全部远程送进专门的独立隔离舱里验算，只把纯数字得分带回来：

1. **物理资源彻底解耦**：判题服务部署在独立的**高密纯`CPU`资源池**，完全不申请`GPU`与`RDMA`设备，也绝不挂载`XSKY MeshFS`业务共享网盘，且可按并发判题洪峰独立弹性扩缩，成本远低于挤占旗舰训练机。
2. **分层隔离的执行底座**：按业务隔离等级与并发需求，开源生态主要有两条成熟落地路线——
   - **面向大模型代码评测的轻量硬隔离沙箱**：例如字节开源的[`SandboxFusion`](https://github.com/bytedance/SandboxFusion)，原生面向`RLVR`代码判题与多语言评测场景，通过统一`HTTP`接口（`POST /run_code`）借助`Linux Namespace`、`Cgroups`资源硬限额、临时叠加文件系统（`OverlayFS`）与独立断网命名空间，高并发承接`20+`种编程语言的隔离编译单测；
   - **内核级微虚机强隔离（`MicroVM`）**：面向多租户高合规要求或复杂多步工具执行场景，依托[`Firecracker`](https://github.com/firecracker-microvm/firecracker)或[`Kata Containers`](https://github.com/kata-containers/kata-containers)为执行实例提供独立轻量内核，从宿主机内核层面彻底阻断容器逃逸风险（通用`Agent`安全沙箱平台可参考站内[OpenSandbox](https://johng.cn/ai/opensandbox-alibaba-ai-sandbox-platform)、[Daytona](https://johng.cn/ai/daytona-ai-sandbox-runtime-platform)与[OpenShell](https://johng.cn/ai/openshell-nvidia-ai-agent-sandbox-runtime)专题详解，本专栏仅聚焦训练侧外置判题隔离契约）。
3. **单次执行四重硬锁（防坏代码拖死沙箱）**：每一次代码执行均强制施加四重约束——**物理或策略彻底断网（`Air-Gapped`，零出站访问）**、**严格限核限内存限进程数（阻断`fork`炸弹与内存泄漏）**、**毫秒级超时强杀（如`3 ~ 5`秒未结束直接`SIGKILL`并判`0`分）**，以及**用完即焚（临时文件层即时销毁、零状态残留）**。

下面这张协作边界图清晰展示了训练集群与外置安全沙箱之间“只传受控请求、只回纯数值分”的生产级隔离链路：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 28, "rankSpacing": 68, "padding": 16, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart TB
    subgraph TrainZone ["<span style='white-space:nowrap'><b>① GPU 训练区（严禁容器内本地 exec）</b></span>"]
        direction LR
        Pod["<b>RLVR 训练容器（非 root · 只读资产卷）</b><br/>自动注入 PLATFORM_VERIFIER_ENDPOINT 与短周期作业鉴权 Token"]
    end

    subgraph PlatformGW ["<span style='white-space:nowrap'><b>② 训练平台 Verifier 判题网关</b></span>"]
        direction LR
        GW["<b>统一 HTTP / gRPC 判题网关</b><br/>租户鉴权 · 按作业令牌桶限流 · 硬超时兜底 · 判题耗时与超时率监控"]
    end

    subgraph SandboxZone ["<span style='white-space:nowrap'><b>③ 独立无网高密 CPU 沙箱池（按队列深度 HPA 弹性伸缩）</b></span>"]
        direction LR
        Pool["<b>SandboxFusion / MicroVM 隔离池</b><br/>不挂 MeshFS · 零 GPU · Egress Deny All 彻底断网<br/>单次执行限核限内存限 PID · 超时 SIGKILL 强杀且用完即焚"]
    end

    TrainZone <==>|"<span style='white-space:nowrap'><b>提交</b>：异步批量发送待测代码与单测（NetworkPolicy 仅放通网关）<br/><b>回传</b>：汇总返回 Reward 信号</span>"| PlatformGW
    PlatformGW <==>|"<span style='white-space:nowrap'><b>分发</b>：按并发配额派发至无网隔离舱执行<br/><b>回传</b>：仅返回 0.0~1.0 纯数值得分</span>"| SandboxZone

    classDef tr fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef gw fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef sb fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class Pod tr;
    class GW gw;
    class Pool sb;

    style TrainZone fill:#F8FAFC,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style PlatformGW fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style SandboxZone fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

### 训练平台在判题沙箱中的职责

在安全判题这件事上，**训练平台是最核心的第一责任方**——不能寄希望于每位算法工程师自觉写安全的隔离代码，而要靠平台底座把“安全且好用”的公共服务建好、把红线焊死：

1. **统一建设并托管公共`Verifier`判题网关与弹性沙箱池**：算法团队只管设计题目、单测用例与评分逻辑，不必各起炉灶运维高并发代码沙箱。平台统一维护独立无网`CPU`沙箱池与标准化`HTTP / gRPC`判题网关，并提供开箱即用的轻量`Python`客户端插件（直接对接`verl / OpenRLHF`自定义`Reward Function`），让“走外置安全沙箱”比“本地写`subprocess`”更省事。
2. **控制面自动注入访问凭证并用`NetworkPolicy`焊死隔离边界**：平台转译器在渲染`RayJob`时，自动向`Head`和`Worker`容器注入受控的`PLATFORM_VERIFIER_ENDPOINT`地址与作业级短期鉴权`Token`；同时在`Kubernetes`侧强制下发双层网络策略——训练容器仅允许通过受控端口访问`Verifier`网关，而`Verifier`执行沙箱池配置**严格零出站策略（`Egress: Deny All`）**，彻底切断外联公网与反向渗透集群内网的路径。
3. **实施多租并发限流、超时熔断与弹性扩缩治理**：大规模`GRPO`作业一轮采样完成时，往往在`1`秒内瞬间涌来大量并发代码判题请求。平台`Verifier`网关按工作空间与作业维度执行**并发配额与令牌桶限流**，防止单个大作业把公共沙箱池打满连累其他团队；同时设置硬超时兜底（超时直接返回`0`分而非无限阻塞`Ray`主循环），并联动沙箱池按待判队列深度自动水平扩缩（`HPA`）。
4. **守住训练容器纵深防御并暴露判题质量监控**：作为兜底防线，平台对所有训练容器强制施加非`root`数字身份与只读基础资产卷挂载（就算有人误在本地写调试脚本也碰不到公共基座资产）；同时在作业观测面板同步展示**判题请求`QPS`、平均耗时、超时率与单测通过率**——帮助研发人员迅速区分“模型分低究竟是因为没学会写代码，还是沙箱超时把好答案误杀成了`0`分”。

## 防奖励投机与后训练稳定性监控

除了吞吐、拖尾与沙箱安全三类基础设施高墙，在线强化学习还存在一类比常规监督微调更隐蔽的运行期损耗——**训练进程既不崩溃、显卡利用率也保持高位，但策略模型在后台已经发生隐性训崩或钻空子骗分**。若平台缺乏专门的强化学习稳定性信号监控与联动早停防线，数十张加速卡可能持续白跑十余小时才被人工发现。

在生产级`RLHF / GRPO / RLVR`作业中，平台需依托无侵入指标采集（衔接后续实验跟踪模块的`tfevents`后台标量解析），对**四类核心稳定性信号**执行滑动窗口联动监测：

| 稳定性监测信号 | 典型失稳特征与业务风险 | 平台告警判定与改进联动动作 |
| :---: | :--- | :--- |
| **奖励分布与方差<br/>（`Reward Distribution`）** | 奖励均值快速虚高但独立验证集停滞、分数呈极端双峰分化，或生成长度骤增/骤减伴随套路化模板——典型**奖励投机（`Reward Hacking`）**信号 | 交叉比对在线`Reward`均值、组内标准差与定期离线黄金校验集得分；触发投机预警并推送人工抽检样本，必要时建议早停回滚 |
| **`KL`散度漂移<br/>（`KL Divergence`）** | 策略模型相对冻结参考模型（`Reference`）的`KL`散度连续多步陡增或出现负值异常，意味着输出分布严重偏离原有语言先验、即将退化为乱码 | 设定分级`KL`安全上限与连续步数防抖阈值；越界后推送**早停建议卡片**，并给出上调`kl_coef`惩罚系数、调低学习率或从漂移前最近合法`Checkpoint`回滚续训的改进处方 |
| **策略熵曲线<br/>（`Policy Entropy`）** | 策略熵在训练前中期过早跌向`0`（**熵坍缩，`Entropy Collapse`**），表示同一题采样的`G`条草稿趋于完全雷同、失去探索多样性且`GRPO`组内优势值失效 | 监测到熵值跌破下限且伴随组内零方差样本占比骤升时高亮预警，提示放宽`Clip`上限（如`Clip-Higher`策略）、调高采样温度或适度引入熵正则 |
| **裁剪率与有效梯度<br/>（`Clip Ratio / Grad Norm`）** | `PPO / GRPO`策略更新裁剪率（`clipfrac`）持续异常偏高，或梯度范数剧烈尖峰乃至出现`NaN / Inf` | 针对连续`NaN / Inf`触发确定性自动早停止损；针对持续高裁剪率提示缩小学习率或校验离线/异步滞后步数是否越界 |

在职责边界上，算法侧负责设计抗投机奖励函数与裁剪策略，**训练平台则负责把这四类稳定性曲线纳入作业诊断面板并接入统一的运行期早停治理引擎**——在失稳苗头出现时第一时间冻结安全历史断点、向任务责任人发出带诊断证据与调参建议的早停提示，避免昂贵的多机后训练算力在已崩溃的策略轨迹上彻夜空烧（故障日志首错归因与两阶段异步排障闭环见下一篇[作业可观测与排障诊断](https://johng.cn/ai/infra/training-job-observability-multirank-logs-and-diagnostics)，统一的训练动力学早停算法与分级止损退场机制将在后续[训练运行期资源治理与止损](https://johng.cn/ai/infra/training-runtime-resource-governance-and-stop-loss)中完整展开）。

## 框架机制与训练平台职责全景

![框架机制与训练平台职责全景：造车与修路协同边界定调、权重热同步与长尾治理及判题沙箱三大难题对照演进与训练平台四大共性工程底座支柱](https://johng.cn/assets/images/image-4-290824de73da8528c8c69c283f47880d.webp)

拆完上述三大深水区难题后，回头再看开篇关于职责边界的疑问就非常直观了：`vLLM Sleep Mode`显存睡眠唤醒、跨池`NCCL`权重广播、连续批处理与长度截断等底层机制，确实由推理引擎和强化学习框架在容器内执行；但要把这些能力转化为多租户生产集群里稳定、高效且不越安全红线的默认体验，离不开训练平台在镜像模板、提单预检、网络隔离、公共判题服务与可观测诊断上的工程托底。将三类难题的框架解法与平台职责收束到同一张对照表中，即可一览全局：

| 深水区难题 | 存在什么问题 | 框架与引擎解法 | 训练平台核心职责 |
| :---: | :--- | :--- | :--- |
| **权重热同步** | 百`GB`权重每步写读网盘耗时数分钟；同卡模式下`vLLM`与训练器抢显存易`OOM` | 同卡靠`vLLM Sleep Mode`深睡与机内重排秒级翻台；分离池靠无状态`NCCL`经`RDMA`显存广播 | 固化认证镜像与默认参数模板；入队前核验主机内存并扩容`/dev/shm`；分离模式自动注入同平面`RDMA`与跨组端口放行；监控单步同步耗时防退化 |
| **长尾治理** | 少数超长思维链或复读死循环拖住整批卡空转（`Straggler`），尾段利用率骤降 | 引擎开连续批处理、分块预填充与前缀缓存；算法设长度上限与平滑惩罚；超长场景切异步与分段续写 | 提供分场景模板并强制校验回复长度硬上限；按最坏长度预检`KV Cache`峰值防中途`OOM`与换出抖动；面板展示`P50 / P99`与拖尾告警；支持混合/分离一键切换与配比托管 |
| **判题沙箱** | 不可信生成代码在`GPU`训练容器内直跑易删共享网盘、打满`CPU`致`NCCL`超时或渗透内网 | 判题彻底外置至独立无网`CPU`沙箱池（`SandboxFusion`或微虚机隔离），强制断网、限核限时、用完即焚 | 统一建设并托管公共`Verifier`网关与弹性无网沙箱池；自动注入服务端点与鉴权凭证；用`NetworkPolicy`与只读挂载焊死边界；治理多租限流并展示判题超时率 |
| **奖励投机与训崩** | 进程与显卡均正常运转，却因钻判题漏洞（`Reward Hacking`）、`KL`漂移或策略熵坍缩导致隐性训崩空烧卡时 | 算法侧引入`KL`约束、分组归一化、`Clip-Higher`与防作弊验证规则 | 平台持续采集`Reward`分布、`KL`散度、策略熵与裁剪率曲线；联动训练动力学早停引擎预警止损并输出回滚断点与调参建议 |

## 平台侧长尾预检与判题网关参考代码

前面梳理了训练平台在长尾防爆与判题隔离上的核心职责，下面直接给出大仓`training`域与`verifier`网关中两段最关键的`Go`参考实现——一段把“最坏长尾`KV Cache`显存风险”拦在入队前，一段在运行期稳住多租户并发判题洪峰。

### 最坏长尾KV Cache显存预检

在提单预检阶段，平台需要把常规`5D`训练显存预检延伸到强化学习的`Rollout`采样侧：按模型`GQA`注意力头结构、推理张量并行度（`RolloutTP`）与最坏上下文长度（`MaxPromptLen + MaxResponseLen`），核算单张`GPU`上**权重分片 + 最坏并发`KV Cache`**是否超出可用显存预算，杜绝“前几十步运行丝滑、三小时后思维链变长触发严重抢占重算或`OOM`”的隐蔽事故：

```go
// apps/backend/internal/service/training/estimator/rlhf_kv_precheck_ref.go —— RLHF 最坏长尾 KV Cache 显存预检参考示例
package estimator

import "fmt"

type RolloutKVCheckInput struct {
	ModelParamsB      float64 // 模型参数量（单位：十亿，如 72）
	WeightDTypeBytes  int     // 采样权重精度字节数（BF16=2, FP8=1）
	NumLayers         int     // Transformer 层数（如 Qwen2.5-72B 为 80）
	NumKVHeads        int     // GQA KV 头数（如 8）
	HeadDim           int     // 单头维度（如 128）
	KVDTypeBytes      int     // KV Cache 精度字节数（BF16=2, FP8=1）
	RolloutTP         int     // Rollout 推理张量并行度（如 4 或 8）
	MaxPromptLen      int     // 最大题干 Token 长度（如 4096）
	MaxResponseLen    int     // 强制校验的回复硬上限（如 32768）
	MaxConcurrentSeqs int     // 单推理引擎实例并发轨迹槽位数
	GPUVRAMGiB        float64 // 单卡物理显存（如 80）
	GPUMemUtil        float64 // vLLM gpu_memory_utilization（如 0.85）
	ReserveRuntimeGiB float64 // CUDA Context / 激活与切换安全余量（如 6）
}

type RolloutKVCheckResult struct {
	WeightPerGPUGiB    float64
	WorstKVPerGPUGiB   float64
	BudgetPerGPUGiB    float64
	ExceedsVRAMBudget  bool
	DiagnosticAdvice   string
}

// CheckWorstCaseRolloutVRAM 按最坏长思维链长度预检单卡采样权重与 KV Cache 峰值显存
func CheckWorstCaseRolloutVRAM(in RolloutKVCheckInput) (RolloutKVCheckResult, error) {
	if in.RolloutTP < 1 || in.MaxResponseLen <= 0 || in.MaxConcurrentSeqs < 1 {
		return RolloutKVCheckResult{}, fmt.Errorf("RolloutTP、MaxResponseLen 与 MaxConcurrentSeqs 必须为正整数")
	}
	if in.MaxResponseLen > 65536 {
		return RolloutKVCheckResult{}, fmt.Errorf("max_response_length=%d 超出平台安全护栏上限 65536，请确认长尾截断配置", in.MaxResponseLen)
	}

	const giB = 1024.0 * 1024.0 * 1024.0
	// 1. 单卡推理权重显存（按 RolloutTP 切分）
	weightBytesPerGPU := (in.ModelParamsB * 1e9 * float64(in.WeightDTypeBytes)) / float64(in.RolloutTP)
	weightGiB := weightBytesPerGPU / giB

	// 2. 单卡 GQA KV 头数（当 RolloutTP > NumKVHeads 时，KV 头按副本复制至少保留 1 份）
	kvHeadsPerGPU := in.NumKVHeads / in.RolloutTP
	if kvHeadsPerGPU < 1 {
		kvHeadsPerGPU = 1
	}

	// 3. 单 Token 单卡 KV 字节数 = 2(K+V) × 层数 × 单卡 KV 头数 × HeadDim × KV 精度字节
	bytesPerTokenPerGPU := float64(2 * in.NumLayers * kvHeadsPerGPU * in.HeadDim * in.KVDTypeBytes)
	worstSeqLen := float64(in.MaxPromptLen + in.MaxResponseLen)
	worstKVGiB := (bytesPerTokenPerGPU * worstSeqLen * float64(in.MaxConcurrentSeqs)) / giB

	// 4. 对比单卡可用显存预算（扣除运行时与切换安全余量）
	budgetGiB := in.GPUVRAMGiB*in.GPUMemUtil - in.ReserveRuntimeGiB
	res := RolloutKVCheckResult{
		WeightPerGPUGiB:   weightGiB,
		WorstKVPerGPUGiB:  worstKVGiB,
		BudgetPerGPUGiB:   budgetGiB,
		ExceedsVRAMBudget: (weightGiB + worstKVGiB) > budgetGiB,
	}
	if res.ExceedsVRAMBudget {
		res.DiagnosticAdvice = fmt.Sprintf(
			"最坏长尾总显存需求 %.1f GiB（权重 %.1f + KV %.1f）超出单卡预算 %.1f GiB；建议调大 RolloutTP、开启 FP8 KV Cache 或降低单实例并发槽位",
			weightGiB+worstKVGiB, weightGiB, worstKVGiB, budgetGiB,
		)
	}
	return res, nil
}
```

### Verifier判题网关限流与超时兜底

再看训练平台独立部署的`Verifier`判题网关。它夹在`GPU`训练区与无网`CPU`沙箱池之间，必须守住三条运行期底线：**按作业维度并发限流防止单个大作业打穿公共池**、**严格施加硬超时并在超时或异常时降级回传`0`分不阻塞`Ray`主循环**，以及**持续累计超时率供作业诊断面板告警**：

```go
// apps/backend/internal/service/training/verifier/gateway_ref.go —— RLVR 判题网关多租并发限流与硬超时兜底参考示例
package verifier

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"sync/atomic"
	"time"
)

type EvalRequest struct {
	JobID          string `json:"job_id"`
	Language       string `json:"language"`        // 如 "python" / "cpp" / "go_test"
	Code           string `json:"code"`            // 模型生成代码与单元测试拼接体
	RunTimeoutSec  int    `json:"run_timeout_sec"` // 单题执行上限（网关强制封顶）
}

type EvalResponse struct {
	Score      float64 `json:"score"`       // 仅向训练容器返回纯数值得分（0.0 ~ 1.0）
	TimedOut   bool    `json:"timed_out"`
	FailReason string  `json:"fail_reason,omitempty"`
}

type sandboxPayload struct {
	Code           string `json:"code"`
	Language       string `json:"language"`
	RunTimeout     int    `json:"run_timeout"`
	CompileTimeout int    `json:"compile_timeout"`
}

type sandboxResult struct {
	Status    string `json:"status"`
	RunResult struct {
		Status     string `json:"status"`
		ReturnCode int    `json:"return_code"`
	} `json:"run_result"`
}

type Gateway struct {
	sandboxURL     string
	maxRunTimeout  int
	maxPerJobConc  int
	httpClient     *http.Client
	mu             sync.Mutex
	jobSemaphores  map[string]chan struct{}
	totalReqs      atomic.Int64
	timeoutReqs    atomic.Int64
}

func NewGateway(sandboxURL string, maxPerJobConc int, maxRunTimeout int) *Gateway {
	return &Gateway{
		sandboxURL:    sandboxURL,
		maxRunTimeout: maxRunTimeout,
		maxPerJobConc: maxPerJobConc,
		httpClient:    &http.Client{Timeout: time.Duration(maxRunTimeout+3) * time.Second},
		jobSemaphores: make(map[string]chan struct{}),
	}
}

func (g *Gateway) jobSem(jobID string) chan struct{} {
	g.mu.Lock()
	defer g.mu.Unlock()
	if sem, ok := g.jobSemaphores[jobID]; ok {
		return sem
	}
	sem := make(chan struct{}, g.maxPerJobConc)
	g.jobSemaphores[jobID] = sem
	return sem
}

// Evaluate 执行按作业并发限流、硬超时熔断并调用无网 SandboxFusion /run_code 接口
func (g *Gateway) Evaluate(ctx context.Context, req EvalRequest) EvalResponse {
	g.totalReqs.Add(1)

	runTimeout := req.RunTimeoutSec
	if runTimeout <= 0 || runTimeout > g.maxRunTimeout {
		runTimeout = g.maxRunTimeout // 平台硬封顶，防止客户端误传超长超时拖垮沙箱池
	}

	// 1. 按 JobID 获取并发配额，排队等待超过 2 秒直接快速降级，防单作业打爆公共池
	sem := g.jobSem(req.JobID)
	waitTimer := time.NewTimer(2 * time.Second)
	defer waitTimer.Stop()
	select {
	case sem <- struct{}{}:
		defer func() { <-sem }()
	case <-waitTimer.C:
		g.timeoutReqs.Add(1)
		return EvalResponse{Score: 0.0, TimedOut: true, FailReason: "verifier_queue_throttled"}
	case <-ctx.Done():
		return EvalResponse{Score: 0.0, TimedOut: true, FailReason: "client_canceled"}
	}

	// 2. 转发至独立无网 SandboxFusion 沙箱池（硬超时上下文兜底）
	execCtx, cancel := context.WithTimeout(ctx, time.Duration(runTimeout+2)*time.Second)
	defer cancel()

	body, _ := json.Marshal(sandboxPayload{
		Code:           req.Code,
		Language:       req.Language,
		RunTimeout:     runTimeout,
		CompileTimeout: runTimeout,
	})
	httpReq, err := http.NewRequestWithContext(execCtx, http.MethodPost, g.sandboxURL+"/run_code", bytes.NewReader(body))
	if err != nil {
		return EvalResponse{Score: 0.0, FailReason: fmt.Sprintf("build_req_err:%v", err)}
	}
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := g.httpClient.Do(httpReq)
	if err != nil {
		g.timeoutReqs.Add(1)
		return EvalResponse{Score: 0.0, TimedOut: true, FailReason: "sandbox_timeout_or_unreachable"}
	}
	defer resp.Body.Close()

	var out sandboxResult
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return EvalResponse{Score: 0.0, FailReason: "invalid_sandbox_response"}
	}
	if out.Status == "Success" && out.RunResult.Status == "Finished" && out.RunResult.ReturnCode == 0 {
		return EvalResponse{Score: 1.0}
	}
	return EvalResponse{Score: 0.0, FailReason: "unit_test_failed"}
}

// TimeoutRate 供作业可观测面板实时采集，用于区分“模型能力低”与“沙箱超时误杀”
func (g *Gateway) TimeoutRate() float64 {
	total := g.totalReqs.Load()
	if total == 0 {
		return 0
	}
	return float64(g.timeoutReqs.Load()) / float64(total)
}
```

## Ubuntu 26.04无网沙箱池与分离池实操

下面在`Ubuntu 26.04 LTS`集群上补齐两项最关键的运行期落地清单：一是**独立无网`SandboxFusion`沙箱池与零出站`NetworkPolicy`部署验收**，二是**跨池解耦分离模式（`Rollout + Trainer`双`WorkerGroup`）的核心配置差异**。

### 外置无网SandboxFusion沙箱池部署与断网锁死

将判题沙箱统一部署在独立命名空间`ai-eval`与专属纯`CPU`节点池（`node-pool.ai/role=verifier-sandbox-cpu`），不挂载任何业务`PVC`，并结合[`HorizontalPodAutoscaler`](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/)与[`NetworkPolicy`](https://kubernetes.io/docs/concepts/services-networking/network-policies/)彻底锁死出站访问：

```yaml
# verifier-sandbox-airgapped.yaml —— 独立无网高密 CPU 沙箱池、HPA 弹性与零出站 NetworkPolicy
apiVersion: apps/v1
kind: Deployment
metadata:
  name: sandbox-fusion
  namespace: ai-eval
  labels:
    app: sandbox-fusion
spec:
  replicas: 4
  selector:
    matchLabels:
      app: sandbox-fusion
  template:
    metadata:
      labels:
        app: sandbox-fusion
    spec:
      automountServiceAccountToken: false   # 严禁挂载 K8s API Token，阻断向 API Server 探测
      nodeSelector:
        node-pool.ai/role: verifier-sandbox-cpu
      tolerations:
        - key: "node-pool.ai/verifier-only"
          operator: "Equal"
          value: "true"
          effect: "NoSchedule"
      # 高合规多租场景可进一步指定内核级 MicroVM 运行时：
      # runtimeClassName: kata
      volumes:
        - name: scratch-tmp
          emptyDir:
            sizeLimit: 8Gi                  # 仅用临时内存/本地卷，严禁挂载任何业务共享网盘 PVC
      containers:
        - name: server
          image: harbor.ai.internal/eval/sandbox-fusion:server-20250609
          ports:
            - name: http
              containerPort: 8080
          resources:
            requests: { cpu: "4", memory: "8Gi" }
            limits:   { cpu: "8", memory: "16Gi" }
          volumeMounts:
            - name: scratch-tmp
              mountPath: /tmp
---
apiVersion: v1
kind: Service
metadata:
  name: sandbox-fusion-internal
  namespace: ai-eval
spec:
  selector:
    app: sandbox-fusion
  ports:
    - name: http
      port: 8080
      targetPort: 8080
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: sandbox-fusion-hpa
  namespace: ai-eval
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: sandbox-fusion
  minReplicas: 4
  maxReplicas: 40
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 65
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: sandbox-fusion-airgap-lock
  namespace: ai-eval
spec:
  podSelector:
    matchLabels:
      app: sandbox-fusion
  policyTypes:
    - Ingress
    - Egress
  ingress:
    - from:
        - podSelector:
            matchLabels:
              app: platform-verifier-gw     # 仅放通同域判题网关，拒绝训练 Pod 绕过限流直连
      ports:
        - protocol: TCP
          port: 8080
  egress: []                                # 铁律：零出站策略（Air-Gapped），阻断公网与内网横向渗透
```

:::tip 为什么`egress: []`彻底断网不会阻断正常回传判题分数？
`Kubernetes`基于底层`CNI`（如`Cilium / Calico`）的有状态连接跟踪（`conntrack`）实现网络策略：`egress: []`拦截的是**沙箱主动向外发起的一切新建连接**（包括`DNS`探测、公网拉包、集群内网端口扫描与元数据服务访问）；而由`platform-verifier-gw`主动连入`:8080`的合法`HTTP`请求，其同一连接上的响应回包会自动放行，既保证判分畅通又彻底焊死逃逸出口。
:::

部署后通过两步快速完成**功能验收**与**断网安全红线验收**（`verl`作业侧通过`reward_model.sandbox_fusion.url`指向平台`Verifier`网关地址即可无缝接入）：

```bash
kubectl apply -f verifier-sandbox-airgapped.yaml
kubectl get deploy,hpa,netpol -n ai-eval

# 1. 功能验收：通过判题网关向 /run_code 提交正常代码，核验返回 status=Success 与 return_code=0
kubectl run -n ai-eval verify-smoke --rm -i --restart=Never \
  --labels="app=platform-verifier-gw" \
  --image=curlimages/curl:8.12.1 -- \
  curl -sS -X POST http://sandbox-fusion-internal.ai-eval.svc:8080/run_code \
  -H 'Content-Type: application/json' \
  -d '{"code":"print(sum(range(101)))","language":"python","run_timeout":3}'

# 2. 安全红线验收：在沙箱内执行外连测试代码，确认主动出站被 NetworkPolicy 硬拦截（超时或拒绝）
kubectl run -n ai-eval verify-egress-block --rm -i --restart=Never \
  --labels="app=platform-verifier-gw" \
  --image=curlimages/curl:8.12.1 -- \
  curl -sS -X POST http://sandbox-fusion-internal.ai-eval.svc:8080/run_code \
  -H 'Content-Type: application/json' \
  -d '{"code":"import urllib.request; urllib.request.urlopen(\"http://1.1.1.1\", timeout=2)","language":"python","run_timeout":3}'
```

### 分离式Rollout与Trainer双池关键配置差异

上一篇实操展示了常规长度`GRPO`下的同卡混合引擎`RayJob`。当业务升级到`32K ~ 64K`超长思维链或异步多轮智能体后训练，需要通过平台切换至**跨池解耦分离模式（`disaggregated`）**时，`RayJob`的`workerGroupSpecs`核心差异集中在三点：**拆出独立角色组**、**按自定义资源标签声明角色归属**，以及**全组注入同平面多轨`RDMA`支撑跨池`NCCL`权重热广播**：

```yaml
# verl-disaggregated-workergroups.yaml —— 跨池解耦分离模式（Rollout + Trainer 双组）核心片段
workerGroupSpecs:
  - groupName: rollout-group               # 前店采样池：可配置更多整机副本（如 Rollout:Trainer = 2:1）
    replicas: 2
    minReplicas: 2
    maxReplicas: 4                         # 配合采样队列水位按需弹性扩缩采样池
    rayStartParams:
      resources: '"{\"rollout_pool\": 8}"' # Ray 自定义资源标签，供框架精准绑定 vLLM Rollout Actor
    template:
      metadata:
        annotations:
          # 与 trainer-group 必须位于同一高速 RDMA 网络平面，确保 StatelessProcessGroup 广播不退化走 TCP
          k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0,ai-net-system/rdma-rail-1"
      spec:
        schedulerName: volcano
        containers:
          - name: ray-worker
            image: harbor.ai.internal/rlhf/verl:0.4-ubuntu26.04
            env:
              - { name: TORCH_NCCL_ASYNC_ERROR_HANDLING, value: "1" }
            resources:
              requests: { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
              limits:   { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }

  - groupName: trainer-group               # 后厂训练池：专注 FSDP / Megatron 反向更新与权重广播
    replicas: 1
    minReplicas: 1
    maxReplicas: 1
    rayStartParams:
      resources: '"{\"trainer_pool\": 8}"'
    template:
      metadata:
        annotations:
          k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0,ai-net-system/rdma-rail-1"
      spec:
        schedulerName: volcano
        containers:
          - name: ray-worker
            image: harbor.ai.internal/rlhf/verl:0.4-ubuntu26.04
            env:
              - { name: TORCH_NCCL_ASYNC_ERROR_HANDLING, value: "1" }
            resources:
              requests: { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
              limits:   { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
```

在控制面下发上述双角色组清单时，平台还需在同作业隔离策略中放通`rollout-group`与`trainer-group`之间`Pod`互联端口，使`vLLM`的`StatelessProcessGroup`与`PyNcclCommunicator`能够零阻碍完成握手与跨机显存权重广播。

## 总结

攻克强化学习后训练在多轮迭代运行期的三大深水区瓶颈，关键在于划清底层框架与训练平台的协同边界，把机制开关沉淀为平台级硬护栏：

1. **用显存级热同步彻底告别每步百`GB`写盘中转**：同卡混合引擎依托`vLLM Sleep Mode Level 2`（`CUDA VMM`留壳腾显存）与原地`Resharding`实现秒级翻台；跨池分离模式依托`StatelessProcessGroup`经同平面`GPUDirect RDMA`发起`NCCL`显存直推；训练平台则负责固化认证镜像模板、前置校验主机内存并扩容`/dev/shm`、自动注入同平面`RDMA`并监控单步同步耗时。
2. **从引擎、算法到架构三层联动削峰长思维链拖尾**：在引擎侧开启连续批处理、分块预填充与前缀缓存复用，在算法侧落实长度硬上限与平滑超长奖励塑形，在超长场景平滑切换分离异步流水与分段续写；训练平台前置执行最坏长尾`KV Cache`显存预检，并通过`P50 / P99`长度与尾段利用率面板让算力空转无所遁形。
3. **坚持不可信生成代码判题沙箱外置零出站隔离**：绝不在挂载共享网盘的`GPU`训练容器内直接执行模型生成代码；由平台统一托管无网高密纯`CPU`沙箱池（`SandboxFusion`或微虚机底座）、零出站`NetworkPolicy`与按作业限流熔断的`Verifier`网关，将安全边界与稳定性兜底彻底焊死在底座层。
4. **守住防奖励投机与后训练稳定性监控防线**：持续追踪奖励分布、`KL`散度、策略熵与策略裁剪率四类信号，在出现`Reward Hacking`、分布漂移或熵坍缩苗头时联动早停引擎及时预警止损并提示回滚健康断点与调优参数。

至此，无论是多机`SPMD`同步预训练与微调，还是`MPMD`强化学习异构后训练的编排与运行期治理链路均已贯通。作业一旦批量投入生产集群，算法工程师日常最迫切的需求便转向“为什么卡在排队？几百路`Rank`日志刷屏到底哪个节点最先报错？容器回收后如何复盘崩溃现场？”下一篇我们将专门拆解面向研发自服务的[作业可观测与排障诊断：四阶段耗时、多Rank日志与受控排障终端](https://johng.cn/ai/infra/training-job-observability-multirank-logs-and-diagnostics)。

## 参考资料

- [vLLM: High-Throughput LLM Inference Engine](https://github.com/vllm-project/vllm)
- [vLLM Sleep Mode & Weight Updating Guide for RLHF Post-Training](https://docs.vllm.ai/en/latest/features/sleep_mode.html)
- [SGLang: Fast Serving Framework for Large Language Models](https://github.com/sgl-project/sglang)
- [verl (Volcano Engine Reinforcement Learning for LLMs): HybridEngine Architecture](https://github.com/verl-project/verl)
- [HybridFlow: A Flexible and Efficient RLHF Framework (EuroSys Paper)](https://arxiv.org/abs/2409.19256)
- [OpenRLHF: Scalable and High-Performance RLHF Framework Based on Ray & vLLM](https://github.com/OpenRLHF/OpenRLHF)
- [DAPO: An Open-Source LLM Reinforcement Learning System at Scale](https://arxiv.org/abs/2503.14476)
- [NVIDIA NCCL: Optimized Primitives for Collective Multi-GPU Communication](https://github.com/NVIDIA/nccl)
- [SandboxFusion: A Versatile Code Sandbox Service for LLMs](https://github.com/bytedance/SandboxFusion)
- [Firecracker: Secure and Fast MicroVMs for Serverless Computing](https://github.com/firecracker-microvm/firecracker)
- [Kata Containers: Lightweight Virtual Machines for Container Workloads](https://github.com/kata-containers/kata-containers)
- [Kubernetes Documentation: Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)
- [Kubernetes Documentation: Horizontal Pod Autoscaling](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/)
- [KubeRay: A Kubernetes Operator for Ray Clusters & RayJob Workloads](https://github.com/kuberay-project/kuberay)
- [CNCF Volcano: A Cloud Native Batch System](https://github.com/volcano-sh/volcano)
