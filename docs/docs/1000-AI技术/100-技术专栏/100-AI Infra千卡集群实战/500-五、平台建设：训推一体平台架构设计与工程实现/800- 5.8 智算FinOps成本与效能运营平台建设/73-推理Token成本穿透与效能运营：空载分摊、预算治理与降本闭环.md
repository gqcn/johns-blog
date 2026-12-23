---
slug: "/ai/thousand-gpu-cluster/inference-token-cost-attribution-idle-allocation-and-finops-governance"
title: "73 | 推理Token成本穿透与效能运营：空载分摊、预算治理与降本闭环"
hide_title: true
keywords:
  - 千卡集群实战
  - 智算FinOps
  - 单百万Token成本
  - 加权等效Token
  - 双轨空载分摊
  - PD分离成本归因
  - 多LoRA成本分摊
  - 语义路由ROI
  - 算力效能四象限
  - 低利用率治理
  - 配额动态调优
  - Showback与Chargeback
  - 预算水位预警
  - 阶梯软限流
  - 单位经济模型
  - 成本穿透归因
  - 训推一体平台
  - 大仓模块化建设
description: "多租共享在线推理池常面临单百万Token真实成本黑盒、夜间低谷空载分摊失真以及囤卡低效缺乏预算约束等运营难题。设计保底固定加流量变动双轨Token穿透归因、PD分离与多LoRA分摊、效能四象限审计及预算阶梯软限流闭环。"
toc_max_heading_level: 3
date: "2026-12-23"
last_update:
  date: "2026-12-23"
---

:::tip 阅读提示
在上一篇[智算FinOps架构设计与资源计量](/ai/thousand-gpu-cluster/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting)中，我们已经算准了每台机器的物理卡时基准单价，并用`5`分钟时间桶游标沉淀下多态算力与冷热存储的资源底账。本篇进一步切入业务分账与效能运营深水区，重点回答**多租共享在线推理池如何消除低谷空载“天价单价”失真、如何穿透归因`PD`分离与多`LoRA`成本，以及如何用四象限效能审计与三级预算软限流驱动架构降本**。
:::

## 共享推理成本黑盒与空载分摊悖论

![共享推理池三类Token物理开销非对称性、低谷天价单价悖论与双轨穿透归因架构](<assets/推理Token成本穿透与效能运营：空载分摊、预算治理与降本闭环/image.webp>)

对于数据处理、交互开发与分布式训练任务，每个`Pod`天然归属单一项目工作空间，上一篇的时间桶资源账本已经可以直接生成精确到分的部门账单。然而，一旦进入**多部门共用的无状态公共模型在线推理池**（例如全公司二十个业务应用通过虚拟密钥共同调用一套`32`卡旗舰模型服务池），传统的“谁起容器算谁钱”逻辑便立刻失效，管理层与各业务负责人会同时撞上两道成本迷雾。

### 三类Token物理算力开销的非对称性

