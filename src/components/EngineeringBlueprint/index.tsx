import React, {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {createPortal} from 'react-dom';
import Link from '@docusaurus/Link';
import {useLocation} from '@docusaurus/router';
import clsx from 'clsx';
import {
  AlignLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Layers,
  Maximize2,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  findColumnForDoc,
  type SiteColumnWritingStatus,
} from '@site/src/columns';
import {useSidebarAwareHref} from '@site/src/sidebarContext';
import DraftBadge from '@site/src/components/DraftBadge';

import styles from './styles.module.css';

export interface BlueprintArticleNode {
  id: string;
  title: string;
  summary?: string;
  href?: string;
  draft?: boolean;
  deliverable?: string;
}

export interface BlueprintModuleNode {
  id: string;
  title: string;
  moduleHref?: string;
  summary?: string;
  draft?: boolean;
  children: BlueprintArticleNode[];
}

export type BlueprintStageChild = BlueprintModuleNode | BlueprintArticleNode;

export interface BlueprintStageNode {
  id: string;
  stageCode?: string;
  stageShort?: string;
  stageTag?: string;
  title: string;
  chapterHref?: string;
  summary?: string;
  artifacts?: string[];
  draft?: boolean;
  children: BlueprintStageChild[];
}

function isModuleNode(node: BlueprintStageChild): node is BlueprintModuleNode {
  return Array.isArray((node as BlueprintModuleNode).children);
}

export interface BlueprintRootNode {
  id: string;
  title: string;
  summary?: string;
  children: BlueprintStageNode[];
}

export interface EngineeringBlueprintProps {
  data: BlueprintRootNode;
  /** 默认是否展开每篇文章的核心脉络简介（默认 true，方便直观纵览全套工程设计） */
  defaultShowSummary?: boolean;
  /** 可显式传入专栏编写状态；省略时自动根据当前路由匹配 `columns.ts` 配置 */
  writingStatus?: SiteColumnWritingStatus;
}

const STAGE_THEME_CLASSES = [
  styles.stageTheme0,
  styles.stageTheme1,
  styles.stageTheme2,
  styles.stageTheme3,
  styles.stageTheme4,
  styles.stageTheme5,
];

function splitArticleTitle(raw: string): {
  index?: string;
  lead: string;
  rest?: string;
} {
  let body = raw.trim();
  let index: string | undefined;
  const idxMatch = /^(\d{1,3})\s*[|｜]\s*(.+)$/.exec(body);
  if (idxMatch) {
    index = idxMatch[1];
    body = idxMatch[2].trim();
  }
  const colonIdx = body.indexOf('：');
  if (colonIdx > 1 && colonIdx < body.length - 1) {
    return {
      index,
      lead: body.slice(0, colonIdx).trim(),
      rest: body.slice(colonIdx + 1).trim(),
    };
  }
  return {index, lead: body};
}

function splitModuleTitle(raw: string): {code?: string; text: string} {
  const trimmed = raw.trim();
  const m = /^(\d+\.\d+)\s+(.+)$/.exec(trimmed);
  if (m) {
    return {code: m[1], text: m[2].trim()};
  }
  return {text: trimmed};
}

function stripCnChapterPrefix(raw: string): string {
  return raw.replace(/^[一二三四五六七八九十百]+[、.．]\s*/, '').trim();
}

function countStageStats(stage: BlueprintStageNode): {
  total: number;
  linked: number;
} {
  let total = 0;
  let linked = 0;
  for (const child of stage.children || []) {
    if (isModuleNode(child)) {
      for (const art of child.children || []) {
        total += 1;
        if (art.href && art.href.trim().length > 0) {
          linked += 1;
        }
      }
    } else {
      total += 1;
      if (child.href && child.href.trim().length > 0) {
        linked += 1;
      }
    }
  }
  return {total, linked};
}

function ArticleCard({
  article,
  showSummary,
  isPinned,
  onTogglePin,
}: {
  article: BlueprintArticleNode;
  showSummary: boolean;
  isPinned: boolean;
  onTogglePin: (id: string) => void;
}): JSX.Element {
  const rawHref = article.href?.trim();
  const targetHref = useSidebarAwareHref(rawHref);
  const {index, lead, rest} = useArticleTitleParts(article.title);
  const hasSummary = Boolean(article.summary && article.summary.trim().length > 0);
  const summaryVisible = hasSummary && (showSummary || isPinned);

  const innerContent = (
    <>
      <div className={styles.articleTop}>
        {index && (
          <span
            className={clsx(
              styles.articleIndex,
              targetHref ? styles.articleIndexLive : styles.articleIndexPlanned,
            )}>
            {index}
          </span>
        )}

        <div className={styles.articleHeadingWrap}>
          <div className={styles.articleTitleLine}>
            <span className={styles.articleTitleLead}>{lead}</span>
            {rest && (
              <>
                <span className={styles.articleTitleColon}>：</span>
                <span className={styles.articleTitleRest}>{rest}</span>
              </>
            )}
          </div>
        </div>

        <div className={styles.articleRightMeta}>
          {article.deliverable && (
            <span className={styles.deliverableTag} title="本篇沉淀的核心工程模型或组件">
              {article.deliverable}
            </span>
          )}
          {targetHref ? (
            <span className={styles.liveActionChip}>
              <span>阅读</span>
              <ArrowUpRight className={styles.liveArrowIcon} aria-hidden="true" />
            </span>
          ) : (
            <span className={styles.plannedMetaGroup}>
              <span className={styles.plannedChip}>规划中</span>
              {hasSummary && !showSummary && (
                <ChevronDown
                  className={clsx(
                    styles.summaryChevron,
                    isPinned && styles.summaryChevronOpen,
                  )}
                  aria-hidden="true"
                />
              )}
            </span>
          )}
        </div>
      </div>

      {summaryVisible && (
        <p className={styles.articleSummary}>{article.summary}</p>
      )}
    </>
  );

  if (targetHref) {
    return (
      <Link
        to={targetHref}
        className={clsx(styles.articleCard, styles.articleCardLive)}>
        {innerContent}
      </Link>
    );
  }

  const interactive = hasSummary && !showSummary;

  return (
    <div
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-expanded={interactive ? summaryVisible : undefined}
      onClick={interactive ? () => onTogglePin(article.id) : undefined}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onTogglePin(article.id);
              }
            }
          : undefined
      }
      className={clsx(
        styles.articleCard,
        styles.articleCardPlanned,
        interactive && styles.articleCardInteractive,
      )}>
      {innerContent}
    </div>
  );
}

