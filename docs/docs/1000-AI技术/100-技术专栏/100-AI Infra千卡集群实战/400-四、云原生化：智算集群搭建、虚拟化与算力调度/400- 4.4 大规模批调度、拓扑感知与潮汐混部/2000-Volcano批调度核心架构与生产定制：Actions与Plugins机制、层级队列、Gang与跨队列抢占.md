---
slug: "/ai/thousand-gpu-cluster/volcano-architecture-hierarchical-queue-gang-and-preemption"
title: "26 | Volcano批调度核心架构与生产定制：Actions/Plugins机制、层级队列、Gang与跨队列抢占"
hide_title: true
keywords:
  - 千卡集群实战
  - Volcano调度器
  - vc-scheduler
  - PodGroup
  - Session调度周期
  - Actions与Plugins
  - 层级队列
  - capacity插件
  - DRF公平共享
  - Gang成组调度
  - 智算卡Quota
  - capacity-card
  - Preempt队内抢占
  - Reclaim跨队列回收
  - PriorityClass
  - Ubuntu 26.04 LTS
description: "原生Kubernetes缺乏成组调度、部门层级配额借用与按卡型号控额能力，难以直接承载企业多租户千卡训练。拆解Volcano会话动作与插件机制，基于Ubuntu 26.04落地层级队列、卡级配额、Gang防死锁与跨队列抢占。"
toc_max_heading_level: 3
last_update:
  date: "2026-12-01"
---

## Volcano架构与会话周期

![Volcano批调度核心架构与生产定制全景：串联四大组件与Session快照周期、Actions乘Plugins正交扩展机制、三级层级队列借还与卡型号Quota管控及Gang与Preempt/Reclaim抢占实战](<assets/Volcano批调度核心架构与生产定制：Actions与Plugins机制、层级队列、Gang与跨队列抢占/image.webp>)

作为`CNCF`首个专为高性能计算与大模型训推孵化的云原生批调度系统，**`Volcano`**并不是对默认`kube-scheduler`的小修小补，而是重新构建了一套**以“成组作业（`PodGroup`）”和“多租户资源队列（`Queue`）”为一等公民的全内存快照调度引擎**。

### 四大核心组件与PodGroup解耦桥梁

在`Kubernetes`集群中部署`Volcano`后，主要由以下四个组件协同运转：

1. **`vc-admission`（准入校验与注入器）**：通过`Mutating / Validating Webhook`（准入变更与校验回调钩子）拦截作业提交请求，校验队列合法性并自动补全默认字段；
2. **`vc-controller-manager`（生命周期控制器）**：负责调谐`Volcano Job`、`Queue`与**`PodGroup`**自定义资源；更重要的是，它会自动为原生`Deployment / ReplicaSet / StatefulSet`以及第三方训练框架作业派生对应的`PodGroup`对象（并将工作负载上所有以`volcano.sh/`开头的注解自动传播到`PodGroup`上），使一套调度器同时通吃离线批作业与在线推理服务！
3. **`vc-scheduler`（全内存快照批调度器）**：通过`etcd`租约选主（`Leader Election`）保证全局**单主实例串行决策**——先由`Scheduler Cache`通过`Informer`（`K8s`增量列表监听缓存机制）实时同步集群全量节点、`Pod`、`PodGroup`与`Queue`状态；每隔固定周期（默认`1s`）调用`OpenSession`冻结一份**一致性内存快照（`Session`）**，在内存中极速完成成组预分配、抢占推演与配额扣减，确认满足成组条件后再异步提交绑定，最后`CloseSession`释放快照。
4. **`vc-agent`（可选节点级守护代理）**：用于单机在线离线微观资源隔离与超卖驱逐场景。

![Volcano调度器内部核心工作流：Cache基于PodGroup重构作业视图，周期性开启Session依次串行执行enqueue、allocate、preempt、reclaim、backfill五大Action并按需回调右侧各Plugin注册函数](<../../../../../2000-云原生/400-Volcano/40000-Volcano扩展开发/assets/7000-Volcano调度器支持智算卡Quota改进方案/image.webp>)

为什么`Volcano`能做到严丝合缝的成组调度与精确额度管控？秘诀就在于这套**“单主实例 + `Session`内存预演”**架构：默认`kube-scheduler`每次眼里只有`1`个`Pod`，而`vc-scheduler`在单个`Session`内一次性纵览所有待调度任务，假设性地把`16`个`Pod`试排到节点内存账本上——如果排到第`15`个发现没卡了，直接在内存里瞬间回滚前`14`个试排记录，绝不向`APIServer`发出半个残缺的绑定请求！

