---
title: "62 | 大模型推理引擎原理与调优：连续批处理、PagedAttention与主流选型"
url: "https://johng.cn/ai/infra/llm-inference-engines-continuous-batching-pagedattention-and-quantization"
markdown_url: "https://johng.cn/ai/infra/llm-inference-engines-continuous-batching-pagedattention-and-quantization.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.7 推理服务与AI网关平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-10-30"
updated: "2026-10-31"
description: "静态批处理与连续显存预留会让在线推理显存浪费超六成，盲目关闭计算图更会拖垮解码延迟。剖析Prefill与Decode双阶段瓶颈、连续批处理、PagedAttention、FP8量化与投机采样，对比三大主流引擎并梳理核心调优参数与避坑准则。"
keywords: ["千卡集群实战", "大模型推理引擎", "推理引擎调优", "Prefill与Decode", "Continuous Batching", "分块预填充", "PagedAttention", "Prefix Caching", "RadixAttention", "FP8与AWQ量化", "投机采样加速", "vLLM架构", "SGLang架构", "TensorRT-LLM选型", "CUDA Graph避坑", "显存利用率调优"]
---

# 62 | 大模型推理引擎原理与调优：连续批处理、PagedAttention与主流选型

## 自回归推理特征与瓶颈剖析

![大模型自回归推理双阶段物理特征与三大核心瓶颈：Prefill算力受限与Decode访存带宽受限、批大小吞吐响应及单实例引擎攻关痛点](https://johng.cn/assets/images/image-45d7a05ae58ed5709346a52205234ae6.webp)

在上一篇通过`BuildAdmittedServicePlan`完成`Released`模型准入校验与`Model Card`基线回填后，正式进入`model-serving`核心业务模块的技术选型与单实例效能基线建设。若直接拿原生[`PyTorch`](https://github.com/pytorch/pytorch) [`HuggingFace Transformers`](https://github.com/huggingface/transformers) `generate()`循环去承载在线生产请求，单张旗舰加速卡连十几个并发都会严重排队——在着手部署无状态推理服务之前，必须先看透自回归生成内部截然分立的**两阶段物理特征**，并据此完成推理引擎选型与内核参数调优。

一次完整的大模型对话请求在底层严格经历两个计算访存比（`Arithmetic Intensity`）天差地别的阶段：

1. **预填充阶段（`Prefill Phase`）——重度算力受限（`Compute-Bound`）**：模型一次性并行读取用户输入的全部提示词（如`4096`个`Token`），通过稠密的**矩阵乘矩阵（`GEMM`）**运算算出首个输出词，并将每一层注意力机制产生的键（`Key`）与值（`Value`）张量存入显存形成`KV Cache`。此时算术强度极高，加速卡`Tensor Core`利用率瞬间拉满，直接决定了用户的**首字延迟（`TTFT`）**。
2. **解码阶段（`Decode Phase`）——重度访存带宽受限（`Memory-Bandwidth-Bound`）**：从第`2`个`Token`起，每轮步进仅输入刚生成的`1`个新`Token`，却必须把数十至上百`GB`的完整模型权重连同历史累积的`KV Cache`从`HBM`显存重新搬进计算单元执行**矩阵乘向量（`GEMV`）**。单请求解码时`90%`以上的时间花在等显存带宽搬数据上，计算核心大量闲置。

如下图所示，随着批大小（`Batch Size`）增大，`Prefill`吞吐因算力早早饱和而迅速持平，而`Decode`吞吐则因一次权重读取可同时摊薄给数十条并发请求共享而呈陡峭线性跃升：

![Prefill与Decode双阶段随Batch Size变化的吞吐响应曲线：左图Prefill阶段因算力饱和随批大小增长迅速触顶，右图Decode阶段因摊薄权重访存带宽随批大小增大实现吞吐成倍跃升](https://johng.cn/assets/images/image-ea74ef9088ed07ad9acdf4887e54319c.webp)

由此引出单实例引擎调优必须攻克的**三大工程问题**：
1. 如何让长短不一的动态请求拼成足够大的解码批次以喂饱显存带宽？
2. 如何消除变长`KV Cache`带来的显存碎片以容纳更高并发？
3. 以及如何在近乎不损精度的前提下直接削减每次搬运的权重与缓存字节数？

## 四大核心推理加速原理解析

![现代推理引擎四大核心加速原理解析：连续批处理与分块预填充、PagedAttention分页显存与前缀缓存复用、FP8低比特量化及投机采样加速](https://johng.cn/assets/images/image-1-d36a31ac9fc191104e9d9e97350dc9df.webp)

现代工业级推理引擎围绕上述三大瓶颈，构建了四项相互咬合的核心加速杠杆。

### 连续批处理与分块预填充

早期静态批处理（`Static Batching`）要求同一批次内的`8`条请求必须等最长的那条生成出`<EOS>`结束符后才能整体释放槽位——先生成完`20`个词的短请求只能陪跑空转`500`步。

**连续批处理（`Continuous Batching / Iteration-Level Scheduling`）**将调度粒度从“请求级”下沉至**“每一次前向迭代步（`Step`）级”**：每生成一个`Token`后调度器立即巡检，一旦某条序列吐出结束符便当场移出运行队列，并在下一毫秒立刻从等待队列塞入新请求填满空位。为防止突然插入一条`32K`超长提示词把同批正在流式吐词的解码请求卡住数百毫秒，单机部署默认配合开启**分块预填充（`Chunked Prefill`）**——将超长提示词切成固定预算块（如每步最多夹带`2048`个`Prefill Token`）与活跃`Decode`请求混合组批执行，兼顾高吞吐与平滑的吐词间隔。

### PagedAttention分页显存与前缀缓存复用

在没有分页机制前，引擎因无法预知用户究竟会生成`50`个还是`8192`个词，只能按最大上下文长度`max_model_len`为每条请求预先划出一整块连续物理显存，导致内部预留浪费与外部碎片高达`60% ~ 80%`。

**`PagedAttention`**借鉴操作系统虚拟内存分页思想，将`GPU`空闲`HBM`切分为固定大小（如每块容纳`16`个`Token`）的物理`KV Block`，通过逻辑块表动态按需映射非连续物理块：

![PagedAttention分页显存映射与前缀缓存复用架构：并发请求A与B经逻辑块表与vLLM APC及SGLang RadixAttention前缀索引共享GPU HBM非连续物理块并按引用计数写时复制追加独占块](https://johng.cn/assets/images/image-4-425e1f5d55ae51e09b1cb39ccf07ca25.webp)

在此基础上，引擎自然衍生出**前缀缓存自动复用（`Prefix Caching`）**：[`vLLM`](https://github.com/vllm-project/vllm)通过链式块哈希索引实现自动前缀缓存（`APC`），而[`SGLang`](https://github.com/sgl-project/sglang)则构建支持`LRU`淘汰的基数树（`RadixAttention`）——只要多轮对话、智能体循环或共享系统提示词的前缀`Token`序列一致，新请求直接命中物理块引用（`Ref+1`），**彻底跳过重复的`Prefill`矩阵计算**，将长上下文首字延迟削减`50% ~ 80%`（这也正是后续智能路由模块按前缀亲和选点与网关兑现`cached_tokens`折扣的物理根基）。

### 低比特量化与投机采样加速

既然`Decode`瓶颈卡在`HBM`显存读写字节数上，最直接的突破口就是**压缩字节体积**与**一次访存并行多吐词**：

1. **硬件原生`FP8`与权重量化（[`AWQ`](https://github.com/mit-han-lab/llm-awq) / [`GPTQ`](https://github.com/IST-DASLab/gptq)）**：将`BF16`（`2 Bytes`）权重与`KV Cache`压缩为`FP8 (W8A8)`，不仅单卡可用并发缓存容量瞬间翻倍，还能调用现代加速卡原生`FP8 Tensor Core`获得约`1.6 ~ 1.9`倍吞吐提升且精度近乎无损；显存受限卡型则可采用`AWQ / GPTQ INT4 (W4A16)`仅权重量化将权重体积压缩至四分之一。
2. **投机采样（`Speculative Decoding` / [`EAGLE`](https://github.com/SafeAILab/EAGLE) / `MTP`）**：利用极轻量的草稿头（如模型原生多`Token`预测头`MTP`或`EAGLE`特征预测层）低成本连续猜出未来`3 ~ 5`个候选`Token`，再交由主模型在**单次权重读取的前向过程中并行验证**全部候选词——在输出分布`100%`等价无损的前提下，将中低并发下的单请求吐词速度提升`1.8 ~ 2.5`倍。

## 三大主流推理引擎选型对比

![三大主流推理引擎架构对比与平台选型参考：vLLM、SGLang无状态运行时与TensorRT-LLM静态编译特性对照及场景分流](https://johng.cn/assets/images/image-2-917eb464ac38ca68ead180dbd2490f78.webp)

在大仓`inference`模块构建标准化无状态运行时镜像目录时，业界广泛采用的三类主流推理引擎分别是**[`vLLM`](https://github.com/vllm-project/vllm)**、**[`SGLang`](https://github.com/sgl-project/sglang)**与**[`TensorRT-LLM`](https://github.com/NVIDIA/TensorRT-LLM)**。三者均实现了连续批处理与分页`KV Cache`等核心机制，但在调度流水线、前缀缓存数据结构、生态边界与工程交付成本上各具侧重。

### vLLM通用无状态推理引擎

由加州大学伯克利分校`Sky Computing Lab`发起并演进为大型开源社区维护的**[`vLLM`](https://github.com/vllm-project/vllm)**，是当前云原生推理平台中应用广泛、生态完备的无状态推理运行时：

![vLLM官方首页概览：强调高吞吐与显存高效的开源大模型推理引擎定位，以及易用接入、PagedAttention高速调度与成本优化三大特性](https://johng.cn/assets/images/vllm-official-a8ad7cdf57f90c118880e627037892d7.webp)

- **架构特点**：首创`PagedAttention`分页显存管理机制，并在`V1`架构中重构出多进程异步解耦的`EngineCore`流水线——将`API`请求解析、分词与`GPU`前向执行隔离并行，默认集成基于链式块哈希索引的自动前缀缓存（`APC`）与分块预填充，显著压降`CPU`侧调度开销。
- **工程与生态特征**：开箱直读标准[`Safetensors`](https://github.com/safetensors/safetensors)权重并提供兼容`OpenAI API`的服务接口；新开源模型与量化格式社区适配响应快，多`LoRA`高密复用能力成熟，且在`NVIDIA GPU`之外对`AMD ROCm`及多种异构加速芯片的生态兼容面较广。
- **适用场景**：**多模型高频迭代上线、常规在线对话与`RAG`问答、单基座多`LoRA`复用，以及需要跨多类异构芯片池统一运行时标准的云原生推理服务**。

### SGLang前缀复用与结构化推理引擎

由`LMSYS`团队发起的**[`SGLang`](https://github.com/sgl-project/sglang)**最初面向复杂大模型程序与结构化生成协同优化而设计，如今已发展为高吞吐、低调度开销的生产级推理运行时：

![SGLang官方首页概览：面向大语言模型与多模态模型的高性能推理服务框架定位及产业生态应用全景](https://johng.cn/assets/images/sglang-official-b0b64650105e074dbfc1de9820d03f03.webp)

- **架构特点**：首创基于基数树（`Radix Tree`）的`RadixAttention`前缀缓存机制，天然支持多轮对话、树搜索与多分支`Agent`轨迹间的`KV Cache`细粒度共享及`LRU`动态淘汰；配合**零开销`CPU`重叠调度器**（`Zero-Overhead Batch Scheduler`）在`GPU`执行当前批次时提前准备下一批次元数据，并集成[`XGrammar`](https://github.com/mlc-ai/xgrammar)有限状态机掩码引擎，高效支撑正则与`JSON Schema`约束解码。
- **工程与生态特征**：与`vLLM`同样支持免离线编译直读[`Safetensors`](https://github.com/safetensors/safetensors)权重与兼容`OpenAI API`；针对`DeepSeek`等大型稀疏`MoE`架构在专家并行（`EP`）、数据并行注意力（`DP Attention`）与`PD`分离等路径上优化紧密，在高前缀复用与大型`MoE`吞吐场景表现突出。
- **适用场景**：**高频多轮`Agent`工具调用循环、共享超长系统提示词、严格`JSON / Schema`结构化输出以及`DeepSeek`等大型稀疏`MoE`模型的生产承载**。

### TensorRT-LLM深度硬件融合推理引擎

由`NVIDIA`官方开源的**[`TensorRT-LLM`](https://github.com/NVIDIA/TensorRT-LLM)**面向`NVIDIA GPU`全代际架构打造，核心理念是通过底层算子融合与硬件特性深度协同，充分释放同代硬件的计算与显存带宽潜力：

![NVIDIA TensorRT-LLM官方开发者平台概览：面向NVIDIA GPU生态提供模块化Python运行时、PyTorch原生模型定义与生产级高性能推理优化能力](https://johng.cn/assets/images/tensorrt-llm-official-6868e1384f78955b324209397bcdf752.webp)

- **架构特点**：经典路线依托`TensorRT`执行**静态图提前编译**（`AOT`），在离线阶段按目标显卡架构完成计算图层融合、自定义`CUDA Kernel`择优与低比特量化（支持`FP8`、`INT4`及新一代硬件原生`FP4`）；此外，新版本已补充原生`PyTorch`后端与`trtllm-serve`服务入口，可在免编译模式下直接加载标准权重，在部署灵活性与静态编译性能之间提供双路径选择。
- **工程与生态特征**：若采用经典的`AOT`静态编译路线，产出的`.engine`制品与显卡型号、`CUDA / TensorRT`版本及最大序列长度强绑定，跨卡型升级与多模型高频迭代的运维门槛相对较高；即便启用`PyTorch`后端缓和了编译摩擦，整套运行时仍深度绑定`NVIDIA GPU`生态，且在动态多分支前缀共享的灵活性上弱于专为复杂`Agent`流设计的方案。
- **适用场景**：**完全运行在同构`NVIDIA GPU`专属资源池、主力模型与上下文规格长期稳定固化，且对单卡稳态吞吐与极低尾延迟有严苛诉求的专用推理池**。

### 三大推理引擎横向对比与选型建议

拆解三类引擎的底层机理后，可以清晰看到它们的核心差异落在“**生态通用与异构兼容**”、“**前缀树复用、结构化输出与`MoE`优化**”以及“**硬件深度融合与静态编译收益**”三条权衡轴上：

| 评估维度 | **[`vLLM`](https://github.com/vllm-project/vllm)** | **[`SGLang`](https://github.com/sgl-project/sglang)** | **[`TensorRT-LLM`](https://github.com/NVIDIA/TensorRT-LLM)** |
| :---: | :--- | :--- | :--- |
| **核心架构特点** | `PagedAttention`分页显存与`V1`多进程异步流水线，新模型适配响应快 | `RadixAttention`前缀树、零开销`CPU`重叠调度器与[`XGrammar`](https://github.com/mlc-ai/xgrammar)约束解码，对大型`MoE`优化深入 | `AOT`静态图编译深度融合自定义`CUDA Kernel`（新版亦补充`PyTorch`后端与`trtllm-serve`），充分释放同代硬件潜力 |
| **前缀与复杂流表现** | 链式块哈希缓存（`APC`），满足常规多轮对话与标准`API`复用 | **基数树多分支共享效率高**，擅长多轮`Agent`工具循环、树搜索与复杂结构化输出 | 支持分页`KV`块复用，但动态多分支与复杂结构化流的灵活性弱于前两者 |
| **硬件与生态兼容** | **生态覆盖广**，支持`NVIDIA`、`AMD ROCm`及多种异构芯片，多`LoRA`支持成熟 | 重点覆盖`NVIDIA / AMD`主流加速卡，社区对开源新模型与`MoE`跟进紧密 | 深度绑定`NVIDIA GPU`生态（`CUDA / TensorRT`），跨芯片异构池难以直接迁移 |
| **工程交付门槛** | **极低**（开箱直读[`Safetensors`](https://github.com/safetensors/safetensors)权重，无离线编译负担） | **低**（同样直读标准权重并兼容`OpenAI API`，运维契约简洁） | **中高**（经典`AOT`路线需按卡型、驱动与最大长度离线编译`.engine`制品；新版`PyTorch`后端有所缓和） |
| **目录选配定位** | **通用型无状态运行时**（多模型敏捷上线、常规对话、多`LoRA`与异构资源池） | **高前缀复用与`MoE`运行时**（高频`Agent`、严格`JSON`约束输出与大型稀疏`MoE`池） | **同构`NVIDIA`专池性能优化选项**（模型与硬件规格长期锁定的稳态吞吐专案） |

基于上述能力边界与工程成本权衡，企业级训推一体平台的`inference`模块可按业务负载特征实施分流选配：

- **常规多模型、单基座多`LoRA`与异构算力池选用`vLLM`**：依托免编译加载、广泛的模型覆盖与跨芯片兼容能力，以较低的运维复杂度统一承接日常对话、`RAG`与多租微调业务；
- **多轮`Agent`、严格结构化输出与大型稀疏`MoE`池选用`SGLang`**：借助`RadixAttention`多分支前缀复用、零开销重叠调度与高效`JSON`约束解码，压降复杂调用链路的`TTFT`并提升吞吐；
- **规格长期固化的同构`NVIDIA`核心池按需评估`TensorRT-LLM`**：当单一主力模型的硬件规格、上下文上限与版本周期高度稳定时，可引入其静态编译或原生硬件算子链路作为特定性能专案对照接入。

据此，**本专栏`inference`模块的标准无状态运行时目录预置`vLLM`与`SGLang`双引擎按业务特征选配**（`TensorRT-LLM`作为模型与硬件规格长期锁定的特定性能专案按需接入）。

## 单实例核心调优参数与生产避坑

完成引擎选型后，单实例吞吐与尾延迟表现高度依赖运行时参数与显存预算的精细配合。下面以通用覆盖面较广的**`vLLM`**为例（`SGLang`对应参数语义一致，仅命令行标志名略有差异），梳理生产基线必须受控的核心调优参数与高频避坑红线。

### 核心运行参数与显存调优矩阵

| 参数维度 | `vLLM`关键参数示例 | `SGLang`对应参考 | 生产基线建议与调优机理 |
| :---: | :--- | :--- | :--- |
| **并行与量化** | `--tensor-parallel-size=4`<br/>`--quantization=fp8`<br/>`--kv-cache-dtype=fp8` | `--tp 4`<br/>`--quantization fp8`<br/>`--kv-cache-dtype fp8_e5m2` | 优先承接评测准入回填的`Model Card`基线；支持原生`FP8`的卡型同步压缩权重与`KV Cache`，使并发分页容量直接翻倍 |
| **显存水位上限** | `--gpu-memory-utilization=0.92` | `--mem-fraction-static 0.88` | **严禁拉满至`0.98`**；建议控制在`0.90 ~ 0.93`（`SGLang`按静态池比例预留），留足`7% ~ 10%`吸收`NCCL`通信缓冲、`CUDA Graph`与峰值激活防`OOM` |
| **分块预填充与批预算** | `--enable-chunked-prefill`<br/>`--max-num-batched-tokens=8192` | `--chunked-prefill-size 8192` | 限制单步混合批次中夹带的总`Token`数上限：值过小会压低长提示词`Prefill`吞吐，过大则会使活跃`Decode`请求的`ITL`尾延迟出现毛刺 |
| **前缀缓存复用** | `--enable-prefix-caching` | 默认开启`RadixAttention` | 多轮对话、统一系统提示词与`Agent`循环场景默认启用；配合`/metrics`中的`vllm:prefix_cache_hits_total`与`vllm:kv_cache_usage_perc`持续校验命中率 |
| **日志与`CPU`减负** | `--disable-log-requests` | `--log-level warning` | 高并发下逐条打印完整请求文本会造成严重`CPU`与标准输出`I/O`抖动；请求审计统一收口至上游企业级`AI`网关，引擎侧仅保留异常日志与指标暴露 |

### 生产调优高频避坑与护栏

1. **`CUDA Graph`捕获耗时与显存预留平衡**：默认开启`CUDA Graph`可将小批次解码阶段的`CPU`算子发射开销压至最低——**切勿为图启动快而随意添加`--enforce-eager`关闭计算图**，否则高并发解码`TPOT`往往恶化`20% ~ 35%`。由于引擎启动阶段录制多档`Batch Size`计算图会额外消耗`30 ~ 90`秒及`1 ~ 3 GiB`显存，生产清单务必独立配置宽裕的`startupProbe`（例如`periodSeconds: 5`、`failureThreshold: 120`提供`600`秒冷启窗口，防止被`livenessProbe`误杀陷入重启死循环）。
2. **多卡`TP`机内共享内存（`/dev/shm`）扩容**：单机`TP=2/4/8`张量并行依赖`NCCL`共享内存与`PyTorch IPC`零拷贝通信，容器默认的`64 MiB` `/dev/shm`极易引发启动崩溃或通信降级，生产部署需显式挂载内存型`emptyDir`（`medium: Memory`），并按`Pod`内存限额的`1/2`设置`sizeLimit`（按需分配，与进程共享`cgroup`内存账本）。
3. **以真实`Prometheus`指标闭环验参**：切忌仅凭单条请求响应快慢判断调优效果，参数变更后应结合`/metrics`端点重点核验三组信号——`vllm:kv_cache_usage_perc`（是否长期贴近`100%`导致频繁换出重算；旧版镜像为`vllm:gpu_cache_usage_perc`）、`vllm:num_requests_waiting`（排队深度是否平稳）以及前缀缓存命中率变化，为后续弹性伸缩与容量规划提供真实数据依据。

## 总结

大模型推理引擎原理与调优为在线推理池立住了单实例效能与选型基线：

1. **顺应双阶段物理规律组合四大加速杠杆**：用连续批处理与分块预填充摊薄`Decode`访存并隔离长提示词阻塞，用`PagedAttention`与`APC / RadixAttention`消灭显存碎片与重复`Prefill`计算，再借`FP8`量化与投机采样突破显存带宽上限。
2. **按业务特征选配`vLLM`与`SGLang`无状态运行时目录**：常规多模型对话、单基座多`LoRA`与异构适配优先选配`vLLM`，高频多轮`Agent`、复杂结构化约束输出与大型稀疏`MoE`场景灵活选用`SGLang`，规格长期固化的同构`NVIDIA`专池按需评估`TensorRT-LLM`。
3. **守住单实例生产调优护栏**：默认保留`CUDA Graph`并配齐宽裕`startupProbe`与`0.90 ~ 0.93`显存上限、合理标定分块预填充批预算、扩容`/dev/shm`共享内存，并以`/metrics`分页缓存水位与命中率指标闭环验收。

明确引擎选型与单实例调优参数后，真正决定企业在线推理服务能否稳定、高并发、低成本落地的核心工程考验随之而来：百`GB`级模型权重如何在无共享网盘挂载的前提下实现版本治理、卷挂载选型、同机防写冲突落盘与单基座多`LoRA`安全复用？下一篇我们将进入核心实战篇章——拆解**无状态模型部署实战**。

## 参考资料

- [vLLM: High-Throughput and Memory-Efficient Inference Engine for LLMs](https://github.com/vllm-project/vllm)
- [SGLang: Fast Serving Framework for Large Language Models and VLMs](https://github.com/sgl-project/sglang)
- [NVIDIA TensorRT-LLM: TensorRT Toolbox for Optimized LLM Inference](https://github.com/NVIDIA/TensorRT-LLM)
- [XGrammar: Flexible and Efficient Structured Generation Engine for LLMs](https://github.com/mlc-ai/xgrammar)
- [Efficient Memory Management for Large Language Model Serving with PagedAttention (SOSP)](https://arxiv.org/abs/2309.06180)
- [SGLang: Efficient Execution of Structured Language Model Programs (RadixAttention)](https://arxiv.org/abs/2312.07104)
- [AWQ: Activation-aware Weight Quantization for LLM Compression](https://github.com/mit-han-lab/llm-awq)
- [EAGLE: Speculative Sampling Requires Rethinking Feature Uncertainty](https://github.com/SafeAILab/EAGLE)
