#!/usr/bin/env node
/**
 * Generate a hand-drawn infographic via Gemini in an isolated Chrome instance
 * (default: headless mode via --headless=new so it never steals focus or pops up windows;
 * pass --headed to open a visible isolated window for interactive login or CAPTCHA),
 * ensuring the highest model and highest Thinking level (e.g. Carbon + High), Create image
 * tool, and target aspect ratio (default 16:9) are selected and verified before sending.
 *
 * Usage:
 *   node .agents/skills/article-infographic/scripts/generate.mjs \
 *     --style ppt \
 *     --outline-file /path/to/outline.txt \
 *     --output /path/to/assets/dir/image.webp
 *
 *   node .agents/skills/article-infographic/scripts/generate.mjs \
 *     --prompt-file /path/to/full-prompt.txt \
 *     --output /path/to/assets/dir/image.webp
 *
 * Options:
 *   --style <ppt|cartoon>   Prompt template style from SKILL.md (default: cartoon)
 *   --outline-file <path>   Content outline to fill into IMAGE_PROMPT_<STYLE> from SKILL.md
 *   --prompt-file <path>    Complete prompt text (bypasses SKILL.md template)
 *   --output <path>         Target .webp output path (required unless --dry-run)
 *   --aspect <ratio>        Aspect ratio (default: 16:9)
 *   --model <name>          Preferred model name or "auto" for highest (default: auto)
 *   --thinking <level>      Preferred thinking level or "highest" (default: highest)
 *   --port <num>            Preferred Chrome CDP port (default: 9333)
 *   --headless              Run isolated Chrome in headless mode (default)
 *   --headed                Run isolated Chrome with a visible window (for login/CAPTCHA/debug)
 *   --quality <1-100>       WebP quality (default: 90)
 *   --timeout <sec>         Generation timeout per attempt in seconds (default: 420)
 *   --max-retries <num>     Max on-page retry clicks on failure before closing tab (default: 10)
 *   --retry-interval <sec>  Seconds to wait before each on-page retry click (default: 5)
 *   --keep-tab              Do not close the created Gemini tab when finished
 *   --allow-generic-labels  Allow generic container labels like "区块一/栏目一/模块一" in outline
 *   --dry-run               Verify model/thinking/tool/aspect setup without sending
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SKILL_MD_PATH = path.resolve(__dirname, '..', 'SKILL.md');
const CHROME_PROFILE_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'johns-blog-gemini');
const CHROME_LAUNCH_LOCK_DIR = path.join(os.tmpdir(), 'johns-blog-gemini-chrome.lock');
const DOWNLOAD_LOCK_DIR = path.join(os.tmpdir(), 'johns-blog-gemini-download.lock');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const opts = {
    style: 'cartoon',
    outlineFile: null,
    promptFile: null,
    output: null,
    aspect: '16:9',
    model: 'auto',
    thinking: 'highest',
    port: 9333,
    headless: true,
    quality: 90,
    timeout: 420,
    maxRetries: 10,
    retryInterval: 5,
    keepTab: false,
    allowGenericLabels: false,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      return argv[++i];
    };
    switch (a) {
      case '--style': opts.style = String(next()).trim().toLowerCase(); break;
      case '--outline-file': opts.outlineFile = next(); break;
      case '--prompt-file': opts.promptFile = next(); break;
      case '--output': opts.output = next(); break;
      case '--aspect': opts.aspect = next(); break;
      case '--model': opts.model = next(); break;
      case '--thinking': opts.thinking = next(); break;
      case '--port': opts.port = Number(next()); break;
      case '--headless': opts.headless = true; break;
      case '--headed': opts.headless = false; break;
      case '--quality': opts.quality = Number(next()); break;
      case '--timeout': opts.timeout = Number(next()); break;
      case '--max-retries': opts.maxRetries = Number(next()); break;
      case '--retry-interval': opts.retryInterval = Number(next()); break;
      case '--keep-tab': opts.keepTab = true; break;
      case '--allow-generic-labels': opts.allowGenericLabels = true; break;
      case '--dry-run': opts.dryRun = true; break;
      case '-h':
      case '--help': opts.help = true; break;
      default:
        throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (!['ppt', 'cartoon'].includes(opts.style)) {
    throw new Error(`Invalid --style value: ${opts.style} (must be "ppt" or "cartoon")`);
  }
  if (!Number.isInteger(opts.maxRetries) || opts.maxRetries < 0) {
    throw new Error(`Invalid --max-retries value: ${opts.maxRetries} (must be a non-negative integer)`);
  }
  if (!Number.isFinite(opts.retryInterval) || opts.retryInterval < 0) {
    throw new Error(`Invalid --retry-interval value: ${opts.retryInterval} (must be a non-negative number)`);
  }
  return opts;
}

function loadPromptTemplateFromSkill(style = 'cartoon') {
  const normalized = String(style || 'cartoon').trim().toLowerCase();
  if (!['ppt', 'cartoon'].includes(normalized)) {
    throw new Error(`Unsupported style "${style}" (expected "ppt" or "cartoon")`);
  }
  const md = fs.readFileSync(SKILL_MD_PATH, 'utf8');
  const headingName = normalized === 'ppt' ? 'IMAGE_PROMPT_PPT' : 'IMAGE_PROMPT_CARTOON';
  let match = md.match(new RegExp(`##\\s+${headingName}\\b[\\s\\S]*?\`\`\`text\\n([\\s\\S]*?)\\n\`\`\``));
  if (!match && normalized === 'cartoon') {
    // Backward compatibility with legacy single IMAGE_PROMPT heading
    match = md.match(/##\s+IMAGE_PROMPT\b[\s\S]*?```text\n([\s\S]*?)\n```/);
  }
  if (!match) {
    throw new Error(`Could not extract ${headingName} block from ${SKILL_MD_PATH}`);
  }
  if (!match[1].includes('{{USER_INPUT}}')) {
    throw new Error(`${headingName} in ${SKILL_MD_PATH} is missing {{USER_INPUT}} placeholder`);
  }
  return match[1];
}

const HEADING_PREFIX_RE = /^\s*(?:(?:#{1,6}\s+)|(?:[-*•>]\s+)|(?:\d+[.、)\]]\s*)|(?:[（(]\d+[)）]\s*)|(?:[一二三四五六七八九十]+[、.．]\s*))*\s*(?:\*\*|__|【|\[|「|『|（|\()?\s*/;

const CN_ORDINAL_SOURCE = '(?:一(?!(?:体|致|键|般|定|样|起|同|律|并|步|次|个|种|套|整|直|旦|经|边|侧|端|站|览|网|些|切|味|贯|举|手))|[二三四五六七八九]|十(?!(?:分|足|倍|万|亿|余|几|多))[一二三四五六七八九]?)';

const GENERIC_LABEL_INLINE_PATTERNS = [
  // Chinese generic container + ordinal (e.g. 区块一 / 栏目二 / 模块1 / 板块A)
  new RegExp(
    `(?<!光)(?:区块|栏目|模块|板块|版块|区域|分栏|栏位|卡片|面板|方框|章节)\\s*(?:${CN_ORDINAL_SOURCE}|(?:#\\s*)?(?:0?[1-9]|1\\d|20)(?![\\d.%％a-zA-Z_万千百亿个台卡张条次秒分时天倍路轨槽口核])|[A-Za-z](?![A-Za-z0-9_]))`,
    'g',
  ),
  // Chinese "第X" + generic container (e.g. 第一区块 / 第二栏目 / 第一部分)
  /第\s*(?:[一二三四五六七八九十]+|(?:0?[1-9]|1\d|20))\s*(?:区块|栏目|模块|板块|版块|区域|分区|分栏|栏位|卡片|面板|方框|部分|章节)/g,
  // Chinese "部分一/部分二" or delimited "部分1：" (avoids prose like "部分 8 卡节点")
  new RegExp(
    `部分\\s*(?:${CN_ORDINAL_SOURCE}|(?:(?:#\\s*)?(?:0?[1-9]|1\\d|20)|[A-Za-z])(?=(?:\\*\\*|__|】|\\]|」|』|）|\\))?(?:\\s*[:：—–\\-、|｜/（(]|\\s*$)))`,
    'g',
  ),
  // Chinese directional/positional generic container (e.g. 左侧区块 / 右侧栏 / 顶部栏 / 左上角卡片)
  /(?:左侧|右侧|左边|右边|上方|下方|顶部|底部|左上角?|左下角?|右上角?|右下角?|中间|中部)\s*(?:区块|栏目|模块|板块|版块|区域|分区|卡片|面板|方框|栏)/g,
];

const GENERIC_LABEL_HEADING_PATTERNS = [
  // Concise Chinese directional columns & "分区一/分区1" at heading/label start
  new RegExp(
    `^(?:左栏|右栏|中栏|上栏|下栏|顶栏|底栏|分区\\s*(?:${CN_ORDINAL_SOURCE}|(?:0?[1-9]|1\\d|20)(?![\\d.%％a-zA-Z_])|[A-Za-z](?![A-Za-z0-9_])))(?:(?:\\*\\*|__|】|\\]|」|』|）|\\))|\\s*(?:[:：—–\\-、|｜/（(]|$)|\\s+(?!\\d)|(?=展示|介绍|说明|呈现|对比|列出|总结|放置|放|为|是))`,
  ),
  // English generic container/layout headings (e.g. Section 1 / Block 2 / Module A / Left Panel)
  /^(?:(?:Block|Section|Module|Column|Col|Panel|Part|Card|Box|Zone|Area)\s*(?:#\s*)?(?:(?:0?[1-9]|1\d|20)(?![\d.%a-zA-Z_])|[IVX]{1,4}\b|[A-Za-z](?![A-Za-z0-9_]))|(?:Left|Right|Top|Bottom|Center|Middle|Upper|Lower)\s+(?:Block|Section|Module|Column|Panel|Part|Card|Box|Zone|Area))(?:(?:\*\*|__|】|\]|」|』|）|\))|\s*(?:[:：—–\-|｜/（(]|$)|\s+)/i,
];

function findGenericLayoutLabels(text) {
  const findings = [];
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const seenInLine = new Set();
    for (const re of GENERIC_LABEL_INLINE_PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(trimmed)) !== null) {
        const hit = m[0].trim();
        const key = `${m.index}:${hit}`;
        if (!seenInLine.has(key)) {
          seenInLine.add(key);
          findings.push({ line: i + 1, match: hit, text: trimmed });
        }
      }
    }

    const stripped = trimmed.replace(HEADING_PREFIX_RE, '');
    for (const re of GENERIC_LABEL_HEADING_PATTERNS) {
      const m = stripped.match(re);
      if (m) {
        const hit = m[0].replace(/[\s:：—–\-、|｜/（(\*\*__】\]」』）)]+$/g, '').trim();
        if (hit && ![...seenInLine].some((k) => k.endsWith(`:${hit}`))) {
          seenInLine.add(`heading:${hit}`);
          findings.push({ line: i + 1, match: hit, text: trimmed });
        }
      }
    }
  }
  return findings;
}

