/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import React, {type ReactNode, useLayoutEffect, useRef, useState} from 'react';
import clsx from 'clsx';
import {ThemeClassNames} from '@docusaurus/theme-common';
import {useSidebarBreadcrumbs} from '@docusaurus/plugin-content-docs/client';
import {useHomePageRoute} from '@docusaurus/theme-common/internal';
import Link from '@docusaurus/Link';
import {translate} from '@docusaurus/Translate';
import HomeBreadcrumbItem from '@theme/DocBreadcrumbs/Items/Home';
import {useSidebarAwareHref} from '@site/src/sidebarContext';
import DraftBadge from '@site/src/components/DraftBadge';

import styles from './styles.module.css';

function breadcrumbTitle(children: ReactNode): string | undefined {
  return typeof children === 'string' ? children : undefined;
}

function BreadcrumbLabel({
  children,
  draft,
  title,
  named,
}: {
  children: ReactNode;
  draft: boolean;
  title: string | undefined;
  named: boolean;
}): JSX.Element {
  const nameProp = named ? 'name' : undefined;
  if (!draft) {
    return (
      <span className={styles.label} itemProp={nameProp} title={title}>
        {children}
      </span>
    );
  }
  return (
    <span
      className={clsx(styles.label, styles.labelWithBadge)}
      itemProp={nameProp}
      title={title}>
      <span className={styles.labelText}>{children}</span>
      <DraftBadge />
    </span>
  );
}

function BreadcrumbsItemLink({
  children,
  href,
  isLast,
  draft,
}: {
  children: ReactNode;
  href: string | undefined;
  isLast: boolean;
  draft: boolean;
}): JSX.Element {
  const targetHref = useSidebarAwareHref(href);
  const className = 'breadcrumbs__link';
  const title = breadcrumbTitle(children);
  const label = (
    <BreadcrumbLabel draft={draft} title={title} named={isLast || Boolean(targetHref)}>
      {children}
    </BreadcrumbLabel>
  );
  if (isLast) {
    return (
      <span className={clsx(className, styles.link)} title={title}>
        {label}
      </span>
    );
  }
  return targetHref ? (
    <Link
      className={clsx(className, styles.link)}
      href={targetHref}
      itemProp="item"
      title={title}>
      {label}
    </Link>
  ) : (
    // TODO Google search console doesn't like breadcrumb items without href.
    // The schema doesn't seem to require `id` for each `item`, although Google
    // insist to infer one, even if it's invalid. Removing `itemProp="item
    // name"` for now, since I don't know how to properly fix it.
    // See https://github.com/facebook/docusaurus/issues/7241
    <span className={clsx(className, styles.link)} title={title}>
      {label}
    </span>
  );
}

function BreadcrumbsItem({
  children,
  active,
  index,
  addMicrodata,
}: {
  children: ReactNode;
  active?: boolean;
  index: number;
  addMicrodata: boolean;
}): JSX.Element {
  return (
    <li
      {...(addMicrodata && {
        itemScope: true,
        itemProp: 'itemListElement',
        itemType: 'https://schema.org/ListItem',
      })}
      className={clsx('breadcrumbs__item', {
        'breadcrumbs__item--active': active,
        [styles.itemActive]: active,
      })}>
      {children}
      <meta itemProp="position" content={String(index + 1)} />
    </li>
  );
}

export default function DocBreadcrumbs(): JSX.Element | null {
  const breadcrumbs = useSidebarBreadcrumbs();
  const homePageRoute = useHomePageRoute();
  const listRef = useRef<HTMLUListElement>(null);
  // Directory labels stay whole, so a very deep trail can be wider than the
  // article column. Pin the current title in view instead of clipping it.
  const [pinEnd, setPinEnd] = useState(false);
  const widthRef = useRef(-1);
  // The sidebar hook returns a new array every render. Key the trail by value.
  const breadcrumbKey =
    breadcrumbs?.map(item => `${item.label}\n${item.href ?? ''}`).join('\n') ??
    '';

  useLayoutEffect(() => {
    setPinEnd(false);
    widthRef.current = -1;
  }, [breadcrumbKey]);

  useLayoutEffect(() => {
    const ul = listRef.current;
    if (!ul) {
      return undefined;
    }

    const overflows = () => ul.scrollWidth > ul.clientWidth + 1;

    if (pinEnd) {
      ul.scrollLeft = ul.scrollWidth;
    } else if (overflows()) {
      setPinEnd(true);
    }

    const observer = new ResizeObserver(() => {
      const width = ul.clientWidth;
      if (width === widthRef.current) {
        return;
      }
      widthRef.current = width;
      if (pinEnd) {
        setPinEnd(false);
        return;
      }
      setPinEnd(overflows());
    });
    widthRef.current = ul.clientWidth;
    observer.observe(ul);
    return () => observer.disconnect();
  }, [pinEnd, breadcrumbKey]);

  if (!breadcrumbs) {
    return null;
  }

  return (
    <nav
      className={clsx(
        ThemeClassNames.docs.docBreadcrumbs,
        styles.breadcrumbsContainer,
      )}
      aria-label={translate({
        id: 'theme.docs.breadcrumbs.navAriaLabel',
        message: 'Breadcrumbs',
        description: 'The ARIA label for the breadcrumbs',
      })}>
      <ul
        ref={listRef}
        className={clsx(
          'breadcrumbs',
          styles.breadcrumbs,
          pinEnd && styles.pinEnd,
        )}
        itemScope
        itemType="https://schema.org/BreadcrumbList">
        {homePageRoute && <HomeBreadcrumbItem />}
        {breadcrumbs.map((item, idx) => {
          const isLast = idx === breadcrumbs.length - 1;
          const href =
            item.type === 'category' && item.linkUnlisted
              ? undefined
              : item.href;
          return (
            <BreadcrumbsItem
              key={idx}
              active={isLast}
              index={idx}
              addMicrodata={!!href}>
              <BreadcrumbsItemLink
                href={href}
                isLast={isLast}
                draft={item.customProps?.draft === true}>
                {item.label}
              </BreadcrumbsItemLink>
            </BreadcrumbsItem>
          );
        })}
      </ul>
    </nav>
  );
}
