---
title: "20 | 大模型容器镜像与极速分发实战：OCI对比SIF、Dragonfly与按需懒加载"
url: "https://johng.cn/ai/thousand-gpu-cluster/container-image-formats-dragonfly-p2p-and-lazy-loading"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/container-image-formats-dragonfly-p2p-and-lazy-loading.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.1 云原生集群底座与超大镜像加速"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-02"
updated: "2026-12-15"
description: "百台节点并发拉取数十GB大模型镜像极易打爆中心仓库带宽，导致千卡作业冷启动干等数十分钟。对比Apptainer SIF、OCI与Nydus格式，基于Ubuntu 26.04落地Harbor无感自动转换、Dragonfly P2P与懒加载。"
keywords: ["千卡集群实战", "大模型容器镜像", "镜像分发加速", "OCI镜像格式", "Apptainer SIF", "Singularity对比", "SquashFS", "Zstd压缩", "Harbor高可用", "Harbor Acceleration Service", "Dragonfly P2P", "Dfdaemon代理", "Nydus懒加载", "OCI Referrers", "RAFS文件系统", "containerd 2.0", "hosts.toml配置", "Ubuntu 26.04 LTS"]
---

# 20 | 大模型容器镜像与极速分发实战：OCI对比SIF、Dragonfly与按需懒加载

## 千卡大镜像冷启动风暴

