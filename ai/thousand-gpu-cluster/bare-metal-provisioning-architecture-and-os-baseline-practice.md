---
title: "16 | 千卡裸金属批量交付与装机实战：BMC管控、方案对比与基线固化"
url: "https://johng.cn/ai/thousand-gpu-cluster/bare-metal-provisioning-architecture-and-os-baseline-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/bare-metal-provisioning-architecture-and-os-baseline-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 三、规模扩展：千卡高速网络、并行存储与物理交付 / 3.3 机房工程落地与裸金属准入验收"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-01"
updated: "2026-12-11"
description: "百台八卡裸金属节点上架后，人工装机改BIOS极易制造配置不一的雪花服务器并诱发通信降级。结合BMC硬件机理横向对比PXE、MAAS/Ironic与BCM三大架构，基于Ubuntu 26.04实操无人值守装机与Ansible基线固化。"
keywords: ["千卡集群实战", "裸金属自动化交付", "BMC带外管理", "ASPEED AST2600", "Redfish API", "IPMI管控", "UEFI HTTP Boot", "PXE无人值守装机", "Subiquity Autoinstall", "Canonical MAAS", "OpenStack Ironic", "NVIDIA Base Command Manager", "Ubuntu 26.04 LTS", "M.2 RAID 1", "BIOS算力基线", "Ansible自动化编排", "Fabric Manager"]
---

# 16 | 千卡裸金属批量交付与装机实战：BMC管控、方案对比与基线固化

## 裸金属规模化交付痛点与全局流水线

![百机手工装机雪花服务器木桶效应与误格数据盘痛点，以及千卡裸金属Day-0上架盘点、Redfish调BIOS、UEFI HTTP自动装机与Ansible系统基线四阶段流水线](https://johng.cn/assets/images/image-471b5e7787df861901dcdbb5b7ac7723.webp)

当机房施工团队把`128`台八卡智算服务器推进机柜、锁紧液冷快换接头并插好上千根高速光缆后，交付到`AI Infra`工程师面前的是一排排**没有操作系统、屏幕全黑的“裸铁”**。

在只有两三台机器的实验室里，拿个`U`盘挨台接显示器装系统、手敲键盘进`BIOS`改开关还能勉强应付；一旦放大到百机千卡规模，手工交付立刻会演变成一场工程灾难：

- **“雪花服务器（`Snowflake Server`）”引发隐性木桶效应**：世界上没有两片完全相同的雪花，手工配出来的百台机器也必然参差不齐——只要第`73`号节点漏关了`BIOS`里的`IOMMU`、或者漏装了`NVSwitch`拓扑守护进程，整座千卡集群的分布式训练就会因为这一台“掉队机”而启动报错或吞吐腰斩；
- **系统盘与数据盘极易误格混淆**：每台八卡服务器内部既有`2`块小容量系统引导盘，又有`4 ~ 8`块大容量前置`NVMe`数据盘，`Linux`开机探测`nvme0n1`顺序并非始终固定，手工盲选盘符极易把操作系统错装进数据盘仓；
- **故障重装恢复窗口不可接受**：千卡运行期间难免遇到母盘损坏或系统重装，必须具备“单节点`15`分钟内无人值守一键重刷回生产基线”的标准化能力。

围绕**“零人工触碰、千机一面、幂等可重放”**的核心目标，生产级千卡裸金属`Day-0`自动化交付遵循以下四阶段标准流水线：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 500, "nodeSpacing": 14, "rankSpacing": 22, "padding": 14}}}%%
flowchart LR
    S1["阶段一：上架交接与带外盘点<br/>核对线缆矩阵与液冷电源<br/>BMC 建档采集 SN 与 MAC"] ==> S2["阶段二：BIOS 算力基线对齐<br/>Redfish 批量关闭 IOMMU/C-State<br/>开启 SR-IOV · 指定网络引导"] ==> S3["阶段三：Ubuntu 无人值守装机<br/>UEFI HTTP Boot 快速拉起镜像<br/>双 M.2 自动组 RAID 1 落盘"] ==> S4["阶段四：Ansible 系统基线固化<br/>锁定 CPU 定频 · 禁 Swap/NUMA 迁移<br/>编排驱动 / OFED / Fabric Manager"]
