import React from 'react';
import Head from '@docusaurus/Head';
import OriginalMetadata from '@theme-original/BlogPostPage/Metadata';
import {useBlogPost} from '@docusaurus/plugin-content-blog/client';
import {
  resolveDocDates,
  useArticleGitDate,
} from '@site/src/components/ArticleDate';

const SITE_URL = 'https://johng.cn';

function normalizePermalink(permalink: string): string {
  return permalink.length > 1 && permalink.endsWith('/')
    ? permalink.slice(0, -1)
    : permalink;
}

export default function BlogPostPageMetadataWrapper(): JSX.Element {
  const {metadata} = useBlogPost();
  const git = useArticleGitDate(metadata.source);
  const dates = resolveDocDates(git, metadata.frontMatter);
  const permalink = normalizePermalink(metadata.permalink);
  const markdownUrl = `${SITE_URL}${permalink}.md`;

  return (
    <>
      <OriginalMetadata />
      <Head>
        <link
          rel="alternate"
          type="text/markdown"
          href={markdownUrl}
          title={`${metadata.title} (Markdown)`}
        />
        {dates.updated && (
          <meta property="article:modified_time" content={dates.updated} />
        )}
      </Head>
    </>
  );
}