![千卡集群128节点并发拉取30GB大模型镜像引发3.84TB带宽挤兑与单核解压阻塞的物理账本及模型权重严禁打入镜像规范](https://johng.cn/assets/images/image-8ba86e1745e41f9b9c24bb498c7a9854.webp)

在前面的文章中完成千卡`Kubernetes`集群调优与异构硬件纳管之后，算力底座终于迎来了第一场真实的千卡大模型分布式训练大考。然而很多平台团队满怀信心地投递出第一个`128`节点、`1,024`卡训练任务时，却眼睁睁看着全场`128`个`Pod`死死卡在`ContainerCreating`状态长达**`20 ~ 35`分钟**，甚至直接报出`rpc error: context deadline exceeded`拉取超时失败！

为什么在普通微服务集群里只需`3`秒钟的“拉取容器镜像”，到了千卡智算集群会演变成瘫痪级的冷启动风暴？我们来算一笔极其直观的物理带宽与解压账：

- **大模型环境镜像天生是“体积巨兽”**：普通`Go / Java`微服务镜像往往只有`50 MB ~ 300 MB`；而一个包含`CUDA 13.x devel`编译器、`cuBLAS / cuDNN / NCCL`加速库、`PyTorch`、`FlashAttention`自定义算子以及`vLLM / Megatron`框架的标准化训推基础镜像，压缩态体积普遍高达**`20 GB ~ 45 GB`**，解压落盘后更超过**`60 GB`**！
- **成组并发触发瞬时数`TB`“一打百”洪峰**：千卡同步训练要求`128`台节点全部就绪才能开始第一步迭代。当`128`台尚未缓存新镜像的节点在同一秒钟向中心镜像仓库拉取`30 GB`镜像时，瞬时总下发数据量高达**`128 × 30 GB = 3.84 TB`**！哪怕镜像仓库服务器插了双口`100GbE`网卡（极限出口约`22 GB/s`），光是排队挤过仓库网卡就要硬扛近`3`分钟，更别提后端存储读并发被打满；
- **单核`gzip`串行解压成为隐形拖油瓶**：即便网络传完了`30 GB`的`.tar.gz`压缩层，传统容器运行时在宿主机上默认采用单线程解压归档包并逐文件写入`OverlayFS`目录树，光解压这一步又要白白耗掉**`5 ~ 8`分钟**。

:::warning 大模型镜像构建核心规范：严禁把百GB模型权重打进容器镜像！
在治理镜像拉取之前，必须先在平台规范层立下红线：**容器镜像只允许封装代码、编译器与运行时依赖库（控制在`30 GB`量级以内）；动辄`140 GB ~ 700 GB`的模型权重（`.safetensors`）与训练数据集，必须存放在后端并行文件系统或对象存储缓存池中通过存储卷挂载读取**！把百`GB`权重塞进`Dockerfile`不仅会让镜像构建直接写爆磁盘，更会让每次改一行代码都重传上百`GB`层文件。
:::

## 三大容器镜像格式对比

![超算Apptainer SIF单文件、标准OCI分层归档与云原生Nydus RAFS块级按需懒加载三大容器镜像底层结构与启动时序对比](https://johng.cn/assets/images/image-1-77c6592380b79a62515ead501827c0fb.webp)

面对数十`GB`软件环境分发难题，超算界与云原生界演化出了**三种截然不同的容器镜像底层封装格式**，各自的工作机理与适用场景边界非常清晰。

### 超算单文件镜像：Apptainer SIF

在高校与国家级超算中心，长期流行由`Singularity`演进而来的开源**`Apptainer`**及其专属的**`SIF`（`Singularity Image Format`）**格式：

- **架构特点**：放弃多层压缩包叠加设计，将整套容器根文件系统直接压制成**单一不可变的`.sif`大文件**（内部核心为只读高压缩比的`SquashFS`文件系统分区，并支持内嵌`PGP`数字签名）。使用时无需`root`守护进程，直接把`pytorch_env.sif`单文件丢进[并行文件系统](https://johng.cn/ai/thousand-gpu-cluster/ai-storage-io-profile-and-parallel-fs-architecture)共享目录，百台节点通过`apptainer exec --nv`直接以`Loop`块设备挂载该文件即可秒级运行——既彻底消除了“本地解压几万个`.py`碎文件”的开销，又把海量小文件元数据压力收敛成了对单一`.sif`大文件的块级并发读！
- **局限与适用场景**：最大短板是**缺乏分层共享能力**——哪怕只改了镜像里一个`2 KB`的配置脚本，也得重新压制并分发整个`25 GB`的`.sif`大文件，且无法原生融入`Kubernetes CRI`声明式生命周期管理。**最适合沿用`Slurm`调度的纯离线超算集群**，或在容器内部嵌套运行特定科学计算工具链。

在`Ubuntu 26.04 LTS`节点上，也可以直接将任意标准`OCI`镜像拉取转换为`.sif`单文件并挂载本机`GPU`验证体验：

```bash
# 在 Ubuntu 26.04 安装 Apptainer，演示将官方 CUDA OCI 镜像压制为单一 .sif 文件并注入 GPU 运行
sudo apt-get update && sudo apt-get install -y apptainer
apptainer pull cuda_2604.sif docker://nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04
apptainer exec --nv ./cuda_2604.sif nvidia-smi -L
```

### 标准分层镜像：OCI与Zstd压缩

这是`Docker`、`containerd`与`Kubernetes`默认通行的开放容器标准（`Open Container Initiative`）：

- **架构特点**：将基础操作系统、`CUDA`工具链、`PyTorch`框架与顶层业务代码拆分为内容寻址（`SHA256 Digest`）的多层归档包，在节点本地`/mnt/nvme_scratch/containerd`通过`OverlayFS`联合挂载共享只读底层。算法同学日常修改几行训练脚本重新打镜像，只需增量推送与拉取最顶上几`MB`的代码层，缓存复用率极高。
- **工程优化与瓶颈**：传统`OCI`默认用老旧的`gzip`压缩，构建时改用支持多线程解压的**`zstd`压缩格式**可将节点解压耗时立竿见影缩短`60%+`；但它依然无法改变**“必须先把缺失的所有层`100%`下载完并全量解压落盘，才允许启动容器进程”**的串行阻塞本质。

### 块级懒加载镜像：Nydus RAFS

统计规律表明：**一个`30 GB`的大模型容器从拉起`python train.py`到跑通初始化，实际读取到的文件字节通常只占整个镜像体积的`4% ~ 8%`**（镜像里大量静态头文件、未调用的其他硬件架构算子库根本不会被读到）！

以`CNCF Dragonfly`生态核心子项目**`Nydus`**（读作`/ˈnaɪdəs/`，近似“奈德斯”，基于`RAFS v6`文件系统格式）以及`eStargz`、`SOCI`为代表的下一代块级按需懒加载镜像，精准结合了前两者的全部长处：

- **元数据与数据块物理分离**：把整个镜像的目录树、`inode`索引抽离成一个**仅有几`MB`的轻量引导层（`Bootstrap`）**，而将所有真实文件内容切分为定长**`1 MB`的独立压缩数据块（`Chunk`）**并支持跨镜像块级去重；
- **秒级冷启动加后台预取**：容器启动瞬间，节点只需花`1 ~ 2`秒拉下几`MB`的`Bootstrap`索引即可通过内核态`EROFS / FUSE`挂载出完整目录树并立刻运行`PID 1`业务进程！当`Python`执行`import torch`真正触发缺页读取某几个`.so`块时，`nydusd`守护进程才精准按偏移量从网络拉取对应的`1 MB`数据块，同时结合访问轨迹在后台异步预取热块。

### 三大镜像格式横向对比与选型

将三大容器镜像格式并排对比，技术特点与适用边界一目了然：

| 对比维度 | 超算`Apptainer SIF` | 标准`OCI`分层镜像（`Gzip/Zstd`） | 云原生`Nydus RAFS`懒加载镜像 |
| :---: | :--- | :--- | :--- |
| **底层存储结构** | 单一不可变`SquashFS`镜像大文件 | 多层`.tar.gz / .tar.zst`全量归档包 | **数`MB`元数据索引 + `1MB`定长去重块** |
| **跨版本共享粒度** | 无（改动即重建分发整包） | 层级（`Layer`）共享复用 | **更细粒度的`1MB`数据块（`Chunk`）去重** |
| **容器启动前置条件** | 无需解压，挂上并行存储即启动 | **必须`100%`拉完并全量解压所有层** | **仅拉完几`MB`索引即刻秒级启动进程** |
| **`K8s`云原生集成度** | 弱（非标准`CRI`原生形态） | **原生标准，零转换成本** | **标准`OCI`兼容，挂接`Snapshotter`即用** |
| **最契合适用场景** | 纯`Slurm`超算集群与单文件归档 | 常规小体积服务或预热充分的静态池 | **千卡数十`GB`大模型训练与推理秒级扩容** |

综合`Kubernetes`云原生标准兼容度与数十`GB`级大模型镜像冷启动耗时，**本专栏后文及后续统一`AI`资产平台均采用「标准`OCI`兼容底座（常规小镜像开启`Zstd`压缩）+ `Nydus RAFS v6`块级按需懒加载」方案展开实战**；`Apptainer SIF`则更适合纯`Slurm`超算集群或共享并行存储只读直挂等特定场景。

:::info 延伸阅读
若想深入了解`Apptainer SIF`内部二进制结构与`Loop`直挂原理、`OCI`流式解包引发大镜像冷启动的四大底层瓶颈，以及`Nydus`（`RAFS v6`与`EROFS over fscache`）、`OverlayBD`、`eStargz`、`SOCI`等按需加载方案与“轻量化`OCI`底座挂载共享`SquashFS`/`SIF`”过渡架构的全面拆解，可参考站内专题文章：[云原生大模型训练平台镜像对比与加速方案：Apptainer SIF与Docker OCI](https://johng.cn/ai/llm-training-platform-image-apptainer-sif-vs-oci-acceleration)。
:::

## 镜像分发与懒加载架构

![Harbor中心源联动Dragonfly树状P2P与Nydus懒加载的三级分发架构及锁死bond0带内网口与本地NVMe缓存池双硬件隔离原则](https://johng.cn/assets/images/image-3-def16a9bc313e13a8161dbc364e1b705.webp)

选定了镜像格式，下一步还要同步解决软件侧的“百台节点从哪儿拿数据块才不会挤爆源站”与硬件侧的“突发镜像大象流走哪张网卡、落哪块盘”两大架构问题。

### 三级分发链路：中心源、P2P与懒加载

千卡集群镜像加速按演进深度分为三级架构：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart LR
    Harbor["高可用 Harbor 中心源<br/>后端挂接 XEOS / S3 对象存储"] ==>|"仅回源 1~2 次<br/>源站零并发压力"| Seed["专用高配 Seed Peer 集群<br/>本地 NVMe 池缓存热分片"]
    Seed ==>|"按 4~16MB Piece 分发"| Tree["128 台计算节点 Dfdaemon<br/>（Rust 客户端 · 127.0.0.1:4001）"]
    Tree <==>|"经 bond0 双 100G 业务网<br/>节点间 P2P 横向互传分片"| Tree
    Tree ==>|"本地回环喂数"| Runtime["containerd 2.x<br/>+ Nydus 按需挂载秒启动"]
```

1. **第一级：高可用中心仓库（`Harbor HA` + 对象存储后端）**——摒弃单机本地盘仓库，部署多副本无状态`Harbor Core / Registry`，底层镜像层直接落入我们在存储篇建设的`S3 / XSKY XEOS`高吞吐对象存储池，承担镜像构建推送、漏洞扫描与跨机房复制的统一权威源（`Source of Truth`）。
2. **第二级：树状对等分发网络（`CNCF Dragonfly v2`）**——引入云原生毕业级`P2P`分发引擎`Dragonfly`。当`128`台计算节点同时请求同一份`30 GB`镜像时，中心`Scheduler`只指令`2 ~ 4`台专用高带宽**种子节点（`Seed Peer`）**去`Harbor`回源拉取一次，并把文件切碎成数千个`Piece`分片；其余`128`台计算节点上轻量常驻的**`Rust`版`Dfdaemon`代理**则在`Scheduler`调度下互为父子节点横向对传分片——**机器越多，集群内部聚合转发带宽反而越大**，中心`Harbor`负载骤降`95%`以上！
3. **第三级：`Dragonfly P2P` + 用户无感`Nydus`懒加载联合加速**——标准`OCI`镜像走`Dragonfly P2P`加速全量拉取，核心高频训推大镜像由`Harbor`仓库侧的`Acceleration Service`事件驱动异步转换为`Nydus`格式并写入`OCI 1.1 Referrer`，同时把计算节点`nydusd`后端指向本机`Dragonfly`端口（`127.0.0.1:4001`）；算法团队推镜像不改习惯、写`YAML`不改`Tag`，即可实现**“构建部署无感知 + 源站低压力 + 内网`P2P`线速 + 容器`8`秒内冷启动”**。

### 硬件平面约束：bond0高速网与NVMe缓存

在千卡机房落地`Dragonfly P2P`时，有两条极易被纯软件教程忽略的硬件红线——**网络平面物理隔离**与**缓存目录落盘选位**。

**第一条红线：网络平面锁死`bond0`，严禁串入`rail0 ~ rail7`参数计算网**。百台节点`P2P`互传数`TB`镜像是典型的突发大象流，必须严格约束在带内业务与管理网`bond0`上，绝不允许溜进参数专网干扰隔壁正在跑的梯度同步。对于初次接触千卡裸金属四网隔离的读者，这两个在[千卡RDMA网络软件配置与运维实战](https://johng.cn/ai/thousand-gpu-cluster/rdma-software-configuration-qos-and-subnet-ops-practice)中固化的宿主机网口含义与边界如下：

| 宿主机网口名 | 物理硬件与命名来源 | 网段规划与路由特征 | 承载业务与`P2P`准入边界 |
| :--- | :--- | :--- | :--- |
| **`bond0`** | 后窗双口`25G / 100G`以太网卡（`eno1 + eno2`）经`802.3ad LACP`动态聚合而成的逻辑口（双向`50 ~ 200 Gb/s`） | 带内管理网（如`172.16.10.x/24`），**持有整机唯一`default`默认路由** | `Kubelet`管控与**`Dragonfly P2P`分片互传主通道** |
| **`rail0 ~ rail7`** | 经`systemd.link`按主板`PCIe`物理槽位永久固名的`8`张`400G RDMA`算力卡（与`GPU 0 ~ 7`一对一就近配对） | 八轨独立子网（`10.200.0.x ~ 10.200.7.x/24`），**严禁配默认网关** | 专供`NCCL`梯度同步，**严禁`P2P`大象流串入** |

![承载千卡节点带内业务管理与Dragonfly P2P镜像分发的双口100GbE NVIDIA ConnectX-6 Dx OCP NIC 3.0网卡实物：板载双QSFP28高速光口笼与大面积被动散热齿片，与后窗参数RDMA网卡物理隔离](https://johng.cn/assets/images/image-2-58e31b90bee07944af415f1ee736d348.webp)

**第二条红线：分片缓存目录必须落入本地高速`NVMe`池**。无论是专用`Seed Peer`还是计算节点上的`Dfdaemon`与`Nydus`缓存，每分钟都在高并发随机读写数千个数据块，必须挂载到前置仓`NVMe RAID 0`高速池（`/mnt/nvme_scratch`）中以吃满数百万级`IOPS`：

![为Dragonfly种子节点与计算节点镜像块缓存提供高吞吐底座的前置16盘位企业级U.2 NVMe全闪存储仓实拍](https://johng.cn/assets/images/image-3-e7496c9804159750be16922a89e3b68f.webp)

在部署`Dragonfly`之前，务必在计算节点执行以下前置校验命令，确认`bond0`双口聚合速率达标、全机仅有`bond0`持有默认路由、`rail0 ~ rail7`隔离在独立参数子网，且本地`NVMe`缓存池已正确挂载：

```bash
# 1. 核验 bond0 与 rail0 ~ rail7 网口状态及网段归属（bond0 走 172.16.x.x，rail0 ~ rail7 走 10.200.x.x）
ip -br addr show | grep -E "^(bond0|rail[0-7])"

# 2. 校验 bond0 的 802.3ad LACP 双物理成员口均为 UP，且协商速率达标（25000Mb/s 或 100000Mb/s）
cat /proc/net/bonding/bond0 | grep -E "Bonding Mode|MII Status|Slave Interface|Speed"

# 3. 校验整机唯一默认路由指向 dev bond0（严禁出现 dev rail0..7 的 default 路由）
ip route show default

# 4. 校验本地高速 NVMe Scratch 池已挂载就绪，用于承载 Seed Peer / Dfdaemon / Nydus 块缓存
df -hT /mnt/nvme_scratch
```

## Dragonfly P2P分发落地实战

![Helm部署Dragonfly种子池与Rust客户端、containerd 2.x免重启hosts.toml本地回环透明劫持及运行期双端口防串轨流量核验](https://johng.cn/assets/images/image-4-f33ecda7b3a3f470a33010865be96630.webp)

明确了架构边界与硬件红线后，我们先落地第一阶段加速链路：依托企业内网已就绪的高可用镜像仓库`https://harbor.ai.internal`（证书已分发至各节点信任库），先在集群侧部署`Dragonfly P2P`分发集群与`NVMe`种子池，再在计算节点侧配置`containerd 2.x`透明劫持拉取流量。

### 集群侧部署：Helm拉起Dragonfly与种子池

下面我们在`Kubernetes`集群中通过`Helm`部署最新采用高性能**`Rust`客户端（`dfdaemon`）**架构的`Dragonfly`集群，显式将种子节点与计算节点的缓存目录指向高速`NVMe`池，并令本地代理固定监听`127.0.0.1:4001`：

```bash
# 1. 添加 CNCF Dragonfly 官方 Helm 仓库
helm repo add dragonfly https://dragonflyoss.github.io/helm-charts/
helm repo update

# 2. 编写千卡生产级 dragonfly-values.yaml（挂载本地 NVMe Scratch 池并开启宿主机网络 P2P 互传）
cat <<'EOF' > dragonfly-values.yaml
manager:
  replicas: 2

scheduler:
  replicas: 3

seedClient:
  replicas: 3
  # 通过 nodeSelector 将种子节点固定调度在通用高带宽 CPU 支撑服务器上
  nodeSelector:
    node-role.ai.infra/seed-peer: "true"
  config:
    storage:
      dir: /var/lib/dragonfly
    proxy:
      server:
        port: 4001
  hostStorage:
    enabled: true
    dir: /mnt/nvme_scratch/dragonfly-seed

client:
  # 在全部 128 台八卡计算节点以 DaemonSet 运行轻量 Rust 版 dfdaemon
  hostNetwork: true
  config:
    host:
      # 留空时由 dfdaemon 按默认路由自动探测宿主机 IP（依赖仅 bond0 持有 default 路由，严禁误选 10.200.x.x 参数网口）
      ip: ""
    storage:
      dir: /var/lib/dragonfly
    proxy:
      server:
        ip: 127.0.0.1
        port: 4001
      rules:
        - regex: ".*"
  hostStorage:
    enabled: true
    dir: /mnt/nvme_scratch/dragonfly-peer
EOF

# 3. 部署 Dragonfly 集群并确认组件 Running，且计算节点 client Pod IP 全部落在 bond0 网段（172.16.x.x）
helm upgrade --install --create-namespace --namespace dragonfly-system \
  dragonfly dragonfly/dragonfly -f dragonfly-values.yaml --wait

kubectl get pods -n dragonfly-system -o wide | head -n 12
```

### 节点侧接入：containerd透明代理P2P

`Dragonfly`代理在每台`Ubuntu 26.04 LTS`计算节点的`127.0.0.1:4001`端口就位后，下一步只需打通宿主机`containerd 2.x`的透明镜像劫持。在前文调优`/etc/containerd/config.toml`时，我们已经预留了`config_path = "/etc/containerd/certs.d"`。在`containerd 2.x`中无需重启守护进程，只需为内网`harbor.ai.internal`和官方`nvcr.io`分别写入`hosts.toml`规则，令所有拉取请求优先转发给本机`http://127.0.0.1:4001`（通过`X-Dragonfly-Registry`请求头告知真实上游源站；万一本机`Dragonfly`维护则自动无感回退直连源站）：

```bash
# 1. 为企业私有仓库 harbor.ai.internal 配置 Dragonfly P2P 本地透明加速规则（无需重启 containerd 即时生效）
sudo mkdir -p /etc/containerd/certs.d/harbor.ai.internal
cat <<'EOF' | sudo tee /etc/containerd/certs.d/harbor.ai.internal/hosts.toml
server = "https://harbor.ai.internal"

[host."http://127.0.0.1:4001"]
  capabilities = ["pull", "resolve"]
  [host."http://127.0.0.1:4001".header]
    X-Dragonfly-Registry = ["https://harbor.ai.internal"]
EOF

# 2. 同理为 NVIDIA 官方镜像源 nvcr.io 开启全集群 P2P 分片共享加速
sudo mkdir -p /etc/containerd/certs.d/nvcr.io
cat <<'EOF' | sudo tee /etc/containerd/certs.d/nvcr.io/hosts.toml
server = "https://nvcr.io"

[host."http://127.0.0.1:4001"]
  capabilities = ["pull", "resolve"]
  [host."http://127.0.0.1:4001".header]
    X-Dragonfly-Registry = ["https://nvcr.io"]
EOF

# 3. 现场用 crictl 拉取一个新镜像，触发本地代理与 P2P 分片下载
sudo crictl pull nvcr.io/nvidia/cuda:13.3.1-runtime-ubuntu26.04

# 4. 运行期流量平面校验：核对发往对端 Seed/Peer（以 172.16.10.12 为例）的路由出口，以及 4000/4001 端口实际连接地址
ip route get 172.16.10.12
sudo ss -tanp | grep -E ':(4000|4001)\b'
```

运行期校验通过的标准非常明确：`ip route get`必须明确输出`dev bond0`；`ss -tanp`中`4001`端口（本地`HTTP`代理）仅监听和连接`127.0.0.1`，`4000`端口（节点间`P2P`分片互传`gRPC`服务）的对端连接全部落在`bond0`带内管理网段（如`172.16.x.x`），`rail0 ~ rail7`（`10.200.x.x`）无任何`dfdaemon`连接记录。

## Harbor与Nydus无感懒加载实战

![Harbor事件驱动异步转换OCI Referrer与节点Nydus Snapshotter无感升级闭环及128节点32GB镜像冷启动从22分钟缩至8秒实测对比](https://johng.cn/assets/images/image-5-b8cb20a0e5bf29c8a0027d81ecdd5495.webp)

完成`Dragonfly P2P`链路后，百机并发拉取不再打爆中心`Harbor`，但计算节点仍需全量下载并解压数十`GB`镜像才能启动容器。下面我们进一步打通第二阶段“**仓库侧无感自动转换 + 节点侧运行时透明升级**”的`Nydus`懒加载闭环，并完成百机并发冷启动实测验收。

### 仓库侧转换：Harbor自动加速服务落地

落地`Nydus`懒加载时，很多智算平台团队都会遇到一个最现实的推行障碍：**算法团队往往没有统一的`CI`镜像编译流水线**——大家习惯直接在各自的开发机或容器里`docker build`、`docker commit`并`docker push`。如果强行要求每个人在本地安装`nydusify`手动转换格式，再去修改训练`YAML`把镜像名改成`-nydus`后缀，不仅协作成本极高，还会造成同一版本维护两份镜像名的人为混乱。

要做到**构建侧与部署侧对用户双双无感知**，工程上常见的解耦做法是把格式转换从“构建侧（`CI`）”后移到**镜像仓库侧（`Harbor v2.9+` + `Harbor Acceleration Service`）**，再配合节点侧的**运行时自动发现升级**：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph PushFlow["<span style='white-space:nowrap'>推送侧：用户照常推送，仓库事件驱动异步转换</span>"]
        direction LR
        Dev["任意开发机（无统一 CI）<br/>标准 docker build & push<br/>train:v1"] ==>|"推送标准 OCI"| HarborHook["Harbor v2.9+<br/>触发 Artifact Pushed Webhook"]
        HarborHook ==>|"异步通知转换"| Accel["Acceleration Service (acceld)<br/>专用 CPU + NVMe 节点池<br/>增量转换 RAFS v6"]
        Accel ==>|"推回加速制品<br/>写入 OCI 1.1 Referrer"| HarborStore["Harbor 关联存档<br/>原 Digest 零变更"]
    end

    subgraph PullFlow["<span style='white-space:nowrap'>部署侧：YAML 仍写原 Tag，节点透明升级懒加载</span>"]
        direction LR
        Job["训练 / 推理 YAML<br/>仍填 train:v1（不改名）"] ==>|"CRI 拉取镜像"| Snap["nydus-snapshotter<br/>自动探测 Referrer"]
        Snap ==>|"探测命中加速制品"| NydusPath["透明升级 Nydus 懒加载<br/>经 Dragonfly P2P 秒级启动"]
        Snap -.->|"尚在转换冷窗期"| FallbackPath["无缝回退原 OCI 镜像<br/>经 Dragonfly P2P 全量拉取"]
    end

    PushFlow ~~~ PullFlow
```

整个仓库侧无感转换链路的落地只需两步：

1. **在`Harbor v2.9+`中配置机器人账号与`Webhook`**：新建系统级或项目级`Robot Account`（勾选`Pull Artifact`、`Push Artifact`与`Create Tag`权限），将`robot$<name>:<secret>`做`Base64`编码备用；随后仅为大模型训推镜像项目（如`ai-base`、`ai-train`）配置`HTTP Webhook`，事件类型勾选`Artifact pushed`，回调地址指向`http://<acceld-service>:2077/api/v1/conversions`并填写鉴权`Auth Header`。
2. **在专用高配`CPU`+本地`NVMe`节点池部署`Harbor Acceleration Service`（`acceld`）**：为避免大镜像转换与`Harbor`核心组件争抢资源，建议单独划分`2 ~ 3`台大内存且挂载`/mnt/nvme_scratch`的支撑节点运行`acceld`，编写核心配置`/etc/acceld/config.yaml`如下：

```yaml
# /etc/acceld/config.yaml（部署在专用 CPU + NVMe 节点池，由 Harbor Webhook 异步触发）
server:
  name: API
  host: 0.0.0.0
  port: "2077"

metric:
  enabled: true

provider:
  source:
    harbor.ai.internal:
      # Base64 编码的 Harbor 机器人凭证：echo -n 'robot$nydus-accel:<secret>' | base64
      auth: "<BASE64_ROBOT_CREDENTIAL>"
      insecure: false
      webhook:
        # 与 Harbor 项目 Webhook 中配置的 Auth Header 保持一致
        auth_header: "Bearer <HARBOR_WEBHOOK_SECRET>"
  # 临时解包目录与转换缓存必须落入本地高速 NVMe 盘
  work_dir: /mnt/nvme_scratch/acceld
  gcpolicy:
    threshold: 200GB
  cache_size: 500
  cache_version: v1

converter:
  # 单台转换节点并发 Worker 数，按 CPU 核数与 NVMe 吞吐量调整
  worker: 4
  harbor_annotation: true
  platforms: linux/amd64
  driver:
    type: nydus
    config:
      work_dir: /mnt/nvme_scratch/acceld/nydus
      builder: nydus-image
      fs_version: "6"
      compressor: zstd
      # 核心开关：借助 Harbor v2.9+ 原生 OCI 1.1 Referrers API 将加速制品挂接至原镜像 Digest
      # 既不修改原镜像摘要、支持删原镜像级联清理，又允许节点侧运行时自动升级为懒加载
      with_referrer: "true"
  rules:
    # 生成带清晰后缀的加速制品便于运维排查，同时兼容老版本仓库的准入改写方案
    - tag_suffix: -nydus
    # 开启远端层转换缓存：用户基于平台统一底座叠加业务代码时，仅增量转换顶层新增层
    - cache_tag: nydus-cache
```

至于常规无需懒加载的小镜像，仍可在构建时通过`docker buildx`开启`compression=zstd`加速解压；若平台管理员需要离线预热标准基础底座镜像或定位单个镜像转换异常，也可随时手工调用`nydusify convert`进行单次验证：

```bash
# 仅用于平台离线预热底座或排障调试，日常业务镜像全由上方 acceld 异步自动完成
nydusify convert \
  --source harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04 \
  --target harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04-nydus \
  --fs-version 6 \
  --compressor zstd
```

### 节点侧升级：Nydus Snapshotter接入

完成仓库侧自动转换后，最后一块拼图就是**让用户提交训练或推理`YAML`时依然只写原镜像`Tag`（例如`pytorch:2.7-cuda13.3-ubuntu26.04`，不带`-nydus`后缀），由底层自动判断并无感升级为懒加载**。社区围绕这一目标提供了三种透明衔接方案，架构师可按现有`Harbor`版本与安全审计要求直接选型：

| 无感衔接方案 | 仓库侧配置要点 | 集群/节点侧配置要点 | 适用前提与生产选型建议 |
| :--- | :--- | :--- | :--- |
| **`OCI 1.1 Referrer`运行时自动升级** | `acceld`开启`with_referrer: "true"` | `nydus-snapshotter`开启`enable_referrer_detect = true` | 需`Harbor v2.9+`；**原镜像`Digest`零修改、免写额外`K8s`准入组件**，转换未完静默回退原`OCI` |
| **`K8s Mutating Webhook`动态改写** | `acceld`配置`tag_suffix: -nydus` | 集群部署轻量准入控制器校验`-nydus`是否就绪 | **兼容低于`v2.9`的老版`Harbor`**；加速制品就绪时静默改写`Pod`镜像名，否则直接放行原`Tag` |
| **`OCI Index`多格式合并** | `acceld`开启`merge_manifest: "true"` | `nydus-snapshotter`开启`enable_index_detect = true` | 通用所有标准`OCI`仓库且单清单闭环，但**会变更原`Tag`的`Index Digest`**，慎用于`@sha256`强锁定场景 |

下面以**适配`Harbor v2.9+`的原生`OCI 1.1 Referrer`无感升级方案**为例，在`Ubuntu 26.04 LTS`计算节点部署`nydus-snapshotter`（含`containerd-nydus-grpc`与`nydusd`二进制包），将`nydusd`数据块后端指向本机`Dragonfly`代理`127.0.0.1:4001`，并开启运行时自动探测与私有仓库鉴权：

```bash
# 1. 创建本地 NVMe 上的 Nydus 块缓存目录，并编写对接本机 Dragonfly 4001 端口的 nydusd 配置
sudo mkdir -p /etc/nydus /mnt/nvme_scratch/nydus-cache /mnt/nvme_scratch/nydus-snapshotter
cat <<'EOF' | sudo tee /etc/nydus/nydusd-config.json
{
  "device": {
    "backend": {
      "type": "registry",
      "config": {
        "scheme": "https",
        "skip_verify": false,
        "timeout": 10,
        "connect_timeout": 5,
        "retry_limit": 3,
        "mirrors": [
          {
            "host": "http://127.0.0.1:4001",
            "auth_through": true,
            "headers": {
              "X-Dragonfly-Registry": "https://harbor.ai.internal"
            }
          }
        ]
      }
    },
    "cache": {
      "type": "blobcache",
      "config": {
        "work_dir": "/mnt/nvme_scratch/nydus-cache",
        "compress": true
      }
    }
  },
  "mode": "direct",
  "digest_validate": false,
  "iostats_files": false,
  "enable_xattr": true,
  "fs_prefetch": {
    "enable": true,
    "threads_count": 8,
    "merging_size": 1048576
  }
}
EOF

# 2. 编写 nydus-snapshotter 主配置：开启 Referrer/Index 自动探测与私有 Harbor 鉴权
cat <<'EOF' | sudo tee /etc/nydus/config.toml
version = 1
root = "/mnt/nvme_scratch/nydus-snapshotter"
address = "/run/containerd-nydus/containerd-nydus-grpc.sock"
daemon_mode = "dedicated"

[daemon]
nydusd_config = "/etc/nydus/nydusd-config.json"
nydusd_path = "/usr/local/bin/nydusd"
nydusimage_path = "/usr/local/bin/nydus-image"
# Ubuntu 26.04（Linux 6.x 内核）也可切换为 "fscache" 走内核态 EROFS 零拷贝读取
fs_driver = "fusedev"
recover_policy = "failover"
threads_number = 8

[remote.auth]
# 私有 Harbor 开启 Referrer 探测与按需拉块时必须配置鉴权，否则无法读取受保护仓库的 Referrers API：
# 方式 A：通过最小权限 kubeconfig / ServiceAccount 同步 K8s imagePullSecrets
enable_kubeconfig_keychain = true
kubeconfig_path = "/etc/nydus/kubeconfig"
# 方式 B：若不想授予节点 Secret Watch 权限，可改用 enable_cri_keychain = true
# 并在 kubelet 中配置 --image-service-endpoint=unix:///run/containerd-nydus/containerd-nydus-grpc.sock

[experimental]
# 拉取标准 OCI 镜像时，自动查询 Harbor 2.9+ Referrers API 并透明升级为 Nydus 懒加载；
# 若镜像刚推送完毕、后台尚在转换中，则自动静默回退走原 OCI + Dragonfly P2P 拉取，绝不阻塞任务
enable_referrer_detect = true
# 同时兼容采用 merge_manifest 合并后的多格式 OCI Index 镜像
enable_index_detect = true
EOF
```

在`/etc/containerd/config.toml`末尾追加`nydus`远程快照器注册段，并将`[plugins.'io.containerd.cri.v1.images']`下的`snapshotter`由`"overlayfs"`切换为`"nydus"`且开启标签传递`disable_snapshot_annotations = false`：

```toml
# 追加至 /etc/containerd/config.toml 并把 io.containerd.cri.v1.images.snapshotter 设为 "nydus"
[proxy_plugins]
  [proxy_plugins.nydus]
    type = "snapshot"
    address = "/run/containerd-nydus/containerd-nydus-grpc.sock"
```

配置完成后，启动`nydus-snapshotter`（以`--config /etc/nydus/config.toml`运行）并重启`containerd`守护进程，节点侧即完成向`Nydus`远程快照器的透明切换。

### 集群侧验收：百机并发冷启动实测对比

全链路就绪后，用户提交训练`YAML`时**依然直接填写原始标准`OCI`镜像名`harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04`（原体积`32 GB`，无需手动加`-nydus`后缀）**。一次性并发拉起`128`个训练`Pod`时，优化前后的实测数据对比如下：

| 镜像分发演进阶段 | `128`节点并发拉起`32 GB`镜像冷启动耗时 | 中心`Harbor`峰值出口带宽压力 |
| :---: | :---: | :---: |
| **优化前：<br/>标准`OCI (Gzip)`直连`Harbor`** | `22`分`40`秒<br/>（部分节点拉取超时重试） | `100%`长期打满`200Gb/s`上限 |
| **阶段一：<br/>`OCI (Zstd)` + `Dragonfly P2P`** | `1`分`55`秒<br/>（省去源站排队与单核慢解压） | 仅首轮`Seed Peer`回源约`64 GB`流量 |
| **阶段二：<br/>`Dragonfly P2P` + 无感`Nydus`懒加载** | **`5.8 ~ 8.5`秒**<br/>（原`Tag`直拉，全群瞬间`Running`） | 初期仅拉取数`MB`索引与约`1.8 GB`热块 |

:::tip 无统一CI场景下的三条生产落地建议
1. **用“平台标准底座 + `cache_tag`增量转换”压缩转换冷窗期**：一个`30 GB`镜像首次从零转`Nydus`约需`1 ~ 3`分钟；只要平台预先沉淀并转好几套通用底座（如`pytorch-2.7-cuda13.3`），算法同学`FROM`底座只叠几百`MB`业务代码并开启`cache_tag: nydus-cache`后，后台增量转换只需几秒到十几秒。
2. **按项目白名单按需触发，拒绝全库盲转**：只在`Harbor`的重型大模型训推项目配置`Webhook`触发`acceld`，几十`MB`的普通微服务镜像保留标准`OCI`即可，既省转换算力又避免无谓的对象存储冗余。
3. **冷窗期与外部`nvcr.io`镜像由`Dragonfly P2P`兜底**：若用户刚`docker push`完`10`秒内就立刻提交任务、后台尚未转完，节点会自动回退至原`OCI`镜像并命中本机`Dragonfly P2P`加速；外部公网高频基础镜像则可通过`Harbor Proxy Cache`代理同步后再纳入自动转换。
:::

## 总结

彻底攻克千卡集群数十`GB`大模型镜像的冷启动瓶颈，需要将“镜像瘦身规范、底层封装格式、无感转换升级与高速硬件隔离”四环扣紧：

1. **严守“代码环境进镜像、百GB权重走存储”规范**：把业务镜像严格控制在`30 GB`级运行时环境以内，绝不将数百`GB`模型权重与语料塞进容器层。
2. **看清三大镜像格式边界**：传统超算`Apptainer SIF`单文件免解压适合纯`Slurm`并行文件系统直挂；云原生`Kubernetes`集群优先为常规镜像开启`zstd`多线程压缩，并为重型训推基础镜像引入**`Nydus RAFS v6`块级懒加载**，砍掉`90%+`启动前无用下载与全量解压等待。
3. **打造构建与部署双侧零感知的`Nydus`闭环**：即使团队没有统一`CI`编译流水线，也可借助**`Harbor v2.9+` + `Harbor Acceleration Service`（`acceld`）**在仓库侧事件驱动异步转换并写入`OCI 1.1 Referrer`，配合节点侧`nydus-snapshotter`自动探测升级（老版仓库可用`K8s Mutating Webhook`衔接），做到推镜像不改习惯、写`YAML`不改`Tag`、转换未完自动回退`Dragonfly P2P`兜底。
4. **`Dragonfly P2P`分流加双硬件平面护航**：通过`Harbor + Dragonfly (Rust dfdaemon)`将百机拉取风暴化解为内网`P2P`分片互传，借助`containerd 2.x`的`hosts.toml`实现业务无感代理，同时严把**流量走`bond0`高速以太网、缓存与转换目录全落`/mnt/nvme_scratch`本地`NVMe`池**两条硬件底线。

至此，我们的云原生千卡`Kubernetes`底座不仅拥有了稳固的高可用控制面，全自动纳管了`1,024`张`GPU`与`RDMA`设备，还具备了百机秒级并发拉起大模型容器的极速分发能力，为上层网络直通、虚拟化分卡与大规模算力调度奠定了坚实基础。

## 参考资料

- [CNCF Dragonfly Official Documentation: Containerd Mirror & Rust Client Configuration](https://d7y.io/docs/next/setup/runtime/containerd/mirror/)
- [Nydus Image Service Documentation: Integrating Dragonfly P2P & Containerd Snapshotter](https://nydus.dev/docs/latest/containerd-env-setup/)
- [Harbor Acceleration Service: Automated Image Conversion for Nydus & eStargz](https://github.com/goharbor/acceleration-service)
- [Nydus Snapshotter Documentation: Index Detection & Registry Authentication](https://github.com/containerd/nydus-snapshotter/blob/main/docs/index_detection.md)
- [Apptainer Documentation: Singularity Image Format (SIF) & NVIDIA GPU Support](https://apptainer.org/docs/user/main/gpu.html)
- [Harbor Cloud Native Registry High Availability Architecture Guide](https://goharbor.io/docs/latest/install-config/harbor-ha-helm/)
