---
title: "33 | 训推一体资源池混部架构设计：三池隔离边界、三道节点污点防线与软硬亲和引流实战"
url: "https://johng.cn/ai/thousand-gpu-cluster/unified-training-inference-pool-taint-and-affinity-design"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/unified-training-inference-pool-taint-and-affinity-design.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.4 大规模批调度、拓扑感知与潮汐混部"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-10"
description: "训推集群静态物理分池易致夜间推理卡闲置过半，全量无边界混塞又会引发线上尾延迟抖动并打碎八卡整机。对比三大池化架构，设计双专属保底加弹性混部三池容量模型、三道节点污点防线与软硬亲和双向溢出模板，联动跨队列抢占落地实战。"
keywords: ["千卡集群实战", "训推一体混部", "资源池架构设计", "三池潮汐架构", "推理保底池", "弹性混部池", "节点污点设计", "NoSchedule污点", "污点容忍Tolerations", "软硬节点亲和性", "NodeAffinity权重", "GFD硬件画像标签", "Volcano跨队列回收", "Reclaim抢占联动", "PriorityClass", "Ubuntu 26.04 LTS"]
---

# 33 | 训推一体资源池混部架构设计：三池隔离边界、三道节点污点防线与软硬亲和引流实战

## 训推共池的资源悖论与三池破局架构

![千卡训推集群昼夜流量错峰供需悖论、双专属保底加弹性潮汐混部三池架构模型及三大池化方案SLA风险与利用率定量对比](https://johng.cn/assets/images/image-62577687e5fa9f0874a6cb4fbe06edda.webp)

当企业千卡智算集群同时承接内部基座研发训练与对外商业化大模型`API`推理服务时，算力运营团队每天都会面对一组尖锐的资源供需悖论：

- **日间流量洪峰（`09:00 ~ 22:00`）**：智能办公助手、客服问答与代码补全请求密集涌入，在线推理服务必须快速横向吃下数百张`GPU`才能守住首字延迟（`TTFT`）与每输出`Token`延迟（`TPOT`）的服务等级红线；
- **夜间至清晨波谷（`23:00 ~ 次日 08:00`）**：线上真实请求量普遍断崖式回落至白天的**`20% ~ 30%`**；倘若按照最高峰值把数百张推理卡死死焊在独立的物理集群里，每天下半夜就有价值上亿元的算力白白空转烧电，而隔壁训练队列里几十个微调、强化学习对齐与评测批作业却在苦苦排队等卡！

反之，如果为了省卡粗暴撤掉所有隔离墙，让在线推理`Pod`与多机分布式训练`Job`在`128`台八卡机器上“无差别混跑”，又会立刻招致两场生产灾难：**一是零散的`1~2`卡在线副本随机插进训练机，瞬间把几十台昂贵的`8 × GPU + NVSwitch`全互联整机打成残缺碎卡，导致千卡长训作业永久`Pending`；二是同机训练作业的高强度`PCIe / RDMA / DDR5`吞吐会剧烈挤压在线推理引擎，引发线上尾延迟连环超时**。

围绕“如何同时兼顾线上推理绝对稳定、千卡长训整机完整与全天算力极致利用”，工业界演化出了三种资源池组织模式，其中**“双专属保底 + 弹性潮汐混部”三池架构**已成为企业级千卡集群的黄金标准：

![多卡PCIe与局部NVLink推理服务器硬件节点：常作为承接日间在线推理弹性洪峰与夜间离线微调评测回填的弹性混部池主力机型](https://johng.cn/assets/images/image-2-6ef1db4fe8c573e0e50938e2ce237917.webp)

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 38, "padding": 14}}}%%
flowchart LR
    P_Inf["① 专属推理保底池（inference）<br/>承载 24h 线上基线底盘流量<br/>严禁任何离线批任务侵入"]
    P_Hyb["② 弹性潮汐混部池（hybrid）<br/>日间：承接在线推理洪峰扩容并高优清场<br/>夜间：在线退潮释放 · 离线短训借卡回填"]
    P_Trn["③ 专属训练主力池（training）<br/>承载不可中断的多机基座长训<br/>严禁零散在线副本入驻打碎整机"]

    P_Inf ==>|"日间洪峰优先溢出"| P_Hyb
    P_Trn ==>|"主力满载闲时溢出"| P_Hyb
