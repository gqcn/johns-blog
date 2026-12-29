---
name: zhihu-sync
description: >
  将 johns-blog 的 Markdown 文档/专栏文章同步到知乎（支持保存草稿、直接发布及更新已发布文章，自动绑定指定知乎专栏与封面图，移除末尾「参考资料」栏目，
  自动将 Mermaid 流程图与多列对比表格渲染为高清白底 PNG、将透明源图压实浅底 JPEG、图片下方图注精简限长（≤ 22 等效汉字宽且禁省略号截断）、逐张节流上传知乎 CDN 并执行重载与线上双层核验）。
  使用独立持久化 Chrome 会话（~/Library/Application Support/johns-blog-zhihu，CDP 端口 9336），未登录时自动暂停提示用户扫码登录。
  用户要求同步到知乎、发知乎、发布知乎文章、知乎草稿、更新知乎专栏文章，或使用 /zhihu-sync 时必须使用本 skill。
argument-hint: "[文章路径] [--column 专栏名] [--publish|--draft-only]"
---

# 知乎文章同步与发布（zhihu-sync）

将仓库里的 Markdown 文章（`docs/` 或 `blog/`）高保真同步到知乎专栏（保存草稿、公开发布或原地更新已发布文章）。

## 核心边界与默认约定

- **默认安全策略**：未明确要求「直接发布」时，默认传 `--draft-only` 仅保存知乎草稿；仅当用户明确要求发布（如「直接发布」「发到知乎并公开」）时才传 `--publish`。
- **独立持久化 Chrome 会话**：使用专用配置目录 `~/Library/Application Support/johns-blog-zhihu`（CDP 端口 `9336`，与 `johns-blog-gemini:9333`、`johns-blog-channels:9335` 互不干扰），绝不读取个人 Chrome 密码库或劫持用户主浏览器。
- **未登录自动停下**：如果脚本输出 `LOGIN_REQUIRED`（退出码 `10`），必须立刻停止执行并提示用户在弹出的 Chrome 窗口中登录知乎；登录后继续前先打印确认当前账号名（如 `John郭强 / john.guo`），防止误用副号发布。
- **专栏核验先行**：按路径前缀自动映射默认专栏（`COLUMN_BY_PREFIX`），或以用户指定 `--column` 为准。知乎**新建专栏需要官方审核**（非立即生效），因此若目标专栏尚未审批通过，脚本会报 `COLUMN_NOT_FOUND` 停止，严禁错发到其它专栏。
- **自动移除「参考资料」栏目**：同步知乎时自动整节删除文末及正文中的 `## 参考资料` / `### 参考资料` / `## 参考资料与延伸阅读`（源 Markdown 文件保持原样），并在预检、草稿重载和线上发布三道核验中强制断言零残留。
- **图片下方图注尽可能精简**：复用 `wechat-draft/scripts/image-caption.mjs` 统一规范，知乎 `<figcaption>` 只留核心图题（推荐 **6~16 个汉字**，硬上限 **≤ 22 个汉字等效宽度**且 **≤ 36 字符**，严禁照搬 50~150 字长 `alt` 或用 `…` 生硬截断；源 Markdown 保持原样）。自动提取冒号/破折号前短题，仍超限时预检会以 `CAPTION_TOO_LONG` 拦截，须在 `preview/<slug>/captions.json`（或 `--captions <json>`，并自动兼容复用同文章微信预览目录的 `captions.json`）中填写精简短题或留空 `""` 省略图注。
- **多篇文章按序发布**：批量同步专栏系列文章（如 01–04）时，严格按序号由小到大串行执行，保证知乎专栏内的阅读顺序自然连贯，且篇间保留 5 秒间隔避免触发频控。

## 执行步骤

### 1. 检查登录态与账号（首次或切换账号必做）

```bash
node .agents/skills/zhihu-sync/scripts/sync-zhihu.mjs --check-login
```

- 返回 `LOGIN_REQUIRED`：停下来告知用户在弹出的独立 Chrome 窗口登录目标知乎账号。
- 返回 `LOGIN_OK name=... token=... columns=...`：确认账号无误后再继续。

