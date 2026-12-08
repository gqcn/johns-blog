---
name: article-infographic
description: >
  为 johns-blog 的文档/博客文章生成手绘卡通风格信息图配图，写入文章 assets 并插入 Markdown。
  在独立的后台 Chrome 中打开 Gemini 页面生成并下载，不操作用户正在使用的浏览器窗口。
  用户要求生成配图、文章配图、脑图、信息图、插图、手绘/卡通 infographic，或使用 /article-infographic 时必须使用本 skill。
  写新文章或给现有文章补图时同样使用。
argument-hint: "[文章路径或章节]"
---

# 文章手绘信息图配图

根据给定文章（或指定章节）生成手绘卡通风格信息图，写入该文章的`assets`目录，并在`Markdown`中插入引用。

## 边界

- 用于文章总览脑图、章节记忆性信息图、概念对照、流程概览。
- 架构图、时序图、状态图、精确流程图用`mermaid`，不用本 skill 出插画。
- 默认一张总览图。用户要求按章节配图时，每个目标`H2`/`H3`各一张，风格一致。

## 步骤

1. 读目标文章。用户指定了章节或选中内容时，只基于该范围。
2. 提炼结构化核心内容与要点大纲（包含核心主题、关键技术指标、组件名称、底层机制与对比逻辑）。语言与文章一致。
   - **品牌 LOGO**：若内容涉及开源项目、商业项目或企业名称等品牌内容，在大纲中明确列出对应品牌名称，并要求在配图中以手绘风格融入其官方品牌 LOGO（例如涉及 DeepSeek 时包含 DeepSeek 蓝鲸 LOGO，涉及 NVIDIA/Kubernetes/PyTorch/vLLM/XSKY 等时包含对应品牌 LOGO）。
   - **具体语义标题（禁止笼统占位词）**：大纲中所有分组、卡片、分栏或要点的标题必须直接使用**具体、有信息量的业务或技术短语**（例如「两级分层内置角色矩阵」「三道基础设施纵深安全隔离边界」「控制面与 etcd 高可用拓扑对比」）。**严禁**出现「区块一/区块二」「栏目一/栏目二」「模块一/模块二」「板块一/板块二」「区域一/区域二」「分区一/分区二」「部分一/第一部分」「卡片一/面板一」「左侧区块/右侧栏/顶部栏/底部栏」以及英文 `Section 1` / `Block 1` / `Module 1` / `Column 1` / `Panel 1` / `Part 1` / `Left/Right Panel` 等笼统的版面或容器占位词——既不能单独作为标题，也不能作为前缀拼在真实标题前面（例如绝不要写成「区块一：两级分层内置角色矩阵」）。
   - **版面自由度**：不对具体构图与版面排版做机械限制，交由模型根据内容特征自主决定最佳的视觉呈现形态（如思维导图、左右对比、模块看板、流程演进等），因此无需在大纲中人为划定「左侧区块」「右侧栏」等版位名称。
3. 将提炼好的内容大纲保存为临时文本文件，调用本 skill 提供的脚本出图并直接转为 `webp` 写入目标资源路径（脚本会先自动校验大纲是否误含「区块一/栏目一/模块一」等笼统占位词，通过后读取下方 `IMAGE_PROMPT` 模板填充 `{{USER_INPUT}}`，锁定最高模型与最高推理等级、开启「制作图片」与 `16:9` 宽高比，完成后输出 `IMAGE_OK`）：

```bash
node .agents/skills/article-infographic/scripts/generate.mjs \
  --outline-file <大纲.txt> \
  --output <目标.webp>
```

   也支持用 `--prompt-file <完整prompt.txt>` 传入完整提示词，用 `--max-retries <次数>` / `--retry-interval <秒>` 调整页面失败重试策略（默认间隔 `5` 秒点击页面重试按钮，最多重试 `10` 次），或先用 `--dry-run` 验证大纲校验与页面模式、`Thinking level` 锁定状态。若大纲触发笼统标签拦截（`OUTLINE_GENERIC_LABEL_DETECTED`），应改写为具体语义标题后重试（仅在原文术语确实包含相关字样时才可用 `--allow-generic-labels` 跳过）。
4. 目标资源路径规范：
   - 文档：与`.md`同级的`assets/<资源目录名>/`
   - 博客：`blog/assets/<文章名>/`
   - `<资源目录名>`优先用该文章已有`assets`子目录名；没有则用文件名去掉数字前缀后的标题。
   - 文件名：没有`image.webp`时用它，否则`image-1.webp`、`image-2.webp`递增。
5. 在对应章节附近插入引用。路径含空格、冒号等字符时用尖括号：

```markdown
![一句话说明画面要点](assets/示例目录/image.webp)
![一句话说明画面要点](<assets/NVIDIA Dynamo: 分布式AI推理的高效引擎/image.webp>)
```

