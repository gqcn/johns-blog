---
title: "24 | CUDA MPS原理与切卡实践：Volta+空间并发、故障边界与并发推理落地"
url: "https://johng.cn/ai/thousand-gpu-cluster/cuda-mps-architecture-and-sharing-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/cuda-mps-architecture-and-sharing-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.3 GPU虚拟化切分与动态资源分配"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-11"
description: "时间片轮转在小模型多进程并发推理下频繁触发GPU上下文切换抖动，难以榨干流式多处理器空间算力。剖析Volta+代际CUDA MPS硬件队列直通并发机理、算力显存配额与故障传染红线，基于Ubuntu 26.04落地MPS切卡实践。"
keywords: ["千卡集群实战", "CUDA MPS", "Multi-Process Service", "空间并发", "Volta MPS", "MPS Control Daemon", "MPS Server", "CUDA_MPS_ACTIVE_THREAD_PERCENTAGE", "CUDA_MPS_PINNED_DEVICE_MEM_LIMIT", "显存配额限制", "算力线程上限", "故障爆炸半径", "GPU Operator切卡", "nvidia-compute-utils", "小模型并发推理", "Ubuntu 26.04 LTS"]
---

# 24 | CUDA MPS原理与切卡实践：Volta+空间并发、故障边界与并发推理落地

## 小模型并发为何需要CUDA MPS

![RAG与多模态专精小模型低SM占用特征、Time-Slicing时分串行下八成算力空转与上下文切换尾延迟痛点及CUDA MPS空间级并发加速机理](https://johng.cn/assets/images/image-674b8c10a274f584e49f48ca90c0e6d6.webp)

在知识库检索增强（`RAG`）与多模态预处理流水线中，集群往往需要常驻大批`Embedding`向量编码、`BGE Reranker`重排、`Whisper`语音识别或`0.5B ~ 3B`意图分类小模型。这类专精小模型具有鲜明的**“算子网格小、单步计算轻”**特征：单个推理请求下发的`CUDA Kernel`往往只能填满一张`NVIDIA L40S`或`H20`上不到`20%`的`SM`（流式多处理器）计算单元。

如果使用上一篇介绍的`Time-Slicing`（时间片轮转）在同一张物理卡上并排运行`4`个小模型推理副本，会立刻撞上两道性能瓶颈：

1. **单个时间片内`80%`算力依旧空转**：`Time-Slicing`本质是“时分串行独占”——在属于进程`A`的那几毫秒时间片内，进程`B`、`C`、`D`必须全部挂起等待；而进程`A`自身算子太小，难以充分利用整卡上百个`SM`，导致每个时间片内仍有大片硬件计算单元闲置。
2. **高频上下文切换推高`P99`尾延迟**：每当时间片到期切换进程，`GPU`硬件必须暂停当前流水线、将成千上万个寄存器与`L1`状态保存至显存再恢复下一个进程的`CUDA Context`。单卡并发达到`4 ~ 8`个推理进程时，频繁的上下文切换抖动会让线上`P99`响应延迟急剧恶化。

要让多个独立进程的`CUDA Kernel`**在同一微秒并肩跑在同一张卡的不同`SM`核心上**，显著降低时间片切换开销，就需要启用`NVIDIA`官方提供的软件级空间并发引擎——**`CUDA MPS`（`Multi-Process Service`，多进程服务）**。

## CUDA MPS架构演进与空间并发机理

![Pre-Volta对比现代Volta+架构独立虚拟地址直通硬件WorkQueues机理、三角色协同拓扑及GPU Operator自动注入四项算力与显存配额环境变量](https://johng.cn/assets/images/image-1-347c8f06464bf676b84b58029543e32b.webp)

`CUDA MPS`位于`CUDA Driver API`运行时层，通过引入守护服务将多个客户端进程的硬件调度上下文合并，从而把底层的“时分轮转（`Temporal Multiplexing`）”转化为“空分并发（`Spatial Multiplexing`）”。

### Pre-Volta对比现代Volta+硬件队列直通架构

如下图所示，`CUDA MPS`在硬件微架构演进中经历过一次质的飞跃：早期`Pre-Volta`（如`Pascal`及更早代际）必须在宿主机`CPU`侧由`MPS Server`中转混杂所有客户端命令流，且多客户端共享同一块`GPU`虚拟地址空间，极易发生指针越界互踩；而从`Volta`延续至**`Ampere / Ada Lovelace / Hopper / Blackwell`的现代`Volta+ MPS`架构**，已经在芯片硬件层原生打通了独立地址空间与直通工作队列：

![Pre-Volta与现代Volta+架构下CUDA MPS多进程并发执行原理对比：右侧现代架构下各客户端拥有隔离的GPU虚拟地址空间并直通硬件WorkQueues实现SM空间级真并发](https://johng.cn/assets/images/image-2-602f1ed73f17c4a8.webp)

在现代`Volta+`显卡（计算能力`>= 7.0`）上，`MPS`由三个核心角色协同运转：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 440, "nodeSpacing": 18, "rankSpacing": 32, "padding": 14}}}%%
flowchart LR
    Daemon["① MPS Control Daemon<br/>宿主机/守护容器监听 /mps 命名管道<br/>按客户端 UID 按需派生 MPS Server"] ==> Server["② MPS Server 守护进程<br/>维护合并后的共享 GPU 硬件上下文<br/>仲裁客户端显存与 SM 线程上限配额"]
    Client["③ 多个容器 MPS Client<br/>libcuda.so 自动探测管道接入<br/>各自拥有独立 GPU 虚拟地址空间"] ==>|"建连握手与鉴权"| Daemon
    Client ==>|"绕过 Server CPU 中转！<br/>直投硬件专属 WorkQueues"| GPU["物理 GPU SM 阵列<br/>同时拼合执行 A/B/C 算子"]
    Server -.->|"分配硬件队列槽位"| GPU
