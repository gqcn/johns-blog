---
title: "76 | 智算集群五维监控架构与实践：时序选型、DCGM遥测与RDMA采集"
url: "https://johng.cn/ai/infra/five-dimensional-monitoring-tsdb-dcgm-and-rdma-telemetry"
markdown_url: "https://johng.cn/ai/infra/five-dimensional-monitoring-tsdb-dcgm-and-rdma-telemetry.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 六、稳定护航：全栈可观测性与千卡容错自愈研发 / 6.1 五维立体监控与全链路性能追踪"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-25"
description: "千卡集群每分钟涌入数百万高基数序列，通用主机监控难以看清张量核心空转、光模块光衰与RoCE暂停帧风暴。对比三大时序底座选型，拆解主机、DCGM微架构、RDMA光衰与流控、存储及调度五维指标，基于Ubuntu 26.04落地采集。"
keywords: ["千卡集群实战", "五维立体监控", "VictoriaMetrics", "vmagent分片采集", "Prometheus选型", "Thanos与Mimir", "DCGM Exporter", "DCP微架构剖析", "RDMA网络监控", "光模块光衰DOM", "RoCEv2暂停帧PFC", "InfiniBand端口计数", "并行存储I/O监控", "Volcano调度指标", "高基数时序治理", "Ubuntu 26.04实战"]
---

# 76 | 智算集群五维监控架构与实践：时序选型、DCGM遥测与RDMA采集

## 通用主机监控盲区与高基数冲击

