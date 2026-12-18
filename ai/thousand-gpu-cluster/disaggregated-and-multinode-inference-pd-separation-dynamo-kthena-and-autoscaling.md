---
title: "64 | 多机推理与PD分离编排：NIXL高速KV直传、Dynamo与Kthena落地"
url: "https://johng.cn/ai/thousand-gpu-cluster/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-15"
description: "超大模型单机八卡难以容纳，传统一体化混跑更会因长提示词穿插打断解码引发剧烈吐词卡顿。拆解PD分离及NIXL跨机RDMA零拷贝KV直传机制，对比LWS、Dynamo与Kthena多角色编排并落地同交换机拓扑聚拢部署实战。"
keywords: ["千卡集群实战", "PD分离架构", "Prefill与Decode分离", "多机分布式推理", "NIXL传输引擎", "Mooncake缓存传输", "GPUDirect RDMA", "LeaderWorkerSet", "AIBrix架构", "NVIDIA Dynamo", "Kthena编排", "ModelServing", "Volcano成组调度", "HyperNode拓扑聚拢", "xPyD配比调优", "Ubuntu 26.04实战"]
---

# 64 | 多机推理与PD分离编排：NIXL高速KV直传、Dynamo与Kthena落地

## 一体化混跑瓶颈与PD分离机理

