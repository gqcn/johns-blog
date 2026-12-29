#!/usr/bin/env node
/**
 * Render wide or alignment-sensitive code blocks (ASCII tables/diagrams,
 * wide formulas, long commands/configs) into crisp 2x Retina PNG cards
 * with solid white outer margins (no alpha/black background in WeChat)
 * and okaidia syntax highlighting matching text code blocks.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';

// Bump whenever code-card typography, styling, or layout rules change so
// cached code PNGs are automatically redrawn.
export const CODE_RENDERER_VERSION = 'code-chrome-v1';

const SHOT_PAD_X = 14;
const SHOT_PAD_Y = 12;
const BATCH_GAP_Y = 36;
const MAX_BATCH_HEIGHT = 4800;

// Logical CSS width bounds (px) for rendered code cards.
// Keeps short formulas legible while letting ~118-column commands stay single-line
// and preventing 180+ char one-liners from making the whole card unreadable on mobile.
const MIN_CARD_WIDTH = 560;
const MAX_WRAP_CARD_WIDTH = 1040;
const MAX_NOWRAP_CARD_WIDTH = 1440;

const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const UNICODE_BOX_RE = /[┌┐└┘├┤┬┴┼─│═║╔╗╚╝╠╣╦╩╬]/;
const ASCII_RULE_RE = /^\s*\+[-=+]{4,}\+\s*$/;
const ASCII_PIPE_ROW_RE = /^\s*\|.*\|\s*$/;
const TREE_LINE_RE = /^[ \t│├└─]*[├└]─+\s+\S/;
const FORMULA_HINT_RE = /[=≈≤≥÷×±∑∏∫√→←]|FLOPs|Byte|TFLOPS|TB\/s|GB\/s|min\(|max\(/;

export function visualWidth(line) {
  let w = 0;
  for (const ch of String(line || '').replace(/\t/g, '    ')) {
    w += CJK_RE.test(ch) ? 2 : 1;
  }
  return w;
}

function longestUnbreakableToken(line) {
  const expanded = String(line || '').replace(/\t/g, '    ');
  let best = 0;
  for (const tok of expanded.split(/\s+/)) {
    const w = visualWidth(tok);
    if (w > best) best = w;
  }
  return best;
}

/**
 * Decide whether a Markdown fenced code block should be rendered as a
 * Retina PNG card to prevent ugly line-wrapping/layout collapse in WeChat.
 *
 * Returns `{ asImage: boolean, reason: string, preserveNoWrap: boolean, maxWidth: number }`.
 */
export function classifyCodeBlock(text, lang) {
  const rawLang = String(lang || '').trim().toLowerCase();
  const isPlain = !rawLang || ['text', 'txt', 'plaintext', 'plain'].includes(rawLang);
  const source = String(text || '').replace(/\n$/, '');
  const lines = source.split('\n');
  const widths = lines.map(visualWidth);
  const maxWidth = widths.length ? Math.max(...widths) : 0;
  const maxToken = lines.reduce((acc, l) => Math.max(acc, longestUnbreakableToken(l)), 0);

  let asciiRuleCount = 0;
  let asciiPipeCount = 0;
  let unicodeBoxCount = 0;
  let treeLineCount = 0;
  let alignedColLines = 0;

  for (const line of lines) {
    if (ASCII_RULE_RE.test(line)) asciiRuleCount += 1;
    if (ASCII_PIPE_ROW_RE.test(line)) asciiPipeCount += 1;
    if (UNICODE_BOX_RE.test(line)) unicodeBoxCount += 1;
    if (TREE_LINE_RE.test(line)) treeLineCount += 1;
    // Detect tabular terminal output (multiple interior gaps of >=3 spaces)
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('//')) {
      const gaps = trimmed.match(/ {3,}/g);
      if (gaps && gaps.length >= 2) alignedColLines += 1;
    }
  }

  const isAsciiTable = asciiRuleCount >= 2 || (asciiRuleCount >= 1 && asciiPipeCount >= 2) || asciiPipeCount >= 4;
  const isBoxOrTree = unicodeBoxCount >= 2 || treeLineCount >= 2;
  const isAlignedColumns = isPlain && alignedColLines >= 3;

  if (isAsciiTable && maxWidth > 42) {
    return { asImage: true, reason: 'ascii-table', preserveNoWrap: true, maxWidth };
  }
  if (isBoxOrTree && maxWidth > 42) {
    return { asImage: true, reason: 'box-or-tree', preserveNoWrap: true, maxWidth };
  }
  if (isAlignedColumns && maxWidth > 46) {
    return { asImage: true, reason: 'aligned-output', preserveNoWrap: true, maxWidth };
  }
  if (isPlain && lines.length <= 6 && FORMULA_HINT_RE.test(source) && maxWidth > 46) {
    return { asImage: true, reason: 'wide-formula', preserveNoWrap: false, maxWidth };
  }
  if (maxToken > 46) {
    return { asImage: true, reason: 'long-token', preserveNoWrap: false, maxWidth };
  }
  if (maxWidth > 76) {
    return { asImage: true, reason: 'wide-lines', preserveNoWrap: false, maxWidth };
  }
  return { asImage: false, reason: 'text-ok', preserveNoWrap: false, maxWidth };
}

