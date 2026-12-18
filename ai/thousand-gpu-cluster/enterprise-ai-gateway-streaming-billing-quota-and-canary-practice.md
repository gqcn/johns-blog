---
title: "66 | 企业级AI网关流式治理：多租虚拟密钥、两阶段Token计费与合规回流"
url: "https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/enterprise-ai-gateway-streaming-billing-quota-and-canary-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-15"
description: "传统七层网关按QPS限流难防长上下文刷爆预算，流式断连未透传更会让显卡空烧废词并暗藏隐私外泄风险。对比主流AI网关方案，拆解多租虚拟密钥、两阶段Token预扣冲正、首包前重试、断连级联取消及PII脱敏回流实现。"
keywords: ["千卡集群实战", "企业级AI网关", "Envoy AI Gateway", "Higress网关", "LiteLLM与Bifrost", "虚拟API Key", "SSE流式代理", "两阶段Token计费", "配额预扣与对账", "缓存命中折扣", "客户端断连止损", "首包前安全重试", "多版本金丝雀灰度", "PII隐私脱敏护栏", "Badcase飞轮回流", "Ubuntu 26.04实践"]
---

# 66 | 企业级AI网关流式治理：多租虚拟密钥、两阶段Token计费与合规回流

## 传统网关错配与主流方案对比

