---
title: "27 | Kubernetes DRA原理与实践：动态资源分配架构、CEL筛选与拓扑编排"
url: "https://johng.cn/ai/thousand-gpu-cluster/kubernetes-dra-architecture-and-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/kubernetes-dra-architecture-and-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.3 GPU虚拟化切分与动态资源分配"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-11"
description: "传统Device Plugin仅支持哑整数计数且选节点与选卡两阶段割裂，难以表达属性筛选、多Pod按需共卡与跨设备拓扑约束。解析Kubernetes v1.35 DRA四大原语、切卡资源上报与多Pod共卡流程并落地实战。"
keywords: ["千卡集群实战", "Kubernetes DRA", "Dynamic Resource Allocation", "动态资源分配", "resource.k8s.io/v1", "Structured Parameters", "ResourceSlice", "DeviceClass", "ResourceClaim", "ResourceClaimTemplate", "CEL表达式过滤", "matchAttribute", "CDI容器设备接口", "nvidia-dra-driver-gpu", "GpuConfig共享配置", "多Pod共享GPU", "reservedFor引用计数", "跨容器共享GPU", "Ubuntu 26.04 LTS"]
---

# 27 | Kubernetes DRA原理与实践：动态资源分配架构、CEL筛选与拓扑编排

## 传统Device Plugin的三大天花板

![传统Device Plugin哑整数账本、两阶段盲盒选卡与静态切卡无法共卡的三大天花板及向Kubernetes v1.35稳定版DRA的架构演进](https://johng.cn/assets/images/image-ab9fb72c31216ff4f3d55d484549886a.webp)

无论是官方`GPU Operator`还是第三方虚拟化扩展，过去近十年间`Kubernetes`纳管异构加速芯片始终构建在`2017`年诞生的传统**`Device Plugin`（设备插件）框架**之上。这套最初仅面向“给单个容器分配正整数张独立显卡”设计的极简接口，在迈入千卡异构超节点时代后，正暴露出三道靠外挂补丁难以根治的**结构性天花板**：

1. **“哑整数”标量账本丧失硬件属性表达力**：
   传统`Device Plugin`只能向`APIServer`汇报诸如`nvidia.com/gpu: 8`的扁平整数计数器。用户根本无法用原生`Kubernetes`语法声明“我要申请`2`张单卡显存`>= 80 GiB`且计算能力`>= 9.0`的加速卡”，平台被迫在节点上堆砌几十个杂乱的自定义`Node Label`勉强拼凑过滤条件。
2. **控制面选节点与单机选设备“两阶段盲盒割裂”**：
   中心`kube-scheduler`在调度时看不见节点内部每张卡的具体拓扑状态，只能看整数余额够不够就把`Pod`盲派到某台机器上；等`Pod`落地后才由单机`Kubelet`临时决定挑哪几张物理卡。一旦节点内剩余闲置卡分属不同`NUMA`（非统一内存访问架构）域无法满足亲和要求，就会当场触发准入拒收（`TopologyAffinityError`）甚至陷入反复调度失败风暴！
3. **静态切卡与业务割裂，跨容器/跨Pod共卡及超芯片拓扑无解**：
   传统`Device Plugin`分配粒度被死死焊在“单个容器独占一个整数槽位”级别——即便配合前文介绍的`Time-Slicing`或`CUDA MPS`开启切卡，也只能靠管理员预先在节点级`ConfigMap`静态硬编码切分策略，并通过**把`1`张物理卡谎报为`replicas: 4`张假整数虚拟卡**来变相欺骗调度器；既无法随业务任务动态指定显存与算力配额，也无法让同一`Pod`的多容器或一组协作任务`Pod`原生指向同一张真实物理卡（两边各写`gpu: 1`会直接扣掉`2`张槽位！）。面对如下方**`NVIDIA GH200 Grace Hopper`**（`ARM CPU`与`H200 GPU`通过`900 GB/s NVLink-C2C`片间高速总线紧耦合）或“强制所选`GPU`与`400G RDMA`网卡挂在同一颗`PCIe Root Complex`根复合体下”的跨驱动联合求解诉求，各自为政的独立`Device Plugin`更是束手无策：
  ![需要跨设备精细属性表达与一致性拓扑编排的新一代异构硬件代表NVIDIA GH200 Grace Hopper超级芯片模组实物：左侧72核Grace CPU与右侧Hopper HBM3e GPU通过片间高速总线紧耦合集成在同一基板上](https://johng.cn/assets/images/image-2-aa2eb793b9e3a7df4618fffb632153db.webp)

为了从根源上终结这套修修补补的整数插件模型，**`Kubernetes v1.35`已将新一代异构硬件编排标准——动态资源分配（`Dynamic Resource Allocation, DRA`，核心`API`组`resource.k8s.io/v1`）正式推入`GA`（通用正式可用）稳定版并默认开启**！

## Kubernetes v1.35稳定版DRA架构与核心原语

![类比PVC的Kubernetes v1.35 DRA四大核心原语、切卡上报至多Pod共享CDI挂载闭环及与Device Plugin和HAMi的六维定位对比](https://johng.cn/assets/images/image-1-085670d809852e3ea421bd8f8b139686.webp)

现代`DRA`（基于`Structured Parameters`结构化参数模型）的核心变革在于：**把原本藏在单机黑盒里的每张硬件设备全维属性，全量上浮暴露给`Kubernetes`中心控制面**，让原生调度器在中心端直接完成“选节点 + 挑具体物理卡 + 跨设备拓扑对齐”的一次性原子落槌！

### 类比持久化存储PVC看懂DRA四大核心对象

如果你熟悉`Kubernetes`持久化存储体系（`StorageClass + PV + PVC`），只需`1`分钟类比即可彻底贯通`resource.k8s.io/v1`的四大核心资源对象与端到端工作流：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 450, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14}}}%%
flowchart LR
    Slice["① ResourceSlice（硬件底牌）<br/>节点 DRA Kubelet Plugin 自动上报<br/>每张卡的显存、架构、UUID 与 NUMA/PCIe 属性"] ==> Sched["② K8s v1.35 原生调度器<br/>中心端直接计算 CEL 属性表达式与<br/>matchAttribute 一次性选节点并锁卡"]
    Class["DeviceClass（设备类别）<br/>如 gpu.nvidia.com"] --> Claim["ResourceClaim / Template<br/>业务按属性、拓扑与共享方式申领设备"]
    Claim ==> Sched ==> CDI["③ 节点 CDI 零钩子注入<br/>驱动生成标准 CDI JSON 描述清单<br/>containerd 2.x 原生挂载设备入容器"]
