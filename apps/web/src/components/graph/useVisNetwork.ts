"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { DataSet } from "vis-data";
import { Network, type Edge, type Node, type Options } from "vis-network/standalone";
import type { GraphData, GraphNode } from "../../lib/types";
import {
  computeDataSetDiff,
  type VisGraphEdge,
  type VisGraphNode,
} from "./graphUtils";

interface VisPointerEvent {
  nodes?: Array<string | number>;
  pointer?: {
    canvas?: { x: number; y: number };
  };
}

interface VisZoomEvent {
  scale: number;
}

interface DragGroupState {
  parentId: string;
  offsets: { id: string; dx: number; dy: number }[];
}

export interface UseVisNetworkParams {
  containerRef: RefObject<HTMLDivElement | null>;
  zoomBadgeRef: RefObject<HTMLButtonElement | null>;
  data: GraphData;
  visNodes: VisGraphNode[];
  visEdges: VisGraphEdge[];
  isPhysicsActive: boolean;
  isSpotlightEnabled: boolean;
  parentMap: Map<string, string>;
  nodeMap: Map<string, GraphNode>;
  childrenMap: Map<string, string[]>;
  initialPositionsMap: Map<string, { x: number; y: number }>;
  isAllowedAndVisible: (nodeId: string) => boolean;
  onSelectNodeRef: RefObject<((node: GraphNode | null) => void) | undefined>;
  onSelectNodeInternal: (node: GraphNode | null, openDrawer?: boolean) => void;
  onToggleExpand: (nodeId: string) => void;
  onPhysicsChange: (active: boolean) => void;
}

export interface UseVisNetworkReturn {
  handleZoom: (direction: "in" | "out") => void;
  fitView: () => void;
  resetZoom: () => void;
  unselectAll: () => void;
  setSpotlightOption: (enabled: boolean) => void;
  setPhysicsOption: (enabled: boolean) => void;
  focusInNetwork: (nodeId: string) => void;
}

const MIN_SCALE = 0.06;
const MAX_SCALE = 3.2;

