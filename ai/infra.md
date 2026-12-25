---
title: "AI Infra千卡集群实战：从底层智算集群到云原生训推平台建设"
url: "https://johng.cn/ai/infra"
markdown_url: "https://johng.cn/ai/infra.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-06-01"
updated: "2026-12-24"
description: "面对千卡智算集群硬件堆砌难出效能的挑战，按循序渐进脉络拆解AI算力依赖成因、单卡单机与GPUDirect/NCCL基石、RDMA无损组网与并行存储、云原生切卡与拓扑混部调度、训推一体平台研发及全栈监控容错自愈。"
keywords: ["千卡集群实战", "千卡集群", "智算集群", "AI Infra", "AI基础设施", "大模型基础设施", "训推一体平台", "平台建设", "知识图谱", "思维导图", "GPU微架构", "GPUDirect", "NVLink", "NCCL", "RDMA", "InfiniBand", "RoCEv2", "并行文件系统", "3FS", "Kubernetes", "Volcano", "vGPU", "HAMi", "DRA", "PD分离", "KVCache路由", "AI网关", "FinOps", "DCGM", "容错自愈"]
---

# AI Infra千卡集群实战：从底层智算集群到云原生训推平台建设

## 编写目的

此前我在**「AI技术」**栏目中陆续编写了不少技术文章与排障总结，但大多是在日常项目中“用到哪儿记录到哪儿”，知识点较为零散和碎片化，缺乏一套从底层逻辑贯通到上层平台建设的系统性脉络。恰好目前我正深度参与公司`AI Infra`基础设施的建设工作，涵盖大规模训练平台与推理平台的基础设施规划、架构设计与落地，并且公司拥有数千张`GPU`显卡规模的真实集群环境可供实践折腾。难得有这样的机会，正好借此把工作中积累的一手实践经验结合底层技术理论，系统性地沉淀到系列文章中。

千卡智算集群并非算力服务器的简单堆砌，而是一项跨越物理硬件、无损网络、存储调度与上层软件平台的复杂系统工程。本专栏以**`AI Infra`基础设施与云原生训推平台建设**为核心主线，从零梳理整套**「千卡集群实战」**知识图谱，将底层基础设施原理与上层软件平台建设体系真正打通。

## 使用指南
- **体系化学习**：按下方知识图谱由浅入深阅读专栏文章，全面了解从底层智算集群到云原生训推平台建设的整体架构、设计理念与工程实践。
- **赋能`AI Agent`**：通过页面右上角按钮或目录卡片获取栏目`llms.txt`索引与单篇`Markdown`，发给`AI Agent`即可更准确、高效地辅助平台建设。

## 知识图谱

## 千卡集群实战

> AI Infra 基础设施与云原生训推平台建设全栈图谱

### 一、引言：AI演进脉络与千卡基础设施全景

> 认知起点：先看懂AI技术全貌与资源瓶颈成因，再建立千卡软硬件全局坐标

#### 1.1 AI发展态势与算力依赖成因

