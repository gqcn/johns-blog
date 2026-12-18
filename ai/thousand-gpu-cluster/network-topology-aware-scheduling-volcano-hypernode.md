---
title: "32 | 跨机网络拓扑感知调度：叶脊瓶颈、Volcano HyperNode建模与跳数聚拢"
url: "https://johng.cn/ai/thousand-gpu-cluster/network-topology-aware-scheduling-volcano-hypernode"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/network-topology-aware-scheduling-volcano-hypernode.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.4 大规模批调度、拓扑感知与潮汐混部"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-15"
description: "多机分布式训练若散落于不同可扩展单元，跨脊多跳绕行与哈希冲突将严重拉低集合通信带宽。剖析HyperNode性能域与LCA打分，详解IB与RoCE管理差异、商业及开源拓扑自动发现方案与自研原理，落地最小跳数聚拢实战。"
keywords: ["千卡集群实战", "网络拓扑感知调度", "Volcano HyperNode", "network-topology-aware", "叶脊胖树拓扑", "Spine-Leaf交换网", "可扩展单元SU", "最低公共祖先LCA", "Hard与Soft拓扑约束", "UFM自动拓扑发现", "NVIDIA Topograph", "开源拓扑发现", "InfiniBand拓扑", "OpenSM与ibnetdiscover", "RoCEv2拥塞治理", "LLDP与SNMP拓扑采集", "ECMP哈希冲突", "最小跳数聚拢", "Kueue TAS", "Ubuntu 26.04 LTS"]
---

# 32 | 跨机网络拓扑感知调度：叶脊瓶颈、Volcano HyperNode建模与跳数聚拢

## 跨机随机散落对叶脊无损网的伤害

![两层同轨叶脊胖树网络中同SU一跳无阻塞直通对比跨SU三跳绕行Spine诱发ECMP哈希极化冲突与PFC反压降速机理](https://johng.cn/assets/images/image-993fb732cd7d9f8fea8c8d584322ba1d.webp)

经过前两篇单机`CPU`独占绑核与`GPU-DDR5-RDMA`四维`NUMA`同域治理，每一台八卡服务器机箱内部的硬件局部性已经拉满。然而，当一个申请`4`台、`16`台乃至`64`台八卡机器的大模型分布式训练作业进入集群时，如果中心调度器对机房光纤连线“两眼一抹黑”，把同一个作业的`Pod`随机洒向全场，再强悍的单机调优也会在跨机集合通信阶段功亏一篑。

站在千卡智算集群高密`400G / 800G`叶脊胖树（`Spine-Leaf`）参数交换机柜前（如下图所示成百上千根`AOC / MPO`高速光缆将计算节点按轨汇聚至`Leaf`接入层再上联至`Spine`脊层），不同物理服务器之间的通信代价呈现出极其鲜明的树状阶梯：

![千卡智算集群高密叶脊交换网络机柜光纤布线实拍：成百上千根高速AOC/MPO光纤将八卡计算节点汇聚至Tier-1 Leaf接入交换机，再上联至Tier-2 Spine骨干交换矩阵](https://johng.cn/assets/images/image-1-14ca89af9a40a7894b87ce522221064a.webp)

结合我们在前面文章中建立的同轨胖树（`Rail-Optimized Fat-Tree`）模型，一个`4`机`32`卡作业“同域聚拢”与“跨单元散落”在底层物理链路上有着天壤之别：

1. **理想同域聚拢（全部落在同一组`Leaf`交换机 / 同一`SU`可扩展单元内）**：任意两台节点的同轨网卡只需经过**`1`台`Leaf`交换机（`2`段光纤、`1`次芯片转发）**即可微秒级直达，全程不占用上行`Spine`骨干带宽，延迟稳定且单跳无收敛阻塞。
2. **劣化跨区散落（`4`个`Pod`随机掉进`4`个不同`SU`远端机柜）**：每一次`AllReduce`梯度归约或`MoE AllToAll`专家分发都必须按`源节点 → 源Leaf → 核心Spine → 目的Leaf → 目的节点`多绕行一层骨干交换机（`3`次芯片转发叠加长距离光缆时延）；更致命的是，海量跨`SU`大象流汇聚在`Spine`上行口极易撞上其他千卡作业，诱发`RoCEv2 ECMP`（等价多路径路由）静态五元组哈希极化冲突与`PFC`反压降速，导致单步耗时暴涨`30% ~ 60%`且剧烈抖动！

因此，完整的千卡拓扑感知必须走完从机箱内到机柜间的全栈闭环：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 440, "nodeSpacing": 18, "rankSpacing": 30, "padding": 14}}}%%
flowchart LR
    Intra["前两篇：机箱内微观对齐<br/>Kubelet 四大 Manager + 启动器绑核<br/>锁死单机 CPU + DDR5 + GPU + RDMA 同 NUMA"] ==>|"单机零跨路就绪"| Inter["本篇：机柜间宏观聚拢<br/>Volcano HyperNode 树状性能域<br/>将多机作业收敛于最小交换机跳数内"]
