"use client";

import React, { useEffect, useRef } from "react";
import {
  FolderMinus,
  FolderPlus,
  FolderTree,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type { GraphNode } from "../../lib/types";
import type { PresetType } from "./graphUtils";
import { GraphControls, type GraphControlsProps } from "./GraphControls";

export interface GraphToolbarProps {
  searchQuery: string;
  isSearching: boolean;
  searchResults: GraphNode[];
  activePreset: PresetType;
  isSpotlightEnabled: boolean;
  onSearchQueryChange: (query: string) => void;
  onSetIsSearching: (searching: boolean) => void;
  onSelectSearchResult: (nodeId: string) => void;
  onApplyPreset: (preset: PresetType) => void;
  onToggleSpotlight: () => void;
  onCollapseAll: () => void;
  onCollapseToFiles: () => void;
  onExpandAll: () => void;
  controlsProps: GraphControlsProps;
}

export const GraphToolbar: React.FC<GraphToolbarProps> = ({
  searchQuery,
  isSearching,
  searchResults,
  activePreset,
  isSpotlightEnabled,
  onSearchQueryChange,
  onSetIsSearching,
  onSelectSearchResult,
  onApplyPreset,
  onToggleSpotlight,
  onCollapseAll,
  onCollapseToFiles,
  onExpandAll,
  controlsProps,
}) => {
  const searchContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isSearching) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        onSetIsSearching(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [isSearching, onSetIsSearching]);

  return (
    <div className="h-12 border-b border-white/[0.06] bg-[#0c0d12]/90 backdrop-blur-md px-4 flex items-center justify-between shrink-0 z-20 gap-3">
      {/* Left: Search & Scope Filter */}
      <div className="flex items-center gap-2.5 flex-1 min-w-0">
        {/* Node Search Bar */}
        <div ref={searchContainerRef} className="relative w-52 sm:w-60">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-2.5 pointer-events-none" />
          <input
            type="text"
            placeholder="Search symbols, files, folders..."
            value={searchQuery}
            onChange={(e) => {
              onSearchQueryChange(e.target.value);
              if (!isSearching) onSetIsSearching(true);
            }}
            onFocus={() => onSetIsSearching(true)}
            onBlur={(e) => {
              if (
                searchContainerRef.current &&
                e.relatedTarget &&
                searchContainerRef.current.contains(e.relatedTarget as Node)
              ) {
                return;
              }
              onSetIsSearching(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                onSetIsSearching(false);
                e.currentTarget.blur();
              }
            }}
            className="w-full pl-8 pr-7 py-1 bg-white/[0.03] border border-white/[0.08] rounded-md text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-white/20 font-mono transition-colors"
          />
          {searchQuery && (
            <button
              onClick={() => onSearchQueryChange("")}
              className="absolute right-2 top-2 text-zinc-500 hover:text-zinc-300"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Search Dropdown */}
          {isSearching && searchResults.length > 0 && (
            <div className="absolute left-0 right-0 top-full mt-1 bg-[#11131a] border border-white/[0.08] rounded-lg shadow-2xl py-1 z-50 animate-fade-in divide-y divide-white/[0.04]">
              {searchResults.map((n) => (
                <button
                  key={n.id}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onSelectSearchResult(n.id);
                    onSetIsSearching(false);
                    onSearchQueryChange("");
                  }}
                  className="w-full px-3 py-2 text-left hover:bg-white/[0.04] flex items-center justify-between text-xs transition-colors cursor-pointer"
                >
                  <div className="min-w-0 pr-2">
                    <span className="font-mono text-zinc-200 block truncate">{n.label || n.id}</span>
                    <span className="text-[10px] text-zinc-500 block font-mono truncate">
                      {n.props?.file_path || n.id}
                    </span>
                  </div>
                  <span className="text-[10px] font-mono uppercase px-1 py-0.5 rounded bg-white/[0.04] text-zinc-400 border border-white/[0.06] shrink-0">
                    {n.type}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* View Presets */}
        <div className="flex items-center gap-1 bg-white/[0.03] p-0.5 rounded-md border border-white/[0.06] text-xs shrink-0">
          <button
            onClick={() => onApplyPreset("architecture")}
            className={`px-2 py-0.5 rounded font-mono text-[10px] flex items-center gap-1 transition-colors cursor-pointer ${
              activePreset === "architecture"
                ? "bg-amber-500/20 text-amber-300 font-semibold border border-amber-500/30 shadow-sm shadow-amber-500/10"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
            title="Architecture view: Folders, Files, and Package dependencies"
          >
            <span>🏛️</span>
            <span className="hidden sm:inline">Architecture</span>
          </button>
          <button
            onClick={() => onApplyPreset("callGraph")}
            className={`px-2 py-0.5 rounded font-mono text-[10px] flex items-center gap-1 transition-colors cursor-pointer ${
              activePreset === "callGraph"
                ? "bg-purple-500/20 text-purple-300 font-semibold border border-purple-500/30 shadow-sm shadow-purple-500/10"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
            title="Call Flow: Functions, Methods, and execution call lines"
          >
            <span>⚡</span>
            <span className="hidden sm:inline">Call Flow</span>
          </button>
          <button
            onClick={() => onApplyPreset("dataModels")}
            className={`px-2 py-0.5 rounded font-mono text-[10px] flex items-center gap-1 transition-colors cursor-pointer ${
              activePreset === "dataModels"
                ? "bg-sky-500/20 text-sky-300 font-semibold border border-sky-500/30 shadow-sm shadow-sky-500/10"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
            title="Data Models: Classes, Schemas, Enums, and inheritance"
          >
            <span>🔷</span>
            <span className="hidden sm:inline">Data Models</span>
          </button>
          <button
            onClick={() => onApplyPreset("all")}
            className={`px-2 py-0.5 rounded font-mono text-[10px] flex items-center gap-1 transition-colors cursor-pointer ${
              activePreset === "all"
                ? "bg-indigo-500/20 text-indigo-300 font-semibold border border-indigo-500/30"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
            title="Full Graph: All nodes and relationships"
          >
            <span>🌐</span>
            <span className="hidden sm:inline">All</span>
          </button>
        </div>

        {/* Hover Spotlight Toggle */}
        <button
          onClick={onToggleSpotlight}
          className={`px-2 py-1 rounded-md border text-xs font-mono flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
            isSpotlightEnabled
              ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25 shadow-sm shadow-emerald-500/10"
              : "bg-white/[0.03] border-white/[0.08] text-zinc-500 hover:text-zinc-300"
          }`}
          title="Spotlight: Hovering over any node dims unrelated nodes and highlights connected paths"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">Spotlight</span>
        </button>

        {/* Collapsible Hierarchy Controls */}
        <div className="flex items-center gap-1 bg-white/[0.03] p-0.5 rounded-md border border-white/[0.06] text-xs shrink-0">
          <button
            onClick={onCollapseAll}
            className="px-2 py-0.5 rounded font-mono text-[10px] text-zinc-400 hover:text-amber-300 hover:bg-white/[0.04] transition-colors flex items-center gap-1 cursor-pointer"
            title="Collapse all folders to root view"
          >
            <FolderMinus className="w-3 h-3 text-amber-400" />
            <span className="hidden xl:inline">Root</span>
          </button>
          <button
            onClick={onCollapseToFiles}
            className="px-2 py-0.5 rounded font-mono text-[10px] text-zinc-400 hover:text-sky-300 hover:bg-white/[0.04] transition-colors flex items-center gap-1 cursor-pointer"
            title="Expand folders but collapse files (Architecture view)"
          >
            <FolderTree className="w-3 h-3 text-sky-400" />
            <span className="hidden xl:inline">Files</span>
          </button>
          <button
            onClick={onExpandAll}
            className="px-2 py-0.5 rounded font-mono text-[10px] text-zinc-400 hover:text-emerald-300 hover:bg-white/[0.04] transition-colors flex items-center gap-1 cursor-pointer"
            title="Expand all folders and files"
          >
            <FolderPlus className="w-3 h-3 text-emerald-400" />
            <span className="hidden xl:inline">All</span>
          </button>
        </div>
      </div>

      {/* Right: Canvas Controls & Sidebar Toggle */}
      <GraphControls {...controlsProps} />
    </div>
  );
};
