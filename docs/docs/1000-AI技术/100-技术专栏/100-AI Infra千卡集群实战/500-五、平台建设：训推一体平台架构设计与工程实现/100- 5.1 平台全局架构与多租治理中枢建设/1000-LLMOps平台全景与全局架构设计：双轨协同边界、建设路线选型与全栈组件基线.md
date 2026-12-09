---
slug: "/ai/thousand-gpu-cluster/llmops-panorama-and-distributed-task-execution-lifecycle"
title: "37 | LLMOps平台全景与全局架构设计：双轨协同边界、建设路线选型与全栈组件基线"
hide_title: true
keywords:
  - 千卡集群实战
  - LLMOps全景
  - 训推一体平台
  - 平台全局架构
  - 全栈组件基线
  - 物料流转闭环
  - Data-Centric AI
  - LLMOps全流程
  - DevOps协同
  - 资产中心
  - 四大工程分工域
  - 两大公共底座
  - 训推存储分离
  - 无状态推理服务
  - 不可变制品摘要
  - 平台建设选型
  - Kubeflow对比
  - 分层自研控制面
  - 云原生算子底座
  - Volcano批调度
  - Harbor镜像中心
  - VictoriaMetrics监控
description: "大模型时代语料、镜像与权重体量剧增，训推存储状态与研发节奏迥异，盲套重型套件或缺乏跨层组件契约极易陷入耦合泥潭。梳理LLMOps四大物料闭环与DevOps双轨协同边界，对比三大建设路线，绘出五平面全栈架构并锁定生产组件版本基线。"
toc_max_heading_level: 4
last_update:
  date: "2026-12-09"
---

## LLMOps物料流转与全链路闭环

![LLMOps平台全景与全局架构设计：串联四大核心物料闭环、与DevOps双轨协同全流程、三大平台建设路线对比以及五平面全栈服务与开源组件基线](<assets/LLMOps平台全景与全局架构设计：双轨协同边界、建设路线选型与全栈组件基线/image.webp>)

在完成了千卡`Kubernetes`集群底座、多平面`RDMA`容器网络、`vGPU`切分以及`Volcano`拓扑与潮汐混部调度的建设后，底层云原生算力池已全面就绪。但在企业真实生产研发中，平台工程团队切忌一上来就盲目堆砌前端表单与常规`CRUD`业务接口——若未能先从顶层看清大模型工程体系（`LLMOps`）的全链路物料流转闭环、划清与`DevOps`协同的全局工程边界、选准契合千卡规模的平台建设路线并定型全栈组件依赖基线，设计出来的平台极易沦为耦合臃肿或脱离底层事实的拼接壳。

### 从传统MLOps到大模型LLMOps

传统中小模型时代的机器学习工程（`MLOps`）主要围绕单机单卡实验、结构化特征库（`Feature Store`）与百`MB`级轻量权重展开；而进入百亿至千亿参数大模型时代，**`LLMOps`（大语言与多模态模型运营工程）的核心矛盾彻底转向了对“超大规模异构物料流转”、“强耦合多机协同训练”与“高弹性无状态在线推理”的系统化治理**。

