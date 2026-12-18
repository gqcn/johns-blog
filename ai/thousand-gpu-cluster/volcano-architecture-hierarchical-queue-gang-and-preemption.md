---
title: "29 | Volcano批调度架构与定制：插件机制、层级队列、Gang与跨队列抢占"
url: "https://johng.cn/ai/thousand-gpu-cluster/volcano-architecture-hierarchical-queue-gang-and-preemption"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/volcano-architecture-hierarchical-queue-gang-and-preemption.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.4 大规模批调度、拓扑感知与潮汐混部"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-02"
updated: "2026-12-18"
description: "原生Kubernetes缺乏成组调度、部门层级配额借用与按卡型号控额能力，难以直接承载企业多租户千卡训练。拆解Volcano会话动作与插件机制，基于Ubuntu 26.04落地层级队列、卡级配额、Gang防死锁与跨队列抢占。"
keywords: ["千卡集群实战", "Volcano调度器", "vc-scheduler", "PodGroup", "Session调度周期", "Actions与Plugins", "层级队列", "capacity插件", "DRF公平共享", "Gang成组调度", "智算卡Quota", "capacity-card", "DRA设备配额", "Preempt队内抢占", "Reclaim跨队列回收", "PriorityClass", "overcommit插件", "overcommit-factor", "Inqueue队头阻塞", "Ubuntu 26.04 LTS"]
---

# 29 | Volcano批调度架构与定制：插件机制、层级队列、Gang与跨队列抢占

## Volcano架构与会话周期

![Volcano四大核心组件协同架构、PodGroup统一解耦桥梁及vc-scheduler单主1秒Session内存快照试排防残缺回滚机制](https://johng.cn/assets/images/image-8aa090040e5849425d8dc68f8ee907eb.webp)

作为`CNCF`首个专为高性能计算与大模型训推孵化的云原生批调度系统，**`Volcano`**并不是对默认`kube-scheduler`的小修小补，而是重新构建了一套**以“成组作业（`PodGroup`）”和“多租户资源队列（`Queue`）”为一等公民的全内存快照调度引擎**。

在`Kubernetes`集群中部署`Volcano`后，主要由以下四个组件协同运转：

1. **`vc-admission`（准入校验与注入器）**：通过`Mutating / Validating Webhook`（准入变更与校验回调钩子）拦截作业提交请求，校验队列合法性并自动补全默认字段；
2. **`vc-controller-manager`（生命周期控制器）**：负责调谐`Volcano Job`、`Queue`与**`PodGroup`**自定义资源；更重要的是，它会自动为原生`Deployment / ReplicaSet / StatefulSet`以及第三方训练框架作业派生对应的`PodGroup`对象（并将工作负载上所有以`volcano.sh/`开头的注解自动传播到`PodGroup`上），使一套调度器同时通吃离线批作业与在线推理服务！
3. **`vc-scheduler`（全内存快照批调度器）**：通过`etcd`租约选主（`Leader Election`）保证全局**单主实例串行决策**——先由`Scheduler Cache`通过`Informer`（`K8s`增量列表监听缓存机制）实时同步集群全量节点、`Pod`、`PodGroup`与`Queue`状态；每隔固定周期（默认`1s`）调用`OpenSession`冻结一份**一致性内存快照（`Session`）**，在内存中极速完成成组预分配、抢占推演与配额扣减，确认满足成组条件后再异步提交绑定，最后`CloseSession`释放快照。
4. **`vc-agent`（可选节点级守护代理）**：用于单机在线离线微观资源隔离与超卖驱逐场景。

![Volcano调度器内部核心工作流：Cache基于PodGroup重构作业视图，周期性开启Session依次串行执行enqueue、allocate、preempt、reclaim、backfill五大Action并按需回调右侧各Plugin注册函数](https://johng.cn/assets/images/image-4f3b68161a96cfd2fc4d7e3cdd86df7d.webp)

为什么`Volcano`能做到严丝合缝的成组调度与精确额度管控？秘诀就在于这套**“单主实例 + `Session`内存预演”**架构：默认`kube-scheduler`每次眼里只有`1`个`Pod`，而`vc-scheduler`在单个`Session`内一次性纵览所有待调度任务，假设性地把`16`个`Pod`试排到节点内存账本上——如果排到第`15`个发现没卡了，直接在内存里瞬间回滚前`14`个试排记录，绝不向`APIServer`发出半个残缺的绑定请求！

## Actions与Plugins机制

![Volcano五大标准调度动作串行流水线与八大核心生产插件正交回调矩阵及capacity与proportion互斥防坑准则](https://johng.cn/assets/images/image-2-a48d7eb51237e819e513023d776a0590.webp)

理解并定制`Volcano`配置文件（`volcano-scheduler.conf`）的关键，是分清**`Actions`（调度动作流）**与**`Plugins`（策略扩展点）**的正交分工：**`Actions`定义了每个调度周期“按什么顺序干哪几件事”（骨架流水线），而`Plugins`则定义了在每个步骤里“按什么规则排序、过滤和打分”（算法大脑）**。

### 五大标准调度动作（Actions）执行流水线

在一个`Session`周期内，调度器严格按配置声明的先后顺序串行推进以下五个标准动作：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 460, "nodeSpacing": 14, "rankSpacing": 20, "padding": 12}}}%%
flowchart LR
    A1["① enqueue 入队门禁<br/>校验队列与总容量<br/>转为 Inqueue 建 Pod"] ==> A2["② allocate 常规分配<br/>按优先级过滤打分<br/>校验 Gang 成组契约"] ==> A3["③ preempt 队内抢占<br/>高优作业算力不足时<br/>释放同队列低优任务"] ==> A4["④ reclaim 跨队列回收<br/>欠配队列提交新任务<br/>收回他队超借资源"] ==> A5["⑤ backfill 碎片回填<br/>利用大作业等卡空隙<br/>优先塞入短小单卡任务"]
