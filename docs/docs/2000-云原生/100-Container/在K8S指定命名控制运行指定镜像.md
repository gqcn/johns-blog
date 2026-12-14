---
slug: "/cloud-native/kubernetes-namespace-deployment"
title: "在K8S指定命名控制运行指定镜像"
hide_title: true
keywords: ["Kubernetes", "K8S", "命名空间", "镜像部署", "容器编排", "运维管理"]
description: "详细说明如何在 Kubernetes 集群中指定命名空间部署和运行特定的容器镜像"
date: "2024-04-12"
last_update:
  date: "2024-06-29"
---

```bash
kubectl run -n khaos devops --image=loads/devops:1.0 bash -it
```

```bash
kubectl run -n khaos devops --image=loads/devops:1.0 --image-pull-policy=Always bash -it
```