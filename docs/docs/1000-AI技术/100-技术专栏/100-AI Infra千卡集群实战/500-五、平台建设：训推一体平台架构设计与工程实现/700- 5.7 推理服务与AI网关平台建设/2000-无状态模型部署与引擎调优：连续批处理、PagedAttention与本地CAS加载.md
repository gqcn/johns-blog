---
slug: "/ai/thousand-gpu-cluster/llm-inference-engines-continuous-batching-pagedattention-and-quantization"
title: "57 | 无状态模型部署与引擎调优：连续批处理、PagedAttention与本地CAS加载"
hide_title: true
keywords:
  - 千卡集群实战
  - 无状态模型部署
  - 大模型推理引擎
  - Prefill与Decode
  - Continuous Batching
  - 分块预填充
  - PagedAttention
  - Prefix Caching
  - RadixAttention
  - FP8与AWQ量化
  - 投机采样加速
  - 本地NVMe CAS缓存
  - 多LoRA动态热挂载
  - vLLM与SGLang调优
  - CUDA Graph避坑
  - Ubuntu 26.04实战
description: "静态批处理与连续显存预留会让在线推理显存浪费超六成，盲目挂载跨节点共享网盘更会引爆扩容冷启动风暴。剖析推理双阶段物理特征、连续批处理、分页注意力与量化机制，对比主流引擎并落地本地NVMe CAS无状态加载与多LoRA复用。"
toc_max_heading_level: 3
date: "2026-12-04"
last_update:
  date: "2026-12-15"
---

## 自回归推理特征与瓶颈剖析

![大模型自回归推理双阶段物理特征与三大核心瓶颈：Prefill算力受限与Decode访存带宽受限、批大小吞吐响应及单实例引擎攻关痛点](<assets/大模型推理引擎核心原理与调优：连续批处理、PagedAttention与量化加速/image.webp>)

