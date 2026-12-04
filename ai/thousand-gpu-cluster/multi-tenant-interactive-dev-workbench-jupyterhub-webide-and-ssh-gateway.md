---
title: "41 | 多租户交互式开发工作台建设与研发：JupyterHub体系、WebIDE动态代理与容器SSH网关"
url: "https://johng.cn/ai/thousand-gpu-cluster/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台研发：训推一体平台架构设计与工程实现 / 5.2 统一资产中心与在线开发平台研发"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-04"
description: "直接开放集群NodePort供百人调试会导致端口失控与整机训练拓扑碎片化，长挂闲置容器更会造成严重的僵尸占卡浪费。围绕队列准入隔离与默认无卡设计，拆解动态WebIDE代理、单端口SSH网关与复合判闲回收设计及参考代码。"
keywords: ["千卡集群实战", "交互式开发工作台", "个人开发机", "默认无卡启动", "队列准入隔离", "JupyterHub架构", "VSCode Web", "Remote-SSH", "七层动态反向代理", "WebSocket网关", "四层SSH复用网关", "tmux断线保活", "高速共享网盘同路径", "GPU闲置自动休眠", "四维复合判闲", "大仓模块化研发"]
---

# 41 | 多租户交互式开发工作台建设与研发：JupyterHub体系、WebIDE动态代理与容器SSH网关

## 核心痛点与工作台模块功能概要

