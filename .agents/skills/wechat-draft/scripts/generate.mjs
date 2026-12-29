#!/usr/bin/env node
/**
 * Convert a johns-blog Markdown article into WeChat-ready HTML
 * that approximates the live docs typography (not site chrome).
 *
 * Usage:
 *   node .agents/skills/wechat-draft/scripts/generate.mjs <markdown-path>
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { marked, Renderer } from 'marked';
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
import { composeCover } from './compose-cover.mjs';
import {
  formatCaptionTodoReport,
  loadCaptionOverrides,
  normalizeImageHrefKey,
  resolveImageCaption,
} from './image-caption.mjs';
import { classifyCodeBlock, renderCodeBlocksToPngs } from './render-code.mjs';
import { renderTablesToPngs } from './render-table.mjs';

const require = createRequire(import.meta.url);
const Prism = require('prismjs');
const prismComponents = require('prismjs/components.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(__dirname, '..');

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

const C = {
  text: '#172b4d',
  subtle: '#777E90',
  primary: '#2F80ED',
  code: '#c7254e',
  codeBg: '#f4f5f7',
  preBg: '#272822',
  preFg: '#f8f8f2',
  border: '#e6e8eb',
  tableHead: '#f4f6f8',
  surface: '#f9f9f9',
  infoBg: '#eef5fd',
  warnBg: '#fdf6ec',
  warn: '#e6a23c',
  white: '#ffffff',
};

// Keep font-family names unquoted: WeChat escapes `'` inside style="..." to
// `&#39;` on first save, and when a multi-article draft is later auto-saved or
// published (re-submitting raw HTML for non-active tabs), WeChat's server
// sanitizer rejects `&#39;` inside style="..." and wipes the entire attribute
// to style="", destroying inline code highlights and text code-block styles.
const FONT =
  '-apple-system,BlinkMacSystemFont,PingFang SC,Hiragino Sans GB,Microsoft YaHei,sans-serif';
const MONO =
  'ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,Liberation Mono,Courier New,monospace';

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// WeChat rejects a non-http href with 64562. Keep real web links, and turn
// site-root paths into the public site URL. Anchors and mailto stay empty
// so the caller can keep only the link text.
function wechatHref(href) {
  const value = String(href || '').trim();
  if (!value || value.startsWith('#') || value.toLowerCase().startsWith('mailto:')) return '';
  if (value.startsWith('/') && !value.startsWith('//')) return `https://johng.cn${value}`;
  if (value.startsWith('//')) return `https:${value}`;
  if (/^https?:\/\//i.test(value)) return value;
  return '';
}

// WeChat's editor turns source newlines into visible breaks and empty list items.
function compactForWechat(html) {
  return String(html)
    .replace(/\r\n/g, '\n')
    .replace(/>\s*\n\s*</g, '><')
    .replace(/\n+/g, ' ');
}

// Docusaurus tables may use `<NW>...</NW>`, `<NW b>...</NW>`, or legacy
// `<span style={{whiteSpace: 'nowrap'}}>...</span>` to keep a cell on one line.
// Marked does not treat JSX components or JSX style objects as HTML, so WeChat
// would show raw tags as text. Preserve the nowrap hint as a neutral HTML
// attribute for table-to-image rendering, and unwrap any leftovers outside
// tables before writing WeChat HTML. Inline code spans match first so backtick
// examples like `` `<NW>` `` remain untouched.
const MDX_NOWRAP_TOKEN =
  /(`+)(?!`)[^\n]*?\1|<NW(\s+[^>]*)?>((?:(?!<\/?NW\b)[\s\S])*?)<\/NW>|<span\s+(?:style=\{\{\s*whiteSpace:\s*['"]nowrap['"]\s*\}\}|className=["'][^"']*\bmd-nowrap\b[^"']*["'])\s*>((?:(?!<\/?span\b)[\s\S])*?)<\/span>/g;

const MDX_TABLE_WRAPPER_OPEN =
  /<div\b(?:[^>]*\bclassName=["'][^"']*\btable-scroll\b[^"']*["']|[^>]*\bstyle=\{\{\s*overflowX:\s*['"]auto['"]\s*\}\})[^>]*>/gi;

function mapOutsideCodeFences(md, fn) {
  const parts = String(md).split(/(```[\s\S]*?```)/g);
  return parts
    .map((part, index) => {
      if (index % 2 === 1 && part.startsWith('```')) return part;
      return fn(part);
    })
    .join('');
}

function normalizeMdxNowrapSpans(md) {
  return mapOutsideCodeFences(md, (part) => {
    let cur = part;
    let prev;
    do {
      prev = cur;
      cur = cur.replace(
        MDX_NOWRAP_TOKEN,
        (match, codeTicks, nwAttrs, nwInner, spanInner) => {
          if (codeTicks) return match;
          if (nwInner !== undefined) {
            const isBold = /\b(?:b|bold)(?:\s*=\s*\{\s*true\s*\})?(?=[\s/>]|$)/.test(
              nwAttrs || '',
            );
            return isBold
              ? `<span data-wx-nowrap="1"><strong>${nwInner}</strong></span>`
              : `<span data-wx-nowrap="1">${nwInner}</span>`;
          }
          return `<span data-wx-nowrap="1">${spanInner}</span>`;
        },
      );
    } while (cur !== prev);
    return cur;
  });
}

// Strip 「参考资料」 sections (e.g. `## 参考资料`, `### 参考资料`, `## 参考资料：`,
// `## 参考资料与延伸阅读`, `# 五、参考资料`) when generating WeChat HTML, while
// leaving source Markdown files untouched. Respects fenced code blocks and
// removes everything under the heading until the next heading of equal or
// higher level (or EOF).
const REFERENCE_HEADING_RE =
  /^(?:[一二三四五六七八九十\d]+[、.．)\s]+)?参考资料(?:[：:]|与延伸阅读)?$/;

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
        if (skipLevel > 0 && level <= skipLevel) {
          skipLevel = 0;
        }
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

// Strip Docusaurus JSX scroll wrappers (<div className="table-scroll..."> or
// <div style={{overflowX: 'auto'}}>) around tables so raw JSX never enters WeChat HTML.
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
          if (depth === 0) {
            closeMatch = m;
            break;
          }
        } else {
          depth += 1;
        }
      }
      if (closeMatch) {
        const inner = cur.slice(afterOpen, closeMatch.index);
        cur = cur.slice(0, start) + inner + cur.slice(closeMatch.index + closeMatch[0].length);
      } else {
        cur = cur.slice(0, start) + cur.slice(afterOpen);
      }
    }
    return cur;
  });
}

function stripWechatNowrapMarkers(html) {
  let cur = String(html);
  let prev;
  do {
    prev = cur;
    cur = cur.replace(/<span\s+data-wx-nowrap="1">([\s\S]*?)<\/span>/gi, '$1');
  } while (cur !== prev);
  return cur;
}

function plainTextFromHtml(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function tableAltFromHeaders(headerTexts) {
  const labels = (headerTexts || []).map((s) => plainTextFromHtml(s)).filter(Boolean);
  if (!labels.length) return '数据表格';
  const joined = labels.join(' / ');
  const summary = joined.length > 60 ? `${joined.slice(0, 57)}…` : joined;
  return `表格：${summary}`;
}

function tableAltFromHtml(tableHtml) {
  const firstRow = String(tableHtml).match(/<tr\b[^>]*>([\s\S]*?)<\/tr>/i);
  if (!firstRow) return '数据表格';
  const headers = [...firstRow[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((m) => m[1]);
  return tableAltFromHeaders(headers);
}

function rewriteRawTableHtml(rawHtml, mdDir) {
  let out = String(rawHtml).replace(
    /<span\s+data-wx-nowrap="1">/gi,
    '<span class="wx-nowrap">',
  );
  if (mdDir) {
    out = out.replace(/(<img\b[^>]*\bsrc=["'])([^"']+)(["'])/gi, (all, pre, src, post) => {
      if (/^(?:https?:|data:|file:)/i.test(src)) return all;
      const abs = resolveAsset(mdDir, cleanHref(src));
      if (!existsSync(abs)) return all;
      return `${pre}${pathToFileURL(abs).href}${post}`;
    });
  }
  return out;
}

function registerTable(ctx, tableHtml, alt) {
  const index = ctx.tables.length;
  ctx.tables.push({ html: tableHtml, alt: alt || '数据表格' });
  return `<!--WX_TABLE:${index}-->`;
}

// Same cascade as the site okaidia theme (prism-react-renderer plus the
// atrule / important / variable patches in docusaurus.config.ts). Later rows
// win, matching CSS. Colors equal to the code foreground are omitted: a span
// of that color wraps inner tokens, and WeChat then paints the whole line
// with the outer color.
const TOKEN_STYLES = [
  ['changed', '#a2bffc'],
  ['deleted', '#f92672'],
  ['inserted', '#addb67'],
  ['comment', '#8292a2'],
  ['prolog', '#8292a2'],
  ['cdata', '#8292a2'],
  ['string', '#a6e22e'],
  ['url', '#a6e22e'],
  ['regex', '#a6e22e'],
  ['number', '#ae81ff'],
  ['boolean', '#ae81ff'],
  ['builtin', '#e6db74'],
  ['char', '#e6db74'],
  ['constant', '#e6db74'],
  ['function', '#e6db74'],
  ['class-name', '#e6db74'],
  ['selector', '#a6e22e'],
  ['keyword', '#66d9ef'],
  ['operator', '#66d9ef'],
  ['property', '#f92672'],
  ['tag', '#f92672'],
  ['attr-name', '#a6e22e'],
  ['attr-value', '#e6db74'],
  ['symbol', '#f92672'],
  ['doctype', '#8292a2'],
  ['rule', '#e6db74'],
  ['atrule', '#e6db74'],
  ['important', '#fd971f'],
  ['variable', '#ae81ff'],
];
const TOKEN_COLOR = Object.fromEntries(TOKEN_STYLES);

const TREE_BRANCH_RE = /^[ \t│├└─]*[├└]─+\s+\S/m;
const BOX_DIAGRAM_RE = /[┌┐┤┘]/;
const TREE_PRISM_GRAMMAR = {
  comment: {
    pattern: /(^|[ \t])#.*/,
    lookbehind: true,
  },
};
Prism.languages.tree = TREE_PRISM_GRAMMAR;
Prism.languages.treeview = TREE_PRISM_GRAMMAR;

