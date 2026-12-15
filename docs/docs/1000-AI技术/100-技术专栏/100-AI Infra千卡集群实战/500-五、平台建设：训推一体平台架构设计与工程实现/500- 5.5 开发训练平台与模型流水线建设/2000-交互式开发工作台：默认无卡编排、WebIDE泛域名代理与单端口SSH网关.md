---
slug: "/ai/thousand-gpu-cluster/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway"
title: "49 | 交互式开发工作台：默认无卡编排、WebIDE泛域名代理与单端口SSH网关"
hide_title: true
keywords:
  - 千卡集群实战
  - 交互式开发工作台
  - 个人开发机
  - 默认无卡启动
  - JupyterHub架构
  - Kubeflow Notebooks
  - VSCode Web
  - code-server
  - Remote-SSH直连
  - 七层泛域名动态代理
  - WebSocket保活终端
  - 四层SSH复用网关
  - tmux断线保活
  - 高速共享网盘同路径
  - GPU闲置自动休眠
  - 四维复合判闲
  - 大仓devbox模块
description: "粗暴分配带卡静态容器与NodePort极易耗尽端口池、引发路径割裂越权，锁屏忘关机更会导致全天候僵尸占卡。对比三大工作台架构，详解默认无卡同路径编排、七层泛域名WebIDE代理、单端口多租SSH网关与四维复合判闲无损休眠实现。"
toc_max_heading_level: 3
date: "2026-12-04"
last_update:
  date: "2026-12-15"
---

## 在线交互研发痛点与工作台边界

![交互式开发工作台三大生产顽疾与治理破局：研发时间分配洞察及整机拓扑碎片、端口路径越权与僵尸占卡治理对照](<assets/训练平台队列治理与开发工作台建设：多租隔离、WebIDE代理与SSH网关/image-2.webp>)

在上一篇通过四类资源队列准入开关（`allow_devbox`）将个人开发容器彻底挡在八卡整机强同步训练池之外后，接下来直接面对算法工程师日常停留时间最长的第一业务入口——**多租户交互式开发工作台（大仓`apps/backend/internal/service/devbox`模块）**。

在大模型真实研发周期中，算法人员超过`80%`的日常工时并非在跑满千卡算力，而是消耗在阅读与重构模型代码、验证分词器与数据加载脚本、编写训练参数配置以及单步小样本前向验证上。若缺乏精细化的工作台软件治理，仅粗暴地为每位工程师拉起一个静态带卡`Pod`并映射宿主机`NodePort`，很快就会引爆三类生产顽疾：

