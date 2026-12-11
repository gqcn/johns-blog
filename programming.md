---
title: "开发语言"
url: "https://johng.cn/programming"
markdown_url: "https://johng.cn/programming.md"
type: "doc"
section: "开发语言"
category: "开发语言"
published: "2026-09-18"
updated: "2026-09-18"
description: "深入探讨各种编程语言的特性、最佳实践和应用场景，主要聚焦于 Go 语言的开发实践"
keywords: ["编程语言", "Golang", "后端开发", "语言特性", "技术栈", "开发工具"]
---

# 开发语言

## 目录导航

### Golang

- [Goroutine调度器](https://johng.cn/programming/goroutine-scheduler.md)：深入解析 Go 语言的 Goroutine 调度器原理，包括 GMP 模型、调度策略、上下文切换等核心机制
- [Golang Mutex 原理解析](https://johng.cn/programming/golang-mutex-principle.md)：深入分析 Go 语言 Mutex 互斥锁的实现原理，包括加锁解锁机制、自旋锁、饥饿模式等核心概念
- [Golang知识点回顾梳理](https://johng.cn/programming/golang-knowledge-review.md)：系统性回顾和梳理 Go 语言的重要知识点，包括并发编程、性能优化、底层原理等核心内容
- [Golang开发中的一些技巧](https://johng.cn/programming/golang-development-tips.md)：总结 Go 语言开发中的实用技巧和最佳实践，包括命名规范、代码规范等开发经验
- [Goland设置json标签自动生成格式为驼峰](https://johng.cn/programming/goland-json-tag-camelcase.md)：教你如何在 Goland IDE 中配置 JSON 标签的自动生成格式，使其遵循驼峰命名规范
- [go test 禁用缓存](https://johng.cn/programming/go-test-disable-cache.md)：详细说明如何禁用 go test 的缓存功能，包括使用 -count=1 标志和其他相关测试技巧
- [Golang正则规则](https://johng.cn/programming/golang-regex-rules.md)：介绍 Go 语言使用的 re2 正则表达式规则，包括语法、用法和注意事项
- [Golang程序在Kubernetes下的资源控制](https://johng.cn/programming/golang-kubernetes-resource-control.md)：详细说明 Go 语言程序在 Kubernetes 环境下的资源控制机制，包括 GOMAXPROCS 设置、资源限制和最佳实践
- [unexpected fault address 0x0 fatal error: fault signal SIGSEGV: segmentation violation](https://johng.cn/programming/golang-sigsegv-error.md)：分析 Go 程序中的段错误（SIGSEGV）问题，包括可能的原因、问题定位和解决方案
- [GODEBUG配置GC跟踪介绍](https://johng.cn/programming/godebug-gc-trace.md)：详细说明如何使用 GODEBUG 环境变量进行 Go 程序的 GC 跟踪和分析，包括 gctrace 输出格式解析
- [一个Golang程序内存占用问题排查优化（复盘）](https://johng.cn/programming/golang-memory-optimization-case.md)：详细记录一个 Go 语言程序的内存占用问题排查和优化过程，包括使用 PProf 进行分析、问题定位和解决方案
- [使用goland remote debug远程调试](https://johng.cn/programming/goland-remote-debug.md)：详细说明如何使用 Goland IDE 的 Remote Debug 功能进行远程调试，包括 dlv 工具的安装和配置过程
- [使用Go语言开发WebAssembly](https://johng.cn/programming/golang-webassembly.md)：全面介绍 WebAssembly（WASM）技术的核心概念、设计目标与显著优势，深入讲解 Go 语言对 WASM 的支持历史与现状，包括 js/wasm 和 wasip1 两种编译目标，并通过详细的代码示例演示如何使用 Go 开发 WASM 模块、与 JavaScript 互操作、在服务器端通过 WASI 运行 Go 程序，以及如何在 Go HTTP 服务中通过 Wazero 加载并调用 WASM 模块，同时说明宿主与 WASM 模块之间的内存隔离、类型限制、并发安全及沙箱访问控制等关键约束。
