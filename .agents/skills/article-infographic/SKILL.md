---
name: article-infographic
description: >
  为 johns-blog 的文档/博客文章生成信息图配图（支持「手绘PPT风格」与「手绘卡通风格」两种画风），写入文章 assets 并插入 Markdown。
  默认在独立的无头 Chrome（--headless=new）中打开 Gemini 页面生成并下载，无可见窗口且不抢焦点，不打扰用户正在进行的页面工作（需要登录或验证时可通过 --headed 切回有头窗口）。
  生成配图前，若用户未明确指定画风，必须先询问用户选用「手绘PPT风格」还是「手绘卡通风格」。
  用户要求生成配图、文章配图、脑图、信息图、插图、手绘/卡通 infographic、手绘PPT，或使用 /article-infographic 时必须使用本 skill。
  写新文章或给现有文章补图时同样使用。
argument-hint: "[文章路径或章节] [--style ppt|cartoon]"
---

# 文章手绘信息图配图

根据给定文章（或指定章节）生成**手绘PPT风格**或**手绘卡通风格**信息图，写入该文章的`assets`目录，并在`Markdown`中插入引用。

## 风格选择（生成前必确认）

本 skill 支持两种独立画风，通过脚本 `--style` 参数显式切换：

| 风格名称 | 参数值 | 视觉特征 | 适用场景 |
| :--- | :---: | :--- | :--- |
| **手绘PPT风格** | `--style ppt` | 清透冷调冰白/极浅冰蓝 Keynote 幻灯片背景（`#F6FAFE`~`#EDF3FA`，顶部精致科技蓝细装饰条、角落极淡冷灰蓝渐变微点阵、绝无暖黄纸感）、非对称开放式视觉叙事版式（拒绝死板对称双大框与平铺直叙清单）、细腻深靛灰手绘线条与清亮通透淡彩，无杂乱卡通人物/丝带/图钉 | 技术专栏章节配图、架构汇报、方案选型对比，追求**高审美、清透不泛黄、有视觉张力且只看单页 PPT 图即可讲完整个栏目** |
| **手绘卡通风格** | `--style cartoon` | 纯白/极浅中性底色、手绘粗勾线与涂鸦横幅、马克笔淡彩、适度卡通小图标与趣味人物元素 | 轻松科普、概念记忆脑图、文章趣味导读信息图 |

**强制询问规则**：
- 在开始提炼大纲与调用生图脚本**之前**，先判断用户本次需求或当前对话上下文是否已明确指定配图风格。
- **若用户未明确指定风格**：**必须先询问用户**本次生成采用「手绘PPT风格」还是「手绘卡通风格」（可附上简短区别说明），待用户回复确认后再执行生成，严禁擅自猜测混用风格。
- **若用户已明确指定风格**（例如已声明“使用手绘PPT风格”或“使用手绘卡通风格”）：直接按指定风格传入对应 `--style` 参数，无需重复打断询问。

## 边界

- 用于文章总览图、章节一页通览 PPT 图、记忆性信息图、概念对照、流程概览。
- 精确时序图、状态机、节点连线拓扑等仍可用`mermaid`辅助说明；手绘配图用于高层一页化呈现。
- 默认一张总览图。用户要求按章节配图时，每个目标关键`H2`（或指定`H3`）各一张，整篇及同专栏保持同一风格。

## 步骤

