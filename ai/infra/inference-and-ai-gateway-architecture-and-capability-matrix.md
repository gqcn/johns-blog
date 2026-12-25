---
title: "61 | 推理与网关架构设计：端到端请求链路、全栈开源选型与核心功能矩阵"
url: "https://johng.cn/ai/infra/inference-and-ai-gateway-architecture-and-capability-matrix"
markdown_url: "https://johng.cn/ai/infra/inference-and-ai-gateway-architecture-and-capability-matrix.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-10-27"
updated: "2026-11-02"
description: "在线生产流量若混淆离线共享网盘边界或割裂网关治理与后端引擎，极易引发冷启动雪崩、长连接超刷及容量配置失准。自顶向下绘出入口网关至无状态推理池全链路架构，厘清五层开源选型、双域功能矩阵与Released准入基线回填实现。"
keywords: ["千卡集群实战", "推理服务架构", "企业级AI网关", "端到端请求链路", "无状态推理底座", "Released准入门禁", "vLLM与SGLang选型", "Kthena与Dynamo", "Envoy AI Gateway", "智能推理路由", "KVCache亲和调度", "混合模型语义路由", "线上数据飞轮", "Monorepo大仓模块", "Model Card回填", "AI生产流量治理"]
---

# 61 | 推理与网关架构设计：端到端请求链路、全栈开源选型与核心功能矩阵

## 在线生产核心矛盾与无状态底线

