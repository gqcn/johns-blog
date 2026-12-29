import type {BlueprintRootNode} from '@site/src/components/EngineeringBlueprint';
import rawKnowledgeGraph from './aiEngineeringKnowledgeGraph.json';

/**
 * 「AI工程化设计与实践」专栏知识图谱单一数据源：
 * 底层纯数据位于 `aiEngineeringKnowledgeGraph.json`，供前端工程蓝图看板（EngineeringBlueprint）、
 * 首页多专栏精选卡片以及构建期 AI 交付插件（`ai-ready.js`）共同消费。
 */
export const aiEngineeringKnowledgeGraph: BlueprintRootNode =
  rawKnowledgeGraph as BlueprintRootNode;
