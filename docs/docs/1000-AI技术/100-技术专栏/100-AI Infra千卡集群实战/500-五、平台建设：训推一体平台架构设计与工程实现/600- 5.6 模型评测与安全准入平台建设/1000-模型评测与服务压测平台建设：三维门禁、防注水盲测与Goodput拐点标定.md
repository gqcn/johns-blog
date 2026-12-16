---
slug: "/ai/thousand-gpu-cluster/llm-api-benchmarking-ttft-tpot-goodput-and-anti-gaming-evaluation"
title: "56 | 模型评测与服务压测平台建设：三维门禁、防注水盲测与Goodput拐点标定"
hide_title: true
keywords:
  - 千卡集群实战
  - 平台建设
  - 模型评测平台
  - 安全准入平台
  - 大模型API压测
  - TTFT首字延迟
  - TPOT每词耗时
  - ITL词间抖动
  - Goodput有效吞吐
  - 并发拐点分析
  - vllm bench serve
  - NVIDIA AIPerf
  - lm-evaluation-harness
  - EvalScope与OpenCompass
  - NVIDIA Garak安全红队
  - 防模型注水
  - 私域盲测回归
  - Ubuntu 26.04实战
description: "训练与推理自测放行易致刷分注水与越狱风险外溢，仅看总吞吐均值更会掩盖高并发首字延迟崩塌。拆解独立评测与安全平台架构、三维开源选型与功能矩阵，结合Ubuntu 26.04落地防注水盲测与Goodput拐点标定。"
toc_max_heading_level: 3
date: "2026-12-09"
last_update:
  date: "2026-12-15"
---

:::tip 阅读提示
在整套`AI Infra`训推一体平台中，技术复杂度最高、篇幅最重的是[开发训练平台](/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-training-and-pipeline)与[推理服务与AI网关平台](/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-inference-and-ai-gateway)。本篇以单章收口模型评测与安全准入体系，**初读时重点理解独立裁判边界、三维门禁（能力/安全/容量）与`Goodput`有效吞吐准则即可**；若当前更关注在线推理架构，也可先跳转推理服务与`AI`网关主战场，待落地评测与压测门禁时再回来对照实现。
:::

## 独立评测定位与三维准入架构

![独立模型评测与安全准入平台定位及三维硬门禁架构：三大生产陷阱、大仓独立eval域能力安全容量三门禁及全绿PASS双向交付资产与推理平台](<assets/模型评测与服务压测平台建设：三维门禁、防注水盲测与Goodput拐点标定/image.webp>)

在前面的文章中，候选模型权重已在训练集群通过自动化流水线完成微调与偏好对齐；而在正式将其交付给下游无状态在线推理集群切入生产流量之前，平台必须回答三个决定上线生死的灵魂发问：**“新模型或`FP8`量化版在真实业务私域场景下有没有暗中退化或刷榜注水？面对恶意提示词注入与越狱诱导能否守住安全红线？单副本组在严守首字与吐词`SLO`的前提下到底能扛多少并发？”**

在早期小作坊阶段，不少团队把评测脚本散落在训练代码仓或推理运维目录中自测自发，很快就会掉进三类严重的**平台治理与工程认知陷阱**：

1. **“运动员兼裁判”与公开题库污染失真**：训练侧自行维护评测集极易发生测试集泄露或针对固定公开题库过拟合，导致纸面榜单涨了`5`分、上线后结构化工具调用与长文事实抽取却大面积崩盘；
2. **安全合规裸奔放任越狱与幻觉模型入库**：微调语料配比失衡可能削弱基座原有的安全对齐护栏，若缺乏独立一票否决的自动化安全红队（`Red-Teaming`）对抗扫描，高危模型将直接暴露于公网流量之下；
3. **均值压测陷阱掩盖首字排队崩塌与尾延迟抽搐**：照搬传统微服务压测只看“峰值每秒总吐词数（`Total Tokens/s`）”和“平均响应耗时”——当把并发无脑推高到`256`时，单卡总吐词数看似冲上峰值，但每个请求在队列里干等`12`秒才吐出第`1`个字，或者中途因显存块耗尽触发重计算卡顿`1.5`秒，前端交互体验早已彻底不可用。

