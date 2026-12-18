---
title: "49 | 交互式开发工作台：默认无卡编排、WebIDE泛域名代理与单端口SSH网关"
url: "https://johng.cn/ai/thousand-gpu-cluster/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/multi-tenant-interactive-dev-workbench-jupyterhub-webide-and-ssh-gateway.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.5 开发训练平台与模型流水线建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-04"
updated: "2026-12-16"
description: "粗暴分配常驻带卡容器与静态NodePort极易耗尽端口池、引发路径割裂，锁屏忘关机更会导致僵尸占卡。对比工作台架构及临时NodePort与单端口SSH网关双模接入，详解无卡编排、静态泛域名代理与四维判闲无损休眠。"
keywords: ["千卡集群实战", "交互式开发工作台", "个人开发机", "默认无卡启动", "JupyterHub架构", "Kubeflow Notebooks", "VSCode Web", "code-server", "Remote-SSH直连", "七层泛域名动态代理", "WebSocket保活终端", "四层SSH复用网关", "tmux断线保活", "高速共享网盘同路径", "GPU闲置自动休眠", "四维复合判闲", "临时NodePort直连", "独立网关部署", "大仓devbox模块"]
---

# 49 | 交互式开发工作台：默认无卡编排、WebIDE泛域名代理与单端口SSH网关

## 在线交互研发痛点与工作台边界

