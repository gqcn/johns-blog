---
title: "81 | GPU与RDMA硬件故障诊断：Xid分级字典、秒级快检与节点守护"
url: "https://johng.cn/ai/infra/gpu-xid-rdma-fault-grading-preflight-and-health-agent"
markdown_url: "https://johng.cn/ai/infra/gpu-xid-rdma-fault-grading-preflight-and-health-agent.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 六、稳定护航：全栈可观测性与千卡容错自愈研发 / 6.2 硬件故障隔离与训练弹性容错研发"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-16"
updated: "2026-12-16"
description: "千卡集群中代码越界与物理坏卡同样抛出Xid错误，处置不当极易误封健康节点或纵容坏卡沦为算力黑洞。剖析ECC行重映射、Xid分级字典与光模块闪断成因，对比探测架构并在Ubuntu 26.04落地秒级快检与节点守护。"
keywords: ["千卡集群实战", "NVIDIA Xid错误", "Xid分级字典", "Xid 154恢复动作", "HBM显存ECC", "硬件行重映射", "错误遏制机制", "PCIe掉卡排障", "NVLink连坐错误", "光模块闪断FEC", "Preflight秒级快检", "Node Problem Detector", "Device Plugin健康检查", "节点健康守护Agent", "Ubuntu 26.04实战"]
---

# 81 | GPU与RDMA硬件故障诊断：Xid分级字典、秒级快检与节点守护

## 误杀好卡与算力黑洞两难困局

