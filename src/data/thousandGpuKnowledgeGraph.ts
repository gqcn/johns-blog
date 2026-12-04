import type {MindMapNode} from '@site/src/components/MindMap';
import rawKnowledgeGraph from './thousandGpuKnowledgeGraph.json';

/**
 * 「千卡集群实战」专栏知识图谱单一数据源：
 * 底层纯数据位于 `thousandGpuKnowledgeGraph.json`，供前端思维导图（MindMap）、
 * 左侧导航菜单（核心重点星标）以及构建期 AI 交付插件（`ai-ready.js`）共同消费。
 */
export const thousandGpuKnowledgeGraph: MindMapNode =
  rawKnowledgeGraph as MindMapNode;

function normalizeHref(href: string): string {
  const trimmed = href.trim();
  return trimmed.length > 1 && trimmed.endsWith('/')
    ? trimmed.slice(0, -1)
    : trimmed;
}

function collectFeaturedHrefs(
  node: MindMapNode,
  acc = new Set<string>(),
): Set<string> {
  if (!node.children || node.children.length === 0) {
    if (node.featured && node.href) {
      const normalized = normalizeHref(node.href);
      if (normalized) {
        acc.add(normalized);
      }
    }
    return acc;
  }
  for (const child of node.children) {
    collectFeaturedHrefs(child, acc);
  }
  return acc;
}

/** 已发布且标记为「核心重点」的文章路径集合 */
export const thousandGpuFeaturedHrefs: ReadonlySet<string> =
  collectFeaturedHrefs(thousandGpuKnowledgeGraph);

/** 判断指定侧边栏链接是否属于千卡集群实战专栏的核心重点文章 */
export function isThousandGpuFeaturedHref(href?: string): boolean {
  if (!href) {
    return false;
  }
  return thousandGpuFeaturedHrefs.has(normalizeHref(href));
}
