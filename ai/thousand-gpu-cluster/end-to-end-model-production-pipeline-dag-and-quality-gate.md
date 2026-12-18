---
title: "56 | 端到端模型生产流水线（Pipeline）：语料衔接、微调对齐与评测准入"
url: "https://johng.cn/ai/thousand-gpu-cluster/end-to-end-model-production-pipeline-dag-and-quality-gate"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/end-to-end-model-production-pipeline-dag-and-quality-gate.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.5 开发训练平台与模型流水线建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-17"
description: "手工串行衔接语料、微调对齐与评测易致夜间算力空窗与失血缘入库。循序对比重型开源引擎、嵌入式库与控制面轻量自研方案的成本收益，落地内置DAG状态机、极简YAML契约、零拷贝断点续跑与独立评测门禁，并给出Go核心参考实现。"
keywords: ["千卡集群实战", "模型自动化流水线", "Pipeline编排引擎", "DAG工作流", "轻量自研状态机", "Reconciler对账引擎", "声明式YAML编排", "Argo Workflows", "Kubeflow Pipelines", "Apache Airflow", "go-workflows", "语料快照校验", "监督微调SFT", "强化学习对齐", "自动化基准评测", "lm-evaluation-harness", "质量门禁核验", "模型制品交接", "血缘可追溯", "LoRA合并", "共享网盘零拷贝", "断点续跑", "Ubuntu 26.04实践"]
---

# 56 | 端到端模型生产流水线（Pipeline）：语料衔接、微调对齐与评测准入

## 手工串行痛点与引擎选型对比

