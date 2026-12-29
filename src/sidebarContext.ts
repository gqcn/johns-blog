import {createContext, useCallback, useContext, useMemo} from 'react';
import ExecutionEnvironment from '@docusaurus/ExecutionEnvironment';
import isInternalUrl from '@docusaurus/isInternalUrl';
import {
  useActiveDocContext,
  useDocsData,
  type GlobalDoc,
} from '@docusaurus/plugin-content-docs/client';
import {useLocation} from '@docusaurus/router';
import {isSamePath} from '@docusaurus/theme-common/internal';
import {
  MAIN_SIDEBAR_QUERY_VALUE,
  SIDEBAR_PENDING_DATASET_KEY,
  SIDEBAR_QUERY_KEY,
  mainSidebarId,
} from './sidebarConstants';
import {SITE_COLUMNS} from './columns';

export {
  MAIN_SIDEBAR_QUERY_VALUE,
  SIDEBAR_PENDING_DATASET_KEY,
  SIDEBAR_QUERY_KEY,
  mainSidebarId,
};

function detectInitialClientQueryReady(): boolean {
  if (!ExecutionEnvironment.canUseDOM) {
    return false;
  }
  // Empty `#__docusaurus` means pure client render (dev mode, createRoot), so
  // query parameters can be applied on the very first render without hydration
  // mismatch. Populated `#__docusaurus` means SSR hydration (hydrateRoot),
  // which switches synchronously in Layout's useLayoutEffect before paint.
  const root = document.getElementById('__docusaurus');
  return Boolean(root) && !root.hasChildNodes();
}

let clientQueryReady = detectInitialClientQueryReady();

export const ClientQueryReadyContext = createContext<boolean>(false);

export function getInitialClientQueryReady(): boolean {
  return clientQueryReady;
}

export function markClientQueryReady(): void {
  clientQueryReady = true;
}

export function useClientQueryReady(): boolean {
  return useContext(ClientQueryReadyContext);
}

const SIDEBAR_ID_TO_QUERY_VALUE: Record<string, string> = {
  [mainSidebarId]: MAIN_SIDEBAR_QUERY_VALUE,
};

const QUERY_VALUE_TO_SIDEBAR_ID: Record<string, string> = {
  [MAIN_SIDEBAR_QUERY_VALUE]: mainSidebarId,
  [mainSidebarId]: mainSidebarId,
  ...Object.fromEntries(
    SITE_COLUMNS.map((col) => [col.sidebarId, col.sidebarId]),
  ),
};

export type SidebarTreeItem = {
  type: string;
  href?: string;
  label?: string;
  unlisted?: boolean;
  linkUnlisted?: boolean;
  items?: SidebarTreeItem[];
};

export type SidebarNeighbor = {
  title: string;
  permalink: string;
};

export function normalizeDocPath(pathname: string): string {
  const trimmed = pathname.trim();
  if (!trimmed) {
    return '/';
  }
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    decoded = trimmed;
  }
  const withoutTrailing =
    decoded.length > 1 && decoded.endsWith('/') ? decoded.slice(0, -1) : decoded;
  return withoutTrailing.toLowerCase();
}

export function queryValueToSidebarId(value: string | null): string | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim();
  if (!normalized) {
    return undefined;
  }
  return QUERY_VALUE_TO_SIDEBAR_ID[normalized];
}

export function getRequestedSidebarId(search: string): string | undefined {
  if (!search) {
    return undefined;
  }
  const params = new URLSearchParams(search);
  return queryValueToSidebarId(params.get(SIDEBAR_QUERY_KEY));
}

/**
 * Whether `doc` is reachable inside `sidebarId`.
 * Column docs default to their column sidebar (e.g. `thousandGpuSidebar`),
 * while also belonging to `mainSidebar` (all docs under `docs/`).
 */
export function docBelongsToSidebar(
  doc: Pick<GlobalDoc, 'id' | 'sidebar'>,
  sidebarId: string,
): boolean {
  if (doc.sidebar === sidebarId) {
    return true;
  }
  if (sidebarId === mainSidebarId && doc.id.startsWith('docs/')) {
    return true;
  }
  for (const col of SITE_COLUMNS) {
    if (
      sidebarId === col.sidebarId &&
      doc.id.startsWith(col.docIdPrefix)
    ) {
      return true;
    }
  }
  return false;
}

export function sidebarContainsPath(
  items: readonly SidebarTreeItem[] | undefined,
  pathname: string,
): boolean {
  if (!items) {
    return false;
  }
  for (const item of items) {
    if (
      item.href &&
      !item.unlisted &&
      !item.linkUnlisted &&
      isSamePath(item.href, pathname)
    ) {
      return true;
    }
    if (item.items && sidebarContainsPath(item.items, pathname)) {
      return true;
    }
  }
  return false;
}

