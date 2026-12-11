---
title: "46 | 统一AI资产平台架构设计与核心功能建设：多维资产模型、版本血缘与冷热存储治理"
url: "https://johng.cn/ai/thousand-gpu-cluster/unified-ai-asset-platform-architecture-and-governance"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/unified-ai-asset-platform-architecture-and-governance.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.4 统一AI资产平台与大制品加速建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-06"
updated: "2026-12-10"
description: "模型权重与语料散落个人目录、可变标签导致实验失溯、清理误删及权重投毒是AI资产治理顽疾。对比主流开源方案并锁定当前选型与理由，拆解统一资产平台四层架构、六大功能模块、三层CAS不可变血缘及安全准入与引用计数GC参考实现。"
keywords: ["千卡集群实战", "统一AI资产平台", "资产平台架构设计", "开源方案选型", "LakeFS", "MLflow", "CSGHub", "Harbor", "Dragonfly", "Nydus", "模型资产管理", "数据集目录管理", "容器镜像中心", "不可变版本管理", "端到端血缘追踪", "内容寻址CAS", "多租户可见性治理", "Safetensors安全校验", "引用计数垃圾回收", "冷热分层存储", "XSKY XEOS对象存储", "XSKY MeshFS共享网盘", "大仓模块化建设"]
---

# 46 | 统一AI资产平台架构设计与核心功能建设：多维资产模型、版本血缘与冷热存储治理

:::tip 阅读提示
如果不熟悉`AI`资产治理、内容寻址或冷热存储编排也没关系。本专栏面向千卡智算集群构建了一套完整的知识图谱，阅读本节时最重要的是**先理清统一`AI`资产平台作为全链路静态数字物料交换中枢的定位（不混入物理硬件台账），以及训推双轨制品供给边界**；若当前更关注算力调度与模型实战，完全可以先跳过本章节，直接阅读后续[开发与训练平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-training-and-pipeline)、[模型评测与安全平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/model-evaluation-and-safety-platform)或[推理服务与AI网关平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-inference-and-ai-gateway)的建设篇章，待有需要时再回来按图索骥。
:::

## 核心痛点与资产平台定位

