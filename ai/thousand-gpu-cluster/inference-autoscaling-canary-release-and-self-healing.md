---
title: "65 | 在线推理弹性伸缩、灰度发布与自愈：复合水位扩缩、组级升级与优雅排水"
url: "https://johng.cn/ai/thousand-gpu-cluster/inference-autoscaling-canary-release-and-self-healing"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/inference-autoscaling-canary-release-and-self-healing.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-15"
updated: "2026-12-15"
description: "原生HPA指标失真难扛大模型冷启动，单Pod滚动发版与粗暴缩容更会撕裂PD通信组并掐断在途SSE流。设计潮汐护栏与队列KV双水位复合弹性控制器，落地ServingGroup组级原子灰度、前向预热探针、假死自愈与无损排水实现。"
keywords: ["千卡集群实战", "推理弹性伸缩", "潮汐容量护栏", "KVCache水位指标", "等待队列深度", "ServingGroup原子升级", "组级金丝雀灰度", "前向预热就绪探针", "引擎步进假死检测", "异常副本组摘流", "SSE长连接优雅排水", "pod-deletion-cost", "Kthena发布治理", "VictoriaMetrics", "Ubuntu 26.04实战"]
---

# 65 | 在线推理弹性伸缩、灰度发布与自愈：复合水位扩缩、组级升级与优雅排水

## 在线推理扩缩发版痛点与职责边界

