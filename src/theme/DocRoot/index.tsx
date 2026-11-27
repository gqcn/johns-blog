import React, {useEffect} from 'react';
import clsx from 'clsx';
import {HtmlClassNameProvider, ThemeClassNames} from '@docusaurus/theme-common';
import {useLocation} from '@docusaurus/router';
import {
  DocsSidebarProvider,
  useDocRootMetadata,
  useDocsVersion,
} from '@docusaurus/plugin-content-docs/client';
import DocRootLayout from '@theme/DocRoot/Layout';
import NotFoundContent from '@theme/NotFound/Content';
import type {Props} from '@theme/DocRoot';
import {thousandGpuSidebarId} from '@site/src/thousandGpuColumn';
import {
  collectColumnPermalinks,
  setThousandGpuColumnPermalinks,
  useThousandGpuColumnMode,
  type ColumnSidebarItem,
} from '@site/src/thousandGpuColumnMode';

export default function DocRoot(props: Props): JSX.Element {
  const currentDocRouteMetadata = useDocRootMetadata(props);
  const version = useDocsVersion();
  const {pathname} = useLocation();
  const columnMode = useThousandGpuColumnMode();
  const columnItems = version.docsSidebars?.[thousandGpuSidebarId] as
    | ColumnSidebarItem[]
    | undefined;
  const onColumnPage = columnItems
    ? collectColumnPermalinks(columnItems).includes(pathname)
    : false;
  const showColumn = columnMode && onColumnPage;

  useEffect(() => {
    if (!columnItems) {
      return;
    }
    setThousandGpuColumnPermalinks(collectColumnPermalinks(columnItems));
  }, [columnItems]);

  if (!currentDocRouteMetadata) {
    return <NotFoundContent />;
  }

  const {docElement, sidebarName, sidebarItems} = currentDocRouteMetadata;
  return (
    <HtmlClassNameProvider className={clsx(ThemeClassNames.page.docsDocPage)}>
      <DocsSidebarProvider
        name={showColumn ? thousandGpuSidebarId : sidebarName}
        items={showColumn ? columnItems : sidebarItems}>
        <DocRootLayout>{docElement}</DocRootLayout>
      </DocsSidebarProvider>
    </HtmlClassNameProvider>
  );
}
