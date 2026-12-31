---
title: "DCGM Exporter：NVIDIA GPU监控指标与可观测性实践"
url: "https://johng.cn/ai/gpu-dcgm-exporter"
markdown_url: "https://johng.cn/ai/gpu-dcgm-exporter.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 可观测性"
published: "2026-07-17"
updated: "2026-12-18"
description: "GPU集群监控指标口径混杂且版本演进快，如何全面掌握最新采集体系？基于DCGM Exporter 4.10与DCGM 4.8，系统梳理全量默认与可选SI标准指标、标签与MIG去重规则、部署及Prometheus告警实践。"
keywords: ["DCGM Exporter", "NVIDIA", "DCGM", "GPU监控", "可观测性", "Prometheus", "Grafana", "Kubernetes", "Helm", "MIG", "DRA", "NVLink", "PCIe", "XID错误", "ECC错误", "行重映射", "YAML v2配置", "GPU Operator", "AI算力", "性能监控"]
---

# DCGM Exporter：NVIDIA GPU监控指标与可观测性实践

## 基本简介

[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter)是`NVIDIA`官方维护的`GPU`遥测采集组件，基于[`NVIDIA DCGM`](https://github.com/NVIDIA/DCGM)（`Data Center GPU Manager`）采集`NVIDIA GPU`、`MIG`、`NVSwitch`、`NVLink`与`Grace CPU`等底层运行指标，并以[`Prometheus`](https://github.com/prometheus/prometheus)文本格式对外暴露。它既可由[`NVIDIA GPU Operator`](https://github.com/NVIDIA/gpu-operator)统一托管，也能通过`Helm`、容器或宿主机系统服务独立部署在`Kubernetes`、裸金属与`HPC`集群中。

当前上游最新稳定版本为`DCGM Exporter 4.10.0`（内置配套`DCGM 4.8.0`与`NVIDIA Distroless CC`运行时基础镜像）。与早期版本相比，`4.9.0`与`4.10.0`全面完成了默认指标的国际单位制（`SI`）命名标准化（`Hz`、`J`、`bytes`、`0~1`比例、`bytes/s`）、定稿`YAML v2`配置模型、引入独立健康探针监听端口、支持`MIG`整卡级指标去重与`Kubernetes DRA`归因。

> **适用范围说明**：`DCGM Exporter`仅适用于`NVIDIA`品牌的`GPU`硬件（数据中心级`Kepler`及以上架构提供完整支持，消费级与工作站级`Maxwell`及以上架构支持部分基础指标）。若集群采用`AMD`、`Intel`、`昇腾`、`寒武纪`等非`NVIDIA`加速卡，需使用对应厂商提供的监控方案。此外，`DCGM Exporter`负责持续被动采集监控指标；若需主动硬件验伤与压测，可配合[DCGM Diagnostics](https://johng.cn/ai/gpu-dcgm-diagnostics)使用。

## 主要特点

- **全量指标覆盖与`SI`标准化**：上游[`etc/default-counters.csv`](https://github.com/NVIDIA/dcgm-exporter/blob/main/etc/default-counters.csv)内置`136`项指标定义（默认启用`27`项，其余`109`项按需开启），覆盖时钟、温控、功耗降频、显存与`BAR1`、`PCIe`/`NVLink`/`Fabric`、`ECC`/行重映射、`DCP`深度剖析及`DCGM_EXP_*`派生高阶指标，全面采用`Prometheus`推荐的`SI`基本单位。
- **低开销共享采集与请求合并**：依托`DCGM`字段订阅（`Field Watch`）机制，开销远低于周期性调用`nvidia-smi`；内置超`128`字段自动分批读取与抓取请求合并（`max_concurrent_scrapes: 16`），防止高并发抓取拖垮节点。
- **云原生与多维度归因**：原生支持`Kubernetes Pod`/`UID`/`Pod Labels`、`DRA`（`ResourceSlice v1`）、时分共享虚拟`GPU`、容器运行时及`HPC`作业（如`Slurm`）映射；`4.9.0+`对`MIG`节点执行整卡级指标去重，避免跨实例汇总翻倍。
- **动态容错与配置治理**：支持自动监测`GPU`数量与`MIG`拓扑变更并热重建订阅、配置修改热重载、`YAML v2`差异化采集周期，并提供无需启动`DCGM`的离线校验命令（`config validate`/`show`/`explain`与`catalog list`/`show`）。
- **精简镜像与生产安全加固**：全面转向`Distroless`精简镜像（停发`Ubuntu`镜像），支持`TLS`/`mTLS`与`Basic Auth`认证、`NetworkPolicy`隔离，并在`4.10.0`中将健康探针拆至独立明文端口（`/healthz`与`/readyz`）。

## 基本架构

`DCGM Exporter 4.10.0`的整体采集与暴露架构如下：

```mermaid
flowchart LR
    HW["NVIDIA 硬件层<br/>GPU / MIG / NVSwitch / Grace CPU"] --> DRV["NVIDIA Driver & NVML"]
    DRV --> HE["DCGM Host Engine 4.8+<br/>(嵌入式 或 独立 nv-hostengine)"]
    HE --> EXP["DCGM Exporter 4.10<br/>采集 / 拓扑热重建 / 请求合并<br/>K8s & DRA & HPC 标签归因"]
    EXP -->|"Scrape :9400 /metrics<br/>(可选 TLS / Basic Auth)"| PROM["Prometheus /<br/>ServiceMonitor"]
    PROM --> GRAF["Grafana 看板 &<br/>Alertmanager"]
    EXP -->|"Probes :9401<br/>(/healthz, /readyz)"| KUBE["Kubelet 探针"]
```

- **主机引擎模式**：默认在进程内启动嵌入式`DCGM`主机引擎；若节点上已有多个工具共享`DCGM`，可通过`sources.dcgm.hostengine`（或`-r`）连接独立`nv-hostengine`（支持`tcp://`、`unix://`、`vsock://`及`IPv6`格式`[::1]:5555`），此时双方`DCGM`版本应保持配套。
- **双端口解耦**：`/metrics`端口（默认`:9400`）仅提供指标抓取，旧`/health`端点已在`4.10.0`移除；`Kubelet`探针通过`YAML v2`中的`server.listen_health`（`Helm`默认`:9401`）访问`/healthz`（启动与存活）和`/readyz`（就绪，预热未完成或`DCGM`断连时返回`503`），与指标端口的`TLS`/`Basic Auth`配置互不干扰。

## 监控指标

`DCGM Exporter`采集哪些指标由采集配置决定。默认配置文件位于上游仓库[`etc/default-counters.csv`](https://github.com/NVIDIA/dcgm-exporter/blob/main/etc/default-counters.csv)，也可通过自定义`CSV`或`YAML v2`的`metrics[].fields`内联列表调整。原`dcp-metrics-included.csv`与`1.x-compatibility-metrics.csv`已在`4.9.0`标记废弃，新建配置统一基于`default-counters.csv`。

### 通用标签说明与`exported_pod`

为避免在每项指标中重复列举通用标签，本节统一说明`DCGM Exporter 4.10.0`附加在指标上的公共标签体系：

| 标签类别 | 常见标签名 | 生成条件与使用说明 |
|---|---|---|
| **物理`GPU`基础标签** | `gpu`、`UUID`、`pci_bus_id`、`device`、`modelName`、`hostname` | 默认输出（`hostname`自`4.8.3`起由`Hostname`改为小写，`-n`可关闭）。`UUID`适合跨重启追踪物理卡，`pci_bus_id`便于与宿主机硬件插槽对应。 |
| **`MIG`实例标签** | `GPU_I_PROFILE`、`GPU_I_ID`、`GPU_CI_ID` | 仅在`MIG`实例/计算实例粒度指标上出现。**自`4.9.0`起，功耗、温度、时钟、整卡利用率、`PCIe`/`NVLink`等物理卡级指标每卡仅上报一次，不再附带`MIG`标签与单个`MIG`实例的`Pod`标签**，彻底避免汇总翻倍。 |
| **其他实体标签** | `nvlink`、`nvswitch`、`gpu_uuid`、`model_name`、`cpu`、`cpu_serial`、`cpucore` | 启用`NVLink`链路、`NVSwitch`（`-s`）或`Grace CPU`（`-p`）采集时按实体组自动附加。 |
| **静态`CSV`元数据** | `DCGM_FI_SYSTEM_DRIVER_VERSION`等 | 默认启用的驱动版本标签（旧名`DCGM_FI_DRIVER_VERSION`）；其他`label`类型字段启用后也会作为公共标签附加。 |
| **`Kubernetes`基础标签** | `pod`、`namespace`、`container`、`pod_uid`、`vgpu` | 开启`enrichment.kubernetes`（支持`false`/`auto`/`true`）时输出`pod`/`namespace`/`container`；开启`pod_uid`或`virtual_gpus`时追加对应标签。 |
| **`Pod`自定义标签** | 清洗后的原始键名（冲突时转为`pod_label_<键>`） | 开启`sources.kubernetes.pod_labels.enabled`时**必须配置非空`RE2`白名单`allow`**（如`["^app$"]`，全量导出写`[".*"]`）。仅在与内置保留标签（如`hostname`、`hpc_job`）冲突时添加`pod_label_`前缀；多个键清洗后重名时追加`_conflictN`。 |
| **`Kubernetes DRA`** | `dra_claim_name`、`dra_claim_namespace`、`dra_driver_name`、`dra_pool_name`、`dra_device_name`、`dra_mig_profile`、`dra_mig_device_uuid` | 适配[`k8s-dra-driver-gpu`](https://github.com/NVIDIA/k8s-dra-driver-gpu)的`ResourceSlice v1`，需同时启用`enrichment.dra: true`与`sources.dra.mode: kubernetes`。 |
| **`HPC`作业标签** | `hpc_job` | 开启`enrichment.hpc_jobs`并配置映射目录后输出；自动忽略空行与`Slurm epilog`写入的`0`，且拒绝软硬链接文件。 |

**`Kubernetes`标签与`exported_pod`重命名规则**：`DCGM Exporter`输出的原始`pod`标签代表实际占用该`GPU`的业务`Pod`。如果`Prometheus`抓取目标本身也带有`pod`标签，且采用默认的`honor_labels: false`，`Prometheus`会保留目标侧的`pod`（即采集器`Pod`），并将原始业务`pod`重命名为`exported_pod`：

```prometheus
DCGM_FI_DEV_GPU_UTIL_RATIO{gpu="0",pod="dcgm-exporter-xyz",exported_pod="training-job-abc"} 0.85
```

`namespace`与`container`同名冲突时同理会变为`exported_namespace`与`exported_container`。无同名冲突或设置`honor_labels: true`时则保留原名，查询前应以实际落库标签为准（详见[`Prometheus scrape_config`文档](https://prometheus.io/docs/prometheus/latest/configuration/configuration/#scrape_config)）。

### 指标概览

下表完整打平列出`DCGM Exporter 4.10.0`官方`etc/default-counters.csv`中的全部`136`项指标（默认采集`27`项，可选`109`项，其中`NVLink`逐通道吞吐`L0`~`L17`合并展示为`1`行以保持表格紧凑）：

| 指标名称（`4.10.0`标准名） | 类型 | 单位/值 | 状态 | 核心含义 |
|---|:---:|:---:|:---:|---|
| `DCGM_FI_DEV_SM_CLOCK_HERTZ` | `gauge` | `Hz` | 默认 | `SM`流处理器时钟频率 |
| `DCGM_FI_DEV_MEMORY_CLOCK_HERTZ` | `gauge` | `Hz` | 默认 | 显存时钟频率 |
| `DCGM_FI_DEV_VIDEO_CLOCK_HERTZ` | `gauge` | `Hz` | 可选 | 视频编解码引擎时钟频率 |
| `DCGM_FI_DEV_SM_APP_CLOCK_HERTZ` | `gauge` | `Hz` | 可选 | `SM`应用目标时钟频率 |
| `DCGM_FI_DEV_MEMORY_APP_CLOCK_HERTZ` | `gauge` | `Hz` | 可选 | 显存应用目标时钟频率 |
| `DCGM_FI_DEV_SM_MAX_CLOCK_HERTZ` | `gauge` | `Hz` | 可选 | `SM`最大支持时钟频率 |
| `DCGM_FI_DEV_MEMORY_MAX_CLOCK_HERTZ` | `gauge` | `Hz` | 可选 | 显存最大支持时钟频率 |
| `DCGM_FI_DEV_VIDEO_MAX_CLOCK_HERTZ` | `gauge` | `Hz` | 可选 | 视频引擎最大支持时钟频率 |
| `DCGM_FI_DEV_MEMORY_TEMP_CELSIUS` | `gauge` | `C` | 默认 | 显存温度 |
| `DCGM_FI_DEV_GPU_TEMP_CELSIUS` | `gauge` | `C` | 默认 | `GPU`核心温度 |
| `DCGM_FI_DEV_GPU_TEMP_MARGIN_CELSIUS` | `gauge` | `C` | 可选 | 距最近降频温度阈值的余量 |
| `DCGM_FI_DEV_GPU_MAX_OP_TEMP_CELSIUS` | `gauge` | `C` | 可选 | `GPU`最大工作温度阈值 |
| `DCGM_FI_DEV_MEMORY_MAX_OP_TEMP_CELSIUS` | `gauge` | `C` | 可选 | 显存最大工作温度阈值 |
| `DCGM_FI_DEV_GPU_TEMP_SLOWDOWN_CELSIUS` | `gauge` | `C` | 可选 | `GPU`触发降频的温度阈值 |
| `DCGM_FI_DEV_GPU_TEMP_SHUTDOWN_CELSIUS` | `gauge` | `C` | 可选 | `GPU`触发关机保护的温度阈值 |
| `DCGM_FI_DEV_BOARD_POWER_WATTS` | `gauge` | `W` | 默认 | 板卡实时功耗 |
| `DCGM_FI_DEV_GPU_ENERGY_JOULES_TOTAL` | `counter` | `J` | 默认 | 驱动重载以来累计能耗 |
| `DCGM_FI_DEV_BOARD_POWER_LIMIT_REQUESTED_WATTS` | `gauge` | `W` | 可选 | 配置请求的板卡功耗上限 |
| `DCGM_FI_DEV_BOARD_POWER_LIMIT_ENFORCED_WATTS` | `gauge` | `W` | 可选 | 驱动当前实际生效的功耗上限 |
| `DCGM_FI_DEV_GPU_PSTATE` | `gauge` | `0`~`15` | 可选 | `GPU`性能状态（`0`最高，`15`最低） |
| `DCGM_FI_DEV_FAN_SPEED_RATIO` | `gauge` | `0`~`1` | 可选 | 风扇转速占最大转速的比例 |
| `DCGM_FI_DEV_GPU_POWER_THROTTLE_SECONDS_TOTAL` | `counter` | `s` | 可选 | 因功耗策略低于应用频率的累计时长 |
| `DCGM_FI_DEV_GPU_THERMAL_THROTTLE_SECONDS_TOTAL` | `counter` | `s` | 可选 | 因温控策略低于应用频率的累计时长 |
| `DCGM_FI_DEV_GPU_SYNC_BOOST_THROTTLE_SECONDS_TOTAL` | `counter` | `s` | 可选 | 因`Sync Boost`策略降频累计时长 |
| `DCGM_FI_DEV_GPU_LIMIT_THROTTLE_SECONDS_TOTAL` | `counter` | `s` | 可选 | 因板卡限制降频累计时长 |
| `DCGM_FI_DEV_GPU_LOW_UTIL_THROTTLE_SECONDS_TOTAL` | `counter` | `s` | 可选 | 因低利用率降频累计时长 |
| `DCGM_FI_DEV_GPU_RELIABILITY_THROTTLE_SECONDS_TOTAL` | `counter` | `s` | 可选 | 因可靠性保护降频累计时长 |
| `DCGM_FI_DEV_GPU_APP_THROTTLE_SECONDS_TOTAL` | `counter` | `s` | 可选 | 所有限制导致的低于应用频率总时长 |
| `DCGM_FI_DEV_GPU_BASE_THROTTLE_SECONDS_TOTAL` | `counter` | `s` | 可选 | 低于基础频率的累计降频总时长 |
| `DCGM_FI_DEV_GPU_UTIL_RATIO` | `gauge` | `0`~`1` | 默认 | `GPU`核心利用率比例 |
| `DCGM_FI_DEV_MEMORY_UTIL_RATIO` | `gauge` | `0`~`1` | 默认 | 显存控制器读写利用率比例 |
| `DCGM_FI_DEV_ENC_UTIL_RATIO` | `gauge` | `0`~`1` | 默认 | `NVENC`编码器利用率比例 |
| `DCGM_FI_DEV_DEC_UTIL_RATIO` | `gauge` | `0`~`1` | 默认 | `NVDEC`解码器利用率比例 |
| `DCGM_FI_DEV_FB_CAPACITY_BYTES` | `gauge` | `bytes` | 默认 | 帧缓冲显存总容量（`4.9.0`新增默认） |
| `DCGM_FI_DEV_FB_FREE_BYTES` | `gauge` | `bytes` | 默认 | 空闲帧缓冲显存 |
| `DCGM_FI_DEV_FB_USED_BYTES` | `gauge` | `bytes` | 默认 | 已使用帧缓冲显存 |
| `DCGM_FI_DEV_FB_RESERVED_BYTES` | `gauge` | `bytes` | 默认 | 驱动与硬件保留显存 |
| `DCGM_FI_DEV_BAR1_CAPACITY_BYTES` | `gauge` | `bytes` | 可选 | `BAR1`显存映射总容量 |
| `DCGM_FI_DEV_BAR1_USED_BYTES` | `gauge` | `bytes` | 可选 | 已使用`BAR1`显存映射空间 |
| `DCGM_FI_DEV_BAR1_FREE_BYTES` | `gauge` | `bytes` | 可选 | 空闲`BAR1`显存映射空间 |
| `DCGM_FI_DEV_PCIE_REPLAY_TOTAL` | `counter` | 计数 | 默认 | `PCIe`数据链路层重传次数 |
| `DCGM_FI_DEV_PCIE_LINK_GEN` | `gauge` | 代际 | 可选 | 当前`PCIe`协商代际（如`4`/`5`） |
| `DCGM_FI_DEV_PCIE_LINK_WIDTH` | `gauge` | 通道数 | 可选 | 当前`PCIe`协商通道宽度（如`16`） |
| `DCGM_FI_DEV_PCIE_CORRECTABLE_ERROR_TOTAL` | `counter` | 计数 | 可选 | 可纠正`PCIe`错误总数 |
| `DCGM_FI_DEV_C2C_MAX_BANDWIDTH_BYTES_PER_SECOND` | `gauge` | `bytes/s` | 可选 | `NVLink-C2C`最大互联带宽 |
| `DCGM_FI_DEV_NVLINK_THROUGHPUT_BYTES_PER_SECOND` | `gauge` | `bytes/s` | 默认 | `NVLink`全部通道聚合吞吐速率 |
| `DCGM_FI_DEV_NVLINK_THROUGHPUT_L0~L17_BYTES_PER_SECOND` | `gauge` | `bytes/s` | 可选 | `NVLink`单通道`L0`~`L17`吞吐速率（共`18`项） |
| `DCGM_FI_DEV_NVLINK_PPCNT_RECOVERY_LAST_GAP_SECONDS` | `gauge` | `s` | 可选 | 最近两次`NVLink PRM`恢复的间隔时间 |
| `DCGM_FI_DEV_NVLINK_CRC_FLIT_ERROR_TOTAL` | `counter` | 计数 | 可选 | `Pre-Hopper`：`NVLink`流控`CRC`错误总数 |
| `DCGM_FI_DEV_NVLINK_CRC_DATA_ERROR_TOTAL` | `counter` | 计数 | 可选 | `Pre-Hopper`：`NVLink`数据`CRC`错误总数 |
| `DCGM_FI_DEV_NVLINK_REPLAY_ERROR_TOTAL` | `counter` | 计数 | 可选 | `Pre-Hopper`：`NVLink`重放错误总数 |
| `DCGM_FI_DEV_NVLINK_RECOVERY_ERROR_TOTAL` | `counter` | 计数 | 可选 | `Pre-Hopper`：`NVLink`恢复错误总数 |
| `DCGM_FI_DEV_NVLINK_CRC_ERROR_TOTAL` | `counter` | 计数 | 可选 | `Hopper`：`NVLink`数据链路`CRC`错误总数 |
| `DCGM_FI_DEV_NVLINK_RECOVERY_TOTAL` | `counter` | 计数 | 可选 | `Hopper`：`NVLink`数据链路恢复错误总数 |
| `DCGM_FI_DEV_NVLINK_REPLAY_TOTAL` | `counter` | 计数 | 可选 | `Hopper`：`NVLink`数据链路重放错误总数 |
| `DCGM_FI_DEV_NVLINK_RECOVERY_SUCCESSFUL_TOTAL` | `counter` | 计数 | 可选 | `Blackwell+`：`NVLink`恢复成功事件总数 |
| `DCGM_FI_DEV_NVLINK_RECOVERY_FAILED_TOTAL` | `counter` | 计数 | 可选 | `Blackwell+`：`NVLink`恢复失败事件总数 |
| `DCGM_FI_DEV_NVLINK_RECOVERY_EVENT_TOTAL` | `counter` | 计数 | 可选 | `Blackwell+`：`NVLink`恢复事件总数 |
| `DCGM_FI_DEV_FABRIC_HEALTH_SUMMARY` | `gauge` | 状态码 | 可选 | `GPU Fabric`整体健康摘要状态 |
| `DCGM_FI_DEV_FABRIC_MANAGER_STATUS` | `gauge` | 状态码 | 可选 | `Fabric Manager`服务运行状态 |
| `DCGM_FI_DEV_ROW_REMAP_UNCORRECTABLE_TOTAL` | `counter` | 计数 | 默认 | 不可纠正错误触发的行重映射数量 |
| `DCGM_FI_DEV_ROW_REMAP_CORRECTABLE_TOTAL` | `counter` | 计数 | 默认 | 可纠正错误触发的行重映射数量 |
| `DCGM_FI_DEV_ROW_REMAP_FAILED` | `gauge` | `0`/`1` | 默认 | 显存行重映射是否失败 |
| `DCGM_FI_DEV_ECC_SBE_VOL_TOTAL` | `counter` | 计数 | 可选 | 单比特易失`ECC`错误总数 |
| `DCGM_FI_DEV_ECC_DBE_VOL_TOTAL` | `counter` | 计数 | 可选 | 双比特易失`ECC`错误总数 |
| `DCGM_FI_DEV_ECC_SBE_AGG_TOTAL` | `counter` | 计数 | 可选 | 单比特持久`ECC`错误总数 |
| `DCGM_FI_DEV_ECC_DBE_AGG_TOTAL` | `counter` | 计数 | 可选 | 双比特持久`ECC`错误总数 |
| `DCGM_FI_DEV_PAGE_RETIRED_SBE_TOTAL` | `counter` | 计数 | 可选 | 单比特错误导致的退役页总数 |
| `DCGM_FI_DEV_PAGE_RETIRED_DBE_TOTAL` | `counter` | 计数 | 可选 | 双比特错误导致的退役页总数 |
| `DCGM_FI_DEV_PAGE_RETIRED_PENDING` | `gauge` | `0`/`1` | 可选 | 是否存在待退役显存页（`1`为待退役） |
| `DCGM_FI_DEV_XID_ERROR` | `gauge` | 错误码 | 默认 | 最近一次捕获的`XID`错误编号 |
| `DCGM_EXP_XID_ERRORS_COUNT` | `gauge` | 计数 | 可选 | 统计窗口内各`XID`采样观测次数 |
| `DCGM_EXP_XID_ERRORS_TOTAL` | `counter` | 计数 | 可选 | 内存维护的累计非零`XID`错误总数 |
| `DCGM_EXP_CLOCK_EVENTS_COUNT` | `gauge` | 计数 | 可选 | 统计窗口内各时钟降频事件观测次数 |
| `DCGM_EXP_CLOCK_EVENTS_TOTAL` | `counter` | 计数 | 可选 | 内存维护的时钟降频上升沿累计次数 |
| `DCGM_EXP_GPU_HEALTH_STATUS` | `gauge` | `0`/`10`/`20` | 可选 | 分`GPU`子系统的`DCGM`健康状态 |
| `DCGM_EXP_SYSTEM_HEALTH_STATUS` | `gauge` | `0`/`10`/`20` | 可选 | 主机级`DCGM`健康状态（当前为`IMEX`） |
| `DCGM_EXP_P2P_STATUS` | `gauge` | 状态码 | 可选 | `GPU`间`NVLink P2P`对端链路状态 |
| `DCGM_EXP_FIELD_POLICY_ENABLED` | `gauge` | `0`/`1` | 可选 | `DCGM`字段策略是否启用 |
| `DCGM_EXP_FIELD_POLICY_CURRENT_VALUE` | `gauge` | 字段值 | 可选 | `DCGM`字段策略记录的当前值 |
| `DCGM_EXP_FIELD_POLICY_THRESHOLD` | `gauge` | 阈值 | 可选 | `DCGM`字段策略配置的阈值 |
| `DCGM_EXP_FIELD_POLICY_VIOLATION_COUNT` | `gauge` | 计数 | 可选 | `DCGM`字段策略记录的违规次数 |
| `DCGM_EXP_FIELD_POLICY_LAST_TRIGGER_TIMESTAMP_SECONDS` | `gauge` | `Unix`秒 | 可选 | 字段策略最近一次违规的`Unix`时间戳 |
| `DCGM_FI_PROF_GR_ENGINE_UTIL_RATIO` | `gauge` | `0`~`1` | 默认 | 图形/通用计算引擎活跃比例 |
| `DCGM_FI_PROF_TENSOR_UTIL_RATIO` | `gauge` | `0`~`1` | 默认 | `Tensor/HMMA`矩阵管线活跃比例 |
| `DCGM_FI_PROF_DRAM_UTIL_RATIO` | `gauge` | `0`~`1` | 默认 | 显存接口数据传输活跃比例 |
| `DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND` | `gauge` | `bytes/s` | 默认 | `PCIe`发送带宽速率（`4.10.0`改名） |
| `DCGM_FI_PROF_PCIE_RX_BYTES_PER_SECOND` | `gauge` | `bytes/s` | 默认 | `PCIe`接收带宽速率（`4.10.0`改名） |
| `DCGM_FI_PROF_SM_UTIL_RATIO` | `gauge` | `0`~`1` | 可选 | `SM`至少分配`1`个`Warp`的活跃比例 |
| `DCGM_FI_PROF_SM_OCCUPANCY_RATIO` | `gauge` | `0`~`1` | 可选 | `SM`驻留`Warp`占用比例 |
| `DCGM_FI_PROF_FP64_UTIL_RATIO` | `gauge` | `0`~`1` | 可选 | `FP64`双精度计算管线活跃比例 |
| `DCGM_FI_PROF_FP32_UTIL_RATIO` | `gauge` | `0`~`1` | 可选 | `FP32`单精度计算管线活跃比例 |
| `DCGM_FI_PROF_FP16_UTIL_RATIO` | `gauge` | `0`~`1` | 可选 | `FP16`半精度计算管线活跃比例 |
| `DCGM_FI_PROF_NVLINK_TX_BYTES_PER_SECOND` | `gauge` | `bytes/s` | 可选 | `NVLink`发送带宽速率（`4.10.0`改名） |
| `DCGM_FI_PROF_NVLINK_RX_BYTES_PER_SECOND` | `gauge` | `bytes/s` | 可选 | `NVLink`接收带宽速率（`4.10.0`改名） |
| `DCGM_FI_PROF_SM_CYCLES_ELAPSED_TOTAL` | `counter` | 周期数 | 可选 | `SM`累计流逝周期总数 |
| `DCGM_FI_PROF_SM_CYCLES_ACTIVE_TOTAL` | `counter` | 周期数 | 可选 | `SM`存在活跃`Warp`的累计周期数 |
| `DCGM_FI_PROF_MMA_CYCLES_ACTIVE_TOTAL` | `counter` | 周期数 | 可选 | `MMA`张量核心活跃周期总数 |
| `DCGM_FI_PROF_DMMA_CYCLES_ACTIVE_TOTAL` | `counter` | 周期数 | 可选 | `DMMA`（`FP64`张量）活跃周期总数 |
| `DCGM_FI_PROF_HMMA_CYCLES_ACTIVE_TOTAL` | `counter` | 周期数 | 可选 | `HMMA`（半精度张量）活跃周期总数 |
| `DCGM_FI_PROF_IMMA_CYCLES_ACTIVE_TOTAL` | `counter` | 周期数 | 可选 | `IMMA`（整型张量）活跃周期总数 |
| `DCGM_FI_PROF_DFMA_CYCLES_ACTIVE_TOTAL` | `counter` | 周期数 | 可选 | `DFMA`双精度乘加活跃周期总数 |
| `DCGM_FI_PROF_INT_CYCLES_ACTIVE_TOTAL` | `counter` | 周期数 | 可选 | 整型计算管线活跃周期总数 |
| `DCGM_FI_PROF_FP64_CYCLES_ACTIVE_TOTAL` | `counter` | 周期数 | 可选 | `FP64`管线活跃周期总数 |
| `DCGM_FI_PROF_FP32_CYCLES_ACTIVE_TOTAL` | `counter` | 周期数 | 可选 | `FP32`管线活跃周期总数 |
| `DCGM_FI_PROF_FP16_CYCLES_ACTIVE_TOTAL` | `counter` | 周期数 | 可选 | `FP16`管线活跃周期总数 |
| `DCGM_FI_PROF_PCIE_TX_BYTES_TOTAL` | `counter` | `bytes` | 可选 | `PCIe`累计发送字节总数 |
| `DCGM_FI_PROF_PCIE_RX_BYTES_TOTAL` | `counter` | `bytes` | 可选 | `PCIe`累计接收字节总数 |
| `DCGM_FI_DEV_VGPU_LICENSE_STATUS` | `gauge` | 状态码 | 默认 | `vGPU`授权许可状态 |
| `DCGM_FI_DEV_VGPU_FB_USED_BYTES` | `gauge` | `bytes` | 可选 | `vGPU`已使用帧缓冲显存 |
| `DCGM_FI_SYSTEM_DRIVER_VERSION` | `label` | 字符串 | 默认 | 静态标签：`NVIDIA`驱动版本 |
| `DCGM_FI_SYSTEM_NVML_VERSION` | `label` | 字符串 | 可选 | 静态标签：`NVML`版本 |
| `DCGM_FI_DEV_GPU_BRAND` | `label` | 字符串 | 可选 | 静态标签：`GPU`产品品牌 |
| `DCGM_FI_DEV_BOARD_SERIAL` | `label` | 字符串 | 可选 | 静态标签：板卡物理序列号 |
| `DCGM_FI_DEV_INFOROM_OEM_VERSION` | `label` | 字符串 | 可选 | 静态标签：`OEM InfoROM`版本 |
| `DCGM_FI_DEV_INFOROM_ECC_VERSION` | `label` | 字符串 | 可选 | 静态标签：`ECC InfoROM`版本 |
| `DCGM_FI_DEV_INFOROM_POWER_VERSION` | `label` | 字符串 | 可选 | 静态标签：电源管理`InfoROM`版本 |
| `DCGM_FI_DEV_INFOROM_IMAGE_VERSION` | `label` | 字符串 | 可选 | 静态标签：`InfoROM`镜像版本 |
| `DCGM_FI_DEV_VBIOS_VERSION` | `label` | 字符串 | 可选 | 静态标签：`GPU VBIOS`版本 |

### 原始内容示例

下面展示`DCGM Exporter 4.10.0`在`Kubernetes`节点（`GPU 0`已切分`MIG`，`GPU 1`整卡运行训练`Pod`）上抓取到的典型`/metrics`片段。注意观察`SI`单位、小写`hostname`、`DCGM_FI_SYSTEM_DRIVER_VERSION`标签，以及`GPU 0`的整卡级指标（如功耗、时钟、`PCIe`）仅输出一条物理卡序列，而显存与`Tensor`利用率按`MIG`实例分别输出：

```prometheus
# HELP DCGM_FI_DEV_SM_CLOCK_HERTZ SM clock frequency in hertz.
# TYPE DCGM_FI_DEV_SM_CLOCK_HERTZ gauge
DCGM_FI_DEV_SM_CLOCK_HERTZ{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",UUID="GPU-1f027ee8-6e1e-2b8c-0108-3d370e5f0418",device="nvidia0",gpu="0",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",pci_bus_id="00000000:18:00.0"} 1.98e+09
DCGM_FI_DEV_SM_CLOCK_HERTZ{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",UUID="GPU-9e5b8fec-61bf-5124-a0a9-079af1b65cc6",container="trainer",device="nvidia1",gpu="1",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",namespace="ai-training",pci_bus_id="00000000:2a:00.0",pod="llm-pretrain-worker-0"} 1.83e+09

# HELP DCGM_FI_DEV_BOARD_POWER_WATTS Power draw (in W).
# TYPE DCGM_FI_DEV_BOARD_POWER_WATTS gauge
DCGM_FI_DEV_BOARD_POWER_WATTS{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",UUID="GPU-1f027ee8-6e1e-2b8c-0108-3d370e5f0418",device="nvidia0",gpu="0",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",pci_bus_id="00000000:18:00.0"} 214.62
DCGM_FI_DEV_BOARD_POWER_WATTS{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",UUID="GPU-9e5b8fec-61bf-5124-a0a9-079af1b65cc6",container="trainer",device="nvidia1",gpu="1",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",namespace="ai-training",pci_bus_id="00000000:2a:00.0",pod="llm-pretrain-worker-0"} 612.45

# HELP DCGM_FI_DEV_FB_CAPACITY_BYTES Total framebuffer capacity in bytes.
# TYPE DCGM_FI_DEV_FB_CAPACITY_BYTES gauge
DCGM_FI_DEV_FB_CAPACITY_BYTES{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",GPU_I_ID="3",GPU_I_PROFILE="2g.20gb",UUID="GPU-1f027ee8-6e1e-2b8c-0108-3d370e5f0418",container="infer",device="nvidia0",gpu="0",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",namespace="ai-serving",pci_bus_id="00000000:18:00.0",pod="vllm-canary-0"} 2.1005074432e+10
DCGM_FI_DEV_FB_CAPACITY_BYTES{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",UUID="GPU-9e5b8fec-61bf-5124-a0a9-079af1b65cc6",container="trainer",device="nvidia1",gpu="1",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",namespace="ai-training",pci_bus_id="00000000:2a:00.0",pod="llm-pretrain-worker-0"} 8.547991552e+10

# HELP DCGM_FI_DEV_FB_USED_BYTES Used framebuffer memory in bytes.
# TYPE DCGM_FI_DEV_FB_USED_BYTES gauge
DCGM_FI_DEV_FB_USED_BYTES{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",GPU_I_ID="3",GPU_I_PROFILE="2g.20gb",UUID="GPU-1f027ee8-6e1e-2b8c-0108-3d370e5f0418",container="infer",device="nvidia0",gpu="0",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",namespace="ai-serving",pci_bus_id="00000000:18:00.0",pod="vllm-canary-0"} 1.6894656512e+10
DCGM_FI_DEV_FB_USED_BYTES{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",UUID="GPU-9e5b8fec-61bf-5124-a0a9-079af1b65cc6",container="trainer",device="nvidia1",gpu="1",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",namespace="ai-training",pci_bus_id="00000000:2a:00.0",pod="llm-pretrain-worker-0"} 7.21420288e+10

# HELP DCGM_FI_PROF_TENSOR_UTIL_RATIO Ratio of cycles the tensor (HMMA) pipe is active.
# TYPE DCGM_FI_PROF_TENSOR_UTIL_RATIO gauge
DCGM_FI_PROF_TENSOR_UTIL_RATIO{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",GPU_I_ID="3",GPU_I_PROFILE="2g.20gb",UUID="GPU-1f027ee8-6e1e-2b8c-0108-3d370e5f0418",container="infer",device="nvidia0",gpu="0",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",namespace="ai-serving",pci_bus_id="00000000:18:00.0",pod="vllm-canary-0"} 0.34
DCGM_FI_PROF_TENSOR_UTIL_RATIO{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",UUID="GPU-9e5b8fec-61bf-5124-a0a9-079af1b65cc6",container="trainer",device="nvidia1",gpu="1",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",namespace="ai-training",pci_bus_id="00000000:2a:00.0",pod="llm-pretrain-worker-0"} 0.71

# HELP DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND The rate of data transmitted over the PCIe bus - including both protocol headers and data payloads - in bytes per second.
# TYPE DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND gauge
DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",UUID="GPU-1f027ee8-6e1e-2b8c-0108-3d370e5f0418",device="nvidia0",gpu="0",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",pci_bus_id="00000000:18:00.0"} 1.48291e+07
DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND{DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05",UUID="GPU-9e5b8fec-61bf-5124-a0a9-079af1b65cc6",container="trainer",device="nvidia1",gpu="1",hostname="gpu-node-01",modelName="NVIDIA H100 80GB HBM3",namespace="ai-training",pci_bus_id="00000000:2a:00.0",pod="llm-pretrain-worker-0"} 8.419264e+08
```

## 指标详情

本节按功能域逐一详细说明`DCGM Exporter 4.10.0`中的全部`136`项指标，同时列出`4.8.4`及更早版本的旧指标名称与量纲变化，帮助升级迁移与故障定位。所有指标的公共基础标签已在前文「通用标签说明」中给出，下文仅针对有专属标签或特殊作用域的指标单独标注。

### 时钟频率指标

时钟类指标全部为**物理`GPU`级**指标（`MIG`模式下每张物理卡仅上报一次），自`4.9.0`起单位统一由`MHz`改为`Hz`（数值为旧版的`10^6`倍）。

| 指标名称（含旧版对照） | 类型与状态 | 详细说明与监控要点 |
|---|:---:|---|
| `DCGM_FI_DEV_SM_CLOCK_HERTZ`<br/>旧：`DCGM_FI_DEV_SM_CLOCK` | `gauge`<br/>默认 | 当前`SM`流处理器实时频率（`Hz`）。满载训练时若大幅低于应用频率或持续抖动，应结合温度、功耗与降频指标排查节流。 |
| `DCGM_FI_DEV_MEMORY_CLOCK_HERTZ`<br/>旧：`DCGM_FI_DEV_MEM_CLOCK` | `gauge`<br/>默认 | 当前显存实时频率（`Hz`）。显存降频会直接拖慢`Attention`与`AllReduce`吞吐。 |
| `DCGM_FI_DEV_VIDEO_CLOCK_HERTZ`<br/>旧：`DCGM_FI_DEV_VIDEO_CLOCK` | `gauge`<br/>可选 | 视频编解码器（`NVENC`/`NVDEC`）实时频率（`Hz`），适用于多模态视频转码与推理场景。 |
| `DCGM_FI_DEV_SM_APP_CLOCK_HERTZ`<br/>旧：`DCGM_FI_DEV_APP_SM_CLOCK` | `gauge`<br/>可选 | 通过`nvidia-smi -ac`配置的`SM`应用目标频率（`Hz`），用于核对集群锁频策略是否一致。 |
| `DCGM_FI_DEV_MEMORY_APP_CLOCK_HERTZ`<br/>旧：`DCGM_FI_DEV_APP_MEM_CLOCK` | `gauge`<br/>可选 | 配置的显存应用目标频率（`Hz`）。 |
| `DCGM_FI_DEV_SM_MAX_CLOCK_HERTZ`<br/>旧：`DCGM_FI_DEV_MAX_SM_CLOCK` | `gauge`<br/>可选 | 硬件支持的`SM`最高加速频率（`Hz`），可作为计算频率达标率的分母。 |
| `DCGM_FI_DEV_MEMORY_MAX_CLOCK_HERTZ`<br/>旧：`DCGM_FI_DEV_MAX_MEM_CLOCK` | `gauge`<br/>可选 | 硬件支持的显存最高频率（`Hz`）。 |
| `DCGM_FI_DEV_VIDEO_MAX_CLOCK_HERTZ`<br/>旧：`DCGM_FI_DEV_MAX_VIDEO_CLOCK` | `gauge`<br/>可选 | 硬件支持的视频引擎最高频率（`Hz`）。 |

```prometheus
# HELP DCGM_FI_DEV_SM_CLOCK_HERTZ SM clock frequency in hertz.
# TYPE DCGM_FI_DEV_SM_CLOCK_HERTZ gauge
DCGM_FI_DEV_SM_CLOCK_HERTZ{gpu="0",UUID="GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",pci_bus_id="00000000:65:00.0",device="nvidia0",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05"} 1.98e+09
```

### 温度监控指标

温度类指标均为**物理`GPU`级**`gauge`，单位为摄氏度（`C`）。除核心与显存实时温度外，`4.9.0+`在`default-counters.csv`中补齐了温度余量与降频/关机阈值指标，便于在不硬编码卡型阈值的前提下编写通用温控告警。

| 指标名称（含旧版对照） | 类型与状态 | 详细说明与监控要点 |
|---|:---:|---|
| `DCGM_FI_DEV_GPU_TEMP_CELSIUS`<br/>旧：`DCGM_FI_DEV_GPU_TEMP` | `gauge`<br/>默认 | `GPU`核心当前温度（`C`）。数据中心显卡持续超过`80°C`~`85°C`需排查机房风道、液冷流量或散热膏老化。 |
| `DCGM_FI_DEV_MEMORY_TEMP_CELSIUS`<br/>旧：`DCGM_FI_DEV_MEMORY_TEMP` | `gauge`<br/>默认 | `HBM`/显存颗粒当前温度（`C`）。大模型长上下文推理等高带宽负载中，显存往往先于核心触达温控红线。 |
| `DCGM_FI_DEV_GPU_TEMP_MARGIN_CELSIUS` | `gauge`<br/>可选 | 距离最近`GPU`降频温度阈值的剩余余量（`C`）。该值趋近`0`时即意味着即将发生过温降频，适合跨型号统一告警。 |
| `DCGM_FI_DEV_GPU_MAX_OP_TEMP_CELSIUS` | `gauge`<br/>可选 | `GPU`核心允许的最大工作温度阈值（`C`）。 |
| `DCGM_FI_DEV_MEMORY_MAX_OP_TEMP_CELSIUS` | `gauge`<br/>可选 | 显存允许的最大工作温度阈值（`C`）。 |
| `DCGM_FI_DEV_GPU_TEMP_SLOWDOWN_CELSIUS` | `gauge`<br/>可选 | 触发硬件温控降频的临界温度阈值（`C`）。 |
| `DCGM_FI_DEV_GPU_TEMP_SHUTDOWN_CELSIUS` | `gauge`<br/>可选 | 触发硬件紧急热关机保护的温度阈值（`C`）。 |

```prometheus
# HELP DCGM_FI_DEV_GPU_TEMP_CELSIUS GPU temperature (in C).
# TYPE DCGM_FI_DEV_GPU_TEMP_CELSIUS gauge
DCGM_FI_DEV_GPU_TEMP_CELSIUS{gpu="0",UUID="GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",pci_bus_id="00000000:65:00.0",device="nvidia0",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05"} 64
```

### 功耗、能耗与降频指标

功耗与降频类指标为**物理`GPU`级**指标。自`4.9.0`起，累计能耗单位由`mJ`改为`J`（焦耳），风扇转速由`%`改为`0~1`比例，各项降频违规时长由纳秒（`ns`）统一改为秒（`s`），大幅简化了`PromQL`换算。

| 指标名称（含旧版对照） | 类型与状态 | 详细说明与监控要点 |
|---|:---:|---|
| `DCGM_FI_DEV_BOARD_POWER_WATTS`<br/>旧：`DCGM_FI_DEV_POWER_USAGE` | `gauge`<br/>默认 | 整卡实时功耗（`W`）。结合利用率可识别“高`GPU_UTIL`但低功耗”的算子空等或通信阻塞。 |
| `DCGM_FI_DEV_GPU_ENERGY_JOULES_TOTAL`<br/>旧：`DCGM_FI_DEV_TOTAL_ENERGY_CONSUMPTION` | `counter`<br/>默认 | 自驱动上次重载以来的累计能耗（`J`，旧版为`mJ`）。用`increase(...[1h]) / 3600000`即可直接折算为千瓦时（`kWh`）。 |
| `DCGM_FI_DEV_BOARD_POWER_LIMIT_REQUESTED_WATTS`<br/>旧：`DCGM_FI_DEV_POWER_MGMT_LIMIT` | `gauge`<br/>可选 | 管理员配置请求的板卡功耗上限（`W`）。 |
| `DCGM_FI_DEV_BOARD_POWER_LIMIT_ENFORCED_WATTS`<br/>旧：`DCGM_FI_DEV_ENFORCED_POWER_LIMIT` | `gauge`<br/>可选 | 综合机箱供电、散热等所有限制器后，驱动当前实际强制生效的功耗上限（`W`）。若低于请求上限，说明节点存在外部供电或热控限功率。 |
| `DCGM_FI_DEV_GPU_PSTATE` | `gauge`<br/>可选 | 当前性能状态`P-State`（`0`为最高性能态，`15`为最低节能态）。作业运行期间长期停留在非`P0`态需排查驱动或功耗设置。 |
| `DCGM_FI_DEV_FAN_SPEED_RATIO`<br/>旧：`DCGM_FI_DEV_FAN_SPEED` | `gauge`<br/>可选 | 主动散热风扇当前转速占最大转速的比例（`0~1`）；被动风冷数据中心卡通常无此传感器。 |
| `DCGM_FI_DEV_GPU_POWER_THROTTLE_SECONDS_TOTAL`<br/>旧：`DCGM_FI_DEV_POWER_VIOLATION` | `counter`<br/>可选 | 因功耗上限策略导致时钟低于应用频率的累计时长（`s`）。 |
| `DCGM_FI_DEV_GPU_THERMAL_THROTTLE_SECONDS_TOTAL`<br/>旧：`DCGM_FI_DEV_THERMAL_VIOLATION` | `counter`<br/>可选 | 因过温策略导致时钟低于应用频率的累计时长（`s`）；持续增长是最直接的散热故障证据。 |
| `DCGM_FI_DEV_GPU_SYNC_BOOST_THROTTLE_SECONDS_TOTAL`<br/>旧：`DCGM_FI_DEV_SYNC_BOOST_VIOLATION` | `counter`<br/>可选 | 因多卡同步加速（`Sync Boost`）策略导致的降频累计时长（`s`）。 |
| `DCGM_FI_DEV_GPU_LIMIT_THROTTLE_SECONDS_TOTAL`<br/>旧：`DCGM_FI_DEV_BOARD_LIMIT_VIOLATION` | `counter`<br/>可选 | 因板卡级硬件限幅导致的降频累计时长（`s`）。 |
| `DCGM_FI_DEV_GPU_LOW_UTIL_THROTTLE_SECONDS_TOTAL`<br/>旧：`DCGM_FI_DEV_LOW_UTIL_VIOLATION` | `counter`<br/>可选 | 因负载过低自动进入低频状态的累计时长（`s`）。 |
| `DCGM_FI_DEV_GPU_RELIABILITY_THROTTLE_SECONDS_TOTAL`<br/>旧：`DCGM_FI_DEV_RELIABILITY_VIOLATION` | `counter`<br/>可选 | 因电压/温度可靠性保护策略导致的降频累计时长（`s`）。 |
| `DCGM_FI_DEV_GPU_APP_THROTTLE_SECONDS_TOTAL`<br/>旧：`DCGM_FI_DEV_TOTAL_APP_CLOCKS_VIOLATION` | `counter`<br/>可选 | 所有限制因素合并导致的低于应用目标频率累计总时长（`s`）。 |
| `DCGM_FI_DEV_GPU_BASE_THROTTLE_SECONDS_TOTAL`<br/>旧：`DCGM_FI_DEV_TOTAL_BASE_CLOCKS_VIOLATION` | `counter`<br/>可选 | 低于显卡基础频率（`Base Clock`）的累计降频总时长（`s`），出现增长通常意味着严重散热或供电异常。 |

```prometheus
# HELP DCGM_FI_DEV_BOARD_POWER_WATTS Power draw (in W).
# TYPE DCGM_FI_DEV_BOARD_POWER_WATTS gauge
DCGM_FI_DEV_BOARD_POWER_WATTS{gpu="0",UUID="GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",pci_bus_id="00000000:65:00.0",device="nvidia0",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05"} 582.34
```

### 利用率指标

基础利用率指标共`4`项且全部默认采集，自`4.9.0`起单位统一从百分比（`0`~`100`）改为比例（`0.0`~`1.0`）。其底层采样窗口随`GPU`产品型号变化，属于**粗粒度时间占比**：只要采样瞬间有任意`CUDA Kernel`在运行即计为活跃，因此无法区分单核空转与满载算力，深度性能评估建议结合后文`DCP`剖析指标。

| 指标名称（含旧版对照） | 类型与状态 | 详细说明与监控要点 |
|---|:---:|---|
| `DCGM_FI_DEV_GPU_UTIL_RATIO`<br/>旧：`DCGM_FI_DEV_GPU_UTIL` | `gauge`<br/>默认 | 采样周期内至少有一个`CUDA Kernel`处于执行状态的时间比例（`0~1`）。开启`Kubernetes`虚拟`GPU`/时分共享按进程归因时，单`Pod`内多进程求和值可能超过`1.0`。 |
| `DCGM_FI_DEV_MEMORY_UTIL_RATIO`<br/>旧：`DCGM_FI_DEV_MEM_COPY_UTIL` | `gauge`<br/>默认 | 采样周期内显存控制器处于读写活动状态的时间比例（`0~1`）。注意该指标衡量的是**显存控制器忙碌度**，而非已分配显存容量占比。 |
| `DCGM_FI_DEV_ENC_UTIL_RATIO`<br/>旧：`DCGM_FI_DEV_ENC_UTIL` | `gauge`<br/>默认 | 硬件视频编码器（`NVENC`）利用率比例（`0~1`）。 |
| `DCGM_FI_DEV_DEC_UTIL_RATIO`<br/>旧：`DCGM_FI_DEV_DEC_UTIL` | `gauge`<br/>默认 | 硬件视频解码器（`NVDEC`）利用率比例（`0~1`）。 |

```prometheus
# HELP DCGM_FI_DEV_GPU_UTIL_RATIO GPU utilization as a ratio.
# TYPE DCGM_FI_DEV_GPU_UTIL_RATIO gauge
DCGM_FI_DEV_GPU_UTIL_RATIO{gpu="0",UUID="GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",pci_bus_id="00000000:65:00.0",device="nvidia0",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05"} 0.91
```

### 显存与`BAR1`指标

显存指标支持物理`GPU`与`MIG`实例粒度（开启`MIG`时按各自实例配额分别上报），自`4.9.0`起单位全部从`MiB`改为`bytes`，并且**默认新增采集`DCGM_FI_DEV_FB_CAPACITY_BYTES`**，无需再通过`FREE + USED + RESERVED`手动拼接总容量。

| 指标名称（含旧版对照） | 类型与状态 | 详细说明与监控要点 |
|---|:---:|---|
| `DCGM_FI_DEV_FB_CAPACITY_BYTES`<br/>旧可选：`DCGM_FI_DEV_FB_TOTAL` | `gauge`<br/>默认 | 帧缓冲显存总容量（`bytes`），`4.9.0`起默认启用，可直接作为显存使用率计算的分母。 |
| `DCGM_FI_DEV_FB_FREE_BYTES`<br/>旧：`DCGM_FI_DEV_FB_FREE` | `gauge`<br/>默认 | 当前可供新任务分配的空闲帧缓冲显存（`bytes`）。 |
| `DCGM_FI_DEV_FB_USED_BYTES`<br/>旧：`DCGM_FI_DEV_FB_USED` | `gauge`<br/>默认 | 当前已被进程或框架显存池（如`PyTorch Caching Allocator`）占用的显存（`bytes`）。在虚拟`GPU`/时分共享场景下支持按`Pod`进程求和归因。 |
| `DCGM_FI_DEV_FB_RESERVED_BYTES`<br/>旧：`DCGM_FI_DEV_FB_RESERVED` | `gauge`<br/>默认 | 驱动、`ECC`元数据与固件保留的显存大小（`bytes`）。 |
| `DCGM_FI_DEV_BAR1_CAPACITY_BYTES`<br/>旧：`DCGM_FI_DEV_BAR1_TOTAL` | `gauge`<br/>可选 | `PCIe BAR1`地址空间总映射容量（`bytes`），用于主机`CPU`或`GPUDirect RDMA`直接映射访问显存。 |
| `DCGM_FI_DEV_BAR1_USED_BYTES`<br/>旧：`DCGM_FI_DEV_BAR1_USED` | `gauge`<br/>可选 | 当前已使用的`BAR1`映射空间（`bytes`）。若`RDMA`场景下`BAR1`耗尽，会导致`GPUDirect`通信建链失败。 |
| `DCGM_FI_DEV_BAR1_FREE_BYTES`<br/>旧：`DCGM_FI_DEV_BAR1_FREE` | `gauge`<br/>可选 | 当前空闲的`BAR1`映射空间（`bytes`）。 |

```prometheus
# HELP DCGM_FI_DEV_FB_USED_BYTES Used framebuffer memory in bytes.
# TYPE DCGM_FI_DEV_FB_USED_BYTES gauge
DCGM_FI_DEV_FB_USED_BYTES{gpu="0",UUID="GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",pci_bus_id="00000000:65:00.0",device="nvidia0",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05"} 7.21420288e+10
```

### `PCIe`与`C2C`互联指标

用于监控`GPU`与宿主机`CPU`/主板之间的`PCIe`链路健康度、协商规格，以及`Grace Hopper`/`Grace Blackwell`平台上芯片间高速互联（`NVLink-C2C`）带宽上限。

| 指标名称（含旧版对照） | 类型与状态 | 详细说明与监控要点 |
|---|:---:|---|
| `DCGM_FI_DEV_PCIE_REPLAY_TOTAL`<br/>旧：`DCGM_FI_DEV_PCIE_REPLAY_COUNTER` | `counter`<br/>默认 | `PCIe`数据链路层因校验失败触发重传的累计次数。偶发少量属正常，持续递增往往指向金手指氧化、`Riser`卡松动或主板信号劣化。 |
| `DCGM_FI_DEV_PCIE_LINK_GEN` | `gauge`<br/>可选 | 当前`PCIe`链路实际协商代际（如`3`/`4`/`5`）。结合满载状态可发现链路降速问题（空闲节能时降代属正常，满载不回升则异常）。 |
| `DCGM_FI_DEV_PCIE_LINK_WIDTH` | `gauge`<br/>可选 | 当前`PCIe`链路实际协商通道宽度（如`16`代表`x16`）。若`x16`插槽协商为`x8`或`x4`，会导致主机到卡的数据加载瓶颈。 |
| `DCGM_FI_DEV_PCIE_CORRECTABLE_ERROR_TOTAL` | `counter`<br/>可选 | `PCIe`链路累计发生的可纠正错误总数，常用于硬件亚健康预警。 |
| `DCGM_FI_DEV_C2C_MAX_BANDWIDTH_BYTES_PER_SECOND`<br/>旧：`DCGM_FI_DEV_C2C_MAX_BANDWIDTH` | `gauge`<br/>可选 | `Grace`平台`NVLink-C2C`互联最大带宽上限（`bytes/s`）。 |

> **已移除旧指标说明**：旧版基于`NVML`的`DCGM_FI_DEV_PCIE_TX_THROUGHPUT`与`DCGM_FI_DEV_PCIE_RX_THROUGHPUT`已自`4.8.4`起从官方配置中移除，自定义文件继续引用将直接报错；实时`PCIe`收发带宽统一使用`DCP`剖析指标`DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND`与`DCGM_FI_PROF_PCIE_RX_BYTES_PER_SECOND`。

```prometheus
# HELP DCGM_FI_DEV_PCIE_REPLAY_TOTAL Total number of PCIe retries.
# TYPE DCGM_FI_DEV_PCIE_REPLAY_TOTAL counter
DCGM_FI_DEV_PCIE_REPLAY_TOTAL{gpu="0",UUID="GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",pci_bus_id="00000000:65:00.0",device="nvidia0",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05"} 0
```

### `NVLink`与`Fabric`指标

多卡高速互联与`NVSwitch`集群健康依赖`NVLink`吞吐、分代际错误计数器与`Fabric`状态指标。注意：**不同`GPU`架构的`NVLink`硬件计数器体系完全不同**，需根据集群卡型选择对应代际的错误计数器。

| 指标名称（含旧版对照） | 类型与状态 | 详细说明与监控要点 |
|---|:---:|---|
| `DCGM_FI_DEV_NVLINK_THROUGHPUT_BYTES_PER_SECOND`<br/>旧：`DCGM_FI_DEV_NVLINK_BANDWIDTH_TOTAL` | `gauge`<br/>默认 | 整卡全部`NVLink`通道的聚合吞吐速率（`bytes/s`，`4.8.3`起类型修正为`gauge`，`4.9.0`起单位由`MB/s`改为`bytes/s`）。 |
| `DCGM_FI_DEV_NVLINK_THROUGHPUT_L0_BYTES_PER_SECOND` ~ `L17`<br/>旧：`DCGM_FI_DEV_NVLINK_BANDWIDTH_L0` ~ `L17` | `gauge`<br/>可选（`18`项） | 编号`L0`至`L17`共`18`条独立`NVLink`通道的实时吞吐速率（`bytes/s`），用于定位单条物理链路流量不均或断链。 |
| `DCGM_FI_DEV_NVLINK_PPCNT_RECOVERY_LAST_GAP_SECONDS`<br/>旧：`DCGM_FI_DEV_NVLINK_PPCNT_RECOVERY_TIME_BETWEEN_LAST_TWO` | `gauge`<br/>可选 | 最近两次`NVLink PRM`恢复事件之间的时间间隔（`s`）；间隔过短表明链路频繁抖动。 |
| `DCGM_FI_DEV_NVLINK_CRC_FLIT_ERROR_TOTAL`<br/>`DCGM_FI_DEV_NVLINK_CRC_DATA_ERROR_TOTAL`<br/>`DCGM_FI_DEV_NVLINK_REPLAY_ERROR_TOTAL`<br/>`DCGM_FI_DEV_NVLINK_RECOVERY_ERROR_TOTAL` | `counter`<br/>可选（`4`项） | **`Pre-Hopper`架构（如`V100`/`A100`/`A800`）专用**：分别统计全部通道的流控`CRC`、数据`CRC`、链路重放及链路恢复错误总数。 |
| `DCGM_FI_DEV_NVLINK_CRC_ERROR_TOTAL`<br/>`DCGM_FI_DEV_NVLINK_RECOVERY_TOTAL`<br/>`DCGM_FI_DEV_NVLINK_REPLAY_TOTAL` | `counter`<br/>可选（`3`项） | **`Hopper`架构（如`H100`/`H800`/`H200`）专用**：分别统计数据链路层`CRC`、恢复与重放错误总数。 |
| `DCGM_FI_DEV_NVLINK_RECOVERY_SUCCESSFUL_TOTAL`<br/>`DCGM_FI_DEV_NVLINK_RECOVERY_FAILED_TOTAL`<br/>`DCGM_FI_DEV_NVLINK_RECOVERY_EVENT_TOTAL` | `counter`<br/>可选（`3`项） | **`Blackwell`及更新架构专用**：分别统计跨全部链路的`NVLink`恢复成功次数、失败次数及总恢复事件次数；失败次数非零需重点告警。 |
| `DCGM_FI_DEV_FABRIC_HEALTH_SUMMARY` | `gauge`<br/>可选 | `GPU Fabric`（多卡/多机`NVSwitch`域）整体健康摘要状态码。 |
| `DCGM_FI_DEV_FABRIC_MANAGER_STATUS` | `gauge`<br/>可选 | 宿主机`nvidia-fabricmanager`服务运行与注册状态码；`NVSwitch`机型该状态异常会导致所有`CUDA`作业初始化失败。 |

```prometheus
# HELP DCGM_FI_DEV_NVLINK_THROUGHPUT_BYTES_PER_SECOND Total NVLink throughput across all lanes in bytes per second.
# TYPE DCGM_FI_DEV_NVLINK_THROUGHPUT_BYTES_PER_SECOND gauge
DCGM_FI_DEV_NVLINK_THROUGHPUT_BYTES_PER_SECOND{gpu="0",UUID="GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",pci_bus_id="00000000:65:00.0",device="nvidia0",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05"} 1.245e+11
```

### `ECC`、页退役与行重映射指标

显存硬件可靠性直接决定长周期训练稳定性。`Ampere`（`A100`）及更新架构采用硬件**行重映射（`Row Remapping`）**替代了早期`V100`等卡型的软件**页面退役（`Page Retirement`）**，两套体系的指标均可在`4.10.0`中按需采集：

| 指标名称（含旧版对照） | 类型与状态 | 详细说明与监控要点 |
|---|:---:|---|
| `DCGM_FI_DEV_ROW_REMAP_UNCORRECTABLE_TOTAL`<br/>旧：`DCGM_FI_DEV_UNCORRECTABLE_REMAPPED_ROWS` | `counter`<br/>默认 | 因不可纠正`ECC`错误而完成硬件行重映射的显存行总数；持续增长说明`HBM`颗粒加速劣化。 |
| `DCGM_FI_DEV_ROW_REMAP_CORRECTABLE_TOTAL`<br/>旧：`DCGM_FI_DEV_CORRECTABLE_REMAPPED_ROWS` | `counter`<br/>默认 | 因可纠正`ECC`错误触发行重映射的显存行总数。 |
| `DCGM_FI_DEV_ROW_REMAP_FAILED`<br/>旧：`DCGM_FI_DEV_ROW_REMAP_FAILURE` | `gauge`<br/>默认 | 行重映射是否失败（`0`正常，`1`失败）。一旦置`1`说明备用行耗尽或`InfoROM`写入失败（对应`Xid 64`），`GPU`丧失自愈能力，须立即隔离报修。 |
| `DCGM_FI_DEV_ECC_SBE_VOL_TOTAL` | `counter`<br/>可选 | 单比特易失`ECC`错误总数（驱动重载/重启清零），硬件已自动纠错，短期激增预示显存亚健康。 |
| `DCGM_FI_DEV_ECC_DBE_VOL_TOTAL` | `counter`<br/>可选 | 双比特易失`ECC`错误总数（硬件无法纠错，可能触发`Xid 48`/`94`/`95`），应配置严重级告警。 |
| `DCGM_FI_DEV_ECC_SBE_AGG_TOTAL` | `counter`<br/>可选 | 单比特持久`ECC`错误总数（记录于`InfoROM`，跨重启累计）。 |
| `DCGM_FI_DEV_ECC_DBE_AGG_TOTAL` | `counter`<br/>可选 | 双比特持久`ECC`错误总数（跨重启累计），用于评估卡生命周期健康度与`RMA`依据。 |
| `DCGM_FI_DEV_PAGE_RETIRED_SBE_TOTAL`<br/>旧：`DCGM_FI_DEV_RETIRED_SBE` | `counter`<br/>可选 | `V100`及早期架构：因单比特错误退役的显存页总数。 |
| `DCGM_FI_DEV_PAGE_RETIRED_DBE_TOTAL`<br/>旧：`DCGM_FI_DEV_RETIRED_DBE` | `counter`<br/>可选 | `V100`及早期架构：因双比特错误退役的显存页总数。 |
| `DCGM_FI_DEV_PAGE_RETIRED_PENDING`<br/>旧：`DCGM_FI_DEV_RETIRED_PENDING` | `gauge`<br/>可选 | `V100`及早期架构：是否存在待重启/重置后生效的待退役页面（`1`为待退役，`0`为无）。 |

```prometheus
# HELP DCGM_FI_DEV_ROW_REMAP_FAILED Whether remapping of rows has failed
# TYPE DCGM_FI_DEV_ROW_REMAP_FAILED gauge
DCGM_FI_DEV_ROW_REMAP_FAILED{gpu="0",UUID="GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",pci_bus_id="00000000:65:00.0",device="nvidia0",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05"} 0
```

### `XID`错误与`Exporter`派生指标

本组包含`1`项默认原生`XID`指标以及全部`12`项由`DCGM Exporter`自身计算聚合的`DCGM_EXP_*`高阶派生指标。相比原生字段，`DCGM_EXP_*`将底层位掩码、滚动窗口事件与多子系统健康检查展开为结构化标签，极大降低了生产告警编写难度（常见`XID`错误分级与自动化屏蔽可参阅[常见NVIDIA GPU Xid错误与处理建议](https://johng.cn/ai/nvidia-gpu-xid-errors)）。

| 指标名称（含旧版对照） | 类型与状态 | 专属标签与详细说明 |
|---|:---:|---|
| `DCGM_FI_DEV_XID_ERROR`<br/>旧：`DCGM_FI_DEV_XID_ERRORS` | `gauge`<br/>默认 | 最近一次捕获的`XID`错误编号（`0`表示无错误）。缺点是短时间内连续报错时后值会覆盖前值。 |
| `DCGM_EXP_XID_ERRORS_COUNT` | `gauge`<br/>可选 | **专属标签**：`xid`、`window_size_in_ms`。<br/>统计配置窗口（默认`5m`）内观测到的各`XID`采样次数（含`xid="0"`），覆盖物理`GPU`、`MIG`实例与计算实例。**防漏报告警优先使用`DCGM_EXP_XID_ERRORS_COUNT{xid!="0"} > 0`**。 |
| `DCGM_EXP_XID_ERRORS_TOTAL` | `counter`<br/>可选 | **专属标签**：`xid`。<br/>内存维护的累计非零`XID`总数，适配`increase()`/`rate()`。注意配置重载、拓扑重建或重启会清零，且首次抓取前已发生的事件不会被`increase()`计入。 |
| `DCGM_EXP_CLOCK_EVENTS_COUNT` | `gauge`<br/>可选 | **专属标签**：`clock_event`、`window_size_in_ms`。<br/>统计窗口内各时钟降频原因（如功耗封顶、过温降频）处于活跃状态的采样次数；始终按物理`GPU`维度上报。 |
| `DCGM_EXP_CLOCK_EVENTS_TOTAL` | `counter`<br/>可选 | **专属标签**：`clock_event`。<br/>时钟降频原因从非活跃转为活跃的上升沿累计次数（内存维护，重载或重启归零）。 |
| `DCGM_EXP_GPU_HEALTH_STATUS` | `gauge`<br/>可选 | **专属标签**：`health_watch`、`health_error_code`、`health_error_severity`、`health_error_category`。<br/>输出`DCGM`健康监控结果：`0`正常（`PASS`）、`10`警告（`WARN`）、`20`故障（`FAIL`）。覆盖`PCIE`/`NVLINK`/`PMU`/`MCU`/`MEM`/`SM`/`INFOROM`/`THERMAL`/`POWER`/`DRIVER`及承载整卡致命`XID`（如`Xid 79`/`119`/`120`）的`ALL`；支持`DCGM_FR_GPU_RECOVERY_IMEX_DOMAIN`错误码。 |
| `DCGM_EXP_SYSTEM_HEALTH_STATUS` | `gauge`<br/>可选 | **专属标签**：`hostname`、`health_watch`、`health_error_code`、`health_error_severity`、`health_error_category`。<br/>主机级健康状态（不带单卡或`Pod`标签），当前监控`IMEX`服务（`health_watch="IMEX"`）。需`DCGM 4.7.1+`支持，`4.10.0`内置`DCGM 4.8.0`可直接使用。 |
| `DCGM_EXP_P2P_STATUS` | `gauge`<br/>可选 | **专属标签**：`peer_gpu`、`link_status`。<br/>汇报节点内本卡与对端`peer_gpu`之间的`NVLink P2P`状态（`OK`、`NotSupported`等）。 |
| `DCGM_EXP_FIELD_POLICY_ENABLED`<br/>`DCGM_EXP_FIELD_POLICY_CURRENT_VALUE`<br/>`DCGM_EXP_FIELD_POLICY_THRESHOLD`<br/>`DCGM_EXP_FIELD_POLICY_VIOLATION_COUNT`<br/>`DCGM_EXP_FIELD_POLICY_LAST_TRIGGER_TIMESTAMP_SECONDS` | `gauge`<br/>可选（`5`项） | **专属标签**：`policy_id`、`field_id`。<br/>`4.9.0`新增，分别暴露`DCGM`字段策略的启用状态、当前记录值、配置阈值、违规次数及最近触发的`Unix`时间戳（秒）。 |

**`DCGM_EXP_GPU_HEALTH_STATUS`与`DCGM_EXP_SYSTEM_HEALTH_STATUS`常见`health_error_code`（`DCGM_FR_*`）说明**：

以`DCGM_FR_`开头的标识（如`DCGM_FR_NVLINK_DOWN`、`DCGM_FR_NVLINK_ERROR_CRITICAL`）并非独立的`Prometheus`指标名，而是`DCGM`健康监控的错误码枚举值，在`DCGM Exporter`中通过上述健康状态指标的`health_error_code`标签暴露（正常时为`DCGM_FR_OK`）。生产排障与告警中最常关注的`DCGM_FR_*`错误码如下表所示：

| `health_error_code`（`DCGM_FR_*`） | 所属`health_watch` | 典型状态值 | 错误含义与处置要点 |
|---|:---:|:---:|---|
| `DCGM_FR_OK` | 全部子系统 | `0`（`PASS`） | 当前子系统健康检查正常，无异常事件。 |
| `DCGM_FR_NVLINK_DOWN` | `NVLINK` | `20`（`FAIL`） | `NVLink`物理链路处于断开或不可用状态，需排查链路对端卡、`SXM`底座或`Fabric Manager`状态并屏蔽故障节点。 |
| `DCGM_FR_NVLINK_ERROR_CRITICAL` | `NVLINK` | `20`（`FAIL`） | 本应恒为`0`的严重`NVLink`错误字段（如重放`Replay`或恢复`Recovery`错误）出现非零值或超阈值，多卡通信存在中断风险。 |
| `DCGM_FR_NVLINK_CRC_ERROR_THRESHOLD` | `NVLINK` | `20`（`FAIL`） | `NVLink CRC`误码速率超过严重阈值，表明高速互联链路物理信号劣化。 |
| `DCGM_FR_NVLINK_ERROR_THRESHOLD` | `NVLINK` | `10`（`WARN`） | `NVLink`一般错误计数超过告警阈值，建议结合逐通道错误计数器持续观察。 |
| `DCGM_FR_NVSWITCH_FATAL_ERROR`<br/>`DCGM_FR_NVSWITCH_NON_FATAL_ERROR` | `NVSWITCH_FATAL`<br/>`NVSWITCH_NONFATAL` | `20`（`FAIL`）<br/>`10`（`WARN`） | `NVSwitch`交换芯片发生致命或非致命错误，需结合`Fabric Manager`的`SXid`日志定位受损交换芯片或端口。 |
| `DCGM_FR_PCI_REPLAY_RATE` | `PCIE` | `10`（`WARN`） | `PCIe`数据链路层重传速率超出阈值，常见于插槽接触不良、`Riser`故障或主板链路劣化。 |
| `DCGM_FR_VOLATILE_DBE_DETECTED` | `MEM` | `20`（`FAIL`） | 检测到不可纠正的双比特易失`ECC`错误，需评估排空作业并重置`GPU`。 |
| `DCGM_FR_ROW_REMAP_FAILURE` | `MEM` | `20`（`FAIL`） | 显存行重映射失败（对应`Xid 64`），硬件自愈能力已耗尽，必须立即屏蔽并报修。 |
| `DCGM_FR_UNCORRECTABLE_ROW_REMAP_LIMIT` | `MEM` | `10`（`WARN`） | 不可纠正错误触发的显存行重映射数量达到预警上限，提示显存颗粒持续劣化。 |
| `DCGM_FR_RETIRED_PAGES_LIMIT`<br/>`DCGM_FR_RETIRED_PAGES_DBE_LIMIT` | `MEM` | `20`（`FAIL`） | `V100`等早期架构的退役显存页总数或双比特退役页数量超限，需安排下线换卡。 |
| `DCGM_FR_PENDING_PAGE_RETIREMENTS` | `MEM` | `10`（`WARN`） | 存在待生效的页面退役或行重映射记录（对应`Xid 63`），建议在维护窗口重置`GPU`激活。 |
| `DCGM_FR_CONTAINED_ERROR`<br/>`DCGM_FR_UNCONTAINED_ERROR` | `MEM` | `10`（`WARN`）<br/>`20`（`FAIL`） | 分别对应受控显存错误（`Xid 94`，可仅重启受损进程）与非受控显存错误（`Xid 95`，必须隔离并重置整卡）。 |
| `DCGM_FR_FALLEN_OFF_BUS` | `ALL` | `20`（`FAIL`） | `GPU`从`PCIe`总线脱落掉卡（对应`Xid 79`），需立即屏蔽节点并通过带外执行冷重启排查供电与插槽。 |
| `DCGM_FR_XID_ERROR` | `MEM`/`NVLINK`/`PCIE`/`THERMAL`/`ALL` | `10`（`WARN`）或`20`（`FAIL`） | 捕获映射到健康监控的特定`XID`错误（如`Xid 48`/`74`/`119`/`120`/`140`直接报`FAIL`）。 |
| `DCGM_FR_CORRUPT_INFOROM` | `INFOROM` | `10`（`WARN`） | 检测到板载`InfoROM`校验损坏，可能影响`ECC`与坏块记录持久化。 |
| `DCGM_FR_CLOCK_THROTTLE_THERMAL`<br/>`DCGM_FR_CLOCK_THROTTLE_POWER` | `THERMAL`<br/>`POWER` | `10`（`WARN`） | `GPU`因过温或功耗墙限制持续触发时钟降频。 |
| `DCGM_FR_POWER_UNREADABLE` | `POWER` | `10`（`WARN`） | 无法通过`NVML`正常读取板卡实时功耗传感器读数。 |
| `DCGM_FR_GPU_RECOVERY_RESET`<br/>`DCGM_FR_GPU_RECOVERY_REBOOT`<br/>`DCGM_FR_GPU_RECOVERY_DRAIN_P2P`<br/>`DCGM_FR_GPU_RECOVERY_DRAIN_RESET`<br/>`DCGM_FR_GPU_RECOVERY_IMEX_DOMAIN` | `DRIVER` | `20`（`FAIL`）<br/>（`DRAIN_P2P`为`10`） | 驱动上报的`GPU`恢复动作需求（对应`Xid 154`状态变化），分别要求重置`GPU`、重启节点、排空`P2P`通信、排空后重置或恢复`IMEX`域。 |
| `DCGM_FR_IMEX_UNHEALTHY` | `IMEX` | `20`（`FAIL`） | 主机级`IMEX`域或守护进程状态异常，由`DCGM_EXP_SYSTEM_HEALTH_STATUS`上报。 |

```prometheus
# HELP DCGM_EXP_GPU_HEALTH_STATUS Current DCGM-reported GPU health status.
# TYPE DCGM_EXP_GPU_HEALTH_STATUS gauge
DCGM_EXP_GPU_HEALTH_STATUS{gpu="0",UUID="GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",pci_bus_id="00000000:65:00.0",device="nvidia0",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",health_watch="MEM",health_error_code="DCGM_FR_OK",health_error_severity="NONE",health_error_category="NONE"} 0
DCGM_EXP_GPU_HEALTH_STATUS{gpu="0",UUID="GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",pci_bus_id="00000000:65:00.0",device="nvidia0",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",health_watch="NVLINK",health_error_code="DCGM_FR_NVLINK_DOWN",health_error_severity="TRIAGE",health_error_category="HARDWARE_NVLINK"} 20
DCGM_EXP_GPU_HEALTH_STATUS{gpu="1",UUID="GPU-bbbbbbbb-cccc-dddd-eeee-ffffffffffff",pci_bus_id="00000000:66:00.0",device="nvidia1",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",health_watch="NVLINK",health_error_code="DCGM_FR_NVLINK_ERROR_CRITICAL",health_error_severity="ISOLATE",health_error_category="HARDWARE_NVLINK"} 20
```

### `DCP`深度剖析指标

数据中心剖析（`Datacenter Profiling`，`DCGM_FI_PROF_*`）直接读取硬件性能计数器，能精准区分算力瓶颈、显存带宽瓶颈与通信瓶颈，是定位大模型`MFU`偏低与“高`GPU_UTIL`但低有效算力”的核心依据。

> **采集前提**：需数据中心级`Volta`及以上架构`GPU`且容器拥有`SYS_ADMIN`能力；`Ampere`及更早数据中心卡还需配套`datacenter-gpu-manager-4-proprietary`包（官方`4.10.0`镜像已内置）。自`4.10.0`起，混合型号节点会自动仅订阅所有选中`GPU`共同支持的`DCP`交集字段，并将`PCIe`/`NVLink`实时带宽指标统一追加`_PER_SECOND`后缀。

| 指标名称（含旧版对照） | 类型与状态 | 详细说明与监控要点 |
|---|:---:|---|
| `DCGM_FI_PROF_GR_ENGINE_UTIL_RATIO`<br/>旧：`DCGM_FI_PROF_GR_ENGINE_ACTIVE` | `gauge`<br/>默认 | 图形/通用计算引擎活跃时间比例（`0~1`），比`DCGM_FI_DEV_GPU_UTIL_RATIO`采样更细。 |
| `DCGM_FI_PROF_TENSOR_UTIL_RATIO`<br/>旧：`DCGM_FI_PROF_PIPE_TENSOR_ACTIVE` | `gauge`<br/>默认 | `Tensor/HMMA`矩阵计算管线活跃周期比例（`0~1`），直接反映`Transformer`矩阵乘算力利用率。 |
| `DCGM_FI_PROF_DRAM_UTIL_RATIO`<br/>旧：`DCGM_FI_PROF_DRAM_ACTIVE` | `gauge`<br/>默认 | 显存接口处于数据收发状态的活跃周期比例（`0~1`）；解码阶段（`Decode`）常表现为`DRAM`高活跃而`Tensor`偏低。 |
| `DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND`<br/>旧：`DCGM_FI_PROF_PCIE_TX_BYTES` | `gauge`<br/>默认 | `PCIe`总线发送速率（`bytes/s`，含协议头与载荷），`4.10.0`追加`_PER_SECOND`后缀。 |
| `DCGM_FI_PROF_PCIE_RX_BYTES_PER_SECOND`<br/>旧：`DCGM_FI_PROF_PCIE_RX_BYTES` | `gauge`<br/>默认 | `PCIe`总线接收速率（`bytes/s`，含协议头与载荷），`4.10.0`追加`_PER_SECOND`后缀。 |
| `DCGM_FI_PROF_SM_UTIL_RATIO`<br/>旧：`DCGM_FI_PROF_SM_ACTIVE` | `gauge`<br/>可选 | 所有`SM`中至少分配了`1`个`Warp`的活跃周期比例（`0~1`），用于评估并行度是否铺满全卡`SM`。 |
| `DCGM_FI_PROF_SM_OCCUPANCY_RATIO`<br/>旧：`DCGM_FI_PROF_SM_OCCUPANCY` | `gauge`<br/>可选 | `SM`上实际驻留`Warp`数占硬件上限的比例（`0~1`），过低通常表示寄存器或共享内存受限。 |
| `DCGM_FI_PROF_FP64_UTIL_RATIO`<br/>`DCGM_FI_PROF_FP32_UTIL_RATIO`<br/>`DCGM_FI_PROF_FP16_UTIL_RATIO`<br/>旧：`DCGM_FI_PROF_PIPE_FP*_ACTIVE` | `gauge`<br/>可选（`3`项） | 分别衡量`FP64`（双精度）、`FP32`（单精度）与`FP16`（半精度）标量/向量管线活跃周期比例（`0~1`）。 |
| `DCGM_FI_PROF_NVLINK_TX_BYTES_PER_SECOND`<br/>`DCGM_FI_PROF_NVLINK_RX_BYTES_PER_SECOND`<br/>旧：`DCGM_FI_PROF_NVLINK_TX/RX_BYTES` | `gauge`<br/>可选（`2`项） | `NVLink`总线发送与接收速率（`bytes/s`），`4.10.0`追加`_PER_SECOND`后缀，用于观测`TP`/`EP`集合通信实时带宽。 |
| `DCGM_FI_PROF_SM_CYCLES_ELAPSED_TOTAL`<br/>`DCGM_FI_PROF_SM_CYCLES_ACTIVE_TOTAL` | `counter`<br/>可选（`2`项） | `SM`累计流逝周期总数与存在活跃`Warp`的累计周期数，适合在`PromQL`中按自定义任意时间窗口精确计算`rate(ACTIVE) / rate(ELAPSED)`。 |
| `DCGM_FI_PROF_MMA_CYCLES_ACTIVE_TOTAL`<br/>`DCGM_FI_PROF_DMMA_CYCLES_ACTIVE_TOTAL`<br/>`DCGM_FI_PROF_HMMA_CYCLES_ACTIVE_TOTAL`<br/>`DCGM_FI_PROF_IMMA_CYCLES_ACTIVE_TOTAL`<br/>`DCGM_FI_PROF_DFMA_CYCLES_ACTIVE_TOTAL` | `counter`<br/>可选（`5`项） | 各类矩阵乘加与张量指令管线（`MMA`/`DMMA`/`HMMA`/`IMMA`/`DFMA`）的累计活跃周期数。 |
| `DCGM_FI_PROF_INT_CYCLES_ACTIVE_TOTAL`<br/>`DCGM_FI_PROF_FP64_CYCLES_ACTIVE_TOTAL`<br/>`DCGM_FI_PROF_FP32_CYCLES_ACTIVE_TOTAL`<br/>`DCGM_FI_PROF_FP16_CYCLES_ACTIVE_TOTAL` | `counter`<br/>可选（`4`项） | 整型、`FP64`、`FP32`、`FP16`计算管线的累计活跃周期数。 |
| `DCGM_FI_PROF_PCIE_TX_BYTES_TOTAL`<br/>`DCGM_FI_PROF_PCIE_RX_BYTES_TOTAL` | `counter`<br/>可选（`2`项） | `PCIe`发送与接收的累计字节总数（`bytes`），配合`rate()`可在长采样间隔下获得无抖动平均带宽。 |

```prometheus
# HELP DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND The rate of data transmitted over the PCIe bus - including both protocol headers and data payloads - in bytes per second.
# TYPE DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND gauge
DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND{gpu="0",UUID="GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",pci_bus_id="00000000:65:00.0",device="nvidia0",modelName="NVIDIA H100 80GB HBM3",hostname="gpu-node-01",DCGM_FI_SYSTEM_DRIVER_VERSION="580.95.05"} 8.419264e+08
```

### `vGPU`与静态元数据标签指标

最后一组包含`vGPU`虚拟化指标以及`9`项类型为`label`的静态资产元数据字段。需要明确：`label`类型字段**不会单独渲染为独立时间序列**，而是作为公共标签直接附加在同实体其他标量指标之上，方便资产核对与固件巡检。

| 指标名称（含旧版对照） | 类型与状态 | 详细说明与监控要点 |
|---|:---:|---|
| `DCGM_FI_DEV_VGPU_LICENSE_STATUS` | `gauge`<br/>默认 | `NVIDIA vGPU`许可授权状态码；非`vGPU`环境通常恒为`0`。 |
| `DCGM_FI_DEV_VGPU_FB_USED_BYTES`<br/>旧：`DCGM_FI_DEV_VGPU_MEMORY_USAGE` | `gauge`<br/>可选 | `vGPU`实例已使用的帧缓冲显存（`bytes`）。 |
| `DCGM_FI_SYSTEM_DRIVER_VERSION`<br/>旧：`DCGM_FI_DRIVER_VERSION` | `label`<br/>默认 | 宿主机`NVIDIA`驱动版本号（`4.9.0`改名，且`Helm`默认安装亦会附带）。 |
| `DCGM_FI_SYSTEM_NVML_VERSION`<br/>旧：`DCGM_FI_NVML_VERSION` | `label`<br/>可选 | `NVML`管理库版本号。 |
| `DCGM_FI_DEV_GPU_BRAND`<br/>旧：`DCGM_FI_DEV_BRAND` | `label`<br/>可选 | `GPU`产品线品牌名称（如`NVIDIA`、`Tesla`等）。 |
| `DCGM_FI_DEV_BOARD_SERIAL`<br/>旧：`DCGM_FI_DEV_SERIAL` | `label`<br/>可选 | 板卡唯一物理序列号，便于硬件故障报修时直接关联资产台账。 |
| `DCGM_FI_DEV_INFOROM_OEM_VERSION`<br/>`DCGM_FI_DEV_INFOROM_ECC_VERSION`<br/>`DCGM_FI_DEV_INFOROM_POWER_VERSION`<br/>`DCGM_FI_DEV_INFOROM_IMAGE_VERSION`<br/>旧：`DCGM_FI_DEV_*_INFOROM_VER` | `label`<br/>可选（`4`项） | 分别标注板载`InfoROM`的`OEM`、`ECC`、电源管理对象及镜像版本。 |
| `DCGM_FI_DEV_VBIOS_VERSION` | `label`<br/>可选 | `GPU`板卡的`VBIOS`固件版本号，便于集群固件一致性巡检。 |

> **采集器自身指标（可选开启）**：在`4.8.4+`中，通过开启`observability.metrics.enabled: true`（或`--enable-exporter-metrics`），还可额外暴露`DCGM Exporter`自身的`go_*`、`process_*`和`promhttp_*`指标，用于监测采集器内存占用与抓取耗时。

## 安装部署

### 前提条件

- **驱动与`DCGM`版本配套**：宿主机需安装满足`DCGM 4.8.0`支持矩阵的`NVIDIA`驱动（基础下限为`R450+`，动态`GPU bind/unbind`等特性需`R590+`）。容器镜像内置配套`DCGM 4.8.0`（可通过`docker container inspect --format '{{ index .Config.Labels "com.nvidia.dcgm.version" }}' <容器名>`查看）；若采用宿主机`DEB`/`RPM`安装或连接独立`nv-hostengine`，两端`DCGM`版本必须保持配套。
- **容器运行时与权限**：在`Docker`或`Kubernetes`环境需安装[`NVIDIA Container Toolkit`](https://github.com/NVIDIA/nvidia-container-toolkit)（`Kubernetes`集群配置`RuntimeClass`，通常为`nvidia`）；采集`DCGM_FI_PROF_*`剖析指标需要容器具备`SYS_ADMIN`能力。
- **`Prometheus`与`Grafana`**：用于抓取、存储指标与可视化展示。

### 在`Kubernetes`中部署

推荐使用官方`Helm Chart`部署（详细说明见[`deployment/README.md`](https://github.com/NVIDIA/dcgm-exporter/blob/main/deployment/README.md)）。需注意`Chart`默认创建[`Prometheus Operator`](https://github.com/prometheus-operator/prometheus-operator)的`ServiceMonitor`，若集群未安装相关`CRD`，请附加`--set serviceMonitor.enabled=false`。

```bash
# 添加并更新 NVIDIA Helm 仓库
helm repo add nvidia https://helm.ngc.nvidia.com/nvidia
helm repo update

# 使用生产 values.yaml 安装或升级至 4.10.0
helm upgrade --install dcgm-exporter nvidia/dcgm-exporter \
  --namespace monitoring --create-namespace \
  -f values-prod.yaml
```

`4.9.0+`开始，`Helm Chart`将所有`Exporter`自身参数统一收口在`YAML v2`格式的`config`字段下（支持按字段差异化周期的`overrides`、独立健康探针`:9401`及`TLS`/`Basic Auth`/`NetworkPolicy`），典型`values-prod.yaml`参考如下：

```yaml
image:
  repository: nvcr.io/nvidia/k8s/dcgm-exporter
  tag: "4.10.0"

runtimeClassName: nvidia

tolerations:
  - key: node-role.kubernetes.io/control-plane
    operator: Exists
    effect: NoSchedule
  - key: nvidia.com/gpu
    operator: Exists
    effect: NoSchedule

config:
  version: 2
  metrics:
    - name: default
      file: /etc/dcgm-exporter/chart/metrics/default-counters.csv
      every: 30s
      # 按需开启自定义内联字段或针对关键字段缩短采样间隔
      overrides:
        - name: fast-thermal-power
          match: ["DCGM_FI_DEV_GPU_TEMP_CELSIUS", "DCGM_FI_DEV_BOARD_POWER_*"]
          every: 5s
      enrichment:
        kubernetes: auto
        container: false
        dra: false
        hpc_jobs: false
  outputs:
    prometheus:
      type: prometheus
      schema: dcgm/v1
      listen: ":9400"        # 必须与 service.port 保持一致
  sources:
    dcgm:
      watch:
        max_keep_age: 10m
        max_keep_samples: 0
      detect_mig_changes:
        enabled: true
        every: 10s
    kubernetes:
      pod_uid: true
      pod_labels:
        enabled: true
        allow: ["^app$", "^team$"]
  server:
    listen_health: ":9401"   # 独立探针端口（hostNetwork 下使用 127.0.0.1:9401）
    read_timeout: 10s
    write_timeout: 30s       # 应大于 serviceMonitor.scrapeTimeout

service:
  port: 9400

serviceMonitor:
  enabled: true
  interval: 30s
  scrapeTimeout: 25s
```

也可直接应用上游仓库`deployment/examples/`下的原始`YAML`清单（旧路径`deployment/kubernetes/dcgm-exporter-daemonset.yaml`已移除）：

```bash
git clone --branch 4.10.0 https://github.com/NVIDIA/dcgm-exporter.git
cd dcgm-exporter

kubectl apply -f deployment/examples/dcgm-exporter.yaml
kubectl apply -f deployment/examples/service-monitor.yaml
```

> **升级与部署避坑提示**：
> 1. **同步升级`Chart`与镜像**：`4.10.0`移除了`:9400/health`并启用独立健康端口`:9401`，`Chart`与镜像必须同步升级；使用[`NVIDIA GPU Operator`](https://github.com/NVIDIA/gpu-operator)时，需等待其支持新健康监听端口后再覆盖升级至`4.10.0`。
> 2. **非`root`或`CDI MIG`权限处理**：`4.9.0+`镜像默认设置`NVIDIA_MIG_MONITOR_DEVICES=all`。若移除了`SYS_ADMIN`能力、以非`root`运行或用`CDI`仅分配特定`MIG`实例，需在`extraEnv`中显式设置`NVIDIA_MIG_MONITOR_DEVICES=""`。
> 3. **禁止直接覆盖`/etc/dcgm-exporter`目录**：镜像默认加载`/etc/dcgm-exporter/config.yaml`，挂载自定义文件请使用独立子目录并配置路径；修改挂载的指标`CSV`（非`subPath`）支持无重启热重载。

### 在非`Kubernetes`环境中部署

自`4.9.0`起官方停止发布`Ubuntu`镜像，统一采用语义化标签的`Distroless`精简镜像（`nvcr.io/nvidia/k8s/dcgm-exporter:4.10.0`）：

```bash
# 直接使用 4.10.0 Distroless 镜像启动
docker run -d --name dcgm-exporter \
  --gpus all \
  --cap-add SYS_ADMIN \
  -p 9400:9400 \
  nvcr.io/nvidia/k8s/dcgm-exporter:4.10.0

# 挂载自定义 YAML v2 配置与 CSV 清单（挂载至独立子目录避免遮蔽默认 config.yaml）
docker run -d --name dcgm-exporter \
  --gpus all \
  --cap-add SYS_ADMIN \
  -p 9400:9400 \
  -v /opt/dcgm-exporter/custom:/etc/dcgm-exporter/custom:ro \
  -e DCGM_EXPORTER_CONFIG_FILE=/etc/dcgm-exporter/custom/config.yaml \
  nvcr.io/nvidia/k8s/dcgm-exporter:4.10.0
```

在宿主机通过`DEB`/`RPM`包安装时，需先安装`1:4.8.0-1+`版本的`DCGM`核心包；自定义参数建议通过`systemctl edit nvidia-dcgm-exporter.service`创建`drop-in`片段，使用本地独立`nv-hostengine`时需单独启用并启动`nvidia-dcgm.service`。此外，`4.10.0`提供离线`CLI`工具，可在上线或升级前不依赖`GPU`直接校验配置和查询指标映射：

```bash
dcgm-exporter config validate /path/to/config.yaml
dcgm-exporter config explain /path/to/config.yaml --verbose
dcgm-exporter catalog show DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND
```

## `Prometheus`配置示例

### `Prometheus`服务发现与`PromQL`示例

在原生`Prometheus`中通过`Endpoints`服务发现抓取`DCGM Exporter`的配置如下（若开启了`TLS`或`Basic Auth`，需同步补充`scheme: https`、`tls_config`或`basic_auth`并关闭默认`ServiceMonitor`）：

```yaml
scrape_configs:
  - job_name: 'dcgm-exporter'
    scrape_interval: 30s
    scrape_timeout: 25s
    kubernetes_sd_configs:
      - role: endpoints
        namespaces:
          names:
            - monitoring
    relabel_configs:
      - source_labels: [__meta_kubernetes_service_name]
        action: keep
        regex: dcgm-exporter
      - source_labels: [__meta_kubernetes_endpoint_port_name]
        action: keep
        regex: metrics
```

此配置未向目标侧附加`pod`、`namespace`、`container`标签，因此不会触发`exported_*`重命名。可视化面板可直接导入上游仓库同步升级至`4.10.0`新指标的官方[`Grafana`看板模板](https://github.com/NVIDIA/dcgm-exporter/blob/main/grafana/dcgm-exporter-dashboard.json)搭配[`Grafana`](https://github.com/grafana/grafana)使用。常用`4.10.0`版本`SI`单位`PromQL`示例如下：

```promql
# 1. 单卡显存使用率（%）：直接基于默认采集的 DCGM_FI_DEV_FB_CAPACITY_BYTES
(DCGM_FI_DEV_FB_USED_BYTES / DCGM_FI_DEV_FB_CAPACITY_BYTES) * 100

# 2. 按业务 Pod 聚合已占用显存（GiB）
sum by (namespace, pod) (DCGM_FI_DEV_FB_USED_BYTES{pod!=""}) / 1024 / 1024 / 1024

# 3. 排查“高 GPU 利用率但低 Tensor 算力活跃”的伪忙/通信阻塞卡
(DCGM_FI_DEV_GPU_UTIL_RATIO > 0.8) and (DCGM_FI_PROF_TENSOR_UTIL_RATIO < 0.2)

# 4. 集群过去 1 小时累计耗电量（kWh）与单卡 PCIe 发送带宽（GB/s）
sum(increase(DCGM_FI_DEV_GPU_ENERGY_JOULES_TOTAL[1h])) / 3600000
DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND / 1e9
```

### 告警规则配置

以下告警规则已全部更新为`DCGM Exporter 4.10.0`的`SI`新指标名与量纲（可选指标告警需先在采集配置中启用对应字段）：

```yaml
groups:
  - name: gpu-alerts
    rules:
      - alert: GPUHighTemperature
        expr: DCGM_FI_DEV_GPU_TEMP_CELSIUS > 85
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "节点 {{ $labels.hostname }} GPU {{ $labels.gpu }} 温度过高"
          description: "GPU {{ $labels.UUID }} 核心温度超过 85°C 持续 5 分钟以上（当前 {{ $value }}°C）。"

      - alert: GPUMemoryNearlyFull
        expr: (DCGM_FI_DEV_FB_FREE_BYTES / DCGM_FI_DEV_FB_CAPACITY_BYTES) < 0.05
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "节点 {{ $labels.hostname }} GPU {{ $labels.gpu }} 显存接近耗尽"
          description: "GPU {{ $labels.UUID }} 可用显存低于 5% 持续 5 分钟以上（Pod：{{ $labels.pod }}）。"

      - alert: GPURowRemapFailure
        expr: DCGM_FI_DEV_ROW_REMAP_FAILED > 0
        for: 0m
        labels:
          severity: critical
        annotations:
          summary: "节点 {{ $labels.hostname }} GPU {{ $labels.gpu }} 显存行重映射失败"
          description: "GPU {{ $labels.UUID }} 行重映射失败（对应 Xid 64），硬件自愈耗尽，需立即屏蔽该卡并申请 RMA。"

      - alert: GPUPCIeReplaySpike
        expr: increase(DCGM_FI_DEV_PCIE_REPLAY_TOTAL[5m]) > 10
        for: 2m
        labels:
          severity: warning
        annotations:
          summary: "节点 {{ $labels.hostname }} GPU {{ $labels.gpu }} PCIe 重传异常增长"
          description: "GPU {{ $labels.UUID }} 过去 5 分钟内 PCIe 重传超过 10 次，请检查插槽与链路状态。"

      - alert: GPUXidErrors
        expr: DCGM_FI_DEV_XID_ERROR > 0
        for: 0m
        labels:
          severity: critical
        annotations:
          summary: "节点 {{ $labels.hostname }} GPU {{ $labels.gpu }} 捕获 XID 错误 ({{ $value }})"
          description: "GPU {{ $labels.UUID }} 当前报告非零 XID 编号 {{ $value }}；防覆盖漏报建议启用 DCGM_EXP_XID_ERRORS_COUNT{xid!=\"0\"} > 0。"

      # 以下规则依赖自定义配置中启用的可选指标（DCGM_EXP_* 与 ECC）
      - alert: GPUHealthCheckFailed
        expr: DCGM_EXP_GPU_HEALTH_STATUS == 20
        for: 1m
        labels:
          severity: critical
        annotations:
          summary: "节点 {{ $labels.hostname }} GPU {{ $labels.gpu }} 子系统健康检查失败"
          description: "GPU {{ $labels.UUID }} 在 {{ $labels.health_watch }} 维度报告 FAIL（错误码={{ $labels.health_error_code }}）。"

      - alert: GPUNVLinkCriticalHealthError
        expr: DCGM_EXP_GPU_HEALTH_STATUS{health_watch="NVLINK",health_error_code=~"DCGM_FR_NVLINK_DOWN|DCGM_FR_NVLINK_ERROR_CRITICAL|DCGM_FR_NVLINK_CRC_ERROR_THRESHOLD"} == 20
        for: 0m
        labels:
          severity: critical
        annotations:
          summary: "节点 {{ $labels.hostname }} GPU {{ $labels.gpu }} 触发严重 NVLink 健康故障"
          description: "GPU {{ $labels.UUID }} 报告 {{ $labels.health_error_code }}，请立即隔离节点并排查 NVLink 链路与 Fabric Manager。"

      - alert: GPUECCErrors
        expr: increase(DCGM_FI_DEV_ECC_DBE_VOL_TOTAL[1h]) > 0 or increase(DCGM_FI_DEV_ECC_DBE_AGG_TOTAL[1h]) > 0
        for: 0m
        labels:
          severity: critical
        annotations:
          summary: "节点 {{ $labels.hostname }} GPU {{ $labels.gpu }} 出现不可纠正双比特 ECC 错误"
          description: "GPU {{ $labels.UUID }} 过去 1 小时内新增双比特不可纠正 ECC 错误，请结合 Xid 与行重映射状态评估排空重置或换卡。"
```

## 总结

`NVIDIA DCGM Exporter 4.10.0`（配套`DCGM 4.8.0`）在指标体系、配置模型与云原生运行稳定性上均趋于成熟：通过将全部默认与可选指标统一到`SI`基本单位、提供`DCGM_EXP_*`高阶派生指标与`DCP`深度剖析能力、落地`MIG`整卡指标去重与独立健康探针端口，能够为`AI`训练、推理和`HPC`集群提供准确、低开销的硬件可观测性底座。

对于从`4.8`及更早版本升级的团队，建议重点完成三件事：先用`dcgm-exporter config validate`预检并切换至`YAML v2`配置；同步升级`Helm Chart`与`4.10.0`镜像以适配`:9401`独立健康探针；按本文指标对照表同步更新`Grafana`面板与`Prometheus`告警阈值（特别是`Hz`/`J`/`bytes`/`0~1`比例及`_PER_SECOND`后缀变更）。

## 参考资料

- [`NVIDIA/dcgm-exporter`官方仓库](https://github.com/NVIDIA/dcgm-exporter)与[`Releases`发行说明](https://github.com/NVIDIA/dcgm-exporter/releases)
- [`NVIDIA DCGM Exporter`官方安装指南](https://docs.nvidia.com/datacenter/dcgm/latest/installation/install-dcgm-exporter.html)
- [`NVIDIA DCGM Exporter`官方指标参考](https://docs.nvidia.com/datacenter/dcgm/latest/reference/dcgm-exporter-metrics.html)
- [`NVIDIA DCGM Exporter`命令行参考](https://docs.nvidia.com/datacenter/dcgm/latest/reference/command-line-reference/dcgm-exporter.html)
- [`NVIDIA DCGM Exporter`发行说明](https://docs.nvidia.com/datacenter/dcgm/latest/release-notes/dcgm-exporter.html)
- [`Configure Prometheus for DCGM Exporter`官方指南](https://docs.nvidia.com/datacenter/dcgm/latest/learn/getting-started-for-system-administrators/configure-prometheus-for-dcgm-exporter.html)
- 上游配置文件与模板：[`etc/default-counters.csv`](https://github.com/NVIDIA/dcgm-exporter/blob/main/etc/default-counters.csv)、[`etc/config.yaml`](https://github.com/NVIDIA/dcgm-exporter/blob/main/etc/config.yaml)、[`deployment/README.md`](https://github.com/NVIDIA/dcgm-exporter/blob/main/deployment/README.md)、[`grafana/dcgm-exporter-dashboard.json`](https://github.com/NVIDIA/dcgm-exporter/blob/main/grafana/dcgm-exporter-dashboard.json)
- 关联生态开源项目：[`NVIDIA/DCGM`](https://github.com/NVIDIA/DCGM)、[`NVIDIA/gpu-operator`](https://github.com/NVIDIA/gpu-operator)、[`NVIDIA/nvidia-container-toolkit`](https://github.com/NVIDIA/nvidia-container-toolkit)、[`NVIDIA/k8s-device-plugin`](https://github.com/NVIDIA/k8s-device-plugin)、[`NVIDIA/k8s-dra-driver-gpu`](https://github.com/NVIDIA/k8s-dra-driver-gpu)、[`prometheus/prometheus`](https://github.com/prometheus/prometheus)、[`prometheus-operator/prometheus-operator`](https://github.com/prometheus-operator/prometheus-operator)、[`grafana/grafana`](https://github.com/grafana/grafana)
- 官方镜像仓库：[`NGC dcgm-exporter`](https://catalog.ngc.nvidia.com/orgs/nvidia/teams/k8s/containers/dcgm-exporter)
