---
title: "71 | AI网关合规护栏与数据飞轮：双向PII脱敏、流式拦截与Badcase回流"
url: "https://johng.cn/ai/infra/ai-gateway-pii-guardrails-streaming-moderation-and-badcase-flywheel"
markdown_url: "https://johng.cn/ai/infra/ai-gateway-pii-guardrails-streaming-moderation-and-badcase-flywheel.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-21"
updated: "2026-11-23"
description: "内部隐私外发公有云、流式输出突发违规与线上错题无人沉淀，是AI网关从能用迈向合规演进的三道深水关卡。围绕按需选装的合规增强与运营模块，详解入向分层识别可逆占位脱敏、出向重叠滑窗拦截及脱敏Badcase互斥双飞轮回流实践。"
keywords: ["千卡集群实战", "AI网关合规护栏", "PII隐私脱敏", "可逆占位符替换", "跨Chunk流式还原", "滑动窗口审查", "流式违规截断", "Presidio", "LLM Guard", "Llama Guard", "NeMo Guardrails", "OpenTelemetry GenAI", "Badcase飞轮回流", "Argilla专家精修", "私域回归盲测", "互斥分流去污"]
---

# 71 | AI网关合规护栏与数据飞轮：双向PII脱敏、流式拦截与Badcase回流

## 护栏与飞轮定位及核心概念

