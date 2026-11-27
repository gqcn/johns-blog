import {useDoc, useDocsSidebar} from '@docusaurus/plugin-content-docs/client';
import {useLocation} from '@docusaurus/router';
import Comments from '@site/src/components/Comments';
import {thousandGpuSidebarId} from '@site/src/thousandGpuColumn';
import {
  columnNeighbors,
  type ColumnSidebarItem,
} from '@site/src/thousandGpuColumnMode';
import DocPaginator from '@theme/DocPaginator';

export default function PaginatorWrapper(): JSX.Element {
  const {metadata} = useDoc();
  const sidebar = useDocsSidebar();
  const {pathname} = useLocation();
  const {comments = true} = metadata.frontMatter;
  const columnNav =
    sidebar?.name === thousandGpuSidebarId
      ? columnNeighbors(sidebar.items as ColumnSidebarItem[], pathname)
      : null;

  return (
    <>
      <DocPaginator
        previous={columnNav ? columnNav.previous : metadata.previous}
        next={columnNav ? columnNav.next : metadata.next}
      />
      {comments && <Comments />}
    </>
  );
}
