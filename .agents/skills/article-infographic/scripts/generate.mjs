#!/usr/bin/env node
/**
 * Generate a hand-drawn cartoon infographic via Gemini in an isolated background Chrome,
 * ensuring the highest model and highest Thinking level (e.g. Carbon + High), Create image
 * tool, and target aspect ratio (default 16:9) are selected and verified before sending.
 *
 * Usage:
 *   node .agents/skills/article-infographic/scripts/generate.mjs \
 *     --outline-file /path/to/outline.txt \
 *     --output /path/to/assets/dir/image.webp
 *
 *   node .agents/skills/article-infographic/scripts/generate.mjs \
 *     --prompt-file /path/to/full-prompt.txt \
 *     --output /path/to/assets/dir/image.webp
 *
 * Options:
 *   --outline-file <path>   Content outline to fill into IMAGE_PROMPT from SKILL.md
 *   --prompt-file <path>    Complete prompt text (bypasses SKILL.md template)
 *   --output <path>         Target .webp output path (required unless --dry-run)
 *   --aspect <ratio>        Aspect ratio (default: 16:9)
 *   --model <name>          Preferred model name or "auto" for highest (default: auto)
 *   --thinking <level>      Preferred thinking level or "highest" (default: highest)
 *   --port <num>            Preferred Chrome CDP port (default: 9333)
 *   --quality <1-100>       WebP quality (default: 90)
 *   --timeout <sec>         Generation timeout in seconds (default: 240)
 *   --keep-tab              Do not close the created Gemini tab when finished
 *   --dry-run               Verify model/thinking/tool/aspect setup without sending
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SKILL_MD_PATH = path.resolve(__dirname, '..', 'SKILL.md');
const CHROME_PROFILE_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'johns-blog-gemini');
const DOWNLOAD_LOCK_DIR = path.join(os.tmpdir(), 'johns-blog-gemini-download.lock');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const opts = {
    outlineFile: null,
    promptFile: null,
    output: null,
    aspect: '16:9',
    model: 'auto',
    thinking: 'highest',
    port: 9333,
    quality: 90,
    timeout: 240,
    keepTab: false,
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
      case '--outline-file': opts.outlineFile = next(); break;
      case '--prompt-file': opts.promptFile = next(); break;
      case '--output': opts.output = next(); break;
      case '--aspect': opts.aspect = next(); break;
      case '--model': opts.model = next(); break;
      case '--thinking': opts.thinking = next(); break;
      case '--port': opts.port = Number(next()); break;
      case '--quality': opts.quality = Number(next()); break;
      case '--timeout': opts.timeout = Number(next()); break;
      case '--keep-tab': opts.keepTab = true; break;
      case '--dry-run': opts.dryRun = true; break;
      case '-h':
      case '--help': opts.help = true; break;
      default:
        throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

function loadPromptTemplateFromSkill() {
  const md = fs.readFileSync(SKILL_MD_PATH, 'utf8');
  const match = md.match(/##\s+IMAGE_PROMPT[\s\S]*?```text\n([\s\S]*?)\n```/);
  if (!match) {
    throw new Error(`Could not extract IMAGE_PROMPT block from ${SKILL_MD_PATH}`);
  }
  if (!match[1].includes('{{USER_INPUT}}')) {
    throw new Error(`IMAGE_PROMPT in ${SKILL_MD_PATH} is missing {{USER_INPUT}} placeholder`);
  }
  return match[1];
}

function resolvePromptText(opts) {
  if (opts.promptFile && opts.outlineFile) {
    throw new Error('Specify only one of --prompt-file or --outline-file');
  }
  if (opts.promptFile) {
    return fs.readFileSync(opts.promptFile, 'utf8').trim();
  }
  if (opts.outlineFile) {
    const outline = fs.readFileSync(opts.outlineFile, 'utf8').trim();
    const tpl = loadPromptTemplateFromSkill();
    return tpl.replace('{{USER_INPUT}}', outline);
  }
  if (opts.dryRun) {
    return '';
  }
  throw new Error('Either --outline-file or --prompt-file is required (unless --dry-run)');
}

function findRunningGeminiChromePort() {
  try {
    const out = execFileSync('ps', ['-ax', '-o', 'command='], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    for (const line of out.split('\n')) {
      if (!line.includes('Google Chrome')) continue;
      if (!line.includes(CHROME_PROFILE_DIR)) continue;
      const m = line.match(/--remote-debugging-port=(\d+)/);
      if (m) return Number(m[1]);
    }
  } catch {
    // ignore
  }
  return null;
}

async function isCdpAlive(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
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

async function ensureBackgroundChrome(preferredPort) {
  const existingPort = findRunningGeminiChromePort();
  if (existingPort && await isCdpAlive(existingPort)) {
    console.log(`[chrome] Reusing isolated Gemini Chrome on port ${existingPort}`);
    return existingPort;
  }

  const port = (await isPortFree(preferredPort)) ? preferredPort : await findFreePort(preferredPort + 1);
  console.log(`[chrome] Launching isolated background Chrome on port ${port} (profile: ${CHROME_PROFILE_DIR})`);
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
    throw new Error(`Failed to launch background Chrome: ${res.stderr || res.stdout}`);
  }

  for (let i = 0; i < 40; i++) {
    await sleep(500);
    if (await isCdpAlive(port)) {
      console.log(`[chrome] Background Chrome CDP ready on port ${port}`);
      return port;
    }
  }
  throw new Error(`Timed out waiting for Chrome CDP on port ${port}`);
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

async function openNewGeminiTab(port) {
  let res = await fetch(`http://127.0.0.1:${port}/json/new?https://gemini.google.com/app`, { method: 'PUT' });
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

async function waitForGeminiReady(cdp) {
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
      throw new Error(`LOGIN_REQUIRED: Please log in to Gemini in the isolated background Chrome window (${state.url})`);
    }
    if (state?.status === 'CAPTCHA') {
      throw new Error('CAPTCHA_DETECTED: Please complete verification in the isolated background Chrome window');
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
    return !![...document.querySelectorAll('button')].find(b => {
      const r = b.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const aria = b.getAttribute('aria-label') || '';
      return /Deselect Images|取消选择图片/i.test(aria);
    });
  })()`);

  if (!(await hasImagesChip())) {
    const uploadOpened = await cdp.eval(`(() => {
      const b = document.querySelector('button[aria-label*="Upload"], button[aria-label*="工具"]');
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!uploadOpened) throw new Error('Upload & tools button not found');
    await sleep(700);

    const findVisibleItem = async (regexSource) => await cdp.eval(`(() => {
      const re = new RegExp(${JSON.stringify(regexSource)}, 'i');
      const items = [...document.querySelectorAll('gem-menu-item, [role="menuitem"], [role="menuitemcheckbox"], button')];
      const el = items.find(e => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && re.test((e.innerText || '').trim());
      });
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

  // 2. Select target aspect ratio (e.g., 16:9)
  const checkAspectActive = async () => await cdp.eval(`(() => {
    const target = ${JSON.stringify(aspect)};
    return !![...document.querySelectorAll('button')].find(b => {
      const r = b.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const text = (b.innerText || '').trim();
      const aria = b.getAttribute('aria-label') || '';
      return text.includes(target) || aria.includes(target);
    });
  })()`);

  if (!(await checkAspectActive())) {
    const arBtn = await cdp.eval(`(() => {
      const b = [...document.querySelectorAll('button')].find(x => {
        const r = x.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && /Aspect ratio|宽高比/i.test((x.innerText || '').trim() + ' ' + (x.getAttribute('aria-label') || ''));
      });
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (b.innerText || '').trim() };
    })()`);
    if (!arBtn) {
      throw new Error(`Aspect ratio button not found (needed ${aspect})`);
    }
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
  }
  console.log(`[aspect] Verified: ${aspect}`);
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
    const b = document.querySelector('button[aria-label*="Send"], button[aria-label*="发送"], button.send-button');
    if (!b || b.disabled) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, aria: b.getAttribute('aria-label') || '' };
  })()`);
  if (!sendBtn) throw new Error('Send button not found or disabled');
  await cdp.clickXY(sendBtn.x, sendBtn.y);
  console.log(`[send] Submitted (${sendBtn.aria || 'click'})`);
}

async function waitForImageReady(cdp, timeoutSec) {
  const start = Date.now();
  let noImageStableTicks = 0;

  while ((Date.now() - start) / 1000 < timeoutSec) {
    await sleep(3000);
    const st = await cdp.eval(`(() => {
      const bodyText = document.body?.innerText || '';
      if (/Verify you are human|I'm not a robot|unusual traffic/i.test(bodyText)) {
        return { captcha: true };
      }
      const dlBtns = [...document.querySelectorAll('button, [role="button"]')].filter(b => {
        const label = (b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '') + ' ' + (b.getAttribute('mattooltip') || '');
        return /Download full size|下载完整尺寸/i.test(label) && b.getBoundingClientRect().width > 0;
      });
      const stopBtn = document.querySelector('button[aria-label*="Stop"], button[aria-label*="停止"]');
      const creating = /Creating your image|Generating image|正在生成/i.test(bodyText);
      const imgs = [...document.querySelectorAll('generated-image img, single-image img, model-response img, img')].filter(img =>
        img.naturalWidth >= 512 && img.naturalHeight >= 300 &&
        !img.src.includes('avatar') && !img.src.includes('gstatic') &&
        img.getBoundingClientRect().width > 100
      );
      const responseText = (document.querySelector('model-response, .model-response-text')?.innerText || '').trim();
      return {
        captcha: false,
        dlCount: dlBtns.length,
        hasStop: !!stopBtn,
        creating,
        imgDims: imgs.map(i => i.naturalWidth + 'x' + i.naturalHeight),
        responseLen: responseText.length,
        responseSnippet: responseText.slice(0, 300),
      };
    })()`);

    if (st?.captcha) {
      throw new Error('CAPTCHA_DETECTED: Please complete verification in the isolated background Chrome window');
    }

    const elapsed = Math.round((Date.now() - start) / 1000);
    if (elapsed % 15 < 3 || st.dlCount > 0) {
      console.log(`[wait ${elapsed}s] dl=${st.dlCount} stop=${st.hasStop} creating=${st.creating} imgs=${JSON.stringify(st.imgDims)}`);
    }

    if (!st.hasStop && !st.creating && (st.dlCount > 0 || st.imgDims.length > 0)) {
      await sleep(2500);
      return st;
    }

    if (elapsed > 20 && !st.hasStop && !st.creating && st.dlCount === 0 && st.imgDims.length === 0 && st.responseLen > 30) {
      noImageStableTicks++;
      if (noImageStableTicks >= 3) {
        throw new Error(`Model finished without producing an image. Response snippet: ${st.responseSnippet}`);
      }
    } else {
      noImageStableTicks = 0;
    }
  }
  throw new Error(`Timed out after ${timeoutSec}s waiting for Gemini image generation`);
}

async function withDownloadLock(fn) {
  const start = Date.now();
  while (true) {
    try {
      fs.mkdirSync(DOWNLOAD_LOCK_DIR);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      // Clear stale lock older than 90s
      try {
        const stat = fs.statSync(DOWNLOAD_LOCK_DIR);
        if (Date.now() - stat.mtimeMs > 90_000) {
          fs.rmSync(DOWNLOAD_LOCK_DIR, { recursive: true, force: true });
          continue;
        }
      } catch {
        // ignore
      }
      if (Date.now() - start > 90_000) {
        throw new Error('Timed out waiting for download lock');
      }
      await sleep(300);
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(DOWNLOAD_LOCK_DIR, { recursive: true, force: true });
  }
}

async function downloadFullSizeImage(cdp, dlDir) {
  return await withDownloadLock(async () => {
    try {
      await cdp.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: dlDir,
        eventsEnabled: true,
      });
    } catch {
      await cdp.send('Page.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: dlDir,
      });
    }

    // Hover generated image to reveal action bar
    const imgRect = await cdp.eval(`(() => {
      const imgs = [...document.querySelectorAll('generated-image img, single-image img, model-response img, img')].filter(img =>
        img.naturalWidth >= 512 && img.naturalHeight >= 300 && img.getBoundingClientRect().width > 100
      );
      const img = imgs[imgs.length - 1];
      if (!img) return null;
      img.scrollIntoView({ block: 'center' });
      const r = img.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (imgRect) {
      await cdp.hoverXY(imgRect.x, imgRect.y);
      await sleep(600);
    }

    const before = new Set(fs.readdirSync(dlDir));
    const dlClicked = await cdp.eval(`(() => {
      const all = [...document.querySelectorAll('button, [role="button"]')].filter(b => {
        const label = (b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '') + ' ' + (b.getAttribute('mattooltip') || '');
        return /Download full size|下载完整尺寸/i.test(label);
      });
      const visible = all.filter(b => b.getBoundingClientRect().width > 0);
      const btn = (visible.length ? visible : all).at(-1);
      if (!btn) return null;
      btn.click();
      return btn.getAttribute('aria-label') || 'clicked';
    })()`);
    if (!dlClicked) {
      throw new Error('Download full size image button not found');
    }
    console.log(`[download] Triggered: ${dlClicked}`);

    const start = Date.now();
    while (Date.now() - start < 60_000) {
      await sleep(600);
      const all = fs.readdirSync(dlDir).filter((f) => !before.has(f) && !f.startsWith('.'));
      if (all.some((f) => f.endsWith('.crdownload') || f.endsWith('.tmp'))) continue;
      if (all.length > 0) {
        const fp = path.join(dlDir, all.sort().at(-1));
        const s1 = fs.statSync(fp).size;
        await sleep(500);
        const s2 = fs.statSync(fp).size;
        if (s2 > 20_000 && s1 === s2) {
          console.log(`[download] Completed: ${path.basename(fp)} (${(s2 / 1024).toFixed(1)} KB)`);
          return fp;
        }
      }
    }
    throw new Error(`Download did not complete in ${dlDir}. Contents: ${JSON.stringify(fs.readdirSync(dlDir))}`);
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
    console.log('Usage: node .agents/skills/article-infographic/scripts/generate.mjs --outline-file <file>|--prompt-file <file> --output <file.webp> [--aspect 16:9] [--model auto] [--thinking highest] [--port 9333] [--dry-run]');
    return;
  }
  if (!opts.dryRun && !opts.output) {
    throw new Error('--output <path.webp> is required (unless --dry-run)');
  }

  const promptText = resolvePromptText(opts);
  const port = await ensureBackgroundChrome(opts.port);
  const tab = await openNewGeminiTab(port);
  const cdp = new CDPClient(tab.webSocketDebuggerUrl);
  const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-infographic-'));

  try {
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: 'https://gemini.google.com/app' });
    await waitForGeminiReady(cdp);

    // 1. Lock highest model + highest thinking level BEFORE selecting tools
    const mode1 = await ensureHighestModelAndThinking(cdp, {
      preferredModel: opts.model,
      preferredThinking: opts.thinking,
    });

    // 2. Select Create image tool + target aspect ratio (16:9)
    await ensureCreateImageAndAspect(cdp, opts.aspect);

    // 3. Re-verify highest model + highest thinking level RIGHT BEFORE sending
    const mode2 = await ensureHighestModelAndThinking(cdp, {
      preferredModel: opts.model,
      preferredThinking: opts.thinking,
    });

    // 3b. Final toolbar assertion: Images tool + aspect ratio still intact after menu interactions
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
    if (!toolbar.hasImages || !toolbar.hasAspect) {
      throw new Error(`PRE_SEND_ASSERTION_FAILED: ${JSON.stringify(toolbar)}`);
    }

    if (opts.dryRun) {
      console.log(`DRY_RUN_OK mode="${toolbar.modeAria}" aspect="${opts.aspect}" images=${toolbar.hasImages} promptChars=${promptText.length} (initial="${mode1.aria}")`);
      return;
    }

    // 4. Insert prompt and submit
    await insertPromptAndSend(cdp, promptText);

    // 5. Wait for generation, download full-size image, convert to WebP
    await waitForImageReady(cdp, opts.timeout);
    const downloaded = await downloadFullSizeImage(cdp, dlDir);
    const { absOut, dims, bytes } = await convertToWebp(downloaded, opts.output, opts.quality);
    console.log(`IMAGE_OK ${absOut} ${dims} ${(bytes / 1024).toFixed(1)}KB mode="${mode2.aria}"`);
  } finally {
    cdp.close();
    if (!opts.keepTab) {
      await closeTab(port, tab.id);
    }
    fs.rmSync(dlDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`[ERROR] ${err.message || err}`);
  process.exit(1);
});