![AI网关合规护栏与数据飞轮旁路解耦架构及三大核心概念：Envoy ExtProc按租户旁路挂载、与混合模型语义路由单次扫描去重、OpenTelemetry异步采样互斥反哺Argilla精修与独立评测平台，及广义PII边界、双向护栏与Badcase飞轮机制](https://johng.cn/assets/images/image-7aae5b0bc6897cf1744f19ec7adf9518.webp)

完成南北向流式鉴权、两阶段`Token`配额对账以及双层智能路由建设后，企业`AI`网关作为所有生成式流量进出的唯一咽喉，还常需按业务阶段叠加两项高价值增强能力：**一道向内守住数据隐私与内容合规底线（`guardrails`模块），一道向外把线上真实错题沉淀为下一代模型的进化燃料（`flywheel`模块）**。如果把这两项职责散落给数十个业务应用各自实现，不仅必然出现校验盲区与日志明文外泄，也难以统一沉淀全公司的真实交互反馈。

在整体推理与网关架构中，这两类模块以**旁路解耦方式**挂载在网关数据面之上，并与前文组件形成清晰协作：
- **与流式代理主链路解耦**：基础鉴权与两阶段`Token`计费运行在网关主转发路径上，而语义级`PII`识别与内容安全审查通过[`Envoy ExtProc`](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/ext_proc_filter)或旁路服务按租户策略按需开启，避免拖累无需外发审查的纯内网低敏流量；
- **与[混合模型语义路由](https://johng.cn/ai/infra/hybrid-model-semantic-routing-envoy-extproc-practice)协同去重**：入口网关完成一次入向`PII`与机密扫描后，直接注入可信内部安全标签透传给下游语义路由，避免两层组件重复扫描同一份长提示词；
- **与上游数据及评测平台闭合飞轮**：异步脱敏后的高价值困难样本，按确定性哈希互斥投递至[AI数据处理平台](https://johng.cn/ai/infra/ai-data-processing-platform-architecture-and-recipe-governance)与[独立评测平台](https://johng.cn/ai/infra/model-business-evaluation-blind-testing-llm-judge-and-red-teaming)。

在拆解工程细节前，先厘清本篇贯穿始终的三个核心概念：

- **`PII`（`Personally Identifiable Information`，个人可识别敏感信息）**：在企业大模型网关语境中，不仅涵盖手机号、身份证号、银行卡号、邮箱与住址等个人隐私，还延伸覆盖云账号`AK/SK`密钥、私钥证书、内网`IP`以及未公开的内部核心源码；
- **为什么强调“双向”合规护栏**：包含两层含义——在**审查方向**上，既检测进入模型前的入向提示词（`Inbound Prompt`），也实时审查模型流式吐出的出向词流（`Outbound Stream`）；在**脱敏机制**上，针对业务中必须携带客户信息的合法对话，支持**入向替换为临时占位符、出向流式精准还原**的双向闭环，做到外部模型看不见真实隐私、内部业务方使用零感知；
- **什么是`Badcase`飞轮回流**：线上每日流量中绝大多数问答都是常规正常的，真正稀缺的是那`1% ~ 5%`模型答偏、产生幻觉、格式崩坏或触发拦截的困难样本（`Badcase`）。网关把这些真实难例异步不可逆脱敏后反哺上游数据精修与独立盲测体系，形成“线上暴露短板 → 精修微调与回归验证 → 模型越用越好”的正向飞轮。

## 双向PII脱敏与流式合规拦截

### 入向PII分层识别与可逆占位脱敏

![入向PII两级递进识别、三档敏感风险处置与跨Chunk零感还原：高精正则叠加GB 11643校验码、Luhn模10与香农熵前置过滤，Envoy ExtProc旁路挂载Presidio与LLM Guard语义识别兜底，以及请求级内存字典双向占位与SSE跨Chunk前缀边界暂存还原机制](https://johng.cn/assets/images/image-1-772a6135cc8ab2609ee52ce13e0a8f9c.webp)

很多团队起步时会直接写几条正则表达式去拦截`18`位或`16 ~ 19`位连续数字，上线后立刻陷入海量误报——业务系统里的订单号、物流单号、`Trace ID`动辄被误杀为身份证或银行卡。为此，入向防护模块（`guardrails`）采用**“确定性规则校验前置 + 轻量语义识别兜底”**的两级递进检测流水线：

1. **第一级：高精正则 + 校验和与信息熵判定（微秒级，零模型开销）**：正则先圈出候选片段，随即叠加确定性数学校验压低误报——例如中国大陆`18`位身份证号必须通过`GB 11643`（`ISO 7064 MOD 11-2`）末位校验码核验，银行卡号必须通过`Luhn`模`10`算法校验，云厂商`AK/SK`与私钥则结合特定前缀（如`AKIA`、`sk-`、`BEGIN PRIVATE KEY`）与**香农熵（`Shannon Entropy`）**随机度阈值筛掉普通测试占位串；
2. **第二级：轻量实体识别（`NER`）与源码指纹扫描（毫秒级，按需触发）**：姓名、内部项目代号、非规范收货地址等无固定格式的隐私无法仅靠正则检出，可借助[`Presidio`](https://github.com/data-privacy-stack/presidio)或[`LLM Guard`](https://github.com/protectai/llm-guard)等开源识别器挂载在`Envoy ExtProc`旁路中完成语义级实体识别，并结合内部代码包路径、专有头文件特征识别未公开源码。

在实际转发策略上，若请求经路由锁定在企业内网自建私有推理池且明确不落盘原文，网关可仅做轻量审计打标；一旦路由策略允许在极端高峰期**溢出至外部商业公有云`API`**，或准备将对话**归档写入日志库**，则必须按敏感级别执行三档分级处置：

| 敏感数据风险等级 | 典型识别对象 | 网关处置动作 | 设计原因与业务影响 |
| :--- | :--- | :--- | :--- |
| **极高危机密**<br/>（严禁出域） | 生产`AK/SK`密钥、私钥证书、核心专有源码片段 | **直接`HTTP 400`阻断**，或联动路由强制锁死在内网自建推理池 | 即使掩码部分符号，上下文仍可能暴露逻辑机密，必须守住“绝不外发公有云”红线 |
| **业务必需`PII`**<br/>（需参与对话） | 客服工单中的客户姓名、手机号、邮箱、合同金额 | **可逆双向占位符替换**（入向脱敏，出向还原） | 业务确实需要模型代拟含客户信息的回复；直接`400`会让业务不可用，永久抹成`***`又让结果无法直接发送 |
| **低敏业务标识**<br/>（防落盘泄露） | 普通内部工号、测试环境非敏感编号 | **在线主链路放行 + 归档异步不可逆掩码** | 不增加在线转发延迟，仅在审计日志落盘或样本回流前抹除原始值 |

为了更直观地理解**可逆双向占位符替换（`Reversible Pseudonymization`）**的工作原理，我们跟踪一条真实客服请求的完整往返过程：

1. **原始业务请求**：客服系统向网关发送——`“请帮我给张三（手机 13800138000）起草一条账单提醒短信，并抄送联系人李四（13911112222）。”`
2. **入向扫描并建请求级内存字典**：网关识别出两组姓名与手机号，在**仅存活于本次请求内存（`Request Context`）的临时映射表**中建立编号对照（请求结束即刻销毁，绝不写入数据库或磁盘）：
   - `<PII_NAME_1>` ↔ `张三`、`<PII_PHONE_1>` ↔ `13800138000`；
   - `<PII_NAME_2>` ↔ `李四`、`<PII_PHONE_2>` ↔ `13911112222`。
3. **脱敏改写后发往上游模型**：外部模型实际收到的文本变为——`“请帮我给<PII_NAME_1>（手机 <PII_PHONE_1>）起草一条账单提醒短信，并抄送联系人<PII_NAME_2>（<PII_PHONE_2>）。”`外部厂商全程接触不到任何真实手机号与姓名；同时相比把所有手机号统一抹成`[PHONE]`，**带独立序号的占位符**（`_1`与`_2`）完整保留了“张三对应号码`1`、李四对应号码`2`”的语义指代，模型不会张冠李戴。
4. **出向流式还原与“跨`Chunk`拆断”避坑**：模型流式生成`“尊敬的<PII_NAME_1>您好，您尾号对应的<PII_PHONE_1>账单……”`时，网关逐帧将占位符还原为`张三`与`13800138000`返还给合法调用方。工程落地中有一个极易踩中的暗坑：大模型按子词（`Subword Token`）切分`SSE`数据块时，很可能把一个占位符拦腰拆进两帧——例如第`12`帧吐出`"<PII_PH"`，第`13`帧才吐出`"ONE_1>"`。如果网关对每一帧机械做字符串替换，就会匹配失败，把原始占位符直接暴露给终端用户。正确做法是在出向代理中维护一个极小的**前缀边界暂存缓冲区**：普通文本零延迟直接`Flush`；仅当扫到可能作为占位符起始符的`<`时，短暂挂起最多十余字节等待闭合`>`，完整命中本次请求映射表即刻刷出还原明文，一旦后续字符偏离`<PII_`格式（例如普通`HTML`标签或比较符号`a < b`）则立即原样放行，兼顾流式手感与零漏还原。

### 出向流式滑动窗口合规审查与截断

![出向流式重叠滑动窗口审查、两类拦截模式权衡与超时分级退化：W=128、S=64、O=64重叠滑窗串联DFA规则过滤与Llama Guard及NeMo Guardrails模型检测，旁路异步与微缓冲零闪现权衡，以及Context Cancel显存止损、OpenAI标准content_filter尾帧与Fail-Closed分级退化](https://johng.cn/assets/images/image-2-721e3fb3b0a160e5aaa9c3119f51b045.webp)

即便入向提示词表面完全无害，攻击者仍可能借助多轮诱导越狱让模型输出涉政暴恐或高危指引，模型也可能因训练记忆或`RAG`召回而在回答中意外带出内部文档里的手机号与密钥。因此，出向词流同样需要合规护栏把关——但在`SSE`流式场景下，出向审查天然面临三类两难困局：

- **等全篇生成完再整包审查**：准确率最高，但用户必须盯着空白屏幕干等`10 ~ 20`秒，`SSE`流式体验与首字延迟（`TTFT`）彻底报废；
- **每吐一个`Token`审一次**：单个汉字或子词片段毫无完整语义，安全分类器无从判断，且一条`500 Token`的回复触发`500`次远程审查调用，延迟与算力开销瞬间失控；
- **固定分段无重叠审查**：若每攒满`64`字符切一刀独立送审，恰好跨越第`62 ~ 68`字符切分线的违规短语或泄露号码会被拦腰截断，两段各自看都无害，拼接起来却已触碰红线。

破局的核心机制是**带重叠区的滑动窗口（`Sliding Window with Overlap`）**：网关在逐帧转发词流的同时，在内存中维护一个定长滑动文本窗——例如设定**窗口总宽`W = 128`字符、前进步长`S = 64`字符、上下文重叠区`O = 64`字符**（同时支持遇到句号`。`、问号`？`或换行符`\n`等自然句界时提前触发）。每新增`64`字符或凑满一句，网关就将**“前一段末尾保留的`64`字符重叠上下文 + 本次新增的`64`字符”**合并送往合规审查服务：前级先跑微秒级`DFA`敏感词与出向`PII`兜底扫描，后级按需调用轻量安全护栏模型（如基于[`Llama Guard`](https://github.com/meta-llama/PurpleLlama)或[`NeMo Guardrails`](https://github.com/NVIDIA-NeMo/Guardrails)构建的合规检测服务）。这样任何横跨切分边界的违规表达都会完整落在重叠窗口中无所遁形，同时将审查调用频次比逐`Token`降低数十倍。

在具体落地时，读者常会追问：“既然是旁路异步审查，查出违规时前半句不已经吐到用户屏幕上了吗？”这正是企业需要按业务风险等级在**旁路异步审查**与**微缓冲先行审查**之间做出权衡的原因：

| 对比维度 | 旁路异步审查（`Async Sidecar`） | 微缓冲先行审查（`Micro-Buffered Lookahead`） |
| :--- | :--- | :--- |
| **流式延迟开销** | **零额外延迟**（`Token`直接`Flush`至前端，旁路并行送审） | **增加约`150 ~ 300ms`**（先暂存`1`个短句/小窗口，过审后再放行） |
| **命中违规时表现** | 前端可能短暂闪现半截词流，随后收到合规截断信号由前端覆写整条回答 | **真正“零闪现”拦截**，违规片段从未离开网关出口 |
| **上游算力止损** | 均立即触发上游`Context Cancel`毫秒级掐断生成，回收`GPU KV Cache` | 同左 |
| **典型适用场景** | 内部办公助手、研发代码辅助等对`TTFT`极度敏感的内部应用 | 面向公众的`C`端问答、金融/政务客服等对违规外显零容忍的强合规场景 |

一旦确认命中高危红线，网关不仅会毫秒级取消上游推理连接阻止显卡继续空烧，还会按`OpenAI`流式协议规范向客户端推送带`"finish_reason": "content_filter"`的终止`SSE`事件帧（并可附带统一合规拒答文案或前端撤回标记），让前端优雅替换为合规提示，而不是直接粗暴断开`TCP`诱发客户端报错重试。此外，网关必须为外部审查服务配置严格超时（如`200ms`）与分级故障退化策略：面向公众`C`端或外发公有云通道应配置**`Fail-Closed`**（审查服务超时或故障时宁可拒答也不裸奔放行），内网低敏办公接口则可配置**`Fail-Open`**并触发告警审计，避免护栏组件抖动反过来拖垮主推理入口。

下面通过端到端交互时序图，串联一条携带敏感隐私的流式请求如何走完**入向分级脱敏 → 外部模型安全推理 → 出向滑动窗口审查与跨`Chunk`还原/截断**的完整闭环：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorderColor": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "labelBoxBkgColor": "#E2E8F0", "labelBoxBorderColor": "#64748B", "labelTextColor": "#0F172A", "loopTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 26, "width": 148, "height": 54, "messageMargin": 34, "boxMargin": 14, "noteMargin": 12, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant App as 业务调用方<br/>客服/应用前端
    participant GW as AI 网关护栏层<br/>内存临时映射 + 缓冲
    participant Guard as 合规审查引擎<br/>Presidio / 安全模型
    participant LLM as 上游模型池<br/>内网池或外部公有云

    App->>GW: 发送请求（含张三、13800138000 等敏感实体）
    GW->>Guard: 入向两级扫描（正则校验和 + 轻量 NER）

    alt 命中极高危机密（如生产 AK/SK 或核心源码）
        Guard-->>GW: 判定严禁出域
        GW-->>App: 返回 HTTP 400 阻断（或强制锁定内网私有池）
    else 命中业务必需 PII（允许可逆脱敏）
        Guard-->>GW: 返回实体位置与类型
        GW->>GW: 写入请求级内存字典（不落盘）<br/>替换为 <PII_NAME_1> / <PII_PHONE_1>
        GW->>LLM: 转发脱敏文本（外部模型全程零明文接触）
        loop 流式接收 SSE 词流与带重叠区滑动窗口送审
            LLM-->>GW: 吐出含 <PII_NAME_1> 的 SSE 分块
            GW->>Guard: 拼接重叠区（O=64）+ 新增词流（S=64）送审
            alt 窗口审查通过
                Guard-->>GW: 合规放行
                GW-->>App: 跨 Chunk 暂存匹配还原明文，零感透传给调用方
            else 命中越狱红线或违规输出
                Guard-->>GW: 触发高危违规拦截
                GW-xLLM: 毫秒级 Context Cancel 掐断推理释放显存
                GW-->>App: 推送 content_filter 合规拒答尾帧并闭合流
            end
        end
        GW->>GW: 请求结束，立即销毁请求级内存映射字典
    end
```

## 线上脱敏Badcase双飞轮回流

![指标正文彻底解耦、异步不可逆PII擦除与Badcase确定性哈希互斥双飞轮回流：OpenTelemetry GenAI零正文埋点与授权租户短TTL暂存，四类高价值触发信号并行捕获，Presidio深度不可逆脱敏与零残留门禁，以及80%反哺Argilla专家精修与20%进入私域盲测池的防泄题隔离闭环](https://johng.cn/assets/images/image-3-c37d5f87f94036225eb43c2c006ce991.webp)

### 指标正文解耦与四类触发信号捕获

线上模型不是部署完就一劳永逸的——用户真实提问分布会随业务演进不断漂移。然而网关每天可能承接数百万条对话，其中`95%`以上都是常规正常问答；如果默认把所有明文对话全量落盘，不仅存储成本高昂、违背“数据最小化”合规原则，还会把真正暴露模型短板的`1% ~ 5%`失败样本淹没在海量噪声日志里。因此，网关的`flywheel`模块坚持**“观测指标全量结构化、原始正文默认不落盘、授权异常样本异步脱敏捞取”**三步走设计：

1. **全量结构化可观测埋点（零正文）**：每次请求均按[`OpenTelemetry GenAI`](https://github.com/open-telemetry/semantic-conventions-genai)标准语义输出轻量指标与追踪属性（包括`gen_ai.request.model`、`gen_ai.usage.input_tokens`、`gen_ai.usage.output_tokens`、`gen_ai.response.finish_reasons`，以及租户、`TTFT / TPOT`、前缀缓存命中率与护栏动作标签；底层跨组件集群监控与全链路追踪详见后续集群监控与追踪专章），**严禁把用户输入或模型输出原文塞进监控指标标签或常规追踪跨度**。
2. **授权租户短`TTL`旁路暂存（零阻塞）**：仅对在虚拟密钥中显式开启回流授权（`flywheel_opt_in = true`）的工作空间，网关在主链路`SSE`结束后异步将本次完整交互以`request_id`为键写入隔离的短`TTL`暂存缓冲（例如保留`5 ~ 15`分钟），完全旁路于在线主链路，不增加用户半毫秒延迟。窗口期内若未收到任何异常反馈信号，暂存原文到期自动蒸发销毁，实现**“正常对话不留痕，困难样本精准捞”**。
3. **精准捕获四类高价值`Badcase`触发信号**：当短`TTL`窗口内命中以下任一信号时，网关才将该`request_id`投递至异步回流队列：

    | 触发信号类型 | 网关如何感知捕获 | 典型线上场景示例 | 对模型迭代的核心价值 |
    | :--- | :--- | :--- | :--- |
    | **显式负反馈**<br/>（用户点踩） | 前端点击`Thumbs-Down`后调用`POST /v1/feedback`，携`request_id`与原因标签回传网关 | 用户反馈回答出现事实幻觉、遗漏关键前提或答非所问 | 最直接的人类负向偏好信号，适合直接构造`DPO`负样本（`Rejected`） |
    | **隐式行为重试**<br/>（`30`秒内连改） | 按`session_id`在时间窗内识别短时重发、点“停止生成”后立刻追问或高相似度改写`Prompt` | 用户未点踩，但`15`秒内追问“不对，请按表格列出不要写大段散文” | 捕获“沉默的大多数”隐式不满，精准暴露指令遵循与格式控制短板 |
    | **结构化契约失效**<br/>（`JSON / Tool Call`） | 请求启用`response_format`或工具调用，但输出解析报错、缺必填字段或下游上报`tool_error` | `Agent`查单时吐出残缺`JSON`，或编造工具定义中不存在的参数名 | 直击`Agent`与自动化工作流最高频痛点，定向微调修复收益极高 |
    | **安全护栏触发**<br/>（拦截与降级） | 入向越狱探测或出向滑动窗口命中红线并下发`content_filter`截断 | 试图绕过护栏的新型诱导话术，或正常医疗/历史科普被护栏误杀 | 既补充安全红队对抗样本，也用于分析误拒率（`FRR`）校准护栏阈值 |

同时，采集入口必须守住两道工程护栏：一是**高敏租户零采集隔离**，金融核心、法务机密等强合规工作空间在密钥层面硬关闭回流（`flywheel_opt_in = false`），网关连短`TTL`暂存都不写；二是**故障洪峰去重限流**，若因上游某推理池故障在几分钟内爆发上万条相同报错，采集器按错误指纹与语义哈希做去重限流（如同类模式每小时封顶抽样），防止单次抖动冲垮标注队列。

### 异步不可逆脱敏与互斥双路投递

在样本流出网关域前，必须经过**异步不可逆`PII`脱敏**——这里需要特别区分它与前文“入向可逆占位符”的本质差异：

- **在线转发态（可逆）**：只是为了瞒着外部模型，最终还要把真实明文还原给发起请求的合法用户，因此内存短暂持有映射表；
- **飞轮回流态（严格不可逆）**：这批样本随后会被专家人工阅览、长期归档进数据集甚至参与下一轮模型微调——**一旦真实手机号、身份证号或商业机密被微调进模型权重，就再也无法彻底擦除**。因此，独立异步`Worker`消费到`Badcase`事件后，先剥离所有认证`Header`、用户账号与客户端`IP`，再执行深度不可逆`PII`清洗（确定性正则校验和 + [`Presidio`](https://github.com/data-privacy-stack/presidio)语义识别，统一替换为不可还原的泛化标签如`[REDACTED_PHONE]`或格式保留伪造值，并**永久丢弃原始映射关系**），通过零高危残留复检后才允许流出网关域。

最后，脱敏完成的线上难例并不会一股脑全部倒进训练集，而是按**问题语义指纹或会话哈希执行确定性互斥分流**，同步驱动两条上游飞轮：

- **飞轮一路（如`80%`）→ [AI数据处理平台](https://johng.cn/ai/infra/ai-data-processing-platform-architecture-and-recipe-governance)的[`Argilla`](https://github.com/argilla-io/argilla)专家精修队列**：业务专家在精修台中修正模型错答并写出标准金答（`Chosen`），与线上原本的错答（`Rejected`）自然配对构成高质量`(Prompt, Chosen, Rejected)`偏好对比对，经数据平台清洗打包后转化为下一轮`SFT`（监督微调）或`DPO`（偏好对齐）增量训练语料——**把线上踩过的坑沉淀为下一代模型的“错题本”**；
- **飞轮二路（如`20%`）→ [独立评测平台](https://johng.cn/ai/infra/model-business-evaluation-blind-testing-llm-judge-and-red-teaming)的私域回归盲测候选池**：由独立评测组审核并补全评分细则后，按月度动态轮换机制纳入加密的`Blind-Protected`私域黄金盲测集（训练团队不可见样本明文）。下一版模型上线前必须通过这批真实历史难题的回归考核，证明**“不仅学会了新本领，也绝不会重犯上个月线上的老毛病”**。

之所以强调两条路必须**按哈希互斥分流（严禁同一条样本双写进两边）**，是为了从源头杜绝数据泄露：如果把同一条`Badcase`既送进`Argilla`给模型微调背答案，又塞进私域盲测集当上线考题，就相当于提前泄题导致盲测彻底失真。网关侧的互斥分流再叠加评测平台入库前的`13-gram`与向量相似度去污门禁，共同守住了“训评开环隔离”的架构铁律。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 24, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Online ["<span style='white-space:nowrap'><b>第一层：在线主链路（零阻塞 · 指标与正文彻底解耦）</b></span>"]
        direction LR
        Traffic["<b>线上 SSE 请求与响应</b><br/>校验租户 flywheel_opt_in"]
        OTel["<b>OpenTelemetry GenAI</b><br/>全量上报指标与元数据（零原文）"]
        Staging["<b>短 TTL 暂存缓冲（5~15min）</b><br/>仅授权租户写入 · 正常到期自动销毁"]
        Traffic --> OTel
        Traffic -.->|"异步旁路"| Staging
    end

    subgraph Sieve ["<span style='white-space:nowrap'><b>第二层：高价值 Badcase 筛子与异步不可逆脱敏清洗</b></span>"]
        direction LR
        Signals["<b>四类 Badcase 触发信号</b><br/>① 前端点踩 ② 30s 连改重试<br/>③ JSON/Tool 失败 ④ 护栏拦截"] --> Worker["<b>异步脱敏 Worker（去重限流）</b><br/>剥离 Header + 深度不可逆 PII 擦除<br/>永久丢弃映射 · 零残留复检"]
    end

    subgraph Split ["<span style='white-space:nowrap'><b>第三层：按会话/问题指纹确定性哈希互斥分流（严禁同源双写污染盲测）</b></span>"]
        direction LR
        Train["<b>飞轮一路（约 80%）→ AI 数据处理平台</b><br/>Argilla 专家精修金答（Chosen）<br/>与原错答配对 → 下一版 SFT / DPO 语料"]
        Eval["<b>飞轮二路（约 20%）→ 独立评测平台</b><br/>审核入库 Blind-Protected 加密盲测集<br/>叠加 13-gram 去污 → 上线前回归把关"]
        Train ~~~ Eval
    end

    Online ==>|"<span style='white-space:nowrap'>命中异常信号按 request_id 从短 TTL 缓冲精准捞取</span>"| Sieve
    Sieve ==>|"<span style='white-space:nowrap'>不可逆脱敏复检合格后按哈希互斥投递</span>"| Split

    classDef online fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    classDef otel fill:#FFFFFF,stroke:#64748B,stroke-width:1.2px,color:#0F172A;
    classDef sieve fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#92400E;
    classDef train fill:#F0FDFA,stroke:#0D9488,stroke-width:1.6px,color:#115E59;
    classDef eval fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.6px,color:#5B21B6;
    class Traffic,Staging online;
    class OTel otel;
    class Signals,Worker sieve;
    class Train train;
    class Eval eval;

    style Online fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.2px,color:#334155;
    style Sieve fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.2px,color:#92400E;
    style Split fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.2px,color:#334155;
```

## 核心参考代码：跨Chunk还原与互斥分流

下面给出大仓`apps/backend/internal/service/aigateway/guardrails_flywheel_ref.go`的**核心`Go`参考实现**，涵盖两段最容易踩坑的关键工程机制：**① 出向流式`SSE`中跨`Chunk`拆断的占位符边界暂存与零感还原状态机；② `Badcase`授权校验、零高危`PII`残留门禁与按问题指纹哈希互斥分流路由**。

```go
// apps/backend/internal/service/aigateway/guardrails_flywheel_ref.go
// 流式跨 Chunk 可逆占位符还原状态机 & 脱敏 Badcase 确定性哈希互斥分流参考示例
package aigateway

import (
	"crypto/sha256"
	"encoding/binary"
	"strings"
)

const (
	placeholderPrefix    = "<PII_"
	maxPlaceholderLength = 24 // 形如 <PII_PHONE_12> 的最大合法字节长度
)

// StreamPlaceholderReverser 仅在单次请求内存中存活，解决 SSE 分块拆断占位符的漏还原问题
type StreamPlaceholderReverser struct {
	mapping map[string]string // 请求级临时字典，例如 "<PII_PHONE_1>": "13800138000"
	pending strings.Builder
}

func NewStreamPlaceholderReverser(reqMapping map[string]string) *StreamPlaceholderReverser {
	return &StreamPlaceholderReverser{mapping: reqMapping}
}

// Feed 处理单个 SSE 文本增量块：普通字符零缓冲直出，遇 "<" 暂存匹配占位符或快速回退刷出
func (r *StreamPlaceholderReverser) Feed(chunk string) string {
	if len(r.mapping) == 0 || chunk == "" {
		return chunk
	}
	var out strings.Builder
	out.Grow(len(chunk))

	for i := 0; i < len(chunk); i++ {
		ch := chunk[i]
		if r.pending.Len() == 0 {
			if ch == '<' {
				r.pending.WriteByte(ch)
			} else {
				out.WriteByte(ch)
			}
			continue
		}

		// 若缓冲区中再次遇到 '<'，说明前一段并非闭合占位符，先原样刷出再重新挂起
		if ch == '<' {
			out.WriteString(r.pending.String())
			r.pending.Reset()
			r.pending.WriteByte(ch)
			continue
		}

		r.pending.WriteByte(ch)
		cur := r.pending.String()

		// 快速失败：前 5 字节只要偏离 "<PII_" 前缀（如 "a < b" 或 "<div>"），立即原样放行不阻塞流
		if len(cur) <= len(placeholderPrefix) && !strings.HasPrefix(placeholderPrefix, cur) {
			out.WriteString(cur)
			r.pending.Reset()
			continue
		}

		if ch == '>' {
			if raw, ok := r.mapping[cur]; ok {
				out.WriteString(raw)
			} else {
				out.WriteString(cur)
			}
			r.pending.Reset()
			continue
		}

		if len(cur) >= maxPlaceholderLength {
			out.WriteString(cur)
			r.pending.Reset()
		}
	}
	return out.String()
}

// Flush 在 SSE 流结束时吐出残留前缀，并清空内存字典防止隐私滞留
func (r *StreamPlaceholderReverser) Flush() string {
	rem := r.pending.String()
	r.pending.Reset()
	clear(r.mapping)
	return rem
}

type BadcaseEvent struct {
	WorkspaceID          string
	FlywheelOptIn        bool   // 租户级飞轮回流授权开关（高敏租户强制为 false）
	PromptFingerprint    string // 经标准化去噪后的问题/会话指纹
	HighRiskPIIRemaining int    // 不可逆深度清洗后的二次复检高危 PII 残留数
}

type FlywheelDestination string

const (
	DestDropOptOut        FlywheelDestination = "drop_tenant_opt_out"
	DestDropPIIResidual   FlywheelDestination = "drop_pii_residual_blocked"
	DestDataOpsArgilla    FlywheelDestination = "dataops_argilla_queue"
	DestEvalBlindTestPool FlywheelDestination = "eval_blind_candidate_pool"
)

// RouteBadcaseMutuallyExclusive 执行租户隔离、零残留门禁与确定性哈希互斥双路分流
func RouteBadcaseMutuallyExclusive(ev BadcaseEvent, evalPercent uint32) FlywheelDestination {
	if !ev.FlywheelOptIn {
		return DestDropOptOut
	}
	if ev.HighRiskPIIRemaining > 0 {
		return DestDropPIIResidual // Fail-Closed：任何高危隐私残留一律阻断流出网关域
	}
	if evalPercent > 100 {
		evalPercent = 20
	}
	sum := sha256.Sum256([]byte(ev.PromptFingerprint))
	bucket := binary.BigEndian.Uint32(sum[:4]) % 100
	if bucket < evalPercent {
		return DestEvalBlindTestPool // 同源指纹永不同时进入训练集与盲测集，守住防泄露红线
	}
	return DestDataOpsArgilla
}
```

## 总结

本篇补齐了企业级`AI`网关在核心转发与计费之外的两项按需选装进阶能力，让网关从“可计量代理入口”演进为“守底线、能进化”的安全运营中枢：

1. **以两级识别与请求级临时字典落地入向可逆脱敏**：先用高精正则叠加`GB 11643 / Luhn`校验和及香农熵压低误报，再按需辅以轻量`NER`语义识别；对极高危机密直接阻断或锁死内网，对业务必需`PII`采用带序号占位符替换并配合跨`Chunk`边界缓冲零感还原。
2. **以带重叠区滑动窗口破解流式合规拦截两难**：通过`W / S / O`重叠窗口防止跨边界漏检，按业务风险在旁路异步与微缓冲“零闪现”模式间权衡；命中红线时毫秒级取消上游推理释放显存并按`content_filter`协议优雅收尾，配套超时与`Fail-Open / Fail-Closed`分级退化。
3. **以指标正文解耦、异步不可逆清洗与哈希互斥分流闭合数据飞轮**：全量输出零正文的`OpenTelemetry GenAI`指标，仅对授权租户通过短`TTL`缓冲精准捞取四类`Badcase`，经永久丢弃映射的不可逆`PII`擦除后，按指纹哈希互斥反哺`Argilla`专家精修台与独立评测私域盲测集。

至此，推理服务与`AI`网关平台涵盖从架构全景、`0`到`1`最小生产闭环、`1`到`N`规模化进阶到按需选装合规飞轮的全部专章已全部收官。接下来，我们将进入横向贯穿训推全栈的经营中枢——[智算`FinOps`成本与效能运营平台建设](https://johng.cn/ai/infra/ai-platform-engineering/ai-finops-and-cost-governance)，汇聚硬件折旧、多池卡时、冷热存储与网关流式及缓存`Token`明细，算清每一笔单百万`Token`的真实硬件成本。

## 参考资料

- [Envoy Proxy Documentation: External Processing (ExtProc) HTTP Filter](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/ext_proc_filter)
- [Microsoft Presidio: Open-Source Context-Aware PII Identification & Anonymization](https://github.com/data-privacy-stack/presidio)
- [LLM Guard: Security Toolkit for LLM Interactions](https://github.com/protectai/llm-guard)
- [Meta Llama Guard (PurpleLlama): Input-Output Safeguard Models for LLMs](https://github.com/meta-llama/PurpleLlama)
- [NVIDIA NeMo Guardrails: Programmable Guardrails for LLM-Based Conversational Systems](https://github.com/NVIDIA-NeMo/Guardrails)
- [OpenTelemetry Semantic Conventions for Generative AI (GenAI)](https://github.com/open-telemetry/semantic-conventions-genai)
- [Argilla: Open-Source Collaboration Platform for AI Data Curation & Human Feedback](https://github.com/argilla-io/argilla)
- [OpenAI Chat Completions Streaming API & stream_options Specification](https://platform.openai.com/docs/api-reference/chat/create)
