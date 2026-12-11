---
title: "日常笔记"
url: "https://johng.cn/notes"
markdown_url: "https://johng.cn/notes.md"
type: "doc"
section: "日常笔记"
category: "日常笔记"
published: "2026-09-18"
updated: "2026-09-18"
description: "日常开发中的短笔记，按 Git 与 GitHub、开发工具、开发语言、系统网络等分类整理。"
keywords: ["技术笔记", "开发经验", "问题解决", "Mac配置", "MySQL", "Git", "Kubernetes", "Linux", "Golang", "日常记录"]
---

# 日常笔记

## 目录导航

### Git与GitHub

- [国内服务器经新加坡 SSH 访问 GitHub](https://johng.cn/notes/gz-sg-socks-github.md)：广州腾讯云轻量经新加坡 SSH 动态转发访问 GitHub 的背景、拓扑、落地配置与日常维护说明。只代理 GitHub 相关流量，开机自动拉起。
- [Git Worktree 使用指南](https://johng.cn/notes/git-worktree-guide.md)：详细介绍Git Worktree的概念、使用场景和核心优势，讲解如何创建、管理和删除Worktree，以及如何在VSCode中利用Git Worktree特性提升多分支并行开发效率，并提供实用的命令速查、注意事项与最佳实践，帮助开发者充分发挥Git的能力，告别反复stash/切换分支的烦恼。
- [Github PR代码多人协作](https://johng.cn/notes/github-pr-collaboration.md)：介绍如何在Github上直接修改他人PR分支进行代码协作的技巧
- [Mac安装git completion](https://johng.cn/notes/mac-git-completion-setup.md)：在 Mac 系统上安装和配置 Git 命令自动补全功能的详细教程，包括 Zsh 配置和常见问题解决
- [MacOS使用SSH代理访问GitHub](https://johng.cn/notes/macos-ssh-proxy-github.md)：解决MacOS环境下通过SSH代理访问GitHub超时问题的完整配置方案

### 开发工具

- [Goland Debug无法进入断点位置](https://johng.cn/notes/goland-debug-issue.md)：解决MacOS上Goland Debug功能无法进入断点位置的问题，与XCode缓存有关
- [MacOS下取消JetBrains IDE双击Shift时出现的全局搜索](https://johng.cn/notes/jetbrains-ide-search-settings.md)：介绍如何在MacOS系统下配置JetBrains IDE的全局搜索快捷键，优化开发体验
- [Make 命令教程](https://johng.cn/notes/make-command-tutorial.md)：详细介绍Make命令的使用方法、规则和最佳实践，帮助开发者更好地理解和使用这个强大的构建工具
- [Playwright端到端测试工具详解](https://johng.cn/notes/playwright-e2e-testing.md)：Playwright是由微软开发的现代端到端（E2E）测试框架，支持Chromium、Firefox和WebKit三大主流浏览器，能够在Windows、Linux和macOS平台上稳定运行。它内置自动等待、强大的定位器、丰富的断言库和完善的调试工具，能有效解决传统测试框架中常见的测试不稳定（flaky test）问题。本文详细介绍Playwright的核心概念、安装配置、测试编写方法、调试技巧、测试报告生成以及最佳实践，帮助开发者快速掌握这一强大的自动化测试工具，特别适合AI辅助代码开发场景下的E2E测试实践。
- [VSCode设置Markdown截图文件存放路径](https://johng.cn/notes/vscode-image-path-setting.md)：如何在VSCode中设置Markdown截图文件的自动存放路径，使图片文件更有组织性地保存

### 开发语言

- [遇到一个Golang指针嵌套体复制的BUG](https://johng.cn/notes/golang-nested-pointer-bug.md)：分析和解决 Golang 中遇到的指针嵌套结构体复制导致的空指针异常问题
- [震惊！Golang拷贝100+GB的文件不到1秒，啥情况？](https://johng.cn/notes/golang-copy-100gb-file-in-1-second.md)：深入分析为什么Go程序能在1秒内拷贝100GB+文件的神奇现象，揭秘XFS文件系统reflink特性和Copy-on-Write机制的工作原理

### 系统网络

- [解决linux下vim乱码的情况](https://johng.cn/notes/linux-vim-encoding-fix.md)：解决 Linux 系统下 Vim 编辑器出现乱码的问题，包括编码设置和配置文件修改方法
- [Linux端口转发的几种常用方法](https://johng.cn/notes/linux-port-forwarding-methods.md)：详细介绍Linux系统下实现端口转发的多种方法，包括SSH隧道、iptables等常用技术
- [Mac 在终端下复制粘贴出现：00~ xxx 01~ 问题的解决方案](https://johng.cn/notes/mac-terminal-copy-paste-issue.md)：解决 Mac 终端下复制粘贴时出现 00~ xxx 01~ 问题，介绍括号粘贴模式的原理及关闭方法

- [使用Docusaurus搭建静态网站笔记](https://johng.cn/notes/docusaurus-site-notes.md)：详细记录使用Docusaurus搭建个人博客网站的完整流程，包括GitHub仓库搭建、GitHub Actions自动部署、压缩 gh-pages 历史、Linux服务器配置、SSL证书申请、Nginx配置和定时任务设置等实践经验
- [适合各类场景使用的Emoji](https://johng.cn/notes/emoji-usage-guide.md)：整理了适用于技术文档、项目管理、开发协作等各类业务场景的Emoji使用指南，包括项目管理、开发流程、状态标识、文档编写等多个维度的Emoji参考
- [MySQL 5.7 insert into on duplicate 死锁](https://johng.cn/notes/mysql-insert-duplicate-deadlock.md)：分析 MySQL 5.7 中使用 insert into on duplicate 语句时可能出现的死锁问题及其解决方案
