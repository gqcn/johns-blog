---
title: "26 | HAMi软切卡原理与实践：CUDA驱动劫持、四组件协同与MB级切卡落地"
url: "https://johng.cn/ai/thousand-gpu-cluster/hami-vgpu-principles-and-slicing-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/hami-vgpu-principles-and-slicing-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.3 GPU虚拟化切分与动态资源分配"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-11"
description: "海量L40S/L4通用PCIe加速卡与国产NPU缺乏硬件MIG拆卡能力，软共享又难以兼顾MB级显存硬隔离与系统内核安全。剖析CNCF HAMi四组件协同与LD_PRELOAD劫持CUDA驱动机理，基于Ubuntu 26.04落地软切卡。"
keywords: ["千卡集群实战", "Project HAMi", "vGPU软切卡", "用户态API劫持", "LD_PRELOAD", "libvgpu.so", "CUDA Driver API", "cuGetProcAddress", "cuMemAlloc_v2", "显存硬隔离", "显存视图伪装", "算力令牌桶节流", "Binpack紧密装箱", "异构NPU虚拟化", "hami-scheduler", "Ubuntu 26.04 LTS"]
---

# 26 | HAMi软切卡原理与实践：CUDA驱动劫持、四组件协同与MB级切卡落地

## PCIe与国产卡盲区：为何选择HAMi