```

### 核心生产插件（Plugins）职责与避坑矩阵

各个`Action`在执行过程中，会按分层优先级（`tiers`）回调各`Plugin`注册的钩子函数（如`JobEnqueueableFn`、`JobOrderFn`、`JobReadyFn`、`AllocatableFn`、`PreemptableFn`、`ReclaimableFn`、`NodeOrderFn`）。千卡集群高频使用的八大核心插件职责与互斥关系如下：

| 插件名称 | 核心实现能力 | 生产配置关键注意事项 |
| :---: | :--- | :--- |
| **`gang`** | 校验已分配任务数是否达到`PodGroup.minAvailable`，不达标则整组回滚防死锁 | 跨队列潮汐回收时常设`enableReclaimable: false`按需精细控制边界 |
| **`priority`** | 基于`Queue`优先级、`Job PriorityClass`（作业优先级类别）与任务级优先级排序并裁决抢占资格 | 需置于第一层`tier`首位，确保核心业务获得优先调度权 |
| **`capacity`** | **支持层级队列（`enableHierarchy: true`）**，基于`guarantee / deserved / capability`三水位精确控额与回收 | **与默认启用的`proportion`（按权重比例分池）插件严格互斥，切勿同时开启**！ |
| **`drf`** | 主导资源公平算法（`Dominant Resource Fairness`），按作业消费最紧缺资源（如`GPU`占比）动态均衡公平度 | 防止单一大户提交海量小任务饿死同队列内其他成员 |
| **`overcommit`** | 仅作用于`enqueue`阶段，通过`overcommit-factor`（默认`1.2`）放大集群入队账本窗口，校验`已用 + Inqueue + 新作业 <= 总容量 × 系数` | **入队削峰与防阻塞平衡阀**：既拦截无效`Pending Pod`洪峰保护控制面，又需留出适度超额缓冲防止碎卡诱发入队队头阻塞 |
| **`predicates`** | 完整复用原生`kube-scheduler`的节点亲和性、污点容忍、端口冲突与卷挂载硬过滤规则 | 常规生产所需的基础过滤层，确保与原生`K8s`调度语义完全兼容 |
| **`nodeorder` / `binpack`** | 对通过硬过滤的候选节点综合打分；`binpack`支持为`nvidia.com/gpu`配置高权重实现紧密装箱 | 训练碎卡池强烈建议拉高`binpack.resources.nvidia.com/gpu`权重避免碎片 |

## Volcano部署与基线配置

![Ubuntu 26.04管理节点Helm双副本高可用部署Volcano v1.13.0、启用层级capacity与GPU高权重Binpack的生产基线配置及免重启热加载核验](https://johng.cn/assets/images/image-3-e035d4a3aed447074ec47a74be67f3ca.webp)

厘清原理后，我们在`Ubuntu 26.04 LTS`（`Kubernetes v1.35`）管理节点通过官方`Helm`部署高可用`Volcano`控制面，并下发替换了`proportion`、启用层级`capacity`、跨队列`reclaim`与`GPU`紧密装箱的生产级调度器配置。

```bash
# 1. 在 Ubuntu 26.04 管理节点注册 Volcano 官方 Helm 仓库并部署高可用版本（开启调度器选主双副本）
helm repo add volcano-sh https://volcano-sh.github.io/helm-charts
helm repo update

helm upgrade --install volcano volcano-sh/volcano \
  -n volcano-system --create-namespace \
  --version 1.13.0 \
  --set basic.scheduler_replicas=2 \
  --wait

kubectl get pods -n volcano-system
```

编写面向千卡多租户生产环境的`volcano-scheduler-configmap.yaml`并热加载生效（`vc-scheduler`会自动监听`ConfigMap`变更无需删`Pod`）：

```yaml
# volcano-scheduler-configmap.yaml —— 启用层级队列 capacity、跨队列 reclaim 与 GPU 紧密装箱的生产基线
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
            arguments:
              # 允许额外 50% 的资源请求进入 Inqueue 缓冲（默认 1.2），缓解碎卡引发的入队队头阻塞
              overcommit-factor: 1.5
          - name: drf
          - name: predicates
          - name: capacity
            enableHierarchy: true
          - name: nodeorder
          - name: binpack
            arguments:
              binpack.weight: 10
              binpack.cpu: 1
              binpack.memory: 1
              binpack.resources: nvidia.com/gpu
              binpack.resources.nvidia.com/gpu: 20
