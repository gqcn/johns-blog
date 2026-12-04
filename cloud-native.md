---
title: "云原生"
url: "https://johng.cn/cloud-native"
markdown_url: "https://johng.cn/cloud-native.md"
type: "doc"
section: "云原生"
category: "云原生"
published: "2026-09-18"
updated: "2026-09-18"
description: "深入探讨容器技术、容器编排、容器运行时等云原生技术，主要聚焦于 Docker 和 Kubernetes 的使用和实践"
keywords: ["容器技术", "Docker", "Kubernetes", "Containerd", "容器编排", "容器运行时", "云原生"]
---

# 云原生

## 目录导航

### Container

- [解决非root用户没有权限运行docker命令的问题](https://johng.cn/cloud-native/docker-permission-issue.md)：解决非root用户没有权限运行docker命令的问题，包括添加用户到docker组的方法
- [容器化下的GOMAXPROCS问题](https://johng.cn/cloud-native/container-gomaxprocs-issue.md)：探讨在容器化环境下 Go 程序 GOMAXPROCS 设置的问题及其对性能的影响
- [通过exec指令指定容器root进程](https://johng.cn/cloud-native/specify-root-process-using-exec.md)：详细介绍容器中root进程的重要性，以及如何通过exec指令正确指定容器root进程，避免信号处理和僵尸进程问题
- [在K8S指定命名控制运行指定镜像](https://johng.cn/cloud-native/kubernetes-namespace-deployment.md)：详细说明如何在 Kubernetes 集群中指定命名空间部署和运行特定的容器镜像
- [Docker和Containerd常用命令对比](https://johng.cn/cloud-native/docker-containerd-commands.md)：详细对比 Docker、Containerd (crictl) 和 ctr 的常用命令，帮助用户在不同容器运行时环境下进行容器操作和管理
- [Docker跨平台镜像构建](https://johng.cn/cloud-native/docker-cross-platform-build.md)：详细介绍如何使用Docker buildx工具在单台机器上构建支持多种CPU架构的容器镜像，包括安装docker-buildx插件、创建并配置docker-container驱动的构建器、执行跨平台构建并将镜像推送至镜像仓库等完整操作流程，适用于需要同时支持amd64与arm64架构的业务场景。
- [Docker删除无用的Image](https://johng.cn/cloud-native/docker-image-cleanup.md)：介绍如何有效清理和管理Docker系统中的无用镜像，优化系统存储空间
- [Ubuntu下安装Docker官方版支持docker-compose命令](https://johng.cn/cloud-native/ubuntu-install-docker-engine-with-compose.md)：详细介绍在Ubuntu系统下通过Docker官方apt仓库安装Docker Engine的完整流程，解决使用社区版docker.io无法使用docker compose子命令的问题。内容涵盖问题根因分析、卸载旧版本、配置GPG密钥与官方apt源、安装docker-compose-plugin插件、验证安装结果、配置非root用户权限以及卸载方法，帮助用户在Ubuntu环境下实现完整的容器编排管理能力。

### Kubernetes

- [Kubernetes常用命令](https://johng.cn/cloud-native/kubernetes-common-commands.md)：详细介绍 Kubernetes 常用命令的使用方法，包括 create、edit、scale、port-forward 等关键操作的实践指南
- [Kubernetes krew常用插件](https://johng.cn/cloud-native/kubernetes-krew-plugins.md)：详细介绍Kubernetes krew插件管理器的安装使用，以及ns、ctx、stern、view-allocations、tree、node-shell、images等常用插件的功能特性和使用示例，提高Kubernetes运维效率的必备工具集合。
- [Kubernetes kustomize](https://johng.cn/cloud-native/kubernetes-kustomize.md)：探索 Kubernetes Kustomize 工具的使用方法，学习如何通过声明式配置管理 Kubernetes 资源
- [Kubernetes生成Bearer Token](https://johng.cn/cloud-native/kubernetes-generate-bearer-token.md)：详细介绍如何从现有的admin权限kubeconfig文件生成可用于Bearer Token验证的内容。包括创建ServiceAccount、绑定RBAC权限、提取Token、生成新kubeconfig文件等完整流程，以及使用curl和kubectl进行验证的方法。
- [Kubernetes审计日志开启与查看](https://johng.cn/cloud-native/kubernetes-audit-log.md)：详细介绍Kubernetes审计日志的背景、用途、开启方法和查看方式。包括审计策略配置、kube-apiserver参数设置、日志后端选择、审计事件格式解析等内容，帮助追踪资源删除等异常操作，提升集群安全性和可追溯性。
- [Kubernetes Informer及client-go资料](https://johng.cn/cloud-native/kubernetes-informer-client-go.md)：深入分析 Kubernetes Informer 机制和 client-go 库的实现原理，包括 List-Watch、Reflector 等核心组件的详细解析
- [Kubernetes Aggregation APIServer](https://johng.cn/cloud-native/kubernetes-aggregation-apiserver.md)：详细说明 Kubernetes Aggregation APIServer 的原理和实现方法，包括如何创建和配置扩展 API
- [Kubernetes CRD, Controller, Operator](https://johng.cn/cloud-native/kubernetes-crd-controller-operator.md)：详细介绍 Kubernetes 中的 CRD、Controller 和 Operator 概念，以及如何使用 KubeBuilder 开发自定义资源控制器
- [Kubernetes Scheduler Framework](https://johng.cn/cloud-native/kubernetes-scheduler-framework.md)：深入解析 Kubernetes Scheduler Framework 的架构和实现原理，包括如何开发自定义调度插件
- [Kubernetes 常见问题](https://johng.cn/cloud-native/kubernetes-common-issues.md)：总结和解决 Kubernetes 中的常见问题，包括 namespace 删除失败、Pod 状态异常等问题的解决方案
- [Pod stuck in ContainerCreating/Terminating](https://johng.cn/cloud-native/kubernetes-pod-stuck-issues.md)：分析和解决 Kubernetes Pod 卡在 ContainerCreating 或 Terminating 状态的问题，包括问题排查和解决方案
- [Kubelet驱逐Pod详细流程](https://johng.cn/cloud-native/kubernetes-kubelet-pod-eviction-process.md)：深入解析Kubernetes中kubelet的Pod驱逐机制，包括驱逐信号、阈值配置、QoS级别分类、驱逐优先级逻辑等。详细说明requests和limits配置对驱逐顺序的影响，以及内存、磁盘、PID等不同资源压力下的驱逐策略。结合源码分析驱逐流程的具体实现。
- [Kubernetes Device Plugin](https://johng.cn/cloud-native/kubernetes-device-plugin.md)：本文详细介绍了Kubernetes中的Device Plugin机制，包括其工作原理和实现方法。通过Device Plugin，Kubernetes可以感知和管理GPU等特殊硬件资源，使容器能够像使用CPU和内存一样使用这些资源，特别适用于AI和高性能计算场景。
- [Kubernetes NetworkPolicy](https://johng.cn/cloud-native/kubernetes-network-policy.md)：详解Kubernetes NetworkPolicy的功能、配置方法、常见用法及业务场景实践。
- [Kubernetes RuntimeClass](https://johng.cn/cloud-native/kubernetes-runtimeclass.md)：深入解析Kubernetes RuntimeClass机制，介绍如何使用RuntimeClass为不同的Pod选择不同的容器运行时。详细讲解containerd、runc、Kata Containers、Firecracker等容器运行时的概念和关系，以及如何配置和使用RuntimeClass实现安全隔离和多租户场景。
- [Kubernetes PVC持久化存储](https://johng.cn/cloud-native/kubernetes-pvc-persistent-volume.md)：深入解析Kubernetes持久化存储机制PVC（PersistentVolumeClaim）和PV（PersistentVolume）的完整使用指南。详细讲解PVC的概念、生命周期、访问模式以及与Pod的关系。涵盖网络存储协议NFS、CIFS、iSCSI的配置方法和使用示例，展示如何在Kubernetes中挂载网盘。介绍StorageClass动态存储供应的实现原理和配置方案，提供Deployment和StatefulSet使用PVC的完整示例。适用于需要数据持久化、有状态应用部署的场景，助力实现灵活的存储管理和数据保护。
- [Kubernetes CPU&NUMA亲和性调度](https://johng.cn/cloud-native/kubernetes-cpu-numa-affinity.md)：深入解析Kubernetes中CPU和NUMA亲和性调度的完整实现方案。详细讲解Topology Manager、CPU Manager、Memory Manager和Device Manager四大核心组件的工作原理、配置方法和协同机制。涵盖kubelet完整配置示例、策略选项详解、NVIDIA GPU设备插件的NUMA感知功能、多种拓扑管理策略对比，以及实际测试案例和故障排查指南。适用于AI训练、推理等对CPU-GPU-内存局部性要求高的工作负载，助力性能优化和资源高效利用。
- [Node Feature Discovery](https://johng.cn/cloud-native/kubernetes-node-feature-discovery.md)：深入介绍Kubernetes Node Feature Discovery（NFD）机制，包括其核心概念、工作原理和使用方法。NFD能够自动检测节点的硬件特性和系统配置，并将其转换为节点标签，帮助实现硬件感知的Pod调度。本文详细讲解NFD的架构组件、NodeFeatureRule的配置和使用、应用场景以及最佳实践，助力构建智能化的异构Kubernetes集群。
- [NodeFeatureRule配置使用](https://johng.cn/cloud-native/kubernetes-node-feature-discovery-nodefeaturerule.md)：深入剖析Kubernetes Node Feature Discovery中的NodeFeatureRule自定义资源，详细介绍其工作原理、配置结构和使用方法。本文涵盖NodeFeatureRule的核心字段说明、所有可用的特性类型、匹配操作符、模板语法以及丰富的实战示例，帮助用户掌握如何通过规则引擎实现灵活的节点标签管理和硬件感知调度。

### Argo Workflow

- [Argo Workflow介绍](https://johng.cn/cloud-native/argo-workflow-introduction.md)：介绍 Argo Workflow 的基本概念、核心特性和使用场景，帮助读者理解这个基于 Kubernetes 的工作流引擎
- [Argo Workflow源码解析](https://johng.cn/cloud-native/argo-workflow-source-code.md)：深入分析 Argo Workflow 的源代码实现，探讨其核心组件、工作流程和关键功能的技术细节
- [Argo Workflow的流程数据是如何实现上下文传递的](https://johng.cn/cloud-native/argo-workflow-context-passing.md)：深入分析 Argo Workflow 中的数据流转机制，包括 Parameters 和 Artifacts 两种主要的上下文传递方式及其实现原理
- [Argo Workflow及Template数据是如何存储的](https://johng.cn/cloud-native/argo-workflow-template-storage.md)：探讨 Argo Workflow 中的模板数据存储机制，包括模板定义的持久化方式和状态数据的管理策略
- [Argo Workflow的GC策略，什么时候会去清理Pod](https://johng.cn/cloud-native/argo-workflow-gc-policy.md)：详细说明 Argo Workflow 的垃圾回收策略，包括 Pod 的生命周期管理、清理时机和相关配置参数的解析
- [Argo Workflow开发环境搭建](https://johng.cn/cloud-native/argo-workflow-development-setup.md)：详细介绍如何搭建 Argo Workflow 的本地开发环境，包括必要的工具安装、配置步骤和开发调试指南

### Volcano

- [Volcano基本介绍](https://johng.cn/cloud-native/volcano-introduction.md)：Volcano是基于Kubernetes的高性能批处理系统，为机器学习、深度学习等大数据应用提供高级调度功能。
- [Volcano安装测试](https://johng.cn/cloud-native/volcano-installation-testing.md)：本文介绍如何在Kubernetes集群上使用Helm安装Volcano批处理调度系统，并通过创建Volcano Job进行测试验证，确保调度功能正常运行。
- [Volcano启动参数](https://johng.cn/cloud-native/volcano-startup-parameters.md)：详细介绍Volcano调度系统中scheduler、controller-manager和admission三个核心组件的所有启动参数，包括参数名称、类型、默认值和说明，帮助用户正确配置和部署Volcano组件。
- [Volcano使用示例](https://johng.cn/cloud-native/volcano-examples.md)：本文提供了Volcano在Kubernetes中的实际使用示例，包括Pod和Deployment如何使用队列进行调度，以及Gang调度的配置和使用方法，帮助用户快速上手Volcano调度器。
- [Volcano常用注解](https://johng.cn/cloud-native/volcano-annotations.md)：本文详细介绍了Volcano提供的各种注解（Annotations）及其在Pod和PodGroup资源上的应用，包括队列指定、资源预留、最小可用数量、优先级设置、QoS等级、SLA保障和资源组管理等，并提供了实际使用示例和最佳实践。
- [Volcano调度器配置](https://johng.cn/cloud-native/volcano-scheduler-config.md)：本文详细介绍了Volcano调度器的插件配置格式，包括volcano-scheduler.conf的整体结构、PluginOption配置项的作用和使用方法，以及各个插件的Arguments参数配置示例，为Volcano调度器配置提供完整的技术参考。
- [Volcano Queue详解](https://johng.cn/cloud-native/volcano-queue.md)：深入解析Volcano Queue的核心功能与配置方法，包括三级资源管理机制(capability/deserved/guarantee)、优先级与权重策略、队列状态控制、资源抢占机制、层级队列结构、节点组亲和性配置等高级特性。详细介绍capacity和proportion两种插件的资源分配策略，帮助用户构建高效的多租户资源管理体系。
- [Volcano Job详解](https://johng.cn/cloud-native/volcano-job-task-podgroup-pod.md)：深入解析Volcano Job的核心特性与使用方法，包括批量调度机制、Job状态管理、重试策略配置、任务依赖关系等高级功能。详细介绍minAvailable参数实现的Gang Scheduling、灵活的重试机制以及基于DAG的任务依赖，帮助用户构建可靠的分布式计算和机器学习工作负载。
- [Volcano Job Plugin详解](https://johng.cn/cloud-native/volcano-job-plugin.md)：深入解析Volcano Job Plugin的各种插件功能，包括SSH、SVC、Env等基础插件，以及TensorFlow、PyTorch、MPI、Ray等分布式框架插件。详细介绍每个插件的工作原理、配置参数、使用场景和实践示例，帮助用户构建高效的分布式计算和机器学习工作负载。
- [Volcano Queue&Job&Pod资源抢占设计](https://johng.cn/cloud-native/volcano-queue-job-pod-preemption.md)：本文详细介绍了Volcano调度系统中Queue、Job和Pod三个层级的资源抢占设计与实现原理，以及它们之间的优先级关系和抢占机制。
- [Volcano Actions详解](https://johng.cn/cloud-native/volcano-scheduler-actions.md)：深入解析Volcano调度器的6个核心Actions（enqueue、allocate、backfill、preempt、reclaim、shuffle）的工作原理、执行流程和配置方法，涵盖任务入队、资源分配、碎片资源利用、同队列优先级抢占、跨队列资源回收、负载重平衡等关键调度机制，为构建高效的批处理和AI训练调度系统提供完整的技术指南。
- [Volcano Plugins详解](https://johng.cn/cloud-native/volcano-scheduler-plugins.md)：全面解析Volcano调度器的24个核心Plugins（priority、gang、conformance、drf、predicates、proportion、nodeorder、binpack、numaaware、task-topology、sla、tdm、deviceshare、overcommit、pdb、resourcequota、rescheduling、capacity、cdp、extender、nodegroup、usage、network-topology-aware、resource-strategy-fit）的功能特性、工作原理、参数配置和使用场景，涵盖优先级调度、Gang调度、资源公平分配、节点过滤打分、设备共享、时分复用、服务质量保障、网络拓扑感知、资源策略适配等关键调度能力，为构建高效的批处理和AI训练调度系统提供完整的插件配置指南。
- [Volcano Actions&Plugins](https://johng.cn/cloud-native/volcano-actions-plugins.md)：深入解析Volcano调度器的Actions和Plugins机制，包括调度器配置、各个Action的执行流程、Plugins的作用和配置方法，帮助用户理解Volcano调度器的核心架构和工作原理。
- [Volcano网络拓扑感知调度](https://johng.cn/cloud-native/volcano-network-topology-scheduling.md)：深入介绍Volcano网络拓扑感知调度特性，包括HyperNode CRD定义、自动发现机制、调度策略以及在多机多卡AI训练场景中的实践应用，帮助优化InfiniBand和NVLINK等高性能网络环境下的任务调度效率。
- [Volcano网络拓扑感知调度测试](https://johng.cn/cloud-native/volcano-network-topology-scheduling-test.md)：通过实际部署Kind集群、创建HyperNode、运行测试任务，真实验证Volcano网络拓扑感知调度能力。包含完整的环境搭建、配置示例、测试用例和结果分析，帮助理解和实践Volcano的网络拓扑调度特性。
- [Volcano网络拓扑感知调度案例](https://johng.cn/cloud-native/volcano-network-topology-scheduling-case.md)：通过PD分离部署场景，详细演示如何使用Volcano网络拓扑感知调度功能，在IB网络环境下优化大模型推理服务的节点选择，降低网络延迟，提升带宽利用率。包含HyperNode配置、节点标签、Prefill和Decode服务部署的完整示例。
- [Volcano Session Plugins方法介绍](https://johng.cn/cloud-native/volcano-session-plugins-fns.md)：本文详细介绍了Volcano调度器框架中Session对象的31个Add*Fn方法，包括排序、调度决策、抢占回收、作业状态检查等各类插件扩展点的作用、使用场景和代码示例，为Volcano插件开发提供完整的技术参考。
- [Volcano调度器支持智算卡Quota改进方案](https://johng.cn/cloud-native/volcano-accelerator-card-quota-improvement.md)：详细介绍Volcano调度器支持智算卡配额管理的改进方案，包括卡维度配额设计、单实例多卡部署配额管控、capacity-card自定义插件实现、节点卡型号自动识别、调度器扩展点设计等核心内容。方案支持GPU、NPU等多种智算卡类型，支持MIG/MPS等GPU Share技术，实现了精确的卡型号级别配额控制，解决了Volcano原生配额管理无法区分不同卡型号的痛点。
- [Volcano跨队列资源抢占驱逐改进设计](https://johng.cn/cloud-native/volcano-cross-queues-reclaim-design.md)：详细阐述Volcano调度器跨队列资源抢占驱逐的改进设计方案,实现在线推理服务与离线训练任务间的智能资源调度,支持潮汐调度和Gang策略,提升GPU资源利用率。
- [Volcano跨队列资源抢占驱逐测试](https://johng.cn/cloud-native/volcano-cross-queues-reclaim-test.md)：本文通过实际测试验证Volcano调度器的reclaim动作在跨队列资源抢占场景下的行为，重点测试在线推理服务和离线训练任务之间的资源抢占策略，包括不同优先级任务的抢占规则、资源回收机制以及使用自定义capacity-card插件实现GPU卡维度配额管理的实践经验。
- [Volcano层级队列配置引发的调度器系统性故障问题](https://johng.cn/cloud-native/volcano-hierarchy-queue-scheduling-issue.md)：详细分析Volcano调度器中层级队列配置不当导致的系统性故障问题，包括capacity插件的工作原理、问题根因分析、源码逻辑梳理以及完整的解决方案。涵盖PodGroup一直处于Pending状态、调度器panic crash等典型故障场景的排查和修复方法。
- [Volcano层级队列使用的一些笔记](https://johng.cn/cloud-native/volcano-hierarchy-queue-notes.md)：基于Volcano源码分析和实践经验总结的层级队列使用笔记，涵盖root队列机制、capacity插件配置、guarantee与capability的区别、层级队列的配置规则、Pod状态与资源计算逻辑、以及常见调度问题的排查方法。

- [Helm常用指令](https://johng.cn/cloud-native/helm.md)：详细介绍Helm的背景、用途、安装配置以及常用指令的使用方法和示例
### Kind

- [Kubernetes Kind基本介绍](https://johng.cn/cloud-native/kubernetes-kind.md)：本文详细介绍了如何使用Kind工具快速搭建Kubernetes本地测试集群，包括Kind的安装配置、基本使用方法以及常见问题解决方案，帮助开发者在本地高效进行Kubernetes应用开发和测试。
- [使用Kind快速创建K8S测试集群](https://johng.cn/cloud-native/kubernetes-kind-quick-usage.md)：本文介绍如何使用Kind（Kubernetes in Docker）快速创建一个包含1个控制平面节点和4个工作节点的本地K8S测试集群，包括集群配置、创建、验证和删除的完整步骤。
- [使用Kubernetes Kind模拟AI算力测试集群](https://johng.cn/cloud-native/kubernettes-kind-mock-ai-test-cluster.md)：本文详细介绍了如何使用Kind工具快速搭建模拟AI算力场景的Kubernetes本地测试集群，并安装Volcano调度器进行资源管理。适用于需要在本地环境中测试AI训练任务调度和资源抢占机制的开发者。