```

## 物理上架交接与带外硬件底座

![机房物理上架交接三项必查红线、OCP DC-SCM子卡ASPEED AST2600 BMC独立待机供电掌控底层总线机理及传统IPMI与现代DMTF Redfish协议对比](https://johng.cn/assets/images/image-4-f0d7f338e16673dafc7dbedc70e7563a.webp)

在敲下第一行自动化装机命令之前，`AI Infra`团队需要与机房基础设施团队完成严谨的物理交接核验，并打通远程管控百台裸机的核心通道——**带外管理网络（`Out-of-Band, OOB`）**。

### 机房物理交接三项必查红线

不要等到跑分布式通信不通时才怀疑网线插错。接收机柜时，务必对照设计蓝图核清三份物理台账：

1. **端口级线缆映射表（`Cable Matrix / Port Mapping`）**：逐柜核对每台节点机柜`U`位编号、`8`张参数计算网卡分别插入哪台`Leaf`交换机的哪个端口（确保同轨`Rail 0 ~ 7`零错插），以及光缆两端是否贴有清晰防脱落的机打热缩标签；
2. **双路市电冗余与液冷二次侧稳压就绪**：确认每台八卡节点的`8`颗电源模块已对称均分接入机柜`A / B`双路`PDU`（严禁单路插满导致市电切换时整机断电），且机柜底部`CDU`循环压差正常、无滴漏快换接头（`UQD`）锁扣严丝合缝；
3. **带外管理口全量连通与初始账密归档**：确认每台节点后窗独立的千兆`BMC`管理网口已接入带外管理交换机，并拿到各服务器厂商出厂预设的带外初始账号密码清单。

![千卡智算中心同轨参数网物理连线现场：成束贴有清晰端口编号标识标签的高速光纤经走线架按轨道整齐汇入高密交换机柜，支撑点对点布线台账核验](https://johng.cn/assets/images/image-7-5713e4fab9f2be02094192ad326d0421.webp)

### 为什么黑屏关机的铁盒也能听懂指令：揭秘BMC硬件底座

很多初次接触裸金属运维的软件工程师都会好奇：**一台服务器明明处于关机状态、硬盘里连操作系统都没有，为什么远端装机平台发一条网络请求，它就能自己开机、自己改`BIOS`设置、甚至把黑屏开机画面实时投送到网页上**？

秘密就藏在服务器主板上那颗完全独立于`CPU`之外的“寄生微型电脑”——**基板管理控制器（`BMC, Baseboard Management Controller`）**。在现代智算服务器中，行业普遍采用开放计算标准**`OCP DC-SCM`（数据中心安全控制模块）**子卡形态，将`BMC`系统做成一块可独立插拔的精密硬件板卡：

![OCP DC-SCM服务器带外安全管理子卡硬件结构：板载ASPEED AST2600 BMC独立控制芯片、双BIOS与BMC固件闪存及顶部专属RJ45带外管理网口](https://johng.cn/assets/images/image-2-d96faeaa93657715df4ba9926f02ec04.webp)

如上方硬件特写所示，这块巴掌大的绿板中央焊接着服务器行业广泛采用的**`ASPEED AST2600`控制芯片**。它的运作机理可以概括为以下三点：

- **独立待机供电（插电即活）**：只要机柜电源线插上，即便主机处于关机状态，电源模块也会持续输出一路`5Vsb`待机电流，让`AST2600`内部的双核`ARM`处理器、`Linux`嵌入式固件（如`OpenBMC`、超微`IPMI`、戴尔`iDRAC`）与顶部独立的`MLAN`（`RJ45`网口）全天候`7×24`小时在线；
- **掌控全机底层总线**：`BMC`通过`I2C / SMBus / PECI`等板级总线直接连接主板电源开关、`BIOS`闪存芯片、风扇转速控制器、液冷漏液传感器以及`GPU`温度寄存器，无需经过宿主机操作系统即可直接读写硬件状态；
- **两代标准管控协议（`IPMI`对比`Redfish`）**：早年运维主要用基于二进制`UDP`报文的传统**`IPMI`**（命令行工具`ipmitool`，适合快速开关机与看传感器）；而在现代大规模自动化交付中，工业界全面转向基于**`HTTPS + JSON RESTful`**标准的**`DMTF Redfish`**协议——用标准`HTTP PATCH/POST`就能批量修改复杂的`BIOS`属性树、挂载远程`HTTP ISO`虚拟光驱并采集结构化硬件台账。

## 裸金属批量交付主流架构选型

![千卡集群三大主流裸金属批量交付架构横向对比：涵盖面向企业自建的UEFI HTTP Boot加Ansible白盒编排、Canonical MAAS与Metal3/Ironic块级镜像克隆云管及NVIDIA BCM超算全栈套件](https://johng.cn/assets/images/image-1-f3fe99e05b70784e69934900530ea182.webp)

打通了`BMC`带外通道后，下一步就是选定**裸金属批量装机与配置编排架构**。面对市面上五花八门的开源与商业工具，千卡智算中心主流落地路线清晰收敛为以下三大架构流派，各自的设计哲学与适用边界截然不同。

### 架构一：轻量网络引导加配置编排（PXE/HTTP Boot + Ansible）

这是企业自建专有智算集群常见且透明的“搭积木”方案。控制节点不引入沉重的数据库状态机，仅由极简的`DHCP / UEFI HTTP`引导服务提供官方安装内核与`Subiquity Autoinstall`无人值守应答文件；操作系统落盘重启后，再由无代理（`Agentless`）的**`Ansible`**通过`SSH`并发推送内核参数、驱动与存储挂载剧本。

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480, "nodeSpacing": 16, "rankSpacing": 26, "padding": 14}}}%%
flowchart LR
    Admin["运维跳板机<br/>Redfish 脚本 + Ansible"] ==>|"① Redfish 网络引导"| BMC["节点 BMC 控制器"]
    BMC ==>|"② HTTP 拉取安装器"| Web["轻量引导源<br/>dnsmasq + Nginx"]
    Web ==>|"③ 自动装入系统"| OS["计算节点 OS 就绪"]
    Admin ==>|"④ SSH 并发推送剧本"| OS
```