function chromeBinary() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  const found = candidates.find((item) => existsSync(item));
  if (!found) throw new Error('找不到 Chrome，无法将宽代码块渲染为图片');
  return found;
}

function runChrome(args) {
  return execFileSync(chromeBinary(), args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 90000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function badgeLabel(lang, reason) {
  const clean = String(lang || '').trim();
  if (clean && !['text', 'txt', 'plaintext', 'plain'].includes(clean.toLowerCase())) {
    return clean.toUpperCase();
  }
  if (reason === 'ascii-table' || reason === 'aligned-output') return 'OUTPUT';
  if (reason === 'wide-formula') return 'FORMULA';
  if (reason === 'box-or-tree') return 'DIAGRAM';
  return 'TEXT';
}

// Insert soft break hints (<wbr>) after commas, slashes, and equals signs inside
// text nodes of very long wrapped lines so long CLI flag lists / URLs wrap
// cleanly at separators rather than mid-word.
function insertSoftBreaksInHtml(lineHtml) {
  return String(lineHtml)
    .split(/(<[^>]+>|&[a-zA-Z0-9#]+;)/g)
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part.replace(/([,/;=])/g, '$1<wbr>');
    })
    .join('');
}

function codeCss() {
  return `
*, *::before, *::after {
  box-sizing: border-box;
}
html, body {
  margin: 0;
  padding: 0;
  background: #ffffff;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
.wx-code-shot {
  display: inline-block;
  padding: ${SHOT_PAD_Y}px ${SHOT_PAD_X}px;
  background: #ffffff;
}
.wx-code-card {
  border-radius: 10px;
  background: #272822;
  border: 1px solid #3a3c34;
  box-shadow: 0 3px 12px rgba(23, 43, 77, 0.10);
  overflow: hidden;
}
.wx-code-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 14px;
  background: #1f201b;
  border-bottom: 1px solid #33352e;
}
.wx-code-dots {
  display: flex;
  align-items: center;
  gap: 6px;
}
.wx-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  display: inline-block;
}
.wx-dot-r { background: #ff5f56; }
.wx-dot-y { background: #ffbd2e; }
.wx-dot-g { background: #27c93f; }
.wx-code-lang {
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: #9ba3ad;
}
.wx-code-body {
  padding: 14px 18px 16px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'PingFang SC', 'Hiragino Sans GB', monospace;
  font-size: 13.5px;
  line-height: 1.65;
  color: #f8f8f2;
  tab-size: 4;
}
.wx-code-body.wx-formula {
  font-size: 15px;
  line-height: 1.75;
  padding: 16px 20px;
}
.wx-code-body.wx-nowrap .wx-code-line {
  white-space: pre;
}
.wx-code-body.wx-wrap .wx-code-line {
  white-space: pre-wrap;
  word-break: normal;
  overflow-wrap: break-word;
}
.wx-code-line {
  min-height: 1.65em;
  text-align: left;
}
`;
}

function renderCardMarkup(item) {
  const isFormula = item.reason === 'wide-formula';
  const bodyCls = [
    'wx-code-body',
    item.preserveNoWrap ? 'wx-nowrap' : 'wx-wrap',
    isFormula ? 'wx-formula' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const linesHtml = item.highlightedLines
    .map((line) => {
      const processed = item.preserveNoWrap ? line : insertSoftBreaksInHtml(line);
      return `<div class="wx-code-line">${processed || '&#160;'}</div>`;
    })
    .join('');
  const label = escapeHtml(badgeLabel(item.lang, item.reason));
  return `<div class="wx-code-card"><div class="wx-code-bar"><div class="wx-code-dots"><span class="wx-dot wx-dot-r"></span><span class="wx-dot wx-dot-y"></span><span class="wx-dot wx-dot-g"></span></div><span class="wx-code-lang">${label}</span></div><div class="${bodyCls}">${linesHtml}</div></div>`;
}

function measurePageHtml(items) {
  const blocks = items
    .map((item) => {
      const maxW = item.preserveNoWrap ? MAX_NOWRAP_CARD_WIDTH : MAX_WRAP_CARD_WIDTH;
      return `<div class="wx-code-shot" data-id="${item.id}" data-maxw="${maxW}" data-nowrap="${item.preserveNoWrap ? '1' : '0'}">${renderCardMarkup(item)}</div>`;
    })
    .join('\n');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${codeCss()}
body { width: 3200px; }
.wx-code-shot { display: block; width: max-content; margin-bottom: 24px; }
.wx-code-shot .wx-code-line { white-space: pre !important; }
</style></head><body>${blocks}
<script>
const results = [];
for (const shot of Array.from(document.querySelectorAll('.wx-code-shot'))) {
  const id = shot.getAttribute('data-id');
  const maxW = Number(shot.getAttribute('data-maxw'));
  const noWrap = shot.getAttribute('data-nowrap') === '1';
  const card = shot.querySelector('.wx-code-card');
  const naturalW = Math.ceil(card.getBoundingClientRect().width);
  let targetCardW = Math.max(${MIN_CARD_WIDTH}, naturalW + 4);
  if (!noWrap && targetCardW > maxW) targetCardW = maxW;
  if (noWrap && targetCardW > maxW) {
    // Still allow ASCII tables to expand cleanly without breaking lines
    targetCardW = naturalW + 4;
  }
  card.style.width = targetCardW + 'px';
  // Restore intended wrapping rule for final height measurement
  const body = card.querySelector('.wx-code-body');
  if (!noWrap) {
    for (const line of Array.from(body.querySelectorAll('.wx-code-line'))) {
      line.style.setProperty('white-space', 'pre-wrap', 'important');
    }
  }
  const rect = shot.getBoundingClientRect();
  results.push({
    id,
    cardWidth: Math.ceil(targetCardW),
    shotWidth: Math.ceil(rect.width),
    shotHeight: Math.ceil(rect.height),
  });
}
document.documentElement.setAttribute('data-layouts', JSON.stringify(results));
</script></body></html>`;
}

function batchShotHtml(batchItems, pageW, pageH) {
  const blocks = batchItems
    .map(
      (item) =>
        `<div class="wx-code-shot" data-id="${item.id}" style="position:absolute;left:0;top:${item.top}px;"><div style="width:${item.layout.cardWidth}px">${renderCardMarkup(item)}</div></div>`,
    )
    .join('\n');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${codeCss()}
html, body { position: relative; width: ${pageW}px; height: ${pageH}px; background: #ffffff; }
.wx-code-card { width: 100%; }
</style></head><body>${blocks}</body></html>`;
}

function decodeHtmlAttr(s) {
  return String(s)
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'");
}

function chooseDpr(maxHeight) {
  if (maxHeight > 11000) return 1;
  if (maxHeight > 6500) return 1.5;
  return 2;
}

/**
 * Render wide code blocks `{ lang, reason, preserveNoWrap, highlightedLines, outPath }`
 * into crisp 2x Retina PNGs with opaque white outer margins.
 */
export async function renderCodeBlocksToPngs(jobs, { cacheFile }) {
  if (!jobs.length) return [];

  let cache = {};
  if (cacheFile && existsSync(cacheFile)) {
    try {
      cache = JSON.parse(await readFile(cacheFile, 'utf8'));
    } catch {
      cache = {};
    }
  }

  const statuses = new Array(jobs.length).fill('cached');
  const pending = [];

  for (let i = 0; i < jobs.length; i += 1) {
    const item = jobs[i];
    const key = path.basename(item.outPath);
    const sig = JSON.stringify({
      v: CODE_RENDERER_VERSION,
      lang: item.lang,
      reason: item.reason,
      preserveNoWrap: item.preserveNoWrap,
      lines: item.highlightedLines,
    });
    const hash = createHash('sha1').update(sig).digest('hex');
    if (existsSync(item.outPath) && cache[key] === hash) {
      statuses[i] = 'cached';
    } else {
      pending.push({
        ...item,
        id: String(i),
        index: i,
        key,
        hash,
      });
    }
  }

  if (!pending.length) return statuses;

  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const measureHtmlPath = path.join(tmpdir(), `wechat-codes-measure-${runId}.html`);
  await writeFile(measureHtmlPath, measurePageHtml(pending), 'utf8');

  const common = [
    '--headless',
    '--disable-gpu',
    '--no-sandbox',
    '--allow-file-access-from-files',
    '--hide-scrollbars',
    '--default-background-color=FFFFFFFF',
    '--virtual-time-budget=20000',
  ];

  let layouts;
  try {
    const dom = runChrome([
      ...common,
      '--force-device-scale-factor=2',
      '--window-size=2000,1400',
      '--dump-dom',
      pathToFileURL(measureHtmlPath).href,
    ]);
    const m = dom.match(/data-layouts="([^"]+)"/);
    if (!m) throw new Error('代码图片布局计算未返回尺寸');
    layouts = JSON.parse(decodeHtmlAttr(m[1]));
  } finally {
    await rm(measureHtmlPath, { force: true });
  }

  const layoutById = new Map(layouts.map((l) => [String(l.id), l]));

  const batches = [];
  let cur = [];
  let curH = 0;
  for (const item of pending) {
    const layout = layoutById.get(item.id);
    if (!layout) throw new Error(`代码块 ${item.index + 1} 未获得布局结果`);
    const slotH = layout.shotHeight + BATCH_GAP_Y;
    if (cur.length > 0 && (curH + slotH > MAX_BATCH_HEIGHT || layout.shotHeight > MAX_BATCH_HEIGHT)) {
      batches.push(cur);
      cur = [];
      curH = 0;
    }
    cur.push({ ...item, layout, top: curH });
    curH += slotH;
    if (layout.shotHeight > MAX_BATCH_HEIGHT) {
      batches.push(cur);
      cur = [];
      curH = 0;
    }
  }
  if (cur.length) batches.push(cur);

  for (let b = 0; b < batches.length; b += 1) {
    const batch = batches[b];
    const pageW = Math.max(...batch.map((x) => x.layout.shotWidth)) + 16;
    const last = batch[batch.length - 1];
    const pageH = last.top + last.layout.shotHeight + 24;
    const dpr = chooseDpr(pageH);

    const htmlPath = path.join(tmpdir(), `wechat-codes-batch-${runId}-${b}.html`);
    const shotPath = path.join(tmpdir(), `wechat-codes-batch-${runId}-${b}.png`);
    await writeFile(htmlPath, batchShotHtml(batch, pageW, pageH), 'utf8');

    try {
      runChrome([
        ...common,
        `--force-device-scale-factor=${dpr}`,
        `--window-size=${pageW},${pageH}`,
        `--screenshot=${shotPath}`,
        pathToFileURL(htmlPath).href,
      ]);

      const meta = await sharp(shotPath, { limitInputPixels: false }).metadata();
      const maxImgW = meta.width || Math.round(pageW * dpr);
      const maxImgH = meta.height || Math.round(pageH * dpr);

      for (const item of batch) {
        const left = 0;
        const top = Math.min(maxImgH - 1, Math.round(item.top * dpr));
        const width = Math.min(maxImgW - left, Math.round(item.layout.shotWidth * dpr));
        const height = Math.min(maxImgH - top, Math.round(item.layout.shotHeight * dpr));
        await sharp(shotPath, { limitInputPixels: false })
          .extract({ left, top, width, height })
          .flatten({ background: '#ffffff' })
          .png({ compressionLevel: 9 })
          .toFile(item.outPath);
        cache[item.key] = item.hash;
        statuses[item.index] = 'ok';
      }
    } finally {
      await rm(htmlPath, { force: true });
      await rm(shotPath, { force: true });
    }
  }

  if (cacheFile) {
    await writeFile(cacheFile, JSON.stringify(cache), 'utf8');
  }

  return statuses;
}
