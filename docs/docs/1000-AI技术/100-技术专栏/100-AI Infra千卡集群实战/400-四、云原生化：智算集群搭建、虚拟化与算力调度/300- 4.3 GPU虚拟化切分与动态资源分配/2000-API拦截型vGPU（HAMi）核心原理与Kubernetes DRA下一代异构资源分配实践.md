---
slug: "/ai/thousand-gpu-cluster/hami-vgpu-principles-and-k8s-dra-practice"
title: "24 | API拦截型vGPU（HAMi）核心原理与Kubernetes DRA下一代异构资源分配实践"
hide_title: true
keywords:
  - 千卡集群实战
  - Project HAMi
  - vGPU虚拟化
  - 用户态API劫持
  - LD_PRELOAD
  - libvgpu.so
  - CUDA Driver API
  - cuMemAlloc_v2
  - cuGetProcAddress
  - 显存硬隔离
  - Kubernetes DRA
  - 动态资源分配
  - ResourceClaimTemplate
  - DeviceClass
  - nvidia-dra-driver-gpu
  - Ubuntu 26.04 LTS
description: "通用PCIe加速卡不支持MIG硬件拆卡且传统整数型Device Plugin难以表达细粒度配额与拓扑约束。剖析HAMi用户态CUDA驱动拦截原理，基于Ubuntu 26.04落地HAMi软切卡与Kubernetes DRA动态分配。"
toc_max_heading_level: 3
last_update:
  date: "2026-12-02"
---

## 软件切卡诉求与HAMi架构

![用户态API拦截型vGPU与Kubernetes DRA动态资源分配全景：串联HAMi四组件架构与LD_PRELOAD驱动劫持机理、Ubuntu 26.04按MB级软切卡实战及Kubernetes v1.35原生DRA结构化分配演进](<assets/API拦截型vGPU（HAMi）核心原理与Kubernetes DRA下一代异构资源分配实践/image.webp>)

在上一篇落地官方`Time-Slicing`、`MPS`与`MIG`之后，细心的架构师很快会发现企业算力池中仍留有一块巨大的**“切卡盲区”**：

- 在弹性推理与开发工作台区域，我们部署了数十台插满`8`张`NVIDIA L40S (48GB)`或`L4 (24GB)`的风冷`PCIe`通用加速服务器（以及华为昇腾`910B / 310P`、寒武纪、沐曦、海光等国产异构节点），这些板卡**硬件上根本不支持`MIG`（硬件多实例`GPU`）物理拆卡**；
- 如果退而使用`Time-Slicing`，任何一个写坏循环的实验容器瞬间就能吃光`48GB`显存把同卡的其余`3`个线上服务挤到`OOM`（显存溢出）崩溃；如果改用`MPS`（`CUDA`多进程服务），单个容器算子越界触发硬件错误又会连坐重置整张卡，且无法按任意非对称比例（如容器`A`分`6,000 MiB`显存配`30%`算力、容器`B`分`18,000 MiB`显存配`50%`算力）灵活切分！

![广泛部署于弹性推理与开发调试池的八卡标准PCIe风冷GPU服务器内部结构：8张全高全长NVIDIA L40S标卡竖插于主板插槽，因硬件不支持MIG，亟需软件层vGPU方案实现显存硬隔离的多租户切分](<../../200-二、单机基石：算力芯片、主机拓扑与底层通信栈/100- 2.1 智算芯片架构与CUDA运行时/assets/主流智算加速卡谱系与硬件形态选型：GPU与NPU规格对比及SXM与PCIe差异/image-3.webp>)

如何在不触碰闭源内核驱动、不修改一行算法业务代码的前提下，为任何一张通用`GPU / NPU`（神经网络处理器）赋予`MB`级显存硬隔离与百分比算力节流能力？以`CNCF`孵化级开源项目**`HAMi`（`Heterogeneous AI Computing Virtualization Middleware`，原`k8s-vgpu-scheduler`）**为代表的**用户态`API`拦截型`vGPU`**给出了当前业界最成熟的生产答案。

