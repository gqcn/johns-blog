import {useMemo} from 'react';
import {usePluginData} from '@docusaurus/useGlobalData';
import {SITE_COLUMNS} from '@site/src/columns';

export const SITE_URL = 'https://johng.cn';
const COLUMN_HOME_IDS = new Set<string>(
  SITE_COLUMNS.map((col) => col.homePath),
);

export interface ColumnGeoItem {
  id: string;
  slug: string;
  title: string;
  shortLabel: string;
  description?: string;
  llmsPath: string;
  landingPermalink: string | null;
  parentId: string | null;
  childIds: string[];
  docCount: number;
  hasOwnPage: boolean;
  isThousandGpu: boolean;
  isDedicatedColumn?: boolean;
  columnHomeId?: string | null;
  dirRel: string;
}

export interface ColumnGeoData {
  columnsById: Record<string, ColumnGeoItem>;
  dirToColumnId: Record<string, string>;
  permalinkToColumnId: Record<string, string>;
  cardByParentAndLabel: Record<string, string>;
}

interface AiReadyGlobalData {
  columnGeo?: ColumnGeoData;
}

export interface ResolvedDocColumnGeo {
  nearest: ColumnGeoItem;
  ancestors: ColumnGeoItem[];
  children: ColumnGeoItem[];
  isCurrentColumnLanding: boolean;
}

export function normalizePermalink(raw: string): string {
  const withoutHash = raw.split('#')[0] || '';
  const withoutQuery = withoutHash.split('?')[0] || '';
  const clean = withoutQuery.trim();
  if (!clean) {
    return '/';
  }
  return clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean;
}

function parentPosixDir(dir: string): string {
  const idx = dir.lastIndexOf('/');
  return idx <= 0 ? '' : dir.slice(0, idx);
}

export function useColumnGeoData(): ColumnGeoData | undefined {
  const data = usePluginData('ai-ready') as AiReadyGlobalData | undefined;
  return data?.columnGeo;
}

export function resolveDocColumnGeo(
  source: string | undefined,
  permalink: string | undefined,
  columnGeo: ColumnGeoData | undefined,
): ResolvedDocColumnGeo | null {
  if (!columnGeo || !source) {
    return null;
  }
  const relSource = source.replace(/^@site\//, '');
  if (!relSource.startsWith('docs/docs/')) {
    return null;
  }

  const cleanPermalink = permalink ? normalizePermalink(permalink) : '';
  const directLandingId = cleanPermalink
    ? columnGeo.permalinkToColumnId[cleanPermalink]
    : undefined;

  let nearestId: string | undefined = directLandingId;
  if (!nearestId) {
    let dir = parentPosixDir(relSource);
    while (dir && dir.startsWith('docs/docs/')) {
      const hit = columnGeo.dirToColumnId[dir];
      if (hit) {
        nearestId = hit;
        break;
      }
      const next = parentPosixDir(dir);
      if (next === dir) {
        break;
      }
      dir = next;
    }
  }

  if (!nearestId) {
    return null;
  }
  const nearest = columnGeo.columnsById[nearestId];
  if (!nearest) {
    return null;
  }

  const isCurrentColumnLanding = Boolean(
    directLandingId && directLandingId === nearest.id,
  );

  // Build ancestor chain from nearest up to the appropriate column root.
  // Inside a dedicated column, stop the ancestor chain at the column home
  // so the menu stays laser-focused on [本节 -> 本章 -> 本专栏].
  const inDedicatedColumn = Boolean(
    nearest.isDedicatedColumn || nearest.isThousandGpu,
  );
  const ancestors: ColumnGeoItem[] = [];
  let cursor: ColumnGeoItem | undefined = nearest;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    ancestors.push(cursor);
    if (
      inDedicatedColumn &&
      (COLUMN_HOME_IDS.has(cursor.id) || cursor.id === nearest.columnHomeId)
    ) {
      break;
    }
    cursor = cursor.parentId ? columnGeo.columnsById[cursor.parentId] : undefined;
  }

  const children = isCurrentColumnLanding
    ? nearest.childIds
        .map((id) => columnGeo.columnsById[id])
        .filter((item): item is ColumnGeoItem => Boolean(item))
    : [];

  return {
    nearest,
    ancestors,
    children,
    isCurrentColumnLanding,
  };
}

export function useDocColumnGeo(
  source: string | undefined,
  permalink: string | undefined,
): ResolvedDocColumnGeo | null {
  const columnGeo = useColumnGeoData();
  return useMemo(
    () => resolveDocColumnGeo(source, permalink, columnGeo),
    [source, permalink, columnGeo],
  );
}

export function formatColumnLevelTag(
  col: ColumnGeoItem,
  index: number,
  isCurrentLanding: boolean,
): string {
  if (isCurrentLanding && index === 0) {
    return '当前栏目';
  }
  if (COLUMN_HOME_IDS.has(col.id)) {
    return '整套专栏';
  }
  if (col.isDedicatedColumn || col.isThousandGpu) {
    return col.childIds.length > 0 ? '所属章节' : '所属小节';
  }
  if (col.parentId === null) {
    return '一级栏目';
  }
  return '所属专题';
}

export function resolveCardColumnGeo(
  item: {
    type?: string;
    label?: string;
    href?: string;
    items?: Array<{type?: string; href?: string; items?: unknown[]}>;
  },
  currentColumnId: string | undefined,
  columnGeo: ColumnGeoData | undefined,
): ColumnGeoItem | null {
  if (!columnGeo || item.type !== 'category') {
    return null;
  }

  if (item.href) {
    const cleanHref = normalizePermalink(item.href);
    const hitId = columnGeo.permalinkToColumnId[cleanHref];
    if (hitId && columnGeo.columnsById[hitId]) {
      return columnGeo.columnsById[hitId];
    }
  }

  if (currentColumnId && item.label) {
    const key = `${currentColumnId}::${item.label}`;
    const hitId = columnGeo.cardByParentAndLabel[key];
    if (hitId && columnGeo.columnsById[hitId]) {
      return columnGeo.columnsById[hitId];
    }
  }

  // Handle wrapper categories whose landing doc is the first child link
  // (e.g. `技术专栏` -> `AI Infra千卡集群实战` -> `/ai/infra`)
  let probe:
    | {
        type?: string;
        href?: string;
        items?: Array<{type?: string; href?: string; items?: unknown[]}>;
      }
    | undefined = item;
  for (let depth = 0; depth < 3 && probe?.items && probe.items.length > 0; depth += 1) {
    const first = probe.items[0] as typeof probe;
    if (first?.href) {
      const cleanFirstHref = normalizePermalink(first.href);
      const hitId = columnGeo.permalinkToColumnId[cleanFirstHref];
      if (hitId && columnGeo.columnsById[hitId]) {
        return columnGeo.columnsById[hitId];
      }
    }
    if (probe.items.length === 1 && first?.type === 'category') {
      probe = first;
    } else {
      break;
    }
  }

  return null;
}

export async function writeClipboardText(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) {
    throw new Error('Clipboard copy failed');
  }
}
