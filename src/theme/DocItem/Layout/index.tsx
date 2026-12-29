import React from 'react';
import clsx from 'clsx';
import Head from '@docusaurus/Head';
import {useWindowSize} from '@docusaurus/theme-common';
import {useDoc} from '@docusaurus/plugin-content-docs/client';
import DocItemPaginator from '@theme/DocItem/Paginator';
import DocVersionBanner from '@theme/DocVersionBanner';
import DocVersionBadge from '@theme/DocVersionBadge';
import DocItemFooter from '@theme/DocItem/Footer';
import DocItemTOCMobile from '@theme/DocItem/TOC/Mobile';
import DocItemTOCDesktop from '@theme/DocItem/TOC/Desktop';
import DocItemContent from '@theme/DocItem/Content';
import DocBreadcrumbs from '@theme/DocBreadcrumbs';
import ContentVisibility from '@theme/ContentVisibility';
import type {Props} from '@theme/DocItem/Layout';
import StructuredData from '@site/src/components/StructuredData';
import ColumnGeoButton from '@site/src/components/ColumnGeoButton';
import {useDocColumnGeo} from '@site/src/components/ColumnGeoButton/useColumnGeo';
import {
  resolveDocDates,
  useIsCategoryListPage,
} from '@site/src/components/ArticleDate';
import {ColumnWritingBanner} from '@site/src/components/ColumnWritingNotice';
import {findColumnForDoc} from '@site/src/columns';
import {
  DesktopTOCPanel,
  DesktopTOCReopenButton,
  tocColClassName,
  useDesktopTocCollapsed,
} from '../../TOC/DesktopCollapse';

import styles from './styles.module.css';

const SITE_URL = 'https://johng.cn';
const AUTHOR = {
  '@type': 'Person',
  name: 'John Guo',
  url: `${SITE_URL}/aboutme`,
};

function normalizePermalink(permalink: string): string {
  return permalink.length > 1 && permalink.endsWith('/')
    ? permalink.slice(0, -1)
    : permalink;
}

function normalizeKeywords(raw: unknown): string[] {
  if (!raw) {
    return [];
  }
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function extractArticleSection(source: string): string {
  const rel = source.replace(/^@site\/docs\/docs\//, '');
  const firstSegment = rel.split('/')[0] || '';
  return firstSegment.replace(/^\d+\s*[-_.\s]\s*/, '').trim() || '技术文档';
}

function DocSeoHead(): JSX.Element {
  const {metadata, frontMatter} = useDoc();
  const isCategoryList = useIsCategoryListPage(metadata.source);
  const columnGeo = useDocColumnGeo(metadata.source, metadata.permalink);

  const isHidden = metadata.source.startsWith('@site/docs/hidden/');
  if (isHidden) {
    return (
      <Head>
        <meta name="robots" content="noindex, nofollow, noarchive" />
      </Head>
    );
  }

  const permalink = normalizePermalink(metadata.permalink);
  const canonicalUrl = `${SITE_URL}${permalink}`;
  const markdownUrl = `${canonicalUrl}.md`;
  const columnLlmsUrl = columnGeo
    ? `${SITE_URL}${columnGeo.nearest.llmsPath}`
    : null;
  const dates = resolveDocDates(frontMatter);
  const section = extractArticleSection(metadata.source);
  const keywords = normalizeKeywords(frontMatter.keywords);
  const matchedColumn = findColumnForDoc(metadata.id, permalink);

  if (isCategoryList) {
    return (
      <Head>
        <link
          rel="alternate"
          type="text/markdown"
          href={markdownUrl}
          title={`${metadata.title} (Markdown)`}
        />
        {columnLlmsUrl && columnGeo && (
          <link
            rel="alternate"
            type="text/plain"
            href={columnLlmsUrl}
            title={`${columnGeo.nearest.title} (LLMs Index)`}
          />
        )}
      </Head>
    );
  }

  const structuredData: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: metadata.title,
    description: metadata.description || frontMatter.description || metadata.title,
    url: canonicalUrl,
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': canonicalUrl,
    },
    author: AUTHOR,
    publisher: AUTHOR,
    inLanguage: 'zh-CN',
    articleSection: section,
  };

  if (dates.published) {
    structuredData.datePublished = dates.published;
  }
  if (dates.updated) {
    structuredData.dateModified = dates.updated;
  }
  if (keywords.length > 0) {
    structuredData.keywords = keywords;
  }
  if (matchedColumn) {
    structuredData.isPartOf = {
      '@type': 'CreativeWorkSeries',
      name: matchedColumn.seriesName,
      url: `${SITE_URL}${matchedColumn.homePath}`,
    };
  }

  return (
    <>
      <Head>
        <link
          rel="alternate"
          type="text/markdown"
          href={markdownUrl}
          title={`${metadata.title} (Markdown)`}
        />
        {columnLlmsUrl && columnGeo && (
          <link
            rel="alternate"
            type="text/plain"
            href={columnLlmsUrl}
            title={`${columnGeo.nearest.title} (LLMs Index)`}
          />
        )}
        <meta property="og:type" content="article" />
        <meta property="article:section" content={section} />
        {dates.published && (
          <meta property="article:published_time" content={dates.published} />
        )}
        {dates.updated && (
          <meta property="article:modified_time" content={dates.updated} />
        )}
      </Head>
      <StructuredData data={structuredData} />
    </>
  );
}