![传统网关流式错配痛点与三层AI网关架构边界：四大流式Token错配硬伤及边缘接入、企业AI治理与集群内推理池路由三层协同分工](https://johng.cn/assets/images/image-fb6af02d77a456ead87c77327c58adeb.webp)

在前面三篇建成了高弹性的无状态与`PD`分离推理服务池后，平台需要将这些模型能力通过标准`OpenAI / Anthropic`兼容协议统一开放给公司内数十个业务应用与研发团队调用。

### 传统七层网关的四类流式错配

如果在推理池前面仅仅挡一层传统的[`NGINX`](https://nginx.org/)或常规微服务`API`网关，生产环境立刻就会暴露出四类致命错配：

- **按`QPS`限流彻底失效**：一条携带`100K`长文档的请求消耗的`Prefill`算力与`KV Cache`显存，顶得上`1000`条简短问候；只限每秒请求数（`RPS`）而不限每分钟`Token`吞吐（`TPM`），几十个并发大包就能瞬间打挂整组推理池；
- **`SSE`长连接流式输出导致事后记账击穿预算**：大模型采用`Server-Sent Events`（`SSE`）持续数十秒逐词吐出响应，直到最后一条`data: [DONE]`前的`usage`块才能拿到精确消耗——若不做准入期前置预冻结，异常死循环脚本可在余额归零前并发透支数百万`Token`；
- **客户端断连未级联取消导致后端`GPU`空烧废词**：用户在前端点击“停止生成”或客户端超时断开连接后，若代理层响应缓冲阻塞未及时向下游引擎传播`Context Cancel`，后端显卡仍会默默算完数千个无人接收的`Token`；
- **盲目超时重试与隐私裸奔风险**：在已向客户端吐出前`50`个词后若触发传统无状态重试，新实例重头生成的句子会直接拼接在半截旧文本后面造成线上报文污染；且内部代码或客户个人隐私（`PII`）若未经脱敏直发外部兜底模型或明文落盘日志，极易触发合规事故。

### 四大主流开源AI网关路线深度对比

![主流开源AI网关选型对比与大仓六大核心功能矩阵：Envoy AI Gateway、Higress、LiteLLM与Bifrost对比及数据控制双层协同架构](https://johng.cn/assets/images/image-1-63629b6762006eca9092cac91416ec25.webp)

围绕在本栏目开篇[四层协同架构](https://johng.cn/ai/thousand-gpu-cluster/inference-and-ai-gateway-architecture-and-capability-matrix)中定位的**第`1`层企业级`AI`治理网关**，开源社区主要分化出云原生数据面扩展与独立代理服务四条主流路线：

![Envoy AI Gateway企业级双层路由参考架构：第一层统一处理跨云与自建模型的上游凭证托管、基于Token的精细限流、可观测审计与故障回退，第二层深入Kubernetes集群内部协同推理池路由](https://johng.cn/assets/images/image-1-5a271a8f3de65daf8e7cac4055c75604.webp)

| 评估维度 | **[`Envoy AI Gateway`](https://github.com/theagentrouter/agent-router)** | **阿里云[`Higress`](https://github.com/higress-group/higress)** | **[`LiteLLM Proxy`](https://github.com/BerriAI/litellm)** | **[`Bifrost`](https://github.com/maximhq/bifrost)** (`Go`) |
| :---: | :--- | :--- | :--- | :--- |
| **底层技术底座** | `C++` [`Envoy Proxy`](https://github.com/envoyproxy/envoy) + [`Kubernetes Gateway API`](https://gateway-api.sigs.k8s.io/) + `Go` [`ExtProc`](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/ext_proc_filter) | `Envoy` + [`Istio`](https://github.com/istio/istio)控制面 + `Wasm`插件链 | `Python` [`FastAPI`](https://github.com/fastapi/fastapi)异步代理服务 | 纯`Go`编译型高性能轻量网关 |
| **流式并发与延迟开销** | **极低（亚毫秒级流式转发，万级长连接稳健）** | **低**（现成`AI Wasm`插件丰富开箱即用） | 中高（高并发`SSE`受`Python GIL`与序列化拖累明显） | **极低**（微秒级开销，易于嵌入`Go`技术栈） |
| **云原生声明式契合度** | **高（原生`AIGatewayRoute`标准`CRD`生态）** | 高（兼容`Ingress`与`Gateway API`） | 偏弱（依赖独立配置文件与关系库） | 中等（适合作为`SDK`或大仓内嵌代理二次开发） |
| **适用场景定位** | **高并发云原生智算集群的南北向数据面转发网关** | **偏好`Wasm`快速拼装内容安全插件的团队** | **百种外部厂商协议快速适配与早期内部原型验证** | **大仓`Go`控制面内嵌轻量计费代理或自定义网关内核** |

在大仓（`Monorepo`）落地中，采用**`Envoy AI Gateway`承载高并发数据面协议转发、声明式灰度与`TPM`流控，同时由大仓`apps/backend/internal/service/aigateway`模块（`Go 1.24+` + `MySQL`）统一收口多租虚拟密钥、两阶段预算账本与合规回流**的控数分离组合。

## 多租虚拟密钥鉴权与模型环境隔离

衔接[训推平台多租户与配额治理](https://johng.cn/ai/thousand-gpu-cluster/multi-tenant-rbac-and-volcano-quota-governance)定义的“业务应用开发者（零集群权限，仅凭虚拟密钥消费`API`）”角色边界，`consumer-auth`子模块构建了严格的凭证隔离机制：

1. **仅存单向`SHA-256`摘要的`sk-plat-*`虚拟密钥体系**：各工作空间的应用负责人在控制台自助创建绑定具体微服务或`Agent`应用的虚拟密钥（格式如`sk-plat-<prefix8>-<random32>`）。明文密钥仅在签发瞬间弹窗展示一次，数据库仅持久化`key_prefix`（用于检索定位）与`sha256(full_key)`摘要（网关内存通过`LRU + ConstantTimeCompare`在微秒级完成鉴权），彻底杜绝数据库备份泄露或上游商业云`AK/SK`散落在数十个业务代码仓的隐患。
2. **三维细粒度访问护栏（模型白名单 + 上下文窗口上限 + 环境路由标签）**：每把虚拟密钥精确绑定：① 允许调用的逻辑模型集合（如办公助手密钥仅获授`qwen-14b-fast`，无权调用高成本`671b-reasoning`池）；② 最大单次输入上下文`max_input_tokens`硬封顶（防止测试脚本误传整本日志打爆显存）；③ 环境隔离标签（`staging`密钥自动引流至灰度测试池，`prod`密钥锁定高可用生产池），支持泄漏时秒级吊销或平滑双钥过渡轮换。

## 两阶段Token流式计费与容错灰度

![两阶段Token流式对账闭环与三项容错灰度原则：预冻防穿仓、零缓冲SSE透传与尾帧实结退差、三项计量细节及首包前重试与断连取消](https://johng.cn/assets/images/image-2-b5417ff022a688e0cf54d36e5239189b.webp)

### 两阶段Token配额预扣与尾帧冲正闭环

针对`SSE`流式响应在结束前无法得知实际生成长度的痛点，`token-billing`子模块摒弃“仅事后记账”，实施严格的**两阶段配额预留与实结冲正（`Pre-Reserve & Post-Reconcile`）**：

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

工程落地中需把控三项关键细节：
1. **幂等改写注入`stream_options: {"include_usage": true}`**：许多业务`SDK`发起`stream: true`请求时默认漏传该字段，导致后端`vLLM / SGLang`不在尾帧输出精确`usage`块；网关转发前必须在请求体中自动补齐。
2. **未传`max_tokens`时的安全默认预冻封顶**：若客户端未传`max_tokens`，切忌直接按模型`128K`最大窗口全额冻结（否则并发十几条请求就会把租户预算锁死），而应按路由策略预设的合理默认封顶值（如`4096 Token`）预冻，流式超冻时动态增量续冻。
3. **提取`cached_tokens`兑现前缀缓存折扣并输出`FinOps`流水**：从尾帧提取`prompt_tokens_details.cached_tokens`独立入账（如按未命中输入`20%`折算），既激励业务团队保持系统提示词前缀稳定，又为下一节[智算FinOps单百万Token成本穿透归因](https://johng.cn/ai/thousand-gpu-cluster/ai-cluster-finops-gpu-hour-metering-idle-governance-and-token-cost-accounting)提供精确数据源。

### 首包前安全重试、断连级联取消与逻辑模型灰度

- **重试与跨池降级严限“首字节刷出之前（`Before First SSE Chunk`）”**：若主推理池返回`502 / 503`或首包建连超时，网关可透明重试或降级至备用池；一旦`HTTP 200`且首个`SSE`分块已写入客户端，严禁静默重试，遇异常直接附加标准错误帧闭合流并按已吐块数兜底冲正。
- **客户端断连毫秒级级联取消（`Context Cancellation Propagation`）**：将下游`HTTP`请求的`Context`直接绑定至发往推理引擎的上游连接——只要客户端断开`TCP`，网关在数毫秒内中断上游流，触发`vLLM / SGLang`在下一个迭代步立即回收该请求占用的全部`PagedAttention KV Block`。
- **基于逻辑模型名的无感金丝雀灰度**：业务方代码固定请求逻辑模型名（如`qwen-enterprise-chat`），运维人员结合前一篇的`ServingGroup`原子部署，在网关层按`90:10`权重或指定灰度`Header`热更新后端推理池流量比例，全程业务方零改代码。

## 双向PII合规护栏与Badcase飞轮回流

![企业级AI网关多租虚拟密钥SHA-256摘要鉴权与三维访问护栏、双向PII敏感隐私脱敏拦截与线上Badcase数据评测双飞轮回流机制](https://johng.cn/assets/images/image-4cc8e29ed8c2ba3183c51c9beec2ad7f.webp)

作为企业生成式流量进出的唯一咽喉，网关在末端同步承担**合规防泄漏**与**线上数据飞轮采集**两项高价值职责：

1. **双向`PII`敏感隐私脱敏与流式违规截断（`guardrails`）**：
   - **入向请求防护**：当路由策略允许在极端高峰期溢出至外部商业公有云`API`，或准备将对话归档至日志库前，网关内置轻量正则校验和与实体识别器实时扫描手机号、身份证、银行卡、`AK/SK`密钥及内部源码特征，支持直接`400`阻断或替换为`<PII_PHONE_1>`双向占位符；
   - **出向流式滑动窗口审查**：针对面向公众的`C`端应用，旁路异步滑动窗口检测输出词流，一旦命中高危越狱或涉政暴恐红线，立即主动掐断上游连接并推送标准合规拒答尾帧。
2. **线上脱敏`Badcase`自动反哺数据与评测双飞轮（`flywheel`）**：网关按[`OpenTelemetry GenAI`](https://github.com/open-telemetry/semantic-conventions-genai)标准语义记录每次调用的租户、`TTFT / TPOT`与缓存命中率（底层跨组件链路追踪详见后续集群监控与追踪专章）；同时，当捕获到**用户前端显式点踩（`Thumbs-Down`）、`30`秒内同会话连续重试改写`Prompt`、结构化`JSON / Tool Call`解析失败或触发安全护栏拦截**的四类高价值困难样本时，异步Worker自动完成`PII`不可逆脱敏后双路投递——一路推入[AI数据处理平台](https://johng.cn/ai/thousand-gpu-cluster/ai-data-processing-platform-architecture-and-recipe-governance)的[`Argilla`](https://github.com/argilla-io/argilla)专家精修队列转化为下一版`SFT / DPO`增量语料，一路推入[独立评测平台](https://johng.cn/ai/thousand-gpu-cluster/model-business-evaluation-blind-testing-llm-judge-and-red-teaming)扩充私域回归盲测集。

## 网关流控部署与流式对账参考代码

### Ubuntu 26.04环境Envoy AI Gateway流控与灰度清单

在已安装[`Envoy Gateway`](https://github.com/envoyproxy/gateway)与[`Envoy AI Gateway`](https://github.com/theagentrouter/agent-router)控制器的`Ubuntu 26.04 LTS`集群中，下发绑定租户级`TPM`限流与`90:10`双版本金丝雀灰度的`AIGatewayRoute`配置清单：

```yaml
# envoy-ai-gateway-route.yaml —— 声明式逻辑模型金丝雀灰度与租户级 Token 速率限制配置清单
apiVersion: aigateway.envoyproxy.io/v1alpha1
kind: AIGatewayRoute
metadata:
  name: enterprise-llm-route
  namespace: ai-gateway-system
spec:
  parentRefs:
    - name: main-ai-gateway
      kind: Gateway
      group: gateway.networking.k8s.io
  rules:
    - matches:
        - headers:
            - { type: Exact, name: x-ai-eg-model, value: qwen-enterprise-chat }
      # 按 90:10 权重将逻辑模型平滑灰度分流至两套无状态推理服务组后端
      backendRefs:
        - { name: qwen25-72b-v1-svc, namespace: ws-infer-prod, weight: 90 }
        - { name: qwen25-72b-v2-canary-svc, namespace: ws-infer-prod, weight: 10 }
  llmRequestCosts:
    - metadataKey: llm_total_token
      type: TotalToken
---
apiVersion: gateway.envoyproxy.io/v1alpha1
kind: BackendTrafficPolicy
metadata:
  name: tenant-tpm-ratelimit
  namespace: ai-gateway-system
spec:
  targetRefs:
    - { group: gateway.networking.k8s.io, kind: Gateway, name: main-ai-gateway }
  rateLimit:
    type: Global
    global:
      rules:
        - clientSelectors:
            - headers: [{ name: x-tenant-workspace, type: Distinct }]
          limit:
            requests: 600000 # 单工作空间每分钟最高允许消耗 600,000 Tokens (TPM)
            unit: Minute
          cost:
            response:
              from: Metadata
              metadata:
                namespace: io.envoy.ai_gateway
                key: llm_total_token
```

在`Ubuntu 26.04 LTS`终端应用规则并发起`SSE`流式请求核验：

```bash
kubectl apply -f envoy-ai-gateway-route.yaml

curl -N http://gateway.ai.internal/v1/chat/completions \
  -H "Authorization: Bearer sk-plat-teamA-98f2..." \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen-enterprise-chat","stream":true,"messages":[{"role":"user","content":"简述PagedAttention核心收益"}]}'
```

### 流式SSE预扣对账与断连级联取消参考代码

下面给出大仓`apps/backend/internal/service/aigateway/stream_meter_ref.go`中，实现虚拟密钥`SHA-256`常量时间核验、两阶段`Token`预冻冲正、零缓冲逐帧`Flush`以及客户端断连自动级联取消上游推理的**核心`Go 1.24+`参考实现**：

```go
// apps/backend/internal/service/aigateway/stream_meter_ref.go —— 虚拟密钥核验、两阶段 Token 对账与断连止损 SSE 代理参考示例
package aigateway

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

type VirtualKeyRecord struct {
	WorkspaceID   string
	KeyHashHex    string // 数据库仅存储完整虚拟密钥的 SHA-256 十六进制摘要
	AllowedModels map[string]struct{}
}

// VerifyVirtualKeyConstantTime 执行防时序侧信道攻击的虚拟 API Key 摘要鉴权与模型白名单校验
func VerifyVirtualKeyConstantTime(rawBearerKey, targetModel string, rec VirtualKeyRecord) bool {
	sum := sha256.Sum256([]byte(rawBearerKey))
	gotHex := hex.EncodeToString(sum[:])
	if subtle.ConstantTimeCompare([]byte(gotHex), []byte(rec.KeyHashHex)) != 1 {
		return false
	}
	_, allowed := rec.AllowedModels[targetModel]
	return allowed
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

企业级`AI`网关流式治理模块将裸露的推理引擎收口为安全、可计量、可灰度、可回流的统一南北向门户：

1. **以单向摘要虚拟密钥与三维白名单隔离业务消费方**：服务端仅保存`sk-plat-*`的`SHA-256`摘要并绑定模型白名单、上下文封顶与环境标签，让数十个业务团队零集群权限安全调用。
2. **用“前置预冻 + 尾帧实结”与断连级联取消堵死算力漏洞**：强制注入`include_usage`，准入前预冻安全额度，流毕独立提取`cached_tokens`精准冲正，断连毫秒级透传`Context Cancel`回收显存，并严守首包前重试红线。
3. **闭合双向`PII`合规护栏与线上`Badcase`数据飞轮**：拦截敏感机密外泄，同时将脱敏后的真实困难交互自动反哺至数据处理精修台与独立评测盲测库。

当请求顺利穿过网关鉴权与配额预冻后，最后一跳也是决定全局性价比最关键的一跳便是：**“该把这条请求派给大池还是小池？在目标模型池的十几个无状态副本中，究竟哪一个`Pod`显存里正揣着热乎的前缀`KV Cache`且队列不拥堵？”**下一篇我们将收官推理与网关栏目，深入拆解**大模型智能推理路由模块**。

## 参考资料

- [Envoy AI Gateway (Agent Router) Repository: Token Rate Limiting & Traffic Splitting](https://github.com/theagentrouter/agent-router)
- [Envoy Gateway: Kubernetes Gateway API Control Plane for Envoy Proxy](https://github.com/envoyproxy/gateway)
- [Higress: Cloud-Native AI Gateway Based on Envoy & Wasm Plugins](https://github.com/higress-group/higress)
- [LiteLLM: Unified OpenAI-Compatible Proxy & Multi-Provider Gateway](https://github.com/BerriAI/litellm)
- [Bifrost: High-Performance Go-Native Open-Source AI Gateway](https://github.com/maximhq/bifrost)
- [OpenTelemetry Semantic Conventions for Generative AI (GenAI)](https://github.com/open-telemetry/semantic-conventions-genai)
- [OpenAI Chat Completions Streaming API & stream_options Specification](https://platform.openai.com/docs/api-reference/chat/create)