export function useVisNetwork({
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
  onSelectNodeInternal,
  onToggleExpand,
  onPhysicsChange,
}: UseVisNetworkParams): UseVisNetworkReturn {
  const networkRef = useRef<Network | null>(null);
  const nodesDataSetRef = useRef<DataSet<Node, "id"> | null>(null);
  const edgesDataSetRef = useRef<DataSet<Edge, "id"> | null>(null);
  const prevDataRef = useRef<GraphData>(data);
  const dragGroupRef = useRef<DragGroupState | null>(null);

  const nodeMapRef = useRef(nodeMap);
  nodeMapRef.current = nodeMap;
  const childrenMapRef = useRef(childrenMap);
  childrenMapRef.current = childrenMap;
  const isAllowedAndVisibleRef = useRef(isAllowedAndVisible);
  isAllowedAndVisibleRef.current = isAllowedAndVisible;
  const toggleExpandRef = useRef(onToggleExpand);
  toggleExpandRef.current = onToggleExpand;
  const onSelectNodeInternalRef = useRef(onSelectNodeInternal);
  onSelectNodeInternalRef.current = onSelectNodeInternal;
  const onPhysicsChangeRef = useRef(onPhysicsChange);
  onPhysicsChangeRef.current = onPhysicsChange;
  const isPhysicsActiveRef = useRef(isPhysicsActive);
  isPhysicsActiveRef.current = isPhysicsActive;
  const isSpotlightEnabledRef = useRef(isSpotlightEnabled);
  isSpotlightEnabledRef.current = isSpotlightEnabled;

  const updateZoomBadge = useCallback(
    (scale: number) => {
      if (zoomBadgeRef.current) {
        zoomBadgeRef.current.textContent = `${Math.round(scale * 100)}%`;
      }
    },
    [zoomBadgeRef]
  );

  const handleZoom = useCallback(
    (direction: "in" | "out") => {
      const network = networkRef.current;
      if (!network) return;
      const currentScale = network.getScale();
      const currentPosition = network.getViewPosition();
      const factor = direction === "in" ? 1.45 : 1 / 1.45;
      const targetScale = Math.min(Math.max(currentScale * factor, MIN_SCALE), MAX_SCALE);

      network.moveTo({
        position: currentPosition,
        scale: targetScale,
        animation: { duration: 180, easingFunction: "easeInOutQuad" },
      });
      updateZoomBadge(targetScale);
    },
    [updateZoomBadge]
  );

  const fitView = useCallback(() => {
    const network = networkRef.current;
    if (!network) return;
    network.fit({ animation: { duration: 400, easingFunction: "easeInOutQuad" } });
    setTimeout(() => {
      if (networkRef.current) {
        updateZoomBadge(networkRef.current.getScale());
      }
    }, 450);
  }, [updateZoomBadge]);

  const resetZoom = useCallback(() => {
    const network = networkRef.current;
    if (!network) return;
    const currentPos = network.getViewPosition();
    network.moveTo({
      position: currentPos,
      scale: 1.0,
      animation: { duration: 250, easingFunction: "easeInOutQuad" },
    });
    updateZoomBadge(1.0);
  }, [updateZoomBadge]);

  const unselectAll = useCallback(() => {
    networkRef.current?.unselectAll();
  }, []);

  const setSpotlightOption = useCallback((enabled: boolean) => {
    networkRef.current?.setOptions({
      interaction: {
        hoverConnectedEdges: enabled,
      },
    });
  }, []);

  const setPhysicsOption = useCallback((enabled: boolean) => {
    const network = networkRef.current;
    if (!network) return;
    network.setOptions({ physics: { enabled } });
    if (enabled) {
      network.startSimulation();
    }
  }, []);

  const focusInNetwork = useCallback((nodeId: string) => {
    const network = networkRef.current;
    if (!network) return;
    network.selectNodes([nodeId]);
    network.focus(nodeId, {
      scale: 1.2,
      animation: { duration: 350, easingFunction: "easeInOutQuad" },
    });
  }, []);

  const getVisibleDescendants = useCallback((parentId: string): string[] => {
    const descendants: string[] = [];
    const queue = [parentId];
    const seen = new Set<string>([parentId]);
    while (queue.length > 0) {
      const curr = queue.shift();
      if (!curr) continue;
      const children = childrenMapRef.current.get(curr) || [];
      for (const childId of children) {
        if (!seen.has(childId) && isAllowedAndVisibleRef.current(childId)) {
          seen.add(childId);
          descendants.push(childId);
          queue.push(childId);
        }
      }
    }
    return descendants;
  }, []);

  // Smooth, device-independent zoom listener for mouse wheel & trackpad
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onWheel = (e: WheelEvent) => {
      const network = networkRef.current;
      if (!network) return;

      e.preventDefault();
      e.stopPropagation();

      const currentScale = network.getScale();
      let delta = e.deltaY;
      if (e.deltaMode === 1) delta *= 30;
      else if (e.deltaMode === 2) delta *= 400;

      const speed = Math.abs(delta) > 50 ? 0.0035 : 0.008;
      const zoomFactor = Math.exp(-delta * speed);
      const targetScale = Math.min(Math.max(currentScale * zoomFactor, MIN_SCALE), MAX_SCALE);

      if (Math.abs(targetScale - currentScale) < 0.00001) return;

      const rect = container.getBoundingClientRect();
      const pointerDOM = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };

      const pointerCanvas = network.DOMtoCanvas(pointerDOM);
      const offsetDOM = {
        x: pointerDOM.x - rect.width / 2,
        y: pointerDOM.y - rect.height / 2,
      };

      network.moveTo({
        position: pointerCanvas,
        offset: offsetDOM,
        scale: targetScale,
      });

      updateZoomBadge(targetScale);
    };

    container.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => {
      container.removeEventListener("wheel", onWheel, { capture: true });
    };
  }, [containerRef, updateZoomBadge]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (networkRef.current) {
        networkRef.current.destroy();
        networkRef.current = null;
      }
    };
  }, []);

  // Initialize or incrementally diff Vis Network DataSets
  useEffect(() => {
    if (!containerRef.current) return;

    if (prevDataRef.current !== data) {
      prevDataRef.current = data;
      if (networkRef.current) {
        networkRef.current.destroy();
        networkRef.current = null;
      }
    }

    const options: Options = {
      nodes: {
        borderWidth: 2,
        shadow: true,
      },
      edges: {
        selectionWidth: 2,
        hoverWidth: 1.5,
      },
      physics: {
        enabled: isPhysicsActiveRef.current,
        solver: "barnesHut",
        barnesHut: {
          gravitationalConstant: -38000,
          centralGravity: 0.011,
          springLength: 360,
          springConstant: 0.035,
          damping: 0.65,
          avoidOverlap: 1.0,
        },
        maxVelocity: 25,
        minVelocity: 0.75,
        stabilization: {
          enabled: true,
          iterations: 140,
          updateInterval: 25,
          fit: true,
        },
      },
      interaction: {
        hover: true,
        hoverConnectedEdges: isSpotlightEnabledRef.current,
        tooltipDelay: 120,
        selectable: true,
        selectConnectedEdges: true,
        zoomView: true,
        dragView: true,
        keyboard: true,
      },
    };

    if (!networkRef.current) {
      const nodesDataSet = new DataSet<Node, "id">(visNodes);
      const edgesDataSet = new DataSet<Edge, "id">(visEdges);

      nodesDataSetRef.current = nodesDataSet;
      edgesDataSetRef.current = edgesDataSet;

      const network = new Network(
        containerRef.current,
        { nodes: nodesDataSet, edges: edgesDataSet },
        options
      );
      networkRef.current = network;

      network.on("stabilizationIterationsDone", () => {
        network.fit({
          animation: { duration: 500, easingFunction: "easeInOutQuad" },
        });
        network.setOptions({ physics: { enabled: false } });
        onPhysicsChangeRef.current(false);
        setTimeout(() => {
          if (networkRef.current) {
            updateZoomBadge(networkRef.current.getScale());
          }
        }, 550);
      });

      network.on("zoom", (params: VisZoomEvent) => {
        if (params.scale < MIN_SCALE) {
          network.moveTo({ scale: MIN_SCALE });
          updateZoomBadge(MIN_SCALE);
        } else if (params.scale > MAX_SCALE) {
          network.moveTo({ scale: MAX_SCALE });
          updateZoomBadge(MAX_SCALE);
        } else {
          updateZoomBadge(params.scale);
        }
      });

      network.on("dragStart", (params: VisPointerEvent) => {
        if (params.nodes && params.nodes.length > 0) {
          const draggedId = String(params.nodes[0]);
          const descendants = getVisibleDescendants(draggedId);
          if (descendants.length > 0) {
            const allPositions = network.getPositions([draggedId, ...descendants]);
            const pPos = allPositions[draggedId];
            if (pPos) {
              dragGroupRef.current = {
                parentId: draggedId,
                offsets: descendants.map((cid) => ({
                  id: cid,
                  dx: (allPositions[cid]?.x ?? pPos.x) - pPos.x,
                  dy: (allPositions[cid]?.y ?? pPos.y) - pPos.y,
                })),
              };
            }
          }
        }
      });

      const syncDraggedChildren = () => {
        if (!dragGroupRef.current || !nodesDataSetRef.current) return;
        const { parentId, offsets } = dragGroupRef.current;
        const currentPositions = network.getPositions([parentId]);
        const curPPos = currentPositions[parentId];
        if (!curPPos) return;
        const childUpdates: Node[] = offsets.map((item) => ({
          id: item.id,
          x: curPPos.x + item.dx,
          y: curPPos.y + item.dy,
        }));
        nodesDataSetRef.current.update(childUpdates);
      };

      network.on("dragging", syncDraggedChildren);

      network.on("dragEnd", () => {
        syncDraggedChildren();
        dragGroupRef.current = null;
      });

      network.on("click", (params: VisPointerEvent) => {
        if (params.nodes && params.nodes.length > 0) {
          const id = String(params.nodes[0]);
          const node = nodeMapRef.current.get(id) || null;
          onSelectNodeInternalRef.current(node, true);
          onSelectNodeRef.current?.(node);
        } else {
          onSelectNodeInternalRef.current(null, false);
          onSelectNodeRef.current?.(null);
        }
      });

      network.on("doubleClick", (params: VisPointerEvent) => {
        if (params.nodes && params.nodes.length > 0) {
          const id = String(params.nodes[0]);
          toggleExpandRef.current(id);
        } else if (params.pointer?.canvas) {
          const curScale = network.getScale();
          const targetScale = Math.min(curScale * 1.4, MAX_SCALE);
          network.moveTo({
            position: params.pointer.canvas,
            scale: targetScale,
            animation: { duration: 300, easingFunction: "easeInOutQuad" },
          });
          updateZoomBadge(targetScale);
        }
      });
    } else {
      const existingPositions = networkRef.current.getPositions();

      const newNodesByParent = new Map<string, VisGraphNode[]>();
      for (const node of visNodes) {
        if (!existingPositions[node.id]) {
          const parentId = parentMap.get(node.id);
          if (parentId && existingPositions[parentId]) {
            const list = newNodesByParent.get(parentId) || [];
            list.push(node);
            newNodesByParent.set(parentId, list);
          }
        }
      }

      const nodesWithPositions: VisGraphNode[] = visNodes.map((node) => {
        const existingPos = existingPositions[node.id];
        if (existingPos) {
          return {
            ...node,
            x: existingPos.x,
            y: existingPos.y,
          };
        }
        const parentId = parentMap.get(node.id);
        const parentPos = parentId ? existingPositions[parentId] : undefined;
        if (parentId && parentPos) {
          const siblings = newNodesByParent.get(parentId) || [node];
          const idx = siblings.findIndex((s) => s.id === node.id);
          const total = siblings.length || 1;
          const angle = (idx / total) * 2 * Math.PI - Math.PI / 2;
          const ringStagger = total > 6 ? (idx % (total > 16 ? 3 : 2)) * 48 : 0;
          const radius = 220 + Math.min(total * 12, 260) + ringStagger;
          return {
            ...node,
            x: parentPos.x + Math.cos(angle) * radius,
            y: parentPos.y + Math.sin(angle) * radius,
          };
        }
        const initPos = initialPositionsMap.get(node.id);
        if (initPos) {
          return {
            ...node,
            x: initPos.x,
            y: initPos.y,
          };
        }
        return node;
      });

      const nodesDataSet = nodesDataSetRef.current;
      const edgesDataSet = edgesDataSetRef.current;

      if (nodesDataSet && edgesDataSet) {
        const nodeDiff = computeDataSetDiff(nodesDataSet.getIds(), nodesWithPositions);
        if (nodeDiff.toRemove.length > 0) nodesDataSet.remove(nodeDiff.toRemove);
        if (nodeDiff.toUpdate.length > 0) nodesDataSet.update(nodeDiff.toUpdate);
        if (nodeDiff.toAdd.length > 0) nodesDataSet.add(nodeDiff.toAdd);

        const edgeDiff = computeDataSetDiff(edgesDataSet.getIds(), visEdges);
        if (edgeDiff.toRemove.length > 0) edgesDataSet.remove(edgeDiff.toRemove);
        if (edgeDiff.toUpdate.length > 0) edgesDataSet.update(edgeDiff.toUpdate);
        if (edgeDiff.toAdd.length > 0) edgesDataSet.add(edgeDiff.toAdd);
      }

      if (isPhysicsActiveRef.current) {
        networkRef.current.startSimulation();
      }
    }
  }, [
    containerRef,
    data,
    visNodes,
    visEdges,
    parentMap,
    initialPositionsMap,
    getVisibleDescendants,
    updateZoomBadge,
    onSelectNodeRef,
  ]);

  // Sync physics state
  useEffect(() => {
    setPhysicsOption(isPhysicsActive);
  }, [isPhysicsActive, setPhysicsOption]);

  return {
    handleZoom,
    fitView,
    resetZoom,
    unselectAll,
    setSpotlightOption,
    setPhysicsOption,
    focusInNetwork,
  };
}
