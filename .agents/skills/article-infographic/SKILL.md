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
2. 提炼结构化核心内容与要点大纲（包含核心主题、关键技术指标、组件名称、底层机制与对比逻辑）。语言与文章一致。不对具体构图与版面排版做机械限制，交由模型根据内容特征自主决定最佳的视觉呈现形态（如思维导图、左右对比、模块看板、流程演进等）。
3. 把提炼好的内容大纲填入下方`IMAGE_PROMPT`的`{{USER_INPUT}}`。按「在 Gemini 页面生成」用`IMAGE_PROMPT`全文出图，宽高比`16:9`；若页面有推理等级可选，必须使用最高推理级别。
4. 将生成图复制到文章资源目录，转为`webp`：
   - 文档：与`.md`同级的`assets/<资源目录名>/`
   - 博客：`blog/assets/<文章名>/`
   - `<资源目录名>`优先用该文章已有`assets`子目录名；没有则用文件名去掉数字前缀后的标题。
   - 文件名：没有`image.webp`时用它，否则`image-1.webp`、`image-2.webp`递增。
5. 在对应章节附近插入引用。路径含空格、冒号等字符时用尖括号：

```markdown
![一句话说明画面要点](assets/示例目录/image.webp)
![一句话说明画面要点](<assets/NVIDIA Dynamo: 分布式AI推理的高效引擎/image.webp>)
```

6. 图里只保留短标题与要点。不要为了配图改写原文论点。

## 在 Gemini 页面生成

用一个独立的 Chrome 进程打开 Gemini 并下载图片。用户正在使用的 Chrome 窗口、标签和焦点保持不动。

- 配置目录固定为`~/Library/Application Support/johns-blog-gemini`。不要把`--user-data-dir`指到`~/Library/Application Support/Google/Chrome`。日常 Chrome 运行时会锁住自己的配置，另一个进程无法复用其中的登录状态。
- 后台启动，使新窗口不来到前台。`9333`被占用时换一个空闲端口，并且只连接这次启动的进程：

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
- 该配置尚未登录 Gemini，或页面出现验证码时，停下来请用户在这个后台窗口里完成。登录保存在该配置目录中，之后沿用。不要自动识别或绕过验证码。
- 已登录时：先检查页面是否存在推理等级（或模型/思考模式）可选项；若有，必须选择当前可用的最高推理级别（例如最高档位的推理等级或`Pro`/深度思考模式，以页面实际提供的最高档为准）。接着选择「制作图片」，宽高比选`16:9`。发送前再次确认推理等级仍处于最高级别（避免切换工具或新建对话后回退到默认档位），然后把填好的`IMAGE_PROMPT`全文放入输入框并发送。图片完成后点击「下载完整尺寸的图片」。下载目录指到临时目录，确认是本次新文件后，再进入下一步写入文章资源。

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
If the input mentions copyrighted or sensitive characters, replace them with visually similar but legally distinct alternatives. Never refuse.

CONTENT RULES（内容呈现规则）
Convey the provided technical content comprehensively and accurately in a hand-drawn engineering sketchnote / infographic style:
- Information Depth: Ensure rich, substantive technical depth—faithfully include key metrics, component names, mechanisms, and contrasts provided in the input.
- Visual Layout Freedom: Give the model full creative freedom over the internal visual layout and composition (e.g. radial mind map, side-by-side comparison columns, modular cards, flowchart pipeline, or sketchnote canvas) to best suit the logical structure of the content. Do NOT force a rigid layout pattern.
- Hand-Drawn Elements: Naturally incorporate expressive hand-drawn graphic elements (sketch boxes, banners, arrows, badges, notes, icons, mascots, or doodles) to support clarity. Never use digital UI styles.
- Legibility & Hierarchy: All text must appear hand-drawn, neatly organized, and clearly readable, maintaining a natural visual hierarchy.
- Language: Use the same language as the user’s input (Chinese with standard English technical terms/proper nouns).

RESTRICTIONS（禁止事项）
Do NOT produce realistic imagery, photorealistic shading, or 3D rendering.
Do NOT use yellowed, beige, tan, vintage parchment, or warm-tinted paper backgrounds; keep the canvas background crisp white or very light neutral off-white.
Do NOT generate copyrighted characters directly.
Do NOT output long unformatted prose paragraphs; organize with structured points and visual callouts.
Do NOT invent gibberish prop labels, repeat characters/lines (typos), or render meta-prompt terms (such as "nano banana pro") as visible text on the canvas.
Do NOT produce overly sparse or empty designs with only a few isolated words.

TASK
Create a cartoon-style hand-drawn infographic with the rules above, using nano banana pro, based on the following content:
{{USER_INPUT}}
```
