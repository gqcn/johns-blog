---
title: "三、规模扩展：千卡高速网络、并行存储与物理交付"
url: "https://johng.cn/ai/thousand-gpu-cluster/scale-out-infrastructure"
markdown_url: "https://johng.cn/ai/thousand-gpu-cluster/scale-out-infrastructure.md"
type: "doc"
section: "AI技术"
category: "AI技术 / 技术专栏 / AI Infra千卡集群实战 / 三、规模扩展：千卡高速网络、并行存储与物理交付"
column: "专栏：AI Infra 千卡集群实战"
published: "2026-11-30"
updated: "2026-11-30"
description: "单机八卡潜能释放后，跨出机箱迈向百机千卡集群会立刻遭遇跨机通信阻塞、数据供给断流与高密机房交付挑战。立足跨节点规模扩展工程视角，围绕高速无损参数网络、高吞吐存储与裸金属准入体系层层推进，夯实千卡智算集群的物理互联底座。"
keywords: ["千卡集群实战", "规模扩展", "跨机互联", "高速无损网络", "RDMA通信", "InfiniBand", "RoCEv2", "四网物理隔离", "Spine-Leaf胖树", "Rail轨道优化", "DCQCN拥塞控制", "子网管理器", "高性能存储", "裸金属交付", "千卡智算中心", "AI基础设施"]
---

# 三、规模扩展：千卡高速网络、并行存储与物理交付

## 栏目定位与阅读引导