```

1. **`MPS Control Daemon`（控制守护进程）**：驻留在节点后台管理全局`/mps`命名管道（`Named Pipe`）。当第一个`CUDA`客户端启动时，守护进程校验其`Linux UID`并自动拉起对应的`MPS Server`（单张物理`GPU`在`Volta+`架构下最多支持并发接入**`48`个`MPS Client`**）。
2. **`MPS Server`（共享上下文服务端）**：代持统一的`GPU`硬件上下文，负责管理控制面连接与硬件资源划拨，不再充当繁重的数据面算子转发中介。
3. **`MPS Client`（业务容器进程）**：业务代码无需任何修改，容器内`libcuda.so`一旦检测到`CUDA_MPS_PIPE_DIRECTORY`管道存在，便自动转为`MPS`客户端模式——**每个客户端独占隔离的`GPU`虚拟地址空间，并绕过`MPS Server`直接向`GPU`硬件专属工作队列（`WorkQueues`）投递`Kernel`与拷贝任务**，实现接近零额外延迟的`SM`空间拼合执行！

### GPU Operator下的MPS算力与显存配额控制

在`Kubernetes`环境中，通过`NVIDIA GPU Operator`启用`MPS`分片策略后，节点会自动拉起配套守护容器`nvidia-device-plugin-mps-control-daemon`，不仅自动完成容器间`/mps`管道与`/dev/shm`（POSIX共享内存）挂载，还会按声明的切片倍数（例如`replicas: 4`四等分一张`48GB L40S`）**自动为每个业务容器计算并注入核心配额环境变量**：

| `MPS`核心控制环境变量 | `replicas: 4`时的自动注入示例 | 底层控制机理与工程作用 |
| :--- | :--- | :--- |
| **`CUDA_MPS_PIPE_DIRECTORY`** | `"/mps"` | 指定容器内`libcuda.so`连接节点`MPS Control Daemon`的宿主机共享通信管道目录 |
| **`CUDA_MPS_ACTIVE_THREAD_PERCENTAGE`** | `"25"` | 限制单个客户端容器最多同时使用单卡**`25%`的硬件活跃`Warp`线程槽位**，防止单副本突发大算子饿死同卡邻居 |
| **`CUDA_MPS_PINNED_DEVICE_MEM_LIMIT`** | `"0=12G"`（按物理总显存`1/4`折算） | 在`MPS`层硬性封顶单客户端在第`0`号可见卡上可申请的设备显存上限；超额申请时立即向该进程返回`OOM`，保护全卡显存池 |
| **`CUDA_MPS_LOG_DIRECTORY`** | `"/var/log/mps"` | 记录客户端连接握手、上下文创建及致命硬件异常状态切换日志，供平台排障审计 |

## MPS三大生产红线与隔离局限

![CUDA MPS单客户端致命异常触发全卡FAULT连坐扩散链、线程软封顶无带宽预留与NVML进程监控归集盲区及同团队成熟小模型生产准入边界](https://johng.cn/assets/images/image-2-40be1e99182b1f86c52d22b0e61c80ea.webp)

尽管现代`Volta+ MPS`补齐了独立虚拟地址空间与显存上限，吞吐表现往往比`Time-Slicing`高出`30% ~ 80%`（据`NVIDIA`官方多实例并发基准实测，单卡合并吞吐可提升`1.3x ~ 1.8x`），但在架构设计上仍存在**三项需要重点关注的生产限制**：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 440, "nodeSpacing": 16, "rankSpacing": 30, "padding": 14}}}%%
flowchart LR
    Bug["客户端 A 算子 Bug<br/>触发非法访存或越界异常"] ==> Fault["MPS Server 置为 FAULT 状态<br/>无法精准剥离单一肇事硬件队列<br/>拒绝新连接 (SERVER_NOT_READY)"] ==> Kill["同卡无辜客户端 B / C 连坐报错<br/>收到致命异常被迫全部退出后<br/>Server 方能销毁重建 GPU 上下文"]
```

