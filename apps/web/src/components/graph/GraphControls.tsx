"use client";

import React, { type RefObject } from "react";
import {
  Maximize2,
  Pause,
  Play,
  SlidersHorizontal,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

export interface GraphControlsProps {
  zoomBadgeRef: RefObject<HTMLButtonElement | null>;
  isPhysicsActive: boolean;
  isDrawerOpen: boolean;
  activeFilterCount: number;
  hasHighlightedChain: boolean;
  onFitView: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onZoomIn: () => void;
  onResetFlowHighlight: () => void;
  onTogglePhysics: () => void;
  onToggleDrawer: () => void;
}

export const GraphControls: React.FC<GraphControlsProps> = ({
  zoomBadgeRef,
  isPhysicsActive,
  isDrawerOpen,
  activeFilterCount,
  hasHighlightedChain,
  onFitView,
  onZoomOut,
  onResetZoom,
  onZoomIn,
  onResetFlowHighlight,
  onTogglePhysics,
  onToggleDrawer,
}) => {
  return (
    <div className="flex items-center gap-1.5 shrink-0">
      {/* Fit to View */}
      <button
        onClick={onFitView}
        className="p-1.5 rounded-md bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06] text-zinc-400 hover:text-white text-xs transition-colors cursor-pointer"
        title="Fit to View"
      >
        <Maximize2 className="w-3.5 h-3.5" />
      </button>

      {/* Zoom Out */}
      <button
        onClick={onZoomOut}
        className="p-1.5 rounded-md bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06] text-zinc-400 hover:text-white text-xs transition-colors cursor-pointer"
        title="Zoom Out"
      >
        <ZoomOut className="w-3.5 h-3.5" />
      </button>

      {/* Zoom Percentage (Click to reset to 100%) */}
      <button
        ref={zoomBadgeRef}
        onClick={onResetZoom}
        className="px-2 py-1 rounded-md bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06] text-zinc-400 hover:text-white text-[11px] font-mono transition-colors cursor-pointer min-w-11 text-center"
        title="Click to Reset Zoom to 100%"
      >
        100%
      </button>

      {/* Zoom In */}
      <button
        onClick={onZoomIn}
        className="p-1.5 rounded-md bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06] text-zinc-400 hover:text-white text-xs transition-colors cursor-pointer"
        title="Zoom In"
      >
        <ZoomIn className="w-3.5 h-3.5" />
      </button>

      {/* Reset Dimming / Highlight */}
      {hasHighlightedChain && (
        <button
          onClick={onResetFlowHighlight}
          className="px-2 py-1 rounded-md bg-purple-500/20 hover:bg-purple-500/30 border border-purple-500/30 text-purple-300 text-[10px] font-mono transition-colors cursor-pointer"
          title="Reset Flow Highlight"
        >
          Reset Flow
        </button>
      )}

      {/* Physics Play/Pause */}
      <button
        onClick={onTogglePhysics}
        className={`p-1.5 rounded-md border text-xs transition-colors cursor-pointer ${
          isPhysicsActive
            ? "bg-indigo-500/20 border-indigo-500/40 text-indigo-300"
            : "bg-white/[0.03] border-white/[0.06] text-zinc-400 hover:text-white"
        }`}
        title={isPhysicsActive ? "Pause Physics Simulation (Static Mode)" : "Resume Physics Simulation"}
      >
        {isPhysicsActive ? <Pause className="w-3.5 h-3.5 text-indigo-400" /> : <Play className="w-3.5 h-3.5" />}
      </button>

      <div className="h-4 w-px bg-white/[0.08]" />

      {/* Sidebar Toggle Button (Filters & Details) */}
      <button
        onClick={onToggleDrawer}
        className={`px-2.5 py-1 rounded-md border text-xs font-mono flex items-center gap-1.5 transition-colors cursor-pointer ${
          isDrawerOpen
            ? "bg-white/[0.08] border-white/20 text-white shadow-sm"
            : activeFilterCount > 0
            ? "bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25 shadow-sm shadow-amber-500/10"
            : "bg-white/[0.03] border-white/[0.08] text-zinc-400 hover:text-white hover:bg-white/[0.06]"
        }`}
        title={isDrawerOpen ? "Close Filters & Info Sidebar" : "Open Filters & Info Sidebar"}
      >
        <SlidersHorizontal className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">Filters</span>
        {activeFilterCount > 0 && (
          <span className="px-1.5 py-0.2 rounded-full bg-amber-400 text-black text-[10px] font-bold">
            {activeFilterCount}
          </span>
        )}
      </button>
    </div>
  );
};
