---
title: "数据库与中间件"
url: "https://johng.cn/database-and-middleware"
markdown_url: "https://johng.cn/database-and-middleware.md"
type: "doc"
section: "数据库与中间件"
category: "数据库与中间件"
published: "2026-09-18"
updated: "2026-09-18"
description: "详细介绍数据库与中间件相关的技术知识，包括数据库设计、数据库优化、数据库管理、中间件原理、缓存系统、分布式存储等内容"
keywords: ["数据库", "数据库技术", "数据库设计", "数据库优化", "数据库管理", "中间件", "缓存系统", "分布式存储"]
---

# 数据库与中间件

## 目录导航

### MySQL

- [MySQL InnoDB存储引擎对MVCC的实现](https://johng.cn/database-and-middleware/mysql-innodb-mvcc.md)：深入解析 MySQL InnoDB 存储引擎中 MVCC（多版本并发控制）的实现原理和机制
- [MySQL事务并发控制和隔离级别](https://johng.cn/database-and-middleware/mysql-transaction-isolation.md)：详细介绍 MySQL 事务的并发控制机制和不同隔离级别的特性及应用场景
- [MySQL锁机制](https://johng.cn/database-and-middleware/mysql-lock-mechanism.md)：深入分析 MySQL 数据库中的各种锁机制，包括表锁、行锁的实现原理和使用场景
- [常见MySQL索引失效场景](https://johng.cn/database-and-middleware/mysql-index-failure-scenarios.md)：详细分析 MySQL 中常见的索引失效场景及其解决方案，帮助开发者优化数据库查询性能
- [浅谈 MySQL binlog 主从同步](https://johng.cn/database-and-middleware/mysql-binlog-replication.md)：深入讲解 MySQL binlog 主从同步的原理、配置方法和常见问题处理

### Redis

- [Redis 为什么用跳表实现有序集合](https://johng.cn/database-and-middleware/redis-skiplist-sorted-set.md)：深入分析 Redis 选择跳表实现有序集合的原因，以及跳表在性能和实现上的优势
- [Redis哨兵机制](https://johng.cn/database-and-middleware/redis-sentinel.md)：详细介绍 Redis Sentinel 哨兵机制的工作原理、配置方法和高可用性保障
- [Redis缓存常见问题](https://johng.cn/database-and-middleware/redis-cache-issues.md)：探讨 Redis 缓存使用中的常见问题及其解决方案，包括缓存穿透、击穿、雪崩等问题的分析和处理
- [Redis Stream简介](https://johng.cn/database-and-middleware/redis-stream.md)：介绍 Redis Stream 的基本概念、特性和使用场景，探讨其在消息队列和实时数据处理中的应用

### Etcd

- [etcd脑裂处理办法](https://johng.cn/database-and-middleware/etcd-split-brain-handling.md)：详细介绍etcd集群中脑裂现象的原因、预防措施和处理方法，包括网络分区、节点失联等场景的解决方案
- [etcd读请求执行流程分析](https://johng.cn/database-and-middleware/etcd-read-request-flow.md)：深入分析etcd读请求的执行流程，包括请求处理、数据读取和响应过程的详细解析
- [分布式系统的Raft算法](https://johng.cn/database-and-middleware/distributed-system-raft.md)：深入探讨分布式系统中Raft算法的原理、实现机制和应用场景，包括领导者选举、日志复制等核心特性

- [数据库三大范式与反三范式](https://johng.cn/database-and-middleware/database-normalization.md)：详细介绍数据库三大范式的概念、原则和应用，以及反三范式在实际场景中的优化策略
