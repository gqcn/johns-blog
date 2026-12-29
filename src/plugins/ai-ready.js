const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  isCategoryListMarkdown,
  resolveArticleDates,
} = require('./article-dates');
const {
  buildSearchBootstrap,
  buildSearchPayload,
} = require('./site-search-builder');

const SITE_URL = 'https://johng.cn';
const SITE_TITLE = "John's Blog";
const SITE_DESCRIPTION =
  'John Guo 的中文技术博客，聚焦 AI Infra（千卡智算集群、GPU 虚拟化、RDMA/NCCL、大模型训推与 AI Agent）、云原生（Kubernetes / Volcano）、可观测性（Prometheus / OpenTelemetry）与 Go 工程架构。';
const AUTHOR_NAME = 'John Guo';
const AUTHOR_URL = `${SITE_URL}/aboutme`;
const SCHEMA_VERSION = '1.0';
const THOUSAND_GPU_DIR_MARKER = '100-AI Infra千卡集群实战';
const THOUSAND_GPU_COLUMN_NAME = '专栏：AI Infra 千卡集群实战';
const THOUSAND_GPU_KG_ENDPOINT =
  '/api/knowledge-graph/thousand-gpu-cluster.json';

const COLUMN_DEFS = [
  {
    id: 'thousand-gpu-cluster',
    shortId: 'thousand-gpu',
    dirMarker: THOUSAND_GPU_DIR_MARKER,
    columnName: THOUSAND_GPU_COLUMN_NAME,
    shortLabel: '千卡集群实战',
    navLabel: 'AI Infra千卡集群实战',
    homePath: '/ai/infra',
    defaultTitle: 'AI Infra千卡集群实战：从底层智算集群到云原生训推平台建设',
    kgJsonRelPath: 'src/data/thousandGpuKnowledgeGraph.json',
    kgEndpoint: THOUSAND_GPU_KG_ENDPOINT,
    kgTitle: '千卡集群实战知识图谱 (JSON)',
    bundleId: 'thousand-gpu-cluster',
    mdxComponent: 'MindMap',
  },
  {
    id: 'ai-engineering',
    shortId: 'ai-engineering',
    dirMarker: '200-AI工程化设计与实践',
    columnName: '专栏：AI工程化设计与实践',
    shortLabel: 'AI工程化设计与实践',
    navLabel: 'AI工程化设计与实践',
    homePath: '/ai/engineering',
    defaultTitle: 'AI工程化设计与实践：从自然语言编程到生产级软件长效演进',
    kgJsonRelPath: 'src/data/aiEngineeringKnowledgeGraph.json',
    kgEndpoint: '/api/knowledge-graph/ai-engineering.json',
    kgTitle: 'AI工程化设计与实践知识图谱 (JSON)',
    bundleId: 'ai-engineering',
    mdxComponent: 'EngineeringBlueprint',
  },
];

const COLUMN_DEF_BY_HOME = new Map(COLUMN_DEFS.map((c) => [c.homePath, c]));

function matchColumnDefByRelSource(relSource) {
  if (!relSource) {
    return null;
  }
  return COLUMN_DEFS.find((c) => relSource.includes(c.dirMarker)) || null;
}

/**
 * 9 个语义内聚的主题分片定义（固定顺序）。
 * 每篇公开文章按 match 规则精确归入唯一分片，避免生成超大单文件被 Agent 截断。
 */
const TOPIC_BUNDLES = [
  {
    id: 'thousand-gpu-cluster',
    title: '专栏：AI Infra 千卡集群实战',
    description:
      '系统化千卡智算集群与云原生 AI 平台建设全栈专栏（引言、单机基石、高速组网与并行存储等）',
    match: (doc) => doc.columnId === 'thousand-gpu-cluster',
  },
  {
    id: 'ai-engineering',
    title: '专栏：AI工程化设计与实践',
    description:
      '系统化 AI 工程设计与实践全栈专栏（Harness 底座、规格驱动开发、渐进式规范、双契约代码生成、多维审查与全链路持续交付）',
    match: (doc) => doc.columnId === 'ai-engineering',
  },
  {
    id: 'ai-app-dev',
    title: 'AI 应用开发与 Agent 工程',
    description:
      '涵盖 AI Agents 认知架构、MCP 协议、Agent Skills、RAG、Prompt 与主流 AI Coding 工具指南',
    match: (doc) =>
      doc.relSource.startsWith('docs/docs/1000-AI技术/200-应用开发/'),
  },
  {
    id: 'ai-training',
    title: '大模型训练微调与模型开发',
    description:
      '涵盖分布式并行训练、微调对齐、模型结构、注意力机制与 AI 基础知识',
    match: (doc) =>
      doc.relSource.startsWith('docs/docs/1000-AI技术/600-训练微调/') ||
      doc.relSource.startsWith('docs/docs/1000-AI技术/700-模型开发/') ||
      doc.relSource.startsWith('docs/docs/1000-AI技术/900-基础知识/'),
  },
  {
    id: 'ai-infra',
    title: 'AI 基础架构、推理服务与可观测性',
    description:
      '涵盖 GPU 虚拟化与切分、CUDA/NCCL、RDMA/InfiniBand/RoCE、3FS 并行存储、推理服务路由与 DCGM 监控',
    match: (doc) => doc.relSource.startsWith('docs/docs/1000-AI技术/'),
  },
  {
    id: 'cloud-native',
    title: '云原生与调度',
    description:
      '涵盖 Kubernetes 架构与实战、Volcano 批处理与 AI 调度、容器运行时与云原生网络存储',
    match: (doc) => doc.relSource.startsWith('docs/docs/2000-云原生/'),
  },
  {
    id: 'observability',
    title: '可观测性',
    description:
      '涵盖 Prometheus 指标与告警、OpenTelemetry 链路与指标架构、节点与任务监控实践',
    match: (doc) => doc.relSource.startsWith('docs/docs/5000-可观测性/'),
  },
  {
    id: 'engineering',
    title: '工程架构、开发语言、数据库与网络',
    description:
      '涵盖分布式架构设计、Go 语言底层与性能调优、数据库与中间件、操作系统与 TCP/网络协议',
    match: (doc) =>
      doc.relSource.startsWith('docs/docs/2800-开发语言/') ||
      doc.relSource.startsWith('docs/docs/3000-技术架构/') ||
      doc.relSource.startsWith('docs/docs/6000-数据库与中间件/') ||
      doc.relSource.startsWith('docs/docs/7000-操作系统和网络/'),
  },
  {
    id: 'notes-and-blog',
    title: '日常笔记、技术管理、生活笔记与个人博客',
    description: '涵盖日常工程笔记、研发与技术管理思考、生活实用指南与个人随笔',
    match: () => true,
  },
];

/**
 * 高频无独立引导页的二级目录映射表。
 * 这些目录没有同名 .md / slug，显式映射为稳定的英文 slug 后，与带引导页的栏目一起
 * 生成轻量级 `<slug>.llms.txt` 栏目索引。
 * 注：避开已存在单篇文章的 slug（如 `/ai/training`、`/ai/observability`）。
 */
const EXTRA_COLUMN_LLMS_DEFS = [
  {
    dirRel: 'docs/docs/1000-AI技术/200-应用开发',
    slug: '/ai/app-dev',
    title: 'AI 应用开发',
    shortLabel: '应用开发',
    description:
      '涵盖 AI Agents 认知架构、OpenClaw / Agent Sandbox、Prompt 工程、AI Coding 工具与工程管理实践',
  },
  {
    dirRel: 'docs/docs/1000-AI技术/800-基础架构',
    slug: '/ai/infra',
    title: 'AI 基础架构',
    shortLabel: '基础架构',
    description:
      '涵盖 RDMA/IB/RoCE 高速网络、NVIDIA GPU/CUDA/NCCL、算力调度与 GPU 虚拟化切分（vGPU / HAMi / MPS / MIG）',
  },
  {
    dirRel: 'docs/docs/1000-AI技术/600-训练微调',
    slug: '/ai/training-finetuning',
    title: 'AI 训练微调',
    shortLabel: '训练微调',
    description:
      '涵盖高性能计算与 Slurm、分布式训练平台、PyTorch 训练框架、Kubeflow Trainer、Ray 与实验跟踪',
  },
  {
    dirRel: 'docs/docs/1000-AI技术/600-推理服务',
    slug: '/ai/inference',
    title: 'AI 推理服务',
    shortLabel: '推理服务',
    description:
      '涵盖大模型推理引擎、AI 网关、PD 分离、KV Cache 与高并发分布式推理服务架构实践',
  },
  {
    dirRel: 'docs/docs/1000-AI技术/700-模型开发',
    slug: '/ai/model-dev',
    title: 'AI 模型开发',
    shortLabel: '模型开发',
    description:
      '涵盖 JupyterHub、VSCode 远程交互式模型开发环境搭建与多租户实践',
  },
  {
    dirRel: 'docs/docs/1000-AI技术/850-可观测性',
    slug: '/ai/ai-observability',
    title: 'AI 可观测性',
    shortLabel: '可观测性',
    description:
      '涵盖 GPU DCGM 指标采集、AI 集群硬件故障检测与巡检告警实践',
  },
  {
    dirRel: 'docs/docs/2000-云原生/400-Volcano',
    slug: '/cloud-native/volcano',
    title: 'Volcano 调度',
    shortLabel: 'Volcano',
    description:
      '涵盖 Volcano Queue/Job、Actions & Plugins、层级队列、拓扑感知调度与自定义插件扩展开发',
  },
  {
    dirRel: 'docs/docs/2000-云原生/200-Kubernetes',
    slug: '/cloud-native/kubernetes',
    title: 'Kubernetes',
    shortLabel: 'Kubernetes',
    description:
      '涵盖 Kubernetes 生产使用笔记、CRD/Operator 扩展开发与线上故障排查实践',
  },
  {
    dirRel: 'docs/docs/2000-云原生/100-Container',
    slug: '/cloud-native/container',
    title: '容器技术 (Container)',
    shortLabel: 'Container',
    description:
      '涵盖 Docker、containerd、镜像构建、容器运行时原理与权限安全实战',
  },
  {
    dirRel: 'docs/docs/2000-云原生/300-Argo Workflow',
    slug: '/cloud-native/argo-workflow',
    title: 'Argo Workflow',
    shortLabel: 'Argo Workflow',
    description:
      '涵盖 Argo Workflow 云原生工作流编排实战与常见问题排查',
  },
];

function toPosix(filePath) {
  return filePath.split(path.sep).join('/').normalize('NFC');
}

function normalizePermalink(permalink) {
  if (!permalink) {
    return '/';
  }
  const clean = permalink.trim();
  return clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean;
}

function stripNumberPrefix(segment) {
  return segment.replace(/^\d+\s*[-_.\s]\s*/, '').trim();
}

function parseLeadingNumber(segment) {
  const m = /^(\d+)/.exec(segment);
  return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
}

function compareRelPaths(a, b) {
  const aParts = a.split('/');
  const bParts = b.split('/');
  const len = Math.min(aParts.length, bParts.length);
  for (let i = 0; i < len; i += 1) {
    if (aParts[i] === bParts[i]) {
      continue;
    }
    const aNum = parseLeadingNumber(aParts[i]);
    const bNum = parseLeadingNumber(bParts[i]);
    if (aNum !== bNum) {
      return aNum - bNum;
    }
    return aParts[i].localeCompare(bParts[i], 'zh-CN');
  }
  return aParts.length - bParts.length;
}

function stripFrontMatter(raw) {
  const normalized = raw.replace(/^\uFEFF/, '');
  if (!normalized.startsWith('---')) {
    return normalized;
  }
  const end = normalized.indexOf('\n---', 3);
  if (end === -1) {
    return normalized;
  }
  return normalized.slice(end + 4).replace(/^\r?\n/, '');
}

