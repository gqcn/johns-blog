---
title: "30 | 单机CPU绑核调度深度实践：Kubelet静态绑核原理、性能实测对比与隐形深坑治理"
url: "https://johng.cn/ai/thousand-gpu-cluster/cpu-pinning-static-policy-benchmark-and-pitfalls"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/cpu-pinning-static-policy-benchmark-and-pitfalls.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.4 大规模批调度、拓扑感知与潮汐混部"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-10"
description: "大模型训推中宿主机CPU线程漂移与超线程互扰，极易放大算子发射毛刺并令在线推理错失组批窗口。实测对比CPU绑核真实收益，拆解Kubelet静态绑核与全物理核机制、四大准入深坑规避对策，基于Ubuntu 26.04落地绑核实战。"
keywords: ["千卡集群实战", "CPU绑核", "CPU亲和性", "CPU Manager", "static策略", "full-pcpus-only", "distribute-cpus-across-numa", "Guaranteed QoS", "超线程干扰", "SMTAlignmentError", "cpuset控制组", "算子发射毛刺", "连续批处理抖动", "torchrun绑核", "OMP_NUM_THREADS", "reservedSystemCPUs", "Ubuntu 26.04 LTS"]
---

# 30 | 单机CPU绑核调度深度实践：Kubelet静态绑核原理、性能实测对比与隐形深坑治理

## 为什么GPU集群仍受制于CPU抖动

![宿主机CPU线程跨核漂移与SMT超线程共享缓存互冲刷放大GPU算子发射气泡、连续批处理错失窗口及千卡同步训练木桶效应机理](https://johng.cn/assets/images/image-6262d6aacb4dd114aba82174561d13b2.webp)

经过前两篇的建设，我们已经完成了底层调度底座选型，并打通了集群级`Volcano`批调度队列、`Gang`成组防死锁与跨队列抢占回收，成功把分布式工作负载送上了具备可用卡槽的物理服务器。但当容器真正落入双路八卡宿主机后，节点内部的微观资源隔离随即浮出水面——在千卡智算集群日常运维中，一个最常被争论的工程问题是：**大模型训练与在线推理`95%`以上的矩阵乘加运算都在`GPU`上完成，给宿主机`CPU`绑独占物理核究竟有没有必要**？

如果只看单卡稳态矩阵计算的平均值，怀疑并非没有道理；但一旦进入多租户混部节点、低延迟在线推理以及百卡至千卡级同步训练生产现场，放任`CPU`线程全核自由漂移往往会成为压垮端到端体验的隐形杀手。原因在于**`GPU`本质上是一块完全被动的异步协处理器**，整条训推控制流与数据喂给链条全部运行在宿主机`CPU`之上：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 32, "padding": 14}}}%%
flowchart LR
    C1["① 请求接入与预处理（CPU）<br/>Tokenizer 分词 · 多模态解码<br/>DataLoader 图像增强"] ==> C2["② 调度与算子发射（CPU）<br/>vLLM/SGLang 连续批处理组批<br/>CUDA Kernel 异步入队与图重放"] ==> C3["③ 张量计算与通信（GPU）<br/>Tensor Core 矩阵乘加<br/>NCCL 集合通信同步屏障"]
    J["跨核漂移 / 超线程互抢缓存"] -.->|"7ms 微小停顿"| C1 & C2
    C2 -.->|"错失组批窗口 · 慢节点木桶效应"| C3
