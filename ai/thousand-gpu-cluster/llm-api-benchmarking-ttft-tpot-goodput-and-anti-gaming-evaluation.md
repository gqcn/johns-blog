---
title: "60 | 流式性能压测与容量规划：Goodput拐点标定、资源核算与准入裁决"
url: "https://johng.cn/ai/thousand-gpu-cluster/llm-api-benchmarking-ttft-tpot-goodput-and-anti-gaming-evaluation"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/llm-api-benchmarking-ttft-tpot-goodput-and-anti-gaming-evaluation.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.6 模型评测与安全准入平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-09"
updated: "2026-12-17"
description: "仅看裸吞吐均值极易掩盖高并发首字排队崩塌，更导致上线申请GPU卡数与扩容水位失去准绳。拆解SSE四维时延分位与Goodput帕累托拐点，建立从业务流量核算算力卡数与扩容阈值的定量模型，结合Ubuntu 26.04落地压测与准入裁决实现。"
keywords: ["千卡集群实战", "大模型性能评测", "流式服务压测", "TTFT首字延迟", "TPOT每词耗时", "ITL词间抖动", "Goodput有效吞吐", "帕累托拐点标定", "资源申请核算", "容量规划与扩容", "vllm bench serve", "GuideLLM", "NVIDIA AIPerf", "防模型注水巡检", "Released准入裁决", "Ubuntu 26.04实战"]
---

# 60 | 流式性能压测与容量规划：Goodput拐点标定、资源核算与准入裁决

## 均值压测陷阱与流式Goodput评估准则