```

## 告别扁平Label：HyperNode树状性能域架构

![Volcano HyperNode多级嵌套网络性能域树架构对比传统扁平节点Label方案及叶子与父级选择器三条结构校验红线](https://johng.cn/assets/images/image-2-b546f01b78e351d2e8839353d44ffc9e.webp)

### 扁平Label困局与HyperNode架构对比

在云原生拓扑调度组件成熟之前，运维团队常尝试给节点手工打上`topology.kubernetes.io/rack=rack-01`标签，再往作业里塞`podAffinity`（`Pod`间亲和性）规则凑合聚拢。然而在多层胖树或超节点（如`GB200 NVL72`机柜级`NVLink`域叠加多层`IB / RoCE`交换树）面前，传统扁平标签方案很快就会碰壁。

为此，**`Volcano`专门抽象出了原生表达多层物理网络拓扑的标准自定义资源——`HyperNode`（`topology.volcano.sh/v1alpha1`）**。我们将它与传统标签方案及主流云原生生态能力横向对比如下：

| 对比维度 | 传统节点`Label + podAffinity`方案 | **`Volcano HyperNode`网络拓扑方案** |
| :---: | :--- | :--- |
| **多级嵌套树表达** | 扁平键值无法表达`NVLink Rack -> Leaf/SU -> Spine -> Core`包含树 | **原生树状`members`嵌套与数值化`spec.tier`性能层级** |
| **物理拓扑自动发现** | 纯靠人工查EXCEL布线表打标，扩容与故障换线极易错漏失真 | **内置`UFM`（`InfiniBand`）、`RoCE`（`LLDP`）与多层`Label`控制器自动同步建树** |
| **跨子域最小跨度退避** | 单机柜凑不齐`48`卡时直接`Pending`报错，或退化为全集群随机乱撒 | **基于最低公共祖先（`LCA`）自动收敛至跨度最小的上级父域（如相邻两台同`SU Leaf`）** |
| **业务接入复杂度** | 每个任务模板需重复编写几十行反人类嵌套`podAffinity`表达式 | 作业级仅需`3`行`networkTopology`声明`hard / soft`与最高允许层级 |

*(注：若集群采用`Kueue`作为批处理队列层，`Kueue v0.9+`推出的`Topology-Aware Scheduling (TAS)`通过`Topology`对象配合分层节点标签亦能实现类似的机柜/区块紧缩编排；而在基于`Volcano`构建的训推一体底座中，`HyperNode`与`Gang`、层级队列、`Reclaim`运行在同一内存`Session`内，协同链路更短。)*

### HyperNode核心字段规范与三大选择器约束

每个`HyperNode`对象代表一个具有同等通信带宽与转发延迟特征的**网络性能域（`Performance Domain`）**，其中**`spec.tier`正整数越小，代表物理层级越靠近计算节点、通信带宽越高、交换跳数越少**：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14}}}%%
flowchart TB
    T2["Tier 2：核心脊层性能域（hypernode-spine-core）<br/>跨越 Spine 骨干交换机 · 3 次转发互达"]
    T1A["Tier 1：可扩展单元 SU-0（hypernode-su0）<br/>同组 Leaf 接入交换机直连 · 1 次转发最低延迟"]
    T1B["Tier 1：可扩展单元 SU-1（hypernode-su1）<br/>同组 Leaf 接入交换机直连 · 1 次转发最低延迟"]

    T2 --> T1A & T1B
    T1A --> N0["gpu-node-001 ~ 032<br/>（32 台八卡机 · 256 GPU）"]
    T1B --> N1["gpu-node-033 ~ 064<br/>（32 台八卡机 · 256 GPU）"]
```

编写或排查`HyperNode`资源清单时，必须严格遵守`Volcano`控制器的三条结构校验红线：
- **叶子`HyperNode`（`members[i].type: Node`）**：直接纳管真实`Kubernetes`计算节点，支持`exactMatch`（精确节点名）、`regexMatch`（主机名正则批量匹配）与`labelMatch`（节点标签匹配）三种选择器，但单个条目内不可混填多种选择器；
- **非叶子父级`HyperNode`（`members[i].type: HyperNode`）**：用于向上聚合下级子`HyperNode`构建多叉树，**仅支持使用`exactMatch`按名称精确引用子域**（不支持在非叶子层用正则或标签匹配）；
- **自动发现免手写（适合中大规模生产集群）**：在`volcano-controller-configmap`中配置`networkTopologyDiscovery`后，`vc-controller-manager`会周期性直连`NVIDIA UFM`（针对`InfiniBand`子网）、`RoCE`管理端（采集交换机`LLDP`邻居表）或按预设多层节点标签模板自动生成并热更新全套`HyperNode`树，显著降低人工维护成本。

