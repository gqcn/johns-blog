import React, {useCallback, useEffect, useId, useRef, useState} from 'react';
import clsx from 'clsx';
import {Check, ChevronDown, Copy, ExternalLink, Sparkles} from 'lucide-react';
import {
  SITE_URL,
  formatColumnLevelTag,
  useDocColumnGeo,
  writeClipboardText,
  type ColumnGeoItem,
} from './useColumnGeo';

import styles from './styles.module.css';

interface ColumnGeoButtonProps {
  source: string;
  permalink: string;
  /**
   * - `inline-icon`: compact trigger appended to the right end of ArticleDate's chip
   * - `pill`: standalone pill for pure category landing pages (aligned with breadcrumbs)
   */
  variant?: 'inline-icon' | 'pill';
  className?: string;
}

function GeoItemRow({
  col,
  levelTag,
  isPrimary,
  copiedId,
  onCopy,
}: {
  col: ColumnGeoItem;
  levelTag?: string;
  isPrimary?: boolean;
  copiedId: string | null;
  onCopy: (col: ColumnGeoItem) => void;
}): JSX.Element {
  const isCopied = copiedId === col.id;
  return (
    <div className={styles.itemRow}>
      <div className={styles.itemInfo}>
        <div className={styles.itemTitleLine}>
          {levelTag && (
            <span
              className={clsx(
                styles.levelTag,
                isPrimary && styles.levelTagPrimary,
              )}>
              {levelTag}
            </span>
          )}
          <span className={styles.itemTitle} title={col.title}>
            {col.shortLabel}
          </span>
        </div>
        <div className={styles.itemMeta}>
          <span className={styles.itemPath} title={col.llmsPath}>
            {col.llmsPath}
          </span>
          <span className={styles.itemCount}>· {col.docCount} 篇</span>
        </div>
      </div>
      <div className={styles.itemActions}>
        <button
          type="button"
          className={clsx(styles.actionBtn, isCopied && styles.actionBtnCopied)}
          onClick={() => onCopy(col)}
          title={
            isCopied
              ? '已复制栏目 GEO 链接'
              : `复制链接：${SITE_URL}${col.llmsPath}`
          }
          aria-label={`复制 ${col.shortLabel} 栏目 AI 索引链接`}>
          {isCopied ? (
            <Check size={13} strokeWidth={2.2} aria-hidden="true" />
          ) : (
            <Copy size={12.5} strokeWidth={1.9} aria-hidden="true" />
          )}
        </button>
        <a
          href={col.llmsPath}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.actionLink}
          title={`新标签打开 ${col.llmsPath}`}
          aria-label={`打开 ${col.shortLabel} 栏目 AI 索引`}>
          <ExternalLink size={12.5} strokeWidth={1.9} aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}

export default function ColumnGeoButton({
  source,
  permalink,
  variant = 'inline-icon',
  className,
}: ColumnGeoButtonProps): JSX.Element | null {
  const resolved = useDocColumnGeo(source, permalink);
  const [open, setOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const popoverId = useId();

  useEffect(() => {
    setOpen(false);
  }, [permalink]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (
        rootRef.current &&
        !rootRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleCopyUrl = useCallback(async (col: ColumnGeoItem) => {
    try {
      await writeClipboardText(`${SITE_URL}${col.llmsPath}`);
      setCopiedId(col.id);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId(null);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  }, []);

  if (!resolved) {
    return null;
  }

  const {nearest, ancestors, children, isCurrentColumnLanding} = resolved;

  const popover = open ? (
    <div
      id={popoverId}
      className={styles.popover}
      role="dialog"
      aria-label="栏目 AI 索引">
      <div className={styles.popoverHeader}>
        <span className={styles.popoverTitleGroup}>
          <Sparkles
            size={13.5}
            strokeWidth={2}
            className={styles.inlineIcon}
            aria-hidden="true"
          />
          <span className={styles.popoverTitle}>栏目 AI 索引</span>
          <span className={styles.pillMonoBadge}>llms.txt</span>
        </span>
        <span className={styles.popoverHint}>复制链接发给 AI</span>
      </div>

      <div className={styles.sectionBlock}>
        <div className={styles.sectionLabel}>
          {isCurrentColumnLanding
            ? ancestors.length > 1
              ? '当前栏目与上级层级'
              : '当前栏目'
            : '本文所属栏目'}
        </div>
        <div className={styles.itemList}>
          {ancestors.map((col, idx) => (
            <GeoItemRow
              key={col.id}
              col={col}
              levelTag={formatColumnLevelTag(col, idx, isCurrentColumnLanding)}
              isPrimary={idx === 0}
              copiedId={copiedId}
              onCopy={handleCopyUrl}
            />
          ))}
        </div>
      </div>

      {children.length > 0 && (
        <div className={styles.sectionBlock}>
          <div className={styles.sectionLabel}>
            下属子栏目索引（{children.length}）
          </div>
          <div className={clsx(styles.itemList, styles.childListScroll)}>
            {children.map((child) => (
              <GeoItemRow
                key={child.id}
                col={child}
                copiedId={copiedId}
                onCopy={handleCopyUrl}
              />
            ))}
          </div>
        </div>
      )}

      <div className={styles.popoverFooter}>
        <span className={styles.footerNote}>轻量目录，按需读取 .md</span>
        <a
          href="/llms.txt"
          target="_blank"
          rel="noopener noreferrer"
          className={styles.footerLink}>
          全站 llms.txt
          <ExternalLink size={11.5} strokeWidth={2} aria-hidden="true" />
        </a>
      </div>
    </div>
  ) : null;

  if (variant === 'pill') {
    return (
      <div
        ref={rootRef}
        className={clsx(styles.root, styles.rootStandalone, className)}
        data-column-geo-widget="true">
        <button
          type="button"
          className={clsx(styles.pillTrigger, open && styles.pillTriggerOpen)}
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          aria-controls={popoverId}
          aria-label={`查看 ${nearest.shortLabel} 栏目 AI 索引`}>
          <Sparkles
            size={13}
            strokeWidth={2}
            className={styles.inlineIcon}
            aria-hidden="true"
          />
          <span>栏目 AI 索引</span>
          <span className={styles.pillMonoBadge}>llms.txt</span>
          <ChevronDown
            size={12.5}
            strokeWidth={2}
            className={clsx(styles.chevron, open && styles.chevronOpen)}
            aria-hidden="true"
          />
        </button>
        {popover}
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className={clsx(styles.root, className)}
      data-column-geo-widget="true">
      <span className={styles.divider} aria-hidden="true" />
      <button
        type="button"
        className={clsx(styles.inlineTrigger, open && styles.inlineTriggerOpen)}
        onClick={() => setOpen((prev) => !prev)}
        data-tooltip={open ? undefined : `栏目 AI 索引：${nearest.shortLabel}`}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={`打开 ${nearest.shortLabel} 栏目 AI 索引`}>
        <Sparkles
          size={13}
          strokeWidth={1.9}
          className={styles.inlineIcon}
          aria-hidden="true"
        />
        <ChevronDown
          size={10.5}
          strokeWidth={2.2}
          className={clsx(styles.chevron, open && styles.chevronOpen)}
          aria-hidden="true"
        />
      </button>
      {popover}
    </div>
  );
}
