import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import Link from '@docusaurus/Link';
import clsx from 'clsx';
import {
  ArrowUpRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Layers,
  Maximize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {TransformComponent, TransformWrapper} from 'react-zoom-pan-pinch';

import styles from './styles.module.css';

export type MindMapNode = {
  id: string;
  title: string;
  /** 分支节点的模块定位/依赖说明，或文章叶子节点的主要目的与内容简述 */
  summary?: string;
  /** 文章链接；配置后高亮可点击跳转，留空或省略则显示为灰色待补充状态 */
  href?: string;
  children?: MindMapNode[];
};

export type MindMapProps = {
  data: MindMapNode;
  /** 初始展开层级（默认 3，即展开全部至叶子节点；可点击任意分支节点折叠或展开） */
  defaultExpandDepth?: number;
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

function countTreeStats(node: MindMapNode): {
  chapters: number;
  modules: number;
  leaves: number;
  linked: number;
} {
  const chapters = node.children?.length ?? 0;
  let modules = 0;
  let leaves = 0;
  let linked = 0;

  function walk(current: MindMapNode, depth: number) {
    const children = current.children;
    if (!children || children.length === 0) {
      if (depth > 0) {
        leaves += 1;
        if (current.href && current.href.trim().length > 0) {
          linked += 1;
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
  return {chapters, modules, leaves, linked};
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

type BranchProps = {
  node: MindMapNode;
  depth: number;
  paletteClass?: string;
  expandedIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
};

function MindMapBranch({
  node,
  depth,
  paletteClass,
  expandedIds,
  onToggle,
}: BranchProps): JSX.Element {
  const hasChildren = Boolean(node.children && node.children.length > 0);
  const isExpanded = hasChildren && expandedIds.has(node.id);

  const handleToggle = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      onToggle(node.id);
    },
    [node.id, onToggle],
  );

  // 叶子节点（具体文章）
  if (!hasChildren) {
    const href = node.href?.trim();
    if (href) {
      return (
        <div className={clsx(styles.nodeGroup, paletteClass)}>
          <Link to={href} className={clsx(styles.leafCard, styles.leafLinked)}>
            <div className={styles.leafHeader}>
              <span className={styles.leafTitle}>{node.title}</span>
              <ArrowUpRight className={styles.linkIcon} aria-hidden="true" />
            </div>
            {node.summary && (
              <div className={styles.leafSummary}>{node.summary}</div>
            )}
          </Link>
        </div>
      );
    }

    return (
      <div className={clsx(styles.nodeGroup, paletteClass)}>
        <div
          className={clsx(styles.leafCard, styles.leafUnlinked)}
          aria-disabled="true">
          <div className={styles.leafHeader}>
            <span className={styles.leafTitle}>{node.title}</span>
            <span className={styles.unlinkedTag}>待补充</span>
          </div>
          {node.summary && (
            <div className={styles.leafSummary}>{node.summary}</div>
          )}
        </div>
      </div>
    );
  }

  // 分支节点（0级根主题 / 1级篇章 / 2级模块）
  const leafCount = countSubtreeLeaves(node);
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
              : `点击展开（共 ${leafCount} 篇文章）`
          }
          onClick={handleToggle}>
          {isExpanded ? '−' : leafCount}
        </button>
      </div>

      {isExpanded && node.children && (
        <div className={styles.childrenBranch}>
          <span className={styles.parentStem} aria-hidden="true" />
          <div className={styles.childrenList}>
            {node.children.map((child, idx) => {
              const childPalette =
                depth === 0
                  ? PALETTE_CLASSES[idx % PALETTE_CLASSES.length]
                  : paletteClass;
              return (
                <div
                  key={child.id}
                  className={clsx(styles.childRow, childPalette)}>
                  <MindMapBranch
                    node={child}
                    depth={depth + 1}
                    paletteClass={childPalette}
                    expandedIds={expandedIds}
                    onToggle={onToggle}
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

function FullscreenViewer({
  title,
  children,
  onExpandAll,
  onExpandModules,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  onExpandAll: () => void;
  onExpandModules: () => void;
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

    return () => {
      document.body.style.overflow = prevOverflow;
      if (dialog.open) {
        dialog.close();
      }
    };
  }, []);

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
  defaultExpandDepth = 3,
}: MindMapProps): JSX.Element {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() =>
    collectExpandedIds(data, defaultExpandDepth),
  );
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    setExpandedIds(collectExpandedIds(data, defaultExpandDepth));
  }, [data, defaultExpandDepth]);

  const stats = useMemo(() => countTreeStats(data), [data]);

  const toggleNode = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const expandToDepth = useCallback(
    (depth: number) => {
      setExpandedIds(collectExpandedIds(data, depth));
    },
    [data],
  );

  const treeElement = (
    <div className={styles.treeCanvas}>
      <MindMapBranch
        node={data}
        depth={0}
        expandedIds={expandedIds}
        onToggle={toggleNode}
      />
    </div>
  );

  return (
    <div className={styles.wrapper}>
      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <button
            type="button"
            className={styles.actionBtn}
            onClick={() => expandToDepth(10)}>
            <ChevronsUpDown aria-hidden="true" />
            展开全部
          </button>
          <button
            type="button"
            className={styles.actionBtn}
            onClick={() => expandToDepth(2)}>
            <Layers aria-hidden="true" />
            折叠至模块
          </button>
          <button
            type="button"
            className={styles.actionBtn}
            onClick={() => expandToDepth(1)}>
            <ChevronsDownUp aria-hidden="true" />
            仅看篇章
          </button>
          <span className={styles.statsText}>
            共 {stats.chapters} 大篇章 · {stats.modules} 个子模块 · {stats.leaves}{' '}
            篇文章（已关联 {stats.linked} / 待补充 {stats.leaves - stats.linked}）
          </span>
        </div>

        <div className={styles.toolbarRight}>
          <div className={styles.legend} aria-label="节点状态图例">
            <span className={styles.legendItem}>
              <span className={styles.dotLinked} aria-hidden="true" />
              已关联文章
            </span>
            <span className={styles.legendItem}>
              <span className={styles.dotUnlinked} aria-hidden="true" />
              待补充（灰色）
            </span>
          </div>
          <button
            type="button"
            className={styles.actionBtn}
            onClick={() => setFullscreen(true)}
            title="全屏拖拽与缩放浏览">
            <Maximize2 aria-hidden="true" />
            全屏浏览
          </button>
        </div>
      </div>

      <div className={styles.inlineViewport}>{treeElement}</div>

      {fullscreen && (
        <FullscreenViewer
          title={data.title}
          onExpandAll={() => expandToDepth(10)}
          onExpandModules={() => expandToDepth(2)}
          onClose={() => setFullscreen(false)}>
          {treeElement}
        </FullscreenViewer>
      )}
    </div>
  );
}