- **架构特点**：组件轻量（`dnsmasq + Nginx + Ansible`半小时内即可部署），全链路纯文本`YAML`配置可纳入`Git`版本库审计，排障路径直观，且选用现代**`UEFI HTTP Boot`**替代传统`UDP TFTP`传输数`GB`镜像后，百机并发拉取速度可达千兆线速不丢包；短板是没有内置的租户级机器借还界面与全自动生命周期状态机。
- **核心适用场景**：规模在**`32 ~ 500`台服务器（数千卡级）的企业自建专有训推集群**——机器上架装好归入集群底座后长期稳定运行，不需要每天频繁给不同外部租户擦除重装裸机。

### 架构二：云原生裸金属云管平台（Canonical MAAS / Metal3 + Ironic）

如果你的智算中心定位为“像卖阿里云`ECS`虚拟机一样，按周把整台物理八卡裸机动态租给不同外部客户”，轻量脚本就不够用了，需要引入具备完整资产状态机（发现 → 纳管体检 → 空闲池 → 部署 → 擦除回收）的裸金属云管架构——代表方案为**`Canonical MAAS`（`Metal as a Service`）**以及云原生社区的**`Metal3`（底层基于`OpenStack Ironic`）**：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480, "nodeSpacing": 16, "rankSpacing": 26, "padding": 14}}}%%
flowchart LR
    API["裸金属云管控制面<br/>MAAS 或 Metal3 + Ironic"] ==>|"① Redfish 唤醒"| IPA["临时救援内存系统<br/>Commissioning / IPA Agent"]
    IPA ==>|"② 块级直写黄金镜像"| Disk["整盘块级落盘<br/>（5~8 分钟快速克隆）"]
    Disk ==>|"③ 注入密钥与网络"| Ready["交付租户独占或入池 K8s"]
