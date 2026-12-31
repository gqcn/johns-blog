---
title: "6.1 五维立体监控与全链路性能追踪"
url: "https://johng.cn/ai/infra/observability-and-fault-tolerance/five-dimensional-monitoring-and-tracing"
markdown_url: "https://johng.cn/ai/infra/observability-and-fault-tolerance/five-dimensional-monitoring-and-tracing.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 六、稳定护航：全栈可观测性与千卡容错自愈研发 / 6.1 五维立体监控与全链路性能追踪"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-25"
description: "千卡训推运行中，通用主机监控难以看清加速卡微架构利用率、切卡归因盲区、交换机拥塞及微秒级通信毛刺。立足全栈可观测性建设，贯通五维遥测、切卡与DRA归因、叶脊拓扑大盘、eBPF通信剖析及网关OpenTelemetry审计。"
keywords: ["千卡集群实战", "五维立体监控", "VictoriaMetrics", "DCGM Exporter", "RDMA网络监控", "光模块光衰DOM", "RoCEv2暂停帧PFC", "Volcano调度指标", "CUDA MPS监控盲区", "NVIDIA MIG指标去重", "Kubernetes DRA归因", "gNMI交换机遥测", "叶脊物理拓扑大盘", "NCCL Profiler Plugin", "eBPF通信毛刺剖析", "OpenTelemetry GenAI", "Token流式追踪审计"]
---

# 6.1 五维立体监控与全链路性能追踪

## 栏目定位与核心问题

在千卡规模的智算中心里，沿用面向通用微服务集群的`CPU`、内存与常规`TCP`网卡吞吐监控看板，往往只能看到“节点在线、容器`Running`”的表象，却在五类高频可观测性盲区前束手无策：

- **异构硬件指标碎片化与高基数时序冲击**：单台八卡节点同时暴露宿主机与容器资源、`GPU`计算管线与`HBM`健康度、`8`张高速`RDMA`网卡与光模块收发光功率、并行存储客户端`I/O`以及批调度器队列水位；千卡集群每`15`秒就会涌入数百万条高基数时间序列，极易压垮单机时序库。
- **切卡共享与动态资源分配（`DRA`）下的归因失真**：同一集群混跑`Time-Slicing`、`CUDA MPS`、`NVIDIA MIG`、`HAMi`软切卡与`Kubernetes DRA`时，为何`Time-Slicing`与旧版`MIG`会造成功耗翻倍、`MPS`监控止步于守护进程、`DRA`丢失传统设备归属？平台又如何通过统一预聚合规则收口出不重不漏的标准口径？
- **主机侧单眼失明与扁平列表跨机定界慢**：大规模训练出现跨机通信降速时，仅看宿主机网卡指标看不清叶脊交换机内部的`ECN`标记、队列水位与跨脊冲突，传统主机列表更难以在十秒内定位究竟哪条物理光纤或哪台叶交换机端口正在劣化。
- **分钟级监控均值掩盖微秒级分布式通信毛刺**：训练迭代变慢`30%`，监控大盘上的平均带宽与`GPU`利用率却看似正常——如何在不修改业务训练代码的前提下，低开销捕获`AllReduce / AllToAll`通信原语内部的毫秒级抖动与内核抢占噪声？
- **多跳流式推理延迟黑盒与租户`Token`审计断链**：一条线上生成式请求依次穿越企业级`AI`网关、缓存/语义路由器以及`PD`分离的`Prefill`与`Decode`实例；当租户投诉首字延迟飙升或账单扣减存疑时，如何基于统一行业语义标准还原每一跳耗时与真实`Token`流水？

为保持每篇文章主题聚焦、逻辑清晰，本栏目按**“五维采集底座 → 算力切卡与DRA归因 → 交换机遥测与叶脊拓扑大盘 → 训练微观通信剖析 → 推理网关全链路追踪”**的递进脉络拆分为五篇专章。

## 知识递进脉络

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 16, "rankSpacing": 30, "padding": 12, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart LR
    A1["<b>① 五维遥测与时序底座</b><br/>VictoriaMetrics 选型<br/>DCGM · 光衰与 PFC"] ==> A2["<b>② 切卡与 DRA 归因</b><br/>五类分卡归因边界<br/>vmalert 统一口径"] ==> A3["<b>③ 网络遥测与叶脊大盘</b><br/>gNMI / UFM 交换机采集<br/>双端对账与作业染色"] ==> A4["<b>④ 训练通信毛刺剖析</b><br/>NCCL Profiler 采样<br/>eBPF 跨层追踪抖动"] ==> A5["<b>⑤ 网关推理链路追踪</b><br/>OTel GenAI 语义规范<br/>PD 串联与 Token 审计"]

    classDef step fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    class A1,A2,A3,A4,A5 step;