## Hard/Soft双模式约束与LCA打分原理

![Volcano Hard硬边界与Soft软聚拢业务选型准则及基于首副本立锚与LCA最低公共祖先加任务密度的双因子打分推导过程](https://johng.cn/assets/images/image-3-b040aeac18182f4ef3a199392c716add.webp)

当`HyperNode`物理树就绪后，算法与平台团队如何控制分布式作业的聚拢严格度？`Volcano`在`Job`与`PodGroup`规约中提供了极简的`networkTopology`控制阀。

### 硬边界（Hard）对比软聚拢（Soft）选型准则

| 拓扑模式 | `highestTierAllowed`配合行为 | 资源紧张时的退避表现 | 生产适用工作负载画像 |
| :---: | :--- | :--- | :--- |
| **`mode: hard`**<br/>（硬性圈定边界） | 设`highestTierAllowed: 1`即强制要求作业内**所有`Pod`必须`100%`落入同一个`Tier 1`子域内**（如全进`su0`或全进`su1`，严禁一半在`su0`一半在`su1`） | 若当前没有任何单个`Tier 1`域空闲卡数够用，**宁可整组`Pending`排队等待，也绝不跨边界妥协降速** | 千亿参数预训练、跨机张量并行（`TP`）、高频专家并行（`EP AllToAll`）等通信敏感大作业 |
| <strong>`mode: soft`</strong><br/>（软性尽力聚拢） | 优先在最低`Tier`子域内集中紧凑摆放；当单个子域确实剩余容量不足时，允许溢出借用距离最近的兄弟子域 | 兼顾通信局部性与高吞吐周转，避免因凑单交换机空位导致碎卡闲置 | 纯数据并行（`DP / ZeRO-1/2`）微调、梯度累积步数较大的后训练与离线批量评测作业 |

### 最低公共祖先（LCA）与任务密度双因子打分推导

在单个调度`Session`内部，`network-topology-aware`插件是如何把同一个作业的`N`个`Pod`像磁铁一样吸进同一个叶子性能域的？核心算法分为**锚点确立**与**`LCA`追随打分**两步：

1. **首个`Pod`落位立锚**：调度该作业第`1`个`Pod`时，插件优先挑选总体能容纳该作业规模的低层级候选域，一旦成功绑定（例如落入`Tier 1`的`hypernode-su0`），立即将其记入会话状态`JobAllocatedHyperNode`作为引力锚点。
2. **后续`Pod`按`LCA`层级分与副本密度分叠加寻优**：为后续每一个`Pod`评估候选节点所属的`HyperNode`时，先在拓扑树中向上查找它与已分配锚点域的**最低公共祖先（`Lowest Common Ancestor, LCA`）**，按以下双公式打分汇总：
   - **拓扑距离分（`tierScore`）**：`tierScore = ((maxTier - LCA.tier) / (maxTier - minTier)) × 100`。`LCA`所在层级越低，说明两台机器之间的交换机转发跳数越少，得分越接近满分`100`；
   - **同域聚集密度分（`taskNumScore`）**：`taskNumScore = (hyperNodeTaskNum / totalTaskNum) × 100`。当多个候选子域拥有相同的`LCA.tier`平手分时，本作业已成功落入该子域的`Pod`占比越高，得分越高，从而强力驱使后续副本优先塞满已开局的子交换机！

以前文两层胖树（`minTier = 1`，`maxTier = 2`）调度一个`4`节点作业（首个`Pod`已落入`hypernode-su0`）为例，候选节点得分差异一目了然：
- **同在`hypernode-su0`内的空闲节点**：与锚点的`LCA`就是`hypernode-su0`自身（`LCA.tier = 1`），`tierScore = ((2 - 1) / (2 - 1)) × 100 = 100`，叠加已有`1/4`副本的`taskNumScore = 25`，**斩获最高总分`125`分优先中标**！
- **隔壁`hypernode-su1`内的空闲节点**：与`su0`向上汇聚的`LCA`上升至`hypernode-spine-core`（`LCA.tier = 2`），`tierScore = ((2 - 2) / (2 - 1)) × 100 = 0`且域内任务数为`0`，总分仅`0`分（若作业开了`mode: hard`且`highestTierAllowed: 1`，更会在前置过滤阶段直接被一票否决！）。

:::info 延伸阅读
关于`HyperNode`三层树测试案例与完整控制器配置字段字典，可进一步查阅站内专题[Volcano网络拓扑感知调度详解](https://johng.cn/cloud-native/volcano-network-topology-scheduling)。
:::

## 网络拓扑自动发现方案：IB与RoCE及自研原理

![InfiniBand带内SM全网探测对比RoCEv2带外LLDP自动发现技术栈选型及自研八轨二分图SU等价域坍缩与防抖熔断闭环](https://johng.cn/assets/images/image-4-96926751a2e5f76eb74f639a743cf16a.webp)

在百卡试验阶段，管理员尚可对照机房综合布线表手工编写`HyperNode YAML`；一旦集群步入千卡至万卡规模，频繁的节点扩容、光模块更换与机柜重跳线会让静态配置迅速腐化失真，构建**网络拓扑自动发现（`Auto Topology Discovery`）**闭环成为刚需。然而，智算中心两大主流高速参数网络——原生`InfiniBand (IB)`与无损以太网`RoCEv2`——在底层网管范式上截然不同，对应的商业及开源自动发现技术栈也随之分道扬镳。

### IB对比RoCEv2：底层网络管理范式与拓扑探测差异

虽然上层`PyTorch / NCCL`通过统一的`ibverbs`接口无差别驱动`IB`与`RoCEv2`网卡，但二者在交换机控制面架构、硬件寻址以及物理连线发现协议上完全属于两套独立体系：

| 对比维度 | 原生`InfiniBand (IB)`网络 | 以太网`RoCEv2`网络 |
| :---: | :--- | :--- |
| **控制面与选路架构** | **集中式子网管理器（`SM`）全局统管**：交换机无自治路由协议，全网靠主控`OpenSM / UFM`集中扫描拓扑、分配地址并下发`LFT`线性转发表 | **分布式自治控制面**：无中心`SM`角色，各层`Leaf / Spine`交换机独立运行`eBGP + ECMP`等价多路径路由与`ARP / ND`表 |
| **硬件身份与编址** | 出厂固化全局唯一`64-bit GUID`（节点/端口级），子网激活时由`SM`动态指派`16-bit LID`完成二层转发 | 标准以太网`48-bit MAC`与三层`IPv4 / IPv6`地址，网卡硬件据此自动派生`RoCEv2 GID`表项 |
| **底层拓扑探测协议** | 专用`QP0`带内子网管理报文（`SMP / MAD`），支持定向路由（`Directed Route`）逐跳穿透多级交换芯片 | 标准`IEEE 802.1AB LLDP`链路层发现协议，使用链路本地组播地址（`01:80:c2:00:00:0e`）周期通告邻居 |
| **单节点拓扑可见视野** | **单点全网透视**：在具备权限的管理节点执行带内`ibnetdiscover`，一次扫描即可拉出`HCA ↔ Leaf ↔ Spine`完整多级连接图 | **端侧仅单跳可见**：`LLDP`帧被直连交换机接收后即终结不转发，计算节点跑`lldpctl`最多只能看见直连的`Tier-1 Leaf`，对上层`Leaf ↔ Spine`连线完全“失明” |
| **流控与运维纳管通道** | 硬件信用流控（`Credit-Based`）天然无损；通过带内`MAD`指令集（`ibdiagnet`、`perfquery`）或`UFM REST API`统一纳管 | 依赖端网协同配置`PFC + ECN / DCQCN`；必须走**带外管理网（`OOB`）**经`SNMP`、`gNMI / OpenConfig`或厂商控制器纳管 |

这一底层差异直接划定了两类网络的拓扑自动发现边界：**在`IB`网络中，全网物理连接图天然汇聚在带内`SM`视图里，单点即可拉取整棵交换树；而在`RoCEv2`网络中，不存在中心`SM`且`ibnetdiscover`完全无效，连接关系碎片化散落在宿主机与各层交换机的本地`LLDP`邻居表中**，必须按叶脊层数选择端侧汇总或带外网管爬取方案。

### InfiniBand网络的拓扑自动发现方案

得益于`IB`规范统一的带内子网管理机制，`InfiniBand`集群拥有从商业开箱即用到纯开源零许可成本的三套成熟自动发现方案：

| 方案类型与技术栈 | 核心拓扑采集与`HyperNode`同步机制 | 适用规模与选型评估 |
| :--- | :--- | :--- |
| **商业管控方案**：<br/>`NVIDIA UFM` + `Volcano ufm`插件 | `UFM`内置高可用`SM`并向上暴露标准`HTTP REST API`（`/ufmRest/resources/systems`与`links`）；`Volcano`控制器原生内置`source: ufm`发现器，挂载凭据后周期拉取并自动维护多层`HyperNode`树 | 适合预算充足的中大规模商业`IB`集群，开箱即用且兼具光模块预警与`SHARP`编排；需按端口采购商业软件授权 |
| **官方开源引擎**：<br/>`NVIDIA Topograph` + `Volcano Label` | `Apache-2.0`开源拓扑服务（`NVIDIA/topograph`）：`Node Data Broker`采集节点网卡与`NVLink`超节点域，`infiniband-k8s`探针调用底层`ibnetdiscover`解析交换树，经`k8s Engine`自动打上`fabric.topograph.run/tier-*`分层节点标签，无缝驱动`Volcano source: label`建树或供`Kueue TAS`消费 | 免商业授权费，内置节点变更监听与请求聚合防抖，同时兼容`Kubernetes`与`Slurm / Slinky`生态 |
| **原生轻量开源**：<br/>`OpenSM` + `infiniband-diags`同步器 | 采用[RDMA软件配置篇](https://johng.cn/ai/thousand-gpu-cluster/rdma-software-configuration-qos-and-subnet-ops-practice)部署的主备开源`OpenSM`管理子网，在管理节点定时执行`ibnetdiscover -p`导出全网`GUID`端口连接表，关联宿主机`HCA GUID`后经轻量转换脚本直接渲染下发`HyperNode CR` | 零商业成本、与`UFM`底层拓扑数据源`100%`同源；需自行封装定时防抖与控制器调谐逻辑 |

### RoCEv2以太网的拓扑自动发现方案

在`RoCEv2`无损以太网集群中，交换机生态涵盖`NVIDIA Spectrum-X`、商业数通厂商（华为、新华三、`Arista`、`Cisco`）以及开源`SONiC`白盒交换机，由于业界缺乏像`UFM`那样的统一标准`API`，生产落地通常按商业网管与开源分层路线分类选型：

| 方案类型与技术栈 | 核心拓扑采集与`HyperNode`同步机制 | 适用拓扑深度与选型评估 |
| :--- | :--- | :--- |
| **商业网管/`SDN`方案**：<br/>`NVIDIA NetQ` / 厂商`SDN`控制器 | 在`Spectrum-X`以太网环境下通过商业遥测平台`NVIDIA NetQ`聚合全网链路（可直接对接开源`Topograph`的`netq Provider`）；或在传统数通网络中对接华为`iMaster NCE`、`Arista CVP`等商业`SDN`北向拓扑`API`同步`HyperNode` | 支持任意多层`Clos`胖树与端网可视化排障；强绑定单一交换机厂商商业管控套件，跨品牌异构机房难以统一 |
| **两层轻量开源方案**：<br/>端侧`lldpd` + `NFD` + `Volcano Label` | 计算节点运行开源守护进程`lldpd`接收直连`Leaf`广播的`LLDP`帧，通过`Kubernetes SIGs`开源组件`Node Feature Discovery (NFD)`本地钩子提取`Leaf`交换机`SysName`（或所属`SU`前缀）写入节点标签，交由`Volcano`内置开源的`source: label`发现器自动生成两层`HyperNode` | 专为标准两层叶脊（`2-Tier Spine-Leaf`）设计，**完全无需申请交换机带外网管权限**，纯端侧闭环、落地极轻；但无法自动探测`Tier-2`以上跨层`Spine`连线 |
| **多层全栈开源方案**：<br/>`SONiC / SNMP·gNMI` + `NetBox`数通栈 | 带外采集服务通过标准`SNMP`（`LLDP-MIB`）或`gNMI`（`OpenConfig-LLDP`）轮询开源`SONiC`及多品牌交换机的邻居表，结合开源数据中心基础设施管理底座`NetBox`（布线设计基线`Source of Truth`）交叉审计并生成全网多层`HyperNode`树 | 可完整穿透三层及以上（`Leaf-PodSpine-Core`）异构多厂商`RoCE`骨干网并自动校验错线的全功能开源路线；需打通管控面至带外交换机管理网的只读采集权限 |

对比上述两大网络体系不难发现：**`Volcano`控制器原生自带的`source: label`发现器是衔接各类开源采集工具的通用桥梁**——无论底层是跑在`IB`上的`NVIDIA Topograph`，还是跑在`RoCE`上的`lldpd + NFD`，只要把物理归属还原为节点上的分层标签，`vc-controller-manager`就能自动创建并热更新整棵`HyperNode`性能域树。

### 自研自动拓扑感知原理：从物理链路采集到同轨SU建树

当企业同时纳管`IB`与多品牌`RoCEv2`资源池，或采用**八卡八轨（`8-Rail`）同轨胖树架构**时，通常需要自研统一拓扑控制器（`Topology Operator`），以屏蔽异构网管差异，并解决单网卡脚本无法处理的**八轨等价域合并**与**链路闪断防抖**问题。整体闭环分为五个阶段：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 540, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 22}}}}%%
flowchart TB
    subgraph Collect ["<span style='white-space:nowrap'>阶段一～二：端网双路元数据采集层</span>"]
        Host["阶段一：端侧 Node Agent (DaemonSet)<br/>采集 sysfs 网卡 GUID/MAC 与本地 lldpctl<br/>写入 Node Annotation 锚定机器身份"]
        Fabric["阶段二：网侧 Fabric Crawler (中心探针)<br/>IB 跑 ibnetdiscover / RoCE 查交换机 SNMP·gNMI<br/>抽取全网 Switch ↔ Switch 邻接边表"]
    end

    Graph["阶段三：内存拓扑建图与同轨 SU 等价域坍缩<br/>拼接 Node ↔ Leaf ↔ Spine 多重无向图<br/>对 8 轨上联 Leaf 集合做二分图连通聚类 → 归并为逻辑 SU"]
    Guard["阶段四：生产稳定性门禁（防抖与错轨审计）<br/>≥6/8 多数轨投票容错 · 连续 3 周期冷却防抖<br/>单次变动 >20% 触发熔断 · 自动告警跨 SU 插错线"]
    Sink["阶段五：Volcano 拓扑调谐落盘（二选一）<br/>路径 A：外部 Operator 幂等更新 HyperNode CR 或分层标签<br/>路径 B：实现 Volcano Discoverer 接口编译为内置插件"]

    Host & Fabric --> Graph --> Guard --> Sink
