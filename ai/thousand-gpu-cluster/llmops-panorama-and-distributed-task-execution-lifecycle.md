---
title: "37 | LLMOps全景与云原生平台底层运行原理：一次分布式任务从提交、资源挂载到进程建连全链路"
url: "https://johng.cn/ai/thousand-gpu-cluster/llmops-panorama-and-distributed-task-execution-lifecycle"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/llmops-panorama-and-distributed-task-execution-lifecycle.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台研发：训推一体平台架构设计与工程实现 / 5.1 平台全局架构与控制面底座设计"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-04"
description: "平台研发若将底层集群视为黑盒直接拼凑接口，极易在资源形状失配、训推存储挂载混淆与多机寻址死锁前束手无策。系统梳理LLMOps物料闭环与平台建设架构选型，追踪分布式任务从成组排队、资源注入到两阶段进程通信全链路。"
keywords: ["千卡集群实战", "LLMOps全景", "训推一体平台", "分布式任务运行原理", "大仓模块化架构", "Volcano成组调度", "资源形状契约", "容器Namespace与cgroup", "CDI设备注入", "Multus多网卡RDMA", "高速共享网盘", "无状态推理服务", "UID与GID权限对齐", "共享内存shm", "Rendezvous主从寻址", "NCCL集合通信"]
---

# 37 | LLMOps全景与云原生平台底层运行原理：一次分布式任务从提交、资源挂载到进程建连全链路

## LLMOps物料流转与平台选型