### 用户态劫持对比内核态拦截的工程取舍

回顾[GPU驱动与CUDA运行时分层调用链](/ai/thousand-gpu-cluster/gpu-driver-and-cuda-runtime-principles)，`PyTorch`等上层框架要操纵物理显卡，必须自上而下穿越**用户态运行库（`libcudart.so`）→ 用户态驱动库（`libcuda.so.1`）→ 内核态系统调用（`ioctl`设备控制 / `mmap`内存映射）→ 内核驱动模块（`nvidia.ko`）**。软件虚拟化天然存在两个截然不同的拦截切面：

![AI应用从用户态CUDA库经libcuda.so与ioctl系统调用直达内核驱动模块及物理GPU硬件的分层执行栈](<../../../../800-基础架构/800-GPU虚拟化/100-vGPU/assets/1000-vGPU方案调研/image-15.webp>)

| 评估维度 | 内核态系统调用拦截（如商业`cGPU / qGPU`） | **用户态驱动`API`拦截（开源`CNCF HAMi`）** |
| :---: | :--- | :--- |
| **技术拦截点** | 在`Linux`内核插入私有驱动模块劫持`ioctl / mmap` | 通过`LD_PRELOAD`（`Linux`动态链接库预加载机制）在容器用户态空间前置替换`libcuda.so`入口 |
| **系统安全与稳定性** | **高风险**（内核模块`Bug`会直接引发整机`Kernel Panic`内核恐慌死机） | **极高安全**（纯用户态运行，异常仅限单容器退出，零宿主机崩溃风险） |
| **内核与驱动升级兼容** | 脆弱（随`Ubuntu`内核与`NVIDIA`驱动升级需反复逆向适配重编） | **极强**（依赖长期稳定的`CUDA Driver API`标准符号，免重启热升级） |
| **异构国产芯片扩展** | 绑定单一硬件生态，大多闭源锁定特定公有云底座 | **Apache 2.0开源，统一纳管`NVIDIA`及昇腾、寒武纪、海光、沐曦等十余种芯片** |
| **性能损耗水平** | 极低（约`2% ~ 5%`） | 低（大算子模型仅`3% ~ 8%`，极小算子高频发射场景约`10%`） |

对于自建千卡集群的平台研发团队而言，**绝不往`Ubuntu 26.04 LTS`生产内核里塞非官方闭源私有模块**是一条铁律，零内核侵入且支持多芯异构的`HAMi`因此成为通用切卡池的首选底座。

### HAMi四组件端到端协同架构

`HAMi`作为夹在`Kubernetes`编排面与底层硬件驱动之间的虚拟化中间件，由四个职责解耦的核心组件闭环协作：

![CNCF HAMi异构算力虚拟化中间件整体架构：串联Mutating Webhook准入改写、调度器扩展、多厂商Device Plugin设备插件与容器内HAMi-core运行时拦截层](<../../../../800-基础架构/800-GPU虚拟化/100-vGPU/assets/1000-vGPU方案调研/image-2.webp>)

1. **`hami-mutating-webhook`（准入拦截器）**：监听集群`Pod`创建请求，一旦发现容器声明了`nvidia.com/gpumem`或`gpucores`等细粒度资源，自动将`Pod`的调度器指向支持虚拟切片账本的调度扩展器，并预埋运行时挂载配置；
2. **`hami-scheduler`（细粒度拓扑与装箱调度扩展）**：突破原生调度器“只认整数卡数、看不见单卡剩余显存与算力百分比”的盲区，维护全集群每张物理卡的实时切片账本，在`Filter / Score`（调度过滤与打分）阶段支持**紧密装箱（`binpack`，优先填满单张碎卡留出整卡）**或**均匀打散（`spread`，优先分摊带宽争抢）**策略，并将选定的物理卡`UUID`写回`Pod Annotation`；
3. **`hami-device-plugin`（虚拟化设备插件）**：在每台切卡节点向`Kubelet`注册可超分的逻辑槽位（默认`deviceSplitCount: 10`，即单卡最多同时承载`10`个切分容器），并在容器启动时自动挂载核心拦截库**`libvgpu.so`**，同时注入`CUDA_DEVICE_MEMORY_LIMIT`与`CUDA_DEVICE_SM_LIMIT`配额环境变量；
4. **`HAMi-core`（`libvgpu.so`用户态沙盒引擎）**：嵌入容器进程空间执行毫秒级显存记账硬拦截与算子发射节流，同时虚拟化`NVML`（`NVIDIA`显卡管理库）查询接口。

