#!/usr/bin/env node
/**
 * Post-build verification for AI Agent optimization assets in `build/`.
 * Fails with non-zero exit code if any guardrail is violated.
 */
const fs = require('fs');
const path = require('path');

const SITE_URL = 'https://johng.cn';
const ROOT_DIR = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(ROOT_DIR, 'build');

const errors = [];
const warnings = [];

function fail(message) {
  errors.push(message);
}

function warn(message) {
  warnings.push(message);
}

function assert(condition, message) {
  if (!condition) {
    fail(message);
  }
}

function urlToBuildFile(rawUrl) {
  let pathname;
  try {
    const u = new URL(rawUrl);
    if (u.origin !== SITE_URL) {
      return null;
    }
    pathname = u.pathname;
  } catch {
    return null;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = pathname;
  }
  const rel = decoded.replace(/^\/+/, '');
  if (!rel) {
    return path.join(BUILD_DIR, 'index.html');
  }
  const exact = path.join(BUILD_DIR, rel);
  if (fs.existsSync(exact) && fs.statSync(exact).isFile()) {
    return exact;
  }
  const withHtml = path.join(BUILD_DIR, `${rel}.html`);
  if (fs.existsSync(withHtml) && fs.statSync(withHtml).isFile()) {
    return withHtml;
  }
  const withIndex = path.join(BUILD_DIR, rel, 'index.html');
  if (fs.existsSync(withIndex) && fs.statSync(withIndex).isFile()) {
    return withIndex;
  }
  return null;
}

function permalinkToHtmlPath(permalink) {
  const rel = permalink.replace(/^\/+/, '');
  if (!rel) {
    return path.join(BUILD_DIR, 'index.html');
  }
  const flat = path.join(BUILD_DIR, `${rel}.html`);
  if (fs.existsSync(flat)) {
    return flat;
  }
  return path.join(BUILD_DIR, rel, 'index.html');
}

function permalinkToMdPath(permalink) {
  const rel = permalink.replace(/^\/+/, '');
  return path.join(BUILD_DIR, `${rel}.md`);
}

function stripFrontMatter(raw) {
  if (!raw.startsWith('---')) {
    return raw;
  }
  const end = raw.indexOf('\n---', 3);
  return end === -1 ? raw : raw.slice(end + 4);
}

function checkOutsideCodeFences(markdown, callback) {
  let fence = null;
  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (m) {
      const marker = m[1][0];
      const len = m[1].length;
      if (!fence) {
        fence = {marker, len};
      } else if (fence.marker === marker && len >= fence.len) {
        fence = null;
      }
      continue;
    }
    if (!fence) {
      callback(line, i + 1);
    }
  }
}

function extractLdJsonBlocks(html) {
  const blocks = [];
  const re =
    /<script\b[^>]*type=(?:"application\/ld\+json"|'application\/ld\+json'|application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    blocks.push(m[1]);
  }
  return blocks;
}