在企业级训推一体平台内部，一切模型生产与上线活动本质上都围绕**数据、镜像、代码、模型权重**四大核心物料，贯通**多源数据处理、统一资产治理、交互开发与分布式训练、独立评测与安全准入、无状态推理与线上治理**五大核心业务子平台（并由横向多租控制面与`FinOps`运营中枢全局治理），各环节通过不可变制品摘要与线上反馈数据飞轮紧密咬合：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 480, "nodeSpacing": 18, "rankSpacing": 46, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph DataEng ["<span style='white-space:nowrap'><b>① AI 数据处理平台</b>（通用 CPU 池 + 潮汐 GPU 池异构混跑）</span>"]
        direction LR
        D1["<b>多源采集与版面解析</b><br/>PDF / 网页 / 多模态抽取<br/>MinerU / Docling 结构化"] --> D2["<b>分布式清洗与去重</b><br/>Data-Juicer / Ray Data<br/>MinHash 去重与质量打分"] --> D3["<b>合成蒸馏与偏好标注</b><br/>Distilabel 造题蒸馏<br/>Argilla / Label Studio 对齐脱敏"]
    end

    subgraph Assets ["<span style='white-space:nowrap'><b>② 统一 AI 资产平台</b>（静态物料交换中枢 · 不可变版本与血缘管理）</span>"]
        direction LR
        A1["<b>就绪数据集快照</b><br/>TB~PB 级不可变语料<br/>XEOS 真源 + MeshFS 热预热"]
        A2["<b>容器运行环境镜像</b><br/>数十 GB 级训推运行时<br/>Harbor 锁定不可变摘要"]
        A3["<b>算法代码与配置模板</b><br/>训练配方与标准评测基准<br/>Git / 模板版本化托管"]
        A4["<b>基座与产出模型权重</b><br/>百 GB 级 Safetensors<br/>三层 CAS 去重与血缘树"]
        A1 ~~~ A2 ~~~ A3 ~~~ A4
    end

    subgraph DevTrain ["<span style='white-space:nowrap'><b>③ 开发与训练平台</b>（挂载高速共享网盘） + <b>④ 模型评测与安全平台</b>（独立上线硬门禁）</span>"]
        direction LR
        T1["<b>交互式开发工作台</b><br/>默认 0-GPU 或按需申卡调试<br/>共享网盘统一逻辑路径"] --> T2["<b>分布式预训练、微调与 Pipeline</b><br/>多机整卡独占 · Gang 成组调度<br/>RDMA 集合通信与零拷贝流水线"] --> T3["<b>独立评测、红队与服务压测</b><br/>能力基准 · 安全红队 · 防注水盲测<br/>Goodput 拐点标定并签发准入结论"]
    end

    subgraph Serve ["<span style='white-space:nowrap'><b>⑤ 推理服务与 AI 网关平台</b>（纯无状态服务） + <b>横向 FinOps 运营中枢</b></span>"]
        direction LR
        S1["<b>高弹性无状态在线推理池</b><br/>仅消费 Released 定稿制品<br/>单机多卡 / 跨机 PD 分离伸缩"] --> S2["<b>企业级 AI 网关与 FinOps 归因</b><br/>流式鉴权计费 · 前缀与语义路由<br/>多池卡时/存储与百万 Token 成本核算"] --> S3["<b>线上反馈脱敏回流闭环</b><br/>线上真实困难样本归档<br/>回流数据与评测平台持续迭代"]
    end

    DataEng ==>|"<span style='white-space:nowrap'>注册不可变就绪数据集快照（Manifest + CAS）</span>"| Assets
    Assets <==>|"<span style='white-space:nowrap'>热盘预热供给训练物料 · 回写候选权重与独立评测准入结论</span>"| DevTrain
    Assets ==>|"<span style='white-space:nowrap'>无状态极速分发已晋升 Released 的不可变模型与镜像</span>"| Serve
    Serve -.->|"<span style='white-space:nowrap'>脱敏 Badcase 回流反哺数据提纯与回归评测飞轮</span>"| DataEng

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
| :---: | :--- | :--- |
| **物料体积量级** | 数据集数`GB`、模型权重数十`MB`、镜像`2 GB`以内 | 语料达`TB ~ PB`级、单次`Checkpoint`与权重达**数百`GB`**、容器镜像常达**数十`GB`** |
| <span style={{whiteSpace: 'nowrap'}}><strong>计算与通信形态</strong></span> | 单机`CPU`或单卡独立训练，无跨机微秒级同步诉求 | **数十至上千卡强同步集合通信**，重度依赖机内高速互联与跨机无损`RDMA`同轨直通 |
| **存储与状态边界** | 训推均用简单本地盘或对象存储下载即可满足 | **训练场景挂载高速共享网盘**协同读写断点；**在线推理全系无状态服务、无共享网盘挂载** |
| **在线服务特征** | 短连接无状态`HTTP`预测请求，毫秒级固定响应 | **长连接`SSE`流式吐词**，`Prefill / Decode`算力访存分化显著，强依赖`KV Cache`亲和路由 |

### 企业级LLMOps全流程协同架构

仅从模型平台内部审视四大物料飞轮仍然不够。在企业真实生产落地中，大模型能力从来不是脱离业务系统孤立交付的，而是嵌入在营销、风控、质检、信息化等具体业务场景里，与既有的`DevOps`应用工程体系长期并行、异步协同。如果缺乏清晰的跨流水线边界，往往会出现两类典型失序：要么模型微调进度长期卡住业务应用的常规发版，要么算法团队在个人开发机上导出的权重与镜像未经纳管便直接手工拷贝上线，导致线上版本失溯、测试与生产环境漂移。

