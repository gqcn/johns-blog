---
title: "AI Infra千卡集群实战：从智算集群建设到云原生训推平台研发"
url: "https://johng.cn/ai/thousand-gpu-cluster-knowledge-graph"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster-knowledge-graph.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-27"
updated: "2026-12-04"
description: "循序渐进的「千卡集群实战」AI Infra全栈知识图谱：从AI演进与算力依赖成因出发，按最佳学习颗粒度拆解单卡单机与GPUDirect/NCCL基石、RDMA高速组网与并行存储、云原生池化切分与拓扑混部调度、训推一体平台架构设计与核心模块研发、全栈监控与秒级容错自愈，以及智能体基础设施研发与集群AIOps工程应用。"
keywords: ["千卡集群实战", "千卡集群", "智算集群", "AI Infra", "AI基础设施", "大模型基础设施", "训推一体平台", "平台研发", "知识图谱", "思维导图", "GPU微架构", "GPUDirect", "NVLink", "NCCL", "RDMA", "InfiniBand", "RoCEv2", "并行文件系统", "3FS", "Kubernetes", "Volcano", "vGPU", "HAMi", "DRA", "PD分离", "KVCache路由", "AI网关", "FinOps", "DCGM", "容错自愈", "Agent Infra", "安全沙箱", "Harness Engineering", "AIOps"]
---

# AI Infra千卡集群实战：从智算集群建设到云原生训推平台研发

## 编写目的

此前我在**「AI技术」**栏目中陆续编写了不少技术文章与排障总结，但大多是在日常项目中“用到哪儿记录到哪儿”，知识点较为零散和碎片化，缺乏一套从底层逻辑贯通到上层平台研发的系统性脉络。恰好目前我正深度参与公司 `AI Infra` 基础设施的建设工作，涵盖大规模训练平台与推理平台的基础设施规划、研发与落地，并且公司拥有数千张 `GPU` 显卡规模的真实集群环境可供实践折腾。难得有这样的机会，正好借此把工作中积累的一手实践经验结合底层技术理论，系统性地沉淀到系列文章中。

千卡智算集群并非算力服务器的简单堆砌，而是一项跨越物理硬件、无损网络、存储调度与上层软件平台的复杂系统工程。为此，本专栏以 **`AI Infra` 建设与云原生训推平台研发** 为核心主线，从零梳理整套 **「千卡集群实战」** 知识图谱：先从 `AI` 演进对硬件资源的依赖成因切入，再由单卡单机通信基石循序渐进扩展至千卡高速网存交付、云原生池化与拓扑混部调度、企业级训推一体平台的架构设计与核心研发，以及全栈可观测容错与智能体基础设施落地。整套图谱将随一线集群建设的深入持续完善与扩展，将底层基础设施原理与上层平台软件研发流水线真正打通。

## 知识图谱

## 千卡集群实战

> 循序渐进的 AI Infra 建设与平台研发全栈图谱

### 一、引言：AI演进脉络与千卡基础设施全景

> 认知起点：先看懂AI技术全貌与资源瓶颈成因，再建立千卡软硬件全局坐标

#### 1.1 AI发展态势与算力依赖成因

