import logging
from dataclasses import dataclass, field
from typing import Any, Dict, List, NamedTuple, Optional, Set, Tuple

from src.graph.client import Neo4jClient
from src.graph.schema import symbol_label_predicate

logger = logging.getLogger(__name__)


@dataclass
class _GraphAssembly:
    """Tracks resolved graph node IDs and identifier aliases during assembly."""

    node_ids: Set[str] = field(default_factory=set)
    id_alias_map: Dict[str, str] = field(default_factory=dict)

    def resolve(self, raw_id: str) -> str:
        return self.id_alias_map.get(raw_id, raw_id)


class _EdgeQuerySpec(NamedTuple):
    rel_names: Tuple[str, ...]
    query: str
    limit: int


async def get_file_symbols(client: Neo4jClient, repo_id: str, branch: str, file_path: str) -> List[Dict[str, Any]]:
    """Fetch symbols defined in files matching file_path within repo_id and branch."""
    sym_pred = symbol_label_predicate("s")
    query = f"""
    MATCH (f:File {{repo_id: $repo_id}})
    WHERE ($branch IS NULL OR $branch = '' OR f.branch = $branch OR f.branch IS NULL)
      AND (f.file_path = $fp
           OR toLower(f.file_path) ENDS WITH toLower('/' + $fp)
           OR toLower(f.file_path) CONTAINS toLower($fp))
    MATCH (f)-[:DEFINES]->(s)
    WHERE {sym_pred}
    RETURN s.name AS name, s.qualified_name AS qualified_name
    """
    return await client.execute_query(query, {"repo_id": repo_id, "branch": branch, "fp": file_path})


async def get_symbol(client: Neo4jClient, repo_id: str, branch: str, qualified_name: str) -> Optional[Dict[str, Any]]:
    """Fetch a single symbol node by name or qualified_name within repo_id."""
    sym_pred = symbol_label_predicate("s")
    query = f"""
    MATCH (s)
    WHERE {sym_pred}
      AND (s.repo_id = $repo_id OR toLower(s.repo_id) = toLower($repo_id))
      AND ($branch IS NULL OR $branch = '' OR s.branch = $branch OR s.branch IS NULL)
      AND (s.qualified_name = $qualified_name
           OR s.name = $qualified_name
           OR toLower(s.name) = toLower($qualified_name)
           OR toLower(s.qualified_name) CONTAINS toLower($qualified_name))
    RETURN properties(s) AS symbol
    LIMIT 1
    """
    records = await client.execute_query(
        query, {"repo_id": repo_id, "branch": branch, "qualified_name": qualified_name}
    )
    if records and records[0].get("symbol"):
        return records[0]["symbol"]
    return None


async def get_dependents(
    client: Neo4jClient, repo_id: str, branch: str, callee_name: str, max_depth: int = 3
) -> List[Dict[str, Any]]:
    """Traverse the reverse call graph: find all callers depending on callee_name up to max_depth."""
    callee_pred = symbol_label_predicate("callee")
    caller_pred = symbol_label_predicate("caller")
    query = f"""
    MATCH (callee)
    WHERE {callee_pred}
      AND (callee.repo_id = $repo_id OR toLower(callee.repo_id) = toLower($repo_id))
      AND ($branch IS NULL OR $branch = '' OR callee.branch = $branch OR callee.branch IS NULL)
      AND (callee.name = $callee_name
           OR callee.qualified_name = $callee_name
           OR toLower(callee.name) = toLower($callee_name)
           OR toLower(callee.qualified_name) CONTAINS toLower($callee_name))
    MATCH path = (caller)-[:CALLS*1..{max_depth}]->(callee)
    WHERE {caller_pred}
      AND (caller.repo_id = $repo_id OR toLower(caller.repo_id) = toLower($repo_id))
    RETURN DISTINCT caller.qualified_name AS qualified_name,
                    caller.name AS name,
                    caller.file_path AS file_path,
                    caller.kind AS kind,
                    length(path) AS depth
    ORDER BY depth ASC
    """
    records = await client.execute_query(query, {"repo_id": repo_id, "branch": branch, "callee_name": callee_name})
    return records


async def get_dependencies(
    client: Neo4jClient, repo_id: str, branch: str, caller_qualified_name: str, max_depth: int = 3
) -> List[Dict[str, Any]]:
    """Traverse outgoing call graph: find all functions invoked by caller_qualified_name."""
    caller_pred = symbol_label_predicate("caller")
    callee_pred = symbol_label_predicate("callee")
    query = f"""
    MATCH (caller)
    WHERE {caller_pred}
      AND (caller.repo_id = $repo_id OR toLower(caller.repo_id) = toLower($repo_id))
      AND ($branch IS NULL OR $branch = '' OR caller.branch = $branch OR caller.branch IS NULL)
      AND (caller.qualified_name = $caller_qualified_name
           OR caller.name = $caller_qualified_name
           OR toLower(caller.name) = toLower($caller_qualified_name)
           OR toLower(caller.qualified_name) CONTAINS toLower($caller_qualified_name))
    MATCH path = (caller)-[:CALLS*1..{max_depth}]->(callee)
    WHERE {callee_pred}
      AND (callee.repo_id = $repo_id OR toLower(callee.repo_id) = toLower($repo_id))
    RETURN DISTINCT callee.qualified_name AS qualified_name,
                    callee.name AS name,
                    callee.file_path AS file_path,
                    length(path) AS depth
    ORDER BY depth ASC
    """
    records = await client.execute_query(
        query, {"repo_id": repo_id, "branch": branch, "caller_qualified_name": caller_qualified_name}
    )
    return records