要彻底化解业务应用迭代与大模型研发节奏迥异的矛盾，企业级`LLMOps`全流程架构需要将**`DevOps`应用工程流水线**与**`LLMOps`大模型工程流水线**置于同一张全局蓝图中，按“团队职责”与“架构边界”两个正交维度划清**四大专业工程分工域**（软件工程、数据工程、模型工程、系统工程）与**两大公共解耦底座**（静态制品底座**资产中心**、动态算力底座**推理集群**）：

![企业级LLMOps全流程协同架构：展示软件工程需求双轨拆解、DevOps应用工程流水线、资产中心四大统一不可变制品仓库、LLMOps大模型全流程流水线、测试与生产双隔离推理集群以及线上反馈回流数据飞轮](<assets/LLMOps平台全景与全局架构设计：双轨协同边界、建设路线选型与全栈组件基线/image-1.svg>)

沿着全景架构图中的五类正交链路自顶向下追踪，企业级`LLMOps`全流程通过**四条主干协同机制**闭环运转：

1. **需求双轨拆解，异步解耦迭代周期（虚线琥珀）**：业务诉求经需求分析与目标确认后，拆分为**软件需求**与**算法需求**，分别触发`DevOps`（天级发版）与`LLMOps`（周级演进）两条并行流水线，双方基于`HTTP / OpenAPI`契约协同、互不阻塞。
2. **双轨流水线闭环演进，制品统一收口入库（实线蓝）**：`DevOps`沿“准备 → 开发 → 测试 → 发布”推送工程代码与`CI`镜像；`LLMOps`沿“准备 → 开发训练 → 评估测试 → 推理服务”推进，严守**调试切分池与整机`RDMA`训练池隔离**红线，代码、固化镜像与定稿权重统一入库并经评测门禁放行，杜绝临时产物直推生产。
3. **资产中心统筹四大仓库，以不可变制品解耦训推（实线绿）**：统一纳管`AI DATA`、代码、镜像与模型四类资产并锁定`@sha256`摘要，既承载语料双向读写与业务镜像晋级，又在“有盘开发训练”与“无盘在线推理”间划出硬边界——推理集群仅按需拉取不可变镜像与定稿权重，阻断训练抖动向线上蔓延。
4. **双隔离推理集群动态汇合，线上反馈反哺飞轮（实线紫 / 实线青 / 虚线琥珀）**：测试与生产推理集群隔离故障域并复用同构分发链路，杜绝环境漂移；`LLMOps`向双集群执行**服务发布**（实线紫），`DevOps`经**`HTTP / SSE`访问**（实线青）完成联调验收与流量切入，生产日志与困难样本（`Badcase`）脱敏后回流数据准备环节（底部虚线琥珀），驱动持续迭代。

为了在大型研发组织中划清跨团队协作与平台解耦边界，架构图将全流程明确区分为**四大工程分工域**（对应研发团队职责）与**两大公共底座**（对应静态制品与动态算力解耦枢纽），各自的交付契约如下：

| <span style={{whiteSpace: 'nowrap'}}><strong>分类与模块</strong></span> | 覆盖核心流程环节 | 核心制品输入与输出 | 关键协同边界与治理目标 |
| :--- | :--- | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>工程域 · 软件工程</strong></span> | 业务场景调研、需求拆解及`DevOps`全流水线 | 输入业务需求；输出工程代码、工程镜像与线上业务应用 | 负责需求双轨拆解与应用交付，经标准`HTTP`接口调用模型服务，不耦合底层训练细节 |
| <span style={{whiteSpace: 'nowrap'}}><strong>工程域 · 数据工程</strong></span> | `AI DATA`建设与`LLMOps`准备阶段数据准备 | 双向读写数据仓库与特征仓库，产出就绪语料与特征集 | 统筹多源数据采集、清洗脱敏与版本回写，确保上下游语料质量与合规血缘可追溯 |
| <span style={{whiteSpace: 'nowrap'}}><strong>工程域 · 模型工程</strong></span> | `DevBox`云端开发、三阶段训练对齐与评估测试 | 消费就绪数据与预制镜像；输出训练代码、训推镜像、模型文件与评估报告 | 严守调试切分池与整机`RDMA`池隔离，打通`CPT / SFT / RL`演进与测试集群三重评测门禁 |
| <span style={{whiteSpace: 'nowrap'}}><strong>工程域 · 系统工程</strong></span> | `LLMOps`生产推理服务部署、灰度与运维监控 | 承接验收通过的模型制品；输出高可用在线推理服务与监控告警闭环 | 聚焦生产态稳定性、在线/灰度/`A/B`流量治理、弹性扩缩与日常服务运维监测 |
| <span style={{whiteSpace: 'nowrap'}}><strong>公共底座 · 资产中心</strong></span> | 四大仓库统一托管与制品晋级分发 | 汇聚数据、代码、工程/训推镜像与模型文件；向下游分发不可变制品 | 作为全链路唯一静态制品真值枢纽，承担版本锁定、安全准入、镜像晋级与全链路溯源 |
| <span style={{whiteSpace: 'nowrap'}}><strong>公共底座 · 推理集群</strong></span> | 测试集群与生产集群异构推理运行时底座 | 从资产中心拉取推理镜像并加载模型文件；对外暴露标准`HTTP`推理服务 | 严格隔离测试与生产算力故障域，兼容`GPU / NPU`等异构加速卡，实现无状态同构交付与高吞吐低延迟承载 |