```

- **架构特点**：放弃逐个安装`deb`软件包的慢速流程，改为先将包含系统与驱动的**黄金磁盘镜像（`Golden Raw/QCOW2 Image`）**通过内存代理直接按块流式刷写进`NVMe`系统盘（最快`5 ~ 8`分钟即可克隆完一台节点），内置强大的`IPAM`地址管理、交换机`VLAN`联动与退役磁盘安全擦除；代价是控制面自身组件庞杂、排障链路长。
- **核心适用场景**：**对外售卖裸金属算力租赁的智算云厂商、多租户频繁重装隔离的大型科研公共算力中心**，或重度依赖`Kubernetes Cluster API`声明式扩缩容物理节点的超大规模基础设施。

### 架构三：超算一体化全栈套件（NVIDIA Base Command Manager / Warewulf）

在传统超算（`HPC`）与原厂交钥匙智算集群（如商业交付的`NVIDIA DGX SuperPOD`）中，广泛采用垂直整合的一体化集群管理套件——最具代表性的是商业版**`NVIDIA Base Command Manager (BCM)`**（前身为`Bright Cluster Manager`）与开源超算社区的**`Warewulf`**：

- **架构特点**：在管理头节点（`Head Node`）维护统一的软件镜像根目录（`Software Image chroot`），不仅管装机（支持有盘同步或纯内存无盘`Diskless`启动），还原生打通了`NVIDIA`全套驱动、`InfiniBand`子网拓扑、`DCGM`健康监控与作业调度器，改一处镜像目录即可同步全群；但商业版`BCM`按节点收取授权费用且生态绑定较深，无盘模式也会占用计算节点宝贵的主机内存。
- **核心适用场景**：**采购原厂`DGX SuperPOD`全套商业维保服务的旗舰集群**，或习惯超算头节点统一镜像管控模式的国家级超算智算融合中心。

将三大主流裸金属交付架构横向拉通对照，技术选型一目了然：

| 评估维度 | 轻量引导 + `Ansible`编排 | `MAAS` / `Metal3 (Ironic)` | `NVIDIA BCM` / `Warewulf` |
| :---: | :--- | :--- | :--- |
| **核心装机机制** | `UEFI HTTP`拉取安装器 + 软件包/配置编排 | 内存代理流式块级刷写整盘黄金镜像 | 头节点统一镜像树同步（支持有盘/无盘） |
| **单批交付速度** | 中等（约`12 ~ 20`分钟/批） | **快**（块级直写约`5 ~ 10`分钟/批） | 快（镜像流同步或重启即生效） |
| **平台自身复杂度** | **低**（无状态、纯文本全透明） | 高（需维护状态数据库与镜像构建线） | 中至高（商业套件开箱即用但闭源绑定） |
| **`AI`驱动与网络集成** | 靠`Ansible`剧本灵活编排，无厂商锁定 | 通用硬件中立，需通过钩子外挂驱动脚本 | **商业`BCM`原生深度集成`NVIDIA`全栈** |
| **典型适用场景** | **百机至数千卡企业自建专有训推集群** | **多租户裸金属算力云、频繁弹性重装池** | **原厂`SuperPOD`交钥匙工程与超算中心** |

对于具备一定运维自动化能力的百机千卡企业自建专有集群场景，**“架构一：`Redfish + UEFI HTTP Autoinstall + Ansible`”**具备无额外许可成本、白盒可控与便于维护的特点。下面以**`Ubuntu 26.04 LTS`**为例，演示这套无人值守交付流程的工程落地方案。

## BMC批量纳管与BIOS基线对齐

![基于Redfish API并发盘点百机资产传感器健康、对齐AI算力节点六项关键BIOS配置（关闭IOMMU/ACS/C-States/Secure Boot，开启Above 4G/SR-IOV）及远程触发HTTP网络引导流程](https://johng.cn/assets/images/image-5-5b0503dcb93f4eb6bf9d70b8ad1ba417.webp)

拿到`128`台节点的带外`BMC IP`网段（假设规划为`172.30.1.1 ~ 172.30.1.128`）后，首先在运维跳板机上通过`Redfish API`批量摸清家底，并将所有节点的`BIOS`底层开关对齐到“高性能`AI`算力模式”。

### 批量盘点硬件资产与传感器健康前置体检

正式通电拉起大功率负载前，先执行一次非侵入式`Redfish`巡检，自动抓取每台机器的序列号（`SerialNumber`）、带内主网卡`MAC`地址（供装机`DHCP`固定`IP`绑定）以及电源/漏液健康状态`Health: OK`：

```bash
# 在 Ubuntu 26.04 运维跳板机安装 Redfish 调试与 IPMI 工具套件
sudo apt-get update && sudo apt-get install -y curl jq ipmitool parallel

# 对单台节点（以 172.30.1.11 为例）通过 Redfish 标准接口采集机型、序列号、总内存与硬件健康总状态
BMC_IP="172.30.1.11"
BMC_AUTH="admin:InitialPass#2026"

curl -sk -u "${BMC_AUTH}" "https://${BMC_IP}/redfish/v1/Systems/1" | \
  jq '{Model, SerialNumber, PowerState, MemoryGiB: .MemorySummary.TotalSystemMemoryGiB, Health: .Status.Health}'

# 使用 GNU parallel 并发扫描整组 SU（32 台节点）带外连通性与电源传感器状态
seq -f "172.30.1.%g" 1 32 | parallel -j 16 '
  ipmitool -I lanplus -H {} -U admin -P "InitialPass#2026" chassis status | grep "System Power" | sed "s/^/{}: /"