![统一AI资产平台核心痛点与正交职责边界：剖析PB级重复拷贝、可变标签血缘断裂、训推存储冲突与pickle投毒四大顽疾，确立静态数字制品唯一交换中枢定位及与数据处理、独立评测、硬件CMDB和FinOps的正交职责边界](https://johng.cn/assets/images/image-3503443a423bd97694c1582e40a59bf8.webp)

在前面的文章中，我们已经打通了高纯度就绪数据集的工业化提纯与合成管线。真正将千卡算力集群交付给数百名算法研发、评测与推理发布人员后，最先陷入混乱的往往不是算力调度，而是支撑全生命周期运转的**四大核心物料（就绪语料数据集、模型与微调权重、容器运行镜像、配置与评测模板）**。

如果平台缺乏系统化的**统一`AI`资产平台（大仓`apps/backend/internal/service/asset`与`registry`模块）**，仅靠各团队直接在共享网盘建文件夹或手工操作对象桶，生产研发很快就会陷入四类严重顽疾：

- **资产孤岛与`PB`级存储重复拷贝浪费**：同一份`70B / 671B`开源基座模型与高频指令微调集被十几个项目组各自下载一份塞进私有目录；不同团队之间缺乏受控的只读共享发现机制，既找不到可复用的优质基座与预置镜像，又让昂贵的全闪并行存储迅速告急；
- **版本可变与血缘断链引发“实验不可复现、模型不敢上线”**：手工目录命名（如`qwen_sft_v3_final_new`）与容器镜像`:latest`可变标签频繁被覆盖写；当某版线上模型出现幻觉退化或合规审查时，团队根本查不清它究竟源自哪份语料快照、哪个基座版本、哪次分布式训练作业以及是否通过基准质量门禁；
- **训推消费形态冲突与冷热存储失衡**：开发调试与多机训练需要高速共享网盘的`POSIX`高吞吐读写，在线推理则需要脱离共享网盘的纯无状态跨机房弹性拉取；若所有历史冷版本都永久滞留在`XSKY MeshFS`高性能并行文件系统中，存储成本将彻底失控；
- **安全准入真空与无引用保护的“存储垃圾黑洞”**：外部拉取的[`PyTorch`](https://github.com/pytorch/pytorch) `.bin / .pt`权重底层基于`Python pickle`，存在任意代码执行（`RCE`）反序列化投毒风险；同时，高频实验留下的海量废弃`Checkpoint`与中断分片若无自动垃圾回收（`GC`）会持续吞噬配额，而人工直接`rm -rf`又极易误删仍被其他微调版本或在线推理服务引用的共用底座文件。

因此，统一`AI`资产平台的核心定位不是“网盘文件浏览器”，而是**上承多租权限与生产消费工作流、下接异构存储底座的不可变元数据与数字制品交换中枢**。其**核心建设目标**包括：**实现跨版本物理块`100%`内容寻址去重、打通从原始语料配方到上线模型权重的端到端不可变血缘、屏蔽训推异构存储供给差异，并以安全准入门禁与引用计数`GC`根除投毒与误删隐患**。同时平台严守三项系统架构边界：

1. **与前序数据处理模块（`dataops`）契约解耦**：样本正文的版面解析、分布式去重、合成标注与`PII`脱敏统一由前序`5.3`节数据处理平台完成；资产平台仅接收门禁达标后定稿的**就绪数据集（`Ready Dataset`）不可变快照引用、分片清单与血缘摘要**，绝不越界篡改样本正文；
2. **与下游训练、独立评测及推理模块契约解耦**：通过强类型内部接口向`devbox`、`training`、`pipeline`、`eval`与`inference`模块暴露统一的资产解析、双轨存储供给与产物注册契约；候选模型须经`5.6`节独立模型评测与安全准入平台（`eval`）回写达标结论后方可晋升`Released`供生产推理拉取，屏蔽底层`XSKY XEOS`、`XSKY MeshFS`与[`Harbor`](https://github.com/goharbor/harbor)的物理路径细节；
3. **与`5.2`节物理硬件台账（`CMDB`）及`5.8`节横向`FinOps`运营边界正交**：`GPU`服务器、`IB / RoCE`交换机与光模块等算力硬件的物理台账、拓扑对账及故障`RMA`已统一收口至`5.2`节智算硬件`CMDB`与节点池管控平台，成本折旧与效能分账归属`5.8`节智算`FinOps`平台；统一`AI`资产平台专职**静态数字制品**治理，仅向`FinOps`模块只读输出各租户的对象存储与并行文件存储占用量（`TB-月`）以纳入全局成本核算。

## 主流开源方案对比与当前选型

![主流资产开源方案对比与重复用轻自研基线：横向评估数据湖版本、模型注册表、一体式Hub与OCI镜像加速四大领域开源方案，锁定100%复用Harbor、Dragonfly与Nydus并结合薄控制面自研收口CAS血缘与冷热治理的分层技术栈](https://johng.cn/assets/images/image-1-9b3f0facab6956fc18b94c00dd9d8cbe.webp)

### 四大领域主流开源方案对比

围绕数据集版本管理、模型注册、一体式资产门户与容器镜像分发，社区已有不少成熟开源工具。在做技术收敛之前，先对照四类工具各自的能力长板与局限：

| 资产技术领域 | 主流开源方案与核心特性 | 核心权衡与适用场景 |
| :---: | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>数据湖与大文件</strong></span>**版本控制** | • **[`LakeFS`](https://github.com/treeverse/lakeFS)**：在标准`S3`对象存储之上提供类似`Git`的零拷贝分支、提交与回滚语义，适合`PB`级数据湖原子快照<br/>• **[`DVC`](https://github.com/treeverse/dvc)**：通过`.dvc`轻量指针文件协同`Git`追踪大文件，上手门槛低，适合单算法项目或中小团队版本管理<br/>• **[`Pachyderm`](https://github.com/pachyderm/pachyderm)**：面向[`Kubernetes`](https://kubernetes.io/)的数据版本化与数据驱动流水线平台，内置独立存储抽象与编排体系 | `LakeFS`强于对象存储多分支原子提交，但需代理网关转发大流量且无模型门禁与热盘编排；`DVC`轻量但缺少企业级多租门户与冷热分层；`Pachyderm`体量较重且强耦合自有流水线栈 |
| **模型注册表与实验血缘** | • **[`MLflow Model Registry`](https://mlflow.org/docs/latest/ml/model-registry/)**：提供清晰的模型版本阶段流转（如别名与审批流）及实验指标关联，生态普及度极高<br/>• **[`Kubeflow Model Registry`](https://github.com/kubeflow/hub)**：云原生轻量模型元数据索引与版本注册服务，易于融入`Kubernetes`与`Kubeflow`生态 | 两者原生均偏中小模型元数据目录定位，不覆盖`TB`级就绪语料与`OCI`镜像资产，普遍缺乏百`GB`分片秒传、防`pickle`准入扫描及并行网盘按需热化能力 |
| **一体式大模型资产门户** | • **[`CSGHub`](https://github.com/OpenCSGs/csghub)**（`OpenCSG`）：开源的私有化[`HuggingFace Hub`](https://huggingface.co/)替代方案，完整支持基于`Git-LFS`的模型、数据集、代码仓托管与社区协作权限<br/>• **自建[`Git-LFS`](https://git-lfs.com/)仓库**：协议通用易上手，可直接复用研发团队既有`Git`工具链 | `CSGHub`适合快速搭建企业独立内源/开源模型社区门户；但在千卡高频训推场景下，`Git-LFS`强绑定`Git`工作树易导致百`GB`权重检出空间翻倍与拉取瓶颈，且不负责镜像固化与训推双轨存储调度 |
| **容器镜像与按需懒加载** | • **[`CNCF Harbor`](https://github.com/goharbor/harbor)**：企业级`OCI`镜像与制品中心，原生内置[`Trivy`](https://github.com/aquasecurity/trivy)漏洞扫描、项目配额、多集群复制与`Webhook`事件通知<br/>• **[`Dragonfly`](https://github.com/dragonflyoss/dragonfly) + [`Nydus`](https://github.com/dragonflyoss/nydus)**：搭配[`acceld`](https://github.com/goharbor/acceleration-service)异步索引转换，通过`P2P`树状分流与`RAFS v6`块级按需读取，将数十`GB`训练镜像冷启动压缩至秒级 | `Harbor + Dragonfly + Nydus`是云原生大规模镜像治理与冷启动加速的工业界事实标准，成熟度高、接口规范，完全无需重复造轮子 |

### 本平台当前选型方案

结合千卡集群已落地的`XSKY`双轨存储与云原生底座，本平台对资产层的建设思路非常明确：**重型数据面底座直接复用成熟开源方案，上层资产目录、不可变血缘与存储编排则收口至大仓`asset / registry`自研实现**。各层最终选型如下：

| **资产层级** | 选型方案 | 职责定位与取舍 |
| :---: | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>控制面目录与血缘</strong></span> | 大仓自研`asset`与`registry`模块<br/>（`Go 1.24+` + [`GoFrame v2`](https://github.com/gogf/gf) + `MySQL 8.4 LTS`） | 托管四大资产目录、三层`CAS`不可变版本血缘、三级可见性守卫、`S3`预签名签发、双轨存储编排与引用计数`GC`；**吸收`LakeFS / MLflow`指针与状态机思想内嵌实现，不外挂`LakeFS / DVC / MLflow Registry / CSGHub`** |
| **持久事实源对象存储** | `XSKY XEOS`（标准`S3`，开源可平替为[`MinIO`](https://github.com/minio/minio) / [`Ceph RGW`](https://docs.ceph.com/en/latest/radosgw/)） | 全量数据集快照、百`GB`模型权重与镜像层的唯一持久事实源，客户端直连完成`64 MB`并发分片秒传，并直供无状态在线推理并发拉取，彻底消除代理转发瓶颈 |
| **训练高速热缓存存储** | `XSKY MeshFS`（标准`POSIX / CSI`，开源可平替为[`Lustre`](https://www.lustre.org/) / [`DeepSeek 3FS`](https://github.com/deepseek-ai/3FS) / [`JuiceFS`](https://github.com/juicedata/juicefs)） | 专供交互开发与多机训练的高速热副本层，由控制面执行防击穿按需预热与引用感知`LRU`淘汰，经受控`hostPath`或影子只读`CSI PVC`零拷贝共享，严禁在线推理挂载 |
| **容器镜像与制品中心** | **[`CNCF Harbor v2.14+`](https://github.com/goharbor/harbor)** + **[`acceld v0.2+`](https://github.com/goharbor/acceleration-service)**<br/>（后端挂接`XSKY XEOS`） | **全套直接复用开源**，托管预置镜像与基于[`containerd`](https://github.com/containerd/containerd) + [`crane append`](https://github.com/google/go-containerregistry/tree/main/cmd/crane)在线差量固化镜像；控制面仅通过`API`纳管目录、消费`Webhook`并在任务提单期强制冻结`@sha256`摘要 |
| **大镜像加速与分发** | **[`Dragonfly v2.2+`](https://github.com/dragonflyoss/dragonfly)** + **[`Nydus v2.3+`](https://github.com/dragonflyoss/nydus)**<br/>（训练侧可选叠加[`Apptainer`](https://github.com/apptainer/apptainer) `SIF`） | **全套直接复用开源**，通过`P2P`树状分流与`RAFS v6`按需懒加载消除千卡并发冷启动风暴；超大训练环境可按需叠加共享盘只读`SIF`原位挂载（详见下篇[资产平台底层存储编排与大制品加速建设](https://johng.cn/ai/thousand-gpu-cluster/unified-asset-registry-csi-multipart-upload-and-image-commit)） |
| **安全准入与漏洞扫描** | **[`Safetensors`](https://github.com/safetensors/safetensors)** + **[`ModelScan`](https://github.com/protectai/modelscan)** / **[`picklescan`](https://github.com/mmaitre314/picklescan)** + **[`Trivy`](https://github.com/aquasecurity/trivy)** | **直接集成开源校验引擎**，在`Validating`阶段强制推行`Safetensors`并静态拦截高危`pickle`反序列化投毒，联动`Harbor Trivy`阻断高危未豁免`CVE`镜像流入生产推理 |
| **外部开源生态同步** | 自研轻量内网同步代理<br/>（对接[`HuggingFace`](https://huggingface.co/) / [`ModelScope`](https://github.com/modelscope/modelscope)） | 按分片断点拉取公开基座与数据集直落`S3 CAS`实体池并自动解析`config.json`架构元信息，避免仅为拉取开源权重而引入重型`Git-LFS`社区门户 |

#### 为什么不直接采用开箱即用的开源方案

从上表可见，镜像中心、懒加载分发、安全扫描与底层存储均已直接复用开源或标准方案；不直接套用[`CSGHub`](https://github.com/OpenCSGs/csghub)、[`LakeFS`](https://github.com/treeverse/lakeFS)或[`MLflow Model Registry`](https://mlflow.org/docs/latest/ml/model-registry/)等成品工具，而将资产元数据与编排内聚至大仓控制面，核心基于三点取舍：

- **统一血缘与大文件直传难以兼得**：`LakeFS / DVC`偏数据版本、`MLflow`偏模型元数据、`CSGHub`偏私有化`Git-LFS`社区门户，拼装多套工具既难以单事务锁住“语料 → 镜像 → 训练 → 权重 → 评测”血缘，而`LakeFS`代理转发或`Git-LFS`本地检出在百`GB`权重并发读写时也易生吞吐与空间膨胀瓶颈。
- **无法适配训推双轨存储与冷热编排**：开源工具大多面向单一存储视图，缺失`XEOS → MeshFS`防击穿按需预热、跨命名空间只读影子卷投影、热盘`LRU`淘汰，以及在线推理免挂盘的无状态拉取约束。
- **准入门禁与引用计数`GC`需与运行态强一致**：`Safetensors`防投毒校验、评测达标晋升`Released`，以及删除前跨`devbox / training / inference`实时核验零活跃引用再扣减`CAS`计数，均强耦合平台`RBAC`与工作负载状态；复用大仓既有底座自研薄控制面，比外挂同步或深度魔改开源门户更稳妥、成本更低。

:::tip 不同规模团队的取舍建议
若团队研发人力有限，或只需独立的模型与数据集共享站点，直接部署[`CSGHub`](https://github.com/OpenCSGs/csghub)（或[`LakeFS`](https://github.com/treeverse/lakeFS) + [`MLflow`](https://mlflow.org/docs/latest/ml/model-registry/) + [`Harbor`](https://github.com/goharbor/harbor)松耦合集成）即可起步；采用本方案时，亦可先落核心`CAS`目录、分片秒传与`Safetensors`准入，后续再按需叠加冷热预热`LRU`、引用计数`GC`与`Dragonfly + Nydus`懒加载加速。
:::

## 资产平台整体分层架构设计

![统一AI资产平台四层分离架构与两条铁律：自顶向下展现多端接入与外部同步、大仓asset和registry控制面、异步数据面供给层与多引擎存储底座，并强调控制面零字节流穿透及XSKY XEOS单一持久事实源两条铁律](https://johng.cn/assets/images/image-2-c217e2cccf634f5e6fb8dd310131a303.webp)

在大仓（`Monorepo`）模块化控制面体系下，统一`AI`资产平台自顶向下划分为**接入与生态集成层**、**资产控制面核心领域服务层**、**异步数据面传输与加速引擎层**以及**底层持久化与多引擎存储底座层**四个清晰层级，严格贯彻**控制面只管元数据与签发凭证、大体积字节流直通底层存储引擎**的架构铁律：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 540, "nodeSpacing": 18, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph L1 ["<span style='white-space:nowrap'><b>① 多端接入与外部生态集成层</b></span>"]
        direction LR
        UI["<b>统一门户与 CLI / Skill</b><br/>资产目录检索 · 血缘图谱视图<br/>分片上传与模型晋升审批"]
        Ext["<b>外部仓库与上游对接适配</b><br/>HuggingFace / ModelScope 内网镜像拉取<br/>上游数仓就绪快照回调 · 模型中心交接"]
        UI ~~~ Ext
    end

    subgraph L2 ["<span style='white-space:nowrap'><b>② 资产控制面核心领域服务层</b>（apps/backend/internal/service/asset &amp; registry）</span>"]
        direction LR
        Catalog["<b>多维资产目录与权限域</b><br/>数据集 / 模型 / 镜像 / 配置<br/>公共 · 团队 · 私有可见性守卫"]
        Lineage["<b>不可变版本与血缘引擎</b><br/>三层 CAS 模型 · Manifest 校验<br/>基座→训练→评测全链路追溯"]
        Gov["<b>准入安全与生命周期治理</b><br/>Safetensors / 漏洞扫描状态机<br/>引用计数 GC · 冷热配额策略"]
        Catalog ~~~ Lineage ~~~ Gov
    end

    subgraph L3 ["<span style='white-space:nowrap'><b>③ 异步数据面传输与供给编排层</b>（大流量不经业务网关中转）</span>"]
        direction LR
        Transfer["<b>预签名分片直传与预热器</b><br/>S3 64MB 并发直传与 CAS 秒传<br/>XEOS → MeshFS 按需热化与 LRU 淘汰"]
        Supply["<b>训推双轨供给与固化引擎</b><br/>训练侧共享网盘 / 影子只读 PVC 编排<br/>推理侧无状态本地缓存 · OverlayFS 差量固化"]
        Transfer ~~~ Supply
    end

    subgraph L4 ["<span style='white-space:nowrap'><b>④ 底层元数据账本与多引擎存储底座</b></span>"]
        direction LR
        MySQL["<b>MySQL 8.4 LTS</b><br/>资产目录 · 版本血缘<br/>CAS 引用计数与 GC 队列"]
        XEOS["<b>XSKY XEOS (S3)</b><br/>全量不可变制品事实源<br/>CAS 分片实体池"]
        MeshFS["<b>XSKY MeshFS</b><br/>训练/开发高速热副本<br/>POSIX 并行读写加速"]
        Harbor["<b>Harbor + acceld</b><br/>OCI 镜像与 Nydus 索引<br/>安全漏洞扫描引擎"]
        MySQL ~~~ XEOS ~~~ MeshFS ~~~ Harbor
    end

    L1 ==>|"<span style='white-space:nowrap'>OpenAPI 契约鉴权 · 触发同步与注册</span>"| L2
    L2 ==>|"<span style='white-space:nowrap'>签发短效直传凭证 · 投递 Outbox 异步热化/固化/清理任务</span>"| L3
    L2 -.->|"ACID 事务维护目录<br/>血缘与引用计数（MySQL）"| L4
    L3 ==>|"<span style='white-space:nowrap'>直连读写对象分片、投影热目录与追加镜像层</span>"| L4

    classDef c1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c4 fill:#FFFFFF,stroke:#64748B,stroke-width:1.5px,color:#0F172A;

    class UI,Ext c1;
    class Catalog,Lineage,Gov c2;
    class Transfer,Supply c3;
    class MySQL,XEOS,MeshFS,Harbor c4;

    style L1 fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style L2 fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
    style L3 fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style L4 fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.5px,color:#334155;
```

围绕这套整体架构，资产平台有两条必须自始至终守住的顶层协作约束：

1. **控制面与数据面路径分离**：前端与`CLI`上传百`GB`模型文件、推理节点冷启动拉取权重、或异步同步器将模型从`XSKY XEOS`热化至`XSKY MeshFS`时，字节流全部直连对象存储与并行存储集群，大仓`Go`控制面仅负责权限核验、摘要去重、签发短效预签名`URL`与状态回写，杜绝大文件拖垮控制面内存与网关带宽；
2. **单一持久事实源（`Single Source of Truth`）加多态派生消费**：所有定稿数据集快照与模型权重的**唯一永久底账**统一沉淀在低成本、高耐久的`XSKY XEOS`对象存储中；`XSKY MeshFS`仅作为面向开发与训练集群的**高速热缓存层**按需投影，推理集群的本地`NVMe`盘则作为**无状态本地只读缓存**，任何单座算力集群的缓存盘清空均不影响平台资产的完整恢复。

## 核心资产功能体系与领域模型设计

![六大核心资产模块、三层CAS模型与版本状态机：梳理数据集、模型、镜像、规格、可见性与生命周期GC六大功能域，拆解逻辑资产、不可变版本血缘与CAS物理块三层实体模型及Uploading至Reclaimed单向审计状态机](https://johng.cn/assets/images/image-3-3355e7c9133b2bb8000b60fa0812ec71.webp)

### 核心功能模块与子模块全景矩阵

对照大模型从数据交接、开发调试、规模训练到评测上线的全链路诉求，统一资产平台收口为**六大一级核心功能模块**与**十六个二级子模块**，各模块的职责边界与建设目标如下表所示：

| 核心功能模块 | 二级子模块 | 主要功能职责与关键技术实现 | 核心建设目标 |
| :---: | :--- | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>就绪数据集目录中心</strong></span><br/>（`dataset`） | 多源快照注册与分片秒传 | 支持前序`dataops`模块达标回调注册、本地`64MB`预签名分片并发直传、`S3`桶导入及开源数据集镜像同步 | 统一收口全平台可信训练与评测数据源，杜绝散落网盘的野生未脱敏目录直接入训 |
| | 不可变`Manifest`与元信息预览 | 锁定每个版本的[`Parquet`](https://parquet.apache.org/) / `binidx`分片哈希清单，提供样本行数、模态分布、`Token`规模与防污染审计标签预览 | |
| | 训练热缓存投影编排 | 按需将对象存储冷快照异步热化至`XSKY MeshFS`共享网盘，并以跨命名空间只读影子`PVC`零拷贝挂载进训练容器 | |
| **模型制品与血缘仓库**<br/>（`model`） | 开源基座内网代理同步 | 对接[`HuggingFace`](https://huggingface.co/) / [`ModelScope`](https://github.com/modelscope/modelscope)内网高速源断点拉取基座权重，自动解析`config.json`、词表、架构家族与参数量 | 打通“语料快照→基座→训练作业→评测报告→上线版本”完整可审计血缘链，严防带病上线 |
| | 微调产物与`LoRA`绑定管理 | 归档里程碑权重与`LoRA`适配器（强制校验父基座版本兼容性），支持跨版本共享未改动底座分片实现零冗余存储 | |
| | 安全准入扫描与定稿晋升 | 拦截高危`pickle`反序列化文件（强制推行[`Safetensors`](https://github.com/safetensors/safetensors)），校验分片完整性，结合评测门禁与负责人审批流转`Released`态 | |
| **容器镜像与固化中心**<br/>（`registry`） | 分级预置镜像目录管理 | 按驱动/`CUDA`兼容基线与框架（[`PyTorch`](https://github.com/pytorch/pytorch) / [`Megatron`](https://github.com/NVIDIA/Megatron-LM) / [`Data-Juicer`](https://github.com/datajuicer/data-juicer) / [`vLLM`](https://github.com/vllm-project/vllm)）维护官方认证底座镜像与团队自定义镜像 | 消除运行环境可变标签漂移与千卡冷启动拉取风暴，沉淀开发机手工调试成果 |
| | 容器差量在线固化与扫描 | 清洗开发容器`OverlayFS UpperDir`临时层直推[`Harbor`](https://github.com/goharbor/harbor)生成新版本，联动[`Trivy`](https://github.com/aquasecurity/trivy)漏洞扫描与[`Nydus`](https://github.com/dragonflyoss/nydus)懒加载异步转换 | |
| | 不可变摘要冻结门禁 | 在任务提单期强制将`:v1`等可变标签解析冻结为`repo@sha256:...`不可变摘要写入工作负载规格，保障历史实验精确复现 | |
| **配置与基准规格资产**<br/>（`artifact-meta`） | 标准化`Model Card`与部署卡 | 随模型版本绑定经压测标定的推荐并行度（`TP/PP/EP`）、量化精度、`KV Cache`显存基线与系统提示词模板 | 实现下游训练与推理表单“选定模型即自动回填最优工程参数”，减少人工配错率 |
| | 公开与私域盲测基准集托管 | 独立加密托管公开评测题库与企业私域防注水盲测金标集（对算法研发隐藏原文），仅供防污染扫描与评测流水线只读挂载 | |
| <span style={{whiteSpace: 'nowrap'}}><strong>多租可见性与共享授权</strong></span><br/>（`visibility`） | 三级空间可见性守卫 | 划分**公共预置域**（全员只读）、**虚拟团队域**（团队内协作）与**个人私有域**（对齐个人开发机私密边界），复用全局`RBAC` | 在严守数据与核心权重机密边界的前提下，彻底打破跨团队重复下载存储孤岛 |
| | 跨团队只读快照共享 | 支持团队负责人将指定数据集或模型版本一键签发跨团队只读授权引用，底层零物理文件拷贝直接复用同一`CAS`实体 | |
| **存储配额与冷热`GC`**<br/>（`lifecycle-gc`） | 冷热双池配额账本 | 按虚拟团队分别核定低成本`XSKY XEOS`冷存配额与高单价`XSKY MeshFS`热缓存配额，实时统计去重前后容量占用 | 将昂贵全闪并行存储周转率最大化，并从机制上根绝人工清理误删线上共用分片 |
| | 分布式防击穿预热与`LRU`淘汰 | 对并发热化请求加唯一任务锁防重复拉取；热盘水位超阈值时自动按`LRU`清退零活跃引用的历史冷目录 | |
| | 两阶段引用计数`GC`与碎片清扫 | 软删除校验零在跑工作负载绑定并留出宽限反悔窗，到期单事务扣减`Blob ref_count`归零后物理回收，定时中止超时孤儿分片 | |

### 三层不可变领域模型与版本状态机

在`MySQL 8.4 LTS`元数据账本设计中，为了同时兼顾“业务版本语义清晰”、“跨版本共享底座分片零冗余去重”与“全链路血缘可审计”，资产平台摒弃将逻辑名称与物理文件路径强绑定的扁平单表，而是采用**三层不可变领域模型（`Logical Asset → Immutable Version & Lineage → CAS Physical Blob`）**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 22, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart LR
    subgraph L1 ["<span style='white-space:nowrap'><b>① 逻辑资产层（assets）</b></span>"]
        Asset["<b>逻辑资产主体</b><br/>asset_id · kind (dataset/model/image)<br/>scope (public/team/private) · owner_team<br/>框架标签与架构分类"]
    end

    subgraph L2 ["<span style='white-space:nowrap'><b>② 不可变版本与血缘层（asset_versions）</b></span>"]
        Ver["<b>不可变版本快照（v1 / v2）</b><br/>version_id · manifest_sha256 · status<br/><b>完整血缘指针：</b>parent_model_ver<br/>dataset_ver_ids · producer_job_id<br/>eval_report_ref · runtime_image_digest"]
    end

    subgraph L3 ["<span style='white-space:nowrap'><b>③ 物理内容寻址层（asset_blobs）</b></span>"]
        Blob["<b>CAS 物理字节块与副本索引</b><br/>sha256_digest (PK) · size_bytes<br/>xeos_object_key · ref_count<br/>meshfs_hot_path · last_accessed_at"]
    end

    Asset ==>|"<span style='white-space:nowrap'>1 : N 发布不可变版本</span>"| Ver
    Ver ==>|"<span style='white-space:nowrap'>N : M 清单映射（同名底座与词表共享复用）</span>"| Blob

    classDef c1 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    class Asset c1;
    class Ver c2;
    class Blob c3;
```

依托三层模型，每一个资产版本从创建到最终回收严格遵循**单向可审计生命周期状态机**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 36, "rankSpacing": 52, "padding": 16}}}%%
flowchart LR
    UPL["<b>Uploading</b><br/>分片直传或代理同步中"] ==>|"提交 Manifest<br/>触发完整性与安全门禁"| VAL["<b>Validating</b><br/>SHA-256 核验<br/>防 pickle 投毒扫描"]
    VAL ==>|"校验通过（不可变锁定）"| RDY["<b>Ready</b><br/>开发调试与实验可用"]
    VAL -.->|"格式违规或安全拦截"| FAIL["<b>Rejected</b><br/>记录拒绝原因并待清理"]
    RDY ==>|"挂载评测达标报告<br/>+ 团队负责人审批"| REL["<b>Released</b><br/>生产定稿（可供推理发布）"]
    RDY -->|"手动废弃 / 过期策略"| DEP["<b>Deprecated</b><br/>禁止新任务引用"]
    REL -->|"版本迭代下线"| DEP
    DEP ==>|"活跃工作负载引用归零<br/>+ 宽限期满触发两阶段 GC"| REC["<b>Reclaimed</b><br/>扣减 Blob 引用并异步删对象"]

    classDef init fill:#F1F5F9,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef val fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef ok fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef prod fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef warn fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef err fill:#FEF2F2,stroke:#DC2626,stroke-width:1.5px,color:#0F172A;
    class UPL init;
    class VAL val;
    class RDY ok;
    class REL prod;
    class DEP,REC warn;
    class FAIL err;
```

这套状态机直接解决了两个高频生产事故：第一，未通过基准评测门禁与审批的实验模型处于`Ready`态，只允许在开发机与离线评测中使用，**推理发布接口强制校验仅接受`Released`定稿版本**；第二，一旦版本进入`Ready`或`Released`态，其`manifest_sha256`与关联文件列表永久冻结，任何微调修改都只能生成新版本号，从根源上杜绝“静默覆盖线上权重”。

## 安全准入、冷热分层与引用计数GC设计要点

![安全准入门禁、冷热预热淘汰与两阶段安全GC：覆盖Safetensors防pickle投毒扫描与结构校验、基于MySQL排他锁的XEOS至MeshFS防惊群预热与引用感知LRU淘汰，以及72小时软删宽限期加有序加锁扣减引用计数GC与24小时孤儿分片清扫](https://johng.cn/assets/images/image-4-a66e7c5bae09c5e3490caaee22e598b1.webp)

除了目录与元数据，真正决定企业级资产平台“能不能长期稳健跑下去”的，是以下三项高频被忽视的后台治理机制。

### 权重完整性与反序列化安全准入门禁

从开源社区或外部合作方导入大模型权重时，平台严禁“文件传完就直接标为可用”，必须在`Uploading → Validating`阶段由异步校验器强制执行三道检查：

1. **格式合规与防`pickle`投毒拦截**：生产模型默认强制要求采用零代码执行风险的**[`Safetensors`](https://github.com/safetensors/safetensors)**格式；若历史研究场景确需导入`.bin / .pt`文件，必须经过静态字节码扫描（如[`picklescan`](https://github.com/mmaitre314/picklescan) / [`ModelScan`](https://github.com/protectai/modelscan)检测`os.system`、`eval`、`subprocess`等危险操作码）并显式标记高危告警，生产推理发布策略默认拒绝加载未经转换的`pickle`权重；
2. **结构清单与分片完整性核验**：校验模型根目录是否完备包含`config.json`、`tokenizer_config.json`、`model.safetensors.index.json`（多片权重）且所有声明分片均存在于本次`Manifest`中、摘要与`CAS`记录逐一吻合，提前拦截“少传最后一片权重文件导致上线扩容拉起崩溃”的低级失误；
3. **镜像漏洞与边界扫描联动**：镜像资产在推入[`Harbor`](https://github.com/goharbor/harbor)后，经`Webhook`异步回调更新[`Trivy`](https://github.com/aquasecurity/trivy)高危`CVE`扫描结果与[`Nydus`](https://github.com/dragonflyoss/nydus)转换状态，高危未豁免镜像在生产推理发布环节被自动拦下。

### XEOS与MeshFS冷热分层按需预热及LRU淘汰

在千卡训推一体架构中，`XSKY XEOS`对象存储容量大、单`TB`成本低，而`XSKY MeshFS`高性能并行文件系统单`TB`造价高出数倍。资产平台通过**按需预热（`On-Demand Hydration`）+ 引用感知`LRU`冷淘汰**自动平衡性能与成本：

- **按需预热与分布式防击穿锁**：当训练或开发任务首次引用某个仅存于`XEOS`的公共基座模型或大型语料快照时，资产模块在`MySQL`内对该`manifest_sha256`加唯一热化任务锁（防止`10`个并发提交同时重复拷贝同一份`140 GB`权重），调度后台高速同步任务并发拉取至`MeshFS`规范热目录（如`/share/cas-hot/<sha256>/`），写完校验哈希后原子`rename`切换为就绪态；
- **带活跃引用护栏的`LRU`自动淘汰**：控制面`master_only`巡检协程定时扫描`MeshFS`热缓存目录总容量，当水位超过阈值（如`80%`）时，仅筛选**当前无任何运行中/排队中训练作业及开发机引用的热副本**，按`last_accessed_at`最久未使用顺序逐个清理本地热目录——因为`XEOS`底账丝毫未动，未来再被引用时几分钟内即可透明重建。

### 两阶段引用计数安全GC与孤儿分片清扫

由于多个模型微调版本经常共用相同的词表文件、配置文件乃至未改动的底座分片，资产删除绝不能直接调用`s3.DeleteObject`。平台必须落实**两阶段引用计数安全`GC`**：

1. **活跃工作负载引用锁校验（软删除准入）**：用户删除某资产版本时，控制面先通过`devbox`、`training`、`inference`模块的只读接口确认没有任何活跃实例绑定该`version_id`，通过后仅将其状态置为`Deprecated`并记录软删除宽限期（如`72`小时防误删反悔窗）；
2. **事务扣减引用计数 + 异步物理回收**：宽限期满后，`master_only`后台`GC`协程在单个`MySQL`事务中锁定待回收版本与关联`asset_blobs`行，对各物理块执行`ref_count = ref_count - 1`；仅当`ref_count == 0`且无并发上传引用时，才向`gc_outbox`发件箱投递物理删除任务，由异步清理器幂等删除`XEOS`对象与`MeshFS`残留目录；
3. **孤儿分片自动止损**：对于客户端断网放弃、超过`24`小时未完成的`S3 Multipart Upload`，定时任务自动调用`AbortMultipartUpload`释放对象存储中长期占用配额的碎片数据。

## 版本状态晋升与引用计数GC参考代码

下面给出大仓`apps/backend/internal/service/asset`模块中，基于`MySQL 8.4 LTS`行锁事务与`Outbox`模式实现**不可变版本安全晋升校验**与**两阶段引用计数防误删`GC`**的核心`Go`参考代码（省略常规`CRUD`与外围表映射）：

```go
// apps/backend/internal/service/asset/governance_ref.go —— 资产安全准入校验与两阶段引用计数 GC 参考示例
package asset

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"strings"
	"time"
)

type VersionStatus string

const (
	StatusUploading  VersionStatus = "Uploading"
	StatusValidating VersionStatus = "Validating"
	StatusReady      VersionStatus = "Ready"
	StatusReleased   VersionStatus = "Released"
	StatusDeprecated VersionStatus = "Deprecated"
	StatusReclaimed  VersionStatus = "Reclaimed"
)

// ActiveUsageChecker 由控制面注入，跨模块只读查询 devbox/training/inference 是否仍引用目标资产版本
type ActiveUsageChecker interface {
	CountActiveWorkloadsByAssetVersion(ctx context.Context, versionID string) (int64, error)
}

// ValidateModelManifest 执行入库前模型格式合规与防 pickle 投毒门禁校验
func ValidateModelManifest(files []string, allowUnsafePickle bool) error {
	var hasConfig, hasWeights bool
	for _, f := range files {
		base := filepath.Base(f)
		ext := strings.ToLower(filepath.Ext(base))
		if base == "config.json" {
			hasConfig = true
		}
		switch ext {
		case ".safetensors":
			hasWeights = true
		case ".bin", ".pt", ".pth", ".pkl":
			if !allowUnsafePickle {
				return fmt.Errorf("检测到非安全序列化权重文件 %q，生产模型库强制要求转换为 Safetensors 格式以阻断反序列化投毒", base)
			}
			hasWeights = true
		}
	}
	if !hasConfig || !hasWeights {
		return fmt.Errorf("模型清单不完整：必须同时包含 config.json 与有效模型权重文件")
	}
	return nil
}

// MarkVersionDeprecated 软删除第一阶段：校验零活跃工作负载绑定后进入宽限期
func MarkVersionDeprecated(
	ctx context.Context, db *sql.DB, checker ActiveUsageChecker,
	versionID string, gracePeriod time.Duration,
) error {
	activeCnt, err := checker.CountActiveWorkloadsByAssetVersion(ctx, versionID)
	if err != nil {
		return fmt.Errorf("query active workload refs: %w", err)
	}
	if activeCnt > 0 {
		return fmt.Errorf("资产版本 %s 仍被 %d 个运行中或排队中的开发/训练/推理实例引用，禁止下线删除", versionID, activeCnt)
	}

	reclaimAfter := time.Now().Add(gracePeriod)
	res, err := db.ExecContext(ctx, `
		UPDATE asset_versions
		SET status = ?, reclaim_after = ?, updated_at = NOW()
		WHERE id = ? AND status IN (?, ?)
	`, StatusDeprecated, reclaimAfter, versionID, StatusReady, StatusReleased)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return fmt.Errorf("版本 %s 当前状态不允许流转为 Deprecated", versionID)
	}
	return nil
}

// ReclaimExpiredVersion 物理回收第二阶段（master_only 协程调用）：单事务安全扣减 CAS 引用计数并投递物理删除发件箱
func ReclaimExpiredVersion(ctx context.Context, db *sql.DB, versionID string) (reclaimedDigests []string, err error) {
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback()
		}
	}()

	// 1. 行锁校验版本已过宽限期，防止与并发重新激活或重复 GC 冲突
	var status string
	var reclaimAfter time.Time
	if err = tx.QueryRowContext(ctx, `
		SELECT status, reclaim_after FROM asset_versions WHERE id = ? FOR UPDATE
	`, versionID).Scan(&status, &reclaimAfter); err != nil {
		return nil, err
	}
	if VersionStatus(status) != StatusDeprecated || time.Now().Before(reclaimAfter) {
		return nil, nil
	}

	// 2. 按确定性字典序锁定关联 CAS 物理块，彻底规避并发事务死锁
	rows, err := tx.QueryContext(ctx, `
		SELECT b.sha256_digest, b.xeos_object_key, b.ref_count
		FROM asset_version_blobs vb
		JOIN asset_blobs b ON b.sha256_digest = vb.sha256_digest
		WHERE vb.version_id = ?
		ORDER BY b.sha256_digest ASC
		FOR UPDATE
	`, versionID)
	if err != nil {
		return nil, err
	}
	type blobRef struct {
		digest, objKey string
		refCount       int64
	}
	var refs []blobRef
	for rows.Next() {
		var r blobRef
		if err = rows.Scan(&r.digest, &r.objKey, &r.refCount); err != nil {
			rows.Close()
			return nil, err
		}
		refs = append(refs, r)
	}
	rows.Close()

	// 3. 逐块扣减引用计数：仅当归零时写入 gc_outbox，绝不误删跨版本共享分片
	for _, r := range refs {
		nextCnt := max(r.refCount-1, 0)
		if _, err = tx.ExecContext(ctx, `
			UPDATE asset_blobs SET ref_count = ?, updated_at = NOW() WHERE sha256_digest = ?
		`, nextCnt, r.digest); err != nil {
			return nil, err
		}
		if nextCnt == 0 {
			if _, err = tx.ExecContext(ctx, `
				INSERT INTO asset_gc_outbox (sha256_digest, xeos_object_key, state, created_at)
				VALUES (?, ?, 'PENDING', NOW())
				ON DUPLICATE KEY UPDATE state = 'PENDING'
			`, r.digest, r.objKey); err != nil {
				return nil, err
			}
			reclaimedDigests = append(reclaimedDigests, r.digest)
		}
	}

	// 4. 解除版本块关联并置终态 Reclaimed，提交事务后由异步 Worker 消费 outbox 清理 XEOS 与 MeshFS
	if _, err = tx.ExecContext(ctx, `DELETE FROM asset_version_blobs WHERE version_id = ?`, versionID); err != nil {
		return nil, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE asset_versions SET status = ?, updated_at = NOW() WHERE id = ?`, StatusReclaimed, versionID); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return reclaimedDigests, nil
}
```

借助按`sha256_digest`升序加行锁与`asset_gc_outbox`发件箱模式，即便并发回收多个衍生微调版本，也不会发生数据库死锁或对象存储残留不一致；当异步消费协程再次确认`asset_blobs.ref_count == 0`后，再执行幂等对象删除即可实现`100%`防误删。

## 总结

构建企业级统一`AI`资产平台，必须先跳出单一文件传输视角，站在全局物料治理高度夯实架构与数据模型：

1. **厘清资产边界，坚持重底座复用与薄控制面自研**：直接复用双轨存储底座、[`Harbor`](https://github.com/goharbor/harbor) / [`Dragonfly`](https://github.com/dragonflyoss/dragonfly) / [`Nydus`](https://github.com/dragonflyoss/nydus)镜像分发全栈与[`Trivy`](https://github.com/aquasecurity/trivy) / [`ModelScan`](https://github.com/protectai/modelscan)安全扫描引擎，由大仓`asset`与`registry`模块统一收口四大资产目录、不可变血缘与双轨编排，避开多套开源工具拼装引发的血缘割裂、传输瓶颈与跨系统状态失真。
2. **落地四层分离架构与单一事实源原则**：控制面专注元数据、权限、血缘与短效凭证签发，大流量字节流直连底层存储；以`XSKY XEOS`作为全量不可变底账，按需派生`XSKY MeshFS`训练热副本与推理无状态本地缓存。
3. **以三层`CAS`模型与严格状态机锁住血缘与准入安全**：将逻辑资产、不可变版本血缘与内容寻址物理块解耦，用[`Safetensors`](https://github.com/safetensors/safetensors)安全准入拦截反序列化投毒，以`Ready → Released`门禁守护生产推理上线质量。
4. **用引用计数两阶段`GC`与冷热`LRU`消除存储黑洞**：结合活跃工作负载引用核验、宽限期软删除、事务引用计数扣减与超时孤儿分片清理，在释放昂贵存储空间的同时绝对保护线上共享分片安全。

## 参考资料

- [lakeFS: Git-Like Data Version Control for Object Storage](https://github.com/treeverse/lakeFS)
- [DVC: Data Version Control & Machine Learning Experiment Management](https://github.com/treeverse/dvc)
- [Pachyderm: Data Versioning and Data-Driven Pipelines for Kubernetes](https://github.com/pachyderm/pachyderm)
- [MLflow Model Registry & Artifact Lineage Architecture](https://mlflow.org/docs/latest/ml/model-registry/)
- [Kubeflow Hub (Model Registry): Centralized ML Model Metadata & Catalog](https://github.com/kubeflow/hub)
- [OpenCSG CSGHub: Open-Source Platform for LLM & Dataset Asset Management](https://github.com/OpenCSGs/csghub)
- [CNCF Harbor: Cloud Native Container & OCI Artifact Registry](https://github.com/goharbor/harbor)
- [CNCF Dragonfly: Intelligent P2P-Based Image and File Distribution System](https://github.com/dragonflyoss/dragonfly)
- [Dragonfly Nydus: OCI Image Service and RAFS Lazy-Loading Ecosystem](https://github.com/dragonflyoss/nydus)
- [Harbor Acceleration Service (acceld): Automated Image Conversion for Nydus](https://github.com/goharbor/acceleration-service)
- [Aqua Security Trivy: Comprehensive Container & Artifact Vulnerability Scanner](https://github.com/aquasecurity/trivy)
- [Safetensors: Zero-Copy Safe Tensor Serialization Specification](https://github.com/safetensors/safetensors)
- [Protect AI ModelScan: Security Scanning for Serialized ML Models](https://github.com/protectai/modelscan)
- [picklescan: Static Security Scanner for Python Pickle & PyTorch Weights](https://github.com/mmaitre314/picklescan)
- [GoFrame: Modular, Powerful, High-Performance Go Application Framework](https://github.com/gogf/gf)
- [OCI Distribution & Image Manifest Specification v1.1](https://github.com/opencontainers/image-spec/blob/main/spec.md)