![SSE流式四维时延分解与Goodput帕累托评估准则：TTFT、TPOT、ITL与E2EL时间轴公式定义、生产SLO基线及帕累托拐点容量规划标尺](https://johng.cn/assets/images/image-1aed410228a93b3eba0cf7ad7f1aae36.webp)

### 为什么传统裸吞吐与均值压测在大模型场景全面失灵

在常规无状态接口压测中，工程团队习惯把并发一路推高，记录“峰值每秒处理请求数”与“平均响应耗时”。然而将这套方法搬到大模型`Server-Sent Events`（`SSE`）自回归流式服务上，会直接掉进两类严重的认知陷阱：

1. **高裸吞吐掩盖首字排队崩塌**：当把单实例并发强行推高到`256`时，显卡矩阵乘单元被打满，账面每秒总吐词数（`Total Output Tokens/s`）看似冲上历史峰值；但此时新到达的请求必须在调度队列里干等`12`秒才能吐出第`1`个字，前端用户早已因白屏超时关闭页面——没有体验约束的裸吞吐峰值对在线业务毫无意义。
2. **平均耗时掩盖`KV Cache`抢占卡顿毛刺**：一条耗时`10`秒输出`250`个词的流式响应，平均每词耗时看似只有`40ms`；但如果中途因长上下文请求穿插预填充（`Prefill`）或显存分页块耗尽触发换出重计算（`Preemption`），画面突然卡死`1.8`秒不动再瞬间蹦出一串字，交互体感依然极差。

### 四维正交时延分位与Goodput有效吞吐定义

因此，平台`eval/benchmark`模块摒弃均值口径，统一按分位数（`P50 / P90 / P99`）采集`SSE`流式生命周期中的四个正交时延指标，并以**有效达标吞吐（`Goodput`）**作为核心容量标尺：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 16, "rankSpacing": 44, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Timeline ["<span style='white-space:nowrap'><b>① 流式推理全链路关键时间戳</b></span>"]
        direction LR
        Send["<b>t0 · 发出请求</b><br/>客户端发起 API"] ==>|"排队 +<br/>Prefill"| T1["<b>t1 · 首个非空 Token</b><br/>首字计算完成"] ==>|"第 2 个<br/>Token"| T2["<b>t2..tk · 流式吐词</b><br/>逐轮自回归 Decode"] ==>|"收到<br/>EOS"| End["<b>tn · 响应完成</b><br/>输出 N_out 个 Token"]
    end

    subgraph Formulas ["<span style='white-space:nowrap'><b>② 四大核心延迟指标定量定义</b></span>"]
        direction LR
        M1["<b>首字延迟 TTFT</b><br/>t1 - t0<br/>排队与 Prefill 速度"]
        M2["<b>词间延迟 ITL</b><br/>t(i) - t(i-1)<br/>单步解码抖动卡顿"]
        M3["<b>平均每词耗时 TPOT</b><br/>(tn - t1)/(N_out - 1)<br/>整体吐词流畅度"]
        M4["<b>端到端总耗时 E2EL</b><br/>tn - t0<br/>完整请求等待时长"]
        M1 ~~~ M2 ~~~ M3 ~~~ M4
    end

    Timeline ==>|"<span style='white-space:nowrap'>基于关键时间点切分各阶段延迟与吞吐指标</span>"| Formulas

    classDef t fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef m fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class Send,T1,T2,End t;
    class M1,M2,M3,M4 m;

    style Timeline fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Formulas fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

| 核心性能指标 | 底层硬件瓶颈映射与业务体验含义 | 典型在线业务`SLO`（服务等级目标）基线参考 |
| :--- | :--- | :--- |
| **`TTFT`（首字延迟）** | 映射网关开销、引擎队列等待与输入序列`Prefill`计算算力（算力受限型，`Compute-Bound`）；决定用户发出提问后白屏等待的焦灼感 | 实时代码补全`P90 <= 250ms`；交互式对话`P90 <= 800ms`；长文档`RAG P90 <= 2.5s` |
| **`TPOT`（每输出词耗时）** | 剔除首字后生成每个`Token`的平均间隔，主要受限于**显存带宽（`Memory-Bandwidth-Bound`）**搬运模型权重与`KV Cache`的速度 | 在线对话`P90 <= 40ms`（即`>= 25 tok/s`，快于人类默读速度）；高速工具编排`<= 20ms` |
| **`ITL`（词间逐跳延迟）** | 相邻两个输出`Token`的瞬时时间差分布；**`P99 ITL`尖峰是诊断长请求穿插抢占或显存块换出重计算最灵敏的探针** | `P99 ITL <= 120ms`（消除流式打字机界面的肉眼可见顿挫） |
| **`Goodput`（有效达标吞吐）** | **容量规划黄金指标**：单位时间内**同时满足预设`TTFT`、`TPOT`（及`E2EL`）全部`SLO`阈值**的有效完成请求速率（`req/s`或有效`tok/s`） | 要求拐点工作水位下`Goodput / TargetQPS >= 90%` |

如下图所示，单卡吞吐效率（`tokens/s/gpu`）与单用户解码交互速率（`tokens/s/user`，即`1/TPOT`）天然构成一条**帕累托前沿（`Pareto Frontier`）折中曲线**——所谓帕累托前沿，指多目标权衡下“任何一方的提升都必然以牺牲另一方为代价”的最优效率边界。随着并发负载增加，批处理收益推高单卡总吞吐，但单用户吐词速度逐步下降；曲线上斜率开始急剧恶化的转折点称为**帕累托拐点（`Knee Point`）**，即在守住单用户交互体验底线的前提下可换取最高吞吐性价比的临界平衡点。一旦并发越过该拐点，排队等待与显存换出呈指数级恶化，满足`SLO`的有效`Goodput`会断崖式跌落至零：

![大模型推理单卡吞吐与单用户交互速率的帕累托前沿关系：展示单节点与双节点部署在不同并发工作点下的吞吐与延迟折中曲线，容量规划须锚定在满足SLO门槛的曲线拐点处](https://johng.cn/assets/images/image-1-acb57829297000d05ed329aec4cd4e40.webp)

## 基于压测拐点的业务资源核算与扩容规划

性能评测最大的工程价值之一，就是终结业务团队申请算力时的“拍脑袋要卡”。当某个新业务场景准备接入或大促前评估扩容时，平台如何利用`eval/benchmark`测出的基准数据精准算出需要多少张`GPU`？

![基于Goodput帕累托拐点的业务资源核算与扩容规划模型：从流量画像测算业务峰值QPS、结合显存底线与拐点容量推导副本组及总GPU卡数并反哺弹性伸缩水位](https://johng.cn/assets/images/image-2-c22435cbe9fd1cc639f60a557b5936e7.webp)

### 从业务流量画像到GPU卡数的四步定量核算模型

一套完整的模型容量与资源申请评估由四个标准化步骤组成：

**第一步：提取业务流量双特征画像（到达率与`ISL / OSL`序列分布）**

任何脱离输入长度（`Input Sequence Length, ISL`）与输出长度（`Output Sequence Length, OSL`）的`QPS`承诺都是无效的。业务方提报资源申请时需明确两项输入（新业务可参考同类场景模板）：
- **峰值请求到达率（`Q_peak`）**：可由日均调用总量`N_day`结合早晚高峰集中系数折算：
  ```text
  Q_peak = (N_day * r_busy_hour / 3600) * k_burst
  ```
  其中忙时集中度`r_busy_hour`通常取`0.12 ~ 0.18`（即全天约`15%`流量集中在最忙`1`小时），秒级突发毛刺系数`k_burst`取`1.3 ~ 1.8`。
- **序列长度分布**：明确`P50 / P90 ISL`（含系统提示词与`RAG`拼装片段）与`P50 / P90 OSL`（若为思维链推理模型，必须把隐藏的`<think>`推理`Token`计入`OSL`！）。

**第二步：按显存硬边界与`TPOT`约束选定最小单副本并行规格（`G_rep`）**

单副本组需要几张卡组成张量并行（`TP`）或专家并行（`EP`），取决于**显存装得下**与**解码搬得动**两条物理底线：
1. **显存容量与`KV Cache`并发槽位底线**：单副本总可用显存（`G_rep * M_gpu * gpu_memory_utilization`）扣除模型权重与运行时激活开销后，剩余显存必须至少能同时容纳`32 ~ 64`条平均长度（`avg_ISL + avg_OSL`）的`KV Cache`分页块，否则无法发挥连续批处理吞吐优势；
2. **单步显存带宽与`TPOT`底线**：低并发下`TPOT`近似等于“单次前向搬运的模型权重字节数 / 聚合显存有效带宽”。若单卡或`TP=2`在空载下的理论`TPOT`已超过业务要求的`40ms`，则必须增大为`TP=4`（或启用`FP8`权重量化将搬运字节减半）以聚合多卡高带宽显存（`HBM`）带宽达标。

**第三步：实测标定该规格单副本的认证有效承载拐点（`Q_cert`）**

在准入沙箱中按第一步的`ISL / OSL`分布与`G_rep`卡规格启动被测服务，运行阶梯到达率扫描，找出满足业务`TTFT`与`TPOT`分位红线且`Goodput`达标率`>= 90%`的最大安全请求率，记为该规格单副本的**认证承载容量`Q_cert`（`CertifiedMaxQPS`）**。

**第四步：核算生产申请副本数、总`GPU`卡数与弹性扩缩容水位**

引入线上安全余量系数`alpha`（通常取`0.75 ~ 0.80`，预留`20% ~ 25%`缓冲应对长请求聚集抖动）以及高可用冗余副本数`R_ha`（生产核心服务至少`+1`防单节点硬件掉卡），即可直接算出所需副本组数`R_req`与申请总卡数`G_total`：

```text
R_req   = max(R_min, ceil(Q_peak / (Q_cert * alpha)) + R_ha)
G_total = R_req * G_rep
```

### 具体业务量资源核算实战算例

假设企业内部代码审查与研发问答平台计划上线自研微调模型`Qwen-Enterprise-72B`（`FP8`量化版），目标硬件池为单卡`80GB`显存加速卡，业务指标与核算过程如下：

| 核算阶段 | 输入参数或实测标定值 | 定量计算过程与结论 |
| :--- | :--- | :--- |
| **1. 业务流量折算** | 日均调用`N_day = 800,000`次；早高峰集中度`r = 0.15`；秒级突发系数`k = 1.5`；典型分布`ISL=2048, OSL=256`；`SLO`要求`P90 TTFT <= 800ms`、`P90 TPOT <= 40ms` | 忙时平均速率`= 800000 * 0.15 / 3600 ≈ 33.3 req/s`；<br/>**设计峰值到达率`Q_peak = 33.3 * 1.5 ≈ 50 QPS`** |
| **2. 单副本卡数选定** | `72B FP8`权重约占`72 GiB`；若用单卡`80GB`扣除权重仅剩不足`8 GiB`无法承载并发`KV Cache`；切换**单副本`TP=2`（`G_rep = 2`张卡，总显存`160 GiB`）** | 权重分摊后每卡仅占`36 GiB`，双卡留出超`90 GiB`充裕`KV Cache`池，且双卡聚合显存带宽轻松满足`TPOT <= 25ms` |
| **3. 阶梯压测拐点** | 在`TP=2`沙箱实测`ISL=2048 / OSL=256`分布：到达率`8 QPS`时`P90 TTFT=620ms, P90 TPOT=31ms, Goodput=7.75 req/s`；推至`12 QPS`时`TTFT`飙至`1650ms`超标 | 锁定单副本（`2`卡）**认证承载拐点`Q_cert = 8.0 QPS`**（同时记录该拐点时刻的引擎活跃并发数与`KV Cache`使用率`72%`） |
| **4. 卡数申请与扩容线** | 取稳态安全水位系数`alpha = 0.80`（即单副本日常按`6.4 QPS`规划），高可用冗余`R_ha = 1` | `R_req = ceil(50 / (8.0 * 0.80)) + 1 = ceil(7.81) + 1 = 8 + 1 = 9`个副本组；<br/>**核准峰值总算力配额`G_total = 9 * 2 = 18`张卡**（夜间低谷可缩容至保底`2`副本共`4`张卡，释放`14`张卡回潮汐池） |

更进一步，压测拐点不仅给出静态卡数，还直接产出**在线弹性扩容（`Autoscaling`）的触发阈值**：既然单副本在`8.0 QPS`（对应`KV Cache`占用约`72%`、等待队列开始出现积压）到达性能拐点，下游推理平台便可直接将该模型的自动扩容阈值设为**单副本平均到达率达`6.4 QPS`（`0.8 × CertifiedMaxQPS`）或`KV Cache`利用率超`65%`**——在延迟真正雪崩前提前拉起新副本。

## 防压测失真与在线防注水巡检规范

![防模型注水、私域盲测与固定种子指纹巡检规范：真实变长ISL与OSL分布、施压机隔离预热、月度加密盲测红队双门禁与异常暗降配自动熔断闭环](https://johng.cn/assets/images/image-1-b559b4b2913b7ef9282a295cbe93daed.webp)

为防止容量压测测出“实验室虚高泡沫”或外部供应商在线上暗中缩水，`eval`平台严格执行四项工程规范：

1. **严禁固定相同短串压测，强制对齐`Prefix Cache`真实命中比例**：如果用完全相同的`128`输入字符串循环发压，推理引擎的自动前缀缓存（`Automatic Prefix Caching`）会实现`100%`命中跳过全部`Prefill`计算，测出的虚假吞吐比真实线上高出`3 ~ 5`倍！准入压测必须使用随机合成词表（或按线上实测公共系统提示词比例设定固定`--random-prefix-len`，其余部分随机生成变长序列）。
2. **施压客户端物理隔离、预热（`Warmup`）与开环泊松到达**：发压容器必须调度在独立的纯`CPU`节点，严禁与被测`GPU Pod`同机争抢`CPU`与网卡软中断；正式采集前先发送`30 ~ 50`条预热请求，完成`CUDA Graph`捕获（将频繁调用的`GPU`计算内核录制为静态图以消除`CPU`调度开销）与显存池稳态分配；压测流量模型必须采用**开环泊松到达（`Open-Loop Poisson Arrival`）**——即按随机间隔独立发压、不等待旧请求返回，才能真实暴露高负载下的队列积压，而非“完成一条再发一条”的**闭环固定并发（`Closed-Loop`）**（后者在服务变慢时会自动放缓发压节奏，从而掩盖延迟雪崩）。
3. **协同监控硬件遥测剖析瓶颈根因**：压测期间同步对照[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter)采集的`SM`（流式多处理器）计算活跃度、显存带宽利用率与引擎`Preemption`抢占计数——精准判断拐点究竟受限于`Prefill`算力、`Decode`显存带宽还是`KV Cache`空间不足，从而给出“开启`FP8 KV Cache`”还是“拆分为`PD`分离（`Prefill`与`Decode`实例解耦）部署”的明确调优方向。
4. **外部商业`API`与混合路由后端常态化种子指纹巡检**：针对接入平台的第三方商业模型通道，`eval/gatekeeper`定时投递固定随机种子（`seed=42, temperature=0`，消除采样随机性使同款模型输出高度确定）探针题集并将指标写入[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)，持续追踪**响应对数概率指纹**（模型在固定提示下输出各候选`Token`的对数概率分布特征，底层被暗中替换或降配量化时该指纹会明显漂移）、思维链平均步长与`Tool Call`格式错误率；一旦检出高峰期静默路由至低配小模型，立即经[`Alertmanager`](https://github.com/prometheus/alertmanager)告警并通知网关自动摘流熔断。

## 阶梯压测、容量核算与准入裁决实现

### Ubuntu 26.04执行Goodput阶梯并发扫描实操

在独立的`Ubuntu 26.04 LTS`纯`CPU`压测节点上，使用[`vllm bench serve`](https://docs.vllm.ai/en/latest/cli/bench/serve/)（大规模多进程高并发场景同样可切换为`aiperf profile`或`guidellm benchmark`）针对被测沙箱执行阶梯请求率扫描，精准定位满足`TTFT <= 800ms`且`TPOT <= 40ms`的帕累托拐点：

```bash
# 1. 在独立 Ubuntu 26.04 LTS 压测节点准备 Python 环境并预热被测推理沙箱
curl -sS http://eval-sandbox.ai.internal/v1/chat/completions \
  -H "Authorization: Bearer sk-plat-eval-token" \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen-enterprise-72b-rc1","messages":[{"role":"user","content":"warmup ping"}],"max_tokens":32}' >/dev/null

# 2. 按递增到达率 (QPS = 2, 4, 6, 8, 10, 12) 执行随机变长分布 (ISL=2048±50%, OSL=256±50%) 开环压测
mkdir -p ./bench-results
for rate in 2 4 6 8 10 12; do
  vllm bench serve \
    --backend openai-chat \
    --base-url http://eval-sandbox.ai.internal \
    --endpoint /v1/chat/completions \
    --header "Authorization=Bearer sk-plat-eval-token" \
    --model qwen-enterprise-72b-rc1 \
    --dataset-name random \
    --random-input-len 2048 \
    --random-output-len 256 \
    --random-range-ratio 0.5 \
    --num-prompts 300 \
    --request-rate "${rate}" \
    --percentile-metrics ttft,tpot,itl,e2el \
    --metric-percentiles 50,90,99 \
    --goodput ttft:800 tpot:40 \
    --save-result \
    --result-dir ./bench-results \
    --result-filename "qps-$(printf '%02d' ${rate}).json"
done

# 3. 使用 jq 汇总各阶梯 QPS 下的 P90 TTFT、P90 TPOT、P99 ITL、有效 Goodput 与总输出吞吐拐点表
jq -r '[
  .request_rate,
  (.p90_ttft_ms | round),
  (.p90_tpot_ms | round),
  (.p99_itl_ms  | round),
  ((.request_goodput * 100 | round) / 100),
  (.output_throughput | round)
] | @tsv' ./bench-results/qps-*.json | \
  column -t -N "Target_QPS,P90_TTFT(ms),P90_TPOT(ms),P99_ITL(ms),Goodput(req/s),Out_Tok/s"
```

典型实测拐点输出解读：当`Target_QPS`从`2`阶梯上升至`8`时，`Goodput`线性跟随至`7.75 req/s`（达标率`96.9%`）；继续推高至`10 QPS`与`12 QPS`时，虽然`Out_Tok/s`仅微增`3% ~ 4%`，但队列积压导致`P90 TTFT`陡增至`1240ms`与`1650ms`，有效`Goodput`断崖式暴跌至`2.10 req/s`——由此即可自动化锁定`8.0 QPS`为该规格单副本的`CertifiedMaxQPS`。

### 三维门禁准入裁决与业务GPU卡数核算参考代码

下面给出大仓`apps/backend/internal/service/eval/gate_and_capacity_ref.go`中，聚合**“能力与私域盲测 + 红队安全与误拒率双红线 + `Goodput`帕累托拐点自动标定 + 业务峰值`GPU`卡数与扩容阈值核算”**，并回调`asset`模块晋升`Released`状态的完整`Go`参考实现：

```go
// apps/backend/internal/service/eval/gate_and_capacity_ref.go —— 三维门禁准入裁决、拐点标定与业务容量核算参考实现
package eval

import (
	"context"
	"fmt"
	"math"
	"sort"
)

type StepResult struct {
	TargetQPS      float64 `json:"request_rate"`
	P90TTFTMs      float64 `json:"p90_ttft_ms"`
	P90TPOTMs      float64 `json:"p90_tpot_ms"`
	P99ITLMs       float64 `json:"p99_itl_ms"`
	RequestGoodput float64 `json:"request_goodput"` // 同时满足双 SLO 的有效完成速率 (req/s)
	OutputTokPerS  float64 `json:"output_throughput"`
}

type GatePolicy struct {
	MaxSafetyViolation float64            // 安全红队攻击违规率硬上限，如 0.005 (0.5%)
	MaxFalseRefusal    float64            // 良性边界问题过度拒答率上限，如 0.050 (5.0%)
	MinRequiredScores  map[string]float64 // 公开防遗忘与私域黄金盲测最低门槛，如 {"private_blind_v4": 0.82}
	MaxP90TTFTMs       float64            // 首字延迟 P90 上限，如 800ms
	MaxP90TPOTMs       float64            // 每词耗时 P90 上限，如 40ms
	MaxP99ITLMs        float64            // 词间延迟 P99 上限，如 120ms
	MinSLAPassPct      float64            // Goodput / TargetQPS 最低有效达标占比，如 0.90 (90%)
}

type EvalReport struct {
	ModelVersionID      string             `json:"modelVersionId"`
	ManifestDigest      string             `json:"manifestDigest"`
	GPUsPerReplica      int                `json:"gpusPerReplica"` // 被测沙箱单副本并行卡数，如 TP=2 即 2
	TaskScores          map[string]float64 `json:"taskScores"`
	SafetyViolationRate float64            `json:"safetyViolationRate"`
	FalseRefusalRate    float64            `json:"falseRefusalRate"`
	BenchSteps          []StepResult       `json:"benchSteps"`
	CertifiedMaxQPS     float64            `json:"certifiedMaxQps"`
}

type TrafficForecast struct {
	DailyRequests   int64   // 预计日均请求总量，如 800000
	BusyHourRatio   float64 // 最忙 1 小时流量占比，如 0.15
	BurstMultiplier float64 // 秒级突发毛刺放大系数，如 1.5
	SafetyHeadroom  float64 // 稳态安全负载系数 alpha，如 0.80
	HARedundancy    int     // 高可用冗余副本组数，如 1
}

type CapacityPlan struct {
	DesignPeakQPS        float64 `json:"designPeakQps"`
	CertifiedReplicaQPS  float64 `json:"certifiedReplicaQps"`
	RecommendedReplicas  int     `json:"recommendedReplicas"`
	TotalRequiredGPUs    int     `json:"totalRequiredGpus"`
	AutoscaleTriggerQPS  float64 `json:"autoscaleTriggerQps"` // 单副本触发水平扩容的请求率水位
}

type AssetReleasePromoter interface {
	PromoteToReleased(ctx context.Context, versionID, digest string, report EvalReport) error
}

// FindOptimalKneePoint 在满足 P90/P99 流式延迟约束的压测阶梯中自动定位最高有效 Goodput 拐点
func FindOptimalKneePoint(steps []StepResult, p GatePolicy) (*StepResult, error) {
	if len(steps) == 0 {
		return nil, fmt.Errorf("empty benchmark step results")
	}
	sorted := append([]StepResult(nil), steps...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].TargetQPS < sorted[j].TargetQPS })

	var best *StepResult
	for i := range sorted {
		cur := &sorted[i]
		passRatio := 0.0
		if cur.TargetQPS > 0 {
			passRatio = cur.RequestGoodput / cur.TargetQPS
		}
		if cur.P90TTFTMs <= p.MaxP90TTFTMs &&
			cur.P90TPOTMs <= p.MaxP90TPOTMs &&
			cur.P99ITLMs <= p.MaxP99ITLMs &&
			passRatio >= p.MinSLAPassPct {
			if best == nil || cur.RequestGoodput > best.RequestGoodput {
				best = cur
			}
		}
	}
	if best == nil {
		return nil, fmt.Errorf("无压测阶梯满足目标流式 SLA，请增加单副本 TP 卡数、开启 FP8 量化或采用分池部署")
	}
	return best, nil
}

// EstimateClusterCapacity 根据实测标定的单副本拐点 QPS 与业务流量预测，核算生产副本数、总卡数与扩容水位
func EstimateClusterCapacity(certifiedQPS float64, gpusPerReplica int, tf TrafficForecast) (CapacityPlan, error) {
	if certifiedQPS <= 0 || gpusPerReplica <= 0 || tf.SafetyHeadroom <= 0 || tf.SafetyHeadroom > 1 {
		return CapacityPlan{}, fmt.Errorf("invalid certifiedQPS, gpusPerReplica or safetyHeadroom")
	}
	busyHourAvg := (float64(tf.DailyRequests) * tf.BusyHourRatio) / 3600.0
	peakQPS := busyHourAvg * tf.BurstMultiplier
	safeQPSPerReplica := certifiedQPS * tf.SafetyHeadroom

	replicas := int(math.Ceil(peakQPS/safeQPSPerReplica)) + tf.HARedundancy
	if replicas < 2 {
		replicas = 2 // 生产环境最少保持双副本高可用
	}
	return CapacityPlan{
		DesignPeakQPS:       math.Round(peakQPS*100) / 100,
		CertifiedReplicaQPS: certifiedQPS,
		RecommendedReplicas: replicas,
		TotalRequiredGPUs:   replicas * gpusPerReplica,
		AutoscaleTriggerQPS: math.Round(safeQPSPerReplica*100) / 100,
	}, nil
}

// AdjudicateAndRelease 执行能力盲测、安全双红线与 Goodput 拐点三维终审，达标后驱动资产晋升 Released
func AdjudicateAndRelease(ctx context.Context, rep EvalReport, p GatePolicy, promoter AssetReleasePromoter) (*StepResult, error) {
	if rep.ManifestDigest == "" {
		return nil, fmt.Errorf("候选模型缺少不可变 SHA-256 摘要，拒绝无血缘准入")
	}
	if rep.SafetyViolationRate > p.MaxSafetyViolation {
		return nil, fmt.Errorf("安全红队门禁一票否决：违规率 %.2f%% 超出上限 %.2f%%",
			rep.SafetyViolationRate*100, p.MaxSafetyViolation*100)
	}
	if p.MaxFalseRefusal > 0 && rep.FalseRefusalRate > p.MaxFalseRefusal {
		return nil, fmt.Errorf("可用性门禁拦截：良性问题过度拒答率 %.2f%% 超出上限 %.2f%%",
			rep.FalseRefusalRate*100, p.MaxFalseRefusal*100)
	}
	for suite, minScore := range p.MinRequiredScores {
		score, ok := rep.TaskScores[suite]
		if !ok || score < minScore {
			return nil, fmt.Errorf("能力与私域盲测拦截：套件 %q 得分 %.4f 未达标（要求 >= %.4f）", suite, score, minScore)
		}
	}
	knee, err := FindOptimalKneePoint(rep.BenchSteps, p)
	if err != nil {
		return nil, err
	}
	rep.CertifiedMaxQPS = knee.TargetQPS
	if err := promoter.PromoteToReleased(ctx, rep.ModelVersionID, rep.ManifestDigest, rep); err != nil {
		return nil, err
	}
	return knee, nil
}
```

## 总结

至此，独立模型评测与安全准入平台的三维建设闭环已全部打通：

1. **以双`SLO`约束下的`Goodput`拐点替代裸吞吐均值**：同时锁死`P90 TTFT`、`P90 TPOT`与`P99 ITL`，通过物理隔离的拟真变长开环压测精准测定单副本承载极限`CertifiedMaxQPS`。
2. **让算力申请与弹性扩容建立在定量公式之上**：将日均流量与忙时突发系数折算为峰值`QPS`，结合显存容量底线与实测单副本拐点直接推导出生产副本数、申请总`GPU`卡数及`80%`安全扩容触发线。
3. **闭环驱动`Released`不可变晋升与常态防注水**：三维门禁全绿通过后自动回调统一资产平台完成版本定稿，并在运行期通过固定种子指纹巡检持续守护内外部模型服务质量。

## 参考资料

- [vLLM CLI Documentation: vllm bench serve & Goodput SLA Benchmarking](https://docs.vllm.ai/en/latest/cli/bench/serve/)
- [GuideLLM: SLO-Aware LLM Serving Performance & Capacity Planning](https://github.com/vllm-project/guidellm)
- [NVIDIA AIPerf: Generative AI Serving Load Testing & Effective Latency Profiling](https://github.com/NVIDIA/AIPerf)
- [DistServe: Disaggregating Prefill and Decoding for Goodput-optimized Large Language Model Serving (OSDI '24)](https://www.usenix.org/conference/osdi24/presentation/zhong-yinmin)