## 训推平台三大建设路线选型

面对横跨数据工程、资产管理、开发训练、在线推理与成本治理的庞大功能版图，企业在启动训推一体平台建设时，究竟应当直接部署一套开源机器学习全家桶、让算法团队直接用原生命令行，还是走自研控制面与云原生底座分层组装路线？工业界目前主要演化出以下**三种典型平台建设架构**。

### 开源全栈套件直装架构

以社区知名度较高的**`Kubeflow`**（以及`ClearML`、`Polyaxon`、`Cube Studio`等）为代表，提供从在线`Notebooks`、分布式训练、超参搜索（`Katib`）、工作流（`Pipelines`）到模型服务（`KServe`）的一体化开源套件。

![以Kubeflow为代表的开源全栈机器学习平台架构：串联Spark数据预处理、Notebooks交互开发、Kubeflow Trainer分布式训练微调、Katib超参优化、Model Registry模型仓库与KServe推理服务](<../../../../600-训练微调/100-开发训练平台/assets/AI模型开发训练平台开源项目调研/image.webp>)

- **架构特点**：功能概念开箱即有；但整套系统强耦合大量外围重量级依赖（如`Kubeflow`深度绑定`Istio`服务网格与`Dex`认证，单层`Profile`命名空间难以贴合企业“多部门/虚拟团队—多队列—多集群”复杂治理诉求），对多轨`RDMA`注解、共享盘身份对齐及细粒度队列配额的二次改造牵一发而动全身。
- **适用场景**：**缺乏专职平台建设投入、集群规模较小且仅需单集群标准化环境快速验证的科研团队**。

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

- **架构特点**：零上层业务平台建设负担，白盒透明度高；代价是将底层数百行`Pod`容器规格、`Multus`网卡声明、存储路径与通信环境变量复杂度原原本本暴露给算法人员，且缺失跨集群统一配额账本、提交前预检与细粒度成本审计。
- **适用场景**：**全员兼具深厚系统工程功底的十余人极客预训练小团队，或平台建设早期的内部种子验证阶段**。

### 自研控制面加云原生底座引擎架构

采用“**上层自研企业级业务控制面 + 下层按需选配`CNCF / Kubeflow`精品底座引擎**”的分层解耦组装范式——摒弃重型开源全家桶臃肿的外壳与外围网格包袱，在下层精选成熟稳固的云原生调度与运行时算子（如`Volcano v1.15+`批调度器、`Kubeflow Trainer`、`KubeRay`、`Kthena v1.1.0`无状态推理编排引擎），在上层结合企业多租户组织与治理诉求自主研发业务控制面，对外统一收口`Web`管理门户、`CLI / Agent Skill`一等操作面以及数据处理、资产、训推与成本治理等核心业务编排能力。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 18, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph SelfBuilt ["<span style='white-space:nowrap'><b>上层：自研企业级业务控制面</b>（五大核心业务子平台 + 多租治理与 FinOps 横向中枢）</span>"]
        direction LR
        U0["<b>AI 数据处理模块</b><br/>语料配方 · 合成蒸馏与脱敏"]
        U1["<b>统一 AI 资产模块</b><br/>不可变血缘 · 双轨存储编排"]
        U2["<b>开发与分布式训练模块</b><br/>无卡工作台 · 拓扑预检与流水线"]
        U3["<b>模型评测与安全准入模块</b><br/>能力红队门禁 · Goodput 压测"]
        U4["<b>推理服务与 AI 网关模块</b><br/>无状态/PD 弹性 · 缓存语义路由"]
        U5["<b>多租治理与 FinOps 模块</b><br/>多集群队列配额 · 穿透成本归因"]
        U0 ~~~ U1 ~~~ U2 ~~~ U3 ~~~ U4 ~~~ U5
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
    class U0,U1,U2,U3,U4,U5 top;
    class O1,O2,O3,O4 bot;

    style SelfBuilt fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style OpenOperators fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

