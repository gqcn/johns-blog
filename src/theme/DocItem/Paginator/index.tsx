import {
  useActiveDocContext,
  useDoc,
  useDocsSidebar,
} from '@docusaurus/plugin-content-docs/client';
import {useLocation} from '@docusaurus/router';
import Comments from '@site/src/components/Comments';
import {
  sidebarNeighbors,
  useSidebarHrefDecorator,
  type SidebarNeighbor,
  type SidebarTreeItem,
} from '@site/src/sidebarContext';
import DocPaginator from '@theme/DocPaginator';

function decorateNeighbor(
  neighbor: SidebarNeighbor | undefined,
  decorateHref: (href: string | undefined) => string | undefined,
): SidebarNeighbor | undefined {
  if (!neighbor) {
    return undefined;
  }
  const permalink = decorateHref(neighbor.permalink) ?? neighbor.permalink;
  return permalink === neighbor.permalink ? neighbor : {...neighbor, permalink};
}

export default function PaginatorWrapper(): JSX.Element {
  const {metadata} = useDoc();
  const {activeDoc} = useActiveDocContext(undefined);
  const sidebar = useDocsSidebar();
  const {pathname} = useLocation();
  const decorateHref = useSidebarHrefDecorator();
  const {comments = true} = metadata.frontMatter;

  const isOverriddenSidebar =
    Boolean(sidebar) && sidebar?.name !== activeDoc?.sidebar;
  const overriddenNav =
    isOverriddenSidebar && sidebar
      ? sidebarNeighbors(sidebar.items as SidebarTreeItem[], pathname)
      : null;

  const previous = decorateNeighbor(
    overriddenNav ? overriddenNav.previous : metadata.previous,
    decorateHref,
  );
  const next = decorateNeighbor(
    overriddenNav ? overriddenNav.next : metadata.next,
    decorateHref,
  );

  return (
    <>
      <DocPaginator previous={previous} next={next} />
      {comments && <Comments />}
    </>
  );
}
