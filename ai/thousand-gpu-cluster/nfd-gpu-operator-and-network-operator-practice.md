---
title: "19 | 智算节点特征发现与自运维：NFD与GPU/Network Operator协同落地"
url: "https://johng.cn/ai/thousand-gpu-cluster/nfd-gpu-operator-and-network-operator-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/nfd-gpu-operator-and-network-operator-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.1 云原生集群底座与超大镜像加速"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-02"
updated: "2026-12-15"
description: "千卡集群横跨上千张GPU与RDMA网卡，靠人工打标与零散脚本维护极易配置漂移并引发多内核驱动冲突。详解NFD与GFD硬件发现机理，对比全容器化与混合托管架构，基于Ubuntu 26.04落地双Operator声明式自运维。"
keywords: ["千卡集群实战", "Node Feature Discovery", "NFD与GFD", "NodeFeatureRule", "NVIDIA GPU Operator", "ClusterPolicy", "NVIDIA Network Operator", "NicClusterPolicy", "CDI容器设备接口", "Device Plugin", "rdmaSharedDevicePlugin", "BlueField-3 DPU", "DCGM Exporter", "Ubuntu 26.04 LTS", "Helm部署实战", "异构算力纳管"]
---

# 19 | 智算节点特征发现与自运维：NFD与GPU/Network Operator协同落地

## 异构硬件声明式自运维诉求

![原生Kubernetes异构硬件失明痛点、人肉打标三大失控陷阱与NFD加GPU及Network Operator三组件协同声明式自运维闭环](https://johng.cn/assets/images/image-eb41420fd5c818a391314c2ad5b8664a.webp)

在前面的文章中完成千卡`Kubernetes`集群搭建与控制面调优后，输入`kubectl get nodes`已经能看到`128`台计算节点全部处于`Ready`状态。但如果你此时执行`kubectl describe node`查看节点的可用资源账本（`Allocatable`），会发现上面只有干巴巴的`cpu`、`memory`和`pods`——**原生的`Kubernetes`对机箱里价值数亿元的`1,024`张`GPU`、`NVSwitch`以及`1,024`张`400G RDMA`网卡完全“视而不见”**。

在早期只有几台异构机器的集群里，运维人员往往采用“手工部署单个`nvidia-device-plugin` YAML + 手敲`kubectl label node`打型号标签”的土办法。一旦进入百机千卡生产环境，这种零散维护模式会迅速失控：

- **异构资源画像极易漏标错标**：正如前面文章所述，集群内既有八卡`SXM`训练机、多卡`PCIe`推理机，又有纯`CPU`数据清洗节点。靠人工维护节点标签，新扩容或返修换卡后极易漏改，导致需要`80GB+`显存的大模型被错误调度到`48GB`推理卡上当场`OOM`；
- **组件依赖缺少闭环门禁校验**：单独起一个`Device Plugin`默认假设底层驱动、`CDI`清单与`nvidia-peermem`模块早已完好无损；倘若某台节点重启后内核模块未能加载，独立插件缺少前置体检状态机，极易将故障机器误报入池；
- **算力与高速网各自为政**：千卡分布式任务不仅要申请`GPU`，还必须成对申请`RDMA`网卡设备配额与`DCGM`健康监控，亟需一套声明式的自定义资源控制器（`Operator`）统一收口全栈组件生命周期。

为此，云原生智算底座普遍构建**“`NFD / GFD`自动硬件发现 + `NVIDIA GPU Operator` + `NVIDIA Network Operator`”**三组件协同体系，将上千张加速卡与高速网卡统一纳入声明式自运维轨道。

## NFD与GFD硬件特征发现

![NFD免驱动PCI总线扫描联动双Operator定向驻留与GFD调用NVML输出精细GPU画像的三级硬件特征发现机制](https://johng.cn/assets/images/image-3-51a261d7579c6cb2c60513ba2c3084bd.webp)

要让两个`Operator`精准知道“哪台机器插了`GPU`、哪台机器插了`RDMA`网卡、哪台机器只是纯`CPU`节点”，首先需要给集群装上一台全天候自动扫描硬件底牌的雷达——**节点特性发现（`Node Feature Discovery, NFD`）**与**`GPU`特性发现（`GPU Feature Discovery, GFD`）**。

`NFD`由运行在每个节点上的`NFD-Worker`守护进程与中心`NFD-Master`协同工作。节点一入群，`NFD-Worker`无需依赖任何显卡或网卡专有驱动，直接读取`Linux /sys/bus/pci/devices`硬件总线寄存器即可完成底层硬件识别：

- **识别`NVIDIA GPU`**：匹配`PCI`厂商代码**`0x10de`**，自动为节点打上`feature.node.kubernetes.io/pci-10de.present=true`；
- **识别`NVIDIA Mellanox`高速网卡与`DPU`**：匹配`PCI`厂商代码**`0x15b3`**（涵盖`ConnectX-6 / 7 / 8`智能网卡与新一代`BlueField-3 DPU`），自动打上`feature.node.kubernetes.io/pci-15b3.present=true`，并进一步探测内核`ib_uverbs`模块与`SR-IOV`硬件能力。

![节点特性发现组件通过PCI厂商ID 0x15b3自动识别的NVIDIA BlueField-3 DPU硬件实物：板载双口400Gb/s高速光口笼、独立带外RJ45管理口与多核ARM卸载散热模组](https://johng.cn/assets/images/image-1-3c1e7e96098189f6feee3dd109f66892.webp)

在`NFD`锁死“有没有插硬件”之后，由`GPU Operator`拉起的**`GFD`**则进一步调用底层`NVML`管理库，把显卡内部细粒度规格翻译为调度器可直接筛选的`nvidia.com/*`标准标签：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 460, "nodeSpacing": 18, "rankSpacing": 28, "padding": 14}}}%%
flowchart LR
    HW["节点物理硬件与内核<br/>PCI 0x10de · PCI 0x15b3<br/>CPU 指令集 · 内核模块"] ==>|"免驱动总线扫描"| NFD["NFD 基础硬件标签<br/>pci-10de / pci-15b3.present<br/>memory-numa · rdma.available"]
    NFD ==>|"触发双 Operator 驻留"| OP["GPU & Network Operator<br/>按标签精准下发守护组件"]
    OP ==>|"调用 NVML 深度探测"| GFD["GFD 精细算力画像<br/>gpu.product · gpu.memory<br/>cuda.driver-version · mig"]
