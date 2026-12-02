---
slug: "/ai/thousand-gpu-cluster/full-stack-topology-aware-scheduling-numa-and-network"
title: "27 | 全栈拓扑感知调度递进实践：从单机CPU/NUMA亲和到跨机交换机网络拓扑感知调度"
hide_title: true
keywords:
  - 千卡集群实战
  - 拓扑感知调度
  - CPU亲和性
  - NUMA亲和性
  - Topology Manager
  - CPU Manager
  - Memory Manager
  - Device Manager
  - full-pcpus-only
  - single-numa-node
  - 网络拓扑感知调度
  - Volcano HyperNode
  - network-topology-aware
  - 叶脊胖树拓扑
  - GPUDirect RDMA
  - Ubuntu 26.04 LTS
description: "调度器若无视单机处理器非一致访存与机间叶脊交换机跳数，极易令显存直通与跨机集合通信带宽惨遭腰斩。遵循先机内后机间递进路径，基于Ubuntu 26.04落地Kubelet绑核对齐与Volcano网络拓扑感知调度。"
toc_max_heading_level: 3
last_update:
  date: "2026-12-01"
---

## 两级拓扑失配的性能损耗

![全栈拓扑感知调度递进实践全景：遵循先机内后机间两步走法则，串联单机Kubelet四大Manager的CPU与NUMA同域绑核对齐，以及跨机Volcano HyperNode叶脊交换机最小跳数聚拢调度](<assets/全栈拓扑感知调度递进实践：从单机CPU与NUMA亲和到跨机交换机网络拓扑感知调度/image.webp>)

在千卡智算集群进入试运行阶段后，平台团队经常会收到算法同学发来的诡异性能工单：**“同样的训练镜像、同样的参数、同样分到了`4`台八卡机器，为什么昨天跑一步只要`1.2`秒，今天重提了一次作业，单步耗时却暴涨到了`1.9`秒且剧烈抖动？”**

如果在裸金属验收阶段每台机器和每根光纤都已拿到了满分，那么把云原生作业拖进泥潭的元凶，十有八九是**调度层对底层硬件物理拓扑的“双重失明”**：

1. **第一重失明（机箱内跨`NUMA`非统一内存访问错位）**：如我们在[八卡服务器内部拓扑详解](/ai/thousand-gpu-cluster/eight-gpu-server-internal-topology-numa-pcie-nvswitch)中拆解的，双路服务器内`GPU 0~3`与`rail0~3`网卡物理挂在`Socket 0`（处理器物理插槽`0`，即`NUMA 0`）下，`GPU 4~7`与`rail4~7`挂在`Socket 1`（`NUMA 1`）下。当容器仅申请`2`张或`4`张卡时，默认`Linux`内核与`Kubelet`并不做`NUMA`绑核，极易出现**容器拿到了`NUMA 0`的`GPU 0`，其`DataLoader`预处理进程却跑在`NUMA 1`的`CPU`核与远端`DDR5`内存上，甚至配到了跨`Socket`的`rail4`网卡**——每一次锁页内存拷贝与`RDMA`收发都被迫横穿狭窄的`Intel UPI`（超路径互联）/ `AMD xGMI`（处理器间高速互联）跨路总线，直通带宽当场腰斩！
2. **第二重失明（机柜间跨交换机散落）**：在[千卡同轨无收敛胖树网络](/ai/thousand-gpu-cluster/rdma-principles-and-lossless-network-architecture)中，位于同一台接入交换机（`Leaf Switch`）或同一个可扩展单元（`SU`）内的节点只需`1`跳即可微秒级互达；若调度器将`4`个八卡`Pod`随机扔进分属`4`个不同`SU`的远端机柜，所有跨机梯度与张量同步流量都必须多绕两层`Spine`（脊层）骨干交换机，不仅平白叠加转发跳数延迟，还极易在骨干上行口撞上其他大作业引发`ECMP`（等价多路径路由）哈希冲突与拥塞降速。

因此，真正生产级的智算算力调度必须严格遵循**“先机内对齐、后机间聚拢”**的全栈两步走工程路径：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 450, "nodeSpacing": 18, "rankSpacing": 30, "padding": 14}}}%%
flowchart LR
    Step1["第一步：机箱内微观同域对齐<br/>Kubelet Topology Manager 协同<br/>CPU + DDR5 + GPU + RDMA 锁死同 NUMA"] ==>|"单机零跨路损耗就绪"| Step2["第二步：机柜间宏观就近聚拢<br/>Volcano HyperNode 树状性能域<br/>将多机作业收敛于最小交换机跳数内"]