async def get_all_symbols(client: Neo4jClient, repo_id: str, branch: str) -> List[Dict[str, Any]]:
    """Fetch all symbols belonging to a repo_id and branch."""
    sym_pred = symbol_label_predicate("s")
    query = f"""
    MATCH (s)
    WHERE {sym_pred}
      AND (s.repo_id = $repo_id OR toLower(s.repo_id) = toLower($repo_id))
      AND ($branch IS NULL OR $branch = '' OR s.branch = $branch OR s.branch IS NULL)
    RETURN properties(s) AS symbol
    """
    records = await client.execute_query(query, {"repo_id": repo_id, "branch": branch})
    return [r["symbol"] for r in records if "symbol" in r]


async def get_repo_structure(client: Neo4jClient, repo_id: str, branch: str = "main") -> List[Dict[str, Any]]:
    """Retrieve file and symbol hierarchy records for a repository."""
    sym_pred = symbol_label_predicate("s")
    query = f"""
    MATCH (f:File)
    WHERE (f.repo_id = $repo_id OR toLower(f.repo_id) = toLower($repo_id))
      AND ($branch IS NULL OR $branch = '' OR f.branch = $branch OR f.branch IS NULL)
    WITH f.file_path AS file_path, head(collect(f)) AS f
    OPTIONAL MATCH (f)-[:DEFINES]->(s)
    WHERE s IS NULL OR ({sym_pred})
    WITH file_path, f, collect(CASE WHEN s IS NOT NULL AND s.name IS NOT NULL THEN {{
        name: s.name,
        kind: coalesce(s.kind, split(coalesce(s.uid, ''), ':')[0], 'symbol'),
        qname: coalesce(s.qualified_name, s.name)
    }} END) AS raw_symbols
    RETURN file_path, f.language AS language, [sym IN raw_symbols WHERE sym IS NOT NULL] AS symbols
    ORDER BY file_path
    """
    return await client.execute_query(query, {"repo_id": repo_id, "branch": branch})


async def get_file_symbol_details(
    client: Neo4jClient, repo_id: str, branch: str, file_query: str
) -> List[Dict[str, Any]]:
    """Retrieve symbols defined in a matching file along with their callers and callees."""
    sym_pred = symbol_label_predicate("s")
    caller_pred = symbol_label_predicate("caller")
    callee_pred = symbol_label_predicate("callee")
    query = f"""
    MATCH (f:File)
    WHERE (f.repo_id = $repo_id OR toLower(f.repo_id) = toLower($repo_id))
      AND ($branch IS NULL OR $branch = '' OR f.branch = $branch OR f.branch IS NULL)
      AND (f.file_path = $qname
           OR toLower(f.file_path) ENDS WITH toLower('/' + $qname)
           OR toLower(f.file_path) CONTAINS toLower($qname))
    MATCH (f)-[:DEFINES]->(s)
    WHERE {sym_pred}
    OPTIONAL MATCH (caller)-[:CALLS]->(s)
    WHERE caller IS NULL OR ({caller_pred})
    OPTIONAL MATCH (s)-[:CALLS]->(callee)
    WHERE callee IS NULL OR ({callee_pred})
    RETURN f.file_path AS file_path,
           s.name AS symbol,
           coalesce(s.kind, split(coalesce(s.uid, ''), ':')[0], 'symbol') AS kind,
           s.signature AS signature,
           collect(DISTINCT caller.name) AS callers,
           collect(DISTINCT callee.name) AS callees
    """
    return await client.execute_query(query, {"repo_id": repo_id, "branch": branch, "qname": file_query})


