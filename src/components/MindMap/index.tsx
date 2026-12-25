import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {createPortal} from 'react-dom';
import Link from '@docusaurus/Link';
import clsx from 'clsx';
import {
  AlignLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  ChevronsUpDown,
  Layers,
  Maximize2,
  RotateCcw,
  Star,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {TransformComponent, TransformWrapper} from 'react-zoom-pan-pinch';
import {useSidebarAwareHref} from '@site/src/sidebarContext';
import DraftBadge from '@site/src/components/DraftBadge';

import styles from './styles.module.css';

export type MindMapNode = {
  id: string;
  title: string;
  /** 分支节点的模块定位/依赖说明，或文章叶子节点的主要目的与内容简述 */
  summary?: string;
  /** 文章链接；配置后高亮，点击在新标签页打开。留空或省略则显示为灰色待补充状态 */
  href?: string;
  /** 是否为核心重点文章（涵盖关键架构原理、顶层设计或一线工程实践，建议优先精读） */
  featured?: boolean;
  /** 栏目仍在编写。为 true 时在标题末尾展示草稿标识 */
  draft?: boolean;
  children?: MindMapNode[];
};

export type MindMapExpandMode = 'linked' | 'all' | 'modules' | 'chapters';

export type MindMapProps = {
  data: MindMapNode;
  /**
   * 初始展开模式（默认 'all'：展开全部篇章、子模块与文章叶子节点；
   * 也可设为 'linked' 仅展开已关联模块，或 'modules' / 'chapters'）。
   */
  defaultExpandMode?: MindMapExpandMode;
  /** 显式指定初始展开层级（可选；传入时优先于 defaultExpandMode） */
  defaultExpandDepth?: number;
  /** 是否默认展开文章叶子节点的简介（默认 false，精简模式悬停可预览简介） */
  defaultShowSummary?: boolean;
};

const PALETTE_CLASSES = [
  styles.palette0,
  styles.palette1,
  styles.palette2,
  styles.palette3,
  styles.palette4,
  styles.palette5,
  styles.palette6,
];

function collectExpandedIds(
  node: MindMapNode,
  maxDepth: number,
  depth = 0,
  acc = new Set<string>(),
): Set<string> {
  if (node.children && node.children.length > 0 && depth < maxDepth) {
    acc.add(node.id);
    for (const child of node.children) {
      collectExpandedIds(child, maxDepth, depth + 1, acc);
    }
  }
  return acc;
}

function hasLinkedLeaf(node: MindMapNode): boolean {
  if (!node.children || node.children.length === 0) {
    return Boolean(node.href && node.href.trim().length > 0);
  }
  return node.children.some(hasLinkedLeaf);
}

/**
 * 智能展开：默认展开根节点与全部篇章（展示所有子模块骨架），
 * 仅自动展开子树中包含「已关联文章」的模块，其余待补充模块折叠至模块层。
 */
function collectLinkedExpandedIds(
  node: MindMapNode,
  depth = 0,
  acc = new Set<string>(),
): Set<string> {
  if (!node.children || node.children.length === 0) {
    return acc;
  }
  const shouldExpand = depth < 2 || hasLinkedLeaf(node);
  if (shouldExpand) {
    acc.add(node.id);
    for (const child of node.children) {
      collectLinkedExpandedIds(child, depth + 1, acc);
    }
  }
  return acc;
}

function resolveInitialExpandedIds(
  data: MindMapNode,
  defaultExpandMode: MindMapExpandMode,
  defaultExpandDepth?: number,
): Set<string> {
  if (typeof defaultExpandDepth === 'number') {
    return collectExpandedIds(data, defaultExpandDepth);
  }
  switch (defaultExpandMode) {
    case 'linked':
      return collectLinkedExpandedIds(data);
    case 'modules':
      return collectExpandedIds(data, 2);
    case 'chapters':
      return collectExpandedIds(data, 1);
    case 'all':
    default:
      return collectExpandedIds(data, 10);
  }
}

function countTreeStats(node: MindMapNode): {
  chapters: number;
  modules: number;
  leaves: number;
  linked: number;
  featured: number;
} {
  const chapters = node.children?.length ?? 0;
  let modules = 0;
  let leaves = 0;
  let linked = 0;
  let featured = 0;

  function walk(current: MindMapNode, depth: number) {
    const children = current.children;
    if (!children || children.length === 0) {
      if (depth > 0) {
        leaves += 1;
        if (current.href && current.href.trim().length > 0) {
          linked += 1;
        }
        if (current.featured) {
          featured += 1;
        }
      }
      return;
    }
    if (depth === 2) {
      modules += 1;
    }
    for (const child of children) {
      walk(child, depth + 1);
    }
  }

  walk(node, 0);
  return {chapters, modules, leaves, linked, featured};
}

function countSubtreeLeaves(node: MindMapNode): number {
  if (!node.children || node.children.length === 0) {
    return 1;
  }
  let total = 0;
  for (const child of node.children) {
    total += countSubtreeLeaves(child);
  }
  return total;
}

function countSubtreeLinked(node: MindMapNode): number {
  if (!node.children || node.children.length === 0) {
    return node.href && node.href.trim().length > 0 ? 1 : 0;
  }
  let total = 0;
  for (const child of node.children) {
    total += countSubtreeLinked(child);
  }
  return total;
}

function countSubtreeFeatured(node: MindMapNode): number {
  if (!node.children || node.children.length === 0) {
    return node.featured ? 1 : 0;
  }
  let total = 0;
  for (const child of node.children) {
    total += countSubtreeFeatured(child);
  }
  return total;
}

function countSubtreeFeaturedLinked(node: MindMapNode): number {
  if (!node.children || node.children.length === 0) {
    return node.featured && node.href && node.href.trim().length > 0 ? 1 : 0;
  }
  let total = 0;
  for (const child of node.children) {
    total += countSubtreeFeaturedLinked(child);
  }
  return total;
}

/** 递归裁剪思维导图，仅保留包含「核心重点」叶子节点的分支与文章 */
function filterFeaturedTree(
  node: MindMapNode,
  depth = 0,
): MindMapNode | null {
  if (!node.children || node.children.length === 0) {
    return node.featured ? node : null;
  }
  const filteredChildren = node.children
    .map((child) => filterFeaturedTree(child, depth + 1))
    .filter((child): child is MindMapNode => child !== null);
  if (filteredChildren.length === 0) {
    return depth === 0 ? {...node, children: []} : null;
  }
  return {...node, children: filteredChildren};
}

/** 提取篇章短标题用于筛选胶囊（如「一、引言：...」→「一、引言」） */
function getChapterShortTitle(title: string): string {
  const sepIdx = title.search(/[：:]/);
  if (sepIdx > 0) {
    return title.slice(0, sepIdx).trim();
  }
  return title;
}

/** 拆分文章编号前缀（如「01 | 标题」→ {index: '01', text: '标题'}） */
function splitLeafTitle(title: string): {index?: string; text: string} {
  const match = title.match(/^(\d+)\s*[|｜]\s*(.+)$/);
  if (match) {
    return {index: match[1], text: match[2]};
  }
  return {text: title};
}

type HoverPreviewState = {
  node: MindMapNode;
  linked: boolean;
  anchorRect: DOMRect;
};

type BranchProps = {
  node: MindMapNode;
  depth: number;
  paletteClass?: string;
  chapterPaletteMap: ReadonlyMap<string, string>;
  expandedIds: ReadonlySet<string>;
  showSummary: boolean;
  pinnedSummaryIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onToggleLeafSummary: (id: string) => void;
  onLeafHoverStart: (
    node: MindMapNode,
    linked: boolean,
    el: HTMLElement,
    immediate?: boolean,
  ) => void;
  onLeafHoverEnd: () => void;
};

function MindMapBranch({
  node,
  depth,
  paletteClass,
  chapterPaletteMap,
  expandedIds,
  showSummary,
  pinnedSummaryIds,
  onToggle,
  onToggleLeafSummary,
  onLeafHoverStart,
  onLeafHoverEnd,
}: BranchProps): JSX.Element {
  const hasChildren = Boolean(node.children && node.children.length > 0);
  const isExpanded = hasChildren && expandedIds.has(node.id);
  const rawHref = hasChildren ? undefined : node.href?.trim();
  const targetHref = useSidebarAwareHref(rawHref);

  const handleToggle = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      onToggle(node.id);
    },
    [node.id, onToggle],
  );

  // 叶子节点（具体文章）
  if (!hasChildren) {
    const href = targetHref;
    const isFeatured = Boolean(node.featured);
    const hasSummary = Boolean(node.summary && node.summary.trim().length > 0);
    const isSummaryInline =
      hasSummary && (showSummary || pinnedSummaryIds.has(node.id));
    const shouldHoverPreview = hasSummary && !isSummaryInline;

    if (href) {
      return (
        <div
          className={clsx(styles.nodeGroup, paletteClass)}
          onMouseEnter={
            shouldHoverPreview
              ? (e) => onLeafHoverStart(node, true, e.currentTarget)
              : undefined
          }
          onMouseLeave={shouldHoverPreview ? onLeafHoverEnd : undefined}>
          <Link
            to={href}
            target="_blank"
            rel="noopener noreferrer"
            className={clsx(
              styles.leafCard,
              styles.leafLinked,
              isFeatured && styles.leafFeatured,
              !isSummaryInline && styles.leafCompact,
            )}
            onFocus={
              shouldHoverPreview
                ? (e) => onLeafHoverStart(node, true, e.currentTarget, true)
                : undefined
            }
            onBlur={shouldHoverPreview ? onLeafHoverEnd : undefined}>
            <div className={styles.leafHeader}>
              <span className={styles.leafTitle}>
                <span className={styles.leafTitleText}>{node.title}</span>
                {isFeatured && (
                  <span
                    className={styles.featuredBadge}
                    title="核心重点 · 关键架构原理、顶层设计或一线工程实践，建议优先精读"
                    aria-label="核心重点">
                    <Star
                      className={styles.featuredStarIcon}
                      aria-hidden="true"
                    />
                  </span>
                )}
              </span>
              <ArrowUpRight className={styles.linkIcon} aria-hidden="true" />
            </div>
            {isSummaryInline && (
              <div className={styles.leafSummary}>{node.summary}</div>
            )}
          </Link>
        </div>
      );
    }

    const canClickExpand = hasSummary && !showSummary;

    return (
      <div className={clsx(styles.nodeGroup, paletteClass)}>
        <div
          role={canClickExpand ? 'button' : undefined}
          tabIndex={canClickExpand ? 0 : undefined}
          aria-expanded={canClickExpand ? isSummaryInline : undefined}
          aria-disabled={!canClickExpand ? 'true' : undefined}
          title={
            canClickExpand
              ? isSummaryInline
                ? '点击收起简介'
                : '悬停预览或点击展开简介'
              : undefined
          }
          className={clsx(
            styles.leafCard,
            styles.leafUnlinked,
            isFeatured && styles.leafFeaturedUnlinked,
            !isSummaryInline && styles.leafCompact,
            canClickExpand && styles.leafInteractive,
          )}
          onClick={
            canClickExpand
              ? (e) => {
                  e.stopPropagation();
                  onLeafHoverEnd();
                  onToggleLeafSummary(node.id);
                }
              : undefined
          }
          onKeyDown={
            canClickExpand
              ? (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onLeafHoverEnd();
                    onToggleLeafSummary(node.id);
                  }
                }
              : undefined
          }
          onMouseEnter={
            shouldHoverPreview
              ? (e) => onLeafHoverStart(node, false, e.currentTarget)
              : undefined
          }
          onMouseLeave={shouldHoverPreview ? onLeafHoverEnd : undefined}
          onFocus={
            shouldHoverPreview
              ? (e) => onLeafHoverStart(node, false, e.currentTarget, true)
              : undefined
          }
          onBlur={shouldHoverPreview ? onLeafHoverEnd : undefined}>
          <div className={styles.leafHeader}>
            <span className={styles.leafTitle}>
              <span className={styles.leafTitleText}>{node.title}</span>
              {isFeatured && (
                <span
                  className={clsx(
                    styles.featuredBadge,
                    styles.featuredBadgeUnlinked,
                  )}
                  title="核心重点（规划中）· 关键架构原理、顶层设计或一线工程实践，建议优先精读"
                  aria-label="核心重点">
                  <Star
                    className={styles.featuredStarIcon}
                    aria-hidden="true"
                  />
                </span>
              )}
            </span>
            <span className={styles.leafMeta}>
              <span className={styles.unlinkedTag}>待补充</span>
              {canClickExpand &&
                (isSummaryInline ? (
                  <ChevronUp
                    className={styles.expandHintIcon}
                    aria-hidden="true"
                  />
                ) : (
                  <ChevronDown
                    className={styles.expandHintIcon}
                    aria-hidden="true"
                  />
                ))}
            </span>
          </div>
          {isSummaryInline && (
            <div className={styles.leafSummary}>{node.summary}</div>
          )}
        </div>
      </div>
    );
  }

  // 分支节点（0级根主题 / 1级篇章 / 2级模块）
  const leafCount = countSubtreeLeaves(node);
  const linkedCount = countSubtreeLinked(node);
  const cardElement =
    depth === 0 ? (
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        className={styles.rootCard}
        onClick={handleToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle(node.id);
          }
        }}>
        <div className={styles.rootTitle}>{node.title}</div>
        {node.summary && (
          <div className={styles.rootSummary}>{node.summary}</div>
        )}
      </div>
    ) : depth === 1 ? (
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        className={styles.chapterCard}
        onClick={handleToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle(node.id);
          }
        }}>
        <div className={styles.chapterTitle}>
          {node.title}
          {node.draft && <DraftBadge tone="onLight" />}
        </div>
        {node.summary && (
          <div className={styles.chapterSummary}>{node.summary}</div>
        )}
      </div>
    ) : (
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        className={styles.moduleCard}
        onClick={handleToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle(node.id);
          }
        }}>
        <div className={styles.moduleTitle}>{node.title}</div>
        {node.summary && (
          <div className={styles.moduleSummary}>{node.summary}</div>
        )}
      </div>
    );

  return (
    <div className={clsx(styles.nodeGroup, paletteClass)}>
      <div className={styles.cardAnchor}>
        {cardElement}
        <button
          type="button"
          className={clsx(
            styles.toggleBtn,
            !isExpanded && styles.toggleBtnCollapsed,
          )}
          aria-label={isExpanded ? `折叠 ${node.title}` : `展开 ${node.title}`}
          title={
            isExpanded
              ? '点击折叠子分支'
              : linkedCount > 0
                ? `点击展开（共 ${leafCount} 篇，已关联 ${linkedCount} 篇）`
                : `点击展开（共 ${leafCount} 篇文章）`
          }
          onClick={handleToggle}>
          {isExpanded ? '−' : leafCount}
        </button>
      </div>

      {isExpanded && node.children && (
        <div className={styles.childrenBranch}>
          <span className={styles.parentStem} aria-hidden="true" />
          <div
            className={clsx(
              styles.childrenList,
              depth === 0 && styles.chapterList,
            )}>
            {node.children.map((child, idx) => {
              const childPalette =
                depth === 0
                  ? chapterPaletteMap.get(child.id) ??
                    PALETTE_CLASSES[idx % PALETTE_CLASSES.length]
                  : paletteClass;
              return (
                <div
                  key={child.id}
                  className={clsx(styles.childRow, childPalette)}>
                  <MindMapBranch
                    node={child}
                    depth={depth + 1}
                    paletteClass={childPalette}
                    chapterPaletteMap={chapterPaletteMap}
                    expandedIds={expandedIds}
                    showSummary={showSummary}
                    pinnedSummaryIds={pinnedSummaryIds}
                    onToggle={onToggle}
                    onToggleLeafSummary={onToggleLeafSummary}
                    onLeafHoverStart={onLeafHoverStart}
                    onLeafHoverEnd={onLeafHoverEnd}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function MobileOutlineLeaf({
  node,
  showSummary,
  pinnedSummaryIds,
  onToggleLeafSummary,
}: {
  node: MindMapNode;
  showSummary: boolean;
  pinnedSummaryIds: ReadonlySet<string>;
  onToggleLeafSummary: (id: string) => void;
}): JSX.Element {
  const rawHref = node.href?.trim();
  const targetHref = useSidebarAwareHref(rawHref);
  const isFeatured = Boolean(node.featured);
  const hasSummary = Boolean(node.summary && node.summary.trim().length > 0);
  const isSummaryInline =
    hasSummary && (showSummary || pinnedSummaryIds.has(node.id));
  const {index, text} = splitLeafTitle(node.title);

  if (targetHref) {
    return (
      <Link
        to={targetHref}
        target="_blank"
        rel="noopener noreferrer"
        className={clsx(
          styles.mobileLeafCard,
          styles.mobileLeafLinked,
          isFeatured && styles.mobileLeafFeatured,
        )}>
        <div className={styles.mobileLeafRow}>
          {index && <span className={styles.mobileLeafIndex}>{index}</span>}
          <span className={styles.mobileLeafTitle}>
            <span className={styles.mobileLeafTitleText}>{text}</span>
            {isFeatured && (
              <span
                className={styles.featuredBadge}
                title="核心重点"
                aria-label="核心重点">
                <Star
                  className={styles.featuredStarIcon}
                  aria-hidden="true"
                />
              </span>
            )}
          </span>
          <ArrowUpRight
            className={styles.mobileLeafArrow}
            aria-hidden="true"
          />
        </div>
        {isSummaryInline && (
          <div className={styles.mobileLeafSummary}>{node.summary}</div>
        )}
      </Link>
    );
  }

  const canClickExpand = hasSummary && !showSummary;

  return (
    <div
      role={canClickExpand ? 'button' : undefined}
      tabIndex={canClickExpand ? 0 : undefined}
      aria-expanded={canClickExpand ? isSummaryInline : undefined}
      className={clsx(
        styles.mobileLeafCard,
        styles.mobileLeafUnlinked,
        isFeatured && styles.mobileLeafFeaturedUnlinked,
        canClickExpand && styles.leafInteractive,
      )}
      onClick={
        canClickExpand ? () => onToggleLeafSummary(node.id) : undefined
      }
      onKeyDown={
        canClickExpand
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onToggleLeafSummary(node.id);
              }
            }
          : undefined
      }>
      <div className={styles.mobileLeafRow}>
        {index && (
          <span
            className={clsx(
              styles.mobileLeafIndex,
              styles.mobileLeafIndexUnlinked,
            )}>
            {index}
          </span>
        )}
        <span className={styles.mobileLeafTitle}>
          <span className={styles.mobileLeafTitleText}>{text}</span>
          {isFeatured && (
            <span
              className={clsx(
                styles.featuredBadge,
                styles.featuredBadgeUnlinked,
              )}
              title="核心重点（规划中）"
              aria-label="核心重点">
              <Star className={styles.featuredStarIcon} aria-hidden="true" />
            </span>
          )}
        </span>
        <span className={styles.leafMeta}>
          <span className={styles.unlinkedTag}>待补充</span>
          {canClickExpand &&
            (isSummaryInline ? (
              <ChevronUp
                className={styles.expandHintIcon}
                aria-hidden="true"
              />
            ) : (
              <ChevronDown
                className={styles.expandHintIcon}
                aria-hidden="true"
              />
            ))}
        </span>
      </div>
      {isSummaryInline && (
        <div className={styles.mobileLeafSummary}>{node.summary}</div>
      )}
    </div>
  );
}

function MobileOutlineModule({
  node,
  expandedIds,
  showSummary,
  pinnedSummaryIds,
  onToggle,
  onToggleLeafSummary,
}: {
  node: MindMapNode;
  expandedIds: ReadonlySet<string>;
  showSummary: boolean;
  pinnedSummaryIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onToggleLeafSummary: (id: string) => void;
}): JSX.Element {
  const isExpanded = expandedIds.has(node.id);
  const leafCount = countSubtreeLeaves(node);
  const linkedCount = countSubtreeLinked(node);

  return (
    <div className={styles.mobileModule}>
      <button
        type="button"
        aria-expanded={isExpanded}
        className={styles.mobileModuleHeader}
        onClick={() => onToggle(node.id)}>
        <ChevronDown
          className={clsx(
            styles.mobileChevron,
            !isExpanded && styles.mobileChevronCollapsed,
          )}
          aria-hidden="true"
        />
        <span className={styles.mobileModuleTitle}>{node.title}</span>
        <span className={styles.mobileModuleCount}>
          {linkedCount === leafCount
            ? `${leafCount} 篇`
            : `${linkedCount}/${leafCount}`}
        </span>
      </button>
      {node.summary && (
        <div className={styles.mobileModuleSummary}>{node.summary}</div>
      )}
      {isExpanded && node.children && node.children.length > 0 && (
        <div className={styles.mobileLeafList}>
          {node.children.map((leaf) => (
            <MobileOutlineLeaf
              key={leaf.id}
              node={leaf}
              showSummary={showSummary}
              pinnedSummaryIds={pinnedSummaryIds}
              onToggleLeafSummary={onToggleLeafSummary}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function MobileOutlineView({
  chapters,
  chapterPaletteMap,
  expandedIds,
  showSummary,
  pinnedSummaryIds,
  onToggle,
  onToggleLeafSummary,
}: {
  chapters: MindMapNode[];
  chapterPaletteMap: ReadonlyMap<string, string>;
  expandedIds: ReadonlySet<string>;
  showSummary: boolean;
  pinnedSummaryIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onToggleLeafSummary: (id: string) => void;
}): JSX.Element {
  return (
    <div className={styles.mobileOutline}>
      {chapters.map((chapter, idx) => {
        const paletteClass =
          chapterPaletteMap.get(chapter.id) ??
          PALETTE_CLASSES[idx % PALETTE_CLASSES.length];
        const isExpanded = expandedIds.has(chapter.id);
        const leafCount = countSubtreeLeaves(chapter);
        const linkedCount = countSubtreeLinked(chapter);

        return (
          <section
            key={chapter.id}
            className={clsx(styles.mobileChapterCard, paletteClass)}>
            <button
              type="button"
              aria-expanded={isExpanded}
              className={styles.mobileChapterHeader}
              onClick={() => onToggle(chapter.id)}>
              <div className={styles.mobileChapterTop}>
                <span className={styles.mobileChapterTitle}>
                  {chapter.title}
                  {chapter.draft && <DraftBadge tone="onLight" />}
                </span>
                <span className={styles.mobileChapterMeta}>
                  <span className={styles.mobileChapterCount}>
                    {linkedCount}/{leafCount}
                  </span>
                  <ChevronDown
                    className={clsx(
                      styles.mobileChevron,
                      styles.mobileChapterChevron,
                      !isExpanded && styles.mobileChevronCollapsed,
                    )}
                    aria-hidden="true"
                  />
                </span>
              </div>
              {chapter.summary && (
                <div className={styles.mobileChapterSummary}>
                  {chapter.summary}
                </div>
              )}
            </button>

            {isExpanded && chapter.children && chapter.children.length > 0 && (
              <div className={styles.mobileModuleList}>
                {chapter.children.map((child) =>
                  child.children && child.children.length > 0 ? (
                    <MobileOutlineModule
                      key={child.id}
                      node={child}
                      expandedIds={expandedIds}
                      showSummary={showSummary}
                      pinnedSummaryIds={pinnedSummaryIds}
                      onToggle={onToggle}
                      onToggleLeafSummary={onToggleLeafSummary}
                    />
                  ) : (
                    <MobileOutlineLeaf
                      key={child.id}
                      node={child}
                      showSummary={showSummary}
                      pinnedSummaryIds={pinnedSummaryIds}
                      onToggleLeafSummary={onToggleLeafSummary}
                    />
                  ),
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function SummaryHoverPopover({
  preview,
  portalTarget,
}: {
  preview: HoverPreviewState | null;
  portalTarget: HTMLElement | null;
}): JSX.Element | null {
  if (!preview || !portalTarget || !preview.node.summary) {
    return null;
  }

  const {anchorRect, node, linked} = preview;
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const maxWidth = Math.min(440, viewportW - 24);
  const spaceBelow = viewportH - anchorRect.bottom;
  const placeAbove = spaceBelow < 160 && anchorRect.top > spaceBelow;

  const left = Math.min(
    Math.max(12, anchorRect.left),
    Math.max(12, viewportW - maxWidth - 12),
  );

  const posStyle: React.CSSProperties = placeAbove
    ? {
        left,
        bottom: viewportH - anchorRect.top + 8,
        maxWidth,
      }
    : {
        left,
        top: anchorRect.bottom + 8,
        maxWidth,
      };

  return createPortal(
    <div
      role="tooltip"
      className={clsx(
        styles.hoverPopover,
        placeAbove && styles.hoverPopoverAbove,
      )}
      style={posStyle}>
      <div className={styles.hoverPopoverHeader}>
        <span
          className={clsx(
            styles.hoverPopoverBadge,
            linked
              ? styles.hoverPopoverBadgeLinked
              : styles.hoverPopoverBadgeUnlinked,
          )}>
          {linked ? '已发布 · 新标签页打开' : '规划中 · 待补充'}
        </span>
        {node.featured && (
          <span className={styles.hoverPopoverBadgeFeatured}>
            <Star
              className={styles.hoverPopoverStarIcon}
              aria-hidden="true"
            />
            核心重点
          </span>
        )}
      </div>
      <div className={styles.hoverPopoverTitle}>{node.title}</div>
      <div className={styles.hoverPopoverBody}>{node.summary}</div>
    </div>,
    portalTarget,
  );
}

const INLINE_DRAG_THRESHOLD_PX = 5;

type InlineGraphDrag = {
  pointerId: number;
  originX: number;
  originY: number;
  lastX: number;
  lastY: number;
  moved: boolean;
  scrollParent: HTMLElement | Window;
};

function findVerticalScrollParent(start: HTMLElement): HTMLElement | Window {
  let parent = start.parentElement;
  while (parent) {
    const {overflowY} = window.getComputedStyle(parent);
    const canScrollY = overflowY === 'auto' || overflowY === 'scroll';
    if (canScrollY && parent.scrollHeight > parent.clientHeight + 1) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return window;
}

function scrollVertically(target: HTMLElement | Window, delta: number) {
  if (delta === 0) {
    return;
  }
  if (target instanceof HTMLElement) {
    target.scrollTop += delta;
    return;
  }
  target.scrollBy(0, delta);
}

/**
 * 内联图谱仍随页面纵向铺开，滚动条可以看完整列表。
 * 鼠标左键拖动时，图谱跟着指针走：左右在点阵背景内滑动，上下滚动页面。
 * 短按仍展开节点或打开文章；展开按钮不参与拖动。
 */
function useInlineGraphDrag(
  viewportRef: React.RefObject<HTMLDivElement | null>,
  onDragStart: () => void,
): {
  dragging: boolean;
  draggingRef: React.RefObject<boolean>;
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  onClickCapture: (event: React.MouseEvent<HTMLDivElement>) => void;
} {
  const dragRef = useRef<InlineGraphDrag | null>(null);
  const draggingRef = useRef(false);
  const suppressClickRef = useRef(false);
  const detachRef = useRef<(() => void) | null>(null);
  const onDragStartRef = useRef(onDragStart);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    onDragStartRef.current = onDragStart;
  }, [onDragStart]);

  useEffect(() => {
    return () => detachRef.current?.();
  }, []);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.pointerType !== 'mouse' || event.button !== 0) {
        return;
      }
      if (dragRef.current) {
        return;
      }
      if (
        event.target instanceof Element &&
        event.target.closest('button')
      ) {
        return;
      }
      const viewport = viewportRef.current;
      if (!viewport) {
        return;
      }
      event.preventDefault();

      const drag: InlineGraphDrag = {
        pointerId: event.pointerId,
        originX: event.clientX,
        originY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        moved: false,
        scrollParent: findVerticalScrollParent(viewport),
      };
      dragRef.current = drag;

      const previousCursor = document.body.style.cursor;
      const previousUserSelect = document.body.style.userSelect;
      const restoreBody = () => {
        document.body.style.cursor = previousCursor;
        document.body.style.userSelect = previousUserSelect;
      };

      const finish = (pointerId: number) => {
        if (dragRef.current?.pointerId !== pointerId) {
          return;
        }
        if (drag.moved) {
          suppressClickRef.current = true;
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 50);
        }
        dragRef.current = null;
        draggingRef.current = false;
        setDragging(false);
        detachRef.current?.();
      };

      const onMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== drag.pointerId) {
          return;
        }
        if (!drag.moved) {
          const distance = Math.hypot(
            moveEvent.clientX - drag.originX,
            moveEvent.clientY - drag.originY,
          );
          if (distance < INLINE_DRAG_THRESHOLD_PX) {
            return;
          }
          drag.moved = true;
          drag.lastX = moveEvent.clientX;
          drag.lastY = moveEvent.clientY;
          draggingRef.current = true;
          setDragging(true);
          document.body.style.cursor = 'grabbing';
          document.body.style.userSelect = 'none';
          onDragStartRef.current();
          return;
        }
        const dx = moveEvent.clientX - drag.lastX;
        const dy = moveEvent.clientY - drag.lastY;
        drag.lastX = moveEvent.clientX;
        drag.lastY = moveEvent.clientY;
        viewport.scrollLeft -= dx;
        scrollVertically(drag.scrollParent, -dy);
        moveEvent.preventDefault();
      };

      const onUp = (upEvent: PointerEvent) => {
        finish(upEvent.pointerId);
      };

      const detach = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        detachRef.current = null;
        restoreBody();
      };
      detachRef.current = detach;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [viewportRef],
  );

  const onClickCapture = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!suppressClickRef.current) {
        return;
      }
      suppressClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
    [],
  );

  return {dragging, draggingRef, onPointerDown, onClickCapture};
}

function FullscreenViewer({
  title,
  showSummary,
  hasFeatured,
  featuredOnly,
  featuredCount,
  children,
  onExpandAll,
  onExpandModules,
  onToggleSummary,
  onToggleFeaturedOnly,
  onDialogReady,
  onClose,
}: {
  title: string;
  showSummary: boolean;
  hasFeatured: boolean;
  featuredOnly: boolean;
  featuredCount: number;
  children: React.ReactNode;
  onExpandAll: () => void;
  onExpandModules: () => void;
  onToggleSummary: () => void;
  onToggleFeaturedOnly: () => void;
  onDialogReady: (el: HTMLDialogElement | null) => void;
  onClose: () => void;
}): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current!;
    const prevOverflow = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = 'hidden';
    closeBtnRef.current?.focus();
    onDialogReady(dialog);

    return () => {
      onDialogReady(null);
      document.body.style.overflow = prevOverflow;
      if (dialog.open) {
        dialog.close();
      }
    };
  }, [onDialogReady]);

  const initialScale =
    typeof window !== 'undefined' && window.innerWidth <= 768 ? 0.45 : 0.85;

  return createPortal(
    <dialog
      ref={dialogRef}
      className={styles.viewer}
      aria-label={`${title} 全屏思维导图`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}>
      <TransformWrapper
        initialScale={initialScale}
        minScale={0.25}
        maxScale={3}
        limitToBounds={false}
        wheel={{step: 0.1}}
        panning={{excluded: ['button', 'a']}}
        doubleClick={{disabled: true}}>
        {({zoomIn, zoomOut, resetTransform}) => (
          <div className={styles.viewerLayout}>
            <div className={styles.viewerToolbar}>
              <div className={styles.viewerTitleRow}>
                <span className={styles.viewerTitle}>{title}</span>
                <div className={styles.viewerZoomGroup}>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    aria-label="放大"
                    title="放大"
                    onClick={() => zoomIn()}>
                    <ZoomIn aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    aria-label="缩小"
                    title="缩小"
                    onClick={() => zoomOut()}>
                    <ZoomOut aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    aria-label="复位视图"
                    title="复位视图"
                    onClick={() => resetTransform()}>
                    <RotateCcw aria-hidden="true" />
                  </button>
                  <span className={styles.divider} aria-hidden="true" />
                  <button
                    ref={closeBtnRef}
                    type="button"
                    className={styles.iconBtn}
                    aria-label="关闭全屏"
                    title="关闭（Esc）"
                    onClick={onClose}>
                    <X aria-hidden="true" />
                  </button>
                </div>
              </div>
              <div className={styles.viewerControls}>
                <button
                  type="button"
                  className={styles.actionBtn}
                  onClick={onExpandAll}>
                  <ChevronsUpDown aria-hidden="true" />
                  展开全部
                </button>
                <button
                  type="button"
                  className={styles.actionBtn}
                  onClick={onExpandModules}>
                  <Layers aria-hidden="true" />
                  <span className={styles.labelDesktop}>折叠至模块</span>
                  <span className={styles.labelMobile}>折叠模块</span>
                </button>
                <button
                  type="button"
                  aria-pressed={showSummary}
                  className={clsx(
                    styles.actionBtn,
                    showSummary && styles.actionBtnActive,
                  )}
                  onClick={onToggleSummary}>
                  <AlignLeft aria-hidden="true" />
                  {showSummary ? '隐藏简介' : '显示简介'}
                </button>
                {hasFeatured && (
                  <button
                    type="button"
                    aria-pressed={featuredOnly}
                    className={clsx(
                      styles.actionBtn,
                      featuredOnly && styles.actionBtnFeaturedActive,
                    )}
                    onClick={onToggleFeaturedOnly}
                    title={
                      featuredOnly
                        ? '显示全部文章节点'
                        : `仅展示涵盖关键架构原理、顶层设计或一线工程实践的核心重点文章（共 ${featuredCount} 篇）`
                    }>
                    <Star
                      className={clsx(
                        styles.toolbarStarIcon,
                        featuredOnly && styles.toolbarStarIconActive,
                      )}
                      aria-hidden="true"
                    />
                    <span className={styles.labelDesktop}>仅看重点</span>
                    <span className={styles.labelMobile}>重点</span>
                    <span className={styles.actionBtnCount}>
                      {featuredCount}
                    </span>
                  </button>
                )}
                <span
                  className={clsx(styles.divider, styles.viewerDesktopDivider)}
                  aria-hidden="true"
                />
              </div>
            </div>
            <div className={styles.viewerCanvas}>
              <TransformComponent
                wrapperClass={styles.transformWrapper}
                contentClass={styles.transformContent}>
                {children}
              </TransformComponent>
            </div>
          </div>
        )}
      </TransformWrapper>
    </dialog>,
    document.body,
  );
}

export default function MindMap({
  data,
  defaultExpandMode = 'all',
  defaultExpandDepth,
  defaultShowSummary = false,
}: MindMapProps): JSX.Element {
  const [overviewExpandedIds, setOverviewExpandedIds] = useState<Set<string>>(
    () =>
      resolveInitialExpandedIds(data, defaultExpandMode, defaultExpandDepth),
  );
  const [focusedChapterId, setFocusedChapterId] = useState<string | null>(null);
  const [focusExpandedIds, setFocusExpandedIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [activePreset, setActivePreset] = useState<MindMapExpandMode | null>(
    () =>
      typeof defaultExpandDepth === 'number'
        ? defaultExpandDepth >= 3
          ? 'all'
          : defaultExpandDepth === 2
            ? 'modules'
            : 'chapters'
        : defaultExpandMode,
  );
  const [featuredOnly, setFeaturedOnly] = useState(false);
  const [featuredExpandedIds, setFeaturedExpandedIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [featuredFocusExpandedIds, setFeaturedFocusExpandedIds] = useState<
    Set<string>
  >(() => new Set());
  const [featuredPreset, setFeaturedPreset] =
    useState<MindMapExpandMode | null>('all');
  const [showSummary, setShowSummary] = useState<boolean>(defaultShowSummary);
  const [pinnedSummaryIds, setPinnedSummaryIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [fullscreen, setFullscreen] = useState(false);
  const [dialogEl, setDialogEl] = useState<HTMLDialogElement | null>(null);
  const [hoverPreview, setHoverPreview] = useState<HoverPreviewState | null>(
    null,
  );
  const hoverTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setOverviewExpandedIds(
      resolveInitialExpandedIds(data, defaultExpandMode, defaultExpandDepth),
    );
    setFocusedChapterId(null);
    setFocusExpandedIds(new Set());
    setFeaturedOnly(false);
    setFeaturedExpandedIds(new Set());
    setFeaturedFocusExpandedIds(new Set());
    setFeaturedPreset('all');
    setPinnedSummaryIds(new Set());
  }, [data, defaultExpandMode, defaultExpandDepth]);

  useEffect(() => {
    setShowSummary(defaultShowSummary);
  }, [defaultShowSummary]);

  const clearHoverPreview = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverPreview(null);
  }, []);

  const inlineViewportRef = useRef<HTMLDivElement>(null);
  const {
    dragging: inlineDragging,
    draggingRef: inlineDraggingRef,
    onPointerDown: onInlinePointerDown,
    onClickCapture: onInlineClickCapture,
  } = useInlineGraphDrag(inlineViewportRef, clearHoverPreview);

  useEffect(() => {
    const handleScrollOrResize = () => clearHoverPreview();
    window.addEventListener('scroll', handleScrollOrResize, {passive: true});
    window.addEventListener('resize', handleScrollOrResize, {passive: true});
    return () => {
      window.removeEventListener('scroll', handleScrollOrResize);
      window.removeEventListener('resize', handleScrollOrResize);
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, [clearHoverPreview]);

  const handleLeafHoverStart = useCallback(
    (
      node: MindMapNode,
      linked: boolean,
      el: HTMLElement,
      immediate = false,
    ) => {
      if (inlineDraggingRef.current) {
        return;
      }
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      const show = () => {
        setHoverPreview({
          node,
          linked,
          anchorRect: el.getBoundingClientRect(),
        });
      };
      if (immediate) {
        show();
      } else {
        hoverTimerRef.current = window.setTimeout(show, 110);
      }
    },
    [inlineDraggingRef],
  );

  const chapterPaletteMap = useMemo(() => {
    const map = new Map<string, string>();
    (data.children ?? []).forEach((chapter, idx) => {
      map.set(chapter.id, PALETTE_CLASSES[idx % PALETTE_CLASSES.length]);
    });
    return map;
  }, [data]);

  const stats = useMemo(() => countTreeStats(data), [data]);
  const hasFeatured = stats.featured > 0;

  const featuredData = useMemo(
    () => filterFeaturedTree(data) ?? {...data, children: []},
    [data],
  );

  const activeData = featuredOnly ? featuredData : data;
  const activeStats = useMemo(
    () => (featuredOnly ? countTreeStats(featuredData) : stats),
    [featuredOnly, featuredData, stats],
  );

  const chaptersMeta = useMemo(() => {
    const chapters = data.children ?? [];
    const featuredChapterMap = new Map(
      (featuredData.children ?? []).map((chapter) => [chapter.id, chapter]),
    );
    return chapters.map((chapter, idx) => ({
      node: chapter,
      featuredNode: featuredChapterMap.get(chapter.id) ?? null,
      shortTitle: getChapterShortTitle(chapter.title),
      paletteClass: PALETTE_CLASSES[idx % PALETTE_CLASSES.length],
      leaves: countSubtreeLeaves(chapter),
      linked: countSubtreeLinked(chapter),
      featured: countSubtreeFeatured(chapter),
      featuredLinked: countSubtreeFeaturedLinked(chapter),
    }));
  }, [data, featuredData]);

  const focusedChapterMeta = useMemo(() => {
    if (!focusedChapterId) {
      return null;
    }
    return chaptersMeta.find((c) => c.node.id === focusedChapterId) ?? null;
  }, [chaptersMeta, focusedChapterId]);

  const focusedBranchNode = focusedChapterMeta
    ? featuredOnly
      ? focusedChapterMeta.featuredNode
      : focusedChapterMeta.node
    : null;

  const activeExpandedIds = featuredOnly
    ? focusedBranchNode
      ? featuredFocusExpandedIds
      : featuredExpandedIds
    : focusedBranchNode
      ? focusExpandedIds
      : overviewExpandedIds;

  const currentPreset = featuredOnly ? featuredPreset : activePreset;

  const toggleNode = useCallback(
    (id: string) => {
      clearHoverPreview();
      const applyToggle = (prev: Set<string>) => {
        const next = new Set(prev);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      };
      if (featuredOnly) {
        if (focusedBranchNode) {
          setFeaturedFocusExpandedIds(applyToggle);
        } else {
          setFeaturedPreset(null);
          setFeaturedExpandedIds(applyToggle);
        }
        return;
      }
      if (focusedBranchNode) {
        setFocusExpandedIds(applyToggle);
      } else {
        setActivePreset(null);
        setOverviewExpandedIds(applyToggle);
      }
    },
    [featuredOnly, focusedBranchNode, clearHoverPreview],
  );

  const toggleLeafSummary = useCallback((id: string) => {
    setPinnedSummaryIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleToggleSummary = useCallback(() => {
    clearHoverPreview();
    setShowSummary((prev) => !prev);
    setPinnedSummaryIds(new Set());
  }, [clearHoverPreview]);

  const handleToggleFeaturedOnly = useCallback(() => {
    clearHoverPreview();
    setFeaturedOnly((prev) => {
      const next = !prev;
      if (next) {
        setFeaturedExpandedIds(collectExpandedIds(featuredData, 10));
        setFeaturedPreset('all');
        if (focusedChapterId) {
          const target = chaptersMeta.find(
            (c) => c.node.id === focusedChapterId,
          );
          if (target?.featuredNode) {
            setFeaturedFocusExpandedIds(
              collectExpandedIds(target.featuredNode, 10),
            );
          } else {
            setFocusedChapterId(null);
          }
        }
      }
      return next;
    });
  }, [featuredData, focusedChapterId, chaptersMeta, clearHoverPreview]);

  const handleSelectChapter = useCallback(
    (chapterId: string | null) => {
      clearHoverPreview();
      if (!chapterId) {
        setFocusedChapterId(null);
        return;
      }
      const target = chaptersMeta.find((c) => c.node.id === chapterId);
      if (!target) {
        return;
      }
      if (featuredOnly) {
        if (!target.featuredNode) {
          return;
        }
        setFocusedChapterId(chapterId);
        setFeaturedFocusExpandedIds(
          collectExpandedIds(target.featuredNode, 10),
        );
        return;
      }
      setFocusedChapterId(chapterId);
      // 聚焦某个篇章时默认完全展开该篇章下的所有模块与文章
      setFocusExpandedIds(collectExpandedIds(target.node, 10));
    },
    [chaptersMeta, featuredOnly, clearHoverPreview],
  );

  const handleExpandAll = useCallback(() => {
    clearHoverPreview();
    if (featuredOnly) {
      if (focusedBranchNode) {
        setFeaturedFocusExpandedIds(collectExpandedIds(focusedBranchNode, 10));
      } else {
        setFeaturedExpandedIds(collectExpandedIds(featuredData, 10));
        setFeaturedPreset('all');
      }
      return;
    }
    if (focusedBranchNode) {
      setFocusExpandedIds(collectExpandedIds(focusedBranchNode, 10));
    } else {
      setOverviewExpandedIds(collectExpandedIds(data, 10));
      setActivePreset('all');
    }
  }, [data, featuredData, featuredOnly, focusedBranchNode, clearHoverPreview]);

  const handleCollapseToModules = useCallback(() => {
    clearHoverPreview();
    if (featuredOnly) {
      if (focusedBranchNode) {
        setFeaturedFocusExpandedIds(collectExpandedIds(focusedBranchNode, 1));
      } else {
        setFeaturedExpandedIds(collectExpandedIds(featuredData, 2));
        setFeaturedPreset('modules');
      }
      return;
    }
    if (focusedBranchNode) {
      setFocusExpandedIds(collectExpandedIds(focusedBranchNode, 1));
    } else {
      setOverviewExpandedIds(collectExpandedIds(data, 2));
      setActivePreset('modules');
    }
  }, [data, featuredData, featuredOnly, focusedBranchNode, clearHoverPreview]);

  const treeElement = (
    <div className={styles.treeCanvas}>
      {focusedBranchNode && focusedChapterMeta ? (
        <MindMapBranch
          node={focusedBranchNode}
          depth={1}
          paletteClass={focusedChapterMeta.paletteClass}
          chapterPaletteMap={chapterPaletteMap}
          expandedIds={activeExpandedIds}
          showSummary={showSummary}
          pinnedSummaryIds={pinnedSummaryIds}
          onToggle={toggleNode}
          onToggleLeafSummary={toggleLeafSummary}
          onLeafHoverStart={handleLeafHoverStart}
          onLeafHoverEnd={clearHoverPreview}
        />
      ) : (
        <MindMapBranch
          node={activeData}
          depth={0}
          chapterPaletteMap={chapterPaletteMap}
          expandedIds={activeExpandedIds}
          showSummary={showSummary}
          pinnedSummaryIds={pinnedSummaryIds}
          onToggle={toggleNode}
          onToggleLeafSummary={toggleLeafSummary}
          onLeafHoverStart={handleLeafHoverStart}
          onLeafHoverEnd={clearHoverPreview}
        />
      )}
    </div>
  );

  const portalTarget =
    fullscreen && dialogEl
      ? dialogEl
      : typeof document !== 'undefined'
        ? document.body
        : null;

  const baseViewerTitle =
    focusedBranchNode && focusedChapterMeta
      ? `${data.title} · ${focusedChapterMeta.shortTitle}`
      : data.title;
  const viewerTitle = featuredOnly
    ? `${baseViewerTitle} · 核心重点`
    : baseViewerTitle;

  return (
    <div className={styles.wrapper}>
      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <button
            type="button"
            className={clsx(
              styles.actionBtn,
              !focusedBranchNode &&
                currentPreset === 'all' &&
                styles.actionBtnActive,
            )}
            onClick={handleExpandAll}>
            <ChevronsUpDown aria-hidden="true" />
            展开全部
          </button>
          <button
            type="button"
            className={clsx(
              styles.actionBtn,
              !focusedBranchNode &&
                currentPreset === 'modules' &&
                styles.actionBtnActive,
            )}
            onClick={handleCollapseToModules}>
            <Layers aria-hidden="true" />
            <span className={styles.labelDesktop}>折叠至模块</span>
            <span className={styles.labelMobile}>折叠模块</span>
          </button>
          <span className={styles.toolbarDivider} aria-hidden="true" />
          <button
            type="button"
            aria-pressed={showSummary}
            className={clsx(
              styles.actionBtn,
              showSummary && styles.actionBtnActive,
            )}
            onClick={handleToggleSummary}
            title={
              showSummary
                ? '收起文章简介，保持紧凑高度'
                : '展开所有文章的详细简介（精简模式下悬停卡片也可预览）'
            }>
            <AlignLeft aria-hidden="true" />
            {showSummary ? '隐藏简介' : '显示简介'}
          </button>
          {hasFeatured && (
            <button
              type="button"
              aria-pressed={featuredOnly}
              className={clsx(
                styles.actionBtn,
                featuredOnly && styles.actionBtnFeaturedActive,
              )}
              onClick={handleToggleFeaturedOnly}
              title={
                featuredOnly
                  ? '取消筛选，显示全部文章节点'
                  : `仅展示涵盖关键架构原理、顶层设计或一线工程实践的核心重点文章（共 ${stats.featured} 篇）`
              }>
              <Star
                className={clsx(
                  styles.toolbarStarIcon,
                  featuredOnly && styles.toolbarStarIconActive,
                )}
                aria-hidden="true"
              />
              <span className={styles.labelDesktop}>仅看重点</span>
              <span className={styles.labelMobile}>重点</span>
              <span className={styles.actionBtnCount}>{stats.featured}</span>
            </button>
          )}
        </div>

        <div className={styles.toolbarRight}>
          <span className={styles.statsText}>
            {featuredOnly ? '重点筛选：' : ''}
            {activeStats.chapters} 篇章 · {activeStats.modules} 模块 ·{' '}
            {activeStats.leaves} 篇
            <span className={styles.statsDetail}>
              （已关联 {activeStats.linked} / 待补充{' '}
              {activeStats.leaves - activeStats.linked}）
            </span>
          </span>
          <div className={styles.legend} aria-label="节点状态图例">
            <span className={styles.legendItem}>
              <span className={styles.dotLinked} aria-hidden="true" />
              已关联
            </span>
            <span className={styles.legendItem}>
              <span className={styles.dotUnlinked} aria-hidden="true" />
              待补充
            </span>
            {hasFeatured && (
              <span
                className={styles.legendItem}
                title="涵盖关键架构原理、顶层设计或一线工程实践的专栏重点文章，建议优先精读">
                <Star className={styles.legendStar} aria-hidden="true" />
                核心重点
              </span>
            )}
          </div>
          <button
            type="button"
            className={clsx(styles.actionBtn, styles.fullscreenBtn)}
            onClick={() => {
              clearHoverPreview();
              setFullscreen(true);
            }}
            title="全屏拖拽与缩放浏览">
            <Maximize2 aria-hidden="true" />
            <span className={styles.fullscreenLabelDesktop}>全屏浏览</span>
            <span className={styles.fullscreenLabelMobile}>全屏导图</span>
          </button>
        </div>
      </div>

      {chaptersMeta.length > 1 && (
        <div
          className={styles.chapterBar}
          role="tablist"
          aria-label="按篇章快速聚焦">
          <button
            type="button"
            role="tab"
            aria-selected={focusedChapterId === null}
            className={clsx(
              styles.chapterTab,
              styles.chapterTabAll,
              focusedChapterId === null && styles.chapterTabActive,
            )}
            onClick={() => handleSelectChapter(null)}>
            <span>{featuredOnly ? '全部重点' : '全部全景'}</span>
            <span className={styles.chapterTabCount}>
              {activeStats.linked}/{activeStats.leaves}
            </span>
          </button>
          {chaptersMeta.map((chapter) => {
            const isSelected = focusedChapterId === chapter.node.id;
            const isDisabled = featuredOnly && chapter.featured === 0;
            const tabLinked = featuredOnly
              ? chapter.featuredLinked
              : chapter.linked;
            const tabTotal = featuredOnly ? chapter.featured : chapter.leaves;
            return (
              <button
                key={chapter.node.id}
                type="button"
                role="tab"
                disabled={isDisabled}
                aria-selected={isSelected}
                title={
                  isDisabled
                    ? `${chapter.node.title}（本篇章暂无核心重点文章）`
                    : chapter.node.title
                }
                className={clsx(
                  styles.chapterTab,
                  chapter.paletteClass,
                  isSelected && styles.chapterTabActive,
                  isDisabled && styles.chapterTabDisabled,
                )}
                onClick={() => handleSelectChapter(chapter.node.id)}>
                <span className={styles.chapterTabDot} aria-hidden="true" />
                <span className={styles.chapterTabLabel}>
                  {chapter.shortTitle}
                </span>
                {chapter.node.draft && <DraftBadge tone="onLight" />}
                <span
                  className={clsx(
                    styles.chapterTabCount,
                    tabLinked > 0 && styles.chapterTabCountLinked,
                  )}>
                  {tabLinked}/{tabTotal}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div
        ref={inlineViewportRef}
        className={clsx(
          styles.inlineViewport,
          inlineDragging && styles.inlineViewportDragging,
        )}
        onPointerDown={onInlinePointerDown}
        onClickCapture={onInlineClickCapture}>
        {treeElement}
      </div>

      <MobileOutlineView
        chapters={
          focusedBranchNode ? [focusedBranchNode] : (activeData.children ?? [])
        }
        chapterPaletteMap={chapterPaletteMap}
        expandedIds={activeExpandedIds}
        showSummary={showSummary}
        pinnedSummaryIds={pinnedSummaryIds}
        onToggle={toggleNode}
        onToggleLeafSummary={toggleLeafSummary}
      />

      {fullscreen && (
        <FullscreenViewer
          title={viewerTitle}
          showSummary={showSummary}
          hasFeatured={hasFeatured}
          featuredOnly={featuredOnly}
          featuredCount={stats.featured}
          onExpandAll={handleExpandAll}
          onExpandModules={handleCollapseToModules}
          onToggleSummary={handleToggleSummary}
          onToggleFeaturedOnly={handleToggleFeaturedOnly}
          onDialogReady={setDialogEl}
          onClose={() => {
            clearHoverPreview();
            setFullscreen(false);
          }}>
          {treeElement}
        </FullscreenViewer>
      )}

      <SummaryHoverPopover preview={hoverPreview} portalTarget={portalTarget} />
    </div>
  );
}
