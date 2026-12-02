---
slug: "/ai/thousand-gpu-cluster/pod-rdma-zero-loss-communication-ib-and-roce-practice"
title: "22 | 云原生千卡多平面容器网络与Pod间RDMA落地实战：从底座配置到线速验收"
hide_title: true
keywords:
  - 千卡集群实战
  - Ubuntu 26.04 LTS
  - Cilium安装配置
  - Multus CNI实战
  - NVIDIA NV-IPAM
  - NicClusterPolicy
  - k8s-rdma-shared-dev-plugin
  - MacvlanNetwork
  - IPoIBNetwork
  - SR-IOV配置
  - Host-Device直通
  - RLIMIT_MEMLOCK
  - containerd 2.0
  - GPUDirect RDMA压测
  - ib_write_bw
  - nccl-tests验收
description: "多平面容器网络与Pod间RDMA方案选定后，若部署顺序错乱、漏开锁页配额或漏配无损参数，仍会导致容器崩溃或静默回退TCP。基于Ubuntu 26.04贯通运行时解锁、Cilium锁口、Multus与NV-IPAM部署及四步线速验收。"
toc_max_heading_level: 3
last_update:
  date: "2026-12-02"
---

## 端到端工程交付总览与网段规划基线

![云原生千卡Pod间RDMA零损耗通信全栈落地全景：涵盖击破容器四道隔离高墙、多场景RDMA接入配置、RoCEv2与InfiniBand协议寻址调优及自底向上四步防退化线速验收](<assets/云原生千卡多平面容器网络与Pod间RDMA落地实战：从底座配置到线速验收/image.webp>)

在[云原生千卡容器网络架构设计](/ai/thousand-gpu-cluster/cni-selection-and-multus-dual-plane-architecture)中，我们已经彻底理清了默认容器网络失灵的底层症结，并敲定了“控制与算力双平面物理分离”以及从轻量共享设备插件到`Multus + NV-IPAM`的完整选型蓝图。

进入真机实操阶段，**施工先后顺序直接决定成败**——如果还没放开容器运行时的锁页内存上限就着急拉起训练`Pod`，或者还没关掉主`CNI`的目录独占开关就强装`Multus`，现场立刻就会陷入连环报错。承接前序[控制面搭建](/ai/thousand-gpu-cluster/k8s-cluster-architecture-and-control-plane-tuning)与[Operator自运维底座](/ai/thousand-gpu-cluster/nfd-gpu-operator-and-network-operator-practice)交付的`128`台八卡**`Ubuntu 26.04 LTS`**（搭载`containerd 2.x`）集群，严格遵循以下**四阶段标准交付流水线**即可一次跑通零损耗容器网络：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 520, "nodeSpacing": 16, "rankSpacing": 24, "padding": 14}}}%%
flowchart LR
    S1["阶段一：底座前置解锁<br/>核验驱动与 PCIe ACS<br/>containerd 解禁 MEMLOCK"] ==> S2["阶段二：带内主 CNI 锁口<br/>Helm 部署 Cilium eBPF<br/>锁死 bond0 并预留链式入口"] ==> S3["阶段三：RDMA 网络接入<br/>轻量共享设备插件 Pod 配置<br/>或 Multus + 八轨 NV-IPAM 编排"] ==> S4["阶段四：跨机四步验收<br/>设备/路由核查 · Verbs 压测<br/>NCCL GDRDMA 防退化闭环"]
```

全集群`128`台八卡节点的物理接口、容器子网与`MTU`（最大传输单元）基线规划统一对齐如下表，现场实施时可直接按此网段表套用或按机房实际规划等比替换：

| 网络平面角色 | 宿主机网口 | 容器内网口 | 网段与掩码规划 | `MTU`基线 | 核心路由与配置红线 |
| :--- | :---: | :---: | :--- | :---: | :--- |
| **带内管理与主网** | `bond0` | `eth0` | 宿主`172.16.0.0/16`<br/>容器`10.244.0.0/16` | `1500` | `Cilium`强锁`bond0`，**持有`Pod`唯一`default`路由** |
| **八轨算力专网** | `rail0~rail7` | `net1~net8`<br/>（多平面模式） | 宿主`10.200.<0~7>.0/24`<br/>容器`10.201.<r*16>.0/20` | `4200` | 每轨`/20`含`4,094`个`IP`，**仅配`10.201.0.0/16`明细路由** |
| **全闪存储专网** | `stor0` | 宿主机`CSI`挂载<br/>（或按需`net9`） | `10.210.0.0/16` | `9000` | 独立存储交换网，与参数同步物理隔离 |

## 宿主机驱动核验与容器运行时锁页解禁

无论后续选择轻量设备插件方案还是`Multus`多平面方案，第一步都必须在全部`Ubuntu 26.04 LTS`计算节点上统一扫清**跨界驱动对齐**与**锁页内存限制（`RLIMIT_MEMLOCK`）**两道底层障碍。

### 宿主机内核模块与业务镜像用户态驱动对齐

按照“宿主机固化内核态驱动、业务镜像内置用户态驱动库”的分离式准则，先在计算节点执行前置核验，确保`DOCA-OFED`核心模块、`GPUDirect RDMA`显存直通模块（`nvidia_peermem`）、内核`IOMMU`透传参数及主板`PCIe Switch ACS`（访问控制服务，未关闭会导致跨卡流量绕行`CPU`）全部达标：

```bash
# 1. 核验宿主机 RDMA 核心模块与 GPUDirect 显存直通模块均已加载
lsmod | grep -E "mlx5_core|mlx5_ib|ib_uverbs|rdma_cm|nvidia_peermem"

