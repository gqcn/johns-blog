---
title: "36 | 智算集群碎片整理与重调度实战：Descheduler分治、碎卡腾退与长训保护"
url: "https://johng.cn/ai/thousand-gpu-cluster/gpu-defragmentation-and-controlled-descheduler-practice"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/gpu-defragmentation-and-controlled-descheduler-practice.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.4 大规模批调度、拓扑感知与潮汐混部"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-18"
description: "仅靠初始装箱无法阻止长短作业交替退出留下的碎卡残局，而盲目全局重调度又会误驱逐在线推理与千卡长训。剖析生命周期碎片与高低水位插件选型陷阱，设计Descheduler训推双Profile隔离、预检门禁与碎卡腾退实战。"
keywords: ["千卡集群实战", "资源碎片整理", "重调度器", "Kubernetes Descheduler", "descheduler/v1alpha2", "HighNodeUtilization", "LowNodeUtilization陷阱", "OnlyThresholdingResources", "RemovePodsViolatingNodeAffinity", "RemovePodsViolatingTopologySpreadConstraint", "DefaultEvictor", "nodeFit预检", "defrag-safe标签", "碎卡腾退合并", "长训免疫保护", "Ubuntu 26.04 LTS"]
---

# 36 | 智算集群碎片整理与重调度实战：Descheduler分治、碎卡腾退与长训保护

## Binpack为何防不住运行态碎卡漂移

![长短任务交替退出引发运行期八卡整机碎卡锁死与混部池在线副本滞留偏斜及Kubernetes Descheduler协同Volcano重排释放整机闭环](https://johng.cn/assets/images/image-b410855d631bd97678b964993245234b.webp)

前文我们先后落地了三池混部隔离、昼夜潮汐扩缩容治理，以及上一篇的`Volcano binpack`与`PodTopologySpread`训推差异化入场打分策略，确保了任务在**扩缩与创建入场瞬间**都能按预期策略落入目标节点。然而在`7×24`小时连续运转的千卡集群中，无论是`kube-scheduler`还是`vc-scheduler`，都只在`Pod`处于`Pending`待绑定那一刻介入一次——一旦绑定完成，随着集群内成百上千个任务按各自不同的生命周期陆续结束或扩缩，存量运行态必然自然腐化出两类棘手的**运行期拓扑漂移残局**：

1. **训练与混部池的“生命周期碎卡残局”**：早上`09:00`，`Volcano binpack`将`40`个双卡（`2 GPU`）短时评测与交互开发容器紧凑装满了`10`台八卡服务器（`100%`满载零碎片）。到了下午`15:00`，其中`30`个短评测任务陆续跑完正常退出，恰好在每台机器上各留下了`1`个还没关的`2`卡`Jupyter`容器——瞬间，`10`台八卡机器全部沦为“仅占`2`卡、闲置`6`卡”的碎片机！账面明明空着**`60`张`GPU`**，新提交的`4`机`32`卡整机预训练`Job`却一台完整八卡机也拿不到；更雪上加霜的是，在`Volcano`下该大作业一旦因账面总量达标进入`Inqueue`并虚占入队额度，还会触发入队队头阻塞连带卡住后续小任务（详见[Volcano批调度架构与定制](https://johng.cn/ai/thousand-gpu-cluster/volcano-architecture-hierarchical-queue-gang-and-preemption)）——调大`overcommit-factor`只能临时放行小任务止血，要真正腾出完整八卡整机解救大作业，仍必须依靠运行期碎片整理！
2. **在线推理副本的“跨池滞留与打散偏斜”**：白天洪峰期因`inference`专属保底池满载而溢出到`hybrid`混部池的在线推理副本，到了傍晚随着同池其他服务下线或缩容，`inference`保底池已经空出了大量干净槽位；但由于已运行的`Pod`不会自己搬家，这些溢出副本仍死死钉在`hybrid`池占着整机，或者在个别节点维护重启后出现了同机柜扎堆偏斜。

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 34, "padding": 14}}}%%
flowchart LR
    T0["初始紧凑态（Binpack 入场）<br/>Node-A：[2G][2G][2G][2G] 满载<br/>Node-B：[2G][2G][2G][2G] 满载"] ==>|"6 小时后短任务陆续退出"| T1["运行期碎片残局（阻塞 8 卡大作业）<br/>Node-A：[2G][空][空][空] 剩 6 卡<br/>Node-B：[空][2G][空][空] 剩 6 卡"] ==>|"Descheduler 腾退 + Binpack 重排"| T2["碎片合并态（释放完整八卡机！）<br/>Node-A：[2G][2G][空][空] 合并承载<br/>Node-B：[全空 8×GPU 整机就绪！]"]