## CUDA驱动拦截与隔离原理

许多初次接触`API`劫持的同学会问：“`PyTorch`内部动辄静态链接了`CUDA Runtime`（`libcudart.so`），如果业务镜像把`cudart`静态打死在二进制里，`LD_PRELOAD`岂不是拦截不到了？”

这正是`HAMi-core`设计最精妙的地方：**它拦截的根本不是上层易被静态链接绕过的`CUDA Runtime API`（`cudaMalloc`），而是所有容器都必须经由动态库调用宿主机驱动的唯一咽喉——`CUDA Driver API`（`libcuda.so.1`）与管理库`NVML`（`libnvidia-ml.so.1`）**！

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 450, "nodeSpacing": 16, "rankSpacing": 40, "padding": 14}}}%%
flowchart LR
    App["容器内 PyTorch / vLLM 进程<br/>调用 cudart 或底层算子库"] ==>|"LD_PRELOAD 优先加载"| Hook["HAMi-core (libvgpu.so)<br/>接管 198 个 CUDA Driver API 符号<br/>共享内存实时记账与令牌桶限流"]
    Hook ==>|"未超配额：放行调用"| Real["宿主机真实 libcuda.so.1<br/>下发内核 nvidia.ko 执行"]
    Hook -.->|"超出 gpumem 红线"| Deny["当场拦截返回 OOM 错误<br/>CUDA_ERROR_OUT_OF_MEMORY<br/>同卡其他容器毫发无损"]
```

深入`HAMi-core`源码可以发现，它在`198`个`CUDA Driver API`符号中重点对**四类核心控制点**实施了深度改写：

| 拦截控制维度 | 核心劫持的`CUDA Driver / NVML API` | 底层资源隔离与伪装实现机理 |
| :--- | :--- | :--- |
| **动态符号防逃逸** | **`cuGetProcAddress` / `cuGetProcAddress_v2`** | 自`CUDA 11.3+`起，`cudart`改用该函数动态查询底层驱动函数指针而非直接走`dlsym`（动态库符号解析函数）；劫持该入口才能确保后续所有显存与算子`API`无一漏网 |
| **显存硬限额守门** | **`cuMemAlloc_v2` / `cuMemAllocAsync` / `cuMemCreate`** | 分配前在容器专属共享内存账本累加字节数，一旦`已用 + 本次申请 > CUDA_DEVICE_MEMORY_LIMIT`，无需进内核当场拒绝并返回`OOM` |
| **容器内视图欺骗** | **`cuDeviceTotalMem_v2` / `cuMemGetInfo_v2` / `nvmlDeviceGetMemoryInfo`** | 将应用与容器内`nvidia-smi`看到的总显存直接篡改为配额值（如`8000 MiB`而非物理`48 GiB`），使`PyTorch / vLLM`显存池按虚拟容量精准初始化！ |
| **`SM`（流式多处理器）算力软节流** | **`cuLaunchKernel` / `cuLaunchCooperativeKernel`** | 采用时间窗口令牌桶监控算子发射速率与`GPU`硬件利用率；当容器瞬时算力超过`gpucores`（如`30%`）配额时，短暂微秒级休眠推迟后续`Kernel`下发 |

:::info 延伸阅读
关于`HAMi-core`完整覆盖的`15`大类共`198`个`CUDA Driver API`（含`20`个核心控制函数与`178`个透传函数）逐一清单，可查阅站内源码拆解文档[HAMi CUDA Driver API拦截详解](/ai/vgpu-hami-cuda-driver-api)与[HAMi vGPU介绍及原理分析](/ai/vgpu-hami)。
:::

## HAMi软切卡部署实战

在千卡生产集群中，**切记一条黄金共存铁律：同一台物理节点上，官方`nvidia-device-plugin`与`hami-device-plugin`绝对不能同时抢管同一批显卡**！标准做法是用节点标签将集群切分为两个清晰边界：主力八卡`SXM`（高速专用模组接口）训练池保留`GPU Operator`整卡（或`MIG`）管理，而需要细粒度软切卡的`PCIe`节点池（如`gpu-pcie-vgpu-01`）则关闭官方`Device Plugin`、挂上`gpu=on`标签交由`HAMi`专属接管。

### 划分vGPU专属节点并Helm部署HAMi

在`Ubuntu 26.04 LTS`（`Kubernetes v1.35`）管理节点按以下标准步骤隔离节点并部署`HAMi`（显式开启`binpack`装箱策略最大化留出整卡）：

```bash
# 1. 为目标 PCIe 切卡节点关闭 GPU Operator 默认 Device Plugin 驻留，并打上 HAMi 纳管标签 gpu=on
kubectl label node gpu-pcie-vgpu-01 \
  nvidia.com/gpu.deploy.device-plugin=false \
  gpu=on \
  --overwrite