function isTreeCodeBlock(code) {
  return TREE_BRANCH_RE.test(code) && !BOX_DIAGRAM_RE.test(code);
}

const LANG_ALIAS = {
  yml: 'yaml',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  py: 'python',
  golang: 'go',
  js: 'javascript',
  ts: 'typescript',
  md: 'markdown',
  html: 'markup',
  xml: 'markup',
  dockerfile: 'docker',
  proto: 'protobuf',
  tree: 'tree',
  treeview: 'tree',
  text: '',
  txt: '',
  plaintext: '',
  plain: '',
};

function loadPrismLang(id) {
  if (!id || id === 'meta') return null;
  if (Prism.languages[id]) return Prism.languages[id];
  const meta = prismComponents.languages[id];
  if (!meta) return null;
  const reqs = meta.require ? [].concat(meta.require) : [];
  for (const req of reqs) {
    if (!loadPrismLang(req)) return null;
  }
  require(`prismjs/components/prism-${id}.js`);
  return Prism.languages[id] || null;
}

function tokenColor(cls) {
  const names = new Set(cls.split(/\s+/));
  let color = '';
  for (const [name, value] of TOKEN_STYLES) {
    if (names.has(name) && value.toLowerCase() !== C.preFg.toLowerCase()) color = value;
  }
  return color;
}

function unwrapPlainSpans(html) {
  const open = '<span data-plain="1">';
  const close = '</span>';
  let result = '';
  let i = 0;
  while (i < html.length) {
    if (html.startsWith(open, i)) {
      let depth = 1;
      let j = i + open.length;
      const innerStart = j;
      while (j < html.length && depth > 0) {
        if (html.startsWith('<span', j)) {
          depth += 1;
          j = html.indexOf('>', j) + 1;
        } else if (html.startsWith(close, j)) {
          depth -= 1;
          if (depth === 0) break;
          j += close.length;
        } else {
          j += 1;
        }
      }
      result += unwrapPlainSpans(html.slice(innerStart, j));
      i = j + close.length;
    } else {
      result += html[i];
      i += 1;
    }
  }
  return result;
}

function colorizePrism(html) {
  const replaced = html.replace(/<span class="token ([^"]+)">/g, (_, cls) => {
    const color = tokenColor(cls);
    return color ? `<span style="color:${color}">` : '<span data-plain="1">';
  });
  return unwrapPlainSpans(replaced);
}

function splitHighlightedLines(html) {
  const re = /<span style="color:[^"]+">|<\/span>|\n|[^<\n]+/g;
  const parts = html.match(re);
  if (!parts || parts.join('') !== html) return null;
  const lines = [];
  const stack = [];
  let buf = '';
  for (const tok of parts) {
    if (tok === '\n') {
      for (let k = stack.length - 1; k >= 0; k -= 1) buf += '</span>';
      lines.push(buf);
      buf = stack.join('');
    } else if (tok.startsWith('<span')) {
      stack.push(tok);
      buf += tok;
    } else if (tok === '</span>') {
      stack.pop();
      buf += tok;
    } else {
      buf += tok;
    }
  }
  lines.push(buf);
  return lines;
}

