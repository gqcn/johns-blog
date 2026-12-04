---
title: "在K8S指定命名控制运行指定镜像"
url: "https://johng.cn/cloud-native/kubernetes-namespace-deployment"
markdown_url: "https://johng.cn/cloud-native/kubernetes-namespace-deployment.md"
type: "doc"
section: "云原生"
category: "云原生 / Container"
published: "2026-09-18"
updated: "2026-09-18"
description: "详细说明如何在 Kubernetes 集群中指定命名空间部署和运行特定的容器镜像"
keywords: ["Kubernetes", "K8S", "命名空间", "镜像部署", "容器编排", "运维管理"]
---

# 在K8S指定命名控制运行指定镜像

```bash
kubectl run -n khaos devops --image=loads/devops:1.0 bash -it
```

```bash
kubectl run -n khaos devops --image=loads/devops:1.0 --image-pull-policy=Always bash -it
```
