const fs = require('fs');
const path = require('path');

function dayFromFrontMatter(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? undefined
      : value.toISOString().slice(0, 10);
  }
  if (typeof value === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
    return match ? match[1] : undefined;
  }
  return undefined;
}

function parseFrontMatterDates(content) {
  const normalized = content.replace(/^\uFEFF/, '');
  if (!normalized.startsWith('---')) {
    return {};
  }
  const end = normalized.indexOf('\n---', 3);
  if (end === -1) {
    return {};
  }
  const fm = normalized.slice(3, end);
  const dateMatch = /^date:\s*["']?(\d{4}-\d{2}-\d{2})/m.exec(fm);
  const lastUpdateMatch =
    /^last_update:\s*\r?\n(?:[ \t]+[^\r\n]+\r?\n)*?[ \t]+date:\s*["']?(\d{4}-\d{2}-\d{2})/m.exec(
      fm,
    ) ||
    /^last_update:\s*\{[^}\r\n]*\bdate:\s*["']?(\d{4}-\d{2}-\d{2})/m.exec(fm);
  const slugMatch = /^slug:\s*["']?([^"'\r\n]+)["']?/m.exec(fm);
  return {
    date: dateMatch ? dateMatch[1] : undefined,
    lastUpdate: lastUpdateMatch ? lastUpdateMatch[1] : undefined,
    slug: slugMatch ? slugMatch[1].trim() : undefined,
  };
}

function stripFrontMatter(content) {
  const normalized = content.replace(/^\uFEFF/, '');
  if (!normalized.startsWith('---')) {
    return normalized;
  }
  const end = normalized.indexOf('\n---', 3);
  if (end === -1) {
    return normalized;
  }
  return normalized.slice(end + 4).replace(/^\r?\n/, '');
}

/**
 * A category landing is only a DocCardList. An article that also embeds a
 * card list still has its own body, so it keeps the date chip.
 */
function isCategoryListMarkdown(content) {
  const body = stripFrontMatter(content).replace(/\r\n/g, '\n').trim();
  const withoutImport = body.replace(
    /^import\s+DocCardList\s+from\s+['"]@theme\/DocCardList['"];?[ \t]*(?:\n|$)/,
    '',
  );
  if (withoutImport === body) {
    return false;
  }
  const rest = withoutImport.trim();
  if (!rest) {
    return false;
  }
  const card =
    '<DocCardList(?:\\s[^<>]*)?\\s*/>|<DocCardList(?:\\s[^<>]*)?\\s*>\\s*</DocCardList>';
  return new RegExp(`^(?:${card})(?:\\s*(?:${card}))*$`).test(rest);
}

function walkMarkdown(dir, files) {
  let entries;
  try {
    entries = fs.readdirSync(dir, {withFileTypes: true});
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdown(full, files);
      continue;
    }
    if (entry.isFile() && /\.mdx?$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function findCategoryListPages(siteDir) {
  const listPages = {};
  for (const file of walkMarkdown(path.join(siteDir, 'docs'), [])) {
    const content = fs.readFileSync(file, 'utf8');
    if (!isCategoryListMarkdown(content)) {
      continue;
    }
    const rel = path.relative(siteDir, file).split(path.sep).join('/');
    listPages[rel] = true;
  }
  return listPages;
}

function maxDay(...days) {
  let best;
  for (const day of days) {
    if (day && (!best || day > best)) {
      best = day;
    }
  }
  return best;
}

/**
 * Resolve canonical `{published, updated}` dates (YYYY-MM-DD) purely from
 * article frontmatter (`date` and `last_update.date`, plus blog filename date
 * fallback). Build output never depends on Git commit history or file mtime.
 */
function resolveArticleDates(frontMatter = {}, fallbackFileDate) {
  const published =
    dayFromFrontMatter(frontMatter.date) || dayFromFrontMatter(fallbackFileDate);
  const fmUpdated = dayFromFrontMatter(
    frontMatter.last_update && frontMatter.last_update.date,
  );
  const updated = maxDay(fmUpdated, published);

  return {
    ...(published ? {published} : {}),
    ...(updated ? {updated} : {}),
  };
}

function normalizePermalink(slug, isBlog) {
  if (!slug) {
    return undefined;
  }
  let clean = slug.trim();
  if (isBlog) {
    clean = clean.replace(/^\/+/, '');
    clean = clean.startsWith('blog/') ? `/${clean}` : `/blog/${clean}`;
  } else if (!clean.startsWith('/')) {
    clean = `/${clean}`;
  }
  return clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean;
}

/**
 * Scan docs/ and blog/ frontmatter to build:
 * - `permalinkDates`: permalink -> { published, updated }
 * - `hiddenPermalinks`: Set of all permalinks sourced from `docs/hidden/**`
 * Shared by sitemap `createSitemapItems` so sitemap lastmod & hidden exclusion
 * stay 100% consistent with `article-dates` and `ai-ready`.
 */
function buildSitemapMetadata(siteDir) {
  const permalinkDates = new Map();
  const hiddenPermalinks = new Set();

  for (const file of walkMarkdown(path.join(siteDir, 'docs'), [])) {
    const rel = path.relative(siteDir, file).split(path.sep).join('/');
    const content = fs.readFileSync(file, 'utf8');
    const fm = parseFrontMatterDates(content);
    const permalink = normalizePermalink(fm.slug, false);
    if (!permalink) {
      continue;
    }
    if (rel.startsWith('docs/hidden/')) {
      hiddenPermalinks.add(permalink);
      continue;
    }
    const resolved = resolveArticleDates({
      date: fm.date,
      last_update: fm.lastUpdate ? {date: fm.lastUpdate} : undefined,
    });
    if (resolved.updated) {
      permalinkDates.set(permalink, resolved);
    }
  }

  for (const file of walkMarkdown(path.join(siteDir, 'blog'), [])) {
    const content = fs.readFileSync(file, 'utf8');
    const fm = parseFrontMatterDates(content);
    const base = path.basename(file);
    const fileDateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(base);
    const permalink = normalizePermalink(fm.slug, true);
    if (!permalink) {
      continue;
    }
    const resolved = resolveArticleDates(
      {
        date: fm.date,
        last_update: fm.lastUpdate ? {date: fm.lastUpdate} : undefined,
      },
      fileDateMatch ? fileDateMatch[1] : undefined,
    );
    if (resolved.updated) {
      permalinkDates.set(permalink, resolved);
    }
  }

  return {permalinkDates, hiddenPermalinks};
}

function articleDatesPlugin(context) {
  return {
    name: 'article-dates',
    getPathsToWatch() {
      return [path.join(context.siteDir, 'src/plugins/article-dates.js')];
    },
    async loadContent() {
      return {
        listPages: findCategoryListPages(context.siteDir),
      };
    },
    async contentLoaded({content, actions}) {
      actions.setGlobalData(content);
    },
  };
}

module.exports = articleDatesPlugin;
module.exports.dayFromFrontMatter = dayFromFrontMatter;
module.exports.parseFrontMatterDates = parseFrontMatterDates;
module.exports.isCategoryListMarkdown = isCategoryListMarkdown;
module.exports.findCategoryListPages = findCategoryListPages;
module.exports.resolveArticleDates = resolveArticleDates;
module.exports.buildSitemapMetadata = buildSitemapMetadata;
