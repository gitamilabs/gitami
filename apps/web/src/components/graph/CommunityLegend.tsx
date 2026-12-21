"use client";

import React, { useMemo } from "react";
import { Filter } from "lucide-react";
import type { GraphNode } from "../../lib/types";
import {
  ALL_EDGE_CATEGORIES,
  ALL_NODE_CATEGORIES,
  COMMUNITY_PALETTE,
  getCommunityName,
  type EdgeCategory,
  type NodeCategory,
} from "./graphUtils";

export interface CommunityLegendProps {
  nodes: readonly GraphNode[];
  activeFilterCount: number;
  selectedNodeCategories: Set<NodeCategory>;
  selectedEdgeTypes: Set<EdgeCategory>;
  nodeCategoryCounts: Record<NodeCategory, number>;
  edgeCategoryCounts: Record<EdgeCategory, number>;
  mostConnectedNodes: GraphNode[];
  nodeDegrees: Map<string, number>;
  communities: string[];
  communityMap: Map<string, number>;
  selectedCommunity: string | null;
  onResetAllFilters: () => void;
  onToggleNodeCategory: (cat: NodeCategory) => void;
  onIsolateNodeCategory: (cat: NodeCategory) => void;
  onSelectAllNodeCategories: () => void;
  onToggleEdgeType: (edgeType: EdgeCategory) => void;
  onIsolateEdgeType: (edgeType: EdgeCategory) => void;
  onSelectAllEdgeTypes: () => void;
  onFocusNode: (nodeId: string) => void;
  onSelectCommunity: (community: string | null) => void;
}

