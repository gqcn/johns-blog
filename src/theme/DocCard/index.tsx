import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';
import {useLocation} from '@docusaurus/router';
import {
  findFirstSidebarItemLink,
  useDocById,
} from '@docusaurus/plugin-content-docs/client';
import isInternalUrl from '@docusaurus/isInternalUrl';
import type {
  PropSidebarItem,
  PropSidebarItemCategory,
  PropSidebarItemLink,
} from '@docusaurus/plugin-content-docs';
import {
  ArrowRight,
  Check,
  ExternalLink,
  FileText,
  FolderOpen,
  Layers,
  Sparkles,
  Star,
} from 'lucide-react';
import DraftBadge from '@site/src/components/DraftBadge';
import {
  SITE_URL,
  normalizePermalink,
  resolveCardColumnGeo,
  useColumnGeoData,
  writeClipboardText,
  type ColumnGeoItem,
} from '@site/src/components/ColumnGeoButton/useColumnGeo';
import {isThousandGpuFeaturedHref} from '@site/src/data/thousandGpuKnowledgeGraph';
import {getColumnByHomePath} from '@site/src/columns';
import {getSectionIcon, sectionIconForPath} from '@site/src/sectionIcons';
import {useSidebarHrefDecorator} from '@site/src/sidebarContext';

import styles from './styles.module.css';

export type DocCardVariant = 'card' | 'list';

export interface DocCardProps {
  item: PropSidebarItem;
  variant?: DocCardVariant;
  index?: number;
}

interface ParsedTitle {
  badge?: string;
  text: string;
}

function parseTitleParts(rawLabel: string): ParsedTitle {
  const trimmed = rawLabel.trim();

  // Matches "48 | Title..."
  const pipeMatch = /^(\d{1,3})\s*\|\s*(.+)$/.exec(trimmed);
  if (pipeMatch) {
    return {badge: pipeMatch[1], text: pipeMatch[2].trim()};
  }

  // Matches "5.1 Title..."
  const sectionMatch = /^(\d+\.\d+)\s+(.+)$/.exec(trimmed);
  if (sectionMatch) {
    return {badge: sectionMatch[1], text: sectionMatch[2].trim()};
  }

  // Matches "一、Title..."
  const cnMatch = /^([一二三四五六七八九十]+)、\s*(.+)$/.exec(trimmed);
  if (cnMatch) {
    return {badge: cnMatch[1], text: cnMatch[2].trim()};
  }

  return {text: trimmed};
}

function splitTitleColon(text: string): {lead: string; rest: string} | null {
  const idx = text.indexOf('：');
  if (idx < 2 || idx >= text.length - 2) {
    return null;
  }
  return {
    lead: text.slice(0, idx),
    rest: text.slice(idx),
  };
}

function renderFormattedTitle(text: string): ReactNode {
  const split = splitTitleColon(text);
  if (!split) {
    return <span className={styles.titleLead}>{text}</span>;
  }
  return (
    <>
      <span className={styles.titleLead}>{split.lead}</span>
      <span className={styles.titleRest}>{split.rest}</span>
    </>
  );
}

function countCategoryStats(items: PropSidebarItem[]): {
  leafCount: number;
  directSubCats: number;
} {
  let leafCount = 0;
  let directSubCats = 0;

  for (const child of items) {
    if (child.type === 'category') {
      directSubCats += 1;
      leafCount += countCategoryStats(child.items).leafCount;
    } else if (child.type === 'link') {
      leafCount += 1;
    }
  }

  return {leafCount, directSubCats};
}

function buildCategoryPreview(items: PropSidebarItem[]): string | undefined {
  let sourceItems = items;
  if (sourceItems.length === 1 && sourceItems[0]?.type === 'category') {
    sourceItems = sourceItems[0].items;
  }

  const labels: string[] = [];
  for (const child of sourceItems) {
    if (child.type === 'link' || child.type === 'category') {
      const cleaned = parseTitleParts(child.label).text;
      if (cleaned) {
        labels.push(cleaned);
      }
    }
    if (labels.length >= 3) {
      break;
    }
  }

  if (labels.length === 0) {
    return undefined;
  }

  const suffix = sourceItems.length > labels.length ? ' 等' : '';
  return `收录：${labels.join(' · ')}${suffix}`;
}

function decorateCardItem(
  item: PropSidebarItem,
  decorateHref: (href: string | undefined) => string | undefined,
): PropSidebarItem {
  if (item.type === 'link') {
    const nextHref = decorateHref(item.href);
    return nextHref === item.href
      ? item
      : {...item, href: nextHref ?? item.href};
  }
  if (item.type === 'category') {
    const nextHref = item.href ? decorateHref(item.href) : undefined;
    const nextItems = item.items.map((child) =>
      decorateCardItem(child, decorateHref),
    );
    const itemsChanged = nextItems.some(
      (child, idx) => child !== item.items[idx],
    );
    if (nextHref === item.href && !itemsChanged) {
      return item;
    }
    return {
      ...item,
      ...(item.href ? {href: nextHref ?? item.href} : {}),
      items: nextItems,
    };
  }
  return item;
}

