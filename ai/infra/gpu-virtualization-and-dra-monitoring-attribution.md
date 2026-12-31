---
title: "77 | 切卡与DRA监控归因实践：MPS、MIG、HAMi与ResourceSlice口径治理"
url: "https://johng.cn/ai/infra/gpu-virtualization-and-dra-monitoring-attribution"
markdown_url: "https://johng.cn/ai/infra/gpu-virtualization-and-dra-monitoring-attribution.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 六、稳定护航：全栈可观测性与千卡容错自愈研发 / 6.1 五维立体监控与全链路性能追踪"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-06"
updated: "2026-12-25"
description: "共享切卡与动态资源分配混跑时，Time-Slicing序列镜像翻倍、MPS指标止步守护进程、MIG整卡功耗重复累加且DRA缺乏传统设备映射。剖析五类切卡与DRA归因机理，基于Ubuntu 26.04落地采集与统一预聚合口径。"
keywords: ["千卡集群实战", "GPU虚拟化监控", "切卡指标归因", "Time-Slicing指标防重", "CUDA MPS监控盲区", "NVIDIA MIG指标去重", "GI与CI实例指标", "CNCF HAMi监控", "vGPUmonitor", "Kubernetes DRA归因", "ResourceSlice v1", "ResourceClaim映射", "PodResources接口", "DCGM Exporter 4.10", "VictoriaMetrics预聚合", "Ubuntu 26.04实战"]
---

# 77 | 切卡与DRA监控归因实践：MPS、MIG、HAMi与ResourceSlice口径治理

## 异构分卡下的监控归因失真痛点

