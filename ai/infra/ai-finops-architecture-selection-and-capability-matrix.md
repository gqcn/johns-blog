---
title: "72 | 智算FinOps架构设计与选型：成本痛点、四方正交边界与全栈模块矩阵"
url: "https://johng.cn/ai/infra/ai-finops-architecture-selection-and-capability-matrix"
markdown_url: "https://johng.cn/ai/infra/ai-finops-architecture-selection-and-capability-matrix.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.8 智算FinOps成本与效能运营平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-24"
updated: "2026-11-28"
description: "千卡智算集群折旧电费高昂且自建卡池与外采商业API并存，若混淆硬件台账与财务运营极易沦为算力存储大锅饭。剖析成本黑盒痛点与四方正交职责边界，对比三种分摊架构及OpenCost与FOCUS选型，拆解四层架构、五大模块矩阵与只读计量契约。"
keywords: ["千卡集群实战", "智算FinOps", "算力成本运营", "FinOps架构设计", "四方正交边界", "只读计量事实源", "OpenCost选型对比", "Kubecost对比", "FinOps FOCUS规范", "成本分摊架构演进", "算力与存储大锅饭", "双层成本穿透归因", "外采商业API统一账本", "历史效能画像契约", "训推一体平台", "Monorepo大仓模块", "GoFrame控制面", "单位经济模型"]
---

# 72 | 智算FinOps架构设计与选型：成本痛点、四方正交边界与全栈模块矩阵

