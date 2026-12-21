import type { Edge, Node } from "vis-network/standalone";
import type { GraphEdge, GraphNode } from "../../lib/types";

export interface CommunityPaletteEntry {
  name: string;
  bg: string;
  border: string;
  glow: string;
}

// 10 curated community color schemes for dark mode
export const COMMUNITY_PALETTE: CommunityPaletteEntry[] = [
  { name: "Indigo", bg: "#6366f1", border: "#818cf8", glow: "rgba(99, 102, 241, 0.25)" },
  { name: "Teal", bg: "#14b8a6", border: "#2dd4bf", glow: "rgba(20, 184, 166, 0.25)" },
  { name: "Amber", bg: "#f59e0b", border: "#fbbf24", glow: "rgba(245, 158, 11, 0.25)" },
  { name: "Cyan", bg: "#06b6d4", border: "#22d3ee", glow: "rgba(6, 182, 212, 0.25)" },
  { name: "Rose", bg: "#f43f5e", border: "#fb7185", glow: "rgba(244, 63, 94, 0.25)" },
  { name: "Emerald", bg: "#10b981", border: "#34d399", glow: "rgba(16, 185, 129, 0.25)" },
  { name: "Violet", bg: "#8b5cf6", border: "#a78bfa", glow: "rgba(139, 92, 246, 0.25)" },
  { name: "Orange", bg: "#f97316", border: "#fb923c", glow: "rgba(249, 115, 22, 0.25)" },
  { name: "Sky", bg: "#0ea5e9", border: "#38bdf8", glow: "rgba(14, 165, 233, 0.25)" },
  { name: "Fuchsia", bg: "#d946ef", border: "#e879f9", glow: "rgba(217, 70, 239, 0.25)" },
];

export const CANVAS_THEMES = {
  slate: {
    name: "Deep Slate",
    bgColor: "#090a0f",
    style: {
      backgroundColor: "#090a0f",
      backgroundImage: "radial-gradient(rgba(255, 255, 255, 0.05) 1px, transparent 1px)",
      backgroundSize: "24px 24px",
    },
  },
  light: {
    name: "Clean Light",
    bgColor: "#f8fafc",
    style: {
      backgroundColor: "#f8fafc",
      backgroundImage: "radial-gradient(rgba(15, 23, 42, 0.06) 1px, transparent 1px)",
      backgroundSize: "20px 20px",
    },
  },
} as const;

export type CanvasThemeKey = keyof typeof CANVAS_THEMES;

export type ScopeFilter = "all" | "containers" | "files" | "folders";

export type NodeCategory =
  | "Directory"
  | "File"
  | "Function"
  | "Class"
  | "Schema"
  | "Variable"
  | "Package"
  | "Inferred";

export type EdgeCategory = "CALLS" | "IMPORTS" | "DEPENDS_ON" | "EXTENDS" | "CONTAINS";

export type PresetType =
  | "architecture"
  | "callGraph"
  | "dataModels"
  | "all"
  | "dependencies"
  | "pureSemantic";

export interface VisGraphNode extends Node {
  id: string;
}

export interface VisGraphEdge extends Edge {
  id: string;
  from: string;
  to: string;
  baseColor?: string;
  baseWidth?: number;
  baseOpacity?: number;
}

export interface DataSetDiff<T extends { id: string }> {
  toAdd: T[];
  toUpdate: T[];
  toRemove: string[];
}

export interface NodeDetails {
  node: GraphNode;
  defines: GraphNode[];
  definedIn: GraphNode | null;
  calls: GraphNode[];
  callers: GraphNode[];
  imports: GraphNode[];
  importedBy: GraphNode[];
}

export interface PresetConfig {
  nodeCategories: Set<NodeCategory>;
  edgeTypes: Set<EdgeCategory>;
  community: string | null;
  scopeFilter: ScopeFilter;
  expandStrategy: "all" | "folders";
  resetTypeAndRelFilters: boolean;
}

export const ALL_NODE_CATEGORIES: {
  id: NodeCategory;
  label: string;
  icon: string;
  color: string;
  badgeBg: string;
  desc: string;
}[] = [
  { id: "Directory", label: "Folders", icon: "📁", color: "text-amber-400", badgeBg: "bg-amber-500/10 border-amber-500/20", desc: "Directories & Repositories" },
  { id: "File", label: "Files", icon: "📄", color: "text-sky-400", badgeBg: "bg-sky-500/10 border-sky-500/20", desc: "Source files" },
  { id: "Function", label: "Functions", icon: "⚡", color: "text-emerald-400", badgeBg: "bg-emerald-500/10 border-emerald-500/20", desc: "Functions & Methods" },
  { id: "Class", label: "Classes", icon: "🔷", color: "text-indigo-400", badgeBg: "bg-indigo-500/10 border-indigo-500/20", desc: "Classes & Interfaces" },
  { id: "Schema", label: "Schemas", icon: "🗄️", color: "text-purple-400", badgeBg: "bg-purple-500/10 border-purple-500/20", desc: "Schemas, Routers, Enums & Types" },
  { id: "Variable", label: "Variables", icon: "🏷️", color: "text-teal-400", badgeBg: "bg-teal-500/10 border-teal-500/20", desc: "Constants & Variables" },
  { id: "Package", label: "Packages", icon: "📦", color: "text-slate-400", badgeBg: "bg-slate-500/10 border-slate-500/20", desc: "External npm / pip packages" },
  { id: "Inferred", label: "Inferred", icon: "✨", color: "text-amber-300", badgeBg: "bg-amber-500/10 border-amber-500/20", desc: "Auto-inferred symbols" },
];

