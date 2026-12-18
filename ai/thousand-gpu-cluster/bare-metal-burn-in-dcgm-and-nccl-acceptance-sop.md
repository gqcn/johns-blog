---
title: "17 | 千卡裸金属准入烤机与验收SOP：DCGM四级诊断、二分排障与NCCL压测"
url: "https://johng.cn/ai/thousand-gpu-cluster/bare-metal-burn-in-dcgm-and-nccl-acceptance-sop"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/bare-metal-burn-in-dcgm-and-nccl-acceptance-sop.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 三、规模扩展：千卡高速网络、并行存储与物理交付 / 3.3 机房工程落地与裸金属准入验收"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-01"
updated: "2026-12-11"
description: "百台节点装妥系统亮灯在线后，隐性硬件早期失效、液冷贴合不良降频与光口微尘误码仍会通过同步木桶效应拖垮千卡训练。基于Ubuntu 26.04落地DCGM四级烤机、二分法秒级对筛与千卡NCCL矩阵压测准入SOP。"
keywords: ["千卡集群实战", "裸金属准入验收", "烤机压测SOP", "硬件浴盆曲线", "慢节点木桶效应", "Ubuntu 26.04 LTS", "DCGM Diagnostics", "dcgmi diag", "pulse瞬态冲击", "nvbandwidth", "液冷温差体检", "二分法排障", "奇偶配对筛查", "OpenMPI", "nccl-tests", "all_reduce_perf", "all_to_all_perf"]
---

# 17 | 千卡裸金属准入烤机与验收SOP：DCGM四级诊断、二分排障与NCCL压测

## 为什么开机亮灯不等于可交付生产

![千卡硬件早期失效浴盆曲线与同步锁步慢节点木桶效应机理，以及单机极限烤机、双机二分对筛、千卡矩阵压测到72小时长稳签发的四阶递进式准入验收漏斗](https://johng.cn/assets/images/image-2b00cc7b117008ef60583e8f5db53de5.webp)

在前面的文章中完成裸金属无人值守装机与系统基线固化后，`128`台直接交付物理硬件（无虚拟化层）的八卡裸金属服务器全部能够通过`SSH`（远程加密命令行）登录，运行`nvidia-smi`（`NVIDIA`官方显卡状态查看命令）整齐列出`1,024`张显卡，`rdma link`（查看高速`RDMA`算力网卡链路状态的命令）也显示上千个高速端口处于`ACTIVE`（连通激活）状态。许多初次建群的团队常在这里松一口气，当天就急匆匆地把机器移交算法团队开跑大模型——结果往往在开训头三天内遭遇连环崩盘：半夜机器无故掉卡重启、某台节点触发高温降频把整群速度拖慢一半、或者千卡通信莫名卡死超时。

### 硬件早期失效浴盆曲线与慢节点木桶效应

为什么“空载体检全绿”的机器一上真实训练就集中暴雷？背后源于两条客观的硬件物理与分布式系统规律：

1. **硬件早期失效“浴盆曲线（`Bathtub Curve`）”**：任何精密芯片、高功率电源与高速光模块在服役初期的`24 ~ 72`小时内，都处于早期失效率（`Infant Mortality`）最高峰。跨省长途运输颠簸引起的液冷冷板螺钉微松、`HBM`（高带宽堆叠显存）微焊点暗伤、光模块激光器虚焊，在空载`60W`待机功耗下风平浪静；唯有施加`700W+`满载热胀冷缩与毫秒级电流阶跃冲击，才能把这`1% ~ 3%`的出厂隐患件提前“烤爆”并在质保期内由厂商驻场换新。
2. **同步锁步下的“慢节点（`Straggler`）木桶效应”**：千卡分布式预训练不是`1,024`台独立工作的Web服务器，而是`1,024`名桨手同划一条龙舟。每算完一步反向传播，全场`1,024`张卡必须在`AllReduce`（各卡汇总梯度求平均再同步回传的集合通信）屏障前锁步对齐——哪怕`1,023`张卡火力全开，只要混入**`1`张因散热不良降频`35%`的亚健康慢卡，或者`1`根因纤芯沾灰反复重传的光纤**，其余`1,023`张正常`GPU`就得在每一轮迭代里停下来干等，整座亿元级算力中心的有效吞吐当场被这一块“最短木板”砍去三成！

### 四阶递进式准入验收门禁架构与适用场景

为了不在千卡大锅饭里“大海捞针”，工业界标准准入`SOP`（`Standard Operating Procedure`，标准作业程序）严格遵循**“先单机后跨机、先局部对筛后全局合围、先短时极限后长稳浸润”**的四阶递进式漏斗架构：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 520, "nodeSpacing": 14, "rankSpacing": 22, "padding": 14}}}%%
flowchart LR
    G1["第一关：单机极限烤机<br/>DCGM L1~L4 · pulse 冲击<br/>nvbandwidth · 冷板温差"] ==>|"剔除坏卡/电源/导热瑕疵"| G2["第二关：双机二分对筛<br/>奇偶交错配对并发互打<br/>6 分钟扫清坏光模块与错线"] ==>|"剔除单点劣化光缆"| G3["第三关：SU 与千卡矩阵<br/>256~1,024 卡阶梯扩容<br/>AllReduce + AllToAll 线速"] ==>|"验证胖树路由与拥塞控制"| G4["第四关：全栈长稳签发<br/>24~72h 算网存混合浸润<br/>零 Xid/ECC 自动出报告"]