function normalizeKeywords(raw) {
  if (!raw) {
    return [];
  }
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function estimateTokens(text) {
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    } else if (!/\s/.test(text[i])) {
      other += 1;
    }
  }
  return Math.max(1, Math.round(cjk * 0.65 + other * 0.28));
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function yamlScalar(value) {
  const str = String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .trim();
  return JSON.stringify(str);
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

function formatDateRfc3339(day) {
  if (!day) {
    return new Date().toISOString();
  }
  return `${day}T00:00:00+08:00`;
}

function encodeUrlPath(rawPath) {
  return rawPath
    .split('/')
    .map((segment) => {
      try {
        return encodeURIComponent(decodeURIComponent(segment));
      } catch {
        return encodeURIComponent(segment);
      }
    })
    .join('/');
}

function extractAttr(tag, attrName) {
  const re = new RegExp(
    `\\b${attrName}=(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    'i',
  );
  const m = re.exec(tag);
  if (!m) {
    return undefined;
  }
  return decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? '');
}

/**
 * Extract the rendered markdown container HTML slice from a built page so we
 * can obtain exact hashed image src URLs and real heading anchor IDs.
 */
function extractMarkdownHtmlSlice(html, type) {
  let start = -1;
  if (type === 'blog') {
    start = html.indexOf('id=__blog-post-container');
    if (start === -1) {
      start = html.indexOf('id="__blog-post-container"');
    }
  } else {
    start = html.indexOf('theme-doc-markdown markdown');
  }
  if (start === -1) {
    return '';
  }
  let end = html.indexOf('<footer', start);
  if (end === -1) {
    end = html.indexOf('</article>', start);
  }
  if (end === -1) {
    end = html.length;
  }
  return html.slice(start, end);
}

function extractHtmlRelativeImages(markdownHtml) {
  const relImages = [];
  for (const m of markdownHtml.matchAll(/<img\b[^>]*>/gi)) {
    const src = extractAttr(m[0], 'src');
    if (!src) {
      continue;
    }
    // Keep both webpack-emitted `/assets/images/...` and inlined `data:image/...`
    // in exact DOM order so sequential matching with Markdown relative images
    // never drifts out of sync.
    if (src.startsWith('/assets/images/') || src.startsWith('data:image/')) {
      relImages.push(src);
    }
  }
  return relImages;
}

function extractHtmlHeadings(markdownHtml) {
  const headings = [];
  const re = /<h([23])\b([^>]*)>([\s\S]*?)<\/h\1>/gi;
  for (const m of markdownHtml.matchAll(re)) {
    const level = Number(m[1]);
    const attrs = m[2];
    const rawId = extractAttr(attrs, 'id');
    const id = rawId ? rawId.replace(/\uFFFD/g, '') : undefined;
    if (!id) {
      continue;
    }
    const inner = m[3]
      .replace(/<a\b[^>]*class=(?:"[^"]*hash-link[^"]*"|hash-link)[^>]*>[\s\S]*?<\/a>/gi, '')
      .replace(/<[^>]+>/g, '')
      .replace(/[\u200b\uFFFD]/g, '');
    const text = decodeHtmlEntities(inner).replace(/\s+/g, ' ').trim();
    if (!text) {
      continue;
    }
    headings.push({level, id, text});
  }
  return headings;
}

function extractMarkdownHeadingsFallback(body) {
  const headings = [];
  let fence = null;
  for (const line of body.split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fence) {
        fence = {marker, len};
      } else if (fence.marker === marker && len >= fence.len) {
        fence = null;
      }
      continue;
    }
    if (fence) {
      continue;
    }
    const hm = /^(#{2,3})\s+(.+?)\s*#*$/.exec(line);
    if (!hm) {
      continue;
    }
    const text = hm[2].replace(/`([^`]+)`/g, '$1').trim();
    const id = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-');
    headings.push({level: hm[1].length, id, text});
  }
  return headings;
}

function detectMermaid(body) {
  let fence = null;
  for (const line of body.split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fence) {
        fence = {marker, len};
        if (/^\s*mermaid\b/i.test(fenceMatch[2])) {
          return true;
        }
      } else if (fence.marker === marker && len >= fence.len) {
        fence = null;
      }
    }
  }
  return false;
}

function bodyStartsWithH1(body) {
  let fence = null;
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fence) {
        fence = {marker, len};
      } else if (fence.marker === marker && len >= fence.len) {
        fence = null;
      }
      continue;
    }
    if (fence) {
      continue;
    }
    if (/^#\s+/.test(trimmed)) {
      return true;
    }
    // Only check before the first non-empty block
    return false;
  }
  return false;
}

function serializeKnowledgeGraphMarkdown(node, depth = 0) {
  const lines = [];
  if (depth === 0) {
    lines.push(`## ${node.title}`);
    if (node.summary) {
      lines.push('');
      lines.push(`> ${node.summary}`);
    }
    lines.push('');
    for (const child of node.children || []) {
      lines.push(serializeKnowledgeGraphMarkdown(child, 1));
    }
    return lines.join('\n').trim();
  }

  const hasChildren = Array.isArray(node.children) && node.children.length > 0;
  if (hasChildren) {
    const headingPrefix = depth === 1 ? '###' : '####';
    lines.push(`${headingPrefix} ${node.title}`);
    if (node.summary) {
      lines.push('');
      lines.push(`> ${node.summary}`);
    }
    lines.push('');
    for (const child of node.children) {
      lines.push(serializeKnowledgeGraphMarkdown(child, depth + 1));
    }
    lines.push('');
    return lines.join('\n');
  }

  const featuredTag = node.featured ? ' **[核心重点]**' : '';
  const summaryText = node.summary ? `：${node.summary}` : '';
  if (node.href && node.href.trim()) {
    const href = normalizePermalink(node.href);
    lines.push(`- [${node.title}](${SITE_URL}${href}.md)${featuredTag}${summaryText}`);
  } else {
    lines.push(`- ${node.title}（规划中，待补充）${featuredTag}${summaryText}`);
  }
  return lines.join('\n');
}

function enrichKnowledgeGraphJson(
  rootNode,
  colDef,
  docsByPermalink,
  generatedAt,
) {
  let order = 0;
  let chapters = 0;
  let modules = 0;
  let totalArticles = 0;
  let publishedArticles = 0;
  let featuredArticles = 0;

  function transform(node, depth) {
    const hasChildren = Array.isArray(node.children) && node.children.length > 0;
    if (hasChildren) {
      if (depth === 1) {
        chapters += 1;
      } else if (depth === 2) {
        modules += 1;
      }
      const guideSlugRaw = node.chapterHref || node.moduleHref || null;
      const guideSlug = guideSlugRaw ? normalizePermalink(guideSlugRaw) : null;
      return {
        id: node.id,
        title: node.title,
        ...(node.stageCode ? {stageCode: node.stageCode} : {}),
        ...(node.stageTag ? {stageTag: node.stageTag} : {}),
        ...(node.summary ? {summary: node.summary} : {}),
        ...(Array.isArray(node.artifacts) ? {artifacts: node.artifacts} : {}),
        ...(node.templateRepo ? {templateRepo: node.templateRepo} : {}),
        ...(guideSlug
          ? {
              guideUrl: `${SITE_URL}${guideSlug}`,
              guideMarkdownUrl: `${SITE_URL}${guideSlug}.md`,
            }
          : {}),
        children: node.children.map((child) => transform(child, depth + 1)),
      };
    }

    order += 1;
    totalArticles += 1;
    if (node.featured) {
      featuredArticles += 1;
    }

    const cleanHref = node.href ? normalizePermalink(node.href) : undefined;
    const matchedDoc = cleanHref ? docsByPermalink.get(cleanHref) : undefined;
    if (cleanHref) {
      publishedArticles += 1;
    }

    return {
      id: node.id,
      order,
      title: node.title,
      ...(node.summary ? {summary: node.summary} : {}),
      ...(node.deliverable ? {deliverable: node.deliverable} : {}),
      featured: Boolean(node.featured),
      status: cleanHref ? 'published' : 'planned',
      ...(cleanHref
        ? {
            slug: cleanHref,
            url: `${SITE_URL}${cleanHref}`,
            markdownUrl: `${SITE_URL}${cleanHref}.md`,
          }
        : {}),
      ...(matchedDoc
        ? {
            publishedAt: matchedDoc.publishedAt || null,
            updatedAt: matchedDoc.updatedAt || null,
            estimatedTokens: matchedDoc.estimatedTokens,
          }
        : {}),
    };
  }

  const graph = transform(rootNode, 0);
  return {
    schemaVersion: SCHEMA_VERSION,
    column: colDef.columnName,
    homeUrl: `${SITE_URL}${colDef.homePath}`,
    homeMarkdownUrl: `${SITE_URL}${colDef.homePath}.md`,
    bundleUrl: `${SITE_URL}/llms/${colDef.bundleId}.txt`,
    generatedAt,
    stats: {
      chapters,
      modules,
      totalArticles,
      publishedArticles,
      plannedArticles: totalArticles - publishedArticles,
      featuredArticles,
    },
    graph,
  };
}

/**
 * Expand `<DocCardList />` into a clean Markdown directory listing of children
 * under the same source directory.
 */
function expandDocCardList(doc, allDocs) {
  const dir = path.posix.dirname(doc.relSource);
  const prefix = `${dir}/`;
  const descendants = allDocs.filter(
    (other) => other.relSource !== doc.relSource && other.relSource.startsWith(prefix),
  );
  if (descendants.length === 0) {
    return doc.isDedicatedColumn
      ? '> 本栏目收录文章正按专栏知识图谱排期连载撰写中，可先阅读上方核心脉络与规划对照表。'
      : '';
  }

  // Group direct children vs immediate subdirectories
  const directFiles = [];
  const subDirs = new Map();

  for (const item of descendants) {
    const rest = item.relSource.slice(prefix.length);
    const slashIdx = rest.indexOf('/');
    if (slashIdx === -1) {
      directFiles.push(item);
    } else {
      const subDirName = rest.slice(0, slashIdx);
      if (!subDirs.has(subDirName)) {
        subDirs.set(subDirName, []);
      }
      subDirs.get(subDirName).push(item);
    }
  }

  const lines = ['## 目录导航', ''];

  // Combine direct files and subdirectories ordered by numeric prefix
  const entries = [];
  for (const fileDoc of directFiles) {
    entries.push({
      sortKey: path.posix.basename(fileDoc.relSource),
      type: 'doc',
      doc: fileDoc,
    });
  }
  for (const [subDirName, items] of subDirs.entries()) {
    entries.push({
      sortKey: subDirName,
      type: 'dir',
      name: stripNumberPrefix(subDirName),
      items,
    });
  }
  entries.sort((a, b) => compareRelPaths(a.sortKey, b.sortKey));

  for (const entry of entries) {
    if (entry.type === 'doc') {
      const desc = entry.doc.description ? `：${entry.doc.description}` : '';
      lines.push(
        `- [${entry.doc.title}](${SITE_URL}${entry.doc.permalink}.md)${desc}`,
      );
      continue;
    }

    const sortedItems = [...entry.items].sort((a, b) =>
      compareRelPaths(a.relSource, b.relSource),
    );
    const indexDoc = sortedItems.find(
      (item) =>
        item.isCategoryIndex &&
        path.posix.dirname(item.relSource) === `${dir}/${entry.sortKey}`,
    );
    if (indexDoc) {
      const desc = indexDoc.description ? `：${indexDoc.description}` : '';
      lines.push(
        `- **[${entry.name}](${SITE_URL}${indexDoc.permalink}.md)**（共 ${sortedItems.filter((x) => !x.isCategoryIndex).length} 篇）${desc}`,
      );
    } else {
      lines.push(`### ${entry.name}`);
      lines.push('');
      for (const child of sortedItems.filter((x) => !x.isCategoryIndex)) {
        const desc = child.description ? `：${child.description}` : '';
        lines.push(`- [${child.title}](${SITE_URL}${child.permalink}.md)${desc}`);
      }
      lines.push('');
    }
  }

  return lines.join('\n').trim();
}

/**
 * Build lookup maps for emitted images under `build/assets/images`:
 * - `byHash`: exact 32-hex asset hash -> canonical `/assets/images/<realFile>`
 *   (immune to occasional U+FFFD replacement chars injected by @docusaurus/faster
 *    HTML minifier at multi-byte UTF-8 chunk boundaries)
 * - `byStem`: lowercase filename stem -> array of `/assets/images/<realFile>`
 */
