---
title: "35 | 训推Binpack与Spread调度实战：紧凑装箱、推理容灾打散与权重协同"
url: "https://johng.cn/ai/thousand-gpu-cluster/binpack-vs-spread-scheduling-for-training-and-inference"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/binpack-vs-spread-scheduling-for-training-and-inference.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.4 大规模批调度、拓扑感知与潮汐混部"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-11"
description: "全集群一刀切节点打分极易顾此失彼：单卡训练若打散会打碎八卡整机卡死成组大作业，在线推理若装箱同机又会引爆宕机团灭与带宽争抢。对比训紧推散机理，拆解Volcano装箱公式、双层推理打散约束与共池权重调优实战。"
keywords: ["千卡集群实战", "Binpack调度", "紧密装箱算法", "Spread均匀打散", "算力碎片治理", "MostAllocated", "LeastAllocated", "PodTopologySpread", "podAntiAffinity", "Volcano binpack插件", "nodeorder权重", "训紧推散", "单点故障容灾", "PCIe带宽争抢", "Ubuntu 26.04 LTS"]
---

# 35 | 训推Binpack与Spread调度实战：紧凑装箱、推理容灾打散与权重协同

## 节点打分严禁一刀切：训紧推散分野

![离线碎卡任务启用Binpack紧密装箱死保八卡整机对比在线多副本推理启用Spread跨机柜打散防单机团灭与总线拥塞的场景分野](https://johng.cn/assets/images/image-8512e2cece44f370c6e25db401686440.webp)

前两篇我们搭建了“双专属保底 + 弹性混部”三池隔离边界，并打通了昼夜潮汐扩缩容与安全缩容闭环，让在线推理与离线训练得以在同一套`Volcano`调度底座上按需双向流动。但当一个工作负载通过三道污点防线与硬性亲和过滤（`Predicates`）、面对池内十几台同样满足条件的八卡`GPU`候选节点时，调度器究竟该选**“已经用了`6`张卡的半满节点”**，还是选**“一张卡都没用的全新空闲节点”**？

在千卡智算集群的调度架构设计中，最致命的误区就是脱离工作负载属性，把同一种节点打分倾向“一刀切”地强推至全集群。事实上，**离线训练/开发场景天然追求紧密装箱（`Binpack / MostAllocated`），而在线推理场景天然追求均匀打散（`Spread / LeastAllocated`）**——两者的硬件拓扑诉求、容灾敏感度与单机资源争抢模型截然相反：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 440, "nodeSpacing": 18, "rankSpacing": 36, "padding": 14, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart LR
    subgraph S_Trn["<span style='white-space:nowrap'>离线训练与开发场景（启用 Binpack 紧密装箱）</span>"]
        direction TB
        T_Goal["核心诉求：优先填满半载碎卡节点<br/>死保完整 8×GPU+NVSwitch+8×RDMA 空闲整机"]
        T_Res["落位效果：8 个单卡任务集中收拢进 1 台机器<br/>腾出其余整机供多机 Gang 大作业秒级成组入驻"]
        T_Goal ==> T_Res
    end

    subgraph S_Inf["<span style='white-space:nowrap'>在线推理服务场景（启用 Spread 均匀打散）</span>"]
        direction TB
        I_Goal["核心诉求：跨宿主机与跨机柜故障域均衡平铺<br/>压缩单机宕机爆炸半径 · 分摊 PCIe/NIC 带宽"]
        I_Res["落位效果：同服务 4 副本分散驻留 4 台不同节点<br/>杜绝单点团灭并稳住线上 P99 TTFT 尾延迟"]
        I_Goal ==> I_Res
    end

    S_Trn ~~~ S_Inf
```

把这两类场景拆开细看，错配打分策略的后果触目惊心：

1. **离线训练与交互式开发场景——若不`Binpack`必陷“碎卡死局”**：
   大规模预训练与全参微调刚性依赖`8 × GPU + NVSwitch + 8 × RDMA`整机原子分配。假设池内空闲`10`台八卡服务器（共`80`张卡），若沿用`Kubernetes`默认的`LeastAllocated`（空闲优先打散）去调度`10`个单卡`Jupyter`容器或`LoRA`微调任务，调度器会把这`10`个单卡`Pod`均匀撒到`10`台机器上（每台变成已用`1`卡、剩余`7`卡）——此时集群账面明明还空着**`70`张`GPU`**，但哪怕只提交`1`个申请`1`台八卡整机的分布式训练作业，也会因凑不出任何一台完整八卡节点而永久卡死在`Pending`状态！反之，启用`Binpack`优先塞满第`1`台与第`2`台机器，即可完整保住`8`台干净的八卡重装整机；同时离线任务具备`Checkpoint`断点续训能力，单机偶发故障影响完全可控。
2. **在线推理服务场景——若误用`Binpack`必酿“团灭与毛刺双重事故”**：
   面向`7×24`实时流量的生产推理`API`（如`4`副本、每副本申请`2`张卡的`qwen-32b`服务）倘若被盲目套用`Binpack`装箱，调度器会把全部`4`个副本集中塞进同一台八卡机器，瞬间埋下两颗定时炸弹：**一是高可用容灾归零**，一旦该宿主机遭遇内核`Panic`、主板掉电或`GPU Xid`致命锁死，该服务`100%`线上可用实例当场团灭断服；**二是单机共享总线拥塞**，`4`个高并发实例的分词预处理、多级`KVCache`卸载、流式`SSE`回包会剧烈争抢同一台机器的`CPU`、`DDR5`内存通道、`PCIe`根复合体与`bond0`业务网卡带宽，推高`P99 TTFT / TPOT`尾延迟，而隔壁推理节点却在闲置空转！

结合千卡集群内四类典型细分工作负载，完整的排布策略选型对照如下：

| 细分业务工作负载场景 | 归属资源池 | 期望排布策略 | 核心底层实现机制 | 脱离场景“一刀切”错配后果 |
| :--- | :---: | :---: | :--- | :--- |
| **多机八卡预训练/全参微调** | `training` | **整机独占 + 交换机聚拢** | 整机`8`卡申请 + `Gang`成组 + 前文`HyperNode`拓扑聚拢 | 被零散单卡任务占坑后，剩几十张碎卡也永久`Pending` |
| **单卡/双卡微调、评测与`Jupyter`** | `training`与夜间`hybrid` | **`Binpack`紧密装箱** | `Volcano binpack`拉高`nvidia.com/gpu`权重紧塞半满机 | 若误用`Spread`平铺，迅速把全部八卡机打成`7`卡残局 |
| **稳态在线大模型多副本服务** | `inference` | **`Spread`均匀打散** | `topologySpreadConstraints` + `podAntiAffinity` + 空闲优先 | 若误用`Binpack`同机堆叠，单机掉电即断服且尾延迟飙升 |
| **日间溢出至混部池的弹性推理副本** | 日间`hybrid` | **池内`Spread` + 退潮优先归位** | 扩容期跨混部节点打散保容灾；退潮期配合前文`pod-deletion-cost`潮汐缩容策略优先腾空整机 | 若在混部池同机堆叠，洪峰期单机故障将重创线上总容量 |

## Volcano Binpack打分公式与在线双层打散机理

![Volcano binpack三步加权饱和度公式中20倍GPU权重主导装箱机理与在线推理跨机柜均衡、跨主机硬打散及跨服务反亲和立体防线](https://johng.cn/assets/images/image-1-e5c8fa5b469460222b8aa3af96acb9ca.webp)

要在生产环境精确驾驭“离线紧装箱、在线匀打散”的双向力度，不能只停留在“打开插件开关”，必须吃透`Volcano binpack`的加权饱和度公式，以及在线推理`PodTopologySpread`与跨服务反亲和的双层打散约束机理。

### Volcano binpack插件加权打分公式推导

在`Volcano vc-scheduler`中，当待调度`Pod`请求某项资源（如`cpu`、`memory`以及通过`binpack.resources`显式注册的扩展资源`nvidia.com/gpu`）时，`binpack`插件会模拟将该`Pod`放入候选节点后的**预计饱和度**，按三步公式计算节点装箱得分：

1. **单项资源装箱分**：`ResourceScore = ResourceWeight × (Used + Requested) / Allocatable`（若放入后超出`Allocatable`总容量则直接淘汰）；
2. **多维资源加权平均饱和度**：`AverageResourceScore = sum(ResourceScore) / sum(ResourceWeight)`，归一化为`[0, 1]`区间比例；
3. **最终插件输出总分**：`FinalNodeScore = AverageResourceScore × MaxNodeScore × binpack.weight`。

> **关键调优启示（为什么`nvidia.com/gpu`权重必须远大于`cpu`和`memory`）**：
> 如果把`binpack.cpu`、`binpack.memory`与`binpack.resources.nvidia.com/gpu`的权重全部设为默认的`1`，那么一台`CPU`已被数据预处理占掉`80%`但`8`张`GPU`全空的节点，其加权得分反而可能高于一台已用`4`张`GPU`但`CPU`很空的半满碎卡机！在智算集群中，我们将`cpu: 1`、`memory: 1`与**`nvidia.com/gpu: 20`**拉开`20`倍量级差距，令`GPU`饱和度独占`20 / (1 + 1 + 20) = 90.9%`的决定性话语权——确保调度器眼里永远“紧盯碎卡优先填满”！

### 在线推理双层打散机理：PodTopologySpread与跨服务反亲和

与离线小任务追求“往满载机里挤”正好相反，在线大模型推理服务的打散排布必须同时覆盖**“同服务多副本故障域防团灭”**与**“跨服务错峰防单机带宽热点”**两重维度：

| 打散约束维度 | 核心`Kubernetes`原语与关键参数 | 底层调度行为与生产容灾价值 |
| :--- | :--- | :--- |
| **同服务跨机柜软均衡** | `topologySpreadConstraints`（`topologyKey: topology.kubernetes.io/zone`、`maxSkew: 1`、`whenUnsatisfiable: ScheduleAnyway`） | 优先将同一服务的多个推理副本均匀分布在不同机柜/可用区，确保单机柜断电或`ToR`交换机故障时仅折损局部容量，且扩容遇局部机柜满载时不致卡死 |
| **同服务跨主机防堆叠** | `topologySpreadConstraints`（`topologyKey: kubernetes.io/hostname`、`maxSkew: 1`、`whenUnsatisfiable: DoNotSchedule`） | 硬性禁止同一在线服务的多个副本落入同一物理节点（当副本数超过可用节点数时改为`ScheduleAnyway`退化为尽量平铺），将单机宕机爆炸半径压至最低 |
| **跨在线服务软反亲和** | `podAntiAffinity`（`preferredDuringSchedulingIgnoredDuringExecution`，匹配`ai.infra/workload-type: online-inference`） | 在不同大模型服务之间主动错开物理宿主机，摊平全池的`CPU`分词预处理、`DDR5`内存通道与业务网卡吞吐水位，显著稳住高并发`P99 TTFT`尾延迟 |

## 破解共池冲突：Volcano训紧推散协同实战

![统一Volcano调度器内predicates硬过滤协同nodeorder打散子权重与binpack高GPU权重实现共池训紧推散自动分流实战](https://johng.cn/assets/images/image-2-58c5d5ce92df0caa7ef9b4475f2f99e0.webp)

当我们采用同一个`Volcano`调度器实例同时纳管离线训练、交互开发与在线推理（尤其是前文刚刚落地的`inference + hybrid + training`三池混部体系）时，会迎面撞上一个极具代表性的工程矛盾：

> **共池全局打分冲突**：为了让在线推理服务在日间洪峰扩容时能通过`Volcano Queue`在`hybrid`混部池直接触发`reclaim`回收离线借卡任务，在线`Deployment`与离线`Volcano Job`必须共用`schedulerName: volcano`。然而，**`Volcano`的`binpack`插件属于实例级全局打分器**——一旦配了高权重的`binpack`，它默认会对途经的在线推理`Pod`同样打出高装箱分，直接压倒`nodeorder`默认的空闲打散分（`leastrequested`），把同一个在线服务的多个副本错误地往同一台半满机器上硬塞！

### 双路线破局与统一调度器协同机理

生产环境按资源池耦合关系，提供两套成熟的破局方案：

1. **纯独立稳态推理池（无跨池`Reclaim`诉求）**：若某批推理服务完全驻留在独立`inference`池，直接保持默认的`schedulerName: default-scheduler`，开箱即享原生`kube-scheduler`内置的`LeastAllocated`空闲优先打分与`PodTopologySpread`均衡能力。
2. **共管`hybrid`混部池的统一`Volcano`底座（适合训推共管混部场景）**：利用`Volcano`单`Session`内**“先由`predicates`执行硬约束一票否决，再汇总`nodeorder`与`binpack`各子项加权总分”**的正交机制，实施**“调度器权重平衡 + 在线负载显式打散声明”**双端联动：
   - **当在线推理`Pod`调度时**：因其显式携带了`topologySpreadConstraints`（同服务跨机柜均衡、跨主机硬打散）与跨服务`podAntiAffinity`，`predicates`硬过滤会率先剔除已有同服务副本的机器，同时高权重的`podtopologyspread`与`podaffinity`打分主导候选排序，将副本干净利落地平铺至不同机柜与空闲主机；
   - **当离线单卡/双卡训练或`Jupyter`任务调度时**：因其未声明任何拓扑打散或反亲和规则，`podtopologyspread`与`podaffinity`两项得分为`0`，节点排序大权自动移交至高权重的`binpack`插件（`nvidia.com/gpu: 20`），精准吸向半满碎卡节点完成紧密装箱！

### Ubuntu 26.04下发协同权重配置与双场景实测验收

首先在`Ubuntu 26.04 LTS`管理端更新`volcano-scheduler-configmap`，平衡`nodeorder`（放大拓扑打散与反亲和子权重）与`binpack`（聚焦`GPU`装箱权重）：

```yaml
# volcano-scheduler-binpack-spread.yaml —— 统一 Volcano 实例内同时支撑离线紧装箱与在线硬打散
apiVersion: v1
kind: ConfigMap
metadata:
  name: volcano-scheduler-configmap
  namespace: volcano-system
data:
  volcano-scheduler.conf: |
    actions: "enqueue, allocate, preempt, reclaim, backfill"
    tiers:
      - plugins:
          - name: priority
          - name: gang
          - name: conformance
      - plugins:
          - name: overcommit
          - name: drf
          - name: predicates
          - name: capacity
            enableHierarchy: true
          - name: network-topology-aware
            arguments:
              weight: 10
          - name: nodeorder
            arguments:
              nodeorder.weight: 10
              leastrequested.weight: 1
              balancedresource.weight: 1
              nodeaffinity.weight: 3
              # 放大反亲和与拓扑打散子权重，令声明了 Spread 的在线推理服务主导选点
              podaffinity.weight: 5
              podtopologyspread.weight: 5
          - name: binpack
            arguments:
              # 对未声明打散规则的离线碎卡任务生效，20 倍 GPU 权重强力填满半载节点留出八卡整机
              binpack.weight: 5
              binpack.cpu: 1
              binpack.memory: 1
              binpack.resources: nvidia.com/gpu
              binpack.resources.nvidia.com/gpu: 20
```

接着以前文三池混部中部署的`4`副本在线推理服务`qwen-32b-online-svc`为例，为其`Deployment`模板注入双层`topologySpreadConstraints`（机柜级软均衡 + 主机级防堆叠）与跨服务软反亲和（防止多个不同大模型在线副本扎堆同一台机器争抢`PCIe / NIC`带宽）：

```yaml
# inference-spread-deployment-patch.yaml —— 在线推理多副本跨机柜/跨宿主机打散与跨服务错峰防热点
apiVersion: apps/v1
kind: Deployment
metadata:
  name: qwen-32b-online-svc
spec:
  replicas: 4
  template:
    metadata:
      labels:
        app: qwen-32b-online-svc
        ai.infra/workload-type: online-inference
    spec:
      # 1. 同服务副本打散：跨机柜（zone）均衡容灾，跨物理主机（hostname）严禁堆叠（超节点数扩容时可改 ScheduleAnyway）
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              app: qwen-32b-online-svc
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels:
              app: qwen-32b-online-svc
      affinity:
        # 2. 跨在线服务软反亲和：不同在线模型副本之间也优先错开物理机，摊平 CPU 分词与网卡吞吐水位
        podAntiAffinity:
          preferredDuringSchedulingIgnoredDuringExecution:
            - weight: 100
              podAffinityTerm:
                topologyKey: kubernetes.io/hostname
                labelSelector:
                  matchLabels:
                    ai.infra/workload-type: online-inference
```

通过两条命令即可同时验收离线装箱与在线打散效果：

```bash
# 1. 应用调度器与在线服务打散配置，验证 4 个在线推理副本均匀散落在 4 台不同推理节点上
kubectl apply -f volcano-scheduler-binpack-spread.yaml
kubectl patch deployment qwen-32b-online-svc --patch-file inference-spread-deployment-patch.yaml
kubectl get pods -l app=qwen-32b-online-svc -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName

# 2. 连续提交 4 个单机双卡（2 GPU）离线评测任务，验证全部 4 个任务被紧凑吸进同一台 8 卡训练机，其余整机零污染！
for i in 1 2 3 4; do
  kubectl run eval-2gpu-${i} --image=nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04 \
    --overrides='{"spec":{"schedulerName":"volcano","containers":[{"name":"eval","image":"nvcr.io/nvidia/cuda:13.3.1-base-ubuntu26.04","command":["sleep","300"],"resources":{"limits":{"nvidia.com/gpu":"2"}}}]}}'
done
kubectl get pods -l run -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName
```

## 总结

实现千卡集群高利用率与线上高可用的双赢，在入场选点阶段必须牢牢守住三条边界：

1. **遵循“离线训紧、在线推散”场景分工**：不满整机的离线微调、评测与`Jupyter`开发启用`Binpack`填满半载机以保留完整八卡大节点；在线推理多副本启用跨机柜、跨主机`Spread`以压缩故障爆炸半径并摊平单机总线带宽。
2. **拉大`Binpack`中`GPU`与常规标量的权重级差**：在`Volcano binpack`配置中赋予`nvidia.com/gpu`远高于`cpu / memory`的权重（如`20 : 1 : 1`），让`GPU`饱和度独占九成以上打分话语权，避免被高`CPU`水位的空卡节点误导选点。
3. **用“权重平衡 + 显式约束”化解统一调度器共池冲突**：在共用`vc-scheduler`的混部底座中，通过放大`nodeorder`内`podtopologyspread`与`podaffinity`权重配合在线负载`Spread`规则，让在线与离线负载在同一套调度引擎内各行其道。

至此，我们通过“训紧`Binpack`、推散`Spread`”的共池打分协同，守住了任务**创建入场瞬间**的防碎片与高可用防线。然而在`7×24`小时连续运转的生产现场，无论初始`Binpack`装得多紧，随着长短离线任务陆续跑完退出，整机依然会逐渐退化出满地碎卡；同时白天溢出至`hybrid`池的在线副本，即便在`inference`保底池重新空出槽位后也不会主动迁回主场。本节收官篇我们将引入运行期清道夫——**基于`Kubernetes Descheduler`的双轨受控碎片整理与重调度实战**，打通“事前装箱打散 + 事后受控重排”的完整闭环。

## 参考资料

- [Volcano Official Documentation: Binpack & Nodeorder Scoring Plugins](https://volcano.sh/en/docs/plugins/)
- [Kubernetes Official Documentation: Pod Topology Spread Constraints](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/)
- [Kubernetes Official Documentation: NodeResourcesFit Scoring Strategy (MostAllocated vs LeastAllocated)](https://kubernetes.io/docs/reference/scheduling/config/#scheduling-plugins)