function useArticleTitleParts(title: string) {
  return useMemo(() => splitArticleTitle(title), [title]);
}

function ModulePod({
  moduleNode,
  showSummary,
  pinnedIds,
  onTogglePin,
}: {
  moduleNode: BlueprintModuleNode;
  showSummary: boolean;
  pinnedIds: ReadonlySet<string>;
  onTogglePin: (id: string) => void;
}): JSX.Element {
  const {code, text} = useMemo(
    () => splitModuleTitle(moduleNode.title),
    [moduleNode.title],
  );
  const moduleHref = useSidebarAwareHref(moduleNode.moduleHref);

  return (
    <div className={styles.modulePod}>
      <div className={styles.moduleHeader}>
        <div className={styles.moduleTitleRow}>
          {code && <span className={styles.moduleCodeBadge}>{code}</span>}
          {moduleHref ? (
            <Link to={moduleHref} className={styles.moduleTitleLink}>
              <span>{text}</span>
              <ChevronRight className={styles.moduleLinkIcon} aria-hidden="true" />
            </Link>
          ) : (
            <h4 className={styles.moduleTitleText}>{text}</h4>
          )}
        </div>
        {moduleNode.summary && (
          <p className={styles.moduleSummary}>{moduleNode.summary}</p>
        )}
      </div>

      <div className={styles.articleList}>
        {moduleNode.children.map((article) => (
          <ArticleCard
            key={article.id}
            article={article}
            showSummary={showSummary}
            isPinned={pinnedIds.has(article.id)}
            onTogglePin={onTogglePin}
          />
        ))}
      </div>
    </div>
  );
}

