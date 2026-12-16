---
slug: "/ai/thousand-gpu-cluster/end-to-end-model-production-pipeline-dag-and-quality-gate"
title: "55 | 端到端模型生产流水线（Pipeline）：语料衔接、微调对齐与评测准入"
hide_title: true
keywords:
  - 千卡集群实战
  - 模型自动化流水线
  - Pipeline编排引擎
  - DAG工作流
  - Argo Workflows
  - Kubeflow Pipelines
  - Apache Airflow
  - 语料快照校验
  - 监督微调SFT
  - 强化学习对齐
  - 自动化基准评测
  - lm-evaluation-harness
  - 质量门禁核验
  - 模型制品交接
  - 血缘可追溯
  - Ubuntu 26.04实践
description: "手工串行衔接语料准备、微调对齐与基准评测不仅造成夜间算力空窗闲置，更易让失血缘或退化模型流入线上。对比三大工作流引擎，设计基于Argo原生资源模板的DAG流水线、共享网盘原位零拷贝交接与委托独立评测质量门禁准入实现。"
toc_max_heading_level: 3
date: "2026-12-04"
last_update:
  date: "2026-12-15"
---

## 手工串行痛点与引擎对比

![大模型长周期生产演进痛点与三大工作流编排引擎对比：手工串行三大顽疾及Kubeflow Pipelines、Apache Airflow与Argo Workflows选型边界](<assets/端到端模型生产流水线（Pipeline）建设：串联语料、微调对齐与评测准入/image.webp>)

在前面的文章中，我们已经逐一建成了同步预训练与微调、强化学习异构后训练、作业排障诊断以及实验跟踪复现模块。然而在真实的企业大模型量产迭代中，**一颗生产可用模型的交付从来不是单次训练作业的终点，而是一条横跨就绪语料核验、继续预训练、监督微调（`SFT`）、强化学习对齐（`GRPO / RLHF`）直至多维基准核验与定稿入库的长周期演进链路**。

若缺乏标准化的端到端模型生产流水线（大仓`apps/backend/internal/service/pipeline`模块），完全依赖算法工程师人工盯盘串行触发各个环节，很快就会暴露三大工程顽疾：

- **夜间跨阶段衔接空窗造成严重算力闲置**：`SFT`微调往往在凌晨`02:00`跑完退出，而负责拉起下一棒`GRPO`对齐与跑基准评测的工程师要到次日上午`10:00`才上班——中间`8`小时宝贵的整机算力窗口白白空置，大幅拉长模型迭代周期；
- **大体积中间产物重复搬运与路径错传**：阶段间若靠人工复制数百`GB`的`Checkpoint`目录或手抄配置路径，不仅在存储侧制造海量冗余读写，还极易把上一轮旧权重误传给下游对齐或评测脚本；
- **缺乏刚性自动化质量门禁（`Quality Gate`）放任退化模型入库**：领域微调提升了垂类任务得分，却可能引发通用逻辑退化（灾难性遗忘）或安全拒答护栏失守；无自动门禁拦截直接入库，会将质量与合规风险传导至在线服务。

围绕如何在云原生集群之上构建模型生产`DAG`（有向无环图）编排底座，业界主要有**三种主流工作流架构路线**。

### Kubeflow Pipelines专用机器学习流水线架构

