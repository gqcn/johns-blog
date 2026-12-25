---
title: "78 | 智算网络可观测与叶脊拓扑大盘：交换机遥测、CMDB对齐与作业染色"
url: "https://johng.cn/ai/infra/ai-fabric-telemetry-and-leaf-spine-topology-dashboard"
markdown_url: "https://johng.cn/ai/infra/ai-fabric-telemetry-and-leaf-spine-topology-dashboard.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 六、稳定护航：全栈可观测性与千卡容错自愈研发 / 6.1 五维立体监控与全链路性能追踪"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-08"
updated: "2026-12-13"
description: "跨机训练降速时，仅靠主机网卡指标与扁平列表难以定界光衰、PFC风暴或跨脊拥塞。对比交换机遥测选型，贯通gNMI与UFM采集、双端对账及CMDB叶脊拓扑融合架构，基于Ubuntu 26.04与Go落地按作业染色诊断大盘。"
keywords: ["千卡集群实战", "智算网络可观测性", "交换机遥测采集", "gNMI流式遥测", "OpenConfig YANG", "SONiC网络监控", "gNMIc采集器", "NVIDIA UFM Telemetry", "RoCEv2拥塞监控", "ECN与PFC监控", "光模块光衰DOM", "叶脊物理拓扑大盘", "CMDB线缆矩阵", "Volcano HyperNode", "作业路径染色诊断", "Ubuntu 26.04实战"]
---

# 78 | 智算网络可观测与叶脊拓扑大盘：交换机遥测、CMDB对齐与作业染色

## 扁平监控盲区与跨机定界痛点