在[单机基石](https://johng.cn/ai/thousand-gpu-cluster/single-node-foundation)栏目中，我们已经自底向上吃透了单颗加速卡微架构、驱动与`CUDA`运行时、八卡服务器内部的`NUMA / PCIe / NVSwitch`拓扑，以及`GPUDirect`零拷贝与`NCCL`集合通信引擎。至此，单台八卡智算服务器内部的算力与互联潜能已被彻底唤醒。

然而，单台八卡服务器终究装不下千亿至万亿参数大模型的全量训练与高并发分布式推理。当我们将上百台八卡服务器通过数千根高速光缆连接在一起、向**百机千卡级智算集群**横向扩展（`Scale-Out`）时，工程主战场瞬间从机箱内部转移到了机柜之间：

- 单节点内靠`NVSwitch`可坐享`900 ~ 1,800 GB/s`无阻塞互联，一旦跨出机箱，如何借助`RDMA`绕开缓慢的操作系统内核协议栈，把`400Gb/s`乃至`800Gb/s`跨机网卡延迟压进微秒级？
- 面对`InfiniBand`与`RoCEv2`两条主流技术路线，底层流控与转发机制究竟有何本质差异？上千张网卡与数十台高密交换机又该如何规划无阻塞拓扑并消除多打一拥塞丢包？
- 如何将高速参数网络、高吞吐数据供给与高密机房物理基础设施协同配平，确保百台裸金属服务器稳健达到生产准入基线？

本章聚焦**从单台八卡节点迈向百机千卡物理集群的横向扩展工程**，沿着由点及面、原理与实操并重的脉络，逐一攻克跨机高速互联与物理集群建设的核心难题。

:::tip 阅读建议
本章所有涉及宿主机配置、驱动工具链与基准压测的实战操作，均统一以**`Ubuntu 26.04 LTS`**裸金属智算节点为标准环境，并提供可直接复用的命令、配置与排障判据。若对`PCIe Switch`就近配对或`GPUDirect RDMA`显存直通概念尚不熟悉，建议先回顾[单机基石](https://johng.cn/ai/thousand-gpu-cluster/single-node-foundation)栏目对齐前置知识。
:::

## 栏目目录

## 目录导航

### 3.1 RDMA通信原理与千卡无损组网

- [3.1 RDMA通信原理与千卡无损组网](https://johng.cn/ai/thousand-gpu-cluster/scale-out-infrastructure/rdma-and-lossless-network.md)：百机千卡分布式训推对跨节点微秒级延迟与零丢包吞吐极为苛刻，传统内核协议栈与普通有损以太网极易触发算力空等。聚焦AI Infra软件视角，先吃透RDMA双通道、同轨无损架构与端网契约，再贯通驱动、编址、验收与双路线运维实战。
- [12 | RDMA通信原理与千卡无损网络架构：Verbs双通道、路线选型、同轨组网与拥塞治理](https://johng.cn/ai/thousand-gpu-cluster/rdma-principles-and-lossless-network-architecture.md)：跨机分布式训推中，传统内核网络栈难以喂饱高速网卡，千卡同步通信更易遭遇多打一突发拥塞与选路撞车掉速。立足软件建设与调优视角，循序拆解内核旁路与双通道模型、两大网络路线运维差异、同轨组网宿主机规则及端网无损协同契约。
- [13 | 千卡RDMA网络软件配置与运维实战：DOCA-OFED、多网卡基线、无损QoS对齐及IB子网管理](https://johng.cn/ai/thousand-gpu-cluster/rdma-software-configuration-qos-and-subnet-ops-practice.md)：物理交换机与光纤上架连通后，驱动漂移、多网卡错轨串扰、端网QoS失配及子网管理缺位仍会导致千卡通信丢包降速。基于Ubuntu 26.04贯通DOCA-OFED部署、四平面编址、链路验收、RoCEv2无损对齐及IB子网运维。

### 3.2 高性能并行存储与分级缓存

- [3.2 高性能并行存储与分级缓存](https://johng.cn/ai/thousand-gpu-cluster/scale-out-infrastructure/parallel-storage-and-tiered-cache.md)：高速参数网就绪后，亿级小文件检索、千卡TB级检查点突发写与百GB权重并发拉取极易拖慢算力利用率。聚焦训推I/O画像，横向对比Lustre、3FS及XSKY等商业全栈存储方案，并落地客户端调优、GDS直通与本地NVMe缓存实战。
- [14 | AI训推存储I/O画像与高性能分布式存储选型：从Lustre、3FS到XSKY商业全栈方案](https://johng.cn/ai/thousand-gpu-cluster/ai-storage-io-profile-and-parallel-fs-architecture.md)：千卡训推面临亿级小文件元数据风暴、TB级检查点突发写阻塞与百GB权重并发拉取难题，传统NAS与通用存储难以招架。量化拆解四类I/O画像，对比Lustre与3FS开源架构，并深入解析XSKY星飞等商业全栈存储架构与选型边界。
- [15 | 并行存储客户端调优与节点本地NVMe分布式缓存实战](https://johng.cn/ai/thousand-gpu-cluster/parallel-storage-client-tuning-gds-and-nvme-cache-practice.md)：高性能存储上架后，客户端默认限流、GDS静默回退与跨网重复拉取热数据仍会严重拖慢千卡I/O效率。基于Ubuntu 26.04实操本地NVMe条带化、MeshFS与Lustre挂载调优、GDS验收及分布式缓存加速。

### 3.3 机房工程落地与裸金属准入验收

- [3.3 机房工程落地与裸金属准入验收](https://johng.cn/ai/thousand-gpu-cluster/scale-out-infrastructure/bare-metal-provisioning-and-acceptance.md)：百台八卡服务器完成机柜上架与水电光纤连通后，手工装机配置漂移、硬件早期失效与隐性慢节点会直接拖垮千卡训练。聚焦裸金属自动化交付选型、BMC带外管控与Ubuntu基线固化，并落地DCGM烤机、二分法对筛与NCCL全栈验收SOP。
- [16 | 千卡裸金属批量交付架构选型与无人值守装机实战：BMC管控、主流方案对比与系统基线固化](https://johng.cn/ai/thousand-gpu-cluster/bare-metal-provisioning-architecture-and-os-baseline-practice.md)：百台八卡裸金属节点上架后，人工装机改BIOS极易制造配置不一的雪花服务器并诱发通信降级。结合BMC硬件机理横向对比PXE、MAAS/Ironic与BCM三大架构，基于Ubuntu 26.04实操无人值守装机与Ansible基线固化。
- [17 | 千卡裸金属准入烤机与全栈压测验收SOP：DCGM四级诊断、二分法排障与NCCL集合通信压测](https://johng.cn/ai/thousand-gpu-cluster/bare-metal-burn-in-dcgm-and-nccl-acceptance-sop.md)：百台节点装妥系统亮灯在线后，隐性硬件早期失效、液冷贴合不良降频与光口微尘误码仍会通过同步木桶效应拖垮千卡训练。基于Ubuntu 26.04落地DCGM四级烤机、二分法秒级对筛与千卡NCCL矩阵压测准入SOP。