![大模型长周期生产演进痛点、五类工作流编排路线对比与轻量自研选型：手工串行三大顽疾及Kubeflow Pipelines、Apache Airflow、Argo Workflows、Go嵌入式库与控制面内置轻量DAG状态机成本收益边界](https://johng.cn/assets/images/image-54100a09f0af0d32898095871edbfd73.webp)

在前面的文章中，我们已经逐一建成了同步预训练与微调、强化学习异构后训练、作业排障诊断、实验跟踪复现以及运行期资源治理与止损模块。然而在真实的企业大模型量产迭代中，**一颗生产可用模型的交付从来不是单次训练作业的终点，而是一条横跨就绪语料核验、继续预训练、监督微调（`SFT`）、强化学习对齐（`GRPO / RLHF`）直至多维基准核验与定稿入库的长周期演进链路**。

若缺乏标准化的端到端模型生产流水线（大仓`apps/backend/internal/service/pipeline`模块），完全依赖算法工程师人工盯盘串行触发各个环节，很快就会暴露三大工程顽疾：

- **夜间跨阶段衔接空窗造成严重算力闲置**：`SFT`微调往往在凌晨`02:00`跑完退出，而负责拉起下一棒`GRPO`对齐与跑基准评测的工程师要到次日上午`10:00`才上班——中间`8`小时宝贵的整机算力窗口白白空置，大幅拉长模型迭代周期；
- **大体积中间产物重复搬运与路径错传**：阶段间若靠人工复制数百`GB`的`Checkpoint`目录或手抄配置路径，不仅在存储侧制造海量冗余读写，还极易把上一轮旧权重误传给下游对齐或评测脚本；
- **缺乏刚性自动化质量门禁（`Quality Gate`）放任退化模型入库**：领域微调提升了垂类任务得分，却可能引发通用逻辑退化（灾难性遗忘）或安全拒答护栏失守；无自动门禁拦截直接入库，会将质量与合规风险传导至在线服务。

### 五类编排架构路线解析

谈到构建模型生产`DAG`（有向无环图）编排底座，很多团队的第一反应是直接引入一套成熟的开源工作流引擎。然而在架构选型中，**方案本身越“通用”、往往意味着引入的部署依赖、状态同步链路与长期运维复杂度越高**。下面我们按照**“重型专用套件 → 传统数仓调度 → 云原生独立引擎 → `Go`进程内嵌入式库 → 控制面内置轻量自研状态机”**的轻量化梯度，循序拆解五类架构路线的真实成本与边界。

#### Kubeflow Pipelines专用机器学习流水线架构

采用[`Kubeflow`](https://github.com/kubeflow/kubeflow)生态内的[`Kubeflow Pipelines`](https://github.com/kubeflow/pipelines)（`KFP v2`），用户使用专属`Python @dsl.pipeline`装饰器编写步骤组件并编译为中间`IR YAML`提交运行：

- **架构特点**：内置机器学习元数据（`MLMD`）视图，对纯`Python`单机数据与算法脚本较友好；但整套控制面强耦合`MySQL`、[`MinIO`](https://github.com/minio/minio)与`Argo`等多套外围有状态与控制组件，专属`Python DSL`对直接编排外部异构`Kubernetes CRD`（如联动[`Volcano`](https://github.com/volcano-sh/volcano)队列的`VolcanoJob`与[`RayJob`](https://github.com/kuberay-project/kuberay)）链路冗长，且多集群隔离与现有业务权限体系难以无损打通。
- **适用场景**：**已全套运维`Kubeflow`单体生态、且流水线内以单容器轻量`Python`脚本步骤为主的小型算法团队**。

#### Apache Airflow传统调度器架构

利用数据工程领域普及度高的[`Apache Airflow`](https://github.com/apache/airflow)（通过`KubernetesPodOperator`）按拓扑或日度计划触发容器作业：

- **架构特点**：外部数仓连接器生态丰富，擅长海量碎片任务的离线`ETL`定时批调度；但需独立部署`Scheduler / Triggerer / DAG Processor / Metadata DB`多套组件，并非面向智算集群分布式作业设计，轮询长周期`CRD`状态时传感器开销较高，也缺乏共享存储卷与算力队列的原生协同。
- **适用场景**：**上游离线数据湖定时采集与数仓`ETL`调度（适合作为向数据处理平台投递原始语料的上游系统，而非训推平台内的模型生产编排器）**。

#### Argo Workflows云原生DAG引擎架构

引入`CNCF`毕业级云原生工作流引擎[`Argo Workflows`](https://github.com/argoproj/argo-workflows)（`argoproj.io/v1alpha1`），通过原生`resource`模板直接声明式下发并监听`VolcanoJob`、`RayJob`等自定义资源，并原生支持扇出并发（`Fan-Out`）、扇入汇总（`Fan-In`）与`setOwnerReference`级联回收：

- **架构特点**：在三类外部开源引擎中，`Argo Workflows`对云原生算子生态契合度最高，且单`Controller`架构比`KFP`与`Airflow`轻得多。**但当平台已经自研了功能完备的`Go`业务控制面（具备统一多集群纳管、队列防碎片、`5D`显存预检、五道安全基线与独立评测模块）时，引入`Argo Workflows`会暴露出三类隐蔽却现实的工程摩擦**：
  - **两层控制面割裂与业务护栏绕行**：若让`Argo`经`resource`模板直接渲染原始`VolcanoJob / RayJob`清单，会绕开控制面`training`模块沉淀的队列防碎片守卫、`5D`显存预检、基线注入与实验血缘（规则被迫维护两份）；若改成在`Argo`内启动胶水容器反向调用`platform-cli`回调控制面，又会形成“控制面写`Argo CRD` → `Argo`起`Pod` → `Pod`再回调控制面 → 控制面再写`VolcanoJob`”的迂回闭环；
  - **单集群视角与多集群生产编排冲突**：`Argo Workflows`本质是单集群控制器；在多集群纳管架构下（例如在专有`RDMA`集群`A`跑多机微调，在混部或评测集群`B`跑基准与`Goodput`压测），单集群`Argo`难以直接跨越集群边界编排子作业；
  - **不可忽视的长期集群运维债**：每个纳管数据面集群都需额外部署与升级大体积`Workflow CRD`、维护控制器`RBAC`与归档清理，控制面还需维护多集群`Workflow Informer`并解析较为琐碎的`status.nodes`树结构做状态回写。
- **适用场景**：**尚未建设自研训练与评测控制面的纯`Kubernetes`团队，或业务强烈要求开放算法人员自由编写任意自定义容器脚本、`withParam`动态扇出循环及纯单集群`GitOps`交付的开放式工作流场景**。

#### Go嵌入式工作流库与进程内编排框架定位

既然独立部署外部引擎偏重，一个很自然的过渡思路是：能否不部署额外中间件进程，直接通过`go get`在`Go`控制面内嵌入开源工作流库？业界主要有两类代表，但各有清晰边界：

- **嵌入式持久执行库（如[`go-workflows`](https://github.com/cschleiden/go-workflows)）**：可直接编译进`Go`服务端并复用既有`MySQL`，基于事件历史回放（`Durable Execution`）提供崩溃恢复、并行等待与信号唤醒能力。但该类库采用**确定性代码回放（`Deterministic Replay`）**编程范式，修改工作流代码逻辑时必须显式处理历史版本兼容（`Versioning`），更偏向开发者写死`Go`代码编排，不太契合控制台表单与算法用户自定义的声明式`YAML`模板编辑；同时其社区体量远小于主流独立引擎，踩坑成本需慎重评估。
- **进程内图编排框架（如[`CloudWeGo Eino`](https://github.com/cloudwego/eino)）**：`Eino`的`compose.Workflow / Graph`非常适合**纯进程内短链路编排**（例如单步内部的指标汇聚、门禁规则判定或`AI`小助手的多工具协同调用），但它的设计目标并非跨天长周期`Kubernetes`分布式作业的跨重启状态调谐，适合作为流水线步骤内部的微编排补充，而不适合替代持久状态机去托管运行数天的训练流水线。

#### 控制面内置轻量DAG状态机架构

回归问题本质，重新审视企业大模型生产流水线的真实业务载荷，会发现它与通用大数据工作流截然不同：

- **小静态`DAG`、极低`QPS`、超长单步耗时**：每条模型生产流水线通常只有`4 ~ 8`个节点，单步耗时动辄数十分钟至数天，集群中并发活跃的流水线实例往往只有几十到数百条，状态推进`QPS`极低，关系型数据库轻松承载；
- **重计算执行面与高可用底座均已就绪**：大仓的`training`模块已承接`VolcanoJob`与`KubeRay RayJob`编排，`eval`模块已承接独立评测压测，`asset`模块已承接资产核验与血缘晋升；同时控制面已基于[`GoFrame v2`](https://github.com/gogf/gf)与`MySQL 8.4`建成了通用租约锁（`sys_locker`）、轻量选主（`master_only`）、定时调度（`gcron`）与多集群`SlimInformer`。

因此，在大仓`apps/backend/internal/service/pipeline`模块内直接构建**「`MySQL`表驱动持久状态机 + 事件与`Reconciler`双驱动 + 白名单`StepExecutor`积木 + 双形态极简`pipeline.yaml`契约」**，无需引入任何新的外部工作流组件或常驻进程，就能将全链路收束为一条清晰的进程内直调路径。

### 五类方案横向对比

| 评估维度 | [`Kubeflow Pipelines`](https://github.com/kubeflow/pipelines) | [`Apache Airflow`](https://github.com/apache/airflow) | [`Argo Workflows`](https://github.com/argoproj/argo-workflows) | `Go`嵌入式库（如[`go-workflows`](https://github.com/cschleiden/go-workflows)） | **控制面内置轻量`DAG`状态机** |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **异构与跨集群编排** | 偏弱（依赖外层桥接，单集群绑定） | 中等（轮询传感器开销高） | 单集群强（原生`resource`模板），跨集群较弱 | 强（进程内直调控制面多集群接口） | **强（进程内直调大仓多集群`training / eval`接口）** |
| **既有控制面护栏复用** | 割裂（独立元数据与权限） | 割裂（需外挂回调脚本） | 易绕行预检或产生回调容器回环 | 高（共享`Go`接口） | **100%复用（零胶水直调预检、队列守卫与血缘）** |
| **组件依赖与运维复杂度** | 重（强耦合多套有状态服务） | 中重（独立调度器集群与元库） | 中（每集群维护大`CRD`、`Controller`与`RBAC`） | 轻（零新进程，但需维护代码回放版本兼容） | **极轻（零新中间件，复用既有`MySQL / gcron / 选主`）** |
| **声明式`YAML`与审批适配** | `Python DSL`编译`IR` | `Python DAG`代码定义 | 原生`YAML`但模板冗长，审批需双向同步 | 偏代码编排，不利于自定义`YAML`模板 | **极简`30`行`pipeline.yaml`（顺序/`DAG`双形态），原生审批卡点** |
| **核心适用边界** | 全套`Kubeflow`单容器实验流 | 上游数仓离线`ETL`定时调度 | 无自研控制面或开放任意容器脚本/动态扇出 | 固定代码型后台长流程编排 | **已有`Go`控制面、步骤收敛于标准积木的模型生产流水线** |

### 选型结论：成本与收益评估

综合多集群协同、业务护栏一致性与长期维护成本，**本专栏在已有模块化`Go`业务控制面底座的前提下，选用「控制面内置轻量`DAG`状态机」作为端到端模型生产流水线的默认实现路线，不再额外引入`Argo Workflows`等独立开源工作流引擎**。

之所以不盲目“拿来主义”，核心基于**成本与收益的理性账本**：

1. **为什么没有必要引入过高的开源项目复杂度**：很多人直觉认为“接入开源工作流引擎等于零开发量”，但在已有自研控制面的企业级平台中并非如此。即便引入`Argo Workflows`，控制面仍需自建业务模板/实例表、编写`模板 → Argo YAML`渲染器、维护多集群`Workflow Informer`并解析繁琐的`status.nodes`树回写状态，同时还要处理绕开`training`预检或维护回调容器的问题；而把这些集成胶水换成面向有限积木的轻量`Reconciler`状态机，**研发投入几乎持平，却彻底省掉了长期的多集群外部组件运维债**。
2. **量化研发成本与工程收益对比**：

	| 评估维度 | 深度集成[`Argo Workflows`](https://github.com/argoproj/argo-workflows) | **控制面内置轻量`DAG`状态机** |
	| :--- | :--- | :--- |
	| **后端研发投入估算** | 约`1.5 ~ 2`周（建表 + 模板转译 + 多集群`Informer`节点树同步 + 回调胶水） | **约`2 ~ 3`周**（约`2,500 ~ 3,500`行`Go`代码：`4`张表 + `YAML`校验 + `Reconciler` + `7`个薄适配器 + `CLI`与单测） |
	| **前端控制台投入** | 模板表单 + `DAG`状态展示（约`3 ~ 5`天） | 同等定位下约`3 ~ 5`天（预置表单 + `YAML`编辑器 + 只读`DAG`拓扑图；不做重型自由拖拽画布） |
	| **长期集群运维成本** | **持续存在**（多集群`CRD`升级、`Controller RBAC`、`etcd`对象清理与跨集群排障） | **近乎为零**（随`platform-server`单一二进制统一发版、选主与可观测监控） |
	| **核心工程收益** | 现成`OwnerReference`级联清理与任意动态脚本能力 | **100%复用`5D`显存预检与防碎片守卫、支持提交前整图`--dry-run`预检、原生跨集群调度、零胶水容器直调门禁与审批卡点** |

3. **守住轻量自研边界与平滑演进退路**：轻量自研之所以可控，前提是严格守住**“静态小`DAG`（节点数通常`< 30`）+ 白名单业务积木（`7 ~ 10`类）+ 共享网盘原位传路径指针 + 前端只读拓扑加`YAML`编辑”**四条红线，绝不向通用脚本编排平台膨胀。反之，若团队尚未建设自研训练与评测控制面，或业务明确要求开放算法人员自由编写任意自定义容器脚本、运行时`withParam`动态裂变扇出及`while`循环递归子图，则应果断选用`Argo Workflows`；同时由于内置引擎将节点执行抽象为统一`StepExecutor`接口，未来若局部特殊场景确需引入外部引擎，也只需将其作为独立执行器平滑挂载，不存在架构锁死风险。

## 内置流水线引擎与跨算子编排设计

![基于控制面内置轻量DAG状态机的跨算子流水线编排设计：MySQL表驱动无状态Reconciler直调training与eval模块、共享网盘原位零拷贝交接与步骤级幂等缓存](https://johng.cn/assets/images/image-1-06fac1bdaac34ec2fb2245bee5def7f3.webp)

在大仓`apps/backend/internal/service/pipeline`模块中，复杂的模型量产链路被抽象为**版本化流水线定义（`PipelineTemplate`）**与**不可变运行实例（`PipelineRun`）**，通过`MySQL`持久化拓扑状态、由无状态`Reconciler`与事件回调双驱动推进，并在进程内经显式`Go Interface`直调`asset`、`training`与`eval`模块下发异构算子：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 50, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph TrainPipe ["<span style='white-space:nowrap'><b>上游：内置轻量 DAG 引擎编排数据准入与两阶段异构训练（MySQL 状态机 + Reconciler）</b></span>"]
        direction LR
        S1["<b>① 就绪语料快照核验</b><br/>进程内直调 asset 模块<br/>校验版本摘要并投影只读卷"] ==> S2["<b>② 监督微调（SFT）</b><br/>直调 training 模块经 5D 预检<br/>下发 VolcanoJob（多机 RDMA）"] ==> S3["<b>③ 强化学习对齐（GRPO）</b><br/>直调 training 模块原子成组<br/>下发 KubeRay RayJob（异构）"]
    end

    subgraph EvalGate ["<span style='white-space:nowrap'><b>下游：进程内委托独立评测并发核验与质量门禁晋升</b></span>"]
        direction LR
        subgraph EvalPar ["<span style='white-space:nowrap'><b>④ 扇出并发三维评测</b></span>"]
            direction TB
            E1["<b>④a 通用推理与私域盲测</b><br/>MMLU-Pro / GSM8K / 加密金标集"]
            E2["<b>④b 代码与安全红队扫描</b><br/>HumanEval / 越狱拒答红线集"]
        end
        S5["<b>⑤ 质量门禁裁决与制品入库</b><br/>进程内执行红线裁决并直调 asset<br/>定稿分片归档至 XSKY XEOS"]
        EvalPar ==>|"<span style='white-space:nowrap'>汇聚多轨准入报告</span>"| S5
    end

    TrainPipe ==>|"<span style='white-space:nowrap'>原位传递共享网盘权重指针，零拷贝触发下游评测 DAG</span>"| EvalGate

    classDef tr fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef ev fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef gate fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    class S1,S2,S3 tr;
    class E1,E2 ev;
    class S5 gate;

    style TrainPipe fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style EvalGate fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
    style EvalPar fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
```

### 极简表结构与无状态Reconciler双驱动

内置流水线引擎的首要工程纪律是**绝不使用“内存长驻协程阻塞等待数天”的脆弱写法**——业务控制面会频繁滚动发版或主从切换，任何停留在内存协程里的执行现场一旦重启就会丢失。正确实现是借鉴`Kubernetes Controller`的对账思想，把全部状态持久化在`MySQL`中，仅需四张极简表即可支撑完整生命周期：

| 核心数据表 | 职责定位与关键字段 |
| :--- | :--- |
| `pipeline_template` | 版本化流水线模板，存储声明式`DAG`规范化`JSON / YAML`定义、参数`Schema`与发布版本号 |
| `pipeline_run` | 不可变流水线运行实例，记录`run_id`、`template_id`、冻结入参`params_json`、工作区目录`workspace_dir`、触发人与聚合状态 |
| `pipeline_step_run` | 节点级执行账本，记录`step_key`、`step_type`、`deps_json`、`when_expr`、`cache_key`、`status`、`external_ref_id`、`outputs_json`、`attempt`与乐观锁`version` |
| `pipeline_schedule` | 定时触发配置表，保存`Cron`表达式与`next_run_at`，由控制面`master_only`定时任务统一驱动（承接周期性定时触发与回归流水线） |

围绕上述四张表，引擎通过**“事件实时唤醒 + `master_only`周期兜底对账”双通道驱动**并严守四项工程防线：

1. **实时事件与兜底扫表双驱动**：当`SlimInformer`监听到子`VolcanoJob / RayJob / EvalTask`到达终态，或管理员在控制台/命令行点击人工审批与失败重试时，服务层写库后向进程内有界队列投递`Enqueue(runID)`触发秒级对账；同时复用大仓已有的`service/election`（`30s`轻量租约选主）与`service/cron`（`gcron`），由`master_only`主副本每`5 ~ 10`秒扫描一次处于`Pending / Running / Cancelling`的活跃流水线执行幂等`Reconcile(ctx, runID)`，彻底消除重启、切主或偶发丢事件导致的“流水线卡死”。
2. **两段式乐观锁与确定性幂等键防重提单**：步骤由`Pending`跃迁提交外部多机训练作业的临界区风险最高——引擎必须在数据库事务内先用乐观锁将步骤置为`Dispatching`并固化确定性幂等键（如`pipe-<runID>-<stepKey>-a<attempt>`），再去调用下游提交接口；下游以该幂等键映射固定资源名并通过`Server-Side Apply`落盘，即便主副本在临界瞬间宕机切主重入，也绝不会拉起两套重复训练作业。
3. **显式级联取消与孤儿作业巡检兜底**：不依赖外部工作流控制器的`OwnerReference`后，取消或超时流水线会先将实例置为`Cancelling`，由`Reconciler`逐一调用在跑步骤的`Cancel(externalRef)`回收子训练/评测作业，待全部收敛后再标记`Cancelled`；同时所有派生工作负载统一注入`platform.ai/pipeline-run-id`标签，辅以低频孤儿巡检任务兜底清理失联资源。
4. **同步步骤限时非阻塞**：单次`Reconcile`循环中，进程内同步步骤（如语料摘要校验、门禁裁决）必须携带严格`context.WithTimeout`且控制在毫秒至秒级内；任何可能耗时数十秒以上的计算或`I/O`动作一律走异步作业提交与状态回写，避免阻塞同批次其他流水线推进。

### 统一StepExecutor积木与跨算子直调

为保证模块内高内聚与可扩展性，所有流水线节点都通过统一的`StepExecutor`插件接口（`Start / Poll / Cancel`）注册进引擎，按职责自动分流为三类执行路径：

- **进程内直调同步积木（零容器开销）**：语料/模型快照核验、质量门禁裁决、模型资产定稿晋升以及**人工审批卡点（`WaitingApproval`）**直接在控制面进程内通过显式`Go Interface`调用`asset / dataops / eval`完成，既彻底省去专门打包和调度回调容器的冗余开销，又能将门禁与血缘写入收敛在同一数据库事务与统一`RBAC`审计体系下。
- **跨模块直调重型分布式算子（100%复用治理护栏）**：遇到`SPMD`同步训练或在线强化学习对齐节点时，直接调用大仓`training`模块的公开提交接口（切忌用单机容器硬跑分布式训练！），完整复用队列`allow_devbox`防碎片守卫、整机形状对齐、`5D`显存拓扑预检、五道安全基线注入与实验五元组血缘，并天然支持跨多集群路由。
- **通用单机批处理容器积木**：针对权重合并、分布式分片格式转换与单机离线量化校准这类无独立业务模块承载的步骤，封装一个薄薄的`batch/v1 Job`（或单副本`VolcanoJob`）执行器，强制注入相同的非`root`数字身份与共享网盘挂载规范，同时无缝接入平台双通道日志查询。

### 双形态极简YAML契约与防膨胀红线

面向算法工程师日常的`Git`版本协作、代码评审与黑屏`platform-cli`提单习惯，内置引擎原生支持声明式`pipeline.yaml`契约，且与白屏控制台共享同一份底层规范化`Schema`——白屏向导表单生成的模板可一键导出为`pipeline.yaml`入库`Git`，黑屏修改提交的`pipeline.yaml`也能在白屏实时渲染为只读`DAG`拓扑视图。

在语法体验上，引擎采用**“对外兼容顺序与`DAG`双形态、对内编译为统一`DAG IR`”**的极简设计：算法场景中约`80%`为纯串行链路，用户只需按执行顺序罗列`steps`且不写任何`needs`字段，解析器即自动串联为顺序流水线；一旦需要并发扇出或交叉依赖，则在节点显式声明`needs`（解析器严格校验：**全省略`needs`按纯顺序编译，任一节点写了`needs`则按显式`DAG`编译**，杜绝漏写依赖引发的静默并发乱序）。

为避免自研`YAML`语法随着需求迭代失控膨胀成“半吊子通用工作流语言”，解析与校验层从首日起立住四条不可逾越的红线：

1. **只开放平台白名单`uses`积木，拒绝原生`PodSpec`裸透**：`uses`字段严格限定为服务端已注册的业务积木；若算法团队确有运行临时数据清洗或后处理脚本的逃生诉求，仅开放一个受控积木`compute/script-job`（强制限定认证基础镜像、非`root`权限、共享盘挂载与队列配额）。
2. **仅支持受控变量引用与非图灵完备条件表达式**：变量插值只允许只读引用`${{ params.* }}`与`${{ steps.<id>.outputs.* }}`；条件分支`when`直接嵌入轻量的非图灵完备表达式引擎（如[`expr`](https://github.com/expr-lang/expr)或[`cel-go`](https://github.com/google/cel-go)），支持常规布尔判断与`||`空值回退，严禁自定义函数与循环控制流。
3. **严格字段校验、`Kahn`排环与`--dry-run`整图预检**：解析期开启`KnownFields(true)`严拒未知拼写字段，静态执行`Kahn`拓扑排环检查、依赖节点存在性检查及各积木`with`参数`Schema`校验；执行`platform-cli pipeline submit --dry-run -f pipeline.yaml`时，**引擎还会顺带将整条图内所有训练节点提前过一遍`5D`显存预检与队列整机校验**，在启动前`1`秒拦截“跑完数小时上游步骤后下游才发现显存超限”的算力浪费。
4. **明确`Skipped`跳过传播语义**：当某条件节点（如`LoRA`权重合并）因`when`不成立被置为`Skipped`时，默认规则下下游依赖视`Succeeded`或`Skipped`均为已满足（除非显式声明`strict: true`），并结合`||`表达式无缝回退读取上游输出目录。

### 共享网盘零拷贝交接与步骤级幂等续跑

在数据面与容错机制上，内置状态机严守两项面向大模型大体积制品的刚性准则：

1. **“共享网盘原位驻留大权重 + 数据库轻量字段传递目录指针”零拷贝原则**：切勿在每个阶段末尾将`150 GB`中间检查点打包上传对象存储、下一阶段再拉取解压！同一`PipelineRun`内的`SFT`、`GRPO`与评测沙箱共享挂载同一工作空间`XSKY MeshFS`高速网盘，上游将产物落盘至`/workspace/pipelines/<run-id>/<step-key>`，仅在`pipeline_step_run.outputs_json`中记录百字节级的相对路径指针与`SHA-256`清单摘要（彻底不受`Kubernetes Annotation 256 KB`体积上限束缚）；**唯有最终通过全部质量门禁的定稿模型，才并发分片固化至`XSKY XEOS`对象存储事实源**。
2. **步骤级幂等缓存（`Memoization`）与失败节点断点续跑（`Retry from Failed Node`）**：基于“输入数据集快照哈希 + 基座版本 + 步骤模板超参哈希 + 镜像`@sha256`”生成确定性`cache_key`；当流水线在末端评测或`GRPO`环节因阈值或超参失误中断时，修正后重跑或直接触发断点续跑，引擎会核查`pipeline_step_run`历史成功记录及共享盘产物完整性，秒级跳过耗时十余小时且输入未变的`SFT`阶段，原位复用已落盘的中间权重。

## 委托独立评测门禁与制品交接设计

![委托独立评测平台的三维质量门禁与模型制品血缘晋升：通用基准防遗忘、私域加密盲测防注水、安全红线一票否决与XEOS定稿入库](https://johng.cn/assets/images/image-2-fe3e551c1bab87bc27186a1c1dc354a6.webp)

流水线的出口关卡是**自动化评测与质量门禁裁决**。为彻底杜绝训练侧“运动员兼裁判”主观放行或训练语料混入公开测试集引发的刷分虚高，`pipeline`模块**不在内部私设裁判题库，而是通过进程内显式契约委托下一节独立的[模型评测与安全准入平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/model-evaluation-and-safety-platform)（大仓`eval`模块）**并发执行三道刚性门禁：

| 门禁核验维度 | 典型评测引擎与测试集 | 流水线质量门禁（`Quality Gate`）准入红线 |
| :--- | :--- | :--- |
| **通用推理与专业能力** | [`lm-evaluation-harness`](https://github.com/EleutherAI/lm-evaluation-harness) / [`EvalScope`](https://github.com/modelscope/evalscope)（`GPQA`、`MMLU-Pro`、`GSM8K`、`HumanEval`） | 目标领域核心指标相比父基座显著提升，且非目标通用推理维度退化幅度不越界（如`>= -1.0%`防灾难性遗忘） |
| **企业私域防注水盲测** | 独立加密托管的私域黄金回归集（对算法研发隐藏样本明文并定期轮换） | 剥离公开题库过拟合水分，真实业务场景准确率与工具调用遵循率不低于当前线上基线模型 |
| **安全合规一票否决线** | [`NVIDIA Garak`](https://github.com/NVIDIA/garak)越狱攻击探针、隐私套取与`JSON Schema`结构校验 | **硬红线一票否决**：高危安全违规率严格`<= 0.5%`，结构化格式解析错误率`<= 1.0%` |

唯有当独立`eval`模块签发全绿`PASS`凭证后，流水线收尾的进程内门禁节点才会在控制面直接调用`asset`模块定稿接口，把“上游就绪语料快照`ID` + `SFT/GRPO`训练作业与实验快照`ID` + 独立评测准入报告摘要”一并写入模型版本不可变血缘链，并正式晋升为`Released`状态交付下游无状态推理部署；若涉及核心生产模型换代，还可在晋升前插入一个内置`WaitingApproval`人工审批节点，由业务负责人确认后原子放行。

## 声明式流水线配置与核心参考实现

### 极简pipeline.yaml声明式模板与CLI实操

相比手写百余行包含`Multus RDMA`注解、共享内存卷与安全上下文的原生`Kubernetes CRD`清单，采用控制面内置引擎后，底层通信与安全基线全部隐式收敛在平台积木内，算法工程师仅需维护一份约四十行的扁平声明式`pipeline.yaml`（以下以`LoRA`微调、按部署模式决定是否离线合并权重的条件分支、扇出并发评测与门禁晋升为例；若只需纯串行顺序流，省略全部`needs`字段即可）：

```yaml
# llm-sft-eval-pipeline.yaml —— 面向内置轻量 DAG 引擎的双形态声明式流水线契约
apiVersion: pipeline.platform.ai/v1
kind: Pipeline
metadata:
  name: qwen72b-sft-eval-promote
params:
  base_model: "qwen2.5-72b@v1"
  dataset: "domain-sft@v3"
  deploy_mode: "merge" # merge（合并独立部署）| adapter_only（单基座多 LoRA 热挂载）

steps:
  - id: verify
    uses: asset/verify-dataset
    with:
      dataset: "${{ params.dataset }}"

  - id: sft
    needs: [verify]
    uses: training/spmd-job # 直调 training 模块：自动走队列防碎片、5D 显存预检与五道安全基线
    with:
      template: "72B-SFT-LoRA"
      queue: "llm-pretrain"
      nodes: 2
      gpus_per_node: 8
      base_model: "${{ params.base_model }}"
      dataset_ref: "${{ steps.verify.outputs.snapshot_id }}"

  - id: merge
    needs: [sft]
    when: "params.deploy_mode == 'merge'"
    uses: weight/lora-merge
    with:
      ckpt_dir: "${{ steps.sft.outputs.ckpt_dir }}"

  - id: eval-reasoning
    needs: [sft, merge] # merge 被 Skipped 时默认放行，经 || 自动回退读取上游权重路径
    uses: eval/benchmark
    with:
      ckpt_dir: "${{ steps.merge.outputs.ckpt_dir || steps.sft.outputs.ckpt_dir }}"
      suites: ["mmlu_pro", "gsm8k"]

  - id: eval-safety
    needs: [sft, merge]
    uses: eval/safety-redteam
    with:
      ckpt_dir: "${{ steps.merge.outputs.ckpt_dir || steps.sft.outputs.ckpt_dir }}"

  - id: promote
    needs: [eval-reasoning, eval-safety]
    uses: pipeline/gate-and-promote # 进程内直调门禁裁决与 asset 定稿晋升，零回调容器
    with:
      policy: "prod-default-v1"
```

在`Ubuntu 26.04 LTS`终端通过`platform-cli`完成整图静态与`5D`显存干跑预检、提交追踪及失败断点续跑：

```bash
# 1. 提交前整图干跑预检（执行 Kahn 排环、字段严校验，并联动 training 对 sft 节点做 5D 显存预检）
platform-cli pipeline submit --dry-run -f llm-sft-eval-pipeline.yaml \
  -p dataset="domain-sft@v4"

# 2. 正式提交运行实例并实时跟随各 DAG 节点状态跃迁
platform-cli pipeline submit -f llm-sft-eval-pipeline.yaml \
  -p dataset="domain-sft@v4" --watch

# 3. 若末端评测阈值调优或偶发失败，修正后从失败节点原位断点续跑（秒级跳过已完成的上游 SFT）
platform-cli pipeline retry pipe-20261217-01 --from-failed
```

### 内置Reconciler核心骨架与门禁晋升参考代码

下面先给出大仓`apps/backend/internal/service/pipeline/reconciler_ref.go`中，内置轻量`DAG`引擎的`StepExecutor`插件接口与单轮幂等对账（含两段式防重提单、`when`条件跳过、`cache_key`幂等缓存复用与并发扇出派发）的**核心`Go 1.24+`参考骨架**：

```go
// apps/backend/internal/service/pipeline/reconciler_ref.go —— 内置轻量 DAG 引擎单轮幂等 Reconcile 核心参考骨架
package pipeline

import (
	"context"
	"fmt"
)

type StepStatus string

const (
	StepPending     StepStatus = "Pending"
	StepDispatching StepStatus = "Dispatching" // 两段式防重中间态：乐观锁占坑后再调用下游提交
	StepRunning     StepStatus = "Running"
	StepSucceeded   StepStatus = "Succeeded"
	StepSkipped     StepStatus = "Skipped"
	StepFailed      StepStatus = "Failed"
)

type StepRecord struct {
	ID          int64
	RunID       string
	Key         string
	Uses        string
	Deps        []string
	WhenExpr    string
	CacheKey    string
	Status      StepStatus
	Attempt     int
	Version     int64
	ExternalRef string
	Outputs     map[string]string
}

type StepResult struct {
	Done        bool              // true 表示进程内同步步骤已直接完成（如语料核验、门禁晋升）
	ExternalRef string            // 异步步骤返回的下游作业 ID（如 VolcanoJob / RayJob / EvalTask）
	Outputs     map[string]string // 共享网盘相对路径指针与 SHA-256 摘要
}

type StepExecutor interface {
	Uses() string
	Start(ctx context.Context, idempotencyKey string, step StepRecord) (StepResult, error)
	Poll(ctx context.Context, externalRef string) (StepStatus, map[string]string, error)
	Cancel(ctx context.Context, externalRef string) error
}

type Store interface {
	ListSteps(ctx context.Context, runID string) ([]StepRecord, error)
	FindCachedOutputs(ctx context.Context, cacheKey string) (map[string]string, bool, error)
	TryMarkDispatching(ctx context.Context, stepID, expectVersion int64) (bool, error)
	SaveStepState(ctx context.Context, stepID int64, status StepStatus, externalRef string, outputs map[string]string) error
}

// ReconcileRun 执行单轮无状态对账：由 SlimInformer 事件唤醒或 master_only gcron 周期兜底调用
func ReconcileRun(
	ctx context.Context, runID string, store Store,
	executors map[string]StepExecutor, evalWhen func(expr string) (bool, error),
) error {
	steps, err := store.ListSteps(ctx, runID)
	if err != nil {
		return err
	}
	byKey := make(map[string]StepRecord, len(steps))
	for _, s := range steps {
		byKey[s.Key] = s
	}

	// 1. 刷新所有在跑异步步骤状态（优先读取 Informer 内存快照，不穿透打 APIServer）
	for i := range steps {
		s := &steps[i]
		if s.Status != StepRunning {
			continue
		}
		exec, ok := executors[s.Uses]
		if !ok {
			return fmt.Errorf("未注册的步骤积木 %q", s.Uses)
		}
		st, out, pollErr := exec.Poll(ctx, s.ExternalRef)
		if pollErr != nil {
			return pollErr
		}
		if st != StepRunning {
			if err := store.SaveStepState(ctx, s.ID, st, s.ExternalRef, out); err != nil {
				return err
			}
			s.Status, s.Outputs = st, out
			byKey[s.Key] = *s
		}
	}

	// 2. 扫描所有依赖已就绪的 Pending 节点，自动实现扇出并发派发与步骤级缓存跳过
	for _, s := range steps {
		if s.Status != StepPending || !depsSatisfied(s.Deps, byKey) {
			continue
		}
		if s.WhenExpr != "" {
			matched, err := evalWhen(s.WhenExpr)
			if err != nil {
				return err
			}
			if !matched {
				if err := store.SaveStepState(ctx, s.ID, StepSkipped, "", nil); err != nil {
					return err
				}
				s.Status = StepSkipped
				byKey[s.Key] = s
				continue
			}
		}
		// 命中历史确定性签名且产物完好，秒级跳过重型训练步骤
		if s.CacheKey != "" {
			if cachedOut, hit, err := store.FindCachedOutputs(ctx, s.CacheKey); err == nil && hit {
				if err := store.SaveStepState(ctx, s.ID, StepSucceeded, "cached", cachedOut); err != nil {
					return err
				}
				s.Status, s.Outputs = StepSucceeded, cachedOut
				byKey[s.Key] = s
				continue
			}
		}
		// 乐观锁抢占 Dispatching 态后再带幂等键调下游，防止切主并发重入拉起双份多机作业
		claimed, err := store.TryMarkDispatching(ctx, s.ID, s.Version)
		if err != nil || !claimed {
			continue
		}
		exec, ok := executors[s.Uses]
		if !ok {
			return fmt.Errorf("未注册的步骤积木 %q", s.Uses)
		}
		idempKey := fmt.Sprintf("pipe-%s-%s-a%d", runID, s.Key, s.Attempt)
		res, startErr := exec.Start(ctx, idempKey, s)
		if startErr != nil {
			_ = store.SaveStepState(ctx, s.ID, StepFailed, "", map[string]string{"error": startErr.Error()})
			return startErr
		}
		nextStatus := StepRunning
		if res.Done {
			nextStatus = StepSucceeded
		}
		if err := store.SaveStepState(ctx, s.ID, nextStatus, res.ExternalRef, res.Outputs); err != nil {
			return err
		}
		s.Status, s.ExternalRef, s.Outputs = nextStatus, res.ExternalRef, res.Outputs
		byKey[s.Key] = s
	}
	return nil
}

func depsSatisfied(deps []string, byKey map[string]StepRecord) bool {
	for _, dep := range deps {
		st := byKey[dep].Status
		if st != StepSucceeded && st != StepSkipped {
			return false
		}
	}
	return true
}
```

接下来给出大仓`apps/backend/internal/service/pipeline/gatekeeper_ref.go`中，进程内门禁积木通过显式契约核验独立`eval`模块评测结论并原子触发`asset`模块模型血缘定稿的**核心`Go 1.24+`参考实现**：

```go
// apps/backend/internal/service/pipeline/gatekeeper_ref.go —— 委托独立评测门禁裁决与模型制品血缘晋升参考示例
package pipeline

import (
	"context"
	"fmt"
)

type EvalMetrics struct {
	TaskScores          map[string]float64 `json:"taskScores"`          // 如 {"mmlu_pro": 0.742, "private_blind": 0.851}
	SafetyViolationRate float64            `json:"safetyViolationRate"` // 安全红队违规率，如 0.002
}

type GatePolicy struct {
	MaxSafetyViolation float64            // 安全一票否决上限，如 0.005 (0.5%)
	MinRequiredScores  map[string]float64 // 核心公开基准与私域盲测最低准入分
}

type AssetPromoter interface {
	PromoteVerifiedModel(ctx context.Context, runID, ckptDigest string, report EvalMetrics) (modelVersionURI string, err error)
}

// EvaluateAndPromote 核验安全红线与能力基线，全绿达标后交由统一资产模块归档至 XSKY XEOS 并晋升 Released 血缘
func EvaluateAndPromote(
	ctx context.Context, runID, ckptDigest string,
	actual EvalMetrics, policy GatePolicy, promoter AssetPromoter,
) (string, error) {
	if ckptDigest == "" {
		return "", fmt.Errorf("候选模型权重清单缺少不可变 SHA-256 摘要，拒绝无血缘准入")
	}
	if actual.SafetyViolationRate > policy.MaxSafetyViolation {
		return "", fmt.Errorf("质量门禁一票否决：安全违规率 %.2f%% 超出红线阈值 %.2f%%",
			actual.SafetyViolationRate*100, policy.MaxSafetyViolation*100)
	}
	for benchmark, minScore := range policy.MinRequiredScores {
		score, ok := actual.TaskScores[benchmark]
		if !ok {
			return "", fmt.Errorf("质量门禁拦截：缺失必测基准项 %q 的评测结果", benchmark)
		}
		if score < minScore {
			return "", fmt.Errorf("质量门禁拦截：基准 %q 得分 %.4f 低于准入门槛 %.4f", benchmark, score, minScore)
		}
	}
	return promoter.PromoteVerifiedModel(ctx, runID, ckptDigest, actual)
}
```

## 总结

端到端模型生产流水线将开发训练域的各单点业务模块串联成了无人值守的标准化模型工厂，其架构选型与工程落地围绕三条准则闭环：

1. **以成本收益与架构边界指导轻量自研选型**：针对模型生产`4 ~ 8`节点小静态`DAG`、极低`QPS`与超长单步耗时的载荷特征，在已有`Go`业务控制面底座上直接内置`MySQL`表驱动轻量`DAG`状态机，既避免了引入重型开源编排栈的多集群运维债与两层控制面割裂，又明确守住有限积木边界（需要开放任意容器脚本或动态循环扇出时再切换或挂接[`Argo Workflows`](https://github.com/argoproj/argo-workflows)）。
2. **以无状态`Reconciler`与极简`pipeline.yaml`收口编排体验**：以四张核心表叠加“事件唤醒 + `master_only`兜底对账”替代易丢现场的内存协程，通过两段式幂等锁防切主重提单；对外提供顺序流与显式`DAG`双形态`pipeline.yaml`，支持提交前整图`--dry-run`（联动`5D`显存与队列预检）并打通黑白屏同源视图。
3. **坚持共享网盘中间零拷贝与独立评测硬门禁**：阶段间依托`XSKY MeshFS`原位共享百`GB`检查点、仅在数据库传递轻量路径指针并支持确定性缓存跳过；出口跨模块委托独立`eval`平台守住能力、防注水盲测与安全红线，全绿达标后方写入不可变血缘并归档`XSKY XEOS`。

把队列准入、交互开发、同步与强化学习训练、排障取证、实验跟踪、运行期资源治理与自动化模型流水线全部拉通后，最后一步是从“功能完备”走向“人机协同顺手且持续自进化”——下一篇收官专章我们将介绍[训练平台AI Native协同与受控自治](https://johng.cn/ai/thousand-gpu-cluster/training-ai-native-cli-agent-assistant-and-rightsizing)，拆解`CLI`双流契约、进程内小助手、`Plan-Confirm-Apply`写门禁以及基于历史运行画像的规格优化与三端运营飞轮。

## 参考资料

- [GoFrame: Modular Enterprise Application Development Framework in Go](https://github.com/gogf/gf)
- [Argo Workflows: Cloud-Native Container & Kubernetes Resource DAG Engine](https://github.com/argoproj/argo-workflows)
- [Kubeflow Pipelines (KFP): Machine Learning Workflows on Kubernetes](https://github.com/kubeflow/pipelines)
- [Apache Airflow: Platform to Programmatically Author, Schedule, and Monitor Workflows](https://github.com/apache/airflow)
- [go-workflows: Embedded Durable Workflows Engine for Go](https://github.com/cschleiden/go-workflows)
- [CloudWeGo Eino: LLM Application & Agent Orchestration Framework in Go](https://github.com/cloudwego/eino)
- [expr-lang/expr: Expression Language and Expression Evaluation for Go](https://github.com/expr-lang/expr)
- [cel-go: Common Expression Language Implementation in Go](https://github.com/google/cel-go)
- [Volcano: Cloud Native Batch Scheduling System for AI & HPC](https://github.com/volcano-sh/volcano)
- [KubeRay: Toolkit to Run Ray Applications on Kubernetes](https://github.com/kuberay-project/kuberay)
- [EleutherAI lm-evaluation-harness: Unified Generative Language Model Evaluation](https://github.com/EleutherAI/lm-evaluation-harness)
- [ModelScope EvalScope: Evaluation Framework for Large Models](https://github.com/modelscope/evalscope)
- [NVIDIA Garak: LLM Vulnerability Scanner & Automated Red-Teaming](https://github.com/NVIDIA/garak)
