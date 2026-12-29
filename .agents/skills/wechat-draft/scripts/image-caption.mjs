/**
 * Shared concise image caption utilities for WeChat MP (`wechat-draft`) and
 * Zhihu (`zhihu-sync`).
 *
 * Design principles:
 * - Source Markdown `![alt](...)` is never modified; concise captions apply
 *   only to synced WeChat / Zhihu output.
 * - Captions below images should be brief and scannable on mobile screens:
 *   recommended 6–16 CJK chars, hard cap <= 22 CJK visual width (ASCII = 0.5,
 *   non-ASCII = 1) and <= 36 raw chars so captions render cleanly on a single
 *   centered line in both WeChat (343px @ 13px) and Zhihu (~340px @ 14px).
 * - Strip production-method phrasing (手绘信息图 / 手绘PPT / 卡通风格 / 信息图标题是).
 * - Never crudely slice mid-sentence with "…" / "...". Auto-extract only
 *   lossless structural heads (e.g. title before fullwidth colon "："); when an
 *   alt text still exceeds the cap, require semantic condensation via
 *   `captions.json` or `--captions`.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const IDEAL_CAPTION_WIDTH = 18;
export const MAX_CAPTION_WIDTH = 22;
export const MAX_CAPTION_CHARS = 36;

// Production-method wording that describes how a figure was made rather than
// what the figure conveys.
const PROCESS_NOTE_SOURCE =
  '(?:这张|一张)?\\s*(?:的\\s*)?(?:手绘(?:卡通|PPT)?(?:风格)?|卡通风格|PPT风格)\\s*(?:思维导图|信息图|脑图|插图|配图|示意图)' +
  '|(?:这张|一张)?\\s*(?:的\\s*)?(?:手绘(?:卡通|PPT)?风格|卡通风格|PPT风格)' +
  '|(?:的\\s*)?信息图标题\\s*(?:是|为|:|：)\\s*' +
  '|hand[-\\s]?drawn\\s+(?:mind[-\\s]?maps?|infographics?|slides?)(?:\\s+of)?';

const PROCESS_NOTE_GLOBAL_RE = new RegExp(PROCESS_NOTE_SOURCE, 'gi');
const PROCESS_NOTE_TEST_RE = new RegExp(PROCESS_NOTE_SOURCE, 'i');
const ELLIPSIS_END_RE = /(?:…|\.{3,})\s*$/;

// Elaborative comma lead-in where the prefix before the comma is a self-contained title.
const ELABORATIVE_COMMA_RE =
  /^([^，。；]+?)[，,]\s*(?:涵盖|包括|完整展示|展示|详解|剖析|阐明|同步呈现|全面展示)/;

export function captionVisualWidth(text) {
  let width = 0;
  for (const ch of String(text || '')) {
    width += ch.codePointAt(0) <= 0x7f ? 0.5 : 1;
  }
  return Math.round(width * 2) / 2;
}

export function cleanProcessNote(text) {
  let value = String(text || '').replace(PROCESS_NOTE_GLOBAL_RE, '');
  value = value.replace(/的\s*(?=：|:)/g, '');
  value = value.replace(/\s+/g, ' ').trim();
  value = value.replace(/^[：:，,、；;。\s]+/, '').replace(/[：:，,、；;。\s]+$/, '');
  value = value.replace(/\s*：\s*/g, '：').replace(/：{2,}/g, '：');
  return value.trim();
}

export function hasProcessNote(text) {
  return PROCESS_NOTE_TEST_RE.test(String(text || ''));
}

export function hasEllipsisTruncation(text) {
  return ELLIPSIS_END_RE.test(String(text || '').trim());
}

export function validateCaption(caption) {
  const value = String(caption || '').trim();
  const width = captionVisualWidth(value);
  const chars = value.length;
  const errors = [];
  if (!value) {
    return { ok: true, width: 0, chars: 0, errors };
  }
  if (width > MAX_CAPTION_WIDTH) {
    errors.push(`图注过长（等效字宽 ${width} > 上限 ${MAX_CAPTION_WIDTH}）`);
  }
  if (chars > MAX_CAPTION_CHARS) {
    errors.push(`图注字符过多（${chars} > 上限 ${MAX_CAPTION_CHARS}）`);
  }
  if (hasEllipsisTruncation(value)) {
    errors.push('图注包含省略号截断，应精炼为完整短语');
  }
  if (hasProcessNote(value)) {
    errors.push('图注含制作方式描述（如手绘/卡通/PPT/信息图标题等）');
  }
  return { ok: errors.length === 0, width, chars, errors };
}

