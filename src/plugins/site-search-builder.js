const crypto = require('crypto');
const GithubSlugger = require('github-slugger');
const {buildRuntimeSearchLexicon} = require('./search-lexicon');

let jiebaLib = null;
try {
  // eslint-disable-next-line global-require
  jiebaLib = require('@node-rs/jieba');
} catch {
  jiebaLib = null;
}

const SEARCH_SHARD_COUNT = 64;
const MAX_CODE_BLOCK_CHARS = 2500;

const HOT_KEYWORDS = [
  '千卡集群',
  'NCCL',
  'RDMA',
  'GPU虚拟化',
  'RoCEv2',
  'Volcano',
  'PD分离',
  'KV Cache',
  'AI Agent',
  'Kubernetes',
  'OpenTelemetry',
  '/dev/shm',
];

const STOPWORDS = new Set([
  // Chinese high-frequency grammatical & conversational question words
  '的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一', '一个',
  '上', '也', '很', '到', '说', '要', '去', '你', '会', '着', '没有', '看', '好',
  '自己', '这', '那', '中', '与', '及', '或', '等', '为', '对', '将', '把', '被',
  '让', '从', '向', '以', '由', '于', '而', '但', '并', '且', '如', '若', '则',
  '之', '其', '此', '可', '能', '可以', '进行', '通过', '使用', '需要', '实现',
  '支持', '如何', '怎么', '怎样', '什么', '为什么', '为何', '哪些', '是否', '能否',
  '请问', '关于', '以及', '或者', '如果', '因为', '所以', '但是', '不过', '虽然',
  '已经', '还是', '不仅', '同时', '通常', '一般', '主要', '常见', '如下', '所示',
  '我们', '他们', '它们', '这个', '那个', '这些', '那些', '其中', '之间', '之后',
  '之前', '一种', '一些', '所有', '每个', '很多', '非常', '比较', '更加', '直接',
  // English stopwords
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'for', 'on', 'with', 'as',
  'by', 'at', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'its',
  'this', 'that', 'these', 'those', 'from', 'not', 'no', 'can', 'could', 'will',
  'would', 'should', 'has', 'have', 'had', 'do', 'does', 'did', 'if', 'then',
  'else', 'when', 'where', 'which', 'who', 'what', 'why', 'how', 'all', 'any',
  'each', 'more', 'most', 'some', 'such', 'only', 'into', 'out', 'up', 'down',
  'over', 'under', 'use', 'used', 'using', 'via', 'about',
]);

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const PURE_CJK_RE = /^[\u3400-\u9fff\uf900-\ufaff]+$/;
const ASCII_STEM_ELIGIBLE_RE = /^[a-z]{4,}$/;
const TECH_COMPOUND_RE =
  /(?:\/[a-z0-9._-]+){2,}|[a-z][a-z0-9]*(?:[._-][a-z0-9]+)+|[a-z0-9]+(?:\+\+|#)/gi;
const VERSIONED_ALPHA_RE = /^([a-z]{2,})v\d+(?:\.\d+)?$/;
const PROTECTED_STEM_WORDS = new Set([
  'kubernetes',
  'prometheus',
  'ingress',
  'egress',
  'headless',
  'stateless',
  'lossless',
  'process',
  'access',
  'address',
  'express',
  'stress',
  'status',
  'redis',
  'linux',
  'windows',
  'series',
  'species',
  'string',
  'ring',
  'bring',
  'thing',
  'spring',
  'tuning',
]);

function ensureJiebaInitialized(customDomainWords) {
  if (!jiebaLib || globalThis.__johngJiebaDictLoaded) {
    return;
  }
  globalThis.__johngJiebaDictLoaded = true;
  const words = Array.isArray(customDomainWords)
    ? customDomainWords
    : buildRuntimeSearchLexicon([]).domainWords;
  if (words.length === 0) {
    return;
  }
  try {
    const dictText = `${words.map((w) => `${w} 10000 n`).join('\n')}\n`;
    jiebaLib.loadDict(Buffer.from(dictText, 'utf8'));
  } catch {
    // Already loaded in this process (e.g. dev hot reload); safe to continue
  }
}

function fnv1aShard(term, shardCount = SEARCH_SHARD_COUNT) {
  let h = 2166136261;
  for (let i = 0; i < term.length; i += 1) {
    h ^= term.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % shardCount;
}

/**
 * Lightweight, deterministic English suffix stemmer shared with the browser
 * query analyzer so inflections (container/containers, schedule/scheduling)
 * match without mangling technical proper nouns (kubernetes, prometheus, nccl).
 */
function stemEnglishToken(token) {
  if (!ASCII_STEM_ELIGIBLE_RE.test(token) || PROTECTED_STEM_WORDS.has(token)) {
    return token;
  }
  let w = token;
  if (w.length >= 5 && w.endsWith('ies')) {
    w = `${w.slice(0, -3)}y`;
  } else if (
    w.length >= 5 &&
    (w.endsWith('sses') || w.endsWith('shes') || w.endsWith('xes') || w.endsWith('zes'))
  ) {
    w = w.slice(0, -2);
  } else if (
    w.length >= 4 &&
    w.endsWith('s') &&
    !w.endsWith('ss') &&
    !w.endsWith('us') &&
    !w.endsWith('is')
  ) {
    w = w.slice(0, -1);
  }

  if (w.length >= 6 && w.endsWith('ing')) {
    let base = w.slice(0, -3);
    if (base.length >= 4 && base[base.length - 1] === base[base.length - 2]) {
      base = base.slice(0, -1);
    }
    w = base;
  } else if (w.length >= 5 && w.endsWith('ed') && !w.endsWith('eed')) {
    let base = w.slice(0, -2);
    if (base.length >= 4 && base[base.length - 1] === base[base.length - 2]) {
      base = base.slice(0, -1);
    }
    w = base;
  } else if (w.length >= 7 && w.endsWith('ation')) {
    w = `${w.slice(0, -5)}at`;
  }

  return w.length >= 3 ? w : token;
}

function tokenizeForIndex(text) {
  const tokens = [];
  if (!text) {
    return tokens;
  }
  ensureJiebaInitialized();

  // 1. Extract compound technical identifiers (/dev/shm, all_reduce, time-slicing, c++)
  for (const m of text.matchAll(TECH_COMPOUND_RE)) {
    const raw = m[0].toLowerCase();
    if (raw.length >= 2 && raw.length <= 48) {
      tokens.push(raw);
    }
  }

  // 2. Jieba search-engine mode segmentation (with safe fallback)
  let segments;
  if (jiebaLib) {
    segments = jiebaLib.cutForSearch(text, true);
  } else {
    segments = text.split(/[\s,.;:!?()[\]{}<>'"/\\|，。；：！？（）【】《》、“”‘’]+/);
  }

  for (const rawSeg of segments) {
    const t = rawSeg.trim().toLowerCase();
    if (!t || t.length > 40) {
      continue;
    }
    if (STOPWORDS.has(t)) {
      continue;
    }
    if (/^[\p{P}\p{S}\s]+$/u.test(t)) {
      continue;
    }
    if (/^\d+$/.test(t) && t.length !== 4) {
      continue;
    }
    if (t.length === 1) {
      continue;
    }

    tokens.push(t);

    // Emit base prefix for versioned tech tokens (e.g. rocev2 -> roce)
    const verMatch = VERSIONED_ALPHA_RE.exec(t);
    if (verMatch && verMatch[1].length >= 2 && !STOPWORDS.has(verMatch[1])) {
      tokens.push(verMatch[1]);
    }

    // Emit English stem alongside exact form
    const stem = stemEnglishToken(t);
    if (stem !== t && !STOPWORDS.has(stem)) {
      tokens.push(stem);
    }

    // Emit overlapping 2-char CJK bigrams for 3+ char pure Chinese terms
    // so arbitrary 2-char Chinese substrings also hit reliably
    if (t.length >= 3 && PURE_CJK_RE.test(t)) {
      for (let i = 0; i < t.length - 1; i += 1) {
        const bg = t.slice(i, i + 2);
        if (!STOPWORDS.has(bg)) {
          tokens.push(bg);
        }
      }
    }
  }

  return tokens;
}

function decodeBasicEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function cleanHeadingDisplay(raw, stripNowrapWrappersInLine) {
  let text = String(raw || '').trim();
  text = text.replace(/\s*\{#[^}]+\}\s*$/, '');
  if (typeof stripNowrapWrappersInLine === 'function') {
    text = stripNowrapWrappersInLine(text);
  }
  text = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[*_~]/g, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!|])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return decodeBasicEntities(text);
}

function extractExplicitAnchor(raw) {
  const m = /\s*\{#([^}\s]+)\}\s*$/.exec(String(raw || ''));
  return m ? m[1].trim() : '';
}

function cleanProseLines(lines, stripNowrapWrappersInLine) {
  const out = [];
  for (const rawLine of lines) {
    let line = rawLine;
    if (
      /^\s*import\s+.+\s+from\s+['"](?:@theme\/|@site\/|@docusaurus\/)[^'"]+['"];?\s*$/.test(
        line,
      )
    ) {
      continue;
    }
    if (
      /^\s*<(?:DocCardList|MindMap|AdBanner)\b[^>]*\/?>\s*$/.test(line) ||
      /^\s*<\/(?:DocCardList|MindMap|AdBanner)>\s*$/.test(line)
    ) {
      continue;
    }
    line = line.replace(/<!--[\s\S]*?-->/g, ' ');
    const adm = /^\s*:::[a-zA-Z0-9_-]*(?:\[([^\]]*)\])?\s*(.*)$/.exec(line);
    if (adm) {
      const title = (adm[1] || adm[2] || '').trim();
      if (title) {
        out.push(title);
      }
      continue;
    }
    if (/^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line)) {
      continue;
    }
    if (typeof stripNowrapWrappersInLine === 'function') {
      line = stripNowrapWrappersInLine(line);
    }
    if (/^\s*\|.+\|\s*$/.test(line)) {
      line = line
        .replace(/^\s*\|\s*/, '')
        .replace(/\s*\|\s*$/, '')
        .replace(/\s*\|\s*/g, ' · ');
    }
    line = line.replace(/!\[[^\]]*\]\((?:<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\)/g, ' ');
    line = line.replace(
      /(?<!!)\[([^\]]+)\]\((?:<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\)/g,
      '$1',
    );
    line = line.replace(/<[^>]+>/g, ' ');
    line = line
      .replace(/^\s*>\s?/g, '')
      .replace(/^\s*[-*+]\s+/, '')
      .replace(/^\s*\d+\.\s+/, '');
    line = line
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[，。！？、；：,.!?;:]|$)/g, '$1$2')
      .replace(/\\([\\`*_{}[\]()#+\-.!|])/g, '$1');

    line = decodeBasicEntities(line).replace(/\s+/g, ' ').trim();
    if (line) {
      out.push(line);
    }
  }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

function cleanCodeBlock(lines) {
  const kept = [];
  for (const raw of lines) {
    const line = raw
      .replace(/[┌┐└┘├┤┬┴┼─│═║╔╗╚╝╠╣╦╩╬]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!line) {
      continue;
    }
    kept.push(line);
  }
  const joined = kept.join(' ').replace(/\s+/g, ' ').trim();
  if (joined.length <= MAX_CODE_BLOCK_CHARS) {
    return joined;
  }
  return joined.slice(0, MAX_CODE_BLOCK_CHARS).trimEnd();
}

function extractSearchSections(rawBody, stripNowrapWrappersInLine) {
  const source = String(rawBody || '').replace(/<!--[\s\S]*?-->/g, '');
  const lines = source.split(/\r?\n/);
  const slugger = new GithubSlugger();

  const sections = [];
  let currentHeading = '';
  let currentId = '';
  let proseBuf = [];
  let parts = [];

  let fence = null;
  let codeBuf = [];
  let skipFence = false;

  const flushProse = () => {
    if (proseBuf.length === 0) {
      return;
    }
    const cleaned = cleanProseLines(proseBuf, stripNowrapWrappersInLine);
    if (cleaned) {
      parts.push(cleaned);
    }
    proseBuf = [];
  };

  const flushSection = () => {
    flushProse();
    const text = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (currentHeading || text) {
      sections.push([currentHeading, currentId, text]);
    }
    parts = [];
  };

  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fence) {
        flushProse();
        fence = {marker, len};
        const lang = (fenceMatch[2] || '').trim().toLowerCase();
        skipFence = lang.startsWith('mermaid');
        codeBuf = [];
      } else if (fence.marker === marker && len >= fence.len) {
        if (!skipFence && codeBuf.length > 0) {
          const cleanedCode = cleanCodeBlock(codeBuf);
          if (cleanedCode) {
            parts.push(cleanedCode);
          }
        }
        fence = null;
        codeBuf = [];
        skipFence = false;
      } else {
        codeBuf.push(line);
      }
      continue;
    }

    if (fence) {
      if (!skipFence) {
        codeBuf.push(line);
      }
      continue;
    }

    const hm = /^(#{1,4})\s+(.+?)\s*#*$/.exec(line);
    if (hm) {
      const level = hm[1].length;
      const rawHeading = hm[2];
      const explicitId = extractExplicitAnchor(rawHeading);
      const display = cleanHeadingDisplay(rawHeading, stripNowrapWrappersInLine);
      if (!display) {
        continue;
      }
      if (level === 1) {
        continue;
      }
      flushSection();
      currentHeading = display;
      currentId = explicitId || slugger.slug(display);
      continue;
    }

    proseBuf.push(line);
  }

  flushSection();
  return sections;
}

function resolveColumnTone(pathLabels, isDedicatedColumn, isBlog) {
  if (isBlog) {
    return 'blog';
  }
  if (isDedicatedColumn) {
    return 'cluster';
  }
  if (pathLabels[0] === 'AI技术') {
    if (pathLabels[1] === '应用开发') {
      return 'ai-app';
    }
    return 'infra';
  }
  if (pathLabels[0] === '云原生' || pathLabels[0] === '可观测性') {
    return 'infra';
  }
  return 'other';
}

function buildColumnsAndTree({
  searchableDocs,
  columnGeoState,
  compareRelPaths,
  extractPlainExcerpt,
}) {
  const geoByCatId = new Map();
  for (const col of columnGeoState?.columns || []) {
    if (!Array.isArray(col.categoryPath) || col.categoryPath.length === 0) {
      continue;
    }
    const catId = col.categoryPath.join('/');
    if (!geoByCatId.has(catId)) {
      geoByCatId.set(catId, col);
    }
  }

  const rootMap = new Map();
  const flatById = new Map();

  for (const doc of searchableDocs) {
    const pathLabels =
      Array.isArray(doc.categoryPath) && doc.categoryPath.length > 0
        ? doc.categoryPath
        : [doc.type === 'blog' ? '博客' : doc.section || '未分类'];
    const rawSegments = Array.isArray(doc.rawDirSegments)
      ? doc.rawDirSegments
      : [];
    const isBlog = doc.type === 'blog';

    let levelMap = rootMap;
    for (let i = 0; i < pathLabels.length; i += 1) {
      const label = pathLabels[i];
      const id = pathLabels.slice(0, i + 1).join('/');
      const sortKey = isBlog ? '9999-博客' : rawSegments[i] || label;

      let node = levelMap.get(id);
      if (!node) {
        node = {
          id,
          label,
          sortKey,
          count: 0,
          childrenMap: new Map(),
        };
        levelMap.set(id, node);
      } else if (compareRelPaths(sortKey, node.sortKey) < 0) {
        node.sortKey = sortKey;
      }
      node.count += 1;

      if (!flatById.has(id)) {
        const subPath = pathLabels.slice(0, i + 1);
        const geo = geoByCatId.get(id);
        const isDedicatedColumn =
          Boolean(geo?.isDedicatedColumn || geo?.isThousandGpu) ||
          subPath.some(
            (seg) =>
              seg.includes('千卡集群实战') || seg.includes('AI工程化设计与实践'),
          );

        let title = label;
        let shortLabel = label;
        let description = '';
        let href = null;

        if (isBlog && i === 0) {
          title = '个人博客';
          shortLabel = '博客';
          description = '个人技术思考、工程随笔与阶段性实践总结';
          href = '/blog';
        } else if (geo) {
          title = geo.title || label;
          shortLabel = geo.shortLabel || label;
          description =
            geo.description ||
            (geo.landingDoc ? extractPlainExcerpt(geo.landingDoc, 130) : '');
          href = geo.landingPermalink || null;
        }

        flatById.set(id, {
          id,
          title,
          shortLabel,
          description,
          path: subPath,
          href,
          docCount: 0,
          tone: resolveColumnTone(subPath, isDedicatedColumn, isBlog),
          sortKey: isBlog
            ? '9999-博客'
            : rawSegments.slice(0, i + 1).join('/') || id,
          isPassThrough: id === 'AI技术/技术专栏',
        });
      }
      flatById.get(id).docCount += 1;

      levelMap = node.childrenMap;
    }
  }

  function serializeTree(levelMap) {
    return [...levelMap.values()]
      .sort((a, b) => compareRelPaths(a.sortKey, b.sortKey))
      .map((node) => {
        const children = serializeTree(node.childrenMap);
        return {
          id: node.id,
          label: node.label,
          count: node.count,
          ...(children.length > 0 ? {children} : {}),
        };
      });
  }

  const categoryTree = serializeTree(rootMap);
  const columns = [...flatById.values()]
    .filter((c) => !c.isPassThrough && c.docCount > 0)
    .sort((a, b) => compareRelPaths(a.sortKey, b.sortKey))
    .map(({sortKey: _sk, isPassThrough: _pt, ...rest}) => rest);

  return {columns, categoryTree};
}

function buildFeaturedColumns(columns) {
  const byId = new Map(columns.map((c) => [c.id, c]));
  const preferredIds = [
    'AI技术/技术专栏/AI Infra千卡集群实战',
    'AI技术/技术专栏/AI工程化设计与实践',
    'AI技术/应用开发',
    'AI技术/基础架构',
    'AI技术/训练微调',
    'AI技术/推理服务',
    '云原生',
    '可观测性',
    '技术架构',
    '开发语言',
    '日常笔记',
    '博客',
  ];

  const picked = [];
  const seen = new Set();
  for (const id of preferredIds) {
    const col = byId.get(id);
    if (col && !seen.has(col.id)) {
      seen.add(col.id);
      picked.push(col);
    }
  }
  for (const col of columns) {
    if (picked.length >= 12) {
      break;
    }
    if (col.path.length === 1 && !seen.has(col.id)) {
      seen.add(col.id);
      picked.push(col);
    }
  }
  return picked;
}

function computeSearchVersion(searchableDocs, lexicon) {
  const hash = crypto.createHash('md5');
  hash.update('bm25f-v3\n');
  const activeLexicon = lexicon || buildRuntimeSearchLexicon(searchableDocs);
  hash.update(activeLexicon.domainWords.join(' '));
  hash.update('\0');
  hash.update(JSON.stringify(activeLexicon.synonymGroups));
  hash.update('\n');
  for (const doc of searchableDocs) {
    hash.update(doc.permalink);
    hash.update('\0');
    hash.update(doc.title || '');
    hash.update('\0');
    hash.update(doc.updatedAt || '');
    hash.update('\0');
    hash.update(String((doc.rawBody || '').length));
    hash.update('\n');
  }
  return hash.digest('hex').slice(0, 10);
}

function selectSearchableDocs(collectedDocs) {
  return (collectedDocs || []).filter((doc) => !doc.isCategoryIndex);
}

function buildSearchBootstrap({
  collectedDocs,
  columnGeoState,
  compareRelPaths,
  extractPlainExcerpt,
}) {
  const searchableDocs = selectSearchableDocs(collectedDocs);
  const lexicon = buildRuntimeSearchLexicon(collectedDocs);
  const version = computeSearchVersion(searchableDocs, lexicon);
  const {columns} = buildColumnsAndTree({
    searchableDocs,
    columnGeoState,
    compareRelPaths,
    extractPlainExcerpt,
  });

  const docCount = searchableDocs.filter((d) => d.type === 'doc').length;
  const blogCount = searchableDocs.filter((d) => d.type === 'blog').length;

  return {
    version,
    shardCount: SEARCH_SHARD_COUNT,
    stats: {
      articleCount: searchableDocs.length,
      docCount,
      blogCount,
      columnCount: columns.length,
    },
    hotKeywords: HOT_KEYWORDS,
    featuredColumns: buildFeaturedColumns(columns),
  };
}

/**
 * Build full BM25F sharded inverted index + compact vocabulary + per-document
 * cleaned section JSON payloads for zero-full-download on-demand retrieval.
 */
function buildSearchPayload({
  collectedDocs,
  columnGeoState,
  classifyHomepageDoc,
  extractPlainExcerpt,
  compareRelPaths,
  stripNowrapWrappersInLine,
  shardCount = SEARCH_SHARD_COUNT,
}) {
  const searchableDocs = selectSearchableDocs(collectedDocs);
  const lexicon = buildRuntimeSearchLexicon(collectedDocs);
  ensureJiebaInitialized(lexicon.domainWords);
  const version = computeSearchVersion(searchableDocs, lexicon);
  const {columns, categoryTree} = buildColumnsAndTree({
    searchableDocs,
    columnGeoState,
    compareRelPaths,
    extractPlainExcerpt,
  });

  const metaDocs = [];
  const docSections = []; // docSections[docId] = Array<[heading, headingId, plainText]>

  // term -> Map<docId, [titleTF, headingTF, metaTF, bodyTF, sectionMask]>
  const inverted = new Map();
  const importantTerms = new Set(); // terms appearing in title/heading/keywords/category

  let sumTitleLen = 0;
  let sumHeadingLen = 0;
  let sumMetaLen = 0;
  let sumBodyLen = 0;

  const recordFieldTokens = (docId, tokens, slot, sectionBit = 0, isImportant = false) => {
    for (let k = 0; k < tokens.length; k += 1) {
      const term = tokens[k];
      let docMap = inverted.get(term);
      if (!docMap) {
        docMap = new Map();
        inverted.set(term, docMap);
      }
      let entry = docMap.get(docId);
      if (!entry) {
        entry = [0, 0, 0, 0, 0];
        docMap.set(docId, entry);
      }
      entry[slot] += 1;
      if (sectionBit !== 0) {
        entry[4] = (entry[4] | sectionBit) >>> 0;
      }
      if (isImportant) {
        importantTerms.add(term);
      }
    }
  };

  for (let i = 0; i < searchableDocs.length; i += 1) {
    const doc = searchableDocs[i];
    const isBlog = doc.type === 'blog';
    const meta = isBlog
      ? {category: '博客', subCategory: '', tone: 'other'}
      : classifyHomepageDoc(doc);
    const categoryPath =
      Array.isArray(doc.categoryPath) && doc.categoryPath.length > 0
        ? doc.categoryPath
        : [isBlog ? '博客' : doc.section || '未分类'];

    const sections = extractSearchSections(doc.rawBody, stripNowrapWrappersInLine);
    const headings = sections
      .filter((sec) => sec[0])
      .map((sec) => [sec[0], sec[1]]);
    const excerpt = extractPlainExcerpt(doc, 160);

    // Tokenize all 4 BM25F fields
    const titleTokens = tokenizeForIndex(doc.title);
    const metaText = `${categoryPath.join(' ')} ${(doc.keywords || []).join(' ')} ${excerpt}`;
    const metaTokens = tokenizeForIndex(metaText);

    recordFieldTokens(i, titleTokens, 0, 0, true);
    recordFieldTokens(i, metaTokens, 2, 0, true);

    let headingLen = 0;
    let bodyLen = 0;
    for (let sIdx = 0; sIdx < sections.length; sIdx += 1) {
      const [hText, _hId, bodyText] = sections[sIdx];
      // Fold section index into 31-bit bitmask for O(1) same-section proximity check
      const secBit = (1 << (sIdx % 31)) >>> 0;
      if (hText) {
        const hTokens = tokenizeForIndex(hText);
        headingLen += hTokens.length;
        recordFieldTokens(i, hTokens, 1, secBit, true);
      }
      if (bodyText) {
        const bTokens = tokenizeForIndex(bodyText);
        bodyLen += bTokens.length;
        recordFieldTokens(i, bTokens, 3, secBit, false);
      }
    }

    const titleLen = Math.max(1, titleTokens.length);
    const normHeadingLen = Math.max(1, headingLen);
    const normMetaLen = Math.max(1, metaTokens.length);
    const normBodyLen = Math.max(1, bodyLen);

    sumTitleLen += titleLen;
    sumHeadingLen += normHeadingLen;
    sumMetaLen += normMetaLen;
    sumBodyLen += normBodyLen;

    metaDocs.push({
      i,
      s: doc.permalink,
      y: isBlog ? 'b' : 'd',
      t: doc.title,
      d: excerpt,
      c: categoryPath,
      cat: meta.category,
      sub: meta.subCategory || '',
      tn: isBlog ? 'blog' : meta.tone,
      k: Array.isArray(doc.keywords) ? doc.keywords : [],
      h: headings,
      u: doc.updatedAt || doc.publishedAt || '',
      p: doc.publishedAt || '',
      dl: [titleLen, normHeadingLen, normMetaLen, normBodyLen],
    });

    docSections.push(sections);
  }

  const totalDocs = Math.max(1, metaDocs.length);
  const avgDl = [
    Number((sumTitleLen / totalDocs).toFixed(2)),
    Number((sumHeadingLen / totalDocs).toFixed(2)),
    Number((sumMetaLen / totalDocs).toFixed(2)),
    Number((sumBodyLen / totalDocs).toFixed(2)),
  ];

  // Partition postings into `shardCount` deterministic FNV-1a buckets
  const postingsShards = Array.from({length: shardCount}, () => ({}));
  const cjkVocab = [];
  const asciiVocab = [];
  const CJK_VOCAB_RE = /^[\u3400-\u9fff\uf900-\ufaff]{2,8}$/;
  const ASCII_VOCAB_RE = /^[a-z0-9/][a-z0-9_./+-]{1,24}$/;

  for (const [term, docMap] of inverted.entries()) {
    const shardIdx = fnv1aShard(term, shardCount);
    const flat = [];
    for (const [docId, entry] of docMap.entries()) {
      flat.push(docId, entry[0], entry[1], entry[2], entry[3], entry[4]);
    }
    postingsShards[shardIdx][term] = flat;

    // Include meaningful terms in compact client vocab (for CJK MaxMatch, prefix & fuzzy matching)
    const df = docMap.size;
    const isImp = importantTerms.has(term);
    if (CJK_VOCAB_RE.test(term) && (df >= 2 || isImp)) {
      cjkVocab.push(term);
    } else if (
      ASCII_VOCAB_RE.test(term) &&
      !/^[0-9a-f]{8,}$/.test(term) &&
      !/^\d+$/.test(term) &&
      (df >= 2 || isImp)
    ) {
      asciiVocab.push(term);
    }
  }

  cjkVocab.sort();
  asciiVocab.sort();

  return {
    version,
    meta: {
      version,
      shardCount,
      avgDl,
      columns,
      categoryTree,
      docs: metaDocs,
    },
    vocab: {
      version,
      c: cjkVocab.join(' '),
      a: asciiVocab.join(' '),
    },
    postingsShards,
    docSections,
  };
}

module.exports = {
  SEARCH_SHARD_COUNT,
  HOT_KEYWORDS,
  fnv1aShard,
  stemEnglishToken,
  tokenizeForIndex,
  extractSearchSections,
  buildSearchBootstrap,
  buildSearchPayload,
};