export const ALL_EDGE_CATEGORIES: {
  id: EdgeCategory;
  label: string;
  symbol: string;
  color: string;
  badgeBg: string;
  desc: string;
}[] = [
  { id: "CALLS", label: "Function Calls", symbol: "──➔", color: "text-purple-400", badgeBg: "bg-purple-500/10 border-purple-500/20", desc: "Caller ➔ Callee" },
  { id: "IMPORTS", label: "File Imports", symbol: "- -➔", color: "text-emerald-400", badgeBg: "bg-emerald-500/10 border-emerald-500/20", desc: "Importer ➔ Target" },
  { id: "DEPENDS_ON", label: "Dependencies", symbol: "⋯➔", color: "text-sky-400", badgeBg: "bg-sky-500/10 border-sky-500/20", desc: "Package / File dependency" },
  { id: "EXTENDS", label: "Inheritance", symbol: "- -➔", color: "text-amber-300", badgeBg: "bg-amber-500/10 border-amber-500/20", desc: "Class ➔ Parent" },
  { id: "CONTAINS", label: "Hierarchy Lines", symbol: "──➔", color: "text-amber-500", badgeBg: "bg-amber-500/10 border-amber-500/20", desc: "Folder ➔ File containment" },
];

export function getCommunityName(n: GraphNode): string {
  if (n.communityLabel && n.communityLabel !== "Core System") {
    return n.communityLabel;
  }
  const fpath =
    (typeof n.props?.file_path === "string" ? n.props.file_path : undefined) ||
    (typeof n.props?.path === "string" ? n.props.path : undefined) ||
    (n.id.includes("/") ? n.id : "");
  if (fpath) {
    const parts = fpath
      .replace(/\\/g, "/")
      .split("/")
      .filter((p: string) => p && p !== "src");
    if (parts.length > 0 && parts[0]) {
      const top = parts[0].replace(/[_-]/g, " ");
      return top.charAt(0).toUpperCase() + top.slice(1) + " Module";
    }
  }
  return n.type || "Symbol";
}

export function getNodeCategory(node: GraphNode): NodeCategory {
  const t = node.type || "Symbol";
  const isInferred = node.props?.provenance === "INFERRED" || t === "Inferred";
  if (isInferred) return "Inferred";
  if (t === "Directory" || t === "Repository") return "Directory";
  if (t === "File") return "File";
  if (t === "Function" || t === "Method") return "Function";
  if (t === "Class" || t === "Interface") return "Class";
  if (t === "Schema" || t === "Enum" || t === "Type" || t === "Relation" || t === "Router") {
    return "Schema";
  }
  if (t === "Package") return "Package";
  return "Variable";
}

export function getCanonicalEdgeCategory(rel: string): EdgeCategory {
  const r = rel.toUpperCase();
  if (r === "CALLS") return "CALLS";
  if (r === "IMPORTS" || r === "DEPENDS_ON_FILE") return "IMPORTS";
  if (r === "DEPENDS_ON") return "DEPENDS_ON";
  if (r === "EXTENDS" || r === "IMPLEMENTS") return "EXTENDS";
  return "CONTAINS";
}

export function getPresetConfig(preset: PresetType): PresetConfig {
  switch (preset) {
    case "all":
      return {
        nodeCategories: new Set(ALL_NODE_CATEGORIES.map((c) => c.id)),
        edgeTypes: new Set(ALL_EDGE_CATEGORIES.map((e) => e.id)),
        community: null,
        scopeFilter: "all",
        expandStrategy: "all",
        resetTypeAndRelFilters: true,
      };
    case "architecture":
      return {
        nodeCategories: new Set<NodeCategory>(["Directory", "File", "Package"]),
        edgeTypes: new Set<EdgeCategory>(["IMPORTS", "DEPENDS_ON", "CONTAINS"]),
        community: null,
        scopeFilter: "all",
        expandStrategy: "folders",
        resetTypeAndRelFilters: false,
      };
    case "callGraph":
      return {
        nodeCategories: new Set<NodeCategory>(["File", "Function", "Class", "Inferred"]),
        edgeTypes: new Set<EdgeCategory>(["CALLS", "IMPORTS"]),
        community: null,
        scopeFilter: "all",
        expandStrategy: "all",
        resetTypeAndRelFilters: false,
      };
    case "dataModels":
      return {
        nodeCategories: new Set<NodeCategory>(["Class", "Schema", "File"]),
        edgeTypes: new Set<EdgeCategory>(["EXTENDS", "DEPENDS_ON", "CONTAINS"]),
        community: null,
        scopeFilter: "all",
        expandStrategy: "all",
        resetTypeAndRelFilters: false,
      };
    case "dependencies":
      return {
        nodeCategories: new Set<NodeCategory>(["Directory", "File", "Package"]),
        edgeTypes: new Set<EdgeCategory>(["IMPORTS", "DEPENDS_ON"]),
        community: null,
        scopeFilter: "all",
        expandStrategy: "folders",
        resetTypeAndRelFilters: false,
      };
    case "pureSemantic":
      return {
        nodeCategories: new Set<NodeCategory>(["Function", "Class", "Schema", "Variable", "Inferred"]),
        edgeTypes: new Set<EdgeCategory>(["CALLS", "EXTENDS"]),
        community: null,
        scopeFilter: "all",
        expandStrategy: "all",
        resetTypeAndRelFilters: false,
      };
  }
}

/**
 * Computes incremental DataSet operations (add, update, remove) given existing IDs and next items.
 */
export function computeDataSetDiff<T extends { id: string }>(
  existingIds: Iterable<string | number>,
  nextItems: readonly T[]
): DataSetDiff<T> {
  const existingSet = new Set<string>();
  for (const id of existingIds) {
    existingSet.add(String(id));
  }

  const nextIdSet = new Set<string>();
  const toAdd: T[] = [];
  const toUpdate: T[] = [];

  for (const item of nextItems) {
    nextIdSet.add(item.id);
    if (existingSet.has(item.id)) {
      toUpdate.push(item);
    } else {
      toAdd.push(item);
    }
  }

  const toRemove: string[] = [];
  for (const id of existingSet) {
    if (!nextIdSet.has(id)) {
      toRemove.push(id);
    }
  }

  return { toAdd, toUpdate, toRemove };
}

export function computeNodeCategoryCounts(nodes: readonly GraphNode[]): Record<NodeCategory, number> {
  const counts: Record<NodeCategory, number> = {
    Directory: 0,
    File: 0,
    Function: 0,
    Class: 0,
    Schema: 0,
    Variable: 0,
    Package: 0,
    Inferred: 0,
  };
  for (const n of nodes) {
    const cat = getNodeCategory(n);
    counts[cat] = (counts[cat] || 0) + 1;
  }
  return counts;
}