```

## 单机NUMA亲和协同原理

我们先攻克机箱内的第一关。在八卡`HGX`（多卡高速互联基板）智算服务器主板上（如下图对称排布的双路`CPU`、两侧紧贴的本地`DDR5`内存通道以及右侧引出的`PCIe Gen5 MCIO`第五代迷你高速板载线缆接口总线），让容器内的`CPU`计算核、主机内存、`GPU`与高速`RDMA`网卡严丝合缝地落在同一个`NUMA`自治领地内，由节点侧`Kubelet`内置的**四大资源管理器（`Manager`）**联手完成：

![八卡HGX智算服务器双路NUMA主板物理布局：上下两颗处理器各自直连本地DDR5内存插槽与半数PCIe高速外设，要求单机调度严格杜绝跨Socket总线绕行](<../../200-二、单机基石：算力芯片、主机拓扑与底层通信栈/200- 2.2 八卡主机拓扑、GPUDirect与NCCL/assets/八卡智算服务器内部拓扑详解：SMP与NUMA架构、PCIe树与NVLink全互联/image-1.webp>)

![标准八卡服务器内部CPU、PCIe Switch、GPU与高速网卡的对称挂载拓扑：左半区与右半区分属两个独立NUMA节点](<../../../../800-基础架构/300-NVIDIA/assets/4500-GPU PCIe版和SXM版的区别/image-2.webp>)

### Kubelet四大Manager的Hint收集与合并闭环

当中心调度器将`Pod`指派到某台计算节点后，`Kubelet`在真正启动容器前会触发**`Topology Manager`（拓扑管理器）**执行准入仲裁（`Admit`）：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 440, "nodeSpacing": 16, "rankSpacing": 40, "padding": 14}}}%%
flowchart TB
    TM["Topology Manager（单机拓扑仲裁中枢）<br/>按 pod 作用域收集各方 NUMA 掩码提示并求最优交集"]
    CP["CPU Manager (static)<br/>提供空闲独占物理核的 NUMA Hint"] -->|"上报掩码如 [01, 10]"| TM
    MM["Memory Manager (Static)<br/>提供可用本地内存的 NUMA Hint"] -->|"上报掩码如 [01, 10]"| TM
    DP["Device Manager (GPU + RDMA 插件)<br/>读取 PCIe 归属上报设备 NUMA Hint"] -->|"上报掩码如 [01]"| TM
    TM ==>|"<span style='white-space:nowrap'>交集匹配成功（锁定 NUMA 0）</span>"| OK["写入 cgroups v2 cpuset.cpus / mems<br/>并分配同侧 GPU 0-1 与 rail 0-1"]
```

要让这套精密齿轮严丝合缝咬合，必须读懂以下四组策略选型与触发前提：

| 核心配置维度 | 可选策略与架构特点 | 千卡集群生产推荐值与适用场景 |
| :--- | :--- | :--- |
| **`topologyManagerPolicy`** | • `none`：默认关闭不对齐<br/>• `best-effort`：尽力对齐，凑不齐也放行跨`NUMA`<br/>• `restricted`：若存在单`NUMA`解则强制对齐，无解直接拒收<br/>• `single-numa-node`：**所有资源必须`100%`出自唯一同一个`NUMA`节点** | • **半机/单卡切分池选`single-numa-node`或`restricted`**（严防`TP=2/4`张量并行跨`Socket`）<br/>• 注意：整机`8`卡大`Pod`天然横跨双`NUMA`，若节点混跑`1~4`卡与`8`卡任务，务必选**`restricted`**（`8`卡自动放行双`NUMA`，`1~4`卡强制锁死单`NUMA`！） |
| **`topologyManagerScope`** | • `container`：逐个容器单独对齐（多容器可能各落不同`NUMA`）<br/>• `pod`：将整个`Pod`内所有容器合并为一个整体统一对齐 | **一律选`pod`**，确保主训练容器与辅助边车共享同一`NUMA`域 |
| **`cpuManagerPolicy`** | • `none`：所有容器混抢全局`CPU`时间片<br/>• `static`：为**`Guaranteed QoS`（最高保障服务等级，即`requests`等于`limits`）且申请整数核**的容器划拨独占`cpuset`（`Linux`核心绑定控制组）核心 | **选`static`并开启`full-pcpus-only: "true"`**，强制只分配完整的物理核心对，杜绝两容器共享同一物理核的两个超线程（`SMT`）互抢缓存！ |
| **`memoryManagerPolicy`** | • `None`：默认不限制内存跨`NUMA`页分配<br/>• `Static`：通过`cpuset.mems`强制锁定本地`NUMA`物理内存条 | **选`Static`**，彻底根除`DataLoader`锁页内存跨路分配隐患 |

