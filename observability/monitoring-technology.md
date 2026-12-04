---
title: "监控技术"
url: "https://johng.cn/observability/monitoring-technology"
markdown_url: "https://johng.cn/observability/monitoring-technology.md"
type: "doc"
section: "可观测性"
category: "可观测性 / 监控技术"
published: "2026-09-18"
updated: "2026-09-18"
description: "介绍云原生监控体系的核心技术栈，涵盖 Prometheus 生态、Kubernetes 指标采集、eBPF 可观测等关键领域"
keywords: ["监控技术", "Prometheus", "Node Exporter", "cAdvisor", "kube-state-metrics", "Grafana", "可观测性", "Kubernetes"]
---

# 监控技术

## 目录导航

### Prometheus

- [Prometheus: 查询函数](https://johng.cn/observability/prometheus-query-functions.md)：详细介绍Prometheus的完整查询函数列表及其用法，包括数学函数、时间函数、聚合函数、直方图函数等，以及Grafana中查询Prometheus数据时的特有变量和函数。
- [Prometheus: rate与irate](https://johng.cn/observability/prometheus-rate-irate.md)：深入解析 Prometheus 中 rate 和 irate 函数的区别和使用场景，帮助用户更好地理解和选择合适的指标计算方法
- [Prometheus: 常用告警PromeQL](https://johng.cn/observability/prometheus-alert-rules.md)：总结 Prometheus 常用的告警规则和 PromQL 查询语句，帮助运维人员快速配置和管理监控告警

### cAdvisor

- [Cadvisor working set bytes与linux oom killer](https://johng.cn/observability/cadvisor-working-set-bytes-oom-killer.md)：探讨 Cadvisor 中 working set bytes 的概念以及其与 Linux OOM killer 的关系，帮助用户理解容器内存监控和管理机制
- [从kubelet获取cadvisor指标偶现丢失container*相关指标](https://johng.cn/observability/kubelet-cadvisor-metrics-missing.md)：分析从 Kubelet 获取 cAdvisor 指标时偶现丢失容器相关指标的原因和解决方案，提供监控数据采集问题的排查思路
- [如何从kubelet拉取cadvisor指标](https://johng.cn/observability/kubelet-cadvisor-metrics-collection.md)：详细介绍如何从 Kubelet 获取 cAdvisor 的容器监控指标，包括配置方法、采集步骤和最佳实践

- [LoongCollector：新一代高性能可观测数据采集器](https://johng.cn/observability/loongcollector.md)：本文详细介绍 LoongCollector——阿里巴巴开源的新一代高性能可观测数据采集器。内容涵盖 LoongCollector 的诞生背景、核心特性、整体架构设计、各类插件（输入、处理、聚合、输出）的功能说明，以及日志采集、容器标准输出、正则解析、Kafka 输出等典型使用示例，帮助读者快速理解并上手这款兼具极致性能与灵活可编程性的 All-in-One 采集 Agent。
- [Grafana Alloy：统一可观测性数据采集器](https://johng.cn/observability/grafana-alloy.md)：全面介绍 Grafana Alloy 开源遥测数据采集器：涵盖其设计背景与核心优势、基于有向无环图的组件化架构、Alloy 配置语言语法、集群与高可用机制、模块化复用能力，以及在 Docker、Kubernetes 等环境下的安装与配置实践，帮助读者系统理解并快速上手这款统一的可观测性数据采集工具。
- [Node Exporter：节点监控指标与 Label 说明](https://johng.cn/observability/node-exporter-metrics.md)：系统介绍 Node Exporter 常用主机指标，覆盖 CPU、磁盘、文件系统、内存、网络、InfiniBand、Ethtool、Textfile、电源、温控和采集器自身指标，并逐项说明指标 Label。
- [cAdvisor：容器资源指标与 Label 说明](https://johng.cn/observability/cadvisor-metrics.md)：系统介绍 cAdvisor 暴露的容器 CPU、内存、文件系统、网络、进程、规格和机器级资源指标，并逐项说明指标 Label。
- [kube-state-metrics：Kubernetes 对象状态指标与 Label 说明](https://johng.cn/observability/kube-state-metrics.md)：系统介绍 kube-state-metrics 的 Node、PV、PVC、Pod、容器和 Pod 状态指标，并逐项说明所有可确认 Label。
- [Volcano Job：作业调度指标与 ACS 封装说明](https://johng.cn/observability/volcano-job-metrics.md)：本文基于 Volcano 和 acs 项目源码，系统梳理 Volcano Job 在调度器、控制器和 acs 业务层暴露或封装的指标，包括作业调度耗时、调度起止时间、未调度任务数、作业重试次数、完成和失败计数、作业公平性份额、Pod 创建延迟以及 acs 任务列表中的状态、资源请求和业务归属字段，并说明每个指标的 Label、触发路径和使用注意事项。
- [Kubernetes 内部组件指标：API Server、Kubelet 与运行时 Label 说明](https://johng.cn/observability/kubernetes-internal-metrics.md)：系统介绍 Kubernetes 内部组件常见指标，覆盖 API Server、认证授权、Kubelet、client-go、Go 运行时、进程和 workqueue，并逐项说明指标 Label。
- [Node Problem Detector：Kubernetes 节点问题检测与上报](https://johng.cn/observability/node-problem-detector.md)：本文详细介绍 Node Problem Detector（NPD）—— Kubernetes 官方提供的节点问题检测守护进程。内容涵盖 NPD 的背景与设计目标、核心架构（Problem Daemon 与 Exporter）、系统日志监控、系统状态监控、自定义插件监控及健康检查器四类问题守护进程的配置格式与使用方式，并通过完整的 DaemonSet 部署示例和 ConfigMap 配置演示，帮助读者快速在 Kubernetes 集群中部署和使用 NPD，实现节点级异常的自动上报与可见化。
- [Linux中进程内存及cgroup内存统计差异](https://johng.cn/observability/linux-memory-cgroup-statistics.md)：深入分析 Linux 系统中进程内存和 cgroup 内存统计的差异，帮助用户理解容器环境下的内存管理和监控
- [OpenTelemetry Metrics介绍](https://johng.cn/observability/opentelemetry-metrics-introduction.md)：详细介绍 OpenTelemetry Metrics 的核心概念、实现原理和最佳实践，帮助开发者更好地理解和使用 OpenTelemetry 进行应用监控
- [eBPF学习资料](https://johng.cn/observability/ebpf-learning-guide.md)：系统性介绍 eBPF 技术的基本概念、工作原理和实践应用，帮助开发者掌握这一强大的内核观测和性能分析工具