export function computeEdgeCategoryCounts(edges: readonly GraphEdge[]): Record<EdgeCategory, number> {
  const counts: Record<EdgeCategory, number> = {
    CALLS: 0,
    IMPORTS: 0,
    DEPENDS_ON: 0,
    EXTENDS: 0,
    CONTAINS: 0,
  };
  for (const e of edges) {
    const cat = getCanonicalEdgeCategory(e.relation || "");
    counts[cat] = (counts[cat] || 0) + 1;
  }
  return counts;
}

export function buildNodeMap(nodes: readonly GraphNode[]): Map<string, GraphNode> {
  const map = new Map<string, GraphNode>();
  for (const n of nodes) {
    map.set(n.id, n);
  }
  return map;
}

export function findRootNode(nodes: readonly GraphNode[]): GraphNode | null {
  return nodes.find((n) => n.type === "Repository" || n.isRoot) || null;
}

export function buildParentMap(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  rootId: string,
  nodeMap: Map<string, GraphNode>
): Map<string, string> {
  const pMap = new Map<string, string>();

  for (const e of edges) {
    const rel = (e.relation || "").toUpperCase();
    if (rel === "CONTAINS" || rel === "DEFINES" || rel === "HAS_METHOD") {
      if (!pMap.has(e.target)) {
        pMap.set(e.target, e.source);
      }
    }
  }

  for (const n of nodes) {
    if (n.id === rootId || pMap.has(n.id)) continue;
    if (n.parentId && n.parentId !== n.id) {
      pMap.set(n.id, n.parentId);
    }
  }

  for (const n of nodes) {
    if (n.id === rootId || pMap.has(n.id)) continue;
    const t = n.type || "Symbol";

    if (t === "Directory") {
      if (n.id.includes("/")) {
        pMap.set(n.id, n.id.slice(0, n.id.lastIndexOf("/")));
      } else if (rootId) {
        pMap.set(n.id, rootId);
      }
    } else if (t === "File") {
      const path = n.props?.file_path || n.path || n.id;
      if (path.includes("/")) {
        pMap.set(n.id, path.slice(0, path.lastIndexOf("/")));
      } else if (rootId) {
        pMap.set(n.id, rootId);
      }
    } else if (t === "Package") {
      if (nodeMap.has("package.json")) {
        pMap.set(n.id, "package.json");
      }
    } else if (t === "Inferred") {
      const inEdge = edges.find((e) => e.target === n.id);
      if (inEdge && nodeMap.has(inEdge.source)) {
        pMap.set(n.id, inEdge.source);
      }
    } else {
      const fpath = n.props?.file_path || n.path;
      if (t === "Method" && n.props?.class_name && nodeMap.has(n.props.class_name)) {
        pMap.set(n.id, n.props.class_name);
      } else if (fpath && nodeMap.has(fpath)) {
        pMap.set(n.id, fpath);
      } else if (fpath && fpath.includes("/")) {
        pMap.set(n.id, fpath);
      } else if (rootId) {
        pMap.set(n.id, rootId);
      }
    }
  }

  return pMap;
}

export function buildChildrenMap(parentMap: Map<string, string>): Map<string, string[]> {
  const cMap = new Map<string, string[]>();
  parentMap.forEach((parentId, childId) => {
    const list = cMap.get(parentId) || [];
    list.push(childId);
    cMap.set(parentId, list);
  });
  return cMap;
}

export function getFolderContainerIds(nodes: readonly GraphNode[], rootId: string): Set<string> {
  const folders = new Set<string>();
  if (rootId) folders.add(rootId);
  for (const n of nodes) {
    const t = n.type || "Symbol";
    if (t === "Directory" || t === "Repository") {
      folders.add(n.id);
    }
  }
  return folders;
}

export function getAllContainerIds(
  nodes: readonly GraphNode[],
  childrenMap: Map<string, string[]>,
  rootId: string
): Set<string> {
  const containers = new Set<string>();
  if (rootId) containers.add(rootId);
  for (const n of nodes) {
    const t = n.type || "Symbol";
    const hasChildren = (childrenMap.get(n.id)?.length || 0) > 0;
    if (
      t === "Directory" ||
      t === "Repository" ||
      t === "File" ||
      t === "Class" ||
      t === "Package" ||
      hasChildren
    ) {
      containers.add(n.id);
    }
  }
  return containers;
}

export function isNodeVisibleInHierarchy(
  nodeId: string,
  rootId: string,
  parentMap: Map<string, string>,
  expandedNodeIds: Set<string>
): boolean {
  if (!rootId || nodeId === rootId) return true;
  let currId: string | undefined = nodeId;
  const visited = new Set<string>();
  while (currId && currId !== rootId) {
    if (visited.has(currId)) return false;
    visited.add(currId);
    const parentId = parentMap.get(currId);
    if (!parentId || !expandedNodeIds.has(parentId)) {
      return false;
    }
    currId = parentId;
  }
  return true;
}

export interface NodeScopeFilterParams {
  scopeFilter: ScopeFilter;
  selectedNodeCategories: Set<NodeCategory>;
  selectedCommunity: string | null;
  rootId: string;
  childrenMap: Map<string, string[]>;
  nodeMap: Map<string, GraphNode>;
}

const CONTAINER_TYPES = new Set([
  "Directory",
  "Repository",
  "File",
  "Class",
  "Schema",
  "Router",
  "Enum",
  "Interface",
  "Package",
]);

export function isNodeAllowedByScope(node: GraphNode, params: NodeScopeFilterParams): boolean {
  const t = node.type || "Symbol";
  const { scopeFilter, selectedNodeCategories, selectedCommunity, rootId, childrenMap, nodeMap } = params;

  if (scopeFilter === "folders") {
    if (t !== "Directory" && t !== "Repository") return false;
  } else if (scopeFilter === "files") {
    if (t !== "Directory" && t !== "Repository" && t !== "File") return false;
  } else if (scopeFilter === "containers") {
    if (!CONTAINER_TYPES.has(t)) return false;
  }

  const cat = getNodeCategory(node);
  if (!selectedNodeCategories.has(cat)) {
    return false;
  }

  if (selectedCommunity) {
    if (t === "Repository" || node.id === rootId) return true;
    const comm = getCommunityName(node);
    if (comm !== selectedCommunity) {
      if (t === "Directory") {
        const hasDescInComm = (childrenMap.get(node.id) || []).some((cid) => {
          const cNode = nodeMap.get(cid);
          return cNode ? getCommunityName(cNode) === selectedCommunity : false;
        });
        if (hasDescInComm) return true;
      }
      return false;
    }
  }

  return true;
}

