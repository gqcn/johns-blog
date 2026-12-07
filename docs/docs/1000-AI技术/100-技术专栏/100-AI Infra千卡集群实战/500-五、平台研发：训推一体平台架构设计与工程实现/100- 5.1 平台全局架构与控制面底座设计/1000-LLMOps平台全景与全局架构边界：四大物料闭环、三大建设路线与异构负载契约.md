---
slug: "/ai/thousand-gpu-cluster/llmops-panorama-and-distributed-task-execution-lifecycle"
title: "37 | LLMOps平台全景与全局架构边界：四大物料闭环、三大建设路线与异构负载契约"
hide_title: true
keywords:
  - 千卡集群实战
  - LLMOps全景
  - 训推一体平台
  - AI平台架构
  - 物料流转闭环
  - Data-Centric AI
  - 平台建设选型
  - Kubeflow对比
  - 分层自研控制面
  - 云原生算子底座
  - 异构负载谱系
  - 训推存储分离
  - 无状态推理服务
  - 资源形状契约
  - 控制与数据双平面
  - 不可变制品摘要
description: "大模型时代语料、镜像与权重体量剧增，训练与推理在存储状态、资源形状及网络平面上边界迥异，盲目套用重型开源套件或手拼脚本极易陷入耦合泥潭。梳理LLMOps四大物料与业务闭环，对比三大平台建设路线，确立异构负载谱系与四条全局架构红线契约。"
toc_max_heading_level: 3
last_update:
  date: "2026-12-07"
---

## LLMOps物料流转与全链路闭环

![LLMOps平台全景与全局架构边界：串联四大核心物料与四大业务闭环，对比三大平台建设路线，确立异构负载谱系与四条全局架构红线契约](<assets/LLMOps平台全景与全局架构边界：四大物料闭环、三大建设路线与异构负载契约/image.webp>)

在完成了千卡`Kubernetes`集群底座、多平面`RDMA`容器网络、`vGPU`切分以及`Volcano`拓扑与潮汐混部调度的建设后，底层云原生算力池已全面就绪。但在企业真实生产研发中，平台工程团队切忌一上来就盲目堆砌前端表单与常规`CRUD`业务接口——若未能先从顶层看清大模型工程体系（`LLMOps`）的全链路物料流转闭环、选准契合千卡规模的平台建设路线，并划清不同业务负载之间的全局架构边界，设计出来的平台极易沦为耦合臃肿或脱离底层事实的拼接壳。

### 从传统MLOps到大模型LLMOps

传统中小模型时代的机器学习工程（`MLOps`）主要围绕单机单卡实验、结构化特征库（`Feature Store`）与百`MB`级轻量权重展开；而进入百亿至千亿参数大模型时代，**`LLMOps`（大语言与多模态模型运营工程）的核心矛盾彻底转向了对“超大规模异构物料流转”、“强耦合多机协同训练”与“高弹性无状态在线推理”的系统化治理**。

