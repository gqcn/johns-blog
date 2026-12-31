---
title: "84 | 千卡训练弹性容错与秒级续训：TorchFT原位自愈与NVRx异步检查点"
url: "https://johng.cn/ai/infra/elastic-fault-tolerance-torchft-and-nvrx-async-checkpoint"
markdown_url: "https://johng.cn/ai/infra/elastic-fault-tolerance-torchft-and-nvrx-async-checkpoint.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 六、稳定护航：全栈可观测性与千卡容错自愈研发 / 6.2 硬件故障隔离与训练弹性容错研发"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-23"
updated: "2026-12-24"
description: "千卡长训每步状态高达数TB，传统同步写盘令全群显卡停摆数分钟，而整作业冷重启排队建链更会严重侵蚀有效训练时间。对比三大容错续训路线，结合TorchFT原位自愈与NVRx异步分层检查点，在Ubuntu 26.04落地秒级续训。"
keywords: ["千卡集群实战", "训练弹性容错", "秒级断点续训", "有效训练时间ETTR", "PyTorch TorchFT", "Lighthouse心跳仲裁", "NVIDIA Resiliency Extension", "NVRx进程内热重启", "ft_launcher", "异步分层Checkpoint", "PyTorch DCP", "FileSystemWriterAsync", "锁页内存快照", "本地NVMe缓冲", "Ubuntu 26.04实战"]
---

# 84 | 千卡训练弹性容错与秒级续训：TorchFT原位自愈与NVRx异步检查点

## 同步写盘停摆与冷重启时间黑洞