![一体化混跑瓶颈与PD分离高速KV直传机理：单机显存与算力访存冲突、Prefill与Decode分离池及NIXL与Mooncake跨机RDMA零拷贝直传](https://johng.cn/assets/images/image-d68a904a30497ffda2b913d15f5bd869.webp)

### 一体化混跑的显存墙与双阶段争抢

在上一篇基于[`vLLM`](https://github.com/vllm-project/vllm)与[`SGLang`](https://github.com/sgl-project/sglang)落地了单节点无状态推理服务后，一旦企业开始上线数百亿至数千亿参数的旗舰大模型（如`671B`全量稀疏`MoE`模型）或承接`32K ~ 128K`超长上下文生产流量，传统的“单副本一体化混跑（`Colocated Serving`）”很快就会撞上两堵物理硬墙：

1. **单机八卡显存与专家通信规模超限**：即便开启`FP8`量化，数百`GB`模型权重叠加高并发`KV Cache`依然远超单台八卡主机的`HBM`显存总和，单个逻辑推理实例自身就必须跨越`2 ~ 8`台节点成组执行张量并行（`TP`）、流水线并行（`PP`）或大专家并行（`Wide EP`）。
2. **`Prefill`与`Decode`同卡争抢引发严重吐词抽搐（`P99 ITL`毛刺）**：尽管分块预填充能缓解中等长度冲击，但在高并发超长上下文场景下，算力密集型`Prefill`与访存带宽密集型`Decode`共享同一组显卡仍会剧烈互搏。如下图所示，每当新插入长提示词计算块（`P5`、`P6`），同卡正在流式吐词的活跃序列（`D2 ~ D4`）就被迫停顿等待矩阵重计算，且一体化部署无法针对两阶段截然不同的瓶颈分别设定最优并行度（`Prefill`偏爱高算力中小`Batch`，`Decode`偏爱大显存高`Batch`）：

![传统一体化推理资源竞争时延分析：新到达的Prefill计算块P5与P6频繁穿插打断正在进行的Decode迭代步，导致在线流式生成尾延迟剧烈劣化](https://johng.cn/assets/images/image-2-ecf46efb2b38019db7b5b42fb1e72a8a.webp)

### PD分离架构与NIXL跨机RDMA零拷贝直传

为彻底消除双阶段资源争抢，大仓推理模块的**多机与`PD`分离编排子系统（`topology-orch`）**引入工业界主流的**`Prefill / Decode`分离式推理架构（`Disaggregated Serving`，简称`PD`分离或`xPyD`配比）**：将单个逻辑服务组内部物理拆分为专司提示词并行预填充的**`Prefill Role`工作组**与专司高并发自回归吐词的**`Decode Role`工作组**。

![传统一体化推理与PD分离式推理架构对比：左侧一体化实例混跑算力受限Prefill与访存受限Decode互相掣肘，右侧拆分为独立Prefill专用池与高带宽Decode专用池并通过高速通道单向移交KV Cache](https://johng.cn/assets/images/image-6-85cc920600d1ed76356cdfe33ef6f533.webp)

在`PD`分离模式下，跨容器协同同样遵循与[同步预训练两阶段双平面通信](https://johng.cn/ai/thousand-gpu-cluster/spmd-pretraining-and-sft-kubeflow-trainer-vram-precheck)同源的**“带内`eth0`轻量握手寻址 + 参数网`GPUDirect RDMA`显存直传”**分工：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 24, "width": 148, "height": 52, "messageMargin": 34, "boxMargin": 12, "noteMargin": 10, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant Router as 集群内组路由器<br/>Kthena / Dynamo Router
    participant PPod as Prefill 实例 (xP)<br/>kv_producer
    participant DPod as Decode 实例 (yD)<br/>kv_consumer

    Router->>PPod: 派发长 Prompt 请求（或由 D 协调拉取）
    PPod->>PPod: 高算力并行 GEMM 算出第 1 个 Token<br/>与全量输入分页 KV Blocks
    PPod-->>DPod: 经 eth0 控制通道交换 KV Block 显存描述符与 RDMA QP
    Note over PPod,DPod: 绕开 CPU 与磁盘 · NIXL / Mooncake 经 NVLink 或跨机 GPUDirect RDMA 零拷贝直推显存
    PPod->>DPod: 异步线速写入分页 KV Cache 至目标 Decode HBM
    PPod-->>Router: 立即释放 Prefill 显存块接纳下一条新请求
    DPod-->>Router: 接棒持续大 Batch 流式吐出第 2..N 个 SSE Token
```

要让数十至数百`MB`的跨节点`KV Cache`移交延迟收敛在数毫秒以内而不拖累`TTFT`，计算节点必须同时装配[`Multus`](https://github.com/k8snetworkplumbingwg/multus-cni)高速参数网口与`rdma/rdma_hca`内核旁路字符设备，并具备高带宽低延迟的主板互联底座。例如在现代高密超节点计算板卡中，多颗加速芯片通过高速`NVLink`构建机内大带宽域，同时通过高密`MCIO / PCIe`接口直连`RDMA`网卡支撑跨节点分页`KV`块并发直传：

![高密多芯片协同推理计算主板实拍：NVIDIA GB200 Grace Blackwell NVL4计算主板在同一基板上集成上方4颗Blackwell加速芯片与下方2颗Grace处理器及LPDDR5X内存阵列，底部排布高密MCIO高速扩展接口对接RDMA网卡，为跨实例低延迟KV Cache直传提供硬件支撑](https://johng.cn/assets/images/image-1-a52733a2a2fd394c07dfef0ed455c20b.webp)

:::warning 在线推理无状态底线重申
即便升级为跨多机`TP / Wide EP`推理或`PD`分离架构，**所有`Prefill`与`Decode Pod`依然`100%`不挂载`XSKY MeshFS`等任何跨节点共享网盘**！模型权重统一经节点本地`NVMe CAS`缓存盘只读加载，而跨实例移交的`KV Cache`完全走显存/内存间点对点[`NVIDIA NIXL`](https://github.com/ai-dynamo/nixl)或[`Mooncake Transfer Engine`](https://github.com/kvcache-ai/Mooncake) `RDMA`流转，绝不落盘污染训练共享文件系统。
:::

## 四大多机推理编排方案选型对比

![四大多机推理编排方案横向对比、Kthena三级声明式拓扑同叶聚拢架构与基于ISL/OSL画像的xPyD配比准则](https://johng.cn/assets/images/image-7a7796b97e34ec1de9535679696d303b.webp)

原生[`Kubernetes`](https://kubernetes.io/) `Deployment`以“单个`Pod`为独立扩缩与替换单元”——一旦某个逻辑推理副本本身由`2`台机器（`2`个`Pod`）跨机张量并行组成，或者包含`2`组`Prefill`配`4`组`Decode`（`2P4D`）的多角色通信组，单点重启或分步创建就会撕裂通信组或陷入资源半死锁。围绕如何声明式编排多机与分离式推理，社区演化出**四种代表性技术路线**。

### LeaderWorkerSet原子副本组原语

`Kubernetes SIGs`推出的**[`LeaderWorkerSet`](https://github.com/kubernetes-sigs/lws)（`LWS`）**将“`1`个`Leader Pod` + `N`个`Worker Pod`”抽象为不可分割的原子扩缩与滚动升级单元，自动分配确定性索引与无头寻址域名。

- **架构特点**：轻量纯粹，适合作为单角色跨机并行的底层原语；但原生不含`Prefill / Decode`双角色异构拓扑协同、无内置`PD`协调路由，也未深度绑定交换机级拓扑聚拢调度。
- **适用场景**：**单角色跨双机/四机同构张量并行（如双机跑单实例超大模型）的极简编排场景**。

### AIBrix云原生vLLM控制面架构

`vLLM`社区孵化的[`AIBrix`](https://github.com/vllm-project/aibrix)围绕`vLLM`提供模型元数据、冷启动`Sidecar`、多`LoRA`路由与定制扩缩容控制器。

- **架构特点**：与`vLLM`原生指标及动态`LoRA`贴合紧密；但多机编排层偏重`RayClusterFleet`，在已全面采用[`Volcano`](https://github.com/volcano-sh/volcano)与`HyperNode`网络拓扑调度的集群中存在调度栈重叠。
- **适用场景**：**以单机`vLLM`多`LoRA`高密复用与`Ray`技术栈为主的独立推理专群**。

### NVIDIA Dynamo分离式推理运行时框架

`NVIDIA`开源的**[`Dynamo`](https://github.com/ai-dynamo/dynamo)**位于推理引擎（兼容`vLLM`、`SGLang`、`TRT-LLM`）之上，提供原生面向`PD`分离与多级`KV`缓存卸载的分布式服务框架：

![NVIDIA Dynamo模块化分布式推理架构：整合Smart Router前缀感知路由、GPU Planner动态配比规划器、Prefill与Decode分离工作池、多级KV缓存管理器及底层NIXL统一高速传输库](https://johng.cn/assets/images/image-63910598b3c21e8231a9ae8b7ef5ec9a.webp)

- **架构特点**：内置基于[`NIXL`](https://github.com/ai-dynamo/nixl)的异构显存/主机内存高速`KV`搬运库，且提供`GPU Planner`根据线上实时输入输出长度比（`ISL / OSL`）动态调整`Prefill`与`Decode`实例卡数配比；在多租命名空间治理与`Volcano`队列融合上可配合云原生编排器托管运行。
- **适用场景**：**对`TTFT / TPOT`双指标极为严苛、需动态调节`xPyD`角色配比的高吞吐核心模型池**。

### Kthena云原生拓扑感知多角色编排架构

[`Volcano`](https://github.com/volcano-sh/volcano)社区推出的**[`Kthena`](https://github.com/volcano-sh/kthena) `v1.1.0`（`workload.serving.volcano.sh`）**专为大规模多机与`PD`分离推理设计，围绕`ModelServing`核心`CRD`构建了**`ServingGroup > Role (prefill / decode) > Entry + Worker Pods`**三级声明式层级拓扑：

![Kthena云原生分布式推理全景架构：Kthena-router执行流控与KV感知负载均衡，Kthena控制器组统一调谐AutoScalingPolicy与ModelServing多角色Prefill/Decode实例簇](https://johng.cn/assets/images/image-e6cfe2ce77bcb41e414368fbf79b3667.webp)

- **架构特点**：原生联动`Volcano v1.15+ subGroupPolicy`分层成组调度与`HyperNode`交换机拓扑约束（强制将同一`ServingGroup`内的`Prefill`与`Decode`聚拢在同一叶交换机下跑满`RDMA`线速），并自带兼容[`Gateway API InferencePool`](https://github.com/kubernetes-sigs/gateway-api-inference-extension)的`Kthena Router`。
- **适用场景**：**已采用`Volcano v1.15+`作为统一调度底座、需一体化管理单机、跨机`TP/EP`及`PD`分离服务的训推一体集群**。

四种方案的能力边界横向对照如下：

| 评估维度 | [`LeaderWorkerSet`](https://github.com/kubernetes-sigs/lws) (`LWS`) | [`AIBrix`](https://github.com/vllm-project/aibrix) | [`NVIDIA Dynamo`](https://github.com/ai-dynamo/dynamo) | **[`Kthena v1.1.0`](https://github.com/volcano-sh/kthena)** |
| :---: | :--- | :--- | :--- | :--- |
| **`PD`分离与多角色拓扑** | 需手工拼装多套`LWS` | 实验性支持 | **原生支持（含`Planner`动态配比）** | **原生三级`ServingGroup / Role`模型** |
| **高速`KV`传输引擎** | 由容器内引擎自理 | 分布式`KV`缓存池 | 内置[`NIXL`](https://github.com/ai-dynamo/nixl)统一零拷贝层 | **直驱引擎内建`NIXL` / [`Mooncake`](https://github.com/kvcache-ai/Mooncake)** |
| **`Volcano`成组与拓扑联动** | 基础`PodGroup`适配 | 偏弱（基于`Ray`栈） | 需上层云原生算子拉起托管 | **原生深度融合`subGroup`与`HyperNode`** |
| **适用定位** | 单角色跨机`TP`轻量底座 | 单机多`LoRA`与`Ray`栈专群 | 动态`xPyD`配比与多级`KV`卸载池 | **`Volcano`体系下多机与`PD`分离统一编排** |

依托本专栏前序已落地的`Volcano v1.15+`分层成组与`HyperNode`交换机拓扑底座，**本专栏后文的`xPyD`统一转译设计、`Go`参考代码与`Ubuntu 26.04`部署实战均选用第四种「`Kthena v1.1.0` + 推理引擎内建`NIXL`高速直传」方案展开**；而`NVIDIA Dynamo`可作为对动态`xPyD`配比规划（`Planner`）与多级`KV`卸载有强诉求场景的运行时扩展参考，`LeaderWorkerSet`与`AIBrix`则分别适用于单角色轻量跨机张量并行或以`Ray / vLLM`栈为主的独立推理专群。

## xPyD配比准则与统一转译设计

在大仓`apps/backend/internal/service/inference/topology`子模块中，控制面屏蔽了单机`Deployment`与跨机`Kthena ModelServing`的清单差异，同时辅助运维人员按业务输入输出特征科学核定`xPyD`角色配比：

1. **依据线上`ISL / OSL`（输入/输出长度比）核定`xPyD`初始配比**：
   - **长输入短输出场景（如`32K`企业知识库`RAG`问答、代码库理解，`ISL : OSL ≈ 20 : 1`）**：瓶颈高度集中在`Prefill`算力端，通常配置**`2P1D`或`3P1D`**（为`Prefill`分配更多高算力卡组，防止首字排队阻塞）；
   - **短输入超长思维链输出场景（如深度数学/代码推理模型，`ISL : OSL ≈ 1 : 10`）**：`90%`耗时处于高显存占用的自回归`Decode`阶段，通常配置**`1P2D`或`1P3D`**（扩大`Decode`角色组`HBM`总池容量以支撑更大并发解码`Batch`）；
2. **叶交换机级硬拓扑聚拢（`HyperNode Tier-1`）与双链路`RDMA`强制成对注入**：`PD`分离一旦跨脊交换机（`Spine`）与多机训练抢带宽，`KV`移交延迟抖动会直接击穿`TTFT SLO`。转译器在渲染`ModelServing`时默认注入`networkTopology.groupPolicy: {mode: hard, highestTierAllowed: 1}`将同一`ServingGroup`锁定在同一叶交换机域（或超节点机柜域）内，并强制成对注入`Multus RDMA`参数网注解与`rdma/rdma_hca`设备配额。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 500, "nodeSpacing": 20, "rankSpacing": 46, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    MS["<b>Kthena ModelServing（逻辑服务顶层 · replicas = N 组）</b>"]
    MS ==> SG1["<b>ServingGroup #0（原子扩缩与叶交换机 Tier-1 聚拢单元）</b>"]
    MS ==> SG2["<b>ServingGroup #1（跨机柜容灾打散副本组）</b>"]

    subgraph Group0 ["<span style='white-space:nowrap'><b>ServingGroup #0 内部多角色拓扑（同一 Leaf Switch RDMA 域）</b></span>"]
        direction LR
        PRole["<b>Role: prefill (xP)</b><br/>Entry/Worker Pods · TP=2<br/>NixlConnector: kv_producer"] ==>|"GPUDirect RDMA<br/>毫秒级直推 KV"| DRole["<b>Role: decode (yD)</b><br/>Entry/Worker Pods · TP=4/EP=8<br/>NixlConnector: kv_consumer"]
    end

    SG1 --> Group0

    classDef top fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    classDef grp fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef role fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class MS top;
    class SG1,SG2 grp;
    class PRole,DRole role;

    style Group0 fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

## Ubuntu 26.04分离式推理落地实战

### Kthena 1P1D分离式无状态推理清单

在已部署`Kthena v1.1.0`与`Volcano v1.15+`的`Ubuntu 26.04 LTS`无状态推理集群中，下发一套**`1`个双卡`Prefill`角色配`1`个四卡`Decode`角色（`1P1D`）**、从`XSKY XEOS`拉取至本地`NVMe CAS`缓存无状态加载且强制聚拢于同一叶交换机下的`ModelServing`生产参考配置如下：

```yaml
# kthena-pd-disagg-serving.yaml —— 免挂共享网盘、同叶交换机拓扑聚拢的 Kthena v1.1.0 1P1D 分离式推理清单
apiVersion: workload.serving.volcano.sh/v1alpha1
kind: ModelServing
metadata:
  name: deepseek-r1-distill-70b-pd
  namespace: ws-infer-prod
  labels:
    platform.ai/workload-type: stateless-pd-inference
spec:
  replicas: 2 # 部署 2 组相互独立的 1P1D 原子服务组 (ServingGroup)
  schedulerName: volcano
  gangPolicy:
    minRoleReplicas:
      prefill: 1
      decode: 1
  # 强制将同一 ServingGroup 内的 Prefill 与 Decode 聚拢于同一叶交换机 (Tier 1) 下，保障 NIXL RDMA 线速
  networkTopology:
    groupPolicy:
      mode: hard
      highestTierAllowed: 1
  template:
    roles:
      - name: prefill
        replicas: 1
        entryTemplate:
          metadata:
            annotations:
              k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0"
          spec:
            automountServiceAccountToken: false
            volumes:
              - name: dshm
                emptyDir: { medium: Memory, sizeLimit: 32Gi }
              - name: local-model-cache
                hostPath: { path: /var/lib/ai-platform/model-cache, type: DirectoryOrCreate }
            initContainers:
              - name: model-fetcher
                image: harbor.ai.internal/platform/model-fetcher:1.4-ubuntu26.04
                args: ["--artifact-uri=s3://ai-artifacts/cas/models/ds-70b-fp8@sha256:7a1e...", "--cache-root=/cache"]
                volumeMounts: [{ name: local-model-cache, mountPath: /cache }]
            containers:
              - name: prefill-engine
                image: harbor.ai.internal/infer/vllm-openai:ubuntu26.04
                command: ["vllm", "serve", "/models/ds-70b-fp8@sha256:7a1e..."]
                args:
                  - "--tensor-parallel-size=2"
                  - "--quantization=fp8"
                  - "--enable-prefix-caching"
                  - "--kv-transfer-config={\"kv_connector\":\"NixlConnector\",\"kv_role\":\"kv_producer\"}"
                resources:
                  requests: { cpu: "16", memory: "96Gi", nvidia.com/gpu: "2", rdma/rdma_hca: "1" }
                  limits:   { cpu: "16", memory: "96Gi", nvidia.com/gpu: "2", rdma/rdma_hca: "1" }
                volumeMounts:
                  - { name: dshm, mountPath: /dev/shm }
                  - { name: local-model-cache, mountPath: /models, readOnly: true }
      - name: decode
        replicas: 1
        entryTemplate:
          metadata:
            annotations:
              k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0"
          spec:
            automountServiceAccountToken: false
            volumes:
              - name: dshm
                emptyDir: { medium: Memory, sizeLimit: 32Gi }
              - name: local-model-cache
                hostPath: { path: /var/lib/ai-platform/model-cache, type: DirectoryOrCreate }
            initContainers:
              - name: model-fetcher
                image: harbor.ai.internal/platform/model-fetcher:1.4-ubuntu26.04
                args: ["--artifact-uri=s3://ai-artifacts/cas/models/ds-70b-fp8@sha256:7a1e...", "--cache-root=/cache"]
                volumeMounts: [{ name: local-model-cache, mountPath: /cache }]
            containers:
              - name: decode-engine
                image: harbor.ai.internal/infer/vllm-openai:ubuntu26.04
                command: ["vllm", "serve", "/models/ds-70b-fp8@sha256:7a1e..."]
                args:
                  - "--tensor-parallel-size=4"
                  - "--quantization=fp8"
                  - "--kv-transfer-config={\"kv_connector\":\"NixlConnector\",\"kv_role\":\"kv_consumer\"}"
                resources:
                  requests: { cpu: "32", memory: "160Gi", nvidia.com/gpu: "4", rdma/rdma_hca: "1" }
                  limits:   { cpu: "32", memory: "160Gi", nvidia.com/gpu: "4", rdma/rdma_hca: "1" }
                volumeMounts:
                  - { name: dshm, mountPath: /dev/shm }
                  - { name: local-model-cache, mountPath: /models, readOnly: true }
```

在`Ubuntu 26.04 LTS`终端提交清单，核验`Volcano PodGroup`按`subGroup`原子成组放行及同叶交换机拓扑落位：

```bash
kubectl apply -f kthena-pd-disagg-serving.yaml
kubectl get modelserving,podgroup,pods -n ws-infer-prod -o wide
```

### 统一推理拓扑规格转译参考代码

下面给出大仓`apps/backend/internal/service/inference/topology/renderer_ref.go`中，校验无状态`RDMA`双链路契约并将高层`xPyD`业务参数渲染为`Kthena ModelServing`对象的**核心`Go 1.24+`参考代码**：

```go
// apps/backend/internal/service/inference/topology/renderer_ref.go —— PD 分离拓扑校验与 Kthena ModelServing 转译参考示例
package topology

import (
	"fmt"
	"strconv"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type DisaggPDPlan struct {
	ServiceName      string
	Namespace        string
	ArtifactURI      string // 已锁定 @sha256 的 Released 模型 S3 地址
	ServingGroups    int32  // 完整 xPyD 服务组副本数
	PrefillReplicas  int32  // 单组内 Prefill 实例数 (xP)
	PrefillTP        int32
	DecodeReplicas   int32  // 单组内 Decode 实例数 (yD)
	DecodeTP         int32
	RDMANetworkAnnot string // 集群级 Multus RDMA 参数网注解，如 "ai-net-system/rdma-rail-0"
}

// RenderKthenaPDModelServing 强制执行无共享网盘、双链路 RDMA 成对注入与叶交换机 Tier-1 聚拢约束
func RenderKthenaPDModelServing(plan DisaggPDPlan) (*unstructured.Unstructured, error) {
	if plan.PrefillReplicas < 1 || plan.DecodeReplicas < 1 {
		return nil, fmt.Errorf("PD 分离模式必须同时配置 >=1 个 Prefill 与 >=1 个 Decode 角色实例")
	}
	if plan.RDMANetworkAnnot == "" {
		return nil, fmt.Errorf("跨容器 NIXL KV 直传必须绑定无损 RDMA 参数网注解，防止回退 eth0 TCP 击穿 TTFT")
	}

	buildRole := func(roleName, kvRole string, replicas, tp int32) map[string]any {
		res := map[string]any{
			"cpu":            strconv.Itoa(int(tp * 8)),
			"memory":         fmt.Sprintf("%dGi", tp*40),
			"nvidia.com/gpu": strconv.Itoa(int(tp)),
			"rdma/rdma_hca":  "1", // 与 Multus 注解严格成对声明内核旁路字符设备
		}
		kvCfg := fmt.Sprintf(`{"kv_connector":"NixlConnector","kv_role":%q}`, kvRole)
		return map[string]any{
			"name":     roleName,
			"replicas": replicas,
			"entryTemplate": map[string]any{
				"metadata": map[string]any{
					"annotations": map[string]any{"k8s.v1.cni.cncf.io/networks": plan.RDMANetworkAnnot},
				},
				"spec": map[string]any{
					"automountServiceAccountToken": false,
					"containers": []any{map[string]any{
						"name":  roleName + "-engine",
						"image": "harbor.ai.internal/infer/vllm-openai:ubuntu26.04",
						"args": []any{
							fmt.Sprintf("--tensor-parallel-size=%d", tp),
							"--kv-transfer-config=" + kvCfg,
						},
						"resources": map[string]any{"requests": res, "limits": res},
					}},
				},
			},
		}
	}

	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "workload.serving.volcano.sh/v1alpha1",
		"kind":       "ModelServing",
		"metadata":   map[string]any{"name": plan.ServiceName, "namespace": plan.Namespace},
		"spec": map[string]any{
			"replicas":      plan.ServingGroups,
			"schedulerName": "volcano",
			"gangPolicy": map[string]any{
				"minRoleReplicas": map[string]any{"prefill": plan.PrefillReplicas, "decode": plan.DecodeReplicas},
			},
			"networkTopology": map[string]any{
				"groupPolicy": map[string]any{"mode": "hard", "highestTierAllowed": 1},
			},
			"template": map[string]any{
				"roles": []any{
					buildRole("prefill", "kv_producer", plan.PrefillReplicas, plan.PrefillTP),
					buildRole("decode", "kv_consumer", plan.DecodeReplicas, plan.DecodeTP),
				},
			},
		},
	}}, nil
}
```

## 总结

多机推理与`PD`分离编排模块突破了单机八卡物理显存上限与双阶段资源争抢瓶颈：

1. **以`PD`角色物理分离加`NIXL / Mooncake`零拷贝直传根治吐词毛刺**：将算力受限`Prefill`与访存受限`Decode`解耦至独立角色池，经`NVLink`或跨机`GPUDirect RDMA`毫秒级直推分页`KV Block`，全程严守免挂共享网盘的纯无状态底线。
2. **用`Kthena v1.1.0 + Volcano`三级模型锁住成组与叶交换机亲和**：依托`ServingGroup > Role > Pod`架构联动`subGroup`成组防死锁与`HyperNode Tier-1`同叶交换机硬聚拢，并成对注入`Multus RDMA`网口与`rdma_hca`设备避免静默退化。
3. **结合业务`ISL / OSL`画像科学调配`xPyD`配比**：长输入`RAG`场景倾斜`Prefill`算力（`2P1D`），长思维链推理场景倾斜`Decode`显存带宽（`1P2D / 1P3D`）。

当多组`ServingGroup`在生产集群上线承载昼夜波动流量并持续迭代新模型版本时，平台紧接着必须回答线上运维的生死三问：“早高峰怎么提前预热快扩、夜间怎么安全退卡给训练？新模型发版怎么按完整`ServingGroup`灰度不撕裂通信组？万一某组引擎`NCCL`卡死假活怎么自动摘流自愈且不掐断在途`SSE`长连接？”下一篇我们将深入拆解**在线推理弹性伸缩、灰度发布与自愈模块**。

## 参考资料

- [DistServe: Disaggregating Prefill and Decoding for Goodput-Optimized LLM Serving](https://arxiv.org/abs/2401.09670)
- [CNCF Volcano Kthena: Kubernetes-Native LLM Disaggregated & Multi-Node Serving](https://github.com/volcano-sh/kthena)
- [NVIDIA Dynamo: Datacenter-Scale Distributed LLM Inference Framework](https://github.com/ai-dynamo/dynamo)
- [NVIDIA NIXL: High-Performance Point-to-Point Inference Transfer Library](https://github.com/ai-dynamo/nixl)
- [Mooncake: KVCache-Centric Disaggregated Architecture for LLM Serving](https://github.com/kvcache-ai/Mooncake)
- [Kubernetes SIGs LeaderWorkerSet (LWS): Atomic Multi-Node Inference Workloads](https://github.com/kubernetes-sigs/lws)
- [vLLM AIBrix: Cloud-Native Control Plane for Enterprise vLLM Serving](https://github.com/vllm-project/aibrix)