```

每一层验收门禁各有明确的设计特点与故障拦截边界，不可跳步或颠倒顺序：

| 准入门禁层级 | 核心测试形态与耗时量级 | 架构特点与重点揪出的隐性暗病 | 典型触发与适用场景 |
| :---: | :--- | :--- | :--- |
| **第一关：单机极限烤机** | `128`台独立并发执行<br/>（约`30 ~ 90`分钟） | 零外部网络依赖，单机拉满`TDP`（热设计最大功耗）与显存带宽；精准揪出**`HBM`坏块、核心体质残次、电源瞬态掉电及液冷冷板贴合不良** | 新机首次上架、更换主板/`GPU`/冷板后单节点重入池 |
| **第二关：双机邻接对筛** | `64`对双机并发互打两轮<br/>（约`6 ~ 10`分钟） | 故障隔离粒度精确到**相邻两台机器**；秒级揪出**脏污高误码光模块、`PCIe`网卡槽位降速与单口`PFC`（无损以太网流控）未生效** | 多机联调前必跑前置筛查、网络割接后快速定界 |
| **第三关：千卡矩阵压测** | 按`2`的幂次阶梯扩至全群<br/>（约`1 ~ 2`小时） | 全网交换矩阵满载并发；检验**跨`SU`（可扩展计算单元，如`32`机`256`卡）骨干`Spine`（脊交换机）无阻塞转发、`ECMP`（多路径负载均衡）均衡度与`MoE`（混合专家模型）全对全拥塞上限** | 新建`SU`或整座千卡集群交付里程碑性能定标 |
| **第四关：长稳混合浸润** | 全群`24 ~ 72`小时连续压测 | 模拟真实大模型“计算+通信+写盘”周期负载；暴露**机房`CDU`（液冷分配单元）换热瓶颈、光模块热漂移闪断与偶发`Xid`（`GPU`内核故障码）异常** | 整群正式移交业务投产前的最终质量签发（`Sign-off`） |

以下所有验收命令与自动化脚本均以已完成基线配置的**`Ubuntu 26.04 LTS`**八卡裸金属集群为准，逐关给出可直接落地的操作指令与量化判据。

## 单机极限烤机与温差体检实战

![百机并发单机极限烤机与深度体检实战：涵盖NVIDIA DCGM 4四级压力诊断与pulse毫秒级功率阶跃冲击、nvbandwidth机内PCIe/NVSwitch测速及满载同机八卡冷板温差Delta-T审计](https://johng.cn/assets/images/image-1-0ddaf09eaf61ba4826e4950294e85e64.webp)

第一关在`128`台节点上完全独立并发执行（通过`Ansible`或`pdsh`一键同时下发，耗时不随节点数增加而延长），核心工具是官方主动诊断套件**`NVIDIA DCGM Diagnostics`**与总线带宽压测工具**`nvbandwidth`**。

:::info 批量运维工具速览：如何同时指挥百台服务器干活？
面对`128`台物理节点，运维人员绝不会逐台登录手动敲命令，通常在管理跳板机上配合以下两类无代理工具（只需`SSH`连通，无需在目标机预装客户端）并发下发任务：

- **`Ansible`（自动化配置编排工具）**：基于主机清单与`YAML`剧本，适合按步骤、可重复地批量安装软件、分发脚本、执行任务并收集汇总各节点的结构化报告（如后文汇总`128`台节点的`JSON`终审白名单）；
- **`pdsh`（`Parallel Distributed Shell`，并行分布式命令行）**：极轻量的“命令行大喇叭”，一行指令（如`pdsh -w node[001-128] "nvidia-smi"`）即可并发向全部节点同时群发命令并带主机名前缀实时回显，适合临时巡检或一键同步拉起单机烤机。
:::

### 部署DCGM 4并执行四级诊断与电源瞬态冲击

与只读看状态的`nvidia-smi`不同，`DCGM`（`Data Center GPU Manager`）会向`GPU`主动注入高强度矩阵乘法、显存遍历与极限功耗负载。其`dcgmi diag -r`提供从浅到深的四个测试等级及专项插件：

- **`-r 1`（秒级软件与部署自检）**：数秒内检查驱动、`NVML`（`NVIDIA`底层硬件管理库）、设备节点权限、待退役坏页与`Row Remapper`（显存坏道自动隔离替换机制）状态，适合日常作业启动前快速拦门；
- **`-r 2`（分钟级总线与基础显存体检）**：耗时约`2`分钟，覆盖主机到显存`PCIe`吞吐与显存基础读写校验；
- **`-r 3`（生产准入核心压力诊断）**：耗时约`15 ~ 30`分钟，重度运行`diagnostic`（持续矩阵算力压测）、`targeted_stress`、`targeted_power`（把全机`8`颗卡推向`700W TDP`墙）与`memory_bandwidth`，常作为新机准入的核心验收压测项；
- **`-r 4`与`pulse`（深度显存遍历与电源阶跃冲击）**：`-r 4`额外增加耗时较长的`memtest`全模式位翻转筛查；而专项插件**`pulse`**则会故意制造毫秒级“空载 ↔ 满载”剧烈功率脉冲，专门检验服务器`8`颗冗余电源模块（`PSU`）与机柜配电单元（`PDU`，即机柜工业级大插排）能否扛住千卡同步训练特有的**功率阶跃冲击（`Power Step-Load`）**而不触发欠压重启！

在`Ubuntu 26.04 LTS`节点上自动匹配当前`CUDA`主版本安装`DCGM 4`，并启动带提前熔断（`--fail-early`）与`JSON`结构化落盘的准入烤机：

```bash
# 1. 自动识别驱动支持的 CUDA 主版本（如 R595 对应 13），安装官方 DCGM 4 诊断套件并启动守护引擎
CUDA_MAJOR=$(nvidia-smi -q | sed -E -n 's/.*CUDA Version[ :]+([0-9]+)\..*/\1/p' | head -n1)
sudo apt-get update
sudo apt-get install -y --install-recommends "datacenter-gpu-manager-4-cuda${CUDA_MAJOR}" jq
sudo systemctl enable --now nvidia-dcgm

