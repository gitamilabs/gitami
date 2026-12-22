"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GraphData, GraphNode } from "../../lib/types";
import { CommunityLegend } from "./CommunityLegend";
import { GraphToolbar } from "./GraphToolbar";
import { NodeInspector } from "./NodeInspector";
import {
  ALL_EDGE_CATEGORIES,
  ALL_NODE_CATEGORIES,
  buildChildrenMap,
  buildNodeMap,
  buildParentMap,
  buildVisEdges,
  buildVisNodes,
  CANVAS_THEMES,
  COMMUNITY_PALETTE,
  computeEdgeCategoryCounts,
  computeInitialPositions,
  computeNodeCategoryCounts,
  computeNodeDetailsAndDegrees,
  findRootNode,
  getAllContainerIds,
  getBreadcrumbPath,
  getFolderContainerIds,
  getMostConnectedNodes,
  getPresetConfig,
  isNodeAllowedByScope,
  isNodeVisibleInHierarchy,
  searchGraphNodes,
  type CanvasThemeKey,
  type EdgeCategory,
  type NodeCategory,
  type PresetType,
  type ScopeFilter,
} from "./graphUtils";
import { useVisNetwork } from "./useVisNetwork";

export {
  ALL_EDGE_CATEGORIES,
  ALL_NODE_CATEGORIES,
  getCanonicalEdgeCategory,
  getCommunityName,
  getNodeCategory,
  type CanvasThemeKey,
  type EdgeCategory,
  type NodeCategory,
  type PresetType,
} from "./graphUtils";

export interface VisGraphProps {
  data: GraphData;
  onSelectNode?: (node: GraphNode | null) => void;
  selectedNodeId?: string | null;
}

