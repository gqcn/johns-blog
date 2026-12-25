---
title: "74 | 共享推理Token成本穿透归因：双轨空载剥离、PD分离与混合路由分账"
url: "https://johng.cn/ai/infra/inference-token-cost-attribution-idle-allocation-and-finops-governance"
markdown_url: "https://johng.cn/ai/infra/inference-token-cost-attribution-idle-allocation-and-finops-governance.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.8 智算FinOps成本与效能运营平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-28"
updated: "2026-12-04"
description: "多租共享在线推理池常面临单百万Token真实成本黑盒、夜间低谷纯按流量分摊单价暴涨千倍，以及自建池与外采商业API账单割裂难题。设计保底固定加流量变动双轨穿透归因，打通PD分离异构池、多LoRA共基座与混合语义路由统一分账实现。"
keywords: ["千卡集群实战", "智算FinOps", "单百万Token成本", "加权等效Token", "双轨空载分摊", "低谷天价单价悖论", "准入额定容量锚定", "PD分离成本归因", "多LoRA成本分摊", "混合模型语义路由", "外采商业API统一账本", "FinOps FOCUS规范", "额定单价与综合单价", "推理单位经济模型", "成本穿透归因", "训推一体平台", "大仓模块化建设"]
---

# 74 | 共享推理Token成本穿透归因：双轨空载剥离、PD分离与混合路由分账

## 共享推理成本黑盒与低谷悖论

