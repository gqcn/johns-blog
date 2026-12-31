---
title: "73 | 物理TCO定价与多态资源账本：空置双轨挂账、时间桶游标与算力存储积分"
url: "https://johng.cn/ai/infra/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting"
markdown_url: "https://johng.cn/ai/infra/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.8 智算FinOps成本与效能运营平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-26"
updated: "2026-11-26"
description: "内部卡时单价拍脑袋、空置损耗与业务单价混算及按作业首尾时间粗算，会导致财务审计失据、跨月结转失真与月末删文件逃单。设计机房折旧加液冷PUE电费TCO建模、空置双轨挂账、版本化费率表及5分钟水位游标多态卡时与冷热存储幂等积分账本。"
keywords: ["千卡集群实战", "智算FinOps", "物理TCO建模", "CapEx与OpEx摊销", "PUE液冷电费", "云租卡合同定价", "空置算力双轨挂账", "不可变版本化费率表", "卡时计量账本", "5分钟时间桶游标", "跨自然月结转", "保底与借用卡时", "vGPU木桶折算计费", "潮汐抢占折扣", "冷热存储时间积分", "公共基座零拷贝豁免", "MySQL幂等账本", "大仓模块化建设"]
---

# 73 | 物理TCO定价与多态资源账本：空置双轨挂账、时间桶游标与算力存储积分

## 物理TCO建模与版本化定价引擎