export const VisGraph: React.FC<VisGraphProps> = ({
  data,
  onSelectNode,
  selectedNodeId: externalSelectedNodeId,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const zoomBadgeRef = useRef<HTMLButtonElement | null>(null);
  const onSelectNodeRef = useRef(onSelectNode);
  onSelectNodeRef.current = onSelectNode;

  const [activePreset, setActivePreset] = useState<PresetType>("architecture");
  const [isSpotlightEnabled, setIsSpotlightEnabled] = useState(true);
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [selectedNodeCategories, setSelectedNodeCategories] = useState<Set<NodeCategory>>(
    () => new Set(["Directory", "File", "Package"])
  );
  const [selectedEdgeTypes, setSelectedEdgeTypes] = useState<Set<EdgeCategory>>(
    () => new Set(["IMPORTS", "DEPENDS_ON", "CONTAINS"])
  );
  const [selectedCommunity, setSelectedCommunity] = useState<string | null>(null);

  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterType, setFilterType] = useState<string>("ALL");
  const [isPhysicsActive, setIsPhysicsActive] = useState<boolean>(true);
  const [isSearching, setIsSearching] = useState(false);
  const [canvasTheme] = useState<CanvasThemeKey>("slate");
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [highlightedChain, setHighlightedChain] = useState<Set<string> | null>(null);

  useEffect(() => {
    setSelectedNode(null);
    setHighlightedChain(null);
    onSelectNodeRef.current?.(null);
  }, [data]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (selectedNodeCategories.size < ALL_NODE_CATEGORIES.length) {
      count += ALL_NODE_CATEGORIES.length - selectedNodeCategories.size;
    }
    if (selectedEdgeTypes.size < ALL_EDGE_CATEGORIES.length) {
      count += ALL_EDGE_CATEGORIES.length - selectedEdgeTypes.size;
    }
    if (selectedCommunity !== null) count += 1;
    if (scopeFilter !== "all") count += 1;
    return count;
  }, [selectedNodeCategories, selectedEdgeTypes, selectedCommunity, scopeFilter]);

  const nodeCategoryCounts = useMemo(() => computeNodeCategoryCounts(data.nodes), [data.nodes]);
  const edgeCategoryCounts = useMemo(() => computeEdgeCategoryCounts(data.edges), [data.edges]);
  const nodeMap = useMemo(() => buildNodeMap(data.nodes), [data.nodes]);

  const rootNode = useMemo(() => findRootNode(data.nodes), [data.nodes]);
  const rootId = rootNode?.id || (data.nodes[0] ? data.nodes[0].id : "repo:root");

  const parentMap = useMemo(
    () => buildParentMap(data.nodes, data.edges, rootId, nodeMap),
    [data.nodes, data.edges, rootId, nodeMap]
  );
  const childrenMap = useMemo(() => buildChildrenMap(parentMap), [parentMap]);

  const getFolders = useCallback(
    () => getFolderContainerIds(data.nodes, rootId),
    [data.nodes, rootId]
  );
  const getAllContainers = useCallback(
    () => getAllContainerIds(data.nodes, childrenMap, rootId),
    [data.nodes, childrenMap, rootId]
  );

  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(() => getAllContainers());

  const lastExpandedDataKeyRef = useRef<string>("");
  useEffect(() => {
    const currentKey = `${rootId}-${data.nodes.length}`;
    if (data.nodes.length > 0 && lastExpandedDataKeyRef.current !== currentKey) {
      lastExpandedDataKeyRef.current = currentKey;
      setExpandedNodeIds(getAllContainers());
    }
  }, [rootId, data.nodes.length, getAllContainers]);

  const initialPositionsMap = useMemo(
    () => computeInitialPositions(rootId, data.nodes, childrenMap, nodeMap),
    [rootId, data.nodes, childrenMap, nodeMap]
  );

  const { nodeDegrees, communities, communityMap, nodeDetailsMap } = useMemo(
    () => computeNodeDetailsAndDegrees(data.nodes, data.edges, nodeMap),
    [data.nodes, data.edges, nodeMap]
  );

  const isAllowedAndVisible = useCallback(
    (nodeId: string): boolean => {
      const n = nodeMap.get(nodeId);
      if (!n) return false;
      return (
        isNodeAllowedByScope(n, {
          scopeFilter,
          selectedNodeCategories,
          selectedCommunity,
          rootId,
          childrenMap,
          nodeMap,
        }) && isNodeVisibleInHierarchy(nodeId, rootId, parentMap, expandedNodeIds)
      );
    },
    [
      nodeMap,
      scopeFilter,
      selectedNodeCategories,
      selectedCommunity,
      rootId,
      childrenMap,
      parentMap,
      expandedNodeIds,
    ]
  );

  const getVisibleProxy = useCallback(
    (nodeId: string): string | null => {
      if (isAllowedAndVisible(nodeId)) return nodeId;
      let currId: string | undefined = nodeId;
      const visited = new Set<string>();
      while (currId) {
        if (visited.has(currId)) break;
        visited.add(currId);
        const parentId = parentMap.get(currId);
        if (!parentId) break;
        if (isAllowedAndVisible(parentId)) return parentId;
        currId = parentId;
      }
      return null;
    },
    [isAllowedAndVisible, parentMap]
  );

  const findVisibleDescendant = useCallback(
    (targetId: string, ancestorId: string): string | null => {
      if (targetId !== ancestorId && isAllowedAndVisible(targetId)) return targetId;
      let curr: string | undefined = targetId;
      const chain: string[] = [];
      const visited = new Set<string>();
      while (curr && curr !== ancestorId && !visited.has(curr)) {
        visited.add(curr);
        chain.unshift(curr);
        curr = parentMap.get(curr);
      }
      if (curr !== ancestorId) return null;
      for (let i = chain.length - 1; i >= 0; i--) {
        const cid = chain[i];
        if (cid && isAllowedAndVisible(cid)) return cid;
      }
      return null;
    },
    [isAllowedAndVisible, parentMap]
  );

  const isExpandedContainer = useCallback(
    (nodeId: string): boolean => {
      if (!expandedNodeIds.has(nodeId)) return false;
      const children = childrenMap.get(nodeId);
      if (!children || children.length === 0) return false;
      return children.some((cid) => isAllowedAndVisible(cid));
    },
    [expandedNodeIds, childrenMap, isAllowedAndVisible]
  );

  const getContainingFile = useCallback(
    (nodeId: string): string | null => {
      let curr: string | undefined = nodeId;
      const visited = new Set<string>();
      while (curr) {
        if (visited.has(curr)) break;
        visited.add(curr);
        const n = nodeMap.get(curr);
        if (n?.type === "File") return curr;
        curr = parentMap.get(curr);
      }
      return null;
    },
    [nodeMap, parentMap]
  );

  const getPrimaryVisibleChild = useCallback(
    (containerId: string): string | null => {
      const children = childrenMap.get(containerId) || [];
      const visibleChildren = children.filter((cid) => isAllowedAndVisible(cid));
      if (visibleChildren.length === 0) return null;

      const typePriority: Record<string, number> = {
        Router: 10,
        Class: 9,
        Schema: 8,
        Function: 7,
        Method: 6,
        Interface: 5,
        Enum: 4,
        Variable: 3,
        File: 2,
        Directory: 1,
      };

      let bestChild = visibleChildren[0];
      let bestScore = -1;
      for (const cid of visibleChildren) {
        const node = nodeMap.get(cid);
        const t = node?.type || "Symbol";
        const deg = nodeDegrees.get(cid) || 0;
        const score = (typePriority[t] || 0) * 100 + deg;
        if (score > bestScore) {
          bestScore = score;
          bestChild = cid;
        }
      }
      return bestChild ?? null;
    },
    [childrenMap, isAllowedAndVisible, nodeMap, nodeDegrees]
  );

  const visNodes = useMemo(
    () =>
      buildVisNodes({
        nodes: data.nodes,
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
      }),
    [
      data.nodes,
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
    ]
  );

  const visEdges = useMemo(
    () =>
      buildVisEdges({
        edges: data.edges,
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
      }),
    [
      data.edges,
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
    ]
  );

  const toggleExpand = useCallback(
    (nodeId: string) => {
      setExpandedNodeIds((prev) => {
        const next = new Set(prev);
        if (next.has(nodeId)) {
          const toRemove: string[] = [nodeId];
          let idx = 0;
          while (idx < toRemove.length) {
            const curr = toRemove[idx++];
            if (!curr) continue;
            const children = childrenMap.get(curr) || [];
            for (const childId of children) {
              if (next.has(childId)) {
                toRemove.push(childId);
              }
            }
          }
          toRemove.forEach((id) => next.delete(id));
        } else {
          next.add(nodeId);
        }
        return next;
      });
    },
    [childrenMap]
  );

  const handleSelectNodeInternal = useCallback((node: GraphNode | null, openDrawer = false) => {
    setSelectedNode(node);
    if (openDrawer) {
      setIsDrawerOpen(true);
    }
  }, []);

  const {
    handleZoom,
    fitView,
    resetZoom,
    unselectAll,
    setSpotlightOption,
    setPhysicsOption,
    focusInNetwork,
  } = useVisNetwork({
    containerRef,
    zoomBadgeRef,
    data,
    visNodes,
    visEdges,
    isPhysicsActive,
    isSpotlightEnabled,
    parentMap,
    nodeMap,
    childrenMap,
    initialPositionsMap,
    isAllowedAndVisible,
    onSelectNodeRef,
    onSelectNodeInternal: handleSelectNodeInternal,
    onToggleExpand: toggleExpand,
    onPhysicsChange: setIsPhysicsActive,
  });

  const toggleSetItem = <T,>(prev: Set<T>, item: T): Set<T> => {
    const next = new Set(prev);
    if (next.has(item)) {
      if (next.size > 1) next.delete(item);
    } else {
      next.add(item);
    }
    return next;
  };

  const toggleNodeCategory = useCallback((cat: NodeCategory) => {
    setSelectedNodeCategories((prev) => toggleSetItem(prev, cat));
  }, []);

  const isolateNodeCategory = useCallback((cat: NodeCategory) => {
    setSelectedNodeCategories(new Set([cat]));
  }, []);

  const selectAllNodeCategories = useCallback(() => {
    setSelectedNodeCategories(new Set(ALL_NODE_CATEGORIES.map((c) => c.id)));
  }, []);

  const toggleEdgeType = useCallback((edgeType: EdgeCategory) => {
    setSelectedEdgeTypes((prev) => toggleSetItem(prev, edgeType));
  }, []);

  const isolateEdgeType = useCallback((edgeType: EdgeCategory) => {
    setSelectedEdgeTypes(new Set([edgeType]));
  }, []);

  const selectAllEdgeTypes = useCallback(() => {
    setSelectedEdgeTypes(new Set(ALL_EDGE_CATEGORIES.map((e) => e.id)));
  }, []);

  const resetAllFilters = useCallback(() => {
    setActivePreset("all");
    setSelectedNodeCategories(new Set(ALL_NODE_CATEGORIES.map((c) => c.id)));
    setSelectedEdgeTypes(new Set(ALL_EDGE_CATEGORIES.map((e) => e.id)));
    setSelectedCommunity(null);
    setScopeFilter("all");
    setFilterType("ALL");
  }, []);

  const applyPreset = useCallback(
    (preset: PresetType) => {
      setActivePreset(preset);
      const cfg = getPresetConfig(preset);
      setSelectedNodeCategories(new Set(cfg.nodeCategories));
      setSelectedEdgeTypes(new Set(cfg.edgeTypes));
      setSelectedCommunity(cfg.community);
      setScopeFilter(cfg.scopeFilter);
      if (cfg.resetTypeAndRelFilters) {
        setFilterType("ALL");
      }
      setExpandedNodeIds(cfg.expandStrategy === "folders" ? getFolders() : getAllContainers());
    },
    [getAllContainers, getFolders]
  );

  const toggleSpotlight = useCallback(() => {
    setIsSpotlightEnabled((prev) => {
      const next = !prev;
      setSpotlightOption(next);
      return next;
    });
  }, [setSpotlightOption]);

  const collapseAll = useCallback(() => {
    const next = new Set<string>();
    if (rootId) next.add(rootId);
    setExpandedNodeIds(next);
  }, [rootId]);

  const collapseToFiles = useCallback(() => {
    setExpandedNodeIds(getFolders());
  }, [getFolders]);

  const expandAll = useCallback(() => {
    setExpandedNodeIds(getAllContainers());
  }, [getAllContainers]);

  const focusOnNode = useCallback(
    (nodeId: string) => {
      const targetNode = nodeMap.get(nodeId);
      if (targetNode) {
        const path = getBreadcrumbPath(targetNode, rootId, parentMap, nodeMap);
        if (path.length > 1) {
          setExpandedNodeIds((prev) => {
            const next = new Set(prev);
            path.forEach((ancestor) => {
              if (ancestor.id !== nodeId) {
                next.add(ancestor.id);
              }
            });
            return next;
          });
        }
      }

      setTimeout(() => {
        const node = nodeMap.get(nodeId) || null;
        setSelectedNode(node);
        onSelectNodeRef.current?.(node);
        focusInNetwork(nodeId);
      }, 50);
    },
    [nodeMap, rootId, parentMap, focusInNetwork]
  );

  useEffect(() => {
    if (externalSelectedNodeId) {
      focusOnNode(externalSelectedNodeId);
    }
  }, [externalSelectedNodeId, focusOnNode]);

  const traceCallChain = useCallback(
    (node: GraphNode) => {
      const chain = new Set<string>([node.id]);
      getBreadcrumbPath(node, rootId, parentMap, nodeMap).forEach((n) => chain.add(n.id));
      const detail = nodeDetailsMap.get(node.id);
      if (detail) {
        detail.calls.forEach((c) => chain.add(c.id));
        detail.callers.forEach((c) => chain.add(c.id));
        detail.defines.forEach((d) => chain.add(d.id));
        detail.imports.forEach((i) => chain.add(i.id));
      }
      setHighlightedChain(chain);
    },
    [nodeDetailsMap, rootId, parentMap, nodeMap]
  );

  const searchResults = useMemo(
    () => searchGraphNodes(data.nodes, searchQuery),
    [data.nodes, searchQuery]
  );
  const mostConnectedNodes = useMemo(
    () => getMostConnectedNodes(data.nodes, nodeDegrees),
    [data.nodes, nodeDegrees]
  );

  const selectedDetails = selectedNode ? nodeDetailsMap.get(selectedNode.id) : null;
  const selectedPalette = selectedNode
    ? COMMUNITY_PALETTE[communityMap.get(selectedNode.id) ?? 0]
    : COMMUNITY_PALETTE[0];
  const breadcrumbPath = useMemo(
    () => getBreadcrumbPath(selectedNode, rootId, parentMap, nodeMap),
    [selectedNode, rootId, parentMap, nodeMap]
  );

  const handleCloseInspector = useCallback(() => {
    setSelectedNode(null);
    unselectAll();
    onSelectNodeRef.current?.(null);
  }, [unselectAll]);

  const handleTogglePhysics = useCallback(() => {
    const next = !isPhysicsActive;
    setIsPhysicsActive(next);
    setPhysicsOption(next);
  }, [isPhysicsActive, setPhysicsOption]);

  return (
    <div className="w-full h-full flex flex-col relative select-none font-sans overflow-hidden bg-[#090a0f]">
      <GraphToolbar
        searchQuery={searchQuery}
        isSearching={isSearching}
        searchResults={searchResults}
        activePreset={activePreset}
        isSpotlightEnabled={isSpotlightEnabled}
        onSearchQueryChange={setSearchQuery}
        onSetIsSearching={setIsSearching}
        onSelectSearchResult={focusOnNode}
        onApplyPreset={applyPreset}
        onToggleSpotlight={toggleSpotlight}
        onCollapseAll={collapseAll}
        onCollapseToFiles={collapseToFiles}
        onExpandAll={expandAll}
        controlsProps={{
          zoomBadgeRef,
          isPhysicsActive,
          isDrawerOpen,
          activeFilterCount,
          hasHighlightedChain: highlightedChain !== null,
          onFitView: fitView,
          onZoomOut: () => handleZoom("out"),
          onResetZoom: resetZoom,
          onZoomIn: () => handleZoom("in"),
          onResetFlowHighlight: () => setHighlightedChain(null),
          onTogglePhysics: handleTogglePhysics,
          onToggleDrawer: () => setIsDrawerOpen((prev) => !prev),
        }}
      />

      <div className="flex-1 relative overflow-hidden flex">
        <div
          ref={containerRef}
          style={CANVAS_THEMES[canvasTheme].style}
          className="flex-1 h-full w-full cursor-grab active:cursor-grabbing transition-colors duration-150"
        />

        {isDrawerOpen && (
          <aside className="w-80 md:w-92 border-l border-white/[0.06] bg-[#0e1017]/95 backdrop-blur-md h-full flex flex-col z-30 shadow-2xl transition-all duration-200">
            {selectedNode ? (
              <NodeInspector
                selectedNode={selectedNode}
                selectedDetails={selectedDetails}
                selectedPalette={selectedPalette}
                breadcrumbPath={breadcrumbPath}
                childCount={childrenMap.get(selectedNode.id)?.length || 0}
                isExpanded={expandedNodeIds.has(selectedNode.id)}
                degree={nodeDegrees.get(selectedNode.id) || 0}
                onClose={handleCloseInspector}
                onFocusNode={focusOnNode}
                onToggleExpand={toggleExpand}
                onTraceCallChain={traceCallChain}
              />
            ) : (
              <CommunityLegend
                nodes={data.nodes}
                activeFilterCount={activeFilterCount}
                selectedNodeCategories={selectedNodeCategories}
                selectedEdgeTypes={selectedEdgeTypes}
                nodeCategoryCounts={nodeCategoryCounts}
                edgeCategoryCounts={edgeCategoryCounts}
                mostConnectedNodes={mostConnectedNodes}
                nodeDegrees={nodeDegrees}
                communities={communities}
                communityMap={communityMap}
                selectedCommunity={selectedCommunity}
                onResetAllFilters={resetAllFilters}
                onToggleNodeCategory={toggleNodeCategory}
                onIsolateNodeCategory={isolateNodeCategory}
                onSelectAllNodeCategories={selectAllNodeCategories}
                onToggleEdgeType={toggleEdgeType}
                onIsolateEdgeType={isolateEdgeType}
                onSelectAllEdgeTypes={selectAllEdgeTypes}
                onFocusNode={focusOnNode}
                onSelectCommunity={setSelectedCommunity}
              />
            )}
          </aside>
        )}
      </div>
    </div>
  );
};