```

```bash
# 应用生产调度策略并查看主调度器日志确认五大 Action 与 capacity 层级模式加载无报错
kubectl apply -f volcano-scheduler-configmap.yaml
kubectl logs -n volcano-system -l app=volcano-scheduler --tail=25 | grep -E "Actions|Tiers|capacity"
```

## 层级队列、DRF与卡级配额

![Volcano三级组织层级队列三水位借还模型、手工锁死root静态上限防全局调度停摆红线及异构多卡型号四条精准Quota治理路线对比](https://johng.cn/assets/images/image-4-c195044cd179b919ce62233e920788d1.webp)

企业千卡集群往往按照**“公司总池（`root`）→ 一级研发事业部（如大模型部、多模态部）→ 二级项目组队列”**的组织架构逐级切分算力账本。

### 三水位层级队列模型与生产停摆防坑红线

开启`capacity`（`enableHierarchy: true`）后，每个`Queue`通过三个单调递增的资源水位控制“保底、应得与借用上限”，严格遵循约束关系**`guarantee <= deserved <= capability`**：

- **`guarantee`（保底预留水位）**：铁打不动的专属私产，哪怕本队列闲置也不允许外人借走；
- **`deserved`（应得基准配额）**：部门花钱采购的额定份额；当本队列实际用量超过`deserved`时，超出部分属于“临时借来的闲置卡”，一旦欠配的兄弟队列来了新任务，就会被`reclaim`动作精准收回；
- **`capability`（弹性借用硬封顶）**：集群再空闲，本队列最多允许借用扩张到的硬上限。

:::danger 血泪生产红线：严防节点离线或MIG拆卡引发root队列缩水导致全局停摆！
在生产集群中隐藏着一个极易引发**全局调度瘫痪**的致命陷阱：`Volcano`默认自动将顶层`root`队列的容量动态设为当前在线节点的`Allocatable`（可分配资源总量）总和，且`capacity`插件每次开启`Session`都会递归强校验“**所有子队列配额之和不得大于父队列配额**”。一旦机房某台八卡机器突发故障离线、或者运维将`2`张整卡拆成了`MIG`（硬件多实例`GPU`）子卡，导致集群`nvidia.com/gpu`总整卡数从`1,024`掉到`1,014`，而下属各部门队列配额总和仍写着`1,024`，`capacity`插件就会当场报出`queue <root> capability is less than its child queue`校验错误并**中断整个集群所有队列的调度**！
**根治方案**：初始化层级队列的第一步，必须显式把顶层`root`队列的`capability`手工锁定为一个远超物理规模的宽裕静态上限（新版`Volcano`检测到用户自定义`root capability`后不再覆盖），同时由上层平台接口严格校验子父队列之和！
:::

下面我们在集群中实操锁定`root`队列，并创建支持跨部门弹性借用的两级部门队列树：

```yaml
# hierarchical-queues.yaml —— 锁定防缩水 root 顶层上限，构建支持闲置借用与回收的部门层级队列
apiVersion: scheduling.volcano.sh/v1beta1
kind: Queue
metadata:
  name: root
spec:
  reclaimable: false
  capability:
    cpu: "1000000"
    memory: "4000000Gi"
    nvidia.com/gpu: "100000"
---
# 一级队列：基础大模型事业部（额定应得 512 卡，闲时最多可借到 768 卡）
apiVersion: scheduling.volcano.sh/v1beta1
kind: Queue
metadata:
  name: dept-llm
spec:
  parent: root
  reclaimable: true
  guarantee:
    resource:
      cpu: "4096"
      memory: "32768Gi"
      nvidia.com/gpu: "256"
  deserved:
    cpu: "8192"
    memory: "65536Gi"
    nvidia.com/gpu: "512"
  capability:
    cpu: "12288"
    memory: "98304Gi"
    nvidia.com/gpu: "768"
---
# 二级叶队列：预训练项目组（挂在 dept-llm 之下，业务 Pod 只能提交到叶子队列）
apiVersion: scheduling.volcano.sh/v1beta1
kind: Queue
metadata:
  name: llm-pretrain
spec:
  parent: dept-llm
  reclaimable: true
  deserved:
    cpu: "6144"
    memory: "49152Gi"
    nvidia.com/gpu: "384"
  capability:
    cpu: "10240"
    memory: "81920Gi"
    nvidia.com/gpu: "640"
---
# 平行叶队列：多模态后训练组（同挂 dept-llm 下，额定应得 128 卡，闲时最多可借到 384 卡）
apiVersion: scheduling.volcano.sh/v1beta1
kind: Queue
metadata:
  name: llm-multimodal
spec:
  parent: dept-llm
  reclaimable: true
  deserved:
    cpu: "2048"
    memory: "16384Gi"
    nvidia.com/gpu: "128"
  capability:
    cpu: "6144"
    memory: "49152Gi"
    nvidia.com/gpu: "384"
