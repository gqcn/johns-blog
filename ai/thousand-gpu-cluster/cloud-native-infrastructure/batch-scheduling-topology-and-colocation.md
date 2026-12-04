---
title: "4.4 大规模批调度、拓扑感知与潮汐混部"
url: "https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure/batch-scheduling-topology-and-colocation"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure/batch-scheduling-topology-and-colocation.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.4 大规模批调度、拓扑感知与潮汐混部"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-02"
updated: "2026-12-03"
description: "默认逐Pod调度器在千卡分布式负载下极易触发成组死锁、跨交换机通信降速、碎片卡空转与昼夜潮汐浪费。围绕训推调度底座选型与Volcano批调度核心、全栈拓扑感知、三池潮汐混部治理及装箱打散与碎片重调度闭环层层推进，最大化集群算力效能。"
keywords: ["千卡集群实战", "大规模算力调度", "批处理调度", "Slurm对比Kubernetes", "Volcano调度器", "Gang成组调度", "层级队列与抢占", "Binpack与Spread", "CPU静态绑核", "GPU NUMA亲和性", "Topology Manager", "网络拓扑感知调度", "HyperNode", "训推一体资源池", "潮汐调度治理", "pod-deletion-cost", "Descheduler碎片整理"]
---

# 4.4 大规模批调度、拓扑感知与潮汐混部

## 栏目定位与核心问题

经过前三个小节的建设，我们的`128`台八卡`Ubuntu 26.04 LTS`服务器已经拥有了强悍的高可用`Kubernetes v1.35`控制面、零损耗多轨`RDMA`容器网络以及按需切分的虚拟化算力原语。然而，**硬件入池仅仅赋予了集群“管得住单机”的手脚，真正决定上千张昂贵加速卡能否全天满负荷运转的中枢灵魂，在于顶层的集群算力调度器**。

如果直接沿用面向无状态网页微服务设计的原生默认调度器（`kube-scheduler`）去编排千卡分布式负载，或者脱离“训练”与“推理”的业务场景差异搞一刀切的调度策略，生产集群很快就会陷入四大核心困局：

- **“部分就绪”资源互锁与部门配额失衡**：分布式训练要求`16`台机器、`128`张卡同时就位才能启动`AllReduce`（全归约集合通信）握手，逐`Pod`盲派极易让两个大作业各抢一半机器僵死在原地；同时静态切分部门配额会导致忙的团队排长队、闲的团队空烧电。
- **脱离训推场景边界的调度选型误区**：在`7×24`小时在线推理场景中，云原生`Kubernetes`早已是毫无争议的绝对主力；真正存在调度路线分歧的是**大规模训练场景**——传统超算霸主`Slurm`及其衍生的`Slurm-on-K8s`（如`Slinky`）均专攻批处理训练而非在线推理。面对纯在线推理、独立超算训练专群与企业级训推一体共池等不同业务场景，底层调度底座究竟该如何科学抉择？
- **机内`CPU / NUMA`错位与跨交换机散落降速**：若宿主机`CPU`线程跨核漂移错失组批窗口、把`GPU 0`进程绑在跨`Socket`（处理器物理插槽）的远端内存与网卡上，或把一个`4`机`32`卡训练作业随机洒在横跨多层`Spine-Leaf`（叶脊架构）交换机的不同机柜里，微秒级通信延迟立刻翻倍，昂贵的无损网络性能直接腰斩。
- **训推昼夜潮汐治理难、缩容易误杀且遍地碎片卡**：潮汐混部的真正难点不在底层调度插件而在上层服务治理——不同在线业务峰谷规律异构且大模型冷启动慢，若不能按服务分时段设定最大最小副本并结合监控动态调整，混部便会沦为空谈；同时粗放缩容易误删保底池实例，脱离场景乱用装箱或重调度更会打碎整机或破坏线上容灾。

