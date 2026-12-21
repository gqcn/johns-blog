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
import {useLocation} from '@docusaurus/router';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import clsx from 'clsx';
import {
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Filter,
  FolderOpen,
  FolderTree,
  Hash,
  Layers,
  Loader2,
  RotateCcw,
  Search,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import {
  carveDescriptionSnippet,
  ensureDocContextsLoaded,
  executeSiteSearch,
  extractSnippetsForLoadedDoc,
  getCachedIndexState,
  preloadSearchIndex,
} from './searchEngine';
import {FOCUS_SEARCH_INPUT_EVENT} from './constants';
import {buildSearchJumpUrl} from './searchJump';
import type {AnalyzedQuery} from './textAnalysis';
import type {
  SearchArticleMatch,
  SearchBootstrapData,
  SearchCategoryNode,
  SearchColumnItem,
  SearchMetaPayload,
  SearchRunResult,
  SearchTone,
} from './types';
import styles from './styles.module.css';

type SortMode = 'relevance' | 'updated';
type DocTypeFilter = 'all' | 'doc' | 'blog';
type MatchScopeFilter = 'all' | 'heading' | 'body';

const PAGE_SIZE = 15;
const DEFAULT_VISIBLE_COLUMNS = 6;
const DEFAULT_VISIBLE_SNIPPETS = 3;

const EMPTY_BOOTSTRAP: SearchBootstrapData = {
  version: '',
  shardCount: 64,
  stats: {
    articleCount: 0,
    docCount: 0,
    blogCount: 0,
    columnCount: 0,
  },
  hotKeywords: [],
  featuredColumns: [],
};

const EMPTY_RESULT: SearchRunResult = {
  columns: [],
  articles: [],
  highlightTerms: [],
  analysis: {
    concepts: [],
    phrases: [],
    excludes: [],
    corrections: [],
    synonyms: [],
  },
  usedPartialMatch: false,
  totalContextHits: 0,
  searchTimeMs: 0,
};

export {FOCUS_SEARCH_INPUT_EVENT};

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHighlightedText(
  text: string,
  terms: string[],
): React.ReactNode {
  if (!text || terms.length === 0) {
    return text;
  }
  const filtered = terms.filter((t) => t.length > 0);
  if (filtered.length === 0) {
    return text;
  }
  const pattern = new RegExp(`(${filtered.map(escapeRegExp).join('|')})`, 'gi');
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

function getToneClass(tone: SearchTone): string {
  switch (tone) {
    case 'ai-app':
      return styles.toneAiApp;
    case 'infra':
      return styles.toneInfra;
    case 'blog':
      return styles.toneBlog;
    case 'other':
      return styles.toneOther;
    default:
      return styles.toneCluster;
  }
}

function buildColumnHref(col: SearchColumnItem): string {
  if (col.href) {
    return col.href;
  }
  if (col.id === '博客') {
    return '/blog';
  }
  return `/updates?cat=${encodeURIComponent(col.id)}`;
}

function matchesCategoryPath(path: string[], selectedCat: string): boolean {
  if (selectedCat === 'all') {
    return true;
  }
  const full = path.join('/');
  return full === selectedCat || full.startsWith(`${selectedCat}/`);
}

function buildCategoryIndex(nodes: SearchCategoryNode[]): {
  nodeById: Map<string, SearchCategoryNode>;
  parentById: Map<string, string>;
} {
  const nodeById = new Map<string, SearchCategoryNode>();
  const parentById = new Map<string, string>();
  const visit = (list: SearchCategoryNode[], parentId?: string) => {
    for (const node of list) {
      nodeById.set(node.id, node);
      if (parentId) {
        parentById.set(node.id, parentId);
      }
      if (Array.isArray(node.children) && node.children.length > 0) {
        visit(node.children, node.id);
      }
    }
  };
  visit(nodes);
  return {nodeById, parentById};
}

function getAncestorIds(
  nodeId: string,
  parentById: Map<string, string>,
): string[] {
  const result: string[] = [];
  let cur: string | undefined = nodeId;
  while (cur) {
    result.unshift(cur);
    cur = parentById.get(cur);
  }
  return result;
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

export default function SearchPage({
  searchBootstrap,
}: {
  searchBootstrap?: SearchBootstrapData;
}): JSX.Element {
  const bootstrap = searchBootstrap ?? EMPTY_BOOTSTRAP;
  const {siteConfig} = useDocusaurusContext();
  const baseUrl = siteConfig.baseUrl || '/';
  const location = useLocation();

  const cached = getCachedIndexState();
  const [meta, setMeta] = useState<SearchMetaPayload | null>(cached.meta);
  const [searchError, setSearchError] = useState<string>('');
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [isLoadingContexts, setIsLoadingContexts] = useState<boolean>(false);
  const [searchResult, setSearchResult] = useState<SearchRunResult>(EMPTY_RESULT);
  const [analyzedQuery, setAnalyzedQuery] = useState<AnalyzedQuery | null>(null);
  const [contextTick, setContextTick] = useState<number>(0);

  const [inputValue, setInputValue] = useState<string>('');
  const [activeQuery, setActiveQuery] = useState<string>('');
  const [selectedCat, setSelectedCat] = useState<string>('all');
  const [expandedCats, setExpandedCats] = useState<Set<string>>(() => new Set());
  const [docType, setDocType] = useState<DocTypeFilter>('all');
  const [matchScope, setMatchScope] = useState<MatchScopeFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('relevance');
  const [page, setPage] = useState<number>(1);
  const [showAllColumns, setShowAllColumns] = useState<boolean>(false);
  const [expandedArticles, setExpandedArticles] = useState<Set<string>>(
    () => new Set(),
  );
  const [hydrated, setHydrated] = useState<boolean>(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const resultsAnchorRef = useRef<HTMLDivElement>(null);
  const isComposingRef = useRef<boolean>(false);
  const searchSeqRef = useRef<number>(0);

  // 1. Hydrate from URL query params & respond to navigation changes (Back/Forward)
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const params = new URLSearchParams(location.search);
    const qParam = params.get('q') || '';
    const catParam = params.get('cat') || 'all';
    const typeParam = params.get('type');
    const scopeParam = params.get('scope');
    const sortParam = params.get('sort');
    const pageParam = Number.parseInt(params.get('page') || '1', 10);

    setInputValue(qParam);
    setActiveQuery(qParam.trim());
    setSelectedCat(catParam || 'all');
    setDocType(
      typeParam === 'doc' || typeParam === 'blog' ? typeParam : 'all',
    );
    setMatchScope(
      scopeParam === 'heading' || scopeParam === 'body' ? scopeParam : 'all',
    );
    setSortMode(sortParam === 'updated' ? 'updated' : 'relevance');
    setPage(Number.isFinite(pageParam) && pageParam > 0 ? pageParam : 1);
    setHydrated(true);
  }, [location.search]);

  // 2. Auto-focus input & listen for navbar focus event
  useEffect(() => {
    const focusInput = () => {
      const el = inputRef.current;
      if (!el) {
        return;
      }
      el.focus();
      if (el.value) {
        el.select();
      }
    };
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
    window.addEventListener(FOCUS_SEARCH_INPUT_EVENT, focusInput);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(FOCUS_SEARCH_INPUT_EVENT, focusInput);
    };
  }, []);

  // 3. Page-local `/` shortcut focuses search input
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
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 4. Preload Tier-1 index metadata + vocabulary ONLY (zero full-text bodies downloaded)
  useEffect(() => {
    let cancelled = false;
    preloadSearchIndex(baseUrl, bootstrap.version)
      .then(({meta: loadedMeta}) => {
        if (!cancelled) {
          setMeta(loadedMeta);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSearchError(
            err instanceof Error ? err.message : '搜索索引加载失败，请稍后重试',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [baseUrl, bootstrap.version]);

  // 5. Light debounce from inputValue -> activeQuery
  useEffect(() => {
    if (isComposingRef.current) {
      return undefined;
    }
    const trimmed = inputValue.trim();
    if (trimmed === activeQuery) {
      return undefined;
    }
    const timer = window.setTimeout(
      () => {
        setActiveQuery(trimmed);
        setPage(1);
        setShowAllColumns(false);
        setExpandedArticles(new Set());
      },
      trimmed === '' ? 0 : 120,
    );
    return () => window.clearTimeout(timer);
  }, [inputValue, activeQuery]);

  // 6. Execute sharded BM25F search (fetches ONLY the 1-5 tiny posting shards for this query!)
  useEffect(() => {
    const seq = ++searchSeqRef.current;
    if (!activeQuery) {
      setSearchResult(EMPTY_RESULT);
      setAnalyzedQuery(null);
      setIsSearching(false);
      setIsLoadingContexts(false);
      setSearchError('');
      return;
    }

    setIsSearching(true);
    setSearchError('');

    executeSiteSearch(activeQuery, baseUrl, bootstrap.version)
      .then(({result, analyzed}) => {
        if (seq !== searchSeqRef.current) {
          return;
        }
        setSearchResult(result);
        setAnalyzedQuery(analyzed);
        setIsSearching(false);
      })
      .catch((err) => {
        if (seq !== searchSeqRef.current) {
          return;
        }
        setIsSearching(false);
        setSearchError(
          err instanceof Error ? err.message : '检索失败，请稍后重试',
        );
      });
  }, [activeQuery, baseUrl, bootstrap.version]);

  // 7. Sync state -> URL cleanly without polluting browser history stack
  useEffect(() => {
    if (!hydrated || typeof window === 'undefined') {
      return;
    }
    const params = new URLSearchParams();
    if (activeQuery) {
      params.set('q', activeQuery);
    }
    if (selectedCat !== 'all') {
      params.set('cat', selectedCat);
    }
    if (docType !== 'all') {
      params.set('type', docType);
    }
    if (matchScope !== 'all') {
      params.set('scope', matchScope);
    }
    if (sortMode !== 'relevance') {
      params.set('sort', sortMode);
    }
    if (page > 1) {
      params.set('page', String(page));
    }
    const qs = params.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
    const currUrl = `${window.location.pathname}${window.location.search}`;
    if (nextUrl !== currUrl) {
      window.history.replaceState(null, '', nextUrl);
    }
  }, [hydrated, activeQuery, selectedCat, docType, matchScope, sortMode, page]);

  const categoryTree = meta?.categoryTree ?? [];
  const {nodeById, parentById} = useMemo(
    () => buildCategoryIndex(categoryTree),
    [categoryTree],
  );

  // 8. Facet counts (docType, matchScope, category tree)
  const {docTypeCounts, scopeCounts} = useMemo(() => {
    let docCount = 0;
    let blogCount = 0;
    let headingCount = 0;
    let bodyCount = 0;

    for (const item of searchResult.articles) {
      if (item.doc.y === 'b') {
        blogCount += 1;
      } else {
        docCount += 1;
      }
      if (item.hasTitleOrHeadingMatch) {
        headingCount += 1;
      }
      if (item.hasBodyMatch) {
        bodyCount += 1;
      }
    }
    return {
      docTypeCounts: {
        all: searchResult.articles.length,
        doc: docCount,
        blog: blogCount,
      },
      scopeCounts: {
        all: searchResult.articles.length,
        heading: headingCount,
        body: bodyCount,
      },
    };
  }, [searchResult.articles]);

  const preCategoryArticles = useMemo(() => {
    return searchResult.articles.filter((item) => {
      if (docType === 'doc' && item.doc.y !== 'd') {
        return false;
      }
      if (docType === 'blog' && item.doc.y !== 'b') {
        return false;
      }
      if (matchScope === 'heading' && !item.hasTitleOrHeadingMatch) {
        return false;
      }
      if (matchScope === 'body' && !item.hasBodyMatch) {
        return false;
      }
      return true;
    });
  }, [searchResult.articles, docType, matchScope]);

  const categoryHitCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of preCategoryArticles) {
      const path = item.doc.c;
      for (let i = 0; i < path.length; i += 1) {
        const id = path.slice(0, i + 1).join('/');
        counts.set(id, (counts.get(id) || 0) + 1);
      }
    }
    return counts;
  }, [preCategoryArticles]);

  useEffect(() => {
    if (!activeQuery) {
      return;
    }
    const next = new Set<string>();
    for (const root of categoryTree) {
      if ((categoryHitCounts.get(root.id) || 0) > 0 && root.children?.length) {
        next.add(root.id);
        for (const child of root.children) {
          if (
            child.id === 'AI技术/技术专栏' &&
            (categoryHitCounts.get(child.id) || 0) > 0
          ) {
            next.add(child.id);
          }
        }
      }
    }
    if (selectedCat !== 'all') {
      for (const anc of getAncestorIds(selectedCat, parentById)) {
        next.add(anc);
      }
    }
    setExpandedCats(next);
  }, [activeQuery, categoryTree, categoryHitCounts, selectedCat, parentById]);

  const filteredArticles = useMemo(() => {
    let list = preCategoryArticles;
    if (selectedCat !== 'all') {
      list = list.filter((item) =>
        matchesCategoryPath(item.doc.c, selectedCat),
      );
    }
    if (sortMode === 'updated') {
      return [...list].sort((a, b) => {
        if (b.doc.u !== a.doc.u) {
          return b.doc.u.localeCompare(a.doc.u);
        }
        return b.score - a.score;
      });
    }
    return list;
  }, [preCategoryArticles, selectedCat, sortMode]);

  const totalArticles = filteredArticles.length;
  const totalPages = Math.max(1, Math.ceil(totalArticles / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const rangeStart = totalArticles === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(safePage * PAGE_SIZE, totalArticles);

  const pageArticlesBase = useMemo(
    () =>
      filteredArticles.slice(
        (safePage - 1) * PAGE_SIZE,
        safePage * PAGE_SIZE,
      ),
    [filteredArticles, safePage],
  );

  // 9. ON-DEMAND context fetch: load ONLY `docs/<id>.json` for the currently visible page (~15 docs)!
  const visibleDocIdsKey = useMemo(
    () => pageArticlesBase.map((item) => item.doc.i).join(','),
    [pageArticlesBase],
  );

  useEffect(() => {
    if (!activeQuery || !analyzedQuery || !visibleDocIdsKey) {
      setIsLoadingContexts(false);
      return undefined;
    }
    let cancelled = false;
    const docIds = visibleDocIdsKey
      .split(',')
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id));

    if (docIds.length === 0) {
      return undefined;
    }

    setIsLoadingContexts(true);
    ensureDocContextsLoaded(
      baseUrl,
      meta?.version || bootstrap.version,
      docIds,
    )
      .then((didFetch) => {
        if (cancelled) {
          return;
        }
        setIsLoadingContexts(false);
        if (didFetch) {
          setContextTick((t) => t + 1);
        }
      })
      .catch((err) => {
        console.error('[SearchPage] Failed to load on-demand contexts:', err);
        if (!cancelled) {
          setIsLoadingContexts(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeQuery, analyzedQuery, visibleDocIdsKey, baseUrl, meta?.version, bootstrap.version]);

  // Hydrate visible page cards with freshly extracted on-demand context snippets
  const pageArticles = useMemo(() => {
    void contextTick;
    if (!analyzedQuery) {
      return pageArticlesBase;
    }
    return pageArticlesBase.map((item) => {
      const {snippets, loaded} = extractSnippetsForLoadedDoc(
        item.doc,
        analyzedQuery,
      );
      if (!loaded) {
        return item;
      }
      return {
        ...item,
        snippets,
        contextLoaded: true,
      };
    });
  }, [pageArticlesBase, analyzedQuery, contextTick]);

  const paginationItems = useMemo(
    () => buildPaginationItems(safePage, totalPages),
    [safePage, totalPages],
  );

  const activeCategoryAncestors = useMemo(
    () =>
      selectedCat === 'all' ? [] : getAncestorIds(selectedCat, parentById),
    [selectedCat, parentById],
  );
  const activeAncestorSet = useMemo(
    () => new Set(activeCategoryAncestors.slice(0, -1)),
    [activeCategoryAncestors],
  );

  const hasFilters =
    selectedCat !== 'all' || docType !== 'all' || matchScope !== 'all';

  const mobileTopCategories = useMemo(
    () =>
      categoryTree.filter(
        (node) => (categoryHitCounts.get(node.id) || 0) > 0,
      ),
    [categoryTree, categoryHitCounts],
  );

  const handleApplyKeyword = useCallback((kw: string) => {
    setInputValue(kw);
    setActiveQuery(kw.trim());
    setSelectedCat('all');
    setDocType('all');
    setMatchScope('all');
    setPage(1);
    setShowAllColumns(false);
    setExpandedArticles(new Set());
    inputRef.current?.focus();
  }, []);

  const handleApplyCorrection = useCallback(
    (from: string, to: string) => {
      const replaced = activeQuery.replace(
        new RegExp(escapeRegExp(from), 'gi'),
        to,
      );
      handleApplyKeyword(replaced);
    },
    [activeQuery, handleApplyKeyword],
  );

  const handleSelectCat = useCallback(
    (catId: string) => {
      setSelectedCat((prev) =>
        prev === catId && catId !== 'all' ? 'all' : catId,
      );
      if (catId !== 'all') {
        setExpandedCats((prev) => {
          const next = new Set(prev);
          for (const anc of getAncestorIds(catId, parentById)) {
            next.add(anc);
          }
          return next;
        });
      }
      setPage(1);
    },
    [parentById],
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

  const handleResetFilters = useCallback(() => {
    setSelectedCat('all');
    setDocType('all');
    setMatchScope('all');
    setPage(1);
  }, []);

  const handleToggleArticleSnippets = useCallback((slug: string) => {
    setExpandedArticles((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) {
        next.delete(slug);
      } else {
        next.add(slug);
      }
      return next;
    });
  }, []);

  const handlePageChange = useCallback(
    (nextPage: number) => {
      const clamped = Math.min(Math.max(1, nextPage), totalPages);
      setPage(clamped);
      if (typeof window !== 'undefined' && resultsAnchorRef.current) {
        const rect = resultsAnchorRef.current.getBoundingClientRect();
        if (rect.top < 76) {
          window.scrollTo({
            top: Math.max(0, window.scrollY + rect.top - 76),
            behavior: 'smooth',
          });
        }
      }
    },
    [totalPages],
  );

  const handleFormSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = inputValue.trim();
      setActiveQuery(trimmed);
      setPage(1);
    },
    [inputValue],
  );

  const renderCategoryTreeNodes = (
    nodes: SearchCategoryNode[],
    depth: number,
  ): React.ReactNode => {
    const visible = nodes.filter(
      (n) => (categoryHitCounts.get(n.id) || 0) > 0 || selectedCat === n.id,
    );
    if (visible.length === 0) {
      return null;
    }
    return visible.map((node) => {
      const count = categoryHitCounts.get(node.id) || 0;
      const isActive = selectedCat === node.id;
      const isAncestor = activeAncestorSet.has(node.id);
      const visibleChildren = (node.children || []).filter(
        (c) => (categoryHitCounts.get(c.id) || 0) > 0 || selectedCat === c.id,
      );
      const hasChildren = visibleChildren.length > 0;
      const isExpanded = hasChildren && expandedCats.has(node.id);
      const isRoot = depth === 0;

      return (
        <div key={node.id} className={styles.treeBranch}>
          <div className={styles.treeRow}>
            <button
              type="button"
              title={node.label}
              aria-pressed={isActive}
              className={clsx(
                isRoot ? styles.treeItem : styles.subTreeItem,
                isAncestor && !isActive && styles.treeItemAncestor,
                isActive &&
                  (isRoot ? styles.treeItemActive : styles.subTreeItemActive),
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
                    styles.chevron,
                    !isExpanded && styles.chevronClosed,
                  )}
                />
              </button>
            ) : (
              <span className={styles.treeToggleSpacer} aria-hidden="true" />
            )}
          </div>
          {isExpanded && (
            <div
              className={clsx(
                styles.subTreeList,
                depth >= 1 && styles.subTreeListNested,
              )}>
              {renderCategoryTreeNodes(visibleChildren, depth + 1)}
            </div>
          )}
        </div>
      );
    });
  };

  const pageTitle = activeQuery
    ? `搜索“${activeQuery}” | John's Blog`
    : "全站搜索 | John's Blog";

  const visibleColumns = showAllColumns
    ? searchResult.columns
    : searchResult.columns.slice(0, DEFAULT_VISIBLE_COLUMNS);

  const {analysis} = searchResult;
  const hasAnalysisSignals =
    analysis.corrections.length > 0 ||
    analysis.synonyms.length > 0 ||
    analysis.phrases.length > 0 ||
    analysis.excludes.length > 0 ||
    analysis.concepts.length >= 3;

  const renderArticleCard = (item: SearchArticleMatch) => {
    const {
      doc,
      matchedHeadings,
      snippets,
      contextLoaded,
      totalOccurrences,
      matchedConcepts,
      totalConcepts,
    } = item;
    const isExpanded = expandedArticles.has(doc.s);
    const displayedSnippets = isExpanded
      ? snippets
      : snippets.slice(0, DEFAULT_VISIBLE_SNIPPETS);
    const hiddenSnippetCount = Math.max(
      0,
      snippets.length - DEFAULT_VISIBLE_SNIPPETS,
    );
    const terms = searchResult.highlightTerms;

    return (
      <article key={doc.s} className={styles.articleCard}>
        {/* Row 1: Category Badge + Full Clickable Column Breadcrumb + Meta */}
        <div className={styles.articleMetaRow}>
          <span className={clsx(styles.catBadge, getToneClass(doc.tn))}>
            {doc.cat}
          </span>

          <nav className={styles.breadcrumbTrail} aria-label="所属栏目路径">
            {doc.c.map((seg, idx) => {
              const catId = doc.c.slice(0, idx + 1).join('/');
              return (
                <React.Fragment key={catId}>
                  {idx > 0 && (
                    <span className={styles.breadcrumbSep} aria-hidden="true">
                      /
                    </span>
                  )}
                  <button
                    type="button"
                    className={styles.breadcrumbBtn}
                    title={`仅筛选“${seg}”栏目`}
                    onClick={() => handleSelectCat(catId)}>
                    {renderHighlightedText(seg, terms)}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>

          <div className={styles.articleRightMeta}>
            {totalConcepts >= 3 && (
              <span className={styles.coverageBadge}>
                匹配 {matchedConcepts}/{totalConcepts} 词
              </span>
            )}
            {totalOccurrences > 0 && (
              <span className={styles.hitCountBadge}>
                命中 {totalOccurrences} 处
              </span>
            )}
            {doc.u && (
              <time dateTime={doc.u} className={styles.articleDate}>
                {doc.u}
              </time>
            )}
          </div>
        </div>

        {/* Row 2: Article Title */}
        <h3 className={styles.articleTitle}>
          <Link to={doc.s} className={styles.articleTitleLink}>
            {renderHighlightedText(doc.t, terms)}
          </Link>
        </h3>

        {/* Row 3: Matched Section Heading Anchor Chips */}
        {matchedHeadings.length > 0 && (
          <div className={styles.matchedHeadingsRow} aria-label="命中章节">
            <span className={styles.matchedHeadingsLabel}>命中章节</span>
            {matchedHeadings.map((h) => (
              <Link
                key={`${doc.s}#${h.id}`}
                to={h.url}
                className={styles.headingChip}>
                <Hash size={11.5} strokeWidth={2.2} aria-hidden="true" />
                <span>{renderHighlightedText(h.text, terms)}</span>
              </Link>
            ))}
          </div>
        )}

        {/* Row 4: On-Demand Keyword Context Snippets */}
        {displayedSnippets.length > 0 ? (
          <div className={styles.snippetsPanel}>
            {displayedSnippets.map((snippet, idx) => (
              <Link
                key={`${doc.s}-${snippet.headingId}-${idx}`}
                to={snippet.url}
                className={styles.snippetItem}>
                <div className={styles.snippetSectionRow}>
                  <span className={styles.snippetSectionTag}>
                    {snippet.heading ? (
                      <>
                        <Hash size={11.5} strokeWidth={2.2} aria-hidden="true" />
                        <span>{renderHighlightedText(snippet.heading, terms)}</span>
                      </>
                    ) : (
                      <>
                        <FileText size={11.5} strokeWidth={2.1} aria-hidden="true" />
                        <span>正文导语</span>
                      </>
                    )}
                  </span>
                  <span className={styles.snippetJumpHint}>
                    {snippet.isHeadingMatch ? '直达章节' : '定位关键字'}
                    <ArrowRight
                      size={11.5}
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  </span>
                </div>
                <p className={styles.snippetText}>
                  {renderHighlightedText(snippet.text, terms)}
                </p>
              </Link>
            ))}

            {hiddenSnippetCount > 0 && (
              <button
                type="button"
                className={styles.expandSnippetsBtn}
                onClick={() => handleToggleArticleSnippets(doc.s)}>
                {isExpanded ? (
                  <>收起更多上下文</>
                ) : (
                  <>展开另外 {hiddenSnippetCount} 处关键字上下文</>
                )}
              </button>
            )}
          </div>
        ) : (
          doc.d && (
            <div className={styles.snippetsPanel}>
              <Link
                to={
                  terms.length > 0
                    ? buildSearchJumpUrl({
                        slug: doc.s,
                        focusTerm: terms[0],
                        highlightTerms: terms,
                      })
                    : doc.s
                }
                className={styles.snippetItem}>
                <p className={styles.snippetText}>
                  {renderHighlightedText(doc.d, terms)}
                </p>
                {!contextLoaded && isLoadingContexts && (
                  <span className={styles.inlineContextLoading}>
                    <Loader2
                      size={11.5}
                      strokeWidth={2.2}
                      className={styles.spinIcon}
                      aria-hidden="true"
                    />
                    正在按需提取正文上下文…
                  </span>
                )}
              </Link>
            </div>
          )
        )}
      </article>
    );
  };

  return (
    <Layout>
      <Head>
        <title>{pageTitle}</title>
        <meta name="robots" content="noindex, follow" />
        <meta
          name="description"
          content="John's Blog 全站搜索引擎：基于分片倒排索引与 BM25F 相关性排序，支持中文分词、同义词扩展、拼写容错与按需正文上下文提取。"
        />
      </Head>

      <div className={clsx(styles.page, 'disable_numbered_headings')}>
        {/* 1. Top Search Hero Band */}
        <header className={styles.heroBand}>
          <div className={styles.inner}>
            <div className={styles.heroTopRow}>
              <div className={styles.heroHeading}>
                <div className={styles.eyebrow}>Site Search Engine</div>
                <h1 className={styles.title}>全站搜索</h1>
              </div>

              <div className={styles.heroStats} aria-label="搜索引擎规格">
                <div className={styles.statItem}>
                  <span className={styles.statKey}>索引规模</span>
                  <span className={styles.statVal}>
                    {bootstrap.stats.articleCount} 篇 · {bootstrap.stats.columnCount}{' '}
                    栏目
                  </span>
                </div>
                <div className={styles.statItem}>
                  <span className={styles.statKey}>检索引擎</span>
                  <span className={styles.statVal}>
                    BM25F 分片倒排 · 按需拉取正文
                  </span>
                </div>
              </div>
            </div>

            {/* Primary Search Form */}
            <form
              className={styles.searchForm}
              role="search"
              onSubmit={handleFormSubmit}>
              <div className={styles.searchInputWrap}>
                <Search
                  size={19}
                  strokeWidth={2}
                  className={styles.searchIcon}
                  aria-hidden="true"
                />
                <input
                  ref={inputRef}
                  type="text"
                  role="searchbox"
                  inputMode="search"
                  enterKeyHint="search"
                  name="q"
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  onCompositionStart={() => {
                    isComposingRef.current = true;
                  }}
                  onCompositionEnd={(e) => {
                    isComposingRef.current = false;
                    const val = e.currentTarget.value;
                    setInputValue(val);
                    setActiveQuery(val.trim());
                    setPage(1);
                  }}
                  placeholder='输入关键字或自然语言短句（如 千卡集群怎么排查显存溢出、"Ring AllReduce"、RDMA -RoCE、K8s 调度）…'
                  aria-label="搜索全站栏目、文章与正文内容"
                  autoComplete="off"
                  spellCheck={false}
                  className={styles.searchInput}
                />

                {inputValue ? (
                  <button
                    type="button"
                    className={styles.clearBtn}
                    onClick={() => {
                      setInputValue('');
                      setActiveQuery('');
                      setPage(1);
                      inputRef.current?.focus();
                    }}
                    aria-label="清空搜索关键字">
                    <X size={15} strokeWidth={2.2} />
                  </button>
                ) : (
                  <kbd className={styles.shortcutKbd} aria-hidden="true">
                    /
                  </kbd>
                )}

                <button type="submit" className={styles.submitBtn}>
                  搜索
                </button>
              </div>
            </form>

            {/* Quick Hot Keywords (shown when input is empty) */}
            {!activeQuery && bootstrap.hotKeywords.length > 0 && (
              <div className={styles.hotRow} aria-label="热门搜索关键词">
                <span className={styles.hotLabel}>
                  <Sparkles size={13} strokeWidth={2} aria-hidden="true" />
                  <span>热门检索</span>
                </span>
                <div className={styles.hotPills}>
                  {bootstrap.hotKeywords.map((kw) => (
                    <button
                      key={kw}
                      type="button"
                      className={styles.hotPill}
                      onClick={() => handleApplyKeyword(kw)}>
                      {kw}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </header>

        {/* 2. Main Body */}
        <main className={styles.mainSection}>
          <div className={styles.inner}>
            {searchError ? (
              <div className={styles.errorCard} role="alert">
                <p className={styles.errorTitle}>搜索引擎索引加载失败</p>
                <p className={styles.errorDesc}>{searchError}</p>
                <button
                  type="button"
                  className={styles.primaryGhostBtn}
                  onClick={() => window.location.reload()}>
                  刷新页面重试
                </button>
              </div>
            ) : !activeQuery ? (
              /* Discovery View */
              <div className={styles.discoveryWrap}>
                <section className={styles.discoverySection}>
                  <div className={styles.sectionHeader}>
                    <div className={styles.sectionTitleGroup}>
                      <Layers
                        size={16}
                        strokeWidth={2}
                        className={styles.sectionIcon}
                        aria-hidden="true"
                      />
                      <h2 className={styles.sectionTitle}>按栏目浏览全站内容</h2>
                    </div>
                    <Link to="/updates" className={styles.sectionActionLink}>
                      查看全部更新归档
                      <ArrowRight size={13.5} strokeWidth={2} aria-hidden="true" />
                    </Link>
                  </div>

                  <div className={styles.featuredColumnsGrid}>
                    {bootstrap.featuredColumns.map((col) => {
                      const parentPath =
                        col.path.length > 1
                          ? col.path.slice(0, -1).join(' / ')
                          : '';
                      return (
                        <Link
                          key={col.id}
                          to={buildColumnHref(col)}
                          className={styles.featuredColumnCard}>
                          <div className={styles.featuredColTop}>
                            <span
                              className={clsx(
                                styles.catBadge,
                                getToneClass(col.tone),
                              )}>
                              {col.shortLabel}
                            </span>
                            <span className={styles.featuredColCount}>
                              {col.docCount} 篇
                            </span>
                          </div>
                          {parentPath && (
                            <div className={styles.featuredColPath}>
                              {parentPath}
                            </div>
                          )}
                          <div className={styles.featuredColTitle}>
                            {col.title}
                          </div>
                          {col.description && (
                            <p className={styles.featuredColDesc}>
                              {col.description}
                            </p>
                          )}
                        </Link>
                      );
                    })}
                  </div>
                </section>

                <section className={styles.tipsGrid} aria-label="搜索引擎能力说明">
                  <div className={styles.tipCard}>
                    <div className={styles.tipTitle}>自然语言分词与 BM25F 排序</div>
                    <p className={styles.tipDesc}>
                      直接输入问题短句（如{' '}
                      <button
                        type="button"
                        className={styles.tipExampleBtn}
                        onClick={() =>
                          handleApplyKeyword('千卡集群怎么排查显存溢出')
                        }>
                        千卡集群怎么排查显存溢出
                      </button>
                      ），自动去停用词、中文分词并按 BM25F 与同节共现度排序。
                    </p>
                  </div>
                  <div className={styles.tipCard}>
                    <div className={styles.tipTitle}>同义词扩展与拼写容错</div>
                    <p className={styles.tipDesc}>
                      支持技术别名自动互通（如{' '}
                      <button
                        type="button"
                        className={styles.tipExampleBtn}
                        onClick={() => handleApplyKeyword('K8s 调度')}>
                        K8s 调度
                      </button>
                      、
                      <button
                        type="button"
                        className={styles.tipExampleBtn}
                        onClick={() => handleApplyKeyword('OOM')}>
                        OOM
                      </button>
                      ）以及英文拼写容错（如{' '}
                      <button
                        type="button"
                        className={styles.tipExampleBtn}
                        onClick={() => handleApplyKeyword('Kubenetes')}>
                        Kubenetes
                      </button>
                      ）。
                    </p>
                  </div>
                  <div className={styles.tipCard}>
                    <div className={styles.tipTitle}>高级检索语法与按需上下文</div>
                    <p className={styles.tipDesc}>
                      支持{' '}
                      <button
                        type="button"
                        className={styles.tipExampleBtn}
                        onClick={() => handleApplyKeyword('"Ring AllReduce"')}>
                        &quot;Ring AllReduce&quot;
                      </button>{' '}
                      精确短语与{' '}
                      <button
                        type="button"
                        className={styles.tipExampleBtn}
                        onClick={() => handleApplyKeyword('RDMA -RoCE')}>
                        RDMA -RoCE
                      </button>{' '}
                      排除词；只按需拉取当前页命中文章正文提取上下文，不加载全站全文。
                    </p>
                  </div>
                </section>
              </div>
            ) : isSearching && searchResult.articles.length === 0 ? (
              <div className={styles.loadingCard}>
                <Loader2
                  size={24}
                  strokeWidth={2}
                  className={styles.spinIcon}
                  aria-hidden="true"
                />
                <span>正在按需检索倒排分片…</span>
              </div>
            ) : (
              /* Active Search Workspace */
              <div ref={resultsAnchorRef} className={styles.workspace}>
                {/* Desktop Sticky Sidebar */}
                <aside className={styles.sidebar} aria-label="搜索结果筛选栏">
                  <div className={styles.sidebarCard}>
                    <div className={styles.sidebarGroup}>
                      <div className={styles.sidebarGroupTitle}>
                        <FolderTree
                          size={14}
                          strokeWidth={1.9}
                          aria-hidden="true"
                        />
                        <span>命中栏目分布</span>
                      </div>
                      <div className={styles.treeList}>
                        <div className={styles.treeRow}>
                          <button
                            type="button"
                            aria-pressed={selectedCat === 'all'}
                            className={clsx(
                              styles.treeItem,
                              selectedCat === 'all' && styles.treeItemActive,
                            )}
                            onClick={() => handleSelectCat('all')}>
                            <span className={styles.treeLabel}>全部命中栏目</span>
                            <span className={styles.treeCount}>
                              {preCategoryArticles.length}
                            </span>
                          </button>
                          <span
                            className={styles.treeToggleSpacer}
                            aria-hidden="true"
                          />
                        </div>
                        {renderCategoryTreeNodes(categoryTree, 0)}
                      </div>
                    </div>

                    <div
                      className={clsx(
                        styles.sidebarGroup,
                        styles.sidebarGroupDivider,
                      )}>
                      <div className={styles.sidebarGroupTitle}>
                        <BookOpen
                          size={14}
                          strokeWidth={1.9}
                          aria-hidden="true"
                        />
                        <span>内容来源</span>
                      </div>
                      <div className={styles.treeList}>
                        {(
                          [
                            ['all', '全部来源', docTypeCounts.all],
                            ['doc', '技术文档', docTypeCounts.doc],
                            ['blog', '个人博客', docTypeCounts.blog],
                          ] as const
                        ).map(([val, label, count]) => (
                          <button
                            key={val}
                            type="button"
                            aria-pressed={docType === val}
                            className={clsx(
                              styles.treeItem,
                              docType === val && styles.treeItemActive,
                              count === 0 &&
                                docType !== val &&
                                styles.treeItemEmpty,
                            )}
                            onClick={() => {
                              setDocType(val);
                              setPage(1);
                            }}>
                            <span className={styles.treeLabel}>{label}</span>
                            <span className={styles.treeCount}>{count}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div
                      className={clsx(
                        styles.sidebarGroup,
                        styles.sidebarGroupDivider,
                      )}>
                      <div className={styles.sidebarGroupTitle}>
                        <Filter
                          size={14}
                          strokeWidth={1.9}
                          aria-hidden="true"
                        />
                        <span>命中位置</span>
                      </div>
                      <div className={styles.treeList}>
                        {(
                          [
                            ['all', '全部位置', scopeCounts.all],
                            ['heading', '标题或章节命中', scopeCounts.heading],
                            ['body', '正文上下文命中', scopeCounts.body],
                          ] as const
                        ).map(([val, label, count]) => (
                          <button
                            key={val}
                            type="button"
                            aria-pressed={matchScope === val}
                            className={clsx(
                              styles.treeItem,
                              matchScope === val && styles.treeItemActive,
                              count === 0 &&
                                matchScope !== val &&
                                styles.treeItemEmpty,
                            )}
                            onClick={() => {
                              setMatchScope(val);
                              setPage(1);
                            }}>
                            <span className={styles.treeLabel}>{label}</span>
                            <span className={styles.treeCount}>{count}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </aside>

                {/* Right Main Results Column */}
                <div className={styles.resultsCol}>
                  {/* Status & Query Analysis Bar */}
                  <div className={styles.summaryBar}>
                    <div className={styles.summaryTopRow}>
                      <div className={styles.summaryLeft}>
                        <span className={styles.summaryText}>
                          关键词 <strong>“{activeQuery}”</strong>：找到{' '}
                          <strong>{searchResult.columns.length}</strong> 个相关栏目，
                          <strong>{totalArticles}</strong> 篇文章
                          {searchResult.totalContextHits > 0 && (
                            <>
                              <span className={styles.statusSep}>·</span>
                              共 <strong>{searchResult.totalContextHits}</strong>{' '}
                              处内容命中
                            </>
                          )}
                          {searchResult.searchTimeMs > 0 && (
                            <>
                              <span className={styles.statusSep}>·</span>
                              <span className={styles.latencyText}>
                                {searchResult.searchTimeMs} ms
                              </span>
                            </>
                          )}
                        </span>

                        {(isSearching || isLoadingContexts) && (
                          <span className={styles.corpusLoadingBadge}>
                            <Loader2
                              size={12.5}
                              strokeWidth={2.2}
                              className={styles.spinIcon}
                              aria-hidden="true"
                            />
                            <span>
                              {isSearching
                                ? '检索倒排分片…'
                                : '按需提取本页正文上下文…'}
                            </span>
                          </span>
                        )}
                      </div>

                      <div className={styles.summaryRight}>
                        <div
                          className={styles.segmented}
                          role="group"
                          aria-label="排序方式">
                          <button
                            type="button"
                            className={clsx(
                              styles.segBtn,
                              sortMode === 'relevance' && styles.segBtnActive,
                            )}
                            aria-pressed={sortMode === 'relevance'}
                            onClick={() => {
                              setSortMode('relevance');
                              setPage(1);
                            }}>
                            <Sparkles
                              size={13}
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span>BM25F 相关度</span>
                          </button>
                          <button
                            type="button"
                            className={clsx(
                              styles.segBtn,
                              sortMode === 'updated' && styles.segBtnActive,
                            )}
                            aria-pressed={sortMode === 'updated'}
                            onClick={() => {
                              setSortMode('updated');
                              setPage(1);
                            }}>
                            <Clock
                              size={13}
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span>最近更新</span>
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Query Intelligence Signals (Segmentation / Typo Correction / Synonyms / Syntax) */}
                    {hasAnalysisSignals && (
                      <div className={styles.analysisRow}>
                        {analysis.corrections.map((corr) => (
                          <button
                            key={`${corr.from}-${corr.to}`}
                            type="button"
                            className={styles.correctionPill}
                            title={`点击替换为“${corr.to}”`}
                            onClick={() =>
                              handleApplyCorrection(corr.from, corr.to)
                            }>
                            <Wand2
                              size={12}
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span>
                              已容错纠错：{corr.from} → <strong>{corr.to}</strong>
                            </span>
                          </button>
                        ))}

                        {analysis.synonyms.map((syn) => (
                          <span
                            key={syn.from}
                            className={styles.synonymPill}>
                            同义词扩展：{syn.from} ↔ {syn.expanded.join(' / ')}
                          </span>
                        ))}

                        {analysis.phrases.map((ph) => (
                          <span key={ph} className={styles.syntaxPill}>
                            精确短语：“{ph}”
                          </span>
                        ))}

                        {analysis.excludes.map((ex) => (
                          <span key={ex} className={styles.excludePill}>
                            已排除：-{ex}
                          </span>
                        ))}

                        {analysis.concepts.length >= 3 && (
                          <span className={styles.segmentPill}>
                            分词：{analysis.concepts.join(' · ')}
                          </span>
                        )}
                      </div>
                    )}

                    {searchResult.usedPartialMatch && (
                      <div className={styles.fallbackNotice}>
                        未找到同时包含全部检索词的文章，以下按 BM25F 相关性展示高覆盖度的相近结果。
                      </div>
                    )}

                    {/* Active Filter Chips */}
                    {hasFilters && (
                      <div className={styles.activeFiltersRow}>
                        <div className={styles.activeChips}>
                          {selectedCat !== 'all' && (
                            <button
                              type="button"
                              className={styles.activeChip}
                              onClick={() => handleSelectCat('all')}
                              title="移除栏目筛选">
                              <span>
                                栏目：
                                {(nodeById.get(selectedCat)?.id || selectedCat)
                                  .split('/')
                                  .join(' / ')}
                              </span>
                              <X size={11.5} strokeWidth={2.2} />
                            </button>
                          )}
                          {docType !== 'all' && (
                            <button
                              type="button"
                              className={styles.activeChip}
                              onClick={() => {
                                setDocType('all');
                                setPage(1);
                              }}>
                              <span>
                                来源：{docType === 'doc' ? '技术文档' : '个人博客'}
                              </span>
                              <X size={11.5} strokeWidth={2.2} />
                            </button>
                          )}
                          {matchScope !== 'all' && (
                            <button
                              type="button"
                              className={styles.activeChip}
                              onClick={() => {
                                setMatchScope('all');
                                setPage(1);
                              }}>
                              <span>
                                位置：
                                {matchScope === 'heading'
                                  ? '标题或章节命中'
                                  : '正文上下文命中'}
                              </span>
                              <X size={11.5} strokeWidth={2.2} />
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          className={styles.resetBtn}
                          onClick={handleResetFilters}>
                          <RotateCcw
                            size={12}
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                          <span>重置筛选</span>
                        </button>
                      </div>
                    )}

                    {/* Mobile Horizontal Column Filter Strip */}
                    {mobileTopCategories.length > 0 && (
                      <div className={styles.mobileFilterStrip}>
                        <button
                          type="button"
                          className={clsx(
                            styles.mobilePill,
                            selectedCat === 'all' && styles.mobilePillActive,
                          )}
                          onClick={() => handleSelectCat('all')}>
                          <span>全部</span>
                          <span className={styles.mobilePillCount}>
                            {preCategoryArticles.length}
                          </span>
                        </button>
                        {mobileTopCategories.map((node) => {
                          const count = categoryHitCounts.get(node.id) || 0;
                          const isActive =
                            selectedCat === node.id ||
                            activeCategoryAncestors[0] === node.id;
                          return (
                            <button
                              key={node.id}
                              type="button"
                              className={clsx(
                                styles.mobilePill,
                                isActive && styles.mobilePillActive,
                              )}
                              onClick={() => handleSelectCat(node.id)}>
                              <span>{node.label}</span>
                              <span className={styles.mobilePillCount}>
                                {count}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Section 1: Matched Columns */}
                  {searchResult.columns.length > 0 && (
                    <section
                      className={styles.panel}
                      aria-label="搜索出的相关栏目">
                      <div className={styles.panelHeader}>
                        <div className={styles.panelTitleGroup}>
                          <FolderOpen
                            size={16}
                            strokeWidth={2}
                            className={styles.panelIcon}
                            aria-hidden="true"
                          />
                          <h2 className={styles.panelTitle}>匹配栏目</h2>
                          <span className={styles.panelBadge}>
                            {searchResult.columns.length} 个
                          </span>
                        </div>

                        {searchResult.columns.length >
                          DEFAULT_VISIBLE_COLUMNS && (
                          <button
                            type="button"
                            className={styles.panelToggleBtn}
                            onClick={() => setShowAllColumns((v) => !v)}>
                            {showAllColumns
                              ? '收起部分栏目'
                              : `展开全部 ${searchResult.columns.length} 个栏目`}
                          </button>
                        )}
                      </div>

                      <div className={styles.columnsGrid}>
                        {visibleColumns.map(({column, matchedArticleCount}) => {
                          const isFilteredToThis = selectedCat === column.id;
                          const parentTrail =
                            column.path.length > 1
                              ? column.path.slice(0, -1).join(' / ')
                              : '';
                          return (
                            <div
                              key={column.id}
                              className={clsx(
                                styles.columnCard,
                                isFilteredToThis && styles.columnCardActive,
                              )}>
                              <div className={styles.columnCardTop}>
                                <span
                                  className={clsx(
                                    styles.catBadge,
                                    getToneClass(column.tone),
                                  )}>
                                  栏目
                                </span>
                                {parentTrail && (
                                  <span
                                    className={styles.columnParentPath}
                                    title={parentTrail}>
                                    {renderHighlightedText(
                                      parentTrail,
                                      searchResult.highlightTerms,
                                    )}
                                  </span>
                                )}
                                <span className={styles.columnDocCount}>
                                  共 {column.docCount} 篇
                                </span>
                              </div>

                              <Link
                                to={buildColumnHref(column)}
                                className={styles.columnTitleLink}>
                                {renderHighlightedText(
                                  column.title,
                                  searchResult.highlightTerms,
                                )}
                              </Link>

                              {column.description && (
                                <p className={styles.columnDesc}>
                                  {renderHighlightedText(
                                    carveDescriptionSnippet(
                                      column.description,
                                      searchResult.highlightTerms,
                                    ),
                                    searchResult.highlightTerms,
                                  )}
                                </p>
                              )}

                              <div className={styles.columnActions}>
                                <button
                                  type="button"
                                  className={clsx(
                                    styles.columnFilterBtn,
                                    isFilteredToThis &&
                                      styles.columnFilterBtnActive,
                                  )}
                                  onClick={() => handleSelectCat(column.id)}>
                                  {isFilteredToThis
                                    ? '✓ 已筛选此栏目'
                                    : matchedArticleCount > 0
                                      ? `仅看此栏目 (${matchedArticleCount} 篇命中)`
                                      : '筛选此栏目'}
                                </button>
                                <Link
                                  to={buildColumnHref(column)}
                                  className={styles.columnEnterLink}>
                                  进入栏目
                                  <ArrowRight
                                    size={12.5}
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                </Link>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {/* Section 2: Matched Articles & On-Demand Keyword Contexts */}
                  <section
                    className={styles.panel}
                    aria-label="匹配文章与关键字上下文">
                    <div className={styles.panelHeader}>
                      <div className={styles.panelTitleGroup}>
                        <FileText
                          size={16}
                          strokeWidth={2}
                          className={styles.panelIcon}
                          aria-hidden="true"
                        />
                        <h2 className={styles.panelTitle}>
                          匹配文章与关键字上下文
                        </h2>
                        <span className={styles.panelBadge}>
                          {totalArticles} 篇
                        </span>
                      </div>

                      {totalArticles > PAGE_SIZE && (
                        <span className={styles.rangeHint}>
                          当前显示第 {rangeStart}–{rangeEnd} 篇
                        </span>
                      )}
                    </div>

                    {totalArticles === 0 ? (
                      <div className={styles.emptyState}>
                        <div className={styles.emptyIcon} aria-hidden="true">
                          <Search size={24} strokeWidth={1.6} />
                        </div>
                        <div className={styles.emptyTitle}>
                          未找到与“{activeQuery}”匹配的文章
                        </div>
                        <p className={styles.emptyDesc}>
                          {hasFilters
                            ? '当前启用了栏目或来源筛选条件，尝试重置筛选后查看全站匹配结果。'
                            : '可以尝试减少限定词、去掉引号或排除条件，或点击下方热门主题探索。'}
                        </p>
                        {hasFilters ? (
                          <button
                            type="button"
                            className={styles.primaryGhostBtn}
                            onClick={handleResetFilters}>
                            重置筛选条件
                          </button>
                        ) : (
                          bootstrap.hotKeywords.length > 0 && (
                            <div className={styles.emptyHotPills}>
                              {bootstrap.hotKeywords.slice(0, 8).map((kw) => (
                                <button
                                  key={kw}
                                  type="button"
                                  className={styles.hotPill}
                                  onClick={() => handleApplyKeyword(kw)}>
                                  {kw}
                                </button>
                              ))}
                            </div>
                          )
                        )}
                      </div>
                    ) : (
                      <>
                        <div className={styles.articleList}>
                          {pageArticles.map(renderArticleCard)}
                        </div>

                        {totalPages > 1 && (
                          <nav
                            className={styles.paginationBar}
                            aria-label="搜索结果分页导航">
                            <div className={styles.paginationInfo}>
                              第 <strong>{safePage}</strong> / {totalPages} 页
                              <span className={styles.statusSep}>·</span>共{' '}
                              {totalArticles} 篇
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
                                      aria-current={
                                        isCurrent ? 'page' : undefined
                                      }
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
                      </>
                    )}
                  </section>
                </div>
              </div>
            )}
          </div>
        </main>
      </div>
    </Layout>
  );
}
