---
title: "63 | 无状态模型部署实战：本地NVMe CAS、卷挂载选型与多LoRA复用"
url: "https://johng.cn/ai/infra/stateless-model-serving-local-nvme-cas-and-multi-lora"
markdown_url: "https://johng.cn/ai/infra/stateless-model-serving-local-nvme-cas-and-multi-lora.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-01"
updated: "2026-11-01"
description: "在线推理若直接挂载跨节点共享网盘极易引爆扩容冷启动风暴，同机多副本并发拉取权重更暗藏文件写冲突风险。拆解S3 CAS不可变版本治理、Kubernetes五类卷挂载选型决策、本地NVMe防冲突路径规划与单基座多LoRA不可变部署实战。"
keywords: ["千卡集群实战", "无状态模型部署", "本地NVMe CAS缓存", "S3内容寻址分发", "权重存储卷选型", "hostPath与emptyDir", "CSI内联临时卷", "ImageVolume镜像卷", "模型权重存储路径", "flock跨容器锁", "原子rename防脏读", "subPath只读隔离", "单基座多LoRA复用", "不可变初始化加载", "vLLM生产清单", "Ubuntu 26.04实战"]
---

# 63 | 无状态模型部署实战：本地NVMe CAS、卷挂载选型与多LoRA复用

## 无状态权重分发与版本治理