在大模型在线推理中，如果财务简单按各业务团队消费的“原始总`Token`字数（输入词数 + 输出词数）”平摊推理池硬件费用，会对短输出、高前缀复用的业务造成严重不公——因为不同类型`Token`在底层[`vLLM`](https://github.com/vllm-project/vllm)或[`SGLang`](https://github.com/sgl-project/sglang)推理引擎上消耗的物理硬件资源高度不对称：

- **未命中缓存的输入词（`Uncached Input Tokens`）**：处于预填充（`Prefill`）计算密集阶段，整段提示词可一次性并行送入矩阵计算单元（`Tensor Core`）做大矩阵乘法，单词平摊的硬件耗时较低，常作为`1.0x`标准算力基准；
- **命中前缀缓存的输入词（`Cached Prompt Tokens`）**：得益于自动前缀缓存与`KVCache`感知亲和路由，命中历史前缀块的部分无需重复执行注意力前向计算，仅涉及轻量显存块引用或跨级`KV`读取，真实硬件开销通常不足普通输入的`1/5`（权重系数`alpha ≈ 0.1 ~ 0.2`）；
- **自回归解码输出词（`Completion Output Tokens`）**：处于逐词生成（`Decode`）显存带宽受限阶段，每吐出`1`个词都必须将数十上百`GB`的模型权重从高带宽显存（`HBM`）向计算核心重新搬运一遍，单词占用的硬件时间片与带宽成本通常是普通输入词的`3 ~ 4`倍（权重系数`beta ≈ 3.0 ~ 4.0`）。

因此，将`AI`网关实结流水接入`FinOps`归因引擎的第一步，是在每个结算窗口`W`内将各业务空间消耗的三类原始字数统一折算为**加权等效`Token`总量**`T_eq(W)`：

```text
T_eq(W) = sum( N_uncached_in + alpha * N_cached_in + beta * N_out )
```

工程实践中通常对齐行业计费权重取`alpha = 0.2, beta = 3.0`（也可按独立评测平台实测的模型`Prefill / Decode`吞吐比值动态标定）。

### 纯按流量分摊的低谷天价单价悖论

折算完加权等效`Token`后，很多早期平台会直接采用最直觉的“单轨流量占比分摊法”：将推理池在窗口`W`内的总硬件卡时成本`C_pool(W)`除以总等效词数得出动态单价`C_pool(W) / (T_eq(W) / 10^6)`，再按各部门当期流量占比`T_eq_dept(W) / T_eq(W)`把整池成本`100%`分摊下去。

这一公式在白昼高并发满载期运行良好，但一到夜间流量低谷就会触发荒诞的**“低谷天价单价悖论”**：

- 假设某`72B`公共模型池为保障核心业务秒级响应，配置夜间保底副本下限（`minGroups`）占用`16`张加速卡，每小时固定硬件成本为`200`元；
- 白天高峰期每小时处理`1`亿等效`Token`，折合真实单价仅为**`2.0`元/百万等效`Token`**；
- 凌晨`03:00 ~ 04:00`期间，其余业务全部静默，唯独研发效能团队的自动化冒烟巡检脚本发出了`10`万等效`Token`请求——若按纯流量占比把当小时`200`元总卡费全摊给该唯一调用方，该团队在这一小时的结算单价将瞬间飙升至**`2000`元/百万等效`Token`**（暴涨`1000`倍）！

显而易见，凌晨闲置的那`99.9%`算力本质上是**为满足保底可用性承诺而维持的热备容量成本**，绝不应由恰好在低谷发了一条请求的单个调用方替全公司背锅。

## 双轨Token成本归因与异构池扩展

为彻底破解低谷空载分摊失真，同时保证底层共享推理池的每一分硬件支出都能严丝合缝地对账归口，平台`token-economics`模块采用**“保底容量固定成本 + 流量实耗变动成本”双轨穿透归因模型**，并无缝兼容`PD`分离异构池、多`LoRA`共享基座与混合模型语义路由场景。

### 保底容量加弹性流量双轨穿透分摊

双轨穿透分摊的核心思想，是直接复用前序[流式性能压测与容量规划](/ai/thousand-gpu-cluster/llm-api-benchmarking-ttft-tpot-goodput-and-anti-gaming-evaluation)在模型上线准入时已经标定好的**单副本认证有效承载容量**，将共享推理池每一时间窗口`W`的总硬件卡时成本`C_pool(W)`科学拆解为**实耗流量成本**与**空载热备成本**两部分：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 500, "nodeSpacing": 22, "rankSpacing": 46, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    PoolCost["<b>共享推理池窗口总硬件卡时成本 C_pool(W)</b><br/>来自 L1 时间桶账本聚合 · 存活副本数 R(W) × 单副本认证容量 G_rep = 窗口额定容量 T_cap(W)"]

    LoadSplit{"<b>计算窗口有效负载率 u(W)</b><br/>u(W) = min(1.0, T_eq(W) / T_cap(W))"}

    subgraph TrackA ["<span style='white-space:nowrap'><b>轨道 A：流量实耗变动成本 C_active(W) = C_pool(W) × u(W)</b></span>"]
        direction TB
        ActiveRule["<b>按实际消费等效 Token 占比分摊</b><br/>部门 i 流量费 = C_active(W) × [ T_eq_i(W) / T_eq(W) ]<br/>低谷期边际单价恒定锚定在满载额定单价 C_pool / T_cap，彻底消除天价抖动"]
    end

    subgraph TrackB ["<span style='white-space:nowrap'><b>轨道 B：空载热备容量成本 C_idle(W) = C_pool(W) × (1 - u(W))</b></span>"]
        direction TB
        IdleRule["<b>按保底 SLA 容量认领契约分摊（或记入公共基座热备池）</b><br/>已签约保底并发配额的业务按认领占比 r_i 分摊热备保险费；<br/>纯平台级公共模型池未售热备部分记入 __platform_infer_standby__ 倒逼缩容"]
    end

    PoolCost ==> LoadSplit
    LoadSplit ==>|"已转化为有效吞吐"| TrackA
    LoadSplit ==>|"未饱和热备余量"| TrackB

    classDef root fill:#EFF6FF,stroke:#2563EB,stroke-width:1.6px,color:#0F172A;
    classDef dec fill:#FEF3C7,stroke:#D97706,stroke-width:1.6px,color:#0F172A;
    classDef trA fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef trB fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class PoolCost root;
    class LoadSplit dec;
    class ActiveRule trA;
    class IdleRule trB;

    style TrackA fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
    style TrackB fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

设单个推理副本在满足`TTFT / TPOT`延迟红线下的认证窗口等效`Token`容量为`G_rep`，窗口`W`内池中存活副本均值为`R(W)`，则该窗口整个推理池的**额定有效供给容量**为`T_cap(W) = R(W) * G_rep`，对应的**窗口有效负载率**为：

```text
u(W)        = min(1.0, T_eq(W) / T_cap(W))
C_active(W) = C_pool(W) * u(W)          // 流量实耗变动成本
C_idle(W)   = C_pool(W) * (1.0 - u(W))  // 保底热备空载成本
```

由此推导出各调用方部门`i`的账单构成具有极佳的数学公平性与对账闭合性：

1. **低谷调用单价恒定不失真**：当窗口处于未饱和状态（`u(W) < 1.0`）时，部门`i`承担的流量实耗单价为`C_active(W) / T_eq(W) = [C_pool(W) * (T_eq(W) / T_cap(W))] / T_eq(W) = C_pool(W) / T_cap(W)`——恰好等于该推理池在额定满载水位下的标准基准单价（如前例恒定为`2.0`元/百万等效`Token`），即便凌晨三点只发一条测试请求也绝不会被摊上空载卡费；
2. **保底热备责任归属清晰**：对于多个核心业务部门联合要求锁定夜间高`minGroups`保底副本的专属共享池，空载热备成本`C_idle(W)`按各部门签约认领的保底并发比例`r_i`（`sum(r_i) = 1`）分摊，体现“谁要求夜间留卡待命、谁支付热备容量费”；对于平台统一对外提供的基础公共模型池，`C_idle(W)`则记入`__platform_infer_standby__`平台热备损耗科目，并在运维大盘同步输出**混合实测综合单价**`BlendedCost_1M(W) = C_pool(W) / (T_eq(W) / 10^6)`，直接提醒平台运维下调过高的`minGroups`；
3. **底层硬件总账`100%`闭合**：所有部门流量费与热备费之和`sum_i(C_active_i) + sum_i(C_idle_i)`严格恒等于`C_pool(W)`，与上一篇的`5`分钟时间桶硬件卡时账本分毫不差。

### PD分离与多LoRA及语义路由归因

在规模化进阶部署架构下，单一同构推理池会进一步演化为多池协同形态，`token-economics`通过网关结算流水中的后端路由元数据实现细粒度穿透归因：

| 进阶推理部署形态 | 底层成本与流量耦合特征 | `FinOps`穿透归因核算规则 |
| :---: | :--- | :--- |
| **`PD`分离异构部署**<br/>（`Prefill`池 + `Decode`池） | `Prefill`实例常采用高算力比卡型专攻首字并行计算，`Decode`实例常采用大显存高带宽卡型专攻逐词生成，两池卡时单价与扩缩比例完全独立 | **双池解耦独立归因**：将`Prefill`子池硬件成本`C_P(W)`仅按各部门`N_uncached_in + 0.2 * N_cached_in`输入等效词占比双轨分摊；将`Decode`子池硬件成本`C_D(W)`仅按各部门`N_out`输出词占比双轨分摊，再汇总为业务总推理账单 |
| **多`LoRA`共享同一基座池**<br/>（`Multi-LoRA Serving`） | 十余个业务微调适配器共享同一组基座显存权重与推理副本，动态按请求切换轻量`LoRA`低秩矩阵 | **基座共享、按适配器流水穿透**：网关流水精确记录每次请求的`lora_adapter_id`与所属空间；基座池总卡时成本按各`LoRA`适配器产生的等效`Token`与认领保底份额统一执行双轨分摊，让长尾微调模型享受到共池复用的超低边际成本 |
| **混合模型语义路由**<br/>（`Semantic Router`） | 业务统一请求逻辑模型名（如`enterprise-auto`），网关按问题复杂度动态分流至`7B`轻量池或`671B`旗舰池 | **按实落物理后端池计账**：网关实结流水同时落库`logical_model`与实际命中的`actual_backend_pool`；计量引擎按`actual_backend_pool`对应的真实池单价结算，并自动对比“假设`100%`走旗舰池”的基准账单输出语义路由净省金额 |

## 跨周期效能四象限审计与配额治理

![跨周期算力效能四象限审计矩阵、与运行期实时止损的错位协同及配额调优治理处方](<assets/推理Token成本穿透与效能运营：空载分摊、预算治理与降本闭环/image-1.webp>)

算清卡时、存储与`Token`账单只是`FinOps`的前半程，把账面高分配率真正转化为高有效算力产出率（`MFU`），才是运营中枢的核心价值所在。

### 与单作业运行期实时止损的错位协同

在设计低效治理模块（`efficiency-audit`）时，必须避免与开发训练平台的运行期治理组件功能重叠。两者的时间尺度与处置对象截然不同：

- **开发训练运行期治理（微观实时保护，`30 ~ 60`秒级）**：面向**单个正在运行的训练作业**，融合步进心跳、`Loss`动力学与五类合法低利用豁免窗口（冷启动、算子编译、百`GB`检查点写盘、周期验证、`RL`角色翻台），执行`L0 ~ L3`实时告警与授权宽限早停，并将豁免标记（`is_exempt_window`）写入共享画像；
- **横向`FinOps`效能审计（宏观周期治理，周/月财务周期级）**：面向**整个一级部门、工作空间与`Volcano`队列**，在剔除上述`is_exempt_window = 1`的合法业务低谷桶之后，联动[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)聚合的[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter)核心计算活跃度（`DCGM_FI_DEV_PROF_SM_ACTIVE`）与显存带宽活跃度（`DRAM_ACTIVE`），从组织配额与真金白银浪费额的宏观视角开展常态化审计。

### 分配率与有效活跃度四象限效能审计

每周一凌晨，`efficiency-audit`任务自动汇总过去`7`天各团队的**保底配额账面占用率（`Quota Allocation Rate`，实占保底卡时 / 核准保底总卡时）**与**非豁免稳态核心计算活跃度（`Effective Compute Activity`）**，将全集群业务团队精准投射至四象限治理矩阵：

1. **第一象限：高分配率（`>= 75%`）+ 高计算活跃度（`>= 45%`）——高效标杆区**
   团队配额饱满且算力压榨充分，属于高产出健康负载；在季度新增采购卡池扩容或潮汐借用优先级排位中享有最高优先权。
2. **第二象限：高分配率（`>= 75%`）+ 低计算活跃度（`< 20%`）——囤卡空烧重灾区**
   账面看队列天天满载、还在不断向管理层哭穷申请加卡，实则充斥着下班不关的带卡交互开发机、`CPU DataLoader`单核瓶颈拖慢的多机作业，或是明明`1/4`切片就够跑却硬占整张`80GB`物理卡的小脚本。系统直接核算其**“低效空烧浪费金额（元/周）”**并置顶列入治理红榜。
3. **第三象限：低分配率（`< 40%`）+ 高计算活跃度（`>= 45%`）——配额虚高或脉冲饥渴区**
   一种是历史项目结项后保底额度长期闲置未退回；另一种是自身保底额度极小、主要靠高频借用潮汐池跑高密度任务。前者触发保底配额回收重分配，后者适合接收从囤卡团队腾退划拨的保底卡数。
4. **第四象限：低算力活跃 + 高热盘存储驻留（`MeshFS > 80%`配额且`30`天零读取）——僵尸资产沉淀区**
   模型探索早已结束，但团队在昂贵的`XSKY MeshFS`全闪并行文件系统中遗留了数十`TB`未清理的中间`Checkpoint`，白白燃烧高价热盘`TiB-月`账单。

### 驱动配额调减与切卡错峰的治理处方

为了让效能周报不止步于“发群里看一眼就沉底”，`efficiency-audit`在通过[`Alertmanager`](https://github.com/prometheus/alertmanager)向团队负责人推送审计报告的同时，会针对问题象限自动生成可一键审批执行的**结构化治理处方单**：

- **整卡调试转无卡工作台或`HAMi vGPU`切分处方**：识别出连续多日峰值显存占用`< 18 GiB`且`SM_ACTIVE < 15%`的独占整卡开发/轻量推理实例，自动给出切换至无卡`CPU`开发机或`0.25`等效卡`vGPU`规格的预计月度省钱金额；
- **非紧急批作业迁入夜间潮汐池处方**：识别出白天占用全价保底队列的大批量离线评测与数据合成任务，测算改挂`Reclaimable`潮汐队列享受`6`折费率后的直接账单降幅；
- **连续两周空置或低效保底配额调减契约**：对连续`14`天保底配额使用率低于`35%`或低效空烧占比超`50%`的队列，生成`Volcano Queue Guarantee`下调审批单，经平台治理委员会确认后平滑释放保底额度反哺紧缺团队；
- **冷热存储降级与无引用制品清理单**：联动统一`AI`资产平台列出超过`14`天未访问的热盘大体积检查点目录，一键触发异步冷迁归档至`XSKY XEOS`对象存储（存储费率立降`70% ~ 80%`）或进入安全引用计数`GC`流程。

## 预算水位阶梯管控与架构降本ROI

![从Showback到Chargeback两阶段演进、三级预算水位阶梯软限流与架构优化降本ROI量化](<assets/推理Token成本穿透与效能运营：空载分摊、预算治理与降本闭环/image-2.webp>)

当资源计量、双轨`Token`归因与四象限效能审计全部就位后，最后一步是通过`billing-budget`模块将技术指标真正接入企业的研发预算治理体系。

### 从透明看账到预算结算的两阶段演进

在企业内部推行智算`FinOps`，切忌在上线第一天就搞生硬的一刀切扣费停服。成熟的运营落地通常分为两个渐进阶段：

1. **第一阶段：透明看账与效能对标期（`Showback`，通常运行`1 ~ 2`个季度）**
   只出账单、不真扣部门财务预算，重点向CTO与各一级部门负责人按周公示《部门算力存储账单、低效空烧损耗与公共模型`Token`分摊透明报表》。往往只需把各团队真实的“低效空烧金额”和“热盘闲置账单”公开晒在周会大盘上，大部分囤卡与忘关开发机的乱象就会在同侪压力下收敛大半，同时也能在此期间充分磨合校准`TCO`单价与双轨空载分摊权重。
2. **第二阶段：内部预算核算与配额联动期（`Chargeback` / 预算硬约束）**
   财务年初向各业务线核发年度/月度智算虚拟预算额度（元/月），团队无论是起训练卡、占热盘存储还是通过`AI`网关调用公共大模型，统一从同一本部门月度预算池中实时核销；想要超额扩卡必须拿业务产出申请追加预算，从而彻底终结“算力不要钱、不抢白不抢”的公地悲剧。

### 三级预算水位软限流与核心生产保护

进入预算强约束阶段后，工程上最忌讳的灾难性设计是“一旦部门月度预算花超`100%`，就粗暴强杀正在跑的`64`卡预训练任务或直接切断面向外部客户的线上生产推理`API`”——前者会毁掉已投入数万元的未存盘训练进度，后者更会直接酿成线上重大生产断服事故。

为此，`billing-budget`模块设计了**区分生产与非生产环境的`80% / 100% / 120%`三级渐进式软限流护栏**：

| 月度预算消耗水位 | 触发治理等级 | 训练与开发队列联动动作（`Volcano`侧） | 在线推理调用联动动作（`AI`网关侧） |
| :---: | :---: | :--- | :--- |
| **`>= 80%`** | **一级预警**<br/>（`Warning`） | 零业务中断；推送消耗构成拆解、TOP烧钱任务与按当前增速推算的预算耗尽日期 | 零流量拦截；标记高增速虚拟密钥并提示检查是否存在异常死循环调用 |
| **`>= 100%`** | **二级软限**<br/>（`Soft Throttle`） | **收回跨队列超额借用权**：将该团队队列上限`Capability`临时回调至保底值`Guarantee`，禁止继续借用公共空闲卡，**但绝不驱逐已在跑任务**；拦截新建带卡交互开发机（引导用无卡模式） | **非生产环境降级限流**：对带`dev / test / staging`标签的虚拟密钥实施速率收紧或由语义路由自动降级至轻量低价模型池；**`prod`生产密钥完全放行** |
| **`>= 120%`** | **三级审批门禁**<br/>（`Approval Gate`） | **新提单转预算审批挂起**：暂停新提交非紧急离线批训练与大规模合成作业，需部门负责人在线发起临时预算追加审批后自动放行 | **核心生产兜底不断服**：`prod`线上核心业务流量仍由生产应急额度兜底保障零断流，同时升级触发部门分管负责人与财务运营即时督办告警 |

### 用百万Token真实成本量化架构ROI

对于`AI Infra`基础设施团队而言，`FinOps`平台还是证明自身架构研发商业价值的最佳“成绩单”。过去推进底层推理与调度优化时，很难向管理层直观解释技术收益；如今每一项工程改进都可以直接翻译成**单百万等效`Token`真实硬件成本（`BlendedCost_1M`）**与**集群空置损耗率**的真金白银降幅：

- **量化评估潮汐弹性下限调优收益**：发现某模型池夜间`01:00 ~ 07:00`有效负载率`u(W)`长期低于`8%`、综合单价飙至白昼`6`倍后，将其夜间`minGroups`从`8`组下调至`2`组，退出的`24`张卡自动切入夜间潮汐池承接`0.6`折数据蒸馏任务——次周账单即可直观展示该模型池全天综合单百万`Token`成本下降`28%`，同时潮汐池额外创收冲抵机房折旧；
- **量化评估`FP8`量化与`PD`分离上线收益**：模型从`BF16`升级为经盲测门禁认证无损的`FP8`量化版或切换`PD`分离编排后，单卡认证`Goodput`容量`G_rep`提升`1.7`倍，账单大盘直接呈现出额定单百万等效`Token`成本从`3.80`元骤降至`2.20`元的年度百万级节省测算；
- **量化评估`KVCache`前缀路由与混合语义路由收益**：开启前缀亲和路由提升`Cached Prompt`占比，叠加语义路由将`65%`简单问答分流至轻量模型池后，业务部门账单上清晰可见“语义路由与缓存命中当月累计为您节省`46.5%`推理预算”。

## 双轨归因与预算治理参考实现

下面给出大仓`apps/backend/internal/service/finops`模块中，执行**共享推理池（含常规池与`PD`分离异构池）保底空载双轨穿透归因**、**三级预算水位治理裁决**的`Go`核心参考实现，以及在`Ubuntu 26.04 LTS`终端通过`platform-cli`执行多维对账审计的实操命令。

### 共享推理池双轨穿透归因结算代码

```go
// apps/backend/internal/service/finops/token_attribution_ref.go
// 共享推理池“保底容量固定成本 + 流量实耗变动成本”双轨穿透归因与三级预算治理参考实现
package finops

import (
	"math"
)

const (
	CachedInputWeight = 0.2 // 前缀缓存命中输入词等效算力权重 alpha
	DecodeOutWeight   = 3.0 // 自回归解码输出词等效算力权重 beta
)

// PoolWindowLedger 聚合自 L1 时间桶账本的单个推理池（或 PD 分离子池）窗口硬件底账
type PoolWindowLedger struct {
	ModelPoolName        string
	PoolRole             string  // "UNIFIED"（常规一体池）、"PREFILL" 或 "DECODE"
	HardwareCostCNY      float64 // 窗口内该池全部存活副本总硬件卡时成本 C_pool(W)
	AvgActiveReplicas    float64 // 窗口内平均存活副本数 R(W)
	CertifiedCapEqTokens float64 // 评测平台标定的单副本窗口额定等效 Token 容量 G_rep
}

// DeptGatewayUsage 聚合自 AI 网关实结流水表的各部门窗口调用明细与保底认领份额
type DeptGatewayUsage struct {
	TeamID              string
	UncachedInputTokens int64
	CachedInputTokens   int64
	OutputTokens        int64
	ReservedSLAShare    float64 // 该部门认领的保底热备容量比例 r_i (0~1，总和 <= 1；未认领余量归平台公共热备池)
}

// DeptInferenceBill 单个部门在结算窗口内的穿透分摊账单明细
type DeptInferenceBill struct {
	TeamID                string
	EquivalentTokens      float64
	ActiveTrafficCostCNY  float64 // 轨道 A：按实际流量消耗分摊的变动成本
	StandbyCapacityCost   float64 // 轨道 B：按保底认领份额分摊的空载热备成本
	TotalAllocatedCostCNY float64 // 部门合计分摊成本
}

// PoolEconomicsSummary 模型池窗口单位经济运营指标（点亮运维调优信号灯）
type PoolEconomicsSummary struct {
	ModelPoolName            string
	PoolRole                 string
	EffectiveLoadFactor      float64 // 窗口有效负载率 u(W) in [0, 1]
	RatedCostPerMillionCNY   float64 // 额定满载基准单百万等效 Token 成本（低谷业务流量锚定单价）
	BlendedCostPerMillionCNY float64 // 含空载损耗的实测综合单百万等效 Token 成本（为 0 代表纯零请求空转）
	PlatformStandbyCostCNY   float64 // 未被业务认领的平台公共热备空载损耗
}

// AttributePoolWindowCost 对常规同构池或 PD 分离子池执行双轨穿透分摊，保证总账 100% 闭合且消除低谷天价单价
func AttributePoolWindowCost(pool PoolWindowLedger, usages []DeptGatewayUsage) ([]DeptInferenceBill, PoolEconomicsSummary) {
	deptEq := make([]float64, len(usages))
	var totalEqTokens, totalReservedShare float64

	for i, u := range usages {
		eq := computeRoleEquivalentTokens(pool.PoolRole, u.UncachedInputTokens, u.CachedInputTokens, u.OutputTokens)
		deptEq[i] = eq
		totalEqTokens += eq
		totalReservedShare += u.ReservedSLAShare
	}

	ratedCap := pool.AvgActiveReplicas * pool.CertifiedCapEqTokens
	loadFactor := 1.0
	if ratedCap > 0 {
		loadFactor = math.Min(1.0, totalEqTokens/ratedCap)
	} else if totalEqTokens <= 0 {
		loadFactor = 0
	}

	activeCostPool := pool.HardwareCostCNY * loadFactor
	idleCostPool := pool.HardwareCostCNY - activeCostPool

	bills := make([]DeptInferenceBill, 0, len(usages))
	var allocatedIdleSum float64
	for i, u := range usages {
		var activeShareCost float64
		if totalEqTokens > 0 && deptEq[i] > 0 {
			activeShareCost = activeCostPool * (deptEq[i] / totalEqTokens)
		}
		// 若各部门认领比例之和超过 1.0 则自动归一化；不足 1.0 的余量归入平台公共热备池
		normShare := u.ReservedSLAShare
		if totalReservedShare > 1.0 {
			normShare = u.ReservedSLAShare / totalReservedShare
		}
		standbyCost := idleCostPool * math.Max(0, normShare)
		allocatedIdleSum += standbyCost

		bills = append(bills, DeptInferenceBill{
			TeamID:                u.TeamID,
			EquivalentTokens:      round2(deptEq[i]),
			ActiveTrafficCostCNY:  roundCNY4(activeShareCost),
			StandbyCapacityCost:   roundCNY4(standbyCost),
			TotalAllocatedCostCNY: roundCNY4(activeShareCost + standbyCost),
		})
	}

	var ratedUnitCost, blendedUnitCost float64
	if ratedCap > 0 {
		ratedUnitCost = round2(pool.HardwareCostCNY / (ratedCap / 1e6))
	}
	if totalEqTokens > 0 {
		blendedUnitCost = round2(pool.HardwareCostCNY / (totalEqTokens / 1e6))
	}

	summary := PoolEconomicsSummary{
		ModelPoolName:            pool.ModelPoolName,
		PoolRole:                 pool.PoolRole,
		EffectiveLoadFactor:      roundCNY4(loadFactor),
		RatedCostPerMillionCNY:   ratedUnitCost,
		BlendedCostPerMillionCNY: blendedUnitCost,
		PlatformStandbyCostCNY:   roundCNY4(math.Max(0, idleCostPool-allocatedIdleSum)),
	}
	return bills, summary
}

// computeRoleEquivalentTokens 支持常规一体池及 PD 分离（Prefill 子池 / Decode 子池）差异化折算
func computeRoleEquivalentTokens(role string, uncachedIn, cachedIn, out int64) float64 {
	switch role {
	case "PREFILL":
		return float64(uncachedIn) + CachedInputWeight*float64(cachedIn)
	case "DECODE":
		return DecodeOutWeight * float64(out)
	default: // "UNIFIED" 一体化部署与多 LoRA 共基座场景
		return float64(uncachedIn) + CachedInputWeight*float64(cachedIn) + DecodeOutWeight*float64(out)
	}
}

// BudgetGovernanceAction 定义三级月度预算水位触发的渐进式受控治理指令（严保核心生产不断流）
type BudgetGovernanceAction struct {
	Level                     string // "NORMAL" / "L1_WARN_80" / "L2_SOFT_100" / "L3_GATE_120"
	FreezeQueueBorrowing      bool   // 是否将 Volcano Queue Capability 回调至 Guarantee 保底值
	ThrottleNonProdGatewayKey bool   // 是否对 dev/test/staging 虚拟密钥启用限流与轻量模型降级
	HoldNewBatchSubmission    bool   // 是否将新提交非紧急批作业转入预算追加审批挂起态
	ProdTrafficProtected      bool   // 生产环境 prod 流量始终保持兜底放行保护
}

// EvaluateBudgetGuardrail 根据团队当月累计总账单（算力+存储+推理分摊）与月度核准预算判定治理动作
func EvaluateBudgetGuardrail(monthSpentCNY, monthlyBudgetCNY float64) BudgetGovernanceAction {
	if monthlyBudgetCNY <= 0 {
		return BudgetGovernanceAction{Level: "NORMAL", ProdTrafficProtected: true}
	}
	ratio := monthSpentCNY / monthlyBudgetCNY
	switch {
	case ratio >= 1.20:
		return BudgetGovernanceAction{
			Level:                     "L3_GATE_120",
			FreezeQueueBorrowing:      true,
			ThrottleNonProdGatewayKey: true,
			HoldNewBatchSubmission:    true,
			ProdTrafficProtected:      true,
		}
	case ratio >= 1.00:
		return BudgetGovernanceAction{
			Level:                     "L2_SOFT_100",
			FreezeQueueBorrowing:      true,
			ThrottleNonProdGatewayKey: true,
			HoldNewBatchSubmission:    false,
			ProdTrafficProtected:      true,
		}
	case ratio >= 0.80:
		return BudgetGovernanceAction{
			Level:                "L1_WARN_80",
			ProdTrafficProtected: true,
		}
	default:
		return BudgetGovernanceAction{
			Level:                "NORMAL",
			ProdTrafficProtected: true,
		}
	}
}

func round2(v float64) float64    { return math.Round(v*100) / 100 }
func roundCNY4(v float64) float64 { return math.Round(v*1e4) / 1e4 }
```

### 预算阶梯钩子与CLI多维对账实操

在`Ubuntu 26.04 LTS`运维与研发终端中，平台财务管理员、各部门技术负责人或自动化运营`Agent`可直接通过`platform-cli finops`子命令导出多维成本穿透对账单、四象限效能治理榜单以及模型池昼夜单位经济分析报表：

```bash
# 1. 在 Ubuntu 26.04 LTS 终端按一级部门与资源维度（保底卡时/借用卡时/潮汐卡时/冷热存储/推理Token分摊）导出月结账单
platform-cli finops billing-summary \
  --month "2026-12" \
  --group-by "department,workspace" \
  --separate-unallocated \
  --format table

# 2. 查看各共享在线推理池（含 PD 分离子池）的额定单百万 Token 成本、实测综合单价与夜间空载损耗占比
platform-cli finops token-economics \
  --from "2026-12-16T00:00:00+08:00" \
  --to   "2026-12-23T00:00:00+08:00" \
  --pool "qwen-enterprise-72b-prod,deepseek-r1-pd-pool" \
  --granularity hourly-profile

# 3. 导出过去 7 天团队四象限效能审计报告与自动化减配/切卡/热盘冷迁治理处方单
platform-cli finops efficiency-audit \
  --window 7d \
  --exclude-exempt-windows \
  --quadrant "high-alloc-low-active,zombie-storage" \
  --generate-prescriptions
```

## 总结

作为智算`FinOps`成本与效能运营平台的闭环篇，本篇将底层精准计量的算力与存储硬件支出转化为公平透明的业务分摊机制与持续降本飞轮：

1. **用“保底容量 + 流量变动”双轨模型终结低谷分摊失真**：基于未命中输入、前缀缓存命中与自回归输出的物理开销折算等效`Token`，结合准入压测标定的单副本额定容量剥离未饱和空载热备成本，保证低谷流量调用单价恒定不跳变、底层总账`100%`闭合，并无缝扩展至`PD`分离异构池、多`LoRA`共享基座与语义路由。
2. **以宏观四象限效能审计与运行期实时止损错位协同**：在剔除合法低利用豁免窗口后，按“保底配额分配率 vs 稳态核心计算活跃度”定位囤卡空占与僵尸热盘堆积团队，自动生成无卡开发转型、`HAMi vGPU`切卡、潮汐错峰迁移与`Checkpoint`冷迁处方单。
3. **落地保护核心生产的三级预算软限流与量化`ROI`决策**：循序推进从`Showback`透明看账到`Chargeback`预算约束的演进，在`80% / 100% / 120%`水位分级收回跨队列超额借用权与非生产测试流配额、严保`prod`线上业务零断服，并用单百万等效`Token`真实硬件成本持续度量每一次架构升级的商业回报。

至此，企业级训推一体平台从统一多租控制面、智算底座纳管、数据处理、统一资产、开发训练、独立评测安全、在线推理网关到横向`FinOps`成本运营的八大子平台模块已全部闭环贯通。

## 参考资料

- [FinOps Foundation: FinOps for AI & Unit Economics Framework](https://www.finops.org/wg/finops-for-ai-overview/)
- [OpenCost Specification: Idle Cost Sharing & Multi-Tenant Chargeback Models](https://opencost.io/docs/specification/)
- [vLLM Documentation: Automatic Prefix Caching & Disaggregated Prefill-Decode Serving](https://docs.vllm.ai/en/latest/)
- [SGLang Documentation: RadixAttention Prefix Caching & Multi-LoRA Serving](https://docs.sglang.ai/)
- [VictoriaMetrics & vmalert: Multi-Tenant Recording Rules & Aggregation](https://docs.victoriametrics.com/victoriametrics/vmalert/)
- [NVIDIA DCGM Exporter: Profiling Metrics (SM_ACTIVE / Tensor / DRAM) Reference](https://github.com/NVIDIA/dcgm-exporter)
- [Prometheus Alertmanager: Multi-Stage Notification & Routing](https://github.com/prometheus/alertmanager)