:::info 延伸阅读
关于`TopologyHint`二进制位掩码按位与运算源码细节及各策略边界案例，可参考站内长文[Kubernetes中CPU与NUMA亲和性调度详解](/cloud-native/kubernetes-cpu-numa-affinity)。
:::

## 单机NUMA绑核实战

下面我们在`Ubuntu 26.04 LTS`（`Kubernetes v1.35`）八卡计算节点上落地这套完整的单机拓扑对齐基线。假设节点配备双路共`128`个逻辑核（`NUMA 0`含`0-31, 64-95`，`NUMA 1`含`32-63, 96-127`）与`1 TB`内存。

### 下发Kubelet四大Manager配置并清理旧状态账本

首先在计算节点用`numactl --hardware`确认前`4`个核心归属系统守护进程预留后，修改`/var/lib/kubelet/config.yaml`，开启`static CPU Manager`（含纯物理核限制）、`Static Memory Manager`以及既严控`1~4`卡同`NUMA`又兼容`8`卡整机的`restricted Topology Manager`：

```yaml
# /var/lib/kubelet/config.yaml 关键拓扑对齐配置段（Ubuntu 26.04 · Kubernetes v1.35）
apiVersion: kubelet.config.k8s.io/v1beta1
kind: KubeletConfiguration

# 1. 开启静态独占绑核，且强制按完整物理核心（含兄弟超线程对）整颗分配
cpuManagerPolicy: "static"
cpuManagerReconcilePeriod: "10s"
cpuManagerPolicyOptions:
  full-pcpus-only: "true"

# 2. 开启 Pod 级严格 NUMA 拓扑对齐，并优先挑选距离最近的 NUMA 域
topologyManagerPolicy: "restricted"
topologyManagerScope: "pod"
topologyManagerPolicyOptions:
  prefer-closest-numa-nodes: "true"

# 3. 开启静态本地 NUMA 内存池锁定，并为双 NUMA 节点对称预留共 16Gi 系统保命内存
memoryManagerPolicy: "Static"
reservedMemory:
  - numaNode: 0
    limits:
      memory: "8Gi"
  - numaNode: 1
    limits:
      memory: "8Gi"

# 4. 与上方 reservedMemory 严格相等的系统预留总量（预留 CPU 0-3 跑 OS、DOCA-OFED 与 Kubelet）
reservedSystemCPUs: "0-3"
systemReserved:
  memory: "8Gi"
kubeReserved:
  memory: "8Gi"
```

:::warning 切换CPU / Memory Manager策略必敲命令：先删旧状态文件再重启！
在已运行过`Kubelet`的节点上首次从默认`none`切换为`static / Static`时，**必须先手工删除`Kubelet`工作目录（注意对齐我们在控制面章节盘位分离设置的`/mnt/nvme_scratch/kubelet/`）下缓存的旧状态文件`cpu_manager_state`与`memory_manager_state`**，否则`Kubelet`重启会直接报策略不匹配错误拒绝启动！
:::

```bash
# 在 Ubuntu 26.04 计算节点停止 kubelet，清理旧策略状态快照后平滑重启生效
sudo systemctl stop kubelet
sudo rm -f /mnt/nvme_scratch/kubelet/cpu_manager_state /mnt/nvme_scratch/kubelet/memory_manager_state
sudo rm -f /var/lib/kubelet/cpu_manager_state /var/lib/kubelet/memory_manager_state
sudo systemctl daemon-reload && sudo systemctl start kubelet
sudo systemctl is-active kubelet
```

### 部署Guaranteed QoS容器实测CPU-RAM-GPU-NIC四维同域

要触发独占绑核与`NUMA`内存锁定，提交的业务`Pod`必须满足**`Guaranteed QoS`等级——即每个容器的`CPU`与`Memory`的`requests`和`limits`完全相等，且`CPU`为正整数（同时为偶整数以满足`full-pcpus-only`双超线程整核要求）**！我们投递一个申请`16`核、`128Gi`内存、`2`张`GPU`与`2`张同轨`RDMA`网卡的验证`Pod`：

