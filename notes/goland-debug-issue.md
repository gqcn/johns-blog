---
title: "Goland Debug无法进入断点位置"
url: "https://johng.cn/notes/goland-debug-issue"
markdown_url: "https://johng.cn/notes/goland-debug-issue.md"
type: "doc"
section: "日常笔记"
category: "日常笔记 / 开发工具"
published: "2026-09-18"
updated: "2026-09-18"
description: "解决MacOS上Goland Debug功能无法进入断点位置的问题，与XCode缓存有关"
keywords: ["Goland", "Debug", "断点", "MacOS", "XCode", "Go", "dlv"]
---

# Goland Debug无法进入断点位置

## 背景

- 系统：`MacOS 15.3.2 (24D2082) M4`芯片
- `Go`版本：`1.22.x`到`1.24.x`
- `Goland`版本：`2024.3.5`

今天突然发现`Goland`的`Debug`功能失效了，`Debug`代码时无法进入断点位置。比如以下的这段`Hello World`程序：

![Goland中设置断点的Hello World程序代码](https://johng.cn/assets/images/image-af7bfab0d117832ffc1f1f7f2ac7cc93.webp)

启动`Debug`后，总是会跳转到`asm_arm64.s`的源码文件处：

![调试器跳转到asm_arm64.s汇编源码文件](https://johng.cn/assets/images/image-1-140d6dacd334215f4dd91b3ed903f739.webp)

`Goland`版本为当前最新版本`2024.3.5`：

![Goland版本号2024.3.5显示界面](https://johng.cn/assets/images/image-2-7e6362843870093f126e551db72e7746.webp)

## 解决

在`Google`了一番，类似的问题包括`dlv`版本与`Go`版本不兼容、`Go`编译参数问题都尝试过，并没有解决。直到看到这篇文章：https://github.com/golang/vscode-go/issues/3081

尝试清理`XCode`的缓存：

```bash
sudo rm -rf /Library/Developer/CommandLineTools
```

再次执行`Debug`时便恢复了。

![调试功能恢复正常，成功进入断点位置](https://johng.cn/assets/images/image-3-432985ade7ed1b05752e43cbec56a81f.webp)

## 存疑

但是按照`issue`上的方式重新安装`XCode`后，问题重新出现。

```bash
xcode-select --install
```

感觉可能是`Goland`或者`dlv`工具与最新版本的`XCode`不兼容，导致`Debug`功能失效。目前暂时不安装`XCode`，待进一步观察情况。
