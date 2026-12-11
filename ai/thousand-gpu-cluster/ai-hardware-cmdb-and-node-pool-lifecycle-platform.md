---
title: "43 | 智算硬件CMDB与节点池管控平台建设：拓扑对账、三池切卡与RMA闭环"
url: "https://johng.cn/ai/thousand-gpu-cluster/ai-hardware-cmdb-and-node-pool-lifecycle-platform"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/ai-hardware-cmdb-and-node-pool-lifecycle-platform.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.2 智算底座纳管与算力资源池平台建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-09"
updated: "2026-12-11"
description: "手工维护设备表格易致叶脊线缆与集群拓扑漂移，带病返修机直入生产池及手工改标切卡更会炸毁千卡长训并令折旧成本失准。拆解智算CMDB五级台账与拓扑自动对账、节点七态RMA闭环、三池与切卡原子编排及参考实现。"
keywords: ["千卡集群实战", "平台建设", "智算CMDB", "硬件资产管理", "算力资源池管控", "叶脊拓扑自动对账", "Volcano HyperNode", "裸金属准入门禁", "节点生命周期状态机", "故障隔离与RMA返修", "训推三池划拨", "MIG动态拆卡编排", "HAMi软切卡切换", "BMC与Redfish带外", "CapEx硬件折旧基线", "NetBox对比选型", "Server-Side Apply", "GoFrame工程实践", "大仓模块化建设"]
---

# 43 | 智算硬件CMDB与节点池管控平台建设：拓扑对账、三池切卡与RMA闭环

## 硬件台账失管痛点与三权分立边界