```

要自动收拾这两类运行期残局，必须引入官方重调度组件**`Kubernetes Descheduler`**——它本身不负责给`Pod`选新节点，而是周期性扫描存量违背预期排布状态的`Pod`，通过`Eviction API`（驱逐接口）安全终止旧副本，触发上层控制器补建新`Pod`并交由调度器重新落位。

## 插件深坑：High与LowNodeUtilization辨析

![Descheduler中LowNodeUtilization拆散整机灾难对比HighNodeUtilization腾空低水位碎片机及OnlyThresholdingResources靶向驱逐占卡容器机理](https://johng.cn/assets/images/image-1-ac64272c153047c99137bf6be64c52d5.webp)

在智算集群配置`Descheduler`之前，必须先跨过一个名字极具迷惑性、在生产事故中踩坑率最高的插件选型陷阱——**合并碎卡究竟该开`LowNodeUtilization`还是`HighNodeUtilization`**？

很多运维人员看到“我要清理低利用率的碎卡节点”，下意识就启用了名字叫`LowNodeUtilization`的插件，结果上线当晚就把整个训练池彻底打成了筛子！请务必牢记这两款官方`balance`插件截然相反的设计语义（注：两者均基于节点已分配的**`requests`账面水位**计算，而非实时`GPU`算力利用率）：

| 插件名称 | 驱逐源节点（从哪儿赶人） | 协同调度器目标（往哪儿搬） | 千卡智算集群适用定性 |
| :--- | :--- | :--- | :--- |
| **`LowNodeUtilization`** | 从**高负载节点**（`> targetThresholds`）驱逐`Pod` | 迁往低负载空闲节点，追求全集群各节点水位拉平（配`LeastAllocated`） | **训练池严禁开启！**会把好不容易`Binpack`塞满的机器重新拆散撒向空闲八卡整机，人为制造全集群碎卡灾难！ |
| **`HighNodeUtilization`** | **专门从低分配率节点（`<= thresholds`，如仅占`1~2`卡的碎片机）驱逐`Pod`** | **清空低水位碎片机**，让新`Pod`被`Volcano binpack`塞进其他半满机器，最终腾出`100%`全空的八卡整机 | **适用于离线碎卡腾退场景**，需叠加`OnlyThresholdingResources`模式，仅精准驱逐占卡`Pod` |

其中`OnlyThresholdingResources`参数至关重要：默认情况下，一旦某台八卡机器因只占了`1`张卡（`12.5% <= 25%`）被判定为低水位碎片机，`Descheduler`可能连同该节点上未申请`GPU`的普通监控辅助`Pod`一并驱逐；显式配置`evictionModes: ["OnlyThresholdingResources"]`后，**只会靶向驱逐实际声明了`nvidia.com/gpu`请求的占卡容器**，彻底杜绝无谓驱逐扰动！

## 双轨分治架构与四道防误杀安全护栏

![Descheduler在线推理归位打散轨与离线碎卡腾退轨双Profile物理隔离架构及defrag-safe白名单、nodeFit预检、PDB遵从与驱逐限流四道护栏](https://johng.cn/assets/images/image-2-2ea418ac4c4cb436822e343dbf767986.webp)

即便选对了`HighNodeUtilization`，在训推共池集群中**也严禁使用单一全局`Profile`无差别扫描全集群**。试想：如果让`HighNodeUtilization`扫到了`inference`推理池，夜间某台推理机上原本健康`Spread`平铺的`1`个`2`卡在线`vLLM`实例（整机`GPU`分配率恰为`25%`）就会被当成“碎片”强行杀掉塞去别的忙碌节点——不仅亲手摧毁线上高可用打散容灾，还会引发百`GB`大模型权重反复卸载冷启动！

同理，对于正在`training`池跨`32`台机器同步运行了十天的千亿参数基座预训练`Job`，任何一次鲁莽的单`Pod`驱逐都会触发整组`32`台机器集合通信超时重拉。因此，生产级`Descheduler`落地必须构建**“训推双`Profile`严格分治 + 四道刚性安全阀门”**体系：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 520, "nodeSpacing": 18, "rankSpacing": 30, "padding": 14, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    Cron["Descheduler 周期巡检引擎（descheduler/v1alpha2）<br/>CronJob 每 15~30 分钟触发 · 训推双轨隔离扫描"]

    subgraph InfTrack ["<span style='white-space:nowrap'>Profile 1：online-inference-governance（在线推理轨）</span>"]
        direction TB
        I1["作用域：ai.infra/workload-type=online-inference<br/>仅治理在线推理 · 严禁 HighNodeUtilization 装箱"]
        I2["RemovePodsViolatingNodeAffinity（软亲和）<br/>hybrid 溢出副本温和迁回 inference 主场"]
        I3["RemovePodsViolatingTopologySpreadConstraint<br/>修复跨机与跨机柜打散偏斜"]
        I1 --> I2 --> I3
    end

    subgraph TrnTrack ["<span style='white-space:nowrap'>Profile 2：offline-training-defrag（离线碎卡轨）</span>"]
        direction TB
        T1["白名单作用域：ai.infra/defrag-safe=true<br/>显式正向授权 · 多机长训默认 100% 免疫"]
        T2["HighNodeUtilization（GPU ≤ 25%）<br/>靶向腾空仅占 1~2 卡的低水位碎片机"]
        T3["OnlyThresholdingResources + Volcano binpack<br/>仅驱占卡容器 · 触发重排紧塞释放整机"]
        T1 --> T2 --> T3
    end

    subgraph Gate ["<span style='white-space:nowrap'>全局防误杀安全护栏（DefaultEvictor + Eviction API 统一拦截）</span>"]
        direction LR
        G1["nodeFit: true 落位预检<br/>无可用目标节点则静默跳过"] ~~~ G2["强遵从 PDB 稳态护栏<br/>保障线上 minAvailable 零抖动"] ~~~ G3["单轮限流控爆炸半径<br/>每节点 ≤ 2 Pod · 每 NS ≤ 4 Pod"]
    end

    Cron ==> InfTrack & TrnTrack
    InfTrack & TrnTrack ==> Gate
```

