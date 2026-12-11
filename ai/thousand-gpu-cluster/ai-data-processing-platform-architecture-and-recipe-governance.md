---
title: "44 | AI数据处理平台架构设计与核心功能建设：开源方案选型、全栈功能矩阵与数据配方编排"
url: "https://johng.cn/ai/thousand-gpu-cluster/ai-data-processing-platform-architecture-and-recipe-governance"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/ai-data-processing-platform-architecture-and-recipe-governance.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.3 AI数据处理平台与语料流水线建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-06"
updated: "2026-12-10"
description: "非结构化文档版面错乱、跨源语料重复、偏好标注低效及隐私泄露易从源头污染模型训练。剖析数据处理平台建设目标，对比五大环节开源方案并锁定当前选型基线，拆解四层架构与功能矩阵，提供版本化配方编排与资产交接参考实现。"
keywords: ["千卡集群实战", "AI数据处理平台", "数据工程架构", "开源方案选型", "KubeRay", "Data-Juicer", "NeMo Curator", "Datatrove", "MinerU", "Docling", "Distilabel", "Argilla", "Label Studio", "Microsoft Presidio", "数据配方Recipe", "人机协同标注", "合成数据蒸馏", "DataOps模块建设", "大仓模块化建设"]
---

# 44 | AI数据处理平台架构设计与核心功能建设：开源方案选型、全栈功能矩阵与数据配方编排