async def get_file_dependencies(client: Neo4jClient, repo_id: str, branch: str, file_path: str) -> List[Dict[str, Any]]:
    """Retrieve incoming/outgoing file dependencies and external packages for a file."""
    sym_pred = symbol_label_predicate("sym")
    sym2_pred = symbol_label_predicate("sym2")
    query = f"""
    MATCH (f:File)
    WHERE (f.repo_id = $repo_id OR toLower(f.repo_id) = toLower($repo_id))
      AND ($branch IS NULL OR $branch = '' OR f.branch = $branch OR f.branch IS NULL)
      AND (f.file_path = $fp
           OR toLower(f.file_path) ENDS WITH toLower('/' + $fp)
           OR toLower(f.file_path) CONTAINS toLower($fp))

    OPTIONAL MATCH (other:File)-[:DEPENDS_ON_FILE]->(f)
    WHERE (other.repo_id = $repo_id OR toLower(other.repo_id) = toLower($repo_id))
    OPTIONAL MATCH (other2:File)-[:IMPORTS]->(sym)<-[:DEFINES]-(f)
    WHERE (other2.repo_id = $repo_id OR toLower(other2.repo_id) = toLower($repo_id))
      AND ({sym_pred})

    OPTIONAL MATCH (f)-[:DEPENDS_ON_FILE]->(target:File)
    WHERE (target.repo_id = $repo_id OR toLower(target.repo_id) = toLower($repo_id))
    OPTIONAL MATCH (f)-[:IMPORTS]->(sym2)<-[:DEFINES]-(target2:File)
    WHERE (target2.repo_id = $repo_id OR toLower(target2.repo_id) = toLower($repo_id))
      AND ({sym2_pred})

    OPTIONAL MATCH (f)-[:DEPENDS_ON]->(pkg:Package)
    WHERE (pkg.repo_id = $repo_id OR toLower(pkg.repo_id) = toLower($repo_id))

    RETURN f.file_path AS file_path,
           collect(DISTINCT coalesce(other.file_path, other2.file_path)) AS imported_by_files,
           collect(DISTINCT coalesce(target.file_path, target2.file_path)) AS imports_files,
           collect(DISTINCT pkg.name) AS external_packages
    LIMIT 5
    """
    return await client.execute_query(query, {"repo_id": repo_id, "branch": branch, "fp": file_path})


async def search_symbols(
    client: Neo4jClient,
    repo_id: str,
    branch: str,
    query_str: str,
    limit: int = 20,
) -> List[Dict[str, Any]]:
    """Fuzzy search symbol nodes matching query_str within repo_id and branch."""
    sym_pred = symbol_label_predicate("s")
    query = f"""
    MATCH (s)
    WHERE {sym_pred}
      AND (s.repo_id = $repo_id OR toLower(s.repo_id) = toLower($repo_id))
      AND ($branch IS NULL OR $branch = '' OR s.branch = $branch OR s.branch IS NULL)
      AND (toLower(s.name) CONTAINS toLower($query_str)
           OR toLower(s.qualified_name) CONTAINS toLower($query_str)
           OR toLower(s.file_path) CONTAINS toLower($query_str))
    RETURN properties(s) AS symbol
    LIMIT $limit
    """
    records = await client.execute_query(
        query, {"repo_id": repo_id, "branch": branch, "query_str": query_str, "limit": limit}
    )
    return [r["symbol"] for r in records if "symbol" in r]


async def _resolve_canonical_repo(
    client: Neo4jClient,
    repo_id: str,
    project_id: Optional[str],
    assembly: _GraphAssembly,
) -> Tuple[str, str, Dict[str, Any]]:
    """Resolve the canonical Repository node and register its aliases."""
    match_clause = (
        "toLower(r.repo_id) = toLower($repo_id)"
        if "/" in repo_id
        else "(toLower(r.repo_id) = toLower($repo_id) OR toLower(r.repo_id) ENDS WITH '/' + toLower($repo_id))"
    )
    repo_records = await client.execute_query(
        f"""
        MATCH (r:Repository)
        WHERE {match_clause}
          AND ($project_id IS NULL OR r.project_id = $project_id)
        RETURN r.repo_id AS canonical_id, r.uid AS id, properties(r) AS props
        LIMIT 1
        """,
        {"repo_id": repo_id, "project_id": project_id},
    )
    if repo_records:
        canonical_repo_id = repo_records[0].get("canonical_id", repo_id)
        repo_uid = repo_records[0].get("id") or f"repo:{canonical_repo_id}"
        repo_node_props = repo_records[0].get("props", {})
    else:
        canonical_repo_id = repo_id
        repo_uid = f"repo:{repo_id}"
        repo_node_props = {}

    repo_node = {
        "id": repo_uid,
        "label": canonical_repo_id.split("/")[-1],
        "type": "Repository",
        "props": repo_node_props,
        "level": 0,
        "path": "",
        "isRoot": True,
    }
    assembly.node_ids.add(repo_uid)
    assembly.id_alias_map[repo_uid] = repo_uid
    assembly.id_alias_map[canonical_repo_id] = repo_uid
    assembly.id_alias_map[repo_id] = repo_uid
    return canonical_repo_id, repo_uid, repo_node