function buildAssetImageIndex(outDir) {
  const imgDir = path.join(outDir, 'assets', 'images');
  const byHash = new Map();
  const byStem = new Map();
  if (!fs.existsSync(imgDir)) {
    return {byHash, byStem};
  }
  for (const fileName of fs.readdirSync(imgDir)) {
    const ext = path.extname(fileName);
    const base = path.basename(fileName, ext);
    const relUrl = `/assets/images/${fileName}`;
    // Docusaurus/Rspack format: <name>-<8..32 hex hash><ext>
    const hashMatch = /^(.*)-([0-9a-f]{8,32})$/i.exec(base);
    if (hashMatch) {
      byHash.set(`${hashMatch[2].toLowerCase()}${ext.toLowerCase()}`, relUrl);
    }
    const stem = (hashMatch ? hashMatch[1] : base).toLowerCase();
    if (!byStem.has(stem)) {
      byStem.set(stem, []);
    }
    byStem.get(stem).push(relUrl);
  }
  return {byHash, byStem};
}

function canonicalizeAssetImageSrc(rawSrc, assetImageIndex, outDir) {
  const cleaned = rawSrc.replace(/\uFFFD/g, '');
  let decoded = cleaned;
  try {
    decoded = decodeURIComponent(cleaned);
  } catch {
    // keep cleaned
  }
  const relFile = decoded.replace(/^\/+/, '');
  if (fs.existsSync(path.join(outDir, relFile))) {
    return `/${relFile}`;
  }
  // Recover exact filename on disk via ASCII hash + extension
  const ext = path.extname(decoded).toLowerCase();
  const base = path.basename(decoded, path.extname(decoded));
  const hashMatch = /-([0-9a-f]{8,32})$/i.exec(base);
  if (hashMatch) {
    const exact = assetImageIndex.byHash.get(
      `${hashMatch[1].toLowerCase()}${ext}`,
    );
    if (exact) {
      return exact;
    }
  }
  return cleaned;
}

function emitInlinedImageToBuild(doc, decodedRelPath, outDir) {
  const absImg = path.resolve(path.dirname(doc.absSource), decodedRelPath);
  if (!fs.existsSync(absImg) || !fs.statSync(absImg).isFile()) {
    return null;
  }
  const buf = fs.readFileSync(absImg);
  const hash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 16);
  const ext = path.extname(absImg) || '.webp';
  const rawStem = path.basename(absImg, ext);
  const safeStem =
    rawStem.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') ||
    'image';
  const fileName = `${safeStem}-${hash}${ext}`;
  const outPath = path.join(outDir, 'assets', 'images', fileName);
  if (!fs.existsSync(outPath)) {
    fs.mkdirSync(path.dirname(outPath), {recursive: true});
    fs.writeFileSync(outPath, buf);
  }
  return `/assets/images/${fileName}`;
}

function stripNowrapWrappersInLine(line) {
  let cur = line;
  let prev;
  // Inline code spans match first and are kept verbatim so docs mentioning
  // `<NW>` or `<span style={{whiteSpace: 'nowrap'}}>` inside backticks stay intact.
  const tokenRe =
    /(`+)(?!`)[^\n]*?\1|<NW(\s+[^>]*)?>((?:(?!<\/?NW\b)[\s\S])*?)<\/NW>|<span\s+(?:style=\{\{\s*whiteSpace:\s*['"]nowrap['"]\s*\}\}|className=["'][^"']*\bmd-nowrap\b[^"']*["'])\s*>((?:(?!<\/?span\b)[\s\S])*?)<\/span>/g;
  const singleStrongRe = /^\s*<strong>((?:(?!<\/?strong\b)[\s\S])*)<\/strong>\s*$/i;

  do {
    prev = cur;
    cur = cur.replace(
      tokenRe,
      (match, codeTicks, nwAttrs, nwInner, spanInner) => {
        if (codeTicks) {
          return match;
        }
        if (nwInner !== undefined) {
          const isBold = /\b(?:b|bold)(?:\s*=\s*\{\s*true\s*\})?(?=[\s/>]|$)/.test(
            nwAttrs || '',
          );
          return isBold ? `**${nwInner}**` : nwInner;
        }
        const strongMatch = singleStrongRe.exec(spanInner);
        return strongMatch ? `**${strongMatch[1]}**` : spanInner;
      },
    );
  } while (cur !== prev);

  return cur;
}

function cleanMarkdownBody({
  doc,
  rawBody,
  allDocs,
  absPathToDoc,
  htmlRelativeImages,
  assetImageIndex,
  knowledgeGraphs,
  outDir,
}) {
  const lines = rawBody.split(/\r?\n/);
  const outputLines = [];
  let fence = null;
  let assetImgCursor = 0;

  const resolveImageUrl = (rawTarget) => {
    const unwrapped = rawTarget.trim().replace(/^<|>$/g, '').trim();
    if (/^https?:\/\//i.test(unwrapped)) {
      return unwrapped;
    }
    if (unwrapped.startsWith('/')) {
      return `${SITE_URL}${encodeUrlPath(unwrapped)}`;
    }
    let decoded = unwrapped;
    try {
      decoded = decodeURIComponent(unwrapped);
    } catch {
      // keep raw
    }

    // Relative image (e.g. assets/.../image.webp)
    if (assetImgCursor < htmlRelativeImages.length) {
      const resolvedSrc = htmlRelativeImages[assetImgCursor];
      assetImgCursor += 1;
      if (resolvedSrc.startsWith('/assets/images/')) {
        const canonical = canonicalizeAssetImageSrc(
          resolvedSrc,
          assetImageIndex,
          outDir,
        );
        return `${SITE_URL}${encodeUrlPath(canonical)}`;
      }
      // Small images (<10KB) are inlined by webpack/rspack as data URIs;
      // copy the original asset into build/assets/images/ so `.md` stays clean.
      if (resolvedSrc.startsWith('data:image/')) {
        const emitted = emitInlinedImageToBuild(doc, decoded, outDir);
        if (emitted) {
          return `${SITE_URL}${emitted}`;
        }
      }
    }

    // Fallback: emit directly from source disk if available, else match existing asset stem
    const emittedDirect = emitInlinedImageToBuild(doc, decoded, outDir);
    if (emittedDirect) {
      return `${SITE_URL}${emittedDirect}`;
    }
    const baseNoExt = path.basename(decoded, path.extname(decoded)).toLowerCase();
    const candidates = assetImageIndex.byStem.get(baseNoExt);
    if (candidates && candidates.length > 0) {
      return `${SITE_URL}${encodeUrlPath(candidates[0])}`;
    }
    return unwrapped;
  };

  const resolveLinkUrl = (rawTarget) => {
    const trimmed = rawTarget.trim();
    const unwrapped = trimmed.replace(/^<|>$/g, '').trim();
    if (
      !unwrapped ||
      unwrapped.startsWith('#') ||
      /^(https?:|mailto:|tel:)/i.test(unwrapped)
    ) {
      return rawTarget;
    }
    if (unwrapped.startsWith('/')) {
      return `${SITE_URL}${unwrapped}`;
    }

    // Relative .md / .mdx link -> map to public canonical URL
    const hashIdx = unwrapped.indexOf('#');
    const pathPart = hashIdx >= 0 ? unwrapped.slice(0, hashIdx) : unwrapped;
    const hashPart = hashIdx >= 0 ? unwrapped.slice(hashIdx) : '';
    if (/\.mdx?$/i.test(pathPart)) {
      let decodedPath = pathPart;
      try {
        decodedPath = decodeURIComponent(pathPart);
      } catch {
        // ignore malformed escapes
      }
      const absTarget = toPosix(
        path.resolve(path.dirname(doc.absSource), decodedPath),
      );
      const targetDoc = absPathToDoc.get(absTarget);
      if (targetDoc) {
        return `${SITE_URL}${targetDoc.permalink}${hashPart}`;
      }
    }
    return rawTarget;
  };

  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fence) {
        fence = {marker, len};
      } else if (fence.marker === marker && len >= fence.len) {
        fence = null;
      }
      outputLines.push(line);
      continue;
    }

    if (fence) {
      outputLines.push(line);
      continue;
    }

    // Strip top-level MDX imports outside code fences
    if (
      /^\s*import\s+.+\s+from\s+['"](?:@theme\/|@site\/|@docusaurus\/)[^'"]+['"];?\s*$/.test(
        line,
      )
    ) {
      continue;
    }

    // Strip blog truncate marker
    if (/^\s*<!--\s*truncate\s*-->\s*$/i.test(line)) {
      continue;
    }

    // Expand <DocCardList />
    if (/^\s*<DocCardList(?:\s[^<>]*)?(?:\s*\/>|>\s*<\/DocCardList>)\s*$/.test(line)) {
      const expanded = expandDocCardList(doc, allDocs);
      if (expanded) {
        outputLines.push(expanded);
      }
      continue;
    }

    // Expand <MindMap ... /> or <EngineeringBlueprint ... />
    if (/^\s*<MindMap\b[^>]*\/>\s*$/.test(line)) {
      const kg = knowledgeGraphs.get('thousand-gpu-cluster');
      if (kg) {
        outputLines.push(serializeKnowledgeGraphMarkdown(kg, 0));
      }
      continue;
    }
    if (/^\s*<EngineeringBlueprint\b[^>]*\/>\s*$/.test(line)) {
      const kg = knowledgeGraphs.get('ai-engineering');
      if (kg) {
        outputLines.push(serializeKnowledgeGraphMarkdown(kg, 0));
      }
      continue;
    }

    // Unwrap MDX nowrap tags (`<NW>`, `<NW b>`, `<span style={{whiteSpace: 'nowrap'}}>`)
    // outside inline code spans so standalone Markdown stays clean for LLMs.
    let transformed = stripNowrapWrappersInLine(line);

    // Rewrite Markdown images (outside code fences)
    transformed = transformed.replace(
      /!\[([^\]]*)\]\((<[^>]+>|[^)\s]+)(\s+"[^"]*")?\)/g,
      (_match, alt, target, titlePart) => {
        const resolved = resolveImageUrl(target);
        return `![${alt}](${resolved}${titlePart || ''})`;
      },
    );

    // Rewrite internal Markdown links (outside code fences, skipping images)
    transformed = transformed.replace(
      /(?<!!)\[([^\]]+)\]\((<[^>]+>|[^)\s]+)(\s+"[^"]*")?\)/g,
      (_match, text, target, titlePart) => {
        const resolved = resolveLinkUrl(target);
        return `[${text}](${resolved}${titlePart || ''})`;
      },
    );

    outputLines.push(transformed);
  }

  return outputLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildStandaloneMarkdown(doc, cleanBody) {
  const fmLines = [
    '---',
    `title: ${yamlScalar(doc.title)}`,
    `url: ${yamlScalar(doc.url)}`,
    `markdown_url: ${yamlScalar(doc.markdownUrl)}`,
    `type: ${yamlScalar(doc.type)}`,
    `section: ${yamlScalar(doc.section)}`,
    `category: ${yamlScalar(doc.categoryPath.join(' / '))}`,
  ];
  if (doc.column) {
    fmLines.push(`column: ${yamlScalar(doc.column)}`);
  }
  if (doc.publishedAt) {
    fmLines.push(`published: ${yamlScalar(doc.publishedAt)}`);
  }
  if (doc.updatedAt) {
    fmLines.push(`updated: ${yamlScalar(doc.updatedAt)}`);
  }
  if (doc.description) {
    fmLines.push(`description: ${yamlScalar(doc.description)}`);
  }
  if (doc.keywords.length > 0) {
    fmLines.push(
      `keywords: [${doc.keywords.map((kw) => yamlScalar(kw)).join(', ')}]`,
    );
  }
  fmLines.push('---');

  const bodyParts = [fmLines.join('\n'), ''];
  if (!bodyStartsWithH1(cleanBody)) {
    bodyParts.push(`# ${doc.title}`, '');
  }
  bodyParts.push(cleanBody, '');
  return bodyParts.join('\n');
}