在企业级训推一体平台内部，一切研发与上线活动本质上都围绕**数据、镜像、代码、模型权重**四大核心物料，贯通**多源数据处理、统一资产治理、交互开发与分布式训练、无状态推理与线上治理**四大业务闭环，且各闭环通过不可变制品摘要与线上反馈数据飞轮紧密咬合：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 480, "nodeSpacing": 18, "rankSpacing": 46, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph DataEng ["<span style='white-space:nowrap'><b>① 多源数据处理与合成标注闭环</b>（通用 CPU 池 + 潮汐 GPU 池异构混跑）</span>"]
        direction LR
        D1["<b>多源采集与版面解析</b><br/>PDF / 网页 / 多模态抽取<br/>MinerU / Docling 结构化"] --> D2["<b>分布式清洗与去重</b><br/>Data-Juicer / Ray Data<br/>MinHash 去重与质量打分"] --> D3["<b>合成蒸馏与偏好标注</b><br/>Distilabel 造题蒸馏<br/>Argilla / Label Studio 对齐脱敏"]
    end

    subgraph Assets ["<span style='white-space:nowrap'><b>② 四大核心输入物料底座</b>（统一不可变制品与血缘管理）</span>"]
        direction LR
        A1["<b>语料与数据集引用</b><br/>TB~PB 级就绪语料快照<br/>XEOS 对象存储 + MeshFS 共享网盘"]
        A2["<b>容器运行环境镜像</b><br/>数十 GB 级训推运行时<br/>Harbor 锁定不可变摘要"]
        A3["<b>算法代码与配置集</b><br/>分布式训练脚本与超参<br/>Git 仓库 / 个人工作区"]
        A4["<b>基座与产出模型权重</b><br/>百 GB 级 Safetensors<br/>统一模型制品库与血缘"]
        A1 ~~~ A2 ~~~ A3 ~~~ A4
    end

    subgraph DevTrain ["<span style='white-space:nowrap'><b>③ 交互开发与分布式训练闭环</b>（挂载高速共享网盘）</span>"]
        direction LR
        T1["<b>交互式开发工作台</b><br/>默认 0-GPU 或按需申卡调试<br/>共享网盘统一逻辑路径"] --> T2["<b>大规模分布式预训练与后训练</b><br/>多机整卡独占 · Gang 成组调度<br/>RDMA 集合通信与共享盘断点"] --> T3["<b>质量核验与模型产物交接</b><br/>校验自动化基准评测门禁<br/>登记完整性清单与来源摘要"]
    end

    subgraph Serve ["<span style='white-space:nowrap'><b>④ 分布式推理与线上治理闭环</b>（无共享网盘无状态服务）</span>"]
        direction LR
        S1["<b>高弹性无状态在线推理池</b><br/>不挂载共享网盘 · 按需拉取权重<br/>单机多卡 / 跨机 PD 分离伸缩"] --> S2["<b>企业级 AI 网关与成本归因</b><br/>流式鉴权计费 · 前缀亲和路由<br/>多维卡时与 Token 成本核算"] --> S3["<b>线上反馈脱敏回流闭环</b><br/>线上真实困难样本归档<br/>回流数据处理平台迭代提纯"]
    end

    DataEng ==>|"<span style='white-space:nowrap'>固化不可变就绪数据集快照（Manifest + CAS）</span>"| Assets
    Assets ==>|"<span style='white-space:nowrap'>按训推存储边界供给就绪物料与不可变镜像</span>"| DevTrain
    DevTrain ==>|"<span style='white-space:nowrap'>发布不可变模型制品（@sha256 摘要定稿）</span>"| Serve
    Serve -.->|"<span style='white-space:nowrap'>Badcase 与偏好日志回流反哺数据飞轮</span>"| DataEng

    classDef c0 fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class D1,D2,D3 c0;
    class A1,A2,A3,A4 c1;
    class T1,T2,T3 c2;
    class S1,S2,S3 c3;

    style DataEng fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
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

## 训推平台三大建设路线选型

面对横跨数据工程、资产管理、开发训练、在线推理与成本治理的庞大功能版图，企业在启动训推一体平台建设时，究竟应当直接部署一套开源机器学习全家桶、让算法团队直接用原生命令行，还是走自研控制面与云原生底座分层组装路线？工业界目前主要演化出以下**三种典型平台建设架构**。

### 开源全栈套件直装架构

以社区知名度较高的**`Kubeflow`**（以及`ClearML`、`Polyaxon`、`Cube Studio`等）为代表，提供从在线`Notebooks`、分布式训练、超参搜索（`Katib`）、工作流（`Pipelines`）到模型服务（`KServe`）的一体化开源套件。

![以Kubeflow为代表的开源全栈机器学习平台架构：串联Spark数据预处理、Notebooks交互开发、Kubeflow Trainer分布式训练微调、Katib超参优化、Model Registry模型仓库与KServe推理服务](<../../../../600-训练微调/100-开发训练平台/assets/AI模型开发训练平台开源项目调研/image.webp>)

