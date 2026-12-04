---
title: "OpenAI：基于Kubernetes的AI大规模训练实践"
url: "https://johng.cn/ai/openai-kubernetes-training"
markdown_url: "https://johng.cn/ai/openai-kubernetes-training.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 训练微调 / 开发训练平台"
published: "2026-12-04"
updated: "2026-12-04"
description: "大规模模型训练集群在持续扩容时，普遍面临存储写入延迟飙升、控制面内存暴涨、容器封装网络折损、加速卡隐性故障与多机成组调度死锁等痛点。深度拆解OpenAI从千节点迈向七千五百节点的控制面调优、四大平台治理机制及超算级日志与网络演进实践。"
keywords: ["OpenAI", "Kubernetes", "AI大规模训练", "分布式训练", "etcd调优", "API Server", "EndpointSlices", "Gang Scheduling", "Coscheduling", "协同调度", "Preflight", "GPU健康检测", "DCGM", "Team Taint", "Balloon Deployment", "气球部署", "MPI", "GPUDirect", "NVLink", "Prometheus", "Fluent Bit", "OLogs", "MRC", "多路径可靠连接", "SRv6", "超算网络", "云原生训练平台"]
---

# OpenAI：基于Kubernetes的AI大规模训练实践

## 前言

在构建大规模模型训练平台的过程中，集群规模每跨越一个数量级，底层基础设施的失效模式都会发生质变。几百节点阶段运行平稳的默认配置，一旦扩展到数千乃至上万节点，往往会集中爆发一系列连锁故障：`etcd`磁盘同步延迟飙升拖垮整个集群响应、`API Server`堆内存膨胀至数十`GB`并伴随全网广播风暴、数十`GB`的深度学习容器镜像让新节点冷启动卡住半小时、`Overlay`容器网络在云虚机上大幅折损带宽、`GPU`在无被动错误码的情况下出现隐性硬件或驱动故障，以及多机同步训练任务因部分占卡陷入全局调度死锁。

自`2016`年起，`OpenAI`便以`Kubernetes`为核心编排底座构建深度学习与强化学习研究基础设施，先后在`2018`年与`2021`年公开披露了将单一`Kubernetes`集群从数百节点扩展至`2500`节点、再推升至`7500`节点（管理约`200,000`个活跃`IP`地址）的完整工程细节：`2500`节点阶段承载了包括`Dota`镜像在内的绝大多数研究实验（当时最大规模负载仍直接管理云虚拟机），`7500`节点阶段则进一步支撑了`GPT-3`、`CLIP`、`DALL·E`等大模型训练以及快速迭代的神经网络扩展定律（`Scaling Laws`）研究。进入`2025`至`2026`年的超大规模算力阶段，`OpenAI`又在`KubeCon`主题演讲、`CNCF`技术案例、`OCP`开放计算规范及学术论文中，相继公开了覆盖全量`Kubernetes`集群的日均`9PB`以上日志治理（单行配置释放约`30,000`个`CPU`核心并构建自研`OLogs`平台），以及面向十万卡级`GB200`超算后端训练网的`MRC`（`Multipath Reliable Connection`）与静态`SRv6`网络架构。

遵循`OpenAI`历年官方技术博客、工程案例与架构论文的脉络，下文将从调度选型与工作负载特征切入，逐层拆解控制面与存储扩容、大规模无封装网络演进、四大训练平台工程治理机制，以及`PB`级可观测性与十万卡超算后端网络的演进实践。

