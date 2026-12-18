---
title: "31 | 单机GPU与NUMA亲和调度：Kubelet协同、带宽实测与拓扑失明治理"
url: "https://johng.cn/ai/thousand-gpu-cluster/gpu-numa-affinity-topology-manager-and-nrt-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/gpu-numa-affinity-topology-manager-and-nrt-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.4 大规模批调度、拓扑感知与潮汐混部"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-15"
description: "双路八卡节点若忽视非一致访存边界，跨插槽锁页拷贝与显存直通带宽将惨遭腰斩甚至降级。实测GPU与内存跨NUMA性能损耗，解析Kubelet四大管理器位掩码对齐机制、拓扑失明风暴治理及NRT插件，落地四维同域绑定实战。"
keywords: ["千卡集群实战", "GPU NUMA亲和性", "非统一内存访问", "Topology Manager", "Memory Manager", "Device Manager", "TopologyHint位掩码", "restricted策略", "single-numa-node", "GPUDirect RDMA", "KV Cache卸载", "TopologyAffinityError", "NodeResourceTopology", "Volcano numa-aware", "Stranded GPU", "Ubuntu 26.04 LTS"]
---

# 31 | 单机GPU与NUMA亲和调度：Kubelet协同、带宽实测与拓扑失明治理

## 双路八卡主板的非一致访存边界

