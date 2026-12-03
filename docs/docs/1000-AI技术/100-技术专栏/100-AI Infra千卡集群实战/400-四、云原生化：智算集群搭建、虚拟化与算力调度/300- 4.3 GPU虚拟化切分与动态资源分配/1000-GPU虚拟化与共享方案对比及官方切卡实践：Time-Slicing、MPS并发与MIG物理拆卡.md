---
slug: "/ai/thousand-gpu-cluster/gpu-virtualization-time-slicing-mps-and-mig-practice"
title: "23 | GPU虚拟化与共享方案对比及官方切卡实践：Time-Slicing、MPS并发与MIG物理拆卡"
hide_title: true
keywords:
  - 千卡集群实战
  - GPU虚拟化
  - GPU共享方案
  - Time-Slicing
  - 时间片轮转
  - CUDA MPS
  - Multi-Process Service
  - NVIDIA MIG
  - Multi-Instance GPU
  - GPU Operator切卡
  - mig-parted
  - 显存隔离
  - 故障隔离
  - GetPreferredAllocation
  - nvml阻塞排查
  - Ubuntu 26.04 LTS
description: "开发调试与轻量推理若按整卡独占分配极易造成显存算力空转，而盲目复用又面临越界崩溃与干扰风险。横向对比主流虚拟化技术路线，基于Ubuntu 26.04落地Time-Slicing、MPS与MIG物理拆卡操作及阻塞排障。"
toc_max_heading_level: 3
last_update:
  date: "2026-12-02"
---

## 细粒度分卡诉求与选型坐标

![GPU虚拟化与官方切卡实践全景：涵盖五类主流GPU并发共享方案对比、Time-Slicing与CUDA MPS软件复用、MIG硬件物理拆卡及Ubuntu 26.04声明式切换与NVML阻塞排障](<assets/GPU虚拟化与共享方案对比及官方切卡实践：Time-Slicing、MPS并发与MIG物理拆卡/image.webp>)

在千卡智算中心的业务版图中，百亿至千亿参数预训练和`70B+`主力模型推理固然以“八卡整机”为单位全速吞吐，但外围始终伴随着海量**低算力、低显存占用的长尾碎片负载**：

- **交互式算法开发与代码单步调试**：数十位算法工程师同时开启云端开发容器编写数据流水线或调试`PyTorch`算子，绝大部分时间处于阅读代码与敲键盘状态，`GPU`平均利用率往往不足`5%`；
- **专精小模型与检索流水线服务**：企业知识库与多模态预处理链路中的`Embedding`向量化、`Reranker`重排、语音转写（`ASR`）及`0.5B ~ 7B`轻量级分类模型，单个服务实例仅消耗`2 GB ~ 12 GB`显存。

如果依然沿用默认的“一`Pod`独占一整张`80GB / 96GB GPU`”粗放模式，整片辅助算力区的真实有效利用率就会跌入谷底。要在同一张物理`GPU`上安全承载多个业务实例，`NVIDIA`及云原生生态围绕**系统软件与硬件硅片的不同拦截深度**，演化出了五种代表性的并发与虚拟化技术形态：

![NVIDIA GPU五种主流并发与虚拟化技术形态总览：从单进程独占、CUDA MPS多进程合并、Time-Slicing时间片轮转到MIG硬件多实例与Hypervisor级vGPU虚拟化](<../../../../800-基础架构/800-GPU虚拟化/200-GPU Share/assets/5000-GPU Share 常见技术方案/image.webp>)

在敲下任何切卡命令之前，架构师必须从**算力隔离、显存隔离、故障爆炸半径与硬件门槛**四个硬核标尺，看清各技术路线的本质边界。

### 主流GPU虚拟化与共享路线横向对比

除了单进程整卡独占（`Single Process`）外，生产环境落地的细粒度共享与虚拟化架构主要分为五大流派，各自特点与适用场景截然不同：

1. **驱动时间片轮转架构（`Time-Slicing`）**
   - **特点与场景**：最轻量的零侵入复用机制，仅通过`Device Plugin`（设备插件）把`1`张物理卡向`Kubelet`虚报为`N`份逻辑配额，底层依靠`GPU`硬件调度器在多个独立的`CUDA Context`（`CUDA`运行上下文）之间毫秒级时间片轮转。**无显存硬限额、无算力配比控制、存在`OOM`（显存溢出）连坐风险**，仅适用于内部互信团队的轻量`Jupyter`交互调试或低频实验环境。