# 2. 添加 Project HAMi 官方 Helm 仓库并部署至独立 hami-system 命名空间
helm repo add hami-charts https://project-hami.github.io/HAMi/
helm repo update

K8S_VER=$(kubectl version -o json | jq -r '.serverVersion.gitVersion' | sed 's/^v//')
helm upgrade --install hami hami-charts/hami \
  -n hami-system --create-namespace \
  --set scheduler.kubeScheduler.imageTag="v${K8S_VER}" \
  --set scheduler.defaultSchedulerPolicy.nodeSchedulerPolicy=binpack \
  --set scheduler.defaultSchedulerPolicy.gpuSchedulerPolicy=binpack \
  --set devicePlugin.deviceSplitCount=10 \
  --wait

# 3. 核验 Webhook、Scheduler Extender 与目标节点上的 vGPU Device Plugin 全部就绪
kubectl get pods -n hami-system -o wide
```

### 提交MB级显存与算力双限额容器并实测越界拦截

部署就绪后，我们向`gpu-pcie-vgpu-01`投递一个仅申请**`1`个虚拟卡槽、`6,000 MiB`显存硬上限与`30%`核心算力配额**的`PyTorch`容器，现场检验视图伪装与越界`OOM`保护效果：

```yaml
# pod-hami-vgpu-verify.yaml —— 申请 6000MiB 显存 + 30% SM 算力并实测容器内视图欺骗与超限硬拦截
apiVersion: v1
kind: Pod
metadata:
  name: hami-vgpu-demo