# 2. 核验内核启动参数已开启 IOMMU 透传，且主板 BIOS 已彻底关闭 PCIe ACS 拦截
grep -o "iommu=pt" /proc/cmdline
sudo lspci -vvv | grep -i "ACSCtl:" | grep "SrcValid+" && echo "警告：发现未关闭的 PCIe ACS！" || echo "PCIe ACS 已安全关闭"
```

与此同时，在构建算法团队使用的基础训练/推理`Dockerfile`镜像时，务必预装标准`rdma-core`与`ConnectX`用户态硬件插件库`libmlx5`（`ibverbs-providers`），**严禁在运行容器时从宿主机暴力挂载`/usr/lib`目录污染容器环境**：

```dockerfile
# 训练/推理基础镜像 Dockerfile 必装用户态 RDMA 驱动与压测工具片段（Ubuntu 26.04 基础层）
RUN apt-get update && apt-get install -y --no-install-recommends \
    rdma-core \
    libibverbs1 \
    ibverbs-providers \
    librdmacm1 \
    ibverbs-utils \
    perftest \
    iproute2 && \
    rm -rf /var/lib/apt/lists/*
```

### 全局放开containerd 2.x锁页内存配额

为了彻底根除非`root`普通账号运行容器时`IPC_LOCK`能力被内核清空、调用`ibv_reg_mr()`钉死通信显存时报`Cannot allocate memory`（`ENOMEM`）崩溃的顽疾，我们在每台`Ubuntu 26.04 LTS`计算节点的`containerd 2.x`底层注入无限制基础`OCI`规范（可通过`Ansible`批量下发）：

```bash
# 1. 放开 systemd 对 containerd 守护进程自身的锁页内存上限
sudo mkdir -p /etc/systemd/system/containerd.service.d
cat <<'EOF' | sudo tee /etc/systemd/system/containerd.service.d/memlock.conf
[Service]
LimitMEMLOCK=infinity
EOF

# 2. 生成 containerd 2.x 基础 OCI 规范文件，将软硬 RLIMIT_MEMLOCK 设为无限制（2^64 - 1）
sudo containerd oci spec | jq '.process.rlimits = [
  {"type": "RLIMIT_NOFILE", "hard": 1048576, "soft": 1048576},
  {"type": "RLIMIT_MEMLOCK", "hard": 18446744073709551615, "soft": 18446744073709551615}
]' | sudo tee /etc/containerd/cri-base.json > /dev/null
```

接着检查`/etc/containerd/config.toml`（注意`containerd 2.x`采用`version = 3`插件路径语法），确保常规`runc`与`GPU`专属`nvidia`两个运行时均已挂载`base_runtime_spec = "/etc/containerd/cri-base.json"`：

```toml
# /etc/containerd/config.toml 运行时配置核对片段（containerd 2.x · version = 3）
version = 3

[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runc]
  runtime_type = "io.containerd.runc.v2"
  base_runtime_spec = "/etc/containerd/cri-base.json"
  [plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runc.options]
    SystemdCgroup = true

[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.nvidia]
  runtime_type = "io.containerd.runc.v2"
  base_runtime_spec = "/etc/containerd/cri-base.json"
  [plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.nvidia.options]
    BinaryName = "/usr/bin/nvidia-container-runtime"
    SystemdCgroup = true
```

```bash
# 重新加载 systemd 配置并平滑重启 containerd 使其立即生效
sudo systemctl daemon-reload && sudo systemctl restart containerd
```

## 部署Cilium带内主CNI与锁死管理口实战

完成节点运行时解锁后，第二步是在**带内业务与管理物理平面**上安装主`CNI`（`Cilium`）。在物理机柜中，每台计算节点的`bond0`聚合口统一上联至机柜顶部的`1U`高密`25GbE/100GbE ToR`带内管理交换机（如下图所示），与`8`张`400G`算力网卡从物理链路上彻底隔离：

![承载千卡集群Pod主网卡eth0与带内管控流量的1U企业级48口25GbE加8口100GbE机柜顶交换机实物：左侧密集排布48个SFP28下行口连接服务器bond0，右侧蓝框区域提供8个100GbE QSFP28高速上联口](<assets/云原生千卡多平面容器网络与Pod间RDMA落地实战：从底座配置到线速验收/image-1.webp>)

先在管理节点添加`Cilium`官方`Helm`仓库并安装`cilium-cli`运维工具：

```bash
# 在管理节点添加 Cilium Helm 仓库并安装官方 cilium-cli 状态巡检工具
helm repo add cilium https://helm.cilium.io/
helm repo update

CILIUM_CLI_VER=$(curl -s https://raw.githubusercontent.com/cilium/cilium-cli/main/stable.txt)
curl -L --fail --remote-name-all \
  "https://github.com/cilium/cilium-cli/releases/download/${CILIUM_CLI_VER}/cilium-linux-amd64.tar.gz"
sudo tar xzvfC cilium-linux-amd64.tar.gz /usr/local/bin && rm -f cilium-linux-amd64.tar.gz
```

在编写生产配置文件`cilium-values.yaml`时，务必核准以下核心参数，严防`Cilium`误抢算力网卡或覆盖后续`Multus`入口文件：

| 关键配置项 | 生产设定值 | 工程作用说明 |
| :--- | :--- | :--- |
| `devices` | `"bond0"` | **防串轨核心红线**：强制`eBPF`仅挂载带内管理口，零触碰`rail0~7`与`stor0` |
| `cni.exclusive` | `false` | **多平面兼容红线**：禁止`Cilium`独占重命名`/etc/cni/net.d/`下的`Multus`顶层配置 |
| `routingMode` | `"native"` | 关闭`VXLAN`隧道封装，开启零损耗原生三层路由转发 |
| `autoDirectNodeRoutes` | `true` | 同二层网段节点间自动注入内核直连路由（跨三层机柜则配合`bgpControlPlane`） |
| `enableIPv4BIGTCP` | `true` | 借助`Ubuntu 26.04`高版本内核放大带内监控与元数据大包吞吐 |

完整生产级`cilium-values.yaml`及安装验证指令如下：

```yaml
# cilium-values.yaml —— 锁死带内 bond0、免隧道原生路由且兼容 Multus 编排的生产配置
ipam:
  mode: "cluster-pool"
  operator:
    clusterPoolIPv4PodCIDRList: ["10.244.0.0/16"]
    clusterPoolIPv4MaskSize: 24

cni:
  exclusive: false

devices: "bond0"
nodePort:
  directRoutingDevice: "bond0"

routingMode: "native"
ipv4NativeRoutingCIDR: "10.244.0.0/16"
autoDirectNodeRoutes: true
kubeProxyReplacement: "false"

bgpControlPlane:
  enabled: true

bpf:
  masquerade: true
enableIPv4BIGTCP: true

hubble:
  enabled: true
  relay:
    enabled: true
```

```bash
# 部署 Cilium 主 CNI 并等待全部 128 台节点收敛就绪
helm upgrade --install cilium cilium/cilium \
  --version 1.17.2 \
  --namespace kube-system \
  -f cilium-values.yaml \
  --wait

# 核验 Cilium 仅接管 bond0 接口、处于 Native 原生路由模式且全集群节点 Ready
cilium status --wait
kubectl exec -n kube-system ds/cilium -- cilium-dbg status | grep -E "Devices|Routing"
kubectl get nodes | head -n 10
```

确认终端输出`Devices: bond0`与`Routing: Network: Native`，且全部`128`台节点状态由`NotReady`变为健康的`Ready`，带内`eth0`主网底座即部署完毕。

## 落地两套容器RDMA网络接入配置

主网就绪后，请根据团队在理论篇选定的技术路线，选择对应的配置分支执行（单租整机预训练专线池可直接走**轻量分支**；通用训推一体混部与多租户集群请执行**主力分支**）。

### 轻量分支：直用共享设备插件的两种Pod接入配置

如果集群采用**免`Multus`轻量共享设备插件方案**，我们在前序[Network Operator实战](/ai/thousand-gpu-cluster/nfd-gpu-operator-and-network-operator-practice)中通过`nic-cluster-policy`部署的`rdmaSharedDevicePlugin`已经将`rail0 ~ rail7`注册为`rdma/rdma_shared_device_a`资源（容量`63`），**集群侧无需再装任何额外网络组件**！只需先执行一行命令确认资源在位，即可直接按所选玩法投递作业`Pod`：

```bash
# 确认节点已正常上报 8 张 GPU 与 rdma/rdma_shared_device_a 共享字符设备配额
kubectl get node gpu-node-01 -o jsonpath='{.status.allocatable}' | jq '{gpu: ."nvidia.com/gpu", rdma: ."rdma/rdma_shared_device_a"}'
```

- **玩法一生产清单（`hostNetwork: true`宿主机直通，通吃`IB / RoCEv2`单租整机八卡独占训练）**：

```yaml
# pod-rdma-shared-hostnet.yaml —— 轻量路线玩法一：hostNetwork: true + 共享设备插件
apiVersion: v1
kind: Pod
metadata:
  name: train-worker-hostnet
spec:
  hostNetwork: true
  # 必配项 1：开启 hostNetwork 后必须显式指定该策略，否则容器内无法解析集群 CoreDNS 域名
  dnsPolicy: ClusterFirstWithHostNet
  volumes:
    - name: dshm
      emptyDir:
        medium: Memory
        sizeLimit: 32Gi
  containers:
    - name: trainer
      image: harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04-nydus
      command: ["sleep", "infinity"]
      env:
        # 必配项 2：强制初始带外握手走宿主机管理口 bond0，八轨网卡专跑 RDMA Verbs
        - name: NCCL_SOCKET_IFNAME
          value: "bond0"
        - name: NCCL_IB_HCA
          value: "mlx5_0,mlx5_1,mlx5_2,mlx5_3,mlx5_4,mlx5_5,mlx5_6,mlx5_7"
        - name: NCCL_IB_DISABLE
          value: "0"
      volumeMounts:
        - name: dshm
          mountPath: /dev/shm
      resources:
        limits:
          nvidia.com/gpu: 8
          # 必配项 3：申请共享 RDMA 设备配额，自动挂载 /dev/infiniband/uverbs0~7 与 rdma_cm
          rdma/rdma_shared_device_a: 1
```

- **玩法二生产清单（`hostNetwork: false`独立网络仅挂设备，仅适用于纯原生`InfiniBand`标准`NCCL`任务）**：

```yaml
# pod-rdma-shared-podnet.yaml —— 轻量路线玩法二：hostNetwork: false + 共享设备插件（限原生 IB Verbs）
apiVersion: v1
kind: Pod
metadata:
  name: train-worker-podnet
spec:
  hostNetwork: false
  volumes:
    - name: dshm
      emptyDir:
        medium: Memory
        sizeLimit: 32Gi
  containers:
    - name: trainer
      image: harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04-nydus
      command: ["sleep", "infinity"]
      env:
        # 容器处于独立 NetNS，带外握手走 Cilium 分配的 eth0，数据面经 uverbs 直驱原生 IB LID
        - name: NCCL_SOCKET_IFNAME
          value: "eth0"
        - name: NCCL_IB_HCA
          value: "mlx5_0,mlx5_1,mlx5_2,mlx5_3,mlx5_4,mlx5_5,mlx5_6,mlx5_7"
        - name: NCCL_IB_DISABLE
          value: "0"
      volumeMounts:
        - name: dshm
          mountPath: /dev/shm
      resources:
        limits:
          nvidia.com/gpu: 8
          rdma/rdma_shared_device_a: 1
```

### 主力分支：部署Multus与八轨NV-IPAM地址池

面向需要坚守`hostNetwork: false`容器隔离、同时兼容`RoCEv2 / InfiniBand`、单卡切分混部与分离式推理的**企业级千卡主力集群**，我们通过升级全局唯一的`nic-cluster-policy`策略，一站式拉起`Multus CNI`（`Thick Daemon`形态）、标准辅助`CNI`插件集、`ipoib-cni`、无锁`NV-IPAM`以及按八轨独立计量的`rdma_rail_0 ~ rdma_rail_7`共享设备池：

```yaml
# nic-cluster-policy-multus.yaml —— 声明式部署 Multus、辅助 CNI、无锁 NV-IPAM 与八轨独立设备池
apiVersion: mellanox.com/v1alpha1
kind: NicClusterPolicy
metadata:
  name: nic-cluster-policy
spec:
  ofedDriver:
    deploy: false
  nvPeerDriver:
    deploy: false

  # 1. 部署 Multus 守护进程与全套辅助 CNI 二进制包（自动落盘至 /opt/cni/bin 与 /etc/cni/net.d）
  secondaryNetwork:
    multus:
      image: multus-cni
      repository: ghcr.io/k8snetworkplumbingwg
      version: v4.1.4
    cniPlugins:
      image: container-networking-plugins
      repository: nvcr.io/nvidia/mellanox
      version: network-operator-v26.4.0
    ipoib:
      image: ipoib-cni
      repository: nvcr.io/nvidia/mellanox
      version: network-operator-v26.4.0

  # 2. 部署预分块本机无锁 NV-IPAM 控制器与节点守护进程
  nvIpam:
    image: kubernetes-ipam
    repository: nvcr.io/nvidia/mellanox
    version: v0.3.6
    enableWebhook: false

  # 3. 按 rail0 ~ rail7 拆分为 8 个独立可调度资源池（兼顾整机八轨对齐与单卡单轨细粒度共享）
  rdmaSharedDevicePlugin:
    deploy: true
    image: k8s-rdma-shared-dev-plugin
    repository: nvcr.io/nvidia/mellanox
    version: network-operator-v26.4.0
    config: |
      {
        "periodicUpdateInterval": 300,
        "configList": [
          {"resourceName": "rdma_rail_0", "rdmaHcaMax": 63, "selectors": {"ifNames": ["rail0"]}},
          {"resourceName": "rdma_rail_1", "rdmaHcaMax": 63, "selectors": {"ifNames": ["rail1"]}},
          {"resourceName": "rdma_rail_2", "rdmaHcaMax": 63, "selectors": {"ifNames": ["rail2"]}},
          {"resourceName": "rdma_rail_3", "rdmaHcaMax": 63, "selectors": {"ifNames": ["rail3"]}},
          {"resourceName": "rdma_rail_4", "rdmaHcaMax": 63, "selectors": {"ifNames": ["rail4"]}},
          {"resourceName": "rdma_rail_5", "rdmaHcaMax": 63, "selectors": {"ifNames": ["rail5"]}},
          {"resourceName": "rdma_rail_6", "rdmaHcaMax": 63, "selectors": {"ifNames": ["rail6"]}},
          {"resourceName": "rdma_rail_7", "rdmaHcaMax": 63, "selectors": {"ifNames": ["rail7"]}}
        ]
      }
```

```bash
# 应用升级后的网络集群策略，等待 Multus 与 NV-IPAM DaemonSet 全部滚动就绪
kubectl apply -f nic-cluster-policy-multus.yaml
kubectl rollout status ds/kube-multus-ds -n nvidia-network-operator --timeout=180s
kubectl get nicclusterpolicy nic-cluster-policy
```

接着按照首节规划表，批量创建`rail0-pool ~ rail7-pool`共`8`个独立的`/20`充裕地址池（每轨`4,094`个地址，`perNodeBlockSize: 16`按节点预切块；**注意仅下发指向`10.201.0.0/16`算力总网段的明细路由，严禁将网关设为容器默认路由**）：

```bash
# 批量创建 rail0-pool 至 rail7-pool 八轨独立无锁 IPPool（提前确认交换机已配置对应网关 Secondary IP）
for r in {0..7}; do
  OCTET=$((r * 16))
  cat <<EOF | kubectl apply -f -
apiVersion: nv-ipam.nvidia.com/v1alpha1
kind: IPPool
metadata:
  name: rail${r}-pool
  namespace: nvidia-network-operator
spec:
  subnet: 10.201.${OCTET}.0/20
  perNodeBlockSize: 16
  gateway: 10.201.${OCTET}.1
  routes:
    - dst: 10.201.0.0/16
EOF
done
```

提交后立即在管理端与任一计算节点核验`CNI`委托顺序链及`NV-IPAM`节点预分块账本：

```bash
# 1. 核验 NV-IPAM 控制器已自动为各计算节点切好专属无锁 CIDR 地址块
kubectl get ippool rail0-pool -n nvidia-network-operator \
  -o jsonpath='{.status.allocations[0:3]}' | jq .

# 2. 登录任一计算节点核查 00-multus.conf 稳居首位委托 05-cilium.conflist，且辅助插件齐全
ssh gpu-node-01 "ls -1 /etc/cni/net.d/ && ls -1 /opt/cni/bin/ | grep -E 'multus|cilium|macvlan|ipoib|host-device|sriov|nv-ipam'"
```

### 下发RoCEv2与InfiniBand八轨辅助网络定义

地址池就位后，根据机房物理算力网是**`RoCEv2`无损以太网**还是**原生`InfiniBand`网络**，二选一批量下发八轨网络自定义资源（`Network Operator`会自动将其渲染为`default`命名空间下的标准`NetworkAttachmentDefinition`）：

- **场景 A：`RoCEv2`无损以太网集群——批量创建`MacvlanNetwork`**（对齐算力网`MTU 4200`）：

```bash
# 【RoCEv2 集群执行】批量创建桥接宿主机 rail0 ~ rail7 的八轨 MacvlanNetwork
for r in {0..7}; do
  cat <<EOF | kubectl apply -f -
apiVersion: mellanox.com/v1alpha1
kind: MacvlanNetwork
metadata:
  name: roce-rail${r}-net
spec:
  networkNamespace: "default"
  master: "rail${r}"
  mode: "bridge"
  mtu: 4200
  ipam: |
    {
      "type": "nv-ipam",
      "poolName": "rail${r}-pool"
    }
EOF
done

# 核验自动生成的 8 个 NetworkAttachmentDefinition 对象
kubectl get net-attach-def -n default
```

- **场景 B：原生`InfiniBand`集群——批量创建`IPoIBNetwork`**（对接下方`NVIDIA Quantum-2 QM9700`交换矩阵，自动派生毫秒级带外握手子接口）：

![原生InfiniBand交换矩阵核心硬件NVIDIA Quantum-2 QM9700 64口400Gb/s NDR交换机正视图：由集中式子网管理器统一管控全网端口LID寻址与PKey硬件分区隔离](<../../300-三、规模扩展：千卡高速网络、并行存储与物理交付/100- 3.1 RDMA通信原理与千卡无损组网/assets/RDMA通信原理与千卡无损网络架构：Verbs双通道、路线选型、同轨组网与拥塞治理/image-6.webp>)

```bash
# 【原生 InfiniBand 集群执行】批量创建绑定宿主机 rail0 ~ rail7 的八轨 IPoIBNetwork
for r in {0..7}; do
  cat <<EOF | kubectl apply -f -
apiVersion: mellanox.com/v1alpha1
kind: IPoIBNetwork
metadata:
  name: ib-rail${r}-net
spec:
  networkNamespace: "default"
  master: "rail${r}"
  ipam: |
    {
      "type": "nv-ipam",
      "poolName": "rail${r}-pool"
    }
EOF
done

kubectl get net-attach-def -n default
```

### 进阶切换：开启SR-IOV多租硬隔离或Host-Device整卡独占

如果集群中划分了专门的**多租户强隔离节点池（`SR-IOV`）**或**八轨整卡移入预训练池（`Host-Device`）**，只需在对应节点池上按以下步骤切换后端配置即可：

1. **开启`SR-IOV`硬件`VF`独占（多租户节点池执行）**：先在宿主机开启网卡固件`SR-IOV`并冷重启服务器，随后在无活跃容器时将内核`RDMA`命名空间切为`exclusive`独占模式，并通过`SriovNetwork`注入独立硬件`VF`与租户`VLAN`：

```bash
# 在多租户宿主机开启单卡 8 个硬件 VF（冷重启生效），并将内核 RDMA 命名空间切为独占隔离模式
sudo mlxconfig -d /dev/mst/mt4129_pciconf0 -y set SRIOV_EN=1 NUM_OF_VFS=8
# 冷重启节点后执行：
echo 8 | sudo tee /sys/class/net/rail0/device/sriov_numvfs
sudo rdma system set netns exclusive
sudo rdma system show
```

```yaml
# sriov-rail0-net.yaml —— 配合 NicClusterPolicy 中启用 sriovDevicePlugin (isRdma: true) 下发租户隔离网络
apiVersion: mellanox.com/v1alpha1
kind: SriovNetwork
metadata:
  name: sriov-rail0-tenant-a
  namespace: nvidia-network-operator
spec:
  networkNamespace: "tenant-a"
  resourceName: "sriov_rail_0"
  vlan: 104
  mtu: 4200
  ipam: |
    {
      "type": "nv-ipam",
      "poolName": "rail0-pool"
    }
```

2. **开启`Host-Device`物理整卡移入（整机八卡独占池可选）**：无需修改网卡固件，直接声明标准`NetworkAttachmentDefinition`调用`host-device`插件将`rail0`整卡移入`Pod`（销毁`Pod`时自动归还宿主机）：

```yaml
# hostdev-rail0-nad.yaml —— 零虚拟化开销将物理网卡 rail0 整体移入训练 Pod 独立命名空间
apiVersion: k8s.cni.cncf.io/v1
kind: NetworkAttachmentDefinition
metadata:
  name: hostdev-rail0-net
  namespace: default
spec:
  config: |
    {
      "cniVersion": "0.3.1",
      "name": "hostdev-rail0-net",
      "type": "host-device",
      "device": "rail0",
      "ipam": {
        "type": "nv-ipam",
        "poolName": "rail0-pool"
      }
    }
```

## 跨节点八轨Pod部署、四步验收与排障手册

完成主力`Multus + NV-IPAM + Macvlan/IPoIB`配置后，切忌直接把业务大模型扔上去盲跑。下面我们在两台不同物理节点（`gpu-node-01`与`gpu-node-02`）上拉起一对挂载**`eth0`控制网、`net1 ~ net8`八轨算力网、`8`张`GPU`与`32Gi /dev/shm`**的标准验证`Pod`，执行严密的端到端线速验收。

### 部署跨机双节点八卡八轨测试Pod

在编写测试与生产训练`Pod`清单时，容器内的`NCCL`通信环境变量必须严格按以下规范注入，防止发生静默回退或误入有损队列：

| 环境变量名称 | 推荐设定值 | 配置目的与避坑红线 |
| :--- | :--- | :--- |
| `NCCL_IB_DISABLE` | `"0"` | 强制启用`RDMA`；若环境异常直接暴露问题，拒绝静默凑合 |
| `NCCL_SOCKET_IFNAME` | `"eth0"` | 强制初始带外引导握手仅走主网卡`eth0`（`hostNetwork`模式填`bond0`） |
| `NCCL_IB_HCA` | `"mlx5_0,...,mlx5_7"` | 显式指定参与跨机通信的`8`张算力`HCA`硬件实例名 |
| `NCCL_CROSS_NIC` | `"0"` | 八轨同轨胖树拓扑下锁定同轨一对一直通，禁止跨轨乱连 |
| `NCCL_NET_GDR_LEVEL` | `"PIX"` | 同处单颗`PCIe Switch`下的`GPU`与网卡强制开启`GPUDirect RDMA` |
| `NCCL_IB_TC` / `NCCL_IB_SL` | `"106"` / `"3"` | **仅`RoCEv2`集群必填**：打上`DSCP 26 + ECN`标记落入交换机`Priority 3`无损队列 |
| `NCCL_IB_GID_INDEX` | **共享模式严禁填写** | `Macvlan`共享下`GID`索引动态递增，不填方可由`NCCL`按`NetNS`自动匹配 |

保存以下清单分别在`gpu-node-01`（`rdma-bench-node0`）与`gpu-node-02`（`rdma-bench-node1`）各创建一个验证`Pod`（原生`InfiniBand`集群只需将注解中的`roce-rail*-net`替换为`ib-rail*-net`并删去`NCCL_IB_TC / SL`两项）：

```yaml
# pod-8rail-rdma-check.yaml —— 在 gpu-node-01 与 gpu-node-02 各部署一个 8GPU + 8Rail 验证 Pod
apiVersion: v1
kind: Pod
metadata:
  name: rdma-bench-node0
  namespace: default
  annotations:
    k8s.v1.cni.cncf.io/networks: |
      [
        {"name": "roce-rail0-net", "interface": "net1"},
        {"name": "roce-rail1-net", "interface": "net2"},
        {"name": "roce-rail2-net", "interface": "net3"},
        {"name": "roce-rail3-net", "interface": "net4"},
        {"name": "roce-rail4-net", "interface": "net5"},
        {"name": "roce-rail5-net", "interface": "net6"},
        {"name": "roce-rail6-net", "interface": "net7"},
        {"name": "roce-rail7-net", "interface": "net8"}
      ]
spec:
  nodeSelector:
    kubernetes.io/hostname: "gpu-node-01"
  volumes:
    - name: dshm
      emptyDir:
        medium: Memory
        sizeLimit: 32Gi
  containers:
    - name: nccl-rdma
      image: harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04-nydus
      command: ["sleep", "infinity"]
      env:
        - name: NCCL_DEBUG
          value: "INFO"
        - name: NCCL_IB_DISABLE
          value: "0"
        - name: NCCL_SOCKET_IFNAME
          value: "eth0"
        - name: NCCL_IB_HCA
          value: "mlx5_0,mlx5_1,mlx5_2,mlx5_3,mlx5_4,mlx5_5,mlx5_6,mlx5_7"
        - name: NCCL_CROSS_NIC
          value: "0"
        - name: NCCL_NET_GDR_LEVEL
          value: "PIX"
        - name: NCCL_IB_TC
          value: "106"
        - name: NCCL_IB_SL
          value: "3"
      volumeMounts:
        - name: dshm
          mountPath: /dev/shm
      resources:
        requests:
          nvidia.com/gpu: 8
          rdma/rdma_rail_0: 1
          rdma/rdma_rail_1: 1
          rdma/rdma_rail_2: 1
          rdma/rdma_rail_3: 1
          rdma/rdma_rail_4: 1
          rdma/rdma_rail_5: 1
          rdma/rdma_rail_6: 1
          rdma/rdma_rail_7: 1
        limits:
          nvidia.com/gpu: 8
          rdma/rdma_rail_0: 1
          rdma/rdma_rail_1: 1
          rdma/rdma_rail_2: 1
          rdma/rdma_rail_3: 1
          rdma/rdma_rail_4: 1
          rdma/rdma_rail_5: 1
          rdma/rdma_rail_6: 1
          rdma/rdma_rail_7: 1
```

```bash
# 提交 node0 与替换节点名后的 node1 验证清单，确认 10 秒内双双进入 Running 状态
kubectl apply -f pod-8rail-rdma-check.yaml
sed 's/rdma-bench-node0/rdma-bench-node1/g; s/gpu-node-01/gpu-node-02/g' pod-8rail-rdma-check.yaml | kubectl apply -f -
kubectl get pods -o wide | grep rdma-bench
```

### 自底向上四步防退化线速验收SOP

双节点`Pod`进入`Running`后，依次执行以下四步标准化命令逐层验明正身：

```bash
# 【第 1 步】核验容器内 RDMA 字符设备挂载、锁页内存 unlimited 配额与 32Gi 共享内存
kubectl exec rdma-bench-node0 -- bash -c "ls /dev/infiniband/ && ulimit -l && df -h /dev/shm"
# 达标判据：列出 rdma_cm 与 uverbs0~uverbs7，ulimit -l 输出 unlimited，/dev/shm 容量为 32G

# 【第 2 步】核验 eth0 与 net1~net8 双平面地址路由隔离及网卡硬件 PORT_ACTIVE 状态
kubectl exec rdma-bench-node0 -- bash -c "ip -br -4 addr show && ip route && ibv_devinfo -d mlx5_0 | grep -E 'state|active_mtu'"
# 达标判据：仅 eth0 持有 default 路由，net1~net8 分获 10.201.<r*16>.x 地址，state 为 PORT_ACTIVE (4) 且 active_mtu 为 4096 (5)

# 【第 3 步】跨节点 Pod 间执行带 GPUDirect RDMA 显存直通（--use_cuda=0）的单轨 Verbs 线速压测
POD0_RAIL0_IP=$(kubectl exec rdma-bench-node0 -- ip -4 -o addr show dev net1 | awk '{print $4}' | cut -d/ -f1)
kubectl exec rdma-bench-node0 -- bash -c "ib_write_bw -d mlx5_0 -R -q 4 --tclass=106 --use_cuda=0 --use_cuda_dmabuf -D 5 --report_gbits -F > /tmp/bw.log 2>&1 &"
sleep 2
kubectl exec rdma-bench-node1 -- ib_write_bw -d mlx5_0 -R -q 4 --tclass=106 --use_cuda=0 --use_cuda_dmabuf -D 5 --report_gbits -F "${POD0_RAIL0_IP}"
# 达标判据：400Gb/s 网卡实测 BW average 稳定在 380 ~ 394 Gb/sec，证明跨容器 GPU 显存零拷贝直通跑满物理极限！
```

最后执行**第`4`步全轨集合通信验收**：跨两个`Pod`共`16`张`GPU`运行`nccl-tests`（如通过`torchrun`或`mpirun`启动`all_reduce_perf -b 8M -e 8G -f 2 -g 8`），重点检查`NCCL_DEBUG=INFO`输出的建连日志——**只有同时看到`NET/IB`八轨全亮与`GDRDMA`（或`DMA-BUF`）显存直通标志、总算法带宽（`algbw`）/总线带宽（`busbw`）逼近八轨理论线速，且全文不出现任何`NET/Socket`回退字样**，才算真正通过生产准入验收：

```text
NCCL INFO NET/IB : Using [0]mlx5_0:1/RoCE [1]mlx5_1:1/RoCE ... [7]mlx5_7:1/RoCE; OOB eth0:10.244.1.15<0>
NCCL INFO Channel 00/16 : 0[0] -> 8[0] [receive] via NET/IB/0/GDRDMA
NCCL INFO Channel 00/16 : 0[0] -> 8[0] [send] via NET/IB/0/GDRDMA
```

### 线上高频故障现象与秒级排障速查表

若在安装部署或四步验收过程中遇到报错或掉速，可直接对照下表秒级定位处置：

| 故障现象与关键报错日志 | 底层根因定位 | 针对性修复指令与动作 |
| :--- | :--- | :--- |
| 多网卡`Pod`重启后丢失`net1~net8`，仅剩`eth0` | `Cilium`保持了默认`cni.exclusive: true`，覆盖了`00-multus.conf` | 修改`cilium-values.yaml`设`cni.exclusive: false`升级，并重启`kube-multus-ds` |
| 大规模建`Pod`卡`ContainerCreating`报`IPPool Exhausted` | 单轨地址池掩码过小（如`/24`），节点预分块耗尽 | 扩建`/20`大子网`IPPool`，合理评估`perNodeBlockSize`水位 |
| `ibv_devinfo`报`No IB devices found` | `Pod`漏写`rdma/*`资源请求未挂`uverbs`，或镜像缺`libmlx5` | 核对`resources.limits`与`ls /dev/infiniband`；镜像补装`ibverbs-providers` |
| 启动即崩报`ibv_reg_mr failed: Cannot allocate memory` | 非`root`容器锁页受限，`containerd`漏配无限制`cri-base.json` | 确认`/etc/containerd/config.toml`中`runc`与`nvidia`均已挂载`cri-base.json`并重启 |
| 训练慢十倍，日志含`NET/Socket : Using [0]eth0` | 漏贴`Multus`注解，或`Macvlan`共享下错误写死了`GID_INDEX=3` | 检查`ip addr`确认`net1~8`在位，删除硬编码`NCCL_IB_GID_INDEX`环境变量 |
| 小包通但大包卡死报`transport retry counter exceeded` | 容器漏配`NCCL_IB_TC=106`误入有损队列丢包，或`MTU`大于交换机 | 补齐`NCCL_IB_TC / SL`无损标记，统一端网`MTU 4200`并核验`arp_ignore=2` |
| 日志有`NET/IB`但无`GDRDMA`且跨机带宽腰斩 | 宿主机漏挂`nvidia_peermem`、未关`PCIe ACS`或网卡与`GPU`跨`NUMA` | 核验`lsmod \| grep nvidia_peermem`、关闭主板`ACS`，严格按同轨顺序一对一绑卡 |

:::info 延伸阅读
若需进一步查阅跨协议内核源码级排障案例，可参考站内专题长文[云原生集群下Pod间RDMA通信实现指南](/ai/cloud-native-k8s-pod-rdma-ib-roce-guide)。
:::

## 总结

将多平面容器网络与`Pod`间`RDMA`零损耗通信稳稳落到千卡生产集群，关键在于严守施工顺序与验收红线：

1. **先平地基再盖楼**：上线任何网络插件前，务必先在全部`Ubuntu 26.04 LTS`节点核验`nvidia_peermem`与`PCIe ACS`关闭状态，并通过`containerd 2.x`的`cri-base.json`一次性全局放开`RLIMIT_MEMLOCK`无限制锁页配额，从根源消灭非`root`容器`ENOMEM`崩溃。
2. **锁死主网并留好演进接口**：部署`Cilium`主`CNI`时同时卡死`devices: "bond0"`与`cni.exclusive: false`两条红线，既防止误抢算力网卡，又确保`Multus`顶层配置永不被覆盖。
3. **按需落地编排并严把四步验收关**：单租整机池可直接复用共享设备插件极简上线；训推一体主力集群则通过`NicClusterPolicy`拉起`Multus + 八轨 /20 NV-IPAM + Macvlan/IPoIB`（多租池平滑切换`SR-IOV`），并在投产前严格走完`uverbs/ulimit → 双平面路由 → ib_write_bw显存直通 → nccl-tests GDRDMA`四步验收，确保每一张`400G/800G`网卡都真正跑出零损耗物理线速。

## 参考资料

- [Cilium Official Helm Chart Configuration & CNI Chaining Reference](https://docs.cilium.io/en/stable/installation/cni-chaining-generic-veth/)
- [NVIDIA Network Operator Official Deployment Guide: NicClusterPolicy, NV-IPAM & Macvlan/IPoIB/SR-IOV](https://docs.nvidia.com/networking/display/kubernetes)
- [Mellanox / NVIDIA k8s-rdma-shared-dev-plugin Configuration Reference](https://github.com/Mellanox/k8s-rdma-shared-dev-plugin)
- [containerd 2.0 CRI Runtime Configuration & Base OCI Spec Guide](https://github.com/containerd/containerd/blob/main/docs/cri/config.md)
- [NVIDIA NCCL Environment Variables Official Reference](https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/env.html)
