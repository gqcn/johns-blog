---
title: "21 | 云原生千卡容器网络架构设计：从容器隔离痛点到多平面RDMA方案选型"
url: "https://johng.cn/ai/thousand-gpu-cluster/cni-selection-and-multus-dual-plane-architecture"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/cni-selection-and-multus-dual-plane-architecture.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.2 云原生高性能多平面容器网络"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-02"
updated: "2026-12-02"
description: "裸金属调通的400G RDMA网络进入K8s容器后，极易因单网卡隧道损耗与容器四道隔离墙引发内存报错或静默退化回TCP。从底层成因切入，通俗拆解控制与算力双平面解耦、主CNI选型、两套RDMA接入架构及IB与RoCEv2选型决策。"
keywords: ["千卡集群实战", "多平面容器网络", "CNI组件选型", "Overlay与Underlay", "容器四道隔离墙", "Cilium eBPF", "Calico BGP", "Flannel", "k8s-rdma-shared-dev-plugin", "Multus CNI", "NVIDIA NV-IPAM", "Whereabouts对比", "Macvlan与IPoIB", "SR-IOV硬件虚拟化", "Host-Device直通", "netns共享与独占", "GID动态映射", "AWS EFA与Terway"]
---

# 21 | 云原生千卡容器网络架构设计：从容器隔离痛点到多平面RDMA方案选型

## 为什么裸机调通的高速网络一进容器就失灵