1. **确认配图风格**：检查用户是否已指定风格；未指定时先询问用户选用「手绘PPT风格（`ppt`）」还是「手绘卡通风格（`cartoon`）」。
2. 读目标文章。用户指定了章节或选中内容时，只基于该范围。
3. 提炼结构化核心内容与要点大纲（包含核心主题、关键技术指标、组件名称、底层机制与对比逻辑）。语言与文章一致。
   - **手绘PPT风格要点**：每个目标章节聚焦本节全部核心论点，大纲应明确给出：① 英文主题短标签（3~6 个词）；② 中文主标题；③ 核心结论短语（6~14 字）；④ 围绕本节逻辑量身定制的非对称/多层次视觉叙事结构（例如“痛点对比与飞轮闭环 + 立体分层正交架构”、“2×2 微插图守则矩阵 + 动态集群拓扑 + 底部贯穿式时序演进轴”等），用凝练高密度的技术短语、关键指标与可视化隐喻呈现，避免平铺直叙的等宽横条清单和机械对称的双大框套娃，保证演讲者仅看这一页 PPT 图即可优雅讲清该栏目。
   - **品牌 LOGO**：若内容涉及开源项目、商业项目或企业名称等品牌内容，在大纲中明确列出对应品牌名称，并要求在配图中以手绘风格融入其官方品牌 LOGO（例如涉及 DeepSeek 时包含 DeepSeek 蓝鲸 LOGO，涉及 NVIDIA/Kubernetes/Volcano/PyTorch/MySQL/Go/GoFrame/React/vLLM/Envoy/XSKY/OpenLDAP 等时包含对应品牌 LOGO）。
   - **具体语义标题（禁止笼统占位词）**：大纲中所有分组、卡片、分栏或要点的标题必须直接使用**具体、有信息量的业务或技术短语**（例如「两级分层内置角色矩阵」「三道基础设施纵深安全隔离边界」「控制面与 etcd 高可用拓扑对比」）。**严禁**出现「区块一/区块二」「栏目一/栏目二」「模块一/模块二」「板块一/板块二」「区域一/区域二」「分区一/分区二」「部分一/第一部分」「卡片一/面板一」「左侧区块/右侧栏/顶部栏/底部栏」以及英文 `Section 1` / `Block 1` / `Module 1` / `Column 1` / `Panel 1` / `Part 1` / `Left/Right Panel` 等笼统的版面或容器占位词——既不能单独作为标题，也不能作为前缀拼在真实标题前面（例如绝不要写成「区块一：两级分层内置角色矩阵」）。
   - **版面自由度**：不对具体构图与版面排版做机械限制，交由模型根据内容特征自主决定最佳的视觉呈现形态（如双栏对照、三栏对比、分层架构、流程演进、辐射脑图等），因此无需在大纲中人为划定「左侧区块」「右侧栏」等版位名称。
4. 将提炼好的内容大纲保存为临时文本文件，调用本 skill 提供的脚本出图并直接转为 `webp` 写入目标资源路径（脚本会先自动校验大纲是否误含「区块一/栏目一/模块一」等笼统占位词，通过后按 `--style` 读取下方 `IMAGE_PROMPT_PPT` 或 `IMAGE_PROMPT_CARTOON` 模板填充 `{{USER_INPUT}}`，锁定最高模型与最高推理等级、开启「制作图片」与 `16:9` 宽高比，完成后输出 `IMAGE_OK`）：

```bash
# 手绘PPT风格（推荐用于技术专栏章节汇报配图）
node .agents/skills/article-infographic/scripts/generate.mjs \
  --style ppt \
  --outline-file <大纲.txt> \
  --output <目标.webp>

# 手绘卡通风格（推荐用于趣味科普与概念记忆图）
node .agents/skills/article-infographic/scripts/generate.mjs \
  --style cartoon \
  --outline-file <大纲.txt> \
  --output <目标.webp>
```

   也支持用 `--prompt-file <完整prompt.txt>` 传入完整提示词，用 `--max-retries <次数>` / `--retry-interval <秒>` 调整页面失败重试策略（默认间隔 `5` 秒点击页面重试按钮，最多重试 `10` 次），用 `--headed` 临时切换为有头窗口（供首次登录或人机验证），或先用 `--dry-run` 验证风格模板加载、大纲校验与页面模式、`Thinking level` 锁定状态。若大纲触发笼统标签拦截（`OUTLINE_GENERIC_LABEL_DETECTED`），应改写为具体语义标题后重试（仅在原文术语确实包含相关字样时才可用 `--allow-generic-labels` 跳过）。