2. **多进程上下文合并架构（`CUDA MPS`，多进程服务）**
   - **特点与场景**：在`CUDA Driver`之上常驻守护进程（`MPS Control Daemon`），将多个容器的`CUDA`内核合并进同一套硬件工作队列，在`SM`（流式多处理器）阵列上实现**空间真正并发执行**，消除了时间片上下文切换损耗，并支持按客户端配置`SM`活跃线程比例与锁页显存上限；但**故障隔离较弱**（单客户端触发非法内存访问`Xid`硬件故障事件码错误会导致同卡所有`MPS`客户端集体报错重置）。适用于**同一业务方名下的多副本高并发小模型在线推理服务**。
3. **芯片级硬件物理分区架构（`NVIDIA MIG`，多实例`GPU`）**
   - **特点与场景**：直接在硅片物理层将`SM`计算单元、`L2 Cache`（二级缓存）、显存控制器、`Crossbar`（片上交叉开关）数据通路与`HBM`（高带宽内存）显存条切割为最多`7`个物理绝缘的独立子`GPU`实例。**具备`100%`显存带宽保证与绝对故障隔离**（隔壁实例崩溃对本实例零影响）；代价是仅支持`Ampere / Hopper / Blackwell`特定高端卡型，且切分规格固定、重配需排空在途容器。适用于**多租户强`SLA`（服务等级协议）生产推理池与高合规隔离环境**。
4. **软件`API`拦截型`vGPU`架构（用户态`HAMi`对比内核态`cGPU/qGPU`）**
   - **特点与场景**：通过在用户态劫持`libcuda.so`驱动调用（开源标杆如`CNCF HAMi`）或在内核态拦截`ioctl`（设备输入输出控制）驱动接口（闭源商业方案如阿里云`cGPU`），在不依赖硬件`MIG`的前提下实现`1 MB`级显存硬限额与`1%`级算力节流，完美兼容所有`PCIe`通用卡与多种国产`NPU`（神经网络处理器）。
5. **虚拟机监控器级`vGPU`架构（`NVIDIA vGPU / GRID`）**
   - **特点与场景**：基于硬件`SR-IOV`（单根`I/O`虚拟化）配合`KVM / VMware Hypervisor`向独立客户虚拟机（`Guest VM`）交付虚拟显卡，隔离级别达强虚拟机边界，但需额外部署虚机底座并按卡按年采购商业`vCS / vWS`（虚拟计算服务器/虚拟工作站）软件授权许可。主要适用于**公有云售卖`GPU`云主机或企业远程`3D`图形虚拟桌面（`VDI`）**，纯容器化训推集群极少采用。

将上述五大方案的核心工程指标汇总对照如下，选型坐标一目了然：

| 评估维度 | `Time-Slicing` | `CUDA MPS (Volta+)` | `NVIDIA MIG` | 用户态`API`拦截 (`HAMi`) | 虚机级`NVIDIA vGPU` |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **算力隔离能力** | 弱（时间片争抢） | 中（支持`SM`比例上限） | **极强（物理独占`SM`）** | 中（内核发射动态节流） | 强（虚拟化调度隔离） |
| **显存硬隔离** | **无（共享全卡易互挤）** | 支持静态环境变量限额 | **极强（独立物理`HBM`）** | **强（驱动入口硬拦截）** | **极强（独立虚机显存）** |
| **故障隔离边界** | 弱（`OOM`相互波及） | **最弱（单客崩溃全卡重置）** | **完美（硬件级完全绝缘）** | **强（进程崩溃互不传染）** | **完美（`VM`边界绝缘）** |
| **分卡粒度弹性** | 整数倍超卖（`2~8`份） | 整数份均分或自定义比例 | **固定硬件预定义档位** | **任意`MB`显存 + `1%`算力** | 固定`vGPU Profile`档位 |
| **适用硬件门槛** | 全部`CUDA GPU` | 计算能力`>= 7.0`主流卡 | **仅`A100/H100/H20/B200`等** | 全部`NVIDIA GPU`及多厂`NPU` | 指定数据中心卡 + **付费许可** |
| **最佳适用场景** | 内部轻量调试与测试 | **同租户高吞吐小模型推理** | **高端卡多租户强隔离生产池** | **通用`PCIe`卡细粒度共享池** | 云厂商售卖`VM`与图形桌面 |

### 物理加速卡硬件形态对切卡路线的约束

在落地切卡方案前，务必核对机柜内物理加速卡的芯片家族。千卡集群中的主力`HGX`（`NVIDIA`多卡高速互联服务器基板）`H100 / H200 / H20 / B200`（及高端`PCIe`卡如`RTX PRO 6000 Blackwell`）内置了硬件`MIG`分区控制器，可原生开启物理拆卡；而在弹性辅助算力区广泛部署的高性价比低功耗`PCIe`推理卡——如下方单槽免外接供电、`72W`超低功耗的**`NVIDIA L4 Tensor Core GPU`**（以及双槽`350W`的`L40S`），基于`Ada Lovelace`架构设计，**芯片硅片内并未集成硬件`MIG`单元（执行`nvidia-smi mig -lgip`会提示不支持）**：