## Actions与Plugins机制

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
| **`priority`** | 基于`Queue`优先级、`Job PriorityClass`（作业优先级类别）与任务级优先级排序并裁决抢占资格 | 必须置于第一层`tier`首位，保障核心业务绝对优先权 |
| **`capacity`** | **支持层级队列（`enableHierarchy: true`）**，基于`guarantee / deserved / capability`三水位精确控额与回收 | **与默认启用的`proportion`（按权重比例分池）插件严格互斥，切勿同时开启**！ |
| **`drf`** | 主导资源公平算法（`Dominant Resource Fairness`），按作业消费最紧缺资源（如`GPU`占比）动态均衡公平度 | 防止单一大户提交海量小任务饿死同队列内其他成员 |
| **`overcommit`** | 控制`enqueue`阶段准入放大系数，当队列额度或集群总资源不足时提前拦截`PodGroup`转`Inqueue`（入队放行状态） | **隐藏防雪崩神器**：避免配额不足时狂建数千个`Pending Pod`拖慢控制面 |
| **`predicates`** | 完整复用原生`kube-scheduler`的节点亲和性、污点容忍、端口冲突与卷挂载硬过滤规则 | 生产必选基础过滤层，确保与原生`K8s`调度语义`100%`兼容 |
| **`nodeorder` / `binpack`** | 对通过硬过滤的候选节点综合打分；`binpack`支持为`nvidia.com/gpu`配置高权重实现紧密装箱 | 训练碎卡池强烈建议拉高`binpack.resources.nvidia.com/gpu`权重避免碎片 |

## Volcano部署与基线配置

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

企业千卡集群往往按照**“公司总池（`root`）→ 一级研发事业部（如大模型部、多模态部）→ 二级项目组队列”**的组织架构逐级切分算力账本。

### 三水位层级队列模型与生产停摆防坑红线

开启`capacity`（`enableHierarchy: true`）后，每个`Queue`通过三个单调递增的资源水位控制“保底、应得与借用上限”，严格遵循铁律**`guarantee <= deserved <= capability`**：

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

![同一集群内与通用推理卡共享nvidia.com/gpu资源名的旗舰NVIDIA HGX B200八卡全互联底板实物：单套造价高昂，生产多租户平台必须在调度器侧按具体卡型号维度独立管控队列Quota](<../../200-二、单机基石：算力芯片、主机拓扑与底层通信栈/100- 2.1 智算芯片架构与CUDA运行时/assets/主流智算加速卡谱系与硬件形态选型：GPU与NPU规格对比及SXM与PCIe差异/image-1.webp>)

在企业级生产定制中，标准且无侵入的扩展架构是基于`Volcano Plugin`接口编写轻量级**`capacity-card`卡维度配额插件**：
- **旁路注解声明**：不污染原生`capability`字段，直接在`Queue`上通过注解声明精确到主卡与切片规格的配额字典（如`volcano.sh/card.quota: '{"NVIDIA-B200": 8, "NVIDIA-L40S": 16, "NVIDIA-H20/mig-1g.12gb": 4}'`）；
- **利用`volcano.sh/`前缀自动透传**：在工作负载与`Pod`模板打上`volcano.sh/card.name`注解，借助`vc-controller`自动透传至`PodGroup`的内置机制，在单线程`Session`的`JobEnqueueableFn`与`AllocatableFn`钩子中结合节点`GFD`（`GPU`硬件特征发现组件）标签实时核减对应卡型余额（包括`HPA`水平`Pod`自动扩缩容增减的副本），实现多代异构卡的精准防越权隔离。

:::info 延伸阅读
关于层级队列停摆故障的源码定位过程与`capacity-card`卡级配额插件的完整接口实现细节，可分别参考站内专题[Volcano层级队列配置引发的调度器系统性故障排查](/cloud-native/volcano-hierarchy-queue-scheduling-issue)与[Volcano调度器支持智算卡Quota改进方案](/cloud-native/volcano-accelerator-card-quota-improvement)。
:::

## Gang防死锁与跨队列抢占实战

配妥队列体系后，我们重点区分并实操最核心的两把调度利剑：**`Gang`成组防死锁**，以及**队内抢占（`Preempt`）对比跨队列回收（`Reclaim`）**。

![Volcano队内抢占Preempt与跨队列回收Reclaim及Gang原子驱逐协同机制全景对比](<assets/Volcano批调度核心架构与生产定制：Actions与Plugins机制、层级队列、Gang与跨队列抢占/image-1.webp>)

初学者极易把`Preempt`和`Reclaim`混为一谈，其实两者的作用边界截然不同：

