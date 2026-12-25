---
title: "64 | 企业级AI网关鉴权与计量：多租虚拟密钥、环境隔离与两阶段Token计费"
url: "https://johng.cn/ai/infra/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice"
markdown_url: "https://johng.cn/ai/infra/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-04"
updated: "2026-11-11"
description: "传统七层网关难以防范主密钥泄漏、测生流量串池及长连接流式计费击穿预算。对比主流开源AI网关路线，拆解单向摘要虚拟密钥、三维防伪护栏与测生环境隔离、高并发缓存秒级吊销与双钥轮换，并落地两阶段SSE预冻冲正与缓存折扣对账。"
keywords: ["千卡集群实战", "企业级AI网关", "Envoy AI Gateway", "Higress网关", "LiteLLM与Bifrost", "虚拟API Key", "Envoy SecurityPolicy", "模型环境隔离", "双钥平滑轮换", "秒级密钥吊销", "SSE流式代理", "两阶段Token计费", "配额预扣与对账", "缓存命中折扣", "FinOps账本流水", "Ubuntu 26.04实践"]
---

# 64 | 企业级AI网关鉴权与计量：多租虚拟密钥、环境隔离与两阶段Token计费

## 传统网关错配与主流方案对比

![传统网关流式错配痛点与三层AI网关架构边界：四大流式Token错配硬伤及边缘接入、企业AI治理与集群内推理池路由三层协同分工](https://johng.cn/assets/images/image-fb6af02d77a456ead87c77327c58adeb.webp)

在前面完成推理引擎调优与单机无状态模型部署实战后，平台已经能够稳定拉起标准化的推理服务实例；接下来在向公司内数十个业务应用与研发团队开放`OpenAI / Anthropic`兼容接口之前，首要任务是把南北向入口收口治理，补齐在线服务从`0`到`1`最小生产闭环的最后一块拼图。

### 传统七层网关的四类流式错配

如果在推理池前面仅仅挡一层传统的[`NGINX`](https://nginx.org/)或常规微服务`API`网关，生产环境立刻就会暴露出四类致命错配：

- **按`QPS`限流彻底失效**：一条携带`100K`长文档的请求消耗的`Prefill`算力与`KV Cache`显存，顶得上`1000`条简短问候；只限每秒请求数（`RPS`）而不限每分钟`Token`吞吐（`TPM`），几十个并发大包就能瞬间打挂整组推理池；
- **`SSE`长连接流式输出导致事后记账击穿预算**：大模型采用`Server-Sent Events`（`SSE`）持续数十秒逐词吐出响应，直到最后一条`data: [DONE]`前的`usage`块才能拿到精确消耗——若不做准入期前置预冻结，异常死循环脚本可在余额归零前并发透支数百万`Token`；
- **客户端断连未级联取消导致后端`GPU`空烧废词**：用户在前端点击“停止生成”或客户端超时断开连接后，若代理层响应缓冲阻塞未及时向下游引擎传播`Context Cancel`，后端显卡仍会默默算完数千个无人接收的`Token`；
- **盲目超时重试与隐私裸奔风险**：在已向客户端吐出前`50`个词后若触发传统无状态重试，新实例重头生成的句子会直接拼接在半截旧文本后面造成线上报文污染；且内部代码或客户个人隐私（`PII`）若未经脱敏直发外部兜底模型或明文落盘日志，极易触发合规事故。

### 四大主流开源AI网关路线深度对比

![主流开源AI网关选型对比与大仓六大核心功能矩阵：Envoy AI Gateway、Higress、LiteLLM与Bifrost对比及数据控制双层协同架构](https://johng.cn/assets/images/image-1-f3c79ec539694c5e82dde04b076cd12c.webp)

围绕在本栏目开篇[四层协同架构](https://johng.cn/ai/infra/inference-and-ai-gateway-architecture-and-capability-matrix)中定位的**第`1`层企业级`AI`治理网关**，开源社区主要分化出云原生数据面扩展与独立代理服务四条主流路线：

![Envoy AI Gateway企业级双层路由参考架构：第一层统一处理跨云与自建模型的上游凭证托管、基于Token的精细限流、可观测审计与故障回退，第二层深入Kubernetes集群内部协同推理池路由](https://johng.cn/assets/images/image-1-5a271a8f3de65daf8e7cac4055c75604.webp)

| 评估维度 | **[`Envoy AI Gateway`](https://github.com/theagentrouter/agent-router)** | **阿里云[`Higress`](https://github.com/higress-group/higress)** | **[`LiteLLM Proxy`](https://github.com/BerriAI/litellm)** | **[`Bifrost`](https://github.com/maximhq/bifrost)** (`Go`) |
| :---: | :--- | :--- | :--- | :--- |
| **底层技术底座** | `C++` [`Envoy Proxy`](https://github.com/envoyproxy/envoy) + [`Kubernetes Gateway API`](https://gateway-api.sigs.k8s.io/) + `Go` [`ExtProc`](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/ext_proc_filter) | `Envoy` + [`Istio`](https://github.com/istio/istio)控制面 + `Wasm`插件链 | `Python` [`FastAPI`](https://github.com/fastapi/fastapi)异步代理服务 | 纯`Go`编译型高性能轻量网关 |
| **流式并发与延迟开销** | **极低（亚毫秒级流式转发，万级长连接稳健）** | **低**（现成`AI Wasm`插件丰富开箱即用） | 中高（高并发`SSE`受`Python GIL`与序列化拖累明显） | **极低**（微秒级开销，易于嵌入`Go`技术栈） |
| **云原生声明式契合度** | **高（原生`AIGatewayRoute`标准`CRD`生态）** | 高（兼容`Ingress`与`Gateway API`） | 偏弱（依赖独立配置文件与关系库） | 中等（适合作为`SDK`或大仓内嵌代理二次开发） |
| **适用场景定位** | **高并发云原生智算集群的南北向数据面转发网关** | **偏好`Wasm`快速拼装内容安全插件的团队** | **百种外部厂商协议快速适配与早期内部原型验证** | **大仓`Go`控制面内嵌轻量计费代理或自定义网关内核** |

在大仓（`Monorepo`）落地中，采用**`Envoy AI Gateway`承载高并发数据面协议转发、流控容错与声明式路由，同时由大仓`apps/backend/internal/service/aigateway`模块（`Go` + `MySQL`）统一收口多租虚拟密钥与两阶段预算账本**的控数分离组合。为了把南北向网关主干讲透，我们将其拆为紧密咬合的两篇：本篇先聚焦**“来者是谁、能调什么、花多少钱”的鉴权隔离与两阶段`Token`计量账本**；下一篇[企业级`AI`网关流量控制与容错](https://johng.cn/ai/infra/enterprise-ai-gateway-traffic-control-resilience-and-isolation)再深入拆解多维限流、优先级过载削峰、四段式`SSE`超时、跨层摘流契约与灰度影子流量。

## 多租虚拟密钥鉴权与模型环境隔离

![多租虚拟密钥鉴权、三维护栏与无损演进架构：三段式单向摘要虚拟密钥与出口凭证替身、防伪鉴权与单次体解析环境分池、三层微秒缓存与MySQL单调水位秒级吊销及四态双钥平滑轮换](https://johng.cn/assets/images/image-3-bdbd3a17508a37a5e21e582c755cbc86.webp)

衔接[训推平台多租户与配额治理](https://johng.cn/ai/infra/multi-tenant-rbac-and-volcano-quota-governance)划定的“业务应用开发者（零集群权限，仅凭虚拟密钥消费`API`）”安全边界，企业级`AI`网关的`consumer-auth`子模块不仅要校验“来者是谁”，更要围绕虚拟密钥与上游凭证托管、三维细粒度访问护栏及环境分池路由、高并发缓存与双钥无损轮换三个层面，构建面向数十个业务应用的纵深鉴权治理闭环。

### 单向摘要虚拟密钥与上游凭证托管

当公司内数十个业务微服务、`Agent`工作流与办公应用陆续接入大模型时，如果直接把自建推理池内网地址或外部商业公有云的真实`AK/SK`、`API Key`分发给各个业务团队，生产环境很快就会暴露出四类高危失控隐患：

- **上游商业主密钥散落与“连坐吊销”风险**：同一把商业厂商主密钥被硬编码在十余个业务代码仓、环境变量与配置中心里；一旦某个边缘测试仓库不慎误推公网，运维不得不紧急吊销整把主密钥，瞬间连带打断全公司正常运转的线上业务；
- **数据库明文存储放大“拖库”破坏半径**：如果自建网关直接将签发给业务方的`API Key`明文或可逆密文落盘关系库，只要备份文件泄露、只读从库权限失守或出现`SQL`注入，攻击者就能瞬间窃取全部租户的有效凭证并刷空集群预算；
- **多应用共钥导致成本归因与审计失明**：多个微应用复用同一把入口凭证时，下游`FinOps`分账无法穿透定位究竟是哪个工作空间、哪条业务线消耗了数亿`Token`，也违背了最小权限与责任到人的治理红线；
- **普通字符串比对暗藏时序侧信道风险**：若鉴权路径直接使用普通`==`逐字节比较凭证或摘要，遇到首字节不匹配即提前返回，在高并发探测下可能暴露微秒级耗时差异。

针对上述风险，大仓`aigateway/consumer-auth`子模块采用**「对外签发单向`SHA-256`摘要虚拟密钥（`sk-plat-*`）+ 对内托管上游真实凭证并实时替身替换（`Credential Exchange`）」**的双层解耦方案：业务应用侧永远只持有绑定本工作空间与具体应用的虚拟密钥，数据库零明文落盘；网关出口侧统一托管自建内网通道凭证与外部商业厂商密钥，彻底切断业务应用与底层推理池及外部厂商真实凭据的直接接触。

具体而言，整套凭证隔离机制围绕“高熵密钥构造、零明文常量核验、出口凭证替换”三道防线展开：

1. **三段式高熵虚拟密钥结构（`sk-plat-<prefix8>-<random32>`）**：
   - **固定平台标识前缀`sk-plat-`**：让企业`Git`预提交钩子与`CI`秘密扫描器能够精准识别平台内部凭证，研发误将密钥写入代码仓时可在提交期自动拦截；
   - **`8`位可检索索引段`<prefix8>`**（如`a1b2c3d4`或团队短码）：用于`MySQL`唯一索引快速定位单条元数据记录、控制台脱敏回显（形如`sk-plat-a1b2c3d4-****`）以及审计日志排障归因，本身不承载核心认证熵；
   - **`32`位密码学安全随机主体`<random32>`**：由`Go`标准库`crypto/rand`生成高熵随机字节并经`Base62 / Hex`编码（有效熵超过`128 bit`），从数学上杜绝离线穷举与碰撞。
2. **“一次弹窗、仅存摘要、常量比对”与哈希算法权衡**：
   - 密钥签发瞬间，完整明文仅在前端弹窗展示一次（提示研发立即写入应用密钥库），后端随即计算`SHA-256(full_key)`并仅持久化`key_prefix`与`key_hash`，数据库与日志中绝不保留明文；
   - 鉴权请求抵达时，网关按`<prefix8>`定位记录，对入站完整`Bearer`凭据计算`SHA-256`摘要，调用[`crypto/subtle.ConstantTimeCompare`](https://pkg.go.dev/crypto/subtle)执行常量时间比对，彻底消除提前返回引发的时序侧信道；
   - **为什么选用`SHA-256`而非`bcrypt / Argon2`**：人类口令熵极低，必须依赖高计算开销的慢哈希抵御离线字典爆破；而`sk-plat-*`由高熵真随机源生成，离线穷举在计算上不可行，同时`AI`网关每秒需在亚毫秒预算内承接万级并发鉴权——若每条请求跑耗时数十毫秒的`bcrypt`，网关`CPU`瞬间就会被打满。采用单向`SHA-256`（亦可按需叠加服务端独立环境变量托管的`HMAC-SHA256 Pepper`密钥）既守住拖库防反推红线，又把单次计算压在微秒级。
3. **入口剥离虚拟密钥 + 出口`BackendSecurityPolicy`替身替换**：
   - 鉴权通过后，网关立即剥离入站请求的`Authorization: Bearer sk-plat-*`请求头，防止企业内部虚拟密钥透传暴露给外部公有云厂商或下游非受信任组件；
   - 流量发往企业内网自建无状态推理池时，走集群受控内网通道与服务身份认证；当路由策略允许高峰溢出至外部商业公有云`API`时，依托[`Envoy AI Gateway`](https://github.com/theagentrouter/agent-router)原生的`BackendSecurityPolicy`绑定隔离命名空间下的`Kubernetes Secret`，在流量离开网关的最后一跳动态注入上游厂商真实`API Key`或云`IAM`签名，实现外部厂商密钥与业务应用代码的彻底解耦。

实际部署时，大仓`apps/backend/internal/service/aigateway`提供密钥自助签发、查询与审计接口（审计日志仅记录密钥编号与索引前缀，中间件层全局脱敏禁止打印原始`Authorization`头）；数据面在[`Envoy Gateway`](https://github.com/envoyproxy/gateway)的`SecurityPolicy`中挂载`extAuth`指向`consumer-auth`鉴权端点，并强制配置`failOpen: false`（鉴权服务不可达时直接拒放）；面向外部商业云的`AIServiceBackend`则统一配套隔离命名空间的`Kubernetes Secret`与`BackendSecurityPolicy`完成真实凭证托管（具体可运行`YAML`见后文部署清单）。

### 三维细粒度访问护栏与环境路由隔离

仅仅验证“这把虚拟密钥确实由平台签发”远远不够。在多团队共池运营的生产环境里，即便调用方手持合法密钥，若缺乏细粒度的请求级访问护栏与环境强隔离，依然会高频爆发三类破坏性故障：

- **低敏业务误调高价旗舰池导致预算击穿**：日常办公润色或简单抽取应用本应调用轻量`14B`模型池，研发在配置文件里误把`model`改成了高成本`671B MoE`深度推理池，短短数小时就刷光团队整月算力预算；
- **单条超长上下文野请求打爆推理显存**：联调脚本把整份数十`MB`日志或失控的多轮历史记录直接拼进`messages`发往推理服务——哪怕租户总`TPM`配额仍有余额，单条超长`Prefill`请求也能瞬间吃光单实例分页`KV Cache`，触发块抢占并拉垮同池全部线上用户的首字延迟（`TTFT`）；
- **测生流量串池与请求头伪造越权**：预发与压测流量若和生产流量共用路由出口，测试异常请求会直接抢占线上生产池显存并污染监控大盘；更隐蔽的是，如果网关轻信客户端自行传入的`x-app-env: prod`或`x-tenant-workspace`请求头，任意测试脚本改一行`Header`就能绕过隔离直打高可用生产池。

为此，平台为每把虚拟密钥硬绑定**「逻辑模型白名单 + 单次最大输入上下文封顶 + 不可伪造环境路由标签」三维访问护栏**，并在数据面落地**“入口防伪头剥离覆写 + 轻重分层单次请求体解析 + `recomputeRoute`多头联合隔离路由”**的纵深治理管线，让业务应用在预发与生产环境保持完全一致的调用代码与逻辑模型名，把权限裁决与环境分流彻底收敛在网关侧。

一条业务请求穿过边缘入口、身份与上下文注入、体解析护栏直至隔离后端推理池的端到端流转链路如下：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorderColor": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 48, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    Client["<b>业务调用方</b><br/>Bearer sk-plat-xxx<br/>model: qwen-enterprise-chat"]

    subgraph Gate1 ["<span style='white-space:nowrap'><b>① 边缘防伪与 SecurityPolicy (extAuth) 轻鉴权（零大包拷贝）</b></span>"]
        direction LR
        Strip["<b>剥离客户端伪造头</b><br/>清理外部 x-tenant-*<br/>与 x-app-env 头"] --> Auth["<b>consumer-auth 鉴权</b><br/>LRU + SHA-256 常量比对<br/>failOpen: false 失败拒绝"] --> Inject["<b>强覆盖可信内部头</b><br/>x-tenant-workspace<br/>x-app-env · x-key-id"]
    end

    subgraph Gate2 ["<span style='white-space:nowrap'><b>② ExtProc 单次请求体解析与三维护栏拦截</b></span>"]
        direction LR
        Parse["<b>单次解析 JSON 请求体</b><br/>提取 x-ai-eg-model<br/>估算输入 Token 上界"] --> Guard["<b>三维权限硬门禁</b><br/>越权模型 → HTTP 403<br/>超上下文 → HTTP 400"]
    end

    subgraph Route ["<span style='white-space:nowrap'><b>③ recomputeRoute 重算路由与 AIGatewayRoute 多头环境隔离</b></span>"]
        direction LR
        Stage["<b>staging 测试池</b><br/>匹配 x-app-env: staging<br/>导向 ws-infer-staging"]
        Prod["<b>prod 生产池</b><br/>匹配 x-app-env: prod<br/>90:10 灰度 ws-infer-prod"]
        Ext["<b>商业云溢出通道（按需）</b><br/>剥离虚拟 Key · 出口<br/>BackendSecurityPolicy 注入"]
        Stage ~~~ Prod ~~~ Ext
    end

    Client ==> Gate1
    Gate1 ==>|"<span style='white-space:nowrap'>recomputeRoute: true</span>"| Gate2
    Gate2 ==>|"<span style='white-space:nowrap'>剥离原始 Authorization</span>"| Route

    classDef cli fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    classDef g1 fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef g2 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#92400E;
    classDef stg fill:#F8FAFC,stroke:#64748B,stroke-width:1.5px,color:#334155;
    classDef prd fill:#ECFDF5,stroke:#059669,stroke-width:1.6px,color:#065F46;
    classDef ext fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.5px,color:#5B21B6;
    class Client cli;
    class Strip,Auth,Inject g1;
    class Parse,Guard g2;
    class Stage stg;
    class Prod prd;
    class Ext ext;

    style Gate1 fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.4px,color:#115E59;
    style Gate2 fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.4px,color:#92400E;
    style Route fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.4px,color:#334155;
```

三维访问护栏各自的底层机理与避坑设计如下：

1. **维度一：默认拒绝的逻辑模型白名单（`allowed_models`）**：
   - 虚拟密钥只绑定对外稳定的**逻辑模型名**（如`qwen-14b-fast`、`qwen-enterprise-chat`），彻底屏蔽后端真实部署名、权重摘要或并行拓扑；
   - 权限判定严格贯彻**默认拒绝（`Deny by Default`）**原则——凡未列入当前密钥白名单的模型（包含外部商业云兜底通道）一律返回`HTTP 403 Forbidden`；若后续接入[混合模型语义路由](https://johng.cn/ai/infra/hybrid-model-semantic-routing-envoy-extproc-practice)的虚拟入口`auto-enterprise`，语义路由产出的真实目标模型同样须受该密钥白名单交集约束，堵死借道自动选模越权调用旗舰池的漏洞。
2. **维度二：避免双倍大包拷贝的单次输入上下文封顶（`max_input_tokens`）**：
   - 这里有一个极易踩中的[`Envoy Gateway`](https://gateway.envoyproxy.io/docs/tasks/security/ext-auth/)实战暗坑：`SecurityPolicy.extAuth`虽然支持通过`bodyToExtAuth`把请求体透传给鉴权服务，但其默认`maxRequestBytes`仅为`32 KiB`（超限直接报`HTTP 413 Payload Too Large`）；即便调大上限，面向动辄数百`KB`的`64K ~ 128K`长上下文请求，若先在`extAuth`拷贝解析一遍、再到`AI Gateway ExtProc`重复拷贝解析一遍，会造成双倍内存带宽与反序列化延迟开销；
   - 正确做法是**轻重分层、单次解析**：边缘监听器先设合理的请求体最大字节硬阈值，毫秒级挡掉恶意超大包；`extAuth`阶段仅读取`Authorization`头完成微秒级密钥核验，并经`headersToBackend`注入该密钥的`x-max-input-tokens`上限（零请求体拷贝）；随后的`ExtProc`在读取请求体提取`model`字段的**同一次遍历中**，顺带校验模型白名单，并对`messages`、`tools`与多模态图片块执行快速输入`Token`上界估算（区分中文与英文字符压缩比，并同步核验`估算输入 + max_tokens <= 模型物理上下文上限`）。一旦触碰密钥封顶线，当场返回`HTTP 400 Bad Request`与明确超限提示，零字节穿透到后端`GPU`推理池。
3. **维度三：防伪造头覆盖与多头联合环境隔离（`x-ai-eg-model + x-app-env`）**：
   - 业务研发在测试环境与生产环境使用完全相同的网关地址与逻辑模型名（如`qwen-enterprise-chat`），仅通过各环境`Kubernetes Secret`注入不同`env_tag`签发的虚拟密钥，彻底消除业务代码里到处散落的`if env == "prod"`硬编码；
   - 请求入站时，边缘首先清理外部携带的一切内部保留头（`x-tenant-*`、`x-app-env`、`x-key-id`、`x-max-input-tokens`、`x-gateway-inference-objective`），再由`consumer-auth`基于数据库权威记录通过`headersToBackend`无条件覆写这些内部头（同时把绑定在该密钥上的业务优先级档位权威写入`x-gateway-inference-objective`，供下一篇过载削峰使用，防止客户端伪造高优标识），并在`SecurityPolicy`中显式启用**`recomputeRoute: true`**——告知`Envoy`清除入口旧路由缓存，按新注入的可信环境头重新执行路由匹配；
   - 最终，`AIGatewayRoute`在同一条`matches.headers`规则中以**逻辑与（`AND`）**同时匹配`x-ai-eg-model`与`x-app-env`：`staging`流量自动锁死至低优先级测试/灰度推理池（`ws-infer-staging`），`prod`流量严格进入高可用生产推理池（`ws-infer-prod`），在故障域、显存缓存与监控大盘三个维度彻底隔离测生环境。

三维护栏的校验位点与防绕过机制汇总如下：

| 护栏维度 | 防护的核心风险 | 数据面执行位点 | 拦截状态码 | 防绕过关键要点 |
| :--- | :--- | :--- | :---: | :--- |
| **逻辑模型白名单** | 轻量应用越权误调高价旗舰池或外部云模型 | `ExtProc`单次体解析阶段 | `403` | 默认拒绝原则；叠加语义路由时按真实落点模型二次复核 |
| **输入上下文封顶** | 超长野请求打爆单机分页`KV Cache`并拉垮`TTFT` | 边缘字节阈值 + `ExtProc`体估算 | `413 / 400` | 不在`extAuth`拷贝大包；兼顾多模态块折算与物理窗口上限 |
| **环境路由隔离** | 测试压测流量串入生产池、污染监控与缓存 | `extAuth`强覆写 + `AIGatewayRoute` | `401 / 404` | 入口先剥离伪造头，再强覆盖`x-app-env`并启用`recomputeRoute` |

在`Ubuntu 26.04 LTS`数据面集群落地时，整条链路依托三类声明式`CRD`与大仓`Go`服务协同串联：

1. **`SecurityPolicy`（`gateway.envoyproxy.io/v1alpha1`）**：绑定至主`Gateway`（`main-ai-gateway`），配置`extAuth`指向`consumer-auth`服务，显式开启`failOpen: false`与`recomputeRoute: true`，并将权威可信头列表写入`headersToBackend`；
2. **`AIGatewayRoute`（`aigateway.envoyproxy.io/v1alpha1`）**：将同一逻辑模型按`x-app-env: staging`与`x-app-env: prod`拆分为独立路由规则，分别指向隔离命名空间的`AIServiceBackend`；
3. **`BackendSecurityPolicy`（`aigateway.envoyproxy.io/v1alpha1`）**：仅对允许外发的外部厂商`AIServiceBackend`绑定隔离`Kubernetes Secret`，配合网关出口剥离客户端原始`Authorization`头，确保虚拟密钥与真实商业密钥各守其域。

### 高并发鉴权缓存、秒级吊销与双钥平滑轮换

虚拟密钥与三维护栏跑通最小链路后，一进入高并发线上运行与日常安全合规运维，三类棘手的生命周期矛盾立刻凸显：

- **高频同步查库拖垮控制面`MySQL`**：网关数据面高峰期每秒承接数千至上万次并发建连，若每条请求都同步回源查询`MySQL`核验密钥摘要与策略，数据库连接池很快耗尽，鉴权尾延迟从微秒级飙升至数十毫秒甚至引发级联超时；
- **长`TTL`静态本地缓存导致“泄漏后关不掉”**：若为缓解数据库压力简单加上`5`分钟静态内存缓存，一旦某生产密钥泄漏、安全员在控制台点击“一键吊销”，攻击者在剩余缓存窗口内仍可高频并发刷干租户预算；
- **单钥覆盖式轮换导致线上业务大面积`401`闪断**：企业安全合规通常要求生产`API Key`每`90`天定期轮换；若采用“废旧立新”单钥硬切换，分散在数十个业务`Pod`中的密钥配置无法在同一毫秒原子生效，滚动重启期间必然引发持续数分钟的线上调用报错。

契合本平台在[LLMOps平台全景与全局架构设计](https://johng.cn/ai/infra/llmops-panorama-and-distributed-task-execution-lifecycle)与[训推平台控制面大仓与高可用设计](https://johng.cn/ai/infra/enterprise-ai-platform-global-architecture-and-monorepo)确立的**“以`MySQL`为单一权威事实源、克制引入额外重型缓存中间件”**轻量化基线，`consumer-auth`提出**「进程内有界`LRU`微秒缓存 + `singleflight`防击穿与短`TTL`负缓存 + 事务单调水位事件表秒级全副本驱逐 + 双钥宽限期平滑轮换」**全生命周期治理方案（同时预留接入现成`Redis / Valkey Pub/Sub`将驱逐延迟进一步压缩至百毫秒级的平滑扩展口）。

密钥四态生命周期流转与跨副本增量水位秒级同步机制如下图所示：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorderColor": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 22, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Life ["<span style='white-space:nowrap'><b>① 虚拟密钥四态生命周期与双钥重叠轮换</b></span>"]
        direction LR
        Active["<b>Active 正常态</b><br/>单钥服务<br/>全护栏生效"] -->|"平滑轮换<br/>签发继承新钥"| Rotating["<b>Rotating 双钥过渡</b><br/>新钥生效 · 旧钥设宽限期<br/>滚动更新 Secret 零闪断"]
        Rotating -->|"流量归零废止<br/>或到期截止"| Dead["<b>Revoked / Expired</b><br/>吊销或到期<br/>毫秒级硬拒绝 401"]
        Active -->|"安全泄漏<br/>立即吊销"| Dead
    end

    subgraph Sync ["<span style='white-space:nowrap'><b>② MySQL 单事务水位事件与多副本秒级驱逐闭环</b></span>"]
        direction LR
        DB["<b>MySQL 同一 InnoDB 事务</b><br/>更新虚拟密钥主表<br/>追加变更事件 seq_id++"]
        Poll["<b>网关多副本协程（1~2s）</b><br/>增量拉取新水位事件<br/>无变更仅探主键尾端"]
        LRU["<b>进程内 LRU 精准驱逐</b><br/>即时失效被吊销前缀<br/>热读鉴权保持微秒级"]
        DB ==>|"增量水位同步"| Poll ==>|"全副本驱逐"| LRU
    end

    Life ==>|"<span style='white-space:nowrap'>吊销或策略变更同事务落盘，驱动全网秒级驱逐</span>"| Sync

    classDef ok fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    classDef warn fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#92400E;
    classDef bad fill:#FEF2F2,stroke:#DC2626,stroke-width:1.5px,color:#991B1B;
    classDef sys fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    class Active ok;
    class Rotating warn;
    class Dead bad;
    class DB,Poll,LRU sys;

    style Life fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.4px,color:#334155;
    style Sync fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.4px,color:#1E3A8A;
```

支撑高并发低延迟与安全收敛的四项关键机制如下：

1. **三层读缓存防线（进程内`LRU` + `singleflight` + 短`TTL`负缓存）**：
   - **热路径零查库**：网关每个无状态副本在进程内存中按`key_prefix`维护固定容量的`LRU`缓存（保存`key_hash`、三维护栏、状态与有效期时间戳）；缓存命中后仅在内存完成`SHA-256`与`ConstantTimeCompare`，单次鉴权稳定在数十微秒内；
   - **防缓存击穿**：热密钥首次冷加载或被策略更新驱逐瞬间，通过[`singleflight`](https://pkg.go.dev/golang.org/x/sync/singleflight)将同副本内并发抵达的数百次请求合并为单次`MySQL`查询；
   - **防缓存穿透**：面对恶意脚本随机拼凑不存在的`sk-plat-*`前缀进行扫库攻击，对未命中的无效前缀写入极短`TTL`（如`15 ~ 30s`）且独立限容的负缓存（`Negative Cache`），同时叠加边缘`IP`级`401`错误速率限制，封死穿透打垮数据库的路径。
2. **基于事务单调水位的秒级吊销与策略热更新**：
   - 在`MySQL`中配套轻量变更事件表`ai_key_change_events`（自增单调主键`seq_id`、`key_prefix`、`event_type`、`created_at`）。每当管理员吊销密钥、收缩模型白名单或调低`max_input_tokens`时，控制面在**同一`InnoDB`本地事务**内完成主表更新并追加一条变更事件；
   - 所有网关无状态副本运行轻量后台协程，每`1 ~ 2`秒执行一次`SELECT seq_id, key_prefix, event_type FROM ai_key_change_events WHERE seq_id > ? ORDER BY seq_id ASC LIMIT 200`——日常无变更时仅探测主键尾部返回空集，对`MySQL`几乎零压力；一旦发生吊销或降权，全部网关副本均在`1 ~ 2`秒内从本地`LRU`精准驱逐对应`key_prefix`；
   - 若企业集群已稳定运营高可用`Redis / Valkey`，可在此基础上叠加`Pub/Sub`事件广播把全副本驱逐压缩至百毫秒级，同时保留`MySQL`单调水位拉取作为网络闪断重连后的兜底补齐机制，兼顾极速生效与零漏驱逐。
3. **四步无损“双钥重叠宽限期”平滑轮换**：
   - **① 一键派生继承新钥**：应用负责人在控制台发起“平滑轮换”，控制面签发新`sk-plat-*`密钥（自动继承原密钥的工作空间、模型白名单、上下文上限与环境标签），并将旧钥状态切为`rotating`同时写入宽限截止时间`grace_until`（如`24`小时或`7`天）；
   - **② 并行双钥滚动发布**：宽限期内新旧两把密钥均合法放行，业务团队从容更新`Kubernetes Secret`并分批滚动重启业务`Pod`，线上流量全程零`401`报错；
   - **③ 旧钥流量归零可观测**：控制台按`key_prefix`聚合`last_used_at`与实时调用计数曲线，帮助研发确认是否还有漏改的边缘定时脚本或遗留副本；
   - **④ 主动废止或毫秒级到期硬拒绝**：确认旧钥调用归零后即可一键废止，或等待`grace_until`到期——由于鉴权逻辑在每次核验时都会即时判断`now >= grace_until`，无需依赖后台定时任务扫表即可在到期瞬间严格拒放。需特别强调：**若遇确认密钥外泄等安全应急事件，必须直接执行“立即吊销（`revoked`）”而非平滑轮换**，确保泄漏凭证`2`秒内全网失效。
4. **安全容错底线：严格`Fail-Closed`与热缓存韧性**：
   - 必须明确区分安全准入层与智能路由层的故障退化原则：后文[混合模型语义路由](https://johng.cn/ai/infra/hybrid-model-semantic-routing-envoy-extproc-practice)分类器超时可以`Fail-Open`回退到内网默认安全池，但虚拟密钥鉴权属于安全底线，必须在`Envoy SecurityPolicy`中锁定**`failOpen: false`（严格`Fail-Closed`）**——当`extAuth`不可达或冷密钥回源`MySQL`失败时，宁可返回`HTTP 503`也绝不跳过鉴权裸奔放行；与此同时，对于**已驻留在本副本`LRU`且尚未过期的热密钥**，若`MySQL`发生数秒级主从切换，网关仍可依托热缓存平稳承接存量在线流量并同步触发水位失联告警，待数据库恢复后自动追平增量事件游标。

在工程落地与上线验收环节，控制面与数据面按以下四项自动化门禁用例逐一核验，全部通过方可正式开放业务接入：

| 验收测试场景 | 模拟注入手段 | 预期网关行为与验收指标 |
| :--- | :--- | :--- |
| **防伪造头环境隔离** | 持`staging`虚拟密钥调用，手动伪造`x-app-env: prod`与`x-tenant-workspace: finance` | 边缘剥离伪造头并覆写权威标签，请求`100%`落入`ws-infer-staging`池，账本记入真实工作空间 |
| **越权模型与超长上下文拦截** | 请求白名单外旗舰模型；发送超出`max_input_tokens`的长日志文本 | 分别稳定返回`HTTP 403`与`HTTP 400`；后端`vLLM / SGLang`指标请求增量为`0` |
| **泄漏密钥秒级全网吊销** | 多副本压测流持续调用中，在控制台点击“一键吊销” | 所有网关无状态副本在`2`秒内统一切换返回`HTTP 401`，无漏网请求穿透后端 |
| **双钥平滑轮换零中断** | 触发轮换设`grace_until`并滚动替换业务`Secret`，待到期后继续用旧钥探测 | 滚动切换全程`0`条`401`错误；到达`grace_until`时刻旧钥即刻返回`HTTP 401` |

## 两阶段Token流式计费与缓存折扣

![两阶段Token流式对账闭环与三项容错灰度原则：预冻防穿仓、零缓冲SSE透传与尾帧实结退差、三项计量细节及首包前重试与断连取消](https://johng.cn/assets/images/image-2-b5417ff022a688e0cf54d36e5239189b.webp)

### 准入预冻结与尾帧实结冲正闭环

当多个业务团队共享同一套千卡推理池或外部商业`API`额度时，传统微服务“先调用、事后异步记账”的计费模式在大模型流式场景下存在明显漏洞：`SSE`长连接往往持续`15 ~ 120`秒才在最后一帧吐出精确`usage`字段；如果某个失控的`Agent`循环在余额即将归零时并发打出数十条`32K`长上下文请求，等首条请求结束落账时，其余并发请求早已把租户预算穿仓数倍。相反，如果在请求发出前就按模型物理最大窗口（如`128K`）全额锁死预算，小额测试工作空间并发两三条请求就会被误判余额不足。

为此，`token-billing`子模块摒弃“纯事后记账”与“按最大窗口静态死锁”，实施严格的**两阶段配额预留与尾帧实结冲正（`Pre-Reserve & Post-Reconcile`）**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "labelBoxBkgColor": "#E2E8F0", "labelBoxBorderColor": "#64748B", "labelTextColor": "#0F172A", "loopTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 24, "width": 146, "height": 54, "messageMargin": 34, "boxMargin": 14, "noteMargin": 12, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant App as 业务调用方<br/>Bearer sk-plat-xxx
    participant GW as AI 网关<br/>流式代理层
    participant Quota as 内存原子配额与<br/>MySQL 账本
    participant Pod as 无状态推理引擎<br/>vLLM / SGLang

    App->>GW: POST /v1/chat/completions<br/>stream=true, max_tokens=2048
    GW->>Quota: 核验虚拟 Key 白名单，估算输入 Token<br/>并按安全上限预冻结额度（Reserve）

    alt 租户 TPM 超限或剩余预算不足
        Quota-->>GW: 拒绝准入 (429 Quota Exceeded)
        GW-->>App: 毫秒级拦截返回 · 零后端 GPU 消耗
    else 预冻结成功
        GW->>Pod: 幂等注入 stream_options.include_usage=true<br/>发起上游流式请求
        loop 逐帧零缓冲透传 SSE data 块
            Pod-->>GW: data: {"choices":[{"delta":{"content":"..."}}]}
            GW-->>App: 立即 Flush 透传（禁用 Gzip / Proxy Buffering）
        end
        Pod-->>GW: 尾帧返回精确 usage<br/>prompt / cached / completion tokens
        GW->>Quota: 按价目表与缓存折扣实结扣款<br/>自动退还多余预冻结差额（Reconcile）
    end
```

这套两阶段预冻冲正闭环在生产落地时必须把控四项工程细节：

1. **幂等改写注入`stream_options: {"include_usage": true}`**：许多业务`SDK`发起`stream: true`请求时默认漏传该字段，导致后端`vLLM / SGLang`不在尾帧输出精确`usage`块；网关转发前必须在请求体中幂等补齐（同时兼容`OpenAI Responses`与`Anthropic Messages`各自对应的尾帧用量字段）。
2. **未传`max_tokens`时的安全默认预冻封顶与增量续冻**：若客户端未显式传入`max_tokens`，按路由策略预设的安全默认封顶值（如`4096 Token`）叠加估算输入`Token`预冻结，避免并发十几条无上限请求直接把租户预算池锁死；若单条长思考流实际吐词突破预冻封顶，代理层按步长触发轻量增量续冻，余额耗尽时平滑截断并收尾结算。
3. **中途断连、异常超时与孤儿预冻单兜底**：若客户端中途断连或上游超时未能等到尾帧`usage`，代理层在`defer`退出路径按**“估算输入`Token` + 实际已刷出`SSE`有效分块估算输出”**执行兜底冲正，绝不让预冻结额度永久悬挂；同时后台定时任务每`5`分钟扫描超过最大流时长上限仍处于`RESERVED`态的孤儿工单（如网关`Pod`突发`OOM`重启遗留），自动回滚解冻。
4. **按`ticket_id`单次幂等落账防重复扣费**：每条预冻记录生成全局唯一`ticket_id`写入`MySQL`预算流水表，实结冲正通过条件更新（`WHERE ticket_id = ? AND status = 'RESERVED'`）保证至多结算一次，避免重试或网络抖动引发双倍扣费。

### 缓存命中差异化折扣与FinOps对账流水

随着后续部署`Prefix KV Cache`自动前缀缓存复用与`KVCache`感知前缀亲和路由，企业内部多轮对话、`RAG`知识库与`Agent`系统提示词往往能实现`50% ~ 85%`的提示词块命中——命中显存热缓存的输入`Token`无需重新执行昂贵的`Prefill`矩阵乘，硬件算力消耗大幅低于冷计算。如果网关账本把冷热输入一视同仁按原价计费，既无法真实反映后端算力成本，也缺乏经济杠杆激励业务研发保持系统提示词前缀稳定。

为此，网关结算引擎将每条调用的真实消耗细分为**三类独立计量维度**并按租户价目表核定等效费用：

| 计量维度 | 尾帧提取字段（`OpenAI`协议） | 底层算力特征 | 典型内部计价与结算系数 |
| :--- | :--- | :--- | :--- |
| **冷输入`Token`**（`uncached_input`） | `prompt_tokens - cached_tokens` | 触发完整`Prefill`计算，算力密集 | 基准输入单价`P_in`（如`1.0x`） |
| **缓存命中`Token`**（`cached_input`） | `prompt_tokens_details.cached_tokens` | 复用显存热`KV Block`，免重算`Prefill` | 差异化缓存折扣价（如`0.2x ~ 0.25x P_in`） |
| **生成输出`Token`**（`output`） | `completion_tokens`（含思考`reasoning_tokens`） | 逐词自回归解码，显存带宽与`KV`驻留开销最高 | 输出单价`P_out`（通常为`2x ~ 4x P_in`） |

在完成租户预算扣减与差额退还后，`token-billing`将包含`workspace_id`、`key_prefix`、`env_tag`、`logical_model`、`actual_backend_pool`、`uncached_input_tokens`、`cached_input_tokens`、`output_tokens`与`settled_cost`的结构化结算流水实时写入聚合表，作为标准只读事实源对接后续[共享推理`Token`成本穿透归因](https://johng.cn/ai/infra/inference-token-cost-attribution-idle-allocation-and-finops-governance)——由`FinOps`横向耦合底层推理池卡时账本，穿透计算出每个逻辑模型池的**单百万等效`Token`真实硬件成本**。

## 鉴权隔离配置与两阶段对账参考代码

### Ubuntu 26.04环境鉴权与环境隔离清单

在已安装[`Envoy Gateway`](https://github.com/envoyproxy/gateway)与[`Envoy AI Gateway`](https://github.com/theagentrouter/agent-router)控制器的`Ubuntu 26.04 LTS`集群中，先下发聚焦**虚拟密钥`extAuth`鉴权（`Fail-Closed` + `recomputeRoute` + 权威优先级头注入）→ 按`x-ai-eg-model + x-app-env`双头隔离测试与生产池 → 外部溢出通道`BackendSecurityPolicy`真实凭证托管**的基线安全配置清单（多维`TPM / RPM`流控、四段式超时、被动熔断、优先级削峰与灰度镜像配置将在下一篇完整展开）：

```yaml
# envoy-ai-gateway-auth-isolation.yaml —— 虚拟密钥 extAuth 鉴权、测生环境隔离与上游凭证托管清单
apiVersion: gateway.envoyproxy.io/v1alpha1
kind: SecurityPolicy
metadata:
  name: consumer-virtual-key-auth
  namespace: ai-gateway-system
spec:
  targetRefs:
    - { group: gateway.networking.k8s.io, kind: Gateway, name: main-ai-gateway }
  extAuth:
    failOpen: false       # 鉴权服务不可达时严格拒绝，禁止跳过虚拟密钥裸奔放行
    recomputeRoute: true  # 注入可信 x-app-env 后刷新路由缓存，使下游环境分流生效
    headersToExtAuth:
      - authorization
    http:
      backendRefs:
        - { name: aigateway-consumer-auth-svc, port: 8080 }
      path: /internal/v1/extauth
      # 由鉴权服务强覆盖写入可信内部头，阻断客户端伪造租户、环境与业务优先级标签
      headersToBackend:
        - x-tenant-workspace
        - x-key-id
        - x-app-env
        - x-max-input-tokens
        - x-gateway-inference-objective
---
apiVersion: aigateway.envoyproxy.io/v1alpha1
kind: AIGatewayRoute
metadata:
  name: enterprise-llm-env-route
  namespace: ai-gateway-system
spec:
  parentRefs:
    - name: main-ai-gateway
      kind: Gateway
      group: gateway.networking.k8s.io
  rules:
    # 规则 1：同一逻辑模型按权威 x-app-env=staging 锁死至独立测试池
    - matches:
        - headers:
            - { type: Exact, name: x-ai-eg-model, value: qwen-enterprise-chat }
            - { type: Exact, name: x-app-env, value: staging }
      backendRefs:
        - { name: qwen25-72b-staging-backend, weight: 100 }
    # 规则 2：权威 x-app-env=prod 导向隔离的生产推理池
    - matches:
        - headers:
            - { type: Exact, name: x-ai-eg-model, value: qwen-enterprise-chat }
            - { type: Exact, name: x-app-env, value: prod }
      backendRefs:
        - { name: qwen25-72b-prod-backend, weight: 100 }
  # 提取输入/输出精确 Token 写入动态元数据，供账本对账与下篇多维限流复用
  llmRequestCosts:
    - metadataKey: llm_input_token
      type: InputToken
    - metadataKey: llm_output_token
      type: OutputToken
    - metadataKey: llm_total_token
      type: TotalToken
---
# 按需：面向外部商业云溢出通道的 AIServiceBackend，由网关出口动态注入托管真实密钥
apiVersion: aigateway.envoyproxy.io/v1alpha1
kind: BackendSecurityPolicy
metadata:
  name: external-overflow-api-key
  namespace: ai-gateway-system
spec:
  targetRefs:
    - { group: aigateway.envoyproxy.io, kind: AIServiceBackend, name: external-overflow-openai-backend }
  type: APIKey
  apiKey:
    secretRef:
      name: external-provider-api-key
```

在`Ubuntu 26.04 LTS`终端应用规则，并发起生产流式调用与防伪造环境头隔离核验：

```bash
kubectl apply -f envoy-ai-gateway-auth-isolation.yaml

# 1. 生产虚拟密钥正常发起 SSE 流式调用，核验尾帧 usage 与缓存命中字段回传
curl -N http://gateway.ai.internal/v1/chat/completions \
  -H "Authorization: Bearer sk-plat-a1b2c3d4-98f2..." \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen-enterprise-chat","stream":true,"messages":[{"role":"user","content":"简述PagedAttention核心收益"}]}'

# 2. 安全防伪验收：持 staging 密钥故意伪造 x-app-env: prod 头，验证仍被强覆盖锁死至 staging 池
curl -i http://gateway.ai.internal/v1/chat/completions \
  -H "Authorization: Bearer sk-plat-stg01a2b-7c4e..." \
  -H "x-app-env: prod" \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen-enterprise-chat","stream":false,"messages":[{"role":"user","content":"ping"}]}'
```

### 虚拟密钥核验与两阶段对账参考代码

下面给出大仓`apps/backend/internal/service/aigateway/stream_meter_ref.go`中，实现虚拟密钥`SHA-256`常量时间核验、四态/双钥宽限期与三维护栏校验（区分`401 / 403 / 400`）、两阶段`Token`预冻冲正、缓存折扣提取以及零缓冲逐帧`Flush`的**核心`Go`参考实现**（客户端断连传播与多维流控容错控制器的完整工程展开见下一篇）：

```go
// apps/backend/internal/service/aigateway/stream_meter_ref.go
// 虚拟密钥三维鉴权与双钥宽限校验、两阶段 Token 对账与断连止损 SSE 代理参考示例
package aigateway

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

var (
	ErrUnauthorizedKey   = errors.New("invalid, revoked, or expired virtual api key")
	ErrModelForbidden    = errors.New("target logical model not in key allowlist")
	ErrInputContextLimit = errors.New("estimated input tokens exceed key max_input_tokens")
)

type VirtualKeyRecord struct {
	KeyPrefix      string              // 对应 sk-plat-<prefix8>-... 的检索前缀（可安全输出至审计日志）
	WorkspaceID    string              // 归属二级工作空间，覆盖注入 x-tenant-workspace
	KeyHashHex     string              // 数据库仅存储完整虚拟密钥的 SHA-256 十六进制摘要
	Status         string              // active | rotating | revoked | expired
	EnvTag         string              // dev | staging | prod，强覆盖注入 x-app-env 防伪造
	AllowedModels  map[string]struct{} // 默认拒绝原则：仅显式授权的逻辑模型放行
	MaxInputTokens int64               // 单次请求输入上下文硬封顶（<=0 表示采用平台默认封顶）
	ExpiresAt      *time.Time          // 绝对过期时间（可选）
	GraceUntil     *time.Time          // 双钥平滑轮换时，旧钥（rotating 态）的宽限截止时间
}

type AuthDecision struct {
	WorkspaceID    string
	KeyPrefix      string
	EnvTag         string
	MaxInputTokens int64
}

// AuthorizeVirtualKey 执行防时序侧信道的摘要鉴权、双钥轮换宽限判断以及模型白名单与输入窗口三维校验
func AuthorizeVirtualKey(
	rawBearerKey, targetModel string, estimatedInputTok int64, now time.Time, rec VirtualKeyRecord,
) (*AuthDecision, error) {
	sum := sha256.Sum256([]byte(rawBearerKey))
	gotHex := hex.EncodeToString(sum[:])
	if subtle.ConstantTimeCompare([]byte(gotHex), []byte(rec.KeyHashHex)) != 1 {
		return nil, ErrUnauthorizedKey
	}
	if rec.ExpiresAt != nil && !now.Before(*rec.ExpiresAt) {
		return nil, ErrUnauthorizedKey
	}
	switch rec.Status {
	case "active":
	case "rotating":
		// 双钥过渡期：仅在 grace_until 前放行，到期毫秒级硬拒绝
		if rec.GraceUntil == nil || !now.Before(*rec.GraceUntil) {
			return nil, ErrUnauthorizedKey
		}
	default: // revoked / expired 或未知状态一律 Fail-Closed 拒绝
		return nil, ErrUnauthorizedKey
	}
	if _, allowed := rec.AllowedModels[targetModel]; !allowed {
		return nil, ErrModelForbidden
	}
	if rec.MaxInputTokens > 0 && estimatedInputTok > rec.MaxInputTokens {
		return nil, ErrInputContextLimit
	}
	return &AuthDecision{
		WorkspaceID:    rec.WorkspaceID,
		KeyPrefix:      rec.KeyPrefix,
		EnvTag:         rec.EnvTag,
		MaxInputTokens: rec.MaxInputTokens,
	}, nil
}

type QuotaLedger interface {
	ReserveTokens(ctx context.Context, workspaceID string, estimated int64) (ticketID string, err error)
	SettleTokens(ctx context.Context, ticketID string, promptTok, cachedTok, completionTok int64) error
}

type sseUsageEnvelope struct {
	Usage *struct {
		PromptTokens     int64 `json:"prompt_tokens"`
		CompletionTokens int64 `json:"completion_tokens"`
		PromptDetails    *struct {
			CachedTokens int64 `json:"cached_tokens"`
		} `json:"prompt_tokens_details"`
	} `json:"usage"`
}

// ProxySSEWithTwoPhaseQuota 执行准入预冻结、绑定客户端 Context 级联取消并提取尾帧 Usage 精准冲正对账
func ProxySSEWithTwoPhaseQuota(
	w http.ResponseWriter, r *http.Request, httpCli *http.Client,
	upstreamURL, workspaceID string, estimatedPromptTok, defaultReserveOut int64, ledger QuotaLedger,
) {
	// 阶段 1：前置预冻结（输入估算 + 安全输出封顶），超预算直接 429 拦截不消耗后端 GPU
	ticketID, err := ledger.ReserveTokens(r.Context(), workspaceID, estimatedPromptTok+defaultReserveOut)
	if err != nil {
		http.Error(w, `{"error":"workspace token quota exceeded"}`, http.StatusTooManyRequests)
		return
	}

	var actualIn, actualCached, actualOut, chunkCount int64
	settled := false
	defer func() {
		if !settled {
			// 客户端中途断连未收到尾帧 usage 时，按估算输入 + 已刷出 SSE 块数兜底结算并退回冻结余量
			_ = ledger.SettleTokens(context.Background(), ticketID, estimatedPromptTok, 0, chunkCount)
		}
	}()

	// 关键设计：直接传入下游 r.Context()，客户端一旦断开连接立即触发上游取消释放 GPU KV Cache
	upReq, err := http.NewRequestWithContext(r.Context(), http.MethodPost, upstreamURL, r.Body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	upReq.Header.Set("Content-Type", "application/json")

	resp, err := httpCli.Do(upReq)
	if err != nil {
		http.Error(w, "upstream inference unreachable", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no") // 禁用边缘反向代理缓冲，确保每个 Token 毫秒级直达前端
	w.WriteHeader(resp.StatusCode)
	flusher, _ := w.(http.Flusher)

	reader := bufio.NewReaderSize(resp.Body, 32*1024)
	for {
		line, readErr := reader.ReadBytes('\n')
		if len(line) > 0 {
			if _, wErr := w.Write(line); wErr != nil {
				return // 捕获下游写失败（客户端断连），退出即关闭 resp.Body 级联中断上游生成
			}
			if flusher != nil {
				flusher.Flush()
			}
			trimmed := strings.TrimSpace(string(line))
			if after, ok := strings.CutPrefix(trimmed, "data:"); ok {
				payload := strings.TrimSpace(after)
				if payload != "" && payload != "[DONE]" {
					chunkCount++
					if bytes.Contains(line, []byte(`"usage":`)) {
						var env sseUsageEnvelope
						if json.Unmarshal([]byte(payload), &env) == nil && env.Usage != nil {
							actualIn = env.Usage.PromptTokens
							actualOut = env.Usage.CompletionTokens
							if env.Usage.PromptDetails != nil {
								actualCached = env.Usage.PromptDetails.CachedTokens
							}
						}
					}
				}
			}
		}
		if readErr != nil {
			if readErr == io.EOF && (actualIn > 0 || actualOut > 0) {
				_ = ledger.SettleTokens(context.Background(), ticketID, actualIn, actualCached, actualOut)
				settled = true
			}
			return
		}
	}
}
```

## 总结

企业级`AI`网关鉴权与计量模块先为南北向入口立住了身份安全边界与精细化财务账本：

1. **以单向摘要虚拟密钥、三维防伪护栏与双钥生命周期隔离业务消费方**：服务端仅保存`sk-plat-*`的`SHA-256`摘要并由出口`BackendSecurityPolicy`托管上游真实凭证，依托`SecurityPolicy (extAuth)`防伪覆写与`ExtProc`单次体解析落实模型白名单、输入上下文封顶、测生环境分池及权威优先级注入，并结合进程内`LRU`、单调水位秒级吊销与双钥宽限轮换兼顾微秒级高并发与零中断运维。
2. **用“前置预冻 + 尾帧实结”与缓存差异化折扣堵死预算穿仓漏洞**：强制注入`include_usage`，准入前按安全默认封顶预冻额度，流毕独立提取`cached_tokens`按`ticket_id`幂等冲正并沉淀至`FinOps`流水，断连与孤儿预冻单均有兜底回收。

完成了身份鉴权、测生隔离与两阶段`Token`对账之后，网关已经回答了“来者是谁、能调什么、怎么算账”。然而，当线上真正迎来早高峰突发长文脉冲、离线批处理与实时对话争抢同一推理池、长思考`SSE`触发默认超时断流，或后端实例进入缩容排水与假死自愈摘流时，仅靠鉴权与账本远远护不住在线`SLO`——下一篇我们将深入拆解**企业级`AI`网关流量控制与容错机制**，系统闭环多维限流、优先级过载削峰、四段式流式超时、全链路摘流契约与灰度影子流量，彻底打通在线推理`0`到`1`生产闭环的最后一道闸门。

## 参考资料

- [Envoy AI Gateway (Agent Router) Repository: Token Rate Limiting, Traffic Splitting & BackendSecurityPolicy](https://github.com/theagentrouter/agent-router)
- [Envoy Gateway: Kubernetes Gateway API Control Plane for Envoy Proxy](https://github.com/envoyproxy/gateway)
- [Envoy Gateway Documentation: External Authorization & SecurityPolicy](https://gateway.envoyproxy.io/docs/tasks/security/ext-auth/)
- [Higress: Cloud-Native AI Gateway Based on Envoy & Wasm Plugins](https://github.com/higress-group/higress)
- [LiteLLM: Unified OpenAI-Compatible Proxy & Multi-Provider Gateway](https://github.com/BerriAI/litellm)
- [Bifrost: High-Performance Go-Native Open-Source AI Gateway](https://github.com/maximhq/bifrost)
- [OpenAI Chat Completions Streaming API & stream_options Specification](https://platform.openai.com/docs/api-reference/chat/create)
- [Go Standard Library crypto/subtle & golang.org/x/sync/singleflight](https://pkg.go.dev/crypto/subtle)