```

五篇专章的技术覆盖范围与核心工程产出如下：

| 栏目文章 | 核心架构与设计覆盖范围 | 关键实践与工程产出 |
| :--- | :--- | :--- |
| **[智算集群五维监控架构与实践：时序选型、DCGM遥测与RDMA采集](https://johng.cn/ai/infra/five-dimensional-monitoring-tsdb-dcgm-and-rdma-telemetry)** | 千卡高基数监控痛点、单机`Prometheus`对比`Thanos / Mimir`与`VictoriaMetrics`集群选型、五维立体指标矩阵（主机容器、`DCGM 4.10`微架构剖析、`RDMA`光模块光衰与`RoCE PFC`暂停帧、并行存储、`Volcano`调度） | 基于`Ubuntu 26.04 LTS`落地`vmagent`边缘分片抓取、`DCGM Exporter YAML v2`配置以及高速光模块与`RDMA`计数器采集验证 |
| **[切卡与DRA监控归因实践：MPS、MIG、HAMi与ResourceSlice口径治理](https://johng.cn/ai/infra/gpu-virtualization-and-dra-monitoring-attribution)** | `Time-Slicing`镜像翻倍防重、`CUDA MPS`止步守护进程机理、`NVIDIA MIG`实例直达与整卡去重、`CNCF HAMi` `vGPUmonitor`双路采集与基数治理、`Kubernetes DRA` `ResourceSlice v1`富化映射 | 基于`Ubuntu 26.04 LTS`落地`DRA`最小只读`RBAC`与`YAML v2`配置、`HAMi`抓取清洗以及`vmalert`统一归因预计算规则 |
| **[智算网络可观测与叶脊拓扑大盘：交换机遥测、CMDB对齐与作业染色](https://johng.cn/ai/infra/ai-fabric-telemetry-and-leaf-spine-topology-dashboard)** | `RoCEv2`与`InfiniBand`两套`RDMA`四层核心指标概览及逐项判读口径（光链路、流量均衡、`DCQCN / PFC`与`PortXmitWait`流控、`QP`重传乱序与坏包隔离），`SNMP`、`gNMI / OpenConfig`（`SONiC` + `gNMIc`）与`InfiniBand UFM Telemetry`三类交换机遥测选型，五类双向对账判据以及融合`CMDB`与`Volcano HyperNode`的叶脊染色及双制式`Grafana`大盘架构 | 在`Ubuntu 26.04 LTS`核验宿主机`hw_counters`与`IB`端口计数、部署`gNMIc`流式订阅与`UFM`双频抓取，提供对齐四层指标优先级的控制面双向对账与作业染色`Go`参考实现 |
| **[分布式训练通信追踪与毛刺剖析：NCCL剖析插件与eBPF零侵入诊断](https://johng.cn/ai/infra/distributed-training-nccl-profiler-and-ebpf-jitter-analysis)** | 同步训练微秒级毛刺放大效应、代码侵入式`PyTorch Profiler`对比`NCCL Profiler Plugin`与`eBPF`跨层探针三类追踪架构特点及适用边界 | 在`Ubuntu 26.04 LTS`节点上实操`NCCL_PROFILER_PLUGIN`结构化通信采样与`bpftrace / eBPF`定位内核抢占及网卡重传抖动 |
| **[AI网关与推理链路追踪：OpenTelemetry语义与Token审计](https://johng.cn/ai/infra/ai-gateway-and-inference-opentelemetry-genai-tracing-audit)** | 流式推理跨跳排障盲区、全量采集对比头部采样与尾部智能采样架构、`OpenTelemetry GenAI`语义约定（`gen_ai.*`）、跨网关路由与`PD`分离引擎的上下文透传 | 基于`Ubuntu 26.04 LTS`部署`OTel Collector`尾部采样与审计管线，打通`Envoy AI Gateway`至`vLLM / SGLang`的全链路`Span`与租户`Token`审计 |

## 栏目文章

## 目录导航

- [76 | 智算集群五维监控架构与实践：时序选型、DCGM遥测与RDMA采集](https://johng.cn/ai/infra/five-dimensional-monitoring-tsdb-dcgm-and-rdma-telemetry.md)：千卡集群每分钟涌入数百万高基数序列，通用主机监控难以看清张量核心空转、光模块光衰与RoCE暂停帧风暴。对比三大时序底座选型，拆解主机、DCGM微架构、RDMA光衰与流控、存储及调度五维指标，基于Ubuntu 26.04落地采集。
- [77 | 切卡与DRA监控归因实践：MPS、MIG、HAMi与ResourceSlice口径治理](https://johng.cn/ai/infra/gpu-virtualization-and-dra-monitoring-attribution.md)：共享切卡与动态资源分配混跑时，Time-Slicing序列镜像翻倍、MPS指标止步守护进程、MIG整卡功耗重复累加且DRA缺乏传统设备映射。剖析五类切卡与DRA归因机理，基于Ubuntu 26.04落地采集与统一预聚合口径。
- [78 | 智算网络可观测与叶脊拓扑大盘：交换机遥测、CMDB对齐与作业染色](https://johng.cn/ai/infra/ai-fabric-telemetry-and-leaf-spine-topology-dashboard.md)：跨机训练降速时，仅靠通用网卡监控难以定界光衰、堵车倒灌或无损破功。系统拆解RoCEv2与InfiniBand核心指标及逐项判读口径，对比交换机遥测选型，贯通主交对账与叶脊染色大盘，基于Ubuntu 26.04与Go落地。
- [79 | 分布式训练通信追踪与毛刺剖析：NCCL剖析插件与eBPF零侵入诊断](https://johng.cn/ai/infra/distributed-training-nccl-profiler-and-ebpf-jitter-analysis.md)：分钟级监控均值常掩盖拖慢千卡同步迭代的毫秒级集合通信毛刺，而代码内嵌分析器开销高且产生产物风暴。对比三类通信剖析架构，结合NCCL剖析插件与eBPF零侵入探针关联内核抢占及网络重传，基于Ubuntu 26.04落地毛刺诊断。
- [80 | AI网关与推理链路追踪：OpenTelemetry语义与Token审计](https://johng.cn/ai/infra/ai-gateway-and-inference-opentelemetry-genai-tracing-audit.md)：线上流式推理跨越AI网关、智能路由器与PD分离引擎多跳节点，传统HTTP监控难以定界首字延迟抖动与核对租户Token扣费。对比三类采样追踪路线，遵循OpenTelemetry语义打通全链路Span透传与Ubuntu 26.04审计管线。