本节按**“痛点剖析与选型 → Volcano批调度底座 → 单机CPU绑核与GPU NUMA对齐 → 跨机网络拓扑聚拢 → 训推资源池混部与潮汐治理 → 事前装箱打散与事后碎片重调度”**的九篇递进脉络，系统锻造千卡云原生智算集群的智能调度大脑。

## 知识递进脉络

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14}}}%%
flowchart LR
    S1["批调度底座模块（28~29篇）<br/>调度痛点与分场景选型<br/>Volcano 队列 · Gang · 跨队列抢占"] ==> S2["全栈拓扑感知模块（30~32篇）<br/>单机 CPU 静态纯物理核绑定<br/>GPU/内存 NUMA 对齐 · 跨机 HyperNode"] ==> S3["混部潮汐与碎片治理模块（33~36篇）<br/>三池污点亲和 · 分时段潮汐与安全缩容<br/>训紧推散 Binpack/Spread · Descheduler 整理"]
```

九篇专章的核心技术边界与工程产出对照如下：

| 栏目文章 | 核心技术覆盖范围 | 关键工程实操与产出能力 |
| :--- | :--- | :--- |
| **[AI基础架构调度痛点剖析与底层调度器选型：Slurm对比云原生Kubernetes生态](https://johng.cn/ai/thousand-gpu-cluster/ai-scheduling-pain-points-and-slurm-vs-k8s)** | 六大调度痛点；先行划清“在线推理以`Kubernetes`为绝对主力、`Slurm`及`Slurm-on-K8s`（`Slinky`）均专攻训练批作业”的场景边界，对比训练侧三大路线与高网成熟度 | 立足纯推理、纯训练专群与训推一体共池场景做出严谨的调度底座选型，明确云原生调度需补齐的短板 |
| **[Volcano批调度核心架构与生产定制：Actions/Plugins机制、层级队列、Gang与跨队列抢占](https://johng.cn/ai/thousand-gpu-cluster/volcano-architecture-hierarchical-queue-gang-and-preemption)** | `Volcano`四大组件与`Session`内存快照机制，`Actions × Plugins`正交矩阵，层级队列三水位、按卡型号`Quota`治理，以及`Gang`成组与`Preempt / Reclaim`抢占实战 | 独立部署调优生产级`Volcano`批调度栈，实现多部门弹性借用、按卡型号控额与无死锁高优抢占 |
| **[单机CPU绑核调度深度实践：Kubelet静态绑核原理、性能实测对比与隐形深坑治理](https://johng.cn/ai/thousand-gpu-cluster/cpu-pinning-static-policy-benchmark-and-pitfalls)** | 宿主机`CPU`漂移对算子发射与连续批处理的放大效应，`Kubelet CPU Manager`（`static + full-pcpus-only`）机理，真实评测数据与四大准入深坑规避实战 | 压平在线推理`TPOT / TTFT P99`毛刺，规避`sidecar`的`QoS`静默退化、`SMTAlignmentError`与容器内`OpenMP`线程爆炸 |
| **[单机GPU与内存NUMA亲和调度实践：Kubelet四大Manager协同、带宽实测与拓扑失明治理](https://johng.cn/ai/thousand-gpu-cluster/gpu-numa-affinity-topology-manager-and-nrt-practice)** | 双路八卡主板非一致访存边界，跨`NUMA`锁页`DMA`、`KV`卸载与`GPUDirect RDMA`实测对比，`Topology Manager`位掩码合并机理及`NRT / Numatopo`防拓扑失明风暴 | 打通单机`CPU-DDR5-GPU-RDMA`四维零跨路同域锁定，根治`TopologyAffinityError`死循环与`Stranded GPU`搁浅 |
| **[跨机交换机网络拓扑感知调度实战：叶脊通信瓶颈、Volcano HyperNode建模与最小跳数聚拢](https://johng.cn/ai/thousand-gpu-cluster/network-topology-aware-scheduling-volcano-hypernode)** | 叶脊胖树跨单元散落与`ECMP`冲突损耗，`Volcano HyperNode`多层树、`Hard / Soft`与`LCA`打分公式，`IB`对比`RoCEv2`网管差异与分制式拓扑自动发现方案（商业`UFM / NetQ`、开源`Topograph / OpenSM / LLDP`）及自研八轨聚类防抖原理 | 按`IB / RoCEv2`网络特征自动构建性能域树，将多机分布式训练精准吸附于同一`SU`最小交换机跳数内 |
| **[训推一体资源池混部架构设计：三池隔离边界、三道节点污点防线与软硬亲和引流实战](https://johng.cn/ai/thousand-gpu-cluster/unified-training-inference-pool-taint-and-affinity-design)** | 昼夜峰谷供需悖论，“双专属保底（`inference + training`）+ 弹性混部（`hybrid`）”三池架构，三道`NoSchedule`节点污点防线与软硬`NodeAffinity`联动跨队列`Reclaim`实战 | 焊死训推物理隔离红线，实现平时各守主场、夜间训练借卡吃满算力、日间洪峰秒级抢占回收的双向闭环 |
| **[在线推理与离线训练潮汐调度治理：分时段容量护栏、自研潮汐控制器与安全缩容控制](https://johng.cn/ai/thousand-gpu-cluster/tidal-scheduling-governance-autoscaler-and-scale-down-control)** | 剖析潮汐混部“难在服务治理”本质与原生`HPA`四大短板；设计按业务分时段`[min, max]`、推理平台自定义潮汐控制器与监控校准闭环，落地`pod-deletion-cost`精准退混部池 | 建立“一服一策”容量治理与`FinOps`激励，确保晚间缩容`100%`优先清空`hybrid`混部池且在途线上请求零报错 |
| **[训推差异化Binpack与Spread调度实战：紧密装箱消除碎卡、推理容灾打散与共池权重协同](https://johng.cn/ai/thousand-gpu-cluster/binpack-vs-spread-scheduling-for-training-and-inference)** | 离线碎卡任务`Binpack`紧装箱留整机对比在线推理多副本跨机柜`Spread`打散保容灾，`Volcano binpack`加权公式、双层推理打散约束与共池`nodeorder`权重平衡实战 | 化解统一`Volcano`实例下全局装箱与推理打散的共池冲突，兼顾八卡整机留存率与线上高可用容灾 |
| **[智算集群碎片整理与受控重调度实战：Descheduler双轨分治、碎卡腾退与长训零打扰保护](https://johng.cn/ai/thousand-gpu-cluster/gpu-defragmentation-and-controlled-descheduler-practice)** | 生命周期交替引发的碎卡残局与混部滞留漂移，辨析`HighNodeUtilization`与`LowNodeUtilization`选型深坑，落地`Descheduler v1alpha2`训推双`Profile`隔离与安全门禁 | 在`100%`零打扰多机基座长训与线上打散容灾的前提下，自动化腾空低水位碎卡节点并引导混部副本温和归位 |

## 栏目文章

## 目录导航

- [28 | AI基础架构调度痛点剖析与底层调度器选型：Slurm对比云原生Kubernetes生态](https://johng.cn/ai/thousand-gpu-cluster/ai-scheduling-pain-points-and-slurm-vs-k8s.md)：千卡集群若沿用默认逐Pod调度器易陷入成组死锁与拓扑降速，脱离训推负载差异谈调度选型更易踩坑。剖析六大调度痛点，先行划清推理以Kubernetes为主力、Slurm系专攻训练的场景边界，对比高网训练能力与演进路径。
- [29 | Volcano批调度核心架构与生产定制：Actions/Plugins机制、层级队列、Gang与跨队列抢占](https://johng.cn/ai/thousand-gpu-cluster/volcano-architecture-hierarchical-queue-gang-and-preemption.md)：原生Kubernetes缺乏成组调度、部门层级配额借用与按卡型号控额能力，难以直接承载企业多租户千卡训练。拆解Volcano会话动作与插件机制，基于Ubuntu 26.04落地层级队列、卡级配额、Gang防死锁与跨队列抢占。
- [30 | 单机CPU绑核调度深度实践：Kubelet静态绑核原理、性能实测对比与隐形深坑治理](https://johng.cn/ai/thousand-gpu-cluster/cpu-pinning-static-policy-benchmark-and-pitfalls.md)：大模型训推中宿主机CPU线程漂移与超线程互扰，极易放大算子发射毛刺并令在线推理错失组批窗口。实测对比CPU绑核真实收益，拆解Kubelet静态绑核与全物理核机制、四大准入深坑规避对策，基于Ubuntu 26.04落地绑核实战。
- [31 | 单机GPU与内存NUMA亲和调度实践：Kubelet四大Manager协同、带宽实测与拓扑失明治理](https://johng.cn/ai/thousand-gpu-cluster/gpu-numa-affinity-topology-manager-and-nrt-practice.md)：双路八卡节点若忽视非一致访存边界，跨插槽锁页拷贝与显存直通带宽将惨遭腰斩甚至降级。实测GPU与内存跨NUMA性能损耗，解析Kubelet四大管理器位掩码对齐机制、拓扑失明风暴治理及NRT插件，落地四维同域绑定实战。
- [32 | 跨机交换机网络拓扑感知调度实战：叶脊通信瓶颈、Volcano HyperNode建模与最小跳数聚拢](https://johng.cn/ai/thousand-gpu-cluster/network-topology-aware-scheduling-volcano-hypernode.md)：多机分布式训练若散落于不同可扩展单元，跨脊多跳绕行与哈希冲突将严重拉低集合通信带宽。剖析HyperNode性能域与LCA打分，详解IB与RoCE管理差异、商业及开源拓扑自动发现方案与自研原理，落地最小跳数聚拢实战。
- [33 | 训推一体资源池混部架构设计：三池隔离边界、三道节点污点防线与软硬亲和引流实战](https://johng.cn/ai/thousand-gpu-cluster/unified-training-inference-pool-taint-and-affinity-design.md)：训推集群静态物理分池易致夜间推理卡闲置过半，全量无边界混塞又会引发线上尾延迟抖动并打碎八卡整机。对比三大池化架构，设计双专属保底加弹性混部三池容量模型、三道节点污点防线与软硬亲和双向溢出模板，联动跨队列抢占落地实战。
- [34 | 在线推理与离线训练潮汐调度治理：分时段容量护栏、自研潮汐控制器与安全缩容控制](https://johng.cn/ai/thousand-gpu-cluster/tidal-scheduling-governance-autoscaler-and-scale-down-control.md)：潮汐调度真正难点不在底层插件而在服务治理，且原生HPA因被动滞后与静态上下限难以扛住大模型分钟级冷启动。阐述分时段副本护栏、推理平台自定义潮汐控制器与监控调优闭环，并结合删除成本源码实现优先回收混部池的安全缩容。
- [35 | 训推差异化Binpack与Spread调度实战：紧密装箱消除碎卡、推理容灾打散与共池权重协同](https://johng.cn/ai/thousand-gpu-cluster/binpack-vs-spread-scheduling-for-training-and-inference.md)：全集群一刀切节点打分极易顾此失彼：单卡训练若打散会打碎八卡整机卡死成组大作业，在线推理若装箱同机又会引爆宕机团灭与带宽争抢。对比训紧推散机理，拆解Volcano装箱公式、双层推理打散约束与共池权重调优实战。
- [36 | 智算集群碎片整理与受控重调度实战：Descheduler双轨分治、碎卡腾退与长训零打扰保护](https://johng.cn/ai/thousand-gpu-cluster/gpu-defragmentation-and-controlled-descheduler-practice.md)：仅靠初始装箱无法阻止长短作业交替退出留下的碎卡残局，而盲目全局重调度又会误驱逐在线推理与千卡长训。剖析生命周期碎片与高低水位插件选型陷阱，设计Descheduler训推双Profile隔离、预检门禁与碎卡腾退实战。
