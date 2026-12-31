---
title: "78 | 智算网络可观测与叶脊拓扑大盘：交换机遥测、CMDB对齐与作业染色"
url: "https://johng.cn/ai/infra/ai-fabric-telemetry-and-leaf-spine-topology-dashboard"
markdown_url: "https://johng.cn/ai/infra/ai-fabric-telemetry-and-leaf-spine-topology-dashboard.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 六、稳定护航：全栈可观测性与千卡容错自愈研发 / 6.1 五维立体监控与全链路性能追踪"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-08"
updated: "2026-12-25"
description: "跨机训练降速时，仅靠通用网卡监控难以定界光衰、堵车倒灌或无损破功。系统拆解RoCEv2与InfiniBand核心指标及逐项判读口径，对比交换机遥测选型，贯通主交对账与叶脊染色大盘，基于Ubuntu 26.04与Go落地。"
keywords: ["千卡集群实战", "智算网络可观测性", "RDMA网络可观测", "RoCEv2关键指标", "InfiniBand关键指标", "Pre-FEC BER", "DCQCN CNP", "ECMP均衡监控", "PFC暂停时长", "hw_counters", "PortXmitWait", "PortXmitDiscards", "SymbolErrorCounter", "交换机缓存水位", "交换机遥测采集", "gNMI流式遥测", "OpenConfig YANG", "SONiC网络监控", "gNMIc采集器", "NVIDIA UFM Telemetry", "RoCEv2拥塞监控", "ECN与PFC监控", "光模块光衰DOM", "叶脊物理拓扑大盘", "CMDB线缆矩阵", "Volcano HyperNode", "作业路径染色诊断", "Ubuntu 26.04实战"]
---

# 78 | 智算网络可观测与叶脊拓扑大盘：交换机遥测、CMDB对齐与作业染色

## 跨机通信排障盲区与网络观测目标

![智算网络四层核心指标与RoCEv2及InfiniBand关键信号、三类交换机遥测选型对比、五类主交双向对账判据与融合CMDB的叶脊作业染色大盘架构](https://johng.cn/assets/images/image-c266de8cd19b7db729d8ab3752ce6388.webp)

通过[智算集群五维监控架构与实践](https://johng.cn/ai/infra/five-dimensional-monitoring-tsdb-dcgm-and-rdma-telemetry)，平台已经具备宿主机侧基础监控采集能力；同时，[智算硬件CMDB与节点池管控平台建设](https://johng.cn/ai/infra/ai-hardware-cmdb-and-node-pool-lifecycle-platform)也沉淀了覆盖机房机柜、叶脊交换机与端口连线的五级线缆台账。但千卡分布式训练与大规模并行存储的数据面全部绕过操作系统`TCP/IP`协议栈，运行在`RoCEv2`或`InfiniBand`两套`RDMA`无损网络之上；只要训练在满载运行时爆发跨机通信降速，仅靠宿主机基础监控和扁平的[`Grafana`](https://github.com/grafana/grafana)列表，值班团队依然会迅速撞上三道观测盲区：

- **缺`RDMA`端网指标体系，看不懂协议层真实病根**：常规网络看板只展示接口通断与平均带宽，既看不见`RoCEv2`下的`DCQCN`软调速闭环、`PFC`暂停时长占比与`QP`传输层重传超时，也看不见`InfiniBand`下的信用流控等待周期（`PortXmitWait`）、符号误码升级链与上游坏包传递标记，导致告警要么漏报、要么误判根因；
- **只看主机侧如同“单眼失明”，分不清堵车源头与无辜受害者**：把整张参数计算网想成一座城市的高速路网，只盯着宿主机网卡就像只站在自家小区门口向外看——你只知道门口被叫停了（收到`PFC`暂停帧或`PortXmitWait`飙升）或收包队列溢出了，却看不清堵点究竟是自家光纤光衰、同台叶交换机下另一台慢主机憋满共享缓存引发的**堵车倒灌**，还是跨可扩展单元（`SU`）上行到脊交换机（`Spine`）时多条大流量撞进同一条上行链路；
- **扁平节点列表像没有地图的纯文字路况表**：面对跨越`64`卡甚至`512`卡的训练作业，传统表格只能罗列孤立的主机名与网卡名，工程师无法一眼看清变慢的作业占用了哪几台叶交换机、哪几条计算轨道，以及满屏告警是否恰好汇聚在同一支光纤或同一台脊交换机上。

要想把跨机网络故障的定位耗时从数十分钟手工翻查布线表压缩至十秒以内，智算网络可观测体系需要按四个递进环节逐层打通：**先按`RoCEv2`与`InfiniBand`两套`RDMA`制式建立完整的四层指标概览与逐项判读口径**，再**补齐交换机侧流式遥测采集**，接着用**“主机网卡 ↔ 交换机端口”双向对账**准确分责，最后把端网指标拼回机房真实的**叶脊物理拓扑与双制式诊断大盘**。

## 智算网络可观测的核心指标体系

通用业务集群的网络监控往往只盯“通不通”和“跑了多少带宽”，但千卡训练对丢包、单链路降速和微秒级抖动极其敏感——几百张卡步调一致地做`AllReduce`同步时，**哪怕全网只有一条光纤发生轻微误码重传，或者一个上行端口发生几毫秒缓存溢出，整场训练都会被迫放慢脚步等这条慢链路**。

因此，`RDMA`智算网络可观测不能零散堆砌计数器，而应把**主机侧网卡（`HCA`）**与**交换机侧端口**的信号自底向上划分为**四个观测层级**，并在该统一框架下分别厘清`RoCEv2`与`InfiniBand`各自的关键指标定义、采集路径、换算口径与排障指向。

### 四层网络观测框架与拥塞演进路径

无论底层采用`RoCEv2`无损以太网还是`InfiniBand`专网，端到端网络体检都遵循同一套自底向上的四层排障逻辑：

1. **物理与光链路层（路基与光信号）**：盯光模块`DOM`传感（收发光功率、壳温及偏置电流——**偏置电流异常爬升**常早于掉光预警激光器老化）、两级误码（纠错前误码是芯片仍能兜住的提前预警，纠错后误码与`CRC / Symbol Error`是必须严格盯防的红线）以及端口重训闪断与隐性降速（严防`400G`坏掉一条通道后悄然降成`300G / 200G`却不报错）。
2. **流量与路由均衡层（路网跑满没、偏不偏科）**：看端口线速利用率、同机八轨吞吐是否对称（单轨长期掉队即定向排查该轨），以及同台叶交换机上行口的**峰值/均值偏斜比**——专门揪出“上行总利用率仅`40%`，但少数口因哈希撞车已打满`98%`”的`ECMP`极化或路由失衡问题。
3. **无损流控与拥塞层（轻点刹、急死刹与真丢包）**：`RDMA`无法容忍常规丢包重传，拥塞按三步演进——先由`ECN / CNP`（`RoCEv2`）或`PortXmitWait`（`InfiniBand`）触发**软调速点刹**（温和增长属健康）；压不住则触发`PFC`暂停帧**急刹车**或信用持续停顿；缓存彻底打穿后出现**队列丢包与硬件弃包**，即无损破功。
4. **传输层异常与缓存微突发层（看穿均值低、定界网络还是主机慢）**：一方面用交换机**队列与共享缓存峰值水位**看穿“15秒均值带宽仅`30%`，几毫秒内却瞬间把缓存灌满”的微突发；另一方面结合宿主机`RDMA / QP`传输层计数器区分真丢包重传、乱序与接收端主机软件慢。

下图将四层信号与无损网络从“物理隐患”到“软硬流控”再到“无损破功与`QP`重传”的演进链条串成统一诊断视图：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 34, "padding": 12, "subGraphTitleMargin": {"top": 10, "bottom": 14}}}}%%
flowchart LR
    S0["<b>① 物理与光链路隐患</b><br/>Rx 光衰 / 偏置电流爬升<br/>Pre-FEC / Raw BER 升高<br/>SymbolError / LinkRecovery"] ==>|"劣化击穿纠错"| S3
    S1["<b>② 轻度拥塞 · 软点刹</b><br/>缓存水线微升 · ECMP 偏斜<br/>RoCE: ECN + np/rp_cnp 闭环<br/>IB: PortXmitWait 温和增长"] ==>|"软调速压不住<br/>或 ECN 未生效"| S2["<b>③ 中度拥塞 · 硬刹车</b><br/>RoCE: PFC 暂停时长飙升<br/>触发堵车倒灌 / Watchdog<br/>IB: PortXmitWait 占比冲高"] ==>|"缓存耗尽<br/>或信用超时"| S3["<b>④ 无损破功 · 丢包与 QP 重传</b><br/>Post-FEC / CRC / Queue Drops<br/>PortXmitDiscards / rx_out_of_buffer<br/>packet_seq_err / local_ack_timeout"]

    classDef phy fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef soft fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef hard fill:#FFFBEB,stroke:#D97706,stroke-width:1.6px,color:#0F172A;
    classDef drop fill:#FEF2F2,stroke:#DC2626,stroke-width:2px,color:#991B1B;
    class S0 phy;
    class S1 soft;
    class S2 hard;
    class S3 drop;