```yaml
# pod-numa-aligned-check.yaml —— Guaranteed QoS 触发 CPU + 内存 + 双 GPU + 双 RDMA 网卡严格同 NUMA 锁定
apiVersion: v1
kind: Pod
metadata:
  name: numa-2gpu-verify
  annotations:
    k8s.v1.cni.cncf.io/networks: |
      [
        {"name": "roce-rail0-net", "interface": "net1"},
        {"name": "roce-rail1-net", "interface": "net2"}
      ]
spec:
  restartPolicy: Never
  containers:
    - name: worker
      image: nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04
      command: ["bash", "-c"]
      args:
        - |
          grep -E "Cpus_allowed_list|Mems_allowed_list" /proc/self/status && \
          nvidia-smi topo -m
      resources:
        requests:
          cpu: "16"
          memory: "128Gi"
          nvidia.com/gpu: "2"
          rdma/rdma_rail_0: "1"
          rdma/rdma_rail_1: "1"
        limits:
          cpu: "16"
          memory: "128Gi"
          nvidia.com/gpu: "2"
          rdma/rdma_rail_0: "1"
          rdma/rdma_rail_1: "1"
```

执行`kubectl apply -f pod-numa-aligned-check.yaml && kubectl logs numa-2gpu-verify`，终端将干净打印出铁证：
- `Cpus_allowed_list: 4-11,68-75`（精准切走`NUMA 0`内`8`颗完整物理核及对应兄弟线程共`16`逻辑核，避开了系统预留的`0-3`）；
- `Mems_allowed_list: 0`（内存分配`100%`锁死在`NUMA 0`本地`DDR5`通道）；
- 分配到的两张显卡与两张`rail`网卡同样全部归属`NUMA 0`子树，单机跨路损耗彻底归零！

## 跨机网络拓扑与HyperNode

锁稳了单机箱内部，我们将视野拉高到整座机房的数千根高速光缆之上。在千卡两层叶脊胖树（`Spine-Leaf`）参数交换网机柜前（如下图所示的高密`400G/800G`光模块与光纤束矩阵），不同服务器之间的物理通信距离呈现出鲜明的树状等级：

![千卡智算集群高密叶脊交换网络机柜光纤布线实拍：成百上千根高速AOC/MPO光纤将八卡计算节点汇聚至Tier-1 Leaf接入交换机，再上联至Tier-2 Spine骨干交换矩阵](<assets/全栈拓扑感知调度递进实践：从单机CPU与NUMA亲和到跨机交换机网络拓扑感知调度/image-1.webp>)

### 传统节点Label方案对比Volcano HyperNode架构

早期运维人员常试图给机器手工打上`topology.kubernetes.io/rack=rack-01`标签再写`podAffinity`（`Pod`间亲和性）凑合聚拢，但扁平的`Label`既表达不了“机柜 → 可扩展单元`SU` → 骨干区”的多层树状包含关系，也无法算出“当单台`Leaf`凑不齐`48`张卡时，挑相邻两台同属一个`SU`的`Leaf`比跨`SU`乱挑更近”。

为此，**`Volcano`专门抽象出了描述多层物理网络性能域的标准自定义资源——`HyperNode`（`topology.volcano.sh/v1alpha1`）**，其架构优势一目了然：

| 对比维度 | 传统节点`Label + podAffinity`方案 | **`Volcano HyperNode`网络拓扑方案** |
| :---: | :--- | :--- |
| **多级交换树表达** | 极难表达`Leaf -> Spine -> Core`三层嵌套树 | **原生树状`members`嵌套与数值化`tier`层级** |
| **拓扑自动发现** | 纯人工查布线表打标签，扩容换线极易错漏 | **内置`UFM`（`NVIDIA`统一网络管理平台，`InfiniBand`）、`LLDP`（链路层发现协议）与标签发现器自动建树** |
| **跨层退避最优解** | 凑不齐单机柜时直接报错或退化为全集群随机乱撒 | **基于最低公共祖先（`LCA`）自动收敛至跨度最小的上级父域** |
| **作业约束灵活度** | 语法冗长繁琐 | 作业内仅需`3`行`networkTopology`声明`hard`或`soft`及最高允许层级 |

### Tier性能层级、Hard/Soft双模式与LCA打分原理