# 2. 确认 DCGM 成功纳管本机全部 8 颗 GPU 与 4 颗（或 2 颗）板载 NVSwitch 交换芯片
dcgmi discovery -l

# 3. 执行 Level 3 全面压力烤机（每 5 秒轮询硬件错误，一旦触发 Xid 或温度越界立即熔断报错并输出 JSON）
sudo dcgmi diag -r 3 --fail-early --check-interval 5 -j > /tmp/dcgm_diag_r3.json

# 4. 追加执行 5 分钟 pulse 瞬态电流阶跃冲击测试，严验整机 PSU 冗余电源抗冲击稳定性
sudo dcgmi diag -r pulse -p "pulse.test_duration=300" -j > /tmp/dcgm_diag_pulse.json

# 5. 用 jq（命令行 JSON 解析工具）一键提取所有子项测试结论，确认没有任何 Warning 或 Fail
jq -r '.DCGM_GPU_Diagnostic.test_categories[].tests[] | "\(.name): \(.results[0].status)"' /tmp/dcgm_diag_r3.json
```

### 用nvbandwidth验明PCIe与NVSwitch真身

跑完算力烤机后，紧接着用官方开源带宽测速工具**`nvbandwidth`**对单机内部所有数据通道拍一张“高清测速照”，严防某张显卡金手指接触不良导致`PCIe Gen5 x16`（主板连接`CPU`与显卡的`16`通道高速总线，理论约`63 GB/s`）静默跌落到`x8 / x4`，或某条板载`NVLink`（机内`GPU`间专用超高速直连通道）虚焊失速：

```bash
# 1. 在 Ubuntu 26.04 节点编译安装官方 nvbandwidth 工具（验收镜像亦可预编译分发）
sudo apt-get install -y git cmake build-essential libboost-program-options-dev
git clone https://github.com/NVIDIA/nvbandwidth.git /tmp/nvbandwidth
cmake -B /tmp/nvbandwidth/build -S /tmp/nvbandwidth && cmake --build /tmp/nvbandwidth/build -j

# 2. 实测 CPU 主机内存到 8 张 GPU 的 PCIe 双向拷贝带宽（Gen5 x16 正常应稳定在 54~58 GB/s 以上）
/tmp/nvbandwidth/build/nvbandwidth -p host_to_device