function buildBundleText(bundle, docs) {
  const header = [
    `# ${SITE_TITLE} — ${bundle.title}`,
    '',
    `> ${bundle.description}`,
    `> 站点主页：${SITE_URL}`,
    `> 全站索引：${SITE_URL}/llms.txt`,
    `> 包含文章数：${docs.length}`,
    '',
  ];

  const sections = docs.map((doc) => {
    const meta = [
      '================================================================================',
      `TITLE: ${doc.title}`,
      `URL: ${doc.url}`,
      `MARKDOWN: ${doc.markdownUrl}`,
      `CATEGORY: ${doc.categoryPath.join(' / ')}`,
    ];
    if (doc.publishedAt) {
      meta.push(`PUBLISHED: ${doc.publishedAt}`);
    }
    if (doc.updatedAt) {
      meta.push(`UPDATED: ${doc.updatedAt}`);
    }
    if (doc.keywords.length > 0) {
      meta.push(`KEYWORDS: ${doc.keywords.join(', ')}`);
    }
    meta.push(
      '================================================================================',
      '',
      doc.cleanBody,
      '',
    );
    return meta.join('\n');
  });

  return `${header.join('\n')}\n${sections.join('\n')}`;
}

function buildLlmsTxt({allDocs, bundleSummaries}) {
  const kgEndpointLines = COLUMN_DEFS.map(
    (col) =>
      `- [${col.kgTitle}](${SITE_URL}${col.kgEndpoint}): 专栏章节依赖关系、已发布/规划状态与核心重点结构化图谱`,
  );
  const lines = [
    `# ${SITE_TITLE} (johng.cn)`,
    '',
    `> ${SITE_DESCRIPTION}`,
    '',
    '## 机器可读入口 (Machine-Readable Endpoints)',
    '',
    `- [全站搜索索引 (JSON)](${SITE_URL}/search-index.json): 包含全部 ${allDocs.length} 篇公开内容的 URL、Markdown 链接、分类、H2/H3 章节大纲、关键词、估算 Token 与更新时间（schemaVersion: ${SCHEMA_VERSION}）`,
    ...kgEndpointLines,
    `- [全站更新订阅 (Atom XML)](${SITE_URL}/feed.xml) / [JSON Feed](${SITE_URL}/feed.json): 覆盖全部公开技术文档与博客随笔`,
    `- 约定：任意公开文章页面 URL 追加 \`.md\` 即可直接获取对应的纯净 Markdown 原文（例如 \`${SITE_URL}/ai/agents-deep-dive-from-llm-to-autonomous-agents.md\`）。`,
    '',
    '## 按主题打包的全文上下文 (Topic Bundles)',
    '',
    `> 为避免单文件过大超过上下文限制，全站公开正文按主题拆分为 ${TOPIC_BUNDLES.length} 个可直接载入的聚合文本：`,
    '',
  ];

  for (const b of bundleSummaries) {
    lines.push(
      `- [${b.title}](${b.url}): ${b.description}（${b.docCount} 篇，${formatBytes(b.bytes)}）`,
    );
  }
  lines.push('');

  const formatDocLine = (doc) => {
    const desc = doc.description ? `: ${doc.description}` : '';
    return `- [${doc.title}](${doc.markdownUrl})${desc}`;
  };

  // 1. 独立技术专栏
  for (const colDef of COLUMN_DEFS) {
    const colDocs = allDocs.filter(
      (d) => d.columnId === colDef.id && !d.isCategoryIndex,
    );
    if (colDocs.length > 0) {
      lines.push(`## ${colDef.columnName}`, '');
      for (const doc of colDocs) {
        lines.push(formatDocLine(doc));
      }
      lines.push('');
    }
  }

  // 2. 技术主栏目（除独立技术专栏、生活笔记、个人博客外）
  const technicalSections = [
    'AI技术',
    '云原生',
    '可观测性',
    '技术架构',
    '开发语言',
    '数据库与中间件',
    '操作系统和网络',
    '技术管理',
    '日常笔记',
  ];

  for (const sectionName of technicalSections) {
    const sectionDocs = allDocs.filter(
      (d) =>
        d.type === 'doc' &&
        !d.isDedicatedColumn &&
        !d.isCategoryIndex &&
        d.section === sectionName,
    );
    if (sectionDocs.length === 0) {
      continue;
    }
    lines.push(`## ${sectionName}`, '');
    if (sectionName === 'AI技术') {
      // Group AI技术 by second-level subcategory for fast navigation
      const groups = new Map();
      for (const doc of sectionDocs) {
        const sub = doc.categoryPath[1] || '其他';
        if (!groups.has(sub)) {
          groups.set(sub, []);
        }
        groups.get(sub).push(doc);
      }
      for (const [subName, items] of groups.entries()) {
        lines.push(`### ${subName}`, '');
        for (const doc of items) {
          lines.push(formatDocLine(doc));
        }
        lines.push('');
      }
    } else {
      for (const doc of sectionDocs) {
        lines.push(formatDocLine(doc));
      }
      lines.push('');
    }
  }

  // 3. Optional（遵循 llmstxt.org 规范，放置生活笔记与个人随笔）
  const optionalDocs = allDocs.filter(
    (d) =>
      !d.isCategoryIndex && (d.section === '生活笔记' || d.type === 'blog'),
  );
  if (optionalDocs.length > 0) {
    lines.push('## Optional', '');
    lines.push('### 生活笔记与个人博客', '');
    for (const doc of optionalDocs) {
      lines.push(formatDocLine(doc));
    }
    lines.push('');
  }

  return `${lines.join('\n').trim()}\n`;
}

function isColumnLandingDoc(doc) {
  if (doc.type !== 'doc' || !doc.relSource.startsWith('docs/docs/')) {
    return false;
  }
  if (doc.isCategoryIndex) {
    return true;
  }
  if (/<DocCardList\b|<MindMap\b|<EngineeringBlueprint\b/.test(doc.rawBody || '')) {
    return true;
  }
  const dirBase = path.posix.basename(path.posix.dirname(doc.relSource));
  const fileStem = path.posix.basename(
    doc.relSource,
    path.posix.extname(doc.relSource),
  );
  return fileStem === dirBase;
}

function collectColumnGeoEntries(docsList) {
  const byDir = new Map();
  const landingPermalinks = new Set();

  // 1. Auto-discover all directories that own a landing page + slug
  for (const doc of docsList) {
    if (!isColumnLandingDoc(doc)) {
      continue;
    }
    const dirRel = path.posix.dirname(doc.relSource);
    if (!dirRel.startsWith('docs/docs/')) {
      continue;
    }
    landingPermalinks.add(doc.permalink);
    if (byDir.has(dirRel)) {
      continue;
    }
    const dirBase = path.posix.basename(dirRel);
    const shortLabel = stripNumberPrefix(dirBase) || doc.title;
    const slug = normalizePermalink(doc.permalink);
    const homeColDef = COLUMN_DEF_BY_HOME.get(slug);
    const matchedColDef = matchColumnDefByRelSource(dirRel);
    byDir.set(dirRel, {
      id: slug,
      slug,
      dirRel,
      title: doc.title,
      shortLabel: homeColDef ? homeColDef.columnName : shortLabel,
      description: doc.description || '',
      llmsPath: `${slug}.llms.txt`,
      llmsUrl: `${SITE_URL}${slug}.llms.txt`,
      landingPermalink: slug,
      landingDoc: doc,
      hasOwnPage: true,
      isPureCategoryIndex: doc.isCategoryIndex,
      isThousandGpu: Boolean(doc.isThousandGpu),
      isDedicatedColumn: Boolean(matchedColDef),
      columnHomeId: matchedColDef ? matchedColDef.homePath : null,
    });
  }

  // 2. Merge explicit high-frequency level-2 directories without landing pages
  for (const def of EXTRA_COLUMN_LLMS_DEFS) {
    const dirRel = toPosix(def.dirRel);
    if (byDir.has(dirRel)) {
      continue;
    }
    const prefix = `${dirRel}/`;
    const hasAnyDoc = docsList.some((d) => d.relSource.startsWith(prefix));
    if (!hasAnyDoc) {
      continue;
    }
    const slug = normalizePermalink(def.slug);
    const matchedColDef = matchColumnDefByRelSource(dirRel);
    byDir.set(dirRel, {
      id: slug,
      slug,
      dirRel,
      title: def.title,
      shortLabel: def.shortLabel,
      description: def.description || '',
      llmsPath: `${slug}.llms.txt`,
      llmsUrl: `${SITE_URL}${slug}.llms.txt`,
      landingPermalink: null,
      landingDoc: null,
      hasOwnPage: false,
      isPureCategoryIndex: false,
      isThousandGpu: dirRel.includes(THOUSAND_GPU_DIR_MARKER),
      isDedicatedColumn: Boolean(matchedColDef),
      columnHomeId: matchedColDef ? matchedColDef.homePath : null,
    });
  }

  const columns = [...byDir.values()].sort((a, b) =>
    compareRelPaths(a.dirRel, b.dirRel),
  );
  const colById = new Map(columns.map((c) => [c.id, c]));

  // 3. Link parent/child hierarchy & attach substantive articles
  for (const col of columns) {
    col.childIds = [];
    let cur = path.posix.dirname(col.dirRel);
    let parentId = null;
    while (cur && cur !== '.' && cur !== 'docs/docs' && cur.startsWith('docs/docs/')) {
      const parentCol = byDir.get(cur);
      if (parentCol) {
        parentId = parentCol.id;
        break;
      }
      const next = path.posix.dirname(cur);
      if (next === cur) {
        break;
      }
      cur = next;
    }
    col.parentId = parentId;

    const prefix = `${col.dirRel}/`;
    col.articles = docsList.filter(
      (d) =>
        d.relSource.startsWith(prefix) && !landingPermalinks.has(d.permalink),
    );
    col.docCount = col.articles.length;
    col.categoryPath = col.dirRel
      .replace(/^docs\/docs\/?/, '')
      .split('/')
      .filter(Boolean)
      .map(stripNumberPrefix);

    let latestUpdated = null;
    const bundleSet = new Set();
    for (const art of col.articles) {
      const d = art.updatedAt || art.publishedAt;
      if (d && (!latestUpdated || d > latestUpdated)) {
        latestUpdated = d;
      }
      if (art.topicBundle) {
        bundleSet.add(art.topicBundle);
      }
    }
    if (!latestUpdated && col.landingDoc) {
      latestUpdated =
        col.landingDoc.updatedAt || col.landingDoc.publishedAt || null;
    }
    col.latestUpdated = latestUpdated;
    col.topicBundles = [...bundleSet];
    col.firstDocPermalink = col.articles[0]?.permalink || col.landingPermalink || null;
  }

  for (const col of columns) {
    if (col.parentId && colById.has(col.parentId)) {
      colById.get(col.parentId).childIds.push(col.id);
    }
  }
  for (const col of columns) {
    col.childIds.sort((aId, bId) =>
      compareRelPaths(colById.get(aId).dirRel, colById.get(bId).dirRel),
    );
  }

  return {columns, colById, colByDir: byDir};
}

function buildColumnGeoGlobalData(columnGeoState) {
  const {columns, colByDir} = columnGeoState;
  const columnsById = {};
  const dirToColumnId = {};
  const permalinkToColumnId = {};
  const cardByParentAndLabel = {};

  for (const col of columns) {
    columnsById[col.id] = {
      id: col.id,
      slug: col.slug,
      title: col.title,
      shortLabel: col.shortLabel,
      description: col.description || '',
      llmsPath: col.llmsPath,
      landingPermalink: col.landingPermalink,
      parentId: col.parentId,
      childIds: col.childIds,
      docCount: col.docCount,
      hasOwnPage: col.hasOwnPage,
      isThousandGpu: col.isThousandGpu,
      isDedicatedColumn: col.isDedicatedColumn,
      columnHomeId: col.columnHomeId,
      dirRel: col.dirRel,
    };
    dirToColumnId[col.dirRel] = col.id;
    if (col.landingPermalink) {
      permalinkToColumnId[col.landingPermalink] = col.id;
    }
    const immediateParentDir = path.posix.dirname(col.dirRel);
    const parentCol = colByDir.get(immediateParentDir);
    if (parentCol) {
      const dirLabel = stripNumberPrefix(path.posix.basename(col.dirRel));
      cardByParentAndLabel[`${parentCol.id}::${dirLabel}`] = col.id;
      if (col.shortLabel !== dirLabel) {
        cardByParentAndLabel[`${parentCol.id}::${col.shortLabel}`] = col.id;
      }
    }
  }

  return {
    columnsById,
    dirToColumnId,
    permalinkToColumnId,
    cardByParentAndLabel,
  };
}