export function sidebarNeighbors(
  items: readonly SidebarTreeItem[],
  pathname: string,
): {previous?: SidebarNeighbor; next?: SidebarNeighbor} | null {
  const links: SidebarNeighbor[] = [];
  const visit = (list: readonly SidebarTreeItem[]) => {
    list.forEach((item) => {
      if (item.type === 'category') {
        if (item.href && !item.linkUnlisted && item.label) {
          links.push({title: item.label, permalink: item.href});
        }
        if (item.items) {
          visit(item.items);
        }
        return;
      }
      if (item.href && !item.unlisted && item.label) {
        links.push({title: item.label, permalink: item.href});
      }
    });
  };
  visit(items);
  const index = links.findIndex((link) => isSamePath(link.permalink, pathname));
  if (index < 0) {
    return null;
  }
  return {
    previous: links[index - 1],
    next: links[index + 1],
  };
}

function splitUrl(href: string): {pathname: string; search: string; hash: string} {
  const hashIndex = href.indexOf('#');
  const hash = hashIndex >= 0 ? href.slice(hashIndex) : '';
  const beforeHash = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const queryIndex = beforeHash.indexOf('?');
  const search = queryIndex >= 0 ? beforeHash.slice(queryIndex) : '';
  const pathname = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  return {pathname, search, hash};
}

/**
 * Append `?sidebar=main` when an internal link rendered inside a normal section
 * (`mainSidebar`) points to a doc whose default sidebar is a dedicated column
 * sidebar. Column pages always keep clean URLs without query parameters.
 */
export function decorateHrefForSidebar(
  href: string | undefined,
  currentSidebarId: string | undefined,
  docsByPath: ReadonlyMap<string, GlobalDoc>,
): string | undefined {
  if (
    !href ||
    !currentSidebarId ||
    href.startsWith('#') ||
    !isInternalUrl(href)
  ) {
    return href;
  }
  const queryValue = SIDEBAR_ID_TO_QUERY_VALUE[currentSidebarId];
  if (!queryValue) {
    return href;
  }
  const {pathname, search, hash} = splitUrl(href);
  if (!pathname) {
    return href;
  }
  const targetDoc = docsByPath.get(normalizeDocPath(pathname));
  if (!targetDoc) {
    return href;
  }
  if (
    targetDoc.sidebar === currentSidebarId ||
    !docBelongsToSidebar(targetDoc, currentSidebarId)
  ) {
    return href;
  }
  const params = new URLSearchParams(search);
  if (params.has(SIDEBAR_QUERY_KEY)) {
    return href;
  }
  params.set(SIDEBAR_QUERY_KEY, queryValue);
  return `${pathname}?${params.toString()}${hash}`;
}

/**
 * Effective sidebar ID for the currently active doc page.
 * Safe to call anywhere in the React tree (Navbar, DocRoot, Blog, Pages, MindMap).
 * Defers reading `location.search` during SSR hydration until `clientQueryReady`
 * flips synchronously in `Layout`'s `useLayoutEffect`, keeping hydration clean
 * while avoiding any post-paint sidebar flash.
 */
export function useEffectiveSidebarName(): string | undefined {
  const {activeDoc} = useActiveDocContext(undefined);
  const {search} = useLocation();
  const clientQueryReady = useClientQueryReady();

  if (!activeDoc) {
    return undefined;
  }
  if (!clientQueryReady) {
    return activeDoc.sidebar;
  }
  const requested = getRequestedSidebarId(search);
  if (requested && docBelongsToSidebar(activeDoc, requested)) {
    return requested;
  }
  return activeDoc.sidebar;
}

export function useDocsByPath(): ReadonlyMap<string, GlobalDoc> {
  const docsData = useDocsData(undefined);
  return useMemo(() => {
    const map = new Map<string, GlobalDoc>();
    docsData.versions.forEach((version) => {
      version.docs.forEach((doc) => {
        map.set(normalizeDocPath(doc.path), doc);
      });
    });
    return map;
  }, [docsData]);
}

export function useSidebarHrefDecorator(): (
  href: string | undefined,
) => string | undefined {
  const currentSidebar = useEffectiveSidebarName();
  const docsByPath = useDocsByPath();
  return useCallback(
    (href: string | undefined) =>
      decorateHrefForSidebar(href, currentSidebar, docsByPath),
    [currentSidebar, docsByPath],
  );
}

export function useSidebarAwareHref(href: string | undefined): string | undefined {
  const decorateHref = useSidebarHrefDecorator();
  return decorateHref(href);
}