function highlightFormulaLine(line) {
  const re =
    /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(\d+(?:\.\d+)?)|([A-Za-z_][\w]*)|([=+\-*/×÷<>|&%^~]+|[()[\]{},.:])|([ \t]+)|([^\s"'A-Za-z0-9_=+\-*/×÷<>|&%^~()[\]{},.:]+)/g;
  let out = '';
  let last = 0;
  for (const match of line.matchAll(re)) {
    const [all, str, num, id, op, space, other] = match;
    if (match.index > last) out += escapeHtml(line.slice(last, match.index));
    if (space) out += space;
    else if (other) out += escapeHtml(other);
    else if (str) out += `<span style="color:${TOKEN_COLOR.string}">${escapeHtml(str)}</span>`;
    else if (num) out += `<span style="color:${TOKEN_COLOR.number}">${escapeHtml(num)}</span>`;
    else if (id) out += `<span style="color:${TOKEN_COLOR.builtin}">${escapeHtml(id)}</span>`;
    else if (op) out += `<span style="color:${TOKEN_COLOR.operator}">${escapeHtml(op)}</span>`;
    last = match.index + all.length;
  }
  if (last < line.length) out += escapeHtml(line.slice(last));
  return out;
}

function highlightCodeLines(text, lang) {
  const raw = String(lang || '').trim().toLowerCase();
  const baseId = Object.prototype.hasOwnProperty.call(LANG_ALIAS, raw) ? LANG_ALIAS[raw] : raw;
  const source = String(text).replace(/\n$/, '');
  const lines = source.split('\n');
  const id = !baseId && isTreeCodeBlock(source) ? 'tree' : baseId;
  if (!id) return lines.map(highlightFormulaLine);
  try {
    const grammar = loadPrismLang(id);
    if (!grammar) return lines.map(highlightFormulaLine);
    const html = colorizePrism(Prism.highlight(source, grammar, id));
    const split = splitHighlightedLines(html);
    if (split && split.length === lines.length) return split;
    return lines.map((line) => colorizePrism(Prism.highlight(line, grammar, id)));
  } catch (err) {
    console.warn('highlight', id, err.message);
    return lines.map(highlightFormulaLine);
  }
}

function freezeCodeSpaces(html) {
  return html
    .replace(/\t/g, '    ')
    .replace(/^( +)/, (spaces) => '&#160;'.repeat(spaces.length))
    .replace(/ {2,}/g, (spaces) => '&#160;'.repeat(spaces.length));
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

// Bump when the renderer or theme changes so cached mermaid PNGs are redrawn.
const MERMAID_RENDERER = 'mermaid-11.5.0-chrome-v2';

function chromeBinary() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  const found = candidates.find((item) => existsSync(item));
  if (!found) throw new Error('找不到 Chrome，无法按站点同一版 Mermaid 渲染示意图');
  return found;
}

function mermaidHtml(code) {
  const theme = {
    fontFamily: "PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif",
    fontSize: '16px',
    primaryColor: '#EAF2FD',
    primaryTextColor: C.text,
    primaryBorderColor: C.primary,
    lineColor: '#4C5A6B',
    secondaryColor: '#F4F6F8',
    tertiaryColor: '#FFFFFF',
    noteBkgColor: '#FFF7E6',
    noteTextColor: C.text,
    actorBkg: '#EAF2FD',
    actorBorder: C.primary,
    actorTextColor: C.text,
    signalColor: C.text,
    signalTextColor: C.text,
    activationBkgColor: '#D6E8FB',
    activationBorderColor: C.primary,
    labelBoxBkgColor: '#F4F6F8',
    labelTextColor: C.text,
    clusterBkg: '#F7F9FC',
    clusterBorder: '#C5D4E8',
  };
  const script = path.join(ROOT, 'node_modules/mermaid/dist/mermaid.min.js');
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

function runChrome(args) {
  return execFileSync(chromeBinary(), args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

async function mermaidToPng(code, outPath) {
  // mermaid.ink stretches a short subgraph that links to a taller one, so the
  // first panel keeps a large blank at the bottom. Render with the site's
  // Mermaid 11.5.0 instead.
  const hash = createHash('sha1').update(`${MERMAID_RENDERER}\n${code}`).digest('hex');
  const cacheFile = path.join(path.dirname(outPath), '..', 'mermaid-cache.json');
  let cache = {};
  if (existsSync(cacheFile)) {
    try {
      cache = JSON.parse(await readFile(cacheFile, 'utf8'));
    } catch {
      cache = {};
    }
  }
  const key = path.basename(outPath);
  if (existsSync(outPath) && cache[key] === hash) return 'cached';
  const htmlPath = path.join(tmpdir(), `wechat-mermaid-${hash}.html`);
  const shotPath = path.join(tmpdir(), `wechat-mermaid-${hash}.png`);
  await writeFile(htmlPath, mermaidHtml(code));
  const page = pathToFileURL(htmlPath).href;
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
  const dom = runChrome([...common, '--window-size=800,600', '--dump-dom', page]);
  if (/Unsupported markdown:/i.test(dom)) {
    throw new Error('Mermaid 渲染出现 Unsupported markdown（常见于同一节点内出现两个 ~ 被误解析为删除线，请改用 –）');
  }
  const size = dom.match(/data-size="(\d+)x(\d+)"/);
  if (!size) throw new Error('Mermaid 没有渲染出尺寸');
  const width = Number(size[1]);
  const height = Number(size[2]);
  runChrome([
    ...common,
    `--window-size=${width},${height}`,
    `--screenshot=${shotPath}`,
    page,
  ]);
  await sharp(shotPath)
    .flatten({ background: '#ffffff' })
    .png({ compressionLevel: 9 })
    .toFile(outPath);
  await rm(htmlPath, { force: true });
  await rm(shotPath, { force: true });
  cache[key] = hash;
  await writeFile(cacheFile, JSON.stringify(cache));
  return 'ok';
}

async function inspectAnimated(srcPath) {
  try {
    const meta = await sharp(srcPath, { animated: true, limitInputPixels: false }).metadata();
    return {
      isGif: meta.format === 'gif' || path.extname(srcPath).toLowerCase() === '.gif',
      isAnimated: Boolean(meta.pages && meta.pages > 1),
    };
  } catch {
    return {
      isGif: path.extname(srcPath).toLowerCase() === '.gif',
      isAnimated: false,
    };
  }
}

const TRANSPARENT_LIGHT_BG = { r: 247, g: 249, b: 252 }; // #f7f9fc — soft light neutral card tint

async function analyzeTransparency(srcPath) {
  const { data, info } = await sharp(srcPath)
    .rotate()
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h, channels: c } = info;
  const total = w * h;
  let transparent = 0;
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    for (let x = 0; x < w; x += 1) {
      const a = data[(row + x) * c + 3];
      if (a < 250) {
        transparent += 1;
      }
      if (a >= 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const ratio = total > 0 ? transparent / total : 0;
  const tightEdge =
    maxX >= minX && maxY >= minY
      ? Math.min(minX, w - 1 - maxX, minY, h - 1 - maxY) < Math.max(16, Math.round(Math.min(w, h) * 0.04))
      : false;
  return { ratio, tightEdge, width: w, height: h };
}

async function convertRaster(srcPath, outPath) {
  const meta = await sharp(srcPath).metadata();
  let pipeline = sharp(srcPath).rotate();
  let flattened = '';

  if (meta.hasAlpha) {
    const alphaInfo = await analyzeTransparency(srcPath);
    if (alphaInfo.ratio >= 0.03) {
      // Transparent diagram/icon: composite onto a soft light solid background (#f7f9fc)
      // instead of JPEG's default black, and add breathing room if content touches edges.
      // Note: sharp runs flatten() before extend(), so extend() MUST use an opaque color.
      pipeline = pipeline.flatten({ background: TRANSPARENT_LIGHT_BG });
      if (alphaInfo.tightEdge) {
        const pad = Math.max(24, Math.round(Math.min(alphaInfo.width, alphaInfo.height) * 0.06));
        pipeline = pipeline.extend({
          top: pad,
          bottom: pad,
          left: pad,
          right: pad,
          background: { ...TRANSPARENT_LIGHT_BG, alpha: 1 },
        });
      }
      flattened = `light-bg(${(alphaInfo.ratio * 100).toFixed(0)}%)`;
    } else {
      // Tiny corner alpha (e.g., rounded screenshot corners): flatten cleanly onto white.
      pipeline = pipeline.flatten({ background: '#ffffff' });
      if (alphaInfo.ratio > 0) flattened = 'white-bg';
    }
  }

  const width = Math.min((meta.width || 1280) + (flattened.startsWith('light-bg') ? 120 : 0), 1080);
  await pipeline
    .resize({ width, withoutEnlargement: true })
    .jpeg(
      flattened.startsWith('light-bg')
        ? { quality: 92, chromaSubsampling: '4:4:4', mozjpeg: true }
        : { quality: 88, mozjpeg: true },
    )
    .toFile(outPath);
  return { flattened };
}

function cleanHref(raw) {
  let href = String(raw).trim().replace(/^<|>$/g, '');
  const quoted = href.match(/^(\S+)\s+["'][^"']*["']$/);
  if (quoted) href = quoted[1];
  return href;
}

function resolveAsset(mdDir, href) {
  const direct = path.resolve(mdDir, href);
  if (existsSync(direct)) return direct;
  if (href.startsWith('/')) {
    const fromStatic = path.join(ROOT, 'static', href.replace(/^\/+/, ''));
    if (existsSync(fromStatic)) return fromStatic;
  }
  return direct;
}

function firstFigureHref(md) {
  const re = /```[\s\S]*?```|!\[[^\]]*]\(([^)]+)\)/g;
  let match;
  while ((match = re.exec(md))) {
    if (match[1]) return cleanHref(match[1]);
  }
  return '';
}

function extractMermaid(body) {
  const blocks = [];
  const replaced = body.replace(/```mermaid\n([\s\S]*?)```/g, (_, code) => {
    const i = blocks.length;
    blocks.push(code.trim());
    return `![架构或流程示意图](__MERMAID_${i}__)`;
  });
  return { body: replaced, blocks };
}

function extractAdmonitions(body) {
  return body.replace(/^:::(\w+)(?:\s+(.+))?\n([\s\S]*?)^:::\s*$/gm, (_, kind, title, inner) => {
    const label = (title || (kind === 'warning' ? '注意' : kind === 'info' ? '说明' : kind)).trim();
    return `\n\n<!--ADMONITION:${kind}:${Buffer.from(label, 'utf8').toString('base64')}-->\n${inner.trim()}\n<!--/ADMONITION-->\n\n`;
  });
}

function S(map) {
  return Object.entries(map)
    .map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}:${v}`)
    .join(';');
}

function prevCodePoint(str, index) {
  if (index <= 0) return { cp: null, prevIndex: -1 };
  const c1 = str.charCodeAt(index - 1);
  if (c1 >= 0xdc00 && c1 <= 0xdfff && index >= 2) {
    const c0 = str.charCodeAt(index - 2);
    if (c0 >= 0xd800 && c0 <= 0xdbff) {
      return {
        cp: ((c0 - 0xd800) << 10) + (c1 - 0xdc00) + 0x10000,
        prevIndex: index - 2,
      };
    }
  }
  return { cp: c1, prevIndex: index - 1 };
}

// Match docusaurus.config.ts (remark-cjk-friendly): CommonMark treats CJK letters
// as neither spaces nor punctuation, so ** fails to open or close when one side is
// CJK and the other is punctuation (backtick, quote, fullwidth paren), leaving raw
// `**` in output or cross-pairing adjacent bold spans.
function classifyAttentionDelimiter(marker, masked, runStart, runEnd) {
  const { cp: prevCp, prevIndex } = prevCodePoint(masked, runStart);
  const nextCp = runEnd < masked.length ? masked.codePointAt(runEnd) : null;
  const rawBefore = classifyCharacter(prevCp);
  const before = classifyPrecedingCharacter(
    rawBefore,
    () => prevCodePoint(masked, prevIndex).cp,
    prevCp,
  );
  const after = classifyCharacter(nextCp);
  const beforeNonCjkP = isNonCjkPunctuation(before);
  const beforeCoreMarker = prevCp === 0x2a || prevCp === 0x5f;
  const beforeSpaceOrNonCjkP = beforeNonCjkP || isUnicodeWhitespace(before) || beforeCoreMarker;
  const afterNonCjkP = isNonCjkPunctuation(after);
  const afterCoreMarker = nextCp === 0x2a || nextCp === 0x5f;
  const afterSpaceOrNonCjkP = afterNonCjkP || isUnicodeWhitespace(after) || afterCoreMarker;
  const beforeCjkOrIvs = isCjkOrIvs(before);

  const open =
    !afterSpaceOrNonCjkP ||
    (afterNonCjkP && (beforeSpaceOrNonCjkP || beforeCjkOrIvs)) ||
    nextCp === 0x7e;
  const close =
    !beforeSpaceOrNonCjkP ||
    (beforeNonCjkP && (afterSpaceOrNonCjkP || isCjk(after))) ||
    prevCp === 0x7e;

  const canOpen = marker === '*' ? open : open && (isSpaceOrPunctuation(before) || !close);
  const canClose = marker === '*' ? close : close && (isSpaceOrPunctuation(after) || !open);
  return { canOpen, canClose };
}

function cjkFriendlyEmStrong(src, maskedSrc, prevChar = '') {
  const marker = src[0];
  if (marker !== '*' && marker !== '_') return;
  let lLength = 0;
  while (lLength < src.length && src[lLength] === marker) lLength += 1;

  const masked =
    typeof maskedSrc === 'string' && maskedSrc.length >= src.length
      ? maskedSrc
      : prevChar + src;
  const startPos = masked.length - src.length;
  const { canOpen: lCanOpen, canClose: lCanClose } = classifyAttentionDelimiter(
    marker,
    masked,
    startPos,
    startPos + lLength,
  );
  if (!lCanOpen) return;

  let delimTotal = lLength;
  let midDelimTotal = 0;
  let i = startPos + lLength;
  while (i < masked.length) {
    if (masked[i] !== marker) {
      i += 1;
      continue;
    }
    const runStart = i;
    while (i < masked.length && masked[i] === marker) i += 1;
    const runEnd = i;
    let rLength = runEnd - runStart;
    const { canOpen: rCanOpen, canClose: rCanClose } = classifyAttentionDelimiter(
      marker,
      masked,
      runStart,
      runEnd,
    );
    if (!rCanOpen && !rCanClose) continue;
    if (rCanOpen && !rCanClose) {
      delimTotal += rLength;
      continue;
    }
    if (
      (lCanClose || rCanOpen) &&
      (lLength + rLength) % 3 === 0 &&
      (lLength % 3 !== 0 || rLength % 3 !== 0)
    ) {
      midDelimTotal += rLength;
      continue;
    }
    delimTotal -= rLength;
    if (delimTotal > 0) continue;

    rLength = Math.min(rLength, rLength + delimTotal + midDelimTotal);
    const raw = src.slice(0, runStart - startPos + rLength);
    if (Math.min(lLength, rLength) % 2) {
      const text = raw.slice(1, -1);
      return {
        type: 'em',
        raw,
        text,
        tokens: this.lexer.inlineTokens(text),
      };
    }
    const text = raw.slice(2, -2);
    return {
      type: 'strong',
      raw,
      text,
      tokens: this.lexer.inlineTokens(text),
    };
  }
}

function buildRenderer(ctx) {
  const renderer = new Renderer();
  const h2 = { n: 0 };
  const h3 = { n: 0 };
  const h4 = { n: 0 };

  renderer.heading = function ({ tokens, depth }) {
    const text = this.parser.parseInline(tokens);
    let num = '';
    if (depth === 2) {
      h2.n += 1;
      h3.n = 0;
      h4.n = 0;
      num = `${h2.n}.\u200b `;
    } else if (depth === 3) {
      h3.n += 1;
      h4.n = 0;
      num = `${h2.n}.${h3.n}.\u200b `;
    } else if (depth === 4) {
      h4.n += 1;
      num = `${h2.n}.${h3.n}.${h4.n}.\u200b `;
    }
    const styles = {
      2: S({
        display: 'block',
        fontSize: '22px',
        fontWeight: '700',
        color: C.text,
        lineHeight: '1.35',
        margin: '32px 0 14px',
        padding: '0',
        letterSpacing: '0.01em',
        textAlign: 'left',
        textIndent: '0',
      }),
      3: S({
        display: 'block',
        fontSize: '18px',
        fontWeight: '700',
        color: C.text,
        lineHeight: '1.4',
        margin: '26px 0 12px',
        padding: '0',
        textAlign: 'left',
        textIndent: '0',
      }),
      4: S({
        display: 'block',
        fontSize: '16px',
        fontWeight: '700',
        color: C.text,
        lineHeight: '1.45',
        margin: '20px 0 10px',
        padding: '0',
        textAlign: 'left',
        textIndent: '0',
      }),
    };
    const style = styles[depth] || styles[4];
    return `<section style="${style}"><span style="color:${C.primary}">${num}</span>${text}</section>`;
  };

  renderer.text = function (token) {
    const raw = token.tokens
      ? this.parser.parseInline(token.tokens)
      : token.escaped
        ? token.text
        : escapeHtml(token.text);
    return String(raw).replace(/[ \t]*\n[ \t]*/g, ' ');
  };

  renderer.paragraph = function ({ tokens }) {
    const text = this.parser.parseInline(tokens);
    if (tokens.length === 1 && tokens[0].type === 'image') return text;
    return `<p style="${S({
      margin: '0 0 16px',
      padding: '0',
      fontSize: '16px',
      lineHeight: '1.85',
      color: C.text,
      letterSpacing: '0.02em',
      textAlign: 'left',
      textIndent: '0',
    })}">${text}</p>`;
  };

  renderer.codespan = function ({ text }) {
    if (ctx.inTable) {
      return `<code class="wx-code">${escapeHtml(text)}</code>`;
    }
    // WeChat treats <code> in a table cell as a block boundary and wraps the
    // following text in its own <section>, which shows up as a line break.
    return `<span style="${S({
      display: 'inline',
      fontFamily: MONO,
      fontSize: '90%',
      color: C.code,
      background: C.codeBg,
      padding: '0 3px',
      borderRadius: '3px',
      whiteSpace: 'normal',
    })}">${escapeHtml(text)}</span>`;
  };

  renderer.code = function ({ text, lang }) {
    const highlightedLines = highlightCodeLines(text, lang);
    const decision = classifyCodeBlock(text, lang);
    if (decision.asImage) {
      const index = ctx.codes.length;
      const cleanLang = String(lang || '').trim();
      const altPrefix =
        decision.reason === 'ascii-table' || decision.reason === 'aligned-output'
          ? '终端输出示例'
          : decision.reason === 'wide-formula'
            ? '计算公式'
            : cleanLang
              ? `代码示例（${cleanLang}）`
              : '代码示例';
      ctx.codes.push({
        lang: cleanLang,
        reason: decision.reason,
        preserveNoWrap: decision.preserveNoWrap,
        maxWidth: decision.maxWidth,
        highlightedLines,
        alt: altPrefix,
      });
      return `<!--WX_CODE:${index}-->`;
    }
    const lineStyle = S({
      margin: '0',
      padding: '0',
      display: 'block',
      textAlign: 'left',
      textIndent: '0',
      fontFamily: MONO,
      fontSize: '13px',
      lineHeight: '1.65',
      color: C.preFg,
      whiteSpace: 'pre-wrap',
      wordBreak: 'normal',
      overflowWrap: 'break-word',
    });
    const lines = highlightedLines
      .map((line) => {
        const frozen = freezeCodeSpaces(line);
        return `<section style="${lineStyle}">${frozen || '&#160;'}</section>`;
      })
      .join('');
    return `<section style="${S({
      margin: '12px 0 20px',
      padding: '12px 14px',
      background: C.preBg,
      color: C.preFg,
      fontFamily: MONO,
      fontSize: '13px',
      lineHeight: '1.65',
      borderRadius: '8px',
      textAlign: 'left',
      textIndent: '0',
      overflow: 'auto',
    })}">${lines}</section>`;
  };

  renderer.blockquote = function ({ tokens }) {
    const body = this.parser.parse(tokens);
    return `<section style="${S({
      margin: '12px 0 20px',
      padding: '10px 14px',
      borderLeft: `4px solid ${C.primary}`,
      background: '#f7f9fc',
      color: C.subtle,
    })}">${body}</section>\n`;
  };

  renderer.list = function (token) {
    const start = token.start || 1;
    const rowStyle = S({
      display: 'block',
      margin: '0 0 8px',
      padding: '0',
      textAlign: 'left',
      textIndent: '0',
      fontSize: '16px',
      lineHeight: '1.85',
      color: C.text,
    });
    const rows = token.items.map((item, index) => {
      const marker = token.ordered ? `${start + index}.\u200b` : '•';
      let inline = '';
      let blocks = '';
      for (const child of item.tokens || []) {
        if (child.type === 'list') {
          blocks += this.list(child);
        } else if (child.type === 'text' || child.type === 'paragraph') {
          const tokens = child.tokens || [
            { type: 'text', text: child.text || '', escaped: !!child.escaped },
          ];
          const piece = this.parser.parseInline(tokens).replace(/\n+/g, ' ').trim();
          if (piece) inline += (inline ? ' ' : '') + piece;
        } else {
          blocks += this.parser.parse([child]);
        }
      }
      if (item.task) inline = `${item.checked ? '☑' : '☐'} ${inline}`;
      const nested = blocks
        ? `<section style="${S({
            margin: '0 0 8px',
            padding: '0 0 0 1.2em',
            textAlign: 'left',
            textIndent: '0',
          })}">${blocks}</section>`
        : '';
      return `<section style="${rowStyle}"><span style="color:${C.primary};font-weight:600">${marker}&#160;</span>${inline}</section>${nested}`;
    }).join('');
    return `<section style="${S({
      margin: '0 0 16px',
      padding: '0',
      textAlign: 'left',
      textIndent: '0',
    })}">${rows}</section>`;
  };

  renderer.table = function (token) {
    // Render every table into a Retina PNG image instead of raw WeChat HTML
    // <table> so columns never get crushed on small mobile screens.
    const prevInTable = ctx.inTable;
    ctx.inTable = true;
    try {
      const renderRow = (cells, header) => {
        const html = cells
          .map((cell) => {
            cell._wxHeader = header;
            return this.tablecell(cell);
          })
          .join('');
        return `<tr>${html}</tr>`;
      };
      const headerHtml = renderRow(token.header, true);
      const bodyHtml = token.rows.map((row) => renderRow(row, false)).join('');
      const tableHtml = rewriteRawTableHtml(
        `<table><thead>${headerHtml}</thead><tbody>${bodyHtml}</tbody></table>`,
        ctx.mdDir,
      );
      const headerLabels = token.header.map((cell) => this.parser.parseInline(cell.tokens));
      return registerTable(ctx, tableHtml, tableAltFromHeaders(headerLabels));
    } finally {
      ctx.inTable = prevInTable;
    }
  };

  renderer.tablerow = function ({ text }) {
    return `<tr>${text}</tr>`;
  };

  renderer.tablecell = function (token) {
    const content = this.parser.parseInline(token.tokens);
    const tag = token._wxHeader || token.header ? 'th' : 'td';
    const align = token.align ? ` style="text-align:${token.align}"` : '';
    return `<${tag}${align}>${content}</${tag}>`;
  };

  renderer.strong = function ({ tokens }) {
    if (ctx.inTable) {
      return `<strong>${this.parser.parseInline(tokens)}</strong>`;
    }
    return `<strong style="font-weight:700;color:${C.text}">${this.parser.parseInline(tokens)}</strong>`;
  };

  renderer.em = function ({ tokens }) {
    return `<em>${this.parser.parseInline(tokens)}</em>`;
  };

  renderer.link = function ({ href, title, tokens }) {
    const text = this.parser.parseInline(tokens);
    const absolute = wechatHref(href);
    // In-page anchors, mailto, and other non-http hrefs are not links WeChat
    // will keep. Submitting them returns 64562. Site-root paths become the
    // public johng.cn URL; anything else that is not http(s) stays as text.
    if (!absolute) return text;
    if (ctx.inTable) {
      return `<span class="wx-link">${text}</span>`;
    }
    const t = title ? ` title="${escapeHtml(title)}"` : '';
    return `<a href="${escapeHtml(absolute)}"${t} style="color:${C.primary};text-decoration:none;border-bottom:1px solid rgba(47,128,237,0.35)">${text}</a>`;
  };

  renderer.image = function ({ href, title, text }) {
    if (ctx.inTable) {
      const cleaned = cleanHref(href);
      let imgSrc = cleaned;
      if (!/^(?:https?:|data:|file:)/i.test(cleaned)) {
        const abs = resolveAsset(ctx.mdDir, cleaned);
        if (existsSync(abs)) imgSrc = pathToFileURL(abs).href;
      }
      return `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(text || '')}"/>`;
    }
    const src = ctx.images.get(href) || href;
    const mermaid = href.startsWith('__MERMAID_');
    let description = '示意图';
    let titleText = '';
    if (!mermaid) {
      ctx.contentImageCount += 1;
      const resolved = resolveImageCaption({
        href,
        rawAlt: text,
        rawTitle: title,
        index: ctx.contentImageCount,
        overrides: ctx.captionOverrides,
        basenameCounts: ctx.basenameCounts,
      });
      description = resolved.caption;
      titleText = resolved.caption;
      ctx.captionLogs.push({ index: ctx.contentImageCount, ...resolved });
      if (!resolved.validation.ok) {
        ctx.captionIssues.push({ index: ctx.contentImageCount, ...resolved });
      }
    }
    const alt = escapeHtml(description);
    const cap =
      !mermaid && description
        ? `<p style="${S({
            margin: '6px 0 0',
            fontSize: '13px',
            lineHeight: '1.5',
            color: C.subtle,
            textAlign: 'center',
          })}">${escapeHtml(description)}</p>`
        : '';
    return `<section style="margin:16px 0 20px;text-align:center"><img src="${escapeHtml(src)}" alt="${alt}" title="${escapeHtml(titleText)}" style="display:block;width:100%;max-width:100%;height:auto;border-radius:6px;margin:0 auto"/>${cap}</section>`;
  };

  renderer.hr = function () {
    return `<p style="margin:24px 0;border:0;border-top:1px solid ${C.border};height:0;line-height:0"> </p>\n`;
  };

  renderer.html = function ({ text }) {
    const trimmed = String(text).trim();
    if (/^<!--\s*truncate\s*-->$/.test(trimmed)) return '';
    const iframe = trimmed.match(/^<iframe\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/iframe>$/i);
    if (iframe) {
      const bv = iframe[1].match(/[?&]bvid=([A-Za-z0-9]+)/i);
      if (bv) {
        const href = `https://www.bilibili.com/video/${bv[1]}`;
        return `<p style="${S({
          margin: '0 0 16px',
          padding: '0',
          fontSize: '16px',
          lineHeight: '1.85',
          color: C.text,
          textAlign: 'left',
          textIndent: '0',
        })}">视频：<a href="${escapeHtml(href)}" style="color:${C.primary};text-decoration:none;border-bottom:1px solid rgba(47,128,237,0.35)">${escapeHtml(href)}</a></p>`;
      }
    }
    if (!ctx.inTable && /<table\b/i.test(text)) {
      return String(text).replace(/<table\b[\s\S]*?<\/table>/gi, (rawTable) =>
        registerTable(ctx, rewriteRawTableHtml(rawTable, ctx.mdDir), tableAltFromHtml(rawTable)),
      );
    }
    return text;
  };

  return renderer;
}