- **日常纯编码阶段白白锁死昂贵加速卡**：写代码、查日志与改`YAML`原本只需通用`CPU`与共享网盘即可流畅完成；若新建开发机默认绑定`1 ~ 2`张加速卡且全天候常驻，大量显卡会沦为高价“大号文本编辑器底座”；
- **端口泛滥、目录割裂与东西向越权风险**：数百名开发者各自开启[`JupyterLab`](https://github.com/jupyterlab/jupyterlab)、`WebIDE`与`SSH`会迅速耗尽集群`NodePort`端口池；若开发容器挂载的目录路径或用户`UID`与正式分布式训练作业不一致，调通的脚本一提交多机训练就会报路径缺失或`Permission denied`；且在共享团队工作空间下若无严格属主拦截，极易造成个人未提交源码与私钥外泄；
- **锁屏离开引发全天候“僵尸占卡”**：开发者挂卡连上本地`VSCode / Cursor`跑完几分钟小样本测试后去开会或下班合盖，加速卡显存被`CUDA Context`持续占住而核心计算利用率连续数十小时为`0%`，严重拖垮调试池算力周转率。

因此，`devbox`模块严守三条工程边界：**新建默认路由至无卡纯`CPU`队列（`0-GPU`启动）、强制对齐与分布式训练完全一致的非`root`数字身份与`XSKY MeshFS`共享网盘逻辑路径、以南北向双平面无状态网关配合四维复合判闲实现零端口泛滥与无损休眠回收**。

## 三大交互式工作台架构对比

![多租户交互式开发工作台三大建设架构与双平面网关对比：横向对照原生JupyterHub集中式架构、Kubeflow Notebooks服务网格架构及控制面devbox模块基于Informer路由配合七层WebIDE与四层SSH双网关架构](<assets/训练平台队列治理与开发工作台建设：多租隔离、WebIDE代理与SSH网关/image-1.webp>)

围绕如何在[`Kubernetes`](https://kubernetes.io/)之上构建多租户云端交互开发环境，业界主要有**三种典型架构路线**。

### 原生JupyterHub加KubeSpawner集中式架构

直接部署开源社区[`Zero to JupyterHub with Kubernetes`](https://github.com/jupyterhub/zero-to-jupyterhub-k8s)（`Z2JH`）套件，由中心有状态`Hub`进程调用[`KubeSpawner`](https://github.com/jupyterhub/kubespawner)在单集群内拉起单用户`Pod`，并通过内置[`Configurable HTTP Proxy`](https://github.com/jupyterhub/configurable-http-proxy)转发网页流量。

- **架构特点**：`Jupyter`生态成熟、开箱即用；但中心`Hub`紧耦合于单一集群，难以融入企业多集群正交队列与配额账本，且仅支持七层`HTTP`转发，**不支持本地`VSCode / Cursor Remote-SSH`四层直连**，内置闲置清理器会直接删除实例而非无损切回`0-GPU`模式。
- **适用场景**：**小规模、单集群且仅使用浏览器`Notebook`做数据分析的科研或教学环境**。

### Kubeflow Notebooks加Istio服务网格架构

采用[`Kubeflow`](https://github.com/kubeflow/kubeflow)社区的[`Notebook CRD`](https://www.kubeflow.org/docs/components/notebooks/)控制器托管`StatefulSet`，每个开发实例自动生成[`Istio`](https://github.com/istio/istio) `VirtualService`路径前缀路由规则。

- **架构特点**：声明式调谐稳定性优于单点`Hub`进程；但强依赖重量级`Istio`服务网格，基于子路径重写（`URI Prefix Rewrite`）极易导致`WebIDE`或容器内临时调试网页（如[`Gradio`](https://github.com/gradio-app/gradio)）静态资源`404`，同样缺失原生多租户单端口`SSH`复用网关。
- **适用场景**：**集群已全面运维`Istio`服务网格、仅需浏览器端交互访问的单集群团队**。

### 大仓自研devbox加南北向七与四层双网关架构

吸收`JupyterHub`简洁的单用户容器契约，延续控制面高性价比`SharedInformer`无侵入基线——无需在数据面维护自定义`DevBox Operator`，由大仓`devbox`模块通过`Server-Side Apply`编排非特权开发容器、依托本地`SlimPodInformer`内存索引实时维护`O(1)`实例路由表，并在南北向入口并列构建**无状态七层`WebIDE`泛域名动态代理**与**四层单端口`SSH`协议复用网关**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 24, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Clients ["<span style='white-space:nowrap'><b>① 多模态研发接入端</b></span>"]
        direction LR
        Browser["<b>浏览器免配置接入</b><br/>内置 tmux 终端 / 在线文件树<br/>JupyterLab / VSCode Web"]
        LocalIDE["<b>本地重度 IDE 直连 (:2222)</b><br/>VSCode / Cursor / PyCharm<br/>Remote-SSH 与本地端口转发"]
        Browser ~~~ LocalIDE
    end

    subgraph Gateways ["<span style='white-space:nowrap'><b>② 无状态南北向双接入层</b></span>"]
        direction LR
        L7["<b>七层泛域名 WebIDE 代理</b><br/>会话属主核验 · 内部 Token 代填"]
        L4["<b>四层 SSH 单端口复用网关</b><br/>解析 user=ws.inst · 公钥属主鉴权"]
        L7 ~~~ L4
    end

    subgraph DataPlane ["<span style='white-space:nowrap'><b>③ 开发准入队列与自动治理闭环</b>（0-GPU 默认池 / 按需切分调试池）</span>"]
        direction LR
        Pod["<b>非特权开发容器（OpenLDAP UID/GID）</b><br/>tmux 会话 · Jupyter (:8888) · code-server (:8080)<br/>用户态 sshd (:2222) · 同路径挂载 MeshFS 网盘"]
        Culler["<b>master_only 四维复合判闲器</b><br/>过滤后台心跳噪声 · 节流汇聚真实交互时刻<br/>超阈值自动回收算力 / 无损切回 0-GPU"]
        Culler -.->|"<span style='white-space:nowrap'>调谐实例规格与运行态</span>"| Pod
    end

    Clients ==>|"<span style='white-space:nowrap'>HTTPS / WebSocket 与 SSH(:2222) 双路接入</span>"| Gateways
    Gateways ==>|"<span style='white-space:nowrap'>鉴权透传开发容器 · 60s 节流上报人类真实交互时刻</span>"| DataPlane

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

三种交互工作台方案在多端兼容性、算力保护与研发投入上的横向对比如下：

| 评估维度 | 原生[`JupyterHub`](https://github.com/jupyterhub/jupyterhub) + [`KubeSpawner`](https://github.com/jupyterhub/kubespawner) | [`Kubeflow Notebooks`](https://www.kubeflow.org/docs/components/notebooks/) + [`Istio`](https://github.com/istio/istio) | 自研`devbox`模块 + 七/四层双网关 |
| :---: | :--- | :--- | :--- |
| **多集群与多终端覆盖** | 单集群为主，仅限网页`Jupyter` | 单集群依赖`Istio`，子路径重写易错 | 原生跨集群，网页终端、`WebIDE`与`SSH`全覆盖 |
| **本地`Remote-SSH`接入** | 不支持（需额外暴露`NodePort`） | 不支持四层`SSH`身份路由 | 单`:2222`端口免客户端插件按身份直连任意容器 |
| **算力周转与防僵尸治理** | 超时直接销毁`Pod` | 依赖人工手动启停 | 默认`0-GPU`启动 + 动态挂卡 + 四维判闲无损休眠 |
| **研发与运维投入** | **低**（开源套件直接配置） | 中（需维护`Istio`与`Kubeflow`组件） | **中高**（需自研维护双网关、内存路由与判闲器） |
| **适用场景边界** | 小型纯`Notebook`科研与教学环境 | 已深度运维`Istio`的单集群团队 | 兼顾多集群配额治理与本地重度`IDE`习惯的企业团队 |

综合上述权衡，为了统一衔接前文的多集群[`Volcano`](https://github.com/volcano-sh/volcano)队列配额体系、在不暴露宿主机`NodePort`的前提下同时满足浏览器免配置接入与本地`VSCode / Cursor Remote-SSH`直连，并落地默认`0-GPU`启动与四维复合判闲无损休眠，**本专栏后文各节与参考代码均围绕第三种「大仓自研`devbox`模块 + 南北向七/四层双网关」架构展开**（容器内集成`JupyterLab`、`code-server`与用户态`sshd`）。该方案需要平台团队承担双网关、内存路由与判闲器的研发和维护成本；若团队规模较小、仅需单集群网页`Notebook`分析，或集群已深度运维`Istio`服务网格且仅限浏览器访问，直接采用原生`JupyterHub`或`Kubeflow Notebooks`会更为轻便。

## Web保活终端与七层泛域名代理

![交互式开发工作台核心子模块设计：七层泛域名内存代理、四层单端口SSH复用避坑与三态无损休眠及四维复合判闲](<assets/训练平台队列治理与开发工作台建设：多租隔离、WebIDE代理与SSH网关/image-4.webp>)

为了让开发者随时打开浏览器即可轻量改代码、编辑`train.yaml`或预览调试端口，七层网页接入层重点落实三项工程机制：

1. **一次性短期票据鉴权与[`tmux`](https://github.com/tmux/tmux)断线保活终端**：前端打开多页签`Web`终端前，先向控制面申请绑定实例`ID`与创建人身份的短期一次性票据（落库`MySQL`使无状态网关任意副本均可完成`WebSocket`握手核验并当场销毁票据）；容器内自动附着或创建命名`tmux`会话，确保无论笔记本合盖断网还是控制面滚动升级，终端内正在执行的数据转换脚本与历史上下文输出均完整保留。
2. **在线工作区文件树防目录穿越与并发乐观锁**：针对控制台内嵌的轻量文件浏览器与在线代码编辑器（如基于[`CodeMirror`](https://github.com/codemirror/dev)），服务端读写接口强制对请求路径执行`filepath.Clean`与用户专属工作区前缀校验，封堵`..`目录穿越越权；保存写入时强制比对基准文件`SHA-256`摘要（乐观锁），防止开发者在网页编辑器与本地`SSH`会话同时修改同一脚本引发静默覆盖。
3. **摒弃动态`Ingress`重载，采用单条泛域名内存路由**：若每次启停开发机都去改写`Kubernetes Ingress`对象，底层[`NGINX`](https://nginx.org/)高频`reload`会批量掐断线上活跃`Jupyter` [`ZeroMQ`](https://github.com/zeromq/libzmq)内核与[`code-server`](https://github.com/coder/code-server)的`WebSocket`长连接，且共享主域名子路径极易引发`Cookie`同源串扰与静态资源`404`。采用泛域名`https://<inst>--<ws>--<port>.ide.ai.internal`配合`devbox`网关内存`Informer`路由表，可同时实现**零重载不断流、独立浏览器`Origin`沙箱隔离以及容器内任意监听端口（如`:7860`调试页）免配即开即看**，并由网关校验创建人登录态后在转发头自动代填容器内部随机鉴权`Token`。

## 四层单端口SSH复用与环境保留

针对习惯本地`VSCode / Cursor / PyCharm Remote-SSH`深度编码调试的算法工程师，工作台无需占用任何宿主机`NodePort`，也不要求用户在本地电脑安装专有`ProxyCommand`二进制客户端，而是直接利用`SSH`协议（`RFC 4252`）握手阶段明文携带登录用户名与公钥指纹的标准特征，在单一`:2222`端口实现**多租户无感知透明路由**：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 26, "width": 150, "height": 54, "messageMargin": 36, "boxMargin": 14, "noteMargin": 12, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant IDE as 本地 IDE<br/>VSCode / Cursor SSH
    participant GW as 四层 Go SSH<br/>复用网关 (:2222)
    participant Auth as 公钥账本与<br/>Informer 路由索引
    participant Pod as 目标开发容器<br/>用户态 sshd (:2222)

    rect rgb(239, 246, 255)
        Note over IDE,Auth: 阶段一：属主公钥核验与容器内网定位
        IDE->>GW: TCP 连接 :2222 发起握手<br/>User = "ws-llm.dev-01", PubKey
        GW->>Auth: 校验 PubKey 是否归属实例创建人<br/>并 O(1) 查询目标容器 Pod IP
        Auth-->>GW: 鉴权通过，返回目标容器地址<br/>与真实非 root POSIX 用户名
    end

    rect rgb(240, 253, 250)
        Note over IDE,Pod: 阶段二：多路 Channel 透明桥接与真实交互采样
        GW->>Pod: 持内部跳板密钥拨号目标 Pod :2222
        IDE->>GW: 开启多路 Channel<br/>session / sftp / direct-tcpip
        GW->>Pod: 双向透明转发全部流数据<br/>仅在捕获交互 PTY 人工键入时节流刷新活跃时刻
    end
```

:::warning 关键工程避坑：非特权SSHD启动与动态环境变量保留
1. **非`root`用户态运行`sshd`与持久化`HostKey`**：开发容器严禁以`root（UID 0）`运行守护进程，应在容器入口脚本中于共享网盘个人隐藏目录（如`~/.platform-sshd/`）一次性生成专属`HostKey`与独立监听`:2222`端口的`sshd_config`——如此即使开发机经历休眠销毁`Pod`再重新挂卡唤醒，客户端感知的`SSH`主机指纹依然恒定不变，彻底避免频繁弹出`REMOTE HOST IDENTIFICATION HAS CHANGED`中间人拦截警告。
2. **防止`OpenSSH`登录会话清空`Kubelet`动态注入变量**：[`OpenSSH`](https://www.openssh.org/)在拉起用户登录`Shell`时会默认重置并丢弃`PID 1`父进程的环境变量！容器入口脚本必须在启动用户态`sshd`前，将`Kubelet`与设备插件动态注入的`CUDA_VISIBLE_DEVICES`、`NVIDIA_VISIBLE_DEVICES`、`LD_LIBRARY_PATH`、`NCCL_*`及代理配置导出写入`~/.platform_env.sh`并由`~/.bashrc`自动加载，否则用户通过`Remote-SSH`连入后执行`torch.cuda.is_available()`会异常返回`False`。
:::

## 三态无损休眠与四维复合判闲

为彻底根治“下班忘关机僵尸占卡”且绝不丢失开发者的工作进度与现场依赖，个人开发机生命周期设计为**无卡编辑态（`RunningCPUOnly`，新建默认态）**、**带卡调试态（`RunningGPU`）**与**零算力休眠态（`Hibernated`，销毁计算`Pod`释放全部配额，完整保留`XSKY MeshFS`个人目录与结合[容器在线差量固化](/ai/thousand-gpu-cluster/unified-asset-registry-csi-multipart-upload-and-image-commit)保存的环境镜像引用）**三态可逆切换：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 44, "rankSpacing": 56, "padding": 16}}}%%
flowchart LR
    S0(["<b>新建实例默认态</b><br/>0-GPU 秒级拉起"]) ==> CPU["<b>RunningCPUOnly</b><br/>零加速卡消耗<br/>写代码 · 改配置 · 查日志"]
    CPU ==>|"按需切入调试队列<br/>动态挂载 GPU"| GPU["<b>RunningGPU</b><br/>带卡单步调试<br/>与小样本前向验证"]
    GPU ==>|"四维判闲超阈值<br/>释放显卡 · 保留现场"| HIB["<b>Hibernated</b><br/>零计算资源占用<br/>持久化网盘与固化镜像"]
    GPU -.->|"调试完毕主动退卡"| CPU
    HIB -.->|"默认无卡秒级唤醒"| CPU
    HIB -.->|"按原规格带卡唤醒"| GPU

    classDef init fill:#F1F5F9,stroke:#64748B,stroke-width:1.5px,color:#0F172A;
    classDef cpu fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef gpu fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef hib fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class S0 init;
    class CPU cpu;
    class GPU gpu;
    class HIB hib;
```

在设计后台自动判闲器时，必须绕开一处高频工程陷阱：**当用户本地挂着`VSCode / Cursor Remote-SSH`合盖或锁屏离开时，容器内的`VSCode Server`守护进程仍会每隔十余秒自动产生心跳读写与状态轮询流量**——若仅凭“存在活跃`TCP / SSH`连接”判定，带卡容器将永远无法休眠；反之，若仅凭“`GPU`利用率为`0%`”一刀切回收，正在容器内用多线程`CPU`编译自定义`CUDA`算子或认真敲代码的工程师就会被粗暴踢下线。

因此，`devbox`采用**四维复合交集判闲准则**（仅当以下四个维度在连续观察窗内**同时满足静默条件**，且提前推送飞书/站内通知后无人点击续期时，才自动执行退卡或休眠）：

| 判闲信号维度 | 采集源与静默判定阈值 | 防误杀与防漏判工程价值 |
| :--- | :--- | :--- |
| **`GPU`核心计算静默** | 经[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)查询[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter) `v4.x`采集的`SM`活跃度`< 2%` | 保护正在运行小样本训练步或断点前向推理的带卡调试实例 |
| **显存读写带宽静默** | 连续观察窗口内`DCGM`显存控制器读写带宽接近`0%` | 精准识别仅在`Python`交互终端执行`import torch`占死显存却无实际核函数执行的空挂会话 |
| **容器`CPU`负载低谷** | 容器`cgroup v2 cpu.stat`窗口平均占用`< 0.3 Core` | **保护正在利用`CPU`编译[`FlashAttention`](https://github.com/Dao-AILab/flash-attention)扩展、预处理小样本数据或跑单测的开发者** |
| **网关真实人类交互静默** | `Jupyter`单元格执行事件与交互式`PTY`标准输入静默超阈值 | **彻底滤除`VSCode Server`后台自动轮询心跳包，只采信真实键盘键入与单元格执行动作** |

## 双网关路由与活跃采样参考代码

下面给出大仓`apps/backend/internal/service/devbox/sshgw`子模块中，基于[`golang.org/x/crypto/ssh`](https://pkg.go.dev/golang.org/x/crypto/ssh)实现单一`:2222`端口多租创建人公钥路由、`session / direct-tcpip`多通道透明桥接以及免疫后台轮询噪声的交互`PTY`活跃时刻节流上报**核心`Go 1.24+`参考代码**：

```go
// apps/backend/internal/service/devbox/sshgw/proxy_ref.go —— 单端口多租 SSH 协议路由与交互活跃度采样参考示例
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

// InstanceResolver 由 devbox 模块基于控制面 SlimPodInformer 内存索引实现：O(1) 核验属主并解析容器地址（零 APIServer 实时查询）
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
		HostKeyCallback: ssh.InsecureIgnoreHostKey(), // 受控集群内网开发容器跳板直连
		Timeout:         8 * time.Second,
	})
	if err != nil {
		return
	}
	defer upConn.Close()

	var lastTouchUnix atomic.Int64
	markInteractive := func() {
		now := time.Now()
		// 60 秒节流合并上报一次真实交互时刻，消除高频敲代码对控制面账本库的写放大
		if now.Unix()-lastTouchUnix.Load() >= 60 {
			lastTouchUnix.Store(now.Unix())
			resolver.RecordHumanActivity(ext["ws"], ext["inst"], now)
		}
	}

	// 同时支持交互终端/SFTP (session) 与本地 IDE 远程端口转发 (direct-tcpip)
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
				// 仅当通道为交互式 PTY 且非空心跳字节时才触发活跃续期，滤除 VSCode Server 后台轮询干扰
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

交互式开发工作台是平衡算法团队日常编码丝滑体验与调试池算力周转率的枢纽模块，其核心设计围绕四点闭环：

1. **默认`0-GPU`无卡启动与按需动态挂卡分离**：将占`80%`工时的纯编码、配置编辑与日志排查分流至零显卡消耗的纯`CPU`队列，仅在确需前向验证时按需切换至调试切分队列。
2. **共享网盘同路径挂载与断线保活一致体验**：注入真实非`root`数字`UID/GID`挂载`XSKY MeshFS`共享网盘，保证开发机调通脚本零改路径即可投产分布式训练；结合[`tmux`](https://github.com/tmux/tmux)会话保活与乐观锁编辑器兼顾可靠性与创建人私密隔离。
3. **七/四层无状态双网关彻底告别`NodePort`与重载断连**：七层网关以单条泛域名内存路由提供浏览器`Origin`安全隔离与调试端口即开即看；四层网关基于[`Go x/crypto/ssh`](https://pkg.go.dev/golang.org/x/crypto/ssh)在单一`:2222`端口免插件直通本地重度`IDE`。
4. **四维交集判闲与三态无损休眠消灭僵尸占卡**：联合`SM`利用率、显存带宽、容器`CPU`水位与真实`PTY`交互帧过滤后台心跳伪活跃，在自动回收闲置显卡的同时完整保留共享网盘与固化镜像工作现场。

当代码与小样本配置在开发工作台验证就绪后，下一步便是将其正式投向多机八卡`RDMA`算力池——下一篇我们将深入拆解**同步预训练与微调模块**，纵向贯通提交前`5D`显存拓扑预检、五道安全通信基线注入与`Kubeflow Trainer v2`多机训练实战。

## 参考资料

- [JupyterHub Documentation: Single-User Server Environment Contract](https://jupyterhub.readthedocs.io/en/stable/reference/spawners.html)
- [Zero to JupyterHub with Kubernetes (Z2JH) & KubeSpawner](https://github.com/jupyterhub/zero-to-jupyterhub-k8s)
- [Kubeflow Notebooks: Cloud-Native Interactive Workbench Component](https://www.kubeflow.org/docs/components/notebooks/)
- [Coder & code-server Official Guide: Running VS Code Behind Reverse Proxies](https://coder.com/docs/code-server/guide)
- [tmux: Terminal Multiplexer for Persistent Remote Sessions](https://github.com/tmux/tmux)
- [NVIDIA DCGM Exporter: GPU Utilization & Memory Bandwidth Telemetry](https://github.com/NVIDIA/dcgm-exporter)
- [Go Extended Cryptography Package: golang.org/x/crypto/ssh Server & Channel Multiplexing](https://pkg.go.dev/golang.org/x/crypto/ssh)
- [RFC 4252 & RFC 4254: The Secure Shell (SSH) Authentication and Connection Protocols](https://datatracker.ietf.org/doc/html/rfc4254)