```

当默认`Linux CFS`（完全公平调度器）将训练或推理主控线程在`128`甚至`256`个逻辑核之间频繁迁移，或将两个不同容器的线程塞进同一颗物理核的两个超线程（`SMT`）时，会触发三重级联劣化：

1. **缓存局部性击穿与算子发射断流（`GPU Starvation`）**：线程跨物理核（尤其是跨`AMD CCX`共享三级缓存簇）迁移会令`L1 / L2 / L3 Cache`与`TLB`（页表缓冲）瞬间失效，同物理核双超线程混跑则会互相冲刷私有缓存与争抢执行单元；对于单算子耗时仅数十微秒的小批量解码（`Decode`）阶段，宿主线程几十微秒的调度延迟就会让`GPU`计算流水线出现肉眼可见的气泡空转。
2. **微秒至毫秒级`CPU`毛刺被`GPU`批调度器放大数十倍**：在`vLLM`、`SGLang`连续批处理（`Continuous Batching`）架构中，`API Server`分词线程哪怕仅因跨核争抢多耗费几毫秒，也会刚好错过当前轮次的`GPU`组批发车窗口，被迫干等整整一轮长达数百毫秒的`Prefill`（预填充）周期！
3. **千卡同步训练的“慢节点木桶效应”**：在`128`台八卡机器参与的同步`AllReduce`或`AllToAll`通信中，只要其中`1`台机器上的某个`Rank`进程被同机监控采集、日志落盘或邻居容器抢走了`CPU`时间片，其余`1,023`张`GPU`都必须在集合通信屏障前停工陪等。

:::tip 常见疑问澄清：落进同一颗物理核的两个超线程算“绑核”吗？为何仍有性能问题？
初看“两个不同容器的线程塞进同一颗物理核的两个超线程（`SMT`）”，容易产生疑问：既然都在同一颗物理核上，岂不是已经绑核了吗？为什么还会有性能劣化？这里需厘清两点：
- **“同处一核”不等于绑核，且“只绑逻辑核”仍会合住同一物理核**：未绑核时，`CFS`将同一颗物理核虚拟出的两个超线程（如`CPU 4`与`CPU 68`）视为两个独立逻辑核（`vCPU`），只是随机将不同容器的线程**临时拼车**塞进同一物理核并发执行，下一毫秒仍会继续漂移；即便做了基础绑核（未开启整物理核独占），由于`Linux`与`Kubernetes`默认按逻辑核计数，仍会出现容器`A`绑死`CPU 4`、容器`B`绑死兄弟线程`CPU 68`——虽不再跨核迁移，实则仍是**两个容器合住同一颗物理核**。
- **超线程并非真正的两颗核，执行单元与私有缓存完全共享**：一颗物理核开启`SMT`仅在硬件上复制了两套寄存器状态，底层的算术逻辑单元（`ALU / FPU`）、指令发射端口及私有`L1 / L2 Cache`（主流服务器`L1d`仅`32 ~ 48 KB`）与`TLB`全部只有一套。两个容器的繁忙线程在兄弟超线程上并发时，既会排队互抢运算流水线，邻居容器还会反复冲刷驱逐（`Cache Eviction`）当前容器刚预热好的`L1 / L2`缓存行——**哪怕线程原地不动，缓存照样被“同屋室友”持续清空**。

简言之：**真正消除干扰的`CPU`绑核，绝不是只锁住单个超线程逻辑核，而是必须将整颗物理核（含全部兄弟超线程）完整划归单一容器独占**。
:::

## Kubelet静态CPU绑核核心机制

![双路128逻辑核八卡节点Kubelet CPU Manager三池切分拓扑、full-pcpus-only整物理核隔离深度对比与生产策略参数选型矩阵](https://johng.cn/assets/images/image-1-5599de52ed81f54d3633242dc270f201.webp)

在`Kubernetes`节点侧，将容器从“全核混抢”升级为“物理核独占隔离”的核心组件是`Kubelet`内置的**`CPU Manager`（处理器管理器）**。

### 默认共享池对比Static独占池与物理核拓扑

在双路八卡智算服务器中，每颗物理处理器核心（`Physical Core`）通常开启超线程（`Hyper-Threading / SMT`），向操作系统暴露为`2`个共享同一套算术逻辑单元（`ALU`）与`L1 / L2`缓存的逻辑核（`Logical CPU / Thread`，例如`CPU 4`与`CPU 68`互为兄弟超线程对）。`CPU Manager`通过操作`Linux cgroups v2`的`cpuset.cpus`控制文件，维护两类截然不同的核心池：

| `CPU Manager`运行模式 | 底层`cgroups v2`控制方式 | 超线程（`SMT`）隔离深度 | 适用工作负载边界 |
| :--- | :--- | :--- | :--- |
| **`none`（默认共享模式）** | 不写死独占`cpuset`，仅通过`cpu.weight`与`cpu.max`限制时间片配额 | 零隔离，任意容器线程可在全机逻辑核间自由漂移 | 交互式`Jupyter`开发、离线批处理脚本、轻量微服务 |
| **`static`（基础独占模式）** | 仅针对满足**`Guaranteed QoS`且申请正整数核**的容器，从共享池切走固定`cpuset.cpus` | 按拓扑优先配对，但申请奇数核时仍可能出现**两容器合住同一物理核** | 常规计算密集型容器（仍存半核邻居缓存污染隐患） |
| **`static` + `full-pcpus-only`** | 强制按**完整物理核心（含全部兄弟超线程）**整颗划拨独占`cpuset.cpus`，拒绝半核切分 | **物理核级硬隔离**，`L1 / L2 Cache`与执行单元`100%`归单容器独享 | **千卡集群延迟敏感在线推理与多租户切卡训练标准配置** |

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480, "nodeSpacing": 16, "rankSpacing": 30, "padding": 14, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart TB
    subgraph Host ["<span style='white-space:nowrap'>双路 128 逻辑核八卡节点（2 Threads/Core）</span>"]
        direction LR
        Sys["系统预留池 reservedSystemCPUs<br/>CPU 0-3（OS 内核 / DOCA-OFED / Kubelet）"]
        Excl["Static 独占物理核池（full-pcpus-only）<br/>CPU 4-11, 68-75（整颗分配给 Guaranteed 整数核容器）"]
        Shared["Default 共享浮动池<br/>剩余全部核心（供 Burstable / BestEffort / 小数核 sidecar 混用）"]
    end
```