```

两层发现组件生成的高频生产调度标签分工如下：

| 组件 | 核心自动标签示例 | 标签含义与上层调度用途 |
| :---: | :--- | :--- |
| **`NFD`** | `feature.node.kubernetes.io/pci-10de.present=true` | 存在`NVIDIA GPU`物理设备，`GPU Operator`据此决定是否下发组件 |
| **`NFD`** | `feature.node.kubernetes.io/pci-15b3.present=true` | 存在`ConnectX / BlueField`高速网络硬件，`Network Operator`纳管依据 |
| **`NFD`** | `feature.node.kubernetes.io/cpu-cpuid.AMXBF16=true` | 识别支持矩阵加速指令集的`CPU`节点，供高性能分词与向量预处理定向亲和 |
| **`GFD`** | `nvidia.com/gpu.product=NVIDIA-H100-80GB-HBM3` | 精确标注加速卡具体型号，区分八卡`SXM`训练池与`L40S PCIe`轻量推理池 |
| **`GFD`** | `nvidia.com/gpu.memory=81559` / `gpu.count=8` | 标注单卡物理显存（`MiB`）与整机卡数，防止大参数模型错配至小显存节点 |

:::info 延伸阅读
若需查阅`NFD`完整的`CPU`、内核、`NUMA`标签字典与`GFD`全量属性说明，可参考站内基础文档[NFD与GFD技术详解](https://johng.cn/ai/nfd-gfd)。
:::

## 双Operator托管架构选型

![全容器化驱动托管与Ubuntu 26.04宿主机预装驱动加双Operator上层托管的四层协同架构及五维选型评估对比](https://johng.cn/assets/images/image-2-6130233278ce269a4cfde1e3ea21b094.webp)

有了`NFD`精准指路，`NVIDIA GPU Operator`（核心自定义资源为`ClusterPolicy`）与`NVIDIA Network Operator`（核心自定义资源为`NicClusterPolicy`）便会按严格的状态机顺序接管节点软件栈：每部署完一层组件都先跑一次验证探针（`Validator`），只有体检全绿才放行下一层直至节点就绪：

![GPU Operator基于状态机与验证探针按序编排容器工具包、驱动程序、设备插件与DCGM监控直至节点就绪的完整生命周期流程](https://johng.cn/assets/images/image-1-1114b3fac01948c6416ed9256102007b.webp)

但在落地方案选型时，架构师必须在以下**两种截然不同的驱动托管架构**之间做出抉择：

![GPU软件栈两种托管架构对比：左侧由GPU Operator以特权容器全自动托管驱动与上层插件，右侧在Linux宿主机预装锁定驱动并由Operator接管上层设备插件、特征发现与监控组件](https://johng.cn/assets/images/image-2-b58e61d7f2960d96a6aade99ae8c1312.webp)

### 架构一：全容器化驱动托管架构（Full Containerized Driver）

保持`driver.enabled=true`与`ofedDriver.deploy=true`，宿主机只装纯净的`Linux`内核，显卡驱动与`DOCA-OFED`网卡驱动全部封装在特权容器（`Driver Container`）中，每次节点开机拉起容器动态编译并挂载内核模块。

- **架构特点**：宿主机零预装依赖，改一行`Helm`版本号就能在集群内滚动升级驱动；但缺点同样致命——每次节点冷重启都必须强依赖控制面与镜像仓库在线，且当`nvidia-open`、`DOCA-OFED`、`nvidia-peermem`、`nvidia-fs (GDS)`与`Fabric Manager`五个强耦合内核模块分装在不同容器里争抢加载顺序时，极易引发符号表失配或`GPUDirect RDMA`静默失效。
- **适用场景**：**公有云弹性伸缩`GPU`节点池（如`AWS EKS / GKE`）**，或无跨机`RDMA`无损网耦合的中小规模纯单机推理集群。

### 架构二：裸机驱动预装 + Operator上层托管混合架构

延续我们在[裸机极简驱动基线](https://johng.cn/ai/thousand-gpu-cluster/gpu-baremetal-baseline-and-container-cdi-practice)与[RDMA软件配置实战](https://johng.cn/ai/thousand-gpu-cluster/rdma-software-configuration-qos-and-subnet-ops-practice)中打下的坚实底座：在`Ubuntu 26.04 LTS`宿主机层预先锁死`nvidia-open`、`Fabric Manager`、`DOCA-OFED`、`nvidia-peermem`与`NVIDIA Container Toolkit`并完成满载烤机；随后在双`Operator`中显式关闭驱动容器（`driver.enabled=false`、`ofedDriver.deploy=false`），专注声明式托管上层`Validator`门禁、`CDI`设备插件、`GFD`、`DCGM Exporter`与`RDMA`设备插件。

- **架构特点**：**兼顾裸机内核栈的稳定可控与云原生上层插件的声明式自愈**——节点开机秒级就绪（哪怕`K8s`控制面维护也不影响底层驱动与烤机排障），五个内核模块在装机期已完成静态编译对齐，同时`Operator`的`Validator`守护容器仍会持续巡检宿主机预装驱动健康度；相应代价是前期需建设标准化系统镜像或`Ansible`分批变更流水线，驱动版本批量升级不如全容器化方案一键滚动省事。
- **适用场景**：**配备`NVSwitch`与`400G/800G RDMA`参数网、对多内核模块耦合稳定性与离线烤机有强要求的企业自建裸金属训推集群**。

| 评估维度 | 全容器化驱动托管架构 | 裸机预装驱动 + `Operator`上层托管（混合架构） |
| :---: | :--- | :--- |
| **多内核模块协同度** | 较脆弱（容器启停顺序易打断`peermem / GDS`挂载） | 较高（装机期已完成`GPU + OFED + GDS`联调锁死） |
| **冷启动速度与独立性** | 慢（重启需重拉数`GB`驱动镜像并现场编译） | 快（随`OS`秒级就绪，支持脱离`K8s`独立烤机） |
| **驱动批量升级成本** | 低（改`Helm`版本即可一键滚动升级） | 中（需配套`PXE`镜像或`Ansible`分批灰度升级） |
| **上层插件与监控自愈** | 全自动声明式调谐 | 全自动声明式调谐（保留完整`Validator`门禁） |
| **典型适用场景** | 公有云弹性`GPU`实例、无复杂`RDMA`耦合的轻量推理池 | 自建大规模裸金属分布式训练与分离式推理集群 |

延续前文裸机驱动与`DOCA-OFED`基线，**本专栏下文部署实战与后续平台章节统一采用架构二（裸机预装驱动 + `Operator`上层托管混合架构）展开落地**；若集群运行在公有云弹性节点池且无复杂跨机`RDMA`多内核模块耦合，则可直接选用架构一以简化节点镜像维护。

## GPU Operator部署实战

![GPU Operator混合托管模式四大核心配置要点与基于NodeFeatureRule软硬件四重条件拦截异常GPUDirect RDMA节点的门禁机制](https://johng.cn/assets/images/image-4-5cdc232c0776e8b8e1e2ea502316e88e.webp)

下面我们在已完成控制面搭建的`Ubuntu 26.04 LTS`集群上，实操部署这套生产级混合托管方案。首先在运维管理端安装`Helm v3`并添加`NVIDIA`官方仓库：

```bash
# 1. 在 Ubuntu 26.04 管理节点安装 Helm 3 并注册 NVIDIA 云原生官方 Chart 源
curl https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
helm repo add nvidia https://helm.ngc.nvidia.com/nvidia
helm repo update
```

### 编写混合模式生产配置并拉起ClusterPolicy

部署`GPU Operator`时重点把握四项生产细节：
1. 显式设置`driver.enabled=false`与`toolkit.enabled=false`，直接复用宿主机锁定的`R595 nvidia-open`驱动与已配置的`containerd CDI`环境；
2. 显式开启`cdi.enabled=true`与`cdi.default=true`，让设备插件通过现代声明式`CDI`接口替代旧版`OCI Hook`完成物理分卡注入；
3. **全局只保留单一`NFD`实例**——在此处保持默认的`nfd.enabled=true`统一安装`NFD`，稍后安装`Network Operator`时则务必设`nfd.enabled=false`共享这套`NFD`，严防两套`NFD`互相覆盖抢锁；
4. 开启`dcgmExporter.enabled=true`，预先为每个节点暴露`:9400/metrics`芯片级遥测端点。

创建`gpu-operator-values.yaml`并执行声明式安装：

```yaml
# gpu-operator-values.yaml —— 千卡裸机预装驱动混合托管生产配置
nfd:
  enabled: true

