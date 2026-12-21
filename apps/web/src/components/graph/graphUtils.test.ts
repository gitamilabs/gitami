import { describe, expect, it } from "bun:test";
import type { GraphEdge, GraphNode } from "../../lib/types";
import {
  ALL_EDGE_CATEGORIES,
  ALL_NODE_CATEGORIES,
  buildChildrenMap,
  buildNodeMap,
  buildParentMap,
  buildVisEdges,
  buildVisNodes,
  COMMUNITY_PALETTE,
  computeDataSetDiff,
  computeEdgeCategoryCounts,
  computeInitialPositions,
  computeNodeCategoryCounts,
  computeNodeDetailsAndDegrees,
  deriveCommunities,
  getBreadcrumbPath,
  getCanonicalEdgeCategory,
  getCommunityName,
  getNodeCategory,
  getPresetConfig,
  isNodeAllowedByScope,
  isNodeVisibleInHierarchy,
  searchGraphNodes,
} from "./graphUtils";

const makeNode = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  label: extra.label ?? id.split("/").pop() ?? id,
  type,
  ...extra,
});

describe("graphUtils", () => {
  describe("node and edge categorization", () => {
    it("categorizes node types and inferred provenance accurately", () => {
      expect(getNodeCategory(makeNode("repo", "Repository"))).toBe("Directory");
      expect(getNodeCategory(makeNode("src", "Directory"))).toBe("Directory");
      expect(getNodeCategory(makeNode("src/a.ts", "File"))).toBe("File");
      expect(getNodeCategory(makeNode("fn1", "Function"))).toBe("Function");
      expect(getNodeCategory(makeNode("m1", "Method"))).toBe("Function");
      expect(getNodeCategory(makeNode("c1", "Class"))).toBe("Class");
      expect(getNodeCategory(makeNode("i1", "Interface"))).toBe("Class");
      expect(getNodeCategory(makeNode("s1", "Schema"))).toBe("Schema");
      expect(getNodeCategory(makeNode("r1", "Router"))).toBe("Schema");
      expect(getNodeCategory(makeNode("e1", "Enum"))).toBe("Schema");
      expect(getNodeCategory(makeNode("t1", "Type"))).toBe("Schema");
      expect(getNodeCategory(makeNode("p1", "Package"))).toBe("Package");
      expect(getNodeCategory(makeNode("v1", "Variable"))).toBe("Variable");
      expect(getNodeCategory(makeNode("inf1", "Inferred"))).toBe("Inferred");
      expect(
        getNodeCategory(makeNode("inf2", "Function", { props: { provenance: "INFERRED" } }))
      ).toBe("Inferred");
    });

    it("categorizes canonical edge relations", () => {
      expect(getCanonicalEdgeCategory("CALLS")).toBe("CALLS");
      expect(getCanonicalEdgeCategory("calls")).toBe("CALLS");
      expect(getCanonicalEdgeCategory("IMPORTS")).toBe("IMPORTS");
      expect(getCanonicalEdgeCategory("DEPENDS_ON_FILE")).toBe("IMPORTS");
      expect(getCanonicalEdgeCategory("DEPENDS_ON")).toBe("DEPENDS_ON");
      expect(getCanonicalEdgeCategory("EXTENDS")).toBe("EXTENDS");
      expect(getCanonicalEdgeCategory("IMPLEMENTS")).toBe("EXTENDS");
      expect(getCanonicalEdgeCategory("CONTAINS")).toBe("CONTAINS");
      expect(getCanonicalEdgeCategory("DEFINES")).toBe("CONTAINS");
    });

    it("counts node and edge categories", () => {
      const nodes: GraphNode[] = [
        makeNode("repo", "Repository"),
        makeNode("src/a.ts", "File"),
        makeNode("fn1", "Function"),
        makeNode("fn2", "Method"),
      ];
      const edges: GraphEdge[] = [
        { source: "repo", target: "src/a.ts", relation: "CONTAINS" },
        { source: "src/a.ts", target: "src/b.ts", relation: "IMPORTS" },
        { source: "fn1", target: "fn2", relation: "CALLS" },
      ];

      const nCounts = computeNodeCategoryCounts(nodes);
      expect(nCounts.Directory).toBe(1);
      expect(nCounts.File).toBe(1);
      expect(nCounts.Function).toBe(2);
      expect(nCounts.Class).toBe(0);

      const eCounts = computeEdgeCategoryCounts(edges);
      expect(eCounts.CONTAINS).toBe(1);
      expect(eCounts.IMPORTS).toBe(1);
      expect(eCounts.CALLS).toBe(1);
      expect(eCounts.EXTENDS).toBe(0);
    });
  });

  describe("preset selection", () => {
    it("returns expected node categories, edge types, and expansion strategy for each preset", () => {
      const arch = getPresetConfig("architecture");
      expect(Array.from(arch.nodeCategories).sort()).toEqual(["Directory", "File", "Package"]);
      expect(Array.from(arch.edgeTypes).sort()).toEqual(["CONTAINS", "DEPENDS_ON", "IMPORTS"]);
      expect(arch.expandStrategy).toBe("folders");
      expect(arch.resetTypeAndRelFilters).toBe(false);

      const callGraph = getPresetConfig("callGraph");
      expect(Array.from(callGraph.nodeCategories).sort()).toEqual([
        "Class",
        "File",
        "Function",
        "Inferred",
      ]);
      expect(Array.from(callGraph.edgeTypes).sort()).toEqual(["CALLS", "IMPORTS"]);
      expect(callGraph.expandStrategy).toBe("all");

      const dataModels = getPresetConfig("dataModels");
      expect(Array.from(dataModels.nodeCategories).sort()).toEqual(["Class", "File", "Schema"]);
      expect(Array.from(dataModels.edgeTypes).sort()).toEqual([
        "CONTAINS",
        "DEPENDS_ON",
        "EXTENDS",
      ]);

      const all = getPresetConfig("all");
      expect(all.nodeCategories.size).toBe(ALL_NODE_CATEGORIES.length);
      expect(all.edgeTypes.size).toBe(ALL_EDGE_CATEGORIES.length);
      expect(all.resetTypeAndRelFilters).toBe(true);
    });
  });

  describe("community derivation", () => {
    it("derives community names from communityLabel, file_path, or type", () => {
      expect(getCommunityName(makeNode("n1", "File", { communityLabel: "Auth" }))).toBe("Auth");
      expect(
        getCommunityName(
          makeNode("n2", "File", {
            communityLabel: "Core System",
            props: { file_path: "src/billing_engine/invoice.ts" },
          })
        )
      ).toBe("Billing engine Module");
      expect(getCommunityName(makeNode("src/api/routes.ts", "File"))).toBe("Api Module");
      expect(getCommunityName(makeNode("pkg", "Package"))).toBe("Package");
    });

    it("derives sorted unique communities and assigns palette indices modulo palette length", () => {
      const nodes: GraphNode[] = [];
      for (let i = 0; i < COMMUNITY_PALETTE.length + 2; i++) {
        nodes.push(makeNode(`n-${i}`, "File", { communityLabel: `Area-${String(i).padStart(2, "0")}` }));
      }
      const { communities, communityMap } = deriveCommunities(nodes);
      expect(communities).toHaveLength(COMMUNITY_PALETTE.length + 2);
      expect(communities[0]).toBe("Area-00");
      expect(communityMap.get("n-0")).toBe(0);
      expect(communityMap.get(`n-${COMMUNITY_PALETTE.length}`)).toBe(0);
      expect(communityMap.get(`n-${COMMUNITY_PALETTE.length + 1}`)).toBe(1);
    });

    it("prefers backend Leiden communityId and communityColor when present", () => {
      const nodes: GraphNode[] = [
        makeNode("z1", "File", {
          communityId: 0,
          communityLabel: "Zeta",
          communityColor: "#123456",
        }),
        makeNode("a1", "File", {
          communityId: 3,
          communityLabel: "Alpha",
          communityColor: "#abcdef",
        }),
      ];
      const { communities, communityMap } = deriveCommunities(nodes);
      expect(communities).toEqual(["Zeta", "Alpha"]);
      expect(communityMap.get("z1")).toBe(0);
      expect(communityMap.get("a1")).toBe(3);

      const nodeMap = buildNodeMap(nodes);
      const { nodeDegrees } = computeNodeDetailsAndDegrees(nodes, [], nodeMap);
      const visNodes = buildVisNodes({
        nodes,
        rootId: "z1",
        filterType: "ALL",
        canvasTheme: "slate",
        expandedNodeIds: new Set(),
        highlightedChain: null,
        childrenMap: new Map(),
        nodeDegrees,
        communityMap,
        initialPositionsMap: new Map(),
        isAllowedAndVisible: () => true,
      });
      const zVis = visNodes.find((n) => n.id === "z1");
      expect((zVis?.color as { background?: string } | undefined)?.background).toBe("#123456");
    });
  });

  describe("scope & hierarchy filtering", () => {
    const repo = makeNode("repo:root", "Repository", { isRoot: true });
    const dirApi = makeNode("src/api", "Directory");
    const fileAuth = makeNode("src/api/auth.ts", "File", {
      props: { file_path: "src/api/auth.ts" },
      communityLabel: "Auth",
    });
    const fnLogin = makeNode("fn:login", "Function", {
      props: { file_path: "src/api/auth.ts" },
      communityLabel: "Auth",
    });
    const fileDb = makeNode("src/db/client.ts", "File", {
      props: { file_path: "src/db/client.ts" },
      communityLabel: "Database",
    });
    const nodes = [repo, dirApi, fileAuth, fnLogin, fileDb];
    const edges: GraphEdge[] = [
      { source: "repo:root", target: "src/api", relation: "CONTAINS" },
      { source: "src/api", target: "src/api/auth.ts", relation: "CONTAINS" },
      { source: "src/api/auth.ts", target: "fn:login", relation: "DEFINES" },
      { source: "repo:root", target: "src/db/client.ts", relation: "CONTAINS" },
    ];
    const nodeMap = buildNodeMap(nodes);
    const parentMap = buildParentMap(nodes, edges, "repo:root", nodeMap);
    const childrenMap = buildChildrenMap(parentMap);

    it("filters by scopeFilter and node categories", () => {
      const allCats = new Set(ALL_NODE_CATEGORIES.map((c) => c.id));
      expect(
        isNodeAllowedByScope(fnLogin, {
          scopeFilter: "folders",
          selectedNodeCategories: allCats,
          selectedCommunity: null,
          rootId: "repo:root",
          childrenMap,
          nodeMap,
        })
      ).toBe(false);

      expect(
        isNodeAllowedByScope(fileAuth, {
          scopeFilter: "files",
          selectedNodeCategories: allCats,
          selectedCommunity: null,
          rootId: "repo:root",
          childrenMap,
          nodeMap,
        })
      ).toBe(true);

      expect(
        isNodeAllowedByScope(fnLogin, {
          scopeFilter: "all",
          selectedNodeCategories: new Set(["Directory", "File"]),
          selectedCommunity: null,
          rootId: "repo:root",
          childrenMap,
          nodeMap,
        })
      ).toBe(false);
    });

    it("filters by selectedCommunity while retaining root and parent directories with matching children", () => {
      const allCats = new Set(ALL_NODE_CATEGORIES.map((c) => c.id));
      const params = {
        scopeFilter: "all" as const,
        selectedNodeCategories: allCats,
        selectedCommunity: "Auth",
        rootId: "repo:root",
        childrenMap,
        nodeMap,
      };
      expect(isNodeAllowedByScope(repo, params)).toBe(true);
      expect(isNodeAllowedByScope(dirApi, params)).toBe(true);
      expect(isNodeAllowedByScope(fileAuth, params)).toBe(true);
      expect(isNodeAllowedByScope(fileDb, params)).toBe(false);
    });

    it("respects expandedNodeIds hierarchy visibility", () => {
      const expanded = new Set(["repo:root", "src/api"]);
      expect(isNodeVisibleInHierarchy("repo:root", "repo:root", parentMap, expanded)).toBe(true);
      expect(isNodeVisibleInHierarchy("src/api/auth.ts", "repo:root", parentMap, expanded)).toBe(true);
      expect(isNodeVisibleInHierarchy("fn:login", "repo:root", parentMap, expanded)).toBe(false);
    });

    it("builds vis nodes without AST noise and respects filterType", () => {
      const noiseNode = makeNode("noise::{ a, b }", "Variable", { label: "{ a, b }" });
      const allNodes = [...nodes, noiseNode];
      const allNodeMap = buildNodeMap(allNodes);
      const { nodeDegrees, communityMap } = computeNodeDetailsAndDegrees(allNodes, edges, allNodeMap);
      const positions = computeInitialPositions("repo:root", allNodes, childrenMap, allNodeMap);

      const visNodes = buildVisNodes({
        nodes: allNodes,
        rootId: "repo:root",
        filterType: "ALL",
        canvasTheme: "slate",
        expandedNodeIds: new Set(["repo:root", "src/api", "src/api/auth.ts"]),
        highlightedChain: null,
        childrenMap,
        nodeDegrees,
        communityMap,
        initialPositionsMap: positions,
        isAllowedAndVisible: (id) => id !== "src/db/client.ts",
      });

      expect(visNodes.some((n) => n.id === "noise::{ a, b }")).toBe(false);
      expect(visNodes.some((n) => n.id === "src/db/client.ts")).toBe(false);
      expect(visNodes.some((n) => n.id === "fn:login")).toBe(true);
    });

    it("builds breadcrumb paths and search results", () => {
      const crumbs = getBreadcrumbPath(fnLogin, "repo:root", parentMap, nodeMap);
      expect(crumbs.map((c) => c.id)).toEqual(["repo:root", "src/api", "src/api/auth.ts", "fn:login"]);
      expect(searchGraphNodes(nodes, "auth").map((n) => n.id)).toEqual(["src/api/auth.ts"]);
    });

    it("builds containment and semantic edges", () => {
      const semanticEdges: GraphEdge[] = [
        ...edges,
        { source: "src/api/auth.ts", target: "src/db/client.ts", relation: "IMPORTS" },
      ];
      const { nodeDegrees } = computeNodeDetailsAndDegrees(nodes, semanticEdges, nodeMap);
      const expanded = new Set(["repo:root", "src/api"]);
      const visible = (id: string) => isNodeVisibleInHierarchy(id, "repo:root", parentMap, expanded);

      const visEdges = buildVisEdges({
        edges: semanticEdges,
        rootId: "repo:root",
        canvasTheme: "slate",
        selectedEdgeTypes: new Set(["CONTAINS", "IMPORTS"]),
        expandedNodeIds: expanded,
        highlightedChain: null,
        nodeMap,
        childrenMap,
        nodeDegrees,
        isAllowedAndVisible: visible,
        isExpandedContainer: (id) => expanded.has(id) && (childrenMap.get(id)?.some(visible) ?? false),
        getVisibleProxy: (id) => (visible(id) ? id : null),
        findVisibleDescendant: () => null,
        getContainingFile: (id) => (nodeMap.get(id)?.type === "File" ? id : null),
        getPrimaryVisibleChild: () => null,
      });

      expect(visEdges.some((e) => e.id === "containment-repo:root->src/api")).toBe(true);
      expect(visEdges.some((e) => e.id === "semantic-src/api/auth.ts-->src/db/client.ts")).toBe(true);
    });
  });

  describe("computeDataSetDiff", () => {
    it("computes incremental add, update, and remove operations", () => {
      const existingIds = ["a", "b", "c"];
      const nextItems = [
        { id: "b", label: "B updated" },
        { id: "c", label: "C updated" },
        { id: "d", label: "D added" },
      ];

      const diff = computeDataSetDiff(existingIds, nextItems);
      expect(diff.toRemove).toEqual(["a"]);
      expect(diff.toUpdate).toEqual([
        { id: "b", label: "B updated" },
        { id: "c", label: "C updated" },
      ]);
      expect(diff.toAdd).toEqual([{ id: "d", label: "D added" }]);
    });

    it("handles empty existing dataset and numeric IDs", () => {
      const diff1 = computeDataSetDiff([], [{ id: "n1" }, { id: "n2" }]);
      expect(diff1.toAdd).toEqual([{ id: "n1" }, { id: "n2" }]);
      expect(diff1.toUpdate).toEqual([]);
      expect(diff1.toRemove).toEqual([]);

      const diff2 = computeDataSetDiff([1, "2"], [{ id: "1" }, { id: "3" }]);
      expect(diff2.toRemove).toEqual(["2"]);
      expect(diff2.toUpdate).toEqual([{ id: "1" }]);
      expect(diff2.toAdd).toEqual([{ id: "3" }]);
    });
  });
});