| 对比维度 | 队内抢占（`preempt`动作） | 跨队列资源回收（`reclaim`动作） |
| :---: | :--- | :--- |
| **触发范围** | **同一个`Queue`内部**的高低优先级作业之间 | **不同`Queue`之间**（兄弟队列或跨部门队列） |
| **触发前提** | 同队列内提交了高`PriorityClass`的紧急作业而当前无空闲卡 | 队列`B`此前借用了集群闲置卡导致用量`> deserved`，此时欠配队列`A`提交了新作业 |
| **关键控制开关** | 受害作业未禁抢占（`volcano.sh/preemptable: "true"`），且新作业优先级更高 | 借卡队列配置了`spec.reclaimable: true`，且被回收部分不跌破其`guarantee / deserved`底线 |

### 配置多级PriorityClass并落地成组抢占验证

下面我们在`Ubuntu 26.04 LTS`集群上创建高低两档`PriorityClass`，并投递一个要求**`2`台八卡机器共`16`张`GPU`同时就位（`minAvailable: 2`）**的高优分布式训练`Volcano Job`：

```yaml
# priority-and-gang-job.yaml —— 定义高低优先级并投递 2 机 16 卡 Gang 成组防死锁分布式训练作业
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
  name: llm-2node-16gpu-train
  namespace: default
  annotations:
    # 核心开关：高优核心任务显式禁止被同级或跨队列任务半途抢占中断
    volcano.sh/preemptable: "false"
spec:
  schedulerName: volcano
  queue: llm-pretrain
  priorityClassName: ai-job-high
  # 核心成组契约：2 个八卡 Pod 必须同时拿到全部 16 张 GPU 与 16 张 RDMA 网卡，否则整组等待绝不半途占卡！
  minAvailable: 2
  maxRetry: 3
  policies:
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

提交作业并通过`kubectl`实时巡检`PodGroup`成组状态与队列资源借还账本：

```bash
# 提交成组训练作业，核验 PodGroup 相位从 Pending -> Inqueue -> Running 的原子跃迁及队列已分配账本
kubectl apply -f priority-and-gang-job.yaml
kubectl get podgroup -o wide
kubectl get vcjob llm-2node-16gpu-train
kubectl get queue llm-pretrain -o jsonpath='{.status.allocated}' | jq .
```

测试时可以直观验证两条黄金行为：
1. 若集群当时仅剩`1`台空闲八卡节点且无可抢占任务，该作业的`PodGroup`会安静保持`Inqueue / Pending`，**绝不会先把那`1`台机器占住引发死锁**；
2. 若兄弟队列`llm-multimodal`此时正用低优探索作业（设`priorityClassName: ai-job-low`、`volcano.sh/preemptable: "true"`）超额借占着本属`llm-pretrain`的额定份额，`vc-scheduler`会在`1`秒内触发`reclaim`动作将超借的低优作业**按`Gang`整组原子驱逐**，腾出完整的八卡节点交付给`llm-2node-16gpu-train`立刻拉起！

:::info 延伸阅读
关于在线推理服务（`Deployment`）与离线训练任务（`Volcano Job`）跨队列潮汐抢占的更细粒度类型识别与防互抢设计，可参考站内架构设计[Volcano跨队列资源抢占驱逐改进设计](/cloud-native/volcano-cross-queues-reclaim-design)。
:::

## 总结

构建扛得住多部门激烈用卡博弈的生产级`Volcano`批调度中枢，关键在于吃透其全内存快照机制与四条配置准则：

1. **吃透`Session`快照下的`Actions × Plugins`正交设计**：依靠单主实例在`OpenSession`内串行执行`enqueue → allocate → preempt → reclaim → backfill`，在启用层级`capacity`时务必剔除与之互斥的默认`proportion`插件，并保留`overcommit`拦截无效`Pending Pod`洪峰。
2. **手工锁死`root`上限筑牢层级队列防崩底线**：遵循`guarantee <= deserved <= capability`三水位实现部门间闲时借卡、忙时秒级收回；务必预先为顶层`root`队列写入宽裕的静态`capability`，彻底免疫单机离线或`MIG`拆卡诱发的全局校验停摆，并在多代混插集群按需引入卡型号级`Quota`旁路管控。
3. **显式对齐`Gang`契约与可抢占边界**：所有多机分布式作业必须声明真实的`minAvailable`消除部分就绪死锁，同时养成显式标注`PriorityClass`与`volcano.sh/preemptable: "true/false"`的生产规范，确保紧急作业抢得动、核心长训稳得住。

## 参考资料

- [Volcano Official Documentation: Architecture, Session Lifecycle & Actions/Plugins](https://volcano.sh/en/docs/architecture/)
- [Volcano Official Guide: Hierarchical Queue & Capacity Plugin Governance](https://volcano.sh/en/docs/hierarchical_queue/)
- [Volcano Official Guide: Gang Scheduling, Priority, Preemption & Reclamation](https://volcano.sh/en/docs/plugins/)
- [Kubernetes Official Documentation: Pod Priority and Preemption](https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/)