![LLMOps全景与云原生分布式任务运行全链路：串联四大核心物料闭环与三大平台建设架构选型，自顶向下贯通平台转译排队、节点四维硬件注入及Rendezvous握手与NCCL直连两阶段通信](https://johng.cn/assets/images/image-4c5b2d561adbaca12adf5f192bdea91b.webp)

在完成了千卡`Kubernetes`集群底座、多平面`RDMA`容器网络、`vGPU`切分以及`Volcano`拓扑与潮汐混部调度的建设后，底层算力池已全面就绪。但在企业真实生产研发中，平台工程团队切忌一上来就盲目堆砌前端表单与常规`CRUD`业务接口——若未能先厘清大模型工程体系（`LLMOps`）的物料流转规律与训推运行边界，也没有看透一次分布式任务在云原生底座内部的完整生命轨迹，设计出来的平台往往只是一层脆弱的`YAML`拼接壳，一遇上多机卡死、权限报错或通信退化便沦为排障黑盒。

### 从传统MLOps到大模型LLMOps

传统中小模型时代的机器学习工程（`MLOps`）主要围绕单机单卡实验、结构化特征库（`Feature Store`）与百`MB`级轻量权重展开；而进入百亿至千亿参数大模型时代，**`LLMOps`（大语言与多模态模型运营工程）的核心矛盾彻底转向了对“超大规模异构物料流转”、“强耦合多机协同训练”与“高弹性无状态在线推理”的工程化治理**。

在企业级训推一体平台内部，一切研发与上线活动本质上都围绕**数据、镜像、代码、模型权重**四大核心物料形成闭环流转，且**训练态与推理态在存储挂载边界上存在本质分野**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 480, "nodeSpacing": 18, "rankSpacing": 50, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Assets ["<span style='white-space:nowrap'><b>① 四大核心输入物料底座</b>（统一不可变制品与血缘管理）</span>"]
        direction LR
        A1["<b>语料与数据集引用</b><br/>TB~PB 级就绪语料快照<br/>XEOS 对象存储 + MeshFS 共享网盘"]
        A2["<b>容器运行环境镜像</b><br/>数十 GB 级训推运行时<br/>Harbor 锁定不可变摘要"]
        A3["<b>算法代码与配置集</b><br/>分布式训练脚本与超参<br/>Git 仓库 / 个人工作区"]
        A4["<b>基座与产出模型权重</b><br/>百 GB 级 Safetensors<br/>统一模型制品库与血缘"]
        A1 ~~~ A2 ~~~ A3 ~~~ A4
    end

    subgraph DevTrain ["<span style='white-space:nowrap'><b>② 交互开发与分布式训练闭环</b>（挂载高速共享网盘）</span>"]
        direction LR
        T1["<b>交互式开发工作台</b><br/>默认 0-GPU 或按需申卡调试<br/>共享网盘统一逻辑路径"] --> T2["<b>大规模分布式预训练与后训练</b><br/>多机整卡独占 · Gang 成组调度<br/>RDMA 集合通信与共享盘断点"] --> T3["<b>质量核验与模型产物交接</b><br/>校验外部基准评测证据<br/>登记完整性清单与来源摘要"]
    end

    subgraph Serve ["<span style='white-space:nowrap'><b>③ 分布式推理与线上治理闭环</b>（无共享网盘无状态服务）</span>"]
        direction LR
        S1["<b>高弹性无状态在线推理池</b><br/>不挂载共享网盘 · 按需拉取权重<br/>单机多卡 / 跨机 PD 分离伸缩"] --> S2["<b>企业级 AI 网关与成本归因</b><br/>流式鉴权计费 · 前缀亲和路由<br/>多维卡时与 Token 成本核算"] --> S3["<b>线上反馈脱敏回流闭环</b><br/>线上真实样本脱敏归档<br/>交由上游数据工程清洗反哺语料"]
    end

    Assets ==>|"<span style='white-space:nowrap'>按训推存储边界供给就绪物料与不可变镜像</span>"| DevTrain
    DevTrain ==>|"<span style='white-space:nowrap'>发布不可变模型制品（@sha256 摘要定稿）</span>"| Serve

    classDef c1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class A1,A2,A3,A4 c1;
    class T1,T2,T3 c2;
    class S1,S2,S3 c3;

    style Assets fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style DevTrain fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
    style Serve fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

对比传统`MLOps`，千卡级`LLMOps`平台在工程底座上呈现出四项决定性的架构差异：

| 核心对比维度 | 传统小模型`MLOps`平台 | 千卡级大模型`LLMOps`训推一体平台 |
| :--- | :--- | :--- |
| **物料体积量级** | 数据集数`GB`、模型权重数十`MB`、镜像`2 GB`以内 | 语料达`TB ~ PB`级、单次`Checkpoint`与权重达**数百`GB`**、容器镜像常达**数十`GB`** |
| <span style={{whiteSpace: 'nowrap'}}><strong>计算与通信形态</strong></span> | 单机`CPU`或单卡独立训练，无跨机微秒级同步诉求 | **数十至上千卡强同步集合通信**，重度依赖机内高速互联与跨机无损`RDMA`同轨直通 |
| **存储与状态边界** | 训推均用简单本地盘或对象存储下载即可满足 | **训练场景挂载高速共享网盘**协同读写断点；**在线推理全系无状态服务、无共享网盘挂载** |
| **在线服务特征** | 短连接无状态`HTTP`预测请求，毫秒级固定响应 | **长连接`SSE`流式吐词**，`Prefill / Decode`算力访存分化显著，强依赖`KV Cache`亲和路由 |

### 训推平台三大建设路线对比

面对如此庞大的功能版图，企业在启动训推一体平台建设时，究竟应当直接部署一套开源机器学习全家桶、让算法团队直接用原生命令行，还是走自研控制面与云原生底座分层组装路线？工业界目前主要演化出以下**三种典型平台建设架构**。

#### 开源全栈套件直装架构

以社区知名度较高的**`Kubeflow`**（以及`ClearML`、`Polyaxon`、`Cube Studio`等）为代表，提供从在线`Notebooks`、分布式训练、超参搜索（`Katib`）、工作流（`Pipelines`）到模型服务（`KServe`）的一体化开源套件。

![以Kubeflow为代表的开源全栈机器学习平台架构：串联Spark数据预处理、Notebooks交互开发、Kubeflow Trainer分布式训练微调、Katib超参优化、Model Registry模型仓库与KServe推理服务](https://johng.cn/assets/images/image-fd7854b2a7145ac42b187ebefd37e4a3.webp)

- **架构特点**：功能概念开箱即有；但整套系统强耦合大量外围重量级依赖（如`Kubeflow`深度绑定`Istio`服务网格与`Dex`认证，单层`Profile`命名空间难以贴合企业“多部门/虚拟团队—多队列—多集群”复杂治理诉求），对多轨`RDMA`注解、共享盘身份对齐及细粒度队列配额的二次改造牵一发而动全身。
- **适用场景**：**缺乏专职平台研发投入、集群规模较小且仅需单集群标准化环境快速验证的科研团队**。

#### 云原生组件拼装与GitOps自助架构

不在上层编写统一管理控制台与后端控制面服务，仅在`Kubernetes`集群内部署好`Volcano`、训练`Operator`与监控面板，算法工程师直接通过受控终端利用`Helm Chart`模板、`kubectl`命令行或`GitOps`仓库提交任务。

- **架构特点**：零上层业务平台研发负担，白盒透明度高；代价是将底层数百行`Pod`容器规格、`Multus`网卡声明、存储路径与通信环境变量复杂度原原本本暴露给算法人员，且缺失跨集群统一配额账本、提交前预检与细粒度成本审计。
- **适用场景**：**全员兼具深厚系统工程功底的十余人极客预训练小团队，或平台建设早期的内部种子验证阶段**。

#### 大仓模块化自研控制面加云原生底座引擎架构

采用**“上层大仓模块化自研企业级业务控制面 + 下层按需选配`CNCF / Kubeflow`精品底座引擎”**的解耦组装范式——摒弃重型开源全家桶臃肿的外壳与网格包袱，在下层精选成熟稳固的云原生调度与运行时算子（如`Volcano v1.15+`批调度器、`Kubeflow Trainer`、`KubeRay`、`Kthena v1.1.0`无状态推理编排引擎），在上层使用`React 19`与`Go 1.24+`技术栈在**统一大仓（`Monorepo`）**内模块化研发贴合企业治理诉求的统一系统门户、`CLI / Agent Skill`一等操作面与核心业务模块。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 18, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph SelfBuilt ["<span style='white-space:nowrap'><b>上层：统一大仓（Monorepo）自研控制面</b>（Web 控制台 + CLI / Skill 操作面）</span>"]
        direction LR
        U1["<b>多集群权限与配额模块</b><br/>企业目录对接与队列同步"]
        U2["<b>统一资产与配置模块</b><br/>双轨制品供给与镜像管理"]
        U3["<b>交互开发与分布式训练模块</b><br/>规格预检、模板转译与观测"]
        U4["<b>无状态推理与 AI 网关模块</b><br/>弹性路由与卡时成本核算"]
        U1 ~~~ U2 ~~~ U3 ~~~ U4
    end

    subgraph OpenOperators ["<span style='white-space:nowrap'><b>下层：精选云原生开源算子引擎</b>（复用成熟底层调度与进程编排）</span>"]
        direction LR
        O1["<b>批调度与队列</b><br/>Volcano v1.15+"]
        O2["<b>同步分布式训练</b><br/>Kubeflow Trainer"]
        O3["<b>异构后训练编排</b><br/>KubeRay"]
        O4["<b>分布式推理编排</b><br/>Kthena + vLLM / SGLang"]
        O1 ~~~ O2 ~~~ O3 ~~~ O4
    end

    SelfBuilt ==>|"<span style='white-space:nowrap'>Server-Side Apply 声明式下发 + 裁剪版 SharedInformer 状态汇聚</span>"| OpenOperators

    classDef top fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef bot fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class U1,U2,U3,U4 top;
    class O1,O2,O3,O4 bot;

    style SelfBuilt fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style OpenOperators fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

- **架构特点**：既避免了从零重写底层分布式调度器的风险，又保持了极短调用链与完全自主的演进掌控力；统一大仓内聚合前后端全量模块、`CLI`与自动化测试，使`AI Coding Agent`能够自闭环高效完成平台特性设计、研发、测试与部署。
- **适用场景**：**百机千卡及以上规模、服务多个研发团队、需同时承载交互式开发、大规模分布式训练与`7×24`小时无状态在线推理的企业级主力智算平台（本章设计均基于此路线展开）**。

| 评估维度 | 开源全栈套件直装（如`Kubeflow`） | 云原生组件 + `GitOps`自助 | **大仓自研控制面 + 云原生算子分层架构** |
| :---: | :--- | :--- | :--- |
| **初期落地门槛** | 中高（外围`Istio`等依赖链繁琐） | **极低**（装好算子即可用脚本提单） | 中等（依托大仓与`AI Agent`自闭环可显著提效） |
| **人机协同易用性** | 中等（通用原生界面偏工程化） | 低（需手写容器、挂载与网络细节） | **极高**（统一`Web`门户与`CLI/Skill`共享校验契约） |
| **多集群与千卡适配** | 弱（单集群基因重，深度定制难） | 依赖人工切换上下文与手工维护模板 | **极强**（原生支持多集群纳管与底层拓扑透明注入） |
| **核心适用场景** | **小规模单集群标准环境体验** | **极客型纯预训练精英小团队** | **企业级多租户千卡训推一体生产平台** |

:::info 延伸阅读
若需进一步查阅主流开源训练平台的功能矩阵与项目优劣势调研，可参考站内专题文档[开发训练平台概述](https://johng.cn/ai/hpc-development-training-platform)与[模型开发训练开源项目对比分析](https://johng.cn/ai/ml-platform-opensource-projects)。
:::

## 任务转译与成组排队机制

选定分层架构后，我们需要自顶向下看清一次分布式任务在云原生底座内的完整生命轨迹。由于常规中小尺寸模型在线推理多运行于单节点单`Pod`内（不涉及跨机成组排队与`RDMA`握手），而**多机分布式训练一次性覆盖了成组调度、共享网盘挂载、双链路硬件注入与跨容器集合通信的全套底层环节**，下文将**以一个典型的`4`节点 × `8`张`GPU`（共`32`卡）分布式训练任务为主线举例**拆解全链路机制，并在存储挂载、进程建连与编排样板等关键节点同步对照在线推理的差异设计。

### 业务规格向声明式对象映射

在平台提交界面或`CLI`配置文件中，算法工程师填写的仅是一组业务语义清晰的高层规格参数；而平台控制面训练模块的核心职责，就是执行权限、队列准入与路径预检，并将高层业务意图结合集群底层配置，**无损转译为`Kubernetes`可声明式调谐的工作负载对象（如`Volcano Job`或`TrainJob`）**：

| 平台业务字段 | 用户输入示例 | 平台后端模块自动转译与注入的底层`Kubernetes`声明 |
| :--- | :--- | :--- |
| **运行环境镜像** | 选择预置或自定义训练镜像 | 解析并记录不可变镜像摘要`harbor.ai.internal/base/pytorch@sha256:...`防止可变标签漂移 |
| **实例规模规格** | `4`台八卡整机（共`32`卡） | 生成`replicas: 4`、`minAvailable: 4`，容器声明`nvidia.com/gpu: "8"`与配套`CPU`、内存请求 |
| **高速通信网络** | 启用跨机`RDMA`高速互联 | 自动附加`k8s.v1.cni.cncf.io/networks`多轨`Multus`注解，或注入`RDMA`网卡扩展设备资源 |
| <span style={{whiteSpace: 'nowrap'}}><strong>高速共享网盘挂载</strong></span> | 关联就绪数据引用与个人工作区 | 统一挂载高速共享网盘路径（如个人目录与公共共享目录），并自动注入大容量内存型`/dev/shm` |
| **归属团队队列** | 提交至授权业务队列`llm-pretrain` | 指定受控`Namespace`、注入`scheduling.volcano.sh/queue-name`及用户真实数字`POSIX UID/GID` |

平台控制面向`Kubernetes APIServer`下发工作负载对象后，依托**期望状态对账（`Reconciliation`）机制**接力推进：控制器创建`4`个待调度`Pod`并关联`PodGroup`；`Volcano`调度器在调度周期内凑齐整组资源后原子绑定节点；目标节点`Kubelet`监听到绑定事件后拉起沙箱并持续回报运行状态。

### 资源形状契约与四阶段流转

从任务提交到进程开始迭代训练，底层严格经历四个资源状态截然不同的流转阶段：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "labelBoxBkgColor": "#E2E8F0", "labelBoxBorderColor": "#64748B", "labelTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 20, "width": 122, "height": 46, "messageMargin": 24, "boxMargin": 8, "noteMargin": 8, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant User as 算法工程师<br/>AI Agent
    participant API as 平台控制面<br/>训练模块
    participant K8s as K8s<br/>APIServer
    participant VC as Volcano<br/>控制器与调度器
    participant Kubelet as 4 台目标节点<br/>Kubelet
    participant Proc as 容器内进程<br/>torchrun / NCCL

    rect rgb(239, 246, 255)
        Note over User,K8s: 阶段一：已提交 (Submitted)
        User->>API: Web / CLI 提交<br/>4×8=32 卡训练规格
        API->>API: 校验队列权限、路径<br/>配额余量与镜像摘要
        API->>K8s: 渲染并创建 Volcano Job
    end

    rect rgb(240, 253, 250)
        Note over K8s,VC: 阶段二：排队中 (Queued)
        K8s-->>VC: Informer 感知作业<br/>派生 PodGroup 与 4 Pod
        VC->>VC: Session 内执行入队<br/>与 Gang 成组预排
        VC->>K8s: 4 台整机同时满足<br/>一次性原子绑定 NodeName
    end

    rect rgb(255, 251, 235)
        Note over K8s,Proc: 阶段三：启动中 (Creating)
        K8s-->>Kubelet: 下发已绑定 Pod 清单
        Kubelet->>Kubelet: 拉取镜像 + 挂载双平面网络<br/>高速共享网盘与 CDI 设备
        Kubelet->>Proc: 创建非 root 隔离容器<br/>并拉起训练入口命令
    end

    rect rgb(250, 245, 255)
        Note over API,Proc: 阶段四：运行中 (Running) 与状态回写
        Proc->>Proc: Rendezvous 寻址握手<br/>建立跨机 NCCL 通道
        Kubelet-->>K8s: 持续汇报 Pod Phase<br/>与容器退出码
        K8s-->>API: 状态同步引擎捕获变更<br/>更新阶段耗时与事件快照
    end
```

在设计平台提交前校验与队列余量视图时，必须严格区分**“资源总量”**与**“资源形状（`Resource Shape`）”**：当用户申请`4`节点 × `8`卡共`32`张`GPU`时，调度器寻找的绝不是任意零散拼凑的`32`张空闲卡，而是**`4`台每台都能完整容纳`8 GPU + 配套 CPU/内存 + 高速网卡`的独立物理节点**。倘若队列账面剩余`40`张空闲卡，却分散在`10`台各剩`4`张卡的节点上，该任务依然会停留在`Queued`阶段。因此，平台界面与`CLI`绝不能仅展示“剩余总卡数”，而必须按**“可用整机节点数 / 单机最大连续空闲卡数”**呈现真实可调度水位，并在调度器侧配合整卡装箱（`Binpack`）策略减少碎片。

## 节点沙箱隔离与训推资源注入

当`Volcano`将`Pod`绑定到`Ubuntu 26.04 LTS`计算节点后，接力棒正式交到节点组件`Kubelet`与`containerd`手中。

### 容器隔离与资源账本边界

容器本质上是宿主机内核上受隔离管控的一组普通`Linux`进程。平台在生成容器资源声明时必须遵循三项底层账本规则：

1. **`Linux Namespace`（视图隔离）与`cgroups v2`（配额限制）**：`PID / Mount / Network / UTS / IPC Namespace`决定了容器进程可见的文件目录、网卡接口与进程树，而`Ubuntu 26.04`默认启用的`cgroups v2`层级树则限制进程组可用的`CPU`时间片与宿主机系统内存上限。
2. **严格区分“宿主机系统内存”与“`GPU`设备显存”**：`Pod`规格中的`resources.limits.memory`管辖的是**宿主机系统内存**（一旦`DataLoader`多进程预处理超出上限，内核`OOM Killer`会终止容器并返回`ExitCode 137`）；而模型权重、梯度与激活值消耗的**`GPU`显存**则由分配给容器的加速卡硬件容量（或`vGPU`虚拟化配额）独立决定。
3. **扩展设备独占锁定原则**：对于`nvidia.com/gpu`与`rdma/*`等扩展资源，`Kubernetes`要求`requests`严格等于`limits`且为整数；一旦容器申请了整卡资源，即便进程处于调试等待零算力状态，调度账本上对应加速卡也处于独占分配状态。

### GPU与RDMA双链路设备注入

普通容器默认既看不见加速卡，也无法直接访问高速网卡。平台渲染出的扩展资源声明，在节点侧需经过以下两条硬件注入链路才能转化为容器内可用的算力与通信带宽。

![GPU从物理卡到容器内CUDA的完整注入链路：物理GPU经宿主机NVIDIA驱动由Device Plugin发现上报，Volcano筛选节点后由kubelet Device Manager选定GPU ID，再经Container Toolkit将设备与宿主机驱动库注入容器](https://johng.cn/assets/images/image-1-9b3e3c01224932710452ee7722bc3bb5.webp)

首先是**`GPU`设备与用户态驱动库注入**：训练或推理镜像内部仅打包了深度学习框架与`CUDA Runtime`用户态数学库（如`libcudart.so`、`libcublas.so`），不包含宿主机内核驱动。`Pod`落到节点后，`Kubelet Device Manager`调用设备插件的`Allocate`接口选定物理卡`UUID`，通过**`CDI`（容器设备接口）**或运行时钩子向容器挂载对应的`/dev/nvidia*`设备节点以及与宿主机内核模块严格匹配的`libcuda.so / libnvidia-ml.so`用户态驱动库。需要注意：**容器内看到的`GPU 0`只是局部逻辑重编号，平台监控与硬件告警归因必须基于不可变的物理`GPU UUID`进行关联**。

其次是极易遗漏的**`RDMA`高速网络双链路注入**：在多机分布式通信场景下，要让容器内的`NCCL`真正启用跨机`GPUDirect RDMA`内核旁路直通，**字符设备访问权**与**网络命名空间接口**必须同时就绪：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 460, "nodeSpacing": 28, "rankSpacing": 44, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Path1 ["<span style='white-space:nowrap'><b>链路一：内核旁路字符设备授权</b>（数据面 Verbs 通道）</span>"]
        direction TB
        R1["<b>① 扩展设备声明</b><br/>Pod 声明 RDMA 扩展设备资源"] --> D1["<b>② 设备插件分配</b><br/>Kubelet Device Manager 调用 RDMA Device Plugin"] --> U1["<b>③ 注入字符设备权限</b><br/>/dev/infiniband/uverbs* 与 rdma_cm"]
    end

    subgraph Path2 ["<span style='white-space:nowrap'><b>链路二：多平面网卡命名空间挂载</b>（建连寻址与队列绑定）</span>"]
        direction TB
        R2["<b>① 多平面网络声明</b><br/>Pod 携带 Multus 网络注解或网卡直通配置"] --> D2["<b>② CNI 插件依次装配</b><br/>装配 eth0 管理网口 + 高速参数网口"] --> U2["<b>③ 双网口进入 NetNS</b><br/>容器同时拥有带内管理网与高速参数网"]
    end

    subgraph Result ["<span style='white-space:nowrap'><b>容器内 GPUDirect RDMA 线速就绪</b></span>"]
        direction LR
        Proc["<b>容器内 libibverbs + 网卡用户态驱动 + NCCL</b><br/>协同宿主机 nvidia-peermem 绕过内核 TCP 跑满跨机线速带宽"]
    end

    Path1 ==>|"<span style='white-space:nowrap'>授予 Verbs 访问权</span>"| Result
    Path2 ==>|"<span style='white-space:nowrap'>提供高速参数网接口</span>"| Result

    classDef p1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef p2 fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef res fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    class R1,D1,U1 p1;
    class R2,D2,U2 p2;
    class Proc res;

    style Path1 fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Path2 fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style Result fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
```

这也是为什么在平台上仅给节点打一个高速网标签远远不够——标签只能引导调度器把`Pod`派往具备高速网卡的机器；若平台生成的`Pod`模板漏写了`RDMA`扩展设备请求（缺少`uverbs`字符设备）或网络接口配置，`NCCL`就会在启动时静默退化回`eth0`管理网走慢速内核`TCP Socket`，令分布式训练吞吐骤降。

### 训推存储挂载分野、数字身份与共享内存

容器根文件系统由只读镜像层叠加临时可写层（`OverlayFS UpperDir`）构成，一旦`Pod`重建，写入临时层的数据便会清空。在设计平台存储注入逻辑时，**最核心的架构铁律是严格区分“分布式训练/交互开发”与“在线推理服务”截然不同的存储状态模型**：

![共享存储与网络进入容器的核心契约：区分镜像只读层与易失临时可写层，通过共享并行存储挂载持久化数据与Checkpoint，保持跨节点数字UID与GID一致并扩容内存型/dev/shm支撑多进程DataLoader](https://johng.cn/assets/images/image-8-c414c939bad762fa134e14f9acaa0580.webp)

| 运行场景与契约项 | 平台模板编排设计规范 | 架构取舍依据与违背契约的典型风险 |
| :--- | :--- | :--- |
| **训练与交互开发：挂载高速共享网盘** | 统一挂载`XSKY MeshFS`高速共享网盘（如并行文件存储`CSI PVC`或统一规范的共享存储路径，如个人工作区`/data/hpc/home/<user>`与公共共享区`/share`）；若使用宿主机预挂载映射，强制设置`hostPath.type: Directory` | 多机训练需协同读取就绪数据并向统一目录保存`Checkpoint`断点，开发机与训练容器必须看到完全一致的逻辑路径；禁用`DirectoryOrCreate`可防止节点掉挂载时把断点静默写丢在单机本地盘 |
| **在线推理服务：纯无状态免挂载网盘** | **在线推理`Pod`一律设计为无状态服务（`Stateless`），不挂载任何跨节点共享网盘**；模型权重在启动期通过`XSKY XEOS`对象存储制品库拉取至节点本地高速缓存盘或容器临时卷加载 | 若数百个在线推理实例挂载同一套共享网盘，弹性扩容冷启动会瞬间打爆网盘元数据与带宽并干扰训练作业，且网盘抖动会演变为全局在线服务断服事故 |
| **跨节点数字`UID / GID`身份对齐** | 平台对接企业`OpenLDAP 2.6 + OIDC`目录推导用户全局唯一的数字`UID/GID`，强制写入容器非`root`的`securityContext`（`runAsUser / runAsGroup`） | 高速共享网盘按内核数字`UID`校验权限；保持计算节点与容器数字身份一致，既能天然隔离各用户的私有工作目录，又能杜绝`root`容器写坏文件属主导致的`Permission denied` |
| **`/dev/shm`共享内存自动扩容** | 容器默认`/dev/shm`仅`64 MiB`，平台模板自动注入`emptyDir: {medium: Memory, sizeLimit: 32Gi~64Gi}`覆盖挂载`/dev/shm` | 多进程`DataLoader`或同机进程间`IPC`张量交换极易写满`64 MiB`默认空间，触发`Bus error (core dumped)`导致训练或推理进程异常崩溃 |

## 分布式进程寻址与两阶段通信

在单机在线推理场景下（如单`Pod`内启动多卡张量并行`vLLM / SGLang`），所有进程共享同一个容器沙箱，直接通过机内`NVLink / PCIe`与`/dev/shm`完成通信，无需跨容器寻址；但一旦进入**多机分布式训练**或**跨机超大模型推理**，立刻会面临最后一个核心机制问题：**隔离在不同节点容器内的进程组，究竟如何互相发现、分配全局身份并建立高速通信通道**？本节继续**以跨机协同链路最典型的`4`节点、`32`卡`PyTorch`分布式训练任务为例**拆解进程寻址与两阶段建连原理，并在文末对照跨机推理的通信同构性。

### 节点、Pod与进程Rank映射

在多机整卡分布式训练规范中，平台通常遵循**“一节点一`Worker Pod`、一`Pod`一`torchrun`守护进程、一`GPU`一训练子进程”**的标准映射拓扑。以`4`节点、`32`卡作业为例：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 38, "padding": 14}}}%%
flowchart TB
    Job["<b>平台分布式作业（Volcano Job · WORLD_SIZE = 32）</b>"]
    Job --> P0["<b>worker-0 Pod</b><br/>NODE_RANK = 0<br/>torchrun 守护进程"]
    Job --> P1["<b>worker-1 Pod</b><br/>NODE_RANK = 1<br/>torchrun 守护进程"]
    Job --> P2["<b>worker-2 Pod</b><br/>NODE_RANK = 2<br/>torchrun 守护进程"]
    Job --> P3["<b>worker-3 Pod</b><br/>NODE_RANK = 3<br/>torchrun 守护进程"]

    P0 --> R0["8 个子进程 · LOCAL_RANK 0~7<br/><b>全局 RANK 0 ~ 7</b>"]
    P1 --> R1["8 个子进程 · LOCAL_RANK 0~7<br/><b>全局 RANK 8 ~ 15</b>"]
    P2 --> R2["8 个子进程 · LOCAL_RANK 0~7<br/><b>全局 RANK 16 ~ 23</b>"]
    P3 --> R3["8 个子进程 · LOCAL_RANK 0~7<br/><b>全局 RANK 24 ~ 31</b>"]

    classDef root fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    classDef pod fill:#F0FDFA,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef rank fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    class Job root;
    class P0,P1,P2,P3 pod;
    class R0,R1,R2,R3 rank;
```

平台借助`Volcano`内置的`svc / pytorch / env`插件（或`Kubeflow Trainer`控制器），自动为各副本注入节点级引导环境变量（`NNODES`、`NPROC_PER_NODE`、`NODE_RANK`、`MASTER_ADDR`、`MASTER_PORT`）；容器启动后由`torchrun`拉起`8`个子进程，按公式`RANK = NODE_RANK × NPROC_PER_NODE + LOCAL_RANK`计算全局唯一`RANK (0..31)`，并通过`torch.cuda.set_device(LOCAL_RANK)`绑定对应的本地加速卡。

### 控制网握手与参数网直连分工

在分布式通信架构中，一个常见的认知误区是认为“既然主节点被设为`MASTER_ADDR`，所有`32`张卡计算出的百`GB`梯度都要汇集到主节点的`eth0`网口中转”。**事实上，分布式集合通信严格拆分为走不同网络平面的两个独立阶段**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 26, "width": 152, "height": 54, "messageMargin": 36, "boxMargin": 14, "noteMargin": 12, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant DNS as CoreDNS 与<br/>Headless Service
    participant W0 as 主节点 Pod<br/>(eth0 + 高速参数网)
    participant WN as 从节点 Pod<br/>(eth0 + 高速参数网)
    participant Fabric as 机内高速互联与<br/>跨机 RDMA 交换网络

    rect rgb(239, 246, 255)
        Note over DNS,WN: 阶段一：控制面 Rendezvous 签到寻址（走 eth0 带内管理网 · 仅 KB 级元数据）
        W0->>W0: 在 MASTER_PORT (29500) 启动<br/>TCPStore / c10d 协调端点
        WN->>DNS: 查询 Headless Service 域名<br/>解析主节点 eth0 Pod IP
        DNS-->>WN: 返回主节点容器 IP 地址
        WN->>W0: 经 eth0 TCP 签到，交换<br/>NCCL UniqueId 与 RDMA GID
        W0-->>WN: 全体 32 Rank 集结完毕<br/>广播全局通信拓扑握手包
    end

    rect rgb(240, 253, 250)
        Note over W0,Fabric: 阶段二：数据面集合通信传输（绕开 eth0 与 APIServer · 直走高速互联与 RDMA）
        W0->>Fabric: 机内卡间走高速 P2P 互联<br/>跨机经 uverbs 建立 RDMA QP
        WN->>Fabric: 按 Ring / Tree 拓扑对等直传<br/>海量梯度与激活张量 (AllReduce / AllToAll)
    end
```

1. **第一阶段：控制面`Rendezvous`集合签到（走`eth0`带内管理网）**：作业关联的无头服务（`Headless Service`，`clusterIP: None`）为每个`Pod`赋予稳定的集群内`DNS`域名并填入`MASTER_ADDR`。所有节点的`torchrun`先通过`eth0`管理网连接主节点的协调端口完成签到，交换彼此的`NCCL UniqueId`与高速网卡`GID / QP`寻址元数据，总流量仅数`KB`。
2. **第二阶段：数据面`NCCL`对等直连通信（走机内高速互联与跨机`RDMA`参数网）**：一旦全体`Rank`完成通信组初始化，`MASTER_ADDR`的协调使命即告结束。后续每一轮迭代的百`GB`级`AllReduce / AllGather / AllToAll`张量同步，全部由各训练进程按照`Ring`或`Tree`拓扑**直接通过机内高速通道和跨机`RDMA`无损网络对等直传**，既不经过`Kubernetes APIServer`，也不会将主节点变成带宽瓶颈。

值得一提的是，当超大参数模型（如百亿至千亿级稀疏`MoE`模型）因单机显存不足而升级为**跨机多节点推理或`Prefill / Decode`分离式推理（`PD`分离）**时，其东西向跨容器通信同样严格遵循这套**“控制网轻量握手 + 参数网`RDMA`直传”**的两阶段分工：先由`Kthena`借助`Headless Service`在`eth0`管理网完成角色组节点发现（如`Ray / torch.distributed`集群组网或`NIXL / Mooncake`交换`RDMA GID / QP`内存描述符），随后在数据面绕开`eth0`，直接通过机内高速互联与跨机`GPUDirect RDMA`传输层间激活值、`AllToAll`专家路由`Token`或零拷贝推送分页`KV Cache`块。

:::info 延伸阅读
若希望结合单机入门视角对照理解镜像分层构建与超算作业概念映射，可一并参阅站内基础文档[基于云原生的训练平台容器、资源与分布式通信原理](https://johng.cn/ai/k8s-training-container-resources-distributed-communication)。
:::

## 分布式训练编排样板参考

理解上述全链路机制后，平台后端在拼装底层工作负载对象时便有了清晰的设计靶标。由于多机分布式训练同时集齐了**成组调度、非`root`数字身份、高速共享网盘挂载、内存型`/dev/shm`扩容、双平面`RDMA`注入与跨容器`Rendezvous`寻址**全部底层要素，本节**以分布式训练为例**，在`Ubuntu 26.04 LTS`计算节点环境下给出一份**双机`16`卡`Volcano Job`目标渲染样板参考**（平台训练模块后端模板引擎动态生成的资源结构即以此为基准）：

```yaml
# 平台训练模块后端动态渲染的目标 Volcano Job 核心结构参考样板
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: train-job-sample
  namespace: maip-workloads
spec:
  schedulerName: volcano
  queue: llm-pretrain
  minAvailable: 2
  # 启用 Volcano 内置 svc（自动创建 Headless Service 供 DNS 寻址）与 pytorch（注入 MASTER_ADDR/RANK）插件
  plugins:
    svc: []
    pytorch: ["--master=master", "--worker=worker", "--port=29500"]
  # 任意副本异常退出或被驱逐时立即整组终止止损，杜绝单机故障后其余节点空转占卡
  policies:
    - event: PodEvicted
      action: TerminateJob
    - event: PodFailed
      action: TerminateJob
  tasks:
    - name: master
      replicas: 1
      template: &podTpl
        metadata:
          annotations:
            # 按需挂载多轨 RDMA 高速参数网接口（带内管理网默认走 eth0）
            k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0,ai-net-system/rdma-rail-1"
        spec:
          restartPolicy: Never
          # 强制绑定与企业 OpenLDAP 2.6 + OIDC 对齐的非 root 真实数字身份，保障 MeshFS 共享网盘文件属主安全隔离
          securityContext:
            runAsNonRoot: true
            runAsUser: 10001
            runAsGroup: 10001
            fsGroup: 10001
          volumes:
            - name: dshm
              emptyDir:
                medium: Memory
                sizeLimit: 64Gi
            - name: user-home
              hostPath:
                path: /data/hpc/home/alice
                type: Directory # 严禁使用 DirectoryOrCreate，防范节点掉挂载静默写本地盘
            - name: shared-data
              hostPath:
                path: /share
                type: Directory
          containers:
            - name: trainer
              image: harbor.ai.internal/base/pytorch:2.7-ubuntu26.04@sha256:6b8e3f...
              env:
                - name: NCCL_IB_HCA
                  value: "mlx5"
                - name: NCCL_SOCKET_IFNAME
                  value: "eth0"
              command: ["/bin/bash", "-lc"]
              args:
                - |
                  torchrun --nnodes=2 --nproc-per-node=8 \
                    --node-rank="${RANK:-0}" \
                    --master-addr="${MASTER_ADDR}" --master-port="${MASTER_PORT}" \
                    /data/hpc/home/alice/train_entry.py
              volumeMounts:
                - name: dshm
                  mountPath: /dev/shm
                - name: user-home
                  mountPath: /data/hpc/home/alice
                - name: shared-data
                  mountPath: /share
                  readOnly: true
              resources:
                requests:
                  cpu: "64"
                  memory: "512Gi"
                  nvidia.com/gpu: "8"
                  rdma/rdma_hca: "2"
                limits:
                  cpu: "64"
                  memory: "512Gi"
                  nvidia.com/gpu: "8"
                  rdma/rdma_hca: "2"
    - name: worker
      replicas: 1
      template: *podTpl
```

在实际平台联调阶段，研发人员只需验证容器内`id`输出非`root`数字身份、`df -h /dev/shm`容量生效、`/dev/infiniband/uverbs*`字符设备与参数网口同时就绪，且`torchrun`能顺利完成`AllReduce`张量同步，即可确认平台任务渲染模板与底层算力集群已严丝合缝贯通。

:::tip 在线推理服务在编排渲染时的核心差异与专章导引
当平台推理模块渲染**在线推理工作负载**时，底层`GPU / CDI`、`/dev/shm`扩容与跨机`RDMA`注入机制与上述训练样板完全同源，仅围绕**“无状态常驻服务”**契约翻转三处核心编排声明：
1. **控制器与生命周期**：由跑完即退出的批作业`Volcano Job`（`restartPolicy: Never`）切换为常驻`Deployment`（单机推理）或`Kthena ModelServing`（跨机与`PD`分离推理，`restartPolicy: Always`并补充`startupProbe / readinessProbe`与优雅排水钩子）；
2. **存储无状态化**：彻底剔除`user-home`与`shared-data`跨节点高速共享网盘挂载，改为注入`InitContainer`从`XSKY XEOS`对象存储并发拉取不可变模型权重至节点本地`NVMe`缓存盘并只读挂载；
3. **南北向流量接入**：单机推理仅走`eth0`并关联标准`ClusterIP Service`对接企业级`AI`网关，仅在跨机张量/专家并行或`PD`分离直传`KV Cache`时按需挂载`Multus RDMA`参数网。完整的单机无状态`vLLM / SGLang`与跨机`Kthena PD`分离编排清单，将在后续[现代大模型推理引擎核心原理与生产调优](https://johng.cn/ai/thousand-gpu-cluster/llm-inference-engines-continuous-batching-pagedattention-and-quantization)与[分离式与多机分布式推理系统研发](https://johng.cn/ai/thousand-gpu-cluster/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling)专章中展开。
:::

## 总结

打通云原生智算平台的底层运行全链路，是后续高质量设计平台控制面与各业务功能模块的认知基石：

1. **锚定“大仓自研控制面 + 云原生底座算子”分层路线**：在上层采用统一大仓模块化研发贴合企业治理的控制台与`CLI / Skill`操作面，在下层复用`Volcano`、训练控制器与高性能推理引擎，兼顾架构演进自主权与交付效率。
2. **严守资源形状与训推差异化存储挂载契约**：平台提交预检与容量视图必须区分整机资源形状与零散卡总量；**训练与交互开发容器挂载高速共享网盘并对齐非`root`数字`UID/GID`，而在线推理服务坚持无共享网盘挂载的无状态架构**。
3. **厘清训推同源的两阶段双平面通信边界**：无论是多机分布式训练还是跨机分离式推理，`Headless Service`与协调端点仅在第一阶段经`eth0`管理网承载轻量级`Rendezvous`签到与地址元数据握手；海量梯度张量或跨机`KV Cache`块均在第二阶段绕开`eth0`，直接通过机内高速互联与跨机`RDMA`参数网对等直传。

## 参考资料

- [Kubernetes Official Documentation: Device Plugins & Container Device Interface (CDI)](https://kubernetes.io/docs/concepts/extend-kubernetes/compute-storage-net/device-plugins/)
- [CNCF Volcano Documentation: VolcanoJob & Built-in Plugins (svc / env / pytorch)](https://volcano.sh/en/docs/vcjob/)
- [PyTorch Elastic Distributed Launch (torchrun) & Rendezvous Architecture](https://docs.pytorch.org/docs/stable/elastic/run.html)
- [Kubeflow Architecture Overview & Ecosystem Components](https://www.kubeflow.org/docs/started/architecture/)