function wrapAdmonitions(html) {
  const open = /<!--ADMONITION:(\w+):([A-Za-z0-9+/=]+)-->/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = open.exec(html))) {
    out += html.slice(last, m.index);
    const kind = m[1];
    const title = Buffer.from(m[2], 'base64').toString('utf8');
    const end = html.indexOf('<!--/ADMONITION-->', m.index);
    const inner = html.slice(m.index + m[0].length, end);
    const isWarn = kind === 'warning';
    const color = isWarn ? C.warn : C.primary;
    const bg = isWarn ? C.warnBg : C.infoBg;
    const titleHtml = escapeHtml(title).replace(
      /`([^`]+)`/g,
      `<span style="display:inline;font-family:${MONO};font-size:90%;color:${C.code};background:${C.codeBg};padding:0 3px;border-radius:3px">$1</span>`,
    );
    out += `<section style="${S({
      margin: '16px 0 20px',
      padding: '12px 14px',
      background: bg,
      borderLeft: `4px solid ${color}`,
      borderRadius: '4px',
    })}"><p style="${S({
      margin: '0 0 8px',
      fontSize: '15px',
      fontWeight: '700',
      color: C.text,
    })}">${titleHtml}</p>${inner}</section>`;
    last = end + '<!--/ADMONITION-->'.length;
    open.lastIndex = last;
  }
  out += html.slice(last);
  return out;
}

