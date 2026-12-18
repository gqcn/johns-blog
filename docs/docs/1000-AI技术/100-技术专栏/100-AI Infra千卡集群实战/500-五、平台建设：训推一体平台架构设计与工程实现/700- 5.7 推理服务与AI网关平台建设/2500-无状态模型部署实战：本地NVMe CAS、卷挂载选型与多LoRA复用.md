---
slug: "/ai/thousand-gpu-cluster/stateless-model-serving-local-nvme-cas-and-multi-lora"
title: "63 | 无状态模型部署实战：本地NVMe CAS、卷挂载选型与多LoRA复用"
hide_title: true
keywords:
  - 千卡集群实战
  - 无状态模型部署
  - 本地NVMe CAS缓存
  - S3内容寻址分发
  - 权重存储卷选型
  - hostPath与emptyDir
  - CSI内联临时卷
  - ImageVolume镜像卷
  - 模型权重存储路径
  - flock跨容器锁
  - 原子rename防脏读
  - subPath只读隔离
  - 单基座多LoRA复用
  - 不可变初始化加载
  - vLLM生产清单
  - Ubuntu 26.04实战
description: "在线推理若直接挂载跨节点共享网盘极易引爆扩容冷启动风暴，同机多副本并发拉取权重更暗藏文件写冲突风险。拆解S3 CAS不可变版本治理、Kubernetes五类卷挂载选型决策、本地NVMe防冲突路径规划与单基座多LoRA不可变部署实战。"
toc_max_heading_level: 3
date: "2026-12-18"
last_update:
  date: "2026-12-18"
---

## 无状态权重分发与版本治理

![纯无状态本地NVMe CAS缓存加载架构与生产级调优避坑：Model-Fetcher十六路并发拉取、vLLM关键调优参数及CUDA Graph与SSE优雅排水护栏](<assets/大模型推理引擎核心原理与调优：连续批处理、PagedAttention与量化加速/image-3.webp>)

完成上一篇的推理引擎选型（`vLLM`与`SGLang`双引擎目录）及单实例内核参数调优后，紧接着便直面在线推理服务落地中最核心的基础设施工程挑战：**如何将几十至上百`GB`的定稿模型权重，以纯无状态、高并发、防冲突、可追溯且最小安全面的方式交付到生产计算节点运行**？

在落地无状态部署模块（`model-serving`）时，严格遵循[资产平台底层存储编排与大制品加速建设](/ai/thousand-gpu-cluster/unified-asset-registry-csi-multipart-upload-and-image-commit)确立的存储解耦原则：**在线推理容器不挂载`XSKY MeshFS`跨节点共享网盘，而是依托节点本地`NVMe CAS`只读缓存盘实现快速拉起与多底座复用**。