- **架构特点**：既避免了从零重写底层分布式调度器与训推运行时引擎的高风险，又彻底剥离了重型开源全家桶的外围网格包袱；上层控制面保持极短调用链与完全自主的演进掌控力，能够精准贴合企业多租户组织、多集群配额治理、提交前拓扑预检与成本审计诉求，并向算法研发人员屏蔽底层容器编排与多轨`RDMA`网络配置复杂度。
- **适用场景**：**百机千卡及以上规模、服务多个研发团队、需同时承载交互式开发、大规模分布式训练与`7×24`小时无状态在线推理的企业级主力智算平台**。

### 三大建设路线横向对比

上述三种平台建设架构在落地门槛、人机协同易用性、多集群适配能力与核心适用场景上的横向对比如下：

| 评估维度 | 开源全栈套件直装（如`Kubeflow`） | 云原生组件 + `GitOps`自助 | **自研控制面 + 云原生算子分层架构** |
| :---: | :---: | :---: | :---: |
| **初期落地门槛** | 中高<br/>（外围`Istio`等依赖链繁琐） | **极低**<br/>（装好算子即可用脚本提单） | 中等<br/>（下层复用成熟云原生算子，仅聚焦上层业务控制面建设） |
| **人机协同易用性** | 中等<br/>（通用原生界面偏工程化） | 低<br/>（需手写容器、挂载与网络细节） | **极高**<br/>（统一`Web`门户与`CLI/Skill`共享校验契约） |
| **多集群与千卡适配** | 弱<br/>（单集群基因重，深度定制难） | 依赖人工切换上下文与手工维护模板 | **极强**<br/>（原生支持多集群纳管与底层拓扑透明注入） |
| **核心适用场景** | **小规模单集群标准环境体验** | **极客型纯预训练精英小团队** | **企业级多租户千卡训推一体生产平台** |

:::info 延伸阅读
若需进一步查阅主流开源训练平台的功能矩阵与项目优劣势调研，可参考站内专题文档[开发训练平台概述](/ai/hpc-development-training-platform)与[模型开发训练开源项目对比分析](/ai/ml-platform-opensource-projects)。
:::

## 平台全栈服务与组件依赖全景

在锚定“上层自研企业级业务控制面 + 下层按需选配云原生底座算子”的分层建设路线后，下一步便是将上述双层抽象示意进一步展开为生产级全局架构蓝图——把支撑整座千卡智算平台运转的**多端接入与流量网关、自研业务控制面、有状态存储制品底座、多集群云原生算力数据面以及五维可观测侧翼**置于同一张工程视图中，厘清跨层依赖边界、通信协议与生产选型版本基线。

![企业级千卡训推一体平台全景架构：自顶向下贯通多角色统一入口与南北向流量网关层、统一大仓六大核心业务子平台与技术选型及公共控制底座、共享账本与双轨存储制品底座和多集群双通道通信桥接层、底层多集群云原生技术栈与智算数据面，以及纵向贯穿的五维可观测与硬件容错自愈侧翼](<assets/LLMOps平台全景与全局架构设计：双轨协同边界、建设路线选型与全栈组件基线/image-2.svg>)

### 跨平面服务依赖与四类正交交互链路

如全景架构所示，平台将全栈服务与开源组件严格收敛为**五大架构平面**，并通过四条职责正交的交互链路衔接成闭环，避免跨层紧耦合与单点级联雪崩：

1. **控制与声明式编排流（实线蓝）**：
   - 企业`OpenLDAP 2.6 + OIDC`目录向控制面提供统一身份认证与确定性非`root`数字`POSIX UID/GID`推导；
   - 前端`React 19`控制台与`Go 1.24+`编写的`platform-cli / Agent Skill`通过强类型`OpenAPI`契约调用平台业务控制面；
   - 控制面经编排防腐层（`WorkloadOrchestrator`）以`Server-Side Apply`幂等调谐各数据面集群的`Volcano Queue`及`VolcanoJob`、`TrainJob`、`RayJob`、`Argo Workflow`、`Kthena ModelServing`等标准`CRD`，同时向`Harbor`解析不可变`@sha256`摘要并向`XSKY XEOS`签发`S3`分片秒传预签名凭证。
