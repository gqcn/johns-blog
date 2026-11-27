import React, {type ComponentProps} from 'react';
import {useDocsSidebar} from '@docusaurus/plugin-content-docs/client';
import Content from '@theme-original/DocSidebar/Desktop/Content';
import {thousandGpuSidebarId} from '@site/src/thousandGpuColumn';
import styles from '../../../ColumnSidebar/styles.module.css';

type Props = ComponentProps<typeof Content>;

export default function DocSidebarDesktopContent(props: Props): JSX.Element {
  const sidebar = useDocsSidebar();
  if (sidebar?.name !== thousandGpuSidebarId) {
    return <Content {...props} />;
  }

  return (
    <div className={styles.frame}>
      <Content {...props} />
    </div>
  );
}