```

各阶段核心实现要点如下：

1. **阶段一：端侧硬件指纹上报**：通过极简只读`DaemonSet`读取节点网卡`IB GUID`或`RoCE MAC`及本地`lldpctl`直连信息并写入`Node Annotation`，打通物理端口与`K8s NodeName`的身份映射。
2. **阶段二：网侧交换机邻接采集**：中心探针按网络制式分路爬取交换机互连关系——`IB`支路执行`ibnetdiscover -p`，`RoCEv2`支路通过带外`SNMP (LLDP-MIB)`或`gNMI`拉取各层`Leaf ↔ Spine ↔ Core`邻居表。
3. **阶段三：内存建图与同轨`SU`等价域坍缩**：在八卡八轨架构下，单机`8`张网卡分别连接`8`台不同轨`Leaf`，不能按单台`Leaf`机械建域；控制器将节点与`Leaf`构建二分图，把共享同一组`8`台轨`Leaf`的节点连通分量坍缩合并为逻辑**`Tier-1 HyperNode`（物理`SU`）**，再按共同上联`Spine`递归聚合父域，并同步审计单轨跨`SU`插错线异常。
4. **阶段四：防抖门禁与异常熔断**：落盘前叠加三道保护——**多数轨投票**（`≥ 6/8`轨同向即维持原`SU`归属，容忍单轨闪断）、**连续`3`周期冷却防抖**（过滤瞬时抖动）与**异常风暴熔断**（单轮变动超过`20%`时保留健康快照，防止采集超时误刷拓扑）。
5. **阶段五：对接`Volcano`调谐落盘**：生产优先采用**外部独立`Operator`**幂等更新`HyperNode CR`或节点分层标签（零侵入、易升级）；若有定制版`Volcano`，也可实现原生`Discoverer`接口内嵌至`vc-controller-manager`。

鉴于不同机房的网络制式（`InfiniBand / RoCEv2`）与商业网管权限差异较大，为避免实操强绑定某一家网管系统，**本专栏下文实战围绕`Volcano`通用的`source: label`自动发现桥接层（同步预留`InfiniBand UFM`配置开关）以及无外部采集依赖的声明式正则`HyperNode`建树两种互补方式展开演示**；实际生产中只需将前文对应制式的采集端（`UFM`、`lldpd + NFD`、`NetBox`或自研`Operator`）写入节点标签或`HyperNode CR`即可无缝生效。

## Ubuntu 26.04跨交换机拓扑感知调度实战

![Ubuntu 26.04集群激活network-topology-aware插件、构建128节点4×SU两层HyperNode树及四机32卡硬约束同SU一跳聚拢验收](https://johng.cn/assets/images/image-5-b1bc3ed3a711ebffad1daf9adbe416a5.webp)

下面我们在`Ubuntu 26.04 LTS`（`Kubernetes v1.35`、`Volcano v1.13.0`）千卡集群管控面上，完整落地自动发现配置、`HyperNode`叶脊拓扑建模以及四机`32`卡硬约束训练作业聚拢验收。

### 启用network-topology-aware插件与UFM/标签自动发现

首先更新`volcano-scheduler-configmap`，在第二层插件链中启用`network-topology-aware`并赋予高打分权重（`weight: 10`，确保在多机作业节点选择时拓扑距离优先级高于普通负载打分）：

```bash
# 1. 热更新 volcano-scheduler-configmap 激活 network-topology-aware 插件（vc-scheduler 自动监听生效）
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: ConfigMap
metadata:
  name: volcano-scheduler-configmap
  namespace: volcano-system
