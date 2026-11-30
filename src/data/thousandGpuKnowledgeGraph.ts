import type {MindMapNode} from '@site/src/components/MindMap';

/**
 * 「千卡集群实战」专栏知识图谱单一数据源：
 * 供首页思维导图（MindMap）与左侧导航菜单（实践重点星标）共同消费。
 */
export const thousandGpuKnowledgeGraph: MindMapNode = {
  id: 'root',
  title: '千卡集群实战',
  summary: '循序渐进的 AI Infra 建设与平台研发全栈图谱',
  children: [
    {
      id: 'c1',
      title: '一、引言：AI演进脉络与千卡基础设施全景',
      summary: '认知起点：先看懂AI技术全貌与资源瓶颈成因，再建立千卡软硬件全局坐标',
      children: [
        {
          id: 's1-1',
          title: '1.1 AI发展态势与算力依赖成因',
          children: [
            {
              id: 'a1-1-1',
              title: '01 | AI技术演进与大模型全链路全景：从判别式小模型、生成式LLM到自主智能体',
              summary: '梳理人工智能从传统机器学习到Scaling Law驱动的大语言模型、多模态推理及AI Agent的发展脉络，用通俗视角串联“数据工程—预训练—后训练对齐—推理服务—智能体应用”核心技术环节与关键术语。',
              href: '/ai/thousand-gpu-cluster/ai-evolution-and-llm-full-lifecycle',
            },
            {
              id: 'a1-1-2',
              title: '02 | 为什么AI演进强依赖底层硬件资源：显存墙、通信墙、存储墙与千卡集群的必然性',
              summary: '通过直观的资源账本推演千亿参数模型为何装不进单卡显存、单机训练为何耗时数年、多机并行与高并发推理又如何撞上通信与I/O瓶颈，阐明上层技术如何一步步倒逼出千卡协同基础设施。',
              href: '/ai/thousand-gpu-cluster/why-ai-depends-on-hardware-walls-and-thousand-gpu-cluster',
            },
          ],
        },
        {
          id: 's1-2',
          title: '1.2 千卡智算基础设施全局蓝图',
          children: [
            {
              id: 'a1-2-1',
              title: '03 | 千卡智算中心硬件资源谱系全景：异构算力节点、四网隔离、分级存储与高密液冷机房',
              summary: '从可扩展单元（SU）模块化建群切入，图文拆解八卡SXM/PCIe/CPU三类异构服务器、四网物理隔离（同轨胖树参数网与IB/RoCEv2选型）、三级温热存储金字塔及冷板式液冷机房（CDU/分集水器）的特点与适用场景。',
              href: '/ai/thousand-gpu-cluster/hardware-architecture-spectrum-compute-network-storage-cooling',
            },
            {
              id: 'a1-2-2',
              title: '04 | 千卡智算中心四层软件平台栈与全栈协同机制：从驱动通信、云原生调度到训推与智能体底座',
              summary: '绘出千卡集群软件全局沙盘，厘清驱动与GPUDirect/NCCL底层通信栈、云原生K8s池化切卡与拓扑混部调度栈、企业级训推一体与AI网关平台栈、智能体安全沙箱与秒级容错自愈栈的架构选型及软硬件端到端协同机制。',
              href: '/ai/thousand-gpu-cluster/software-platform-stack-and-full-stack-synergy',
            },
          ],
        },
      ],
    },
    {
      id: 'c2',
      title: '二、单机基石：算力芯片、主机拓扑与底层通信栈',
      summary: '由单卡到单机八卡：先弄懂芯片与CUDA运行时，再逐层拆解主机拓扑、GPUDirect直通与NCCL通信',
      children: [
        {
          id: 's2-1',
          title: '2.1 智算芯片架构与CUDA运行时',
          children: [
            {
              id: 'a2-1-1',
              title: '05 | 为什么AI计算需要GPU：CPU与GPU架构差异、芯片微架构与Roofline性能模型',
              summary: '从矩阵密集计算特征出发对比CPU低延迟控制流与GPU高吞吐SIMT架构，拆解SM、Tensor Core、HBM显存与精度体系（BF16/FP8），建立基于Roofline模型区分算力受限与访存受限的定界方法。',
              href: '/ai/thousand-gpu-cluster/why-ai-needs-gpu-architecture-and-roofline',
            },
            {
              id: 'a2-1-2',
              title: '06 | 主流智算加速卡谱系与硬件形态选型：GPU/NPU规格对比及SXM与PCIe差异',
              summary: '在理解微架构指标基础上，横向对比主流数据中心GPU与国产NPU核心规格，深入解析OAM/SXM模组与PCIe标卡在互联带宽、供电散热及千卡建群TCO上的工程选型边界。',
              href: '/ai/thousand-gpu-cluster/ai-accelerator-lineage-and-sxm-vs-pcie-selection',
            },
            {
              id: 'a2-1-3',
              title: '07 | GPU驱动与CUDA运行时原理解析：分层调用链、版本兼容与锁页异步机制',
              summary: '剥离手写算子代码细节，厘清PyTorch至nvidia.ko/nvidia-peermem.ko五层调用链、CUDA Driver/Runtime双层API版本兼容契约与SASS/PTX跨代机制，吃透锁页内存（Pinned Memory）与异步CUDA Stream重叠加速原理。',
              href: '/ai/thousand-gpu-cluster/gpu-driver-and-cuda-runtime-principles',
            },
            {
              id: 'a2-1-4',
              title: '08 | 智算节点GPU环境搭建实战：裸机极简驱动基线与容器化CDI透明注入',
              summary: '以Ubuntu 26.04 LTS八卡裸金属服务器为例，落地开源驱动nvidia-open极简基线、双保险版本锁定、Persistence Mode与五信号巡检，并实操NVIDIA Container Toolkit、CDI声明式注入、Docker/containerd锁页内存基线及GPU Operator选型。',
              href: '/ai/thousand-gpu-cluster/gpu-baremetal-baseline-and-container-cdi-practice',
              practice: true,
            },
          ],
        },
        {
          id: 's2-2',
          title: '2.2 八卡主机拓扑、GPUDirect与NCCL',
          children: [
            {
              id: 'a2-2-1',
              title: '09 | 八卡智算服务器内部拓扑详解：SMP/NUMA架构、PCIe树与NVLink/NVSwitch全互联',
              summary: '由单卡扩展至单机八卡，解析双路CPU、内存通道、PCIe Root Complex/Switch树形连接与NVSwitch全互联交换原理，实操lstopo与nvidia-smi topo勘察链路并排查单机NVLink通信失效问题。',
              href: '/ai/thousand-gpu-cluster/eight-gpu-server-internal-topology-numa-pcie-nvswitch',
            },
            {
              id: 'a2-2-2',
              title: '10 | GPUDirect零拷贝通信技术深度解析：P2P卡间直通、RDMA显存直通与GDS存储直通',
              summary: '专门拆解NVIDIA底层零拷贝加速核心，剖析传统路径经由CPU与系统内存多次拷贝的瓶颈，详解GPUDirect P2P、基于nvidia-peermem/DMA-BUF的网卡显存直通及NVMe存储显存直通的运作前提。',
              href: '/ai/thousand-gpu-cluster/gpudirect-zero-copy-p2p-rdma-gds',
            },
            {
              id: 'a2-2-3',
              title: '11 | NCCL集合通信核心原理与调优实战：通信原语、Ring/Tree拓扑建图与通道机制',
              summary: '承接机内互联与GPUDirect能力，深入AllReduce、AllGather、ReduceScatter与AllToAll语义，解析NCCL路径探测建图、并发Channel切分、LL/Simple传输协议及生产环境变量调优模板。',
              href: '/ai/thousand-gpu-cluster/nccl-collective-communication-principles-and-tuning',
              practice: true,
            },
          ],
        },
      ],
    },
    {
      id: 'c3',
      title: '三、规模扩展：千卡高速网络、并行存储与物理交付',
      summary: '跨机互联与Day-1交付：分步攻克RDMA原理选型、千卡无损组网、并行文件系统与机房烤机准入',
      children: [
        {
          id: 's3-1',
          title: '3.1 RDMA通信原理与千卡无损组网',
          children: [
            {
              id: 'a3-1-1',
              title: '12 | RDMA技术架构深度解析：内核旁路、零拷贝与Verbs双通道通信模型',
              summary: '阐明跨机分布式训推为何必须告别传统内核TCP/IP协议栈，细致拆解队列对（QP）、完成队列（CQ）、内存注册锁页（MR）与Doorbell机制，揭示控制面寻址建连与数据面硬件直通的双通道模型。',
              href: '/ai/thousand-gpu-cluster/rdma-architecture-kernel-bypass-zero-copy-verbs',
            },
            {
              id: 'a3-1-2',
              title: '13 | RDMA网络技术路线对比与硬件实操：InfiniBand对比RoCEv2及OFED拓扑管理',
              summary: '系统对比原生IB信用流控与无损以太网RoCEv2的协议栈差异、转发延迟与建网成本，实操DOCA/MLNX_OFED驱动工具链、网卡固件对齐、链路状态巡检与perftest线速基准压测。',
              href: '/ai/thousand-gpu-cluster/infiniband-vs-rocev2-and-ofed-topology-practice',
              practice: true,
            },
            {
              id: 'a3-1-3',
              title: '14 | 千卡智算集群网络架构设计：四网物理隔离、Spine-Leaf胖树与Rail轨道优化组网',
              summary: '从单点网卡迈向千卡全局组网规划，设计参数计算网、存储网、业务网与带外管理网四平面隔离架构，推导Clos胖树无阻塞收敛比，落地八网卡对位八GPU同轨接入Leaf交换机的组网方案。',
              href: '/ai/thousand-gpu-cluster/four-plane-isolation-fat-tree-and-rail-optimized-network',
            },
            {
              id: 'a3-1-4',
              title: '15 | 千卡无损参数网络调优与运维实战：RoCEv2拥塞控制（PFC/ECN/DCQCN）与IB子网管理',
              summary: '解决千卡同步集合通信引发的Incast多打一拥塞与ECMP哈希极化难题，深入交换机Buffer水线测算、PFC死锁检测防护、动态路由均衡及IB子网管理器（UFM/OpenSM）、PKey隔离与SHARP加速。',
              href: '/ai/thousand-gpu-cluster/lossless-network-tuning-rocev2-dcqcn-and-ib-subnet-management',
              practice: true,
            },
          ],
        },
        {
          id: 's3-2',
          title: '3.2 高性能并行存储与分级缓存',
          children: [
            {
              id: 'a3-2-1',
              title: '16 | AI训推全阶段存储I/O特征画像与并行文件系统选型指南',
              summary: '量化剖析数据集海量小文件随机读、预训练高吞吐流式读、千卡百GB级Checkpoint突发并发写及推理权重秒级分发四类I/O负载特征，横向评估Lustre、GPFS、CephFS及新一代并行文件系统选型策略。',
              href: '',
            },
            {
              id: 'a3-2-2',
              title: '17 | 新一代RDMA原生并行文件系统架构详解与调优实践（以3FS/MeshFS为例）',
              summary: '深入面向AI负载设计的现代并行文件系统内部机制，拆解元数据与数据服务解耦、CRAQ链式复制、全链路RDMA零拷贝传输、GDS存储直通与NVMe条带化并发读写调优方法。',
              href: '',
            },
            {
              id: 'a3-2-3',
              title: '18 | 计算侧分级存储与分布式数据缓存加速：节点本地NVMe池化与远端存储协同',
              summary: '充分盘活八卡服务器自带的多块高速本地NVMe SSD，构建计算亲和的分布式数据缓存层，消除跨网重复拉取远端对象存储热数据集与百GB模型权重的I/O等待开销。',
              href: '',
            },
          ],
        },
        {
          id: 's3-3',
          title: '3.3 机房工程落地与裸金属准入验收',
          children: [
            {
              id: 'a3-3-1',
              title: '19 | 千卡高密智算机房规划与裸金属批量自动化交付：配电液冷、光缆布线与装机基线',
              summary: '将算网存方案落入物理机房，规划单柜40kW+供电冗余、风液混合散热与数百根高速光缆走线约束，搭建BMC/PXE/Ansible无人值守装机流水线并固化IOMMU/ACS关闭等OS内核基线。',
              href: '',
              practice: true,
            },
            {
              id: 'a3-3-2',
              title: '20 | 千卡裸金属集群准入验收SOP：DCGM Diagnostics硬件烤机与NCCL二分带宽矩阵压测',
              summary: '守住物理集群交付质量底线，通过DCGM四级满载压力烤机、单机八卡与跨机全对全NCCL集合通信带宽矩阵测试及存储并发压测，提前筛除隐性亚健康GPU与降速光模块。',
              href: '',
              practice: true,
            },
          ],
        },
      ],
    },
    {
      id: 'c4',
      title: '四、云原生化：智算集群搭建、虚拟化与算力调度',
      summary: '资源池化与智能编排：在物理千卡之上完成K8s规模化纳管、容器RDMA破壁、细粒度分卡与拓扑混部调度',
      children: [
        {
          id: 's4-1',
          title: '4.1 云原生集群底座与超大镜像加速',
          children: [
            {
              id: 'a4-1-1',
              title: '21 | 云原生千卡Kubernetes集群搭建：大规模控制面调优、NFD与GPU/Network Operator自运维',
              summary: '阐明为何从裸机静态独占走向云原生池化，落地高可用千节点K8s/etcd性能调优，并结合Containerd/CDI、NFD/GFD节点特征发现与官方Operator体系实现全集群驱动与设备插件声明式自运维。',
              href: '',
              practice: true,
            },
            {
              id: 'a4-1-2',
              title: '22 | 云原生大模型容器镜像对比与分发加速：OCI对比Apptainer SIF、Dragonfly P2P与懒加载',
              summary: '对比传统超算SIF镜像与云原生OCI镜像机制，搭建Harbor高可用仓库与Dragonfly P2P树状分发网络，结合块级按需懒加载消除千卡并发拉取数十GB镜像的冷启动瓶颈。',
              href: '',
            },
          ],
        },
        {
          id: 's4-2',
          title: '4.2 云原生高性能多平面容器网络',
          children: [
            {
              id: 'a4-2-1',
              title: '23 | 云原生K8s智算集群CNI组件选型与Multus多网卡双平面架构设计',
              summary: '剖析默认容器Overlay网络对训练吞吐的制约，横向评估主流CNI插件能力，基于Multus设计Pod默认业务控制网与高性能RDMA参数网严格分离的双栈网络架构。',
              href: '',
            },
            {
              id: 'a4-2-2',
              title: '24 | 云原生集群下Pod间RDMA零损耗通信落地指南：从四道隔离高墙到IB与RoCE全方案实践',
              summary: '逐层击破网络命名空间、字符设备挂载、锁页内存配额与跨界驱动四道容器隔离墙，详解SR-IOV、Macvlan/IPVLAN、IPoIB与Host-Device四大架构落地及GID/PKey映射调优，杜绝静默退化回TCP。',
              href: '',
              practice: true,
            },
          ],
        },
        {
          id: 's4-3',
          title: '4.3 GPU虚拟化切分与动态资源分配',
          children: [
            {
              id: 'a4-3-1',
              title: '25 | GPU虚拟化与共享方案对比及官方切卡实践：Time-Slicing、MPS并发与MIG物理拆卡',
              summary: '面向开发调试与小模型推理的细粒度分卡诉求，建立虚拟化技术选型坐标系，手把手落地NVIDIA时间片轮转、MPS上下文合并与MIG硬件物理拆卡操作，并排查MIG节点Pod偶发阻塞故障。',
              href: '',
              practice: true,
            },
            {
              id: 'a4-3-2',
              title: '26 | API拦截型vGPU（HAMi）核心原理与Kubernetes DRA下一代异构资源分配实践',
              summary: '深入用户态CUDA Driver API劫持实现MB级显存硬限额与SM算力百分比切分的源码机理及Volcano协同调度；进一步演进至K8s动态资源分配（DRA）标准以支撑复杂异构拓扑动态编排。',
              href: '',
              practice: true,
            },
          ],
        },
        {
          id: 's4-4',
          title: '4.4 大规模批调度、拓扑感知与潮汐混部',
          children: [
            {
              id: 'a4-4-1',
              title: '27 | AI基础架构调度痛点剖析与底层调度器选型：Slurm对比云原生Kubernetes生态',
              summary: '从批量就绪死锁、资源碎片化、多租隔离与弹性借用等真实业务痛点出发，深度对比超算Slurm与Kubernetes批调度栈在高网训练场景下的架构差异与大规模生产演进路径。',
              href: '',
            },
            {
              id: 'a4-4-2',
              title: '28 | Volcano批调度核心架构与生产定制：Actions/Plugins机制、层级队列、Gang与跨队列抢占',
              summary: '拆解Volcano五大调度动作与插件协同流程，落地层级队列、DRF公平共享、Gang成组防死锁、智算卡Quota管控及跨队列闲置资源借用与抢占驱逐（Preempt/Reclaim）工程方案。',
              href: '',
              practice: true,
            },
            {
              id: 'a4-4-3',
              title: '29 | 全栈拓扑感知调度递进实践：从单机CPU/NUMA亲和到跨机交换机网络拓扑感知调度',
              summary: '按“先机内、后机间”两步走：先通过Kubelet配置单机CPU、NUMA与GPU/NIC同域亲和，再基于Volcano网络拓扑感知调度将分布式作业聚拢于最少NVSwitch域与Leaf交换机跳数内。',
              href: '',
              practice: true,
            },
            {
              id: 'a4-4-4',
              title: '30 | 在线推理与离线训练潮汐混部治理：亲和污点设计、在线优雅缩容控制与碎片整理',
              summary: '利用在线推理昼夜波峰波谷潮汐特征，设计高低优先级污点容忍、在线服务安全缩容保护逻辑、紧密装箱（Binpack）与空闲碎片卡重调度机制，最大化千卡全天综合利用率。',
              href: '',
            },
          ],
        },
      ],
    },
    {
      id: 'c5',
      title: '五、平台研发：训推一体平台架构设计与工程实现',
      summary: '软件工程枢纽：连接底层K8s集群与上层算法应用，从0到1拆解并编码研发企业级训推一体各核心子系统',
      children: [
        {
          id: 's5-1',
          title: '5.1 平台底层贯通与多集群控制面研发',
          children: [
            {
              id: 'a5-1-1',
              title: '31 | LLMOps全景与云原生平台底层运行原理：一次分布式任务从提交、资源挂载到进程建连全链路',
              summary: '在动手研发平台前先彻底打通任督二脉——追踪一个平台任务如何转化为K8s对象、节点如何隔离限制容器并注入GPU/RDMA/并行存储，以及多机分布式进程如何完成主从寻址握手与集合通信。',
              href: '',
            },
            {
              id: 'a5-1-2',
              title: '32 | 企业级训推一体平台顶层架构与控制面研发：多集群联邦纳管、多租RBAC与配额双向同步',
              summary: '设计“统一业务控制面 + 多K8s智算集群数据面”解耦架构与微服务领域模型，编码实现租户项目空间权限体系，研发平台配额账本与底层Namespace Quota、Volcano队列权重的双向同步引擎。',
              href: '',
            },
            {
              id: 'a5-1-3',
              title: '33 | 高并发Kubernetes状态同步与自研Operator引擎研发：SharedInformer缓存与防雪崩实践',
              summary: '攻克控制面对接千节点集群的核心研发难点，基于client-go与Kubebuilder研发多集群Informer本地缓存、幂等Reconcile调谐状态机、海量Pod/Job事件防抖聚合与令牌桶限流保护。',
              href: '',
              practice: true,
            },
          ],
        },
        {
          id: 's5-2',
          title: '5.2 统一资产中心与在线开发平台研发',
          children: [
            {
              id: 'a5-2-1',
              title: '34 | 平台统一数据与模型制品库研发：并行存储CSI自动编排、分片秒传与容器在线固化镜像',
              summary: '研发对象存储与并行文件系统CSI PVC透明编排绑定服务，落地百GB模型权重分片断点续传、版本血缘管理，以及开发环境一键Commit异步构建推送镜像仓库流水线。',
              href: '',
            },
            {
              id: 'a5-2-2',
              title: '35 | 多租户交互式开发工作台建设与研发：JupyterHub体系、WebIDE动态代理与容器SSH网关',
              summary: '整合JupyterHub多租户能力，编码研发云端开发实例CRD控制器、基于七层反向代理的JupyterLab/VSCode Web动态路由鉴权、基于四层网关的多租户SSH端口复用转发及GPU闲置自动休眠回收器。',
              href: '',
            },
          ],
        },
        {
          id: 's5-3',
          title: '5.3 分布式训练平台与模型流水线研发',
          children: [
            {
              id: 'a5-3-1',
              title: '36 | 大模型显存算力定量测算与多维并行策略（5D并行）向物理拓扑的映射规范',
              summary: '从AI Infra视角推导参数、梯度、优化器与激活显存及通信开销公式并研发为平台提单选卡推荐服务，明确DP/ZeRO、TP、PP、SP与EP专家并行向机内NVLink与跨机RDMA映射的平台校验准则。',
              href: '',
            },
            {
              id: 'a5-3-2',
              title: '37 | 云原生分布式训练组件实践与作业引擎研发：Kubeflow Trainer、KubeRay与统一任务服务',
              summary: '深入Kubeflow Trainer与KubeRay在多机并行训练、数据处理及RLHF后训练异构编排中的机制，研发多框架统一提单适配层、通信环境变量自动注入Webhook、容器WebShell、流式日志与W&B实验跟踪集成。',
              href: '',
              practice: true,
            },
            {
              id: 'a5-3-3',
              title: '38 | 端到端模型自动化生产流水线（Pipeline）研发：串联语料清洗、训练后训练与评测准入',
              summary: '基于云原生DAG工作流引擎编码研发可视化模型生产流水线，自动编排分布式语料处理、微调与对齐训练作业调度、自动化基准评测打分门禁及达标模型一键注册入库。',
              href: '',
            },
          ],
        },
        {
          id: 's5-4',
          title: '5.4 分布式推理平台、AI网关与FinOps研发',
          children: [
            {
              id: 'a5-4-1',
              title: '39 | 现代大模型推理引擎核心原理与生产调优：Continuous Batching、PagedAttention与量化加速',
              summary: '剖析Prefill计算密集与Decode访存密集双阶段特征，掌握vLLM/SGLang/TRT-LLM连续批处理、分页KV Cache管理、FP8/INT4量化与投机采样机制，构建平台标准化高性能推理镜像矩阵。',
              href: '',
              practice: true,
            },
            {
              id: 'a5-4-2',
              title: '40 | 分离式与多机分布式推理系统研发：PD分离架构、跨机编排（Dynamo/Kthena）与弹性伸缩',
              summary: '由单机推理演进至超大规模分布式推理，详解Prefill与Decode物理分离及RDMA极速传输KV Cache机制，研发多机多卡推理编排控制器及基于并发队列深度与缓存水位的毫秒级Autoscaler。',
              href: '',
            },
            {
              id: 'a5-4-3',
              title: '41 | 企业级AI网关与智能路由研发实战：流式计费代理、KVCache感知亲和路由与混合模型语义路由',
              summary: '从零编码研发高并发SSE流式AI网关（多租API Key鉴权流控、实时Token精准扣费、灰度发布），落地会话保持与全局Prefix缓存命中率感知路由，并集成Semantic Router按查询复杂度动态分流大小模型。',
              href: '',
              practice: true,
            },
            {
              id: 'a5-4-4',
              title: '42 | 大模型API服务评测压测指南与智算FinOps成本账单运营系统研发',
              summary: '建立TTFT、TPOT、ITL与Goodput标准化压测方法与平台内嵌压测中心，配套研发多维度GPU卡时计量账单、低利用率僵尸作业治理报表与单百万Token推理成本核算系统。',
              href: '',
            },
          ],
        },
      ],
    },
    {
      id: 'c6',
      title: '六、稳定护航：全栈可观测性与千卡容错自愈研发',
      summary: 'Day-2稳定性工程：逐层构建五维指标监控、全链路通信追踪、硬件故障自动隔离与秒级断点续训引擎',
      children: [
        {
          id: 's6-1',
          title: '6.1 五维立体监控与全链路性能追踪',
          children: [
            {
              id: 'a6-1-1',
              title: '43 | 智算集群五维立体监控体系建设：基础资源、DCGM GPU遥测、RDMA网络与调度拓扑大盘',
              summary: '整合Node/cAdvisor基础监控、DCGM Exporter GPU精细指标（SM活跃度/温度功耗/ECC）、光模块光衰、RoCE暂停帧与Volcano指标，在平台侧研发物理交换机拓扑与训练作业叠加诊断大盘。',
              href: '',
              practice: true,
            },
            {
              id: 'a6-1-2',
              title: '44 | 分布式训推与AI网关全链路追踪实践：eBPF/NCCL通信毛刺剖析与OpenTelemetry调用审计',
              summary: '深入请求与通信耗时黑盒，利用eBPF与NCCL剖析工具非侵入捕获跨机集合通信阻塞毛刺，并在AI网关与推理服务层落地OpenTelemetry GenAI语义追踪与租户级Token审计。',
              href: '',
            },
          ],
        },
        {
          id: 's6-2',
          title: '6.2 硬件故障隔离与训练弹性容错研发',
          children: [
            {
              id: 'a6-2-1',
              title: '45 | NVIDIA GPU Xid与RDMA硬件故障全景排障及平台自动化隔离顶替闭环研发',
              summary: '系统拆解生产高频Xid错误码、ECC双比特错误、掉卡与光模块闪断成因及处置建议，研发节点健康守护Agent联动平台自动执行Cordon打污点、优雅驱逐、热备替换与自检重入池。',
              href: '',
              practice: true,
            },
            {
              id: 'a6-2-2',
              title: '46 | 千卡训练高可用容错攻坚：慢节点（Straggler）在线检测与基于NVRx的秒级异步Checkpoint续训',
              summary: '攻克拖垮整群的亚健康慢卡/慢网“木桶效应”，研发基于同步屏障等待偏离度的慢节点实时检测服务，并结合NVIDIA Resiliency Extension与多级内存异步快照实现剔除坏节点后的秒级无感续训。',
              href: '',
            },
          ],
        },
      ],
    },
    {
      id: 'c7',
      title: '七、智能体底座：Agent基础设施研发与工程应用',
      summary: '智能体基础设施层：在训推网关与K8s底座之上分层研发企业级Agent能力中台、安全沙箱与行业工程应用',
      children: [
        {
          id: 's7-1',
          title: '7.1 智能体架构、上下文与能力中台研发',
          children: [
            {
              id: 'a7-1-1',
              title: '47 | 从大模型到自主AI Agent：核心认知机制、八大主流编排架构选型与Prefix友好型上下文工程',
              summary: '厘清纯LLM调用、确定性Workflow与自主Agent三阶边界，拆解ReAct、规划执行、路由技能、黑板与状态图等八大主流架构，并结合多轮循环特征设计对齐底层网关Prefix Caching的上下文与记忆机制。',
              href: '',
            },
            {
              id: 'a7-1-2',
              title: '48 | 企业级Agent公共能力中台研发：统一MCP工具托管网关、渐进式Skills中心与高吞吐RAG引擎',
              summary: '标准化连接外部工具与企业私域数据，编码研发具备细粒度鉴权审计的MCP工具网关与渐进式披露Skills仓库，并依托自建训推平台部署文档解析、Embedding/Rerank推理池与混合向量检索底座。',
              href: '',
              practice: true,
            },
          ],
        },
        {
          id: 's7-2',
          title: '7.2 云原生安全沙箱与可靠性工程平台',
          children: [
            {
              id: 'a7-2-1',
              title: '49 | 云原生AI Agent安全沙箱基础设施：主流运行时解析与万级并发微虚机快照池研发',
              summary: '针对Agent动态执行不可信代码与操控终端浏览器的逃逸风险，剖析OpenShell、Daytona与OpenSandbox架构设计，基于K8s与Kata/Firecracker研发毫秒级快照克隆唤醒与出口管控的沙箱调度平台。',
              href: '',
              practice: true,
            },
            {
              id: 'a7-2-2',
              title: '50 | 有状态长周期Agent运行时与可靠性工程落地：规范驱动开发（SDD）、Harness护栏与评测门禁',
              summary: '研发支持跨小时级异步断点恢复与人工审批拦截（HITL）的智能体宿主引擎，并将SDD规范驱动与Harness Engineering可靠性六大支柱工程化为轨迹录制回放与线上发布评测门禁平台。',
              href: '',
            },
          ],
        },
        {
          id: 's7-3',
          title: '7.3 智能体赋能基础设施运维（AIOps）',
          children: [
            {
              id: 'a7-3-1',
              title: '51 | 千卡智算集群AIOps运维智能体研发：告警智能降噪、根因推演与自动化诊断编排',
              summary: '基于智能体平台的RAG引擎、MCP工具网关与受控安全沙箱，对接集群全栈监控遥测与硬件故障处置规范，研发支持7×24小时告警智能降噪、跨层根因推演与自动化诊断修复编排的运维智能体。',
              href: '',
            },
          ],
        },
      ],
    },
  ],
};

function normalizeHref(href: string): string {
  const trimmed = href.trim();
  if (!trimmed) {
    return '';
  }
  return trimmed.length > 1 && trimmed.endsWith('/')
    ? trimmed.slice(0, -1)
    : trimmed;
}

function collectPracticeHrefs(
  node: MindMapNode,
  acc = new Set<string>(),
): Set<string> {
  if (!node.children || node.children.length === 0) {
    if (node.practice && node.href) {
      const normalized = normalizeHref(node.href);
      if (normalized) {
        acc.add(normalized);
      }
    }
    return acc;
  }
  for (const child of node.children) {
    collectPracticeHrefs(child, acc);
  }
  return acc;
}

/** 已发布且标记为「实践重点」的文章路径集合 */
export const thousandGpuPracticeHrefs: ReadonlySet<string> =
  collectPracticeHrefs(thousandGpuKnowledgeGraph);

/** 判断指定侧边栏链接是否属于千卡集群实战专栏的实践重点文章 */
export function isThousandGpuPracticeHref(href?: string): boolean {
  if (!href) {
    return false;
  }
  return thousandGpuPracticeHrefs.has(normalizeHref(href));
}