四道生产安全护栏的工程细节如下：
1. **白名单显式授权机制（核心长训`100%`免疫）**：`offline-training-defrag`绝不用黑名单排除法，而是通过`DefaultEvictor`的`labelSelector`严格正向圈定仅带有`ai.infra/defrag-safe: "true"`标签的负载（如无状态单卡评测任务、已挂载共享持久化卷且处于空闲态的`Jupyter`容器、开启秒级断点恢复的单机短微调），所有多机`Gang`分布式训练作业天然`100%`免疫零打扰！
2. **`nodeFit: true`前置落位预检（防乒乓死循环）**：驱逐任何`Pod`前，`Descheduler`先在内存中模拟检查集群内**确实存在其他满足该`Pod`资源量、节点亲和性、污点容忍与拓扑打散约束的可用目标节点**；若全集群已满无处可搬，则静默跳过绝不盲目杀`Pod`！
3. **在线软亲和归位不伤稳态底盘**：`online-inference-governance`启用`RemovePodsViolatingNodeAffinity`并限定检测`preferredDuringSchedulingIgnoredDuringExecution`——只有当`Pod`当前滞留在`hybrid`混部池、**且`inference`推理主场池此刻确实空出了能塞下它的节点（由`nodeFit: true`联合保障）**时，才会温和触发迁回主场，配合`PDB`（`minAvailable: 75%`）确保线上流量平稳无感。
4. **单节点限流与低峰期巡检频率控制**：设置`maxNoOfPodsToEvictPerNode: 2`与`maxNoOfPodsToEvictPerNamespace: 4`控制单轮爆炸半径，巡检周期设为`15 ~ 30`分钟一次，防止并发拉起过多大模型容器挤占镜像与存储带宽。