async def _fetch_directory_nodes(
    client: Neo4jClient,
    canonical_repo_id: str,
    project_id: Optional[str],
    clean_root: Optional[str],
    assembly: _GraphAssembly,
) -> List[Dict[str, Any]]:
    """Fetch Directory nodes for the repository and register their aliases."""
    dir_query = """
    MATCH (d:Directory)
    WHERE toLower(d.repo_id) = toLower($canonical_repo_id)
      AND ($project_id IS NULL OR d.project_id = $project_id)
      AND ($clean_root IS NULL OR d.path = $clean_root OR d.path STARTS WITH ($clean_root + '/') OR $clean_root STARTS WITH (d.path + '/'))
    RETURN d.uid AS uid, d.path AS path, COALESCE(d.name, split(d.path, '/')[-1]) AS label,
           COALESCE(d.depth, size(split(d.path, '/'))) AS depth, properties(d) AS props
    LIMIT 300
    """
    dir_records = await client.execute_query(
        dir_query,
        {"canonical_repo_id": canonical_repo_id, "project_id": project_id, "clean_root": clean_root},
    )
    nodes: List[Dict[str, Any]] = []
    for r in dir_records:
        did = r["path"]
        if did in assembly.node_ids:
            continue
        depth = int(r.get("depth") or len(did.split("/")))
        nodes.append(
            {
                "id": did,
                "label": r["label"],
                "type": "Directory",
                "props": r.get("props", {}),
                "level": depth,
                "path": did,
                "isFolder": True,
            }
        )
        assembly.node_ids.add(did)
        assembly.id_alias_map[did] = did
        if r.get("uid"):
            assembly.id_alias_map[r["uid"]] = did
    return nodes


async def _fetch_file_nodes(
    client: Neo4jClient,
    canonical_repo_id: str,
    branch: str,
    project_id: Optional[str],
    clean_root: Optional[str],
    repo_uid: str,
    limit: int,
    assembly: _GraphAssembly,
) -> List[Dict[str, Any]]:
    """Fetch File nodes for the repository and register their aliases."""
    file_query = """
    MATCH (f:File)
    WHERE toLower(f.repo_id) = toLower($canonical_repo_id)
      AND (f.branch IS NULL OR f.branch = $branch OR ($branch = '' AND f.branch = 'main'))
      AND ($project_id IS NULL OR f.project_id = $project_id)
      AND ($clean_root IS NULL OR f.file_path = $clean_root OR f.file_path STARTS WITH ($clean_root + '/'))
    RETURN f.file_path AS id,
           split(f.file_path, '/')[-1] AS label,
           f.parent_dir AS parent_dir,
           size(split(f.file_path, '/')) AS depth,
           properties(f) AS props
    LIMIT $limit
    """
    file_records = await client.execute_query(
        file_query,
        {
            "canonical_repo_id": canonical_repo_id,
            "branch": branch,
            "project_id": project_id,
            "clean_root": clean_root,
            "limit": limit,
        },
    )
    nodes: List[Dict[str, Any]] = []
    for r in file_records:
        fid = r["id"]
        if fid in assembly.node_ids:
            continue
        props = r.get("props", {})
        depth = int(r.get("depth") or len(fid.split("/")))
        parent_dir = r.get("parent_dir") or (repo_uid if "/" not in fid else fid.rsplit("/", 1)[0])
        nodes.append(
            {
                "id": fid,
                "label": r["label"],
                "type": "File",
                "props": props,
                "level": depth + 1,
                "path": fid,
                "parentId": parent_dir,
                "isFile": True,
            }
        )
        assembly.node_ids.add(fid)
        assembly.id_alias_map[fid] = fid
        if props.get("uid"):
            assembly.id_alias_map[props["uid"]] = fid
    return nodes


async def _fetch_symbol_nodes(
    client: Neo4jClient,
    canonical_repo_id: str,
    branch: str,
    project_id: Optional[str],
    clean_root: Optional[str],
    max_nodes: int,
    assembly: _GraphAssembly,
) -> List[Dict[str, Any]]:
    """Fetch Symbol nodes (dual-labeled :Symbol or V1 AST labels) and compute levels."""
    sym_pred = symbol_label_predicate("s", include_inferred=True)
    sym_query = f"""
    MATCH (s)
    WHERE {sym_pred}
      AND toLower(s.repo_id) = toLower($canonical_repo_id)
      AND (s.branch IS NULL OR s.branch = $branch OR ($branch = '' AND s.branch = 'main'))
      AND ($project_id IS NULL OR s.project_id = $project_id)
      AND NOT (s.name STARTS WITH "{{" OR s.name STARTS WITH "[" OR s.name CONTAINS ",")
      AND ($clean_root IS NULL OR s.file_path IS NULL OR s.file_path = $clean_root OR s.file_path STARTS WITH ($clean_root + '/'))
    RETURN COALESCE(s.qualified_name, s.uid, s.name) AS id,
           COALESCE(s.name, s.qualified_name, s.uid) AS label,
           properties(s) AS props,
           labels(s) AS labels
    LIMIT $limit
    """
    sym_records = await client.execute_query(
        sym_query,
        {
            "canonical_repo_id": canonical_repo_id,
            "branch": branch,
            "project_id": project_id,
            "clean_root": clean_root,
            "limit": max_nodes,
        },
    )
    nodes: List[Dict[str, Any]] = []
    for r in sym_records:
        name_val = str(r.get("label") or "")
        if name_val.startswith(("{", "[")) or "," in name_val:
            continue
        sym_labels = r.get("labels", [])
        sym_type = next((lbl for lbl in sym_labels if lbl != "Symbol"), "Symbol")
        props = r.get("props", {})
        props["symbol_type"] = sym_type
        sid = r["id"]
        if sid in assembly.node_ids:
            uid = props.get("uid")
            if uid and uid not in assembly.node_ids:
                sid = uid
            else:
                continue

        fpath = props.get("file_path", "")
        fdepth = len(fpath.split("/")) if fpath else 2
        if sym_type == "Method":
            level = fdepth + 3
        elif sym_type == "Inferred" or props.get("provenance") == "INFERRED":
            level = 7
        else:
            level = fdepth + 2

        parent_id = props.get("class_name") if sym_type == "Method" else fpath
        nodes.append(
            {
                "id": sid,
                "label": r["label"],
                "type": sym_type,
                "props": props,
                "level": level,
                "path": fpath,
                "parentId": parent_id,
            }
        )
        assembly.node_ids.add(sid)
        assembly.id_alias_map[sid] = sid
        if props.get("qualified_name"):
            assembly.id_alias_map.setdefault(props["qualified_name"], sid)
        if props.get("name"):
            assembly.id_alias_map.setdefault(props["name"], sid)
        if props.get("uid"):
            assembly.id_alias_map[props["uid"]] = sid
    return nodes