function resolveDocNearestColumnId(doc, colByDir) {
  if (!doc || doc.type !== 'doc' || !doc.relSource.startsWith('docs/docs/')) {
    return null;
  }
  let cur = path.posix.dirname(doc.relSource);
  while (cur && cur !== '.' && cur.startsWith('docs/docs/')) {
    const col = colByDir.get(cur);
    if (col) {
      return col.id;
    }
    const next = path.posix.dirname(cur);
    if (next === cur) {
      break;
    }
    cur = next;
  }
  return null;
}

function buildColumnLlmsTxt(col, {colById, bundleById, getDocStats}) {
  const stats = col.articles.map((doc) => ({doc, ...getDocStats(doc)}));
  const totalTokens = stats.reduce((sum, s) => sum + s.estimatedTokens, 0);
  const parentCol = col.parentId ? colById.get(col.parentId) : null;
  const childCols = col.childIds.map((id) => colById.get(id)).filter(Boolean);

  const lines = [`# ${SITE_TITLE} — ${col.title}`, ''];
  if (col.description) {
    lines.push(`> ${col.description}`, '');
  }

  lines.push('## 栏目元信息 (Column Metadata)', '');
  lines.push(`- 栏目路径：${col.categoryPath.join(' / ')}`);
  if (col.landingPermalink) {
    lines.push(`- 栏目主页：${SITE_URL}${col.landingPermalink}`);
    if (!col.isPureCategoryIndex) {
      lines.push(`- 栏目导读 (Markdown)：${SITE_URL}${col.landingPermalink}.md`);
    }
  }
  const updatedSuffix = col.latestUpdated
    ? `，最近更新：${col.latestUpdated}`
    : '';
  lines.push(
    `- 收录文章：${col.docCount} 篇（总计约 ${totalTokens.toLocaleString('en-US')} tokens${updatedSuffix}）`,
  );
  if (parentCol) {
    lines.push(`- 上级栏目索引：[${parentCol.title}](${parentCol.llmsUrl})`);
  }
  lines.push(`- 全站总索引：${SITE_URL}/llms.txt`);

  const relevantBundles = col.topicBundles
    .map((id) => bundleById.get(id))
    .filter(Boolean);
  if (relevantBundles.length === 1) {
    const b = relevantBundles[0];
    lines.push(
      `- 对应全文聚合包：[${b.title}](${b.url})（${b.docCount} 篇，${formatBytes(b.bytes)}）`,
    );
  } else if (relevantBundles.length > 1) {
    const links = relevantBundles
      .map((b) => `[${b.title}](${b.url})`)
      .join(' / ');
    lines.push(`- 相关全文聚合包：${links}`);
  }
  lines.push(
    '- 阅读协议：本文件为轻量级栏目导航索引（不含文章全文）。建议 AI Agent 先根据下方文章摘要与核心章节大纲筛选 1~3 篇最相关文章，再直接拉取对应的 `.md` 原文链接。',
  );
  lines.push('');

  if (childCols.length > 0) {
    lines.push('## 子栏目索引 (Sub-Column Indexes)', '');
    for (const child of childCols) {
      const childTokens = child.articles.reduce(
        (sum, d) => sum + getDocStats(d).estimatedTokens,
        0,
      );
      const desc = child.description ? `：${child.description}` : '';
      lines.push(
        `- [${child.title}](${child.llmsUrl})（${child.docCount} 篇，约 ${childTokens.toLocaleString('en-US')} tokens）${desc}`,
      );
    }
    lines.push('');
  }

  lines.push('## 收录文章 (Articles)', '');

  // Group articles by relative subdirectory path inside this column
  const colPrefix = `${col.dirRel}/`;
  const groups = new Map();
  for (const entry of stats) {
    const relInside = entry.doc.relSource.slice(colPrefix.length);
    const subDir = path.posix.dirname(relInside);
    const groupKey = subDir === '.' ? '' : subDir;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, []);
    }
    groups.get(groupKey).push(entry);
  }

  const orderedKeys = [...groups.keys()].sort((a, b) => {
    if (a === '') {
      return -1;
    }
    if (b === '') {
      return 1;
    }
    return compareRelPaths(a, b);
  });

  const hasNamedGroups = orderedKeys.some((k) => k !== '');
  for (const key of orderedKeys) {
    if (hasNamedGroups) {
      const headingLabel =
        key === ''
          ? '本栏目直属文章'
          : key
              .split('/')
              .map(stripNumberPrefix)
              .filter(Boolean)
              .join(' / ');
      lines.push(`### ${headingLabel}`, '');
    }

    for (const {doc, headings, estimatedTokens} of groups.get(key)) {
      const metaBits = [];
      const day = doc.updatedAt || doc.publishedAt;
      if (day) {
        metaBits.push(`更新：${day}`);
      }
      metaBits.push(`约 ${estimatedTokens.toLocaleString('en-US')} tokens`);
      lines.push(
        `- [${doc.title}](${doc.markdownUrl})（${metaBits.join('，')}）`,
      );
      if (doc.description) {
        lines.push(`  - 摘要：${doc.description}`);
      }
      const h2List = headings
        .filter((h) => h.level === 2)
        .map((h) => h.text)
        .filter(Boolean);
      const outlineSource =
        h2List.length > 0
          ? h2List
          : headings.map((h) => h.text).filter(Boolean);
      if (outlineSource.length > 0) {
        const capped = outlineSource.slice(0, 6);
        const more = outlineSource.length > 6 ? ' 等' : '';
        lines.push(`  - 核心章节：${capped.join(' | ')}${more}`);
      }
      if (doc.keywords && doc.keywords.length > 0) {
        lines.push(`  - 关键词：${doc.keywords.slice(0, 8).join(', ')}`);
      }
    }
    lines.push('');
  }

  return `${lines.join('\n').trim()}\n`;
}

function buildAtomFeed(articles, generatedAt) {
  const recent = articles.slice(0, 60);
  const latestUpdated =
    (recent[0] && formatDateRfc3339(recent[0].updatedAt || recent[0].publishedAt)) ||
    generatedAt;

  const entries = recent
    .map((doc) => {
      const updated = formatDateRfc3339(doc.updatedAt || doc.publishedAt);
      const published = formatDateRfc3339(doc.publishedAt || doc.updatedAt);
      const categories = [doc.section, ...doc.keywords.slice(0, 5)]
        .filter(Boolean)
        .map((term) => `    <category term="${escapeXml(term)}"/>`)
        .join('\n');
      return [
        '  <entry>',
        `    <id>${escapeXml(doc.url)}</id>`,
        `    <title>${escapeXml(doc.title)}</title>`,
        `    <link rel="alternate" type="text/html" href="${escapeXml(doc.url)}"/>`,
        `    <link rel="alternate" type="text/markdown" href="${escapeXml(doc.markdownUrl)}"/>`,
        `    <published>${escapeXml(published)}</published>`,
        `    <updated>${escapeXml(updated)}</updated>`,
        `    <author><name>${escapeXml(AUTHOR_NAME)}</name><uri>${escapeXml(AUTHOR_URL)}</uri></author>`,
        `    <summary type="text">${escapeXml(doc.description || doc.title)}</summary>`,
        categories,
        '  </entry>',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="zh-CN">',
    `  <id>${SITE_URL}/</id>`,
    `  <title>${escapeXml(SITE_TITLE)}</title>`,
    `  <subtitle>${escapeXml(SITE_DESCRIPTION)}</subtitle>`,
    `  <updated>${escapeXml(latestUpdated)}</updated>`,
    `  <link rel="self" type="application/atom+xml" href="${SITE_URL}/feed.xml"/>`,
    `  <link rel="alternate" type="text/html" href="${SITE_URL}/"/>`,
    `  <author><name>${escapeXml(AUTHOR_NAME)}</name><uri>${escapeXml(AUTHOR_URL)}</uri></author>`,
    entries,
    '</feed>',
    '',
  ].join('\n');
}

function buildJsonFeed(articles) {
  return {
    version: 'https://jsonfeed.org/version/1.1',
    title: SITE_TITLE,
    home_page_url: `${SITE_URL}/`,
    feed_url: `${SITE_URL}/feed.json`,
    description: SITE_DESCRIPTION,
    language: 'zh-CN',
    authors: [{name: AUTHOR_NAME, url: AUTHOR_URL}],
    items: articles.map((doc) => ({
      id: doc.url,
      url: doc.url,
      title: doc.title,
      summary: doc.description || '',
      date_published: doc.publishedAt ? formatDateRfc3339(doc.publishedAt) : undefined,
      date_modified: doc.updatedAt ? formatDateRfc3339(doc.updatedAt) : undefined,
      tags: doc.keywords.length > 0 ? doc.keywords : [doc.section],
      _johng_markdown_url: doc.markdownUrl,
      _johng_section: doc.section,
      _johng_category_path: doc.categoryPath,
      _johng_estimated_tokens: doc.estimatedTokens,
    })),
  };
}

function ensureWriteFile(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), {recursive: true});
  fs.writeFileSync(targetPath, content, 'utf8');
}

function permalinkToHtmlPath(outDir, permalink) {
  if (permalink === '/') {
    return path.join(outDir, 'index.html');
  }
  const rel = permalink.replace(/^\/+/, '');
  const flatHtml = path.join(outDir, `${rel}.html`);
  if (fs.existsSync(flatHtml)) {
    return flatHtml;
  }
  return path.join(outDir, rel, 'index.html');
}

function permalinkToMdPath(outDir, permalink) {
  if (permalink === '/') {
    return path.join(outDir, 'index.md');
  }
  const rel = permalink.replace(/^\/+/, '');
  return path.join(outDir, `${rel}.md`);
}

const HOMEPAGE_COLUMN_HOME = '/ai/infra';

const HOMEPAGE_RECENT_LIMIT = 8;
// A column gets a button only when one of its articles is inside this
// window. The homepage then drops the older buttons that do not fit on
// the title row. Each button still lists that column's own latest articles.
const HOMEPAGE_RECENT_POOL = 24;

function homepageFilterColumn(doc) {
  if (doc.isDedicatedColumn && doc.columnId) {
    const colDef = COLUMN_DEFS.find((c) => c.id === doc.columnId);
    if (colDef) {
      return {id: colDef.shortId, label: colDef.shortLabel};
    }
  }
  const section = doc.section || '技术文档';
  // AI技术 is one navbar item but several large sibling columns. The pill
  // shows only the column name; the article row still carries the full
  // "AI技术 · …" chip. Other sections are already a single column.
  if (section === 'AI技术') {
    const sub = doc.categoryPath[1];
    if (sub) {
      return {id: `ai:${sub}`, label: sub};
    }
  }
  return {id: `section:${section}`, label: section};
}

function isHomepageFeedIndexPage(doc) {
  if (doc.isCategoryIndex) {
    return true;
  }
  return /<DocCardList\b|<MindMap\b|<EngineeringBlueprint\b/.test(
    doc.rawBody || '',
  );
}

