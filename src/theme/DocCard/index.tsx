import React, {
  type ComponentProps,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import clsx from 'clsx';
import {useLocation} from '@docusaurus/router';
import OriginalDocCard from '@theme-original/DocCard';
import {Check, ExternalLink, Sparkles} from 'lucide-react';
import {useSidebarHrefDecorator} from '@site/src/sidebarContext';
import {
  SITE_URL,
  normalizePermalink,
  resolveCardColumnGeo,
  useColumnGeoData,
  writeClipboardText,
} from '@site/src/components/ColumnGeoButton/useColumnGeo';

import styles from './styles.module.css';

type Props = ComponentProps<typeof OriginalDocCard>;
type CardItem = Props['item'];

function decorateCardItem(
  item: CardItem,
  decorateHref: (href: string | undefined) => string | undefined,
): CardItem {
  if (item.type === 'link') {
    const nextHref = decorateHref(item.href);
    return nextHref === item.href ? item : {...item, href: nextHref ?? item.href};
  }
  if (item.type === 'category') {
    const nextHref = item.href ? decorateHref(item.href) : undefined;
    const nextItems = item.items.map((child) =>
      decorateCardItem(child as CardItem, decorateHref),
    );
    const itemsChanged = nextItems.some((child, idx) => child !== item.items[idx]);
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

export default function DocCardWrapper({item}: Props): JSX.Element {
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

  if (!matchedGeo) {
    return <OriginalDocCard item={decoratedItem} />;
  }

  return (
    <div className={clsx(styles.cardShell, styles.cardShellWithGeo)}>
      <OriginalDocCard item={decoratedItem} />
      <div
        className={clsx(styles.geoBadge, copied && styles.geoBadgeCopied)}
        data-card-geo-badge="true">
        <button
          type="button"
          className={clsx(styles.geoCopyBtn, copied && styles.geoCopyBtnCopied)}
          onClick={handleCopyGeo}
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
    </div>
  );
}