![在线推理生产运维四大高频高危事故、跨池混部潮汐底座协同分工与上层推理控制面四大高可用自愈闭环](https://johng.cn/assets/images/image-1ab672db88c13592b2f6810154fc8877.webp)

在前面两篇完成单机无状态调优与跨机`PD`分离编排后，在线推理集群已经能够以高吞吐承载旗舰大模型。然而，真正把推理服务推入`7×24`小时不间断的线上生产运维（大仓`apps/backend/internal/service/inference`中的`autoscaler`与`release-ops`模块）时，团队立刻会遭遇四类常规无状态微服务从未见过的棘手事故：

- **裸`GPU`利用率`HPA`失灵与分钟级冷启动滞后**：[`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang)启动即预占`90%+`显存且高频轮询`CUDA Graph`，而当分页`KV Cache`塞满触发频繁换出重计算时算力利用率反而下跌；等洪峰打爆队列再被动拉起百`GB`模型（耗时`2 ~ 5`分钟）早已酿成超时故障；
- **单`Pod`粒度滚动更新撕裂`PD`分离通信组**：对于`1P2D`（`1`个`Prefill`配`2`个`Decode`）或双机`TP=16`副本组，若沿用传统逐`Pod`滚动重启，旧权重`Prefill`与新权重`Decode`混在同一组内移交`KV Cache`会当场产出乱码或引发`NCCL / NIXL`连接崩溃；
- **`/health`返回`200`但解码步进已死锁的“假活僵尸组”**：多卡张量并行中某张卡偶发底层通信挂死时，容器外层`Python FastAPI`协程往往仍能正常响应轻量`HTTP /health`存活探针，导致网关源源不断把线上请求塞进永远吐不出词的黑洞；
- **缩容或发版粗暴杀容器掐断数十秒在途`SSE`长连接**：一段代码生成或长文推理`SSE`连接往往持续`20 ~ 60`秒，若缩容时直接发`SIGTERM`销毁`Pod`，客户端屏幕上的回答会突然半截中断报`502 / Premature EOF`。

:::info 与前序潮汐混部调度篇章的去重衔接
在[在线推理与离线训练潮汐调度治理](https://johng.cn/ai/thousand-gpu-cluster/tidal-scheduling-governance-autoscaler-and-scale-down-control)中，我们已经从跨池混部治理视角拆解了异构业务错峰作息表、原生`HPA`四项短板以及`Kubernetes ActivePodsWithRanks`基于`pod-deletion-cost`优先回收`hybrid`混部池的底层机理（本文不再重复展开）。本篇直接聚焦上层**推理业务控制面工程实现**：如何将分时段护栏、引擎双拥塞指标、组级原子灰度发布、前向预热探针、步进假死自愈与`SSE`在途归零优雅排水收口为一套高可靠状态机。
:::

## 潮汐护栏与双水位复合弹性伸缩

![潮汐护栏与队列及KV多信号复合弹性伸缩设计：原生GPU HPA失灵剖析、30秒复合控制引擎、昼夜潮汐预热曲线与非对称快扩慢缩腾退](https://johng.cn/assets/images/image-3-3155f3b11b443409c60e0ef4adf8b712.webp)

大仓`inference/autoscaler`摒弃挂载原生`HPA`（避免多控制器并发改写`replicas`引发震荡），由控制面`master_only`主副本运行`30`秒周期的复合弹性控制环，直接读取[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)实时聚合的引擎原生拥塞信号驱动**整组（`ServingGroup`）粒度**扩缩：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 24, "rankSpacing": 46, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Signals ["<span style='white-space:nowrap'><b>① 三路输入基线与实时拥塞信号</b></span>"]
        direction LR
        Tidal["<b>日历分时段潮汐护栏</b><br/>工作日/假日 [minGroups, maxGroups]<br/>早高峰前 20min 主动抬升保底预热"]
        VM["<b>VictoriaMetrics 双拥塞水位</b><br/>num_requests_waiting（首字排队深度）<br/>gpu_cache_usage_perc（分页 KV 占用率）"]
        Card["<b>准入压测容量锚点</b><br/>继承 eval 签发的 CertifiedMaxQPS"]
        Tidal ~~~ VM ~~~ Card
    end

    subgraph Engine ["<span style='white-space:nowrap'><b>② 控制面复合弹性决策器（master_only 30s 控制环）</b></span>"]
        direction LR
        Calc["<b>MAX 双压力比联合寻优 + 非对称防抖</b><br/>扩容 45s 短冷却秒级扛峰 · 缩容 600s 长窗口确认并强制夹逼于潮汐护栏内"]
    end

    subgraph Exec ["<span style='white-space:nowrap'><b>③ 组级原子扩缩与混部池优先排水</b></span>"]
        direction LR
        Up["<b>原子扩容组</b><br/>调增 ModelServing / Deployment 副本组<br/>经真实前向预热探针就绪后接流"]
        Down["<b>无损缩容退卡</b><br/>锁定 hybrid 混部池且在途连接最少组<br/>先摘流排空 SSE 再同步 deletion-cost 下调"]
        Up ~~~ Down
    end

    Signals ==>|"<span style='white-space:nowrap'>汇聚实时负载与时段边界</span>"| Engine
    Engine ==>|"<span style='white-space:nowrap'>下发组级扩缩与排水指令</span>"| Exec

    classDef sig fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef mid fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef act fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class Tidal,VM,Card sig;
    class Calc mid;
    class Up,Down act;

    style Signals fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Engine fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style Exec fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

核心控制准则收敛为三点：
1. **等待队列与`KV`显存水位取`MAX`或触发**：短输入高并发流量会率先推高等待队列`num_requests_waiting`（恶化`TTFT`），而少并发超长上下文`Agent`流量则会在等待数为`0`时率先塞满`gpu_cache_usage_perc > 82%`（触发块抢占恶化`ITL`）——取两者压力比的最大值驱动扩容，才能无死角守住双维度`SLO`。
2. **`45s`快扩与`600s`慢缩非对称冷却**：突破阈值后仅需度过`45`秒防过冲冷却即可成倍拉起新`ServingGroup`；而缩容必须连续`10`分钟双指标稳定低于安全水位才允许每次步进回收`1`组，彻底根除午间流量微抖引发的百`GB`权重反复卸载重拉。
3. **带`TTL`的大促临时保底豁免锁**：支持运维在业务活动前一键锁定临时保底组数并必填过期倒计时（`TTL`），到期自动回落日常潮汐曲线，杜绝人工调大保底后遗忘退卡。

## ServingGroup组级原子灰度与预热探针

![ServingGroup 1P1D组级原子金丝雀升级与16-Token真实前向推理预热探针、45秒解码步进停滞假死自愈及两阶段在途SSE归零优雅排水流程](https://johng.cn/assets/images/image-1-f32a03fcd438c7fca0e8c4cf8f256191.webp)

当新微调模型版本晋升`Released`准备替换线上存量版本时，`release-ops`模块严守两条发布铁律：

1. **严禁跨版本混组，坚持以完整`ServingGroup`为最小原子批次替换**：在[`Kthena`](https://github.com/volcano-sh/kthena) `ModelServing`或多机`LWS`架构下，升级控制器绝不单独替换某个`ServingGroup`内部的`Prefill Pod`，而是先完整拉起一套包含新版`Prefill + Decode`的新`ServingGroup`（金丝雀组），与老版本`ServingGroup`并存运行；配合上游`AI`网关按`5% → 25% → 100%`逐步切流观察`TTFT / 错误率`，异常时秒级将网关权重切回老组实现零冷启动回滚。
2. **用“真实前向推理预热探针（`Synthetic Forward Readiness`）”替代空壳端口探测**：许多引擎在`HTTP :8000`刚监听时，首次收到真实请求仍需现场触发`JIT Kernel`编译、`NIXL RDMA QP`建连或特定长度计算图初始化，导致切流后的前几条用户请求超时。因此，推理容器伴生轻量就绪探针脚本——**必须向本组入口实际发送一条`16 Token`短提示词完成一次端到端`Prefill → Decode`真推理返回`200`后，才将`Pod`标为`Ready`挂入负载均衡池**。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 24, "width": 146, "height": 52, "messageMargin": 32, "boxMargin": 12, "noteMargin": 10, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant Ctrl as 控制面 release-ops<br/>发布与自愈调谐器
    participant NewSG as 新版 ServingGroup (v2)<br/>1P + 1D 完整原子组
    participant Router as AI 网关 / EPP 路由器
    participant OldSG as 旧版 ServingGroup (v1)<br/>存量承载流量中

    Ctrl->>NewSG: 拉起完整新版 1P1D 副本组（Volcano 成组落位）
    NewSG->>NewSG: 本地 CAS 加载权重 · 捕获 CUDA Graph<br/>执行 16-Token 真实前向预热探针通过
    NewSG-->>Ctrl: 全组 Ready 就绪上报
    Ctrl->>Router: 金丝雀灰度切流 (v1=90%, v2=10% → 0%:100%)
    Ctrl->>Router: 标记 OldSG 进入 Draining 摘流态（不再派发新请求）
    Note over Router,OldSG: 轮询 OldSG num_requests_running == 0（等待在途长连接 SSE 自然吐完）
    OldSG-->>Ctrl: 在途活跃流归零（或达 75s 优雅上限）
    Ctrl->>OldSG: 安全销毁旧版 ServingGroup 释放显卡
```

## 步进假死自愈与SSE无损优雅排水

针对运行期硬件亚健康闪断与缩容退场，`release-ops`落实两道精细化自愈与排水防线：

1. **解码步进停滞（`Step Progression Stall`）检测根治“假活死锁”**：自愈巡检器不盲信`HTTP /health`接口，而是每`15`秒比对各副本组的两项核心指标——当前在途运行请求数`num_requests_running`与累计生成`Token`计数器`generation_tokens_total`。**一旦发现某组`num_requests_running > 0`（手头压着活跃请求），但连续`45`秒`generation_tokens_total`增量为`0`（或宿主机上报致命`GPU Xid`事件）**，立即判定该组陷入底层`NCCL / CUDA`死锁假活：第一步当场打上隔离标签`platform.ai/traffic-isolated: "true"`将其从`EPP`路由池秒级摘除止损；第二步若伴生硬件`Xid`则联动集群底座封锁故障节点（`Cordon`），并整组重建该`ServingGroup`在健康节点拉起替补。
2. **两阶段在途`SSE`归零优雅排水（`Zero-Drop SSE Draining`）**：无论是晚间潮汐缩容还是滚动下线老版本，平台绝不直接调减`replicas`硬杀正在吐词的实例，而是严格执行**“先摘流等归零、再同步删除成本缩副本”**：
   - **摘流排空期**：挑选位于`hybrid`混部池且当前`num_requests_running`最少的`ServingGroup`，先移除其路由就绪标签阻止新请求进入，同时保持既有`TCP / SSE`连接不断，轮询等待该组`num_requests_running == 0`（配合容器`preStop`与`terminationGracePeriodSeconds: 90`兜底）；
   - **定向回收期**：确认在途流式响应全部吐出`[DONE]`归零后，将该组关联对象写入最低`pod-deletion-cost: "-500"`并下调`replicas`，确保底层控制器`100%`精准回收这组已排空的空闲副本，实现客户端零报错退潮。

## 复合弹性与组级优雅排水参考代码

下面给出大仓`apps/backend/internal/service/inference/lifecycle_ctrl_ref.go`中，统一实现**潮汐双水位复合弹性决策**、**解码步进停滞假死识别**以及**优先混部池在途`SSE`归零优雅排水选组**的核心`Go 1.24+`参考实现：

```go
// apps/backend/internal/service/inference/lifecycle_ctrl_ref.go —— 复合水位弹性决策、步进假死检测与 SSE 无损排水选组参考示例
package inference

import (
	"math"
	"sort"
	"time"
)

type TidalWindow struct {
	MinGroups int32 // 当前日历时段保底服务组数（早高峰前自动抬升预热）
	MaxGroups int32 // 当前日历时段最大扩容上限（夜间收紧腾退混部池）
}

type PoolSignals struct {
	CurrentGroups     int32
	AvgWaitingReqs    float64 // 单组平均等待队列请求数，目标阈值如 8.0
	AvgKVCachePercent float64 // 单组平均分页 KV 显存占用率 (0.0~1.0)，警戒线如 0.82
	LastScaleUpAt     time.Time
	LowLoadSince      time.Time
}

const (
	targetWaitingReqs = 8.0
	targetKVUsage     = 0.82
	scaleUpCooldown   = 45 * time.Second
	scaleDownWindow   = 10 * time.Minute
)

// ComputeDesiredGroups 融合分时段潮汐护栏与等待队列/KV显存双信号计算目标 ServingGroup 数量
func ComputeDesiredGroups(now time.Time, win TidalWindow, sig PoolSignals) int32 {
	if sig.CurrentGroups <= 0 {
		return win.MinGroups
	}
	pressure := math.Max(sig.AvgWaitingReqs/targetWaitingReqs, sig.AvgKVCachePercent/targetKVUsage)
	rawDesired := int32(math.Ceil(float64(sig.CurrentGroups) * pressure))
	desired := sig.CurrentGroups

	switch {
	case rawDesired > sig.CurrentGroups:
		if now.Sub(sig.LastScaleUpAt) >= scaleUpCooldown {
			desired = min(rawDesired, sig.CurrentGroups*2) // 单步最高翻倍防瞬时过冲
		}
	case rawDesired < sig.CurrentGroups:
		if !sig.LowLoadSince.IsZero() && now.Sub(sig.LowLoadSince) >= scaleDownWindow {
			desired = max(rawDesired, sig.CurrentGroups-1) // 10 分钟稳态确认后每次平稳回收 1 组
		}
	}
	return max(win.MinGroups, min(win.MaxGroups, desired))
}

type GroupRuntimeHealth struct {
	GroupID             string
	InHybridPool        bool      // 是否运行在可抢占潮汐混部节点池
	Draining            bool      // 是否已处于摘流排空状态
	ActiveSSERequests   int       // 当前正在流式解码的在途请求数 (num_requests_running)
	TokenCounterDelta45 int64     // 过去 45 秒内该组累计新吐出的 Token 增量
	HasNodeHardwareXid  bool      // 组内节点是否上报致命 GPU Xid 错误
	DrainingStartedAt   time.Time
}

// IsGroupStalledOrFaulty 精准揪出 /health 仍返回 200 但底层解码步进已死锁的假活僵尸组
func IsGroupStalledOrFaulty(g GroupRuntimeHealth) bool {
	if g.HasNodeHardwareXid {
		return true
	}
	// 手头积压着活跃推理请求，但连续 45 秒未吐出任何新 Token，判定引擎陷入通信/内核死锁
	return g.ActiveSSERequests > 0 && g.TokenCounterDelta45 == 0
}

// SelectGroupForScaleDown 缩容两阶段选组：优先挑选混部池且在途 SSE 流最少的服务组先行摘流排空
func SelectGroupForScaleDown(groups []GroupRuntimeHealth, maxDrainWait time.Duration) (readyToDeleteID, startDrainID string) {
	// 1. 若已有处于 Draining 态且在途 SSE 已自然归零（或超最大宽限期）的组，立即批准物理缩容删除
	for _, g := range groups {
		if g.Draining && (g.ActiveSSERequests == 0 || time.Since(g.DrainingStartedAt) >= maxDrainWait) {
			return g.GroupID, ""
		}
	}

	// 2. 否则挑选最佳待排空候选组：hybrid 混部池绝对优先于 inference 保底池，同池选在途连接最少者
	candidates := make([]GroupRuntimeHealth, 0, len(groups))
	for _, g := range groups {
		if !g.Draining {
			candidates = append(candidates, g)
		}
	}
	if len(candidates) == 0 {
		return "", ""
	}
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].InHybridPool != candidates[j].InHybridPool {
			return candidates[i].InHybridPool // true (混部池) 排在前面优先腾退
		}
		return candidates[i].ActiveSSERequests < candidates[j].ActiveSSERequests
	})
	return "", candidates[0].GroupID
}
```

在`Ubuntu 26.04 LTS`运维终端中，可通过`platform-cli`实时查看某在线模型池的复合弹性水位、配置带过期倒计时的大促保底锁或触发组级无损金丝雀升级：

```bash
# 1. 为线上核心推理池开启带 4 小时自动过期 TTL 的大促临时保底豁免锁（到期自动恢复日常潮汐退卡）
platform-cli infer autoscale-lock deepseek-r1-distill-70b-pd \
  --min-groups 6 --ttl 4h --reason "企业年度开发者大会高峰保障"

# 2. 按完整 ServingGroup 粒度触发新 Released 模型版本无损金丝雀替换（自动执行前向预热与旧组 SSE 归零排水）
platform-cli infer rollout deepseek-r1-distill-70b-pd \
  --to-model-version model-ds70b-v4-released \
  --canary-weight 10
```

## 总结

在线推理弹性伸缩、灰度发布与自愈模块守住了大模型生产服务`99.9%+`高可用的生命线：

1. **以日历潮汐护栏加等待队列/`KV`双水位`MAX`决策替代原生`HPA`**：前置预热破解分钟级冷启动滞后，`45s`快扩抗住突发脉冲，`600s`长窗防抖配合`TTL`临时豁免锁兼顾稳定性与夜间混部退卡效率。
2. **坚持`ServingGroup`组级原子灰度与真实前向预热探针**：杜绝单`Pod`更新撕裂`PD`分离通信组，确保每个新组跑通端到端真推理捕获完计算图后才正式接流。
3. **闭环步进假死自动摘流与在途`SSE`归零优雅排水**：通过“有在途请求却无`Token`增量”精准识别并隔离`NCCL`死锁假活实例；缩容坚持先摘流等在途流式响应自然归零、再以低`pod-deletion-cost`精准回收混部池副本，实现零`502`断流体验。

至此，集群内部已经拥有了一座纯无状态、支持跨机`PD`分离、能随潮汐与负载丝滑扩缩并自动自愈的高弹性推理服务池。接下来我们将正式走上南北向流量入口——下一篇拆解**企业级`AI`网关流式治理模块**，打通多租虚拟密钥、两阶段`Token`预扣冲正、断连级联取消、双向`PII`合规护栏与线上`Badcase`数据飞轮回流。

## 参考资料

- [CNCF Volcano Kthena: ServingGroup Rolling Update & Autoscaling Architecture](https://github.com/volcano-sh/kthena)
- [vLLM Production Metrics Guide: Monitoring Request Waiting Queue & KV Cache Usage](https://docs.vllm.ai/en/latest/serving/metrics.html)
- [VictoriaMetrics Official Documentation: High-Availability Metrics Aggregation](https://docs.victoriametrics.com/)
- [Kubernetes Pod Deletion Cost & ReplicaSet Scale-Down Ordering](https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/#pod-deletion-cost)
- [Kubernetes Pod Lifecycle: Container Probes, preStop Hooks & Graceful Termination](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination)