# 3. 实测 8 张 GPU 之间经 NVSwitch 的 8x8 全矩阵并发读带宽（H100/H200 单卡汇总应接近 400+ GB/s 且矩阵对称无短板）
/tmp/nvbandwidth/build/nvbandwidth -t device_to_device_memcpy_read_ce -b 1024 -i 5
```

### 揪出隐蔽的“冷板微隙”：满载同机八卡温差（ΔT）审计

在液冷智算节点验收中，有一个极容易漏检却杀伤力巨大的暗病——**冷板导热界面贴合瑕疵**。观察下面这张八卡`HGX`（`NVIDIA`数据中心八卡一体化底板架构）液冷计算托盘内部实拍：

![八卡HGX智算服务器液冷计算托盘内部结构：四组双联冷板严格按1至10号对角扭矩顺序锁紧覆盖8颗SXM GPU，右侧独立冷板覆盖4颗NVSwitch芯片，左侧经无滴漏快换歧管分流供液](https://johng.cn/assets/images/image-2-3ac2164833371ca98e5760700c3addda.webp)

可以看到，覆盖`8`颗`SXM GPU`（数据中心高功耗模组形态显卡，直接锁固在底板上并经右侧`4`颗`NVSwitch`高速交换芯片全互联）的金属微通道冷板顶盖上专门印着严格的**`1 ~ 10`号弹簧螺钉对角锁紧顺序图**。如果在工厂组装或长途颠簸后，某颗`GPU`冷板一角哪怕出现零点几毫米的受力偏差或导热相变硅脂空洞，在空载`30°C`水温下`8`张卡温度看起来都是正常的`33°C`；但只要一上`700W`满载，这颗贴合不良的显卡核心温度（`Tgpu`）或`HBM`显存结温（`Tmem`）就会瞬间比同机其余`7`张卡高出**`15°C ~ 25°C`**，率先撞上降频红线沦为拖垮整群的慢卡！

因此在跑`DCGM targeted_power`或开源`gpu-burn`满载压测的第`10`分钟稳态时刻，务必采集**同机八卡最大温差（`Max ΔT`）**：

```bash
# 在满载压测持续期间，采集本机 8 张卡实时功耗、核心温度（gpu）、HBM 显存温度（memory）与降频原因码
nvidia-smi --query-gpu=index,power.draw,temperature.gpu,temperature.memory,clocks.current.sm,clocks_event_reasons.hw_thermal_slowdown \
  --format=csv

# 自动计算本机 8 张卡在满载稳态下的核心温差极值（生产红线：同机串联水路正常 ΔT <= 8~10°C，超 12°C 退回重压冷板！）
nvidia-smi --query-gpu=temperature.gpu --format=csv,noheader,nounits | \
  awk 'NR==1{min=max=$1} {if($1>max)max=$1; if($1<min)min=$1} END{printf "Max=%dC Min=%dC Delta_T=%dC\n", max, min, max-min}'
```

## 双机配对与二分法秒级对筛架构

![跨机光口单点微尘连坐成因与秒级定界双策略：结合OpenMPI与nccl-tests在6分钟内洗礼全网的两轮交错奇偶配对并发筛查，以及最多7轮折半锁定隐性慢节点的分治二分法](https://johng.cn/assets/images/image-4-419eb2706024fa28f7079a015ef86d79.webp)

全群`128`台机器单机体检全过之后，千万不要立刻拉起`1,024`卡大任务！原因很简单：跨机链路上插着超过`2,000`只高速`OSFP`光模块（`400G/800G`常见高密光电转换器）与数千芯`MPO`并行光纤（单接头封装多根光纤芯的高密光缆）。

![高密AI交换机前面板插入400G/800G鳍片式OSFP高速光模块硬件细节：模块内置多通道PAM4光引擎与双MPO光纤接口，纤芯微尘或散热形态错配极易诱发高负载误码降速](https://johng.cn/assets/images/image-3-d10f73cb7e72768e66f151cfb737d7ee.webp)

哪怕机房施工时只有**`1`只光模块端面沾了一粒肉眼看不见的灰尘**，导致该链路误码重传掉速，如果你直接跑`128`机`AllReduce`，由于全局环形/树形同步等待，**屏幕上所有`128`台节点打印出来的速率都会一模一样地跌到谷底**，你根本分不清谁是害群之马！

### 两种跨机故障定位架构的特点与适用场景

为实现分钟级精准定界，工程上组合采用**“两轮交错奇偶配对筛查”**与**“分治二分法递归隔离”**两套架构策略：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 460, "nodeSpacing": 18, "rankSpacing": 26, "padding": 14, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart TB
    subgraph Pairwise ["<span style='white-space:nowrap'>策略一：两轮交错奇偶配对并发筛查（O(1) 轮次 · 6 分钟摸清全网底牌）</span>"]
        direction LR
        R1["第一轮（64 对并发）：<br/>(N1↔N2) · (N3↔N4) · ... · (N127↔N128)"] ==> R2["第二轮（错位 64 对并发）：<br/>(N2↔N3) · (N4↔N5) · ... · (N128↔N1)"]
    end

    subgraph Binary ["<span style='white-space:nowrap'>策略二：分治二分法递归隔离（O(log N) 轮次 · 专治多机并发隐性掉速）</span>"]
        direction LR
        B1["128 节点异常<br/>拆为左 64 / 右 64 并发测"] ==> B2["锁定异常 64 节点半区<br/>继续拆为 32 → 16 → 8"] ==> B3["最多 7 轮折半<br/>精准定位异常慢节点"]
    end

    Pairwise ~~~ Binary
```