![交换机侧遥测采集选型、主机与交换机端到端双向对账及融合CMDB的叶脊物理拓扑作业染色大盘架构](https://johng.cn/assets/images/image-ed41cbc683a51e88e96217dbaac3e311.webp)

通过[智算集群五维监控架构与实践](https://johng.cn/ai/infra/five-dimensional-monitoring-tsdb-dcgm-and-rdma-telemetry)，平台已经掌握了宿主机侧高速`RDMA`网卡的`PFC`暂停帧与光模块`DOM`指标；同时，[智算硬件CMDB与节点池管控平台建设](https://johng.cn/ai/infra/ai-hardware-cmdb-and-node-pool-lifecycle-platform)也沉淀了覆盖机房机柜、叶脊交换机与端口连线的五级线缆台账。然而，当一座满载运行多机分布式训练的千卡集群爆发集合通信降速告警时，仅凭主机侧指标与扁平`Grafana`表格依然会迅速撞上两道观测盲区：

- **只看主机侧“单眼失明”，难以区分拥塞肇事点与受害者**：主机网卡只能反映自己收到了`PFC`暂停帧或出现缓冲区丢包，却看不清这究竟源于本机光纤端面污染、同台叶交换机（`Leaf`）其他下联端口引发的队列积压连锁阻塞，还是跨可扩展单元（`SU`）上行链路在脊交换机（`Spine`）处爆发的哈希极化冲突与`ECN`显式拥塞标记飙升；
- **扁平节点列表丢失物理空间坐标**：面对一个跨越`64`卡甚至`512`卡的训练作业，传统监控表格只能罗列一长串孤立的主机名与网卡号，值班工程师无法一眼看清“受损作业究竟占用了哪几台叶交换机、哪几条同轨端口，异常告警是否收敛在同一支光纤或同一台上行脊交换机上”。

要将跨机通信瓶颈的定界耗时从数十分钟手工翻查布线表压缩至秒级，基础设施可观测平台必须先补齐**交换机侧遥测采集**实现“主机网卡 ↔ 交换机端口”双向对账，再将四路数据拼回机房真实的**叶脊物理拓扑与作业染色诊断大盘**。

## 交换机侧遥测采集架构选型对比

在千卡同轨胖树（`Rail-Optimized Fat-Tree`）参数计算网中，数十台高密无损交换机分列叶层（`Leaf`）与脊层（`Spine`），每台交换机前面板密集排布数十个`400G / 800G OSFP`高速光口，承载着全集群的`AllReduce / AllToAll`跨机集合通信流量：

![面向大规模AI参数计算网的高密无损交换机实物：前面板密集排布64个高速OSFP光模块端口，需在平台大盘中将交换机物理端口与下联GPU轨道及在途训练作业实时映射关联](https://johng.cn/assets/images/image-4-5f8b3d561af119df5743cf1a86fa8092.webp)

围绕如何低开销、高粒度地把这些交换机端口的队列拥塞、误码与光模块传感数据汇聚到时序监控底座，业界主要演化出三类采集路线：

### 传统SNMP轮询采集架构

通过`SNMP Exporter`按固定周期向交换机管理口轮询标准`IF-MIB`等`OID`树，获取端口收发字节、错包与接口`Up / Down`状态。

- **架构特点**：历史兼容性极广，几乎所有厂商的传统网管交换机均可零改造接入；但采用逐表串行拉取模型，面对百台`64`口高密交换机时单轮采样动辄耗时`30 ~ 60`秒且容易推高交换机管理面`CPU`负载，同时标准`MIB`普遍缺失`RoCEv2`队列级`ECN`标记、优先级`PFC`水线以及多通道`PAM4`光模块细分`DOM`诊断项。
- **适用场景**：**机房带外管理网（`OOB`）或低速普通业务接入交换机的基础端口存活与流量监控**。

### 基于gNMI与OpenConfig的流式遥测架构

面向运行开源网络操作系统[**`SONiC`**](https://github.com/sonic-net/SONiC)或支持[**`OpenConfig`**](https://github.com/openconfig/public) `YANG`标准数据模型的无损以太网交换机，采用基于`gRPC / HTTP2`的`gNMI`协议，由边缘流式采集器[**`gNMIc`**](https://github.com/openconfig/gnmic)统一订阅交换机接口计数、输出队列`QoS / ECN / PFC`与光模块`DOM`路径，再就地转暴露为`Prometheus / VictoriaMetrics`抓取端点或远程写入流。

- **架构特点**：长连接流式推送显著降低交换机控制面轮询开销，支持`5 ~ 15`秒级高频捕捉微突发队列拥塞与`ECN / PFC`异动，且`OpenConfig`路径模型厂商中立，便于异构交换机统一纳管；代价是不同厂商`SONiC`发行版在部分`QoS`队列键名与光模块组件命名上可能存在细微方言差异，投产前需对目标机型做一次`YANG`路径验证与字段映射。
- **适用场景**：**采用`RoCEv2`无损以太网且交换机支持`SONiC`或`OpenConfig gNMI`接口的大规模智算参数计算网**。

### InfiniBand专网UFM Telemetry采集架构

在基于`NVIDIA Quantum`交换机构建的`InfiniBand`专网中，无需逐台登录交换机编写抓取脚本，直接由子网管理侧的`NVIDIA UFM Telemetry`统一汇聚全网交换机端口与计算节点`HCA`的物理误码（如`Symbol Error`、`Link Downed`）、端口发送等待拥塞计数（`Xmit Wait`）、吞吐速率与光缆诊断指标，并原生以`Prometheus`格式对外暴露双频采样端点：

- **架构特点**：与`InfiniBand`子网管理器（`OpenSM`）天然耦合，自带全网`GUID`与端口拓扑映射，主遥测实例（默认端口`:9001`）以高频周期（如`30s`）输出约`30`项核心吞吐、误码与拥塞指标，辅遥测实例（默认端口`:9002`）以低频周期（如`300s`）输出约`120`项深度诊断计数，兼顾实时性与存储成本；但架构强绑定`InfiniBand`专网与商业`UFM`套件，无法用于通用以太网交换机。
- **适用场景**：**采用`InfiniBand`组网并部署`UFM`管控平面的大规模智算集群**。

### 三类方案横向对比与选型定位

三类交换机侧遥测采集路线的关键工程维度对照如下：

| 评估维度 | 传统`SNMP`轮询 | **`gNMI / OpenConfig`（`gNMIc`）** | **`NVIDIA UFM Telemetry`** |
| :---: | :---: | :---: | :---: |
| **传输协议与采集粒度** | `UDP`表轮询（通常`30 ~ 60s`） | **`gRPC`流式订阅（`5 ~ 15s`）** | **子网统一汇聚（双频`30s / 300s`）** |
| **无损拥塞与光衰可见度** | 弱（缺细粒度`ECN / PFC`与多通道`DOM`） | **强（接口、`QoS`队列、光模块全覆盖）** | **强（`Xmit Wait`、符号误码、全网光缆）** |
| **交换机管理面开销** | 较高（高频拉取易冲高交换机`CPU`） | **低（推送/增量订阅，控制面压力小）** | **低（子网管理平面集中采集）** |
| **典型适用场景** | **带外管理网与老旧通用接入网** | **`RoCEv2`无损以太网与`SONiC`架构** | **`InfiniBand`专网与`UFM`管控集群** |

在真实智算中心中，这三类方案往往按网络平面并存互补：带外管理网沿用`SNMP`，`RoCEv2`参数计算网通过`gNMIc`采集`SONiC / OpenConfig`流式遥测，`InfiniBand`专网直接接入`UFM Telemetry`双频端点，最终全部汇入[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)形成统一时序视图。

## 端到端双向对账与叶脊拓扑融合架构

### 主机网卡与交换机端口双向对账判据

打通交换机侧遥测后，最具排障价值的工程实践并不是孤立展示交换机折线图，而是把**主机侧`HCA`网卡指标**与**对端交换机下行口指标**并排挂在同一条物理连线边上执行**双向对账**。通过比对链路两端信号的不对称特征，值班系统可以在数秒内把模糊的“通信降速”精准分类为四类明确根因：

| 故障定界类别 | 主机侧网卡（`HCA`）关键特征 | 交换机侧端口（`Leaf / Spine`）关键特征 | 根因定位与处置动作 |
| :---: | :--- | :--- | :--- |
| **① 单条光链路光衰或端面污染** | 主机侧`Rx Power`跌破`-9 dBm`或`Pre-FEC BER`激增（对端发正常） | 交换机对应下行口`Rx Power`同步劣化或单边出现`CRC / Symbol Error` | 锁定该条光纤跳线或其中一端`OSFP`光模块劣化，直接生成物理换线/清洁工单 |
| **② 单机接收慢引发`PFC`外溢** | 目标主机持续向外发送`tx_prio3_pause`且伴随`rx_out_of_buffer` | 叶交换机该下行口持续收到`PFC`暂停帧并产生发送队列积压，连累同`Leaf`邻居 | 识别出“真正肇事者”并非全群健康卡，而是该宿主机`PCIe`阻塞或网卡异常，定向隔离排障 |
| **③ 同叶交换机局部汇聚拥塞** | 同`Leaf`下多台节点`Tensor`利用率同步骤降，均收到`PFC`或`ECN`回包 | 该`Leaf`多个下联端口队列水位与`ECN`标记率攀升，但上行`Spine`口负载平稳 | 聚焦同`SU`局部集合通信热点或同机柜多任务混跑争抢，排查调度混部隔离策略 |
| **④ 跨脊上行链路冲突拥塞** | 跨`SU`节点通信等待拉长，本机光功率与单口错误计数全绿 | `Leaf → Spine`上行口`ECN`标记率与队列丢包/等待集中爆发 | 定位作业被拆散在多个`SU`引发跨脊哈希极化，回查`Volcano HyperNode`聚拢约束或`RoCEv2`均衡配置 |

### 四源融合的叶脊拓扑数据模型

围绕“如何在`10`秒内直观呈现上述双向对账结果”，平台大盘建设存在两类思路：

- **纯通用`Grafana`静态面板**：仅按主机名或交换机名堆叠折线图，开发门槛低，但缺少动态的`Job → Pod (Rank) → GPU / NIC → Leaf Port → Spine`空间连线，定位跨机拥塞仍需运维手工翻查线缆台账；
- **控制面拓扑融合交互大盘（大仓`apps/backend/internal/service/observability`）**：在平台后端将四路异构数据源按`15`秒滑动窗口在内存咬合装配成带健康状态与诊断标签的物理拓扑图：
  1. **静态物理连线骨架**：读取智算`CMDB`经`LLDP / ibnetdiscover`实测对账校验的五级线缆矩阵，锁定每台主机每轨网卡对应的精确叶交换机与端口号；
  2. **逻辑性能域树**：同步[**`Volcano`**](https://github.com/volcano-sh/volcano) `HyperNode`树，明确各叶交换机归属的`SU`边界与上联脊交换机组；
  3. **活跃作业落位快照**：由控制面精简版`Informer`实时维护`Job → Pod (Rank) → Node & Rail`映射表；
  4. **双端实时遥测流**：批量查询`VictoriaMetrics`，一次性拉取主机侧（`Tensor`利用率、主机光衰、`PFC`发包）与交换机侧（端口光衰、`ECN`标记率、`PFC`收包、`Xmit Wait`）指标向量。

### 按作业与按轨道染色交互视图设计

完成四源内存咬合后，前端拓扑画布支持三种高频排障切换模式：**按作业染色（`Job-Overlay Coloring`）**、**按同轨切片（`Rail 0 ~ 7`隔离视图）**以及**全网光衰/拥塞热力图**。下图展示了运维人员选中降速训练任务`pretrain-70b`后，画布自动置灰无关机器并双向标红劣化链路的诊断视图：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 480, "nodeSpacing": 18, "rankSpacing": 42, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph SpineLayer ["<span style='white-space:nowrap'><b>顶层脊交换机组（Spine Group · 跨 SU 上行 ECN 与队列观测）</b></span>"]
        direction LR
        SP1["<b>Spine-R0-01</b><br/>上行吞吐正常 · ECN 标记率 0.02%"] --- SP2["<b>Spine-R0-02</b><br/>上行吞吐正常 · 零丢包"]
    end

    subgraph LeafLayer ["<span style='white-space:nowrap'><b>中层同轨叶交换机（Leaf Switch · 对应 Volcano HyperNode 性能域）</b></span>"]
        direction LR
        LF1["<b>Leaf-SU1-Rail0</b><br/>Port 1~16 上行平稳<br/>Port 7 Rx -9.6 dBm · 收 PFC 激增!"] --- LF2["<b>Leaf-SU2-Rail0</b><br/>Port 1~16 全绿无拥塞"]
    end

    subgraph NodeLayer ["<span style='white-space:nowrap'><b>底层计算节点与在途作业染色视图（选中 pretrain-70b 一键高亮）</b></span>"]
        direction LR
        N1["<b>gpu-node-07 (GPU0 / mlx5_0)</b><br/>pretrain-70b Rank-0<br/>主机 Rx -9.4 dBm · 发 PFC 飙升!"]
        N2["<b>gpu-node-08 (GPU0 / mlx5_0)</b><br/>pretrain-70b Rank-8<br/>Tensor 活跃率被动跌至 9%"]
        N3["<b>gpu-node-21 (GPU0 / mlx5_0)</b><br/>pretrain-70b Rank-16<br/>跨 Spine 等待同步屏障"]
    end

    SP1 & SP2 <==> LF1 & LF2
    LF1 <==>|"双向光衰 + PFC 风暴标红"| N1
    LF1 <==> N2
    LF2 <==> N3

    classDef ok fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef warn fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef err fill:#FEF2F2,stroke:#DC2626,stroke-width:2px,color:#991B1B;
    class SP1,SP2,LF2 ok;
    class N2,N3 warn;
    class LF1,N1 err;
```

借助这一宏观拓扑大盘，`SRE`能够第一时间形成清晰判断：如果画布上某条物理连线已经双向标红（如上图`gpu-node-07`与`Leaf-SU1-Rail0 Port 7`），直接按光衰或单口异常处置；若全网叶脊物理拓扑与双端光链路均呈绿色健康、作业却依然出现迭代步抖动，则顺理成章下钻进入[分布式训练通信追踪与毛刺剖析](https://johng.cn/ai/infra/distributed-training-nccl-profiler-and-ebpf-jitter-analysis)，借助`NCCL Profiler Plugin`与`eBPF`探针捕获微秒级宿主机调度抢占与瞬态重传毛刺。

## Ubuntu 26.04交换机遥测与大盘实现

下面在`Ubuntu 26.04 LTS`监控采集节点与平台控制面大仓中，依次落地`RoCEv2`交换机`gNMIc`采集、`InfiniBand UFM`双频抓取以及控制面双向对账与作业染色核心代码。

### 部署gNMIc采集SONiC交换机流式指标

在`Ubuntu 26.04 LTS`边缘采集节点部署`gNMIc`，通过`OpenConfig YANG`路径订阅`SONiC`叶脊交换机的端口计数器、输出队列`QoS / ECN`状态与光模块`DOM`传感数值，并经内置`prometheus`输出端口`:9804/metrics`供`vmagent`统一抓取：

```yaml
# /etc/gnmic/sonic-fabric.yaml —— 订阅 SONiC 叶脊交换机接口、QoS 拥塞与光模块 DOM 遥测
targets:
  leaf-su1-rail0:
    address: "10.200.1.11:8080"
    username: "telemetry"
    password: "${GNMI_SWITCH_PASS}"
    tls-ca: "/etc/gnmic/certs/switch-ca.pem"
    encoding: json_ietf
  spine-r0-01:
    address: "10.200.0.11:8080"
    username: "telemetry"
    password: "${GNMI_SWITCH_PASS}"
    tls-ca: "/etc/gnmic/certs/switch-ca.pem"
    encoding: json_ietf

subscriptions:
  fabric-counters:
    paths:
      - /interfaces/interface/state/counters
      - /qos/interfaces/interface/output/queues/queue/state
    stream-mode: sample
    sample-interval: 15s
    heartbeat-interval: 60s
  optic-dom:
    paths:
      - /components/component/transceiver/state
    stream-mode: sample
    sample-interval: 30s

outputs:
  prom-out:
    type: prometheus
    listen: ":9804"
    path: "/metrics"
    metric-prefix: "switch_gnmi"
    expiration: 90s
```

在`Ubuntu 26.04 LTS`终端上线前，可先使用`gnmic get`单次核验目标`SONiC`交换机对应`OpenConfig`路径返回结构，确认字段无厂商方言偏差后再启动常驻订阅：

```bash
# 1. 离线探查 SONiC 交换机单口 QoS 队列与光模块 DOM 路径可达性
gnmic -a 10.200.1.11:8080 -u telemetry -p "${GNMI_SWITCH_PASS}" --tls-ca /etc/gnmic/certs/switch-ca.pem \
  get --path "/qos/interfaces/interface[interface-id=Ethernet7]/output/queues/queue/state" \
      --path "/components/component[name=Ethernet7]/transceiver/state/input-power"

# 2. 启动常驻流式采集并验证本地 Prometheus 输出端点 (:9804)
gnmic --config /etc/gnmic/sonic-fabric.yaml subscribe &
curl -fsSL http://127.0.0.1:9804/metrics | grep -E "switch_gnmi.*(input_power|dropped|ecn|counters)" | head -n 6
```

### 对接InfiniBand UFM双频遥测端点

对于`InfiniBand`专网集群，在`vmagent`抓取配置中同时对接`UFM Telemetry`的高频主实例（`:9001`）与低频辅实例（`:9002`），分别承载实时拥塞告警与长周期光缆诊断：

```yaml
# vmagent-scrape-ufm.yaml —— 分频抓取 NVIDIA UFM Telemetry 主辅 Prometheus 端点
scrape_configs:
  - job_name: "ufm-telemetry-primary"
    scrape_interval: 30s
    metrics_path: "/metrics"
    static_configs:
      - targets: ["ufm-telemetry.fabric.internal:9001"]
        labels:
          fabric_type: "infiniband"
          tier: "primary"

  - job_name: "ufm-telemetry-secondary"
    scrape_interval: 300s
    metrics_path: "/metrics"
    static_configs:
      - targets: ["ufm-telemetry.fabric.internal:9002"]
        labels:
          fabric_type: "infiniband"
          tier: "secondary"
```

在`Ubuntu 26.04 LTS`运维终端，可直接通过`curl`核验主辅端口连通性与关键拥塞/误码字段输出：

```bash
# 核验 UFM 主遥测端口 (:9001) 的端口发送等待拥塞 (XmitWait) 与符号误码计数
curl -fsSL "http://ufm-telemetry.fabric.internal:9001/metrics" | grep -E "PortXmitWait|SymbolErrorCounter" | head -n 6
```

### 控制面叶脊双向对账与作业染色参考实现

下面给出平台大仓`apps/backend/internal/service/observability/topology_overlay.go`中（基于`Go 1.27+`），融合`CMDB`物理连线、活跃作业落位以及主机侧与交换机侧双向遥测数据，完成**按作业/按轨道染色过滤与四类根因自动初判**的核心参考实现：

```go
// apps/backend/internal/service/observability/topology_overlay.go —— 叶脊拓扑双向对账与作业染色参考实现
package observability

type LinkRootCause string

const (
	RootCauseHealthy        LinkRootCause = "healthy"
	RootCauseOpticalDegrade LinkRootCause = "optical_degraded"
	RootCauseHostPFCStorm   LinkRootCause = "host_pfc_storm"
	RootCauseLeafCongestion LinkRootCause = "leaf_congestion"
	RootCauseSpineUplink    LinkRootCause = "spine_uplink_congestion"
)

type CMDBCableEdge struct {
	HostName   string `json:"hostName"`
	HCADevice  string `json:"hcaDevice"`  // 如 mlx5_0
	RailIndex  int    `json:"railIndex"`  // 0~7 对应八轨
	SUName     string `json:"suName"`     // 所属可扩展单元，映射 Volcano HyperNode
	LeafSwitch string `json:"leafSwitch"` // CMDB 实测对账确认的上联叶交换机
	SwitchPort string `json:"switchPort"` // 如 Ethernet7
	SpineGroup string `json:"spineGroup"` // 上联脊交换机组
}

type HostRailTelemetry struct {
	TensorUtil    float64 // 同轨 GPU Tensor 核心活跃度 (0~1)
	HostRxDBm     float64 // 主机侧光模块最低通道接收光功率 (dBm)
	HostPFCTxRate float64 // 主机向外发送 PFC 暂停帧速率 (frames/s)
	RxOutOfBuffer float64 // 主机网卡接收缓冲溢出速率
}

type SwitchPortTelemetry struct {
	SwitchRxDBm      float64 // 交换机下行口接收光功率 (dBm)
	SwitchPFCRxRate  float64 // 交换机下行口收到的 PFC 暂停帧速率 (frames/s)
	SwitchECNRate    float64 // 下行口 ECN 显式拥塞标记率 (0~1)
	SpineUplinkECN   float64 // 该 Leaf 上联 Spine 端口组最高 ECN 标记率 (0~1)
	PortXmitWaitRate float64 // InfiniBand 端口发送等待计数增速（IB 制式）
}

type DiagnosedTopologyEdge struct {
	CMDBCableEdge
	JobID          string        `json:"jobId,omitempty"`
	TensorUtil     float64       `json:"tensorUtil"`
	HostRxDBm      float64       `json:"hostRxDbm"`
	SwitchRxDBm    float64       `json:"switchRxDbm"`
	HostPFCTxRate  float64       `json:"hostPfcTxRate"`
	SwitchECNRate  float64       `json:"switchEcnRate"`
	SpineUplinkECN float64       `json:"spineUplinkEcn"`
	Severity       string        `json:"severity"`  // healthy | degraded | critical
	RootCause      LinkRootCause `json:"rootCause"` // 双向对账自动初判结论
}

type JobTopologyView struct {
	FilterJobID   string                  `json:"filterJobId,omitempty"`
	FilterRail    int                     `json:"filterRail"` // -1 表示全轨
	Edges         []DiagnosedTopologyEdge `json:"edges"`
	CriticalCount int                     `json:"criticalCount"`
	DegradedCount int                     `json:"degradedCount"`
	PrimarySuspect string                 `json:"primarySuspect,omitempty"`
}

// BuildJobTopologyOverlay 咬合 CMDB 线缆矩阵、作业落位表与双端遥测，输出染色拓扑视图
func BuildJobTopologyOverlay(
	cables []CMDBCableEdge,
	hostToJob map[string]string,
	hostMetrics map[string]HostRailTelemetry,     // key: hostName + "/" + hcaDevice
	switchMetrics map[string]SwitchPortTelemetry, // key: leafSwitch + "/" + switchPort
	filterJobID string,
	filterRail int,
) JobTopologyView {
	view := JobTopologyView{
		FilterJobID: filterJobID,
		FilterRail:  filterRail,
		Edges:       make([]DiagnosedTopologyEdge, 0, len(cables)),
	}
	for _, c := range cables {
		jobID := hostToJob[c.HostName]
		if filterJobID != "" && jobID != filterJobID {
			continue // 按作业染色过滤：仅保留目标分布式作业跨越的节点与叶脊链路
		}
		if filterRail >= 0 && c.RailIndex != filterRail {
			continue // 按同轨切片过滤：隔离排查单条 Rail 0~7 通信平面
		}

		hm := hostMetrics[c.HostName+"/"+c.HCADevice]
		sm := switchMetrics[c.LeafSwitch+"/"+c.SwitchPort]
		sev, cause := diagnoseLinkRootCause(hm, sm)

		edge := DiagnosedTopologyEdge{
			CMDBCableEdge:  c,
			JobID:          jobID,
			TensorUtil:     hm.TensorUtil,
			HostRxDBm:      hm.HostRxDBm,
			SwitchRxDBm:    sm.SwitchRxDBm,
			HostPFCTxRate:  hm.HostPFCTxRate,
			SwitchECNRate:  sm.SwitchECNRate,
			SpineUplinkECN: sm.SpineUplinkECN,
			Severity:       sev,
			RootCause:      cause,
		}
		if sev == "critical" {
			view.CriticalCount++
			if view.PrimarySuspect == "" {
				view.PrimarySuspect = c.LeafSwitch + ":" + c.SwitchPort + " <-> " + c.HostName + ":" + c.HCADevice + " (" + string(cause) + ")"
			}
		} else if sev == "degraded" {
			view.DegradedCount++
		}
		view.Edges = append(view.Edges, edge)
	}
	return view
}

// diagnoseLinkRootCause 联合比对主机 HCA 与交换机端口双端遥测，区分四类典型故障根因
func diagnoseLinkRootCause(h HostRailTelemetry, s SwitchPortTelemetry) (string, LinkRootCause) {
	// 1. 物理层光衰优先定界：任意一端接收光功率跌破红线，优先判定物理光纤或光模块故障
	if (h.HostRxDBm != 0 && h.HostRxDBm < -9.0) || (s.SwitchRxDBm != 0 && s.SwitchRxDBm < -9.0) {
		return "critical", RootCauseOpticalDegrade
	}
	// 2. 单机慢接收引发 PFC 外溢：主机侧持续向交换机发 PFC 且伴随本机缓冲溢出
	if h.HostPFCTxRate > 500 && s.SwitchPFCRxRate > 500 && h.RxOutOfBuffer > 0 {
		return "critical", RootCauseHostPFCStorm
	}
	// 3. 跨脊上行拥塞：Leaf 上联 Spine 的 ECN 显著高于下联口
	if s.SpineUplinkECN > 0.05 && s.SpineUplinkECN > s.SwitchECNRate*2 {
		return "degraded", RootCauseSpineUplink
	}
	// 4. 同叶交换机局部队列拥塞（含 IB XmitWait 激增）
	if s.SwitchECNRate > 0.05 || s.PortXmitWaitRate > 1000 {
		return "degraded", RootCauseLeafCongestion
	}
	if (h.HostRxDBm != 0 && h.HostRxDBm < -7.0) || (s.SwitchRxDBm != 0 && s.SwitchRxDBm < -7.0) {
		return "degraded", RootCauseOpticalDegrade
	}
	return "healthy", RootCauseHealthy
}
```

## 总结

建设面向大规模智算网络的可观测性与物理拓扑诊断大盘，核心在于打破主机侧单眼视角与扁平机器列表的局限：

1. **按网络制式补齐交换机侧流式遥测**：`RoCEv2`参数网采用`gNMI / OpenConfig`配合`gNMIc`实现秒级队列`ECN / PFC`与光模块`DOM`订阅，`InfiniBand`专网通过`UFM Telemetry`双频端点（`:9001 / :9002`）分层拉取拥塞与深度误码计数，补齐端到端观测拼图。
2. **用双向对账与作业染色实现秒级空间定界**：在平台控制面按`15`秒窗口咬合智算`CMDB`线缆矩阵、`Volcano HyperNode`、活跃作业落位与主交双端遥测，支持一键按作业或按同轨高亮渲染，直接区分单纤光衰、单机`PFC`外溢、同叶热点与跨脊拥塞，为后续微观通信毛刺剖析精准圈定排障靶点。

## 参考资料

- [OpenConfig gNMIc: gNMI CLI Client & Streaming Telemetry Collector](https://github.com/openconfig/gnmic)
- [OpenConfig Public YANG Data Models (`interfaces`, `qos`, `platform-transceiver`)](https://github.com/openconfig/public)
- [SONiC: Software for Open Networking in the Cloud](https://github.com/sonic-net/SONiC)
- [NVIDIA Networking Documentation: UFM Telemetry & InfiniBand Monitoring](https://docs.nvidia.com/networking/)
- [Volcano: Cloud Native Batch Scheduling System & HyperNode Topology](https://github.com/volcano-sh/volcano)
- [VictoriaMetrics: Cluster Architecture & MetricsQL Reference](https://github.com/VictoriaMetrics/VictoriaMetrics)
