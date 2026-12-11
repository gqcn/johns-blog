---
title: "47 | 资产平台底层存储编排与大制品加速建设：训推双轨供给、分片秒传与容器在线固化镜像"
url: "https://johng.cn/ai/thousand-gpu-cluster/unified-asset-registry-csi-multipart-upload-and-image-commit"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/unified-asset-registry-csi-multipart-upload-and-image-commit.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.4 统一AI资产平台与大制品加速建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-10"
description: "百GB模型权重经网关流式中转极易超时断流，混淆训练高速共享网盘挂载与在线推理无状态供给更会引发存储耦合与跨空间冗余。承接资产平台架构，深入拆解训推双轨存储供给编排、S3预签名分片秒传与容器差量在线固化镜像实现。"
keywords: ["千卡集群实战", "统一资产中心", "模型制品库", "数据集引用管理", "高速共享网盘", "无状态推理模型分发", "CSI存储编排", "跨命名空间共享存储", "分片断点续传", "S3预签名直传", "内容寻址秒传", "Safetensors血缘", "容器在线固化镜像", "containerd快照差量", "SIF共享盘镜像", "Harbor镜像推送"]
---

# 47 | 资产平台底层存储编排与大制品加速建设：训推双轨供给、分片秒传与容器在线固化镜像

## 底层数据面三大工程痛点与加速闭环

