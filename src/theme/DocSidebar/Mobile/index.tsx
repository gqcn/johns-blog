import React from 'react';
import clsx from 'clsx';
import {NavbarSecondaryMenuFiller, ThemeClassNames} from '@docusaurus/theme-common';
import {useNavbarMobileSidebar} from '@docusaurus/theme-common/internal';
import {useDocsSidebar} from '@docusaurus/plugin-content-docs/client';
import DocSidebarItems from '@theme/DocSidebarItems';
import type {Props} from '@theme/DocSidebar/Mobile';
import {thousandGpuSidebarId} from '@site/src/thousandGpuColumn';
import styles from '../../ColumnSidebar/styles.module.css';

type SidebarItem = {
  type: string;
  href?: string;
};

function DocSidebarMobileSecondaryMenu({
  sidebar,
  path,
  isColumn,
}: Props & {isColumn: boolean}): JSX.Element {
  const mobileSidebar = useNavbarMobileSidebar();
  const list = (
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
  );

  if (!isColumn) {
    return list;
  }

  return <div className={styles.mobileFrame}>{list}</div>;
}

export default function DocSidebarMobile(props: Props): JSX.Element {
  const current = useDocsSidebar();
  return (
    <NavbarSecondaryMenuFiller
      component={DocSidebarMobileSecondaryMenu}
      props={{
        ...props,
        isColumn: current?.name === thousandGpuSidebarId,
      }}
    />
  );
}