function GeoPill({
  matchedGeo,
  copied,
  onCopy,
}: {
  matchedGeo: ColumnGeoItem;
  copied: boolean;
  onCopy: (e: React.MouseEvent<HTMLButtonElement>) => void;
}): JSX.Element {
  return (
    <div
      className={clsx(styles.geoBadge, copied && styles.geoBadgeCopied)}
      data-card-geo-badge="true">
      <button
        type="button"
        className={clsx(styles.geoCopyBtn, copied && styles.geoCopyBtnCopied)}
        onClick={onCopy}
        title={
          copied
            ? '已复制栏目 GEO 链接'
            : `复制栏目 AI 索引链接：${SITE_URL}${matchedGeo.llmsPath}`
        }
        aria-label={`复制 ${matchedGeo.shortLabel} 栏目 AI 索引链接`}>
        {copied ? (
          <Check
            size={11}
            strokeWidth={2.4}
            className={styles.geoIcon}
            aria-hidden="true"
          />
        ) : (
          <Sparkles
            size={11}
            strokeWidth={2}
            className={styles.geoIcon}
            aria-hidden="true"
          />
        )}
        <span>{copied ? '已复制' : 'llms.txt'}</span>
      </button>
      <span className={styles.geoSep} aria-hidden="true" />
      <a
        href={matchedGeo.llmsPath}
        target="_blank"
        rel="noopener noreferrer"
        className={styles.geoOpenLink}
        onClick={(e) => e.stopPropagation()}
        title={`新标签打开 ${matchedGeo.llmsPath}`}
        aria-label={`打开 ${matchedGeo.shortLabel} 栏目 AI 索引`}>
        <ExternalLink size={11} strokeWidth={2} aria-hidden="true" />
      </a>
    </div>
  );
}

interface CardRenderModel {
  href: string;
  rawHref: string;
  rawTitle: string;
  parsedTitle: ParsedTitle;
  description?: string;
  isPreviewDescription?: boolean;
  metaText?: string;
  isCategory: boolean;
  isExternal: boolean;
  isDraft: boolean;
  draftLabel?: string;
  draftTitle?: string;
  isFeatured: boolean;
  hasSubCategories: boolean;
}

function useCategoryModel(
  item: PropSidebarItemCategory,
  decoratedItem: PropSidebarItemCategory,
  matchedGeo: ColumnGeoItem | null,
): CardRenderModel | null {
  const rawHref = findFirstSidebarItemLink(item);
  const href = findFirstSidebarItemLink(decoratedItem);

  return useMemo(() => {
    if (!href || !rawHref) {
      return null;
    }

    const {leafCount, directSubCats} = countCategoryStats(item.items);
    const articleCount =
      matchedGeo && matchedGeo.docCount > 0 ? matchedGeo.docCount : leafCount;

    let metaText: string | undefined;
    if (directSubCats >= 2 && articleCount > 0) {
      metaText = `${directSubCats} 个子专题 · ${articleCount} 篇`;
    } else if (articleCount > 0) {
      metaText = `${articleCount} 篇文章`;
    } else if (item.items.length > 0) {
      metaText = `${item.items.length} 项内容`;
    }

    const explicitDescription =
      item.description?.trim() || matchedGeo?.description?.trim() || '';
    const previewDescription = explicitDescription
      ? undefined
      : buildCategoryPreview(item.items);

    const matchedColumn = getColumnByHomePath(rawHref);
    const columnStatus =
      matchedColumn && item.label === matchedColumn.title
        ? matchedColumn.writingStatus
        : undefined;
    const isExplicitDraft = item.customProps?.draft === true;

    return {
      href,
      rawHref,
      rawTitle: item.label,
      parsedTitle: parseTitleParts(item.label),
      description: explicitDescription || previewDescription,
      isPreviewDescription: !explicitDescription && Boolean(previewDescription),
      metaText,
      isCategory: true,
      isExternal: !isInternalUrl(rawHref),
      isDraft: isExplicitDraft || Boolean(columnStatus),
      draftLabel: isExplicitDraft ? undefined : columnStatus?.badge,
      draftTitle: isExplicitDraft ? undefined : columnStatus?.summary,
      isFeatured: false,
      hasSubCategories: directSubCats > 0,
    };
  }, [href, item, matchedGeo, rawHref]);
}

