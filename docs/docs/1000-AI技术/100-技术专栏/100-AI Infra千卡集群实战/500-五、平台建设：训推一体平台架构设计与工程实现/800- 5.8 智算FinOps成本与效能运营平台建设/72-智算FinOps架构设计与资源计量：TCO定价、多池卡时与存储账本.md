---
slug: "/ai/thousand-gpu-cluster/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting"
title: "72 | 智算FinOps架构设计与资源计量：TCO定价、多池卡时与存储账本"
hide_title: true
keywords:
  - 千卡集群实战
  - 智算FinOps
  - 算力成本运营
  - 物理TCO建模
  - CapEx与OpEx摊销
  - PUE液冷电费
  - 空置算力成本分摊
  - 版本化费率表
  - 卡时计量账本
  - 时间桶游标推进
  - 跨期边界切分
  - 保底与借用卡时
  - vGPU折算计费
  - 潮汐折扣费率
  - 冷热存储成本账本
  - OpenCost对比
  - 训推一体平台
  - 大仓模块化建设
description: "千卡智算集群折旧电费与存储开销高昂，若混淆硬件台账与财务运营或靠任务首尾时间粗算，极易陷入算力存储大锅饭与跨期失真。厘清FinOps四方职责边界与选型，设计物理TCO版本化定价、空置公摊及时间桶多态卡时与冷热存储幂等计量账本。"
toc_max_heading_level: 3
date: "2026-12-04"
last_update:
  date: "2026-12-23"
---

:::tip 阅读提示
在整套`AI Infra`平台建设中，[开发训练平台](/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-training-and-pipeline)与[推理服务与AI网关平台](/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-inference-and-ai-gateway)是与底层算力通信及流式流量耦合最深的核心工程域；智算`FinOps`则定位为横向贯穿全栈的成本核算与效能运营中枢。本篇作为该栏目的底座篇，聚焦**如何划清四方正交职责边界、科学推导标准卡时与存储基准单价，并用`5`分钟时间桶游标把每一笔多态算力与冷热存储消耗算得零漏零重**；初读时先把握职责边界与定价计量脉络即可，待集群进入多部门分账阶段再深入参考代码落地。
:::

## 算力存储大锅饭痛点与横向边界

![算力存储大锅饭痛点、横向FinOps四方职责边界与大仓五大核心模块全景](<assets/智算FinOps架构设计与资源计量：TCO定价、多池卡时与存储账本/image.webp>)

一座千卡规模的智算中心，叠加计算服务器采购折旧（`CapEx`）、高速`RDMA`无损网络与并行存储分摊以及高密液冷机房电费维保（`OpEx`），每年综合持有成本（`TCO`）动辄高达数千万元。当数据处理、统一资产、开发训练、模型评测与在线推理网关五大核心业务子平台全面投产后，必须配套建设横向贯穿全栈的经营大脑——**智算`FinOps`成本与效能运营平台（大仓`apps/backend/internal/service/finops`模块）**。

### 三类典型的算力与存储大锅饭痛点

在缺乏精细化成本计量底座之前，多部门共池使用千卡集群很快就会陷入三类典型的“算力与存储大锅饭”困境：

- **静态配额掩盖囤卡空占，弹性借用与切卡错峰缺乏价格杠杆**：各业务团队年初争抢数百张卡的保底队列配额（`Guarantee`），拿到额度后开发机长挂不退、跨队列弹性借用（`Borrowed`）免费白用；用`1/4`显存`vGPU`切片跑轻量调试与独占整张旗舰卡按同样口径记账，夜间随时可能被在线业务抢占驱逐的潮汐任务与高优保底任务同价，导致无人愿意主动选小切片或让渡闲时算力；
- **只盯`GPU`卡时，放任`PB`级冷热存储沦为隐形成本黑洞**：很多内部账单只统计显卡占用时长，完全忽略各工作空间在`XSKY MeshFS`高性能全闪并行文件系统与`XSKY XEOS`对象存储中堆积的数百`TB`过期中间`Checkpoint`与重复语料副本，甚至出现团队赶在月底快照前临时删文件规避统计、次日再重新写满的“月末突击逃单”乱象；
- **任务首尾时间相减导致长训跨月失真与重启丢账**：早期平台常在训练作业结束时用`(finished_at - started_at) × 申请卡数`一次性补算账单——一旦遇到连跑`20`天跨越两个财务自然月的大模型预训练、随昼夜流量每小时扩缩容的无状态推理副本，或是控制面自身滚动发版重启，账单立刻出现跨月结转失真、运行中任务漏记或重复累加。

### 四方正交职责边界与只读事实源

在动手编写一行计费代码前，必须首先在全局架构中确立一条核心铁律：**`FinOps`是全栈资源计量事实的“只读消费方与财务效能大脑”，绝非底层物理硬件或数字制品的“实体事实源（`Source of Truth`）”**。平台严格遵循四方职责正交边界，避免模块耦合与重复造轮子：

1. **与智算底座纳管及硬件`CMDB`（`cmdb / node`模块）的边界**：`GPU`服务器与交换机的采购合同原值、折旧年限、序列号台账、拓扑对账、烤机准入及故障返修（`RMA`）在役状态由[智算硬件CMDB与节点池管控平台](/ai/thousand-gpu-cluster/ai-hardware-cmdb-and-node-pool-lifecycle-platform)唯一维护；`FinOps`仅只读拉取各节点池的在役财务摊销参数，绝不越界执行节点上下线或切卡运维动作；
2. **与统一`AI`资产平台（`asset / registry`模块）的边界**：数据集、模型权重与容器镜像的版本血缘、冷热预热迁移及引用计数垃圾回收（`GC`）由[统一AI资产平台](/ai/thousand-gpu-cluster/unified-ai-asset-platform-architecture-and-governance)专职托管；`FinOps`仅定期消费各工作空间在热盘与对象存储中的实占字节水位，将其折算为存储账单并反向输出僵尸存储治理线索；
3. **与开发训练运行期治理中枢（`training`模块）的边界**：单训练作业`30 ~ 60`秒细粒度旁路探测、五类合法低利用窗口（冷启动、编译、写`Checkpoint`、周期评测、`RL`翻台）豁免以及`L0 ~ L3`实时优雅早停止损已由[训练运行期资源治理与止损](/ai/thousand-gpu-cluster/training-runtime-resource-governance-and-stop-loss)闭环处理；`FinOps`不重复做单任务进程级强杀，而是消费运行期沉淀的效能画像标签，在周/月维度开展跨团队算力投入产出审计；
4. **与企业级`AI`网关（`aigateway`模块）的边界**：请求级虚拟密钥两阶段预冻结与`SSE`尾帧实结流水由[企业级AI网关鉴权与计量](/ai/thousand-gpu-cluster/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice)实时落库；`FinOps`在结算窗口内将共享推理池的底层硬件卡时账本与网关实结`Token`流水横向咬合，完成单百万`Token`真实硬件成本穿透归因（详见下篇[推理Token成本穿透与效能运营](/ai/thousand-gpu-cluster/inference-token-cost-attribution-idle-allocation-and-finops-governance)）。

