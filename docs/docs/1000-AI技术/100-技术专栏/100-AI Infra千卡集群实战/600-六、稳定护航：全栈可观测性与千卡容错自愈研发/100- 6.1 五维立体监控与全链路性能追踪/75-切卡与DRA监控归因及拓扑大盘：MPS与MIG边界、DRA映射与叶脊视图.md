---
slug: "/ai/thousand-gpu-cluster/gpu-virtualization-dra-attribution-and-topology-dashboard"
title: "75 | 切卡与DRA监控归因及拓扑大盘：MPS与MIG边界、DRA映射与叶脊视图"
hide_title: true
keywords:
  - 千卡集群实战
  - GPU虚拟化监控
  - 切卡指标归因
  - CUDA MPS监控盲区
  - NVIDIA MIG指标去重
  - GI与CI实例指标
  - CNCF HAMi监控
  - Kubernetes DRA归因
  - ResourceSlice v1
  - PodResources接口
  - 叶脊物理拓扑大盘
  - Volcano HyperNode
  - 交换机端口关联诊断
  - DCGM Exporter 4.10
  - Ubuntu 26.04实战
description: "池化切卡与动态资源分配混跑时，MPS指标止步守护进程、MIG整卡功耗重复累加且DRA缺乏传统设备映射，极易造成归因失真。拆解五类切卡与DRA归因机理，融合CMDB线缆矩阵研发叶脊交换机物理拓扑与作业诊断大盘。"
toc_max_heading_level: 3
date: "2026-12-23"
last_update:
  date: "2026-12-23"
---

## 异构分卡下的监控归因失真与扁平列表痛点

![五类切卡与DRA指标归因机理对照、MIG整卡指标去重规则与叶脊交换机物理拓扑诊断大盘](<assets/切卡与DRA监控归因及拓扑大盘：MPS与MIG边界、DRA映射与叶脊视图/image.webp>)

完成节点级五维遥测指标采集后，在纯“一容器独占整张物理卡”的简单环境里，`DCGM Exporter`只需查询`Kubelet`的`PodResources gRPC`套接字（`/var/lib/kubelet/pod-resources/kubelet.sock`），就能把物理卡`UUID`与业务`Pod`一一对应。然而，在同时混跑交互开发、轻量小模型推理与多机分布式训练的企业级算力池中，监控平台会立即撞上两道棘手的工程障碍：