![广泛用于轻量级推理与视频处理的NVIDIA L4半高半长单槽PCIe加速卡实物：配备金色被动散热鳍片与72W超低功耗PCIe接口，硬件不支持MIG物理拆卡，需依赖Time-Slicing、MPS或软件vGPU实现多容器共享](<assets/GPU虚拟化与共享方案对比及官方切卡实践：Time-Slicing、MPS并发与MIG物理拆卡/image-1.webp>)

因此，在一座异构混搭的千卡智算集群中，生产标准实践是**按节点池因卡制宜**：支持`MIG`的`H20 / H100 / H200`节点池优先采用硬件`MIG`承载高优多租户服务，而`L4 / L40S PCIe`轻量节点池则根据互信程度选用官方`MPS / Time-Slicing`或开源`HAMi`软切卡。

:::info 延伸阅读
若需进一步查阅五类共享方案在算力、显存与故障三维度的细化评分依据，可参考站内技术总结[GPU Share常见技术方案](/ai/gpu-share-solutions)与[vGPU介绍及主流方案对比](/ai/vgpu-introduction-and-comparison)。
:::

## Time-Slicing轮转实战

在官方提供的三类共享原语中，**`Time-Slicing`（时间片轮转）**部署门槛最低、对业务容器零代码侵入，是内部开发调试节点快速提升资源密度的首选起点。但在动手编写配置前，必须先厘清它的并发机理、无显存隔离边界以及防误调度参数设计。

### 时间片轮转机理与核心防呆参数

`Time-Slicing`的底层执行模型如官方示意图所示：`Device Plugin`将单张物理卡逻辑映射为`replicas`份共享槽位；多个容器进程各自持有独立的`CUDA Context`并在同一块物理显存池中自由申请空间，`GPU`硬件引擎按极短的时间片（`Time Slice`）依次轮流切换执行`T1 → T2 → T3 → T4`的计算任务：

![Time-Slicing时间片轮转共享机制：多个进程按固定时间片轮流独占GPU计算单元执行任务，但底层共享同一块未隔离的物理显存池](<../../../../800-基础架构/800-GPU虚拟化/200-GPU Share/assets/5000-GPU Share 常见技术方案/image-4.webp>)

从生产隔离视角看，这套机制存在两条必须提前认清的硬边界：
- **显存与故障均无硬隔离**：每个共享容器内执行`nvidia-smi`看到的仍是整张物理卡的全量显存（如`48 GB`或`80 GB`），而非按切片份数折算后的配额。一旦某个实验进程写坏内存分配吃光全卡显存，就会直接触发`OOM`连坐同卡上其他容器，因此严禁将其用于不可信多租户或强`SLA`在线推理服务；
- **算力靠上下文切换分摊，而非空间并发**：同卡并发容器越多，寄存器与上下文切换开销越显著，尾延迟抖动也会随共享倍数抬升，生产经验通常将单卡共享倍数控制在`2 ~ 4`倍（极端轻量调试一般不超过`8`倍）。

延续我们在[双Operator自运维实战](/ai/thousand-gpu-cluster/nfd-gpu-operator-and-network-operator-practice)中搭建的`Ubuntu 26.04 LTS`（`Kubernetes v1.35` + `GPU Operator v26.3.0`）生产集群，**切忌把整座千卡集群一刀切全部改成共享模式**！优雅的工程做法是在同一份`ConfigMap`中预置多套命名策略，全局默认保持整卡独占（`default`），只通过给特定开发调试节点打标签按需启用`Time-Slicing`，并在策略中锁定三项核心防呆参数：

| 核心配置参数 | 推荐生产值 | 工程作用与防呆价值 |
| :--- | :---: | :--- |
| **`replicas`** | `4`（按负载调优） | 声明单张物理卡对外虚拟出的逻辑共享槽位数；例如`8`卡节点设为`4`后将暴露`32`份逻辑共享配额 |
| **`renameByDefault`** | **`true`** | 开启后共享资源名会自动从`nvidia.com/gpu`重命名为**`nvidia.com/gpu.shared`**，彻底杜绝原本要求独占`80GB`整卡的训练任务误把`1/4`时间片当成整卡调度上去直接`OOM`的乌龙事故 |
| **`failRequestsGreaterThanOne`** | **`true`** | 强制拦截单容器一次申请超过`1`份切片的请求；申请`2`份时间片仍落在同一张物理卡上且不会带来额外显存或并发加速，开启拦截可避免配额虚占与语义混淆 |