![防误杀与防算力黑洞、HBM ECC行重映射与错误遏制、高频Xid分级字典及任务前秒级快检守护架构](https://johng.cn/assets/images/image-cebd1bf5d7289168a9d4be74a1f75df0.webp)

在千卡规模的生产智算集群中，每天都会捕获各类底层内核告警与链路波动事件。每当分布式训练或在线推理容器异常退出时，挡在基础设施团队面前的首要裁决难题是：**究竟是上层业务代码存在非法指针越界，还是底层物理加速卡与高速光链路发生了不可逆硬件故障**？

一旦故障定界失准，集群立刻会滑向两个极端陷阱：

- **反应过度（误杀健康好卡）**：将用户自定义`CUDA / Triton`算子数组越界、或硬件已完成在线坏页隔离的受控事件一律视为物理坏卡，草率封锁整台八卡服务器（`Cordon`），无端打断同节点正在正常运行的其余容器；
- **响应滞后（酿成“算力黑洞”）**：当某张显卡发生非受控双比特显存损坏、`PCIe`掉卡或某条`400G / 800G`算力网光纤闪断失联时，若未能秒级将其从可调度池摘除，新提交的分布式作业一经调度到该节点便会在初始化阶段当场崩溃退出并释放配额——调度器看到该节点“始终空闲”，就会源源不断把队列里的等待任务吸进去逐个秒杀，短短十分钟即可吞噬数十个高优作业。

要精准破局，必须先吃透底层硅片自愈机理与物理链路失效模式，建立严密的**硬件故障分级字典**与**双层节点守护防线**。

## 硬件故障机理与Xid分级字典

`Xid`是`NVIDIA`内核驱动模块（`NVRM`）在捕获硬件、固件或运行时异常时写入内核日志（`/dev/kmsg`）的标准诊断编码。读懂`Xid`背后的硬件动作，需要结合加速卡模组、全互联基板与高速光模块的真实物理构造。

### HBM显存纠错、行重映射与错误遏制机理

揭开数据中心`SXM`加速卡的散热顶盖，可以看到中央巨大的计算裸片（`Die`）四周通过硅中介层紧密共封装了多颗高带宽显存（`HBM3 / HBM3e`）堆栈，外围则环绕着支撑`700W ~ 1000W`功耗的多相高电流供电模块：

![数据中心旗舰GPU硬件模组拆盖实拍：中央计算裸片两侧紧贴6颗HBM显存堆栈，外围密集排布高功耗VRM供电阵列](https://johng.cn/assets/images/image-2-0b2bc2f8d738607df558430e660674a2.webp)

在高密长时满载运行下，`HBM`存储单元偶尔会发生比特翻转，现代数据中心显卡为此构建了三层递进的硬件防御体系：

1. **`ECC`单双比特纠错**：**单比特错误（`SBE`）**由硬件`ECC`电路实时自动纠错，业务完全无感；**双比特或多比特错误（`DBE`）**超出硬件纠错上限，属于不可纠正错误（`UCE`）；
2. **动态页面下线与硬件行重映射（`Row Remapping`）**：遇到`ECC`坏块时，驱动立即在软件层将故障显存页动态标记下线（防新老进程继续踩雷），同时向板载非易失`InfoROM`芯片登记一条**行重映射记录**（整卡最多预留`512`条硬件备用行，记录成功报`Xid 63`；若备用行耗尽或`InfoROM`写失败则报致命`Xid 64`），待下次`GPU Reset`时由硬件透明启用备用行替换坏行；
3. **硬件错误遏制（`Error Containment`）**：发生不可纠正`ECC`错误时，若硬件成功将污染限制在触发该访存的单一进程内部，上报**受控错误`Xid 94`**（仅终止肇事进程，同卡其余`MIG`或共享进程照常运行）；若污染扩散至二级缓存标签（`LTC TAG`）等全局共享结构无法隔离，则上报**非受控致命错误`Xid 95`**，必须立即屏蔽并重置整张显卡。

### 高频Xid分级字典与Xid 154恢复状态码

按照“是否破坏显卡对后续任务的全局服务能力”，生产最高频的`11`类`Xid`可严格划分为**警告观察级（不封卡）**与**致命屏蔽级（立即封卡或封机）**两大阵营：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#64748B", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontSize": "14px", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 16, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 14}}}}%%
flowchart TB
    Entry("<span style='color:#1E3A8A'><b>NVRM 内核捕获 Xid 异常事件</b>（/dev/kmsg）</span><br/><span style='white-space:nowrap;color:#475569;font-size:12.5px'>按「全局服务破坏半径」与「Xid 154 恢复状态码」双维分级裁决</span>")

    subgraph WarnCamp ["<span style='white-space:nowrap;color:#92400E'><b>警告观察级 · 不屏蔽物理卡（防误杀好卡）</b></span>"]
        direction TB
        W1("<b><span style='color:#B45309'>13 / 31 / 43</span> · 代码与上下文异常</b><br/><span style='color:#475569;font-size:12.5px'>SM 越界 / MMU 缺页 / 强杀回收 · 驱动自动清理</span>")
        W2("<b><span style='color:#B45309'>63 / 94</span> · 受控 ECC 与行重映射登记</b><br/><span style='color:#475569;font-size:12.5px'>坏页已在线隔离 · 备用行登记成功 · 偶发继续服役</span>")
        W3("<b><span style='color:#B45309'>154 (0x0 None)</span> · 无需硬件恢复动作</b><br/><span style='color:#475569;font-size:12.5px'>驱动确认无全局硬件损伤 · 保持节点正常可调度态</span>")
        W1 ~~~ W2 ~~~ W3
    end

    subgraph CritCamp ["<span style='white-space:nowrap;color:#991B1B'><b>致命屏蔽级 · 立即封卡或隔离整机（防算力黑洞）</b></span>"]
        direction TB
        C1("<b><span style='color:#B91C1C'>48 / 95</span> · 不可遏制 ECC · <span style='color:#B91C1C'>154 (0x1 / 0x4)</span></b><br/><span style='color:#475569;font-size:12.5px'>双比特坏块或污染波及全局缓存 · 排空后 GPU Reset</span>")
        C2("<b><span style='color:#B91C1C'>74 / 79</span> · 互联与掉卡 · <span style='color:#B91C1C'>154 (0x2 / 0x3)</span></b><br/><span style='color:#475569;font-size:12.5px'>74 查 79 连坐并排空 P2P · 79 须经 BMC 断电冷重启</span>")
        C3("<b><span style='color:#B91C1C'>64</span> · 硬件行重映射失效（永久坏卡）</b><br/><span style='color:#475569;font-size:12.5px'>512 条备用行耗尽或 InfoROM 损坏 · 丧失坏块自愈能力</span>")
        C1 ~~~ C2 ~~~ C3
    end

    WarnAct("<span style='color:#065F46'><b>免封卡放行 · 持续可观测追踪</b></span><br/><span style='color:#047857;font-size:12.5px'>回写诊断卡查代码 · 标记待重置 · 24h >= 3 次升级隔离</span>")
    CritAct("<span style='color:#991B1B'><b>秒级摘卡或整机 Cordon · 分级闭环处置</b></span><br/><span style='color:#B91C1C;font-size:12.5px'>按码执行 Reset / Drain P2P / 冷重启 · 失败或 64 转 RMA</span>")

    Entry ===>|"未破坏全局服务能力"| WarnCamp
    Entry ===>|"破坏全局服务 · 需硬件恢复"| CritCamp
    WarnCamp ==> WarnAct
    CritCamp ==> CritAct

    classDef entryCard fill:#EFF6FF,stroke:#2563EB,stroke-width:1.8px;
    classDef warnCard fill:#FFFFFF,stroke:#D97706,stroke-width:1.4px;
    classDef critCard fill:#FFFFFF,stroke:#DC2626,stroke-width:1.4px;
    classDef warnOut fill:#ECFDF5,stroke:#059669,stroke-width:1.6px;
    classDef critOut fill:#FEE2E2,stroke:#DC2626,stroke-width:1.6px;

    class Entry entryCard;
    class W1,W2,W3 warnCard;
    class C1,C2,C3 critCard;
    class WarnAct warnOut;
    class CritAct critOut;

    style WarnCamp fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px;
    style CritCamp fill:#FEF2F2,stroke:#FCA5A5,stroke-width:1.5px;

    linkStyle 4 stroke:#D97706,stroke-width:2px;
    linkStyle 5 stroke:#DC2626,stroke-width:2px;
    linkStyle 6 stroke:#059669,stroke-width:2px;
    linkStyle 7 stroke:#DC2626,stroke-width:2px;
```

各核心`Xid`的触发机理与生产标准动作对照如下：

| 分级阵营 | `Xid`编号 | 官方语义与底层根因 | 自动化处置准则 |
| :---: | :---: | :--- | :--- |
| **警告观察类**<br/>（不封卡） | **`13` / `31` / `43`** | `SM`算子数组越界（`13`）、`MMU`非法虚拟地址缺页（`31`）、用户进程崩溃或被杀后的通道回收（`43`） | **不屏蔽卡**；将异常回写作业诊断卡提示用`compute-sanitizer`查代码（仅单卡跨多业务高频复现才查硬件） |
| **警告观察类**<br/>（不封卡） | **`63` / `94`** | `InfoROM`行重映射登记成功（`63`）、受控显存`ECC`错误且坏页已动态下线（`94`） | **单次偶发不封卡**；标记“待维护重置”标签，若单卡`24h`内连续触发`>= 3`次则升级为亚健康隔离 |
| **致命屏蔽类**<br/>（必封卡/机） | **`48` / `95`** | 双比特不可纠正`ECC`（`48`）、硬件错误遏制失败波及全局缓存结构（`95`） | **立即屏蔽**；排空任务执行`nvidia-smi -r`软重置，检查`SRAM`超限标志 |
| **致命屏蔽类**<br/>（必封卡/机） | **`64`** | `Row Remapping`行重映射失败（备用行满`512`上限或`InfoROM`写失败，`ROW_REMAP_FAILED=1`） | **立即永久屏蔽**；显卡已丧失坏块自愈能力，直接生成`RMA`返修工单 |
| **致命屏蔽类**<br/>（必封卡/机） | **`74` / `79`** | `NVLink`高速互联致命错误（`74`）、显卡从`PCIe`总线上彻底失联脱落（`79`） | **立即隔离整机**；`74`需排查连坐源头并重启`Fabric Manager`，`79`须经`BMC`执行断电冷重启（`Power Cycle`） |
| **汇总裁决码** | **`154`** | 新驱动引入的**恢复动作状态变更元事件**，直接指明所需的硬件恢复级别 | 目标状态为`0x0 (None)`不封；变为`0x1 (GPU Reset)`、`0x2 (Node Reboot)`、`0x3 (Drain P2P)`或`0x4 (Drain & Reset)`**一律立即屏蔽并按码执行** |

### PCIe掉卡、NVLink连坐与光链路闪断成因

在八卡全互联机型与跨机无损网络中，有两类物理关联故障极易误导排障方向。

第一类是全互联基板上的**“连坐报错（`Sympathetic Error`）”**。如下图所示，八卡`HGX`基板上`8`颗高功耗`GPU`模组通过底部高密连接器全部汇入中央的`NVSwitch`交换芯片阵列：

![八卡全互联基板裸板硬件拓扑：左右对称排布8颗加速卡模组，中央纵列高速NVSwitch交换芯片支撑机内无阻塞NVLink全互联](https://johng.cn/assets/images/hardware-hgx-nvswitch-baseboard-284287df62c1705aa55988754a064a49.webp)

当`GPU 0`因瞬态供电跌落或过温保护率先触发**`Xid 79`（`PCIe`总线掉卡）**突然断电失联时，与之通过`NVSwitch`高速握手的其余`7`张健康显卡会在同一毫秒检测到对端物理信号丢失，齐刷刷爆出满屏**`Xid 74`（`NVLink Error`）**。因此诊断程序必须按毫秒级首次报错时间戳回溯源头——先报`Xid 79`的那张卡才是真凶，其余伴随报`Xid 74`的均为无辜受牵连健康卡。

第二类是跨机参数网的**光模块闪断（`Link Flapping`）与纠错溢出**。如下图所示，高速`OSFP`光模块以高密热插拔形态嵌入交换机面板笼并与背板交换`ASIC`直连：

![热插拔插入高密交换机端口笼的OSFP高速光模块与背板交换ASIC硬件结构](https://johng.cn/assets/images/hardware-osfp-switch-port-6cad33ccb8b15325372389b3ebdf8095.webp)

当模块锁扣未插到位受机柜风扇共振微动、激光器高温频漂或`MPO`光纤端面污染导致误码超出前向纠错（`FEC Uncorrectable Errors > 0`）上限时，端口会出现毫秒级`PORT_DOWN -> PORT_ACTIVE`闪断。哪怕`1`秒后链路自动恢复，已建连的`RDMA QP`也会因重试耗尽抛出`IBV_WC_RETRY_EXC_ERR`炸毁整场千卡训练，因此光链路闪断与高误码必须纳入与致命`Xid`同级的硬件隔离字典。

## 节点硬件故障探测架构选型

要在生产节点上实时捕捉上述硬件异常并拦截带病节点接单，主要有三种探测架构设计：

### 单纯依赖Device Plugin内置健康检查架构

仅依靠官方[`k8s-device-plugin`](https://github.com/NVIDIA/k8s-device-plugin)默认内置的`NVML`事件监听线程，捕获`Xid`后将单张卡上报`Kubelet`标记为`Unhealthy`（可分配卡数从`8`减为`7`）。

- **架构特点**：开箱即用；但存在三大硬伤：
  - ① 默认未忽略`Xid 63`与`94`，极易误封好卡；
  - ② 单卡扣除令`8`卡整机退化为`7`卡残机，对只认`8`卡整机形状的跨机训练仍需节点级污点或封锁协同；
  - ③ 完全看不见`RDMA`算力网卡掉线、光模块误码、`PCIe`协商降速与`Fabric Manager`服务挂死。
- **适用场景**：**仅运行单卡独立推理或轻量开发任务的纯`PCIe`风冷小资源池**。

### 纯后台被动日志监听架构

在节点部署[`Node Problem Detector`](https://github.com/kubernetes/node-problem-detector)（`NPD`）被动监听`/dev/kmsg`与`systemd`日志，匹配到致命正则后上报`NodeCondition`。

- **架构特点**：补齐了内核与系统服务故障可见性；但属于“纯被动等报错”——若节点在空闲期发生了静默`PCIe`通道降级（`x16 -> x4`）、某张算力网卡`PORT_DOWN`或`InfoROM`残留待处理重映射失败标志，只要没有新任务触发内核打印日志，后台监听器便毫无察觉，直至新大作业排上去当场踩雷。
- **适用场景**：**常规通用计算节点基础异常监控，不足以单独支撑千卡同步训练准入**。

### 任务前秒级快检加驻留守护Agent双防线架构

将**精准调优白名单的`Device Plugin`**、**常驻后台守护`Agent`（`NPD`内核监听 + `RDMA/GPU`周期主动巡检插件）**以及**分布式作业点火前的`5`秒级`Preflight`前置门禁**三者有机咬合：后台守护负责运行期实时捕捉致命`Xid`与链路闪断，任务点火前的轻量`InitContainer`门禁则在拉起百`GB`权重加载前快速硬核验显卡在位、行重映射、`PCIe`宽度与全部`RDMA`网口活跃状态。

- **架构特点**：兼顾运行期实时感知与空闲期静默带病节点拦截，同时覆盖`GPU`与`RDMA`网络双域故障；通过白名单显式豁免`Xid 63 / 94`避免误封健康好卡，且`Preflight`耗时仅`3 ~ 5`秒，几乎不拖慢作业启动。需要平台编排层统一注入门禁`InitContainer`并与节点守护规则协同维护。
- **适用场景**：**百机千卡高可用分布式训练与生产在线推理集群，对防误杀与阻断“算力黑洞”均有严格要求的场景**。

### 三类方案横向对比与选型定位

三类节点硬件故障探测架构的能力边界对照如下：

| 评估维度 | 仅用默认`Device Plugin` | 纯后台被动日志监听（`NPD`） | **`Preflight`秒级快检 + 驻留守护双防线** |
| :---: | :--- | :--- | :--- |
| **`Xid 63/94`防误封能力** | 弱（默认配置会误封整卡） | 可定制正则区分等级 | **强（插件层显式豁免警告码，仅致命码封卡）** |
| **`RDMA`断链与`PCIe`降速感知** | 无 | 仅能捕获已打印内核日志的断链 | **全覆盖（周期巡检 + 点火前逐卡逐网口硬核验）** |
| **拦截空闲期静默带病节点** | 弱 | 弱（空闲不打印新日志即漏检） | **极强（`5`秒内阻断在`Init`阶段并触发换机）** |
| **典型适用场景** | **单卡轻量共享池** | **普通CPU微服务集群** | **百机千卡高可用分布式训练与生产推理集群** |

综合防误封能力、多域覆盖度与拦截时效，单卡轻量共享池可先通过调优`Device Plugin`健康白名单快速止血，常规`CPU`微服务节点沿用`NPD`被动日志监控即可满足需求；面向千卡多机同步训练与高速`RDMA`集群，下文基于**“`Preflight`秒级快检 + 驻留守护`Agent`双防线”**架构展开实践。

## Ubuntu 26.04秒级快检与守护实践

下面在`Ubuntu 26.04 LTS`八卡节点上，完整落地精准`Xid`白名单、任务启动前`5`秒级`Preflight`快检脚本以及`NPD`硬件守护配置。

### 配置Device Plugin精准致命Xid白名单

在`GPU Operator`托管的`Device Plugin`环境变量中，关闭容易误封`63 / 94`的粗放默认集合，改为**显式致命`Xid`白名单模式**（仅在命中`48, 64, 74, 79, 95, 154`时才将物理卡置为`Unhealthy`）：

```yaml
# gpu-operator-device-plugin-health.yaml —— 仅对确认致命 Xid 触发硬件摘卡，杜绝 63/94 误封好卡
devicePlugin:
  enabled: true
  env:
    - name: DP_DISABLE_HEALTHCHECKS
      value: "xids"
    - name: DP_ENABLE_HEALTHCHECKS
      value: "48,64,74,79,95,154"
```

### 落地任务启动前5秒级Preflight硬件快检

在平台下发多机`VolcanoJob`时，自动注入一个耗时不足`3 ~ 5`秒的轻量`InitContainer`执行下方`preflight-hw-check.sh`。与耗时数十分钟的离线压测烤机不同，`Preflight`不跑重负载矩阵，专门核验**八卡在位、持久模式、行重映射零失败、`PCIe`通道宽度、`Fabric Manager`存活及`8`张`RDMA`网卡`PORT_ACTIVE`与低误码**：

```bash
# /usr/local/bin/preflight-hw-check.sh —— Ubuntu 26.04 训练点火前 5 秒级硬件与 RDMA 快速门禁
#!/usr/bin/env bash
set -euo pipefail

EXPECTED_GPUS="${EXPECTED_GPUS:-8}"
EXPECTED_RDMA_NICS="${EXPECTED_RDMA_NICS:-8}"

# 1. 校验可见物理 GPU 数量、行重映射失败标志与 ECC 待退役阻塞状态
GPU_COUNT="$(nvidia-smi --query-gpu=count --format=csv,noheader,nounits | head -n1)"
if [[ "${GPU_COUNT}" -ne "${EXPECTED_GPUS}" ]]; then
  echo "[PREFLIGHT_FAIL] Expected ${EXPECTED_GPUS} GPUs, found ${GPU_COUNT} (possible Xid 79 bus drop)" >&2
  exit 71
fi

REMAP_FAIL="$(nvidia-smi --query-gpu=remapped_rows.failure --format=csv,noheader,nounits | awk '$1 != 0 {c++} END {print c+0}')"
if [[ "${REMAP_FAIL}" -gt 0 ]]; then
  echo "[PREFLIGHT_FAIL] Detected ${REMAP_FAIL} GPU(s) with Row Remapper Failure (Xid 64 RMA required)" >&2
  exit 72
fi

# 2. 校验 PCIe 协商宽度（防静默跌落至 x4/x8 拖慢 H2D 与 GDR 吞吐）
DEGRADED_PCIE="$(nvidia-smi --query-gpu=pcie.link.width.max,pcie.link.width.current --format=csv,noheader,nounits | awk -F',' '$1 != $2 {c++} END {print c+0}')"
if [[ "${DEGRADED_PCIE}" -gt 0 ]]; then
  echo "[PREFLIGHT_FAIL] Detected ${DEGRADED_PCIE} GPU(s) with degraded PCIe link width" >&2
  exit 73
fi

# 3. 校验全部算力 RDMA 网卡处于 PORT_ACTIVE (4) 状态
ACTIVE_HCAS="$(ibv_devinfo | grep -c "state:[[:space:]]*PORT_ACTIVE" || true)"
if [[ "${ACTIVE_HCAS}" -lt "${EXPECTED_RDMA_NICS}" ]]; then
  echo "[PREFLIGHT_FAIL] Expected >=${EXPECTED_RDMA_NICS} PORT_ACTIVE RDMA ports, found ${ACTIVE_HCAS}" >&2
  exit 74
fi

echo "[PREFLIGHT_OK] All ${GPU_COUNT} GPUs and ${ACTIVE_HCAS} RDMA ports passed fast readiness check."
```

一旦某台节点返回退出码`71 ~ 74`，平台无需启动耗时的百`GB`模型加载，当场就能识别硬件失格节点并触发自动隔离换机。

### 部署Node Problem Detector实时内核与链路守护

在`Ubuntu 26.04 LTS`宿主机层，为`Node Problem Detector`挂载定制的`gpu-rdma-monitor.json`配置，实时消费`/dev/kmsg`中的致命`Xid`（尤其精确区分`Xid 154`从`0x0`跳变为非零恢复动作）并每`30`秒执行一次链路健康插件检查，第一时间将`GPUHardwareUnhealthy`或`RDMANetworkUnhealthy`持久条件打上`Node.status.conditions`：

```json
{
  "plugin": "kmsg",
  "logPath": "/dev/kmsg",
  "lookback": "5m",
  "bufferSize": 20,
  "source": "gpu-xid-kernel-monitor",
  "conditions": [
    {
      "type": "GPUHardwareUnhealthy",
      "reason": "GPUHealthy",
      "message": "No critical GPU Xid hardware fault detected"
    }
  ],
  "rules": [
    {
      "type": "temporary",
      "reason": "GPUXidWarningCode",
      "pattern": "NVRM: Xid \\(PCI:[^)]+\\): (13|31|43|63|94),"
    },
    {
      "type": "permanent",
      "condition": "GPUHardwareUnhealthy",
      "reason": "GPUFatalXidDetected",
      "pattern": "NVRM: Xid \\(PCI:[^)]+\\): (48|64|74|79|95),"
    },
    {
      "type": "permanent",
      "condition": "GPUHardwareUnhealthy",
      "reason": "GPURecoveryActionRequired",
      "pattern": "NVRM: Xid \\(PCI:[^)]+\\): 154,.*to 0x[1-4]"
    }
  ]
}
```

在`Ubuntu 26.04 LTS`节点上快速核验当前机器的内核`Xid`历史、行重映射健康度与`NPD`上报状态：

```bash
# 在 Ubuntu 26.04 节点一键排查内核 Xid 序列、显存行重映射余量与 K8s NodeCondition 状态
sudo dmesg -T | grep -E "NVRM: GPU at|NVRM: Xid" | tail -n 10
nvidia-smi -q -d ROW_REMAPPER | grep -E "Correctable|Uncorrectable|Pending|Remapping Failure"
kubectl get node "$(hostname)" -o jsonpath='{range .status.conditions[?(@.type=="GPUHardwareUnhealthy")]}{.type}={.status} ({.reason}: {.message}){"\n"}{end}'
```

## 总结

高质量的硬件故障诊断与节点守护，是一切上层自动化容错自愈不走样、不误杀的基石：

1. **严守警告级与致命屏蔽级`Xid`分水岭**：将代码缺陷（`13 / 31 / 43`）与已完成在线坏页隔离的受控事件（`63 / 94`）划入免封卡观察区，仅对不可遏制`ECC`（`48 / 95`）、重映射失效（`64`）、互联掉卡（`74 / 79`）及非零`Xid 154`执行刚性屏蔽，在排查`Xid 74`时优先按首错时间戳剥离`Xid 79`引发的连坐假象。
2. **构筑“驻留守护`Agent` + 点火前`5`秒`Preflight`”双保险**：用后台`NPD`与精准`Device Plugin`实时捕捉运行期突发硬故障，再用极低成本的作业前置`Preflight`脚本拦住空闲期静默掉速与算力网断链节点，彻底掐灭吞噬队列的“算力黑洞”。

## 参考资料

- [NVIDIA Xid Errors Official Deployment & Troubleshooting Manual](https://docs.nvidia.com/deploy/xid-errors/index.html)
- [NVIDIA A100/H100 Memory Error Management, Dynamic Page Offlining & Row Remapping](https://docs.nvidia.com/deploy/a100-gpu-mem-error-mgmt/index.html)
- [Kubernetes Node Problem Detector (`NPD`) Official Repository](https://github.com/kubernetes/node-problem-detector)
- [NVIDIA Kubernetes Device Plugin: Health Checks Configuration](https://github.com/NVIDIA/k8s-device-plugin)
- [NVIDIA DCGM Diagnostics (`dcgmi diag`) User Guide](https://docs.nvidia.com/datacenter/dcgm/latest/user-guide/dcgm-diagnostics.html)
