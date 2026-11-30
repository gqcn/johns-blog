import React from 'react';
import clsx from 'clsx';
import {HtmlClassNameProvider, ThemeClassNames} from '@docusaurus/theme-common';
import {useLocation} from '@docusaurus/router';
import useIsBrowser from '@docusaurus/useIsBrowser';
import {
  DocsSidebarProvider,
  useDocRootMetadata,
  useDocsVersion,
} from '@docusaurus/plugin-content-docs/client';
import DocRootLayout from '@theme/DocRoot/Layout';
import NotFoundContent from '@theme/NotFound/Content';
import type {Props} from '@theme/DocRoot';
import {
  getRequestedSidebarId,
  sidebarContainsPath,
  type SidebarTreeItem,
} from '@site/src/sidebarContext';

export default function DocRoot(props: Props): JSX.Element {
  const currentDocRouteMetadata = useDocRootMetadata(props);
  const version = useDocsVersion();
  const {pathname, search} = useLocation();
  const isBrowser = useIsBrowser();

  if (!currentDocRouteMetadata) {
    return <NotFoundContent />;
  }

  const {docElement, sidebarName, sidebarItems} = currentDocRouteMetadata;
  let effectiveSidebarName = sidebarName;
  let effectiveSidebarItems = sidebarItems;

  if (isBrowser) {
    const requestedSidebar = getRequestedSidebarId(search);
    if (requestedSidebar && requestedSidebar !== sidebarName) {
      const candidateItems = version.docsSidebars?.[requestedSidebar];
      if (
        candidateItems &&
        sidebarContainsPath(candidateItems as SidebarTreeItem[], pathname)
      ) {
        effectiveSidebarName = requestedSidebar;
        effectiveSidebarItems = candidateItems;
      }
    }
  }

  return (
    <HtmlClassNameProvider className={clsx(ThemeClassNames.page.docsDocPage)}>
      <DocsSidebarProvider
        name={effectiveSidebarName}
        items={effectiveSidebarItems}>
        <DocRootLayout>{docElement}</DocRootLayout>
      </DocsSidebarProvider>
    </HtmlClassNameProvider>
  );
}
