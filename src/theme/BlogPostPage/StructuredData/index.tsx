import React from 'react';
import Head from '@docusaurus/Head';
import {
  useBlogPost,
  useBlogPostStructuredData,
} from '@docusaurus/plugin-content-blog/client';
import {
  resolveDocDates,
  useArticleGitDate,
} from '@site/src/components/ArticleDate';

const SITE_URL = 'https://johng.cn';
const DEFAULT_AUTHOR = {
  '@type': 'Person',
  name: 'John Guo',
  url: `${SITE_URL}/aboutme`,
};

export default function BlogPostStructuredData(): JSX.Element {
  const {metadata} = useBlogPost();
  const git = useArticleGitDate(metadata.source);
  const dates = resolveDocDates(git, metadata.frontMatter);
  const baseData = useBlogPostStructuredData() as Record<string, unknown>;

  const hasAuthor =
    Array.isArray(baseData.author) && baseData.author.length > 0;

  const enhancedData: Record<string, unknown> = {
    ...baseData,
    inLanguage: 'zh-CN',
    author: hasAuthor ? baseData.author : DEFAULT_AUTHOR,
    publisher: DEFAULT_AUTHOR,
    ...(dates.updated ? {dateModified: dates.updated} : {}),
  };

  return (
    <Head>
      <script type="application/ld+json">{JSON.stringify(enhancedData)}</script>
    </Head>
  );
}