![底层数据面三大工程痛点与制品加速闭环：剖析训推存储混用冗余、百GB权重网关中转断流与全盘commit镜像臃肿三大痛点，以训推双轨存储编排、S3 64MB预签名分片秒传与containerd差量十秒固化三大引擎构建闭环](https://johng.cn/assets/images/image-7aaf44005ff38fb694a2d6d9b8c1ea7a.webp)

在前面的文章中，我们已经确立了统一`AI`资产平台的四层分离架构、四大核心资产功能体系、三层不可变血缘模型以及安全准入与引用计数`GC`治理机制。当元数据与权限账本定型后，真正考验千卡平台工程功底的，是下沉至**异步数据面传输与供给编排层**的三道硬核建设难关：

- **训推存储供给混为一谈引发高可用风险与容量冗余**：分布式训练与交互开发重度依赖高速共享网盘协同读写，但在原生[`Kubernetes`](https://kubernetes.io/)机制下，`PVC`受命名空间`1:1`排他绑定限制，一份数百`GB`的公共基座模型若无法跨数十个租户`Namespace`零拷贝共享，重复拷贝将白白吞噬海量存储空间；反之，若让在线推理服务也直接挂载同一套共享网盘加载权重，弹性扩容集中冷启动会瞬间打爆网盘元数据与带宽，且网盘维护抖动会直接演变为全局在线服务断服事故；
- **百`GB`模型文件上传频频超时断流**：微调产出的[`Safetensors`](https://github.com/safetensors/safetensors)分片权重动辄上百`GB`，经由常规后端`HTTP`接口流式中转极易触发网关超时、挤占控制面内存，网络闪断`1`秒就得整包重传；
- **交互容器手配依赖随实例销毁丢失，超大镜像冷拉取缓慢**：算法工程师在开发容器内编译好的算子依赖若未固化，容器重建后便全部清零；而盲目全盘导出又会把数十`GB`缓存垃圾与私钥打入镜像，导致多机训练冷启动拉取解压耗时长达数十分钟。

本篇承接上一篇的元数据与`CAS`血缘底座，重点攻克资产模块（`apps/backend/internal/service/asset`与`registry`）在底层数据面落地时的三大核心工程引擎：**训推双轨存储编排器**、**`S3`预签名分片秒传引擎**与**容器差量在线固化加速管线**。

## 训推双轨存储边界与CSI编排设计

![训推双轨存储供给边界与训练侧三种挂载选型：以XSKY XEOS为唯一事实源，训练侧对比受控hostPath Directory、原生CSI动态卷与影子静态PV跨空间零拷贝投影方案，推理侧严禁挂共享网盘并通过16路并发拉取至本地NVMe CAS缓存](https://johng.cn/assets/images/image-2-bbf2eb569b708877b17567fbf833c0ee.webp)

设计统一资产模块的首要原则，是彻底厘清**持久化存储源**与**下游计算消费态**的职责分工：以兼容标准`S3`协议的**`XSKY XEOS`对象存储**作为全量历史版本数据集与模型权重的**唯一持久事实源（`Source of Truth`）**，而在下游计算消费侧严格执行**“训练挂载`XSKY MeshFS`高速并行文件存储、推理保持无状态免挂载网盘”**的双轨供给架构：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 28, "rankSpacing": 48, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Source ["<span style='white-space:nowrap'><b>唯一持久事实源</b></span>"]
        direction LR
        S3["<b>XSKY XEOS 对象存储制品底座（S3）</b><br/>CAS 内容寻址分片库 · 不可变版本与血缘清单"]
    end

    subgraph TrainTrack ["<span style='white-space:nowrap'><b>轨道一：交互开发与分布式训练</b>（挂载高速共享网盘）</span>"]
        direction TB
        SharedFS["<b>机房高速共享网盘（XSKY MeshFS 并行文件存储）</b><br/>个人读写工作区 + 公共基座模型单份热副本"] --> ShadowPVC["<b>资产模块透明编排</b><br/>受控 hostPath 映射 / 动态与影子只读 CSI 卷"] --> TrainPod["<b>开发机与多机训练 Pod</b><br/>统一逻辑路径读写代码、数据与 Checkpoint"]
    end

    subgraph InferTrack ["<span style='white-space:nowrap'><b>轨道二：在线推理服务</b>（纯无状态 · 无共享网盘挂载）</span>"]
        direction TB
        Loader["<b>Model Loader InitContainer / 节点缓存代理</b><br/>按 @sha256 摘要高并发分片拉取"] --> LocalCache["<b>节点本地高速盘缓存 / Pod emptyDir 临时卷</b><br/>故障域完全独立 · 支持跨机房弹性扩缩"] --> InferPod["<b>无状态推理引擎容器（vLLM / SGLang）</b><br/>零共享网盘依赖 · 极速映射权重至显存"]
    end

    Source ==>|"<span style='white-space:nowrap'>首次引用按需预热同步</span>"| TrainTrack
    Source ==>|"<span style='white-space:nowrap'>启动期无状态并发拉取</span>"| InferTrack

    classDef src fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef tr fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef inf fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class S3 src;
    class SharedFS,ShadowPVC,TrainPod tr;
    class Loader,LocalCache,InferPod inf;

    style Source fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style TrainTrack fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style InferTrack fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

### 训练侧三种共享网盘挂载方案对比

在存在高速共享网盘的训练与交互开发集群中，围绕如何将共享存储中的公共模型、就绪数据集与个人工作区安全注入多租户`Pod`，主要有三种编排方案：

1. **受控统一宿主机路径映射**（`hostPath Directory`）：计算节点预先将共享网盘统一挂载至规范路径（如`/data/hpc/home`与`/share`），控制面禁止用户自定义宿主机路径，仅在后台按当前登录用户身份确定性渲染个人目录挂载与`/share`只读挂载（强制声明`type: Directory`，防节点掉挂载时误写爆本地系统盘）。该方案无需引入和维护`CSI`驱动及海量`PV/PVC`对象生命周期，容器部署与运维复杂度最低，但无法直接利用`Kubernetes ResourceQuota`统计单空间存储配额（需借助底层并行存储的目录配额能力补齐）。
2. **原生`CSI`全动态独立建卷**：通过`XSKY MeshFS`并行存储`StorageClass`（`csi.fs.xsky.com`）为每个工作空间动态创建独立的读写`PVC`（`ReadWriteMany`）并下发目录级配额。适合各团队独占的读写工作区与检查点目录，但因`PVC`不可跨`Namespace`引用，无法直接将同一份数百`GB`公共基座模型零拷贝共享给多个命名空间。
3. **影子静态`PV/PVC`跨空间只读投影加按需热化**：针对跨空间复用的公共基座模型与大型数据集，当某工作空间首次引用时，资产模块先确认`XSKY MeshFS`高速共享网盘热目录中是否已从`XSKY XEOS`同步就绪，随后自动生成一对通过`claimRef`与`volumeName`双向锁死的**集群级静态只读`PV`**（`Retain`回收策略）与**命名空间级影子`PVC`**（`ReadOnlyMany`），所有投影均指向共享网盘内同一份物理只读目录。

| 评估维度 | 受控规范`hostPath`映射 | 原生`CSI`全动态建卷 | 影子静态`PV`投影 + 动态`CSI`混合编排 |
| :---: | :--- | :--- | :--- |
| **部署与运维复杂度** | **极低**（无`CSI`与`PV/PVC`编排负担） | 中（需维护`CSI`驱动与动态卷） | 较高（需联动维护动态`PVC`与跨空间影子`PV`） |
| **安全隔离与配额受控** | 依赖控制面锁死路径、`UID`及存储目录配额 | **强**（目录配额与`Quota`完备） | **极强**（不暴露宿主机路径且内核级强制只读） |
| **跨空间零拷贝共享大模型** | **原生支持**（统一只读挂载`/share`） | 不支持（各空间需重复拷贝） | **原生支持**（单份物理热副本投影任意`Namespace`） |
| **适用场景定位** | 节点已统一预挂载共享网盘、追求极简交付的训练集群 | 工作空间强隔离私有读写与断点目录 | 多命名空间强合规治理与全生命周期`CSI`资产编排 |

:::tip 实践选型说明
在笔者当前的落地实践中，训练与交互开发侧选择的是**受控统一宿主机路径映射**（`hostPath Directory`）方案：计算节点统一预挂载`XSKY MeshFS`高速共享网盘，控制面按用户身份确定性渲染个人工作区与公共只读目录，并严格校验`type: Directory`与非`root`数字`UID/GID`，从而大幅简化容器部署与存储对象编排的复杂度。

三种方案各有侧重，读者可根据自身团队的合规要求与运维投入灵活选择：若集群禁止工作负载直接声明宿主机路径、或强依赖原生`Kubernetes ResourceQuota`做多租存储配额与卷生命周期治理，则建议选用**原生`CSI`全动态建卷**或**影子静态`PV`投影加动态`CSI`混合编排**（后文同样保留了跨命名空间只读影子`PV/PVC`的`Go`核心编排参考代码）。
:::

### 推理侧无状态权重分发设计要点

与训练任务截然相反，在线推理模块在渲染工作负载时**严禁生成任何跨节点共享网盘`PVC`或`hostPath`共享挂载**，核心设计要点如下：

1. **彻底斩断共享存储故障域耦合**：每个推理副本均为纯无状态`Pod`，即便某个机房的训练共享网盘停机扩容，线上推理流量也毫发无损，且推理副本可随时跨集群、跨可用区弹性伸缩。
2. **`InitContainer`并发分片拉取结合节点本地`CAS`缓存**：平台推理模块自动向`Pod`注入`model-fetcher`初始化容器，根据不可变制品摘要优先检查宿主机本地高速缓存盘（按内容哈希分桶只读共享给本机容器）是否已命中；未命中时使用`16`路并发流从内网`XSKY XEOS`对象存储或`P2P`分发网络高速拉取至本地盘并原子重命名就绪，主推理容器启动后直接从本地高速介质秒级加载权重。

## 大模型分片秒传与血缘设计

![百GB模型S3预签名分片直传与CAS秒传血缘：对比传统控制面流式中转与S3预签名直传，展示64MB本地切块计算SHA-256、命中CAS零字节毫秒秒传与15分钟预签名断点续传双分支及三层不可变血缘定稿流程](https://johng.cn/assets/images/image-1-4446c913de478678634f253b722cd7bb.webp)

解决了集群内的训推差异化消费问题后，第二个关键设计点是：**百`GB`级模型权重如何高可靠入库，并建立端到端可追溯的版本血缘**。

### 预签名分片直传与内容寻址秒传机制

摒弃让大文件字节流经控制面网关中转的反模式（仅保留给数`MB`以内的轻量配置文件），百`GB`模型制品统一采用**“控制面鉴权查重与预签名 + 客户端分片并发直传`S3` + `SHA-256 CAS`秒传”**闭环：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "labelBoxBkgColor": "#E2E8F0", "labelBoxBorderColor": "#64748B", "labelTextColor": "#0F172A", "loopTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 26, "width": 144, "height": 46, "messageMargin": 24, "boxMargin": 10, "noteMargin": 10, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant CLI as 平台 CLI<br/>前端分片器
    participant Mod as 大仓 asset<br/>资产模块
    participant DB as MySQL 8.4 LTS<br/>CAS 与血缘表
    participant S3 as XSKY XEOS<br/>S3 分片集群

    CLI->>CLI: 本地按 64MB 切块<br/>流式计算 SHA-256 摘要
    CLI->>Mod: 请求上传初始化<br/>携带大小、SHA-256 与续传 ID
    Mod->>DB: 查询 asset_blobs 表<br/>校验是否存在相同 sha256_digest

    alt 命中 CAS 内容寻址库（相同底座分片或词表）
        Mod->>DB: 递增实体引用计数<br/>绑定新版本清单（零字节传输）
        Mod-->>CLI: 返回 InstantUploaded = true<br/>毫秒级秒传完成
    else 首次上传的新分片实体
        Mod->>S3: CreateMultipartUpload<br/>续传时 ListParts 查已落盘分片
        Mod-->>CLI: 返回 UploadID 与未完成分片<br/>15 分钟有效 Presigned PUT URL
        CLI->>S3: 多协程并发直传 64MB 分片<br/>断网仅重传失败单块
        S3-->>CLI: 返回各分片 ETag 校验值
        CLI->>Mod: 提交分片 ETag 清单<br/>请求合并与版本定稿
        Mod->>S3: CompleteMultipartUpload<br/>服务端原子合并对象
        Mod->>DB: 写入 CAS 记录与不可变版本血缘
        Mod-->>CLI: 返回不可变制品标识<br/>model://qwen-sft/v2@sha256:...
    end
```

结合上一篇确立的三层不可变模型（`assets → asset_versions → asset_blobs`），分片合并完成后服务端直接写入`CAS`记录并推进版本进入`Validating`安全门禁，记录`parent_model_version`、`dataset_snapshot_ids`、`producer_job_id`与运行镜像`@sha256`摘要，彻底根治手工文件夹重命名覆盖权重的乱象。

## 容器环境固化与大镜像加速设计

![容器环境在线差量固化与超大训练镜像秒级冷启：阐明OCI分层复用与严禁权重入镜像边界铁律，展示containerd OverlayFS upperdir 20GB熔断清洗加crane append十秒直推Harbor固化管线，以及共享网盘Apptainer SIF非特权秒级冷启机制](https://johng.cn/assets/images/image-3-b0b2a015e62ecaa99bcdf187eb52e700.webp)

除数据与模型权重外，第三类高频重型资产是**运行环境镜像**。设计镜像治理模块时必须死守资产边界铁律：**镜像层只承载操作系统库、`CUDA`用户态工具链与`Python`依赖包，绝不允许把数据集或百`GB`模型权重打入镜像**。

围绕开发环境的在线固化与超大训练环境的极速启动，平台在工程设计上组合两项关键机制：

1. **基于[`containerd`](https://github.com/containerd/containerd) `OverlayFS`差量清洗的异步镜像固化**：当用户在交互开发机中编译好[`flash-attn`](https://github.com/Dao-AILab/flash-attention)等算子并点击“保存为新镜像”时，节点侧轻量代理无需像传统`docker commit`那样暂停冻结容器并扫描数十`GB`全盘，而是直接定位容器在`containerd`中的可写快照目录（`OverlayFS upperdir`）——先执行**体积熔断预检**（如有效增量超`20 GB`立即拒绝并提示检查是否误塞了权重数据）与**敏感路径清洗**（自动剔除`/tmp`、`~/.cache`与`~/.ssh`私钥），随后仅将数百`MB`至数`GB`的纯净增量层压缩并通过[`crane append`](https://github.com/google/go-containerregistry/tree/main/cmd/crane)远端追加至[`Harbor`](https://github.com/goharbor/harbor)（底座`25 GB+`基础镜像层零字节重传，十余秒即可生成不可变`@sha256`新镜像）。
2. **训练场景下的共享网盘`SIF`双模极速启动（可选增强）**：在具备高速共享网盘的分布式训练集群中，若部分重型训练环境高达`50 ~ 80 GiB`，即便有仓库缓存，新节点首次拉取并串行解压数十万小文件仍可能耗时数十分钟。平台训练模块可在标准`OCI`镜像之外，兼容支持**轻量`OCI`底座 + 非特权原位挂载共享网盘只读`.sif`（[`Apptainer`](https://github.com/apptainer/apptainer) `SquashFS`单文件块索引镜像）**的双模机制：通过集群[`generic-device-plugin`](https://github.com/squat/generic-device-plugin)按需向容器授权`/dev/fuse`设备句柄，由统一加固底座在普通用户态直接按块按需读取共享网盘上的`.sif`环境文件，将超大训练镜像冷启动直接压缩至秒级。

## 关键模块核心代码参考示例

下面精选资产模块中最具代表性的两段核心`Go`参考代码（跨命名空间影子只读`PVC`编排与`S3`分片续传/秒传签名）及节点差量层追加核心逻辑，供研发时参考。

### 跨命名空间只读影子PV与PVC幂等绑定参考

若采用受控`hostPath Directory`方案，控制面在渲染工作负载时按用户身份确定性注入个人工作区与公共只读目录挂载（强制`type: Directory`并绑定非`root`数字`UID/GID`）即可，整体逻辑非常轻巧；若团队按需选用`CSI`混合编排方案以规避宿主机路径暴露，可参考如下跨命名空间只读影子`PV/PVC`幂等绑定实现：

```go
// apps/backend/internal/service/asset/csi_shadow_binder_ref.go —— 训练侧跨空间共享只读模型的影子 PV/PVC 编排参考示例
package asset

import (
	"context"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	corev1apply "k8s.io/client-go/applyconfigurations/core/v1"
	"k8s.io/client-go/kubernetes"
)

const assetFieldManager = "ai-platform-asset-module"

// EnsureReadOnlyModelPVC 为目标训练命名空间幂等投影指向高速共享网盘唯一热副本目录的只读 PVC
func EnsureReadOnlyModelPVC(
	ctx context.Context, client kubernetes.Interface,
	workspaceNS, assetID, version, sharedSubPath string,
) (string, error) {
	pvName := fmt.Sprintf("pv-ro-%s-%s-%s", workspaceNS, assetID, version)
	pvcName := fmt.Sprintf("model-%s-%s", assetID, version)
	emptySC := "" // 置空 StorageClass，防止动态 Provisioner 干扰静态双向绑定
	qty := resource.MustParse("1Ti")

	// 1. 幂等应用集群级静态只读 PV（Retain 策略确保回收单个空间 PVC 时绝不误删共享网盘底层模型文件）
	pvApply := corev1apply.PersistentVolume(pvName).
		WithSpec(corev1apply.PersistentVolumeSpec().
			WithCapacity(corev1.ResourceList{corev1.ResourceStorage: qty}).
			WithAccessModes(corev1.ReadOnlyMany).
			WithPersistentVolumeReclaimPolicy(corev1.PersistentVolumeReclaimRetain).
			WithStorageClassName(emptySC).
			WithClaimRef(corev1apply.ObjectReference().WithNamespace(workspaceNS).WithName(pvcName)).
			WithCSI(corev1apply.CSIPersistentVolumeSource().
				WithDriver("csi.fs.xsky.com").
				WithVolumeHandle(pvName). // 拼入目标 Namespace 保证 CSI volumeHandle 全局唯一
				WithReadOnly(true).
				WithVolumeAttributes(map[string]string{"subDir": sharedSubPath})))

	if _, err := client.CoreV1().PersistentVolumes().Apply(
		ctx, pvApply, metav1.ApplyOptions{FieldManager: assetFieldManager, Force: true},
	); err != nil {
		return "", fmt.Errorf("apply shadow static pv %s: %w", pvName, err)
	}

	// 2. 在目标训练 Namespace 内幂等绑定只读影子 PVC
	pvcApply := corev1apply.PersistentVolumeClaim(pvcName, workspaceNS).
		WithSpec(corev1apply.PersistentVolumeClaimSpec().
			WithAccessModes(corev1.ReadOnlyMany).
			WithStorageClassName(emptySC).
			WithVolumeName(pvName).
			WithResources(corev1apply.VolumeResourceRequirements().
				WithRequests(corev1.ResourceList{corev1.ResourceStorage: qty})))

	if _, err := client.CoreV1().PersistentVolumeClaims(workspaceNS).Apply(
		ctx, pvcApply, metav1.ApplyOptions{FieldManager: assetFieldManager, Force: true},
	); err != nil {
		return "", fmt.Errorf("apply bound model pvc %s/%s: %w", workspaceNS, pvcName, err)
	}
	return pvcName, nil
}
```

### S3预签名分片续传与CAS秒传签名参考

```go
// apps/backend/internal/service/asset/multipart_signer_ref.go —— 对接 XSKY XEOS（S3）的百 GB 制品 CAS 秒传与断点续传预签名参考示例
package asset

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

const ChunkSizeBytes int64 = 64 * 1024 * 1024 // 64MB 标准分片粒度

type PartSignedURL struct {
	PartNumber int32  `json:"partNumber"`
	PutURL     string `json:"putUrl"`
}

type UploadInitDTO struct {
	InstantUploaded bool            `json:"instantUploaded"`
	ObjectKey       string          `json:"objectKey"`
	UploadID        string          `json:"uploadId,omitempty"`
	PendingParts    []PartSignedURL `json:"pendingParts,omitempty"`
}

// PrepareMultipartOrInstant 优先匹配 CAS 内容寻址库实现零字节秒传，未命中时仅对未落盘分片签发直传 URL
func PrepareMultipartOrInstant(
	ctx context.Context, s3Cli *s3.Client, presigner *s3.PresignClient,
	bucket, sha256Hex, resumeUploadID string, totalBytes int64,
	casExists func(ctx context.Context, digest string) (bool, error),
) (*UploadInitDTO, error) {
	objKey := fmt.Sprintf("cas/blobs/%s/%s", sha256Hex[:2], sha256Hex)

	if hit, err := casExists(ctx, sha256Hex); err != nil {
		return nil, err
	} else if hit {
		return &UploadInitDTO{InstantUploaded: true, ObjectKey: objKey}, nil
	}

	uploadID := resumeUploadID
	doneParts := make(map[int32]bool)
	if uploadID == "" {
		out, err := s3Cli.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{
			Bucket: aws.String(bucket), Key: aws.String(objKey),
		})
		if err != nil {
			return nil, fmt.Errorf("init multipart upload: %w", err)
		}
		uploadID = aws.ToString(out.UploadId)
	} else if partsOut, err := s3Cli.ListParts(ctx, &s3.ListPartsInput{
		Bucket: aws.String(bucket), Key: aws.String(objKey), UploadId: aws.String(uploadID),
	}); err == nil {
		for _, p := range partsOut.Parts {
			doneParts[aws.ToInt32(p.PartNumber)] = true
		}
	}

	totalParts := int32(math.Ceil(float64(totalBytes) / float64(ChunkSizeBytes)))
	pending := make([]PartSignedURL, 0, totalParts)
	for partNum := int32(1); partNum <= totalParts; partNum++ {
		if doneParts[partNum] {
			continue
		}
		signed, err := presigner.PresignUploadPart(ctx, &s3.UploadPartInput{
			Bucket: aws.String(bucket), Key: aws.String(objKey),
			UploadId: aws.String(uploadID), PartNumber: aws.Int32(partNum),
		}, s3.WithPresignExpires(15*time.Minute))
		if err != nil {
			return nil, fmt.Errorf("presign part %d: %w", partNum, err)
		}
		pending = append(pending, PartSignedURL{PartNumber: partNum, PutURL: signed.URL})
	}
	return &UploadInitDTO{ObjectKey: objKey, UploadID: uploadID, PendingParts: pending}, nil
}
```

### 容器OverlayFS差量清洗追加核心参考

在`Ubuntu 26.04 LTS`计算节点侧，容器固化代理提取[`containerd`](https://github.com/containerd/containerd)可写快照目录并追加推送至[`Harbor`](https://github.com/goharbor/harbor)的关键步骤参考如下：

```bash
# 1. 提取 k8s.io 命名空间下目标容器的 OverlayFS upperdir 可写快照层路径
UPPER_DIR=$(ctr -n k8s.io snapshots mounts "/tmp/probe-${CID}" "${CID}" \
  | tr ',' '\n' | sed -n 's/^upperdir=//p' | head -n 1)

# 2. 排除缓存目录校验有效增量体积（超 20GB 熔断拒绝，防止误将权重数据打入镜像层）
EFFECTIVE_MB=$(du -sm --exclude="${UPPER_DIR}/tmp" --exclude="${UPPER_DIR}/root/.cache" \
  --exclude="${UPPER_DIR}/home/*/.cache" "${UPPER_DIR}" | awk '{print $1}')
(( EFFECTIVE_MB <= 20480 )) || { echo "增量超 20GB 熔断拒绝" >&2; exit 2; }

# 3. 剥离临时缓存与 SSH 私钥后打包差量层，通过 crane append 免重传复用 Harbor 底座层并输出不可变摘要
tar --numeric-owner -czf "${TMP_TAR}" \
  --exclude='./tmp/*' --exclude='./var/tmp/*' \
  --exclude='./root/.cache/*' --exclude='./root/.ssh/*' \
  --exclude='./home/*/.cache/*' --exclude='./home/*/.ssh/*' -C "${UPPER_DIR}" .
IMMUTABLE_REF=$(crane append -b "${BASE_IMAGE}" -t "${TARGET_IMAGE}" -f "${TMP_TAR}")
```

## 总结

平台统一资产模块是连接底层存储基建与上层训推工作负载的枢纽，其核心设计要点可归纳为三条准则：

1. **严守训推双轨存储供给边界**：以`XSKY XEOS`对象存储作为全量制品唯一持久事实源；**训练与交互开发场景挂载`XSKY MeshFS`高速共享网盘**（笔者实践中选用受控`hostPath Directory`规范路径映射以简化容器部署复杂度，亦可按治理需要结合动态`CSI`与影子静态`PV/PVC`投影实现零拷贝共享），**在线推理服务坚持无共享网盘挂载的无状态架构**（启动期并发拉取至节点本地缓存加载），彻底消除跨场景故障耦合。
2. **落地预签名分片直传与内容寻址血缘**：剥离控制面大文件流中转开销，依托`64 MB`并发直传、`ListParts`断点续传与`SHA-256 CAS`实现百`GB`权重秒传去重及端到端不可变血缘追踪。
3. **以差量快照清洗与共享盘`SIF`破解大镜像痛点**：利用[`containerd`](https://github.com/containerd/containerd) `OverlayFS upperdir`体积熔断与黑名单清洗配合[`crane append`](https://github.com/google/go-containerregistry/tree/main/cmd/crane)实现十秒级环境在线固化，并可在共享网盘训练场景下按需结合非特权[`Apptainer`](https://github.com/apptainer/apptainer) `SIF`原位挂载消除超大镜像冷启动等待。

## 参考资料

- [Kubernetes Documentation: Persistent Volumes, Claims & Static CSI Provisioning](https://kubernetes.io/docs/concepts/storage/persistent-volumes/)
- [AWS SDK for Go v2: Amazon S3 Multipart Upload & Presigned URL Guide](https://docs.aws.amazon.com/sdk-for-go/v2/developer-guide/sdk-utilities-s3.html)
- [containerd Architecture: Snapshotters & OverlayFS Mounts Specification](https://github.com/containerd/containerd/blob/main/docs/snapshotters/README.md)
- [Google go-containerregistry & crane append Layer Mutation Documentation](https://github.com/google/go-containerregistry/blob/main/cmd/crane/doc/crane_append.md)
- [CNCF Harbor: Cloud Native OCI Artifact & Container Registry](https://github.com/goharbor/harbor)
- [Apptainer: Application Containers & Single-File SIF Format for HPC/AI](https://github.com/apptainer/apptainer)
- [generic-device-plugin: Exposing Generic Linux Host Devices (/dev/fuse) in Kubernetes](https://github.com/squat/generic-device-plugin)
