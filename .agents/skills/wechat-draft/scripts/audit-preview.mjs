#!/usr/bin/env node
/**
 * Audit generated WeChat preview directories for layout, styling, wide-code
 * wrapping, transparent/black-background images, and WeChat HTML constraints.
 *
 * Usage:
 *   node .agents/skills/wechat-draft/scripts/audit-preview.mjs <preview-dir> [...]
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { validateCaption } from './image-caption.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function repoRoot() {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: __dirname,
      encoding: 'utf8',
    }).trim();
  } catch {
    return path.resolve(__dirname, '../../../..');
  }
}
const ROOT = repoRoot();

const ALIGN_SYMBOL_RE = /[┌┐└┘├┤┬┴┼─│═║╔╗╚╝╠╣╦╩╬]|\+[-=+]{4,}\+|^\s*\|.*\|\s*$/m;

function chromeBinary() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  const found = candidates.find((item) => existsSync(item));
  if (!found) throw new Error('找不到 Chrome，无法执行排版布局审查');
  return found;
}

function runChrome(args) {
  return execFileSync(chromeBinary(), args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function decodeHtmlAttr(s) {
  return String(s)
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'");
}

async function inspectImageHealth(filePath) {
  const meta = await sharp(filePath).metadata();
  const { data, info } = await sharp(filePath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h, channels: c } = info;

  let transparentPx = 0;
  const total = w * h;
  const step = Math.max(1, Math.floor(total / 40000));
  let sampled = 0;
  for (let idx = 0; idx < total; idx += step) {
    sampled += 1;
    if (data[idx * c + 3] < 250) transparentPx += 1;
  }

  // Measure border luminance and pure-black pixel ratio along outer 3px frame
  const band = Math.min(3, Math.floor(Math.min(w, h) / 4));
  let edgeCount = 0;
  let edgeBlack = 0;
  let lumSum = 0;
  const edgeStep = Math.max(1, Math.floor(Math.max(w, h) / 300));
  for (let y = 0; y < h; y += edgeStep) {
    for (let x = 0; x < w; x += edgeStep) {
      if (x >= band && x < w - band && y >= band && y < h - band) continue;
      const i = (y * w + x) * c;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      lumSum += lum;
      edgeCount += 1;
      if (r < 18 && g < 18 && b < 18) edgeBlack += 1;
    }
  }

  return {
    format: meta.format,
    width: w,
    height: h,
    hasAlpha: Boolean(meta.hasAlpha),
    transparentRatio: sampled > 0 ? transparentPx / sampled : 0,
    edgeMeanLum: edgeCount > 0 ? lumSum / edgeCount : 255,
    edgeBlackRatio: edgeCount > 0 ? edgeBlack / edgeCount : 0,
  };
}

async function auditLayoutInChrome(bodyHtml) {
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const htmlPath = path.join(tmpdir(), `wechat-audit-${runId}.html`);
  const probeHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
html, body { margin: 0; padding: 0; background: #fff; }
.viewport { box-sizing: border-box; margin: 0; padding: 0; }
#v-mobile { width: 343px; }
#v-desktop { width: 649px; }
</style></head><body>
<div id="v-mobile" class="viewport">${bodyHtml}</div>
<div id="v-desktop" class="viewport">${bodyHtml}</div>
<script>
function measureBlocks(rootId) {
  const root = document.getElementById(rootId);
  const blocks = [];
  const allSections = Array.from(root.querySelectorAll('section'));
  for (const sec of allSections) {
    const bg = getComputedStyle(sec).backgroundColor;
    if (bg !== 'rgb(39, 40, 34)') continue;
    const lines = Array.from(sec.children).filter((el) => el.tagName === 'SECTION');
    if (!lines.length) continue;
    let maxWrappedRows = 1;
    let wrappedCount = 0;
    let worstLineText = '';
    let hasAlignWrapped = false;
    for (const line of lines) {
      const cs = getComputedStyle(line);
      const lh = parseFloat(cs.lineHeight) || 21.45;
      const h = line.getBoundingClientRect().height;
      const rows = Math.max(1, Math.round(h / lh));
      if (rows > 1) {
        wrappedCount += 1;
        const txt = (line.textContent || '').replace(/\\u00a0/g, ' ');
        if (rows > maxWrappedRows) {
          maxWrappedRows = rows;
          worstLineText = txt.slice(0, 90);
        }
        if (/[┌┐└┘├┤┬┴┼─│═║╔╗╚╝╠╣╦╩╬]|\\+[-=+]{4,}\\+|^\\s*\\|.*\\|\\s*$/.test(txt)) {
          hasAlignWrapped = true;
        }
      }
    }
    blocks.push({
      lineCount: lines.length,
      wrappedCount,
      maxWrappedRows,
      hasAlignWrapped,
      worstLineText,
    });
  }
  return blocks;
}

function measureCaptions(rootId) {
  const root = document.getElementById(rootId);
  const captions = [];
  for (const img of root.querySelectorAll('img')) {
    const next = img.nextElementSibling;
    if (!next || next.tagName !== 'P') continue;
    const text = (next.textContent || '').trim();
    if (!text) continue;
    const cs = getComputedStyle(next);
    const lh = parseFloat(cs.lineHeight) || 19.5;
    const h = next.getBoundingClientRect().height;
    const rows = Math.max(1, Math.round(h / lh));
    captions.push({
      src: img.getAttribute('src') || '',
      alt: img.getAttribute('alt') || '',
      title: img.getAttribute('title') || '',
      text,
      rows,
    });
  }
  return captions;
}

const report = {
  mobile: measureBlocks('v-mobile'),
  desktop: measureBlocks('v-desktop'),
  mobileCaptions: measureCaptions('v-mobile'),
};
document.documentElement.setAttribute('data-audit', JSON.stringify(report));
</script></body></html>`;

  await writeFile(htmlPath, probeHtml, 'utf8');
  try {
    const dom = runChrome([
      '--headless',
      '--disable-gpu',
      '--no-sandbox',
      '--allow-file-access-from-files',
      '--hide-scrollbars',
      '--window-size=900,800',
      '--virtual-time-budget=15000',
      '--dump-dom',
      pathToFileURL(htmlPath).href,
    ]);
    const m = dom.match(/data-audit="([^"]+)"/);
    if (!m) throw new Error('Chrome 排版审查未返回结果');
    return JSON.parse(decodeHtmlAttr(m[1]));
  } finally {
    await rm(htmlPath, { force: true });
  }
}

async function auditOne(previewDir) {
  const dir = path.resolve(previewDir);
  const errors = [];
  const warnings = [];

  const metaPath = path.join(dir, 'meta.json');
  const htmlPath = path.join(dir, 'wechat-body.html');
  const imgDir = path.join(dir, 'images');

  if (!existsSync(metaPath) || !existsSync(htmlPath)) {
    return {
      slug: path.basename(dir),
      errors: [`缺少 meta.json 或 wechat-body.html: ${dir}`],
      warnings: [],
      stats: {},
    };
  }

  const meta = JSON.parse(await readFile(metaPath, 'utf8'));
  const html = await readFile(htmlPath, 'utf8');

  // 1. Metadata & HTML hygiene checks
  if (!meta.title || meta.title.length > 64) {
    errors.push(`标题长度异常 (${meta.title ? meta.title.length : 0} 字符，上限 64)`);
  }
  if ((meta.digest || '').length > 120) {
    errors.push(`摘要超长 (${meta.digest.length} 字符，上限 120)`);
  }
  if (/<table\b/i.test(html)) errors.push('正文残留原始 <table> 标签，未转为高清图片');
  if (/<!--WX_(?:TABLE|CODE):/i.test(html)) errors.push('正文残留未替换的图片占位符');
  if (/<NW\b|className=|whiteSpace:/i.test(html)) errors.push('正文残留未清理的 MDX/JSX 标签');
  const rawBold = html.match(/\*\*[^*<>\n]{1,40}\*\*/g) || [];
  if (rawBold.length > 0) {
    warnings.push(`正文检测到疑似未渲染的加粗标记 (${rawBold.length} 处): ${rawBold.slice(0, 2).join(', ')}`);
  }
  if (/>[0-9.\u200b\s]*参考资料(?:与延伸阅读)?<\/section>/i.test(html)) {
    errors.push('正文残留「参考资料」章节');
  }
  const badHrefs = [...html.matchAll(/href="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((u) => !/^https?:\/\//i.test(u));
  if (badHrefs.length > 0) {
    errors.push(`存在非 http(s) 链接，微信将报 64562: ${badHrefs.slice(0, 3).join(', ')}`);
  }
  const quotedStyles = [...html.matchAll(/\bstyle="([^"]*(?:'|&#39;|&#x27;|&apos;)[^"]*)"/gi)];
  if (quotedStyles.length > 0) {
    errors.push(
      `存在含单引号或实体引号的 style 属性 (${quotedStyles.length} 处)，微信多图文二次保存会整条清空为 style=""（请移除 font-family 等处的单引号）: ${quotedStyles[0][1].slice(0, 80)}`,
    );
  }
  const emptyStyles = html.match(/\bstyle=""/gi) || [];
  if (emptyStyles.length > 0) {
    errors.push(`正文存在被清空的 style="" 属性 (${emptyStyles.length} 处)`);
  }

  // 2. Cover checks
  if (meta.cover) {
    const cover235 = path.join(imgDir, 'cover-235.jpg');
    const cover11 = path.join(imgDir, 'cover-11.jpg');
    if (!existsSync(cover235)) {
      errors.push('缺少 2.35:1 封面 images/cover-235.jpg');
    } else {
      const m235 = await inspectImageHealth(cover235);
      if (m235.width !== 1080 || m235.height !== 460) {
        errors.push(`封面尺寸不是 1080x460 (实为 ${m235.width}x${m235.height})`);
      }
      if (m235.transparentRatio > 0) errors.push('cover-235.jpg 含透明像素');
    }
    if (!existsSync(cover11)) {
      errors.push('缺少 1:1 封面 images/cover-11.jpg');
    } else {
      const m11 = await inspectImageHealth(cover11);
      if (m11.width !== 460 || m11.height !== 460) {
        errors.push(`1:1 封面尺寸不是 460x460 (实为 ${m11.width}x${m11.height})`);
      }
    }
  }

  // Build optional map of source images with alpha transparency from sourceMarkdown
  const transparentSourceBases = new Set();
  if (meta.sourceMarkdown) {
    const mdAbs = path.resolve(ROOT, meta.sourceMarkdown);
    if (existsSync(mdAbs)) {
      const mdDir = path.dirname(mdAbs);
      const mdText = await readFile(mdAbs, 'utf8');
      for (const m of mdText.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
        const href = m[1].trim().replace(/^<|>$/g, '').split(/\s+["']/)[0];
        const absSrc = path.resolve(mdDir, href);
        if (!existsSync(absSrc)) continue;
        try {
          const srcMeta = await sharp(absSrc).metadata();
          if (srcMeta.hasAlpha) {
            const srcHealth = await inspectImageHealth(absSrc);
            if (srcHealth.transparentRatio >= 0.03) {
              transparentSourceBases.add(path.basename(href, path.extname(href)).replace(/\s+/g, '-'));
            }
          }
        } catch {
          // ignore non-image references
        }
      }
    }
  }

  // 3. Body images transparency & black-background checks
  const imgSrcs = [...new Set([...html.matchAll(/src="(images\/[^"]+)"/g)].map((m) => m[1]))];
  let tableImgCount = 0;
  let codeImgCount = 0;
  let mermaidImgCount = 0;
  for (const relSrc of imgSrcs) {
    const fileName = path.basename(relSrc);
    const abs = path.join(dir, relSrc);
    if (!existsSync(abs)) {
      errors.push(`正文引用的图片不存在: ${relSrc}`);
      continue;
    }
    if (/^table-\d+\.png$/.test(fileName)) tableImgCount += 1;
    else if (/^code-\d+\.png$/.test(fileName)) codeImgCount += 1;
    else if (/^mermaid-\d+\.png$/.test(fileName)) mermaidImgCount += 1;

    if (fileName.toLowerCase().endsWith('.gif')) continue;
    const info = await inspectImageHealth(abs);
    if (info.width === 0 || info.height === 0) {
      errors.push(`图片损坏 (0尺寸): ${fileName}`);
      continue;
    }
    if (info.transparentRatio > 0.001) {
      errors.push(
        `图片含透明背景 (${(info.transparentRatio * 100).toFixed(1)}%)，微信渲染易变黑底: ${fileName}`,
      );
    }
    const baseKey = path.basename(fileName, path.extname(fileName));
    if (transparentSourceBases.has(baseKey) && info.edgeMeanLum < 180) {
      errors.push(
        `透明背景源图未正确铺浅色实底 (输出四边亮度 ${info.edgeMeanLum.toFixed(1)}): ${fileName}`,
      );
    } else if (info.edgeBlackRatio >= 0.85 && info.edgeMeanLum < 20) {
      warnings.push(
        `图片四边为大面积纯黑 (黑边 ${(info.edgeBlackRatio * 100).toFixed(0)}%, 亮度 ${info.edgeMeanLum.toFixed(1)})，请确认是否为真实深色实拍图: ${fileName}`,
      );
    }
    if (/^code-\d+\.png$/.test(fileName) && info.width > 2400) {
      warnings.push(`代码图片较宽 (${info.width}x${info.height})，手机端缩放后请确认字号可读: ${fileName}`);
    }
  }

  // 4. Real Chrome layout audit for remaining text code blocks & image captions
  const layout = await auditLayoutInChrome(html);
  const textCodeBlocks = layout.desktop.length;
  for (let i = 0; i < layout.desktop.length; i += 1) {
    const d = layout.desktop[i];
    const m = layout.mobile[i];
    if (d.hasAlignWrapped || m.hasAlignWrapped) {
      errors.push(
        `文本代码块 #${i + 1} 含 ASCII 表格/盒线对齐符却发生折行，必须改为高清代码图片: "${m.worstLineText || d.worstLineText}"`,
      );
    } else if (d.maxWrappedRows > 1) {
      errors.push(
        `文本代码块 #${i + 1} 在桌面视口(649px)仍折成 ${d.maxWrappedRows} 行，行宽过宽应转图片: "${d.worstLineText}"`,
      );
    } else if (m.maxWrappedRows >= 3) {
      errors.push(
        `文本代码块 #${i + 1} 在手机视口(343px)单行折成 ${m.maxWrappedRows} 行导致布局混乱，应转图片: "${m.worstLineText}"`,
      );
    } else if (m.wrappedCount > 0 && ALIGN_SYMBOL_RE.test(m.worstLineText || '')) {
      errors.push(`文本代码块 #${i + 1} 含对齐符号在移动端折行: "${m.worstLineText}"`);
    }
  }

  // 5. Image caption conciseness & single-line rendering checks
  const mobileCaptions = layout.mobileCaptions || [];
  let maxCaptionWidth = 0;
  for (let i = 0; i < mobileCaptions.length; i += 1) {
    const cap = mobileCaptions[i];
    const check = validateCaption(cap.text);
    if (check.width > maxCaptionWidth) maxCaptionWidth = check.width;
    if (!check.ok) {
      errors.push(
        `图片图注 #${i + 1} (${cap.src}) 不符合精简规范: "${cap.text}" (${check.errors.join('；')})`,
      );
    } else if (cap.rows > 1) {
      errors.push(
        `图片图注 #${i + 1} (${cap.src}) 在手机视口(343px)折成 ${cap.rows} 行，请进一步精简: "${cap.text}"`,
      );
    }
    if (cap.alt !== cap.text || cap.title !== cap.text) {
      errors.push(
        `图片 #${i + 1} (${cap.src}) 的 alt/title/图下说明不一致，三处须保持同一句精简图题`,
      );
    }
  }

  return {
    slug: path.basename(dir),
    title: meta.title,
    errors,
    warnings,
    stats: {
      images: imgSrcs.length,
      tables: tableImgCount,
      codeImages: codeImgCount,
      mermaid: mermaidImgCount,
      textCodeBlocks,
      captions: mobileCaptions.length,
      maxCaptionWidth,
    },
  };
}

async function main() {
  const dirs = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!dirs.length) {
    console.error('usage: node .agents/skills/wechat-draft/scripts/audit-preview.mjs <preview-dir> [...]');
    process.exit(2);
  }

  let totalErrors = 0;
  let totalWarnings = 0;
  for (const dir of dirs) {
    const res = await auditOne(dir);
    const s = res.stats;
    const summary = s.images !== undefined
      ? `imgs=${s.images} (tables=${s.tables}, codeImgs=${s.codeImages}, mermaid=${s.mermaid}, textCodes=${s.textCodeBlocks}, captions=${s.captions} maxW=${s.maxCaptionWidth})`
      : '';
    const status = res.errors.length === 0 ? 'PASS' : 'FAIL';
    console.log(`[${status}] ${res.slug} | ${summary}`);
    for (const w of res.warnings) {
      console.log(`  WARN: ${w}`);
      totalWarnings += 1;
    }
    for (const e of res.errors) {
      console.log(`  ERR : ${e}`);
      totalErrors += 1;
    }
  }

  if (totalErrors > 0) {
    console.log(`AUDIT_FAILED errors=${totalErrors} warnings=${totalWarnings}`);
    process.exit(1);
  }
  console.log(`AUDIT_OK dirs=${dirs.length} warnings=${totalWarnings}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