- [01 | AI技术演进与大模型全链路全景：从判别式小模型、生成式LLM到自主智能体](https://johng.cn/ai/thousand-gpu-cluster/ai-evolution-and-llm-full-lifecycle.md)：梳理人工智能从传统机器学习到Scaling Law驱动的大语言模型、多模态推理及AI Agent的发展脉络，用通俗视角串联“数据工程—预训练—后训练对齐—推理服务—智能体应用”核心技术环节与关键术语。
- [02 | 为什么AI演进强依赖底层硬件资源：显存墙、通信墙、存储墙与千卡集群的必然性](https://johng.cn/ai/thousand-gpu-cluster/why-ai-depends-on-hardware-walls-and-thousand-gpu-cluster.md)：通过直观的资源账本推演千亿参数模型为何装不进单卡显存、单机训练为何耗时数年、多机并行与高并发推理又如何撞上通信与I/O瓶颈，阐明上层技术如何一步步倒逼出千卡协同基础设施。

#### 1.2 千卡智算基础设施全局蓝图

- [03 | 千卡智算中心硬件资源谱系全景：异构算力节点、四网隔离、分级存储与高密液冷机房](https://johng.cn/ai/thousand-gpu-cluster/hardware-architecture-spectrum-compute-network-storage-cooling.md)：从可扩展单元（SU）模块化建群切入，图文拆解八卡SXM/PCIe/CPU三类异构服务器、四网物理隔离（同轨胖树参数网与IB/RoCEv2选型）、三级温热存储金字塔及冷板式液冷机房（CDU/分集水器）的特点与适用场景。
- [04 | 千卡智算中心四层软件平台栈与全栈协同机制：从驱动通信、云原生调度到训推与智能体底座](https://johng.cn/ai/thousand-gpu-cluster/software-platform-stack-and-full-stack-synergy.md)：绘出千卡集群软件全局沙盘，厘清驱动与GPUDirect/NCCL底层通信栈、云原生K8s池化切卡与拓扑混部调度栈、企业级训推一体与AI网关平台栈、智能体安全沙箱与秒级容错自愈栈的架构选型及软硬件端到端协同机制。

### 二、单机基石：算力芯片、主机拓扑与底层通信栈

> 由单卡到单机八卡：先弄懂芯片与CUDA运行时，再逐层拆解主机拓扑、GPUDirect直通与NCCL通信

#### 2.1 智算芯片架构与CUDA运行时

- [05 | 为什么AI计算需要GPU：CPU与GPU架构差异、芯片微架构与Roofline性能模型](https://johng.cn/ai/thousand-gpu-cluster/why-ai-needs-gpu-architecture-and-roofline.md)：从矩阵密集计算特征出发对比CPU低延迟控制流与GPU高吞吐SIMT架构，拆解SM、Tensor Core、HBM显存与精度体系（BF16/FP8），建立基于Roofline模型区分算力受限与访存受限的定界方法。
- [06 | 主流智算加速卡谱系与硬件形态选型：GPU/NPU规格对比及SXM与PCIe差异](https://johng.cn/ai/thousand-gpu-cluster/ai-accelerator-lineage-and-sxm-vs-pcie-selection.md)：在理解微架构指标基础上，横向对比主流数据中心GPU与国产NPU核心规格，深入解析OAM/SXM模组与PCIe标卡在互联带宽、供电散热及千卡建群TCO上的工程选型边界。
- [07 | GPU驱动与CUDA运行时原理解析：分层调用链、版本兼容与锁页异步机制](https://johng.cn/ai/thousand-gpu-cluster/gpu-driver-and-cuda-runtime-principles.md)：剥离手写算子代码细节，厘清PyTorch至nvidia.ko/nvidia-peermem.ko五层调用链、CUDA Driver/Runtime双层API版本兼容契约与SASS/PTX跨代机制，吃透锁页内存（Pinned Memory）与异步CUDA Stream重叠加速原理。
- [08 | 智算节点GPU环境搭建实战：裸机极简驱动基线与容器化CDI透明注入](https://johng.cn/ai/thousand-gpu-cluster/gpu-baremetal-baseline-and-container-cdi-practice.md) **[核心重点]**：以Ubuntu 26.04 LTS八卡裸金属服务器为例，落地开源驱动nvidia-open极简基线、双保险版本锁定、Persistence Mode与五信号巡检，并实操NVIDIA Container Toolkit、CDI声明式注入、Docker/containerd锁页内存基线及GPU Operator选型。

#### 2.2 八卡主机拓扑、GPUDirect与NCCL

- [09 | 八卡智算服务器内部拓扑详解：SMP/NUMA架构、PCIe树与NVLink/NVSwitch全互联](https://johng.cn/ai/thousand-gpu-cluster/eight-gpu-server-internal-topology-numa-pcie-nvswitch.md)：由单卡扩展至单机八卡，解析双路CPU、内存通道、PCIe Root Complex/Switch树形连接与NVSwitch全互联交换原理，实操lstopo与nvidia-smi topo勘察链路并排查单机NVLink通信失效问题。
- [10 | GPUDirect零拷贝通信技术深度解析：P2P卡间直通、RDMA显存直通与GDS存储直通](https://johng.cn/ai/thousand-gpu-cluster/gpudirect-zero-copy-p2p-rdma-gds.md)：专门拆解NVIDIA底层零拷贝加速核心，剖析传统路径经由CPU与系统内存多次拷贝的瓶颈，详解GPUDirect P2P、基于nvidia-peermem/DMA-BUF的网卡显存直通及NVMe存储显存直通的运作前提。
- [11 | NCCL集合通信核心原理解析：通信原语、Ring/Tree拓扑建图与通道机制](https://johng.cn/ai/thousand-gpu-cluster/nccl-collective-communication-principles-and-tuning.md)：承接机内互联与GPUDirect能力，深入AllReduce、AllGather、ReduceScatter与AllToAll语义，解析NCCL路径探测建图、Ring/双二叉树/NVLS/CollNet演进、并发Channel与LL/LL128/Simple协议及busbw压测指标与变量基线。

### 三、规模扩展：千卡高速网络、并行存储与物理交付

> 跨机互联与Day-1交付：分步攻克RDMA原理选型、千卡无损组网、并行文件系统与机房烤机准入

#### 3.1 RDMA通信原理与千卡无损组网

- [12 | RDMA通信原理与千卡无损网络架构：Verbs双通道、路线选型、同轨组网与拥塞治理](https://johng.cn/ai/thousand-gpu-cluster/rdma-principles-and-lossless-network-architecture.md)：从AI Infra软件与平台研发视角出发，精炼拆解内核旁路、Verbs控制数据双通道模型与单双边通信语义，对比IB与RoCEv2核心差异，阐明四网隔离OS映射、两层无收敛胖树与Rail八轨同轨优化，以及Incast/ECMP拥塞治理与端网QoS分工契约。
- [13 | 千卡RDMA网络软件配置与运维实战：DOCA-OFED、多网卡基线、无损QoS对齐及IB子网管理](https://johng.cn/ai/thousand-gpu-cluster/rdma-software-configuration-qos-and-subnet-ops-practice.md) **[核心重点]**：聚焦物理交换机与光纤上架连通后的全流程软件落地，以Ubuntu 26.04 LTS为基线，按真实交付顺序贯通DOCA-OFED锁版与VPI初始化、systemd.link固名与四平面防ARP串扰编址、双通道与perftest线速验收、RoCEv2无损QoS与NCCL联调及IB子网管理、PKey分区与SHARP加速。

#### 3.2 高性能并行存储与分级缓存

- [14 | AI训推存储I/O画像与高性能分布式存储选型：从Lustre、3FS到XSKY商业全栈方案](https://johng.cn/ai/thousand-gpu-cluster/ai-storage-io-profile-and-parallel-fs-architecture.md)：量化拆解多模态小文件随机读、预训练流式读、千卡TB级Checkpoint突发写与推理权重分发及KV Cache卸载四类I/O画像，剖析传统NAS与CephFS性能边界，横向对比Lustre与DeepSeek 3FS开源架构，并深入解析WEKA、VAST及XSKY星飞全栈商业方案选型。
- [15 | 并行存储客户端调优与节点本地NVMe分布式缓存实战](https://johng.cn/ai/thousand-gpu-cluster/parallel-storage-client-tuning-gds-and-nvme-cache-practice.md) **[核心重点]**：聚焦物理存储交付后的Ubuntu 26.04 LTS计算侧落地，实操本地NVMe阵列RAID 0条带化与内核调优、MeshFS与Lustre（PFL）客户端RDMA挂载、GDS显存直通防回退验收，并对接XEOS构建一致性哈希分布式NVMe缓存环与两阶段异步快照体系。

#### 3.3 机房工程落地与裸金属准入验收

- [16 | 千卡裸金属批量交付架构选型与无人值守装机实战：BMC管控、主流方案对比与系统基线固化](https://johng.cn/ai/thousand-gpu-cluster/bare-metal-provisioning-architecture-and-os-baseline-practice.md) **[核心重点]**：围绕零人工触碰与千机一面目标，厘清线缆矩阵交接与ASPEED BMC/Redfish带外机理，横向对比PXE+Ansible、MAAS/Ironic与NVIDIA BCM三大架构特点及适用场景，并基于Ubuntu 26.04 LTS实操双M.2 RAID 1自动装机与Ansible黄金基线固化。
- [17 | 千卡裸金属准入烤机与全栈压测验收SOP：DCGM四级诊断、二分法排障与NCCL集合通信压测](https://johng.cn/ai/thousand-gpu-cluster/bare-metal-burn-in-dcgm-and-nccl-acceptance-sop.md) **[核心重点]**：剖析硬件浴盆曲线早期失效与同步训练慢节点木桶效应，设计四阶递进准入门禁架构，基于Ubuntu 26.04 LTS落地DCGM四级诊断与电源阶跃冲击、冷板温差体检、两轮奇偶配对与二分法秒级对筛、千卡NCCL矩阵压测及72小时长稳签发。

### 四、云原生化：智算集群搭建、虚拟化与算力调度

> 资源池化与智能编排：在物理千卡之上完成K8s规模化纳管、容器RDMA破壁、细粒度分卡与拓扑混部调度

#### 4.1 云原生集群底座与超大镜像加速

- [18 | 云原生千卡Kubernetes集群架构选型与控制面调优实战：部署方案对比、独立etcd与大规模参数基线](https://johng.cn/ai/thousand-gpu-cluster/k8s-cluster-architecture-and-control-plane-tuning.md) **[核心重点]**：阐明为何从裸机静态独占走向云原生统一池化，横向对比kubeadm+Ansible、Kubespray与Cluster API部署方案及Sealos/KubeKey/kubeasz/RKE2/Talos等常用安装工具与独立etcd拓扑，基于Ubuntu 26.04 LTS落地PLP企业级NVMe etcd调优、节点盘位分离与大规模控制面参数基线。
- [19 | 智算节点特征发现与Operator自运维实战：NFD、GPU Operator与Network Operator协同落地](https://johng.cn/ai/thousand-gpu-cluster/nfd-gpu-operator-and-network-operator-practice.md) **[核心重点]**：拆解NFD与GFD硬件特征自动画像机制及NodeFeatureRule复合门禁，对比全容器化驱动与裸机预装混合托管架构，基于Ubuntu 26.04 LTS落地GPU Operator与Network Operator声明式自运维及多卡验收。
- [20 | 云原生大模型容器镜像架构与极速分发实战：OCI对比Apptainer SIF、Dragonfly P2P与按需懒加载](https://johng.cn/ai/thousand-gpu-cluster/container-image-formats-dragonfly-p2p-and-lazy-loading.md) **[核心重点]**：量化剖析千卡数十GB大模型镜像并发冷启动风暴，对比超算Apptainer SIF、标准OCI与Nydus RAFS块级懒加载格式，落地Harbor高可用源站、Dragonfly P2P树状分流与containerd 2.0秒级懒加载实战。

#### 4.2 云原生高性能多平面容器网络

- [21 | 云原生千卡容器网络架构设计：从容器隔离痛点到多平面RDMA方案选型](https://johng.cn/ai/thousand-gpu-cluster/cni-selection-and-multus-dual-plane-architecture.md)：从默认单网卡Overlay三大错配与容器沙箱四道隔离高墙切入，通俗拆解控制与算力双平面解耦思想、四大带内主CNI对比，系统串联免Multus共享设备插件与Multus加无锁NV-IPAM多平面架构（Macvlan/IPoIB/SR-IOV/Host-Device）及IB与RoCEv2选型决策。
- [22 | 云原生千卡多平面容器网络与Pod间RDMA落地实战：从底座配置到线速验收](https://johng.cn/ai/thousand-gpu-cluster/pod-rdma-zero-loss-communication-ib-and-roce-practice.md) **[核心重点]**：基于Ubuntu 26.04 LTS按施工顺序贯通四阶段落地SOP：核验驱动并全局解锁containerd 2.x锁页内存配额，Helm部署Cilium锁死bond0防串轨，落地共享设备插件与Multus八轨NV-IPAM及IB/RoCEv2网络定义，完成跨机四步防退化线速验收与排障。

#### 4.3 GPU虚拟化切分与动态资源分配

- [23 | GPU虚拟化与共享方案介绍：分层拦截机理、五大技术路线对比与Time-Slicing实践](https://johng.cn/ai/thousand-gpu-cluster/gpu-virtualization-and-sharing-overview.md) **[核心重点]**：面向交互调试与轻量推理的细粒度分卡诉求，拆解用户态、内核态、芯片硅片与虚机层拦截机理，横向对比五大共享路线与L4/L40S硬件约束，基于Ubuntu 26.04落地Time-Slicing轮转与资源重命名防呆。
- [24 | CUDA MPS方案介绍与切卡实践：Volta+空间并发原理、故障边界与Ubuntu 26.04落地](https://johng.cn/ai/thousand-gpu-cluster/cuda-mps-architecture-and-sharing-practice.md) **[核心重点]**：剖析时间片轮转上下文切换瓶颈，详解现代Volta+ CUDA MPS独立虚拟地址空间与硬件WorkQueues直通空间并发机理、显存与活跃线程百分比配额注入及同卡FAULT故障传染红线，落地Ubuntu 26.04并发推理切卡。
- [25 | MIG物理拆卡方案介绍与切卡实践：芯片级全通路隔离、Mixed混拆与NVML阻塞排障](https://johng.cn/ai/thousand-gpu-cluster/nvidia-mig-partitioning-and-troubleshooting-practice.md) **[核心重点]**：深入NVIDIA MIG从系统管道、L2缓存到HBM控制器的硅片级物理隔离与GI/CI两级模型，对比主流旗舰卡规格档位，基于Ubuntu 26.04落地Mixed非对称混拆并源码级根治nvmlInit()死锁引发的整机Pod假死故障。
- [26 | HAMi软切卡方案介绍与实践：用户态CUDA驱动劫持原理、组件协同与Ubuntu 26.04落地](https://johng.cn/ai/thousand-gpu-cluster/hami-vgpu-principles-and-slicing-practice.md) **[核心重点]**：针对无硬件MIG能力的L40S/L4通用PCIe卡与国产NPU，对比用户态与内核态虚拟化取舍，深入CNCF HAMi四组件协同及LD_PRELOAD劫持198个CUDA Driver API实现MB级显存硬拦截与视图伪装机理，完成Ubuntu 26.04软切卡实战。
- [27 | Kubernetes DRA方案介绍与实践：结构化动态资源分配架构、CEL筛选与同域拓扑编排](https://johng.cn/ai/thousand-gpu-cluster/kubernetes-dra-architecture-and-practice.md) **[核心重点]**：剖析传统Device Plugin哑整数计数与两阶段盲选天花板，类比存储PVC详解Kubernetes v1.35稳定版DRA四大核心对象与CDI零钩子注入链路，基于Ubuntu 26.04部署NVIDIA DRA驱动落地CEL显存过滤、同NUMA硬对齐与多容器零扣减共卡。

#### 4.4 大规模批调度、拓扑感知与潮汐混部

- [28 | AI基础架构调度痛点剖析与底层调度器选型：Slurm对比云原生Kubernetes生态](https://johng.cn/ai/thousand-gpu-cluster/ai-scheduling-pain-points-and-slurm-vs-k8s.md)：剖析成组死锁、算力碎片、配额孤岛等六大调度痛点，先行厘清“在线推理以Kubernetes为绝对主力、超算Slurm与Slurm-on-K8s（Slinky）均专攻训练批作业”的场景边界，对比训练侧三大路线、高网三大场景成熟度与训推一体云原生演进路径。
- [29 | Volcano批调度核心架构与生产定制：Actions/Plugins机制、层级队列、Gang与跨队列抢占](https://johng.cn/ai/thousand-gpu-cluster/volcano-architecture-hierarchical-queue-gang-and-preemption.md) **[核心重点]**：拆解Volcano全内存Session快照与五大调度动作乘插件协同流程，基于Ubuntu 26.04落地防停摆层级队列、DRF公平共享、异构卡型号级Quota管控、Gang成组防死锁及跨队列借用与抢占驱逐（Preempt/Reclaim）实战。
- [30 | 单机CPU绑核调度深度实践：Kubelet静态绑核原理、性能实测对比与隐形深坑治理](https://johng.cn/ai/thousand-gpu-cluster/cpu-pinning-static-policy-benchmark-and-pitfalls.md) **[核心重点]**：量化剖析宿主机CPU线程漂移对算子发射与连续批处理组批窗口的放大效应，拆解Kubelet CPU Manager（static + full-pcpus-only）独占物理核机理，对比真实训推性能收益并治理sidecar QoS退化、SMTAlignmentError与OpenMP线程爆炸深坑。
- [31 | 单机GPU与内存NUMA亲和调度实践：Kubelet四大Manager协同、带宽实测与拓扑失明治理](https://johng.cn/ai/thousand-gpu-cluster/gpu-numa-affinity-topology-manager-and-nrt-practice.md) **[核心重点]**：厘清双路八卡主板跨Socket非一致访存边界，实测跨NUMA锁页DMA、KV Cache卸载、PCIe P2P与GPUDirect RDMA带宽腰斩损耗，详解Topology Manager位掩码仲裁与NRT/Numatopo前置过滤，落地四维同域绑定。
- [32 | 跨机交换机网络拓扑感知调度实战：叶脊通信瓶颈、Volcano HyperNode建模与最小跳数聚拢](https://johng.cn/ai/thousand-gpu-cluster/network-topology-aware-scheduling-volcano-hypernode.md) **[核心重点]**：由机箱内延伸至机柜间叶脊胖树网络，对比扁平标签局限与Volcano HyperNode树状性能域架构，拆解UFM/标签自动拓扑发现、Hard/Soft约束模式及最低公共祖先（LCA）打分推导，将多机作业聚拢于最小交换机跳数内。
- [33 | 训推一体资源池混部架构设计：三池隔离边界、三道节点污点防线与软硬亲和引流实战](https://johng.cn/ai/thousand-gpu-cluster/unified-training-inference-pool-taint-and-affinity-design.md) **[核心重点]**：围绕昼夜流量峰谷错峰诉求对比三大池化模式，设计“双专属保底（inference + training）+ 弹性混部（hybrid）”三池容量模型、三道NoSchedule节点污点防线与软硬NodeAffinity双向溢出模板，联动Volcano跨队列抢占落地实战。
- [34 | 在线推理与离线训练潮汐调度治理：分时段容量护栏、自研潮汐控制器与安全缩容控制](https://johng.cn/ai/thousand-gpu-cluster/tidal-scheduling-governance-autoscaler-and-scale-down-control.md) **[核心重点]**：直面潮汐调度“难在服务治理”及原生Kubernetes HPA被动滞后与静态上下限短板，阐述按业务分时段设定[minReplicas, maxReplicas]、推理平台自定义潮汐控制器与监控调优闭环，结合pod-deletion-cost源码实现优先清空混部池的安全缩容。
- [35 | 训推差异化Binpack与Spread调度实战：紧密装箱消除碎卡、推理容灾打散与共池权重协同](https://johng.cn/ai/thousand-gpu-cluster/binpack-vs-spread-scheduling-for-training-and-inference.md) **[核心重点]**：剖析离线碎卡任务紧密装箱（Binpack）留整机与在线推理多副本跨机柜均匀打散（Spread）保容灾的场景分野，推导Volcano加权装箱打分公式与双层推理打散约束，通过nodeorder与binpack权重协同化解统一调度器共池冲突。
- [36 | 智算集群碎片整理与受控重调度实战：Descheduler双轨分治、碎卡腾退与长训零打扰保护](https://johng.cn/ai/thousand-gpu-cluster/gpu-defragmentation-and-controlled-descheduler-practice.md) **[核心重点]**：针对运行期任务交替退出留下的碎卡残局与混部滞留漂移，辨析HighNodeUtilization与LowNodeUtilization选型红线，基于Ubuntu 26.04落地Descheduler训推双Profile严格分治、nodeFit预检与核心长训免疫围栏。

### 五、平台研发：训推一体平台架构设计与工程实现

> 软件工程枢纽：采用统一大仓模块化架构赋能AI Agent自闭环研发，聚焦训推一体平台核心痛点、功能模块概要、关键设计要点与核心机制参考实现

#### 5.1 平台全局架构与控制面底座设计

- [37 | LLMOps全景与云原生平台底层运行原理：一次分布式任务从提交、资源挂载到进程建连全链路](https://johng.cn/ai/thousand-gpu-cluster/llmops-panorama-and-distributed-task-execution-lifecycle.md)：梳理LLMOps四大物料闭环与三大平台建设路线选型，厘清训练挂载高速共享网盘与在线推理无状态免共享网盘的边界，追踪分布式任务转译排队、容器隔离与资源注入及Rendezvous与NCCL两阶段通信全链路。
- [38 | 企业级训推一体平台全局架构设计：多集群解耦、大仓模块化与多租配额治理](https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-platform-global-architecture-monorepo-rbac-and-quota.md) **[核心重点]**：绘出平台全栈服务与开源组件依赖全景图并锁定建设选型版本基线，对比多集群管控架构并落地控制面与多数据面双通道解耦体系，阐述统一大仓（Monorepo）模块化设计与AI Agent自闭环研发范式，设计多租RBAC映射及事务发件箱驱动的Volcano队列配额双向同步机制。
- [39 | 高并发Kubernetes状态同步与自研Operator架构设计：SharedInformer瘦身与防雪崩机制](https://johng.cn/ai/thousand-gpu-cluster/high-concurrency-k8s-informer-sync-and-custom-operator-design.md)：攻克控制面对接千节点集群的高并发状态同步难点，对比三种架构并确立按规模与复杂度的三阶段渐进选型，以高性价比控制面裁剪版SharedInformer为主力剖析WatchList流式同步、TransformFunc内存瘦身、O(1)索引与300ms防抖双层限流同步器（附自研Operator下沉演进参考）。

#### 5.2 统一资产中心与在线开发平台研发

- [40 | 平台统一数据与模型制品库研发：并行存储CSI自动编排、分片秒传与容器在线固化镜像](https://johng.cn/ai/thousand-gpu-cluster/unified-asset-registry-csi-multipart-upload-and-image-commit.md)：确立训练侧高速共享网盘（影子静态CSI PVC跨空间零拷贝共享）与推理侧无状态按需拉取的双轨制品供给边界，解析S3预签名分片秒传与不可变血缘追踪，以及containerd差量快照直推Harbor镜像固化设计。
- [41 | 多租户交互式开发工作台建设与研发：JupyterHub体系、WebIDE动态代理与容器SSH网关](https://johng.cn/ai/thousand-gpu-cluster/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway.md)：围绕开发队列准入隔离与默认0-GPU无卡启动机制对比三大云端开发台架构，设计非特权共享网盘同路径容器与断线保活、泛域名零重载七层WebIDE代理、单端口多租SSH复用网关及四维复合判闲休眠状态机。

#### 5.3 分布式训练平台与模型流水线研发

- [42 | 大模型显存算力定量测算与多维并行策略（5D并行）向物理拓扑的映射规范](https://johng.cn/ai/thousand-gpu-cluster/llm-memory-compute-estimation-and-5d-parallelism-topology-mapping.md)：推导混合精度16Ψ模型状态、动态激活与6ND算力定量公式，拆解DP/ZeRO、TP、PP、SP与EP向Scale-Up高速互联域及Scale-Out跨机RDMA域的映射红线，沉淀为平台任务提交前预检模块。
- [43 | 云原生分布式训练组件选型与实践：Kubeflow Trainer同步训练与KubeRay异构后训练](https://johng.cn/ai/thousand-gpu-cluster/kubeflow-trainer-and-kuberay-distributed-training-practice.md) **[核心重点]**：对比VolcanoJob、Kubeflow Trainer v2与KubeRay适用边界，基于Ubuntu 26.04落地ClusterTrainingRuntime加TrainJob多机同步训练，以及KubeRay联动Volcano的多角色异构RLHF成组编排。
- [44 | 分布式训练平台统一作业服务研发：多算子规格转译、通信挂载预检与实验跟踪集成](https://johng.cn/ai/thousand-gpu-cluster/unified-training-job-service-env-injection-and-experiment-tracking.md)：设计训练模块统一作业契约与多算子转译适配器，强制注入高速共享网盘、非root数字身份、共享内存与NCCL防僵死基线，打通多Rank流式日志、创建人终端及按需TensorBoard与W&B血缘集成。
- [45 | 端到端模型自动化生产流水线（Pipeline）研发：串联语料准备、微调对齐与评测准入](https://johng.cn/ai/thousand-gpu-cluster/end-to-end-model-production-pipeline-dag-and-quality-gate.md)：对比主流工作流引擎，基于Argo Workflows原生resource模板与高速共享网盘零拷贝衔接TrainJob微调、RayJob对齐及扇出并发基准评测，落地自动化质量门禁与模型制品血缘准入闭环。

#### 5.4 分布式推理平台、AI网关与FinOps研发

- [46 | 现代大模型推理引擎核心原理与生产调优：Continuous Batching、PagedAttention与量化加速](https://johng.cn/ai/thousand-gpu-cluster/llm-inference-engines-continuous-batching-pagedattention-and-quantization.md) **[核心重点]**：剖析Prefill算力受限与Decode显存带宽受限双阶段特征，拆解连续批处理、PagedAttention、前缀复用、FP8量化与投机采样，对比vLLM/SGLang/TRT-LLM并在Ubuntu 26.04落地纯无状态本地缓存加载。
- [47 | 分离式与多机分布式推理系统研发：PD分离架构、跨机编排（Dynamo与Kthena）与弹性伸缩](https://johng.cn/ai/thousand-gpu-cluster/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling.md)：面向无共享网盘挂载的纯无状态推理场景，详解PD分离与NIXL跨机RDMA KV Cache直传机制，对比LWS/AIBrix/Dynamo/Kthena多机编排架构，设计融合潮汐护栏、排队深度与缓存水位的复合弹性控制器。
- [48 | 企业级AI网关架构设计与研发实践：多租流式鉴权、两阶段Token配额对账与灰度治理](https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice.md) **[核心重点]**：剖析传统网关在长连接SSE场景下的错配痛点，对比Envoy AI Gateway、Higress、LiteLLM与Bifrost，落地虚拟密钥、两阶段Token预冻与尾帧实结对账、客户端断连级联取消及多版本金丝雀灰度。
- [49 | 大模型智能推理路由研发实战：KVCache感知前缀亲和路由与混合模型语义路由](https://johng.cn/ai/thousand-gpu-cluster/intelligent-inference-routing-kvcache-affinity-and-semantic-router-practice.md) **[核心重点]**：构建“语义选模+缓存选点”双层智能路由管线，基于Envoy ExtProc与vLLM Semantic Router实现合规约束先行与复杂度分级选模，结合ZMQ KV事件与多信号软亲和打分规避热点排队并最大化前缀命中率。
- [50 | 大模型API服务评测与压测实战：TTFT、TPOT、Goodput指标体系与防注水盲测指南](https://johng.cn/ai/thousand-gpu-cluster/llm-api-benchmarking-ttft-tpot-goodput-and-anti-gaming-evaluation.md) **[核心重点]**：破除单一总吞吐均值陷阱，建立TTFT、TPOT、ITL与SLA约束下的Goodput帕累托拐点标定体系，基于Ubuntu 26.04实操vllm bench serve与AIPerf阶梯扫描，配套落地私域加密盲测与防模型注水巡检。
- [51 | 智算集群FinOps成本账单与运营系统研发：多维卡时计量、低效治理与单百万Token成本核算](https://johng.cn/ai/thousand-gpu-cluster/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting.md)：对比三大成本分摊模型，设计基于5分钟时间桶游标的多资源池（整卡/vGPU折算/潮汐折扣）卡时计量账本与低利用率治理周报，耦合AI网关流水实现共享推理池单百万等效Token真实硬件成本穿透归因。

### 六、稳定护航：全栈可观测性与千卡容错自愈研发

> Day-2稳定性工程：逐层构建五维指标监控、全链路通信追踪、硬件故障自动隔离与秒级断点续训引擎

#### 6.1 五维立体监控与全链路性能追踪

- 52 | 智算集群五维立体监控体系建设：基础资源、DCGM GPU遥测、RDMA网络与调度拓扑大盘（规划中，待补充） **[核心重点]**：整合Node/cAdvisor基础监控、DCGM Exporter GPU精细指标（SM活跃度/温度功耗/ECC）、光模块光衰、RoCE暂停帧与Volcano指标，剖析MPS（止步MPS Server）、MIG（GI/CI直达Pod与DCP指标）及DRA动态资源监控实现，并在平台侧研发物理交换机拓扑与作业诊断大盘。
- 53 | 分布式训推与AI网关全链路追踪实践：eBPF/NCCL通信毛刺剖析与OpenTelemetry调用审计（规划中，待补充）：深入请求与通信耗时黑盒，利用eBPF与NCCL剖析工具非侵入捕获跨机集合通信阻塞毛刺，并在AI网关与推理服务层落地OpenTelemetry GenAI语义追踪与租户级Token审计。

#### 6.2 硬件故障隔离与训练弹性容错研发

- 54 | NVIDIA GPU Xid与RDMA硬件故障全景排障及平台自动化隔离顶替闭环研发（规划中，待补充） **[核心重点]**：系统拆解生产高频Xid错误码、ECC双比特错误、掉卡与光模块闪断成因及处置建议，研发节点健康守护Agent联动平台自动执行Cordon打污点、优雅驱逐、热备替换与自检重入池。
- 55 | 千卡训练高可用容错攻坚：慢节点（Straggler）在线检测与基于NVRx的秒级异步Checkpoint续训（规划中，待补充）：攻克拖垮整群的亚健康慢卡/慢网“木桶效应”，研发基于同步屏障等待偏离度的慢节点实时检测服务，并结合NVIDIA Resiliency Extension与多级内存异步快照实现剔除坏节点后的秒级无感续训。

### 七、智能体底座：Agent基础设施研发与工程应用

> 智能体基础设施层：在训推网关与K8s底座之上分层研发企业级Agent能力中台、安全沙箱与行业工程应用

#### 7.1 智能体架构、上下文与能力中台研发

- 56 | 从大模型到自主AI Agent：核心认知机制、八大主流编排架构选型与Prefix友好型上下文工程（规划中，待补充）：厘清纯LLM调用、确定性Workflow与自主Agent三阶边界，拆解ReAct、规划执行、路由技能、黑板与状态图等八大主流架构，并结合多轮循环特征设计对齐底层网关Prefix Caching的上下文与记忆机制。
- 57 | 企业级Agent公共能力中台研发：统一MCP工具托管网关、渐进式Skills中心与高吞吐RAG引擎（规划中，待补充） **[核心重点]**：标准化连接外部工具与企业私域数据，编码研发具备细粒度鉴权审计的MCP工具网关与渐进式披露Skills仓库，并依托自建训推平台部署文档解析、Embedding/Rerank推理池与混合向量检索底座。

#### 7.2 云原生安全沙箱与可靠性工程平台

- 58 | 云原生AI Agent安全沙箱基础设施：主流运行时解析与万级并发微虚机快照池研发（规划中，待补充） **[核心重点]**：针对Agent动态执行不可信代码与操控终端浏览器的逃逸风险，剖析OpenShell、Daytona与OpenSandbox架构设计，基于K8s与Kata/Firecracker研发毫秒级快照克隆唤醒与出口管控的沙箱调度平台。
- 59 | 有状态长周期Agent运行时与可靠性工程落地：规范驱动开发（SDD）、Harness护栏与评测门禁（规划中，待补充）：研发支持跨小时级异步断点恢复与人工审批拦截（HITL）的智能体宿主引擎，并将SDD规范驱动与Harness Engineering可靠性六大支柱工程化为轨迹录制回放与线上发布评测门禁平台。

#### 7.3 智能体赋能基础设施运维（AIOps）

- 60 | 千卡智算集群AIOps运维智能体研发：告警智能降噪、根因推演与自动化诊断编排（规划中，待补充）：基于智能体平台的RAG引擎、MCP工具网关与受控安全沙箱，对接集群全栈监控遥测与硬件故障处置规范，研发支持7×24小时告警智能降噪、跨层根因推演与自动化诊断修复编排的运维智能体。
