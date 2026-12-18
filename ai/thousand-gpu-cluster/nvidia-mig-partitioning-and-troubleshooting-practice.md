---
title: "25 | MIG物理拆卡原理与实践：芯片级隔离、Mixed混拆与NVML阻塞排障"
url: "https://johng.cn/ai/thousand-gpu-cluster/nvidia-mig-partitioning-and-troubleshooting-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/nvidia-mig-partitioning-and-troubleshooting-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.3 GPU虚拟化切分与动态资源分配"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-11"
description: "多租户生产推理若采用软件共享极易遭受显存带宽争抢与异常越界连坐，难以兑现严苛SLA承诺。拆解NVIDIA MIG硅片级全通路物理隔离与GI/CI模型，基于Ubuntu 26.04落地Mixed非对称混拆及NVML死锁阻塞排障。"
keywords: ["千卡集群实战", "NVIDIA MIG", "Multi-Instance GPU", "物理拆卡", "硬件级隔离", "GPU Instance", "Compute Instance", "mig-parted", "k8s-mig-manager", "Mixed混合策略", "显存带宽隔离", "故障完全绝缘", "GetPreferredAllocation", "nvmlInit死锁", "Pending阻塞排障", "Ubuntu 26.04 LTS"]
---

# 25 | MIG物理拆卡原理与实践：芯片级隔离、Mixed混拆与NVML阻塞排障

## 多租户强SLA为何选用硬件MIG

