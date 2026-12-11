---
title: "56 | 大模型智能推理路由建设实战：KVCache感知前缀亲和路由与混合模型语义路由"
url: "https://johng.cn/ai/thousand-gpu-cluster/intelligent-inference-routing-kvcache-affinity-and-semantic-router-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/intelligent-inference-routing-kvcache-affinity-and-semantic-router-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-10"
description: "多副本推理若采用传统轮询转发会让前缀KV缓存命中率归零，所有简单请求无脑打向百亿旗舰模型更会导致算力成本翻倍。拆解KV缓存感知软亲和打分路由与ExtProc混合模型语义路由，落地Ubuntu 26.04实战与参考代码。"
keywords: ["千卡集群实战", "智能推理路由", "KVCache感知路由", "Prefix Caching", "会话保持策略", "Gateway API Inference Extension", "Endpoint Picker", "llm-d路由", "ZMQ缓存事件", "软亲和联合打分", "混合模型路由", "vLLM Semantic Router", "Envoy ExtProc", "模型分级降本", "Ubuntu 26.04实战"]
---

# 56 | 大模型智能推理路由建设实战：KVCache感知前缀亲和路由与混合模型语义路由

## 盲目轮询痛点与双层智能路由

![盲目轮询两大算力黑洞与双层接力智能路由全景：前缀缓存撕裂与旗舰算力空烧痛点及Envoy ExtProc语义路由接力KVCache感知端点选择](https://johng.cn/assets/images/image-d60e7c9f6aeb1e41a9cf0d8caf74a753.webp)

在前面的文章中，我们完成了南北向虚拟密钥鉴权、两阶段流式`Token`计费与跨池灰度分流。然而，当请求穿过鉴权层真正准备落向后端推理集群时，若依然沿用传统微服务的随机或轮询（`Round-Robin`）负载均衡，生产集群会立刻暴露出两处巨大的算力黑洞：

- **轮询打散彻底摧毁多轮对话与`Agent`前缀缓存**：一个部署了`8`个无状态[`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang)副本的推理服务，用户第`1`轮携带`20K`代码仓库背景落在`Pod-0`算出了热乎的`Prefix KV Cache`，第`2`轮追问被轮询甩到了显存空空的`Pod-3`——`Pod-3`被迫从头重算一遍`20K`提示词，令集群理论命中率骤降至`1/N`（仅`12.5%`），首字延迟（`TTFT`）居高不下；
- **全量流量无脑打向重型模型造成数倍算力浪费**：线上请求中往往有`40% ~ 60%`属于格式提取、简单摘要或常规闲聊，轻量`7B ~ 14B`模型即可在毫秒级给出满分回答；若不加甄别统统发往高成本的`72B / 671B`深度推理模型，不仅响应变慢，推理卡时成本更会翻升数倍。

为此，现代训推平台在网关与推理池之间构建了**“先选对模型梯队（混合模型语义路由）、再选准最优副本（`KVCache`感知亲和路由）”**的二级接力智能路由管线：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 24, "rankSpacing": 48, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    Req["<b>客户端统一请求</b><br/>model: auto-enterprise"]

    subgraph Stage1 ["<span style='white-space:nowrap'><b>第一级：混合模型语义路由</b>（vLLM Semantic Router · ExtProc）</span>"]
        direction TB
        subgraph PreRoute ["<span style='white-space:nowrap'><b>硬约束过滤与意图分级</b></span>"]
            direction LR
            Guard["<b>硬约束过滤</b><br/>PII 内网不出域 / 上下文窗口 / 模态"] --> Cls["<b>轻量意图与复杂度信号分类器</b><br/>毫秒级识别任务难度与成本档位"]
        end
        subgraph ModelPools ["<span style='white-space:nowrap'><b>按复杂度分流目标模型池</b></span>"]
            direction LR
            SmallPool["<b>轻量高速推理池（如 14B）</b><br/>承接简单抽取与日常问答"]
            LargePool["<b>旗舰深度推理池（如 72B / MoE）</b><br/>承接复杂代码推演与数学决策"]
            SmallPool ~~~ LargePool
        end
        PreRoute ==>|"<span style='white-space:nowrap'>简单抽取走轻量池 · 复杂推演走旗舰池</span>"| ModelPools
    end

    subgraph Stage2 ["<span style='white-space:nowrap'><b>第二级：集群内 KVCache 感知端点选择</b>（Kthena v1.1.0 Router / EPP）</span>"]
        direction LR
        Idx["<b>链式前缀块索引</b><br/>ZMQ KV 事件实时目录"] --> Score["<b>软亲和联合打分器</b><br/>平衡前缀命中收益 vs 排队积压与显存水位"] --> BestPod["<b>最佳推理目标 Pod</b><br/>命中热缓存且队列健康"]
    end

    Req ==>|"<span style='white-space:nowrap'>进入网关 ExtProc 语义决策</span>"| Stage1
    Stage1 ==>|"<span style='white-space:nowrap'>锁定逻辑模型池后下沉至集群内端点打分</span>"| Stage2

    classDef req fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A;
    classDef s1 fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef pool fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef s2 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef best fill:#ECFDF5,stroke:#059669,stroke-width:1.8px,color:#065F46;
    class Req req;
    class Guard,Cls s1;
    class SmallPool,LargePool pool;
    class Idx,Score s2;
    class BestPod best;

    style Stage1 fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style PreRoute fill:#FFFFFF,stroke:#CBD5E1,stroke-width:1px,color:#334155;
    style ModelPools fill:#FFFBEB,stroke:#FCD34D,stroke-width:1px,color:#92400E;
    style Stage2 fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

## KVCache感知前缀亲和路由设计

![KVCache感知前缀亲和路由演进光谱与防热点软亲和联合打分：Header一致性哈希至ZMQ精确目录演进及Fail-Open两步评分机制](https://johng.cn/assets/images/image-1-04581f530f454d1f4880946e227f251b.webp)

设计第`2`层集群内端点选择器（`Endpoint Picker, EPP`）之前，首先必须厘清一个极易混淆的概念：**业务数据库保存的会话聊天记录不等于推理引擎显存里的`Prefix KV Cache`**。客户端每次发来拼好历史的完整`messages`数组时，唯有当系统提示词、工具声明与历史轮次保持**严格字节级前缀一致**（切忌把每秒变动的当前时间戳塞在系统提示词最开头！），且请求被路由到曾经算过这段前缀的同一个`Pod`（其显存块尚未被`LRU`淘汰），才能真正省去`Prefill`计算。

### 会话保持与缓存感知的演进技术光谱

围绕如何将具备共同前缀的请求导向同一实例，工业界演化出由浅入深的演进路线：

| 路由技术路线 | 核心实现机制 | 特点与工程局限 | 适用场景边界 |
| :--- | :--- | :--- | :--- |
| **`Header`一致性哈希粘滞** | 对`x-session-id`或对话`ID`做`Rendezvous Hash`固定打向单`Pod` | 零状态开销；但**无法跨不同用户的公共长系统提示词/知识库文档共享前缀**，且大客户单会话并发易打爆单卡 | 常规双人短对话早期快速落地基线 |
| **近似前缀树路由** | 网关侧按块切分输入文本维护带`TTL`的近似`Radix / Hash`路由树 | 无需侵入引擎内部即可识别跨会话公共前缀；但网关淘汰时机与底层`GPU`真实显存驱逐存在轻微偏差 | 多租共享长提示词与`RAG`中等规模池 |
| **`ZMQ KV Events`精确目录** | 引擎（如[`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang)）实时通过[`ZeroMQ`](https://github.com/zeromq/libzmq)广播物理块存入与驱逐事件（`BlockStored / BlockRemoved`），路由器（如[`Kthena Router`](https://github.com/volcano-sh/kthena) / [`llm-d`](https://github.com/llm-d/llm-d)）维护全局精确视图 | **集群前缀块定位`100%`精准**，支持跨会话任意粒度公共前缀复用 | **长上下文`Agent`高频循环与核心大集群生产首选** |

### 软亲和联合打分：防止热点缓存实例排队崩塌

在生产环境中，**绝对不能执行“只要某台`Pod`有缓存就死磕到底”的硬亲和路由**！试想某份热门公司制度文档的`KV Cache`恰好驻留在`Pod-1`上，瞬间涌入`200`个员工同时针对该文档提问——若全部硬塞给`Pod-1`，第`200`个请求排队等上`15`秒的代价，早已远远超过发往空闲`Pod-2`花`0.4`秒重算一遍`Prefill`的开销！

因此，高可靠`EPP`路由器遵循**“硬过滤兜底 + 多信号归一化软亲和打分（`Fail-Open Soft Affinity`）”**两步决策：
1. **第一阶段（硬门禁剔除）**：剔除健康探针未就绪、未加载目标模型/`LoRA`适配器、或等待队列已触及雪崩水位线（如`waiting > 32`且`kv_usage > 96%`）的过载副本（若全池均过载则自动降级进入最小负载兜底）；
2. **第二阶段（联合评分选优）**：对候选实例综合计算前缀块命中率`H_i`（取值`[0, 1]`）、归一化排队空闲度`1 - Q_i`与显存剩余裕度`1 - M_i`：

```text
Score_i = w_cache × H_i + w_queue × (1 - Q_i) + w_mem × (1 - M_i)
```

工程推荐默认权重配比为`w_cache = 3.0, w_queue = 2.5, w_mem = 1.5`——当`Pod-1`轻载时，高前缀命中率`H_1`使其稳拿最高分；一旦`Pod-1`排队积压`Q_1`飙升，空闲副本凭借满额的`1 - Q_2`得分自然胜出接管溢出流量，自动在集群内培育出第二个热缓存副本。

## 混合模型语义路由架构设计

![混合模型语义路由解耦架构与先合规后分级决策：Envoy ExtProc双向gRPC控数解耦、PII内网锁死与复杂度大小模型分级降本收益](https://johng.cn/assets/images/image-2-be15a2e38fcc8da9b613f12107718930.webp)

在进入单池`EPP`选副本之前，第`1`层**混合模型语义路由（如[`vLLM Semantic Router`](https://github.com/vllm-project/semantic-router)）**通过[`Envoy External Processing`](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/ext_proc_filter)（`ExtProc`双向`gRPC`流协议）挂载在数据面旁路，遵循**“先硬约束合规、再多因子选模”**原则完成毫秒级模型分诊：

1. **信号提取与安全约束前置（`Constrain First`）**：利用极轻量的[`ModernBERT`](https://github.com/AnswerDotAI/ModernBERT) / `CPU`嵌入分类器在`5 ~ 15ms`内并行提取输入文本的领域类别、推理复杂度得分以及是否包含企业私密代码/个人敏感信息（`PII`）。一旦命中`PII`信号，硬约束规则直接锁死**仅允许路由至机房内网私有化模型池**，严禁外溢至任何公有云兜底通道。
2. **复杂度驱动的大小模型动态分流（`Optimize Second`）**：对常规文本润色、意图分类与简单翻译自动改写`x-selected-model`指向低成本高吞吐小模型池；仅当复杂度评分突破推理阈值（如多步数学证明、跨文件架构重构或复杂工具规划）时，才精准导向旗舰深度推理池，实测可在综合评测准确率损耗`< 1%`的前提下节省`35% ~ 55%`的总推理算力消耗。

## 实战部署与亲和打分参考实现

### Ubuntu 26.04开启vLLM缓存事件与语义路由配置

在`Ubuntu 26.04 LTS`推理集群中，为[`vLLM`](https://github.com/vllm-project/vllm)实例开启`ZMQ KV Cache`实时事件广播，并配置[`Kubernetes Gateway API Inference Extension`](https://github.com/kubernetes-sigs/gateway-api-inference-extension)（`InferencePool`）与[`vLLM Semantic Router`](https://github.com/vllm-project/semantic-router)规则示例如下：

```yaml
# inference-pool-and-semantic-config.yaml —— 开启 KV 事件广播的推理池声明与语义路由策略示例
apiVersion: inference.networking.x-k8s.io/v1alpha2
kind: InferencePool
metadata:
  name: qwen25-72b-pool
  namespace: ws-infer-prod
spec:
  targetPortNumber: 8000
  selector:
    app: qwen25-72b-fp8-infer
  extensionRef:
    name: kv-aware-epp-service # 指向集群内部署的多信号 KV 感知 Endpoint Picker gRPC 服务
---
# vLLM 容器启动附加参数（实时向 EPP 订阅端推送物理 KV 块存入与淘汰事件）：
# --enable-prefix-caching
# --kv-events-config '{"enable_kv_cache_events":true,"publisher":"zmq","endpoint":"tcp://*:5557"}'
---
# semantic-router-rules.yaml —— vLLM Semantic Router 复杂度与合规分级选模策略片段
version: "v0.3"
default_model: "qwen2.5-14b-instruct"
categories:
  - name: "complex_coding_and_math"
    complexity_threshold: 0.72
    target_model: "qwen2.5-72b-instruct"
  - name: "routine_summarization"
    complexity_threshold: 0.35
    target_model: "qwen2.5-14b-instruct"
guardrails:
  pii_protection:
    enabled: true
    action: "force_intranet_pool" # 检测到敏感字段强制锁定内网自建算力池
```

在`Ubuntu 26.04 LTS`终端核验`EPP`服务与`Prefix Cache`命中率提升效果：

```bash
kubectl apply -f inference-pool-and-semantic-config.yaml

# 观察经过智能路由后的真实 Token 级前缀缓存命中率 (cached_tokens / prompt_tokens)
kubectl logs -n ai-gateway-system deploy/kv-aware-epp --tail=30 | grep "selected_endpoint"
```

### 多信号KVCache软亲和端点选择器参考代码

下面给出大仓`apps/backend/internal/service/aigateway/epp`子模块中，基于链式分块哈希前缀匹配与负载水位联合打分选出最佳推理`Pod`的**核心`Go`参考实现**：

```go
// apps/backend/internal/service/aigateway/epp/kv_picker_ref.go —— KVCache 前缀命中与负载水位联合软亲和选择器参考示例
package epp

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
)

const tokenChunkChars = 64 // 按固定字符窗近似对齐引擎 16-Token 物理块粒度

type PodEndpointState struct {
	PodIP         string
	Healthy       bool
	WaitingReqs   int     // 当前排队等待请求数
	KVCacheUsage  float64 // 0.0 ~ 1.0 显存 KV 占用率
	CachedHashes  map[uint64]struct{}
}

// ComputeChainedBlockHashes 计算严格依赖前序上下文的链式前缀块哈希序列
func ComputeChainedBlockHashes(modelSalt, prompt string) []uint64 {
	if len(prompt) == 0 {
		return nil
	}
	blocks := make([]uint64, 0, len(prompt)/tokenChunkChars+1)
	var parentHash uint64
	for off := 0; off < len(prompt); off += tokenChunkChars {
		end := min(off+tokenChunkChars, len(prompt))
		h := sha256.New()
		_ = binary.Write(h, binary.LittleEndian, parentHash)
		_, _ = h.Write([]byte(modelSalt))
		_, _ = h.Write([]byte(prompt[off:end]))
		sum := h.Sum(nil)
		cur := binary.LittleEndian.Uint64(sum[:8])
		blocks = append(blocks, cur)
		parentHash = cur
	}
	return blocks
}

// PickOptimalPod 执行过载硬过滤与“前缀命中 + 队列空闲 + 显存余量”多信号联合评分
func PickOptimalPod(modelSalt, prompt string, pods []PodEndpointState) (string, error) {
	prefixBlocks := ComputeChainedBlockHashes(modelSalt, prompt)

	// 1. 第一阶段：过滤不健康副本，优先收集未触及过载红线 (waiting<=32 && kv<=0.95) 的健康候选集
	candidates := make([]PodEndpointState, 0, len(pods))
	fallback := make([]PodEndpointState, 0, len(pods))
	for _, p := range pods {
		if !p.Healthy {
			continue
		}
		fallback = append(fallback, p)
		if p.WaitingReqs <= 32 && p.KVCacheUsage <= 0.95 {
			candidates = append(candidates, p)
		}
	}
	if len(candidates) == 0 {
		candidates = fallback // Fail-Open 兜底：全池高负载时退回全量健康副本中挑最轻者
	}
	if len(candidates) == 0 {
		return "", fmt.Errorf("no healthy inference pod available")
	}

	// 2. 第二阶段：按连续匹配的最长公共前缀块比例与实时负载水位联合打分
	bestIP := candidates[0].PodIP
	bestScore := -1e9
	for _, p := range candidates {
		matched := 0
		for _, blk := range prefixBlocks {
			if _, ok := p.CachedHashes[blk]; !ok {
				break // 前缀注意力依赖严格连续匹配，首处断裂后续块即无法直接复用
			}
			matched++
		}
		hitRatio := 0.0
		if len(prefixBlocks) > 0 {
			hitRatio = float64(matched) / float64(len(prefixBlocks))
		}
		queueNorm := min(float64(p.WaitingReqs)/32.0, 1.0)
		score := 3.0*hitRatio + 2.5*(1.0-queueNorm) + 1.5*(1.0-p.KVCacheUsage)
		if score > bestScore {
			bestScore = score
			bestIP = p.PodIP
		}
	}
	return bestIP, nil
}
```

## 总结

研发大模型智能推理路由系统，本质上是用毫秒级的控制面算力换取后端昂贵`GPU`集群成倍的有效吞吐与成本收益：

1. **建立“语义选模 + 缓存选点”双层接力架构**：先由[`Envoy ExtProc`](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/ext_proc_filter)混合模型语义路由遵循“合规约束先行、复杂度分级在后”将流量精准分诊至合适尺寸的模型池，再由集群内`EPP`选出最优副本。
2. **坚持前缀连续哈希与`Fail-Open`软亲和联合评分**：引导上游应用保持系统提示词前缀稳定，利用[`ZMQ`](https://github.com/zeromq/libzmq) `KV Events`或链式块索引追踪热缓存分布，并通过融合排队深度与显存水位的软亲和打分彻底规避单点热点排队雪崩。
3. **以真实`Token`命中率与`TTFT`尾延迟闭环度量效果**：拒绝仅看粗粒度的会话粘滞率，持续围绕`cached_tokens / prompt_tokens`比例与`P95 TTFT`下降幅度迭代路由权重。

## 参考资料

- [Kubernetes Gateway API Inference Extension: Endpoint Picker (EPP) Architecture](https://github.com/kubernetes-sigs/gateway-api-inference-extension)
- [llm-d: Kubernetes-Native Distributed LLM Inference & KV-Cache Aware Routing](https://github.com/llm-d/llm-d)
- [CNCF Volcano Kthena Router: KV-Cache Aware Inference Routing](https://github.com/volcano-sh/kthena)
- [vLLM Semantic Router Official Architecture & Envoy ExtProc Integration](https://github.com/vllm-project/semantic-router)
- [ModernBERT: Smarter, Better, Faster, Longer Encoder-Only Model](https://github.com/AnswerDotAI/ModernBERT)
- [vLLM Prefix Caching & ZeroMQ KV Cache Events Design Guide](https://docs.vllm.ai/en/latest/design/prefix_caching.html)
