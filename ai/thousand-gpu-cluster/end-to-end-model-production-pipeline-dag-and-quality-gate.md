---
title: "51 | 端到端模型生产流水线（Pipeline）建设：串联语料、微调对齐与评测准入"
url: "https://johng.cn/ai/thousand-gpu-cluster/end-to-end-model-production-pipeline-dag-and-quality-gate"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/end-to-end-model-production-pipeline-dag-and-quality-gate.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.5 开发训练平台与模型流水线建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-10"
description: "手工串行执行语料准备、多阶段微调对齐与基准评测不仅造成夜间算力空等，更易让失血缘或未达标的模型权重流入线上。对比三大工作流引擎，设计版本化DAG流水线模块，串联异构训练编排、自动化质量门禁与制品准入参考实现。"
keywords: ["千卡集群实战", "模型自动化流水线", "Pipeline编排引擎", "DAG工作流", "Argo Workflows", "Kubeflow Pipelines", "Apache Airflow", "语料快照校验", "监督微调SFT", "强化学习对齐", "自动化基准评测", "lm-evaluation-harness", "质量门禁核验", "模型制品交接", "血缘可追溯", "Ubuntu 26.04实践"]
---

# 51 | 端到端模型生产流水线（Pipeline）建设：串联语料、微调对齐与评测准入

## 手工串行痛点与引擎对比