data:
  volcano-scheduler.conf: |
    actions: "enqueue, allocate, preempt, reclaim, backfill"
    tiers:
      - plugins:
          - name: priority
          - name: gang
          - name: conformance
      - plugins:
          - name: overcommit
          - name: drf
          - name: predicates
          - name: capacity
            enableHierarchy: true
          - name: network-topology-aware
            arguments:
              weight: 10
          - name: nodeorder
          - name: binpack
            arguments:
              binpack.weight: 10
              binpack.cpu: 1
              binpack.memory: 1
              binpack.resources: nvidia.com/gpu
              binpack.resources.nvidia.com/gpu: 20
EOF
```

若集群运行在`InfiniBand`网络并部署了`NVIDIA UFM`，或已通过装机脚本在节点打好了交换机归属标签（如`ai.infra/leaf-switch`与`ai.infra/su-id`），可在`volcano-controller-configmap`中开启自动发现器免手工维护：

```yaml
# volcano-controller.conf 自动拓扑发现配置片段（支持 InfiniBand UFM 或多层节点标签自动生成 HyperNode）
networkTopologyDiscovery:
  - source: ufm
    enabled: false # IB 集群设为 true 并挂载 ufm-credentials Secret 即可每 10 分钟自动同步物理交换树
    interval: 10m
    credentials:
      secretRef:
        name: ufm-credentials
        namespace: volcano-system
    config:
      endpoint: https://ufm.ai.internal:8080
      insecureSkipVerify: true
  - source: label
    enabled: true
    config:
      networkTopologyTypes:
        spineLeaf2Tier:
          - nodeLabel: "ai.infra/su-id"
          - nodeLabel: "kubernetes.io/hostname"