![千卡ETTR有效训练时间账本、三大容错续训架构选型及NVRx两阶段异步分层Checkpoint与秒级热恢复流水线](https://johng.cn/assets/images/image-e9f7444a53639b7558a48cfda8053613.webp)

衡量一座千卡训练集群稳定性的核心指标，是**有效训练时间占比（`Effective Training Time Ratio, ETTR`）**——即真实推进模型收敛的有效计算时长占总占用物理卡时的比例。当底层可观测与自动隔离中枢已经能在十余秒内精准摘除坏卡并补上热备节点后，倘若训练框架侧依然沿用传统的**“周期同步直写远端存储 + 遇错销毁整作业冷重启”**老路，`ETTR`依然会被三大时间黑洞严重吞噬：

- **频繁同步`Checkpoint`引发全群周期性冻结（写盘税）**：一个千亿级参数大模型包含`BF16`权重、主权重副本与`FP32 Adam`动量方差优化器状态，总检查点体积高达**`1.5 TB ~ 4 TB`**。若为降低故障回滚损失将保存间隔缩至每`15`分钟一次，传统同步`torch.save`直写远端共享存储每次都会让全群`1024`张高价加速卡原地停摆`2 ~ 5`分钟，仅“等写盘”一项就白白损耗`15% ~ 25%`的算力；
- **保存间隔拉长导致故障回滚白跑（回滚税）**：反过来，若把保存间隔拉长至每`3`小时一次以减少写盘卡顿，一旦第`175`分钟某台节点突发`Xid 79`掉卡，全群`1024`张卡过去近`3`小时算出的梯度瞬间清零作废，直接蒸发近`3000`张高价卡时；
- **整作业销毁重建的冷启动漫长等待（重启税）**：传统编排器发现`1`个`Rank`失败后，会将全部`128`个健康`Pod`一并杀掉重建——重新挂载卷、初始化`Python`解释器与`CUDA Context`、重加载数`TB`历史检查点并完成千卡`NCCL`环网握手，单次冷重启空转往往高达`8 ~ 15`分钟。

要将千卡长训的`ETTR`稳定推升至`90% ~ 95%`以上，必须从框架与运行时协同层重构**故障原位恢复范式**与**两阶段异步分层检查点引擎**。

## 三大分布式训练容错与续训架构选型

围绕分布式训练中断后的状态保护与快速恢复，当前主流深度学习工程生态存在三种适用边界清晰的架构方案：

### 传统整作业销毁冷重启与同步写盘架构

在训练循环内定期阻塞调用同步保存接口直写共享文件系统，任意进程报错后由`VolcanoJob`重启策略销毁全组`Pod`，重新分配机器并从最近一次落盘目录冷加载恢复。

- **架构特点**：零额外组件依赖、训练脚本结构最简单；但写盘阻塞高、回滚跨度大且每次故障均需承受全量`Pod`重建与`CUDA`冷初始化代价。
- **适用场景**：**`8 ~ 32`卡以内的中短期微调作业（`MTBF`远大于作业总时长）**。

### TorchFT副本组免排队内存对等自愈架构

引入开源[**`PyTorch TorchFT`**](https://github.com/meta-pytorch/torchft)（已在[`TorchTitan`](https://github.com/pytorch/torchtitan)等原生训练框架集成），通过轻量中心协调器（**`Lighthouse`**）收集每步心跳，配合各独立数据并行副本组（`Replica Group`）内的**`Manager`**包装通信组。当某个副本组内部发生节点掉线时，`Lighthouse`在下个步进周期实时重算法定存活人数（`Quorum`），**直接在线剔除故障副本组，让其余健康副本组零停机、零回滚继续推进梯度同步**；当热备节点补位拉起新副本组后，直接经高速网络从存活对等副本组内存实时拉取最新权重（`Live Peer Recovery`）追平进度，全程无需读写慢速磁盘检查点。

- **架构特点**：故障切换与恢复延迟低至**秒级**，免排队、免磁盘回滚；但其架构前提是**作业拓扑能够划分为至少`2`个及以上冗余的模型副本组**（如`DDP`、混合分片数据并行`HSDP`或半同步`DiLoCo`）——若单个超大模型的一份完整参数必须横跨`64 ~ 128`台机器通过强耦合流水线加张量并行（`PP × TP`）才能装下、全群不存在第二个独立冗余副本组，则无法仅靠剔除分片继续前向计算。
- **适用场景**：**具备多数据并行副本组冗余的大中规模预训练、多模态编码器训练与半同步强化学习训练场景**。

### NVRx进程内热恢复与两阶段异步检查点架构

面向横跨百机强耦合`5D`并行的超大模型（如适配`Megatron-LM`等框架），采用开源[**`NVIDIA Resiliency Extension` (`NVRx`)**](https://github.com/NVIDIA/nvidia-resiliency-ext)融合[`PyTorch Distributed Checkpoint` (`DCP`)](https://pytorch.org/docs/stable/distributed.checkpoint.html)：一方面通过**两阶段异步分层检查点**消除正常迭代的写盘阻塞，使每`5 ~ 10`分钟高频存盘成为可能；另一方面借助专用弹性启动器（`ft_launcher`或`inprocess`热恢复机制）搭配作业内预留热备进程（`In-Job Spare Nodes`），在单点崩溃时**不销毁其余`127`台健康容器与已初始化的`CUDA`上下文**，直接在存活进程内重建`NCCL`通信组并从本地高速层秒级热加载最近断点恢复迭代。

- **架构特点**：利用锁页内存与节点本地`NVMe`两阶段异步落盘，将正常迭代的写盘阻塞压至亚秒级；故障发生时保留健康节点的容器与`CUDA`上下文，仅原地重建`NCCL`通信域并从高速本地层热加载断点，将恢复耗时压缩至数十秒，且不要求训练拓扑必须拆分为多份完整独立副本。但需配合支持分布式分片检查点的训练框架及作业内热备节点规划。
- **适用场景**：**百亿至万亿参数、需跨数十至上百台机器执行强耦合`TP × PP × EP × CP`多维并行的长周期分布式训练场景**。

### 三大方案横向对比与选型定位

三大分布式训练容错与续训架构的关键维度对照如下：

| 评估维度 | 传统整作业冷重启 + 同步写盘 | **`PyTorch TorchFT`副本组原位自愈** | **`NVRx`进程内热恢复 + 异步分层检查点** |
| :---: | :--- | :--- | :--- |
| **正常训练期写盘阻塞** | 高（分钟级全群停顿） | **极低（对等内存恢复减少落盘频率）** | **亚秒级（`< 1s`显存拷入内存即恢复计算）** |
| **单节点故障恢复耗时** | `10 ~ 20`分钟（重排队与冷拉起） | **秒级（在线摘除坏组，零磁盘回滚）** | **`20 ~ 60`秒（存活容器免重启，本地层热读）** |
| **并行拓扑适配边界** | 任意拓扑 | 需存在`>= 2`个独立冗余数据并行副本组 | **适配强耦合`TP × PP × EP × CP`超大单副本及多副本** |
| **典型适用场景** | **单机或几机短时微调实验** | **`HSDP / DDP`多副本弹性容错训练** | **百亿至万亿参数千卡大规模强耦合长周期训练** |

综合写盘开销、故障恢复耗时与并行拓扑约束，几机以内的短周期微调任务沿用传统冷重启与同步写盘即可控制复杂度；具备多个独立冗余数据并行副本组的`HSDP / DDP`训练任务适合采用**`PyTorch TorchFT`**实现零回滚秒级原位自愈；跨百机强耦合多维并行超大模型则适合落地**`NVRx`进程内热恢复加两阶段异步分层检查点**。下文将结合后两种弹性容错路径展开机理拆解与`Ubuntu 26.04`实践。

## 两阶段异步分层Checkpoint与热恢复机理

### 显存至锁页内存与本地NVMe两阶段非阻塞落盘

为什么`NVRx`结合`PyTorch DCP`（`FileSystemWriterAsync`与本地检查点管理器）能把数`TB`权重的存盘停顿压进`1`秒以内？核心在于利用计算节点充沛的主机内存带宽与**本地高性能企业级`PCIe Gen5 NVMe`固态盘阵列**做分级流水线解耦。

如下图所示，现代智算服务器前仓普遍配备具备硬件掉电保护（`PLP`电容阵列）的企业级`U.2`或高密`EDSFF E3.S / E1.S`形态`PCIe 5.0 NVMe SSD`，单机聚合顺序写入带宽可达`30 ~ 60 GB/s`，且完全不受跨机共享存储网络拥塞干扰：

![计算节点本地高性能企业级PCIe 5.0 NVMe固态硬盘形态矩阵（U.2、EDSFF E3.S与E1.S）：内置掉电保护电容阵列，充当两阶段异步Checkpoint的高速本地落盘缓冲层](https://johng.cn/assets/images/hardware-enterprise-nvme-ssd-ff00bbb6ee85b06da40ac86659c73033.webp)

依托这一硬件层级，原本漫长的同步直写被切分为**微秒至亚秒级主线程快照**与**后台零干扰持久化**两个阶段：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorderColor": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#ECFDF5", "noteBorderColor": "#059669", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 20, "width": 150, "height": 48, "messageMargin": 28, "boxMargin": 10, "noteMargin": 8, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant GPU as GPU HBM 显存<br/>(主训练进程)
    participant RAM as 宿主机锁页内存<br/>(Pinned RAM Staging)
    participant NVMe as 节点本地 PCIe 5.0 NVMe<br/>(高频本地快照 + 邻机镜像)
    participant PFS as 远端并行文件系统<br/>(MeshFS / 3FS 全局归档)

    Note over GPU,RAM: 阶段一（阻塞窗口 < 0.8 秒）：独立 CUDA Stream 极速 D2H 拷贝分片状态
    GPU->>RAM: 经 PCIe Gen5 x16 并发拷出本卡分片张量 (单卡仅数 GB)
    Note over GPU: 拷贝完成栅栏一过，GPU 立即投入第 N+1 步前向反向计算!
    RAM--)NVMe: 阶段二 A（后台子进程异步并发）：每 5 分钟高频落盘本地 NVMe 并互备邻机分片
    NVMe--)PFS: 阶段二 B（错峰限速异步归档）：每 30~60 分钟平滑刷入全局并行存储持久化
```

由于经过`ZeRO / FSDP`切分与张量并行分片后，单张`GPU`实际负责导出的非冗余状态分片通常仅有`8 GB ~ 24 GB`，通过`PCIe Gen5`通道并发拷入宿主机预分配的锁页内存（`Pinned Memory`）仅需**不到`1`秒**；随后主训练流立刻继续下一步矩阵运算，完全由后台持久化工作子进程在计算的同时悄悄将内存缓冲写入本地`NVMe`与远端共享存储，真正将检查点导致的算力空转压缩至近乎为零。

### 免销毁容器的In-Job通信域热重建与备机接管

当高频检查点将回滚损失锁定在`5`分钟以内后，下一步便是砍掉`10`分钟的容器冷重启开销。在分配`128`节点训练作业时，可同时向调度器申请`1 ~ 2`台随组就绪的**作业内热备节点（`In-Job Spare Nodes`）**，全员均由`ft_launcher`（替代传统静态`torchrun`）托管监控心跳：

一旦某台工作节点发生致命故障，控制器无需销毁整个`VolcanoJob`：其余`127`台健康容器保持进程存活与`CUDA`驱动上下文常驻，仅安全析构失效的旧`NCCL`通信器，随即由`ft_launcher`唤醒旁路等待的热备节点顶替故障`Rank`编号，在数秒内完成新一轮`Rendezvous`通信域热握手，并优先从本地`NVMe`（故障机分片由配对邻机本地`NVMe`镜像提供，未命中时自动回退远端并行存储）并行流式读回最近一步分片状态，**端到端`30 ~ 45`秒内即可恢复全速训练步进**。

## Ubuntu 26.04弹性容错与秒级续训实践

下面在`Ubuntu 26.04 LTS`计算节点上，分别给出`TorchFT`副本组免停机自愈与`NVRx + PyTorch DCP`两阶段异步检查点热续训的实操配置与代码范例。

### 实操TorchFT Lighthouse副本组在线摘除自愈

面向多副本`HSDP / DDP`容错训练场景，首先在`Ubuntu 26.04 LTS`主控容器启动`torchft_lighthouse`心跳协调服务，随后在各副本组内由`Manager`接管优化器步进：

```bash
# 1. 在 Ubuntu 26.04 训练环境安装 torchft 并在 Head/Rank-0 节点后台拉起 Lighthouse 仲裁器
pip install torchft
RUST_LOG=info torchft_lighthouse --min_replicas 1 --quorum_tick_ms 100 --join_timeout_ms 10000 &
export TORCHFT_LIGHTHOUSE="http://$(hostname -i):29510"
```

对应的`TorchFT`容错训练步进核心包装示例（`train_torchft_demo.py`）：

```python
# train_torchft_demo.py —— 基于 TorchFT Lighthouse + Manager 实现单副本组崩溃零停机续训
import os
import torch
import torch.nn as nn
from torchft import Manager, ProcessGroupGloo, DistributedDataParallel, Optimizer

def run_fault_tolerant_step(model: nn.Module, raw_opt: torch.optim.Optimizer, batch: torch.Tensor):
    pg = ProcessGroupGloo()
    manager = Manager(
        pg=pg,
        min_replica_size=1,
        load_state_dict=lambda state: (model.load_state_dict(state["model"]), raw_opt.load_state_dict(state["opt"])),
        state_dict=lambda: {"model": model.state_dict(), "opt": raw_opt.state_dict()},
        replica_id=os.environ.get("REPLICA_GROUP_ID", "rg-0"),
    )
    ft_model = DistributedDataParallel(manager, model)
    ft_opt = Optimizer(manager, raw_opt)

    ft_opt.zero_grad()
    loss = ft_model(batch).sum()
    loss.backward()
    # 若某副本组在此刻掉线，Manager 自动与 Lighthouse 重算 Quorum 剔除坏组，其余组无感提交更新；
    # 新热备副本组加入时，自动经网络从健康组调用 state_dict 拉取内存态权重追平步数
    ft_opt.step()
```

### 落地NVRx异步分层检查点与ft_launcher热续训

面向跨百机强耦合`5D`并行预训练场景，在`Ubuntu 26.04 LTS`节点上将本地企业级`NVMe`阵列挂载至`/mnt/nvme-ckpt`、远端并行文件系统挂载至`/mnt/meshfs/checkpoints`，通过`NVRx`的`AsyncCallsQueue`与`FileSystemWriterAsync`实现亚秒级非阻塞异步保存：

```python
# async_ckpt_nvrx.py —— 基于 NVRx FileSystemWriterAsync 与后台队列实现非阻塞异步分布式 Checkpoint
import torch.distributed.checkpoint as dcp
from nvidia_resiliency_ext.checkpointing.async_ckpt.core import AsyncCallsQueue, AsyncRequest
from nvidia_resiliency_ext.checkpointing.async_ckpt.filesystem_async import FileSystemWriterAsync

async_queue = AsyncCallsQueue(persistent=True) # 常驻后台写盘子进程，避免每次 fork 页表抖动

def save_checkpoint_non_blocking(state_dict: dict, ckpt_dir: str):
    # 1. 在每一轮迭代入口首先回收前一次后台异步写盘完成回执（非阻塞轮询）
    async_queue.maybe_finalize_async_calls(blocking=False)

    # 2. 初始化 NVRx 高并发异步写出器（优先写本地高速 NVMe 缓冲目录或并行存储目录）
    writer = FileSystemWriterAsync(ckpt_dir, thread_count=4)

    # 3. 阶段一仅执行显存至宿主机内存极速暂存，耗时 <1s；阶段二序列化与磁盘落盘封装进 AsyncRequest 投递后台
    save_fn, preload_fn, save_args = writer.get_save_function_and_args()
    if preload_fn is not None:
        preload_fn() # 显存张量同步快照至主机内存后立即释放 GPU 继续下一步训练
    dcp.save(state_dict=state_dict, storage_writer=writer)
    async_queue.schedule_async_request(AsyncRequest(save_fn, save_args, finalize_fns=[]))
```

在`Ubuntu 26.04 LTS`计算集群启动作业时，使用`NVRx`提供的弹性容错启动器`ft_launcher`替代传统`torchrun`，配置心跳阶段超时检测与进程内免排空最大热重启次数（`--max-restarts`）：

```bash
# 在 Ubuntu 26.04 节点通过 NVRx ft_launcher 拉起支持心跳卡死自检测与免销毁容器热恢复的分布式训练
ft_launcher \
  --nnodes=16 \
  --nproc-per-node=8 \
  --rdzv-backend=c10d \
  --rdzv-endpoint="${MASTER_ADDR}:29400" \
  --max-restarts=5 \
  --ft-param-initial_rank_heartbeat_timeout=180 \
  --ft-param-rank_heartbeat_timeout=90 \
  pretrain_llm.py \
  --local-ckpt-dir /mnt/nvme-ckpt/job-70b \
  --persistent-ckpt-dir /mnt/meshfs/checkpoints/job-70b \
  --async-save
```

当训练中途某进程因偶发瞬态错误退出或超过`90`秒未刷新迭代心跳时，`ft_launcher`立即在秒级内安全回收异常子进程并原位热拉起新一轮进程组，从`/mnt/nvme-ckpt/job-70b`极速读回`5`分钟内的最新异步快照无缝续跑，显著压缩整作业推倒重排的时间损耗。

## 总结

千卡长周期训练的弹性容错工程，是通过软硬件分层协同把不可避免的物理故障损耗压缩到极致的系统艺术：

1. **因并行拓扑制宜选型原位自愈引擎**：对于拥有多份独立数据并行副本组的`HSDP / DDP`任务，采用`PyTorch TorchFT`通过`Lighthouse`动态仲裁与内存对等拉取即可实现零落盘回滚的秒级自愈；对于跨百机强耦合`5D`并行的超大模型，则依托`NVRx`弹性启动器与作业内热备节点实现免销毁容器的进程内热恢复。
2. **用两阶段异步分层`Checkpoint`大幅降低写盘税与回滚税**：借力`PCIe Gen5`主机锁页内存与节点本地`PLP`企业级`NVMe`缓冲层，把主训练流阻塞时间从数分钟压降至`1`秒以内，使`5`分钟级高频快照常态化，将千卡集群真实有效训练时间占比（`ETTR`）稳固锁定在`90%+`高水位。

## 参考资料

- [NVIDIA Resiliency Extension (`NVRx`): Asynchronous Checkpointing & Fault Tolerance Launcher](https://github.com/NVIDIA/nvidia-resiliency-ext)
- [NVIDIA Resiliency Extension Official Technical Documentation](https://nvidia.github.io/nvidia-resiliency-ext/)
- [PyTorch TorchFT: Native Per-Step Fault-Tolerant Distributed Training (`Lighthouse` & `Manager`)](https://github.com/meta-pytorch/torchft)
- [PyTorch Distributed Checkpoint (`torch.distributed.checkpoint`) Reference](https://pytorch.org/docs/stable/distributed.checkpoint.html)
- [PyTorch TorchTitan: Cloud-Native Large-Scale LLM Pre-Training with Resiliency](https://github.com/pytorch/torchtitan)