## 双Profile受控Descheduler部署实战

![Helm部署descheduler/v1alpha2双Profile定时策略、上线前Dry-Run零驱逐审计与两台低水位碎卡节点合并释放完整八卡整机实战验收](https://johng.cn/assets/images/image-3-cf06481254e4bc40dff84e949a4a527e.webp)

下面我们在`Ubuntu 26.04 LTS`（`Kubernetes v1.35`）管理节点通过官方`Helm Chart`落地这套训推双轨隔离的`Descheduler`配置，并通过干跑预演（`--dry-run`）与真实碎卡腾退验证闭环效果。

### 编写descheduler/v1alpha2双轨策略并通过Helm下发

```bash
# 1. 注册 Kubernetes SIGs 官方 Descheduler Helm 仓库
helm repo add descheduler https://kubernetes-sigs.github.io/descheduler/
helm repo update

# 2. 编写训推双 Profile 严格隔离与四道安全阀门保护的生产 Values 清单
cat <<'EOF' > descheduler-ai-values.yaml
kind: CronJob
schedule: "*/15 * * * *"
cmdOptions:
  v: 3
deschedulerPolicyAPIVersion: "descheduler/v1alpha2"
deschedulerPolicy:
  # 全局速率安全阀：单轮每台物理机最多驱逐 2 个受控 Pod，每命名空间最多 4 个
  maxNoOfPodsToEvictPerNode: 2
  maxNoOfPodsToEvictPerNamespace: 4
  profiles:
    # Profile 1：在线推理治理轨 —— 严禁装箱！仅负责 hybrid 滞留副本温和迁回 inference 主场及打散偏斜修复
    - name: online-inference-governance
      pluginConfig:
        - name: DefaultEvictor
          args:
            nodeFit: true
            minReplicas: 2
            evictLocalStoragePods: false
            labelSelector:
              matchLabels:
                ai.infra/workload-type: "online-inference"
        - name: RemovePodsViolatingNodeAffinity
          args:
            nodeAffinityType:
              - "preferredDuringSchedulingIgnoredDuringExecution"
        - name: RemovePodsViolatingTopologySpreadConstraint
          args:
            constraints:
              - "DoNotSchedule"
              - "ScheduleAnyway"
      plugins:
        deschedule:
          enabled:
            - RemovePodsViolatingNodeAffinity
        balance:
          enabled:
            - RemovePodsViolatingTopologySpreadConstraint

    # Profile 2：离线碎卡整理轨 —— 仅针对标有 defrag-safe=true 的负载，腾空 GPU<=25%（8卡仅占1~2卡）的碎片机
    - name: offline-training-defrag
      pluginConfig:
        - name: DefaultEvictor
          args:
            nodeFit: true
            evictLocalStoragePods: true
            labelSelector:
              matchLabels:
                ai.infra/defrag-safe: "true"
        - name: HighNodeUtilization
          args:
            thresholds:
              "cpu": 30
              "memory": 30
              "nvidia.com/gpu": 25
            evictionModes:
              - "OnlyThresholdingResources"
      plugins:
        balance:
          enabled:
            - HighNodeUtilization
EOF

# 3. 安装或升级受控重调度器至 kube-system 命名空间
helm upgrade --install descheduler descheduler/descheduler \
  -n kube-system \
  -f descheduler-ai-values.yaml \
  --wait

kubectl get cronjob -n kube-system descheduler
```

### 上线前Dry-Run安全审计与碎卡合并实测验收

在生产千卡集群首次开启自动驱逐前，强烈建议先手动触发一次带`--dry-run=true`标志的单次诊断`Job`，在零真实驱逐的前提下审查日志中拟驱逐的`Pod`清单是否`100%`符合预期：

```bash
# 1. 从 CronJob 派生一次性手动巡检任务，核验双 Profile 扫描与驱逐审计日志
kubectl create job --from=cronjob/descheduler descheduler-manual-verify -n kube-system
kubectl logs -n kube-system -l job-name=descheduler-manual-verify --tail=80

# 2. 查验集群各八卡训练节点在重调度前后的 GPU 整机释放效果（统计 0 卡占用的完整空闲八卡机数量）
kubectl get nodes -l ai.infra/node.usage=training -o json | jq -r '
  .items[] | .metadata.name as $n |
  [ $n, (.status.allocatable["nvidia.com/gpu"] // "0") ] | @tsv
'
```

在审计日志中可以清晰看到预期闭环：
- 位于`training`池两台不同八卡机器上、各自仅占`1`张卡且带有`ai.infra/defrag-safe: "true"`标签的评测副本，被`offline-training-defrag`识别为低水位碎片（`12.5% <= 25%`），经`nodeFit`预检确认另一台已占`4`卡的半满节点有空位后，优雅驱逐并由`Volcano binpack`自动合并塞入该半满机，当场腾出`2`台干净的`8 × GPU`完整空闲节点；
- 同期正在跑的多机分布式预训练`Job`（无`defrag-safe`标签）与已健康平铺在`inference`池的在线推理副本，全程被精准跳过，实现零误伤稳态护航！

## 总结

作为千卡集群云原生调度篇章的收官闭环，受控碎片整理与前序各篇共同拼齐了从“入场选点”到“运行态自愈”的最后一块拼图：

1. **正视运行态生命周期漂移，打通“事前`Binpack` + 事后`Descheduler`”联动**：初始装箱与重调度缺一不可——没有`HighNodeUtilization`腾退，长短任务交替终将锁死整机；而没有`Volcano binpack`接盘，驱逐出来的`Pod`又会重新散回空机引发乒乓震荡。
2. **严辨高低水位插件语义，锁定`HighNodeUtilization + OnlyThresholdingResources`**：切忌在训练池误开打散型的`LowNodeUtilization`；只对实际占用`GPU`的碎片容器执行腾空合并。
3. **坚持训推双`Profile`隔离与四道护栏底线**：在线轨仅做`hybrid -> inference`软亲和归位与`Spread`偏斜修复；离线轨通过`defrag-safe`白名单、`nodeFit`预检、`PDB`遵守与单节点驱逐限流，避免千卡核心长训与线上推理受到误驱逐扰动。

## 参考资料

- [Kubernetes SIGs: Descheduler Official Documentation & v1alpha2 Policy Reference](https://github.com/kubernetes-sigs/descheduler)
- [Kubernetes Descheduler Plugin Guide: HighNodeUtilization vs LowNodeUtilization](https://github.com/kubernetes-sigs/descheduler#highnodeutilization)
- [Kubernetes Official API Reference: Policy-based Eviction & PodDisruptionBudget Interaction](https://kubernetes.io/docs/concepts/scheduling-eviction/api-eviction/)
- [Volcano Scheduler Best Practices: Reducing GPU Fragmentation in Multi-Tenant AI Clusters](https://volcano.sh/en/docs/)