5. 目标资源路径规范：
   - 文档：与`.md`同级的`assets/<资源目录名>/`
   - 博客：`blog/assets/<文章名>/`
   - `<资源目录名>`优先用该文章已有`assets`子目录名；没有则用文件名去掉数字前缀后的标题。
   - 文件名：没有`image.webp`时用它，否则`image-1.webp`、`image-2.webp`递增。
6. 在对应章节附近插入引用。路径含空格、冒号等字符时用尖括号：

```markdown
![一句话说明画面要点](assets/示例目录/image.webp)
![一句话说明画面要点](<assets/NVIDIA Dynamo: 分布式AI推理的高效引擎/image.webp>)
```

7. 生成后核查成图：必须亲自打开成图检查，确认画风与所选风格一致（PPT 风格应清爽克制、无多余卡通小人/丝带/图钉），只保留具体短标题与要点，无错别字/漏字/重复词、无「区块一/栏目一/模块一」等笼统容器占位词、无元提示词泄漏；如发现瑕疵，修正大纲后重新生成。不要为了配图改写原文论点。
   - **大批量核查防媒体超限**：单次会话请求存在内联媒体累计上限（`24 MiB`，约相当于 `40~50` 张高清图经内联编码后的总和），且超限后历史消息仍滞留上下文导致重试无法恢复。当单次任务需盘点或核查超过 `10` 张图片（如整栏目批量重绘与补图）时，**禁止在主会话内连续直接读取大量高清图**；应按文章或每批 `4~7` 张拆派给**独立只读子代理**逐张视觉核查并仅向主会话返回纯文本审核报告，避免触发 `request inline media budget exceeded` 中断流程。

## 在 Gemini 页面生成

优先直接运行 `scripts/generate.mjs`，不要在临时目录重复手写一次性 CDP 脚本。该脚本按以下约束操作独立的隔离 Chrome 进程，默认以**无头模式（`--headless=new`）**运行，无可见窗口、无 Dock 图标、不抢焦点，用户正在使用的 Chrome 窗口、标签和桌面工作完全不受影响：

- 配置目录固定为`~/Library/Application Support/johns-blog-gemini`。不要把`--user-data-dir`指到`~/Library/Application Support/Google/Chrome`。日常 Chrome 运行时会锁住自己的配置，另一个进程无法复用其中的登录状态。
- 默认以无头模式直接拉起独立 Chrome 二进制（复用相同配置目录的已登录 Cookie，并通过启动 lock 保证并发安全；`9333` 被占用时自动换空闲端口；若当前存在同配置的有头实例，脚本会先通过 CDP `Browser.close` 优雅刷盘退出再切到无头模式）：

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new \
  --user-data-dir="$HOME/Library/Application Support/johns-blog-gemini" \
  --remote-debugging-port=9333 \
  --no-first-run \
  --no-default-browser-check \
  --window-size=1280,900 \
  --disable-blink-features=AutomationControlled \
  about:blank