// WeChat already adds generous spacing below the title/author/star header.
// Zero out the first top-level block's top margin so opening headings, figures,
// or callouts do not stack extra whitespace at the top of the article.
function trimLeadingTopMargin(html) {
  return String(html).replace(
    /^(\s*<[a-z][a-z0-9-]*\b[^>]*\bstyle=")([^"]*)(")/i,
    (all, pre, style, post) => {
      const updated = style
        .replace(/(^|;\s*)margin-top\s*:\s*[^;]+/gi, '$1margin-top:0')
        .replace(/(^|;\s*)margin\s*:\s*([^;]+)/gi, (_, sep, val) => {
          const parts = val.trim().split(/\s+/);
          if (parts.length === 1) return `${sep}margin:0 ${parts[0]} ${parts[0]}`;
          if (parts.length === 2) return `${sep}margin:0 ${parts[1]} ${parts[0]}`;
          if (parts.length === 3) return `${sep}margin:0 ${parts[1]} ${parts[2]}`;
          if (parts.length === 4) return `${sep}margin:0 ${parts[1]} ${parts[2]} ${parts[3]}`;
          return `${sep}margin:${val}`;
        });
      return `${pre}${updated}${post}`;
    },
  );
}

function articleChrome({ url, body }) {
  const trimmedBody = trimLeadingTopMargin(body);
  const source = url
    ? `<p style="${S({
        margin: '28px 0 0',
        padding: '12px 0 0',
        borderTop: `1px solid ${C.border}`,
        fontSize: '13px',
        color: C.subtle,
        lineHeight: '1.6',
        textAlign: 'left',
        textIndent: '0',
      })}">原文：<a href="${escapeHtml(url)}" style="color:${C.primary};text-decoration:none">${escapeHtml(url)}</a></p>`
    : '';
  return compactForWechat(`<section style="${S({
    maxWidth: '677px',
    margin: '0 auto',
    color: C.text,
    fontSize: '16px',
    lineHeight: '1.85',
    fontFamily: FONT,
    wordWrap: 'break-word',
    overflowWrap: 'break-word',
    textAlign: 'left',
    textIndent: '0',
  })}">${trimmedBody}${source}</section>`);
}