function extractUserContentFromPrompt(promptText) {
  const marker = /based on the following content\s*:\s*/i;
  const match = String(promptText || '').match(marker);
  if (match && match.index !== undefined) {
    return promptText.slice(match.index + match[0].length);
  }
  return String(promptText || '')
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:Do\s+NOT|Never\b|RESTRICTIONS|禁止|严禁|不要|避免)/i.test(line))
    .join('\n');
}

function assertNoGenericLayoutLabels(text, { sourceLabel = 'outline' } = {}) {
  const findings = findGenericLayoutLabels(text);
  if (findings.length === 0) return;
  const preview = findings
    .slice(0, 8)
    .map((f) => `  - line ${f.line}: "${f.match}" in "${f.text.slice(0, 80)}"`)
    .join('\n');
  const extra = findings.length > 8 ? `\n  ... and ${findings.length - 8} more` : '';
  throw new Error(
    `OUTLINE_GENERIC_LABEL_DETECTED: Found generic layout/container placeholder label(s) in ${sourceLabel}:\n` +
    `${preview}${extra}\n` +
    `Replace vague labels (e.g. "区块一/栏目一/模块一/Section 1") with concrete, domain-specific titles directly ` +
    `(or pass --allow-generic-labels only if the term is genuinely required).`
  );
}

function resolvePromptText(opts) {
  if (opts.promptFile && opts.outlineFile) {
    throw new Error('Specify only one of --prompt-file or --outline-file');
  }
  if (opts.promptFile) {
    const prompt = fs.readFileSync(opts.promptFile, 'utf8').trim();
    if (!opts.allowGenericLabels) {
      assertNoGenericLayoutLabels(extractUserContentFromPrompt(prompt), { sourceLabel: opts.promptFile });
    }
    return prompt;
  }
  if (opts.outlineFile) {
    const outline = fs.readFileSync(opts.outlineFile, 'utf8').trim();
    if (!opts.allowGenericLabels) {
      assertNoGenericLayoutLabels(outline, { sourceLabel: opts.outlineFile });
    }
    const tpl = loadPromptTemplateFromSkill(opts.style);
    return tpl.replace('{{USER_INPUT}}', outline);
  }
  if (opts.dryRun) {
    return '';
  }
  throw new Error('Either --outline-file or --prompt-file is required (unless --dry-run)');
}