```

- 无头模式下脚本会自动去除 User-Agent 与 Client Hints（`Sec-CH-UA`）中的 `HeadlessChrome` 标识，并以标准桌面 Chrome 特征访问 Gemini。
- 只通过该进程的远程调试端口操作页面、点击和下载。不要`activate` Google Chrome，不要向日常窗口新增标签，不要把按键发给日常窗口。
- 若该配置尚未登录 Gemini，或页面出现验证码，脚本会以 `LOGIN_REQUIRED` / `CAPTCHA_DETECTED` 退出。此时可传入 `--headed --dry-run`（自动退出无头进程并打开独立的可见后台窗口，且报错时保留登录/验证标签页）让用户在窗口中完成登录或验证；完成后直接按默认命令运行，脚本会自动优雅关闭有头窗口并切回无头模式继续沿用登录态。不要自动识别或绕过验证码。
- 模型与推理等级强校验（维护脚本时必须保持）：
  - Gemini 模式选择菜单渲染在 `bard-mode-switcher` 的 Popover 中，**不在** `.cdk-overlay-container` 内，查询菜单项时不可限定 `.cdk-overlay-container`。
  - 切换模型（例如切到 `4 Carbon`）后，`Thinking level` 会重置为默认 `Low`；且 `Low / Medium / High` 位于二级折叠子菜单 `Thinking level`（`aria-haspopup="true"`）内，展开前尺寸为 `0×0`。必须先悬停并点击 `Thinking level` 展开子菜单，再点击最高档（如 `High` / `Extra thorough`）。
  - 选择「制作图片」与宽高比 `16:9` 后、发送 Prompt 前，必须再次校验 `[data-test-id="bard-mode-menu-button"]` 的 `aria-label` 或按钮文本已包含最高模型和最高推理等级（例如 `Open mode picker, currently Carbon High`）。校验不通过时必须报错中止，严禁静默降级发送。
- 成图识别与后台标签兼容（维护脚本时必须保持）：
  - Gemini 新版前端生成图片常使用 `blob:` 地址（如 `<generated-image>` / `<single-image>` 内 `blob:https://gemini.google.com/...`），并将原图下载入口置于 `<generated-image-overflow-menu>`（`More options` 溢出菜单内的 `Download` / `下载`，兼容旧版独立 `<download-generated-image-button>`）；页面预览 `<img>` 仅为 `1344×756` 缩略图，必须经下载按钮获取 `2688×1512`（2K）原图。后台标签页（`visibilityState === "hidden"`）或未悬停状态下，`<img>` 与按钮可能报告 `0×0` 尺寸或短暂 `disabled` 未水合状态。
  - 状态检测必须先查最新 `<model-response>`、再兜底整页（排除侧栏与 `user-query`），同时兼容 `blob:` / `data:image/` / `googleusercontent.com/gg` 与 `<download-generated-image-button>` / `<generated-image-overflow-menu>`，并在检测到未解码的 `hasPendingImg` 占位节点时避免误判 `NO_IMAGE_GENERATED`。
  - 默认单次生成超时为 `--timeout 420` 秒，以覆盖 `Carbon High` 深度思考加出图的完整周期。
- 页面生成失败自动重试（维护脚本时必须保持）：
  - 当页面出现生成报错（如 `I encountered an error` / `I seem to be encountering an error` / `hard time fulfilling` / `Sorry, something went wrong` / `无法生成` 等）、行内错误重试提示、回复结束但未生成图片或生成超时时，**不要直接关闭页面 Tab 退出**。
  - 脚本会保持当前 Gemini 标签页打开，每间隔数秒（默认 `--retry-interval 5` 秒）自动滚动并点击页面上的重试/重新生成按钮（优先匹配响应或错误提示内的 `Try again` / `Retry` / `重试` 按钮，其次匹配最新响应下的 `[data-test-id="regenerate-button"]` / `Redo` 按钮，兼容直接触发与下拉菜单两种交互；若中止卡死思考后页面仅显示 `You stopped this response` 且无 `Redo` 按钮，则兜底通过 `user-query` 的 `Edit -> Update` 在当前标签内原地重提），总共重试 **10 次**（默认 `--max-retries 10`）。
  - 仅在 10 次页内重试全部耗尽，或遇到不可自动重试的 `LOGIN_REQUIRED` / `CAPTCHA_DETECTED` 时才中止退出并关闭临时标签页（传入 `--keep-tab` 时始终保留标签页）。
- 图片完成后优先等待下载控件水合可用（直接 `<download-generated-image-button>` 或新版 `<generated-image-overflow-menu>` 展开后的 `Download` / `下载` 菜单项）并点击下载完整尺寸原图（`2688×1512` 级）。下载目录指到临时目录（并发时通过锁串行化下载），确认是本次新文件后转为 `webp` 写入文章资源，最后自动关闭临时标签页（仅当下载按钮确实缺失或超时时才降级启用 `canvas` 预览图兜底提取并打印告警）。

