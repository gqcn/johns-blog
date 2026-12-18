---
title: "34 | 在线推理与离线训练潮汐调度治理：分时段容量护栏、自研潮汐控制器与安全缩容控制"
url: "https://johng.cn/ai/thousand-gpu-cluster/tidal-scheduling-governance-autoscaler-and-scale-down-control"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/tidal-scheduling-governance-autoscaler-and-scale-down-control.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 四、云原生化：智算集群搭建、虚拟化与算力调度 / 4.4 大规模批调度、拓扑感知与潮汐混部"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-03"
updated: "2026-12-15"
description: "潮汐调度真正难点不在底层插件而在服务治理，且原生HPA因被动滞后与静态上下限难以扛住大模型分钟级冷启动。阐述分时段副本护栏、推理平台自定义潮汐控制器与监控调优闭环，并结合删除成本源码实现优先回收混部池的安全缩容。"
keywords: ["千卡集群实战", "潮汐调度", "推理服务治理", "分时段扩缩容", "minReplicas与maxReplicas", "Kubernetes HPA局限", "大模型冷启动", "自定义潮汐控制器", "Tidal Autoscaler", "vLLM队列监控", "KVCache水位指标", "在线安全缩容", "pod-deletion-cost", "ActivePodsWithRanks", "PodDisruptionBudget", "FinOps分时计费", "Ubuntu 26.04 LTS"]
---

# 34 | 在线推理与离线训练潮汐调度治理：分时段容量护栏、自研潮汐控制器与安全缩容控制

## 为什么潮汐调度的真难点在服务治理