![OpenAI大规模Kubernetes训练实践全景：涵盖批调度定位与混合云机房架构、2500至7500节点控制面与网络演进、Preflight主动体检与协同调度机制、以及PB级日志治理与MRC超算网络](https://johng.cn/assets/images/image-a0390e1ad42f7e04af25f3b01ae75ea1.webp)

## 为什么OpenAI将Kubernetes作为批处理调度底座

在传统高性能计算（`HPC`）领域，`Slurm`长期占据批处理作业调度的主流地位。`OpenAI`在早期选型中并未沿用传统超算栈，而是将`Kubernetes`主要作为面向深度学习研究的**批处理调度系统**（`Batch-Scheduling System`）使用。这一决策根植于研究型组织的迭代模式、跨云与自建机房的混合算力形态，以及训练负载的独特物理特征。

![OpenAI批处理调度底座与训练负载范式：Python实验封装加速新系统上线与百卡扩缩、公有云控制面加自建机房混合架构、多负载单Pod整机独占NVLink与GPUDirect、以及MPI基于Pod IP直连与对象存储流式容错](https://johng.cn/assets/images/image-1-cfc2c07e3e37119e5944ea064611b8a5.webp)

### 研究迭代速度与Python实验抽象层

`OpenAI`的核心工作负载是高频变化的基础算法研究。研究人员每天都在调整模型结构、并行拓扑、依赖库版本与分布式通信框架，对基础设施的首要诉求并非静态环境下的极致排队吞吐，而是**极低的操作摩擦与快速实验迭代能力**。

正如`OpenAI`在`2018`年官方博客中所总结的：

> Kubernetes provides a fast iteration cycle, reasonable scalability, and a lack of boilerplate which makes it ideal for most of our experiments.

在具体落地时，`OpenAI`并没有让算法研究员直接手写冗长的原生`Kubernetes YAML`清单，而是围绕声明式`API`构建了两层关键抽象：

- **容器镜像解耦软件环境**：每个研究项目的`Python`解释器、`CUDA`用户态工具链、深度学习框架与自定义算子全部封装在独立镜像中，研究员无需与集群管理员协调宿主机环境依赖。
- **内部`Python`工具层屏蔽编排细节**：根据`CNCF`公开的`OpenAI`工程案例，内部基础架构团队在`Kubernetes API`之上构建了自定义`Python`工具——研究人员只需在`Python`中声明所需的机器规格与数量，工具层便会将对应的资源规范提交至集群执行（在`2021`年披露的大规模训练实践中，实验常对应一个或多个`StatefulSet`对象；至于早期服务于`Dota 2`与机器人团队的强化学习框架`Rapid`，则是当时因早期`Kubernetes`规模受限而另行构建、将云虚拟机当作类`Pod`工作单元调度的另一套系统）。

依靠这套标准化底座，研究人员开发一套全新的分布式训练系统时，仅需**`2`至`3`天**即可让实验跑通运行，并在随后的**`1`至`2`周**内将其横向扩展至数百张`GPU`规模——而在过去，完成这一整段工作往往需要耗费**数月**时间；同时，统一框架也让研究人员无需手动管理底层机器，即可将实验规模轻松放大`10`倍或`50`倍。

### 云上托管控制面与自建机房混合架构

`OpenAI`在`2016`年最初于`AWS`上运行`Kubernetes`，`2017`年初迁移至`Microsoft Azure`（`2018`年博客披露的主力节点机型为通用计算型`D15v2`与`GPU`机型`NC24`虚拟机），同时建设了自有物理数据中心集群。

为了兼顾控制面高可用与重度算力成本，`OpenAI`在自建数据中心集群中采用了一种精巧的**公有云托管控制面 + 自建机房节点混合部署模式**：

1. **控制面托管于公有云**：将自建机房集群的`Kubernetes API Server`、`etcd`集群及`Master`主节点组件统一运行在`Azure`云端，直接复用云平台的托管运维与高可用能力。
2. **工作节点按负载特征分流**：自建物理机房侧重承载高利用率、持续运行的密集`GPU`训练负载，既能显著降低长周期算力成本，又能按需定制新型硬件配置；公有云集群则依托`Autoscaler`弹性承接重度`CPU`计算负载与峰值算力需求。
3. **跨集群平滑迁移**：得益于`Kubernetes`一致的`API`原语，研究团队无需重写实验编排逻辑，即可根据公有云与自建机房的空闲容量在集群间灵活迁移任务。

### AI训练负载与通用Web微服务的本质差异

通用互联网企业的`Kubernetes`集群通常运行数以万计的无状态微服务小`Pod`，依赖`Service`负载均衡转发高频`HTTP`/`gRPC`请求；而`OpenAI`在`2021`年`7500`节点博客中总结的深度学习与`MPI`（`Message Passing Interface`）训练负载呈现出截然不同的工程形态：

| 对比维度 | 通用`Web`微服务集群 | `OpenAI`大规模`AI`训练集群 | 对`Kubernetes`架构的直接影响 |
| :---: | :--- | :--- | :--- |
| **单节点资源分配** | 单机混部数十个异构小`Pod` | **许多负载采用单`Pod`占满整机** | 规避了常见的碎片化装箱难题，便于单个容器独占整机`GPU`以发挥节点内`NVLink`与跨机`GPUDirect`性能 |
| **东西向通信机制** | 通过`Service VIP`、`kube-proxy`或`Ingress`负载均衡路由 | **经`SSH`引导`MPI`，基于`Pod IP`点对点直连** | 启动时做一次成员发现，训练流量绕开`Service`端点层，但要求底层`Pod`网络具备高吞吐与低延迟 |
| **状态与容错模型** | 无状态副本随时销毁重建，单实例故障不影响全局 | **半有状态作业语义**（实验常使用一个或多个`StatefulSet`） | 同作业`Pod`处于同一`MPI`通信器中，任一成员退出即导致整组停机并回滚至最近`Checkpoint`，强依赖节点硬件准入体检 |
| **持久化存储依赖** | 频繁挂载`CSI`块存储卷或共享`POSIX`文件系统 | **多从对象存储流式读取或缓存在本地临时盘，`Checkpoint`直写对象存储，仅用少量`PersistentVolume`** | 大幅减轻了`Kubernetes`存储卷控制面与集中式共享存储的扩展压力 |
| <span style={{whiteSpace: 'nowrap'}}><strong>底层网络拓扑假设</strong></span> | 跨机架收敛比高，对延迟相对不敏感 | **当时集群具备全对分带宽**（`Full Bisection Bandwidth`） | 在`7500`节点阶段无需在调度器中耦合复杂的机架或网络拓扑感知逻辑 |
| **调度器负载形态** | 请求速率平缓，随业务流量渐进扩缩 | **脉冲式突发压力**（`Spiky`） | 平时调度请求较平缓，单个新实验提交时往往一次性创建数百个`Pod`（`2021`年博客监控配图中等待队列峰值接近`500`至`600`） |

### OpenAI训练基础设施演进脉络

结合`OpenAI`官方技术博客、`CNCF`案例与架构论文，其围绕`Kubernetes`及超算网络的公开技术演进脉络如下：

```mermaid
timeline
    2016 : 在AWS起步运行 Kubernetes集群
         : 确立批处理 实验调度底座
    2017 : 年初迁入Azure 构建混合架构
         : 云上托管控制面 协同自建机房节点
    2018 : 披露500与1,000 扩至2,500节点
         : 拆分Events独立etcd 调优邻居表 17GB镜像预热
    2021 : 单集群7,500节点 约20万在用IP
         : 启用EndpointSlices Azure原生Pod网
         : Preflight与协同调度 支撑GPT-3与CLIP DALL·E与扩展定律
    2025 : KubeCon披露 日均9PB+日志治理
         : 关闭inotify降耗50% 释放约30,000核心
         : 公开OLogs平台 建设宽事件存储
    2026 : 十万卡GB200超算网 OCI阿比林Stargate 微软Fairwater站点
         : OCP发布MRC规范 发表静态SRv6论文
```

## 控制面与存储扩展：从500节点到7500节点的攻坚

在`Kubernetes`集群规模向数千节点推进的过程中，最早触及天花板的并非计算节点本身，而是承担全局状态存储与事件分发职责的控制面（`etcd`与`kube-apiserver`），以及新节点入场时的重型容器镜像分发链路。

![控制面与节点启动三大瓶颈攻坚：etcd本地SSD迁移与Events集群物理拆分、EndpointSlices消除API Server平方级通知风暴、17GB训练镜像并发拉取与常用镜像预烘焙](https://johng.cn/assets/images/image-2-0c29b3222230548abe91f62458eb1a91.webp)

### etcd写入延迟、审计溯源与Events集群拆分

根据`2018`年`2500`节点技术博客披露，当集群规模跨过`500`节点与`1000`节点门槛并继续扩张时，`OpenAI`先后排除了三次典型的`etcd`与扩缩容联动危机：

1. **`500`节点门槛：顺序同步写受困于云盘网络延迟**
   集群突破`500`节点后，研究人员频繁反馈`kubectl`命令超时。团队起初尝试水平扩容`kube-apiserver`实例数，但当副本数超过约`10`个仍无法根治时（对比当时`GKE`仅用单台`32`核虚机即可支撑`500`节点），排查重心转向了后端`etcd`。当时的`Datadog`监控显示`etcd`写入延迟飙升至**数百毫秒**。尽管底层挂载了标称`5000 IOPS`的`Azure P30`网络`SSD`，但`etcd`的预写日志属于严格的顺序同步`I/O`，吞吐完全受制于单次网络落盘往返延迟（约`2ms`），实际仅用上了约`10%`的`IOPS`能力。将`etcd`数据目录迁移至实例本地临时`SSD`后，单次写入延迟骤降至约**`200µs`**，第一次危机迎刃而解。

2. **`1000`节点门槛：`500MB/s`读取风暴与`Events`集群拆分**
   集群扩容至约`1000`节点时，`etcd`提交延迟再次攀升。团队为此部署了`Prometheus`监控`kube-apiserver`，发现`API Server`从`etcd`读取数据的总速率超过了**`500MB/s`**。随后开启`API Server`审计日志（`--audit-log-path`与`--audit-log-maxbackup`）逐条溯源，定位出直接根因并实施了两项治理：
   - **退避采集代理高频`LIST`（直接根因）**：部署在每台节点上的`Fluentd`与`Datadog`守护进程按默认配置从每个节点高频调用`API Server`执行`LIST`（尤其是拉取`Events`），节点上千后形成乘数级放大。调低轮询频率后，`etcd`读取负载显著回落。
   - **将`Events`剥离至独立`etcd`集群（辅助隔离优化）**：作为另一项有效调整，`OpenAI`利用`kube-apiserver`的`--etcd-servers-overrides`参数将高频瞬态的`/events`存储拆分到独立的`etcd`集群（以下保留官方博客示例中的`2381`端口）：
    ```bash
    # 在 kube-apiserver 启动参数中将 /events 前缀流量路由至独立 etcd 集群
    --etcd-servers=https://etcd-main-0.internal:2379,https://etcd-main-1.internal:2379,https://etcd-main-2.internal:2379 \
    --etcd-servers-overrides=/events#https://etcd-events-0.internal:2381;https://etcd-events-1.internal:2381;https://etcd-events-2.internal:2381
    ```

3. **`2GB`存储配额触顶引发的`Autoscaler`误杀保护**
   在一次运行期间，`etcd`数据量触及当时默认的**`2GB`硬存储上限**并停止接受写入。随后各工作节点健康检查相继失败，引发连锁故障——集群自动扩缩容器（`Autoscaler`）据此**误判需要销毁集群中的全部工作节点**。事后`OpenAI`一方面通过`--quota-backend-bytes`大幅上调`etcd`后端存储配额上限，另一方面为`Autoscaler`加入了严格的安全熔断规则：**一旦某次动作会销毁超过集群`50%`的节点，立即拒绝执行**。

| 规模阶段 | 故障表象 | 底层根因 | 工程根治手段 |
| :---: | :--- | :--- | :--- |
| `500+`节点 | `kubectl`频繁超时，扩容`10+`个`API Server`无效 | `etcd`顺序同步写受限于`P30`云盘约`2ms`往返延迟，仅用上约`10% IOPS` | `Datadog`定位写延迟达数百毫秒；将`etcd`迁至实例本地临时`SSD`，写延迟降至约`200µs` |
| `1000+`节点 | `Prometheus`观测到`API Server`读`etcd`超`500MB/s` | 每节点`Fluentd`与`Datadog`按默认配置高频执行`LIST`（主要针对`Events`） | 审计日志溯源并调低采集器轮询频率；另用`--etcd-servers-overrides`将`/events`拆至独立`etcd` |
| 迈向`2500`节点 | `etcd`拒绝写入，节点体检失败，`Autoscaler`欲销毁全部节点 | 触达`etcd`默认`2GB`存储配额上限，引发健康检查级联失败 | 调大`--quota-backend-bytes`上限；为`Autoscaler`增加单次禁止销毁超`50%`节点的熔断规则 |

### API Server 70GB堆内存与EndpointSlices降载1000倍

当单集群规模从`2500`节点进一步推升至`7500`节点时，即便`etcd`已完成拆分，前端多台`kube-apiserver`实例依然承受着极端的内存与带宽压力：**单个`API Server`进程的堆内存（`Heap Memory`）占用最高达到约`70GB`**。

深入剖析流量模型后，核心症结集中在全集群级`Service`的**`$O(N^2)$`端点广播风暴**（`Watch Storm`）：

- 在早期`Endpoints`模型中，一个`Service`关联的所有后端端点全部打包在单个庞大的`Endpoints`对象中。
- 集群中诸如`kubelet`、`node-exporter`等覆盖全集群节点的`Service`，其单个`Endpoints`对象包含全部`7500`台节点的条目。
- 每当节点发生变更时，`API Server`都需要向所有监听该对象的客户端推送庞大负载，针对这类全集群`Endpoints`的`WATCH`流量**偶尔会超过`1GB/s`**。

```mermaid
%%{init: {"flowchart": {"subGraphTitleMargin": {"top": 5, "bottom": 4}}}}%%
flowchart TB
    subgraph Legacy["<span style='white-space:nowrap'>优化前：传统单体 Endpoints（O(N²) 广播风暴）</span>"]
        direction LR
        L1["节点状态变更"] --> L2["更新覆盖全集群节点的<br/>巨型单体 Endpoints 对象"]
        L2 -->|"向大量 Watch 客户端广播<br/>流量偶尔超过 1GB/s"| L3["单个 API Server 堆内存高达约 70GB<br/>序列化与网络开销剧增"]
    end

    subgraph Optimized["<span style='white-space:nowrap'>优化后：EndpointSlices 分片 + 代理缓存收敛</span>"]
        direction LR
        O1["节点状态变更"] --> O2["仅更新所属的轻量分片<br/>（K8s 默认每片 100 个端点）"]
        O2 -->|"Endpoints 监听流量降至约 1/1000"| O3["尽量避免 DaemonSet 直连 API Server<br/>经 Cluster Agent 缓存代理分发"]
    end

    Legacy ~~~ Optimized
```

`OpenAI`通过两项措施消除了这一瓶颈：

1. **启用`Kubernetes 1.17`引入的`EndpointSlices`特性**：将原本覆盖全集群的单体`Endpoints`拆分为小型分片（`Kubernetes`默认每片容纳`100`个端点；当时该集群已运行不低于`1.18`的版本）。单节点变化仅更新对应分片，实测将这部分`WATCH`流量**降低了约`1000`倍（降至原来的约千分之一）**。
2. **尽量避免`DaemonSet`直连`API Server`**：严格审视所有节点级守护进程，尽量不让任何`DaemonSet`直接与`API Server`通信。对于需要集群元数据的监控组件，改为引入中间缓存代理模式（例如部署`Datadog Cluster Agent`），由少量中心实例对接`API Server`后再向节点侧分发。

### 17GB训练镜像冷启动与并发拉取调优

在`2018`年披露的计算节点实践中，深度学习与强化学习镜像的庞大体积曾带来严重的冷启动阻塞。例如`OpenAI`的`Dota`容器镜像体积约**`17GB`**，在新扩容节点上拉取往往耗时约**`30`分钟**，导致作业`Pod`长时间停留在`Pending`状态。

更棘手的是三个叠加问题：
- **串行拉取阻塞全机**：`kubelet`默认开启`--serialize-image-pulls=true`（配合早期`AUFS`存储驱动），`17GB`大镜像拉取期间会阻塞同节点上其他轻量容器的启动。
- **进度超时取消**：并发拉取排队期间容易触发拉取无进度截止限制，报错`rpc error: code = 2 desc = net/http: request canceled`。
- **公网镜像源`NAT`限流**：大量工作节点经`NAT`网关共享出口`IP`访问`gcr.io`时，会撞上单`IP`拉取配额上限，一旦连基础`pause`镜像都无法拉下，新节点便完全无法启动任何容器。

`OpenAI`从存储驱动、并发参数与虚机母盘三个层面实施了系统性调优：

| 优化维度 | 具体配置与工程措施 | 解决的核心痛点 |
| :---: | :--- | :--- |
| **存储驱动与并发拉取** | 将`Docker`存储驱动从`AUFS`切换为`overlay2`，并配置`kubelet`参数`--serialize-image-pulls=false` | 解除单机串行拉取限制，避免大镜像阻塞同机其他容器启动 |
| **本地高速存储目录** | 将`Docker`根目录迁移至实例本地临时`SSD` | 显著提升大体积容器镜像层的落盘与解压吞吐 |
| <span style={{whiteSpace: 'nowrap'}}><strong>并发下载与超时阈值</strong></span> | 设置`kubelet`的`--image-pull-progress-deadline=30m`；调整`Docker`守护进程`max-concurrent-downloads=10` | 加快排队镜像的并行下载速度，防止慢速拉取中途被超时取消 |
| **虚拟机母盘预加载** | 构建节点镜像时执行`docker image save -o /opt/preloaded_docker_images.tar`，实例启动阶段执行`docker image load` | 规避`gcr.io`单`IP`的`NAT`配额限制，提前预热`pause`及`Dota`等高频内部镜像 |

## 大规模集群网络演进：从Overlay绕行到20万IP原生直通

对于高度依赖`MPI`跨机通信的分布式训练任务而言，容器网络不仅决定了节点间数据交换吞吐，还在数千节点与约`200,000`个在用`IP`规模下直接考验着`Linux`内核邻居表与集群`DNS`服务的承载极限。

![集群网络从2500节点到7500节点演进：云上淘汰Flannel封装切换Azure VMSS二十万IP别名直通网络、调大Linux内核邻居表阈值消除ARP溢出、Kube-DNS反亲和打散规避单虚机200QPS上限及iptables流量观测](https://johng.cn/assets/images/image-3-8ce7451b5639a3a5b3bb35aff8de1727.webp)

### 告别Flannel封装：从hostNetwork过渡到云原生Pod网络

`OpenAI`在云上容器网络数据面的演进经历了清晰的“两步走”过程：

1. **`2500`节点阶段：绕开云主机上的`Flannel Overlay`损耗**
   早期集群采用`Flannel`构建容器覆盖网络。根据`2018`年博客实测，虽然在物理裸机上`Flannel`并无额外折损，但在云虚拟机之间，底层裸网络吞吐可达**`10`至`15Gbit/s`**，经过`Flannel`后却跌至约**`2Gbit/s`**。在当时的过渡方案中，`OpenAI`为需要高吞吐的`Pod`开启宿主机网络直通：

   ```yaml
   spec:
     hostNetwork: true
     dnsPolicy: ClusterFirstWithHostNet
   ```

   注意开启`hostNetwork: true`后，需同步指定`dnsPolicy: ClusterFirstWithHostNet`，以便`Pod`继续正常解析集群内部服务域名。

2. **`7500`节点阶段：切换基于别名`IP`的`Azure VMSS`原生`Pod`网络**
   随着单集群规模扩张至`7500`台节点、集群内同时在用的`IP`地址达到约**`200,000`个**，`Flannel`的吞吐能力已无法满足规模需求。团队在评估基于路由表（`Route-Based`）的`Pod`网络方案时，测试发现其会触及云平台的路由条目数量上限；最终`OpenAI`全面切换至**`Azure VMSS`（虚拟机规模集）原生`Pod`网络与配套`CNI`方案**，通过宿主机网卡辅助别名`IP`（`Alias IP`）直接向`Pod`分配虚拟网络地址。

   去除协议封装层后，`2021`年博客总结了三项直接收益：
   - **消除低`MTU`分片顾虑**：无需因封装头缩减`MTU`而担心报文分片开销。
   - **源目地址清晰无歧义**：流量源地址与目的地址直接对应真实`Pod IP`，便于排查与审计。
   - **叠加隧道无需额外适配**：在之上运行`VPN`或其他覆盖网络隧道时，不必再为底层容器封装做额外兼容处理。

### Linux内核邻居表调优与Kube-DNS热点治理

早在`2018`年迈向`2500`节点的过程中，宿主机内核与集群域名解析便先后暴露出两个隐蔽瓶颈，相关调优一直沿用至后续更大规模集群：

#### 调高IPv4邻居表阈值解决ARP缓存溢出

在`2500`节点集群运行期间，一名工程师在排查故障时发现通过`nc -v`连接某台`Redis`实例竟耗时超过`30`秒，同时伴随本地`DNS`解析异常；检查宿主机`dmesg`内核日志后定位到关键报错：

```text
neighbor table overflow!
```

`Linux`内核默认的`IPv4`邻居表硬上限（`gc_thresh3`）通常仅为`1024`条，每个`Pod`独占`IP`并在跨机通信时都会占用邻居缓存条目，大集群下极易打满。`OpenAI`在节点`/etc/sysctl.conf`基线中将三级阈值上调至`80000/90000/100000`：

```ini
# /etc/sysctl.conf 邻居表容量调优
net.ipv4.neigh.default.gc_thresh1 = 80000
net.ipv4.neigh.default.gc_thresh2 = 90000
net.ipv4.neigh.default.gc_thresh3 = 100000
```

#### Kube-DNS副本堆叠触发云主机200 QPS限流

同样在`2500`节点阶段，团队将调度策略调整为尽量堆满单机资源（`Bin-Packing`）后，意外导致**`10`个以上的`Kube-DNS`副本被集中调度到了同一台虚拟机上**，随即引发大面积外部域名解析超时。

排查发现根源在于云平台隐藏限制：**`Azure`对单台虚拟机发往外部`DNS`的查询速率设有约`200 QPS`的配额上限**。多个`Kube-DNS`副本叠在同一台虚机上瞬间打穿了单机额度。团队随即通过按主机名配置`Pod`反亲和性（`podAntiAffinity`）将`Kube-DNS`副本打散到不同节点，彻底消除了单机限流热点。

### 基于iptables打标的细粒度流量观测与出口整形挑战

在大规模原生`Pod`网络下，为了摸清集群内部东西向流量与公网南北向流量的真实分布，`OpenAI`利用宿主机**`iptables`的`mangle`表规则**按`Namespace`和`Pod`维度分别统计集群内网与外部互联网流量，并通过开源组件`madron/iptables-exporter`将指标接入`Prometheus`与`Grafana`。

与此同时，`OpenAI`也在`2021`年`7500`节点博客末尾的“未解难题”（`Unsolved problems`）中指出：**`Pod`公网出向流量整形（`Traffic Shaping`）仍是待解挑战**——由于集群具备极高的聚合互联网带宽，研究员在大规模`Pod`中拉取数据时，可能无意间打满外部数据集站点或软件仓库的带宽上限，因此亟需精细化的`Pod`级公网出向限速机制。

## 面向AI训练的四大平台工程治理机制

解决了控制面扩展与基础网络连通性后，如何让原本面向通用容器编排设计的`Kubernetes`满足超大规模深度学习集群在**硬件可靠性、多团队公平配额、热备弹性与成组原子调度**上的严苛要求？在`2021`年`7500`节点实践中，`OpenAI`结合三套内部定制治理机制（`Preflight`主被动体检、`team-resource-manager`配额染色、`Balloon Deployment`热备占位）与社区上游的`Coscheduling`调度插件，构建了完整的平台治理闭环。

![OpenAI四大训练平台工程治理机制：Preflight主被动双轨GPU健康防线、team-resource-manager团队污点配额与跨组弹性借用、Balloon气球占位部署防冷启动、以及Coscheduling协同调度消除MPI死锁](https://johng.cn/assets/images/image-4-5570fb4cbeff0960736b6967564792d0.webp)

### 软硬协同GPU健康防线：被动监控与Preflight主动体检

在包含数千台多卡服务器的集群中，硬件异常已是日常运行态。对于紧耦合的`MPI`同步训练任务而言，单台机器上的硬件故障便会中断整组通信器。更关键的是，`OpenAI`在实践中发现，**并非所有硬件层或驱动层的`GPU`故障都会抛出`NVIDIA DCGM`等被动监控可见的标准错误码**；要揪出这类隐性故障，必须让测试程序独占`GPU`不间断运行数秒至数分钟，通过实际压测验证其工作行为是否正常。

为此，`OpenAI`设计了一套**“被动后台巡检 + 入场`Preflight`独占测试 + 周期随机抽检”**的健康治理体系：

```mermaid
%%{init: {"flowchart": {"subGraphTitleMargin": {"top": 5, "bottom": 4}}}}%%
flowchart TD
    A["新节点启动加入集群<br/>默认携带 preflight 污点与标签"] --> B["常规负载被污点阻挡<br/>Preflight DaemonSet 调度入场"]
    B --> C{"独占 GPU 数秒至数分钟<br/>运行自研主动验证测试库"}
    C -->|"验证通过"| D["测试程序自行移除 preflight 污点与标签<br/>节点正式投入可用调度池"]
    C -->|"验证未通过"| E["保留 preflight 污点与标签<br/>阻挡业务落盘并交由运维回收处理"]

    D --> F["运行期双轨健康守护"]
    F --> G["被动巡检（全节点后台常驻）<br/>网络可达性 / 坏盘或磁盘写满 /<br/>DCGM XID 错误 / 云厂商计划维护事件"]
    F --> H["主动抽检（周期性 CronJob）<br/>随机落入当时可调度的空闲节点独占测试"]

    G -->|"检出异常或收到维护事件"| I["自动 Cordon 封锁节点<br/>遵循 PDB 驱逐存量 Pod<br/>最长 7 天 SLA 到期强制销毁替换实例"]
    H -->|"检出隐性 GPU 故障"| I
```

1. **被动健康检测**（`Passive Healthchecks`）：
   在所有节点后台持续运行基础巡检，覆盖四类核心信号：
   - 网络可达性（`Network Reachability`）；
   - 坏盘或磁盘空间写满（`Bad or Full Disks`）；
   - **加速卡硬件错误码**：常见如不可纠正`ECC`错误（`Uncorrectable ECC Errors`），通过`NVIDIA dcgm-exporter`采集`DCGM_FI_DEV_XID_ERRORS`等硬件错误指标；
   - 云厂商底层宿主机计划内维护事件。
   一旦检出异常或收到维护通知，自动化流程会先将节点标记为不可调度（`cordon`），再在遵守`PodDisruptionBudget`（`PDB`）的前提下排空存量`Pod`，并设定**最长`7`天的`SLA`宽限期**，到期后强制终止并回收底层云主机实例。

2. **主动`GPU`测试**（`Active GPU Tests`/`Preflight`机制）：
   - **新节点入场拦截**：新机器启动加入集群时默认带有`preflight`污点（`Taint`）与标签，常规训练`Pod`无法调度其上；专门匹配该污点的`DaemonSet`随即入场独占`GPU`执行自研主动测试库，全部通过后由测试程序自行移除`preflight`污点与标签，将节点放行至可用池。
   - **运行期周期抽检**：在节点生命周期内，平台还通过定期运行的`CronJob`向当时可调度的空闲节点投递主动`GPU`测试（`OpenAI`也坦承，这种机会式调度的覆盖范围具有一定随机性，但仍能持续筛除运行中途劣化的隐性坏卡）。

### 多团队算力配额与弹性借用：Team Taint机制

当多个研究团队共享同一个`7500`节点大集群时，既要保障各团队的固定算力分配不被挤占，又要允许闲置容量被其他团队临时借用以提升全局利用率。

`OpenAI`结合`Kubernetes`原生的`Taint`/`Toleration`、`PriorityClass`与准入控制器，构建了轻量的`team-resource-manager`服务：

1. **动态节点染色**：在`ConfigMap`中以`(节点选择器, 团队标签, 分配数量)`三元组声明容量划分，`team-resource-manager`据此持续为对应数量的集群节点打上团队污点：
   ```text
   openai.com/team=teamname:NoSchedule
   ```
2. **准入控制器自动注入容忍度**：配合变更准入控制器（`Mutating Admission Webhook`），研究员提交作业时无需感知底层污点细节，控制器会根据所属团队自动为`Pod`注入匹配的`Toleration`。
3. **低优先级跨组借用与抢占归还**：若研究团队希望借用集群中的闲置容量扩大实验规模，可将作业设为**低优先级**（`Low Priority`）并使用通配的`any`容忍度，从而调度至其他团队暂未占用的节点上；一旦配额所属团队提交正常优先级的作业，调度器便会立即抢占驱逐借用算力的低优`Pod`，兼顾配额公平性与集群整体利用率。

### 消除云主机冷启动延迟：CPU与GPU气球部署

在云虚拟机集群中，`OpenAI`使用`cluster-autoscaler`动态扩缩节点并回收替换不健康成员，将节点池最小规模（`min size`）设为`0`、最大规模（`max size`）设为总可用容量。然而`cluster-autoscaler`默认会自动缩容销毁空闲节点——在实验脉冲式提交的场景下，频繁缩容再扩容不仅会让研究员承受漫长的云主机拉起延迟，还会对`kube-apiserver`造成剧烈的突发负载冲击，且预留/包年计费模式下保持热备往往更具性价比。

为了让节点在无真实任务时保持热备就绪、同时在任务到达瞬间立即可用，`OpenAI`为纯`CPU`主机池和`GPU`主机池分别引入了**气球部署（`Balloon Deployments`）**，其核心机制设计如下：

| 设计要素 | `OpenAI`公开机制说明 | 达成的工程效果 |
| :---: | :--- | :--- |
| **部署对象选型** | 为纯`CPU`池与`GPU`池分别创建标准`Deployment`（而非`DaemonSet`） | 受控维护占位`ReplicaSet`，避免被自动扩缩容器当作系统开销忽略 |
| **副本数与资源占位** | 副本数设为对应节点池的最大容量上限，并在`Pod`上声明占用节点计算/`GPU`资源 | 让`cluster-autoscaler`认为节点正处于有效利用状态，阻止空闲缩容 |
| **节点均匀铺开** | 配置`Pod`反亲和性（`podAntiAffinity`）规则 | 确保低优先级占位`Pod`均匀分散铺满集群内各台热备节点 |
| **优先级与即时腾退** | 赋予极低的`Pod`优先级（`Low Priority`） | 研究员提交真实高优作业时，调度器立即驱逐气球`Pod`，免除虚机冷启动等待 |

围绕这套设计，`2021`年博客特别指出了两个关键工程细节：

- **为什么不能用`DaemonSet`充当气球**？
  因为`cluster-autoscaler`在判定节点是否空闲可缩容时，会将`DaemonSet`管理的`Pod`视作常规后台负载（空闲开销），仅运行`DaemonSet`的节点依然会被缩容回收；改用普通`Deployment`配合反亲和性占位资源，才能真正锁住热备节点。
- **`Kubernetes 1.18`消除反亲和性`$O(N^2)$`开销**：
  在更早版本的`Kubernetes`调度器中，大规模`Pod`反亲和性规则存在`$O(N^2)$`的性能退化瓶颈，这一问题在`Kubernetes 1.18`及后续版本中已得到修复，使大规模气球部署得以平稳运行。

### 破解MPI分布式死锁：Coscheduling协同调度

`OpenAI`的大型分布式训练实验普遍基于`MPI`运行，同一个实验的各个`Pod`同属一个`MPI`通信器，必须全员同时就绪才能启动训练。然而`Kubernetes`默认调度器按单个`Pod`独立决策，缺乏“成组原子调度”语义。在资源紧张时极易陷入`2021`年博客所举的典型死锁：两个各需`100%`集群容量的大型实验同时提交，默认调度器给双方各分了`50%`的节点，结果两个`MPI`作业都因凑不齐成员而无法启动，整座集群陷入僵死空转。

```mermaid
%%{init: {"flowchart": {"subGraphTitleMargin": {"top": 5, "bottom": 4}}}}%%
flowchart LR
    subgraph Deadlock["<span style='white-space:nowrap'>默认逐 Pod 调度：互占半数陷入死锁</span>"]
        direction TB
        D1["实验 A 与实验 B 同时提交<br/>各自需要 100% 集群容量才能启动 MPI"] --> D2["默认调度器逐 Pod 分配：<br/>实验 A 占 50% 节点，实验 B 占 50% 节点"]
        D2 --> D3["双方均凑不齐完整 MPI 通信器<br/>各自占卡等待，集群陷入死锁"]
    end

    subgraph Gang["<span style='white-space:nowrap'>上游 Coscheduling 插件：成组协同调度</span>"]
        direction TB
        G1["基于 K8s 1.18 引入的调度插件架构<br/>按作业组（如社区插件 PodGroup 语义）整体评估"] --> G2["资源不足整组规模时不予半数放行<br/>避免多个大作业互相拆台占卡"]
        G2 --> G3["实验 A 完整拿满 100% 节点启动 MPI<br/>实验 B 排队等待，消除部分占卡死锁"]
    end

    Deadlock ~~~ Gang
```

`OpenAI`早期曾尝试维护独立的自定义调度器，但很快发现其与集群内普通`Pod`的默认调度逻辑频频发生冲突。待**`Kubernetes 1.18`引入插件化调度架构**（`Scheduling Framework`）后，`OpenAI`转而采用社区上游的`Coscheduling`调度器插件（在社区插件实现中通过`PodGroup`与`Permit`阶段成组放行机制提供`All-or-Nothing`的`Gang Scheduling`能力），在不分叉主调度器的前提下解决了多机`MPI`作业互锁难题。

## 可观测性演进与超算级基础设施延伸

在`2021`年`7500`节点技术总结末尾的“未解难题”（`Unsolved problems`）中，`OpenAI`实事求是地记录了当时尚未彻底解决的两项挑战：一是**`Prometheus`内置时序引擎在大规模下的扩展瓶颈**（`TSDB`数据块压缩缓慢、重启`WAL`重放耗时久、大跨度查询频报`query processing would load too many samples`，团队当时正评估切换兼容`Prometheus`的替代存储与查询引擎）；二是前文提及的**`Pod`公网出向流量整形**。

进入随后的`2021`至`2026`年，`OpenAI`在公开技术分享中进一步展示了两条并行演进脉络：一条是在`Kubernetes`全集群底座上持续攻坚`PB`级日志治理与高基数可观测性平台；另一条则是当同步预训练迈入十万卡级`GB200`超算时代后，在`Kubernetes`管理面之外专为后端`GPU`集合通信打造的新一代`MRC + 静态SRv6`超算网络。

![OpenAI可观测性与超算网络演进：Prometheus超时取消补丁与GOMAXPROCS调优、Fluent Bit消除stat系统调用风暴释放30,000个CPU核心并构建OLogs平台、以及十万卡级MRC逐包喷洒与静态SRv6超算后端网络](https://johng.cn/assets/images/image-5-e82175b3f04da8f687a78881c5429067.webp)

### Prometheus大规模内存崩溃修复与WAL重放加速

在`7500`节点集群运行期间，`OpenAI`基于社区`kube-prometheus`构建监控栈时，先行通过三项工程手段缓解了高频`OOM`崩溃与数小时重启恢复难题：

| 故障现象 | 根因定位 | `OpenAI`落地解法 |
| :--- | :--- | :--- |
| **`Prometheus`频繁`OOM`崩溃** | `Grafana`仪表盘加载变量时调用`/api/v1/series?match[]={le!=""}`拉取直方图序列，该接口当时缺乏超时中断机制，持续消耗内存直至触发`OOM`崩溃 | 在内部维护的`openai/prometheus`分支中打上补丁，为`/api/v1/series`接口补充`Context`超时取消控制 |
| **重启后`WAL`重放长达数小时** | 监控宿主机`CPU`核数很高，`Prometheus`启动重放预写日志（`WAL`）时默认并发度过高，引发严重的线程锁争用（`Lock Contention`），重放吞吐反而恶化 | 经与`Robust Perception`交流，显式设置`GOMAXPROCS=24`限制并发核数，消除锁争用并大幅缩短恢复耗时 |
| **无用细粒度指标过载** | `kube-prometheus`默认采集了大量从未被查看或开销过重的细粒度指标，持续挤压存储与查询资源 | 配置指标丢弃规则（`Metric-Dropping Rules`）在入库前主动过滤冗余指标；针对底层`TSDB`压缩慢与样本超限问题则进一步评估外部兼容引擎 |

### 日均9PB日志治理：一行配置为Kubernetes释放30,000个CPU核心

随着`ChatGPT`、在线推理服务与前沿研究集群规模持续扩张，`OpenAI`在整体`Kubernetes`集群舰队上的日志规模达到了惊人量级——根据`OpenAI`技术专家`Fabian Ponce`于`2025`年`11`月`12`日在`KubeCon + CloudNativeCon North America`发表的主题演讲及同日发布的`CNCF`获奖案例披露，**`OpenAI`每天在`Kubernetes`集群上处理的日志总量已超过`9PB`**。

在模型研究与生产推理环境中，丢弃关键报错日志是不可接受的。然而在高峰期，节点上同时运行着`Fluent Bit`、`OpenTelemetry Collector`、`Datadog Agent`等多个`DaemonSet`守护进程，高负载宿主机频繁触发`Linux CFS`的`CPU`限流（`Throttling`）并造成日志丢失，而集群已几乎没有富余`CPU`容量可供追加分配。

`OpenAI`可观测团队通过系统级性能剖析完成了这次经典的调优闭环：

1. **用`perf`揪出反直觉的系统调用风暴**：
   工程师使用`Linux`剖析工具`perf`分析`Fluent Bit`的`CPU`周期去向，发现消耗占比最高的并非日志解析或格式化逻辑，而是用于检查文件状态的**`stat`系统调用**。
2. **剖析`inotify`与逐行刷盘的病态交互**：
   `Fluent Bit`默认通过`Linux inotify`监听容器日志文件更新。由于`inotify`事件本身不包含本次写入的字节数，`Fluent Bit`每收到一次事件通知就会立即发起一次`stat`调用检查最新文件大小。当大量容器以逐行实时刷盘（`Line-by-Line`）方式输出日志时，单机上会触发海量冗余`stat`调用，使采集线程陷入高频系统调用风暴。
3. **单行配置削减`50% CPU`开销并释放约`30,000`个`CPU`核心**：
   团队通过一行配置关闭了`Fluent Bit`的`inotify`监听，回退至受控的`stat`周期轮询模式：

   ```yaml
   # Fluent Bit 关闭 inotify 触发器，回退至受控 stat 轮询
   pipeline:
     inputs:
       - name: tail
         path: /var/log/containers/*.log
         inotify: false # 最繁忙 Pod 最高每秒轮询 1 次，系统调用次数仍比 inotify 模式低数个数量级
   ```

   即便最繁忙的`Pod`每秒轮询`1`次，系统调用总量仍比逐行触发的`inotify`模式低几个数量级。该配置先在测试集群上立即验证出`Fluent Bit`的`CPU`使用率减半的效果，随后推广至全量`Kubernetes`集群，**全局削减了`50%`的`Fluent Bit CPU`消耗，释放出约`30,000`个`CPU`核心重新投入`ChatGPT`、在线推理与`AI`研究实验**，消除了日志采集限流丢包的主要诱因。同时，团队也与社区维护者探讨了引入约`500ms`防抖窗口（`Debouncing`）合并`stat`调用的改进思路，准备回馈上游社区。

4. **依托`CNCF`生态构建`OLogs`日志平台并建设宽事件模型**：
   围绕日均`9PB+`规模，`OpenAI`基于`Kubernetes`、`Fluent Bit`（负责采集、元数据富化与动态采样）、`Envoy`（负责将日志可靠路由至后端存储，并随着分片拓扑演进发挥愈发关键的作用）以及`OpenTelemetry`构建了自研日志平台`OLogs`，同时提供自定义查询语言`OQL`与完整`SQL`访问能力。在此之上，团队**正在构建宽事件（`Wide Events`）能力**，用于采集和存放那些在传统时序数据库中会引发高基数组合爆炸的细粒度观测数据。

### 迈向十万卡同步预训练：MRC与SRv6超算网络架构

需要明确区分的是，前文`2021`年`Azure VMSS`原生`Pod`网络解决的是通用`Kubernetes`集群容器网通信；而当`OpenAI`在`Oracle Cloud Infrastructure`（`OCI`）得克萨斯州阿比林站点（`Stargate`）与微软`Fairwater`等基地部署搭载`NVIDIA GB200`的最大规模训练超算（部署协作方涵盖`Microsoft Azure`、`OCI`、`NVIDIA`与`Arista`）时，跨数万乃至十万张`GPU`的同步预训练依赖的是一张专门设计的**后端超高速`RDMA`训练网络**。

`2026`年`5`月`5`日，`OpenAI`联合`AMD`、`Broadcom`、`Intel`、`Microsoft`与`NVIDIA`通过开放计算项目（`OCP`）公开了`MRC`（`Multipath Reliable Connection`）传输规范，并由`OpenAI`、`Microsoft`、`AMD`、`Broadcom`、`NVIDIA`五家机构联合在`arXiv:2605.04333`发表同名技术论文《`Resilient AI Supercomputer Networking using MRC and SRv6`》（已在`NVIDIA ConnectX-8`、`AMD Pollara`与`Vulcano`、`Broadcom Thor Ultra`等`400Gb/s`与`800Gb/s`规格的`RDMA`网卡上完成实现），系统拆解了十万卡级训练网络的瓶颈与架构革新：

- **传统单路径`RoCEv2`在超大规模同步预训练下的局限**：
  同步预训练的每一步迭代受限于最慢节点的通信完成时间（即长尾延迟支配全局性能）。传统`RoCEv2`将单条流固定在单一路径上，依赖`ECMP`哈希选路时极易发生**流碰撞**（`Flow Collisions`）引发局部拥塞；同时逐包多路径喷洒难以与`PFC`（基于优先级的流量控制）兼容，且`PFC`容易在不同集合通信（`Collectives`）之间造成**队头阻塞**（`Head-of-Line Blocking`）进一步恶化长尾延迟；此外，一旦发生链路闪断或交换机故障，传统动态路由协议（如`BGP`）往往需要数秒甚至数十秒才能完成收敛，足以打断大规模训练任务。

```mermaid
%%{init: {"flowchart": {"subGraphTitleMargin": {"top": 5, "bottom": 4}}}}%%
flowchart TB
    subgraph Endpoint["<span style='white-space:nowrap'>计算节点侧：GPU + 支持 MRC 的 400G/800Gb/s RDMA 网卡</span>"]
        G1["上层分布式训练 / NCCL 集合通信"] --> N1["MRC 传输层：单次传输主动喷洒至数百条路径（典型 128~256 条）<br/>外层 IPv6 目的地址直接编码静态 SRv6 uSID 转发路径"]
    end

    subgraph Fabric["<span style='white-space:nowrap'>交换矩阵：多平面两层 Clos 拓扑（关闭 BGP 等动态路由）</span>"]
        direction LR
        P1["平面 1（T0 → T1）<br/>按静态固化的 uSID 表转发"]
        P2["平面 2（T0 → T1）<br/>链路闪断 / 交换机异常"]
        P3["平面 3~8（T0 → T1）<br/>按静态固化的 uSID 表转发"]
    end

    N1 -->|"论文测试床微基准：~770 Gb/s（96% 理论峰值）"| P1
    N1 -.->|"报文裁剪与选择性重传：微秒级端侧自主绕开故障"| P2
    N1 -->|"多路径动态负载均衡，消除 ECMP 流碰撞"| P3
```

针对上述挑战，`OpenAI`与合作伙伴落地了“三位一体”的超算后端网络架构：

1. **多平面两层`Clos`拓扑**（`Multi-Plane Two-Tier Clos`）：
   将高速网卡拆分为多条子链路分别接入相互独立的并行交换平面（例如将单张`800Gb/s`网卡拆分为`8×100Gb/s`进入`8`个平面，或采用`4×200Gb/s`形态）。相比传统单平面`800Gb/s`网络需要三层或四层交换架构，多平面设计充分发挥了高基数交换机端口密度优势，**仅用两层`Clos`（`T0`与`T1`）即可全互联（`fully connecting`）约`131,000`张`GPU`**，在提升物理冗余度的同时使用了更少的网络器件与更低的功耗。
2. **`MRC`（多路径可靠连接）逐包喷洒传输协议**：
   作为基于`RoCE`演进的`RDMA`传输协议，`MRC`将同一条传输的数据包主动喷洒并动态负载均衡到数百条并行路径上（论文典型配置为`128`至`256`条路径），彻底消除了单路径哈希流碰撞。同时`MRC`明确禁用`PFC`，**直接运行在有损以太网（`Lossy Ethernet`）之上**，结合`ECN`、报文裁剪（`Packet Trimming`）与快速选择性重传（`SACK`）处理拥塞与丢包。在论文测试床点对点微基准测试（`32KB RDMA Write`带宽与`2`字节单向时延）中，`800Gb/s`配置在同`T0`（`5.09µs`）与跨`T1`（`6.54µs`）场景下均测得约**`770Gb/s`（达理论峰值`96%`）**的稳态吞吐；在`OpenAI`的`50,000`卡与`75,000`卡生产预训练任务中，面对多起后端链路与`T1`交换机故障均实现了平滑穿越。
3. **基于`SRv6 uSID`的静态源路由**（`Static Source Routing`）：
   从核心交换机上剥离`BGP`等动态路由协议，交换机仅按安装阶段固化的静态表转发。发送端网卡将路径上各跳交换机的微段标识（`uSID`）直接编码进外层`IPv6`目的地址。当某条路径发生拥塞或硬件故障时，`MRC`端侧无需等待路由协议收敛，可在**微秒级（数十微秒内）**自主切换源路由绕开故障点，让大规模同步预训练平稳跨越底层网络抖动。

## 架构全景与核心工程启示

纵观`OpenAI`近十年的公开基础设施演进，其技术路线始终围绕“极简解耦的控制面 + 去封装直通与端侧容错的数据面 + 面向硬件失效与分布式死锁的自动化治理”展开。下图汇总了`OpenAI`大规模`Kubernetes`训练平台与超算可观测/网络演进的协作全景：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#64748B", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 560, "nodeSpacing": 20, "rankSpacing": 50, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph SCHED ["<span style='white-space:nowrap;color:#1E3A8A'><b>① 实验接入与批处理调度治理层</b></span><span style='white-space:nowrap;color:#94A3B8'> &nbsp;|&nbsp; </span><span style='white-space:nowrap;color:#475569;font-size:13px'>面向脉冲式 AI 研究负载的弹性编排</span>"]
        direction LR
        SDK("<b>内部 Python 实验工具层</b><br/><span style='color:#334155'>声明机器规格与数量提交集群<br/>2~3 天跑通 · 1~2 周扩至数百卡</span>")
        TEAM("<b>Team Taint 多租治理</b><br/><span style='color:#334155'>ConfigMap 动态染色 + Webhook 注入<br/>配额保护 · 低优 any 跨组借用抢占</span>")
        COSCHED("<b>上游 Coscheduling 协同调度</b><br/><span style='color:#334155'>基于 K8s 1.18+ 调度插件架构<br/>All-or-Nothing 消除 MPI 互锁死锁</span>")
        BALLOON("<b>CPU / GPU 气球部署</b><br/><span style='color:#334155'>低优 Deployment 反亲和占住资源<br/>阻止空闲缩容 · 真实作业即刻抢占</span>")
        SDK ~~~ TEAM ~~~ COSCHED ~~~ BALLOON
    end

    subgraph CP ["<span style='white-space:nowrap;color:#065F46'><b>② 云上托管控制平面层</b></span><span style='white-space:nowrap;color:#94A3B8'> &nbsp;|&nbsp; </span><span style='white-space:nowrap;color:#475569;font-size:13px'>存储解耦 · 熔断保护 · 消除全集群广播风暴</span>"]
        direction LR
        ETCD_M("<b>主 etcd 集群</b><br/><span style='color:#334155'>迁至实例本地 SSD（写延迟 ~200µs）<br/>上调 2GB 配额 · Autoscaler 禁毁 >50% 节点</span>")
        API("<b>多副本 kube-apiserver</b><br/><span style='color:#334155'>启用 EndpointSlices（监听流量降约 1000 倍）<br/>审计日志溯源 · 尽量避免 DaemonSet 直连</span>")
        ETCD_E("<b>独立 Events etcd 集群</b><br/><span style='color:#334155'>--etcd-servers-overrides 剥离 /events<br/>配合调低采集器 LIST 频率稳住读带宽</span>")
        ETCD_M <--> API <--> ETCD_E
    end

    subgraph NODE ["<span style='white-space:nowrap;color:#92400E'><b>③ 计算节点与大规模互联网络层</b></span><span style='white-space:nowrap;color:#94A3B8'> &nbsp;|&nbsp; </span><span style='white-space:nowrap;color:#475569;font-size:13px'>公有云与自建机房协同 · 多负载单 Pod 占满整机</span>"]
        direction LR
        HEALTH("<b>双轨 GPU 健康防线</b><br/><span style='color:#334155'>入场 Preflight 独占测试 + CronJob 抽检<br/>DCGM XID 巡检 · PDB 排空与 7 天 SLA</span>")
        RUNTIME("<b>镜像加速与对象存储直读</b><br/><span style='color:#334155'>overlay2 并发拉取 + 本地 SSD 目录<br/>预加载 pause 与常用大镜像 · 流式读对象存储</span>")
        NET("<b>容器直通网与超算后端 RDMA 网</b><br/><span style='color:#334155'>K8s 集群网：别名 IP 无封装 · 10 万邻居表 · 反亲和 DNS<br/>GB200 超算后端网：有损以太网 MRC 喷洒 + 静态 SRv6</span>")
        HEALTH ~~~ RUNTIME ~~~ NET
    end

    subgraph OBS ["<span style='white-space:nowrap;color:#5B21B6'><b>④ 超大规模可观测性层</b></span><span style='white-space:nowrap;color:#94A3B8'> &nbsp;|&nbsp; </span><span style='white-space:nowrap;color:#475569;font-size:13px'>高基数指标治理与全集群 9PB+/天 日志平台</span>"]
        direction LR
        PROM("<b>Prometheus + Grafana 指标栈</b><br/><span style='color:#334155'>/api/v1/series 超时取消补丁 · GOMAXPROCS=24 加速 WAL<br/>丢弃无用细粒度指标 · iptables-exporter 统计内外网流量</span>")
        OLOGS("<b>OLogs 日志平台与宽事件演进（9PB+/天）</b><br/><span style='color:#334155'>Fluent Bit 设 inotify: false 消 stat 风暴 · 释放约 30,000 核<br/>Envoy 存储路由 + OpenTelemetry · 建设宽事件承接高基数</span>")
        PROM ~~~ OLOGS
    end

    SCHED <==>|"<span style='white-space:nowrap;color:#334155;font-size:13px'>提交实验规范与 StatefulSet · 准入注入、协同调度与团队配额调谐</span>"| CP
    CP ==>|"<span style='white-space:nowrap;color:#334155;font-size:13px'>下发整机编排指令 · Cluster Agent 代理收敛节点侧元数据访问</span>"| NODE
    NODE <==>|"<span style='white-space:nowrap;color:#334155;font-size:13px'>采集 DCGM / 流量指标与 9PB+/天 日志 · 异常节点联动 Cordon 与驱逐</span>"| OBS

    classDef schedNode fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef cpNode fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef nodeNode fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef obsNode fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;

    class SDK,TEAM,COSCHED,BALLOON schedNode;
    class ETCD_M,API,ETCD_E cpNode;
    class HEALTH,RUNTIME,NET nodeNode;
    class PROM,OLOGS obsNode;

    style SCHED fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style CP fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
    style NODE fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style OBS fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

对于正在建设或扩容云原生`AI`训练平台的工程团队，`OpenAI`踩过的真实深坑与演进路线沉淀出九条清晰的落地准则：

| 核心领域 | 关键工程准则与落地方案 |
| :---: | :--- |
| **平台架构定位** | 将`Kubernetes`定位为批处理实验底座；在上层用`Python`工具屏蔽集群配置细节，训练进程基于`Pod IP`直连跑`MPI`，数据流式直读对象存储（或缓存在本地临时盘）以减少存储卷依赖 |
| **`etcd`存储与扩缩容安全** | 大集群`etcd`必须置于低延迟本地`SSD`；退避采集代理高频`LIST`并用`--etcd-servers-overrides`拆分`/events`，上调`--quota-backend-bytes`，同时为`Autoscaler`配置禁止单次销毁超`50%`节点的熔断阈值 |
| **`API Server`减负** | 启用`EndpointSlices`将全集群`Endpoints`监听带宽降载约`1000`倍；尽量避免节点级`DaemonSet`直连`API Server`，统一经`Cluster Agent`缓存层收敛访问 |
| **大镜像冷启动** | 切换`overlay2`并设`--serialize-image-pulls=false`解除串行锁，将`Docker`目录置于本地`SSD`，放宽拉取进度超时至`30`分钟，并将`pause`与高频内部大镜像预加载进虚机母盘 |
| **容器与超算网络** | 云上`K8s`集群弃用高损耗`Overlay`而改用别名`IP`原生网络，调高内核邻居表至`80000/90000/100000`并用反亲和性打散`DNS`；十万卡级后端`RDMA`网可借多平面两层`Clos`、有损以太网`MRC`喷洒与静态`SRv6`消除流碰撞和收敛停顿 |
| <span style={{whiteSpace: 'nowrap'}}><strong>`GPU`全生命周期体检</strong></span> | 单靠`DCGM`被动错误码无法覆盖全部硬件/驱动异常；需构建“新节点`Preflight`污点独占压测 + 运行期`CronJob`抽检 + 被动巡检自动`Cordon`与`PDB`/`7`天`SLA`回收”的防线 |
| **多团队配额与热备** | 用动态`Team Taint`配合`Admission Webhook`落地团队配额与低优`any`跨组借用；需要锁定云主机热备容量时使用低优`Balloon Deployment`占住节点资源（切勿使用`DaemonSet`，否则仍会被判定为空闲缩容） |
| **分布式死锁防御** | 多机紧耦合同步训练（`MPI`等）切勿依赖默认逐`Pod`调度或分叉独立调度器，应基于调度框架集成`Coscheduling`等成组协同调度插件保障`All-or-Nothing`原子语义 |
| **超大规模可观测性** | 警惕监控与日志组件自身的规模副作用：为高核数`Prometheus`设置`GOMAXPROCS=24`加速`WAL`重放并过滤冗余指标；在高频逐行日志场景下关闭`Fluent Bit`的`inotify`以消除`stat`系统调用风暴，并用宽事件模型承接高基数维度 |

## 参考资料

- [OpenAI Engineering Blog - Scaling Kubernetes to 2,500 nodes（2018）](https://openai.com/index/scaling-kubernetes-to-2500-nodes/)
- [CNCF Official Case Study - OpenAI: Launching and scaling up experiments, made simple（2018）](https://www.cncf.io/case-studies/openai/)
- [OpenAI Engineering Blog - Scaling Kubernetes to 7,500 nodes（2021）](https://openai.com/index/scaling-kubernetes-to-7500-nodes/)
- [CNCF Official Case Study - How OpenAI Reduced Fluent Bit CPU Usage by 50% and Freed 30,000 Cores（2025）](https://www.cncf.io/case-studies/openai-2/)
- [KubeCon + CloudNativeCon North America Keynote - How One Line of Code Freed 30,000 CPU Cores: Deep-Diving Fluent Bit at Petabyte Scale（2025）](https://kccncna2025.sched.com/event/29Kgb/keynote-how-one-line-of-code-freed-30000-cpu-cores-deep-diving-fluent-bit-at-petabyte-scale-fabian-ponce-member-of-technical-staff-openai)
- [OpenAI Engineering Blog - Supercomputer networking to accelerate large scale AI training: MRC（2026）](https://openai.com/index/mrc-supercomputer-networking/)
- [arXiv:2605.04333 - Resilient AI Supercomputer Networking using MRC and SRv6（2026）](https://arxiv.org/abs/2605.04333)
- [Kubernetes Documentation - EndpointSlices](https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/)
- [Kubernetes Scheduler Plugins - Coscheduling](https://github.com/kubernetes-sigs/scheduler-plugins/tree/master/pkg/coscheduling)
- [NVIDIA Data Center GPU Manager（DCGM）Exporter](https://github.com/NVIDIA/dcgm-exporter)
- [Prometheus iptables-exporter](https://github.com/madron/iptables-exporter/)