export const CommunityLegend: React.FC<CommunityLegendProps> = ({
  nodes,
  activeFilterCount,
  selectedNodeCategories,
  selectedEdgeTypes,
  nodeCategoryCounts,
  edgeCategoryCounts,
  mostConnectedNodes,
  nodeDegrees,
  communities,
  communityMap,
  selectedCommunity,
  onResetAllFilters,
  onToggleNodeCategory,
  onIsolateNodeCategory,
  onSelectAllNodeCategories,
  onToggleEdgeType,
  onIsolateEdgeType,
  onSelectAllEdgeTypes,
  onFocusNode,
  onSelectCommunity,
}) => {
  const { communityCounts, communityColors } = useMemo(() => {
    const counts = new Map<string, number>();
    const colors = new Map<string, string>();
    for (const n of nodes) {
      const name = getCommunityName(n);
      counts.set(name, (counts.get(name) || 0) + 1);
      if (n.communityColor && !colors.has(name)) {
        colors.set(name, n.communityColor);
      }
    }
    return { communityCounts: counts, communityColors: colors };
  }, [nodes]);

  return (
    <div className="h-full flex flex-col divide-y divide-white/[0.06] text-xs font-mono animate-fade-in overflow-y-auto">
      {/* Active Filter Banner if filtered */}
      {activeFilterCount > 0 && (
        <div className="p-3 bg-amber-500/10 border-b border-amber-500/20 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1.5 min-w-0 pr-2">
            <Filter className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="text-amber-300 font-semibold text-[11px] truncate">
              {activeFilterCount} active filter{activeFilterCount > 1 ? "s" : ""}
            </span>
          </div>
          <button
            onClick={onResetAllFilters}
            className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-[10px] border border-amber-500/30 cursor-pointer shrink-0"
          >
            Reset All
          </button>
        </div>
      )}

      {/* Node Kinds Filter */}
      <div className="p-3.5 space-y-2 shrink-0">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase font-bold text-zinc-500 tracking-wider">
            Node Kinds ({selectedNodeCategories.size}/{ALL_NODE_CATEGORIES.length})
          </span>
          <button
            onClick={onSelectAllNodeCategories}
            className="text-[10px] text-zinc-500 hover:text-zinc-300 cursor-pointer"
          >
            Select All
          </button>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {ALL_NODE_CATEGORIES.map((cat) => {
            const isSelected = selectedNodeCategories.has(cat.id);
            const count = nodeCategoryCounts[cat.id] || 0;
            return (
              <div
                key={`drawer-node-${cat.id}`}
                className={`group flex items-center justify-between px-2 py-1.5 rounded-md border text-[11px] transition-colors cursor-pointer ${
                  isSelected
                    ? "bg-white/[0.04] border-white/[0.12] text-zinc-200"
                    : "bg-white/[0.01] border-white/[0.04] text-zinc-500 opacity-60"
                }`}
                onClick={() => onToggleNodeCategory(cat.id)}
              >
                <div className="flex items-center gap-1.5 min-w-0 pr-1">
                  <span className="text-xs">{cat.icon}</span>
                  <span className="truncate">{cat.label}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-[10px] text-zinc-500 font-mono">{count}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onIsolateNodeCategory(cat.id);
                    }}
                    className="text-[9px] uppercase px-1 py-0.2 rounded bg-white/[0.06] hover:bg-white/[0.15] text-zinc-400 hover:text-white hidden group-hover:inline-block cursor-pointer"
                    title={`Show only ${cat.label}`}
                  >
                    only
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Interactive Edge Types & Legend */}
      <div className="p-3.5 space-y-2 shrink-0">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase font-bold text-zinc-500 tracking-wider">
            Edge Types ({selectedEdgeTypes.size}/{ALL_EDGE_CATEGORIES.length})
          </span>
          <button
            onClick={onSelectAllEdgeTypes}
            className="text-[10px] text-zinc-500 hover:text-zinc-300 cursor-pointer"
          >
            Select All
          </button>
        </div>
        <div className="space-y-1.5">
          {ALL_EDGE_CATEGORIES.map((edge) => {
            const isSelected = selectedEdgeTypes.has(edge.id);
            const count = edgeCategoryCounts[edge.id] || 0;
            return (
              <div
                key={`drawer-edge-${edge.id}`}
                onClick={() => onToggleEdgeType(edge.id)}
                className={`group flex items-center justify-between p-2 rounded-md border text-[11px] transition-colors cursor-pointer ${
                  isSelected
                    ? "bg-white/[0.04] border-white/[0.12] text-zinc-200"
                    : "bg-white/[0.01] border-white/[0.04] text-zinc-500 opacity-60"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0 pr-2">
                  <span className={`font-mono text-xs font-bold tracking-tighter ${edge.color}`}>
                    {edge.symbol}
                  </span>
                  <div className="min-w-0">
                    <span className="block truncate font-semibold">{edge.label}</span>
                    <span className="text-[9px] text-zinc-500 block truncate font-mono">
                      {edge.desc}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[10px] text-zinc-400 font-mono font-semibold">{count}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onIsolateEdgeType(edge.id);
                    }}
                    className="text-[9px] uppercase px-1.5 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.15] text-zinc-400 hover:text-white hidden group-hover:inline-block cursor-pointer"
                    title={`Show only ${edge.label}`}
                  >
                    only
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        <div className="text-[10px] text-zinc-500 space-y-0.5 pt-1">
          <p>• <span className="text-zinc-400">Click edge</span> to toggle visibility</p>
          <p>• <span className="text-zinc-400">Single-click node</span>: select & inspect</p>
          <p>• <span className="text-zinc-400">Double-click node</span>: expand / collapse</p>
        </div>
      </div>

      {/* Most Connected Panel */}
      <div className="p-3.5 flex-1 min-h-[160px] flex flex-col">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10px] uppercase font-bold text-zinc-500 tracking-wider">
            Most connected
          </span>
          <span className="text-[10px] text-zinc-600">Top 15</span>
        </div>
        <div className="flex-1 overflow-y-auto space-y-1 pr-1 max-h-48">
          {mostConnectedNodes.map((n, idx) => {
            const deg = nodeDegrees.get(n.id) || 0;
            const cIdx = communityMap.get(n.id) ?? 0;
            const pal = COMMUNITY_PALETTE[cIdx];
            const isInferred = n.props?.provenance === "INFERRED" || n.type === "Inferred";

            return (
              <button
                key={`most-connected-${n.id}-${idx}`}
                onClick={() => onFocusNode(n.id)}
                className="w-full text-left px-2.5 py-1.5 rounded bg-[#11131a] hover:bg-white/[0.05] border border-white/[0.05] hover:border-white/[0.12] flex items-center justify-between text-[11px] transition-colors cursor-pointer group"
              >
                <div className="flex items-center gap-2 min-w-0 pr-2">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: pal?.bg }}
                  />
                  <span className="text-zinc-300 group-hover:text-white truncate font-medium">
                    {n.label || n.id}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {isInferred && (
                    <span className="text-[9px] px-1 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20">
                      inf
                    </span>
                  )}
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white/[0.04] text-zinc-400 group-hover:text-zinc-200">
                    {deg}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Code Area Legend & Filter Panel */}
      <div className="p-3.5 max-h-56 overflow-y-auto shrink-0">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10px] uppercase font-bold text-zinc-500 tracking-wider">
            Code Areas ({communities.length})
          </span>
          {selectedCommunity && (
            <button
              onClick={() => onSelectCommunity(null)}
              className="text-[10px] text-amber-400 hover:text-amber-300 underline cursor-pointer"
            >
              Show All
            </button>
          )}
        </div>
        <div className="space-y-1.5">
          {communities.map((comm, idx) => {
            const pal = COMMUNITY_PALETTE[idx % COMMUNITY_PALETTE.length];
            const dotColor = communityColors.get(comm) || pal?.bg;
            const count = communityCounts.get(comm) || 0;
            const isSelected = selectedCommunity === comm;
            return (
              <button
                key={`comm-${comm}-${idx}`}
                onClick={() => onSelectCommunity(isSelected ? null : comm)}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded border text-[11px] transition-colors cursor-pointer text-left ${
                  isSelected
                    ? "bg-indigo-500/20 border-indigo-500/50 text-indigo-200"
                    : "bg-white/[0.02] border-white/[0.04] hover:bg-white/[0.05] hover:border-white/[0.1] text-zinc-300"
                }`}
                title={isSelected ? "Click to show all areas" : `Click to isolate ${comm}`}
              >
                <div className="flex items-center gap-2 min-w-0 pr-2">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: dotColor }}
                  />
                  <span className="truncate">{comm}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {isSelected && (
                    <span className="text-[9px] uppercase px-1 rounded bg-indigo-500/30 text-indigo-300 font-bold">
                      isolated
                    </span>
                  )}
                  <span className="text-[10px] text-zinc-500 font-mono font-semibold">{count}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