![异构业务反向错峰潮汐波形、大模型分钟级冷启动引发的囤卡防御心理以及四类典型在线服务一服一策分时段容量护栏基线](https://johng.cn/assets/images/image-d2eace402e0aec5014d32e5f11919f87.webp)

上一篇我们用三池污点、软硬节点亲和与`Volcano Reclaim`铺好了在线推理与离线训练双向流动的底层轨道。但在千卡智算集群的真实落地中，必须直面一条极其关键的工程定律：**潮汐调度的真正拦路虎从来不在于底层调度插件，而在于面向业务侧精细化的“在线服务容量治理”**。

底层污点亲和、跨队列抢占与缩容排序本质上都是平台侧只需构建一次的确定性底座——它们只负责回答**“副本扩出来往哪儿放、缩回去先删谁”**；而真正决定每晚能否实打实从`hybrid`混部池腾出数百张`GPU`卡的命门，在于**针对集群内数十上百个业务形态迥异的在线推理服务，分不同时间段科学核定最小保底副本（`minReplicas`）与最大弹性上限（`maxReplicas`），并在日常运营中结合监控画像持续灵活校准**。

之所以服务容量治理远比写调度规则棘手，是因为它直接横跨业务作息异构、物理冷启动瓶颈与跨团队权责博弈三大非标难题：

1. **业务潮汐曲线高度异构，严禁“全集群一刀切”作息表**：同一座智算中心内往往混跑着峰谷完全错位乃至昼夜颠倒的服务——企业内部代码补全与办公助手呈典型工作日“早九晚七”双驼峰，深夜`22:00`后及周末跌破峰值`5%`；对外`C`端情感陪伴与泛娱乐应用反而在晚黄金档（`19:30 ~ 次日 01:00`）迎来最高洪峰；出海跨时区商业`API`在北京时间凌晨（`00:00 ~ 08:00`）恰逢欧美白天主峰；准实时审核与报表提取又常在凌晨批处理窗口脉冲式冲高。粗暴套用全局统一的定时缩容时间点必然引发晚高峰或海外业务雪崩，必须按**“一服一策”**建立独立分时段容量台账。
2. **大模型分钟级冷启动倒逼业务团队“囤卡防御心理”**：不同于秒级拉起的常规微服务，`32B / 72B / 671B`级大模型扩容需依次经历`hybrid`池离线任务抢占退出、数十至数百`GB`权重加载入显存、`CUDA Graph`捕获编译与引擎预热，端到端冷启动动辄耗时**`2 ~ 8`分钟**。若完全依赖洪峰杀到后的被动指标扩容，早高峰陡峭爬坡期的线上请求早已因排队积压打穿`TTFT`（首字延迟）红线；业务负责人一旦吃过一次超时事故的亏，就会把副本数全天焊死在最高峰值（`minReplicas = maxReplicas`），令底层混部调度器彻底沦为“无卡可退”的摆设。
3. **业务流量随运营周期持续漂移，静态配额极易失准**：随着大促投流、版本改版、法定节假日调休与日活自然增长，上月核定的静态上下限很快就会偏离真实水位——定高了造成夜间混部卡长期空转，定低了则在突发流量脉冲时因触顶限死而触发线上故障。

面向四类典型在线大模型服务画像的分时段`[minReplicas, maxReplicas]`治理基线对照如下：

| 业务服务画像 | 典型流量波峰与波谷规律 | 主峰时段`[min, max]` | 平峰过渡`[min, max]` | 低谷/假日`[min, max]` | 核心服务治理准则 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **内部研发/办公助手** | 工作日`09:00~19:00`双峰；夜间与周末极低 | `[6, 12]` | `[4, 8]` | `[2, 4]` | 早高峰提前`25min`抬高`min`预热；严格区分工作日与法定节假日日历 |
| **对外`C`端泛娱乐交互** | 晚间`19:30~01:00`主峰；清晨`03:00~09:00`低谷 | `[8, 16]` | `[4, 10]` | `[2, 6]` | 退潮窗口顺延至凌晨`01:30`后，严防晚黄金档尾部流量被腰斩 |
| **出海跨时区商业`API`** | 北京时间`22:00~次日08:00`主峰；日间平缓 | `[6, 14]` | `[4, 8]` | `[3, 6]` | 与国内日间服务形成天然昼夜反向错峰，顺畅承接国内退出的`hybrid`卡 |
| **准实时审核/风控调用** | 全天脉冲式毛刺，偶发上游业务批量灌入 | `[4, 12]` | `[3, 10]` | `[2, 8]` | 低谷期仍保留充足`max`弹性空间抗脉冲，缩容冷却观察窗拉长至`10min+` |

## 原生Kubernetes HPA为何难胜任潮汐调度

![原生Kubernetes HPA被动滞后、静态护栏、显存指标失真与池盲区四大结构性硬伤及三套大模型弹性控制技术路线对比](https://johng.cn/assets/images/image-2-cb53322edca6661608f28114281de1d1.webp)

面对上述分时段容量管控诉求，最容易想到的捷径是直接挂载`Kubernetes`内置的`HPA`（`HorizontalPodAutoscaler`，`autoscaling/v2`）。然而在生产千卡智算场景下，**纯原生`HPA`存在四道结构性硬伤，无法独立扛起大模型潮汐混部大旗**：

1. **纯“事后被动反应式”机制，缺失日历时间维度，扛不住分钟级冷启动**：原生`HPA`默认每`15s`轮询一次指标，按`期望副本 = ceil[当前副本 × (当前指标 / 目标阈值)]`滞后计算。它内部毫无时间窗、工作日或节假日概念，无法在`08:35`提前拉起实例完成百`GB`权重预热，等`09:00`洪峰冲垮网关队列才开始抢占扩容为时已晚。
2. **全局只能写死单一静态`[minReplicas, maxReplicas]`，无法随潮汐切换护栏**：若将`minReplicas`设低（如`2`）以便夜间退卡，白天午休短暂流量回落就可能误触发缩容，导致下午反复冷启动抖动；若将`minReplicas`设高（如`6`）保日间体验，半夜副本又被死死卡在`6`退不出去。同理，静态偏高的`maxReplicas`也无法在凌晨收紧防线，难以阻止异常爬虫半夜抢光离线训练卡。
3. **默认资源指标对推理引擎完全失真，多组件拼装易发双写打架**：`vLLM`、`SGLang`启动即预分配`90%`显存池且开启`CUDA Graph`高频轮询，令原生`CPU / Memory / 显存占用`指标彻底失去弹性参考价值；若强行外挂`Prometheus Adapter`再拼装开源`CronHPA`，一旦配置不当让两者同时写`Deployment.spec.replicas`，极易引发两个控制器互相覆盖的震荡事故。
4. **对三池拓扑与缩容删除成本（`pod-deletion-cost`）完全失明**：原生`HPA`只管粗暴改写`scale`副本总数，根本不关心哪些`Pod`在`inference`池、哪些在`hybrid`池，在异步事件延迟窗口内直接下调副本极易误杀`inference`专属保底池里的核心实例！

三种弹性控制技术路线的能力边界对比如下：

| 弹性控制方案 | 分时段`[min, max]`动态护栏 | 推理引擎真实拥塞感知 | 混部缩容安全门禁 | 工程复杂度与生产选型定位 |
| :--- | :---: | :---: | :---: | :--- |
| **纯原生`Kubernetes HPA`** | ❌ 不支持（全局固定单组上下限） | ⚠️ 需额外部署`Prometheus Adapter` | ❌ 无池感知，易发误杀竞态 | **不可独立用于潮汐混部**，仅适合流量平缓且秒级启动的极小模型 |
| **开源拼装（`CronHPA + KEDA`）** | ⚠️ 需配置`Cron`靶向改写`ScaledObject`边界 | ✅ `KEDA`原生直连`Prometheus`查询 | ❌ 与删除成本标记相互割裂 | **适合中小规模过渡验证**，多`CRD`分散维护，缺乏节假日日历与缩容门禁闭环 |
| **推理平台自研潮汐控制器** | ✅ 原生内置多日历分时段与`TTL`豁免锁 | ✅ 直连引擎排队深度与`KVCache`水位 | ✅ **缩容前强同步删除成本再改副本** | **适合中大规模训推混部平台**，单控制器一体化打通“容量治理 + 实时弹性 + 精准退场”，但需投入一定研发维护成本 |

## 推理平台自定义潮汐控制器设计与监控校准闭环

![推理平台自研潮汐控制器四步调谐状态机、vLLM等待队列与KVCache水位快扩慢缩机制及监控校准联动FinOps计费激励闭环](https://johng.cn/assets/images/image-3-c86d37f6c04e0e69299c1dcc80ab0b7f.webp)

厘清底层算力调度层与上层业务平台的职责边界后，面向具体在线服务的分时段容量表、节假日日历切换与引擎指标扩缩决策，**在架构上应收敛为上层“分布式推理平台”的核心自研组件（`Tidal Autoscaler`）**，直接接管工作负载的`scale`子资源（不再挂载原生`HPA`以彻底消除双写冲突），按以下四步调谐状态机运转：

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 380, "nodeSpacing": 18, "rankSpacing": 34, "padding": 14}}}%%
flowchart LR
    G1["① 日历与分时段护栏解析<br/>匹配工作日/节假日模板与 TTL 锁<br/>算出当前生效 [minReplicas, maxReplicas]"]
    G2["② 推理引擎拥塞弹性计算<br/>采集排队请求数与 KVCache 水位<br/>在当前上下限内秒级快扩、冷却慢缩"]
    G3["③ 缩容前删除成本同步门禁<br/>若目标副本下调，先核验在跑 Pod<br/>确保 hybrid=-100 删除成本已就位"]
    G4["④ 安全下发副本与遥测沉淀<br/>更新 scale 子资源精准腾空混部池<br/>回传真实水位驱动周度治理调优"]

    G1 ==>|"框定动态护栏"| G2
    G2 ==>|"触发缩容预检"| G3
    G3 ==>|"零竞态改写副本"| G4
    G4 -.->|"监控画像反馈校准"| G1