:::tip 阅读提示
在整套`AI Infra`平台建设中，[开发训练平台](https://johng.cn/ai/infra/ai-platform-engineering/distributed-training-and-pipeline)与[推理服务与AI网关平台](https://johng.cn/ai/infra/ai-platform-engineering/distributed-inference-and-ai-gateway)是与底层算力拓扑及流式流量耦合最深的两大核心工程域；智算`FinOps`则定位为横向贯穿全栈的**成本核算与效能运营中枢**。本篇作为该栏目的架构总纲，聚焦**为什么要建智算`FinOps`、如何与上下游平台划清四方只读边界、不同阶段如何选型`OpenCost`或内聚自研，以及五大核心功能模块如何分工咬合**；初读掌握本篇即可立住全局坐标，后续三篇再逐一展开各模块的设计与代码实现。
:::

## 智算成本黑盒痛点与四方边界

![算力存储大锅饭痛点、横向FinOps四方职责边界与大仓五大核心模块全景](https://johng.cn/assets/images/image-21da0588ac063a4efbc7f32ce7810243.webp)

一座千卡规模的智算中心，叠加八卡计算服务器采购折旧（`CapEx`）、高速`RDMA`无损交换网络与并行存储分摊以及高密液冷机房电费维保（`OpEx`），每年综合持有成本（`TCO`）动辄高达数千万元。当数据处理、统一资产、开发训练、模型评测与在线推理网关五大核心业务子平台全面投产、数十个研发与业务团队共池运转后，缺乏精细化财务与效能度量的集群很快就会失控。

### 四类典型的算力存储与推理成本痛点

在未建立统一的智算`FinOps`运营平台（大仓`apps/backend/internal/service/finops`模块）之前，多部门共池使用智算资源普遍会陷入四类“大锅饭”困境：

1. **静态配额掩盖囤卡空占，切卡与潮汐错峰缺乏价格杠杆**：各业务部门年初争抢数百张卡的保底队列配额（`Guarantee`），拿到额度后带卡开发机长挂不退、跨队列弹性借用（`Borrowed`）免费白用；用`1/4`显存`vGPU`切片跑轻量验证与独占整张`80 GB`物理卡按同样口径记账，夜间随时可能被在线业务抢占驱逐的潮汐任务与全价保底任务同价，导致无人愿意主动选小切片或让渡闲时算力；
2. **只盯`GPU`卡时，放任`PB`级冷热存储沦为隐形成本黑洞**：早期内部账单往往只统计显卡占用时长，完全忽略各工作空间在`XSKY MeshFS`高性能全闪并行文件系统与`XSKY XEOS`对象存储中堆积的数百`TB`过期中间`Checkpoint`与重复语料副本，甚至滋生团队赶在月底单点快照前临时删文件规避统计、次日再重新写满的“月末突击逃单”乱象；
3. **按任务首尾时间粗算引发长训跨月失真与重启丢账**：不少平台在作业结束事件上简单用`(finished_at - started_at) × 申请卡数`一次性补算账单——一旦遇到连跑`20`天跨越两个财务自然月的大模型预训练、随昼夜流量每小时高频扩缩的无状态推理副本，或是控制面自身滚动升级重启，账单立刻出现跨月结转失真、在途任务漏记或重复累加；
4. **共享推理池低谷“天价单价”失真与内外模型账单割裂**：二十个下游业务共用同一套`32`卡公共模型推理池时，按纯流量占比分摊会在夜间低谷算出暴涨千倍的荒诞单价，`PD`分离异构池与多`LoRA`共基座更算不清细账；同时企业通过`AI`网关外采商业公有云大模型`API`的现金支出与内部自建卡池折旧账单各自孤立，管理层看清一笔`AI`业务的真实全口径投入难如登天。

### 四方正交职责边界与只读事实消费

在动手设计`FinOps`架构前，必须首先确立一条防耦合铁律：**`FinOps`平台是全栈计量事实的“只读消费方与财务效能大脑”，绝不是底层物理硬件、数字制品或请求路由的“实体事实源（`Source of Truth`）”**。

在大仓模块化单体中，`finops`模块通过显式单向只读接口同四大关联平台严守正交职责边界：

| 关联平台 | 实体事实源职责 | 只读计量事实 | `FinOps`决策信号 |
| :---: | :--- | :--- | :--- |
| **智算底座与资源池平台** | 管理服务器与交换机采购原值、折旧年限、拓扑对账、三池切卡及坏卡`RMA`在役状态 | 各抽象算力池在役卡数、批次`CapEx`摊销基线、机房实测`PUE`电价与外租云卡合同单价 | 各资源池未售空置率（`Unallocated`）与潮汐混部填充率运营考核报表 |
| **统一`AI`资产平台** | 托管数据集、模型权重与镜像的`CAS`不可变血缘、冷热预热及引用计数`GC` | 各工作空间在全闪热盘与对象存储中的去重实占字节、独占预留配额与公共基座共享标记 | 超期零读取“僵尸热盘资产”清单与一键冷迁归档治理处方单 |
| **开发训练平台** | 执行单作业`30 ~ 60`秒微观旁路探测、五类合法低利用窗口豁免与实时优雅止损 | 存活实例生命周期区间、保底/借用/潮汐队列属性、`DCGM`核心活跃度与`is_exempt_window`豁免标签 | 输出同模板历史稳定运行画像供事前规格推荐；向`Volcano`输出队列借用冻结指令 |
| **推理服务与`AI`网关平台** | 承载无状态/`PD`分离推理编排、虚拟密钥两阶段`Token`预冻冲正及外采商业模型代理 | 准入标定单副本额定容量`CertifiedCapEqTokens`；租户级未命中输入、前缀缓存命中、输出`Token`及外采`API`实结流水 | 各模型池单百万`Token`真实成本信号灯；预算超水位时的非生产环境虚拟密钥软限流与降级策略 |

## 成本分摊架构演进与方案选型

围绕如何度量与分摊智算集群成本，企业完全不必在百卡起步第一天就上马全套复杂分账系统，行业实践通常经历三代架构演进。

![千卡智算平台三大FinOps成本计量与分摊架构演进对比](https://johng.cn/assets/images/image-1-eae4a3c9fc70ad55a862097aeb16212a.webp)

### 三种成本计量与分摊演进路线对比

1. **阶段一：粗放静态配额包月分摊架构**
   财务直接按各部门年初获批的**保底物理卡数**按月固定分摊整座机房折旧与电费，不采集任务实际运行时长。该方式实现成本近乎为零，但彻底抹杀了跨队列弹性借还与错峰让渡的经济激励——多囤配额空转毫无成本代价，主动退卡也无账单减免，**适用于单机房百卡以内、两三个团队物理独占机器的极早期验证阶段**。
2. **阶段二：多池差异化折算卡时与存储积分账本架构**
   按各资源池真实`TCO`核定标准卡时基准单价，以固定时间桶记录每个开发、数据处理、训练与评测负载的运行卡时，对`MIG / vGPU`切片、跨队列借用与潮汐可抢占任务叠加差异化折算系数，并同步对冷热存储执行容量时间积分。该方案能有效引导研发主动切换无卡开发机、细粒度切卡与夜间错峰队列，**适用于以内部算法研发训练为主、尚未建设多部门共用在线推理池的成长期集群**。
3. **阶段三：底层资源账本加网关`Token`双层穿透与混合账单架构**
   将**底层基础设施算力与存储时间桶账本**同**上层`AI`网关多租流式`Token`及外采商业`API`结算流水**横向咬合——专有训练、开发与存储负载直计所属工作空间账单；多租共享在线推理池的窗口总硬件成本则通过“保底固定 + 流量变动”双轨模型穿透分摊至下游调用部门，并与外采公有云模型账单合并输出统一的部门级`AI`总支出与**单百万等效`Token`真实成本**，**适用于同时承载多租训练、公共在线推理与混合模型路由的中大型训推一体平台**。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 22, "rankSpacing": 42, "padding": 16}}}%%