export function deriveCommunities(nodes: readonly GraphNode[]): {
  communities: string[];
  communityMap: Map<string, number>;
} {
  const backendOrder = new Map<string, number>();
  const commSet = new Set<string>();
  const communityMap = new Map<string, number>();

  for (const n of nodes) {
    const commName = getCommunityName(n);
    commSet.add(commName);
    if (typeof n.communityId === "number") {
      const existing = backendOrder.get(commName);
      if (existing === undefined || n.communityId < existing) {
        backendOrder.set(commName, n.communityId);
      }
    }
  }

  const hasBackendCommunities = backendOrder.size > 0;
  const communities = Array.from(commSet).sort((a, b) => {
    if (hasBackendCommunities) {
      const aId = backendOrder.get(a);
      const bId = backendOrder.get(b);
      if (aId !== undefined && bId !== undefined) {
        if (aId !== bId) return aId - bId;
      } else if (aId !== undefined) {
        return -1;
      } else if (bId !== undefined) {
        return 1;
      }
    }
    return a.localeCompare(b);
  });

  const indexByName = new Map<string, number>();
  communities.forEach((name, idx) => {
    const backendId = backendOrder.get(name);
    indexByName.set(
      name,
      (backendId !== undefined ? Math.abs(backendId) : idx) % COMMUNITY_PALETTE.length
    );
  });

  for (const n of nodes) {
    const commName = getCommunityName(n);
    if (typeof n.communityId === "number") {
      communityMap.set(n.id, Math.abs(n.communityId) % COMMUNITY_PALETTE.length);
    } else {
      communityMap.set(n.id, indexByName.get(commName) ?? 0);
    }
  }

  return { communities, communityMap };
}

export function computeNodeDetailsAndDegrees(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  nodeMap: Map<string, GraphNode>
): {
  nodeDegrees: Map<string, number>;
  communities: string[];
  communityMap: Map<string, number>;
  nodeDetailsMap: Map<string, NodeDetails>;
} {
  const nodeDegrees = new Map<string, number>();
  const nodeDetailsMap = new Map<string, NodeDetails>();

  const seenDefines = new Map<string, Set<string>>();
  const seenCalls = new Map<string, Set<string>>();
  const seenCallers = new Map<string, Set<string>>();
  const seenImports = new Map<string, Set<string>>();
  const seenImportedBy = new Map<string, Set<string>>();

  for (const n of nodes) {
    nodeDegrees.set(n.id, 0);
    nodeDetailsMap.set(n.id, {
      node: n,
      defines: [],
      definedIn: null,
      calls: [],
      callers: [],
      imports: [],
      importedBy: [],
    });
    seenDefines.set(n.id, new Set());
    seenCalls.set(n.id, new Set());
    seenCallers.set(n.id, new Set());
    seenImports.set(n.id, new Set());
    seenImportedBy.set(n.id, new Set());
  }

  for (const e of edges) {
    nodeDegrees.set(e.source, (nodeDegrees.get(e.source) || 0) + 1);
    nodeDegrees.set(e.target, (nodeDegrees.get(e.target) || 0) + 1);

    const srcDetail = nodeDetailsMap.get(e.source);
    const tgtDetail = nodeDetailsMap.get(e.target);
    const srcNode = nodeMap.get(e.source);
    const tgtNode = nodeMap.get(e.target);

    if (srcDetail && tgtDetail && srcNode && tgtNode) {
      const rel = (e.relation || "").toUpperCase();
      if (rel === "CALLS") {
        if (!seenCalls.get(e.source)?.has(e.target)) {
          srcDetail.calls.push(tgtNode);
          seenCalls.get(e.source)?.add(e.target);
        }
        if (!seenCallers.get(e.target)?.has(e.source)) {
          tgtDetail.callers.push(srcNode);
          seenCallers.get(e.target)?.add(e.source);
        }
      } else if (rel === "IMPORTS" || rel === "DEPENDS_ON" || rel === "DEPENDS_ON_FILE") {
        if (!seenImports.get(e.source)?.has(e.target)) {
          srcDetail.imports.push(tgtNode);
          seenImports.get(e.source)?.add(e.target);
        }
        if (!seenImportedBy.get(e.target)?.has(e.source)) {
          tgtDetail.importedBy.push(srcNode);
          seenImportedBy.get(e.target)?.add(e.source);
        }
      } else if (rel === "DEFINES" || rel === "CONTAINS" || rel === "HAS_METHOD") {
        if (!seenDefines.get(e.source)?.has(e.target)) {
          srcDetail.defines.push(tgtNode);
          seenDefines.get(e.source)?.add(e.target);
        }
        tgtDetail.definedIn = srcNode;
      }
    }
  }

  const { communities, communityMap } = deriveCommunities(nodes);

  return { nodeDegrees, communities, communityMap, nodeDetailsMap };
}