```

整套平台层治理体系围绕“控制器三大机制 + 监控校准三大抓手”形成长效运营闭环：
- **多日历时间窗`[min, max]`与带`TTL`临时锁**：为每个服务维护工作日预热窗、高峰窗、平峰窗及节假日低谷窗，并为大促或压测提供带倒计时自动过期的**临时保底豁免锁**（到期自动恢复日常潮汐，杜绝人工调大副本后遗忘退卡）；同时`CI/CD`日常发版忽略静态`replicas`字段以防覆盖动态水位。
- **引擎拥塞指标直连与“快扩慢缩”非对称防抖**：摒弃失真的硬件利用率，直接采集`vLLM`、`SGLang`暴露的**等待队列深度（`num_requests_waiting`）**与**分页`KVCache`占用率（`gpu_cache_usage_perc`）**在当前`[min, max]`护栏内实时寻优；扩容秒级响应，缩容强制要求连续`5 ~ 10`分钟低于阈值才步进下调，避免短暂空隙反复重载百`GB`权重。
- **全链路监控驱动的常态化校准与`FinOps`激励**：① 盯紧早晚窗口交界处的`P99 TTFT`毛刺与缩容后二次扩容反弹率，动态前移预热提前量或顺延退潮窗口；② 周度巡检夜间`gpu_cache_usage_perc < 10%`却锁高保底的“僵尸囤卡”服务，按`历史同时段 P99 负载 × 1.3`自动推送调优单；③ 将`Pod × GPU × 小时`挂钩部门`FinOps`账单，夜间主动配合退卡即免收该时段推理卡时费，从考核根源激发业务方主动治理水位！

*(注：关于推理业务控制面融合日历潮汐护栏、等待队列/`KV`双水位弹性决策与`SSE`无损排水选组的`Go`参考代码实现，详见后续[在线推理弹性伸缩、灰度发布与自愈](https://johng.cn/ai/thousand-gpu-cluster/inference-autoscaling-canary-release-and-self-healing)专章。)*

## 在线服务安全缩容控制：确保100%先退混部池

![ReplicaSet缩容ActivePodsWithRanks五级排序阶梯、基于pod-deletion-cost优先清空混部池副本机理及preStop与PDB无损退潮防护](https://johng.cn/assets/images/image-1-fd2e9b4903c19abdcaf76ba5ff83160d.webp)

当晚间退潮时刻到来（如`23:00`），自定义潮汐控制器准备将白天扩至`8`副本的`qwen-32b-online-svc`缩回`4`个保底副本时，为什么前文状态机第`③`步死死卡住一道“删除成本同步门禁”？原因就在于原生`Kubernetes ReplicaSet`控制器中潜伏着一个致命的**池盲区**：

> **缩容盲区还原**：假设当前`4`个老副本跑在`inference`专属保底池，`4`个白天扩容副本跑在`hybrid`混部池。晚间缩掉`4`个副本时，核心目标是**优先删空`hybrid`池里的那`4`个副本，把整台`hybrid`机器腾空交还给夜间离线训练**。但原生`ReplicaSet`根本不认识节点上的`ai.infra/node.usage`标签——一旦因节点密度或创建时间把`inference`池实例误删、反而把在线副本留在`hybrid`池里，整晚的潮汐借卡就会落空。

### 剖析ActivePodsWithRanks源码与pod-deletion-cost抓手

翻开`Kubernetes kube-controller-manager`负责`ReplicaSet`缩容挑拣的`ActivePodsWithRanks.Less`（`pkg/controller/controller_utils.go`）源码，控制器在裁决“先删哪个`Pod`”时严格按以下阶梯从先到后比对：

1. **未绑定节点（`Unassigned`）**最先被删；
2. **`Pending`阶段**优先于`Unknown`，再优先于`Running`；
3. **未就绪（`Not Ready`）**优先于已`Ready`；
4. **`controller.kubernetes.io/pod-deletion-cost`注解整数值越低，越优先被删除**（`int32`范围，默认值为`0`，注意不可带`+`号或前导零）！
5. 前四项完全平手时，才继续比对同节点副本密度、`Ready`持续时长、重启次数与创建时间。

第`4`条规则正是解决混部缩容盲区的原生控制机制。只要在`Pod`绑定节点后（以及任何缩容动作触发前），自动为落在`inference`专属池的副本打上高正分**`pod-deletion-cost: "1000"`**，为落在`hybrid`混部池的副本打上负低分**`pod-deletion-cost: "-100"`**，无论手动改副本还是控制器自动缩容，`ReplicaSet`都会按排序规则**优先清空`hybrid`混部池内的全部溢出副本**，避免误删`inference`保底池实例。

### Ubuntu 26.04实操删除成本同步、优雅排空与PDB保护

要让线上缩容同时做到**“删得准（先退`hybrid`）”**与**“零报错（在途流式`Token`不断流）”**，生产环境需组合三道防护：① `pod-deletion-cost`分池标记；② 容器`preStop`钩子休眠`10~15s`等待网关摘除`Endpoint`并排空在途生成请求（配合充足的`terminationGracePeriodSeconds`）；③ 配套`PodDisruptionBudget`（`PDB`）锁死最低在线可用比例。

下面我们在`Ubuntu 26.04 LTS`管理端完整实操这一安全缩容演练闭环：

```bash
# 1. 为在线推理服务配置 PodDisruptionBudget，硬性锁定任何自愿驱逐时刻至少保留 75% 就绪实例
cat <<'EOF' | kubectl apply -f -
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: qwen-32b-online-pdb
spec:
  minAvailable: "75%"
  selector:
    matchLabels:
      app: qwen-32b-online-svc
