import React from 'react';
import OriginalHeader from '@theme-original/BlogPostItem/Header';
import {useBlogPost} from '@docusaurus/plugin-content-blog/client';
import CopyMarkdownButton from '@site/src/components/CopyMarkdownButton';

import styles from './styles.module.css';

export default function BlogPostItemHeaderWrapper(): JSX.Element {
  const {metadata, isBlogPostPage} = useBlogPost();

  return (
    <>
      <OriginalHeader />
      {isBlogPostPage && (
        <div className={styles.actionsRow}>
          <CopyMarkdownButton
            permalink={metadata.permalink}
            title={metadata.title}
          />
        </div>
      )}
    </>
  );
}