operator:
  defaultRuntime: containerd

driver:
  enabled: false

toolkit:
  enabled: false

cdi:
  enabled: true
  default: true

devicePlugin:
  enabled: true
  config:
    name: ""

gfd:
  enabled: true

dcgmExporter:
  enabled: true

migManager:
  enabled: true
  config:
    default: "all-disabled"

validator:
  plugin:
    env:
      - name: WITH_WORKLOAD
        value: "true"
```

```bash
# 部署 GPU Operator（创建独立命名空间并赋予特权 Pod 安全标准标签）
kubectl create namespace gpu-operator --dry-run=client -o yaml | kubectl apply -f -
kubectl label --overwrite ns gpu-operator pod-security.kubernetes.io/enforce=privileged

helm upgrade --install gpu-operator nvidia/gpu-operator \
  -n gpu-operator \
  --version v26.3.0 \
  -f gpu-operator-values.yaml \
  --wait

# 核验 ClusterPolicy 总状态达 State: ready，且各节点 Validator 探针全部校验通过
kubectl get clusterpolicy
kubectl get pods -n gpu-operator -o wide | head -n 15
```

### 自定义NodeFeatureRule门禁拦截“瘸腿”直通节点

默认`NFD`只单独看某项硬件在不在，但在千卡`GPUDirect RDMA`场景下，最怕某台机器虽然插着显卡和网卡，却因漏挂`nvidia_peermem`或`ib_uverbs`模块而沦为性能跌落十倍的“瘸腿机”。我们可以借助`NFD`强大的`NodeFeatureRule`自定义规则，要求**同时满足`GPU + RDMA`双硬件在位且双核心模块已加载**时，才自动签发`ai.infra/gpudirect-rdma.ready=true`准入标签：

```yaml
# ai-gdr-feature-rule.yaml —— 自动化核验 GPUDirect RDMA 软硬件双就绪的自定义门禁规则
apiVersion: nfd.k8s-sigs.io/v1alpha1
kind: NodeFeatureRule
metadata:
  name: ai-gpudirect-rdma-ready-rule