```

三种池化架构在稳定性风险、算力利用率与适用边界上的定量对比如下：

| 混部池化架构 | 物理资源划分与运行特征 | 线上`SLA`风险 | 综合利用率 | 生产适用场景与容量测算准则 |
| :---: | :--- | :---: | :---: | :--- |
| **完全物理硬隔离** | 按历史最高洪峰给推理池静态焊死足额机器，与训练池物理断开 | **极低** | **低（夜间推理池闲置超`60%`）** | 早期极小规模起步或完全无离线批处理诉求的纯推理团队 |
| **全集群无边界混跑** | 所有`128`台机器不设标签污点边界，随意混塞在线`Pod`与长训`Job` | **极高（带宽互抢且打碎八卡整机）** | 中（常因碎片卡死多机大作业） | **生产严禁采用**，极易同时引爆线上超时事故与千卡长训中断 |
| **双专属保底 + 弹性混部三池架构** | 划出稳态`inference`底盘池与核心`training`主力池，中间留出**`20% ~ 35%`容量作为`hybrid`缓冲池** | **极低（基线硬隔离 + 混部区单向抢占）** | **极高（全天综合利用率达`85%+`）** | **千卡训推一体标准解法**：`inference`按夜间`P50`保底水位核定，`hybrid`按日间洪峰减基线差值配置 |

:::tip 提示
在异构硬件选型上，通常将配备`SXM + NVSwitch + 8×400G RDMA`的重装机型划入`training`主力池，而将性价比更高、兼顾切卡推理与单机`LoRA`微调/评测的`H20 / L40S`或部分`SXM`节点划入`inference`与`hybrid`池，确保混部池内的物理卡型号在训推两侧具备双向通用性。
:::

## 节点硬件画像标签与三道污点防线设计

![基于NFD与GFD硬件画像标签协同控制面保护、GPU卡型防蹭防搁浅及三池物理边界的三道刚性NoSchedule节点污点防线体系](https://johng.cn/assets/images/image-1-3788586411824a43f74aefc20147c5c4.webp)

要把三池架构的隔离红线零误差翻译成`Kubernetes`与`Volcano`强制执行的准入契约，单靠写亲和性（`Affinity`）远远不够——因为**亲和性只能约束“写了规则的好公民去哪儿”，却拦不住“没写`nodeSelector`的野路子`Pod`乱往昂贵`GPU`机或推理保底池里钻”**！

因此，生产级资源池管控必须建立在**“标准多维节点标签 + 三道刚性`NoSchedule`污点（`Taint`）防线”**之上。

### 标准化节点标签字典与三道防错配污点

在`Ubuntu 26.04 LTS`集群准入基线中，每台机器除携带`NFD + GFD`（`GPU Feature Discovery`）自动生成的硬件画像标签外，由平台控制面统一维护节点池用途标签`ai.infra/node.usage`及以下三道刚性`NoSchedule`污点防线：

| <span style={{whiteSpace: 'nowrap'}}>防线层级</span> | 污点（`NoSchedule`）与配套标签 | 核心防御使命（防错配） |
| :--- | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>第一道防线</strong><br/>控制面保护</span> | **污点**：`node-role.kubernetes.io/control-plane`<br/>（空值`""`，`Kubernetes`控制面默认自带）<br/>**标签**：同名节点标签 | 绝对禁止任何业务训练、推理或数据预处理容器误入`APIServer / etcd`核心管控节点 |
| <span style={{whiteSpace: 'nowrap'}}><strong>第二道防线</strong><br/>加速卡防占防蹭</span> | **污点**：`nvidia.com/gpu.product=<卡型>`<br/>（如`NVIDIA-H200`、`NVIDIA-H20`）<br/>**标签**：同名卡型标签，另附`GFD`自动注入的`nvidia.com/gpu.count`、`nvidia.com/gpu.memory` | **一箭双雕**：<br/>① 阻止未申请`GPU`的纯`CPU`任务误占`GPU`机耗尽主机核存，避免引发`Stranded GPU`；<br/>② 阻止只获批低配卡的任务蹭上旗舰大卡 |
| <span style={{whiteSpace: 'nowrap'}}><strong>第三道防线</strong><br/>三池物理边界</span> | **污点**：`ai.infra/node.usage=<池用途>`<br/>（取值`inference`、`training`、`hybrid`）<br/>**标签**：同名池用途标签（与污点键值严格一致） | **焊死三池隔离墙**：<br/>① 无`inference`容忍的离线任务`100%`进不了推理保底池；<br/>② 无`training`容忍的在线副本也绝不会闯入专属训练池捅破八卡整机！ |

## 软硬亲和引流与四类负载配对矩阵

![硬亲和圈定双池加软亲和指回主场联动Volcano跨队列Reclaim的双向引流机制与四类生产训推工作负载配对矩阵](https://johng.cn/assets/images/image-2-697573a0425ceb607529e1cf32551148.webp)

筑牢三道污点防线后，上游平台在派生工作负载`YAML`时，统一套用**“硬亲和（`required`）圈定合法池范围 + 高权重软亲和（`preferred weight: 100`）优先引导回本职主场池 + 精准污点容忍（`tolerations`）发放通行证 + `Volcano Queue`优先级抢占联动”**四元组黄金模板：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 520, "nodeSpacing": 18, "rankSpacing": 34, "padding": 14, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart TB
    subgraph Online ["<span style='white-space:nowrap'>在线推理服务（Deployment · 高优不可抢占）</span>"]
        direction LR
        O_Rule["硬亲和：[inference, hybrid]<br/>软亲和 weight=100：优先落 inference<br/>容忍：inference + hybrid + 指定卡型"]
        O_Act["平时稳居 inference 保底池<br/>日间扩容满载溢出 hybrid 并触发 Volcano reclaim 清退借卡训练"]
        O_Rule ==> O_Act
    end

    subgraph Offline ["<span style='white-space:nowrap'>弹性微调/评测作业（Volcano Job · 低优可中断）</span>"]
        direction LR
        T_Rule["硬亲和：[training, hybrid]<br/>软亲和 weight=100：优先落 training<br/>容忍：training + hybrid + 指定卡型"]
        T_Act["平时优先填满 training 池<br/>夜间 training 满且 hybrid 空闲时溢出借卡 · 白天遇洪峰优雅让位"]
        T_Rule ==> T_Act
    end

    Online ~~~ Offline
```