function extractPlainExcerpt(doc, maxLen = 110) {
  const rawDesc = String(doc.description || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (rawDesc) {
    return rawDesc.length > maxLen
      ? `${rawDesc.slice(0, maxLen).trimEnd()}…`
      : rawDesc;
  }
  const source = String(doc.rawBody || '').split(/<!--\s*truncate\s*-->/i)[0];
  const stripped = source
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^import\s+[^\r\n]+$/gm, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/!\[[^\]]*\]\(<[^>]*>\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s+.*$/gm, ' ')
    .replace(/^>\s?/gm, '')
    .replace(/[*_`~]/g, '');

  const firstParagraph = stripped
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .find((p) => p.length >= 12);
  if (!firstParagraph) {
    return '';
  }
  return firstParagraph.length > maxLen
    ? `${firstParagraph.slice(0, maxLen).trimEnd()}…`
    : firstParagraph;
}

function resolveHomepageEffectiveDate(doc) {
  return doc.updatedAt || doc.publishedAt || '';
}

function classifyHomepageDoc(doc) {
  if (doc.isDedicatedColumn && doc.columnId) {
    const colDef = COLUMN_DEFS.find((c) => c.id === doc.columnId);
    return {
      category: colDef ? colDef.shortLabel : '技术专栏',
      subCategory: doc.categoryPath[doc.categoryPath.length - 1] || '专栏文章',
      tone: 'cluster',
    };
  }
  if (doc.relSource.startsWith('docs/docs/1000-AI技术/200-应用开发/')) {
    const sub = doc.categoryPath[2];
    const leaf = doc.categoryPath[3];
    return {
      category: sub ? `AI技术 · ${sub}` : 'AI技术 · 应用开发',
      subCategory: leaf || (sub ? '应用开发' : ''),
      tone: 'ai-app',
    };
  }
  if (doc.section === 'AI技术') {
    const sub = doc.categoryPath[1];
    return {
      category: sub ? `AI技术 · ${sub}` : 'AI技术',
      subCategory: doc.categoryPath[2] || '',
      tone: 'infra',
    };
  }
  return {
    category: doc.section || '技术文档',
    subCategory: doc.categoryPath[1] || '',
    tone:
      doc.section === '云原生' || doc.section === '可观测性'
        ? 'infra'
        : 'other',
  };
}

function buildHomepageColumn(colDef, knowledgeGraph, docsList) {
  const publishedPermalinks = new Set(docsList.map((d) => d.permalink));
  const columnDocsByTitle = new Map();
  let columnHomeDoc = null;
  for (const doc of docsList) {
    if (doc.permalink === colDef.homePath) {
      columnHomeDoc = doc;
    }
    if (doc.columnId === colDef.id) {
      columnDocsByTitle.set(doc.title.trim(), doc);
    }
  }

  function inspectChapterLeaves(node, acc) {
    if (!node.children || node.children.length === 0) {
      acc.totalCount += 1;
      if (node.href) {
        const normalized = normalizePermalink(node.href);
        if (publishedPermalinks.has(normalized)) {
          acc.liveCount += 1;
          if (!acc.firstLiveHref) {
            acc.firstLiveHref = normalized;
          }
        }
      }
      return acc;
    }
    for (const child of node.children) {
      inspectChapterLeaves(child, acc);
    }
    return acc;
  }

  const rawChapters = Array.isArray(knowledgeGraph?.children)
    ? knowledgeGraph.children
    : [];

  let totalLive = 0;
  let totalPlanned = 0;

  const chapters = rawChapters.map((chapter, idx) => {
    const stats = inspectChapterLeaves(chapter, {
      liveCount: 0,
      totalCount: 0,
      firstLiveHref: null,
    });
    totalLive += stats.liveCount;
    totalPlanned += stats.totalCount;

    const explicitHref = chapter.chapterHref
      ? normalizePermalink(chapter.chapterHref)
      : null;
    const landingDoc = columnDocsByTitle.get(String(chapter.title || '').trim());
    const href =
      (explicitHref && publishedPermalinks.has(explicitHref) && explicitHref) ||
      (landingDoc && landingDoc.permalink) ||
      explicitHref ||
      stats.firstLiveHref ||
      colDef.homePath;

    let status = 'plan';
    if (stats.totalCount > 0 && stats.liveCount >= stats.totalCount) {
      status = 'done';
    } else if (stats.liveCount > 0) {
      status = 'wip';
    }

    const cleanTitle = String(chapter.title || '')
      .replace(/^[一二三四五六七八九十百]+[、.．]\s*/, '')
      .trim();

    return {
      id: chapter.id || `c${idx + 1}`,
      index: idx + 1,
      code: `CHAPTER ${String(idx + 1).padStart(2, '0')}`,
      title: cleanTitle,
      summary: String(chapter.summary || '').trim(),
      href,
      liveCount: stats.liveCount,
      totalCount: stats.totalCount,
      status,
      draft: chapter.draft === true,
    };
  });

  return {
    id: colDef.shortId,
    navLabel: colDef.navLabel,
    title: columnHomeDoc?.title || colDef.defaultTitle,
    subtitle:
      columnHomeDoc?.description ||
      String(knowledgeGraph?.summary || '').trim(),
    href: colDef.homePath,
    liveCount: totalLive,
    totalCount: totalPlanned,
    chapters,
  };
}

function collectFeedDocs(docsList) {
  return docsList
    .filter((d) => !isHomepageFeedIndexPage(d))
    .map((d) => ({
      doc: d,
      effectiveDate: resolveHomepageEffectiveDate(d),
    }))
    .sort((a, b) => {
      if (b.effectiveDate !== a.effectiveDate) {
        return b.effectiveDate.localeCompare(a.effectiveDate);
      }
      const pubA = a.doc.publishedAt || '';
      const pubB = b.doc.publishedAt || '';
      if (pubB !== pubA) {
        return pubB.localeCompare(pubA);
      }
      if (!a.effectiveDate && !b.effectiveDate) {
        return compareRelPaths(a.doc.relSource, b.doc.relSource);
      }
      return compareRelPaths(b.doc.relSource, a.doc.relSource);
    });
}

function buildUpdatesPageData(feedDocs) {
  const rootMap = new Map();

  const articles = feedDocs.map(({doc, effectiveDate}) => {
    const meta = classifyHomepageDoc(doc);
    const pathLabels =
      Array.isArray(doc.categoryPath) && doc.categoryPath.length > 0
        ? doc.categoryPath
        : [doc.section || '未分类'];
    const rawSegments = Array.isArray(doc.rawDirSegments)
      ? doc.rawDirSegments
      : [];

    let levelMap = rootMap;
    for (let i = 0; i < pathLabels.length; i += 1) {
      const label = pathLabels[i];
      const id = pathLabels.slice(0, i + 1).join('/');
      const sortKey = rawSegments[i] || label;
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
      levelMap = node.childrenMap;
    }

    return {
      title: doc.title,
      permalink: doc.permalink,
      excerpt: extractPlainExcerpt(doc, 140),
      category: meta.category,
      subCategory: meta.subCategory,
      tone: meta.tone,
      categoryPath: pathLabels,
      updatedAt: effectiveDate,
      publishedAt: doc.publishedAt || '',
    };
  });

  function serializeCategoryLevel(levelMap) {
    return [...levelMap.values()]
      .sort((a, b) => compareRelPaths(a.sortKey, b.sortKey))
      .map((node) => {
        const children = serializeCategoryLevel(node.childrenMap);
        return {
          id: node.id,
          label: node.label,
          count: node.count,
          ...(children.length > 0 ? {children} : {}),
        };
      });
  }

  const categories = serializeCategoryLevel(rootMap);

  return {
    stats: {
      totalCount: articles.length,
      categoryCount: categories.length,
      latestDate: articles[0]?.updatedAt || '',
    },
    categories,
    articles,
  };
}

function buildHomepageData({knowledgeGraphs, docsList, blogList, feedDocs}) {
  const resolvedFeedDocs = feedDocs || collectFeedDocs(docsList);

  const toArticleItem = ({doc, effectiveDate}) => {
    const meta = classifyHomepageDoc(doc);
    return {
      title: doc.title,
      permalink: doc.permalink,
      excerpt: extractPlainExcerpt(doc, 130),
      category: meta.category,
      subCategory: meta.subCategory,
      tone: meta.tone,
      date: effectiveDate,
    };
  };

  const articlesByColumn = new Map();
  for (const entry of resolvedFeedDocs) {
    const column = homepageFilterColumn(entry.doc);
    let articles = articlesByColumn.get(column.id);
    if (!articles) {
      articles = [];
      articlesByColumn.set(column.id, articles);
    }
    if (articles.length < HOMEPAGE_RECENT_LIMIT) {
      articles.push(entry);
    }
  }

  const recentPool = resolvedFeedDocs.slice(0, HOMEPAGE_RECENT_POOL);
  const recentGroups = new Map();
  for (const entry of recentPool) {
    const column = homepageFilterColumn(entry.doc);
    if (recentGroups.has(column.id)) {
      continue;
    }
    recentGroups.set(column.id, {
      id: column.id,
      label: column.label,
      newest: entry.effectiveDate || '',
      order: recentGroups.size,
    });
  }
  const groupsByLabel = new Map();
  for (const group of recentGroups.values()) {
    const same = groupsByLabel.get(group.label) || [];
    same.push(group);
    groupsByLabel.set(group.label, same);
  }
  for (const same of groupsByLabel.values()) {
    if (same.length < 2) {
      continue;
    }
    for (const group of same) {
      if (group.id.startsWith('ai:')) {
        group.label = `AI · ${group.label}`;
      }
    }
  }
  const recentCategoryTabs = [...recentGroups.values()].sort((a, b) => {
    if (a.newest !== b.newest) {
      return b.newest.localeCompare(a.newest);
    }
    return a.order - b.order;
  });
  const recentTabs = [
    {
      id: 'all',
      label: '全部',
      articles: resolvedFeedDocs.slice(0, HOMEPAGE_RECENT_LIMIT).map(toArticleItem),
    },
    ...recentCategoryTabs.map((tab) => ({
      id: tab.id,
      label: tab.label,
      articles: (articlesByColumn.get(tab.id) || []).map(toArticleItem),
    })),
  ];

  const recentBlogs = blogList.slice(0, 6).map((post) => ({
    title: post.title,
    permalink: post.permalink,
    excerpt: extractPlainExcerpt(post, 90),
    date: post.publishedAt || post.updatedAt || '',
  }));

  const sectionCount = new Set(resolvedFeedDocs.map((entry) => entry.doc.section)).size;
  const columns = COLUMN_DEFS.map((colDef) =>
    buildHomepageColumn(colDef, knowledgeGraphs.get(colDef.id), docsList),
  );

  return {
    stats: {
      docCount: resolvedFeedDocs.length,
      blogCount: blogList.length,
      sectionCount,
    },
    column: columns[0],
    columns,
    recentTabs,
    recentBlogs,
  };
}

function aiReadyPlugin(context) {
  const siteDir = context.siteDir;
  let collectedDocs = [];
  let columnGeoState = null;
  let devSearchCache = null;

  function getDevSearchPayload() {
    if (!devSearchCache && collectedDocs.length > 0) {
      const payload = buildSearchPayload({
        collectedDocs,
        columnGeoState,
        classifyHomepageDoc,
        extractPlainExcerpt,
        compareRelPaths,
        stripNowrapWrappersInLine,
      });
      devSearchCache = {
        metaJson: JSON.stringify(payload.meta),
        vocabJson: JSON.stringify(payload.vocab),
        postingsJson: payload.postingsShards.map((shard) =>
          JSON.stringify(shard),
        ),
        docsJson: payload.docSections.map((sec) => JSON.stringify(sec)),
      };
    }
    return devSearchCache;
  }

  function loadKnowledgeGraphs() {
    const map = new Map();
    for (const colDef of COLUMN_DEFS) {
      const kgPath = path.join(siteDir, colDef.kgJsonRelPath);
      if (fs.existsSync(kgPath)) {
        map.set(colDef.id, JSON.parse(fs.readFileSync(kgPath, 'utf8')));
      }
    }
    return map;
  }

  function renderDevDocumentMarkdown(doc) {
    const knowledgeGraphs = loadKnowledgeGraphs();
    const absPathToDoc = new Map(collectedDocs.map((d) => [d.absSource, d]));
    const buildDir = path.join(siteDir, 'build');
    const assetImageIndex = buildAssetImageIndex(buildDir);
    let htmlRelativeImages = [];
    const htmlPath = permalinkToHtmlPath(buildDir, doc.permalink);
    if (fs.existsSync(htmlPath)) {
      const html = fs.readFileSync(htmlPath, 'utf8');
      htmlRelativeImages = extractHtmlRelativeImages(
        extractMarkdownHtmlSlice(html, doc.type),
      );
    }
    const freshRaw = fs.existsSync(doc.absSource)
      ? stripFrontMatter(fs.readFileSync(doc.absSource, 'utf8'))
      : doc.rawBody;
    const cleanBody = cleanMarkdownBody({
      doc,
      rawBody: freshRaw,
      allDocs: collectedDocs,
      absPathToDoc,
      htmlRelativeImages,
      assetImageIndex,
      knowledgeGraphs,
      outDir: buildDir,
    });
    return buildStandaloneMarkdown(doc, cleanBody);
  }

  return {
    name: 'ai-ready',

    configureWebpack(_config, isServer) {
      if (isServer || process.env.NODE_ENV !== 'development') {
        return {};
      }
      return {
        devServer: {
          setupMiddlewares: (middlewares, devServer) => {
            middlewares.unshift({
              name: 'ai-ready-dev-endpoints',
              middleware: (req, res, next) => {
                if (req.method !== 'GET' && req.method !== 'HEAD') {
                  next();
                  return;
                }
                const rawUrl = req.url || '';
                const pathnameOnly = rawUrl.split('?')[0];
                let decodedPath = pathnameOnly;
                try {
                  decodedPath = decodeURIComponent(pathnameOnly);
                } catch {
                  // keep raw
                }

                const sendText = (contentType, body) => {
                  res.statusCode = 200;
                  res.setHeader('Content-Type', `${contentType}; charset=utf-8`);
                  res.setHeader('Cache-Control', 'no-store');
                  if (req.method === 'HEAD') {
                    res.end();
                  } else {
                    res.end(body);
                  }
                };

                // 1. Single article `GET /<permalink>.md` (live from source Markdown)
                if (decodedPath.endsWith('.md')) {
                  const targetPermalink = normalizePermalink(
                    decodedPath.slice(0, -3) || '/',
                  );
                  const matched = collectedDocs.find(
                    (d) => d.permalink === targetPermalink,
                  );
                  if (matched) {
                    try {
                      sendText(
                        'text/markdown',
                        renderDevDocumentMarkdown(matched),
                      );
                      return;
                    } catch (err) {
                      console.error(
                        `[ai-ready] Dev markdown render failed for ${decodedPath}:`,
                        err,
                      );
                    }
                  }
                }

                // 1.5 Column GEO lightweight index `GET /<slug>.llms.txt` (live)
                if (decodedPath.endsWith('.llms.txt') && columnGeoState) {
                  const targetSlug = normalizePermalink(
                    decodedPath.slice(0, -'.llms.txt'.length) || '/',
                  );
                  const matchedCol = columnGeoState.colById.get(targetSlug);
                  if (matchedCol) {
                    try {
                      const body = buildColumnLlmsTxt(matchedCol, {
                        colById: columnGeoState.colById,
                        bundleById: new Map(),
                        getDocStats: (doc) => ({
                          headings: extractMarkdownHeadingsFallback(doc.rawBody),
                          estimatedTokens: estimateTokens(doc.rawBody),
                        }),
                      });
                      sendText('text/plain', body);
                      return;
                    } catch (err) {
                      console.error(
                        `[ai-ready] Dev column llms render failed for ${decodedPath}:`,
                        err,
                      );
                    }
                  }
                }

                // 1.75 Live site search engine endpoints (`meta.json`, `vocab.json`, `postings-<n>.json`, `docs/<id>.json`)
                if (decodedPath === '/search-data/meta.json') {
                  try {
                    const cache = getDevSearchPayload();
                    if (cache) {
                      sendText('application/json', cache.metaJson);
                      return;
                    }
                  } catch (err) {
                    console.error(
                      '[ai-ready] Dev search meta render failed:',
                      err,
                    );
                  }
                }
                if (decodedPath === '/search-data/vocab.json') {
                  try {
                    const cache = getDevSearchPayload();
                    if (cache) {
                      sendText('application/json', cache.vocabJson);
                      return;
                    }
                  } catch (err) {
                    console.error(
                      '[ai-ready] Dev search vocab render failed:',
                      err,
                    );
                  }
                }
                const postingsMatch = /^\/search-data\/postings-(\d+)\.json$/.exec(
                  decodedPath,
                );
                if (postingsMatch) {
                  try {
                    const cache = getDevSearchPayload();
                    const shardIdx = Number(postingsMatch[1]);
                    if (
                      cache &&
                      Number.isInteger(shardIdx) &&
                      shardIdx >= 0 &&
                      shardIdx < cache.postingsJson.length
                    ) {
                      sendText('application/json', cache.postingsJson[shardIdx]);
                      return;
                    }
                  } catch (err) {
                    console.error(
                      `[ai-ready] Dev search shard render failed for ${decodedPath}:`,
                      err,
                    );
                  }
                }
                const docSecMatch = /^\/search-data\/docs\/(\d+)\.json$/.exec(
                  decodedPath,
                );
                if (docSecMatch) {
                  try {
                    const cache = getDevSearchPayload();
                    const docIdx = Number(docSecMatch[1]);
                    if (
                      cache &&
                      Number.isInteger(docIdx) &&
                      docIdx >= 0 &&
                      docIdx < cache.docsJson.length
                    ) {
                      sendText('application/json', cache.docsJson[docIdx]);
                      return;
                    }
                  } catch (err) {
                    console.error(
                      `[ai-ready] Dev search doc render failed for ${decodedPath}:`,
                      err,
                    );
                  }
                }

                // 2. Static AI index endpoints (serve built copy if present in build/)
                const buildBacked = {
                  '/llms.txt': 'text/plain',
                  '/search-index.json': 'application/json',
                  '/feed.xml': 'application/atom+xml',
                  '/feed.json': 'application/feed+json',
                  ...Object.fromEntries(
                    COLUMN_DEFS.map((c) => [c.kgEndpoint, 'application/json']),
                  ),
                };
                if (buildBacked[decodedPath]) {
                  const diskPath = path.join(
                    siteDir,
                    'build',
                    decodedPath.replace(/^\/+/, ''),
                  );
                  if (fs.existsSync(diskPath)) {
                    sendText(
                      buildBacked[decodedPath],
                      fs.readFileSync(diskPath, 'utf8'),
                    );
                    return;
                  }
                }
                if (/^\/llms\/[a-z0-9-]+\.txt$/i.test(decodedPath)) {
                  const diskPath = path.join(
                    siteDir,
                    'build',
                    decodedPath.replace(/^\/+/, ''),
                  );
                  if (fs.existsSync(diskPath)) {
                    sendText('text/plain', fs.readFileSync(diskPath, 'utf8'));
                    return;
                  }
                }

                next();
              },
            });
            // Keep Docusaurus source-map error overlay middleware active.
            try {
              const evalSourceMapMiddleware = require('react-dev-utils/evalSourceMapMiddleware');
              middlewares.unshift(evalSourceMapMiddleware(devServer));
            } catch {
              // optional
            }
            return middlewares;
          },
        },
      };
    },

    getPathsToWatch() {
      return [
        path.join(siteDir, 'src/plugins/ai-ready.js'),
        path.join(siteDir, 'src/plugins/search-lexicon.js'),
        path.join(siteDir, 'src/plugins/site-search-builder.js'),
        ...COLUMN_DEFS.map((c) => path.join(siteDir, c.kgJsonRelPath)),
        path.join(siteDir, 'src/data/search-lexicon.json'),
      ];
    },

    async allContentLoaded({allContent, actions}) {
      const docsPluginData = allContent['docusaurus-plugin-content-docs']?.default;
      const blogPluginData = allContent['docusaurus-plugin-content-blog']?.default;

      const records = [];

      // 1. Collect public docs (strictly exclude docs/hidden/**, draft, unlisted)
      const version = docsPluginData?.loadedVersions?.[0];
      if (version && Array.isArray(version.docs)) {
        for (const doc of version.docs) {
          if (doc.draft || doc.unlisted) {
            continue;
          }
          const relSource = toPosix(doc.source.replace(/^@site\//, ''));
          if (relSource.startsWith('docs/hidden/')) {
            continue;
          }
          const absSource = toPosix(path.resolve(siteDir, relSource));
          if (!fs.existsSync(absSource)) {
            continue;
          }
          const rawFile = fs.readFileSync(absSource, 'utf8');
          const rawBody = stripFrontMatter(rawFile);
          const permalink = normalizePermalink(doc.permalink);
          const fm = doc.frontMatter || {};
          const resolvedDates = resolveArticleDates(fm);

          const rawDirSegments = toPosix(doc.sourceDirName || '')
            .replace(/^docs\/?/, '')
            .split('/')
            .filter(Boolean);
          const categoryPath = rawDirSegments.map(stripNumberPrefix);
          const section = categoryPath[0] || '文档';
          const matchedCol = matchColumnDefByRelSource(relSource);
          const isThousandGpu = matchedCol?.id === 'thousand-gpu-cluster';

          const rec = {
            id: permalink.replace(/^\/+/, ''),
            slug: permalink,
            type: 'doc',
            title: doc.title,
            description: (doc.description || fm.description || '').trim(),
            url: `${SITE_URL}${permalink}`,
            markdownUrl: `${SITE_URL}${permalink}.md`,
            permalink,
            relSource,
            absSource,
            section,
            categoryPath,
            rawDirSegments,
            column: matchedCol ? matchedCol.columnName : null,
            columnId: matchedCol ? matchedCol.id : null,
            isDedicatedColumn: Boolean(matchedCol),
            isThousandGpu,
            keywords: normalizeKeywords(fm.keywords),
            publishedAt: resolvedDates.published || null,
            updatedAt: resolvedDates.updated || resolvedDates.published || null,
            isCategoryIndex: isCategoryListMarkdown(rawFile),
            hasMermaid: detectMermaid(rawBody),
            rawBody,
          };
          rec.topicBundle = TOPIC_BUNDLES.find((b) => b.match(rec)).id;
          records.push(rec);
        }
      }

      // 2. Collect public blog posts
      if (blogPluginData && Array.isArray(blogPluginData.blogPosts)) {
        for (const post of blogPluginData.blogPosts) {
          const meta = post.metadata;
          if (!meta || meta.unlisted) {
            continue;
          }
          const relSource = toPosix(meta.source.replace(/^@site\//, ''));
          const absSource = toPosix(path.resolve(siteDir, relSource));
          if (!fs.existsSync(absSource)) {
            continue;
          }
          const rawFile = fs.readFileSync(absSource, 'utf8');
          const rawBody = stripFrontMatter(rawFile);
          const permalink = normalizePermalink(meta.permalink);
          const fm = meta.frontMatter || {};
          const blogFileDate =
            typeof meta.date === 'string'
              ? meta.date.slice(0, 10)
              : meta.date instanceof Date
                ? meta.date.toISOString().slice(0, 10)
                : undefined;
          const resolvedDates = resolveArticleDates(fm, blogFileDate);

          const rec = {
            id: permalink.replace(/^\/+/, ''),
            slug: permalink,
            type: 'blog',
            title: meta.title,
            description: (meta.description || fm.description || '').trim(),
            url: `${SITE_URL}${permalink}`,
            markdownUrl: `${SITE_URL}${permalink}.md`,
            permalink,
            relSource,
            absSource,
            section: '博客',
            categoryPath: ['博客'],
            column: null,
            columnId: null,
            isDedicatedColumn: false,
            isThousandGpu: false,
            keywords: normalizeKeywords(fm.keywords),
            publishedAt: resolvedDates.published || blogFileDate || null,
            updatedAt:
              resolvedDates.updated ||
              resolvedDates.published ||
              blogFileDate ||
              null,
            isCategoryIndex: false,
            hasMermaid: detectMermaid(rawBody),
            rawBody,
          };
          rec.topicBundle = 'notes-and-blog';
          records.push(rec);
        }
      }

      // Deterministic reading order: docs by numeric path order, blogs newest-first
      const docsList = records
        .filter((r) => r.type === 'doc')
        .sort((a, b) => compareRelPaths(a.relSource, b.relSource));
      const blogList = records
        .filter((r) => r.type === 'blog')
        .sort((a, b) =>
          String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')),
        );
      collectedDocs = [...docsList, ...blogList];
      devSearchCache = null;

      // Expose lightweight summary to frontend (for Phase 2 homepage & stats)
      const articlesOnly = collectedDocs.filter((d) => !d.isCategoryIndex);
      const sectionCounts = {};
      for (const doc of articlesOnly) {
        sectionCounts[doc.section] = (sectionCounts[doc.section] || 0) + 1;
      }
      const recentArticles = [...articlesOnly]
        .sort((a, b) => {
          const da = a.updatedAt || a.publishedAt || '';
          const db = b.updatedAt || b.publishedAt || '';
          if (db !== da) {
            return db.localeCompare(da);
          }
          const pa = a.publishedAt || '';
          const pb = b.publishedAt || '';
          if (pb !== pa) {
            return pb.localeCompare(pa);
          }
          return a.title.localeCompare(b.title, 'zh-CN');
        })
        .slice(0, 12)
        .map((d) => ({
          title: d.title,
          permalink: d.permalink,
          markdownUrl: d.markdownUrl,
          description: d.description,
          section: d.section,
          type: d.type,
          publishedAt: d.publishedAt,
          updatedAt: d.updatedAt,
        }));

      const feedDocs = collectFeedDocs(docsList);
      columnGeoState = collectColumnGeoEntries(docsList);
      const columnGeo = buildColumnGeoGlobalData(columnGeoState);
      const homepage = buildHomepageData({
        knowledgeGraphs: loadKnowledgeGraphs(),
        docsList,
        blogList,
        feedDocs,
      });

      const updatesData = buildUpdatesPageData(feedDocs);
      const updatesDataPath = await actions.createData(
        'updates-page-data.json',
        JSON.stringify(updatesData),
      );
      const baseUrl = context.baseUrl || '/';
      const updatesRoutePath = baseUrl.endsWith('/')
        ? `${baseUrl}updates`
        : `${baseUrl}/updates`;
      actions.addRoute({
        path: updatesRoutePath,
        component: '@site/src/components/UpdatesPage',
        modules: {
          updatesData: updatesDataPath,
        },
        exact: true,
      });

      const searchBootstrap = buildSearchBootstrap({
        collectedDocs,
        columnGeoState,
        compareRelPaths,
        extractPlainExcerpt,
      });
      const searchBootstrapPath = await actions.createData(
        'search-bootstrap.json',
        JSON.stringify(searchBootstrap),
      );
      const searchRoutePath = baseUrl.endsWith('/')
        ? `${baseUrl}search`
        : `${baseUrl}/search`;
      actions.addRoute({
        path: searchRoutePath,
        component: '@site/src/components/SearchPage',
        modules: {
          searchBootstrap: searchBootstrapPath,
        },
        exact: true,
      });

      actions.setGlobalData({
        totalDocuments: collectedDocs.length,
        totalArticles: articlesOnly.length,
        sectionCounts,
        recentArticles,
        homepage,
        columnGeo,
      });
    },

    async postBuild({outDir}) {
      if (collectedDocs.length === 0) {
        return;
      }

      const generatedAt = new Date().toISOString();
      const knowledgeGraphs = loadKnowledgeGraphs();
      const assetImageIndex = buildAssetImageIndex(outDir);

      const absPathToDoc = new Map();
      const docsByPermalink = new Map();
      for (const doc of collectedDocs) {
        absPathToDoc.set(doc.absSource, doc);
        docsByPermalink.set(doc.permalink, doc);
      }

      // 1. Clean Markdown & emit per-page `<permalink>.md`
      for (const doc of collectedDocs) {
        const htmlPath = permalinkToHtmlPath(outDir, doc.permalink);
        let htmlRelativeImages = [];
        let headings = [];
        if (fs.existsSync(htmlPath)) {
          const html = fs.readFileSync(htmlPath, 'utf8');
          const mdHtml = extractMarkdownHtmlSlice(html, doc.type);
          htmlRelativeImages = extractHtmlRelativeImages(mdHtml);
          headings = extractHtmlHeadings(mdHtml);
        }

        const cleanBody = cleanMarkdownBody({
          doc,
          rawBody: doc.rawBody,
          allDocs: collectedDocs,
          absPathToDoc,
          htmlRelativeImages,
          assetImageIndex,
          knowledgeGraphs,
          outDir,
        });

        doc.cleanBody = cleanBody;
        doc.headings =
          headings.length > 0 ? headings : extractMarkdownHeadingsFallback(cleanBody);
        doc.charCount = cleanBody.length;
        doc.estimatedTokens = estimateTokens(cleanBody);

        const standaloneMd = buildStandaloneMarkdown(doc, cleanBody);
        ensureWriteFile(permalinkToMdPath(outDir, doc.permalink), standaloneMd);
      }

      // 2. Emit 8 topic bundles `/llms/<bundleId>.txt`
      const bundleSummaries = [];
      for (const bundle of TOPIC_BUNDLES) {
        const bundleDocs = collectedDocs.filter(
          (doc) => doc.topicBundle === bundle.id && !doc.isCategoryIndex,
        );
        const content = buildBundleText(bundle, bundleDocs);
        const filePath = path.join(outDir, 'llms', `${bundle.id}.txt`);
        ensureWriteFile(filePath, content);
        bundleSummaries.push({
          id: bundle.id,
          title: bundle.title,
          description: bundle.description,
          url: `${SITE_URL}/llms/${bundle.id}.txt`,
          docCount: bundleDocs.length,
          bytes: Buffer.byteLength(content, 'utf8'),
        });
      }

      // 3. Emit `/llms.txt` (kept intact)
      const llmsTxt = buildLlmsTxt({
        allDocs: collectedDocs,
        bundleSummaries,
      });
      ensureWriteFile(path.join(outDir, 'llms.txt'), llmsTxt);

      // 3.5 Emit per-column lightweight GEO indexes `/<slug>.llms.txt`
      if (!columnGeoState) {
        columnGeoState = collectColumnGeoEntries(
          collectedDocs.filter((d) => d.type === 'doc'),
        );
      }
      const bundleById = new Map(bundleSummaries.map((b) => [b.id, b]));
      const columnIndexSummaries = [];
      for (const col of columnGeoState.columns) {
        const content = buildColumnLlmsTxt(col, {
          colById: columnGeoState.colById,
          bundleById,
          getDocStats: (doc) => ({
            headings: doc.headings || [],
            estimatedTokens: doc.estimatedTokens || estimateTokens(doc.cleanBody || doc.rawBody),
          }),
        });
        const relOut = `${col.slug.replace(/^\/+/, '')}.llms.txt`;
        ensureWriteFile(path.join(outDir, relOut), content);
        const totalTokens = col.articles.reduce(
          (sum, d) => sum + (d.estimatedTokens || 0),
          0,
        );
        columnIndexSummaries.push({
          id: col.id,
          title: col.title,
          shortLabel: col.shortLabel,
          description: col.description,
          url: col.llmsUrl,
          landingUrl: col.landingPermalink
            ? `${SITE_URL}${col.landingPermalink}`
            : null,
          parentId: col.parentId,
          childIds: col.childIds,
          docCount: col.docCount,
          estimatedTokens: totalTokens,
          bytes: Buffer.byteLength(content, 'utf8'),
        });
      }

      // 4. Emit `/search-index.json` (v1.0 contract for Agents & future MCP/Skill)
      const searchIndex = {
        schemaVersion: SCHEMA_VERSION,
        site: {
          title: SITE_TITLE,
          url: SITE_URL,
          language: 'zh-CN',
          llmsTxt: `${SITE_URL}/llms.txt`,
          feeds: {
            atom: `${SITE_URL}/feed.xml`,
            json: `${SITE_URL}/feed.json`,
          },
          knowledgeGraphs: Object.fromEntries(
            COLUMN_DEFS.map((c) => [c.id, `${SITE_URL}${c.kgEndpoint}`]),
          ),
          topicBundles: bundleSummaries,
          columnIndexes: columnIndexSummaries,
          generatedAt,
          totalDocuments: collectedDocs.length,
        },
        documents: collectedDocs.map((doc) => {
          const nearestColId = resolveDocNearestColumnId(
            doc,
            columnGeoState.colByDir,
          );
          const nearestCol = nearestColId
            ? columnGeoState.colById.get(nearestColId)
            : null;
          return {
            id: doc.id,
            slug: doc.slug,
            type: doc.type,
            title: doc.title,
            description: doc.description,
            url: doc.url,
            markdownUrl: doc.markdownUrl,
            section: doc.section,
            categoryPath: doc.categoryPath,
            column: doc.column,
            topicBundle: doc.topicBundle,
            columnLlmsUrl: nearestCol ? nearestCol.llmsUrl : null,
            keywords: doc.keywords,
            headings: doc.headings,
            publishedAt: doc.publishedAt,
            updatedAt: doc.updatedAt,
            charCount: doc.charCount,
            estimatedTokens: doc.estimatedTokens,
            hasMermaid: doc.hasMermaid,
            isCategoryIndex: doc.isCategoryIndex,
          };
        }),
      };
      ensureWriteFile(
        path.join(outDir, 'search-index.json'),
        `${JSON.stringify(searchIndex, null, 2)}\n`,
      );

      // 5. Emit `/feed.xml` (Atom) & `/feed.json` (JSON Feed 1.1)
      const sortedArticles = collectedDocs
        .filter((doc) => !doc.isCategoryIndex)
        .sort((a, b) => {
          const da = a.updatedAt || a.publishedAt || '';
          const db = b.updatedAt || b.publishedAt || '';
          if (db !== da) {
            return db.localeCompare(da);
          }
          const pa = a.publishedAt || '';
          const pb = b.publishedAt || '';
          if (pb !== pa) {
            return pb.localeCompare(pa);
          }
          return a.title.localeCompare(b.title, 'zh-CN');
        });

      ensureWriteFile(
        path.join(outDir, 'feed.xml'),
        buildAtomFeed(sortedArticles, generatedAt),
      );
      ensureWriteFile(
        path.join(outDir, 'feed.json'),
        `${JSON.stringify(buildJsonFeed(sortedArticles), null, 2)}\n`,
      );

      // 6. Emit knowledge graph JSON endpoints for all registered columns
      for (const colDef of COLUMN_DEFS) {
        const kg = knowledgeGraphs.get(colDef.id);
        if (!kg) {
          continue;
        }
        const kgPayload = enrichKnowledgeGraphJson(
          kg,
          colDef,
          docsByPermalink,
          generatedAt,
        );
        ensureWriteFile(
          path.join(outDir, colDef.kgEndpoint.replace(/^\/+/, '')),
          `${JSON.stringify(kgPayload, null, 2)}\n`,
        );
      }

      // 7. Emit sharded BM25F search engine artifacts under `/search-data/`
      const searchPayload = buildSearchPayload({
        collectedDocs,
        columnGeoState,
        classifyHomepageDoc,
        extractPlainExcerpt,
        compareRelPaths,
        stripNowrapWrappersInLine,
      });
      ensureWriteFile(
        path.join(outDir, 'search-data', 'meta.json'),
        JSON.stringify(searchPayload.meta),
      );
      ensureWriteFile(
        path.join(outDir, 'search-data', 'vocab.json'),
        JSON.stringify(searchPayload.vocab),
      );
      for (let i = 0; i < searchPayload.postingsShards.length; i += 1) {
        ensureWriteFile(
          path.join(outDir, 'search-data', `postings-${i}.json`),
          JSON.stringify(searchPayload.postingsShards[i]),
        );
      }
      for (let i = 0; i < searchPayload.docSections.length; i += 1) {
        ensureWriteFile(
          path.join(outDir, 'search-data', 'docs', `${i}.json`),
          JSON.stringify(searchPayload.docSections[i]),
        );
      }

      console.log(
        `[ai-ready] Generated ${collectedDocs.length} .md files, /llms.txt, ${bundleSummaries.length} topic bundles, ${columnIndexSummaries.length} column .llms.txt indexes, /search-index.json, /search-data (${searchPayload.postingsShards.length} BM25F shards + ${searchPayload.docSections.length} per-doc contexts), /feed.xml, /feed.json, and knowledge graph JSON.`,
      );
    },
  };
}

module.exports = aiReadyPlugin;