async def _fetch_package_nodes(
    client: Neo4jClient,
    canonical_repo_id: str,
    assembly: _GraphAssembly,
    project_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Fetch external Package nodes imported by the repository."""
    pkg_query = """
    MATCH (p:Package)
    WHERE toLower(p.repo_id) = toLower($canonical_repo_id)
      AND ($project_id IS NULL OR p.project_id = $project_id)
    RETURN COALESCE(p.uid, p.name) AS id, p.name AS label, properties(p) AS props
    LIMIT 100
    """
    pkg_records = await client.execute_query(
        pkg_query, {"canonical_repo_id": canonical_repo_id, "project_id": project_id}
    )
    nodes: List[Dict[str, Any]] = []
    for r in pkg_records:
        pid = r["id"]
        if pid in assembly.node_ids:
            continue
        props = r.get("props", {})
        nodes.append(
            {
                "id": pid,
                "label": r["label"],
                "type": "Package",
                "props": props,
                "level": 7,
            }
        )
        assembly.node_ids.add(pid)
        assembly.id_alias_map[pid] = pid
        if props.get("name"):
            assembly.id_alias_map.setdefault(props["name"], pid)
        if props.get("uid"):
            assembly.id_alias_map[props["uid"]] = pid
    return nodes


async def _fetch_relationship_types(client: Neo4jClient) -> Set[str]:
    """Discover relationship types present in Neo4j to avoid querying absent types."""
    try:
        rel_types_res = await client.execute_query(
            "CALL db.relationshipTypes() YIELD relationshipType RETURN collect(relationshipType) AS types",
            {},
        )
        return set(rel_types_res[0].get("types", [])) if rel_types_res else set()
    except Exception as e:
        logger.debug(f"Could not fetch relationship types: {e}")
        return {"DEFINES", "CALLS", "IMPORTS", "DEPENDS_ON", "DEPENDS_ON_FILE", "EXTENDS", "CONTAINS", "HAS_METHOD"}


async def _fetch_graph_edges(
    client: Neo4jClient,
    canonical_repo_id: str,
    max_nodes: int,
    assembly: _GraphAssembly,
    branch: Optional[str] = None,
    project_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Fetch all structural and semantic edges between resolved graph nodes."""
    edges: List[Dict[str, Any]] = []

    def add_edge(src_raw: str, tgt_raw: str, rel: str, props: Optional[Dict[str, Any]] = None) -> None:
        src = assembly.resolve(src_raw)
        tgt = assembly.resolve(tgt_raw)
        if src in assembly.node_ids and tgt in assembly.node_ids and src != tgt:
            edge_obj: Dict[str, Any] = {"source": src, "target": tgt, "relation": rel}
            if props:
                edge_obj["props"] = props
            edges.append(edge_obj)

    contains_query = """
    MATCH (src)-[r:CONTAINS]->(dst)
    WHERE (src:Repository OR src:Directory)
      AND (dst:Directory OR dst:File)
      AND toLower(src.repo_id) = toLower($canonical_repo_id)
      AND ($project_id IS NULL OR src.project_id = $project_id)
      AND ($project_id IS NULL OR dst.project_id = $project_id)
    RETURN COALESCE(src.path, src.uid) AS source,
           COALESCE(dst.path, dst.file_path, dst.uid) AS target,
           "CONTAINS" AS relation,
           properties(r) AS props
    LIMIT $limit
    """
    for r in await client.execute_query(
        contains_query,
        {"canonical_repo_id": canonical_repo_id, "project_id": project_id, "limit": max_nodes * 2},
    ):
        add_edge(r["source"], r["target"], r["relation"], r.get("props"))

    defines_query = """
    MATCH (f:File)-[:DEFINES]->(s)
    WHERE toLower(f.repo_id) = toLower($canonical_repo_id)
      AND toLower(s.repo_id) = toLower($canonical_repo_id)
      AND ($project_id IS NULL OR f.project_id = $project_id)
      AND ($project_id IS NULL OR s.project_id = $project_id)
      AND ($branch IS NULL OR $branch = '' OR f.branch = $branch OR f.branch IS NULL)
      AND ($branch IS NULL OR $branch = '' OR s.branch = $branch OR s.branch IS NULL)
    RETURN f.file_path AS source, COALESCE(s.qualified_name, s.uid, s.name) AS target, "DEFINES" AS relation
    LIMIT $limit
    """
    for r in await client.execute_query(
        defines_query,
        {"canonical_repo_id": canonical_repo_id, "branch": branch, "project_id": project_id, "limit": max_nodes * 2},
    ):
        add_edge(r["source"], r["target"], r["relation"])

    existing_rel_types = await _fetch_relationship_types(client)

    optional_edge_specs: Tuple[_EdgeQuerySpec, ...] = (
        _EdgeQuerySpec(
            ("HAS_METHOD",),
            """
            MATCH (c:Class)-[r:HAS_METHOD]->(m:Method)
            WHERE toLower(c.repo_id) = toLower($canonical_repo_id)
              AND toLower(m.repo_id) = toLower($canonical_repo_id)
              AND ($project_id IS NULL OR c.project_id = $project_id)
              AND ($project_id IS NULL OR m.project_id = $project_id)
              AND ($branch IS NULL OR $branch = '' OR c.branch = $branch OR c.branch IS NULL)
              AND ($branch IS NULL OR $branch = '' OR m.branch = $branch OR m.branch IS NULL)
            RETURN COALESCE(c.qualified_name, c.uid, c.name) AS source,
                   COALESCE(m.qualified_name, m.uid, m.name) AS target,
                   "HAS_METHOD" AS relation,
                   properties(r) AS props
            LIMIT $limit
            """,
            max_nodes,
        ),
        _EdgeQuerySpec(
            ("CALLS",),
            """
            MATCH (s1)-[r:CALLS]->(s2)
            WHERE toLower(s1.repo_id) = toLower($canonical_repo_id)
              AND toLower(s2.repo_id) = toLower($canonical_repo_id)
              AND ($project_id IS NULL OR s1.project_id = $project_id)
              AND ($project_id IS NULL OR s2.project_id = $project_id)
              AND ($branch IS NULL OR $branch = '' OR s1.branch = $branch OR s1.branch IS NULL)
              AND ($branch IS NULL OR $branch = '' OR s2.branch = $branch OR s2.branch IS NULL)
            RETURN COALESCE(s1.qualified_name, s1.file_path, s1.uid, s1.name) AS source,
                   COALESCE(s2.qualified_name, s2.uid, s2.name) AS target,
                   "CALLS" AS relation,
                   properties(r) AS props
            LIMIT $limit
            """,
            max_nodes * 2,
        ),
        _EdgeQuerySpec(
            ("IMPORTS", "DEPENDS_ON_FILE"),
            """
            MATCH (f1:File)-[r:IMPORTS|DEPENDS_ON_FILE]->(f2:File)
            WHERE toLower(f1.repo_id) = toLower($canonical_repo_id)
              AND toLower(f2.repo_id) = toLower($canonical_repo_id)
              AND ($project_id IS NULL OR f1.project_id = $project_id)
              AND ($project_id IS NULL OR f2.project_id = $project_id)
              AND ($branch IS NULL OR $branch = '' OR f1.branch = $branch OR f1.branch IS NULL)
              AND ($branch IS NULL OR $branch = '' OR f2.branch = $branch OR f2.branch IS NULL)
              AND f1.file_path <> f2.file_path
            RETURN f1.file_path AS source, f2.file_path AS target, "IMPORTS" AS relation, properties(r) AS props
            LIMIT $limit
            """,
            max_nodes * 2,
        ),
        _EdgeQuerySpec(
            ("DEPENDS_ON",),
            """
            MATCH (f:File)-[r:DEPENDS_ON]->(p:Package)
            WHERE toLower(f.repo_id) = toLower($canonical_repo_id)
              AND toLower(p.repo_id) = toLower($canonical_repo_id)
              AND ($project_id IS NULL OR f.project_id = $project_id)
              AND ($project_id IS NULL OR p.project_id = $project_id)
              AND ($branch IS NULL OR $branch = '' OR f.branch = $branch OR f.branch IS NULL)
            RETURN f.file_path AS source, COALESCE(p.uid, p.name) AS target, "DEPENDS_ON" AS relation, properties(r) AS props
            LIMIT $limit
            """,
            max_nodes,
        ),
        _EdgeQuerySpec(
            ("EXTENDS",),
            """
            MATCH (c1:Class)-[r:EXTENDS]->(c2:Class)
            WHERE toLower(c1.repo_id) = toLower($canonical_repo_id)
              AND toLower(c2.repo_id) = toLower($canonical_repo_id)
              AND ($project_id IS NULL OR c1.project_id = $project_id)
              AND ($project_id IS NULL OR c2.project_id = $project_id)
              AND ($branch IS NULL OR $branch = '' OR c1.branch = $branch OR c1.branch IS NULL)
              AND ($branch IS NULL OR $branch = '' OR c2.branch = $branch OR c2.branch IS NULL)
            RETURN COALESCE(c1.qualified_name, c1.uid, c1.name) AS source,
                   COALESCE(c2.qualified_name, c2.uid, c2.name) AS target,
                   "EXTENDS" AS relation,
                   properties(r) AS props
            LIMIT $limit
            """,
            max_nodes,
        ),
        _EdgeQuerySpec(
            ("IMPLEMENTS",),
            """
            MATCH (c:Class)-[r:IMPLEMENTS]->(i:Interface)
            WHERE toLower(c.repo_id) = toLower($canonical_repo_id)
              AND toLower(i.repo_id) = toLower($canonical_repo_id)
              AND ($project_id IS NULL OR c.project_id = $project_id)
              AND ($project_id IS NULL OR i.project_id = $project_id)
              AND ($branch IS NULL OR $branch = '' OR c.branch = $branch OR c.branch IS NULL)
              AND ($branch IS NULL OR $branch = '' OR i.branch = $branch OR i.branch IS NULL)
            RETURN COALESCE(c.qualified_name, c.uid, c.name) AS source,
                   COALESCE(i.qualified_name, i.uid, i.name) AS target,
                   "IMPLEMENTS" AS relation,
                   properties(r) AS props
            LIMIT $limit
            """,
            max_nodes,
        ),
        _EdgeQuerySpec(
            ("TESTS",),
            """
            MATCH (t:Test)-[r:TESTS]->(tgt)
            WHERE toLower(t.repo_id) = toLower($canonical_repo_id)
              AND toLower(tgt.repo_id) = toLower($canonical_repo_id)
              AND ($project_id IS NULL OR t.project_id = $project_id)
              AND ($project_id IS NULL OR tgt.project_id = $project_id)
              AND ($branch IS NULL OR $branch = '' OR t.branch = $branch OR t.branch IS NULL)
              AND ($branch IS NULL OR $branch = '' OR tgt.branch = $branch OR tgt.branch IS NULL)
            RETURN COALESCE(t.qualified_name, t.uid, t.name) AS source,
                   COALESCE(tgt.qualified_name, tgt.uid, tgt.name) AS target,
                   "TESTS" AS relation,
                   properties(r) AS props
            LIMIT $limit
            """,
            max_nodes,
        ),
    )

    for spec in optional_edge_specs:
        if any(name in existing_rel_types for name in spec.rel_names):
            records = await client.execute_query(
                spec.query,
                {"canonical_repo_id": canonical_repo_id, "branch": branch, "project_id": project_id, "limit": spec.limit},
            )
            for r in records:
                add_edge(r["source"], r["target"], r["relation"], r.get("props"))

    return edges


def _synthesize_containment_edges(
    nodes: List[Dict[str, Any]],
    edges: List[Dict[str, Any]],
    node_ids: Set[str],
    repo_uid: str,
    clean_root: Optional[str],
) -> None:
    """Guarantee all directories, files, and symbols have structural parent edges."""
    existing_edges = {(e["source"], e["target"]) for e in edges}
    for n in nodes:
        nid = n["id"]
        ntype = n.get("type")
        if ntype == "Directory":
            parent = nid.rsplit("/", 1)[0] if "/" in nid else repo_uid
            if parent not in node_ids and (
                parent == "" or (clean_root and (nid == clean_root or clean_root.startswith(nid + "/")))
            ):
                parent = repo_uid
            if (parent, nid) not in existing_edges and parent in node_ids:
                edges.append({"source": parent, "target": nid, "relation": "CONTAINS"})
                existing_edges.add((parent, nid))
        elif ntype == "File":
            fpath = n.get("path") or nid
            parent = fpath.rsplit("/", 1)[0] if "/" in fpath else repo_uid
            if parent not in node_ids:
                parent = clean_root if (clean_root and clean_root in node_ids) else repo_uid
            if (parent, nid) not in existing_edges and parent in node_ids:
                edges.append({"source": parent, "target": nid, "relation": "CONTAINS"})
                existing_edges.add((parent, nid))
        elif ntype in ("Function", "Class", "Interface", "Type", "Schema", "Router", "Enum", "Symbol"):
            fpath = n.get("path", "")
            if fpath and fpath in node_ids and (fpath, nid) not in existing_edges:
                edges.append({"source": fpath, "target": nid, "relation": "DEFINES"})
                existing_edges.add((fpath, nid))
        elif ntype == "Method":
            pclass = n.get("parentId")
            if pclass and pclass in node_ids and (pclass, nid) not in existing_edges:
                edges.append({"source": pclass, "target": nid, "relation": "HAS_METHOD"})
                existing_edges.add((pclass, nid))


def _finalize_graph_nodes_and_stats(
    nodes: List[Dict[str, Any]],
    edges: List[Dict[str, Any]],
    repo_uid: str,
) -> Dict[str, Any]:
    """Prune orphan Package nodes, compute childCount/parentId, and build summary stats."""
    edge_endpoints = {e["source"] for e in edges} | {e["target"] for e in edges}
    filtered_nodes = [
        n for n in nodes if n["id"] == repo_uid or n.get("type") != "Package" or n["id"] in edge_endpoints
    ]

    child_counts: Dict[str, int] = {}
    parent_map: Dict[str, str] = {}
    for e in edges:
        if e.get("relation") in ("CONTAINS", "DEFINES", "HAS_METHOD"):
            src = e["source"]
            tgt = e["target"]
            child_counts[src] = child_counts.get(src, 0) + 1
            if tgt not in parent_map:
                parent_map[tgt] = src

    for n in filtered_nodes:
        nid = n["id"]
        n["childCount"] = child_counts.get(nid, 0)
        if nid in parent_map:
            n["parentId"] = parent_map[nid]

    extracted_count = sum(
        1
        for n in filtered_nodes
        if n.get("props", {}).get("provenance") != "INFERRED" and n.get("type") not in ("Directory", "Repository")
    )
    inferred_count = sum(
        1 for n in filtered_nodes if n.get("props", {}).get("provenance") == "INFERRED" or n.get("type") == "Inferred"
    )
    dir_count = sum(1 for n in filtered_nodes if n.get("type") == "Directory")
    file_count = sum(1 for n in filtered_nodes if n.get("type") == "File")
    sym_count = sum(
        1 for n in filtered_nodes if n.get("type") not in ("Directory", "File", "Repository", "Package", "Inferred")
    )

    return {
        "nodes": filtered_nodes,
        "edges": edges,
        "stats": {
            "nodeCount": len(filtered_nodes),
            "edgeCount": len(edges),
            "extractedCount": extracted_count,
            "inferredCount": inferred_count,
            "directoryCount": dir_count,
            "fileCount": file_count,
            "symbolCount": sym_count,
            "synthesizedCount": 0,
            "observedCount": 0,
        },
    }


async def get_entire_graph(
    client: Neo4jClient,
    repo_id: str,
    branch: str = "main",
    max_nodes: int = 500,
    project_id: Optional[str] = None,
    root_directory: Optional[str] = None,
) -> Dict[str, Any]:
    """Fetch nodes (Files, Symbols, Packages, Inferred) and edges for a repo."""
    assembly = _GraphAssembly()
    clean_root = root_directory.replace("\\", "/").strip("./").strip("/") if root_directory else None

    canonical_repo_id, repo_uid, repo_node = await _resolve_canonical_repo(client, repo_id, project_id, assembly)
    nodes: List[Dict[str, Any]] = [repo_node]
    nodes.extend(await _fetch_directory_nodes(client, canonical_repo_id, project_id, clean_root, assembly))
    nodes.extend(
        await _fetch_file_nodes(
            client, canonical_repo_id, branch, project_id, clean_root, repo_uid, max_nodes // 3 or 100, assembly
        )
    )
    nodes.extend(
        await _fetch_symbol_nodes(client, canonical_repo_id, branch, project_id, clean_root, max_nodes, assembly)
    )
    nodes.extend(await _fetch_package_nodes(client, canonical_repo_id, assembly, project_id=project_id))

    edges = await _fetch_graph_edges(
        client, canonical_repo_id, max_nodes, assembly, branch=branch, project_id=project_id
    )
    _synthesize_containment_edges(nodes, edges, assembly.node_ids, repo_uid, clean_root)
    return _finalize_graph_nodes_and_stats(nodes, edges, repo_uid)


async def inspect_graph(client: Neo4jClient, repo_id: Optional[str] = None) -> Dict[str, Any]:
    """Inspect graph node counts, relationship counts, and orphan symbols."""
    where = "WHERE n.repo_id = $repo_id" if repo_id else ""
    params = {"repo_id": repo_id} if repo_id else {}

    node_query = f"""
    MATCH (n) {where}
    RETURN labels(n)[0] AS label, count(n) AS count
    ORDER BY count DESC
    """
    node_records = await client.execute_query(node_query, params)
    node_counts = {r["label"]: r["count"] for r in node_records if r.get("label")}

    edge_where = "WHERE a.repo_id = $repo_id" if repo_id else ""
    edge_query = f"""
    MATCH (a)-[r]->(b) {edge_where}
    RETURN type(r) AS rel_type, count(r) AS count
    ORDER BY count DESC
    """
    edge_records = await client.execute_query(edge_query, params)
    edge_counts = {r["rel_type"]: r["count"] for r in edge_records if r.get("rel_type")}

    sym_pred = symbol_label_predicate("s")
    orphan_where = f"WHERE {sym_pred} AND NOT ()-[:DEFINES]->(s)" + (" AND s.repo_id = $repo_id" if repo_id else "")
    orphan_query = f"""
    MATCH (s) {orphan_where}
    RETURN count(s) AS orphan_count
    """
    orphan_records = await client.execute_query(orphan_query, params)
    orphan_count = orphan_records[0]["orphan_count"] if orphan_records else 0

    return {
        "nodes": node_counts,
        "edges": edge_counts,
        "orphan_symbols": orphan_count,
    }