### 2. 离线预编译与预检（推荐先跑，快速核验 Markdown 与精简图注）

```bash
node .agents/skills/zhihu-sync/scripts/sync-zhihu.mjs <文章.md> --prepare-only
# 若预检报 CAPTION_TOO_LONG，按提示在 preview/<slug>/captions.json 写入精简图题（或传 --captions <json>）后重跑
node .agents/skills/zhihu-sync/scripts/sync-zhihu.mjs <文章.md> --captions <captions.json> --prepare-only
```

生成产物位于 `.agents/skills/zhihu-sync/preview/<slug>/`（已被 `.gitignore` 忽略），包含：
- `prepared.html`（去参考资料、去 MDX 包装、CJK 友好加粗、复杂列表解包后的干净 HTML）
- `images/mermaid-XX.png`（仓库同版 Mermaid 11.5.0 + Chrome 2x Retina 实心白底）
- `images/table-XX.png`（复用 `wechat-draft/scripts/render-table.mjs` 生成的 2x Retina 高清表格图）
- `images/*.jpg`（本地 WebP/PNG 经透明背景压实浅底/白底后的高清 JPEG）

### 3. 同步草稿或直接发布 / 原地更新

```bash
# 保存草稿（默认安全模式）
node .agents/skills/zhihu-sync/scripts/sync-zhihu.mjs <文章.md> \
  --column "AI Infra千卡集群实战" \
  --topics "人工智能,大语言模型,GPU" \
  --draft-only

# 直接公开发布
node .agents/skills/zhihu-sync/scripts/sync-zhihu.mjs <文章.md> \
  --column "AI Infra千卡集群实战" \
  --topics "人工智能,大语言模型,GPU" \
  --publish

# 原地更新已发布文章（无须删除重发，保留原 URL 与互动数据）
node .agents/skills/zhihu-sync/scripts/sync-zhihu.mjs <文章.md> \
  --article-url "https://zhuanlan.zhihu.com/p/<id>" \
  --column "AI Infra千卡集群实战" \
  --publish
```

### 4. 三层强制核验与视觉抽检

脚本内置三道自动核验，任一不通过即报错退出，**严禁跳过核验直接宣称成功**：
1. **预检（Pre-flight）**：禁止出现未解析的 `**`、`:::`、```` ``` ````、`whiteSpace:` JSX、`<assets/`、`参考资料` 标题，严禁任何图片占位符嵌套在 `<ul>`/`<ol>` 列表内，且强制核验所有正文图片图注符合精简规范（≤ 22 个汉字等效宽度、≤ 36 字符、无 `…` 截断、无制作方式措辞；不达标即输出 `CAPTION_TOO_LONG` 拦截，不启动浏览器）。
2. **重载持久化核验（Post-Reload）**：粘贴并等待自动保存后强制刷新草稿页，遍历所有 `<img>` 强制 `loading="eager"` 并滚动加载，校验标题、H2/H3 数量、图片总数、每张图 `naturalWidth >= 300`（拦死破图与 240×120 占位图）、零 `blob:`/`data:`、零 `参考资料` 与零 Markdown 残留。
3. **线上发布核验（Live Audit，仅 `--publish`）**：发布跳转至 `https://zhuanlan.zhihu.com/p/<id>` 后校验线上页面标题、所属专栏标识、H2/H3 数量、图片总数与完整加载状态、所有 `<figcaption>` 均符合精简限长规范，并保存截图 `editor-top.png`、`editor-settings.png`、`live-top.png` 供按需视觉抽检。

## 关键实现原则（防踩坑清单）

以下每条均来自知乎编辑器实战踩坑，修改 `scripts/sync-zhihu.mjs` 时必须保持：

