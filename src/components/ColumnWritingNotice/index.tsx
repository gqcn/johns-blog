import React from 'react';
import Link from '@docusaurus/Link';
import clsx from 'clsx';
import {ArrowRight} from 'lucide-react';
import type {SiteColumnConfig} from '@site/src/columns';
import {getSectionIcon} from '@site/src/sectionIcons';
import {useSidebarAwareHref} from '@site/src/sidebarContext';
import DraftBadge from '@site/src/components/DraftBadge';

import styles from './styles.module.css';

export function ColumnWritingBanner({
  column,
  isColumnHome,
}: {
  column: SiteColumnConfig;
  isColumnHome: boolean;
}): JSX.Element | null {
  const status = column.writingStatus;
  const blueprintHref = useSidebarAwareHref(column.homePath);

  if (!status) {
    return null;
  }

  return (
    <aside
      className={clsx(styles.banner, 'columnWritingBanner')}
      aria-label={`${column.title} ${status.badge}`}>
      <div className={styles.bannerMain}>
        <DraftBadge
          tone="onLight"
          label={status.badge}
          title={status.summary}
          className={styles.bannerBadge}
        />
        <span className={styles.bannerText}>{status.notice}</span>
      </div>
      {!isColumnHome && blueprintHref && (
        <Link to={blueprintHref} className={styles.bannerLink}>
          <span>查看专栏蓝图</span>
          <ArrowRight className={styles.bannerLinkIcon} aria-hidden="true" />
        </Link>
      )}
    </aside>
  );
}

export function ColumnSidebarStatusHeader({
  column,
  onNavigate,
}: {
  column: SiteColumnConfig;
  onNavigate?: () => void;
}): JSX.Element | null {
  const status = column.writingStatus;
  if (!status) {
    return null;
  }

  const Icon = getSectionIcon(column.icon);

  return (
    <div className={styles.sidebarHeaderWrap}>
      <Link
        to={column.homePath}
        onClick={onNavigate}
        className={styles.sidebarHeaderCard}
        title={status.notice}>
        <div className={styles.sidebarHeaderTop}>
          <span className={styles.sidebarTitleGroup}>
            <Icon
              className={styles.sidebarIcon}
              size={14}
              strokeWidth={1.9}
              aria-hidden="true"
            />
            <span className={styles.sidebarTitle}>{column.title}</span>
          </span>
          <DraftBadge
            tone="onLight"
            compact
            label={status.badge}
            title={status.summary}
            className={styles.sidebarBadge}
          />
        </div>
        <div className={styles.sidebarNote}>
          全专栏编写与审校中 · 已产出内容仍在修订
        </div>
      </Link>
    </div>
  );
}