![无状态权重分发与不可变版本治理架构：摒弃Git与共享网盘的演进红线、MySQL三层不可变元账本与血缘治理闭环，以及控制面零转发与数据面16路并发直连S3 CAS全链路](https://johng.cn/assets/images/image-5583ed153a226d55b57db4bbc59d7f3d.webp)

完成上一篇的推理引擎选型（`vLLM`与`SGLang`双引擎目录）及单实例内核参数调优后，紧接着便直面在线推理服务落地中最核心的基础设施工程挑战：**如何将几十至上百`GB`的定稿模型权重，以纯无状态、高并发、防冲突、可追溯且最小安全面的方式交付到生产计算节点运行**？

在落地无状态部署模块（`model-serving`）时，严格遵循[资产平台底层存储编排与大制品加速建设](https://johng.cn/ai/infra/unified-asset-registry-csi-multipart-upload-and-image-commit)确立的存储解耦原则：**在线推理容器不挂载`XSKY MeshFS`跨节点共享网盘，而是依托节点本地`NVMe CAS`只读缓存盘实现快速拉起与同机多副本复用**。

在线推理池的权重分发需要同时解决**版本可追溯**与**高并发弹性冷启动**两大难题。实践中常有两类核心疑问：**为什么不直接用`Git`或[`Git-LFS`](https://git-lfs.com/)管理并拉取模型权重**？**以`S3`对象存储为主拉取时，版本管理又该如何实现**？本专栏采用**控制面元账本管版本 + 数据面`S3`直连加本地`NVMe CAS`缓存**的分层设计：

1. **为什么不用`Git`而以`S3`直拉为主**：原生`Git`面向文本代码差分压缩，而百`GB`级[`Safetensors`](https://github.com/safetensors/safetensors)浮点权重熵极高、几乎不可压缩，微调后字节大面积变动会导致`.git/objects`对象库急剧膨胀、`repack`耗尽内存与`CPU`。即便是[`Git-LFS`](https://git-lfs.com/)（更适合中小规模模型社区协作），在推理节点高并发弹性扩容时仍存在三类短板：
   - 一是拉取检出往往在`.git/lfs/objects`与工作区产生双倍占盘，浪费珍贵的本地`NVMe`空间；
   - 二是几十个推理`Pod`并发冷启易使`Git`服务端与`LFS Batch API`成为瓶颈；
   - 三是无状态推理容器只需只读权重文件，引入分支、工作树和`Git`凭据徒增状态复杂度与安全面。

    相比之下，直接面向分布式`S3`对象存储（如`XSKY XEOS`）做并发分片拉取，既能吃满多节点存储带宽，又能天然保持推理节点无状态。
2. **不用`Git`如何实现模型权重的版本管理**：如同容器镜像由`OCI Registry`（`Manifest + Layer@sha256`）而非`Git`做版本治理，模型权重的版本与血缘统一收口于[统一AI资产平台](https://johng.cn/ai/infra/unified-ai-asset-platform-architecture-and-governance)的**`MySQL`三层不可变模型 + `S3 CAS`内容寻址实体池**：
   - **不可变版本与回滚**：`assets`（逻辑模型）→`asset_versions`（不可变版本号与`manifest_sha256`）→`asset_blobs`（按`SHA-256`存储的物理分片）；线上推理清单强制锁定不可变`@sha256`摘要，任何微调只生成新版本而不覆盖旧版本，异常时切换摘要即可秒级回滚。
   - **跨版本物理去重与安全治理**：不同微调版本共用未改动的词表、配置或底座分片时，底层`S3`仅保留单份物理块并通过引用计数执行防误删`GC`；同时内建“语料快照 → 基座 → 训练作业 → 评测报告”全链路血缘、`Safetensors`防`pickle`投毒校验以及`Ready → Released`上线审批门禁，补齐`Git`原生不具备的`AI`治理能力。
3. **控制面零转发与`model-fetcher`本地`NVMe CAS`并发缓存**：拉取链路严格执行**控制面与数据面路径分离**——资产控制面仅在部署期校验`Released / Safetensors`准入并返回不可变`@sha256 URI`，在启动期未命中缓存时仅返回数十`KB`的分片`Manifest`与短效只读预签名`URL`（或由`model-fetcher`凭受控只读凭证直读`S3`中的不可变`Manifest`），**绝不经由业务服务代理转发百`GB`权重字节流**。每个推理`Pod`启动时，由自动注入的`model-fetcher InitContainer`先加宿主机本地文件锁防同机多副本重复下载，再检查宿主机本地`NVMe`缓存目录（如`/data/ai-platform/model-cache/bases/<model>@sha256:...`）：命中则零网络传输秒级跳过；未命中则`16`路并发**直连**`XSKY XEOS`对象存储拉取`cas/blobs`物理分片，逐片核验`SHA-256`后原子`rename`落盘，最终由主推理容器按`subPath`只读挂载加载。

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

![Kubernetes五类权重存储卷选型与架构决策：红线排除共享并行与本地持久PVC、自建专属池受控hostPath Directory与InitContainer落地基线，以及跨云与强合规场景的四条演进分流路径](https://johng.cn/assets/images/image-1-98e5503e1e8e3621dd6061db7bbf56ba.webp)

明确数据面由`model-fetcher`并发直连`S3`拉取后，底层存储编排还需敲定一项关键决策：**拉取至节点的百`GB`级权重，在[`Kubernetes`](https://kubernetes.io/)工作负载清单（`Pod.spec.volumes`）中应选用哪类卷挂载机制承接落盘与只读加载**？围绕五类标准`Volume`原语（[`hostPath`](https://kubernetes.io/docs/concepts/storage/volumes/#hostpath)、`emptyDir`、[`PVC`](https://kubernetes.io/docs/concepts/storage/persistent-volumes/)、内联[`CSI`临时卷](https://kubernetes.io/docs/concepts/storage/ephemeral-volumes/)与原生`OCI`镜像卷[`ImageVolume`](https://kubernetes.io/docs/tasks/configure-pod-container/image-volumes/)），七种典型落地形态的工程权衡对照如下：

| `Pod`卷挂载类型与后端形态 | 节点级去重 | 无状态弹性 | 核心权衡与适用场景 |
| :---: | :--- | :--- | :--- |
| **`hostPath`受控本地卷**<br/>`Directory` + `InitContainer`（本专栏采用） | **支持**（同机多副本与新旧`Pod`共享单份） | **完全无状态**（任意漂移，热节点`0`秒命中） | 零常驻代理与`FUSE`链路，运维极简，但需准入锁死宿主机白名单并配`subPath`只读；适合**自建专属智算集群** |
| **`emptyDir`临时卷**<br/>`sizeLimit` + `InitContainer` | 不支持（同机各`Pod`独立占盘） | **完全无状态**（免宿主机预置目录） | 随`Pod`销毁自动回收，免运维清理；适合**禁止`hostPath`的跨云/托管集群** |
| **`PVC`共享并行存储**<br/>`RWX / ROX`（如`XSKY MeshFS`） | 全集群单份（免单机重复拉取） | 强绑定机房共享网盘故障域 | 并发冷启易压垮元数据且传导训练`I/O`抖动；**在线推理应规避** |
| **`PVC`本地持久卷**<br/>`RWO Local PV` | **不支持**（`RWO`难同机共享） | **破坏无状态**（`nodeAffinity`锁死节点） | 阻碍`Deployment`跨机漂移与`maxSurge`扩容；**仅适合有状态负载** |
| **`PVC`缓存/对象只读卷**<br/>`ROX`（[`Fluid`](https://github.com/fluid-cloudnative/fluid) / [`JuiceFS CSI`](https://github.com/juicedata/juicefs-csi-driver) / [`Mountpoint S3 CSI`](https://github.com/awslabs/mountpoint-s3-csi-driver)） | **支持**（依托分布式或节点缓存层） | **无状态友好**（跨机共享只读数据源） | 需运维缓存集群与`FUSE`挂载面；适合**多租合规且已有缓存底座的平台** |
| **`csi`内联临时卷**<br/>免`PVC`（如[`model-csi-driver`](https://github.com/modelpack/model-csi-driver)） | **支持**（节点`CSI`统一管理本地缓存） | **完全无状态**（随`Pod`按需挂卸） | 需维护特权`CSI Node DaemonSet`；适合**强合规且免`PVC`编排的场景** |
| **`image`原生镜像卷**<br/>`OCI Artifact`（`Kubernetes v1.35+`默认`Beta`） | **支持**（运行时镜像层与`P2P`去重） | **完全无状态**（声明式只读，免`InitContainer`） | 零`hostPath`暴露，但需双写封装`OCI`制品（配[`containerd 2.1+`](https://github.com/containerd/containerd)）；适合**全`OCI`模型栈平台** |

综合故障域隔离、无状态弹性与运维复杂度，**本专栏在自建专属智算集群中采用「受控`hostPath`（`type: Directory`）+ `model-fetcher InitContainer`」作为落地基线**，核心架构决策归纳为三点：

1. **排除两类传统持久化`PVC`**：共享并行存储`PVC`会在高峰突发扩容时引发元数据风暴，并将训练侧异常`I/O`传导至在线业务；节点本地`Local PVC`本质是有状态节点粘性原语，会通过`nodeAffinity`锁死宿主机，破坏`Deployment`跨机漂移、滚动`maxSurge`扩容与同机多副本共享能力。
2. **以受控`hostPath Directory`平衡极简故障域与安全边界**：同机多副本与滚动新旧`Pod`可零拷贝共享本地`NVMe CAS`缓存，直接消费`XSKY XEOS`唯一事实源（免双写`OCI`镜像）；运行期[`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang)直读原生`XFS / ext4`本地盘，彻底规避`FUSE`转发损耗与常驻`CSI / FUSE`守护进程异常引发挂载僵死（`Transport endpoint is not connected`）的风险。安全面则通过平台渲染器与`ValidatingAdmissionPolicy`锁死唯一白名单路径`/data/ai-platform/model-cache`（`type: Directory`），配合主容器`subPath`只读挂载与`automountServiceAccountToken: false`收口权限。
3. **跨云受限与合规演进的分流边界**：禁止`hostPath`的托管云或受限集群可无缝切至带`sizeLimit`的`emptyDir`；严格执行`Pod`安全合规（禁用`hostPath`）且要保留节点级去重的多租平台，可按现有底座分流至缓存型只读`PVC`，或将本地`NVMe CAS`下沉为`csi`内联临时卷（经只读`bind mount`零`hostPath`接入）；待资产流水线全面采用`OCI`模型打包且集群升至`Kubernetes v1.35+`（配`containerd 2.1+`）后，可再按需评估原生`ImageVolume`。

## 本地NVMe缓存路径规划与防冲突

![本地NVMe缓存分层路径规范、五项并发防冲突与安全隔离护栏及容量双水位与model-cache-gc非特权DaemonSet无TOCTOU竞态LRU回收机制](https://johng.cn/assets/images/image-2-296c726a7e72deb13e77d390f77cdc52.webp)

确定「受控`hostPath Directory` + `InitContainer`」挂载架构后，宿主机本地`NVMe`盘的**目录分层、并发防冲突机制、权限隔离与离线容量回收**必须一次设计严密，否则在同机多`Pod`并发冷启与长期多租混跑下极易引发掉盘写爆根盘、写冲突脏读、跨租户越权及本地盘爆满等生产事故。

### 目录层级规范与并发防冲突约束

推理节点在装机初始化阶段将独立本地`NVMe`数据盘（推荐`XFS`或`ext4`）挂载至父目录**`/data/ai-platform`**，并仅在该`NVMe`文件系统内部创建**`model-cache/`**子目录与哨兵文件。整套本地`NVMe CAS`目录层级规范如下：

```text
/data/ai-platform/                  # Dedicated NVMe mount (XFS/ext4)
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

    subgraph WriteZone ["<span style='white-space:nowrap'><b>宿主机 NVMe 控制与写入区</b>（/data/ai-platform/model-cache · 仅 InitContainer 读写）</span>"]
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
    Cleaner["<b>独立清理 DaemonSet: model-cache-gc</b><br/>非特权定时巡检 · 超 80% 仅收零引用冷目录"]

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

这套目录与挂载设计背后的**五项核心防冲突约束**如下：

1. **父目录挂载加`.mounted`哨兵，双重阻断掉盘写爆根盘**：若直接把盘挂在`model-cache`本身，掉盘后根盘空目录仍在，`hostPath.type: Directory`无法阻断百`GB`权重灌爆系统盘引发`DiskPressure`驱逐。将`NVMe`挂在父目录`/data/ai-platform`后，掉盘时`model-cache/`会直接消失由`kubelet`熔断，叠加`model-fetcher`强校验`/cache/.mounted`形成双重护栏，并严禁权重写入容器`OverlayFS`层。
2. **不删锁跨容器`flock`与同盘`.staging/`原子切换，杜绝写冲突与脏读**：同机并发冷启的`model-fetcher`先对`.locks/<digest>.lock`加内核排他锁`flock(LOCK_EX)`并二次检查`.ready`——首副本拉取，其余阻塞等待并在锁释放后直接命中；持锁进程被强杀时内核会自动释锁，但**严禁删除`.lock`文件**以免`unlink`重建出不同`inode`击穿互斥。分片先写入`.staging/<pod-uid>-<digest>.tmp/`，验签`SHA-256`并落`.ready`后经同盘`O(1) rename()`原子切入`bases/`或`loras/`，防止读到半截权重。
3. **`blobs/`原子落位加同盘硬链接，兼顾跨模型去重与`subPath`穿透**：公共分片落盘`blobs/sha256/`时**严禁直写目标路径**，应先写各自`.staging/`并设`0444`，再经同盘原子`link()`落位并`unlink()`临时路径（遇`EEXIST`直接复用既有`inode`，绝不覆写原文件），避免不同模型并发拉取公共词表或分片时覆写在读文件或分裂`inode`。`bases/`与`loras/`视图刻意用**硬链接而非软链接**，既实现跨版本零重复占盘，又确保主容器仅通过`subPath`挂载单个模型目录时，无需暴露`blobs/`即可透明读取权重。
4. **容器双视图权限隔离**：仅`model-fetcher`以读写方式挂载完整`/cache`，落盘并将权限收口为`0755 / 0444`后退出；主推理容器仅通过`subPath`叠加`readOnly: true`投影获授基座与`LoRA`目录，既无法篡改缓存，也不可见`.locks/`、`.staging/`及同机其他租户权重。
5. **模型软亲和调度抑制缓存碎片化**：多模型混跑时，在满足同服务跨机高可用反亲和的前提下，通过软亲和优先调度至已缓存同基座的节点，既收敛全集群本地`NVMe`占用，又压低扩容与滚动发布的热启耗时。

### 本地缓存容量规划与LRU自动回收

采用宿主机`hostPath`持久缓存后，本地`NVMe`需要明确容量水位与长期稳定的自动回收机制。单份`72B FP8`基座约`72 GB`（`BF16`约`145 GB`），`LoRA`仅数百`MB`；独立缓存盘建议按**单机并发活跃模型总体积 × `2 ~ 3`倍**规划（典型`1.92 TB ~ 3.84 TB`），设`80%`高水位触发清理、`65%`低水位停止。

生产上建议由平台在推理节点上单独部署一个**非特权清理`DaemonSet`**（建议命名为`model-cache-gc`），专门负责定时巡检与缓存回收。围绕这一设计需要明确四点工程边界：

1. **为何不能在业务推理`Pod`的`InitContainer`中顺带清理**：安全回收的前提是获取**本节点全租户活跃`Pod`的挂载引用**——无法退而求其次靠文件句柄或访问时间戳盲删，因为推理引擎加载完权重入显存后通常会关闭句柄，且主容器原地异常重启时**不会重跑`InitContainer`**，误删长期运行`Pod`的目录将直接导致原地重启失败。而生产推理`Pod`为守住租户安全边界必须关闭`automountServiceAccountToken: false`，绝不能将跨租户查询全节点`Pod`的权限下放给业务`Pod`，因此清理职责必须收口至独立于业务`Pod`的平台清理`DaemonSet`（`model-cache-gc`）。
2. **独立部署与最小权限隔离**：`model-cache-gc`部署在独立的平台系统命名空间（如`ai-platform-system`），以普通非特权容器运行（`privileged: false`），仅挂载`/data/ai-platform/model-cache`并绑定独立的平台`ServiceAccount`（仅授予本节点`Pod`只读权限，若启用缓存拓扑上报再按需补充节点标签更新权限），与业务推理`Pod`零权限耦合；除定时回收外，还可随`Kubernetes`统一灰度升级与观测，并顺带上报本机已缓存基座标签与容量指标，供软亲和调度和监控消费。
3. **不介入数据面读写链路，与`CSI / FUSE DaemonSet`故障域截然不同**：前文规避的`CSI / FUSE DaemonSet`处在在线推理的**数据面热路径**，一旦异常重启或卡死会直接导致存量容器挂载点失效（`Transport endpoint is not connected`）；而`model-cache-gc`只是在后台低频定时巡检（如每`10 ~ 30`分钟一次）的**离线运维组件**，不承接任何模型文件读写流量，即便进程停止、崩溃或滚动升级，对正在运行的`vLLM / SGLang`服务也**零影响**。
4. **无竞态回收逻辑**：水位超`80%`时，`model-cache-gc`先查询本节点处于`Pending / Running`态的活跃`Pod`挂载引用，并在删目录前用非阻塞锁`flock(LOCK_EX | LOCK_NB)`试探对应模型锁（持锁则跳过，杜绝`TOCTOU`竞态）；依次回收零引用冷目录、超期`.staging/`残留及硬链接数为`1`且`mtime`超宽限期（如`30`分钟）的孤儿`blobs/`，回落至`65%`以下（不影响`XSKY XEOS`底账）。

## 单基座多LoRA复用与不可变加载

![单基座多LoRA显存复用与不可变初始化加载架构：推理引擎、基座权重与LoRA三层职责解耦、Punica与S-LoRA共享冻结HBM动态路由、关闭热更新声明式拉取及三种加载方案边界分流](https://johng.cn/assets/images/image-3-f870413dcac764c62cc309d9434b270a.webp)

企业落地大模型时，往往需要围绕同一通用基座派生出客服、法务、财报抽取等多个垂类版本。若对每个业务都执行全参微调并独立部署，不仅训练与存储开销高昂，线上显存资源也会成倍闲置。本节先简要介绍`LoRA`原理与微调后权重文件的几种工程交付方式，再深入拆解单基座多`LoRA`复用的三层职责解耦与不可变加载设计。

### LoRA简介与微调权重交付方式

**[`LoRA`](https://arxiv.org/abs/2106.09685)（Low-Rank Adaptation，低秩自适应）**是目前广泛使用的参数高效微调（`PEFT`）方法。与监督微调（`SFT`）中直接改写全部原始参数的“全量微调”不同，`LoRA`在训练期**冻结原基座模型的权重矩阵`W_0`**，仅在注意力层（如`q_proj / k_proj / v_proj / o_proj`）或前馈网络（`MLP`）等目标线性层旁路挂载一对极小的低秩分解矩阵`A`与`B`（秩`r`远小于原矩阵维度，典型取值`8 ~ 64`），只训练这对旁路小矩阵来拟合业务增量`ΔW = (α / r)·B·A`。由于可训练参数量通常仅占原基座的`0.1% ~ 2%`，单个垂类微调产物的体量也从数十上百`GB`压缩至**数十至数百`MB`**。

微调完成后，生成的增量权重既可以与基座分开存放并在推理期外挂加载，也可以算术合并回基座作为独立完整模型交付。生产中常见的三种权重交付与加载方式对照如下：

| 交付方式 | 磁盘产物形态 | 推理加载机制 | 适用场景 |
| :---: | :--- | :--- | :--- |
| **分离存放，旁路挂载**<br/>（`Adapter-only`） | 与基座分目录存放，仅产出数十至数百`MB`适配器（[`PEFT`](https://github.com/huggingface/peft)等框架默认输出） | 基座常驻显存，按需预声明或热挂载多`LoRA`，推理实时叠加`ΔW·x` | 显存与存储复用率最高，有轻微旁路开销；**适合多业务共享基座与高频迭代** |
| **离线合并，独立导出**<br/>（`Merge & Unload`） | 离线算术融合`W' = W_0 + ΔW`（非简单拷入同目录），重导出数十至上百`GB`完整权重 | 按普通独立模型加载，运行期**零旁路开销**，兼容任意引擎与量化流程 | 尾延迟稳但独占大权重与`GPU`；**适合高`QPS`、低延迟核心单业务** |
| **分离存放，启动合并**<br/>（`On-the-fly Merge`） | 仍与基座分开存放，免生成多份百`GB`完整副本 | 单业务服务加载入显存时实时`Merge`后对外服务 | 省存储且运行期零旁路开销，但单实例无法多`LoRA`复用；**适合单业务专属池** |

> **量化基座合并提示**：若在`QLoRA`（`4-bit / FP8`等低精度量化基座）上微调并计划**离线合并**，切勿直接在低比特权重上执行矩阵加法，应优先基于原始未量化的`BF16 / FP16`母基座（或反量化回高精度权重）完成`Merge`，再按需重新执行量化校准；若保持**分离挂载**，则需确认目标推理引擎支持对应量化基座叠加高精度`LoRA`的混合计算内核。

在多部门共享同一基座的企业推理平台中，**分离存放 + 旁路挂载（`Adapter-only`）**正是实现单基座多`LoRA`复用的基础形态——下文基于该模式展开三层职责解耦与不可变加载策略设计。

### 三层职责解耦与不可变加载选型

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
mkdir -p /data/ai-platform
mount -o noatime,nodiratime /dev/nvme1n1 /data/ai-platform
# 将设备 UUID 持久化写入 /etc/fstab（添加 nofail 避免单块缓存盘故障阻塞系统启动；掉盘时 model-cache 不存在仍可由 Directory 熔断）
echo "UUID=$(blkid -s UUID -o value /dev/nvme1n1) /data/ai-platform xfs defaults,nofail,noatime,nodiratime 0 0" >> /etc/fstab

# 仅在独立 NVMe 文件系统内创建缓存根、子目录与掉盘哨兵文件（严禁在根盘 / 下预建）
mkdir -p /data/ai-platform/model-cache/{.locks,.staging,blobs/sha256,bases,loras,.gc-meta}
chmod 0755 /data/ai-platform/model-cache /data/ai-platform/model-cache/{bases,loras}
touch /data/ai-platform/model-cache/.mounted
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
            sizeLimit: 80Gi # 按 Pod 内存限额 1/2 显式设定，支撑 TP=4 机内 NCCL 共享内存与 PyTorch IPC 零拷贝通信
        - name: node-model-cache
          hostPath:
            path: /data/ai-platform/model-cache
            type: Directory # 父目录 /data/ai-platform 预挂独立 NVMe 盘，掉盘时子目录不存在可阻断误写系统盘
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
            - "--no-enable-log-requests"          # 高并发下关闭逐条请求标准输出打印降低 CPU 抖动（vLLM 旧版为 --disable-log-requests）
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

在`Ubuntu 26.04 LTS`终端应用清单，并通过`/metrics`端点核验暴露给[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)的`PagedAttention`缓存水位与前缀缓存命中计数器生效：

```bash
kubectl apply -f stateless-vllm-deployment.yaml
kubectl rollout status deployment/qwen25-72b-fp8-infer -n ws-infer-prod

# 连续发送两次携带相同长系统提示词的请求，核验 KV 缓存水位与前缀缓存命中计数递增
# 注：vLLM V1 指标为 kv_cache_usage_perc，此处正则同时兼容旧版 gpu_cache_usage_perc
kubectl exec -n ws-infer-prod deploy/qwen25-72b-fp8-infer -- \
  curl -s http://127.0.0.1:8000/metrics | grep -E "vllm:((kv|gpu)_cache_usage_perc|prefix_cache_)"
```

## 总结

无状态模型部署实战为在线推理池立住了存储解耦、并发防冲突与多租复用的生产交付规范：

1. **以控制面`CAS`账本与数据面`S3`直连实现版本治理与高速分发**：彻底摒弃`Git / Git-LFS`与跨节点共享网盘挂载，依托不可变`@sha256`摘要、`model-fetcher`并发直拉与控制面零转发，斩断训练存储故障域向线上推理的传导。
2. **立足`Pod.spec.volumes`语义科学选型卷挂载机制**：明确排除共享并行存储`PVC`与节点粘性`Local PVC`，在自建专属池采用受控`hostPath Directory`加`InitContainer`落盘（跨云受限或禁用`hostPath`的强安全合规场景可平滑分流至`emptyDir`、缓存型只读`PVC`、`csi`内联临时卷或原生`ImageVolume`）。
3. **用分层目录、跨容器锁与`subPath`只读隔离护航多副本与多`LoRA`并发落地**：依托独立`NVMe`父目录挂载加`.mounted`哨兵防掉盘写爆根盘，通过不删锁的跨容器`flock`、`.staging/`原子切换、`blobs/`原子落位硬链接及宽限期`LRU`回收根除写冲突，再配合关闭运行期热更新的单基座多`LoRA`不可变滚动发布，以极简运维面换取高确定性上线交付。

单机无状态部署跑通后，模型服务已经能够在集群内稳定就绪；但要将其通过标准`OpenAI / Anthropic`协议安全开放给公司内数十个业务团队与研发应用调用，还必须先守住南北向流量入口——如何用虚拟密钥隔离消费方与测生环境、用两阶段`Token`预冻冲正防长连接刷穿预算，又如何用多维限流、优先级过载削峰、四段式`SSE`超时与统一摘流契约护住高并发`SLO`？接下来两篇我们将依次落地**企业级`AI`网关鉴权与计量**以及**企业级`AI`网关流量控制与容错**，完整闭合在线推理从`0`到`1`的最小生产闭环。

## 参考资料

- [Safetensors: Simple, Safe Way to Store and Distribute Tensors](https://github.com/safetensors/safetensors)
- [Git LFS: Large File Storage](https://git-lfs.com/)
- [vLLM: High-Throughput and Memory-Efficient Inference Engine for LLMs](https://github.com/vllm-project/vllm)
- [SGLang: Fast Serving Framework for Large Language Models and VLMs](https://github.com/sgl-project/sglang)
- [LoRA: Low-Rank Adaptation of Large Language Models](https://arxiv.org/abs/2106.09685)
- [Hugging Face PEFT: State-of-the-art Parameter-Efficient Fine-Tuning](https://github.com/huggingface/peft)
- [S-LoRA: Serving Thousands of Concurrent LoRA Adapters](https://arxiv.org/abs/2311.03285)
- [Punica: Multi-Tenant LoRA Serving](https://arxiv.org/abs/2310.18547)
- [Kubernetes Documentation: Volumes (hostPath & emptyDir)](https://kubernetes.io/docs/concepts/storage/volumes/)
- [Kubernetes Documentation: Persistent Volumes & Local PV](https://kubernetes.io/docs/concepts/storage/persistent-volumes/)
- [Kubernetes Documentation: CSI Ephemeral Volumes](https://kubernetes.io/docs/concepts/storage/ephemeral-volumes/)
- [Kubernetes Documentation: Use an Image Volume With a Pod (KEP-4639)](https://kubernetes.io/docs/tasks/configure-pod-container/image-volumes/)
- [containerd: An Open and Reliable Container Runtime](https://github.com/containerd/containerd)
- [ModelPack model-csi-driver: Kubernetes CSI Driver for OCI Model Artifacts](https://github.com/modelpack/model-csi-driver)
- [CNCF Fluid: Cloud-Native Data Orchestration and Acceleration for AI](https://github.com/fluid-cloudnative/fluid)
- [JuiceFS CSI Driver: Distributed POSIX Filesystem Cache for Kubernetes](https://github.com/juicedata/juicefs-csi-driver)
- [Mountpoint for Amazon S3 CSI Driver](https://github.com/awslabs/mountpoint-s3-csi-driver)
- [VictoriaMetrics: Fast, Cost-Effective Monitoring Solution and Time Series Database](https://github.com/VictoriaMetrics/VictoriaMetrics)
