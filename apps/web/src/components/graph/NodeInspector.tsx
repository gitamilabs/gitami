"use client";

import React from "react";
import {
  ChevronRight,
  Crosshair,
  FileCode,
  FolderMinus,
  FolderPlus,
  X,
} from "lucide-react";
import type { GraphNode } from "../../lib/types";
import type { CommunityPaletteEntry, NodeDetails } from "./graphUtils";

export interface NodeInspectorProps {
  selectedNode: GraphNode;
  selectedDetails: NodeDetails | null | undefined;
  selectedPalette: CommunityPaletteEntry | undefined;
  breadcrumbPath: GraphNode[];
  childCount: number;
  isExpanded: boolean;
  degree: number;
  onClose: () => void;
  onFocusNode: (nodeId: string) => void;
  onToggleExpand: (nodeId: string) => void;
  onTraceCallChain: (node: GraphNode) => void;
}

export const NodeInspector: React.FC<NodeInspectorProps> = ({
  selectedNode,
  selectedDetails,
  selectedPalette,
  breadcrumbPath,
  childCount,
  isExpanded,
  degree,
  onClose,
  onFocusNode,
  onToggleExpand,
  onTraceCallChain,
}) => {
  const pathLocation =
    (typeof selectedNode.props?.file_path === "string" ? selectedNode.props.file_path : undefined) ||
    (typeof selectedNode.props?.path === "string" ? selectedNode.props.path : undefined) ||
    selectedNode.path;

  return (
    <div className="h-full flex flex-col animate-fade-in">
      <div className="p-4 border-b border-white/[0.06] space-y-2">
        <div className="flex items-center justify-between">
          <button
            onClick={onClose}
            className="text-[10px] font-mono text-zinc-400 hover:text-white flex items-center gap-1 transition-colors cursor-pointer"
          >
            <span>← Back to Overview</span>
          </button>
          <button
            onClick={onClose}
            className="text-zinc-500 hover:text-zinc-300 p-1 rounded hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Breadcrumb Navigation Trail */}
        {breadcrumbPath.length > 1 && (
          <div className="flex items-center flex-wrap gap-1 text-[10px] font-mono text-zinc-400 py-1 px-2 rounded bg-white/[0.02] border border-white/[0.04]">
            {breadcrumbPath.map((crumb, idx) => (
              <React.Fragment key={crumb.id}>
                {idx > 0 && <span className="text-zinc-600">/</span>}
                <button
                  onClick={() => onFocusNode(crumb.id)}
                  className={`hover:text-white transition-colors cursor-pointer truncate max-w-28 ${
                    crumb.id === selectedNode.id
                      ? "text-indigo-400 font-semibold"
                      : "text-zinc-400 hover:underline"
                  }`}
                  title={crumb.id}
                >
                  {crumb.label || crumb.id}
                </button>
              </React.Fragment>
            ))}
          </div>
        )}

        {/* Node Header */}
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: selectedPalette?.bg }}
              />
              <span className="text-xs font-mono font-bold text-white uppercase tracking-wider truncate">
                {selectedNode.type}
              </span>
              {selectedNode.props?.provenance === "INFERRED" && (
                <span className="text-[9px] px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 font-mono font-semibold">
                  INFERRED
                </span>
              )}
            </div>
            <h3 className="text-sm font-bold text-white font-mono truncate mt-1">
              {selectedNode.label || selectedNode.id}
            </h3>
          </div>
        </div>
      </div>

      {/* Inspector Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs font-mono">
        {/* Interactive Collapse / Expand Action Button if container */}
        {childCount > 0 && (
          <button
            onClick={() => onToggleExpand(selectedNode.id)}
            className={`w-full py-2 px-3 rounded-md border font-mono text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer ${
              isExpanded
                ? "bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/30 text-amber-300"
                : "bg-indigo-500/15 hover:bg-indigo-500/25 border-indigo-500/30 text-indigo-300"
            }`}
          >
            {isExpanded ? (
              <>
                <FolderMinus className="w-3.5 h-3.5" />
                <span>
                  Collapse {selectedNode.type === "Directory" ? "Folder" : selectedNode.type || "Container"} ({childCount} items)
                </span>
              </>
            ) : (
              <>
                <FolderPlus className="w-3.5 h-3.5" />
                <span>
                  Expand {selectedNode.type === "Directory" ? "Folder" : selectedNode.type || "Container"} ({childCount} items)
                </span>
              </>
            )}
          </button>
        )}

        {/* Trace Flow Chain Action Button */}
        <button
          onClick={() => onTraceCallChain(selectedNode)}
          className="w-full py-2 px-3 rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-300 font-mono text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          <Crosshair className="w-3.5 h-3.5" />
          <span>Trace Upstream & Downstream Flow</span>
        </button>

        {/* File / Directory Location */}
        {pathLocation && (
          <div className="space-y-1">
            <span className="text-[10px] text-zinc-500 uppercase tracking-wider block">
              Path Location
            </span>
            <div className="flex items-center gap-1.5 text-zinc-300 bg-[#11131a] p-2 rounded-md border border-white/[0.06] break-all text-[11px]">
              <FileCode className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>{pathLocation}</span>
            </div>
          </div>
        )}

        {/* Metrics: Degree & Containment */}
        <div className="grid grid-cols-2 gap-2 text-center">
          <div className="bg-[#11131a] border border-white/[0.06] rounded p-2">
            <span className="text-[10px] text-zinc-500 block uppercase">Degree</span>
            <span className="text-sm font-bold text-white mt-0.5 block">{degree}</span>
          </div>
          <div className="bg-[#11131a] border border-white/[0.06] rounded p-2">
            <span className="text-[10px] text-zinc-500 block uppercase">Contains</span>
            <span className="text-sm font-bold text-white mt-0.5 block">
              {childCount || selectedNode.childCount || 0} items
            </span>
          </div>
        </div>

        {/* Relationships: Defines / Contains */}
        {selectedDetails && selectedDetails.defines.length > 0 && (
          <RelationshipList
            title={`${selectedNode.type === "Directory" ? "Contained Files" : "Defines"} (${selectedDetails.defines.length})`}
            titleClassName="text-amber-400"
            items={selectedDetails.defines}
            keyPrefix="define"
            onFocusNode={onFocusNode}
          />
        )}

        {/* Relationships: Calls */}
        {selectedDetails && selectedDetails.calls.length > 0 && (
          <RelationshipList
            title={`Calls (${selectedDetails.calls.length})`}
            titleClassName="text-purple-400"
            items={selectedDetails.calls}
            keyPrefix="call"
            onFocusNode={onFocusNode}
          />
        )}

        {/* Relationships: Callers */}
        {selectedDetails && selectedDetails.callers.length > 0 && (
          <RelationshipList
            title={`Called By (${selectedDetails.callers.length})`}
            titleClassName="text-cyan-400"
            items={selectedDetails.callers}
            keyPrefix="caller"
            onFocusNode={onFocusNode}
          />
        )}

        {/* Relationships: Imports / Depends */}
        {selectedDetails && selectedDetails.imports.length > 0 && (
          <RelationshipList
            title={`Imports & Dependencies (${selectedDetails.imports.length})`}
            titleClassName="text-emerald-400"
            items={selectedDetails.imports}
            keyPrefix="import"
            onFocusNode={onFocusNode}
          />
        )}
      </div>
    </div>
  );
};

interface RelationshipListProps {
  title: string;
  titleClassName: string;
  items: GraphNode[];
  keyPrefix: string;
  onFocusNode: (nodeId: string) => void;
}

const RelationshipList: React.FC<RelationshipListProps> = ({
  title,
  titleClassName,
  items,
  keyPrefix,
  onFocusNode,
}) => (
  <div className="space-y-2">
    <span className={`text-[10px] uppercase tracking-wider block font-semibold ${titleClassName}`}>
      {title}
    </span>
    <div className="space-y-1 max-h-36 overflow-y-auto pr-1">
      {items.map((item, idx) => (
        <button
          key={`${keyPrefix}-${item.id}-${idx}`}
          onClick={() => onFocusNode(item.id)}
          className="w-full text-left p-1.5 rounded bg-[#11131a] hover:bg-white/[0.04] border border-white/[0.06] hover:border-white/[0.12] flex items-center justify-between text-[11px] text-zinc-300 transition-colors cursor-pointer"
        >
          <span className="truncate">{item.label || item.id}</span>
          <ChevronRight className="w-3 h-3 text-zinc-500 shrink-0" />
        </button>
      ))}
    </div>
  </div>
);