### 创建多策略共享ConfigMap并验证分片生效

在`Ubuntu 26.04 LTS`管理节点编写包含默认独占、`4`倍时间片轮转与后续`MPS / MIG`策略的统一配置清单`gpu-sharing-configs.yaml`：

```yaml
# gpu-sharing-configs.yaml —— 统一纳管默认整卡、Time-Slicing、MPS 与混合 MIG 的生产配置字典
apiVersion: v1
kind: ConfigMap
metadata:
  name: gpu-sharing-configs
  namespace: gpu-operator
data:
  default: |-
    version: v1
    flags:
      migStrategy: none

  time-slicing-4x: |-
    version: v1
    flags:
      migStrategy: none
    sharing:
      timeSlicing:
        renameByDefault: true
        failRequestsGreaterThanOne: true
        resources:
          - name: nvidia.com/gpu
            replicas: 4

  mps-inference-4x: |-
    version: v1
    flags:
      migStrategy: none
    sharing:
      mps:
        renameByDefault: true
        failRequestsGreaterThanOne: true
        resources:
          - name: nvidia.com/gpu
            replicas: 4

  mig-mixed: |-
    version: v1
    flags:
      migStrategy: mixed
```

将上述`ConfigMap`应用进集群并绑定至`ClusterPolicy`（全局默认仍保持`default`整卡独占，零影响线上训练节点），随后仅挑选一台`PCIe`开发测试节点（如`gpu-pcie-dev-01`）打标切换为`time-slicing-4x`：

```bash
# 1. 下发多策略 ConfigMap 并关联至全局 ClusterPolicy（默认维持 default 整卡模式）
kubectl apply -f gpu-sharing-configs.yaml

kubectl patch clusterpolicy cluster-policy -n gpu-operator --type=merge \
  -p '{"spec": {"devicePlugin": {"config": {"name": "gpu-sharing-configs", "default": "default"}}}}'

# 2. 定向将单台 8 卡开发测试节点动态切换为 4 倍 Time-Slicing 模式（8 × 4 = 32 个逻辑共享槽位）
kubectl label node gpu-pcie-dev-01 nvidia.com/device-plugin.config=time-slicing-4x --overwrite

# 3. 等待约 15 秒后核验该节点的 GFD 共享策略标签与 Allocatable 资源账本
kubectl get node gpu-pcie-dev-01 -o json | jq '{
  sharingStrategy: .metadata.labels["nvidia.com/gpu.sharing-strategy"],
  replicasPerGPU: .metadata.labels["nvidia.com/gpu.replicas"],
  allocatableSharedGPU: .status.allocatable["nvidia.com/gpu.shared"]
}'
```

看到终端输出`sharingStrategy: "time-slicing"`且`allocatableSharedGPU: "32"`后，提交一个声明`nvidia.com/gpu.shared: 1`的验证`Pod`实测分片调度与容器内显存视图：

```yaml
# pod-timeslicing-verify.yaml —— 验证消费 nvidia.com/gpu.shared 分片及容器内真实物理显存视图
apiVersion: v1
kind: Pod
metadata:
  name: timeslicing-slice-check
spec:
  nodeSelector:
    kubernetes.io/hostname: "gpu-pcie-dev-01"
  restartPolicy: Never
  containers:
    - name: cuda-dev
      image: nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04
      command: ["bash", "-c", "nvidia-smi -L && nvidia-smi --query-gpu=name,memory.total --format=csv"]
      resources:
        limits:
          nvidia.com/gpu.shared: 1
```

执行`kubectl apply -f pod-timeslicing-verify.yaml && kubectl logs timeslicing-slice-check`，容器即可秒级拿到逻辑分片并打印出对应物理卡`UUID`与整卡物理显存总量。由于`Time-Slicing`底层不提供显存硬限额，算法侧在共享节点运行`PyTorch`或`vLLM`调试脚本时，务必配合框架侧显存封顶参数（如`torch.cuda.set_per_process_memory_fraction(0.25)`或`--gpu-memory-utilization 0.25`）主动约束单进程显存上限，防止抢爆全卡显存。

## CUDA MPS并发切卡实战

对于低算力密度的小模型推理服务，`Time-Slicing`每次切换时间片都要挂起和恢复整个`GPU`寄存器状态，单卡并发超过`4`个进程时尾延迟抖动剧烈。此时同属软件复用但效率高出一截的**`CUDA MPS`（`Multi-Process Service`）**便派上了用场。

### Volta+代际MPS空间并发机理与隔离边界

