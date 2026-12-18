---
title: "23 | GPU虚拟化与共享方案：分层拦截、五大路线对比与Time-Slicing"
url: "https://johng.cn/ai/thousand-gpu-cluster/gpu-virtualization-and-sharing-overview"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/gpu-virtualization-and-sharing-overview.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.3 GPU虚拟化切分与动态资源分配"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-15"
description: "整卡独占分配在交互开发与轻量推理中极易造成算力空转，盲目混跑又面临显存抢占与故障连坐风险。拆解用户态、内核态、芯片级与虚机层虚拟化机理，对比五大共享路线与硬件约束，基于Ubuntu 26.04落地Time-Slicing切卡。"
keywords: ["千卡集群实战", "GPU虚拟化", "GPU共享方案", "Time-Slicing", "时间片轮转", "CUDA MPS", "NVIDIA MIG", "vGPU虚拟化", "用户态API劫持", "内核态驱动拦截", "远程GPU调用", "显存隔离", "故障爆炸半径", "GPU Operator", "renameByDefault", "Ubuntu 26.04 LTS"]
---

# 23 | GPU虚拟化与共享方案：分层拦截、五大路线对比与Time-Slicing

## 细粒度分卡诉求与评估标尺

![千卡集群外围交互开发与轻量推理长尾碎片负载诉求、整卡独占对比裸跑混部困局及算力、显存、故障半径与许可四维切卡评估标尺](https://johng.cn/assets/images/image-5f1c5a24d2c03e622401e0f3e1e2146a.webp)

在千卡智算中心的业务版图中，百亿至千亿参数预训练和`70B+`大参数模型推理固然以“八卡整机”为单位全速吞吐，但外围始终伴随着海量**低算力、低显存占用的长尾碎片负载**：

- **交互式算法开发与代码单步调试**：数十位算法工程师同时开启云端`Jupyter`或`WebIDE`开发容器编写数据流水线、调试`PyTorch`算子，绝大部分时间处于阅读代码与敲键盘状态，`GPU`平均利用率往往不足`5%`；
- **专精小模型与多模态预处理流水线**：企业知识库与检索增强链路中的`Embedding`向量化、`Reranker`重排、光学字符识别（`OCR`）、语音转写（`ASR`）及`0.5B ~ 7B`轻量级分类模型，单个服务实例仅消耗`2 GB ~ 12 GB`显存。

如果依然沿用默认的“一`Pod`独占一整张`80GB / 96GB / 141GB GPU`”粗放分配模式，整片辅助算力区的真实有效利用率就会跌入谷底；反之，如果缺乏隔离机制直接把多个容器塞进同一张物理卡裸跑，任何一个写坏循环的脚本瞬间就能吃光全卡显存，触发`OOM`（显存溢出）把同卡上所有邻居服务一并炸毁。

因此，在敲下任何切卡配置之前，架构师必须建立四项核心评估标尺，以此审视每一条技术路线的真实边界：

1. **算力隔离能力**：是任由多个进程争抢时间片，还是按百分比软限流，抑或物理独占独立的`SM`（流式多处理器）计算核心？
2. **显存硬隔离边界**：容器内`nvidia-smi`看到的是整卡物理显存还是切分后的虚拟配额？超额申请时能否在驱动入口当场拦截而不波及邻居？
3. **故障爆炸半径**：当同卡某个容器触发算子非法访存或进程崩溃时，故障仅局限于自身退出，还是会导致整张`GPU`进入错误状态连坐所有同卡容器？
4. **硬件与许可门槛**：方案是否绑定特定旗舰架构硅片、是否侵入宿主机`Linux`内核，或是否需要按卡按年支付高昂的商业软件授权费？

## 从软件栈到硅片的分层拦截机理

![AI应用从用户态CUDA库经内核态系统调用至物理硅片的五类分层虚拟化拦截机理对比及严禁跨网络远程调用GPU的本地总线带宽准则](https://johng.cn/assets/images/image-2-c20917d58ab4d2e644ad11098217731c.webp)

要看清市面五花八门的“切卡”与“`vGPU`”方案，最直观的视角是顺着`AI`应用的`CUDA`调用栈自上而下解剖——从上层`PyTorch / vLLM`进程操纵底层物理显卡，请求必须依次穿越**用户态库（`libcudart.so` → `libcuda.so`）→ 内核态系统调用（`ioctl / mmap` → `nvidia.ko`）→ 物理`GPU`硅片硬件**。不同的拦截深度，直接决定了虚拟化方案的安全性、灵活性与性能损耗：

![AI应用从用户态CUDA接口经内核态ioctl驱动层直达底层物理GPU硬件的三层虚拟化拦截位置](https://johng.cn/assets/images/image-15-cadeb1772752e7792ba59cd0cba9a8a8.webp)

结合云原生智算集群的工程实践，按拦截层次演进出的五类技术机制对比如下：

| 拦截与实现层次 | 代表技术方案 | 核心实现机制 | 生产工程优劣评价 |
| :--- | :--- | :--- | :--- |
| **驱动调度层复用** | 官方`Time-Slicing`、`CUDA MPS` | 不修改`API`亦不切硅片，由`GPU`硬件时间片引擎轮转切换上下文，或由`MPS`守护进程将多客户端队列合并进同一上下文空间并发 | 官方原生零侵入、部署简便；但缺乏完善的多租户硬故障隔离边界 |
| **用户态`API`劫持** | 开源`CNCF HAMi`、商业`OrionX` | 利用`LD_PRELOAD`在容器用户态前置拦截`libcuda.so`（`CUDA Driver API`），在用户空间完成毫秒级显存记账拦截与算子发射限流 | **不碰宿主机内核（零`Kernel Panic`死机风险）**，支持`MB`级任意切分与多厂商国产`NPU`；存在约`3% ~ 10%`转发开销 |
| **内核态驱动拦截** | 阿里云`cGPU`、腾讯云`qGPU` | 在宿主机`Linux`内核插入私有驱动模块，直接劫持容器发往设备文件的`ioctl`、`mmap`系统调用实现显存与时间片管控 | 性能损耗较低（`<5%`）；但**闭源绑定特定云底座，强耦合内核与驱动版本，自建集群引入易引发内核崩溃与合规风险** |
| **芯片级硬件物理分区** | 官方`NVIDIA MIG` | 直接在`GPU`硅片内部将`SM`阵列、`L2 Cache`、交叉开关与`HBM`显存通道物理切割为完全绝缘的独立硬件实例 | **算力、显存带宽与故障实现硬件级物理隔离**，无软件虚拟化转发损耗；仅支持`A100 / H100 / H20 / B200`等特定高端卡且切分档位固定 |
| **`Hypervisor`虚机层** | `NVIDIA vGPU (GRID / vCS)` | 基于硬件`SR-IOV`（单根`I/O`虚拟化）配合`KVM / VMware`向独立客户虚拟机（`Guest VM`）交付虚拟显卡 | 虚拟机级强安全边界；但需额外部署虚机底座且**按卡按年收取商业`License`授权费**，纯容器训推集群极少采用 |

:::warning 警惕“跨网络远程GPU调用（Remote GPU）”选型误区
除本地单机切分外，部分早期方案尝试通过网络转发`CUDA API`（如`rCUDA`），让无卡`CPU`节点远程调用其他服务器上的空闲`GPU`。在大模型与实时小模型推理场景下，**跨网远程`GPU`调用几乎不具备生产可行性**：`PCIe Gen5 x16`本地总线双向带宽高达`128 GB/s`且延迟低至亚微秒级，一旦改走常规网络远程传输高频张量与同步信号，网络延迟往往比小算子本身的计算耗时还高出一个数量级，导致吞吐断崖式暴跌。生产环境务必坚持**计算进程与所分配的`GPU`同机本地驻留**。
:::

## 五大主流共享与虚拟化路线对比

![Time-Slicing、CUDA MPS、NVIDIA MIG、CNCF HAMi与vGPU五大路线七维工程评估矩阵、HGX对比Ada PCIe硅片约束与异构千卡分池选型原则](https://johng.cn/assets/images/image-3-dafe19d6730ff7b4d0b7e94c115f3d62.webp)

### 五大路线形态与七维工程评估矩阵

聚焦容器化千卡智算集群的真实落地选项，除默认单进程独占（`Single Process`）外，`NVIDIA`官方生态与云原生开源社区形成了五大主流并发与虚拟化形态：

![NVIDIA GPU五种主流并发与虚拟化技术形态总览：从单进程独占、CUDA MPS多进程合并、Time-Slicing时间片轮转到MIG硬件多实例与Hypervisor级vGPU虚拟化](https://johng.cn/assets/images/image-cf37e3dc8104480f10c65c10345a403e.webp)

我们将这五大方案在生产选型中最关键的七个工程维度汇总对照如下：

| 评估维度 | `Time-Slicing` | `CUDA MPS (Volta+)` | `NVIDIA MIG` | 用户态`API`拦截 (`HAMi`) | 虚机级`NVIDIA vGPU` |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **算力隔离能力** | 弱（时间片争抢） | 中（支持`SM`线程上限） | **极强（物理独占`SM`）** | 中（算子发射动态节流） | 强（虚拟化调度隔离） |
| **显存硬隔离** | **无（共享全卡易互挤）** | 支持静态环境变量限额 | **极强（独立物理`HBM`）** | **强（驱动入口硬拦截）** | **极强（独立虚机显存）** |
| **故障隔离边界** | 弱（`OOM`相互波及） | **较弱（单客崩溃全卡重置）** | **极强（硬件级故障隔离）** | **强（进程崩溃互不传染）** | **极强（`VM`边界隔离）** |
| **分卡粒度弹性** | 整数倍超卖（`2~8`份） | 整数份均分或自定义比例 | **固定硬件预定义档位** | **任意`MB`显存 + `1%`算力** | 固定`vGPU Profile`档位 |
| **监控可观测性** | 仅节点整卡级指标 | 弱（归集于`MPS Server`） | **强（支持`GI/CI`实例级）** | **强（内置容器级监控）** | 强（宿主机与虚机双视角） |
| **适用硬件门槛** | 全部`CUDA GPU` | 计算能力`>= 7.0`主流卡 | **仅`A100/H100/H20/B200`等** | 全部`NVIDIA GPU`及国产`NPU` | 指定数据中心卡 + **付费许可** |
| **典型适用场景** | **内部互信轻量交互调试** | **同租户高并发小模型推理** | **高端卡多租户强`SLA`生产池** | **通用`PCIe`与国产卡共享池** | 公有云售卖`VM`与`3D VDI` |

### 物理加速卡硬件形态对切卡路线的刚性约束

在制定集群切卡方案前，必须先盘清机柜内物理加速卡的芯片家族。常见的八卡`HGX`（`NVIDIA`多卡高速互联基板）`H100 / H200 / H20 / B200`（以及工作站卡`RTX PRO 6000 Blackwell`）硅片内置了硬件`MIG`分区控制器，可原生开启物理拆卡；而在弹性辅助算力池广泛采购的低功耗`PCIe`推理卡——如下方单槽免外接供电、`72W`低功耗的**`NVIDIA L4 Tensor Core GPU`**（以及双槽`350W`的`L40S`），基于`Ada Lovelace`架构打造，**芯片硅片内并未集成硬件`MIG`单元（执行`nvidia-smi mig -lgip`会直接提示不支持）**：

![广泛用于轻量级推理与视频处理的NVIDIA L4半高半长单槽PCIe加速卡实物：配备金色被动散热鳍片与72W低功耗PCIe接口，硬件不支持MIG物理拆卡，需依赖Time-Slicing、MPS或软件vGPU实现多容器共享](https://johng.cn/assets/images/image-1-2de8ee0bd483e9e3336a781d62fedbc9.webp)

这就决定了异构千卡集群绝不能用单一方案通吃全场，必须**因卡制宜、按池分级**。

对应上述分池互补定位，**本专栏在`GPU`虚拟化切分与动态资源分配专题中按“由轻到重、按池覆盖”的路线逐一展开实操**：本篇后半段先落地零侵入基线**`Time-Slicing`**，后续专题文章依次单篇拆解**`CUDA MPS`**、**`NVIDIA MIG`**、**`CNCF HAMi`**与原生**`Kubernetes DRA`**；商业许可虚机级`NVIDIA vGPU`与云厂商闭源内核态方案（`cGPU / qGPU`）在本专栏仅作架构对照，不展开实操。

:::info 延伸阅读
若需进一步查阅各方案在算力、显存与故障三维度星级评分与早期方案调研细节，可参考站内总结文档[GPU Share常见技术方案](https://johng.cn/ai/gpu-share-solutions)与[vGPU介绍及主流方案对比](https://johng.cn/ai/vgpu-introduction-and-comparison)。
:::

## 零侵入基线：Time-Slicing轮转切卡实践

![Time-Slicing硬件时间片轮转与共享显存池机理、renameByDefault防误调三项防呆参数及Ubuntu 26.04单节点32槽位动态切卡验收流程](https://johng.cn/assets/images/image-4-8db5123e9352d92200d3314bda5b1d6b.webp)

在五大路线中，官方`Device Plugin`原生自带的**`Time-Slicing`（时间片轮转）**零额外组件、零业务侵入，是内部互信开发调试节点快速提升容器承载密度的轻量化基础方案。

### 时间片轮转机理与三项防呆参数

如下图所示，`Time-Slicing`本质上是“控制面配额超卖 + 硬件时间片轮流执行”：`Device Plugin`把`1`张物理卡向`Kubelet`虚报为`replicas`份逻辑槽位；多个容器各自持有独立的`CUDA Context`并在同一块物理显存池中自由申请空间，`GPU`硬件调度引擎按毫秒级时间片依次轮流切换执行`T1 → T2 → T3 → T4`的任务：

![Time-Slicing时间片轮转共享机制：多个进程按固定时间片轮流独占GPU计算单元执行任务，但底层共享同一块未隔离的物理显存池](https://johng.cn/assets/images/image-4-a6f8994fb4fcf85c37a0717aefe9d374.webp)

由于`Time-Slicing`既不限制单容器显存上限，每次切换上下文又要挂起和恢复整个`GPU`寄存器状态（单卡并发超过`4`份时尾延迟明显抖动），生产配置必须通过`ConfigMap`实施**“全局默认整卡独占、仅特定开发节点打标开启”**的策略，并严格锁死三项防呆参数：

| 核心配置参数 | 常用参考值 | 工程作用与防误调度价值 |
| :--- | :---: | :--- |
| **`replicas`** | `4`（开发池常设为`2~4`） | 声明单张物理卡对外虚拟出的逻辑共享槽位数；例如`8`卡节点设为`4`后将暴露`32`份逻辑共享配额 |
| **`renameByDefault`** | **`true`** | 开启后共享资源名自动从`nvidia.com/gpu`重命名为**`nvidia.com/gpu.shared`**，避免要求独占`80GB`整卡的训练任务误把`1/4`时间片当成整卡调度而触发`OOM`的事故 |
| **`failRequestsGreaterThanOne`** | **`true`** | 强制拦截单容器一次申请超过`1`份切片的请求；申请`2`份时间片仍共享同一张卡且不会获得翻倍显存或并发加速，开启拦截可避免配额虚占与语义混淆 |

### 基于Ubuntu 26.04启用Time-Slicing并验证生效

延续我们在[双Operator自运维实战](https://johng.cn/ai/thousand-gpu-cluster/nfd-gpu-operator-and-network-operator-practice)中搭建的`Ubuntu 26.04 LTS`（`Kubernetes v1.35` + `GPU Operator v26.3.0`）集群，在管理节点创建包含默认整卡独占（`default`）与`4`倍时间片轮转（`time-slicing-4x`）的策略字典`gpu-sharing-configs.yaml`：

```yaml
# gpu-sharing-configs.yaml —— 全局默认维持整卡独占，按节点标签动态启用 4 倍 Time-Slicing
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
```

下发该配置字典并关联至`ClusterPolicy`，随后仅挑选一台`8`卡`PCIe`开发节点`gpu-pcie-dev-01`打标签动态切换为`4`倍时间片模式：

```bash
# 1. 下发共享策略 ConfigMap 并绑定至全局 ClusterPolicy（全局默认保持 default 整卡模式，不影响训练池）
kubectl apply -f gpu-sharing-configs.yaml

kubectl patch clusterpolicy cluster-policy -n gpu-operator --type=merge \
  -p '{"spec": {"devicePlugin": {"config": {"name": "gpu-sharing-configs", "default": "default"}}}}'

# 2. 定向将单台 8 卡开发测试节点切换为 time-slicing-4x（8 × 4 = 32 个逻辑共享槽位）
kubectl label node gpu-pcie-dev-01 nvidia.com/device-plugin.config=time-slicing-4x --overwrite

# 3. 等待约 15 秒后核验 GFD 自动同步的共享策略标签与 nvidia.com/gpu.shared 可分配账本
kubectl get node gpu-pcie-dev-01 -o json | jq '{
  sharingStrategy: .metadata.labels["nvidia.com/gpu.sharing-strategy"],
  replicasPerGPU: .metadata.labels["nvidia.com/gpu.replicas"],
  allocatableSharedGPU: .status.allocatable["nvidia.com/gpu.shared"]
}'
```

确认输出`sharingStrategy: "time-slicing"`且`allocatableSharedGPU: "32"`后，提交一个声明`nvidia.com/gpu.shared: 1`的测试`Pod`核验容器内物理显存视图：

```yaml
# pod-timeslicing-verify.yaml —— 验证消费 nvidia.com/gpu.shared 分片及容器内真实整卡显存视图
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

执行`kubectl apply -f pod-timeslicing-verify.yaml && kubectl logs timeslicing-slice-check`，容器即可秒级拿到切片并打印对应物理卡`UUID`与整卡物理显存容量。由于`Time-Slicing`底层无显存硬限额，算法团队在共享调试节点运行脚本时，务必配合框架参数（如`torch.cuda.set_per_process_memory_fraction(0.25)`或`vLLM`的`--gpu-memory-utilization 0.22`）自觉约束单进程显存水位。

## 千卡集群分池选型建议与总结

纵览整座异构千卡智算集群，细粒度切卡共享的核心选型原则是**结合隔离诉求、业务形态与硬件芯片家族分层匹配**：

1. **内部互信轻量交互调试池（可选用`Time-Slicing`）**：依托`GPU Operator`配置`renameByDefault: true`暴露`nvidia.com/gpu.shared`，在不修改业务代码的前提下快速实现`2 ~ 4`倍开发容器复用。
2. **同业务线多副本小模型在线推理池（可选用`CUDA MPS`）**：将时间片串行切换升级为`SM`空间级并发并补齐静态显存上限，充分提升单卡算力吞吐。
3. **支持`MIG`卡型的多租户强`SLA`生产推理池（可选用硬件`NVIDIA MIG`）**：在`H20 / H100 / H200 / B200`节点池通过芯片级物理通路隔离，有效避免跨租户带宽争抢与故障扩散。
4. **通用`PCIe`（`L4 / L40S`）与国产异构卡多租户共享池（可选用`CNCF HAMi`）**：利用纯用户态`CUDA Driver API`劫持填补无硬件`MIG`板卡的`MB`级显存硬隔离空白，并在新一代拓扑敏感池逐步结合原生`Kubernetes DRA`实现结构化编排。

## 参考资料

- [NVIDIA GPU Operator Official Documentation: Time-Slicing GPUs in Kubernetes](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-sharing.html)
- [NVIDIA Technical Blog: Improving GPU Utilization in Kubernetes](https://developer.nvidia.com/blog/improving-gpu-utilization-in-kubernetes/)
- [CNCF Cloud Native AI Whitepaper: GPU Sharing and Virtualization Patterns](https://www.cncf.io/reports/cloud-native-artificial-intelligence-whitepaper/)