![硬件台账失管痛点与三权分立平台边界：剖析错轨连线带宽骤降40%、返修机带病入池、手工切卡驱动死锁与折旧底账缺失四大失控灾难，划清智算硬件CMDB唯一物理事实源、统一AI数字资产平台与只读横向FinOps运营大脑的正交职责边界](https://johng.cn/assets/images/image-fa49e2d1d3629a623f30b1747f677e8d.webp)

在前面的文章中，平台控制面已经具备了高并发瘦身`SharedInformer`状态同步底座，并能够跨越机房边界安全连通多座异构[`Kubernetes`](https://kubernetes.io/)算力集群。然而，在真实运营百机千卡规模的智算中心时，仅靠底层运维工程师在终端手敲`kubectl taint / label`并外挂一份手工维护的`Excel`设备清单，很快就会暴露出四类严重的**基础设施管控失序事故**：

- **手工线缆台账与真实网络拓扑静默漂移**：机房更换故障光模块、重插光纤或返修更换主板后，常出现计算网卡误插至跨轨叶交换机（`Cross-Rail`）或单机`8`卡掉为`7`卡；由于手工配置的[`Volcano`](https://github.com/volcano-sh/volcano) `HyperNode`拓扑树未同步更新，多机训练看似正常出队，实测集合通信带宽却暗降`40%`且极难定位；
- **新上架或返修机器跳过烤机门禁“带病入池”**：经历换卡或换散热冷板返修（`RMA`）的节点一旦在`Kubelet`恢复心跳瞬间直接解除封锁重回生产队列，残存的光纤端面污染或`PCIe`降速极易在半小时内拖崩整组`256`卡同步预训练任务；
- **手工命令行划拨三池与切换切卡规格极易误伤负载**：业务波峰期需将一批八卡服务器从“离线整卡训练池”动态划拨至“交互开发[`HAMi`](https://github.com/Project-HAMi/HAMi) `vGPU`切分池”或“`MIG`物理拆卡推理池”；人工逐条修改节点污点与[`NVIDIA GPU Operator`](https://github.com/NVIDIA/gpu-operator)标签极易漏配隔离护栏，甚至在仍有活跃占卡`Pod`时触发驱动重置引发整机死锁；
- **财务折旧底账缺失令`FinOps`沦为无源之水**：不同采购批次的服务器单价、质保折旧年限与机柜液冷功耗差异显著；若缺乏准确的物理设备`CapEx / OpEx`归属台账，上层`FinOps`根本算不准各抽象算力池的真实基准卡时单价。

在企业级训推一体平台的整体分层架构中，必须严格确立**“硬件物理资产、软件数字资产、财务成本运营”三权分立**的架构边界：
1. **智算硬件资产与资源池管控平台（大仓`apps/backend/internal/service/cmdb`与`node`模块，即本篇核心）**：充当**物理设备台账、叶脊物理拓扑与逻辑节点池生命周期的唯一事实源（`Source of Truth`）**，承接底层物理硬件交付与云原生算力调度机制的产品化管控；
2. **统一`AI`资产平台（`asset / registry`模块）**：专职数据集、模型权重、容器镜像与配置模板四大**静态数字制品**的不可变版本与双轨存储编排，严禁混入物理服务器与交换机设备表；
3. **智算`FinOps`运营平台（`finops`模块）**：作为只读消费方，从本模块拉取各资源池在役硬件折旧与机柜电费基线，结合调度卡时与网关`Token`完成成本穿透核算，自身不介入装机、封锁或`RMA`物理运维动作。

## 开源方案选型与平台分层架构

![智算底座开源方案对比与四层管控架构：横向对比NetBox、NFD与NVIDIA GFD、Cluster API加Metal3能力边界与取舍策略，展示覆盖外部底账同步、大仓五大管控子模块、Volcano HyperNode与FinOps输出以及节点探测数据面的四层分离架构](https://johng.cn/assets/images/image-1-dd146ff8c58e811102c8dc19a9136fad.webp)

### 主流基础设施资产与节点管控方案对比

在规划智算硬件台账与节点管控面时，社区已有数据中心基础设施管理（`DCIM`）、硬件特征发现与云原生裸金属编排三类主流开源组件，各自的能力边界与取舍如下：

| 技术领域 | 主流开源方案与核心特性 | 核心局限与平台集成取舍 |
| :---: | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>数据中心资产台账</strong></span><br/>（`DCIM / IPAM`） | **[`NetBox`](https://github.com/netbox-community/netbox)**：全球应用最广的开源数据中心资产与网络编址事实源，擅长机房、机柜`U`位、配线架端口矩阵及`IP / VLAN`结构化建模 | 偏静态通用机房资产，原生缺乏`GPU UUID`、`NVLink`拓扑、[`NVIDIA DCGM`](https://github.com/NVIDIA/DCGM)烤机门禁以及`Kubernetes`节点污点与切卡池化编排能力 |
| **集群节点特征发现** | **[`Node Feature Discovery` (`NFD`)](https://github.com/kubernetes-sigs/node-feature-discovery)** + **`NVIDIA GFD`**：自动探测宿主机`CPU NUMA`、`PCIe`设备、驱动版本、`GPU`型号与`MIG`档位并打上标准`Node Labels` | 仅反映当前在线节点的瞬态标签，无法管理待上架库存、下电`RMA`返修历史、预期线缆拓扑对账及批次采购折旧成本 |
| **云原生裸金属编排** | **[`Cluster API`](https://github.com/kubernetes-sigs/cluster-api)** + **[`Metal3` (`Ironic`)](https://github.com/metal3-io/baremetal-operator)**：通过`BareMetalHost CRD`调用[`DMTF Redfish`](https://www.dmtf.org/standards/redfish)带外接口声明式驱动裸机上下电与镜像灌装 | 独立控制组件链条较重；对于已完成Day-1批量装机（详见[千卡裸金属批量交付实战](https://johng.cn/ai/thousand-gpu-cluster/bare-metal-provisioning-architecture-and-os-baseline-practice)）的智算中心，日常重心在于拓扑对账、准入池化与切卡切换 |

结合千卡集群工程实践，本平台采取**“外接或轻建五级智算`CMDB`（`Configuration Management Database`，配置管理数据库，用于统一登记与管理硬件资产及拓扑关系）底账 + 复用节点侧`NFD / DCGM / LLDP`实测自动上报 + 大仓自研`cmdb / node`生命周期与池化编排引擎”**的高性价比选型路线：若企业已有集团级`NetBox`，则只读同步机柜、服务器`SN`与设计线缆表；核心的**智算组件细粒度拓扑对账、烤机准入守卫、三池与切卡动态切换及`RMA`状态机**统一内聚于大仓控制面（`Go 1.24+` + [`GoFrame v2`](https://github.com/gogf/gf) + `MySQL 8.4 LTS`）实现。

### 智算底座管控平台四层架构与功能矩阵

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 500, "nodeSpacing": 18, "rankSpacing": 44, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph L1 ["<span style='white-space:nowrap'><b>① 外部底账接入与基础设施运维门户层</b></span>"]
        direction LR
        UI["<b>智算基础设施控制台与 CLI</b><br/>机柜/叶脊拓扑大盘 · 节点池划拨向导<br/>切卡规格一键变更 · RMA 返修工单"]
        Sync["<b>外部采购 / NetBox 底账同步</b><br/>批次采购合同 CapEx / 质保期导入<br/>机柜 U 位 · BMC 地址 · 设计线缆矩阵"]
        UI ~~~ Sync
    end

    subgraph L2 ["<span style='white-space:nowrap'><b>② 大仓智算底座管控核心域（apps/backend/internal/service/cmdb &amp; node）</b></span>"]
        direction LR
        CMDB["<b>五级智算 CMDB 与拓扑对账引擎</b><br/>机房→机柜→SU/交换机→主机→卡/光模块<br/>预期线缆对比实测 LLDP/IB 发现漂移告警"]
        Life["<b>节点七态生命周期与准入守卫</b><br/>对接 DCGM / NCCL 烤机报告签发准入凭证<br/>优雅排水 Draining · 故障封锁 · RMA 复检闭环"]
        Pool["<b>三池划拨与切卡规格原子编排器</b><br/>训练 / 推理 / 潮汐三池污点标签护栏<br/>整卡 ↔ MIG ↔ HAMi vGPU 零负载安全切换"]
        CMDB ~~~ Life ~~~ Pool
    end

    subgraph L3 ["<span style='white-space:nowrap'><b>③ 下游集群声明式同步与跨平台事实输出层</b></span>"]
        direction LR
        Hyper["<b>Volcano HyperNode 拓扑渲染器</b><br/>按对账通过的叶脊层级自动生成<br/>Server-Side Apply 幂等同步集群拓扑树"]
        FinOut["<b>面向 FinOps 平台的成本基线输出</b><br/>输出各逻辑池在役等效卡数、批次折旧<br/>及机柜液冷 PUE 电费小时单价"]
        Hyper ~~~ FinOut
    end

    subgraph L4 ["<span style='white-space:nowrap'><b>④ 底层集群探针与带外管控数据面</b></span>"]
        direction LR
        Probe["<b>NFD / GFD + DCGM + 拓扑采集 DaemonSet</b><br/>上报 GPU UUID、PCIe 带宽、LLDP / ibnetdiscover 邻居"]
        OOB["<b>BMC / Redfish 带外与 GPU Operator</b><br/>带外电源/SEL 日志采集 · MIG Manager 动态重配回执"]
        Probe ~~~ OOB
    end

    L1 ==>|"<span style='white-space:nowrap'>录入预期资产底账与触发池化运维指令</span>"| L2
    L4 -.->|"<span style='white-space:nowrap'>周期上报实测硬件指纹、链路邻居与切卡状态</span>"| L2
    L2 ==>|"<span style='white-space:nowrap'>声明式下发 Node 污点标签、HyperNode 拓扑并输出 TCO 事实</span>"| L3

    classDef c1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef c4 fill:#FFFFFF,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    class UI,Sync c1;
    class CMDB,Life,Pool c2;
    class Hyper,FinOut c3;
    class Probe,OOB c4;

    style L1 fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style L2 fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
    style L3 fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
    style L4 fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.5px,color:#334155;
```

围绕上述分层架构，`cmdb`与`node`模块收敛为**五大核心功能子模块**：

| 核心功能子模块 | 主要职责与关键工程机制 | 上下游契约与治理目标 |
| :---: | :--- | :--- |
| **五级硬件资产台账**<br/>（`cmdb/inventory`） | 建模机房、机柜/液冷`CDU`、可扩展单元（`SU`）/交换机、服务器（含`SN`、`BMC IP`、采购批次`CapEx`与折旧期）及组件级明细（`GPU UUID`、`HCA GUID`、光模块`SN`） | 作为物理硬件唯一事实源，向`finops`模块输出精确到资源池的每小时硬件折旧与电费成本基线 |
| **叶脊拓扑对账与同步**<br/>（`cmdb/topology`） | 比对设计线缆矩阵与节点`LLDP / ibnetdiscover`实测端口邻居，识别跨轨误插与掉卡降速；对账一致后自动编译并同步集群`Volcano HyperNode`资源树 | 根除手工维护`HyperNode YAML`导致的拓扑失真，保障多机训练最小跳数同轨聚拢调度 |
| **烤机准入与生命周期**<br/>（`node/lifecycle`） | 管控节点从库存、装机烤机、在役、排水、故障封锁到`RMA`返修的七态流转；强制校验`DCGM`四级诊断与`NCCL`压测烤机签发凭证方可摘除阻断污点入池 | 严防新上架与`RMA`返修机器“带病跳过复检”混入生产队列炸毁大规模同步训练 |
| **三池与切卡编排器**<br/>（`node/pool`） | 在零活跃占卡负载前提下，原子编排“训练专属池 / 推理专属池 / 潮汐混部池”污点标签，以及整卡、`MIG`物理拆卡与`HAMi vGPU`软切卡模式平滑切换 | 将底层云原生切卡与三池混部调度机制产品化为一键安全操作，消除人工敲命令漏标事故 |
| **带外巡检与换件审计**<br/>（`node/oob-rma`） | 通过受控代理采集`Redfish`电源健康与硬件`SEL`日志；每次`RMA`更换显卡或光模块时自动记录新旧`UUID / SN`变更轨迹并触发重过准入门禁 | 建立完整的硬件故障率（按批次/型号/厂商统计）质量画像，支撑供应商维保索赔 |

## 智算CMDB建模与叶脊拓扑自动对账

![五级智算CMDB建模与叶脊拓扑自动对账：展示机房液冷、SU交换机、服务器财务折旧、GPU与NIC及端口级线缆矩阵五级一体化台账模型，以及5分钟LLDP与IB自动探测、三类拓扑漂移硬拦截与零手工YAML编译Volcano HyperNode闭环](https://johng.cn/assets/images/image-2-5977049bd3bafa096143570a40c79009.webp)

### 五级硬件与财务属性一体化台账模型

传统互联网`CMDB`往往只记到“一台宿主机有多少核`CPU`和多少`GB`内存”；而在千卡智算中心，单台八卡旗舰服务器价值高达两百余万元，内部包含`8`张`GPU`、`4 ~ 6`颗`NVSwitch`、`8`张`400G RDMA`算力网卡、`2`张带内业务网卡及十余支高速光模块，任何一颗组件劣化或插错交换机端口都会造成整机性能塌陷。因此，智算`CMDB`必须下沉至**组件级与端口连接级**，同时内嵌财务批次属性：

| 台账层级 | 核心实体表 | 关键标识与拓扑/财务核心字段 | 核心工程用途 |
| :---: | :--- | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>第 1 层<br/>机房与液冷域</strong></span> | `cmdb_rack` | `dc_code`、`rack_code`、冷板液冷`CDU`回路编号、额定供电功率（如`45kW`）、实测月均`PUE`与综合电价 | 供电与液冷故障爆炸半径定界（防推理多副本同回路集中部署），核算机房电力`OpEx` |
| <span style={{whiteSpace: 'nowrap'}}><strong>第 2 层<br/>单元与交换机</strong></span> | `cmdb_switch` | `su_name`（如`SU-01`）、交换机角色（`Spine / Rail-Leaf-0..7`）、管理`IP`、`IB GUID / MAC`、端口总数 | 构建两层胖树同轨（`Rail-Optimized`）网络骨架，映射`Volcano HyperNode`树非叶子层级 |
| <span style={{whiteSpace: 'nowrap'}}><strong>第 3 层<br/>算力服务器</strong></span> | `cmdb_server` | 资产编号、`chassis_sn`、`bmc_ip`、`k8s_node_name`、**采购合同批次、含税单价、折旧年限（如`48`个月）**、维保到期日、七态生命周期状态 | 串联带外`BMC`、集群`Node`与财务折旧账本，按在役状态动态汇总资源池每小时固定成本 |
| <span style={{whiteSpace: 'nowrap'}}><strong>第 4 层<br/>加速卡与网卡</strong></span> | `cmdb_component` | 组件类型（`GPU / NIC`）、槽位号（`GPU0..7 / NIC0..7`）、硬件`UUID / PCIe BDF`、实测`PCIe`协商速率（如`Gen5 x16`）、归属`NUMA Node`、切卡模式 | 自动发现掉卡、`PCIe`降级（如跌落`Gen4 x8`）或换卡`UUID`变更，驱动精准报修审计 |
| <span style={{whiteSpace: 'nowrap'}}><strong>第 5 层<br/>端口线缆矩阵</strong></span> | `cmdb_cable_link` | 本端`server_id + nic_slot`、光模块`SN`、**预期对端`switch_id + port`（Expected）**、**实测对端（Actual）**、`drift_status` | 自动揪出光纤跨轨插错、端口松动与高频闪断坏光模块 |

### 预期线缆与实测拓扑自动对账及HyperNode同步

在[跨机交换机网络拓扑感知调度实战](https://johng.cn/ai/thousand-gpu-cluster/network-topology-aware-scheduling-volcano-hypernode)中，我们已经了解`Volcano`依靠`HyperNode CRD`表达`集群 → SU 单元 → 叶交换机组 → 计算节点`的亲和距离。在平台工程建设中，绝不能让运维手工编写和维护上百台机器的`HyperNode YAML`，而由大仓`cmdb/topology`模块按以下三步实现**“账实自动对账 → 异常阻断 → 声明式拓扑同步”**：

1. **轻量节点探针周期采集实测连接**：计算节点上的轻量采集探针每`5`分钟读取本机`8`张算力网卡的`RoCE LLDP`邻居交换机名称与端口号（或由`InfiniBand`管理节点执行`ibnetdiscover`解析`HCA GUID ↔ Switch LID/Port`连接图），连同`nvidia-smi -L`实测在位`GPU UUID`列表及`PCIe Link Width/Speed`一并上报控制面。
2. **三类账实漂移（`Drift`）刚性拦截**：控制面将实测数据同`cmdb_cable_link`预期设计表逐项比对——若发现**① 在位卡数少于台账标称值（掉卡）**、**② 任一显卡或网卡`PCIe`协商带宽低于基线**、或**③ 算力网卡`NIC-k`未接入预期的第`k`轨叶交换机（跨轨错连）**，立即将该服务器标记为`TopologyDrift`告警态，禁止签发生产池准入。
3. **`Server-Side Apply`幂等编译`Volcano HyperNode`树**：针对所有处于`Ready`在役态且拓扑对账`100%`吻合的节点，控制面`master_only`后台协程按`SU`与`Leaf`归属关系自动聚合并通过`Server-Side Apply`幂等调谐目标集群的`HyperNode`对象；当某台节点进入`RMA`下架或新增扩容一个`32`节点`SU`时，集群拓扑调度树在数秒内全自动收敛，无需人工触碰一行`YAML`。

## 节点七态生命周期与RMA运维闭环

![节点七态生命周期与RMA运维防呆闭环：完整呈现Inventory、Provisioning、Ready、Draining、Quarantined、RMA与Retired七态流转与严禁RMA直回Ready红线，概括出生即加锁、RMA强制重烤机验收与FinOps在役成本池边界三大铁律](https://johng.cn/assets/images/image-3-71757408a9ad2777365880302ac0af32.webp)

为了把[千卡裸金属批量交付与装机实战](https://johng.cn/ai/thousand-gpu-cluster/bare-metal-provisioning-architecture-and-os-baseline-practice)和[千卡裸金属准入烤机与验收SOP](https://johng.cn/ai/thousand-gpu-cluster/bare-metal-burn-in-dcgm-and-nccl-acceptance-sop)确立的装机烤机门禁，与后续线上硬件故障自动隔离机制无缝衔接成闭环，平台为每台算力服务器定义了严格的**七态生命周期状态机**，任何状态跃迁均绑定平台自动化校验与集群污点动作：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#64748B", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#94A3B8", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "fontSize": "16px"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 28, "rankSpacing": 42, "padding": 14, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart LR
    Inv("<b>01 · Inventory</b><br/>库房建档<br/>登记 SN / CapEx<br/><i>未投产 · 不计分摊</i>")
    Prov("<b>02 · Provisioning</b><br/>装机与复检准入<br/>默认初始化阻断污点<br/><i>Taint-on-Birth</i>")

    subgraph ActivePool ["<span style='white-space:nowrap'><b>FinOps 在役成本分摊池（统一计入集群 / 资源池硬件折旧基线 · 倒逼压缩 RMA MTTR）</b></span>"]
        direction LR
        Ready("<b>03 · Ready</b><br/>正式服役<br/>拓扑 100% 吻合<br/>注入三池与切卡标签")
        Drain("<b>04 · Draining</b><br/>优雅排水<br/>Cordon 封锁新调度<br/>等待排空 / 切池切卡")
        Quar("<b>05 · Quarantined</b><br/>故障隔离<br/>自动打隔离污点拦截<br/>保留现场日志定界")
        RMA("<b>06 · RMA</b><br/>硬件返修<br/>排空后带外下电报修<br/>换件 UUID / SN 审计")

        Ready -->|"计划维护<br/>切池切卡"| Drain
        Drain -->|"维护 / 切卡<br/>变更完成"| Ready
        Ready -->|"致命 Xid / 掉卡<br/>双比特 ECC"| Quar
        Quar -->|"确认坏件<br/>带外报修"| RMA
        RMA -.-x|"<b>✕ 严禁直回 Ready</b>"| Ready
    end

    Ret("<b>07 · Retired</b><br/>报废核销<br/>移出在役分摊池<br/><i>资产终态销账</i>")

    Inv ==>|"上架加电<br/>自动装机"| Prov
    Prov ==>|"对账 + 72h/复检<br/>烤机 PASS 准入"| Ready
    RMA ==>|"<b>换件上电 · 更新 UUID 审计</b><br/><b>强制重走拓扑与烤机复检</b>"| Prov
    Drain -->|"过保下架<br/>报废核销"| Ret
    RMA -->|"无法修复<br/>报废核销"| Ret

    classDef invCls fill:#F8FAFC,stroke:#64748B,stroke-width:1.6px,color:#0F172A;
    classDef provCls fill:#EFF6FF,stroke:#2563EB,stroke-width:1.8px,color:#0F172A;
    classDef readyCls fill:#ECFDF5,stroke:#059669,stroke-width:2.4px,color:#0F172A;
    classDef drainCls fill:#FFFBEB,stroke:#D97706,stroke-width:1.6px,color:#0F172A;
    classDef quarCls fill:#FFF7ED,stroke:#EA580C,stroke-width:1.6px,color:#0F172A;
    classDef rmaCls fill:#FEF2F2,stroke:#DC2626,stroke-width:1.8px,color:#0F172A;
    classDef retCls fill:#F1F5F9,stroke:#64748B,stroke-width:1.6px,stroke-dasharray:5 3,color:#334155;

    class Inv invCls;
    class Prov provCls;
    class Ready readyCls;
    class Drain drainCls;
    class Quar quarCls;
    class RMA rmaCls;
    class Ret retCls;

    style ActivePool fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,stroke-dasharray:6 4,color:#334155;

    linkStyle 0 stroke:#D97706,stroke-width:1.6px,color:#B45309
    linkStyle 1 stroke:#059669,stroke-width:1.6px,color:#047857
    linkStyle 2 stroke:#EA580C,stroke-width:1.8px,color:#C2410C
    linkStyle 3 stroke:#DC2626,stroke-width:1.8px,color:#B91C1C
    linkStyle 4 stroke:#DC2626,stroke-width:1.8px,stroke-dasharray:6 4,color:#DC2626
    linkStyle 5 stroke:#2563EB,stroke-width:2.2px,color:#1D4ED8
    linkStyle 6 stroke:#059669,stroke-width:2.4px,color:#047857
    linkStyle 7 stroke:#2563EB,stroke-width:2.4px,color:#1D4ED8
    linkStyle 8 stroke:#64748B,stroke-width:1.5px,color:#475569
    linkStyle 9 stroke:#64748B,stroke-width:1.5px,color:#475569
```

在工程落地上，该状态机严守**三条生产防呆铁律**：

- **默认阻断污点出生（`Taint-on-Birth`）**：新装机或重装系统加入`Kubernetes`集群的节点，在`Kubelet`启动参数中默认携带`ai.platform/unverified=true:NoSchedule`初始化阻断污点；未经`CMDB`核验拓扑对账无漂移且关联有效烤机通过报告（`BurnInReport=PASSED`），任何业务队列`Pod`均无法落入该节点。
- **`RMA`返修严禁走捷径直回`Ready`**：从`RMA`换件恢复上电的机器，状态机**只允许回退至`Provisioning`态**而禁止直接跃迁至`Ready`！控制面自动比对换件前后`GPU UUID / 光模块 SN`生成硬件更换审计记录，并强制跑通短周期`DCGM Level-3`诊断、满载冷板温差核验与跨机`NCCL AllReduce`线速复检，确认`100%`达标后方可重新解锁入池。
- **在役态联动`FinOps`成本池边界**：处于`Inventory`（未投产）与`Retired`（已报废）的设备不计入业务部门算力分摊底账；处于`Ready`、`Draining`、`Quarantined`与短期`RMA`的机房投产设备统一按归属集群/资源池核算硬件折旧基线，倒逼运维团队压缩`RMA`平均修复时长（`MTTR`）以提升整池有效可售卡时率。

## 三池动态划拨与切卡规格声明式编排

![三池动态划拨与切卡规格四步原子编排：展示训练、推理、混部三池与整卡、MIG、HAMi软切卡正交矩阵及活跃进程重置MIG死锁风险，拆解封锁零负载校验、排他切卡标签下发、180秒硬件调谐回执与池污点换挡解锁四步SSA事务](https://johng.cn/assets/images/image-4-21770ca8f94037f3b9e6944e4fd85248.webp)

在[训推一体资源池混部架构设计](https://johng.cn/ai/thousand-gpu-cluster/unified-training-inference-pool-taint-and-affinity-design)与[GPU虚拟化切分与动态资源分配](https://johng.cn/ai/thousand-gpu-cluster/cloud-native-infrastructure/gpu-virtualization-and-dra)系列篇章中，我们确立了**训练专属池（`training`）、推理专属池（`inference`）、弹性潮汐混部池（`hybrid`）**三池污点隔离模型，以及**整卡独占（`full`）、硬件物理拆卡（`mig`）、用户态软切卡（`hami-vgpu`）**三种单机资源供给形态。

在平台日常运营中，随着大模型研发进入冲刺期或线上大促推理扩容，管理员经常需要在控制台成批调整节点池归属与切卡规格。由于开启或变更`NVIDIA MIG`档位需要重置`GPU`引擎（若卡上仍有运行中的`CUDA`进程或残留`NVML`句柄会导致切换失败甚至节点假死），大仓`node/pool`模块将池化与切卡变更封装为**四步原子安全编排事务**：

| 编排步骤 | 控制面自动化核验与声明式调谐动作 | 异常拦截与回滚保障 |
| :---: | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>第一步：<br/>封锁与零活跃占卡核验</strong></span> | 先对目标节点执行`Cordon`并注入临时变更锁污点`ai.platform/reconfiguring=true:NoSchedule`；通过控制面裁剪版`Informer`实时核验节点上所有非`DaemonSet`业务`Pod`的占卡数为`0` | 若仍存在运行中的训练或推理`Pod`，自动转入`Draining`等待排空（长训节点默认拒绝强制驱逐并提示管理员更换空闲机器） |
| <span style={{whiteSpace: 'nowrap'}}><strong>第二步：<br/>切卡引擎排他标签切换</strong></span> | 按目标池切卡模式清理旧标签并原子打上排他驱动标签：<br/>• 切`MIG`池：设置`nvidia.com/mig.config=<profile>`并标记禁用`HAMi`调度；<br/>• 切`HAMi`软切卡池：若原为`MIG`则先置`all-disabled`还原整卡，再打上`gpu=on`开启`HAMi`接管；<br/>• 切整卡训练池：确保`MIG`关闭且移除软切卡标签 | 绝不允许同一台宿主机同时开启`HAMi`软劫持与底层硬件重配，彻底杜绝双层虚拟化冲突 |
| <span style={{whiteSpace: 'nowrap'}}><strong>第三步：<br/>阻塞校验硬件重配回执</strong></span> | 若涉及`MIG`档位变更，后台调谐协程通过`Informer`监听节点标签回执，阻塞等待`GPU Operator MIG Manager`上报`nvidia.com/mig.config.state=success`且可分配资源容量刷新就绪 | 若超时（如`180s`）或返回`failed`（常见于宿主机监控进程残留占用句柄），立即中止入池、保留封锁污点并推送排障告警 |
| <span style={{whiteSpace: 'nowrap'}}><strong>第四步：<br/>切换三池污点并解锁入池</strong></span> | 原子替换目标三池业务角色标签与专属污点（如`ai.platform/pool=inference:NoSchedule`），更新`CMDB`节点池账本（同步通知`FinOps`平台自下一`5`分钟时间桶起按新池记账），最后摘除临时`reconfiguring`锁并`Uncordon`放行 | 全程采用`Kubernetes Server-Side Apply`指定独立`fieldManager`管理平台专属标签与污点，绝不误覆盖`NFD`或网络组件维护的原生标签 |

## 关键模块核心代码参考实现

下面给出大仓`apps/backend/internal/service/node`模块中，基于`Go 1.24+`、[`GoFrame v2`](https://github.com/gogf/gf)与[`client-go`](https://github.com/kubernetes/client-go) `Server-Side Apply`实现**节点烤机拓扑双门禁准入（`AdmitNodeToPool`）**以及**零负载安全切池与切卡规格编排（`SwitchNodePoolAndSliceMode`）**的核心`Go`参考代码：

```go
// apps/backend/internal/service/node/pool_lifecycle_ref.go —— 节点准入双门禁与三池/切卡规格安全切换参考示例
package node

import (
	"context"
	"fmt"
	"time"

	"github.com/gogf/gf/v2/errors/gerror"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	corev1apply "k8s.io/client-go/applyconfigurations/core/v1"
	"k8s.io/client-go/kubernetes"
)

type PoolRole string  // training | inference | hybrid
type SliceMode string // full | mig | hami

const (
	PoolTraining  PoolRole = "training"
	PoolInference PoolRole = "inference"
	PoolHybrid    PoolRole = "hybrid"

	SliceFull SliceMode = "full"
	SliceMIG  SliceMode = "mig"
	SliceHAMi SliceMode = "hami"

	fieldMgrPlatformPool = "ai-platform-node-pool-controller"
	taintKeyUnverified   = "ai.platform/unverified"
	taintKeyReconfig     = "ai.platform/reconfiguring"
	taintKeyPoolRole     = "ai.platform/pool"
)

// ServerHardwareFact 由大仓 cmdb 模块提供的单机硬件对账与烤机验收事实摘要
type ServerHardwareFact struct {
	ClusterID       string
	NodeName        string
	LifecycleState  string // Inventory | Provisioning | Ready | Draining | Quarantined | RMA | Retired
	TopologyMatched bool   // LLDP / IB 叶脊端口与在位 GPU UUID 是否 100% 匹配设计底账
	BurnInPassed    bool   // 最近一次上架或 RMA 复检 DCGM Level-3 + NCCL 烤机报告是否通过
}

type TargetPoolSpec struct {
	Role       PoolRole  // 目标三池角色：training / inference / hybrid
	Slice      SliceMode // 目标切卡形态：full / mig / hami
	MIGProfile string    // 当 Slice == "mig" 时必填，如 "all-1g.10gb" 或 "custom-mixed"
}

type WorkloadInspector interface {
	CountActiveGPUWorkloadsOnNode(ctx context.Context, clusterID, nodeName string) (int, error)
}

// AdmitNodeToPool 执行上架或 RMA 返修节点入池硬门禁：拓扑对账与烤机复检缺一不可
func AdmitNodeToPool(
	ctx context.Context, kubeCli kubernetes.Interface, inspector WorkloadInspector,
	fact ServerHardwareFact, spec TargetPoolSpec,
) error {
	if fact.LifecycleState != "Provisioning" {
		return gerror.Newf("节点 %s 当前状态为 %s，仅 Provisioning 态节点允许执行准入入池", fact.NodeName, fact.LifecycleState)
	}
	if !fact.TopologyMatched {
		return gerror.Newf("准入门禁拦截：节点 %s 存在叶脊线缆跨轨错连、PCIe 降速或掉卡漂移，请先修正物理连线", fact.NodeName)
	}
	if !fact.BurnInPassed {
		return gerror.Newf("准入门禁拦截：节点 %s 尚未关联通过的 DCGM/NCCL 烤机或 RMA 复检报告", fact.NodeName)
	}
	return SwitchNodePoolAndSliceMode(ctx, kubeCli, inspector, fact.ClusterID, fact.NodeName, spec)
}

// SwitchNodePoolAndSliceMode 在零活跃占卡负载保护下，原子切换节点三池污点与整卡/MIG/HAMi 切卡规格
func SwitchNodePoolAndSliceMode(
	ctx context.Context, kubeCli kubernetes.Interface, inspector WorkloadInspector,
	clusterID, nodeName string, spec TargetPoolSpec,
) error {
	if spec.Slice == SliceMIG && spec.MIGProfile == "" {
		return gerror.New("切换为 MIG 物理拆卡模式时必须指定有效的 mig.config 规格名称")
	}

	// 1. 先核验节点当前无活跃占卡业务 Pod，严防在运行期重置 MIG 导致驱动死锁或误杀长训任务
	activeCnt, err := inspector.CountActiveGPUWorkloadsOnNode(ctx, clusterID, nodeName)
	if err != nil {
		return gerror.Wrap(err, "check active gpu workloads")
	}
	if activeCnt > 0 {
		return gerror.Newf("节点 %s 仍有 %d 个活跃占卡任务，请先执行优雅排水（Draining）待归零后再切换", nodeName, activeCnt)
	}

	// 2. 施加临时 reconfiguring 封锁污点，防止切卡中途被调度器塞入新任务
	lockApply := corev1apply.Node(nodeName).
		WithSpec(corev1apply.NodeSpec().
			WithUnschedulable(true).
			WithTaints(corev1apply.Taint().
				WithKey(taintKeyReconfig).WithValue("true").WithEffect(corev1.TaintEffectNoSchedule)))
	if _, err := kubeCli.CoreV1().Nodes().Apply(ctx, lockApply, metav1.ApplyOptions{
		FieldManager: fieldMgrPlatformPool, Force: true,
	}); err != nil {
		return gerror.Wrap(err, "lock node before reconfiguring")
	}

	// 3. 组装目标切卡排他标签（确保 MIG 与 HAMi 软切卡严格互斥）
	migTarget := "all-disabled"
	hamiFlag := "off"
	switch spec.Slice {
	case SliceMIG:
		migTarget = spec.MIGProfile
	case SliceHAMi:
		hamiFlag = "on"
	}
	sliceLabels := map[string]string{
		"ai.platform/pool-role":  string(spec.Role),
		"ai.platform/slice-mode": string(spec.Slice),
		"nvidia.com/mig.config":  migTarget,
		"gpu":                    hamiFlag, // HAMi 默认识别 gpu=on 标签接管软切卡调度
	}
	if _, err := kubeCli.CoreV1().Nodes().Apply(ctx, corev1apply.Node(nodeName).WithLabels(sliceLabels), metav1.ApplyOptions{
		FieldManager: fieldMgrPlatformPool, Force: true,
	}); err != nil {
		return gerror.Wrap(err, "apply slice mode labels")
	}

	// 4. 若涉及 MIG 规格启用或还原，轮询等待 GPU Operator MIG Manager 完成底层硬件重配回执
	if err := waitMIGReconcileSuccess(ctx, kubeCli, nodeName, migTarget, 3*time.Minute); err != nil {
		return err
	}

	// 5. 组装最终三池业务护栏污点（training / inference 专属池施加对应 NoSchedule 污点，hybrid 混部池保持开放供软亲和溢出），
	// 同时清除出生未验收污点与临时变更锁污点并恢复可调度状态（Uncordon）
	var finalTaints []*corev1apply.TaintApplyConfiguration
	if spec.Role == PoolTraining || spec.Role == PoolInference {
		finalTaints = append(finalTaints, corev1apply.Taint().
			WithKey(taintKeyPoolRole).
			WithValue(string(spec.Role)).
			WithEffect(corev1.TaintEffectNoSchedule))
	}
	unlockApply := corev1apply.Node(nodeName).
		WithLabels(sliceLabels).
		WithSpec(corev1apply.NodeSpec().
			WithUnschedulable(false).
			WithTaints(finalTaints...))
	_, err = kubeCli.CoreV1().Nodes().Apply(ctx, unlockApply, metav1.ApplyOptions{
		FieldManager: fieldMgrPlatformPool, Force: true,
	})
	return gerror.Wrap(err, "finalize node pool admission and unlock")
}

func waitMIGReconcileSuccess(ctx context.Context, cli kubernetes.Interface, nodeName, expected string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		node, err := cli.CoreV1().Nodes().Get(ctx, nodeName, metav1.GetOptions{})
		if err != nil {
			return gerror.Wrap(err, "get node mig state")
		}
		curCfg := node.Labels["nvidia.com/mig.config"]
		state := node.Labels["nvidia.com/mig.config.state"]
		if curCfg == expected && (state == "success" || (expected == "all-disabled" && state == "")) {
			return nil
		}
		if state == "failed" {
			return fmt.Errorf("节点 %s MIG 重配失败 (target=%s)，请排查宿主机残留 NVML/CUDA 占用进程", nodeName, expected)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(3 * time.Second):
		}
	}
	return fmt.Errorf("等待节点 %s MIG 规格 (%s) 重配回执超时", nodeName, expected)
}
```

## 总结

建设智算硬件资产台账（`CMDB`）与节点资源池管控平台，是将底层物理硬件交付和云原生算力调度能力转化为**可审计、防误操、可核算的企业级算力底座管控面**的核心枢纽：

1. **严守三权分立边界，筑牢五级硬件与拓扑唯一事实源**：将机房液冷、叶脊交换机、服务器批次`CapEx`折旧以及卡/光模块明细统一收口至大仓`cmdb`模块，同软件数字制品资产平台严格解耦，并通过`LLDP / IB`实测自动对账驱动`Volcano HyperNode`拓扑树零手工收敛。
2. **以七态生命周期与双门禁守卫终结“带病入池”**：新装机默认携带阻断污点出生，`RMA`换件返修强制退回`Provisioning`重走拓扑对账与`DCGM / NCCL`复检双门禁，并同步联动`FinOps`在役折旧成本池边界。
3. **将三池划拨与异构切卡固化为四步原子编排事务**：基于零活跃占卡前置核验、临时锁污点、`MIG / HAMi`互斥标签切换回执确认与`Server-Side Apply`独立字段归属管理，彻底消除人工敲命令改池切卡引发的驱动死锁与生产误伤。

## 参考资料

- [NetBox: The Premier Open Source Data Center Infrastructure Management (DCIM) & IPAM](https://github.com/netbox-community/netbox)
- [Kubernetes SIGs Node Feature Discovery (NFD) Architecture & Labels](https://github.com/kubernetes-sigs/node-feature-discovery)
- [NVIDIA GPU Operator: Dynamic MIG Manager & Node Configuration Guide](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-operator-mig.html)
- [NVIDIA Data Center GPU Manager (DCGM) Diagnostics & Health Telemetry](https://github.com/NVIDIA/DCGM)
- [CNCF Volcano HyperNode: Network Topology-Aware Scheduling Documentation](https://volcano.sh/en/docs/network_topology_aware_scheduling/)
- [CNCF HAMi: Heterogeneous AI Computing Virtualization Middleware on Kubernetes](https://github.com/Project-HAMi/HAMi)
- [DMTF Redfish: Scalable Platforms Management API Specification](https://www.dmtf.org/standards/redfish)
- [Kubernetes Server-Side Apply & Field Management Official Documentation](https://kubernetes.io/docs/reference/using-api/server-side-apply/)