![多租户交互式开发工作台建设与设计全景：围绕队列准入隔离与默认0-GPU无卡启动、共享网盘同路径非特权容器与断线保活、七层泛域名WebIDE与四层单端口SSH双网关以及四维复合判闲休眠状态机展开](https://johng.cn/assets/images/image-3e9ce32029af1229f05fd25b8226db35.webp)

在完成了[平台统一数据与模型制品库研发](https://johng.cn/ai/thousand-gpu-cluster/unified-asset-registry-csi-multipart-upload-and-image-commit)之后，共享网盘挂载规范与镜像固化链路均已就绪。接下来直接面向数百名算法工程师日常高频使用的第一入口，就是大仓控制面内的**交互式开发工作台模块（个人开发机模块，`apps/backend/internal/service/devbox`）**。

在大模型研发周期中，算法人员超过`80%`的日常时间消耗在阅读调试代码、验证分词与数据加载逻辑、编辑训练配置以及小样本前向验证上。若平台缺乏系统化的软件治理，仅粗暴地为每人拉起一个带卡静态`Pod`并开放`NodePort`，立刻就会引爆三类严重问题：

- **零碎交互调试切碎多机整卡训练拓扑**：一旦交互式开发容器随意落入多机分布式训练节点并占走`1`张卡，整台八卡机器便无法再承接要求整机独占的多机强同步训练作业，造成严重的算力拓扑碎片；
- **端口泛滥、路径割裂与东西向越权风险**：数百名开发者各自开启`Jupyter`、`WebIDE`与`SSH`会耗尽`NodePort`端口池；若开发机目录结构与正式训练任务不一致，代码转入分布式训练时便会频繁报路径错误；且团队共享工作空间下若缺乏私密属主拦截，极易引发个人未提交代码与密钥外泄；
- **全天候“僵尸占卡”拖垮算力周转率**：开发者申请算力卡连上本地`IDE`后开会或合上电脑数日未跑计算，加速卡显存被上下文持续锁死而核心计算利用率长期为`0%`。

在统一大仓（`Monorepo`）控制台系统下，`devbox`模块复用`queue`、`image`与`iam`模块的公开接口契约，内部收敛为五大核心功能子模块：

| 功能子模块 | 核心能力与软件治理设计概要 |
| :--- | :--- |
| **队列准入与默认无卡编排** | 联动`queue`模块的“开发机准入开关”隔离整机训练池；新建实例**默认请求`0 GPU`（无卡纯`CPU`模式）**，仅在验证算子时按需挂卡，从源头减少空挂占卡 |
| **共享网盘同路径与内置工作区** | 绑定用户真实非`root`数字`POSIX UID/GID`，挂载与分布式训练完全一致的`XSKY MeshFS`高速共享网盘逻辑路径（如`/data/hpc/home/<user>`与只读`/share`）；提供内置多页签`tmux`断线保活终端与防穿越乐观锁在线文件编辑器 |
| **七层泛域名`WebIDE`动态网关** | 基于单条泛域名证书与内存路由表，零配置热重载转发`JupyterLab`、`VSCode Web`（`code-server`）及`TensorBoard`预览流量，自动完成归属校验与内部`Token`代填 |
| **四层单端口`SSH`协议复用网关** | 在唯一外部端口（如`:2222`）解析`SSH`握手身份与公钥，免客户端插件透明桥接本地`VSCode / Cursor / PyCharm Remote-SSH`终端、`SFTP`与本地端口转发 |
| **四维复合判闲与无损休眠器** | 由控制面`master_only`主副本综合计算利用率、显存活动、容器`CPU`负载与真实交互键入帧，精准过滤`IDE`后台心跳伪活跃，超时自动回收算力并完整保留共享网盘工作现场 |

## 队列资源池隔离与三大工作台架构对比

为了在不绑定任何特定代际硬件卡的前提下彻底保护多机整卡训练拓扑，平台完全通过**队列准入契约与虚拟化配额抽象**实现资源隔离：在运维中心`queue`模块中为每个队列维护独立的**开发机准入开关**——承载大规模多机训练的整卡队列默认关闭开发机准入；开启开发机准入的交互调试队列（底层可按需对接整卡或`vGPU`切分资源）与纯`CPU`无卡队列专供`devbox`模块调度，且个人开发机对创建人严格私密（同团队其他成员亦不可见、不可进入）。

围绕如何在`Kubernetes`之上构建这套多租户交互开发体系，业界主要有**三种典型架构方案**。

![多租户交互式开发工作台三大建设架构与双平面网关对比：横向对照原生JupyterHub集中式架构、Kubeflow Notebooks服务网格架构及控制面devbox模块基于Informer路由配合七层WebIDE与四层SSH双网关架构](https://johng.cn/assets/images/image-1-d3347ae1712e58a4168ba12112bee2c8.webp)

### 原生JupyterHub加KubeSpawner集中式架构

直接部署开源社区`Zero to JupyterHub with Kubernetes`（`Z2JH`）套件，由中心有状态`Hub`进程调用`KubeSpawner`在单集群内拉起单用户`Pod`，并通过内置`Configurable HTTP Proxy`转发网页流量。

- **架构特点**：`Jupyter`生态成熟；但中心`Hub`紧耦合于单一集群，难以融入企业统一大仓的多集群队列配额账本，且仅支持七层`HTTP`转发，**不支持本地`VSCode / Cursor Remote-SSH`四层直连**，闲置清理会直接销毁实例而非无损切回`0-GPU`模式。
- **适用场景**：**小规模、单集群且仅使用浏览器`Notebook`做数据分析的科研或教学环境**。

### Kubeflow Notebooks加Istio服务网格架构

采用`Kubeflow`社区的`Notebook CRD`控制器管理`StatefulSet`，每个实例自动生成`Istio VirtualService`路径路由规则。

- **架构特点**：声明式调谐稳定性优于单点`Hub`进程；但强依赖重量级`Istio`服务网格，基于路径前缀重写（`URI Prefix Rewrite`）经常导致`WebIDE`或内部调试网页静态资源`404`，同样缺乏原生多租户`SSH`单端口复用网关。
- **适用场景**：**集群已全面运维`Istio`网格、仅需网页端交互访问的单集群团队**。

### 大仓自研devbox模块加南北向七/四层双网关架构

吸收`JupyterHub`简洁的单用户容器环境变量契约，遵循前文确立的高性价比**控制面`SharedInformer`无侵入方案**——无需在数据面维护重型自定义`DevBox Operator`，由大仓控制面`devbox`模块直接通过`Server-Side Apply`编排开发容器、依托本地`SlimPodInformer`内存索引实时维护实例路由快照，并在南北向入口并列构建**无状态七层`WebIDE`泛域名动态代理**与**四层单端口`SSH`协议复用网关**：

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

| 评估维度 | 原生`JupyterHub + KubeSpawner` | `Kubeflow Notebooks + Istio` | **自研`devbox`模块 + 七/四层双网关** |
| :---: | :--- | :--- | :--- |
| **多集群与多终端兼容** | 单集群为主，仅限`Jupyter` | 单集群依赖`Istio`，路径重写易错 | **原生跨集群，内置终端、`WebIDE`与`SSH`全覆盖** |
| **本地`Remote-SSH`接入** | 不支持（需额外暴露`NodePort`） | 不支持四层`SSH`身份路由 | **单`:2222`端口免插件按身份路由至任意容器** |
| **算力节省与防碎片治理** | 超时粗暴删`Pod` | 仅支持手动启停 | **队列准入隔离 + 默认`0-GPU` + 四维判闲无损休眠** |
| **核心适用边界** | **小型纯`Notebook`科研环境** | **重度绑定`Istio`的单集群团队** | **企业级大规模多租户训推一体研发平台** |

## 关键子模块核心设计要点

### Web保活终端、在线文件编辑与七层泛域名代理要点

为了让开发者打开浏览器即可高效改代码、准备`train.yaml`或盯盘，网页接入层需重点落实三项设计细节：

1. **一次性票据鉴权与`tmux`断线保活终端**：对于控制台内嵌的多页签`Web`终端，前端发起连接前先向控制面申请绑定实例与创建人身份的短期一次性票据（存储于`MySQL 8.4 LTS`账本库，使无状态控制面任意副本均可完成`WebSocket`握手鉴权）；容器侧自动附着或新建命名`tmux`会话，确保无论用户笔记本网络闪断还是平台后端滚动发布，终端内正在运行的脚本与上下文输出均毫发无损。
2. **在线文件树防路径穿越与并发乐观锁**：针对控制台提供的在线工作区文件浏览与轻量代码编辑器（如基于`CodeMirror`），服务端读写接口必须对目标路径执行严格的`filepath.Clean`与工作区根目录前缀校验，彻底封堵`..`目录穿越越权；保存文件时强制比对基准内容`SHA-256`摘要（乐观锁），防止用户在网页编辑器与本地`SSH`终端同时修改同一文件造成静默覆盖。
3. **摒弃动态`Ingress`重载，采用单条泛域名内存路由**：若每启停一个开发机就修改`Kubernetes Ingress`，底层`NGINX`频繁`reload`会批量掐断线上`Jupyter ZeroMQ`与`code-server`的`WebSocket`长连接，且共享主域名路径极易导致同源`Cookie`串扰与内部预览应用（如`TensorBoard`、`Gradio`）静态资源`404`。采用泛域名`https://<inst>--<ws>--<port>.ide.ai.internal`配合网关内存`Informer`路由表，可实现**零重载不断流、独占浏览器`Origin`安全沙箱以及容器内任意监听端口即开即看**，并由网关校验创建人会话后在转发头自动代填容器内部随机`Token`。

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
2. **防止`SSH`登录会话丢失`Kubernetes`注入环境**：`OpenSSH`拉起登录`Shell`时会清空`PID 1`父进程环境变量！容器入口脚本必须在启动`sshd`前，将`Kubelet`与设备插件动态注入的`CUDA_VISIBLE_DEVICES`、`NVIDIA_VISIBLE_DEVICES`、`LD_LIBRARY_PATH`、`NCCL_*`等关键变量导出写入`~/.platform_env.sh`并由`~/.bashrc`自动加载，否则用户通过`Remote-SSH`连入后执行`torch.cuda.is_available()`会异常返回`False`。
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
| **`GPU`核心计算静默** | 经`VictoriaMetrics`查询`DCGM Exporter v4.x`采集的加速卡利用率`< 2%` | 保障正在执行训练步调试或前向推理的实例不被中断 |
| **显存读写带宽静默** | 连续观察窗口内`DCGM`显存读写带宽活动接近`0%` | 精准揪出仅执行`import torch`占住显存却毫无核函数调度的空挂进程 |
| **容器`CPU`负载低谷** | 容器`cgroup cpu.stat`平均占用`< 0.3 Core` | **保护正在使用`CPU`编译扩展算子、转换数据格式或跑单元测试的开发者** |
| **网关真实人类交互静默** | 内核单元格执行与交互式`PTY`标准输入静默超阈值 | **彻底过滤`VSCode Server`后台自动心跳包，只统计真实键盘输入与代码执行** |

## 单端口多租SSH复用网关参考代码

下面给出大仓`apps/backend/internal/service/devbox/sshgw`子模块中，基于`golang.org/x/crypto/ssh`实现单端口多租身份路由、`session / direct-tcpip`多通道透明桥接以及过滤后台心跳的真实`PTY`输入活跃度采样**关键功能代码参考示例**：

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
2. **统一共享网盘逻辑路径与断线保活体验**：绑定真实非`root`数字`UID/GID`挂载高速共享网盘，保证开发调试与正式训练任务路径一致；结合`tmux`会话保活与路径规范化乐观锁编辑器，兼顾可靠性与创建人私密安全。
3. **双平面无状态网关消除了`NodePort`与重载闪断**：七层网关依托泛域名与内存路由表实现浏览器`Origin`隔离与内部端口即开即看；四层网关基于`Go x/crypto/ssh`在单一端口免插件打通本地重度`IDE Remote-SSH`直连。
4. **四维复合判闲与三态休眠最大化算力周转**：联合计算核心活跃度、显存带宽、容器`CPU`水位与真实`PTY`交互帧过滤后台心跳伪活跃，在回收闲置算力的同时无损保留共享网盘工作现场。

## 参考资料

- [JupyterHub Documentation: Single-User Server Environment Contract](https://jupyterhub.readthedocs.io/en/stable/reference/spawners.html)
- [Coder code-server Official Guide: Running VS Code Behind Reverse Proxies](https://coder.com/docs/code-server/guide)
- [Go Extended Cryptography Package: golang.org/x/crypto/ssh Server & Channel Multiplexing](https://pkg.go.dev/golang.org/x/crypto/ssh)
- [RFC 4254: The Secure Shell (SSH) Connection Protocol](https://datatracker.ietf.org/doc/html/rfc4254)