```

```bash
kubectl apply -f hierarchical-queues.yaml
kubectl get queue
```

### 异构多卡型号集群的精准Quota扩展治理思路

当千卡中心同时纳管了旗舰`NVIDIA HGX`（多卡高速互联基板）`B200`（如下图）、`HGX H200`、`L40S PCIe`乃至国产昇腾`910B`以及各类`MIG / MPS`（`CUDA`多进程服务）子卡时，原生`Queue`配额（`Quota`）会撞上一个真实工程痛点：**在`Kubernetes`账本里，`B200`、`H200`与便宜数倍的`L40S`资源名全都叫`nvidia.com/gpu`**！如果只给某个外围项目批了`8`张`L40S`的预算（配成`nvidia.com/gpu: 8`），用户改一行`nodeAffinity`就能白嫖占走`8`张最昂贵的`B200`！

![同一集群内与通用推理卡共享nvidia.com/gpu资源名的旗舰NVIDIA HGX B200八卡全互联底板实物：单套造价高昂，生产多租户平台必须在调度器侧按具体卡型号维度独立管控队列Quota](https://johng.cn/assets/images/image-1-ba92d30db482c54a8701e1826d3631ef.webp)

围绕这一同名异构资源的越权痛点，早期生产实践主要在**“一种卡型号一个队列（`Queue`）”**（零改造绕过问题，但使用不够灵活）与**自研`capacity-card`插件**（单队列灵活控额，属企业内部自研扩展，社区提案见[PR #4706](https://github.com/volcano-sh/volcano/pull/4706)，因与原生配额插件互斥暂未合入开源主线）之间权衡。而在近期的`Volcano v1.15 ~ v1.16`版本演进中，开源社区也分别从**`DRA`（动态资源分配）设备配额**与**`NodeGroup`节点组限额**两个方向补齐了部分原生能力，四条治理路线对比如下：

| 治理方案 | 核心实现机制 | 灵活性与适用边界 |
| :--- | :--- | :--- |
| **一卡型一`Queue`**（原生零改造） | 按`GPU`型号拆分独立队列（如`llm-b200`、`llm-l40s`），配合准入控制绑定节点亲和性与污点，绕过同名资源混算 | **落地最简但不够灵活**：“租户 × 卡型”易致队列膨胀，任务换卡需切换队列，不支持单作业跨多卡型空闲兜底 |
| **`DRA`设备配额**（`v1.15+`内置） | 按卡型号定义`K8s DeviceClass`，在单队列三水位中声明`deviceclass/<名称>`，原生复用`capacity`层级借还体系 | **社区长期演进方向但迁移成本高**：需底层全面切换至`K8s DRA`驱动，存量`Device Plugin`集群无法即用，暂未完善多卡按序兜底 |
| **`NodeGroup`限额**（`v1.16+`内置） | 按卡型号划分节点组，通过`Queue`限额注解约束单队列在各组的`nvidia.com/gpu`上限，满额可自动溢出至备选组 | **轻量折中但语义受限**：仅支持节点组级硬上限（不支持子队列继承、三水位借还与入队拦截），满额队内抢占尚存边界问题 |
| **`capacity-card`**（自研未合入） | 基于`Volcano Plugin`接口通过队列与任务旁路注解维护主卡及`MIG / MPS`切片账本，在`Session`内实时核减 | **存量集群灵活度最高**：不侵入业务资源声明，单队列统管主卡与切片、支持多卡兜底与`HPA`扣减，需承担自研维护 |

对于尚未迁移至`DRA`驱动、又希望在存量`Device Plugin`集群中获得单队列多卡混用与子卡精细控额能力的团队，自研轻量级**`capacity-card`插件**依然是成熟的无侵入旁路方案（若仅需简单的节点池硬上限控制，也可在`v1.16+`评估`volcano.sh/nodegroup-resource-limits`注解），其核心设计要点如下：
- **旁路注解声明**：不污染原生`capability`字段，直接在`Queue`上通过注解声明精确到主卡与切片规格的配额字典（如`volcano.sh/card.quota: '{"NVIDIA-B200": 8, "NVIDIA-L40S": 16, "NVIDIA-H20/mig-1g.12gb": 4}'`）；
- **利用`volcano.sh/`前缀自动透传**：在工作负载与`Pod`模板打上`volcano.sh/card.name`注解，借助`vc-controller`自动透传至`PodGroup`的内置机制，在单线程`Session`的`JobEnqueueableFn`与`AllocatableFn`钩子中结合节点`GFD`（`GPU`硬件特征发现组件）标签实时核减对应卡型余额（包括`HPA`水平`Pod`自动扩缩容增减的副本），实现多代异构卡的精准防越权隔离。

:::info 延伸阅读
关于层级队列停摆故障的源码定位过程与自研`capacity-card`卡级配额插件的完整接口实现细节，可分别参考站内专题[Volcano层级队列配置引发的调度器系统性故障排查](https://johng.cn/cloud-native/volcano-hierarchy-queue-scheduling-issue)与[Volcano调度器支持智算卡Quota改进方案](https://johng.cn/cloud-native/volcano-accelerator-card-quota-improvement)。
:::

## Gang防死锁与跨队列抢占实战

![2机16卡8轨RoCE训练作业Gang全或无防死锁与防半残重排机制、队内Preempt对比跨队列Reclaim边界及高低优借还秒级腾退实战](https://johng.cn/assets/images/image-1-6f5c5f9f556ff9cd11d24b1def21a5a5.webp)

配妥多租户层级队列体系后，集群在算力紧张期能否既杜绝“部分占卡死锁”、又保障核心业务随时拿到算力，依赖两项核心调度机制：**`Gang`成组防死锁**，以及**队内抢占（`Preempt`）与跨队列回收（`Reclaim`）**。

### Gang成组防死锁原理与作业编排实战

多机分布式训练必须凑齐全部`Worker`建立`NCCL`集合通信环才能启动计算。如果沿用原生`kube-scheduler`的逐`Pod`盲排模式，当集群剩余算力不足时（例如仅剩`8`张卡却并发提交两个各需`4`卡的任务，或仅剩`1`台空闲八卡节点却同时涌入多个`2`机`16`卡作业），各任务极易先占住部分节点后互相干等余卡释放，陷入**“占着卡却永远起不来”的分布式死锁**。

`Volcano`通过`gang`插件配合成组契约字段，在单次`Session`内存快照内执行**全或无（`All-or-Nothing`）原子试排**，从机制上根除部分占卡死锁：

- **成组契约映射**：在`Volcano Job`中声明`spec.minAvailable`（由`vc-controller-manager`自动映射为底层`PodGroup`的`spec.minMember`；主从多角色任务还可进一步通过`minTaskMember`按角色分别约束最小就绪数）。`allocate`阶段先在内存中校验集群能否一次性满足全部`minAvailable`资源需求，凑齐才批量提交绑定并驱动`PodGroup`从`Pending -> Inqueue -> Running`原子跃迁；只要差`1`张卡便瞬间回滚试排记录，作业留在`Inqueue / Pending`安静排队，绝不提前占住任何残缺节点；
- **运行态防半残回退**：分布式作业运行期间若因节点故障或外部驱逐损失了单个`Worker`，仅重建单`Pod`会导致其余存活节点空转等待通信超时。生产作业需同步在`spec.policies`中显式声明`PodEvicted -> RestartJob`（或`AbortJob`），确保任意成员离场即触发整组协同重排，杜绝“一半`Running`、一半`Pending`”的僵尸残态。

下面我们在`Ubuntu 26.04 LTS`集群上投递一个要求**`2`台八卡机器共`16`张`GPU`与`16`张`RDMA`网卡同时就位（`minAvailable: 2`）**的分布式训练`Volcano Job`：

```yaml
# gang-training-job.yaml —— 2 机 16 卡 Gang 成组防死锁分布式训练作业
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: llm-2node-16gpu-train
  namespace: default