function useLinkModel(
  item: PropSidebarItemLink,
  decoratedItem: PropSidebarItemLink,
): CardRenderModel {
  const doc = useDocById(item.docId ?? undefined);

  return useMemo(() => {
    const isInternal = isInternalUrl(item.href);
    const isFeatured = isInternal && isThousandGpuFeaturedHref(item.href);
    const description = (item.description ?? doc?.description)?.trim() || undefined;

    return {
      href: decoratedItem.href,
      rawHref: item.href,
      rawTitle: item.label,
      parsedTitle: parseTitleParts(item.label),
      description,
      metaText: isInternal ? '阅读全文' : '外部链接',
      isCategory: false,
      isExternal: !isInternal,
      isDraft: item.customProps?.draft === true,
      isFeatured,
      hasSubCategories: false,
    };
  }, [decoratedItem.href, doc?.description, item]);
}

function CardLeadingVisual({
  model,
  variant,
  index,
}: {
  model: CardRenderModel;
  variant: DocCardVariant;
  index?: number;
}): JSX.Element {
  const {badge} = model.parsedTitle;

  if (variant === 'list') {
    if (badge) {
      return (
        <span className={clsx(styles.listIndex, styles.listIndexExplicit)}>
          {badge}
        </span>
      );
    }
    if (model.isExternal) {
      return (
        <span className={styles.listIconBox} aria-hidden="true">
          <ExternalLink size={14} strokeWidth={1.9} />
        </span>
      );
    }
    if (typeof index === 'number') {
      return (
        <span className={styles.listIndex}>
          {String(index + 1).padStart(2, '0')}
        </span>
      );
    }
    const ListFallbackIcon = model.isCategory ? FolderOpen : FileText;
    return (
      <span className={styles.listIconBox} aria-hidden="true">
        <ListFallbackIcon size={14} strokeWidth={1.9} />
      </span>
    );
  }

  if (badge) {
    return <span className={styles.cardIndexBadge}>{badge}</span>;
  }

  const sectionIconName = sectionIconForPath(model.rawHref);
  const IconComponent = sectionIconName
    ? getSectionIcon(sectionIconName)
    : model.isCategory
      ? model.hasSubCategories
        ? Layers
        : FolderOpen
      : model.isExternal
        ? ExternalLink
        : FileText;

  return (
    <span
      className={clsx(
        styles.cardIconBox,
        !model.isCategory && styles.cardIconBoxDoc,
      )}
      aria-hidden="true">
      <IconComponent size={17} strokeWidth={1.85} />
    </span>
  );
}

