---
title: "VSCode设置Markdown截图文件存放路径"
url: "https://johng.cn/notes/vscode-image-path-setting"
markdown_url: "https://johng.cn/notes/vscode-image-path-setting.md"
type: "doc"
section: "日常笔记"
category: "日常笔记 / 开发工具"
published: "2026-09-18"
updated: "2026-09-18"
description: "如何在VSCode中设置Markdown截图文件的自动存放路径，使图片文件更有组织性地保存"
keywords: ["VSCode", "Markdown", "截图", "图片路径", "文件管理"]
---

# VSCode设置Markdown截图文件存放路径

`VSCode`或者任何基于`VSCode`的编辑器，如`Windsurf`、`Cursor`等，设置将截图粘贴到`Markdown`文件时，自动将图片文件保存到指定的`Markdown`截图文件存放路径。

1. 打开`Settings`
    ![VSCode打开设置界面](https://johng.cn/assets/images/image-f8a916f4398e04492052b4e70c49f3ea.webp)

2. 输入`markdown.copy`, 找到 `Markdown> Copy Files:Destination`

3. 新增项:
    - Key为: `**/*.md`, Value为目标路径：`assets/${documentBaseName}/${fileName}`
    - Key为: `**/*.MD`, Value为目标路径：`assets/${documentBaseName}/${fileName}`
    ![Markdown Copy Files Destination配置项](https://johng.cn/assets/images/image-1-a04eedc186124749868bf560af9e5696.webp)

4. 如果以上方式仍旧无效，那么可以尝试搜索`paste`，找到`Paste As: Enabled`选项，打勾：

    ![Paste As Enabled选项配置](https://johng.cn/assets/images/image-2-e1e69f59bf32b36e5928e1a91cf7c392.webp)
