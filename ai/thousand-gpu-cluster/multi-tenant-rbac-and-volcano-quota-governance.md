---
title: "39 | 训推平台多租户与配额治理：分层RBAC、安全边界与Volcano队列同步"
url: "https://johng.cn/ai/thousand-gpu-cluster/multi-tenant-rbac-and-volcano-quota-governance"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/multi-tenant-rbac-and-volcano-quota-governance.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 五、平台建设：训推一体平台架构设计与工程实现 / 5.1 平台全局架构与多租治理中枢建设"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-12-06"
updated: "2026-12-10"
description: "多团队共用千卡集群时，粗放授权易引发共享网盘越权与线上误变更，而仅靠数据库加减或误设ResourceQuota又会导致账实失准与排队死锁。设计分层RBAC角色与四道安全边界，落地事务发件箱驱动的Volcano队列配额双向同步。"
keywords: ["千卡集群实战", "多租户架构设计", "RBAC权限模型", "虚拟团队空间", "创建人属主保护", "OpenLDAP与OIDC", "POSIX数字身份", "共享网盘权限隔离", "多通道凭证脱敏", "Volcano队列治理", "配额双向同步", "ResourceQuota冲突", "超额入队防阻塞", "三水位容量守恒", "事务发件箱Outbox", "Server-Side Apply"]
---

# 39 | 训推平台多租户与配额治理：分层RBAC、安全边界与Volcano队列同步

## 多租户协同痛点与组织空间治理模型