如下图所示，早期`Pascal`代际的`MPS`需先在宿主机把多个进程的请求混杂后再投喂硬件；而从`Volta`延续至`Hopper / Ada / Blackwell`的现代**`Volta+ MPS`**架构，允许每个客户端容器绕过守护进程中转、直接向硬件专属工作队列（`WorkQueues`）投递任务，由`GPU`同时把进程`A`、`B`、`C`的小算子拼在同一刻空闲的`SM`阵列上**并行吃满算力**，且各自拥有独立的`GPU`虚拟地址空间防止越界覆写：

![Pre-Volta与现代Volta+架构下CUDA MPS多进程并发执行原理对比：右侧现代架构下各客户端拥有隔离地址空间并直通GPU硬件队列实现SM空间级真并发](<../../../../800-基础架构/800-GPU虚拟化/200-GPU Share/assets/5000-GPU Share 常见技术方案/image-2.webp>)

在`GPU Operator`体系下开启`MPS`后，节点会自动拉起配套守护容器`nvidia-device-plugin-mps-control-daemon`，不仅自动打通容器间`/mps`控制管道与`/dev/shm`共享内存，还会按切片份数（如`replicas: 4`）**自动为每个业务容器注入两项硬核配额环境变量**：
- `CUDA_MPS_ACTIVE_THREAD_PERCENTAGE=25`：限制单容器最多同时占用单卡`25%`的硬件`SM`计算线程；
- `CUDA_MPS_PINNED_DEVICE_MEM_LIMIT="0=12G"`（以`48GB L40S`四等分为例）：在`MPS`层限制单容器最多分配`12 GB`设备显存，超限即提前向该进程返回`OOM`，避免吃光全卡。

:::warning MPS生产避坑红线：严禁用于不可信多租户混跑
尽管现代`MPS`支持显存上限与地址隔离，但底层多个客户端仍绑定在同一硬件错误域内：一旦同卡上的客户端`A`因算子`Bug`触发致命硬件异常（如非法地址访问），`MPS Server`会将整张`GPU`置为`FAULT`状态并**连带终止同卡上正常运行的客户端`B`与`C`**，直至所有关联进程全部退出后才能重建恢复！因此`MPS`仅限部署**同一业务方、代码成熟度高的同构推理副本**。
:::

### 在Ubuntu 26.04推理节点启用MPS并验证配额生效

启用`MPS`前需确保目标节点上当前没有正在占用`GPU`的存量`Pod`（建议先`kubectl drain`排空业务容器）。同时在`Ubuntu 26.04 LTS`裸机预装驱动模式下，**必须确认宿主机已安装包含`nvidia-cuda-mps-control`二进制的驱动配套工具包**，随后一键切换节点标签即可生效：

```bash
# 1. 在目标 Ubuntu 26.04 推理节点确认 MPS 控制守护二进制就位（与 R595 驱动版本严格对齐）
which nvidia-cuda-mps-control || sudo apt-get install -y nvidia-compute-utils-595

# 2. 在管理端将目标推理节点（如 gpu-pcie-inf-01）排空业务后切换至 4 倍 MPS 并发策略
kubectl label node gpu-pcie-inf-01 nvidia.com/device-plugin.config=mps-inference-4x --overwrite

# 3. 核验 gpu-operator 命名空间下已自动为该节点拉起 mps-control-daemon 守护 Pod，且节点标签就绪
kubectl get pods -n gpu-operator -l app=nvidia-device-plugin-mps-control-daemon --field-selector spec.nodeName=gpu-pcie-inf-01
kubectl get node gpu-pcie-inf-01 -o jsonpath='{.metadata.labels.nvidia\.com/mps\.capable}'
# 预期输出：true
```

提交一个申请`nvidia.com/gpu.shared: 1`的验证`Pod`，即可在容器内部直观看到`GPU Operator`自动注入的`MPS`管道与`1/4`显存算力硬边界：

```yaml
# pod-mps-verify.yaml —— 验证单卡 1/4 MPS 切片的自动显存上限与 SM 线程比例限制
apiVersion: v1
kind: Pod
metadata:
  name: mps-slice-check
spec:
  nodeSelector:
    kubernetes.io/hostname: "gpu-pcie-inf-01"
  restartPolicy: Never
  containers:
    - name: cuda-mps-client
      image: nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04
      command: ["bash", "-c", "env | grep CUDA_MPS && nvidia-smi --query-gpu=name,memory.total --format=csv"]
      resources:
        limits:
          nvidia.com/gpu.shared: 1
```

执行`kubectl apply -f pod-mps-verify.yaml && kubectl logs mps-slice-check`，日志会清晰打印出`CUDA_MPS_ACTIVE_THREAD_PERCENTAGE=25`、`CUDA_MPS_PIPE_DIRECTORY=/mps`以及按`1/4`自动折算的`CUDA_MPS_PINNED_DEVICE_MEM_LIMIT`！