## IMAGE_PROMPT_PPT

```text
You are a senior editorial information designer and architectural sketch illustrator specialized in creating refined, magazine-grade hand-drawn Keynote presentation slides (手绘PPT风格) for executive technical talks and engineering architecture columns.
Follow all rules below strictly and without deviation.

STYLE & AESTHETIC RULES（美学与画风规则）
- Medium & Craftsmanship: Expressive hand-drawn fineliner ink illustration paired with crisp, luminous translucent pastel-watercolor washes on a sleek, cool-toned modern Keynote presentation backdrop. Aim for the elegance of a bespoke executive hand-drawn architecture keynote—clean, cool, airy, artistic, and refined.
- Background & Keynote Slide Frame (CRITICAL — ZERO YELLOWING):
  * Use a crisp, cool-toned ice-white to ultra-light pale sky-slate gradient slide canvas (`#F8FBFF` → `#F2F6FB` → `#EBF2FA`, cool blue-white balance where blue channel slightly exceeds red—STRICTLY NO warm, cream, ivory, beige, tan, or yellowed paper cast!).
  * Frame the slide subtly like a flagship tech-summit Keynote board: a clean, sleek thin royal-blue gradient accent bar (`#3B82F6` to `#2563EB`) running along the very top edge, optional whisper-soft frosted rounded slide margin, and ultra-faint cool blue-gray micro-dots gently fading in the outer corners (top-right / bottom-left) while keeping the central canvas pure, bright, and unobstructed.
  * Reserve generous open cool-white breathing space (at least 20–25% airy whitespace) so the slide looks effortless and crystal-clear on white web pages.
- Linework: Crisp, graceful deep navy-slate ink strokes (`#1E293B` / `#283548`) with subtle organic hand-drawn line-weight variation (confident focal outlines, delicate hairlines for connectors, curves, and annotations). NEVER draw heavy, clunky, uniform thick black marker frames or rigid wireframe cages.
- Color Palette: Crisp, luminous, cool-balanced editorial pastel watercolor palette—serene cerulean/cobalt blue, fresh mint/aqua teal, airy periwinkle/wisteria lavender, restrained clean gold/amber strictly for small focal accents, and crisp coral-rose strictly for compact anti-pattern callouts. Keep every tint airy, clear, and transparent—never muddy, dusty, brownish, or overly warm.
- Canvas Format: Landscape 16:9 presentation slide. Use nano banana pro mode to render the illustration.
- Taste & Restraint: Use refined, intelligent technical micro-illustrations and visual metaphors (minimal shields, crown glow, heartbeat waves, circular flywheel arrows, architectural layer planes, toggle switches, timeline nodes) to elevate memorability. Do NOT draw goofy cartoon characters, cute mascots, childish doodles, cluttered ribbons, masking tape, or pushpins.

COMPOSITION & ANTI-MONOTONY RULES（构图与反平铺直叙规则）
- Break Rigid Symmetry & Box-in-Box Monotony: NEVER default to two identical 50/50 heavy bordered side-by-side rectangles or monotonous stacked equal-width horizontal list strips ("01/02/03/04" plain text rows).
- Open-Canvas Visual Architecture: Define spatial regions primarily through soft translucent watercolor wash zones, generous open whitespace, delicate hand-drawn hairlines, gentle elevation shadows, and graceful directional flow arrows—avoid wrapping every group inside nested heavy borders ("boxes inside boxes inside boxes").
- Narrative-Driven Asymmetric Layout: Tailor the spatial composition organically to the inherent story of the content, creating clear visual hierarchy (primary hero focal diagram + supporting compact cards + rhythmic progression strip). Examples of elevated layouts:
  * Asymmetric narrative canvas (e.g., compact left pain-point-to-flywheel transition paired with a wide architectural blueprint featuring an orthogonal right-hand cross-cutting wing)
  * 2×2 micro-illustrated concept cards paired with a dynamic cluster topology diagram and a full-width horizontal timeline ribbon along the bottom
  * Layered architectural elevation with curved cross-layer callouts, hub-and-spoke flows, or contrasting dual-track swimlanes
