"use client";

import dynamic from "next/dynamic";
import React from "react";
import type { GraphData, GraphNode } from "../../lib/types";

const VisGraph = dynamic(
  () => import("./VisGraph").then((mod) => mod.VisGraph),
  {
    ssr: false,
    loading: () => (
      <div className="flex-1 h-full w-full flex items-center justify-center bg-[#0c0d12]">
        <div className="flex flex-col items-center gap-2">
          <div className="w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
          <span className="text-xs font-mono text-zinc-500">Loading Software Graph...</span>
        </div>
      </div>
    ),
  }
);

interface InteractiveGraphProps {
  data: GraphData;
  onSelectNode?: (node: GraphNode | null) => void;
  selectedNodeId?: string | null;
}

export const InteractiveGraph: React.FC<InteractiveGraphProps> = (props) => {
  return <VisGraph {...props} />;
};