1. **致命硬件异常“全卡连坐”（`Error Containment`边界较弱）**：
   虽然各客户端虚拟地址彼此独立，但底层合并共享了硬件异常状态机。一旦同卡上的客户端`A`因自定义算子`Bug`触发非法内存访问（`Illegal Memory Access`）等致命`GPU`硬件异常，`MPS`无法单独摘除客户端`A`而不影响正在并跑的硬件队列——此时`MPS Server`会将整张`GPU`标记为`FAULT`故障态（甚至若某客户端跨占了`GPU 0`与`GPU 1`，故障会传染至所有关联卡），**同卡上完全无辜的客户端`B`、`C`都会连带收到致命硬件错误中断请求**，且必须等待所有关联客户端进程全部退出后，`MPS Server`才能重置恢复！
2. **算力上限属于“软封顶”而非专属物理`SM`预留**：
   `NVIDIA`官方文档明确指出：`Setting the limit does not reserve dedicated resources`。设置`25%`线程上限仅限制并发活跃线程比例，并未像硬件`MIG`那样物理隔离`SM`、`L2 Cache`与`HBM`显存控制器带宽；遇到极度访存密集型算子同卡争抢带宽时，彼此之间仍会产生尾延迟干扰。
3. **宿主机侧进程级细粒度监控盲区**：
   在宿主机执行`nvidia-smi`或通过传统`NVML`接口查询进程列表时，所有业务容器的计算与显存占用都会被归集显示在同一个`nvidia-cuda-mps-server`守护进程名下，难以直接从驱动层拆分单个客户端容器的瞬时`SM`利用率。

:::warning MPS生产准入边界
**应避免将`CUDA MPS`用于不可信多租户混跑、算法探索调试（`Jupyter`）或频繁改写算子阶段的实验任务**。`MPS`更适合的落地场景相对明确：**同一业务团队名下、镜像与算子经过充分验证的同构小模型多副本在线推理服务**（并且单机多用户场景需注意`GPU Operator`的`MPS`守护进程以同一`UID`上下文协同运行）。
:::

## 基于Ubuntu 26.04落地MPS并发切卡实践