spec:
  schedulerName: volcano
  queue: llm-pretrain
  # 核心成组契约：2 个八卡 Pod 必须同时拿到全部 16 张 GPU 与 16 张 RDMA 网卡，否则整组等待绝不半途占卡！
  minAvailable: 2
  maxRetry: 3
  policies:
    # 任意 Worker 异常或被驱逐时整组协同重排，杜绝半残节点空转占卡
    - event: PodEvicted
      action: RestartJob
    - event: TaskCompleted
      action: CompleteJob
  plugins:
    svc: []
    env: []
  tasks:
    - name: worker
      replicas: 2
      template:
        metadata:
          annotations:
            k8s.v1.cni.cncf.io/networks: |
              [
                {"name": "roce-rail0-net", "interface": "net1"},
                {"name": "roce-rail1-net", "interface": "net2"},
                {"name": "roce-rail2-net", "interface": "net3"},
                {"name": "roce-rail3-net", "interface": "net4"},
                {"name": "roce-rail4-net", "interface": "net5"},
                {"name": "roce-rail5-net", "interface": "net6"},
                {"name": "roce-rail6-net", "interface": "net7"},
                {"name": "roce-rail7-net", "interface": "net8"}
              ]
        spec:
          restartPolicy: OnFailure
          containers:
            - name: trainer
              image: harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04-nydus
              command: ["bash", "-c", "nvidia-smi -L && sleep 3600"]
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

提交作业并实时巡检`PodGroup`成组相位与作业状态：

```bash
# 提交成组训练作业，核验资源不足时的整组等待行为与凑齐后的原子跃迁（Pending -> Inqueue -> Running）
kubectl apply -f gang-training-job.yaml
kubectl get podgroup -o wide
kubectl get vcjob llm-2node-16gpu-train
```

实测验收时可以直观观察到核心防死锁效果：若集群当时仅剩`1`台空闲八卡节点且无可回收空间，该作业对应的`PodGroup`会稳定保持在`Inqueue / Pending`相位，**绝不会先把那`1`台机器占住引发死锁**；待第`2`台八卡节点空闲就绪后，`2`个八卡`Worker Pod`会在同一`Session`周期内原子完成绑定并同步进入`Running`。

### 避坑实战：碎片化引发的Inqueue队头阻塞与overcommit调优

在真实生产环境中，`Gang`虽然根除了“部分占卡互锁”，却常在算力碎片化时撞上另一种更隐蔽的**入队门禁层队头阻塞（`Enqueue Head-of-Line Blocking`，常被运维称为“伪死锁”）**：假设整个集群账面上恰好还剩`16`张空闲`GPU`，但零散分布在多台半满节点上（例如`4`台节点各剩`4`卡，凑不出`2`台完整八卡整机）。此时先提交一个需`2 × 8`卡的大任务`A`，紧接着再提交一个仅需`4`卡（甚至单机`8`卡）的小任务`B`，却会发现**`A`起不来、`B`也跟着被拒绝调度，集群`16`张空闲卡集体空转浪费**。

要理清这一现象的根因，必须先理解`Volcano`在`Pending`与`Running`之间引入**`enqueue`动作与`Inqueue`状态**的三重设计初衷：
1. **两阶段削峰，抑制无效`Pending Pod`洪峰（核心目的）**：作业提交后先只创建轻量级`PodGroup`（`Pending`态）；只有通过`enqueue`检查晋升为`Inqueue`后，`vc-controller-manager`才会真正批量实例化底层`Pod`。这避免了集群满载时瞬间创建数千个注定无法调度的`Pending Pod`拖垮`etcd`、`APIServer`广播以及单主`vc-scheduler`每秒一次的`Session`计算；
2. **`O(1)`总量粗筛，降低`allocate`试排开销**：`enqueue`仅按集群或队列的**资源总量账本**做快速预检，把明显超额的作业提前拦在门外，避免对所有排队任务反复执行昂贵的逐节点`Predicates + NodeOrder + Gang`试排；
3. **划定活跃候选集**：只有晋升`Inqueue`并生成`Pod`的作业，才会进入后续`allocate / preempt / reclaim / backfill`流水线。