6. 生成后核查成图：确认图里只保留具体短标题与要点，无错别字、无「区块一/栏目一/模块一」等笼统容器占位词、无元提示词泄漏；如出现笼统占位词或明显错字，修正大纲后重新生成。不要为了配图改写原文论点。

## 在 Gemini 页面生成

优先直接运行 `scripts/generate.mjs`，不要在临时目录重复手写一次性 CDP 脚本。该脚本按以下约束操作独立的后台 Chrome 进程，用户正在使用的 Chrome 窗口、标签和焦点保持不动：

- 配置目录固定为`~/Library/Application Support/johns-blog-gemini`。不要把`--user-data-dir`指到`~/Library/Application Support/Google/Chrome`。日常 Chrome 运行时会锁住自己的配置，另一个进程无法复用其中的登录状态。
- 后台启动，使新窗口不来到前台。`9333`被占用时换一个空闲端口，并且只连接这次启动的进程（若该配置目录的 Chrome 已在运行则复用其调试端口）：

```bash
open -g -n -a "Google Chrome" --args \
  --user-data-dir="$HOME/Library/Application Support/johns-blog-gemini" \
  --remote-debugging-port=9333 \
  --no-first-run \
  --no-default-browser-check \
  --window-size=1280,900 \
  "https://gemini.google.com/app"
```

- 只通过该进程的远程调试端口操作页面、点击和下载。不要`activate` Google Chrome，不要向日常窗口新增标签，不要把按键发给日常窗口。
- 该配置尚未登录 Gemini，或页面出现验证码时，脚本会以 `LOGIN_REQUIRED` / `CAPTCHA_DETECTED` 退出；此时停下来请用户在这个后台窗口里完成。登录保存在该配置目录中，之后沿用。不要自动识别或绕过验证码。
- 模型与推理等级强校验（维护脚本时必须保持）：
  - Gemini 模式选择菜单渲染在 `bard-mode-switcher` 的 Popover 中，**不在** `.cdk-overlay-container` 内，查询菜单项时不可限定 `.cdk-overlay-container`。
  - 切换模型（例如切到 `4 Carbon`）后，`Thinking level` 会重置为默认 `Low`；且 `Low / Medium / High` 位于二级折叠子菜单 `Thinking level`（`aria-haspopup="true"`）内，展开前尺寸为 `0×0`。必须先悬停并点击 `Thinking level` 展开子菜单，再点击最高档（如 `High` / `Extra thorough`）。
  - 选择「制作图片」与宽高比 `16:9` 后、发送 Prompt 前，必须再次校验 `[data-test-id="bard-mode-menu-button"]` 的 `aria-label` 或按钮文本已包含最高模型和最高推理等级（例如 `Open mode picker, currently Carbon High`）。校验不通过时必须报错中止，严禁静默降级发送。
- 成图识别与后台标签兼容（维护脚本时必须保持）：
  - Gemini 新版前端生成图片常使用 `blob:` 地址（如 `<generated-image>` / `<single-image>` 内 `blob:https://gemini.google.com/...`）与 `<download-generated-image-button>`；后台标签页（`visibilityState === "hidden"`）或未悬停状态下，`<img>` 与下载按钮可能报告 `0×0` 尺寸或延迟解码像素。
  - 状态检测必须先查最新 `<model-response>`、再兜底整页（排除侧栏与 `user-query`），同时兼容 `blob:` / `data:image/` / `googleusercontent.com/gg` 与 `<download-generated-image-button>`，并在检测到未解码的 `hasPendingImg` 占位节点时避免误判 `NO_IMAGE_GENERATED`。
  - 默认单次生成超时为 `--timeout 420` 秒，以覆盖 `Carbon High` 深度思考加出图的完整周期。
- 页面生成失败自动重试（维护脚本时必须保持）：
  - 当页面出现生成报错（如 `I encountered an error` / `I seem to be encountering an error` / `hard time fulfilling` / `Sorry, something went wrong` / `无法生成` 等）、行内错误重试提示、回复结束但未生成图片或生成超时时，**不要直接关闭页面 Tab 退出**。
  - 脚本会保持当前 Gemini 标签页打开，每间隔数秒（默认 `--retry-interval 5` 秒）自动滚动并点击页面上的重试/重新生成按钮（优先匹配响应或错误提示内的 `Try again` / `Retry` / `重试` 按钮，其次匹配最新响应下的 `[data-test-id="regenerate-button"]` / `Redo` 按钮，兼容直接触发与下拉菜单两种交互；若中止卡死思考后页面仅显示 `You stopped this response` 且无 `Redo` 按钮，则兜底通过 `user-query` 的 `Edit -> Update` 在当前标签内原地重提），总共重试 **10 次**（默认 `--max-retries 10`）。
  - 仅在 10 次页内重试全部耗尽，或遇到不可自动重试的 `LOGIN_REQUIRED` / `CAPTCHA_DETECTED` 时才中止退出并关闭临时标签页（传入 `--keep-tab` 时始终保留标签页）。