![在线大模型生产推理纯无状态底线、上游准入与下游反馈契约边界及自顶向下四层端到端业务请求流向全景](https://johng.cn/assets/images/image-ada5d7a5a793bfef74ee623b5ceb0ef7.webp)

当候选模型通过上一节[模型评测与安全准入平台](https://johng.cn/ai/infra/ai-platform-engineering/model-evaluation-and-safety-platform)的能力基准、安全红队、防注水私域盲测与`Goodput`阶梯容量标定，并在统一`AI`资产中心正式晋升为`Released`不可变制品后，大模型生命周期便从“离线实验与批处理工厂”跨越至`7×24`小时直面终端用户与企业应用的**在线生产推理与流量治理战场（大仓`apps/backend/internal/service/inference`与`aigateway`模块）**。

与挂载`XSKY MeshFS`高速共享网盘运行长周期批任务的开发训练态相比，在线生产流量具有截然不同的工程约束与架构矛盾：

1. **严守“零跨节点共享网盘挂载”的纯无状态（`Stateless`）底线**：在线推理面临早晚峰突发弹性扩容，若数十个新增推理实例同时通过并行文件系统直接读取百`GB`模型权重，不仅会引爆元数据锁竞争拖慢首字响应，更会将训练侧实验脚本的异常`I/O`抖动直接传导至线上核心生产服务；
2. **南北向长连接`SSE`治理与底层显存物理状态的深度咬合**：大模型采用`Server-Sent Events`（`SSE`）持续数十秒逐词吐出响应，且多轮对话强依赖特定`Pod`显存中的`Prefix KV Cache`分页块——若网关层与后端推理池割裂，按传统`QPS`限流与随机轮询转发，既防不住`100K`长上下文刷穿算力预算，也会将集群前缀缓存命中率彻底归零；
3. **上线准入、在线运营与数据回流闭环的正交分工**：推理与网关模块绝不重复建设模型题库评测或硬件折旧分账，必须与上游`asset / eval`及下游`finops / dataops`保持清晰的单向契约交接。

为此，整个在线推理与`AI`网关体系严守四条**上下游系统边界**：
- **上游准入输入**：部署接口强制校验仅接受`asset`模块中处于`Released`态的[`Safetensors`](https://github.com/safetensors/safetensors)不可变模型版本，并自动读取`eval`模块在准入压测阶段签发的`CertifiedMaxQPS`与`Model Card`并行配置基线；
- **下游成本核算输出**：`aigateway`实结的租户级未命中输入、缓存命中输入与生成输出`Token`明细实时汇入下一节[共享推理Token成本穿透归因](https://johng.cn/ai/infra/inference-token-cost-attribution-idle-allocation-and-finops-governance)，耦合推理池卡时算出单百万`Token`真实硬件成本；
- **线上数据飞轮回流**：网关捕获的用户点踩、高频重试与触发降级的真实困难会话（`Badcase`），经`PII`敏感隐私脱敏后自动回流至[AI数据处理平台](https://johng.cn/ai/infra/ai-platform-engineering/data-processing-platform)精修队列与`eval`私域回归盲测集。

## 端到端业务请求流向与四层架构

很多初接触大模型基础设施的工程师容易困惑：*“`AI`网关、语义路由、`KVCache`路由、`PD`分离编排与`vLLM`引擎之间究竟是谁调用谁？”*在深入各子模块底层细节前，我们先站在**一条真实线上业务请求自顶向下的完整生命轨迹**视角，立住全局四层协同架构坐标：

![在线业务请求从边缘接入、企业级AI治理网关、双层接力智能路由到无状态弹性推理池的四层端到端流向、跨层回传信号以及从最小生产闭环到规模化进阶的工程建设顺序](https://johng.cn/assets/images/image-3-33565d6fc4415465279c70d42c7d4b4f.webp)

看清这张从上至下的业务请求全景图后，本栏目的**章节阅读与建设顺序**便一目了然：虽然线上流量是“从网关流向引擎”，但网关层的两阶段`Token`计量、`cached_tokens`缓存折扣与断连释放显存均建立在底层推理引擎的分页显存与自回归机制之上；而站在企业真实落地视角，只要完成单机无状态推理部署，对外开放服务的第一天就需要接入`AI`网关收口鉴权、计费与合规，且后续灰度切流与摘流自愈同样依赖网关配合。因此，后续专章兼顾因果依赖与演进节奏，按**“先以引擎调优 → 无状态单机部署 → 企业级流式`AI`网关跑通`0`到`1`最小生产闭环，再向多机`PD`分离 → 弹性无损缩容 → 灰度发布与假死自愈 → 双层智能路由完成`1`到`N`规模化进阶”**的顺序递进，既消除前置概念倒挂，又贴合一线团队的实际建设路径。

## 五层开源方案选型与集成策略

![推理服务与AI网关从单实例引擎到双层智能路由的五层开源技术栈横向选型对比与本架构落地收敛方案](https://johng.cn/assets/images/image-1-f2b2261c1dadb4790f621a33cdec9ed7.webp)

围绕从底层单卡执行内核到顶层南北向流量网关的完整技术栈，开源社区各层级主流项目的能力权衡与平台集成定位如下：

| **能力技术层级** | 主流开源方案与核心特性 | 集成策略与选型定位 |
| :---: | :--- | :--- |
| **单实例与多卡推理引擎** | • **[`vLLM`](https://github.com/vllm-project/vllm)**：首创`PagedAttention`与异步流水线调度，新模型日级同步、异构芯片生态广<br/>• **[`SGLang`](https://github.com/sgl-project/sglang)**：首创`RadixAttention`前缀树与零开销调度器，在多轮`Agent`、结构化约束解码与大型`MoE`上吞吐突出<br/>• **[`TensorRT-LLM`](https://github.com/NVIDIA/TensorRT-LLM) / [`Triton`](https://github.com/triton-inference-server/server)**：静态图提前编译融合算子，硬件与版本耦合较重 | 标准无状态运行时目录预置**`vLLM`与`SGLang`双引擎镜像**按业务特征选配；模型长期固定不动的同构专池可按需对接静态图编译方案 |
| **多机与`PD`分离编排层** | • **[`Kthena`](https://github.com/volcano-sh/kthena)**：`Volcano`社区原生大模型服务控制面，定义`ServingGroup > Role > Pod`三级拓扑<br/>• **[`NVIDIA Dynamo`](https://github.com/ai-dynamo/dynamo)**：内置`GPU Planner`动态配比与分离推理运行时框架<br/>• **[`LeaderWorkerSet`](https://github.com/kubernetes-sigs/lws) (`LWS`) / [`AIBrix`](https://github.com/vllm-project/aibrix) / [`KServe`](https://github.com/kserve/kserve)**：分别侧重单角色多机原子副本组、`Ray`栈`vLLM`控制面与传统`Knative`小模型托管 | 在已统一采用[`Volcano`](https://github.com/volcano-sh/volcano) `v1.15+`调度的集群中，常规单机服务渲染标准`Deployment`，多机`TP/EP`与`PD`分离统一采用**`Kthena v1.1.0`联动`Volcano subGroup`与`HyperNode`**编排 |
| **跨机高速`KV`传输引擎** | • **[`NVIDIA NIXL`](https://github.com/ai-dynamo/nixl) / [`Mooncake`](https://github.com/kvcache-ai/Mooncake)**：支持经机内`NVLink`或跨机`GPUDirect RDMA`零拷贝直传分页`KV Block`<br/>• **[`LMCache`](https://github.com/LMCache/LMCache)**：擅长跨实例远端内存/存储多级`KV`缓存卸载共享 | 直接驱动`vLLM / SGLang`原生内建的**`NIXL / Mooncake Connector`**执行`Prefill → Decode`毫秒级`KV`移交 |
| **南北向企业级`AI`网关** | • **[`Envoy AI Gateway`](https://github.com/theagentrouter/agent-router)**：基于`C++ Envoy`与`Kubernetes Gateway API`，亚毫秒级长连接流控与原生`TPM`计量<br/>• **[`Higress`](https://github.com/higress-group/higress) / [`LiteLLM`](https://github.com/BerriAI/litellm) / [`Bifrost`](https://github.com/maximhq/bifrost)**：分别侧重`Wasm`插件生态、`Python`百模型快速代理与纯`Go`轻量嵌入底座 | 数据面依托**`Envoy AI Gateway`**承载万级`SSE`并发转发，控制面由大仓`Go aigateway`模块结合`MySQL`收口虚拟密钥与两阶段预算对账 |
| **双层智能推理路由层** | • **[`vLLM Semantic Router`](https://github.com/vllm-project/semantic-router)**：基于`Envoy ExtProc`与轻量分类器实现毫秒级合规与复杂度选模<br/>• **[`Gateway API Inference Extension`](https://github.com/kubernetes-sigs/gateway-api-inference-extension)（`EPP`）/ [`llm-d Router`](https://github.com/llm-d/llm-d-router) / `Kthena Router`**：基于`ZMQ KV`事件与队列水位实现集群内端点软亲和选择 | 组合**`vLLM Semantic Router`（`Envoy ExtProc`）+ `Gateway API Inference Extension`（`InferencePool v1 + EPP`）**构建二级接力管线，`EPP`侧基于`llm-d Router`流水线与大仓`Go`扩展接入`ZMQ`精确目录（纯`Kthena`分离专池亦可按需选用`Kthena Router`） |

## 推理服务与AI网关功能模块矩阵

![后端无状态推理服务与前端企业级AI治理网关正交能力全景及独立上线前压测评测准入分工](https://johng.cn/assets/images/image-2-afb878bd262457a2440782c0bad3038d.webp)

在大仓模块化设计中，在线生产域明确划分为后端**无状态推理服务（`inference`模块）**与前端**企业级`AI`治理网关（`aigateway`模块）**两大正交子系统——其中上线前的能力、红队与`Goodput`阶梯并发压测已统一收口至前文独立`eval`评测模块，不在推理运行态重复建设。两大子系统的核心业务功能模块、二级子模块与业务价值如下表所示：

### 无状态推理服务核心业务模块（inference）

| 一级业务功能模块 | 二级子模块 | 主要功能职责与关键技术实现 | 核心业务价值 |
| :---: | :--- | :--- | :--- |
| **无状态部署与引擎调优**<br/>（`model-serving`） | `Released`准入与基线回填 | 强制拦截未定稿或非`Safetensors`权重，自动读取`Model Card`回填`TP/EP`、`FP8`与`CertifiedMaxQPS`容量基线 | 守住生产定稿准入与纯无状态底线，消除显存碎片、冷启动拉取阻塞及多业务模型显存冗余 |
| | 本地`NVMe CAS`无状态加载 | 剥离跨节点共享网盘，通过`model-fetcher InitContainer`从`XSKY XEOS`并发拉取至宿主机本地高速缓存盘只读投影 | |
| | 引擎内核调优与多`LoRA`复用 | 配置连续批处理、分块预填充、`PagedAttention`、`CUDA Graph`及单基座显存动态热挂载多业务`LoRA`适配器 | |
| **多机与`PD`分离编排**<br/>（`topology-orch`） | 单机/多机与`xPyD`规格转译 | 将统一推理领域模型按参数规模渲染为`Deployment`或`Kthena ModelServing`三级（`Group / Role / Pod`）声明对象 | 突破单机显存上限并隔离长提示词预填充干扰，保障超大模型与长上下文场景下的稳定吐词体验 |
| | 同交换机聚拢与高速`KV`直传 | 联动`Volcano subGroup`原子成组、`HyperNode`同叶交换机硬亲和、双链路`RDMA`注入与`NIXL / Mooncake`零拷贝传输 | |
| **潮汐与复合弹性伸缩**<br/>（`autoscaler`） | 分时段潮汐护栏前置预热 | 衔接混部三池日历规则动态夹逼`[minGroups, maxGroups]`，早高峰前提前拉起预热，夜间下调上限让渡混部卡给训练 | 以真实排队与显存水位替代失真利用率指标，兼顾高峰平滑扩容与夜间混部算力潮汐让渡 |
| | 排队深度与`KV`水位联合扩缩 | 聚合[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)采集的等待队列深度与`KV Cache`占用率取`MAX`执行`45s`快扩与`600s`防抖慢缩 | |
| **灰度发布与在线自愈**<br/>（`release-ops`） | `ServingGroup`组级原子升级 | 以完整`xPyD`服务组为最小批次执行蓝绿或金丝雀滚动替换，通过真实前向推理预热探针后才切入正式流量 | 防止跨机发版撕裂服务组拓扑并自动摘除假死实例，守住在线推理高可用与零断流下线底线 |
| | 步进假死隔离与`SSE`优雅排水 | 检测解码步进心跳停滞与节点`Xid`告警自动整组摘流重建；缩容结合`pod-deletion-cost`与在途流归零实现零断流下线 | |

### 企业级AI治理网关核心业务模块（aigateway）

| 一级业务功能模块 | 二级子模块 | 主要功能职责与关键技术实现 | 核心业务价值 |
| :---: | :--- | :--- | :--- |
| **多租凭证与消费门户**<br/>（`consumer-auth`） | 虚拟`API Key`生命周期治理 | 按二级应用空间自助签发、轮换与一键吊销`sk-plat-*`虚拟密钥，服务端仅存`SHA-256`摘要并隐藏底层集群与商业凭证 | 解耦终端应用与底层集群及上游商业密钥，实现租户级细粒度模型授权与环境隔离 |
| | 模型白名单与窗口环境隔离 | 为每个密钥绑定获授逻辑模型列表、最大上下文长度红线与测试/生产环境路由标签 | |
| **协议适配与流量控制**<br/>（`traffic-control`） | 多维限流、优先级削峰与四段超时 | 协同约束`RPM`、输出加权`TPM`与最大在途`SSE`并发，衔接`InferenceObjective`在过载期优先对`Sheddable`返`429`，并拆解建连/`TTFT`/帧间空闲/总时长四段超时 | 守住多租共池高并发`SLO`，屏蔽长思考断流与摘流竞态，以零业务侵入方式推进灰度切流与旁路压测 |
| | 摘流契约、容错降级与灰度镜像 | 统一定义`draining`、`traffic-isolated`与被动`Outlier Detection`三态摘流契约，落实首包前安全重试、断连级联取消、跨池降级、逻辑模型权重灰度与`RequestMirror`影子流量 | |
| **两阶段流式计费**<br/>（`token-billing`） | 准入预冻与尾帧实结冲正 | 准入期按安全默认封顶预冻结额度并幂等注入`include_usage`，尾帧按`ticket_id`精准实结退差，断连与孤儿工单兜底回收 | 堵死长上下文突发刷穿预算与流式计费漏洞，打通面向`FinOps`的精确缓存折扣对账流水 |
| | 缓存命中折扣与`FinOps`流水 | 独立提取`cached_tokens`兑现差异化缓存折扣，输出租户与模型级实结`Token`流水至`FinOps`穿透核算单百万`Token`成本 | |
| **内容安全与飞轮回流**<br/>（`guardrails-flywheel`） | 双向`PII`脱敏与流式合规拦截 | 外发或落盘前实时掩码身份证、手机、密钥与私密代码；滑动窗口识别高危违规输出并即时截断替换拒答话术 | 守住数据隐私与输出内容合规红线，并将脱敏线上困难会话反哺数据处理与回归评测飞轮 |
| | 审计追踪与脱敏`Badcase`回流 | 输出[`OpenTelemetry GenAI`](https://github.com/open-telemetry/semantic-conventions-genai)语义指标（底层全链路追踪详见后续集群监控与追踪章节），将点踩与异常会话脱敏投递至`dataops`与`eval` | |
| **混合模型语义路由**<br/>（`semantic-routing`） | 合规前置与复杂度动态选模 | 基于`Envoy ExtProc`先锁死`PII`流量不出内网，再按推理复杂度将常规任务导向轻量高速池、难题导向旗舰池降本 | 在满足隐私合规前提下按任务复杂度动态分流大小模型池，平衡响应质量与整体推理成本 |
| **`KVCache`亲和路由**<br/>（`kv-affinity-epp`） | `ZMQ`前缀块追踪与软亲和评分 | 维护链式前缀块索引，联合缓存命中率、排队积压与显存裕度执行`Fail-Open`软亲和选点，削减首字延迟并防热点雪崩 | 提升多轮与长前缀场景显存缓存复用率、削减首字延迟，同时通过多信号打分防止单点热点雪崩 |

## Released准入校验与基线回填代码

为了从架构入口杜绝“未经评测压测的实验权重或含`pickle`反序列化隐患的野生模型直接上线”，大仓`inference`模块在创建推理服务时强制与`asset`、`eval`模块做契约核验并自动回填标定好的工程基线参数：

```go
// apps/backend/internal/service/inference/admission_ref.go —— 在线推理服务 Released 准入门禁校验与压测基线自动回填参考示例
package inference

import (
	"context"
	"fmt"
	"strings"
)

type VerifiedModelCard struct {
	VersionID            string
	Status               string  // 必须严格等于 "Released"
	SerializationFormat  string  // 必须为 "safetensors"
	ImmutableS3URI       string  // 如 "s3://ai-artifacts/cas/models/qwen25-72b-fp8@sha256:9f4c..."
	RecommendedTP        int32   // 经 eval 平台标定的建议张量并行度
	RecommendedPP        int32
	RecommendedQuant     string  // 如 "fp8" / "bfloat16"
	CertifiedMaxQPS      float64 // eval 平台阶梯压测签发的单副本组安全 Goodput 拐点 QPS
	RecommendDisaggPD    bool    // 超长上下文或千亿 MoE 是否建议启用 PD 分离编排
}

type AssetCatalogReader interface {
	GetVerifiedModelCard(ctx context.Context, modelVersionID string) (*VerifiedModelCard, error)
}

type CreateServicePlan struct {
	ServiceName          string
	ArtifactURI          string
	UseKthenaPD          bool
	TensorParallel       int32
	Quantization         string
	AutoscaleTargetQPS   float64 // 按准入标定拐点的 75% 安全水位派生扩容触发线
	ForbidSharedMeshFS   bool    // 恒为 true：硬性禁止在线推理容器挂载跨节点共享网盘
}

// BuildAdmittedServicePlan 校验模型上线准入资格并自动派生无状态推理部署与弹性基线参数
func BuildAdmittedServicePlan(
	ctx context.Context, svcName, modelVerID string, catalog AssetCatalogReader,
) (*CreateServicePlan, error) {
	card, err := catalog.GetVerifiedModelCard(ctx, modelVerID)
	if err != nil {
		return nil, fmt.Errorf("fetch model card %s: %w", modelVerID, err)
	}
	if card.Status != "Released" {
		return nil, fmt.Errorf("准入拦截：模型版本 %s 当前状态为 %q，唯有通过独立 eval 三维门禁晋升 Released 的定稿制品方可部署生产推理",
			modelVerID, card.Status)
	}
	if !strings.EqualFold(card.SerializationFormat, "safetensors") {
		return nil, fmt.Errorf("安全拦截：生产推理池拒绝加载 %q 格式权重，请先转换为零代码执行风险的 Safetensors 格式",
			card.SerializationFormat)
	}
	if !strings.Contains(card.ImmutableS3URI, "@sha256:") {
		return nil, fmt.Errorf("血缘拦截：制品 URI %q 未锁定不可变摘要，禁止可变路径上线", card.ImmutableS3URI)
	}
	if card.CertifiedMaxQPS <= 0 {
		return nil, fmt.Errorf("容量拦截：模型版本 %s 缺失 Goodput 拐点压测标定基线，请先在评测平台完成容量标定", modelVerID)
	}

	tp := max(card.RecommendedTP, 1)
	return &CreateServicePlan{
		ServiceName:        svcName,
		ArtifactURI:        card.ImmutableS3URI,
		UseKthenaPD:        card.RecommendDisaggPD,
		TensorParallel:     tp,
		Quantization:       card.RecommendedQuant,
		AutoscaleTargetQPS: card.CertifiedMaxQPS * 0.75, // 预留 25% 突发缓冲裕度防触及拐点雪崩
		ForbidSharedMeshFS: true,
	}, nil
}
```

## 总结

推理与`AI`网关顶层架构设计为在线生产域划定了严密的工程红线与模块分工：

1. **以自顶向下的四层流量沙盘统一认知，按“最小闭环 → 规模进阶”稳步建设**：业务请求依次穿过边缘接入、企业级`AI`治理网关、双层接力智能路由抵达无状态推理池；工程落地则先通过引擎调优、单机无状态部署与企业级流式`AI`网关跑通`0`到`1`生产闭环，再按需演进至多机`PD`分离、弹性灰度自愈与双层智能路由。
2. **严守纯无状态底线与跨模块正交契约**：推理容器`100%`剥离`XSKY MeshFS`训练共享网盘，入口强制核验`Released`态`Safetensors`制品并自动继承`eval`平台标定的`Goodput`容量基线，出口将实结`Token`流水与脱敏`Badcase`分别交接给`FinOps`与数据处理飞轮。
3. **按后端推理与前端网关双域正交收敛核心能力模块**：用`vLLM / SGLang`无状态运行时结合`Kthena + Volcano`统一管理单机与跨机分离拓扑，用`Envoy AI Gateway + ExtProc / EPP`统一承载高并发流式治理与双层智能分诊。

立住全局请求链路与准入规范后，接下来我们将先拆解**大模型推理引擎原理与调优**（吃透`Prefill / Decode`双阶段瓶颈、连续批处理、`PagedAttention`、量化加速与主流引擎选型），随后正式进入核心的**无状态模型部署实战**（落地`S3 CAS`版本治理、卷挂载架构选型、本地`NVMe`并发防冲突与单基座多`LoRA`复用）。

## 参考资料

- [vLLM: High-Throughput and Memory-Efficient Inference Engine for LLMs](https://github.com/vllm-project/vllm)
- [SGLang: Fast Serving Framework for Large Language Models and VLMs](https://github.com/sgl-project/sglang)
- [CNCF Volcano Kthena: Kubernetes-Native LLM Disaggregated & Multi-Node Serving](https://github.com/volcano-sh/kthena)
- [NVIDIA Dynamo & NIXL: Datacenter-Scale Disaggregated Inference Framework](https://github.com/ai-dynamo/dynamo)
- [Envoy AI Gateway (Agent Router): Cloud-Native LLM Traffic & Token Governance](https://github.com/theagentrouter/agent-router)
- [Kubernetes Gateway API Inference Extension & Endpoint Picker (EPP)](https://github.com/kubernetes-sigs/gateway-api-inference-extension)
- [llm-d Router: Pluggable EPP & Precise Prefix Cache Routing](https://github.com/llm-d/llm-d-router)
- [vLLM Semantic Router: Mixture-of-Models Complexity & Guardrail Routing](https://github.com/vllm-project/semantic-router)