![共享推理池三类Token物理开销非对称性、低谷天价单价悖论与双轨穿透归因架构](https://johng.cn/assets/images/image-45ac009df27c9068b64d3a2b0df2ed44.webp)

对于数据处理、交互开发与分布式训练任务，每个容器实例天然归属于单一项目工作空间，上一篇的`L1`资源账本即可直接汇总出精确到分的部门账单。然而，一旦进入**全公司数十个业务应用共用的无状态公共模型在线推理池**（例如二十个产品线通过各自虚拟密钥调用同一套`32`卡旗舰模型池），传统的“谁起容器算谁钱”逻辑立即失效，平台与业务负责人会同时撞上两重核算障碍。

### 三类Token物理算力开销的非对称性

在大模型在线推理中，如果财务简单按各业务团队消费的“原始总字数（输入词数 + 输出词数）”平摊推理池硬件折旧与电费，会对长提示词高前缀复用、短结构化输出的业务（如`RAG`知识检索与意图分类）造成严重不公——因为不同阶段的`Token`在底层[`vLLM`](https://github.com/vllm-project/vllm)或[`SGLang`](https://github.com/sgl-project/sglang)引擎上消耗的物理硬件资源高度不对称：

- **未命中缓存的输入词（`Uncached Input Tokens`）**：处于预填充（`Prefill`）计算密集阶段，整段提示词可一次性并行送入`Tensor Core`执行大矩阵乘法，单词平摊的显卡占用耗时较短，通常作为`1.0x`标准算力基准；
- **命中前缀缓存的输入词（`Cached Prompt Tokens`）**：得益于引擎自动前缀缓存（`APC / RadixAttention`）与网关`KVCache`感知亲和路由，命中历史前缀块的部分无需重复执行注意力前向计算，仅涉及分页显存块引用或本地缓存加载，真实物理开销不足普通输入的`1/5`（等效权重`alpha ≈ 0.1 ~ 0.2`）；
- **自回归解码输出词（`Completion & Reasoning Output Tokens`）**：处于逐词生成（`Decode`）高带宽显存（`HBM`）受限阶段——无论是最终展示给用户的可见回答词，还是深度思考模型生成的隐藏思维链词（`Reasoning Tokens`），每吐出`1`个词都必须将数十上百`GB`的模型权重从`HBM`向计算单元重新搬运一遍，单词消耗的硬件时间片与带宽成本通常是普通输入词的`3 ~ 4`倍（等效权重`beta ≈ 3.0 ~ 4.0`）。

因此，将企业级`AI`网关实结流水接入`token-economics`归因引擎的第一步，是在每个结算窗口`W`内将各工作空间消耗的三类原始`Token`统一折算为**加权等效`Token`总量**`T_eq(W)`：

```text
T_eq(W) = sum( N_uncached_in + alpha * N_cached_in + beta * (N_visible_out + N_reasoning_out) )
```

工程实践中默认取`alpha = 0.2, beta = 3.0`（对齐主流大模型商业计费权重比例），亦可直接读取独立评测平台在模型准入压测时实测的`Prefill / Decode`吞吐比动态标定。

### 纯按流量分摊的低谷天价单价悖论

折算完加权等效`Token`后，很多早期平台会采用最直觉的“单轨流量占比分摊法”：直接用推理池在窗口`W`内的总硬件卡时成本`C_pool(W)`除以窗口总等效词数得出动态单价，再按各部门当期流量占比`T_eq_i(W) / T_eq(W)`将整池卡费`100%`分摊下去。

这套算法在白昼高并发满载期看似合理，但一到夜间流量波谷就会触发荒诞的**“低谷天价单价悖论”**：

- 假设某`72B`公共模型服务池为满足核心业务秒级响应承诺，配置夜间保底副本下限（`minGroups`）常驻占用`16`张加速卡，每小时固定硬件卡时成本为`200`元；
- 白天业务高峰期每小时处理`1`亿等效`Token`，折合真实硬件单价仅为**`2.0`元/百万等效`Token`**；
- 凌晨`03:00 ~ 04:00`期间，绝大多数业务进入静默，唯独研发效能团队的定时冒烟巡检脚本发出了`10`万等效`Token`请求——若按纯流量占比把该小时`200`元整池卡费全部摊给这唯一调用方，该团队在这一小时的结算单价将瞬间飙升至**`2000`元/百万等效`Token`**（无辜暴涨`1000`倍）！

显而易见，凌晨空转的那`99.9%`算力本质上是**为保障全天候服务可用性而维持的热备容量成本**，绝不应由恰好在低谷发了一条请求的调用方替全公司买单。

## 保底与流量双轨穿透归因模型

为彻底终结低谷分摊失真，同时保证底层共享推理池的每一分硬件支出都能`100%`闭合归口，`token-economics`模块采用**“保底容量固定成本 + 流量实耗变动成本”双轨穿透归因模型**。

### 耦合准入额定容量的双轨剥离推导

双轨模型的精妙之处在于无需人为拍脑袋设定分摊阈值，而是直接联动[流式性能压测与容量规划](https://johng.cn/ai/infra/llm-api-benchmarking-ttft-tpot-goodput-and-anti-gaming-evaluation)在模型准入上线时签发的**单副本窗口认证额定等效`Token`容量`G_rep`**（即满足`TTFT`与`TPOT`双延迟红线下的安全`Goodput`上限），将窗口总硬件成本`C_pool(W)`按实际有效负载率科学拆分为两条正交轨道：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 500, "nodeSpacing": 22, "rankSpacing": 46, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    PoolCost["<b>共享推理池窗口总硬件卡时成本 C_pool(W)</b><br/>聚合自 L1 时间桶账本 · 窗口平均存活副本 R(W) × 单副本认证容量 G_rep = 窗口额定总容量 T_cap(W)"]

    LoadSplit{"<b>计算窗口有效负载率 u(W)</b><br/>u(W) = min(1.0, T_eq(W) / T_cap(W))"}

    subgraph TrackA ["<span style='white-space:nowrap'><b>轨道 A · 流量实耗变动成本 C_active(W) = C_pool(W) × u(W)</b></span>"]
        direction TB
        ActiveRule["<b>按实际消费等效 Token 占比分摊</b><br/>部门 i 流量费 = C_active(W) × [ T_eq_i(W) / T_eq(W) ]<br/>未饱和期流量边际单价恒定锚定在满载额定单价 C_pool / T_cap，彻底消除低谷跳变"]
    end

    subgraph TrackB ["<span style='white-space:nowrap'><b>轨道 B · 空载热备容量成本 C_idle(W) = C_pool(W) × (1 - u(W))</b></span>"]
        direction TB
        IdleRule["<b>按保底并发认领契约分摊（未认领归平台热备池）</b><br/>签约锁定夜间保底并发的业务按认领份额 r_i 分摊热备费；<br/>平台公共模型池未售热备余量记入 __platform_infer_standby__ 驱动调低 minGroups"]
    end

    PoolCost ==> LoadSplit
    LoadSplit ==>|"已转化为有效业务吞吐"| TrackA
    LoadSplit ==>|"未饱和热备冗余容量"| TrackB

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

设窗口`W`内池中存活副本均值为`R(W)`，则整个推理池在该窗口的额定有效供给容量为`T_cap(W) = R(W) * G_rep`，窗口有效负载率与双轨成本拆分公式为：

```text
u(W)        = min(1.0, T_eq(W) / T_cap(W))
C_active(W) = C_pool(W) * u(W)          // 轨道 A：流量实耗变动成本池
C_idle(W)   = C_pool(W) * (1.0 - u(W))  // 轨道 B：空载热备固定成本池
```

这一双轨机制同时满足三项严格的财务与工程契约：

1. **低谷调用边际单价恒定不失真**：当推理池处于未饱和状态（`u(W) < 1.0`）时，任意调用方承担的流量实耗单价为`C_active(W) / T_eq(W) = [C_pool(W) * (T_eq(W) / T_cap(W))] / T_eq(W) = C_pool(W) / T_cap(W)`——恰好恒等于该模型池在额定满载水位下的基准单价（回到前例，凌晨三点那`10`万等效`Token`仅需支付`0.20`元流量费，单价稳稳锚定在`2.0`元/百万等效`Token`）；而当突发流量利用前缀批处理短暂超越标定拐点（`T_eq(W) > T_cap(W)`，此时`u(W) = 1.0`）时，摊薄后的实际流量单价还会随吞吐超发进一步下降，真实回馈高并发红利。
2. **保底热备责任归属透明**：若某专属共享池是由客服与外呼两个核心业务部门联合要求夜间锁定`16`卡保底待命，则空载热备成本`C_idle(W)`按两部门签约认领的保底并发比例`r_i`分摊，落实“谁要求锁卡待命、谁付热备保险费”；若属于平台统一对外供给的基础公共模型池，未被业务认领的空载部分自动记入`__platform_infer_standby__`平台热备损耗科目。
3. **底层硬件总账`100%`严密闭合**：在任意`5`分钟时间桶内，全部业务部门的流量实耗费、签约热备分摊费与平台公共热备损耗三项之和严格恒等于`L1`账本聚合的`C_pool(W)`，财务对账零差额。

### 额定基准单价与实测综合单价双信号灯

在`FinOps`运营看板上，平台为每个在线推理池并列点亮两盏核心单位经济指标灯，分别服务于内部业务定价与基础设施弹性调优：

| 单位经济核心指标 | 计算公式 | 面向对象与经营决策意义 |
| :---: | :--- | :--- |
| **额定满载基准单价**<br/>（`RatedCost_1M`） | `C_pool(W) / [ T_cap(W) / 10^6 ]` | **面向业务调用方与选模路由**：反映模型本身叠加硬件架构（如`BF16`对比`FP8`）的固有物理成本下限，是未饱和窗口业务流量的恒定结算锚点 |
| **含空载实测综合单价**<br/>（`BlendedCost_1M`） | `C_pool(W) / [ T_eq(W) / 10^6 ]` | **面向`AI Infra`平台运维**：包含未售热备空烧后的真实全口径成本；当夜间`BlendedCost_1M > 3 × RatedCost_1M`连续触发时，直接提示弹性控制器下调过高的夜间`minGroups`下限 |

## 异构推理与外采API统一分账设计

![异构推理多形态穿透归因与外采商业API统一账本：覆盖PD分离双池解耦、多LoRA共基座穿透、混合语义路由外采现金归口及反事实净省核算](https://johng.cn/assets/images/image-1-790f71d9894b2c63052670366f159a18.webp)

随着在线推理演进至[多机推理与PD分离编排](https://johng.cn/ai/infra/disaggregated-and-multinode-inference-pd-separation-dynamo-kthena-and-autoscaling)、单基座多`LoRA`热挂载以及[混合模型语义路由](https://johng.cn/ai/infra/hybrid-model-semantic-routing-envoy-extproc-practice)（含高峰溢出外采商业大模型`API`），单一模型池分摊必须进一步扩展为支持异构拓扑与混合云通道的统一归因管线。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 480, "nodeSpacing": 20, "rankSpacing": 44, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart LR
    GW["<b>AI 网关实结流水</b><br/>logical_model · backend_target<br/>lora_adapter_id · 三类 Token"] ==> Router{"<b>按目标后端形态分流归因</b>"}

    Router ==>|"PD 分离异构池"| PD["<b>Prefill 子池 / Decode 子池解耦</b><br/>P 池总卡费仅按输入等效词双轨分摊<br/>D 池总卡费仅按输出等效词双轨分摊"]
    Router ==>|"多 LoRA 共基座池"| LoRA["<b>共享基座穿透至适配器空间</b><br/>汇总全部 LoRA 等效词算基座负载率 u(W)<br/>按各 lora_adapter_id 穿透回对应业务团队"]
    Router ==>|"外采商业云 API"| Ext["<b>外采现金流水直通（FOCUS 归一）</b><br/>直接采纳网关实结上游供应商现金账单<br/>标记 INFERENCE_EXT_API 零空载附加"]

    PD & LoRA & Ext ==> Ledger["<b>部门全口径推理成本与路由净省账本</b><br/>合并自建摊销与外采现金 · 对比旗舰池反事实基线算出语义路由净省金额"]

    classDef g fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef d fill:#FEF3C7,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef m fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef out fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class GW g;
    class Router d;
    class PD,LoRA,Ext m;
    class Ledger out;
```

### PD分离异构池与多LoRA共基座穿透

1. **`PD`分离异构卡池双池解耦归因**
   在`Kthena`或`Dynamo`编排的`xPyD`分离架构中，`Prefill`角色组常选用高算力性价比机型专攻长上下文并行首字计算，`Decode`角色组则选用大显存高`HBM`带宽机型专攻大并发逐词解码，两类角色组不仅卡时基准价`P_base`不同，弹性扩缩比例也彼此独立。
   为此，`L1`资源账本在落盘时已按`pool_role = PREFILL`与`pool_role = DECODE`分别聚合出两笔独立硬件成本`C_P(W)`与`C_D(W)`：
   - **`Prefill`子池独立双轨分摊**：仅提取网关流水中各部门的**输入等效词**`T_in_eq = N_uncached_in + alpha * N_cached_in`，对照`Prefill`单副本额定输入吞吐容量`G_P`计算负载率`u_P(W)`并分摊`C_P(W)`；
   - **`Decode`子池独立双轨分摊**：仅提取各部门的**解码输出等效词**`T_out_eq = beta * N_out`，对照`Decode`单副本额定输出容量`G_D`计算负载率`u_D(W)`并分摊`C_D(W)`；
   - 最终将两子池账单相加，使“超长文档阅读理解（重`Prefill`轻`Decode`）”与“长代码生成（轻`Prefill`重`Decode`）”两类业务各自精准承担其真实消耗的异构硬件池成本。

2. **多`LoRA`共享同一基座池穿透分摊**
   当十余个垂直领域微调模型以动态`LoRA`适配器形态共驻同一组`72B`基座推理副本时（见[无状态模型部署实战](https://johng.cn/ai/infra/stateless-model-serving-local-nvme-cas-and-multi-lora)），底层容器归属于平台公共账号。网关在每次`SSE`流结束落库时，强制记录本次请求挂载的`lora_adapter_id`及其注册归属的`team_id / workspace_id`；归因引擎先将池内所有基础调用与全部`LoRA`适配器的等效`Token`汇总求出基座池整体负载率`u(W)`，再按每个`lora_adapter_id`贡献的等效`Token`占比穿透分摊`C_active(W)`。原本需要独占`4`张卡（月耗近`3`万元）的低频业务微调模型，共池复用后每月仅需按实际流量分摊数百元边际卡费。

### 混合语义路由与外采商业API统一账本

在启用了`Envoy ExtProc`混合模型语义路由以及公有云溢出兜底的生产架构中，业务应用请求的是统一逻辑模型名（如`enterprise-auto`），网关会根据隐私敏感度、问题推理复杂度与内部池水位，将请求动态路由至三类目标后端：**内部`7B / 14B`轻量高速池**、**内部`671B`旗舰推理池**或**外采商业公有云大模型`API`**。

对齐[`FinOps FOCUS`](https://focus.finops.org/)统一成本规范，`token-economics`通过两条规则实现内外账单合一与降本收益量化：

- **按实落后端结算并统合外采`API`现金流**：若`backend_target`命中内部自建池（如`qwen-14b-fast`或`deepseek-671b-flagship`），按该物理池当桶的真实双轨单价记入`INFERENCE_SELF_POOL`科目；若请求经脱敏后路由至外部商业模型通道（`pool_role = EXTERNAL_API`），则直接采纳网关按供应商合同单价实结的现金金额（`ExternalBilledCNY`）记入`INFERENCE_EXT_API`科目，零空载热备附加，与自建摊销合并生成部门级统一推理账单；
- **反事实基线对比核算语义路由净省金额**：对于走`enterprise-auto`逻辑路由被成功分流至轻量低价模型池的每一笔流量，归因器同步用同一时刻旗舰池的额定单价算出“假设未开语义路由、`100%`直打旗舰池的反事实成本（`CounterfactualFlagshipCNY`）”，两者差额落盘为`routing_saved_cny`——让业务方与管理层在月度账单上一眼看清智能路由与前缀缓存带来的真金白银净节省。

## 穿透归因表结构与核心参考实现

下面给出大仓`apps/backend/internal/service/finops`模块中**`L2`推理穿透归因与混合`API`统一账本的`MySQL`表结构**、**覆盖同构池/`PD`分离/多`LoRA`/外采`API`的`Go`核心结算代码**以及`Ubuntu 26.04 LTS`终端分析实操。

### 推理穿透归因与混合API账本表结构

```sql
-- 1. 5 分钟窗口部门级推理成本穿透与混合商业 API 统一分摊明细表（对齐 FOCUS 分类）
CREATE TABLE IF NOT EXISTS finops_token_attribution_5m (
    id                      BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    bucket_start            DATETIME       NOT NULL COMMENT '5 分钟对齐窗口起点',
    billing_month           CHAR(7)        NOT NULL COMMENT '财务月份 YYYY-MM',
    team_id                 VARCHAR(64)    NOT NULL,
    workspace_id            VARCHAR(64)    NOT NULL,
    logical_model           VARCHAR(64)    NOT NULL COMMENT '业务调用逻辑模型名，如 enterprise-auto',
    backend_target          VARCHAR(64)    NOT NULL COMMENT '实落自建推理池名 或 外采通道名 ext:vendor-model',
    pool_role               VARCHAR(32)    NOT NULL COMMENT 'UNIFIED / PREFILL / DECODE / EXTERNAL_API',
    lora_adapter_id         VARCHAR(64)    NOT NULL DEFAULT '' COMMENT '多 LoRA 复用场景下的微调适配器 ID',
    focus_category          VARCHAR(32)    NOT NULL COMMENT 'INFERENCE_SELF_POOL 或 INFERENCE_EXT_API',
    uncached_input_tokens   BIGINT         NOT NULL DEFAULT 0,
    cached_input_tokens     BIGINT         NOT NULL DEFAULT 0,
    output_tokens           BIGINT         NOT NULL DEFAULT 0,
    equivalent_tokens       DECIMAL(18, 2) NOT NULL DEFAULT 0 COMMENT '折算后的加权等效 Token 量',
    active_traffic_cost_cny DECIMAL(14, 4) NOT NULL DEFAULT 0 COMMENT '轨道 A 流量实耗成本 或 外采 API 实结现金费',
    standby_sla_cost_cny    DECIMAL(14, 4) NOT NULL DEFAULT 0 COMMENT '轨道 B 签约保底热备容量分摊费',
    total_allocated_cny     DECIMAL(14, 4) NOT NULL DEFAULT 0 COMMENT '本窗口部门合计推理成本（元）',
    routing_saved_cny       DECIMAL(14, 4) NOT NULL DEFAULT 0 COMMENT '对比全走旗舰池反事实基线的语义路由与缓存净省额',
    UNIQUE KEY uk_bucket_dept_target (bucket_start, workspace_id, logical_model, backend_target, pool_role, lora_adapter_id),
    KEY idx_month_team_cat (billing_month, team_id, focus_category)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='FinOps L2 共享推理双轨穿透与外采商业API统一归因账本';

-- 2. 自建共享推理池（含 PD 分离子池）窗口单位经济监控指标表
CREATE TABLE IF NOT EXISTS finops_pool_economics_5m (
    id                       BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    bucket_start             DATETIME       NOT NULL,
    model_pool_name          VARCHAR(64)    NOT NULL,
    pool_role                VARCHAR(32)    NOT NULL COMMENT 'UNIFIED / PREFILL / DECODE',
    hardware_cost_cny        DECIMAL(14, 4) NOT NULL COMMENT '来自 L1 账本的本窗口池总硬件成本 C_pool(W)',
    effective_load_factor    DECIMAL(6, 4)  NOT NULL COMMENT '有效负载率 u(W) in [0, 1]',
    rated_cost_per_1m_cny    DECIMAL(12, 4) NOT NULL COMMENT '额定满载基准单百万等效 Token 成本',
    blended_cost_per_1m_cny  DECIMAL(12, 4) NOT NULL COMMENT '含空载损耗实测综合单百万等效 Token 成本',
    platform_standby_cny     DECIMAL(14, 4) NOT NULL COMMENT '未认领记入 __platform_infer_standby__ 的公共热备损耗',
    UNIQUE KEY uk_bucket_pool_role (bucket_start, model_pool_name, pool_role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='自建共享推理池单位经济与空载热备信号表';
```

### 双轨穿透与混合语义路由结算代码

```go
// apps/backend/internal/service/finops/token_attribution_ref.go
// 共享推理池（支持常规一体池、PD 分离异构子池、多 LoRA 共基座）双轨空载剥离与外采商业 API 统一归因核心实现
package finops

import (
	"math"
	"time"
)

const (
	CachedInputWeight = 0.2 // 前缀缓存命中输入词等效开销权重 alpha
	DecodeOutWeight   = 3.0 // 自回归解码（含思维链）输出词等效开销权重 beta
)

// SelfHostedPoolWindow 聚合自 L1 资源账本的单个自建推理池（或 PD 分离子池）5 分钟硬件底账
type SelfHostedPoolWindow struct {
	BucketStart          time.Time
	ModelPoolName        string
	PoolRole             string             // "UNIFIED" / "PREFILL" / "DECODE"
	HardwareCostCNY      float64            // 窗口内池全部存活副本总硬件卡时成本 C_pool(W)
	AvgActiveReplicas    float64            // 窗口内平均存活副本数 R(W)
	CertifiedCapEqTokens float64            // eval 平台标定的单副本 5 分钟额定等效 Token 容量 G_rep
	SLAReservedShares    map[string]float64 // key: workspaceID -> 签约认领保底热备份额 r_i (总和 <= 1.0)
}

// AttributionRecord 输出至 finops_token_attribution_5m 的统一归因账单行
type AttributionRecord struct {
	BucketStart          time.Time
	BillingMonth         string
	TeamID               string
	WorkspaceID          string
	LogicalModel         string
	BackendTarget        string
	PoolRole             string
	LoRAAdapterID        string
	FocusCategory        FOCUSChargeCategory
	UncachedInputTokens  int64
	CachedInputTokens    int64
	OutputTokens         int64
	EquivalentTokens     float64
	ActiveTrafficCostCNY float64
	StandbySLACostCNY    float64
	TotalAllocatedCNY    float64
	RoutingSavedCNY      float64
}

type PoolEconomicsRow struct {
	BucketStart            time.Time
	ModelPoolName          string
	PoolRole               string
	HardwareCostCNY        float64
	EffectiveLoadFactor    float64
	RatedCostPerMillionCNY float64
	BlendedCostPer1MCNY    float64
	PlatformStandbyCostCNY float64
}

// SettleHybridInferenceWindow 同时结算自建多形态共享推理池双轨穿透账单与外采商业 API 直通账单，并核算语义路由净省金额
func SettleHybridInferenceWindow(
	bStart time.Time,
	pools []SelfHostedPoolWindow,
	usages []GatewayWindowUsageFact,
	flagshipRatedPer1M map[string]float64, // key: logicalModel -> 对应旗舰基线池额定百万等效词单价（用于算路由净省额）
) ([]AttributionRecord, []PoolEconomicsRow) {
	billingMonth := bStart.Format("2006-01")
	poolIndex := make(map[string]SelfHostedPoolWindow, len(pools))
	for _, p := range pools {
		poolIndex[p.ModelPoolName+"|"+p.PoolRole] = p
	}

	// 按物理池+角色分组自建推理流水，外采商业 API 流水直接对齐 FOCUS 单独直通归口
	groupedSelfUsages := make(map[string][]GatewayWindowUsageFact)
	var records []AttributionRecord

	for _, u := range usages {
		if u.PoolRole == "EXTERNAL_API" {
			eq := computeRoleEquivalentTokens("UNIFIED", u.UncachedInputTokens, u.CachedInputTokens, u.OutputTokens)
			records = append(records, AttributionRecord{
				BucketStart:          bStart,
				BillingMonth:         billingMonth,
				TeamID:               u.TeamID,
				WorkspaceID:          u.WorkspaceID,
				LogicalModel:         u.LogicalModel,
				BackendTarget:        u.BackendTarget,
				PoolRole:             "EXTERNAL_API",
				FocusCategory:        ChargeInferenceExtAPI,
				UncachedInputTokens:  u.UncachedInputTokens,
				CachedInputTokens:    u.CachedInputTokens,
				OutputTokens:         u.OutputTokens,
				EquivalentTokens:     round2(eq),
				ActiveTrafficCostCNY: roundCNY4(u.ExternalBilledCNY),
				TotalAllocatedCNY:    roundCNY4(u.ExternalBilledCNY),
			})
			continue
		}
		key := u.BackendTarget + "|" + u.PoolRole
		groupedSelfUsages[key] = append(groupedSelfUsages[key], u)
	}

	econRows := make([]PoolEconomicsRow, 0, len(pools))

	// 遍历每个自建推理池（含常规池、多 LoRA 共基座池及 PD 分离的 PREFILL / DECODE 子池）执行双轨闭合归因
	for _, pool := range pools {
		key := pool.ModelPoolName + "|" + pool.PoolRole
		poolUsages := groupedSelfUsages[key]

		usageEq := make([]float64, len(poolUsages))
		var totalPoolEqTokens float64
		for i, u := range poolUsages {
			eq := computeRoleEquivalentTokens(pool.PoolRole, u.UncachedInputTokens, u.CachedInputTokens, u.OutputTokens)
			usageEq[i] = eq
			totalPoolEqTokens += eq
		}

		ratedCap := pool.AvgActiveReplicas * pool.CertifiedCapEqTokens
		loadFactor := 1.0
		if ratedCap > 0 {
			loadFactor = math.Min(1.0, totalPoolEqTokens/ratedCap)
		} else if totalPoolEqTokens <= 0 {
			loadFactor = 0
		}

		activeCostPool := pool.HardwareCostCNY * loadFactor
		idleCostPool := pool.HardwareCostCNY - activeCostPool

		var ratedPer1M, blendedPer1M float64
		if ratedCap > 0 {
			ratedPer1M = pool.HardwareCostCNY / (ratedCap / 1e6)
		}
		if totalPoolEqTokens > 0 {
			blendedPer1M = pool.HardwareCostCNY / (totalPoolEqTokens / 1e6)
		}

		// 归一化签约保底热备份额（若总和 > 1.0 按比例缩放；不足 1.0 的余量归平台公共热备损耗科目）
		var sumReserved float64
		for _, sh := range pool.SLAReservedShares {
			if sh > 0 {
				sumReserved += sh
			}
		}

		// 1. 轨道 A：按每条网关聚合流水（区分逻辑模型与 lora_adapter_id）分配流量实耗变动成本
		standbyAssignedWS := make(map[string]bool)
		var allocatedIdleSum float64

		for i, u := range poolUsages {
			var activeShare float64
			if totalPoolEqTokens > 0 && usageEq[i] > 0 {
				activeShare = activeCostPool * (usageEq[i] / totalPoolEqTokens)
			}

			var standbyShare float64
			if !standbyAssignedWS[u.WorkspaceID] {
				if rawSh := pool.SLAReservedShares[u.WorkspaceID]; rawSh > 0 {
					normSh := rawSh
					if sumReserved > 1.0 {
						normSh = rawSh / sumReserved
					}
					standbyShare = idleCostPool * normSh
					allocatedIdleSum += standbyShare
					standbyAssignedWS[u.WorkspaceID] = true
				}
			}

			// 核算混合语义路由与前缀缓存相对“全走旗舰池无缓存”反事实基线的净节省金额
			var savedCNY float64
			if baseFlagship1M, ok := flagshipRatedPer1M[u.LogicalModel]; ok && baseFlagship1M > 0 && pool.PoolRole != "DECODE" {
				unoptimizedEq := float64(u.UncachedInputTokens+u.CachedInputTokens) + DecodeOutWeight*float64(u.OutputTokens)
				if pool.PoolRole == "PREFILL" {
					unoptimizedEq = float64(u.UncachedInputTokens + u.CachedInputTokens)
				}
				counterfactualCost := (unoptimizedEq / 1e6) * baseFlagship1M
				if counterfactualCost > activeShare {
					savedCNY = counterfactualCost - activeShare
				}
			}

			records = append(records, AttributionRecord{
				BucketStart:          bStart,
				BillingMonth:         billingMonth,
				TeamID:               u.TeamID,
				WorkspaceID:          u.WorkspaceID,
				LogicalModel:         u.LogicalModel,
				BackendTarget:        u.BackendTarget,
				PoolRole:             pool.PoolRole,
				LoRAAdapterID:        u.LoRAAdapterID,
				FocusCategory:        ChargeInferenceSelf,
				UncachedInputTokens:  u.UncachedInputTokens,
				CachedInputTokens:    u.CachedInputTokens,
				OutputTokens:         u.OutputTokens,
				EquivalentTokens:     round2(usageEq[i]),
				ActiveTrafficCostCNY: roundCNY4(activeShare),
				StandbySLACostCNY:    roundCNY4(standbyShare),
				TotalAllocatedCNY:    roundCNY4(activeShare + standbyShare),
				RoutingSavedCNY:      roundCNY4(savedCNY),
			})
		}

		// 2. 轨道 B 补齐：即使某签约保底工作空间在凌晨窗口内 0 请求，仍须按契约承担其认领的热备容量费
		for wsID, rawSh := range pool.SLAReservedShares {
			if rawSh <= 0 || standbyAssignedWS[wsID] {
				continue
			}
			normSh := rawSh
			if sumReserved > 1.0 {
				normSh = rawSh / sumReserved
			}
			standbyShare := idleCostPool * normSh
			allocatedIdleSum += standbyShare
			records = append(records, AttributionRecord{
				BucketStart:       bStart,
				BillingMonth:      billingMonth,
				TeamID:            wsID,
				WorkspaceID:       wsID,
				LogicalModel:      pool.ModelPoolName,
				BackendTarget:     pool.ModelPoolName,
				PoolRole:          pool.PoolRole,
				FocusCategory:     ChargeInferenceSelf,
				StandbySLACostCNY: roundCNY4(standbyShare),
				TotalAllocatedCNY: roundCNY4(standbyShare),
			})
		}

		econRows = append(econRows, PoolEconomicsRow{
			BucketStart:            bStart,
			ModelPoolName:          pool.ModelPoolName,
			PoolRole:               pool.PoolRole,
			HardwareCostCNY:        roundCNY4(pool.HardwareCostCNY),
			EffectiveLoadFactor:    roundCNY4(loadFactor),
			RatedCostPerMillionCNY: round2(ratedPer1M),
			BlendedCostPer1MCNY:    round2(blendedPer1M),
			PlatformStandbyCostCNY: roundCNY4(math.Max(0, idleCostPool-allocatedIdleSum)),
		})
	}
	return records, econRows
}

// computeRoleEquivalentTokens 按一体池或 PD 分离（PREFILL / DECODE 子池）物理职责差异化折算等效词数
func computeRoleEquivalentTokens(role string, uncachedIn, cachedIn, out int64) float64 {
	switch role {
	case "PREFILL":
		return float64(uncachedIn) + CachedInputWeight*float64(cachedIn)
	case "DECODE":
		return DecodeOutWeight * float64(out)
	default: // "UNIFIED" 常规一体池及多 LoRA 共享基座池
		return float64(uncachedIn) + CachedInputWeight*float64(cachedIn) + DecodeOutWeight*float64(out)
	}
}

func round2(v float64) float64    { return math.Round(v*100) / 100 }
func roundCNY4(v float64) float64 { return math.Round(v*1e4) / 1e4 }
```

### 模型池昼夜单位经济分析CLI实操

在`Ubuntu 26.04 LTS`终端中，平台架构师与业务负责人可通过`platform-cli finops token-economics`检视各共享推理池（含`PD`分离子池与多`LoRA`基座池）的昼夜负载率、`RatedCost_1M`对比`BlendedCost_1M`偏离度，以及混合语义路由与外采`API`的全口径账单：

```bash
# 1. 分析共享在线推理池（含 PD 分离子池）过去 7 天的额定百万 Token 单价、实测综合单价与夜间热备损耗
platform-cli finops token-economics \
  --from "2026-12-17T00:00:00+08:00" \
  --to   "2026-12-24T00:00:00+08:00" \
  --pool "qwen-enterprise-72b-lora-base,deepseek-r1-pd-pool" \
  --granularity hourly-profile

# 2. 导出各业务部门“自建推理池穿透分摊 + 外采商业 API 现金支出”统一 FOCUS 账单及语义路由净省金额
platform-cli finops inference-ledger \
  --month "2026-12" \
  --group-by "team,logical_model,focus_category" \
  --show-routing-savings
```

## 总结

围绕`finops`模块的`L2`推理单位经济与穿透归因引擎建设，本篇将底层共享推理池的卡时支出与外采商业调用统一转化为公平、稳定且可审计的业务账单：

1. **以物理开销权重加双轨模型破解低谷天价悖论**：按未命中输入、前缀缓存命中与自回归解码（含思维链）折算加权等效`Token`，结合准入认证容量将池硬件成本拆分为流量实耗变动成本与空载热备固定成本，确保未饱和期调用单价恒定不失真且底层总账`100%`闭合。
2. **穿透覆盖`PD`分离异构池与多`LoRA`共享基座**：`Prefill`与`Decode`子池分别按输入等效词与输出词独立双轨归因；多`LoRA`共享基座按`lora_adapter_id`穿透回所属工作空间，大幅降低长尾垂直微调模型的上线门槛。
3. **对齐`FOCUS`统合外采商业`API`并量化路由节省**：将自建卡池摊销与网关外采公有云`API`实结现金统一归入同一账本，并通过反事实旗舰基线对比直观输出混合语义路由与前缀缓存的净省金额。

至此，专有训练、开发工作台、冷热存储、自建共享推理与外采商业`API`五路成本底账已全部精准落盘。最后一篇[算力效能审计与预算治理闭环：四象限处方、三级软限流与月结对账实战](https://johng.cn/ai/infra/ai-finops-efficiency-audit-budget-guardrails-and-chargeback)将打通`L3`效能巡检处方、双栏财务月结与保护线上核心生产的三级预算软限流闭环。

## 参考资料

- [FinOps Foundation: FinOps for AI & LLM Unit Economics Framework](https://www.finops.org/wg/finops-for-ai-overview/)
- [FinOps FOCUS: Unified Billing Model for Cloud Infrastructure & SaaS/AI APIs](https://focus.finops.org/)
- [vLLM Documentation: Automatic Prefix Caching & Disaggregated Prefill-Decode Serving](https://docs.vllm.ai/en/latest/)
- [SGLang Documentation: RadixAttention Prefix Caching & Multi-LoRA Serving](https://docs.sglang.ai/)
- [vLLM Semantic Router: Envoy ExtProc Complexity & Cost-Aware Model Routing](https://github.com/vllm-project/semantic-router)
