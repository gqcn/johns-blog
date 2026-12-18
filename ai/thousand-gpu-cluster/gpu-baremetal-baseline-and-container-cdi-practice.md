---
title: "08 | 智算节点GPU环境搭建实战：裸机极简驱动基线与容器化CDI透明注入"
url: "https://johng.cn/ai/thousand-gpu-cluster/gpu-baremetal-baseline-and-container-cdi-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/gpu-baremetal-baseline-and-container-cdi-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 二、单机基石：算力芯片、主机拓扑与底层通信栈 / 2.1 智算芯片架构与CUDA运行时"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-30"
updated: "2026-12-18"
description: "宿主机装满Toolkit沦为依赖泥潭、凌晨内核自动更新导致整机丢卡、多团队容器CUDA版本打架，是智算节点交付最高频的运维深坑。以Ubuntu 26.04 LTS八卡裸金属服务器为例，完整落地极简开源驱动基线、持久化与五信号巡检、声明式CDI容器注入及GPU Operator选型实践。"
keywords: ["千卡集群实战", "Ubuntu 26.04 LTS", "GPU驱动安装", "nvidia-open", "开源内核模块", "apt-mark hold", "Persistence Mode", "nvidia-persistenced", "nvidia-smi巡检", "nvidia-container-toolkit", "CDI容器设备接口", "containerd", "Docker GPU", "LimitMEMLOCK", "GPU Operator"]
---

# 08 | 智算节点GPU环境搭建实战：裸机极简驱动基线与容器化CDI透明注入

## 节点交付：从依赖泥潭到极简基线