结合真实生产集群中四类核心工作负载的容错能力与`SLA`等级，完整的池准入、亲和权重与抢占属性配对矩阵如下：

| 业务工作负载分类 | `required`硬亲和合法池 | `preferred (100)`首选主场池 | `PriorityClass`与抢占标记 | 绑定`Volcano Queue`策略 |
| :--- | :---: | :---: | :--- | :--- |
| **千卡基座预训练**<br/>（多机强同步长训） | **仅`[training]`** | 无需软亲和（单池锁定） | `ai-job-high` + `preemptable: "false"` | 专属预训练队列，**严禁溢出至`hybrid`池**以防日间被在线洪峰腰斩中断 |
| <span style={{whiteSpace: 'nowrap'}}><strong>弹性微调/后训练/评测</strong></span><br/><span style={{whiteSpace: 'nowrap'}}>（带`Checkpoint`短任务）</span> | **`[training, hybrid]`** | **`training`** | `ai-job-low` + `preemptable: "true"` | 弹性训练队列（`deserved`等于`training`池容量，允许超额借用`hybrid`空闲卡） |
| **核心在线推理服务**<br/>（生产实时`API`） | **`[inference, hybrid]`** | **`inference`** | `ai-online-critical` + `preemptable: "false"` | 在线高优队列（配足额`deserved`覆盖`inference + hybrid`峰值，日间秒级触发`reclaim`夺回`hybrid`卡） |
| **离线批量异步推理**<br/>（海量文档清洗/打标） | **仅`[hybrid]`**（或含闲置切分池） | `hybrid` | `ai-job-opportunistic`（最低优） | 纯机会型回填队列（`deserved: 0`），仅在夜间`hybrid`无人使用时见缝插针吃算力 |