- **架构特点**：功能概念开箱即有；但整套系统强耦合大量外围重量级依赖（如`Kubeflow`深度绑定`Istio`服务网格与`Dex`认证，单层`Profile`命名空间难以贴合企业“多部门/虚拟团队—多队列—多集群”复杂治理诉求），对多轨`RDMA`注解、共享盘身份对齐及细粒度队列配额的二次改造牵一发而动全身。
- **适用场景**：**缺乏专职平台研发投入、集群规模较小且仅需单集群标准化环境快速验证的科研团队**。

### 云原生组件拼装与GitOps自助架构

不在上层编写统一管理控制台与后端控制面服务，仅在`Kubernetes`集群内部署好`Volcano`、训练`Operator`与监控面板，算法工程师直接通过受控终端利用`Helm Chart`模板、`kubectl`命令行或`GitOps`仓库提交任务。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 18, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph SelfServe ["<span style='white-space:nowrap'><b>上层：工程师自助提交面</b>（无统一业务控制面 · 人工维护模板与多集群上下文）</span>"]
        direction LR
        G1["<b>算法 / 系统工程师</b><br/>手写 PodSpec、Multus 网卡注解<br/>存储路径与 NCCL 环境变量"] --> G2["<b>Git 仓库与 Helm Chart 模板</b><br/>版本化维护各作业 YAML 清单<br/>依赖人工评审，无提交前拓扑预检"] --> G3["<b>GitOps 引擎 / 受控终端</b><br/>Argo CD / Flux 自动拉取同步<br/>或切换 kubeconfig 执行 kubectl"]
    end

    subgraph ClusterStack ["<span style='white-space:nowrap'><b>下层：集群内拼装云原生开源组件底座</b>（直接面向 YAML / CRD 原语运行）</span>"]
        direction LR
        K1["<b>批调度与队列</b><br/>Volcano 静态队列配置"]
        K2["<b>数据与训练算子</b><br/>KubeRay / Kubeflow Trainer"]
        K3["<b>原生推理负载</b><br/>Deployment / Kthena + vLLM"]
        K4["<b>独立监控与日志面板</b><br/>Grafana / Prometheus 排障"]
        K1 ~~~ K2 ~~~ K3 ~~~ K4
    end

    SelfServe ==>|"<span style='white-space:nowrap'>直接提交原始 Kubernetes YAML / CRD 清单（缺失跨集群统一配额账本与成本审计）</span>"| ClusterStack

    classDef usr fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef bot fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class G1,G2,G3 usr;
    class K1,K2,K3,K4 bot;

    style SelfServe fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style ClusterStack fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

- **架构特点**：零上层业务平台研发负担，白盒透明度高；代价是将底层数百行`Pod`容器规格、`Multus`网卡声明、存储路径与通信环境变量复杂度原原本本暴露给算法人员，且缺失跨集群统一配额账本、提交前预检与细粒度成本审计。
- **适用场景**：**全员兼具深厚系统工程功底的十余人极客预训练小团队，或平台建设早期的内部种子验证阶段**。

### 自研控制面加云原生底座引擎架构