![多租户协同痛点与组织空间投影架构：剖析跨岗位越界、共享网盘内核越权与静态配额死锁三大千卡共池痛点，展示一级虚拟团队与二级工作空间收敛模型，以及向调度配额、数字身份鉴权与有盘无盘运行时沙箱三轨确定性投影机制](https://johng.cn/assets/images/image-2-84f9f7eddf65c88857e9ad58e1df5013.webp)

在前面的文章中，平台已经确立了统一大仓（`Monorepo`）模块化控制面骨架与高可用选主底座（面向多座有盘训练集群与无盘推理集群的底层纳管与硬件资源池编排将在后续文章中深入展开）。当千卡级智算平台正式面向公司内十余个研发部门、数百名算法工程师、推理运维与下游业务团队开放共池运营时，横向多租治理中枢必须攻克三道最易引发生产事故的协同难题：

1. **跨岗位职责边界模糊与自定义`ACL`泥潭**：训推一体平台横跨离线实验、线上核心推理灰度发布、`AI`网关外部调用与`FinOps`财务对账。若粗放共享工作空间写权限，实验脚本极易误停生产推理端点；反之，若为每张业务表堆砌繁琐的对象级自定义访问控制列表（`ACL`），权限策略维护与越权审计将迅速失控。
2. **多租共享并行文件存储（`MeshFS`）的内核越权风险**：分布式训练与云端开发容器均需挂载机房级高速共享网盘；一旦容器默认以`root（UID 0）`运行或不同集群推导的用户数字`UID`不一致，单名用户的调试容器即可跨目录读取甚至误删其他团队的私有语料与核心权重。
3. **静态数据库配额失步与原生`ResourceQuota`排队死锁**：若仅靠业务表做“提单减额度、结束加额度”的静态算术，面对底层`Volcano`跨队列闲置借还回收（`Reclaim`）或弹性扩缩容时必然出现账实脱节；而若机械地将算力上限同步写入原生`Kubernetes ResourceQuota`，又会在`APIServer`准入期直接拦截超额排队的批作业`Pod`。

为此，大仓`iam`、`team`与`queue`模块摒弃繁杂的对象级自定义策略，建立**“一级部门/虚拟团队（`Team`）→ 二级项目工作空间（`Workspace`）→ 分层内置角色 + 创建人属主守卫”**的收敛治理模型，并将其确定性地向下投影至底层多集群基础设施：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 520, "nodeSpacing": 24, "rankSpacing": 52, "padding": 16, "subGraphTitleMargin": {"top": 10, "bottom": 16}}}}%%
flowchart TB
    subgraph BizModel ["<span style='white-space:nowrap'><b>平台控制面：两级多租组织与分层角色治理模型</b></span>"]
        direction LR
        Org["<b>一级部门 / 虚拟团队 (Team)</b><br/>核定年度算力与 Token 总预算池<br/>绑定可见集群与父级队列边界"]
        WS["<b>二级项目工作空间 (Workspace)</b><br/>最小资源授权与成本核算单元<br/>关联 1:N 正交队列与网关应用空间"]
        Role["<b>两级角色矩阵 + 属主守卫</b><br/>全局域：平台管理 · SRE · 审计只读<br/>空间域：负责 · 算法 · 推理发布 · 应用消费"]
        Org --> WS --> Role
    end

    subgraph SchedIso ["<span style='white-space:nowrap'><b>数据面投影一 · 命名空间护栏与正交队列</b></span>"]
        direction LR
        VQ["<b>受控 Namespace + 集群级 Volcano Queue</b><br/>Workspace 映射独立 Namespace（仅设对象数防爆基线）<br/>算力配额单引擎交由 Volcano 层级/正交队列承接"]
    end

    subgraph SecIso ["<span style='white-space:nowrap'><b>数据面投影二 · 数字身份与多通道鉴权</b></span>"]
        direction LR
        Auth["<b>OpenLDAP/OIDC 映射与分域凭证守卫</b><br/>确定性推导非 root 数字 UID/GID 注入容器<br/>Web/CLI 会话摘要 · Webhook 常量比对 · 网关虚拟 Key"]
    end

    subgraph PodIso ["<span style='white-space:nowrap'><b>数据面投影三 · 训推差异化运行时沙箱</b></span>"]
        direction LR
        TrainFS["<b>训练与开发容器（有盘内核级隔离）</b><br/>挂载 MeshFS 共享网盘 · 强制 RunAsNonRoot<br/>个人目录 0700 私密 + 团队组 GID 受控只读共享"]
        InferSL["<b>在线推理容器（无盘无状态沙箱）</b><br/>严禁挂载共享网盘 · 关闭 ServiceAccount 令牌挂载<br/>经流式 AI 网关按虚拟 API Key 独立鉴权限流"]
        TrainFS ~~~ InferSL
    end

    BizModel ==>|"<span style='white-space:nowrap'>Outbox + SSA 幂等同步</span>"| SchedIso
    BizModel ==>|"<span style='white-space:nowrap'>注入 SecurityContext 与网关策略</span>"| SecIso
    SchedIso ==>|"<span style='white-space:nowrap'>调度期弹性借还与准入约束</span>"| PodIso
    SecIso ==>|"<span style='white-space:nowrap'>内核文件权限与最小访问边界</span>"| PodIso

    classDef biz fill:#FFFFFF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef sched fill:#FFFFFF,stroke:#475569,stroke-width:1.5px,color:#0F172A;
    classDef auth fill:#FFFFFF,stroke:#0D9488,stroke-width:1.5px,color:#0F172A;
    classDef train fill:#FFFFFF,stroke:#D97706,stroke-width:1.5px,color:#0F172A;
    classDef infer fill:#FFFFFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;

    class Org,WS,Role biz;
    class VQ sched;
    class Auth auth;
    class TrainFS train;
    class InferSL infer;

    style BizModel fill:#EFF6FF,stroke:#93C5FD,stroke-width:1.5px,color:#1E3A8A;
    style SchedIso fill:#F8FAFC,stroke:#94A3B8,stroke-width:1.5px,color:#1E293B;
    style SecIso fill:#F0FDFA,stroke:#5EEAD4,stroke-width:1.5px,color:#115E59;
    style PodIso fill:#FAF5FF,stroke:#C4B5FD,stroke-width:1.5px,color:#5B21B6;