![五类切卡与DRA指标归因边界对比、底层采集映射机理与平台统一预聚合口径架构](https://johng.cn/assets/images/image-9a447fff32547ef76cce2cb54c797fba.webp)

完成[智算集群五维监控架构与实践](https://johng.cn/ai/infra/five-dimensional-monitoring-tsdb-dcgm-and-rdma-telemetry)的节点级遥测采集后，在“一容器独占整张物理卡”的单纯训练环境里，[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter)只需查询`Kubelet`的`PodResources gRPC`套接字（`/var/lib/kubelet/pod-resources/kubelet.sock`），就能把物理卡`UUID`与业务`Pod`一一对应。

然而，在同时混跑交互开发、轻量模型推理与多租户共享池的企业级智算集群中，不同节点池往往并存`Time-Slicing`、`CUDA MPS`、`NVIDIA MIG`、[`CNCF HAMi`](https://github.com/Project-HAMi/HAMi)用户态软切卡以及原生[`Kubernetes DRA`](https://kubernetes.io/docs/concepts/scheduling-eviction/dynamic-resource-allocation/)（动态资源分配）五类供给形态。一旦把面向整卡的采集与查询口径直接套用到异构分卡池，监控平台会立即暴露四类典型归因失真：

- **序列镜像翻倍虚高**：启用`Time-Slicing`或旧版`MIG`采集模板时，同一张物理卡的功耗、温度或整卡利用率会被复制到多个共享`Pod`或子实例时间序列上，直接执行`sum()`会让机柜总功耗凭空翻倍、单卡利用率突破`100%`；
- **硬件上下文归因失明**：开启`CUDA MPS`空间并发后，多个业务容器的算力指标在`DCGM`侧既看不到业务`Pod`名称，也无法拆分单容器张量核心占比，全部归到了宿主机守护进程头上；
- **双路指标割裂与基数膨胀**：`HAMi`软切卡在`DCGM`视角里只呈现物理整卡状态，真实容器显存与算力切分必须由`vGPUmonitor`独立采集；若版本升级前后指标命名口径不统一，或误采高基数描述型标签，还会冲垮时序库；
- **动态资源分配映射断链**：原生`Kubernetes DRA`改由`ResourceClaim`与`ResourceSlice`声明设备分配，不再经由传统`Device Plugin`计数路径；若导出器未显式开启`DRA`元数据富化，业务归属标签就会彻底缺失。

归因口径一旦失真，不仅值班大盘失去可信度，下游多租户`FinOps`成本分摊与推理自动扩缩容也会随之误判。因此，平台可观测性研发必须向下吃透**五类切卡与`DRA`形态的硬件可见性边界**，向上在时序层通过**统一预聚合规则（`Recording Rules`）**收口出不重不漏的标准归因口径。

## 五类切卡与DRA监控归因全景

不同虚拟化与资源编排路线在`CUDA`运行时、`NVML / DCGM`驱动层以及`Kubernetes`控制面暴露的元数据边界存在本质差异，平台侧必须按形态实施差异化采集与口径治理：

| 资源分配形态 | 指标归属链路 | `DCGM`能否直出单`Pod`算力与显存 | 核心盲区与失真风险 | 平台标准归因落地策略 |
| :---: | :--- | :---: | :--- | :--- |
| **`Time-Slicing`**<br/>（时间片轮转） | `Device Plugin`虚拟副本 + `PodResources` | **否（物理整卡镜像复制）** | 仅调度层超卖，开启`virtual_gpus`时整卡功耗与利用率镜像复制到各`Pod`，直接`sum()`必然翻倍 | 硬件与功耗按`(hostname, UUID)`用`max`去重汇总；单`Pod`仅作共享归属标记，精确隔离场景转用`MIG`或`HAMi` |
| **`CUDA MPS`**<br/>（多进程空间并发） | `nvidia-cuda-mps-server`共享上下文 | **否（止步`MPS Server`）** | 客户端合并至单一宿主机守护进程上下文，驱动与`PMU`计数器无法剥离单容器`SM / Tensor`占比 | 整卡吞吐看`DCGM`物理卡指标作为副本组扩容参考；单容器显存边界靠`MPS`配额环境变量与进程探针补齐 |
| **`NVIDIA MIG`**<br/>（芯片级物理拆卡） | 硬件`GI / CI`槽位 + `PodResources` | **是（`GI / CI`直达`Pod`）** | 算力与显存天然按`GPU_I_ID`隔离；但功耗、温度、时钟与`PCIe`属整卡共享，旧版本易按实例数重复累加 | 升级`DCGM Exporter 4.10+`启用整卡级指标原生去重；切片级算力与显存按`(UUID, GPU_I_ID)`精确映射`Pod` |
| **`CNCF HAMi`**<br/>（用户态驱动劫持） | `libvgpu.so`共享内存 + `vGPUmonitor :9394` | `DCGM`仅见整卡，`HAMi`自带容器指标 | `DCGM`无感知软切分；`HAMi`新旧版本指标名存在演进差异，且需防范旧描述型标签引发高基数膨胀 | `vmagent`双路抓取：`HAMi`管容器显存/算力切分用量，`DCGM`管物理卡温度、功耗与`ECC / Xid`健康 |
| **`Kubernetes DRA`**<br/>（动态资源分配） | `APIServer ResourceSlice v1 / ResourceClaim` | **是（需开启`DRA`富化）** | 绕过传统`Device Plugin`分配路径，默认`PodResources`缺少`Claim`上下文；单`Pod`多容器共卡易重复计费 | `DCGM Exporter 4.10+`开启`enrichment.dra: true`并授予只读`RBAC`，按`dra_claim_name`精确归属计量 |

在整体采集与收口架构上，平台不应要求上层看板或账单系统去感知底层五花八门的切卡方式，而是由`vmagent`完成双路采集与标签清洗后，统一汇入[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)并经`vmalert`预聚合规则归一为**物理硬件视图**与**业务容器/声明归因视图**两套干净口径：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 460, "nodeSpacing": 16, "rankSpacing": 36, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph NodeSources ["<span style='white-space:nowrap'><b>节点侧五类分配形态遥测源</b></span>"]
        direction TB
        S1["<b>整卡 / Time-Slicing / MPS</b><br/>DCGM Exporter :9400<br/>按物理 UUID 汇总防镜像翻倍"]
        S2["<b>NVIDIA MIG / Kubernetes DRA</b><br/>DCGM Exporter 4.10+ :9400<br/>GI/CI 去重 · ResourceSlice 富化"]
        S3["<b>CNCF HAMi 软切卡池</b><br/>HAMi-core → vGPUmonitor :9394<br/>共享内存采集显存与 SM 用量"]
    end

    subgraph Collect ["<span style='white-space:nowrap'><b>采集清洗与存储层</b></span>"]
        direction LR
        VMA["<b>vmagent 边缘抓取</b><br/>honor_labels: true<br/>剔除高基数描述型指标"] ==> VM["<b>VictoriaMetrics 集群</b><br/>汇聚原始物理卡序列<br/>与容器切分指标序列"]
    end

    subgraph Unify ["<span style='white-space:nowrap'><b>vmalert 统一归因收口层</b></span>"]
        direction TB
        R1["<b>物理硬件唯一口径</b><br/>platform:gpu_board_power_watts:physical<br/>按 (node, UUID) 严格去重"]
        R2["<b>业务归因统一口径</b><br/>platform:pod_gpu_memory_used_bytes:unified<br/>整卡/MIG/DRA 与 HAMi 正交并集"]
    end

    NodeSources ==>|"双路抓取 (:9400 / :9394)"| Collect ==>|"30s 预聚合收口"| Unify

    classDef src fill:#FFFFFF,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef col fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef uni fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class S1,S2,S3 src;
    class VMA,VM col;
    class R1,R2 uni;
```

## 分形态归因机理与去重口径剖析

### Time-Slicing镜像翻倍与防重聚拢

在[GPU虚拟化与共享方案](https://johng.cn/ai/infra/gpu-virtualization-and-sharing-overview)中落地`NVIDIA Device Plugin`时间片轮转（`Time-Slicing`）时，底层驱动并不会在硅片上划分出独立的计算核心或显存槽位，而只是把一张物理显卡在调度层声明为多个逻辑副本（例如`replicas: 4`），任由多个容器通过宿主机驱动竞争同一张物理卡。

当运维人员在`DCGM Exporter`中开启`--kubernetes-virtual-gpus`（环境变量`KUBERNETES_VIRTUAL_GPUS=true`）尝试给共享容器打标签时，导出器实际上只能读取**物理卡的全局硬件状态**，并将其镜像复制到绑定到该卡的每一个业务`Pod`标签组合上：

- **整卡功耗与利用率翻倍陷阱**：一张满载`400W`、`SM`利用率`80%`的物理卡若承载了`4`个`Time-Slicing Pod`，时序库里就会同时出现`4`条各报`400W`与`80%`的时间序列；如果大盘直接执行`sum(DCGM_FI_DEV_BOARD_POWER_WATTS)`，整卡功耗会立刻虚高成`1600W`；
- **官方定位与工程口径**：`NVIDIA`官方明确说明`DCGM Exporter`在`Time-Slicing`模式下无法原生拆分单容器真实硬件算力耗时。因此，生产监控面对`Time-Slicing`节点池必须坚持两项纪律——任何硬件级汇总（功耗、温度、显存总水位、算力总饱和度）都必须先按`(hostname, UUID)`执行`max`去重再做集群求和；若业务有明确的容器级显存/算力精确计量与隔离诉求，应优先选用`MIG`或`HAMi`。

### CUDA MPS止步守护进程的硬件机理

在同租户高并发小模型推理池中启用[CUDA MPS原理与切卡实践](https://johng.cn/ai/infra/cuda-mps-architecture-and-sharing-practice)的方案后，许多团队会困惑于`DCGM`指标里的`pod`标签要么为空、要么全部落到了`mps-control-daemon`守护容器名下。这一现象的根源在于现代`Volta+ MPS`的硬件上下文合并机制：

![Pre-Volta与现代Volta+架构下CUDA MPS多进程并发执行原理：多个客户端进程虽然拥有独立虚拟地址空间并直投硬件WorkQueues，但在NVML驱动层统一归属单一MPS Server共享硬件上下文](https://johng.cn/assets/images/image-2-602f1ed73f17c4a8.webp)

如上图所示，虽然`Volta+`及后续架构为每个业务客户端建立了隔离的`GPU`虚拟地址空间并允许直接向硬件工作队列（`WorkQueues`）提交算子，但在内核驱动与`NVML`管理平面眼中，**整张显卡上的计算上下文始终由宿主机侧唯一的`nvidia-cuda-mps-server`进程代持**。硬件性能计数器（`PMU`）在采集`SM`活跃周期与`Tensor Core`吞吐时，不会按客户端工作队列拆分归属，因此遥测归因在物理机理上必然**止步于`MPS Server`进程边界**。

在工程落地中，针对`MPS`节点池应遵循两条准则：一是严禁对`MPS`切片容器强算单`Pod`的`Tensor Core`利用率，统一以物理卡粒度的聚合`SM / Tensor`饱和度作为同租户推理副本组弹性伸缩的辅助依据；二是结合容器注入的`CUDA_MPS_PINNED_DEVICE_MEM_LIMIT`配额账本与容器级存活探针补齐显存预算核查。

### NVIDIA MIG实例直达与整卡指标去重

与软件合并上下文的`MPS`截然不同，[MIG物理拆卡原理与实践](https://johng.cn/ai/infra/nvidia-mig-partitioning-and-troubleshooting-practice)依托硅片硬件将`SM`计算簇、`L2 Cache`切片、片上交叉开关与`HBM`显存控制器硬切分为彼此隔离的`GPU Instance (GI)`与`Compute Instance (CI)`：

![NVIDIA MIG全链路芯片级物理隔离架构：每个MIG实例拥有独立硬件计算核心与显存控制器，支撑DCP剖析指标按GI/CI实例直达业务Pod](https://johng.cn/assets/images/image-1-d6801a71289ee956d71ccf0fb2bfc731.webp)

得益于芯片级物理分区，硬件性能计数器能够按`GI / CI`槽位独立记录算力与访存活跃周期，使`DCGM_FI_DEV_FB_USED_BYTES`、`DCGM_FI_PROF_GR_ENGINE_UTIL_RATIO`、`DCGM_FI_PROF_TENSOR_UTIL_RATIO`与`DCGM_FI_PROF_DRAM_UTIL_RATIO`等核心切片指标天然携带`GPU_I_PROFILE`、`GPU_I_ID`、`GPU_CI_ID`以及对应的业务`pod`标签直达单个容器。

但同一张板卡上的**供电模组、散热器、主时钟发生器以及`PCIe / NVLink`总线依然由整张物理卡共享**。早期监控组件曾把整卡功耗（如`600W`）复制附加到全部`7`个`MIG`子实例上，导致大盘汇总翻出`4200W`的失真曲线。自`DCGM Exporter 4.9+ / 4.10+`起，采集器原生落地了**整卡级指标去重机制**：功耗、温度、时钟与总线指标每张物理卡仅输出唯一一条不带`GPU_I_ID`与子`Pod`标签的时间序列。即便如此，在混跑新旧版本或同时开启自定义采集清单的集群中，仍建议在查询与预计算规则层以`(hostname, UUID)`兜底去重，并避免将父卡显存总量与子实例显存使用量混在一起求和。

### CNCF HAMi双路指标采集与基数治理

对于不支持硬件`MIG`的`PCIe`推理与开发卡池，[HAMi软切卡原理与实践](https://johng.cn/ai/infra/hami-vgpu-principles-and-slicing-practice)通过`HAMi-core`（`libvgpu.so`）在容器内拦截`libcuda.so.1`与`libnvidia-ml.so.1`实现`MB`级显存与百分比算力切分。在这一模式下，宿主机侧的`DCGM Exporter`完全看不到用户态虚拟切分逻辑，只能汇报整张物理卡的宏观水位；真正的容器切分账本需要走**`HAMi`内置的`vGPUmonitor`独立采集链路**：

- **共享内存记账与`:9394`暴露机制**：每个`HAMi`容器内的`libvgpu.so`会将实时拦截统计到的显存分配量与算力时间片占用写入宿主机共享内存目录（如`/usr/local/vgpu/containers`）；随`hami-device-plugin` `DaemonSet`同 pod 运行的`vGPUmonitor`周期读取共享内存并结合`NVML`整卡读数，默认监听`:9394/metrics`暴露`Prometheus`格式指标；
- **留意新旧版本指标命名口径演进**：在早期`HAMi`版本（及兼容`Volcano vGPU`旧图表）中，常见指标名为`vGPU_device_memory_usage_in_bytes`、`vGPU_device_memory_limit_in_bytes`、`HostCoreUtilization`与`HostGPUMemoryUsage`；而在较新`HAMi`版本中，社区逐步推行统一规范的`hami_*`前缀命名（如`hami_vgpu_memory_used_bytes`、`hami_vgpu_memory_limit_bytes`、`hami_container_device_utilization_ratio`与`hami_host_gpu_utilization_ratio`）。平台上线与升级`HAMi`前务必先在节点实测`:9394/metrics`确认版本口径，再通过统一预计算规则屏蔽底层命名变更；
- **防范描述型标签引发高基数爆炸**：历史上部分版本暴露的`Device_utilization_desc_of_container`或`Device_memory_desc_of_container`等描述型指标曾因携带动态变化字段导致时间序列基数暴涨。在`vmagent`抓取配置中应显式丢弃此类非聚合调试序列，只保留可计算的结构化数值指标，并与`DCGM`暴露的物理卡温控、功耗、`ECC / Xid`健康指标形成**正交双路互补**。

### Kubernetes DRA的ResourceSlice归因

当集群在`Kubernetes v1.32+ / v1.35`环境中采用[Kubernetes DRA原理与实践](https://johng.cn/ai/infra/kubernetes-dra-architecture-and-practice)并配合[`k8s-dra-driver-gpu`](https://github.com/NVIDIA/k8s-dra-driver-gpu)编排跨设备拓扑或动态`MIG`实例时，设备资源不再走传统`Device Plugin`的整数槽位计数，而是统一登记在`resource.k8s.io/v1`组下的`ResourceSlice`与`ResourceClaim`对象中。

为此，`DCGM Exporter 4.10+`内置了原生`ResourceSlice Informer`数据源解析器：

1. **全链路标签自动注入**：在`YAML v2`配置中开启`enrichment.dra: true`与`sources.dra.mode: kubernetes`后，导出器自动关联本节点的`ResourceSlice`与活跃`ResourceClaim`分配状态，在暴露的`GPU`或动态`MIG`序列上自动注入`dra_claim_name`、`dra_claim_namespace`、`dra_driver_name`、`dra_pool_name`与`dra_device_name`（动态`MIG`模式下同步注入`dra_mig_profile`与`dra_mig_device_uuid`）标签；
2. **多容器共享`ResourceClaim`归因防重**：`DRA`的典型高阶能力之一是允许同一`Pod`内的多个业务容器共享同一份`ResourceClaim`（例如前处理容器与推理容器零重复扣减共卡）。在统计租户算力占用与`FinOps`计量时，应以`(dra_claim_namespace, dra_claim_name, UUID)`作为归因主键而非简单按容器数累加，防止同一份`Claim`被重复记账。

## Ubuntu 26.04归因配置与统一口径实践

下面基于`Ubuntu 26.04 LTS`异构算力集群（同时包含`MIG`物理拆卡池、`HAMi`软切卡池与`Kubernetes DRA`资源池），分三步落地双路采集、口径核验与平台统一预聚合规则。

### 启用DCGM的DRA富化与最小权限基线

首先，确保`DCGM Exporter 4.10+`的`ServiceAccount`具备读取`ResourceSlice`与`ResourceClaim`的最小只读`RBAC`权限（缺少该权限会导致`DRA Informer`启动报错或静默丢失`dra_*`标签）：

```yaml
# dcgm-exporter-dra-rbac.yaml —— DRA 归因最小只读权限基线
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: dcgm-exporter-dra-reader
rules:
  - apiGroups: ["resource.k8s.io"]
    resources: ["resourceslices", "resourceclaims"]
    verbs: ["get", "list", "watch"]
  - apiGroups: [""]
    resources: ["pods", "nodes"]
    verbs: ["get", "list", "watch"]
```

随后更新`Ubuntu 26.04 LTS`节点挂载的`DCGM Exporter 4.10+` `YAML v2`配置文件`/etc/dcgm-exporter/config.yaml`，同时激活`PodResources`与`DRA ResourceSlice v1`双路元数据富化：

```yaml
# /etc/dcgm-exporter/config.yaml —— 同时激活 PodResources 与 DRA ResourceSlice v1 归因
version: 2
server:
  listen: ":9400"
  listen_health: ":9401"
  max_concurrent_scrapes: 16
enrichment:
  kubernetes: true
  pod_uid: true
  dra: true
sources:
  kubernetes:
    kubelet_socket: /var/lib/kubelet/pod-resources/kubelet.sock
    pod_labels:
      enabled: true
      allow:
        - "^platform\\.ai/(job-id|team|pool)$"
  dra:
    mode: kubernetes
```

### 抓取HAMi指标并核验异构分卡口径

在`vmagent`抓取配置中为`HAMi`切卡节点池增补`:9394/metrics`任务，并通过`metric_relabel_configs`主动过滤掉可能带来高基数冲击的旧描述型指标：

```yaml
# vmagent-scrape-hami.yaml —— 抓取 HAMi vGPUmonitor 并清洗高基数描述型序列
scrape_configs:
  - job_name: "hami-vgpu-monitor"
    honor_labels: true
    kubernetes_sd_configs:
      - role: pod
        namespaces:
          names: ["kube-system", "hami-system"]
    relabel_configs:
      - source_labels: [__meta_kubernetes_pod_container_port_number]
        regex: "9394"
        action: keep
      - source_labels: [__meta_kubernetes_pod_node_name]
        target_label: node
    metric_relabel_configs:
      # 剔除易引发基数膨胀的非聚合描述型调试指标
      - source_labels: [__name__]
        regex: "Device_(utilization|memory)_desc_of_container"
        action: drop
```

在`Ubuntu 26.04 LTS`运维终端，先直连节点核验`HAMi`实际暴露的指标前缀，再通过`VictoriaMetrics`的`MetricsQL`接口分别执行**全集群整卡去重功耗汇总**、**`DRA ResourceClaim`归因查询**与**`HAMi`容器显存饱和度核验**：

```bash
# 1. 在 HAMi 节点确认 vGPUmonitor (:9394) 当前版本暴露的指标前缀（新版 hami_* 或旧版 vGPU_*）
curl -fsSL http://127.0.0.1:9394/metrics | grep -E "^(hami_vgpu_memory|vGPU_device_memory)" | head -n 6

# 2. 查询全集群真实 GPU 实时总功耗（kW）：按 (node, UUID) 兜底去重，兼容整卡 / MIG / Time-Slicing 混跑
curl -sG "http://vmselect.monitoring.svc:8481/select/0/prometheus/api/v1/query" \
  --data-urlencode 'query=sum(max by (node, UUID) (DCGM_FI_DEV_BOARD_POWER_WATTS)) / 1000' | jq .

# 3. 查询通过 Kubernetes DRA ResourceClaim 分配的各业务命名空间实时平均 Tensor 活跃率（按 Claim 防多容器重复）
curl -sG "http://vmselect.monitoring.svc:8481/select/0/prometheus/api/v1/query" \
  --data-urlencode 'query=avg by (dra_claim_namespace, dra_claim_name) (max by (dra_claim_namespace, dra_claim_name, UUID) (DCGM_FI_PROF_TENSOR_UTIL_RATIO{dra_claim_name!=""}))' | jq .

# 4. 查询 HAMi 软切卡池中各业务 Pod 的真实显存占其申请配额比例（使用新版 hami_* 标准化指标口径）
curl -sG "http://vmselect.monitoring.svc:8481/select/0/prometheus/api/v1/query" \
  --data-urlencode 'query=sum by (podnamespace, podname) (hami_vgpu_memory_used_bytes) / clamp_min(sum by (podnamespace, podname) (hami_vgpu_memory_limit_bytes), 1)' | jq .
```

### 落地vmalert统一归因预计算规则

为了避免租户大盘、弹性伸缩控制器与`FinOps`账本服务各自重复编写复杂的异构切卡过滤逻辑，可在[`vmalert`](https://docs.victoriametrics.com/victoriametrics/vmalert/)中部署一组**统一归因预计算规则（`Recording Rules`）**，每`30`秒将五类分配形态收口为两套无歧义的平台标准指标：

```yaml
# vmalert-gpu-attribution-rules.yaml —— 异构切卡与 DRA 统一归因预计算口径
groups:
  - name: platform_gpu_unified_attribution
    interval: 30s
    rules:
      # 1. 物理硬件唯一去重口径：每张物理 GPU 仅保留一条功耗读数，彻底杜绝 MIG / Time-Slicing 翻倍
      - record: platform:gpu_board_power_watts:physical
        expr: |
          max by (cluster, node, UUID, modelName) (DCGM_FI_DEV_BOARD_POWER_WATTS)

      # 2. 物理整卡真实 Tensor 活跃度口径：用于节点健康评估、MPS 副本组扩容与资源池饱和度审计
      - record: platform:gpu_tensor_util_ratio:physical
        expr: |
          avg by (cluster, node, UUID) (DCGM_FI_PROF_TENSOR_UTIL_RATIO)

      # 3. 业务容器级统一显存归因口径：
      #    - 整卡 / MIG / DRA 节点池取 DCGM 精确归因（honor_labels: true 直接保留 namespace / pod，排除 HAMi 与 Time-Slicing 池防双路重叠）
      #    - HAMi 软切卡节点池取 vGPUmonitor 容器实测显存，统一标签为 (cluster, namespace, pod, UUID)
      - record: platform:pod_gpu_memory_used_bytes:unified
        expr: |
          sum by (cluster, namespace, pod, UUID) (
            DCGM_FI_DEV_FB_USED_BYTES{pod!="", pool_slice_mode!~"hami|time-slicing"}
          )
          or
          sum by (cluster, namespace, pod, UUID) (
            label_replace(
              label_replace(
                label_replace(
                  hami_vgpu_memory_used_bytes,
                  "namespace", "$1", "podnamespace", "(.*)"
                ),
                "pod", "$1", "podname", "(.*)"
              ),
              "UUID", "$1", "deviceuuid", "(.*)"
            )
          )

      # 4. DRA 声明级算力归因口径：按 ResourceClaim 汇总并按物理卡去重，适配单 Pod 多容器共卡计量
      - record: platform:dra_claim_tensor_util_ratio
        expr: |
          avg by (cluster, dra_claim_namespace, dra_claim_name, dra_pool_name) (
            max by (cluster, dra_claim_namespace, dra_claim_name, dra_pool_name, UUID) (
              DCGM_FI_PROF_TENSOR_UTIL_RATIO{dra_claim_name!=""}
            )
          )
```

落地上述`Recording Rules`后，下游所有业务视图、告警规则与成本分摊任务只需直接消费`platform:*`前缀的标准化指标，即便底层某个节点池后续从`Time-Slicing`升级到`HAMi`或从`Device Plugin`演进至`Kubernetes DRA`，上层大盘与账本查询语句也无需同步改动。

下方的[`Grafana`](https://github.com/grafana/grafana)统一归因核验大盘直观展示了口径治理前后的反差与五类形态并存时的监控视图：左侧折线对比了原始`sum()`因`Time-Slicing`副本镜像导致集群功耗虚报`142.8 kW`与按`(node, UUID)`去重后的真实`52.4 kW`，右侧与中下段则分别按`DRA ResourceClaim`、`HAMi`容器配额占比与`MIG GI/CI`直达口径精确呈现业务用量：

![切卡与DRA统一监控归因Grafana大盘：对比未去重原始功耗虚高与物理去重真实功耗，分栏展示DRA声明级算力归因、HAMi容器显存配额水位、MIG实例直达及五类形态核验表](https://johng.cn/assets/images/grafana-gpu-slicing-dra-attribution-30c647c0ff710cc1765527568a701807.webp)

## 总结

面对多形态池化切卡与动态资源分配并存的现代智算集群，监控归因治理的核心不在于堆砌更多原始指标，而在于**尊重每一类技术的硬件隔离边界并在时序层收口统一口径**：

1. **厘清五类形态的物理可见性红线**：`Time-Slicing`仅做调度超卖且指标镜像复制，`CUDA MPS`在`NVML`层必然止步于`MPS Server`进程边界，两者均不可强造单`Pod`硬件算力指标；`NVIDIA MIG`借助`GI / CI`物理隔离直达容器并由`DCGM Exporter 4.10+`完成整卡指标原生去重；`CNCF HAMi`需走`vGPUmonitor :9394`与`DCGM`正交双路互补并剔除高基数描述型序列；`Kubernetes DRA`则必须通过最小只读`RBAC`激活`ResourceSlice v1`富化并按`ResourceClaim`防重归因。
2. **用`vmalert`预计算规则屏蔽底层异构差异**：在时序底座沉淀物理去重与业务归因两套标准`platform:*`指标视图，把“不重不漏”的口径约束固化在基础设施层，为租户监控、弹性伸缩与`FinOps`成本审计提供单一可信数据源。

## 参考资料

- [NVIDIA DCGM Exporter: Official Repository, YAML v2 & DRA Enrichment](https://github.com/NVIDIA/dcgm-exporter)
- [NVIDIA DRA Driver for GPUs (`k8s-dra-driver-gpu`)](https://github.com/NVIDIA/k8s-dra-driver-gpu)
- [NVIDIA Multi-Instance GPU (MIG) User Guide: Monitoring & Telemetry](https://docs.nvidia.com/datacenter/tesla/mig-user-guide/index.html)
- [NVIDIA CUDA Multi-Process Service (MPS) Documentation](https://docs.nvidia.com/deploy/mps/index.html)
- [CNCF HAMi: Heterogeneous AI Computing Virtualization Middleware](https://github.com/Project-HAMi/HAMi)
- [Project HAMi Official Documentation: Monitoring & Metrics](https://project-hami.io/)
- [Kubernetes Dynamic Resource Allocation (DRA) Official Documentation](https://kubernetes.io/docs/concepts/scheduling-eviction/dynamic-resource-allocation/)
- [VictoriaMetrics vmalert: Recording & Alerting Rules Documentation](https://docs.victoriametrics.com/victoriametrics/vmalert/)
- [Grafana: Open Source Observability & Visualization Platform](https://github.com/grafana/grafana)