## MIG硬件物理拆卡实战

当业务进入**多团队生产混跑或对外提供高`SLA`推理服务**时，必须彻底斩断容器间的任何显存带宽争抢与故障连坐风险——这正是**`NVIDIA MIG`（`Multi-Instance GPU`）**统治高端数据中心卡的核心价值所在。

### 硬件全通路物理隔离与Single / Mixed双策略

不同于任何软件层拦截，`MIG`直接在芯片硅片内部动刀：将单颗旗舰`GPU`从入口系统管道（`Sys Pipe`）、`SM`流式多处理器阵列、二级缓存（`L2 Cache`）、片上交叉开关（`Crossbar`）一直到底部`HBM`显存控制器，**全链路硬隔离地劈成最多`7`个完全独立的硬件实例（`GPU Instance, GI`）**：

![NVIDIA MIG全链路芯片级物理隔离架构：每个MIG实例独占独立的系统管道、SM计算核心组、Crossbar数据通路、L2缓存切片与HBM显存通道，彻底消除跨租户干扰与故障传染](<../../../../800-基础架构/800-GPU虚拟化/200-GPU Share/assets/5000-GPU Share 常见技术方案/image-1.webp>)

每个`MIG`子卡遵循标准化的`<计算切片数>g.<显存容量>gb`命名规范（例如`H100 80GB`常用`1g.10gb / 2g.20gb / 3g.40gb`，`H20 96GB`常用`1g.12gb / 1g.24gb / 3g.48gb`，`H200 141GB`常用`1g.18gb / 3g.71gb`）：

![MIG标准设备规格命名规则：左侧数字加g代表分配的硬件计算切片份数，右侧数字加gb代表独占的物理显存容量](<../../../../800-基础架构/800-GPU虚拟化/200-GPU Share/assets/7000-GPU Share MPS&MIG具体操作步骤/image-2.webp>)

在`Kubernetes`集群中，`GPU Operator`提供两种暴露`MIG`资源的策略（`migStrategy`）：
- **`single`（全机同构策略）**：要求整台节点的`8`张卡必须切成一模一样的规格（如全机`8`张卡统一拆成`56`个`1g.10gb`），且统一沿用`nvidia.com/gpu`资源名上报；
- **`mixed`（生产推荐混合策略）**：允许同一台八卡节点上**部分物理卡保持整卡不拆、其余物理卡按不同规格混合切分**，并按精确规格名独立上报资源（如同时暴露`nvidia.com/gpu: 6`、`nvidia.com/mig-3g.48gb: 2`、`nvidia.com/mig-1g.24gb: 2`与`nvidia.com/mig-1g.12gb: 4`），完美适配企业多样化模型尺寸！

### 基于Ubuntu 26.04落地Mixed非对称MIG拆卡

下面我们以集群内一台八卡`NVIDIA H20 (96GB)`（或`H100 / H200`）节点`gpu-node-mig-01`为例，将其中的`GPU 0`与`GPU 1`按非对称规格各拆成`4`张独立硬件子卡（`1 × 3g.48gb + 1 × 1g.24gb + 2 × 1g.12gb`），同时完整保留`GPU 2 ~ 7`共`6`张满血整卡供中等模型使用。

第一步先登录`Ubuntu 26.04 LTS`目标节点，用`nvidia-smi mig -lgip`（`List GPU Instance Profiles`）勘察当前物理卡支持的合法硬件切分档案：

```bash
# 在 Ubuntu 26.04 计算节点查询当前 GPU 硬件原生支持的 MIG 实例规格与剩余槽位
nvidia-smi mig -lgip | head -n 28
```

第二步在管理端创建自定义拆卡模板`custom-mig-parted-config.yaml`，并将全局`ClusterPolicy`的`mig.strategy`设为`mixed`关联该模板：

```yaml
# custom-mig-parted-config.yaml —— 保留 GPU 2~7 整卡、仅将 GPU 0~1 非对称物理拆卡的生产模板
apiVersion: v1
kind: ConfigMap
metadata:
  name: custom-mig-parted-config
  namespace: gpu-operator
data:
  config.yaml: |
    version: v1
    mig-configs:
      all-disabled:
        - devices: all
          mig-enabled: false

      hybrid-2mig-6full-h20:
        - devices: [0, 1]
          mig-enabled: true
          mig-devices:
            "3g.48gb": 1
            "1g.24gb": 1
            "1g.12gb": 2
        - devices: [2, 3, 4, 5, 6, 7]
          mig-enabled: false
```