![交互式开发工作台三大生产顽疾与治理破局：研发时间分配洞察及整机拓扑碎片、端口路径越权与僵尸占卡治理对照](https://johng.cn/assets/images/image-2-94cb786878761999782848a7f7d220e7.webp)

在上一篇通过四类资源队列准入开关（`allow_devbox`）将个人开发容器彻底挡在八卡整机强同步训练池之外后，接下来直接面对算法工程师日常停留时间最长的第一业务入口——**多租户交互式开发工作台（大仓`apps/backend/internal/service/devbox`模块）**。

在大模型真实研发周期中，算法人员超过`80%`的日常工时并非在跑满多机训练算力，而是消耗在阅读与重构模型代码、验证分词器与数据加载脚本、编写训练参数配置以及单步小样本前向验证上。若缺乏精细化的工作台软件治理，仅粗暴地为每位工程师拉起一个常驻带卡`Pod`并长期静态占用宿主机`NodePort`，很快就会引爆三类生产顽疾：

- **日常纯编码阶段白白锁死昂贵加速卡**：写代码、查日志与改`YAML`原本只需通用`CPU`与共享网盘即可流畅完成；若新建开发机默认绑定`1 ~ 2`张加速卡且全天候常驻，大量显卡会沦为高价“大号文本编辑器底座”；
- **静态端口泛滥、目录割裂与东西向越权风险**：数百名开发者若为[`JupyterLab`](https://github.com/jupyterlab/jupyterlab)、`WebIDE`与`SSH`分别长期绑定静态`NodePort`且不随休眠回收，会迅速耗尽集群端口池；若开发容器挂载的目录路径或用户`UID`与正式分布式训练作业不一致，调通的脚本一提交多机训练就会报路径缺失或`Permission denied`；且在共享团队工作空间下若无严格属主拦截，极易造成个人未提交源码与私钥外泄；
- **锁屏离开引发全天候“僵尸占卡”**：开发者挂卡连上本地`VSCode / Cursor`跑完几分钟小样本测试后去开会或下班合盖，加速卡显存被`CUDA Context`持续占住而核心计算利用率连续数十小时为`0%`，严重拖垮调试池算力周转率。

因此，`devbox`模块严守三条工程边界：**新建默认路由至无卡纯`CPU`队列（`0-GPU`启动）、强制对齐与分布式训练完全一致的非`root`数字身份与`XSKY MeshFS`共享网盘逻辑路径、以与控制面发版解耦的独立接入层（七层静态泛域名代理配合按网络互通边界选用的临时`NodePort`直连或四层单端口`SSH`网关）及四维复合判闲实现零静态端口泛滥与无损休眠回收**。

## 三大交互式工作台架构对比

![多租户交互式开发工作台三大建设架构与双平面网关对比：横向对照原生JupyterHub集中式架构、Kubeflow Notebooks服务网格架构及控制面devbox模块基于Informer路由配合七层WebIDE与四层SSH双网关架构](https://johng.cn/assets/images/image-1-238a09a3bac747458c459089810752ff.webp)

围绕如何在[`Kubernetes`](https://kubernetes.io/)之上构建多租户云端交互开发环境，业界主要有**三种典型架构路线**。

### 原生JupyterHub加KubeSpawner集中式架构

直接部署开源社区[`Zero to JupyterHub with Kubernetes`](https://github.com/jupyterhub/zero-to-jupyterhub-k8s)（`Z2JH`）套件，由中心有状态`Hub`进程调用[`KubeSpawner`](https://github.com/jupyterhub/kubespawner)在单集群内拉起单用户`Pod`，并通过内置[`Configurable HTTP Proxy`](https://github.com/jupyterhub/configurable-http-proxy)转发网页流量。

- **架构特点**：`Jupyter`生态成熟、开箱即用；但中心`Hub`紧耦合于单一集群，难以融入企业多集群正交队列与配额账本，且仅支持七层`HTTP`转发，**不支持本地`VSCode / Cursor Remote-SSH`四层直连**，内置闲置清理器会直接删除实例而非无损切回`0-GPU`模式。
- **适用场景**：**小规模、单集群且仅使用浏览器`Notebook`做数据分析的科研或教学环境**。

### Kubeflow Notebooks加Istio服务网格架构

采用[`Kubeflow`](https://github.com/kubeflow/kubeflow)社区的[`Notebook CRD`](https://www.kubeflow.org/docs/components/notebooks/)控制器托管`StatefulSet`，每个开发实例自动生成[`Istio`](https://github.com/istio/istio) `VirtualService`路径前缀路由规则。

- **架构特点**：声明式调谐稳定性优于单点`Hub`进程；但强依赖重量级`Istio`服务网格，基于子路径重写（`URI Prefix Rewrite`）极易导致`WebIDE`或容器内临时调试网页（如[`Gradio`](https://github.com/gradio-app/gradio)）静态资源`404`，同样缺失原生多租户单端口`SSH`复用网关。
- **适用场景**：**集群已全面运维`Istio`服务网格、仅需浏览器端交互访问的单集群团队**。

### 大仓自研devbox加南北向双接入层架构

吸收`JupyterHub`简洁的单用户容器契约，延续控制面高性价比`SharedInformer`无侵入基线——无需在数据面维护自定义`DevBox Operator`，由大仓`devbox`模块通过`Server-Side Apply`编排非特权开发容器、依托本地`SlimPodInformer`内存索引实时维护`O(1)`实例路由表；同时将**南北向交互接入层在生产部署上与业务控制面`platform-server`拆分为独立无状态`Deployment`**（确保控制面日常发版不中断在线长连接），并在集群边缘显式区分七层静态泛域名[`NGINX`](https://nginx.org/)入口与四层`Remote-SSH`双模接入路径（办公网与节点网络互通时采用**按需临时`NodePort`直连**，网段隔离时采用**纯四层`LB` + 独立单端口`SSH`复用网关**）：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 28, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph Clients ["<span style='white-space:nowrap'><b>① 多模态研发接入端</b></span>"]
        direction LR
        Browser["<b>浏览器免配置接入</b><br/>内置 tmux 终端 · 在线文件树<br/>JupyterLab · VSCode Web"]
        LocalIDE["<b>本地重度 IDE 接入</b><br/>VSCode · Cursor · PyCharm<br/>Remote-SSH 与端口转发"]
        Browser ~~~ LocalIDE
    end

    subgraph Edge ["<span style='white-space:nowrap'><b>② 集群边缘入口层</b>（静态 TLS 卸载与四层分发）</span>"]
        direction LR
        NginxL7["<b>静态泛域名 NGINX Ingress</b><br/>单条 *.ide.ai.internal 卸载 TLS<br/>规则永不动态变更 · 零 reload"]
        NodePort["<b>模式 A：按需临时 NodePort</b><br/>办公网与节点互通（当前选用）<br/>休眠或停止即删 Service 释放"]
        L4LB["<b>模式 B：纯四层 LB (:2222)</b><br/>优先 LVS / NLB / MetalLB<br/>网段隔离时收敛单一入口"]
        NginxL7 ~~~ NodePort ~~~ L4LB
    end

    subgraph Gateways ["<span style='white-space:nowrap'><b>③ 独立部署的南北向转发层</b>（与业务控制面发版解耦）</span>"]
        direction LR
        L7["<b>七层泛域名 WebIDE 代理</b><br/>Informer 内存路由 · 属主核验<br/>自动代填容器内部鉴权 Token"]
        Direct["<b>模式 A：节点内核直转（免代理）</b><br/>kube-proxy / Cilium eBPF 直达<br/>零用户态二次加解密与发版断连"]
        L4["<b>模式 B：四层 SSH 复用网关</b><br/>解析 user=ws.inst · 公钥鉴权<br/>两段式 SSH 终结与多通道桥接"]
        L7 ~~~ Direct ~~~ L4
    end

    subgraph DataPlane ["<span style='white-space:nowrap'><b>④ 开发准入队列与自动治理闭环</b>（0-GPU 默认池 / 按需切分调试池）</span>"]
        direction LR
        Pod["<b>非特权开发容器（OpenLDAP UID/GID）</b><br/>tmux 会话 · Jupyter (:8888) · code-server (:8080)<br/>用户态 sshd (:2222) · 同路径挂载 MeshFS 网盘"]
        Culler["<b>master_only 四维复合判闲器</b><br/>过滤后台心跳噪声 · 汇聚真实交互时刻<br/>超阈值回收算力 · 同步释放临时 NodePort"]
        Culler -.->|"<span style='white-space:nowrap'>调谐规格与端口生命周期</span>"| Pod
    end

    Clients ==>|"<span style='white-space:nowrap'>HTTPS / WebSocket 与 Remote-SSH 双路接入</span>"| Edge
    Edge ==>|"<span style='white-space:nowrap'>L7 静态反代 · L4 按网络互通走内核直转或四层分发</span>"| Gateways
    Gateways ==>|"<span style='white-space:nowrap'>透传目标开发容器 · 汇聚真实人类交互活跃时刻</span>"| DataPlane

    classDef c1 fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#FFFFFF,stroke:#0284C7,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef c3d fill:#F0FDF4,stroke:#16A34A,stroke-width:1.5px,stroke-dasharray:5 3,color:#0F172A;
    classDef c4 fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c5 fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class Browser,LocalIDE c1;
    class NginxL7,NodePort,L4LB c2;
    class L7,L4 c3;
    class Direct c3d;
    class Pod c4;
    class Culler c5;

    style Clients fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style Edge fill:#F0F9FF,stroke:#7DD3FC,stroke-width:1.5px,color:#0C4A6E;
    style Gateways fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style DataPlane fill:#FFFBEB,stroke:#FCD34D,stroke-width:1.5px,color:#92400E;
```

三种交互工作台方案在多端兼容性、算力保护与研发投入上的横向对比如下：

| 评估维度 | 原生[`JupyterHub`](https://github.com/jupyterhub/jupyterhub) + [`KubeSpawner`](https://github.com/jupyterhub/kubespawner) | [`Kubeflow Notebooks`](https://www.kubeflow.org/docs/components/notebooks/) + [`Istio`](https://github.com/istio/istio) | 自研`devbox`模块 + 独立双接入层 |
| :---: | :--- | :--- | :--- |
| **多集群与多终端覆盖** | 单集群为主，仅限网页`Jupyter` | 单集群依赖`Istio`，子路径重写易错 | 原生跨集群，网页终端、`WebIDE`与`SSH`全覆盖 |
| **本地`Remote-SSH`接入** | 不支持（需人工额外维护端口） | 不支持四层`SSH`身份路由 | 支持**按需临时`NodePort`直连**（节点互通）与**单`:2222`端口`SSH`网关**（网段隔离）双模式 |
| **算力周转与防僵尸治理** | 超时直接销毁`Pod` | 依赖人工手动启停 | 默认`0-GPU`启动 + 动态挂卡 + 四维判闲无损休眠并回收端口 |
| **研发与运维投入** | **低**（开源套件直接配置） | 中（需维护`Istio`与`Kubeflow`组件） | **中至中高**（选用临时`NodePort`可省去`SSH`代理维护；启用双网关则需维护内存路由与代理副本） |
| **适用场景边界** | 小型纯`Notebook`科研与教学环境 | 已深度运维`Istio`的单集群团队 | 兼顾多集群配额治理与本地重度`IDE`习惯的企业团队 |

综合上述权衡，为了统一衔接前文的多集群[`Volcano`](https://github.com/volcano-sh/volcano)队列配额体系、同时满足浏览器免配置接入与本地`VSCode / Cursor Remote-SSH`深度编码，并落地默认`0-GPU`启动与四维复合判闲无损休眠，**后文各节与参考代码均围绕第三种「大仓自研`devbox`模块 + 独立无状态接入层」架构展开**（容器内集成`JupyterLab`、`code-server`与用户态`sshd`；其中`Remote-SSH`按网络互通边界给出临时`NodePort`直连与单端口`SSH`复用网关两种落地形态对比与选型说明）。若团队规模较小、仅需单集群网页`Notebook`分析，或集群已深度运维`Istio`服务网格且仅限浏览器访问，直接采用原生`JupyterHub`或`Kubeflow Notebooks`会更为轻便。

## Web保活终端与七层泛域名代理

![交互式开发工作台核心子模块设计：七层泛域名内存代理、四层单端口SSH复用避坑与三态无损休眠及四维复合判闲](https://johng.cn/assets/images/image-4-b665d9620b6e5cf9ed4fa4f47226ca35.webp)

为了让开发者随时打开浏览器即可轻量改代码、编辑`train.yaml`或预览调试端口，七层网页接入层重点落实三项工程机制：

1. **一次性短期票据鉴权与[`tmux`](https://github.com/tmux/tmux)断线保活终端**：前端打开多页签`Web`终端前，先向控制面申请绑定实例`ID`与创建人身份的短期一次性票据（落库`MySQL`使无状态网关任意副本均可完成`WebSocket`握手核验并当场销毁票据）；容器内自动附着或创建命名`tmux`会话，确保无论笔记本合盖断网还是控制面滚动升级，终端内正在执行的数据转换脚本与历史上下文输出均完整保留。
2. **在线工作区文件树防目录穿越与并发乐观锁**：针对控制台内嵌的轻量文件浏览器与在线代码编辑器（如基于[`CodeMirror`](https://github.com/codemirror/dev)），服务端读写接口强制对请求路径执行`filepath.Clean`与用户专属工作区前缀校验，封堵`..`目录穿越越权；保存写入时强制比对基准文件`SHA-256`摘要（乐观锁），防止开发者在网页编辑器与本地`SSH`会话同时修改同一脚本引发静默覆盖。
3. **摒弃动态`Ingress`重载，采用「单条静态泛域名`NGINX` + 独立内存代理」**：若每次启停开发机都去改写`Kubernetes Ingress`对象，底层[`NGINX`](https://nginx.org/)高频`reload`会批量掐断线上活跃`Jupyter` [`ZeroMQ`](https://github.com/zeromq/libzmq)内核与[`code-server`](https://github.com/coder/code-server)的`WebSocket`长连接，且共享主域名子路径极易引发`Cookie`同源串扰与静态资源`404`。真实物理链路为`浏览器 → 边缘LB / 单条静态 *.ide.ai.internal NGINX Ingress（仅做HTTPS TLS卸载，规则永不随实例变更） → 独立无状态部署的devbox七层内存代理 → 目标开发容器`——既依托静态泛域名消除`NGINX`高频重载、提供独立浏览器`Origin`沙箱隔离与容器内任意监听端口（如`:7860`调试页）免配即看，又将代理进程与业务控制面`platform-server`拆开部署，使控制面日常发版不影响在线`WebIDE`长连接，并在网关核验创建人登录态后自动代填容器内部随机鉴权`Token`。

## 临时NodePort与四层SSH网关接入

![临时NodePort直连与四层单端口SSH复用网关双模接入架构：按办公网与计算节点网络互通边界分流选型，涵盖生命周期端口回收、两段式协议路由及非特权sshd与GPU环境变量保留避坑底线](https://johng.cn/assets/images/image-5-90c89b1cba95ecdfbc535117c7238860.webp)

针对习惯本地`VSCode / Cursor / PyCharm Remote-SSH`深度编码调试的算法工程师，如何在**不长期耗尽端口池**与**控制链路复杂度**之间取得平衡，核心边界在于**开发者办公网（含内网`VPN`）与`Kubernetes`计算节点网络是否互通**。围绕这一边界，工作台提供**按需临时`NodePort`直连**与**四层单端口`SSH`复用网关**两种工程方案。

### 方案一：按需临时NodePort直连

在用户办公网与集群计算节点网络互通的前提下，无需额外引入用户态`SSH`中转层，而是借助[`Kubernetes Service (NodePort)`](https://kubernetes.io/docs/concepts/services-networking/service/#type-nodeport)实现**按需动态分配、用完即刻释放**的极简直连：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 360, "nodeSpacing": 32, "rankSpacing": 44, "padding": 14}}}%%
flowchart LR
    IDE["<b>本地 IDE</b><br/>VSCode / Cursor<br/>Remote-SSH"] ==>|"直连节点 IP:NodePort<br/>单段端到端加密"| K8S["<b>K8s 节点内核转发</b><br/>kube-proxy / Cilium eBPF<br/>零用户态代理开销"]
    K8S ==>|"DNAT 直达容器 :2222"| POD["<b>开发容器用户态 sshd</b><br/>持久化 HostKey 校验<br/>pts / tmux 活跃上报"]
    CTL["<b>devbox 生命周期控制器</b><br/>新建/唤醒时创建临时 Service<br/>休眠/停止时立即删除释放端口"] -.->|"动态绑定与即时回收"| K8S

    classDef c1 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#F0FDFA,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef c4 fill:#FAF5FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    class IDE c1;
    class K8S c2;
    class POD c3;
    class CTL c4;
```

- **端口临时化，避免耗尽端口池**：`NodePort`并非静态绑定在每个用户的长期配置上，而是在开发机新建或从休眠唤醒进入运行态时，由`devbox`控制器动态创建一条指向目标`Pod:2222`的临时`NodePort Service`；**一旦用户主动停止实例，或四维判闲器将其切入`Hibernated`休眠态，控制器立即删除该`Service`并秒级回收端口**。按`Kubernetes`默认`30000 ~ 32767`端口段计算，动态回收机制可同时承载两千余个在线活跃实例，足以覆盖常规企业研发团队的并发开发规模。
- **链路最短、零代理瓶颈且抗发版断连**：真实数据面为`本地IDE → 节点内核kube-proxy / Cilium eBPF → 开发容器sshd(:2222)`（其中[`Cilium`](https://github.com/cilium/cilium) `eBPF`数据面可直接完成内核态`DNAT`），完全省去`NGINX`与用户态`Go`代理的二次加解密与内存拷贝，不仅交互延迟最低、`SFTP`大文件传输与端口转发可直接跑满节点网卡，而且平台业务控制面高频发版重启完全不会影响已建立的`SSH`长连接。
- **配套安全、体验与判闲适配**：容器内`sshd`强制关闭密码登录（`PasswordAuthentication no`），仅向创建人的非`root`账户注入平台公钥账本中的授权公钥；针对休眠唤醒后临时端口可能变化的问题，控制台提供一键复制连接串并配套`platform-cli devbox ssh <instance> --sync-config`命令自动刷新本地`~/.ssh/config`主机映射；由于流量不经`SSH`网关层，四维复合判闲中的“人类交互静默”维度改由容器内轻量探针采集`/dev/pts/*`终端活跃时间戳与`tmux`客户端活动时间（天然过滤无`PTY`的`VSCode Server`后台轮询）。

### 方案二：四层单端口SSH复用网关

当企业安全规范严格隔离办公网与智算计算节点网段（防火墙不允许开放计算节点`30000 ~ 32767`端口段），或需要跨多个隔离集群对外收敛为单一固定`SSH`入口时，则可采用**四层单端口`SSH`复用网关**。该方案无需客户端安装专有`ProxyCommand`插件，而是利用`SSH`协议（`RFC 4252`）握手阶段明文携带用户名与公钥指纹的标准特征，在单一`:2222`端口完成多租户透明路由。

在真实生产集群中，需要注意**入口层选型、部署隔离与链路开销**三项工程事实：

- **显式补齐网关前的四层入口层**：完整物理链路为`本地IDE → 边缘四层负载均衡（优先采用纯四层LVS / 云NLB / 裸金属MetalLB，或在已有统一入口使用NGINX Stream :2222） → 独立无状态部署的Go SSH复用网关(:2222) → 开发容器用户态sshd(:2222)`。该链路**不走七层`HTTP NGINX Ingress`**；且相比[`NGINX Stream`](https://nginx.org/en/docs/stream/ngx_stream_core_module.html)，生产环境更优先使用纯四层`LVS`、云`NLB`或裸金属[`MetalLB`](https://github.com/metallb/metallb)（`BGP / ECMP`）直接将`:2222`流量分发至网关`Pod`，既减少一层用户态拷贝，也避免`NGINX`因其他业务配置变更触发`reload`或`proxy_timeout`超时导致全员`SSH`集体断连。
- **网关与控制面拆分部署**：虽然`sshgw`代码位于大仓`apps/backend/internal/service/devbox/sshgw`，但生产部署时应与业务控制面`platform-server`拆分为**独立的无状态`Deployment`**（多副本共享同一份持久化的网关`HostKey`），确保控制面日常发版不中断开发者的长连接会话。
- **两段式`SSH`终结的真实延迟与吞吐边界**：该方案并非纯`TCP`字节透传（纯四层透传无法读取`SSH`用户名），而是由`Go`网关先与本地客户端完成第一段`SSH`握手与公钥属主鉴权，再持内部跳板密钥与目标容器建立第二段`SSH`连接并桥接多路`Channel`。就性能而言，内网四层`LB`（约`0.1 ~ 0.5 ms`）叠加建连后内存流转发与`CPU AES-NI`硬件加解密（单帧通常`< 1 ms`），合计额外延迟约`1 ~ 2 ms`，相比办公网到机房的`5 ~ 30 ms`往返时延及人类敲键感知阈值（约`50 ms`）几乎无感；但因存在双端加解密与用户态内存拷贝，**大文件传输不应走`SSH / SFTP`通道**，数据集与模型权重须统一走资产平台对象存储预签名分片直传或共享网盘`XSKY MeshFS`。

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 22, "width": 146, "height": 54, "messageMargin": 36, "boxMargin": 14, "noteMargin": 12, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant IDE as 本地 IDE<br/>VSCode / Cursor SSH
    participant LB as 边缘四层 LB<br/>LVS / NLB / MetalLB
    participant GW as 独立 Go SSH<br/>复用网关 (:2222)
    participant Auth as 公钥账本与<br/>Informer 路由索引
    participant Pod as 目标开发容器<br/>用户态 sshd (:2222)

    rect rgb(239, 246, 255)
        Note over IDE,Auth: 阶段一：四层转发、属主公钥核验与容器定位
        IDE->>LB: TCP 连接 ssh.ai.internal:2222
        LB->>GW: 纯四层分发至健康网关副本
        IDE->>GW: SSH 握手 User="ws-llm.dev-01", PubKey
        GW->>Auth: 校验 PubKey 归属创建人<br/>并 O(1) 查询目标容器 Pod IP
        Auth-->>GW: 鉴权通过，返回目标容器地址<br/>与真实非 root POSIX 用户名
    end

    rect rgb(240, 253, 250)
        Note over IDE,Pod: 阶段二：两段式 SSH 终结与多通道透明桥接
        GW->>Pod: 持内部跳板密钥拨号目标 Pod :2222
        IDE->>GW: 开启多路 Channel<br/>session / sftp / direct-tcpip
        GW->>Pod: 双向透明转发全部流数据<br/>捕获交互 PTY 键入节流上报活跃时刻
    end
```

### 两种SSH接入方案对比与当前选型

两种方案并非绝对优劣关系，而是分别对应不同的企业网络边界与治理诉求，横向对比如下：

| 对比维度 | 方案一：按需临时`NodePort`直连 | 方案二：四层单端口`SSH`复用网关 |
| :---: | :--- | :--- |
| **网络连通前提** | **办公网与计算节点网络互通**（放行节点`NodePort`段） | **支持网段完全隔离**（仅需对外放行网关单一`:2222`端口） |
| **完整物理链路** | `IDE → 节点内核转发 → 容器 sshd`（最短路径） | `IDE → 四层 LB → 独立 Go sshgw → 容器 sshd` |
| **端口占用与释放** | 运行态动态分配，停止或休眠即删`Service`回收 | 零`NodePort`占用，全集群共用单一入口端口 |
| **延迟与吞吐表现** | 内核直转零二次加解密，延迟最低且`SFTP`无代理瓶颈 | 交互延迟约增`1 ~ 2 ms`（体感无感）；大吞吐受限于双端加解密 |
| **长连接稳定性** | 极高，不受控制面或网关发版重启影响 | 依赖网关与控制面拆分部署，以及前置避免`NGINX`频繁`reload` |
| **休眠唤醒端口变化** | 重新唤醒后端口号可能变更（需配合`CLI`刷新配置） | **地址与端口恒定不变**，跨多集群体验完全一致 |
| **真实交互活跃采集** | 由容器内轻量探针读取`/dev/pts/*`与`tmux`活动时间 | 网关层原位识别交互式`PTY`帧并节流上报 |
| **研发与运维复杂度** | **低**（仅需控制面按生命周期管理临时`Service`） | **中高**（需研发维护独立`sshgw`副本、共享`HostKey`与四层`LB`） |

结合上述对比说明**当前业务场景的方案选型**：

- **当前生产场景选用「方案一：按需临时`NodePort`直连」**：在我们当前落地的实际业务环境中，算法团队的办公网（及内网`VPN`）与开发调试池计算节点网络直接互通，安全基线通过内网隔离、节点安全组白名单与容器非`root`公钥鉴权闭环保障。在此前提下，采用**运行态动态分配、休眠/停止立即删除释放的临时`NodePort`方案**链路最短、无中间用户态代理瓶颈、彻底免受平台发版断流困扰，研发与运维投入也最为轻便。
- **保留「方案二：四层单端口`SSH`复用网关」作为网络隔离场景的演进方案**：当业务扩展至办公网与算力节点彻底隔离的跨机房或多云环境，或安全合规要求收敛全集群端口暴露面时，无需改动容器镜像与内部`sshd`契约，即可独立部署`sshgw`网关平滑切入单端口复用模式（后文参考代码中同样保留`sshgw`完整实现供对应场景团队直接参考）。

:::warning 关键工程避坑：非特权SSHD启动、HostKey持久化与动态环境变量保留
1. **非`root`用户态运行`sshd`与双场景`HostKey`持久化**：开发容器严禁以`root（UID 0）`运行守护进程，应在容器入口脚本中于共享网盘个人隐藏目录（如`~/.platform-sshd/`）一次性生成专属`HostKey`与独立监听`:2222`端口的`sshd_config`（同时强制`PasswordAuthentication no`仅允许创建人公钥登录）。在**临时`NodePort`直连模式**下，即使开发机经历休眠重建`Pod`再唤醒，客户端校验的容器主机指纹依然保持一致，避免误报`REMOTE HOST IDENTIFICATION HAS CHANGED`；若切换至**单端口`SSH`网关模式**，客户端直接校验的是网关自身指纹，因此还需通过`Kubernetes Secret`让网关多副本共享同一份持久化网关`HostKey`（容器侧持久化`HostKey`则用于网关开启上游严格指纹校验时防误报）。
2. **防止`OpenSSH`登录会话清空`Kubelet`动态注入变量**：[`OpenSSH`](https://www.openssh.org/)在拉起用户登录`Shell`时会默认重置并丢弃`PID 1`父进程的环境变量！容器入口脚本必须在启动用户态`sshd`前，将`Kubelet`与设备插件动态注入的`CUDA_VISIBLE_DEVICES`、`NVIDIA_VISIBLE_DEVICES`、`LD_LIBRARY_PATH`、`NCCL_*`及代理配置导出写入`~/.platform_env.sh`并由`~/.bashrc`自动加载，否则用户通过`Remote-SSH`连入后执行`torch.cuda.is_available()`会异常返回`False`。
3. **开发容器预装`platform-cli`与受限短期身份注入**：为保障“工作台编码调试 → 分布式作业提单与日志排查”的黑屏连续体验，基础开发镜像预装与控制面契约版本对齐的`platform-cli`，并在容器启动时由控制面挂载绑定当前创建人与所属工作空间的短期受限上下文凭证（严禁向开发容器挂载高权集群`Kubeconfig`），开发者连入`Web`终端或`Remote-SSH`后无需二次登录即可直接执行干跑预检与提单。
:::

## 三态无损休眠与四维复合判闲

![三态无损休眠生命周期与四维复合交集判闲机制：展示无卡编辑、带卡调试与零算力休眠三态可逆流转，剖析单一指标双向误判陷阱，并经四维遥测AND闸门与续期缓冲实现防误杀与防漏判回收](https://johng.cn/assets/images/image-6-d3cff927e500c7a8766e1143f2114703.webp)

为彻底根治“下班忘关机僵尸占卡”且绝不丢失开发者的工作进度与现场依赖，个人开发机生命周期设计为**无卡编辑态（`RunningCPUOnly`，新建默认态）**、**带卡调试态（`RunningGPU`）**与**零算力休眠态（`Hibernated`，销毁计算`Pod`并立即删除临时`NodePort Service`释放全部算力配额与端口，完整保留`XSKY MeshFS`个人目录与结合[容器在线差量固化](https://johng.cn/ai/thousand-gpu-cluster/unified-asset-registry-csi-multipart-upload-and-image-commit)保存的环境镜像引用）**三态可逆切换：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 44, "rankSpacing": 56, "padding": 16}}}%%
flowchart LR
    S0(["<b>新建实例默认态</b><br/>0-GPU 秒级拉起"]) ==> CPU["<b>RunningCPUOnly</b><br/>零加速卡消耗<br/>写代码 · 改配置 · 查日志"]
    CPU ==>|"按需切入调试队列<br/>动态挂载 GPU"| GPU["<b>RunningGPU</b><br/>带卡单步调试<br/>与小样本前向验证"]
    GPU ==>|"四维判闲超阈值<br/>释放显卡与临时端口"| HIB["<b>Hibernated</b><br/>零算力与端口占用<br/>持久化网盘与固化镜像"]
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
| :---: | :--- | :--- |
| **`GPU`核心计算静默** | 经[`VictoriaMetrics`](https://github.com/VictoriaMetrics/VictoriaMetrics)查询[`DCGM Exporter`](https://github.com/NVIDIA/dcgm-exporter) `v4.x`采集的`SM`活跃度`< 2%` | 保护正在运行小样本训练步或断点前向推理的带卡调试实例 |
| **显存读写带宽静默** | 连续观察窗口内`DCGM`显存控制器读写带宽接近`0%` | 精准识别仅在`Python`交互终端执行`import torch`占死显存却无实际核函数执行的空挂会话 |
| **容器`CPU`负载低谷** | 容器`cgroup v2 cpu.stat`窗口平均占用`< 0.3 Core` | **保护正在利用`CPU`编译[`FlashAttention`](https://github.com/Dao-AILab/flash-attention)扩展、预处理小样本数据或跑单测的开发者** |
| **真实人类交互静默** | `Jupyter`单元格执行事件；`NodePort`模式采集容器`/dev/pts/*`与`tmux`客户端活动，`SSH`网关模式直接采样交互式`PTY`输入帧 | **彻底滤除`VSCode Server`后台自动轮询心跳包，只采信真实键盘键入与单元格执行动作** |

## 临时NodePort编排与SSH网关参考代码

下面分别给出大仓`apps/backend/internal/service/devbox`模块中两种`Remote-SSH`接入模式的核心`Go 1.24+`参考代码。

### 按需临时NodePort分配与休眠即时释放

针对当前节点网络互通场景选用的临时`NodePort`方案，控制面在开发机进入运行态时幂等创建临时`Service`并回显节点直连端口，在停止、销毁或触发四维判闲进入`Hibernated`休眠态时立即删除该`Service`归还端口池：

```go
// apps/backend/internal/service/devbox/nodeport_ref.go —— 按需临时 SSH NodePort 分配与休眠即时回收参考示例
package devbox

import (
	"context"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes"
)

func ephemeralSSHServiceName(instance string) string {
	return fmt.Sprintf("devbox-%s-ssh", instance)
}

// EnsureEphemeralSSHNodePort 在开发机新建或从休眠唤醒时按需分配临时 NodePort，映射容器用户态 sshd (:2222)
func EnsureEphemeralSSHNodePort(
	ctx context.Context, cli kubernetes.Interface, namespace, workspace, instance string,
) (int32, error) {
	svcName := ephemeralSSHServiceName(instance)
	svc := &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{
			Name:      svcName,
			Namespace: namespace,
			Labels: map[string]string{
				"app.kubernetes.io/managed-by": "devbox",
				"platform.ai/workspace":        workspace,
				"platform.ai/instance":         instance,
				"platform.ai/port-lifecycle":   "ephemeral",
			},
		},
		Spec: corev1.ServiceSpec{
			Type:                  corev1.ServiceTypeNodePort,
			ExternalTrafficPolicy: corev1.ServiceExternalTrafficPolicyCluster, // 推荐控制台回显 Pod 所在 HostIP 避免跨节点跳转，同时保留集群任意入口节点可达
			Selector: map[string]string{
				"platform.ai/workspace": workspace,
				"platform.ai/instance":  instance,
			},
			Ports: []corev1.ServicePort{
				{
					Name:       "ssh",
					Protocol:   corev1.ProtocolTCP,
					Port:       2222,
					TargetPort: intstr.FromInt32(2222), // 仅声明容器端口，由 K8s 从端口池动态分配临时 NodePort
				},
			},
		},
	}

	created, err := cli.CoreV1().Services(namespace).Create(ctx, svc, metav1.CreateOptions{})
	if err != nil {
		if !apierrors.IsAlreadyExists(err) {
			return 0, fmt.Errorf("create ephemeral ssh nodeport service: %w", err)
		}
		created, err = cli.CoreV1().Services(namespace).Get(ctx, svcName, metav1.GetOptions{})
		if err != nil {
			return 0, fmt.Errorf("get existing ssh nodeport service: %w", err)
		}
	}
	if len(created.Spec.Ports) == 0 || created.Spec.Ports[0].NodePort == 0 {
		return 0, fmt.Errorf("ephemeral service %s has no allocated nodePort", svcName)
	}
	return created.Spec.Ports[0].NodePort, nil
}

// ReleaseEphemeralSSHNodePort 在开发机停止、销毁或触发四维判闲休眠时立即删除临时 Service，将端口归还集群端口池
func ReleaseEphemeralSSHNodePort(
	ctx context.Context, cli kubernetes.Interface, namespace, instance string,
) error {
	err := cli.CoreV1().Services(namespace).Delete(ctx, ephemeralSSHServiceName(instance), metav1.DeleteOptions{})
	if err != nil && !apierrors.IsNotFound(err) {
		return fmt.Errorf("release ephemeral ssh nodeport service: %w", err)
	}
	return nil
}
```

### 网络隔离场景下的单端口SSH复用网关

针对办公网与计算节点网络隔离、需要独立部署单端口`SSH`网关的场景，下面给出大仓`apps/backend/internal/service/devbox/sshgw`子模块中，基于[`golang.org/x/crypto/ssh`](https://pkg.go.dev/golang.org/x/crypto/ssh)实现单一`:2222`端口多租创建人公钥路由、`session / direct-tcpip`多通道透明桥接以及免疫后台轮询噪声的交互`PTY`活跃时刻节流上报核心参考代码：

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
3. **按网络边界务实选型接入层并独立于控制面部署**：七层通过「单条静态泛域名`NGINX Ingress` + 独立部署内存代理」提供零重载不断流、`Origin`隔离与调试端口即开即看；四层`Remote-SSH`则按办公网与计算节点是否互通提供双模方案——当前节点互通场景选用**按需临时`NodePort`直连**（最短内核路径、零代理瓶颈、休眠即删`Service`释放端口），网段严格隔离场景则可平滑切换为**纯四层`LB` + 独立单端口`SSH`复用网关**。
4. **四维交集判闲与三态无损休眠消灭僵尸占卡**：联合`SM`利用率、显存带宽、容器`CPU`水位与真实人工终端/`Jupyter`交互信号过滤后台心跳伪活跃，在自动回收闲置显卡与临时端口的同时完整保留共享网盘与固化镜像工作现场。

当代码与小样本配置在开发工作台验证就绪后，下一步便是将其正式投向多机八卡`RDMA`算力池——下一篇我们将深入拆解**同步预训练与微调模块**，纵向贯通提交前`5D`显存拓扑预检、五道安全通信基线注入与原生`VolcanoJob`多机训练实战。

## 参考资料

- [JupyterHub Documentation: Single-User Server Environment Contract](https://jupyterhub.readthedocs.io/en/stable/reference/spawners.html)
- [Zero to JupyterHub with Kubernetes (Z2JH) & KubeSpawner](https://github.com/jupyterhub/zero-to-jupyterhub-k8s)
- [Kubeflow Notebooks: Cloud-Native Interactive Workbench Component](https://www.kubeflow.org/docs/components/notebooks/)
- [Coder & code-server Official Guide: Running VS Code Behind Reverse Proxies](https://coder.com/docs/code-server/guide)
- [Kubernetes Official Documentation: Service Type NodePort](https://kubernetes.io/docs/concepts/services-networking/service/#type-nodeport)
- [Cilium: eBPF-based Networking, Observability, and Security](https://github.com/cilium/cilium)
- [MetalLB: Bare-Metal Load-Balancer for Kubernetes](https://github.com/metallb/metallb)
- [NGINX Documentation: ngx_stream_core_module (TCP/UDP Proxying)](https://nginx.org/en/docs/stream/ngx_stream_core_module.html)
- [tmux: Terminal Multiplexer for Persistent Remote Sessions](https://github.com/tmux/tmux)
- [NVIDIA DCGM Exporter: GPU Utilization & Memory Bandwidth Telemetry](https://github.com/NVIDIA/dcgm-exporter)
- [Go Extended Cryptography Package: golang.org/x/crypto/ssh Server & Channel Multiplexing](https://pkg.go.dev/golang.org/x/crypto/ssh)
- [RFC 4252 & RFC 4254: The Secure Shell (SSH) Authentication and Connection Protocols](https://datatracker.ietf.org/doc/html/rfc4254)
