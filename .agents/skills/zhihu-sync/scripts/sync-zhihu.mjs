#!/usr/bin/env node
/**
 * Sync (draft or publish/update) a johns-blog Markdown article to Zhihu Zhuanlan
 * via an isolated persistent Chrome CDP session (default profile:
 * ~/Library/Application Support/johns-blog-zhihu, port 9336).
 *
 * Usage:
 *   node .agents/skills/zhihu-sync/scripts/sync-zhihu.mjs <markdown-path> [options]
 *   node .agents/skills/zhihu-sync/scripts/sync-zhihu.mjs --check-login [--port 9336]
 *
 * Options:
 *   --column <name>        Target Zhihu column name (defaults by repo path prefix)
 *   --no-column            Publish to personal articles without binding a column
 *   --topics <a,b,c>       Comma-separated Zhihu topics (up to 3)
 *   --draft-only           Save/audit draft only without publishing (default)
 *   --publish              Publish directly (or update when --article-url is set)
 *   --article-url <url>    Existing Zhihu /p/<id> or /p/<id>/edit URL to update in place
 *   --prepare-only         Build HTML + render Mermaid/tables/images & run pre-flight audit only
 *   --captions <json>      JSON file mapping image href/basename/#index to concise captions
 *   --check-login          Verify isolated Chrome login state and list owned columns
 *   --port <num>           Chrome CDP port (default: 9336)
 *   --upload-delay <ms>    Delay between consecutive CDN image uploads (default: 1400)
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Marked, Renderer } from 'marked';
import {
  classifyCharacter,
  classifyPrecedingCharacter,
  isCjk,
  isCjkOrIvs,
  isNonCjkPunctuation,
  isSpaceOrPunctuation,
  isUnicodeWhitespace,
} from 'micromark-extension-cjk-friendly-util';
import sharp from 'sharp';
import {
  formatCaptionTodoReport,
  loadCaptionOverrides,
  normalizeImageHrefKey,
  resolveImageCaption,
  validateCaption,
} from '../../wechat-draft/scripts/image-caption.mjs';
import { renderTablesToPngs } from '../../wechat-draft/scripts/render-table.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SKILL_ROOT = path.resolve(__dirname, '..');
const PREVIEW_ROOT = path.join(SKILL_ROOT, 'preview');

function resolveRepoRoot() {
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: __dirname,
      encoding: 'utf8',
    }).trim();
    if (out) return out;
  } catch {
    // ignore
  }
  return path.resolve(__dirname, '../../../..');
}

const REPO = resolveRepoRoot();
const CHROME_PROFILE_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'johns-blog-zhihu');
const MERMAID_RENDERER = 'mermaid-11.5.0-chrome-v2';

// Longer prefixes first. Target columns must already exist and be approved on the Zhihu account.
const COLUMN_BY_PREFIX = [
  ['docs/docs/1000-AI技术/100-技术专栏/100-AI Infra千卡集群实战/', 'AI Infra千卡集群实战'],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const opts = {
    mdPath: null,
    column: null,
    noColumn: false,
    topics: [],
    port: 9336,
    publish: false,
    prepareOnly: false,
    checkLogin: false,
    articleUrl: null,
    captionsFile: null,
    uploadDelay: 1400,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      return argv[++i];
    };
    if (a === '--column') opts.column = next();
    else if (a === '--no-column') opts.noColumn = true;
    else if (a === '--topics') opts.topics = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--port') opts.port = Number(next());
    else if (a === '--article-url' || a === '--draft-url') opts.articleUrl = next();
    else if (a === '--captions') opts.captionsFile = path.resolve(next());
    else if (a.startsWith('--captions=')) opts.captionsFile = path.resolve(a.slice('--captions='.length));
    else if (a === '--upload-delay') opts.uploadDelay = Number(next());
    else if (a === '--publish') opts.publish = true;
    else if (a === '--draft-only') opts.publish = false;
    else if (a === '--prepare-only') opts.prepareOnly = true;
    else if (a === '--check-login') opts.checkLogin = true;
    else if (!a.startsWith('--') && !opts.mdPath) opts.mdPath = path.resolve(a);
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!opts.checkLogin && !opts.mdPath) {
    throw new Error('Usage: node sync-zhihu.mjs <markdown-path> [--column <name>] [--topics a,b,c] [--draft-only|--publish]');
  }
  return opts;
}

function defaultColumnForMarkdown(mdPath) {
  const rel = path.relative(REPO, mdPath).split(path.sep).join('/');
  for (const [prefix, colName] of COLUMN_BY_PREFIX) {
    if (rel.startsWith(prefix)) return colName;
  }
  return null;
}

// ---------- Markdown, Frontmatter & Reference Stripping ----------

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseYamlScalar(yaml, key) {
  const dq = yaml.match(new RegExp(`^${key}:\\s*"((?:\\\\.|[^"\\\\])*)"`, 'm'));
  if (dq) {
    try {
      return JSON.parse(`"${dq[1]}"`).trim();
    } catch {
      return dq[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
    }
  }
  const sq = yaml.match(new RegExp(`^${key}:\\s*'((?:''|[^'])*)'`, 'm'));
  if (sq) return sq[1].replace(/''/g, "'").trim();
  const plain = yaml.match(new RegExp(`^${key}:\\s*(\\S.*)$`, 'm'));
  return plain ? plain[1].trim() : '';
}

function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: raw };
  const yaml = m[1];
  const body = raw.slice(m[0].length);
  const meta = {};
  const title = parseYamlScalar(yaml, 'title');
  const slug = parseYamlScalar(yaml, 'slug');
  const desc = parseYamlScalar(yaml, 'description');
  if (title) meta.title = title;
  if (slug) meta.slug = slug.replace(/^\//, '');
  if (desc) meta.description = desc;
  return { meta, body };
}

function resolveHref(href) {
  const value = String(href || '').trim();
  if (!value || value.startsWith('#') || value.toLowerCase().startsWith('mailto:')) return '';
  if (value.startsWith('/') && !value.startsWith('//')) return `https://johng.cn${value}`;
  if (value.startsWith('//')) return `https:${value}`;
  if (/^https?:\/\//i.test(value)) return value;
  return '';
}

function cleanAssetHref(raw) {
  let href = String(raw).trim().replace(/^<|>$/g, '');
  const quoted = href.match(/^(\S+)\s+["'][^"']*["']$/);
  if (quoted) href = quoted[1];
  return href;
}

function resolveAsset(mdDir, href) {
  const direct = path.resolve(mdDir, href);
  if (fs.existsSync(direct)) return direct;
  if (href.startsWith('/')) {
    const fromStatic = path.join(REPO, 'static', href.replace(/^\/+/, ''));
    if (fs.existsSync(fromStatic)) return fromStatic;
  }
  return direct;
}

const MDX_NOWRAP_TOKEN =
  /(`+)(?!`)[^\n]*?\1|<NW(\s+[^>]*)?>((?:(?!<\/?NW\b)[\s\S])*?)<\/NW>|<span\s+(?:style=\{\{\s*whiteSpace:\s*['"]nowrap['"]\s*\}\}|className=["'][^"']*\bmd-nowrap\b[^"']*["'])\s*>((?:(?!<\/?span\b)[\s\S])*?)<\/span>/g;

const MDX_TABLE_WRAPPER_OPEN =
  /<div\b(?:[^>]*\bclassName=["'][^"']*\btable-scroll\b[^"']*["']|[^>]*\bstyle=\{\{\s*overflowX:\s*['"]auto['"]\s*\}\})[^>]*>/gi;

const REFERENCE_HEADING_RE =
  /^(?:[一二三四五六七八九十\d]+[、.．)\s]+)?参考资料(?:[：:]|与延伸阅读)?$/;

function mapOutsideCodeFences(md, fn) {
  const parts = String(md).split(/(```[\s\S]*?```)/g);
  return parts
    .map((part, index) => (index % 2 === 1 && part.startsWith('```') ? part : fn(part)))
    .join('');
}

function stripMdxTableWrappers(md) {
  return mapOutsideCodeFences(md, (part) => {
    let cur = part;
    while (true) {
      MDX_TABLE_WRAPPER_OPEN.lastIndex = 0;
      const open = MDX_TABLE_WRAPPER_OPEN.exec(cur);
      if (!open) break;
      const start = open.index;
      const afterOpen = start + open[0].length;
      const divTagRe = /<div\b[^>]*>|<\/div\s*>/gi;
      divTagRe.lastIndex = afterOpen;
      let depth = 1;
      let closeMatch = null;
      let m;
      while ((m = divTagRe.exec(cur))) {
        if (m[0].startsWith('</')) {
          depth -= 1;
          if (depth === 0) { closeMatch = m; break; }
        } else {
          depth += 1;
        }
      }
      if (closeMatch) {
        cur = cur.slice(0, start) + cur.slice(afterOpen, closeMatch.index) + cur.slice(closeMatch.index + closeMatch[0].length);
      } else {
        cur = cur.slice(0, start) + cur.slice(afterOpen);
      }
    }
    return cur;
  });
}

function normalizeMdxNowrapSpans(md) {
  return mapOutsideCodeFences(md, (part) => {
    let cur = part;
    let prev;
    do {
      prev = cur;
      cur = cur.replace(MDX_NOWRAP_TOKEN, (match, codeTicks, nwAttrs, nwInner, spanInner) => {
        if (codeTicks) return match;
        if (nwInner !== undefined) {
          const isBold = /\b(?:b|bold)(?:\s*=\s*\{\s*true\s*\})?(?=[\s/>]|$)/.test(nwAttrs || '');
          return isBold
            ? `<span data-wx-nowrap="1"><strong>${nwInner}</strong></span>`
            : `<span data-wx-nowrap="1">${nwInner}</span>`;
        }
        return `<span data-wx-nowrap="1">${spanInner}</span>`;
      });
    } while (cur !== prev);
    return cur;
  });
}

function stripNowrapMarkers(html) {
  let cur = String(html);
  let prev;
  do {
    prev = cur;
    cur = cur.replace(/<span\s+data-wx-nowrap="1">([\s\S]*?)<\/span>/gi, '$1');
  } while (cur !== prev);
  return cur;
}

function stripReferenceSections(md) {
  const lines = String(md).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let skipLevel = 0;

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^\s*(`{3,}|~{3,})\s*$/.test(line)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      if (!skipLevel) out.push(line);
      continue;
    }

    if (!inFence) {
      const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const title = headingMatch[2].trim();
        if (skipLevel > 0 && level <= skipLevel) skipLevel = 0;
        if (skipLevel === 0 && REFERENCE_HEADING_RE.test(title)) {
          skipLevel = level;
          continue;
        }
      }
    }

    if (!skipLevel) out.push(line);
  }
  return out.join('\n').replace(/\n+$/, '\n');
}

function extractMermaid(body) {
  const blocks = [];
  const replaced = body.replace(/```mermaid\r?\n([\s\S]*?)```/g, (_, code) => {
    const i = blocks.length;
    blocks.push(code.trim());
    return `\n\n![Mermaid diagram](__MERMAID_${i}__)\n\n`;
  });
  return { body: replaced, blocks };
}

function extractAdmonitions(body) {
  return mapOutsideCodeFences(body, (part) =>
    part.replace(/^([ \t]*):::(\w+)(?:\s+(.+))?\r?\n([\s\S]*?)^\1:::[ \t]*$/gm, (_, indent, kind, title, inner) => {
      const k = kind.toLowerCase();
      const defaultLabel =
        k === 'warning' || k === 'caution' ? '注意' : k === 'danger' ? '警告' : k === 'tip' ? '提示' : '说明';
      const label = (title || defaultLabel).trim();
      const prefix = k === 'warning' || k === 'caution' || k === 'danger' ? '⚠️ ' : '💡 ';
      if (indent) {
        // Indented admonition inside a list item: emit a matching indented Markdown blockquote
        // so marked preserves list numbering and triggers complex-list unwrapping for Draft.js.
        const dedentRe = new RegExp(`^ {0,${indent.length}}`);
        const lines = inner
          .replace(/\r\n/g, '\n')
          .replace(/^\n+|\n+$/g, '')
          .split('\n')
          .map((l) => l.replace(dedentRe, ''));
        const quoted = [`${indent}> **${prefix}${label}**`, `${indent}>`, ...lines.map((l) => (l.trim() ? `${indent}> ${l}` : `${indent}>`))].join('\n');
        return `\n${quoted}\n\n`;
      }
      return `\n\n<!--ADMONITION:${Buffer.from(prefix + label, 'utf8').toString('base64')}-->\n${inner.trim()}\n<!--/ADMONITION-->\n\n`;
    }),
  );
}

// ---------- CJK-Friendly Bold/Emphasis (matches site remark-cjk-friendly) ----------

function prevCodePoint(str, index) {
  if (index <= 0) return { cp: null, prevIndex: -1 };
  const c1 = str.charCodeAt(index - 1);
  if (c1 >= 0xdc00 && c1 <= 0xdfff && index >= 2) {
    const c0 = str.charCodeAt(index - 2);
    if (c0 >= 0xd800 && c0 <= 0xdbff) {
      return { cp: ((c0 - 0xd800) << 10) + (c1 - 0xdc00) + 0x10000, prevIndex: index - 2 };
    }
  }
  return { cp: c1, prevIndex: index - 1 };
}

function classifyAttentionDelimiter(marker, masked, runStart, runEnd) {
  const { cp: prevCp, prevIndex } = prevCodePoint(masked, runStart);
  const nextCp = runEnd < masked.length ? masked.codePointAt(runEnd) : null;
  const rawBefore = classifyCharacter(prevCp);
  const before = classifyPrecedingCharacter(rawBefore, () => prevCodePoint(masked, prevIndex).cp, prevCp);
  const after = classifyCharacter(nextCp);
  const beforeNonCjkP = isNonCjkPunctuation(before);
  const beforeCoreMarker = prevCp === 0x2a || prevCp === 0x5f;
  const beforeSpaceOrNonCjkP = beforeNonCjkP || isUnicodeWhitespace(before) || beforeCoreMarker;
  const afterNonCjkP = isNonCjkPunctuation(after);
  const afterCoreMarker = nextCp === 0x2a || nextCp === 0x5f;
  const afterSpaceOrNonCjkP = afterNonCjkP || isUnicodeWhitespace(after) || afterCoreMarker;
  const beforeCjkOrIvs = isCjkOrIvs(before);

  const open = !afterSpaceOrNonCjkP || (afterNonCjkP && (beforeSpaceOrNonCjkP || beforeCjkOrIvs)) || nextCp === 0x7e;
  const close = !beforeSpaceOrNonCjkP || (beforeNonCjkP && (afterSpaceOrNonCjkP || isCjk(after))) || prevCp === 0x7e;
  const canOpen = marker === '*' ? open : open && (isSpaceOrPunctuation(before) || !close);
  const canClose = marker === '*' ? close : close && (isSpaceOrPunctuation(after) || !open);
  return { canOpen, canClose };
}

function cjkFriendlyEmStrong(src, maskedSrc, prevChar = '') {
  const marker = src[0];
  if (marker !== '*' && marker !== '_') return;
  let lLength = 0;
  while (lLength < src.length && src[lLength] === marker) lLength += 1;
  const masked = typeof maskedSrc === 'string' && maskedSrc.length >= src.length ? maskedSrc : prevChar + src;
  const startPos = masked.length - src.length;
  const { canOpen: lCanOpen, canClose: lCanClose } = classifyAttentionDelimiter(marker, masked, startPos, startPos + lLength);
  if (!lCanOpen) return;

  let delimTotal = lLength;
  let midDelimTotal = 0;
  let i = startPos + lLength;
  while (i < masked.length) {
    if (masked[i] !== marker) { i += 1; continue; }
    const runStart = i;
    while (i < masked.length && masked[i] === marker) i += 1;
    const runEnd = i;
    let rLength = runEnd - runStart;
    const { canOpen: rCanOpen, canClose: rCanClose } = classifyAttentionDelimiter(marker, masked, runStart, runEnd);
    if (!rCanOpen && !rCanClose) continue;
    if (rCanOpen && !rCanClose) { delimTotal += rLength; continue; }
    if ((lCanClose || rCanOpen) && (lLength + rLength) % 3 === 0 && (lLength % 3 !== 0 || rLength % 3 !== 0)) {
      midDelimTotal += rLength;
      continue;
    }
    delimTotal -= rLength;
    if (delimTotal > 0) continue;
    rLength = Math.min(rLength, rLength + delimTotal + midDelimTotal);
    const raw = src.slice(0, runStart - startPos + rLength);
    if (Math.min(lLength, rLength) % 2) {
      const text = raw.slice(1, -1);
      return { type: 'em', raw, text, tokens: this.lexer.inlineTokens(text) };
    }
    const text = raw.slice(2, -2);
    return { type: 'strong', raw, text, tokens: this.lexer.inlineTokens(text) };
  }
}

// ---------- Self-Contained Mermaid, Table & Image Rendering ----------

function resolveChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error('Google Chrome / Chromium not found');
  return found;
}

function mermaidHtml(code) {
  const theme = {
    fontFamily: 'PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif',
    fontSize: '16px',
    primaryColor: '#EAF2FD',
    primaryTextColor: '#172b4d',
    primaryBorderColor: '#2F80ED',
    lineColor: '#4C5A6B',
    secondaryColor: '#F4F6F8',
    tertiaryColor: '#FFFFFF',
    noteBkgColor: '#FFF7E6',
    noteTextColor: '#172b4d',
    actorBkg: '#EAF2FD',
    actorBorder: '#2F80ED',
    actorTextColor: '#172b4d',
    signalColor: '#172b4d',
    signalTextColor: '#172b4d',
    activationBkgColor: '#D6E8FB',
    activationBorderColor: '#2F80ED',
    labelBoxBkgColor: '#F4F6F8',
    labelTextColor: '#172b4d',
    clusterBkg: '#F7F9FC',
    clusterBorder: '#C5D4E8',
  };
  const script = path.join(REPO, 'node_modules/mermaid/dist/mermaid.min.js');
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#fff}#host{display:inline-block;padding:12px 14px;background:#fff}</style></head>
<body><div id="host"></div>
<script src="${pathToFileURL(script).href}"></script>
<script>
mermaid.initialize({startOnLoad:false,securityLevel:"loose",theme:"base",themeVariables:${JSON.stringify(theme)}});
mermaid.render("d1", ${JSON.stringify(code)}).then(({svg}) => {
  const host = document.getElementById("host");
  host.innerHTML = svg;
  const el = host.querySelector("svg");
  const vb = el.viewBox.baseVal;
  const w = Math.ceil(vb.width + vb.x);
  const h = Math.ceil(vb.height + vb.y);
  el.setAttribute("width", w);
  el.setAttribute("height", h);
  el.style.maxWidth = "none";
  el.style.width = w + "px";
  el.style.height = h + "px";
  document.documentElement.setAttribute("data-size", (w + 28) + "x" + (h + 24));
});
</script></body></html>`;
}

async function renderMermaidToPng(code, outPath, cacheFile) {
  const hash = createHash('sha1').update(`${MERMAID_RENDERER}\n${code}`).digest('hex');
  let cache = {};
  if (fs.existsSync(cacheFile)) {
    try { cache = JSON.parse(await fsp.readFile(cacheFile, 'utf8')); } catch { cache = {}; }
  }
  const key = path.basename(outPath);
  if (fs.existsSync(outPath) && cache[key] === hash) return 'cached';

  const htmlPath = path.join(os.tmpdir(), `zhihu-mermaid-${hash}.html`);
  const shotPath = path.join(os.tmpdir(), `zhihu-mermaid-${hash}.png`);
  await fsp.writeFile(htmlPath, mermaidHtml(code), 'utf8');
  const pageUrl = pathToFileURL(htmlPath).href;
  const chrome = resolveChromeBinary();
  const common = [
    '--headless',
    '--disable-gpu',
    '--no-sandbox',
    '--allow-file-access-from-files',
    '--hide-scrollbars',
    '--force-device-scale-factor=2',
    '--default-background-color=FFFFFFFF',
    '--virtual-time-budget=20000',
  ];
  const dom = execFileSync(chrome, [...common, '--window-size=800,600', '--dump-dom', pageUrl], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const size = dom.match(/data-size="(\d+)x(\d+)"/);
  if (!size) throw new Error('Mermaid diagram failed to render dimensions');
  execFileSync(chrome, [...common, `--window-size=${size[1]},${size[2]}`, `--screenshot=${shotPath}`, pageUrl], {
    timeout: 60000,
    stdio: 'ignore',
  });
  await sharp(shotPath).flatten({ background: '#ffffff' }).png({ compressionLevel: 9 }).toFile(outPath);
  await fsp.rm(htmlPath, { force: true });
  await fsp.rm(shotPath, { force: true });
  cache[key] = hash;
  await fsp.writeFile(cacheFile, JSON.stringify(cache), 'utf8');
  return 'ok';
}

const TRANSPARENT_LIGHT_BG = { r: 247, g: 249, b: 252 };

async function isAnimatedGif(srcPath) {
  try {
    const meta = await sharp(srcPath, { animated: true, limitInputPixels: false }).metadata();
    return Boolean((meta.format === 'gif' || path.extname(srcPath).toLowerCase() === '.gif') && meta.pages && meta.pages > 1);
  } catch {
    return false;
  }
}

async function convertLocalImageToJpg(srcPath, outDir, { forceStatic = false } = {}) {
  const stat = await fsp.stat(srcPath);
  const hash = createHash('sha1').update(`${srcPath}:${stat.size}:${stat.mtimeMs}`).digest('hex').slice(0, 10);
  const stem = path.basename(srcPath, path.extname(srcPath));

  if (!forceStatic && (await isAnimatedGif(srcPath))) {
    const gifOutPath = path.join(outDir, `${stem}-${hash}.gif`);
    if (!fs.existsSync(gifOutPath)) {
      await fsp.copyFile(srcPath, gifOutPath);
    }
    return { filePath: gifOutPath, isAnimated: true };
  }

  const outPath = path.join(outDir, `${stem}-${hash}.jpg`);
  if (fs.existsSync(outPath)) return { filePath: outPath, isAnimated: false };

  const meta = await sharp(srcPath).metadata();
  let pipeline = sharp(srcPath).rotate();
  if (meta.hasAlpha) {
    const { data, info } = await sharp(srcPath).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let transparent = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] < 250) transparent += 1;
    const ratio = transparent / (info.width * info.height || 1);
    pipeline = pipeline.flatten({ background: ratio >= 0.03 ? TRANSPARENT_LIGHT_BG : '#ffffff' });
  }
  const width = Math.min(meta.width || 1440, 1440);
  await pipeline.resize({ width, withoutEnlargement: true }).jpeg({ quality: 92, mozjpeg: true }).toFile(outPath);
  return { filePath: outPath, isAnimated: false };
}

function rewriteRawTableHtml(rawHtml, mdDir) {
  let out = String(rawHtml).replace(/<span\s+data-wx-nowrap="1">/gi, '<span class="wx-nowrap">');
  if (mdDir) {
    out = out.replace(/(<img\b[^>]*\bsrc=["'])([^"']+)(["'])/gi, (all, pre, src, post) => {
      if (/^(?:https?:|data:|file:)/i.test(src)) return all;
      const abs = resolveAsset(mdDir, cleanAssetHref(src));
      if (!fs.existsSync(abs)) return all;
      return `${pre}${pathToFileURL(abs).href}${post}`;
    });
  }
  return out;
}

async function prepareArticle(mdPath, targetColumn = null, { captionsFile = null } = {}) {
  if (captionsFile && !fs.existsSync(captionsFile)) {
    throw new Error(`Captions file not found: ${captionsFile}`);
  }
  const raw = await fsp.readFile(mdPath, 'utf8');
  const { meta, body: rawBody } = parseFrontmatter(raw);
  const title = meta.title || path.basename(mdPath, '.md');
  const slugPath = (meta.slug || '').replace(/^\//, '');
  const rel = path.relative(REPO, mdPath);
  const isBlog = rel === 'blog' || rel.startsWith(`blog${path.sep}`);
  const publicPath = !slugPath ? '' : isBlog && !slugPath.startsWith('blog/') ? `blog/${slugPath}` : slugPath;
  const slugKey = (slugPath || path.basename(mdPath, '.md')).replace(/[^a-z0-9-]/gi, '-');
  const canonicalUrl = publicPath ? `https://johng.cn/${publicPath}` : '';

  const workDir = path.join(PREVIEW_ROOT, slugKey);
  const imgDir = path.join(workDir, 'images');
  await fsp.mkdir(imgDir, { recursive: true });

  const localCaptionsFile = path.join(workDir, 'captions.json');
  const siblingWechatCaptionsFile = path.join(
    REPO,
    '.agents/skills/wechat-draft/preview',
    slugKey,
    'captions.json',
  );
  const { map: captionOverrides, loadedFrom: captionsLoadedFrom } = loadCaptionOverrides([
    captionsFile,
    localCaptionsFile,
    siblingWechatCaptionsFile,
  ]);
  if (captionsLoadedFrom.length > 0) {
    console.log(
      `  [captions] loaded: ${captionsLoadedFrom.map((p) => path.relative(REPO, p)).join(', ')}`,
    );
  }

  const mdDir = path.dirname(mdPath);
  let body = stripMdxTableWrappers(normalizeMdxNowrapSpans(stripReferenceSections(rawBody)));
  const { body: withMermaid, blocks: mermaidBlocks } = extractMermaid(body);
  body = extractAdmonitions(withMermaid);
  body = mapOutsideCodeFences(body, (part) => part.replace(/`~`/g, '`&#126;`'));

  const basenameCounts = new Map();
  const seenHrefs = new Set();
  for (const m of body.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
    const cleanedHref = cleanAssetHref(m[1]);
    if (cleanedHref.startsWith('__MERMAID_')) continue;
    const norm = normalizeImageHrefKey(cleanedHref);
    if (seenHrefs.has(norm)) continue;
    seenHrefs.add(norm);
    const base = path.basename(norm);
    basenameCounts.set(base, (basenameCounts.get(base) || 0) + 1);
  }

  const ctx = {
    inTable: false,
    images: [], // { filePath, absSrc?, caption, kind: 'content'|'mermaid'|'table', tableIdx?, mermaidIdx? }
    tables: [], // { html, outPath }
    h2Count: 0,
    h3Count: 0,
    contentImageCount: 0,
    captionLogs: [],
    captionIssues: [],
  };

  const renderer = new Renderer();
  const h2 = { n: 0 };
  const h3 = { n: 0 };
  const h4 = { n: 0 };

  renderer.heading = function ({ tokens, depth }) {
    const text = this.parser.parseInline(tokens);
    if (depth === 2) {
      ctx.h2Count += 1;
      h2.n += 1; h3.n = 0; h4.n = 0;
      return `<h2>${h2.n}. ${text}</h2>\n`;
    }
    if (depth === 3) {
      ctx.h3Count += 1;
      h3.n += 1; h4.n = 0;
      return `<h3>${h2.n}.${h3.n} ${text}</h3>\n`;
    }
    h4.n += 1;
    return `<p><strong>${h2.n}.${h3.n}.${h4.n} ${text}</strong></p>\n`;
  };

  renderer.text = function (token) {
    const rawText = token.tokens
      ? this.parser.parseInline(token.tokens)
      : token.escaped
        ? token.text
        : escapeHtml(token.text);
    return String(rawText).replace(/[ \t]*\n[ \t]*/g, ' ');
  };

  renderer.paragraph = function ({ tokens }) {
    const text = this.parser.parseInline(tokens);
    if (tokens.length === 1 && tokens[0].type === 'image') return `${text}\n`;
    return `<p>${text}</p>\n`;
  };

  renderer.strong = function ({ tokens }) {
    return `<strong>${this.parser.parseInline(tokens)}</strong>`;
  };

  renderer.em = function ({ tokens }) {
    return `<em>${this.parser.parseInline(tokens)}</em>`;
  };

  renderer.codespan = function ({ text }) {
    if (ctx.inTable) return `<code class="wx-code">${escapeHtml(text)}</code>`;
    return `<code>${escapeHtml(text)}</code>`;
  };

  renderer.code = function ({ text, lang }) {
    const cleanLang = String(lang || '').trim().toLowerCase();
    const cls = cleanLang ? ` class="language-${escapeHtml(cleanLang)}"` : '';
    return `<pre><code${cls}>${escapeHtml(String(text).replace(/\n$/, ''))}</code></pre>\n`;
  };

  renderer.blockquote = function ({ tokens }) {
    return `<blockquote>${this.parser.parse(tokens)}</blockquote>\n`;
  };

  function itemHasComplexBlocks(item) {
    for (const child of item.tokens || []) {
      if (child.type === 'list' || child.type === 'table' || child.type === 'code' || child.type === 'blockquote') {
        return true;
      }
      if (child.type === 'paragraph' && child.tokens?.some((t) => t.type === 'image')) return true;
      if (child.tokens?.some((t) => t.type === 'image')) return true;
    }
    return false;
  }

  renderer.list = function (token) {
    const start = token.start || 1;
    const isComplex = token.items.some((item) => itemHasComplexBlocks(item));
    if (!isComplex) {
      const tag = token.ordered ? 'ol' : 'ul';
      const items = token.items.map((item) => {
        let html = '';
        for (const child of item.tokens || []) {
          if (child.type === 'text' || child.type === 'paragraph') {
            const toks = child.tokens || [{ type: 'text', text: child.text || '', escaped: !!child.escaped }];
            html += this.parser.parseInline(toks).replace(/\n+/g, ' ').trim();
          } else {
            html += this.parser.parse([child]);
          }
        }
        return `<li>${html}</li>`;
      }).join('');
      return `<${tag}>${items}</${tag}>\n`;
    }

    // Complex list (nested sublists or embedded images): unwrap cleanly so Draft.js never drops figures.
    let out = '';
    token.items.forEach((item, idx) => {
      const numPrefix = token.ordered ? `<strong>${start + idx}. </strong>` : '• ';
      let leadEmitted = false;
      for (const child of item.tokens || []) {
        if (child.type === 'text' || child.type === 'paragraph') {
          const toks = child.tokens || [{ type: 'text', text: child.text || '', escaped: !!child.escaped }];
          if (toks.length === 1 && toks[0].type === 'image') {
            out += `${this.parser.parseInline(toks)}\n`;
            continue;
          }
          const rendered = this.parser.parseInline(toks).replace(/\n+/g, ' ').trim();
          if (!rendered) continue;
          const parts = rendered.split(/(<!--ZH_IMG:\d+-->)/g).map((s) => s.trim()).filter(Boolean);
          for (const part of parts) {
            if (/^<!--ZH_IMG:\d+-->$/.test(part)) {
              out += `${part}\n`;
            } else if (!leadEmitted) {
              out += `<p>${numPrefix}${part}</p>\n`;
              leadEmitted = true;
            } else {
              out += `<p>${part}</p>\n`;
            }
          }
        } else if (child.type === 'list') {
          out += this.list(child);
        } else {
          out += this.parser.parse([child]);
        }
      }
    });
    return out;
  };

  renderer.table = function (token) {
    const prev = ctx.inTable;
    ctx.inTable = true;
    try {
      const renderRow = (cells, isHeader) =>
        `<tr>${cells.map((cell) => {
          const tag = isHeader ? 'th' : 'td';
          const align = cell.align ? ` style="text-align:${cell.align}"` : '';
          return `<${tag}${align}>${this.parser.parseInline(cell.tokens)}</${tag}>`;
        }).join('')}</tr>`;
      const headerHtml = renderRow(token.header, true);
      const bodyHtml = token.rows.map((r) => renderRow(r, false)).join('');
      const tableHtml = rewriteRawTableHtml(`<table><thead>${headerHtml}</thead><tbody>${bodyHtml}</tbody></table>`, mdDir);
      const tableIdx = ctx.tables.length;
      const outPath = path.join(imgDir, `table-${String(tableIdx + 1).padStart(2, '0')}.png`);
      ctx.tables.push({ html: tableHtml, outPath });
      const imgIdx = ctx.images.length;
      ctx.images.push({ filePath: outPath, caption: '', kind: 'table' });
      return `<!--ZH_IMG:${imgIdx}-->\n`;
    } finally {
      ctx.inTable = prev;
    }
  };

  renderer.html = function ({ text }) {
    if (!ctx.inTable && /<table\b/i.test(text)) {
      return String(text).replace(/<table\b[\s\S]*?<\/table>/gi, (rawTable) => {
        const tableHtml = rewriteRawTableHtml(rawTable, mdDir);
        const tableIdx = ctx.tables.length;
        const outPath = path.join(imgDir, `table-${String(tableIdx + 1).padStart(2, '0')}.png`);
        ctx.tables.push({ html: tableHtml, outPath });
        const imgIdx = ctx.images.length;
        ctx.images.push({ filePath: outPath, caption: '', kind: 'table' });
        return `<!--ZH_IMG:${imgIdx}-->\n`;
      });
    }
    return text;
  };

  renderer.image = function ({ href, title, text }) {
    if (ctx.inTable) {
      const cleaned = cleanAssetHref(href);
      let imgSrc = cleaned;
      if (!/^(?:https?:|data:|file:)/i.test(cleaned)) {
        const abs = resolveAsset(mdDir, cleaned);
        if (fs.existsSync(abs)) imgSrc = pathToFileURL(abs).href;
      }
      return `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(text || '')}"/>`;
    }
    const mermaidMatch = String(href).match(/^__MERMAID_(\d+)__$/);
    if (mermaidMatch) {
      const mIdx = Number(mermaidMatch[1]);
      const outPath = path.join(imgDir, `mermaid-${String(mIdx + 1).padStart(2, '0')}.png`);
      const imgIdx = ctx.images.length;
      ctx.images.push({ filePath: outPath, caption: '', kind: 'mermaid', mermaidIdx: mIdx });
      return `<!--ZH_IMG:${imgIdx}-->`;
    }
    const cleaned = cleanAssetHref(href);
    const absSrc = resolveAsset(mdDir, cleaned);
    if (!fs.existsSync(absSrc)) throw new Error(`Missing local image: ${absSrc} (from ${href})`);
    ctx.contentImageCount += 1;
    const resolved = resolveImageCaption({
      href: cleaned,
      rawAlt: text,
      rawTitle: title,
      index: ctx.contentImageCount,
      overrides: captionOverrides,
      basenameCounts,
    });
    ctx.captionLogs.push({ index: ctx.contentImageCount, ...resolved });
    if (!resolved.validation.ok) {
      ctx.captionIssues.push({ index: ctx.contentImageCount, ...resolved });
    }
    const imgIdx = ctx.images.length;
    ctx.images.push({ filePath: null, absSrc, caption: resolved.caption, kind: 'content' });
    return `<!--ZH_IMG:${imgIdx}-->`;
  };

  renderer.link = function ({ href, tokens }) {
    const text = this.parser.parseInline(tokens);
    const resolved = resolveHref(href);
    if (!resolved) return text;
    if (ctx.inTable) return `<span class="wx-link">${text}</span>`;
    return `<a href="${escapeHtml(resolved)}">${text}</a>`;
  };

  renderer.hr = function () {
    return `<hr>\n`;
  };

  const instance = new Marked({
    gfm: true,
    breaks: false,
    renderer,
    tokenizer: { emStrong: cjkFriendlyEmStrong },
  });

  let html = stripNowrapMarkers(instance.parse(body));

  // Convert admonition markers into clean Zhihu blockquotes
  const admRe = /<!--ADMONITION:([A-Za-z0-9+/=]+)-->\s*([\s\S]*?)<!--\/ADMONITION-->/g;
  html = html.replace(admRe, (_, b64Title, innerHtml) => {
    const label = Buffer.from(b64Title, 'base64').toString('utf8');
    const titleHtml = escapeHtml(label).replace(/`([^`]+)`/g, '<code>$1</code>');
    return `<blockquote><p><strong>${titleHtml}</strong></p>${innerHtml.trim()}</blockquote>\n`;
  });

  html = html.replace(/&#126;/g, '~');

  if (canonicalUrl) {
    const colPhrase = targetColumn ? `「${targetColumn}」专栏` : '';
    html += `<hr>\n<p>本文首发于个人博客${colPhrase}，完整内容与持续更新见原文：<a href="${escapeHtml(canonicalUrl)}">${escapeHtml(canonicalUrl)}</a></p>\n`;
  }

  // Render Mermaid diagrams (cached)
  const mermaidCacheFile = path.join(workDir, 'mermaid-cache.json');
  for (let i = 0; i < mermaidBlocks.length; i += 1) {
    const outPath = path.join(imgDir, `mermaid-${String(i + 1).padStart(2, '0')}.png`);
    await renderMermaidToPng(mermaidBlocks[i], outPath, mermaidCacheFile);
  }

  // Render Markdown/HTML tables to 2x Retina PNGs (cached)
  if (ctx.tables.length) {
    await renderTablesToPngs(ctx.tables, { cacheFile: path.join(workDir, 'table-cache.json') });
  }

  // Convert local content images to opaque solid-bg high-res JPEGs (preserve animated GIFs)
  for (const img of ctx.images) {
    if (img.kind === 'content') {
      const converted = await convertLocalImageToJpg(img.absSrc, imgDir);
      img.filePath = converted.filePath;
      img.isAnimated = converted.isAnimated;
    }
    const metaInfo = await sharp(img.filePath).metadata();
    if (!metaInfo.width || !metaInfo.height) throw new Error(`Invalid image dimensions: ${img.filePath}`);
    img.width = metaInfo.width;
    img.height = metaInfo.height;
  }

  const firstContentImg =
    ctx.images.find((i) => i.kind === 'content' && !i.isAnimated) ||
    ctx.images.find((i) => i.kind === 'content') ||
    ctx.images[0];
  let coverPath = firstContentImg ? firstContentImg.filePath : null;
  if (firstContentImg?.isAnimated && firstContentImg.absSrc) {
    coverPath = (await convertLocalImageToJpg(firstContentImg.absSrc, imgDir, { forceStatic: true })).filePath;
  }

  // Pre-flight audit: ensure no images trapped inside lists
  let listDepth = 0;
  for (const m of html.matchAll(/<(\/?)(ol|ul)\b[^>]*>|<!--ZH_IMG:(\d+)-->/g)) {
    if (m[3]) {
      if (listDepth > 0) throw new Error(`Pre-flight failed: ZH_IMG:${m[3]} nested inside <ul>/<ol>`);
    } else if (m[1] === '/') listDepth = Math.max(0, listDepth - 1);
    else listDepth += 1;
  }

  if (/<h2>\s*(?:\d+\.\s*)?参考资料/i.test(html)) {
    throw new Error('Pre-flight failed: 参考资料 heading was not stripped');
  }

  const strippedText = html.replace(/<[^>]+>/g, '');
  const badPatterns = [
    { name: 'raw **', re: /\*\*/ },
    { name: 'raw :::', re: /:::/ },
    { name: 'raw ```', re: /```/ },
    { name: 'raw __MERMAID_', re: /__MERMAID_/ },
    { name: 'raw <assets/', re: /<assets\// },
    { name: 'raw whiteSpace JSX', re: /whiteSpace\s*:/ },
  ];
  for (const p of badPatterns) {
    if (p.re.test(strippedText)) {
      const m = strippedText.match(new RegExp(`.{0,40}${p.re.source}.{0,40}`, 'm'));
      throw new Error(`Pre-flight audit failed (${p.name}): ${m?.[0]}`);
    }
  }

  await fsp.writeFile(path.join(workDir, 'prepared.html'), html, 'utf8');

  for (const entry of ctx.captionLogs) {
    if (entry.source === 'colon-head' || entry.source === 'dash-head' || entry.source === 'comma-head' || entry.source === 'override') {
      console.log(
        `  [caption #${entry.index}] [${entry.source}] (${entry.validation.width}w): ${entry.caption || '(empty)'}`,
      );
    }
  }

  if (ctx.captionIssues.length > 0) {
    console.error('\n' + formatCaptionTodoReport(ctx.captionIssues, path.relative(REPO, localCaptionsFile)));
    throw new Error(`Pre-flight audit failed (CAPTION_TOO_LONG): ${ctx.captionIssues.length} image caption(s) exceed concise limit`);
  }

  return {
    title,
    slugKey,
    canonicalUrl,
    workDir,
    htmlTemplate: html,
    images: ctx.images,
    coverPath,
    expectedH2: ctx.h2Count,
    expectedH3: ctx.h3Count,
    mermaidCount: mermaidBlocks.length,
    tableCount: ctx.tables.length,
    plainLen: strippedText.replace(/\s+/g, '').length,
  };
}