```

## 分层RBAC角色矩阵与基础设施安全边界

![分层RBAC角色矩阵与四道纵深安全防线：区分平台全局治理域与按模块可裁剪的工作空间域并结合创建人属主守卫，贯通非root数字POSIX身份与有盘无盘存储隔离、多通道分域鉴权脱敏、命名空间baseline准入与禁用ServiceAccount令牌封堵旁路Pod，以及专用隔离命名空间Node Shell全流审计](https://johng.cn/assets/images/image-966094c353e479db2bf19285efc2f483.webp)

在权限模型设计上，平台将内置角色收敛为**平台全局治理域（跨租户）**与**团队工作空间域（租户内）**两个清晰层级，并与大仓模块化启停开关动态联动（例如纯训练集群环境关闭在线推理与`AI`网关模块时，前端授权界面自动隐藏“推理发布”与“应用开发者”角色项）。

### 两级可裁剪内置角色矩阵与属主守卫

| 授权层级 | 内置角色名称 | 核心操作权限范围 | 职责分离与最小权限红线 |
| :---: | :---: | :--- | :--- |
| **全局治理域** | **平台管理员** | 全局系统参数、一级虚拟团队建档、顶层算力与`Token`预算划拨、全局角色绑定与公共基础资产维护 | 聚焦组织与治理规则配置，与日常算力排障及团队内部研发操作解耦 |
| **全局治理域** | **算力`SRE`工程师** | 多集群接入维护、节点污点与隔离排水、集群队列划分、硬件故障自愈处置及受控宿主机排障 | 仅在专用隔离命名空间获授短期`Node Shell`权限，禁止越权篡改租户业务资产 |
| **全局治理域** | <span style={{whiteSpace: 'nowrap'}}><strong>审计 / <code>FinOps</code>只读员</strong></span> | 全局敏感操作差异（`Diff`）审计回溯、跨部门多池卡时与`Token`成本账单核验、低效算力周报查阅 | **严格零写权限**，贯彻企业合规“权限配置、系统运维与财务审计三权分立”准则 |
| **工作空间域** | **团队负责人** | 管理本团队下属工作空间成员、分配子空间队列配额与网关`Token`限额、审批生产模型与推理上线 | 管理半径严格封闭在所属团队内，避免日常成员增删与额度微调全部堆积至全局管理员 |
| **工作空间域** | **算法与数据工程师** | 在获授队列内编排语料提纯配方、使用`DevBox`交互开发、提交分布式训练与评测流水线、注册实验模型 | 同空间共享查阅训练配置/日志/`Loss`曲线；**停止/删除/重跑及进入容器终端限创建人本人，个人开发机绝对私密** |
| **工作空间域** | <span style={{whiteSpace: 'nowrap'}}><strong>推理发布 / <code>MLOps</code></strong></span> | 部署生产无状态在线推理端点、配置`PD`分离配比与潮汐弹性护栏、执行多版本金丝雀灰度切流与回滚 | **与离线实验态严格隔离**，严禁挂载或读取训练共享网盘个人目录与原始敏感语料，守住生产`SLA` |
| <span style={{whiteSpace: 'nowrap'}}><strong>工作空间域</strong></span> | **业务应用开发者** | 在`AI`网关消费台自助申请/轮换绑定应用的虚拟`API Key`、查阅获授模型白名单及`TPM`实时调用监控 | **零算力队列与容器操作权**，完全屏蔽底层集群概念，仅按虚拟密钥配额安全消费推理`API` |

落地上述角色体系时，最受一线算法团队欢迎的关键细节是**“同空间只读透明协作 + 创建人属主写保护（`Owner Guard`）”**：同一项目工作空间内的算法工程师无需任何额外授权即可互相查看队友训练任务的启动参数、节点拓扑分布与实验指标以便联合排障，但任何带有破坏性或隐私侵入的操作（终止作业、删除`Checkpoint`引用、打开训练`Pod WebShell`）均在中间件层强校验`resource.creator_uid == current_user.uid`（团队负责人仅保留紧急终止失控任务权，亦不可进入他人个人`DevBox`终端）。

### 纵深基础设施安全隔离四道防线

仅有控制面`HTTP`接口层的`RBAC`拦截远远不够——一旦容器在底层`Kubernetes`集群拉起，恶意或误写脚本仍可能通过文件系统、集群内网或宿主机接口横向越权。因此，平台向下贯通四道基础设施纵深防线：

1. **统一非`root`数字`POSIX UID/GID`推导与有盘/无盘存储隔离**：控制面对接企业`OpenLDAP 2.6 + OIDC`目录时，直接读取目录固化的全局唯一`uidNumber`与团队`gidNumber`（严禁使用易冲突的本地自增主键充当`UID`），并在所有训练与开发容器的`PodSecurityContext`中强制注入`runAsNonRoot: true`、`runAsUser: <uid>`、`fsGroup: <team_gid>`以及`allowPrivilegeEscalation: false`。如此一来，`XSKY MeshFS`高速共享网盘上的个人工作区（`/data/hpc/home/<user>`，权限`0700`）与团队共享目录天然受`Linux VFS`内核级强制隔离；而在线推理容器则作为`100%`不挂载任何共享网盘的无状态沙箱运行。
2. **多通道分域认证与敏感凭据摘要脱敏**：
   - **人机交互通道**：`Web`控制台采用`HttpOnly + Secure + SameSite=Lax`会话`Cookie`，`platform-cli`将访问令牌以`0600`权限落盘本地，而服务端`MySQL`仅存储令牌的`SHA-256`单向摘要，即便备份库泄露亦无法反推明文凭证；
   - **机器回调与外部消费通道**：告警`Webhook`与机器只读`/openapi`使用独立密钥并通过`crypto/subtle.ConstantTimeCompare`执行常量时间比对（未配置密钥时默认`fail-closed`拒绝一切请求）；面向业务调用方的`AI`网关独立签发`sk-plat-*`虚拟`API Key`，与平台控制面会话完全物理隔离；
   - **底层凭据收口**：数据面集群`Kubeconfig`、`S3 AK/SK`与`Harbor`机器人账号全部加密托管于服务端，审计日志在记录配置变更前后差异（`JSON Diff`）时自动将敏感字段脱敏替换为`***REDACTED***`。
3. **受控命名空间基线准入与旁路`Pod`封堵**：工作空间对应的业务`Namespace`在初始化时统一打上`pod-security.kubernetes.io/enforce: baseline`原生准入标签，从`APIServer`入口硬性拦截`privileged`特权容器、`hostNetwork`、`hostPID`及高危`Capabilities`；同时所有业务负载`Pod`默认注入`automountServiceAccountToken: false`，彻底封堵用户在容器内运行`kubectl`私建旁路`Pod`逃逸配额账本的路径。
4. **特权排障终端（`Node Shell`）物理隔离与全流审计**：算力`SRE`排查底层`RDMA`网卡或`Xid`驱动故障所需的宿主机诊断终端，严禁在任何租户业务命名空间内创建，而是由控制面在受控的`platform-ops-debug`隔离命名空间按需拉起带有`TTL`自动销毁时限的临时`nsenter`排障`Pod`，并将终端双向输入输出字节流实时录制归档至不可篡改审计桶。

## 配额账本与Volcano队列单引擎治理设计

![配额账本与Volcano队列单引擎治理：拆解剥离动态算力ResourceQuota的三大机理冲突，展示三水位数学守恒与三层收敛配额体系，以及Outbox发件箱加Server-Side Apply正向幂等调谐与Informer反向水位回写自愈闭环](https://johng.cn/assets/images/image-1-d4583be3cab36ef321c5f6193184a741.webp)

在完成组织与安全隔离后，多租治理的核心焦点落在了**算力配额管控模块（`queue`模块）**上——这也是企业自研训推平台最容易踩进“账目漂移”或“排队死锁”深坑的重灾区。

### 为什么剥离动态算力ResourceQuota而采用单引擎同步

在用户不直接持有集群`kubectl`写权限的企业收口管控平台中，**动态算力配额（`GPU / CPU / 内存`）必须直接由「关系库配额账本 + `Volcano Queue`」单引擎闭环承载，切忌将动态算力上限同步叠加写入原生`Kubernetes ResourceQuota`**。原因在于两者所处的生命周期阶段与对象作用域存在三项不可调和的冲突：

1. **准入期同步拦截直接扼杀`Volcano`超额提交排队能力**：`Volcano Queue`工作在**调度期（`Scheduling`）**，仅对实际绑定节点的在跑（`Allocated`）资源计费，天然允许团队提交超出当前空闲额度的批作业进入队列有序等待；而原生`ResourceQuota`是`kube-apiserver`**准入控制期（`Admission`）**的同步硬闸门，会把尚未调度的`Pending`状态`Pod`一并计入已用配额。不同于`Kueue`在入队前将作业挂起（`suspend: true`）暂不创建`Pod`，`VolcanoJob`、`Kubeflow TrainJob`与`KubeRay RayJob`提单后会立即在`APIServer`创建`Pending Pod`等待`vc-scheduler`成组调度——一旦`ResourceQuota`把`requests.nvidia.com/gpu`锁死为队列上限`capability`，团队白天跑满额度后再提交夜间自动接续的排队训练任务时，新建`Pod`会在准入期直接被`403 Forbidden (exceeded quota)`拒绝创建，导致`PodGroup`永远凑不齐最小成组副本数（`minMember`）而彻底卡死。
2. **`Namespace`与`Volcano Queue`属于多对多正交关系而非`1:1`绑定**：`ResourceQuota`是`Namespace`级对象，而`Volcano Queue`是集群级（`Cluster`）对象。真实企业运营中，同一个二级项目空间（对应单个`Namespace`）往往同时获授多条异构算力池正交队列（例如同时绑定`h800-rdma-train`整机队列、`l40s-debug`调试切分队列与`cpu-dataops`通用队列），强行把某条队列的限额覆盖进`Namespace ResourceQuota`必然引发配额维度错乱。
3. **跨队列借用回收与滚动升级期间易触发`Terminating`瞬态误杀**：当发生跨队列算力借用抢占回收（`Reclaim`）或混部推理服务滚动发布（`maxSurge`）时，正在执行优雅退出钩子的`Terminating`旧`Pod`仍占用`ResourceQuota`统计口径，紧贴上限的准入闸门极易误杀新调度的替换实例。

### 三水位守恒不变量与三层收敛配额模型

剥离动态算力`ResourceQuota`后，大仓`queue`模块在`MySQL 8.4 LTS`单库行锁事务内强制维护严格的容量数学不变量：
- **单队列三水位单调性约束**：任意队列必须满足`0 <= guarantee（保底独占水位）<= deserved（公允应得水位）<= capability（最大弹性借用上限）`；当`guarantee == capability`时代表刚性封顶不向外借入，当`capability > deserved`时允许在相邻团队队列空闲时自动跨队列借卡提效。
- **父子队列容量守恒与系统预留水位**：在同一层级树或物理资源池下，所有子队列的`guarantee`总和严禁超过父队列`guarantee`，所有子队列的`deserved`总和严禁超过父队列`deserved`（核算底层节点池可分配`CPU`与内存总额度时，自动扣除`10%`作为宿主机`kubeReserved / systemReserved`及系统守护进程安全余量）。

整套多租算力配额治理收敛为职责分明的三层架构：

| 配额治理层级 | 核心承载对象与职责边界 | 关键工程校验与防旁路闭环规则 |
| :---: | :--- | :--- |
| **控制面配置真值账本** | `MySQL`配额表 + `Outbox`事务发件箱 | 使用`SELECT ... FOR UPDATE`锁定父队列行校验三水位单调性与父子守恒；同时维护队列级业务准入开关（如是否允许个人开发机入队） |
| **数据面动态算力引擎** | 集群级`Volcano Queue`（层级或资源池正交划分） | 训练作业、开发工作台与混部集群推理服务统一由控制面强制注入`schedulerName: volcano`与队列归属注解（独立纯无状态推理专群则由控制面按库表配额硬约束`maxReplicas`上限） |
| <span style={{whiteSpace: 'nowrap'}}><strong>命名空间静态防爆护栏</strong></span> | 收口`RBAC` + 一次性纯对象数`ResourceQuota` | 仅在工作空间`Namespace`首次创建时静态限制`count/pods`、`count/secrets`、`persistentvolumeclaims`等API对象总数防止异常脚本打爆`etcd`，**绝不声明任何`GPU/CPU/Memory`算力限额** |

## 事务发件箱与Server-Side Apply双向同步

由于控制面关系型数据库事务与远端多集群`Kubernetes APIServer`调用无法纳入同一个分布式`2PC`事务，管理员修改配额时采用**事务发件箱（`Transactional Outbox`）正向`Server-Side Apply`幂等调谐 + 裁剪版`Informer`反向水位回写自愈**的三阶段闭环：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif", "primaryColor": "#EFF6FF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "actorBkg": "#EFF6FF", "actorBorder": "#2563EB", "actorTextColor": "#0F172A", "actorLineColor": "#94A3B8", "signalColor": "#334155", "signalTextColor": "#0F172A", "labelBoxBkgColor": "#E2E8F0", "labelBoxBorderColor": "#64748B", "labelTextColor": "#0F172A", "loopTextColor": "#0F172A", "noteBkgColor": "#FFFBEB", "noteBorderColor": "#F59E0B", "noteTextColor": "#0F172A"}, "sequence": {"mirrorActors": false, "actorMargin": 26, "width": 134, "height": 54, "messageMargin": 36, "boxMargin": 16, "noteMargin": 14, "wrap": false}}}%%
sequenceDiagram
    autonumber
    participant Admin as 平台管理员 / 团队负责人
    participant Mod as 大仓 queue<br/>配额服务模块
    participant DB as MySQL 8.4 LTS<br/>配额表 + Outbox
    participant Sync as master_only<br/>主副本调谐协程
    participant K8s as 目标数据面<br/>K8s APIServer

    rect rgb(239, 246, 255)
        Note over Admin,DB: 阶段一：控制面单库行锁校验（保障父子守恒与事件不丢）
        Admin->>Mod: 提交目标队列三水位变更请求<br/>(guarantee / deserved / capability)
        Mod->>DB: FOR UPDATE 锁父队列校验单调性与总和守恒<br/>更新配额表并同事务插入 Outbox 事件
        Mod-->>Admin: 毫秒级返回提交成功（状态：Syncing）
    end

    loop 阶段二：正向 Server-Side Apply 幂等调谐
        Sync->>DB: 拉取待投递 Outbox 队列变更记录
        Sync->>K8s: Server-Side Apply 幂等合并<br/>Volcano Queue 三水位与资源池配额注解
        K8s-->>Sync: 对账成功并返回最新 Queue 对象
        Sync->>DB: 标记 Outbox 已投递，状态跃迁为 Synced
    end

    loop 阶段三：反向实时水位采集与漂移自愈
        K8s-->>Sync: Slim Informer 实时推送<br/>Queue.status.allocated 已分配算力水位
        Sync->>DB: 差值刷新实时已用卡数与借入/借出明细<br/>若检测到底层 Queue 被误删篡改则自动按账本重刷自愈
    end
```