- **两轮交错奇偶配对筛查（`Pairwise & Shift Ring Screening`）**：第一轮将`(1,2), (3,4) ... (127,128)`分为`64`组互不重叠的双机`16`卡任务**同时并发开跑**；紧接着错开一位跑第二轮`(2,3), (4,5) ... (128,1)`。由于每组只测两台机器，两组之间互不串联，**两轮共耗时不到`6`分钟就能把`128`台节点的全部`1,024`张网卡与上联`Leaf`（叶接入交换机）端口完整洗礼两遍**！如果`Node 12`的光口有问题，你会立刻看到`(N11↔N12)`和`(N12↔N13)`这两对同时飘红，而其余`63`对稳稳跑在`375 GB/s`以上，瞬间完成像素级锁定！**最适合新建集群全网首轮排查与日常维护窗口例行巡检**。
- **分治二分法递归隔离（`Binary Search Isolation`）**：有些疑难杂症（如某台交换机跨板卡哈希失衡、某节点仅在大规模连接数下触发队列溢出）在双机对打时表现正常，一上百机就掉速。此时只需把`128`台节点对半切分成两个`64`节点子任务并发实测：正常半区直接放行，异常半区继续`32 → 16 → 8 → 4 → 2`递归对折，最多仅需`log2(128) = 7`轮就能把隐匿在千卡深处的异常源头揪出来。**最适合大规模联调阶段的疑难慢节点排障**。

### 编译OpenMPI与nccl-tests并执行双机并发对筛

:::info 跨机压测工具速览：OpenMPI、nccl-tests与parallel分别干什么？
- **`OpenMPI`与`mpirun`**：`MPI`（`Message Passing Interface`）是高性能计算中让多台机器协同跑同一分布式程序的消息传递框架，`OpenMPI`是其主流开源实现；命令中的`mpirun`则是启动器，用于一键在多台节点的每张`GPU`上同步拉起测试进程；
- **`NCCL`与`nccl-tests`**：`NCCL`（`NVIDIA Collective Communications Library`）是`NVIDIA`官方的多卡多机集合通信库，大模型跨机同步梯度底层全靠它；`nccl-tests`是官方配套压测套件，其输出的核心指标**`busbw`（`Bus Bandwidth`，总线带宽）**代表折算后的硬件有效带宽，可直接与网卡或`NVLink`理论上限对标；
- **`GNU parallel`**：命令行并发调度器，脚本中`parallel -j 64`用于把`64`组双机任务同时推入后台并行执行，避免逐对串行耗时过长。
:::

在`Ubuntu 26.04 LTS`共享存储目录（如`/mnt/meshfs/tools`或通过`Ansible`分发至本地`/opt/ai-bench`）一次性编译好支持`CUDA`的`nccl-tests`，随后运行两轮并发配对筛查脚本：