![千卡智算五维立体遥测全景、三大时序采集架构选型对比与高基数序列治理基线](https://johng.cn/assets/images/image-7a90570f738d468588d8caadec46c653.webp)

当`128`台八卡智算服务器满载运行分布式训练与高并发推理负载时，仅采集宿主机`CPU`、内存、磁盘容量与常规以太网`TCP`流量的基础监控看板会迅速失效。现场排障经常遇到三类典型盲区：

- **表层`GPU`利用率`100%`掩盖真实算力饥饿**：`nvidia-smi`展示的粗粒度利用率只要采样窗口内有任意`CUDA Kernel`在驻留就计为活跃——即便所有`SM`流式多处理器都在空等跨机`AllReduce`网络包、张量核心（`Tensor Core`）真实活跃率不足`8%`，传统看板依然一片翠绿；
- **内核旁路流量与光链路亚健康完全隐身**：高速参数计算网与并行存储网均通过`RDMA`绕过操作系统`TCP/IP`协议栈直读写显存，常规容器网络指标（如`container_network_transmit_bytes_total`）根本统计不到这部分每秒数`TB`的真实吞吐，更无法感知高速光模块收发光功率劣化或交换机端口涌入的优先级暂停帧（`PFC Pause`）；
- **百万级高基数序列冲垮单点采集器**：按单台八卡节点暴露约`1800`条`GPU`与`NVLink`序列、`8`张计算网卡与`2`张存储网卡暴露约`1200`条硬件与光模块计数器、叠加宿主机`CPU/NUMA`、容器`cAdvisor`与批调度器标签计算，千卡集群每`15`秒就会产生超过**`60`万至`120`万条活跃时间序列（`Active Time Series`）**。一旦频繁拉起和销毁短周期任务导致`pod_uid`标签快速轮换，时序基数膨胀极易触发单机采集进程内存溢出（`OOM`）。

要消除上述观测黑盒并扛住高基数冲击，必须自底向上重构**时序采集存储底座**与**五维立体指标体系**。

## 时序监控架构选型与适用边界

围绕千卡级遥测数据的抓取、缓冲、长期存储与全局聚合查询，云原生生态主要演化出三类主流架构路线：

### 原生Prometheus单机与联邦架构

在集群内部署单套或按功能拆分的原生[`Prometheus`](https://github.com/prometheus/prometheus)实例，规模扩大时再通过顶层联邦节点（`Federation`）拉取下层汇总指标，搭配[`Grafana`](https://github.com/grafana/grafana)出图。

- **架构特点**：单机模式为单二进制零外部依赖、生态兼容性好、上手门槛极低；但受限于单机内存倒排索引与本地磁盘写入吞吐，缺乏原生多副本水平分片能力，遇到高基数`Pod`标签更替时重启恢复（`WAL Replay`）耗时较长，演进到多层联邦后配置同步与跨实例去重的维护成本也会明显上升。
- **适用场景**：**十余台机器以内的早期验证环境，或仅保留`3 ~ 7`天短期热数据的独立小集群**。

### Thanos或Grafana Mimir对象存储架构

保留无状态`Prometheus`抓取端或采用[`Grafana Alloy`](https://github.com/grafana/alloy)代理采集，将近期数据块切分上传至`S3`兼容对象存储，由[`Thanos`](https://github.com/thanos-io/thanos)或[`Grafana Mimir`](https://github.com/grafana/mimir)提供全局查询与长周期压缩下采样。

- **架构特点**：依托廉价对象存储轻松支撑数月乃至数年的历史指标留存，具备完善的多租户隔离与跨地域多集群全局视图；但微服务组件拆分较多（涵盖`Ingester`、`Compactor`、`Store Gateway`、`Query Frontend`等），调优对象存储缓存与查询尾延迟的运维门槛较高。
- **适用场景**：**已建有成熟云原生可观测专职团队、需统一汇总多地域数十座异构集群长周期历史账本的超大规模平台**。

### VictoriaMetrics集群架构

[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)集群版由`vminsert`、`vmstorage`与`vmselect`三个无外部强依赖的轻量二进制组件构成，可配合边缘无状态代理（如`vmagent`）按一致性哈希分片抓取五维暴露端点并自带本地磁盘缓冲，通过`Remote Write`流式写入高压缩列式存储，再结合`vmalert`执行预聚合规则与分级告警。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 460, "nodeSpacing": 20, "rankSpacing": 38, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph ComputeNode ["<span style='white-space:nowrap'><b>计算节点五维遥测端点</b></span>"]
        direction TB
        E1["<b>Node Exporter &amp; Kubelet</b><br/>主机 NUMA / 磁盘 / 容器 cAdvisor"]
        E2["<b>DCGM Exporter 4.10</b><br/>SI 标准指标 · DCP 剖析 · ECC/Xid"]
        E3["<b>RDMA &amp; 光模块采集器</b><br/>DOM 收发光衰 · PFC 暂停帧 · 误码"]
        E4["<b>并行存储客户端 &amp; Volcano</b><br/>元数据延迟 · 带宽 · 队列未调度缺口"]
        E1 ~~~ E3
        E2 ~~~ E4
    end

    subgraph EdgeScrape ["<span style='white-space:nowrap'><b>边缘分片抓取层</b></span>"]
        direction TB
        VMA["<b>vmagent 采集组</b><br/>一致性哈希目标分片 · 高基数标签清洗 · 断网本地落盘缓冲"]
    end

    subgraph CoreTSDB ["<span style='white-space:nowrap'><b>控制面时序存储与告警中枢</b></span>"]
        direction LR
        VMI["<b>vminsert</b><br/>无状态水平分流写入"] --> VMS["<b>vmstorage 节点组</b><br/>高压缩列式持久化"] --> VMQ["<b>vmselect &amp; vmalert</b><br/>MetricsQL 聚合 · 预计算与告警"]
    end

    ComputeNode ==>|"15s 周期拉取"| EdgeScrape ==>|"流式压缩推送"| CoreTSDB

    classDef ep fill:#FFFFFF,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef ag fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef db fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class E1,E2,E3,E4 ep;
    class VMA ag;
    class VMI,VMS,VMQ db;
```

- **架构特点**：核心仅由`vminsert`、`vmstorage`与`vmselect`三组件构成，无需依赖外部对象存储、`ZooKeeper / etcd`或分布式缓存层，在`Kubernetes`中借助`Helm Chart`或`Operator`即可快速拉起；列式高压缩存储使同等活跃序列规模下的内存与磁盘占用显著更低，并原生支持多租户隔离与按需增减节点线性扩容（极小规模也可从单机版无缝起步）。边缘搭配`vmagent`可实现一致性哈希分片抓取与断网本地落盘缓冲，同时借助各区`vmagent`汇聚或上层`vmselect`聚合也能支持多机房监控；不过开源版数据查询以本地高速块存储为主，在原生对接对象存储做跨年冷数据直查分层方面，生态积淀不如专攻对象存储路线的方案。
- **适用场景**：**从百卡级中小集群到千卡乃至万卡级大规模智算中心，覆盖单集群自建与多机房集中监控，适合追求轻量部署运维、低资源开销与平滑水平扩展的团队**。

### 三类方案横向对比与选型定位

三类时序监控架构的关键工程维度对照如下：

| 评估维度 | 原生`Prometheus`（单机 / 联邦） | `Thanos / Grafana Mimir` | `VictoriaMetrics`集群 |
| :---: | :---: | :---: | :---: |
| **内存与存储资源开销** | 较高<br/>（受限于单机内存与本地倒排索引） | 中等<br/>（依赖外部对象存储与查询缓存池） | 较低<br/>（列式高压缩比，同规模内存与磁盘占用小） |
| **高基数与突发重启韧性** | 弱<br/>（高频标签轮换易触发`WAL`长时回放） | 强<br/>（采集与存储解耦，分片摄取） | 强<br/>（可配`vmagent`本地缓冲防丢点，存储节点重启快） |
| **部署与运维复杂度** | 单机极简；联邦扩展后配置维护复杂 | 较高<br/>（微服务链路长，强依赖对象存储与缓存层） | 较低<br/>（仅三大核心无外部强依赖组件，轻量易部署） |
| **存储路线与扩展方式** | 本地磁盘为主，横向扩展能力有限 | 原生对接`S3 / OSS`对象存储，适合冷热分层 | 本地高压缩块存储，按需增减节点线性扩展 |
| **典型适用场景** | 小规模实验池、短期热数据快速起步 | 具备专职可观测团队、依托对象存储做跨年超长周期归档的多云平台 | 从中小集群到千卡/万卡级均适用，覆盖单集群与多机房汇聚，适合追求轻量运维与低资源开销的团队 |

综合资源效率、高基数抗冲击能力、存储介质路线与运维复杂度，三类方案并无绝对优劣：小规模实验环境短期观测可直接以单机`Prometheus`快速起步；强依赖对象存储做跨年冷归档且具备专职可观测团队的平台适合采用`Thanos`或`Grafana Mimir`；而`VictoriaMetrics`集群本身架构轻量、无外部中间件依赖，从中小规模起步即可平稳承接至千卡乃至更大规模的平滑扩容。下文针对自建智算集群的工程实践，以`VictoriaMetrics`集群搭配`vmagent`边缘分片抓取路径展开。

## 智算集群五维立体指标体系设计

### 五维正交黄金指标全景矩阵

告别只看`CPU`和显存容量的平面视角，生产级智算监控底座必须在同一时间轴上拉通**五个正交物理与调度维度**：

| 监控维度 | 核心采集组件 | 关键生产黄金指标（`SI`标准口径） | 定位的核心故障与性能瓶颈 |
| :---: | :--- | :--- | :--- |
| **① 主机与容器基础层** | [`Node Exporter`](https://github.com/prometheus/node_exporter) + `Kubelet cAdvisor` | `node_memory_MemAvailable_bytes`、`node_vmstat_oom_kill`、`container_memory_working_set_bytes`、`/dev/shm`使用率、`NVMe`读写延迟 | `DataLoader`多进程吃光宿主机内存或`/dev/shm`触发`ExitCode 137`、本地缓存盘坏块掉速 |
| **② `GPU`微架构与健康层** | [`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter) `4.10+` | `DCGM_FI_PROF_SM_UTIL_RATIO`、`DCGM_FI_PROF_TENSOR_UTIL_RATIO`、`DCGM_FI_PROF_DRAM_UTIL_RATIO`、`DCGM_FI_DEV_GPU_TEMP_MARGIN_CELSIUS`、`DCGM_FI_DEV_ROW_REMAP_FAILED` | 区分“真矩阵满载”与“通信空转假忙”、捕捉`HBM`过温降频余量耗尽与显存行重映射失效 |
| **③ `RDMA`与高速光链路层** | `Node Exporter` (`infiniband/ethtool`) + 光模块`DOM`采集器 | 光模块`Rx/Tx Power (dBm)`、偏置电流与壳温、`Effective BER`、`rx_prio3_pause` / `tx_prio3_pause`、`rx_out_of_buffer`、`port_rcv_errors` | 光纤端面微尘光衰劣化、`RoCEv2`拥塞引发`PFC`暂停帧风暴反顶上游交换机、网卡缓冲区丢包 |
| **④ 高性能并行存储层** | 并行文件系统客户端导出器（`/proc/fs/lustre`或`MeshFS`端点） | 元数据`open/stat`延迟`P99`、客户端聚合读写吞吐（`bytes/s`）、`GDS`直通字节占比、目录配额水位 | 小文件元数据打爆`MDS`导致训练步进锯齿状卡顿、`Checkpoint`写盘阻塞或配额触顶 |
| **⑤ 批调度与资源池层** | [`Volcano`](https://github.com/volcano-sh/volcano) Scheduler / Controller + [`kube-state-metrics`](https://github.com/kubernetes/kube-state-metrics) | `volcano_e2e_job_scheduling_duration`、`volcano_unschedule_task_count`、`volcano_job_retry_counts`、各队列保底与借用卡数 | `Gang`成组缺少整机形状长期不出队、队列配额死锁与潮汐混部抢占抖动 |

### 读懂GPU微架构DCP剖析与光模块DOM信号

在上述五个维度中，最能体现智算基础设施专业度的是**`DCGM`深度剖析指标（`DCP, Data Center GPU Profiling`）**与**高速光模块数字光学监控（`DOM, Digital Optical Monitoring`）**的联动判读。

首先是`GPU`层面的“真假忙碌”甄别：新版`DCGM Exporter 4.10+`已将所有指标统一为国际单位制（`SI`，比例统一为`0.0 ~ 1.0`，字节为`bytes`，频率为`Hz`，降频时长为`s`）。当基础指标`DCGM_FI_DEV_GPU_UTIL_RATIO`高达`0.98`，但硬件计算管线指标`DCGM_FI_PROF_TENSOR_UTIL_RATIO`（半精度/FP8张量核心活跃比例）低于`0.10`且`DCGM_FI_PROF_DRAM_UTIL_RATIO`（`HBM`显存带宽活跃比例）同样低迷时，可直接断定计算核心正阻塞在跨卡或跨机集合通信等待内核中。

其次是`400G / 800G`高速光链路的物理层预警。如下图所示，智算中心参数网广泛采用带顶置一体式散热鳍片的`OSFP`高速光模块，单模块内部集成了多通道`PAM4 DSP`芯片与激光器阵列，满载功耗高达`10W ~ 16W`：

![高密AI交换机端口上方带顶置一体式散热鳍片与蓝色拉环的OSFP高速光模块实物特写](https://johng.cn/assets/images/hardware-osfp-transceiver-03dd634a243222c55d7c359e031c04b9.webp)

由于`PAM4`四电平调制对信噪比极其敏感，纤芯端面附着微米级灰尘、弯曲半径过小或模块激光器老化并不会立刻导致端口`Link Down`，而是先表现为**接收光功率（`Rx Power`）缓慢跌破`-6 dBm ~ -8 dBm`**、模块壳温逼近`70°C`红线以及纠错前误码率（`Pre-FEC BER`）指数级攀升。若不在监控层持续采集`DOM`光衰与`RoCEv2`无损队列暂停帧（如优先级`3`对应的`rx_prio3_pause`），单条劣化链路就会在千卡训练中引发周期性重传掉速。

将上述五维遥测数据统一写入`VictoriaMetrics`后，即可在`Grafana`中串联起如下五维立体总览大盘，在同一时间轴上直接戳穿“表层利用率`98.2%`翠绿假忙、实则张量核心跌至`8.4%`”的通信/存储阻塞现场：

![智算集群五维立体监控Grafana总览大盘：同屏对照表层GPU利用率与DCP张量核心真活跃率反差，联动宿主机内存与温控余量、RDMA光衰与PFC、并行存储元数据延迟及Volcano队列水位](https://johng.cn/assets/images/grafana-five-dimensional-dashboard-26cad7150296daed9f15c39adf5ee489.webp)

从大盘`14:25`时刻的联动拐点可以直观看出五维观测的价值：`DCGM_FI_DEV_GPU_UTIL_RATIO`依旧停在`0.98`，但`DCGM_FI_PROF_TENSOR_UTIL_RATIO`与`DRAM`带宽同步腰斩，且`GPU`温控余量仍高达`16.4°C`（直接排除过温降频）；向下扫一眼第三行，同一秒恰好出现光模块收光跌至`-7.8 dBm`、`PFC`暂停帧激增至`1.42k/s`与存储元数据`P99`飙升，值班团队无需逐机登录即可迅速锁定阻塞域。

## 基于Ubuntu 26.04落地五维遥测采集实战

下面以`Ubuntu 26.04 LTS`八卡计算节点（配备`8`张`NVIDIA GPU`与`8`张`ConnectX-7 / ConnectX-8`高速网卡）为例，落地低开销五维采集配置与边缘清洗规则。

### 配置DCGM Exporter 4.10双端口与SI剖析指标

在`DCGM Exporter 4.10+`中，官方定稿了`YAML v2`配置模型，并将健康探针拆至独立明文端口（`:9401/healthz`与`/readyz`），与`:9400/metrics`指标端口彻底解耦。在`Ubuntu 26.04 LTS`管理端创建采集配置清单`dcgm-exporter-v2-values.yaml`，按需开启`DCP`剖析、温控余量、降频时长与`ECC`/行重映射核心字段，避免盲目开启全部`136`项字段造成高基数浪费：

```yaml
# dcgm-exporter-v2-values.yaml —— DCGM Exporter 4.10+ 生产精炼采集配置
serviceMonitor:
  enabled: false # 统一由 vmagent 按节点分片抓取并设置 honorLabels: true
arguments:
  - "--config=/etc/dcgm-exporter/config.yaml"
extraConfigMapVolumes:
  - name: dcgm-v2-config
    configMap:
      name: dcgm-exporter-v2-cfg
```

对应的`config.yaml`（挂载至`/etc/dcgm-exporter/config.yaml`）核心定义如下：

```yaml
version: 2
server:
  listen: ":9400"
  listen_health: ":9401"
  max_concurrent_scrapes: 16
enrichment:
  kubernetes: true
  pod_uid: true
sources:
  kubernetes:
    kubelet_socket: /var/lib/kubelet/pod-resources/kubelet.sock
    pod_labels:
      enabled: true
      allow:
        - "^platform\\.ai/(job-id|team|pool)$"
metrics:
  - interval: 15s
    fields:
      - DCGM_FI_DEV_SM_CLOCK_HERTZ
      - DCGM_FI_DEV_GPU_TEMP_CELSIUS
      - DCGM_FI_DEV_MEMORY_TEMP_CELSIUS
      - DCGM_FI_DEV_GPU_TEMP_MARGIN_CELSIUS
      - DCGM_FI_DEV_BOARD_POWER_WATTS
      - DCGM_FI_DEV_GPU_THERMAL_THROTTLE_SECONDS_TOTAL
      - DCGM_FI_DEV_GPU_POWER_THROTTLE_SECONDS_TOTAL
      - DCGM_FI_DEV_GPU_UTIL_RATIO
      - DCGM_FI_DEV_FB_CAPACITY_BYTES
      - DCGM_FI_DEV_FB_USED_BYTES
      - DCGM_FI_DEV_PCIE_REPLAY_TOTAL
      - DCGM_FI_DEV_NVLINK_THROUGHPUT_BYTES_PER_SECOND
      - DCGM_FI_DEV_ROW_REMAP_UNCORRECTABLE_TOTAL
      - DCGM_FI_DEV_ROW_REMAP_FAILED
      - DCGM_FI_DEV_ECC_DBE_VOL_TOTAL
      - DCGM_FI_DEV_XID_ERROR
      - DCGM_FI_PROF_SM_UTIL_RATIO
      - DCGM_FI_PROF_TENSOR_UTIL_RATIO
      - DCGM_FI_PROF_DRAM_UTIL_RATIO
      - DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND
      - DCGM_FI_PROF_PCIE_RX_BYTES_PER_SECOND
```

在`Ubuntu 26.04 LTS`终端部署前，可直接使用内置无依赖校验命令验证配置合法性并检查探针输出：

```bash
# 1. 在 Ubuntu 26.04 节点离线校验 YAML v2 配置文件语法与字段名有效性
docker run --rm -v $(pwd)/config.yaml:/cfg.yaml:ro \
  nvcr.io/nvidia/k8s/dcgm-exporter:4.10.0-4.8.0-distroless \
  config validate --config=/cfg.yaml

# 2. 部署后在节点验证独立健康端口 (:9401) 与 SI 标准指标输出 (:9400)
curl -fsSL http://127.0.0.1:9401/readyz
curl -fsSL http://127.0.0.1:9400/metrics | grep -E "DCGM_FI_PROF_TENSOR_UTIL_RATIO|DCGM_FI_DEV_GPU_TEMP_MARGIN_CELSIUS" | head -n 4
```

### 采集RDMA无损流控计数器与光模块DOM光衰

对于节点后窗成排的高速计算与存储网卡，主机侧需同时暴露`RDMA`队列硬件计数器、`RoCEv2 PFC`暂停帧统计以及光模块`DOM`光学传感器数值。

![八卡智算服务器后窗右侧算力网卡仓实拍：竖向排列4张400Gb/s ConnectX-7单口OSFP网卡，需持续监控端口暂停帧、乱序重传与光模块收发光衰](https://johng.cn/assets/images/image-1-d81d5baeb637bb0adc880826976f2966.webp)

在`Ubuntu 26.04 LTS`计算节点上，一方面为`Node Exporter`启用`--collector.infiniband`与精简网卡过滤的`--collector.ethtool`，另一方面通过`systemd`定时任务每`30`秒调用`mlxlink`（或`ethtool -m`）将`8`张算力网卡的光模块收发光功率（`dBm`）、温度与纠错前误码率写入`Node Exporter`的`textfile_collector`目录，避免高频轮询`I2C`光模块总线引发固件锁竞争：

```bash
# /usr/local/bin/collect-rdma-dom.sh —— Ubuntu 26.04 节点低频安全采集 8 轨光模块 DOM 指标
#!/usr/bin/env bash
set -euo pipefail

OUT_DIR="/var/lib/node_exporter/textfile_collector"
TMP_FILE="${OUT_DIR}/rdma_optical_dom.prom.$$"
mkdir -p "${OUT_DIR}"

{
  echo "# HELP rdma_optic_rx_power_dbm Optical module per-lane minimum Rx power in dBm."
  echo "# TYPE rdma_optic_rx_power_dbm gauge"
  echo "# HELP rdma_optic_temp_celsius Optical module case temperature in Celsius."
  echo "# TYPE rdma_optic_temp_celsius gauge"
  echo "# HELP rdma_pfc_rx_prio3_pause_total Received PFC pause frames on lossless priority 3."
  echo "# TYPE rdma_pfc_rx_prio3_pause_total counter"

  for dev in /sys/class/infiniband/mlx5_*; do
    [[ -d "${dev}" ]] || continue
    hca="$(basename "${dev}")"
    # 通过 mlxlink JSON 输出提取模块温度与最低通道接收光功率
    dom_json="$(mlxlink -d "${hca}" -m --json 2>/dev/null || true)"
    if [[ -n "${dom_json}" ]]; then
      temp="$(jq -r '.result.output["Module Info"]["Temperature [C]"] // empty' <<<"${dom_json}" | awk '{print $1}')"
      rx_min="$(jq -r '.result.output["Module Info"]["Rx Power Current [dBm]"] // empty' <<<"${dom_json}" | tr ',' '\n' | awk 'NF{print $1}' | sort -n | head -n1)"
      [[ -n "${temp}" && "${temp}" != "N/A" ]] && echo "rdma_optic_temp_celsius{hca=\"${hca}\"} ${temp}"
      [[ -n "${rx_min}" && "${rx_min}" != "N/A" ]] && echo "rdma_optic_rx_power_dbm{hca=\"${hca}\"} ${rx_min}"
    fi

    # 若绑定了以太网口（RoCEv2 模式），提取无损队列 Priority 3 的 PFC 暂停帧与缓冲区丢包计数
    netdev="$(ls "${dev}/device/net" 2>/dev/null | head -n1 || true)"
    if [[ -n "${netdev}" ]]; then
      pfc_rx="$(ethtool -S "${netdev}" 2>/dev/null | awk '/rx_prio3_pause:/ {print $2}')"
      [[ -n "${pfc_rx}" ]] && echo "rdma_pfc_rx_prio3_pause_total{hca=\"${hca}\",netdev=\"${netdev}\"} ${pfc_rx}"
    fi
  done
} > "${TMP_FILE}"

mv "${TMP_FILE}" "${OUT_DIR}/rdma_optical_dom.prom"
```

在节点终端赋予执行权限并测试采集输出：

```bash
sudo chmod +x /usr/local/bin/collect-rdma-dom.sh
sudo /usr/local/bin/collect-rdma-dom.sh
cat /var/lib/node_exporter/textfile_collector/rdma_optical_dom.prom
```

### 部署vmagent一致性哈希分片与标签治理基线

为防止单实例抓取全群目标产生内存瓶颈，在集群部署`2 ~ 4`副本`vmagent`（通过`-promscrape.cluster.membersCount`与`-promscrape.cluster.memberNum`自动按一致性哈希均摊抓取目标），并在抓取`DCGM Exporter`时显式开启`honor_labels: true`（直接保留业务`pod`与`namespace`原名，避免被自动重命名为`exported_pod`）及无用高基数标签剔除：

```yaml
# vmagent-scrape-ai-cluster.yaml —— vmagent 边缘抓取与高基数防爆核心片段
global:
  scrape_interval: 15s

scrape_configs:
  - job_name: "dcgm-exporter"
    honor_labels: true
    kubernetes_sd_configs:
      - role: endpoints
        namespaces:
          names: ["gpu-operator"]
    relabel_configs:
      - source_labels: [__meta_kubernetes_service_name]
        regex: nvidia-dcgm-exporter
        action: keep
      - source_labels: [__meta_kubernetes_pod_node_name]
        target_label: node
    metric_relabel_configs:
      # 剔除瞬态高频变动且不参与聚合查询的冗余元数据标签，控制活跃序列基数
      - regex: "endpoint|service|job"
        action: labeldrop
```

## 总结

构建千卡智算集群的监控底座，核心在于打破通用主机监控的视野局限并守住高基数稳定性边界：

1. **按运维体量与存储路线理性选型时序架构**：小规模实验池短期观测可用单机`Prometheus`快速起步；强依赖对象存储做跨年冷归档的平台可依托`Thanos / Mimir`；而`VictoriaMetrics`集群部署轻量且无外部中间件依赖，从中小集群到千卡级大规模环境均可平滑落地，搭配`vmagent`边缘分片缓冲能在高压缩比下兼顾写入吞吐与运维简洁度。
2. **拉通五维正交遥测信号**：将宿主机`/dev/shm`与`NVMe`健康、`DCGM 4.10`国际单位制`DCP`微架构剖析指标、高速光模块`DOM`收发光衰与`RoCE PFC`暂停帧、并行存储客户端延迟及`Volcano`队列未调度缺口纳入统一时间轴，彻底终结“表层利用率满载实则通信空等”的假象。
3. **严控采集频率与标签基数**：对`I2C`光模块传感器采用`30`秒低频异步旁路落盘，对`Pod`自定义标签执行严格正则白名单准入，从源头杜绝高基数时间序列雪崩。

## 参考资料

- [NVIDIA DCGM Exporter: Official Repository & YAML v2 Configuration Guide](https://github.com/NVIDIA/dcgm-exporter)
- [NVIDIA Data Center GPU Manager (DCGM) Documentation](https://docs.nvidia.com/datacenter/dcgm/latest/user-guide/index.html)
- [VictoriaMetrics Cluster & vmagent Sharding Documentation](https://docs.victoriametrics.com/victoriametrics/cluster-victoriametrics/)
- [Prometheus Node Exporter: InfiniBand, Ethtool & Textfile Collectors](https://github.com/prometheus/node_exporter)
- [Thanos: Highly Available Prometheus Setup with Long-Term Storage](https://github.com/thanos-io/thanos)
- [Grafana Mimir: Horizontally Scalable Long-Term Storage for Prometheus](https://github.com/grafana/mimir)
- [Grafana: Open Source Observability & Visualization Platform](https://github.com/grafana/grafana)
- [Volcano: Cloud Native Batch Scheduling System & Metrics Reference](https://github.com/volcano-sh/volcano)
