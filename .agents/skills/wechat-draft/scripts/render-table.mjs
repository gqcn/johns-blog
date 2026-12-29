#!/usr/bin/env node
/**
 * Render HTML tables into crisp Retina PNG images with smart anti-squeeze
 * column allocation so WeChat articles display tables cleanly on mobile
 * and desktop screens.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';

// Bump whenever table typography, styling, or column-allocation rules change
// so cached table PNGs are automatically redrawn.
export const TABLE_RENDERER_VERSION = 'table-chrome-v3';

const SHOT_PAD_X = 14;
const SHOT_PAD_Y = 12;
const BATCH_GAP_Y = 40;
const MAX_BATCH_HEIGHT = 4800;

function chromeBinary() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  const found = candidates.find((item) => existsSync(item));
  if (!found) throw new Error('找不到 Chrome，无法将表格渲染为图片');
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

function tableCss() {
  return `
*, *::before, *::after {
  box-sizing: border-box;
}
html, body {
  margin: 0;
  padding: 0;
  background: #ffffff;
  color: #172b4d;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
.wx-table-shot {
  display: inline-block;
  padding: ${SHOT_PAD_Y}px ${SHOT_PAD_X}px;
  background: #ffffff;
}
.wx-table-card {
  border-radius: 10px;
  border: 1px solid #d9e2ec;
  background: #ffffff;
  box-shadow: 0 2px 10px rgba(23, 43, 77, 0.06);
  overflow: hidden;
}
.wx-table-card::before {
  content: '';
  display: block;
  height: 3px;
  background: linear-gradient(90deg, #2F80ED 0%, #5298F5 100%);
}
table.wx-table {
  border-collapse: collapse;
  border-spacing: 0;
  margin: 0;
  padding: 0;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Apple Color Emoji', 'Segoe UI Emoji', sans-serif;
  font-size: 15px;
  line-height: 1.65;
  color: #172b4d;
  font-variant-numeric: tabular-nums;
  background: #ffffff;
}
table.wx-table.wx-dense {
  font-size: 14.5px;
  line-height: 1.6;
}
table.wx-table th,
table.wx-table td {
  margin: 0;
  padding: 12px 16px;
  text-align: left;
  vertical-align: top;
  border: 0;
  border-right: 1px solid #edf2f7;
  border-bottom: 1px solid #e6ecf3;
  overflow-wrap: break-word;
  word-break: normal;
  text-wrap: pretty;
}
table.wx-table.wx-dense th,
table.wx-table.wx-dense td {
  padding: 10px 13px;
}
table.wx-table.wx-valign-mid tbody td,
table.wx-table.wx-valign-mid tbody th {
  vertical-align: middle;
}
table.wx-table thead th,
table.wx-table tr.wx-header-row > th {
  background: linear-gradient(180deg, #f5f9ff 0%, #eaf2fd 100%);
  color: #0f2544;
  font-weight: 600;
  line-height: 1.45;
  vertical-align: middle;
  padding-top: 13px;
  padding-bottom: 13px;
  border-bottom: 1.5px solid #c6d7ee;
  border-right: 1px solid #dde7f4;
  text-wrap: balance;
}
table.wx-table.wx-dense thead th,
table.wx-table.wx-dense tr.wx-header-row > th {
  padding-top: 11px;
  padding-bottom: 11px;
}
table.wx-table.wx-zebra tbody tr:nth-child(even) > td,
table.wx-table.wx-zebra tbody tr:nth-child(even) > th {
  background: #f8fafd;
}
table.wx-table.wx-zebra tbody tr:nth-child(odd) > td,
table.wx-table.wx-zebra tbody tr:nth-child(odd) > th {
  background: #ffffff;
}
table.wx-table td.wx-right-cell,
table.wx-table th.wx-right-cell {
  border-right: 0;
}
table.wx-table td[rowspan],
table.wx-table th[rowspan] {
  vertical-align: middle !important;
  background: #fafcff !important;
}
table.wx-table td.wx-bottom-cell,
table.wx-table th.wx-bottom-cell {
  border-bottom: 0;
}
table.wx-table strong,
table.wx-table b,
.wx-probe strong,
.wx-probe b {
  font-weight: 600;
  color: #0f2544;
}
table.wx-table em,
table.wx-table i,
.wx-probe em,
.wx-probe i {
  font-style: italic;
}
table.wx-table code,
table.wx-table .wx-code,
.wx-probe code,
.wx-probe .wx-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace;
  font-size: 0.87em;
  color: #c7254e;
  background: #f3f5f8;
  border: 1px solid #e4e9f0;
  padding: 1px 5px;
  border-radius: 4px;
  margin: 0 1px;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.4;
}
table.wx-table thead th code,
table.wx-table thead th .wx-code,
table.wx-table tr.wx-header-row > th code,
table.wx-table tr.wx-header-row > th .wx-code {
  background: rgba(255, 255, 255, 0.86);
  border-color: #d0def0;
}
table.wx-table a,
table.wx-table .wx-link,
.wx-probe a,
.wx-probe .wx-link {
  color: #2F80ED;
  text-decoration: none;
  border-bottom: 1px solid rgba(47, 128, 237, 0.35);
}
table.wx-table del {
  color: #777E90;
}
table.wx-table p {
  margin: 0 0 6px;
}
table.wx-table p:last-child {
  margin-bottom: 0;
}
table.wx-table ul,
table.wx-table ol {
  margin: 0;
  padding-left: 1.25em;
}
table.wx-table li {
  margin: 0 0 4px;
}
table.wx-table li:last-child {
  margin-bottom: 0;
}
table.wx-table .wx-br {
  display: block;
  height: 6px;
}
table.wx-table .wx-nowrap,
table.wx-table .wx-code-nowrap {
  white-space: nowrap;
}
table.wx-table .wx-tight-break {
  overflow-wrap: anywhere !important;
  word-break: break-word !important;
}
table.wx-table img {
  display: block;
  max-width: 100%;
  height: auto;
  border-radius: 4px;
  margin: 4px 0;
}
.wx-probe {
  position: fixed;
  left: -99999px;
  top: 0;
  visibility: hidden;
  pointer-events: none;
  display: inline-block;
  white-space: nowrap;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Apple Color Emoji', 'Segoe UI Emoji', sans-serif;
  font-variant-numeric: tabular-nums;
}
`;
}

// Client-side layout solver run inside headless Chrome with real macOS font metrics.
function layoutSolverScript() {
  return `
(function () {
  function visualChars(text) {
    let n = 0;
    for (const ch of String(text || '').trim()) {
      const cp = ch.codePointAt(0);
      if (cp > 0x2e7f) n += 1;
      else if (/\\s/.test(ch)) n += 0.35;
      else n += 0.56;
    }
    return n;
  }

  function normalizeTable(table) {
    table.classList.add('wx-table');
    // Remove inline width/border/style attributes from raw HTML tables so our theme governs cleanly.
    table.removeAttribute('width');
    table.removeAttribute('border');
    table.removeAttribute('cellpadding');
    table.removeAttribute('cellspacing');
    table.style.width = '';

    // If a raw HTML table has no <thead> and its first row consists solely of <th>, promote it.
    if (!table.tHead) {
      const firstRow = table.querySelector('tr');
      if (firstRow && firstRow.children.length > 0 && Array.from(firstRow.children).every((c) => c.tagName === 'TH')) {
        const thead = document.createElement('thead');
        thead.appendChild(firstRow);
        table.insertBefore(thead, table.firstChild);
      }
    }

    // Clean empty spacer paragraphs (e.g. <p><br/></p>) commonly used in hand-written HTML tables.
    for (const p of Array.from(table.querySelectorAll('td p, th p'))) {
      const hasMedia = p.querySelector('img, svg');
      const txt = (p.textContent || '').replace(/[\\u00a0\\u200b\\s]+/g, '');
      if (!hasMedia && !txt) {
        p.remove();
      }
    }

    // Replace <br> sequences with a clean block spacer so multi-point cells have crisp vertical rhythm.
    for (const cell of Array.from(table.querySelectorAll('th, td'))) {
      cell.removeAttribute('width');
      const brs = Array.from(cell.querySelectorAll('br'));
      for (const br of brs) {
        if (!br.parentNode) continue;
        // Collapse consecutive <br> nodes into one crisp spacer.
        let next = br.nextSibling;
        while (next && ((next.nodeType === 3 && !next.textContent.trim()) || next.nodeName === 'BR')) {
          const after = next.nextSibling;
          if (next.nodeName === 'BR') next.remove();
          next = after;
        }
        const spacer = document.createElement('span');
        spacer.className = 'wx-br';
        br.replaceWith(spacer);
      }
      // Trim leading/trailing spacers.
      while (cell.firstChild && cell.firstChild.nodeType === 1 && cell.firstChild.classList.contains('wx-br')) {
        cell.firstChild.remove();
      }
      while (cell.lastChild && cell.lastChild.nodeType === 1 && cell.lastChild.classList.contains('wx-br')) {
        cell.lastChild.remove();
      }
    }
  }

  function buildGrid(table) {
    const rows = Array.from(table.querySelectorAll('tr'));
    const occupied = [];
    const cells = [];
    let numCols = 0;
    let hasRowSpan = false;

    rows.forEach((tr, r) => {
      if (!occupied[r]) occupied[r] = [];
      let c = 0;
      const inThead = !!tr.closest('thead');
      for (const cell of Array.from(tr.children)) {
        if (cell.tagName !== 'TD' && cell.tagName !== 'TH') continue;
        while (occupied[r][c]) c += 1;
        const cs = Math.max(1, parseInt(cell.getAttribute('colspan') || '1', 10) || 1);
        const rs = Math.max(1, parseInt(cell.getAttribute('rowspan') || '1', 10) || 1);
        if (rs > 1) hasRowSpan = true;
        for (let dr = 0; dr < rs; dr += 1) {
          if (!occupied[r + dr]) occupied[r + dr] = [];
          for (let dc = 0; dc < cs; dc += 1) {
            occupied[r + dr][c + dc] = true;
          }
        }
        cells.push({
          el: cell,
          row: r,
          col: c,
          colSpan: cs,
          rowSpan: rs,
          isHeader: inThead || (r === 0 && cell.tagName === 'TH'),
        });
        c += cs;
        if (c > numCols) numCols = c;
      }
    });

    // Mark cells whose right/bottom edge touches the table's outer edge (handles rowspan/colspan cleanly).
    const totalRows = rows.length;
    for (const item of cells) {
      if (item.col + item.colSpan >= numCols) {
        item.el.classList.add('wx-right-cell');
      }
      if (item.row + item.rowSpan >= totalRows) {
        item.el.classList.add('wx-bottom-cell');
      }
    }
    return { rows, cells, numCols, hasRowSpan };
  }

  function createProbe() {
    const probe = document.createElement('div');
    probe.className = 'wx-probe';
    document.body.appendChild(probe);
    return probe;
  }

  function measureFragment(probe, html, isHeader, dense) {
    probe.style.fontSize = dense ? '14.5px' : '15px';
    probe.style.fontWeight = isHeader ? '600' : '400';
    probe.innerHTML = html;
    return Math.ceil(probe.getBoundingClientRect().width);
  }

  function measureCellSegments(probe, cell, isHeader, dense) {
    // Split cell HTML by .wx-br spacers or block <p>/<li> tags so multi-line cells
    // measure each line's true natural width instead of concatenating all bullets on one line.
    const clone = cell.cloneNode(true);
    for (const el of Array.from(clone.querySelectorAll('.wx-br'))) {
      el.replaceWith(document.createTextNode('\\n'));
    }
    for (const blk of Array.from(clone.querySelectorAll('p, li, div'))) {
      blk.insertAdjacentText('beforebegin', '\\n');
      blk.insertAdjacentText('afterend', '\\n');
    }
    const rawHtml = clone.innerHTML;
    const parts = rawHtml.split(/\\n+/).map((s) => s.trim()).filter(Boolean);
    const widths = [];
    for (const part of parts.length ? parts : [cell.innerHTML]) {
      widths.push(measureFragment(probe, part, isHeader, dense));
    }
    return widths;
  }

  function measureMinAtom(probe, cell, isHeader, dense) {
    let widest = 0;
    // Honor author's explicit nowrap hints up to a sensible cap (220px).
    for (const nw of Array.from(cell.querySelectorAll('.wx-nowrap'))) {
      const w = measureFragment(probe, nw.outerHTML, isHeader, dense);
      if (w <= 220) {
        if (w > widest) widest = w;
      } else {
        nw.classList.remove('wx-nowrap');
      }
    }
    // Keep short inline code tokens intact (up to 190px).
    for (const code of Array.from(cell.querySelectorAll('code, .wx-code'))) {
      const w = measureFragment(probe, code.outerHTML, isHeader, dense);
      if (w <= 190 && w > widest) widest = w;
    }
    // Keep single ASCII words intact (up to 160px) so English terms do not split mid-word.
    const text = cell.textContent || '';
    const words = text.match(/[A-Za-z0-9_./:-]{3,}/g) || [];
    for (const word of words) {
      if (word.length > 26) continue;
      const w = measureFragment(probe, word, isHeader, dense);
      if (w <= 160 && w > widest) widest = w;
    }
    return widest;
  }

  function percentile(values, p) {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
    return sorted[idx];
  }

  function applyShortCodeNowrap(table, probe, dense, padX) {
    for (const cell of Array.from(table.querySelectorAll('th, td'))) {
      const isHeader = !!cell.closest('thead') || cell.tagName === 'TH';
      const innerMax = Math.max(40, cell.clientWidth - padX);
      for (const code of Array.from(cell.querySelectorAll('code, .wx-code'))) {
        const w = measureFragment(probe, code.outerHTML, isHeader, dense);
        if (w <= 155 && w <= innerMax * 0.85) {
          code.classList.add('wx-code-nowrap');
        }
      }
    }
  }

  function solveTable(wrap, probe) {
    const table = wrap.querySelector('table');
    if (!table) return null;
    normalizeTable(table);
    const { cells, numCols, hasRowSpan } = buildGrid(table);
    if (numCols === 0) return null;

    const dense = numCols >= 6;
    if (dense) table.classList.add('wx-dense');
    if (!hasRowSpan) table.classList.add('wx-zebra');

    const padX = dense ? 26 : 32;
    const stats = Array.from({ length: numCols }, () => ({
      headerNat: 0,
      bodyNats: [],
      maxNat: 0,
      minAtom: 0,
      maxChars: 0,
      charsList: [],
      hasImg: false,
      hasNowrap: false,
    }));

    for (const item of cells) {
      if (item.colSpan !== 1) continue;
      const st = stats[item.col];
      const segWidths = measureCellSegments(probe, item.el, item.isHeader, dense);
      const cellMax = Math.max(0, ...segWidths) + padX + 4;
      const atomW = measureMinAtom(probe, item.el, item.isHeader, dense);
      if (atomW > 0) st.minAtom = Math.max(st.minAtom, atomW + padX + 4);
      if (item.el.querySelector('img')) st.hasImg = true;
      if (item.el.querySelector('.wx-nowrap')) st.hasNowrap = true;

      if (item.isHeader) {
        st.headerNat = Math.max(st.headerNat, cellMax);
      } else {
        for (const w of segWidths) st.bodyNats.push(w + padX + 4);
        const vc = visualChars(item.el.textContent || '');
        st.maxChars = Math.max(st.maxChars, vc);
        if (vc > 0) st.charsList.push(vc);
      }
      st.maxNat = Math.max(st.maxNat, cellMax);
    }

    // Compute [minW, idealW, maxW] for every column.
    const factor =
      numCols <= 2 ? 48 :
      numCols === 3 ? 42 :
      numCols === 4 ? 38 :
      numCols === 5 ? 36 :
      numCols === 6 ? 35 : 36;
    const colCap =
      numCols <= 2 ? 640 :
      numCols === 3 ? 460 :
      numCols === 4 ? 440 :
      numCols === 5 ? 340 :
      numCols === 6 ? 290 : 250;

    const minW = [];
    const idealW = [];
    const maxW = [];
    const isShortCol = [];

    for (let j = 0; j < numCols; j += 1) {
      const st = stats[j];
      const maxNat = Math.max(60, st.maxNat);
      const p85Nat = st.bodyNats.length ? Math.max(st.headerNat, percentile(st.bodyNats, 0.85)) : maxNat;

      // Archetype A: Short label / badge / metric column -> keep completely unwrapped, no waste.
      if (!st.hasImg && maxNat <= 195 && st.maxChars <= 14) {
        const w = Math.max(64, maxNat);
        minW.push(w);
        idealW.push(w);
        maxW.push(w + 10);
        isShortCol.push(true);
        continue;
      }

      isShortCol.push(false);
      // Header comfort floor: short headers stay on 1 line, long headers at most 2 clean lines.
      const headerFloor =
        st.headerNat <= 178
          ? st.headerNat
          : Math.min(205, Math.ceil(st.headerNat * 0.56) + Math.ceil(padX * 0.5));

      // Anti-squeeze reading floor based on content volume and column count.
      let readFloor;
      if (st.hasImg) {
        readFloor = numCols <= 2 ? 460 : 320;
      } else if (st.maxChars >= 65) {
        readFloor = numCols <= 3 ? 280 : numCols === 4 ? 235 : 190;
      } else if (st.maxChars >= 24) {
        readFloor = numCols <= 3 ? 215 : numCols === 4 ? 190 : 175;
      } else {
        readFloor = Math.min(maxNat, numCols <= 4 ? 160 : 145);
      }

      const colMin = Math.min(maxNat, Math.max(76, headerFloor, st.minAtom, readFloor));
      let colIdeal;
      const singleLineThreshold = numCols <= 3 ? 340 : numCols === 4 ? 270 : 215;
      if (!st.hasImg && maxNat <= singleLineThreshold) {
        colIdeal = Math.max(colMin, maxNat);
      } else if (st.hasImg) {
        colIdeal = Math.max(colMin, numCols <= 2 ? 560 : 380);
      } else {
        const loadChars = Math.max(st.maxChars, (p85Nat - padX) / 15);
        const rawIdeal = Math.round(padX + Math.pow(Math.max(loadChars, 8), 0.45) * factor);
        // Never dip below singleLineThreshold once maxNat crosses it, so a slightly
        // longer column never gets narrower than a shorter neighbor.
        colIdeal = Math.min(
          maxNat,
          Math.max(colMin, Math.min(Math.max(rawIdeal, singleLineThreshold), colCap)),
        );
      }
      const colMax = Math.max(colIdeal, Math.min(maxNat, colCap + 100));

      minW.push(Math.ceil(colMin));
      idealW.push(Math.ceil(colIdeal));
      maxW.push(Math.ceil(colMax));
    }

    const sumMin = minW.reduce((a, b) => a + b, 0);
    const sumIdeal = idealW.reduce((a, b) => a + b, 0);
    const sumMax = maxW.reduce((a, b) => a + b, 0);

    const W_MIN = 640;
    const softMax =
      numCols <= 2 ? 780 :
      numCols === 3 ? 980 :
      numCols === 4 ? 1160 :
      numCols === 5 ? 1280 :
      numCols === 6 ? 1380 :
      Math.min(1840, 1460 + (numCols - 7) * 160);

    const W = Math.max(W_MIN, sumMin, Math.min(sumIdeal, softMax));
    let colWidths = idealW.slice();

    if (W < sumIdeal && sumIdeal > sumMin) {
      const ratio = (W - sumMin) / (sumIdeal - sumMin);
      colWidths = minW.map((mn, j) => mn + (idealW[j] - mn) * ratio);
    } else if (W > sumIdeal) {
      let extra = W - sumIdeal;
      // Pass 1: give extra space to columns that can still unfold toward maxW.
      const grows = maxW.map((mx, j) => Math.max(0, mx - idealW[j]));
      const sumGrows = grows.reduce((a, b) => a + b, 0);
      if (sumGrows > 0) {
        const used = Math.min(extra, sumGrows);
        for (let j = 0; j < numCols; j += 1) {
          colWidths[j] += (grows[j] / sumGrows) * used;
        }
        extra -= used;
      }
      // Pass 2: if table is still narrower than W_MIN, expand non-tiny columns proportionally.
      if (extra > 0.5) {
        const weights = colWidths.map((w, j) => {
          if (stats[j].maxNat <= 82) return 0.12; // keep tiny badge/code columns tidy (e.g. ✅ / Xid)
          if (isShortCol[j]) return 0.55;
          return Math.max(1, w / 100);
        });
        const sumWeights = weights.reduce((a, b) => a + b, 0);
        for (let j = 0; j < numCols; j += 1) {
          colWidths[j] += (weights[j] / sumWeights) * extra;
        }
      }
    }

    // Round to exact integer widths summing to W.
    colWidths = colWidths.map((w) => Math.max(56, Math.round(w)));
    const diff = W - colWidths.reduce((a, b) => a + b, 0);
    if (diff !== 0) {
      let widestIdx = 0;
      for (let j = 1; j < numCols; j += 1) {
        if (colWidths[j] > colWidths[widestIdx]) widestIdx = j;
      }
      colWidths[widestIdx] = Math.max(56, colWidths[widestIdx] + diff);
    }

    // Apply colgroup and exact table width.
    const oldCg = table.querySelector('colgroup');
    if (oldCg) oldCg.remove();
    const cg = document.createElement('colgroup');
    for (const w of colWidths) {
      const col = document.createElement('col');
      col.style.width = w + 'px';
      cg.appendChild(col);
    }
    table.insertBefore(cg, table.firstChild);
    table.style.width = W + 'px';
    table.style.tableLayout = 'fixed';
    const card = wrap.querySelector('.wx-table-card');
    if (card) card.style.width = (W + 2) + 'px';

    // Keep short inline code pills unbroken so badges never tear across two lines.
    applyShortCodeNowrap(table, probe, dense, padX);

    // Post-reflow safety: prevent any long unbreakable string from overflowing its cell.
    for (const item of cells) {
      if (item.el.scrollWidth > item.el.clientWidth + 2) {
        item.el.classList.add('wx-tight-break');
      }
    }

    // Choose vertical alignment: middle for concise 1-2 line tables, top for dense prose tables.
    const bodyRows = Array.from(table.querySelectorAll('tbody tr'));
    const heights = bodyRows.map((tr) => tr.getBoundingClientRect().height).filter((h) => h > 0);
    const medianH = percentile(heights, 0.5);
    const valignMid = !hasRowSpan && medianH > 0 && medianH <= 76;
    if (valignMid) table.classList.add('wx-valign-mid');

    const rect = wrap.getBoundingClientRect();
    return {
      id: wrap.getAttribute('data-id'),
      tableWidth: W,
      colWidths,
      dense,
      valignMid,
      hasRowSpan,
      shotWidth: Math.ceil(rect.width),
      shotHeight: Math.ceil(rect.height),
    };
  }

  window.__wxApplySolvedLayout = function (wrap, layout) {
    const table = wrap.querySelector('table');
    if (!table || !layout) return;
    normalizeTable(table);
    buildGrid(table);
    if (layout.dense) table.classList.add('wx-dense');
    if (!layout.hasRowSpan) table.classList.add('wx-zebra');
    if (layout.valignMid) table.classList.add('wx-valign-mid');

    const padX = layout.dense ? 26 : 32;
    const probe = createProbe();
    // Clear overly long nowrap hints identically to pass 1.
    for (const cell of Array.from(table.querySelectorAll('th, td'))) {
      const isHeader = !!cell.closest('thead') || cell.tagName === 'TH';
      for (const nw of Array.from(cell.querySelectorAll('.wx-nowrap'))) {
        const w = measureFragment(probe, nw.outerHTML, isHeader, layout.dense);
        if (w > 220) nw.classList.remove('wx-nowrap');
      }
    }

    const oldCg = table.querySelector('colgroup');
    if (oldCg) oldCg.remove();
    const cg = document.createElement('colgroup');
    for (const w of layout.colWidths) {
      const col = document.createElement('col');
      col.style.width = w + 'px';
      cg.appendChild(col);
    }
    table.insertBefore(cg, table.firstChild);
    table.style.width = layout.tableWidth + 'px';
    table.style.tableLayout = 'fixed';
    const card = wrap.querySelector('.wx-table-card');
    if (card) card.style.width = (layout.tableWidth + 2) + 'px';

    applyShortCodeNowrap(table, probe, layout.dense, padX);
    probe.remove();

    for (const cell of Array.from(table.querySelectorAll('th, td'))) {
      if (cell.scrollWidth > cell.clientWidth + 2) {
        cell.classList.add('wx-tight-break');
      }
    }
  };

  window.__wxSolveAllTables = function () {
    const probe = createProbe();
    const wraps = Array.from(document.querySelectorAll('.wx-table-shot'));
    const results = [];
    for (const wrap of wraps) {
      const res = solveTable(wrap, probe);
      if (res) results.push(res);
    }
    probe.remove();
    document.documentElement.setAttribute('data-layouts', JSON.stringify(results));
  };
})();
`;
}

function measurePageHtml(items) {
  const blocks = items
    .map(
      (item) =>
        `<div class="wx-table-shot" data-id="${item.id}"><div class="wx-table-card">${item.html}</div></div>`,
    )
    .join('\n');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${tableCss()}
body { width: 3200px; }
.wx-table-shot { display: block; width: max-content; margin-bottom: 24px; }
</style></head><body>${blocks}
<script>${layoutSolverScript()}</script>
<script>
Promise.all(Array.from(document.images).map((img) => img.complete ? Promise.resolve() : new Promise((r) => { img.onload = img.onerror = r; })))
  .then(() => {
    window.__wxSolveAllTables();
  });
</script></body></html>`;
}

function batchShotHtml(batchItems, pageW, pageH) {
  const blocks = batchItems
    .map(
      (item) =>
        `<div class="wx-table-shot" data-id="${item.id}" style="position:absolute;left:0;top:${item.top}px;"><div class="wx-table-card">${item.html}</div></div>`,
    )
    .join('\n');
  const layoutMap = Object.fromEntries(batchItems.map((item) => [item.id, item.layout]));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${tableCss()}
html, body { position: relative; width: ${pageW}px; height: ${pageH}px; background: #ffffff; }
</style></head><body>${blocks}
<script>${layoutSolverScript()}</script>
<script>
const layouts = ${JSON.stringify(layoutMap)};
for (const wrap of Array.from(document.querySelectorAll('.wx-table-shot'))) {
  const id = wrap.getAttribute('data-id');
  window.__wxApplySolvedLayout(wrap, layouts[id]);
}
</script></body></html>`;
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
 * Render an array of tables `{ html, outPath }` into Retina PNGs.
 * Uses `cacheFile` (JSON) to skip unchanged tables across runs.
 * Returns an array of statuses ('cached' | 'ok') matching `tables`.
 */