function StageBlueprintPod({
  stage,
  stageIndex,
  themeClass,
  isCollapsed,
  onToggleCollapse,
  showSummary,
  pinnedIds,
  onTogglePin,
  writingStatus,
}: {
  stage: BlueprintStageNode;
  stageIndex: number;
  themeClass: string;
  isCollapsed: boolean;
  onToggleCollapse: (id: string) => void;
  showSummary: boolean;
  pinnedIds: ReadonlySet<string>;
  onTogglePin: (id: string) => void;
  writingStatus?: SiteColumnWritingStatus;
}): JSX.Element {
  const chapterHref = useSidebarAwareHref(stage.chapterHref);
  const stats = useMemo(() => countStageStats(stage), [stage]);
  const cleanTitle = useMemo(
    () => stripCnChapterPrefix(stage.title),
    [stage.title],
  );
  const stageCode =
    stage.stageCode || `STAGE ${String(stageIndex + 1).padStart(2, '0')}`;

  return (
    <section
      className={clsx(
        styles.stagePod,
        themeClass,
        isCollapsed && styles.stagePodCollapsed,
      )}
      aria-label={stage.title}>
      <header className={styles.stageHeader}>
        <div className={styles.stageHeaderMain}>
          <div className={styles.stageMetaTop}>
            <span className={styles.stageCodePill}>{stageCode}</span>
            {stage.stageTag && (
              <span className={styles.stageTagLabel}>{stage.stageTag}</span>
            )}
            <span
              className={clsx(
                styles.stageCountChip,
                writingStatus && stats.linked > 0 && styles.stageCountChipDraft,
              )}
              title={
                writingStatus && stats.linked > 0
                  ? '已产出初稿，仍在审查与修改中'
                  : undefined
              }>
              {stats.linked > 0
                ? writingStatus
                  ? `初稿 ${stats.linked}/${stats.total} 篇`
                  : `已更 ${stats.linked}/${stats.total} 篇`
                : `规划 ${stats.total} 篇`}
            </span>
            {stage.draft && <DraftBadge tone="onLight" />}
          </div>

          <div className={styles.stageTitleRow}>
            <h3 className={styles.stageTitle}>
              {chapterHref ? (
                <Link to={chapterHref} className={styles.stageTitleLink}>
                  {cleanTitle}
                </Link>
              ) : (
                cleanTitle
              )}
            </h3>
          </div>

          {stage.summary && (
            <p className={styles.stageSummary}>{stage.summary}</p>
          )}
        </div>

        <div className={styles.stageHeaderAside}>
          {stage.artifacts && stage.artifacts.length > 0 && (
            <div
              className={styles.artifactCluster}
              title="本阶段涉及的核心工程目录或治理资产">
              <span className={styles.artifactClusterLabel}>核心资产</span>
              <div className={styles.artifactChips}>
                {stage.artifacts.map((art) => (
                  <code key={art} className={styles.artifactCode}>
                    {art}
                  </code>
                ))}
              </div>
            </div>
          )}

          <div className={styles.stageHeaderActions}>
            {chapterHref && (
              <Link to={chapterHref} className={styles.chapterGuideBtn}>
                <BookOpen className={styles.btnSmallIcon} aria-hidden="true" />
                <span>篇章导读</span>
                <ArrowRight className={styles.btnSmallIcon} aria-hidden="true" />
              </Link>
            )}
            <button
              type="button"
              className={styles.collapseStageBtn}
              aria-expanded={!isCollapsed}
              aria-label={isCollapsed ? `展开 ${stage.title}` : `收起 ${stage.title}`}
              title={
                isCollapsed
                  ? stage.children.some(isModuleNode)
                    ? '展开本阶段模块与文章'
                    : '展开本阶段文章'
                  : '收起本阶段'
              }
              onClick={() => onToggleCollapse(stage.id)}>
              <ChevronDown
                className={clsx(
                  styles.collapseChevron,
                  isCollapsed && styles.collapseChevronClosed,
                )}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>
      </header>

      {!isCollapsed &&
        (stage.children.some(isModuleNode) ? (
          <div className={styles.moduleGrid}>
            {stage.children.map((child) =>
              isModuleNode(child) ? (
                <ModulePod
                  key={child.id}
                  moduleNode={child}
                  showSummary={showSummary}
                  pinnedIds={pinnedIds}
                  onTogglePin={onTogglePin}
                />
              ) : (
                <ArticleCard
                  key={child.id}
                  article={child}
                  showSummary={showSummary}
                  isPinned={pinnedIds.has(child.id)}
                  onTogglePin={onTogglePin}
                />
              ),
            )}
          </div>
        ) : (
          <div className={styles.directArticleList}>
            {stage.children.map((child) => (
              <ArticleCard
                key={child.id}
                article={child as BlueprintArticleNode}
                showSummary={showSummary}
                isPinned={pinnedIds.has(child.id)}
                onTogglePin={onTogglePin}
              />
            ))}
          </div>
        ))}
    </section>
  );
}