2. **业务流量与制品数据流（实线绿）**：
   - 南北向在线推理`SSE`流式请求与`IDE / SSH`交互流量分别经`Envoy AI Gateway`及开发双网关**直达数据面容器**，绝不绕行平台业务控制面；
   - 制品与存储供给严守**训推状态分离铁律**——**训练与交互开发容器**通过`CSI`（动态读写`PVC`或跨空间影子静态只读`PV`）挂载`XSKY MeshFS`高速并行文件存储协同读写语料与断点，**在线推理容器**保持纯无状态免挂载共享网盘，于启动期从`XSKY XEOS`对象存储高并发拉取权重至节点本地`NVMe`缓存盘；
   - 容器镜像统一由节点`Dragonfly P2P`与`nydus-snapshotter`按`OCI 1.1 Referrer`块级按需懒加载。
3. **状态监听与事务对账流（虚线紫）**：
   - 控制面将关系型账本库（`MySQL 8.4 LTS`）作为唯一配置事实源，利用`InnoDB`行锁事务与**事务发件箱（`Transactional Outbox`）**保障配额与元数据变更不丢不重，并通过`30s`数据库轻量租约完成多副本选主；
   - 对下通过内网专线`mTLS`直连或跨边界反向`WebSocket`隧道维护裁剪版`SharedInformer`（启用`WatchList`流式冷启动、`TransformFunc`内存瘦身与`300ms`防抖双层限流），实时汇聚跨集群任务相位与`Volcano`队列已分配水位。
4. **五维遥测与故障自愈流（虚线橙）**：
   - 数据面`DCGM Exporter v4.x`、主机/`RDMA`网络、`Volcano`及推理引擎探针持续向`VictoriaMetrics`上报五维指标，终态多`Rank`日志与`GenAI`调用链分别归档至`Loki`与`OpenTelemetry`；
   - 控制面通过`MetricsQL / PromQL`拉取负载与利用率水位驱动**潮汐弹性扩缩、开发机四维判闲休眠及`5`分钟时间桶`FinOps`卡时计量**，同时接收`Alertmanager v0.28+`推送的致命硬件故障（如`GPU Xid 74/79`、双比特`ECC`）`Webhook`，冻结受影响任务快照并自动联动集群执行节点`Cordon`封锁隔离。

### 核心服务与开源组件选型版本基线

基于`Ubuntu 26.04 LTS`宿主机基线，平台遵循“业务控制面自研可控、基础设施底座精选云原生标准组件”的原则锁定各层生产版本。

#### 接入网关、控制面与存储制品基线

| <span style={{whiteSpace: 'nowrap'}}><strong>所属架构层</strong></span> | <span style={{whiteSpace: 'nowrap'}}><strong>核心服务与组件</strong></span> | <span style={{whiteSpace: 'nowrap'}}><strong>平台选型版本</strong></span> | 在训推平台中的核心定位与跨组件协作机制 |
| :---: | :--- | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>接入与网关层</strong></span> | 企业身份目录服务 | `OpenLDAP 2.6` + `OIDC` | 统一单点登录与组织同步，直接提取`uidNumber / gidNumber`推导全局非`root`数字身份对齐共享网盘内核权限 |
| **接入与网关层** | 统一门户与`CLI / Skill` | `React 19` + `Go 1.24+` | 提供动态菜单`Web`控制台与一等公民`platform-cli / Agent Skill`，共享`OpenAPI`契约与高危写操作确认门禁 |
| **接入与网关层** | 交互式开发双网关 | 自研`Go`七层泛域名代理 + 四层`SSH`网关 | 免`NodePort`暴露转发`JupyterLab / code-server`流量，并在唯一`:2222`端口按握手身份复用直通本地`IDE` |
| **接入与网关层** | 企业级流式`AI`网关 | `Envoy AI Gateway v1.3.0` + `Semantic Router v0.3+` | 承载高并发`SSE`流式转发、虚拟`API Key`与`TPM`限流，经`ExtProc`执行混合模型语义分诊与`KV`前缀亲和路由 |
| **业务控制面** | 模块化业务控制面宿主 | `Go 1.24+` + `GoFrame v2` + `client-go v0.35.0` | 单一`Monorepo`大仓内聚各业务与治理模块；依托`GoFrame ORM/gcron`承接账本与分治调度，经`Server-Side Apply`与瘦身`Informer`双通道纳管多集群 |
| **存储制品底座** | 关系型元数据与账本库 | `MySQL 8.4 LTS` | 平台唯一配置真值库，基于`InnoDB`行锁承载多租`RBAC`、配额账本、`Outbox`发件箱、成本流水与`30s`轻量选主租约 |
| **存储制品底座** | 容器镜像与加速转换中心 | `Harbor v2.14+` + `acceld v0.2+` | 托管预置与在线差量固化的`OCI`镜像（后端挂接`XSKY XEOS`），经`Webhook`异步转换`Nydus`索引并挂载`OCI 1.1 Referrer` |
| **存储制品底座** | `S3`对象存储制品底座 | `XSKY XEOS` | 兼容标准`S3`协议的全量数据集快照、百`GB`级模型权重（`SHA-256 CAS`分片秒传）及镜像层持久事实源，供无状态推理拉取 |
| **存储制品底座** | 高性能并行文件存储 | `XSKY MeshFS` | 提供`TB/s`级高吞吐共享网盘，经标准`CSI`（`csi.fs.xsky.com`）动态`PVC`与跨空间影子只读`PV`专供**训练与开发**协同读写 |