在上一篇通过`BuildAdmittedServicePlan`完成`Released`模型准入校验与`Model Card`基线回填后，紧接着便进入`model-serving`核心业务模块的第一项实战任务：**将几十至上百`GB`的定稿模型权重部署为高吞吐、低尾延迟的单节点无状态推理服务**。若直接拿原生[`PyTorch`](https://github.com/pytorch/pytorch) [`HuggingFace Transformers`](https://github.com/huggingface/transformers) `generate()`循环去承载生产请求，单张旗舰加速卡连十几个并发都会严重排队——要做好模型部署与参数调优，首先必须看透自回归生成内部截然分立的**两阶段物理特征**。

### Prefill算力受限与Decode显存带宽受限

一次完整的大模型对话请求在底层严格经历两个计算访存比（`Arithmetic Intensity`）天差地别的阶段：

1. **预填充阶段（`Prefill Phase`）——重度算力受限（`Compute-Bound`）**：模型一次性并行读取用户输入的全部提示词（如`4096`个`Token`），通过稠密的**矩阵乘矩阵（`GEMM`）**运算算出首个输出词，并将每一层注意力机制产生的键（`Key`）与值（`Value`）张量存入显存形成`KV Cache`。此时算术强度极高，加速卡`Tensor Core`利用率瞬间拉满，直接决定了用户的**首字延迟（`TTFT`）**。
2. **解码阶段（`Decode Phase`）——重度访存带宽受限（`Memory-Bandwidth-Bound`）**：从第`2`个`Token`起，每轮步进仅输入刚生成的`1`个新`Token`，却必须把数十至上百`GB`的完整模型权重连同历史累积的`KV Cache`从`HBM`显存重新搬进计算单元执行**矩阵乘向量（`GEMV`）**。单请求解码时`90%`以上的时间花在等显存带宽搬数据上，计算核心大量闲置。

如下图所示，随着批大小（`Batch Size`）增大，`Prefill`吞吐因算力早早饱和而迅速持平，而`Decode`吞吐则因一次权重读取可同时摊薄给数十条并发请求共享而呈陡峭线性跃升：

![Prefill与Decode双阶段随Batch Size变化的吞吐响应曲线：左图Prefill阶段因算力饱和随批大小增长迅速触顶，右图Decode阶段因摊薄权重访存带宽随批大小增大实现吞吐成倍跃升](<../../../../600-推理服务/assets/PD(Prefill&Decode)分离介绍/image.webp>)

由此引出单实例引擎调优必须攻克的**三大工程问题**：如何让长短不一的动态请求拼成足够大的解码批次以喂饱显存带宽？如何消除变长`KV Cache`带来的显存碎片以容纳更高并发？以及如何在近乎不损精度的前提下直接削减每次搬运的权重与缓存字节数？

## 四大核心推理加速原理解析

![现代推理引擎四大核心加速原理解析：连续批处理与分块预填充、PagedAttention分页显存与前缀缓存复用、FP8低比特量化及投机采样加速](<assets/大模型推理引擎核心原理与调优：连续批处理、PagedAttention与量化加速/image-1.webp>)

现代工业级推理引擎围绕上述三大瓶颈，构建了四项相互咬合的核心加速杠杆。

### 连续批处理与分块预填充

早期静态批处理（`Static Batching`）要求同一批次内的`8`条请求必须等最长的那条生成出`<EOS>`结束符后才能整体释放槽位——先生成完`20`个词的短请求只能陪跑空转`500`步。

**连续批处理（`Continuous Batching / Iteration-Level Scheduling`）**将调度粒度从“请求级”下沉至**“每一次前向迭代步（`Step`）级”**：每生成一个`Token`后调度器立即巡检，一旦某条序列吐出结束符便当场移出运行队列，并在下一毫秒立刻从等待队列塞入新请求填满空位。为防止突然插入一条`32K`超长提示词把同批正在流式吐词的解码请求卡住数百毫秒，单机部署默认配合开启**分块预填充（`Chunked Prefill`）**——将超长提示词切成固定预算块（如每步最多夹带`2048`个`Prefill Token`）与活跃`Decode`请求混合组批执行，兼顾高吞吐与平滑的吐词间隔。

### PagedAttention分页显存与前缀缓存复用

在没有分页机制前，引擎因无法预知用户究竟会生成`50`个还是`8192`个词，只能按最大上下文长度`max_model_len`为每条请求预先划出一整块连续物理显存，导致内部预留浪费与外部碎片高达`60% ~ 80%`。

**`PagedAttention`**借鉴操作系统虚拟内存分页思想，将`GPU`空闲`HBM`切分为固定大小（如每块容纳`16`个`Token`）的物理`KV Block`，通过逻辑块表动态按需映射非连续物理块：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 460, "nodeSpacing": 16, "rankSpacing": 80, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart LR
    subgraph ReqA ["<span style='white-space:nowrap'><b>请求 A 逻辑序列视图</b></span>"]
        direction TB
        LA2["<b>逻辑块 2</b>：用户追问 A"]
        LA0["<b>逻辑块 0</b>：系统提示词"]
        LA1["<b>逻辑块 1</b>：RAG 背景文档"]
    end

    subgraph ReqB ["<span style='white-space:nowrap'><b>请求 B 逻辑序列视图</b></span>"]
        direction TB
        LB0["<b>逻辑块 0</b>：系统提示词"]
        LB1["<b>逻辑块 1</b>：RAG 背景文档"]
        LB2["<b>逻辑块 2</b>：用户追问 B"]
    end

    subgraph PhysHBM ["<span style='white-space:nowrap'><b>GPU HBM 物理分页 KV 池</b>（零碎片 · 引用计数写时复制）</span>"]
        direction TB
        PB9["<b>物理块 #9</b>（Ref=1 · 请求 A 独占追加）"]
        PB7["<b>物理块 #7</b>（Ref=2 · 系统提示词哈希共享）"]
        PB2["<b>物理块 #2</b>（Ref=2 · RAG 前缀哈希共享）"]
        PB4["<b>物理块 #4</b>（Ref=1 · 请求 B 独占追加）"]
    end

    LA2 --> PB9
    LA0 ==> PB7
    LB0 ==> PB7
    LA1 ==> PB2
    LB1 ==> PB2
    LB2 --> PB4

    classDef reqA fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef reqB fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef shared fill:#ECFDF5,stroke:#059669,stroke-width:1.8px,color:#065F46;
    classDef privA fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef privB fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class LA0,LA1,LA2 reqA;
    class LB0,LB1,LB2 reqB;
    class PB7,PB2 shared;
    class PB9 privA;
    class PB4 privB;

    style ReqA fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style ReqB fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
    style PhysHBM fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#1E293B;
```

在此基础上，引擎自然衍生出**前缀缓存自动复用（`Prefix Caching`）**：[`vLLM`](https://github.com/vllm-project/vllm)通过链式块哈希索引实现自动前缀缓存（`APC`），而[`SGLang`](https://github.com/sgl-project/sglang)则构建支持`LRU`淘汰的基数树（`RadixAttention`）——只要多轮对话、智能体循环或共享系统提示词的前缀`Token`序列一致，新请求直接命中物理块引用（`Ref+1`），**彻底跳过重复的`Prefill`矩阵计算**，将长上下文首字延迟削减`50% ~ 80%`（这也正是后续智能路由模块按前缀亲和选点与网关兑现`cached_tokens`折扣的物理根基）。

### 低比特量化与投机采样加速

既然`Decode`瓶颈卡在`HBM`显存读写字节数上，最直接的突破口就是**压缩字节体积**与**一次访存并行多吐词**：

1. **硬件原生`FP8`与权重量化（[`AWQ`](https://github.com/mit-han-lab/llm-awq) / [`GPTQ`](https://github.com/IST-DASLab/gptq)）**：将`BF16`（`2 Bytes`）权重与`KV Cache`压缩为`FP8 (W8A8)`，不仅单卡可用并发缓存容量瞬间翻倍，还能调用现代加速卡原生`FP8 Tensor Core`获得约`1.6 ~ 1.9`倍吞吐提升且精度近乎无损；显存受限卡型则可采用`AWQ / GPTQ INT4 (W4A16)`仅权重量化将权重体积压缩至四分之一。
2. **投机采样（`Speculative Decoding` / [`EAGLE`](https://github.com/SafeAILab/EAGLE) / `MTP`）**：利用极轻量的草稿头（如模型原生多`Token`预测头`MTP`或`EAGLE`特征预测层）低成本连续猜出未来`3 ~ 5`个候选`Token`，再交由主模型在**单次权重读取的前向过程中并行验证**全部候选词——在输出分布`100%`等价无损的前提下，将中低并发下的单请求吐词速度提升`1.8 ~ 2.5`倍。

## 三大主流推理引擎选型对比

![三大主流推理引擎架构对比与平台选型参考：vLLM、SGLang无状态运行时与TensorRT-LLM静态编译特性对照及场景分流](<assets/大模型推理引擎核心原理与调优：连续批处理、PagedAttention与量化加速/image-2.webp>)

在大仓`inference`模块构建标准化无状态运行时镜像目录时，业界主要由**[`vLLM`](https://github.com/vllm-project/vllm)**、**[`SGLang`](https://github.com/sgl-project/sglang)**与**[`TensorRT-LLM`](https://github.com/NVIDIA/TensorRT-LLM)**三大引擎构成，各自适用边界清晰：

| 评估维度 | **[`vLLM`](https://github.com/vllm-project/vllm)** | **[`SGLang`](https://github.com/sgl-project/sglang)** | **[`TensorRT-LLM`](https://github.com/NVIDIA/TensorRT-LLM)** |
| :---: | :--- | :--- | :--- |
| **核心架构优势** | 首创`PagedAttention`与`V1`异步流水线架构，新模型适配响应快、异构芯片生态兼容性广 | 首创`RadixAttention`前缀树、零开销`CPU`重叠调度器与高性能结构化`JSON`约束解码，对原生`MoE`架构优化深入 | 静态图提前编译（`AOT`）深度融合自定义`CUDA Kernel`，在同代硬件上可充分释放静态图吞吐潜力 |
| **前缀与复杂流表现** | 链式哈希块缓存（`APC`），适合常规多轮对话与标准`API`服务 | **基数树多分支共享效率高**，适合多轮`Agent`工具循环、树搜索与`DeepSeek`等`MoE`模型 | 支持上下文块复用，但在动态多分支场景下灵活性弱于前两者 |
| **工程交付门槛** | **极低**（开箱直读[`Safetensors`](https://github.com/safetensors/safetensors)权重启动） | **低**（与`vLLM`同样直读标准权重，兼容`OpenAI API`） | **高**（需绑定驱动、架构与最大长度预先离线编译`Engine`制品） |
| **目录选配定位** | **通用型无状态运行时**（适合多模型敏捷上线、常规对话与异构资源池承载） | **高前缀复用与`MoE`无状态运行时**（适合多轮`Agent`、结构化输出与大型`MoE`模型） | 适合模型与硬件规格长期锁定的同构专池（标准无状态目录通常作为特定性能专案接入） |

基于上述分工，**本专栏`inference`模块的标准无状态运行时目录预置`vLLM`与`SGLang`双引擎按业务特征选配**（`TensorRT-LLM`作为模型与硬件规格长期锁定的特定性能专案按需接入）；下文关于本地`NVMe CAS`加载、多`LoRA`热挂载与生产参数调优的实战部署清单，均以通用覆盖面较广的**`vLLM`**为例展开演示。

## 本地CAS加载与多LoRA复用实战

![纯无状态本地NVMe CAS缓存加载架构与生产级调优避坑：Model-Fetcher十六路并发拉取、vLLM关键调优参数及CUDA Graph与SSE优雅排水护栏](<assets/大模型推理引擎核心原理与调优：连续批处理、PagedAttention与量化加速/image-3.webp>)

在落地无状态部署模块时，严格遵循[资产平台底层存储编排与大制品加速建设](/ai/thousand-gpu-cluster/unified-asset-registry-csi-multipart-upload-and-image-commit)确立的存储解耦原则：**在线推理容器不挂载`XSKY MeshFS`跨节点共享网盘，而是依托节点本地`NVMe CAS`只读缓存盘实现快速拉起与多底座复用**。

### 节点本地NVMe CAS缓存加载与多LoRA热挂载

1. **防冷启动风暴的`model-fetcher`并发缓存机制**：每个推理`Pod`启动期由自动注入的`model-fetcher InitContainer`，按不可变模型`@sha256`摘要检查宿主机本地`NVMe`内容寻址缓存目录（`/var/lib/ai-platform/model-cache/<sha256>`，加本地文件锁防同机多副本并发重复下载）；若本机首次调度未命中，以`16`路并发流从内网`XSKY XEOS`对象存储拉取分片校验落盘并原子`rename`就位，随后以`readOnly: true`挂载进主推理容器。一旦同节点发生容器重启或二次扩容，百`GB`权重均可直接命中本地`NVMe`秒级映射入显存。
2. **单基座共享`HBM`的多`LoRA`动态热挂载（`Multi-LoRA Serving`）**：企业内部常有客服、法务、财报抽取等十余个部门各自微调了基于同一基座（如`Qwen2.5-72B`）的轻量`LoRA`适配器（单个仅数百`MB`）。若为每个`LoRA`独占部署一组`4`卡实例，显存与卡时将成倍浪费。`model-serving`模块支持开启`--enable-lora`多租共享模式：多个业务`LoRA`适配器在同一批次内**共享单份冻结基座`HBM`显存**，通过分批矩阵加权内核（`Punica / S-LoRA Kernel`）按请求携带的逻辑`model`名动态路由至对应适配器，并支持经受控管理接口在线热注册（`/v1/load_lora_adapter`）新晋升的`Released LoRA`版本而无需重启基座容器。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 460, "nodeSpacing": 20, "rankSpacing": 48, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Pull ["<span style='white-space:nowrap'><b>① 启动期无状态并发拉取（彻底隔离训练共享网盘）</b></span>"]
        direction LR
        S3["<b>XSKY XEOS 对象存储</b><br/>Released Safetensors 基座与 LoRA"] ==>|"<span style='white-space:nowrap'>未命中时 16 路并发拉取</span>"| Init["<b>InitContainer: model-fetcher</b><br/>文件锁防重 · SHA-256 校验原子落盘"]
    end

    subgraph Serve ["<span style='white-space:nowrap'><b>② 节点本地缓存只读投影与单基座多 LoRA 显存复用</b></span>"]
        direction LR
        Cache["<b>宿主机本地 NVMe CAS 缓存盘</b><br/>同机重启或扩容秒级只读命中"] ==>|"<span style='white-space:nowrap'>readOnly 挂载 /models</span>"| Engine["<b>无状态推理主容器（vLLM / SGLang）</b><br/>单份基座 HBM + 多业务 LoRA 动态热挂载"]
    end

    Pull ==>|"<span style='white-space:nowrap'>落盘至宿主机受控 CAS 目录</span>"| Serve

    classDef s1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef s2 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class S3,Init s1;
    class Cache,Engine s2;

    style Pull fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Serve fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

### Ubuntu 26.04生产部署与调优配置清单

下面以`Ubuntu 26.04 LTS`无状态推理节点为例，给出集成无状态本地`CAS`缓存拉取、`FP8`量化、前缀缓存、分块预填充、多`LoRA`复用及优雅排水钩子的单机`4`卡`vLLM Deployment`生产清单：

```yaml
# stateless-vllm-deployment.yaml —— 纯无状态本地 CAS 加载与内核参数调优的 vLLM 推理服务清单
apiVersion: apps/v1
kind: Deployment
metadata:
  name: qwen25-72b-fp8-infer
  namespace: ws-infer-prod
  labels:
    platform.ai/workload-type: stateless-inference
spec:
  replicas: 2
  selector:
    matchLabels:
      app: qwen25-72b-fp8-infer
  template:
    metadata:
      labels:
        app: qwen25-72b-fp8-infer
    spec:
      automountServiceAccountToken: false # 生产无状态推理沙箱关闭 K8s 令牌挂载封堵横向越权
      terminationGracePeriodSeconds: 90
      volumes:
        - name: dshm
          emptyDir:
            medium: Memory
            sizeLimit: 32Gi # 支撑 TP=4 机内 NCCL 共享内存与 PyTorch IPC 零拷贝通信
        - name: node-model-cache
          hostPath:
            path: /var/lib/ai-platform/model-cache
            type: DirectoryOrCreate # 仅使用宿主机本地 NVMe 缓存盘，严禁挂载 MeshFS 跨节点共享网盘
      initContainers:
        - name: model-fetcher
          image: harbor.ai.internal/platform/model-fetcher:1.4-ubuntu26.04
          args:
            - "--artifact-uri=s3://ai-artifacts/cas/models/qwen25-72b-fp8@sha256:9f4c2a..."
            - "--cache-root=/cache"
            - "--concurrency=16"
          volumeMounts:
            - { name: node-model-cache, mountPath: /cache }
      containers:
        - name: vllm-engine
          image: harbor.ai.internal/infer/vllm-openai:ubuntu26.04
          ports:
            - { containerPort: 8000, name: http-openai }
          command: ["vllm", "serve", "/models/qwen25-72b-fp8@sha256:9f4c2a..."]
          args:
            - "--served-model-name=qwen2.5-72b-instruct"
            - "--tensor-parallel-size=4"
            - "--quantization=fp8"
            - "--kv-cache-dtype=fp8"              # 开启 FP8 KV Cache 将并发分页缓存容量翻倍
            - "--gpu-memory-utilization=0.92"     # 预留 8% 显存吸收 NCCL 与峰值激活，防突发 OOM
            - "--max-model-len=32768"
            - "--max-num-batched-tokens=8192"     # 配合分块预填充控制单步计算时延毛刺
            - "--enable-prefix-caching"           # 开启链式块哈希前缀缓存复用
            - "--enable-chunked-prefill"          # 防止超长 Prompt 阻塞同批次活跃 Decode 请求
            - "--enable-lora"                     # 允许在单份基座显存上动态热挂载多业务线 LoRA 适配器
            - "--max-loras=8"
            - "--max-lora-rank=64"
            - "--disable-log-requests"            # 高并发下关闭逐条请求标准输出打印降低 CPU 抖动
          lifecycle:
            preStop:
              exec:
                command: ["/bin/sh", "-c", "sleep 15"] # 预留窗口供上游网关摘流并排空在途 SSE 响应
          startupProbe:
            httpGet: { path: /health, port: 8000 }
            periodSeconds: 5
            failureThreshold: 120 # 容纳大模型首次加载权重与录制 CUDA Graph 的启动窗口 (600s)
          readinessProbe:
            httpGet: { path: /health, port: 8000 }
            periodSeconds: 5
          resources:
            requests: { cpu: "32", memory: "160Gi", nvidia.com/gpu: "4" }
            limits:   { cpu: "32", memory: "160Gi", nvidia.com/gpu: "4" }
          volumeMounts:
            - { name: dshm, mountPath: /dev/shm }
            - { name: node-model-cache, mountPath: /models, readOnly: true }
```

在`Ubuntu 26.04 LTS`终端应用清单，并通过`/metrics`端点验证`PagedAttention`缓存水位与前缀缓存命中计数器生效：

```bash
kubectl apply -f stateless-vllm-deployment.yaml
kubectl rollout status deployment/qwen25-72b-fp8-infer -n ws-infer-prod

# 连续发送两次携带相同长系统提示词的请求，核验暴露给 VictoriaMetrics 的前缀缓存命中计数递增
kubectl exec -n ws-infer-prod deploy/qwen25-72b-fp8-infer -- \
  curl -s http://127.0.0.1:8000/metrics | grep -E "vllm:(gpu_cache_usage_perc|prefix_cache_)"
```

:::warning 生产调优避坑：CUDA Graph捕获耗时与显存预留平衡
默认开启`CUDA Graph`（切勿轻易添加`--enforce-eager`关闭，否则小批次解码算子发射开销会让`TPOT`恶化`20% ~ 35%`）会使引擎启动阶段多花`30 ~ 90`秒录制不同批次尺寸的计算图，并额外占用`1 ~ 3 GiB`显存；因此务必独立配置宽裕的`startupProbe`（避免被`livenessProbe`在加载期反复误杀重启），并将`--gpu-memory-utilization`控制在`0.90 ~ 0.93`区间而非极限`0.98`。
:::

## 总结

无状态模型部署与引擎调优模块筑牢了在线推理池的单实例效能基线：

1. **顺应双阶段物理规律组合四大加速杠杆**：用连续批处理与分块预填充摊薄`Decode`访存并隔离长提示词阻塞，用`PagedAttention`与`APC / RadixAttention`消灭显存碎片与重复`Prefill`计算，再借`FP8`量化与投机采样突破显存带宽上限。
2. **按业务特征选配`vLLM`与`SGLang`无状态运行时目录**：常规多模型对话与异构适配优先选配`vLLM`，高频多轮`Agent`、复杂结构化约束输出与大型`MoE`场景灵活选用`SGLang`，并利用多`LoRA`热挂载在单份基座显存上高密承载多个垂类业务适配器。
3. **坚持从对象存储到本地`NVMe CAS`的纯无状态交付**：通过`model-fetcher`并发拉取校验与本地只读缓存彻底隔离训练侧`MeshFS`共享网盘故障域，配合独立`startupProbe`与`CUDA Graph`预留裕度保障平稳冷启动。

单机无状态部署解决了中小与常规`70B`级模型的承载问题；然而当企业上线`671B`全量稀疏`MoE`旗舰大模型或承接`64K ~ 128K`超长上下文高并发流量时，单机显存装不下与`Prefill / Decode`同卡争抢毛刺便会迎面撞来——下一篇我们将深入拆解**多机推理与`PD`分离编排模块**。

## 参考资料

- [vLLM: High-Throughput and Memory-Efficient Inference Engine for LLMs](https://github.com/vllm-project/vllm)
- [SGLang: Fast Serving Framework for Large Language Models and VLMs](https://github.com/sgl-project/sglang)
- [NVIDIA TensorRT-LLM: TensorRT Toolbox for Optimized LLM Inference](https://github.com/NVIDIA/TensorRT-LLM)
- [Efficient Memory Management for Large Language Model Serving with PagedAttention (SOSP)](https://arxiv.org/abs/2309.06180)
- [SGLang: Efficient Execution of Structured Language Model Programs (RadixAttention)](https://arxiv.org/abs/2312.07104)
- [S-LoRA & Punica: Serving Thousands of Concurrent LoRA Adapters](https://arxiv.org/abs/2311.03285)
- [AWQ: Activation-aware Weight Quantization for LLM Compression](https://github.com/mit-han-lab/llm-awq)
- [EAGLE: Speculative Sampling Requires Rethinking Feature Uncertainty](https://github.com/SafeAILab/EAGLE)