下面给出大仓`apps/backend/internal/service/queue`模块中，涵盖**三水位守恒前置校验**、**工作空间命名空间一次性纯对象防爆初始化**以及**`Volcano Queue`双向`Server-Side Apply`同步**的**关键功能代码参考示例**：

```go
// apps/backend/internal/service/queue/quota_sync_ref.go —— 三水位守恒校验与基于 Server-Side Apply 的 Volcano 队列双向同步参考示例
package queue

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/utils/ptr"
)

const ssaFieldManager = "ai-platform-queue-module"

var (
	nsGVR    = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "namespaces"}
	rqGVR    = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "resourcequotas"}
	queueGVR = schema.GroupVersionResource{Group: "scheduling.volcano.sh", Version: "v1beta1", Resource: "queues"}
)

type QueueQuotaSyncInput struct {
	ParentQueue   string
	QueueName     string
	GPUGuarantee  int64
	GPUDeserved   int64
	GPUCapability int64
	CPUCapability string
	MemCapability string
	PoolQuotaJSON string // 抽象算力池限额注解，如 `{"gpu-pool-rdma": 64, "gpu-pool-general": 16}`
}

// ValidateThreeWatermarks 在单库事务持父队列 FOR UPDATE 行锁期间调用，强校验单调性与父子容量守恒
func ValidateThreeWatermarks(
	in QueueQuotaSyncInput, parentGuarantee, parentDeserved, siblingGuaranteeSum, siblingDeservedSum int64,
) error {
	if in.GPUGuarantee < 0 || in.GPUGuarantee > in.GPUDeserved || in.GPUDeserved > in.GPUCapability {
		return fmt.Errorf("invalid watermarks for %s: require 0 <= guarantee(%d) <= deserved(%d) <= capability(%d)",
			in.QueueName, in.GPUGuarantee, in.GPUDeserved, in.GPUCapability)
	}
	if siblingGuaranteeSum+in.GPUGuarantee > parentGuarantee {
		return fmt.Errorf("children guarantee sum(%d) exceeds parent guarantee(%d)",
			siblingGuaranteeSum+in.GPUGuarantee, parentGuarantee)
	}
	if siblingDeservedSum+in.GPUDeserved > parentDeserved {
		return fmt.Errorf("children deserved sum(%d) exceeds parent deserved(%d)",
			siblingDeservedSum+in.GPUDeserved, parentDeserved)
	}
	return nil
}

// InitWorkspaceNamespace 仅在二级工作空间创建或巡检时调用：注入 baseline 安全准入并配置纯 API 对象数量护栏
func InitWorkspaceNamespace(ctx context.Context, dyn dynamic.Interface, workspaceNS string) error {
	ssaOpts := metav1.PatchOptions{FieldManager: ssaFieldManager, Force: ptr.To(true)}

	nsPayload := map[string]any{
		"apiVersion": "v1",
		"kind":       "Namespace",
		"metadata": map[string]any{
			"name": workspaceNS,
			"labels": map[string]any{
				"platform.ai/managed-by":             "true",
				"pod-security.kubernetes.io/enforce": "baseline",
			},
		},
	}
	if _, err := applyResource(ctx, dyn.Resource(nsGVR), "", workspaceNS, nsPayload, ssaOpts); err != nil {
		return fmt.Errorf("apply namespace %s: %w", workspaceNS, err)
	}

	// 仅静态限制对象总数保护集群 etcd；严禁声明 GPU/CPU/Memory 算力配额以免阻断 Volcano 超额排队 Pod 创建
	rqPayload := map[string]any{
		"apiVersion": "v1",
		"kind":       "ResourceQuota",
		"metadata":   map[string]any{"name": "platform-object-guard", "namespace": workspaceNS},
		"spec": map[string]any{
			"hard": map[string]any{
				"count/pods":             "5000",
				"count/secrets":          "500",
				"count/configmaps":       "500",
				"persistentvolumeclaims": "200",
			},
		},
	}
	if _, err := applyResource(ctx, dyn.Resource(rqGVR), workspaceNS, "platform-object-guard", rqPayload, ssaOpts); err != nil {
		return fmt.Errorf("apply static object guard in %s: %w", workspaceNS, err)
	}
	return nil
}

// SyncQueueQuotaToCluster 幂等收敛集群级 Volcano Queue 三水位配额（支持单空间绑定多条正交队列），并返回实时已分配卡数
func SyncQueueQuotaToCluster(ctx context.Context, dyn dynamic.Interface, in QueueQuotaSyncInput) (int64, error) {
	ssaOpts := metav1.PatchOptions{FieldManager: ssaFieldManager, Force: ptr.To(true)}

	qPayload := map[string]any{
		"apiVersion": "scheduling.volcano.sh/v1beta1",
		"kind":       "Queue",
		"metadata": map[string]any{
			"name":        in.QueueName,
			"annotations": map[string]any{"volcano.sh/pool.quota": in.PoolQuotaJSON},
		},
		"spec": map[string]any{
			"parent":      in.ParentQueue,
			"reclaimable": true,
			"guarantee": map[string]any{
				"resource": map[string]any{"nvidia.com/gpu": strconv.FormatInt(in.GPUGuarantee, 10)},
			},
			"deserved": map[string]any{"nvidia.com/gpu": strconv.FormatInt(in.GPUDeserved, 10)},
			"capability": map[string]any{
				"nvidia.com/gpu": strconv.FormatInt(in.GPUCapability, 10),
				"cpu":            in.CPUCapability,
				"memory":         in.MemCapability,
			},
		},
	}
	queueObj, err := applyResource(ctx, dyn.Resource(queueGVR), "", in.QueueName, qPayload, ssaOpts)
	if err != nil {
		return 0, fmt.Errorf("apply volcano queue %s: %w", in.QueueName, err)
	}

	// 提取底层 Queue.status.allocated 实时已分配卡数供控制面回写对账
	allocStr, found, _ := unstructured.NestedString(queueObj.Object, "status", "allocated", "nvidia.com/gpu")
	if !found || allocStr == "" {
		return 0, nil
	}
	allocatedGPU, _ := strconv.ParseInt(allocStr, 10, 64)
	return allocatedGPU, nil
}

func applyResource(
	ctx context.Context, res dynamic.NamespaceableResourceInterface,
	ns, name string, payload map[string]any, opts metav1.PatchOptions,
) (*unstructured.Unstructured, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	if ns != "" {
		return res.Namespace(ns).Patch(ctx, name, types.ApplyPatchType, raw, opts)
	}
	return res.Patch(ctx, name, types.ApplyPatchType, raw, opts)
}
```