```

### 构建千卡4×SU两层HyperNode性能域树

对于采用固定命名规范的`128`台八卡服务器（每`32`台组成`1`个无收敛`SU`），我们也可以直接声明式下发结构清晰的`HyperNode`拓扑树（叶子层用`regexMatch`批量纳管节点，脊层用`exactMatch`聚合四个`SU`子域）：

```yaml
# cluster-hypernodes-4su.yaml —— 对齐 128 台八卡机（4×SU）同轨叶脊架构构建 Tier-1 与 Tier-2 性能域树
apiVersion: topology.volcano.sh/v1alpha1
kind: HyperNode
metadata:
  name: hypernode-su0
spec:
  tier: 1
  members:
    - type: Node
      selector:
        regexMatch:
          pattern: "^gpu-node-0(0[1-9]|[12][0-9]|3[0-2])$"
---
apiVersion: topology.volcano.sh/v1alpha1
kind: HyperNode
metadata:
  name: hypernode-su1
spec:
  tier: 1
  members:
    - type: Node
      selector:
        regexMatch:
          pattern: "^gpu-node-0(3[3-9]|[45][0-9]|6[0-4])$"
---
apiVersion: topology.volcano.sh/v1alpha1
kind: HyperNode
metadata:
  name: hypernode-su2