spec:
  rules:
    - name: "gpudirect-rdma-ready"
      labels:
        "ai.infra/gpudirect-rdma.ready": "true"
      matchFeatures:
        - feature: pci.device
          matchExpressions:
            vendor: {op: In, value: ["10de"]}
        - feature: pci.device
          matchExpressions:
            vendor: {op: In, value: ["15b3"]}
        - feature: kernel.loadedmodule
          matchExpressions:
            nvidia_peermem: {op: Exists}
            ib_uverbs: {op: Exists}
```

执行`kubectl apply -f ai-gdr-feature-rule.yaml`后，`10`秒内所有合规八卡节点都会自动挂上`ai.infra/gpudirect-rdma.ready=true`，任何驱动异常节点则会被调度器自动绕开。

## Network Operator部署实战

![NVIDIA Network Operator共享单一NFD实例、固定单例nic-cluster-policy命名红线及八轨RDMA算力网卡池化注册流程](https://johng.cn/assets/images/image-5-150e0022bdaf72eaf8707d3df1613632.webp)

紧接着部署**`NVIDIA Network Operator`**，将计算节点后窗那`8`张已固名为`rail0 ~ rail7`的`400G RDMA`智能网卡作为可计量的扩展资源注册进`Kubernetes`节点账本。

:::warning NicClusterPolicy命名强制红线
`NVIDIA Network Operator`源码内置了严格的单例校验：**集群内生效的`NicClusterPolicy`对象名称必须一字不差地命名为`nic-cluster-policy`**！若自行改成其他名字，控制器将直接忽略不予调谐。
:::

首先通过`Helm`安装`Network Operator`控制器本体（务必指定`nfd.enabled=false`复用前面装好的`NFD`）：

```bash
# 1. 创建 nvidia-network-operator 命名空间并部署控制器（复用已有 NFD 实例）
kubectl create namespace nvidia-network-operator --dry-run=client -o yaml | kubectl apply -f -
kubectl label --overwrite ns nvidia-network-operator pod-security.kubernetes.io/enforce=privileged