- **异构切卡与`DRA`分配形态导致`Pod`级指标失明或翻倍**：当集群按负载类型分别启用`Time-Slicing`、`CUDA MPS`、`NVIDIA MIG`、[`CNCF HAMi`](https://github.com/Project-HAMi/HAMi)软切卡以及原生`Kubernetes DRA`（动态资源分配）时，不同方案的硬件隔离边界截然不同——有的方案在`DCGM`里完全找不到业务`Pod`标签（全归到了宿主机守护进程头上），有的方案在早期配置下会把一张`700W`显卡的功耗按`7`个切片重复累加出`4900W`的荒谬大盘，还有的通过`DRA ResourceClaim`分配的加速卡因绕过了传统`Device Plugin`注册路径而彻底丢失业务归属；
- **扁平节点列表无法直观定位跨机叶脊网络瓶颈**：当一个`64`卡作业出现集合通信降速告警时，传统`Grafana`表格只列出一串孤立的主机名与网卡号，运维工程师无法一眼看清“究竟是哪两台机器跨了顶层脊交换机（`Spine`），还是同一台叶交换机（`Leaf`）下的某几个下行端口同时爆发了`PFC`暂停帧与光衰告警”。

因此，平台可观测性研发必须向下吃透**五类资源分配形态的指标归因机理**，向上融合智算`CMDB`线缆台账构建**物理叶脊交换机拓扑与作业关联诊断大盘**。

## 五类切卡与DRA动态资源监控归因深度剖析

不同虚拟化与资源编排路线在`NVML / DCGM`驱动层暴露的可见性边界存在本质差异，平台侧必须按形态实施差异化采集与聚合口径：

| 资源分配形态 | `DCGM`能否直出`Pod`算力与显存 | 底层监控归因边界与核心盲区 | 生产平台标准归因落地策略 |
| :---: | :---: | :--- | :--- |
| **`Time-Slicing`**<br/>（时间片轮转） | 显存按进程可分，核心剖析共享 | 多个`Pod`共享同一物理`GPU UUID`；开启`virtual_gpus`时单卡利用率按多`Pod`复制或按进程采样，直接`sum()`易超过`100%` | 节点大盘按`UUID`使用`max by (hostname, UUID)`聚合整卡水位；`Pod`显存结合进程级`FB_USED`核算 |
| **`CUDA MPS`**<br/>（多进程空间并发） | **否（止步`MPS Server`）** | 所有客户端合并至单一`nvidia-cuda-mps-server`共享硬件上下文，驱动层无法剥离单容器`SM / Tensor`占比 | 整卡吞吐看`DCGM`物理卡指标；单容器显存配额与存活状态由控制面结合`MPS`环境变量与容器探针补齐 |
| **`NVIDIA MIG`**<br/>（芯片级物理拆卡） | **是（`GI/CI`直达`Pod`）** | 显存与`DCP`（`SM/Tensor/DRAM`）天然按`GPU_I_ID`隔离；但温度、功耗、时钟、`PCIe`属整卡物理共享 | 升级`DCGM Exporter 4.10+`启用原生整卡指标去重，实例级指标按`(UUID, GPU_I_ID)`精确映射`Pod` |
| **`CNCF HAMi`**<br/>（用户态驱动劫持） | `DCGM`仅见整卡，`HAMi`自带容器指标 | `HAMi`不依赖`MIG`，通过`LD_PRELOAD`在容器内拦截`libcuda.so`独立记账显存与算力时间片 | 并行抓取`HAMi`调度器与节点插件暴露的`vgpu_device_memory_limit_in_bytes`与容器真实显存使用量 |
| **`Kubernetes DRA`**<br/>（动态资源分配） | **是（需开启`DRA`富化）** | `DRA`通过`ResourceClaim`与`ResourceSlice`管理设备，不再走旧版`Device Plugin`计数接口 | 在`DCGM Exporter 4.10+`显式启用`enrichment.dra: true`，直连`APIServer`解析`ResourceSlice v1`归因 |

### CUDA MPS为何止步MPS Server守护进程

在同租户高并发小模型推理池中启用`CUDA MPS`后，不少运维人员会发现`DCGM`指标里的`pod`标签要么为空，要么统一指向`mps-control-daemon`。其根源深植于现代`Volta+ MPS`的硬件上下文合并架构：

![Pre-Volta与现代Volta+架构下CUDA MPS多进程并发执行原理：多个客户端进程虽然拥有独立虚拟地址空间并直投硬件WorkQueues，但在NVML驱动层统一归属单一MPS Server共享硬件上下文](<../../../../800-基础架构/800-GPU虚拟化/200-GPU Share/assets/5000-GPU Share 常见技术方案/image-2.webp>)

如上图所示，尽管`Volta+`及后续架构为每个业务客户端建立了隔离的`GPU`虚拟地址空间并允许直投硬件工作队列（`WorkQueues`），但在内核驱动与`NVML`管理平面眼中，**整张显卡上的硬件计算上下文始终由宿主机侧唯一的`nvidia-cuda-mps-server`进程代持**。硬件性能计数器（`PMU`）在统计`SM`活跃周期与`DRAM`带宽时，不会按客户端工作队列拆分标签，因此遥测归因在物理机理上必然**止步于`MPS Server`进程边界**。

在工程落地中，针对`MPS`节点池应遵循两条准则：一是禁止对`MPS`切片容器强算单`Pod`的`Tensor Core`利用率，统一以物理卡粒度的聚合`SM / Tensor`饱和度作为副本组扩缩容辅助参考；二是通过容器级`CUDA_MPS_PINNED_DEVICE_MEM_LIMIT`配额账本核算各副本显存预算。

### NVIDIA MIG的GI/CI直达归因与整卡级指标去重

与软件合并上下文的`MPS`相反，`NVIDIA MIG`在硅片物理层将`SM`簇、`L2 Cache`切片、交叉开关与`HBM`控制器硬切割为独立的`GPU Instance (GI)`与`Compute Instance (CI)`：

![NVIDIA MIG全链路芯片级物理隔离架构：每个MIG实例拥有独立硬件计算核心与显存控制器，支撑DCP剖析指标按GI/CI实例直达业务Pod](<../../../../800-基础架构/800-GPU虚拟化/200-GPU Share/assets/5000-GPU Share 常见技术方案/image-1.webp>)

得益于芯片级物理分区，硬件性能计数器能够按`GI / CI`槽位独立统计计算与访存活跃周期，使得`DCGM_FI_DEV_FB_USED_BYTES`、`DCGM_FI_PROF_GR_ENGINE_UTIL_RATIO`、`DCGM_FI_PROF_TENSOR_UTIL_RATIO`及`DCGM_FI_PROF_DRAM_UTIL_RATIO`等核心指标全部携带`GPU_I_PROFILE`、`GPU_I_ID`、`GPU_CI_ID`及对应业务`pod`标签直达单个容器。

但同一块电路板上的**供电模块、散热器、主时钟发生器以及`PCIe / NVLink`总线接口依然由整张物理卡共享**。早期监控组件曾把整卡功耗（如`600W`）复制附加到每一个`MIG`子实例序列上，导致`sum(DCGM_FI_DEV_BOARD_POWER_WATTS)`按子卡数量成倍虚高。自`DCGM Exporter 4.9+ / 4.10+`起，采集器原生落地了**整卡级指标去重机制**：功耗、温度、时钟、`PCIe`与`NVLink`等物理卡级指标每张物理卡仅输出唯一一条不带`GPU_I_ID`与子`Pod`标签的时间序列，从源头保证了机柜总功耗与切片级算力剖析各自准确无误。

### Kubernetes DRA动态资源分配的ResourceSlice归因

当集群在[`Kubernetes`](https://kubernetes.io/) `v1.32+ / v1.35`生产环境中引入原生**`DRA`（`Dynamic Resource Allocation`）**搭配[`k8s-dra-driver-gpu`](https://github.com/NVIDIA/k8s-dra-driver-gpu)实现跨设备拓扑对齐或单`Pod`多容器零重复扣减共卡时，设备分配状态统一记录在集群`resource.k8s.io/v1`组下的`ResourceClaim`与`ResourceSlice`对象中。

为此，`DCGM Exporter 4.10+`内置了原生`DRA`数据源解析器：开启`enrichment.dra: true`与`sources.dra.mode: kubernetes`后，导出器自动监听本节点关联的`ResourceSlice`与活跃`ResourceClaim`映射关系，在暴露的`GPU`或`MIG`指标上自动注入`dra_claim_name`、`dra_claim_namespace`、`dra_driver_name`、`dra_pool_name`、`dra_device_name`（以及`MIG`模式下的`dra_mig_profile`与`dra_mig_device_uuid`）标签，实现动态资源分配模式下零断链的精确计量与排障定位。

## 平台物理叶脊交换机拓扑与作业诊断大盘研发

打通了单卡与切片归因后，面向基础设施`SRE`的平台可观测模块（大仓`apps/backend/internal/service/observability`）还需将孤立的节点指标拼回机房真实的**物理网络空间坐标**。

在千卡同轨胖树（`Rail-Optimized Fat-Tree`）网络中，数十台高密无损交换机分列叶层（`Leaf`）与脊层（`Spine`）承载全群跨机集合通信流量：

![面向大规模AI参数计算网的高密无损交换机实物：前面板密集排布64个高速OSFP光模块端口，需在平台大盘中将交换机物理端口与下联GPU轨道及在途训练作业实时映射关联](<../../100-一、引言：AI演进脉络与千卡基础设施全景/200- 1.2 千卡智算基础设施全局蓝图/assets/千卡智算中心硬件资源谱系全景：异构算力节点、四网隔离、分级存储与高密液冷机房/image-4.webp>)

围绕“如何在`10`秒内定界跨机通信劣化究竟出在计算卡、本机光模块还是共享叶脊交换机”的问题，业界主要有两类大盘建设方式：
- **纯通用`Grafana`静态面板**：仅按主机名或队列维度聚合折线图，零开发成本，但缺失实时`Job -> Pod -> GPU/NIC -> 交换机下行端口`动态拓扑连线，遇到跨机拥塞需手工翻查布线表；
- **控制面拓扑融合交互大盘（平台自研`observability`视图）**：在平台后端将**智算`CMDB`五级物理线缆矩阵**（含`LLDP / ibnetdiscover`实测对账结果）、**[`Volcano`](https://github.com/volcano-sh/volcano) `HyperNode`性能域树**、**活跃分布式作业`Pod`落位快照**与**[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)实时五维遥测流**四路数据在内存按`15`秒窗口咬合组装，向前端渲染可交互的叶脊物理拓扑画布。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 480, "nodeSpacing": 18, "rankSpacing": 42, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph SpineLayer ["<span style='white-space:nowrap'><b>顶层脊交换机组（Spine Group · 跨 SU 流量汇聚）</b></span>"]
        direction LR
        SP1["<b>Spine-R0-01</b><br/>上行总吞吐 · ECN 标记率"] --- SP2["<b>Spine-R0-02</b><br/>上行总吞吐 · 丢包计数"]
    end

    subgraph LeafLayer ["<span style='white-space:nowrap'><b>同轨叶交换机层（Leaf Switch · 对应 Volcano HyperNode 域）</b></span>"]
        direction LR
        LF1["<b>Leaf-SU1-Rail0</b><br/>Port 1~16 光衰正常<br/>Port 7 PFC 暂停帧激增!"] --- LF2["<b>Leaf-SU2-Rail0</b><br/>Port 1~16 全绿无拥塞"]
    end

    subgraph NodeLayer ["<span style='white-space:nowrap'><b>计算节点轨道与在途作业染色视图（按 job_id 一键高亮路径）</b></span>"]
        direction LR
        N1["<b>gpu-node-07 (GPU0 / mlx5_0)</b><br/>承载 pretrain-70b Rank-0<br/>Rx 光功率 -9.4 dBm 告警!"]
        N2["<b>gpu-node-08 (GPU0 / mlx5_0)</b><br/>承载 pretrain-70b Rank-8<br/>Tensor 利用率被动跌至 9%"]
        N3["<b>gpu-node-21 (GPU0 / mlx5_0)</b><br/>承载 pretrain-70b Rank-16<br/>跨 Spine 等待同步屏障"]
    end

    SP1 & SP2 <==> LF1 & LF2
    LF1 <==>|"Port 7 劣化连线标红"| N1
    LF1 <==> N2
    LF2 <==> N3

    classDef ok fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef warn fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef err fill:#FEF2F2,stroke:#DC2626,stroke-width:2px,color:#991B1B;
    class SP1,SP2,LF2 ok;
    class N2,N3 warn;
    class LF1,N1 err;
```

借助上图所示的**“按作业染色（`Job-Overlay Coloring`）”**交互能力，当`SRE`在控制台选中某个步进掉速的训练任务`pretrain-70b`时，画布自动置灰无关节点，仅高亮该作业占用的全部机器、八轨网卡及其所跨的`Leaf`与`Spine`交换机路径——一眼即可识破“全群`64`张卡`Tensor`利用率跌至`9%`并非集体故障，而是`gpu-node-07`上行至`Leaf-SU1-Rail0 Port 7`的光纤接收光功率跌至`-9.4 dBm`并持续吐出`PFC`暂停帧所致”。

## Ubuntu 26.04归因与拓扑实现

### 开启DRA归因与异构分卡不重不漏查询

在已启用`Kubernetes DRA`与`MIG`混合池的`Ubuntu 26.04 LTS`集群中，更新`DCGM Exporter 4.10+`的`config.yaml`以同时激活`Kubernetes Pod`与`DRA ResourceSlice`双路元数据富化（注意需在`ClusterRole`中授予`resourceslices`与`resourceclaims`的`get/list/watch`只读权限）：

```yaml
# /etc/dcgm-exporter/config.yaml —— 同时激活 PodResources 与 DRA ResourceSlice v1 归因
version: 2
enrichment:
  kubernetes: true
  pod_uid: true
  dra: true
sources:
  kubernetes:
    kubelet_socket: /var/lib/kubelet/pod-resources/kubelet.sock
  dra:
    mode: kubernetes
```

在`Ubuntu 26.04 LTS`运维终端，通过`VictoriaMetrics`的`MetricsQL`接口分别执行**物理整卡不重复汇总**、**`MIG / DRA`实例级精准归因**与**`HAMi`软切卡容器显存核验**：

```bash
# 1. 查询全集群真实 GPU 实时总功耗（kW）：4.10+ 已对 MIG 整卡指标自动去重，按 (hostname, UUID) 兜底防多副本重复
curl -sG "http://vmselect.monitoring.svc:8481/select/0/prometheus/api/v1/query" \
  --data-urlencode 'query=sum(max by (hostname, UUID) (DCGM_FI_DEV_BOARD_POWER_WATTS)) / 1000' | jq .

# 2. 查询通过 DRA ResourceClaim 分配的各业务命名空间实时平均 Tensor 核心活跃率
curl -sG "http://vmselect.monitoring.svc:8481/select/0/prometheus/api/v1/query" \
  --data-urlencode 'query=avg by (dra_claim_namespace, dra_claim_name) (DCGM_FI_PROF_TENSOR_UTIL_RATIO{dra_claim_name!=""})' | jq .

# 3. 查询 HAMi 软切卡共享池中各业务 Pod 真实显存占用占其申请配额的饱和比例
curl -sG "http://vmselect.monitoring.svc:8481/select/0/prometheus/api/v1/query" \
  --data-urlencode 'query=sum by (podnamespace, podname) (vGPUMemoryUsage) / clamp_min(sum by (podnamespace, podname) (vgpu_device_memory_limit_in_bytes), 1)' | jq .
```

### 控制面物理叶脊拓扑与作业遥测融合参考实现

下面给出大仓`apps/backend/internal/service/observability/topology_overlay.go`中（基于`Go 1.27+`），将`CMDB`交换机端口连线、作业`Pod`节点落位与实时光衰、`PFC`暂停帧及`Tensor`利用率合并为前端拓扑图的**核心参考代码**：

```go
// apps/backend/internal/service/observability/topology_overlay.go —— 叶脊物理拓扑与作业遥测关联参考实现
package observability

type SwitchLinkEdge struct {
	HostName       string  `json:"hostName"`
	HCADevice      string  `json:"hcaDevice"`      // 如 mlx5_0 (对应 Rail 0)
	LeafSwitch     string  `json:"leafSwitch"`     // CMDB 对账确认的上联叶交换机
	SwitchPort     string  `json:"switchPort"`     // 如 Ethernet1/7
	SpineGroup     string  `json:"spineGroup"`     // 所属 SU 上联脊交换机组
	JobID          string  `json:"jobId,omitempty"`
	TensorUtil     float64 `json:"tensorUtil"`     // 对应同轨 GPU Tensor 核心活跃度 (0~1)
	RxPowerDBm     float64 `json:"rxPowerDbm"`     // 光模块最低通道接收光功率 (dBm)
	PFCPauseRate   float64 `json:"pfcPauseRate"`   // 近 1 分钟每秒 PFC 暂停帧增速
	HealthSeverity string  `json:"healthSeverity"` // healthy | degraded | critical
}

type NodeRailTelemetry struct {
	TensorUtil   float64
	RxPowerDBm   float64
	PFCPauseRate float64
}

// BuildJobTopologyOverlay 将 CMDB 物理连线、活跃作业落位表与实时遥测快照合成为染色拓扑边集合
func BuildJobTopologyOverlay(
	cables []SwitchLinkEdge,
	hostToJob map[string]string,
	telemetry map[string]NodeRailTelemetry, // key: hostName + "/" + hcaDevice
	filterJobID string,
) []SwitchLinkEdge {
	out := make([]SwitchLinkEdge, 0, len(cables))
	for _, edge := range cables {
		jobID := hostToJob[edge.HostName]
		if filterJobID != "" && jobID != filterJobID {
			continue // 按作业染色过滤时仅保留目标分布式作业跨越的节点与交换机链路
		}
		edge.JobID = jobID
		if m, ok := telemetry[edge.HostName+"/"+edge.HCADevice]; ok {
			edge.TensorUtil = m.TensorUtil
			edge.RxPowerDBm = m.RxPowerDBm
			edge.PFCPauseRate = m.PFCPauseRate
		}
		edge.HealthSeverity = evaluateLinkSeverity(edge.RxPowerDBm, edge.PFCPauseRate)
		out = append(out, edge)
	}
	return out
}

func evaluateLinkSeverity(rxDBm, pfcRate float64) string {
	if (rxDBm != 0 && rxDBm < -9.0) || pfcRate > 500 {
		return "critical" // 严重光衰或持续 PFC 风暴，画布标红并置顶提示排障
	}
	if (rxDBm != 0 && rxDBm < -7.0) || pfcRate > 50 {
		return "degraded"
	}
	return "healthy"
}
```

## 总结

在多形态池化切卡与百机胖树组网并存的生产智算中心，可观测性平台的工程含金量集中体现在“精准归因”与“空间拓扑还原”两方面：

1. **严格按虚拟化物理边界对齐指标口径**：明确`CUDA MPS`因共享硬件上下文在`DCGM`层必然止步于`MPS Server`，依托`DCGM Exporter 4.10+`落实`NVIDIA MIG`整卡级功耗温度去重与`GI/CI`实例直达归因，并通过`HAMi`专项指标与`DRA ResourceSlice v1`富化补齐异构分卡全貌。
2. **用物理叶脊拓扑染色替代扁平机器列表**：在平台控制面实时咬合`CMDB`线缆矩阵、`Volcano HyperNode`拓扑与五维遥测流，支持按单个分布式作业一键高亮所跨节点、网卡轨道与叶脊交换机端口，将跨机通信瓶颈定界耗时从数十分钟压缩至秒级。

## 参考资料

- [NVIDIA DCGM Exporter: MIG Deduplication & Kubernetes DRA Enrichment](https://github.com/NVIDIA/dcgm-exporter)
- [NVIDIA DRA Driver for GPUs (`k8s-dra-driver-gpu`)](https://github.com/NVIDIA/k8s-dra-driver-gpu)
- [NVIDIA Multi-Instance GPU (MIG) User Guide: Monitoring & Telemetry](https://docs.nvidia.com/datacenter/tesla/mig-user-guide/index.html)
- [NVIDIA CUDA Multi-Process Service (MPS) Documentation](https://docs.nvidia.com/deploy/mps/index.html)
- [CNCF HAMi: Heterogeneous AI Computing Virtualization Monitoring](https://github.com/Project-HAMi/HAMi)
- [Kubernetes Dynamic Resource Allocation (DRA) Official Documentation](https://kubernetes.io/docs/concepts/scheduling-eviction/dynamic-resource-allocation/)
