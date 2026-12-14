/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import React from 'react';
import clsx from 'clsx';
import {translate} from '@docusaurus/Translate';
import {usePluralForm} from '@docusaurus/theme-common';
import {useDateTimeFormat} from '@docusaurus/theme-common/internal';
import {useBlogPost} from '@docusaurus/plugin-content-blog/client';
import type {Props} from '@theme/BlogPostItem/Header/Info';
import ArticleDate, {resolveDocDates} from '@site/src/components/ArticleDate';
import CopyMarkdownButton from '@site/src/components/CopyMarkdownButton';

import styles from './styles.module.css';

// Very simple pluralization: probably good enough for now
function useReadingTimePlural() {
  const {selectMessage} = usePluralForm();
  return (readingTimeFloat: number) => {
    const readingTime = Math.ceil(readingTimeFloat);
    return selectMessage(
      readingTime,
      translate(
        {
          id: 'theme.blog.post.readingTime.plurals',
          description:
            'Pluralized label for "{readingTime} min read". Use as much plural forms (separated by "|") as your language support (see https://www.unicode.org/cldr/cldr-aux/charts/34/supplemental/language_plural_rules.html)',
          message: 'One min read|{readingTime} min read',
        },
        {readingTime},
      ),
    );
  };
}

function ReadingTime({readingTime}: {readingTime: number}) {
  const readingTimePlural = useReadingTimePlural();
  return <>{readingTimePlural(readingTime)}</>;
}

function DateTime({
  date,
  formattedDate,
}: {
  date: string;
  formattedDate: string;
}) {
  return <time dateTime={date}>{formattedDate}</time>;
}

function Spacer() {
  return <>{' · '}</>;
}

export default function BlogPostItemHeaderInfo({
  className,
}: Props): JSX.Element {
  const {metadata, isBlogPostPage} = useBlogPost();
  const {date, readingTime, permalink, title, frontMatter} = metadata;
  const resolvedDates = resolveDocDates(frontMatter, date);

  const dateTimeFormat = useDateTimeFormat({
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

  const formatDate = (blogDate: string) =>
    dateTimeFormat.format(new Date(blogDate));

  const publishedDay =
    resolvedDates.published ??
    (typeof date === 'string' ? date.slice(0, 10) : undefined);
  const showUpdated =
    isBlogPostPage &&
    Boolean(resolvedDates.updated) &&
    Boolean(publishedDay) &&
    resolvedDates.updated !== publishedDay;

  return (
    <div
      className={clsx(
        styles.container,
        isBlogPostPage && styles.post,
        'margin-vert--md',
        className,
      )}>
      <div className={styles.meta}>
        <DateTime date={date} formattedDate={formatDate(date)} />
        {showUpdated && resolvedDates.updated && (
          <>
            <Spacer />
            <span>
              更新于{' '}
              <time dateTime={resolvedDates.updated}>
                {formatDate(resolvedDates.updated)}
              </time>
            </span>
          </>
        )}
        {typeof readingTime !== 'undefined' && (
          <>
            <Spacer />
            <ReadingTime readingTime={readingTime} />
          </>
        )}
      </div>
      {isBlogPostPage && (
        <ArticleDate
          actions={
            <CopyMarkdownButton
              permalink={permalink}
              title={title}
              variant="inline-icon"
            />
          }
        />
      )}
    </div>
  );
}