spec:
  tier: 1
  members:
    - type: Node
      selector:
        regexMatch:
          pattern: "^gpu-node-0(6[5-9]|[78][0-9]|9[0-6])$"
---
apiVersion: topology.volcano.sh/v1alpha1
kind: HyperNode
metadata:
  name: hypernode-su3
spec:
  tier: 1
  members:
    - type: Node
      selector:
        regexMatch:
          pattern: "^gpu-node-(09[7-9]|1[01][0-9]|12[0-8])$"
---
apiVersion: topology.volcano.sh/v1alpha1
kind: HyperNode
metadata:
  name: hypernode-spine-core
spec:
  tier: 2
  members:
    - type: HyperNode
      selector:
        exactMatch:
          name: "hypernode-su0"
    - type: HyperNode
      selector:
        exactMatch:
          name: "hypernode-su1"
    - type: HyperNode
      selector:
        exactMatch:
          name: "hypernode-su2"
    - type: HyperNode
      selector:
        exactMatch:
          name: "hypernode-su3"
```

```bash
# 应用拓扑定义并核验每个 Tier-1 HyperNode 均已准确匹配纳管 32 台物理节点（NODE COUNT = 32）
kubectl apply -f cluster-hypernodes-4su.yaml
kubectl get hypernodes
```

### 提交Hard拓扑约束的四机32卡训练作业验收

最后我们投递一个包含`4`个八卡`Worker`（共`32`张`GPU`）的分布式预训练作业，通过`networkTopology`声明`mode: hard`与`highestTierAllowed: 1`，强制要求全部`4`台节点严丝合缝收敛在同一个`SU`一跳交换域内，并在容器启动命令中串联前两篇落地的`torchrun --numa-binding=exclusive`进程级绑核：

```yaml
# vcjob-topology-hard-32gpu.yaml —— 串联机间 Tier-1 硬聚拢与机内双 NUMA 进程独占绑定的全栈拓扑作业
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: pretrain-32gpu-topo-aligned
spec:
  schedulerName: volcano
  queue: llm-pretrain
  minAvailable: 4
  networkTopology:
    mode: hard
    highestTierAllowed: 1
  tasks:
    - name: worker
      replicas: 4
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: trainer
              image: harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04-nydus
              command: ["bash", "-c"]
              args:
                - |
                  echo "Node=$(hostname), AllowedCPUs=$(grep Cpus_allowed_list /proc/self/status)"
                  sleep 600
              resources:
                requests:
                  cpu: "64"
                  memory: "512Gi"
                  nvidia.com/gpu: "8"
                limits:
                  cpu: "64"
                  memory: "512Gi"
                  nvidia.com/gpu: "8"