'
```

### AI算力节点常见六项关键BIOS配置

通用服务器出厂默认的`BIOS`参数往往偏向“节能省电与虚拟化安全隔离”，直接拿来跑八卡训练会踩中严重的性能地雷（例如`CPU`核心频繁进入深睡眠造成集合通信微秒级抖动，或者`IOMMU`地址翻译把`GPUDirect P2P / RDMA`吞吐拦腰截断）。在千卡裸金属计算节点场景下，通常需在`BIOS`层重点核对并对齐以下六项配置：

| `BIOS`关键配置项 | 千卡场景参考值 | 底层物理原因与错配后果 |
| :--- | :---: | :--- |
| **`IOMMU`（`Intel VT-d / AMD-Vi`）** | **`Disabled`**（或`Passthrough`） | 裸金属与容器场景下关闭硬件地址重映射，消除`PCIe Switch`下`GPU`与`RDMA`网卡、`NVMe`间零拷贝`P2P`拦截 |
| **`PCIe ACS`（访问控制服务）** | **`Disabled`** | 防止`PCIe`交换芯片强制把同子树流量绕回`CPU Root Complex`，保障`GPUDirect RDMA`直通带宽 |
| **`Above 4G Decoding`与`Resizable BAR`** | **`Enabled`** | 允许`64`位系统映射单机合计超`1 TB`的八卡`HBM`显存大`BAR`地址空间，否则开机找不到全部`8`张卡 |
| **`SR-IOV Global Enable`** | **`Enabled`** | 提前打开网卡硬件级单根`I/O`虚拟化能力，免除日后启用多队列虚拟功能（`VF`）时二次重启集群 |
| **`CPU C-States`与电源策略** | **`Disabled` + `Performance`** | 禁止`CPU`核心空闲深睡眠（唤醒延迟高达数十微秒），消除`DataLoader`与`NCCL`发起线程尾延迟毛刺 |
| **`UEFI Secure Boot`** | **`Disabled`** | 允许无感加载`DKMS`动态编译的`nvidia-open`、`nvidia-fs`与`DOCA-OFED`内核驱动模块 |

> **厂商键名适配提示**：不同服务器厂商（如超微`Supermicro`、浪潮、联想、戴尔）在`/redfish/v1/Systems/1/Bios`端点下的具体属性名略有差异，实操时先对样机`GET .../Bios`导出键名清单，核准后再通过`PATCH .../Bios/Settings`批量下发。

下面演示通过`Redfish API`一次性下发`BIOS`待生效配置、指定下一次启动强制走**`UEFI HTTP Boot`**网络装机，并触发冷重启生效：

```bash
# 1. 向目标节点 BMC 提交 BIOS 性能基线修改请求（将于下次重启进入 POST 阶段自动写入生效）
curl -sk -u "${BMC_AUTH}" -H "Content-Type: application/json" \
  -X PATCH "https://${BMC_IP}/redfish/v1/Systems/1/Bios/Settings" \
  -d '{
    "Attributes": {
      "IntelVtd": "Disabled",
      "Above4GBMmio": "Enabled",
      "SriovGlobalEnable": "Enabled",
      "CpuCStateControl": "Disabled",
      "PowerPerformanceTuning": "OS Controls EPB",
      "SecureBootStatus": "Disabled"
    }
  }'

# 2. 设置单次启动覆盖（Once）：下次开机强制以 UEFI 模式从 HTTP 网络引导拉取安装镜像
curl -sk -u "${BMC_AUTH}" -H "Content-Type: application/json" \
  -X PATCH "https://${BMC_IP}/redfish/v1/Systems/1" \
  -d '{
    "Boot": {
      "BootSourceOverrideEnabled": "Once",
      "BootSourceOverrideMode": "UEFI",
      "BootSourceOverrideTarget": "UefiHttp"
    }
  }'

# 3. 触发节点强制重启（若当前处于关机态则将 ForceRestart 替换为 On）
curl -sk -u "${BMC_AUTH}" -H "Content-Type: application/json" \
  -X POST "https://${BMC_IP}/redfish/v1/Systems/1/Actions/ComputerSystem.Reset" \
  -d '{"ResetType": "ForceRestart"}'