在`HyperNode`树模型中，**`spec.tier`数值越小代表距离越近、通信带宽越高、转发跳数越少**：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 26, "padding": 14}}}%%
flowchart TB
    T2["Tier 2：骨干性能域（hypernode-cluster-core）<br/>跨越 Spine 骨干交换机 · 3 跳互达"]
    T1A["Tier 1：可扩展单元 SU-0（hypernode-su0）<br/>同组 Leaf 交换机直连 · 1 跳最低延迟"]
    T1B["Tier 1：可扩展单元 SU-1（hypernode-su1）<br/>同组 Leaf 交换机直连 · 1 跳最低延迟"]

    T2 --> T1A & T1B
    T1A --> N0["gpu-node-001 ~ 032<br/>（32 台八卡机 · 256 GPU）"]
    T1B --> N1["gpu-node-033 ~ 064<br/>（32 台八卡机 · 256 GPU）"]
```

提交分布式`Volcano Job`时，平台可根据作业对跨交换机延迟的敏感度灵活选择两种约束模式：
- **`mode: hard`（硬性圈定边界）**：配`highestTierAllowed: 1`即下死命令——作业的所有`Pod`**必须全部塞进同一个`Tier 1`域（如全进`hypernode-su0`或全进`hypernode-su1`，绝不允许一半在`su0`一半在`su1`）**；若当前没有任何一个`SU`剩够所需卡数，宁可整组`Pending`排队也不妥协降速！适合高频张量/专家并行的千亿预训练。
- **`mode: soft`（软性尽力聚拢）**：优先在最低`Tier`内集中摆放，当单个子域确实塞不下时允许平滑溢出至最近的兄弟域，兼顾通信速度与快速开跑。

在底层打分阶段，`network-topology-aware`插件通过计算候选域与已分配节点的**最低公共祖先（`LCA`）**按公式`tierScore = ((maxTier - LCA.tier) / (maxTier - minTier)) * 100`叠加域内已落位副本密度分（`taskNumScore`），确保每一个`Pod`都被精准吸向通信跳数最短的机柜簇！

:::info 延伸阅读
关于`HyperNode`对接`NVIDIA UFM`自动同步`InfiniBand`物理拓扑的配置细节与完整打分推导，可查阅站内专题[Volcano网络拓扑感知调度详解](/cloud-native/volcano-network-topology-scheduling)。
:::

## 跨交换机拓扑感知调度实战

现在我们在`Ubuntu 26.04 LTS`集群的`Volcano`底座上，一次性打通`HyperNode`拓扑建模与多节点聚拢调度验收。

### 启用network-topology-aware插件并下发HyperNode拓扑树

首先编辑上一篇部署的`volcano-scheduler-configmap`，在第二层`tier`中加入**`network-topology-aware`**插件：

```bash
# 1. 更新 volcano-scheduler-configmap 激活 network-topology-aware 插件（与 gang、capacity、binpack 协同）
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: ConfigMap
metadata:
  name: volcano-scheduler-configmap
  namespace: volcano-system
data:
  volcano-scheduler.conf: |
    actions: "enqueue, allocate, preempt, reclaim, backfill"
    tiers:
      - plugins:
          - name: priority
          - name: gang
          - name: conformance
      - plugins:
          - name: overcommit
          - name: drf
          - name: predicates
          - name: capacity
            enableHierarchy: true
          - name: network-topology-aware
          - name: nodeorder
          - name: binpack
            arguments:
              binpack.weight: 10
              binpack.resources: nvidia.com/gpu
              binpack.resources.nvidia.com/gpu: 20
EOF
```

接着对齐我们千卡集群`4`个`SU`（每个`SU`下辖`32`台八卡节点）的同轨叶脊物理组网，创建两层`HyperNode`性能域对象（注：叶子`HyperNode`支持用正则`regexMatch`或标签`labelMatch`批量圈选机器，父级`HyperNode`则使用`exactMatch`组合子域）：

```yaml
# cluster-hypernodes.yaml —— 对齐千卡 4×SU 叶脊组网构建 Tier-1 (SU/Leaf) 与 Tier-2 (Spine) 拓扑树
apiVersion: topology.volcano.sh/v1alpha1
kind: HyperNode
metadata:
  name: hypernode-su0
spec:
  tier: 1
  members:
    - type: Node
      selector:
        regexMatch:
          pattern: "^gpu-node-0(0[1-9]|[12][0-9]|3[0-2])$"
---
apiVersion: topology.volcano.sh/v1alpha1
kind: HyperNode
metadata:
  name: hypernode-su1