function useDocTOC() {
  const {frontMatter, toc} = useDoc();
  const windowSize = useWindowSize();

  const hidden = frontMatter.hide_table_of_contents;
  const canRender = !hidden && toc.length > 0;

  const mobile = canRender ? <DocItemTOCMobile /> : undefined;

  const desktop =
    canRender && (windowSize === 'desktop' || windowSize === 'ssr') ? (
      <DocItemTOCDesktop />
    ) : undefined;

  return {
    canRender,
    mobile,
    desktop,
  };
}

export default function DocItemLayout({children}: Props): JSX.Element {
  const docTOC = useDocTOC();
  const {metadata} = useDoc();
  const isCategoryList = useIsCategoryListPage(metadata.source);
  const isHidden = metadata.source.startsWith('@site/docs/hidden/');
  const normalizedPermalink = normalizePermalink(metadata.permalink);
  const matchedColumn = !isHidden
    ? findColumnForDoc(metadata.id, normalizedPermalink)
    : undefined;
  const isColumnHome = Boolean(
    matchedColumn && normalizedPermalink === matchedColumn.homePath,
  );
  const {collapsed, collapse, expand} = useDesktopTocCollapsed();
  const showDesktopToc = Boolean(docTOC.desktop) && !collapsed;
  const tocCollapsed = docTOC.canRender && collapsed;

  return (
    <div className={clsx('row', styles.docItemRow)}>
      <DocSeoHead />
      <div
        className={clsx(
          'col',
          docTOC.canRender && !collapsed && styles.docItemCol,
          tocCollapsed && styles.docItemColFull,
        )}>
        {tocCollapsed && <DesktopTOCReopenButton onExpand={expand} />}
        <ContentVisibility metadata={metadata} />
        <DocVersionBanner />
        <div className={styles.docItemContainer}>
          <article>
            {isCategoryList && !isHidden ? (
              <div className={styles.categoryTopBar}>
                <DocBreadcrumbs />
                <ColumnGeoButton
                  source={metadata.source}
                  permalink={metadata.permalink}
                  variant="pill"
                />
              </div>
            ) : (
              <DocBreadcrumbs />
            )}
            <DocVersionBadge />
            {matchedColumn?.writingStatus && (
              <ColumnWritingBanner
                column={matchedColumn}
                isColumnHome={isColumnHome}
              />
            )}
            {docTOC.mobile}
            <DocItemContent>{children}</DocItemContent>
            <DocItemFooter />
          </article>
          <DocItemPaginator />
        </div>
      </div>
      {showDesktopToc && (
        <div className={clsx('col col--3', tocColClassName, styles.docTocCol)}>
          <DesktopTOCPanel onCollapse={collapse}>
            {docTOC.desktop}
          </DesktopTOCPanel>
        </div>
      )}
    </div>
  );
}