![物理TCO建模、空置算力双轨处理与不可变版本化费率表](https://johng.cn/assets/images/image-8cc92c2415b7e5bea8f356bfd03143a1.webp)

如果平台给出的内部卡时单价只是管理员拍脑袋定的一个数字，一到季度预算复盘就会遭到业务团队与财务部门的双重质疑——业务团队抱怨内部单价比外部弹性云促销价还贵，财务部门则发现年底收回的内部虚拟账单总额远远覆盖不了机房折旧与电费。因此，`pricing-model`模块的首要职责是建立从物理机房总持有成本（`TCO`）到抽象资源池标准单价的透明推导链条。

### 硬件折旧、液冷PUE电费与云租卡推导

针对自建裸金属智算集群，单个抽象算力池（如八卡高速`RDMA`互联训练池或无状态推理池）内单台服务器的小时级综合持有成本由**固定资产折旧摊销（`CapEx`）**与**机房电力维保开销（`OpEx`）**两部分构成：

1. **服务器与配套高速网络小时折旧**（`C_capex_hr`）：不仅包含八卡`GPU`服务器整机采购净值`V_srv`，还必须按接入端口配比计入专属高速`RDMA`叶脊交换机、光模块与机柜配电分摊净值`V_net`（注：共享并行文件系统与对象存储单独走存储分级费率建模，避免与计算卡时重复计费）。设财务折旧年限为`Y`年（通常取`3 ~ 5`年）、扣除计划内停机维保与坏卡`RMA`周转后的年有效可用率基线为`eta_avail`（如`0.95`），则单机每可用小时折旧成本为：
   ```text
   C_capex_hr = (V_srv + V_net) / (Y * 8760 * eta_avail)
   ```
2. **高密液冷机房`PUE`电费与维保小时成本**（`C_opex_hr`）：千卡集群八卡节点满载功耗常达`10 ~ 14 kW`，在`4 ~ 5`年生命周期内电费与托管开销往往占到总成本的`25% ~ 35%`。设该机型实测典型运行功率为`W_it`（`kW`）、所在智算机房电源使用效率为`PUE`（如冷板式液冷机房实测`1.15`）、工业综合电价为`E_kwh`（元/`kWh`）、单机小时机柜维保分摊为`M_hr`，则单机每小时运营成本为：
   ```text
   C_opex_hr = W_it * PUE * E_kwh + M_hr
   ```
3. **资源池标准物理卡时基准价**（`P_base`）：将单机小时总成本除以单机物理加速卡数`N_gpu`（通常为`8`），即可得到经得起财务审计的标准物理卡时基准成本价：
   ```text
   P_base = (C_capex_hr + C_opex_hr) / N_gpu
   ```

为了让财务核价直观可感，下表给出一组典型高密液冷八卡训练资源池的基准单价拆解示例（假设整机含高速叶脊交换网分摊原值`220`万元、`4`年直线折旧、年有效可用率`95%`、典型运行功率`11.5 kW`、液冷`PUE = 1.15`、综合电价`0.72`元/`kWh`、单机维保`3.5`元/小时）：

| 成本构成项 | 计算过程 | 单机小时成本（`8`卡） | 折合单张标准物理卡时成本 | 成本占比 |
| :---: | :--- | :---: | :---: | :---: |
| **硬件与`RDMA`网络折旧（`CapEx`）** | `2,200,000 / (4 × 8760 × 0.95)` | `66.09`元/小时 | **`8.26`元/卡时** | `83.5%` |
| **液冷机房`PUE`电费与维保（`OpEx`）** | `11.5 × 1.15 × 0.72 + 3.50` | `13.02`元/小时 | **`1.63`元/卡时** | `16.5%` |
| **资源池标准卡时基准价（`P_base`）** | `(66.09 + 13.02) / 8` | **`79.11`元/小时** | **`9.89`元/卡时** | `100.0%` |

对于通过跨边界反向隧道混合纳管的异地租赁算力池或公有云包年包月/按量节点池（见[双通道多集群纳管底座](https://johng.cn/ai/infra/dual-channel-multi-cluster-management-and-reverse-tunnel-router)），无需重算电费公式，直接从`CMDB`合同台账导入折后合同小时单价作为该资源池的`P_base`即可并入同一套费率体系。

### 空置算力损耗与公共底座双轨挂账

在真实生产集群中，算力池不可能每分每秒都被`100%`填满，且`Kubernetes`控制面、[`Harbor`](https://github.com/goharbor/harbor)镜像中心与[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)监控集群本身也需要占用少量通用计算与存储节点。这部分**未被任何业务工作负载占用的空置卡时（`Unallocated / Idle Capacity`）与平台公共底座开销（`Platform Shared Overhead`）**应当如何入账？

如果简单粗暴地用“当月机房总折旧电费 ÷ 当月业务实耗总卡时”动态倒推单价，就会触发荒谬的**“退卡涨价奖惩倒挂”**——某大团队响应号召关停了僵尸开发机释放出`200`张空闲卡，结果留下来正常跑训练的其他团队当月卡时单价反而被迫暴涨`30%`。参照[`OpenCost`空置与共享开销分摊规范](https://opencost.io/docs/specification/)，平台严格执行**“日常恒定基准价计账 + 期末空置独立挂账/双栏公摊”**机制：

- **业务日常消耗账单锚定恒定基准价**：任何业务团队提交的工作负载，始终只按当前生效费率表的固定基准价`P_base`乘以对应资源形态系数计费，单价完全稳定可预期；
- **集群未分配空置与公共底座独立入账**：在每个`5`分钟时间桶内，资源池在役总可用卡时（已剔除`CMDB`中标记为硬件故障`RMA`维修停机的坏卡）减去池内全部存活负载实耗等效卡时后的差额，自动写入系统内置的`__platform_unallocated__`（未售空置算力损耗）虚拟科目；控制面与监控底座开销则写入`__platform_system__`科目：
  - 在**内部看账与平台运营考核（`Showback`）**视角下，`__platform_unallocated__`占全群总卡时的比例直观考核平台调度团队的“潮汐混部填充率”与资源售出率；
  - 在**集团全成本财务冲销（`Chargeback`）**视角下，若财务要求月末将机房`100%`折旧电费分摊归零，月结对账单会将“部门业务直接消耗额”与“按部门保底配额占比分摊的空置及公共底座分摊额”**分列左右两栏透明展示**，绝不暗中污染标准卡时单价。

### 多态价格杠杆与不可变版本化费率表

为利用价格信号自动引导研发团队告别整卡低载浪费，定价引擎在标准卡时基准价`P_base`之上叠加多态分配系数，并通过**带生效时间窗的不可变版本化费率表（`Versioned Rate Card`）**治理：

| 资源分配与队列形态 | 等效数量折算规则 | 费率乘数杠杆（常态基线） | 价格信号引导目标 |
| :---: | :--- | :---: | :--- |
| **保底配额内整卡独占**<br/>（`Guaranteed Full-GPU`） | `申请物理整卡数 × 1.0` | `1.00 × P_base` | 保障核心分布式长训与高`SLA`生产保底推理的确定性算力供给 |
| **`MIG` / [`HAMi`](https://github.com/Project-HAMi/HAMi) `vGPU`切分**<br/>（`Sliced GPU`） | `max(申请显存占比, 申请算力配额占比)`<br/>（如`1/4`显存与算力记`0.25`等效卡） | `1.00 × P_base`<br/>（按折算等效卡数计费） | 让轻量推理验证、代码调试与小模型评测主动改用细粒度切卡，立省`50% ~ 75%`账单 |
| **跨队列高优弹性借用**<br/>（`Borrowed Non-Preemptible`） | 按实际占用的整卡或`vGPU`等效卡数 | `1.05 ~ 1.10 × P_base`<br/>（可选微幅超额溢价或平价） | 区分保底额度内合规使用与超额挤占公共池，支撑预算超限时精准冻结借用权 |
| **潮汐混部可抢占任务**<br/>（`Spot / Reclaimable`） | 按实际占用的等效卡数 | **`0.50 ~ 0.60 × P_base`**<br/>（潮汐错峰折扣） | 用显著折扣把离线批量评测、语料合成蒸馏与超参搜索吸引至夜间在线流量波谷 |
| **分级持久化存储占用**<br/>（`Hot MeshFS` / `Cold XEOS`） | 独占目录按`max(实占, 预留配额)`；共享池按去重归属字节折算`TiB` | 热盘`P_hot`（元/`TiB-月`）<br/>冷存`P_cold ≈ 0.2 ~ 0.3 × P_hot` | 拉开全闪并行网盘与对象存储的显著价差，倒逼团队及时归档冷`Checkpoint`与清理废片 |

在实际运营中，机房丰水/枯水期电价调整、新批次服务器入列或潮汐折扣调优都会引发费率变更。平台**严禁在数据库中直接`UPDATE`覆写历史费率行**，每次调价必须插入一条带`effective_from`与`effective_to`时间戳且同池区间互不重叠的新版本记录；结算引擎在每个`5`分钟时间桶落盘时同步固化命中的`rate_version_id`与结算金额，保证半年后财务重跑任意历史月份账单依然分毫不差。

## 时间桶游标状态机与多态账本

![5分钟时间桶水位游标推进、跨期自然切分与多态卡时及冷热存储积分账本](https://johng.cn/assets/images/image-1-06d5139ebd4d5768fd4aaa435d0848a8.webp)

定价标尺确立后，`resource-metering`模块直面的核心工程挑战是：**在多集群数千容器高频启停扩缩、大模型预训练横跨多个自然月，以及控制面自身随时可能滚动发版重启的生产环境下，如何构建一套零漏记、零重算、毫秒级可聚合的财务级资源底账**。

### 5分钟水位游标推进与跨月边界切分

摒弃在容器销毁事件上一次性做减法乘法的脆弱设计，控制面依托轻量数据库租约选主（`master_only`）运行专职的时间桶结算协调器，采用**固定`5`分钟对齐时间桶（`5-Minute Aligned Time Bucket`）+ 持久化水位游标（`Watermark Cursor`）+ 联合唯一键幂等落盘**三段式状态机：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "labelBoxBkgColor": "#E2E8F0", "labelBoxBorderColor": "#64748B", "labelTextColor": "#0F172A", "loopTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 24, "width": 152, "height": 44, "messageMargin": 22, "boxMargin": 10, "noteMargin": 10, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant Leader as finops 主副本协程<br/>(master_only)
    participant Sources as 聚合只读事实源<br/>Informer / VM / 资产库
    participant MySQL as MySQL 财务账本库<br/>(账本表 + 游标表)

    Leader->>MySQL: 读取上次已结算游标 last_settled_bucket
    Note over Leader: 计算安全结算水位 safe_watermark = floor(now - 2m, 5m)<br/>预留 2 分钟缓冲等待跨集群事件与监控预聚合指标完整到齐
    loop 按 5 分钟步长逐桶推进 [B_start, B_start + 5m) 直至追平 safe_watermark
        Leader->>Sources: 拉取桶窗口内存活负载区间、队列保底额度、DCGM 活跃度与空间存储字节
        Leader->>Leader: 精确裁剪重叠秒数 overlap = min(end, B_end) - max(start, B_start)
        Leader->>Leader: 匹配生效费率版本，折算保底/借用/vGPU/潮汐卡时、空置卡时与存储积分
        Leader->>MySQL: 单桶原子事务：UPSERT 幂等写入明细行 + 推进 last_settled_bucket = B_end
    end
```

这套状态机在工程上一次性根治了四类边界异常：

1. **两分钟安全延迟缓冲（`Safety Lag`）**：游标绝不抢跑结算正在进行中的未闭合分钟，而是推进至`floor(now - 2m, 5m)`，确保跨网反向隧道集群的`Pod`状态同步以及`VictoriaMetrics`预聚合的`DCGM`核心利用率与峰值显存样本均已稳定收敛；
2. **天然跨自然日与跨自然月零误差结转**：由于所有时间桶严格对齐整`5`分钟UTC/本地财务时区刻度（例如月末最后一天`23:55:00 ~ 00:00:00`与次月一日`00:00:00 ~ 00:05:00`天然落入两个独立时间桶并携带各自的`billing_month`），连跑`30`天的千卡预训练作业无需任何月底人工拆单脚本，按`billing_month`分组求和即可直接生成精确到秒的月结财务报表；
3. **控制面崩溃重启自动追平且绝对幂等**：即便控制面因数据库维护停机了`30`分钟，新当选的`Leader`启动后读取`last_settled_bucket`，会自动按时间顺序连续追平落后的`6`个时间桶；即使写库中途进程崩溃重放，依靠`UNIQUE KEY uk_bucket_subject (bucket_start, cluster_id, subject_type, subject_id)`的`INSERT ... ON DUPLICATE KEY UPDATE`确定性覆盖语义，也绝不会多算一分钱；
4. **秒级短命容器不漏计**：对于在同一个`5`分钟桶内启动又迅速退出的评测或推理弹性实例，只要其在桶内实际绑定物理卡运行了`42`秒，重叠裁剪函数`overlapSeconds`就会精准计量`42 / 3600`小时，避免传统`5`分钟定时轮询快照漏掉短生命周期负载。

### 保底借用、vGPU切分与潮汐卡时折算

在单个`5`分钟时间桶`[B_start, B_end)`内，计量器针对每个计算实例（覆盖交互开发机、数据处理`Ray`节点、分布式训练`Worker`、独立评测沙箱与在线推理副本）依次执行三步确定性折算：

1. **有效占卡运行时长裁剪**：取实例绑定物理卡进入运行态时刻`started_at`（在`Volcano`队列中处于`Pending`排队等待尚未锁卡阶段不计费；一旦分配节点锁卡启动容器即进入计费区间）与释放卡终止时刻`finished_at`（仍在运行则取`B_end`），求与当前桶的交集秒数：
   ```text
   delta_t = max(0, min(finished_at, B_end) - max(started_at, B_start))  // 范围 [0, 300] 秒
   ```
2. **异构切卡木桶短板等效折算**：若实例独占整张物理加速卡，则等效卡数`G_eq`等于物理卡数；若采用`NVIDIA MIG`硬件切片或[`HAMi`](https://github.com/Project-HAMi/HAMi)软切分`vGPU`，则同时提取容器申请的显存配比`M_req / M_card`与核心算力配比`C_req / 100`，按木桶短板最大占用维度折算：
   ```text
   G_eq = sum_k( max(M_req_k / M_card, C_req_k / 100) )
   ```
   这一规则堵死了“只申请`5%`算力却占满`75 GB`显存导致整张卡无法再切给其他任务、却妄图只付`5%`卡费”的套利漏洞，同时让显存与算力同步切小的轻量任务实打实享受到按比例降费。
3. **队列级保底内与超额借用动态切分**：对于同一团队在同一资源池队列下的全部并发非抢占任务，计量器按`CreatedAt + WorkloadID`确定性排序累加其在桶内的时间加权平均等效卡数——未超出该团队[`Volcano`](https://github.com/volcano-sh/volcano) `Queue Guarantee`保底额度的部分记为`Guaranteed`卡时，超出保底额度弹性借用集群公共空闲池的部分自动切分记为`Borrowed`卡时；而显式声明允许被高优业务抢占驱逐（`Reclaimable / Spot`）的潮汐错峰任务，则直接记入`Spot`潮汐折扣卡时。

### 热盘与对象存储时间积分及零拷贝豁免

为了彻底堵住“月底快照前临时删文件逃单”的漏洞，同时避免跨团队共享基座模型被重复收费，存储账本同步纳入同一套`5`分钟时间桶积分管线：

- **独占预留与去重实占分类口径**：对在`XSKY MeshFS`高性能全闪网盘上配置了硬预留独占目录配额的工作空间，按`max(实际占用字节, 独占预留字节)`核算（独占预留意味着底层存储池已为其锁死容量）；对按需共享增长的`XSKY XEOS`对象存储制品与非预留共享目录，则按统一资产平台回报的`CAS`块去重后实际归属字节核算；
- **公共基座模型零拷贝免重复计费**：平台统一入库并标记为全局公开（`PUBLIC`）的开源基座模型（如`DeepSeek-V3 / Qwen-72B`官方基座），即使通过只读影子`PVC`或硬链接投影给二十个业务工作空间零拷贝挂载（见[资产平台底层存储编排](https://johng.cn/ai/infra/unified-asset-registry-csi-multipart-upload-and-image-commit)），其底层物理存储也仅记入`__platform_public_assets__`公共资产科目一次，绝不向二十个引用团队重复收取二十份存储费；
- **`TiB-月`时间积分公式**：设某工作空间在当前`5`分钟时间桶（时长`delta_h = 5 / 60`小时）内的计费容量为`S_bytes`，当前自然月总小时数为`H_month`（如`30`天月份为`720`小时，`31`天月份为`744`小时），对应存储层级月单价为`P_tib_month`（元/`TiB-月`），则本桶应计存储费用为：
  ```text
  C_storage(B) = (S_bytes / 1024^4) * (delta_h / H_month) * P_tib_month
  ```
  即便某个实验任务只在月中狂写了`120 TiB`未清理的中间检查点并存放`10`天后删除，时间积分账本也会精确记录下这`2880`个时间桶对应的`1/3`月热盘费用，用真实成本信号驱动研发主动开启检查点保留上限（`save_total_limit`）与冷迁归档。

## 资源定价与时间桶账本参考实现

下面给出大仓`apps/backend/internal/service/finops`模块落地的**核心`MySQL`幂等账本表结构**、**`TCO`基准单价推导与`5`分钟水位游标结算`Go`参考代码**，以及在`Ubuntu 26.04 LTS`终端执行费率版本发布与断点重放校验的实操命令。

### 版本化费率与幂等资源账本表结构

注意在`finops_resource_ledger_5m`明细账本中，我们在结算金额的同时一并落盘了桶内峰值显存占比（`peak_vram_ratio`）、核心计算活跃度（`avg_sm_active_pct`）、显存带宽活跃度（`avg_dram_active_pct`）与合法低利用豁免标记（`is_exempt_window`），直接为后续四象限效能审计与`agentops`历史画像规格推荐提供预聚合底表：

```sql
-- 1. 不可变版本化费率表：调价时新增生效时间区间，严禁直接 UPDATE 覆写历史已生效费率
CREATE TABLE IF NOT EXISTS finops_rate_card (
    id                BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    pool_code         VARCHAR(64)     NOT NULL COMMENT '抽象算力池或存储层级编码，如 train-h800-rdma / storage-meshfs-hot',
    resource_kind     VARCHAR(32)     NOT NULL COMMENT 'GPU_POOL 或 STORAGE_TIER',
    pricing_source    VARCHAR(32)     NOT NULL DEFAULT 'TCO_MODEL' COMMENT 'TCO_MODEL 自建推导 或 CLOUD_CONTRACT 外租合同价',
    base_unit_price   DECIMAL(12, 4)  NOT NULL COMMENT '基准单价：元/标准卡时 或 元/TiB-月',
    borrowed_factor   DECIMAL(6, 4)   NOT NULL DEFAULT 1.0500 COMMENT '跨队列非抢占弹性借用费率乘数',
    spot_factor       DECIMAL(6, 4)   NOT NULL DEFAULT 0.6000 COMMENT '潮汐可抢占队列折扣乘数',
    effective_from    DATETIME        NOT NULL COMMENT '费率生效起始时间（含）',
    effective_to      DATETIME        NOT NULL DEFAULT '9999-12-31 23:59:59' COMMENT '费率失效时间（不含）',
    created_by        VARCHAR(64)     NOT NULL DEFAULT 'system',
    KEY idx_pool_window (pool_code, effective_from, effective_to)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='智算FinOps不可变版本化基准费率表';

-- 2. 时间桶结算水位游标表：单行状态机保障控制面滚动升级与崩溃重启断点续算
CREATE TABLE IF NOT EXISTS finops_metering_cursor (
    cursor_name         VARCHAR(64) PRIMARY KEY,
    last_settled_bucket DATETIME    NOT NULL COMMENT '最近一次已完整幂等落盘的 5 分钟时间桶结束时刻',
    updated_at          DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='FinOps时间桶水位游标表';

-- 3. 5 分钟时间桶多态资源明细账本：联合唯一键保障任意断点重放绝对幂等
CREATE TABLE IF NOT EXISTS finops_resource_ledger_5m (
    id                   BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    bucket_start         DATETIME        NOT NULL COMMENT '5 分钟对齐桶起点，如 2026-12-24 14:05:00',
    billing_month        CHAR(7)         NOT NULL COMMENT '自然结转财务月份 YYYY-MM，加速月结对账聚合',
    cluster_id           VARCHAR(64)     NOT NULL,
    pool_code            VARCHAR(64)     NOT NULL,
    focus_category       VARCHAR(32)     NOT NULL COMMENT '对齐 FOCUS 成本分类，如 COMPUTE_GUARANTEED / STORAGE_HOT_POSIX',
    subject_type         VARCHAR(32)     NOT NULL COMMENT 'WORKLOAD / STORAGE_WORKSPACE / UNALLOCATED / PUBLIC_ASSET',
    subject_id           VARCHAR(128)    NOT NULL COMMENT '工作负载 ID、空间存储键或平台虚拟科目 ID',
    team_id              VARCHAR(64)     NOT NULL,
    workspace_id         VARCHAR(64)     NOT NULL,
    template_id          VARCHAR(64)     NOT NULL DEFAULT '' COMMENT '关联训练模板 ID，供 agentops 聚合历史规格画像',
    model_pool_name      VARCHAR(64)     NOT NULL DEFAULT '' COMMENT '非空代表归属多租共享在线推理池（供下篇 L2 穿透归因）',
    pool_role            VARCHAR(32)     NOT NULL DEFAULT '' COMMENT 'UNIFIED / PREFILL / DECODE',
    rate_version_id      BIGINT UNSIGNED NOT NULL COMMENT '命中的不可变费率版本 ID',
    guaranteed_gpu_hours DECIMAL(12, 6)  NOT NULL DEFAULT 0 COMMENT '保底配额内等效标准卡时',
    borrowed_gpu_hours   DECIMAL(12, 6)  NOT NULL DEFAULT 0 COMMENT '跨队列弹性借用等效标准卡时',
    spot_gpu_hours       DECIMAL(12, 6)  NOT NULL DEFAULT 0 COMMENT '潮汐可抢占等效标准卡时',
    storage_tib_hours    DECIMAL(14, 6)  NOT NULL DEFAULT 0 COMMENT '桶内折算存储 TiB-小时积分',
    peak_vram_ratio      DECIMAL(5, 4)   NOT NULL DEFAULT 0 COMMENT '桶内实测峰值显存占整卡比例 (0~1]',
    avg_sm_active_pct    DECIMAL(5, 2)   NOT NULL DEFAULT 0 COMMENT 'DCGM SM_ACTIVE 核心计算活跃度均值',
    avg_dram_active_pct  DECIMAL(5, 2)   NOT NULL DEFAULT 0 COMMENT 'DCGM DRAM_ACTIVE 显存带宽活跃度均值',
    is_exempt_window     TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '是否处于运行期标记的合法低利用豁免窗口',
    cost_cny             DECIMAL(14, 4)  NOT NULL DEFAULT 0 COMMENT '本桶最终结算金额（元）',
    UNIQUE KEY uk_bucket_subject (bucket_start, cluster_id, subject_type, subject_id),
    KEY idx_month_team (billing_month, team_id, workspace_id),
    KEY idx_infer_pool_window (model_pool_name, pool_role, bucket_start),
    KEY idx_template_profile (template_id, bucket_start)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='FinOps 5分钟时间桶多态算力与存储幂等明细账本';
```

### TCO基准价推导与水位游标结算代码

```go
// apps/backend/internal/service/finops/resource_metering_ref.go
// 物理 TCO 标准卡时基准价推导、5 分钟水位游标推进与多态算力及冷热存储幂等结算核心参考实现
package finops

import (
	"context"
	"fmt"
	"math"
	"sort"
	"time"
)

const (
	BucketDuration = 5 * time.Minute
	SafetyLag      = 2 * time.Minute // 预留 2 分钟等待跨集群生命周期事件与监控指标收敛
	HoursPerYear   = 8760.0
	TiBBytes       = 1024.0 * 1024.0 * 1024.0 * 1024.0
)

// BareMetalTCOInput 自建高密算力池单机 TCO 核价输入参数（只读拉取自硬件 CMDB）
type BareMetalTCOInput struct {
	ServerCapExCNY      float64 // 八卡服务器整机采购净值（元）
	NetworkShareCapEx   float64 // 按端口分摊的 RDMA 叶脊交换机、光模块与机柜配电原值（元）
	DepreciationYears   float64 // 财务折旧年限（如 4.0 年）
	AvailabilityFactor  float64 // 扣除维保与坏卡 RMA 周转后的年有效可用率（如 0.95）
	TypicalITPowerKW    float64 // 实测典型运行功率（kW，如 11.5）
	DatacenterPUE       float64 // 机房实测 PUE（如冷板液冷 1.15）
	ElectricityPriceKWh float64 // 工业综合电价（元/kWh，如 0.72）
	HourlyMaintCNY      float64 // 单机小时维保托管分摊（元/小时）
	CardsPerNode        int     // 单机物理加速卡数（通常为 8）
}

// DeriveStandardGPUHourPrice 推导经得起财务核验的资源池标准物理卡时基准成本价 P_base
func DeriveStandardGPUHourPrice(in BareMetalTCOInput) (capexPerCardHr, opexPerCardHr, totalBasePrice float64, err error) {
	if in.DepreciationYears <= 0 || in.AvailabilityFactor <= 0 || in.CardsPerNode <= 0 || in.DatacenterPUE < 1.0 {
		return 0, 0, 0, fmt.Errorf("invalid TCO modeling parameters: %+v", in)
	}
	nodeCapExHr := (in.ServerCapExCNY + in.NetworkShareCapEx) / (in.DepreciationYears * HoursPerYear * in.AvailabilityFactor)
	nodeOpExHr := in.TypicalITPowerKW*in.DatacenterPUE*in.ElectricityPriceKWh + in.HourlyMaintCNY

	cards := float64(in.CardsPerNode)
	capexPerCardHr = round4(nodeCapExHr / cards)
	opexPerCardHr = round4(nodeOpExHr / cards)
	totalBasePrice = round4((nodeCapExHr + nodeOpExHr) / cards)
	return capexPerCardHr, opexPerCardHr, totalBasePrice, nil
}

type RateCard struct {
	VersionID      uint64
	PoolCode       string
	BaseUnitPrice  float64 // 算力池为 元/标准卡时；存储层为 元/TiB-月
	BorrowedFactor float64 // 如 1.05（平价借用可配为 1.00）
	SpotFactor     float64 // 如 0.60（潮汐可抢占 6 折激励）
}

type WorkloadWindowSample struct {
	ClusterID       string
	PoolCode        string
	WorkloadID      string
	TeamID          string
	WorkspaceID     string
	TemplateID      string
	ModelPoolName   string // 非空代表归属多租共享在线推理池
	PoolRole        string // "UNIFIED" / "PREFILL" / "DECODE"
	CreatedAt       time.Time
	StartedAt       time.Time
	FinishedAt      *time.Time // nil 表示在当前采样时刻仍处于运行态
	PhysicalCards   int        // 整卡独占数；若为 MIG/HAMi 切分则置 0 并填下方切片配比
	SliceVRAMRatio  float64    // vGPU 申请显存占整卡比例 (0~1]
	SliceCoreRatio  float64    // vGPU 申请算力占整卡比例 (0~1]
	IsReclaimable   bool       // 是否声明为允许抢占的潮汐弹性负载
	TeamGuarantee   float64    // 团队在当前资源池队列的 Volcano Guarantee 保底卡数
	PeakVRAMRatio   float64    // 桶内实测峰值显存占整卡比例
	AvgSMActivePct  float64    // VictoriaMetrics 聚合的桶内 DCGM SM_ACTIVE 均值 (0~100)
	AvgDRAMActive   float64    // VictoriaMetrics 聚合的桶内 DCGM DRAM_ACTIVE 均值 (0~100)
	IsExemptWindow  bool       // 运行期治理模块标记的合法豁免窗口（冷启动/写Checkpoint/评测等）
}

type StorageWindowSample struct {
	ClusterID       string
	StorageTier     string // "storage-meshfs-hot" 或 "storage-xeos-cold"
	SubjectKey      string // 工作空间 ID 或公共资产批次键
	TeamID          string
	WorkspaceID     string
	DedupOwnedBytes int64
	ReservedBytes   int64 // 硬预留独占目录配额字节（共享按需池为 0）
	IsPublicBaseCAS bool  // true 代表全局公开只读基座模型，记入平台公共资产科目免重复收费
}

type LedgerRow5m struct {
	BucketStart        time.Time
	BillingMonth       string
	ClusterID          string
	PoolCode           string
	FocusCategory      FOCUSChargeCategory
	SubjectType        string
	SubjectID          string
	TeamID             string
	WorkspaceID        string
	TemplateID         string
	ModelPoolName      string
	PoolRole           string
	RateVersionID      uint64
	GuaranteedGPUHours float64
	BorrowedGPUHours   float64
	SpotGPUHours       float64
	StorageTiBHours    float64
	PeakVRAMRatio      float64
	AvgSMActivePct     float64
	AvgDRAMActivePct   float64
	IsExemptWindow     bool
	CostCNY            float64
}

// ComputeSafeBuckets 根据上次已结算游标与当前时间，生成待顺序补算的 5 分钟对齐时间桶序列
func ComputeSafeBuckets(lastSettledEnd, now time.Time, billingLoc *time.Location) []time.Time {
	if billingLoc == nil {
		billingLoc = time.FixedZone("CST", 8*3600)
	}
	safeUpper := now.In(billingLoc).Add(-SafetyLag).Truncate(BucketDuration)
	alignedCursor := lastSettledEnd.In(billingLoc).Truncate(BucketDuration)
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
	rates map[string]RateCard, // 已按 bStart 时刻匹配生效的不可变费率字典
) []LedgerRow5m {
	bEnd := bStart.Add(BucketDuration)
	billingMonth := bStart.Format("2006-01") // 按财务时区桶起点自然归属月份
	bucketHours := BucketDuration.Hours()    // 5.0 / 60.0 小时

	// 按 CreatedAt + WorkloadID 稳定排序，保证并发任务“保底内 vs 超额借用”切分在任意重放下 100% 确定一致
	sortedWL := append([]WorkloadWindowSample(nil), workloads...)
	sort.Slice(sortedWL, func(i, j int) bool {
		if sortedWL[i].CreatedAt.Equal(sortedWL[j].CreatedAt) {
			return sortedWL[i].WorkloadID < sortedWL[j].WorkloadID
		}
		return sortedWL[i].CreatedAt.Before(sortedWL[i].CreatedAt)
	})

	teamGuaranteeUsed := make(map[string]float64) // key: poolKey + "|" + teamID -> 桶内已占保底等效卡数
	poolConsumedEqGPUs := make(map[string]float64)
	rows := make([]LedgerRow5m, 0, len(sortedWL)+len(storages)+len(poolTotalAvailableGPUs))

	// 1. 结算工作负载多态算力卡时（保底 / 跨队列借用 / 潮汐抢占 + MIG/HAMi vGPU 木桶短板折算）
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

		timeRatio := overlapSec / BucketDuration.Seconds()
		avgEqCardsInBucket := eqCards * timeRatio
		totalEqHours := eqCards * (overlapSec / 3600.0)

		poolKey := w.ClusterID + "|" + w.PoolCode
		poolConsumedEqGPUs[poolKey] += avgEqCardsInBucket

		var guarHours, borrowHours, spotHours, cost float64
		category := ChargeComputeGuaranteed
		if w.IsReclaimable {
			spotHours = totalEqHours
			cost = spotHours * rate.BaseUnitPrice * rate.SpotFactor
			category = ChargeComputeSpot
		} else {
			teamKey := poolKey + "|" + w.TeamID
			remGuarCards := math.Max(0, w.TeamGuarantee-teamGuaranteeUsed[teamKey])
			guarCards := math.Min(avgEqCardsInBucket, remGuarCards)
			teamGuaranteeUsed[teamKey] += guarCards

			guarShare := guarCards / avgEqCardsInBucket
			guarHours = totalEqHours * guarShare
			borrowHours = totalEqHours - guarHours
			cost = guarHours*rate.BaseUnitPrice + borrowHours*rate.BaseUnitPrice*rate.BorrowedFactor
			if borrowHours > guarHours {
				category = ChargeComputeBorrowed
			}
		}
		if w.ModelPoolName != "" {
			category = ChargeInferenceSelf
		}

		rows = append(rows, LedgerRow5m{
			BucketStart:        bStart,
			BillingMonth:       billingMonth,
			ClusterID:          w.ClusterID,
			PoolCode:           w.PoolCode,
			FocusCategory:      category,
			SubjectType:        "WORKLOAD",
			SubjectID:          w.WorkloadID,
			TeamID:             w.TeamID,
			WorkspaceID:        w.WorkspaceID,
			TemplateID:         w.TemplateID,
			ModelPoolName:      w.ModelPoolName,
			PoolRole:           w.PoolRole,
			RateVersionID:      rate.VersionID,
			GuaranteedGPUHours: round6(guarHours),
			BorrowedGPUHours:   round6(borrowHours),
			SpotGPUHours:       round6(spotHours),
			PeakVRAMRatio:      w.PeakVRAMRatio,
			AvgSMActivePct:     w.AvgSMActivePct,
			AvgDRAMActivePct:   w.AvgDRAMActive,
			IsExemptWindow:     w.IsExemptWindow,
			CostCNY:            round4(cost),
		})
	}

	// 2. 结算各算力池未分配空置损耗（独立挂入 __platform_unallocated__，绝不污染业务卡时基准价）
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
			FocusCategory:      ChargePlatformIdle,
			SubjectType:        "UNALLOCATED",
			SubjectID:          "__platform_unallocated__:" + poolCode,
			TeamID:             "__platform_idle__",
			WorkspaceID:        "__platform_idle__",
			RateVersionID:      rate.VersionID,
			GuaranteedGPUHours: round6(unallocHours),
			CostCNY:            round4(unallocHours * rate.BaseUnitPrice),
		})
	}

	// 3. 结算 MeshFS 热盘与 XEOS 冷存容量时间积分（堵住月末删文件逃单，豁免公共 CAS 基座重复计费）
	monthHours := hoursInCalendarMonth(bStart)
	for _, st := range storages {
		rate, ok := rates[st.StorageTier]
		if !ok {
			continue
		}
		billableBytes := math.Max(float64(st.DedupOwnedBytes), float64(st.ReservedBytes))
		if billableBytes <= 0 {
			continue
		}
		tib := billableBytes / TiBBytes
		tibHours := tib * bucketHours
		cost := tib * (bucketHours / monthHours) * rate.BaseUnitPrice

		subType, teamID, wsID, cat := "STORAGE_WORKSPACE", st.TeamID, st.WorkspaceID, ChargeStorageHot
		if st.StorageTier == "storage-xeos-cold" {
			cat = ChargeStorageCold
		}
		if st.IsPublicBaseCAS {
			subType = "PUBLIC_ASSET"
			teamID = "__platform_public_assets__"
			wsID = "__platform_public_assets__"
			cat = ChargePlatformIdle
		}

		rows = append(rows, LedgerRow5m{
			BucketStart:     bStart,
			BillingMonth:    billingMonth,
			ClusterID:       st.ClusterID,
			PoolCode:        st.StorageTier,
			FocusCategory:   cat,
			SubjectType:     subType,
			SubjectID:       st.SubjectKey + ":" + st.StorageTier,
			TeamID:          teamID,
			WorkspaceID:     wsID,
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
	loc := t.Location()
	firstOfMonth := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, loc)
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

### 账本幂等回放与跨月结转校验实操

在`Ubuntu 26.04 LTS`运维终端中，平台财务管理员可通过`platform-cli finops`发布新季度不可变费率版本，并在月度封账前对跨自然月边界窗口执行无损幂等回放核验（`--dry-run`验证重算差额严格为`0.0000`元）：

```bash
# 1. 基于 CMDB 机房液冷 PUE 实测参数推导并发布次月生效的新版算力池不可变费率表
platform-cli finops rate-card publish \
  --pool "train-h800-rdma" \
  --capex-cny 2200000 --depreciation-years 4 --avail-factor 0.95 \
  --power-kw 11.5 --pue 1.15 --elec-price 0.72 --maint-hourly 3.5 \
  --borrowed-factor 1.05 --spot-factor 0.60 \
  --effective-from "2027-01-01T00:00:00+08:00"

# 2. 对跨自然月窗口（11 月末至 12 月初）执行账本幂等重放审计，校验实耗加空置总和与在役卡时 100% 闭合
platform-cli finops ledger-verify \
  --from "2026-11-30T23:30:00+08:00" \
  --to   "2026-12-01T00:30:00+08:00" \
  --assert-zero-drift \
  --check-capacity-closure
```

## 总结

围绕`finops`模块的`L0`定价引擎与`L1`多态资源账本建设，本篇为整座千卡集群立起了一把经得起财务审计、抗重启且天然跨期闭合的资源度量标尺：

1. **透明`TCO`核价与空置双轨隔离**：从服务器加`RDMA`网存折旧（`CapEx`）与液冷机房`PUE`电费（`OpEx`）透明推导出标准卡时基准价，将未分配空置算力独立挂入`__platform_unallocated__`科目并用不可变版本化费率表锁死历史回溯一致性。
2. **`5`分钟对齐时间桶与安全游标状态机**：预留`2`分钟安全缓冲逐桶推进并结合联合唯一键幂等覆写，彻底化解超长训练跨自然月结转、短命弹性容器漏采与控制面滚动发版丢账难题。
3. **多态算力与冷热存储精细积分**：在同一时间桶内完成保底、跨队列借用、`MIG / HAMi vGPU`木桶短板与潮汐折扣折算，同步对`MeshFS`热盘与`XEOS`冷存执行容量时间积分并豁免公共`CAS`基座重复计费。

当专有训练、开发与存储底账以及共享推理池的每桶硬件总成本`C_pool(W)`全部精确落库后，下一篇[共享推理Token成本穿透归因：双轨空载剥离、PD分离与混合路由分账](https://johng.cn/ai/infra/inference-token-cost-attribution-idle-allocation-and-finops-governance)将进入`L2`业务穿透层，破解多部门共用推理池的低谷天价单价悖论与异构推理分账难题。

## 参考资料

- [OpenCost Specification: Shared Overhead, Idle Allocation & GPU Cost Modeling](https://opencost.io/docs/specification/)
- [FinOps FOCUS: Capacity Reservation & Resource Metering Specification](https://focus.finops.org/)
- [Volcano: Cloud Native Batch Scheduling System & Hierarchical Queue Quota](https://github.com/volcano-sh/volcano)
- [CNCF HAMi: Heterogeneous AI Computing Virtualization & vGPU Sharing](https://github.com/Project-HAMi/HAMi)
- [VictoriaMetrics Documentation: Recording Rules & Metrics Aggregation](https://docs.victoriametrics.com/victoriametrics/vmalert/)
- [NVIDIA DCGM Exporter: GPU Profiling & Telemetry Metrics Reference](https://github.com/NVIDIA/dcgm-exporter)