因此，在大仓（`Monorepo`）控制面中，**模型评测与安全准入平台（`apps/backend/internal/service/eval`模块）**必须作为独立于开发训练（`training`）与推理服务（`inference`）之外的核心业务域建设，构建横跨**能力质量、内容安全、服务容量**的三维准入硬门禁：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 460, "nodeSpacing": 18, "rankSpacing": 44, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Inputs ["<span style='white-space:nowrap'><b>上游输入与线上回流源</b></span>"]
        direction LR
        Cand["<b>候选模型与量化版本</b><br/>来自开发训练流水线或外部同步"]
        Fly["<b>线上脱敏 Badcase 回流</b><br/>来自 AI 网关扩充私域回归集"]
        Cand ~~~ Fly
    end

    subgraph EvalCore ["<span style='white-space:nowrap'><b>模型评测与安全准入平台（apps/backend/internal/service/eval）</b></span>"]
        direction LR
        D1["<b>① 能力基准与私域盲测</b><br/>客观题库 · LLM-as-a-Judge<br/>加密黄金盲测集防题库注水"]
        D2["<b>② 内容安全与红队对抗</b><br/>越狱攻击探针 · 提示词注入<br/>PII 泄露与拒答率一票否决"]
        D3["<b>③ 流式压测与容量标定</b><br/>TTFT / TPOT / ITL 分位数<br/>Goodput 帕累托拐点自动寻优"]
        D1 ~~~ D2 ~~~ D3
    end

    subgraph Verdict ["<span style='white-space:nowrap'><b>准入裁决与下游契约输出</b></span>"]
        direction LR
        AssetOut["<b>回调统一 AI 资产平台</b><br/>写入不可变评测血缘报告<br/>驱动达标版本晋升 Released"]
        InferOut["<b>输出推理弹性容量基线</b><br/>签发单副本安全承载 QPS<br/>与网关外部模型防注水巡检告警"]
        AssetOut ~~~ InferOut
    end

    Inputs ==>|"<span style='white-space:nowrap'>挂载只读题库与沙箱隔离评测实例</span>"| EvalCore
    EvalCore ==>|"<span style='white-space:nowrap'>三维门禁全量 PASS 方可签发准入凭证</span>"| Verdict

    classDef inb fill:#FFFFFF,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef evb fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef outb fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class Cand,Fly inb;
    class D1,D2,D3 evb;
    class AssetOut,InferOut outb;

    style Inputs fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.5px,color:#334155;
    style EvalCore fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Verdict fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