```bash
# 1. 下发自定义 MIG 模板并更新 ClusterPolicy 启用 mixed 混合策略（不影响默认 all-disabled 节点）
kubectl apply -f custom-mig-parted-config.yaml

kubectl patch clusterpolicy cluster-policy -n gpu-operator --type=merge -p '{
  "spec": {
    "mig": {"strategy": "mixed"},
    "migManager": {
      "enabled": true,
      "config": {"name": "custom-mig-parted-config", "default": "all-disabled"}
    }
  }
}'

# 2. 确认目标节点无运行中的业务 GPU Pod 后，修改双标签触发 k8s-mig-manager 自动停服务、拆卡并重注册
kubectl label node gpu-node-mig-01 \
  nvidia.com/device-plugin.config=mig-mixed \
  nvidia.com/mig.config=hybrid-2mig-6full-h20 \
  --overwrite

# 3. 持续观察拆卡状态标签从 pending 收敛至 success（通常耗时 20~40 秒，无需重启服务器）
kubectl get node gpu-node-mig-01 -w -o custom-columns=NODE:.metadata.name,MIG_STATE:.metadata.labels.'nvidia\.com/mig\.config\.state'
```

当`MIG_STATE`变为`success`后，查询该节点的`Allocatable`（可分配资源）账本并提交一个定向消费`nvidia.com/mig-1g.12gb: 1`的测试容器：

```bash
# 核验节点同时暴露了 6 张满血整卡与 3 种不同规格的硬件级 MIG 子卡
kubectl get node gpu-node-mig-01 -o json | jq '.status.allocatable | with_entries(select(.key | startswith("nvidia.com/")))'
# 预期输出：
# {
#   "nvidia.com/gpu": "6",
#   "nvidia.com/mig-1g.12gb": "4",
#   "nvidia.com/mig-1g.24gb": "2",
#   "nvidia.com/mig-3g.48gb": "2"
# }

# 启动单实例测试 Pod 核验容器内仅可见专属的那 1 张 12GB 硬件 MIG 实例（独立 MIG UUID）
kubectl run mig-smoke --rm -it --restart=Never \
  --image=nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04 \
  --overrides='{"spec":{"nodeSelector":{"kubernetes.io/hostname":"gpu-node-mig-01"},"containers":[{"name":"mig-smoke","image":"nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04","command":["nvidia-smi","-L"],"resources":{"limits":{"nvidia.com/mig-1g.12gb":"1"}}}]}}'
```

:::info 延伸阅读
关于在裸机`Docker`下直接通过`MIG-<UUID>`绑定子卡执行及`GPU Operator`全量配置项说明，可参考站内实操笔记[GPU Share MPS与MIG具体操作与注意事项](/ai/gpu-share-mps-mig)。
:::

## MIG阻塞排障与运维红线

`MIG`硬件隔离虽稳如磐石，但在生产集群运维中隐藏着几个极易踩中的深水区暗坑，平台工程师务必提前布防。

### 生产真实排障：MIG拆卡后节点所有新Pod卡死Pending / Terminating

在一线集群运维中，我们曾遭遇一起极其凶险的疑难故障：对某台`8`卡节点开启部分`MIG`混合拆卡后，运行一段时间突然出现**所有新调度到该节点的`Pod`（哪怕是根本不申请`GPU`的纯`CPU Pod`！）全部永久卡在`Pending`状态（事件停留在`Scheduled`后毫无动静），尝试删除存量`Pod`则永远卡在`Terminating`**，整台节点陷入诡异的“半植物人”假死！

顺着`Ubuntu`宿主机将`Kubelet`日志级别调至`verbosity: 10`（`journalctl -u kubelet`）深挖源码调用链，才揪出这起跨越`Kubernetes`与底层显卡驱动的连环死锁：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 460, "nodeSpacing": 16, "rankSpacing": 26, "padding": 14}}}%%
flowchart LR
    S1["① Kubelet 主循环串行准入<br/>syncLoop -> canAdmitPod<br/>TopologyManager.Admit"] ==> S2["② 无超时同步 gRPC 调用<br/>DeviceManager 调用插件<br/>GetPreferredAllocation()"] ==> S3["③ 底层驱动 NVML 死锁<br/>插件内部调用 nvmlInit()<br/>旧版驱动在 MIG 下永久挂起"] ==> S4["④ 整机 Pod 生命周期冻结<br/>串行准入协程永久阻塞<br/>新老 Pod 卡死 Pending/Terminating"]