![Ubuntu 26.04裸机驱动对齐nvidia-compute-utils-595前置避坑、八卡L40S节点动态激活32份MPS共享槽位及25%线程与12288M显存配额验收](https://johng.cn/assets/images/image-3-2e38f6460500f164f54f8e0772241f4a.webp)

下面我们在`Ubuntu 26.04 LTS`（`Kubernetes v1.35` + `GPU Operator v26.3.0` + 裸机预装`R595`开源驱动基线）集群中，挑选一台配备`NVIDIA L40S`（或`L4`）的`8`卡`PCIe`推理服务器`gpu-pcie-inf-01`，完整落地`4`倍`MPS`空间并发切卡与配额验收。

### 核验宿主机工具包并排空存量负载

在裸机预装驱动模式下，有一处极易踩坑的前置检查：`GPU Operator`拉起的`mps-control-daemon`依赖宿主机驱动配套工具包中的`nvidia-cuda-mps-control`二进制程序；若装机时只装了内核模块而漏装`compute-utils`，守护容器会陷入`CrashLoopBackOff`。同时切换节点共享模式前，必须确保该节点无在途占用`GPU`的业务`Pod`：

```bash
# 1. 登录目标 Ubuntu 26.04 推理节点（gpu-pcie-inf-01），确认 MPS 控制二进制与 R595 驱动严格对齐就位
which nvidia-cuda-mps-control || sudo apt-get update && sudo apt-get install -y nvidia-compute-utils-595

# 2. 在管理节点安全排空目标推理节点上的存量业务 Pod（DaemonSet 除外）
kubectl drain gpu-pcie-inf-01 --ignore-daemonsets --delete-emptydir-data
```

### 下发MPS共享策略并切换节点标签生效

扩充`gpu-operator`命名空间下的`gpu-sharing-configs`配置字典，新增开启资源重命名防呆（`renameByDefault: true`）的`mps-inference-4x`策略，并为`gpu-pcie-inf-01`恢复调度及打标激活：

```yaml
# gpu-sharing-mps-patch.yaml —— 在共享策略字典中定义 4 倍 MPS 空间并发策略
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
```

```bash
# 1. 更新 ConfigMap，恢复节点可调度状态并切换标签至 mps-inference-4x
kubectl apply -f gpu-sharing-mps-patch.yaml
kubectl uncordon gpu-pcie-inf-01
kubectl label node gpu-pcie-inf-01 nvidia.com/device-plugin.config=mps-inference-4x --overwrite

# 2. 核验 gpu-operator 已自动在该节点拉起 mps-control-daemon 守护 Pod
kubectl get pods -n gpu-operator -l app=nvidia-device-plugin-mps-control-daemon \
  --field-selector spec.nodeName=gpu-pcie-inf-01

# 3. 核验节点 GFD 标签已标记 mps.capable=true，且暴露出 8 × 4 = 32 份 nvidia.com/gpu.shared 配额
kubectl get node gpu-pcie-inf-01 -o json | jq '{
  sharingStrategy: .metadata.labels["nvidia.com/gpu.sharing-strategy"],
  mpsCapable: .metadata.labels["nvidia.com/mps.capable"],
  allocatableSharedGPU: .status.allocatable["nvidia.com/gpu.shared"]
}'
```

### 部署并发验证Pod检验自动配额注入与服务端状态

当看到`sharingStrategy: "mps"`、`mpsCapable: "true"`且`allocatableSharedGPU: "32"`后，提交一个申请`nvidia.com/gpu.shared: 1`的验证`Pod`，实地检查容器内部自动注入的`MPS`管道挂载、算力百分比与显存硬上限：

```yaml
# pod-mps-verify.yaml —— 验证单卡 1/4 MPS 切片自动注入的 25% SM 线程上限与 1/4 显存封顶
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
      command: ["bash", "-c"]
      args:
        - |
          echo "=== 1. 检查 GPU Operator 自动注入的 CUDA_MPS 配额环境变量 ==="
          env | grep CUDA_MPS | sort
          echo "=== 2. 检查 /mps 控制管道挂载与 GPU 连通性 ==="
          ls -la /mps && nvidia-smi -L
      resources:
        limits:
          nvidia.com/gpu.shared: 1
```

执行验收命令观察容器输出：

```bash
kubectl apply -f pod-mps-verify.yaml && sleep 5 && kubectl logs mps-slice-check
```

终端日志将清晰输出自动折算后的`1/4`硬配额参数：
- `CUDA_MPS_ACTIVE_THREAD_PERCENTAGE=25`
- `CUDA_MPS_PINNED_DEVICE_MEM_LIMIT=0=12288M`（以`48GB`显存四等分为例）
- `CUDA_MPS_PIPE_DIRECTORY=/mps`

这证明业务容器无需改动一行代码或手工拼接启动脚本，只要声明`nvidia.com/gpu.shared: 1`，就能透明接入硬件直通队列获得`SM`空间并发加速。

:::info 延伸阅读
若需了解在非`Kubernetes`裸机环境下手工通过`echo start_server -uid ... | nvidia-cuda-mps-control`配置守护进程的操作细节，可参考站内实操记录[GPU Share MPS与MIG具体操作步骤](https://johng.cn/ai/gpu-share-mps-mig)。
:::

## 总结

围绕高密度小模型并发推理诉求，`CUDA MPS`在官方软件共享体系中提供了介于时间片轮转与硬件分区之间的并发加速能力：

1. **变“时间片轮流干等”为“硬件队列空间并发”**：依托现代`Volta+`架构的独立虚拟地址空间与硬件`WorkQueues`直通机制，`MPS`大幅降低了`Time-Slicing`频繁切换上下文的延迟抖动，让多个轻量推理副本同时利用闲置`SM`阵列。
2. **用`GPU Operator`实现零侵入配额下发**：开启`renameByDefault: true`并确保`Ubuntu 26.04`宿主机装妥匹配的`nvidia-compute-utils`工具包后，平台可按`replicas`份数自动注入`CUDA_MPS_ACTIVE_THREAD_PERCENTAGE`与`CUDA_MPS_PINNED_DEVICE_MEM_LIMIT`双限额。
3. **正视同卡`FAULT`故障连坐边界**：牢记单客户端致命算子异常会导致同卡全部`MPS`客户端集体中断重置的机制局限，将其严格限定在同业务线成熟在线小模型副本池；而一旦迈入多团队不可信混跑或严苛`SLA`生产场景，则需结合硬件条件升级至芯片级物理隔离的硬件拆卡方案或具备显存硬隔离能力的用户态虚拟化方案。

## 参考资料

- [NVIDIA Multi-Process Service (MPS) Official Architecture & Deployment Guide](https://docs.nvidia.com/deploy/mps/index.html)
- [NVIDIA GPU Operator Documentation: GPU Sharing with CUDA MPS in Kubernetes](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-sharing.html)
- [NVIDIA Developer Blog: Maximizing Throughput with Multiple Simulations per GPU Using MPS and MIG](https://developer.nvidia.com/blog/maximizing-gromacs-throughput-with-multiple-simulations-per-gpu-using-mps-and-mig/)