:::tip 存储底座选型说明
文中涉及的`XSKY`相关存储方案（`XSKY XEOS`对象存储与`XSKY MeshFS`高性能并行文件存储）均是当前笔者所在公司的落地实践。由于平台控制面与算力数据面仅面向标准`S3`协议及`POSIX`（或`Kubernetes CSI`）存储接口解耦集成，实际落地时可完全按需替换为开源方案：对象存储侧可选用`Ceph RGW`、`MinIO`等兼容`S3`的组件，并行文件存储侧可选用`Lustre`、`DeepSeek 3FS`，或在中小规模场景下采用对象存储搭配`JuiceFS`本地`NVMe`分布式缓存的轻量组合（详见[存储架构选型篇](/ai/thousand-gpu-cluster/ai-storage-io-profile-and-parallel-fs-architecture)）。
:::

#### 云原生数据面与全栈可观测基线

| <span style={{whiteSpace: 'nowrap'}}><strong>所属架构层</strong></span> | <span style={{whiteSpace: 'nowrap'}}><strong>核心服务与组件</strong></span> | <span style={{whiteSpace: 'nowrap'}}><strong>平台选型版本</strong></span> | 在训推平台中的核心定位与跨组件协作机制 |
| :---: | :--- | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>集群与调度层</strong></span> | `Kubernetes`与独立`etcd` | `Kubernetes v1.35.0` + `etcd v3.5.x` | 部署于`PLP`企业级`NVMe`盘位并完成大规模控制面限流调优；原生提供`WatchList`流式同步与`GA`稳定版`DRA`原语 |
| **集群与调度层** | 智能批调度与重调度引擎 | `Volcano v1.15+` | 全内存`Session`执行层级/正交`Queue`借还与成组抢占、`PodGroup Gang`成组、`DRA`配额、`HyperNode`拓扑聚拢、`Binpack/Spread`及碎卡腾退 |
| **集群与调度层** | `GPU`切分与动态资源分配 | `HAMi v2.11.x` + `nvidia-dra-driver-gpu v25.12.0` | `HAMi`在用户态劫持`CUDA`实现`MB`级显存软切卡，协同硬件级`MIG`与原生`K8s DRA CEL`表达式完成同`NUMA`对齐分配 |
| **数据处理层** | 分布式语料提纯与合成标注栈 | `Data-Juicer` + `MinerU` + `Distilabel / Argilla` | 依托`KubeRay`协同通用`CPU`池与潮汐`GPU`池执行文档解析、清洗去重、合成蒸馏与协同标注，向资产库交付不可变快照 |
| **训推算子层** | 模型自动化流水线引擎 | `Argo Workflows v4.0+` | 通过原生`resource`模板声明式串联微调、对齐与并发评测质量门禁，依托`XSKY MeshFS`共享网盘目录指针实现零拷贝交接 |
| **训推算子层** | 分布式训练与异构后训练算子 | `Kubeflow Trainer v2.1.0` + `KubeRay v1.5.1` | `Trainer`编排`PyTorch 2.7 / Megatron`多机同步训练，`KubeRay`联动`Volcano`编排`GRPO / RLHF`多角色异构后训练 |
| **训推算子层** | 无状态与`PD`分离推理栈 | `Kthena v1.1.0` + `vLLM` / `SGLang` | 纯无状态免挂共享网盘运行；`Kthena`联动`Volcano subGroup`与叶交换机拓扑编排分离式实例，引擎内经`NIXL / Mooncake RDMA`直传`KV Cache` |
| **节点运行时层** | 容器运行时与`P2P`懒加载 | `containerd v2.0.x` + `Dragonfly v2.2+` + `Nydus v2.3+` | 开启`CDI`与锁页内存；本机`:4001`透明劫持拉取请求，经`Seed Peer`树状分流与`RAFS v6`块级按需懒加载消除千卡冷启动风暴 |
| **节点运行时层** | 双平面容器网络与硬件`Operator` | `Cilium v1.17.2` + `Multus v4.1.4` + `GPU Op v26.3.0` + `Net Op v26.4.0` | `Cilium`提供`eth0`带内管理网（承载`Rendezvous`握手），`Multus + NV-IPAM v0.3.6`与双`Operator`（基于宿主机`R595 + DOCA-OFED`）注入`GPU`与八轨`RDMA`网口 |
| **全栈可观测层** | 五维指标监控与告警引擎 | `VictoriaMetrics` + `Alertmanager v0.28+` + `DCGM Exporter v4.x` | 抓取芯片`SM/ECC/Xid`、`RDMA PFC/光衰`、队列与推理指标；向控制面提供`MetricsQL/PromQL`计量查询并推送硬件故障`Webhook`触发自动隔离 |
| **全栈可观测层** | 多`Rank`日志、追踪与看板 | `Grafana Loki v3.x` + `OpenTelemetry v0.120+` + `Grafana v11+` | 承接终态训练百`Rank`持久化日志检索，采集`AI`网关`GenAI`流式`Token`调用审计，统一渲染机柜与交换机物理拓扑诊断大盘 |