EOF

# 2. 按各在线副本实际落位的节点池标签，精准写入删除成本（hybrid=-100 优先退场，inference=1000 锁死保留）
kubectl get pods -l app=qwen-32b-online-svc -o json | jq -r '
  .items[] | select(.spec.nodeName != null) | "\(.metadata.name) \(.spec.nodeName)"
' | while read -r POD_NAME NODE_NAME; do
  POOL=$(kubectl get node "${NODE_NAME}" -o jsonpath='{.metadata.labels.ai\.infra/node\.usage}')
  COST=$([[ "${POOL}" == "hybrid" ]] && echo "-100" || echo "1000")
  kubectl annotate pod "${POD_NAME}" controller.kubernetes.io/pod-deletion-cost="${COST}" --overwrite
  echo "已同步 ${POD_NAME} (所在池: ${POOL}) -> pod-deletion-cost=${COST}"
done

# 3. 触发晚间潮汐缩容（8 副本 -> 4 副本），核验留存的 4 个副本 100% 位于 inference 专属保底池！
kubectl scale deployment qwen-32b-online-svc --replicas=4
kubectl get pods -l app=qwen-32b-online-svc \
  -o custom-columns=POD:.metadata.name,STATUS:.status.phase,NODE:.spec.nodeName,COST:.metadata.annotations.controller\\.kubernetes\\.io/pod-deletion-cost