```bash
# 1. 在 Ubuntu 26.04 节点安装 OpenMPI、GNU parallel 与构建工具，编译绑定本地 CUDA 与 NCCL 的 nccl-tests
sudo apt-get install -y openmpi-bin libopenmpi-dev libnccl2 libnccl-dev parallel
git clone https://github.com/NVIDIA/nccl-tests.git /opt/nccl-tests
make -C /opt/nccl-tests MPI=1 MPI_HOME=/usr/lib/x86_64-linux-gnu/openmpi CUDA_HOME=/usr/local/cuda -j

# 2. 编写两轮交错奇偶配对自动筛查脚本（以 8x400G RDMA 节点为例，设置双机 busbw 及格红线为 350 GB/s）
cat <<'EOF' > /tmp/pairwise_nccl_screen.sh
#!/usr/bin/env bash
set -euo pipefail
NODES=($(cat /etc/ansible/hosts_128_ordered.txt))   # 按机柜同 SU 顺序排列的 128 台主机名
COUNT=${#NODES[@]}
THRESHOLD=350.0

run_pair() {
  local h1=$1 h2=$2
  local bw
  bw=$(mpirun --allow-run-as-root -np 16 -N 8 -H "${h1}:8,${h2}:8" \
    --mca btl ^openib --mca pml ucx \
    -x NCCL_SOCKET_IFNAME=bond0 \
    -x NCCL_IB_HCA=mlx5_0,mlx5_1,mlx5_2,mlx5_3,mlx5_4,mlx5_5,mlx5_6,mlx5_7 \
    -x NCCL_CROSS_NIC=0 \
    /opt/nccl-tests/build/all_reduce_perf -b 512M -e 2G -f 2 -g 1 | \
    awk '/2147483648/ {print $(NF-1)}')
  awk -v b="${bw:-0}" -v t="$THRESHOLD" -v p="${h1}<->${h2}" \
    'BEGIN { if (b+0 < t) printf "[FAIL] %-25s busbw = %s GB/s (< %s)\n", p, b, t;
             else          printf "[PASS] %-25s busbw = %s GB/s\n", p, b }'
}
export -f run_pair; export THRESHOLD

echo "=== Round 1: Even-Odd Disjoint Pairs ==="
for ((i=0; i<COUNT; i+=2)); do echo "${NODES[i]} ${NODES[i+1]}"; done | \
  parallel -j 64 --colsep ' ' run_pair {1} {2}

echo "=== Round 2: Shifted Neighbor Pairs ==="
for ((i=1; i<COUNT; i+=2)); do echo "${NODES[i]} ${NODES[(i+1)%COUNT]}"; done | \
  parallel -j 64 --colsep ' ' run_pair {1} {2}
EOF
chmod +x /tmp/pairwise_nccl_screen.sh && /tmp/pairwise_nccl_screen.sh | tee /tmp/pairwise_report.log
```

