---
title: "Volcano Job Plugin详解"
url: "https://johng.cn/cloud-native/volcano-job-plugin"
markdown_url: "https://johng.cn/cloud-native/volcano-job-plugin.md"
type: "doc"
section: "云原生"
category: "云原生 / Volcano / Volcano Queue&Job"
published: "2026-12-11"
updated: "2026-12-11"
description: "多机分布式训练在Kubernetes上配置繁琐，易遇通信与隔离问题。拆解Volcano Job的SSH、SVC、Env及PyTorch、TensorFlow、MPI、Ray插件原理与参数，详解默认NetworkPolicy跨任务隔离控制。"
keywords: ["Volcano Job Plugin", "Volcano", "SSH Plugin", "SVC Plugin", "Env Plugin", "TensorFlow Plugin", "PyTorch Plugin", "MPI Plugin", "Ray Plugin", "分布式训练", "批量调度", "Kubernetes", "云原生", "机器学习", "高性能计算", "NetworkPolicy", "网络隔离", "disable-network-policy"]
---

# Volcano Job Plugin详解

本文详细介绍`Volcano Job`中的`Plugin`机制及各个插件的配置和使用方法。关于`Job`的基础介绍，请参考 [Volcano Job详解](https://johng.cn/cloud-native/volcano-job-task-podgroup-pod)。

## Plugin机制概述

`Volcano Job Plugin`是一套扩展机制，用于在`Job`的不同生命周期阶段自动注入额外的功能和配置。插件机制使得`Volcano`能够灵活支持各种分布式计算框架和应用场景，而无需修改核心代码。

### Plugin接口定义

所有插件都需要实现以下接口：

```go
type PluginInterface interface {
    // Name 返回插件的唯一名称
    Name() string

    // OnPodCreate 在创建Pod时被调用，可以修改Pod配置
    OnPodCreate(pod *v1.Pod, job *vcbatch.Job) error

    // OnJobAdd 在Job初始化时被调用，可以创建辅助资源
    // 注意：可能被多次调用，必须保证幂等性
    OnJobAdd(job *vcbatch.Job) error

    // OnJobDelete 在Job删除时被调用，用于清理资源
    // 注意：可能被多次调用，必须保证幂等性
    OnJobDelete(job *vcbatch.Job) error

    // OnJobUpdate 在Job更新时被调用
    // 注意：可能被多次调用，必须保证幂等性
    OnJobUpdate(job *vcbatch.Job) error
}
```

### Plugin生命周期

插件在`Job`的以下生命周期阶段发挥作用：

1. **Job创建阶段**：`OnJobAdd()`被调用，通常用于创建辅助资源（如`Secret`、`ConfigMap`、`Service`等）
2. **Pod创建阶段**：`OnPodCreate()`被调用，用于修改`Pod`配置（如添加环境变量、挂载卷等）
3. **Job更新阶段**：`OnJobUpdate()`被调用，用于更新相关资源
4. **Job删除阶段**：`OnJobDelete()`被调用，用于清理创建的资源

### Plugin配置方式

在`Job`的`spec.plugins`字段中配置需要启用的插件：

```yaml
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: example-job
spec:
  plugins:
    ssh: []                                # 启用SSH插件，无参数
    env: []                                # 启用环境变量插件
    svc: ["--publish-not-ready-addresses=true"]  # 启用服务插件，带参数
    pytorch: ["--master=master", "--worker=worker"]  # 启用PyTorch插件，带参数
```

## 基础插件

### SSH

**SSH Plugin**为`Volcano Job`中的所有`Pod`提供无密码登录功能，这对于需要节点间通信的工作负载（如`MPI`）是必需的。

#### 工作原理

1. **密钥生成**：在`Job`创建时自动生成`RSA`密钥对（`2048`位），或使用用户提供的密钥
2. **Secret创建**：将密钥存储在名为`{JobName}-ssh`的`Secret`中，包含以下内容：
   - `id_rsa`：私钥
   - `id_rsa.pub`：公钥
   - `authorized_keys`：授权密钥文件
   - `config`：SSH配置文件
3. **卷挂载**：将`Secret`作为卷挂载到所有容器（包括`InitContainer`）的指定路径
4. **主机配置**：在`config`文件中包含所有`Pod`的主机名和域名对

#### 配置参数

| 参数名 | 类型 | 默认值 | 必需 | 说明 | 示例 |
|--------|------|--------|------|------|------|
| `ssh-key-file-path` | `string` | `/root/.ssh` | 否 | `SSH`密钥文件存储路径 | `--ssh-key-file-path=/home/user/.ssh` |
| `ssh-private-key` | `string` | 自动生成 | 否 | 用户提供的私钥内容 | `--ssh-private-key=-----BEGIN RSA PRIVATE KEY-----...` |
| `ssh-public-key` | `string` | 自动生成 | 否 | 用户提供的公钥内容 | `--ssh-public-key=ssh-rsa AAAAB3...` |

#### 使用场景

- **MPI分布式计算**：主节点需要通过`SSH`在工作节点上启动进程
- **分布式训练**：训练任务需要在不同节点间建立直接通信
- **集群管理**：需要在集群内部执行命令或传输文件

#### 使用示例

```yaml
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: mpi-job
spec:
  queue: default
  minAvailable: 3
  schedulerName: volcano
  plugins:
    ssh: []  # 使用默认配置，自动生成密钥
    svc: []
  tasks:
    - replicas: 1
      name: mpimaster
      template:
        spec:
          containers:
            - name: mpimaster
              image: lyd911/mindspore-gpu-example:0.2.0
              command:
                - /bin/bash
                - -c
                - |
                  mkdir -p /var/run/sshd; /usr/sbin/sshd;
                  MPI_HOST=`cat /etc/volcano/mpiworker.host | tr "\n" ","`;
                  sleep 10;
                  mpiexec --allow-run-as-root --host ${MPI_HOST} -np 2 python /tmp/gpu-test.py;
              ports:
                - containerPort: 22
                  name: mpijob-port
              workingDir: /home
          restartPolicy: OnFailure
    - replicas: 2
      name: mpiworker
      template:
        spec:
          containers:
            - name: mpiworker
              image: lyd911/mindspore-gpu-example:0.2.0
              command:
                - /bin/bash
                - -c
                - |
                  mkdir -p /var/run/sshd; /usr/sbin/sshd -D;
              resources:
                limits:
                  nvidia.com/gpu: "1"
              ports:
                - containerPort: 22
                  name: mpijob-port
              workingDir: /home
          restartPolicy: OnFailure
```

**验证SSH连接**：

在`master` Pod中执行：

```bash
# 查看SSH配置
cat /root/.ssh/config
# 输出：
# StrictHostKeyChecking no
# UserKnownHostsFile /dev/null
# Host mpi-job-mpimaster-0
#   HostName mpi-job-mpimaster-0.mpi-job
# Host mpi-job-mpiworker-0
#   HostName mpi-job-mpiworker-0.mpi-job
# Host mpi-job-mpiworker-1
#   HostName mpi-job-mpiworker-1.mpi-job

# 无密码登录worker节点
ssh mpi-job-mpiworker-0
```

#### 注意事项

1. 确保容器镜像中安装了`sshd`服务
2. 如果使用非默认路径，需要确保应用程序能够访问该路径
3. 建议大多数场景使用默认配置，让`Volcano`自动生成密钥
4. `SSH Plugin`通常与`SVC Plugin`配合使用，以提供主机名解析功能

### SVC

**SVC Plugin**为`Volcano Job`中的`Pod`提供网络通信能力，使`Pod`之间可以通过域名相互访问。这对于需要节点间通信的分布式应用（如`TensorFlow`、`MPI`）是必需的。

#### 工作原理

1. **主机名和子域名配置**：
   - 自动设置每个`Pod`的`hostname`为`Pod`名称
   - 自动设置每个`Pod`的`subdomain`为`Job`名称
   - 完整的`FQDN`格式为：`{PodName}.{JobName}.{Namespace}.svc.cluster.local`

2. **Headless Service创建**：
   - 创建名为`{JobName}`的`Headless Service`（`ClusterIP: None`）
   - 该服务将`Pod`的`FQDN`指向其`IP`地址

3. **ConfigMap创建**：
   - 创建名为`{JobName}-svc`的`ConfigMap`
   - 包含每个`Task`的主机列表和副本数量
   - 将`ConfigMap`挂载到所有`Pod`的`/etc/volcano/`目录

4. **环境变量注入**：
   - 为每个`Task`注入`VC_{TaskName}_HOSTS`环境变量（包含该`Task`所有`Pod`的域名）
   - 为每个`Task`注入`VC_{TaskName}_NUM`环境变量（包含该`Task`的副本数量）

5. **NetworkPolicy创建**（默认开启）：
   - 默认创建与`Job`同名的`Ingress`类型`NetworkPolicy`，**仅允许同一`Job`内部的`Pod`相互通信，同时禁止跨任务及其他外部`Pod`的入站访问**
   - 可通过`--disable-network-policy=true`参数禁用自动创建

#### 配置参数

| 参数名 | 类型 | 默认值 | 必需 | 说明 | 示例 |
|--------|------|--------|------|------|------|
| `publish-not-ready-addresses` | `bool` | `false` | 否 | 是否发布未就绪的`Pod`地址 | `--publish-not-ready-addresses=true` |
| `disable-network-policy` | `bool` | `false` | 否 | 是否禁用默认`Ingress NetworkPolicy`创建 | `--disable-network-policy=true` |
| `inject-hosts-env` | `bool` | `true` | 否 | 是否向容器注入`VC_{TaskName}_HOSTS`和`VC_{TaskName}_NUM`环境变量（关闭后仍可通过`/etc/volcano/`挂载文件读取，避免`Task`过多导致环境变量超限） | `--inject-hosts-env=false` |

#### 默认NetworkPolicy隔离机制与跨任务访问控制

在生产环境使用`Volcano Job`时，一个高频遇到的网络问题是：**不同`Volcano Job`之间的`Pod`无法互相访问，或者集群内其他普通`Pod`、监控系统无法访问`Volcano Job`的`Pod`与`Service`**。这一现象正是源于`SVC Plugin`默认创建的`NetworkPolicy`。

##### 触发条件与隐式生效路径

需要明确的是，不配置任何`plugins`的裸`Volcano Job`本身并不会生成`NetworkPolicy`。但只要满足以下任一条件，[`Volcano`](https://github.com/volcano-sh/volcano)就会在`Job`初始化阶段（[`pkg/controllers/job/plugins/svc/svc.go`](https://github.com/volcano-sh/volcano/blob/master/pkg/controllers/job/plugins/svc/svc.go)的`OnJobAdd`）自动创建一条与`Job`同名的`NetworkPolicy`：

1. **显式启用`SVC Plugin`**：在`spec.plugins`中配置了`svc: []`，且未传入`--disable-network-policy=true`（该参数默认值为`false`）。
2. **隐式自动注入`SVC Plugin`**：在`spec.plugins`中启用了`pytorch`、`tensorflow`、`mpi`或`ray`等分布式框架插件。即使`YAML`中未显式声明`svc`，`vc-webhook-manager`也会在准入变更阶段（[`pkg/webhooks/admission/jobs/mutate/mutate_job.go`](https://github.com/volcano-sh/volcano/blob/master/pkg/webhooks/admission/jobs/mutate/mutate_job.go)的`patchDefaultPlugins`）自动补齐`svc: []`，从而在用户无感知的情况下触发`NetworkPolicy`创建。

##### 自动生成的NetworkPolicy规则解析

当`SVC Plugin`执行`createNetworkPolicyIfNotExist`时，会为`Job`生成如下结构的`NetworkPolicy`（通过`ownerReferences`归属到该`Job`，随`Job`删除而自动清理）：

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: <job-name>
  namespace: <job-namespace>
  ownerReferences:
    - apiVersion: batch.volcano.sh/v1alpha1
      kind: Job
      name: <job-name>
      controller: true
      blockOwnerDeletion: true
spec:
  podSelector:
    matchLabels:
      volcano.sh/job-name: <job-name>
      volcano.sh/job-namespace: <job-namespace>
  policyTypes:
    - Ingress
  ingress:
    - from:
        - podSelector:
            matchLabels:
              volcano.sh/job-name: <job-name>
              volcano.sh/job-namespace: <job-namespace>
```

按照[`Kubernetes NetworkPolicy`](https://kubernetes.io/docs/concepts/services-networking/network-policies/)的白名单机制（详情可参考[Kubernetes NetworkPolicy](https://johng.cn/cloud-native/kubernetes-network-policy)），一旦某组`Pod`被包含`Ingress`类型的`NetworkPolicy`选中，所有**未命中放行规则**的入站流量都会被底层`CNI`直接丢弃。而上述规则的`ingress.from`仅放行携带相同`volcano.sh/job-name`和`volcano.sh/job-namespace`标签的来源`Pod`，因此实现了严格的**`Job`级入站网络隔离**：

```mermaid
flowchart LR
    subgraph JobA["Volcano Job A（已自动创建同名 Ingress NetworkPolicy）"]
        A1["Job A · Pod 0<br/>label: job-name=job-a"]
        A2["Job A · Pod 1<br/>label: job-name=job-a"]
        A1 <-->|"✅ 同 Job 内入站放行"| A2
    end

    subgraph External["Job A 外部工作负载与组件"]
        B1["Volcano Job B · Pod<br/>label: job-name=job-b"]
        C1["普通 Pod / 客户端 Pod<br/>如 Ray Submitter"]
        M1["Prometheus / Ingress<br/>监控采集与代理入口"]
        DNS["CoreDNS / 对象存储<br/>外部或无入站限制服务"]
    end

    B1 -.->|"❌ 跨任务入站被拦截"| A1
    C1 -.->|"❌ 外部入站被拦截"| A1
    M1 -.->|"❌ 抓取与代理被拦截"| A2
    A2 -->|"✅ Egress 出站不受限"| DNS
```

##### 流量访问边界与常见踩坑点

这条默认`NetworkPolicy`的实际作用范围如下表所示：

| 通信方向与场景 | 访问结果 | 原因说明 |
| :--- | :---: | :--- |
| 同一`Volcano Job`内部`Pod`之间互访（如`master`与`worker`、`ps`与`worker`） | ✅ 允许 | 来源`Pod`同时匹配相同的`volcano.sh/job-name`和`volcano.sh/job-namespace`标签 |
| 本`Job`内`Pod`主动向外发起出站请求（访问`CoreDNS`、`APIServer`、对象存储等） | ✅ 允许 | 默认策略`policyTypes`仅包含`Ingress`，不含`Egress`，不限制出站方向 |
| **不同`Volcano Job`之间的`Pod`互访**（跨任务通信，含通过`Service`访问） | ❌ 禁止 | 来源`Pod`的`volcano.sh/job-name`与目标`Job`不一致，流量到达目标`Pod`时被其`Ingress`策略拦截（表现为连接超时） |
| 同命名空间或跨命名空间的普通`Pod`/`Deployment`访问该`Job`（如独立提交`Pod`访问`Ray Head Service`） | ❌ 禁止 | 即使经过`ClusterIP Service`转发，流量到达后端`Pod`后仍需经过`Ingress NetworkPolicy`校验 |
| `Prometheus`指标采集、`Ingress Controller`或开发平台代理访问`Job`暴露的`WebUI`（如`Ray Dashboard`、`TensorBoard`） | ❌ 禁止 | 采集器与网关`Pod`不具备目标`Job`的标签，入站请求会被直接丢弃 |

:::warning 排查常见陷阱：“测试环境正常，生产环境超时”
1. **底层`CNI`支持差异**：`NetworkPolicy`策略的实际拦截依赖底层主`CNI`插件实现。如果开发或测试集群使用的是[`Flannel`](https://github.com/flannel-io/flannel)或`Kind`默认的`kindnet`等不支持`NetworkPolicy`的网络插件，尽管`NetworkPolicy`对象已经创建，但流量不会被拦截；一旦迁移到启用[`Calico`](https://github.com/projectcalico/calico)或[`Cilium`](https://github.com/cilium/cilium)的生产集群，跨任务与外部入站访问就会立刻超时。
2. **网络平面例外**：若`Pod`启用了`hostNetwork: true`，通常不受标准`Pod`级`NetworkPolicy`约束；在多平面网络（`Multus` + `RDMA`）场景中，`NetworkPolicy`主要作用于主`CNI`（`eth0`）平面，但分布式框架的初始化握手、服务发现与管理面接口通常均走`eth0`，仍会受此策略影响。
:::

##### 排查命令与解决方案

遇到跨任务`Pod`连接超时时，可先检查集群中是否已为目标`Job`自动生成了同名`NetworkPolicy`：

```bash
# 查看为指定 Volcano Job 自动创建的 NetworkPolicy
kubectl get networkpolicy -n <namespace> <job-name> -o yaml
```

根据业务安全诉求，通常有三种处理方案：

**方案一：显式关闭默认`NetworkPolicy`（适合可信环境或需全面放开入站访问的场景）**

在`Job`的`spec.plugins.svc`中传入`--disable-network-policy=true`。需要注意的是，**当使用`pytorch`、`tensorflow`、`mpi`、`ray`等框架插件时，也必须显式补写`svc`配置项**（只有当`spec.plugins`中不存在`svc`键时，`vc-webhook-manager`才会注入默认空数组`[]`，显式写明即可覆盖默认行为）：

```yaml
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: ray-cluster-job
spec:
  minAvailable: 3
  schedulerName: volcano
  plugins:
    ray: []
    # 显式覆盖默认 svc 参数，禁用自动创建 NetworkPolicy
    svc: ["--disable-network-policy=true"]
```

> 注意：`SVC Plugin`的`OnJobUpdate`方法仅更新`ConfigMap`，不会根据更新后的插件参数删除已生成的`NetworkPolicy`。如果`Job`已经在运行中，需重建`Job`或临时手动执行`kubectl delete networkpolicy -n <namespace> <job-name>`清理旧策略。

**方案二：保留默认策略，追加自定义放行`NetworkPolicy`（推荐多租户生产环境）**

在`Kubernetes`中，多条选中同一组`Pod`的`NetworkPolicy`规则遵循**白名单并集（叠加）**原则。因此无需彻底关闭`Volcano`自带的任务级隔离，只需按照最小权限原则，额外创建一条`NetworkPolicy`精确放行所需的跨任务或外部流量即可：

```yaml
# 示例1：仅放行指定另一 Volcano Job（job-client）的 Pod 访问 job-server
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-job-client-to-job-server
  namespace: default
spec:
  podSelector:
    matchLabels:
      volcano.sh/job-name: job-server
      volcano.sh/job-namespace: default
  policyTypes:
    - Ingress
  ingress:
    - from:
        - podSelector:
            matchLabels:
              volcano.sh/job-name: job-client
              volcano.sh/job-namespace: default
```

```yaml
# 示例2：放行 monitoring 命名空间的 Prometheus 采集指标，以及同命名空间指定客户端访问 Ray Head 端口
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-metrics-and-client-to-ray
  namespace: default
spec:
  podSelector:
    matchLabels:
      volcano.sh/job-name: ray-cluster-job
      volcano.sh/job-namespace: default
  policyTypes:
    - Ingress
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: monitoring
          podSelector:
            matchLabels:
              app.kubernetes.io/name: prometheus
      ports:
        - protocol: TCP
          port: 8080
    - from:
        - podSelector:
            matchLabels:
              app: ray-job-submitter
      ports:
        - protocol: TCP
          port: 6379
        - protocol: TCP
          port: 8265
        - protocol: TCP
          port: 10001
```

**方案三：平台编排层统一策略治理**

对于自建多租户`AI`训推平台，建议在作业模板渲染层按工作负载类型统一治理：常规单任务离线训练作业保留默认`NetworkPolicy`隔离以防止多租户横向越权；需要跨任务协同、外部`WebUI`代理或独立客户端提交的作业（如`Ray Cluster`、在线评测服务），则统一自动注入`--disable-network-policy=true`或伴生生成精细化的放行`NetworkPolicy`。

#### 使用场景

- **TensorFlow分布式训练**：`PS`和`Worker`需要相互通信
- **MPI并行计算**：主节点需要知道所有工作节点的地址
- **Spark分布式计算**：`Driver`和`Executor`需要建立连接
- **分布式数据库集群**：节点间需要建立集群关系

#### 使用示例

```yaml
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: tensorflow-dist-mnist
spec:
  queue: default
  minAvailable: 3
  schedulerName: volcano
  plugins:
    env: []
    svc: ["--publish-not-ready-addresses=false", "--disable-network-policy=false"]
  policies:
    - event: PodEvicted
      action: RestartJob
  queue: default
  tasks:
    - replicas: 1
      name: ps
      template:
        spec:
          containers:
            - name: tensorflow
              image: volcanosh/dist-mnist-tf-example:0.0.1
              command:
                - sh
                - -c
                - |
                  PS_HOST=`cat /etc/volcano/ps.host | sed 's/$/&:2222/g' | sed 's/^/"/;s/$/"/' | tr "\n" ","`;
                  WORKER_HOST=`cat /etc/volcano/worker.host | sed 's/$/&:2222/g' | sed 's/^/"/;s/$/"/' | tr "\n" ","`;
                  export TF_CONFIG={\"cluster\":{\"ps\":[${PS_HOST}],\"worker\":[${WORKER_HOST}]},\"task\":{\"type\":\"ps\",\"index\":${VK_TASK_INDEX}},\"environment\":\"cloud\"};
                  python /var/tf_dist_mnist/dist_mnist.py
              ports:
                - containerPort: 2222
                  name: tfjob-port
          restartPolicy: Never
    - replicas: 2
      name: worker
      policies:
        - event: TaskCompleted
          action: CompleteJob
      template:
        spec:
          containers:
            - name: tensorflow
              image: volcanosh/dist-mnist-tf-example:0.0.1
              command:
                - sh
                - -c
                - |
                  PS_HOST=`cat /etc/volcano/ps.host | sed 's/$/&:2222/g' | sed 's/^/"/;s/$/"/' | tr "\n" ","`;
                  WORKER_HOST=`cat /etc/volcano/worker.host | sed 's/$/&:2222/g' | sed 's/^/"/;s/$/"/' | tr "\n" ","`;
                  export TF_CONFIG={\"cluster\":{\"ps\":[${PS_HOST}],\"worker\":[${WORKER_HOST}]},\"task\":{\"type\":\"worker\",\"index\":${VK_TASK_INDEX}},\"environment\":\"cloud\"};
                  python /var/tf_dist_mnist/dist_mnist.py
              ports:
                - containerPort: 2222
                  name: tfjob-port
          restartPolicy: Never
```

**验证服务和环境变量**：

```bash
# 查看创建的Service
kubectl get service
# 输出：
# NAME                       TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE
# tensorflow-dist-mnist      ClusterIP   None           <none>        <none>    5s

# 在Pod中查看环境变量
kubectl exec tensorflow-dist-mnist-ps-0 -- env | grep VC_
# 输出：
# VC_PS_HOSTS=tensorflow-dist-mnist-ps-0.tensorflow-dist-mnist
# VC_PS_NUM=1
# VC_WORKER_HOSTS=tensorflow-dist-mnist-worker-0.tensorflow-dist-mnist,tensorflow-dist-mnist-worker-1.tensorflow-dist-mnist
# VC_WORKER_NUM=2

# 查看主机列表文件
kubectl exec tensorflow-dist-mnist-ps-0 -- cat /etc/volcano/ps.host
# 输出：
# tensorflow-dist-mnist-ps-0.tensorflow-dist-mnist

kubectl exec tensorflow-dist-mnist-ps-0 -- cat /etc/volcano/worker.host
# 输出：
# tensorflow-dist-mnist-worker-0.tensorflow-dist-mnist
# tensorflow-dist-mnist-worker-1.tensorflow-dist-mnist
```

#### 注意事项

1. `SVC Plugin`为分布式应用提供基础网络能力，通常是其他插件的前置依赖
2. 环境变量中的`Task`名称会自动转换：将`-`替换为`_`，并转换为大写
3. 当`Pod`重建时，`FQDN`保持不变，但`IP`地址会改变
4. `publish-not-ready-addresses`设置为`true`时，即使`Pod`未就绪也会发布其地址，适合需要提前建立连接的场景
5. `disable-network-policy`默认为`false`，在支持`NetworkPolicy`的`CNI`（如`Calico`、`Cilium`）环境中会自动禁止跨任务及外部入站访问；若业务需跨`Job`通信、暴露`WebUI`或允许监控采集，请结合前文方案禁用默认策略或追加放行`NetworkPolicy`

### Env

**Env Plugin**为`Volcano Job`中的每个`Pod`自动注入索引环境变量，使`Pod`能够感知自己在`Task`中的位置。这对于需要根据索引分配不同数据分片或角色的应用非常有用。

#### 工作原理

1. **索引计算**：根据`Pod`在其`Task`中的位置计算索引值（从`0`开始）
2. **环境变量注入**：为所有容器（包括`InitContainer`）注入以下环境变量：
   - `VK_TASK_INDEX`：`Pod`在`Task`中的索引（历史兼容，将来会废弃）
   - `VC_TASK_INDEX`：`Pod`在`Task`中的索引（推荐使用）

#### 配置参数

无需配置参数，直接启用即可：

```yaml
plugins:
  env: []
```

#### 使用场景

- **数据分片**：每个`Worker`根据索引处理不同的数据分片
- **角色分配**：根据索引分配不同的角色（如`rank 0`作为主节点）
- **分布式训练**：`TensorFlow`、`PyTorch`等框架需要知道每个进程的`rank`
- **配置差异化**：根据索引加载不同的配置文件

#### 使用示例

```yaml
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: tensorflow-dist-mnist
spec:
  queue: default
  minAvailable: 3
  schedulerName: volcano
  plugins:
    env: []  # 启用环境变量插件
    svc: []
  policies:
    - event: PodEvicted
      action: RestartJob
  queue: default
  tasks:
    - replicas: 1
      name: ps
      template:
        spec:
          containers:
            - name: tensorflow
              image: volcanosh/dist-mnist-tf-example:0.0.1
              command:
                - sh
                - -c
                - |
                  PS_HOST=`cat /etc/volcano/ps.host | sed 's/$/&:2222/g' | sed 's/^/"/;s/$/"/' | tr "\n" ","`;
                  WORKER_HOST=`cat /etc/volcano/worker.host | sed 's/$/&:2222/g' | sed 's/^/"/;s/$/"/' | tr "\n" ","`;
                  # 使用VC_TASK_INDEX环境变量配置TensorFlow任务索引
                  export TF_CONFIG={\"cluster\":{\"ps\":[${PS_HOST}],\"worker\":[${WORKER_HOST}]},\"task\":{\"type\":\"ps\",\"index\":${VC_TASK_INDEX}},\"environment\":\"cloud\"};
                  python /var/tf_dist_mnist/dist_mnist.py
              ports:
                - containerPort: 2222
                  name: tfjob-port
          restartPolicy: Never
    - replicas: 2
      name: worker
      policies:
        - event: TaskCompleted
          action: CompleteJob
      template:
        spec:
          containers:
            - name: tensorflow
              image: volcanosh/dist-mnist-tf-example:0.0.1
              command:
                - sh
                - -c
                - |
                  PS_HOST=`cat /etc/volcano/ps.host | sed 's/$/&:2222/g' | sed 's/^/"/;s/$/"/' | tr "\n" ","`;
                  WORKER_HOST=`cat /etc/volcano/worker.host | sed 's/$/&:2222/g' | sed 's/^/"/;s/$/"/' | tr "\n" ","`;
                  # 使用VC_TASK_INDEX环境变量配置TensorFlow任务索引
                  export TF_CONFIG={\"cluster\":{\"ps\":[${PS_HOST}],\"worker\":[${WORKER_HOST}]},\"task\":{\"type\":\"worker\",\"index\":${VC_TASK_INDEX}},\"environment\":\"cloud\"};
                  python /var/tf_dist_mnist/dist_mnist.py
              ports:
                - containerPort: 2222
                  name: tfjob-port
          restartPolicy: Never
```

**验证环境变量**：

```bash
# 查看ps Pod的索引
kubectl exec tensorflow-dist-mnist-ps-0 -- env | grep TASK_INDEX
# 输出：
# VK_TASK_INDEX=0
# VC_TASK_INDEX=0

# 查看worker Pod的索引
kubectl exec tensorflow-dist-mnist-worker-0 -- env | grep TASK_INDEX
# 输出：
# VK_TASK_INDEX=0
# VC_TASK_INDEX=0

kubectl exec tensorflow-dist-mnist-worker-1 -- env | grep TASK_INDEX
# 输出：
# VK_TASK_INDEX=1
# VC_TASK_INDEX=1
```

#### 注意事项

1. `VK_TASK_INDEX`将在未来版本中废弃，推荐使用`VC_TASK_INDEX`
2. 索引值从`0`开始，最大值为`replicas - 1`
3. 当`Pod`重建时，如果`Pod`名称不变，索引值也保持不变
4. 该插件无需配置参数，注册时传入空数组即可

## 分布式框架插件

### PyTorch

**PyTorch Plugin**为`PyTorch`分布式训练任务自动配置必要的环境变量，支持`DistributedDataParallel (DDP)`等分布式训练模式。

#### 工作原理

1. **角色识别**：识别`master`和`worker`任务
2. **环境变量注入**：为所有容器注入以下环境变量：
   - `MASTER_ADDR`：主节点的域名地址
   - `MASTER_PORT`：主节点的通信端口
   - `WORLD_SIZE`：总的进程数量
   - `RANK`：当前进程的全局排名（`master`为`0`，`worker`从`1`开始）
3. **端口开放**：为所有容器开放指定的通信端口

#### 配置参数

| 参数名 | 类型 | 默认值 | 必需 | 说明 | 示例 |
|--------|------|--------|------|------|------|
| `master` | `string` | `master` | 否 | `Master`任务名称 | `--master=main` |
| `worker` | `string` | `worker` | 否 | `Worker`任务名称 | `--worker=node` |
| `port` | `integer` | `23456` | 否 | `PyTorch`通信端口 | `--port=29500` |

#### 使用场景

- **PyTorch DDP训练**：自动配置分布式数据并行训练
- **多GPU训练**：跨节点的多`GPU`训练
- **弹性训练**：支持节点动态伸缩的训练任务

#### 使用示例

```yaml
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: pytorch-job
spec:
  queue: default
  minAvailable: 3
  schedulerName: volcano
  plugins:
    pytorch: ["--master=master", "--worker=worker", "--port=23456"]
    svc: []
  tasks:
    - replicas: 1
      name: master
      policies:
        - event: TaskCompleted
          action: CompleteJob
      template:
        spec:
          containers:
            - name: pytorch
              image: pytorch/pytorch:2.4.1-cuda11.8-cudnn9-runtime
              imagePullPolicy: IfNotPresent
              command:
                - python
                - -c
                - |
                  import os
                  import torch
                  import torch.distributed as dist
                  
                  print(f"MASTER_ADDR: {os.environ['MASTER_ADDR']}")
                  print(f"MASTER_PORT: {os.environ['MASTER_PORT']}")
                  print(f"WORLD_SIZE: {os.environ['WORLD_SIZE']}")
                  print(f"RANK: {os.environ['RANK']}")
                  
                  # 初始化分布式环境
                  dist.init_process_group(backend="gloo")
                  print(f"Initialized process group, rank: {dist.get_rank()}")
                  # PyTorch训练代码...
          restartPolicy: OnFailure
    - replicas: 2
      name: worker
      template:
        spec:
          containers:
            - name: pytorch
              image: pytorch/pytorch:2.4.1-cuda11.8-cudnn9-runtime
              imagePullPolicy: IfNotPresent
              command:
                - python
                - -c
                - |
                  import os
                  import torch
                  import torch.distributed as dist
                  
                  print(f"MASTER_ADDR: {os.environ['MASTER_ADDR']}")
                  print(f"MASTER_PORT: {os.environ['MASTER_PORT']}")
                  print(f"WORLD_SIZE: {os.environ['WORLD_SIZE']}")
                  print(f"RANK: {os.environ['RANK']}")
                  
                  # 初始化分布式环境
                  dist.init_process_group(backend="gloo")
                  print(f"Initialized process group, rank: {dist.get_rank()}")
                  # PyTorch训练代码...
          restartPolicy: OnFailure
```

**验证环境变量**：

```bash
# 查看master的环境变量
kubectl exec pytorch-job-master-0 -- env | grep -E "MASTER|WORLD|RANK"
# 输出：
# MASTER_ADDR=pytorch-job-master-0.pytorch-job
# MASTER_PORT=23456
# WORLD_SIZE=3
# RANK=0

# 查看worker-0的环境变量
kubectl exec pytorch-job-worker-0 -- env | grep -E "MASTER|WORLD|RANK"
# 输出：
# MASTER_ADDR=pytorch-job-master-0.pytorch-job
# MASTER_PORT=23456
# WORLD_SIZE=3
# RANK=1

# 查看worker-1的环境变量
kubectl exec pytorch-job-worker-1 -- env | grep -E "MASTER|WORLD|RANK"
# 输出：
# MASTER_ADDR=pytorch-job-master-0.pytorch-job
# MASTER_PORT=23456
# WORLD_SIZE=3
# RANK=2
```

#### 注意事项

1. 插件会自动启用`SVC Plugin`，确保主节点地址可以被解析；同时会默认创建`Ingress NetworkPolicy`禁止跨任务及外部入站访问，如需跨`Job`通信或指标采集，请显式配置`svc: ["--disable-network-policy=true"]`或追加放行策略
2. `WORLD_SIZE`包含`master`和所有`worker`的总数
3. `RANK`分配：`master`为`0`，`worker`从`1`开始递增
4. 确保防火墙规则允许指定端口的通信
5. 如果使用`NCCL`后端，需要额外配置`GPU`直通和网络设置

### TensorFlow

**TensorFlow Plugin**为`TensorFlow`分布式训练任务自动配置`TF_CONFIG`环境变量，简化了分布式训练的配置过程。

#### 工作原理

1. **集群拓扑识别**：识别`Job`中的不同角色（`ps`、`worker`、`chief`、`evaluator`）
2. **TF_CONFIG生成**：为每个`Pod`生成包含集群信息和任务信息的`TF_CONFIG` JSON配置
3. **环境变量注入**：将`TF_CONFIG`注入到所有容器中

#### TF_CONFIG结构

```json
{
  "cluster": {
    "ps": ["ps-0.job-name:2222", "ps-1.job-name:2222"],
    "worker": ["worker-0.job-name:2222", "worker-1.job-name:2222"],
    "chief": ["chief-0.job-name:2222"]
  },
  "task": {
    "type": "worker",  // 当前Pod的角色
    "index": 0         // 当前Pod在该角色中的索引
  }
}
```

#### 配置参数

| 参数名 | 类型 | 默认值 | 必需 | 说明 | 示例 |
|--------|------|--------|------|------|------|
| `ps` | `string` | `ps` | 否 | `Parameter Server`任务名称 | `--ps=ps-role` |
| `worker` | `string` | `worker` | 否 | `Worker`任务名称 | `--worker=worker-role` |
| `chief` | `string` | `chief` | 否 | `Chief`任务名称 | `--chief=chief-role` |
| `evaluator` | `string` | `evaluator` | 否 | `Evaluator`任务名称 | `--evaluator=evaluator-role` |
| `port` | `integer` | `2222` | 否 | `TensorFlow`通信端口 | `--port=3333` |
#### 使用场景

- **TensorFlow分布式训练**：自动配置`PS-Worker`架构
- **多角色训练任务**：支持`Chief`、`Evaluator`等多种角色
- **参数服务器架构**：简化`Parameter Server`模式的配置

#### 使用示例

```yaml
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: tensorflow-training
spec:
  queue: default
  minAvailable: 4
  schedulerName: volcano
  plugins:
    tensorflow: ["--ps=ps", "--worker=worker", "--port=2222"]
    svc: []
  tasks:
    - replicas: 2
      name: ps
      template:
        spec:
          containers:
            - name: tensorflow
              image: tensorflow/tensorflow:2.4.0
              command:
                - python
                - -c
                - |
                  import os
                  import json
                  tf_config = json.loads(os.environ['TF_CONFIG'])
                  print(f"TF_CONFIG: {tf_config}")
                  # TensorFlow训练代码...
              resources:
                limits:
                  cpu: 4
                  memory: 8Gi
          restartPolicy: OnFailure
    - replicas: 3
      name: worker
      template:
        spec:
          containers:
            - name: tensorflow
              image: tensorflow/tensorflow:2.4.0
              command:
                - python
                - -c
                - |
                  import os
                  import json
                  tf_config = json.loads(os.environ['TF_CONFIG'])
                  print(f"TF_CONFIG: {tf_config}")
                  # TensorFlow训练代码...
              resources:
                limits:
                  cpu: 2
                  memory: 4Gi
          restartPolicy: OnFailure
```

**验证TF_CONFIG**：

```bash
# 查看worker-0的TF_CONFIG
kubectl exec tensorflow-training-worker-0 -- env | grep TF_CONFIG
# 输出（格式化后）：
# TF_CONFIG={
#   "cluster": {
#     "ps": [
#       "tensorflow-training-ps-0.tensorflow-training:2222",
#       "tensorflow-training-ps-1.tensorflow-training:2222"
#     ],
#     "worker": [
#       "tensorflow-training-worker-0.tensorflow-training:2222",
#       "tensorflow-training-worker-1.tensorflow-training:2222",
#       "tensorflow-training-worker-2.tensorflow-training:2222"
#     ]
#   },
#   "task": {
#     "type": "worker",
#     "index": 0
#   }
# }
```

#### 注意事项

1. 对于单`Pod`的`TensorFlow Job`（`replicas=1`），不会生成`TF_CONFIG`
2. 插件会自动启用`SVC Plugin`功能，确保域名解析正常工作；同时会默认创建`Ingress NetworkPolicy`禁止跨任务及外部入站访问，如需跨`Job`访问请按需调整`svc`插件参数或追加放行策略
3. 任务名称必须与参数中配置的名称匹配，否则不会包含在`TF_CONFIG`中
4. 确保容器中的`TensorFlow`版本支持通过`TF_CONFIG`进行分布式配置

### MPI

**MPI Plugin**为`MPI (Message Passing Interface)`并行计算任务提供必要的配置，包括主机列表、`SSH`配置和端口开放。

#### 工作原理

1. **角色识别**：识别`master`和`worker`任务
2. **主机列表生成**：为`master` Pod生成包含所有`worker`主机域名的`MPI_HOST`环境变量
3. **端口开放**：为所有容器开放`SSH`端口
4. **依赖插件启动**：自动启用`SSH`和`SVC`插件

#### 配置参数

| 参数名 | 类型 | 默认值 | 必需 | 说明 | 示例 |
|--------|------|--------|------|------|------|
| `master` | `string` | `master` | 否 | `Master`任务名称 | `--master=mpimaster` |
| `worker` | `string` | `worker` | 否 | `Worker`任务名称 | `--worker=mpiworker` |
| `port` | `integer` | `22` | 否 | `SSH`通信端口 | `--port=5000` |

#### 使用场景

- **MPI并行计算**：科学计算、数值模拟
- **高性能计算**：大规模并行任务
- **分布式模拟**：物理模拟、流体力学计算

#### 使用示例

```yaml
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: lm-mpi-job
spec:
  queue: default
  minAvailable: 1
  schedulerName: volcano
  plugins:
    mpi: ["--master=mpimaster", "--worker=mpiworker", "--port=22"]
  tasks:
    - replicas: 1
      name: mpimaster
      policies:
        - event: TaskCompleted
          action: CompleteJob
      template:
        spec:
          containers:
            - name: mpimaster
              image: volcanosh/example-mpi:0.0.3
              command:
                - /bin/sh
                - -c
                - |
                  mkdir -p /var/run/sshd; /usr/sbin/sshd;
                  # MPI_HOST环境变量包含所有worker的域名
                  echo "MPI_HOST: ${MPI_HOST}"
                  # 使用mpiexec在所有worker上运行程序
                  mpiexec --allow-run-as-root --host ${MPI_HOST} -np 2 mpi_hello_world;
              workingDir: /home
          restartPolicy: OnFailure
    - replicas: 2
      name: mpiworker
      template:
        spec:
          containers:
            - name: mpiworker
              image: volcanosh/example-mpi:0.0.3
              command:
                - /bin/sh
                - -c
                - |
                  mkdir -p /var/run/sshd; /usr/sbin/sshd -D;
              workingDir: /home
          restartPolicy: OnFailure
```

**验证MPI配置**：

```bash
# 查看master的MPI_HOST环境变量
kubectl exec lm-mpi-job-mpimaster-0 -- env | grep MPI_HOST
# 输出：
# MPI_HOST=lm-mpi-job-mpiworker-0.lm-mpi-job,lm-mpi-job-mpiworker-1.lm-mpi-job

# 在master中测试SSH连接
kubectl exec lm-mpi-job-mpimaster-0 -- ssh lm-mpi-job-mpiworker-0 hostname
# 输出：
# lm-mpi-job-mpiworker-0

# 查看MPI任务执行结果
kubectl logs lm-mpi-job-mpimaster-0
```

#### 注意事项

1. 插件会自动启用`SSH Plugin`和`SVC Plugin`，无需手动配置；注意`SVC Plugin`默认会创建`Ingress NetworkPolicy`限制跨任务入站访问，如需外部或跨`Job`访问请显式覆盖`svc`参数或追加放行策略
2. 确保容器镜像中安装了`MPI`运行时环境和`sshd`服务
3. `MPI_HOST`只在`master` Pod中注入，包含所有`worker`的域名列表
4. 如果使用`gang`插件，确保`minAvailable`等于`worker`的`replicas`数量
5. `SSH`端口必须与`mpiexec`使用的端口一致

### Ray

**Ray Plugin**为`Ray`分布式计算框架提供自动化配置，包括`Head`节点和`Worker`节点的命令配置、端口开放和服务创建。

> 关于使用`Volcano Job`中运行`Ray`节点的详细调研测试请参考：[通过Volcano Job插件部署使用Ray Cluster](https://johng.cn/ai/volcano-ray-plugin)

#### 工作原理

1. **节点角色配置**：
   - 为`Head`节点配置`ray start --head`命令
   - 为`Worker`节点配置`ray start`命令，连接到`Head`节点
2. **端口开放**：为`Head`节点开放三个关键端口：
   - `GCS`端口（默认`6379`）：全局控制服务
   - `Dashboard`端口（默认`8265`）：`Web`界面
   - `Client Server`端口（默认`10001`）：客户端连接
3. **Service创建**：创建名为`{JobName}-head-svc`的`Service`，映射到`Head`节点的端口
4. **依赖插件启动**：自动启用`SVC Plugin`

#### 配置参数

| 参数名 | 类型 | 默认值 | 必需 | 说明 | 示例 |
|--------|------|--------|------|------|------|
| `head` | `string` | `head` | 否 | `Head`任务名称 | `--head=ray-head` |
| `worker` | `string` | `worker` | 否 | `Worker`任务名称 | `--worker=ray-worker` |
| `headContainer` | `string` | `head` | 否 | `Head`容器名称 | `--headContainer=ray-head-container` |
| `workerContainer` | `string` | `worker` | 否 | `Worker`容器名称 | `--workerContainer=ray-worker-container` |
| `port` | `integer` | `6379` | 否 | `GCS`端口 | `--port=6380` |
| `dashboardPort` | `integer` | `8265` | 否 | `Dashboard`端口 | `--dashboardPort=8266` |
| `clientServerPort` | `integer` | `10001` | 否 | `Client Server`端口 | `--clientServerPort=10002` |

#### 使用场景

- **Ray分布式计算**：数据处理、机器学习推理
- **强化学习**：`RLlib`分布式训练
- **分布式Python应用**：大规模并行`Python`任务

#### 使用示例

```yaml
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: ray-cluster-job
spec:
  queue: default
  minAvailable: 3
  schedulerName: volcano
  plugins:
    ray: []  # 使用默认配置
    svc: []
  policies:
    - event: PodEvicted
      action: RestartJob
  queue: default
  tasks:
    - replicas: 1
      name: head
      template:
        spec:
          containers:
            - name: head
              image: rayproject/ray:latest-py311-cpu
              resources:
                limits:
                  cpu: 2
                  memory: 4Gi
          restartPolicy: OnFailure
    - replicas: 2
      name: worker
      template:
        spec:
          containers:
            - name: worker
              image: rayproject/ray:latest-py311-cpu
              resources:
                limits:
                  cpu: 2
                  memory: 4Gi
          restartPolicy: OnFailure
```

**验证Ray集群**：

```bash
# 查看创建的Service
kubectl get service
# 输出：
# NAME                       TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)                       AGE
# ray-cluster-job            ClusterIP   None           <none>        <none>                        5s
# ray-cluster-job-head-svc   ClusterIP   10.96.184.65   <none>        6379/TCP,8265/TCP,10001/TCP   5s

# 查看Pod状态
kubectl get pod
# 输出：
# NAME                       READY   STATUS    RESTARTS   AGE
# ray-cluster-job-head-0     1/1     Running   0          60s
# ray-cluster-job-worker-0   1/1     Running   0          60s
# ray-cluster-job-worker-1   1/1     Running   0          60s

# 访问Ray Dashboard（需要端口转发）
kubectl port-forward ray-cluster-job-head-0 8265:8265
# 在浏览器中访问 http://localhost:8265

# 提交Ray任务
kubectl exec ray-cluster-job-head-0 -- python -c "
import ray
ray.init()
@ray.remote
def hello():
    return 'Hello from Ray!'
print(ray.get(hello.remote()))
"
```

#### 注意事项

1. 插件会自动启用`SVC Plugin`，确保节点间通信正常
2. `Ray Plugin`基于`Ray CLI`，需要使用官方或兼容的`Ray`容器镜像
3. 通过`Service`可以从集群内其他`Pod`或经网关访问`Ray Dashboard`和提交任务，但**在支持`NetworkPolicy`的`CNI`集群中，自动启用的`SVC Plugin`默认会拦截非本`Job`的入站流量**；如需使用独立客户端`Pod`提交任务或通过`Ingress`代理访问`Dashboard`，务必显式配置`svc: ["--disable-network-policy=true"]`或额外创建放行`NetworkPolicy`
4. 插件自动配置`ray start`命令，无需在容器`command`中手动指定
5. 确保`Head`节点有足够的资源，因为它承担集群管理职责

## 参考资料

- [Volcano Official Repository](https://github.com/volcano-sh/volcano)
- [Volcano User Guide: How to Use SVC Plugin](https://github.com/volcano-sh/volcano/blob/master/docs/user-guide/how_to_use_svc_plugin.md)
- [Volcano Source Code: SVC Plugin Implementation (svc.go)](https://github.com/volcano-sh/volcano/blob/master/pkg/controllers/job/plugins/svc/svc.go)
- [Volcano Source Code: Job Mutating Webhook (mutate_job.go)](https://github.com/volcano-sh/volcano/blob/master/pkg/webhooks/admission/jobs/mutate/mutate_job.go)
- [Kubernetes Official Documentation: Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)
- [Project Calico](https://github.com/projectcalico/calico)
- [Cilium](https://github.com/cilium/cilium)
- [Flannel](https://github.com/flannel-io/flannel)