spec:
  nodeSelector:
    kubernetes.io/hostname: "gpu-pcie-vgpu-01"
  restartPolicy: Never
  containers:
    - name: pytorch-vgpu
      image: harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04-nydus
      command: ["bash", "-c"]
      args:
        - |
          echo "=== 1. 容器内 nvidia-smi 显存视图（已被伪装为 6000MiB） ==="
          nvidia-smi
          echo "=== 2. 尝试申请 4GB 合法显存与 7GB 越界显存测试 ==="
          python3 -c "
          import torch
          x = torch.empty((1024, 1024, 1024), dtype=torch.float32, device='cuda')
          print('4GB 显存分配成功！当前可见总显存(MiB):', torch.cuda.get_device_properties(0).total_memory // (1024*1024))
          try:
              y = torch.empty((1024, 1024, 1024), dtype=torch.float32, device='cuda')
          except RuntimeError as e:
              print('预期内触发 HAMi 硬限额拦截:', e)
          "
      resources:
        limits:
          nvidia.com/gpu: 1
          nvidia.com/gpumem: 6000
          nvidia.com/gpucores: 30
```

执行`kubectl apply -f pod-hami-vgpu-verify.yaml && kubectl logs -f hami-vgpu-demo`，可以看到哪怕物理卡是一张`48GB L40S`，容器内`nvidia-smi`与`torch.cuda.get_device_properties(0)`看到的显存总量也精准定格在**`6000 MiB`**；第一次分配`4 GB`瞬间成功，第二次试图再占`4 GB`越过`6,000 MiB`红线时，当场被`libvgpu.so`精准拦截抛出`CUDA out of memory`，而同卡上其他容器稳如泰山！

## DRA动态分配演进架构

尽管`Device Plugin`配合`HAMi`解决了通用加速卡的细粒度软切分难题，但站在整个`Kubernetes`异构硬件架构演进的高度审视，传统设备插件框架本身的抽象瓶颈仍未从根上打破。为此，`Kubernetes v1.35`已将新一代异构硬件编排标准——动态资源分配（`Dynamic Resource Allocation, DRA`，核心`API`组`resource.k8s.io/v1`）正式推入`GA`（正式通用可用）稳定版并默认启用，从底座重构异构算力的发现、筛选与拓扑绑定链路。

### 传统Device Plugin的三大结构性天花板

诞生于`2017`年的传统**`Device Plugin`（设备插件）接口规范**，原本只为“按整数计数分配独立显卡”设计。面对千卡智算集群的复杂异构拓扑，它正暴露出三道越来越难以修补的**结构性天花板**：

![传统Device Plugin整数计数模型与Kubernetes v1.35原生DRA结构化动态资源分配架构深度对比](<assets/API拦截型vGPU（HAMi）核心原理与Kubernetes DRA下一代异构资源分配实践/image-1.webp>)

1. **“哑整数”表达力匮乏**：`Device Plugin`只允许向`APIServer`上报诸如`nvidia.com/gpu: 8`的扁平整数计数器，用户无法用原生的`Kubernetes`语法声明“我要申请`2`张显存不低于`80GB`、计算能力`>= 9.0`的加速卡”；
2. **控制面选节点与单机选设备“两阶段割裂”**：中心调度器只看节点整数够不够就把`Pod`盲派下去，具体分哪几张物理卡完全推给单机`Kubelet`临时决定——遇到单机部分卡已碎化或跨异构设备耦合时，极易发生调度落地后才发现物理拓扑不满足而准入失败；
3. **复杂紧耦合超芯片与跨设备拓扑难以编排**：随着硬件形态演进至如`NVIDIA GH200 Grace Hopper`（`ARM CPU`与`H200 GPU`通过`900 GB/s NVLink-C2C`芯片间高速直连总线紧耦合）以及“要求所分配的`GPU`与`400G RDMA`网卡必须位于同一颗`PCIe Root Complex`（`PCIe`根复合体，即同一处理器直连总线域）下”的联合约束，各自独立运行的`GPU Device Plugin`与`RDMA Device Plugin`根本无法在中心调度器内做跨设备联合求解！

![需要跨设备精细属性表达与一致性拓扑编排的新一代异构硬件代表NVIDIA GH200 Grace Hopper超级芯片模组实物：左侧72核Grace CPU与右侧Hopper HBM3e GPU通过片间高速总线紧耦合集成在同一基板上](<assets/API拦截型vGPU（HAMi）核心原理与Kubernetes DRA下一代异构资源分配实践/image-2.webp>)

### 类比存储PVC看懂DRA四大核心对象

为了彻底终结这套修修补补的整数插件模型，`DRA`引入了**结构化参数（`Structured Parameters`）**设计：由各节点驱动将每张物理卡的详尽属性实时上报控制面，`kube-scheduler`在中心调度阶段即可一次性完成选节点与锁卡决策，随后交由`Kubelet`和`CDI`（容器设备接口）完成零钩子透明挂载。把`DRA`与大家早已熟知的`Kubernetes`持久化存储（`StorageClass + PV + PVC`）对比，即可在`1`分钟内通透其精髓：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 450, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14}}}%%
flowchart LR
    Slice["① ResourceSlice（硬件底牌）<br/>节点 DRA 驱动自动上报每张卡的<br/>显存、架构、UUID 与 PCIe/NUMA 属性"] ==> Sched["② K8s v1.35 原生调度器<br/>在中心端直接按 CEL 表达式与<br/>matchAttribute 联合选节点并锁卡"]
    Class["DeviceClass（设备类别）<br/>如 gpu.nvidia.com"] --> Claim["ResourceClaim / Template<br/>业务按属性与拓扑声明算力诉求"]
    Claim ==> Sched ==> CDI["③ 节点 CDI 透明注入<br/>Kubelet 通知驱动生成 CDI 清单<br/>containerd 2.x 零钩子挂载设备"]
```

| `DRA`核心对象（`resource.k8s.io/v1`） | 类比存储概念 | 持有角色与核心工程职责 |
| :--- | :---: | :--- |
| **`ResourceSlice`** | `PersistentVolume (PV)` | 由各节点`DRA Kubelet Plugin`自动扫描创建，将每张物理卡的型号、显存容量、`PCIe Root`、`NUMA`（非统一内存访问架构）归属等全量结构化属性实时公布至控制面 |
| **`DeviceClass`** | `StorageClass (SC)` | 由管理员或驱动预置（如`gpu.nvidia.com`），定义某类加速硬件的驱动归属与全局默认筛选条件 |
| **`ResourceClaim`** | `PersistentVolumeClaim (PVC)` | 描述一次具体的硬件申请单，支持**跨多个容器甚至跨多个协作`Pod`共享同一份已分配的`GPU`上下文**，生命周期独立可控 |
| **`ResourceClaimTemplate`** | `StatefulSet VolumeClaimTemplates` | 面向多副本`Deployment / Job`的声明模板，为每个新建`Pod`自动派生并随`Pod`销毁自动回收专属`ResourceClaim` |

### Device Plugin、HAMi与DRA能力边界及选型定位

在当前千卡智算中心的演进窗口期，**传统`Device Plugin`、开源`HAMi`与原生`Kubernetes DRA`**并非非此即彼的替代关系，而是各自镇守着清晰的能力边界与工程角色：

| 评估维度 | 传统`Device Plugin` | `HAMi`（`API`拦截`vGPU`） | **`Kubernetes DRA (v1)`** |
| :---: | :---: | :---: | :---: |
| **调度中心可见性** | 仅节点级整数计数 | 扩展器可见显存与算力切片 | **原生调度器直读每张卡全维属性与拓扑** |
| **细粒度筛选语法** | 仅靠粗粒度节点`Label` | 注解指定型号与显存数值 | **原生`CEL`（通用表达式语言）动态过滤任意硬件指标** |
| **跨设备拓扑对齐** | 依赖单机`Kubelet`事后补救 | 仅限`GPU`内部评分 | **中心调度阶段强制`matchAttribute`跨设备同域** |
| **`MB`级任意软切卡** | 不支持 | **原生核心强项（全卡型通用）** | 依赖厂商驱动支持（支持动态`MIG`、`MPS`与分时） |
| **生产落地定位** | 常规整卡静态分配基线 | **当前通用`PCIe`与国产卡软切分主力** | **下一代统一异构算力、动态`MIG`与多域拓扑标准** |

落实到千卡集群的分池架构规划上，推荐按业务特征分域共存、平滑演进：
- **主力整卡训练与硬件`MIG`池**：继续以成熟稳定的`GPU Operator`（传统`Device Plugin`）承载存量基线，同时在新增节点池中逐步引入`DRA`实现更细粒度的属性筛选与跨设备同域对齐；
- **通用`PCIe`与国产`NPU`软切卡池**：以`HAMi`作为`MB`级显存硬隔离与算力节流的主力底座，填补无硬件`MIG`能力板卡的细粒度共享空白；
- **新一代异构超芯片与跨设备强拓扑池**：直接启用`Kubernetes v1.35 DRA`（`resource.k8s.io/v1`），通过`CEL`表达式与`matchAttribute`把“显存规格校验 + `GPU / NUMA / PCIe`同域约束”一次性前移到中心调度阶段解决。

## DRA驱动部署与拓扑分配实战

得益于我们在前序章节构建的**`Ubuntu 26.04 LTS` + `Kubernetes v1.35.0`（核心`DRA v1 API`已默认激活）+ `containerd 2.x`（已开启`enable_cdi = true`，即容器设备接口`CDI`标准）**现代化底座，现在无需改动任何控制面启动参数，即可直接部署官方`NVIDIA DRA Driver`（`nvidia-dra-driver-gpu`）体验下一代声明式硬件编排！

### 在Ubuntu 26.04集群部署NVIDIA DRA Driver

同样遵循设备管理互斥原则，我们挑选一台预装好`R595`驱动的八卡节点`gpu-node-dra-01`，关闭其传统`Device Plugin`后通过`Helm`安装`nvidia-dra-driver-gpu`：

```bash
# 1. 为 DRA 演进节点关闭旧版 Device Plugin，并打上专属纳管标签
kubectl label node gpu-node-dra-01 \
  nvidia.com/gpu.deploy.device-plugin=false \
  ai.infra/dra-gpu=enabled \
  --overwrite

# 2. 通过 NVIDIA NGC 官方仓库安装 nvidia-dra-driver-gpu（复用 Ubuntu 26.04 宿主机预装驱动根目录 /）
helm upgrade --install nvidia-dra-driver-gpu nvidia/nvidia-dra-driver-gpu \
  --version="25.12.0" \
  --namespace nvidia-dra-driver-gpu \
  --create-namespace \
  --set nvidiaDriverRoot=/ \
  --set resources.gpus.enabled=true \
  --set kubeletPlugin.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].key="ai.infra/dra-gpu" \
  --set kubeletPlugin.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].operator="In" \
  --set kubeletPlugin.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].values[0]="enabled" \
  --wait

# 3. 核验集群已自动注册 DeviceClass，且节点已上报包含每张 GPU 详细硬件属性的 ResourceSlice！
kubectl get deviceclass
kubectl get resourceslice -o wide
```

执行`kubectl describe resourceslice`抽查该节点上报的切片对象，你会惊喜地看到`gpu-0`至`gpu-7`每一张物理卡的精确显存容量、架构代号、`UUID`、`resource.kubernetes.io/numaNode`与`resource.kubernetes.io/pcieRoot`全部清清楚楚地呈现在`Kubernetes`原生控制面眼前！

### 基于CEL属性表达式与拓扑约束分配多卡实战

下面我们编写一份展现`DRA v1`核心威力的生产级清单`dra-topology-aligned-pod.yaml`：
- 利用**`CEL`（通用表达式语言）选择器**精确声明：所选的`2`张`GPU`单卡物理显存必须**大于等于`80 GiB`**；
- 利用**`constraints[].matchAttribute`跨请求拓扑硬约束**强制要求：分配给该任务的这`2`张`GPU`必须严格归属于**同一个`NUMA`节点（`resource.kubernetes.io/numaNode`）**，在中心调度落槌那一刻就彻底杜绝跨`CPU Socket`绕路！

```yaml
# dra-topology-aligned-pod.yaml —— 基于 K8s v1.35 DRA (resource.k8s.io/v1) 按显存属性与同 NUMA 硬约束分配双卡
apiVersion: resource.k8s.io/v1
kind: ResourceClaimTemplate
metadata:
  name: dual-80g-same-numa-template
  namespace: default
spec:
  spec:
    devices:
      requests:
        - name: gpu-pair
          exactly:
            deviceClassName: gpu.nvidia.com
            count: 2
            selectors:
              - cel:
                  expression: "device.capacity['gpu.nvidia.com'].memory.compareTo(quantity('80Gi')) >= 0"
      constraints:
        - requests: ["gpu-pair"]
          matchAttribute: resource.kubernetes.io/numaNode
---
apiVersion: v1
kind: Pod
metadata:
  name: dra-aligned-trainer
  namespace: default
spec:
  restartPolicy: Never
  resourceClaims:
    - name: aligned-gpus
      resourceClaimTemplateName: dual-80g-same-numa-template
  containers:
    - name: trainer
      image: nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04
      command: ["bash", "-c", "nvidia-smi -L && nvidia-smi topo -m"]
      resources:
        claims:
          - name: aligned-gpus
```

提交该清单并核验控制面分配详情与容器内拓扑视图：

```bash
# 提交 DRA 资源申领模板与验证 Pod，查看中心调度器直接锁定的具体物理卡号与同域拓扑结果
kubectl apply -f dra-topology-aligned-pod.yaml
kubectl get resourceclaim -o wide
kubectl logs dra-aligned-trainer
```

在输出中，`ResourceClaim`状态瞬间变为`allocated,reserved`，容器内打印的`nvidia-smi topo -m`证明拿到的两张`80GB+`显卡（如`GPU 0`与`GPU 1`）百分之百落在同一个`NUMA`域内，全程通过`containerd 2.x CDI`干净注入！

## 总结

突破传统“一卡一容器”与固定硬件档位枷锁，构建面向多样化负载的现代异构算力分配层，需要把握当下成熟生产力与下一代架构标准的平滑衔接：

1. **通用卡池靠`HAMi`用户态驱动劫持实现安全软切分**：避开侵入宿主机内核的私有驱动路线，利用`LD_PRELOAD`加载`libvgpu.so`精准卡住`cuGetProcAddress_v2`、`cuMemAlloc_v2`与`cuLaunchKernel`等底层`CUDA Driver API`，在不依赖硬件`MIG`的`L40S / L4 PCIe`服务器与国产`NPU`上落地`MB`级显存硬隔离、视图伪装与`binpack`紧密装箱。
2. **用`Kubernetes v1.35 DRA`打破整数插件天花板**：告别“盲盒式整数计数 + 两阶段割裂选卡”的历史局限，借助已正式`GA`的`resource.k8s.io/v1`（`ResourceSlice / DeviceClass / ResourceClaimTemplate`），让中心调度器直接读懂每张物理卡的容量属性与`PCIe / NUMA`拓扑边界。
3. **坚持分池治理与互斥纳管原则**：生产落地中严禁同一台节点混开多套`GPU`设备管理插件，通过节点标签清晰切分主力整卡池、`MIG`硬切分池、`HAMi`软切分池与`DRA`新一代编排池，让每一分硬件投资都在最契合的隔离模型下释放算力。

## 参考资料

- [CNCF Project HAMi Official Documentation & Architecture Guide](https://project-hami.io/docs/)
- [Project HAMi-core: User-Space CUDA Driver API Interception Source Repository](https://github.com/Project-HAMi/HAMi-core)
- [Kubernetes Official Documentation: Dynamic Resource Allocation (DRA resource.k8s.io/v1)](https://kubernetes.io/docs/concepts/scheduling-eviction/dynamic-resource-allocation/)
- [Kubernetes SIGs: NVIDIA DRA Driver for GPUs (dra-driver-nvidia)](https://github.com/kubernetes-sigs/dra-driver-nvidia)