在线推理池的权重分发需要同时解决**版本可追溯**与**高并发弹性冷启动**两大难题。实践中常有两类核心疑问：**为什么不直接用`Git`或[`Git-LFS`](https://git-lfs.com/)管理并拉取模型权重**？**以`S3`对象存储为主拉取时，版本管理又该如何实现**？本专栏采用**控制面元账本管版本 + 数据面`S3`直连加本地`NVMe CAS`缓存**的分层设计：

1. **为什么不用`Git`而以`S3`直拉为主**：原生`Git`面向文本代码差分压缩，而百`GB`级[`Safetensors`](https://github.com/safetensors/safetensors)浮点权重熵极高、几乎不可压缩，微调后字节大面积变动会导致`.git/objects`对象库急剧膨胀、`repack`耗尽内存与`CPU`。即便是[`Git-LFS`](https://git-lfs.com/)（更适合中小规模模型社区协作），在推理节点高并发弹性扩容时仍存在三类短板：
   - 一是拉取检出往往在`.git/lfs/objects`与工作区产生双倍占盘，浪费珍贵的本地`NVMe`空间；
   - 二是几十个推理`Pod`并发冷启易使`Git`服务端与`LFS Batch API`成为瓶颈；
   - 三是无状态推理容器只需只读权重文件，引入分支、工作树和`Git`凭据徒增状态复杂度与安全面。

    相比之下，直接面向分布式`S3`对象存储（如`XSKY XEOS`）做并发分片拉取，既能吃满多节点存储带宽，又能天然保持推理节点无状态。
2. **不用`Git`如何实现模型权重的版本管理**：如同容器镜像由`OCI Registry`（`Manifest + Layer@sha256`）而非`Git`做版本治理，模型权重的版本与血缘统一收口于[统一AI资产平台](/ai/thousand-gpu-cluster/unified-ai-asset-platform-architecture-and-governance)的**`MySQL`三层不可变模型 + `S3 CAS`内容寻址实体池**：
   - **不可变版本与回滚**：`assets`（逻辑模型）→`asset_versions`（不可变版本号与`manifest_sha256`）→`asset_blobs`（按`SHA-256`存储的物理分片）；线上推理清单强制锁定不可变`@sha256`摘要，任何微调只生成新版本而不覆盖旧版本，异常时切换摘要即可秒级回滚。
   - **跨版本物理去重与安全治理**：不同微调版本共用未改动的词表、配置或底座分片时，底层`S3`仅保留单份物理块并通过引用计数执行防误删`GC`；同时内建“语料快照 → 基座 → 训练作业 → 评测报告”全链路血缘、`Safetensors`防`pickle`投毒校验以及`Ready → Released`上线审批门禁，补齐`Git`原生不具备的`AI`治理能力。
3. **控制面零转发与`model-fetcher`本地`NVMe CAS`并发缓存**：拉取链路严格执行**控制面与数据面路径分离**——资产控制面仅在部署期校验`Released / Safetensors`准入并返回不可变`@sha256 URI`，在启动期未命中缓存时仅返回数十`KB`的分片`Manifest`与短效只读预签名`URL`（或由`model-fetcher`凭受控只读凭证直读`S3`中的不可变`Manifest`），**绝不经由业务服务代理转发百`GB`权重字节流**。每个推理`Pod`启动时，由自动注入的`model-fetcher InitContainer`先加宿主机本地文件锁防同机多副本重复下载，再检查宿主机本地`NVMe`缓存目录（如`/var/lib/ai-platform/model-cache/bases/<model>@sha256:...`）：命中则零网络传输秒级跳过；未命中则`16`路并发**直连**`XSKY XEOS`对象存储拉取`cas/blobs`物理分片，逐片核验`SHA-256`后原子`rename`落盘，最终由主推理容器按`subPath`只读挂载加载。

下面通过端到端交互时序图，完整展示部署期控制面版本解析、启动期本地`NVMe CAS`查重与`S3`并发直拉，以及运行期只读映射入显存的全链路数据流：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorderColor": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "labelBoxBkgColor": "#E2E8F0", "labelBoxBorderColor": "#64748B", "labelTextColor": "#0F172A", "loopTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 42, "width": 146, "height": 50, "messageMargin": 30, "boxMargin": 12, "noteMargin": 10, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant Serving as 推理发布模块<br/>model-serving
    participant Asset as AI 资产控制面<br/>MySQL CAS 账本
    participant S3 as XSKY XEOS<br/>S3 CAS 分片底座
    participant Fetcher as InitContainer<br/>model-fetcher
    participant Node as 本地 NVMe CAS<br/>与 vLLM / SGLang

    Note over Serving,Fetcher: 阶段一：部署期（控制面查表准入并下发不可变 @sha256 URI，零权重字节流）
    Serving->>Asset: GetVerifiedModelCard<br/>(modelVerID)
    Asset-->>Serving: 校验 Released / Safetensors<br/>返回 @sha256 URI 与基线
    Serving->>Fetcher: 渲染 Deployment 注入 --artifact-uri，Pod 调度启动 InitContainer

    Note over Asset,Node: 阶段二：Pod 启动期（控制面仅下发清单与预签名，权重本体 16 路并发直连 S3）
    Fetcher->>Node: 加宿主机文件锁防重<br/>查本地 CAS 缓存目录

    alt 命中本地 NVMe 缓存
        Node-->>Fetcher: 目录已就绪（零网络传输）<br/>释放文件锁跳过下载
    else 首次调度未命中（冷拉取）
        Fetcher->>Asset: 请求分片 Manifest 与只读预签名 URL<br/>（仅数 KB 元数据，控制面绝不转发字节流）
        Asset-->>Fetcher: 返回 cas/blobs 映射清单<br/>与 15 分钟有效 S3 预签名列表
        Fetcher->>S3: 16 路并发直连拉取<br/>cas/blobs 物理分片
        S3-->>Fetcher: 并行回传 Safetensors<br/>与词表物理分片字节流
        Fetcher->>Node: 校验 SHA-256 原子 rename<br/>落盘就位并释放文件锁
    end

    Fetcher->>Node: 校验落盘后退出<br/>主容器按 subPath 只读挂载
    Note over Fetcher,Node: 阶段三：运行期免挂共享网盘<br/>主容器从本地 NVMe 秒级加载权重入 HBM
```

## 权重存储卷挂载选型与架构决策

明确数据面由`model-fetcher`并发直连`S3`拉取后，紧接着需要敲定一项直接影响集群稳定性、安全合规与弹性能力的底层存储编排决策：**拉取至计算节点的百`GB`级模型权重，在[`Kubernetes`](https://kubernetes.io/)工作负载清单（`Pod.spec.volumes`）中应选用哪类卷挂载机制承接落盘与只读加载**？

从`Pod`卷挂载语义与后端存储生命周期出发，无状态在线推理的权重落地主要围绕五类标准`Volume`挂载机制展开：**受控节点本地目录卷（[`hostPath`](https://kubernetes.io/docs/concepts/storage/volumes/#hostpath)）**、**`Pod`级临时卷（`emptyDir`）**、**持久化申领卷（[`PVC`](https://kubernetes.io/docs/concepts/storage/persistent-volumes/)，由底层存储或`CSI`驱动供给，按后端形态又分为共享并行存储、节点本地`Local PV`与缓存/对象只读卷）**、**内联[`CSI`临时卷](https://kubernetes.io/docs/concepts/storage/ephemeral-volumes/)（`csi`，无需`PVC`而随`Pod`生命周期按需挂载）**，以及`Kubernetes v1.35`默认开启（`Beta`阶段，需搭配`containerd 2.1+`等兼容运行时）的**原生`OCI`镜像卷（[`ImageVolume`](https://kubernetes.io/docs/tasks/configure-pod-container/image-volumes/)）**。七种典型落地形态的核心能力与工程权衡对照如下：

| `Pod`卷挂载类型与后端形态 | 节点级多副本去重 | 无状态弹性与漂移 | `PSS`合规与安全面 | 运维复杂度与典型适用场景 |
| :---: | :--- | :--- | :--- | :--- |
| **`hostPath`受控节点本地卷**<br/>`type: Directory` + `InitContainer`（本专栏采用） | **支持**（同机多副本、滚动新旧`Pod`与同机`PD`实例共享单份只读权重） | **完全无状态**（任意节点漂移，热节点`0`秒命中，冷节点自动回源拉齐） | [`PSS`](https://kubernetes.io/docs/concepts/security/pod-security-standards/)的`Baseline / Restricted`级别默认禁止，需由平台控制面与准入策略锁死白名单路径并配合`subPath`只读隔离 | **极低**（无常驻存储代理与`FUSE`链路）；适合**自建专属智算集群、追求极简故障域与本地原生盘性能** |
| **`emptyDir` `Pod`级临时卷**<br/>配`sizeLimit` + `InitContainer` | 不支持（同机每个`Pod`各占一份百`GB`磁盘空间） | **完全无状态**（不依赖宿主机预置目录，可移植性极高） | **原生通过`PSS Restricted`**（零宿主机路径暴露） | **极低**（随`Pod`销毁自动回收）；适合**禁止`hostPath`的跨云/托管受限集群或低频弹性服务** |
| **`PVC`共享并行存储卷（`RWX / ROX`）**<br/>对接`XSKY MeshFS` / `Lustre`等并行存储 | 跨机全集群仅存单份，免单机重复拉取 | 强绑定同一机房共享网盘故障域，跨区/跨云漂移受限 | 原生通过`PSS`审计，支持`ReadOnlyMany`内核只读 | 中高（运维并行存储集群与元数据高可用）；**本专栏在线推理明确规避**，避免扩容并发冷启打爆元数据及训练`I/O`抖动传导 |
| **`PVC`节点本地持久卷（`RWO Local PV`）**<br/>对接本地静态/动态持久卷供给器 | **不支持**（`RWO`卷无法在同机多副本间自由共享） | **破坏无状态语义**（`PV`通过`nodeAffinity`锁死宿主机，阻碍`Deployment`跨机漂移与`maxSurge`扩容） | 原生通过`PSS`审计，容量受`Quota`管控 | 高（被迫退化为`StatefulSet`且缩容重建仍易反复清盘重拉）；**不适合无状态在线推理**，更适合数据库等有状态服务 |
| **`PVC`缓存/对象只读卷（`ROX`）**<br/>对接[`Fluid`](https://github.com/fluid-cloudnative/fluid)、[`JuiceFS CSI`](https://github.com/juicedata/juicefs-csi-driver)或[`Mountpoint S3 CSI`](https://github.com/awslabs/mountpoint-s3-csi-driver) | **支持**（依托分布式缓存运行时或节点本地缓存层实现只读复用） | **无状态友好**（跨节点共享只读数据源，可按需预热与弹性扩缩） | **原生通过`PSS Restricted`**（经由标准`PVC`抽象隔离宿主机路径） | 较高（需维护`FUSE`挂载面、分布式缓存集群及只读`PV/PVC`生命周期，防`FUSE`进程异常导致挂载僵死）；适合**多租合规且已建有统一数据缓存底座的平台** |
| **`csi`内联临时卷（`CSI Ephemeral`）**<br/>无需`PVC`，如[`model-csi-driver`](https://github.com/modelpack/model-csi-driver)或自研只读`CAS`节点驱动 | **支持**（节点`CSI`插件统一管理本地`NVMe`缓存并`bind mount`只读投影） | **完全无状态**（`Pod`内联声明模型标识，随调度生命周期自动挂卸） | **原生通过`PSS Restricted`**（`csi`卷受`Restricted`放行且零`hostPath`暴露） | 较高（需开发或维护长驻特权`CSI Node DaemonSet`与`kubelet`挂载超时链路）；适合**强`PSS Restricted`合规且需消除`PVC`编排开销的大规模推理平台** |
| **`image`原生`OCI`镜像卷（[`ImageVolume`](https://kubernetes.io/docs/tasks/configure-pod-container/image-volumes/)）**<br/>模型封装为`OCI Artifact` | **支持**（由容器运行时镜像层与`Dragonfly P2P`统一去重缓存） | **完全无状态**（声明式只读卷，免手写`InitContainer`） | 零`hostPath`暴露，复用标准镜像拉取凭据与签名体系 | 中（需将百`GB`权重额外封装双写至`OCI Registry`并联动运行时`GC`）；适合**已全面采用`OCI`模型打包标准的`Kubernetes v1.35+`云原生平台** |

综合故障域隔离、无状态弹性、存储数据面一致性与运维复杂度四条主轴，**本专栏在自建专属智算集群中采用「受控`hostPath`（`type: Directory`）+ `model-fetcher InitContainer`」作为单机与多机在线推理的落地基线**，核心决策理由如下：

1. **明确排除两类传统持久化`PVC`（共享并行存储`PVC`与节点本地`Local PVC`）**：
   - **不用共享并行存储`PVC`**：严格守住训推存储故障域物理隔离底线。在线服务早晚峰突发扩容时，数十个实例同时经共享网盘拉起百`GB`权重极易制造元数据与带宽风暴，更会将训练侧实验脚本的异常`I/O`或网盘维护窗口直接传导为线上核心业务抖动；
   - **不用节点本地`Local PVC`**：许多工程师直觉认为“落本地`NVMe`盘就应该建`Local PV/PVC`”，但`Local PVC`本质上是**节点强粘性的有状态存储原语**——一旦绑定`Node A`，`Deployment`在节点故障重建、滚动更新`maxSurge`与水平扩缩时都无法跨机漂移，同机多副本也无法共享同一个`RWO`本地卷；即便强行改用`StatefulSet`配`volumeClaimTemplates`（哪怕开启`persistentVolumeClaimRetentionPolicy`自动回收`PVC`），也依然丧失无状态滚动发布的灵活性与同机共享能力，违背在线推理的无状态编排语义。
2. **现阶段选用受控`hostPath Directory`，暂不引入缓存型只读`PVC`、`csi`内联临时卷或`ImageVolume`**：
   - **同机物理零拷贝复用，压降冷启与占盘**：相比`Pod`级`emptyDir`每次重建或同机多副本都要重复拉取并占满多份百`GB`空间，宿主机独立`NVMe CAS`目录可被同机多副本、滚动新旧`Pod`与同机`PD`实例零拷贝共享，热节点冷启网络拉取耗时直接归零；
   - **极简运行态故障域，零常驻存储代理与`FUSE`风险**：`model-fetcher`仅在`Pod`初始化期一次性运行，校验落盘即退出；运行期[`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang)直接经内核原生文件系统（`XFS / ext4`）读取本地`NVMe`，既无用户态`FUSE`转发损耗，也彻底规避缓存型只读`PVC`或`csi`内联临时卷依赖的长驻守护进程（`FUSE / CSI Node DaemonSet`）异常重启导致存量推理容器挂载点失效（`Transport endpoint is not connected`）的批量故障面；
   - **直连`S3 CAS`唯一事实源，零制品格式双写**：直接消费统一资产中心在`XSKY XEOS`中沉淀的`cas/blobs`物理分片，无需像`ImageVolume`那样将百`GB`浮点权重额外打包并双份同步至`Harbor OCI Registry`，避免构建流水线耦合与仓库容量翻倍；
   - **用平台控制面与准入护栏收口`hostPath`安全边界**：`PSS`禁止通用业务自由声明`hostPath`，防范的是租户随意挂载宿主机`/`、`/etc`或运行时套接字实现容器逃逸。在自建专属推理池中，业务方不直接编写底层`Pod YAML`，平台渲染器与集群`ValidatingAdmissionPolicy`将`hostPath.path`严格锁死在唯一白名单目录`/var/lib/ai-platform/model-cache`且强制`type: Directory`，同时主容器按`subPath`精确只读挂载并关闭`automountServiceAccountToken`，将安全面压缩至最小可控范围。
3. **跨云受限环境与中长期演进的分流边界**：
   - **禁止`hostPath`的托管云或轻量受限集群**：无缝切至带`sizeLimit`的**`emptyDir`**（挂载在节点独立`NVMe`临时盘），以重启重拉带宽换取纯`Pod`级可移植性；
   - **必须严格执行`PSS Restricted`且要保留节点级去重缓存的多租平台**：可按团队现有底座分流至**缓存型只读`PVC`**（如[`Fluid`](https://github.com/fluid-cloudnative/fluid) / [`JuiceFS CSI`](https://github.com/juicedata/juicefs-csi-driver) / [`Mountpoint S3 CSI`](https://github.com/awslabs/mountpoint-s3-csi-driver)），或将本地`NVMe CAS`拉取与目录管理下沉封装为**`csi`内联临时卷**（如[`model-csi-driver`](https://github.com/modelpack/model-csi-driver)或自研只读`CAS`节点驱动），由`kubelet`在`NodePublishVolume`阶段只读`bind mount`入容器，在零`hostPath`声明的前提下原生通过`PSS Restricted`审计；
   - **全面采用`OCI`模型打包标准的新建`Kubernetes v1.35+`平台**：待资产流水线与运行时（`containerd 2.1+`）齐备后，可按需评估原生**`image`镜像卷（[`ImageVolume`](https://kubernetes.io/docs/tasks/configure-pod-container/image-volumes/)）**，复用镜像分发与`Dragonfly P2P`缓存体系。

## 本地NVMe缓存路径规划与防冲突

确定「受控`hostPath Directory` + `InitContainer`」挂载架构后，宿主机本地`NVMe`盘的**物理挂载分层、目录树规范、跨容器并发写锁与原子切换路径以及主容器只读投影方式**必须一次设计严密，否则在同机多`Pod`并发冷启与多租混跑下极易出现“掉盘写爆系统根盘”、“并发写覆盖或半截脏读”以及“跨租户窥探同机私有权重”三类生产事故。

推理节点在装机初始化阶段将独立本地`NVMe`数据盘（推荐`XFS`或`ext4`）挂载至父目录**`/var/lib/ai-platform`**，并仅在该`NVMe`文件系统内部创建**`model-cache/`**子目录与哨兵文件。整套本地`NVMe CAS`目录层级规范如下：

```text
/var/lib/ai-platform/               # Dedicated NVMe mount (XFS/ext4)
└── model-cache/                    # Created ONLY on NVMe (Directory guard)
    ├── .mounted                    # Sentinel checked by model-fetcher
    ├── .locks/                     # Per-artifact flock files
    │   ├── base-9f4c2a....lock
    │   └── lora-3b1d8e....lock
    ├── .staging/                   # Same-FS temp dir for atomic rename
    │   └── <pod-uid>-<digest>.tmp/
    ├── blobs/                      # Immutable 0444 CAS blobs (dedup pool)
    │   └── sha256/9f/9f4c2a...
    ├── bases/                      # Base model views (hardlinked to blobs)
    │   └── qwen25-72b-fp8@sha256:9f4c2a.../
    │       ├── .ready              # Final manifest digest & size marker
    │       ├── config.json
    │       ├── tokenizer.json
    │       ├── model.safetensors.index.json
    │       └── model-00001-of-00016.safetensors
    ├── loras/                      # LoRA views (hardlinked to blobs)
    │   ├── qwen25-72b-cs@sha256:3b1d8e.../
    │   │   ├── .ready
    │   │   ├── adapter_config.json
    │   │   └── adapter_model.safetensors
    │   └── qwen25-72b-legal@sha256:7a90f1.../
    └── .gc-meta/                   # LRU timestamps & active ref index
        └── lru-index.json
```

对应的写入隔离、原子切换与容器双视图挂载流向如下图所示：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorderColor": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 28, "rankSpacing": 56, "padding": 18, "subGraphTitleMargin": {"top": 12, "bottom": 20}}}}%%
flowchart TB
    Init["<b>InitContainer: model-fetcher</b><br/>读写挂载 /cache（校验落盘后立即退出）"]

    subgraph WriteZone ["<span style='white-space:nowrap'><b>宿主机 NVMe 控制与写入区</b>（/var/lib/ai-platform/model-cache · 仅 InitContainer 读写）</span>"]
        direction LR
        Sentinel[".mounted<br/>掉盘哨兵校验"]
        Locks[".locks/<br/>flock 防并发重拉"]
        Blobs["blobs/sha256/<br/>0444 物理块去重池"]
        Staging[".staging/<br/>同盘暂存与硬链接组装"]
        Blobs -.->|"同盘硬链接"| Staging
    end

    subgraph ServeZone ["<span style='white-space:nowrap'><b>宿主机 NVMe 不可变服务视图区</b>（同盘原子 rename 就位 · 支持 subPath 穿透）</span>"]
        direction LR
        BaseDir["bases/qwen25-72b@sha256:...<br/>.ready + 硬链接权重"]
        LoraDir["loras/customer-svc@sha256:...<br/>.ready + 硬链接适配器"]
        GCMeta[".gc-meta/<br/>LRU 与活跃引用索引"]
    end

    Engine["<b>主容器: vLLM / SGLang</b><br/>按 subPath 精确只读挂载获授模型与 LoRA"]
    Cleaner["<b>节点轻量定时 LRU 清理</b><br/>超 80% 仅回收零引用冷目录与孤儿 blob"]

    Init -->|"① 验哨兵 · 持锁并发拉取"| WriteZone
    Staging -->|"② 全片验签 · 原子 rename"| BaseDir
    Staging -->|"② 原子 rename"| LoraDir
    BaseDir ==>|"③ readOnly subPath 投影"| Engine
    LoraDir ==>|"③ readOnly subPath 投影"| Engine
    GCMeta -.->|"④ 核验本机活跃 Pod 引用"| Cleaner

    classDef ctrl fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef serve fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef pod fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef gc fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;

    class Sentinel,Locks,Staging,Blobs ctrl;
    class BaseDir,LoraDir serve;
    class Init,Engine pod;
    class GCMeta,Cleaner gc;

    style WriteZone fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style ServeZone fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

这套目录与挂载设计背后的**六项关键工程约束**如下：

1. **挂载点与缓存根分层，双重阻断掉盘误写系统根盘**：许多集群直接把磁盘挂载在`/var/lib/ai-platform/model-cache`本身，一旦节点掉盘或`fstab`卸载失败，该空目录仍在`/`根文件系统上存在，仅靠`hostPath.type: Directory`根本拦不住百`GB`权重灌爆系统盘引发`kubelet DiskPressure`全机驱逐。将独立`NVMe`盘挂载在父目录`/var/lib/ai-platform`、仅在`NVMe`文件系统内创建`model-cache/`与`.mounted`哨兵文件后，掉盘时`model-cache/`目录直接消失，`kubelet`阶段即刻熔断阻断，叠加`model-fetcher`启动首行强校验`/cache/.mounted`形成双重护栏；同时严禁权重落入容器默认`OverlayFS`可写层污染`/var/lib/containerd`。
2. **`.locks/`跨容器`flock`互斥锁与同盘`.staging/`原子切换，彻底消除同机多`Pod`写冲突与半截脏读**：同机多个推理`Pod`通过`hostPath`共享同一宿主机`Linux`内核与底层`inode`，内核级排他锁`flock(LOCK_EX)`可天然跨容器生效。当多个同模型副本并发冷启时，各`model-fetcher`先对`.locks/<digest>.lock`加排他锁——首副本二次检查（`Double-Check`）`.ready`不存在后执行`16`路并发拉取，其余副本阻塞等待零写盘，待首副本落盘释放锁后二次检查命中即秒级放行。由于`flock`绑定进程文件描述符，即使持锁`Pod`中途被`OOMKill`或`SIGKILL`强杀，内核也会瞬间自动释放锁而无死锁隐患；工程上须注意**释放锁时严禁删除`.lock`文件**（保持`0`字节锁文件复用），防止`unlink`重建导致并发进程锁住不同`inode`而击穿互斥保护。下载分片全程写入按`Pod UID`隔离的同分区`.staging/<pod-uid>-<digest>.tmp/`，逐片核验`SHA-256`无误并最后写入`.ready`标记文件后，执行同文件系统`O(1) POSIX rename()`原子切换至`bases/`或`loras/`目标路径，确保任何并发读容器绝不加载半截损坏权重。
3. **`blobs/`原子落位加同盘硬链接（`Hardlink`），兼顾跨模型共享块防冲突与`subPath`只读隔离**：不可变分片实体以`0444`权限沉淀于`blobs/sha256/<前两位>/<摘要>`，再以同分区**硬链接**拼装出`bases/<model>@sha256:...`与`loras/<name>@sha256:...`标准`HuggingFace`目录结构。当同机两个`Pod`并发拉取**不同模型**（模型级锁不同）却共用同一词表或公共分片时，写入`blobs/`同样**严禁直写目标路径**，而应先写入各自`.staging/<pod-uid>/`临时文件并设`0444`，再经同盘原子`rename()`或`link()`落位（遇`EEXIST`直接复用既有只读`inode`并删除临时文件），绝不覆写已被其他容器读取的物理`inode`。视图目录刻意选用**硬链接而非软链接（`Symlink`）**：硬链接直接指向底层`inode`，当主容器仅通过`subPath`挂载单个模型子目录时，无需暴露`blobs/`父目录即可完全透明地读取所有权重分片（而软链接会因跨挂载边界找不到目标路径而失效），同时实现跨版本公共分片物理零重复占盘。
4. **容器双视图权限隔离（`InitContainer`读写根 vs 主容器`subPath`只读）**：`model-fetcher`作为唯一写入者挂载完整`/cache`，落盘并将目录与文件权限统一收口为`0755 / 0444`后退出；随后`kubelet`才启动主推理容器，并通过`volumeMounts[].subPath`配合`readOnly: true`仅将当前服务获授的基座与`LoRA`目录投影至`/models/bases/...`与`/models/loras/...`。主容器既无法篡改缓存，也无法列举`.locks/`、`.staging/`、`.gc-meta/`以及同机其他租户缓存的私有微调模型。
5. **单节点本地`NVMe`容量定量规划与无竞态定时`LRU`回收**：单份`72B FP8`基座约`72 GB`（`BF16`约`145 GB`），`rank = 64`的`72B`垂类`LoRA`通常约`200 ~ 500 MB`（即便单机累计`50`个也仅约`10 ~ 25 GB`）；计入同机轮转`3 ~ 5`个不同基座版本及`.staging/`原子切换瞬时缓冲，独立本地`NVMe`缓存盘建议按**单机并发活跃模型总体积 × `2 ~ 3`倍**规划（典型推理节点配置`1.92 TB ~ 3.84 TB`独立`NVMe`分区），并设`75% ~ 80%`高水位预警线。节点仅需部署极轻量的定时`LRU`清理任务——扫描本机活跃`Pod`挂载引用并在删目录前以**非阻塞排他锁`flock(LOCK_EX | LOCK_NB)`**试探对应模型锁（持锁则跳过本轮，杜绝`TOCTOU`竞态），当水位超`80%`时自动清理**零活跃引用**的历史冷基座、废弃`LoRA`及超期残留的`.staging/`脏目录，并同步移除硬链接计数降为`1`且**修改时间（`mtime`）超过宽限期（如`30`分钟）**的孤儿`blobs/`物理块（避开新分片尚未硬链接入视图的窗口期），直至水位回落至`65%`以下（`XSKY XEOS`持久化底账丝毫未动）。
6. **模型亲和调度抑制跨节点缓存碎片化**：集群多模型混跑时，若将扩容副本随机打散至任意空闲节点，每台节点都会沉淀互不相同的百`GB`冷基座。结合软亲和调度策略（在满足同服务多副本跨机高可用反亲和的前提下，优先复用已缓存同基座的节点），既可收敛全集群本地`NVMe`总占用，又能将弹性扩容与滚动升级的热启动耗时压至最低。

## 单基座多LoRA复用与不可变加载

在落地单基座多`LoRA`复用之前，先理清推理部署链路中**推理引擎、基座模型权重与`LoRA`适配器文件**三者的职责边界——用软件工程类比，**推理引擎**相当于无状态运行时内核（不含模型参数），**基座模型权重**相当于百`GB`级只读主程序本体，而**`LoRA`文件**则相当于数十至数百`MB`的轻量业务插件包（必须依附对应版本的基座运行，无法脱离基座独立加载）：

| 层次组件 | 载体形态与体量 | 核心职责与依赖关系 | 变更与加载方式 |
| :---: | :--- | :--- | :--- |
| **模型推理引擎** | `OCI`容器镜像（`vLLM` / `SGLang`，数至十余`GB`） | 纯计算与调度运行时（`CUDA Kernel`、`PagedAttention`与连续批调度），**不含模型参数** | 随镜像升级迭代，作为无状态进程常驻 |
| **基座模型权重** | 多片`.safetensors`、`config.json`与词表（数十至上百`GB`） | 通用大模型主体参数，启动后**冻结常驻`HBM`显存**并供多业务共享单份 | 变更频率低；启动期由`InitContainer`经本地`NVMe CAS`只读加载 |
| **`LoRA`适配器文件** | `adapter_model.safetensors`与`adapter_config.json`（数十至数百`MB`） | 垂类微调产出的低秩增量矩阵，**强绑定对应父基座版本**，不可独立运行 | 变更频率较高；随声明式清单由`InitContainer`一并拉取，经滚动发布不可变切换 |

基于三层职责解耦，本专栏在单基座共享显存之上坚持**不可变初始化加载**设计——**默认关闭运行期动态拉取与热更新接口，所有基座与`LoRA`适配器统一由`InitContainer`在启动期拉取并随滚动发布生效**：

1. **打破“一微调一集群”的显存浪费**：企业内部常有客服、法务、财报抽取等十余个部门各自基于同一基座（如`Qwen2.5-72B`）微调出轻量`LoRA`适配器。若为每个`LoRA`独占部署一组`4`卡实例，基座显存与算力卡时将成倍闲置。
2. **同批异构适配器动态路由与容量护栏**：`model-serving`开启`--enable-lora`多租共享模式并通过`--lora-modules`声明式绑定全部适配器后，多个业务`LoRA`在同一推理批次内**共享单份冻结基座`HBM`显存**，底层通过分批矩阵加权内核（`Punica / S-LoRA Kernel`）按请求携带的逻辑`model`名动态路由至对应低秩适配器，同时通过`--max-loras`与`--max-lora-rank`限制常驻适配器数量与秩上限，防止突发适配器膨胀挤占`KV Cache`显存池。
3. **关闭运行期热拉取，守住无状态扩容一致性**：无状态推理`Pod`随时可能触发水平扩容或故障重建，若在运行期依赖`/v1/load_lora_adapter`原地修改实例内存状态，极易在扩容、自愈或网络分区时出现新旧副本适配器不一致、路由命中新副本报错`404`的问题。改为**关闭运行期热更新（不开启`VLLM_ALLOW_RUNTIME_LORA_UPDATING`），统一由`InitContainer`按声明式清单拉取**后，工程收益非常直接：
   - **扩容与自愈`100%`一致**：基座与全部`LoRA`适配器均按不可变`@sha256`锁定在`Deployment`规格中；水平扩容拉起的新`Pod`在`InitContainer`阶段一并拉齐基座与全部`LoRA`（百`MB`级适配器并发拉取仅需`1 ~ 3`秒），主容器加载完所有适配器并通过`readinessProbe`后才接入流量，彻底消除状态漂移。
   - **零运行期跨容器写入与最小安全面**：不再需要维护`Sidecar`同步器或运行期向在跑容器热写入的通信链路，也消除了运行期管理接口的暴露面；主推理容器始终保持`subPath`精确`readOnly: true`挂载与零`S3`凭据。
   - **滚动换`LoRA`秒级复用本地基座缓存**：当某业务线新增或升级一个`200 MB`的`LoRA`触发标准滚动/金丝雀发布时，新`Pod`调度到已缓存同基座的节点上可直接命中本地`NVMe CAS`中的百`GB`基座（`0`秒网络下载），`InitContainer`仅需拉取增量`LoRA`即可拉起新实例平滑切流。
4. **`LoRA`增量目录复用与同机零重复占盘**：依托上节确立的`bases/`与`loras/`分层`@sha256`去重目录，同一台`8`卡物理机上无论运行多个同基座推理副本，还是滚动升级期间新旧`Pod`短暂并存，百`GB`基座与共享`LoRA`在本地`NVMe`上均只保留单份物理拷贝；下线后的历史废弃`LoRA`则由节点轻量定时`LRU`巡检自动回收，不增加额外运维负担。

在`LoRA`加载与更新策略的取舍上，可将**不可变初始化拉取**（本地`NVMe CAS`或受限环境`emptyDir`）与**运行期热加载方案**放在同一坐标系下权衡：

| `LoRA`加载与存储方案 | 无状态与安全隔离 | 磁盘占用与冷启表现 | 升级代价与适用场景 |
| :---: | :--- | :--- | :--- |
| **方案一：关闭热加载，`InitContainer`拉取 + 宿主机独立`NVMe CAS`（本专栏采用）** | **100%不可变无状态**；无运行期管理接口，主容器只读零凭据 | 同机多副本及滚动新旧`Pod`零重复占盘；换`LoRA`滚动时百`GB`基座秒级命中本地盘；需轻量定时`LRU`清理 | 滚动更新需预留额外空闲`GPU`（`maxSurge`）且重启会重新加载`HBM`/录制`CUDA Graph`并清零热`Prefix Cache`；**适合自建专属智算池及中低频规范迭代** |
| **方案二：关闭热加载，`InitContainer`拉取 + `Pod`级带`sizeLimit`的`emptyDir`** | **100%不可变且零`hostPath`**；纯`Pod`级自闭环，零宿主机清理维护 | 同机多副本会各自存一份基座；每次重启或滚动换`LoRA`均需从内网高速`S3`全量重拉基座 | 滚动升级同样需预留`maxSurge GPU`且冷启更长；**适合禁止`hostPath`的跨云受限托管集群** |
| **方案三：开启运行期热加载（`/v1/load_lora_adapter`）+ 期望态对账** | 需开启热更新接口并隔离管理面，配套控制面期望表、冷启同步与运行期扇出对账 | 需额外维护运行期写入代理（节点`DaemonSet`或`Pod Sidecar`） | **原地秒级生效、零额外`GPU`开销、保留热`Prefix Cache`**；仅建议在数十部门超高频日更`LoRA`且无富余`GPU`供滚动发布时按需启用 |

综合架构简洁度、无状态一致性与资源利用率，**本专栏落地选型建议**非常明确：
- **默认基线采用方案一**：在自建专属智算集群中，**关闭运行期`LoRA`热更新接口**，将基座与全部`LoRA`交由`InitContainer`统一拉取至宿主机独立`NVMe CAS`缓存盘并走标准滚动/金丝雀发布，配合节点定时`LRU`清理与亲和调度，以最低的工程复杂度换取最高的生产确定性。
- **跨云受限集群退化至方案二**：若运行环境禁止挂载宿主机本地盘，可无缝切至带`sizeLimit`的`emptyDir`（映射到节点独立`NVMe`临时盘），以重启重拉基座的带宽成本换取纯`Pod`级可移植性。
- **超高频与极致低延迟的边界分流**：仅在多部门每日高频变更且无空闲`GPU`支持滚动升级时再按需评估方案三；反之，若某单一垂类业务`QPS`极高且对尾延迟高度敏感，则建议在发布流水线中离线将`LoRA`权重合并（`Merge`）回基座并独立部署，省去运行期旁路矩阵叠加开销。

## Ubuntu 26.04生产部署清单与验收

在向`Ubuntu 26.04 LTS`无状态推理节点下发推理清单前，需先完成节点本地独立`NVMe`数据盘的父目录挂载与哨兵初始化（确保掉盘时`model-cache/`子目录不可见，从源头阻断误写系统盘）：

```bash
# 在推理节点装机阶段初始化独立 NVMe 缓存分区（示例设备 /dev/nvme1n1）
mkfs.xfs -f /dev/nvme1n1
mkdir -p /var/lib/ai-platform
mount -o noatime,nodiratime /dev/nvme1n1 /var/lib/ai-platform
# 将设备 UUID 持久化写入 /etc/fstab（确保重启自动挂载，避免回退至系统根盘）
echo "UUID=$(blkid -s UUID -o value /dev/nvme1n1) /var/lib/ai-platform xfs defaults,noatime,nodiratime 0 0" >> /etc/fstab

# 仅在独立 NVMe 文件系统内创建缓存根、子目录与掉盘哨兵文件（严禁在根盘 / 下预建）
mkdir -p /var/lib/ai-platform/model-cache/{.locks,.staging,blobs/sha256,bases,loras,.gc-meta}
chmod 0755 /var/lib/ai-platform/model-cache /var/lib/ai-platform/model-cache/{bases,loras}
touch /var/lib/ai-platform/model-cache/.mounted
```

完成节点本地缓存盘初始化后，下面以通用覆盖面较广的**`vLLM`**为例，给出集成受控`hostPath Directory`本地`CAS`缓存拉取、`subPath`最小权限只读挂载、`FP8`量化、前缀缓存、分块预填充、多`LoRA`复用及优雅排水钩子的单机`4`卡生产`Deployment`清单：

```yaml
# stateless-vllm-deployment.yaml —— 纯无状态本地 CAS 加载与内核参数调优的 vLLM 推理服务清单
apiVersion: apps/v1
kind: Deployment
metadata:
  name: qwen25-72b-fp8-infer
  namespace: ws-infer-prod
  labels:
    platform.ai/workload-type: stateless-inference
spec:
  replicas: 2
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1       # 增删 LoRA 走标准不可变滚动发布，新副本先就绪再切流排空旧副本
      maxUnavailable: 0
  selector:
    matchLabels:
      app: qwen25-72b-fp8-infer
  template:
    metadata:
      labels:
        app: qwen25-72b-fp8-infer
    spec:
      automountServiceAccountToken: false # 生产无状态推理沙箱关闭 K8s 令牌挂载封堵横向越权
      terminationGracePeriodSeconds: 90
      volumes:
        - name: dshm
          emptyDir:
            medium: Memory
            sizeLimit: 32Gi # 支撑 TP=4 机内 NCCL 共享内存与 PyTorch IPC 零拷贝通信
        - name: node-model-cache
          hostPath:
            path: /var/lib/ai-platform/model-cache
            type: Directory # 父目录 /var/lib/ai-platform 预挂独立 NVMe 盘，掉盘时子目录不存在可阻断误写系统盘
      initContainers:
        - name: model-fetcher
          image: harbor.ai.internal/platform/model-fetcher:1.4-ubuntu26.04
          args:
            - "--artifact-uri=s3://ai-artifacts/cas/models/qwen25-72b-fp8@sha256:9f4c2a..."
            - "--lora-uri=customer-svc=s3://ai-artifacts/cas/loras/qwen25-72b-cs@sha256:3b1d8e..."
            - "--lora-uri=legal-qa=s3://ai-artifacts/cas/loras/qwen25-72b-legal@sha256:7a90f1..."
            - "--cache-root=/cache"
            - "--require-sentinel=/cache/.mounted"
            - "--concurrency=16"
          volumeMounts:
            - { name: node-model-cache, mountPath: /cache } # 仅 InitContainer 读写，校验落盘并设 0755/0444 后退出
      containers:
        - name: vllm-engine
          image: harbor.ai.internal/infer/vllm-openai:ubuntu26.04
          ports:
            - { containerPort: 8000, name: http-openai }
          # 默认不开启 VLLM_ALLOW_RUNTIME_LORA_UPDATING，彻底关闭运行期动态修改接口以保障不可变无状态
          command: ["vllm", "serve", "/models/bases/qwen25-72b-fp8@sha256:9f4c2a..."]
          args:
            - "--served-model-name=qwen2.5-72b-instruct"
            - "--tensor-parallel-size=4"
            - "--quantization=fp8"
            - "--kv-cache-dtype=fp8"              # 开启 FP8 KV Cache 将并发分页缓存容量翻倍
            - "--gpu-memory-utilization=0.92"     # 预留 8% 显存吸收 NCCL 与峰值激活，防突发 OOM
            - "--max-model-len=32768"
            - "--max-num-batched-tokens=8192"     # 配合分块预填充控制单步计算时延毛刺
            - "--enable-prefix-caching"           # 开启链式块哈希前缀缓存复用
            - "--enable-chunked-prefill"          # 防止超长 Prompt 阻塞同批次活跃 Decode 请求
            - "--enable-lora"                     # 单份基座显存共享承载多业务线 LoRA 适配器
            - "--max-loras=8"
            - "--max-lora-rank=64"
            - "--lora-modules"
            - "customer-svc=/models/loras/qwen25-72b-cs@sha256:3b1d8e..."
            - "legal-qa=/models/loras/qwen25-72b-legal@sha256:7a90f1..."
            - "--disable-log-requests"            # 高并发下关闭逐条请求标准输出打印降低 CPU 抖动
          lifecycle:
            preStop:
              exec:
                command: ["/bin/sh", "-c", "sleep 15"] # 预留窗口供上游网关摘流并排空在途 SSE 响应
          startupProbe:
            httpGet: { path: /health, port: 8000 }
            periodSeconds: 5
            failureThreshold: 120 # 容纳大模型首次加载权重与录制 CUDA Graph 的启动窗口 (600s)
          readinessProbe:
            httpGet: { path: /health, port: 8000 }
            periodSeconds: 5
          resources:
            requests: { cpu: "32", memory: "160Gi", nvidia.com/gpu: "4" }
            limits:   { cpu: "32", memory: "160Gi", nvidia.com/gpu: "4" }
          volumeMounts:
            - { name: dshm, mountPath: /dev/shm }
            # 主容器按 subPath 精确只读挂载获授基座与 LoRA，隐藏 .locks/.staging 及同机其他租户缓存
            - name: node-model-cache
              mountPath: /models/bases/qwen25-72b-fp8@sha256:9f4c2a...
              subPath: bases/qwen25-72b-fp8@sha256:9f4c2a...
              readOnly: true
            - name: node-model-cache
              mountPath: /models/loras/qwen25-72b-cs@sha256:3b1d8e...
              subPath: loras/qwen25-72b-cs@sha256:3b1d8e...
              readOnly: true
            - name: node-model-cache
              mountPath: /models/loras/qwen25-72b-legal@sha256:7a90f1...
              subPath: loras/qwen25-72b-legal@sha256:7a90f1...
              readOnly: true
```

在`Ubuntu 26.04 LTS`终端应用清单，并通过`/metrics`端点验证`PagedAttention`缓存水位与前缀缓存命中计数器生效：

```bash
kubectl apply -f stateless-vllm-deployment.yaml
kubectl rollout status deployment/qwen25-72b-fp8-infer -n ws-infer-prod

# 连续发送两次携带相同长系统提示词的请求，核验暴露给 VictoriaMetrics 的前缀缓存命中计数递增
kubectl exec -n ws-infer-prod deploy/qwen25-72b-fp8-infer -- \
  curl -s http://127.0.0.1:8000/metrics | grep -E "vllm:(gpu_cache_usage_perc|prefix_cache_)"
```

## 总结

无状态模型部署实战为在线推理池立住了存储解耦、并发防冲突与多租复用的生产交付规范：

1. **以控制面`CAS`账本与数据面`S3`直连实现版本治理与高速分发**：彻底摒弃`Git / Git-LFS`与跨节点共享网盘挂载，依托不可变`@sha256`摘要、`model-fetcher`并发直拉与控制面零转发，斩断训练存储故障域向线上推理的传导。
2. **立足`Pod.spec.volumes`语义科学选型卷挂载机制**：明确排除共享并行存储`PVC`与节点粘性`Local PVC`，在自建专属池采用受控`hostPath Directory`加`InitContainer`落盘（跨云受限或强`PSS Restricted`合规场景可平滑分流至`emptyDir`、缓存型只读`PVC`、`csi`内联临时卷或原生`ImageVolume`）。
3. **用分层目录、跨容器锁与`subPath`只读隔离护航多副本与多`LoRA`并发落地**：依托独立`NVMe`父目录挂载加`.mounted`哨兵防掉盘写爆根盘，通过不删锁的跨容器`flock`、`.staging/`原子切换、`blobs/`原子落位硬链接及宽限期`LRU`回收根除写冲突，再配合关闭运行期热更新的单基座多`LoRA`不可变滚动发布，以极简运维面换取高确定性上线交付。

单机无状态部署解决了中小与常规`70B`级模型的承载问题；然而当企业上线`671B`全量稀疏`MoE`旗舰大模型或承接`64K ~ 128K`超长上下文高并发流量时，单机显存装不下与`Prefill / Decode`同卡争抢毛刺便会迎面撞来——下一篇我们将深入拆解**多机推理与`PD`分离编排模块**。

## 参考资料

- [vLLM: High-Throughput and Memory-Efficient Inference Engine for LLMs](https://github.com/vllm-project/vllm)
- [SGLang: Fast Serving Framework for Large Language Models and VLMs](https://github.com/sgl-project/sglang)
- [S-LoRA & Punica: Serving Thousands of Concurrent LoRA Adapters](https://arxiv.org/abs/2311.03285)
- [Kubernetes Documentation: Volumes (hostPath & emptyDir)](https://kubernetes.io/docs/concepts/storage/volumes/)
- [Kubernetes Documentation: Persistent Volumes & Local PV](https://kubernetes.io/docs/concepts/storage/persistent-volumes/)
- [Kubernetes Documentation: CSI Ephemeral Volumes](https://kubernetes.io/docs/concepts/storage/ephemeral-volumes/)
- [Kubernetes Documentation: Use an Image Volume With a Pod (KEP-4639)](https://kubernetes.io/docs/tasks/configure-pod-container/image-volumes/)
- [Kubernetes Documentation: Pod Security Standards (PSS)](https://kubernetes.io/docs/concepts/security/pod-security-standards/)
- [ModelPack model-csi-driver: Kubernetes CSI Driver for OCI Model Artifacts](https://github.com/modelpack/model-csi-driver)
- [CNCF Fluid: Cloud-Native Data Orchestration and Acceleration for AI](https://github.com/fluid-cloudnative/fluid)
- [JuiceFS CSI Driver: Distributed POSIX Filesystem Cache for Kubernetes](https://github.com/juicedata/juicefs-csi-driver)
- [Mountpoint for Amazon S3 CSI Driver](https://github.com/awslabs/mountpoint-s3-csi-driver)
