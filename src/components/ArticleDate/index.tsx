import React, {useLayoutEffect, useRef} from 'react';
import {usePluginData} from '@docusaurus/useGlobalData';
import {Calendar} from 'lucide-react';

import styles from './styles.module.css';

type ArticleDateData = {
  listPages?: Record<string, true>;
};

function articleSourceKey(source: string): string {
  return source.replace(/^@site\//, '');
}

/** Category landings are card lists, so they do not show a publish or update day. */
export function useIsCategoryListPage(source: string | undefined): boolean {
  const data = usePluginData('article-dates') as ArticleDateData;
  if (!source) {
    return false;
  }
  return Boolean(data.listPages?.[articleSourceKey(source)]);
}

function dayFromFrontMatter(value: unknown): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? undefined
      : value.toISOString().slice(0, 10);
  }
  if (typeof value === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
    return match?.[1];
  }
  return undefined;
}

function maxDay(...days: Array<string | undefined>): string | undefined {
  let best: string | undefined;
  for (const day of days) {
    if (day && (!best || day > best)) {
      best = day;
    }
  }
  return best;
}

export type ResolvedDocDates = {
  published?: string;
  updated?: string;
};

/**
 * Resolve canonical `{published, updated}` dates (YYYY-MM-DD) strictly from
 * frontmatter (`date` and `last_update.date`, plus blog filename date fallback).
 */
export function resolveDocDates(
  frontMatter: {date?: unknown; last_update?: {date?: unknown}},
  fallbackPublishedDate?: unknown,
): ResolvedDocDates {
  const published =
    dayFromFrontMatter(frontMatter.date) ??
    dayFromFrontMatter(fallbackPublishedDate);
  const fmUpdated = dayFromFrontMatter(frontMatter.last_update?.date);
  const updated = maxDay(fmUpdated, published);

  return {
    ...(published ? {published} : {}),
    ...(updated ? {updated} : {}),
  };
}

function DateTime({day}: {day: string}) {
  return (
    <time dateTime={day} itemProp="dateModified">
      {day}
    </time>
  );
}

function isHeading(el: HTMLElement): boolean {
  return /^H[1-3]$/.test(el.tagName);
}

/**
 * Align only when the body actually opens with a heading.
 * A later heading must not pull the chip down through the opening paragraphs.
 */
function findLeadingHeading(
  scope: HTMLElement,
  chip: HTMLElement,
): HTMLElement | null {
  for (const child of Array.from(scope.children)) {
    if (!(child instanceof HTMLElement) || child === chip) {
      continue;
    }
    if (child.closest('.card')) {
      return null;
    }
    if (isHeading(child)) {
      return child;
    }
    if (child.tagName === 'HEADER') {
      const heading = child.querySelector(':scope > h1, :scope > h2, :scope > h3');
      return heading instanceof HTMLElement ? heading : null;
    }
    return null;
  }
  return null;
}

function useAlignTopWithHeading(
  ref: React.RefObject<HTMLDivElement | null>,
): void {
  useLayoutEffect(() => {
    const chip = ref.current;
    const scope = chip?.parentElement;
    if (!chip || !scope) {
      return;
    }

    let tries = 0;
    const align = () => {
      if (tries >= 3) {
        return;
      }
      const heading = findLeadingHeading(scope, chip);
      if (!heading) {
        chip.style.marginTop = '';
        return;
      }
      const delta =
        heading.getBoundingClientRect().top - chip.getBoundingClientRect().top;
      if (Math.abs(delta) < 0.5) {
        return;
      }
      tries += 1;
      const current = Number.parseFloat(getComputedStyle(chip).marginTop) || 0;
      chip.style.marginTop = `${current + delta}px`;
    };

    align();
    const observer = new ResizeObserver(align);
    observer.observe(scope);
    window.addEventListener('resize', align);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', align);
    };
  }, [ref]);
}

function ArticleDateChip({
  published,
  updated,
  actions,
}: {
  published?: string;
  updated?: string;
  actions?: React.ReactNode;
}): JSX.Element | null {
  const ref = useRef<HTMLDivElement>(null);
  useAlignTopWithHeading(ref);

  if (!updated && !actions) {
    return null;
  }

  let displayText: React.ReactNode = null;
  let tooltip = '';
  if (updated) {
    displayText = <DateTime day={updated} />;
    if (published && published !== updated) {
      tooltip = `更新于 ${updated}（首次发布于 ${published}）`;
    } else {
      tooltip = `发布于 ${updated}`;
    }
  }

  return (
    <div ref={ref} className={`${styles.corner} articleDateCorner`}>
      <div className={styles.chip}>
        {displayText && (
          <span
            className={styles.datePart}
            data-tooltip={tooltip}
            aria-label={tooltip}
            tabIndex={0}>
            <Calendar
              className={styles.icon}
              size={13.5}
              strokeWidth={1.85}
              aria-hidden="true"
            />
            {displayText}
          </span>
        )}
        {displayText && actions && <span className={styles.sep} aria-hidden="true" />}
        {actions}
      </div>
    </div>
  );
}

export default function ArticleDate({
  published,
  updated,
  actions,
}: {
  published?: string;
  updated?: string;
  actions?: React.ReactNode;
}): JSX.Element | null {
  return (
    <ArticleDateChip
      published={published}
      updated={updated}
      actions={actions}
    />
  );
}