采用“**上层自研企业级业务控制面 + 下层按需选配`CNCF / Kubeflow`精品底座引擎**”的分层解耦组装范式——摒弃重型开源全家桶臃肿的外壳与外围网格包袱，在下层精选成熟稳固的云原生调度与运行时算子（如`Volcano v1.15+`批调度器、`Kubeflow Trainer`、`KubeRay`、`Kthena v1.1.0`无状态推理编排引擎），在上层结合企业多租户组织与治理诉求自主研发业务控制面，对外统一收口`Web`管理门户、`CLI / Agent Skill`一等操作面以及数据处理、资产、训推与成本治理等核心业务编排能力。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 18, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph SelfBuilt ["<span style='white-space:nowrap'><b>上层：自研企业级业务控制面</b>（Web 控制台 + CLI / Skill 操作面）</span>"]
        direction LR
        U0["<b>数据处理与标注模块</b><br/>语料配方 · 合成蒸馏与脱敏"]
        U1["<b>统一资产与配置模块</b><br/>双轨制品供给与镜像血缘"]
        U2["<b>交互开发与分布式训练模块</b><br/>规格预检 · 模板转译与流水线"]
        U3["<b>无状态推理与 AI 网关模块</b><br/>弹性路由与在线灰度治理"]
        U4["<b>算力运维与 FinOps 治理模块</b><br/>多集群队列配额与成本核算"]
        U0 ~~~ U1 ~~~ U2 ~~~ U3 ~~~ U4
    end

    subgraph OpenOperators ["<span style='white-space:nowrap'><b>下层：精选云原生开源算子与引擎底座</b>（复用成熟底层调度、数据处理与训推运行时）</span>"]
        direction LR
        O1["<b>批调度与队列</b><br/>Volcano v1.15+"]
        O2["<b>数据处理与异构后训练</b><br/>KubeRay + Data-Juicer"]
        O3["<b>同步分布式训练</b><br/>Kubeflow Trainer"]
        O4["<b>分布式推理编排</b><br/>Kthena + vLLM / SGLang"]
        O1 ~~~ O2 ~~~ O3 ~~~ O4
    end

    SelfBuilt ==>|"<span style='white-space:nowrap'>Server-Side Apply 声明式下发 + 裁剪版 SharedInformer 状态汇聚</span>"| OpenOperators

    classDef top fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef bot fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class U0,U1,U2,U3,U4 top;
    class O1,O2,O3,O4 bot;

    style SelfBuilt fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style OpenOperators fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

- **架构特点**：既避免了从零重写底层分布式调度器与训推运行时引擎的高风险，又彻底剥离了重型开源全家桶的外围网格包袱；上层控制面保持极短调用链与完全自主的演进掌控力，能够精准贴合企业多租户组织、多集群配额治理、提交前拓扑预检与成本审计诉求，并向算法研发人员屏蔽底层容器编排与多轨`RDMA`网络配置复杂度。
- **适用场景**：**百机千卡及以上规模、服务多个研发团队、需同时承载交互式开发、大规模分布式训练与`7×24`小时无状态在线推理的企业级主力智算平台（本章设计均基于此路线展开）**。

| 评估维度 | 开源全栈套件直装（如`Kubeflow`） | 云原生组件 + `GitOps`自助 | **自研控制面 + 云原生算子分层架构** |
| :---: | :--- | :--- | :--- |
| **初期落地门槛** | 中高（外围`Istio`等依赖链繁琐） | **极低**（装好算子即可用脚本提单） | 中等（下层复用成熟云原生算子，仅聚焦上层业务控制面研发） |
| **人机协同易用性** | 中等（通用原生界面偏工程化） | 低（需手写容器、挂载与网络细节） | **极高**（统一`Web`门户与`CLI/Skill`共享校验契约） |
| **多集群与千卡适配** | 弱（单集群基因重，深度定制难） | 依赖人工切换上下文与手工维护模板 | **极强**（原生支持多集群纳管与底层拓扑透明注入） |
| **核心适用场景** | **小规模单集群标准环境体验** | **极客型纯预训练精英小团队** | **企业级多租户千卡训推一体生产平台** |

:::info 延伸阅读
若需进一步查阅主流开源训练平台的功能矩阵与项目优劣势调研，可参考站内专题文档[开发训练平台概述](/ai/hpc-development-training-platform)与[模型开发训练开源项目对比分析](/ai/ml-platform-opensource-projects)。
:::

## 异构负载谱系与四大全局架构契约

选定“上层自研控制面 + 下层云原生算子底座”路线后，进入详细架构设计前最容易踩入的顶层误区，是**把平台承载的所有任务简单视为同构的容器表单**。事实上，训推一体平台横跨五类运行特征截然不同的核心工作负载——它们在算力形态、网络平面、存储状态与生命周期治理上存在本质分野。

