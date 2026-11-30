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
  ChevronsDownUp,
  ChevronsUpDown,
  Layers,
  Maximize2,
  RotateCcw,
  Sparkles,
  Star,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {TransformComponent, TransformWrapper} from 'react-zoom-pan-pinch';
import {useSidebarAwareHref} from '@site/src/sidebarContext';

import styles from './styles.module.css';

export type MindMapNode = {
  id: string;
  title: string;
  /** 分支节点的模块定位/依赖说明，或文章叶子节点的主要目的与内容简述 */
  summary?: string;
  /** 文章链接；配置后高亮可点击跳转，留空或省略则显示为灰色待补充状态 */
  href?: string;
  /** 是否为实践重点文章（含实际安装部署、生产调优配置、排障 SOP 或核心编码落地） */
  practice?: boolean;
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
  practice: number;
} {
  const chapters = node.children?.length ?? 0;
  let modules = 0;
  let leaves = 0;
  let linked = 0;
  let practice = 0;

  function walk(current: MindMapNode, depth: number) {
    const children = current.children;
    if (!children || children.length === 0) {
      if (depth > 0) {
        leaves += 1;
        if (current.href && current.href.trim().length > 0) {
          linked += 1;
        }
        if (current.practice) {
          practice += 1;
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
  return {chapters, modules, leaves, linked, practice};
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

function countSubtreePractice(node: MindMapNode): number {
  if (!node.children || node.children.length === 0) {
    return node.practice ? 1 : 0;
  }
  let total = 0;
  for (const child of node.children) {
    total += countSubtreePractice(child);
  }
  return total;
}

function countSubtreePracticeLinked(node: MindMapNode): number {
  if (!node.children || node.children.length === 0) {
    return node.practice && node.href && node.href.trim().length > 0 ? 1 : 0;
  }
  let total = 0;
  for (const child of node.children) {
    total += countSubtreePracticeLinked(child);
  }
  return total;
}

/** 递归裁剪思维导图，仅保留包含「实践重点」叶子节点的分支与文章 */
function filterPracticeTree(
  node: MindMapNode,
  depth = 0,
): MindMapNode | null {
  if (!node.children || node.children.length === 0) {
    return node.practice ? node : null;
  }
  const filteredChildren = node.children
    .map((child) => filterPracticeTree(child, depth + 1))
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
    const isPractice = Boolean(node.practice);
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
            className={clsx(
              styles.leafCard,
              styles.leafLinked,
              isPractice && styles.leafPractice,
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
                {isPractice && (
                  <span
                    className={styles.practiceBadge}
                    title="实践重点 · 含实操部署、生产配置或排障 SOP"
                    aria-label="实践重点">
                    <Star
                      className={styles.practiceStarIcon}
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
            isPractice && styles.leafPracticeUnlinked,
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
              {isPractice && (
                <span
                  className={clsx(
                    styles.practiceBadge,
                    styles.practiceBadgeUnlinked,
                  )}
                  title="实践重点（规划中）· 含实操部署、生产配置或排障 SOP"
                  aria-label="实践重点">
                  <Star
                    className={styles.practiceStarIcon}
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
        <div className={styles.chapterTitle}>{node.title}</div>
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
          {linked ? '已发布 · 点击阅读' : '规划中 · 待补充'}
        </span>
        {node.practice && (
          <span className={styles.hoverPopoverBadgePractice}>
            <Star
              className={styles.hoverPopoverStarIcon}
              aria-hidden="true"
            />
            实践重点
          </span>
        )}
      </div>
      <div className={styles.hoverPopoverTitle}>{node.title}</div>
      <div className={styles.hoverPopoverBody}>{node.summary}</div>
    </div>,
    portalTarget,
  );
}

function FullscreenViewer({
  title,
  showSummary,
  hasPractice,
  practiceOnly,
  practiceCount,
  children,
  onExpandAll,
  onExpandModules,
  onToggleSummary,
  onTogglePracticeOnly,
  onDialogReady,
  onClose,
}: {
  title: string;
  showSummary: boolean;
  hasPractice: boolean;
  practiceOnly: boolean;
  practiceCount: number;
  children: React.ReactNode;
  onExpandAll: () => void;
  onExpandModules: () => void;
  onToggleSummary: () => void;
  onTogglePracticeOnly: () => void;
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
        initialScale={0.85}
        minScale={0.25}
        maxScale={3}
        limitToBounds={false}
        wheel={{step: 0.1}}
        panning={{excluded: ['button', 'a']}}
        doubleClick={{disabled: true}}>
        {({zoomIn, zoomOut, resetTransform}) => (
          <div className={styles.viewerLayout}>
            <div className={styles.viewerToolbar}>
              <span className={styles.viewerTitle}>{title}</span>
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
                  折叠至模块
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
                {hasPractice && (
                  <button
                    type="button"
                    aria-pressed={practiceOnly}
                    className={clsx(
                      styles.actionBtn,
                      practiceOnly && styles.actionBtnPracticeActive,
                    )}
                    onClick={onTogglePracticeOnly}
                    title={
                      practiceOnly
                        ? '显示全部文章节点'
                        : `仅展示含实操部署、生产配置或核心研发的重点文章（共 ${practiceCount} 篇）`
                    }>
                    <Star
                      className={clsx(
                        styles.toolbarStarIcon,
                        practiceOnly && styles.toolbarStarIconActive,
                      )}
                      aria-hidden="true"
                    />
                    仅看实践
                    <span className={styles.actionBtnCount}>
                      {practiceCount}
                    </span>
                  </button>
                )}
                <span className={styles.divider} aria-hidden="true" />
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
  const [practiceOnly, setPracticeOnly] = useState(false);
  const [practiceExpandedIds, setPracticeExpandedIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [practiceFocusExpandedIds, setPracticeFocusExpandedIds] = useState<
    Set<string>
  >(() => new Set());
  const [practicePreset, setPracticePreset] =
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
    setPracticeOnly(false);
    setPracticeExpandedIds(new Set());
    setPracticeFocusExpandedIds(new Set());
    setPracticePreset('all');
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
    [],
  );

  const chapterPaletteMap = useMemo(() => {
    const map = new Map<string, string>();
    (data.children ?? []).forEach((chapter, idx) => {
      map.set(chapter.id, PALETTE_CLASSES[idx % PALETTE_CLASSES.length]);
    });
    return map;
  }, [data]);

  const stats = useMemo(() => countTreeStats(data), [data]);
  const hasPractice = stats.practice > 0;

  const practiceData = useMemo(
    () => filterPracticeTree(data) ?? {...data, children: []},
    [data],
  );

  const activeData = practiceOnly ? practiceData : data;
  const activeStats = useMemo(
    () => (practiceOnly ? countTreeStats(practiceData) : stats),
    [practiceOnly, practiceData, stats],
  );

  const chaptersMeta = useMemo(() => {
    const chapters = data.children ?? [];
    const practiceChapterMap = new Map(
      (practiceData.children ?? []).map((chapter) => [chapter.id, chapter]),
    );
    return chapters.map((chapter, idx) => ({
      node: chapter,
      practiceNode: practiceChapterMap.get(chapter.id) ?? null,
      shortTitle: getChapterShortTitle(chapter.title),
      paletteClass: PALETTE_CLASSES[idx % PALETTE_CLASSES.length],
      leaves: countSubtreeLeaves(chapter),
      linked: countSubtreeLinked(chapter),
      practice: countSubtreePractice(chapter),
      practiceLinked: countSubtreePracticeLinked(chapter),
    }));
  }, [data, practiceData]);

  const focusedChapterMeta = useMemo(() => {
    if (!focusedChapterId) {
      return null;
    }
    return chaptersMeta.find((c) => c.node.id === focusedChapterId) ?? null;
  }, [chaptersMeta, focusedChapterId]);

  const focusedBranchNode = focusedChapterMeta
    ? practiceOnly
      ? focusedChapterMeta.practiceNode
      : focusedChapterMeta.node
    : null;

  const activeExpandedIds = practiceOnly
    ? focusedBranchNode
      ? practiceFocusExpandedIds
      : practiceExpandedIds
    : focusedBranchNode
      ? focusExpandedIds
      : overviewExpandedIds;

  const currentPreset = practiceOnly ? practicePreset : activePreset;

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
      if (practiceOnly) {
        if (focusedBranchNode) {
          setPracticeFocusExpandedIds(applyToggle);
        } else {
          setPracticePreset(null);
          setPracticeExpandedIds(applyToggle);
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
    [practiceOnly, focusedBranchNode, clearHoverPreview],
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

  const handleTogglePracticeOnly = useCallback(() => {
    clearHoverPreview();
    setPracticeOnly((prev) => {
      const next = !prev;
      if (next) {
        setPracticeExpandedIds(collectExpandedIds(practiceData, 10));
        setPracticePreset('all');
        if (focusedChapterId) {
          const target = chaptersMeta.find(
            (c) => c.node.id === focusedChapterId,
          );
          if (target?.practiceNode) {
            setPracticeFocusExpandedIds(
              collectExpandedIds(target.practiceNode, 10),
            );
          } else {
            setFocusedChapterId(null);
          }
        }
      }
      return next;
    });
  }, [practiceData, focusedChapterId, chaptersMeta, clearHoverPreview]);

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
      if (practiceOnly) {
        if (!target.practiceNode) {
          return;
        }
        setFocusedChapterId(chapterId);
        setPracticeFocusExpandedIds(
          collectExpandedIds(target.practiceNode, 10),
        );
        return;
      }
      setFocusedChapterId(chapterId);
      // 聚焦某个篇章时默认完全展开该篇章下的所有模块与文章
      setFocusExpandedIds(collectExpandedIds(target.node, 10));
    },
    [chaptersMeta, practiceOnly, clearHoverPreview],
  );

  const handleExpandLinked = useCallback(() => {
    clearHoverPreview();
    setFocusedChapterId(null);
    if (practiceOnly) {
      setPracticeExpandedIds(collectLinkedExpandedIds(practiceData));
      setPracticePreset('linked');
      return;
    }
    setOverviewExpandedIds(collectLinkedExpandedIds(data));
    setActivePreset('linked');
  }, [data, practiceData, practiceOnly, clearHoverPreview]);

  const handleExpandAll = useCallback(() => {
    clearHoverPreview();
    if (practiceOnly) {
      if (focusedBranchNode) {
        setPracticeFocusExpandedIds(collectExpandedIds(focusedBranchNode, 10));
      } else {
        setPracticeExpandedIds(collectExpandedIds(practiceData, 10));
        setPracticePreset('all');
      }
      return;
    }
    if (focusedBranchNode) {
      setFocusExpandedIds(collectExpandedIds(focusedBranchNode, 10));
    } else {
      setOverviewExpandedIds(collectExpandedIds(data, 10));
      setActivePreset('all');
    }
  }, [data, practiceData, practiceOnly, focusedBranchNode, clearHoverPreview]);

  const handleCollapseToModules = useCallback(() => {
    clearHoverPreview();
    if (practiceOnly) {
      if (focusedBranchNode) {
        setPracticeFocusExpandedIds(collectExpandedIds(focusedBranchNode, 1));
      } else {
        setPracticeExpandedIds(collectExpandedIds(practiceData, 2));
        setPracticePreset('modules');
      }
      return;
    }
    if (focusedBranchNode) {
      setFocusExpandedIds(collectExpandedIds(focusedBranchNode, 1));
    } else {
      setOverviewExpandedIds(collectExpandedIds(data, 2));
      setActivePreset('modules');
    }
  }, [data, practiceData, practiceOnly, focusedBranchNode, clearHoverPreview]);

  const handleChaptersOnly = useCallback(() => {
    clearHoverPreview();
    setFocusedChapterId(null);
    if (practiceOnly) {
      setPracticeExpandedIds(collectExpandedIds(practiceData, 1));
      setPracticePreset('chapters');
      return;
    }
    setOverviewExpandedIds(collectExpandedIds(data, 1));
    setActivePreset('chapters');
  }, [data, practiceData, practiceOnly, clearHoverPreview]);

  const hasPartialLinked =
    activeStats.linked > 0 && activeStats.linked < activeStats.leaves;

  const treeElement = (
    <div
      className={clsx(
        styles.treeCanvas,
        focusedBranchNode && styles.treeCanvasFocused,
      )}>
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
  const viewerTitle = practiceOnly
    ? `${baseViewerTitle} · 实践重点`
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
          {hasPartialLinked && (
            <button
              type="button"
              className={clsx(
                styles.actionBtn,
                !focusedBranchNode &&
                  currentPreset === 'linked' &&
                  styles.actionBtnActive,
              )}
              onClick={handleExpandLinked}
              title="仅展开含已发布文章的模块，待补充模块折叠">
              <Sparkles aria-hidden="true" />
              仅展已关联
            </button>
          )}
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
            折叠至模块
          </button>
          <button
            type="button"
            className={clsx(
              styles.actionBtn,
              !focusedBranchNode &&
                currentPreset === 'chapters' &&
                styles.actionBtnActive,
            )}
            onClick={handleChaptersOnly}>
            <ChevronsDownUp aria-hidden="true" />
            仅看篇章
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
          {hasPractice && (
            <button
              type="button"
              aria-pressed={practiceOnly}
              className={clsx(
                styles.actionBtn,
                practiceOnly && styles.actionBtnPracticeActive,
              )}
              onClick={handleTogglePracticeOnly}
              title={
                practiceOnly
                  ? '取消筛选，显示全部文章节点（含概念与实践）'
                  : `仅展示含实操部署、生产配置模板、排障 SOP 或核心编码落地的重点文章（共 ${stats.practice} 篇）`
              }>
              <Star
                className={clsx(
                  styles.toolbarStarIcon,
                  practiceOnly && styles.toolbarStarIconActive,
                )}
                aria-hidden="true"
              />
              仅看实践
              <span className={styles.actionBtnCount}>{stats.practice}</span>
            </button>
          )}
        </div>

        <div className={styles.toolbarRight}>
          <span className={styles.statsText}>
            {practiceOnly ? '实践筛选：' : ''}
            {activeStats.chapters} 篇章 · {activeStats.modules} 模块 ·{' '}
            {activeStats.leaves} 篇（已关联 {activeStats.linked} / 待补充{' '}
            {activeStats.leaves - activeStats.linked}）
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
            {hasPractice && (
              <span
                className={styles.legendItem}
                title="包含实际安装部署、生产配置模板、排障 SOP 或核心编码落地的重点文章">
                <Star className={styles.legendStar} aria-hidden="true" />
                实践重点
              </span>
            )}
          </div>
          <button
            type="button"
            className={styles.actionBtn}
            onClick={() => {
              clearHoverPreview();
              setFullscreen(true);
            }}
            title="全屏拖拽与缩放浏览">
            <Maximize2 aria-hidden="true" />
            全屏浏览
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
            <span>{practiceOnly ? '全部实践' : '全部全景'}</span>
            <span className={styles.chapterTabCount}>
              {activeStats.linked}/{activeStats.leaves}
            </span>
          </button>
          {chaptersMeta.map((chapter) => {
            const isSelected = focusedChapterId === chapter.node.id;
            const isDisabled = practiceOnly && chapter.practice === 0;
            const tabLinked = practiceOnly
              ? chapter.practiceLinked
              : chapter.linked;
            const tabTotal = practiceOnly ? chapter.practice : chapter.leaves;
            return (
              <button
                key={chapter.node.id}
                type="button"
                role="tab"
                disabled={isDisabled}
                aria-selected={isSelected}
                title={
                  isDisabled
                    ? `${chapter.node.title}（本篇章暂无实践重点文章）`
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

      <div className={styles.inlineViewport}>{treeElement}</div>

      {fullscreen && (
        <FullscreenViewer
          title={viewerTitle}
          showSummary={showSummary}
          hasPractice={hasPractice}
          practiceOnly={practiceOnly}
          practiceCount={stats.practice}
          onExpandAll={handleExpandAll}
          onExpandModules={handleCollapseToModules}
          onToggleSummary={handleToggleSummary}
          onTogglePracticeOnly={handleTogglePracticeOnly}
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