async function withDirLock(lockDir, fn, { staleMs = 90_000, timeoutMs = 90_000, label = 'lock' } = {}) {
  const start = Date.now();
  while (true) {
    try {
      fs.mkdirSync(lockDir);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        const stat = fs.statSync(lockDir);
        if (Date.now() - stat.mtimeMs > staleMs) {
          fs.rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        // ignore
      }
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for ${label}`);
      }
      await sleep(300);
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
}

function resolveChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean);
  const found = candidates.find((fp) => fs.existsSync(fp));
  if (!found) {
    throw new Error('Could not find Google Chrome or Chromium executable');
  }
  return found;
}

function detectChromeVersion(chromeBin) {
  try {
    const out = execFileSync(chromeBin, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
    const m = out.match(/(\d+)\.(\d+\.\d+\.\d+)/);
    if (m) {
      return { major: m[1], full: `${m[1]}.${m[2]}` };
    }
  } catch {
    // ignore
  }
  return { major: '158', full: '158.0.0.0' };
}

function buildCleanUserAgent(major) {
  const ver = String(major || '158').trim();
  return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ver}.0.0.0 Safari/537.36`;
}

function formatInteractiveError(code, { headless = true, url = '' } = {}) {
  const urlSuffix = url ? ` (${url})` : '';
  if (code === 'LOGIN_REQUIRED') {
    return headless
      ? `LOGIN_REQUIRED: Gemini requires sign-in, which cannot be completed in headless mode${urlSuffix}. Run once with --headed --dry-run to open the isolated Chrome window and log in, then re-run in headless mode.`
      : `LOGIN_REQUIRED: Please log in to Gemini in the isolated Chrome window${urlSuffix}, then re-run the command.`;
  }
  if (code === 'CAPTCHA_DETECTED') {
    return headless
      ? 'CAPTCHA_DETECTED: Verification challenge detected, which cannot be completed in headless mode. Run once with --headed --dry-run to complete verification in the isolated Chrome window, then re-run in headless mode.'
      : 'CAPTCHA_DETECTED: Please complete verification in the isolated Chrome window, then re-run the command.';
  }
  return `${code}${urlSuffix}`;
}

function findRunningGeminiChrome() {
  try {
    const out = execFileSync('ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    for (const rawLine of out.split('\n')) {
      const m = rawLine.trim().match(/^(\d+)\s+(.+)$/);
      if (!m) continue;
      const pid = Number(m[1]);
      const cmd = m[2];
      if (!cmd.includes(CHROME_PROFILE_DIR)) continue;
      if (cmd.includes('--type=') || cmd.includes('crashpad_handler') || cmd.includes('Google Chrome Helper')) continue;
      if (!/(?:Google Chrome|Chromium)/.test(cmd)) continue;
      const portMatch = cmd.match(/--remote-debugging-port=(\d+)/);
      const headless = /(?:^|\s)--headless(?:=\S+)?(?:\s|$)/.test(cmd);
      return {
        pid,
        port: portMatch ? Number(portMatch[1]) : null,
        headless,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

function findRunningGeminiChromePort() {
  return findRunningGeminiChrome()?.port ?? null;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function fetchCdpVersion(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function isCdpAlive(port) {
  return Boolean(await fetchCdpVersion(port));
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

async function findFreePort(startPort) {
  for (let p = startPort; p < startPort + 50; p++) {
    if (await isPortFree(p)) return p;
  }
  throw new Error(`No free port found near ${startPort}`);
}

async function sendBrowserCdpCommand(port, method, params = {}) {
  const version = await fetchCdpVersion(port);
  const wsUrl = version?.webSocketDebuggerUrl;
  if (!wsUrl) return false;
  const client = new CDPClient(wsUrl);
  try {
    await client.connect();
    await client.send(method, params);
    return true;
  } catch {
    return false;
  } finally {
    client.close();
  }
}

async function stopGeminiChrome(proc) {
  if (!proc) return;
  if (proc.port) {
    await sendBrowserCdpCommand(proc.port, 'Browser.close').catch(() => false);
  }
  for (let i = 0; i < 40; i++) {
    if (!isPidAlive(proc.pid) && !findRunningGeminiChrome()) {
      await sleep(300);
      return;
    }
    await sleep(200);
  }
  if (isPidAlive(proc.pid)) {
    try {
      process.kill(proc.pid, 'SIGTERM');
    } catch {
      // ignore
    }
    for (let i = 0; i < 25; i++) {
      if (!isPidAlive(proc.pid) && !findRunningGeminiChrome()) {
        await sleep(300);
        return;
      }
      await sleep(200);
    }
  }
  if (isPidAlive(proc.pid)) {
    throw new Error(`Failed to stop existing isolated Chrome process (pid=${proc.pid})`);
  }
}

async function ensureGeminiChrome(preferredPort, { headless = true } = {}) {
  return await withDirLock(CHROME_LAUNCH_LOCK_DIR, async () => {
    const existing = findRunningGeminiChrome();
    if (existing) {
      const version = existing.port ? await fetchCdpVersion(existing.port) : null;
      if (existing.headless === headless && version) {
        console.log(`[chrome] Reusing isolated ${headless ? 'headless' : 'headed'} Gemini Chrome on port ${existing.port}`);
        return { port: existing.port, headless, version };
      }
      const fromMode = existing.headless ? 'headless' : 'headed';
      const toMode = headless ? 'headless' : 'headed';
      console.log(`[chrome] Stopping isolated ${fromMode} Chrome (pid=${existing.pid}) to start ${toMode} mode...`);
      await stopGeminiChrome(existing);
    }

    const port = (await isPortFree(preferredPort)) ? preferredPort : await findFreePort(preferredPort + 1);
    if (headless) {
      const chromeBin = resolveChromeBinary();
      const verInfo = detectChromeVersion(chromeBin);
      const cleanUa = buildCleanUserAgent(verInfo.major);
      console.log(`[chrome] Launching isolated headless Chrome on port ${port} (profile: ${CHROME_PROFILE_DIR})`);
      const child = spawn(chromeBin, [
        '--headless=new',
        `--user-data-dir=${CHROME_PROFILE_DIR}`,
        `--remote-debugging-port=${port}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1280,900',
        '--disable-blink-features=AutomationControlled',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        `--user-agent=${cleanUa}`,
        'about:blank',
      ], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } else {
      console.log(`[chrome] Launching isolated headed background Chrome on port ${port} (profile: ${CHROME_PROFILE_DIR})`);
      const res = spawnSync('open', [
        '-g', '-n', '-a', 'Google Chrome', '--args',
        `--user-data-dir=${CHROME_PROFILE_DIR}`,
        `--remote-debugging-port=${port}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1280,900',
        'https://gemini.google.com/app',
      ], { encoding: 'utf8' });
      if (res.status !== 0) {
        throw new Error(`Failed to launch headed background Chrome: ${res.stderr || res.stdout}`);
      }
    }

    for (let i = 0; i < 40; i++) {
      await sleep(500);
      const version = await fetchCdpVersion(port);
      if (version) {
        console.log(`[chrome] Isolated ${headless ? 'headless' : 'headed'} Chrome CDP ready on port ${port}`);
        return { port, headless, version };
      }
    }
    throw new Error(`Timed out waiting for Chrome CDP on port ${port}`);
  }, { staleMs: 60_000, timeoutMs: 60_000, label: 'Chrome launch lock' });
}

async function ensureBackgroundChrome(preferredPort, opts = {}) {
  const { port } = await ensureGeminiChrome(preferredPort, opts);
  return port;
}

async function applyHeadlessStealth(cdp, versionResp) {
  const rawUa = versionResp?.['User-Agent'] || '';
  const browserStr = versionResp?.Browser || '';
  const fullMatch = browserStr.match(/Chrome\/([\d.]+)/) || rawUa.match(/Chrome\/([\d.]+)/);
  const fullVersion = fullMatch ? fullMatch[1] : '158.0.0.0';
  const major = fullVersion.split('.')[0] || '158';
  const cleanUa = rawUa
    ? rawUa.replace(/HeadlessChrome\//g, 'Chrome/')
    : buildCleanUserAgent(major);

  await cdp.send('Emulation.setUserAgentOverride', {
    userAgent: cleanUa,
    acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8',
    platform: 'MacIntel',
    userAgentMetadata: {
      brands: [
        { brand: 'Google Chrome', version: major },
        { brand: 'Chromium', version: major },
        { brand: 'Not?A_Brand', version: '99' },
      ],
      fullVersionList: [
        { brand: 'Google Chrome', version: fullVersion },
        { brand: 'Chromium', version: fullVersion },
        { brand: 'Not?A_Brand', version: '99.0.0.0' },
      ],
      fullVersion,
      platform: 'macOS',
      platformVersion: '15.0.0',
      architecture: process.arch === 'arm64' ? 'arm' : 'x86',
      model: '',
      mobile: false,
      bitness: '64',
    },
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (err) => reject(new Error(`CDP WebSocket error: ${err.message || err}`)));
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
          else res(msg.result || {});
        }
      });
      ws.addEventListener('close', () => {
        for (const { reject: rej } of this.pending.values()) {
          rej(new Error('CDP WebSocket closed'));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`JS exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result ? res.result.value : undefined;
  }

  async clickXY(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Number(x), y: Number(y) });
    await sleep(100);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x: Number(x), y: Number(y), button: 'left', clickCount: 1,
    });
    await sleep(60);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: Number(x), y: Number(y), button: 'left', clickCount: 1,
    });
  }

  async hoverXY(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Number(x), y: Number(y) });
  }

  async pressEscape(times = 1) {
    for (let i = 0; i < times; i++) {
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
      await sleep(180);
    }
  }

  close() {
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

async function openNewGeminiTab(port, url = 'about:blank') {
  let res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!res.ok) {
    res = await fetch(`http://127.0.0.1:${port}/json/new`, { method: 'PUT' });
  }
  if (!res.ok) throw new Error(`Failed to open new Chrome tab: HTTP ${res.status}`);
  return await res.json();
}

async function closeTab(port, tabId) {
  try {
    await fetch(`http://127.0.0.1:${port}/json/close/${tabId}`);
  } catch {
    // ignore
  }
}

async function waitForGeminiReady(cdp, { headless = true } = {}) {
  for (let i = 0; i < 60; i++) {
    await sleep(600);
    const state = await cdp.eval(`(() => {
      const url = location.href;
      const bodyText = (document.body?.innerText || '').slice(0, 1200);
      if (/accounts\\.google\\.com|ServiceLogin|signin|challenge/i.test(url)) {
        return { status: 'NEED_LOGIN', url };
      }
      if (/Verify you are human|I'm not a robot|unusual traffic|reCAPTCHA/i.test(bodyText)) {
        return { status: 'CAPTCHA', url };
      }
      const editor = document.querySelector('div[role="textbox"][contenteditable="true"], rich-textarea [contenteditable="true"], .ql-editor, textarea');
      const modeBtn = document.querySelector('[data-test-id="bard-mode-menu-button"], button[aria-label*="mode picker"]');
      const signInBtn = [...document.querySelectorAll('a, button')].find(el => /^Sign in$|^登录$/i.test((el.innerText || '').trim()));
      if (!editor && signInBtn) {
        return { status: 'NEED_LOGIN', url };
      }
      if (editor && modeBtn) {
        return { status: 'READY', url };
      }
      return { status: 'WAIT', url };
    })()`);
    if (state?.status === 'NEED_LOGIN') {
      throw new Error(formatInteractiveError('LOGIN_REQUIRED', { headless, url: state.url }));
    }
    if (state?.status === 'CAPTCHA') {
      throw new Error(formatInteractiveError('CAPTCHA_DETECTED', { headless, url: state.url }));
    }
    if (state?.status === 'READY') {
      await sleep(1000);
      return;
    }
  }
  throw new Error('Timed out waiting for Gemini prompt UI to load');
}

async function getModeButtonState(cdp) {
  return await cdp.eval(`(() => {
    const b = document.querySelector('[data-test-id="bard-mode-menu-button"], button[aria-label*="mode picker"]');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return {
      text: (b.innerText || '').trim().replace(/\\s+/g, ' '),
      aria: b.getAttribute('aria-label') || '',
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      w: r.width,
      h: r.height,
    };
  })()`);
}

async function openModeMenu(cdp) {
  const hasOpenMenu = await cdp.eval(`(() => {
    return [...document.querySelectorAll('gem-menu[data-visible="true"], [role="menu"]')].some(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
  })()`);
  if (hasOpenMenu) {
    await cdp.pressEscape(2);
    await sleep(150);
  }
  const opened = await cdp.eval(`(() => {
    const b = document.querySelector('[data-test-id="bard-mode-menu-button"], button[aria-label*="mode picker"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!opened) throw new Error('Mode picker button not found on Gemini page');

  // Wait for visible primary menu items (rendered inside bard-mode-switcher popover, NOT .cdk-overlay-container)
  for (let i = 0; i < 20; i++) {
    await sleep(150);
    const count = await cdp.eval(`(() => {
      return [...document.querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menu"] [role="menuitemradio"]')].filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }).length;
    })()`);
    if (count > 0) return;
  }
  throw new Error('Mode picker menu did not open');
}

/**
 * Select highest model (e.g., 4 Carbon) and highest Thinking level (e.g., High).
 * Key facts verified on live Gemini DOM:
 * 1. The mode picker menu renders inside bard-mode-switcher (.cdk-overlay-popover),
 *    NOT inside .cdk-overlay-container.
 * 2. Thinking level (Low / Medium / High) lives inside a collapsed nested submenu
 *    (gem-menu[data-visible="false"]) whose items have 0x0 bounding boxes until the
 *    "Thinking level" menu item (aria-haspopup="true") is hovered/clicked.
 * 3. Switching models resets Thinking level back to Low, so Thinking level MUST be
 *    selected AFTER selecting the model, and verified against the picker button's
 *    aria-label / innerText before proceeding.
 */
async function ensureHighestModelAndThinking(cdp, { preferredModel = 'auto', preferredThinking = 'highest' } = {}) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    await openModeMenu(cdp);

    // 1. Inspect visible level-1 model options
    const level1 = await cdp.eval(`(() => {
      const visibleRadios = [...document.querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menu"] [role="menuitemradio"]')]
        .filter(el => {
          const r = el.getBoundingClientRect();
          const menu = el.closest('gem-menu');
          return r.width > 0 && r.height > 0 && (!menu || menu.getAttribute('data-visible') !== 'false');
        })
        .map((el, idx) => {
          const r = el.getBoundingClientRect();
          return {
            idx,
            testId: el.getAttribute('data-test-id') || '',
            checked: el.getAttribute('aria-checked') === 'true',
            text: (el.innerText || '').trim().replace(/\\n+/g, ' | '),
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
          };
        });
      return visibleRadios;
    })()`);

    if (!level1 || level1.length === 0) {
      throw new Error('No visible model options found in mode picker');
    }

    let targetModel = null;
    if (preferredModel && preferredModel.toLowerCase() !== 'auto') {
      const re = new RegExp(preferredModel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      targetModel = level1.find((it) => re.test(it.text));
      if (!targetModel) {
        throw new Error(`Requested model "${preferredModel}" not found. Available: ${level1.map((x) => x.text).join(', ')}`);
      }
    } else {
      const priority = [/\bCarbon\b/i, /\bUltra\b/i, /\bPro\b/i, /\bDeep\s*Think\b/i, /\bNeon\b/i];
      for (const re of priority) {
        targetModel = level1.find((it) => re.test(it.text));
        if (targetModel) break;
      }
      if (!targetModel) {
        const nonAuto = level1.filter((it) => !/^Auto\b/i.test(it.text));
        targetModel = nonAuto[nonAuto.length - 1] || level1[level1.length - 1];
      }
    }

    const modelShortToken = (
      targetModel.text.match(/\b(Carbon|Neon|Hydrogen|Ultra|Pro|Flash)\b/i)?.[1] ||
      targetModel.text.split('|').pop().trim()
    );

    if (!targetModel.checked) {
      await cdp.clickXY(targetModel.x, targetModel.y);
      await sleep(700);
      // Re-open mode picker because selecting a model closes the popover
      const stillOpen = await cdp.eval(`(() => {
        const el = [...document.querySelectorAll('gem-menu-item[role="menuitem"]')].find(e => /Thinking level|思考级别|推理级别|推理等级/i.test(e.innerText || ''));
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })()`);
      if (!stillOpen) {
        await openModeMenu(cdp);
      }
    }

    // 2. Locate and expand the nested "Thinking level" submenu
    const tlItem = await cdp.eval(`(() => {
      const candidates = [...document.querySelectorAll('gem-menu-item[role="menuitem"], [role="menu"] [role="menuitem"]')];
      const el = candidates.find(e => {
        const r = e.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        return /Thinking level|思考级别|思考等级|推理级别|推理等级/i.test((e.innerText || '').trim()) ||
               (e.getAttribute('aria-haspopup') === 'true' && /thinking|思考|推理/i.test((e.innerText || '') + ' ' + (e.getAttribute('aria-label') || '')));
      });
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        text: (el.innerText || '').trim(),
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        parentMenuId: el.closest('gem-menu')?.id || '',
      };
    })()`);

    let expectedThinkingToken = null;
    if (tlItem) {
      await cdp.hoverXY(tlItem.x, tlItem.y);
      await sleep(250);
      await cdp.clickXY(tlItem.x, tlItem.y);

      // Poll for submenu options to become visible with non-zero bounding boxes
      let subOptions = [];
      for (let i = 0; i < 20; i++) {
        await sleep(150);
        subOptions = await cdp.eval(`(() => {
          const parentId = ${JSON.stringify(tlItem.parentMenuId)};
          const radios = [...document.querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menu"] [role="menuitemradio"]')];
          return radios.filter(el => {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return false;
            const menu = el.closest('gem-menu');
            if (menu && menu.getAttribute('data-visible') === 'false') return false;
            if (parentId && menu && menu.id === parentId) return false;
            return true;
          }).map(el => {
            const r = el.getBoundingClientRect();
            const raw = (el.innerText || '').trim();
            return {
              text: raw.replace(/\\n+/g, ' | '),
              firstLine: raw.split(/\\n/)[0].trim(),
              checked: el.getAttribute('aria-checked') === 'true',
              x: r.left + r.width / 2,
              y: r.top + r.height / 2,
            };
          });
        })()`);
        if (subOptions && subOptions.length > 0) break;
      }

      if (!subOptions || subOptions.length === 0) {
        console.warn(`[mode] Attempt ${attempt}: Thinking level submenu did not expand, retrying...`);
        continue;
      }

      let targetThinking = null;
      if (preferredThinking && preferredThinking.toLowerCase() !== 'highest') {
        const re = new RegExp(preferredThinking.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        targetThinking = subOptions.find((it) => re.test(it.text));
        if (!targetThinking) {
          throw new Error(`Requested thinking level "${preferredThinking}" not found. Available: ${subOptions.map((x) => x.text).join(', ')}`);
        }
      } else {
        const priority = [/\bXHigh\b|Extra\s+high|极高/i, /\bHigh\b|Extra\s+thorough|高|深度/i];
        for (const re of priority) {
          targetThinking = subOptions.find((it) => re.test(it.text));
          if (targetThinking) break;
        }
        if (!targetThinking) {
          targetThinking = subOptions[subOptions.length - 1];
        }
      }

      expectedThinkingToken = targetThinking.firstLine || 'High';

      if (!targetThinking.checked) {
        await cdp.clickXY(targetThinking.x, targetThinking.y);
        await sleep(700);
      } else {
        await cdp.pressEscape(2);
        await sleep(250);
      }
    } else {
      // No Thinking level submenu exposed by UI
      await cdp.pressEscape(1);
      await sleep(250);
    }

    // 3. Hard verification of mode button state
    const btn = await getModeButtonState(cdp);
    const combined = `${btn?.text || ''} ${btn?.aria || ''}`;
    const modelOk = new RegExp(modelShortToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(combined);
    let thinkingOk = true;
    if (expectedThinkingToken) {
      if (/^Low$/i.test(expectedThinkingToken)) {
        // Gemini omits "Low" on the picker button when Low (default) is active
        thinkingOk = !/\b(Medium|High|XHigh)\b/i.test(combined);
      } else {
        thinkingOk = new RegExp(expectedThinkingToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(combined);
      }
    }

    if (modelOk && thinkingOk) {
      console.log(`[mode] Verified: text="${btn.text}" aria="${btn.aria}"`);
      return {
        text: btn.text,
        aria: btn.aria,
        model: modelShortToken,
        thinking: expectedThinkingToken || 'N/A',
        hasThinkingSubmenu: Boolean(tlItem),
      };
    }

    console.warn(`[mode] Attempt ${attempt} verification mismatch: got text="${btn?.text}" aria="${btn?.aria}", expected model="${modelShortToken}" thinking="${expectedThinkingToken}"`);
    await sleep(500);
  }

  const finalBtn = await getModeButtonState(cdp);
  throw new Error(`MODE_VERIFICATION_FAILED: Failed to lock highest model & thinking level. Current button: ${JSON.stringify(finalBtn)}`);
}

async function ensureCreateImageAndAspect(cdp, aspect = '16:9') {
  // 1. Check if Images tool chip is already active
  const hasImagesChip = async () => await cdp.eval(`(() => {
    const scope = document.querySelector('input-area-v2') || document;
    return !![...scope.querySelectorAll('button')].find(b => {
      if (b.closest('bard-sidenav, side-navigation, mat-sidenav')) return false;
      const r = b.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const aria = b.getAttribute('aria-label') || '';
      return /Deselect Images|取消选择图片/i.test(aria);
    });
  })()`);

  if (!(await hasImagesChip())) {
    const uploadOpened = await cdp.eval(`(() => {
      const scope = document.querySelector('input-area-v2') || document;
      const candidates = [...scope.querySelectorAll('button[aria-label*="Upload"], button[aria-label*="工具"], button[aria-label*="上传"], button[aria-label*="添加文件"]')].filter(b => {
        if (b.closest('bard-sidenav, side-navigation, mat-sidenav')) return false;
        if (b.getAttribute('role') === 'menuitem') return false;
        const aria = b.getAttribute('aria-label') || '';
        if (/More options|更多选项/i.test(aria)) return false;
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const b = candidates.find(el => /Upload\s*&\s*tools|上传和工具|添加文件和工具/i.test(el.getAttribute('aria-label') || '')) || candidates[0];
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!uploadOpened) throw new Error('Upload & tools button not found');
    await sleep(700);

    const findVisibleItem = async (regexSource) => await cdp.eval(`(() => {
      const re = new RegExp(${JSON.stringify(regexSource)}, 'i');
      const isVisible = (e) => {
        if (e.closest('.suggestion-container, bard-sidenav, side-navigation, mat-sidenav')) return false;
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight && re.test((e.innerText || '').trim());
      };
      const menuItems = [...document.querySelectorAll('.cdk-overlay-container gem-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemcheckbox"], gem-menu gem-menu-item, gem-menu [role="menuitem"], gem-menu [role="menuitemcheckbox"], [role="menu"] [role="menuitem"], [role="menu"] [role="menuitemcheckbox"]')];
      const fallbackItems = [...document.querySelectorAll('gem-menu-item, [role="menuitem"], [role="menuitemcheckbox"], button')];
      const el = menuItems.find(isVisible) || fallbackItems.find(isVisible);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (el.innerText || '').trim() };
    })()`);

    let ci = await findVisibleItem('Create image|制作图片');
    if (!ci) {
      const more = await findVisibleItem('More tools|更多工具');
      if (more) {
        await cdp.clickXY(more.x, more.y);
        await sleep(700);
        ci = await findVisibleItem('Create image|制作图片');
      }
    }
    if (!ci) throw new Error('Create image tool item not found in Upload & tools menu');
    await cdp.clickXY(ci.x, ci.y);
    await sleep(900);

    if (!(await hasImagesChip())) {
      throw new Error('Create image tool was clicked, but Images chip did not activate');
    }
  }
  console.log('[tool] Verified: Images tool active');

  // 2. Select target aspect ratio (e.g., 16:9) when Gemini renders the toolbar aspect picker
  const checkAspectActive = async () => await cdp.eval(`(() => {
    const target = ${JSON.stringify(aspect)};
    const scope = document.querySelector('input-area-v2') || document;
    return !![...scope.querySelectorAll('button')].find(b => {
      if (b.closest('bard-sidenav, side-navigation, mat-sidenav')) return false;
      const r = b.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const text = (b.innerText || '').trim();
      const aria = b.getAttribute('aria-label') || '';
      return text.includes(target) || aria.includes(target);
    });
  })()`);

  let aspectControlPresent = true;
  if (!(await checkAspectActive())) {
    let arBtn = null;
    for (let i = 0; i < 6; i++) {
      if (await checkAspectActive()) {
        console.log(`[aspect] Verified: ${aspect}`);
        return { aspectControlPresent: true };
      }
      arBtn = await cdp.eval(`(() => {
        const scope = document.querySelector('input-area-v2') || document;
        const b = [...scope.querySelectorAll('button, [role="button"]')].find(x => {
          const r = x.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && /Aspect ratio|宽高比/i.test((x.innerText || '').trim() + ' ' + (x.getAttribute('aria-label') || ''));
        });
        if (!b) return null;
        const r = b.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (b.innerText || '').trim() };
      })()`);
      if (arBtn) break;
      await sleep(500);
    }
    if (!arBtn) {
      aspectControlPresent = false;
      console.log(`[aspect] Toolbar aspect button not rendered in current Gemini UI; enforcing ${aspect} via IMAGE_PROMPT`);
    } else {
      await cdp.clickXY(arBtn.x, arBtn.y);
      await sleep(700);

      const opt = await cdp.eval(`(() => {
        const target = ${JSON.stringify(aspect)};
        const items = [...document.querySelectorAll('input-companion-item, gem-menu-item, [role="menuitemradio"], [role="menuitem"], [role="option"], button')];
        const el = items.find(e => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && ((e.innerText || '').trim() === target || (e.innerText || '').includes(target));
        });
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (el.innerText || '').trim() };
      })()`);
      if (!opt) {
        throw new Error(`Aspect ratio option "${aspect}" not found`);
      }
      await cdp.clickXY(opt.x, opt.y);
      await sleep(700);

      if (!(await checkAspectActive())) {
        throw new Error(`Aspect ratio "${aspect}" was clicked, but toolbar did not reflect it`);
      }
      console.log(`[aspect] Verified: ${aspect}`);
    }
  } else {
    console.log(`[aspect] Verified: ${aspect}`);
  }
  return { aspectControlPresent };
}

async function insertPromptAndSend(cdp, promptText) {
  const focused = await cdp.eval(`(() => {
    const tb = document.querySelector('div[role="textbox"][contenteditable="true"], rich-textarea [contenteditable="true"], .ql-editor, textarea');
    if (!tb) return false;
    tb.focus();
    if ('value' in tb && tb.tagName === 'TEXTAREA') tb.value = '';
    else tb.textContent = '';
    return true;
  })()`);
  if (!focused) throw new Error('Could not focus Gemini prompt editor');
  await sleep(200);

  await cdp.send('Input.insertText', { text: promptText });
  await sleep(700);

  const insertedLen = await cdp.eval(`(() => {
    const tb = document.querySelector('div[role="textbox"][contenteditable="true"], rich-textarea [contenteditable="true"], .ql-editor, textarea');
    return ((tb?.innerText ?? tb?.value) || '').trim().length;
  })()`);
  console.log(`[prompt] Inserted ${insertedLen} / ${promptText.length} chars`);
  if (insertedLen < Math.min(80, Math.floor(promptText.length * 0.5))) {
    throw new Error(`Prompt insertion incomplete (${insertedLen} / ${promptText.length} chars)`);
  }

  const sendBtn = await cdp.eval(`(() => {
    const scope = document.querySelector('input-area-v2') || document;
    const candidates = [...scope.querySelectorAll('button.send-button, button[aria-label*="Send"], button[aria-label*="发送"]')].filter(b => {
      if (b.disabled || b.closest('bard-sidenav, side-navigation, mat-sidenav')) return false;
      const aria = b.getAttribute('aria-label') || '';
      if (/More options|更多选项/i.test(aria)) return false;
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const b = candidates[0];
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, aria: b.getAttribute('aria-label') || '' };
  })()`);
  if (!sendBtn) throw new Error('Send button not found or disabled');
  await cdp.clickXY(sendBtn.x, sendBtn.y);
  console.log(`[send] Submitted (${sendBtn.aria || 'click'})`);
}

class RetryableGenerationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RetryableGenerationError';
    this.code = code;
    this.retryable = true;
  }
}

const FIND_RETRY_BUTTON_HELPER = `
  function isElementVisibleEnabled(el) {
    if (!el) return false;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    if (el.closest('input-area-v2, bard-sidenav, side-navigation, mat-sidenav, user-query, header, nav')) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function describeRetryBtn(el, tier) {
    const r = el.getBoundingClientRect();
    const parent = el.parentElement;
    const icon = el.querySelector('mat-icon')?.getAttribute('fonticon') ||
      el.querySelector('mat-icon')?.getAttribute('data-mat-icon-name') ||
      el.querySelector('mat-icon')?.textContent?.trim() || '';
    return {
      tier,
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      w: Math.round(r.width),
      h: Math.round(r.height),
      text: (el.innerText || '').trim().replace(/\\s+/g, ' '),
      aria: el.getAttribute('aria-label') || parent?.getAttribute('arialabel') || '',
      tooltip: el.getAttribute('mattooltip') || parent?.getAttribute('gemtooltip') || '',
      testId: el.getAttribute('data-test-id') || parent?.getAttribute('data-test-id') || '',
      icon,
    };
  }

  function findBestRetryButton() {
    const mrNodes = [...document.querySelectorAll('model-response')];
    const lastMr = mrNodes[mrNodes.length - 1] || null;
    const excludeLabelRe = /Update location|Refresh page|Reload page|更新位置/i;

    const getLabel = (el) => {
      const p = el.parentElement;
      return [
        el.innerText || '',
        el.getAttribute('aria-label') || '',
        el.getAttribute('mattooltip') || '',
        el.getAttribute('gemtooltip') || '',
        p?.getAttribute('arialabel') || '',
        p?.getAttribute('gemtooltip') || '',
      ].join(' ').trim();
    };

    // Tier 1: Explicit inline Retry / Try again button inside latest response, error card, or snackbar
    const inlineScopes = [];
    if (lastMr) inlineScopes.push(lastMr);
    for (const el of document.querySelectorAll('error-card, .error-card, .error-container, mat-snack-bar-container, [role="alert"], generated-image')) {
      if (!inlineScopes.includes(el)) inlineScopes.push(el);
    }
    const tier1 = [];
    for (const scope of inlineScopes) {
      for (const el of scope.querySelectorAll('button, [role="button"]')) {
        if (!isElementVisibleEnabled(el)) continue;
        if (el.closest('regenerate-button, [data-test-id="regenerate-button"]')) continue;
        const label = getLabel(el);
        if (excludeLabelRe.test(label)) continue;
        if (/\\b(Try again|Retry)\\b|重试|再试一次|重新尝试/i.test(label)) {
          tier1.push(el);
        }
      }
    }
    if (tier1.length > 0) {
      return { el: tier1[tier1.length - 1], tier: 'inline-retry' };
    }

    // Tier 2: Gemini's <regenerate-button> / [data-test-id="regenerate-button"] (Redo) in latest response
    const regenScopes = lastMr ? [lastMr, document] : [document];
    for (const scope of regenScopes) {
      const regenCandidates = [...scope.querySelectorAll(
        '[data-test-id="regenerate-button"] button, button[data-test-id="regenerate-button"], regenerate-button button'
      )].filter(isElementVisibleEnabled);
      if (regenCandidates.length > 0) {
        return { el: regenCandidates[regenCandidates.length - 1], tier: 'regenerate-button' };
      }
    }

    // Tier 3: Action bar Redo / Regenerate / refresh-icon button inside latest response / message-actions
    const actionScopes = [];
    if (lastMr) actionScopes.push(lastMr);
    for (const el of document.querySelectorAll('message-actions, response-container')) {
      if (!actionScopes.includes(el)) actionScopes.push(el);
    }
    const tier3 = [];
    for (const scope of actionScopes) {
      for (const el of scope.querySelectorAll('button, [role="button"]')) {
        if (!isElementVisibleEnabled(el)) continue;
        const label = getLabel(el);
        if (excludeLabelRe.test(label)) continue;
        const icon = el.querySelector('mat-icon')?.getAttribute('fonticon') ||
          el.querySelector('mat-icon')?.getAttribute('data-mat-icon-name') ||
          el.querySelector('mat-icon')?.textContent?.trim() || '';
        const inActions = !!el.closest('message-actions, regenerate-button');
        if (
          /\\b(Redo|Regenerate|Retry|Try again)\\b|重做|重试|重新生成|再试一次/i.test(label) ||
          (inActions && icon === 'refresh')
        ) {
          tier3.push(el);
        }
      }
    }
    if (tier3.length > 0) {
      return { el: tier3[tier3.length - 1], tier: 'action-redo' };
    }
    return null;
  }
`;

async function inspectGenerationState(cdp) {
  return await cdp.eval(`(() => {
    ${FIND_RETRY_BUTTON_HELPER}
    const url = location.href;
    if (/accounts\\.google\\.com|ServiceLogin|signin|challenge/i.test(url)) {
      return { needLogin: true, captcha: false };
    }
    const bodyText = document.body?.innerText || '';
    if (/Verify you are human|I'm not a robot|unusual traffic|reCAPTCHA/i.test(bodyText)) {
      return { needLogin: false, captcha: true };
    }

    const mrNodes = [...document.querySelectorAll('model-response')];
    const lastMr = mrNodes[mrNodes.length - 1] || null;
    const mrNode = lastMr || document.querySelector('.model-response-text');
    const rawResponseText = (mrNode?.innerText || '').trim();
    const cleanResponseText = rawResponseText.replace(/^(Gemini said|Gemini\\s*说)\\s*/i, '').trim();

    const nonResponseChromeSelector = 'bard-sidenav, side-navigation, mat-sidenav, user-query, header, nav';
    const isExcludedEl = (el) => !el || Boolean(el.closest(nonResponseChromeSelector));

    const findDownloadBtns = (scope) => {
      if (!scope) return [];
      const seen = new Set();
      const out = [];
      const candidates = scope.querySelectorAll(
        'download-generated-image-button button, download-generated-image-button [role="button"], generated-image-overflow-menu button, generated-image-overflow-menu [role="button"], button, [role="button"]'
      );
      for (const b of candidates) {
        if (seen.has(b) || isExcludedEl(b)) continue;
        if (b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
        const p = b.parentElement;
        const label = [
          b.getAttribute('aria-label') || '',
          b.innerText || '',
          b.getAttribute('mattooltip') || '',
          b.getAttribute('gemtooltip') || '',
          p?.getAttribute('arialabel') || '',
          p?.getAttribute('gemtooltip') || '',
        ].join(' ');
        const inDlComponent = Boolean(b.closest('download-generated-image-button'));
        const inOverflowMenu = Boolean(b.closest('generated-image-overflow-menu'));
        const inImageHost = inDlComponent || inOverflowMenu || Boolean(b.closest('generated-image, single-image'));
        const labelMatches = /Download full size|下载完整尺寸/i.test(label);
        if (!inDlComponent && !inOverflowMenu && !labelMatches) continue;
        // Hover-only overlays or background tabs may report 0x0 rect until hovered; allow inside image/download host
        const r = b.getBoundingClientRect();
        if (!inImageHost && (r.width === 0 || r.height === 0)) continue;
        seen.add(b);
        out.push(b);
      }
      return out;
    };

    let dlBtns = lastMr ? findDownloadBtns(lastMr) : [];
    if (dlBtns.length === 0) {
      dlBtns = findDownloadBtns(document);
    }

    const stopBtn = [...document.querySelectorAll('button[aria-label*="Stop"], button[aria-label*="停止"]')].find(b => {
      if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
      if (b.closest('bard-sidenav, side-navigation, mat-sidenav')) return false;
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });

    const creating = !!stopBtn && /Creating your image|Generating image|正在生成|正在制作图片/i.test(bodyText);

    const isNonGeneratedAssetUrl = (src) =>
      !src || /avatar|gstatic\\.com|googleusercontent\\.com\\/a\\/|gemini_sparkle/i.test(src);

    const isGeneratedImageCandidate = (img) => {
      if (isExcludedEl(img)) return false;
      const src = img.currentSrc || img.src || '';
      if (isNonGeneratedAssetUrl(src)) return false;
      const inImageHost = Boolean(img.closest('generated-image, single-image, response-element, model-response'));
      const isBlobOrGenUrl =
        src.startsWith('blob:') ||
        src.startsWith('data:image/') ||
        /googleusercontent\\.com\\/gg/i.test(src);
      const isAiAlt = /AI generated|AI\\s*生成/i.test(img.alt || '');
      return inImageHost || isBlobOrGenUrl || isAiAlt;
    };

    const findReadyImages = (scope) => {
      if (!scope) return [];
      const seen = new Set();
      const out = [];
      for (const img of scope.querySelectorAll('generated-image img, single-image img, response-element img, model-response img, img')) {
        if (seen.has(img)) continue;
        seen.add(img);
        if (!isGeneratedImageCandidate(img)) continue;
        if (img.naturalWidth < 512 || img.naturalHeight < 300) continue;
        const src = img.currentSrc || img.src || '';
        const isStrongGenerated =
          src.startsWith('blob:') ||
          src.startsWith('data:image/') ||
          /googleusercontent\\.com\\/gg/i.test(src) ||
          /AI generated|AI\\s*生成/i.test(img.alt || '') ||
          Boolean(img.closest('generated-image, single-image'));
        // Allow strong generated images (e.g. blob: / <generated-image>) even when rect.width <= 100
        // in background/hidden tabs or unexpanded containers.
        if (!isStrongGenerated && img.getBoundingClientRect().width <= 100) continue;
        out.push(img);
      }
      return out;
    };

    let imgs = lastMr ? findReadyImages(lastMr) : [];
    if (imgs.length === 0) {
      imgs = findReadyImages(document);
    }

    const pendingScope = lastMr || document;
    const hasPendingImg =
      imgs.length === 0 &&
      Boolean(
        pendingScope.querySelector('generated-image, single-image, download-generated-image-button, generated-image-overflow-menu') ||
        [...pendingScope.querySelectorAll('img')].some(img => {
          if (!isGeneratedImageCandidate(img)) return false;
          const src = img.currentSrc || img.src || '';
          return src.startsWith('blob:') || /googleusercontent\\.com\\/gg/i.test(src) || /AI generated|AI\\s*生成/i.test(img.alt || '');
        })
      );

    const errorReplyRe = /Sorry,\\s*something went wrong|Something went wrong|encounter(?:ed|ing)\\s+an\\s+error|hard time fulfilling|Unable to (?:create|generate)|(?:can't|cannot|couldn't|not able to)\\s+(?:create|generate)|error generating|failed to generate|try your request again|Could you try again|无法生成|无法创建|无法满足您的请求|无法完成您的请求|无法处理您的请求|出了点问题|遇到错误|出现错误|发生错误|生成(?:图片|图像)?失败|请重试|请再试一次|请稍后再试/i;
    const errorReply = !stopBtn && !creating && cleanResponseText.length > 0 && cleanResponseText.length <= 500 && errorReplyRe.test(cleanResponseText);

    const errorBannerEl = [...document.querySelectorAll('mat-snack-bar-container, [role="alert"], error-card, .error-card, .error-container')].find(el => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const t = (el.innerText || '').trim();
      return /something went wrong|encounter(?:ed|ing)\\s+an\\s+error|try again|failed to generate|unable to (?:create|generate)|出了点问题|遇到错误|出现错误|生成失败|请重试|稍后再试/i.test(t);
    });
    const errorBannerText = (errorBannerEl?.innerText || '').trim().slice(0, 200);

    const retryMatch = findBestRetryButton();
    const retryBtn = retryMatch ? describeRetryBtn(retryMatch.el, retryMatch.tier) : null;

    return {
      needLogin: false,
      captcha: false,
      dlCount: dlBtns.length,
      hasStop: !!stopBtn,
      creating,
      errorReply,
      hasInlineRetry: retryMatch?.tier === 'inline-retry',
      hasRegenerateBtn: retryMatch?.tier === 'regenerate-button' || retryMatch?.tier === 'action-redo',
      hasRetryBtn: !!retryMatch,
      retryTier: retryMatch?.tier || null,
      retryAria: retryBtn?.aria || retryBtn?.text || '',
      imgDims: imgs.map(i => i.naturalWidth + 'x' + i.naturalHeight),
      imgSrcKinds: imgs.map(i => {
        const s = i.currentSrc || i.src || '';
        return s.startsWith('blob:') ? 'blob' : s.startsWith('data:') ? 'data' : 'http';
      }),
      hasPendingImg,
      vis: document.visibilityState || 'unknown',
      mrCount: mrNodes.length,
      responseLen: cleanResponseText.length,
      responseSnippet: cleanResponseText.slice(0, 300),
      errorBannerText,
    };
  })()`);
}

async function handleRedoDropdownIfOpened(cdp) {
  await sleep(600);
  const menuInfo = await cdp.eval(`(() => {
    const menus = [...document.querySelectorAll('.cdk-overlay-container [role="menu"], .mat-mdc-menu-panel, gem-menu[data-visible="true"], [role="menu"]')]
      .filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
    if (menus.length === 0) return { opened: false, items: [] };
    const items = [];
    for (const m of menus) {
      for (const it of m.querySelectorAll('button, [role="menuitem"], [role="menuitemradio"], gem-menu-item')) {
        if (it.disabled || it.getAttribute('aria-disabled') === 'true') continue;
        const r = it.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const icon = it.querySelector('mat-icon')?.getAttribute('fonticon') ||
          it.querySelector('mat-icon')?.getAttribute('data-mat-icon-name') ||
          it.querySelector('mat-icon')?.textContent?.trim() || '';
        items.push({
          text: (it.innerText || '').trim().replace(/\\s+/g, ' '),
          aria: it.getAttribute('aria-label') || '',
          icon,
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
        });
      }
    }
    return { opened: true, items };
  })()`);

  if (!menuInfo?.opened) {
    return { opened: false, selected: null };
  }

  const items = menuInfo.items || [];
  const labelOf = (it) => `${it.text} ${it.aria}`.trim();
  const downgradeRe = /\b(Flash|Fast|Hydrogen|Quick)\b|快速/i;
  const target =
    items.find((it) => /^(Try again|Redo|Regenerate|重试|重新生成|再试一次|重做)$/i.test(it.text)) ||
    items.find((it) => /\b(Try again|Redo|Regenerate)\b|重试|重新生成|再试一次/i.test(labelOf(it)) && !downgradeRe.test(labelOf(it))) ||
    items.find((it) => it.icon === 'refresh' && !downgradeRe.test(labelOf(it))) ||
    items.find((it) => /\b(Try again|Redo|Regenerate)\b|重试|重新生成|再试一次/i.test(labelOf(it)));

  if (!target) {
    await cdp.pressEscape(1);
    return { opened: true, selected: null };
  }
  await cdp.clickXY(target.x, target.y);
  return { opened: true, selected: target.text || target.aria || 'menu-item' };
}

async function waitForRegenTransition(cdp, beforeText, maxWaitMs, { headless = true } = {}) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    await sleep(250);
    const st = await inspectGenerationState(cdp);
    if (st?.needLogin) {
      throw new Error(formatInteractiveError('LOGIN_REQUIRED', { headless }));
    }
    if (st?.captcha) {
      throw new Error(formatInteractiveError('CAPTCHA_DETECTED', { headless }));
    }
    if (!st.hasStop && !st.creating && (st.dlCount > 0 || st.imgDims.length > 0)) {
      return { started: true, alreadyReady: true, signal: 'image_ready' };
    }
    if (st.hasStop || st.creating) {
      return { started: true, alreadyReady: false, signal: 'stop_button' };
    }
    if (!st.hasRetryBtn) {
      return { started: true, alreadyReady: false, signal: 'retry_button_hidden' };
    }
    if (beforeText && st.responseSnippet !== beforeText) {
      return { started: true, alreadyReady: false, signal: 'response_changed' };
    }
  }
  return { started: false, alreadyReady: false, signal: 'no_transition' };
}

async function clickOnPageRetryButton(cdp, label, { headless = true } = {}) {
  // Re-check before stopping or retrying in case the image finished hydrating
  const initialSt = await inspectGenerationState(cdp);
  if (initialSt && !initialSt.hasStop && !initialSt.creating && (initialSt.dlCount > 0 || initialSt.imgDims.length > 0)) {
    return { clicked: false, started: true, alreadyReady: true, signal: 'image_ready' };
  }

  // If generation is still stuck with Stop button active (e.g. after timeout), stop it first so retry button can render
  if (initialSt?.hasStop && !initialSt?.hasRetryBtn) {
    const stopped = await cdp.eval(`(() => {
      const b = [...document.querySelectorAll('button[aria-label*="Stop"], button[aria-label*="停止"]')].find(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && !el.disabled && !el.closest('bard-sidenav, side-navigation');
      });
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (stopped) {
      console.log(`[${label}] Stopped hung generation before looking for retry button`);
      await sleep(1500);
    }
  }

  // Poll up to 5s for a visible enabled on-page retry button, scrolling it into viewport center before reading coords
  let targetBtn = null;
  for (let i = 0; i < 10; i++) {
    const scrolled = await cdp.eval(`(() => {
      ${FIND_RETRY_BUTTON_HELPER}
      const match = findBestRetryButton();
      if (!match) return false;
      match.el.scrollIntoView({ block: 'center', inline: 'center' });
      return true;
    })()`);
    if (scrolled) {
      await sleep(200);
      targetBtn = await cdp.eval(`(() => {
        ${FIND_RETRY_BUTTON_HELPER}
        const match = findBestRetryButton();
        if (!match) return null;
        return describeRetryBtn(match.el, match.tier);
      })()`);
      if (targetBtn) break;
    }
    await sleep(500);
  }

  if (!targetBtn) {
    // Tier 4 fallback: when a stopped/aborted turn renders no Redo button (e.g. "You stopped this response"),
    // trigger the user prompt's Edit -> Update flow to re-submit in-place within the same tab.
    const editBtn = await cdp.eval(`(() => {
      const queries = [...document.querySelectorAll('user-query')];
      const lastQuery = queries[queries.length - 1] || document;
      const btns = [...lastQuery.querySelectorAll('button, [role="button"]')].filter(b => {
        if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
        if (b.closest('bard-sidenav, side-navigation, mat-sidenav, header, nav, input-area-v2')) return false;
        const label = ((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '') + ' ' + (b.getAttribute('mattooltip') || '')).trim();
        return /^Edit$|^Edit\\s+(?:text|prompt)$|编辑/i.test(label);
      });
      const btn = btns[btns.length - 1];
      if (!btn) return null;
      btn.scrollIntoView({ block: 'center', inline: 'center' });
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, aria: btn.getAttribute('aria-label') || '' };
    })()`);
    if (editBtn) {
      const preState = await inspectGenerationState(cdp);
      const beforeText = preState?.responseSnippet || '';
      if (editBtn.x > 0 && editBtn.y > 0) {
        await cdp.clickXY(editBtn.x, editBtn.y);
      } else {
        await cdp.eval(`(() => {
          const queries = [...document.querySelectorAll('user-query')];
          const lastQuery = queries[queries.length - 1] || document;
          const b = [...lastQuery.querySelectorAll('button, [role="button"]')].find(x => /^Edit$|^Edit\\s+(?:text|prompt)$|编辑/i.test(((x.getAttribute('aria-label') || '') + ' ' + (x.innerText || '')).trim()));
          b?.click();
        })()`);
      }
      await sleep(700);
      let updateBtn = null;
      for (let i = 0; i < 6; i++) {
        updateBtn = await cdp.eval(`(() => {
          const queries = [...document.querySelectorAll('user-query')];
          const lastQuery = queries[queries.length - 1] || document;
          const btns = [...lastQuery.querySelectorAll('button, [role="button"]')].filter(b => {
            if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
            const r = b.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return false;
            const label = ((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '')).trim();
            return /^(Update|Submit|Send|更新|提交|发送)$/i.test(label);
          });
          const btn = btns[btns.length - 1];
          if (!btn) return null;
          btn.scrollIntoView({ block: 'center', inline: 'center' });
          const r = btn.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (btn.innerText || btn.getAttribute('aria-label') || '').trim() };
        })()`);
        if (updateBtn) break;
        await sleep(400);
      }
      if (updateBtn) {
        await cdp.clickXY(updateBtn.x, updateBtn.y);
        const trans = await waitForRegenTransition(cdp, beforeText, 4000, { headless });
        console.log(`[${label}] Re-submitted via user-query Edit -> ${updateBtn.text} -> ${trans.signal}`);
        return {
          clicked: true,
          started: trans.started,
          alreadyReady: trans.alreadyReady,
          signal: trans.signal,
          btnDesc: `edit-resubmit(${updateBtn.text})`,
        };
      }
      // Dismiss edit box cleanly if Update button was not found
      await cdp.pressEscape(1);
    }
    return { clicked: false, started: false, alreadyReady: false, reason: 'RETRY_BUTTON_NOT_FOUND' };
  }

  const preState = await inspectGenerationState(cdp);
  const beforeText = preState?.responseSnippet || '';
  const btnDesc = `${targetBtn.tier}(aria="${targetBtn.aria}", text="${targetBtn.text}")`;

  // Primary click: synthetic mouse click at viewport coordinates
  await cdp.clickXY(targetBtn.x, targetBtn.y);
  let menuRes = await handleRedoDropdownIfOpened(cdp);
  let trans = await waitForRegenTransition(cdp, beforeText, 3000, { headless });

  // Fallback click: direct DOM .click() if coordinates click produced no state transition
  if (!trans.started) {
    const domClicked = await cdp.eval(`(() => {
      ${FIND_RETRY_BUTTON_HELPER}
      const match = findBestRetryButton();
      if (!match) return false;
      match.el.click();
      return true;
    })()`);
    if (domClicked) {
      const menuRes2 = await handleRedoDropdownIfOpened(cdp);
      if (menuRes2.opened) menuRes = menuRes2;
      trans = await waitForRegenTransition(cdp, beforeText, 4000, { headless });
    }
  }

  const menuNote = menuRes.opened ? ` + menu="${menuRes.selected || 'none'}"` : '';
  console.log(`[${label}] Clicked on-page retry button ${btnDesc}${menuNote} -> ${trans.signal}`);
  return {
    clicked: true,
    started: trans.started,
    alreadyReady: trans.alreadyReady,
    signal: trans.signal,
    btnDesc,
  };
}

async function waitForImageReady(
  cdp,
  timeoutSec,
  { attemptLabel = 'initial', startedRegen = false, headless = true, pollIntervalMs = 3000, settleMs = 2500, minErrorElapsedSec = 6, minNoImageElapsedSec = 18 } = {},
) {
  const start = Date.now();
  let sawInProgress = Boolean(startedRegen);
  let noImageStableTicks = 0;
  let errorStableTicks = 0;

  while ((Date.now() - start) / 1000 < timeoutSec) {
    await sleep(pollIntervalMs);
    const st = await inspectGenerationState(cdp);

    if (st?.needLogin) {
      throw new Error(formatInteractiveError('LOGIN_REQUIRED', { headless }));
    }
    if (st?.captcha) {
      throw new Error(formatInteractiveError('CAPTCHA_DETECTED', { headless }));
    }

    if (st.hasStop || st.creating) {
      sawInProgress = true;
      noImageStableTicks = 0;
      errorStableTicks = 0;
    }

    const elapsed = Math.round((Date.now() - start) / 1000);
    if (elapsed % 15 < 3 || st.dlCount > 0 || st.imgDims.length > 0 || st.errorReply || st.hasInlineRetry) {
      console.log(
        `[wait ${attemptLabel} ${elapsed}s] dl=${st.dlCount} stop=${st.hasStop} creating=${st.creating} pendingImg=${Boolean(st.hasPendingImg)} err=${st.errorReply} retryBtn=${st.hasRetryBtn} imgs=${JSON.stringify(st.imgDims)} vis=${st.vis || 'unknown'}`,
      );
    }

    if (!st.hasStop && !st.creating && (st.dlCount > 0 || st.imgDims.length > 0)) {
      if (settleMs > 0) await sleep(settleMs);
      return st;
    }

    const hasExplicitError =
      !st.hasStop &&
      !st.creating &&
      !st.hasPendingImg &&
      st.dlCount === 0 &&
      st.imgDims.length === 0 &&
      (st.errorReply || st.hasInlineRetry || Boolean(st.errorBannerText));
    if (hasExplicitError && (elapsed >= minErrorElapsedSec || (sawInProgress && st.hasRetryBtn))) {
      errorStableTicks++;
      const requiredTicks = sawInProgress && elapsed >= minErrorElapsedSec ? 1 : 2;
      if (errorStableTicks >= requiredTicks) {
        const detail = st.responseSnippet || st.errorBannerText || 'Inline error/retry state detected';
        throw new RetryableGenerationError('GEMINI_BACKEND_ERROR', `GEMINI_BACKEND_ERROR: ${detail}`);
      }
    } else {
      errorStableTicks = 0;
    }

    if (
      elapsed >= minNoImageElapsedSec &&
      !st.hasStop &&
      !st.creating &&
      !st.hasPendingImg &&
      st.dlCount === 0 &&
      st.imgDims.length === 0 &&
      (st.responseLen > 10 || st.hasRetryBtn)
    ) {
      noImageStableTicks++;
      if (noImageStableTicks >= 3) {
        throw new RetryableGenerationError(
          'NO_IMAGE_GENERATED',
          `Model finished without producing an image. Response snippet: ${st.responseSnippet || '(empty)'}`,
        );
      }
    } else {
      noImageStableTicks = 0;
    }
  }
  throw new RetryableGenerationError(
    'GENERATION_TIMEOUT',
    `Timed out after ${timeoutSec}s waiting for Gemini image generation`,
  );
}

async function waitForImageWithRetries(
  cdp,
  { timeout = 420, maxRetries = 10, retryInterval = 5, headless = true, pollIntervalMs = 3000, settleMs = 2500, minErrorElapsedSec = 6, minNoImageElapsedSec = 18, clickRetryFn = clickOnPageRetryButton } = {},
) {
  let lastError = null;
  let rootError = null;
  const waitOpts = { headless, pollIntervalMs, settleMs, minErrorElapsedSec, minNoImageElapsedSec };

  try {
    const st = await waitForImageReady(cdp, timeout, { ...waitOpts, attemptLabel: 'initial', startedRegen: false });
    return { state: st, retriesUsed: 0 };
  } catch (err) {
    if (!err?.retryable || maxRetries <= 0) {
      throw err;
    }
    lastError = err;
    rootError = err;
    console.warn(`[retry] Initial image generation failed (${err.message}); keeping tab open for up to ${maxRetries} on-page retries`);
  }

  for (let retry = 1; retry <= maxRetries; retry++) {
    const label = `retry ${retry}/${maxRetries}`;
    console.log(`[${label}] Waiting ${retryInterval}s before clicking on-page retry button...`);
    if (retryInterval > 0) {
      await sleep(retryInterval * 1000);
    }

    // Re-check state after interval in case image arrived late or CAPTCHA/login appeared
    const preCheck = await inspectGenerationState(cdp);
    if (preCheck?.needLogin) {
      throw new Error(formatInteractiveError('LOGIN_REQUIRED', { headless }));
    }
    if (preCheck?.captcha) {
      throw new Error(formatInteractiveError('CAPTCHA_DETECTED', { headless }));
    }
    if (!preCheck.hasStop && !preCheck.creating && (preCheck.dlCount > 0 || preCheck.imgDims.length > 0)) {
      console.log(`[${label}] Image became ready during wait interval; skipping retry click`);
      if (settleMs > 0) await sleep(Math.min(settleMs, 2000));
      return { state: preCheck, retriesUsed: retry - 1 };
    }

    let clickRes;
    if (preCheck.hasStop && !preCheck.hasRetryBtn && lastError?.code !== 'GENERATION_TIMEOUT') {
      console.log(`[${label}] Generation is currently active on page; waiting for it to finish...`);
      clickRes = { clicked: false, started: true, alreadyReady: false };
    } else {
      clickRes = await clickRetryFn(cdp, label, { headless });
    }

    if (clickRes.alreadyReady) {
      console.log(`[${label}] Image ready immediately after retry click`);
      if (settleMs > 0) await sleep(Math.min(settleMs, 2000));
      const finalSt = await inspectGenerationState(cdp);
      return { state: finalSt, retriesUsed: retry };
    }

    if (!clickRes.clicked && !clickRes.started) {
      const rootMsg = rootError?.message || lastError?.message || 'unknown';
      lastError = new RetryableGenerationError(
        'RETRY_BUTTON_NOT_FOUND',
        `On-page retry button not found (root failure: ${rootMsg})`,
      );
      console.warn(`[${label}] ${lastError.message}`);
      continue;
    }

    try {
      const st = await waitForImageReady(cdp, timeout, {
        ...waitOpts,
        attemptLabel: label,
        startedRegen: clickRes.started,
      });
      console.log(`[${label}] Image generation succeeded on retry ${retry}/${maxRetries}`);
      return { state: st, retriesUsed: retry };
    } catch (err) {
      if (!err?.retryable) {
        throw err;
      }
      lastError = err;
      rootError = err;
      console.warn(`[${label}] Failed: ${err.message}`);
    }
  }

  throw new Error(
    `IMAGE_GENERATION_FAILED_AFTER_RETRIES: Exhausted all ${maxRetries} on-page retries. Last error: ${lastError?.message || 'unknown'}`,
  );
}

async function withDownloadLock(fn) {
  return await withDirLock(DOWNLOAD_LOCK_DIR, fn, { staleMs: 90_000, timeoutMs: 90_000, label: 'download lock' });
}

async function downloadFullSizeImage(cdp, dlDir, { port = null } = {}) {
  return await withDownloadLock(async () => {
    const realDlDir = fs.realpathSync(dlDir);
    let downloadBehaviorSet = false;
    try {
      await cdp.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: realDlDir,
        eventsEnabled: true,
      });
      downloadBehaviorSet = true;
    } catch {
      if (port) {
        downloadBehaviorSet = await sendBrowserCdpCommand(port, 'Browser.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath: realDlDir,
          eventsEnabled: true,
        });
      }
      if (!downloadBehaviorSet) {
        await cdp.send('Page.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath: realDlDir,
        });
      }
    }

    // Wait briefly for generated image element AND an enabled download control (direct button or luminous-layout overflow menu) to hydrate
    let imgRect = null;
    for (let i = 0; i < 24; i++) {
      const info = await cdp.eval(`(() => {
        const imgs = [...document.querySelectorAll('generated-image img, single-image img, response-element img, model-response img, img')].filter(img => {
          if (img.closest('bard-sidenav, side-navigation, mat-sidenav, user-query, header, nav')) return false;
          const src = img.currentSrc || img.src || '';
          if (!src || /avatar|gstatic\\.com|googleusercontent\\.com\\/a\\/|gemini_sparkle/i.test(src)) return false;
          return img.naturalWidth >= 512 && img.naturalHeight >= 300;
        });
        const img = imgs[imgs.length - 1];
        let rect = null;
        if (img) {
          img.scrollIntoView({ block: 'center' });
          const r = img.getBoundingClientRect();
          if (r.width > 100 && r.height > 60) {
            rect = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }
        }
        const dlBtn = [...document.querySelectorAll('download-generated-image-button button, button[aria-label*="Download full size"], button[aria-label*="下载完整尺寸"], generated-image-overflow-menu button, generated-image-overflow-menu [role="button"]')]
          .find(b => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.closest('bard-sidenav, side-navigation, mat-sidenav, user-query, header, nav'));
        const hasDisabledOverflow = Boolean(
          document.querySelector('generated-image-overflow-menu button[disabled], generated-image-overflow-menu button[aria-disabled="true"]')
        );
        return { rect, hasDl: Boolean(dlBtn), hasDisabledOverflow };
      })()`);
      if (info?.rect) imgRect = info.rect;
      if (info?.hasDl) break;
      if (info?.rect && !info?.hasDisabledOverflow && i >= 6) break;
      await sleep(500);
    }
    if (imgRect) {
      await cdp.hoverXY(imgRect.x, imgRect.y);
      await sleep(800);
    }

    const before = new Set(fs.readdirSync(realDlDir));
    const triggerDownloadClick = async (useMouseClick = false) => {
      // Strategy 1: Direct full-size download button (legacy / non-overflow layout)
      const directBtnInfo = await cdp.eval(`(() => {
        const seen = new Set();
        const all = [];
        for (const b of document.querySelectorAll('download-generated-image-button button, download-generated-image-button [role="button"], button, [role="button"]')) {
          if (seen.has(b)) continue;
          if (b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
          if (b.closest('bard-sidenav, side-navigation, mat-sidenav, user-query, header, nav')) continue;
          const p = b.parentElement;
          const label = [
            b.getAttribute('aria-label') || '',
            b.innerText || '',
            b.getAttribute('mattooltip') || '',
            b.getAttribute('gemtooltip') || '',
            p?.getAttribute('arialabel') || '',
            p?.getAttribute('gemtooltip') || '',
          ].join(' ');
          const inDlComponent = Boolean(b.closest('download-generated-image-button'));
          if (!inDlComponent && !/Download full size|下载完整尺寸/i.test(label)) continue;
          seen.add(b);
          all.push(b);
        }
        const visible = all.filter(b => b.getBoundingClientRect().width > 0);
        const btn = (visible.length ? visible : all).at(-1);
        if (!btn) return null;
        btn.scrollIntoView({ block: 'center' });
        const r = btn.getBoundingClientRect();
        const desc = btn.getAttribute('aria-label') || 'clicked';
        if (!${JSON.stringify(Boolean(useMouseClick))} || r.width === 0 || r.height === 0) {
          btn.click();
          return { desc, mouse: false, x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        return { desc, mouse: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (directBtnInfo) {
        if (directBtnInfo.mouse) {
          await cdp.clickXY(directBtnInfo.x, directBtnInfo.y);
        }
        return directBtnInfo.desc;
      }

      // Strategy 2: New Gemini luminous-layout overflow menu (<generated-image-overflow-menu> -> Download / 下载)
      const overflowTrigger = await cdp.eval(`(() => {
        const btns = [...document.querySelectorAll('generated-image-overflow-menu button, generated-image-overflow-menu [role="button"]')]
          .filter(b => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.closest('bard-sidenav, side-navigation, mat-sidenav, user-query, header, nav'));
        const btn = btns.at(-1);
        if (!btn) return null;
        btn.scrollIntoView({ block: 'center' });
        const r = btn.getBoundingClientRect();
        if (!${JSON.stringify(Boolean(useMouseClick))} || r.width === 0 || r.height === 0) {
          btn.click();
          return { openedViaDom: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        return { openedViaDom: false, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (!overflowTrigger) return null;
      if (!overflowTrigger.openedViaDom) {
        await cdp.clickXY(overflowTrigger.x, overflowTrigger.y);
      }

      for (let attempt = 0; attempt < 10; attempt++) {
        await sleep(300);
        const menuItem = await cdp.eval(`(() => {
          const panels = [...document.querySelectorAll('.mat-mdc-menu-panel.generated-image-overflow-menu, .cdk-overlay-container [role="menu"], .mat-mdc-menu-panel')]
            .filter(el => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            });
          const panel = panels.at(-1);
          if (!panel) return null;
          const items = [...panel.querySelectorAll('button, [role="menuitem"], a')].filter(el => !el.disabled && el.getAttribute('aria-disabled') !== 'true');
          const dl = items.find(el => {
            const text = (el.innerText || '').trim();
            const aria = el.getAttribute('aria-label') || '';
            const icon = el.querySelector('mat-icon')?.getAttribute('data-mat-icon-name') ||
              el.querySelector('mat-icon')?.getAttribute('fonticon') ||
              el.querySelector('mat-icon')?.textContent?.trim() || '';
            return icon === 'download' || /^(Download|Download full size|下载|下载完整尺寸)$/i.test(text) || /Download|下载/i.test(aria);
          });
          if (!dl) return null;
          const r = dl.getBoundingClientRect();
          const desc = 'overflow-menu:' + ((dl.innerText || dl.getAttribute('aria-label') || 'Download').trim());
          if (!${JSON.stringify(Boolean(useMouseClick))} || r.width === 0 || r.height === 0) {
            dl.click();
            return { desc, mouse: false, x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }
          return { desc, mouse: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        if (menuItem) {
          if (menuItem.mouse) {
            await cdp.clickXY(menuItem.x, menuItem.y);
          }
          return menuItem.desc;
        }
      }
      return null;
    };

    const tryExtractFullResCanvasFallback = async () => {
      const extracted = await cdp.eval(`(() => {
        const imgs = [...document.querySelectorAll('generated-image img, single-image img, response-element img, model-response img, img')].filter(img => {
          if (img.closest('bard-sidenav, side-navigation, mat-sidenav, user-query, header, nav')) return false;
          const src = img.currentSrc || img.src || '';
          if (!src || /avatar|gstatic\\.com|googleusercontent\\.com\\/a\\/|gemini_sparkle/i.test(src)) return false;
          return img.naturalWidth >= 1024 && img.naturalHeight >= 576;
        });
        const img = imgs[imgs.length - 1];
        if (!img) return null;
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          const dataUrl = canvas.toDataURL('image/png');
          return { w: img.naturalWidth, h: img.naturalHeight, b64: dataUrl.split(',')[1] };
        } catch (err) {
          return { error: String(err) };
        }
      })()`);
      if (!extracted || extracted.error || !extracted.b64) return null;
      const fp = path.join(realDlDir, `gemini-fallback-${Date.now()}.png`);
      const buf = Buffer.from(extracted.b64, 'base64');
      if (buf.length < 20_000) return null;
      fs.writeFileSync(fp, buf);
      console.log(`[download] WARNING: Fallback extracted DOM preview image (may be lower-res than full-size download): ${extracted.w}x${extracted.h} (${(buf.length / 1024).toFixed(1)} KB)`);
      return fp;
    };

    const dlClicked = await triggerDownloadClick(false);
    if (!dlClicked) {
      const fallbackFp = await tryExtractFullResCanvasFallback();
      if (fallbackFp) return fallbackFp;
      throw new Error('Download full size image button not found');
    }
    console.log(`[download] Triggered: ${dlClicked}`);

    const start = Date.now();
    let retriedClick = false;
    while (Date.now() - start < 75_000) {
      await sleep(600);
      const all = fs.readdirSync(realDlDir).filter((f) => !before.has(f) && !f.startsWith('.'));
      if (!retriedClick && all.length === 0 && Date.now() - start > 20_000) {
        retriedClick = true;
        if (imgRect) await cdp.hoverXY(imgRect.x, imgRect.y);
        await sleep(500);
        const reClicked = await triggerDownloadClick(true);
        console.log(`[download] Re-triggered after 20s idle: ${reClicked}`);
      }
      if (all.some((f) => f.endsWith('.crdownload') || f.endsWith('.tmp'))) continue;
      if (all.length > 0) {
        const fp = path.join(realDlDir, all.sort().at(-1));
        const s1 = fs.statSync(fp).size;
        await sleep(500);
        const s2 = fs.statSync(fp).size;
        if (s2 > 20_000 && s1 === s2) {
          console.log(`[download] Completed: ${path.basename(fp)} (${(s2 / 1024).toFixed(1)} KB)`);
          return fp;
        }
      }
    }
    const fallbackFp = await tryExtractFullResCanvasFallback();
    if (fallbackFp) return fallbackFp;
    throw new Error(`Download did not complete in ${realDlDir}. Contents: ${JSON.stringify(fs.readdirSync(realDlDir))}`);
  });
}

async function convertToWebp(srcFile, outWebp, quality = 90) {
  const absOut = path.resolve(outWebp);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const tmpOut = `${absOut}.tmp.${process.pid}.webp`;

  try {
    if (srcFile.toLowerCase().endsWith('.webp')) {
      fs.copyFileSync(srcFile, tmpOut);
    } else {
      const cwebpCheck = spawnSync('cwebp', ['-q', String(quality), srcFile, '-o', tmpOut], { encoding: 'utf8' });
      if (cwebpCheck.status !== 0) {
        // Fallback to sharp from repository node_modules
        const { default: sharp } = await import('sharp');
        await sharp(srcFile).webp({ quality }).toFile(tmpOut);
      }
    }
    fs.renameSync(tmpOut, absOut);
  } finally {
    if (fs.existsSync(tmpOut)) fs.rmSync(tmpOut, { force: true });
  }

  let dims = 'unknown';
  try {
    const { default: sharp } = await import('sharp');
    const meta = await sharp(absOut).metadata();
    dims = `${meta.width}x${meta.height}`;
  } catch {
    // optional
  }
  return { absOut, dims, bytes: fs.statSync(absOut).size };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node .agents/skills/article-infographic/scripts/generate.mjs [--style ppt|cartoon] --outline-file <file>|--prompt-file <file> --output <file.webp> [--aspect 16:9] [--model auto] [--thinking highest] [--max-retries 10] [--retry-interval 5] [--timeout 420] [--port 9333] [--headless|--headed] [--keep-tab] [--allow-generic-labels] [--dry-run]');
    return;
  }
  if (!opts.dryRun && !opts.output) {
    throw new Error('--output <path.webp> is required (unless --dry-run)');
  }

  const promptText = resolvePromptText(opts);
  const { port, version } = await ensureGeminiChrome(opts.port, { headless: opts.headless });
  const tab = await openNewGeminiTab(port, 'about:blank');
  const cdp = new CDPClient(tab.webSocketDebuggerUrl);
  const dlDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-infographic-')));
  let preserveTabForUser = false;

  try {
    await cdp.connect();
    await cdp.send('Page.enable');
    if (opts.headless) {
      await applyHeadlessStealth(cdp, version);
    }
    await cdp.send('Page.navigate', { url: 'https://gemini.google.com/app' });
    await waitForGeminiReady(cdp, { headless: opts.headless });

    // 1. Lock highest model + highest thinking level BEFORE selecting tools
    const mode1 = await ensureHighestModelAndThinking(cdp, {
      preferredModel: opts.model,
      preferredThinking: opts.thinking,
    });

    // 2. Select Create image tool + target aspect ratio (16:9)
    const { aspectControlPresent } = await ensureCreateImageAndAspect(cdp, opts.aspect);

    // 3. Re-verify highest model + highest thinking level RIGHT BEFORE sending (when mode picker remains mounted)
    const postToolModeBtn = await getModeButtonState(cdp);
    let mode2 = mode1;
    if (postToolModeBtn && postToolModeBtn.w > 0 && postToolModeBtn.h > 0) {
      mode2 = await ensureHighestModelAndThinking(cdp, {
        preferredModel: opts.model,
        preferredThinking: opts.thinking,
      });
    } else {
      console.log(`[mode] Mode picker hidden while Images tool chip is active; retaining pre-locked mode="${mode1.aria}"`);
    }

    // 3b. Final toolbar assertion: Images tool (+ aspect ratio when toolbar renders it) still intact after menu interactions
    const toolbar = await cdp.eval(`(() => {
      const targetAspect = ${JSON.stringify(opts.aspect)};
      const buttons = [...document.querySelectorAll('button')].filter(b => b.getBoundingClientRect().width > 0);
      const hasImages = buttons.some(b => /Deselect Images|取消选择图片/i.test(b.getAttribute('aria-label') || ''));
      const hasAspect = buttons.some(b => (b.innerText || '').includes(targetAspect) || (b.getAttribute('aria-label') || '').includes(targetAspect));
      const modeBtn = document.querySelector('[data-test-id="bard-mode-menu-button"], button[aria-label*="mode picker"]');
      return {
        hasImages,
        hasAspect,
        modeText: (modeBtn?.innerText || '').trim().replace(/\\s+/g, ' '),
        modeAria: modeBtn?.getAttribute('aria-label') || '',
      };
    })()`);
    if (!toolbar.hasImages || (aspectControlPresent && !toolbar.hasAspect)) {
      throw new Error(`PRE_SEND_ASSERTION_FAILED: ${JSON.stringify(toolbar)}`);
    }

    if (opts.dryRun) {
      console.log(`DRY_RUN_OK style="${opts.style}" headless=${opts.headless} mode="${toolbar.modeAria}" aspect="${opts.aspect}" images=${toolbar.hasImages} maxRetries=${opts.maxRetries} retryInterval=${opts.retryInterval}s promptChars=${promptText.length} (initial="${mode1.aria}")`);
      return;
    }

    // 4. Insert prompt and submit
    await insertPromptAndSend(cdp, promptText);

    // 5. Wait for generation (with on-page retries before closing tab), download full-size image, convert to WebP
    const { retriesUsed } = await waitForImageWithRetries(cdp, {
      timeout: opts.timeout,
      maxRetries: opts.maxRetries,
      retryInterval: opts.retryInterval,
      headless: opts.headless,
    });
    const downloaded = await downloadFullSizeImage(cdp, dlDir, { port });
    const { absOut, dims, bytes } = await convertToWebp(downloaded, opts.output, opts.quality);
    const finalModeBtn = await getModeButtonState(cdp).catch(() => null);
    console.log(`IMAGE_OK ${absOut} ${dims} ${(bytes / 1024).toFixed(1)}KB headless=${opts.headless} mode="${finalModeBtn?.aria || mode2.aria}" retries=${retriesUsed}`);
  } catch (err) {
    if (!opts.headless && /^(?:LOGIN_REQUIRED|CAPTCHA_DETECTED)\b/.test(err?.message || '')) {
      preserveTabForUser = true;
    }
    throw err;
  } finally {
    cdp.close();
    if (!opts.keepTab && !preserveTabForUser) {
      await closeTab(port, tab.id);
    }
    fs.rmSync(dlDir, { recursive: true, force: true });
  }
}

export {
  CDPClient,
  RetryableGenerationError,
  parseArgs,
  loadPromptTemplateFromSkill,
  findGenericLayoutLabels,
  extractUserContentFromPrompt,
  assertNoGenericLayoutLabels,
  resolvePromptText,
  findRunningGeminiChrome,
  ensureGeminiChrome,
  ensureBackgroundChrome,
  applyHeadlessStealth,
  formatInteractiveError,
  inspectGenerationState,
  handleRedoDropdownIfOpened,
  clickOnPageRetryButton,
  waitForImageReady,
  waitForImageWithRetries,
};

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  main().catch((err) => {
    console.error(`[ERROR] ${err.message || err}`);
    process.exit(1);
  });
}