```

```bash
# 提交作业并查验全部 4 个八卡 Worker Pod 实际落位的物理节点与所属 PodGroup 状态
kubectl apply -f vcjob-topology-hard-32gpu.yaml
kubectl get pods -l volcano.sh/job-name=pretrain-32gpu-topo-aligned \
  -o custom-columns=POD:.metadata.name,STATUS:.status.phase,NODE:.spec.nodeName
```

查看回显的`NODE`列即可验证：`4`个八卡`Pod`全部整齐划一地落在了`gpu-node-001 ~ 032`（即同一个`hypernode-su0`一跳无阻塞性能域）之内！若此时人为将每个`SU`占满至仅剩`3`台空闲节点再提交该作业，`PodGroup`会严格遵守`mode: hard`保持`Pending`排队，绝不将`4`台机器拆散跨`Spine`运行。

## 总结

至此，我们通过连续三篇专章完整打通了千卡智算集群从微观芯片插槽到宏观机房光路的**全栈拓扑感知调度体系**：

1. **用`HyperNode`多层树取代手工扁平标签**：对齐机房`Leaf / SU`（`Tier 1`）至`Spine`（`Tier 2`）乃至超节点机柜（`Tier 0/1`）的真实物理连线建立`HyperNode`性能域，摆脱脆弱的手工`podAffinity`嵌套表达式。
2. **理解`LCA`最低公共祖先与任务密度双因子引力**：调度器以首个落位副本为锚点，通过最小化`LCA.tier`叠加同域任务占比打分，自动将多机分布式任务压缩进跳数最短的交换机子树，规避跨脊拥塞与`ECMP`哈希极化。
3. **按`IB`与`RoCEv2`制式差异选型商业、开源或自研拓扑自动发现**：原生`IB`依托集中式`SM`与带内`SMP`全网透视能力，可选用商业`NVIDIA UFM`、官方开源`NVIDIA Topograph`或`OpenSM + ibnetdiscover`；`RoCEv2`按拓扑深度选用商业`NetQ / SDN`、两层端侧开源`lldpd + NFD`或多层带外`SNMP (LLDP-MIB)·gNMI + NetBox`联动`Volcano Label`发现器；自研统一控制器则重点落实八轨二分图`SU`等价坍缩、错轨插线审计与多数票防抖熔断。
4. **按业务通信耦合度差异化匹配`Hard`与`Soft`**：高频集合通信的基座预训练与多机张量/专家并行采用`mode: hard`保障高`MFU`（模型算力利用率）与稳定吞吐；通信稀疏的纯数据并行微调与评测启用`mode: soft`优先聚拢、按需溢出，兼顾通信速率与集群排队周转率。

解决了单作业高效通信的全栈拓扑问题后，本节最后四篇我们将切入企业级千卡集群最具挑战的长期运营深水区——**当`7×24`小时高可用在线大模型推理与高吞吐离线训练共处一室时，如何设计三池混部隔离边界、实施昼夜潮汐弹性治理、落地训推差异化`Binpack`装箱与`Spread`打散策略，并通过受控重调度持续消除运行期算力碎片**。下一篇我们将首先落地混部底座的第一道基石：**训推一体资源池混部架构设计**。

## 参考资料

- [Volcano Official Guide: Network Topology Aware Scheduling & HyperNode CRD](https://volcano.sh/en/docs/network_topology_aware_scheduling/)
- [Volcano Design Proposal: Auto Network Topology Discovery (UFM / RoCE / Label)](https://github.com/volcano-sh/volcano/tree/master/docs/design)
- [NVIDIA Topograph: Open-Source Cluster Network Topology Discovery for Kubernetes & Slurm](https://github.com/NVIDIA/topograph)
- [Kueue Official Documentation: Topology-Aware Scheduling (TAS)](https://kueue.sigs.k8s.io/docs/concepts/topology_aware_scheduling/)
- [NVIDIA Technical Whitepaper: Rail-Optimized Fat-Tree Network Architecture for DGX SuperPOD](https://docs.nvidia.com/dgx-superpod/reference-architecture-scalable-infrastructure-h100/latest/network-fabrics.html)