function previewPage({ title, author, date, bodyHtml }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>公众号预览 · ${escapeHtml(title)}</title>
  <style>
    html, body { margin: 0; padding: 0; background: #ededed; }
    body { font-family: ${FONT}; }
    .page { max-width: 480px; margin: 0 auto; padding: 24px 0 48px; }
    .phone { background: #fff; min-height: 100vh; box-shadow: 0 8px 32px rgba(0,0,0,.08); }
    .wx-bar { padding: 10px 16px; font-size: 13px; color: #888; border-bottom: 1px solid #f0f0f0; display: flex; justify-content: space-between; }
    .wx-title { padding: 20px 16px 8px; font-size: 22px; font-weight: 700; color: #1a1a1a; line-height: 1.4; }
    .wx-meta { padding: 0 16px 16px; font-size: 14px; color: #576b95; }
    .wx-meta span { color: #888; margin-left: 8px; }
    .wx-body { padding: 0 16px 32px; }
    .badge { display: inline-block; margin: 0 16px 12px; padding: 2px 8px; font-size: 12px; color: #b8822e; background: #fff7e6; border-radius: 4px; }
    .hint { max-width: 480px; margin: 0 auto 12px; padding: 0 8px; font-size: 13px; color: #666; }
  </style>
</head>
<body>
  <div class="page">
    <p class="hint">本地预览 · 未发布到公众号。打开本文件即可查看排版；正文 HTML 在同目录 <code>wechat-body.html</code>。</p>
    <div class="phone">
      <div class="wx-bar"><span>John's Blog</span><span>预览草稿</span></div>
      <div class="badge">未发布</div>
      <h1 class="wx-title">${escapeHtml(title)}</h1>
      <div class="wx-meta">${escapeHtml(author)}<span>${escapeHtml(date)}</span></div>
      <div class="wx-body">${bodyHtml}</div>
    </div>
  </div>
</body>
</html>`;
}

function clipDigest(text) {
  const raw = String(text || '').trim();
  if (raw.length <= 120) return raw;
  const cut = raw.slice(0, 120);
  const punct = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
  if (punct >= 40) return cut.slice(0, punct + 1);
  return cut;
}

async function main() {
  const args = process.argv.slice(2);
  let noCover = false;
  let captionsArg = '';
  let mdArg = '';
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--no-cover') {
      noCover = true;
    } else if (a === '--captions') {
      if (i + 1 >= args.length) {
        console.error('missing value for --captions');
        process.exit(2);
      }
      captionsArg = path.resolve(args[++i]);
    } else if (a.startsWith('--captions=')) {
      captionsArg = path.resolve(a.slice('--captions='.length));
    } else if (!a.startsWith('--') && !mdArg) {
      mdArg = a;
    } else {
      console.error(`unknown argument: ${a}`);
      process.exit(2);
    }
  }
  if (!mdArg) {
    console.error(
      'usage: node .agents/skills/wechat-draft/scripts/generate.mjs [--no-cover] [--captions <json>] <markdown-path>',
    );
    process.exit(2);
  }
  if (captionsArg && !existsSync(captionsArg)) {
    throw new Error(`captions file not found: ${captionsArg}`);
  }
  const mdPath = path.resolve(mdArg);
  const raw = await readFile(mdPath, 'utf8');
  const { meta, body: rawBody } = parseFrontmatter(raw);
  const title = meta.title || path.basename(mdPath, '.md');
  const slug = (meta.slug || 'article').replace(/[^a-z0-9-]/gi, '-');
  const slugPath = (meta.slug || '').replace(/^\//, '');
  const rel = path.relative(ROOT, mdPath);
  const isBlog = rel === 'blog' || rel.startsWith(`blog${path.sep}`);
  const publicPath =
    !slugPath ? '' : isBlog && !slugPath.startsWith('blog/') ? `blog/${slugPath}` : slugPath;
  const url = publicPath ? `https://johng.cn/${publicPath}` : '';
  const outDir = path.join(SKILL_ROOT, 'preview', slug);
  const imgDir = path.join(outDir, 'images');
  await mkdir(imgDir, { recursive: true });

  const localCaptionsFile = path.join(outDir, 'captions.json');
  const siblingZhihuCaptionsFile = path.join(
    ROOT,
    '.agents/skills/zhihu-sync/preview',
    slug,
    'captions.json',
  );
  const { map: captionOverrides, loadedFrom: captionsLoadedFrom } = loadCaptionOverrides([
    captionsArg,
    localCaptionsFile,
    siblingZhihuCaptionsFile,
  ]);
  if (captionsLoadedFrom.length > 0) {
    console.log(
      'captions',
      captionsLoadedFrom.map((p) => path.relative(ROOT, p)).join(', '),
    );
  }

  const mdDir = path.dirname(mdPath);
  let body = stripMdxTableWrappers(normalizeMdxNowrapSpans(stripReferenceSections(rawBody)));
  const { body: withPlaceholders, blocks } = extractMermaid(body);
  body = extractAdmonitions(withPlaceholders);

  const images = new Map();
  const imgRe = /!\[[^\]]*]\(([^)]+)\)/g;
  let im;
  const localImgs = [];
  while ((im = imgRe.exec(body))) {
    const href = im[1].replace(/^<|>$/g, '');
    if (href.startsWith('__MERMAID_')) continue;
    localImgs.push(href);
  }

  const usedOutNames = new Set();
  const flattenedImages = [];
  for (const href of [...new Set(localImgs)]) {
    const abs = resolveAsset(mdDir, href);
    if (!existsSync(abs)) {
      console.warn('missing image', href);
      continue;
    }
    const base = path.basename(href, path.extname(href)).replace(/\s+/g, '-');
    const { isGif, isAnimated } = await inspectAnimated(abs);
    const ext = isGif || isAnimated ? 'gif' : 'jpg';
    let outName = `${base}.${ext}`;
    if (usedOutNames.has(outName)) {
      const hash = createHash('sha1').update(href).digest('hex').slice(0, 6);
      outName = `${base}-${hash}.${ext}`;
    }
    usedOutNames.add(outName);
    if (isGif) {
      await copyFile(abs, path.join(imgDir, outName));
      console.log('image', href, '->', outName);
    } else if (isAnimated) {
      await sharp(abs, { animated: true, limitInputPixels: false })
        .gif({ effort: 10, dither: 0 })
        .toFile(path.join(imgDir, outName));
      console.log('image', href, '->', outName);
    } else {
      const { flattened } = await convertRaster(abs, path.join(imgDir, outName));
      if (flattened) flattenedImages.push({ file: outName, mode: flattened });
      console.log('image', href, '->', outName, flattened ? `[${flattened}]` : '');
    }
    images.set(href, `images/${outName}`);
  }

  for (let i = 0; i < blocks.length; i++) {
    const outName = `mermaid-${String(i + 1).padStart(2, '0')}.png`;
    const dest = path.join(imgDir, outName);
    process.stdout.write(`mermaid ${i + 1}/${blocks.length} ... `);
    try {
      console.log(await mermaidToPng(blocks[i], dest));
    } catch (err) {
      console.log('fail', err.message);
      const fallback = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="120"><rect width="100%" height="100%" fill="#f4f6f8"/><text x="24" y="68" fill="#172b4d" font-size="20">示意图 ${i + 1} 渲染失败，请查看原文</text></svg>`;
      await sharp(Buffer.from(fallback)).png().toFile(dest);
    }
    images.set(`__MERMAID_${i}__`, `images/${outName}`);
  }

  let coverFile = '';
  if (noCover) {
    await rm(path.join(imgDir, 'cover-235.jpg'), { force: true });
    await rm(path.join(imgDir, 'cover-11.jpg'), { force: true });
    console.log('cover skipped (--no-cover)');
  } else {
    const firstHref = firstFigureHref(body);
    if (!firstHref) {
      throw new Error('文章没有可用的首图，不能做公众号封面');
    }
    let coverSrc = '';
    if (firstHref.startsWith('__MERMAID_')) {
      const rel = images.get(firstHref);
      if (!rel) throw new Error(`首图未生成: ${firstHref}`);
      coverSrc = path.join(outDir, rel);
    } else {
      const abs = resolveAsset(mdDir, firstHref);
      const dedicated = abs && existsSync(path.dirname(abs))
        ? ['cover.webp', 'cover.jpg', 'cover.png']
            .map((name) => path.join(path.dirname(abs), name))
            .find((p) => existsSync(p))
        : '';
      if (dedicated) coverSrc = dedicated;
      else if (existsSync(abs)) coverSrc = abs;
      else if (images.get(firstHref)) coverSrc = path.join(outDir, images.get(firstHref));
      else throw new Error(`找不到文章首图: ${firstHref}`);
    }
    const coverPath = path.join(imgDir, 'cover-235.jpg');
    console.log('cover source', path.relative(ROOT, coverSrc));
    await composeCover(coverSrc, coverPath);
    coverFile = 'images/cover-235.jpg';
  }

  const basenameCounts = new Map();
  for (const href of new Set(localImgs)) {
    const base = path.basename(normalizeImageHrefKey(href));
    basenameCounts.set(base, (basenameCounts.get(base) || 0) + 1);
  }

  const ctx = {
    images,
    mdDir,
    tables: [],
    codes: [],
    inTable: false,
    contentImageCount: 0,
    captionOverrides,
    basenameCounts,
    captionLogs: [],
    captionIssues: [],
  };
  // GFM treats a leading run of ` or ~ as plain text. In `甲`~`乙` the second
  // opener is swallowed, later backticks pair with the wrong closer, and the
  // leftovers show up as ` in the article. Split that ~ off before codespan.
  const tildeBeforeCode = {
    name: 'tildeBeforeCode',
    level: 'inline',
    start(src) {
      const index = src.search(/~+(?=`)/);
      return index === -1 ? undefined : index;
    },
    tokenizer(src) {
      const match = /^~+(?=`)/.exec(src);
      if (!match) return;
      return { type: 'text', raw: match[0], text: match[0] };
    },
  };
  marked.use({
    gfm: true,
    breaks: false,
    extensions: [tildeBeforeCode],
    tokenizer: { emStrong: cjkFriendlyEmStrong },
    renderer: buildRenderer(ctx),
  });
  let html = marked.parse(body);
  html = wrapAdmonitions(html);

  // Catch any raw HTML <table> split across multiple HTML tokens.
  if (/<table\b/i.test(html)) {
    html = html.replace(/<table\b[\s\S]*?<\/table>/gi, (rawTable) =>
      registerTable(ctx, rewriteRawTableHtml(rawTable, mdDir), tableAltFromHtml(rawTable)),
    );
  }
  html = stripWechatNowrapMarkers(html);

  // Clean stale table PNGs when the article now has fewer tables.
  const expectedTableFiles = new Set(
    ctx.tables.map((_, i) => `table-${String(i + 1).padStart(2, '0')}.png`),
  );
  for (const name of await readdir(imgDir)) {
    if (/^table-\d+\.png$/.test(name) && !expectedTableFiles.has(name)) {
      await rm(path.join(imgDir, name), { force: true });
    }
  }
  const tableCacheFile = path.join(outDir, 'table-cache.json');
  if (ctx.tables.length > 0) {
    const jobs = ctx.tables.map((t, i) => ({
      html: t.html,
      outPath: path.join(imgDir, `table-${String(i + 1).padStart(2, '0')}.png`),
    }));
    const statuses = await renderTablesToPngs(jobs, { cacheFile: tableCacheFile });
    for (let i = 0; i < ctx.tables.length; i += 1) {
      const outName = `table-${String(i + 1).padStart(2, '0')}.png`;
      console.log(`table ${i + 1}/${ctx.tables.length} ... ${statuses[i]}`);
      const alt = escapeHtml(ctx.tables[i].alt);
      const fig = `<section style="margin:16px 0 20px;text-align:center"><img src="images/${outName}" alt="${alt}" title="" style="display:block;width:100%;max-width:100%;height:auto;margin:0 auto"/></section>`;
      html = html.replace(`<!--WX_TABLE:${i}-->`, fig);
    }
  } else if (existsSync(tableCacheFile)) {
    await rm(tableCacheFile, { force: true });
  }

  // Clean stale code-image PNGs when the article now has fewer wide code blocks.
  const expectedCodeFiles = new Set(
    ctx.codes.map((_, i) => `code-${String(i + 1).padStart(2, '0')}.png`),
  );
  for (const name of await readdir(imgDir)) {
    if (/^code-\d+\.png$/.test(name) && !expectedCodeFiles.has(name)) {
      await rm(path.join(imgDir, name), { force: true });
    }
  }
  const codeCacheFile = path.join(outDir, 'code-cache.json');
  if (ctx.codes.length > 0) {
    const codeJobs = ctx.codes.map((c, i) => ({
      lang: c.lang,
      reason: c.reason,
      preserveNoWrap: c.preserveNoWrap,
      highlightedLines: c.highlightedLines,
      outPath: path.join(imgDir, `code-${String(i + 1).padStart(2, '0')}.png`),
    }));
    const statuses = await renderCodeBlocksToPngs(codeJobs, { cacheFile: codeCacheFile });
    for (let i = 0; i < ctx.codes.length; i += 1) {
      const outName = `code-${String(i + 1).padStart(2, '0')}.png`;
      console.log(
        `code ${i + 1}/${ctx.codes.length} (${ctx.codes[i].reason}, maxW=${ctx.codes[i].maxWidth}) ... ${statuses[i]}`,
      );
      const alt = escapeHtml(ctx.codes[i].alt);
      const fig = `<section style="margin:12px 0 20px;text-align:center"><img src="images/${outName}" alt="${alt}" title="" style="display:block;width:100%;max-width:100%;height:auto;margin:0 auto"/></section>`;
      html = html.replace(`<!--WX_CODE:${i}-->`, fig);
    }
  } else if (existsSync(codeCacheFile)) {
    await rm(codeCacheFile, { force: true });
  }

  const bodyHtml = articleChrome({
    url,
    body: html,
  });

  const digest = clipDigest(meta.description || title);
  const prevMetaPath = path.join(outDir, 'meta.json');
  let prevDraft = undefined;
  if (existsSync(prevMetaPath)) {
    try {
      prevDraft = JSON.parse(await readFile(prevMetaPath, 'utf8')).draft;
    } catch {
      prevDraft = undefined;
    }
  }
  const metaJson = {
    title,
    author: 'John Guo',
    digest,
    url,
    cover: coverFile,
    published: false,
    sourceMarkdown: path.relative(ROOT, mdPath),
  };
  if (prevDraft) metaJson.draft = prevDraft;
  if (ctx.captionIssues.length > 0) {
    metaJson.captionIssues = ctx.captionIssues.map((item) => ({
      index: item.index,
      href: item.href,
      caption: item.caption,
      width: item.validation.width,
      chars: item.validation.chars,
      errors: item.validation.errors,
    }));
  }

  await writeFile(path.join(outDir, 'wechat-body.html'), bodyHtml, 'utf8');
  await writeFile(
    path.join(outDir, 'preview.html'),
    previewPage({
      title,
      author: 'John Guo',
      date: new Date().toISOString().slice(0, 10),
      bodyHtml,
    }),
    'utf8',
  );
  await writeFile(path.join(outDir, 'meta.json'), JSON.stringify(metaJson, null, 2), 'utf8');

  for (const entry of ctx.captionLogs) {
    if (entry.source === 'colon-head' || entry.source === 'dash-head' || entry.source === 'comma-head' || entry.source === 'override') {
      console.log(
        `caption #${entry.index} [${entry.source}] (${entry.validation.width}w): ${entry.caption || '(empty)'}`,
      );
    }
  }
  console.log('wrote', outDir);

  if (ctx.captionIssues.length > 0) {
    console.error('\n' + formatCaptionTodoReport(ctx.captionIssues, path.relative(ROOT, localCaptionsFile)));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