![跨部门多租户99.95%高优SLA诉求、软件共享在L2与HBM带宽争抢及故障连坐上的硬伤对比NVIDIA MIG芯片级硬件物理分区特性](https://johng.cn/assets/images/image-6df479465ca46cca8b2cd01f0c90804a.webp)

当智算平台从内部实验走向**跨部门多租户生产推理池**或对外交付承诺`99.95%`可用性的高优`API`服务时，无论是`Time-Slicing`还是`CUDA MPS`都无法逾越两道硬伤：**一是底层共享同一套`L2 Cache`（二级缓存）与`HBM`（高带宽显存）内存控制器**，隔壁容器一旦发起密集访存就会挤占本服务的显存带宽导致尾延迟飙升；**二是缺乏硬件故障防火墙**，`MPS`下邻居算子越界甚至会直接拖垮全卡进程。

在支持硬件分区的数据中心加速卡（如`NVIDIA A100 / H100 / H200 / H20 / B200`及`RTX PRO 6000 Blackwell`）上，若需让多个业务实例获得**接近独立物理显卡的确定性带宽与硬件级故障隔离保障**，同时避免软件虚拟化层转发开销，芯片级硬件物理分区技术——**`NVIDIA MIG`（`Multi-Instance GPU`，多实例`GPU`）**具有明显的针对性优势。

## 芯片级全通路隔离与两级实例模型

![MIG从Sys Pipe经SM、L2、Crossbar至HBM五层硅片硬隔离架构、GI与CI两级槽位对齐约束、四大旗舰卡生产规格及Single对比Mixed暴露策略](https://johng.cn/assets/images/image-1-719183c107b8b6c57e2b3ceec434fbe0.webp)

不同于在驱动或运行库打补丁的软件切分，`MIG`直接在`GPU`硅片物理层划分资源：如下图所示，从最前端的系统指令管道（`Sys Pipe`）、`SM`流式多处理器核心簇，到中间的二级缓存切片（`L2 Cache`）、片上交叉开关（`Crossbar`）数据通路，直至最底部的`HBM`显存控制器与物理显存颗粒，**全链路硬隔离地划分为最多`7`个彼此独立的硬件子卡**。

![NVIDIA MIG全链路芯片级物理隔离架构：每个MIG实例独占独立的系统管道、SM计算核心组、Crossbar数据通路、L2缓存切片与HBM显存通道，有效隔离跨租户干扰与故障扩散](https://johng.cn/assets/images/image-1-d6801a71289ee956d71ccf0fb2bfc731.webp)

### GI / CI两级硬件层次与标准规格命名

在底层硬件管理上，`MIG`遵循严格的**“先切显存与全局通路（`GI`），再切内部计算核（`CI`）”**两级层次结构，并采用标准化的`<计算切片数>g.<显存容量>gb`命名档案：

![MIG标准设备规格命名规则：左侧数字加g代表分配的硬件计算切片份数，右侧数字加gb代表独占的物理显存容量](https://johng.cn/assets/images/image-2-30504bad04f0b306c12ab7e4fce239b4.webp)

- **第一级：`GPU Instance (GI，GPU实例)`**：物理隔离显存切片、`L2`缓存通道、内存控制器及编解码引擎，是硬件故障与带宽绝缘的真正边界；且受芯片内部交叉开关物理槽位对齐约束，并非任意碎片都能随意拼凑（例如一张`7`计算切片的`GPU`在切出一个占`4`槽位的`4g`实例后，剩余`3`个物理槽位可继续切为`2g + 1g`或`3 × 1g`，但无法违反硬件槽位起始边界强拼）。
- **第二级：`Compute Instance (CI，计算实例)`**：在单个`GI`内部进一步将`SM`核心划分为更小的计算子集（共享所属`GI`的显存与`L2`带宽）。在云原生容器调度中，绝大多数生产场景均采用`1:1`映射（即每个`GI`直接创建一个满配`CI`对外暴露为一个独立的`MIG`设备）。

千卡集群常见支持`MIG`的加速卡生产规格档位对照如下：

| 物理加速卡型号 | 总显存与最大`MIG`实例数 | 生产高频使用的典型`MIG`切分规格档位 | 典型承载负载对位 |
| :--- | :---: | :--- | :--- |
| **`NVIDIA H100 (80GB)`** | `80 GB HBM3` · 最多`7`个 | `1g.10gb`、`2g.20gb`、`3g.40gb`、`4g.40gb`、`7g.80gb` | `1g.10gb`跑`Embedding/OCR`；`3g.40gb`跑`14B`量化推理 |
| **`NVIDIA H20 (96GB)`** | `96 GB HBM3` · 最多`7`个 | `1g.12gb`、`1g.24gb`、`2g.24gb`、`3g.48gb`、`4g.48gb` | 大显存优势突出：`1g.24gb`即可承载`7B~14B`高并发长上下文 |
| **`NVIDIA H200 (141GB)`** | `141 GB HBM3e` · 最多`7`个 | `1g.18gb`、`1g.35gb`、`2g.35gb`、`3g.71gb`、`4g.71gb` | `3g.71gb`单切片即可独立装下`32B FP16`或`70B INT8/FP8`模型 |
| **`NVIDIA B200 (192GB)`** | `192 GB HBM3e` · 最多`7`个 | `1g.24gb`、`1g.45gb`、`2g.48gb`、`3g.96gb`、`4g.96gb` | 单卡两等分`3g.96gb`即可并行承载两套百亿级模型生产实例 |

### Kubernetes中的Single对比Mixed暴露策略

在`GPU Operator`体系下，`k8s-mig-manager`（底层封装`nvidia-mig-parted`声明式切分工具）与`Device Plugin`配合提供两种资源上报模式（`mig.strategy`）：

- **`single`（全机同构策略）**：强制要求整台服务器的`8`张物理卡全部切成完全相同的单一规格（如全机`8`张`H100`统一拆成`56`张`1g.10gb`），并统一沿用`nvidia.com/gpu: 56`资源名向`Kubelet`上报。优点是业务`YAML`无需改资源名；缺点是丧失了同机混跑不同尺寸模型的灵活性。
- **`mixed`（按需混拆混合策略）**：允许同一台八卡节点上**部分显卡保留完整整卡不拆、其余显卡按非对称规格灵活混拆**，并按精确规格名独立暴露可分配账本（如同时暴露`nvidia.com/gpu: 6`、`nvidia.com/mig-3g.48gb: 2`、`nvidia.com/mig-1g.24gb: 2`与`nvidia.com/mig-1g.12gb: 4`），能够较好匹配企业多尺寸模型的混合部署需求。

## 基于Ubuntu 26.04落地Mixed非对称拆卡实践

![八卡H20节点保留6张整卡并将2张卡非对称一拆四的声明式Mixed混拆流水线、免重启状态收敛及四类Allocatable资源与独立MIG子卡验收](https://johng.cn/assets/images/image-2-ed45aacb079fe16b52b4559018f4bf00.webp)

下面我们以集群内一台八卡`NVIDIA H20 (96GB)`（`H100 / H200`操作完全一致，仅替换规格档位名即可）生产节点`gpu-node-mig-01`为例，演示如何无需手工逐卡敲`nvidia-smi mig -cgi`，直接通过声明式配置将`GPU 0`与`GPU 1`各非对称拆分为`4`张独立硬件子卡（`1 × 3g.48gb + 1 × 1g.24gb + 2 × 1g.12gb`），同时保留`GPU 2 ~ 7`共`6`张未切分整卡。

### 勘察合法硬件切分档案并下发自定义模板

第一步登录`Ubuntu 26.04 LTS`目标计算节点，执行`nvidia-smi mig -lgip`（`List GPU Instance Profiles`）核验当前物理卡固件支持的精确规格名与槽位容量：

```bash
# 在 Ubuntu 26.04 计算节点查看物理卡原生支持的 MIG 实例档案名称与可用物理切片数
nvidia-smi mig -lgip | head -n 28
```

第二步在管理端编写自定义拆卡配置字典`custom-mig-parted-config.yaml`，保留默认不拆卡档位`all-disabled`以确保集群其余训练节点零受扰，同时定义混合拆卡档案`hybrid-2mig-6full-h20`：

```yaml
# custom-mig-parted-config.yaml —— 保留 GPU 2~7 整卡、仅将 GPU 0~1 非对称物理拆卡的生产模板
apiVersion: v1
kind: ConfigMap
metadata:
  name: custom-mig-parted-config
  namespace: gpu-operator
data:
  config.yaml: |
    version: v1
    mig-configs:
      all-disabled:
        - devices: all
          mig-enabled: false

      hybrid-2mig-6full-h20:
        - devices: [0, 1]
          mig-enabled: true
          mig-devices:
            "3g.48gb": 1
            "1g.24gb": 1
            "1g.12gb": 2
        - devices: [2, 3, 4, 5, 6, 7]
          mig-enabled: false
```

确保`gpu-sharing-configs`中也已预置`mig-mixed`设备插件配置项（仅声明`flags.migStrategy: mixed`），随后关联`ClusterPolicy`并给目标节点打上双标签触发自动化拆卡流水线：

```bash
# 1. 下发自定义拆卡模板，并更新全局 ClusterPolicy 开启 mixed 策略且默认维持 all-disabled
kubectl apply -f custom-mig-parted-config.yaml

kubectl patch clusterpolicy cluster-policy -n gpu-operator --type=merge -p '{
  "spec": {
    "mig": {"strategy": "mixed"},
    "migManager": {
      "enabled": true,
      "config": {"name": "custom-mig-parted-config", "default": "all-disabled"}
    }
  }
}'

# 2. 确认 gpu-node-mig-01 无运行中的业务 GPU Pod 后，打上标签触发 k8s-mig-manager 自动停监控、拆卡并重注册
kubectl label node gpu-node-mig-01 \
  nvidia.com/mig.config=hybrid-2mig-6full-h20 \
  --overwrite

# 3. 实时观察拆卡状态机从 pending 收敛至 success（耗时约 20~40 秒，Hopper/Ampere 架构免重启物理主机）
kubectl get node gpu-node-mig-01 -w \
  -o custom-columns=NODE:.metadata.name,MIG_CONFIG:.metadata.labels.'nvidia\.com/mig\.config',MIG_STATE:.metadata.labels.'nvidia\.com/mig\.config\.state'
```

### 核验混合资源账本与独立MIG实例挂载

当`MIG_STATE`跃迁为`success`后，检查节点`Allocatable`资源清单并拉起一个定向申请`1`张`nvidia.com/mig-1g.12gb`子卡的测试容器：

```bash
# 1. 核验节点同时对外暴露了 6 张整卡与 3 类精确规格的硬件 MIG 子卡
kubectl get node gpu-node-mig-01 -o json | \
  jq '.status.allocatable | with_entries(select(.key | startswith("nvidia.com/")))'
# 预期输出：
# {
#   "nvidia.com/gpu": "6",
#   "nvidia.com/mig-1g.12gb": "4",
#   "nvidia.com/mig-1g.24gb": "2",
#   "nvidia.com/mig-3g.48gb": "2"
# }

# 2. 启动验证容器，确认容器内仅能看到专属的那 1 张 12GB 硬件子卡（独立 MIG-<UUID>）
kubectl run mig-smoke --rm -it --restart=Never \
  --image=nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04 \
  --overrides='{"spec":{"nodeSelector":{"kubernetes.io/hostname":"gpu-node-mig-01"},"containers":[{"name":"mig-smoke","image":"nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04","command":["nvidia-smi","-L"],"resources":{"limits":{"nvidia.com/mig-1g.12gb":"1"}}}]}}'
```

容器内输出的设备列表将仅展示分配给该容器的`MIG 1g.12gb Device 0: (UUID: MIG-...)`，无论是显存总量、`SM`核心还是硬件错误域均与同机其他实例保持物理隔离。

:::info 延伸阅读
关于在裸金属`Docker`环境下直接指定`MIG-<UUID>`启动容器及手工`nvidia-smi mig`全套命令说明，可参考站内文档[GPU Share MPS与MIG具体操作步骤](https://johng.cn/ai/gpu-share-mps-mig)与[GPU MIG拆卡后使用Docker指定子卡执行](https://johng.cn/ai/gpu-mig-docker-specify-subcard)。
:::

## 生产排障与运维红线：根治Pod卡死假死故障

![MIG节点Kubelet串行准入调用GetPreferredAllocation触发缺陷驱动nvmlInit连环死锁源码排障、R595免疫基线及无P2P等三条日常运营刚性约束](https://johng.cn/assets/images/image-3-2ca8ceb9e17ff04f542aa3ead9ed3f61.webp)

`MIG`硬件隔离机制本身较为成熟可靠，但在`Kubernetes`节点控制链路上曾存在一处易引发整机阻塞的驱动联动暗坑，平台运维团队需要在版本治理阶段提前规避。

### 真实故障复盘：MIG节点所有新老Pod卡死Pending / Terminating

在一线生产集群运营中，我们曾遭遇一起诡异的高危故障：某台开启了部分`MIG`混拆的`8`卡服务器运行数日后，突然出现**所有新调度上来的`Pod`（哪怕是根本不申请任何`GPU`的纯`CPU`业务`Pod`！）全部永久冻结在`Pending`状态（事件停留在`Scheduled`后毫无反应），而执行删除的存量`Pod`则永远卡死在`Terminating`**，`kubectl get nodes`却依旧显示节点`Ready`健康，整机陷入“半植物人”假死！

在`Ubuntu`宿主机将`Kubelet`日志级别调至`verbosity: 10`（`journalctl -u kubelet`）逐层追踪源码调用栈后，真相水落石出——这是一起横跨`Kubelet`同步准入主循环、`nvidia-device-plugin`与底层显卡驱动`NVML`（`NVIDIA`管理库）内核锁的连环死锁：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 450, "nodeSpacing": 16, "rankSpacing": 26, "padding": 14}}}%%
flowchart LR
    S1["① Kubelet 主循环串行准入<br/>syncLoop -> HandlePodAdditions<br/>canAdmitPod -> TopologyManager"] ==> S2["② 同步 gRPC 调用设备插件<br/>DeviceManager 调用插件接口<br/>GetPreferredAllocation()"] ==> S3["③ 底层驱动 NVML 锁死挂起<br/>插件调用 go-nvml nvmlInit()<br/>缺陷驱动在 MIG 模式下永久死锁"] ==> S4["④ 整机 Pod 生命周期彻底冻结<br/>单协程串行准入循环被永久卡死<br/>后续纯 CPU Pod 亦排队陪葬"]
```

1. **故障根因定界**：`Kubelet`主协程处理新`Pod`准入（`canAdmitPod`）时是串行执行的；当遇到请求`MIG`设备的`Pod`时，`DeviceManager`通过同步`gRPC`调用`nvidia-device-plugin`的`GetPreferredAllocation`获取优选设备建议，而插件每次处理该请求都会执行`nvml.Init()`初始化底层`NVML`库。若宿主机恰好运行存在并发锁缺陷的旧版驱动（如`570.158.01`等未合入修复补丁的分支），内核`NVML`锁在开启`MIG`后偶发永久死锁，顺着同步调用链阻塞`Kubelet`的串行准入协程，导致后续新老`Pod`生命周期处理停滞。
2. **快速确诊与修复基线**：
   - **现场确诊依据**：登录疑似假死节点执行`journalctl -u kubelet | grep -E "Issuing a GetPreferredAllocation|Making allocation request" | tail -n 10`，若最后一条停在`Issuing a GetPreferredAllocation call`再无下文，且在宿主机直接敲`nvidia-smi`同样卡死无响应，即可基本定位为底层驱动`NVML`死锁。
   - **生产免疫基线**：在`Ubuntu 26.04 LTS`装机基线中，**锁定已修复该`MIG NVML`锁竞态缺陷的长期支持驱动（如本专栏环境采用的`R595`开源驱动分支，存量旧集群至少升级至`>= 570.172.08`修复版）配合`Kubernetes v1.35`**（已补齐设备插件调用超时保护），从源头规避死锁风险。

:::info 延伸阅读
该线上疑难故障从`Kubelet`、`containerd`日志初筛一路深挖至`pkg/kubelet/cm/devicemanager`源码与`NVIDIA`官方驱动修复记录的完整过程，详见排障专篇[GPU MIG拆卡后Pod偶发Pending与Terminating状态阻塞问题排查](https://johng.cn/ai/gpu-mig-pod-pending-terminating-troubleshooting)。
:::

### MIG日常运营三条刚性硬件约束

除锁死驱动安全版本外，平台研发与调度侧纳管`MIG`资源池时还须严守三条物理规则：

| 刚性约束维度 | 底层硬件与驱动机制 | 平台侧标准工程规范 |
| :--- | :--- | :--- |
| **重配切分档位须先排空占用** | `k8s-mig-manager`重置硬件分区前，必须暂停该卡上全部`CUDA`进程与监控采集守护进程（如`dcgm-exporter`会自动临时停启配合） | 平台自动化改写节点`nvidia.com/mig.config`标签前，强制校验该节点在途业务`GPU Pod`数为`0` |
| **跨`MIG`子卡严禁多卡并行通信** | 开启`MIG`的实例之间硬件级关闭了`GPUDirect P2P`（点对点直通）与`NVLink`互联（`nvidia-smi mig -lgip`明确标注`P2P: No`） | **`MIG`实例严禁调度多卡张量并行（`TP > 1`）或分布式训练任务**，仅限单实例独立承载单个推理副本或开发容器 |
| **`MIG`开关状态跨冷重启持久保留** | 在`Ampere / Hopper / Blackwell`卡上启用`MIG Mode`后，模式开关会刷入板载非易失闪存，断电冷重启服务器也不会自动还原 | 当节点需要从`MIG`推理池回收划归整卡大训练池时，必须显式打回`nvidia.com/mig.config=all-disabled`彻底清除硬件分区 |

## 总结

`NVIDIA MIG`在单卡细粒度共享场景中提供了硬件级别的强隔离与高确定性保障，生产落地时重点把握以下三项要点：

1. **用硅片物理边界保障多租户高优`SLA`**：在支持`MIG`的`H20 / H100 / H200 / B200`节点池中，依托独立`SM`、`L2 Cache`与`HBM`内存通道避免跨实例带宽争抢与故障扩散。
2. **结合业务规格分布选用`mixed`混拆策略**：在同机需兼顾整卡与切片负载的场景下，利用`custom-mig-parted-config`在同一台八卡服务器上实现“部分卡非对称混拆大小实例 + 其余卡保留完整整卡”，通过修改节点标签完成免重启状态收敛。
3. **筑牢驱动版本防线并遵守无`P2P`物理边界**：严守`R595`（或`>= 570.172.08`）驱动基线规避`nvmlInit()`死锁拖垮`Kubelet`准入的风险，并在平台提单层拦截针对`MIG`子卡的多卡并行通信请求。

## 参考资料

- [NVIDIA Multi-Instance GPU (MIG) Official User Guide & Architecture](https://docs.nvidia.com/datacenter/tesla/mig-user-guide/index.html)
- [NVIDIA GPU Operator Documentation: MIG Support & k8s-mig-manager](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-operator-mig.html)
- [NVIDIA mig-parted: Declarative MIG Partitioning Tool on GitHub](https://github.com/NVIDIA/mig-parted)