helm upgrade --install network-operator nvidia/network-operator \
  -n nvidia-network-operator \
  --version v26.4.0 \
  --set nfd.enabled=false \
  --set deployCR=false \
  --wait
```

随后提交`nic-cluster-policy.yaml`：同样设置`ofedDriver.deploy: false`与`nvPeerDriver.deploy: false`复用`Ubuntu 26.04`宿主机预装的`DOCA-OFED`栈，开启`rdmaSharedDevicePlugin`扫描本机`rail0 ~ rail7`八轨参数网卡并向`Kubelet`注册`rdma/rdma_shared_device_a`硬件资源配额：

```yaml
# nic-cluster-policy.yaml —— 复用宿主机 DOCA-OFED 并声明式暴露八轨 RDMA 网卡资源
apiVersion: mellanox.com/v1alpha1
kind: NicClusterPolicy
metadata:
  name: nic-cluster-policy
spec:
  ofedDriver:
    deploy: false
  nvPeerDriver:
    deploy: false
  rdmaSharedDevicePlugin:
    deploy: true
    image: k8s-rdma-shared-dev-plugin
    repository: nvcr.io/nvidia/mellanox
    version: v1.5.2
    config: |
      {
        "periodicUpdateInterval": 300,
        "configList": [
          {
            "resourceName": "rdma_shared_device_a",
            "rdmaHcaMax": 63,
            "selectors": {
              "ifNames": ["rail0", "rail1", "rail2", "rail3", "rail4", "rail5", "rail6", "rail7"]
            }
          }
        ]
      }
```

```bash
# 应用网络集群策略并等待状态收敛至 ready
kubectl apply -f nic-cluster-policy.yaml
kubectl get nicclusterpolicy nic-cluster-policy
```

## 资源暴露校验与冒烟测试

![计算节点异构标签与Allocatable资源双账本审计及八卡冒烟测试Job容器内GPU、NVSwitch、RDMA设备、锁页与共享内存五维验收闭环](https://johng.cn/assets/images/image-6-6222d8cfbeb713ca352a2f63e7803a10.webp)

双`Operator`全部显示`ready`后，我们在管理端执行一组标准检查，验证节点的**硬件画像标签**与**可分配异构资源账本**是否严丝合缝，并投递一个八卡冒烟测试`Job`核验`CDI`挂载与机内`NVSwitch`全互联：

```bash
# 1. 抽查单台八卡计算节点的 GFD 精细标签、自定义 GDR 门禁标签及可分配异构资源（Allocatable）
NODE_NAME=$(kubectl get nodes -l nvidia.com/gpu.present=true -o jsonpath='{.items[0].metadata.name}')