1. **禁止粘贴 `data:` Base64 图片**：知乎 Draft.js 粘贴 `data:image/...` 看似会转存 `pic4.zhimg.com`，但后端拉取失败后会静默落盘为 **240×120 破图占位符**。正确做法是先通过编辑器原生上传控件 `input[type="file"][accept*="image/webp"]` 逐张上传到知乎 CDN（获取带 `data-rawwidth`、`data-rawheight`、`data-original-src`、`data-watermark-src` 的合法 `pic-private.zhihu.com` 地址），清空编辑器后再统一粘贴引用这些 CDN 地址的 `<figure>` HTML。
2. **传图必须节流 + 失败重试 + 取消懒加载**：无间隔连续上传约 8–9 张图会触发知乎短时限流（`.Editable-imageUploader-status.is-error` 报「上传失败」）；默认每张间隔 `1400ms`，检测 `.is-error` 立即退避重试（最多 4 次），并在检查阶段将 `img.loading` 设为 `eager` 避免视口外图片长期停留在 `naturalWidth === 0`。
3. **复杂列表与列表内嵌图片必须解包**：知乎 Draft.js 编辑器不支持 `<figure>` 嵌套在 `<li>` 内部，也不稳定支持多层 `<ol>` 嵌 `<ul>`；当列表任一项包含子列表、图片、代码块或表格时，自动将顶层条目展开为 `<p><strong>1. ...</strong></p>` + 独立 `<ul>` + 顶层 `<figure>`，保证零丢图且层次清晰。
4. **切勿直接用连续两次 `Backspace` 删文末区块**：在 Draft.js 中对已清空的块再按一次 `Backspace` 会静默吞掉前一个原子 `<figure>` 图片块！任何整篇更新应走 `--article-url` 全量重建或只对明确文本节点选区删一次再核对 `imgCount === expected`。
5. **话题选择严格隔离顶部工具栏与图标按钮**：搜索话题须使用真实 CDP `Input.insertText` 触发联想，过滤零宽字符 `\u200b`（避免误点「投稿至问题」旁的 `?` 问号图标按钮），并在选择候选项时显式排除 `[class*="Toolbar"]` / 顶部栏且限定候选框位于搜索输入框附近，防止误点工具栏「标题」按钮把正文首个 H2 降级为普通段落。
6. **封面上传必须核验缩略图并自动重试**：在批量传完二十余张正文图后立即上传封面可能偶发被知乎静默吞掉；脚本必须校验「添加封面」区域内真实出现 `naturalWidth > 100` 的缩略图，缺失时清空 `input.value` 自动重试（最多 3 次）直至确认生效。
7. **发布按钮同步点击防 CDP 导航异常**：点击「发布/更新」后知乎可能毫秒级跳转导致 `Runtime.evaluate` 抛出 `-32000 Inspected target navigated or closed`，必须同步触发 `btn.click()` 后在 Node 侧轮询等待 URL 跳转至 `/p/<id>`。
8. **表格与 Mermaid 统一高清图嵌入**：知乎不支持 Mermaid 语法，且移动端/多列含 `<br/>` 与行内代码的原生表格容易挤压错乱；统一将 Mermaid 渲染为 2x Retina 白底 PNG、表格渲染为 2x Retina 自适应宽卡片 PNG（无冗余图注），普通代码/公式块保留原生 `<pre><code>` 便于复制，文末附原文链接 `https://johng.cn/...`。
9. **图注尽可能精简（严禁 138 字省略号截断）**：虽然知乎 `figcaption` 技术上限是 140 字，但过长图注在移动端会折成 3~5 行严重影响阅读体验。统一复用 `wechat-draft/scripts/image-caption.mjs` 规则：推荐 **6~16 个汉字**，硬上限 **≤ 22 个汉字等效宽度**（中文/全角计 `1`，ASCII 计 `0.5`）且 **≤ 36 字符**；自动清理「手绘思维导图」「手绘信息图」「手绘PPT风格」等制作方式描述并无损提取冒号/破折号前核心图题；**严禁**生硬截断加 `…`/`...`；无法自动精简到上限内时，预检输出 `CAPTION_TOO_LONG` 拦截，须通过 `preview/<slug>/captions.json`（或 `--captions <json>`，自动兼容复用同 slug 的微信 `captions.json`）提供完整精简短题或显式留空 `""` 省略 `<figcaption>`，源 Markdown 保持原样。