```

## Ubuntu无人值守装机与系统固化

![Ubuntu 26.04 UEFI HTTP无人值守装机按容量特征锁定内置双M.2组建RAID 1保护前置数据盘，以及Ansible并发编排七步千卡系统基线与nvidia-fabricmanager防Error 802终检](https://johng.cn/assets/images/image-6-1302810df039eaf9193954cb6f180eae.webp)

节点重启进入`UEFI HTTP Boot`后，便由部署在带内管理网的装机源接管，全自动安装**`Ubuntu 26.04 LTS`**并由`Ansible`完成算力环境收口。

### 区分内置双M.2系统引导盘与前置数据盘

在编写自动分区规则前，先看清智算服务器内部真实的存储硬件分工——为了把机箱正面的`8 ~ 16`个`U.2 / E3.S`热插拔盘位`100%`留给高吞吐训练缓存池，主板内部通常会单独开辟一块**双槽位企业级`M.2 NVMe`系统引导载板**（一般插配`2`块`480 GB`或`960 GB`断电保护固态盘）：

![服务器内部独立双槽位M.2 NVMe系统引导载板硬件结构：与前置大容量数据盘仓物理分离，专用于组建RAID 1高可靠操作系统镜像盘](https://johng.cn/assets/images/image-3-10a65f1f761c48f66b80ecf2b6bc32e5.webp)

因此在`Ubuntu Subiquity Autoinstall`无人值守配置中，较为稳妥的工程做法是通过**容量特征过滤（例如只匹配小于`1.2 TB`的两块内置盘）**自动锁定这两块`M.2`引导盘组建**`mdadm RAID 1`镜像阵列**（任意坏掉一块系统盘节点照常运行），绝不误碰前置仓里单块`3.84 TB / 7.68 TB`的大容量数据盘！

### 搭建UEFI HTTP装机源与Autoinstall应答配置

在`Ubuntu 26.04 LTS`装机跳板机（带内`IP`假设为`172.16.0.10`）上，用`Nginx`托管官方`ISO`与应答文件，配合`dnsmasq`向请求`HTTPClient`的裸机直接下发引导`URL`：

```bash
# 1. 在装机服务器上安装 dnsmasq 与 nginx，挂载 Ubuntu 26.04 LTS 官方 Server ISO
sudo apt-get install -y dnsmasq nginx
sudo mkdir -p /var/www/html/ubuntu2604 /var/www/html/autoinstall /mnt/iso
sudo mount -o loop /opt/isos/ubuntu-26.04-live-server-amd64.iso /mnt/iso
sudo cp -rT /mnt/iso /var/www/html/ubuntu2604

# 2. 配置 dnsmasq 响应 UEFI HTTP Boot 请求，指向 Nginx 上的签发引导程序 bootx64.efi
cat <<'EOF' | sudo tee /etc/dnsmasq.d/ai-httpboot.conf
interface=bond0
dhcp-range=172.16.10.1,172.16.10.200,255.255.0.0,1h
dhcp-match=set:efi-http,option:client-arch,16
dhcp-option-force=tag:efi-http,60,HTTPClient
dhcp-boot=tag:efi-http,http://172.16.0.10/ubuntu2604/EFI/BOOT/BOOTX64.EFI
EOF
sudo systemctl restart dnsmasq nginx
```

接着在`/var/www/html/ubuntu2604/boot/grub/grub.cfg`引导菜单的内核行追加无人值守参数`autoinstall ds=nocloud-net\;s=http://172.16.0.10/autoinstall/`，并创建空文件`/var/www/html/autoinstall/meta-data`与核心应答文件`/var/www/html/autoinstall/user-data`：