export function computeInitialPositions(
  rootId: string,
  nodes: readonly GraphNode[],
  childrenMap: Map<string, string[]>,
  nodeMap: Map<string, GraphNode>
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  if (!rootId || nodes.length === 0) return positions;

  const subtreeWeights = new Map<string, number>();
  const calcWeight = (id: string, visited: Set<string>): number => {
    if (visited.has(id)) return 1;
    visited.add(id);
    const children = childrenMap.get(id) || [];
    if (children.length === 0) {
      subtreeWeights.set(id, 1);
      return 1;
    }
    let sum = 0;
    for (const cid of children) {
      sum += calcWeight(cid, visited);
    }
    const w = Math.max(sum, 1);
    subtreeWeights.set(id, w);
    return w;
  };

  calcWeight(rootId, new Set<string>());
  positions.set(rootId, { x: 0, y: 0 });

  const visitedForLayout = new Set<string>([rootId]);

  const layoutSubtree = (
    parentId: string,
    parentPos: { x: number; y: number },
    startAngle: number,
    endAngle: number,
    parentDepth: number
  ) => {
    const children = childrenMap.get(parentId) || [];
    if (children.length === 0) return;

    const totalWeight = children.reduce(
      (acc, cid) => acc + Math.max(subtreeWeights.get(cid) || 1, 2),
      0
    );

    const totalAngleSpan = endAngle - startAngle;
    let currentAngle = startAngle;

    children.forEach((childId, childIdx) => {
      if (visitedForLayout.has(childId)) return;
      visitedForLayout.add(childId);

      const childNode = nodeMap.get(childId);
      const childType = childNode?.type || "Symbol";
      const weight = Math.max(subtreeWeights.get(childId) || 1, 2);
      const angleShare =
        totalWeight > 0 ? (weight / totalWeight) * totalAngleSpan : totalAngleSpan / children.length;
      const childStartAngle = currentAngle;
      const childMidAngle = childStartAngle + angleShare / 2;
      currentAngle += angleShare;

      const siblingCount = children.length;
      let baseRadius = 180;
      if (parentDepth === 0) {
        baseRadius =
          childType === "Directory"
            ? Math.max(680, 420 + Math.min(siblingCount * 28, 450))
            : Math.max(380, 260 + Math.min(siblingCount * 18, 260));
      } else if (childType === "Directory") {
        baseRadius = Math.max(440, 280 + Math.min(siblingCount * 22, 360));
      } else if (childType === "File") {
        baseRadius = Math.max(280, 190 + Math.min(siblingCount * 14, 260));
      } else if (childType === "Class" || childType === "Schema" || childType === "Router") {
        baseRadius = Math.max(200, 140 + Math.min(siblingCount * 10, 180));
      } else {
        baseRadius = Math.max(160, 110 + Math.min(siblingCount * 7, 220));
      }

      const ringStagger = siblingCount > 6 ? (childIdx % (siblingCount > 18 ? 3 : 2)) * 52 : 0;
      const radius = baseRadius + ringStagger;

      const childPos = {
        x: Math.round(parentPos.x + Math.cos(childMidAngle) * radius),
        y: Math.round(parentPos.y + Math.sin(childMidAngle) * radius),
      };
      positions.set(childId, childPos);

      layoutSubtree(childId, childPos, childStartAngle, childStartAngle + angleShare, parentDepth + 1);
    });
  };

  layoutSubtree(rootId, { x: 0, y: 0 }, 0, 2 * Math.PI, 0);

  let unparentedIdx = 0;
  for (const n of nodes) {
    if (!positions.has(n.id)) {
      const angle = (unparentedIdx / 16) * 2 * Math.PI;
      const r = 1200 + Math.floor(unparentedIdx / 16) * 200;
      positions.set(n.id, {
        x: Math.round(Math.cos(angle) * r),
        y: Math.round(Math.sin(angle) * r),
      });
      unparentedIdx++;
    }
  }

  return positions;
}

export function getBreadcrumbPath(
  node: GraphNode | null,
  rootId: string,
  parentMap: Map<string, string>,
  nodeMap: Map<string, GraphNode>
): GraphNode[] {
  if (!node) return [];
  const path: GraphNode[] = [node];
  const visited = new Set<string>([node.id]);
  let currentId: string | undefined = node.id;

  while (currentId && currentId !== rootId) {
    const parentId = parentMap.get(currentId);
    if (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      const parent = nodeMap.get(parentId);
      if (parent) {
        path.unshift(parent);
      }
      currentId = parentId;
    } else {
      break;
    }
  }
  return path;
}

export function isNoiseAstLabel(node: GraphNode): boolean {
  const rawLabel = node.label || node.id.split("/").pop() || node.id;
  return (
    rawLabel.startsWith("{") ||
    rawLabel.startsWith("[") ||
    rawLabel.includes(", ") ||
    node.id.includes("::{ ") ||
    node.id.includes("::[")
  );
}

export function matchesFilterType(node: GraphNode, filterType: string): boolean {
  if (filterType === "ALL") return true;
  if (filterType === "Directory") {
    return node.type === "Directory" || node.type === "Repository";
  }
  if (filterType === "Inferred") {
    return node.props?.provenance === "INFERRED" || node.type === "Inferred";
  }
  if (filterType === "Function") {
    return (node.type || "").toLowerCase().includes("func") || node.type === "Method";
  }
  return (node.type || "Symbol").toUpperCase() === filterType.toUpperCase();
}

export interface BuildVisNodesParams {
  nodes: readonly GraphNode[];
  rootId: string;
  filterType: string;
  canvasTheme: CanvasThemeKey;
  expandedNodeIds: Set<string>;
  highlightedChain: Set<string> | null;
  childrenMap: Map<string, string[]>;
  nodeDegrees: Map<string, number>;
  communityMap: Map<string, number>;
  initialPositionsMap: Map<string, { x: number; y: number }>;
  isAllowedAndVisible: (nodeId: string) => boolean;
}