:::info 延伸阅读
关于多厂商异构加速卡（如国产`NPU`与多代`NVIDIA GPU`共存）下的域前缀规范与标签扩展细节，可参考站内设计笔记[混合调度的亲和性与污点容忍设计思考](https://johng.cn/ai/hybrid-scheduling-affinity-toleration)。
:::

## Ubuntu 26.04三池划分与双向溢出抢占实战

![千卡128节点三池标签污点下发、256卡Volcano跨队列deserved借还账本配置及离线夜间借卡与早高峰在线扩容秒级清场实战闭环](https://johng.cn/assets/images/image-3-d969a1a7c883d470bdcd290bde65202f.webp)

下面我们在`Ubuntu 26.04 LTS`（`Kubernetes v1.35`、`Volcano v1.13.0`）千卡集群管控端，完整演练三池打标打污点、训推层级队列配额锚定，以及在线洪峰溢出抢占与离线夜间借卡闭环。

### 批量为三类资源池节点打标并施加双层污点

假设集群中`gpu-node-001 ~ 096`划为专属`training`池，`gpu-node-097 ~ 116`划为弹性`hybrid`潮汐池，`gpu-node-117 ~ 128`划为专属`inference`保底池（其中`hybrid`与`inference`池机型同为`NVIDIA-H20`以确保训推双向兼容）：

```bash
# 1. 专属训练主力池（示例节点 gpu-node-001）：施加 training 用途标签/污点及 H200 卡型号污点
kubectl label nodes gpu-node-001 ai.infra/node.usage=training --overwrite
kubectl taint nodes gpu-node-001 \
  ai.infra/node.usage=training:NoSchedule \
  nvidia.com/gpu.product=NVIDIA-H200:NoSchedule --overwrite

# 2. 弹性潮汐混部池（示例节点 gpu-node-097）：施加 hybrid 用途标签/污点及 H20 卡型号污点
kubectl label nodes gpu-node-097 ai.infra/node.usage=hybrid --overwrite
kubectl taint nodes gpu-node-097 \
  ai.infra/node.usage=hybrid:NoSchedule \
  nvidia.com/gpu.product=NVIDIA-H20:NoSchedule --overwrite

# 3. 专属推理保底池（示例节点 gpu-node-117）：施加 inference 用途标签/污点及 H20 卡型号污点
kubectl label nodes gpu-node-117 ai.infra/node.usage=inference --overwrite
kubectl taint nodes gpu-node-117 \
  ai.infra/node.usage=inference:NoSchedule \
  nvidia.com/gpu.product=NVIDIA-H20:NoSchedule --overwrite
```

### 配置训推共享H20子池的Volcano跨队列借还账本

为了让夜间离线微调任务合法借用`hybrid`池（`20`台八卡共`160`张`H20`），且白天在线推理洪峰扩容时能名正言顺通过`Volcano reclaim`把这`160`张卡立刻收回，需要让在线队列的`deserved`（应得额度）覆盖`inference`（`96`卡）加`hybrid`（`160`卡）共`256`张卡，而离线弹性微调队列设`deserved: 0`（或仅等于其自有训练卡数）、不限`capability`上限以允许空闲超借：

```yaml
# hybrid-queues-and-priority.yaml —— 在线队列高优保额度 + 离线弹性队列空闲超借、遇洪峰自动让位
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: ai-online-critical
value: 100000
globalDefault: false
description: "最高优先级在线推理服务，严禁被离线作业抢占"
---
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: ai-offline-elastic
value: 1000
globalDefault: false
description: "可抢占弹性微调与评测批作业，夜间借用混部池"
---
apiVersion: scheduling.volcano.sh/v1beta1
kind: Queue
metadata:
  name: online-inference-queue
spec:
  reclaimable: false # 铁律：在线推理队列占用的资源绝对禁止被其他队列回收！
  weight: 10
  deserved:
    nvidia.com/gpu: "256" # 覆盖专属推理池 96 卡 + 混部池 160 卡洪峰总权益
---
apiVersion: scheduling.volcano.sh/v1beta1
kind: Queue
metadata:
  name: offline-sft-borrow-queue
spec:
  reclaimable: true # 允许在夜间借用在线队列未用满的 hybrid 池空闲卡，白天在线扩容时优先被 reclaim 回收
  weight: 2
  deserved:
    nvidia.com/gpu: "0"
  capability:
    nvidia.com/gpu: "160"
```

### 下发在线推理与弹性微调双端标准工作负载验收

先提交标准在线推理服务`Deployment`（配置`volcano.sh/preemptable: "false"`锁定免死金牌，优先落`inference`池、满载自动溢出`hybrid`池）：

```yaml
# inference-hybrid-deployment.yaml —— 平时稳居 inference 保底池、洪峰溢出 hybrid 池的标准在线推理模板
apiVersion: apps/v1
kind: Deployment
metadata:
  name: qwen-32b-online-svc
  annotations:
    volcano.sh/preemptable: "false"
spec:
  replicas: 4
  selector:
    matchLabels:
      app: qwen-32b-online-svc
  template:
    metadata:
      labels:
        app: qwen-32b-online-svc
        ai.infra/workload-type: online-inference
      annotations:
        scheduling.volcano.sh/queue-name: "online-inference-queue"
    spec:
      schedulerName: volcano
      priorityClassName: ai-online-critical
      terminationGracePeriodSeconds: 60
      affinity:
        nodeAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
            nodeSelectorTerms:
              - matchExpressions:
                  - key: ai.infra/node.usage
                    operator: In
                    values: ["inference", "hybrid"]
          preferredDuringSchedulingIgnoredDuringExecution:
            - weight: 100
              preference:
                matchExpressions:
                  - key: ai.infra/node.usage
                    operator: In
                    values: ["inference"]
      tolerations:
        - key: ai.infra/node.usage
          operator: Equal
          value: "inference"
          effect: NoSchedule
        - key: ai.infra/node.usage
          operator: Equal
          value: "hybrid"
          effect: NoSchedule
        - key: nvidia.com/gpu.product
          operator: Equal
          value: "NVIDIA-H20"
          effect: NoSchedule
      containers:
        - name: vllm-engine
          image: harbor.ai.internal/ai-infer/vllm:v0.9-cuda13.3-ubuntu26.04-nydus
          lifecycle:
            preStop:
              exec:
                command: ["bash", "-c", "sleep 10"]
          resources:
            requests:
              cpu: "16"
              memory: "128Gi"
              nvidia.com/gpu: "2"
            limits:
              cpu: "16"
              memory: "128Gi"
              nvidia.com/gpu: "2"
```

再配套提交夜间可借用`hybrid`池的弹性`LoRA`微调`Volcano Job`（优先落`training`池，`training`满载时借用`hybrid`池并在收到`SIGTERM`抢占信号时保存`Checkpoint`优雅退出）：

```yaml
# vcjob-elastic-sft-hybrid.yaml —— 优先落 training、闲时溢出借用 hybrid 且支持优雅抢占退场的微调作业
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: qwen-lora-night-backfill
spec:
  schedulerName: volcano
  queue: offline-sft-borrow-queue
  priorityClassName: ai-offline-elastic
  minAvailable: 1
  tasks:
    - name: trainer
      replicas: 1
      template:
        metadata:
          annotations:
            volcano.sh/preemptable: "true"
        spec:
          restartPolicy: OnFailure
          terminationGracePeriodSeconds: 90 # 预留 90 秒供训练框架捕获 SIGTERM 写出最新断点快照
          affinity:
            nodeAffinity:
              requiredDuringSchedulingIgnoredDuringExecution:
                nodeSelectorTerms:
                  - matchExpressions:
                      - key: ai.infra/node.usage
                        operator: In
                        values: ["training", "hybrid"]
              preferredDuringSchedulingIgnoredDuringExecution:
                - weight: 100
                  preference:
                    matchExpressions:
                      - key: ai.infra/node.usage
                        operator: In
                        values: ["training"]
          tolerations:
            - key: ai.infra/node.usage
              operator: Equal
              value: "training"
              effect: NoSchedule
            - key: ai.infra/node.usage
              operator: Equal
              value: "hybrid"
              effect: NoSchedule
            - key: nvidia.com/gpu.product
              operator: Equal
              value: "NVIDIA-H20"
              effect: NoSchedule
          containers:
            - name: sft-worker
              image: harbor.ai.internal/ai-base/pytorch:2.7-cuda13.3-ubuntu26.04-nydus
              command: ["bash", "-c", "trap 'echo Saving checkpoint...; exit 0' TERM; sleep 3600 & wait"]
              resources:
                requests:
                  cpu: "32"
                  memory: "256Gi"
                  nvidia.com/gpu: "4"
                limits:
                  cpu: "32"
                  memory: "256Gi"
                  nvidia.com/gpu: "4"
```

依次应用上述配置后，执行扩容演练即可观察完整的三池双向引流闭环：
1. 初始`4`副本在线服务`100%`稳居在`inference`保底池，而夜间提交的`qwen-lora-night-backfill`顺利借入空闲的`hybrid`池节点开跑；
2. 模拟早高峰将`qwen-32b-online-svc`扩容至超出`inference`池容量时，溢出副本自动指向`hybrid`池，瞬间触发`Volcano reclaim`向借卡微调作业发送`SIGTERM`清场腾卡，在线服务无缝入驻！

## 总结

构建坚如磐石的训推一体资源池混部底座，核心在于把握三道架构铁律：

1. **用“双专属保底 + 弹性混部”三池替代粗暴全混或死板隔离**：以`inference`池锁死`24h`线上基线底盘，以`training`池护住不可中断的多机基座长训整机，将昼夜峰谷差浓缩进`20% ~ 35%`的`hybrid`缓冲池集中消化。
2. **靠三道`NoSchedule`污点焊死准入边界**：组合管控面污点、加速卡型号防占污点与三池用途污点，从源头杜绝纯`CPU`容器蹭占`GPU`机、低优任务蹭大卡以及跨池越界误闯。
3. **以“硬圈双池 + 软指主场 + 跨队列`Reclaim`”打通双向流向**：平时各守主场互不打扰，夜间离线任务超额借用`hybrid`池吃满算力，日间在线洪峰凭`deserved`应得权益秒级触发`reclaim`单向夺回混部卡。

然而，搭好了底层三池轨道仅仅完成了混部工程的一半——**如果业务团队把在线推理服务的副本数全天焊死在白天最高峰值，或者晚间缩容时`Kubernetes`误删了`inference`保底池的实例而把副本留在了`hybrid`池里，夜间依然腾不出半张卡**！下一篇我们将深入拆解潮汐调度的灵魂命题：**上层推理服务分时段容量治理、自定义潮汐控制器设计与基于`pod-deletion-cost`的安全缩容控制**。

## 参考资料

- [Kubernetes Official Documentation: Taints and Tolerations](https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/)
- [Kubernetes Official Documentation: Assigning Pods to Nodes using Node Affinity](https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#node-affinity)
- [Volcano Official Documentation: Queue Capacity & Cross-Queue Reclaim Mechanism](https://volcano.sh/en/docs/plugins/#capacity)
- [NVIDIA GPU Feature Discovery (GFD): Automatic Node Labeling Specification](https://github.com/NVIDIA/k8s-device-plugin/tree/main/docs/gpu-feature-discovery)