```yaml
#cloud-config
# /var/www/html/autoinstall/user-data —— Ubuntu 26.04 LTS 智算节点无人值守装机模板
autoinstall:
  version: 1
  locale: en_US.UTF-8
  timezone: Asia/Shanghai
  apt:
    primary:
      - arches: [amd64]
        uri: http://172.16.0.10/mirrors/ubuntu   # 指向机房内网高速 APT 镜像源
  identity:
    hostname: gpu-node-template
    username: aiops
    password: "$6$rounds=4096$aisalt$9xK8vExampleHashedPasswordString..."
  ssh:
    install-server: true
    allow-pw: false
    authorized-keys:
      - "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleInfraAnsibleDeployKey aiops@infra"
  storage:
    config:
      # 精确匹配容量在 400GB~1.2TB 之间的两块内置 M.2 系统盘，严防误格 3.84TB+ 数据盘
      - {id: sysdisk0, type: disk, match: {size: largest, smaller_than: 1200G}, ptable: gpt, wipe: superblock-recursive}
      - {id: sysdisk1, type: disk, match: {size: smallest, larger_than: 400G}, ptable: gpt, wipe: superblock-recursive}
      # 双盘对称划分 1GB EFI 引导分区与剩余全空间 RAID 分区
      - {id: efi0, type: partition, device: sysdisk0, size: 1G, flag: boot, grub_device: true}
      - {id: efi1, type: partition, device: sysdisk1, size: 1G, flag: boot, grub_device: true}
      - {id: rpart0, type: partition, device: sysdisk0, size: -1, flag: raid}
      - {id: rpart1, type: partition, device: sysdisk1, size: -1, flag: raid}
      # 组建 mdadm RAID 1 根分区（命名为 md_os，避免与数据盘 md0 冲突）
      - {id: md_os, type: raid, name: md_os, raidlevel: 1, devices: [rpart0, rpart1]}
      - {id: fmt_efi0, type: format, fstype: fat32, volume: efi0}
      - {id: fmt_efi1, type: format, fstype: fat32, volume: efi1}
      - {id: fmt_root, type: format, fstype: ext4, volume: md_os}
      - {id: mnt_root, type: mount, device: fmt_root, path: /}
      - {id: mnt_efi0, type: mount, device: fmt_efi0, path: /boot/efi}
  packages: [mdadm, nvme-cli, chrony, linux-tools-common, python3]
  late-commands:
    - echo "aiops ALL=(ALL) NOPASSWD:ALL" > /target/etc/sudoers.d/90-aiops
    - curtin in-target -- chmod 0440 /etc/sudoers.d/90-aiops
```

约`10`分钟后，`128`台节点便会自动拔出网络引导、从本地双`M.2 RAID 1`阵列启动进入干净的`Ubuntu 26.04 LTS`系统。

### 编写Ansible剧本一键固化千卡系统基线

系统装好只是第一步。接下来我们用一份幂等的**`Ansible Playbook`**，将分散在内核调度、内存管理、时钟同步以及`GPU / NVSwitch`底层的生产基线配置一次性下发到全部`128`台节点。

这里特别提醒八卡`SXM`全互联节点的一个**必需系统组件——`nvidia-fabricmanager`**：在搭载`NVSwitch`交换芯片的`HGX H100 / H200`等机型上，单靠安装显卡驱动`nvidia-open`并不能让`GPU`工作！系统启动后必须由与驱动同小版本的`nvidia-fabricmanager`守护进程完成板载`NVSwitch`路由表枚举与端口激活，否则任何`PyTorch`或`CUDA`程序一启动就会报出经典的**`CUDA Error 802: system not yet initialized`**！

```yaml
# site-ai-baseline.yml —— 千卡 Ubuntu 26.04 LTS 计算节点系统基线编排剧本
- name: Solidify Thousand-GPU Bare-Metal System Baseline
  hosts: gpu_su_nodes
  become: true
  vars:
    nvidia_branch: "595"
    ntp_server: "172.16.0.10"
  tasks:
    - name: 1. 彻底关闭 Swap 交换分区，杜绝训练进程内存换页引发假死抖动
      ansible.builtin.shell: |
        swapoff -a
        sed -i '/\sswap\s/s/^/#/' /etc/fstab
      changed_when: false

    - name: 2. 下发 AI 计算节点专属内核参数（关自动 NUMA 迁移以护住锁页显存亲和性）
      ansible.builtin.copy:
        dest: /etc/sysctl.d/90-ai-compute-baseline.conf
        mode: "0644"
        content: |
          vm.swappiness = 0
          kernel.numa_balancing = 0
          vm.max_map_count = 1048576
          fs.inotify.max_user_instances = 8192
          kernel.pid_max = 4194304
      notify: Reload sysctl

    - name: 3. 放开全局锁页内存（memlock）与句柄上限，保障 GPUDirect RDMA 注册大内存区
      ansible.builtin.copy:
        dest: /etc/security/limits.d/90-rdma-memlock.conf
        mode: "0644"
        content: |
          * soft memlock unlimited
          * hard memlock unlimited
          * soft nofile 1048576
          * hard nofile 1048576

    - name: 4. 锁定全部 CPU 核心运行于 performance 高性能满频模式
      ansible.builtin.shell: |
        for gov in /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor; do
          [ -f "$gov" ] && echo performance > "$gov"
        done
      changed_when: false

    - name: 5. 配置 chrony 内网高精度时钟同步（消除百机分布式训练日志时间轴错位）
      ansible.builtin.lineinfile:
        path: /etc/chrony/chrony.conf
        regexp: '^pool '
        line: "server {{ ntp_server }} iburst minpoll 2 maxpoll 4"
      notify: Restart chrony

    - name: 6. 安装并锁定同版本开源 GPU 驱动、持久化守护与 NVSwitch Fabric Manager
      ansible.builtin.apt:
        name:
          - "nvidia-driver-pinning-{{ nvidia_branch }}"
          - "nvidia-open-{{ nvidia_branch }}"
          - "nvidia-fabricmanager-{{ nvidia_branch }}"
          - nvidia-persistenced
        state: present
        update_cache: true

    - name: 7. 冻结内核与驱动包防止后台自动升级，并启动持久化与 NVSwitch 拓扑服务
      ansible.builtin.shell: |
        apt-mark hold linux-image-generic linux-headers-generic \
          nvidia-open-{{ nvidia_branch }} nvidia-fabricmanager-{{ nvidia_branch }}
        systemctl enable --now nvidia-persistenced nvidia-fabricmanager
      changed_when: false

  handlers:
    - name: Reload sysctl
      ansible.builtin.command: sysctl --system
    - name: Restart chrony
      ansible.builtin.service:
        name: chrony
        state: restarted
```

