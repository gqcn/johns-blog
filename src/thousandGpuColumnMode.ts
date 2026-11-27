import {useSyncExternalStore} from 'react';
import {thousandGpuHomePath} from './thousandGpuColumn';

/**
 * In-memory only. A refresh starts outside the column, so opening a column
 * article from AI技术, search, or a new visit keeps the full site sidebar.
 * The navbar item turns this on; leaving the column's pages turns it off.
 */
let columnMode = false;
const listeners = new Set<() => void>();
let columnPermalinks = new Set<string>();

export type ColumnSidebarItem = {
  type: string;
  href?: string;
  label?: string;
  unlisted?: boolean;
  linkUnlisted?: boolean;
  items?: ColumnSidebarItem[];
};

function emit(): void {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useThousandGpuColumnMode(): boolean {
  return useSyncExternalStore(subscribe, () => columnMode, () => false);
}

export function enterThousandGpuColumn(): void {
  if (columnMode) {
    return;
  }
  columnMode = true;
  emit();
}

export function leaveThousandGpuColumn(): void {
  if (!columnMode) {
    return;
  }
  columnMode = false;
  emit();
}

export function setThousandGpuColumnPermalinks(permalinks: readonly string[]): void {
  if (
    permalinks.length === columnPermalinks.size &&
    permalinks.every((permalink) => columnPermalinks.has(permalink))
  ) {
    return;
  }
  columnPermalinks = new Set(permalinks);
  emit();
}

export function collectColumnPermalinks(
  items: readonly ColumnSidebarItem[],
): string[] {
  const permalinks: string[] = [];
  items.forEach((item) => {
    if (item.href && !item.unlisted && !item.linkUnlisted) {
      permalinks.push(item.href);
    }
    if (item.items) {
      permalinks.push(...collectColumnPermalinks(item.items));
    }
  });
  return permalinks;
}

export function isThousandGpuColumnPath(pathname: string): boolean {
  if (columnPermalinks.size > 0) {
    return columnPermalinks.has(pathname);
  }
  return (
    pathname === thousandGpuHomePath ||
    pathname.startsWith('/ai/thousand-gpu-cluster/')
  );
}

export type ColumnNeighbor = {
  title: string;
  permalink: string;
};

/** Previous and next page inside the column sidebar. Null when the path is outside it. */
export function columnNeighbors(
  items: readonly ColumnSidebarItem[],
  pathname: string,
): {previous?: ColumnNeighbor; next?: ColumnNeighbor} | null {
  const links: ColumnNeighbor[] = [];
  const visit = (list: readonly ColumnSidebarItem[]) => {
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
  const index = links.findIndex((link) => link.permalink === pathname);
  if (index < 0) {
    return null;
  }
  return {
    previous: links[index - 1],
    next: links[index + 1],
  };
}