// ---------- Isolated Chrome CDP Session ----------

async function isCdpAlive(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

async function ensureZhihuChrome(port) {
  if (await isCdpAlive(port)) return;
  const chrome = resolveChromeBinary();
  const child = spawn(
    chrome,
    [
      `--user-data-dir=${CHROME_PROFILE_DIR}`,
      `--remote-debugging-port=${port}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1360,920',
      '--lang=zh-CN',
      '--disable-blink-features=AutomationControlled',
      'https://zhuanlan.zhihu.com/write',
    ],
    { detached: true, stdio: 'ignore' },
  );
  child.unref();
  for (let i = 0; i < 30; i += 1) {
    if (await isCdpAlive(port)) {
      await sleep(2500);
      return;
    }
    await sleep(400);
  }
  throw new Error(`Failed to launch Chrome CDP on port ${port}`);
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(JSON.stringify(m.error)));
        else resolve(m.result);
      }
    };
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evalFn(fn, ...args) {
    const expression = `(${fn.toString()})(...${JSON.stringify(args)})`;
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error(`JS error: ${r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails)}`);
    }
    return r.result.value;
  }
  close() {
    if (this.ws) this.ws.close();
  }
}

async function getWorkTab(port) {
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  let tab = pages.find((p) => p.type === 'page' && (p.url.includes('zhuanlan.zhihu.com') || p.url.includes('creator')));
  if (!tab) tab = pages.find((p) => p.type === 'page');
  if (!tab) throw new Error(`No Chrome page tab found on port ${port}`);
  return tab;
}

async function checkLoginAndAccount(cdp) {
  const status = await cdp.evalFn(async () => {
    const url = location.href;
    if (url.includes('/signin') || url.includes('/login')) return { loggedIn: false, url };
    try {
      const me = await fetch('https://www.zhihu.com/api/v4/me', { credentials: 'include' }).then((r) => r.json());
      if (me && me.id && !me.error) {
        return {
          loggedIn: true,
          url,
          name: me.name,
          url_token: me.url_token,
          articles_count: me.articles_count,
          columns_count: me.columns_count,
        };
      }
      return { loggedIn: false, url, err: me?.error };
    } catch {
      return {
        loggedIn: !!document.querySelector('[contenteditable="true"]'),
        url,
      };
    }
  });
  return status;
}

async function clearEditor(cdp) {
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const empty = await cdp.evalFn(() => {
      const ed = document.querySelector('[contenteditable="true"]');
      if (!ed) return false;
      const imgs = ed.querySelectorAll('img').length;
      const txt = ed.innerText.replace(/[\s\u200b]+/g, '');
      return imgs === 0 && (txt === '' || txt === '请输入正文');
    });
    if (empty) return;
    await cdp.evalFn(() => {
      const ed = document.querySelector('[contenteditable="true"]');
      ed.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(ed);
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      modifiers: 4,
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
      commands: ['selectAll'],
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      modifiers: 4,
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
    });
    await sleep(150);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Backspace',
      code: 'Backspace',
      windowsVirtualKeyCode: 8,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Backspace',
      code: 'Backspace',
      windowsVirtualKeyCode: 8,
    });
    await sleep(450);
  }
  throw new Error('Failed to clear Zhihu editor content');
}

async function uploadImagesSequentially(cdp, images, uploadDelay) {
  const uploaded = [];
  const seenSrcs = new Set();
  const keyToFile = new Map();

  const extractAssetKey = (src) => src.match(/v2-[a-f0-9]+/)?.[0] || src.split('?')[0];
  const dimsMatch = (x, img) => {
    const rw = Number(x.rawW || x.w || 0);
    const rh = Number(x.rawH || x.h || 0);
    return Math.abs(rw - img.width) <= 2 && Math.abs(rh - img.height) <= 2;
  };
  const readEditorImgs = () =>
    cdp.evalFn(() => {
      const imgs = [...document.querySelectorAll('[contenteditable="true"] img')].map((el) => {
        if (el.loading === 'lazy') el.loading = 'eager';
        return {
          src: el.src || '',
          orig: el.getAttribute('data-original-src') || '',
          wm: el.getAttribute('data-watermark-src') || '',
          rawW: el.getAttribute('data-rawwidth') || '',
          rawH: el.getAttribute('data-rawheight') || '',
          complete: el.complete,
          w: el.naturalWidth,
          h: el.naturalHeight,
        };
      });
      return { imgs, errCount: document.querySelectorAll('.Editable-imageUploader-status.is-error').length };
    });

  const pickMatch = (imgs, img) =>
    imgs.find((x) => {
      if (!x.src.startsWith('https://pic') || seenSrcs.has(x.src) || !(x.orig || x.rawW)) return false;
      if (!dimsMatch(x, img)) return false;
      const key = extractAssetKey(x.src);
      const owner = keyToFile.get(key);
      if (owner && owner !== img.filePath) return false;
      return true;
    });

  for (let i = 0; i < images.length; i += 1) {
    const img = images[i];
    let found = null;
    const maxAttempts = 4;

    // Absorb any stray late-arriving uploads from earlier slots so they never steal slot i
    const preState = await readEditorImgs();
    for (const x of preState.imgs) {
      if (x.src.startsWith('https://pic')) seenSrcs.add(x.src);
    }

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (attempt > 1) {
        const waitMs = attempt * 3500;
        console.log(`  [upload ${i + 1}/${images.length}] retry ${attempt}/${maxAttempts} after ${waitMs}ms...`);
        await sleep(waitMs);
        // Check if previous attempt actually finished during backoff before re-uploading
        const lateState = await readEditorImgs();
        const lateMatch = pickMatch(lateState.imgs, img);
        if (lateMatch) {
          found = lateMatch;
          console.log(`  [upload ${i + 1}/${images.length}] late arrival matched during backoff`);
          break;
        }
      }

      const prevErrCount = await cdp.evalFn(() => document.querySelectorAll('.Editable-imageUploader-status.is-error').length);
      await cdp.evalFn(() => {
        const inp = document.querySelector('input[type="file"][accept*="image/webp"]');
        if (inp) inp.value = '';
      });

      const doc = await cdp.send('DOM.getDocument', { depth: -1 });
      const q = await cdp.send('DOM.querySelector', {
        nodeId: doc.root.nodeId,
        selector: 'input[type="file"][accept*="image/webp"]',
      });
      if (!q.nodeId) throw new Error('Image file input not found in Zhihu editor');
      await cdp.send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [img.filePath] });

      const deadline = Date.now() + 45000;
      let failed = false;
      while (Date.now() < deadline) {
        const state = await readEditorImgs();
        const candidate = pickMatch(state.imgs, img);
        if (candidate) {
          found = candidate;
          break;
        }
        if (state.errCount > prevErrCount) {
          failed = true;
          break;
        }
        await sleep(450);
      }

      if (found) break;
      console.log(`  [upload ${i + 1}/${images.length}] ${failed ? 'Zhihu 上传失败' : 'timeout'} on attempt ${attempt}`);
    }

    if (!found) {
      throw new Error(`Failed to upload image #${i + 1} (${path.basename(img.filePath)}) after ${maxAttempts} attempts`);
    }
    seenSrcs.add(found.src);
    keyToFile.set(extractAssetKey(found.src), img.filePath);
    uploaded.push({
      src: found.src,
      orig: found.orig || found.src,
      wm: found.wm || '',
      rawW: found.rawW || String(found.w || img.width),
      rawH: found.rawH || String(found.h || img.height),
    });
    console.log(`  [upload ${i + 1}/${images.length}] OK ${path.basename(img.filePath)} -> ${found.rawW || found.w}x${found.rawH || found.h}`);
    await sleep(uploadDelay);
  }
  return uploaded;
}