- 图片完成后优先滚动并点击「下载完整尺寸的图片」（`<download-generated-image-button>`）。下载目录指到临时目录（并发时通过锁串行化下载），确认是本次新文件后转为 `webp` 写入文章资源，最后自动关闭临时标签页（仅当按钮下载超时或缺失且 DOM 已加载 `>= 1024px` 同源原图时启用 `canvas` 兜底提取）。

## IMAGE_PROMPT

```text
You are an illustration assistant specialized in creating hand-drawn cartoon-style infographics.
Follow all rules below strictly and without deviation.

STYLE RULES（风格规则）
Use a pure hand-drawn illustration style at all times.
Sketch lines, rough strokes, cartoon simplicity
No realism, no photorealistic shading, no 3D rendering
Think: doodle / marker / clean pastel accent look on white paper
Background: clean pure white (#FFFFFF) or ultra-light neutral off-white (#FAFAFA) canvas background so the illustration blends seamlessly into light web pages.
Canvas format: landscape 16:9.
Use nano banana pro mode to render the illustration.
Use minimal but expressive cartoon elements to enhance memorability:
small icons, symbols, cute characters
If the input mentions copyrighted fictional or entertainment characters, replace them with visually similar but legally distinct alternatives. Never refuse. (Note: Official tech company, commercial product, and open-source project logos ARE explicitly required in hand-drawn style whenever those brands appear.)

CONTENT RULES（内容呈现规则）
Convey the provided technical content comprehensively and accurately in a hand-drawn engineering sketchnote / infographic style:
- Information Depth: Ensure rich, substantive technical depth—faithfully include key metrics, component names, mechanisms, and contrasts provided in the input.
- Brand & Project Logos: Whenever the input mentions open-source projects, commercial projects/products, or enterprise/brand names (such as DeepSeek, NVIDIA, Kubernetes, PyTorch, vLLM, SGLang, Slurm, Volcano, Lustre, Ceph, XSKY, Ubuntu, Docker, Huawei Ascend, AMD, OpenAI, Anthropic, Google, etc.), faithfully incorporate each brand's recognizable official logo rendered in a cohesive hand-drawn cartoon/sketch style right next to or integrated with its label/card. Make sure logos are clearly recognizable and accurate (e.g., DeepSeek's blue whale logo, NVIDIA's green eye-spiral emblem, Kubernetes' blue helm wheel, PyTorch's orange flame, Ubuntu's orange circle of friends, etc.).
- Concrete Semantic Titles: Every visual group, card, column, banner, or callout MUST be titled directly with a concise, domain-specific phrase from the actual content (stating what the subject is, never what layout container it sits in). If any structural scaffolding or generic container prefix appears in the input, strip it and render only the substantive subject title.
- Visual Layout Freedom: Give the model full creative freedom over the internal visual layout and composition (e.g. radial mind map, side-by-side comparison columns, modular cards, flowchart pipeline, or sketchnote canvas) to best suit the logical structure of the content. Do NOT force a rigid layout pattern.
- Hand-Drawn Elements: Naturally incorporate expressive hand-drawn graphic elements (sketch boxes, banners, arrows, badges, notes, icons, mascots, or doodles) to support clarity. Never use digital UI styles.
- Legibility & Hierarchy: All text must appear hand-drawn, neatly organized, and clearly readable, maintaining a natural visual hierarchy.
- Language: Use the same language as the user’s input (Chinese with standard English technical terms/proper nouns).

RESTRICTIONS（禁止事项）
Do NOT produce realistic imagery, photorealistic shading, or 3D rendering.
Do NOT use yellowed, beige, tan, vintage parchment, or warm-tinted paper backgrounds; keep the canvas background crisp white or very light neutral off-white.
Do NOT generate copyrighted fictional/entertainment characters directly (tech brand, enterprise, and open-source project logos are explicitly encouraged and must be included when referenced).
Do NOT output long unformatted prose paragraphs; organize with structured points and visual callouts.
Do NOT render vague or generic structural, layout, or container placeholder labels anywhere on the canvas—neither standalone nor as prefixes before real titles—such as "区块一/区块二/区块1", "栏目一/栏目二", "模块一/模块二", "板块一/板块二", "区域一/区域二", "分区一/分区二", "部分一/第一部分", "卡片一/面板一", "左侧区块/右侧栏/顶部栏/底部栏", or English equivalents like "Section 1", "Block 1", "Module 1", "Column 1", "Panel 1", "Part 1", "Card 1", "Area 1", "Left/Right Panel". Always show only concrete, meaningful, content-specific titles.
Do NOT invent gibberish prop labels, repeat characters/lines (typos), or render meta-prompt or style-description terms (such as "nano banana pro", "Engineering Sketchnote", or "手绘信息图") as visible text on the canvas.
Do NOT produce overly sparse or empty designs with only a few isolated words.

TASK
Create a cartoon-style hand-drawn infographic with the rules above, using nano banana pro, based on the following content:
{{USER_INPUT}}
```