```

| `DRA`核心对象（`resource.k8s.io/v1`） | 类比存储原语 | 维护主体与核心工程职责 |
| :--- | :---: | :--- |
| **`ResourceSlice`** | `PersistentVolume (PV)` | 由各计算节点上的`DRA`驱动插件自动探测并上报至`APIServer`，详尽列出本机每张物理卡的型号、显存字节数、架构版本、`UUID`、`numaNode`及`pcieRoot`等结构化字段 |
| **`DeviceClass`** | `StorageClass (SC)` | 由集群管理员或硬件驱动预置（如`gpu.nvidia.com`），声明某类加速设备的驱动归属选择器与全局默认配置参数 |
| **`ResourceClaim`** | `PersistentVolumeClaim (PVC)` | 一份独立生命周期的硬件申领单，记录调度器选定的具体节点与物理卡号；**天然支持被同一`Pod`的多个容器甚至多个协作`Pod`共同引用共享** |
| **`ResourceClaimTemplate`** | `StatefulSet VolumeClaimTemplates` | 面向`Deployment / Volcano Job`等多副本负载的申领模板，随每个`Pod`创建自动派生专属`ResourceClaim`，并在`Pod`销毁时自动释放回收 |

### 切卡资源上报与多任务申请共享全流程

需要明确的是：**`DRA`本身并不负责底层硬件切卡，它只是一套让异构算力“资源上报更精细、申请定义更灵活、共享绑定更标准”的控制面编排框架**——单卡底层的物理拆分或并发复用，依然由前文介绍的`NVIDIA MIG`、`CUDA MPS`或`Time-Slicing`机制完成。

从底层完成切卡后的资源上报，到上层业务任务按需申领（含多任务`Pod`共享同一张卡）并挂载进容器使用的完整端到端时序如下：

```mermaid
sequenceDiagram
    autonumber
    participant Driver as 节点 DRA 驱动
    participant CP as 控制面 (APIServer/调度器)
    participant Kubelet as 节点 Kubelet
    participant Pod as containerd 与任务容器

    Driver->>CP: 探测整卡或已切好的 MIG 实例，上报结构化 ResourceSlice
    Pod->>CP: 提交 ResourceClaim（按 CEL 筛整卡/MIG 切片，或多 Pod 共指同一 Claim）
    CP->>CP: 锁定设备写入 allocation，以 reservedFor 引用计数并同机亲和调度
    CP->>Kubelet: 下发任务 Pod 与已绑定的 Claim 分配结果
    Kubelet->>Driver: 调用 NodePrepareResources（按需激活 MPS，生成 /var/run/cdi 清单）
    Driver-->>Kubelet: 返回标准 CDI 设备 ID
    Kubelet->>Pod: containerd 解析同一 CDI 清单，将显卡/MIG 句柄与配额挂载入容器