## 成本分摊架构演进与开源选型

围绕如何度量与分摊千卡智算集群的算力与存储成本，企业内部通常经历三种演进架构。

![千卡智算平台三大FinOps成本计量与分摊架构演进对比](<assets/智算FinOps架构设计与资源计量：TCO定价、多池卡时与存储账本/image-1.webp>)

### 三种成本计量与分摊演进架构对比

1. **粗放静态配额包月分摊架构**：财务直接按各部门年初申请的[`Volcano`](https://github.com/volcano-sh/volcano) `Queue`保底卡数（`Guarantee`）按月固定分摊整座机房折旧与电费，不采集实际运行时长。该方式虽然零研发成本，但彻底抹杀了跨队列弹性借用与闲时让渡的经济激励——多囤配额空转毫无成本惩罚，主动释放闲置算力也无账单减免，仅适用于**早期两三个固定团队物理切分独占机器的过渡阶段**。
2. **多池差异化折算卡时账本架构**：按各资源池真实`TCO`核定标准基准单价（元/标准卡时），以固定时间桶精准记录每个开发、数据处理、训练与评测实例的运行卡时，并对`MIG / vGPU`切片、跨队列借用与潮汐可抢占池引入差异化折算系数，同时纳管冷热存储`TB-月`账单。该架构能有效引导研发团队主动选用无卡开发模式、细粒度切卡与夜间错峰队列，适用于**以内部研发训练为主、或各团队独立独占部署推理服务的集群**。
3. **底层资源账本加网关`Token`双层穿透归因架构**：在大仓控制面`finops`模块中，将**第一层基础设施算力与存储时间桶账本**同**第二层`AI`网关多租流式`Token`计量流水**实时耦合对账——专有开发训练与存储负载直计所属项目空间账单，而多租共享在线推理池的窗口总硬件成本则进一步穿透映射至下游业务调用部门，实时产出各模型池的**单百万等效`Token`真实硬件成本**。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 24, "rankSpacing": 48, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph L0 ["<span style='white-space:nowrap'><b>L0 成本基线输入层：物理 TCO 建模与版本化费率引擎（本篇前半段）</b></span>"]
        direction LR
        TCO["<b>CMDB 在役硬件折旧（CapEx）+ 机房液冷 PUE 电费/云租卡账单（OpEx）+ 存储分级单价</b><br/>推导各抽象算力池基准单价、空置公摊口径与版本化费率表（finops_rate_card）"]
    end

    subgraph L1 ["<span style='white-space:nowrap'><b>L1 资源计量底账层：5 分钟时间桶游标与多态算力存储账本（本篇后半段）</b></span>"]
        direction LR
        DirectBill["<b>数据处理 / 开发 / 训练 / 评测与冷热存储账本</b><br/>按保底 / 借用 / vGPU 切分 / 潮汐折扣 + 存储 TB-月<br/>幂等切桶直计所属部门与工作空间"]
        InferPoolCost["<b>共享在线推理池窗口硬件总成本 C_pool(W)</b><br/>按 5 分钟时间桶精确聚合各模型池<br/>全部存活无状态副本卡时成本总和"]
        DirectBill ~~~ InferPoolCost
    end

    subgraph L2 ["<span style='white-space:nowrap'><b>L2 业务穿透与运营闭环层：Token 双轨归因与预算治理（下一篇展开）</b></span>"]
        direction LR
        GWUsage["<b>AI 网关实结流式 Token 流水</b><br/>区分未命中输入 / 前缀缓存命中 / 输出词"] --> UnitEcon["<b>保底空载剥离与单百万 Token 穿透分摊</b><br/>四象限效能审计 · 预算三级软限流与降本 ROI"]
    end

    L0 ==>|"<span style='white-space:nowrap'>按时间桶命中生效费率版本</span>"| L1
    L1 ==>|"<span style='white-space:nowrap'>输出共享推理池硬件底账与团队资源消耗</span>"| L2

    classDef b0 fill:#FFFFFF,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef b1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef b2 fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef b3 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class TCO b0;
    class DirectBill b1;
    class InferPoolCost b2;
    class GWUsage,UnitEcon b3;

    style L0 fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#1E293B;
    style L1 fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style L2 fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

| 评估维度 | 静态配额包月分摊 | 多池差异化折算账本 | **资源账本 + `Token`双层穿透归因** |
| :---: | :--- | :--- | :--- |
| **弹性借还与切卡错峰激励** | 无（变相鼓励囤积配额） | **强（切分折算与潮汐折扣驱动提效）** | **强（覆盖训推存全链路经济杠杆）** |
| **冷热存储防逃单计量** | 无或仅看月末单点快照 | **支持时间积分精准核算`TB-月`** | **支持时间积分核算并联动资产清理** |
| **共享推理池成本透明度** | 完全黑盒 | 仅知模型池总烧卡费，不知下游调用单价 | **剥离低谷空载并穿透产出单百万`Token`成本** |
| **适用场景边界** | 极早期少量机器静态独占 | 纯研发训练或推理物理独占集群 | **同时承载多池训练与公共推理的训推一体平台** |

针对同时承载多租训练与公共模型推理服务的企业级平台，本栏目围绕第三种**「底层资源账本 + 网关`Token`双层穿透归因」**架构展开设计；其中本篇扎实筑牢`L0`定价引擎与`L1`多态资源计量底账，下一篇继续打通`L2`共享推理`Token`归因与预算效能闭环。

### 开源云原生成本方案选型与功能矩阵

在工程选型阶段，团队通常会重点评估云原生社区主流的成本监控开源方案（如**[`CNCF OpenCost`](https://github.com/opencost/opencost)**与**[`Kubecost`](https://github.com/kubecost/kubecost)**社区版）。下表对比主流开源方案与大仓自研`finops`模块的技术边界：

| 选型对比维度 | **[`CNCF OpenCost`](https://github.com/opencost/opencost)** | **[`Kubecost`](https://github.com/kubecost/kubecost)**（社区版） | **大仓自研`finops`双层穿透模块** |
| :---: | :--- | :--- | :--- |
| **底层采集与存储机制** | 基于[`Prometheus`](https://github.com/prometheus/prometheus) + [`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter)实时查询容器资源请求与节点小时价 | 内置`OpenCost`核算内核，叠加单集群可视化看板、存储分摊与基础预算告警 | 融合多集群瘦身`Informer`、[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)与资产快照，以`5`分钟时间桶游标幂等写入`MySQL`财务账本 |
| **智算特色场景适配度** | 遵循通用容器分摊规范，原生缺乏[`Volcano`](https://github.com/volcano-sh/volcano)保底/借用拆分、潮汐抢占折扣与网关`Token`穿透对账 | 单集群开箱体验成熟，但多集群企业级持久财务月结与跨层`LLM Token`单位经济核算不在社区版覆盖范围内 | **原生适配整卡/`MIG`/[`HAMi`](https://github.com/Project-HAMi/HAMi) `vGPU`折算、保底/借用/潮汐三态计价、并行网盘`TB-月`积分及`Token`双轨归因** |
| **财务可审计性与防丢账** | 强依赖时序库样本保留周期，样本过期降采样后难以重现精确到分的跨月财务历史账单 | 社区版历史长周期持久留存受限，费率变更易影响动态回溯口径 | **版本化费率表快照与每桶落盘明细解耦，天然支持跨自然月结转、断点补算与财务对账审计** |
| **适用场景定位** | 通用微服务`Kubernetes`集群成本观测基线或账单校验参考 | 单集群中小规模容器成本快速可视化起步 | **多集群异构智算资源池与企业级训推一体平台精细分账** |

综合评估可见，`OpenCost`制定的[云原生共享资源与空置成本分摊规范](https://opencost.io/docs/specification/)具有很高的建模参考价值，但其运行时强依赖时序数据库且缺乏`Volcano`队列借用/潮汐定价、并行文件系统配额积分及`AI`网关流式`Token`穿透能力。因此，平台借鉴`OpenCost`的成本构成拆解思想，在大仓控制面（`Go 1.27+` + [`GoFrame v2`](https://github.com/gogf/gf) + `MySQL`）内聚实现轻量高可靠的`finops`领域模块；若团队当前仅管理单集群常规容器负载且无需`Token`穿透核算，直接部署`OpenCost`或`Kubecost`即可低成本起步。

围绕**“定准硬件基准单价、算清每一份算力与存储底账、穿透度量模型单位经济、闭环治理低效浪费”**的建设目标，大仓`finops`系统整体划分为**五大核心功能模块**与**十二个二级子模块**（前两大底座模块在本篇落地，后三大归因与运营模块在下一篇落地）：

| 核心功能模块 | 二级子模块 | 主要功能职责与关键技术实现 | 所属篇章 |
| :---: | :--- | :--- | :---: |
| **物理`TCO`与定价引擎**<br/>（`pricing-model`） | 机房折旧与`PUE`电费建模 | 汇聚在役服务器、高速网存`3 ~ 5`年折旧（`CapEx`）与液冷机房`PUE`电费维保（`OpEx`），推导各抽象池标准卡时与`TB-月`存储基准价 | 本篇 |
| | 空置公摊与版本化费率表 | 支持未分配空置算力独立挂账或期末按比例公摊；维护带生效时间窗的`vGPU`切分、跨队列借用与潮汐折扣版本化费率表 | 本篇 |
| **时间桶多态资源账本**<br/>（`resource-metering`） | `5`分钟游标推进与跨期切桶 | 由`master_only`协程按水位游标推进扫描存活负载，精确切分跨日/跨月边界，通过`MySQL`联合唯一键幂等落盘抗重启 | 本篇 |
| | 保底/借用卡时与冷热存储积分 | 拆分队列保底内（`Guaranteed`）、弹性借用（`Borrowed`）与潮汐抢占（`Reclaimable`）等效卡时，同步积分`MeshFS`热盘与`XEOS`冷存成本 | 本篇 |
| **`Token`单位经济归因**<br/>（`token-economics`） | 加权等效`Token`与空载剥离 | 对接`AI`网关实结流水折算等效`Token`，采用“保底固定 + 流量变动”双轨法消除低谷天价单价失真 | 下一篇 |
| | 异构`PD`池与多`LoRA`穿透分摊 | 独立归因`Prefill / Decode`异构卡池、多`LoRA`共享基座与混合语义路由成本，实时点亮模型池单位经济监控灯 | 下一篇 |
| **跨周期效能巡检治理**<br/>（`efficiency-audit`） | 分配率与有效活跃度四象限审计 | 结合运行期合法窗口豁免标签与`VictoriaMetrics + DCGM`核心活跃度，按周生成团队级囤卡空占、长挂开发与僵尸存储四象限矩阵 | 下一篇 |
| | 配额调减与切卡错峰治理处方 | 自动输出闲置保底配额回收、`HAMi vGPU`切卡转型、夜间潮汐迁移与过期`Checkpoint`冷迁清理建议单 | 下一篇 |
| **预算管控与财务对账**<br/>（`billing-budget`） | `Showback / Chargeback`多维月结 | 支持按一级部门、二级工作空间、负载类型与模型池多维下钻导出月结财务对账单，校验直接消耗与公摊明细 | 下一篇 |
| | 三级预算水位阶梯软限流 | 在月度预算触及`80% / 100% / 120%`时分级执行预警、冻结跨队列借用与测试流限流，严保核心线上生产服务不断流 | 下一篇 |

## 物理TCO建模与版本化定价引擎

![物理TCO建模、空置算力双轨处理与不可变版本化费率表](<assets/智算FinOps架构设计与资源计量：TCO定价、多池卡时与存储账本/image-2.webp>)

如果平台给出的内部卡时单价只是管理员拍脑袋定的一个数字，一到季度分账就会遭到业务部门与财务部门的双重质疑。要让内部账单经得起财务审计并与公有云租卡报价同台对比，`pricing-model`子模块必须建立从物理机房总持有成本（`TCO`）到抽象资源池基准单价的透明推导链条。

### 硬件折旧与机房PUE电费单价推导

针对自建裸金属智算集群，单个抽象算力池（如八卡高速互联训练池或无状态推理池）内单台服务器的小时级综合持有成本由**固定资产折旧摊销（`CapEx`）**与**机房电力运维开销（`OpEx`）**两部分相加构成：

1. **硬件与配套网存小时折旧**（`C_capex_hr`）：不仅包含八卡`GPU`服务器整机采购净值`V_srv`，还需按端口配比计入专属高速`RDMA`叶脊交换机、高速光模块与机柜配电分摊净值`V_net`（共享并行存储与对象存储单独走存储费率建模，避免与卡时重复计费）。设财务折旧年限为`Y`年（通常取`3 ~ 5`年）、扣除计划内维保与坏卡`RMA`周转后的年有效可用率基线为`eta_avail`（如`0.95`），则单机每可用小时折旧为：
   ```text
   C_capex_hr = (V_srv + V_net) / (Y * 8760 * eta_avail)
   ```
2. **高密液冷机房`PUE`电费与维保小时成本**（`C_opex_hr`）：千卡集群单机满载功耗常达`10 ~ 14 kW`，电费在生命周期总成本中占比极高。设该机型实测典型运行功率为`W_it`（`kW`）、所在智算机房电源使用效率为`PUE`（如冷板式液冷机房实测`1.15`）、工业综合电价为`E_kwh`（元/`kWh`）、单机柜小时托管维保分摊为`M_hr`，则单机每小时运营成本为：
   ```text
   C_opex_hr = W_it * PUE * E_kwh + M_hr
   ```
3. **资源池标准物理卡时基准价**（`P_base`）：将单机小时总成本除以单机物理加速卡数`N_gpu`（通常为`8`），即可得到经得起财务核验的标准物理卡时基准成本价：
   ```text
   P_base = (C_capex_hr + C_opex_hr) / N_gpu
   ```
   *(注：对于混合纳管的公有云包年包月或按量弹性算力池，直接导入云厂商折后账单合同价折算为对应资源池的`P_base`即可统一纳管。)*

### 空置算力与公共底座开销双轨处理

在实际生产中，集群不可能每分每秒都被`100%`填满，且`Kubernetes`控制面、`Harbor`镜像中心与监控组件本身也需要占用少量通用`CPU`与存储节点。这部分**未被任何业务工作负载占用的空置卡时（`Unallocated / Idle Capacity`）与平台公共底座开销（`Platform Shared Overhead`）**究竟该算在谁头上？

如果直接把当月机房总费用除以当月业务总运行卡时来倒推动态单价，会导致“别人退卡越多、留下来跑任务的团队卡时单价反而暴涨”的荒谬奖惩倒挂。参照[`OpenCost`分摊规范](https://opencost.io/docs/specification/)，平台采取**“日常固定基准价计账 + 期末空置独立列示/按约公摊”**的双轨机制：

- **日常直接消耗账单（恒定基准价）**：业务团队每一笔作业只按当前生效的固定费率表`P_base`乘以差异化折算系数计费，单价完全透明可预期；
- **集群未分配空置损耗与公共底座账单**：每个`5`分钟时间桶内，资源池在役总可用卡时减去全部存活负载实耗物理卡时后的差额，自动记入系统内置的`__platform_unallocated__`（空置算力损耗）与`__platform_system__`（控制面公共底座）专属虚拟科目：
  - 在**内部透明看账（`Showback`）与基础设施考核**视角下，该科目直接衡量平台调度团队的“潮汐混部填充率”与集群整体售出率，驱动平台侧削减空置浪费；
  - 在**全成本财务冲销（`Chargeback`）**视角下，若集团财务要求月末将机房`100%`折旧电费分摊归零，财务月结单会将“团队直接消耗费用”与“按部门保底配额占比分摊的公共及未售空置分摊额”**分列两栏清晰展示**，绝不暗中篡改卡时基准单价。

### 多态折扣杠杆与不可变费率版本表

为利用价格信号引导研发团队高效用卡，定价引擎在标准卡时基准价`P_base`之上叠加三类资源分配态系数，并通过**带时间有效期的不可变费率版本表（`Versioned Rate Card`）**管理：

| 资源分配与队列形态 | 等效数量折算规则 | 费率乘数杠杆（示例基线） | 价格信号引导目标 |
| :---: | :--- | :---: | :--- |
| **保底配额内整卡独占**<br/>（`Guaranteed Full-GPU`） | `申请物理整卡数 × 1.0` | `1.00 × P_base` | 保障核心分布式长训与高`SLA`生产保底推理的确定性供给 |
| **`MIG` / [`HAMi`](https://github.com/Project-HAMi/HAMi) `vGPU`切分**<br/>（`Sliced GPU`） | `max(申请显存占比, 申请算力配额占比)`<br/>（如`1/4`显存与算力记`0.25`等效卡） | `1.00 × P_base`<br/>（按折算等效卡数计费） | 让轻量推理验证、代码调试与小模型评测主动选用细粒度切卡，消灭整卡低载浪费 |
| **跨队列高优弹性借用**<br/>（`Borrowed Non-Preemptible`） | 按实际占用的整卡或`vGPU`等效卡数 | `1.05 ~ 1.10 × P_base`<br/>（可选微幅超额溢价或平价） | 区分保底内合规使用与超额挤占公共池，支撑预算触顶时精准收回超额借用权 |
| **潮汐混部可抢占任务**<br/>（`Spot / Reclaimable`） | 按实际占用的等效卡数 | **`0.50 ~ 0.60 × P_base`**<br/>（潮汐错峰折扣） | 用显著折扣把离线批量评测、语料合成蒸馏与超参搜索吸引至夜间在线流量波谷 |
| **分级持久化存储占用**<br/>（`Hot MeshFS` / `Cold XEOS`） | 按桶内`max(实占字节, 独占预留配额)`折算`TiB` | 热盘`P_hot`（元/`TiB-月`）<br/>冷存`P_cold ≈ 0.2 ~ 0.3 × P_hot` | 直观拉开全闪并行网盘与对象存储的价差，倒逼团队及时归档冷`Checkpoint`与清理垃圾分片 |

在实际运营中，机房冬夏综合电价调整、新一批服务器入列或潮汐折扣调优都会引起费率变化。平台严禁在数据库里直接`UPDATE`覆盖旧单价，而是要求每次调价新增一条带`effective_from`与`effective_to`时间戳的不可变费率版本记录；计量引擎按每个`5`分钟时间桶的起始时刻`bucket_start`精确匹配当时生效的`rate_version_id`并连同结算单价快照一并落盘，确保任何时候重跑历史月份对账单都能做到分毫不差。

## 时间桶游标计量与多态资源账本

![5分钟时间桶水位游标推进、跨期自然切分与多态卡时及冷热存储积分账本](<assets/智算FinOps架构设计与资源计量：TCO定价、多池卡时与存储账本/image-3.webp>)

定价标尺确立后，`resource-metering`子模块的核心工程挑战是：**如何在多集群高并发、工作负载随时启停扩缩、长训跨越自然月以及控制面随时可能重启发版的环境下，构建一套零漏记、零重算的财务级资源底账**。

### 水位游标推进与跨期自然边界切分

摒弃在作业终止事件上一次性相乘的脆弱做法，平台控制面基于选主租约（`master_only`）运行专职的时间桶结算协调器，采用**固定`5`分钟对齐时间桶（`5-Minute Aligned Time Bucket`）+ 持久化水位游标（`Watermark Cursor`）+ 联合唯一键幂等写入**三段式状态机：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "labelBoxBkgColor": "#E2E8F0", "labelBoxBorderColor": "#64748B", "labelTextColor": "#0F172A", "loopTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 24, "width": 148, "height": 44, "messageMargin": 22, "boxMargin": 10, "noteMargin": 10, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant Leader as finops 主副本协程<br/>(master_only)
    participant Sources as 聚合事实源<br/>Informer / VM / 资产库
    participant MySQL as MySQL 财务账本库<br/>(账本表 + 游标表)

    Leader->>MySQL: 读取上次已结算游标 last_settled_bucket
    Note over Leader: 计算安全结算上限 safe_watermark = floor(now - 2m, 5m)<br/>预留 2 分钟缓冲等待监控指标与生命周期事件完整落齐
    loop 按 5 分钟步长逐桶推进 [B_start, B_start + 5m) 直至追平 safe_watermark
        Leader->>Sources: 拉取桶窗口内存活 Pod 区间、队列保底额度与空间存储实占字节
        Leader->>Leader: 精确裁剪重叠存活秒数 overlap = min(end, B_end) - max(start, B_start)
        Leader->>Leader: 匹配生效费率版本，折算保底/借用/潮汐卡时、空置卡时与存储积分
        Leader->>MySQL: 单桶事务：UPSERT 幂等写入明细行 + 原子推进 last_settled_bucket = B_end
    end
```

这套游标推进机制在工程上一次性化解了三类棘手边界异常：

1. **两分钟安全延迟缓冲（`Safety Lag`）**：游标从不抢跑结算“当前正在进行中”的未闭合分钟，而是始终推进到`floor(now - 2m, 5m)`，确保跨集群`SharedInformer`的容器启停时间戳以及[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)预聚合的[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter)指标均已稳定到齐；
2. **天然跨自然日与跨自然月零误差结转**：由于所有时间桶严格对齐整`5`分钟刻度（如`23:55:00 ~ 00:00:00`与次月一日`00:00:00 ~ 00:05:00`天然分属两个独立时间桶），连跑半个月的分布式预训练作业无需任何复杂的月底人工拆单脚本，按`bucket_start`所在的自然月聚合即可直接导出精确到秒的月度财务报表；
3. **崩溃重启自动追平且绝对幂等**：假设控制面因版本升级或数据库维护中断了`25`分钟，新当选的`Leader`实例启动后读取`last_settled_bucket`，会自动按顺序连续补算落后的`5`个时间桶；即使某个桶在写半途崩溃重跑，依靠`UNIQUE KEY uk_bucket_subject (bucket_start, cluster_id, subject_type, subject_id)`的`INSERT ... ON DUPLICATE KEY UPDATE`确定性覆盖语义，也绝不会产生一分钱的重复累加。

### 保底借用与vGPU潮汐多态卡时折算

在单个`5`分钟时间桶`[B_start, B_end)`内，计量器针对每个计算工作负载实例（覆盖交互开发机、数据处理`Ray`节点、分布式训练`Worker`、独立评测沙箱与在线推理副本）依次执行三步精确折算：

1. **有效存活时长裁剪**：取实例实际进入运行态时间`started_at`（调度排队`Pending`与镜像拉取阶段未独占物理卡且受超时约束的初始化前不计费；一经绑定物理卡进入容器运行态即开始计费）与终止时间`finished_at`（仍在运行则取`B_end`），同当前桶求交集秒数：
   ```text
   delta_t = max(0, min(finished_at, B_end) - max(started_at, B_start))  // 取值范围 [0, 300] 秒
   ```
2. **异构切分等效标准卡数换算**：若实例独占物理卡，则等效卡数`G_eq`等于物理卡数；若使用`MIG`硬件实例或[`HAMi`](https://github.com/Project-HAMi/HAMi)软切分`vGPU`，则同时读取容器请求的显存配额`M_req`与核心算力百分比`C_req`，按木桶短板原则取两者占整卡规格比例的较大值：
   ```text
   G_eq = sum_k( max(M_req_k / M_card, C_req_k / 100) )
   ```
   这样既防止了“只申`5%`算力却占满`75 GB`显存导致整张卡无法再分配给他人、却只付`5%`卡费”的套利漏洞，又让显存与算力同步切小的轻量任务实打实享受到按比例降费。
3. **队列级保底内消耗与跨队列借用动态切分**：对于同一团队在同一资源池队列下的全部并发非抢占任务，计量器按任务创建时间先后排序累加其桶内平均等效卡数——未超出该团队[`Volcano`](https://github.com/volcano-sh/volcano) `Queue Guarantee`保底额度的部分记为`Guaranteed`卡时，超出保底额度、弹性借用集群公共空闲池的部分自动拆分记为`Borrowed`卡时；而显式标记允许被高优业务抢占驱逐（`Reclaimable / Spot`）的潮汐错峰任务，则直接归入`Reclaimable`潮汐折扣卡时并乘以折扣乘数。

### 热盘与对象存储容量时间积分账本

为了彻底堵住“月底快照前临时删文件逃单”的漏洞，平台将各工作空间在`XSKY MeshFS`高性能并行网盘与`XSKY XEOS`对象存储中的容量消耗同步纳入同一套时间桶积分体系：

- **计费容量口径**：对已配置独占硬预留目录配额的高性能热盘空间，按`max(实际占用字节, 独占保底预留字节)`核算（独占预留意味着底层存储池已为其锁定容量）；对按需共享增长的对象存储制品与未锁死保底的共享目录，则按统一资产平台与底层存储配额接口回报的**去重后实际归属字节数**核算（跨空间通过只读影子卷或`CAS`硬链接零拷贝共享的公共基座模型，记入公共基座科目，绝不向各引用团队重复收多份存储费）；
- **时间积分折算公式**：设某工作空间在当前`5`分钟时间桶（时长`delta_h = 5 / 60`小时）内的计费容量为`S_bytes`，当前自然月总小时数为`H_month`（如`30`天月份为`720`小时，`31`天月份为`744`小时），对应存储介质单价为`P_tb_month`（元/`TiB-月`），则该桶应计存储费用为：
  ```text
  C_storage(B) = (S_bytes / 1024^4) * (delta_h / H_month) * P_tb_month
  ```
  即便某个实验任务只在月中狂写了`100 TiB`中间检查点并存放了`10`天便被清理，时间积分账本也能毫厘不差地记录下这`10`天（`2880`个时间桶）对应的`1/3`月存储费用，从而用真实账单驱动团队养成配置检查点保留上限（`save_total_limit`）与及时冷迁归档的工程习惯。

## 资源定价与时间桶账本参考实现

下面给出大仓`apps/backend/internal/service/finops`模块落地的**核心`MySQL`幂等账本表结构契约**以及**水位游标推进与多态卡时、冷热存储积分结算的`Go`核心参考实现**。

### 幂等计量账本核心表结构契约

```sql
-- 1. 不可变版本化费率表：调价时新增版本区间，绝不覆写历史已生效记录
CREATE TABLE IF NOT EXISTS finops_rate_card (
    id                BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    pool_code         VARCHAR(64)    NOT NULL COMMENT '抽象资源池或存储层级编码，如 train-h800-rdma / storage-meshfs-hot',
    resource_kind     VARCHAR(32)    NOT NULL COMMENT 'GPU_POOL 或 STORAGE_TIER',
    base_unit_price   DECIMAL(12, 4) NOT NULL COMMENT '基准单价：元/标准卡时 或 元/TiB-月',
    borrowed_factor   DECIMAL(6, 4)  NOT NULL DEFAULT 1.0000 COMMENT '跨队列非抢占弹性借用费率系数',
    spot_factor       DECIMAL(6, 4)  NOT NULL DEFAULT 0.6000 COMMENT '潮汐可抢占队列折扣系数',
    effective_from    DATETIME       NOT NULL COMMENT '费率生效起始时间（含）',
    effective_to      DATETIME       NOT NULL DEFAULT '9999-12-31 23:59:59' COMMENT '费率失效时间（不含）',
    KEY idx_pool_window (pool_code, effective_from, effective_to)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='智算FinOps版本化基准费率表';

-- 2. 时间桶结算水位游标表：单行状态机保障控制面重启断点续算
CREATE TABLE IF NOT EXISTS finops_metering_cursor (
    cursor_name         VARCHAR(64) PRIMARY KEY,
    last_settled_bucket DATETIME    NOT NULL COMMENT '最近一次已完整落盘的5分钟时间桶结束时刻',
    updated_at          DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='FinOps时间桶水位游标表';

-- 3. 5分钟时间桶多态资源明细账本：联合唯一键保障任意重放绝对幂等
CREATE TABLE IF NOT EXISTS finops_resource_ledger_5m (
    id                   BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    bucket_start         DATETIME       NOT NULL COMMENT '5分钟对齐桶起点，如 2026-12-23 14:05:00',
    billing_month        CHAR(7)        NOT NULL COMMENT '自然结转月份 YYYY-MM，加速月结聚合',
    cluster_id           VARCHAR(64)    NOT NULL,
    pool_code            VARCHAR(64)    NOT NULL,
    subject_type         VARCHAR(32)    NOT NULL COMMENT 'WORKLOAD / STORAGE_WORKSPACE / UNALLOCATED',
    subject_id           VARCHAR(128)   NOT NULL COMMENT '工作负载ID、空间存储键或平台空置虚拟科目ID',
    team_id              VARCHAR(64)    NOT NULL,
    workspace_id         VARCHAR(64)    NOT NULL,
    model_pool_name      VARCHAR(64)    NOT NULL DEFAULT '' COMMENT '非空代表归属多租共享在线推理池',
    rate_version_id      BIGINT UNSIGNED NOT NULL COMMENT '命中的不可变费率版本ID',
    guaranteed_gpu_hours DECIMAL(12, 6) NOT NULL DEFAULT 0 COMMENT '保底配额内等效标准卡时',
    borrowed_gpu_hours   DECIMAL(12, 6) NOT NULL DEFAULT 0 COMMENT '跨队列弹性借用等效标准卡时',
    spot_gpu_hours       DECIMAL(12, 6) NOT NULL DEFAULT 0 COMMENT '潮汐可抢占等效标准卡时',
    storage_tib_hours    DECIMAL(14, 6) NOT NULL DEFAULT 0 COMMENT '桶内折算存储 TiB-小时积分',
    avg_sm_active_pct    DECIMAL(5, 2)  NOT NULL DEFAULT 0 COMMENT 'DCGM SM_ACTIVE 核心计算活跃度均值',
    is_exempt_window     TINYINT(1)     NOT NULL DEFAULT 0 COMMENT '是否处于运行期标记的合法低利用豁免窗口',
    cost_cny             DECIMAL(14, 4) NOT NULL DEFAULT 0 COMMENT '本桶最终结算金额（元）',
    UNIQUE KEY uk_bucket_subject (bucket_start, cluster_id, subject_type, subject_id),
    KEY idx_month_team (billing_month, team_id, workspace_id),
    KEY idx_infer_pool_window (model_pool_name, bucket_start)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='FinOps 5分钟时间桶多态算力与存储明细账本';
```

### 水位游标切桶与算力存储结算代码

```go
// apps/backend/internal/service/finops/resource_metering_ref.go
// 5 分钟水位游标推进、跨期切片对齐、保底/借用/vGPU/潮汐折算与冷热存储积分核心参考实现
package finops

import (
	"context"
	"math"
	"sort"
	"time"
)

const (
	BucketDuration = 5 * time.Minute
	SafetyLag      = 2 * time.Minute // 预留 2 分钟等待跨集群事件与监控指标落齐
	TiBBytes       = 1024.0 * 1024.0 * 1024.0 * 1024.0
)

type RateCard struct {
	VersionID      uint64
	PoolCode       string
	BaseUnitPrice  float64 // 算力池为 元/标准卡时；存储层为 元/TiB-月
	BorrowedFactor float64 // 如 1.05（平价借用可设为 1.00）
	SpotFactor     float64 // 如 0.60（潮汐可抢占 6 折激励）
}

type WorkloadWindowSample struct {
	ClusterID       string
	PoolCode        string
	WorkloadID      string
	TeamID          string
	WorkspaceID     string
	ModelPoolName   string // 非空表示多租共享在线推理池副本
	CreatedAt       time.Time
	StartedAt       time.Time
	FinishedAt      *time.Time // nil 表示在当前采样时刻仍处于运行态
	PhysicalCards   int        // 整卡独占数；若为 MIG/HAMi 切分则置 0 并填下方切片配比
	SliceVRAMRatio  float64    // vGPU 申请显存占整卡比例 (0~1]
	SliceCoreRatio  float64    // vGPU 申请算力占整卡比例 (0~1]
	IsReclaimable   bool       // 是否声明为允许抢占的潮汐弹性负载
	TeamGuarantee   float64    // 该团队在当前资源池队列的 Volcano Guarantee 保底卡数
	AvgSMActivePct  float64    // VictoriaMetrics 聚合的桶内 DCGM SM_ACTIVE 均值 (0~100)
	IsExemptWindow  bool       // 运行期治理模块标记的合法豁免窗口（冷启动/写Checkpoint/评测等）
}

type StorageWindowSample struct {
	ClusterID     string
	StorageTier   string // 如 storage-meshfs-hot 或 storage-xeos-cold
	TeamID        string
	WorkspaceID   string
	UsedBytes     int64
	ReservedBytes int64 // 硬预留独占目录配额字节（共享按需池为 0）
}

type LedgerRow5m struct {
	BucketStart        time.Time
	BillingMonth       string
	ClusterID          string
	PoolCode           string
	SubjectType        string
	SubjectID          string
	TeamID             string
	WorkspaceID        string
	ModelPoolName      string
	RateVersionID      uint64
	GuaranteedGPUHours float64
	BorrowedGPUHours   float64
	SpotGPUHours       float64
	StorageTiBHours    float64
	AvgSMActivePct     float64
	IsExemptWindow     bool
	CostCNY            float64
}

// ComputeSafeBuckets 根据上次已结算游标与当前墙钟时间，生成待顺序补算的 5 分钟对齐时间桶序列
func ComputeSafeBuckets(lastSettledEnd, now time.Time) []time.Time {
	safeUpper := now.UTC().Add(-SafetyLag).Truncate(BucketDuration)
	alignedCursor := lastSettledEnd.UTC().Truncate(BucketDuration)
	if !alignedCursor.Before(safeUpper) {
		return nil
	}
	var buckets []time.Time
	for cur := alignedCursor; cur.Before(safeUpper); cur = cur.Add(BucketDuration) {
		buckets = append(buckets, cur)
	}
	return buckets
}

// SettleSingleBucket 幂等结算单个 5 分钟时间桶 [bStart, bEnd) 内的多态卡时、空置损耗与冷热存储积分
func SettleSingleBucket(
	_ context.Context,
	bStart time.Time,
	poolTotalAvailableGPUs map[string]float64, // key: clusterID + "|" + poolCode
	workloads []WorkloadWindowSample,
	storages []StorageWindowSample,
	rates map[string]RateCard, // 已按 bStart 时刻匹配生效的费率表字典
) []LedgerRow5m {
	bEnd := bStart.Add(BucketDuration)
	billingMonth := bStart.Format("2006-01")
	bucketHours := BucketDuration.Hours() // 5.0 / 60.0 小时

	// 按创建时间稳定排序，确保同一团队并发任务的“保底内 vs 超额借用”切分顺序确定可重现
	sortedWL := append([]WorkloadWindowSample(nil), workloads...)
	sort.Slice(sortedWL, func(i, j int) bool {
		if sortedWL[i].CreatedAt.Equal(sortedWL[j].CreatedAt) {
			return sortedWL[i].WorkloadID < sortedWL[j].WorkloadID
		}
		return sortedWL[i].CreatedAt.Before(sortedWL[j].CreatedAt)
	})

	teamGuaranteeUsed := make(map[string]float64) // key: poolKey + "|" + teamID -> 已占保底等效卡数
	poolConsumedEqGPUs := make(map[string]float64)
	rows := make([]LedgerRow5m, 0, len(sortedWL)+len(storages)+len(poolTotalAvailableGPUs))

	// 1. 结算工作负载多态算力卡时（保底 / 跨队列借用 / 潮汐抢占 + vGPU 配比折算）
	for _, w := range sortedWL {
		rate, ok := rates[w.PoolCode]
		if !ok {
			continue
		}
		overlapSec := overlapSeconds(w.StartedAt, w.FinishedAt, bStart, bEnd)
		if overlapSec <= 0 {
			continue
		}
		eqCards := float64(w.PhysicalCards)
		if eqCards <= 0 {
			eqCards = math.Max(w.SliceVRAMRatio, w.SliceCoreRatio)
		}
		if eqCards <= 0 {
			continue
		}

		timeRatio := overlapSec / BucketDuration.Seconds() // (0, 1]
		avgEqCardsInBucket := eqCards * timeRatio          // 折合到整个 5 分钟桶的平均并发等效卡数
		totalEqHours := eqCards * (overlapSec / 3600.0)

		poolKey := w.ClusterID + "|" + w.PoolCode
		poolConsumedEqGPUs[poolKey] += avgEqCardsInBucket

		var guarHours, borrowHours, spotHours, cost float64
		if w.IsReclaimable {
			spotHours = totalEqHours
			cost = spotHours * rate.BaseUnitPrice * rate.SpotFactor
		} else {
			teamKey := poolKey + "|" + w.TeamID
			remGuarCards := math.Max(0, w.TeamGuarantee-teamGuaranteeUsed[teamKey])
			guarCards := math.Min(avgEqCardsInBucket, remGuarCards)
			teamGuaranteeUsed[teamKey] += guarCards

			guarShare := guarCards / avgEqCardsInBucket
			guarHours = totalEqHours * guarShare
			borrowHours = totalEqHours - guarHours
			cost = guarHours*rate.BaseUnitPrice + borrowHours*rate.BaseUnitPrice*rate.BorrowedFactor
		}

		rows = append(rows, LedgerRow5m{
			BucketStart:        bStart,
			BillingMonth:       billingMonth,
			ClusterID:          w.ClusterID,
			PoolCode:           w.PoolCode,
			SubjectType:        "WORKLOAD",
			SubjectID:          w.WorkloadID,
			TeamID:             w.TeamID,
			WorkspaceID:        w.WorkspaceID,
			ModelPoolName:      w.ModelPoolName,
			RateVersionID:      rate.VersionID,
			GuaranteedGPUHours: round6(guarHours),
			BorrowedGPUHours:   round6(borrowHours),
			SpotGPUHours:       round6(spotHours),
			AvgSMActivePct:     w.AvgSMActivePct,
			IsExemptWindow:     w.IsExemptWindow,
			CostCNY:            round4(cost),
		})
	}

	// 2. 结算各算力池未分配空置损耗（记入 __platform_unallocated__ 独立科目，绝不污染业务单价）
	for poolKey, totalAvailCards := range poolTotalAvailableGPUs {
		unallocCards := math.Max(0, totalAvailCards-poolConsumedEqGPUs[poolKey])
		if unallocCards <= 1e-6 {
			continue
		}
		clusterID, poolCode := splitPoolKey(poolKey)
		rate, ok := rates[poolCode]
		if !ok {
			continue
		}
		unallocHours := unallocCards * bucketHours
		rows = append(rows, LedgerRow5m{
			BucketStart:        bStart,
			BillingMonth:       billingMonth,
			ClusterID:          clusterID,
			PoolCode:           poolCode,
			SubjectType:        "UNALLOCATED",
			SubjectID:          "__platform_unallocated__:" + poolCode,
			TeamID:             "__platform_idle__",
			WorkspaceID:        "__platform_idle__",
			RateVersionID:      rate.VersionID,
			GuaranteedGPUHours: round6(unallocHours),
			CostCNY:            round4(unallocHours * rate.BaseUnitPrice),
		})
	}

	// 3. 结算各工作空间 MeshFS 热盘与 XEOS 对象存储容量时间积分（防月末删文件逃单）
	monthHours := hoursInCalendarMonth(bStart)
	for _, st := range storages {
		rate, ok := rates[st.StorageTier]
		if !ok {
			continue
		}
		billableBytes := math.Max(float64(st.UsedBytes), float64(st.ReservedBytes))
		if billableBytes <= 0 {
			continue
		}
		tib := billableBytes / TiBBytes
		tibHours := tib * bucketHours
		cost := tib * (bucketHours / monthHours) * rate.BaseUnitPrice

		rows = append(rows, LedgerRow5m{
			BucketStart:     bStart,
			BillingMonth:    billingMonth,
			ClusterID:       st.ClusterID,
			PoolCode:        st.StorageTier,
			SubjectType:     "STORAGE_WORKSPACE",
			SubjectID:       st.WorkspaceID + ":" + st.StorageTier,
			TeamID:          st.TeamID,
			WorkspaceID:     st.WorkspaceID,
			RateVersionID:   rate.VersionID,
			StorageTiBHours: round6(tibHours),
			CostCNY:         round4(cost),
		})
	}
	return rows
}

func overlapSeconds(start time.Time, end *time.Time, bStart, bEnd time.Time) float64 {
	effStart := start
	if effStart.Before(bStart) {
		effStart = bStart
	}
	effEnd := bEnd
	if end != nil && end.Before(bEnd) {
		effEnd = *end
	}
	if !effEnd.After(effStart) {
		return 0
	}
	return effEnd.Sub(effStart).Seconds()
}

func hoursInCalendarMonth(t time.Time) float64 {
	firstOfMonth := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC)
	firstOfNext := firstOfMonth.AddDate(0, 1, 0)
	return firstOfNext.Sub(firstOfMonth).Hours()
}

func splitPoolKey(k string) (string, string) {
	for i := 0; i < len(k); i++ {
		if k[i] == '|' {
			return k[:i], k[i+1:]
		}
	}
	return "", k
}

func round4(v float64) float64 { return math.Round(v*1e4) / 1e4 }
func round6(v float64) float64 { return math.Round(v*1e6) / 1e6 }
```

## 总结

构建智算`FinOps`平台的底座篇，核心目标是**在不侵入底层硬件`CMDB`与资产运行态的前提下，为整座千卡集群立起一把公平、抗重启、经得起财务审计的资源度量标尺**：

1. **严守只读事实消费边界与透明`TCO`建模**：划清同硬件`CMDB`、数字资产平台、训练运行期保护及`AI`网关的四方分工；基于服务器网存折旧（`CapEx`）与液冷机房`PUE`电费（`OpEx`）推导标准卡时基准价，将未售空置算力独立挂账并用不可变版本化费率表锁死历史账单一致性。
2. **落地`5`分钟时间桶水位游标与跨期幂等切分**：通过预留安全缓冲的游标状态机与联合唯一键幂等写入，彻底解决超长训练跨自然月结转、弹性副本高频扩缩以及控制面滚动重启带来的漏单与重算难题。
3. **打通多态算力折算与冷热存储时间积分**：在统一时间桶内精细拆分保底内消耗、跨队列弹性借用、`MIG / HAMi vGPU`配比折算与潮汐可抢占折扣，并对`MeshFS`热盘与`XEOS`对象存储执行容量时间积分，堵住月末快照逃单漏洞。

底层算力与存储的每一笔账单精确落库后，紧接而来的高阶运营难题是：**多部门共用的在线推理池如何破解夜间低谷空载导致的“天价`Token`单价”悖论？`PD`分离异构池与多`LoRA`共享基座如何公平分账？积累的效能底账又如何转化为配额回收与预算软限流治理闭环**？下一篇[推理Token成本穿透与效能运营：空载分摊、预算治理与降本闭环](/ai/thousand-gpu-cluster/inference-token-cost-attribution-idle-allocation-and-finops-governance)将继续深入拆解。

## 参考资料

- [FinOps Foundation: FinOps for AI Workloads & Cloud Financial Management Overview](https://www.finops.org/wg/finops-for-ai-overview/)
- [CNCF OpenCost: Vendor-Neutral Open-Source Kubernetes & GPU Cost Monitoring](https://github.com/opencost/opencost)
- [OpenCost Specification: Shared Overhead, Idle Allocation & GPU Cost Modeling](https://opencost.io/docs/specification/)
- [Kubecost: Kubernetes Cost Visibility & Allocation Platform](https://github.com/kubecost/kubecost)
- [Volcano: Cloud Native Batch Scheduling System & Hierarchical Queue Quota](https://github.com/volcano-sh/volcano)
- [CNCF HAMi: Heterogeneous AI Computing Virtualization & vGPU Sharing](https://github.com/Project-HAMi/HAMi)
- [VictoriaMetrics Documentation: Recording Rules & Metrics Aggregation](https://docs.victoriametrics.com/victoriametrics/vmalert/)
- [NVIDIA DCGM Exporter: GPU Profiling & Telemetry Metrics for Kubernetes](https://github.com/NVIDIA/dcgm-exporter)
