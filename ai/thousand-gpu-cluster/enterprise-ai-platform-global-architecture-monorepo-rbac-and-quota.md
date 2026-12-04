---
title: "38 | 企业级训推一体平台全局架构设计：多集群解耦、大仓模块化与多租配额治理"
url: "https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-platform-global-architecture-monorepo-rbac-and-quota"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-platform-global-architecture-monorepo-rbac-and-quota.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台研发：训推一体平台架构设计与工程实现 / 5.1 平台全局架构与控制面底座设计"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-04"
description: "单集群紧耦合或碎片化多仓控制面，在协同十余类云原生组件与纳管多算力池时极易陷入依赖混乱、爆炸半径扩散与配额失准。梳理全栈服务组件依赖全景与选型版本基线，阐述多集群解耦、大仓模块化、多租RBAC及Volcano配额双向同步实现。"
keywords: ["千卡集群实战", "训推一体平台", "平台全局架构", "控制面与数据面分离", "Monorepo大仓架构", "模块化单体架构", "AI Agent自闭环研发", "多集群解耦纳管", "反向隧道Agent", "多租户架构", "RBAC权限控制", "配额双向同步", "超额入队防阻塞", "Volcano队列治理", "事务发件箱Outbox", "Server-Side Apply", "数据库租约选主", "Harbor镜像中心", "VictoriaMetrics监控", "组件选型基线"]
---

# 38 | 企业级训推一体平台全局架构设计：多集群解耦、大仓模块化与多租配额治理

## 平台全栈服务与组件依赖全景