flowchart LR
    S1["<b>阶段一 · 静态包月期</b><br/>百卡以内 · 固定团队独占<br/><b>按保底卡数包月分摊</b><br/>零计量开发，无借还激励"] ==>|"多团队共池<br/>引入切卡与混部"| S2["<b>阶段二 · 多态资源账本期</b><br/>数百卡 · 研发训练为主<br/><b>5 分钟时间桶卡时 + 存储积分</b><br/>切卡折算与潮汐折扣杠杆"] ==>|"公共推理投产<br/>混合云 API 并存"| S3["<b>阶段三 · 双层穿透闭环期</b><br/>千卡训推一体 · 多租共享推理<br/><b>资源底账 + Token 双轨穿透 + 预算软限</b><br/>对齐 FOCUS 统一内外成本与效能处方"]

    classDef st1 fill:#F8FAFC,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef st2 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef st3 fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class S1 st1;
    class S2 st2;
    class S3 st3;
```

| 评估维度 | 静态配额包月 | 多池资源账本 | **双层穿透混合账本** |
| :---: | :--- | :--- | :--- |
| **弹性借还与切卡错峰激励** | 无（变相鼓励囤积保底配额） | **强（切分折算与潮汐折扣驱动提效）** | **强（覆盖训推存全链路价格信号）** |
| **冷热存储防逃单计量** | 无或仅看月末单点快照 | **支持时间积分精准核算`TiB-月`** | **支持时间积分核算并联动冷迁清理** |
| **共享推理与外采`API`透明度** | 完全黑盒 | 仅知推理池总卡费，不知下游调用单价 | **剥离低谷空载产出百万`Token`成本并统合外采账单** |
| **适用场景边界** | 极早期少量机器物理静态切分 | 纯内部训练研发或推理物理独占集群 | **多租共池训练、公共在线推理与混合路由平台** |

### 开源方案与行业规范深度选型对比

在工程落地上，团队通常会重点评估云原生社区主流的成本监控开源项目（**[`CNCF OpenCost`](https://github.com/opencost/opencost)**、**[`Kubecost`](https://github.com/kubecost/kubecost)**社区版）以及[`FinOps Foundation`](https://www.finops.org/)发布的开放账单数据规范（**[`FOCUS`](https://focus.finops.org/)，`FinOps Open Cost and Usage Specification`**）。下表横向对比主流方案与大仓内聚`finops`模块的技术边界：

| 对比维度 | **[`CNCF OpenCost`](https://github.com/opencost/opencost)** | **[`Kubecost`](https://github.com/kubecost/kubecost)**社区版 | **[`FinOps FOCUS`](https://focus.finops.org/)** | **大仓内聚`finops`** |
| :---: | :--- | :--- | :--- | :--- |
| **核心定位与采集机制** | `CNCF`云原生容器成本核算引擎，实时查询[`Prometheus`](https://github.com/prometheus/prometheus) + [`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter)计算节点与容器开销 | 内置`OpenCost`内核，补充单集群可视化报表、基础存储归因与预算告警面板 | 跨云厂商与`SaaS / AI API`的统一成本与用量表结构标准（非独立运行软件） | 融合多集群瘦身`Informer`、[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)、资产快照与网关流水，幂等落盘`MySQL`账本 |
| **智算特色调度适配度** | 遵循通用容器请求/用量分摊，原生缺乏[`Volcano`](https://github.com/volcano-sh/volcano)保底/借用拆分、潮汐折扣与并行网盘配额积分 | 单集群容器体验成熟，但多集群[`HAMi`](https://github.com/Project-HAMi/HAMi) `vGPU`木桶折算与队列借还定价需大量外围改造 | 原生定义`Capacity Reservation`（保底预留）与`Spot / Usage`（按量/抢占）标准计费语义分类 | **原生支持整卡/`MIG`/`HAMi vGPU`折算、保底/借用/潮汐三态计价及`MeshFS / XEOS`双层存储积分** |
| **`Token`穿透与混合账单** | 聚焦基础设施容器层，不感知上层`AI`网关`SSE`流式`Token`与前缀缓存折扣 | 社区版不覆盖`PD`分离、多`LoRA`共基座及单百万`Token`双轨空载剥离核算 | `v1.1+`支持将自建基础设施摊销与外部商业大模型`Token`账单归一化到同一行模型 | **打通自建推理池双轨`Token`穿透归因，并对齐`FOCUS`分类统一纳管网关外采商业`API`支出** |
| **财务可审计性与防丢账** | 强依赖时序库样本保留窗，指标降采样或过期后难以重现精确到分的跨自然月财务历史底账 | 社区版长周期历史账单留存受限，调价易影响动态回溯一致性 | 定义`EffectiveCost / BilledCost / ListUnitPrice`标准财务对账口径 | **不可变版本化费率快照与`5`分钟时间桶落盘明细解耦，支持断点补算与跨月零误差财务审计** |

综合评估可见，不同规模团队的选型策略非常清晰：
- **单集群轻量起步场景**：如果团队当前仅运维单套`Kubernetes`集群、以常规容器与独立独占模型服务为主，且无需跨队列借还定价或共享推理`Token`穿透分账，直接部署**`CNCF OpenCost`**（或**`Kubecost`**社区版）配合`DCGM Exporter`即可开箱获得清晰的容器级成本可观测性，无需重复自研。
- **多集群训推一体平台场景**：面对多集群异构算力池、`Volcano`层级队列借用与潮汐混部、共享并行文件系统积分以及多租公共推理池`Token`分账诉求，本架构采用**“吸收开源规范精华 + 大仓薄控制面内聚实现”**的策略——借鉴[`OpenCost`空置与共享开销分摊规范](https://opencost.io/docs/specification/)处理未分配卡时，参考[`FOCUS`统一成本分类模型](https://focus.finops.org/)对齐自建卡池摊销与外采商业`API`账单，在`Go 1.27+` + [`GoFrame v2`](https://github.com/gogf/gf) + `MySQL`控制面中实现轻量高可靠的`finops`领域模块。

## 四层协同架构与核心模块矩阵

![智算FinOps开源方案与FOCUS规范选型取舍、L0至L3自底向上四层计量归因流水线及跨模块单向只读契约闭环](https://johng.cn/assets/images/image-2-d76cc91fde052acba4fb6b9d9c0926c5.webp)

### 自底向上的四层计量归因与治理架构

在大仓控制面内部，`finops`模块按数据加工深度自底向上划分为**定价基线层（`L0`）、资源底账层（`L1`）、业务穿透层（`L2`）与效能预算运营层（`L3`）**四层流水线，每一层均建立在前一层确定性落盘的幂等账本之上：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 46, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph L0 ["<span style='white-space:nowrap'><b>L0 定价基线层 · 物理 TCO 建模与不可变版本化费率引擎（pricing-model）</b></span>"]
        direction LR
        TCO["<b>CMDB 在役硬件折旧（CapEx）+ 液冷机房 PUE 电费（OpEx）+ 云租卡合同价</b><br/>推导各算力池标准卡时与冷热存储 TiB-月基准单价 · 维护带生效时间窗的不可变费率表"]
    end

    subgraph L1 ["<span style='white-space:nowrap'><b>L1 资源底账层 · 5 分钟水位游标与多态算力存储幂等账本（resource-metering）</b></span>"]
        direction LR
        DirectLedger["<b>专有工作负载与存储时间积分账本</b><br/>数据处理 / 开发 / 训练 / 评测实例保底·借用·vGPU·潮汐卡时<br/>MeshFS 热盘与 XEOS 冷存积分 · 公共基座 CAS 免重计"]
        PoolLedger["<b>共享推理池与未分配空置科目账本</b><br/>按 5 分钟桶精确聚合各共享推理池总卡费 C_pool(W)<br/>未售空置卡时独立记入 __platform_unallocated__"]
        DirectLedger ~~~ PoolLedger
    end

    subgraph L2 ["<span style='white-space:nowrap'><b>L2 业务穿透层 · 共享推理双轨归因与混合 API 统一账本（token-economics）</b></span>"]
        direction LR
        SelfAttr["<b>自建共享推理池双轨穿透归因</b><br/>耦合 eval 认证容量剥离低谷空载热备费<br/>覆盖常规池、PD 分离异构池、多 LoRA 与语义路由"]
        ExtAPI["<b>外采商业模型 API 统一归口（对齐 FOCUS）</b><br/>汇聚 AI 网关出口商业凭证实结现金流水<br/>同自建穿透账单合并产出部门全口径 Token 单位经济"]
        SelfAttr ~~~ ExtAPI
    end

    subgraph L3 ["<span style='white-space:nowrap'><b>L3 运营闭环层 · 四象限效能审计、三级预算软限流与月结对账（efficiency-audit &amp; billing-budget）</b></span>"]
        direction LR
        Audit["<b>跨周期四象限效能巡检与治理处方</b><br/>剔除 is_exempt_window 豁免桶定位囤卡空烧与僵尸热盘<br/>自动签发切卡/潮汐/配额下调/冷迁处方并反哺 agentops 画像"]
        Budget["<b>Showback/Chargeback 月结与三级预算软限流</b><br/>双栏导出直接消耗与空置公摊财务月结单<br/>80%/100%/120% 阶梯收回借用权与测试流，严保 prod 零断流"]
        Audit ~~~ Budget
    end

    L0 ==>|"<span style='white-space:nowrap'>按时间桶起点匹配生效费率版本快照</span>"| L1
    L1 ==>|"<span style='white-space:nowrap'>输出部门直计底账与共享推理池窗口硬件总成本</span>"| L2
    L2 ==>|"<span style='white-space:nowrap'>汇总训推存加外采 API 全口径支出与有效活跃度</span>"| L3

    classDef b0 fill:#FFFFFF,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef b1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef b2 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef b3 fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class TCO b0;
    class DirectLedger,PoolLedger b1;
    class SelfAttr,ExtAPI b2;
    class Audit,Budget b3;

    style L0 fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#1E293B;
    style L1 fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style L2 fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
    style L3 fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

### 五大核心功能模块与专栏拆解大纲

围绕**“定准硬件基准单价、算清多态资源底账、穿透度量推理单位经济、闭环治理低效与超支”**四大工程目标，`finops`域拆解为**五大一级功能模块**与**十二个二级子模块**，并在本栏目后续三篇模块专章中逐一落地设计与实现：

| 一级模块 | 二级子模块 | 核心职责与关键实现 | 实战专章 |
| :---: | :--- | :--- | :--- |
| **物理`TCO`与定价引擎**<br/>（`pricing-model`） | 机房折旧与`PUE`电费建模 | 汇聚在役服务器、高速网存`3 ~ 5`年折旧（`CapEx`）、液冷机房`PUE`电费（`OpEx`）与云租卡合同价，推导标准卡时与存储`TiB-月`基准单价 | [物理TCO定价与多态资源账本](https://johng.cn/ai/infra/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting) |
| | 空置双轨挂账与版本化费率 | 将未分配空置卡时与公共底座开销独立记入虚拟科目防单价抖动；维护带生效时间窗的不可变版本化费率表 | 同上 |
| **时间桶多态资源账本**<br/>（`resource-metering`） | `5`分钟水位游标与跨期切桶 | 由`master_only`主副本预留`2`分钟安全延迟逐桶推进，天然对齐自然日/自然月边界，依托`MySQL`联合唯一键幂等写入抗重启 | 同上 |
| | 多态卡时折算与冷热存储积分 | 动态切分保底（`Guaranteed`）、借用（`Borrowed`）、`MIG / HAMi vGPU`木桶折算与潮汐（`Spot`）卡时；同步积分热盘与冷存容量并豁免公共`CAS`基座 | 同上 |
| **`Token`单位经济归因**<br/>（`token-economics`） | 等效`Token`与双轨空载剥离 | 按预填充、前缀缓存命中与解码物理开销折算等效`Token`，结合准入额定容量落地“保底固定 + 流量变动”双轨穿透分摊 | [共享推理Token成本穿透归因](https://johng.cn/ai/infra/inference-token-cost-attribution-idle-allocation-and-finops-governance) |
| | 异构`PD`/多`LoRA`/混合路由归因 | 解耦核算`Prefill / Decode`异构子池、多`LoRA`共享基座与语义路由收益，并对齐`FOCUS`规范统合外采商业`API`现金账单 | 同上 |
| **跨周期效能巡检治理**<br/>（`efficiency-audit`） | 豁免过滤与四象限效能矩阵 | 剔除训练运行期标记的合法低利用豁免桶，联合配额分配率、`DCGM`计算活跃度与热盘驻留度生成周度团队四象限审计矩阵 | [算力效能审计与预算治理闭环](https://johng.cn/ai/infra/ai-finops-efficiency-audit-budget-guardrails-and-chargeback) |
| | 自动化治理处方与画像反哺 | 量化核算囤卡空烧金额，自动签发转无卡开发、`vGPU`切卡、迁潮汐池、配额调减与热盘冷迁审批处方，并向`agentops`输出历史规格画像 | 同上 |
| **预算管控与财务对账**<br/>（`billing-budget`） | `Showback / Chargeback`双栏月结 | 支持按部门、工作空间、成本类别（对齐`FOCUS`）导出月结封账快照，分栏列示业务直接消耗与未售空置/公共公摊明细 | 同上 |
| | 三级预算水位阶梯软限流 | 在月度预算达`80% / 100% / 120%`时分级触发预警、收回`Volcano`跨队列借用权与`AI`网关非生产流降级限流，严保`prod`线上零断流 | 同上 |

## 跨模块只读计量与画像契约实现

为了从代码编译层面锁死“只读消费上游事实、绝不反向侵入上游实体表”的模块化单体防退化守则（详见[训推平台控制面大仓与高可用设计](https://johng.cn/ai/infra/enterprise-ai-platform-global-architecture-and-monorepo)），`finops`模块在入口处显式定义对`cmdb`、`asset`、`training`、`eval`与`aigateway`的只读契约接口，以及向`agentops`和预算执行器暴露的只读决策契约：

```go
// apps/backend/internal/service/finops/contracts_ref.go
// 智算 FinOps 模块与上下游子平台的单向只读计量事实输入契约及历史效能画像/预算护栏输出契约
package finops

import (
	"context"
	"time"
)

// FOCUSChargeCategory 对齐 FinOps Foundation FOCUS 规范的统一成本分类枚举
type FOCUSChargeCategory string

const (
	ChargeComputeGuaranteed FOCUSChargeCategory = "COMPUTE_GUARANTEED" // 保底配额内自建/包年算力
	ChargeComputeBorrowed   FOCUSChargeCategory = "COMPUTE_BORROWED"   // 跨队列弹性借用算力
	ChargeComputeSpot       FOCUSChargeCategory = "COMPUTE_SPOT"       // 潮汐混部可抢占折扣算力
	ChargeStorageHot        FOCUSChargeCategory = "STORAGE_HOT_POSIX"  // 高性能全闪并行文件系统
	ChargeStorageCold       FOCUSChargeCategory = "STORAGE_COLD_S3"    // 容量型对象存储
	ChargeInferenceSelf     FOCUSChargeCategory = "INFERENCE_SELF_POOL"// 自建共享推理池穿透分摊
	ChargeInferenceExtAPI   FOCUSChargeCategory = "INFERENCE_EXT_API"  // 网关代理外采商业大模型 API
	ChargePlatformIdle      FOCUSChargeCategory = "PLATFORM_IDLE_SHARED"// 集群未分配空置与公共底座科目
)

// PoolTCOFact 由智算底座 CMDB 模块只读提供的资源池在役硬件折旧与机房电力基线快照
type PoolTCOFact struct {
	ClusterID           string
	PoolCode            string
	ActivePhysicalCards float64 // 扣除 RMA 返修下线后的当前在役可用加速卡总数
	ServerNetCapExCNY   float64 // 单机含配套 RDMA 叶脊网络分摊的采购原值净额
	DepreciationYears   float64 // 财务折旧年限（如 3 ~ 5 年）
	TypicalPowerKW      float64 // 机型实测典型运行功率（kW）
	DatacenterPUE       float64 // 机房实测电源使用效率（如冷板液冷 1.15）
	ElectricityPriceKWh float64 // 机房综合工业电价（元/kWh）
	CloudHourlyContract float64 // 若为外租弹性云算力池，直接读取折后合同卡时单价
}

// GatewayWindowUsageFact 由企业级 AI 网关模块只读提供的结算窗口 Token 与外采商业 API 实结流水
type GatewayWindowUsageFact struct {
	WindowStart         time.Time
	TeamID              string
	WorkspaceID         string
	EnvTag              string  // "prod" / "staging" / "test" / "dev"
	LogicalModel        string  // 业务请求的逻辑模型名，如 "enterprise-auto"
	BackendTarget       string  // 实落自建物理推理池名，或外采供应商通道如 "ext:deepseek-api"
	PoolRole            string  // "UNIFIED" / "PREFILL" / "DECODE" / "EXTERNAL_API"
	LoRAAdapterID       string  // 多 LoRA 共享基座场景下的微调适配器标识
	UncachedInputTokens int64
	CachedInputTokens   int64
	OutputTokens        int64
	ExternalBilledCNY   float64 // 若为 EXTERNAL_API，由网关按上游商业费率实结的现金金额（元）
}

// UpstreamFactPorts 聚合 FinOps 只读依赖的四大上游事实源端口（零写方法，编译期杜绝越界篡改）
type UpstreamFactPorts struct {
	CMDBReader interface {
		ListActivePoolTCOFacts(ctx context.Context, at time.Time) ([]PoolTCOFact, error)
	}
	AssetStorageReader interface {
		ListWorkspaceStorageBytes(ctx context.Context, at time.Time) ([]StorageBytesFact, error)
	}
	EvalCapacityReader interface {
		GetPoolCertifiedEqTokensPer5m(ctx context.Context, modelPoolName, poolRole string) (float64, error)
	}
	GatewayUsageReader interface {
		ListSettledUsageByBucket(ctx context.Context, bucketStart time.Time) ([]GatewayWindowUsageFact, error)
	}
}

type StorageBytesFact struct {
	ClusterID       string
	StorageTier     string // "storage-meshfs-hot" / "storage-xeos-cold"
	TeamID          string
	WorkspaceID     string
	DedupOwnedBytes int64
	ReservedBytes   int64
	IsPublicBaseCAS bool // 公共只读基座资产归入平台公共科目，不向引用空间重复计费
}

// HistoricalEfficiencyProfile 向开发训练 agentops 模块只读反哺的同模板历史稳定运行画像契约
type HistoricalEfficiencyProfile struct {
	TemplateID           string
	ModelSizeBucket      string
	SampledSuccessRuns   int
	P95PeakVRAMRatio     float64 // 历史成功运行 P95 峰值显存占整卡比例
	MedianSMActivePct    float64 // 剔除合法豁免窗口后的稳态 SM 计算核心活跃度中位数
	IdleCardHoursRatio   float64 // SM < 10% 空转卡时占比（识别申多用少与单核 DataLoader 瓶颈）
	RecommendedCardCount int     // 基于历史净实耗推导的克制规格收敛建议
}

// FinOpsReadOnlyExporter FinOps 向其他业务模块暴露的只读查询契约
type FinOpsReadOnlyExporter interface {
	GetHistoricalEfficiencyProfile(ctx context.Context, templateID, modelBucket string) (*HistoricalEfficiencyProfile, error)
	GetTeamBudgetGuardrailLevel(ctx context.Context, teamID, billingMonth string) (string, error)
}
```

## 总结

作为智算`FinOps`成本与效能运营平台的总纲篇，本篇从全局视角确立了平台的架构边界、选型坐标与模块蓝图：

1. **严守四方正交的只读事实消费边界**：划清`FinOps`同硬件`CMDB`、统一`AI`资产、开发训练运行期保护及企业级`AI`网关的职责分工，`FinOps`不触碰物理运维与单作业强杀，专职全栈计量汇聚、单位经济归因与宏观配额预算治理，并将沉淀的历史画像反哺`agentops`规格推荐。
2. **按集群发展阶段务实选型技术路线**：单集群常规容器起步可直接复用`CNCF OpenCost / Kubecost`；多集群异构智算池与公共推理场景则吸收`OpenCost`空置分摊规范与`FinOps FOCUS`统一账单分类模型，在大仓控制面内聚构建`L0 ~ L3`四层计量归因流水线。
3. **拆解五大正交模块支撑后续逐层落地**：确立从物理`TCO`版本化定价、时间桶多态资源底账，到共享推理`Token`双轨穿透及外采`API`统合账本，再到四象限效能审计与三级预算软限流的完整功能矩阵。

立住全局架构与跨模块契约后，下一篇[物理TCO定价与多态资源账本：空置双轨挂账、时间桶游标与算力存储积分](https://johng.cn/ai/infra/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting)将正式进入`L0`定价引擎与`L1`资源计量底账的工程设计与代码实现。

## 参考资料

- [FinOps Foundation: FinOps for AI Overview & Unit Economics Working Group](https://www.finops.org/wg/finops-for-ai-overview/)
- [FinOps FOCUS: FinOps Open Cost and Usage Specification](https://focus.finops.org/)
- [CNCF OpenCost: Vendor-Neutral Open-Source Kubernetes & GPU Cost Monitoring](https://github.com/opencost/opencost)
- [OpenCost Specification: Shared Overhead, Idle Allocation & GPU Cost Modeling](https://opencost.io/docs/specification/)
- [Kubecost: Kubernetes Cost Visibility & Allocation Platform](https://github.com/kubecost/kubecost)
- [Volcano: Cloud Native Batch Scheduling System & Hierarchical Queue Quota](https://github.com/volcano-sh/volcano)
- [CNCF HAMi: Heterogeneous AI Computing Virtualization & vGPU Sharing](https://github.com/Project-HAMi/HAMi)
- [GoFrame v2: Enterprise Go Application Development Framework](https://github.com/gogf/gf)