function main() {
  assert(fs.existsSync(BUILD_DIR), 'build/ directory does not exist. Run `make build` first.');
  if (errors.length > 0) {
    reportAndExit();
  }

  // 1. Core static endpoints exist & parse cleanly
  const requiredFiles = [
    'llms.txt',
    'search-index.json',
    'feed.xml',
    'feed.json',
    'api/knowledge-graph/thousand-gpu-cluster.json',
    'api/knowledge-graph/ai-engineering.json',
    'robots.txt',
    'sitemap.xml',
  ];
  for (const rel of requiredFiles) {
    assert(fs.existsSync(path.join(BUILD_DIR, rel)), `Missing required build artifact: build/${rel}`);
  }

  const llmsTxt = fs.readFileSync(path.join(BUILD_DIR, 'llms.txt'), 'utf8');
  const searchIndex = JSON.parse(
    fs.readFileSync(path.join(BUILD_DIR, 'search-index.json'), 'utf8'),
  );
  const feedXml = fs.readFileSync(path.join(BUILD_DIR, 'feed.xml'), 'utf8');
  const feedJson = JSON.parse(
    fs.readFileSync(path.join(BUILD_DIR, 'feed.json'), 'utf8'),
  );
  const kgJson = JSON.parse(
    fs.readFileSync(
      path.join(BUILD_DIR, 'api/knowledge-graph/thousand-gpu-cluster.json'),
      'utf8',
    ),
  );
  const aiEngKgJson = JSON.parse(
    fs.readFileSync(
      path.join(BUILD_DIR, 'api/knowledge-graph/ai-engineering.json'),
      'utf8',
    ),
  );
  const robotsTxt = fs.readFileSync(path.join(BUILD_DIR, 'robots.txt'), 'utf8');
  const sitemapXml = fs.readFileSync(path.join(BUILD_DIR, 'sitemap.xml'), 'utf8');

  // 2. Contract checks on search-index.json, feed, knowledge graph
  assert(searchIndex.schemaVersion === '1.0', 'search-index.json missing schemaVersion "1.0"');
  assert(
    Array.isArray(searchIndex.site?.topicBundles) && searchIndex.site.topicBundles.length === 9,
    `Expected 9 topic bundles, got ${searchIndex.site?.topicBundles?.length}`,
  );
  assert(
    Array.isArray(searchIndex.documents) && searchIndex.documents.length >= 300,
    `Unexpected search-index.json document count: ${searchIndex.documents?.length}`,
  );
  assert(
    feedXml.startsWith('<?xml version="1.0"') && feedXml.includes('<feed xmlns="http://www.w3.org/2005/Atom"'),
    'feed.xml is not a valid Atom feed header',
  );
  assert(
    feedJson.version === 'https://jsonfeed.org/version/1.1' && Array.isArray(feedJson.items) && feedJson.items.length >= 300,
    `feed.json invalid or incomplete (${feedJson.items?.length} items)`,
  );
  assert(
    kgJson.schemaVersion === '1.0' && kgJson.stats?.publishedArticles > 0 && kgJson.graph?.children?.length > 0,
    'thousand-gpu-cluster.json knowledge graph payload is incomplete',
  );
  assert(
    aiEngKgJson.schemaVersion === '1.0' &&
      typeof aiEngKgJson.stats?.publishedArticles === 'number' &&
      aiEngKgJson.stats?.totalArticles > 0 &&
      aiEngKgJson.graph?.children?.length > 0,
    'ai-engineering.json knowledge graph payload is incomplete',
  );

  // Verify all 8 topic bundles exist
  for (const bundle of searchIndex.site.topicBundles) {
    const f = urlToBuildFile(bundle.url);
    assert(Boolean(f), `Topic bundle missing on disk: ${bundle.url}`);
  }

  // Verify column-level lightweight `.llms.txt` indexes
  const columnIndexes = searchIndex.site?.columnIndexes;
  assert(
    Array.isArray(columnIndexes) && columnIndexes.length >= 45,
    `Expected >= 45 column .llms.txt indexes, got ${columnIndexes?.length}`,
  );
  let columnLlmsLinkCount = 0;
  for (const colIdx of columnIndexes || []) {
    assert(
      typeof colIdx.url === 'string' && colIdx.url.endsWith('.llms.txt'),
      `Invalid column index URL: ${colIdx.url}`,
    );
    const f = urlToBuildFile(colIdx.url);
    assert(Boolean(f), `Column .llms.txt missing on disk: ${colIdx.url}`);
    if (f) {
      const content = fs.readFileSync(f, 'utf8');
      assert(content.trim().length > 0, `Empty column index: ${colIdx.url}`);
      assert(
        !content.includes('================================================================================'),
        `Column index unexpectedly contains full-text bundle separator: ${colIdx.url}`,
      );
      for (const m of content.matchAll(/\]\((https:\/\/johng\.cn[^)\s]+)\)/g)) {
        columnLlmsLinkCount += 1;
        if (!urlToBuildFile(m[1])) {
          fail(`Broken internal link in ${colIdx.id}.llms.txt: ${m[1]}`);
        }
      }
    }
  }

  // 3. Verify all internal links in /llms.txt resolve on disk
  let llmsLinkCount = 0;
  for (const m of llmsTxt.matchAll(/\]\((https:\/\/johng\.cn[^)\s]+)\)/g)) {
    llmsLinkCount += 1;
    const resolved = urlToBuildFile(m[1]);
    if (!resolved) {
      fail(`Broken internal link in /llms.txt: ${m[1]}`);
    }
  }
  assert(llmsLinkCount >= 300, `/llms.txt link count unexpectedly low: ${llmsLinkCount}`);

  // 4. Verify hidden docs zero leakage across sitemap, llms, search-index, feeds
  const leakedPatterns = ['/hidden', '/goframe/', '/data-structures-and-algorithms/'];
  const checkNoLeak = (label, text) => {
    for (const pat of leakedPatterns) {
      if (text.includes(pat)) {
        fail(`Hidden route pattern "${pat}" leaked into ${label}`);
      }
    }
  };
  checkNoLeak('sitemap.xml', sitemapXml);
  checkNoLeak('llms.txt', llmsTxt);
  checkNoLeak('search-index.json', JSON.stringify(searchIndex));
  checkNoLeak('feed.xml', feedXml);
  checkNoLeak('feed.json', JSON.stringify(feedJson));
  for (const bundle of searchIndex.site.topicBundles) {
    const f = urlToBuildFile(bundle.url);
    if (f) {
      const content = fs.readFileSync(f, 'utf8');
      for (const line of content.split('\n')) {
        if (line.startsWith('URL: ') || line.startsWith('MARKDOWN: ')) {
          checkNoLeak(`llms/${bundle.id}.txt`, line);
        }
      }
    }
  }

  for (const colIdx of columnIndexes || []) {
    const f = urlToBuildFile(colIdx.url);
    if (f) {
      checkNoLeak(`${colIdx.id}.llms.txt`, fs.readFileSync(f, 'utf8'));
    }
  }

  // Verify representative hidden HTML pages carry noindex and no .md alternate / copy button
  const hiddenSamples = [
    'hidden.html',
    'goframe/notes.html',
    'data-structures-and-algorithms/algorithms.html',
  ];
  for (const rel of hiddenSamples) {
    const full = path.join(BUILD_DIR, rel);
    if (!fs.existsSync(full)) {
      warn(`Hidden sample not found (skipped): build/${rel}`);
      continue;
    }
    const html = fs.readFileSync(full, 'utf8');
    assert(/noindex/i.test(html), `Hidden page missing noindex meta: build/${rel}`);
    assert(
      !/type=(?:"text\/markdown"|'text\/markdown'|text\/markdown)/i.test(html),
      `Hidden page unexpectedly exposes text/markdown alternate: build/${rel}`,
    );
    assert(
      !html.includes('data-copy-markdown-widget'),
      `Hidden page unexpectedly renders CopyMarkdownButton: build/${rel}`,
    );
    assert(
      !html.includes('data-column-geo-widget'),
      `Hidden page unexpectedly renders ColumnGeoButton: build/${rel}`,
    );
    assert(
      !/\.llms\.txt/i.test(html),
      `Hidden page unexpectedly exposes .llms.txt link: build/${rel}`,
    );
  }

  // 5. Verify every public document's .md mirror, images, HTML metadata, JSON-LD, Mermaid SSR
  let mdChecked = 0;
  let mermaidDocsChecked = 0;
  let relImgErrors = 0;
  let brokenSiteImgErrors = 0;
  let jsonLdChecked = 0;
  const sizeComparisons = [];

  for (const doc of searchIndex.documents) {
    // Contract fields
    assert(
      Boolean(doc.id && doc.slug && doc.url && doc.markdownUrl && typeof doc.estimatedTokens === 'number'),
      `Document missing required schema fields: ${doc.slug || doc.title}`,
    );

    const mdPath = permalinkToMdPath(doc.slug);
    if (!fs.existsSync(mdPath)) {
      fail(`Missing .md mirror: ${path.relative(ROOT_DIR, mdPath)}`);
      continue;
    }
    mdChecked += 1;
    const mdRaw = fs.readFileSync(mdPath, 'utf8');
    const mdBody = stripFrontMatter(mdRaw);
    assert(mdBody.trim().length > 0, `Empty .md mirror body: ${doc.slug}.md`);

    checkOutsideCodeFences(mdBody, (line, lineNo) => {
      if (/^\s*import\s+.+from\s+['"](?:@theme\/|@site\/)/.test(line)) {
        fail(`Unstripped MDX import in ${doc.slug}.md:${lineNo}`);
      }
      if (/<DocCardList\b|<MindMap\b|<EngineeringBlueprint\b/.test(line)) {
        fail(`Unexpanded MDX component in ${doc.slug}.md:${lineNo}`);
      }
      const lineOutsideInlineCode = line.replace(/(`+)(?!`)[^\n]*?\1/g, '');
      if (/<NW(?:\s|>)|<span\s+style=\{\{\s*whiteSpace:\s*['"]nowrap['"]\s*\}\}/.test(lineOutsideInlineCode)) {
        fail(`Unstripped MDX nowrap tag in ${doc.slug}.md:${lineNo}`);
      }
      for (const im of line.matchAll(/!\[[^\]]*\]\((<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const target = im[1].replace(/^<|>$/g, '').trim();
        if (!/^https?:\/\//i.test(target)) {
          relImgErrors += 1;
          if (relImgErrors <= 15) {
            fail(`Relative image URL remaining in ${doc.slug}.md:${lineNo} -> ${target}`);
          }
        } else if (target.startsWith(`${SITE_URL}/`)) {
          const resolved = urlToBuildFile(target);
          if (!resolved) {
            brokenSiteImgErrors += 1;
            if (brokenSiteImgErrors <= 15) {
              fail(`Broken site image URL in ${doc.slug}.md:${lineNo} -> ${target}`);
            }
          }
        }
      }
    });

    // HTML checks
    const htmlPath = permalinkToHtmlPath(doc.slug);
    if (!fs.existsSync(htmlPath)) {
      fail(`Missing built HTML for public doc: ${doc.slug}`);
      continue;
    }
    const html = fs.readFileSync(htmlPath, 'utf8');
    assert(
      /<html\b[^>]*\blang=(?:"zh-CN"|'zh-CN'|zh-CN)\b/i.test(html),
      `HTML lang is not zh-CN on ${doc.slug}`,
    );
    assert(
      /type=(?:"text\/markdown"|'text\/markdown'|text\/markdown)/i.test(html),
      `Missing <link rel="alternate" type="text/markdown"> on ${doc.slug}`,
    );
    if (doc.type === 'doc') {
      assert(
        typeof doc.columnLlmsUrl === 'string' && doc.columnLlmsUrl.endsWith('.llms.txt'),
        `Missing columnLlmsUrl in search-index.json for ${doc.slug}`,
      );
      assert(
        html.includes('data-column-geo-widget'),
        `Missing ColumnGeoButton widget on ${doc.slug}`,
      );
      assert(
        html.includes(doc.columnLlmsUrl),
        `Missing column .llms.txt alternate link in HTML on ${doc.slug}`,
      );
    }

    if (!doc.isCategoryIndex) {
      assert(
        typeof doc.publishedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(doc.publishedAt),
        `Missing or invalid frontmatter date (publishedAt) on ${doc.slug}: ${doc.publishedAt}`,
      );
      assert(
        typeof doc.updatedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(doc.updatedAt),
        `Missing or invalid frontmatter last_update.date (updatedAt) on ${doc.slug}: ${doc.updatedAt}`,
      );
      if (doc.publishedAt && doc.updatedAt) {
        assert(
          doc.publishedAt <= doc.updatedAt,
          `Invalid frontmatter dates (publishedAt > updatedAt) on ${doc.slug}: ${doc.publishedAt} > ${doc.updatedAt}`,
        );
      }
      assert(
        html.includes('data-copy-markdown-widget'),
        `Missing CopyMarkdownButton widget on ${doc.slug}`,
      );
      const ldBlocks = extractLdJsonBlocks(html);
      assert(ldBlocks.length >= 1, `Missing JSON-LD structured data on ${doc.slug}`);
      let foundArticleSchema = false;
      for (const rawJson of ldBlocks) {
        try {
          const parsed = JSON.parse(rawJson);
          if (parsed['@type'] === 'TechArticle' || parsed['@type'] === 'BlogPosting') {
            foundArticleSchema = true;
            assert(
              parsed.inLanguage === 'zh-CN',
              `JSON-LD inLanguage != zh-CN on ${doc.slug}`,
            );
            assert(
              Boolean(parsed.author && (parsed.author.name || parsed.author.length > 0)),
              `JSON-LD missing author on ${doc.slug}`,
            );
          }
        } catch (err) {
          fail(`Invalid JSON-LD syntax on ${doc.slug}: ${err.message}`);
        }
      }
      assert(
        foundArticleSchema,
        `JSON-LD missing TechArticle/BlogPosting schema on ${doc.slug}`,
      );
      jsonLdChecked += 1;
    }

    if (doc.hasMermaid) {
      mermaidDocsChecked += 1;
      assert(
        html.includes('data-mermaid-source'),
        `Mermaid SSR fallback missing in static HTML: ${doc.slug}`,
      );
    }

    if (!doc.isCategoryIndex && doc.charCount > 8000) {
      const htmlBytes = Buffer.byteLength(html, 'utf8');
      const mdBytes = Buffer.byteLength(mdRaw, 'utf8');
      sizeComparisons.push({
        slug: doc.slug,
        htmlBytes,
        mdBytes,
        reductionPct: ((1 - mdBytes / htmlBytes) * 100).toFixed(1),
      });
    }
  }

  // 6. Feed ordering & Sitemap lastmod sanity check
  for (let i = 1; i < feedJson.items.length; i += 1) {
    const prev = feedJson.items[i - 1];
    const curr = feedJson.items[i];
    const prevDate = (prev.date_modified || prev.date_published || '').slice(0, 10);
    const currDate = (curr.date_modified || curr.date_published || '').slice(0, 10);
    if (prevDate && currDate && prevDate < currDate) {
      fail(`feed.json not sorted descending by frontmatter date at index ${i}: ${prev.url} (${prevDate}) < ${curr.url} (${currDate})`);
      break;
    }
  }

  const sitemapLastmods = [...sitemapXml.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map(
    (m) => m[1],
  );
  const nov13Count = sitemapLastmods.filter((d) => d === '2026-11-13').length;
  assert(
    sitemapLastmods.length > 0 && nov13Count / sitemapLastmods.length < 0.2,
    `Sitemap lastmod still collapsed on 2026-11-13 (${nov13Count}/${sitemapLastmods.length})`,
  );

  // 7. robots.txt checks
  for (const requiredDirective of [
    'Disallow: /hidden/',
    'Disallow: /goframe/',
    'Disallow: /data-structures-and-algorithms/',
    'User-agent: OAI-SearchBot',
    'User-agent: Claude-SearchBot',
    'User-agent: GPTBot',
    'User-agent: ClaudeBot',
  ]) {
    assert(
      robotsTxt.includes(requiredDirective),
      `build/robots.txt missing expected rule: ${requiredDirective}`,
    );
  }

  // Summary output
  console.log('\n=== AI Assets Verification Summary ===');
  console.log(`Public documents verified (.md): ${mdChecked}`);
  console.log(`Article JSON-LD pages verified:  ${jsonLdChecked}`);
  console.log(`Mermaid SSR docs verified:       ${mermaidDocsChecked}`);
  console.log(`/llms.txt links verified:        ${llmsLinkCount}`);
  console.log(
    `Column .llms.txt verified:       ${(columnIndexes || []).length} files (${columnLlmsLinkCount} links)`,
  );
  console.log(
    `Sitemap lastmod entries:         ${sitemapLastmods.length} (2026-11-13 count: ${nov13Count})`,
  );
  console.log(`Knowledge graph stats:           ${JSON.stringify(kgJson.stats)}`);
  if (sizeComparisons.length > 0) {
    const top5 = sizeComparisons
      .sort((a, b) => b.htmlBytes - a.htmlBytes)
      .slice(0, 5);
    console.log('\nSample HTML vs .md byte savings (top 5 long articles):');
    for (const s of top5) {
      console.log(
        `  ${s.slug}: HTML ${(s.htmlBytes / 1024).toFixed(1)} KB -> MD ${(s.mdBytes / 1024).toFixed(1)} KB (-${s.reductionPct}%)`,
      );
    }
  }

  reportAndExit();
}

function reportAndExit() {
  if (warnings.length > 0) {
    console.warn(`\nWarnings (${warnings.length}):`);
    for (const w of warnings) {
      console.warn(`  [WARN] ${w}`);
    }
  }
  if (errors.length > 0) {
    console.error(`\nVerification FAILED with ${errors.length} error(s):`);
    for (const e of errors.slice(0, 40)) {
      console.error(`  [FAIL] ${e}`);
    }
    if (errors.length > 40) {
      console.error(`  ... and ${errors.length - 40} more error(s).`);
    }
    process.exit(1);
  }
  console.log('\n[PASS] All AI Agent asset guardrails verified successfully!');
}

main();