function CardVisual({
  model,
  variant,
  index,
  matchedGeo,
  copied,
  onCopyGeo,
}: {
  model: CardRenderModel;
  variant: DocCardVariant;
  index?: number;
  matchedGeo: ColumnGeoItem | null;
  copied: boolean;
  onCopyGeo: (e: React.MouseEvent<HTMLButtonElement>) => void;
}): JSX.Element {
  const inlineBadges = (
    <>
      {model.isFeatured && (
        <span
          className={styles.featuredBadge}
          title="核心重点 · 关键架构原理、顶层设计或一线工程实践，建议优先精读">
          <Star
            size={10.5}
            strokeWidth={2}
            className={styles.featuredStarIcon}
            aria-hidden="true"
          />
          核心重点
        </span>
      )}
      {model.isDraft && (
        <DraftBadge
          label={model.draftLabel}
          title={model.draftTitle}
          className={styles.inlineDraftBadge}
        />
      )}
      {model.isExternal && (
        <ExternalLink
          size={13}
          strokeWidth={1.9}
          className={styles.externalTitleIcon}
          aria-hidden="true"
        />
      )}
    </>
  );

  if (variant === 'list') {
    return (
      <div className={styles.listRow}>
        <CardLeadingVisual model={model} variant="list" index={index} />

        <div className={styles.listBody}>
          <Link
            href={model.href}
            className={styles.listLink}
            title={model.rawTitle}>
            <span className={styles.listTitle}>
              {renderFormattedTitle(model.parsedTitle.text)}
              {inlineBadges}
            </span>
          </Link>

          {model.description && (
            <p
              className={clsx(
                styles.listDescription,
                model.isPreviewDescription && styles.descriptionPreview,
              )}>
              {model.description}
            </p>
          )}
        </div>

        <div className={styles.listAside}>
          {model.isCategory && model.metaText && (
            <span className={styles.listMetaChip}>{model.metaText}</span>
          )}
          {matchedGeo && (
            <GeoPill
              matchedGeo={matchedGeo}
              copied={copied}
              onCopy={onCopyGeo}
            />
          )}
          <ArrowRight
            size={16}
            strokeWidth={1.9}
            className={styles.arrowIcon}
            aria-hidden="true"
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className={clsx(
        styles.card,
        model.isCategory ? styles.cardCategory : styles.cardDoc,
      )}>
      <div className={styles.cardBody}>
        <div className={styles.cardHeader}>
          <CardLeadingVisual model={model} variant="card" index={index} />
          <Link
            href={model.href}
            className={styles.cardLink}
            title={model.rawTitle}>
            <span className={styles.cardTitle}>
              {renderFormattedTitle(model.parsedTitle.text)}
              {inlineBadges}
            </span>
          </Link>
        </div>

        {model.description && (
          <p
            className={clsx(
              styles.cardDescription,
              model.isPreviewDescription && styles.descriptionPreview,
            )}>
            {model.description}
          </p>
        )}
      </div>

      <div className={styles.cardFooter}>
        <span className={styles.cardMeta}>
          {model.metaText}
        </span>

        <div className={styles.cardFooterActions}>
          {matchedGeo && (
            <GeoPill
              matchedGeo={matchedGeo}
              copied={copied}
              onCopy={onCopyGeo}
            />
          )}
          <ArrowRight
            size={15}
            strokeWidth={2}
            className={styles.arrowIcon}
            aria-hidden="true"
          />
        </div>
      </div>
    </div>
  );
}

function CategoryDocCard({
  item,
  decoratedItem,
  variant,
  index,
  matchedGeo,
  copied,
  onCopyGeo,
}: {
  item: PropSidebarItemCategory;
  decoratedItem: PropSidebarItemCategory;
  variant: DocCardVariant;
  index?: number;
  matchedGeo: ColumnGeoItem | null;
  copied: boolean;
  onCopyGeo: (e: React.MouseEvent<HTMLButtonElement>) => void;
}): JSX.Element | null {
  const model = useCategoryModel(item, decoratedItem, matchedGeo);
  if (!model) {
    return null;
  }
  return (
    <CardVisual
      model={model}
      variant={variant}
      index={index}
      matchedGeo={matchedGeo}
      copied={copied}
      onCopyGeo={onCopyGeo}
    />
  );
}

function LinkDocCard({
  item,
  decoratedItem,
  variant,
  index,
  matchedGeo,
  copied,
  onCopyGeo,
}: {
  item: PropSidebarItemLink;
  decoratedItem: PropSidebarItemLink;
  variant: DocCardVariant;
  index?: number;
  matchedGeo: ColumnGeoItem | null;
  copied: boolean;
  onCopyGeo: (e: React.MouseEvent<HTMLButtonElement>) => void;
}): JSX.Element {
  const model = useLinkModel(item, decoratedItem);
  return (
    <CardVisual
      model={model}
      variant={variant}
      index={index}
      matchedGeo={matchedGeo}
      copied={copied}
      onCopyGeo={onCopyGeo}
    />
  );
}

export default function DocCard({
  item,
  variant = 'card',
  index,
}: DocCardProps): JSX.Element | null {
  const decorateHref = useSidebarHrefDecorator();
  const {pathname} = useLocation();
  const columnGeo = useColumnGeoData();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const decoratedItem = useMemo(
    () => decorateCardItem(item, decorateHref),
    [item, decorateHref],
  );

  const matchedGeo = useMemo(() => {
    if (!columnGeo) {
      return null;
    }
    const currentPermalink = normalizePermalink(pathname);
    const currentColumnId = columnGeo.permalinkToColumnId[currentPermalink];
    return resolveCardColumnGeo(
      item as Parameters<typeof resolveCardColumnGeo>[0],
      currentColumnId,
      columnGeo,
    );
  }, [columnGeo, item, pathname]);

  const handleCopyGeo = useCallback(
    async (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (!matchedGeo) {
        return;
      }
      try {
        await writeClipboardText(`${SITE_URL}${matchedGeo.llmsPath}`);
        setCopied(true);
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          setCopied(false);
          timerRef.current = null;
        }, 2000);
      } catch {
        // ignore clipboard failure
      }
    },
    [matchedGeo],
  );

  if (item.type === 'category' && decoratedItem.type === 'category') {
    return (
      <CategoryDocCard
        item={item}
        decoratedItem={decoratedItem}
        variant={variant}
        index={index}
        matchedGeo={matchedGeo}
        copied={copied}
        onCopyGeo={handleCopyGeo}
      />
    );
  }

  if (item.type === 'link' && decoratedItem.type === 'link') {
    return (
      <LinkDocCard
        item={item}
        decoratedItem={decoratedItem}
        variant={variant}
        index={index}
        matchedGeo={matchedGeo}
        copied={copied}
        onCopyGeo={handleCopyGeo}
      />
    );
  }

  return null;
}