![云原生千卡Kubernetes集群CNI组件选型与Multus双平面网络全景：涵盖默认Overlay单网四大瓶颈、带内主CNI架构选型、Multus多平面物理隔离架构及高速专网IPAM地址管理演进](https://johng.cn/assets/images/image-ad3b4ef183f6571a415838a2f11f795a.webp)

在[千卡Kubernetes集群架构选型与控制面调优](https://johng.cn/ai/thousand-gpu-cluster/k8s-cluster-architecture-and-control-plane-tuning)和[Operator自运维实战](https://johng.cn/ai/thousand-gpu-cluster/nfd-gpu-operator-and-network-operator-practice)中，我们已经把`128`台八卡服务器平稳纳管进了`Kubernetes`集群。在前面的裸金属阶段，每台机器后窗的`8`张`400Gb/s RDMA`高速网卡早已跑满物理线速。

然而在真实智算平台建设中，许多团队兴冲冲地把裸金属上跑得飞快的分布式训练代码打包进`Pod`容器后，却立刻迎头撞上两类令人抓狂的怪象：

- **要么容器刚启动就当场崩溃**：日志里抛出一行冰冷的`ibv_reg_mr failed: Cannot allocate memory`（`ENOMEM`，内存不足错误码），哪怕宿主机明明还空着上百`GB`物理内存与显存；
- **要么训练看似正常运转、速度却慢了整整十倍**：单步迭代耗时从几百毫秒暴涨到好几秒，宿主机`CPU`软中断飙红——翻遍`NCCL`日志才惊觉，昂贵的`400Gb/s RDMA`网卡完全在空转，通信流量竟悄无声息地**退化（`Fallback`）**回了慢吞吞的普通`TCP Socket`网络！

为什么物理裸机上好端端的高速网络，一装进`Kubernetes`容器就“水土不服”？最根本的原因在于：**标准`Kubernetes`容器网络与安全沙箱，最初是为轻量级`Web`微服务量身定制的，而千卡大模型训推的通信脾气与它截然相反**。

| 对比维度 | 常规云原生`Web`微服务 | 千卡大模型分布式训推负载 |
| :---: | :--- | :--- |
| **主导通信形态** | 异步`HTTP / gRPC`短连接请求，流量稀疏突发 | 同步`AllReduce / AllToAll`集合通信与`KV Cache`直传 |
| **单机吞吐量级** | `1 ~ 25 Gb/s`绰绰有余，极少持续打满网卡 | 八轨并发持续逼近**`3.2 Tb/s`（`8 × 400Gb/s`）**物理极限 |
| **网络抖动容忍度** | 单节点慢一点可由负载均衡或重试掩盖 | 强同步木桶效应，**任一节点微秒级卡顿即拖慢上千张`GPU`** |
| <span style={{whiteSpace: 'nowrap'}}><strong>宿主机网卡结构</strong></span> | 通常只有`1`组通用以太网口 | 四网物理隔离（管理`bond0`、八轨`rail0~7`、存储`stor0`与带外`BMC`） |

顺着这张对比表往深处扒，把千卡训推逼入绝境的罪魁祸首，其实藏在**“默认单网卡隧道错配”**与**“容器沙箱四道隔离高墙”**这两个底层结症里。

### 默认单网卡Overlay网络的三大错配

搭建普通微服务集群时，运维习惯随手安装一套默认的单网卡`Overlay`（叠加虚拟网络，典型代表如`Flannel VXLAN`）插件，给每个`Pod`发一张叫`eth0`的虚拟网卡。如果把这套默认方案直接照搬到千卡集群，会立刻引爆三重工程灾难：

1. **隧道“套娃打包”与超重拆箱损耗**：`VXLAN`隧道的工作方式就像“寄快递硬套双层纸箱”——容器每发一个数据包，宿主机内核都要额外给它裹上一层约`50`字节的外层报头（`Ethernet + IP + UDP + VXLAN`），到了对端再由`CPU`亲手拆箱验货。更糟的是，标准以太网单包限重（`MTU`，最大传输单元）通常是`1500`字节；原本刚好装满车厢的数据包被硬套一层外箱后瞬间“超重”，内核只能当场把一个包劈成两半发送、对端再拼回来（`IP`分片重组），白白烧掉数核`CPU`算力并显著推高尾延迟。
2. **物业小道与百吨重卡“单车道互掐”**：单网卡模型下，`Pod`里唯一的`eth0`就像一条狭窄的小区单车道——既要跑`Kubelet`存活探针、`CoreDNS`域名解析和监控指标这类“物业巡逻电瓶车”，又要硬塞每秒几十`GB`的模型梯度同步与镜像拉取这类“百吨矿山重卡”。一旦训练梯度洪流把网卡队列塞满，只有几十字节的健康检查探针就会因排队超时被堵在门外，`Kubernetes`会误判容器“假死”并当场强杀重启整场千卡训练！
3. **十余张网卡“盲目抓阄”引发全群断网**：一台标准八卡服务器上同时插着管理口`bond0`、存储口`stor0`以及`8`张算力口`rail0 ~ rail7`共十余个活动网口，且它们连往物理上互不相通的不同交换机。多数基础`CNI`（容器网络接口）插件默认采用“抓到第一张有效网卡就用哪张（`first-found`）”的策略，一旦误抓到某张独立子网的`rail`参数网卡，跨机控制面与`DNS`解析就会瞬间瘫痪。

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 460, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart LR
    subgraph BadPath ["<span style='white-space:nowrap'>反面典型：默认单网卡 Overlay 路径（高损耗 · 互掐 · 断直通）</span>"]
        direction LR
        B1["GPU 梯度张量"] --> B2["Pod 唯一虚拟口 eth0<br/>被迫走内核 TCP/IP 拷贝"] --> B3["VXLAN 套壳 (+50B)<br/>与健康探针挤占同一队列"] --> B4["丧失 RDMA 硬件零拷贝<br/>吞吐暴跌且易触发探针误杀"]
    end
```

### 容器安全沙箱阻断RDMA的四道隔离高墙

你可能会问：*“那我不走`eth0`发训练数据，直接让容器里的`NCCL`通信库去调宿主机的`RDMA`高速网卡不就行了？”*

问题恰恰出在这里。回顾我们在[RDMA通信原理篇](https://johng.cn/ai/thousand-gpu-cluster/rdma-principles-and-lossless-network-architecture)讲过的核心机制，一次完整的`RDMA`零拷贝通信必须靠**“两条通道打配合”**——好比两家仓库点对点发专列：**先打一通普通电话核对双方仓库门牌号与暗号（控制与寻址通道，依赖常规网口与`IP`地址），然后再开启直通轨道由搬运机器人直接进库搬货（硬件直通数据通道，依赖硬件字符设备与固定货台）**。

而`Linux`容器（`Kubernetes + containerd`）为了保护多租户安全，默认给每个`Pod`建起了一座密不透风的隔离沙箱，恰好竖起**四道隔离高墙**，把这两条通道切得七零八落：

![RDMA双通道通信模型与默认容器沙箱的四道隔离高墙：展示控制寻址与直通数据双通道机制，以及网络命名空间、设备Cgroup、锁页内存配额与跨界驱动四层阻碍与云原生打通方向](https://johng.cn/assets/images/image-5-2d1ac6500535b67bed30cd35df2e0077.webp)

我们把这四堵墙的拦截逻辑拆开来看：

1. **第一道墙：独立网络命名空间（`NetNS`）收走了“寻址地图”**
   每个`Pod`默认被关在自己独立的网络小黑屋（`Pod NetNS`）里，屋里只有一根纯软件虚拟网线（`veth pair`）连向宿主机内核协议栈，根本看不见宿主机后窗那`8`张`rail0 ~ rail7`物理算力网卡。更关键的是，网卡芯片内部的硬件地址簿（`GID`全局标识符表）是按网络命名空间严格隔离的——小黑屋里没有硬件关联的算力网口，网卡硬件地址簿里就没有这个`Pod`的合法条目。`NCCL`想找高速口认路却两眼一抹黑，如果没禁止回退，它为了保住任务不挂，就会悄悄退回`eth0`走慢十倍的`TCP Socket`。
2. **第二道墙：设备控制组（`Device Cgroup`）没收了“硬件通行证”**
   `RDMA`数据面之所以能绕开操作系统内核零拷贝发包，靠的是用户程序直接打开宿主机`/dev/infiniband/uverbs0 ~ uverbs7`字符设备，把网卡芯片上的门铃寄存器（`Doorbell / UAR`）直接映射进自己的内存空间。但容器的`Device Cgroup`安全机制默认严禁非特权容器触碰任何宿主机硬件设备文件，容器里连`/dev/infiniband/`目录都是空的，硬件直通大门直接紧锁。
3. **第三道墙：锁页内存上限（`RLIMIT_MEMLOCK`）拆掉了“固定货台”**
   这正是引发开篇`Cannot allocate memory`（`ENOMEM`）崩溃的真凶！普通程序用内存时，操作系统随时可能把暂时不用的内存页偷偷挪窝或换出到硬盘（`Swap`）；但`RDMA`网卡是绕过操作系统直接按物理地址去内存/显存搬数据的——如果搬到一半操作系统把内存页挪走了，网卡就会读到别人的机密数据甚至引发系统崩溃。因此，`RDMA`发送前必须调用`ibv_reg_mr()`用“铁图钉”把几百`MB`通信缓冲区死死钉在物理内存条上（称为**锁页内存，`Pinned Memory`**）。然而，`containerd`默认只给每个容器进程批了区区**`64KB ~ 8MB`**的锁页额度（连塞牙缝都不够）！更隐蔽的是，哪怕给`Pod`加上`IPC_LOCK`特权能力，只要算法工程师用非`root`普通账号启动训练进程，`Linux`内核出于安全规则依然会自动清空该能力，导致一钉内存就当场崩溃。
4. **第四道墙：容器内外边界造成了“驱动翻译官断联”**
   容器本身没有独立的操作系统内核，它和宿主机共用同一个`Linux`内核。这意味着内核态驱动（如网卡底层的`mlx5_core`、以及让`GPU`显存直通网卡的`nvidia_peermem`模块）必须提前装在宿主机上；而容器镜像内部又必须自带一套能跟内核对话的用户态驱动库（`rdma-core`与厂商硬件插件`libmlx5.so`）。两边只要漏了一头，要么识别不出硬件，要么显存数据被迫绕道`CPU`内存中转，跨机带宽直接腰斩。

| 容器隔离高墙 | 默认沙箱行为 | 直观类比 | 未打通时的典型故障表现 |
| :--- | :--- | :--- | :--- |
| **网络命名空间隔离** | `Pod`内仅有纯软件`veth`虚拟口，无算力网口与硬件`GID` | 关在小黑屋没有专网地图 | 找不到高速链路，**静默退化回`eth0 TCP`慢十倍** |
| <span style={{whiteSpace: 'nowrap'}}><strong>设备`Cgroup`拦截</strong></span> | 默认屏蔽`/dev/infiniband/*`硬件字符设备 | 没收了进出货运站台的通行证 | `ibv_devinfo`报找不到任何`RDMA`设备 |
| <span style={{whiteSpace: 'nowrap'}}><strong>锁页内存配额限制</strong></span> | 默认`RLIMIT_MEMLOCK`仅`64KB~8MB`，非`root`清空特权 | 不准用图钉固定货台，怕占地方 | 注册通信内存时直接报**`ENOMEM`崩溃退出** |
| **跨边界驱动割裂** | 容器无法加载内核模块，镜像易漏装用户态`Provider`库 | 内核与用户态缺少同声传译 | 找不到硬件上下文，或漏挂`peermem`致带宽腰斩 |

把这三大错配和四道高墙看明白之后，云原生千卡容器网络的全部架构设计，其实就是围绕**“怎么修好专车专用道、怎么合规发通行证与导航图、怎么松绑底座紧箍咒”**展开的精准破局。

## 破局总纲：控制与算力双平面解耦及主CNI选型

### 双平面物理隔离的核心设计准则

既然单张网卡混跑管理心跳和训练洪流必出事故，破局的第一条铁律就是对齐机房物理布线，在容器层面实施**“控制管理面与高速算力面彻底分家”**的双平面（乃至含存储的三平面）设计。

观察下方标准八卡智算服务器的机箱后窗实拍：正中央横置的双口`25G/100G`网卡聚合成`bond0`连往机柜顶管理交换机，专门负责带内管控；左右两侧对称竖插的`8`张`400Gb/s ConnectX-7`智能网卡（`rail0 ~ rail7`）则直连无损胖树交换矩阵，专门负责跨机算力协同：

![八卡智算服务器后窗双物理网络平面实拍对照：中央PCIe 8横置双口高速以太网卡组建bond0服务于带内控制平面，左右两侧PCIe 0至7对称竖插8张400Gb/s ConnectX-7网卡服务于八轨RDMA算力平面](https://johng.cn/assets/images/image-2-610a9f05fe1a6e253746df36c38b9a24.webp)

映射到`Kubernetes Pod`内部，各平面的职责边界必须泾渭分明：

1. **带内业务与控制平面（主网卡`eth0` ↔ 宿主机`bond0`）**：每个`Pod`必配的基础生命线，**独占容器内唯一的默认路由（`default route`）**。它只负责`CoreDNS`服务发现、`Kubelet`健康探针、日志监控上报，以及分布式作业刚启动时各节点凑齐人数的初始点名握手（`Rendezvous`，即连接`MASTER_ADDR:MASTER_PORT`）。哪怕算力网跑满`100%`带宽，这条管理小道依然畅通无阻，彻底杜绝探针超时误杀。
2. **高速`RDMA`算力平面（直通设备或辅助口`net1~net8` ↔ 宿主机`rail0~rail7`）**：专为大模型训练`AllReduce / AllToAll`梯度同步与分离式推理`KV Cache`传输开辟的“八车道封闭高速”。如果为其分配了容器`IP`，**只允许下发算力专网的明细路由，严禁配置默认网关**，防止日常管控流量误入算力专网。
3. **高速存储平面（按需可选 ↔ 宿主机`stor0`）**：对接并行文件系统客户端读写百`GB`级`Checkpoint`权重，与参数同步互不抢带宽。

### 四类带内主CNI架构通俗对比

在多平面架构里，专门负责为所有`Pod`创建`eth0`、管好默认路由与网络安全策略（`NetworkPolicy`）的基础底座称为**主`CNI`（`Primary CNI`）**。虽然它不直接搬运`RDMA`张量数据，但它决定了千卡集群控制面的稳定性、大规模服务转发效率以及会不会乱抢算力网卡。目前业界主流的四类基础`CNI`路线特点鲜明：

![智算Kubernetes集群四大基础CNI与云上网络方案横向对比：涵盖Flannel极简Overlay、Calico BGP三层原生路由、Cilium eBPF内核加速及AWS与阿里云VPC定制方案](https://johng.cn/assets/images/image-1-08e7aa550f2eb082592a9f0b89a9f1a6.webp)

- **`Flannel`（极简入门隧道款）**：结构最简单，靠`VXLAN`打隧道或同机柜静态路由（`host-gw`）连通跨机`Pod`。但它没有任何`NetworkPolicy`多租户隔离能力，网卡过滤规则简陋，在大规模集群下也无法优化`kube-proxy`冗长的规则链，**仅适合几台机器的实验室功能验证**。
- **`Calico BGP`（传统数通直通款）**：私有云保有量极高的成熟方案。在智算集群中通常会关掉隧道，开启**`BGP`（边界网关协议）原生三层路由模式**——让每台服务器里的`BIRD`守护进程直接像路由器一样跟机柜顶（`ToR`）交换机交换路由表，数据包零封包直通转发，同时具备完备的四层网络隔离策略，**适合传统数通运维体系成熟的企业自建集群**。
- **`Cilium eBPF`（现代内核极速首选款）**：新一代云原生网络标杆。传统网络转发像在收费站人工翻阅上万条`iptables`纸质名单（节点和`Service`越多越慢）；而`Cilium`利用`Linux`内核内置的**`eBPF`（扩展伯克利包过滤器）**技术，把转发逻辑直接注入内核挂钩点，用`O(1)`哈希表一步查表秒过，在高版本内核下还支持`BIG TCP`超大报文加速与`Hubble`可视化连接诊断。更重要的是，它支持通过配置**死死锁定只在`bond0`一张网卡上工作**，并支持关闭目录独占模式与多网卡插件和平共处，**是现代`Linux`内核千卡至万卡裸金属集群的首选主`CNI`**。
- **公有云`VPC CNI + 专用加速卡`（云托管原生款）**：如果集群直接买在公有云上，选型逻辑完全不同。云厂商普遍通过自研智能卸载硬件（如`AWS Nitro`、阿里云`CIPU`）提供深度定制网络：例如`AWS EKS`用`VPC CNI`分配原生弹性网卡`ENI`，再靠独立插件直接注入`AWS EFA`（弹性网络适配器）绕过内核通信；阿里云灵骏集群则采用`Terway ENI`搭配`eRDMA`控制器，**官方标准路径甚至无需用户额外部署`Multus`即可跑满云上高速网**。

将四类主`CNI`路线的核心选型指标汇总如下：

| 评估维度 | `Flannel` | `Calico (BGP Underlay)` | `Cilium (eBPF Native)` | 公有云`VPC CNI + EFA/eRDMA` |
| :---: | :---: | :---: | :---: | :---: |
| **带内转发开销** | 中高（`VXLAN`封包损耗） | **极低**（原生三层直通） | **最低**（内核`eBPF`短路直通） | **极低**（云硬件卸载卡直通） |
| **大规模规则性能** | 依赖外部`IPVS`支撑 | 支持`iptables / eBPF` | **原生`eBPF O(1)`哈希查表** | 依赖云厂商数据面组件 |
| **多租户安全策略** | 不支持 | **完备`L3/L4`隔离策略** | **完备`L3/L4/L7`身份级策略** | 深度融合云安全组体系 |
| **防误抢算力网卡** | 弱（易误抓非预期网口） | 支持按网口名过滤 | **极强（精准锁死`bond0`）** | 由云主机实例规格物理隔离 |
| **推荐适用场景** | 十卡内小型测试环境 | 数通`BGP`成熟的企业集群 | **千卡现代内核裸金属主力集群** | **`AWS / 阿里云`等托管智算池** |

:::info 延伸阅读
若需进一步了解`Meta`两万四千卡集群组网对照及各主`CNI`底层协议演进细节，可参考站内专题调研[云原生Kubernetes大模型训练集群CNI组件选型调研](https://johng.cn/ai/k8s-cni-selection-for-llm-training)。
:::

## 算力面架构演进：如何把八张RDMA网卡安全送进容器

主`CNI`稳稳接管了`eth0`带内管理道之后，真正的重头戏来了：**`Kubernetes`默认每次创建`Pod`只调用唯一一个主`CNI`插一张`eth0`，那服务器后窗剩下的`8`张`400Gb/s`高速算力网卡（`rail0 ~ rail7`），到底怎样才能安全、无损地交付给容器里的训练和推理进程**？

### 理解两个底层前提：双通道分工与内核命名空间双模式

在看具体方案前，先建立两个至关重要的底层认知，后面所有复杂组件的关系就会瞬间豁然开朗：

第一，**“发硬件通行证”和“配寻址导航图”归两拨不同的组件管**。在`Kubernetes`生态里，任何`CNI`网络插件都只管网络接口与`IP`路由（给容器配**寻址导航图**），绝不会去挂载`/dev/`下的硬件设备文件；而把`/dev/infiniband/uverbs0 ~ uverbs7`和`rdma_cm`（`RDMA`连接管理器，负责按`IP`路由自动完成建连握手）安全挂进容器（发**硬件通行证**），则是**`Device Plugin`（设备插件）**的专属职责。因此，任何完整的容器`RDMA`方案都必然包含设备插件。

第二，**一台机器跑多个`Pod`时，`Linux`内核提供“共享大厅”与“独立包间”两种`RDMA`硬件可见模式**（即`rdma netns`模式）：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart LR
    subgraph Shared ["<span style='white-space:nowrap'>模式一：netns shared（系统默认 · 共享大厅模式）</span>"]
        direction TB
        SH["物理网卡 mlx5_0 留在宿主机大厅<br/>多个 Pod 可同时打开同一个 uverbs0"] --> SP1["Pod A（独立网络小黑屋 A）<br/>内核仅允许其匹配归属 A 的 GID"] & SP2["Pod B（独立网络小黑屋 B）<br/>内核仅允许其匹配归属 B 的 GID"]
    end

    subgraph Exclusive ["<span style='white-space:nowrap'>模式二：netns exclusive（强隔离 · 独立包间模式）</span>"]
        direction TB
        EH["硬件切出多个独立虚拟网卡 VF<br/>或准备多张独立物理卡"] --> EP1["Pod A 独占搬走设备实例 1<br/>宿主机与 Pod B 彻底看不见"] & EP2["Pod B 独占搬走设备实例 2<br/>100% 芯片级队列与安全硬隔离"]
    end

    Shared ~~~ Exclusive
```

- **`netns shared`（默认共享模式）**：物理网卡硬件留在宿主机根空间，允许最多几十个`Pod`并发共享同一个`uverbs`字符设备，由内核在幕后按每个`Pod`的网络小黑屋（`NetNS`）严格隔离各自的硬件`GID`地址项。**最大优势是免改主板`BIOS`与网卡固件，开箱即实现一卡多享**。
- **`netns exclusive`（独占隔离模式）**：把硬件虚拟化切出来的独立虚拟网卡（`VF`）或整张物理卡，整个连根搬进目标`Pod`的小黑屋里，外人连设备影子都摸不到。**最大优势是达成`100%`物理级安全与带宽硬隔离，专为不可信多租户云设计**。

围绕“要不要给容器独立小黑屋额外插算力网口”，业界演化出了**由轻到重的两套主流架构路线**。

### 路线一：免Multus的轻量共享设备插件方案

最极简的思路是：**不装任何多网卡编排组件**，集群里只部署一个官方轻量的**`k8s-rdma-shared-dev-plugin`**（共享设备插件）。前文说过，这个插件只干一件事——当`Pod`申请`rdma/*`资源时，把宿主机的`/dev/infiniband/*`字符设备挂进容器，完全不碰容器网络栈。

在不装多网卡插件的前提下，根据`Pod`拆不拆自己的网络隔离墙，这套轻量方案分成两种截然不同的玩法：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart LR
    subgraph ModeA ["<span style='white-space:nowrap'>轻量玩法一：hostNetwork: true + 共享设备插件</span>"]
        direction TB
        PA["拆掉 Pod 网络隔离墙，直接共用宿主机网络<br/>原样看见宿主 bond0、rail0~7 及全套硬件 GID"] --> DA["共享设备插件挂载 /dev/infiniband/*"] --> HA["IB / RoCEv2 / rdma_cm 全部零损耗直通<br/>代价：同机多任务易撞端口，丧失网络隔离"]
    end

    subgraph ModeB ["<span style='white-space:nowrap'>轻量玩法二：hostNetwork: false + 共享设备插件</span>"]
        direction TB
        PB["保留 Pod 独立网络小黑屋<br/>屋里只有 Cilium eth0，看不见 rail0~7"] --> DB["共享设备插件仅递入 /dev/infiniband/*"] --> HB["借 eth0 打电话换门牌号后直调硬件<br/>仅纯原生 IB Verbs 可通；RoCEv2 多网与 rdma_cm 抓瞎"]
    end

    ModeA ~~~ ModeB
```

为什么这两种玩法的适用范围差这么多？一比就清楚：

- **玩法一（`hostNetwork: true`宿主机网络直通）**：相当于让`Pod`直接住进宿主机大厅，宿主机调通的`bond0`、`rail0 ~ rail7`、路由表和硬件`GID`全部现成可用，不管是`InfiniBand`还是`RoCEv2`都能瞬间跑满线速！但代价也极其直接：**容器彻底失去了端口隔离**——如果同一台八卡机器同时调度两个四卡微调任务，只要两边框架默认都去监听`29500`端口就会当场撞车报错，而且`Kubernetes NetworkPolicy`防火墙对此完全失效。因此它**只适合内部单租户、永远整机`8`卡固定打包独占的预训练专线池**。
- **玩法二（`hostNetwork: false`独立网络仅挂设备）**：保留了`Pod`干净独立的网络小黑屋和端口隔离，屋里只有`eth0`。这时候容器为什么在**纯原生`InfiniBand`**下居然还能跑通`NCCL`？因为原生`IB`交换机认的是子网管理器提前发给物理端口的`16`位硬件门牌号（`LID`），根本不看容器`IP`——两边的`NCCL`只需先借`eth0`打个电话把各自的`LID`和队列号互换一下，接着就能直接推开`uverbs`硬件大门全速发包了！然而一旦换成**`RoCEv2`八轨以太网**（内核要求小黑屋里必须有`rail`网口和`IP`才肯生成合法硬件`GID`），或是跑依赖内核路由表寻址的**`rdma_cm`应用**（如部分分离式推理`KV Cache`传输引擎），屋里看不见`rail`网口的容器就会立刻报错或退回`TCP`。

### 路线二：基于Multus与无锁NV-IPAM的多平面编排方案

怎样才能既**坚守`hostNetwork: false`的容器独立端口与安全隔离**，又把`8`张`RoCEv2 / InfiniBand`高速网卡堂堂正正地送进`Pod`小黑屋，完美通吃单卡切分混部、动态`GID`与多租户硬隔离？答案就是云原生智算集群的标准主力底座——**`Multus CNI`多网卡编排体系**。

#### Multus“插线总协调官”与无锁NV-IPAM发号器

`Multus CNI`自己并不负责建隧道或转发数据包，它扮演的是容器创建时的**“插线总协调官（`Meta-Plugin`）”**：接管节点网络配置第一入口后，每当有新`Pod`诞生，它先喊主`CNI`（`Cilium`）插好带唯一默认网关的`eth0`；接着看一眼`Pod`头上有没有贴“申请高速副卡”的注解标签（对应`NetworkAttachmentDefinition`，简称`NAD`）——没贴标签的普通业务容器到此结束，零额外负担；贴了标签的训推容器，它就按顺序喊辅助`CNI`插件把`net1 ~ net8`八张算力网口整整齐齐插进同一个`Pod`里！

![基于Multus CNI的多网卡双平面编排方案全景：涵盖Meta-Plugin链式注入流程、Pod独立命名空间三平面物理映射、辅助CNI与设备插件协同及Thin与Thick部署形态对比](https://johng.cn/assets/images/image-2-7813be846da9c70059aa195c219e50c8.webp)

:::tip 为什么千卡集群部署Multus应选Thick Daemon而非Thin模式？
`Multus`提供两种运行形态：**轻量模式（`Thin Plugin`）**每次建容器都要临时启动进程去直连集群`APIServer`拉取网络定义，百台机器同时建`Pod`时容易给控制面添堵；**守护进程模式（`Thick Daemon`）**则在每台节点常驻一个后台进程本地缓存配置，通过本机`Unix Socket`极速响应，高并发稳定性与日志可观测性远胜前者，是千卡生产环境与`NVIDIA Network Operator`的标准形态。
:::

给`Pod`插上`net1 ~ net8`的同时，还得配一个**`IPAM`（`IP`地址管理发号器）**给每张副卡发一个全网不重样的算力专网`IP`。别小看这个“发门牌号”的动作，在千卡集群里选错发号器会直接引发雪崩：

- **`host-local`（单机记事本发号）**：只在单台机器硬盘记账，互相不通气，除非人工给`128`台机器手写`128`份不同网段配置，否则跨机必撞号，只能单机测试玩玩。
- **`Whereabouts`（全村抢同一本账本）**：把全集群的地址账本存在`Kubernetes etcd`数据库里，每次建网卡都要向`APIServer`申请全局分布式乐观锁改账本。平时零星建几个`Pod`没感觉，可一旦千卡训练任务下发，`128`台机器在`1`秒内同时拉起八网卡`Pod`（瞬间爆发**`1,024`次并发抢锁**去改同一个对象），就会当场引爆`etcd`锁冲突重试风暴，大批`Pod`卡死在`ContainerCreating`超时报错！
- **`NVIDIA NV-IPAM`（提前按节点批发号段 · 千卡标配）**：采用聪明的**“中心按节点预批发 + 本机内存零锁秒发”**两级架构——中心控制器提前从大池子里给每台服务器划拨一小段专属地址块（比如每台预分`16`个号），建`Pod`时节点直接在本地内存毫秒级发号，**全程对`APIServer`与`etcd`零并发抢锁**！

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 440, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14}}}%%
flowchart LR
    WB["传统 Whereabouts 抢锁瓶颈<br/>128 台节点建 Pod 瞬间发 1024 次请求<br/>同时争抢 etcd 全局锁引发重试超时风暴"] ~~~ NV["NVIDIA NV-IPAM 预分块无锁架构<br/>中心提前为每台节点划拨专属小号段<br/>建 Pod 时本机内存零锁竞争毫秒级秒发"]
```

:::warning 千卡八轨容器子网容量铁律：切勿把单轨地址池塞进/24小网段！
采用`NV-IPAM`按节点预批发地址块时必须算准容量账：假设`128`台八卡服务器需支持单卡切分跑`8`个小模型容器，加上滚动升级新旧交替双倍缓冲，每台节点每条轨道预留`16`个地址（`perNodeBlockSize: 16`），单条轨道就需要**`128 × 16 = 2,048`个`IP`**！如果图省事和宿主机挤在只有`254`个地址的`/24`小网段里，第`16`台机器入群就会把地址池撑爆。标准做法是为`rail0 ~ rail7`容器平面独立规划`8`个**`/21`（`2,046`个可用地址）或`/20`（`4,094`个可用地址）大子网**。
:::

#### Multus骨架下的三种数据面后端演进

立稳了`Multus + NV-IPAM`这套标准骨架后，具体用哪种辅助`CNI`插件把物理网卡的能力变进`Pod`里？根据业务对**单卡多容器共享、多租户安全硬隔离与整卡极限性能**的不同诉求，只需在同一个`Multus`底座下按节点池灵活选用以下三种数据面后端：

**第一种：`Macvlan / IPVLAN / IPoIB`虚拟子接口共享（免改固件 · 训推一体混部主力）**
保持内核默认的`netns shared`共享模式，由辅助插件在宿主机`rail0`物理口上派生出轻量级二层虚拟子网口塞进`Pod`（`RoCEv2`以太网用`Macvlan`或`IPVLAN`，原生`InfiniBand`用`IPoIB`），底层**继续搭配`k8s-rdma-shared-dev-plugin`**把同一个`uverbs`字符设备共享挂载给多个`Pod`。
- **通俗理解与适用边界**：相当于给一张物理网卡开了几十个带独立门牌号的“虚拟分机号”。它**完全不需要折腾主板`BIOS`和网卡`SR-IOV`固件**，单张`400G`网卡就能轻松分给十几个微调或在线推理`Pod`并发跑满`RDMA`；唯一短板是大家共用同一个硬件上下文，无法在网卡芯片层对某个调皮的`Pod`做硬件级带宽限死，最适合**企业内部互信团队的训推一体混部底座**。

**第二种：`SR-IOV`硬件虚拟化独占（芯片级硬切分 · 多租户算力云标配）**
如果集群要对外售卖给不同企业租户，或者跑金融政企强合规负载，“共享大厅”就不够安全了。此时可开启智能网卡芯片内置的硬件级`PCIe SR-IOV`（单根`I/O`虚拟化）引擎与嵌入式硬件交换机（`eSwitch`），直接在硅片层把一张物理网卡（`PF`）劈成多张拥有独立硬件队列、独立`PCIe`地址和独立`uverbs`设备的**硬件虚拟网卡（`VF`）**：

![支持PCIe Gen5 x16硬件级SR-IOV虚拟化切分与嵌入式eSwitch卸载的NVIDIA ConnectX-7智能网卡实物：配备双高速光口笼与大面积黑色散热鳍片，单卡可在硬件层派生多达上百个独立RDMA虚拟功能VF](https://johng.cn/assets/images/image-3-ebe907866c90626c6ca8efb54ae761a8.webp)

- **通俗理解与适用边界**：配合`SR-IOV Device Plugin`、`SR-IOV CNI`与`rdma-cni`（开启内核`netns exclusive`独占模式），每个租户`Pod`直接把属于自己的那张硬件`VF`搬回独立包间，还能在网卡芯片层强制打上租户专属`VLAN`（`RoCE`侧）或`PKey`分区键（`IB`侧）并卡死最高带宽限速（`QoS`），达成**`100%`物理级安全与性能隔离**。代价是需要开启主板`BIOS IOMMU`与网卡固件切分，运维复杂度最高，专为**公有智算云与强安全多租户平台**打造。

**第三种：`Host-Device`物理整卡移入（零虚拟化损耗 · 八轨独占预训练极致形态）**
在`8 GPU + 8 NIC`（包含最新一代单口`800Gb/s`的`ConnectX-8 SuperNIC`）一卡配一轨的大模型预训练主力节点上，一张物理算力网卡本就一对一服务于同侧`PCIe Switch`下的那`1`张`GPU`，根本不需要一卡多享：

![面向下一代一卡一轨大模型集群的NVIDIA ConnectX-8 SuperNIC PCIe Gen6 x16智能网卡实拍：全包覆金色阳极氧化散热甲下集成800Gb/s原生RDMA引擎，挡板处提供单口超高速OSFP光模块笼](https://johng.cn/assets/images/image-4-ac01021a96f513ac977c8a2677590b6d.webp)

- **通俗理解与适用边界**：`Pod`启动瞬间，`Host-Device CNI`干脆把宿主机上的`rail0 ~ rail7`物理网口**整张卡连根拔起搬进`Pod`的独立网络小黑屋**，训练结束销毁`Pod`时再自动归还宿主机。这样既保留了`eth0`容器独立网络隔离，又连半点虚拟子接口或`SR-IOV`开销都没有，适合**追求极致裸金属线速的八轨整卡分配预训练池**。

:::info 延伸阅读
若需进一步查阅`SR-IOV CNI`链式调用`RDMA CNI`的底层时序细节，可参考站内专题[云原生Kubernetes训练集群Multus、SR-IOV与RDMA技术方案](https://johng.cn/ai/kubernetes-multus-sriov-rdma-training-network)。
:::

## RoCEv2与InfiniBand在容器中的寻址隔离差异

选好了容器网络架构，在真正动手落地前，还必须理清最后一层关键原理：虽然容器里的`NCCL`调的都是同一套`Verbs`接口，但**`RoCEv2`（无损以太网）**和**`InfiniBand`（原生无限带宽网）**在容器小黑屋里的寻址握手与隔离脾气截然不同，很多线上“静默退回`TCP`”的疑难杂症都源于混淆了这两者。

![RoCEv2与InfiniBand在容器中的寻址隔离差异：左侧拆解RoCEv2的动态硬件GID映射与三大避坑，右侧拆解InfiniBand的IPoIB握手、全零GUID破解与核心机制对照](https://johng.cn/assets/images/image-6-4a65d5c2099e82f16567012a09e0aa68.webp)

### RoCEv2：动态硬件GID映射与共享模式“写死索引”大坑

`RoCEv2`是把`RDMA`数据包封装在标准`UDP`（端口号`4791`）里跑在以太网上的，因此网卡硬件每次绕过内核发包时，必须查自己的硬件`GID`地址簿填上合法的源`IP`与源`MAC`。在`Multus`多平面容器里，这个闭环由内核全自动完成：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 460, "nodeSpacing": 16, "rankSpacing": 24, "padding": 14}}}%%
flowchart LR
    S1["① Multus 插入 net1<br/>NV-IPAM 配好专属 Pod IP"] ==> S2["② 内核管家自动登记<br/>roce_gid_mgmt 监听到新 IP<br/>写入网卡硬件 GID 表并标记所属 Pod"] ==> S3["③ NCCL 自动认领<br/>扫描当前小黑屋可见条目<br/>精准选中本 Pod 的 RoCEv2 GID"]
```

看懂这个自动登记过程，就能瞬间明白`RoCEv2`容器化最著名的三大避坑原理：

1. **为什么共享模式下严禁照抄裸机经验硬编码`GID Index = 3`**？在裸金属或整卡独占模式下，每张网卡只有`1`个`IPv4`地址，对应的`RoCEv2`条目永远固定排在硬件`GID`表的`3`号位（`Index 3`），所以很多裸机教程习惯写死环境变量指明用`3`号位。但在`Macvlan`单卡多`Pod`共享模式下，同一张物理网卡上每新起一个`Pod`，内核就会往同一张硬件表后面动态追加`5`号位、`7`号位、`9`号位！如果你在容器里死板写死只准用`3`号位，后面启动的`Pod`就会去抢第一个`Pod`的专属条目，被内核权限检查当场拦截，进而报错或静默退化回`TCP`！**因此在共享容器里必须去掉硬编码索引，让通信库按当前命名空间自动认领**。
2. **为什么必须在容器内部显式透传无损优先级标签**？因为`RDMA`发包彻底绕过了宿主机操作系统内核，宿主机配的`iptables`流量打标规则根本碰不到容器发出的`RDMA`报文。如果不通过容器环境变量显式告诉网卡给数据包打上与交换机约定的无损优先级标记（如`DSCP 26 / TC 106`与服务等级`SL 3`），这批高速报文一进交换机就会掉进普通有损队列，遇上微突发拥塞直接丢包卡死。
3. **为什么辅助网口`MTU`必须与宿主机严丝合缝**？容器里`Macvlan / SR-IOV`子网口的`MTU`绝不能大于宿主机父网口，全链路须统一对齐算力网`4200`字节巨型帧基线。

### InfiniBand：为什么纯硬件转发仍需IPoIB与全零GUID死锁

原生`InfiniBand`网络依靠集中式子网管理器（`OpenSM`或商业版`NVIDIA UFM`）给每个物理端口分配`16`位硬件地址`LID`，交换机纯靠`LID`硬件极速转发，数据面压根不用`IP`协议。这就引出了初学者最常问的两个问题：

- **既然原生`IB`发数据不用`IP`，为什么在`Multus`方案里还要用`IPoIB`插件给容器分`IP`**？
  原因就在前文讲过的“先打电话对暗号、再发直通专列”！两个跨机器的`Pod`在拉起原生`IB`硬件队列（`QP`）之前，彼此并不知道对方的硬件`LID`、队列编号（`QPN`）和内存访问密钥（`rkey`），必须先通过常规`TCP/IP`网络连接（带外引导握手或`rdma_cm`）把这串“接头暗号”交换过来。`IPoIB`（基于`IB`模拟出的虚拟`IP`子口）干的就是**接通这前`10`毫秒握手电话**的活儿——一旦暗号对上，通信立刻切入纯原生`IB`硬件通道跑满`400Gb/s`线速，`IPoIB`本身完全不参与后续沉重的梯度搬运。
- **为什么多租户开启`IB-SRIOV`后新切出的网卡会长期瘫痪在`PORT_DOWN`**？
  在以太网里，虚拟网卡随机生成一个`MAC`地址就能立刻通信；但在安全管控极严的`InfiniBand`网络里，每张网卡必须拥有合法的`64`位全局硬件身份证（`GUID`）才能获准入网。刚通过`SR-IOV`切出来的硬件`VF`，出厂默认`GUID`全是`00:00:...:00`，子网管理器一看是“全零黑户”就会直接拒绝激活端口！因此在多租户`IB`云中，必须配套部署控制面组件（`ib-kubernetes`）联动`NVIDIA UFM`平台——在`Pod`创建瞬间动态签发合法`GUID`，并把该端口划入租户专属的硬件隔离分区（**`PKey`**，相当于`IB`交换机芯片级的硬件`VLAN`）。

## 全场景方案对比与架构选型决策指南

至此，我们已经把云原生智算集群从轻量直通到标准多平面编排的**两大路线、共五种具体落地形态**全部拆解完毕。将它们放在同一张全景坐标系下横向对比，优劣取舍一目了然：

| 评估维度 | 轻量方式一：`hostNetwork: true` | 轻量方式二：`hostNetwork: false`仅挂设备 | `Multus` + `Macvlan / IPoIB`共享 | `Multus` + `SR-IOV`硬件虚拟化 | `Multus` + `Host-Device`整卡移入 |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **`Pod`端口隔离** | 无（共用宿主机端口） | **独立隔离** | **独立隔离** | **独立隔离** | **独立隔离** |
| **单物理卡多`Pod`共享** | 共用宿主机同一`IP` | 仅纯`IB Verbs`可用 | **支持（独立`Pod IP`）** | **支持（独立硬件`VF`）** | 不支持（整张物理卡独占） |
| **原生`IB`兼容性** | **完美支持** | **仅纯`Verbs`支持** | **完美支持** | **完美支持（配`UFM`）** | **完美支持** |
| **`RoCEv2`与`rdma_cm`** | **完美支持** | 受阻易退回`TCP` | **完美支持** | **完美支持** | **完美支持** |
| **硬件级安全与限速** | 无 | 弱（共享`uverbs`） | 弱（共享`uverbs`） | **极强（独立`VF + QoS`）** | **极强（物理整卡独占）** |
| **架构与运维复杂度** | **极低** | **极低** | **适中（免改固件）** | 高（需`BIOS/VF`切分） | 中低（免改固件） |

在实际工程立项时，无需盲目堆砌最复杂的组件，只需顺着下面这棵选型决策树对号入座即可精准拍板：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 380, "nodeSpacing": 18, "rankSpacing": 30, "padding": 14}}}%%
flowchart TD
    Start["千卡 K8s 智算集群容器网络架构选型"] --> C0{"自建裸金属机房<br/>还是采购公有云托管节点？"}

    C0 -->|"公有云托管智算实例"| Cloud["直接采用云原生耦合方案<br/>AWS VPC CNI + EFA 或 阿里云 Terway + eRDMA"]

    C0 -->|"自建裸金属（主 CNI 首选 Cilium 锁死 bond0）"| Q1{"是否存在单机多任务混部、<br/>独立端口诉求或多租隔离？"}

    Q1 -->|"否：内部单租户、整机 8 卡永远固定独占"| S1A["选用【轻量路线 · 玩法一】<br/>hostNetwork: true + 共享设备插件<br/>极简零损耗，IB / RoCEv2 通吃"]

    Q1 -->|"是：必须保持 hostNetwork: false 容器隔离"| Q2{"是否属于纯原生 IB 且仅跑标准 NCCL<br/>（无 RoCEv2、无 rdma_cm 依赖）？"}

    Q2 -->|"是：内部互信纯 IB 极简池"| S1B["可选【轻量路线 · 玩法二】<br/>hostNetwork: false + 共享设备插件<br/>免装 Multus，借 eth0 握手直驱 IB"]

    Q2 -->|"否：含 RoCEv2 / 分离式推理 / 训推混部 / 多租云"| Q3{"采用【标准路线 · Multus + NV-IPAM】<br/>按安全隔离与分卡粒度选定后端："}

    Q3 -->|"内部多团队微调、在线推理与单卡共享"| B1["Macvlan / IPoIB + 共享设备插件<br/>免改固件开箱即用，主力通用底座"]
    Q3 -->|"对外售卖公有算力云、金融政企强隔离"| B2["SR-IOV CNI + rdma-cni (exclusive)<br/>芯片级独立 VF、VLAN/PKey 与带宽硬限速"]
    Q3 -->|"8GPU + 8NIC 同轨整机独占预训练池"| B3["Host-Device CNI 物理整卡移入<br/>兼顾容器端口隔离与 100% 裸金属线速"]
```

具体到企业最常见的四类智算集群建设场景，推荐组合如下：

1. **内部单团队、整机八卡独占的大模型预训练专线池**：优先采用**`Cilium`（锁死`bond0`）+ 共享设备插件 + `hostNetwork: true`**。既然每台服务器永远只跑`1`个占满`8`张卡的`Worker Pod`，根本不存在同机抢端口问题，省掉多网卡编排能让千卡任务拉起最快、故障排查链路最短。
2. **承载单卡微调、在线推理混部与`PD`分离式推理的企业级训推一体主力集群**：强烈推荐采用**`Cilium` + `Multus (Thick Daemon)` + `NV-IPAM` + `Macvlan / IPoIB` + 共享设备插件**。免去复杂的硬件固件改造，一套底座即可通吃`RoCEv2`与`InfiniBand`、兼顾整机八轨训练与单卡多容器共享，是当前覆盖面最广的黄金标准架构。
3. **对外商业化售卖的智算云或金融政企强合规多租户平台**：采用**`Cilium` + `Multus` + `NV-IPAM` + `SR-IOV`（开启`netns exclusive`）**，依托智能网卡硬件`VF`与`VLAN / PKey`把租户间的安全边界与性能干扰彻底锁死在芯片硅片层。
4. **实际生产中的分池混搭演进**：在同一套`Cilium + Multus + NV-IPAM`集群里，完全可以给“整机预训练节点池”绑定`Host-Device`或`Macvlan`八轨网络定义，给“多租推理节点池”绑定`SR-IOV`网络定义——上层作业只需切换一行注解即可平滑演进，底座无需推倒重来。

## 总结

理顺云原生千卡容器网络的架构设计，核心是跳出“用一张默认虚拟网卡包打天下”的传统思维定式，把痛点成因与组件职责一层层剥开：

1. **看清病根才能精准下药**：默认单网卡`Overlay`会带来隧道套壳损耗、管理心跳与训练洪流互掐及多网卡盲抢断网；而默认容器沙箱则通过`NetNS`小黑屋、设备`Cgroup`拦截、几`MB`锁页内存上限与跨界驱动四道高墙截断`RDMA`双通道，轻则静默退回慢十倍的`TCP`，重则报`ENOMEM`当场崩溃。
2. **严守控制与算力双平面物理分离**：选用`Cilium eBPF`（或`Calico BGP`）锁死在带内`bond0`上专职管好`eth0`控制面与唯一默认路由；算力面绝不混跑日常管控流量，并确保底座配置兼容后续多网卡扩展。
3. **按隔离与共享诉求选准`RDMA`接入阶梯**：单租整机独占池可用轻量共享设备插件配`hostNetwork: true`极简落地；企业级训推一体与多租户集群则应构建`Multus + NV-IPAM`（预分块无锁发号并规划`/21 ~ /20`充裕八轨子网）标准骨架，按需搭配`Macvlan / IPoIB`共享、`SR-IOV`硬件硬切分或`Host-Device`整卡直通，并严格区分`RoCEv2`动态`GID`与`InfiniBand IPoIB / PKey`的协议边界。

把整套架构蓝图与选型逻辑彻底吃透后，下一篇[云原生千卡多平面容器网络与Pod间RDMA落地实战](https://johng.cn/ai/thousand-gpu-cluster/pod-rdma-zero-loss-communication-ib-and-roce-practice)将直接进入`Ubuntu 26.04 LTS`实操现场，按工程施工顺序手把手带你完成运行时锁页解禁、`Cilium`锁口安装、两套`RDMA`方案配置下发以及跨机`Pod`四步防退化线速验收。

## 参考资料

- [CNCF Container Network Interface (CNI) Specification](https://github.com/containernetworking/cni/blob/main/SPEC.md)
- [Cilium Official Documentation: Native Routing, eBPF Host-Routing & CNI Chaining](https://docs.cilium.io/en/stable/network/concepts/routing/)
- [k8snetworkplumbingwg: Multus CNI Architecture & Thick Plugin Guide](https://github.com/k8snetworkplumbingwg/multus-cni/blob/master/docs/how-to-use.md)
- [NVIDIA kubernetes-ipam (NV-IPAM) Multi-Node Pool Allocation Design](https://github.com/Mellanox/nvidia-k8s-ipam)
- [Linux Kernel RDMA Subsystem Network Namespace Isolation (rdma-system Manpage)](https://man7.org/linux/man-pages/man8/rdma-system.8.html)
- [NVIDIA Network Operator Official Documentation: Architecture & Deployment Modes](https://docs.nvidia.com/networking/display/kubernetes)