- [01 | AI技术演进与大模型全链路全景：从判别式小模型、生成式LLM到自主智能体](https://johng.cn/ai/infra/ai-evolution-and-llm-full-lifecycle.md)：梳理人工智能从传统机器学习到Scaling Law驱动的大语言模型、多模态推理及AI Agent的发展脉络，用通俗视角串联“数据工程—预训练—后训练对齐—推理服务—智能体应用”核心技术环节与关键术语。
- [02 | 为什么AI演进强依赖底层硬件资源：显存墙、通信墙、存储墙与千卡集群的必然性](https://johng.cn/ai/infra/why-ai-depends-on-hardware-walls-and-thousand-gpu-cluster.md)：通过直观的资源账本推演千亿参数模型为何装不进单卡显存、单机训练为何耗时数年、多机并行与高并发推理又如何撞上通信与I/O瓶颈，阐明上层技术如何一步步倒逼出千卡协同基础设施。

#### 1.2 千卡智算基础设施全局蓝图

- [03 | 千卡智算中心硬件资源谱系全景：异构算力节点、四网隔离、分级存储与高密液冷机房](https://johng.cn/ai/infra/hardware-architecture-spectrum-compute-network-storage-cooling.md)：从可扩展单元（SU）模块化建群切入，图文拆解八卡SXM/PCIe/CPU三类异构服务器、四网物理隔离（同轨胖树参数网与IB/RoCEv2选型）、三级温热存储金字塔及冷板式液冷机房（CDU/分集水器）的特点与适用场景。
- [04 | 千卡智算中心四层软件平台栈与全栈协同机制：从驱动通信、云原生调度到训推与智能体底座](https://johng.cn/ai/infra/software-platform-stack-and-full-stack-synergy.md)：绘出千卡集群软件全局沙盘，厘清驱动与GPUDirect/NCCL底层通信栈、云原生K8s池化切卡与拓扑混部调度栈、企业级训推一体与AI网关平台栈、智能体安全沙箱与秒级容错自愈栈的架构选型及软硬件端到端协同机制。

### 二、单机基石：算力芯片、主机拓扑与底层通信栈

> 由单卡到单机八卡：先弄懂芯片与CUDA运行时，再逐层拆解主机拓扑、GPUDirect直通与NCCL通信

#### 2.1 智算芯片架构与CUDA运行时

- [05 | 为什么AI需要GPU：CPU与GPU差异、芯片微架构与Roofline模型](https://johng.cn/ai/infra/why-ai-needs-gpu-architecture-and-roofline.md)：从矩阵密集计算特征出发对比CPU低延迟控制流与GPU高吞吐SIMT架构，拆解SM、Tensor Core、HBM显存与精度体系（BF16/FP8），建立基于Roofline模型区分算力受限与访存受限的定界方法。
- [06 | 主流智算加速卡谱系与硬件形态选型：GPU/NPU规格对比及SXM与PCIe差异](https://johng.cn/ai/infra/ai-accelerator-lineage-and-sxm-vs-pcie-selection.md)：在理解微架构指标基础上，横向对比主流数据中心GPU与国产NPU核心规格，深入解析OAM/SXM模组与PCIe标卡在互联带宽、供电散热及千卡建群TCO上的工程选型边界。
- [07 | GPU驱动与CUDA运行时原理解析：分层调用链、版本兼容与锁页异步机制](https://johng.cn/ai/infra/gpu-driver-and-cuda-runtime-principles.md)：剥离手写算子代码细节，厘清PyTorch至nvidia.ko/nvidia-peermem.ko五层调用链、CUDA Driver/Runtime双层API版本兼容契约与SASS/PTX跨代机制，吃透锁页内存（Pinned Memory）与异步CUDA Stream重叠加速原理。
- [08 | 智算节点GPU环境搭建实战：裸机极简驱动基线与容器化CDI透明注入](https://johng.cn/ai/infra/gpu-baremetal-baseline-and-container-cdi-practice.md) **[核心重点]**：以Ubuntu 26.04 LTS八卡裸金属服务器为例，落地开源驱动nvidia-open极简基线、双保险版本锁定、Persistence Mode与五信号巡检，并实操NVIDIA Container Toolkit、CDI声明式注入、Docker/containerd锁页内存基线及GPU Operator选型。

#### 2.2 八卡主机拓扑、GPUDirect与NCCL

- [09 | 八卡服务器内部拓扑详解：SMP/NUMA、PCIe树与NVLink全互联](https://johng.cn/ai/infra/eight-gpu-server-internal-topology-numa-pcie-nvswitch.md)：由单卡扩展至单机八卡，解析双路CPU、内存通道、PCIe Root Complex/Switch树形连接与NVSwitch全互联交换原理，实操lstopo与nvidia-smi topo勘察链路并排查单机NVLink通信失效问题。
- [10 | GPUDirect零拷贝通信详解：P2P直通、RDMA显存直通与GDS直通](https://johng.cn/ai/infra/gpudirect-zero-copy-p2p-rdma-gds.md)：专门拆解NVIDIA底层零拷贝加速核心，剖析传统路径经由CPU与系统内存多次拷贝的瓶颈，详解GPUDirect P2P、基于nvidia-peermem/DMA-BUF的网卡显存直通及NVMe存储显存直通的运作前提。
- [11 | NCCL集合通信核心原理解析：通信原语、Ring/Tree拓扑建图与通道机制](https://johng.cn/ai/infra/nccl-collective-communication-principles-and-tuning.md)：承接机内互联与GPUDirect能力，深入AllReduce、AllGather、ReduceScatter与AllToAll语义，解析NCCL路径探测建图、Ring/双二叉树/NVLS/CollNet演进、并发Channel与LL/LL128/Simple协议及busbw压测指标与变量基线。

### 三、规模扩展：千卡高速网络、并行存储与物理交付

> 跨机互联与Day-1交付：分步攻克RDMA原理选型、千卡无损组网、并行文件系统与机房烤机准入

#### 3.1 RDMA通信原理与千卡无损组网

- [12 | RDMA通信原理与千卡无损网络架构：Verbs双通道、路线选型、同轨组网与拥塞治理](https://johng.cn/ai/infra/rdma-principles-and-lossless-network-architecture.md)：从AI Infra软件与平台建设视角出发，精炼拆解内核旁路、Verbs控制数据双通道模型与单双边通信语义，对比IB与RoCEv2核心差异，阐明四网隔离OS映射、两层无收敛胖树与Rail八轨同轨优化，以及Incast/ECMP拥塞治理与端网QoS分工契约。
- [13 | 千卡RDMA网络配置与运维实战：DOCA-OFED、无损QoS与IB子网管理](https://johng.cn/ai/infra/rdma-software-configuration-qos-and-subnet-ops-practice.md) **[核心重点]**：聚焦物理交换机与光纤上架连通后的全流程软件落地，以Ubuntu 26.04 LTS为基线，按真实交付顺序贯通DOCA-OFED锁版与VPI初始化、systemd.link固名与四平面防ARP串扰编址、双通道与perftest线速验收、RoCEv2无损QoS与NCCL联调及IB子网管理、PKey分区与SHARP加速。

#### 3.2 高性能并行存储与分级缓存

- [14 | AI训推存储I/O画像与选型：从Lustre、3FS到XSKY商业方案](https://johng.cn/ai/infra/ai-storage-io-profile-and-parallel-fs-architecture.md)：量化拆解多模态小文件随机读、预训练流式读、千卡TB级Checkpoint突发写与推理权重分发及KV Cache卸载四类I/O画像，剖析传统NAS与CephFS性能边界，横向对比Lustre与DeepSeek 3FS开源架构，并深入解析WEKA、VAST及XSKY星飞全栈商业方案选型。
- [15 | 并行存储客户端调优与节点本地NVMe分布式缓存实战](https://johng.cn/ai/infra/parallel-storage-client-tuning-gds-and-nvme-cache-practice.md) **[核心重点]**：聚焦物理存储交付后的Ubuntu 26.04 LTS计算侧落地，实操本地NVMe阵列RAID 0条带化与内核调优、MeshFS与Lustre（PFL）客户端RDMA挂载、GDS显存直通防回退验收，并对接XEOS构建一致性哈希分布式NVMe缓存环与两阶段异步快照体系。

#### 3.3 机房工程落地与裸金属准入验收

- [16 | 千卡裸金属批量交付与装机实战：BMC管控、方案对比与基线固化](https://johng.cn/ai/infra/bare-metal-provisioning-architecture-and-os-baseline-practice.md) **[核心重点]**：围绕零人工触碰与千机一面目标，厘清线缆矩阵交接与ASPEED BMC/Redfish带外机理，横向对比PXE+Ansible、MAAS/Ironic与NVIDIA BCM三大架构特点及适用场景，并基于Ubuntu 26.04 LTS实操双M.2 RAID 1自动装机与Ansible黄金基线固化。
- [17 | 千卡裸金属准入烤机与验收SOP：DCGM四级诊断、二分排障与NCCL压测](https://johng.cn/ai/infra/bare-metal-burn-in-dcgm-and-nccl-acceptance-sop.md) **[核心重点]**：剖析硬件浴盆曲线早期失效与同步训练慢节点木桶效应，设计四阶递进准入门禁架构，基于Ubuntu 26.04 LTS落地DCGM四级诊断与电源阶跃冲击、冷板温差体检、两轮奇偶配对与二分法秒级对筛、千卡NCCL矩阵压测及72小时长稳签发。

### 四、云原生化：智算集群搭建、虚拟化与算力调度

> 资源池化与智能编排：在物理千卡之上完成K8s规模化纳管、容器RDMA破壁、细粒度分卡与拓扑混部调度

#### 4.1 云原生集群底座与超大镜像加速

- [18 | 千卡Kubernetes集群选型与控制面调优：部署对比、独立etcd与参数基线](https://johng.cn/ai/infra/k8s-cluster-architecture-and-control-plane-tuning.md) **[核心重点]**：阐明为何从裸机静态独占走向云原生统一池化，横向对比kubeadm+Ansible、Kubespray与Cluster API部署方案及Sealos/KubeKey/kubeasz/RKE2/Talos等常用安装工具与独立etcd拓扑，基于Ubuntu 26.04 LTS落地PLP企业级NVMe etcd调优、节点盘位分离与大规模控制面参数基线。
- [19 | 智算节点特征发现与自运维：NFD与GPU/Network Operator协同落地](https://johng.cn/ai/infra/nfd-gpu-operator-and-network-operator-practice.md) **[核心重点]**：拆解NFD与GFD硬件特征自动画像机制及NodeFeatureRule复合门禁，对比全容器化驱动与裸机预装混合托管架构，基于Ubuntu 26.04 LTS落地GPU Operator与Network Operator声明式自运维及多卡验收。
- [20 | 大模型容器镜像与极速分发实战：OCI对比SIF、Dragonfly与按需懒加载](https://johng.cn/ai/infra/container-image-formats-dragonfly-p2p-and-lazy-loading.md) **[核心重点]**：量化剖析千卡数十GB大模型镜像并发冷启动风暴，对比超算Apptainer SIF、标准OCI与Nydus RAFS块级懒加载格式，落地Harbor高可用源站、Dragonfly P2P树状分流与containerd 2.0秒级懒加载实战。

#### 4.2 云原生高性能多平面容器网络

- [21 | 云原生千卡容器网络架构设计：从容器隔离痛点到多平面RDMA方案选型](https://johng.cn/ai/infra/cni-selection-and-multus-dual-plane-architecture.md) **[核心重点]**：从默认单网卡Overlay三大错配与容器沙箱四道隔离高墙切入，通俗拆解控制与算力双平面解耦思想、四大带内主CNI对比，系统串联免Multus共享设备插件与Multus加无锁NV-IPAM多平面架构（Macvlan/IPoIB/SR-IOV/Host-Device）及IB与RoCEv2选型决策。
- [22 | 云原生千卡多平面容器网络与Pod间RDMA落地实战：从底座配置到线速验收](https://johng.cn/ai/infra/pod-rdma-zero-loss-communication-ib-and-roce-practice.md) **[核心重点]**：基于Ubuntu 26.04 LTS按施工顺序贯通四阶段落地SOP：核验驱动并全局解锁containerd 2.x锁页内存配额，Helm部署Cilium锁死bond0防串轨，落地共享设备插件与Multus八轨NV-IPAM及IB/RoCEv2网络定义，完成跨机四步防退化线速验收与排障。

#### 4.3 GPU虚拟化切分与动态资源分配

- [23 | GPU虚拟化与共享方案：分层拦截、五大路线对比与Time-Slicing](https://johng.cn/ai/infra/gpu-virtualization-and-sharing-overview.md)：面向交互调试与轻量推理的细粒度分卡诉求，拆解用户态、内核态、芯片硅片与虚机层拦截机理，横向对比五大共享路线与L4/L40S硬件约束，基于Ubuntu 26.04落地Time-Slicing轮转与资源重命名防呆。
- [24 | CUDA MPS原理与切卡实践：Volta+空间并发、故障边界与并发推理落地](https://johng.cn/ai/infra/cuda-mps-architecture-and-sharing-practice.md)：剖析时间片轮转上下文切换瓶颈，详解现代Volta+ CUDA MPS独立虚拟地址空间与硬件WorkQueues直通空间并发机理、显存与活跃线程百分比配额注入及同卡FAULT故障传染红线，落地Ubuntu 26.04并发推理切卡。
- [25 | MIG物理拆卡原理与实践：芯片级隔离、Mixed混拆与NVML阻塞排障](https://johng.cn/ai/infra/nvidia-mig-partitioning-and-troubleshooting-practice.md)：深入NVIDIA MIG从系统管道、L2缓存到HBM控制器的硅片级物理隔离与GI/CI两级模型，对比主流旗舰卡规格档位，基于Ubuntu 26.04落地Mixed非对称混拆并源码级根治nvmlInit()死锁引发的整机Pod假死故障。
- [26 | HAMi软切卡原理与实践：CUDA驱动劫持、四组件协同与MB级切卡落地](https://johng.cn/ai/infra/hami-vgpu-principles-and-slicing-practice.md)：针对无硬件MIG能力的L40S/L4通用PCIe卡与国产NPU，对比用户态与内核态虚拟化取舍，深入CNCF HAMi四组件协同及LD_PRELOAD劫持198个CUDA Driver API实现MB级显存硬拦截与视图伪装机理，完成Ubuntu 26.04软切卡实战。
- [27 | Kubernetes DRA原理与实践：动态资源分配架构、CEL筛选与拓扑编排](https://johng.cn/ai/infra/kubernetes-dra-architecture-and-practice.md)：剖析传统Device Plugin哑整数计数与两阶段盲选天花板，类比存储PVC详解Kubernetes v1.35稳定版DRA四大核心对象与CDI零钩子注入链路，基于Ubuntu 26.04部署NVIDIA DRA驱动落地CEL显存过滤、同NUMA硬对齐与多容器零扣减共卡。

#### 4.4 大规模批调度、拓扑感知与潮汐混部

- [28 | AI算力调度痛点与选型：Slurm对比云原生Kubernetes调度生态](https://johng.cn/ai/infra/ai-scheduling-pain-points-and-slurm-vs-k8s.md)：剖析成组死锁、算力碎片、配额孤岛等六大调度痛点，先行厘清“在线推理以Kubernetes为绝对主力、超算Slurm与Slurm-on-K8s（Slinky）均专攻训练批作业”的场景边界，对比训练侧三大路线、高网三大场景成熟度与训推一体云原生演进路径。
- [29 | Volcano批调度架构与定制：插件机制、层级队列、Gang与跨队列抢占](https://johng.cn/ai/infra/volcano-architecture-hierarchical-queue-gang-and-preemption.md) **[核心重点]**：拆解Volcano全内存Session快照与五大调度动作乘插件协同流程，基于Ubuntu 26.04落地防停摆层级队列、DRF公平共享、异构卡型号级Quota管控、Gang成组防死锁及跨队列借用与抢占驱逐（Preempt/Reclaim）实战。
- [30 | 单机CPU绑核调度深度实践：Kubelet静态绑核原理、性能实测对比与隐形深坑治理](https://johng.cn/ai/infra/cpu-pinning-static-policy-benchmark-and-pitfalls.md) **[核心重点]**：量化剖析宿主机CPU线程漂移对算子发射与连续批处理组批窗口的放大效应，拆解Kubelet CPU Manager（static + full-pcpus-only）独占物理核机理，对比真实训推性能收益并治理sidecar QoS退化、SMTAlignmentError与OpenMP线程爆炸深坑。
- [31 | 单机GPU与NUMA亲和调度：Kubelet协同、带宽实测与拓扑失明治理](https://johng.cn/ai/infra/gpu-numa-affinity-topology-manager-and-nrt-practice.md) **[核心重点]**：厘清双路八卡主板跨Socket非一致访存边界，实测跨NUMA锁页DMA、KV Cache卸载、PCIe P2P与GPUDirect RDMA带宽腰斩损耗，详解Topology Manager位掩码仲裁与NRT/Numatopo前置过滤，落地四维同域绑定。
- [32 | 跨机网络拓扑感知调度：叶脊瓶颈、Volcano HyperNode建模与跳数聚拢](https://johng.cn/ai/infra/network-topology-aware-scheduling-volcano-hypernode.md) **[核心重点]**：由机箱内延伸至机柜间叶脊胖树网络，对比扁平标签局限与Volcano HyperNode树状性能域架构，拆解UFM/标签自动拓扑发现、Hard/Soft约束模式及最低公共祖先（LCA）打分推导，将多机作业聚拢于最小交换机跳数内。
- [33 | 训推一体资源池混部架构设计：三池隔离边界、三道节点污点防线与软硬亲和引流实战](https://johng.cn/ai/infra/unified-training-inference-pool-taint-and-affinity-design.md) **[核心重点]**：围绕昼夜流量峰谷错峰诉求对比三大池化模式，设计“双专属保底（inference + training）+ 弹性混部（hybrid）”三池容量模型、三道NoSchedule节点污点防线与软硬NodeAffinity双向溢出模板，联动Volcano跨队列抢占落地实战。
- [34 | 在线推理与离线训练潮汐调度治理：分时段容量护栏、自研潮汐控制器与安全缩容控制](https://johng.cn/ai/infra/tidal-scheduling-governance-autoscaler-and-scale-down-control.md) **[核心重点]**：直面潮汐调度“难在服务治理”及原生Kubernetes HPA被动滞后与静态上下限短板，阐述按业务分时段设定[minReplicas, maxReplicas]、推理平台自定义潮汐控制器与监控调优闭环，结合pod-deletion-cost源码实现优先清空混部池的安全缩容。
- [35 | 训推Binpack与Spread调度实战：紧凑装箱、推理容灾打散与权重协同](https://johng.cn/ai/infra/binpack-vs-spread-scheduling-for-training-and-inference.md) **[核心重点]**：剖析离线碎卡任务紧密装箱（Binpack）留整机与在线推理多副本跨机柜均匀打散（Spread）保容灾的场景分野，推导Volcano加权装箱打分公式与双层推理打散约束，通过nodeorder与binpack权重协同化解统一调度器共池冲突。
- [36 | 智算集群碎片整理与重调度实战：Descheduler分治、碎卡腾退与长训保护](https://johng.cn/ai/infra/gpu-defragmentation-and-controlled-descheduler-practice.md) **[核心重点]**：针对运行期任务交替退出留下的碎卡残局与混部滞留漂移，辨析HighNodeUtilization与LowNodeUtilization选型红线，基于Ubuntu 26.04落地Descheduler训推双Profile严格分治、nodeFit预检与核心长训免疫围栏。

### 五、平台建设：训推一体平台架构设计与工程实现

> 软件工程枢纽：按“一底座、五核心业务子平台、双横向中枢”分层全景与统一大仓架构推进平台建设，聚焦各平台职责边界、核心设计要点与参考实现

#### 5.1 平台全局架构与多租治理中枢建设

- [37 | LLMOps平台全景与全局架构设计：物料流转闭环、双轨协同边界与全栈组件基线](https://johng.cn/ai/infra/llmops-panorama-and-distributed-task-execution-lifecycle.md) **[核心重点]**：梳理LLMOps围绕四大核心物料与五大业务子平台运转的全链路闭环，厘清LLMOps与DevOps双轨并行协同机制、四大工程分工域与两大公共解耦底座，绘出五平面全栈服务依赖架构图并锁定开源组件生产版本基线。
- [38 | 训推平台控制面大仓与高可用设计：Monorepo模块解耦、防退化守则与轻量租约选主](https://johng.cn/ai/infra/enterprise-ai-platform-global-architecture-and-monorepo.md) **[核心重点]**：厘清代码维护（大仓 vs 单仓/多仓）与运行架构（模块化单体 vs 微服务）的正交边界，结合2B管控平台业务形态阐述采用“统一大仓（Monorepo）+ 模块化单体”赋能AI Agent自闭环研发的选型依据，划清各业务子平台与双横向中枢的纯粹职责及单向契约边界，确立四大防退化守则，并落地基于GoFrame ORM通用租约锁、轻量选主与gcron主从分治的高可用控制面。
- [39 | 训推平台多租户与配额治理：分层RBAC、安全边界与Volcano队列同步](https://johng.cn/ai/infra/multi-tenant-rbac-and-volcano-quota-governance.md) **[核心重点]**：设计两级多租组织工作空间、随模块裁剪的7类内置RBAC角色矩阵与创建人属主守卫，贯通OpenLDAP/OIDC非root数字POSIX身份与有盘/无盘存储隔离等四道安全防线，剖析剥离动态算力ResourceQuota的三大机理冲突，落地三水位守恒校验与Outbox加Server-Side Apply双向队列同步。

#### 5.2 智算底座纳管与算力资源池平台建设

- [40 | 多集群智算架构选型与控制面解耦设计：演进驱动力、主流方案对比与实践基线](https://johng.cn/ai/infra/multi-cluster-architecture-selection-and-control-plane-decoupling.md) **[核心重点]**：剖析控制面与算力池职责边界，拆解有盘分布式训练与无盘无状态推理分化、纵横双向故障域隔离及跨网穿透三大驱动力，深度对比单集群紧耦合、Karmada联邦分发、OCM/Clusternet与独立控制面解耦四类架构，确立三条工程决策准则与“1控制面+1数据面”实践基线。
- [41 | 高并发K8s状态同步：SharedInformer瘦身、防雪崩与Operator](https://johng.cn/ai/infra/high-concurrency-k8s-informer-sync-and-custom-operator-design.md)：攻克控制面对接千节点集群的高并发状态同步难点，对比三种架构并确立按规模与复杂度的三阶段渐进选型，以高性价比控制面裁剪版SharedInformer为主力剖析WatchList流式同步、TransformFunc内存瘦身、O(1)索引与300ms防抖双层限流同步器（附自研Operator下沉演进参考）。
- [42 | 双通道多集群纳管底座与反向隧道实现：异构集群画像、对等网格与路由器设计](https://johng.cn/ai/infra/dual-channel-multi-cluster-management-and-reverse-tunnel-router.md)：面向跨机房异构多池与禁开入向端口外租算力场景，设计机房域与异构集群能力画像前置防呆门禁、基于Rancher remotedialer的反向WSS多路复用隧道与Peer Mesh多副本对等网格、后台短超时探活与单集群故障熔断兜底，并给出双模client-go路由器参考实现与四大生产避坑细节。
- [43 | 智算硬件CMDB与节点池管控平台建设：拓扑对账、三池切卡与RMA闭环](https://johng.cn/ai/infra/ai-hardware-cmdb-and-node-pool-lifecycle-platform.md) **[核心重点]**：厘清物理硬件CMDB、AI数字制品与横向FinOps三权分立边界，对比NetBox/NFD/Metal3选型，构建覆盖批次CapEx折旧与叶脊线缆矩阵的五级智算CMDB，通过LLDP/IB实测自动对账零手工同步Volcano HyperNode拓扑，并落地节点七态RMA防呆状态机及三池与MIG/HAMi切卡规格四步原子切换实现。

#### 5.3 AI数据处理平台与语料流水线建设

- [44 | AI数据处理平台架构设计与核心功能建设：开源方案选型、全栈功能矩阵与数据配方编排](https://johng.cn/ai/infra/ai-data-processing-platform-architecture-and-recipe-governance.md)：剖析非结构化版面错乱、算力错配与隐私污染痛点，明确数据处理平台仅管加工态的边界与四层分离架构，横向对比文档解析（MinerU/Docling）、分布式清洗去重（Data-Juicer/NeMo Curator/Datatrove）、合成蒸馏（Distilabel）、协同标注（Argilla/Label Studio）与脱敏（Presidio）开源选型，拆解六大功能矩阵及资产快照交接实现。
- [45 | 大规模语料清洗与合成蒸馏：KubeRay与Data-Juicer异构混跑实践](https://johng.cn/ai/infra/distributed-corpus-curation-and-synthetic-distillation-kuberay-data-juicer.md)：针对整机GPU空等正则脚本与TB级内存溢出瓶颈，基于KubeRay与Data-Juicer设计通用CPU池与潮汐GPU池Arrow流式反压管线、分布式MinHash-LSH近似去重及离线vLLM拒采样合成蒸馏，基于Ubuntu 26.04落地异构RayJob编排与分片断点续跑。

#### 5.4 统一AI资产平台与大制品加速建设

- [46 | 统一AI资产平台架构设计与核心功能建设：多维资产模型、版本血缘与冷热存储治理](https://johng.cn/ai/infra/unified-ai-asset-platform-architecture-and-governance.md)：厘清数字制品资产与5.2节物理硬件CMDB及5.8节横向FinOps的正交边界，对比主流开源资产管理方案（LakeFS/DVC/MLflow/CSGHub/Harbor）并锁定选型基线，拆解四层分离架构、六大核心功能矩阵、三层CAS不可变血缘模型、Safetensors安全准入状态机及两阶段引用计数GC治理。
- [47 | 资产平台底层存储编排与大制品加速建设：训推双轨供给、分片秒传与容器在线固化镜像](https://johng.cn/ai/infra/unified-asset-registry-csi-multipart-upload-and-image-commit.md)：确立训练侧高速共享网盘（受控hostPath与影子静态CSI PVC零拷贝共享）与推理侧无状态按需拉取的双轨制品供给边界，解析S3预签名分片秒传与不可变血缘落盘，以及containerd差量快照直推Harbor镜像固化与SIF双模加速设计。

#### 5.5 开发训练平台与模型流水线建设

- [48 | 开发训练架构设计与队列治理：分层蓝图、开源选型与整机防碎片准入](https://johng.cn/ai/infra/training-architecture-selection-and-queue-governance.md) **[核心重点]**：绘出开发训练四层协同架构、六层开源方案选型策略与核心业务功能模块矩阵；在复用多租队列同步底座之上落地全局四类队列防碎片准入契约、跨机整机倍数强校验与“整机可用数/零散碎卡数”双视图实现。
- [49 | 交互式开发工作台：默认无卡编排、WebIDE泛域名代理与单端口SSH网关](https://johng.cn/ai/infra/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway.md) **[核心重点]**：对比JupyterHub、Kubeflow Notebooks与自研双网关架构，设计默认0-GPU同路径MeshFS网盘容器、tmux保活终端与乐观锁文件树、七层泛域名WebIDE内存代理、单端口多租SSH复用网关及过滤后台心跳的四维复合判闲无损休眠。
- [50 | 同步预训练与微调：VolcanoJob编排、5D显存预检与统一作业注入](https://johng.cn/ai/infra/spmd-pretraining-and-sft-kubeflow-trainer-vram-precheck.md) **[核心重点]**：按SPMD同构范式纵向贯通预训练、SFT/LoRA微调与DPO/RM离线后训练全链路：权衡原生VolcanoJob与Kubeflow Trainer v2在控制面收口、CRD复杂度及抢占止损上的边界，拆解多机Rank三级映射与两阶段双平面通信，前置嵌入5D显存拓扑预检门禁，并基于单同构worker任务+env/svc插件落地五道安全通信基线注入。
- [51 | 强化学习异构后训练：混合引擎、KubeRay成组编排与转译实战](https://johng.cn/ai/infra/rlhf-post-training-kuberay-hybrid-engine-and-verifier.md) **[核心重点]**：针对GRPO/PPO/RLVR在线强化学习MPMD多角色异构特征，对比同卡分时混合引擎（verl）与跨池分离编排双范式，权衡VolcanoJob内置ray插件、纯VolcanoJob多Task与KubeRay三种Ray编排路线，落地无卡Head、单一PodGroup成组防死锁与完结回收转译实战。
- [52 | 强化学习后训练运行期治理：权重热同步、长尾削峰与外置Verifier沙箱](https://johng.cn/ai/infra/rlhf-runtime-weight-sync-straggler-and-verifier-sandbox.md)：直击强化学习运行期深水区高墙，拆解vLLM Sleep Mode与跨池StatelessProcessGroup权重热广播、Long-CoT三层长尾治理、无网CPU外置Verifier沙箱及防奖励投机/KL漂移/策略熵坍缩稳定性防线，落地预检与限流清单。
- [53 | 作业可观测与排障诊断：四阶段耗时、多Rank日志与受控排障终端](https://johng.cn/ai/infra/training-job-observability-multirank-logs-and-diagnostics.md) **[核心重点]**：划清与运行期治理及集群SRE监控边界，拆解阶段耗时与10秒K8s事件快照持久化、Kubelet实时流与VictoriaLogs/Loki双通道日志、首错Rank降噪置顶、创建人审计WebShell、零特权假死现场取证（faulthandler与Flight Recorder）、终态诊断卡与两阶段异步智能排障闭环。
- [54 | 实验跟踪与配置复现：版本化模板、按需TensorBoard与离线血缘闭环](https://johng.cn/ai/infra/experiment-tracking-templates-tensorboard-and-lineage.md) **[核心重点]**：对比主流实验跟踪方案，设计版本化模板、五元组快照与Project/Run两层模型，落地按需缩零共享看板与tfevents无侵入标量异步解析、跨基座不可比预警、有界超参搜索预算熔断及Agent实验闭环。
- [55 | 训练运行期资源治理与止损：僵死空烧检测、动力学早停与边界熔断](https://johng.cn/ai/infra/training-runtime-resource-governance-and-stop-loss.md) **[核心重点]**：划清事前—事中—事后全链路资源治理边界，融合DCGM剖析遥测、步进心跳、异步标量与边界账本四路无侵入探测，落地五类合法低利用窗口防误杀豁免、静默僵死与申多用少实时定界、训练动力学早停与HPO早剪枝、运行时长及Checkpoint膨胀熔断与L0至L3差异化优雅退场。
- [56 | 端到端模型生产流水线（Pipeline）：语料衔接、微调对齐与评测准入](https://johng.cn/ai/infra/end-to-end-model-production-pipeline-dag-and-quality-gate.md)：对比重型开源引擎、嵌入式库与控制面轻量自研路线，基于控制面内置MySQL表驱动轻量DAG状态机直调VolcanoJob与RayJob并依托共享网盘原位零拷贝与步骤幂等续跑，在出口跨模块委托独立评测平台（eval）执行三维门禁准入闭环。
- [57 | 训练平台AI Native协同与受控自治：CLI契约、进程内小助手与规格推荐](https://johng.cn/ai/infra/training-ai-native-cli-agent-assistant-and-rightsizing.md)：对比主流AI Native操作面接入路线，落地platform-cli双流隔离与0~8语义退出码、Agent Skill护栏、控制面进程内Eino小助手与版本化知识中心、Plan-Confirm-Apply参数哈希单次令牌确认门禁、跨次迭代历史运行画像规格推荐及三端行为漏斗。

#### 5.6 模型评测与安全准入平台建设

- [58 | 模型评测与安全准入架构设计：评测价值、主流Benchmark与开源选型](https://johng.cn/ai/infra/model-evaluation-platform-architecture-benchmarks-and-selection.md)：剖析模型评测在选型回归、安全否决、资源核算与防注水路由中的四大核心价值，梳理六大维度行业主流Benchmark谱系，划清训练内嵌验证/RLVR判题与独立评测平台的开环边界，对比三种评测架构与四类开源框架（lm-evaluation-harness/EvalScope/Promptfoo/Ragas/Garak/GuideLLM/AIPerf）选型并落地同构沙箱编排。
- [59 | 模型业务评测与安全红队实战：私域黄金盲测、裁判消偏与越狱对抗门禁](https://johng.cn/ai/infra/model-business-evaluation-blind-testing-llm-judge-and-red-teaming.md)：构建成本递增的企业三层渐进式评测漏斗，落地Blind-Protected加密私域黄金盲测集动态轮换与去污、JSON Schema/Tool Call AST/RAG业务契约核验、正反位置交换消偏LLM-as-a-Judge，以及NVIDIA Garak攻击违规率与XSTest良性误拒率双向制衡门禁。
- [60 | 流式性能压测与容量规划：Goodput拐点标定、资源核算与准入裁决](https://johng.cn/ai/infra/llm-api-benchmarking-ttft-tpot-goodput-and-anti-gaming-evaluation.md)：摒弃裸吞吐均值陷阱，拆解TTFT/TPOT/ITL/E2EL四维分位与Goodput帕累托拐点，建立从业务日均流量与ISL/OSL分布推导单副本并行规格、生产GPU总卡数与弹性扩容阈值的四步定量模型，结合Ubuntu 26.04落地阶梯压测、固定种子指纹防注水巡检及Released晋升裁决。

#### 5.7 推理服务与AI网关平台建设

- [61 | 推理与网关架构设计：端到端请求链路、全栈开源选型与核心功能矩阵](https://johng.cn/ai/infra/inference-and-ai-gateway-architecture-and-capability-matrix.md) **[核心重点]**：自顶向下绘出“边缘接入→企业级AI网关→双层智能路由→纯无状态推理池”四层业务请求流向全景，统一梳理五层开源技术栈选型、后端推理服务与前端AI网关核心功能模块矩阵，并落地Released准入校验与CertifiedMaxQPS基线自动回填。
- [62 | 大模型推理引擎原理与调优：连续批处理、PagedAttention与主流选型](https://johng.cn/ai/infra/llm-inference-engines-continuous-batching-pagedattention-and-quantization.md)：剖析Prefill算力受限与Decode显存带宽受限双阶段物理瓶颈，拆解连续批处理与分块预填充、PagedAttention与前缀复用、FP8量化与投机采样四大杠杆，横向对比vLLM/SGLang/TensorRT-LLM选型并梳理单实例核心运行参数矩阵与CUDA Graph避坑护栏。
- [63 | 无状态模型部署实战：本地NVMe CAS、卷挂载选型与多LoRA复用](https://johng.cn/ai/infra/stateless-model-serving-local-nvme-cas-and-multi-lora.md) **[核心重点]**：落地零跨节点共享网盘挂载的无状态推理交付体系，拆解S3 CAS不可变版本治理、Kubernetes五类Pod卷挂载架构决策、本地NVMe父目录隔离与跨容器flock/原子rename防写冲突路径规划、单基座多LoRA不可变复用及Ubuntu 26.04 subPath只读生产部署清单。
- [64 | 企业级AI网关鉴权与计量：多租虚拟密钥、环境隔离与两阶段Token计费](https://johng.cn/ai/infra/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice.md) **[核心重点]**：对比Envoy AI Gateway、Higress、LiteLLM与Bifrost开源路线，拆解单向摘要虚拟密钥与出口凭证托管、三维防伪护栏与测生环境隔离、进程内LRU加单调水位秒级吊销与双钥平滑轮换，并落地两阶段SSE预冻冲正与缓存命中差异化折扣账本。
- [65 | 企业级AI网关流量控制与容错：多维限流、优先级削峰、流式超时与摘流契约](https://johng.cn/ai/infra/enterprise-ai-gateway-traffic-control-resilience-and-isolation.md) **[核心重点]**：攻克大模型入口长文脉冲打穿、混跑互抢算力、默认超时误杀长思考与摘流竞态难题，系统落地RPM/加权TPM/最大在途并发三维流控、InferenceObjective优先级过载429削峰、SSE四段式超时与断连级联取消、draining/traffic-isolated/Outlier Detection统一摘流契约、首包前安全重试跨池降级及灰度影子流量。
- [66 | 多机推理与PD分离编排：NIXL高速KV直传、Dynamo与Kthena落地](https://johng.cn/ai/infra/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling.md) **[核心重点]**：攻克超大模型单机显存超限与长提示词穿插打断解码的吐词毛刺，详解PD分离与NIXL/Mooncake跨机GPUDirect RDMA零拷贝KV直传机理，对比LWS/AIBrix/Dynamo/Kthena编排方案，结合ISL/OSL配比落地同叶交换机拓扑聚拢部署。
- [67 | 在线推理弹性伸缩与无损缩容：潮汐双水位、防过冲与SSE优雅排水](https://johng.cn/ai/infra/inference-autoscaling-and-sse-graceful-draining.md)：衔接混部池删除成本底座，设计融合日历潮汐护栏、多引擎等待队列与KV显存双水位MAX压力比、WarmingGroups防过冲、TTL保底锁及监控断流降级的复合弹性控制器，并落地两阶段SSE归零优雅排水、洪峰原地复活与三档pod-deletion-cost精准退卡。
- [68 | 在线推理灰度发布与假死自愈：ServingGroup原子升级、前向预热与熔断闭环](https://johng.cn/ai/infra/inference-canary-release-warmup-and-self-healing.md)：杜绝单Pod滚动发版撕裂跨机与PD分离通信组，落地ServingGroup组级原子金丝雀升级与自动健康门禁、startupProbe一次性16-Token真前向预热与readinessProbe防雪崩隔离，并构建双Token联合步进假死判定、Xid硬件分级与25%防雪崩熔断自愈闭环。
- [69 | 大模型KVCache感知前缀亲和路由：事件目录、EPP协议与防热点打分](https://johng.cn/ai/infra/kvcache-aware-prefix-affinity-routing-and-epp-practice.md) **[核心重点]**：系统剖析聊天历史与物理Prefix KV Cache边界、Token加权命中率度量与六大开源路由器选型，深挖ZMQ缓存事件目录与在途预测补盲、Gateway API InferencePool v1与EPP有序候选协议、防短Prompt失真的软亲和打分及PD分离双池选点适配。
- [70 | 混合模型语义路由架构与实践：Envoy ExtProc、分级选模与缓存协同](https://johng.cn/ai/infra/hybrid-model-semantic-routing-envoy-extproc-practice.md) **[核心重点]**：破解异构模型池全量打旗舰与选模逻辑侵入业务代码困局，拆解vLLM Semantic Router约束优先八大组件管线、大小模型分级与按需深度思考、Envoy ExtProc流式透传、与AI网关PII单次扫描去重及多轮会话只升不降防KVCache撕裂治理。
- [71 | AI网关合规护栏与数据飞轮：双向PII脱敏、流式拦截与Badcase回流](https://johng.cn/ai/infra/ai-gateway-pii-guardrails-streaming-moderation-and-badcase-flywheel.md)：按需选装的网关合规增强与数据运营选修篇：拆解入向正则校验和+Presidio/LLM Guard两级PII识别与可逆占位脱敏、跨Chunk流式还原、出向带重叠区滑动窗口拦截与content_filter截断，以及指标正文解耦、异步不可逆擦除与训练/盲测互斥双飞轮。

#### 5.8 智算FinOps成本与效能运营平台建设

- [72 | 智算FinOps架构设计与选型：成本痛点、四方正交边界与全栈模块矩阵](https://johng.cn/ai/infra/ai-finops-architecture-selection-and-capability-matrix.md)：剖析算力存储大锅饭与内外模型账单割裂痛点，划清横向FinOps同硬件CMDB、统一AI资产、训练运行期治理与AI网关的四方只读事实边界，对比三代成本分摊架构及CNCF OpenCost、Kubecost与FinOps FOCUS规范，拆解L0~L3四层架构、五大核心功能模块矩阵与跨模块只读计量及历史效能画像契约。
- [73 | 物理TCO定价与多态资源账本：空置双轨挂账、时间桶游标与算力存储积分](https://johng.cn/ai/infra/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting.md)：落地pricing-model与resource-metering底座模块：基于服务器RDMA网存折旧（CapEx）、液冷机房PUE电费（OpEx）与云租卡合同推导标准卡时基准单价，以虚拟科目双轨挂账空置损耗并维护不可变版本化费率表；通过5分钟水位游标状态机幂等结算保底/借用/vGPU/潮汐多态卡时与冷热存储TiB-月积分（豁免公共CAS基座重复计费）。
- [74 | 共享推理Token成本穿透归因：双轨空载剥离、PD分离与混合路由分账](https://johng.cn/ai/infra/inference-token-cost-attribution-idle-allocation-and-finops-governance.md)：落地token-economics穿透模块：按预填充、前缀缓存与自回归解码物理开销折算加权等效Token，耦合准入认证容量设计“保底固定+流量变动”双轨穿透模型破解夜间低谷天价单价悖论，扩展覆盖PD分离异构子池、多LoRA共享基座分摊，并对齐FOCUS规范统合网关外采商业API支出与语义路由净省核算。
- [75 | 算力效能审计与预算治理闭环：四象限处方、三级软限流与月结对账实战](https://johng.cn/ai/infra/ai-finops-efficiency-audit-budget-guardrails-and-chargeback.md)：落地efficiency-audit与billing-budget运营闭环模块：与训练微观止损错位协同，剔除合法豁免窗口执行团队四象限效能审计并自动签发转无卡/vGPU切卡、潮汐迁移、配额回收与热盘冷迁处方单；推进Showback到Chargeback双栏财务月结，落地严保prod核心生产零断流的80%/100%/120%三级预算软限流与架构降本ROI度量。

### 六、稳定护航：全栈可观测性与千卡容错自愈研发

> Day-2稳定性工程：逐层构建五维指标监控、全链路通信追踪、硬件故障自动隔离与秒级断点续训引擎

#### 6.1 五维立体监控与全链路性能追踪

- [76 | 智算集群五维监控架构与实践：时序选型、DCGM遥测与RDMA采集](https://johng.cn/ai/infra/five-dimensional-monitoring-tsdb-dcgm-and-rdma-telemetry.md) **[核心重点]**：剖析千卡高基数遥测风暴与传统主机监控盲区，横向对比单机Prometheus、Thanos/Mimir与VictoriaMetrics集群架构及适用场景，梳理主机容器、DCGM 4.10微架构剖析、光模块DOM光衰与RoCE暂停帧、存储I/O及Volcano五维指标体系，基于Ubuntu 26.04落地分片采集实践。
- [77 | 切卡与DRA监控归因实践：MPS、MIG、HAMi与ResourceSlice口径治理](https://johng.cn/ai/infra/gpu-virtualization-and-dra-monitoring-attribution.md) **[核心重点]**：深度拆解Time-Slicing镜像翻倍、CUDA MPS止步守护进程、NVIDIA MIG实例直达与整卡去重、CNCF HAMi vGPUmonitor双路采集及Kubernetes DRA ResourceSlice v1富化五类归因机理，基于Ubuntu 26.04落地最小权限配置与vmalert统一预聚合口径。
- [78 | 智算网络可观测与叶脊拓扑大盘：交换机遥测、CMDB对齐与作业染色](https://johng.cn/ai/infra/ai-fabric-telemetry-and-leaf-spine-topology-dashboard.md) **[核心重点]**：横向对比SNMP、gNMI/OpenConfig（SONiC与gNMIc）及InfiniBand UFM Telemetry三类交换机遥测方案，确立主机网卡与交换机端口四类双向对账判据，并在控制面融合CMDB线缆矩阵、Volcano HyperNode与双端遥测研发按作业染色物理叶脊拓扑诊断大盘。
- [79 | 分布式训练通信追踪与毛刺剖析：NCCL剖析插件与eBPF零侵入诊断](https://johng.cn/ai/infra/distributed-training-nccl-profiler-and-ebpf-jitter-analysis.md)：直击分钟级监控均值掩盖微秒级同步通信毛刺痛点，对比侵入式PyTorch Profiler、NCCL Profiler Plugin与eBPF内核/用户态跨层探针三类架构特点与适用边界，基于Ubuntu 26.04落地非侵入集合通信原语采样及操作系统抢占、网卡重传毛刺联合归因。
- [80 | AI网关与推理链路追踪：OpenTelemetry语义与Token审计](https://johng.cn/ai/infra/ai-gateway-and-inference-opentelemetry-genai-tracing-audit.md) **[核心重点]**：攻克跨AI网关、智能路由器与PD分离推理池的多跳SSE流式延迟黑盒，对比全量采集、头部采样与尾部智能采样架构，遵循OpenTelemetry GenAI语义规范落地W3C跨跳上下文透传、TTFT/ITL细粒度Span拆解及租户级Token不可篡改审计管线。

#### 6.2 硬件故障隔离与训练弹性容错研发

- [81 | GPU与RDMA硬件故障诊断：Xid分级字典、秒级快检与节点守护](https://johng.cn/ai/infra/gpu-xid-rdma-fault-grading-preflight-and-health-agent.md) **[核心重点]**：系统剖析HBM ECC纠错、硬件行重映射与错误遏制机理，梳理警告级与致命屏蔽级Xid字典（含Xid 154恢复状态码）、PCIe掉卡及光模块高误码闪断成因，对比三类节点探测架构并在Ubuntu 26.04落地任务前秒级Preflight硬件快检与节点健康守护Agent。
- [82 | 硬件故障自动隔离与热备顶替：防雪崩熔断、无损驱逐与自检重入池](https://johng.cn/ai/infra/automated-fault-quarantine-hot-standby-and-self-check-loop.md) **[核心重点]**：对比人工工单排障、开源NVSentinel与平台控制面深度协同自愈路线，设计带全局防雪崩熔断阈值的自动化处置状态机，联动平台执行白名单无损Cordon、冻结训练快照、优雅驱逐、热备节点自动顶替以及GPU重置/冷重启加DCGM自检重入池与RMA闭环。
- [83 | 千卡训练亚健康慢节点检测：同步屏障偏离度与带宽矩阵巡检定位](https://johng.cn/ai/infra/straggler-detection-barrier-skew-and-bandwidth-matrix.md)：量化拆解过温降频慢卡、PCIe降速与高误码慢网拖垮千卡同步训练的木桶效应，对比离线压测、侵入式打点与双通道非侵入检测架构，融合CUPTI/NVRx同步屏障等待偏离度分析与二分对拍通信带宽矩阵消元算法，实现亚健康慢节点精准实时定位。
- [84 | 千卡训练弹性容错与秒级续训：TorchFT原位自愈与NVRx异步检查点](https://johng.cn/ai/infra/elastic-fault-tolerance-torchft-and-nvrx-async-checkpoint.md) **[核心重点]**：破解千卡TB级同步写盘停摆与整作业冷重启排队耗时难题，横向对比全量冷重启、PyTorch TorchFT副本组免排队原位自愈及NVIDIA Resiliency Extension（NVRx）进程内热恢复架构，基于Ubuntu 26.04落地显存至锁页内存/本地NVMe再到并行存储的两阶段秒级异步断点续训。