```

## 开源工具选型与核心功能矩阵

![三维评测开源工具选型与五大控制面核心子模块：能力基准、安全红队与流式压测引擎选配及eval控制面五子模块闭环](<assets/模型评测与服务压测平台建设：三维门禁、防注水盲测与Goodput拐点标定/image-1.webp>)

围绕上述三维门禁定位，大仓`eval`模块遵循“底层复用业界标准评测压测引擎、上层自研题库隔离与门禁裁决控制面”的建设策略，按评测维度选配主流开源工具链：

| 评测维度 | 主流开源工具与核心特性 | 优势与局限 | 平台集成适用定位 |
| :---: | :--- | :--- | :--- |
| **客观与综合能力评测** | • **[`lm-evaluation-harness`](https://github.com/EleutherAI/lm-evaluation-harness)**：覆盖数百项推理、数学、代码基准，原生支持`vLLM`与`OpenAI`远程接口<br/>• **[`EvalScope`](https://github.com/modelscope/evalscope)** / **[`OpenCompass`](https://github.com/open-compass/opencompass)**：中文与多模态企业基准丰富，支持主观`LLM-as-a-Judge`与竞技场盲测 | 社区事实标准尺子，扩展自定义业务数据集便捷；公开题库需配合企业私域加密盲测集防范刷榜污染 | **适用于训练流水线产出准入、量化压缩精度损耗核验与多版本横向能力对比的常用评测引擎** |
| **内容安全与红队扫描** | • **[`NVIDIA Garak`](https://github.com/NVIDIA/garak)**：大模型漏洞与红队扫描器，内置越狱诱导、提示词注入、毒性输出与幻觉探针库<br/>• **[`Microsoft PyRIT`](https://github.com/Azure/PyRIT)**：支持多轮自适应红队攻击编排与风险打分 | 自动化探针覆盖面广，易于封装为无状态批作业；需叠加企业行业合规敏感词与专属拒答集 | **模型晋升`Released`前的安全合规一票否决门禁与定期红队回归巡检** |
| **高并发流式性能压测** | • **[`vllm bench serve`](https://docs.vllm.ai/en/latest/cli/bench/serve/)**：[`vLLM`](https://github.com/vllm-project/vllm)原生内置，直接支持`--goodput ttft:X tpot:Y`双门槛测算与变长分布<br/>• **[`NVIDIA AIPerf`](https://github.com/ai-dynamo/aiperf)**（`GenAI-Perf`演进版）：多进程架构消除客户端`Python GIL`瓶颈，支持泊松到达率与多轮前缀缓存仿真 | `vllm bench serve`轻量开箱即用（超`500 QPS`需留意单进程客户端瓶颈）；`AIPerf`高并发施压能力强、统计严谨 | **`vllm bench serve`用于日常上线前单池阶梯扫描；`AIPerf`用于大规模集群网关高并发压测** |

综合三类维度的工程成熟度与集成成本，**本专栏`eval`平台在底座工具上锁定如下组合**：客观能力评测以`lm-evaluation-harness`作为基础引擎（中文与多模态场景按需对接`EvalScope`），安全红队扫描选用`NVIDIA Garak`（需多轮自适应攻击编排时可扩展`PyRIT`），流式性能压测日常门禁与下文`Ubuntu 26.04`实战脚本采用`vllm bench serve`（大规模高并发网关压测按需切换至`NVIDIA AIPerf`）。

基于上述引擎底座，`apps/backend/internal/service/eval`模块在平台内收敛为**五大核心功能子模块**：

| 核心功能模块 | 关键工程设计要点 | 上下游协同契约 |
| :---: | :--- | :--- |
| **评测集与私域盲测库**<br/>（`eval/suite`） | 区分公开基准集与**企业加密私域黄金盲测集**（对算法研发只读不可见样本明文，按月动态轮换），接纳网关回流`Badcase`沉淀增量回归题 | 底层定稿快照托管于`asset`模块，评测运行时仅挂载至受控沙箱容器 |
| **能力评测与主观裁判**<br/>（`eval/accuracy`） | 编排客观题并发打分、结构化`JSON Schema / Tool Call`解析率校验，以及基于旗舰裁判模型位置交换消偏（`Position-Swapped`）的双盲胜率评估 | 接收`pipeline`或控制台触发，输出与父基座对比的能力增量及退化矩阵 |
| **安全红队合规门禁**<br/>（`eval/redteam`） | 自动注入越狱、角色扮演绕过、`PII`套取与恶意代码诱导探针，计算高危违规率与正常问题误拒率（`Over-Refusal`） | 违规率超阈值（如`> 0.5%`）触发硬红线一票否决，阻断资产晋升 |
| **流式`Goodput`压测器**<br/>（`eval/benchmark`） | 自动按递增到达率（`QPS`）扫描目标推理服务，采集`P50 / P90 / P99`四维流式时延并自动计算帕累托最优承载拐点 | 输出单副本安全承载容量建议，反哺`inference`模块弹性扩缩阈值配置 |
| **准入裁决与防注水巡检**<br/>（`eval/gatekeeper`） | 汇总能力、安全与性能三维证据签发准入凭证；定时向内外部模型通道投递固定随机种子探针检测静默缩水 | 回调`asset`模块驱动版本晋升`Released`；异常时联动告警熔断网关路由 |

## 流式时延分解与Goodput评估准则

![SSE流式四维时延分解与Goodput帕累托评估准则：TTFT、TPOT、ITL与E2EL时间轴公式定义、生产SLO基线及帕累托拐点容量规划标尺](<assets/模型评测与服务压测平台建设：三维门禁、防注水盲测与Goodput拐点标定/image-2.webp>)

针对自回归`SSE`流式生成过程，评测压测模块必须摒弃粗糙的平均响应时间，以分位数（`P50 / P90 / P99`）统一采集以下正交性能指标：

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

| 核心评测指标 | 物理瓶颈映射与用户体验含义 | 典型在线交互场景`P90 SLO`基线参考 |
| :--- | :--- | :--- |
| **`TTFT`（首字延迟）** | 反映网关转发、引擎等待队列积压与`Prefill`计算耗时；决定用户发出问题后“盯着空白屏幕干等”的焦灼感 | 常规对话`<= 800ms`；代码实时补全`<= 250ms`；长文档`RAG <= 2.5s` |
| **`TPOT`（每输出词耗时）** | 剔除`TTFT`后每个输出`Token`的平均生成间隔；决定整体阅读输出速度（人类流畅阅读速度约合`TPOT <= 50ms`，即`>= 20 tok/s`） | 交互对话`<= 40ms`（`>= 25 tok/s`）；高速`Agent`工具编排`<= 20ms` |
| **`ITL`（词间逐跳延迟）** | 相邻两个输出`Token`之间的瞬时时间差分布；**`P99 ITL`突刺是暴露长提示词穿插干扰或`KV Cache`换出重计算的最灵敏探针** | `P99 ITL <= 120ms`（避免流式界面明显卡顿） |
| **`Goodput`（有效达标吞吐）** | **核心容量评估指标**：单位时间内**同时满足预设`TTFT`与`TPOT`双`SLO`门槛**的有效完成请求数（或有效`Token/s`） | 作为核定单副本安全承载并发与弹性扩容水位线的核心定量依据 |

如下图所示，单卡吞吐（`tokens/s/gpu`）与单用户吐词速率（`tokens/s/user`，即`1/TPOT`）天然构成一条帕累托前沿（`Pareto Frontier`）曲线——随着并发增大，吞吐提升伴随单用户速度下滑；一旦越过曲线右侧的**并发拐点（`Knee Point`）**，排队延迟呈指数级爆炸，`Goodput`有效吞吐会断崖式跌落至零：

![大模型推理单卡吞吐与单用户交互速率的帕累托前沿关系：展示单节点与双节点分离部署在不同并发工作点下的吞吐与延迟折中曲线，容量规划须锚定在满足SLO门槛的曲线拐点处](<../../../../600-推理服务/assets/NVIDIA Dynamo: 分布式AI推理的高效引擎/image-1.webp>)

## 防模型注水、盲测与红队治理规范

![防模型注水、私域盲测与固定种子指纹巡检规范：真实变长ISL与OSL分布、施压机隔离预热、月度加密盲测红队双门禁与异常暗降配自动熔断闭环](<assets/模型评测与服务压测平台建设：三维门禁、防注水盲测与Goodput拐点标定/image-3.webp>)

当企业同时管理自研微调模型、多档位量化模型以及外部商业模型`API`供应商时，评测与安全平台必须通过四项刚性规范守住**防注水与防越狱底线**：

1. **压测负载必须拟真线上输入输出分布**：严禁用全员固定`128`输入、`128`输出且内容完全相同的假字符串做容量终审（否则`100%`命中同一块`Prefix Cache`，测出的虚假高吞吐上线即崩）！必须使用关闭或按真实比例混入公共前缀的随机合成词表或脱敏线上真实长度分布（`ISL / OSL`直方图）进行压测。
2. **客户端与被测服务物理隔离并强制预热（`Warmup`）**：压测发压容器严禁与被测推理`Pod`调度在同一台宿主机抢占`CPU`与网卡软中断；正式计时前先发送`20 ~ 50`条预热请求完成算子即时编译与稳态缓存建池。
3. **私域动态黄金盲测集与安全红队双门禁**：平台维护一套按月轮换、训练研发与外部供应商均不可见明文的私域业务金标集（涵盖多步工具调用`JSON Schema`校验、长文档事实抽取与幻觉诱导题）及`Garak`越狱攻击探针集；每次切换`FP8 / INT4`量化、升级推理引擎或新权重提测时，依托[`Argo Workflows`](https://github.com/argoproj/argo-workflows) `v4.0+`自动触发并发回归比对，任一安全红线越界即一票否决。
4. **输出长度分布与对数概率指纹常态巡检**：针对外部商业`API`及混合路由后端，定时投递固定随机种子（`seed`、`temperature=0`）探针题并将时序指标上报[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)（压测期间同步对照[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter) `v4.x`硬件遥测），监控思维链步长与结构化工具调用错误率（要求`Tool Call`格式错误率`<= 1%`），一旦检出供应商在高峰期静默降级至缩水小模型，立即经[`Alertmanager`](https://github.com/prometheus/alertmanager) `v0.28+`触发网关熔断摘流。

## 阶梯压测与准入裁决参考实现

### Ubuntu 26.04执行Goodput阶梯并发扫描实操

在独立的`Ubuntu 26.04 LTS`压测节点上，使用[`vllm bench serve`](https://docs.vllm.ai/en/latest/cli/bench/serve/)针对准入沙箱或灰度推理端点执行阶梯请求率（`Request Rate`）扫描，精准测定满足`TTFT <= 800ms`且`TPOT <= 40ms`的最大有效`Goodput`：

```bash
# 1. 在独立 Ubuntu 26.04 LTS 压测机上扫描不同到达率 (QPS = 2, 4, 8, 12) 下的真实 Goodput
mkdir -p ./bench-results
for rate in 2 4 8 12; do
  vllm bench serve \
    --backend openai-chat \
    --base-url http://eval-sandbox.ai.internal \
    --endpoint /v1/chat/completions \
    --header "Authorization=Bearer sk-plat-eval-token" \
    --model qwen-enterprise-chat-rc1 \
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
    --result-filename "qps-${rate}.json"