伪死锁的根源，恰恰出在**`enqueue`（全集群/队列总量视野）与`allocate`（单机物理拓扑视野）的维度失配**：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 460, "nodeSpacing": 16, "rankSpacing": 26, "padding": 12}}}%%
flowchart LR
    S1["集群剩余 16 张碎卡<br/>（4 台节点各剩 4 卡，无完整八卡机）"] ==> S2["大任务 A（需 2×8 卡）进入 enqueue<br/>总量 16 ≤ 16 放行转 Inqueue<br/>账本扣减 16 卡虚拟入队额度"]
    S2 ==> S3["allocate 阶段成组试排失败<br/>Gang 回滚不占物理卡<br/>但 PodGroup 不会退回 Pending"]
    S3 ==> S4["小任务 B（需 4 卡）进入 enqueue<br/>已用 + Inqueue(16) + 4 > 16<br/>被门禁直接拒绝，碎卡全面空转"]
```

任务`A`在`enqueue`阶段账面过关后扣掉了`16`张虚拟入队额度，在`allocate`阶段因物理碎片成组失败，但`Volcano`默认不会将`allocate`失败的`PodGroup`退回`Pending`。结果任务`A`既占不到物理卡，又死死攥着入队账本额度，把后面明明能塞进碎卡的小任务`B`直接拦在了门外。

针对这一困局，生产中成本最低、生效最快的破僵手段，是**利用并调大`overcommit`插件的`overcommit-factor`系数**（如前文基线配置中由默认`1.2`调高至`1.5`，允许额外`50%`的资源请求进入`Inqueue`）。需要特别厘清：**`overcommit`插件仅注册`JobEnqueueableFn / JobEnqueuedFn`，只在`enqueue`阶段按`总资源 × overcommit-factor - 已用资源`放大入队缓冲窗口，绝不会导致物理节点上的`GPU`超卖**（节点真实分配仍由`allocate + predicates`严格校验`Allocatable`）。多出的`50%`排队缓冲允许小任务`B`越过卡在碎片里的任务`A`顺利建出`Pod`，再由`allocate / backfill`填进碎片卡，迅速盘活空转算力。

不过，调大`overcommit-factor`只是**放行小任务的短期止血手段**，真实生产落地时还必须警惕以下六类常见问题与边界陷阱：

| 常见生产陷阱 | 底层机理与触发症状 | 工程规避与排查建议 |
| :--- | :--- | :--- |
| **同队列`capability`截断盲区** | `enqueue`对所有插件实行**一票否决**：`overcommit`只放大集群总容量，而`capacity / proportion`仍按队列自身未放大的`capability`校验`allocated + inqueue + minReq <= capability`。若`A`、`B`在**同一队列**且`A`已吃满该队列`capability`，全局`overcommit-factor`调到`2.0`也救不了`B` | 通过`kubectl describe podgroup`区分事件：`resource in cluster is overused`为全局`overcommit`拦截，`queue resource quota insufficient`则为队列`capacity`拦截；同队列场景需合理放大队列`capability`、在自定义队列插件中独立引入队列级超额入队系数，或拆分整机与碎卡队列 |
| **缓冲上限二次锁死与控制面反噬** | `50%`缓冲仍是有限水库，若`2 ~ 3`个多机大作业同时被碎片卡在`Inqueue`，会再次打满缓冲触发阻塞；反之若盲目把系数拉到`3.0+`甚至关闭`overcommit`，又会退回海量`Pending Pod`洪峰拖慢`etcd`与单主`Session` | 结合集群最大单作业规模与日常排队深度，从`1.3 ~ 1.5`起步灰度调优，并持续观测`vc-scheduler`单轮`Session`耗时与集群`Pending Pod`总量 |
| **反向诱发大作业饿死与碎片恶化** | 小任务`B`不断越过`A`进入集群消费空闲卡，若持续有小任务涌入且打散落点，会把陆续释放的节点再次打碎，令大作业`A`永久凑不齐整机而饿死 | **治本必须打组合拳**：小任务入口叠加高`GPU`权重`binpack`紧塞半满机（详见[训推Binpack与Spread调度实战](https://johng.cn/ai/thousand-gpu-cluster/binpack-vs-spread-scheduling-for-training-and-inference)），运行期配合受控`Descheduler`腾退低水位碎卡（详见[智算集群碎片整理与重调度实战](https://johng.cn/ai/thousand-gpu-cluster/gpu-defragmentation-and-controlled-descheduler-practice)），并结合`priority / sla`等待提权或抢占保障高优大作业 |
| **异构同名卡混算失真** | 原生`overcommit`仅按资源名`nvidia.com/gpu`汇总全局总账，不区分`B200 / H200 / L40S`。当某一昂贵卡型已满载碎片化而另一廉价卡型大量空闲时，全局`1.5`倍总账仍会持续放行大量贵卡作业转`Inqueue`堆积无效`Pending Pod` | 异构多卡集群尽量按节点池/队列隔离，或在卡级配额插件中按具体卡型号分别核算`Inqueue`缓冲 |
| **监控误告警与弹性扩容误触发** | 放宽入队后原本留在`PodGroup=Pending`的作业会提前生成真实`Pending Pod`，可能触发按`Pending Pod`数量或时长配置的误告警；若集群接入了按`Pending Pod`驱动的`Cluster Autoscaler`，还可能诱发超出预期的过度扩容 | 将排队告警指标与`PodGroup`相位及队列配额关联解耦；启用云端节点弹性扩容的集群应谨慎评估`overcommit-factor`与节点组上限的联动 |
| **扩大`Session`扫描与抢占抖动** | 更多无法立即落位的`Pod`滞留于`Inqueue`中，每轮`1s`周期`Session`的`allocate / preempt / reclaim`都需重复扫描；若低优或核心作业未明确标注抢占边界，易引发无效抢占评估开销与状态抖动 | 严格落实后文`volcano.sh/preemptable: "true/false"`显式标注与`gang`保护阈值规范，控制无效抢占触发 |

### Preempt队内抢占与Reclaim跨队列回收实战

在实际生产配置中，`Preempt`与`Reclaim`常被混为一谈，其实两者的作用边界与生效前提截然不同：

| 对比维度 | 队内抢占（`preempt`动作） | 跨队列资源回收（`reclaim`动作） |
| :---: | :--- | :--- |
| **触发范围** | **同一个`Queue`内部**的高低优先级作业之间 | **不同`Queue`之间**（兄弟队列或跨部门队列） |
| **触发前提** | 同队列内提交了高`PriorityClass`的紧急作业而当前无空闲卡 | 队列`B`此前借用了集群闲置卡导致用量`> deserved`，此时欠配队列`A`提交了新作业 |
| **关键控制开关** | 受害作业允许被抢占（`volcano.sh/preemptable: "true"`），且新作业`PriorityClass`更高 | 借卡队列开启`spec.reclaimable: true`且受害作业允许被抢占，回收严格不跌破其`guarantee / deserved`底线 |

落地生产级抢占与跨队列回收策略时，需要重点把控两条工程红线：

1. **显式声明`volcano.sh/preemptable`**：在`Volcano`默认实现中，未声明`volcano.sh/preemptable`注解的作业默认可被抢占。生产规范应要求所有核心长训与在线推理显式配置`volcano.sh/preemptable: "false"`筑牢保护盾，所有闲时探索与弹性借卡作业显式配置`volcano.sh/preemptable: "true"`放开回收口；
2. **打通`gang`保护阈值与整组回收的协同**：默认配置下，`gang`插件会在`PreemptableFn / ReclaimableFn`中阻止把运行中作业驱逐至低于`minAvailable`水位（仅允许回收超出`minAvailable`的富余副本）。若业务希望跨队列`reclaim`（或队内`preempt`）能整组收回`replicas == minAvailable`的低优借卡作业，需如前文插件矩阵所示在`volcano-scheduler.conf`中为`gang`插件按需设置`enableReclaimable: false`（队内抢占同理可设`enablePreemptable: false`），并让低优借卡作业自身声明`PodEvicted -> RestartJob`（或`AbortJob`）策略——这样任一借卡`Pod`被回收即触发整个低优作业干净回退，立刻释放完整的八卡节点。

下面我们在集群中创建高低两档`PriorityClass`，先向兄弟队列`llm-multimodal`投递可回收的低优借卡作业，再向欠配的`llm-pretrain`队列投递高优核心重训作业，完成抢占与跨队列回收闭环验证：

```yaml
# priority-and-borrow-job.yaml —— 定义高低优先级并投递可回收的跨队列低优借卡作业
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: ai-job-high
value: 80000
globalDefault: false
description: "高优先级线上紧急重训与核心推理保障级别"
---
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: ai-job-low
value: 20000
globalDefault: false
description: "低优先级闲时探索实验与可被回收借卡任务级别"
---
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: multimodal-low-explore
  namespace: default
  annotations:
    # 显式放开回收口：允许在超额借卡或队内高优作业到来时被安全驱逐
    volcano.sh/preemptable: "true"