![智算节点极简无状态交付基线：告别工作站混装依赖泥潭，在Ubuntu 26.04裸机仅装NVIDIA驱动与Container Toolkit，支撑上层多版本CUDA容器物理分卡隔离](https://johng.cn/assets/images/image-d5bb00dc6be14aaf9cfad7edcf2d279c.webp)

在前面的文章中，我们从五层软件栈出发，厘清了“底层驱动底座与上层`CUDA`工具链解耦”的核心设计哲学。现在，我们把这套理论直接落到机房一线交付现场，集中攻克平台与运维工程师上架八卡服务器时最常踩中的三类工程深坑：

- 宿主机到底应该装哪些组件？为什么在个人工作站上屡试不爽的“全套`Driver + CUDA Toolkit + Anaconda`”装法，搬进生产集群不到半年就会沦为无人敢动的“依赖泥潭”？
- 为什么新机装好驱动后，首次运行`nvidia-smi`或拉起任务会莫名卡顿好几秒？为什么运行得好好的八卡节点，某天凌晨重启后突然整机“丢卡”？
- 一台八卡服务器同时承接多个算法团队，A团队老模型依赖`CUDA 12.6`，B团队最新框架要求`CUDA 13.3`，怎样在`Docker`与`Kubernetes`（`containerd`）中实现物理级分卡隔离、多版本和平共处，并一次性补齐锁页内存与共享内存红线？

在生产级千卡智算集群中，宿主机严格遵循**极简无状态基线原则**：

**宿主机只装两样东西**：匹配的**数据中心级`NVIDIA Driver`**（提供第④、⑤层内核模块与`libcuda.so`）+ **`NVIDIA Container Toolkit`**（负责把设备与驱动库只读注入容器）；**宿主机上完全不需要安装庞大的`CUDA Toolkit`**！

以下全部实操步骤均以**`Ubuntu 26.04 LTS`（代号`Resolute Raccoon`，默认搭载`Linux 7.0`内核）**八卡裸金属服务器为例，一步步给出可直接复用的命令与配置文件，建立干净稳健的裸机基线并完成容器化透明注入验收。

## 裸机驱动交付：自检、开源模块与版本双锁定

![Ubuntu 26.04裸机开源驱动标准化交付：屏蔽nouveau、通过官方APT源安装R595分支nvidia-open开源内核模块及apt-mark hold与unattended-upgrades双保险锁版](https://johng.cn/assets/images/image-1-c2bcd1e1bc4d1f109e175af67ea2a70f.webp)

### 装机前自检与屏蔽nouveau驱动

新机上架安装驱动前，先确认系统版本、`Linux`内核、`PCIe`显卡识别状态，并彻底屏蔽`Linux`自带的开源驱动`nouveau`，防止其抢占显卡设备文件导致官方内核模块加载失败。虽然官方`apt`仓库包通常会自动写入黑名单，但裸机初始化阶段显式配置并核验是生产排障的必经动作：

```bash
# 1. 确认操作系统为 Ubuntu 26.04 LTS 及当前运行内核版本，并检查 PCIe 显卡识别数量
lsb_release -a && uname -r
lspci | grep -i nvidia

# 2. 检查开源 nouveau 驱动是否已被加载（若输出为空则未加载）
lsmod | grep nouveau

# 3. 写入内核模块黑名单配置，禁止开机自动加载 nouveau
cat <<'EOF' | sudo tee /etc/modprobe.d/blacklist-nouveau.conf
blacklist nouveau
options nouveau modeset=0
EOF

# 4. 重建 initramfs 引导镜像并重启生效（重启后再次执行 lsmod | grep nouveau 应无任何输出）
sudo update-initramfs -u
sudo reboot
```

### 通过官方APT仓库安装nvidia-open开源内核模块

裸机安装驱动需要遵循两条核心工程规范：**优先走官方`APT`软件源而非手工跑`.run`脚本**（自动接管`DKMS`模块编译与依赖清理），以及**按芯片代际选对开源内核模块分支**——自`R560+`驱动起，`NVIDIA`官方已将**开源内核模块（`Open Kernel Modules`）**确立为数据中心默认分支，且新一代`Blackwell`架构已**强制要求**开源分支。

在`Ubuntu 26.04 LTS`上，官方`ubuntu2604`软件源引入了统一的分支锁定元包（`nvidia-driver-pinning-<分支号>`）与`nvidia-open`元包。下面以原生适配`Linux 7.0`内核、最高支持`CUDA 13.2`的**`R595`生产分支（`Production Branch`）**为例（若机房追求超长周期稳定，也可替换为`R580 LTSB`长期支持分支`nvidia-driver-pinning-580`）：

```bash
# 1. 安装当前内核对应的头文件与 DKMS 编译依赖
sudo apt-get update
sudo apt-get install -y linux-headers-$(uname -r) build-essential dkms wget ca-certificates

# 2. 导入 NVIDIA 官方 Ubuntu 26.04 (ubuntu2604) 软件源密钥环并刷新索引
wget https://developer.download.nvidia.com/compute/cuda/repos/ubuntu2604/x86_64/cuda-keyring_1.1-1_all.deb
sudo dpkg -i cuda-keyring_1.1-1_all.deb
sudo apt-get update

# 3. 锁定 R595 生产分支，仅安装开源内核模块驱动与持久化守护进程（绝不安装 cuda-toolkit）
sudo apt-get install -y nvidia-driver-pinning-595
sudo apt-get install -y nvidia-open nvidia-persistenced

# 4. 重启节点加载新编译的内核模块
sudo reboot
```

:::tip 关于Ubuntu自带驱动源与Secure Boot的补充说明
1. **使用`Ubuntu 26.04`原生受限仓库时的等价命令**：若内网仅同步了`Ubuntu`官方镜像源而未镜像`NVIDIA CUDA`源，可先用`sudo ubuntu-drivers list --gpgpu`查看可用服务端开源分支，再执行`sudo apt-get install -y nvidia-driver-595-open nvidia-persistenced`安装；但在需要全集群小版本严格一致的跨节点大集群交付中，通常优先采用上述`NVIDIA`官方源加`nvidia-driver-pinning-*`方案，便于统一版本基线。
2. **`Secure Boot`（安全启动）处理**：若物理机`BIOS`开启了`Secure Boot`，重启后可能出现`modprobe: ERROR: could not insert 'nvidia': Key was rejected by service`。生产智算节点通常在`BIOS`中统一关闭`Secure Boot`；若安全合规要求必须开启，则需在重启前执行`sudo mokutil --import /var/lib/shim-signed/mok/MOK.der`并在开机蓝色`MOK Manager`界面完成密钥注册。
:::

### 锁定内核与驱动版本防范自动升级失联

`Ubuntu`服务器默认启用了`unattended-upgrades`自动安全更新。如果不做版本冻结，某天凌晨系统悄悄升级了`Linux`内核，重启后老版本`nvidia.ko`与新内核失配，整台八卡服务器就会瞬间“丢卡”。因此驱动装好后，必须同时使用`apt-mark hold`与`50unattended-upgrades`黑名单做双保险锁定：

```bash
# 1. 锁定当前正在运行的 Linux 内核、头文件及默认内核元包
sudo apt-mark hold linux-image-$(uname -r) linux-headers-$(uname -r) \
  linux-image-generic linux-headers-generic

# 2. 锁定 NVIDIA 开源驱动元包、分支锁定包与持久化服务
sudo apt-mark hold nvidia-open nvidia-driver-pinning-595 nvidia-persistenced

# 3. 核验当前处于 hold 状态的软件包清单
sudo apt-mark showhold
```

接着在`/etc/apt/apt.conf.d/50unattended-upgrades`的`Unattended-Upgrade::Package-Blacklist`区块中追加正则黑名单（注意此处采用`Python`正则语法，且默认匹配包名开头，切勿写成`shell`通配符`nvidia-*`）：

```text
Unattended-Upgrade::Package-Blacklist {
    "^(lib)?nvidia-";
    "^cuda";
    "^linux-image-";
    "^linux-headers-";
    "^linux-modules-";
};
```

保存后执行一次空跑校验，确认黑名单正则无语法错误且生效：

```bash
sudo unattended-upgrades --dry-run --debug
```

## 持久化守护进程与nvidia-smi五信号健康巡检

![启用nvidia-persistenced消除休眠唤醒卡顿，并围绕Persistence-M、Perf功耗档位、显存残留、Volatile Uncorr. ECC与MIG状态建立五信号入群巡检基线](https://johng.cn/assets/images/image-3-0473225ad172776776c1df9b720c785e.webp)

驱动就绪后，**上线前必做的第一件事是开启持久化守护进程（`Persistence Mode`）**。刚装好驱动的裸机藏着一个隐蔽陷阱：当机器上暂时没有任何`CUDA`进程运行时，`Linux`内核驱动为了省电会自动去初始化（`De-initialize`）整机`8`张显卡的硬件状态；等到下一个任务或`nvidia-smi`巡检命令进来时，又要重新唤醒初始化`8`张大显存显卡，白白卡顿**`2 ~ 5`秒**甚至导致健康探针超时！

因此所有生产节点必须启用`nvidia-persistenced`系统服务让驱动保持常驻就绪，并完成模块与显卡自检：

```bash
# 1. 启动并设为开机自启 NVIDIA 持久化守护服务，并检查服务运行态
sudo systemctl enable --now nvidia-persistenced
sudo systemctl status nvidia-persistenced --no-pager

# 2. 验证核心内核模块是否成功加载（注：未安装 RDMA/OFED 网卡驱动的纯单机暂看不到 nvidia_peermem 属正常）
lsmod | grep -E "nvidia|peermem"

# 3. 检查整机 GPU 硬件识别、驱动版本、持久化与显存健康状态
nvidia-smi

# 4. 生产自动化巡检常用方式：以 CSV 结构化格式一次性拉取五项核心健康指标
nvidia-smi --query-gpu=index,name,persistence_mode,pstate,temperature.gpu,power.draw,power.limit,memory.used,memory.total,ecc.errors.uncorrected.volatile.total,mig.mode.current --format=csv
```

敲下`nvidia-smi`后，终端会打印出类似下面这样的八卡整机状态总览表（依次列出`0 ~ 7`号卡及显存进程表，此处以`...`缩略省略中间`2 ~ 6`号卡输出）：

```text
+-----------------------------------------------------------------------------------------+
| NVIDIA-SMI 595.71.05              Driver Version: 595.71.05      CUDA Version: 13.2     |
|-----------------------------------------+------------------------+----------------------+
| GPU  Name                 Persistence-M | Bus-Id          Disp.A | Volatile Uncorr. ECC |
| Fan  Temp   Perf          Pwr:Usage/Cap |           Memory-Usage | GPU-Util  Compute M. |
|                                         |                        |               MIG M. |
|=========================================+========================+======================|
|   0  NVIDIA H100 80GB HBM3          On  |   00000000:1B:00.0 Off |                    0 |
| N/A   62C    P0            585W / 700W  |   72450MiB / 81559MiB  |     98%      Default |
|                                         |                        |             Disabled |
+-----------------------------------------+------------------------+----------------------+
|   1  NVIDIA H100 80GB HBM3          On  |   00000000:43:00.0 Off |                    0 |
| N/A   61C    P0            578W / 700W  |   72410MiB / 81559MiB  |     97%      Default |
|                                         |                        |             Disabled |
+-----------------------------------------+------------------------+----------------------+
|   ...  (GPU 2 ~ 6 omitted)              |          ...           |         ...          |
+-----------------------------------------+------------------------+----------------------+
|   7  NVIDIA H100 80GB HBM3          On  |   00000000:DF:00.0 Off |                    0 |
| N/A   63C    P0            590W / 700W  |   72480MiB / 81559MiB  |     99%      Default |
|                                         |                        |             Disabled |
+-----------------------------------------+------------------------+----------------------+

+-----------------------------------------------------------------------------------------+
| Processes:                                                                              |
|  GPU   GI   CI              PID   Type   Process name                        GPU Memory |
|        ID   ID                                                               Usage      |
|=========================================================================================|
|    0   N/A  N/A          128401      C   python3                               72018MiB |
|    1   N/A  N/A          128402      C   python3                               71980MiB |
|  ...   (GPU 2 ~ 6 processes omitted)                                                ... |
|    7   N/A  N/A          128408      C   python3                               72046MiB |
+-----------------------------------------------------------------------------------------+
```

日常巡检节点健康度时，无需被满屏字符晃花眼，对照上表位置紧盯以下**五个生产核心信号位**即可快速定界并执行处置命令：

| `nvidia-smi`关键字段 | 字段含义与健康生产基线 | 异常表现与一线排障指令 |
| :---: | :--- | :--- |
| **`Persistence-M`** | 持久化模式开关，基线必须为**`On`** | 若为`Off`，冷启动与巡检会出现秒级卡顿，执行`journalctl -u nvidia-persistenced -n 50`排查守护进程 |
| **`Perf`与`Pwr:Usage/Cap`** | 性能档位（`P0`最高、`P8`空闲）与功耗上限，满载应稳居**`P0`** | 满载却掉入`P2~P8`且温度`>83°C`，用`nvidia-smi -q -d PERFORMANCE`核查过热或供电降频原因 |
| **`Memory-Usage`** | 已占显存与总显存，应随业务启停平稳回落 | 无可见`PID`却残留数十`GB`占用，常见于僵尸容器残留，执行`sudo fuser -v /dev/nvidia*`定位宿主机真实进程 |
| **`Volatile Uncorr. ECC`** | 自重启以来**不可纠正显存纠错（`ECC`）计数**，**必须严格为`0`** | 一旦出现`>0`的双比特不可纠正错误，训练必崩，需立刻摘除节点调度并报修换卡 |
| **`MIG M.`** | 硬件物理拆卡模式，整卡训练池统一应为**`Disabled`** | 若误开`Enabled`却未建子卡实例，任务会报无卡可用，执行`sudo nvidia-smi -i 0 -mig 0`关闭并按提示重置 |

## 容器化GPU透明注入原理与官方镜像选型

![NVIDIA Container Toolkit只读挂载驱动与设备节点机理、业务镜像禁装驱动规范、官方base/runtime/devel基础镜像选型及OCI Hook向声明式CDI演进](https://johng.cn/assets/images/image-4-8684ca80032724be069f3097cc31892d.webp)

保持了宿主机的干净纯粹后，回到开篇第三个问题：不同算法团队的`CUDA 12.6`与`CUDA 13.x`（甚至更早的`CUDA 11.8`）容器是怎样安全共享同一台`Ubuntu 26.04 LTS`八卡宿主机的？

先从最朴素的常识想起：**为什么你直接跑一个普通的`docker run --rm ubuntu:26.04 nvidia-smi`会报错找不到命令或显卡**？因为容器通过`Linux Namespace`做了文件系统与设备隔离——容器里面既看不见宿主机的`/dev/nvidia0~7`硬件设备节点，也没有宿主机安装好的`libcuda.so`用户态驱动库。虽然理论上可以手工写一长串`--device`和`-v`把宿主机几十个设备与`.so`文件硬塞进容器，但路径脆弱极易漏挂。

**`NVIDIA Container Toolkit`存在的根本意义，就是在容器启动的瞬间，把宿主机第④层的`libcuda.so`驱动库与调度器分配给该容器的`/dev/nvidiaX`设备文件，自动、只读、精准地“借”进容器内部**——从而实现**“驱动沉底共享、工具包随箱隔离”**的经典架构：

![容器化环境下GPU驱动与CUDA Toolkit解耦架构：宿主机共享单一内核态与用户态CUDA Driver，上层不同业务容器各自封装独立的CUDA Toolkit运行时库](https://johng.cn/assets/images/image-2-27cf80ed00100f498915973501ff0342.webp)

:::warning 容器镜像构建规范：严禁在业务镜像内安装NVIDIA Driver！
由于所有容器与宿主机共享同一个`Linux`内核（即共享同一份内核态`nvidia.ko`），第④层用户态驱动`libcuda.so`的版本号必须与宿主机`nvidia.ko`做到**一字不差严格对齐**！业务镜像只需基于官方`CUDA`基础镜像打包第①~③层的`CUDA Toolkit`与框架；至于`libcuda.so`和`/dev/nvidia*`设备文件，**必须在容器启动瞬间由宿主机运行时动态挂载进去**，否则一旦镜像自带的驱动库覆盖了挂载文件，将直接报`Failed to initialize NVML: Driver/library version mismatch`瘫痪！
:::

### 官方CUDA基础镜像三类变体选型（base / runtime / devel）

顺手掌握一个业务打镜像时极其常用的选型常识：`NVIDIA`官方镜像仓库（`nvcr.io/nvidia/cuda`）按`<CUDA版本>-<变体>-<系统版本>`命名（例如`Ubuntu 26.04`对应的`13.3.1-runtime-ubuntu26.04`），为每个`CUDA`版本提供了**三种体量递进的标签变体**，按需选取可把镜像体积缩小几倍：

| **官方镜像标签后缀** | 内置核心内容 | 典型体积 | 适用业务场景 |
| :---: | :--- | :---: | :--- |
| **`-base`** | 仅含最精简的`libcudart`运行时与环境约定，不含数学加速库 | 约百`MB` | 已自带全套运行时的精简`PyTorch`镜像，或单机连通性探针测试 |
| **`-runtime`** | 在`base`基础上补齐`cuBLAS`、`cuFFT`、`NCCL`等数学与通信库 | 约`1 ~ 2 GB` | 直接运行已编译好的深度学习训练与在线推理服务（可按需选`-cudnn-runtime`） |
| **`-devel`** | 在`runtime`基础上补齐`nvcc`编译器、头文件与调试工具 | 约`3 ~ 5 GB+` | 需要现场源码编译自定义`CUDA`算子（如`FlashAttention`、`vLLM`源码构建）的研发镜像 |

### 从Legacy OCI Hook演进到现代CDI声明式标准

那么宿主机容器运行时（单机常用的`Docker`或`Kubernetes`底层的`containerd`）是如何在启动瞬间完成精准挂载与分卡隔离的？这一机制经历了两代演进：

- **早期拦截模式（`Legacy OCI Prestart Hook`）**：把容器默认运行时包裹一层`nvidia-container-runtime`，在底层`runc`拉起容器进程前触发钩子函数，临时往容器里塞入环境变量指定的`/dev/nvidiaX`设备与宿主机`.so`动态库，链路较黑盒且对无根容器等场景兼容性一般。
- **现代云原生标准模式——`CDI`（`Container Device Interface`，容器设备接口）**：自`NVIDIA Container Toolkit v1.14+`、`Docker v25+`与`Kubernetes 1.28+`起，业界全面转向标准化的**声明式`CDI`架构**。管理员只需生成一份静态描述清单`/etc/cdi/nvidia.yaml`，清清楚楚写明每张`GPU`（甚至每个`MIG`子切片）需要挂载哪几个`/dev/nvidia*`字符设备与宿主机`libcuda.so`路径；容器运行时直接原生读取这份清单即可完成透明挂载！

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 540, "nodeSpacing": 20, "rankSpacing": 24, "padding": 16, "subGraphTitleMargin": {"top": 12, "bottom": 16}}}}%%
flowchart LR
    Gen["nvidia-ctk cdi generate<br/>扫描宿主机驱动库与设备节点"] ==> Spec["生成标准声明式清单<br/>/etc/cdi/nvidia.yaml"]
    Spec ==> Runtime["容器运行时（Docker / containerd）<br/>请求分配如 nvidia.com/gpu=0"]
    Runtime ==> Mount["隔离注入目标容器命名空间：<br/>① 仅挂载 /dev/nvidia0 + nvidiactl + uvm<br/>② 只读挂载宿主机 libcuda.so 与 NVML 库"]
```

这样一来，假设调度器只把`0`号卡分给容器A、把`1`号卡分给容器B，那么容器A的`/dev`目录下就**物理上只存在`/dev/nvidia0`**，完全看不见也摸不着旁边的其他`7`张卡，实现了内核设备级的严密多租户隔离。

## Ubuntu 26.04容器CDI配置与多版本验证

![生成/etc/cdi/nvidia.yaml声明式清单、配置Docker与containerd启用CDI及LimitMEMLOCK无上限锁页配额，并在单机同跑CUDA 13.3与12.6完成四项隔离验收](https://johng.cn/assets/images/image-5-defbb4335d2279b13d020102ae7fc7c4.webp)

下面在已完成驱动基线的`Ubuntu 26.04 LTS`宿主机上，完整走一遍从安装工具包、生成`CDI`清单、配置`Docker / containerd`到单机多版本验证的全部操作。

### 安装NVIDIA Container Toolkit

`NVIDIA Container Toolkit`提供跨`Ubuntu`版本通用的`deb`稳定仓库，在`Ubuntu 26.04 LTS`宿主机上导入官方`GPG`密钥并安装即可：

```bash
# 1. 安装基础证书与下载工具
sudo apt-get update && sudo apt-get install -y --no-install-recommends \
  ca-certificates curl gnupg2

# 2. 导入 NVIDIA Container Toolkit 官方 GPG 密钥与 APT 软件源
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey \
  | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg

curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
  | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
  | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list

# 3. 安装工具包、校验版本并纳入版本锁定清单
sudo apt-get update
sudo apt-get install -y nvidia-container-toolkit
nvidia-ctk --version
sudo apt-mark hold nvidia-container-toolkit nvidia-container-toolkit-base libnvidia-container-tools libnvidia-container1
```

### 生成CDI设备清单并查看声明式注入结构

安装完`nvidia-ctk`后，第一步是扫描当前`Ubuntu 26.04 LTS`宿主机的驱动库与`/dev/nvidia*`设备节点，生成标准的`/etc/cdi/nvidia.yaml`清单（注意：后续每次升级宿主机显卡驱动或变更`MIG`切片后，都需要重新执行一次该命令以刷新路径）：

```bash
# 1. 生成宿主机声明式 CDI 设备清单
sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml

# 2. 列出容器运行时可识别的全部 CDI 设备名（八卡机会列出 0~7、各卡 UUID 以及 all）
nvidia-ctk cdi list
```

正常情况下，`nvidia-ctk cdi list`会输出类似`nvidia.com/gpu=0`、`nvidia.com/gpu=1`直至`nvidia.com/gpu=all`的设备列表。打开生成的`/etc/cdi/nvidia.yaml`，可以直观看到`CDI`把“按卡注入设备节点+只读挂载宿主机驱动库”完全白盒化为了声明式配置（节选关键结构如下）：

```yaml
cdiVersion: "0.6.0"
kind: nvidia.com/gpu
containerEdits:
  deviceNodes:
    - path: /dev/nvidiactl
    - path: /dev/nvidia-uvm
    - path: /dev/nvidia-uvm-tools
  hooks:
    - hookName: createContainer
      path: /usr/bin/nvidia-ctk
      args: ["nvidia-ctk", "hook", "update-ldcache", "--folder", "/usr/lib/x86_64-linux-gnu"]
  mounts:
    - containerPath: /usr/bin/nvidia-smi
      hostPath: /usr/bin/nvidia-smi
      options: [ro, nosuid, nodev, bind]
    - containerPath: /usr/lib/x86_64-linux-gnu/libcuda.so.595.71.05
      hostPath: /usr/lib/x86_64-linux-gnu/libcuda.so.595.71.05
      options: [ro, nosuid, nodev, bind]
devices:
  - name: "0"
    containerEdits:
      deviceNodes:
        - path: /dev/nvidia0
  - name: all
    containerEdits:
      deviceNodes:
        - path: /dev/nvidia0
        # 其余物理卡 /dev/nvidia1 ~ /dev/nvidia7 依次列出
```

### 配置Docker与containerd启用CDI及锁页内存基线

根据节点定位（单机开发/压测用`Docker`，`Kubernetes`算力节点用`containerd`），分别完成容器运行时集成。

**场景一：单机`Docker`（`v25+`）启用`CDI`**

```bash
# 写入 NVIDIA 运行时与 CDI 特性开关并重启 Docker
sudo nvidia-ctk runtime configure --runtime=docker --cdi.enabled=true
sudo systemctl restart docker
```

执行后检查`/etc/docker/daemon.json`，确认已包含`"features": { "cdi": true }`以及`nvidia`运行时条目：

```json
{
  "features": {
    "cdi": true
  },
  "runtimes": {
    "nvidia": {
      "args": [],
      "path": "nvidia-container-runtime"
    }
  }
}
```

**场景二：`Kubernetes`节点的`containerd`启用`CDI`与全局锁页内存配额**

```bash
# 1. 为 containerd 注册 NVIDIA 运行时并开启 CDI 支持
sudo nvidia-ctk runtime configure --runtime=containerd --cdi.enabled=true
```

检查`/etc/containerd/config.toml`（或其`conf.d`子配置），确保`CRI`插件开启了`enable_cdi = true`（`Ubuntu 26.04 LTS`常搭配的`containerd 2.x`使用`io.containerd.cri.v1.runtime`，较早的`containerd 1.7.x`使用`io.containerd.grpc.v1.cri`）：

```toml
# containerd 2.x 配置段示例（1.7.x 对应 [plugins."io.containerd.grpc.v1.cri".containerd]）
[plugins."io.containerd.cri.v1.runtime"]
  enable_cdi = true
```

同时，如[GPU驱动与CUDA运行时原理解析](https://johng.cn/ai/thousand-gpu-cluster/gpu-driver-and-cuda-runtime-principles)所述，主机锁页内存（`Pinned Memory`）与`RDMA / NCCL`通信注册缓冲区强依赖无上限的`RLIMIT_MEMLOCK`。由于`Kubernetes Pod`规范无法像`docker run`那样直接传递`--ulimit memlock=-1:-1`，生产智算节点必须在`systemd`层面为`containerd.service`放开`LimitMEMLOCK=infinity`，让节点上拉起的所有训推容器自动继承无上限的锁页内存配额：

```bash
# 2. 通过 systemd 独立覆盖配置为 containerd 全局放开 RLIMIT_MEMLOCK，避免直接修改默认 service 文件
sudo mkdir -p /etc/systemd/system/containerd.service.d
cat <<'EOF' | sudo tee /etc/systemd/system/containerd.service.d/memlock.conf
[Service]
LimitMEMLOCK=infinity
EOF

# 3. 重载配置并重启 containerd 生效
sudo systemctl daemon-reload
sudo systemctl restart containerd
```

### 单卡隔离自检与多版本CUDA共存验证

配置完成后，在同一台`Ubuntu 26.04 LTS`（`R595`驱动，上限`CUDA 13.2`）宿主机上运行两条自检命令，同时验证**单卡设备隔离**、**`memlock`与`/dev/shm`双内存红线**以及**跨版本`CUDA`共存法则**：

```bash
# 验证一：仅隔离挂载第 0 号 GPU，配齐 memlock 与 /dev/shm 红线，运行 Ubuntu 26.04 原生 CUDA 13.3 容器
# （注：R595 驱动满足 CUDA 13.x 最低基线 >= 580，触发同主版本次版本兼容，无须升级宿主机驱动）
docker run --rm \
  --device nvidia.com/gpu=0 \
  --ulimit memlock=-1:-1 \
  --shm-size=16g \
  nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04 \
  bash -c 'ls -l /dev/nvidia* && nvidia-smi -L && echo "memlock: $(ulimit -l)" && df -h /dev/shm'

# 验证二：在同一台 Ubuntu 26.04 宿主机上，把第 1 号卡分配给旧版 CUDA 12.6 容器
# （注：CUDA 12.6 发布早于 Ubuntu 26.04，官方仅提供 ubuntu24.04 镜像；容器用户态 OS 与宿主机完全解耦，且驱动向后兼容）
docker run --rm \
  --device nvidia.com/gpu=1 \
  --ulimit memlock=-1:-1 \
  --shm-size=16g \
  nvcr.io/nvidia/cuda:12.6.3-base-ubuntu24.04 \
  nvidia-smi -L
```

核验第一条命令的终端输出应同时满足四项预期，即代表单机容器底座完全过关：

1. `ls -l /dev/nvidia*`仅能看到`/dev/nvidia0`、`/dev/nvidiactl`与`/dev/nvidia-uvm*`，看不见宿主机其他`7`张卡；
2. `nvidia-smi -L`仅列出被分配的那`1`张物理卡；
3. `memlock: unlimited`，确认锁页内存上限已放开；
4. `/dev/shm`容量显示为`16G`，不会触发`PyTorch DataLoader`的`Bus error`。

## 规模化延伸：宿主机预装对比GPU Operator

![千卡Kubernetes集群驱动交付选型：宿主机系统镜像预装对比GPU Operator驱动容器托管四维权衡，以及裸机预装内核底座加Operator托管上层插件混合架构](https://johng.cn/assets/images/image-6-5384dc31760fabc3db565c1495aa1915.webp)

当集群规模从单台服务器扩大到上百台千卡`Kubernetes`节点时，生产环境通常会引入云原生组件**[`NVIDIA GPU Operator`](https://github.com/NVIDIA/gpu-operator)**，将驱动、持久化服务、`Container Toolkit / CDI`、设备上报插件与`DCGM`监控统一纳入声明式运维体系。其中最常遇到的一个架构选型问题是：**到底应该像前文那样直接在宿主机预装驱动，还是改用`GPU Operator`内置的驱动容器镜像（`Driver Container`）自动下发驱动**？两者核心差异如下：

| 对比维度 | 宿主机直接预装驱动（标准化系统镜像/`Ansible`） | `GPU Operator`驱动容器镜像托管 |
| :---: | :--- | :--- |
| **启动耗时与故障半径** | 驱动随操作系统启动即就绪，不依赖`K8s`控制面与镜像仓库，便于入群前完成硬件烤机验收 | 节点重启后需拉取驱动镜像并加载模块，冷启动较慢，强依赖镜像仓库可用性；且驱动生命周期与`Pod`绑定，异常重建存在驱逐或死锁风险 |
| **多内核栈协同稳定性** | 易于与`DOCA/OFED`网卡驱动、`nvidia-peermem`、`Fabric Manager`及`GDS`统一编译联调与版本锁定 | 涉及`RDMA`高速网与`NVSwitch`等多内核模块耦合时，启动顺序竞争与节点内核版本不一致的排障成本更高 |
| **批量升级便利性** | 需结合`PXE`批量重装标准化系统镜像或`Ansible`分批变更，前期装机流水线投入略高 | 修改声明式配置即可滚动升级全集群驱动，节点操作系统侧零手工干预 |
| **主流适用场景** | **大规模裸金属高性能训推集群**、私有化/离线机房等多内核栈强耦合场景 | 公有云弹性节点池、异构中小规模推理或强调免预装快速滚动升级的集群 |

:::tip 常见疑问：GPU Operator驱动DaemonSet挂掉会影响存量业务吗？
需分“**挂掉瞬间**”与“**控制器重建**”两阶段看：
1. **挂掉瞬间**：内核模块受引用计数保护不会被强行卸载，已`mmap`加载`libcuda.so`的存量计算短期多可延续；但容器退场清理`/run/nvidia/driver`后，业务内新起子进程或探针调`nvidia-smi`会失败，且`NVSwitch`机型随`Pod`托管的`nvidia-fabricmanager`中断也会引发通信与上下文初始化异常。
2. **控制器重建**：`DaemonSet`立即拉起新`Pod`时，初始化容器**[`k8s-driver-manager`](https://github.com/NVIDIA/k8s-driver-manager)**若开启`ENABLE_GPU_POD_EVICTION=true`（常见默认策略），会**主动驱逐节点上所有占卡`Pod`**以便卸载旧模块（跨机同步训练会因单点丢失中断）；若关闭自动驱逐，则因模块在用无法卸载而陷入`Init:CrashLoopBackOff`死锁，节点无法再起新`GPU Pod`。

相比之下，宿主机预装驱动将内核模块、`libcuda.so`与`systemd`守护进程彻底独立于`K8s Pod`生命周期，上层设备插件或监控`Pod`重启不会触碰驱动或驱逐存量任务。
:::

结合集群形态与运维投入权衡，自建大规模裸金属生产环境常见的折中方案是**“裸机预装 + Operator上层托管”的混合架构**：在裸机交付阶段通过统一的`Ubuntu 26.04 LTS`系统镜像预装并锁定`nvidia-open`驱动（连同高速网卡与`NVSwitch`基础软件栈一并烤机验收），接入`Kubernetes`后再由`GPU Operator`关闭内置驱动容器、专注声明式托管设备插件、`CDI`与`DCGM`监控；而在公有云弹性池或无复杂跨机`RDMA`耦合的场景中，全容器化驱动托管则能显著减少镜像预装与维护成本。本专栏后续的`GPU Operator`集群部署实战也将延续本篇裸机驱动基线，采用这套“裸机预装驱动 + `Operator`上层托管”混合架构展开落地。

## 总结

至此，我们已经完整打通了从单颗智算芯片微架构、加速卡硬件形态选型、驱动与`CUDA`运行时底层原理，到裸机与容器化生产环境搭建的单卡全栈闭环。回顾本篇节点环境交付的实战要点，可重点落实以下三条上线核心规范：

1. **严守裸机极简交付与双保险锁版**：宿主机只通过官方`APT`源安装匹配的`nvidia-open`开源驱动分支与`NVIDIA Container Toolkit`，坚决不装`CUDA Toolkit`；提前拉黑`nouveau`，并用`apt-mark hold`与`50unattended-upgrades`正则黑名单冻结核与驱动版本，杜绝凌晨静默升级丢卡。
2. **常驻持久化与五信号验收**：上线前务必启用`nvidia-persistenced`消除休眠唤醒卡顿，并围绕`Persistence-M`、`Perf/Pwr`、`Memory-Usage`、`Volatile Uncorr. ECC`与`MIG M.`五个信号位建立自动化入群健康基线。
3. **声明式CDI注入与双内存红线**：严禁在业务容器镜像内混装显卡驱动，按需选用`-base / -runtime / -devel`官方基础镜像；使用`nvidia-ctk cdi generate`白盒化声明单卡隔离挂载，在`Docker`与`containerd`侧放开`memlock`与`/dev/shm`红线；规模化`Kubernetes`集群可结合底层耦合度与故障半径要求，在“裸机预装驱动 + `GPU Operator`上层托管”与全容器化驱动托管之间按场景权衡选型。

单卡软硬件运行基线全面就绪后，后续我们将正式把视角从单张加速卡扩展到整台八卡服务器，从[八卡服务器内部拓扑详解：SMP/NUMA、PCIe树与NVLink全互联](https://johng.cn/ai/thousand-gpu-cluster/eight-gpu-server-internal-topology-numa-pcie-nvswitch)开始，彻底拆穿机箱内部的物理互联与底层通信栈。

## 参考资料

- [NVIDIA Data Center GPU Driver Installation Guide (Ubuntu & Open Kernel Modules)](https://docs.nvidia.com/datacenter/tesla/driver-installation-guide/index.html)
- [NVIDIA Driver Persistence Daemon Documentation](https://docs.nvidia.com/deploy/driver-persistence/index.html)
- [NVIDIA Container Toolkit Architecture & Support for Container Device Interface (CDI)](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/cdi-support.html)
- [NVIDIA GPU Operator Documentation: Pre-installed Drivers & CDI Configuration](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/getting-started.html)
- [NVIDIA GPU Operator Documentation: Automatic Driver Upgrades & Eviction](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-driver-upgrades.html)
- [NVIDIA GPU Operator GitHub Repository](https://github.com/NVIDIA/gpu-operator)
- [NVIDIA k8s-driver-manager GitHub Repository](https://github.com/NVIDIA/k8s-driver-manager)