### 五类核心工作负载的资源与生命周期谱系

控制面编排层必须根据业务负载的物理运行画像，将其精准映射至对应的底层云原生算子与隔离资源池：

| 平台核心负载类型 | 底层承载算子原语 | 算力池与网络拓扑诉求 | 存储挂载与生命周期特征 |
| :--- | :--- | :--- | :--- |
| **多源语料清洗与合成蒸馏** | `KubeRay` (`RayJob`) | 高密通用`CPU`池 + 夜间可抢占潮汐`GPU`池；仅走带内管理网 | 流式直读直写`S3`对象存储，分片级幂等断点续跑、跑完即焚 |
| **交互式在线开发工作台** | 受控单副本工作台负载 | 默认`0-GPU`无卡或`HAMi / MIG`切分调试池；严禁落入整机训练池 | 挂载高速共享网盘个人工作区，支持`WebIDE / SSH`保活与判闲休眠 |
| **同步分布式预训练与微调** | `Kubeflow Trainer` (`TrainJob`) / `VolcanoJob` | 多机八卡独占池、`Gang`成组原子绑定、`HyperNode`聚拢与多轨`RDMA` | 挂载高速共享网盘协同读写语料与`Checkpoint`，单副本异常整组止损 |
| **强化学习异构后训练** | `KubeRay` (`RayJob`) + `Volcano PodGroup` | `0-GPU`控制头节点 + 多组异构配比`GPU WorkerGroup`成组协同 | 挂载高速共享网盘加载微调底座并落盘对齐权重，作业结束自动回收集群 |
| **无状态分布式在线推理** | `Deployment` / `Kthena` (`ModelServing`) | 单机多卡或同叶交换机`PD`分离池；跨机`KV`移交按需启用`RDMA` | **严禁挂载跨节点共享网盘**，从`S3`拉取至节点本地缓存，`7×24h`潮汐弹性 |

### 贯穿全平台的四条全局红线契约

为了确保后续控制面底座与各业务子平台协同演进时不发生架构越界或故障耦合，整座训推一体平台自顶向下确立**四条不可妥协的全局架构红线契约**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 44, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Contracts ["<span style='white-space:nowrap'><b>企业级训推一体平台四大全局架构红线契约</b>（约束全部上层业务模块与底层编排适配层）</span>"]
        direction LR
        C1["<b>① 存储与状态分离契约</b><br/>S3 对象存储为唯一持久事实源<br/>训练/开发挂载共享网盘（非 root UID）<br/>在线推理 100% 无共享网盘纯无状态"]
        C2["<b>② 资源形状与分池隔离契约</b><br/>严格区分整机资源形状与零散碎卡<br/>清洗走 CPU/潮汐池 · 调试走切分池<br/>保护多机 RDMA 整卡训练拓扑"]
        C3["<b>③ 控制与数据双平面正交契约</b><br/>南北向推理与大文件传输旁路控制面<br/>东西向 eth0 仅做轻量协调与探活<br/>梯度同步与跨机 KV 直走 RDMA 参数网"]
        C4["<b>④ 不可变制品与收口编排契约</b><br/>数据集、镜像、权重全链路锁死 @sha256<br/>严禁客户端透传原始 PodSpec 清单<br/>由控制面防腐层统一校验并注入安全基线"]
        C1 ~~~ C2 ~~~ C3 ~~~ C4
    end

    classDef b1 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef b2 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef b3 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef b4 fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class C1 b1;
    class C2 b2;
    class C3 b3;
    class C4 b4;

    style Contracts fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.5px,color:#1E293B;
