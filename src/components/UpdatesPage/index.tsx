import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Layout from '@theme/Layout';
import Head from '@docusaurus/Head';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import clsx from 'clsx';
import {
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  FolderTree,
  LayoutList,
  List,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import StructuredData from '@site/src/components/StructuredData';
import styles from './styles.module.css';

export interface UpdatesArticleItem {
  title: string;
  permalink: string;
  excerpt: string;
  category: string;
  subCategory: string;
  tone: 'cluster' | 'ai-app' | 'infra' | 'other';
  categoryPath: string[];
  updatedAt: string;
  publishedAt: string;
}

export interface UpdatesCategory {
  id: string;
  label: string;
  count: number;
  children?: UpdatesCategory[];
}

export interface UpdatesPageData {
  stats: {
    totalCount: number;
    categoryCount: number;
    latestDate: string;
  };
  categories: UpdatesCategory[];
  articles: UpdatesArticleItem[];
}

type SortMode = 'updated' | 'published';
type ViewMode = 'card' | 'compact';

const PAGE_SIZE = 30;
const LEGACY_MONTH_KEY = 'undated';
const LEGACY_MONTH_LABEL = '未标注日期';
const LEGACY_GROUP_TITLE = '未标注日期';
const LEGACY_DATE_BADGE = '未标注';
const EMPTY_DATA: UpdatesPageData = {
  stats: {totalCount: 0, categoryCount: 0, latestDate: ''},
  categories: [],
  articles: [],
};

function getItemMonthKey(
  item: UpdatesArticleItem,
  sortMode: SortMode,
): string {
  const d = sortMode === 'published' ? item.publishedAt : item.updatedAt;
  return d ? d.slice(0, 7) : LEGACY_MONTH_KEY;
}

function getCategoryToneClass(tone: UpdatesArticleItem['tone']): string {
  switch (tone) {
    case 'ai-app':
      return styles.catAiApp;
    case 'infra':
      return styles.catInfra;
    case 'other':
      return styles.catOther;
    default:
      return '';
  }
}

function matchesTimeFilter(
  item: UpdatesArticleItem,
  sortMode: SortMode,
  filterValue: string,
): boolean {
  if (!filterValue) {
    return true;
  }
  const monthKey = getItemMonthKey(item, sortMode);
  if (filterValue === LEGACY_MONTH_KEY) {
    return monthKey === LEGACY_MONTH_KEY;
  }
  if (/^\d{4}$/.test(filterValue)) {
    return monthKey.startsWith(`${filterValue}-`);
  }
  return monthKey === filterValue;
}

function formatMonthLabel(monthKey: string, forHeader = false): string {
  if (monthKey === LEGACY_MONTH_KEY) {
    return forHeader ? LEGACY_GROUP_TITLE : LEGACY_MONTH_LABEL;
  }
  if (/^\d{4}$/.test(monthKey)) {
    return `${monthKey} 年`;
  }
  const m = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!m) {
    return '其他日期';
  }
  return `${m[1]} 年 ${Number(m[2])} 月`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHighlightedText(text: string, tokens: string[]): React.ReactNode {
  if (!text || tokens.length === 0) {
    return text;
  }
  const uniqueTokens = Array.from(new Set(tokens)).sort(
    (a, b) => b.length - a.length,
  );
  const pattern = new RegExp(`(${uniqueTokens.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(pattern);
  if (parts.length <= 1) {
    return text;
  }
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark key={idx} className={styles.highlight}>
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function buildPaginationItems(
  current: number,
  total: number,
): Array<number | 'ellipsis-left' | 'ellipsis-right'> {
  if (total <= 7) {
    return Array.from({length: total}, (_, i) => i + 1);
  }
  const items: Array<number | 'ellipsis-left' | 'ellipsis-right'> = [1];
  let start = Math.max(2, current - 1);
  let end = Math.min(total - 1, current + 1);

  if (current <= 3) {
    start = 2;
    end = 4;
  } else if (current >= total - 2) {
    start = total - 3;
    end = total - 1;
  }

  if (start > 2) {
    items.push('ellipsis-left');
  }
  for (let p = start; p <= end; p += 1) {
    items.push(p);
  }
  if (end < total - 1) {
    items.push('ellipsis-right');
  }
  items.push(total);
  return items;
}

function buildCategoryIndex(categories: UpdatesCategory[]): {
  nodeById: Map<string, UpdatesCategory>;
  parentById: Map<string, string>;
} {
  const nodeById = new Map<string, UpdatesCategory>();
  const parentById = new Map<string, string>();
  const visit = (nodes: UpdatesCategory[], parentId?: string) => {
    for (const node of nodes) {
      nodeById.set(node.id, node);
      if (parentId) {
        parentById.set(node.id, parentId);
      }
      if (Array.isArray(node.children) && node.children.length > 0) {
        visit(node.children, node.id);
      }
    }
  };
  visit(categories);
  return {nodeById, parentById};
}

function getAncestorIds(
  nodeId: string,
  parentById: Map<string, string>,
): string[] {
  const path: string[] = [];
  let cur: string | undefined = nodeId;
  while (cur) {
    path.unshift(cur);
    cur = parentById.get(cur);
  }
  return path;
}

function expandPathForSelection(
  nodeId: string,
  nodeById: Map<string, UpdatesCategory>,
  parentById: Map<string, string>,
): Set<string> {
  const next = new Set<string>();
  if (nodeId === 'all') {
    return next;
  }
  for (const ancId of getAncestorIds(nodeId, parentById)) {
    const ancNode = nodeById.get(ancId);
    if (ancNode?.children && ancNode.children.length > 0) {
      next.add(ancId);
    }
  }
  // Auto-expand single-child pass-through folders (e.g. 技术专栏 -> AI Infra千卡集群实战)
  let cur = nodeById.get(nodeId);
  while (cur?.children && cur.children.length === 1) {
    next.add(cur.id);
    cur = cur.children[0];
    if (cur.children && cur.children.length > 0) {
      next.add(cur.id);
    }
  }
  return next;
}

function matchesCategory(item: UpdatesArticleItem, selectedCat: string): boolean {
  if (selectedCat === 'all') {
    return true;
  }
  const fullPath = item.categoryPath.join('/');
  return fullPath === selectedCat || fullPath.startsWith(`${selectedCat}/`);
}

export default function UpdatesPage({
  updatesData,
}: {
  updatesData?: UpdatesPageData;
}): JSX.Element {
  const data = updatesData ?? EMPTY_DATA;
  const {stats, categories, articles} = data;

  const {nodeById, parentById} = useMemo(
    () => buildCategoryIndex(categories),
    [categories],
  );

  const [selectedCat, setSelectedCat] = useState<string>('all');
  const [expandedCats, setExpandedCats] = useState<Set<string>>(() => new Set());
  const [selectedMonth, setSelectedMonth] = useState<string>('');
  const [expandedYear, setExpandedYear] = useState<string>('');
  const [query, setQuery] = useState<string>('');
  const [sortMode, setSortMode] = useState<SortMode>('updated');
  const [viewMode, setViewMode] = useState<ViewMode>('card');
  const [page, setPage] = useState<number>(1);
  const [hydrated, setHydrated] = useState<boolean>(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const listAnchorRef = useRef<HTMLDivElement>(null);

  const feedXmlUrl = useBaseUrl('/feed.xml');
  const llmsTxtUrl = useBaseUrl('/llms.txt');

  // Hydrate initial filter/pagination state from URL query params (SSR-safe)
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const rawCat = params.get('cat');
    const rawSub = params.get('sub');
    if (rawCat) {
      const normalizedCat = rawCat.replace(/^section:/, '');
      const candidate =
        rawSub && nodeById.has(`${normalizedCat}/${rawSub}`)
          ? `${normalizedCat}/${rawSub}`
          : nodeById.has(normalizedCat)
            ? normalizedCat
            : '';
      if (candidate) {
        setSelectedCat(candidate);
        setExpandedCats(expandPathForSelection(candidate, nodeById, parentById));
      }
    }
    const monthParam = params.get('month');
    if (
      monthParam &&
      (monthParam === LEGACY_MONTH_KEY ||
        /^\d{4}$/.test(monthParam) ||
        /^\d{4}-\d{2}$/.test(monthParam))
    ) {
      setSelectedMonth(monthParam);
      if (/^\d{4}/.test(monthParam)) {
        setExpandedYear(monthParam.slice(0, 4));
      }
    }
    const qParam = params.get('q');
    if (qParam) {
      setQuery(qParam);
    }
    const sortParam = params.get('sort');
    if (sortParam === 'published' || sortParam === 'updated') {
      setSortMode(sortParam);
    }
    const viewParam = params.get('view');
    if (viewParam === 'compact' || viewParam === 'card') {
      setViewMode(viewParam);
    }
    const pageParam = Number.parseInt(params.get('page') || '1', 10);
    if (Number.isFinite(pageParam) && pageParam > 1) {
      setPage(pageParam);
    }
    setHydrated(true);
  }, [nodeById, parentById]);

  // Keyboard shortcut: `/` focuses search input
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== '/' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const searchTokens = useMemo(
    () =>
      query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    [query],
  );

  // Step 1: search-matched articles
  const searchMatchedArticles = useMemo(() => {
    if (searchTokens.length === 0) {
      return articles;
    }
    return articles.filter((item) => {
      const haystack =
        `${item.title} ${item.excerpt} ${item.category} ${item.subCategory} ${item.categoryPath.join(' ')}`.toLowerCase();
      return searchTokens.every((token) => haystack.includes(token));
    });
  }, [articles, searchTokens]);

  // Step 2: compute live category tree counts (applying time filter if active)
  const {nodeCounts, allCatTotal} = useMemo(() => {
    const counts = new Map<string, number>();
    let total = 0;
    for (const item of searchMatchedArticles) {
      if (!matchesTimeFilter(item, sortMode, selectedMonth)) {
        continue;
      }
      total += 1;
      for (let i = 0; i < item.categoryPath.length; i += 1) {
        const nodeId = item.categoryPath.slice(0, i + 1).join('/');
        counts.set(nodeId, (counts.get(nodeId) || 0) + 1);
      }
    }
    return {nodeCounts: counts, allCatTotal: total};
  }, [searchMatchedArticles, selectedMonth, sortMode]);

  const activeCategoryPathIds = useMemo(
    () => (selectedCat === 'all' ? [] : getAncestorIds(selectedCat, parentById)),
    [selectedCat, parentById],
  );

  const activeAncestorSet = useMemo(
    () => new Set(activeCategoryPathIds.slice(0, -1)),
    [activeCategoryPathIds],
  );

  const activeCategoryNode = useMemo(
    () => (selectedCat === 'all' ? undefined : nodeById.get(selectedCat)),
    [selectedCat, nodeById],
  );

  // Step 3: category + search matched (before time filter), used to build year/month facets
  const categoryMatchedArticles = useMemo(() => {
    if (selectedCat === 'all') {
      return searchMatchedArticles;
    }
    return searchMatchedArticles.filter((item) =>
      matchesCategory(item, selectedCat),
    );
  }, [searchMatchedArticles, selectedCat]);

  const {yearFacets, legacyFacetCount} = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of categoryMatchedArticles) {
      const key = getItemMonthKey(item, sortMode);
      map.set(key, (map.get(key) || 0) + 1);
    }
    let legacy = 0;
    const byYear = new Map<
      string,
      {year: string; count: number; months: Array<{monthKey: string; shortLabel: string; count: number}>}
    >();
    for (const [key, count] of map.entries()) {
      if (key === LEGACY_MONTH_KEY) {
        legacy += count;
        continue;
      }
      const m = /^(\d{4})-(\d{2})$/.exec(key);
      if (!m) {
        continue;
      }
      const year = m[1];
      let bucket = byYear.get(year);
      if (!bucket) {
        bucket = {year, count: 0, months: []};
        byYear.set(year, bucket);
      }
      bucket.count += count;
      bucket.months.push({
        monthKey: key,
        shortLabel: `${Number(m[2])}月`,
        count,
      });
    }
    const years = [...byYear.values()]
      .sort((a, b) => b.year.localeCompare(a.year))
      .map((y) => ({
        ...y,
        months: y.months.sort((a, b) => b.monthKey.localeCompare(a.monthKey)),
      }));
    return {yearFacets: years, legacyFacetCount: legacy};
  }, [categoryMatchedArticles, sortMode]);

  const activeExpandedYear = expandedYear || yearFacets[0]?.year || '';

  // Step 4: apply time filter & sort
  const filteredArticles = useMemo(() => {
    let list = categoryMatchedArticles;
    if (selectedMonth) {
      list = list.filter((item) =>
        matchesTimeFilter(item, sortMode, selectedMonth),
      );
    }
    if (sortMode === 'updated') {
      return list;
    }
    return [...list].sort((a, b) => {
      const pa = a.publishedAt || '';
      const pb = b.publishedAt || '';
      if (pb !== pa) {
        return pb.localeCompare(pa);
      }
      if (b.updatedAt !== a.updatedAt) {
        return b.updatedAt.localeCompare(a.updatedAt);
      }
      return 0;
    });
  }, [categoryMatchedArticles, selectedMonth, sortMode]);

  const totalMatches = filteredArticles.length;
  const totalPages = Math.max(1, Math.ceil(totalMatches / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), totalPages);

  // Sync URL query params cleanly without polluting browser back stack
  useEffect(() => {
    if (!hydrated || typeof window === 'undefined') {
      return;
    }
    const params = new URLSearchParams();
    if (selectedCat !== 'all') {
      params.set('cat', selectedCat);
    }
    if (selectedMonth) {
      params.set('month', selectedMonth);
    }
    const trimmedQ = query.trim();
    if (trimmedQ) {
      params.set('q', trimmedQ);
    }
    if (sortMode !== 'updated') {
      params.set('sort', sortMode);
    }
    if (viewMode !== 'card') {
      params.set('view', viewMode);
    }
    if (safePage > 1) {
      params.set('page', String(safePage));
    }
    const qs = params.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(null, '', nextUrl);
    }
  }, [
    hydrated,
    selectedCat,
    selectedMonth,
    query,
    sortMode,
    viewMode,
    safePage,
  ]);

  // Month totals across filtered set
  const monthTotals = useMemo(() => {
    const totals = new Map<string, number>();
    for (const item of filteredArticles) {
      const key = getItemMonthKey(item, sortMode);
      totals.set(key, (totals.get(key) || 0) + 1);
    }
    return totals;
  }, [filteredArticles, sortMode]);

  const rangeStart = totalMatches === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(safePage * PAGE_SIZE, totalMatches);

  const pageItems = useMemo(
    () =>
      filteredArticles.slice(
        (safePage - 1) * PAGE_SIZE,
        safePage * PAGE_SIZE,
      ),
    [filteredArticles, safePage],
  );

  // Group current page items sequentially by YYYY-MM or LEGACY_MONTH_KEY
  const groupedPageItems = useMemo(() => {
    const groups: Array<{
      monthKey: string;
      label: string;
      isLegacy: boolean;
      monthTotal: number;
      items: UpdatesArticleItem[];
    }> = [];
    for (const item of pageItems) {
      const monthKey = getItemMonthKey(item, sortMode);
      const last = groups[groups.length - 1];
      if (last && last.monthKey === monthKey) {
        last.items.push(item);
      } else {
        groups.push({
          monthKey,
          label: formatMonthLabel(monthKey, true),
          isLegacy: monthKey === LEGACY_MONTH_KEY,
          monthTotal: monthTotals.get(monthKey) || 0,
          items: [item],
        });
      }
    }
    return groups;
  }, [pageItems, monthTotals, sortMode]);

  const paginationItems = useMemo(
    () => buildPaginationItems(safePage, totalPages),
    [safePage, totalPages],
  );

  const hasActiveFilters =
    selectedCat !== 'all' || selectedMonth !== '' || query.trim() !== '';

  const handleSelectCat = useCallback(
    (catId: string) => {
      setSelectedCat(catId);
      setExpandedCats(expandPathForSelection(catId, nodeById, parentById));
      setPage(1);
    },
    [nodeById, parentById],
  );

  const handleToggleCatExpand = useCallback((catId: string) => {
    setExpandedCats((prev) => {
      const next = new Set(prev);
      if (next.has(catId)) {
        next.delete(catId);
      } else {
        next.add(catId);
      }
      return next;
    });
  }, []);

  const handleSelectMonth = useCallback((monthKey: string) => {
    setSelectedMonth((prev) => (prev === monthKey ? '' : monthKey));
    if (/^\d{4}/.test(monthKey)) {
      setExpandedYear(monthKey.slice(0, 4));
    }
    setPage(1);
  }, []);

  const handleQueryChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setQuery(event.target.value);
      setPage(1);
    },
    [],
  );

  const handleSortChange = useCallback((mode: SortMode) => {
    setSortMode(mode);
    setSelectedMonth('');
    setPage(1);
  }, []);

  const handleResetFilters = useCallback(() => {
    setSelectedCat('all');
    setExpandedCats(new Set());
    setSelectedMonth('');
    setQuery('');
    setPage(1);
  }, []);

  const handlePageChange = useCallback(
    (nextPage: number) => {
      const clamped = Math.min(Math.max(1, nextPage), totalPages);
      setPage(clamped);
      if (typeof window !== 'undefined' && listAnchorRef.current) {
        const rect = listAnchorRef.current.getBoundingClientRect();
        const targetY = window.scrollY + rect.top - 76;
        if (rect.top < 76) {
          window.scrollTo({top: Math.max(0, targetY), behavior: 'smooth'});
        }
      }
    },
    [totalPages],
  );

  const structuredData = useMemo(
    () => ({
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: "全部更新 - John's Blog",
      description: `按更新时间排序的 ${stats.totalCount} 篇技术文档归档，涵盖 AI Infra 千卡集群、大模型应用开发、云原生、可观测性与工程架构。`,
      url: 'https://johng.cn/updates',
      inLanguage: 'zh-CN',
      author: {
        '@type': 'Person',
        name: 'John Guo',
        url: 'https://johng.cn/aboutme',
      },
      ...(stats.latestDate ? {dateModified: stats.latestDate} : {}),
    }),
    [stats.totalCount, stats.latestDate],
  );

  const useLiveCounts = searchTokens.length > 0 || selectedMonth !== '';

  const renderCategoryNodes = (
    nodes: UpdatesCategory[],
    depth: number,
  ): React.ReactNode =>
    nodes.map((node) => {
      const count = useLiveCounts ? nodeCounts.get(node.id) || 0 : node.count;
      const isActive = selectedCat === node.id;
      const isAncestor = activeAncestorSet.has(node.id);
      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const isExpanded = hasChildren && expandedCats.has(node.id);
      const isRoot = depth === 0;

      return (
        <div key={node.id} className={styles.treeBranch}>
          <div className={styles.treeRow}>
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              title={node.label}
              className={clsx(
                isRoot ? styles.treeItem : styles.subTreeItem,
                isAncestor && !isActive && styles.treeItemAncestor,
                isActive && (isRoot ? styles.treeItemActive : styles.subTreeItemActive),
                count === 0 && !isActive && styles.treeItemEmpty,
              )}
              onClick={() => handleSelectCat(node.id)}>
              <span className={styles.treeLabel}>{node.label}</span>
              <span className={isRoot ? styles.treeCount : styles.subTreeCount}>
                {count}
              </span>
            </button>

            {hasChildren ? (
              <button
                type="button"
                className={styles.treeToggle}
                aria-expanded={isExpanded}
                aria-label={
                  isExpanded
                    ? `收起 ${node.label} 子栏目`
                    : `展开 ${node.label} 子栏目`
                }
                onClick={() => handleToggleCatExpand(node.id)}>
                <ChevronDown
                  size={13.5}
                  strokeWidth={2}
                  className={clsx(
                    styles.yearChevron,
                    !isExpanded && styles.yearChevronClosed,
                  )}
                />
              </button>
            ) : (
              <span className={styles.treeToggleSpacer} aria-hidden="true" />
            )}
          </div>

          {isExpanded && node.children && (
            <div
              className={clsx(
                styles.subTreeList,
                depth >= 1 && styles.subTreeListNested,
              )}
              role="group"
              aria-label={`${node.label}子栏目`}>
              {renderCategoryNodes(node.children, depth + 1)}
            </div>
          )}
        </div>
      );
    });

  const mobileSubLevels = useMemo(() => {
    const levels: Array<{parent: UpdatesCategory; activeChildId: string}> = [];
    for (let i = 0; i < activeCategoryPathIds.length; i += 1) {
      const node = nodeById.get(activeCategoryPathIds[i]);
      if (node?.children && node.children.length > 0) {
        levels.push({
          parent: node,
          activeChildId: activeCategoryPathIds[i + 1] || '',
        });
      }
    }
    return levels;
  }, [activeCategoryPathIds, nodeById]);

  return (
    <Layout>
      <Head>
        <title>全部更新 | John&apos;s Blog</title>
        <meta
          name="description"
          content={`按更新时间排序浏览 John's Blog 全部 ${stats.totalCount} 篇技术文档，支持栏目筛选、关键词检索与时间线归档。`}
        />
        <meta property="og:type" content="website" />
        <meta property="og:title" content="全部更新 | John's Blog" />
        <meta
          property="og:description"
          content={`按更新时间排序浏览全部 ${stats.totalCount} 篇技术文档，涵盖 AI Infra、云原生、可观测性与 Go 工程实践。`}
        />
        <meta property="og:url" content="https://johng.cn/updates" />
        <link rel="canonical" href="https://johng.cn/updates" />
      </Head>
      <StructuredData data={structuredData} />

      <div className={clsx(styles.page, 'disable_numbered_headings')}>
        {/* 1. Editorial Page Header */}
        <header className={styles.header}>
          <div className={styles.inner}>
            <div className={styles.headerRow}>
              <div className={styles.headerMain}>
                <div className={styles.eyebrow}>All Updates</div>
                <h1 className={styles.title}>全部更新</h1>
                <p className={styles.subtitle}>
                  按时间顺序归档全站技术文档，记录每一次沉淀与迭代。
                </p>
              </div>

              <div className={styles.headerStats} aria-label="归档概览">
                <div className={styles.statItem}>
                  <span className={styles.statKey}>技术文档</span>
                  <span className={styles.statVal}>{stats.totalCount} 篇</span>
                </div>
                <div className={styles.statItem}>
                  <span className={styles.statKey}>覆盖栏目</span>
                  <span className={styles.statVal}>
                    {stats.categoryCount} 个
                  </span>
                </div>
                {stats.latestDate && (
                  <div className={styles.statItem}>
                    <span className={styles.statKey}>最近更新</span>
                    <span className={clsx(styles.statVal, styles.mono)}>
                      {stats.latestDate}
                    </span>
                  </div>
                )}
                <div className={styles.statItem}>
                  <span className={styles.statKey}>订阅</span>
                  <span className={clsx(styles.statVal, styles.statLinks)}>
                    <a
                      href={feedXmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="全站 Atom / RSS 订阅">
                      RSS
                    </a>
                    <span className={styles.statDot}>·</span>
                    <a
                      href={llmsTxtUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="面向 AI 与 Agent 的全站索引">
                      llms.txt
                    </a>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </header>

        {/* 2. Dual-Column Wide Workspace: Sticky Filter Sidebar + Timeline Main */}
        <main className={styles.mainSection}>
          <div className={styles.inner}>
            <div className={styles.workspace}>
              {/* Desktop Sticky Sidebar */}
              <aside className={styles.sidebar} aria-label="文档筛选侧边栏">
                <div className={styles.sidebarCard}>
                  {/* Category Tree */}
                  <div className={styles.sidebarGroup}>
                    <div className={styles.sidebarGroupTitle}>
                      <FolderTree
                        size={14}
                        strokeWidth={1.9}
                        aria-hidden="true"
                      />
                      <span>栏目导航</span>
                    </div>
                    <div
                      className={styles.treeList}
                      role="tablist"
                      aria-label="按栏目筛选">
                      <div className={styles.treeRow}>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={selectedCat === 'all'}
                          className={clsx(
                            styles.treeItem,
                            selectedCat === 'all' && styles.treeItemActive,
                          )}
                          onClick={() => handleSelectCat('all')}>
                          <span className={styles.treeLabel}>全部文档</span>
                          <span className={styles.treeCount}>{allCatTotal}</span>
                        </button>
                        <span
                          className={styles.treeToggleSpacer}
                          aria-hidden="true"
                        />
                      </div>

                      {renderCategoryNodes(categories, 0)}
                    </div>
                  </div>

                  {/* Year & Month Archive Quick Filter */}
                  {(yearFacets.length > 0 || legacyFacetCount > 0) && (
                    <div
                      className={clsx(
                        styles.sidebarGroup,
                        styles.sidebarGroupDivider,
                      )}>
                      <div className={styles.sidebarGroupTitle}>
                        <Calendar
                          size={14}
                          strokeWidth={1.9}
                          aria-hidden="true"
                        />
                        <span>
                          {sortMode === 'published' ? '发布时间' : '更新时间'}
                        </span>
                      </div>
                      <div
                        className={styles.treeList}
                        role="group"
                        aria-label="按时间筛选">
                        <div className={styles.yearRow}>
                          <button
                            type="button"
                            className={clsx(
                              styles.treeItem,
                              selectedMonth === '' && styles.treeItemActive,
                            )}
                            aria-pressed={selectedMonth === ''}
                            onClick={() => {
                              setSelectedMonth('');
                              setPage(1);
                            }}>
                            <span className={styles.treeLabel}>全部时间</span>
                            <span className={styles.treeCount}>
                              {categoryMatchedArticles.length}
                            </span>
                          </button>
                          <span
                            className={styles.treeToggleSpacer}
                            aria-hidden="true"
                          />
                        </div>

                        {yearFacets.map((y) => {
                          const isYearSelected = selectedMonth === y.year;
                          const isExpanded = activeExpandedYear === y.year;
                          return (
                            <div key={y.year} className={styles.yearBranch}>
                              <div className={styles.yearRow}>
                                <button
                                  type="button"
                                  className={clsx(
                                    styles.yearBtn,
                                    isYearSelected && styles.treeItemActive,
                                  )}
                                  aria-pressed={isYearSelected}
                                  onClick={() => handleSelectMonth(y.year)}>
                                  <span className={styles.treeLabel}>
                                    {y.year} 年
                                  </span>
                                  <span className={styles.treeCount}>
                                    {y.count}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  className={styles.yearToggle}
                                  aria-expanded={isExpanded}
                                  aria-label={
                                    isExpanded
                                      ? `收起 ${y.year} 年月份`
                                      : `展开 ${y.year} 年月份`
                                  }
                                  onClick={() =>
                                    setExpandedYear(
                                      isExpanded ? '__none__' : y.year,
                                    )
                                  }>
                                  <ChevronDown
                                    size={14}
                                    strokeWidth={2}
                                    className={clsx(
                                      styles.yearChevron,
                                      !isExpanded && styles.yearChevronClosed,
                                    )}
                                  />
                                </button>
                              </div>

                              {isExpanded && (
                                <div className={styles.monthGridFilter}>
                                  {y.months.map((m) => {
                                    const isActive =
                                      selectedMonth === m.monthKey;
                                    return (
                                      <button
                                        key={m.monthKey}
                                        type="button"
                                        className={clsx(
                                          styles.monthCellBtn,
                                          isActive && styles.monthCellBtnActive,
                                        )}
                                        aria-pressed={isActive}
                                        onClick={() =>
                                          handleSelectMonth(m.monthKey)
                                        }>
                                        <span>{m.shortLabel}</span>
                                        <span className={styles.monthCellCount}>
                                          {m.count}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })}

                        {legacyFacetCount > 0 && (
                          <div className={styles.yearRow}>
                            <button
                              type="button"
                              className={clsx(
                                styles.treeItem,
                                selectedMonth === LEGACY_MONTH_KEY &&
                                  styles.treeItemActive,
                              )}
                              aria-pressed={selectedMonth === LEGACY_MONTH_KEY}
                              onClick={() =>
                                handleSelectMonth(LEGACY_MONTH_KEY)
                              }>
                              <span className={styles.treeLabel}>
                                {LEGACY_MONTH_LABEL}
                              </span>
                              <span className={styles.treeCount}>
                                {legacyFacetCount}
                              </span>
                            </button>
                            <span
                              className={styles.treeToggleSpacer}
                              aria-hidden="true"
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </aside>

              {/* Main Right Column */}
              <div ref={listAnchorRef} className={styles.contentCol}>
                {/* Compact Top Toolbar */}
                <div className={styles.toolbarCard}>
                  <div className={styles.toolbar}>
                    <div className={styles.searchBox}>
                      <Search
                        size={15}
                        strokeWidth={1.9}
                        className={styles.searchIcon}
                        aria-hidden="true"
                      />
                      <input
                        ref={searchInputRef}
                        type="search"
                        value={query}
                        onChange={handleQueryChange}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            setQuery('');
                            setPage(1);
                            searchInputRef.current?.blur();
                          }
                        }}
                        placeholder="按标题、摘要或分类筛选文章…"
                        aria-label="筛选文章"
                        className={styles.searchInput}
                      />
                      {query ? (
                        <button
                          type="button"
                          className={styles.clearBtn}
                          onClick={() => {
                            setQuery('');
                            setPage(1);
                            searchInputRef.current?.focus();
                          }}
                          aria-label="清空搜索词">
                          <X size={14} strokeWidth={2} />
                        </button>
                      ) : (
                        <kbd className={styles.searchKbd} aria-hidden="true">
                          /
                        </kbd>
                      )}
                    </div>

                    <div className={styles.toolbarRight}>
                      <div
                        className={styles.segmented}
                        role="group"
                        aria-label="排序方式">
                        <button
                          type="button"
                          className={clsx(
                            styles.segBtn,
                            sortMode === 'updated' && styles.segBtnActive,
                          )}
                          aria-pressed={sortMode === 'updated'}
                          onClick={() => handleSortChange('updated')}>
                          <Clock
                            size={13.5}
                            strokeWidth={1.9}
                            aria-hidden="true"
                          />
                          <span>最近更新</span>
                        </button>
                        <button
                          type="button"
                          className={clsx(
                            styles.segBtn,
                            sortMode === 'published' && styles.segBtnActive,
                          )}
                          aria-pressed={sortMode === 'published'}
                          onClick={() => handleSortChange('published')}>
                          <Calendar
                            size={13.5}
                            strokeWidth={1.9}
                            aria-hidden="true"
                          />
                          <span>首次发布</span>
                        </button>
                      </div>

                      <div
                        className={styles.segmented}
                        role="group"
                        aria-label="列表视图">
                        <button
                          type="button"
                          className={clsx(
                            styles.segBtn,
                            viewMode === 'card' && styles.segBtnActive,
                          )}
                          aria-pressed={viewMode === 'card'}
                          title="摘要视图"
                          onClick={() => setViewMode('card')}>
                          <LayoutList
                            size={13.5}
                            strokeWidth={1.9}
                            aria-hidden="true"
                          />
                          <span>摘要</span>
                        </button>
                        <button
                          type="button"
                          className={clsx(
                            styles.segBtn,
                            viewMode === 'compact' && styles.segBtnActive,
                          )}
                          aria-pressed={viewMode === 'compact'}
                          title="紧凑目录视图"
                          onClick={() => setViewMode('compact')}>
                          <List
                            size={13.5}
                            strokeWidth={1.9}
                            aria-hidden="true"
                          />
                          <span>紧凑</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Tablet / Mobile Horizontal Filter Strips (hidden on >= 1080px) */}
                  <div className={styles.mobileFilters}>
                    <div
                      className={styles.categoryRow}
                      role="tablist"
                      aria-label="按栏目筛选">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={selectedCat === 'all'}
                        className={clsx(
                          styles.catPill,
                          selectedCat === 'all' && styles.catPillActive,
                        )}
                        onClick={() => handleSelectCat('all')}>
                        <span>全部</span>
                        <span className={styles.pillCount}>{allCatTotal}</span>
                      </button>
                      {categories.map((cat) => {
                        const count = useLiveCounts
                          ? nodeCounts.get(cat.id) || 0
                          : cat.count;
                        const isActive =
                          selectedCat === cat.id ||
                          activeCategoryPathIds[0] === cat.id;
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            className={clsx(
                              styles.catPill,
                              isActive && styles.catPillActive,
                              count === 0 && !isActive && styles.catPillEmpty,
                            )}
                            onClick={() => handleSelectCat(cat.id)}>
                            <span>{cat.label}</span>
                            <span className={styles.pillCount}>{count}</span>
                          </button>
                        );
                      })}
                    </div>

                    {mobileSubLevels.map(({parent, activeChildId}, idx) => {
                      const parentCount = useLiveCounts
                        ? nodeCounts.get(parent.id) || 0
                        : parent.count;
                      return (
                        <div
                          key={parent.id}
                          className={styles.subCategoryRow}
                          role="tablist"
                          aria-label={`${parent.label}子栏目`}>
                          <span className={styles.subRowLabel}>
                            {idx === 0 ? '子栏目' : parent.label}
                          </span>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={activeChildId === ''}
                            className={clsx(
                              styles.subPill,
                              activeChildId === '' && styles.subPillActive,
                            )}
                            onClick={() => handleSelectCat(parent.id)}>
                            <span>全部</span>
                            <span className={styles.subPillCount}>
                              {parentCount}
                            </span>
                          </button>
                          {parent.children!.map((child) => {
                            const count = useLiveCounts
                              ? nodeCounts.get(child.id) || 0
                              : child.count;
                            const isActive = activeChildId === child.id;
                            return (
                              <button
                                key={child.id}
                                type="button"
                                role="tab"
                                aria-selected={isActive}
                                className={clsx(
                                  styles.subPill,
                                  isActive && styles.subPillActive,
                                  count === 0 &&
                                    !isActive &&
                                    styles.catPillEmpty,
                                )}
                                onClick={() => handleSelectCat(child.id)}>
                                <span>{child.label}</span>
                                <span className={styles.subPillCount}>
                                  {count}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Results Panel */}
                <section className={styles.listPanel} aria-label="文章更新列表">
                  <div className={styles.statusBar}>
                    <div className={styles.statusLeft}>
                      <div className={styles.statusText}>
                        {totalMatches > 0 ? (
                          <>
                            共 <strong>{totalMatches}</strong> 篇文章
                            {totalMatches > PAGE_SIZE && (
                              <>
                                <span className={styles.statusSep}>·</span>
                                <span>
                                  当前显示第 {rangeStart}–{rangeEnd} 篇
                                </span>
                              </>
                            )}
                          </>
                        ) : (
                          <span>暂无匹配文章</span>
                        )}
                      </div>

                      {hasActiveFilters && (
                        <div className={styles.activeChips}>
                          {activeCategoryNode && (
                            <button
                              type="button"
                              className={styles.activeChip}
                              onClick={() => handleSelectCat('all')}
                              title="移除栏目筛选">
                              <span>
                                {activeCategoryNode.id.split('/').join(' / ')}
                              </span>
                              <X size={11.5} strokeWidth={2.2} />
                            </button>
                          )}
                          {selectedMonth && (
                            <button
                              type="button"
                              className={styles.activeChip}
                              onClick={() => {
                                setSelectedMonth('');
                                setPage(1);
                              }}
                              title="移除月份筛选">
                              <span>{formatMonthLabel(selectedMonth)}</span>
                              <X size={11.5} strokeWidth={2.2} />
                            </button>
                          )}
                          {query.trim() && (
                            <button
                              type="button"
                              className={styles.activeChip}
                              onClick={() => {
                                setQuery('');
                                setPage(1);
                              }}
                              title="清空关键词">
                              <span>“{query.trim()}”</span>
                              <X size={11.5} strokeWidth={2.2} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {hasActiveFilters && (
                      <button
                        type="button"
                        className={styles.resetBtn}
                        onClick={handleResetFilters}>
                        <RotateCcw
                          size={12.5}
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        <span>重置筛选</span>
                      </button>
                    )}
                  </div>

                  {totalMatches === 0 ? (
                    <div className={styles.emptyState}>
                      <div className={styles.emptyIcon} aria-hidden="true">
                        <Search size={24} strokeWidth={1.6} />
                      </div>
                      <div className={styles.emptyTitle}>
                        没有找到符合条件的文章
                      </div>
                      <p className={styles.emptyDesc}>
                        尝试缩短关键词、切换栏目或月份，或重置筛选条件查看全部{' '}
                        {stats.totalCount} 篇技术文档。
                      </p>
                      <button
                        type="button"
                        className={styles.emptyResetBtn}
                        onClick={handleResetFilters}>
                        重置筛选条件
                      </button>
                    </div>
                  ) : (
                    <div className={styles.timelineBody}>
                      {groupedPageItems.map((group) => {
                        const isPartialMonth =
                          group.items.length < group.monthTotal;
                        return (
                          <div
                            key={group.monthKey}
                            className={styles.monthGroup}>
                            <div className={styles.monthHeader}>
                              <span className={styles.monthTitle}>
                                <span
                                  className={clsx(
                                    styles.monthDot,
                                    group.isLegacy && styles.monthDotLegacy,
                                  )}
                                  aria-hidden="true"
                                />
                                {group.label}
                              </span>
                              <span className={styles.monthCount}>
                                {isPartialMonth
                                  ? `本页 ${group.items.length} 篇 · 共 ${group.monthTotal} 篇`
                                  : `${group.monthTotal} 篇`}
                              </span>
                            </div>

                            <div
                              className={
                                viewMode === 'card'
                                  ? styles.monthGrid
                                  : styles.monthList
                              }>
                              {group.items.map((article) => {
                                const primaryDate =
                                  sortMode === 'published'
                                    ? article.publishedAt
                                    : article.updatedAt;
                                const isLegacyDate = !primaryDate;
                                const isRevised =
                                  sortMode === 'updated' &&
                                  Boolean(article.updatedAt) &&
                                  (!article.publishedAt ||
                                    article.publishedAt !== article.updatedAt);

                                let dateTooltip: string;
                                if (isLegacyDate) {
                                  dateTooltip = '未在文章 frontmatter 中标注日期';
                                } else if (
                                  article.publishedAt &&
                                  article.updatedAt &&
                                  article.publishedAt !== article.updatedAt
                                ) {
                                  dateTooltip = `首次发布：${article.publishedAt} · 最近更新：${article.updatedAt}`;
                                } else if (
                                  !article.publishedAt &&
                                  article.updatedAt
                                ) {
                                  dateTooltip = `最近更新：${article.updatedAt}`;
                                } else {
                                  dateTooltip = `发布日期：${primaryDate}`;
                                }

                                if (viewMode === 'compact') {
                                  return (
                                    <Link
                                      key={article.permalink}
                                      to={article.permalink}
                                      className={styles.compactRow}>
                                      {isLegacyDate ? (
                                        <span
                                          title={dateTooltip}
                                          className={clsx(
                                            styles.compactDate,
                                            styles.legacyDate,
                                          )}>
                                          {LEGACY_DATE_BADGE}
                                        </span>
                                      ) : (
                                        <time
                                          dateTime={primaryDate}
                                          title={dateTooltip}
                                          className={styles.compactDate}>
                                          {primaryDate}
                                        </time>
                                      )}
                                      <span className={styles.compactTitle}>
                                        {renderHighlightedText(
                                          article.title,
                                          searchTokens,
                                        )}
                                      </span>
                                      <span className={styles.compactMeta}>
                                        {article.subCategory && (
                                          <span
                                            className={styles.compactSubCat}>
                                            {renderHighlightedText(
                                              article.subCategory,
                                              searchTokens,
                                            )}
                                          </span>
                                        )}
                                        {isRevised && (
                                          <span
                                            className={styles.revisedTag}
                                            title={dateTooltip}>
                                            修订
                                          </span>
                                        )}
                                        <span
                                          className={clsx(
                                            styles.articleCat,
                                            getCategoryToneClass(article.tone),
                                          )}>
                                          {article.category}
                                        </span>
                                      </span>
                                    </Link>
                                  );
                                }

                                return (
                                  <Link
                                    key={article.permalink}
                                    to={article.permalink}
                                    className={styles.articleItem}>
                                    <div className={styles.articleMeta}>
                                      <span
                                        className={clsx(
                                          styles.articleCat,
                                          getCategoryToneClass(article.tone),
                                        )}>
                                        {article.category}
                                      </span>
                                      {article.subCategory && (
                                        <span className={styles.articleSubCat}>
                                          {renderHighlightedText(
                                            article.subCategory,
                                            searchTokens,
                                          )}
                                        </span>
                                      )}
                                      <span
                                        className={styles.articleDateWrap}
                                        title={dateTooltip}>
                                        {isRevised && (
                                          <span className={styles.revisedTag}>
                                            修订
                                          </span>
                                        )}
                                        {isLegacyDate ? (
                                          <span
                                            className={clsx(
                                              styles.articleDate,
                                              styles.legacyDate,
                                            )}>
                                            {LEGACY_DATE_BADGE}
                                          </span>
                                        ) : (
                                          <time
                                            dateTime={primaryDate}
                                            className={styles.articleDate}>
                                            {primaryDate}
                                          </time>
                                        )}
                                      </span>
                                    </div>
                                    <div className={styles.articleTitle}>
                                      {renderHighlightedText(
                                        article.title,
                                        searchTokens,
                                      )}
                                    </div>
                                    {article.excerpt && (
                                      <p className={styles.articleExcerpt}>
                                        {renderHighlightedText(
                                          article.excerpt,
                                          searchTokens,
                                        )}
                                      </p>
                                    )}
                                  </Link>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Pagination Footer */}
                  {totalPages > 1 && (
                    <nav
                      className={styles.paginationBar}
                      aria-label="文章列表分页导航">
                      <div className={styles.paginationInfo}>
                        第 <strong>{safePage}</strong> / {totalPages} 页
                        <span className={styles.statusSep}>·</span>共{' '}
                        {totalMatches} 篇
                      </div>

                      <div className={styles.paginationControls}>
                        <button
                          type="button"
                          className={styles.pageNavBtn}
                          disabled={safePage <= 1}
                          onClick={() => handlePageChange(safePage - 1)}
                          aria-label="上一页">
                          <ChevronLeft
                            size={15}
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                          <span>上一页</span>
                        </button>

                        <div className={styles.pageNumbers}>
                          {paginationItems.map((item) => {
                            if (typeof item !== 'number') {
                              return (
                                <span
                                  key={item}
                                  className={styles.pageEllipsis}
                                  aria-hidden="true">
                                  …
                                </span>
                              );
                            }
                            const isCurrent = item === safePage;
                            return (
                              <button
                                key={item}
                                type="button"
                                className={clsx(
                                  styles.pageNumBtn,
                                  isCurrent && styles.pageNumBtnActive,
                                )}
                                aria-current={isCurrent ? 'page' : undefined}
                                onClick={() => handlePageChange(item)}>
                                {item}
                              </button>
                            );
                          })}
                        </div>

                        <button
                          type="button"
                          className={styles.pageNavBtn}
                          disabled={safePage >= totalPages}
                          onClick={() => handlePageChange(safePage + 1)}
                          aria-label="下一页">
                          <span>下一页</span>
                          <ChevronRight
                            size={15}
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                        </button>
                      </div>
                    </nav>
                  )}
                </section>
              </div>
            </div>
          </div>
        </main>
      </div>
    </Layout>
  );
}