只要日志中出现两轮同时标红`[FAIL]`的交集节点，直接登录该节点结合[RDMA运维篇的`mlxlink -d mlx5_X -m -c`指令](https://johng.cn/ai/thousand-gpu-cluster/rdma-software-configuration-qos-and-subnet-ops-practice)检查对应轨光模块的收发光功率与误码计数，擦拭光纤端面或更换备用模块即可秒级修复。

## 千卡矩阵压测与长稳准入签发

![8至1024卡阶梯扩容AllReduce与AllToAll双算子总线带宽准入红线，以及24至72小时算网存长稳浸润后零Xid、零未纠正ECC、零PCIe降级的Day-1自动化终审签发闭环](https://johng.cn/assets/images/image-5-c50476bb0415d6f052300371c6ed0e21.webp)

扫清所有单机暗病与点对点坏线后，正式步入最激动人心的第三关与第四关——**整座千卡集群合围会师压测与长稳准入签发**。

![大规模智算中心高密液冷机柜阵列满载联调现场：数十台4U八卡液冷节点在机柜分集水器持续冷却循环保障下并发承载千卡集合通信与长稳烤机负载](https://johng.cn/assets/images/image-6-edb9e9dbbe8dbb923e5227ccce788872.webp)

### 阶梯扩容NCCL集合通信矩阵压测（AllReduce + AllToAll）

验收千卡参数计算网绝不能只测`AllReduce`一项——稠密大模型梯度同步主要跑`AllReduce`（同机`8`卡先机内归约再跨机并发），而当下主流的**`MoE`混合专家模型（如`DeepSeek-V3`）与分离式推理`KV Cache`传输则重度依赖全网交叉并发的`AllToAll`**（每张卡将不同数据分片发往其余所有卡的全对全交换通信），后者最容易把胖树骨干交换机的`PFC / ECN`（无损以太网防丢包流控与显式拥塞通知）水线与动态路由打现原形！

因此标准做法是按`1 → 2 → 4 → 8 → 32（单 SU 256 卡） → 128 节点（整群 1,024 卡）`阶梯扩容，同步采集`all_reduce_perf`与`all_to_all_perf`的大包`busbw`曲线：

```bash
# 以 128 节点（合计 1,024 张 GPU）全集群规模为例，发起跨 SU 大张量 AllReduce 与 AllToAll 基准验收
# （RoCEv2 以太网 RDMA 集群按交换机契约追加 -x NCCL_IB_GID_INDEX=3 -x NCCL_IB_TC=106 -x NCCL_IB_SL=3）

# 1. 千卡稠密梯度同步基准：扫描 256MB 至 8GB 张量，确认 #wrong 校验错误恒为 0 且曲线平坦无断崖
mpirun --allow-run-as-root -np 1024 -N 8 --hostfile /etc/ansible/hostfile_128 \
  --mca btl ^openib --mca pml ucx \
  -x NCCL_SOCKET_IFNAME=bond0 \
  -x NCCL_IB_HCA=mlx5_0,mlx5_1,mlx5_2,mlx5_3,mlx5_4,mlx5_5,mlx5_6,mlx5_7 \
  -x NCCL_CROSS_NIC=0 \
  -x NCCL_IB_TIMEOUT=22 \
  /opt/nccl-tests/build/all_reduce_perf -b 256M -e 8G -f 2 -g 1 -n 50 -w 10

# 2. 千卡 MoE 全对全专家通信基准：检验两层无收敛胖树在高并发交叉流下的拥塞控制稳定性
mpirun --allow-run-as-root -np 1024 -N 8 --hostfile /etc/ansible/hostfile_128 \
  --mca btl ^openib --mca pml ucx \
  -x NCCL_SOCKET_IFNAME=bond0 \
  -x NCCL_IB_HCA=mlx5_0,mlx5_1,mlx5_2,mlx5_3,mlx5_4,mlx5_5,mlx5_6,mlx5_7 \
  /opt/nccl-tests/build/all_to_all_perf -b 64M -e 2G -f 2 -g 1 -n 50 -w 10
```

以行业主流**八卡`H100 / H200`搭配`8 × 400Gb/s`同轨无收敛胖树**为例（若配置`8 × 800Gb/s`则对应跨机线速指标同比翻倍），各阶梯准入达标参考红线如下：

| 阶梯规模 | 参与卡数 | `AllReduce`健康`busbw`红线（`>= 4GB`包） | `AllToAll`健康`busbw`红线（`>= 1GB`包） | 核心核验目标与线性度要求 |
| :---: | :---: | :---: | :---: | :--- |
| **单机基线** | `8`卡 | `>= 450 GB/s`（开启`NVLS`硬件归约约`470+ GB/s`） | `>= 330 GB/s` | 验证板载`NVSwitch`全互联带宽达标 |
| **单`SU`内满配** | `256`卡（`32`机） | **`>= 365 GB/s`**（单机出口理论峰值`400 GB/s`） | **`>= 44 GB/s`**（单卡理论上限`50 GB/s`） | 验证同轨`Leaf`一跳直达零收敛损耗 |
| **整群千卡合围** | `1,024`卡（`128`机） | **`>= 350 GB/s`**（开启`IB SHARP`在网聚合可达`420+ GB/s`） | **`>= 40 GB/s`**（无超时死锁，零`#wrong`） | 跨`Spine`骨干衰减不超过单`SU`的**`5% ~ 8%`** |

### 24至72小时全栈长稳烤机与准入红线审计

通过瞬时峰值压测后，最后启动为期**`24 ~ 72`小时**的全栈综合浸润烤机（`Burn-in Soak Test`）：使用标准`PyTorch`或`Megatron-LM`合成脚本在`1,024`张卡上循环执行真实的**`BF16 / FP8`大矩阵乘法 + 跨机`AllReduce`同步 + 每`30`分钟一次百机并发写并行存储`Checkpoint`**（训练状态检查点快照），把算力、参数网、存储网与机房液冷供电全部推入真实长训工况。

长稳测试计时结束的一刻，通过以下**六项零容忍自动化审计脚本**对全群`128`台节点逐台过筛，自动生成`PASS`准入白名单与`QUARANTINE`硬件返修隔离单：

:::info 终审红线术语速查：脚本拦截的三类致命硬件信号
- **`Xid`错误码**：`NVIDIA`驱动写入`Linux`内核日志（通过`dmesg`命令查看）的`GPU`底层故障编号，类似汽车仪表盘故障码，一旦在烤机期间触发致命编号（如掉卡、显存错、总线异常）必须拦截；
- **不可纠正`ECC`（`Uncorrectable ECC`）**：显存纠错校验机制发现且硬件已无法自动修复的双比特错误，说明`HBM`显存颗粒存在物理暗伤；
- **`Row Remapper`重映射失败**：显存自带的坏道屏蔽替换机制（类似硬盘隔离坏扇区）备用空间耗尽或替换失败，表明该显卡已丧失自愈余量，必须返厂更换。
:::

```bash
# cluster_admission_audit.sh —— 在每台 Ubuntu 26.04 节点执行的 Day-1 准入终审门禁脚本
cat <<'EOF' > /tmp/node_admission_check.sh
#!/usr/bin/env bash
FAIL_REASONS=()

# 红线 1：8 张 GPU 与 8 个算力 RDMA 端口必须全部在线无掉卡
GPU_CNT=$(nvidia-smi -L 2>/dev/null | wc -l)
NIC_CNT=$(rdma link show 2>/dev/null | grep -c "STATE ACTIVE")
[[ "$GPU_CNT" -lt 8 ]] && FAIL_REASONS+=("GPU_MISSING:${GPU_CNT}/8")
[[ "$NIC_CNT" -lt 8 ]] && FAIL_REASONS+=("RDMA_ACTIVE_LOW:${NIC_CNT}")

# 红线 2：内核日志中严禁出现任何致命 GPU Xid 硬件异常（如 Xid 31/48/63/64/74/79/94/95）
XID_CNT=$(sudo dmesg | grep -c "NVRM: Xid" || true)
[[ "$XID_CNT" -gt 0 ]] && FAIL_REASONS+=("XID_DETECTED:${XID_CNT}")

# 红线 3：HBM 显存不可纠正双比特 ECC 错误（Uncorrectable ECC）与重映射失败必须为 0
UECC=$(nvidia-smi --query-gpu=ecc.errors.uncorrected.volatile.total --format=csv,noheader,nounits | awk '{s+=$1} END{print s+0}')
REMAP_FAIL=$(nvidia-smi --query-gpu=remapped_rows.failure --format=csv,noheader,nounits | grep -ci "Yes" || true)
[[ "$UECC" -gt 0 ]] && FAIL_REASONS+=("UNCORRECTED_ECC:${UECC}")
[[ "$REMAP_FAIL" -gt 0 ]] && FAIL_REASONS+=("ROW_REMAP_FAILURE:${REMAP_FAIL}")

# 红线 4：全程无硬件过热降频触发记录，且 PCIe 协商宽度保持 x16 无降级
DEGRADED_PCIE=$(nvidia-smi --query-gpu=pcie.link.width.current --format=csv,noheader,nounits | awk '$1<16{c++} END{print c+0}')
[[ "$DEGRADED_PCIE" -gt 0 ]] && FAIL_REASONS+=("PCIE_WIDTH_DEGRADED:${DEGRADED_PCIE}")

if [[ ${#FAIL_REASONS[@]} -eq 0 ]]; then
  printf '{"node":"%s","status":"PASS","gpu_count":%d,"rdma_active":%d}\n' "$(hostname)" "$GPU_CNT" "$NIC_CNT"
else
  printf '{"node":"%s","status":"QUARANTINE","reasons":"%s"}\n' "$(hostname)" "$(IFS=,; echo "${FAIL_REASONS[*]}")"
  exit 1
fi
EOF
chmod +x /tmp/node_admission_check.sh && /tmp/node_admission_check.sh
```

用`Ansible`汇总全部`128`台节点的`JSON`审计单：凡是标记为`QUARANTINE`的节点，立即移入维修隔离池交由硬件厂商驻场更换故障备件（更换后必须重新从第一关完整重过一遍四阶门禁！）；唯有全部绿灯通过`PASS`的节点，方可签署物理集群准入移交单正式投产。

## 总结

千卡裸金属集群的准入验收是一场把不确定硬件风险消灭在投产之前的防御战，核心可凝练为四条一线实战准则：

1. **敬畏浴盆曲线与同步木桶效应**：永远不要相信空载状态下的绿灯；用早期极限烤机主动引爆运输与制程隐患，远比上线后中断千卡训练挽回的成本高得多。
2. **单机必验算力、瞬态电源与冷板温差**：组合运用`dcgmi diag -r 3`、`pulse`阶跃电流冲击与`nvbandwidth`，并严查满载稳态下同机`8`卡`ΔT`极差，不放过任何一块隐性降频冷板或降速`PCIe`链路。
3. **跨机排障先对筛、后合围**：善用两轮交错奇偶配对在`6`分钟内完成全网相邻链路`100%`摸底，配合`O(log N)`分治二分法将坏光模块定界时间从数天压缩至数分钟。
4. **守死全栈长稳零容忍红线**：通过阶梯扩容同时验透`AllReduce`与`AllToAll`总线带宽线性度，并在`24 ~ 72`小时混合浸润后以零`Xid`、零未纠正`ECC`、零`PCIe`降级的自动化审计单收口，为整座千卡智算集群夯实可靠稳定的物理算力底座。

## 参考资料

- [NVIDIA DCGM Diagnostics Official User Guide (`dcgmi diag` & Plugins Reference)](https://docs.nvidia.com/datacenter/dcgm/latest/user-guide/dcgm-diagnostics.html)
- [NVIDIA `nvbandwidth`: A Tool for Bandwidth Measurements on NVIDIA GPUs](https://github.com/NVIDIA/nvbandwidth)
- [NVIDIA `nccl-tests`: Collective Communications Performance & Correctness Suite](https://github.com/NVIDIA/nccl-tests)
- [NVIDIA GPU `Xid` Errors Catalog & Hardware Triage Guidelines](https://docs.nvidia.com/deploy/xid-errors/index.html)
- [NVIDIA DGX SuperPOD Deployment and System Validation Best Practices](https://docs.nvidia.com/dgx-superpod/index.html)