```

1. **存储与状态分离契约（有盘研发训练 vs 无盘无状态推理）**：全量历史数据集快照与模型权重统一以`S3`对象存储（如`XSKY XEOS`）作为唯一持久事实源。在计算消费侧严格实施双轨隔离——**分布式训练与交互开发**挂载机房高速并行共享网盘（如`XSKY MeshFS`）协同读写断点并强制对齐非`root`数字`UID/GID`；**在线推理服务**`100%`坚持无共享网盘挂载的纯无状态架构，启动期并发拉取权重至节点本地高速缓存盘，彻底斩断训练存储维护抖动对线上推理服务的故障域传染。
2. **资源形状与分池隔离契约（整机拓扑保护 vs 弹性切分/潮汐复用）**：多机分布式作业需要的是“每台均完整具备`8`卡与高速网卡的多台独立整机”而非散落在多台机器上的零散空闲卡。平台容量账本、队列看板与准入预检必须按**真实可调度的资源形状（`Resource Shape`）**建模，并通过队列准入策略将纯文本清洗锁死在通用`CPU`池、将个人开发机引导至无卡或切分调试池、将离线合成蒸馏分流至夜间可抢占潮汐池，严禁非整机批任务切碎核心预训练池拓扑。
3. **控制面与数据面双平面正交契约**：在平台外部接入侧，高并发`SSE`流式推理请求、`WebIDE / SSH`终端流量以及百`GB`模型分片上传下载一律直通数据面网关或对象存储，绝不经由业务控制面服务器流式中转；在集群容器内部，东西向通信严格解耦`eth0`带内管理网（仅承载`KB`级节点发现握手与健康探针）与高速`RDMA`参数网（承载百`GB`级集合通信张量或跨机`KV Cache`零拷贝直传）。
4. **不可变制品摘要与收口编排契约**：跨模块交接的就绪语料集、运行环境镜像与上线模型权重必须全链路绑定内容寻址`@sha256`摘要，杜绝可变标签覆盖引发的实验失溯与线上事故；同时平台后端严禁向前端或`CLI`开放原始`Kubernetes PodSpec`透传接口，所有工作负载必须经控制面统一编排防腐层完成配额/拓扑预检与安全基线注入后再声明式下发。

## 总结

站在平台软件工程的起点厘清`LLMOps`全局版图与架构边界，是保障后续控制面与各业务子平台高内聚演进的顶层基石：

1. **围绕四大核心物料打通全链路数据飞轮**：以数据、镜像、代码、模型权重的不可变流转为主轴，将多源异构数据处理、统一资产治理、有盘开发训练与无状态在线推理串联成自演进闭环。
2. **锚定“自研控制面 + 云原生底座算子”分层建设路线**：摒弃重型开源全家桶的外围网格耦合与纯手工拼写`YAML`的高门槛，在上层自主研发贴合企业治理诉求的业务控制面与`Web / CLI / Skill`统一操作面，在下层按需组装`Volcano`、`Kubeflow Trainer`、`KubeRay`与`Kthena`成熟算子。
3. **以四条全局红线契约统领异构业务子平台**：在进入具体模块编码前，先行锁定训推双轨存储状态分离、资源形状与分池隔离、控制/数据双平面正交以及不可变摘要收口编排四项顶层不变量，从源头消除跨模块职责越界与故障爆炸半径耦合。

在锚定`LLMOps`全链路闭环、分层建设路线与四条全局架构契约之后，下一篇我们将正式进入平台全局架构设计，系统拆解**全栈服务与开源组件版本基线、上层业务控制面的代码工程组织与子平台职责边界，以及高可用控制面底座实现**。

## 参考资料

- [Kubeflow Architecture & Cloud-Native AI Platform Ecosystem](https://www.kubeflow.org/docs/started/architecture/)
- [CNCF Cloud Native Artificial Intelligence (CNAI) Whitepaper](https://tag-runtime.cncf.io/wgs/cnai/)
- [CNCF Volcano: Cloud-Native Batch Scheduling System for AI/ML Workloads](https://volcano.sh/en/docs/)
- [Understanding LLMOps: Lifecycle, Reference Architecture, and Operational Boundaries](https://www.nvidia.com/en-us/glossary/llmops/)