采用[`Kubeflow`](https://github.com/kubeflow/kubeflow)生态内的[`Kubeflow Pipelines`](https://github.com/kubeflow/pipelines)（`KFP v2`），用户使用专属`Python @dsl.pipeline`装饰器编写步骤组件并编译为中间`IR YAML`提交运行。

- **架构特点**：内置机器学习元数据（`MLMD`）视图；但整套控制面强耦合`MySQL` / [`MinIO`](https://github.com/minio/minio)等多套外围有状态组件，专属`Python DSL`对直接编排外部异构`Kubernetes CRD`（如联动[`Volcano`](https://github.com/volcano-sh/volcano)队列的`VolcanoJob`与[`RayJob`](https://github.com/kuberay-project/kuberay)）链路冗长。
- **适用场景**：**已全套运维`Kubeflow`单体生态、且流水线内以单容器轻量脚本步骤为主的小型算法团队**。

### Apache Airflow传统调度器架构

利用数据工程领域普及度高的[`Apache Airflow`](https://github.com/apache/airflow)（通过`KubernetesPodOperator`）按拓扑或日度计划触发容器作业。

- **架构特点**：外部数仓连接器生态丰富，擅长离线`ETL`定时批调度；但其核心并非云原生声明式控制器，轮询长周期分布式`CRD`状态时传感器开销较高，且缺乏原生容器制品与共享存储卷生命周期协同。
- **适用场景**：**上游离线数据湖定时采集与数仓调度（适合作为向数据处理模块投递原始资料的上游系统，而非智算集群内训练编排器）**。

### Argo Workflows云原生DAG引擎加流水线模块架构

在大仓控制面构建高层业务流水线模块（`apps/backend/internal/service/pipeline`），底层委托`CNCF`毕业级云原生工作流引擎**[`Argo Workflows`](https://github.com/argoproj/argo-workflows) `v4.0+`（`argoproj.io/v1alpha1`）**驱动`DAG`状态机推进：

![Argo WorkflowController核心调谐与模板分发机制：控制器监听Workflow变更后统一创建持久化卷，按DAG或Steps拓扑解析Container、Script与原生Kubernetes Resource模板并驱动节点执行](</attachments/KubernetesArgoController.webp>)

- **架构特点**：完全基于原生`Kubernetes CRD`的轻量架构，内置**`resource`原生资源模板**——可直接声明式下发并监听`VolcanoJob`、`RayJob`等任意自定义资源到达终态（`successCondition / failureCondition`），原生支持扇出（`Fan-Out`）并发评测与扇入（`Fan-In`）门禁汇总。
- **适用场景**：**需要跨`SPMD`同步微调、异构`RLHF`与并发基准评测无缝编排的大规模云原生训练体系**。

| 评估维度 | [`Kubeflow Pipelines`](https://github.com/kubeflow/pipelines) (`KFP`) | [`Apache Airflow`](https://github.com/apache/airflow) | **[`Argo Workflows`](https://github.com/argoproj/argo-workflows)** + 大仓`pipeline`模块 |
| :---: | :--- | :--- | :--- |
| **异构`CRD`原生编排力** | 偏弱（依赖外层组件包装桥接） | 中等（轮询传感器开销较高） | **较强（原生`resource`模板直接调谐各类训练`CRD`）** |
| **系统轻量化与可维护性** | 重（外围依赖有状态服务多） | 中重（独立调度器与元数据库） | **轻量（单一`Controller`原生融入`K8s`生态）** |
| **核心适用边界** | **纯`Python DSL`单容器实验流** | **上游数仓离线`ETL`定时编排** | **集群内多阶段模型微调、后训练对齐与评测门禁流水线** |

综合集群内跨`VolcanoJob / RayJob`异构`CRD`调谐能力与控制面轻量化诉求，**本专栏后文流水线模块设计、编排准则与实战清单均选用第三种「`Argo Workflows v4.0+` + 大仓`pipeline`控制面模块」架构展开**；若团队已全套运维`Kubeflow`单体栈且以轻量`Python`脚本步骤为主，或侧重上游离线数仓定时`ETL`调度，则可分别沿用`Kubeflow Pipelines`与`Apache Airflow`。

## 流水线模块与跨算子编排设计

![基于Argo Workflows的跨算子DAG流水线编排设计：原生resource模板委托VolcanoJob与RayJob、共享网盘原位零拷贝交接与步骤级幂等缓存](<assets/端到端模型生产流水线（Pipeline）建设：串联语料、微调对齐与评测准入/image-1.webp>)

在大仓`apps/backend/internal/service/pipeline`模块中，复杂的模型量产链路被抽象为**版本化流水线定义（`PipelineTemplate`）**与**不可变运行实例（`PipelineRun`）**，由控制面通过`Server-Side Apply`下发`Argo Workflow`并依托`DynamicSharedInformer`增量同步各`DAG`节点状态，在工程实现上严守三项核心准则：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 50, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph TrainPipe ["<span style='white-space:nowrap'><b>上游：数据准入与两阶段异构训练编排（Argo Workflows v4.0+ DAG）</b></span>"]
        direction LR
        S1["<b>① 就绪语料快照核验</b><br/>校验上游数据集版本摘要<br/>投影只读影子 PVC"] ==> S2["<b>② 监督微调（SFT）</b><br/>Argo resource 模板委托<br/>VolcanoJob（多机 RDMA）"] ==> S3["<b>③ 强化学习对齐（GRPO）</b><br/>Argo resource 模板委托<br/>KubeRay RayJob（异构成组）"]
    end

    subgraph EvalGate ["<span style='white-space:nowrap'><b>下游：委托独立评测并发核验与质量门禁晋升</b></span>"]
        direction LR
        subgraph EvalPar ["<span style='white-space:nowrap'><b>④ 扇出并发三维评测</b></span>"]
            direction TB
            E1["<b>④a 通用推理与私域盲测</b><br/>MMLU-Pro / GSM8K / 加密金标集"]
            E2["<b>④b 代码与安全红队扫描</b><br/>HumanEval / 越狱拒答红线集"]
        end
        S5["<b>⑤ 质量门禁裁决与制品入库</b><br/>核验基线增量与安全红线<br/>定稿分片归档至 XSKY XEOS"]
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

1. **严禁单`Pod`硬跑分布式训练，统一经`resource`模板委托专业算子**：切忌用`Argo`常规单机`container`步骤直接跑大模型训练！正确做法是由`Argo`专职驱动控制流，遇到训练节点时通过`resource`模板下发前两篇经预检与五道安全基线注入渲染好的`VolcanoJob`或`RayJob`，既完整继承`Volcano`成组调度与`HyperNode`拓扑聚拢，又能通过`setOwnerReference: true`在取消流水线时自动级联清理子训练作业。
2. **“共享网盘原位驻留大权重 + 轻量参数传递目录指针”零拷贝原则**：切勿配置`Argo Artifact`在每个阶段末尾将`150 GB`中间检查点打包上传`S3`、下一阶段再拉取解压！同一`PipelineRun`内的`SFT`、`GRPO`与评测沙箱共享挂载同一工作空间`XSKY MeshFS`高速网盘，上游将产物落盘至`/workspace/pipelines/<run-id>/sft-ckpt`，仅通过`Argo Parameters`传递百字节级的相对路径指针与`SHA-256`清单摘要（规避`Kubernetes Annotation 256 KB`上限）；**唯有最终通过全部质量门禁的定稿模型，才并发分片固化至`XSKY XEOS`对象存储事实源**。
3. **步骤级幂等缓存（`Memoization`）与失败节点断点续跑（`Retry from Failed Node`）**：基于“输入数据集快照哈希 + 基座版本 + 步骤模板超参哈希 + 镜像`@sha256`”生成确定性步骤签名；当流水线在末端评测或`GRPO`环节因阈值配置失误中断时，修正后重跑可直接秒级跳过耗时十余小时且输入未变的`SFT`阶段，原位复用已落盘的中间权重。

## 委托独立评测门禁与制品交接设计

![委托独立评测平台的三维质量门禁与模型制品血缘晋升：通用基准防遗忘、私域加密盲测防注水、安全红线一票否决与XEOS定稿入库](<assets/端到端模型生产流水线（Pipeline）建设：串联语料、微调对齐与评测准入/image-2.webp>)

流水线的出口关卡是**自动化评测与质量门禁裁决**。为彻底杜绝训练侧“运动员兼裁判”主观放行或训练语料混入公开测试集引发的刷分虚高，`pipeline`模块**不在内部私设裁判题库，而是通过显式内部接口委托下一节独立的[模型评测与安全准入平台](/ai/thousand-gpu-cluster/llm-api-benchmarking-ttft-tpot-goodput-and-anti-gaming-evaluation)（大仓`eval`模块）**并发执行三道刚性门禁：

| 门禁核验维度 | 典型评测引擎与测试集 | 流水线质量门禁（`Quality Gate`）准入红线 |
| :--- | :--- | :--- |
| **通用推理与专业能力** | [`lm-evaluation-harness`](https://github.com/EleutherAI/lm-evaluation-harness) / [`EvalScope`](https://github.com/modelscope/evalscope)（`GPQA`、`MMLU-Pro`、`GSM8K`、`HumanEval`） | 目标领域核心指标相比父基座显著提升，且非目标通用推理维度退化幅度不越界（如`>= -1.0%`防灾难性遗忘） |
| **企业私域防注水盲测** | 独立加密托管的私域黄金回归集（对算法研发隐藏样本明文并定期轮换） | 剥离公开题库过拟合水分，真实业务场景准确率与工具调用遵循率不低于当前线上基线模型 |
| **安全合规一票否决线** | [`NVIDIA Garak`](https://github.com/NVIDIA/garak)越狱攻击探针、隐私套取与`JSON Schema`结构校验 | **硬红线一票否决**：高危安全违规率严格`<= 0.5%`，结构化格式解析错误率`<= 1.0%` |

唯有当独立`eval`模块签发全绿`PASS`凭证后，流水线收尾步骤才会调用`asset`模块定稿接口，把“上游就绪语料快照`ID` + `SFT/GRPO`训练作业与实验快照`ID` + 独立评测准入报告摘要”一并写入模型版本不可变血缘链，并正式晋升为`Released`状态交付下游无状态推理部署。

## 流水线配置与门禁参考实现

### Ubuntu 26.04环境Argo流水线模板实操

在`Ubuntu 26.04 LTS`管理终端部署`Argo Workflows v4.0+`控制器（携带`CEL`校验规则的完整`CRD`需执行`kubectl apply --server-side`安装）并配置最小命名空间`RBAC`后，下发串联`VolcanoJob`微调、扇出并发评测与门禁晋升的生产级`WorkflowTemplate`参考清单：

```yaml
# llm-sft-eval-pipeline.yaml —— 基于高速共享网盘零拷贝衔接 VolcanoJob 与并发评测门禁的流水线模板
apiVersion: argoproj.io/v1alpha1
kind: WorkflowTemplate
metadata:
  name: llm-sft-eval-promote
  namespace: ws-llm
spec:
  entrypoint: main-dag
  ttlStrategy:
    secondsAfterCompletion: 86400
  arguments:
    parameters:
      - { name: run-id, value: "pipe-20261215-01" }
      - { name: base-model-pvc, value: "model-qwen25-72b-v1" }
      - { name: dataset-subpath, value: "datasets/domain-sft-v3" }
  volumes:
    - name: shared-work
      persistentVolumeClaim: { claimName: pvc-ws-llm-work }
    - name: ro-base-model
      persistentVolumeClaim: { claimName: "{{workflow.parameters.base-model-pvc}}", readOnly: true }

  templates:
    - name: main-dag
      dag:
        tasks:
          - name: sft-train
            template: run-volcano-sftjob
          - name: eval-reasoning
            dependencies: [sft-train]
            template: run-lm-eval
            arguments:
              parameters: [{ name: suite, value: "mmlu_pro,gsm8k" }]
          - name: eval-safety
            dependencies: [sft-train]
            template: run-lm-eval
            arguments:
              parameters: [{ name: suite, value: "enterprise_safety_guard" }]
          - name: quality-gate-promote
            dependencies: [eval-reasoning, eval-safety]
            template: verify-and-register

    # 阶段 1：通过原生 resource 模板声明式委托 VolcanoJob 执行多机同步微调
    - name: run-volcano-sftjob
      resource:
        action: create
        setOwnerReference: true
        successCondition: status.state.phase == Completed
        failureCondition: status.state.phase in (Failed, Terminated, Aborted)
        manifest: |
          apiVersion: batch.volcano.sh/v1alpha1
          kind: Job
          metadata:
            name: "{{workflow.parameters.run-id}}-sft"
            namespace: ws-llm
            labels:
              platform.ai/managed-by: "true"
              platform.ai/job-id: "{{workflow.parameters.run-id}}-sft"
          spec:
            minAvailable: 2
            schedulerName: volcano
            queue: llm-pretrain
            maxRetry: 3
            networkTopology:
              mode: soft
              highestTierAllowed: 2
            plugins:
              env: []
              svc: ["--publish-not-ready-addresses=true", "--disable-network-policy=true"]
            policies:
              - { event: PodEvicted, action: RestartJob }
              - { event: PodFailed, action: RestartJob }
              - { event: TaskCompleted, action: CompleteJob }
            tasks:
              - name: worker
                replicas: 2
                template:
                  metadata:
                    annotations:
                      k8s.v1.cni.cncf.io/networks: "ai-net-system/rdma-rail-0,ai-net-system/rdma-rail-1"
                  spec:
                    restartPolicy: Never
                    securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001 }
                    volumes:
                      - name: dshm
                        emptyDir: { medium: Memory, sizeLimit: 64Gi }
                      - name: shared-work
                        persistentVolumeClaim: { claimName: pvc-ws-llm-work }
                      - name: ro-base-model
                        persistentVolumeClaim: { claimName: "{{workflow.parameters.base-model-pvc}}", readOnly: true }
                    containers:
                      - name: trainer
                        image: harbor.ai.internal/base/pytorch@sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
                        command: ["/bin/bash", "-lc"]
                        args:
                          - |
                            exec torchrun \
                              --nnodes=2 --nproc_per_node=8 --node_rank="${VC_TASK_INDEX}" \
                              --master_addr="{{workflow.parameters.run-id}}-sft-worker-0.{{workflow.parameters.run-id}}-sft" \
                              --master_port=29500 \
                              /workspace/scripts/train_sft.py \
                              --model_name_or_path=/models/base \
                              --dataset_dir="/workspace/{{workflow.parameters.dataset-subpath}}" \
                              --output_dir="/workspace/pipelines/{{workflow.parameters.run-id}}/sft-ckpt"
                        env:
                          - { name: NCCL_SOCKET_IFNAME, value: "eth0" }
                          - { name: NCCL_IB_HCA, value: "mlx5" }
                          - { name: TORCH_NCCL_ASYNC_ERROR_HANDLING, value: "1" }
                          - { name: PYTORCH_CUDA_ALLOC_CONF, value: "expandable_segments:True" }
                        resources:
                          requests: { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
                          limits:   { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
                        volumeMounts:
                          - { name: dshm, mountPath: /dev/shm }
                          - { name: shared-work, mountPath: /workspace }
                          - { name: ro-base-model, mountPath: /models/base, readOnly: true }

    # 阶段 2：扇出并发执行基准与安全评测，原位读取共享网盘候选权重
    - name: run-lm-eval
      inputs:
        parameters: [{ name: suite }]
      container:
        image: harbor.ai.internal/eval/lm-eval-harness:0.4.8-ubuntu26.04
        securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001 }
        resources:
          requests: { cpu: "16", memory: "128Gi", nvidia.com/gpu: "2" }
          limits:   { cpu: "16", memory: "128Gi", nvidia.com/gpu: "2" }
        volumeMounts:
          - { name: shared-work, mountPath: /workspace }
        command: ["/bin/bash", "-lc"]
        args:
          - |
            lm_eval --model vllm \
              --model_args pretrained="/workspace/pipelines/{{workflow.parameters.run-id}}/sft-ckpt,tensor_parallel_size=2,dtype=bfloat16" \
              --tasks "{{inputs.parameters.suite}}" \
              --batch_size auto \
              --output_path "/workspace/pipelines/{{workflow.parameters.run-id}}/eval/{{inputs.parameters.suite}}.json"

    # 阶段 3：纯 CPU 门禁节点请求独立 eval 服务裁决并触发 asset 定稿入库
    - name: verify-and-register
      container:
        image: harbor.ai.internal/platform/pipeline-cli:ubuntu26.04
        resources:
          requests: { cpu: "2", memory: "4Gi" }
          limits:   { cpu: "2", memory: "4Gi" }
        volumeMounts:
          - { name: shared-work, mountPath: /workspace }
        command: ["platform-cli", "pipeline", "gate-promote"]
        args:
          - "--run-id={{workflow.parameters.run-id}}"
          - "--ckpt-dir=/workspace/pipelines/{{workflow.parameters.run-id}}/sft-ckpt"
          - "--eval-dir=/workspace/pipelines/{{workflow.parameters.run-id}}/eval"
```

在`Ubuntu 26.04 LTS`终端提交实例化流水线并实时追踪`DAG`节点流转：

```bash
kubectl apply -f llm-sft-eval-pipeline.yaml
argo submit -n ws-llm --from workflowtemplate/llm-sft-eval-promote \
  -p run-id="pipe-qwen-v3" --watch
```

### 委托评测门禁核验与制品晋升参考代码

下面给出大仓`apps/backend/internal/service/pipeline/gatekeeper_ref.go`中，通过显式契约调用独立`eval`模块核验门禁结论并原子触发`asset`模块模型血缘定稿的**核心`Go 1.24+`参考实现**：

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

端到端模型生产流水线将开发训练域的各单点业务模块串联成了无人值守的标准化模型工厂，其工程落地围绕三条准则闭环：

1. **采用[`Argo Workflows`](https://github.com/argoproj/argo-workflows) `v4.0+`原生`resource`异构委托架构**：避免单容器直跑多机训练或引入沉重外围调度栈，用轻量`DAG`与`resource`模板无缝驱动`VolcanoJob`、`KubeRay RayJob`与扇出并发评测。
2. **坚持共享网盘中间零拷贝与定稿`CAS`归档双层分工**：集群内流水线阶段间依托`XSKY MeshFS`原位共享百`GB`检查点、仅传递轻量目录指针并支持步骤幂等缓存跳过；唯有最终达标模型才分片持久化至`XSKY XEOS`对象底座。
3. **跨模块委托独立评测守住交付出口**：流水线自身不兼任裁判，强制串联公开基准、企业私域防注水盲测与安全红队一票否决门禁，将完整评测证据永久锚定在`Released`模型版本的不可变血缘链上。

把队列准入、交互开发、同步与强化学习训练、排障早停、实验跟踪与自动化模型流水线全部拉通后，最后一步是从“功能完备”走向“人机协同顺手且持续自进化”——下一篇收官专章我们将介绍[训练平台AI Native协同与受控自治](/ai/thousand-gpu-cluster/training-ai-native-cli-agent-assistant-and-rightsizing)，拆解`CLI`双流契约、进程内小助手、`Plan-Confirm-Apply`写门禁以及基于历史运行画像的规格优化与三端运营飞轮。

## 参考资料

- [Argo Workflows: Cloud-Native Container & Kubernetes Resource DAG Engine](https://github.com/argoproj/argo-workflows)
- [Argo Workflows Official Documentation: Kubernetes Resource Templates & Memoization](https://argo-workflows.readthedocs.io/en/latest/walk-through/kubernetes-resources/)
- [Kubeflow Pipelines (KFP): Machine Learning Workflows on Kubernetes](https://github.com/kubeflow/pipelines)
- [Apache Airflow: Platform to Programmatically Author, Schedule, and Monitor Workflows](https://github.com/apache/airflow)
- [EleutherAI lm-evaluation-harness: Unified Generative Language Model Evaluation](https://github.com/EleutherAI/lm-evaluation-harness)
- [NVIDIA Garak: LLM Vulnerability Scanner & Automated Red-Teaming](https://github.com/NVIDIA/garak)
