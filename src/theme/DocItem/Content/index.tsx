/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import React from 'react';
import clsx from 'clsx';
import {ThemeClassNames} from '@docusaurus/theme-common';
import {useDoc} from '@docusaurus/plugin-content-docs/client';
import Heading from '@theme/Heading';
import MDXContent from '@theme/MDXContent';
import type {Props} from '@theme/DocItem/Content';
import ArticleDate, {
  resolveDocDates,
  useIsCategoryListPage,
} from '@site/src/components/ArticleDate';
import CopyMarkdownButton from '@site/src/components/CopyMarkdownButton';
import ColumnGeoButton from '@site/src/components/ColumnGeoButton';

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
  const syntheticTitle = useSyntheticTitle();
  return (
    <div className={clsx(ThemeClassNames.docs.docMarkdown, 'markdown')}>
      {syntheticTitle && (
        <header>
          <Heading as="h1">{syntheticTitle}</Heading>
        </header>
      )}
      <DocArticleDate />
      <MDXContent>{children}</MDXContent>
    </div>
  );
}