![双路八卡服务器双NUMA自治域物理边界、NVSwitch机内豁免范围以及锁页内存DMA、PCIe P2P与GPUDirect RDMA三条跨插槽总线瓶颈](https://johng.cn/assets/images/image-aae124f81734925a61cc6b804abe5259.webp)

上一篇我们解决了容器内`CPU`线程跨核漂移与超线程互扰问题；然而在双路八卡智算服务器内部，潜伏着一头破坏力比纯`CPU`漂移高出一个数量级的性能巨兽——**`GPU`、主机`DDR5`内存与`RDMA`高速网卡之间的跨`NUMA`（非统一内存访问架构）错位**。

回顾我们在前面文章中拆解的八卡服务器硬件物理连线：在标准双路`HGX`或`PCIe`八卡服务器主板上（如下图对称排布的双路`CPU`、紧贴两侧的本地`DDR5`内存通道以及分列左右的高速`PCIe Switch`子树），整台机器被清晰切分为两个物理自治领地——`GPU 0~3`与`rail0~3`网卡物理直连在`Socket 0`（即`NUMA 0`）下，而`GPU 4~7`与`rail4~7`物理直连在`Socket 1`（即`NUMA 1`）下：

![八卡HGX智算服务器双路NUMA主板物理布局：上下两颗处理器各自直连本地DDR5内存插槽与半数PCIe高速外设，要求单机调度严格杜绝跨Socket总线绕行](https://johng.cn/assets/images/image-1-04f08ef921d922db970fd03343e0a658.webp)

![标准八卡服务器内部CPU、PCIe Switch、GPU与高速网卡的对称挂载拓扑：左半区与右半区分属两个独立NUMA节点](https://johng.cn/assets/images/image-2-ef181f73c1ca0249c1317df8414d438c.webp)

评估`GPU NUMA`亲和性时，必须首先划清一条关键的硬件物理边界：在配备`NVSwitch`全互联底板的`SXM`八卡节点上，纯机内`GPU`到`GPU`的张量通信直接走底板`NVSwitch`高速网（`600 ~ 1,800 GB/s`），并不绕行`CPU`插槽；但只要业务数据流触及以下**三条核心主机通道**，一旦容器拿到了`NUMA 0`的`GPU 0`，却被分配了`NUMA 1`的远端`DDR5`内存、跨路`PCIe GPU`或跨`Socket`的`rail4`网卡，每一笔数据就必须强行横穿狭窄的`Intel UPI`或`AMD xGMI`处理器间互联总线（`nvidia-smi topo -m`显示为最慢的`SYS`路径）：

1. **主机`DDR5`锁页内存与`GPU`双向`DMA`通道**：包括大模型推理多级`KV Cache`卸载（如`LMCache / HiCache`）、模型冷启动百`GB`权重`H2D`拷入、异步`Checkpoint`快照落存以及训练`DataLoader`锁页批次灌入；
2. **无`NVSwitch`机型的`PCIe P2P`多卡张量并行通道**：在主流多卡`PCIe`推理服务器（如`L40S / H20 PCIe / RTX PRO`）上，跨`NUMA`往往被主板芯片组直接禁止`P2P`直通，被迫回退至高延迟系统主存中转；
3. **跨机通信`GPU`与`RDMA`网卡的显存直通（`GPUDirect RDMA`）通道**：当`GPU`与配对的`InfiniBand / RoCE`网卡不在同一颗`CPU`乃至同一颗`PCIe Switch`（`PIX`）下时，`GDR`吞吐会发生断崖式崩塌甚至被`NCCL`自动禁用降级！

## GPU与内存跨NUMA真实性能实测对比

![锁页内存DMA拷贝、大模型KV Cache内存卸载、多实例锁页池混部、跨路PCIe张量并行及GPUDirect RDMA五大链路跨NUMA失配损耗实测对比](https://johng.cn/assets/images/image-1-4ae114678471766bed659fd73d85f034.webp)

真实生产基准测试清晰印证了上述物理定律——相比纯`CPU`绑核`1% ~ 3%`的稳态均值变化，**`GPU NUMA`一旦失配，普遍引发`23% ~ 50%`的性能劣化，极端跨路`P2P`与`GPUDirect RDMA`场景甚至暴跌`80% ~ 94%`**：

| 跨`NUMA`数据路径与测试环境 | `GPU NUMA`失配（跨`Socket` / `SYS`路径） | `GPU NUMA`同域对齐（本地`NUMA` / `PIX`） | 实测损耗与来源 |
| :--- | :--- | :--- | :--- |
| **主机锁页内存与`GPU DMA`带宽**<br/>双路`EPYC 7543 + 8×A100`（`PCIe 4.0 x16`），`bandwidthTest --memory=pinned` | 跨`NUMA`远端内存控制器路径：<br/>• `H2D`：**`12.2 GB/s`**<br/>• `D2H`：**`13.2 GB/s`** | 本地`NUMA`对齐路径：<br/>• `H2D`：**`24.5 GB/s`**<br/>• `D2H`：**`26.3 GB/s`** | **`DMA`带宽相差`2.0×`**，跨`NUMA`直接令锁页拷贝吞吐**腰斩**（`-50.2%`）（[NVIDIA论坛实测](https://forums.developer.nvidia.com/t/nvbandwidth-debug-an-anomalous-host-to-device-memory-bandwidth/274079)） |
| **大模型`KV Cache`卸载至主机内存**<br/>`8×H100 SXM`（双`NUMA`），`vLLM`跑`~355B MoE`（`TP=8`）配`LMCache 700 GiB`内存池 | 单池全落`NUMA 1`（`GPU 0~3`跨路读写`KV`）：<br/>• `100%`负载：`TTFT 0.686 s` / `TPOT 23.03 ms`<br/>• `120%`负载：`TTFT 2.75 s` / `P90 28.66 s`（`SLO`违约） | 双池各`350 GiB`严绑对应`GPU`本地`NUMA`：<br/>• `100%`负载：**`TTFT 0.470 s`** / **`TPOT 17.64 ms`**<br/>• `120%`负载：**`TTFT 1.45 s`** / **`P90 22.19 s`** | **`Mean TTFT`直降`31.5% ~ 47.3%`**，**`TPOT`降低`23.4% ~ 23.8%`**；即便有`NVSwitch`，`KV`卸载跨`NUMA`照样令首字延迟翻倍（[LMCache PR #6058](https://github.com/LMCache/LMCache/pull/6058)） |
| **多实例混部锁页内存池跨`NUMA`挤压**<br/>• `8×B300`（`4 NUMA`）混部`SGLang HiCache`<br/>• `16`卡节点`480 GiB`锁页池并发`H2D` | • 实例`2`锁页池误落邻居已满`NUMA`，引发海量缺页重分配<br/>• `16`卡跨`NUMA`拥塞中位`H2D`涨至**`27.83 ~ 44.03 ms`** | • `MPOL_BIND`强绑`GPU`所属`NUMA`内存<br/>• `16`卡按`NUMA`均衡分片后中位`H2D`仅**`11.07 ~ 12.54 ms`** | 失配时邻居推理实例**在线吞吐暴跌`35% ~ 50%`**，并发`H2D`延迟**恶化`2.22× ~ 3.96×`**（[SGLang PR #54342](https://github.com/sgl-project/sglang/pull/54342)、[LMCache #6997](https://github.com/LMCache/LMCache/issues/6997)） |
| **多卡跨`NUMA P2P`互传与`PCIe`张量并行**<br/>• `4×A100 PCIe`跑`p2pBandwidthLatencyTest`<br/>• `4×RTX 3090`用`vLLM`跑`Qwen3.6-35B-AWQ` | • 跨`NUMA`（`SYS`禁`P2P`回退主存）：双向**`29.58 GB/s`**、延迟**`19.85 μs`**<br/>• 全板跨路`1×TP=4`：`128`并发吞吐**`610 tok/s`**，`TTFT 3.9 s` | • 同域高速对：双向**`516.19 GB/s`**、延迟**`2.25 μs`**（纯`PCIe Switch PIX`双向亦达`~50 GB/s`）<br/>• 局部对`2×TP=2`：吞吐**`1,437 tok/s`**，`TTFT 1.4 s` | 跨域双向带宽**暴跌`94.3%`**（纯`PCIe`跨路亦跌约`42%`）；收敛至局部拓扑后**推理总吞吐暴涨`+135.6%`**，`TTFT`快`2.8×`（[A100 P2P实测](https://sushruta.github.io/p/nvlink-multiple-gpus/)、[vllm-topology-bench](https://github.com/mtecnic/vllm-topology-bench)） |
| **跨机通信`GPU`与`RDMA`网卡显存直通**<br/>双路`Xeon + IB HCA`（`ib_write_bw --use_cuda`）及`Dell XE9680 8×H100`实测 | • 跨`Socket`（`SYS`）强开`GDR`跌至**`0.25 ~ 1.1 GB/s`**<br/>• `NCCL`默认`PHB`拒收跨路`GDR`回退主存中转：小包延迟**`~17 μs`** | 同`PCIe Switch`（`PIX`）`1:1`挂载开启`GDR`：<br/>• `FDR`双轨达**`7.0 ~ 11.6 GB/s`**（`100G`跑满**`98.76 Gb/s`**线速）<br/>• 小包延迟**`<1.9 μs`** | **小包通信延迟相差`8.9×`**，跨路带宽**暴跌`50% ~ 90%+`**，印证`GPU`与`RDMA`网卡同`Switch / NUMA`配对是跑满线速的硬前提（[NVIDIA官方GDR评测](https://developer.nvidia.com/blog/benchmarking-gpudirect-rdma-on-modern-server-platforms/)、[XE9680实测](https://pavlokhmel.com/enable-gpudirect-rdma-and-benchmark-with-perftest-nccl-test-nvidia-hpcg-and-pytorch-resnet50.html)） |

## Kubelet四大Manager位掩码对齐原理

![Kubelet Topology Manager联合CPU、Memory与Device Manager执行TopologyHint位掩码按位与仲裁闭环及restricted策略选型要点](https://johng.cn/assets/images/image-2-b063edda855a16bf7a36bedf62aa505f.webp)

要让容器申请的`CPU`物理核、`DDR5`本地内存、`GPU`加速卡与`RDMA`网卡严丝合缝地收敛在同一个`NUMA`节点内，单靠某一个组件无法独立完成——因为`GPU`与`RDMA`归属设备插件管、`CPU`归属`CPU Manager`管、内存页归属`Memory Manager`管。为此，`Kubelet`设计了以**`Topology Manager`（拓扑管理器）**为仲裁中枢的四方协同准入（`Admit`）闭环：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 520, "nodeSpacing": 18, "rankSpacing": 44, "padding": 14}}}%%
flowchart TB
    TM["Topology Manager（单机拓扑仲裁中枢）<br/>按 pod 作用域收集各组件 TopologyHint 位掩码并执行按位与求交集"]
    CP["CPU Manager (static)<br/>评估空闲物理核上报掩码 [01, 10, 11]"] -->|"Hints"| TM
    MM["Memory Manager (Static)<br/>评估单域剩余内存上报掩码 [01, 10, 11]"] -->|"Hints"| TM
    DP["Device Manager (GPU + RDMA 插件)<br/>读取 sysfs PCIe numa_node 上报 [01]"] -->|"Hints"| TM
    TM ==>|"<span style='white-space:nowrap'>最优窄掩码 [01] 胜出（Preferred=true）</span>"| OK["锁定 NUMA 0：写入 cpuset.cpus / cpuset.mems<br/>并精确划拨同侧 GPU 0-1 与 rail 0-1 网卡"]
```

在底层实现中，每个资源提供方（`HintProvider`）将满足容器资源需求的候选`NUMA`节点集合编码为二进制位掩码`TopologyHint{NUMANodeAffinity, Preferred}`（例如`01`代表仅用`NUMA 0`、`10`代表仅用`NUMA 1`、`11`代表横跨双`NUMA`，且所涉`NUMA`节点数最少的掩码标记为`Preferred: true`）。`Topology Manager`对四大组件上报的所有候选掩码做笛卡尔积**按位与（`Bitwise AND`）**合并，并根据所选策略裁决放行或当场拒收（`TopologyAffinityError`）：

| 拓扑策略与参数 | 仲裁行为与准入边界 | 千卡集群选型建议与适用边界 |
| :--- | :--- | :--- |
| **`none` / `best-effort`** | `none`完全不做对齐；`best-effort`优先挑选`Preferred: true`的同`NUMA`组合，若单域凑不齐也妥协放行跨`NUMA` | 仅用于对跨路带宽无感的交互开发与轻量任务池，**严禁用于线上多卡`TP`推理与`GDR`通信池** |
| **`single-numa-node`** | **严格单域约束**：要求`CPU + 内存 + GPU + 网卡`必须`100%`出自**同一个`NUMA`节点**，任何跨`NUMA`组合一律拒收 | 仅适用于**纯`1~4`卡切分专池**。**切勿在跑整机`8`卡任务的节点开启**——`8`张卡物理分居两个`Socket`，最小拓扑跨度天然需要`2`个`NUMA`节点，开启此项会导致所有`8`卡作业被准入拒收 |
| **`restricted`（混跑均衡）** | 若某资源最小理论跨度只需`1`个`NUMA`（如申请`2`卡），则**强制要求单`NUMA`对齐否则拒收**；若申请`8`卡理论最少就需`2`个`NUMA`，则自动允许双`NUMA`对齐放行！ | **兼顾切分与整机的均衡策略**！既对`1~4`卡任务执行等同于`single-numa-node`的零跨路严防死守，又原生放行整机`8`卡大作业！ |
| **`topologyManagerScope`** | `container`（逐容器独立对齐）对比`pod`（整`Pod`所有容器打包合并对齐） | **通常建议选`"pod"`**，确保推理/训练主容器与共享内存辅助容器落在同一`NUMA`域 |
| **`memoryManagerPolicy`** | `"None"`（不锁内存节点）对比`"Static"`（通过`cgroups cpuset.mems`硬锁本地`NUMA`物理内存页） | 切分推理与`KV`卸载池选**`"Static"`**，并务必跨双`Socket`对称配置`reservedMemory` |

## GPU NUMA对齐的隐形深坑与拓扑失明治理

![中心调度器拓扑失明引发TopologyAffinityError准入风暴机理、NRT与Volcano Numatopo双生态前置过滤及单机算力搁浅防护体系](https://johng.cn/assets/images/image-3-58b2ccef2fbf0497462301fe22cfbf01.webp)

### GPU NUMA对齐的四大隐形深坑

开启节点侧`Topology Manager (restricted)`与`Memory Manager (Static)`后，紧接着就会撞上分布式调度中最臭名昭著的控制面陷阱——**中心调度器“拓扑失明”引发的`TopologyAffinityError`准入风暴**，以及另外三类单机容量深坑：

| `GPU NUMA`深坑维度 | 触发根因与线上故障还原 | 业务与集群控制面代价 | 生产闭环治理对策 |
| :--- | :--- | :--- | :--- |
| **中心调度器“拓扑失明”风暴**<br/>（`TopologyAffinityError`死循环） | 默认`kube-scheduler`与未开`NUMA`插件的`Volcano`只汇总整机剩余标量（如节点共剩`68`核+`2`卡），看不见剩`2`卡的`NUMA 0`其实只剩`24`核（另`44`核在无卡的`NUMA 1`）；将`2 GPU + 32 CPU`的`Pod`派下去后被`Kubelet`当场拒收 | **高危控制面雪崩**：失败`Pod`不扣减中心账本，`Deployment / Job`控制器秒级补建新`Pod`，中心调度器又反复将其派回同一台机器，几分钟刷出上千个失败僵尸`Pod`打爆`APIServer`与`etcd` | 必须在切分池补齐**“节点细粒度`NUMA`拓扑上报 + 中心调度器前置过滤”**闭环（详见下方双生态对照方案） |
| **单`NUMA`木桶效应与预留偏斜**<br/>（引发昂贵`Stranded GPU`搁浅） | • 前序`1`卡任务若超配大量`CPU`或内存，会提前耗尽`NUMA 0`主机资源导致同侧剩余`GPU`凑不齐配套核存<br/>• 系统预留若只扣`NUMA 0`会令双`NUMA`容量不对称 | 出现**节点明明空着`2`张`H200`却永远分不出去的算力搁浅**；双`NUMA`预留不对称时，第二个对半切分整机的`4`卡半机`Pod`必因差几颗核或几`GiB`内存被拒收 | 平台严禁自由手填核存比例，强制按单`NUMA`可用上限锁死`1 GPU : N CPU : M GiB`等比套餐；`reservedSystemCPUs`与`reservedMemory`严格跨双`Socket`对称扣减 |
| **整机`8`卡容器内进程伪对齐**<br/>（`Kubelet`止步于容器边界） | 用`restricted`放行整机`8`卡单容器`Pod`后，容器整体拿到`Mems_allowed_list: 0-1`与双路核心，`Kubelet`不再干预容器内`8`个子进程归属 | 若框架未做进程级绑定，`GPU 0`对应的`Rank 0`进程仍会在`NUMA 1`上分配锁页内存并调用远端网卡，跨路损耗依旧存在 | 整机`8`卡任务必须在启动层显式开启`torchrun --numa-binding=exclusive`、`SGLANG_AUTO_NUMA_BIND=1`或`LMCache`分`NUMA`池绑定 |
| **`Static`内存零缓冲`OOMKill`**<br/>（单域触顶强杀 + `seccomp`限制） | • `Static`锁死`cpuset.mems: 0`后严禁向空闲`NUMA 1`借用溢出页<br/>• 默认`seccomp`会拦截容器内无`CAP_SYS_NICE`特权的`mbind / set_mempolicy`调用 | 哪怕`NUMA 1`空着`400 GiB`内存，只要`NUMA 0`本地内存（含锁页池与页缓存）瞬时触顶，内核`OOM Killer`会立即强杀容器 | 容器内存`limits`须为锁页池与文件页缓存留出`15%~20%`安全余量；优先依赖`Kubelet Static`在容器外层完成`cpuset.mems`硬绑定 |

### 破除中心调度器拓扑失明的双生态协同方案

要彻底根治`TopologyAffinityError`死循环，核心思路是让节点侧守护进程把每个`NUMA`域实时剩余的`CPU / Memory / GPU / NIC`分域账本同步为集群`CRD`，供中心调度器在`Filter`阶段提前剔除无法单域满足的节点。在云原生智算生产环境中，按所选调度器有两套成熟方案：

| 对比维度 | 上游`Kubernetes`标准路线（适合独立推理池） | **`Volcano`原生路线（适合训推共池与切分池）** |
| :--- | :--- | :--- |
| **节点拓扑采集组件** | `NFD`内置的`nfd-topology-updater`（或`RTE`）守护进程 | `Volcano`官方`resource-exporter`守护进程 |
| **暴露的拓扑`CRD`** | `NodeResourceTopology`（`topology.node.k8s.io/v1alpha2`） | `Numatopo`（`nodeinfo.volcano.sh/v1alpha1`） |
| **中心调度过滤插件** | `scheduler-plugins`中的**`NodeResourceTopologyMatch`** | `vc-scheduler`内置的**`numa-aware`**插件 |
| **业务工作负载接入** | 自动读取节点`Kubelet`策略在绑定前预演`NUMA`位掩码匹配 | 在`Volcano Job`的`spec.tasks.topologyPolicy`声明`restricted`或`single-numa-node` |

结合本专栏前文已落地的`Volcano`批调度底座，**中心调度侧配套选用`Volcano`原生路线（`resource-exporter` + `Numatopo` + `numa-aware`）**（采用原生默认调度器的独立推理池可对应选用上游`NodeResourceTopologyMatch`）；下文实操先聚焦最易触发性能掉底的单机侧`Kubelet`四大`Manager`对称预留与四维同域对齐验收。

## Ubuntu 26.04四维NUMA同域对齐落地实战

![Ubuntu 26.04双Socket对称预留Kubelet四大Manager基线配置与CPU、DDR5内存、双GPU及双RDMA网卡四维同NUMA锁定验收闭环](https://johng.cn/assets/images/image-4-858967de76397912188b298c060e1567.webp)

下面我们在`Ubuntu 26.04 LTS`（`Kubernetes v1.35`）双路`128`核、`1 TB`内存、`8 × GPU + 8 × RDMA`计算节点上，落地完整的单机四大`Manager`协同配置与四维同域验收。

### 下发对称预留的Kubelet四大Manager配置

在上一篇`CPU Manager`配置基础上，我们进一步将`8`颗预留逻辑核对称均分至双`Socket`（假设`NUMA 0`预留`0-1,64-65`，`NUMA 1`预留`32-33,96-97`），并开启`restricted Topology Manager`与对称预留`16Gi`系统内存的`Static Memory Manager`：

```yaml
# /var/lib/kubelet/config.yaml —— 对称预留且兼容 1~4 卡单域锁死与 8 卡整机放行的生产拓扑基线
apiVersion: kubelet.config.k8s.io/v1beta1
kind: KubeletConfiguration

# 1. 静态独占物理核分配
cpuManagerPolicy: "static"
cpuManagerReconcilePeriod: "10s"
cpuManagerPolicyOptions:
  full-pcpus-only: "true"
  distribute-cpus-across-numa: "true"

# 2. Pod 级 restricted 拓扑仲裁：1~4 卡强制单 NUMA，8 卡自动放行双 NUMA，优先挑最近 NUMA 对
topologyManagerPolicy: "restricted"
topologyManagerScope: "pod"
topologyManagerPolicyOptions:
  prefer-closest-numa-nodes: "true"
  max-allowable-numa-nodes: "8"

# 3. 开启 Static 本地 NUMA 内存锁定，并在 NUMA 0 与 NUMA 1 严格对称各预留 8Gi 系统内存
memoryManagerPolicy: "Static"
reservedMemory:
  - numaNode: 0
    limits:
      memory: "8Gi"
  - numaNode: 1
    limits:
      memory: "8Gi"

# 4. 跨双 Socket 对称预留系统核，且 systemReserved + kubeReserved 内存之和必须严格等于 reservedMemory 总和（16Gi）！
reservedSystemCPUs: "0-1,32-33,64-65,96-97"
systemReserved:
  memory: "8Gi"
kubeReserved:
  memory: "8Gi"
```

清理旧版`cpu_manager_state`与`memory_manager_state`两个状态快照后平滑重启`Kubelet`：

```bash
# 停止 kubelet，同时清理 CPU 与 Memory 两个状态账本文件后重启生效
sudo systemctl stop kubelet
sudo rm -f /mnt/nvme_scratch/kubelet/{cpu_manager_state,memory_manager_state}
sudo rm -f /var/lib/kubelet/{cpu_manager_state,memory_manager_state}
sudo systemctl daemon-reload && sudo systemctl start kubelet
sudo systemctl is-active kubelet
```

*(注：同时确保`GPU Operator`中的`NVIDIA Device Plugin`与`Network Operator`中的`RDMA Shared / SR-IOV Device Plugin`均处于默认开启拓扑提示状态，其会自动读取`/sys/bus/pci/devices/<BDF>/numa_node`向`Kubelet`上报精准设备`NUMA Hint`。)*

### 投递Guaranteed容器验收CPU-DDR5-GPU-RDMA四维同域

现在我们提交一个申请`16`核、`128Gi`内存、`2`张`GPU`与双轨`RDMA`网卡的`Guaranteed QoS`验证容器，一站式检验四类硬件资源是否被严丝合缝锁入同一个`NUMA`自治域：

```yaml
# pod-4d-numa-aligned-verify.yaml —— 触发 CPU + DDR5 内存 + 双 GPU + 双 RDMA 网卡严格同 NUMA 锁定
apiVersion: v1
kind: Pod
metadata:
  name: numa-4d-aligned-verify
  annotations:
    k8s.v1.cni.cncf.io/networks: |
      [
        {"name": "roce-rail0-net", "interface": "net1"},
        {"name": "roce-rail1-net", "interface": "net2"}
      ]
spec:
  restartPolicy: Never
  containers:
    - name: worker
      image: nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04
      command: ["bash", "-c"]
      args:
        - |
          echo "=== 1. 容器 CPU 与本地 DDR5 内存 NUMA 掩码 ==="
          grep -E "Cpus_allowed_list|Mems_allowed_list" /proc/self/status
          echo "=== 2. 分配到的 GPU 与 RDMA 网卡物理拓扑矩阵 ==="
          nvidia-smi topo -m
      resources:
        requests:
          cpu: "16"
          memory: "128Gi"
          nvidia.com/gpu: "2"
          rdma/rdma_shared_device_a: "2"
        limits:
          cpu: "16"
          memory: "128Gi"
          nvidia.com/gpu: "2"
          rdma/rdma_shared_device_a: "2"
```

执行`kubectl apply -f pod-4d-numa-aligned-verify.yaml && kubectl logs numa-4d-aligned-verify`后，终端输出将给出清晰铁证：
- **`Cpus_allowed_list: 2-9,66-73`**：`16`个独占逻辑核`100%`切自`NUMA 0`且准确避开预留核；
- **`Mems_allowed_list: 0`**：所有主机锁页内存与常规页分配被`cgroups`硬性钉死在`NUMA 0`本地`DDR5`通道；
- **`nvidia-smi topo -m`**：容器可见的两张`GPU`与两张`mlx5`高速网卡互连关系为`NV# / PIX`，`NUMA Affinity`同为`0`，机箱内跨`Socket`绕行损耗彻底归零！

## 总结

攻克双路八卡服务器机箱内部的非一致访存瓶颈，核心在于把握三条生产工程准则：

1. **认清`GPU NUMA`量级优势并分级开启四大`Manager`**：跨`NUMA`会导致锁页`DMA`、`KV Cache`卸载、`PCIe P2P`与`GPUDirect RDMA`出现`23% ~ 90%+`的带宽断崖；切分推理与`KV`卸载池务必全开`static CPU + Static Memory + restricted Topology`，而开发调试池则保持`best-effort`以规避搁浅损耗。
2. **混跑节点严选`restricted`并严守双`Socket`对称预留**：切忌在跑整机`8`卡作业的节点误开`single-numa-node`；同时`reservedSystemCPUs`与`reservedMemory`必须跨双`NUMA`对称扣减，配套平台等比规格套餐消除`Stranded GPU`碎片。
3. **打通中心调度器`NRT / Numatopo`拓扑感知与`8`卡容器内绑定**：在切分池启用`NodeResourceTopologyMatch`或`Volcano numa-aware`前置过滤根治`TopologyAffinityError`准入风暴；在整机`8`卡预训练容器内通过启动器参数完成`Rank`级本地`NUMA`闭环。

至此，单台服务器机箱内的微观拓扑已经完全对齐。但当一个分布式训练作业跨越多台八卡节点时，如果调度器把它们随机撒在横跨多层骨干交换机的不同机房角落，通信带宽照样会在光缆跳数与哈希冲突中折戟。下一篇我们将视野拉升至整座数据中心机柜阵列，落地**跨机交换机网络拓扑感知调度**。

## 参考资料

- [Kubernetes Official Documentation: Control Topology Management Policies on a Node](https://kubernetes.io/docs/tasks/administer-cluster/topology-manager/)
- [Kubernetes Official Documentation: Utilize Memory Manager for NUMA-Aligned Allocation](https://kubernetes.io/docs/tasks/administer-cluster/memory-manager/)
- [Kubernetes SIGs Scheduler Plugins: NodeResourceTopologyMatch User Guide](https://github.com/kubernetes-sigs/scheduler-plugins/blob/master/doc/install.md)
- [Volcano Official Documentation: NUMA-Aware Plugin & Numatopo Resource Exporter](https://volcano.sh/en/docs/numa_aware_plugin/)
- [NVIDIA Developer Blog: Benchmarking GPUDirect RDMA on Modern Server Platforms](https://developer.nvidia.com/blog/benchmarking-gpudirect-rdma-on-modern-server-platforms/)
- [LMCache PR #6058: NUMA-Aware Pinned Memory Pool for Multi-Socket KV Cache Offloading](https://github.com/LMCache/LMCache/pull/6058)