```

:::info 延伸阅读
若需查阅常驻监听`Pod`绑定事件毫秒级自动打`pod-deletion-cost`的`Go Controller`完整源码及`Deployment`滚动更新缩容排序剖析，可参考站内专文[混部调度中如何控制在线服务的缩容逻辑](https://johng.cn/ai/hybrid-scheduling-scale-down-control)。
:::

## 总结

打赢在线推理与离线训练的昼夜潮汐战役，靠的是上层服务治理与底层精准退场机制的严丝合缝咬合：

1. **建立“一服一策”分时段容量台账与`FinOps`激励**：摒弃全集群统一作息表与静态锁死峰值的粗放管理，按业务真实峰谷规律核定分时段`[minReplicas, maxReplicas]`，并用卡时计费减免机制引导业务团队主动释放夜间闲置冗余。
2. **在推理平台层构建自定义潮汐控制器突破原生`HPA`天花板**：融合工作日/节假日多日历时间窗提前预热、引擎原生排队与`KVCache`水位秒级快扩冷却慢缩，彻底化解大模型分钟级冷启动与指标失真难题。
3. **用`pod-deletion-cost`强同步门禁加`preStop + PDB`守住无损退潮红线**：缩容前强制完成`hybrid = -100`与`inference = 1000`成本对齐，确保夜间缩容`100%`优先腾空混部池整机且在途线上请求零中断。

打通了三池潮汐隔离边界与昼夜安全缩容闭环后，在线推理与离线训练终于能够在同一套千卡`Volcano`底座上井然有序地跨池流动。但紧接着一个更隐蔽的选点矛盾便会浮出水面：**当离线碎卡任务与在线多副本推理共用同一个`Volcano`调度器实例时，离线侧需要`Binpack`紧密装箱以死保八卡整机，在线侧却需要`Spread`跨机柜均匀打散以防单机团灭——如何在同一调度引擎内让两种截然相反的打分倾向各行其道**？下一篇我们将深入拆解事前入场排布的核心法则：**训推差异化`Binpack`与`Spread`调度实战**。

## 参考资料

- [Kubernetes Official Documentation: Horizontal Pod Autoscaling (autoscaling/v2) Walkthrough](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/)
- [Kubernetes Official Reference: Pod Deletion Cost (controller.kubernetes.io/pod-deletion-cost)](https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/#pod-deletion-cost)
- [Kubernetes Source Code: ActivePodsWithRanks Deletion Sorting Logic](https://github.com/kubernetes/kubernetes/blob/master/pkg/controller/controller_utils.go)
- [Kubernetes Official Documentation: Specifying a Disruption Budget for Your Application (PDB)](https://kubernetes.io/docs/tasks/run-application/configure-pdb/)
- [vLLM Production Metrics Guide: Monitoring Request Waiting Queue & GPU KV Cache Usage](https://docs.vllm.ai/en/latest/serving/metrics.html)
