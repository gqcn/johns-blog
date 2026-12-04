---
title: "四、云原生化：智算集群搭建、虚拟化与算力调度"
url: "https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-01"
updated: "2026-12-01"
description: "百台八卡裸金属服务器通过准入验收后，静态独占分机极易导致资源孤岛、环境冲突与算力闲置。立足云原生池化视角，围绕大规模Kubernetes底座调优、异构设备自运维、高速容器通信、细粒度切分与智能调度层层推进，盘活千卡算力资源。"
keywords: ["千卡集群实战", "云原生智算集群", "Kubernetes集群搭建", "资源池化", "控制面调优", "NFD节点特性发现", "GPU Operator", "Network Operator", "大模型容器镜像", "Dragonfly P2P", "Nydus按需懒加载", "多平面容器网络", "GPU虚拟化切分", "批处理算力调度", "拓扑感知调度", "在线离线混部"]
---

# 四、云原生化：智算集群搭建、虚拟化与算力调度

## 栏目定位与阅读引导

在[单机基石](https://johng.cn/ai/thousand-gpu-cluster/single-node-foundation)与[规模扩展](https://johng.cn/ai/thousand-gpu-cluster/scale-out-infrastructure)两个栏目中，我们已经完成了单机`NUMA / PCIe / NVSwitch`拓扑勘察、跨机`400G/800G RDMA`无损组网、全闪并行存储与本地`NVMe`缓存调优，并通过`DCGM`四级烤机与千卡`NCCL`矩阵压测验收了`128`台`Ubuntu 26.04 LTS`黄金基线裸金属服务器。至此，千卡智算集群的物理底座已经全面达标。

然而，手握上百台验收合格的裸金属八卡服务器，若直接用电子表格把机器按固定`IP`静态分给不同算法部门独占使用，很快就会陷入“一边排队等卡、一边空转烧电”的资源孤岛困局：

- 多团队在宿主机混跑不同版本的`Python`与`PyTorch`框架极易互相污染，而在构建高可用`Kubernetes`集群纳管千卡算力时，又该如何防止海量作业状态突发冲垮`etcd`与控制面？
- 面对上千张`GPU`与上千张`RDMA`高速网卡，如何告别繁琐易错的手工脚本，实现硬件特征自动发现与设备插件的声明式自运维，同时化解百台节点并发拉取数十`GB`大模型镜像的冷启动风暴？
- 容器隔离命名空间引入之后，如何在不损失微秒级`RDMA`直通性能的前提下，进一步实现细粒度切卡共享、成组拓扑感知批调度以及在线推理与离线训练的高效协同？

本章聚焦**从物理裸金属千卡集群向云原生统一算力资源池跃迁的系统工程**，按由底向上、理论选型与生产实操紧密咬合的节奏，逐层打通智算集群云原生化的核心技术闭环。

:::tip 阅读建议
本章所有涉及集群组件部署、容器运行时调优与配置落地的实战操作，均延续前序基线统一以**`Ubuntu 26.04 LTS`**服务器环境为例，并提供可直接执行的命令、配置清单与验证判据。若对裸机`nvidia-open`驱动基线、`CDI`声明式注入或四网物理隔离编址尚不熟悉，建议先回顾[智算节点GPU环境搭建实战](https://johng.cn/ai/thousand-gpu-cluster/gpu-baremetal-baseline-and-container-cdi-practice)与[千卡RDMA网络软件配置与运维实战](https://johng.cn/ai/thousand-gpu-cluster/rdma-software-configuration-qos-and-subnet-ops-practice)。
:::

## 栏目目录

## 目录导航

### 4.1 云原生集群底座与超大镜像加速

- [4.1 云原生集群底座与超大镜像加速](https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure/k8s-foundation-and-image-acceleration.md)：千卡裸金属节点入池Kubernetes时，常遭遇大规模控制面雪崩、上千张GPU与RDMA网卡手工运维失控及数十GB大模型镜像并发拉取风暴。聚焦控制面调优、双Operator声明式自运维与Dragonfly懒加载分发，筑牢云原生算力底座。
- [18 | 云原生千卡Kubernetes集群架构选型与控制面调优实战：部署方案对比、独立etcd与大规模参数基线](https://johng.cn/ai/thousand-gpu-cluster/k8s-cluster-architecture-and-control-plane-tuning.md)：千卡裸金属集群若沿用静态分机易陷入算力孤岛，而直接套用默认Kubernetes参数又会因突发作业冲垮etcd并写爆系统盘。对比主流部署架构、常用K8s安装工具与控制面拓扑，基于Ubuntu 26.04落地独立etcd、盘位分离与大规模调优。
- [19 | 智算节点特征发现与Operator自运维实战：NFD、GPU Operator与Network Operator协同落地](https://johng.cn/ai/thousand-gpu-cluster/nfd-gpu-operator-and-network-operator-practice.md)：千卡集群横跨上千张GPU与RDMA网卡，靠人工打标与零散脚本维护极易配置漂移并引发多内核驱动冲突。详解NFD与GFD硬件发现机理，对比全容器化与混合托管架构，基于Ubuntu 26.04落地双Operator声明式自运维。
- [20 | 云原生大模型容器镜像架构与极速分发实战：OCI对比Apptainer SIF、Dragonfly P2P与按需懒加载](https://johng.cn/ai/thousand-gpu-cluster/container-image-formats-dragonfly-p2p-and-lazy-loading.md)：百台节点并发拉取数十GB大模型镜像极易打爆中心仓库带宽，导致千卡作业冷启动干等数十分钟。对比Apptainer SIF、OCI与Nydus格式，基于Ubuntu 26.04落地Harbor无感自动转换、Dragonfly P2P与懒加载。

### 4.2 云原生高性能多平面容器网络

- [4.2 云原生高性能多平面容器网络](https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure/multi-plane-container-network.md)：千卡节点入池Kubernetes后，默认单网卡Overlay不仅引发隧道损耗与流量互掐，容器四道隔离墙更会阻断RDMA直通导致内存报错或退回TCP。先吃透双平面解耦与RDMA架构选型原理，再贯通安装配置与四步线速验收实战。
- [21 | 云原生千卡容器网络架构设计：从容器隔离痛点到多平面RDMA方案选型](https://johng.cn/ai/thousand-gpu-cluster/cni-selection-and-multus-dual-plane-architecture.md)：裸金属调通的400G RDMA网络进入K8s容器后，极易因单网卡隧道损耗与容器四道隔离墙引发内存报错或静默退化回TCP。从底层成因切入，通俗拆解控制与算力双平面解耦、主CNI选型、两套RDMA接入架构及IB与RoCEv2选型决策。
- [22 | 云原生千卡多平面容器网络与Pod间RDMA落地实战：从底座配置到线速验收](https://johng.cn/ai/thousand-gpu-cluster/pod-rdma-zero-loss-communication-ib-and-roce-practice.md)：多平面容器网络与Pod间RDMA方案选定后，若部署顺序错乱、漏开锁页配额或漏配无损参数，仍会导致容器崩溃或静默回退TCP。基于Ubuntu 26.04贯通运行时解锁、Cilium锁口、Multus与NV-IPAM部署及四步线速验收。

### 4.3 GPU虚拟化切分与动态资源分配

- [4.3 GPU虚拟化切分与动态资源分配](https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure/gpu-virtualization-and-dra.md)：整卡独占分配在交互开发与小模型推理中极易造成显存算力空转，而盲目切卡又易引发越界崩溃与性能干扰。围绕虚拟化选型与Time-Slicing、MPS空间并发、MIG物理拆卡、HAMi软切卡及DRA动态分配五篇递进，实现安全池化共享。
- [23 | GPU虚拟化与共享方案介绍：分层拦截机理、五大技术路线对比与Time-Slicing实践](https://johng.cn/ai/thousand-gpu-cluster/gpu-virtualization-and-sharing-overview.md)：整卡独占分配在交互开发与轻量推理中极易造成算力空转，盲目混跑又面临显存抢占与故障连坐风险。拆解用户态、内核态、芯片级与虚机层虚拟化机理，对比五大共享路线与硬件约束，基于Ubuntu 26.04落地Time-Slicing切卡。
- [24 | CUDA MPS方案介绍与切卡实践：Volta+空间并发原理、故障边界与Ubuntu 26.04落地](https://johng.cn/ai/thousand-gpu-cluster/cuda-mps-architecture-and-sharing-practice.md)：时间片轮转在小模型多进程并发推理下频繁触发GPU上下文切换抖动，难以榨干流式多处理器空间算力。剖析Volta+代际CUDA MPS硬件队列直通并发机理、算力显存配额与故障传染红线，基于Ubuntu 26.04落地MPS切卡实践。
- [25 | MIG物理拆卡方案介绍与切卡实践：芯片级全通路隔离、Mixed混拆与NVML阻塞排障](https://johng.cn/ai/thousand-gpu-cluster/nvidia-mig-partitioning-and-troubleshooting-practice.md)：多租户生产推理若采用软件共享极易遭受显存带宽争抢与异常越界连坐，难以兑现严苛SLA承诺。拆解NVIDIA MIG硅片级全通路物理隔离与GI/CI模型，基于Ubuntu 26.04落地Mixed非对称混拆及NVML死锁阻塞排障。
- [26 | HAMi软切卡方案介绍与实践：用户态CUDA驱动劫持原理、组件协同与Ubuntu 26.04落地](https://johng.cn/ai/thousand-gpu-cluster/hami-vgpu-principles-and-slicing-practice.md)：海量L40S/L4通用PCIe加速卡与国产NPU缺乏硬件MIG拆卡能力，软共享又难以兼顾MB级显存硬隔离与系统内核安全。剖析CNCF HAMi四组件协同与LD_PRELOAD劫持CUDA驱动机理，基于Ubuntu 26.04落地软切卡。
- [27 | Kubernetes DRA方案介绍与实践：结构化动态资源分配架构、CEL筛选与同域拓扑编排](https://johng.cn/ai/thousand-gpu-cluster/kubernetes-dra-architecture-and-practice.md)：传统Device Plugin仅支持哑整数计数且选节点与选卡两阶段割裂，难以表达属性筛选、多Pod按需共卡与跨设备拓扑约束。解析Kubernetes v1.35 DRA四大原语、切卡资源上报与多Pod共卡流程并落地实战。

### 4.4 大规模批调度、拓扑感知与潮汐混部

- [4.4 大规模批调度、拓扑感知与潮汐混部](https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure/batch-scheduling-topology-and-colocation.md)：默认逐Pod调度器在千卡分布式负载下极易触发成组死锁、跨交换机通信降速、碎片卡空转与昼夜潮汐浪费。围绕训推调度底座选型与Volcano批调度核心、全栈拓扑感知、三池潮汐混部治理及装箱打散与碎片重调度闭环层层推进，最大化集群算力效能。
- [28 | AI基础架构调度痛点剖析与底层调度器选型：Slurm对比云原生Kubernetes生态](https://johng.cn/ai/thousand-gpu-cluster/ai-scheduling-pain-points-and-slurm-vs-k8s.md)：千卡集群若沿用默认逐Pod调度器易陷入成组死锁与拓扑降速，脱离训推负载差异谈调度选型更易踩坑。剖析六大调度痛点，先行划清推理以Kubernetes为主力、Slurm系专攻训练的场景边界，对比高网训练能力与演进路径。
- [29 | Volcano批调度核心架构与生产定制：Actions/Plugins机制、层级队列、Gang与跨队列抢占](https://johng.cn/ai/thousand-gpu-cluster/volcano-architecture-hierarchical-queue-gang-and-preemption.md)：原生Kubernetes缺乏成组调度、部门层级配额借用与按卡型号控额能力，难以直接承载企业多租户千卡训练。拆解Volcano会话动作与插件机制，基于Ubuntu 26.04落地层级队列、卡级配额、Gang防死锁与跨队列抢占。
- [30 | 单机CPU绑核调度深度实践：Kubelet静态绑核原理、性能实测对比与隐形深坑治理](https://johng.cn/ai/thousand-gpu-cluster/cpu-pinning-static-policy-benchmark-and-pitfalls.md)：大模型训推中宿主机CPU线程漂移与超线程互扰，极易放大算子发射毛刺并令在线推理错失组批窗口。实测对比CPU绑核真实收益，拆解Kubelet静态绑核与全物理核机制、四大准入深坑规避对策，基于Ubuntu 26.04落地绑核实战。
- [31 | 单机GPU与内存NUMA亲和调度实践：Kubelet四大Manager协同、带宽实测与拓扑失明治理](https://johng.cn/ai/thousand-gpu-cluster/gpu-numa-affinity-topology-manager-and-nrt-practice.md)：双路八卡节点若忽视非一致访存边界，跨插槽锁页拷贝与显存直通带宽将惨遭腰斩甚至降级。实测GPU与内存跨NUMA性能损耗，解析Kubelet四大管理器位掩码对齐机制、拓扑失明风暴治理及NRT插件，落地四维同域绑定实战。
- [32 | 跨机交换机网络拓扑感知调度实战：叶脊通信瓶颈、Volcano HyperNode建模与最小跳数聚拢](https://johng.cn/ai/thousand-gpu-cluster/network-topology-aware-scheduling-volcano-hypernode.md)：多机分布式训练若散落于不同可扩展单元，跨脊多跳绕行与哈希冲突将严重拉低集合通信带宽。剖析HyperNode性能域与LCA打分，详解IB与RoCE管理差异、商业及开源拓扑自动发现方案与自研原理，落地最小跳数聚拢实战。
- [33 | 训推一体资源池混部架构设计：三池隔离边界、三道节点污点防线与软硬亲和引流实战](https://johng.cn/ai/thousand-gpu-cluster/unified-training-inference-pool-taint-and-affinity-design.md)：训推集群静态物理分池易致夜间推理卡闲置过半，全量无边界混塞又会引发线上尾延迟抖动并打碎八卡整机。对比三大池化架构，设计双专属保底加弹性混部三池容量模型、三道节点污点防线与软硬亲和双向溢出模板，联动跨队列抢占落地实战。
- [34 | 在线推理与离线训练潮汐调度治理：分时段容量护栏、自研潮汐控制器与安全缩容控制](https://johng.cn/ai/thousand-gpu-cluster/tidal-scheduling-governance-autoscaler-and-scale-down-control.md)：潮汐调度真正难点不在底层插件而在服务治理，且原生HPA因被动滞后与静态上下限难以扛住大模型分钟级冷启动。阐述分时段副本护栏、推理平台自定义潮汐控制器与监控调优闭环，并结合删除成本源码实现优先回收混部池的安全缩容。
- [35 | 训推差异化Binpack与Spread调度实战：紧密装箱消除碎卡、推理容灾打散与共池权重协同](https://johng.cn/ai/thousand-gpu-cluster/binpack-vs-spread-scheduling-for-training-and-inference.md)：全集群一刀切节点打分极易顾此失彼：单卡训练若打散会打碎八卡整机卡死成组大作业，在线推理若装箱同机又会引爆宕机团灭与带宽争抢。对比训紧推散机理，拆解Volcano装箱公式、双层推理打散约束与共池权重调优实战。
- [36 | 智算集群碎片整理与受控重调度实战：Descheduler双轨分治、碎卡腾退与长训零打扰保护](https://johng.cn/ai/thousand-gpu-cluster/gpu-defragmentation-and-controlled-descheduler-practice.md)：仅靠初始装箱无法阻止长短作业交替退出留下的碎卡残局，而盲目全局重调度又会误驱逐在线推理与千卡长训。剖析生命周期碎片与高低水位插件选型陷阱，设计Descheduler训推双Profile隔离、预检门禁与碎卡腾退实战。