export function buildVisNodes(params: BuildVisNodesParams): VisGraphNode[] {
  const {
    nodes,
    rootId,
    filterType,
    canvasTheme,
    expandedNodeIds,
    highlightedChain,
    childrenMap,
    nodeDegrees,
    communityMap,
    initialPositionsMap,
    isAllowedAndVisible,
  } = params;

  const uniqueVisNodes: VisGraphNode[] = [];
  const seenNodeIds = new Set<string>();

  for (const node of nodes) {
    if (seenNodeIds.has(node.id)) continue;
    if (!isAllowedAndVisible(node.id)) continue;
    if (isNoiseAstLabel(node)) continue;
    if (!matchesFilterType(node, filterType)) continue;

    seenNodeIds.add(node.id);

    const degree = nodeDegrees.get(node.id) || 0;
    const commIndex = communityMap.get(node.id) ?? 0;
    const palette = COMMUNITY_PALETTE[commIndex] ?? COMMUNITY_PALETTE[0]!;
    const t = node.type || "Symbol";
    const isInferred = node.props?.provenance === "INFERRED" || t === "Inferred";
    const isExpanded = expandedNodeIds.has(node.id);
    const children = childrenMap.get(node.id) || [];
    const childCount = children.length || node.childCount || 0;
    const isHighlighted = highlightedChain ? highlightedChain.has(node.id) : true;

    let shape = "dot";
    let bgColor = node.communityColor || palette.bg;
    let borderColor = node.communityBorder || palette.border;
    let borderWidth = 1.5;
    let size = 9;
    let labelPrefix = "";

    if (t === "Repository") {
      bgColor = "#3b82f6";
      borderColor = "#93c5fd";
      borderWidth = 3.5;
      size = 24;
      labelPrefix = "📦 ";
    } else if (t === "Directory") {
      if (isExpanded) {
        bgColor = "#b45309";
        borderColor = "#fef08a";
        borderWidth = 3;
        size = 20;
        labelPrefix = "📂 ";
      } else {
        bgColor = "#f59e0b";
        borderColor = "#fde047";
        borderWidth = 2.5;
        size = 18;
        labelPrefix = "📁 ";
      }
    } else if (t === "File") {
      bgColor = node.communityColor || "#0284c7";
      borderColor = node.communityBorder || "#38bdf8";
      borderWidth = 2;
      size = 14;
      labelPrefix = "📄 ";
    } else if (t === "Class" || t === "Schema" || t === "Router" || t === "Interface") {
      bgColor = node.communityColor || "#6366f1";
      borderColor = node.communityBorder || "#a5b4fc";
      borderWidth = 1.8;
      size = 12;
      labelPrefix = t === "Schema" ? "🗄️ " : t === "Router" ? "🔀 " : "🔷 ";
    } else if (isInferred) {
      shape = "diamond";
      bgColor = "#b45309";
      borderColor = "#f59e0b";
      borderWidth = 2;
      size = 11;
      labelPrefix = "✨ ";
    } else if (t === "Package") {
      bgColor = "#475569";
      borderColor = "#cbd5e1";
      borderWidth = 1.5;
      size = 11;
      labelPrefix = "📦 ";
    } else {
      bgColor = node.communityColor || "#10b981";
      borderColor = node.communityBorder || "#6ee7b7";
      borderWidth = 1.2;
      size = 7;
      labelPrefix = t === "Method" || t === "Function" ? "⚡ " : "";
    }

    const rawLabel = node.label || node.id.split("/").pop() || node.id;
    const cleanBaseLabel = rawLabel.length > 20 ? rawLabel.slice(0, 18) + "…" : rawLabel;
    const fullDisplayLabel =
      t === "Directory" && !isExpanded && childCount > 0
        ? `${labelPrefix}${cleanBaseLabel} (${childCount})`
        : `${labelPrefix}${cleanBaseLabel}`;

    const opacity = isHighlighted ? 1.0 : 0.15;
    const initialPos = initialPositionsMap.get(node.id);
    const isRoot = t === "Repository" || node.id === rootId;

    uniqueVisNodes.push({
      id: node.id,
      x: initialPos?.x,
      y: initialPos?.y,
      fixed: isRoot ? { x: true, y: true } : false,
      label: fullDisplayLabel,
      title: `${t}: ${node.id} (${degree} connections${childCount > 0 ? ` • ${childCount} items` : ""}${isInferred ? " • Inferred" : ""})`,
      size,
      shape,
      opacity,
      color: {
        background: bgColor,
        border: borderColor,
        highlight: {
          background: "#ffffff",
          border: borderColor,
        },
        hover: {
          background: "#e4e4e7",
          border: borderColor,
        },
      },
      font: {
        color: isHighlighted ? (canvasTheme === "light" ? "#0f172a" : "#f8fafc") : "#64748b",
        size: t === "Repository" ? 14 : t === "Directory" ? 12 : t === "File" ? 10 : 8,
        face: "JetBrains Mono, ui-monospace, SFMono-Regular, monospace",
        strokeWidth: 4,
        strokeColor: canvasTheme === "light" ? "#ffffff" : CANVAS_THEMES[canvasTheme].bgColor,
        vadjust: 6,
        align: "center",
      },
      borderWidth,
      borderWidthSelected: 3.5,
      shadow: {
        enabled: isHighlighted && (t === "Repository" || t === "Directory" || t === "File"),
        color:
          t === "Directory"
            ? isExpanded
              ? "rgba(180, 83, 9, 0.5)"
              : "rgba(245, 158, 11, 0.4)"
            : t === "File"
            ? "rgba(2, 132, 199, 0.4)"
            : t === "Repository"
            ? "rgba(59, 130, 246, 0.45)"
            : palette.glow,
        size: t === "Repository" || t === "Directory" ? 10 : 6,
        x: 0,
        y: 0,
      },
    });
  }

  return uniqueVisNodes;
}

export interface BuildVisEdgesParams {
  edges: readonly GraphEdge[];
  rootId: string;
  canvasTheme: CanvasThemeKey;
  selectedEdgeTypes: Set<EdgeCategory>;
  expandedNodeIds: Set<string>;
  highlightedChain: Set<string> | null;
  nodeMap: Map<string, GraphNode>;
  childrenMap: Map<string, string[]>;
  nodeDegrees: Map<string, number>;
  isAllowedAndVisible: (nodeId: string) => boolean;
  isExpandedContainer: (nodeId: string) => boolean;
  getVisibleProxy: (nodeId: string) => string | null;
  findVisibleDescendant: (targetId: string, ancestorId: string) => string | null;
  getContainingFile: (nodeId: string) => string | null;
  getPrimaryVisibleChild: (containerId: string) => string | null;
}