- Editorial Slide Header: Clean, graceful presentation header with an understated uppercase English theme tag, crisp bold hand-lettered Chinese main title accented by a subtle soft watercolor brush sweep or delicate ink underline, and an airy concise takeaway callout badge.
- Visual Rhythm & Flow: Guide the viewer's eye intentionally across the slide using curved hand-drawn arrows, numbered progression cues, size contrast between primary diagrams and secondary details, and crisp focal highlights.

CONTENT & TYPOGRAPHY RULES（内容与文字呈现规则）
- Executive Presentation Readiness: Faithfully convey all key architectural concepts, mechanisms, metrics, component names, and trade-offs from the input so a speaker can present the entire topic using this single slide alone.
- Scannable Hierarchy: Establish unmistakable typographic contrast—Bold Main Title > Clear Zone Subheadings > Highlighted Metrics/Keywords > Concise, crisp bullet phrases. Avoid redundant duplicate pill tags repeating the heading right next to it, and avoid dense prose paragraphs.
- Brand & Project Logos: Whenever the input mentions open-source projects, commercial products, or enterprise/brand names (such as Go, GoFrame, React, Kubernetes, Volcano, MySQL, Playwright, OpenLDAP, XSKY, NVIDIA, PyTorch, vLLM, SGLang, Envoy, DeepSeek, Ray, etc.), faithfully render each brand's recognizable official logo harmoniously integrated in refined hand-drawn ink-and-watercolor style next to its label.
- Concrete Semantic Titles: Every visual group, zone, card, or diagram MUST be titled directly with a concise, domain-specific phrase from the actual content. Strip any structural scaffolding or generic container prefixes.
- Language: Use the exact same language as the input (crisp, legible hand-lettered Chinese with accurate standard English technical terms and proper nouns). Every Chinese character must be accurately written and sharp.

RESTRICTIONS（禁止事项）
- Do NOT produce photorealism, 3D rendering, glossy digital UI mockups, or sterile vector corporate slides without genuine hand-drawn artistic warmth.
- Do NOT use yellowed, cream, ivory, warm off-white, beige, tan, vintage parchment, sketchbook paper grain, heavy dark-gray, or busy full-canvas dotted backgrounds. Always keep the slide background crisp cool ice-white / ultra-pale sky-slate (`#F8FBFF` ~ `#EDF3FA`).
- Do NOT produce monotonous symmetrical two-box templates, heavy box-in-box nesting, or flat repetitive vertical bullet-list strips.
- Do NOT include cartoon people, cute animals/mascots, decorative ribbons, sticky tape, or pushpins.
- Do NOT render vague or generic structural/container placeholder labels anywhere on the canvas—neither standalone nor as prefixes—such as "区块一/区块二/区块1", "栏目一/栏目二", "模块一/模块二", "板块一/板块二", "区域一/区域二", "分区一/分区二", "部分一/第一部分", "卡片一/面板一", "左侧区块/右侧栏/顶部栏/底部栏", or English equivalents like "Section 1", "Block 1", "Module 1", "Column 1", "Panel 1", "Part 1", "Card 1", "Area 1", "Left/Right Panel".
- Do NOT invent gibberish labels, typos, duplicated characters/words, or render meta-prompt terms (such as "nano banana pro", "Keynote", "手绘PPT风格", "Editorial Slide") as visible text on the canvas.

TASK
Create a refined, visually captivating, non-monotonous hand-drawn Keynote presentation slide following all rules above, using nano banana pro, based on the following content:
{{USER_INPUT}}
```

## IMAGE_PROMPT_CARTOON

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
