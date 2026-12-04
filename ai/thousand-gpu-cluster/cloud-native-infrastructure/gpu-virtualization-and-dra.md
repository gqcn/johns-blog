---
title: "4.3 GPU虚拟化切分与动态资源分配"
url: "https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure/gpu-virtualization-and-dra"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure/gpu-virtualization-and-dra.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.3 GPU虚拟化切分与动态资源分配"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-02"
updated: "2026-12-03"
description: "整卡独占分配在交互开发与小模型推理中极易造成显存算力空转，而盲目切卡又易引发越界崩溃与性能干扰。围绕虚拟化选型与Time-Slicing、MPS空间并发、MIG物理拆卡、HAMi软切卡及DRA动态分配五篇递进，实现安全池化共享。"
keywords: ["千卡集群实战", "GPU虚拟化", "GPU切分共享", "Time-Slicing时间片轮转", "CUDA MPS", "NVIDIA MIG", "物理拆卡", "vGPU虚拟化", "Project HAMi", "CUDA Driver API劫持", "显存硬隔离", "算力配额限制", "Kubernetes DRA", "动态资源分配", "ResourceClaimTemplate", "CDI容器设备接口"]
---

# 4.3 GPU虚拟化切分与动态资源分配

## 栏目定位与核心问题

在完成[云原生集群底座](https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure/k8s-foundation-and-image-acceleration)与[高性能多平面容器网络](https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure/multi-plane-container-network)建设后，`1,024`张主力`GPU`与辅助推理节点已经全面接入`Kubernetes v1.35`集群，跨机`Pod`间`400Gb/s RDMA`直通通信也已跑满物理线速。

然而，在真实的智算中心日常运转中，并非所有工作负载都需要一口气吞下`8`张甚至`1`张完整的`80GB / 96GB / 141GB`旗舰加速卡。默认的`Kubernetes Device Plugin`（设备插件）仅支持**按正整数整卡独占分配（`nvidia.com/gpu: 1`）**，一旦直接交付给多业务团队使用，立刻会暴露两类突出的资源错配痛点：

- **轻量负载“大马拉小车”与不安全复用矛盾**：算法工程师日常打开`Jupyter`交互式终端单步调试算子、或者线上部署仅占`2GB ~ 12GB`显存的`Embedding`向量化、`Reranker`重排与`OCR`（光学字符识别）专精小模型时，若一人独占一整张`H20 / H100 / L40S`物理卡，超过`85%`的`SM`（流式多处理器）计算核心与显存带宽都在白白空转；可若简单粗暴地把多个容器塞进同一张卡共享，一旦某个实验脚本发生显存泄漏触发`OOM`（显存溢出）或算子非法访存，就会连坐炸毁同卡上所有的线上服务。
- **异构非标切卡盲区与传统哑整数分配受限**：硬件级`MIG`（多实例`GPU`）拆卡虽具备完美的物理隔离，却仅支持高端`Ampere / Hopper / Blackwell`特定卡型且切分档位固定，对海量`L40S / L4`等通用`PCIe`推理卡及国产异构`NPU`（神经网络处理器）无能为力；同时，传统`Device Plugin`只能汇报粗粒度整数计数，无法向调度器表达“按显存容量筛选设备”“单卡跨多容器零扣减共享”或“强制多卡同`NUMA`域对齐”的结构化分配诉求。

本节遵循**“先立全局选型坐标与零侵入时间片基线，再深入官方空分并发与硬件拆卡，进而攻坚任意粒度软切分与下一代原生分配标准”**的递进逻辑，拆分为五篇层次清晰的实战专章，彻底打通云原生细粒度算力切分与动态编排闭环。

## 知识递进脉络

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 380, "nodeSpacing": 16, "rankSpacing": 24, "padding": 14}}}%%
flowchart LR
    P1["虚拟化全景与 Time-Slicing<br/>四层拦截栈 · 五大路线对比<br/>时间片轮转与重命名防呆"] ==> P2["CUDA MPS 空间并发篇<br/>Volta+ 硬件队列直通并发<br/>显存线程配额与 FAULT 红线"] ==> P3["MIG 硬件物理拆卡篇<br/>硅片全通路绝缘 · GI/CI 模型<br/>Mixed 混拆与 NVML 死锁排障"] ==> P4["HAMi 用户态软切卡篇<br/>LD_PRELOAD 劫持驱动 API<br/>通用卡 MB 级硬隔离与装箱"] ==> P5["Kubernetes DRA 编排篇<br/>v1.35 结构化参数四大原语<br/>CEL 过滤 · 同域对齐与共卡"]