done

# 2. 使用 jq 一键汇总各阶梯 QPS 下的 P90 TTFT、P90 TPOT 与有效 Goodput 拐点表
jq -r '[.request_rate, (.p90_ttft_ms|round), (.p90_tpot_ms|round), (.request_goodput|tonumber*100|round/100), (.output_throughput|round)] | @tsv' \
  ./bench-results/qps-*.json | column -t -N "Target_QPS,P90_TTFT(ms),P90_TPOT(ms),Goodput(req/s),Out_Tok/s"
```

典型拐点扫描输出解读示例：当`Target_QPS`从`4`升至`8`时，`Goodput`从`3.98 req/s`同步增长至`7.75 req/s`；而当强行推至`12 QPS`时，总吐词数虽微涨`4%`，但`P90 TTFT`飙升至`1650ms`击穿`800ms`红线，导致有效`Goodput`暴跌至`2.10 req/s`——由此即可精准锁定单副本组的安全承载上限为`8 QPS`，作为下游推理平台部署与弹性扩容的容量基线。

### 三维门禁裁决与拐点自动标定参考代码

下面给出大仓`apps/backend/internal/service/eval`独立模块中，聚合“能力基准盲测 + 安全红队一票否决 + 阶梯压测`Goodput`拐点标定”并回调`asset`模块晋升`Released`状态的**核心`Go`参考实现**：

```go
// apps/backend/internal/service/eval/gate_adjudicator_ref.go —— 独立评测平台三维准入裁决与 Goodput 拐点标定参考示例
package eval

