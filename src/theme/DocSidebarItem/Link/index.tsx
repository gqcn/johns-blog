import React, {type ComponentProps} from 'react';
import clsx from 'clsx';
import {ThemeClassNames} from '@docusaurus/theme-common';
import {isActiveSidebarItem} from '@docusaurus/plugin-content-docs/client';
import Link from '@docusaurus/Link';
import isInternalUrl from '@docusaurus/isInternalUrl';
import IconExternalLink from '@theme/Icon/ExternalLink';
import type OriginalLink from '@theme-original/DocSidebarItem/Link';
import {Star} from 'lucide-react';
import {isThousandGpuPracticeHref} from '@site/src/data/thousandGpuKnowledgeGraph';
import {useSidebarAwareHref} from '@site/src/sidebarContext';
import styles from './styles.module.css';

type Props = ComponentProps<typeof OriginalLink>;

export default function DocSidebarItemLink(props: Props): JSX.Element {
  const {item, onItemClick, activePath, level, index: _index, ...rest} = props;
  const {href, label, className, autoAddBaseUrl} = item;
  const isActive = isActiveSidebarItem(item, activePath);
  const isInternalLink = isInternalUrl(href);
  const targetHref = useSidebarAwareHref(href) ?? href;
  const showPracticeStar = isInternalLink && isThousandGpuPracticeHref(href);

  return (
    <li
      className={clsx(
        ThemeClassNames.docs.docSidebarItemLink,
        ThemeClassNames.docs.docSidebarItemLinkLevel(level),
        'menu__list-item',
        className,
      )}
      key={label}>
      <Link
        className={clsx(
          'menu__link',
          !isInternalLink && styles.menuExternalLink,
          {
            'menu__link--active': isActive,
          },
        )}
        autoAddBaseUrl={autoAddBaseUrl}
        aria-current={isActive ? 'page' : undefined}
        to={targetHref}
        {...(isInternalLink && {
          onClick: onItemClick ? () => onItemClick(item) : undefined,
        })}
        {...rest}>
        {showPracticeStar ? (
          <span className={styles.practiceLabel}>
            <span>{label}</span>
            <span
              className={styles.practiceStar}
              title="实践重点 · 含实操部署、生产配置或排障 SOP"
              aria-label="实践重点">
              <Star className={styles.practiceStarIcon} aria-hidden="true" />
            </span>
          </span>
        ) : (
          <>
            {label}
            {!isInternalLink && <IconExternalLink />}
          </>
        )}
      </Link>
    </li>
  );
}