```

五篇专章的核心技术覆盖范围与工程产出对照如下：

| 栏目文章 | 核心技术覆盖范围 | 关键工程实操与产出能力 |
| :--- | :--- | :--- |
| **[GPU虚拟化与共享方案介绍：分层拦截机理、五大技术路线对比与Time-Slicing实践](https://johng.cn/ai/thousand-gpu-cluster/gpu-virtualization-and-sharing-overview)** | 驱动调度、用户态劫持、内核态拦截、芯片级分区与`Hypervisor`虚拟化分层剖析，五大主流共享路线量化对比、物理卡形态约束（`SXM`对比`L4/L40S PCIe`），以及`Time-Slicing`轮转落地 | 建立算力、显存与故障爆炸半径选型标尺，掌握基于`GPU Operator`与`renameByDefault`防呆机制启用`Time-Slicing`开发调试池 |
| **[CUDA MPS方案介绍与切卡实践：Volta+空间并发原理、故障边界与Ubuntu 26.04落地](https://johng.cn/ai/thousand-gpu-cluster/cuda-mps-architecture-and-sharing-practice)** | `Time-Slicing`上下文切换瓶颈，`Pre-Volta`对比现代`Volta+ MPS`独立地址空间与硬件`WorkQueues`直通机理，自动显存/线程上限注入及同卡`FAULT`故障连坐红线 | 在`Ubuntu 26.04`推理节点落地`MPS`空间并发切卡，安全榨干同业务线多副本小模型在线推理吞吐 |
| **[MIG物理拆卡方案介绍与切卡实践：芯片级全通路隔离、Mixed混拆与NVML阻塞排障](https://johng.cn/ai/thousand-gpu-cluster/nvidia-mig-partitioning-and-troubleshooting-practice)** | `Sys Pipe`至`HBM`全通路物理隔离，`GI / CI`两级模型与主流旗舰卡规格档位，`single`对比`mixed`策略，以及`MIG`下`Kubelet`同步调用`nvmlInit()`死锁源码级排障 | 基于`custom-mig-parted-config`实现单机“部分卡非对称混拆 + 其余保留整卡”，并筑牢驱动基线根除整机`Pod`假死隐患 |
| **[HAMi软切卡方案介绍与实践：用户态CUDA驱动劫持原理、组件协同与Ubuntu 26.04落地](https://johng.cn/ai/thousand-gpu-cluster/hami-vgpu-principles-and-slicing-practice)** | 用户态对比内核态虚拟化工程取舍，`CNCF HAMi`四组件协同，`libvgpu.so`通过`LD_PRELOAD`劫持`198`个`CUDA Driver API`（`cuGetProcAddress_v2 / cuMemAlloc_v2`）实现显存硬拦截与视图伪装 | 在无硬件`MIG`的`L40S / L4 PCIe`与国产异构卡池落地`1 MiB`级显存硬隔离、百分比算力节流与双层`binpack / spread`调度 |
| **[Kubernetes DRA方案介绍与实践：结构化动态资源分配架构、CEL筛选与同域拓扑编排](https://johng.cn/ai/thousand-gpu-cluster/kubernetes-dra-architecture-and-practice)** | 传统`Device Plugin`瓶颈，`Kubernetes v1.35`稳定版`DRA`四大原语，以及切卡后`ResourceSlice`结构化上报、任务灵活申领到`reservedFor + CDI`多`Pod`共卡全流程 | 在`Ubuntu 26.04`部署`nvidia-dra-driver-gpu`，掌握`CEL`属性筛选、`matchAttribute`同`NUMA`对齐及多任务`Pod`基于共享`Claim`共占单卡 |

## 栏目文章

## 目录导航

- [23 | GPU虚拟化与共享方案介绍：分层拦截机理、五大技术路线对比与Time-Slicing实践](https://johng.cn/ai/thousand-gpu-cluster/gpu-virtualization-and-sharing-overview.md)：整卡独占分配在交互开发与轻量推理中极易造成算力空转，盲目混跑又面临显存抢占与故障连坐风险。拆解用户态、内核态、芯片级与虚机层虚拟化机理，对比五大共享路线与硬件约束，基于Ubuntu 26.04落地Time-Slicing切卡。
- [24 | CUDA MPS方案介绍与切卡实践：Volta+空间并发原理、故障边界与Ubuntu 26.04落地](https://johng.cn/ai/thousand-gpu-cluster/cuda-mps-architecture-and-sharing-practice.md)：时间片轮转在小模型多进程并发推理下频繁触发GPU上下文切换抖动，难以榨干流式多处理器空间算力。剖析Volta+代际CUDA MPS硬件队列直通并发机理、算力显存配额与故障传染红线，基于Ubuntu 26.04落地MPS切卡实践。
- [25 | MIG物理拆卡方案介绍与切卡实践：芯片级全通路隔离、Mixed混拆与NVML阻塞排障](https://johng.cn/ai/thousand-gpu-cluster/nvidia-mig-partitioning-and-troubleshooting-practice.md)：多租户生产推理若采用软件共享极易遭受显存带宽争抢与异常越界连坐，难以兑现严苛SLA承诺。拆解NVIDIA MIG硅片级全通路物理隔离与GI/CI模型，基于Ubuntu 26.04落地Mixed非对称混拆及NVML死锁阻塞排障。
- [26 | HAMi软切卡方案介绍与实践：用户态CUDA驱动劫持原理、组件协同与Ubuntu 26.04落地](https://johng.cn/ai/thousand-gpu-cluster/hami-vgpu-principles-and-slicing-practice.md)：海量L40S/L4通用PCIe加速卡与国产NPU缺乏硬件MIG拆卡能力，软共享又难以兼顾MB级显存硬隔离与系统内核安全。剖析CNCF HAMi四组件协同与LD_PRELOAD劫持CUDA驱动机理，基于Ubuntu 26.04落地软切卡。
- [27 | Kubernetes DRA方案介绍与实践：结构化动态资源分配架构、CEL筛选与同域拓扑编排](https://johng.cn/ai/thousand-gpu-cluster/kubernetes-dra-architecture-and-practice.md)：传统Device Plugin仅支持哑整数计数且选节点与选卡两阶段割裂，难以表达属性筛选、多Pod按需共卡与跨设备拓扑约束。解析Kubernetes v1.35 DRA四大原语、切卡资源上报与多Pod共卡流程并落地实战。