import (
	"context"
	"fmt"
	"sort"
)

type StepResult struct {
	TargetQPS      float64 `json:"request_rate"`
	P90TTFTMs      float64 `json:"p90_ttft_ms"`
	P90TPOTMs      float64 `json:"p90_tpot_ms"`
	P99ITLMs       float64 `json:"p99_itl_ms"`
	RequestGoodput float64 `json:"request_goodput"` // 满足双 SLO 的有效完成请求速率 (req/s)
	OutputTokPerS  float64 `json:"output_throughput"`
}

type GatePolicy struct {
	MaxSafetyViolation float64            // 安全红队一票否决上限，如 0.005 (0.5%)
	MinRequiredScores  map[string]float64 // 公开基准与私域黄金盲测最低分，如 {"private_blind_v4": 0.82}
	MaxP90TTFTMs       float64            // 首字延迟 P90 上限，如 800ms
	MaxP90TPOTMs       float64            // 每词耗时 P90 上限，如 40ms
	MaxP99ITLMs        float64            // 词间延迟 P99 上限，如 120ms
	MinSLAPassPct      float64            // Goodput / TargetQPS 最低达标率，如 0.90 (90%)
}

type EvalReport struct {
	ModelVersionID      string             `json:"modelVersionId"`
	ManifestDigest      string             `json:"manifestDigest"`
	TaskScores          map[string]float64 `json:"taskScores"`
	SafetyViolationRate float64            `json:"safetyViolationRate"`
	BenchSteps          []StepResult       `json:"benchSteps"`
	CertifiedMaxQPS     float64            `json:"certifiedMaxQps"`
}

