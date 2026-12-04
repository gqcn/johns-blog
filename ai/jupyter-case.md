---
title: "Jupyter使用案例"
url: "https://johng.cn/ai/jupyter-case"
markdown_url: "https://johng.cn/ai/jupyter-case.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 模型开发 / Jupyter"
published: "2026-10-16"
updated: "2026-10-16"
description: "详细介绍在Kubernetes环境中部署多用户JupyterLab的实践案例。通过NFS共享存储配置PV/PVC，使用InitContainer动态读取用户UID/GID实现权限隔离，确保每个用户的JupyterLab实例只能访问自己的数据目录。涵盖完整的Pod配置、安全上下文设置、存储挂载和访问方式，适用于企业级多租户JupyterLab部署场景。"
keywords: ["Jupyter", "JupyterLab", "Kubernetes", "NFS存储", "Pod配置", "用户权限管理", "UID/GID", "InitContainer", "PersistentVolume", "PersistentVolumeClaim", "共享存储", "多用户环境", "安全隔离", "数据访问控制", "企业级部署"]
---

# Jupyter使用案例

## 背景描述

- 我们有`NFS`网盘，网盘中存储了各个用户的数据和文件。
- 每个用户可以创建不同的`JupyterLab`，在其中可以访问和操作这些数据和文件。
- 我们希望通过`Kubernetes`的`Pod`配置，确保`JupyterLab`以非`root`用户身份运行，并且用户只能访问自己的数据目录。

## 配置示例

### PV

创建`NFS`网络存储的`PersistentVolume`：

```yaml
apiVersion: v1
kind: PersistentVolume
metadata:
  name: hpc-pv
spec:
  capacity:
    storage: 100Ti
  accessModes:
    - ReadWriteMany
  persistentVolumeReclaimPolicy: Retain
  storageClassName: ""
  mountOptions:
    - vers=3
    - rsize=1048576
    - wsize=1048576
    - hard
    - nolock
    - proto=tcp
  nfs:
    server: aixsky.msxf.local
    path: /hpc
```

在集群外的`Linux`服务器上做同样的验证时，按上面`PV`的`server`、`path`和`mountOptions`手动挂载。挂载点用`/data/hpc`，与后面`Pod`的`mountPath`一致。执行前先装好`NFS`客户端（`Ubuntu`是`nfs-common`，`RHEL`系是`nfs-utils`），并建好挂载点：

```bash
sudo mkdir -p /data/hpc
sudo mount -t nfs -o vers=3,rsize=1048576,wsize=1048576,hard,nolock,proto=tcp aixsky.msxf.local:/hpc /data/hpc
```

### PVC

创建`PersistentVolumeClaim`以便使用到`Pod`中，需要注意的是该PVC可以被多个`Pod`共享挂载：

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: hpc-shared-pvc
spec:
  resources:
    requests:
      storage: 100Ti 
  accessModes:
    - ReadWriteMany 
  storageClassName: ""  # 必须和 PV 一致（空字符串）
  volumeName: hpc-pv
```

### Jupyter Pod

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: jupyterlab-qiangguo03
  namespace: jupyter-system
  labels:
    app: jupyterlab-qiangguo03
spec:
  containers:
  - name: jupyterlab
    image: aiharbor.msxf.local/mirror-stuff/jupyter/base-notebook:2026-01-12
    imagePullPolicy: IfNotPresent
    command:
      - /bin/bash
      - -c
      - |
        # 出错立即退出
        set -e  

        HOME_DIR="/data/hpc/home"
        USER_NAME="qiang.guo03"

        # 读取目录的 UID 和 GID（ls -n 输出的第3、4列）
        USER_UID=$(ls -n ${HOME_DIR} | grep ${USER_NAME} | awk '{print $3}' | head -n1)
        USER_GID=$(ls -n ${HOME_DIR} | grep ${USER_NAME} | awk '{print $4}' | head -n1)

        # 设置Jupyter关键环境变量
        export NB_UID=${USER_UID}
        export NB_GID=${USER_GID}
        export NB_USER=${USER_NAME}

        # 将网盘中的个人目录软链到home目录下
        ln -s ${HOME_DIR}/${USER_NAME} /home/${USER_NAME}

        # 启动Jupyter Server，
        # 默认使用/home/jovyan/.jupyter/jupyter_server_config.py配置文件
        exec /usr/local/bin/start.sh start-notebook.sh
    securityContext:
      runAsUser: 0  
      runAsGroup: 0
    ports:
    - containerPort: 8888
      name: http
      protocol: TCP
    env:
    - name: JUPYTER_ENABLE_LAB
      value: "yes"
    - name: JUPYTER_TOKEN
      value: "pass"
    volumeMounts:
    - name: hpc-shared-volume
      mountPath: /data/hpc
    - name: hpc-shared-volume
      mountPath: /share
      subPath: share
    resources:
      requests:
        cpu: "1"
        memory: "2Gi"
      limits:
        cpu: "2"
        memory: "4Gi"
    livenessProbe:
      httpGet:
        path: /lab
        port: 8888
      initialDelaySeconds: 5
      periodSeconds: 5
    readinessProbe:
      httpGet:
        path: /lab
        port: 8888
      initialDelaySeconds: 5
      periodSeconds: 5
      
  volumes:
  # HPC共享网盘
  - name: hpc-shared-volume
    persistentVolumeClaim:
      claimName: hpc-shared-pvc
```

### 访问Pod

使用`Port Forward`：

```bash
kubectl port-forward --address 0.0.0.0 -n jupyter-system pod/jupyterlab-qiangguo03 8888:8888
```

然后访问 http://localhost:8888