spec:
  schedulerName: volcano
  queue: llm-multimodal
  priorityClassName: ai-job-low
  minAvailable: 2
  maxRetry: 3
  policies:
    # 任一借卡 Pod 被 reclaim/preempt 驱逐即整组回退 Pending，避免残留半截任务占卡
    - event: PodEvicted
      action: RestartJob
    - event: TaskCompleted
      action: CompleteJob
  tasks:
    - name: worker
      replicas: 2
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: trainer
              image: harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04-nydus
              command: ["bash", "-c", "nvidia-smi -L && sleep 3600"]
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

待低优作业在`llm-multimodal`队列借卡拉起后，再向欠配的`llm-pretrain`队列提交受保护的高优核心作业（生产训练模板可按需挂载前文相同的`8`轨`RoCE`网络注解）：

```yaml
# llm-high-urgent-job.yaml —— 投递受保护的高优核心训练作业，触发跨队列 Reclaim 收回额定配额
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: llm-high-urgent-train
  namespace: default
  annotations:
    # 核心保护盾：禁止被同级或跨队列任务半途抢占中断
    volcano.sh/preemptable: "false"
spec:
  schedulerName: volcano
  queue: llm-pretrain
  priorityClassName: ai-job-high
  minAvailable: 2
  maxRetry: 3
  policies:
    - event: PodEvicted
      action: RestartJob
    - event: TaskCompleted
      action: CompleteJob
  tasks:
    - name: worker
      replicas: 2
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: trainer
              image: harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04-nydus
              command: ["bash", "-c", "nvidia-smi -L && sleep 3600"]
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

分步下发两类作业，实时观测两个队列的配额借还账本与驱逐事件：

```bash
# 1. 下发优先级定义与低优借卡作业，模拟兄弟队列 llm-multimodal 超额借占空闲八卡节点
kubectl apply -f priority-and-borrow-job.yaml

