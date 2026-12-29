import React from 'react';
import clsx from 'clsx';
import {NavbarSecondaryMenuFiller, ThemeClassNames} from '@docusaurus/theme-common';
import {useNavbarMobileSidebar} from '@docusaurus/theme-common/internal';
import {
  DocsSidebarProvider,
  useDocsSidebar,
} from '@docusaurus/plugin-content-docs/client';
import DocSidebarItems from '@theme/DocSidebarItems';
import type {Props} from '@theme/DocSidebar/Mobile';
import {getColumnBySidebarId} from '@site/src/columns';
import {ColumnSidebarStatusHeader} from '@site/src/components/ColumnWritingNotice';
import styles from '../../ColumnSidebar/styles.module.css';

type SidebarItem = {
  type: string;
  href?: string;
};

function DocSidebarMobileSecondaryMenu({
  sidebar,
  path,
  sidebarName,
}: Props & {sidebarName?: string}): JSX.Element {
  const mobileSidebar = useNavbarMobileSidebar();
  const column = getColumnBySidebarId(sidebarName);
  const list = (
    <DocsSidebarProvider name={sidebarName} items={sidebar}>
      <ul className={clsx(ThemeClassNames.docs.docSidebarMenu, 'menu__list')}>
        <DocSidebarItems
          items={sidebar}
          activePath={path}
          onItemClick={(item: SidebarItem) => {
            if (item.type === 'category' && item.href) {
              mobileSidebar.toggle();
            }
            if (item.type === 'link') {
              mobileSidebar.toggle();
            }
          }}
          level={1}
        />
      </ul>
    </DocsSidebarProvider>
  );

  if (!column) {
    return list;
  }

  return (
    <div className={styles.mobileFrame}>
      {column.writingStatus && (
        <ColumnSidebarStatusHeader
          column={column}
          onNavigate={() => mobileSidebar.toggle()}
        />
      )}
      {list}
    </div>
  );
}

export default function DocSidebarMobile(props: Props): JSX.Element {
  const current = useDocsSidebar();
  return (
    <NavbarSecondaryMenuFiller
      component={DocSidebarMobileSecondaryMenu}
      props={{
        ...props,
        sidebarName: current?.name,
      }}
    />
  );
}