```

1. **故障根因定界**：`Kubelet`主循环在执行`Pod`准入（`canAdmitPod`）时，会通过同步且早期缺乏超时保护的`gRPC`接口调用`nvidia-device-plugin`的`GetPreferredAllocation`获取优选设备建议，而插件内部每次调用`go-nvml`的`nvmlInit()`初始化底层`NVML`（`NVIDIA`显卡管理库）时，若宿主机恰好运行存在缺陷的旧分支驱动（如早期`570.158.01`及未合入补丁的分支），内核`NVML`锁在开启`MIG`后偶发永久死锁，顺着同步调用链把`Kubelet`主准入循环彻底卡死！
2. **标准处置与免疫基线**：
   - **定位铁证**：在故障节点执行`journalctl -u kubelet | grep "Issuing a GetPreferredAllocation call"`，若发现某条记录之后再无`Making allocation request`后续日志，且在宿主机手敲`nvidia-smi`同样卡住不返回，即可`100%`确诊为底层`NVML`驱动阻塞。
   - **根治方案**：在`Ubuntu 26.04 LTS`生产基线中，务必锁死已彻底修复`MIG NVML`锁竞态的现代长期支持驱动（如前序装机锁定的**`R595`开源驱动基线**，或存量节点至少升级至`>= 570.172.08`修复版）与`Kubernetes v1.35`（已增强设备插件调用超时保护）；切记升级宿主机驱动后同步核验`nvidia-compute-utils-<branch>`工具包在位，防止`MPS`守护进程因找不到二进制陷入`CrashLoopBackOff`（容器反复崩溃重启退避状态）。

:::info 延伸阅读
该线上疑难故障从`Kubelet`源码级逐层追踪至`go-nvml`与驱动补丁的完整排查实录，详见站内排障专篇[GPU MIG拆卡后Pod偶发Pending与Terminating状态阻塞问题排查](/ai/gpu-mig-pod-pending-terminating-troubleshooting)。
:::

### MIG生产运维三条刚性约束

除驱动版本防线外，日常运营`MIG`节点池还需遵守三条硬件规则：

| 约束维度 | 底层硬件与驱动行为 | 平台侧工程应对规范 |
| :--- | :--- | :--- |
| **切卡重配需排空占用** | `k8s-mig-manager`变更切片时必须先暂停该卡上所有`CUDA`客户端与监控进程（如`dcgm-exporter`显卡指标采集器） | 平台侧变更节点`nvidia.com/mig.config`标签前，必须先校验该节点在途业务`GPU Pod`数为`0` |
| **跨`MIG`实例不支持直通通信** | 开启`MIG`的子实例之间硬性关闭了`GPUDirect P2P`（卡间点对点直接通信）与`NVLink`直通（`nvidia-smi mig -lgip`显示`P2P: No`） | **`MIG`子卡严禁用于多卡张量并行（`TP > 1`）或跨机`RDMA`分布式训练**，仅限单实例独立推理或调试 |
| **持久化状态跨重启保留** | 在`Ampere / Hopper / Blackwell`架构下，一旦启用`MIG Mode`，配置会写入板载非易失存储跨冷重启保留 | 节点回收转回整卡训练池时，务必显式打回`nvidia.com/mig.config=all-disabled`彻底清除硬件分区 |

## 总结

围绕千卡智算集群中的细粒度分卡诉求，官方三大原语各自镇守着清晰的工程象限：

1. **按隔离等级与卡型对号入座**：内部互信轻量开发调试用零成本的**`Time-Slicing`**；同业务方多副本小模型高并发推理用消除了上下文切换损耗的**`CUDA MPS`**（务必确保`Ubuntu 26.04`宿主机装妥`nvidia-compute-utils`并警惕同卡故障传染）；多租户强`SLA`生产推理在`H20 / H100 / H200 / B200`高端卡上首选芯片级物理绝缘的**`MIG`（`mixed`非对称混合模式）**。
2. **坚持单`ConfigMap`多档案与资源重命名防呆**：切忌全局粗暴覆写`nvidia.com/gpu`语义，统一在`gpu-sharing-configs`中开启`renameByDefault: true`将时间片与`MPS`暴露为`nvidia.com/gpu.shared`，仅通过节点标签实现秒级按需切换。
3. **筑牢`MIG`驱动基线防阻塞**：严防带缺陷旧驱动在`MIG`模式下引发`nvmlInit()`死锁拖垮`Kubelet`同步准入链路，同时牢记`MIG`实例不支持`P2P / NVLink`多卡并行的物理边界。

## 参考资料

- [NVIDIA GPU Operator Official Documentation: Time-Slicing GPUs in Kubernetes](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-sharing.html)
- [NVIDIA CUDA Multi-Process Service (MPS) Architecture & Provisioning Guide](https://docs.nvidia.com/deploy/mps/index.html)
- [NVIDIA Multi-Instance GPU (MIG) User Guide & Supported Profiles](https://docs.nvidia.com/datacenter/tesla/mig-user-guide/index.html)
- [NVIDIA GPU Operator: MIG Support & k8s-mig-manager Configuration](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-operator-mig.html)