export async function renderTablesToPngs(tables, { cacheFile }) {
  if (!tables.length) return [];

  let cache = {};
  if (cacheFile && existsSync(cacheFile)) {
    try {
      cache = JSON.parse(await readFile(cacheFile, 'utf8'));
    } catch {
      cache = {};
    }
  }

  const statuses = new Array(tables.length).fill('cached');
  const pending = [];

  for (let i = 0; i < tables.length; i += 1) {
    const item = tables[i];
    const key = path.basename(item.outPath);
    const hash = createHash('sha1')
      .update(`${TABLE_RENDERER_VERSION}\n${item.html}`)
      .digest('hex');
    if (existsSync(item.outPath) && cache[key] === hash) {
      statuses[i] = 'cached';
    } else {
      pending.push({
        id: String(i),
        index: i,
        key,
        hash,
        html: item.html,
        outPath: item.outPath,
      });
    }
  }

  if (!pending.length) return statuses;

  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const measureHtmlPath = path.join(tmpdir(), `wechat-tables-measure-${runId}.html`);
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
    if (!m) throw new Error('表格布局计算未返回尺寸');
    layouts = JSON.parse(decodeHtmlAttr(m[1]));
  } finally {
    await rm(measureHtmlPath, { force: true });
  }

  const layoutById = new Map(layouts.map((l) => [String(l.id), l]));

  // Pack pending tables into screenshot batches under MAX_BATCH_HEIGHT so Chrome
  // stays fast (1–2 launches) while never exceeding texture limits.
  const batches = [];
  let cur = [];
  let curH = 0;
  for (const item of pending) {
    const layout = layoutById.get(item.id);
    if (!layout) throw new Error(`表格 ${item.index + 1} 未获得布局结果`);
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

    const htmlPath = path.join(tmpdir(), `wechat-tables-batch-${runId}-${b}.html`);
    const shotPath = path.join(tmpdir(), `wechat-tables-batch-${runId}-${b}.png`);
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