```

### RoCEv2关键指标概览与说明

在`RoCEv2`无损以太网集群中，要完整看清从光模块到`RDMA QP`的全链路状态，必须同时打通**三类采集源**，三者各司其职、不可互相替代：

- **宿主机网卡物理与`MAC / PFC`硬件计数（`ethtool -S`与`mlxlink`）**：覆盖`OSFP`光模块`DOM`传感、物理`CRC`错包、分优先级`PFC`暂停帧与微秒级暂停时长以及收包环溢出（`rx_out_of_buffer`）；
- **宿主机`RDMA / RoCE`协议传输层计数（`/sys/class/infiniband/mlx5_*/ports/1/hw_counters/`与`rdma statistic`）**：覆盖`DCQCN`软调速三件套以及`QP`层序号错、乱序、自适应重传、`ACK`超时与接收端未就绪等核心传输信号；
- **交换机侧流式遥测（`gNMI / OpenConfig`及`SONiC COUNTERS_DB`）**：补齐对端光模块`DOM`、输出队列`ECN`标记、队列丢包、共享缓存峰值水位以及跨脊上行`ECMP`偏斜。

下表给出生产级`RoCEv2`网络的完整关键指标概览、采集口径与排障指向：

| 观测层 | 核心指标 | 采集源与物理含义 | 健康基线与异常定界 |
| :---: | :--- | :--- | :--- |
| **物理光链路** | `Rx / Tx Power`、模块壳温、`Laser Bias Current` | 双端（主机`mlxlink` + 交换机`gNMI DOM`）；收发光功率、模块壳温与激光器偏置电流 | 壳温`< 65°C`；按模块`DOM`动态门限告警（短距多模参考`Rx < -7 dBm`预警、`<-9 dBm`严重）；偏置电流异常爬升预警老化 |
| **物理光链路** | `Pre-FEC BER`、`Effective BER`、`rx_crc_errors_phy`、`Link Flap`、实际速率 | 双端（`mlxlink`、`ethtool -S`、交换机`gNMI`）；纠错前/后误码率、物理层校验错包、端口闪断与协商通道数 | `Pre-FEC BER < 1×10⁻⁶`健康，`> 1×10⁻⁴`告急；**纠错后误码、`CRC`与闪断严格为`0`**；实际速率须等于标称线速（防掉道降速） |
| **流量与均衡** | 端口吞吐利用率、同机八轨对称度、`Leaf`上行峰值/均值偏斜比 | 双端与交换机；衡量`Rail 0 ~ 7`单轨是否掉队及上联`Spine`多条等价路径是否发生哈希撞车 | 同机八轨流量基本对称；`Leaf`上行偏斜比持续`> 1.5 ~ 2.0`即排查`ECMP`极化与`NCCL`多`QP`分流 |
| **`DCQCN`软调速** | 交换机`ECN`标记率；主机`np_ecn_marked_roce_packets`、`np_cnp_sent`、`rp_cnp_handled` | 交换机`gNMI` + 主机`hw_counters`；分别统计交换机打标、收端收到`ECN`包、收端回发`CNP`及发端响应降速的次数 | 满载训练期间温和波动属健康软调速；**三者联动消失且`PFC`飙升即判定`ECN / DCQCN`配置失配** |
| **`PFC`硬流控** | `rx/tx_prio3_pause`、`rx/tx_prio3_pause_duration`、`PFC Watchdog` | 双端（`ethtool -S` + 交换机扩展遥测）；`mlx5`驱动已将暂停时长折算为**微秒（`µs`）**，`Watchdog`统计死锁熔断触发次数 | 每秒暂停时长增量除以`10⁶`得暂停占比，持续`> 1% ~ 5%`告警；区分`tx`肇事发与`rx`被动收；`Watchdog > 0`为严重故障 |
| **缓存微突发** | `Queue Max Watermark`、`Queue Drops` | 交换机`gNMI / COUNTERS_DB`；输出队列及共享缓存周期峰值水位与队列主动丢包数 | 解释“均值带宽不足`40%`却频发`ECN / PFC`”的毫秒级微突发；**`Queue Drops`生产稳态严格为`0`** |
| **网卡收包缓冲** | `rx_out_of_buffer`、`rx_discards_phy` | 宿主机`ethtool -S`；网卡收包环溢出与物理层收包丢弃计数 | **稳态严格为`0`**；持续增长指向本机`PCIe`阻塞、跨`NUMA`访存或主机消化过慢，常伴随本机狂发`tx_prio3_pause` |
| **`RDMA / QP`传输层** | `packet_seq_err`、`out_of_sequence`、`implied_nak_seq_err`、`duplicate_request` | 宿主机`hw_counters`；`PSN`序号错`NAK`、收到乱序包、`Read`隐含跳号与对端重传造成的重复请求 | 静态无损网络下**稳态应为`0`**；持续攀升说明网络发生真实丢包或跨路径严重乱序（开启多路径乱序接收时按基线放宽`out_of_sequence`） |
| **`RDMA / QP`传输层** | `roce_adp_retrans`、`local_ack_timeout_err`、`rnr_nak_retry_err` | 宿主机`hw_counters`；硬件自适应重传、发送端等`ACK`超时以及接收端未投递接收队列（`RNR`）重试超限 | **`local_ack_timeout_err`与`rnr_nak_retry_err`须为`0`**；前者指向严重丢包或断链，后者指向**接收端主机`CPU`/应用慢**而非交换机故障 |

落地监控规则与值班排查时，有三组最容易混淆的`RoCEv2`口径必须讲清：

- **`DCQCN`三件套如何验证软调速闭环**：拥塞发生时，流量先经过叶脊交换机被打上`IP`头的`ECN CE`标记；数据到达接收端网卡（通知点`NP`）后，`np_ecn_marked_roce_packets`递增，网卡硬件随即回发拥塞通知包并累加`np_cnp_sent`；通知包回到发送端网卡（反应点`RP`）后触发硬件降速并累加`rp_cnp_handled`。只要这三项与交换机`ECN`标记率同频温和抬升，说明无损“轻点刹”工作正常；反之，若`rx/tx_prio3_pause`暴涨而三项`CNP`计数纹丝不动，立刻说明端网`ECN`水线或`DSCP / ToS`映射失配。
- **看`PFC`暂停时长占比比单纯看帧数更准确**：不同速率端口下单个暂停帧对应的停发时长不同，NVIDIA `mlx5`驱动在`ethtool -S`中已把`rx_prio3_pause_duration`与`tx_prio3_pause_duration`直接换算为**微秒**。在`VictoriaMetrics`中计算`rate(rx_prio3_pause_duration[1m]) / 1e6`，就能直接得到“过去一分钟内该链路有百分之多少的时间处于被叫停状态”，跨`200G / 400G / 800G`集群具备统一告警口径。
- **用`hw_counters`三秒区分“网络丢包”还是“主机应用慢”**：训练掉速时如果`local_ack_timeout_err`、`packet_seq_err`和`roce_adp_retrans`联袂上升，说明底层确实丢包或超时重传了，应顺藤摸瓜查交换机丢包、光衰与`PFC`；但如果交换机侧全绿、只有`rnr_nak_retry_err`持续增长，说明接收端进程未能及时向网卡投递`Receive WQE`，问题出在接收端宿主机的`CPU`抢占、锁阻塞或训练框架卡顿，不要盲目让网络团队背锅。

### InfiniBand关键指标概览与说明

与`RoCEv2`依赖以太网`ECN / PFC`补丁不同，`InfiniBand`在链路层原生内置了基于**信用（`Credit-Based Flow Control`）**的无损流控，并由集中式子网管理器（`OpenSM`或`NVIDIA UFM`）掌管全网拓扑、路由与`PKey`硬件分区。其指标同样来自**两类互补采集源**：

- **宿主机`HCA`端口计数与硬件计数**：由内核暴露在`/sys/class/infiniband/mlx5_*/ports/1/counters/`（标准`IB`端口计数器）与`/ports/1/hw_counters/`（`QP`传输层计数器），通过[`Node Exporter`](https://github.com/prometheus/node_exporter)的`--collector.infiniband`持续采集，排障时可用`perfquery -x`与`mlxlink`现场秒级核查；
- **全网交换机与子网统一遥测**：由`NVIDIA UFM Telemetry`双频端点（`:9001`实时核心指标、`:9002`深度诊断与光缆传感）一次性拉通全部`Quantum`交换机端口与下联`HCA`端口，并结合`ibdiagnet`做全子网巡检。

下表汇总生产级`InfiniBand`网络的关键指标概览、物理含义与异常定界标准：

| 观测层 | 核心指标 | 采集源与物理含义 | 健康基线与异常定界 |
| :---: | :--- | :--- | :--- |
| **物理光链路** | `Rx / Tx Power`、模块壳温、`Laser Bias Current` | 双端（`mlxlink` + `UFM`辅端点`:9002`）；高速`OSFP`光模块多通道收发光功率、壳温与偏置电流 | 壳温`< 65°C`；以模块`DOM`动态门限为准（短距多模参考`Rx < -7 dBm`预警、`<-9 dBm`严重）；偏置电流异常爬升提前预警 |
| **物理误码与稳定性** | `Raw BER`、`Effective BER`、`SymbolErrorCounter` | 双端（`UFM` + `mlxlink` + `perfquery`）；纠错前/后误码率与物理层符号错误计数 | `Raw BER < 1×10⁻⁶`健康，`> 1×10⁻⁴`告急；**`Effective BER`严格为`0`**；`SymbolErrorCounter`持续增长即光缆或模块劣化前兆 |
| **物理误码与稳定性** | `LinkErrorRecoveryCounter`、`LinkDownedCounter`、`LocalLinkIntegrityErrors` | 双端（`UFM` + `counters/`）；物理链路触发重训恢复次数、重训失败彻底闪断次数与本地误码超阈值次数 | **稳态全部严格为`0`**；`LinkErrorRecovery`抬头早于闪断报警，出现`LinkDowned`即直接导致集合通信断流 |
| **流量与路由均衡** | `PortXmitData / PortRcvData`、`PortXmitPkts / PortRcvPkts`、上行偏斜比 | 双端（`UFM` + `counters/`）；端口收发数据量与包速率（**注意原始`sysfs / perfquery`计数单位为`4`字节**，`Node Exporter`已折算为字节） | 同机八轨吞吐基本对称；开启交换机自适应路由（`AR`）时`Leaf → Spine`上行偏斜比应更接近`1.0`，异常偏高查路由引擎或局部热点 |
| **信用流控与拥塞** | `PortXmitWait` | 双端（`UFM`主端点`:9001` + `counters/`）；统计端口因**对端链路层信用不足**而被迫暂停发包的**时钟周期（`ticks`）** | **看周期增量或占传输周期比例，不看累计总数**；温和增长属健康信用流控，占比持续飙升代表下游热点反顶上游 |
| **丢包与上游坏包隔离** | `PortXmitDiscards`、`PortRcvErrors`、`PortRcvRemotePhysicalErrors` | 双端/交换机（`UFM` + `counters/`）；分别统计本端发送弃包、本跳接收物理错包与**上游传来的`EBP`坏包** | **稳态严格为`0`**；`PortXmitDiscards > 0`即无损破功（如队头阻塞超时）；用后两者精准区分“本跳光纤坏”与“上游坏包透传” |
| **路由与缓冲异常** | `PortRcvSwitchRelayErrors`、`ExcessiveBufferOverrunErrors` | 交换机与双端（`UFM` + `counters/`）；交换机无法转发丢包与连续流控周期缓冲溢出次数 | **稳态严格为`0`**；前者指向`OpenSM / UFM`路由/组播表同步滞后或`DLID`异常，后者指向信用同步故障或物理误码打坏流控报文 |
| **子网管理与分区隔离** | `VL15Dropped`、`PortXmitConstraintErrors`、`PortRcvConstraintErrors` | 双端/交换机（`UFM` + `counters/`）；`VL15`子网管理通道丢包与`PKey`硬件多租户分区越权拦截计数 | **稳态严格为`0`**；`VL15Dropped > 0`预警管理面拥塞拖慢路由收敛；`ConstraintErrors`指向多租户`PKey`配置错配 |
| **`RDMA / QP`传输层** | `local_ack_timeout_err`、`rnr_nak_retry_err`、`packet_seq_err`、`out_of_sequence` | 宿主机`hw_counters`；与`RoCEv2`共用同套`QP`传输层硬件计数，反映端到端可靠性与主机投递效率 | **稳态为`0`**；与端口级物理计数交叉印证：端口全绿而`rnr_nak_retry_err`涨指向主机应用慢，伴随`PortXmitDiscards`则指向网络拥塞 |

排查`InfiniBand`故障时，最容易踩坑的三条判读经验务必铭记：

- **读懂`PortXmitWait`与`PortXmitData`的统计口径**：第一，`PortXmitWait`统计的**不是丢包数，也不是发包数**，而是端口因等待下游信用返还而停顿的硬件时钟周期数——大盘中绝不能直接画累计绝对值，必须用周期增速（或换算为占传输周期的百分比）观察；第二，通过`perfquery -x`或直接读`/sys/class/infiniband/*/ports/1/counters/port_xmit_data`手工核算带宽时，原始数值代表的是**`4`字节（`32-bit`字）个数**，必须乘以`4`才是真实字节数（`Node Exporter`的`node_infiniband_port_data_transmitted_bytes_total`已在采集器内自动完成乘`4`换算），避免手工校验时算出少`4`倍的假低带宽。
- **用`PortRcvErrors`对比`PortRcvRemotePhysicalErrors`，绝不误换好光纤**：这是`InfiniBand`运维最具含金量的“防误杀”判据——当一台交换机或算力节点端口上`PortRcvErrors`与`SymbolErrorCounter`同时激增时，物理病根就在**当前这一跳的光纤或光模块**；但若激增的是`PortRcvRemotePhysicalErrors`，说明该数据帧在**上游某一跳就已经发生物理损坏并被上游交换机打上了`EBP`（坏包尾标）一路传过来**，当前端口只是正常接收并记账的“无辜下游”，此时只需沿物理拓扑向上游溯源，就能精准找到真正的劣化光纤，避免现场把好光纤拔来拔去。
- **盯紧`SymbolError → LinkErrorRecovery → LinkDowned`的劣化阶梯**：物理光链路失效极少毫无征兆。先是`Raw BER`和`SymbolErrorCounter`缓慢爬升，随后链路层开始间歇性触发`LinkErrorRecoveryCounter`尝试自动重训，直到误码彻底击穿纠错门限、出现`LocalLinkIntegrityErrors`和`LinkDownedCounter`，才会引发千卡训练中断。把告警线设在`Raw BER`和`LinkErrorRecoveryCounter`阶段，就能把被动中断抢修变成计划内换纤维护。

### RoCEv2与InfiniBand核心信号快速对照

对于同时运营`RoCEv2`以太网集群与`InfiniBand`专网集群的智算平台，下表把两套`RDMA`体系在四个核心排障阶段的关键信号做一一映射，便于值班团队和统一告警规则库复用同一套定界心智：

| 排障阶段 | `RoCEv2`核心指标 | `InfiniBand`核心指标 | 统一健康基线 |
| :---: | :--- | :--- | :--- |
| **物理光衰与误码** | `Rx/Tx Power`、`Pre-FEC BER`、`Effective`误码、`rx_crc_errors_phy` | `Rx/Tx Power`、`Raw / Effective BER`、`SymbolErrorCounter`、`LinkErrorRecoveryCounter` | `BER < 1×10⁻⁶`健康；纠错后误码、`CRC`与闪断严格为`0` |
| **吞吐与均衡** | 端口线速占比、八轨对称度、上行`ECMP`峰值/均值偏斜比 | `PortXmitData / PortRcvData`、八轨对称度、上行`AR`偏斜比 | 八轨流量对称；上行偏斜比持续`> 1.5 ~ 2.0`查选路热点 |
| **拥塞流控（软/硬）** | 软：`ECN`、`np_ecn_marked`、`np_cnp_sent`、`rp_cnp_handled`<br/>硬：`rx/tx_prio3_pause_duration`、`PFC Watchdog` | 信用流控等待：`PortXmitWait`周期增速与占传输周期比例 | 软调速温和波动属正常；暂停/等待占比飙升或`PFC`涨而`CNP=0`告警 |
| **无损破功与`QP`重传** | 交换机`Queue Drops`；主机`rx_out_of_buffer`、`packet_seq_err`、`local_ack_timeout_err`、`rnr_nak_retry_err` | `PortXmitDiscards`、`PortRcvErrors`、`PortRcvRemotePhysicalErrors`、`ExcessiveBufferOverrunErrors`、`VL15Dropped`、`local_ack_timeout_err` | **生产稳态严格为`0`**；任何持续增长均须立即空间定界 |

> **光衰告警门限的工程细节**：前文短距多模`Rx Power`的`-7 dBm / -9 dBm`是常见`SR8`模块的经验参考值。真实机房往往同时部署短距多模（`SR8`）、中距单模（`DR4`）与长距模块（`2xFR4`），不同规格光模块的接收灵敏度窗口并不一致。生产告警平台应优先读取光模块`DOM`寄存器自带的`Low Warning / Low Alarm`动态门限进行比对，而非全网硬编码同一条固定红线。

## 交换机侧遥测采集架构选型对比

明确了上述`RoCEv2`与`InfiniBand`四层核心指标后，从各指标的采集源分布一眼就能看出：仅靠宿主机采集只能拿到一半拼图，交换机侧的队列`ECN`标记、共享缓存水线、跨脊上行负载偏斜、对端端口光功率以及上游坏包传递位置必须从交换机侧拿出来。

在千卡同轨胖树（`Rail-Optimized Fat-Tree`）参数计算网中，数十台高密无损交换机分列叶层（`Leaf`）与脊层（`Spine`），每台交换机前面板密集排布数十个`400G / 800G OSFP`高速光口，承载着全集群的`AllReduce / AllToAll`跨机集合通信流量：

![面向大规模AI参数计算网的高密无损交换机实物：前面板密集排布64个高速OSFP光模块端口，需在平台大盘中将交换机物理端口与下联GPU轨道及在途训练作业实时映射关联](https://johng.cn/assets/images/image-4-5f8b3d561af119df5743cf1a86fa8092.webp)

围绕如何低开销、高粒度地把这些交换机端口的拥塞、误码、缓存水线与光模块传感数据汇聚到时序监控底座，业界主要演化出三类采集路线：

### 传统SNMP轮询采集架构

通过[`SNMP Exporter`](https://github.com/prometheus/snmp_exporter)按固定周期向交换机管理口逐条查询标准`IF-MIB`等`OID`树，获取端口收发字节、错包与接口`Up / Down`状态。

- **通俗理解与架构特点**：这种模式像**“人工挨家挨户敲门抄水表”**——虽然历史兼容性极广、几乎所有网管交换机都能零改造接入，但采用串行拉取模型，面对百台`64`口高密交换机时，抄完一圈往往耗时`30 ~ 60`秒，不仅容易把交换机管理面`CPU`拉高，而且几秒钟的微突发拥塞早就散了；同时标准`MIB`普遍缺失`RoCEv2`队列级`ECN`标记、`PFC`暂停时长、缓存峰值水线以及多通道`PAM4`光模块细分`DOM`诊断项。
- **适用场景**：**机房带外管理网（`OOB`）或低速普通业务接入交换机的基础端口存活与流量监控**。

### 基于gNMI与OpenConfig的流式遥测架构

面向运行开源网络操作系统[**`SONiC`**](https://github.com/sonic-net/SONiC)或支持[**`OpenConfig`**](https://github.com/openconfig/public) `YANG`标准数据模型的无损以太网交换机，采用基于`gRPC / HTTP2`的`gNMI`协议，由边缘流式采集器[**`gNMIc`**](https://github.com/openconfig/gnmic)统一订阅交换机接口计数、输出队列`QoS / ECN / PFC`与光模块`DOM`路径，再就地转暴露为`Prometheus / VictoriaMetrics`抓取端点或远程写入流。

- **通俗理解与架构特点**：如果说`SNMP`是人工抄表，那`gNMI`就是**“给交换机装上智能电表，通过长连接每`5 ~ 15`秒主动推送数据”**；而`OpenConfig YANG`则是给不同品牌交换机统一规定的**“指标普通话词典”**——以前各厂商私有格式各说各话，换一款交换机就要重写采集脚本，有了统一路径模型后，异构无损以太网设备便能统一纳管，且显著降低交换机控制面压力。需要留意的是，不同厂商`SONiC`发行版在`PFC`、`PFC Watchdog`与队列缓存水线等扩展路径上仍可能存在细微方言（部分需经扩展路径或原生`COUNTERS_DB`表暴露），投产前必须对目标机型做一次单口`YANG`路径探查与字段映射。
- **适用场景**：**采用`RoCEv2`无损以太网且交换机支持`SONiC`或`OpenConfig gNMI`接口的大规模智算参数计算网**。

### InfiniBand专网UFM Telemetry采集架构

在基于`NVIDIA Quantum`交换机构建的`InfiniBand`专网中，无需逐台登录交换机编写抓取脚本，直接由子网管理侧的`NVIDIA UFM Telemetry`统一汇聚全网交换机端口与计算节点`HCA`的物理误码（如`SymbolErrorCounter`、`LinkErrorRecoveryCounter`、`LinkDownedCounter`）、信用流控等待（`PortXmitWait`）、丢包与上游坏包（`PortXmitDiscards`、`PortRcvErrors`、`PortRcvRemotePhysicalErrors`）、吞吐速率与光缆诊断指标，并原生以`Prometheus`格式对外暴露双频采样端点。

- **通俗理解与架构特点**：这一模式把全网采集做成了**“急诊高频体征 + 定期全面体检”**的双轨机制——与`InfiniBand`子网管理器（`OpenSM`）天然耦合，自带全网`GUID`与端口拓扑映射；主遥测实例（默认端口`:9001`）以高频周期（如`30s`）输出核心吞吐、误码与`PortXmitWait / PortXmitDiscards`拥塞指标，辅遥测实例（默认端口`:9002`）以低频周期（如`300s`）输出百余项深度诊断与光缆传感计数，兼顾告警灵敏度与时序库存储成本。其边界在于架构强绑定`InfiniBand`专网与商业`UFM`套件，无法用于通用以太网交换机。
- **适用场景**：**采用`InfiniBand`组网并部署`UFM`管控平面的大规模智算集群**。

### 三类方案横向对比与选型定位

三类交换机侧遥测采集路线的关键工程维度对照如下：

| 评估维度 | 传统`SNMP`轮询 | `gNMI / OpenConfig`（`gNMIc`） | `NVIDIA UFM Telemetry` |
| :---: | :---: | :---: | :---: |
| **传输协议与采集粒度** | `UDP`表轮询（通常`30 ~ 60s`） | `gRPC`流式订阅（`5 ~ 15s`） | 子网统一汇聚（双频`30s / 300s`） |
| **核心网络指标可见度** | 弱（缺队列`ECN / PFC`、水线与多通道`DOM`） | 强（接口、`QoS`队列、光模块与扩展水线全覆盖） | 强（`PortXmitWait`、符号误码、坏包溯源与全网光缆诊断） |
| **交换机管理面开销** | 较高（高频拉取易冲高交换机`CPU`） | 低（推送/增量订阅，控制面压力小） | 低（子网管理平面集中采集） |
| **典型适用场景** | 带外管理网与普通通用接入网 | `RoCEv2`无损以太网与`SONiC`架构 | `InfiniBand`专网与`UFM`管控集群 |

在真实智算中心中，这三类方案通常按网络平面并存互补：带外管理网沿用`SNMP`，`RoCEv2`参数计算网通过`gNMIc`采集`SONiC / OpenConfig`流式遥测，`InfiniBand`专网直接接入`UFM Telemetry`双频端点，再与宿主机侧`ethtool / hw_counters / infiniband`指标一同汇入[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)形成统一时序视图。

## 双端对账逻辑与叶脊作业染色大盘

### 主机网卡与交换机端口双向对账判据

把交换机侧遥测接进来之后，真正让排障效率质变的，并不是在监控里多堆几张交换机折线图，而是把**主机侧`HCA`网卡指标**与**对端交换机下行口指标**并排挂在同一条物理连线上做**双向对账**。

用两个现场最高频的场景就能立刻看懂“两头对表”的威力：

- **光链路两头对表，三秒分清“光纤脏了”还是“光模块坏了”**：把一根光纤想象成两端插着对讲机的管子。当主机网卡喊“我收到的光功率跌到`-9.5 dBm`太弱了”时，马上去看对端叶交换机端口的**发送光功率**——如果交换机发光功率明明正常，说明光是在路上衰减掉的，病根在**中间光纤端面沾灰、过度弯折或接插件松动**；反过来如果交换机发光功率本身就掉下来了，那就是**交换机侧光模块激光器老化**，不必盲目换光纤。
- **流控与坏包两头对表，揪出“真肇事者”并避免误杀无辜下游**：在`RoCEv2`下，若`gpu-node-07`因本机`PCIe`阻塞或网卡异常消化不动入向数据，就会向叶交换机狂发`tx_prio3_pause`；交换机把发往它的报文憋满共享缓存后，被迫向同叶健康机器`gpu-node-08`也发`PFC`暂停帧——结果受害机`gpu-node-08`张量核心利用率暴跌，但真凶其实是一直发`tx_prio3_pause`且`rx_out_of_buffer`溢出的`gpu-node-07`。在`InfiniBand`下同理，若某端口仅出现`PortRcvRemotePhysicalErrors`而本跳光功率全绿，则说明它是上游劣化链路透传坏包的受害端，必须顺着连线找上游`SymbolErrorCounter / PortRcvErrors`爆表的源头。

借助这种不对称信号比对，系统可以在数秒内把模糊的“跨机训练掉速”自动归类为五类清晰根因：

| 故障定界类别 | 主机侧网卡（`HCA`）关键特征 | 交换机侧端口（`Leaf / Spine`）关键特征 | 根因定位与处置动作 |
| :---: | :--- | :--- | :--- |
| **① 物理光衰或纠错后误码** | `Rx Power`触及低门限、`Pre-FEC / Raw BER`激增或出现纠错后有效误码与`SymbolError` | 对端下行口`Rx Power`同步劣化、发光偏低或出现`CRC / PortRcvErrors`（排除仅`RemotePhysicalErrors`） | 对照收发光功率定位光纤污染还是单端`OSFP`模块劣化，直接生成清洁或换件工单 |
| **② 无损软调速配置失配** | `RoCEv2`下`rx/tx_prio3_pause`与暂停时长暴涨，但`np_cnp_sent / rp_cnp_handled`恒为`0` | 交换机端口`PFC`激增，但队列`ECN`标记率几乎为`0` | 判定`ECN / DCQCN`水线未启或队列映射失配（靠硬刹车硬顶），立刻校验端网`QoS`基线 |
| **③ 单机慢接收引发堵车倒灌** | 某单台主机持续发`tx_prio3_pause`且`rx_out_of_buffer`或`rnr_nak_retry_err`激增 | 叶交换机该下行口狂收`PFC`导致共享缓存冲顶（`IB`表现为该下行口`PortXmitWait / Discards`冲高），牵连同`Leaf`邻居 | 锁定该宿主机为“真肇事者”（排查`PCIe`阻塞、中断绑核、软件卡顿或坏卡），定向隔离防连坐 |
| **④ 同叶交换机局部汇聚拥塞** | 同`Leaf`下多台节点`Tensor`利用率同步骤降，`CNP`或`PortXmitWait`温和攀升，无单机溢出 | 该`Leaf`多个下联口队列水位与`ECN`标记率（或`IB PortXmitWait`）升高，上行`Spine`口平稳 | 聚焦同`SU`局部通信热点或同机柜多作业混跑争抢，排查节点池隔离与调度混部策略 |
| **⑤ 跨脊上行哈希极化拥塞** | 跨`SU`节点通信等待拉长，可能伴随`packet_seq_err / local_ack_timeout_err`，本机光功率全绿 | `Leaf → Spine`上行口`ECN`、`PortXmitWait`或丢包集中爆发，且上行口吞吐偏斜比显著异常 | 定位作业被拆散在多`SU`引发跨脊拥塞或`ECMP`撞车，回查`Volcano HyperNode`聚拢约束、多`QP`分流或`IB`自适应路由 |

### 四源融合的叶脊拓扑数据模型

要把上述双向对账结论在`10`秒内直观呈现给值班工程师，仅靠通用的`Grafana`静态折线图远远不够——它缺少从“训练任务”到“具体光纤和交换机端口”的空间连线。

以正在降速的训练任务`pretrain-70b`为例，平台真正需要还原出的是一条完整空间链条：

`训练作业 pretrain-70b` → `工作负载 Pod (Rank 0)` → `宿主机 gpu-node-07 / 0 号计算卡与网卡 mlx5_0 (Rail 0)` → `叶交换机 Leaf-SU1-Rail0 的 Ethernet7 端口 (所属 SU1)` → `上联脊交换机组 Spine-R0-01 / 02`。

为此，控制面大仓`apps/backend/internal/service/observability`按`15`秒滑动窗口在内存中把四路异构数据源装配成一张带健康状态与自动初判标签的叶脊拓扑图：

- **静态物理连线骨架**：读取智算`CMDB`经`LLDP / ibnetdiscover`实测验线确认的五级线缆矩阵，锁定每台主机每条轨道网卡直连的叶交换机与精确端口号；
- **逻辑性能域树**：同步[**`Volcano`**](https://github.com/volcano-sh/volcano) `HyperNode`树，明确各叶交换机归属的`SU`边界与上联脊交换机组；
- **活跃作业落位快照**：由控制面精简版`Informer`实时维护`Job → Pod (Rank) → Node & Rail`映射表；
- **双端实时遥测流**：批量查询`VictoriaMetrics`，一次性拉取主机侧（`Tensor`活跃度、光衰、误码、`DCQCN CNP`、`PFC`发包、`rx_out_of_buffer`及`hw_counters`重传超时）与交换机侧（对端光衰、`CRC / Symbol Error / PortRcvErrors`、`ECN`标记率、`PFC`收包、`PortXmitWait / PortXmitDiscards`及上行偏斜度）实时指标。

### 按作业与按轨道染色交互视图设计

完成四源装配后，前端拓扑画布支持三种高频排障切换模式：**按作业染色（`Job-Overlay Coloring`）**、**按同轨切片（`Rail 0 ~ 7`隔离视图）**以及**全网光衰/拥塞热力图**。

其中“作业染色”的交互直觉就像在**城市导航地图上只高亮某一条公交线路经过的所有路口与桥梁，把其余无关道路全部置灰**：值班工程师选中降速作业`pretrain-70b`后，画布立刻隐藏无关机柜，仅高亮该作业跨越的节点、叶交换机与脊交换机，并将双向对账命中的劣化链路直接标红。下图展示了一次由单纤光衰并发堵车倒灌引发的典型染色现场：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 480, "nodeSpacing": 18, "rankSpacing": 42, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph SpineLayer ["<span style='white-space:nowrap'><b>顶层脊交换机组（Spine Group · 跨 SU 上行 ECN / XmitWait 与偏斜观测）</b></span>"]
        direction LR
        SP1["<b>Spine-R0-01</b><br/>上行偏斜比 1.08 · 零丢包"]
        SP2["<b>Spine-R0-02</b><br/>上行吞吐平稳 · 零丢包"]
    end

    subgraph LeafLayer ["<span style='white-space:nowrap'><b>中层同轨叶交换机（Leaf Switch · 对应 Volcano HyperNode 性能域）</b></span>"]
        direction LR
        LF1["<b>Leaf-SU1-Rail0</b><br/>上行口平稳 · Port 7 Rx -9.6 dBm<br/>Port 7 拥塞冲顶并向同 Leaf 倒灌!"]
        LF2["<b>Leaf-SU2-Rail0</b><br/>Port 1~16 全绿无拥塞"]
    end

    subgraph NodeLayer ["<span style='white-space:nowrap'><b>底层计算节点与在途作业染色视图（选中 pretrain-70b 一键高亮）</b></span>"]
        direction LR
        N1["<b>gpu-node-07 (GPU0 / mlx5_0)</b><br/>pretrain-70b Rank-0 · 故障源头<br/>主机 Rx -9.4 dBm · 误码与流控飙升!"]
        N2["<b>gpu-node-08 (GPU0 / mlx5_0)</b><br/>pretrain-70b Rank-8 · 受倒灌牵连<br/>被动停发 · Tensor 跌至 9%"]
        N3["<b>gpu-node-21 (GPU0 / mlx5_0)</b><br/>pretrain-70b Rank-16 · 等屏障<br/>跨 Spine 等待同步完成"]
    end

    SP1 & SP2 <==> LF1 & LF2
    LF1 <==>|"双向光衰 + 拥塞倒灌标红"| N1
    LF1 <==> N2
    LF2 <==> N3

    classDef ok fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef warn fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef err fill:#FEF2F2,stroke:#DC2626,stroke-width:2px,color:#991B1B;
    class SP1,SP2,LF2 ok;
    class N2,N3 warn;
    class LF1,N1 err;
```

在日常生产排障中，平台自研叶脊拓扑画布与`Grafana`并非相互替代，而是**“拓扑画布顶层定界 + `Grafana`分制式四层时序下钻”的双层协同**：当值班工程师在拓扑图上点选标红的物理连线后，控制台根据当前集群网络制式（`RoCEv2`或`InfiniBand`）自动注入`job`、`rail`、`leaf`、`port`与`host`模板变量，一键下钻到直连`VictoriaMetrics`的对应`Grafana`诊断大盘，在统一时间轴上复盘完整的端网证据链。

**1. `RoCEv2 / SONiC`智算网络四层可观测与`RDMA`传输层诊断大盘**

在`RoCEv2`无损以太网集群中，大盘除呈现光模块双端收发光功率、`Pre-FEC BER`、八轨对称度、跨脊`ECMP`偏斜与交换机共享缓存峰值水线外，还专门把**`DCQCN`软调速三件套（交换机`ECN`、`np_cnp_sent`、`rp_cnp_handled`）**与**`RDMA hw_counters`传输层计数（`packet_seq_err`、`out_of_sequence`、`local_ack_timeout_err`、`rnr_nak_retry_err`、`rx_out_of_buffer`）**拆成独立视角，彻底打通物理层、拥塞层与`QP`传输层的因果链路：

![RoCEv2与SONiC智算网络四层可观测及RDMA传输层诊断Grafana大盘：同步呈现双端光衰与Pre-FEC误码、八轨与跨脊ECMP均衡、DCQCN闭环与PFC倒灌、交换机共享缓存峰值水线及QP重传乱序计数器](https://johng.cn/assets/images/grafana-ai-fabric-dashboard-b971980bd6209c8e076556395ebc147c.webp)

结合上方`RoCEv2`示例大盘可以看出四层时序信号如何环环相扣：`14:32`时刻交换机发光功率`Switch Tx`保持`-1.2 dBm`稳定，但双端收光同步跌破`-9 dBm`红线且`Pre-FEC BER`升至`3.4e-4`（指向光纤端面衰减而非激光器老化）；`gpu-node-07`的`Rail-0`吞吐骤降至`18 Gbps`拖累其余七轨，而`Leaf-SU1`四条上行口`ECMP`偏斜比稳定在`1.08×`排除跨脊拥塞；在`DCQCN`与流控面板中，交换机`ECN`与主机`np_cnp_sent / rp_cnp_handled`同步触发（排除`QoS`配置失配），但因物理错包与收包受阻，`node-07`狂发`tx_prio3_pause`、`Leaf-SU1`共享缓存峰值冲顶`96%`（`15`秒均值带宽却仅`28.1%`），进而连累同叶邻居`gpu-node-08`被动收`PFC`且`Tensor Core`跌至`9.2%`；右侧`RDMA`传输层面板同步捕获到`node-07`出现`rx_out_of_buffer`、`packet_seq_err`与`local_ack_timeout_err`攀升，而`rnr_nak_retry_err`始终为`0`（干净排除主机应用侧投递慢）。

**2. `InfiniBand / UFM Telemetry`智算网络四层可观测与双端对账大盘**

在`InfiniBand`专网集群中，大盘以`UFM Telemetry`双频端点与宿主机`Node Exporter (infiniband)`为数据源，完整围绕**`Raw / Effective BER`、`SymbolErrorCounter`与`LinkErrorRecovery`劣化阶梯、八轨`PortXmitData / PortRcvData`与`AR`上行均衡、`PortXmitWait`信用等待占比、以及`PortXmitDiscards / PortRcvErrors / PortRcvRemotePhysicalErrors / VL15Dropped`**构建四层视图：

![InfiniBand与UFM Telemetry智算网络四层可观测及双端对账Grafana大盘：同步呈现双端光功率与Raw和Effective误码率、八轨吞吐与AR跨脊均衡、PortXmitWait信用拥塞与邻居Tensor活跃度、错包与上游EBP坏包隔离及主交对账明细](https://johng.cn/assets/images/grafana-ib-fabric-dashboard-16a97fd34d180ca7617cd2364fc5305c.webp)

结合上方`InfiniBand`示例大盘同样可以`10`秒定界现场：`14:32`时刻`ib-leaf-su1-r0:Port7 ↔ gpu-node-07:mlx5_0`双端收光跌破`-9 dBm`、`Raw BER`跃升至`2.8e-4`且出现`Effective BER`与`SymbolErrorCounter / LinkErrorRecoveryCounter`激增（`LinkDownedCounter`尚未触发，仍处在抢修窗口内）；物理误码引发重传阻塞后，该端口`PortXmitWait`等待占比飙升至`24.6%`并触发`PortXmitDiscards`（无损破功），拖累同叶邻居`gpu-node-08`的`Tensor Core`利用率跌至`11.4%`；尤为关键的是右侧错误隔离面板与底部对账表——`gpu-node-08`虽然记到了`PortRcvRemotePhysicalErrors`上升，但其本跳收发光功率全绿且`PortRcvErrors`为`0`，清晰证明它是上游坏包透传的受害端而非本跳光纤故障，同时`VL15Dropped`和`rnr_nak_retry_err`恒为`0`（排除子网管理拥堵与主机应用慢）。

借助这一“拓扑空间定界 + 双制式`Grafana`四层时序举证”宏观观测体系，`SRE`能在数秒内做出清晰分流：如果画布与对账表上某条物理连线已经双向标红，直接按对应制式处置光衰、误码、`QoS`失配或单机堵车源头；若全网四层网络指标与叶脊物理连线全绿、作业却依然存在迭代步抖动，则顺理成章下钻进入[分布式训练通信追踪与毛刺剖析](https://johng.cn/ai/infra/distributed-training-nccl-profiler-and-ebpf-jitter-analysis)，借助`NCCL Profiler Plugin`与`eBPF`探针捕获微秒级宿主机调度抢占与瞬态重传毛刺。

## Ubuntu 26.04交换机遥测与大盘实现

下面在`Ubuntu 26.04 LTS`计算节点、监控采集节点与平台控制面大仓中，依次落地宿主机`RDMA`协议层与`IB`端口计数核验、`RoCEv2`交换机`gNMIc`流式采集、`InfiniBand UFM`双频抓取以及与前文四层指标优先级对齐的双向对账与作业染色核心代码。

### 核验宿主机RDMA协议层与IB端口计数

在部署交换机遥测前，先在`Ubuntu 26.04 LTS`计算节点核验宿主机侧`hw_counters`、`ethtool -S`、`perfquery`与[`Node Exporter`](https://github.com/prometheus/node_exporter)（开启`--collector.infiniband`）的指标口径，确保端网两头数据均已进入`VictoriaMetrics`：

```bash
# 1. RoCEv2 / IB 通用：查看宿主机 mlx5_0 的 RDMA/QP 传输层 hw_counters（DCQCN 与重传超时）
rdma statistic show link mlx5_0/1
grep -H "" /sys/class/infiniband/mlx5_0/ports/1/hw_counters/{np_ecn_marked_roce_packets,np_cnp_sent,rp_cnp_handled,packet_seq_err,out_of_sequence,local_ack_timeout_err,rnr_nak_retry_err,roce_adp_retrans} 2>/dev/null

# 2. RoCEv2 专属：核验 ethtool -S 的 PFC 暂停帧、微秒级暂停时长与接收缓冲溢出
ethtool -S rail0 | grep -E "prio3_pause|rx_out_of_buffer|rx_crc_errors_phy"

# 3. InfiniBand 专属：通过 perfquery -x 读取 64 位扩展端口计数（PortXmitData 单位为 4 字节）
sudo perfquery -x | grep -E "SymbolError|LinkErrorRecovery|LinkDowned|PortRcvErrors|PortRcvRemotePhysical|PortXmitDiscards|PortXmitWait|PortXmitData|VL15Dropped"

# 4. 核验 Node Exporter 已通过 --collector.infiniband 暴露标准端口指标（字节已自动乘 4 换算）
curl -fsSL http://127.0.0.1:9100/metrics | grep -E "^node_infiniband_(port_data_transmitted_bytes|port_xmit_wait|port_xmit_discards|symbol_error|link_downed)" | head -n 8
```

### 部署gNMIc采集SONiC交换机流式指标

在`Ubuntu 26.04 LTS`边缘采集节点部署`gNMIc`，通过`OpenConfig YANG`路径订阅`SONiC`叶脊交换机的端口计数器、输出队列`QoS / ECN`状态与光模块多通道`DOM`传感数值，并经内置`prometheus`输出端口`:9804/metrics`供`vmagent`统一抓取：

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
      - /components/component/transceiver/physical-channels/channel/state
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

为便于对照前文`RoCEv2`指标体系，上述订阅路径与核心产出字段的映射关系如下：

| `OpenConfig YANG`订阅路径 | 对应观测层 | 核心产出指标说明 |
| :--- | :---: | :--- |
| `/interfaces/interface/`<br/>`state/counters` | 物理层 + 流量均衡层 | 端口收发字节/包速率（算线速占比与上行`ECMP`偏斜）、`in-errors`、`in-discards`、`fcs-errors`（`CRC`错包） |
| `/qos/interfaces/interface/`<br/>`output/queues/queue/state` | 无损拥塞 + 缓存层 | 各优先级队列发送计数、队列丢包（`dropped-packets`）、`ECN`标记统计与部分发行版扩展的缓冲占用指标 |
| `/components/component/`<br/>`transceiver/.../state` | 物理与光链路层 | 光模块壳温以及`400G / 800G`各并行通道的`input-power`（`Rx`）、`output-power`（`Tx`）与`laser-bias-current`（偏置电流） |

> **厂商`SONiC`路径方言校准提示**：不同厂商发行的`SONiC`对标准`OpenConfig`的覆盖度并不完全一致——特别是`PFC`分优先级暂停帧、`PFC Watchdog`状态与队列峰值水线（`Watermark`），有的通过`openconfig-qos`扩展节点暴露，有的则需在`gNMIc`中附加订阅`SONiC`原生数据库目标（如`COUNTERS_DB`下的`WATERMARKS`表或`STATE_DB`下的`PFC_WD`表）。上线前务必先用`gnmic get`单口探查一次返回结构。

在`Ubuntu 26.04 LTS`终端上线前，执行单次路径探查与本地导出端点验证：

```bash
# 1. 离线探查 SONiC 交换机单口 QoS 队列与多通道光模块 DOM 路径可达性
gnmic -a 10.200.1.11:8080 -u telemetry -p "${GNMI_SWITCH_PASS}" --tls-ca /etc/gnmic/certs/switch-ca.pem \
  get --path "/qos/interfaces/interface[name=Ethernet7]/output/queues/queue/state" \
      --path "/components/component[name=Ethernet7]/transceiver/physical-channels/channel/state"

# 2. 启动常驻流式采集并验证本地 Prometheus 输出端点 (:9804)
gnmic --config /etc/gnmic/sonic-fabric.yaml subscribe &
curl -fsSL http://127.0.0.1:9804/metrics | grep -E "switch_gnmi.*(input_power|bias_current|dropped|ecn|errors)" | head -n 8
```

### 对接InfiniBand UFM双频遥测端点

对于`InfiniBand`专网集群，在`vmagent`抓取配置中同时对接`UFM Telemetry`的高频主实例（`:9001`，承载核心吞吐、误码、`PortXmitWait`信用等待与`PortXmitDiscards`实时告警）与低频辅实例（`:9002`，承载深度诊断与全网光缆传感）：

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

在`Ubuntu 26.04 LTS`运维终端，可直接通过`curl`核验主端口的关键拥塞、丢包、上游坏包隔离与子网管理计数输出：

```bash
# 核验 UFM 主遥测端口 (:9001) 的拥塞等待、丢包、符号误码、链路重训/闪断与上游坏包计数
curl -fsSL "http://ufm-telemetry.fabric.internal:9001/metrics" | \
  grep -E "PortXmitWait|PortXmitDiscards|PortRcvErrors|PortRcvRemotePhysicalErrors|SymbolErrorCounter|LinkErrorRecoveryCounter|LinkDownedCounter|VL15Dropped" | head -n 12
```

### 控制面叶脊双向对账与作业染色参考实现

为了避免阈值逻辑变成“黑盒”，控制面的自动初判函数`diagnoseLinkRootCause`严格遵循前文四层指标体系的排障优先级自底向上裁决：

1. **物理层优先定界**：任意一端出现纠错后有效误码 / `CRC / Symbol Error / PortRcvErrors`（排除仅收到上游透传`PortRcvRemotePhysicalErrors`），或光功率跌破光模块动态红线门限（未配置动态门限时以短距多模`-9.0 dBm`兜底），优先判定物理光链路异常；
2. **无损软调速失配告警**：`RoCEv2`双端`PFC`暂停暴涨却完全不见`CNP`与`ECN`计数，判定端网`QoS`配置失配；
3. **单机慢接收引发堵车倒灌**：主机侧持续向外发`PFC`且伴随本机`rx_out_of_buffer`溢出或`rnr_nak_retry_err`激增，同时交换机下行口狂收`PFC`（或`IB`下行口出现`PortXmitDiscards`），锁定该节点为堵车源头；
4. **跨脊上行哈希极化或拥塞**：`Leaf`上联`Spine`的`ECN`明显高于下联口或上行偏斜比超过`1.8`，或伴随`QP`侧`packet_seq_err / local_ack_timeout_err`；
5. **同叶局部队列拥塞或预警级光衰**：下联口`ECN`、暂停时长占比、`IB PortXmitWait`增速超阈值，或光功率触及预警线（兜底`-7.0 dBm`）。

下面给出平台大仓`apps/backend/internal/service/observability/topology_overlay.go`（基于`Go 1.27+`）的核心参考实现：

```go
// apps/backend/internal/service/observability/topology_overlay.go —— 叶脊拓扑双向对账与作业染色参考实现
package observability

type LinkRootCause string

const (
	RootCauseHealthy        LinkRootCause = "healthy"
	RootCauseOpticalDegrade LinkRootCause = "optical_or_phy_degraded"
	RootCauseQoSMismatch    LinkRootCause = "roce_ecn_cnp_mismatch"
	RootCauseHostBackspill  LinkRootCause = "host_slow_receiver_backspill"
	RootCauseLeafCongestion LinkRootCause = "leaf_congestion"
	RootCauseSpineUplink    LinkRootCause = "spine_uplink_congestion"
)

type CMDBCableEdge struct {
	HostName   string `json:"hostName"`
	HCADevice  string `json:"hcaDevice"`  // 如 mlx5_0
	RailIndex  int    `json:"railIndex"`  // 0~7 对应八轨
	SUName     string `json:"suName"`     // 所属可扩展单元，映射 Volcano HyperNode
	LeafSwitch string `json:"leafSwitch"` // CMDB 实测对账确认的上联叶交换机
	SwitchPort string `json:"switchPort"` // 如 Ethernet7 或 Port7
	SpineGroup string `json:"spineGroup"` // 上联脊交换机组
}

type HostRailTelemetry struct {
	TensorUtil          float64 // 同轨 GPU Tensor 核心活跃度 (0~1)
	HostRxDBm           float64 // 主机侧光模块最低通道接收光功率 (dBm)
	OpticLowWarnDBm     float64 // 光模块 DOM 自带预警门限，为 0 时回退默认 -7.0 dBm
	OpticLowAlarmDBm    float64 // 光模块 DOM 自带红线门限，为 0 时回退默认 -9.0 dBm
	PostFECErrRate      float64 // 纠错后有效物理误码或 SymbolError 增速（生产应恒为 0）
	HostCNPRate         float64 // 主机侧 np_cnp_sent + rp_cnp_handled 速率 (pkts/s)
	HostPFCTxRate       float64 // 主机向外发送 PFC 暂停帧速率 (frames/s)
	PFCPauseRatio       float64 // 优先级 3 暂停时长占比 (0~1，由 prio3_pause_duration_us / 1e6 换算)
	RxOutOfBuffer       float64 // 主机网卡 rx_out_of_buffer 接收缓冲溢出速率
	PacketSeqErrRate    float64 // hw_counters packet_seq_err 增速（PSN 序号错 NAK）
	LocalAckTimeoutRate float64 // hw_counters local_ack_timeout_err 增速（ACK 超时重传）
	RNRNakRetryRate     float64 // hw_counters rnr_nak_retry_err 增速（接收端未就绪）
}

type SwitchPortTelemetry struct {
	SwitchRxDBm          float64 // 交换机下行口最低通道接收光功率 (dBm)
	PhyCRCErrRate        float64 // 交换机端口本跳 CRC / SymbolError / PortRcvErrors 增速（不含 RemotePhysicalErrors）
	SwitchPFCRxRate      float64 // 交换机下行口收到的 PFC 暂停帧速率 (frames/s)
	SwitchECNRate        float64 // 下行口 ECN 显式拥塞标记率 (0~1)
	SpineUplinkECN       float64 // 该 Leaf 上联 Spine 端口组最高 ECN 标记率 (0~1)
	SpineECMPSkew        float64 // 同 Leaf 上行 Spine 端口组峰值/均值带宽偏斜比（正常接近 1.0）
	PortXmitWaitRate     float64 // InfiniBand 端口信用等待计数增速（IB 制式）
	PortXmitDiscardsRate float64 // InfiniBand 端口发送弃包增速（IB 制式，稳态应为 0）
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
	SpineECMPSkew  float64       `json:"spineEcmpSkew"`
	Severity       string        `json:"severity"`  // healthy | degraded | critical
	RootCause      LinkRootCause `json:"rootCause"` // 双向对账自动初判结论
}

type JobTopologyView struct {
	FilterJobID    string                  `json:"filterJobId,omitempty"`
	FilterRail     int                     `json:"filterRail"` // -1 表示全轨
	Edges          []DiagnosedTopologyEdge `json:"edges"`
	CriticalCount  int                     `json:"criticalCount"`
	DegradedCount  int                     `json:"degradedCount"`
	PrimarySuspect string                  `json:"primarySuspect,omitempty"`
}

// BuildJobTopologyOverlay 装配 CMDB 线缆矩阵、作业落位表与双端遥测，输出染色拓扑视图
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
			SpineECMPSkew:  sm.SpineECMPSkew,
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

// diagnoseLinkRootCause 按四层网络指标优先级比对主交双端遥测，自动定界五类根因
func diagnoseLinkRootCause(h HostRailTelemetry, s SwitchPortTelemetry) (string, LinkRootCause) {
	warnDBm, alarmDBm := h.OpticLowWarnDBm, h.OpticLowAlarmDBm
	if warnDBm == 0 {
		warnDBm = -7.0 // 演示默认值：生产应优先透传光模块 DOM 寄存器 Low Warning 门限
	}
	if alarmDBm == 0 {
		alarmDBm = -9.0 // 演示默认值：生产应优先透传光模块 DOM 寄存器 Low Alarm 门限
	}

	// 1. 物理层光衰或纠错后误码优先定界：任意一端出现非零纠错后误码或光功率跌破红线
	if h.PostFECErrRate > 0 || s.PhyCRCErrRate > 0 ||
		(h.HostRxDBm != 0 && h.HostRxDBm < alarmDBm) || (s.SwitchRxDBm != 0 && s.SwitchRxDBm < alarmDBm) {
		return "critical", RootCauseOpticalDegrade
	}
	// 2. RoCEv2 无损软调速配置失配：PFC 暂停激增，但端网两侧均无 ECN/CNP 软调速响应
	if (h.HostPFCTxRate > 500 || s.SwitchPFCRxRate > 500) && h.HostCNPRate == 0 && s.SwitchECNRate == 0 {
		return "critical", RootCauseQoSMismatch
	}
	// 3. 单机慢接收引发堵车倒灌：主机狂发 PFC 伴随缓冲溢出/RNR，或 IB 下行口出现发送弃包
	if (h.HostPFCTxRate > 500 && s.SwitchPFCRxRate > 500 && (h.RxOutOfBuffer > 0 || h.RNRNakRetryRate > 0)) ||
		(s.PortXmitDiscardsRate > 0 && h.RNRNakRetryRate > 0) {
		return "critical", RootCauseHostBackspill
	}
	// 4. 跨脊上行拥塞、哈希极化或 QP 传输层超时丢包
	if (s.SpineUplinkECN > 0.05 && s.SpineUplinkECN > s.SwitchECNRate*2) ||
		(s.SpineECMPSkew > 1.8 && s.SpineUplinkECN > 0.02) ||
		h.LocalAckTimeoutRate > 0 || h.PacketSeqErrRate > 10 {
		return "degraded", RootCauseSpineUplink
	}
	// 5. 同叶交换机局部队列拥塞（含 PFC 暂停时长占比升高、IB XmitWait 激增或下联丢包）
	if s.SwitchECNRate > 0.05 || h.PFCPauseRatio > 0.05 || s.PortXmitWaitRate > 1000 || s.PortXmitDiscardsRate > 0 {
		return "degraded", RootCauseLeafCongestion
	}
	// 6. 物理光衰早期预警（尚未触及红线，提前提示安排清洁或换纤窗口）
	if (h.HostRxDBm != 0 && h.HostRxDBm < warnDBm) || (s.SwitchRxDBm != 0 && s.SwitchRxDBm < warnDBm) {
		return "degraded", RootCauseOpticalDegrade
	}
	return "healthy", RootCauseHealthy
}
```

## 总结

建设面向大规模智算网络的可观测性与叶脊拓扑诊断大盘，核心在于先厘清`RoCEv2`与`InfiniBand`两套`RDMA`指标口径，再补齐交换机视野并建立空间映射：

1. **分制式建全四层`RDMA`指标概览与判读口径**：在统一四层体检框架下，`RoCEv2`侧拉通`ethtool -S`、`hw_counters`与交换机`gNMI`，重点盯紧`DCQCN`闭环三件套、微秒换算的`PFC`暂停时长占比以及`packet_seq_err / local_ack_timeout_err / rnr_nak_retry_err`等`QP`传输信号；`InfiniBand`侧拉通`Node Exporter (infiniband)`、`perfquery`与`UFM Telemetry`，重点掌握`PortXmitData`四字节换算、`PortXmitWait`信用等待增量、以及用`PortRcvErrors`对比`PortRcvRemotePhysicalErrors`防误换好光纤。
2. **按网络平面理性选型交换机侧遥测**：带外网沿用`SNMP`，`RoCEv2`参数网采用`gNMI / OpenConfig`配合`gNMIc`实现秒级队列与光模块订阅，`InfiniBand`专网通过`UFM Telemetry`双频端点（`:9001 / :9002`）分层拉取实时拥塞与深度诊断计数，补齐端到端观测拼图。
3. **用双向对账、作业染色与双制式大盘实现秒级定界**：在平台控制面按`15`秒窗口融合智算`CMDB`线缆矩阵、`Volcano HyperNode`、活跃作业落位与主交双端遥测，通过拓扑画布一键按作业或按同轨高亮渲染，并按制式下钻至`RoCEv2`或`InfiniBand`四层`Grafana`大盘，精准区分物理光衰误码、`QoS`配置失配、单机慢接收倒灌、同叶热点与跨脊哈希极化。

## 参考资料

- [NVIDIA Networking Documentation: Understanding mlx5 Linux Counters and Status Parameters (`ethtool` & `hw_counters`)](https://enterprise-support.nvidia.com/s/article/understanding-mlx5-linux-counters-and-status-parameters)
- [NVIDIA Networking Documentation: UFM Telemetry & InfiniBand Port Counters](https://docs.nvidia.com/networking/)
- [OpenConfig gNMIc: gNMI CLI Client & Streaming Telemetry Collector](https://github.com/openconfig/gnmic)
- [OpenConfig Public YANG Data Models (`interfaces`, `qos`, `platform-transceiver`)](https://github.com/openconfig/public)
- [SONiC: Software for Open Networking in the Cloud](https://github.com/sonic-net/SONiC)
- [Prometheus Node Exporter: InfiniBand Collector](https://github.com/prometheus/node_exporter)
- [Prometheus SNMP Exporter](https://github.com/prometheus/snmp_exporter)
- [Volcano: Cloud Native Batch Scheduling System & HyperNode Topology](https://github.com/volcano-sh/volcano)
- [VictoriaMetrics: Cluster Architecture & MetricsQL Reference](https://github.com/VictoriaMetrics/VictoriaMetrics)
- [Grafana: Open Source Observability & Visualization Platform](https://github.com/grafana/grafana)