# 2. 向欠配队列 llm-pretrain 提交高优核心作业，触发 Reclaim 回收
kubectl apply -f llm-high-urgent-job.yaml

# 3. 核验两个队列的已分配资源账本、作业状态跃迁及调度器驱逐事件
kubectl get queue llm-pretrain llm-multimodal -o custom-columns=NAME:.metadata.name,ALLOCATED:.status.allocated
kubectl get vcjob llm-high-urgent-train multimodal-low-explore
kubectl get events --sort-by='.lastTimestamp' | grep -E "Evicted|Reclaim|Preempt"
```

实测可以清晰验证两类抢占与回收行为：
1. **跨队列回收（`Reclaim`）**：当`llm-multimodal`队列中的`multimodal-low-explore`超额借占了本属`llm-pretrain`的额定配额时，`llm-high-urgent-train`提交后，`vc-scheduler`会在`1`秒级周期内触发`reclaim`动作驱逐超借任务，配合`PodEvicted -> RestartJob`将低优作业整组回退为`Pending`，腾出完整八卡节点交付高优作业立刻拉起，且被回收队列的资源余量严格守住其`guarantee / deserved`底线；
2. **队内抢占（`Preempt`）**：若将上述两类高低优作业提交至同一个队列（例如同属`llm-pretrain`）且队内已无空闲卡，`vc-scheduler`则触发`preempt`动作依据`ai-job-high`（`80000`）高于`ai-job-low`（`20000`）的优先级裁决优先保障高优任务；而高优任务因显式声明`volcano.sh/preemptable: "false"`，启动后绝不会被其他任务半途抢占。

:::info 延伸阅读
关于在线推理服务（`Deployment`）与离线训练任务（`Volcano Job`）跨队列潮汐抢占的更细粒度类型识别与防互抢设计，可参考站内架构设计[Volcano跨队列资源抢占驱逐改进设计](https://johng.cn/cloud-native/volcano-cross-queues-reclaim-design)。
:::

## 总结

构建扛得住多部门激烈用卡博弈的生产级`Volcano`批调度中枢，关键在于吃透其全内存快照机制与四条配置准则：

1. **吃透`Session`快照下的`Actions × Plugins`正交设计**：依靠单主实例在`OpenSession`内串行执行`enqueue → allocate → preempt → reclaim → backfill`，在启用层级`capacity`时务必剔除与之互斥的默认`proportion`插件；同时合理配置`overcommit-factor`（如`1.3 ~ 1.5`），在拦截无效`Pending Pod`洪峰与防止碎卡诱发`Inqueue`队头阻塞之间取得平衡，并警惕同队列`capability`截断与大作业饿死风险。
2. **手工锁死`root`上限筑牢层级队列防崩底线**：遵循`guarantee <= deserved <= capability`三水位实现部门间闲时借卡、忙时秒级收回；务必预先为顶层`root`队列写入宽裕的静态`capability`，彻底免疫单机离线或`MIG`拆卡诱发的全局校验停摆，并在多代混插集群按需选择“一卡型一队列”隔离、`DRA / NodeGroup`社区原生新特性或自研插件实现卡型号级`Quota`精准管控。
3. **显式对齐`Gang`契约与可抢占边界**：所有多机分布式作业必须声明真实的`minAvailable`消除部分就绪死锁，同时养成显式标注`PriorityClass`与`volcano.sh/preemptable: "true/false"`的生产规范，确保紧急作业抢得动、核心长训稳得住。

搭好了`Volcano`集群级队列准入、`Gang`成组防死锁与跨队列抢占底座后，调度器已经能把成组工作负载精准分配至具备可用卡槽的物理节点。然而，把容器送进双路八卡服务器还远远不够——机箱内部`CPU`线程跨核漂移、跨`NUMA`访存失配与跨交换机通信跳数仍会悄悄吞噬掉大半性能。从下一篇开始，我们将进入**全栈拓扑感知调度**三部曲，首先攻克单机微观隔离的第一关：**单机`CPU`静态绑核调度深度实践**。

## 参考资料

- [Volcano Official Documentation: Architecture, Session Lifecycle & Actions/Plugins](https://volcano.sh/en/docs/architecture/)
- [Volcano Official Guide: Hierarchical Queue & Capacity Plugin Governance](https://volcano.sh/en/docs/hierarchical_queue/)
- [Volcano Official Guide: Gang Scheduling, Priority, Preemption & Reclamation](https://volcano.sh/en/docs/plugins/)
- [Volcano Source Code: Overcommit Plugin (`overcommit.go`)](https://github.com/volcano-sh/volcano/blob/master/pkg/scheduler/plugins/overcommit/overcommit.go)
- [Volcano User Guide: DeviceClass Quota & NodeGroup Resource Limits](https://github.com/volcano-sh/volcano/blob/master/docs/user-guide/how_to_use_dra_quota.md)
- [Kubernetes Official Documentation: Pod Priority and Preemption](https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/)