kubectl get node "${NODE_NAME}" -o json | jq '{
  gpuProduct: .metadata.labels["nvidia.com/gpu.product"],
  gpuMemoryMiB: .metadata.labels["nvidia.com/gpu.memory"],
  driverVer: .metadata.labels["nvidia.com/cuda.driver-version.full"],
  gdrReady: .metadata.labels["ai.infra/gpudirect-rdma.ready"],
  allocatableGPU: .status.allocatable["nvidia.com/gpu"],
  allocatableRDMA: .status.allocatable["rdma/rdma_shared_device_a"]
}'
```

预期输出中`allocatableGPU`应精准为`"8"`、`allocatableRDMA`为`"63"`、`gdrReady`为`"true"`。最后运行一次挂载`16Gi`内存级`/dev/shm`、同时申请整机`8`张`GPU`与`RDMA`字符设备的`Kubernetes Job`：

```yaml
# k8s-8gpu-smoke-job.yaml —— 验证 CDI 设备注入、/dev/shm 挂载与 NVSwitch 拓扑连通性
apiVersion: batch/v1
kind: Job
metadata:
  name: gpu-rdma-smoke-check
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      nodeSelector:
        ai.infra/gpudirect-rdma.ready: "true"
      volumes:
        - name: dshm
          emptyDir:
            medium: Memory
            sizeLimit: 16Gi
      containers:
        - name: cuda-check
          image: nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04
          command: ["bash", "-c"]
          args:
            - |
              nvidia-smi -L && \
              nvidia-smi topo -m && \
              ls -l /dev/infiniband/ && \
              echo "memlock: $(ulimit -l)" && df -h /dev/shm
          volumeMounts:
            - name: dshm
              mountPath: /dev/shm
          resources:
            limits:
              nvidia.com/gpu: 8
              rdma/rdma_shared_device_a: 1
```

执行`kubectl apply -f k8s-8gpu-smoke-job.yaml && kubectl logs -f job/gpu-rdma-smoke-check`，看到容器干净打印出`8`张加速卡、`NV18`全互联矩阵、`/dev/infiniband/uverbs0~7`字符设备以及`memlock: unlimited`，即宣告千卡异构硬件在`Kubernetes`集群内的声明式纳管圆满闭环！

## 总结

让`Kubernetes`真正读懂并管好千卡异构重装硬件，关键在于理清“底层稳定”与“上层敏捷”的架构边界：

1. **用`NFD + GFD`取代一切人肉节点打标**：通过`PCI 0x10de / 0x15b3`免驱动总线扫描与`NVML`精细探测自动维护硬件画像，并善用`NodeFeatureRule`构建`nvidia_peermem + ib_uverbs`复合就绪门禁，从调度入口自动屏蔽掉驱动残缺的亚健康节点。
2. **按业务场景选择驱动托管架构**：公有云弹性伸缩或无复杂`RDMA`耦合的轻量推理池可采用全容器化托管以简化驱动升级；配备`NVSwitch`与`RDMA`参数网的自建裸金属训推集群通常采用“宿主机预装驱动 + 双`Operator`上层托管”——在`Ubuntu 26.04 LTS`宿主机层锁定`nvidia-open`与`DOCA-OFED`消除多内核模块加载竞态，在`ClusterPolicy`与固定命名的`nic-cluster-policy`中关闭驱动容器、共享单一`NFD`实例，统一托管`Validator`、`CDI`设备插件、`DCGM Exporter`与`RDMA`设备上报。
3. **以容器视角闭环四项运行基线**：节点入池验收不能只看`Allocatable`数字，务必实跑测试`Job`确认`GPU`数量、`NVSwitch`拓扑、`/dev/infiniband`字符设备、`memlock`配额与内存级`/dev/shm`五项指标全部就位。

然而在刚才跑测试时我们只拉取了一个百`MB`级的精简`cuda-base`镜像。一旦算法团队真正提交打包了`PyTorch`、编译算子与推理引擎的**`30 GB+`巨无霸大模型镜像**，百台节点同时拉取立刻会引爆下一场灾难——冷启动拉取风暴。

## 参考资料

- [Kubernetes SIGs: Node Feature Discovery (NFD) & NodeFeatureRule Documentation](https://kubernetes-sigs.github.io/node-feature-discovery/stable/get-started/index.html)
- [NVIDIA GPU Operator Documentation: Pre-installed Drivers & CDI Support](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/cdi.html)
- [NVIDIA Network Operator Documentation: NicClusterPolicy & RDMA Shared Device Plugin](https://docs.nvidia.com/networking/display/kubernetes)