![通用L40S与L4 PCIe加速卡及国产异构NPU无硬件MIG切卡盲区、官方软共享局限与内核态私有模块对比CNCF HAMi用户态驱动拦截五维选型评估](https://johng.cn/assets/images/image-626b2d84035d322c8b3a394bca57fe57.webp)

落地官方`Time-Slicing`、`CUDA MPS`与硬件`MIG`之后，审视整座千卡智算中心的硬件资产台账，很快会发现一块巨大的**“多租户切卡盲区”**：

- 在弹性推理与交互式开发工作台区域，集群通常部署了数十台插满`8`张`NVIDIA L40S (48GB)`或`L4 (24GB)`的标准风冷`PCIe`服务器（以及华为昇腾`910B / 310P`、寒武纪`MLU`、沐曦、海光`DCU`等国产异构节点），这些通用加速卡**硅片上根本没有硬件`MIG`分区控制器**；
- 若退回使用`Time-Slicing`，任何一个实验容器发生显存泄漏就会瞬间吃光`48 GB`显存，把同卡其余`3`个正常服务挤到`OOM`（显存溢出）崩溃；若改用`CUDA MPS`，单容器算子非法访存又会触发全卡`FAULT`重置连坐，且无法按任意非对称配额（例如容器`A`划拨`6,000 MiB`显存配`30%`算力、容器`B`划拨`18,000 MiB`显存配`50%`算力）精细切分！

![广泛部署于弹性推理与开发调试池的八卡标准PCIe风冷GPU服务器内部结构：8张全高全长NVIDIA L40S标卡竖插于主板插槽，因硬件不支持MIG，亟需软件层vGPU方案实现显存硬隔离的多租户切分](https://johng.cn/assets/images/image-3-d49bbd73a1054c35056d6f79cf40c37a.webp)

如何在不触碰闭源内核驱动、不修改算法业务代码的前提下，赋予任意一张通用`GPU / NPU`（神经网络处理器）**`1 MiB`级显存硬隔离与`1%`级算力动态节流能力**？对比软件虚拟化的两条技术路线，`CNCF`孵化级开源项目**`HAMi`（`Heterogeneous AI Computing Virtualization Middleware`）**所代表的用户态驱动拦截方案与内核态拦截方案在安全边界、升级维护及异构适配上的核心对比如下：

| 评估维度 | 内核态系统调用拦截（商业`cGPU / qGPU`） | **用户态驱动`API`拦截（开源`CNCF HAMi`）** |
| :---: | :--- | :--- |
| **技术拦截切面** | 在宿主机`Linux`内核加载私有驱动模块劫持`ioctl / mmap` | 通过`LD_PRELOAD`（动态链接库预加载机制）在容器用户态前置接管`libcuda.so`入口 |
| **宿主机系统安全** | **高风险**（私有内核模块`Bug`可能引发整机`Kernel Panic`死机） | **较高**（纯用户空间沙盒运行，异常仅限单容器退出，避免宿主机内核崩溃风险） |
| **内核与驱动升级** | 脆弱（随`Ubuntu`内核与`NVIDIA`驱动升级需反复逆向重编适配） | **较好**（绑定向后兼容的`CUDA Driver API`标准符号，支持组件级热升级） |
| **异构国产芯片支持** | 闭源锁定单一云厂商底座 | **Apache 2.0开源，统一纳管`NVIDIA`及昇腾、寒武纪、海光、沐曦等十余种芯片** |
| **运行性能损耗** | 较低（约`2% ~ 5%`） | 低（常规大模型算子仅`3% ~ 8%`，极碎高频小算子场景约`10%`） |

对于自建智算集群研发团队而言，**尽量避免向`Ubuntu 26.04 LTS`生产内核注入非官方闭源私有模块**是保障宿主机稳定性的常见工程共识；在通用`PCIe`与国产异构切卡池场景中，`HAMi`也因此成为社区中广泛采用的开源虚拟化方案之一。

## HAMi四组件协同架构与全链路流程

![HAMi准入Webhook、单卡切片账本调度器、虚拟设备挂载插件与容器内libvgpu.so沙盒四组件协同流水线及Binpack对比Spread策略与监控闭环](https://johng.cn/assets/images/image-1-d385377632ccc352cea866778ed80f7e.webp)

`HAMi`作为衔接`Kubernetes`控制面与节点底层硬件驱动的虚拟化中间件，由四个职责正交的核心组件闭环协作：

![CNCF HAMi异构算力虚拟化中间件整体架构：串联Mutating Webhook准入改写、调度器扩展、多厂商Device Plugin设备插件与容器内HAMi-core运行时拦截层](https://johng.cn/assets/images/image-2-c064b42fbb8a466af7c234e0c72828af.webp)

1. **`hami-mutating-webhook`（准入变更拦截器）**：监听集群`Pod`创建请求，一旦识别到容器声明了`nvidia.com/gpumem`、`gpucores`等细粒度虚拟资源，自动将该`Pod`导向具备切片账本感知能力的调度器，并注入后续设备挂载所需的预设配置。
2. **`hami-scheduler`（细粒度切片账本与拓扑调度器）**：突破原生`kube-scheduler`“只看整数卡数、看不见每张物理卡剩余多少兆显存与算力百分比”的盲区，实时维护全集群每张物理卡的切片分配账本；支持在节点级与单卡级分别执行**紧密装箱（`binpack`，优先切满同一张碎卡以留出干净整卡）**或**均匀打散（`spread`，优先错开物理卡分摊`HBM`带宽压力）**，并将选定的物理卡`UUID`精准写入`Pod Annotation`。
3. **`hami-device-plugin`（虚拟设备注册与挂载插件）**：在每台切卡节点向`Kubelet`注册可超分的逻辑虚拟槽位（默认`deviceSplitCount: 10`，即单张物理卡最多同时承载`10`个切分容器）；容器拉起时读取`Pod Annotation`锁定的目标物理卡，自动将核心拦截库**`libvgpu.so`**挂载进容器并写入`/etc/ld.so.preload`，同时下发`CUDA_DEVICE_MEMORY_LIMIT`与`CUDA_DEVICE_SM_LIMIT`环境变量（配套内置的`vGPUmonitor`同步采集每个切分容器的真实显存与算力指标暴露给`Prometheus`）。
4. **`HAMi-core`（`libvgpu.so`容器内沙盒引擎）**：驻留于业务进程用户态空间，对每一次显存分配与算子下发执行毫秒级记账守门，并伪装容器内`nvidia-smi`视图。

## HAMi-core：劫持Driver API而非Runtime

![HAMi-core拦截libcuda.so.1驱动动态库入口防止静态cudart绕过、接管198个CUDA驱动符号构建动态函数表、显存守门、视图欺骗与令牌桶节流四大支柱](https://johng.cn/assets/images/image-2-f7871a3c9fa43bc33db9c035bcf4c5e0.webp)

初次审视用户态劫持方案时，一个最关键的底层追问是：“`PyTorch`或推理引擎常常把`CUDA Runtime`（`libcudart`）静态编译进二进制产物里；如果业务镜像不走动态库`libcudart.so`，`LD_PRELOAD`岂不是彻底失效被绕过了？”

这正是`HAMi-core`架构的关键设计：**它并未拦截上层易被静态打包绕过的`CUDA Runtime API`（如`cudaMalloc`），而是直接拦截容器访问宿主机内核驱动必经的用户态驱动动态库入口——`CUDA Driver API`（`libcuda.so.1`）与管理库`NVML`（`libnvidia-ml.so.1`）**。

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 450, "nodeSpacing": 16, "rankSpacing": 36, "padding": 14}}}%%
flowchart LR
    App["容器内 PyTorch / vLLM 进程<br/>无论静态或动态链接 cudart"] ==>|"统一调用驱动动态库入口<br/>libvgpu.so 优先接管"| Hook["HAMi-core (libvgpu.so)<br/>覆盖 198 个 CUDA Driver API 符号<br/>共享内存实时记账 · 令牌桶算力限流"]
    Hook ==>|"配额内：透传真实指针"| Real["宿主机 libcuda.so.1<br/>经 ioctl 下发 nvidia.ko 执行"]
    Hook -.->|"超出 gpumem 硬红线"| Deny["用户态当场拦截返回错误<br/>CUDA_ERROR_OUT_OF_MEMORY<br/>同卡邻居容器零感知零波及"]
```

深入`HAMi-core`源码可见，它在完整接管的`198`个`CUDA Driver API`符号中，重点围绕**四大控制支柱**构筑了细粒度的软隔离机制：

| 核心控制支柱 | 重点劫持的`CUDA Driver / NVML`函数 | 底层虚拟化隔离与视图伪装机理 |
| :--- | :--- | :--- |
| **动态函数表防逃逸** | **`cuGetProcAddress` / `cuGetProcAddress_v2`** | 自`CUDA 11.3+`起，上层`cudart`改用该接口在运行期动态查询底层驱动函数地址而非传统`dlsym`；率先接管该入口并将返回指针替换为`HAMi`包装函数，才能覆盖后续动态查询调用的底层`API` |
| **显存硬限额守门员** | **`cuMemAlloc_v2` / `cuMemAllocAsync` / `cuMemCreate`** | 涵盖常规分配、流异步分配与虚拟内存映射（如`vLLM`分页缓存底层调用）；分配前在容器专属共享内存账本校验`已用 + 本次申请 <= LIMIT`，超限无需进内核当场返回`OOM` |
| **容器内显存视图欺骗** | **`cuDeviceTotalMem_v2` / `cuMemGetInfo_v2` / `nvmlDeviceGetMemoryInfo`** | 将框架与容器内`nvidia-smi`查询到的设备总显存直接改写为申请配额（如将物理`48 GiB`伪装成`6000 MiB`），令`PyTorch`缓存分配器与`vLLM`显存池按虚拟容量精准初始化，避免一启动就按整卡预占报错！ |
| **`SM`算力动态软节流** | **`cuLaunchKernel` / `cuLaunchCooperativeKernel`** | 基于滑动时间窗口令牌桶联合监控算子发射速率与`NVML`实时硬件利用率；当容器瞬时算力冲破`gpucores`（如`30%`）配额时，注入微秒级休眠平滑推迟后续`Kernel`入队 |

:::info 延伸阅读
关于`HAMi-core`覆盖的`15`大模块共`198`个`CUDA Driver API`（含`20`个核心配额控制函数与`178`个安全透传函数）完整源码拆解，可查阅站内专题文档[HAMi CUDA Driver API拦截详解](https://johng.cn/ai/vgpu-hami-cuda-driver-api)与[HAMi vGPU介绍及原理分析](https://johng.cn/ai/vgpu-hami)。
:::

## 基于Ubuntu 26.04部署HAMi与MB级切卡实践

![双设备插件分池互斥标签隔离、Helm对齐Kubernetes v1.35部署HAMi及48GB L40S节点申请6000MiB显存视图伪装与PyTorch越界OOM硬拦截实测](https://johng.cn/assets/images/image-3-9bb390f4a04e99e7d87dd033f932e541.webp)

在千卡生产集群引入`HAMi`时，必须遵守**设备插件互斥原则**：**同一台物理计算节点上，应禁止官方`nvidia-device-plugin`与`hami-device-plugin`同时纳管同一批显卡**，以避免资源重复上报与分配冲突。常见的生产做法是通过节点标签清晰切分资源池边界：整卡训练的八卡`SXM`节点池与硬件`MIG`节点池保留`GPU Operator`原生插件管理；需要细粒度软切分的通用`PCIe`节点池（如`gpu-pcie-vgpu-01`）则显式关闭官方`Device Plugin`，打上`gpu=on`标签交由`HAMi`统一接管。

### 隔离PCIe切卡节点池并通过Helm部署HAMi

在`Ubuntu 26.04 LTS`（`Kubernetes v1.35`）管理节点执行以下标准步骤，隔离目标节点并启用`binpack`紧密装箱策略安装`HAMi`：

```bash
# 1. 为目标 PCIe 软切卡节点关闭 GPU Operator 默认 Device Plugin 驻留，并打上 HAMi 纳管标签 gpu=on
kubectl label node gpu-pcie-vgpu-01 \
  nvidia.com/gpu.deploy.device-plugin=false \
  gpu=on \
  --overwrite

# 2. 添加 Project HAMi 官方 Helm 仓库并部署至独立 hami-system 命名空间（对齐集群 K8s 版本）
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

# 3. 核验 MutatingWebhook、Scheduler 与目标节点上的 vgpu-device-plugin 全部 Running 就绪
kubectl get pods -n hami-system -o wide
```

部署完成后，业务`Pod`即可通过标准`resources.limits`与`annotations`精细声明软切卡诉求，常用生产参数速查如下：

| 配置位置与键名 | 示例填写值 | 参数语义与生产用途 |
| :--- | :---: | :--- |
| `limits: nvidia.com/gpu` | `1` | 申请挂载的虚拟`vGPU`卡槽数量（填`1`即切分`1`张物理卡上的`1`个虚拟实例） |
| `limits: nvidia.com/gpumem` | `6000` | 按指定容量硬性限制单虚拟卡显存上限（单位`MiB`，支持任意正整数细粒度指定） |
| `limits: nvidia.com/gpumem-percentage` | `25` | 按物理卡总显存百分比分配硬上限（`1 ~ 100`，与`gpumem`二选一） |
| `limits: nvidia.com/gpucores` | `30` | 限制单虚拟卡可使用的`SM`核心算力上限百分比（`1 ~ 100`） |
| `annotations: nvidia.com/use-gputype` | `"NVIDIA-L40S"` | 在混插多种`PCIe`卡型的资源池中定向指定匹配的物理显卡型号（反之可用`nouse-gputype`排除） |
| `annotations: hami.io/gpu-scheduler-policy` | `"spread"`或`"binpack"` | 按`Pod`粒度动态覆盖单卡排布策略：交互开发用`binpack`紧塞留整卡，在线推理用`spread`错开物理卡保带宽 |

### 提交MB级双限额容器实测视图伪装与越界硬拦截

下面向`gpu-pcie-vgpu-01`（物理插装`48GB L40S`显卡）投递一个仅申请**`6,000 MiB`显存硬上限与`30%`核心算力**的`PyTorch`验证容器，现场测试容器内显存欺骗与越界`OOM`保护效果：

```yaml
# pod-hami-vgpu-verify.yaml —— 申请 6000MiB 显存 + 30% SM 算力，实测视图伪装与越界当场硬拦截
apiVersion: v1
kind: Pod
metadata:
  name: hami-vgpu-demo
  annotations:
    hami.io/gpu-scheduler-policy: "binpack"
spec:
  nodeSelector:
    kubernetes.io/hostname: "gpu-pcie-vgpu-01"
  restartPolicy: Never
  containers:
    - name: pytorch-vgpu
      image: nvcr.io/nvidia/pytorch:25.03-py3
      command: ["bash", "-c"]
      args:
        - |
          echo "=== 1. 容器内 nvidia-smi 显存视图（48GB 物理卡已被精准伪装为 6000MiB） ==="
          nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv
          echo "=== 2. 先合法分配 4GiB 张量，再尝试叠加 4GiB 触发越界拦截测试 ==="
          python3 -c "
          import torch
          total_mb = torch.cuda.get_device_properties(0).total_memory // (1024 * 1024)
          print(f'PyTorch 探测到的设备总显存: {total_mb} MiB')
          x = torch.empty((1024, 1024, 1024), dtype=torch.float32, device='cuda')
          print('第一次分配 4GiB 显存成功！')
          try:
              y = torch.empty((1024, 1024, 1024), dtype=torch.float32, device='cuda')
          except RuntimeError as e:
              print('预期内触发 libvgpu.so 驱动入口硬拦截:', e)
          "
      resources:
        limits:
          nvidia.com/gpu: 1
          nvidia.com/gpumem: 6000
          nvidia.com/gpucores: 30
```

执行`kubectl apply -f pod-hami-vgpu-verify.yaml && kubectl logs -f hami-vgpu-demo`，终端日志将清晰印证三大预期结果：
1. **容器内视图完全透明自洽**：尽管底层是一张`48 GB`的`NVIDIA L40S`，容器内`nvidia-smi`与`torch.cuda.get_device_properties(0)`读到的总显存均精准定格在**`6000 MiB`**；
2. **正常分配零侵入放行**：首次申请`4 GiB`张量毫秒级通过；
3. **越界分配当场硬拦截**：第二次试图再占`4 GiB`冲破`6,000 MiB`红线时，尚未进入内核便被`libvgpu.so`当场拒绝并抛出`CUDA out of memory`，同卡共享的其余业务容器丝毫不受波及！

## 总结

在不支持硬件`MIG`的加速卡细粒度池化场景下，`CNCF HAMi`提供了一种纯用户态的开源实现方案，生产落地中需重点关注以下三项要点：

1. **采用用户态拦截路线保障宿主机稳定**：避开侵入`Linux`内核的私有闭源模块，通过`LD_PRELOAD`加载`libvgpu.so`精准拦截`cuGetProcAddress_v2`、`cuMemAlloc_v2`与`cuLaunchKernel`等`CUDA Driver API`入口，在`L40S / L4 PCIe`与国产`NPU`上实现`MB`级显存硬隔离与视图伪装。
2. **善用调度扩展器的双层装箱与打散能力**：利用`hami-scheduler`维护的单卡剩余显存/算力实时账本，为开发调试配置`binpack`紧塞碎卡留出整卡，为在线切卡推理配置`spread`错开物理卡保障显存带宽。
3. **严格执行设备插件分池互斥纳管**：在启用`HAMi`的节点池上显式设置`nvidia.com/gpu.deploy.device-plugin=false`，避免双设备插件争抢注册引发资源账本混乱。

## 参考资料

- [CNCF Project HAMi Official Documentation & User Guide](https://project-hami.io/docs/)
- [Project HAMi-core: User-Space CUDA Driver API Interception Source Code](https://github.com/Project-HAMi/HAMi-core)
- [CNCF Blog: How HAMi Enables Heterogeneous AI GPU Sharing in Kubernetes](https://www.cncf.io/projects/hami/)