## 总结

站在平台软件工程的起点厘清`LLMOps`全局版图、建设路线选型与全栈组件架构，是保障后续控制面与各业务子平台高内聚演进的顶层基石：

1. **围绕四大核心物料打通五大核心业务子平台飞轮**：以数据、镜像、代码、模型权重的不可变流转为主轴，串联多源数据处理、统一资产治理、有盘交互开发与分布式训练、独立模型评测与安全准入，以及无共享网盘的无状态在线推理与`AI`网关五大业务域，并通过线上反馈回流与横向`FinOps`归因驱动持续迭代。
2. **以双轨协同架构衔接`LLMOps`与`DevOps`工程体系**：通过需求双轨拆解异步解耦应用与模型迭代节奏，划清软件工程、数据工程、模型工程与系统工程**四大工程分工域**，并以**资产中心**（静态制品枢纽）与**双隔离推理集群**（动态算力底座）两大公共底座解耦训推状态与服务汇合边界。
3. **锚定“自研控制面 + 云原生底座算子”分层建设路线**：摒弃重型开源全家桶的外围网格耦合与纯手工拼写`YAML`的高门槛，在上层自主研发贴合企业治理诉求的业务控制面与`Web / CLI / Skill`统一操作面，在下层按需组装`Volcano`、`Kubeflow Trainer`、`KubeRay`与`Kthena`成熟算子。
4. **定型五平面全栈依赖边界与生产组件版本基线**：以`MySQL 8.4 LTS`账本库、`Harbor`（含`Nydus`加速索引）、`XSKY XEOS`对象存储与`XSKY MeshFS`并行文件存储构筑持久底座，严守“训练与开发挂载共享网盘、在线推理纯无状态免挂共享网盘”及“数据流量直达容器、控制编排幂等调谐、状态防抖汇聚、五维遥测闭环自愈”四条正交交互链路。

## 参考资料

- [Kubeflow Architecture & Cloud-Native AI Platform Ecosystem](https://www.kubeflow.org/docs/started/architecture/)
- [CNCF Cloud Native Artificial Intelligence (CNAI) Whitepaper](https://tag-runtime.cncf.io/wgs/cnai/)
- [CNCF Volcano: Cloud-Native Batch Scheduling System for AI/ML Workloads](https://volcano.sh/en/docs/)
- [Kubernetes v1.35 Release Notes & Production Best Practices](https://kubernetes.io/blog/)
- [Understanding LLMOps: Lifecycle, Reference Architecture, and Operational Boundaries](https://www.nvidia.com/en-us/glossary/llmops/)