export function condenseCaptionAuto(rawText) {
  const cleaned = cleanProcessNote(rawText);
  if (!cleaned) {
    return { caption: '', ok: true, method: 'empty', width: 0 };
  }

  const directCheck = validateCaption(cleaned);
  if (directCheck.ok) {
    return { caption: cleaned, ok: true, method: 'short', width: directCheck.width };
  }

  // 1. Structural title before fullwidth colon "：" or ASCII ": " (excluding ratios like 1:1 / URLs).
  const colonIdx = cleaned.search(/：|(?<!\d|https?|ftp):\s+/);
  if (colonIdx > 0) {
    const head = cleaned.slice(0, colonIdx).trim().replace(/[：:，,、；;。\s]+$/, '');
    const headCheck = validateCaption(head);
    if (headCheck.ok && headCheck.width >= 3) {
      return { caption: head, ok: true, method: 'colon-head', width: headCheck.width };
    }
  }

  // 2. Structural title before em-dash "——".
  const dashIdx = cleaned.indexOf('——');
  if (dashIdx > 0) {
    const head = cleaned.slice(0, dashIdx).trim().replace(/[：:，,、；;。\s]+$/, '');
    const headCheck = validateCaption(head);
    if (headCheck.ok && headCheck.width >= 3) {
      return { caption: head, ok: true, method: 'dash-head', width: headCheck.width };
    }
  }

  // 3. Self-contained title before elaborative "，涵盖/包括/展示/详解/剖析/阐明..." suffix.
  const commaMatch = cleaned.match(ELABORATIVE_COMMA_RE);
  if (commaMatch) {
    const head = commaMatch[1].trim().replace(/[：:，,、；;。\s]+$/, '');
    const headCheck = validateCaption(head);
    if (headCheck.ok && headCheck.width >= 4) {
      return { caption: head, ok: true, method: 'comma-head', width: headCheck.width };
    }
  }

  return {
    caption: cleaned,
    ok: false,
    method: 'needs-condense',
    width: captionVisualWidth(cleaned),
  };
}

export function normalizeImageHrefKey(href) {
  let s = String(href || '').trim().replace(/^<|>$/g, '');
  const quoted = s.match(/^(\S+)\s+["'][^"']*["']$/);
  if (quoted) s = quoted[1];
  try {
    s = decodeURI(s);
  } catch {
    // keep raw string if malformed percent-encoding
  }
  return s.replace(/^\.\//, '');
}

/**
 * Load and merge caption override JSON files in priority order (first wins).
 * Each file maps image href / basename / `#index` / exact raw alt -> concise caption (or "" to omit).
 */
export function loadCaptionOverrides(candidatePaths = []) {
  const merged = {};
  const loadedFrom = [];
  // Iterate in reverse so earlier paths have higher precedence.
  for (let i = candidatePaths.length - 1; i >= 0; i -= 1) {
    const p = candidatePaths[i];
    if (!p || !existsSync(p)) continue;
    const raw = readFileSync(p, 'utf8');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Invalid captions JSON (${p}): ${err.message}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`captions JSON must be an object mapping image key -> concise caption (${p})`);
    }
    for (const [k, v] of Object.entries(parsed)) {
      if (k.startsWith('_')) continue;
      if (typeof v !== 'string') {
        throw new Error(`Caption value for "${k}" in ${p} must be a string`);
      }
      merged[k] = v;
    }
    loadedFrom.unshift(p);
  }
  return { map: merged, loadedFrom };
}

export function lookupCaptionOverride(overrideMap, { href, rawAlt, index, basenameCounts }) {
  if (!overrideMap || typeof overrideMap !== 'object') return undefined;
  const rawHref = String(href || '').trim();
  const normHref = normalizeImageHrefKey(rawHref);
  const candidates = [rawHref, normHref];
  if (normHref && !normHref.startsWith('./')) candidates.push(`./${normHref}`);
  const base = normHref ? path.basename(normHref) : '';
  if (base && (!basenameCounts || (basenameCounts.get(base) || 0) <= 1)) {
    candidates.push(base);
  }
  if (typeof index === 'number' && index >= 1) {
    candidates.push(`#${index}`);
  }
  if (rawAlt) {
    candidates.push(String(rawAlt).trim());
  }
  for (const key of candidates) {
    if (key && Object.prototype.hasOwnProperty.call(overrideMap, key)) {
      return overrideMap[key];
    }
  }
  return undefined;
}

export function resolveImageCaption({
  href,
  rawAlt = '',
  rawTitle = '',
  index = 0,
  overrides = null,
  basenameCounts = null,
}) {
  const normHref = normalizeImageHrefKey(href);
  const override = lookupCaptionOverride(overrides, {
    href,
    rawAlt,
    index,
    basenameCounts,
  });

  if (override !== undefined) {
    const cleaned = cleanProcessNote(override);
    const validation = validateCaption(cleaned);
    return {
      href: normHref,
      rawAlt: String(rawAlt || ''),
      caption: cleaned,
      source: 'override',
      validation,
    };
  }

  const rawText = String(rawAlt || rawTitle || '');
  const auto = condenseCaptionAuto(rawText);
  const validation = validateCaption(auto.caption);
  return {
    href: normHref,
    rawAlt: rawText,
    caption: auto.caption,
    source: auto.method,
    validation,
  };
}

export function formatCaptionTodoReport(issues, captionsJsonPath) {
  const lines = [
    `CAPTION_TOO_LONG: ${issues.length} 张图片的图注不符合精简规范（建议 6~16 字，硬上限 <= ${MAX_CAPTION_WIDTH} 等效汉字宽且 <= ${MAX_CAPTION_CHARS} 字符，禁止省略号截断与制作方式措辞）：`,
  ];
  const skeleton = {};
  for (const item of issues) {
    const key = item.href || `#${item.index}`;
    const reasons = item.validation.errors.join('；');
    lines.push(
      `  - [#${item.index}] ${key} | 当前=${item.caption} (${item.validation.width}字宽/${item.validation.chars}字符) | ${reasons}`,
    );
    skeleton[key] = '<请填写6~16字精简图题，或留空""省略图注>';
  }
  lines.push('');
  lines.push(
    `请在 ${captionsJsonPath}（或通过 --captions <json>）写入精简图注映射后重试（源 Markdown 保持原样）：`,
  );
  lines.push(JSON.stringify(skeleton, null, 2));
  return lines.join('\n');
}