:::tip 阅读提示
如果不熟悉`AI`数据处理工程也没关系。本专栏面向千卡智算集群构建了一套完整的知识图谱，阅读本节时最重要的是**先理清数据处理平台仅负责“数据加工态”，以及它与下游统一资产、开发训练、模型评测与推理网关平台的单向交接边界**；若当前暂不涉及大规模语料加工，完全可以先跳过本章节，直接阅读后续[统一AI资产平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/unified-asset-platform)、[开发与训练平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-training-and-pipeline)、[模型评测与安全平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/model-evaluation-and-safety-platform)或[推理服务与AI网关平台](https://johng.cn/ai/thousand-gpu-cluster/ai-platform-engineering/distributed-inference-and-ai-gateway)的建设篇章，待有需要时再回来按图索骥。
:::

## 核心痛点、建设目标与平台边界

![AI数据处理平台核心痛点、建设目标与上下游边界：剖析多模态解析失真、算力错配、合成断层与血缘裸奔四大痛点，明确声明式配方、潮汐分流、反馈飞轮与合规门禁四大目标及只读接入与不可变就绪语料交接边界](https://johng.cn/assets/images/image-c7b21403b0721d233f312eb254e08d61.webp)

在前面的文章中我们已经看到，随着预训练模型架构趋于收敛，大模型研发竞争的重心已全面从“模型结构微调”转向**以数据为中心的人工智能（`Data-Centric AI`）**——无论是万亿`Token`通识预训练、垂直领域继续预训练（`CPT`），还是监督微调（`SFT`）与强化学习对齐（`RLHF / GRPO`），最终决定模型智力上限与幻觉率的往往是输入语料的纯度、多样性与推演深度。

然而在企业真实落地中，如果缺乏统一的**`AI`数据处理平台（大仓`apps/backend/internal/service/dataops`模块）**，算法与数据团队普遍深陷四类工程泥潭：

- **多模态非结构化文档“解不准”**：企业核心知识大量沉淀在扫描版`PDF`、复杂双栏技术规范、跨页合并单元格财报与音视频记录中；传统纯文本提取器会把数学公式拆成乱码、将左右分栏错行拼接，直接给后续预训练与`RAG`喂入错误事实；
- **海量语料手工脚本“洗不动、算力贵”**：面对数十`TB`原始网页与行业语料，单机`Python`脚本既跑不动跨文档`MinHash-LSH`全局近似去重，又常在训练队列里用昂贵的八卡旗舰节点串行跑纯`CPU`正则清洗，导致`GPU`核心利用率长期低于`5%`；
- **对齐语料纯人工生产“造不起、跟不上”**：复杂代码推演、长思维链（`CoT`）与多轮工具调用轨迹靠外包人工手写不仅单条成本高达数十元，且质量参差不齐；而线上`AI`网关每日产生的海量真实交互反馈却躺在日志桶里无法回流转化为增量微调集；
- **配方失溯与敏感数据“拦不住”**：每次清洗规则调整全靠改本地临时脚本，无法量化评估某个过滤算子对下游基准分数的真实收益（数据消融实验断链），更缺乏统一的个人隐私信息（`PII`）脱敏与涉政涉暴毒性拦截红线。

### 平台核心建设目标与上下游职责边界

为此，企业级`AI`数据处理平台锚定**四大核心建设目标**：

1. **构建声明式可复现的“数据配方（`Data Recipe`）”工厂**：将解析、清洗、去重、质量打分、合成蒸馏与脱敏固化为版本化声明式算子管线，实现任意数据集快照`100%`可追溯至原始数据源与算子参数；
2. **最大化盘活通用`CPU`池与潮汐`GPU`池效能**：将文本规则算子精准调度至高性价比通用`CPU`节点池，将版面视觉解析、嵌入聚类与模型打分算子分流至夜间低谷**可抢占潮汐`GPU`队列**，严禁侵占核心多机整卡训练拓扑；
3. **打通“合成蒸馏 + 人机协同标注 + 线上回流”数据飞轮**：结合教师大模型批量合成草稿与人工聚焦低置信度样本精标（`Human-in-the-Loop`），将高质量偏好数据构建效率提升十倍以上；
4. **筑牢入库前隐私脱敏与质量门禁防线**：所有清洗与合成产物必须通过`PII`脱敏审计、测试集防污染去重（`Benchmark Decontamination`）与质量分布核验，方可定稿交接给下游统一资产管理平台。

在整体平台架构中，`dataops`模块严守清晰的**上下游系统契约边界**：
- **上游输入边界**：只读接入`XSKY XEOS`（或开源[`MinIO`](https://github.com/minio/minio) / [`Ceph RGW`](https://docs.ceph.com/en/latest/radosgw/)）原始数据着陆桶（`Landing Zone`）、企业数仓离线导出表以及`AI`网关脱敏归档的线上反馈样本流；
- **下游交接边界**：数据处理平台负责样本正文的加工、预览探查与质量治理；一旦某批次数据通过质量合规门禁，立即冻结生成标准[`Parquet`](https://parquet.apache.org/) / `JSONL` / [`WebDataset`](https://github.com/webdataset/webdataset)分片与`SHA-256`清单，**通过内部`Service`契约自动回调下游统一资产平台（`asset`模块）注册为不可变就绪数据集版本（`Ready Dataset`）**，供开发工作台与分布式训练零拷贝消费。

## 主流开源方案对比与当前选型

![主流数据处理开源方案选型与KubeRay底座：对比文档解析、分布式清洗去重、合成蒸馏、协同标注与隐私脱敏五大环节开源主力组合，剖析弃用Hadoop和Spark并收敛至KubeRay加Apache Arrow零拷贝流式底座的两阶段演进策略](https://johng.cn/assets/images/image-1-eb95456e6f9af76e455292bc141a5aa6.webp)

### 五大环节主流开源方案对比

现代大模型数据工程早已超越单一工具范畴，开源社区围绕**文档解析、分布式清洗去重、合成蒸馏、人机标注与合规脱敏**五个专业环节孵化出各具所长的代表性项目。平台建设切忌闭门重造算子轮子，应先横向理清各环节主流开源项目的能力边界与权衡：

| 技术环节 | 主流开源方案与核心特性 | 核心权衡与适用场景 |
| :---: | :--- | :--- |
| **非结构化文档与多模态解析** | • **[`MinerU`](https://github.com/opendatalab/MinerU)**（`OpenDataLab`）：融合版面检测、公式识别（转`LaTeX`）与跨页表格拼接视觉模型，中英复杂学术/财报`PDF`还原精度极高（推荐配轻量`GPU`加速）<br/>• **[`Docling`](https://github.com/docling-project/docling)**（`IBM / LF AI`）：`MIT`宽松协议，原生解析数字`PDF`、`DOCX / PPTX / HTML`为层级化结构对象，`CPU`运行极轻快<br/>• **[`Unstructured`](https://github.com/Unstructured-IO/unstructured)**：支持数十种办公与邮件格式连接器，适合通用文档接入 | `Docling`纯`CPU`轻量高效，适合常规数字文档；`MinerU`复杂版面、扫描件与公式还原精度领先但需`GPU`；`Unstructured`偏重广谱连接器而非复杂排版精解 |
| <span style={{whiteSpace: 'nowrap'}}><strong>大规模分布式</strong></span>**语料清洗与去重** | • **[`Data-Juicer`](https://github.com/datajuicer/data-juicer)**（阿里开源）：声明式`YAML Recipe`驱动，内置`200+`文本/图像/音视频算子，原生深度集成[`Ray`](https://github.com/ray-project/ray)流式执行与分布式`MinHash`去重，支持算子融合与探查分析<br/>• **[`NeMo Curator`](https://github.com/NVIDIA-NeMo/Curator)**（`NVIDIA`）：基于[`RAPIDS cuDF`](https://github.com/NVIDIA/cudf) / [`cuML`](https://github.com/NVIDIA/cuml)全`GPU`加速模糊去重与语义聚类，万亿`Token`吞吐极强但强绑定`GPU`卡时<br/>• **[`Datatrove`](https://github.com/huggingface/datatrove)**（`HuggingFace`）：生产过[`FineWeb`](https://huggingface.co/datasets/HuggingFaceFW/fineweb)的轻量模块化`Python`管线，纯`CPU`集群内存开销极低<br/>• **[`Ray Data`](https://docs.ray.io/en/latest/data/index.html) / [`Apache Spark`](https://spark.apache.org/)**：底层分布式执行引擎，前者基于[`Apache Arrow`](https://arrow.apache.org/)流式适配`Python`与`GPU`异构计算，后者偏传统`JVM`大数据生态 | `Data-Juicer`配方化程度高且天然契合`Ray`异构混跑；`NeMo Curator`强于超大规模纯`GPU`语义聚类但显卡成本高；`Datatrove`偏轻代码纯`CPU`脚本流，缺乏可视化配方与多模态算子生态 |
| **数据合成与知识蒸馏管线** | • **[`Distilabel`](https://github.com/argilla-io/distilabel)**：专为合成数据与`AI`反馈（`RLAIF`）设计的异步步骤图框架，内置`Evol-Instruct`、[`UltraFeedback`](https://github.com/OpenBMB/UltraFeedback)、[`Genstruct`](https://huggingface.co/NousResearch/Genstruct-7B)等经典范式，原生批量并发调用[`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang)或内部`AI`网关<br/>• **[`Bespoke Curator`](https://github.com/bespokelabsai/curator)**：轻量结构化合成`SDK`，适合快速批处理造题<br/>• **[`Magpie`](https://github.com/magpie-align/magpie) / [`Evol-Instruct`](https://github.com/nlpxucan/WizardLM)**：主流指令合成范式，分别主打无种子自激发采样与多轮复杂约束指令演化 | `Distilabel`工程编排最完整，兼具多后端批推理与下游标注无缝衔接；`Bespoke Curator`适合快速轻量造题原型；`Magpie / Evol-Instruct`作为算法范式融入管线编排 |
| **人机协同标注与偏好对齐** | • **[`Argilla`](https://github.com/argilla-io/argilla)**：专为`LLM`指令精修、多回答偏好排序与`Distilabel`人机闭环打造，筛选低置信样本与多人一致性评估体验极佳<br/>• **[`Label Studio`](https://github.com/HumanSignal/label-studio)**：全模态通用标注霸主，覆盖图像框选、音视频转写、多轮对话与自定义`HTML`模板<br/>• **[`CVAT`](https://github.com/cvat-ai/cvat)**：专注计算机视觉检测分割标注 | `Argilla`最契合文本`SFT`精修与`RLHF`偏好对齐；`Label Studio`胜在全模态与行业自定义模板覆盖；`CVAT`垂直聚焦纯视觉检测分割场景 |
| **隐私脱敏与安全合规过滤** | • **[`Microsoft Presidio`](https://github.com/data-privacy-stack/presidio)**：结合正则校验和（如身份证/银行卡校验位）与`NER`命名实体识别精准定位并掩码替换中英文`PII`实体<br/>• **[`Data-Juicer PII Ops`](https://github.com/datajuicer/data-juicer/blob/main/docs/operators/mapper/pii_redaction_mapper.md)**：内置于清洗管线的轻量`PII`脱敏算子（覆盖邮箱、`IP`与密钥凭证等），可与前置规则过滤协同执行<br/>• **[`Llama Guard`](https://github.com/meta-llama/PurpleLlama)**：轻量级安全分类模型，精准识别暴力、自残、越狱诱导等高危指令样本 | 轻量正则/`Data-Juicer PII`擅长高吞吐前置初筛，`Presidio`精于结构化与上下文敏感实体掩码，`Llama Guard`补齐语义级毒性与越狱指令审查 |

:::tip 为什么摒弃传统重型Hadoop/Spark集群而统一收敛至KubeRay底座？
传统大数据栈（[`YARN`](https://hadoop.apache.org/docs/current/hadoop-yarn/hadoop-yarn-site/YARN.html) + [`HDFS`](https://hadoop.apache.org/docs/current/hadoop-project-dist/hadoop-hdfs/HdfsDesign.html) + [`Spark`](https://spark.apache.org/) `JVM`）不仅需要独立维护一套庞大笨重的存储与调度集群，在加载`Python`深度学习分词器、多模态[`PyTorch`](https://github.com/pytorch/pytorch)视觉编码器与`vLLM`离线推理引擎时更会遭遇严重的`JVM ↔ Python`跨进程序列化损耗。

在已建成[`Kubernetes`](https://kubernetes.io/) + [`Volcano`](https://github.com/volcano-sh/volcano)的千卡智算平台上，直接复用**[`KubeRay`](https://github.com/kuberay-project/kuberay)（[`Ray Data`](https://docs.ray.io/en/latest/data/index.html)）作为统一数据处理分布式执行底座**具有压倒性优势：
- 第一：一套基础设施同时跑通`Data-Juicer`清洗、`MinerU`视觉解析与`RLHF`后训练，零跨栈运维包袱；
- 第二：`Ray Data`基于[`Apache Arrow`](https://arrow.apache.org/)零拷贝列式内存块实现**`CPU Task`与`GPU Actor`细粒度流式流水线重叠**，无需等待全量数据落盘即可边读边洗边打分。
:::

### 本平台当前选型方案

综合上述开源方案权衡，并结合千卡智算集群已建成的[`Kubernetes`](https://kubernetes.io/) + [`Volcano`](https://github.com/volcano-sh/volcano)云原生底座与统一大仓控制面架构，本平台当前落地的数据处理技术栈最终收敛为“**自研大仓`dataops`控制面 + [`KubeRay`](https://github.com/kuberay-project/kuberay)统一异构执行底座 + 五大环节精选开源主力**”的组合方案，各层锁定选型与取舍边界如下：

| **架构层级与环节** | 当前锁定选型 | 核心职责与取舍说明 |
| :---: | :--- | :--- |
| <span style={{whiteSpace: 'nowrap'}}><strong>控制面与配方编排</strong></span> | 大仓自研`dataops`模块<br/>（`Go 1.24+` + [`GoFrame v2`](https://github.com/gogf/gf)） | 托管版本化`YAML Recipe`、算子硬件画像分流、`RayJob`转译下发、质量门禁审计与`asset`交接；不引入重型外围调度壳 |
| **分布式执行与调度** | **[`KubeRay v1.5.1`](https://github.com/kuberay-project/kuberay)**（[`Ray Data`](https://docs.ray.io/en/latest/data/index.html)，`Ray 2.43.0`）<br/>联动[`Volcano v1.15+`](https://github.com/volcano-sh/volcano) | 以[`Apache Arrow`](https://arrow.apache.org/)流式反压统一承载清洗、视觉解析与合成蒸馏，隔离多机整卡训练池；**弃用`Hadoop / Spark`栈** |
| **文档与多模态解析** | **[`Docling`](https://github.com/docling-project/docling)** + **[`MinerU`](https://github.com/opendatalab/MinerU)**<br/>（双引擎路由互补） | 常规数字`PDF / DOCX / PPTX / HTML`走`Docling`；扫描件、双栏论文、公式转`LaTeX`与跨页复杂表格走`MinerU`；不引入`Unstructured` |
| **语料清洗与去重** | **[`Data-Juicer`](https://github.com/datajuicer/data-juicer)**<br/>（`RayExecutor`流式模式） | 当前唯一主力清洗框架，统一承载`200+`算子融合与分布式`MinHash-LSH`去重；[`NeMo Curator`](https://github.com/NVIDIA-NeMo/Curator)仅预留为万亿级纯`GPU`语义聚类可选扩展，不默认引入[`Datatrove`](https://github.com/huggingface/datatrove) |
| **数据合成与蒸馏** | **[`Distilabel`](https://github.com/argilla-io/distilabel)** +<br/>离线[`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang) | 驱动离线教师模型批量执行`Evol-Instruct`扩增与`Best-of-N`拒采样，量产`SFT`思维链与`DPO`偏好对，零冲击白昼线上网关`SLA` |
| **人机协同标注** | **[`Argilla`](https://github.com/argilla-io/argilla)**（主力）+<br/>**[`Label Studio`](https://github.com/HumanSignal/label-studio)**（多模态） | `Argilla`与`Distilabel`原生闭环，主攻`LLM`指令精修、偏好排序与线上`Badcase`审校；`Label Studio`补齐图文框选与音视频标注，不单建`CVAT` |
| **隐私与合规门禁** | **[`Microsoft Presidio`](https://github.com/data-privacy-stack/presidio)** +<br/>`Data-Juicer PII` + **[`Llama Guard`](https://github.com/meta-llama/PurpleLlama)** | 末端串联正则/`Presidio`实体掩码、毒性越狱分类与`13-gram`/语义评测集防污染去重，未过门禁严禁定稿入库 |
| **着陆暂存与交接** | `XSKY XEOS`（标准`S3`，兼容[`MinIO`](https://github.com/minio/minio) / [`Ceph RGW`](https://docs.ceph.com/en/latest/radosgw/)）<br/>输出[`Parquet`](https://parquet.apache.org/) / [`WebDataset`](https://github.com/webdataset/webdataset) / `binidx` | 承载原始数据着陆、流式直读直写与分片`.done`断点状态，门禁达标后事务回调下游`asset`模块注册不可变`Ready Dataset`快照 |

不少读者看到此处会产生一个很自然的疑问：**社区和商业市场已有不少开箱即用的数据处理工具与成品平台，为什么不直接做系统集成，而要在控制面引入自研`dataops`模块**？核心在于先划清边界——本选型**并未重造任何底层算子、执行引擎或标注前端**（文档解析、清洗去重、合成蒸馏、协同标注与脱敏引擎全部直接集成开源方案），自研仅限于最上层一层很薄的编排治理胶水层。在千卡多租户训推一体平台场景下，选择“**开源引擎深度集成 + 薄控制面收口**”而非纯外挂现成平台，主要基于三点工程权衡：

1. **开源工具“单点强、全链碎”，商业黑盒难贴合定制飞轮**：大模型数据工程横跨解析、清洗、离线合成拒采样、偏好标注与安全合规五环，开源社区尚未出现覆盖全链路的一体化平台，若仅靠外链跳转集成，用户需在多套账号与目录间手工搬运`S3`路径；而商业成品在对接私域代码沙箱判题器、线上`AI`网关`Badcase`自动回流与快速跟进新算子时往往受制于厂商节奏。
2. **算力队列隔离、合规门禁与不可变血缘需全局一盘棋**：独立成品数据平台默认独占静态资源并维护独立数据集账本，既无法融入训推平台的四类正交`Volcano`队列（按算子画像自动分流通用`CPU`池与夜间潮汐`GPU`池、硬禁止侵占八卡整机训练拓扑）及`FinOps`统一成本归因，也极易在跨系统同步中引发目录漂移、门禁绕过或“语料→配方→快照→模型”血缘断链。
3. **薄控制面收口的综合投入低于长期魔改重型外部平台**：大仓`dataops`模块直接复用前序已建成的`RBAC`、多集群路由器与`SharedInformer`底座，实际只需维护版本化`Recipe`、队列路由转译与门禁交接等轻量代码，相比深度二次开发外部重型平台并持续承担上游升级冲突，研发与运维成本更低。

当然，工程选型并无银弹：
- 若团队尚处早期、平台建设人力紧凑，或仅聚焦单一知识库`RAG`文档解析等独立场景，完全可以先部署现成开源工具或商业数据平台，通过`OIDC`单点登录与约定`S3`目录做松耦合系统集成快速起步。
- 对于选择本架构落地的团队，为避免初期一次性铺开过多组件带来运维过载，也建议按**两阶段渐进启用**：
  - 第一阶段：优先上线**自研`dataops`控制面 + `KubeRay` + `Docling / MinerU` + `Data-Juicer` + `Presidio`**，快速跑通预训练与继续预训练语料的清洗交付闭环；
  - 第二阶段：切入后训练对齐与线上反馈飞轮时，再平滑叠加**`Distilabel` + 离线`vLLM / SGLang` + `Argilla / Label Studio` + `Llama Guard`**。由于各引擎均通过声明式`Recipe`与`S3`标准中间格式解耦，后续按需扩展或替换单个算子引擎不会牵动上层控制面与下游资产契约。

## 数据处理平台整体分层架构设计

![AI数据处理平台四层解耦架构全景：贯通交互工作台与标注回流入口、大仓dataops控制面编排层、Volcano隔离的高密CPU与潮汐GPU经Arrow反压协作执行面及XSKY XEOS分级交接底座，贯彻控数分离铁律](https://johng.cn/assets/images/image-2-4783c6ad11091d3750d133ec79012c62.webp)

在大仓（`Monorepo`）模块化体系下，数据处理平台严格遵循控制面编排与数据面大吞吐计算分离的原则，自顶向下构建为**四层协同架构**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 460, "nodeSpacing": 22, "rankSpacing": 54, "padding": 18, "subGraphTitleMargin": {"top": 12, "bottom": 18}}}}%%
flowchart TB
    subgraph L1 ["<span style='white-space:nowrap'><b>① 多端编排工作台与外部数据源接入层</b></span>"]
        direction LR
        Studio["<b>数据工程控制台与 CLI / Skill</b><br/>可视化算子配方编排 · 千条样本秒级沙箱试跑<br/>质量分布探查大盘（PPL / 长度 / 语种直方图）"]
        AnnotUI["<b>人机协同标注与回流接入台</b><br/>Argilla 偏好对齐审校 · Label Studio 多模态精标<br/>AI 网关线上脱敏 Badcase 订阅回流"]
        Studio ~~~ AnnotUI
    end

    subgraph L2 ["<span style='white-space:nowrap'><b>② 数据处理控制面核心服务层（apps/backend/internal/service/dataops）</b></span>"]
        direction LR
        RecipeSvc["<b>版本化配方与连接器域</b><br/>DataSource 凭证脱敏管理<br/>YAML Recipe 版本与算子注册表"]
        JobSvc["<b>异构作业分流编排器</b><br/>解析算子 CPU / GPU 资源画像<br/>转译 RayJob 绑定通用 CPU / 潮汐队列"]
        GateSvc["<b>质量合规门禁与资产交接器</b><br/>PII 脱敏率与基准集防污染核验<br/>达标后事务回调 asset 模块定稿"]
        RecipeSvc ~~~ JobSvc ~~~ GateSvc
    end

    subgraph L3 ["<span style='white-space:nowrap'><b>③ 云原生异构数据处理与合成执行面（Volcano 队列隔离 · 零侵占整机训练池）</b></span>"]
        direction LR
        CPUPool["<b>通用高密 CPU 计算池（Ray Worker）</b><br/>Docling 文档解析 · 正则与启发式粗筛<br/>分布式 MinHash-LSH 去重 · Tokenize 打包"]
        TidalGPU["<b>潮汐可抢占 / 切分 GPU 池（Ray Actor）</b><br/>MinerU 版面公式识别 · 质量与奖励模型打分<br/>Distilabel + 离线 vLLM 批量合成蒸馏拒采样"]
        CPUPool <==>|"<span style='white-space:nowrap'>Arrow 流式零拷贝反压管道</span>"| TidalGPU
    end

    subgraph L4 ["<span style='white-space:nowrap'><b>④ 底层分级存储与下游统一资产交接底座</b></span>"]
        direction LR
        Landing["<b>XSKY XEOS 原始着陆与暂存桶</b><br/>原始 PDF / 网页 WARC / 多模态音视频<br/>分片级 .done 断点状态持久化"]
        ReadyStore["<b>统一资产平台（下游 asset 模块）</b><br/>固化 Parquet / Megatron binidx 快照<br/>登记不可变配方血缘供训练按需热化"]
        Landing ==>|"<span style='white-space:nowrap'>门禁核验通过后定稿晋升</span>"| ReadyStore
    end

    L1 ==>|"<span style='white-space:nowrap'>OpenAPI 提交配方试跑、批处理作业与人工审校回写</span>"| L2
    L2 ==>|"<span style='white-space:nowrap'>Server-Side Apply 下发异构 RayJob · Informer 汇聚吞吐与门禁摘要</span>"| L3
    L3 ==>|"<span style='white-space:nowrap'>S3 分片流式直读直写（大体积语料不经控制面）+ 达标回调注册 Ready Dataset</span>"| L4

    classDef c1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#FFFFFF,stroke:#059669,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c4 fill:#FFFFFF,stroke:#64748B,stroke-width:1.5px,color:#0F172A;

    class Studio,AnnotUI c1;
    class RecipeSvc,JobSvc,GateSvc c2;
    class CPUPool,TidalGPU c3;
    class Landing,ReadyStore c4;

    style L1 fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style L2 fill:#ECFDF5,stroke:#6EE7B7,stroke-width:1.5px,color:#065F46;
    style L3 fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
    style L4 fill:#F8FAFC,stroke:#CBD5E1,stroke-width:1.5px,color:#334155;
```

## 核心功能模块与子模块全景设计

![AI数据处理六大核心功能域全生命周期全景：串联多源接入解析、分布式清洗去重、数据合成蒸馏、人机协同标注、质量评估合规门禁与就绪封装血缘交接六大一级域及十八项核心二级能力](https://johng.cn/assets/images/image-3-914986d5d2c7aac536e5fde19b3b1db1.webp)

为了让读者全局掌握企业级`AI`数据处理平台的功能版图，下表按数据从接入、提纯、增强、对齐到合规交付的生命周期，完整拆解平台的**六大一级核心功能模块**与**十八个二级子模块**：

| 核心功能模块 | 二级子模块 | 主要功能职责与关键技术实现 | 核心建设目标 |
| :---: | :--- | :--- | :--- |
| **多源接入与非结构化解析**<br/>（`ingestion`） | 多源连接器与增量同步 | 对接对象存储`S3`桶、离线数仓[`Hive`](https://hive.apache.org/)/[`Iceberg`](https://iceberg.apache.org/)、`Git`代码仓及`AI`网关线上日志流，基于文件`ETag`水位增量拉取 | 将杂乱异构的原始多模态文件转化为结构清晰、保留排版与公式语义的标准中间格式 |
| | 智能文档版面与公式解析 | 路由普通文档至[`Docling`](https://github.com/docling-project/docling)，将扫描件、双栏论文与复杂跨页表格派发至[`MinerU`](https://github.com/opendatalab/MinerU)（`GPU Actor`）输出洁净`Markdown / JSON` | |
| | 多模态元数据抽取切片 | 支持音视频`ASR`语音转写、关键帧抽帧、图文交错对齐提取及长文档按语义标题树自适应分块（`Semantic Chunking`） | |
| **分布式清洗与去重引擎**<br/>（`curation`） | 声明式算子库与配方编排 | 托管`200+`内置[`Data-Juicer`](https://github.com/datajuicer/data-juicer)清洗算子（格式规整、乱码剔除、特殊符号比、词元重复率等）与团队自定义`UDF`算子注册 | 在百节点规模下高效剔除低质噪声与跨库近似重复文本，防止模型复读与算力浪费 |
| | 小样本沙箱即时试跑预览 | 提交全量`TB`级作业前，自动抽取`1,000`条代表性样本在轻量沙箱秒级试跑，高亮对比每个算子修改前后的文本`Diff`与过滤淘汰率 | |
| | 多级精确与近似模糊去重 | 串联文档级`SHA-256`精确去重、段落级子串去重、跨源分布式`MinHash-LSH`模糊去重以及基于`Embedding`向量的语义去重 | |
| **数据合成与知识蒸馏**<br/>（`synthesis`） | 指令演化与多维种子扩增 | 基于[`Distilabel`](https://github.com/argilla-io/distilabel)内置[`Evol-Instruct`](https://github.com/nlpxucan/WizardLM) / [`Persona`](https://github.com/tencent-ailab/persona-hub)模板，从少量种子文档或行业规范自动扩增复杂约束指令与多轮对话场景 | 低成本规模化突破高质量`SFT`长思维链与强化学习偏好样本的供给瓶颈 |
| | 离线批推理蒸馏与拒采样 | 调度潮汐池批量[`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang)教师模型并发生成多条候选思维链（`Best-of-N`），联动代码沙箱执行单测或数学校验器做拒采样过滤 | |
| | 偏好对构造与`AI`裁判打分 | 自动配对高分正确轨迹（`Chosen`）与典型错误轨迹（`Rejected`），调用多模型交叉评审（`LLM-as-a-Judge`）消除位置偏见并产出`DPO`语料 | |
| **人机协同标注与对齐**<br/>（`annotation`） | 任务分发、盲标与共识质检 | 内嵌对接[`Argilla`](https://github.com/argilla-io/argilla) / [`Label Studio`](https://github.com/HumanSignal/label-studio)工作空间，支持按难度分发、双人交叉盲标、标注员一致性（` Cohen's Kappa`）实时监控与仲裁员终审 | 将宝贵的人类专家精力精准聚焦于模型不确定边界样本，保障金标集与对齐集可信度 |
| | 主动学习与预标注闭环 | 先由基座模型预标注并计算置信度或分歧度，仅筛选高分歧难例推送人工修正，人工精修结果实时回流更新蒸馏少样本示例 | |
| | 线上`Badcase`回流精修台 | 一键导入`AI`网关中被用户点踩、中途终止或触发安全降级的脱敏真实会话，经专家改写标准答案后归入下一轮微调增量包 | |
| **质量评估与隐私合规**<br/>（`quality-gate`） | 多维质量画像与配比采样 | 统计语料困惑度（[`KenLM`](https://github.com/kpu/kenlm) / `PPL`）、学科领域分布、可读性得分与`Token`长度直方图，支持按目标配比（`Data Mixing`）动态重采样 | 彻底阻断个人隐私明文泄露与公开评测题库数据污染，科学指导多源语料配比 |
| | `PII`敏感隐私识别与脱敏 | 集成[`Presidio`](https://github.com/data-privacy-stack/presidio)与高精正则引擎自动检出姓名、身份证、手机、银行卡、邮箱与内部`IP/AKSK`，执行格式保留替换或整段剔除 | |
| | 评测基准集防污染去重 | 强制将待入库训练语料与平台托管的公开基准（[`MMLU`](https://github.com/hendrycks/test) / [`GSM8K`](https://github.com/openai/grade-school-math) / [`HumanEval`](https://github.com/openai/human-eval)）及企业私域盲测集做`N-gram`与语义比对，命中重合强制剔除 | |
| **就绪封装与血缘交接**<br/>（`delivery`） | 训练亲和格式预分词打包 | 支持导出通用[`Parquet`](https://parquet.apache.org/) / `JSONL`、多模态顺序流式归档[`WebDataset`](https://github.com/webdataset/webdataset)（`.tar`），或直接按目标词表预分词编译为[`Megatron-LM`](https://github.com/NVIDIA/Megatron-LM)（`.bin/.idx`）内存映射格式 | 实现从原始数据源、清洗配方到训练加载格式的端到端不可变血缘贯通与零拷贝交付 |
| | 数据集切分与版本对比 | 按分层抽样切分`train / val / test`子集，自动生成两个版本间的样本增删统计、领域占比偏移与`Token`总量对比报告 | |
| | 统一资产库事务性定稿交接 | 通过质量合规门禁后，自动计算全量分片`Manifest SHA-256`，携带上游源桶路径、配方版本与算子执行摘要调用`asset`模块注册不可变快照 | |

## 关键模块工程设计要点

![数据配方异构分流、防污染门禁与事务交接：展示算子硬件画像自动分流保护整机训练池、入库前13-gram与语义防污染硬门禁以及MySQL单事务Outbox幂等回调asset注册不可变血缘三大机制](https://johng.cn/assets/images/image-4-14171beb6eaa8c592abdee1575fa4710.webp)

在落地大仓`apps/backend/internal/service/dataops`模块时，需重点把控以下三项核心工程机制，避免将数据处理平台做成孤立低效的脚本调度器：

1. **基于算子硬件画像的队列自动分流与整机拓扑保护**：控制面在算子注册表中为每个内置算子标注资源属性标签（`cpu_only`或`gpu_accelerated`）。当用户提交一份数据配方时，编排器若检测到全链路均为纯`CPU`算子（如网页正文提取、`MinHash`去重、分词打包），强制将生成的`RayJob`路由至**通用`CPU`队列**；若配方包含`MinerU`版面解析或模型打分/蒸馏算子，则生成包含**大规格`CPU WorkerGroup` + 绑定潮汐可抢占队列（或`vGPU`切分队列）的`GPU WorkerGroup`**混合拓扑，并在控制面层面硬性禁止数据处理任务提交至多机`RDMA`整卡预训练专属队列。
2. **评测集防污染（`Decontamination`）前置硬门禁**：许多团队微调后发现公开榜单分数暴涨、上线真实体验却一塌糊涂，根源往往是抓取的行业网页或合成语料里意外混入了评测集原题。因此，数据处理平台的`quality-gate`子模块必须与`asset`模块托管的评测基准集联动——在数据集正式定稿前，强制运行`13-gram`子串碰撞与高阈值语义相似度扫描，自动剥离疑似泄露样本并输出防污染审计凭证。
3. **版本化配方血缘与`Outbox`幂等交接闭环**：数据处理任务本身不在本地维护第二套数据集权限体系，而是作为`asset`模块的“上游生产车间”。作业在`XSKY XEOS`暂存前缀写完标准`Parquet`分片并通过门禁后，控制面在同一`MySQL 8.4 LTS`本地事务内将作业置为完成并写入交接事件，调用`asset.RegisterReadyDatasetSnapshot`生成包含`recipe_digest`、`source_uris`、`decontamination_passed`与`total_tokens`的不可变`Ready`版本，无缝汇入下游训练与流水线的引用链路。

## 配方异构分流与资产交接参考代码

下面给出大仓`apps/backend/internal/service/dataops`模块中，根据数据配方算子特征自动推导`CPU / 潮汐 GPU`异构队列规格，并在质量与防污染门禁达标后向`asset`模块定稿交接就绪数据集的核心`Go 1.24+`参考实现：

```go
// apps/backend/internal/service/dataops/recipe_orchestrator_ref.go —— 数据配方异构队列分流与资产快照交接参考示例
package dataops

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
)

type OperatorStep struct {
	Name        string         `json:"name"`        // 如 "docling_parser", "mineru_pdf_mapper", "ray_minhash_dedup", "presidio_pii_redactor"
	RequiresGPU bool           `json:"requiresGpu"` // 由平台算子注册表元数据注入，禁止客户端篡改绕过
	Params      map[string]any `json:"params"`
}

type DataRecipeSpec struct {
	DatasetName       string         `json:"datasetName"`
	TeamID            string         `json:"teamId"`
	SourceURIs        []string       `json:"sourceUris"`
	Steps             []OperatorStep `json:"steps"`
	CPUQueueName      string         `json:"cpuQueueName"`      // 通用高密 CPU 队列，如 "dataops-cpu-pool"
	TidalGPUQueueName string         `json:"tidalGpuQueueName"` // 夜间潮汐可抢占或切分 GPU 队列，严禁填整机预训练队列
	CPUWorkerReplicas int32          `json:"cpuWorkerReplicas"`
	GPUActorReplicas  int32          `json:"gpuActorReplicas"`
}

type RayDataClusterPlan struct {
	TargetQueue   string
	NeedsGPUGroup bool
	CPUWorkers    int32
	GPUWorkers    int32
	RecipeDigest  string
}

// QualityGateSummary 由 Ray 作业尾声汇总写回的脱敏、防污染与质量核验报告
type QualityGateSummary struct {
	OutputManifestURI     string `json:"outputManifestUri"`
	ManifestSHA256        string `json:"manifestSha256"`
	TotalSamples          int64  `json:"totalSamples"`
	TotalTokens           int64  `json:"totalTokens"`
	PIIRedactedCount      int64  `json:"piiRedactedCount"`
	UnredactedHighRiskPII int64  `json:"unredactedHighRiskPii"`
	DecontaminationPassed bool   `json:"decontaminationPassed"`
}

// AssetDatasetRegistrar 显式依赖下游统一资产模块公开契约（单向模块依赖，不跨模块直查库表）
type AssetDatasetRegistrar interface {
	RegisterReadyDatasetVersion(ctx context.Context, req ReadyDatasetRegisterDTO) (versionID string, err error)
}

type ReadyDatasetRegisterDTO struct {
	TeamID         string
	DatasetName    string
	ManifestURI    string
	ManifestSHA256 string
	RecipeDigest   string
	SourceURIs     []string
	TotalSamples   int64
	TotalTokens    int64
}

// PlanHeterogeneousRayJob 校验配方合规红线并自动分流纯 CPU 与 CPU+潮汐 GPU 异构执行计划
func PlanHeterogeneousRayJob(spec DataRecipeSpec, trainingExclusiveQueues map[string]bool) (*RayDataClusterPlan, error) {
	if len(spec.Steps) == 0 {
		return nil, fmt.Errorf("数据配方至少需包含 1 个处理算子步骤")
	}
	if trainingExclusiveQueues[spec.CPUQueueName] || trainingExclusiveQueues[spec.TidalGPUQueueName] {
		return nil, fmt.Errorf("禁止将数据处理作业提交至多机整卡训练专属队列，请选用通用 CPU 队列或潮汐弹性队列")
	}

	var hasGPUStep, hasPIIGuard bool
	for _, st := range spec.Steps {
		if st.RequiresGPU {
			hasGPUStep = true
		}
		if st.Name == "presidio_pii_redactor" || st.Name == "pii_entity_masker" {
			hasPIIGuard = true
		}
	}
	if !hasPIIGuard {
		return nil, fmt.Errorf("安全合规拦截：生产数据配方末端必须包含 PII 隐私脱敏算子")
	}

	raw, _ := json.Marshal(spec.Steps)
	sum := sha256.Sum256(raw)
	plan := &RayDataClusterPlan{
		TargetQueue:   spec.CPUQueueName,
		NeedsGPUGroup: hasGPUStep,
		CPUWorkers:    max(spec.CPUWorkerReplicas, 2),
		RecipeDigest:  "sha256:" + hex.EncodeToString(sum[:]),
	}
	if hasGPUStep {
		if spec.TidalGPUQueueName == "" {
			return nil, fmt.Errorf("配方包含 GPU 加速算子（版面解析 / 模型打分 / 蒸馏），必须指定潮汐或调试 GPU 队列")
		}
		plan.TargetQueue = spec.TidalGPUQueueName
		plan.GPUWorkers = max(spec.GPUActorReplicas, 1)
	}
	return plan, nil
}

// FinalizeAndHandoffToAsset 核验质量与防污染门禁达标后，向统一资产平台定稿注册不可变就绪数据集
func FinalizeAndHandoffToAsset(
	ctx context.Context, registrar AssetDatasetRegistrar,
	spec DataRecipeSpec, recipeDigest string, gate QualityGateSummary,
) (string, error) {
	if gate.UnredactedHighRiskPII > 0 {
		return "", fmt.Errorf("质量门禁拦截：检出 %d 条未脱敏高危隐私实体，禁止晋升入库", gate.UnredactedHighRiskPII)
	}
	if !gate.DecontaminationPassed {
		return "", fmt.Errorf("防污染门禁拦截：未通过基准评测集 N-gram/语义去重核验，禁止流入训练资产库")
	}
	if gate.TotalSamples == 0 || gate.ManifestSHA256 == "" {
		return "", fmt.Errorf("产出清单为空或缺失 SHA-256 摘要，无法定稿")
	}

	return registrar.RegisterReadyDatasetVersion(ctx, ReadyDatasetRegisterDTO{
		TeamID:         spec.TeamID,
		DatasetName:    spec.DatasetName,
		ManifestURI:    gate.OutputManifestURI,
		ManifestSHA256: gate.ManifestSHA256,
		RecipeDigest:   recipeDigest,
		SourceURIs:     spec.SourceURIs,
		TotalSamples:   gate.TotalSamples,
		TotalTokens:    gate.TotalTokens,
	})
}
```

## 总结

构建企业级`AI`数据处理平台，核心在于将零散手工作坊式的脚本洗数升级为声明式、可审计且算力高效匹配的工业流水线：

1. **按环节组合最优开源底座并锁定当前选型基线**：以大仓自研`dataops`控制面与[`KubeRay`](https://github.com/kuberay-project/kuberay)（联动[`Volcano`](https://github.com/volcano-sh/volcano)）作为统一异构底座，向上组合[`Docling`](https://github.com/docling-project/docling) + [`MinerU`](https://github.com/opendatalab/MinerU)双引擎版面解析、[`Data-Juicer`](https://github.com/datajuicer/data-juicer)声明式清洗去重、[`Distilabel`](https://github.com/argilla-io/distilabel) + 离线[`vLLM`](https://github.com/vllm-project/vllm) / [`SGLang`](https://github.com/sgl-project/sglang)合成蒸馏、[`Argilla`](https://github.com/argilla-io/argilla) / [`Label Studio`](https://github.com/HumanSignal/label-studio)人机协同标注，以及[`Presidio`](https://github.com/data-privacy-stack/presidio) + [`Llama Guard`](https://github.com/meta-llama/PurpleLlama)隐私安全护栏，并按两阶段渐进落地，为后续异构流水线实践奠定统一技术坐标。
2. **严守算力分流与资产交接契约**：根据算子画像将文本规则计算锁定在通用`CPU`池、将视觉解析与模型打分引导至潮汐可抢占`GPU`池，保护核心多机训练整机拓扑；所有产出经`PII`脱敏与基准防污染硬门禁核验后，统一固化为不可变快照交接至下游统一资产平台。

## 参考资料

- [MinerU: High-Precision Open-Source Document & PDF Parsing Toolkit](https://github.com/opendatalab/MinerU)
- [Docling: Simplify Document Processing and Parsing for Gen AI](https://github.com/docling-project/docling)
- [Data-Juicer: A One-Stop Data Processing System for Large Models](https://github.com/datajuicer/data-juicer)
- [NVIDIA NeMo Curator: Scalable Data Curation for Large Language Models](https://github.com/NVIDIA-NeMo/Curator)
- [HuggingFace Datatrove: Freeing Data Processing from Scripting Mess](https://github.com/huggingface/datatrove)
- [KubeRay: A Toolkit to Run Ray Applications on Kubernetes](https://github.com/kuberay-project/kuberay)
- [Ray Data: Scalable Data Processing for ML & AI Workloads](https://docs.ray.io/en/latest/data/index.html)
- [Distilabel: Framework for Synthetic Data Generation and AI Feedback](https://github.com/argilla-io/distilabel)
- [Argilla: Collaboration Tool for AI Engineers and Domain Experts](https://github.com/argilla-io/argilla)
- [Label Studio: Multi-Type Open Source Data Labeling Tool](https://github.com/HumanSignal/label-studio)
- [Presidio: Data Protection and De-identification SDK for PII](https://github.com/data-privacy-stack/presidio)
- [Meta PurpleLlama / Llama Guard: Open Trust and Safety Models for LLMs](https://github.com/meta-llama/PurpleLlama)
- [CNCF Volcano: Cloud-Native Batch Scheduling System](https://github.com/volcano-sh/volcano)
- [vLLM: High-Throughput and Memory-Efficient LLM Inference Engine](https://github.com/vllm-project/vllm)
- [SGLang: Fast Serving Framework for Large Language Models](https://github.com/sgl-project/sglang)
- [GoFrame: Modular, Powerful, High-Performance Go Application Framework](https://github.com/gogf/gf)