依托`Server-Side Apply`字段所有权合并机制，控制面彻底省去了易产生并发更新冲突（`409 Conflict`）的“先`Get`判断存在性再`Create/Update`”两步套路；同时由于动态算力配额纯粹面向集群级`Volcano Queue`独立调谐，既天然适配“单工作空间绑定多异构资源池正交队列”的企业现实，又完整保留了批作业自由超额提交入队的能力。即便底层测试集群重建或人为误改了`Queue`水位，控制面下一个巡检周期即可依据`MySQL`真值账本自动覆盖自愈。

## 总结

企业级训推平台的多租户角色与算力配额治理，关键在于**用收敛的分层模型消除权限膨胀，并用单引擎双向对账替代冲突的双重限额拦截**：

1. **以两级角色矩阵加创建人属主守卫实现职责分离**：通过平台全局治理域与团队工作空间域的`7`类可裁剪内置角色，将离线实验、生产推理灰度发布、`AI`网关纯消费与`FinOps`只读审计清晰隔离，并在工作空间内部兼顾实验指标透明共享与个人开发机/写操作的属主严格保护。
2. **贯通从目录数字身份到容器沙箱的四道基础设施安全防线**：基于`OpenLDAP / OIDC`确定性注入非`root`数字`POSIX UID/GID`实现`MeshFS`共享网盘内核级隔离，区分人机与机器多通道哈希鉴权脱敏，开启命名空间`baseline`准入并关闭`ServiceAccount`令牌自动挂载，将宿主机`Node Shell`严格限制在独立审计隔离区内。
3. **剥离动态算力`ResourceQuota`，落地事务发件箱与`Volcano`队列双向同步**：在关系库行锁事务内强制校验`guarantee <= deserved <= capability`单调性与父子容量守恒，命名空间仅设纯对象数防爆护栏以保障超额入队顺畅排队，通过`Transactional Outbox + Server-Side Apply + Slim Informer`实现配额账本与底层集群实时水位的账实合一。

## 参考资料

- [Kubernetes Pod Security Standards & Pod Security Admission](https://kubernetes.io/docs/concepts/security/pod-security-standards/)
- [Volcano Hierarchical Queue & Capacity Plugin Design](https://volcano.sh/en/docs/plugins/#capacity)
- [Kubernetes Server-Side Apply & Field Management](https://kubernetes.io/docs/reference/using-api/server-side-apply/)
- [Transactional Outbox Pattern for Reliable Asynchronous Messaging](https://microservices.io/patterns/data/transactional-outbox.html)