在[LLMOps全景与云原生平台底层运行原理](https://johng.cn/ai/thousand-gpu-cluster/llmops-panorama-and-distributed-task-execution-lifecycle)中，我们明确了企业级训推一体平台应采用“自研业务控制面 + 云原生底座算子”的分层建设路线，并拆解了单次分布式任务的底层运行全链路。进入平台全局架构设计阶段，首要任务是跳出单一模块视角，将支撑整座千卡智算平台运转的**自研控制面服务、有状态存储制品底座、多集群云原生算力调度算子以及五维可观测组件**置于同一张工程蓝图中，厘清各组件间的依赖边界、通信协议与生产选型版本基线。

![企业级千卡训推一体平台服务与组件依赖全景架构：自顶向下贯通统一接入与南北向流量网关层、共享账本与镜像存储制品底座、统一大仓无状态业务控制面、多集群云原生智算数据面以及纵向贯穿的五维可观测与硬件故障自愈侧翼](https://johng.cn/assets/images/image-2a30ed97ec7ccabd01dbbe9b35929814.webp)

### 跨平面服务依赖与核心交互机制

如全景架构所示，平台将全栈服务与开源组件严格收敛为**五大职责域**，并通过四类正交交互链路衔接成闭环，避免跨层紧耦合与单点雪崩：

1. **控制与声明式编排流（实线蓝）**：企业`OpenLDAP 2.6 + OIDC`目录向控制面提供统一身份认证与确定性非`root`数字`POSIX UID/GID`推导；前端`React 19`控制台与`Go 1.24+`编写的`platform-cli / Agent Skill`通过强类型`OpenAPI`契约调用大仓控制面；控制面经编排防腐层（`WorkloadOrchestrator`）以`Server-Side Apply`幂等调谐各数据面集群的`Volcano Queue`及`VolcanoJob`、`TrainJob`、`RayJob`、`Argo Workflow`、`Kthena ModelServing`等标准`CRD`，同时向`Harbor`解析不可变`@sha256`摘要并向`XSKY XEOS`签发`S3`分片秒传预签名凭证。
2. **业务流量与制品数据流（实线绿）**：南北向在线推理`SSE`流式请求与`IDE / SSH`交互流量分别经`Envoy AI Gateway`及开发双网关**直达数据面容器**，绝不绕行平台业务控制面；制品与存储供给严守**训推状态分离铁律**——**训练与交互开发容器**通过`CSI`（动态读写`PVC`或跨空间影子静态只读`PV`）挂载`XSKY MeshFS`高速并行文件存储协同读写语料与断点，**在线推理容器**保持纯无状态免挂载共享网盘，于启动期从`XSKY XEOS`对象存储高并发拉取权重至节点本地`NVMe`缓存盘；容器镜像统一由节点`Dragonfly P2P`与`nydus-snapshotter`按`OCI 1.1 Referrer`块级按需懒加载。
3. **状态监听与事务对账流（虚线紫）**：控制面将关系型账本库（`MySQL 8.4 LTS`）作为唯一配置事实源，利用`InnoDB`行锁事务与**事务发件箱（`Transactional Outbox`）**保障配额与元数据变更不丢不重，并通过`30s`数据库轻量租约完成多副本选主；对下通过内网专线`mTLS`直连或跨边界反向`WebSocket`隧道维护裁剪版`SharedInformer`（启用`WatchList`流式冷启动、`TransformFunc`内存瘦身与`300ms`防抖双层限流），实时汇聚跨集群任务相位与`Volcano`队列已分配水位。
4. **五维遥测与故障自愈流（虚线橙）**：数据面`DCGM Exporter v4.x`、主机/`RDMA`网络、`Volcano`及推理引擎探针持续向`VictoriaMetrics`上报五维指标，终态多`Rank`日志与`GenAI`调用链分别归档至`Loki`与`OpenTelemetry`；控制面通过`MetricsQL / PromQL`拉取负载与利用率水位驱动**潮汐弹性扩缩、开发机四维判闲休眠及`5`分钟时间桶`FinOps`卡时计量**，同时接收`Alertmanager v0.28+`推送的致命硬件故障（如`GPU Xid 74/79`、双比特`ECC`）`Webhook`，冻结受影响任务快照并自动联动集群执行节点`Cordon`封锁隔离。

### 核心服务与开源组件选型版本基线

基于`Ubuntu 26.04 LTS`宿主机基线，按“控制面自研可控、底座精选开源标准组件”原则锁定各层组件版本。

#### 接入网关、控制面与存储制品基线

| <span style={{whiteSpace: 'nowrap'}}><strong>所属架构层</strong></span> | <span style={{whiteSpace: 'nowrap'}}><strong>核心服务与组件</strong></span> | <span style={{whiteSpace: 'nowrap'}}><strong>平台选型版本</strong></span> | 在训推平台中的核心作用与跨组件交互方式 |
| :---: | :--- | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>接入与网关层</strong></span> | 企业身份目录服务 | `OpenLDAP 2.6` + `OIDC` | 统一单点登录与组织同步，直接读取目录中的`uidNumber / gidNumber`推导全局非`root`数字身份以对齐共享网盘内核权限 |
| **接入与网关层** | 统一门户与`CLI / Skill` | `React 19` + `Go 1.24+` | 提供多模块动态菜单`Web`控制台与一等公民`platform-cli / Agent Skill`，共享`OpenAPI`校验契约与写操作确认门禁 |
| **接入与网关层** | 交互式开发双网关 | 自研`Go`七层泛域名代理 + 四层`SSH`网关 | 免`NodePort`暴露转发`JupyterLab / code-server`流量，在唯一`:2222`端口按连接身份复用直通本地`IDE` |
| **接入与网关层** | 企业级流式`AI`网关 | `Envoy AI Gateway v1.3.0` + `Semantic Router v0.3+` | 承载高并发`SSE`流式转发、虚拟`API Key`与`TPM`限流，通过`ExtProc`执行混合模型语义分诊与`KV`前缀亲和路由 |
| **业务控制面** | 大仓模块化后端与云原生底座 | `Go 1.24+` + `client-go v0.35.0` | 单一`Monorepo`内聚治理、资产、开发、训推与`FinOps`模块；经`Server-Side Apply`与瘦身`Informer`双通道纳管多集群 |
| **存储制品底座** | 关系型元数据与账本库 | `MySQL 8.4 LTS` | 平台唯一配置真值库，基于`InnoDB`行锁承载多租`RBAC`、配额账本、`Outbox`发件箱、卡时/`Token`流水与`30s`轻量选主锁表 |
| **存储制品底座** | 容器镜像与加速转换中心 | `Harbor v2.14+` + `acceld v0.2+` | 托管预置与容器差量固化的`OCI`镜像（后端挂接`XSKY XEOS`），经`Webhook`异步转换`Nydus`索引并挂接`OCI 1.1 Referrer` |
| **存储制品底座** | `S3`对象存储制品底座 | `XSKY XEOS` | 兼容标准`S3`协议的全量数据集快照、百`GB`级模型权重（`SHA-256 CAS`预签名分片秒传）及镜像层持久事实源，供无状态推理并发拉取 |
| **存储制品底座** | 高性能并行文件存储 | `XSKY MeshFS` | 提供`TB/s`级高吞吐共享网盘，通过标准`CSI`（`csi.fs.xsky.com`）动态`PVC`与跨空间影子只读`PV`专供**训练与交互开发**协同读写代码与断点 |

:::tip 存储底座选型说明
文中涉及的`XSKY`相关存储方案（`XSKY XEOS`对象存储与`XSKY MeshFS`高性能并行文件存储）均是当前笔者所在公司的落地实践。由于平台控制面与算力数据面仅面向标准`S3`协议及`POSIX`（或`Kubernetes CSI`）存储接口解耦集成，相关同学在实际落地时可完全按需考虑开源方案：对象存储侧可选用`Ceph RGW`、`MinIO`等兼容`S3`的开源组件，并行文件存储侧可选用`Lustre`、`DeepSeek 3FS`，或在中小规模场景下采用对象存储搭配`JuiceFS`本地`NVMe`分布式缓存的轻量组合（详见[存储架构选型篇](https://johng.cn/ai/thousand-gpu-cluster/ai-storage-io-profile-and-parallel-fs-architecture)）。
:::

#### 云原生数据面与全栈可观测基线

| <span style={{whiteSpace: 'nowrap'}}><strong>所属架构层</strong></span> | <span style={{whiteSpace: 'nowrap'}}><strong>核心服务与组件</strong></span> | <span style={{whiteSpace: 'nowrap'}}><strong>平台选型版本</strong></span> | 在训推平台中的核心作用与跨组件交互方式 |
| :---: | :--- | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>集群与调度层</strong></span> | `Kubernetes`与独立`etcd` | `Kubernetes v1.35.0` + `etcd v3.5.x` | 部署于`PLP`企业级`NVMe`盘位并完成大规模控制面限流调优；原生提供`WatchList`流式同步与`GA`稳定版`DRA`原语 |
| **集群与调度层** | 智能批调度与重调度引擎 | `Volcano v1.15+` | 全内存`Session`执行层级/正交`Queue`借还与成组抢占、`PodGroup Gang`成组、`DRA`队列配额、`HyperNode`拓扑聚拢、`Binpack/Spread`及双轨碎卡腾退 |
| **集群与调度层** | `GPU`切分与动态资源分配 | `HAMi v2.11.x` + `nvidia-dra-driver-gpu v25.12.0` | `HAMi`在用户态劫持`CUDA`实现`MB`级显存软切卡，协同硬件级`MIG`与原生`K8s DRA CEL`表达式完成同`NUMA`对齐分配 |
| **训推算子层** | 模型自动化流水线引擎 | `Argo Workflows v4.0+` | 通过原生`resource`模板声明式串联微调、强化学习对齐与扇出并发评测质量门禁，依托`XSKY MeshFS`共享网盘指针实现零拷贝交接 |
| **训推算子层** | 分布式训练与异构后训练算子 | `Kubeflow Trainer v2.1.0` + `KubeRay v1.5.1` | `Trainer`编排`PyTorch 2.7 / Megatron`多机同步训练，`KubeRay`联动`Volcano`编排`GRPO / RLHF`多角色异构后训练 |
| **训推算子层** | 无状态与`PD`分离推理栈 | `Kthena v1.1.0` + `vLLM` / `SGLang` | 纯无状态免挂共享网盘运行；`Kthena`联动`Volcano subGroup`与同叶交换机拓扑编排`1P1D`分离实例，引擎内经`NIXL / Mooncake RDMA`直传`KV Cache` |
| **节点运行时层** | 容器运行时与`P2P`懒加载 | `containerd v2.0.x` + `Dragonfly v2.2+` + `Nydus v2.3+` | 开启`CDI`与锁页内存；本机`:4001`透明劫持拉取请求，经`Seed Peer`树状分流与`RAFS v6`块级按需懒加载消除千卡冷启动风暴 |
| **节点运行时层** | 双平面容器网络与硬件`Operator` | `Cilium v1.17.2` + `Multus v4.1.4` + `GPU Op v26.3.0` + `Net Op v26.4.0` | `Cilium`提供`eth0`带内管理网（承载`Rendezvous`握手），`Multus + NV-IPAM v0.3.6`与双`Operator`（基于宿主机`R595 + DOCA-OFED`）注入`GPU`与八轨无损`RDMA`网口 |
| **全栈可观测层** | 五维指标监控与告警引擎 | `VictoriaMetrics` + `Alertmanager v0.28+` + `DCGM Exporter v4.x` | 抓取芯片`SM/ECC/Xid`、`RDMA PFC/光衰`、队列与推理指标；向控制面提供`MetricsQL/PromQL`计量查询并推送硬件故障`Webhook`触发自动封锁 |
| **全栈可观测层** | 多`Rank`日志、追踪与看板 | `Grafana Loki v3.x` + `OpenTelemetry v0.120+` + `Grafana v11+` | 承接终态训练百`Rank`持久化日志检索，采集`AI`网关`GenAI`流式`Token`调用审计，统一渲染机柜与交换机物理拓扑诊断大盘 |

## 顶层多集群架构选型对比

看清全栈服务版图与跨组件依赖链路后，平台顶层架构设计的第一个关键取舍，便是如何组织统一业务控制面与底层算力集群的拓扑关系。一旦进入规模化生产阶段，**中大型企业的智算基础设施几乎不会永远只停留在单一一套`Kubernetes`集群内**：

- **工作负载属性与存储网络隔离**：大规模分布式训练集群通常配备跨机高速`RDMA`互联并挂载机房本地高速共享网盘；而在线推理服务全部采用不挂载共享网盘的无状态弹性架构，常独立部署于面向高并发南北向流量优化的推理集群甚至跨机房多活集群；
- **控制面爆炸半径与变更维护窗口解耦**：底层算力集群常因内核升级、网卡驱动迭代或大规模调度压测需要阶段性维护；若平台门户、认证鉴权与配额账本与某套业务算力集群捆绑部署，单集群抖动就会令全公司研发团队彻底断服。

因此，平台顶层架构设计的首要命题，是在**三种主流多集群管控架构**之间做出契合训推业务特征的技术取舍。

![训推一体平台三大顶层多集群架构对比：横向拆解单集群紧耦合单体架构、Karmada中心联邦API拦截分发架构，以及独立业务控制面配合直连与反向隧道双通道纳管多智算数据面的解耦架构](https://johng.cn/assets/images/image-1-d6aa8a2ba9d97c878bd8c6b6988657f0.webp)

### 单集群紧耦合架构

将平台前端、后端控制面、业务数据库与镜像仓库直接同训练、推理`Pod`混部在同一套`Kubernetes`集群内，后端直接通过`InClusterConfig`读写本集群`APIServer`。

- **架构特点**：网络链路最短、初期原型搭建极快；但业务管控面与算力数据面共享故障爆炸半径，且数据模型默认假设全局只有一个集群上下文，后续接入第二套算力集群时几乎需要推倒重构库表唯一键与客户端适配层。
- **适用场景**：**算力规模较小、单一机房且短期无多集群扩展计划的早期团队内部验证环境**。

### 中心联邦API拦截分发架构

以`CNCF`开源项目**`Karmada`**为代表，在多套底层成员集群之上架设中心联邦`APIServer`，由联邦控制器按分发策略（`PropagationPolicy`）将标准`Kubernetes`资源自动拆解同步至下属集群。

- **架构特点**：声明式多集群多活容灾能力强，非常适合无状态在线推理`Deployment`跨机房按权重切分流量；但在强绑定机房本地高速共享网盘（`TB`级训练数据不会跨城实时复制）以及需要精细感知单集群`Volcano`队列借还水位与整机资源形状的分布式训练场景下，联邦抽象层反而容易遮蔽底层拓扑与排队细节。
- **适用场景**：**跨地域无状态在线推理服务多活分发，或通用云原生应用多集群统一编排场景**。

### 独立业务控制面加多数据面双通道解耦架构

将**无状态统一业务控制面（`Control Plane`）**与**多套智算`Kubernetes`数据面（`Data Plane`）**彻底解耦：控制面与关系型数据库独立高可用部署，底层每一座训练集群、混部集群或无状态推理集群均作为纯粹的算力数据面注册接入，并同时支持**内网专线直连**与**跨边界反向隧道`Agent`**两种通信通道：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 28, "rankSpacing": 58, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph MgmtPlane ["<span style='white-space:nowrap'><b>统一业务控制面</b>（无状态多副本部署 · 独立于算力集群故障域）</span>"]
        direction LR
        M1["<b>统一接入层</b><br/>Web 控制台 / CLI &amp; Skill<br/>只读 OpenAPI / Webhook"]
        M2["<b>大仓模块化核心服务</b><br/>权限 / 集群配额<br/>资产 / 训推编排"]
        M3["<b>MySQL 8.4 LTS 账本库</b><br/>业务元数据 / 发件箱<br/>轻量选主租约"]
        M1 <--> M2 <--> M3
    end

    subgraph ChA ["<span style='white-space:nowrap'><b>双模连接通道 A · 内网直连</b></span>"]
        direction LR
        C1["<b>mTLS 直连 kube-apiserver</b><br/>同城 / 内网主力算力池 · 低延迟专线直连"]
    end

    subgraph ChB ["<span style='white-space:nowrap'><b>双模连接通道 B · 跨边界隧道</b></span>"]
        direction LR
        C2["<b>Cluster Agent 反向 WebSocket 隧道</b><br/>跨机房 / 受限网络算力池 · 免开入向端口"]
    end

    subgraph DirectPool ["<span style='white-space:nowrap'><b>内网直连智算数据面集群</b>（强绑定高速网盘与 RDMA）</span>"]
        direction LR
        D1["<b>训练数据面集群</b><br/>Volcano v1.15+ + RDMA<br/>挂载 MeshFS 共享网盘"]
        D2["<b>训推潮汐混部集群</b><br/>在线与离线分队列<br/>受控潮汐混部"]
        D1 ~~~ D2
    end

    subgraph TunnelPool ["<span style='white-space:nowrap'><b>跨边界智算数据面集群</b>（免入向端口）</span>"]
        direction LR
        D3["<b>在线推理数据面集群</b><br/>纯无状态弹性推理服务<br/>无共享网盘挂载 · 跨机房多活"]
    end

    MgmtPlane ==>|"<span style='white-space:nowrap'>Multi-Cluster Adapter · 内网直连路由</span>"| ChA
    MgmtPlane ==>|"<span style='white-space:nowrap'>Multi-Cluster Adapter · 反向隧道路由</span>"| ChB
    ChA ==>|"<span style='white-space:nowrap'>专线 mTLS 声明式下发与 Watch</span>"| DirectPool
    ChB <==>|"<span style='white-space:nowrap'>Agent 主动外呼注册反向长连接</span>"| TunnelPool

    classDef ctrl fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef chanA fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef chanB fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef data fill:#FFFFFF,stroke:#475569,stroke-width:1.5px,color:#0F172A;
    classDef infer fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;

    class M1,M2,M3 ctrl;
    class C1 chanA;
    class C2 chanB;
    class D1,D2 data;
    class D3 infer;

    style MgmtPlane fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style ChA fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style ChB fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style DirectPool fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#1E293B;
    style TunnelPool fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

- **架构特点**：控制面不占用任何计算节点资源且彻底隔离单集群维护故障域；直接感知每座训练集群的本地共享网盘路径契约与`Volcano`队列状态，同时支持跨网络边界纳管纯无状态在线推理集群。
- **适用场景**：**需要统一纳管多套分布式训练池与无状态在线推理池的企业级千卡训推一体平台**。

| 对比维度 | 单集群紧耦合架构 | 中心联邦分发架构（`Karmada`） | **独立控制面 + 多数据面双通道解耦架构** |
| :---: | :--- | :--- | :--- |
| **故障爆炸半径** | 高（单集群异常导致全局门户不可用） | 低（中心联邦面独立） | **极低（控制面与各算力集群完全隔离）** |
| **训练本地共享网盘与队列契合度** | 高（仅限本集群内部） | 偏弱（易遮蔽单池拓扑与排队细节） | **极高（精准区分有盘训练池与无盘无状态推理池）** |
| **跨网络边界纳管能力** | 不支持 | 支持`Pull`模式`Agent` | **原生支持直连与反向隧道双通道混用** |
| **核心适用边界** | **小规模单池快速原型** | **跨地域无状态服务多活分发** | **多集群企业级千卡训推一体生产平台** |

## 大仓模块化架构与功能概要

确定控制面与数据面解耦后，平台软件工程面临第二个核心架构抉择：**平台自身的训练、推理、资产、运维与权限等众多能力，究竟应当拆分成多个独立代码仓库的微服务，还是采用统一大仓（`Monorepo`）下的模块化架构**？

![统一大仓Monorepo模块化架构与高可用控制面设计：对比碎片化多仓微服务痛点与Monorepo赋能AI Agent全链路自闭环，展示五大统一业务功能域及单向契约、按需启停、防N+1查询与数据库轻量租约选主四大高可用守则](https://johng.cn/assets/images/image-2-d1c8dbcd299fa33d04600a21a75fd060.webp)

### 为什么摒弃独立微服务而统一采用大仓模块化架构

早期不少团队照搬超大规模互联网C端经验，将训推平台拆成十余个独立仓库的微服务（如独立的训练服务仓库、推理服务仓库、资产服务仓库、配额服务仓库）。在真实的企业`AI Infra`研发与`AI Agent`辅助编程时代，这种碎片化多仓微服务模式暴露出严重弊病：

1. **用户体验割裂与跨服务分布式事务泥潭**：对算法团队与`SRE`而言，训推一体平台在前端交互上本就应当是一套高度连贯的**统一系统**；若底层强行拆成多个独立微服务，一次“校验团队队列配额 → 绑定模型制品版本 → 提交任务并记录审计日志”的常规操作就会演变为跨四个服务的`RPC`长链路与分布式一致性难题。
2. **打断`AI Coding Agent`自闭环研发上下文**：当使用`Claude Code`、`Codex`或`Cursor`等智能体推进特性迭代时，独立多仓会导致后端`API`定义、跨模块服务契约、前端`TypeScript`页面、命令行`CLI`以及`E2E`验收脚本散落在不同`Git`仓库中；智能体无法在单一上下文中感知接口变更对上下游的完整影响，测试与部署衔接被迫退回人工拼凑。

因此，现代训推平台研发强烈推荐采用**统一大仓（`Monorepo`）模块化架构**——所有业务服务、前端页面、命令行客户端、云原生`Informer`适配底座与自动化测试统一在一个代码仓库内维护；**前端呈现为一套统一的控制台系统，底层处于同一个大仓内职责边界清晰的不同代码模块**：

```text
ai-platform-monorepo/
├── AGENTS.md & .agents/rules/    # 统一架构、API契约、前后端与测试门禁规范（AI Agent 唯一事实入口）
├── openspec/                     # 需求提案、技术设计、增量规格与任务追踪
├── apps/
│   ├── frontend/                 # 统一 React 19 控制台系统（按权限与模块开关动态渲染菜单）
│   └── backend/                  # Go 1.24+ 模块化控制面宿主与 CLI
│       ├── cmd/platform-server/  # 统一控制面服务端入口（构建期可内嵌前端静态产物单一二进制交付）
│       ├── cmd/platform-cli/     # 面向开发者与外部 AI Agent 的一等公民命令行客户端
│       ├── api/                  # 按模块拆分的强类型 HTTP/OpenAPI 请求与响应 DTO 契约
│       └── internal/service/     # 高内聚业务代码模块（auth/team/cluster/queue/asset/devbox/training/inference/alert...）
├── hack/
│   ├── deploy/kind/              # 本地 kind + Volcano 模拟 GPU 集群一键拉起脚本
│   └── tests/                    # Playwright 端到端自动化测试与场景回放套件
└── Makefile                      # 统一契约代码生成、静态检查、Go 单测、E2E 验证与制品构建入口
```

在大仓模块化模式下，`AI Agent`可在同一仓库内读取`openspec/`设计规格、修改`api/`契约自动生成代码骨架、同步完成`apps/backend`模块逻辑与`apps/frontend`页面联调，并直接调用`make kind.up && make test.unit && make test.e2e`跑通真实`Kubernetes + Volcano`环境验证，真正形成**“设计 → 研发 → 测试 → 部署”全链路自闭环**，显著提升平台的开发与长期维护效率。

### 平台功能模块设计概要

在统一的控制台系统与`CLI`入口之下，平台按业务内聚度划分为五大功能域，底层依托公共云原生与可观测适配模块支撑。整体模块分层与单向依赖关系如下：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 540, "nodeSpacing": 18, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph L1 ["<span style='white-space:nowrap'><b>① 统一接入与横切治理层</b></span>"]
        direction LR
        Entry["<b>多端统一入口</b><br/>Web 控制台 · 平台 CLI &amp; Agent Skill<br/>机器间只读 OpenAPI · 告警 Webhook"]
        Gov["<b>平台治理模块群（iam / team / system / audit）</b><br/>OpenLDAP/OIDC 认证与 UID 映射 · 角色与虚拟团队守卫<br/>系统配置 · 通知网关与全入口操作审计"]
        Entry --> Gov
    end

    subgraph L2 ["<span style='white-space:nowrap'><b>② 核心工作负载与运营编排模块层</b></span>"]
        direction LR
        DevBox["<b>交互开发 (devbox)</b><br/>默认无卡 / 保活终端<br/>双网关 / 闲置回收"]
        Train["<b>分布式训练 (training)</b><br/>双模编排 / 提交预检<br/>阶段对账 / 实验关联"]
        Infer["<b>无状态推理 (inference)</b><br/>无盘弹性 / PD 分离<br/>流式路由与计费"]
        ObsBiz["<b>概览与告警 (overview / alert)</b><br/>跨集群水位快照<br/>训推任务冻结 / 故障归因"]
        DevBox ~~~ Train ~~~ Infer ~~~ ObsBiz
    end

    subgraph L3 ["<span style='white-space:nowrap'><b>③ 资产供给与算力资源治理模块层</b></span>"]
        direction LR
        Asset["<b>统一资产与配置模块（asset / template）</b><br/>数据引用与模型血缘 · 预置与固化镜像 · 多版本配置集"]
        ClusterQ["<b>集群节点与队列配额模块（cluster / node / queue）</b><br/>机房与多集群纳管 · 节点标签污点隔离 · 正交队列双向同步"]
        Asset ~~~ ClusterQ
    end

    subgraph L4 ["<span style='white-space:nowrap'><b>④ 底层公共技术支撑底座层</b></span>"]
        direction LR
        StoreCron["<b>持久化与选主调度底座</b><br/>db / locker / cron"]
        KubeBase["<b>多集群云原生适配底座</b><br/>kube / slim-informer（可选扩展 operator）"]
        ObsBase["<b>多集群可观测查询底座</b><br/>metrics / logsearch / event"]
        StoreCron ~~~ KubeBase ~~~ ObsBase
    end

    L1 ==>|"<span style='white-space:nowrap'>统一鉴权守卫 · 虚拟团队上下文 · 全入口操作审计</span>"| L2
    L2 ==>|"<span style='white-space:nowrap'>显式 Service 接口契约：消费资产模板 · 校验集群与队列配额</span>"| L3
    L3 ==>|"<span style='white-space:nowrap'>上层各业务与治理模块统一依赖：事务租约 · K8s 声明式调谐 · 可观测查询</span>"| L4

    classDef c1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c4 fill:#FFFFFF,stroke:#64748B,stroke-width:1.5px,color:#0F172A;

    class Entry,Gov c1;
    class DevBox,Train,Infer,ObsBiz c2;
    class Asset,ClusterQ c3;
    class StoreCron,KubeBase,ObsBase c4;

    style L1 fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style L2 fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
    style L3 fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style L4 fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.5px,color:#334155;
```

各功能域的核心模块职责概要如下表所示：

| 统一系统功能域 | 底层代码模块 | 核心功能与职责边界概要 |
| :---: | :--- | :--- |
| **开发与训练中心** | `devbox`、`training`、`template` | 提供默认`0-GPU`个人开发机（内置保活终端、`WebIDE`与`SSH`网关）、版本化训练模板与配置集、分布式训练提交前预检、阶段耗时拆解、闲置/低利用率卡时计量及`TensorBoard / W&B`实验关联 |
| **在线推理中心** | `inference`、`aigateway` | 编排无共享网盘挂载的无状态单机/多机分布式推理服务，管理分时段潮汐与队列深度弹性伸缩，提供多租`API Key`流式计费、前缀缓存亲和路由与灰度发布能力 |
| **统一资产中心** | `asset`、`image` | 维护预置与在线差量固化的容器镜像目录，管理`XSKY XEOS`分片秒传制品与不可变版本血缘，按训推场景分别编排训练侧`XSKY MeshFS`高速共享网盘只读投影与推理侧无状态权重拉取；不越界读取上游业务样本正文 |
| **算力运维中心** | `datacenter`、`cluster`、`node`、`queue`、`alert`、`overview` | 管理机房与多集群接入探测、节点标签污点维护与故障隔离恢复、受控宿主机排障终端、正交资源池配额与`Volcano Queue`同步、跨集群利用率概览以及硬件告警关联受影响任务精准触达 |
| <span style={{whiteSpace: 'nowrap'}}><strong>平台治理与智能体层</strong></span> | `auth`、`user`、`team`、`role`、`audit`、`cli` | 对接企业`OpenLDAP 2.6 + OIDC`与真实`POSIX UID`推导，维护角色与虚拟团队授权、全渠道操作审计；提供与网页共享全部校验契约的`CLI`及任务运维排障`Skill`（有副作用写操作强制走操作计划确认门禁） |

### 模块解耦与高可用控制面设计要点

为防止大仓内各模块耦合退化为“意大利面条式巨石代码”，同时保障无状态控制面多副本平稳运行，研发时须严守四项核心工程设计要点：

1. **单向分层依赖与显式接口契约**：跨模块调用必须通过构造函数显式注入目标模块公开的`Service`接口，且返回值必须使用契约自有的`DTO`投影或值对象，**严禁跨模块直接访问对方的私有`DAO`、数据库`Entity`或内部缓存结构**。例如告警模块收到节点硬件异常时，通过训练模块的只读接口查询当前节点上的活跃任务摘要并冻结为不可变快照落库，后续即便任务结束或节点重分配，历史告警归属亦不会漂移。
2. **模块按需启停与前后端优雅降级**：所有业务功能模块支持配置化启用或禁用（如部分纯训练环境暂不启用在线推理模块）。某模块禁用时，前端控制台完全隐藏关联菜单、表单项、表格列与操作按钮（而非报错或留白），后端可选依赖调用自动降级返回空结果，且绝不破坏已有库表历史数据，重新启用后即刻无损恢复。
3. **有界数据装配与杜绝`N+1`查询**：列表、批量详情与全局资源概览等高频接口必须把查询复杂度作为契约硬约束，强制通过批量查询契约、内存`Informer`索引或定时派生快照完成装配，严禁在列表循环内逐条跨模块发起详情或远端查询。
4. **数据库轻量租约选主与后台任务主从分离**：控制面无需引入重型外部协调组件，多副本实例可直接依托关系库锁表（如`30s`租约、`10s`续期、滚动退出时主动释放锁实现秒级切主）竞争`leader`身份，并将进程内后台定时任务严格切分为两类执行域：
   - **`master_only`（仅主副本执行）**：负责集群工作负载状态对账回写、开发机闲置自动回收、按`5`分钟时间桶推进游标的闲置卡时统计等具有写副作用的任务，彻底避免多副本并发写冲突；
   - **`all_node`（全副本独立执行）**：各副本每`30`秒独立刷新本地内存中的全局资源概览只读快照以支撑毫秒级并发查询，并将高频请求期的登录会话活跃时间戳先暂存本进程内存、落后超阈值再批量合并顺延落库，消除高频数据库写放大。

## 多租户RBAC模型与安全边界

在企业组织治理层面，当平台同时承载**分布式训练、生产级在线推理发布、`AI`网关多租调用以及`FinOps`成本对账**时，不同岗位在数据敏感度、生产变更风险与算力操作范围上存在天然边界：例如，负责线上推理灰度发布与弹性策略调优的运维/发布工程师不应触碰训练侧的个人开发机或原始训练样本，而仅需调用大模型`API`的业务应用研发更不应持有任何算力队列或容器终端权限。

为此，平台无需在每个业务模块内堆砌极度复杂的对象级自定义`ACL`，而是采用**“分层内置角色矩阵（随大仓模块开关按需裁剪）+ 虚拟团队/工作空间 + 资源属主”组合模型**，在保持权限体系收敛可控的同时，完整覆盖训推全生命周期并向底层基础设施安全映射。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 28, "rankSpacing": 56, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph BizModel ["<span style='white-space:nowrap'><b>平台控制面：多租组织与分层角色治理模型</b></span>"]
        direction LR
        Org["<b>一级部门 / 虚拟团队 (Team)</b><br/>核定算力与 Token 总预算<br/>可见集群与获授队列集合"]
        WS["<b>二级项目空间与授权域</b><br/>训练队列 · 推理端点 · 网关应用<br/>最小配额与账单核算单元"]
        Role["<b>分层角色矩阵与属主边界</b><br/>全局域：平台管理 · SRE · 审计/FinOps<br/>团队域：团队负责 · 算法 · 推理发布 · 应用消费"]
        Org --> WS --> Role
    end

    subgraph SchedIso ["<span style='white-space:nowrap'><b>数据面 · 调度与配额硬隔离</b></span>"]
        direction LR
        VQ["<b>受控 Namespace + Volcano 队列体系</b><br/>静态对象数防爆基线 · 层级 / 正交 Queue<br/>Baseline 准入基线禁用特权容器"]
    end

    subgraph SecIso ["<span style='white-space:nowrap'><b>数据面 · 身份推导与多通道安全守卫</b></span>"]
        direction LR
        Auth["<b>多通道鉴权与 POSIX UID 注入</b><br/>OpenLDAP/OIDC 映射数字 UID/GID · 虚拟 API Key 网关<br/>令牌摘要脱敏 · 隔离区 Node Shell 审计"]
    end

    subgraph PodIso ["<span style='white-space:nowrap'><b>数据面 · 容器运行时与存储隔离边界</b></span>"]
        direction LR
        TrainFS["<b>训练与开发容器（有盘隔离）</b><br/>挂载 MeshFS 共享网盘 · 非 root 数字 UID/GID<br/>内核级隔离 /data/hpc/home/&lt;user&gt;"]
        InferSL["<b>在线推理容器（无盘沙箱）</b><br/>纯无状态服务 · 严禁挂载共享网盘<br/>最小权限 ServiceAccount · 网关限流路由"]
        TrainFS ~~~ InferSL
    end

    BizModel ==>|"<span style='white-space:nowrap'>配额与命名空间同步</span>"| SchedIso
    BizModel ==>|"<span style='white-space:nowrap'>注入 SecurityContext 与网关守卫</span>"| SecIso
    SchedIso ==>|"<span style='white-space:nowrap'>队列准入与资源上限约束</span>"| PodIso
    SecIso ==>|"<span style='white-space:nowrap'>数字身份与最小权限约束</span>"| PodIso

    classDef biz fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef sched fill:#FFFFFF,stroke:#475569,stroke-width:1.5px,color:#0F172A;
    classDef auth fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef train fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef infer fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;

    class Org,WS,Role biz;
    class VQ sched;
    class Auth auth;
    class TrainFS train;
    class InferSL infer;

    style BizModel fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style SchedIso fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#1E293B;
    style SecIso fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style PodIso fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

平台将内置角色收敛为**平台全局治理域**与**团队业务场景域**两大层级，并严格与前文的大仓模块化启停开关联动（例如纯训练环境禁用推理与`AI`网关模块时，自动隐藏对应角色项）：

| 授权层级 | 内置角色 | 核心职责与操作边界 | 典型场景与最小权限约束 |
| :---: | :---: | :--- | :--- |
| **全局治理域** | **平台管理员** | 全局系统配置、部门/虚拟团队建档、顶层算力预算划拨、角色策略授权与公共模型/镜像目录维护 | 专注组织与平台治理，生产故障排查与日常业务操作分离 |
| **全局治理域** | **算力`SRE`工程师** | 多集群纳管、节点标签污点维护、队列划分、硬件告警处置与跨团队受控排障协助 | 仅获授隔离命名空间短期`Node Shell`权限，不越权修改团队业务数据 |
| **全局治理域** | <span style={{whiteSpace: 'nowrap'}}><strong>审计 / <code>FinOps</code>只读员</strong></span> | 全局审计日志回溯、跨部门卡时与`Token`成本账单核验、闲置/低利用率算力效能报表查询 | **严格只读、零写权限**，贯彻企业财务对账与合规“权限配置与审计监督分离”原则 |
| **团队业务域** | **团队负责人** | 管理本团队成员与二级项目空间授权、内部子配额与推理`Token`预算分配、生产推理发布审批 | 权限收敛在所属团队边界内，避免琐碎审批与密钥授权全部堆压至全局管理员 |
| **团队业务域** | **算法工程师** | 在获授队列内使用`DevBox`交互开发、提交分布式训练与评测作业、维护训练模板与测试态模型版本 | 同团队互看训练任务/日志/曲线；**停止/删除/重跑及进入终端限创建人本人，个人开发机绝对私密** |
| **团队业务域** | <span style={{whiteSpace: 'nowrap'}}><strong>推理发布 / <code>MLOps</code></strong></span> | 负责生产在线推理端点部署上线、弹性与潮汐策略配置、`PD`分离拓扑调优、多版本灰度切流与降级 | **与训练开发态变更隔离**，严禁接触训练侧个人网盘目录与敏感原始样本，防止误操作影响线上`SLA` |
| <span style={{whiteSpace: 'nowrap'}}><strong>团队业务域</strong></span> | **业务应用开发者** | 面向`AI`网关门户自助申请/轮换受限虚拟`API Key`、查看获授模型白名单及本应用`TPM/Token`监控 | **零算力队列与容器操作权**，仅作为纯`API`消费方按配额与模型白名单调用推理服务 |

落地多租权限与基础设施安全隔离时，需重点把握以下四条准则：

![企业级训推一体平台多租户RBAC分层角色矩阵与基础设施安全边界：区分平台全局治理域与按模块可插拔的团队业务场景域覆盖训练开发、生产推理发布、AI网关消费与FinOps审计，并落地POSIX身份与有盘无盘存储隔离、多通道分域鉴权脱敏及隔离命名空间Node Shell审计](https://johng.cn/assets/images/image-3-1e10a99ee3c3f4b59afb63df2fbdb0fb.webp)

1. **分层职责分离与创建人属主保护**：通过全局域与团队域两级收敛替代散乱的对象级自定义`ACL`——在**训练侧**推行同团队任务/日志/实验曲线共享可见，同时强制**停止、删除、重跑任务及进入训练容器终端仅限创建人本人**且**个人开发机绝对私密**；在**推理侧**将算法实验态与生产推理发布/灰度权限解耦，并把应用研发收敛至纯`AI`网关消费视角；在**合规侧**通过只读审计与`FinOps`角色落实职责分离。
2. **统一`POSIX UID/GID`推导与训推存储隔离**：对接企业`OpenLDAP 2.6 + OIDC`目录时，直接读取目录维护的`uidNumber / gidNumber`全局数字身份，并在所有训练与开发容器的`SecurityContext`中强制以非`root`真实数字身份运行，使`XSKY MeshFS`高速共享网盘上的个人工作目录天然受操作系统内核权限保护；而在线推理容器则作为无共享网盘挂载的无状态沙箱实例运行。
3. **多通道分域认证与凭据脱敏**：人机控制面通道（`Web`控制台`HttpOnly Cookie`与`CLI`本地`0600`受限凭证）签发高熵会话令牌，数据库仅存令牌`SHA-256`摘要；机器间只读`/openapi`与告警`Webhook`独立校验令牌并采用常量时间比对（`ConstantTimeCompare`）与未配置默认拒绝（`fail-closed`）策略；面向在线推理消费方的`AI`网关采用绑定应用、模型白名单与`TPM`/预算封顶的**虚拟`API Key`**独立鉴权，绝不授予控制面与集群权限；集群`Kubeconfig`与镜像拉取密钥严格服务端收口，任何接口响应与审计差异记录均自动脱敏。
4. **特权排障爆炸半径物理隔离**：业务工作负载命名空间全面开启基线准入控制，严禁`privileged`特权容器与`setuid`提权；仅向`SRE`和管理员开放的节点宿主机排障终端（`Node Shell`）被严格限制在专用隔离命名空间按需拉起短期`nsenter`排障容器，且全程记录不可篡改操作审计。

## 配额账本与Volcano队列双向同步设计

在控制面核心模块中，最容易引发账实脱节或入队死锁事故的是**队列与算力配额管控模块（`queue`模块）**。

![配额账本与Volcano队列双向同步设计：拆解仅靠DB扣减失步及动态算力写入K8s ResourceQuota的三大致命冲突，展示单引擎三层收敛治理体系以及Outbox发件箱加Server-Side Apply正向幂等调谐与Informer反向回写自愈闭环](https://johng.cn/assets/images/image-4-7e34ac6b40f3e6f376038b353f07e4d7.webp)

### 为什么采用数据库账本加Volcano队列单引擎同步

若仅靠关系型数据库表字段做静态加减法管控配额（提交减余额、结束加余额），一旦遇到`Volcano`跨队列闲置算力借还回收、节点异常驱逐重建或混部服务自动扩缩容等发生在底层集群内部的动态变化，业务库余额极易漏记失步。因此，平台控制面必须与数据面调度器建立实时双向同步。

与此同时，在用户不直接持有集群`kubectl`写权限的企业级收口管控平台中，**动态算力配额（`GPU / CPU / 内存`）应当直接由「关系库配额表 + `Volcano Queue`」单引擎闭环承载，切忌将动态算力上限同步叠加到原生`Kubernetes ResourceQuota`上**。原因在于两者所处的拦截阶段与作用域存在三项根本冲突：

1. **准入期同步拦截会直接破坏`Volcano`超额提交排队能力**：`Volcano Queue`在**调度期**生效，仅约束实际获得节点绑定的`Allocated / Running`算力；而原生`ResourceQuota`是`kube-apiserver`**准入控制期（`Admission`）**的同步闸门，会将尚未调度的`Pending`状态`Pod`一并计入已用额度。不同于`Kueue`在入队前挂起作业不创建`Pod`，`VolcanoJob`、`PyTorchJob`、`RayJob`提交后会立即在`APIServer`创建`Pending Pod`等待`vc-scheduler`成组调度——一旦`ResourceQuota`将`requests.nvidia.com/gpu`锁死为队列上限`capability`，团队跑满额度后再提交夜间排队作业时，新建`Pod`会在准入期直接被`403 Forbidden (exceeded quota)`拒绝创建，导致`PodGroup`根本无法凑齐最小副本数进入`Volcano`队列排队。
2. **命名空间（`Namespace`）与队列（`Queue`）并非天然`1:1`映射**：`ResourceQuota`属于`Namespace`级对象，而`Volcano Queue`属于集群级（`Cluster`）对象。企业实际运营中普遍存在**单团队工作空间同时获授多个正交队列**（如同一`Namespace`同时绑定`H800 RDMA`训练队列与`A100`评测队列），或多项目空间共享同一父队列的场景，强行将单一队列额度覆盖写入`Namespace ResourceQuota`会导致维度错位。
3. **抢占回收与滚动发布期间易触发`Terminating`瞬态阻塞**：跨队列借用回收（`Reclaim`）或在线推理滚动升级（`maxSurge`）时，处于`Terminating`优雅退出窗口的旧`Pod`仍占用`ResourceQuota`额度，紧贴`capability`的准入硬限额极易误杀新调度的替换实例。

剥离动态算力`ResourceQuota`后，高可靠配额模块遵循**“关系库管组织契约与配额真值、`Volcano Queue`统一承接调度准入与弹性借还、收口`RBAC`加一次性静态对象数基线防旁路风暴”**的收敛设计：

| 配额治理层级 | 核心承载对象与职责 | 关键工程校验与闭环防漏规则 |
| :---: | :--- | :--- |
| **控制面配置账本** | 业务队列与配额表（唯一配置事实源） | 单库事务内强校验父子额度守恒及`guarantee <= deserved <= capability`单调性；核算节点池可分配上限时自动预留`10%`系统`CPU`/内存水位 |
| **数据面算力引擎** | `Volcano Queue`（层级或按资源池正交划分） | 训练作业、个人开发机（`DevBox`）与混部集群推理`Deployment`统一注入`schedulerName: volcano`及队列注解入账（纯无状态独立推理集群则由控制面按库表约束`HPA maxReplicas`） |
| <span style={{whiteSpace: 'nowrap'}}><strong>命名空间静态护栏</strong></span> | 收口`RBAC` + 一次性纯对象数`ResourceQuota` | 业务容器默认关闭`automountServiceAccountToken`封堵私建旁路`Pod`；仅在初始化`Namespace`时静态限制`count/pods`、`persistentvolumeclaims`等对象总数保护`etcd`，**绝不声明算力限额** |

### 事务发件箱与Server-Side Apply双向同步参考实现

由于关系型数据库事务与远端`Kubernetes APIServer`调用无法纳入同一本地`ACID`事务，管理员调整队列算力配额时采用**事务发件箱（`Transactional Outbox`）+ `Server-Side Apply`幂等调谐`Volcano Queue` + 实时已分配水位反向回写**闭环（团队`Namespace`的安全基线与静态对象数上限仅在空间创建时一次性初始化，完全解耦于日常算力配额变更链路）：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "labelBoxBkgColor": "#E2E8F0", "labelBoxBorderColor": "#64748B", "labelTextColor": "#0F172A", "loopTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 26, "width": 134, "height": 54, "messageMargin": 36, "boxMargin": 16, "noteMargin": 14, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant Admin as 平台管理员 / SRE
    participant Mod as 大仓 queue<br/>配额模块
    participant DB as MySQL 8.4 LTS<br/>配额表 + Outbox
    participant Sync as master_only<br/>同步协程
    participant K8s as 目标数据面<br/>K8s APIServer

    rect rgb(239, 246, 255)
        Note over Admin,DB: 阶段一：控制面同步写入（单库事务保障账本强一致）
        Admin->>Mod: 调整目标队列算力配额水位<br/>（guarantee / deserved / capability）
        Mod->>DB: 行锁校验三水位单调性与父子容量守恒<br/>更新配额表并同事务写入 Outbox
        Mod-->>Admin: 毫秒级返回保存成功<br/>（同步状态：Syncing）
    end

    loop 阶段二：正向幂等调谐与重试
        Sync->>DB: 拉取 PENDING 状态<br/>Outbox 队列配额变更事件
        Sync->>K8s: Server-Side Apply 幂等对账<br/>Volcano Queue 三水位与资源池注解
        K8s-->>Sync: 对账收敛成功<br/>返回最新 Queue 对象状态
        Sync->>DB: 标记 Outbox 完成<br/>并更新同步状态为 Synced
    end

    loop 阶段三：反向水位采集与巡检修复
        K8s-->>Sync: Informer 实时捕获<br/>Queue.status.allocated 已分配水位
        Sync->>DB: 刷新实时已用算力快照<br/>底层 Queue 被误删或篡改时自动自愈
    end
```

下面给出大仓`apps/backend/internal/service/queue`模块中，区分**命名空间一次性静态防爆初始化**与**`Volcano Queue`动态算力配额双向同步**的**关键功能代码参考示例**（省略外围`DAO`读写与常规参数装配）：

```go
// apps/backend/internal/service/queue/quota_sync_ref.go —— 基于 Server-Side Apply 的 Volcano 队列配额双向同步参考示例
package queue

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/utils/ptr"
)

const ssaFieldManager = "ai-platform-queue-module"

var (
	nsGVR    = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "namespaces"}
	rqGVR    = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "resourcequotas"}
	queueGVR = schema.GroupVersionResource{Group: "scheduling.volcano.sh", Version: "v1beta1", Resource: "queues"}
)

type QueueQuotaSyncInput struct {
	ParentQueue   string
	QueueName     string
	GPUGuarantee  int64
	GPUDeserved   int64
	GPUCapability int64
	CPUCapability string
	MemCapability string
	PoolQuotaJSON string // 抽象算力池限额元数据，如 `{"gpu-pool-rdma": 64, "gpu-pool-general": 16}`
}

// InitWorkspaceNamespace 仅在团队空间创建或巡检自愈时调用：开启 baseline 准入基线并设置纯对象数防爆护栏
func InitWorkspaceNamespace(ctx context.Context, dyn dynamic.Interface, workspaceNS string) error {
	ssaOpts := metav1.PatchOptions{FieldManager: ssaFieldManager, Force: ptr.To(true)}

	nsPayload := map[string]any{
		"apiVersion": "v1",
		"kind":       "Namespace",
		"metadata": map[string]any{
			"name": workspaceNS,
			"labels": map[string]any{
				"platform.ai/managed-by":             "true",
				"pod-security.kubernetes.io/enforce": "baseline",
			},
		},
	}
	if _, err := applyResource(ctx, dyn.Resource(nsGVR), "", workspaceNS, nsPayload, ssaOpts); err != nil {
		return fmt.Errorf("apply namespace %s: %w", workspaceNS, err)
	}

	// 仅静态约束 API 对象数量防止异常算子打爆 etcd；严禁写入 GPU/CPU/Memory 限额以免阻断 Volcano Pending 入队
	rqPayload := map[string]any{
		"apiVersion": "v1",
		"kind":       "ResourceQuota",
		"metadata":   map[string]any{"name": "platform-object-guard", "namespace": workspaceNS},
		"spec": map[string]any{
			"hard": map[string]any{
				"count/pods":             "5000",
				"count/secrets":          "500",
				"count/configmaps":       "500",
				"persistentvolumeclaims": "200",
			},
		},
	}
	if _, err := applyResource(ctx, dyn.Resource(rqGVR), workspaceNS, "platform-object-guard", rqPayload, ssaOpts); err != nil {
		return fmt.Errorf("apply static object guard in %s: %w", workspaceNS, err)
	}
	return nil
}

// SyncQueueQuotaToCluster 幂等收敛集群级 Volcano Queue 三水位配额（支持单空间对多队列正交映射），并返回实时已分配卡数
func SyncQueueQuotaToCluster(ctx context.Context, dyn dynamic.Interface, in QueueQuotaSyncInput) (int64, error) {
	ssaOpts := metav1.PatchOptions{FieldManager: ssaFieldManager, Force: ptr.To(true)}

	qPayload := map[string]any{
		"apiVersion": "scheduling.volcano.sh/v1beta1",
		"kind":       "Queue",
		"metadata": map[string]any{
			"name":        in.QueueName,
			"annotations": map[string]any{"volcano.sh/pool.quota": in.PoolQuotaJSON},
		},
		"spec": map[string]any{
			"parent":      in.ParentQueue,
			"reclaimable": true,
			"guarantee": map[string]any{
				"resource": map[string]any{"nvidia.com/gpu": strconv.FormatInt(in.GPUGuarantee, 10)},
			},
			"deserved": map[string]any{"nvidia.com/gpu": strconv.FormatInt(in.GPUDeserved, 10)},
			"capability": map[string]any{
				"nvidia.com/gpu": strconv.FormatInt(in.GPUCapability, 10),
				"cpu":            in.CPUCapability,
				"memory":         in.MemCapability,
			},
		},
	}
	queueObj, err := applyResource(ctx, dyn.Resource(queueGVR), "", in.QueueName, qPayload, ssaOpts)
	if err != nil {
		return 0, fmt.Errorf("apply volcano queue %s: %w", in.QueueName, err)
	}

	// 提取底层 Queue.status.allocated 实时已分配卡数供控制面回写对账
	allocStr, found, _ := unstructured.NestedString(queueObj.Object, "status", "allocated", "nvidia.com/gpu")
	if !found || allocStr == "" {
		return 0, nil
	}
	allocatedGPU, _ := strconv.ParseInt(allocStr, 10, 64)
	return allocatedGPU, nil
}

func applyResource(
	ctx context.Context, res dynamic.NamespaceableResourceInterface,
	ns, name string, payload map[string]any, opts metav1.PatchOptions,
) (*unstructured.Unstructured, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	if ns != "" {
		return res.Namespace(ns).Patch(ctx, name, types.ApplyPatchType, raw, opts)
	}
	return res.Patch(ctx, name, types.ApplyPatchType, raw, opts)
}
```

依托`Server-Side Apply`字段所有权合并机制，控制面无需执行易产生竞态冲突的“先`Get`判断存在性再`Create/Update`”两步调用；同时因算力配额仅针对集群级`Volcano Queue`独立调谐，天然支持单团队空间绑定多条异构资源池队列并允许作业自由超额提交排队。即便底层测试环境（如本地`kind`集群）重置导致`Queue`对象丢失，控制面只需点击一次重同步或等待主副本巡检周期，即可按业务库真值毫秒级恢复队列治理契约。

## 总结

设计企业级训推一体平台的顶层架构与控制面底座，核心在于先理清全栈服务与开源组件的协作契约，再用高内聚低耦合的工程秩序衔接复杂的组织治理与异构算力底座：

1. **锚定全栈服务组件依赖边界与版本基线**：以`MySQL 8.4 LTS`关系型账本库、`Harbor`（含`Nydus`异步转换）、`XSKY XEOS`对象存储与`XSKY MeshFS`高性能并行文件存储构筑持久底座，严格遵循“训练/开发挂载高速共享网盘、在线推理纯无状态免挂共享网盘”与“流量直通数据面、状态防抖汇聚控制面、五维可观测闭环自愈”的跨组件交互准则，锁定经生产验证的`Kubernetes v1.35`、`Volcano v1.15+`、`Argo Workflows v4.0+`、`Kthena v1.1.0 + vLLM / SGLang`与`VictoriaMetrics + Alertmanager v0.28+ + DCGM Exporter v4.x`版本基线。
2. **坚持控制面与多数据面解耦纳管**：无状态控制面独立于底层算力集群故障域部署，通过专线直连与反向隧道双通道统一纳管有共享网盘的分布式训练集群与无共享网盘的无状态推理集群。
3. **统一采用大仓（`Monorepo`）模块化架构赋能`AI Agent`自闭环**：摒弃碎片化的独立微服务仓库，将统一前端控制台、后端各业务模块、`CLI/Skill`操作面、接口契约与单测/`E2E`套件收敛于同一大仓，通过显式接口契约解耦模块并支撑智能体高效完成设计、研发、测试与部署闭环。
4. **收敛多租权限边界并落地`Volcano`队列配额双向同步**：以覆盖全局治理（平台管理/`SRE`/审计与`FinOps`）和团队业务（团队负责/算法训练/推理发布/网关应用消费）的分层可扩展角色矩阵结合虚拟团队与创建人属主保护收敛权限复杂度，对齐训练容器`POSIX UID/GID`与共享网盘权限，剥离会阻塞超额入队的动态算力`ResourceQuota`，借助事务发件箱与`Server-Side Apply`驱动数据库账本与`Volcano Queue`实现账实合一。

## 参考资料

- [Kubernetes Official Documentation: Server-Side Apply & Field Management](https://kubernetes.io/docs/reference/using-api/server-side-apply/)
- [CNCF Karmada vs Multi-Cluster Control Plane Patterns](https://karmada.io/docs/core-concepts/architecture/)
- [Kubernetes SIGs APIServer Network Proxy (Konnectivity) Architecture](https://github.com/kubernetes-sigs/apiserver-network-proxy)
- [Pattern: Modular Monolith & Transactional Outbox Synchronization](https://microservices.io/patterns/data/transactional-outbox.html)
