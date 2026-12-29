import React, {type ComponentProps} from 'react';
import {useDocsSidebar} from '@docusaurus/plugin-content-docs/client';
import Content from '@theme-original/DocSidebar/Desktop/Content';
import {getColumnBySidebarId} from '@site/src/columns';
import {ColumnSidebarStatusHeader} from '@site/src/components/ColumnWritingNotice';
import styles from '../../../ColumnSidebar/styles.module.css';

type Props = ComponentProps<typeof Content>;

export default function DocSidebarDesktopContent(props: Props): JSX.Element {
  const sidebar = useDocsSidebar();
  const column = getColumnBySidebarId(sidebar?.name);
  if (!column) {
    return <Content {...props} />;
  }

  return (
    <div className={styles.frame}>
      {column.writingStatus && <ColumnSidebarStatusHeader column={column} />}
      <Content {...props} />
    </div>
  );
}