spec:
  tier: 1
  members:
    - type: Node
      selector:
        regexMatch:
          pattern: "^gpu-node-0(3[3-9]|[45][0-9]|6[0-4])$"
---
apiVersion: topology.volcano.sh/v1alpha1
kind: HyperNode
metadata:
  name: hypernode-spine-all
spec:
  tier: 2
  members:
    - type: HyperNode
      selector:
        exactMatch:
          name: "hypernode-su0"
    - type: HyperNode
      selector:
        exactMatch:
          name: "hypernode-su1"
```

```bash
# 下发集群网络性能域拓扑树，核验各 HyperNode 已准确匹配纳管名下物理节点数（NODE COUNT）
kubectl apply -f cluster-hypernodes.yaml
kubectl get hypernodes
```

### 提交带Hard拓扑约束的四机32卡训练作业验收

最后提交一个包含`4`个八卡`Worker`（共`32`张`GPU`）的分布式训练作业，通过`networkTopology`字段要求**所有`4`台节点必须严格落入同一个`Tier 1`性能域（`highestTierAllowed: 1`）内一跳直连**：

```yaml
# vcjob-topology-hard-32gpu.yaml —— 强制 4 台八卡节点聚拢于同一 Tier-1 交换域的全栈拓扑对齐作业
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: pretrain-32gpu-topo-aligned
spec:
  schedulerName: volcano
  queue: llm-pretrain
  minAvailable: 4
  networkTopology:
    mode: hard
    highestTierAllowed: 1
  tasks:
    - name: worker
      replicas: 4
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: trainer
              image: harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04-nydus
              command: ["bash", "-c", "hostname && sleep 600"]
              resources:
                requests:
                  cpu: "64"
                  memory: "512Gi"
                  nvidia.com/gpu: "8"
                limits:
                  cpu: "64"
                  memory: "512Gi"
                  nvidia.com/gpu: "8"
```

```bash
# 提交作业并检查全部 4 个八卡 Pod 落位的物理节点列表
kubectl apply -f vcjob-topology-hard-32gpu.yaml
kubectl get pods -l volcano.sh/job-name=pretrain-32gpu-topo-aligned -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName
```

查看输出的`NODE`列可以确认：`4`个`Pod`整齐划一地全部落在了`gpu-node-001 ~ 032`（即同一个`hypernode-su0`一跳交换域）内，而在每台节点内部又由`Kubelet`自动锁稳了双`NUMA`独占物理核与本地内存——**机内零跨路、机间最少跳数的全栈拓扑感知闭环就此达成**！

## 总结

榨干千卡集群最后`30%`的通信潜能，靠的不是买更贵的硬件，而是让调度决策顺应物理连线规律：

1. **机内靠`Kubelet`四大`Manager`严锁`NUMA`边界**：在`Ubuntu 26.04 LTS`计算节点统一启用`cpuManagerPolicy: static`（配`full-pcpus-only: "true"`防超线程互扰）、`memoryManagerPolicy: Static`与`topologyManagerPolicy: restricted`（`scope: pod`），切换前务必清理旧状态文件，并要求高性能任务以`Guaranteed QoS`整数核规格提交。
2. **机间靠`Volcano HyperNode`还原叶脊物理树**：抛弃难以表达树状距离的手工扁平`Label`，按照机房`Leaf / SU`（`Tier 1`）到`Spine`（`Tier 2`）真实组网建立`HyperNode`拓扑树，通过`LCA`最低公共祖先算法自动将多机作业吸附在最短光路内。
3. **按通信耦合度分级启用`Hard / Soft`策略**：通信密集的大模型预训练与多机张量/专家并行开启`mode: hard`锁死最低交换层级保极致`MFU`（模型算力利用率）；通信稀疏的纯数据并行微调则采用`mode: soft`优先聚拢、按需溢出，兼顾吞吐性能与排队响应速度。

## 参考资料

- [Kubernetes Official Documentation: Control Topology Management Policies on a Node](https://kubernetes.io/docs/tasks/administer-cluster/topology-manager/)
- [Kubernetes Official Documentation: Control CPU Management Policies (full-pcpus-only)](https://kubernetes.io/docs/tasks/administer-cluster/cpu-management-policies/)
- [Volcano Official Guide: Network Topology Aware Scheduling & HyperNode CRD](https://volcano.sh/en/docs/network_topology_aware_scheduling/)