async function waitForDraftSaved(cdp, afterTs, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const st = await cdp.evalFn(() => {
      const text = document.body.innerText;
      return {
        saved: /刚刚\s*·\s*草稿|草稿已保存|分钟前\s*·\s*草稿/.test(text),
        saving: /保存中|正在保存/.test(text),
      };
    });
    if (st.saved && !st.saving && Date.now() >= afterTs + 2500) return;
    await sleep(600);
  }
}

async function auditEditorAfterReload(cdp, prepared) {
  const report = await cdp.evalFn(async () => {
    const titleVal = document.querySelector('textarea[placeholder*="请输入标题"]')?.value || '';
    const ed = document.querySelector('[contenteditable="true"]');
    if (!ed) return { error: 'Editor not found after reload' };
    const imgs = [...ed.querySelectorAll('img')];
    for (const img of imgs) {
      img.loading = 'eager';
      img.scrollIntoView({ behavior: 'instant', block: 'center' });
      await new Promise((r) => setTimeout(r, 200));
    }
    const imgDeadline = Date.now() + 12000;
    while (Date.now() < imgDeadline) {
      if (imgs.every((i) => i.complete && i.naturalWidth >= 300)) break;
      await new Promise((r) => setTimeout(r, 400));
    }
    const imgAudit = imgs.map((i, idx) => ({
      idx,
      src: i.src.slice(0, 90),
      complete: i.complete,
      w: i.naturalWidth,
      h: i.naturalHeight,
    }));
    const text = ed.innerText;
    const h2Texts = [...ed.querySelectorAll('h2')].map((h) => h.innerText.trim());
    return {
      url: location.href,
      titleVal,
      h2: h2Texts.length,
      hasRef: h2Texts.some((t) => /参考资料/.test(t)),
      h3: ed.querySelectorAll('h3').length,
      pre: ed.querySelectorAll('pre').length,
      blockquote: ed.querySelectorAll('blockquote').length,
      a: ed.querySelectorAll('a').length,
      imgCount: imgs.length,
      brokenImgs: imgAudit.filter((x) => !x.complete || x.w < 300 || x.src.startsWith('blob:') || x.src.startsWith('data:')),
      textLen: text.replace(/\s+/g, '').length,
      rawBoldLeftover: (text.match(/\*\*/g) || []).length,
      rawAdmonitionLeftover: (text.match(/:::/g) || []).length,
      rawFenceLeftover: (text.match(/```/g) || []).length,
      rawPlaceholderLeftover: (text.match(/ZH_IMG/g) || []).length,
    };
  });

  console.log('=== POST-RELOAD AUDIT ===');
  console.log(JSON.stringify(report, null, 2));

  const errs = [];
  if (report.error) errs.push(report.error);
  if (report.titleVal !== prepared.title) errs.push(`Title mismatch: got "${report.titleVal}"`);
  if (report.imgCount !== prepared.images.length) errs.push(`Image count mismatch: ${report.imgCount}/${prepared.images.length}`);
  if (report.brokenImgs?.length) errs.push(`Broken images: ${JSON.stringify(report.brokenImgs)}`);
  if (report.h2 !== prepared.expectedH2) errs.push(`H2 count mismatch: ${report.h2}/${prepared.expectedH2}`);
  if (report.h3 !== prepared.expectedH3) errs.push(`H3 count mismatch: ${report.h3}/${prepared.expectedH3}`);
  if (report.hasRef) errs.push('Found 参考资料 heading after reload');
  if (report.rawBoldLeftover > 0) errs.push(`Found ${report.rawBoldLeftover} raw ** leftovers`);
  if (report.rawAdmonitionLeftover > 0) errs.push(`Found ${report.rawAdmonitionLeftover} raw ::: leftovers`);
  if (report.rawFenceLeftover > 0) errs.push(`Found ${report.rawFenceLeftover} raw \`\`\` leftovers`);
  if (report.rawPlaceholderLeftover > 0) errs.push(`Found ${report.rawPlaceholderLeftover} raw ZH_IMG leftovers`);
  if (report.textLen < prepared.plainLen * 0.75) errs.push(`Text truncated: ${report.textLen} vs ~${prepared.plainLen}`);
  if (errs.length) throw new Error(`POST-RELOAD AUDIT FAILED:\n  - ${errs.join('\n  - ')}`);
  return report;
}

async function configurePublishSettings(cdp, { coverPath, column, topics }) {
  await cdp.evalFn(() => window.scrollTo(0, document.body.scrollHeight));
  await sleep(600);

  // 1. Cover image (verify thumbnail actually renders; retry up to 3 times if Zhihu silently drops it)
  if (coverPath) {
    const checkCoverPresent = () =>
      cdp.evalFn(() => {
        const lbl = [...document.querySelectorAll('label')].find((l) => l.innerText.trim() === '添加封面');
        const box = lbl?.parentElement;
        if (!box) return false;
        const img = box.querySelector('img');
        return !!(img && img.src && img.complete && img.naturalWidth > 100);
      });

    let coverOk = await checkCoverPresent();
    if (coverOk) {
      console.log('  [cover] verified cover thumbnail present');
    } else {
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const doc = await cdp.send('DOM.getDocument', { depth: -1 });
        const coverNode = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input.UploadPicture-input' });
        if (!coverNode.nodeId) {
          console.log('  [cover] UploadPicture-input not present (cover already bound)');
          coverOk = true;
          break;
        }
        if (attempt > 1) {
          console.log(`  [cover] retry ${attempt}/3...`);
          await cdp.evalFn(() => {
            const inp = document.querySelector('input.UploadPicture-input');
            if (inp) inp.value = '';
          });
          await sleep(2000);
        }
        await cdp.send('DOM.setFileInputFiles', { nodeId: coverNode.nodeId, files: [coverPath] });
        await sleep(2500);
        await cdp.evalFn(async () => {
          const modal = document.querySelector('.Modal-inner, [role="dialog"]');
          if (modal && /裁剪|封面/.test(modal.innerText)) {
            const ok = [...modal.querySelectorAll('button')].find((b) => /确定|完成|保存/.test(b.innerText));
            if (ok) { ok.click(); await new Promise((r) => setTimeout(r, 1500)); }
          }
        });
        const coverDeadline = Date.now() + 10000;
        while (Date.now() < coverDeadline) {
          if (await checkCoverPresent()) {
            coverOk = true;
            break;
          }
          await sleep(500);
        }
        if (coverOk) {
          console.log(`  [cover] verified cover thumbnail present (attempt ${attempt})`);
          break;
        }
      }
    }
    if (!coverOk) {
      throw new Error('Cover upload failed: thumbnail did not appear in 添加封面 after 3 attempts');
    }
  }

  // 2. Column binding
  if (column) {
    const colRes = await cdp.evalFn(async (targetCol) => {
      const radioLabel = [...document.querySelectorAll('label')].find((l) => l.innerText.trim() === '发布到专栏');
      if (!radioLabel) {
        // Already-published article /edit pages omit the column radio once bound; verify on live page after update.
        const isUpdateMode = [...document.querySelectorAll('button')].some((b) => /^(更新|确认更新|发布更新)$/.test(b.innerText.trim()));
        if (isUpdateMode || document.body.innerText.includes(targetCol)) {
          return { selected: targetCol, alreadyBound: true };
        }
        return { error: `COLUMN_NOT_FOUND: 发布到专栏 option not found for "${targetCol}"` };
      }
      radioLabel.click();
      await new Promise((r) => setTimeout(r, 800));
      const selectBtn = [...document.querySelectorAll('button.Select-button')].find((b) => {
        const txt = b.innerText.trim();
        return txt.includes(targetCol) || txt.includes('选择专栏') || b.closest('[class*="Column"]');
      }) || [...document.querySelectorAll('button.Select-button')].find((b) => !/无声明|未选择/.test(b.innerText.trim()));
      if (!selectBtn) {
        if (document.body.innerText.includes(targetCol)) return { selected: targetCol, alreadyBound: true };
        return { error: `COLUMN_NOT_FOUND: Select-button not found for "${targetCol}"` };
      }
      if (selectBtn.innerText.trim() !== targetCol) {
        selectBtn.click();
        await new Promise((r) => setTimeout(r, 600));
        const opt = [...document.querySelectorAll('[role="option"], .Select-option, .Menu-item, button')].find(
          (o) => o !== selectBtn && !o.closest('[class*="Toolbar"]') && o.innerText.trim() === targetCol,
        );
        if (!opt) {
          document.body.click();
          return { error: `COLUMN_NOT_FOUND: "${targetCol}" not in account columns (create & wait for Zhihu review first)` };
        }
        opt.click();
        await new Promise((r) => setTimeout(r, 600));
      }
      return { selected: selectBtn.innerText.trim() };
    }, column);
    console.log('  [column]', JSON.stringify(colRes));
    if (colRes.error || colRes.selected !== column) {
      throw new Error(colRes.error || `Column selection mismatch: ${JSON.stringify(colRes)}`);
    }
  }

  // 3. Topics (strictly isolated from top toolbar)
  const addedTopics = [];
  for (const topic of topics.slice(0, 3)) {
    const clickedAdd = await cdp.evalFn(async () => {
      const btn = [...document.querySelectorAll('button, div, span')].find(
        (el) => el.innerText && el.innerText.trim() === '添加话题' && !el.closest('[class*="Toolbar"]'),
      );
      if (!btn) return false;
      btn.scrollIntoView({ behavior: 'instant', block: 'center' });
      btn.click();
      await new Promise((r) => setTimeout(r, 500));
      const inp = document.querySelector('input[placeholder*="搜索话题"]');
      if (!inp) return false;
      inp.focus();
      return true;
    });
    if (!clickedAdd) break;

    await cdp.evalFn(() => {
      const inp = document.querySelector('input[placeholder*="搜索话题"]');
      if (inp) { inp.focus(); inp.select(); }
    });
    await cdp.send('Input.insertText', { text: topic });
    await sleep(1600);

    const picked = await cdp.evalFn(async (target) => {
      const inp = document.querySelector('input[placeholder*="搜索话题"]');
      if (!inp) return null;
      const inpRect = inp.getBoundingClientRect();
      const candidates = [...document.querySelectorAll('button, li, [role="option"], [role="menuitem"], .Menu-item')]
        .filter((el) => {
          if (el.contains(inp) || el.querySelector('input')) return false;
          if (el.closest('[class*="Toolbar"], .WriteIndex-toolbar, header')) return false;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          if (Math.abs(r.top - inpRect.bottom) > 360 || Math.abs(r.left - inpRect.left) > 360) return false;
          const t = (el.innerText || '').replace(/[\u200b\u200c\u200d\ufeff]/g, '').trim();
          return t.length >= 2 && t.length <= 30 && !/搜索话题|添加话题|发布|预览|取消|无声明|未选择|添加来源|定时发布/.test(t);
        });
      const pick =
        candidates.find((el) => el.innerText.trim().toLowerCase() === target.toLowerCase()) ||
        candidates.find((el) => el.innerText.trim().toLowerCase().includes(target.toLowerCase())) ||
        candidates[0];
      if (pick) {
        const text = pick.innerText.trim();
        pick.click();
        await new Promise((r) => setTimeout(r, 600));
        return text;
      }
      const closeBtn = inp.parentElement?.querySelector('button');
      if (closeBtn) closeBtn.click();
      return null;
    }, topic);
    if (picked) addedTopics.push(picked);
  }
  console.log('  [topics]', addedTopics);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.checkLogin) {
    await ensureZhihuChrome(opts.port);
    const tab = await getWorkTab(opts.port);
    const cdp = new CDP(tab.webSocketDebuggerUrl);
    await cdp.connect();
    try {
      await cdp.send('Page.navigate', { url: 'https://zhuanlan.zhihu.com/write' });
      await sleep(3500);
      const st = await checkLoginAndAccount(cdp);
      if (!st.loggedIn) {
        console.log(`LOGIN_REQUIRED url=${st.url}`);
        process.exit(10);
      }
      console.log(`LOGIN_OK name=${st.name || ''} token=${st.url_token || ''} columns=${st.columns_count ?? '?'}`);
    } finally {
      cdp.close();
    }
    return;
  }

  const targetColumn = opts.noColumn ? null : (opts.column || defaultColumnForMarkdown(opts.mdPath));
  console.log(`Preparing: ${path.basename(opts.mdPath)} (column=${targetColumn || 'none'})`);
  const prepared = await prepareArticle(opts.mdPath, targetColumn, { captionsFile: opts.captionsFile });
  console.log(`Prepared OK: "${prepared.title}" | h2=${prepared.expectedH2} h3=${prepared.expectedH3} imgs=${prepared.images.length} (mermaid=${prepared.mermaidCount}, tables=${prepared.tableCount}) plainLen=${prepared.plainLen}`);
  if (opts.prepareOnly) return;

  await ensureZhihuChrome(opts.port);
  const tab = await getWorkTab(opts.port);
  const cdp = new CDP(tab.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('DOM.enable');

  try {
    let startUrl = 'https://zhuanlan.zhihu.com/write';
    if (opts.articleUrl) {
      startUrl = opts.articleUrl.replace(/\/$/, '');
      if (/\/p\/\d+$/.test(startUrl)) startUrl += '/edit';
    }
    console.log(`1. Opening ${startUrl} ...`);
    await cdp.send('Page.navigate', { url: startUrl });
    await sleep(4000);

    const login = await checkLoginAndAccount(cdp);
    if (!login.loggedIn) {
      console.log(`LOGIN_REQUIRED url=${login.url}`);
      process.exit(10);
    }
    console.log(`   Account: ${login.name || '(unknown)'} (${login.url_token || ''})`);

    const ready = await cdp.evalFn(() => ({
      url: location.href,
      hasTitle: !!document.querySelector('textarea[placeholder*="请输入标题"]'),
      hasEditor: !!document.querySelector('[contenteditable="true"]'),
    }));
    if (!ready.hasTitle || !ready.hasEditor) {
      throw new Error(`Zhihu editor not ready: ${JSON.stringify(ready)}`);
    }

    if (opts.articleUrl) {
      console.log('   Clearing existing article content before clean rebuild...');
      await clearEditor(cdp);
    }

    console.log('2. Setting article title...');
    await cdp.evalFn((title) => {
      const ta = document.querySelector('textarea[placeholder*="请输入标题"]');
      ta.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, title);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new Event('change', { bubbles: true }));
    }, prepared.title);
    await sleep(2500);

    console.log(`3. Uploading ${prepared.images.length} images to Zhihu CDN (delay=${opts.uploadDelay}ms)...`);
    const uploadedMeta = await uploadImagesSequentially(cdp, prepared.images, opts.uploadDelay);

    console.log('4. Clearing temporary uploaded image blocks...');
    await clearEditor(cdp);

    let finalHtml = prepared.htmlTemplate;
    for (let i = 0; i < prepared.images.length; i += 1) {
      const u = uploadedMeta[i];
      const cap = prepared.images[i].caption;
      const figCap = cap ? `<figcaption>${escapeHtml(cap)}</figcaption>` : '';
      const wmAttr = u.wm ? ` data-watermark-src="${escapeHtml(u.wm)}"` : '';
      const figHtml = `<figure><img src="${escapeHtml(u.src)}" data-rawwidth="${escapeHtml(u.rawW)}" data-rawheight="${escapeHtml(u.rawH)}" data-original-src="${escapeHtml(u.orig)}"${wmAttr} data-size="normal">${figCap}</figure>`;
      finalHtml = finalHtml.replace(`<!--ZH_IMG:${i}-->`, figHtml);
    }
    await fsp.writeFile(path.join(prepared.workDir, 'final-paste.html'), finalHtml, 'utf8');

    console.log('5. Pasting full clean HTML into Zhihu editor...');
    const pasteTs = Date.now();
    await cdp.evalFn(async (html) => {
      const ed = document.querySelector('[contenteditable="true"]');
      ed.focus();
      const dt = new DataTransfer();
      dt.setData('text/html', html);
      dt.setData('text/plain', 'article');
      ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 3000));
    }, finalHtml);

    console.log('6. Waiting for Zhihu draft auto-save...');
    await waitForDraftSaved(cdp, pasteTs, 25000);
    await sleep(3000);

    console.log('7. Reloading draft to verify persistence & zero broken images...');
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(5000);

    const audit = await auditEditorAfterReload(cdp, prepared);
    console.log(`Audit PASSED! Draft URL: ${audit.url}`);

    console.log('8. Configuring cover image, column, and topics...');
    await configurePublishSettings(cdp, {
      coverPath: prepared.coverPath,
      column: targetColumn,
      topics: opts.topics,
    });
    await sleep(3000);

    await cdp.evalFn(() => window.scrollTo(0, 0));
    await sleep(400);
    const shotTop = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await fsp.writeFile(path.join(prepared.workDir, 'editor-top.png'), Buffer.from(shotTop.data, 'base64'));

    await cdp.evalFn(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(400);
    const shotBot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await fsp.writeFile(path.join(prepared.workDir, 'editor-settings.png'), Buffer.from(shotBot.data, 'base64'));

    if (!opts.publish) {
      console.log(`DRAFT_OK url=${audit.url}`);
      return;
    }

    console.log('9. Clicking 发布/更新...');
    const pubClick = await cdp.evalFn(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => /^(发布|更新|确认更新|发布更新)$/.test(b.innerText.trim()) && !b.disabled);
      if (!btn) return { error: 'Publish/Update button not found or disabled' };
      const label = btn.innerText.trim();
      btn.click();
      return { clicked: label };
    });
    console.log('  [publish click]', JSON.stringify(pubClick));
    if (pubClick.error) throw new Error(pubClick.error);

    await sleep(2500);
    const pubDeadline = Date.now() + 35000;
    let liveUrl = '';
    while (Date.now() < pubDeadline) {
      try {
        const cur = await cdp.evalFn(() => {
          const modal = document.querySelector('.Modal-inner, [role="dialog"]');
          if (modal) {
            const ok = [...modal.querySelectorAll('button')].find((b) => /确定|确认|发布|更新/.test(b.innerText) && !/取消/.test(b.innerText));
            if (ok) ok.click();
          }
          return location.href;
        });
        if (/zhuanlan\.zhihu\.com\/p\/\d+$/.test(cur.split('?')[0])) {
          liveUrl = cur.split('?')[0];
          break;
        }
      } catch {
        // navigation in progress
      }
      await sleep(1000);
    }
    if (!liveUrl) throw new Error('Did not redirect to live published Zhihu URL');

    await sleep(3500);
    const liveAudit = await cdp.evalFn(async (expectedCol) => {
      const body = document.querySelector('.Post-RichText, .RichText');
      const imgs = body ? [...body.querySelectorAll('img')] : [];
      for (const i of imgs) {
        i.loading = 'eager';
        i.scrollIntoView({ behavior: 'instant', block: 'center' });
        await new Promise((r) => setTimeout(r, 150));
      }
      const liveImgDeadline = Date.now() + 12000;
      while (Date.now() < liveImgDeadline) {
        if (imgs.every((i) => i.complete && i.naturalWidth >= 300)) break;
        await new Promise((r) => setTimeout(r, 400));
      }
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 300));
      const h2Texts = body ? [...body.querySelectorAll('h2')].map((h) => h.innerText.trim()) : [];
      const figcaptions = body
        ? [...body.querySelectorAll('figcaption')].map((f) => f.innerText.trim()).filter(Boolean)
        : [];
      const broken = imgs.filter((i) => !i.complete || i.naturalWidth < 300).map((i) => ({ src: i.src.slice(0, 80), w: i.naturalWidth }));
      return {
        url: location.href,
        title: document.querySelector('.Post-Title')?.innerText?.trim() || '',
        hasCol: expectedCol ? document.body.innerText.includes(expectedCol) : true,
        hasRef: h2Texts.some((t) => /参考资料/.test(t)),
        topics: [...new Set([...document.querySelectorAll('.Post-topicsAndReviewer .Tag, .TopicLink')].map((t) => t.innerText.trim()).filter(Boolean))],
        h2: h2Texts.length,
        h3: body ? body.querySelectorAll('h3').length : 0,
        imgCount: imgs.length,
        captionCount: figcaptions.length,
        figcaptions,
        brokenCount: broken.length,
        broken,
      };
    }, targetColumn);

    const badLiveCaptions = (liveAudit.figcaptions || [])
      .map((cap) => ({ cap, check: validateCaption(cap) }))
      .filter((x) => !x.check.ok);
    liveAudit.maxCaptionWidth = (liveAudit.figcaptions || []).reduce(
      (max, cap) => Math.max(max, validateCaption(cap).width),
      0,
    );
    delete liveAudit.figcaptions;

    const shotLive = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await fsp.writeFile(path.join(prepared.workDir, 'live-top.png'), Buffer.from(shotLive.data, 'base64'));
    console.log('=== LIVE PUBLISHED AUDIT ===');
    console.log(JSON.stringify(liveAudit, null, 2));

    if (
      liveAudit.brokenCount > 0 ||
      !liveAudit.hasCol ||
      liveAudit.hasRef ||
      badLiveCaptions.length > 0 ||
      liveAudit.imgCount !== prepared.images.length ||
      liveAudit.h2 !== prepared.expectedH2 ||
      liveAudit.h3 !== prepared.expectedH3
    ) {
      const capMsg = badLiveCaptions.length
        ? ` badCaptions=${JSON.stringify(badLiveCaptions.map((x) => x.cap))}`
        : '';
      throw new Error(`Live audit failed: broken=${liveAudit.brokenCount} hasCol=${liveAudit.hasCol} hasRef=${liveAudit.hasRef} imgs=${liveAudit.imgCount}/${prepared.images.length} h2=${liveAudit.h2}/${prepared.expectedH2} h3=${liveAudit.h3}/${prepared.expectedH3}${capMsg}`);
    }
    console.log(`PUBLISHED_OK url=${liveUrl}`);
  } finally {
    cdp.close();
  }
}

main().catch((e) => {
  console.error('ERROR:', e.message || e);
  process.exit(1);
});
