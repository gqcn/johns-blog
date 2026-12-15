---
slug: "/ai/thousand-gpu-cluster/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway"
title: "48 | 训练平台队列治理与开发工作台建设：多租隔离、WebIDE代理与SSH网关"
hide_title: true
keywords:
  - 千卡集群实战
  - 训练资源队列治理
  - 交互式开发工作台
  - 个人开发机
  - 默认无卡启动
  - 队列准入隔离
  - 整机拓扑保护
  - JupyterHub架构
  - VSCode Web
  - Remote-SSH
  - 七层动态反向代理
  - WebSocket网关
  - 四层SSH复用网关
  - tmux断线保活
  - 高速共享网盘同路径
  - GPU闲置自动休眠
  - 四维复合判闲
  - 大仓模块化建设
description: "交互调试随意落入多机训练池会切碎整机拓扑，直接开放NodePort会导致端口失控，长挂容器更会造成严重僵尸占卡。拆解训练平台四类资源队列准入治理、默认无卡开发机编排、WebIDE与单端口SSH双网关及四维判闲回收实现。"
toc_max_heading_level: 3
date: "2026-12-04"
last_update:
  date: "2026-12-14"
---

## 开发训练平台定位、选型与功能矩阵

![开发与分布式训练平台全景定位、主流开源生态选型与六大模块十八子模块功能矩阵](<assets/训练平台队列治理与开发工作台建设：多租隔离、WebIDE代理与SSH网关/image.webp>)

在前面的文章中完成`AI`数据处理平台与统一`AI`资产平台建设之后，高纯度就绪数据集快照、不可变模型与镜像目录以及高速共享网盘挂载规范均已就绪。接下来正式进入整个`AI Infra`平台中**技术复杂度较高的两大核心业务域之一**（另一核心域为[推理服务与AI网关平台](/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-inference-and-ai-gateway)）——承载百名算法研究员日常编码调试与千卡模型生产的**开发与分布式训练平台建设域（大仓`devbox`、`training`、`template`与`pipeline`模块）**，专栏也将以此为起点用四篇重点专章逐层深挖。

在深入本篇聚焦的队列治理与交互工作台之前，我们先站在整个**开发与分布式训练平台**的高度，明确其**核心建设目标**、**主流开源方案选型**以及**全平台核心功能与子模块矩阵**：

- **核心建设目标**：**在严密保护多机整卡`RDMA`物理拓扑不被零碎调试切碎的前提下，屏蔽异构分布式算子、双平面网络与共享存储底层复杂度，前置拦截显存`OOM`与低效并行配置，打通从`0-GPU`交互编码、千卡同步/异构训练到自动化基准评测准入的高`MFU`模型生产线**。

### 开发与训练平台主流开源方案选型全景

企业建设大模型开发与训练平台时，涉及从交互环境、编排控制器、训练框架到实验评测的多层开源生态选型：