### 生产级CPU Manager关键策略参数矩阵

在`Kubernetes v1.35`（`Ubuntu 26.04 LTS`）基线中，围绕智算负载常用的`CPU Manager`核心配置项与工程选型准则如下：

| `Kubelet`配置参数 | 可选值与底层行为说明 | 千卡集群生产推荐值与设计依据 |
| :--- | :--- | :--- |
| **`cpuManagerPolicy`** | `"none"`或`"static"` | 推理切分池与同步训练池设为**`"static"`**；纯开发池保持`"none"` |
| **`cpuManagerReconcilePeriod`** | 默认`"10s"`，`Kubelet`周期性校验并同步容器`cgroups cpuset`账本 | 保持**`"10s"`**，兼顾异常恢复实时性与节点控制开销 |
| **`full-pcpus-only`** | `cpuManagerPolicyOptions`子项，设为`"true"`时禁止切分半颗物理核 | **必开`"true"`**，彻底根除同一物理核上双超线程互抢一级缓存 |
| **`distribute-cpus-across-numa`** | `cpuManagerPolicyOptions`子项，跨多`NUMA`分配时均摊每个`NUMA`核数 | 整机`8`卡单容器`Pod`跨双路运行时建议设为**`"true"`**，防单侧偏斜 |
| **`align-by-socket`** | `cpuManagerPolicyOptions`子项，按物理`Socket`边界而非子`NUMA`簇对齐 | 仅在开启`AMD NPS4 / Intel SNC`且需整插槽聚合缓存时按需启用 |
| **`reservedSystemCPUs`** | 显式指定留给宿主机守护进程的逻辑核列表（优先级高于自动推算） | **显式绑死如`"0-3,64-67"`**，严防高负载训练抢死`kubelet`与`RDMA`驱动中断 |