将上述主机基线角色与前两节沉淀的[千卡`RDMA`网络配置角色](https://johng.cn/ai/thousand-gpu-cluster/rdma-software-configuration-qos-and-subnet-ops-practice)、[并行存储与本地`NVMe`池化角色](https://johng.cn/ai/thousand-gpu-cluster/parallel-storage-client-tuning-gds-and-nvme-cache-practice)串联进同一个`site.yml`总入口，一行指令即可并发驱动`128`台节点收口，并用`nvidia-smi`与`nv-fabricmanager`状态完成装机终检：

```bash
# 1. 开启 32 并发批次一键刷齐百台节点系统基线、RDMA 网络与存储客户端
ansible-playbook -i inventory/su_all.ini site-ai-baseline.yml -f 32

# 2. 批量抽检全群 8 卡在线数量、NVSwitch Fabric Manager 激活状态与时钟偏移量
ansible gpu_su_nodes -i inventory/su_all.ini -f 32 -m shell \
  -a "nvidia-smi -L | wc -l && systemctl is-active nvidia-fabricmanager && chronyc tracking | grep 'System time'"
```

确认所有节点均返回`8`张`GPU`在线、`active`且系统时钟偏差收敛在亚毫秒以内，整套裸金属软件基线便严丝合缝地交付完毕。

## 总结

百机千卡物理集群的`Day-0`交付绝非体力活，而是一套环环相扣的确定性工程体系：

1. **守住上架交接与带外生命线**：严格对照`Cable Matrix`核清同轨光纤与双路配电，依托板载独立供电的`ASPEED BMC / DC-SCM`硬件与`Redfish REST API`，彻底摆脱人工推车插显示器改配置的原始模式。
2. **按集群运营定位匹配交付架构**：商业交钥匙`SuperPOD`可选原生集成的`NVIDIA BCM`，多租户裸金属算力云适合镜像流式克隆的`MAAS / Metal3 + Ironic`，而百机至数千卡规模的企业自建专有集群采用**`UEFI HTTP Boot + Autoinstall + Ansible`**则相对轻量透明、便于版本化维护。
3. **将关键配置固化到标准基线中**：在`BIOS`层统一核对并调整`IOMMU / ACS / C-States`配置，在`Ubuntu 26.04`装机层精确隔离内置双`M.2 RAID 1`系统盘与前置大容量数据盘，最后通过`Ansible`幂等固化`Swap`禁用、`NUMA`防乱迁、`memlock`解锁与`nvidia-fabricmanager`拓扑激活，确保百台服务器保持配置一致。

## 参考资料

- [DMTF Redfish Scalable Platforms Management API Specification](https://www.dmtf.org/standards/redfish)
- [Ubuntu Server Documentation: Automated Server Installs (`Subiquity Autoinstall` & `Curtin` Storage)](https://canonical-subiquity.readthedocs-hosted.com/en/latest/reference/autoinstall-reference.html)
- [NVIDIA Fabric Manager for NVSwitch Systems User Guide](https://docs.nvidia.com/datacenter/tesla/fabric-manager-user-guide/index.html)
- [Canonical MAAS (Metal as a Service) Official Architecture Documentation](https://maas.io/docs)
- [OpenStack Ironic & Metal3 Bare Metal Provisioning Architecture Guide](https://docs.openstack.org/ironic/latest/)
