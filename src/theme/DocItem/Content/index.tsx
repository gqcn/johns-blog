/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import React, {useMemo} from 'react';
import clsx from 'clsx';
import {ThemeClassNames} from '@docusaurus/theme-common';
import {
  filterDocCardListItems,
  useCurrentSidebarCategory,
  useDoc,
} from '@docusaurus/plugin-content-docs/client';
import type {PropSidebarItem} from '@docusaurus/plugin-content-docs';
import Heading from '@theme/Heading';
import MDXContent from '@theme/MDXContent';
import type {Props} from '@theme/DocItem/Content';
import {FolderOpen} from 'lucide-react';
import ArticleDate, {
  resolveDocDates,
  useIsCategoryListPage,
} from '@site/src/components/ArticleDate';
import CopyMarkdownButton from '@site/src/components/CopyMarkdownButton';
import ColumnGeoButton from '@site/src/components/ColumnGeoButton';
import {useDocColumnGeo} from '@site/src/components/ColumnGeoButton/useColumnGeo';
import {getSectionIcon, sectionIconForPath} from '@site/src/sectionIcons';

import styles from './styles.module.css';

function countLeafArticles(items: PropSidebarItem[]): number {
  let total = 0;
  for (const item of items) {
    if (item.type === 'link') {
      total += 1;
    } else if (item.type === 'category') {
      total += countLeafArticles(item.items);
    }
  }
  return total;
}

/**
 Title can be declared inside md content or declared through
 front matter and added manually. To make both cases consistent,
 the added title is added under the same div.markdown block
 See https://github.com/facebook/docusaurus/pull/4882#issuecomment-853021120

 We render a "synthetic title" if:
 - user doesn't ask to hide it with front matter
 - the markdown content does not already contain a top-level h1 heading
*/
function useSyntheticTitle(): string | null {
  const {metadata, frontMatter, contentTitle} = useDoc();
  const shouldRender =
    !frontMatter.hide_title && typeof contentTitle === 'undefined';
  if (!shouldRender) {
    return null;
  }
  return metadata.title;
}

function CategoryPageHeader(): JSX.Element {
  const {metadata} = useDoc();
  const category = useCurrentSidebarCategory();
  const columnGeo = useDocColumnGeo(metadata.source, metadata.permalink);

  const statsText = useMemo(() => {
    const visibleItems = filterDocCardListItems(category.items);
    const subCatCount = visibleItems.filter(
      (item) => item.type === 'category',
    ).length;
    const leafCount = countLeafArticles(visibleItems);
    const articleCount =
      columnGeo && columnGeo.nearest.docCount > 0
        ? columnGeo.nearest.docCount
        : leafCount;

    if (subCatCount >= 2 && articleCount > 0) {
      return `共 ${subCatCount} 个专题 · ${articleCount} 篇文章`;
    }
    if (articleCount > 0) {
      return `共 ${articleCount} 篇文章`;
    }
    if (visibleItems.length > 0) {
      return `共 ${visibleItems.length} 项内容`;
    }
    return '';
  }, [category.items, columnGeo]);

  const iconName = sectionIconForPath(metadata.permalink);
  const HeaderIcon = iconName ? getSectionIcon(iconName) : FolderOpen;

  return (
    <header className={styles.categoryHeader}>
      <div className={styles.categoryHeaderTop}>
        <div className={styles.categoryTitleGroup}>
          <span className={styles.categoryIconBox} aria-hidden="true">
            <HeaderIcon size={20} strokeWidth={1.85} />
          </span>
          <h1 className={styles.categoryTitle}>{metadata.title}</h1>
        </div>
        {statsText && <span className={styles.categoryStats}>{statsText}</span>}
      </div>
      {metadata.description && (
        <p className={styles.categoryDescription}>{metadata.description}</p>
      )}
    </header>
  );
}

function DocArticleDate(): JSX.Element | null {
  const {metadata, frontMatter} = useDoc();
  const isCategoryList = useIsCategoryListPage(metadata.source);
  if (isCategoryList) {
    return null;
  }
  const isHidden = metadata.source.startsWith('@site/docs/hidden/');
  const dates = resolveDocDates(frontMatter);
  const actions = !isHidden ? (
    <>
      <CopyMarkdownButton
        permalink={metadata.permalink}
        title={metadata.title}
        variant="inline-icon"
      />
      <ColumnGeoButton
        source={metadata.source}
        permalink={metadata.permalink}
        variant="inline-icon"
      />
    </>
  ) : undefined;
  if (!dates.updated && !actions) {
    return null;
  }
  return (
    <ArticleDate
      published={dates.published}
      updated={dates.updated}
      actions={actions}
    />
  );
}

export default function DocItemContent({children}: Props): JSX.Element {
  const {metadata} = useDoc();
  const syntheticTitle = useSyntheticTitle();
  const isCategoryList = useIsCategoryListPage(metadata.source);

  return (
    <div className={clsx(ThemeClassNames.docs.docMarkdown, 'markdown')}>
      {syntheticTitle && (
        <header>
          <Heading as="h1">{syntheticTitle}</Heading>
        </header>
      )}
      {!syntheticTitle && isCategoryList && <CategoryPageHeader />}
      <DocArticleDate />
      <MDXContent>{children}</MDXContent>
    </div>
  );
}