export function buildVisEdges(params: BuildVisEdgesParams): VisGraphEdge[] {
  const {
    edges,
    rootId,
    canvasTheme,
    selectedEdgeTypes,
    expandedNodeIds,
    highlightedChain,
    nodeMap,
    childrenMap,
    nodeDegrees,
    isAllowedAndVisible,
    isExpandedContainer,
    getVisibleProxy,
    findVisibleDescendant,
    getContainingFile,
    getPrimaryVisibleChild,
  } = params;

  const isLight = canvasTheme === "light";

  // 1. Active containment edges
  const containmentEdges: VisGraphEdge[] = [];
  if (selectedEdgeTypes.has("CONTAINS")) {
    expandedNodeIds.forEach((expandedId) => {
      const children = childrenMap.get(expandedId) || [];
      const parentNode = nodeMap.get(expandedId);
      const parentType = parentNode?.type || "Symbol";

      const visibleChildCount = children.filter((cid) => isAllowedAndVisible(cid)).length;
      const densityBonus = Math.min(visibleChildCount * 7.5, 260);

      for (const childId of children) {
        if (!isAllowedAndVisible(childId) || !isAllowedAndVisible(expandedId)) continue;
        const childNode = nodeMap.get(childId);
        const childType = childNode?.type || "Symbol";
        const childDegree = nodeDegrees.get(childId) || 0;
        const trafficBonus = Math.min(childDegree * 4, 70);

        let baseSpring = 180;
        let edgeWidth = 1.6;
        let edgeColor = isLight ? "rgba(100, 116, 139, 0.6)" : "rgba(148, 163, 184, 0.5)";

        if (parentType === "Repository") {
          baseSpring = 340;
          edgeWidth = 2.4;
          edgeColor = isLight ? "rgba(59, 130, 246, 0.8)" : "rgba(96, 165, 250, 0.75)";
        } else if (parentType === "Directory") {
          if (childType === "Directory") {
            baseSpring = 280;
            edgeWidth = 2.0;
            edgeColor = isLight ? "rgba(217, 119, 6, 0.8)" : "rgba(245, 158, 11, 0.75)";
          } else {
            baseSpring = 210;
            edgeWidth = 1.6;
            edgeColor = isLight ? "rgba(2, 132, 199, 0.75)" : "rgba(56, 189, 248, 0.7)";
          }
        } else if (parentType === "File") {
          baseSpring = 150;
          edgeWidth = 1.2;
          edgeColor = isLight ? "rgba(99, 102, 241, 0.65)" : "rgba(165, 180, 252, 0.6)";
        } else if (parentType === "Class") {
          baseSpring = 100;
          edgeWidth = 1.0;
          edgeColor = isLight ? "rgba(16, 185, 129, 0.65)" : "rgba(110, 231, 183, 0.6)";
        }

        containmentEdges.push({
          id: `containment-${expandedId}->${childId}`,
          from: expandedId,
          to: childId,
          title: `📁 Hierarchy: ${expandedId} contains ${childNode?.label || childId}`,
          length: baseSpring + densityBonus + trafficBonus,
          arrows: {
            to: { enabled: true, scaleFactor: 0.45 },
          },
          color: {
            color: edgeColor,
            highlight: "#ffffff",
            hover: "#fde047",
          },
          width: edgeWidth,
          baseColor: edgeColor,
          baseWidth: edgeWidth,
          baseOpacity: 1.0,
          dashes: false,
          smooth: {
            enabled: true,
            type: "continuous",
            roundness: 0.15,
          },
        });
      }
    });
  }

  // 2. Consolidated Dynamic Boundary Rolled-Up Semantic Edges
  const edgeGroups = new Map<
    string,
    {
      from: string;
      to: string;
      relations: Set<string>;
      count: number;
    }
  >();

  const specificContainerPairs = new Set<string>();
  for (const e of edges) {
    const r = (e.relation || "").toUpperCase();
    if (r === "CONTAINS" || r === "DEPENDS_ON_FILE") continue;

    const srcFile = getContainingFile(e.source);
    const tgtFile = getContainingFile(e.target);
    if (srcFile && tgtFile && srcFile !== tgtFile) {
      specificContainerPairs.add(`${srcFile}->${tgtFile}`);
    }
  }

  const resolveEndpoint = (
    rawEndpoint: string,
    initialProxy: string,
    isTarget: boolean,
    otherRawEndpoint: string
  ): string | null => {
    let curr: string | null = initialProxy;
    const visited = new Set<string>();

    while (curr && isExpandedContainer(curr)) {
      if (visited.has(curr)) return null;
      visited.add(curr);

      if (rawEndpoint !== curr) {
        const desc = findVisibleDescendant(rawEndpoint, curr);
        if (desc && desc !== curr) {
          curr = desc;
          continue;
        }
      }

      if (isTarget) {
        const srcFile = getContainingFile(otherRawEndpoint);
        const tgtFile = getContainingFile(curr);
        if (
          srcFile &&
          tgtFile &&
          srcFile !== tgtFile &&
          specificContainerPairs.has(`${srcFile}->${tgtFile}`)
        ) {
          return null;
        }
      }

      const primaryChild = getPrimaryVisibleChild(curr);
      if (!primaryChild || primaryChild === curr) {
        return null;
      }
      curr = primaryChild;
    }

    if (!curr || isExpandedContainer(curr)) {
      return null;
    }

    return curr;
  };

  for (const rawEdge of edges) {
    const rel = (rawEdge.relation || "").toUpperCase();
    if (rel === "CONTAINS") continue;
    const edgeCat = getCanonicalEdgeCategory(rel);
    if (!selectedEdgeTypes.has(edgeCat)) continue;

    let effectiveTarget = rawEdge.target;
    let effectiveSource = rawEdge.source;

    if (edgeCat === "IMPORTS") {
      const containingTargetFile = getContainingFile(rawEdge.target);
      if (containingTargetFile) effectiveTarget = containingTargetFile;
      const containingSourceFile = getContainingFile(rawEdge.source);
      if (containingSourceFile) effectiveSource = containingSourceFile;
    }

    const rawSp = getVisibleProxy(effectiveSource);
    const rawTp = getVisibleProxy(effectiveTarget);
    if (!rawSp || !rawTp) continue;

    let sp: string | null;
    let tp: string | null;

    if (edgeCat === "IMPORTS") {
      sp = rawSp;
      tp = rawTp;
    } else {
      sp = resolveEndpoint(rawEdge.source, rawSp, false, rawEdge.target);
      tp = resolveEndpoint(rawEdge.target, rawTp, true, rawEdge.source);
    }

    if (!sp || !tp || sp === tp) continue;
    if (edgeCat !== "IMPORTS" && (isExpandedContainer(tp) || isExpandedContainer(sp))) continue;

    const key = `${sp}-->${tp}`;
    const existing = edgeGroups.get(key);
    if (existing) {
      existing.count += 1;
      existing.relations.add(rel);
    } else {
      edgeGroups.set(key, {
        from: sp,
        to: tp,
        relations: new Set([rel]),
        count: 1,
      });
    }
  }

  const rolledUpSemanticEdges: VisGraphEdge[] = [];
  edgeGroups.forEach((group, key) => {
    let primaryRel = "DEPENDS_ON_FILE";
    if (group.relations.has("CALLS")) primaryRel = "CALLS";
    else if (group.relations.has("IMPORTS")) primaryRel = "IMPORTS";
    else if (group.relations.has("DEPENDS_ON")) primaryRel = "DEPENDS_ON";
    else if (group.relations.has("EXTENDS")) primaryRel = "EXTENDS";
    else if (group.relations.has("DEFINES")) primaryRel = "DEFINES";

    if (!selectedEdgeTypes.has(getCanonicalEdgeCategory(primaryRel))) return;

    let color = isLight ? "rgba(100, 116, 139, 0.85)" : "rgba(148, 163, 184, 0.85)";
    const width = Math.min(1.3 + group.count * 0.25, 3.5);
    let dashes: boolean | number[] = false;
    let baseLength = 320;

    if (primaryRel === "CALLS") {
      color = isLight ? "rgba(147, 51, 234, 0.95)" : "rgba(168, 85, 247, 0.9)";
      baseLength = 320;
      dashes = false;
    } else if (primaryRel === "IMPORTS") {
      color = isLight ? "rgba(5, 150, 105, 0.95)" : "rgba(52, 211, 153, 0.9)";
      dashes = [6, 4];
      baseLength = 380;
    } else if (primaryRel === "DEPENDS_ON_FILE") {
      color = isLight ? "rgba(5, 150, 105, 0.9)" : "rgba(52, 211, 153, 0.85)";
      dashes = [6, 4];
      baseLength = 380;
    } else if (primaryRel === "DEPENDS_ON") {
      color = isLight ? "rgba(2, 132, 199, 0.9)" : "rgba(56, 189, 248, 0.85)";
      dashes = [4, 4];
      baseLength = 340;
    } else if (primaryRel === "EXTENDS") {
      color = isLight ? "rgba(217, 119, 6, 0.9)" : "rgba(251, 191, 36, 0.85)";
      dashes = [4, 4];
      baseLength = 300;
    }

    const fromDegree = nodeDegrees.get(group.from) || 0;
    const toDegree = nodeDegrees.get(group.to) || 0;
    const hubTraffic = Math.max(fromDegree, toDegree);
    const hubBonus = Math.min(hubTraffic * 6, 260);
    const isRootConnected = group.to === rootId || group.from === rootId;
    const rootBonus = isRootConnected ? 160 : 0;
    const springLength = baseLength + hubBonus + rootBonus;

    const isHighlighted = highlightedChain
      ? highlightedChain.has(group.from) && highlightedChain.has(group.to)
      : true;

    const fromNode = nodeMap.get(group.from);
    const toNode = nodeMap.get(group.to);
    const fromLabel = fromNode?.label || group.from.split("/").pop() || group.from;
    const toLabel = toNode?.label || group.to.split("/").pop() || group.to;

    let title = "";
    if (primaryRel === "CALLS") {
      title =
        group.count > 1
          ? `⚡ ${group.count} calls: ${fromLabel} → ${toLabel}`
          : `⚡ Call: ${fromLabel} calls ${toLabel}`;
    } else if (primaryRel === "IMPORTS" || primaryRel === "DEPENDS_ON_FILE") {
      title =
        group.count > 1
          ? `📦 ${group.count} dependencies: ${fromLabel} → ${toLabel}`
          : `📦 Import: ${fromLabel} imports ${toLabel}`;
    } else if (primaryRel === "EXTENDS") {
      title = `🔷 Inheritance: ${fromLabel} extends ${toLabel}`;
    } else {
      const relSummary = Array.from(group.relations).join(", ");
      title = `${relSummary}: ${fromLabel} → ${toLabel}`;
    }

    const reciprocalKey = `${group.to}-->${group.from}`;
    const hasReciprocal = edgeGroups.has(reciprocalKey);

    rolledUpSemanticEdges.push({
      id: `semantic-${key}`,
      from: group.from,
      to: group.to,
      title,
      length: springLength,
      arrows: {
        to: { enabled: true, scaleFactor: 0.5 },
      },
      color: {
        color: isHighlighted ? color : "rgba(148, 163, 184, 0.08)",
        highlight: "#ffffff",
        hover: "#fde047",
      },
      width: isHighlighted ? width : 0.8,
      baseColor: color,
      baseWidth: width,
      baseOpacity: 1.0,
      dashes,
      smooth: hasReciprocal
        ? {
            enabled: true,
            type: "curvedCW",
            roundness: 0.2,
          }
        : {
            enabled: true,
            type: "continuous",
            roundness: 0.15,
          },
    });
  });

  return [...containmentEdges, ...rolledUpSemanticEdges];
}

export function searchGraphNodes(nodes: readonly GraphNode[], query: string, limit = 10): GraphNode[] {
  if (!query.trim()) return [];
  const q = query.toLowerCase();
  return nodes
    .filter((n) => (n.label || "").toLowerCase().includes(q) || n.id.toLowerCase().includes(q))
    .slice(0, limit);
}

export function getMostConnectedNodes(
  nodes: readonly GraphNode[],
  nodeDegrees: Map<string, number>,
  limit = 15
): GraphNode[] {
  return [...nodes]
    .filter((n) => n.type !== "Repository")
    .sort((a, b) => (nodeDegrees.get(b.id) || 0) - (nodeDegrees.get(a.id) || 0))
    .slice(0, limit);
}