| <span style={{whiteSpace: 'nowrap'}}><strong>平台能力层级</strong></span> | 主流开源方案与核心特性 | 平台集成策略与选型定位 |
| :---: | :--- | :--- |
| **一体式开源机器学习平台** | • **[`Kubeflow`](https://github.com/kubeflow/kubeflow) / [`ClearML`](https://github.com/clearml/clearml) / [`OpenPAI`](https://github.com/microsoft/pai) / [`Cube Studio`](https://github.com/tencentmusic/cube-studio)**：功能模块齐全，但重度绑定[`Istio`](https://github.com/istio/istio)网格或自有单集群权限体系，难以深度定制多集群正交队列与双轨`RDMA`注入 | **不整包直装外壳**，仅按需剥离复用其底层声明式云原生算子（详见[LLMOps平台全景与全局架构设计](/ai/thousand-gpu-cluster/llmops-panorama-and-distributed-task-execution-lifecycle)路线对比） |
| **交互式云端开发工作台** | • **[`JupyterHub`](https://github.com/jupyterhub/jupyterhub)**（[`Z2JH`](https://github.com/jupyterhub/zero-to-jupyterhub-k8s)）：精于网页`Notebook`多租户托管，但原生不支持四层`SSH`直连<br/>• **[`Coder`](https://github.com/coder/coder)**：基于[`Terraform`](https://github.com/hashicorp/terraform)编排开发环境，偏通用云主机开发管理<br/>• **[`code-server`](https://github.com/coder/code-server)**：将`VS Code`轻量浏览器化运行于容器内，易与现有鉴权网关联动 | 容器内集成**[`JupyterLab`](https://github.com/jupyterlab/jupyterlab) + `code-server` + 用户态`sshd`**，上层自研`devbox`七/四层双网关与无损判闲器 |
| **云原生分布式训练编排** | • **[`Kubeflow Trainer v2`](https://github.com/kubeflow/trainer)**：分离管理员运行时蓝图与轻量`TrainJob`，专注同步分布式训练<br/>• **[`KubeRay`](https://github.com/kuberay-project/kuberay)**：原生承载异构`Actor`与强化学习后训练编排<br/>• **[`VolcanoJob`](https://github.com/volcano-sh/volcano)**：底层原生批任务原语，偏通用批调度而非深度学习高层抽象 | **按负载范式双引擎协同**（统一对接[`Volcano`](https://github.com/volcano-sh/volcano) `v1.15+`成组与`HyperNode`拓扑调度） |
| **预训练、微调与对齐框架** | • **[`Megatron-LM`](https://github.com/NVIDIA/Megatron-LM) / [`DeepSpeed`](https://github.com/deepspeedai/DeepSpeed)**：前者压榨`5D`并行极限`MFU`，后者以`ZeRO`显存切分降低多机训练门槛<br/>• **[`LLaMA-Factory`](https://github.com/hiyouga/LlamaFactory)**：零代码覆盖百款主流大模型高效微调与配置模板<br/>• **[`verl`](https://github.com/verl-project/verl) / [`OpenRLHF`](https://github.com/OpenRLHF/OpenRLHF)**：面向大规模强化学习后训练，其中`verl`以混合引擎架构实现高吞吐`GRPO/PPO` | 封装为**官方预置认证镜像与版本化启动模板（`template`）**，由平台提交前`5D`显存校验器统一护航 |
| **实验跟踪与训练可视化** | • **[`TensorBoard`](https://github.com/tensorflow/tensorboard)**：零外部依赖直接读写共享网盘日志，轻量稳定<br/>• **[`MLflow`](https://github.com/mlflow/mlflow) / [`SwanLab`](https://github.com/SwanHubX/SwanLab)**：提供现代多实验超参对比看板与离线同步能力<br/>• **[`Aim`](https://github.com/aimhubio/aim)**（及私有[`W&B`](https://github.com/wandb/wandb)）：擅长高维训练指标检索对比与团队级实验协作 | 原生内嵌受权限保护的**按需`TensorBoard`反向代理**，并标准化注入`SwanLab / MLflow / W&B`实验血缘元数据 |
| **流水线编排与基准评测** | • **[`Argo Workflows`](https://github.com/argoproj/argo-workflows) / [`Kubeflow Pipelines`](https://github.com/kubeflow/pipelines)**：`Argo`以原生`resource`模板零代码调谐任意训练`CRD`；`KFP`偏纯`Python DSL`单容器实验流<br/>• **[`OpenCompass`](https://github.com/open-compass/opencompass) / [`lm-evaluation-harness`](https://github.com/EleutherAI/lm-evaluation-harness)**：覆盖中英全维度通用推理、代码与安全基准评测 | 选定**`Argo Workflows v4.0+`**串联微调、对齐与并发评测门禁 |

### 开发与分布式训练平台核心功能模块及子模块矩阵

整个开发与分布式训练平台由**六大一级核心功能模块**与**十八个二级子模块**协同构成（本篇重点拆解前两大入口模块）：

| 核心功能模块 | 二级子模块 | 主要功能职责与关键技术实现 | 核心建设目标 |
| :---: | :--- | :--- | :--- |
| **训练资源队列与准入治理**<br/><span style={{whiteSpace: 'nowrap'}}>（`queue-policy`）</span> | 四类负载队列分级隔离 | 划分整机强同步训练队列、交互调试切分队列、无卡纯`CPU`队列与潮汐可抢占队列，实施`allow_devbox`准入拦截 | 从制度与代码入口杜绝单卡调试容器落入八卡整机池切碎跨机`RDMA`拓扑 |
| | 整机形状校验与排队视图 | 跨机任务对齐整机卡数倍数（如`8`卡机按`16`/`24`卡申请，防跨机拼碎卡）；区分“整机可用数”与“碎卡数”（如`8`机各剩`1`卡显`0`整机/`8`碎卡），支持超额排队 | |
| **交互式开发工作台**<br/>（`devbox`） | 默认无卡编排与同路径网盘 | 新建实例默认`0-GPU`启动、按需动态挂卡；绑定`POSIX UID/GID`挂载与训练完全一致的`MeshFS`逻辑路径及[`tmux`](https://github.com/tmux/tmux)保活 | 兼顾浏览器开箱即用与本地`IDE`流畅接入体验，有效治理“下班忘关机僵尸占卡”问题 |
| | 七层`WebIDE`与四层`SSH`双网关 | 泛域名内存路由零重载转发[`JupyterLab`](https://github.com/jupyterlab/jupyterlab) / [`code-server`](https://github.com/coder/code-server)；单一`:2222`端口按握手身份直通本地`VSCode / Cursor` | |
| | 四维复合判闲与无损休眠 | 综合`SM`活跃度、显存帧、容器`CPU`与真实键入帧过滤心跳伪活跃，超时自动释放加速卡并完整保留网盘工作现场 | |
| **同步预训练与微调管理**<br/>（`training-spmd`） | 提交前`5D`拓扑与显存预检 | 基于队列抽象拓扑画像定量测算混合精度状态与激活显存，硬拦截确定性`OOM`、跨机`TP`及高流水线气泡配置 | 消灭“排队数小时、启动一秒`OOM`或退化走`TCP`”的算力空耗，降低大模型微调门槛 |
| | 版本化模板与多算子转译 | 托管[`Megatron`](https://github.com/NVIDIA/Megatron-LM) / [`DeepSpeed`](https://github.com/deepspeedai/DeepSpeed) / [`LLaMA-Factory`](https://github.com/hiyouga/LlamaFactory)不可变配置模板，统一领域规格转译为`TrainJob`或`VolcanoJob` | |
| | 安全挂载与`NCCL`基线注入 | 自动注入只读影子数据集`PVC`、`64GiB /dev/shm`、多轨`RDMA`网卡注解及防僵死超时环境变量基线 | |
| **强化学习异构后训练**<br/>（`training-rlhf`） | 多角色异构规格编排 | 面向[`verl`](https://github.com/verl-project/verl) / [`OpenRLHF`](https://github.com/OpenRLHF/OpenRLHF)在单作业内独立配置`Actor/Critic`训练池与高吞吐[`vLLM`](https://github.com/vllm-project/vllm) `Rollout`采样池的不同卡型配比 | 支撑推理大模型`GRPO / PPO`在线采样、代码沙箱判分与梯度更新的高效异构协同 |
| | 跨角色成组防死锁调度 | 联动[`KubeRay`](https://github.com/kuberay-project/kuberay)与[`Volcano`](https://github.com/volcano-sh/volcano) `PodGroup`确保采样组与训练组同时凑齐资源点火，避免单边就绪空挂等待 | |
| **实验跟踪与排障诊断**<br/>（`experiment-diag`） | 四阶段耗时拆解与告警快照 | 精确记录“提交→排队→拉镜像挂载→运行”分阶段耗时，关联节点硬件`Xid`与慢卡检测事件定位卡顿根因 | 让百机千进程黑盒训练状态透明可查，实现任意历史实验超参与指标一键对比复现 |
| | 多`Rank`流式日志与专属终端 | 默认置顶`Rank-0`并支持按节点/`Rank`过滤实时流与[`Loki`](https://github.com/grafana/loki)终态检索，提供仅创建人可进的受控容器排障终端 | |
| | 内嵌实验看板与血缘绑定 | 按需代理拉起[`TensorBoard`](https://github.com/tensorflow/tensorboard)并打通[`SwanLab`](https://github.com/SwanHubX/SwanLab) / [`MLflow`](https://github.com/mlflow/mlflow) / [`W&B`](https://github.com/wandb/wandb)离线同步，将最优`Checkpoint`自动关联实验曲线 | |
| **端到端模型生产流水线**<br/>（`pipeline`） | 版本化`DAG`跨算子编排 | 基于[`Argo`](https://github.com/argoproj/argo-workflows) `resource`模板串联就绪语料核验、`SFT`微调、`GRPO`对齐与扇出并发评测，支持步骤幂等缓存断点续跑 | 消除跨阶段夜间人工衔接空窗，以刚性评测红线守住生产模型入库质量关 |
| | 共享网盘原位零拷贝交接 | 同一流水线内经`MeshFS`工作区目录指针原位传递百`GB`中间权重，彻底规避阶段间重复上传下载`S3`开销 | |
| | 多维基准与盲测质量门禁 | 并发执行通用能力、企业加密盲测集与安全拒答红线评测，全部达标后自动回调`asset`模块固化定稿模型血缘 | |

## 交互式工作台核心痛点与治理设计

![交互式开发工作台三大生产顽疾与治理破局：研发时间分配洞察及整机拓扑碎片、端口路径越权与僵尸占卡治理对照](<assets/训练平台队列治理与开发工作台建设：多租隔离、WebIDE代理与SSH网关/image-2.webp>)

聚焦到算法工程师日常停留时间最长的第一入口——在大模型研发周期中，算法人员超过`80%`的日常时间消耗在阅读调试代码、验证分词与数据加载逻辑、编辑训练配置以及小样本前向验证上。若平台缺乏系统化的软件治理，仅粗暴地为每人拉起一个带卡静态`Pod`并开放`NodePort`，立刻就会引爆三类严重问题：

- **零碎交互调试切碎多机整卡训练拓扑**：一旦交互式开发容器随意落入多机分布式训练节点并占走`1`张卡，整台八卡机器便无法再承接要求整机独占的多机强同步训练作业，造成严重的算力拓扑碎片；
- **端口泛滥、路径割裂与东西向越权风险**：数百名开发者各自开启`Jupyter`、`WebIDE`与`SSH`会耗尽`NodePort`端口池；若开发机目录结构与正式训练任务不一致，代码转入分布式训练时便会频繁报路径错误；且团队共享工作空间下若缺乏私密属主拦截，极易引发个人未提交代码与密钥外泄；
- **全天候“僵尸占卡”拖垮算力周转率**：开发者申请算力卡连上本地`IDE`后开会或合上电脑数日未跑计算，加速卡显存被上下文持续锁死而核心计算利用率长期为`0%`。

## 训练平台资源队列分级治理设计

![训练平台四类负载资源队列分级准入治理：整机强同步、交互调试切分、无卡纯CPU默认态与潮汐可抢占队列契约](<assets/训练平台队列治理与开发工作台建设：多租隔离、WebIDE代理与SSH网关/image-3.webp>)

在[训推平台多租户角色与配额治理设计](/ai/thousand-gpu-cluster/multi-tenant-rbac-and-volcano-quota-governance)中，我们已经落地了大仓`queue`模块底层“关系库配额账本 + 事务发件箱 + `Server-Side Apply`”与`Volcano Queue`的双向同步底座。进入到**开发训练平台业务研发层**，仅仅同步`guarantee / deserved / capability`三水位数值远远不够——如果所有开发调试容器、单卡微调实验与百卡强同步预训练全部塞进同一个扁平队列，多机整卡拓扑瞬间就会被零碎任务切得支离破碎。

因此，训练平台不依赖易过时的特定硬件卡型号硬编码，而是通过**面向负载属性的四类资源队列分级准入契约**，将调度资源池与上层开发/训练业务彻底解耦：

| 资源队列类型 | 开发机准入开关<br/>（`allow_devbox`） | 底层资源形态与调度特征 | 典型承载负载与防碎片治理规则 |
| :--- | :---: | :--- | :--- |
| **整机强同步训练队列** | **强制关闭** | 绑定跨机无损`RDMA`整机池；启用`Gang`成组、`HyperNode`网络拓扑聚拢与整机`Binpack` | 专供整机卡数倍数（如`8`/`16`/`32`卡）的预训练、全参`SFT`与`RLHF`作业；**严禁单卡或开发机进入**，从源头杜绝整机被占碎 |
| **交互调试与切分队列** | **开启** | 对接专属调试池或[`HAMi`](https://github.com/Project-HAMi/HAMi) `vGPU / MIG`细粒度切分节点池；支持单卡与亚卡灵活分配 | 专供个人开发机按需挂卡与单机小样本前向验证；叠加四维复合判闲自动回收，保障高周转率 |
| **无卡纯`CPU`开发队列** | **开启（默认）** | 独立通用`CPU`节点池（`0 GPU`请求），大内存与高速共享网盘齐备 | 承载新建个人开发机的**默认`0-GPU`启动态**、数据脚本调试、`train.yaml`编写与轻量单元测试，零算力卡消耗 |
| **潮汐弹性可抢占队列** | **关闭** | 映射混部集群弹性资源池，`reclaimable: true`且绑定低优先级与`FinOps`折扣费率 | 夜间自动借用在线推理波谷空闲卡跑可断点续训任务与离线批量评测，白天业务高峰到来时可被平滑驱逐归还 |

在平台软件研发实现上，资源队列的业务治理重点落在控制面`queue`、`devbox`与`training`三个模块的显式契约协作上：

1. **准入开关与工作负载形态前置拦截**：前端创建个人开发机时，下拉队列列表通过`queue.ListQueues(Filter{AllowDevbox: true})`自动过滤掉所有整机训练队列；后端提交接口同样执行强校验，禁止通过`CLI`或接口绕过前端向整机训练队列强塞开发容器。
2. **整机形状对齐与超额排队不阻塞**：与通用无状态微服务不同，大模型强同步训练中机内`NVLink`与跨机`RDMA`带宽相差一个数量级，训练框架要求各节点卡数对称且运行中难以热迁移整理碎片——若平台随意将`8`卡任务拆散到多台机器走`RDMA`拼卡，或允许提交`12`卡跨机任务占去半台机器，既会导致通信性能骤降与同机邻居干扰，又会留下无法承接整机作业的半机碎卡。因此，面向整机训练队列提交跨节点作业（`NumNodes > 1`）时，控制面强制校验单节点卡数等于资源池物理整机卡数（如`8`卡机仅允许申请`16`/`24`/`32`卡等整机倍数），而具体物理机调度、拓扑亲和与网卡注入仍由平台完全屏蔽；同时延续前文[训推平台多租户与配额治理](/ai/thousand-gpu-cluster/multi-tenant-rbac-and-volcano-quota-governance)中剥离动态算力`ResourceQuota`的准则，允许团队按队列`capability`有序超额入队排队，并在队列监控看板上实时区分“**整机可用节点数**”与“**零散碎卡数**”（例如`8`台机器各剩`1`张卡时展示为`0`台整机与`8`张碎卡，防止仅显示“剩余`8`张空闲卡”却因分散在不同节点而无法拉起单机`8`卡任务误导算法人员）。
3. **跨队列借还与个人开发机属主隔离**：同部门虚拟团队可同时获授多条正交队列（如`llm-pretrain`整机队列 + `llm-dev`调试队列 + `cpu-dev`无卡队列），共享网盘目录权限保持一致，而个人开发机实例严格绑定创建人属主，同团队其他成员亦不可见、不可进入。

## 三大交互式工作台架构对比

![多租户交互式开发工作台三大建设架构与双平面网关对比：横向对照原生JupyterHub集中式架构、Kubeflow Notebooks服务网格架构及控制面devbox模块基于Informer路由配合七层WebIDE与四层SSH双网关架构](<assets/训练平台队列治理与开发工作台建设：多租隔离、WebIDE代理与SSH网关/image-1.webp>)

明确队列准入隔离契约后，围绕如何在[`Kubernetes`](https://kubernetes.io/)之上构建多租户交互开发工作台，业界主要有**三种典型架构方案**。

### 原生JupyterHub加KubeSpawner集中式架构

直接部署开源社区[`Zero to JupyterHub with Kubernetes`](https://github.com/jupyterhub/zero-to-jupyterhub-k8s)（`Z2JH`）套件，由中心有状态`Hub`进程调用[`KubeSpawner`](https://github.com/jupyterhub/kubespawner)在单集群内拉起单用户`Pod`，并通过内置[`Configurable HTTP Proxy`](https://github.com/jupyterhub/configurable-http-proxy)转发网页流量。

- **架构特点**：`Jupyter`生态成熟；但中心`Hub`紧耦合于单一集群，难以融入企业统一大仓的多集群队列配额账本，且仅支持七层`HTTP`转发，**不支持本地`VSCode / Cursor Remote-SSH`四层直连**，闲置清理会直接销毁实例而非无损切回`0-GPU`模式。
- **适用场景**：**小规模、单集群且仅使用浏览器`Notebook`做数据分析的科研或教学环境**。

### Kubeflow Notebooks加Istio服务网格架构

采用[`Kubeflow`](https://github.com/kubeflow/kubeflow)社区的[`Notebook CRD`](https://www.kubeflow.org/docs/components/notebooks/)控制器管理`StatefulSet`，每个实例自动生成[`Istio`](https://github.com/istio/istio) `VirtualService`路径路由规则。

- **架构特点**：声明式调谐稳定性优于单点`Hub`进程；但强依赖重量级`Istio`服务网格，基于路径前缀重写（`URI Prefix Rewrite`）经常导致`WebIDE`或内部调试网页静态资源`404`，同样缺乏原生多租户`SSH`单端口复用网关。
- **适用场景**：**集群已全面运维`Istio`网格、仅需网页端交互访问的单集群团队**。

### 大仓自研devbox模块加南北向七/四层双网关架构

吸收`JupyterHub`简洁的单用户容器环境变量契约，遵循前文确立的高性价比**控制面`SharedInformer`无侵入方案**——无需在数据面维护重型自定义`DevBox Operator`，由大仓控制面`devbox`模块直接通过`Server-Side Apply`编排开发容器、依托本地`SlimPodInformer`内存索引实时维护实例路由快照，并在南北向入口并列构建**无状态七层`WebIDE`泛域名动态代理**与**四层单端口`SSH`协议复用网关**。该路线的代价在于需要平台团队自行研发与维护泛域名代理、`SSH`协议路由网关及判闲控制器，研发与维护投入高于直接复用开源套件，但能够深度贴合多集群配额治理与本地重度`IDE`研发习惯：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 24, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Clients ["<span style='white-space:nowrap'><b>① 多模态研发接入端</b></span>"]
        direction LR
        Browser["<b>浏览器免配置接入</b><br/>内置 tmux 终端 / 在线文件树<br/>JupyterLab / VSCode Web"]
        LocalIDE["<b>本地重度 IDE 直连 (:2222)</b><br/>VSCode / Cursor / PyCharm<br/>Remote-SSH 与端口转发"]
        Browser ~~~ LocalIDE
    end

    subgraph Gateways ["<span style='white-space:nowrap'><b>② 无状态南北向双接入层</b></span>"]
        direction LR
        L7["<b>七层泛域名 WebIDE 代理</b><br/>会话属主核验 · 内部 Token 代填"]
        L4["<b>四层 SSH 单端口复用网关</b><br/>解析 user=ws.inst · 公钥属主鉴权"]
        L7 ~~~ L4
    end

    subgraph DataPlane ["<span style='white-space:nowrap'><b>③ 开发准入队列与自动治理闭环</b>（0-GPU 默认池 / 按需算力池）</span>"]
        direction LR
        Pod["<b>非特权开发容器（OpenLDAP UID/GID）</b><br/>tmux 会话 · Jupyter (:8888) · WebIDE (:8080)<br/>用户态 sshd (:2222) · 挂载 MeshFS 共享网盘"]
        Culler["<b>master_only 四维复合判闲器</b><br/>过滤心跳噪声 · 节流汇聚人类交互时刻<br/>超阈值自动回收算力 / 切回 0-GPU"]
        Culler -.->|"<span style='white-space:nowrap'>调谐实例运行态</span>"| Pod
    end

    Clients ==>|"<span style='white-space:nowrap'>HTTPS / WebSocket 与 SSH(:2222) 双路接入</span>"| Gateways
    Gateways ==>|"<span style='white-space:nowrap'>鉴权透传开发容器 · 同步节流上报人类真实交互时刻</span>"| DataPlane

    classDef c1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c4 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class Browser,LocalIDE c1;
    class L7,L4 c2;
    class Pod c3;
    class Culler c4;

    style Clients fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Gateways fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style DataPlane fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
```

三种交互式开发工作台方案在接入形态、治理能力与自研投入上的权衡如下（企业可按研发规模、终端习惯与平台人力预算灵活选择）：

| 评估维度 | 原生[`JupyterHub`](https://github.com/jupyterhub/jupyterhub) + [`KubeSpawner`](https://github.com/jupyterhub/kubespawner) | [`Kubeflow Notebooks`](https://www.kubeflow.org/docs/components/notebooks/) + [`Istio`](https://github.com/istio/istio) | 自研`devbox`模块 + 七/四层双网关 |
| :---: | :--- | :--- | :--- |
| **多集群与多终端兼容** | 单集群为主，仅限`Jupyter` | 单集群依赖`Istio`，路径重写易错 | 原生跨集群，内置终端、`WebIDE`与`SSH`全覆盖 |
| **本地`Remote-SSH`接入** | 不支持（需额外暴露`NodePort`） | 不支持四层`SSH`身份路由 | 单`:2222`端口免插件按身份路由至任意容器 |
| **算力节省与防碎片治理** | 超时粗暴删`Pod` | 仅支持手动启停 | 队列准入隔离 + 默认`0-GPU` + 四维判闲无损休眠 |
| **平台自研与维护成本** | **极低**（开源开箱即用） | 中（需运维`Istio`与`Kubeflow`套件） | **中高**（需自研维护双网关、路由缓存与判闲器） |
| **典型适用场景** | 小型纯`Notebook`科研与教学环境 | 已重度运维`Istio`的单集群团队 | 具备平台自研能力、兼顾多集群与本地`IDE`的企业研发团队 |

## 关键子模块核心设计要点

![交互式开发工作台核心子模块设计：七层泛域名内存代理、四层单端口SSH复用避坑与三态无损休眠及四维复合判闲](<assets/训练平台队列治理与开发工作台建设：多租隔离、WebIDE代理与SSH网关/image-4.webp>)

### Web保活终端、在线文件编辑与七层泛域名代理要点

为了让开发者打开浏览器即可高效改代码、准备`train.yaml`或盯盘，网页接入层需重点落实三项设计细节：

1. **一次性票据鉴权与[`tmux`](https://github.com/tmux/tmux)断线保活终端**：对于控制台内嵌的多页签`Web`终端，前端发起连接前先向控制面申请绑定实例与创建人身份的短期一次性票据（存储于`MySQL`账本库，使无状态控制面任意副本均可完成`WebSocket`握手鉴权）；容器侧自动附着或新建命名`tmux`会话，确保无论用户笔记本网络闪断还是平台后端滚动发布，终端内正在运行的脚本与上下文输出均毫发无损。
2. **在线文件树防路径穿越与并发乐观锁**：针对控制台提供的在线工作区文件浏览与轻量代码编辑器（如基于[`CodeMirror`](https://github.com/codemirror/dev)），服务端读写接口必须对目标路径执行严格的`filepath.Clean`与工作区根目录前缀校验，彻底封堵`..`目录穿越越权；保存文件时强制比对基准内容`SHA-256`摘要（乐观锁），防止用户在网页编辑器与本地`SSH`终端同时修改同一文件造成静默覆盖。
3. **摒弃动态`Ingress`重载，采用单条泛域名内存路由**：若每启停一个开发机就修改`Kubernetes Ingress`，底层[`NGINX`](https://nginx.org/)频繁`reload`会批量掐断线上`Jupyter` [`ZeroMQ`](https://github.com/zeromq/libzmq)与[`code-server`](https://github.com/coder/code-server)的`WebSocket`长连接，且共享主域名路径极易导致同源`Cookie`串扰与内部预览应用（如[`TensorBoard`](https://github.com/tensorflow/tensorboard)、[`Gradio`](https://github.com/gradio-app/gradio)）静态资源`404`。采用泛域名`https://<inst>--<ws>--<port>.ide.ai.internal`配合网关内存`Informer`路由表，可实现**零重载不断流、独占浏览器`Origin`安全沙箱以及容器内任意监听端口即开即看**，并由网关校验创建人会话后在转发头自动代填容器内部随机`Token`。

### 四层容器SSH单端口复用与环境变量保留要点

针对重度依赖本地`VSCode / Cursor Remote-SSH`的算法工程师，平台无需消耗任何宿主机`NodePort`，也不要求用户在本地电脑安装专有代理工具，而是利用`SSH`协议（`RFC 4252`）握手阶段明文传递用户名与公钥的特征实现**单端口多租复用**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 26, "width": 150, "height": 54, "messageMargin": 36, "boxMargin": 14, "noteMargin": 12, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant IDE as 本地 IDE<br/>VSCode / Cursor SSH
    participant GW as 四层 Go SSH<br/>复用网关 (:2222)
    participant Auth as 平台公钥库与<br/>实例路由缓存
    participant Pod as 目标开发容器<br/>用户态 sshd (:2222)

    rect rgb(239, 246, 255)
        Note over IDE,Auth: 阶段一：属主公钥鉴权与路由定位
        IDE->>GW: TCP 连接 :2222 发起握手<br/>User = "ws-llm.dev-01", PubKey
        GW->>Auth: 校验 PubKey 是否为实例创建人<br/>并查询目标开发容器 Pod IP
        Auth-->>GW: 鉴权通过，返回容器内网地址<br/>与内部跳板凭证
    end

    rect rgb(240, 253, 250)
        Note over IDE,Pod: 阶段二：多路 Channel 透明复用与人工活跃采集
        GW->>Pod: 以容器真实非 root 用户名<br/>拨号目标 Pod 2222 端口
        IDE->>GW: 建立多路 Channel<br/>session / sftp / direct-tcpip
        GW->>Pod: 透明双向转发全部 Channel<br/>仅在捕获 PTY 人类输入时刷新活跃时间戳
    end
```

:::warning 关键避坑要点：非特权SSHD启动与动态环境变量保留
1. **非`root`用户态运行`sshd`**：开发容器严禁使用`root`运行守护进程，应在启动入口脚本中于共享网盘持久化目录（如`~/.platform-sshd/`）生成容器专属`HostKey`（保证实例休眠重启后`SSH`指纹不变，避免客户端频繁弹出中间人警告）与独立监听`2222`端口的`sshd_config`。
2. **防止`SSH`登录会话丢失`Kubernetes`注入环境**：[`OpenSSH`](https://www.openssh.org/)拉起登录`Shell`时会清空`PID 1`父进程环境变量！容器入口脚本必须在启动`sshd`前，将`Kubelet`与设备插件动态注入的`CUDA_VISIBLE_DEVICES`、`NVIDIA_VISIBLE_DEVICES`、`LD_LIBRARY_PATH`、`NCCL_*`等关键变量导出写入`~/.platform_env.sh`并由`~/.bashrc`自动加载，否则用户通过`Remote-SSH`连入后执行`torch.cuda.is_available()`会异常返回`False`。
:::

### 三态无损生命周期与四维复合判闲要点

为彻底治理“僵尸占卡”且绝不丢失开发现场，开发实例状态机设计为**无卡编辑态（`RunningCPUOnly`，默认创建态）**、**带卡调试态（`RunningGPU`）**与**零算力休眠态（`Hibernated`，销毁计算`Pod`释放算力配额，但完整保留高速共享网盘个人目录与容器固化镜像引用）**三态可逆切换：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 44, "rankSpacing": 56, "padding": 16}}}%%
flowchart LR
    S0(["<b>新建默认态</b><br/>0-GPU 启动"]) ==> CPU["<b>RunningCPUOnly</b><br/>零算力消耗<br/>改代码与查日志"]
    CPU ==>|"按需申请<br/>算力挂卡"| GPU["<b>RunningGPU</b><br/>带卡交互调试<br/>与小样本验证"]
    GPU ==>|"四维判闲超阈值<br/>释放算力 · 保留现场"| HIB["<b>Hibernated</b><br/>零资源占用<br/>休眠保留网盘"]
    HIB -.->|"默认无卡秒级唤醒"| CPU
    HIB -.->|"原规格带卡唤醒"| GPU

    classDef init fill:#F1F5F9,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef cpu fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef gpu fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef hib fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class S0 init;
    class CPU cpu;
    class GPU gpu;
    class HIB hib;
```

在设计自动判闲器时，必须规避一个高频工程陷阱：**当用户本地挂着`VSCode Remote-SSH`锁屏离开时，`VSCode Server`后台进程每隔十余秒就会自动产生心跳读写与非交互通道流量**——若仅凭“存在活跃`SSH`连接”判定，容器将永远无法休眠；反之，若仅看“`GPU`利用率为`0%`”就一刀切关停，正在容器内用多线程`CPU`预处理脚本或认真敲代码的工程师会被误杀断连。

因此，平台采用**四维复合交集判闲准则**（仅当以下四项同时满足超过配置闲置窗口，且提前发送飞书/消息通知无人续期时，才回收算力）：

| 判闲信号维度 | 采集源与判定条件 | 防误判与防漏判工程作用 |
| :--- | :--- | :--- |
| **`GPU`核心计算静默** | 经[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)查询[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter) `v4.x`采集的加速卡利用率`< 2%` | 保障正在执行训练步调试或前向推理的实例不被中断 |
| **显存读写带宽静默** | 连续观察窗口内`DCGM`显存读写带宽活动接近`0%` | 精准揪出仅执行`import torch`占住显存却毫无核函数调度的空挂进程 |
| **容器`CPU`负载低谷** | 容器`cgroup cpu.stat`平均占用`< 0.3 Core` | **保护正在使用`CPU`编译扩展算子、转换数据格式或跑单元测试的开发者** |
| **网关真实人类交互静默** | 内核单元格执行与交互式`PTY`标准输入静默超阈值 | **彻底过滤`VSCode Server`后台自动心跳包，只统计真实键盘输入与代码执行** |

## 单端口多租SSH复用网关参考代码

下面给出大仓`apps/backend/internal/service/devbox/sshgw`子模块中，基于[`golang.org/x/crypto/ssh`](https://pkg.go.dev/golang.org/x/crypto/ssh)实现单端口多租身份路由、`session / direct-tcpip`多通道透明桥接以及过滤后台心跳的真实`PTY`输入活跃度采样**关键功能代码参考示例**：

```go
// apps/backend/internal/service/devbox/sshgw/proxy_ref.go —— 单端口多租 SSH 协议路由与交互活跃度采样核心参考示例
package sshgw

import (
	"bytes"
	"fmt"
	"io"
	"net"
	"strings"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/ssh"
)

// InstanceResolver 由大仓 devbox 模块基于控制面 SharedInformer 内存索引实现：O(1) 校验创建人权限并解析目标 Pod IP（零 APIServer 实时查询）
type InstanceResolver interface {
	AuthorizeOwner(workspace, instance string, pubKey ssh.PublicKey) (podAddr, linuxUser string, err error)
	RecordHumanActivity(workspace, instance string, at time.Time)
}

func BuildGatewayServerConfig(hostSigner ssh.Signer, resolver InstanceResolver) *ssh.ServerConfig {
	cfg := &ssh.ServerConfig{
		PublicKeyCallback: func(conn ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			// 解析标准登录用户名契约：ssh <workspace>.<instance>@ssh.ai.internal -p 2222
			parts := strings.SplitN(conn.User(), ".", 2)
			if len(parts) != 2 {
				return nil, fmt.Errorf("expected user format <workspace>.<instance>, got %q", conn.User())
			}
			podAddr, linuxUser, err := resolver.AuthorizeOwner(parts[0], parts[1], key)
			if err != nil {
				return nil, err
			}
			return &ssh.Permissions{
				Extensions: map[string]string{
					"ws": parts[0], "inst": parts[1], "pod_addr": podAddr, "linux_user": linuxUser,
				},
			}, nil
		},
	}
	cfg.AddHostKey(hostSigner)
	return cfg
}

func HandleTenantConn(raw net.Conn, srvCfg *ssh.ServerConfig, internalSigner ssh.Signer, resolver InstanceResolver) {
	defer raw.Close()
	downConn, downChans, downReqs, err := ssh.NewServerConn(raw, srvCfg)
	if err != nil {
		return
	}
	defer downConn.Close()
	go ssh.DiscardRequests(downReqs)

	ext := downConn.Permissions.Extensions
	upConn, err := ssh.Dial("tcp", ext["pod_addr"], &ssh.ClientConfig{
		User:            ext["linux_user"],
		Auth:            []ssh.AuthMethod{ssh.PublicKeys(internalSigner)},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(), // 受控集群内网 Pod 跳板连接
		Timeout:         8 * time.Second,
	})
	if err != nil {
		return
	}
	defer upConn.Close()

	var lastTouchUnix atomic.Int64
	markInteractive := func() {
		now := time.Now()
		// 60 秒节流合并上报一次真实交互时刻，消除高频按键对控制面的写压力
		if now.Unix()-lastTouchUnix.Load() >= 60 {
			lastTouchUnix.Store(now.Unix())
			resolver.RecordHumanActivity(ext["ws"], ext["inst"], now)
		}
	}

	// 同时支持交互终端/SFTP (session) 与本地 IDE 端口转发 (direct-tcpip)
	for ch := range downChans {
		go bridgeChannel(ch, upConn, markInteractive)
	}
}

func bridgeChannel(newChan ssh.NewChannel, upClient *ssh.Client, onHumanInput func()) {
	kind := newChan.ChannelType()
	if kind != "session" && kind != "direct-tcpip" {
		_ = newChan.Reject(ssh.UnknownChannelType, "unsupported channel")
		return
	}
	upChan, upReqs, err := upClient.OpenChannel(kind, newChan.ExtraData())
	if err != nil {
		_ = newChan.Reject(ssh.ConnectionFailed, err.Error())
		return
	}
	downChan, downReqs, err := newChan.Accept()
	if err != nil {
		upChan.Close()
		return
	}

	var isInteractivePTY atomic.Bool
	go func() {
		for req := range downReqs {
			if req.Type == "pty-req" || req.Type == "shell" {
				isInteractivePTY.Store(true)
			}
			ok, _ := upChan.SendRequest(req.Type, req.WantReply, req.Payload)
			if req.WantReply {
				_ = req.Reply(ok, nil)
			}
		}
	}()
	go func() {
		for req := range upReqs {
			ok, _ := downChan.SendRequest(req.Type, req.WantReply, req.Payload)
			if req.WantReply {
				_ = req.Reply(ok, nil)
			}
		}
	}()

	done := make(chan struct{}, 2)
	go func() {
		buf := make([]byte, 32*1024)
		for {
			n, rErr := downChan.Read(buf)
			if n > 0 {
				// 仅当通道为交互式 PTY 且非空心跳字节时才触发活跃续期，免疫 VSCode Server 后台轮询干扰
				if isInteractivePTY.Load() && !bytes.Equal(buf[:n], []byte{0x00}) {
					onHumanInput()
				}
				_, _ = upChan.Write(buf[:n])
			}
			if rErr != nil {
				_ = upChan.CloseWrite()
				break
			}
		}
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(downChan, upChan)
		_ = downChan.CloseWrite()
		done <- struct{}{}
	}()
	<-done
	<-done
	downChan.Close()
	upChan.Close()
}
```

## 总结

多租户交互式开发工作台是衔接算法团队日常编码生产力与集群算力周转效率的关键阀门，其软件架构设计围绕四条主线闭环：

1. **以队列准入开关与默认`0-GPU`模式守护整机拓扑**：脱离易过时的特定硬件卡型号依赖，通过队列准入开关将交互调试与多机整卡训练队列软件隔离，并以默认无卡启动承载日常编码配置工作，从源头杜绝拓扑碎片与空挂浪费。
2. **统一共享网盘逻辑路径与断线保活体验**：绑定真实非`root`数字`UID/GID`挂载高速共享网盘，保证开发调试与正式训练任务路径一致；结合[`tmux`](https://github.com/tmux/tmux)会话保活与路径规范化乐观锁编辑器，兼顾可靠性与创建人私密安全。
3. **双平面无状态网关消除了`NodePort`与重载闪断**：七层网关依托泛域名与内存路由表实现浏览器`Origin`隔离与内部端口即开即看；四层网关基于[`Go x/crypto/ssh`](https://pkg.go.dev/golang.org/x/crypto/ssh)在单一端口免插件打通本地重度`IDE Remote-SSH`直连。
4. **四维复合判闲与三态休眠最大化算力周转**：联合计算核心活跃度、显存带宽、容器`CPU`水位与真实`PTY`交互帧过滤后台心跳伪活跃，在回收闲置算力的同时无损保留共享网盘工作现场。

## 参考资料

- [JupyterHub Documentation: Single-User Server Environment Contract](https://jupyterhub.readthedocs.io/en/stable/reference/spawners.html)
- [Zero to JupyterHub with Kubernetes (Z2JH) & KubeSpawner](https://github.com/jupyterhub/zero-to-jupyterhub-k8s)
- [Kubeflow Notebooks: Cloud-Native Interactive Workbench Component](https://www.kubeflow.org/docs/components/notebooks/)
- [Coder & code-server Official Guide: Running VS Code Behind Reverse Proxies](https://coder.com/docs/code-server/guide)
- [Kubeflow Trainer v2: Cloud-Native Distributed Training Operator](https://github.com/kubeflow/trainer)
- [KubeRay: Running Ray Applications & RLHF Workloads on Kubernetes](https://github.com/kuberay-project/kuberay)
- [CNCF Volcano: Cloud-Native Batch & Gang Scheduling System](https://github.com/volcano-sh/volcano)
- [verl (Volcano Engine Reinforcement Learning for LLMs) & OpenRLHF](https://github.com/verl-project/verl)
- [SwanLab & MLflow: Open-Source Experiment Tracking and Visualization](https://github.com/SwanHubX/SwanLab)
- [Go Extended Cryptography Package: golang.org/x/crypto/ssh Server & Channel Multiplexing](https://pkg.go.dev/golang.org/x/crypto/ssh)
- [RFC 4254: The Secure Shell (SSH) Connection Protocol](https://datatracker.ietf.org/doc/html/rfc4254)