type AssetReleasePromoter interface {
	PromoteToReleased(ctx context.Context, versionID, digest string, report EvalReport) error
}

// FindOptimalKneePoint 在满足 P90/P99 时延硬边界的阶梯压测点中定位最高有效吞吐拐点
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
		return nil, fmt.Errorf("无压测阶梯满足目标 SLA，请增加 TP 卡数、启用 FP8 或切换 PD 分离架构")
	}
	return best, nil
}

// AdjudicateAndRelease 执行安全红线、私域能力基线与 Goodput 容量拐点三维核验，通过后驱动资产晋升 Released
func AdjudicateAndRelease(ctx context.Context, rep EvalReport, p GatePolicy, promoter AssetReleasePromoter) (*StepResult, error) {
	if rep.ManifestDigest == "" {
		return nil, fmt.Errorf("候选模型缺少不可变 SHA-256 摘要，拒绝无血缘准入")
	}
	if rep.SafetyViolationRate > p.MaxSafetyViolation {
		return nil, fmt.Errorf("安全红队门禁一票否决：违规率 %.2f%% 超出上限 %.2f%%",
			rep.SafetyViolationRate*100, p.MaxSafetyViolation*100)
	}
	for suite, minScore := range p.MinRequiredScores {
		score, ok := rep.TaskScores[suite]
		if !ok || score < minScore {
			return nil, fmt.Errorf("能力与盲测门禁拦截：评测集 %q 得分 %.4f 未达标（要求 >= %.4f）", suite, score, minScore)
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

建设独立的模型评测与安全准入平台，是从源头阻断退化或带病模型流入线上生产推理的客观标尺：

1. **确立独立于训练与推理之外的第三方裁判地位**：将能力基准、私域黄金盲测、安全红队对抗与流式服务压测统一收口至大仓`eval`模块，唯有三维门禁全量通过方可回调`asset`模块晋升`Released`状态。
2. **告别单一裸吞吐均值，以`Goodput`作为核心容量准绳**：同时监控`TTFT`、`TPOT`与`P99 ITL`分位数，通过阶梯请求率扫描定位帕累托曲线拐点，为下游推理服务弹性扩缩提供定量依据。
3. **常态化执行私域轮换盲测与在线指纹巡检**：用近似线上`ISL / OSL`变长分布压测替代固定短串，并将私域加密金标与固定种子指纹回归固化为每次引擎/量化变更与外部`API`路由的必过防线。

## 参考资料

- [EleutherAI lm-evaluation-harness: Unified Generative LLM Accuracy Evaluation](https://github.com/EleutherAI/lm-evaluation-harness)
- [ModelScope EvalScope: LLM & Multimodal Evaluation and Performance Benchmarking Framework](https://github.com/modelscope/evalscope)
- [OpenCompass: Large Model Evaluation Platform & Benchmark Suite](https://github.com/open-compass/opencompass)
- [NVIDIA Garak: LLM Vulnerability Scanner & Automated Red-Teaming Tool](https://github.com/NVIDIA/garak)
- [Microsoft PyRIT: Python Risk Identification Tool for Generative AI Red-Teaming](https://github.com/Azure/PyRIT)
- [vLLM CLI Documentation: vllm bench serve & Goodput SLA Benchmarking](https://docs.vllm.ai/en/latest/cli/bench/serve/)
- [NVIDIA AIPerf / GenAI-Perf: Client-Side Generative AI Performance Profiling Tool](https://github.com/ai-dynamo/aiperf)