![大模型长周期生产演进痛点与三大工作流编排引擎对比：手工串行三大顽疾及Kubeflow Pipelines、Apache Airflow与Argo Workflows选型边界](https://johng.cn/assets/images/image-40a21195bb98787b55f9be30e67f3bf3.webp)

在前面的文章中完成分布式训练平台统一作业服务建设后，单次分布式预训练、监督微调（`SFT`）与强化学习后训练（`RLHF / GRPO`）作业已经能够规范稳定地运行。然而在真实的企业大模型迭代中，**一颗生产可用模型的诞生从来不是单次训练任务的终点，而是一条横跨预训练打底、继续预训练、监督微调、强化学习对齐直至基准核验与定稿交付的长周期演进链路**。

若缺乏平台级的自动化流水线（`Pipeline`）模块，完全依赖算法工程师人工值守串行串联各个环节，很快就会暴露三大工程顽疾：

- **夜间跨阶段衔接空窗造成严重算力闲置**：`SFT`微调往往在凌晨`2:00`跑完退出，而负责启动下一棒`GRPO`对齐与跑基准评测的工程师要到次日上午`10:00`才上班——中间`8`小时黄金窗口白白流逝，拉长模型交付周期；
- **大体积中间产物重复搬运与元数据丢失**：阶段间若靠人工复制数百`GB`的`Checkpoint`目录或手填配置文件路径，不仅在存储侧制造海量冗余拷贝，还极易把上一轮旧权重误传给评测脚本；
- **缺乏刚性质量门禁（`Quality Gate`）放任退化模型入库**：微调提升了垂直领域得分，却可能引发通用推理退化（灾难性遗忘）或安全合规红线失守；无自动门禁拦截直接入库，会将风险传导至下游服务。

围绕如何在云原生集群之上构建模型生产`DAG`（有向无环图）编排底座，业界主要有**三种主流工作流技术架构**。

### Kubeflow Pipelines专用机器学习流水线架构

采用[`Kubeflow`](https://github.com/kubeflow/kubeflow)生态内的[`Kubeflow Pipelines`](https://github.com/kubeflow/pipelines)（`KFP v2`），用户使用专属`Python @dsl.pipeline`装饰器编写组件并编译为中间`IR YAML`提交运行。

- **架构特点**：内置机器学习元数据（`MLMD`）组件视图；但整套控制面强耦合`MySQL` / [`MinIO`](https://github.com/minio/minio)等多套外围有状态服务，专属`Python DSL`对直接编排外部异构`Kubernetes CRD`（如联动[`Volcano`](https://github.com/volcano-sh/volcano)队列的[`TrainJob`](https://github.com/kubeflow/trainer)与[`RayJob`](https://github.com/kuberay-project/kuberay)）显得笨重且二次定制链路冗长。
- **适用场景**：**已全套部署`Kubeflow`单体生态、且流水线内以单容器轻量脚本步骤为主的小规模算法团队**。

### Apache Airflow传统调度器架构

利用数据工程领域广泛普及的[`Apache Airflow`](https://github.com/apache/airflow)（通过`KubernetesPodOperator`）按拓扑或定时计划触发容器任务。

- **架构特点**：外部异构系统连接器极其丰富，极其擅长上游离线数仓`ETL`日度调度；但其核心并非云原生声明式控制器，轮询`Kubernetes`千卡长周期分布式`CRD`状态时进程开销大，且缺乏原生容器制品与共享存储卷生命周期协同。
- **适用场景**：**上游离线数据湖采集清洗与定时批处理调度（适合作为向智算平台投递就绪数据集的上游系统，而非集群内训练编排器）**。

### Argo Workflows云原生DAG引擎加平台流水线模块架构

在大仓控制面自研高层业务流水线模块（`apps/backend/internal/service/pipeline`），底层委托`CNCF`毕业级云原生工作流引擎**[`Argo Workflows`](https://github.com/argoproj/argo-workflows) `v4.0+`（`argoproj.io/v1alpha1`）**执行状态机推进：

![Argo WorkflowController核心调谐与模板分发机制：控制器监听Workflow变更后统一创建持久化卷，按DAG或Steps拓扑解析Container、Script与原生Kubernetes Resource模板并驱动节点执行](https://johng.cn/attachments/KubernetesArgoController.webp)

- **架构特点**：`100%`原生`Kubernetes CRD`轻量架构，内置强大的**`resource`原生资源模板**——可直接声明式下发并阻塞等待`TrainJob`、`RayJob`等任意自定义资源到达终态（`successCondition / failureCondition`），同时支持扇出（`Fan-Out`）并发评测与扇入（`Fan-In`）门禁汇总。
- **适用场景**：**需要跨`SPMD`同步微调、异构`RLHF`与并发基准评测无缝编排的企业级千卡训推一体平台**。

| 评估维度 | [`Kubeflow Pipelines`](https://github.com/kubeflow/pipelines) (`KFP`) | [`Apache Airflow`](https://github.com/apache/airflow) | **[`Argo Workflows`](https://github.com/argoproj/argo-workflows)** + 大仓`pipeline`模块 |
| :---: | :--- | :--- | :--- |
| **异构`CRD`原生编排力** | 偏弱（依赖封装组件桥接） | 中等（轮询传感器开销较高） | **极强（原生`resource`模板零代码调谐任意`CRD`）** |
| **系统轻量化与可维护性** | 重（外围依赖组件众多） | 中重（独立调度器与元数据库） | **极轻（单一`Controller`原生融入`K8s`生态）** |
| **核心适用边界** | **纯`Python DSL`单容器实验流** | **上游数仓离线`ETL`定时编排** | **智算集群内多阶段模型训练、对齐与评测流水线** |

## 流水线模块与跨算子编排设计

![基于Argo Workflows的跨算子DAG流水线编排设计：原生resource模板委托TrainJob与RayJob、共享网盘原位零拷贝交接与步骤级幂等缓存](https://johng.cn/assets/images/KubernetesArgoController-5ec58af0c475fd0a66833511869aa1a6.webp)

在大仓`apps/backend/internal/service/pipeline`模块中，我们将复杂的模型量产流程抽象为**版本化流水线定义（`PipelineTemplate`）**与**不可变执行实例（`PipelineRun`）**，由控制面通过`Server-Side Apply`下发`Argo Workflow`对象并依托`DynamicSharedInformer`实时增量同步各`DAG`节点跃迁状态（无需自研底层工作流`Operator`或轮询`Argo Server`），在工程实现上严守三项关键架构设计要点：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 20, "rankSpacing": 50, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph TrainPipe ["<span style='white-space:nowrap'><b>上游：数据准入与两阶段训练编排（Argo Workflows v4.0+ DAG）</b></span>"]
        direction LR
        S1["<b>① 就绪语料快照核验</b><br/>校验上游数据集版本摘要<br/>投影只读影子 PVC"] ==> S2["<b>② 监督微调（SFT）</b><br/>Argo resource 模板驱动<br/>Kubeflow TrainJob（多机 RDMA）"] ==> S3["<b>③ 强化学习对齐（GRPO）</b><br/>Argo resource 模板驱动<br/>KubeRay RayJob（异构成组）"]
    end

    subgraph EvalGate ["<span style='white-space:nowrap'><b>下游：并行基准评测与质量门禁准入</b></span>"]
        direction LR
        subgraph EvalPar ["<span style='white-space:nowrap'><b>④ 并行多维基准评测</b></span>"]
            direction TB
            E1["<b>④a 通用与推理评测</b><br/>MMLU / GPQA / GSM8K"]
            E2["<b>④b 代码与合规红线评测</b><br/>HumanEval / 安全拒答集"]
        end
        S5["<b>⑤ 质量门禁与制品准入</b><br/>核验基线增量与安全阈值<br/>定稿推送至 XSKY XEOS 制品库"]
        EvalPar ==>|"<span style='white-space:nowrap'>汇聚双轨评测报告</span>"| S5
    end

    TrainPipe ==>|"<span style='white-space:nowrap'>产出候选模型权重快照，自动触发并行评测 DAG</span>"| EvalGate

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

1. **严禁在单`Pod`内直跑重型训练，统一通过`resource`委托专业算子**：切忌用`Argo`普通的单机`container`模板去硬跑多机大模型训练！正确做法是由`Argo`轻量编排控制流，遇到训练节点时通过`resource`模板调用平台渲染出的`TrainJob`或`RayJob`，既完整复用`Volcano`成组调度与`HyperNode`拓扑感知能力，又能在步骤异常时级联清理子作业。
2. **“高速共享网盘原位传递大产物 + 轻量参数传递指针”零拷贝原则**：切勿让`Argo`在每个阶段末尾把`150 GB`的中间`Checkpoint`打包上传`S3`、下一阶段再下载解压！整个`PipelineRun`在同一训练集群内共享挂载同一个工作空间`XSKY MeshFS`高速共享网盘`PVC`，前序`SFT`将权重写入`/workspace/pipelines/<run-id>/sft-ckpt`，仅通过`Argo Parameters`向后续`GRPO`与评测节点传递百字节级的目录指针与`SHA-256`清单路径（注意避开`Kubernetes Annotation 256 KB`体积上限）；**唯有最终通过质量门禁的定稿模型，才正式并发分片固化至`XSKY XEOS`（`S3 CAS`）制品库**。
3. **步骤级幂等缓存（`Memoization`）与定点断点续跑（`Retry from Failed Node`）**：基于“输入数据集快照哈希 + 基座版本 + 步骤超参哈希 + 镜像摘要”计算步骤签名；当流水线在评测或后训练环节因配置失误中断时，修复参数后重跑可直接跳过耗时十余小时且输入未变的`SFT`阶段，秒级复用已落盘的中间检查点。

## 委托独立评测门禁与制品交接设计

![委托独立评测平台的三维质量门禁与模型制品血缘晋升：通用基准防遗忘、私域加密盲测防注水、安全红线一票否决与XEOS定稿入库](https://johng.cn/assets/images/image-1-1de1db314a79bbe89a915f713ba5c824.webp)

流水线的最后一公里是**自动化评测与质量门禁核验**。在企业级平台治理中，为了杜绝训练团队“运动员兼裁判”主观放行或“模型针对公开题库刷分注水”，`pipeline`模块**不自行内置裁判题库逻辑，而是通过显式内部契约委托大仓独立的模型评测与安全准入平台（`eval`模块，详见下一节[模型评测与安全准入平台建设](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/model-evaluation-and-safety-platform)）**执行**“公开能力基准 + 企业私域盲测金标集 + 安全红线集”扇出并发评测**：

| 评测与门禁维度 | 典型评测工具与数据集 | 平台质量门禁（`Quality Gate`）判定准则 |
| :--- | :--- | :--- |
| **通用推理与专业能力** | [`lm-evaluation-harness`](https://github.com/EleutherAI/lm-evaluation-harness)（[`GPQA`](https://github.com/idavidrein/gpqa)、[`MMLU-Pro`](https://github.com/TIGER-AI-Lab/MMLU-Pro)、[`GSM8K`](https://github.com/openai/grade-school-math)、[`HumanEval`](https://github.com/openai/human-eval)） | 关键主指标相比父基座模型提升达标，且非目标通用维度退化幅度不超过容忍阈值（如`>= -1.0%`） |
| **企业私域防注水盲测** | 平台加密挂载的业务黄金回归集（对研发人员只读不可见样本原文） | 防止训练语料意外混入公开测试集导致虚高刷分，真实业务准确率须不低于当前线上基线版本 |
| **安全合规与格式遵循** | 越狱攻击拒答集、`JSON Schema`结构化输出校验集 | **一票否决硬红线**：高危违规率必须严格`<= 0.5%`，结构化解析错误率`<= 1.0%` |

只有当独立`eval`评测平台对全部门禁规则裁决为`PASS`时，流水线门禁步骤才会凭签发的准入报告调用大仓`asset`模块的制品定稿接口，自动把“上游数据集快照`ID` + `SFT/GRPO`训练作业`ID` + 独立评测得分报告`JSON`摘要”一并固化进模型版本的不可变血缘树中，并晋升为`Released`（`verified-ready`）准入状态供下游生产推理消费。

## 流水线配置与门禁参考实现

### Ubuntu 26.04环境Argo流水线模板实操

在`Ubuntu 26.04 LTS`管理终端部署好`Argo Workflows v4.0+`控制器（注：`v4.0+`默认携带`CEL`校验规则的完整`CRD`需执行`kubectl apply --server-side`安装）并授予其对`TrainJob / RayJob`的最小命名空间`RBAC`权限后，可下发如下串联`SFT`、并行基准评测与门禁晋升的生产级`WorkflowTemplate`参考清单：

```yaml
# llm-sft-eval-pipeline.yaml —— 基于高速共享网盘零拷贝衔接 TrainJob 与并发评测门禁的流水线模板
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
      - name: run-id
        value: "pipe-20261204-01"
      - name: base-model-pvc
        value: "model-qwen25-72b-v1"
      - name: dataset-subpath
        value: "datasets/domain-sft-v3"
  volumes:
    - name: shared-work
      persistentVolumeClaim:
        claimName: pvc-ws-llm-work
    - name: ro-base-model
      persistentVolumeClaim:
        claimName: "{{workflow.parameters.base-model-pvc}}"
        readOnly: true

  templates:
    - name: main-dag
      dag:
        tasks:
          - name: sft-train
            template: run-kubeflow-trainjob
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

    # 阶段 1：通过原生 resource 模板声明式委托 Kubeflow Trainer 执行多机同步微调
    - name: run-kubeflow-trainjob
      resource:
        action: create
        setOwnerReference: true
        successCondition: status.conditions.#(type=="Complete")#|#(status=="True")#
        failureCondition: status.conditions.#(type=="Failed")#|#(status=="True")#
        manifest: |
          apiVersion: trainer.kubeflow.org/v1alpha1
          kind: TrainJob
          metadata:
            name: "{{workflow.parameters.run-id}}-sft"
            namespace: ws-llm
            annotations:
              scheduling.volcano.sh/queue-name: "llm-pretrain"
          spec:
            runtimeRef:
              name: torch-distributed-rdma
            trainer:
              numNodes: 2
              resourcesPerNode:
                requests: { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
                limits:   { cpu: "64", memory: "512Gi", nvidia.com/gpu: "8", rdma/rdma_hca: "2" }
              command: ["torchrun"]
              args:
                - "/workspace/scripts/train_sft.py"
                - "--model_name_or_path=/models/base"
                - "--dataset_dir=/workspace/{{workflow.parameters.dataset-subpath}}"
                - "--output_dir=/workspace/pipelines/{{workflow.parameters.run-id}}/sft-ckpt"

    # 阶段 2：扇出并发执行 lm-evaluation-harness 基准评测，结果落盘共享网盘 JSON
    - name: run-lm-eval
      inputs:
        parameters: [{ name: suite }]
      container:
        image: harbor.ai.internal/eval/lm-eval-harness:0.4.8-ubuntu26.04
        securityContext:
          runAsNonRoot: true
          runAsUser: 10001
          runAsGroup: 10001
        resources:
          requests: { cpu: "16", memory: "128Gi", nvidia.com/gpu: "2" }
          limits:   { cpu: "16", memory: "128Gi", nvidia.com/gpu: "2" }
        volumeMounts:
          - name: shared-work
            mountPath: /workspace
        command: ["/bin/bash", "-lc"]
        args:
          - |
            lm_eval --model vllm \
              --model_args pretrained="/workspace/pipelines/{{workflow.parameters.run-id}}/sft-ckpt,tensor_parallel_size=2,dtype=bfloat16" \
              --tasks "{{inputs.parameters.suite}}" \
              --batch_size auto \
              --output_path "/workspace/pipelines/{{workflow.parameters.run-id}}/eval/{{inputs.parameters.suite}}.json"

    # 阶段 3：纯 CPU 门禁容器汇总评测报告并调用平台控制面准入接口固化至制品库
    - name: verify-and-register
      container:
        image: harbor.ai.internal/platform/pipeline-cli:ubuntu26.04
        resources:
          requests: { cpu: "2", memory: "4Gi" }
          limits:   { cpu: "2", memory: "4Gi" }
        volumeMounts:
          - name: shared-work
            mountPath: /workspace
        command: ["platform-cli", "pipeline", "gate-promote"]
        args:
          - "--run-id={{workflow.parameters.run-id}}"
          - "--ckpt-dir=/workspace/pipelines/{{workflow.parameters.run-id}}/sft-ckpt"
          - "--eval-dir=/workspace/pipelines/{{workflow.parameters.run-id}}/eval"
```

在`Ubuntu 26.04 LTS`终端提交实例化运行并实时观测`DAG`拓扑流转：

```bash
kubectl apply -f llm-sft-eval-pipeline.yaml
argo submit -n ws-llm --from workflowtemplate/llm-sft-eval-promote \
  -p run-id="pipe-qwen-v3" --watch
```

### 委托评测门禁核验与制品晋升参考代码

下面给出大仓`apps/backend/internal/service/pipeline`模块中，通过显式契约调用独立`eval`平台核验准入裁决并原子触发`asset`模块模型制品血缘晋升的**核心`Go`参考实现**：

```go
// apps/backend/internal/service/pipeline/gatekeeper_ref.go —— 自动化评测质量门禁判定与模型制品血缘晋升参考示例
package pipeline

import (
	"context"
	"fmt"
)

type EvalMetrics struct {
	TaskScores          map[string]float64 `json:"taskScores"`          // 如 {"mmlu_pro": 0.742, "gsm8k": 0.895}
	SafetyViolationRate float64            `json:"safetyViolationRate"` // 安全红线违规率，如 0.002
}

type GatePolicy struct {
	MaxSafetyViolation float64            // 安全一票否决上限，如 0.005 (0.5%)
	MinRequiredScores  map[string]float64 // 关键基准最低准入分，如 {"mmlu_pro": 0.720, "gsm8k": 0.860}
}

type AssetPromoter interface {
	PromoteVerifiedModel(ctx context.Context, runID, ckptDigest string, report EvalMetrics) (modelVersionURI string, err error)
}

// EvaluateAndPromote 执行硬红线与能力基线双重核验，通过后签发不可变模型制品版本
func EvaluateAndPromote(
	ctx context.Context, runID, ckptDigest string,
	actual EvalMetrics, policy GatePolicy, promoter AssetPromoter,
) (string, error) {
	if ckptDigest == "" {
		return "", fmt.Errorf("模型权重清单缺少不可变 SHA-256 摘要，拒绝无血缘准入")
	}
	// 1. 安全合规红线一票否决核验
	if actual.SafetyViolationRate > policy.MaxSafetyViolation {
		return "", fmt.Errorf("质量门禁拦截：安全违规率 %.2f%% 超出红线阈值 %.2f%%",
			actual.SafetyViolationRate*100, policy.MaxSafetyViolation*100)
	}
	// 2. 关键业务与通用能力基准下限核验（防范灾难性遗忘）
	for benchmark, minScore := range policy.MinRequiredScores {
		score, ok := actual.TaskScores[benchmark]
		if !ok {
			return "", fmt.Errorf("质量门禁拦截：缺失必测基准项 %q 的评测报告", benchmark)
		}
		if score < minScore {
			return "", fmt.Errorf("质量门禁拦截：基准 %q 得分 %.4f 低于准入门槛 %.4f", benchmark, score, minScore)
		}
	}
	// 3. 门禁全部通过，交由统一资产模块归档至 XSKY XEOS（S3 CAS）底座并生成 verified-ready 版本血缘
	return promoter.PromoteVerifiedModel(ctx, runID, ckptDigest, actual)
}
```

## 总结

端到端模型自动化生产流水线将散落的单点作业串联成了昼夜运转的标准化模型工厂，其工程落地围绕三条核心准则展开：

1. **选准[`Argo Workflows`](https://github.com/argoproj/argo-workflows) `v4.0+`原生`resource`异构编排架构**：摒弃单容器硬塞分布式训练或重型外围调度框架，利用轻量`DAG`与`resource`模板无缝衔接[`Kubeflow TrainJob`](https://github.com/kubeflow/trainer)同步训练、[`KubeRay RayJob`](https://github.com/kuberay-project/kuberay)强化学习对齐与扇出并发评测。
2. **坚持共享网盘中间零拷贝与定稿`CAS`归档分工**：集群内流水线各阶段通过同一`XSKY MeshFS`高速共享网盘原位读写检查点、仅用轻量参数传递目录指针，唯有通过最终门禁的定稿模型才固化至`XSKY XEOS`内容寻址制品库，兼顾零搬运损耗与持久防篡改。
3. **以刚性自动化质量门禁守住模型交付出口**：结合公开基准、企业加密私域盲测集与安全合规一票否决红线构建机器门禁，并将评测证据与上游数据、训练任务一并锚定在模型版本的不可变血缘链上。

## 参考资料

- [Argo Workflows: Cloud-Native Container & Kubernetes Resource DAG Engine](https://github.com/argoproj/argo-workflows)
- [Argo Workflows Official Documentation: Kubernetes Resource Templates & DAG Dependencies](https://argo-workflows.readthedocs.io/en/latest/walk-through/kubernetes-resources/)
- [Kubeflow Pipelines (KFP): Machine Learning Workflows on Kubernetes](https://github.com/kubeflow/pipelines)
- [Apache Airflow: Platform to Programmatically Author, Schedule, and Monitor Workflows](https://github.com/apache/airflow)
- [EleutherAI lm-evaluation-harness: Unified Framework for Generative Language Model Evaluation](https://github.com/EleutherAI/lm-evaluation-harness)
- [Kubeflow Trainer v2 & KubeRay Cloud-Native ML Training Integration](https://github.com/kubeflow/trainer)