```

把握上述全流程只需抓住三个核心环节：

1. **切卡后的资源如何上报（`ResourceSlice`如实映射）**：若物理卡已通过`MIG`完成硬件切分，节点`DRA`驱动会自动识别并将每个`MIG`切片（对应`mig.nvidia.com`设备类，附带`profile`规格名、精确显存与`NUMA`坐标）与未拆分的整卡（对应`gpu.nvidia.com`）一并作为独立条目写入`ResourceSlice`上报至控制面，无需再像旧插件那样手工拼凑虚拟资源名。
2. **任务如何灵活申请与多`Pod`共卡（`ResourceClaim` + `reservedFor`）**：单任务独占整卡或指定`MIG`切片时，通过`ResourceClaimTemplate`配合`CEL`条件筛选即可；若需让**多个独立任务`Pod`（或同`Pod`多容器）共享同一张卡**，只需共同引用同一份独立创建的`ResourceClaim`（可附带`GpuConfig`透传`MPS / TimeSlicing`并发配额）——调度器仅扣减`1`份设备，自动将所有关联`Pod`亲和调度至同一节点，并通过`status.reservedFor`引用计数管理生命周期（所有共享`Pod`退出后才触发回收）。
3. **底层设备如何注入容器使用（`NodePrepareResources` + `CDI`）**：`Pod`到达节点后，`Kubelet`按`Claim UID`幂等调用驱动`NodePrepareResources`就绪设备（如按单拉起专属`mps-control-daemon`）并写入`/var/run/cdi/*.json`规范文件，随后将返回的**同一个`CDI`设备ID**传给`containerd 2.x`，把目标整卡、`MIG`实例句柄或`MPS`通信管道安全挂载进各个任务容器中使用。

### Device Plugin、HAMi与DRA能力定位矩阵

在当前千卡智算集群的架构演进周期内，传统`Device Plugin`、开源`HAMi`与原生`Kubernetes DRA (v1)`并非简单的一刀切替代关系，而是各自镇守着清晰的工程象限：

| 评估维度 | 传统`Device Plugin` | `HAMi`（用户态`API`劫持） | **`Kubernetes DRA (v1)`** |
| :---: | :---: | :---: | :---: |
| **中心调度器视野** | 仅见节点整数计数器 | 扩展器可见显存与算力切片 | **原生调度器直读每张物理卡全维属性与拓扑** |
| **硬件属性筛选能力** | 仅靠粗粒度静态节点标签 | 专用`Pod`注解匹配型号与显存 | **原生`CEL`（通用表达式语言）按任意字段布尔过滤** |
| **跨设备同域对齐** | 靠单机`Kubelet`事后补救 | 仅限`GPU`内部评分 | **中心调度阶段`matchAttribute`强制跨设备同域** |
| **多容器/多Pod共卡** | 不支持（重复扣减整卡） | 不支持跨`Pod`共享同一卡槽 | **原生一等公民（多容器/多`Pod`绑定同一`Claim`）** |
| **`MB`级任意软切分** | 不支持 | **原生核心强项（全卡型通用）** | 依赖厂商驱动实现（支持`MIG`、`MPS`与时间片参数化） |
| **千卡集群演进定位** | 存量整卡与静态`MIG`稳态基线 | **通用`PCIe`与国产`NPU`软切分常用方案** | **新一代异构算力、精细拓扑对齐与多容器共卡原生方案** |

## Ubuntu 26.04部署NVIDIA DRA驱动实践

![Ubuntu 26.04与Kubernetes v1.35节点关闭旧版设备插件、Helm开启双共享门控部署NVIDIA DRA驱动及ResourceSlice八卡底牌上报核验](https://johng.cn/assets/images/image-3-08f5a2bbfbb584bd546c1f061866614e.webp)

得益于我们在前序章节构建的**`Ubuntu 26.04 LTS` + `Kubernetes v1.35.0`（`resource.k8s.io/v1`稳定版已默认激活）+ `containerd 2.x`（已开启`enable_cdi = true`容器设备接口标准）**现代化基线，现在无需手工修改任何`kube-apiserver`特性门控参数，即可直接部署官方`NVIDIA DRA Driver`（`nvidia-dra-driver-gpu`）！

同样遵循单节点设备管理插件互斥准则，挑选一台已预装`R595`开源驱动的八卡服务器`gpu-node-dra-01`，关闭其旧版`Device Plugin`后通过`Helm`部署`DRA`驱动：

```bash
# 1. 为目标 DRA 节点关闭传统 Device Plugin，并打上专属纳管亲和标签
kubectl label node gpu-node-dra-01 \
  nvidia.com/gpu.deploy.device-plugin=false \
  ai.infra/dra-gpu=enabled \
  --overwrite

# 2. 从 NVIDIA NGC 官方仓库安装 nvidia-dra-driver-gpu
# 同时开启 TimeSlicingSettings 与 MPSSupport 驱动门控，解锁 GpuConfig 共享配置参数透传
helm repo add nvidia https://helm.ngc.nvidia.com/nvidia && helm repo update

helm upgrade --install nvidia-dra-driver-gpu nvidia/nvidia-dra-driver-gpu \
  --version="25.12.0" \
  --namespace nvidia-dra-driver-gpu \
  --create-namespace \
  --set nvidiaDriverRoot=/ \
  --set resources.gpus.enabled=true \
  --set featureGates.TimeSlicingSettings=true \
  --set featureGates.MPSSupport=true \
  --set kubeletPlugin.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].key="ai.infra/dra-gpu" \
  --set kubeletPlugin.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].operator="In" \
  --set kubeletPlugin.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].values[0]="enabled" \
  --wait

# 3. 核验集群已自动注册 gpu.nvidia.com 设备类，且节点已自动上报包含 8 张卡详细底牌的 ResourceSlice
kubectl get deviceclass
kubectl get resourceslice -l kubernetes.io/hostname=gpu-node-dra-01
```

执行`kubectl get resourceslice -o yaml`抽查该节点上报的`ResourceSlice`对象，可以看到`gpu-0`至`gpu-7`每一张物理显卡的精确显存容量（`memory`）、架构代际（`architecture`）、驱动版本以及标准化的`resource.kubernetes.io/numaNode`和`resource.kubernetes.io/pcieRoot`拓扑坐标，已经毫无保留地呈现在中心调度器面前！

## 编排实战：CEL筛选、同域对齐与多Pod共享

![基于CEL显存过滤与matchAttribute同NUMA硬约束原子锁卡及在线RAG多任务Pod共享单一ResourceClaim按需启用MPS并发配额实战](https://johng.cn/assets/images/image-4-e8d36fd9b679f0aee2053f17c1aabba8.webp)

下面通过两个传统`Device Plugin`无法原生实现的典型生产场景，实测`DRA v1`在硬件属性过滤、跨设备拓扑对齐以及多任务`Pod`按需共享单卡上的编排威力。

### 场景一：基于CEL属性过滤与同NUMA硬约束分配多卡

在异构训练池中，我们希望提交一个双卡微调任务，同时施加两道严苛约束：
- **硬件属性硬过滤（`selectors[].cel`）**：所分配的`2`张显卡单卡物理显存必须**大于等于`80 GiB`**，自动跳过池内`24GB / 48GB`的中小卡型；
- **跨设备同`NUMA`硬约束（`constraints[].matchAttribute`）**：强制要求这`2`张`GPU`必须严格坐落在**同一颗`CPU`插槽的本地`NUMA`节点（`resource.kubernetes.io/numaNode`）**下，在中心调度落槌阶段直接杜绝跨`Socket`绕路！

```yaml
# dra-topology-aligned-pod.yaml —— 基于 K8s v1.35 DRA 按 CEL 显存条件与同 NUMA 硬约束原子分配双卡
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

下发清单并检验控制面绑定结果与容器内物理拓扑：

```bash
kubectl apply -f dra-topology-aligned-pod.yaml
kubectl get resourceclaim -o wide
kubectl logs dra-aligned-trainer
```

`ResourceClaim`状态瞬间显示为`allocated,reserved`；容器内`nvidia-smi topo -m`清晰证明分到的两张`80GB+`物理卡（如`GPU 0`与`GPU 1`）百分之百位于同一个本地`NUMA`域内，且全程由`containerd 2.x`通过`CDI`清单无侵入挂载！

### 场景二：多任务Pod基于共享ResourceClaim与MPS配置共占单GPU

在企业检索增强（`RAG`）在线推理链路中，我们往往需要部署两个独立的任务`Pod`——负责向量化的`rag-embedder-pod`（内部还并排挂载了一个`telemetry-sidecar`监控容器）与负责语义重排的`rag-reranker-pod`，并希望它们**按需启用`CUDA MPS`空间并发共享（限制每个客户端进程最多使用`50%`活跃线程与`20 GiB`物理显存），零额外扣减地共同运行在同一张物理`GPU`上**。

在传统`Device Plugin`下，不提前去宿主机改`ConfigMap`重启插件根本无法按需启用`MPS`，且多`Pod`或多容器各写`gpu: 1`会直接扣掉多张整卡；而在`DRA`模型下，只需定义一份内嵌`GpuConfig`共享参数的独立`ResourceClaim`，再让多个任务`Pod`（及`Pod`内多个容器）共同引用该`Claim`即可一键达成：

```yaml
# dra-multi-pod-mps-share.yaml —— 多任务独立 Pod（含同 Pod 多容器）通过共享 Claim 与 MPS 配置共占 1 张物理 GPU
apiVersion: resource.k8s.io/v1
kind: ResourceClaim
metadata:
  name: shared-mps-gpu-claim
  namespace: default
spec:
  devices:
    requests:
      - name: shared-gpu
        exactly:
          deviceClassName: gpu.nvidia.com
          count: 1
    config:
      - requests: ["shared-gpu"]
        opaque:
          driver: gpu.nvidia.com
          parameters:
            apiVersion: resource.nvidia.com/v1beta1
            kind: GpuConfig
            sharing:
              strategy: MPS
              mpsConfig:
                defaultActiveThreadPercentage: 50
                defaultPinnedDeviceMemoryLimit: 20Gi
---
apiVersion: v1
kind: Pod
metadata:
  name: rag-embedder-pod
  namespace: default
spec:
  restartPolicy: Never
  resourceClaims:
    - name: mps-gpu
      resourceClaimName: shared-mps-gpu-claim
  containers:
    - name: embedder-main
      image: nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04
      command: ["bash", "-c", "echo '[Task-A Main]' && nvidia-smi -L && env | grep CUDA_MPS_ && sleep 30"]
      resources:
        claims:
          - name: mps-gpu
    - name: telemetry-sidecar
      image: nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04
      command: ["bash", "-c", "echo '[Task-A Sidecar]' && nvidia-smi -L && sleep 30"]
      resources:
        claims:
          - name: mps-gpu
---
apiVersion: v1
kind: Pod
metadata:
  name: rag-reranker-pod
  namespace: default
spec:
  restartPolicy: Never
  resourceClaims:
    - name: mps-gpu
      resourceClaimName: shared-mps-gpu-claim
  containers:
    - name: reranker-main
      image: nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04
      command: ["bash", "-c", "echo '[Task-B Reranker]' && nvidia-smi -L && env | grep CUDA_MPS_ && sleep 30"]
      resources:
        claims:
          - name: mps-gpu
```

下发该清单后，依次核验控制面`status.reservedFor`引用账本、驱动按需拉起的专属`MPS`守护进程以及跨`Pod`容器视图：

```bash
# 1. 提交共享 ResourceClaim 与两个独立任务 Pod
kubectl apply -f dra-multi-pod-mps-share.yaml

# 2. 查验 Claim 状态：仅分配了 1 张物理卡，且 status.reservedFor 同时登记了两个独立任务 Pod！
kubectl get resourceclaim shared-mps-gpu-claim -o yaml | grep -A 12 "reservedFor:"

# 3. 观察驱动命名空间下已为该 Claim 按需动态拉起专属的 mps-control-daemon 实例
kubectl get pods -n nvidia-dra-driver-gpu | grep mps-control-daemon

# 4. 对比两个任务 Pod 及 sidecar 日志：打印出完全相同的单卡 UUID 与自动注入的 50% / 20Gi MPS 配额环境变量
kubectl logs rag-embedder-pod -c embedder-main
kubectl logs rag-embedder-pod -c telemetry-sidecar
kubectl logs rag-reranker-pod
```

输出清晰印证了前文时序图的端到端闭环：中心调度器自动将`rag-embedder-pod`与`rag-reranker-pod`亲和调度至同一节点，集群总账仅扣除**`1`张物理卡**；节点`DRA`驱动自动为该单卡开启`MPS`守护并通过`/var/run/cdi`标准清单向两个`Pod`的全部三个容器注入了同一物理卡句柄及`CUDA_MPS_ACTIVE_THREAD_PERCENTAGE=50`、`CUDA_MPS_PINNED_DEVICE_MEM_LIMIT=0=20480M`硬限额！

## 总结

作为`Kubernetes v1.35`正式迈入`GA`的里程碑特性，`DRA`补齐了云原生异构算力精细上报与灵活编排最关键的一块架构拼图：

1. **终结“哑整数 + 两阶段盲选”旧范式**：通过`ResourceSlice`将整卡与`MIG`切片的容量、代际及`NUMA / PCIe`属性全量上报至控制面，让原生调度器利用`CEL`表达式与`matchAttribute`在中心调度阶段一次性锁死最优物理设备组合。
2. **以`ResourceClaim`实现灵活申领与多Pod共卡闭环**：`DRA`本身不参与底层切卡，而是通过独立`ResourceClaim`的`status.reservedFor`引用计数解耦生命周期，支持透传`GpuConfig`并发配置，最终经由`containerd 2.x CDI`规范将同一底层设备句柄安全挂载进多个协作`Pod`及多容器内部。
3. **坚持分池平滑演进**：在千卡生产集群中，稳态大训练池可继续沿用`GPU Operator`，非`MIG`通用卡`MB`级任意软切分池可依托`HAMi`实现，而在异构卡混插池、多任务共卡推理服务与强拓扑耦合超节点池中逐步启用`DRA`，构建面向未来的统一异构资源底座。

## 参考资料

- [Kubernetes v1.35 Official Documentation: Dynamic Resource Allocation (DRA resource.k8s.io/v1)](https://kubernetes.io/docs/concepts/scheduling-eviction/dynamic-resource-allocation/)
- [NVIDIA Cloud Native Documentation: NVIDIA DRA Driver for GPUs](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/dra-intro.html)
- [GitHub Repository: NVIDIA DRA Driver for GPUs (NVIDIA/k8s-dra-driver-gpu)](https://github.com/NVIDIA/k8s-dra-driver-gpu)
- [Container Device Interface (CDI) Specification by CNCF TAG Runtime](https://github.com/cncf-tags/container-device-interface)