export default function EngineeringBlueprint({
  data,
  defaultShowSummary = true,
  writingStatus: writingStatusProp,
}: EngineeringBlueprintProps): JSX.Element {
  const {pathname} = useLocation();
  const writingStatus =
    writingStatusProp ?? findColumnForDoc(undefined, pathname)?.writingStatus;
  const [selectedStageId, setSelectedStageId] = useState<string>('all');
  const [showSummary, setShowSummary] = useState<boolean>(defaultShowSummary);
  const [collapsedStageIds, setCollapsedStageIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(() => new Set());
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  useEffect(() => {
    if (!isFullscreen) {
      return undefined;
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullscreen]);

  const globalStats = useMemo(() => {
    let stages = 0;
    let modules = 0;
    let articles = 0;
    let linked = 0;

    for (const stage of data.children || []) {
      stages += 1;
      for (const child of stage.children || []) {
        if (isModuleNode(child)) {
          modules += 1;
          for (const art of child.children || []) {
            articles += 1;
            if (art.href && art.href.trim().length > 0) {
              linked += 1;
            }
          }
        } else {
          articles += 1;
          if (child.href && child.href.trim().length > 0) {
            linked += 1;
          }
        }
      }
    }
    return {stages, modules, articles, linked};
  }, [data]);

  const stageThemeMap = useMemo(() => {
    const map = new Map<string, string>();
    (data.children || []).forEach((stage, idx) => {
      map.set(
        stage.id,
        STAGE_THEME_CLASSES[idx % STAGE_THEME_CLASSES.length],
      );
    });
    return map;
  }, [data.children]);

  const stageIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    (data.children || []).forEach((stage, idx) => {
      map.set(stage.id, idx);
    });
    return map;
  }, [data.children]);

  const filteredStages = useMemo(() => {
    if (selectedStageId === 'all') {
      return data.children || [];
    }
    return (data.children || []).filter((stage) => stage.id === selectedStageId);
  }, [data.children, selectedStageId]);

  const hasActiveFilter = selectedStageId !== 'all';

  const handleResetFilters = useCallback(() => {
    setSelectedStageId('all');
    setCollapsedStageIds(new Set());
  }, []);

  const handleToggleStageCollapse = useCallback((stageId: string) => {
    setCollapsedStageIds((prev) => {
      const next = new Set(prev);
      if (next.has(stageId)) {
        next.delete(stageId);
      } else {
        next.add(stageId);
      }
      return next;
    });
  }, []);

  const allCollapsed =
    filteredStages.length > 0 &&
    filteredStages.every((s) => collapsedStageIds.has(s.id));

  const handleToggleCollapseAll = useCallback(() => {
    if (allCollapsed) {
      setCollapsedStageIds(new Set());
    } else {
      setCollapsedStageIds(new Set(filteredStages.map((s) => s.id)));
    }
  }, [allCollapsed, filteredStages]);

  const handleTogglePin = useCallback((articleId: string) => {
    setPinnedIds((prev) => {
      const next = new Set(prev);
      if (next.has(articleId)) {
        next.delete(articleId);
      } else {
        next.add(articleId);
      }
      return next;
    });
  }, []);

  const boardElement = (
    <div
      className={clsx(
        'disable_numbered_headings',
        styles.blueprintShell,
        isFullscreen && styles.blueprintFullscreen,
      )}>
      {/* 1. Top Control Deck */}
      <div className={styles.controlDeck}>
        <div className={styles.deckIdentity}>
          <div className={styles.deckStatsRow}>
            {writingStatus && (
              <>
                <DraftBadge
                  tone="onLight"
                  label={writingStatus.badge}
                  title={writingStatus.summary}
                  className={styles.deckWritingBadge}
                />
                <span className={styles.statDot} aria-hidden="true">·</span>
              </>
            )}
            <span className={styles.statItem}>
              <strong>{globalStats.stages}</strong> 大生命周期阶段
            </span>
            {globalStats.modules > 0 && (
              <>
                <span className={styles.statDot} aria-hidden="true">·</span>
                <span className={styles.statItem}>
                  <strong>{globalStats.modules}</strong> 个工程模块
                </span>
              </>
            )}
            <span className={styles.statDot} aria-hidden="true">·</span>
            <span className={styles.statItem}>
              {writingStatus ? '已产出初稿' : '已发布'}{' '}
              <strong>{globalStats.linked}</strong> / {globalStats.articles} 篇
            </span>
          </div>
        </div>

        <div className={styles.deckToolbar}>
          <button
            type="button"
            className={clsx(styles.toolBtn, showSummary && styles.toolBtnActive)}
            aria-pressed={showSummary}
            onClick={() => setShowSummary((v) => !v)}
            title={showSummary ? '切换为紧凑单行标题视图' : '展开全部文章的核心设计摘要'}>
            <AlignLeft className={styles.toolIcon} aria-hidden="true" />
            <span>{showSummary ? '隐藏摘要' : '显示摘要'}</span>
          </button>

          <button
            type="button"
            className={styles.toolBtn}
            onClick={handleToggleCollapseAll}
            title={allCollapsed ? '展开所有工程阶段' : '折叠所有工程阶段'}>
            <ChevronsUpDown className={styles.toolIcon} aria-hidden="true" />
            <span>{allCollapsed ? '展开全部' : '折叠阶段'}</span>
          </button>

          {hasActiveFilter && (
            <button
              type="button"
              className={clsx(styles.toolBtn, styles.toolBtnReset)}
              onClick={handleResetFilters}
              title="清除所有阶段与组件筛选条件">
              <RotateCcw className={styles.toolIcon} aria-hidden="true" />
              <span>重置筛选</span>
            </button>
          )}

          <button
            type="button"
            className={styles.toolBtn}
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? '退出全屏看板 (Esc)' : '全屏沉浸浏览工程蓝图'}>
            {isFullscreen ? (
              <>
                <X className={styles.toolIcon} aria-hidden="true" />
                <span>退出全屏</span>
              </>
            ) : (
              <>
                <Maximize2 className={styles.toolIcon} aria-hidden="true" />
                <span>全屏看板</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* 2. 6-Stage Lifecycle Pipeline Stepper */}
      <div
        className={styles.pipelineTrackWrap}
        role="navigation"
        aria-label="AI工程六大生命周期阶段导航">
        <div className={styles.pipelineTrack}>
          {(data.children || []).map((stage, idx) => {
            const stats = countStageStats(stage);
            const isSelected = selectedStageId === stage.id;
            const isDimmed =
              selectedStageId !== 'all' && selectedStageId !== stage.id;
            const themeClass =
              stageThemeMap.get(stage.id) ?? STAGE_THEME_CLASSES[0];

            return (
              <React.Fragment key={stage.id}>
                <button
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() =>
                    setSelectedStageId((prev) =>
                      prev === stage.id ? 'all' : stage.id,
                    )
                  }
                  className={clsx(
                    styles.pipelineNode,
                    themeClass,
                    isSelected && styles.pipelineNodeActive,
                    isDimmed && styles.pipelineNodeDimmed,
                  )}
                  title={`点击聚焦「${stage.title}」（再次点击显示全部阶段）`}>
                  <div className={styles.pipelineNodeTop}>
                    <span className={styles.pipelineStepNum}>
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span className={styles.pipelineStepShort}>
                      {stage.stageShort || `阶段 ${idx + 1}`}
                    </span>
                    <span className={styles.pipelineStepCount}>
                      {stats.linked}/{stats.total}
                    </span>
                  </div>
                  <div className={styles.pipelineStepTag}>
                    {stage.stageTag || stripCnChapterPrefix(stage.title)}
                  </div>
                </button>

                {idx < (data.children?.length ?? 0) - 1 && (
                  <span className={styles.pipelineConnector} aria-hidden="true">
                    <ArrowRight className={styles.pipelineConnectorIcon} />
                  </span>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* 3. Stage Blueprint Pods */}
      <div className={styles.stagesContainer}>
        {filteredStages.length === 0 ? (
          <div className={styles.emptyState}>
            <Layers className={styles.emptyIcon} aria-hidden="true" />
            <p className={styles.emptyText}>
              当前筛选组合下暂无匹配文章，可重置筛选查看完整工程蓝图。
            </p>
            <button
              type="button"
              className={styles.emptyResetBtn}
              onClick={handleResetFilters}>
              恢复显示全部 {globalStats.articles} 篇规划
            </button>
          </div>
        ) : (
          filteredStages.map((stage) => {
            const origIndex = stageIndexMap.get(stage.id) ?? 0;
            const themeClass =
              stageThemeMap.get(stage.id) ?? STAGE_THEME_CLASSES[0];
            return (
              <StageBlueprintPod
                key={stage.id}
                stage={stage}
                stageIndex={origIndex}
                themeClass={themeClass}
                isCollapsed={collapsedStageIds.has(stage.id)}
                onToggleCollapse={handleToggleStageCollapse}
                showSummary={showSummary}
                pinnedIds={pinnedIds}
                onTogglePin={handleTogglePin}
                writingStatus={writingStatus}
              />
            );
          })
        )}
      </div>
    </div>
  );

  if (isFullscreen && typeof document !== 'undefined') {
    return createPortal(
      <div className={styles.fullscreenBackdrop}>{boardElement}</div>,
      document.body,
    );
  }

  return boardElement;
}