:::info 延伸阅读
关于`CPU Manager`内部拓扑树构建与核心挑选优先级的底层实现细节，可进一步参考站内文档[Kubernetes中CPU与NUMA亲和性调度详解](https://johng.cn/cloud-native/kubernetes-cpu-numa-affinity)。
:::

## CPU绑核真实性能实测对比

![千亿预训练稳态循环、SGLang与vLLM在线推理尾延迟、重CPU预处理训练及多租户混部五大生产场景CPU绑核实测收益对比](https://johng.cn/assets/images/image-2-76a2b4d7d893ab0d5a2c414e0d32b07a.webp)

在推动全集群改造配置前，必须用真实评测数据回答核心问题：**开启与不开启纯`CPU`绑核（剥离跨`NUMA`内存因素后），在训练和推理各细分场景下究竟差多少**？

实测表明，当负载处于稳态`GPU`算力受限（`Compute-Bound`）主循环时，绑核对单卡均值吞吐提升有限（约**`1% ~ 3%`**）；但在**在线推理尾延迟稳态保障、连续批处理分词防掉队、重`CPU`数据增强训练以及多租户混部防干扰**四大场景下，物理核隔离展现出了不可替代的收益：

| 业务场景与评测环境 | 未开启`CPU`绑核（共享核/自由漂移） | 开启`CPU`绑核（独占物理核/`CCX`） | 实测收益与来源 |
| :--- | :--- | :--- | :--- |
| **千亿预训练稳态主循环**<br/>`192×B300`（`24`节点`K8s + Volcano`）跑`DeepSeek-V3 685B` | 默认`torchrun`无绑核：<br/>• 单步均值：`17.005 s`<br/>• 算力：`1,002.0 TFLOP/s/GPU` | `torchrun --numa-binding=exclusive`（`physcpubind`独占切分物理核）：<br/>• 单步均值：**`16.816 s`**<br/>• 算力：**`1,013.3 TFLOP/s/GPU`** | 均值吞吐提升**`+1.13%`**（印证纯算力主循环对绑核敏感度低），但`192`卡规模下等价多出**`>2`张`B300`**并减少同步毛刺（[Nebius实测](https://nebius.com/blog/posts/numa-affinity-distributed-training-kubernetes)） |
| **在线推理算子发射与调度**<br/>`8×B300`用`SGLang`跑`Qwen3-0.6B`（`TP=8`，禁用`membind`纯测绑核） | 全核自由漂移（`0-343`）：<br/>• 吞吐：`22,915 ± 528 tok/s`<br/>• `TPOT P50`：`2.42 ± 0.06 ms`<br/>• `TPOT P99`：`3.03 ± 0.27 ms` | 仅用`sched_setaffinity`绑核：<br/>• 吞吐：**`23,584 ± 222 tok/s`**<br/>• `TPOT P50`：**`2.35 ± 0.02 ms`**<br/>• `TPOT P99`：**`2.72 ± 0.03 ms`** | 平均吞吐仅**`+2.9%`**，但**`TPOT P99`降低`10.2%`**，吞吐波动标准差缩小**`2.4×`**，`P99`尾延迟抖动缩小**`9×`**（[SGLang PR #44023](https://github.com/sgl-project/sglang/pull/44023)） |
| **推理分词线程跨核漂移**<br/>`vLLM`多进程后端跑`DeepSeek-V4-Flash`连续批处理 | `API Tokenizer`线程跨核漂移：<br/>• 分词仅多耗`~7 ms`，却错失组批窗口多等一轮`Prefill`（`~212 ms`）<br/>• 末批`P50 TTFT`涨至**`1.269 s`** | 固定本地`CPU`亲和性：<br/>• 稳定命中当轮调度窗口<br/>• 末批`P50 TTFT`保持**`1.058 s`** | **`P50 TTFT`改善`16.6%`**（未绑核恶化`+19.9%`），揭示`CPU`侧`7 ms`微抖动会被`GPU`批调度放大`30`倍（[vLLM Issue #70041](https://github.com/vllm-project/vllm/issues/70041)） |
| **重`CPU`预处理与高频`H2D`训练**<br/>多路多卡节点分布式训练`3D`分割模型`nnU-Net` | 默认`torchrun`无核心隔离（基准`1.00×`） | `torchrun --numa_binding`隔离物理核与`L3`缓存域 | **平均训练吞吐提升`+11% ~ +13%`**，密集数据增强与高频张量搬运直接受益于缓存局部性（[PyTorch Issue #148689](https://github.com/pytorch/pytorch/issues/148689)） |
| **多租户混部物理核争抢/受限**<br/>`4×H100 / H200 / Blackwell`跑`Agentic LLM`推理（开启`CUDA Graphs`） | `<4`物理核/`GPU`或混部争抢：算子发射延迟与`NCCL`停顿，中等负载频繁超时 | 分配充足独占物理核（`≥8`物理核/`GPU`对齐） | **`TTFT`首字延迟降低`1.47× ~ 7.11×`**（缩短`32% ~ 86%`），证明共享节点必须靠`static + full-pcpus-only`兜底（[IISWC 2026论文](https://arxiv.org/abs/2603.22774)） |

## 开启CPU绑核的使用成本与隐形深坑

![静态CPU绑核中Sidecar静默降级、SMTAlignmentError偶整数核拒收、零弹性算力税与容器内OpenMP线程爆炸四大深坑治理对策](https://johng.cn/assets/images/image-3-a4cad94b197e67f1388360e6b821e893.webp)

修改`Kubelet`开启`cpuManagerPolicy: static`与`full-pcpus-only: "true"`虽然只需几行配置，但它会对上游业务`Pod YAML`契约、集群整体`CPU`利用率及容器内并行线程库施加极其刚性的约束——**若不提前治理以下四道深坑便贸然全量推开，极易引发大面积准入拒收甚至“绑核后性能反降”的生产事故**：

| `CPU`绑核成本与深坑维度 | 触发根因与报错/故障现象 | 产生的业务与资源代价 | 生产规避与治理对策 |
| :--- | :--- | :--- | :--- |
| **全`Pod`连坐的`Guaranteed QoS`契约**<br/>（`sidecar`注入导致绑核静默失效） | `K8s`按整`Pod`判定`QoS`：主容器与**所有`Init / Sidecar`容器**都必须显式填写`cpu`和`memory`且`requests == limits`；只要自动注入的日志/监控`sidecar`写了`100m / 500m`，整`Pod`瞬间降为`Burstable` | **最隐蔽的静默退化**：`Kubelet`不报任何错误，主容器独占绑核直接静默失效退回共享池；若给轻量`sidecar`也配偶整数核，每个`Pod`又白白锁死`2`个逻辑核 | 改造平台`Webhook`统一为`sidecar`注入相等的小数核（如`requests/limits: "500m"`，既保住整`Pod Guaranteed`让主容器拿整数独占核，`sidecar`又继续走共享池不浪费物理核） |
| **`full-pcpus-only`偶整数核硬门槛**<br/>（奇数核触发`SMTAlignmentError`） | `static`仅对正整数核生效（填`"15.5"`等小数核直接掉回共享池受`CFS`限流）；开启纯物理核分配后，双超线程（`2 Threads/Core`）机器强制要求单容器核数**必须是`2`的偶整数倍**，填`cpu: "15"`或`"9"`当场拒收 | 存量任务`YAML`迁移改造成本高；部分上层控制器在`Pod`被`Kubelet`拒收后毫秒级重建，短时间在节点堆积海量`SMTAlignmentError`失败副本 | 在平台提单前端或`ValidatingAdmissionPolicy`准入阶段前置拦截，强制将`GPU`规格绑定为固定的偶整数核套餐（如`1 GPU = 16 CPU`） |
| **双向焊死的“零弹性”算力税**<br/>（禁闲时复用 + 禁峰值突发借核） | 划入独占`cpuset`的核心即便在`GPU`长算子计算期`90%`空闲也严禁同机其他任务借用；同时容器自身在百`GB`权重反序列化、`torch.compile / Triton`即时编译或分词洪峰期也**禁止向空闲核突发借用** | 集群整体`CPU`有效利用率通常下降`15% ~ 30%`；若为省核将容器独占核配得偏小（如`<6`核/卡），模型冷启动加载与编译耗时反而比不绑核成倍拉长 | 仅为延迟敏感在线推理与多机同步训练开启静态绑核；交互式`Jupyter`与轻量批处理池保持`none`共享模式以吃满弹性突发红利 |
| **容器内误读全核数与换策停机**<br/>（上了绑核反降速 + 状态账本强耦合） | • 容器内`/proc/cpuinfo`与`os.cpu_count()`仍返回宿主机`128 / 256`总核数，未限线程时拉起上百个`OpenMP / MKL / DataLoader`线程挤在`16`个独占核上互踩<br/>• 修改绑核策略或预留核必须删状态文件重启 | 线程爆炸引发每秒数十万次上下文切换导致**绑核后吞吐不升反降**；存量生产节点调整绑核策略必须`drain`排空整机在跑训练作业并清`cpu_manager_state`重启`Kubelet` | 基础镜像启动入口统一按`len(os.sched_getaffinity(0))`动态收敛`OMP_NUM_THREADS`与`MKL_NUM_THREADS`；在新节点上架基线阶段一次性固化`Kubelet`绑核策略 |

## Ubuntu 26.04静态CPU绑核与容器内收敛实战

![Ubuntu 26.04节点SMT兄弟超线程勘察预留、带Sidecar的Guaranteed容器OpenMP线程收敛与torchrun进程级二次绑核实操闭环](https://johng.cn/assets/images/image-4-879fdb205477b4a41b7f1a9eade33b7a.webp)

下面我们在`Ubuntu 26.04 LTS`（`Kubernetes v1.35`）双路`128`逻辑核八卡计算节点上，完整走通从物理超线程拓扑勘察、`Kubelet`静态纯物理核开启，到容器内防线程爆炸与进程级`Rank`绑核的全链路实操。

### 勘察宿主机SMT兄弟超线程对并配置Kubelet

在填写`reservedSystemCPUs`前，切忌拍脑袋只写`"0-3"`——在开启`full-pcpus-only: "true"`的双超线程机器上，如果预留核只拿走了物理核的一半逻辑线程（如只预留了`0-3`却未预留其配对的超线程`64-67`），会导致这`4`颗物理核残缺不全，引发后续整核分配碎片！必须先用`lscpu -e`查明真实的物理核配对关系：

```bash
# 在 Ubuntu 26.04 计算节点查看前 4 颗物理核（CORE 0~3）对应的全部逻辑核编号（CPU 列）
lscpu -e=CPU,NODE,SOCKET,CORE | awk 'NR==1 || $4 < 4'
```

确认`CORE 0~3`对应逻辑核为`0-3`与`64-67`（共`4`颗完整物理核、`8`个逻辑线程）后，编辑`/var/lib/kubelet/config.yaml`下发静态纯物理核绑核基线：

```yaml
# /var/lib/kubelet/config.yaml —— 开启静态独占绑核与完整物理核分配（Ubuntu 26.04 · Kubernetes v1.35）
apiVersion: kubelet.config.k8s.io/v1beta1
kind: KubeletConfiguration

# 1. 开启静态独占 CPU 池，强制按整颗物理核分配，并在跨 NUMA 时均匀摊派核心
cpuManagerPolicy: "static"
cpuManagerReconcilePeriod: "10s"
cpuManagerPolicyOptions:
  full-pcpus-only: "true"
  distribute-cpus-across-numa: "true"

# 2. 按完整物理核对预留 4 颗物理核（8 逻辑核）给 OS 内核、DOCA-OFED 中断与 Kubelet 守护进程
reservedSystemCPUs: "0-3,64-67"
```

:::warning 切换CPU Manager策略必敲命令：先清旧状态快照再重启！
在已运行过`Kubelet`的节点上首次从`none`切换至`static`（或修改`reservedSystemCPUs`）时，**必须先删除`Kubelet`根目录（含盘位分离后的`/mnt/nvme_scratch/kubelet/`）下持久化的`cpu_manager_state`账本文件**，否则`Kubelet`启动自检会直接报`policy mismatch`错误退出！
:::

```bash
# 停止 kubelet，清理旧策略状态账本后重启并核验运行状态
sudo systemctl stop kubelet
sudo rm -f /mnt/nvme_scratch/kubelet/cpu_manager_state /var/lib/kubelet/cpu_manager_state
sudo systemctl daemon-reload && sudo systemctl start kubelet
sudo jq '.policyName, .defaultCPUSet' /var/lib/kubelet/cpu_manager_state 2>/dev/null || \
  sudo jq '.policyName, .defaultCPUSet' /mnt/nvme_scratch/kubelet/cpu_manager_state
```

### 部署带sidecar的Guaranteed容器并收敛并行线程数

下面投递一个生产典型的“主推理容器 + 日志采集`sidecar`”`Pod`，演示如何通过**“主容器申请偶整数核（走独占池）+ `sidecar`申请相等小数核（保住整`Pod Guaranteed`同时走共享池）”**兼顾零干扰与零浪费，并在启动脚本中用`os.sched_getaffinity(0)`自动防线程爆炸：

```yaml
# pod-cpu-pinning-verify.yaml —— 兼顾 sidecar 共存、整颗物理核独占与 OpenMP 线程自适应收敛
apiVersion: v1
kind: Pod
metadata:
  name: cpu-pinning-2gpu-verify
spec:
  restartPolicy: Never
  containers:
    - name: main-worker
      image: nvcr.io/nvidia/pytorch:25.03-py3
      command: ["bash", "-c"]
      args:
        - |
          # 用 sched_getaffinity 读取真实独占核数（16），而非返回全机 128 核的 os.cpu_count()
          ALLOWED_CORES=$(python3 -c "import os; print(len(os.sched_getaffinity(0)))")
          export OMP_NUM_THREADS=$(( ALLOWED_CORES / 2 ))
          export MKL_NUM_THREADS=${OMP_NUM_THREADS}
          echo "=== 主容器绑核列表与自适应线程数 ==="
          grep "Cpus_allowed_list" /proc/self/status
          echo "Host cpu_count=$(nproc --all), Allowed=${ALLOWED_CORES}, OMP_NUM_THREADS=${OMP_NUM_THREADS}"
      resources:
        requests:
          cpu: "16"
          memory: "128Gi"
          nvidia.com/gpu: "2"
        limits:
          cpu: "16"
          memory: "128Gi"
          nvidia.com/gpu: "2"
    - name: log-sidecar
      image: busybox:1.37
      command: ["sh", "-c", "grep Cpus_allowed_list /proc/self/status && sleep 30"]
      resources:
        # sidecar requests == limits 为小数核：既保住整 Pod Guaranteed QoS，又不占用昂贵独占物理核！
        requests:
          cpu: "500m"
          memory: "512Mi"
        limits:
          cpu: "500m"
          memory: "512Mi"
```

执行`kubectl apply -f pod-cpu-pinning-verify.yaml`并分别查看两个容器日志，即可验证预期效果：
- **`main-worker`主容器**：输出`Cpus_allowed_list: 4-11,68-75`（精准独占`8`颗完整物理核共`16`个兄弟逻辑线程），且`OMP_NUM_THREADS`被安全收敛为`8`而非盲目膨胀至`128`；
- **`log-sidecar`（`sidecar`容器）**：整`Pod`状态显示`qosClass: Guaranteed`，`sidecar`则落入剩余共享`CPU`池平稳运行，不浪费半颗独占物理核。

### 整机八卡单容器内的Rank级二次绑核补齐

需要特别警惕的是：**`Kubelet CPU Manager`的隔离粒度止步于“容器边界”**。当提交一个独占整机`8`张`GPU`与`96`个独占核的分布式预训练`Pod`时，单容器内的`8`个`GPU Rank`训练子进程共享这`96`个核心，彼此之间仍会发生跨核漂移与`L3`缓存互踩。因此整机大作业务必在启动命令中补齐**框架层进程级二次绑核**：

```bash
# PyTorch 2.5+ 原生启动器：自动将 Rank 0~7 均分锁定至对应 GPU 本地的独占物理核子集
torchrun \
  --nproc_per_node=8 \
  --numa-binding=exclusive \
  train_llm.py
```

## 分池差异化投产建议与总结

算清纯`CPU`绑核的尾延迟收益账与资源弹性代价账后，千卡集群应告别“全集群一刀切”，按节点池业务属性分级落地：

1. **延迟敏感在线推理池（强推开启`static + full-pcpus-only`）**：通过物理核硬隔离消除`7 ms`分词微抖动错失`GPU`组批窗口的隐患，将线上`TPOT / TTFT P99`尾延迟波动压缩至最低，并配合平台`Webhook`自动对齐`sidecar`的`Guaranteed QoS`与偶整数核规格。
2. **多机同步预训练专池（`Kubelet`系统核隔离 + 启动器`Rank`级绑核）**：节点侧通过`reservedSystemCPUs`护住系统与`RDMA`驱动中断，容器内统一启用`torchrun --numa-binding=exclusive`并收敛`OMP_NUM_THREADS`，在百卡至千卡同步屏障前消除慢进程拖尾。
3. **交互式开发与轻量批处理池（保持默认`none`共享模式）**：免除`Guaranteed`改造、`SMTAlignmentError`拒收与`15% ~ 30%`闲置核折损，让`Jupyter`调试、权重加载与`torch.compile`即时编译充分吃满整机突发用核弹性。

当然，仅仅把`CPU`核锁住还远未触及双路服务器真正的带宽命门——倘若容器独占的是`Socket 0`的物理核，分到的却是挂在`Socket 1`上的`GPU`与`RDMA`网卡，跨路总线照样会让吞吐当场腰斩。下一篇我们将深入拆解收益与破坏力高出一个数量级的**`GPU`与内存`NUMA`同域亲和调度**。

## 参考资料

- [Kubernetes Official Documentation: Control CPU Management Policies on the Node](https://kubernetes.io/docs/tasks/administer-cluster/cpu-management-policies/)
- [Nebius Engineering Blog: Why NUMA & CPU Affinity Matters for Distributed Training on Kubernetes](https://nebius.com/blog/posts/numa-affinity-distributed-training-kubernetes)
- [IISWC 2026 Paper: Characterizing CPU-Induced Slowdowns in Multi-GPU LLM Inference (arXiv:2603.22774)](https://arxiv.org/abs/2603.22774)
- [SGLang PR #44023: CPU Affinity Optimization for Low-Jitter Token Generation](https://github.com/sgl-project/sglang/pull/44023)
- [vLLM Issue #70041: API Tokenizer Thread Migration Amplifies Continuous Batching TTFT](https://github.com/vllm-project/vllm/issues/70041)
