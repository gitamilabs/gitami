import asyncio
import json
import os
from dataclasses import asdict
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx
from src.analysis.blast_radius import compute_blast_radius
from src.config import settings
from src.context import ContextRequest, ContextResult, get_governed_engine
from src.graph.client import Neo4jClient
from src.graph.reader import (
    get_dependencies,
    get_dependents,
    get_file_dependencies,
    get_file_symbol_details,
    get_repo_structure,
    get_symbol,
    search_symbols,
)


async def _run_context_engine(
    repo_id: str,
    query: str,
    graph_client: Any = None,
    vector_client: Any = None,
    branch: str = "main",
    max_items: int = 10,
    project_id: Optional[str] = None,
    include_graph: bool = True,
    include_semantic: bool = True,
    include_source: bool = True,
    include_github: bool = True,
    content_type: Optional[str] = None,
) -> ContextResult:
    """Shared helper to execute governed ContextEngine retrieval for MCP tools."""
    effective_project = project_id or repo_id
    engine = get_governed_engine(
        repo_id,
        graph_client=graph_client,
        vector_client=vector_client,
        project_id=effective_project,
    )
    req = ContextRequest(
        project_id=effective_project,
        query=query,
        repository_ids=[repo_id],
        branch=branch,
        max_items=max_items,
        include_graph=include_graph,
        include_semantic=include_semantic,
        include_source=include_source,
        include_github=include_github,
        content_type=content_type,
    )
    return await engine.retrieve(req)


async def tool_get_repo_structure(client: Neo4jClient, repo_id: str, branch: str = "main") -> str:
    """Retrieve full file and symbol hierarchy for a repository."""
    records = await get_repo_structure(client, repo_id=repo_id, branch=branch)
    return json.dumps({"repo_id": repo_id, "branch": branch, "files": records}, indent=2)


async def tool_get_symbol_details(client: Neo4jClient, repo_id: str, qualified_name: str, branch: str = "main") -> str:
    """Retrieve detailed properties, callers, and callees for a given symbol or file qualified_name."""
    qname_clean = qualified_name.strip()

    sym = await get_symbol(client, repo_id, branch, qname_clean)
    if not sym:
        recs = await get_file_symbol_details(client, repo_id, branch, qname_clean)
        if recs:
            all_callers: List[str] = []
            all_callees: List[str] = []
            defined_symbols: List[Dict[str, Any]] = []
            for r in recs:
                defined_symbols.append(
                    {
                        "name": r["symbol"],
                        "kind": r["kind"],
                        "signature": r.get("signature"),
                    }
                )
                all_callers.extend([c for c in r.get("callers", []) if c])
                all_callees.extend([c for c in r.get("callees", []) if c])

            return json.dumps(
                {
                    "query_target": qname_clean,
                    "target_type": "file",
                    "matched_file": recs[0]["file_path"],
                    "defined_symbols": defined_symbols,
                    "callers": list(set(all_callers)),
                    "callees": list(set(all_callees)),
                },
                indent=2,
            )

        return json.dumps({"error": f"Symbol or File matching '{qualified_name}' not found in repo '{repo_id}'"})

    name = sym.get("name", "")
    dependents = await get_dependents(client, repo_id, branch, callee_name=name)
    dependencies = await get_dependencies(
        client, repo_id, branch, caller_qualified_name=sym.get("qualified_name", qualified_name)
    )

    return json.dumps(
        {
            "symbol": sym,
            "callers": dependents,
            "callees": dependencies,
        },
        indent=2,
    )


async def tool_get_blast_radius(
    client: Neo4jClient, repo_id: str, changed_symbols: List[str], branch: str = "main"
) -> str:
    """Compute downstream ripple effect risk score and affected symbols for a list of changed symbol or file names."""
    res = await compute_blast_radius(client, repo_id, branch, changed_symbols)
    return json.dumps(
        {
            "risk_score": res.risk_score,
            "risk_level": res.risk_level,
            "total_affected": res.total_affected,
            "changed_symbols": res.changed_symbols,
            "affected_symbols": [
                {
                    "qualified_name": a.qualified_name,
                    "file_path": a.file_path,
                    "depth": a.depth,
                    "fan_in": a.fan_in,
                }
                for a in res.affected_symbols
            ],
        },
        indent=2,
    )


async def tool_get_file_dependencies(client: Neo4jClient, repo_id: str, file_path: str, branch: str = "main") -> str:
    """Get internal and external dependencies for a file, plus other files that depend on it."""
    records = await get_file_dependencies(client, repo_id=repo_id, branch=branch, file_path=file_path.strip())
    if not records:
        return json.dumps(
            {
                "file_path": file_path,
                "error": f"File matching '{file_path}' not found in repo '{repo_id}'",
                "imported_by_files": [],
                "imports_files": [],
                "external_packages": [],
            },
            indent=2,
        )

    rec = records[0]
    return json.dumps(
        {
            "file_path": rec.get("file_path", file_path),
            "imported_by_files": [x for x in rec.get("imported_by_files", []) if x],
            "imports_files": [x for x in rec.get("imports_files", []) if x],
            "external_packages": [x for x in rec.get("external_packages", []) if x],
        },
        indent=2,
    )


async def tool_search_symbols(client: Neo4jClient, repo_id: str, query_str: str, branch: str = "main") -> str:
    """Fuzzy search symbol names matching query string."""
    records = await search_symbols(client, repo_id=repo_id, branch=branch, query_str=query_str.strip())
    return json.dumps(records, indent=2)


async def tool_vector_search(
    vector_client: Any,
    query_text: str,
    repo_id: Optional[str] = None,
    content_type: Optional[str] = None,
    n_results: int = 5,
    project_id: Optional[str] = None,
) -> str:
    """Semantic similarity search across code, PRs, commits, and issues via ContextEngine."""
    if repo_id:
        res = await _run_context_engine(
            repo_id=repo_id,
            query=query_text,
            graph_client=None,
            vector_client=vector_client,
            max_items=n_results,
            project_id=project_id,
            include_graph=False,
            include_semantic=True,
            include_source=False,
            include_github=False,
            content_type=content_type,
        )
        hits = [{"metadata": item.metadata, "text": item.content} for item in res.items]
        return json.dumps({"query": query_text, "results": hits}, indent=2)

    # Unscoped fallback when no repo_id is specified
    where_clause: Dict[str, Any] = {}
    if project_id and project_id != "default":
        where_clause["project_id"] = project_id
    if content_type:
        where_clause["content_type"] = content_type

    raw = await asyncio.to_thread(
        vector_client.query,
        query_texts=[query_text],
        n_results=n_results,
        where=where_clause or None,
        project_id=project_id,
    )
    hits = []
    if raw and raw.get("documents") and len(raw["documents"]) > 0 and raw["documents"][0]:
        docs = raw["documents"][0]
        metas = raw["metadatas"][0] if raw.get("metadatas") else [{}] * len(docs)
        for doc, meta in zip(docs, metas):
            hits.append({"metadata": meta, "text": doc})
    return json.dumps({"query": query_text, "results": hits}, indent=2)


async def tool_hybrid_search(
    graph_client: Neo4jClient,
    vector_client: Any,
    repo_id: str,
    query_text: str,
    branch: str = "main",
    n_results: int = 5,
    project_id: Optional[str] = None,
) -> str:
    """Perform hybrid search combining vector semantic search and graph structural search via ContextEngine."""
    res = await _run_context_engine(
        repo_id=repo_id,
        query=query_text,
        graph_client=graph_client,
        vector_client=vector_client,
        branch=branch,
        max_items=n_results,
        project_id=project_id,
        include_graph=True,
        include_semantic=True,
        include_source=False,
        include_github=False,
    )
    res_dict = asdict(res)

    items = res_dict.get("items", [])
    res_dict["vector_hits"] = [
        {"document": it.get("content", ""), "metadata": it.get("metadata", {})}
        for it in items
        if it.get("source", {}).get("kind") == "semantic"
        or it.get("source", {}).get("provider") in ("semantic", "vector")
    ]
    res_dict["graph_hits"] = [
        {
            "name": it.get("title", "").replace("Symbol: ", "").replace("File: ", ""),
            "qualified_name": it.get("source", {}).get("entity_uid") or it.get("source", {}).get("file_path", ""),
            "file_path": it.get("source", {}).get("file_path", ""),
        }
        for it in items
        if it.get("source", {}).get("kind") == "graph" or it.get("source", {}).get("provider") in ("graph", "neo4j")
    ]
    return json.dumps(res_dict, indent=2)


async def tool_get_file_content(repo_id: str, file_path: str, branch: str = "main") -> str:
    """Fetch raw source code, documentation, or configuration file contents from repository (GitHub remote or in-memory)."""
    clean_path = file_path.strip().replace("\\", "/").lstrip("/")
    if not clean_path or ".." in Path(clean_path).parts or "\x00" in clean_path:
        return json.dumps(
            {
                "error": f"Invalid file path '{file_path}'",
                "file_path": file_path,
                "content": "",
            },
            indent=2,
        )
    token = getattr(settings, "github_token", None) or os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")

    headers = {"User-Agent": "GitAmi-Agent"}
    if token:
        headers["Authorization"] = f"Bearer {token}"

    # Priority 1: GitHub Remote Fetch (Cloud-native / Diskless)
    if "/" in repo_id and not repo_id.startswith("local:"):
        candidate_branches = list(dict.fromkeys([b for b in [branch, "main", "master", "HEAD"] if b]))

        p_obj = Path(clean_path)
        path_variations = [clean_path]
        if p_obj.name.lower() in ("readme.md", "package.json", "license", "dockerfile", "tsconfig.json"):
            for v in (p_obj.name.upper(), p_obj.name.lower(), p_obj.name.capitalize()):
                cand_rel = (p_obj.parent / v).as_posix() if p_obj.parent != Path(".") else v
                if cand_rel not in path_variations:
                    path_variations.append(cand_rel)

        async with httpx.AsyncClient(timeout=8.0) as http_client:
            for br in candidate_branches:
                for p_cand in path_variations:
                    url = f"https://raw.githubusercontent.com/{repo_id}/{br}/{p_cand}"
                    try:
                        resp = await http_client.get(url, headers=headers)
                        if resp.status_code == 200:
                            text = resp.text
                            lines = text.splitlines()
                            return json.dumps(
                                {
                                    "file_path": p_cand,
                                    "lines_count": len(lines),
                                    "content": text[:5000],
                                    "truncated": len(text) > 5000,
                                    "source": "github_remote",
                                },
                                indent=2,
                            )
                    except Exception:
                        continue

    # Priority 2: Dedicated local repo directory ONLY if explicitly configured (local development)
    repos_dir = os.environ.get("REPOS_DIR")
    target_file = None
    if repos_dir:
        repo_name = repo_id.split("/")[-1]
        repo_slug = repo_id.replace("/", "_")
        cand_dirs = [Path(repos_dir) / repo_name, Path(repos_dir) / repo_slug]
        for cd in cand_dirs:
            cd_resolved = cd.resolve()
            p = (cd_resolved / clean_path).resolve()
            if p.is_relative_to(cd_resolved) and p.exists() and p.is_file():
                target_file = p
                break

    if target_file and target_file.exists():
        try:
            text = target_file.read_text(encoding="utf-8", errors="ignore")
            lines = text.splitlines()
            return json.dumps(
                {
                    "file_path": file_path,
                    "lines_count": len(lines),
                    "content": text[:5000],
                    "truncated": len(text) > 5000,
                    "source": "local_repository",
                },
                indent=2,
            )
        except Exception as e:
            return json.dumps({"error": f"Failed to read file '{file_path}': {str(e)}"})

    return json.dumps(
        {
            "error": f"File '{file_path}' not found in repository '{repo_id}'",
            "file_path": file_path,
            "content": "",
        },
        indent=2,
    )


async def tool_retrieve_context(
    graph_client: Any,
    vector_client: Any,
    repo_id: str,
    query: str,
    branch: str = "main",
    max_items: int = 10,
    project_id: Optional[str] = None,
) -> str:
    """Retrieve governed multi-provider context (graph, vector, source, PRs) via ContextEngine."""
    res = await _run_context_engine(
        repo_id=repo_id,
        query=query,
        graph_client=graph_client,
        vector_client=vector_client,
        branch=branch,
        max_items=max_items,
        project_id=project_id,
    )
    return json.dumps(asdict(res), indent=2)


async def execute_tool_by_name(
    tool_name: str,
    tool_args: Dict[str, Any],
    graph_client: Any,
    vector_client: Any,
    repo_id: str,
    branch: str = "main",
    project_id: Optional[str] = None,
) -> str:
    """Dynamically execute an MCP tool by name with arguments."""
    try:
        if tool_name in ("retrieve_context", "get_governed_context", "context_engine"):
            query = tool_args.get("query") or tool_args.get("q") or ""
            max_items = tool_args.get("max_items", 10)
            return await tool_retrieve_context(
                graph_client=graph_client,
                vector_client=vector_client,
                repo_id=repo_id,
                query=query,
                branch=branch,
                max_items=max_items,
                project_id=project_id,
            )
        elif tool_name == "hybrid_search":
            query = tool_args.get("query") or tool_args.get("query_text") or tool_args.get("q") or ""
            return await tool_hybrid_search(
                graph_client,
                vector_client,
                repo_id=repo_id,
                query_text=query,
                branch=branch,
                project_id=project_id,
            )
        elif tool_name == "vector_search":
            query = tool_args.get("query") or tool_args.get("query_text") or tool_args.get("q") or ""
            ctype = tool_args.get("content_type")
            return await tool_vector_search(
                vector_client,
                query_text=query,
                repo_id=repo_id,
                content_type=ctype,
                project_id=project_id,
            )
        elif tool_name == "get_symbol_details":
            qname = (
                tool_args.get("qualified_name")
                or tool_args.get("symbol_name")
                or tool_args.get("name")
                or tool_args.get("symbol")
                or ""
            )
            return await tool_get_symbol_details(graph_client, repo_id=repo_id, qualified_name=qname, branch=branch)
        elif tool_name == "get_file_dependencies":
            fpath = tool_args.get("file_path") or tool_args.get("file") or tool_args.get("path") or ""
            return await tool_get_file_dependencies(graph_client, repo_id=repo_id, file_path=fpath, branch=branch)
        elif tool_name == "get_file_content":
            fpath = tool_args.get("file_path") or tool_args.get("file") or tool_args.get("path") or "README.md"
            return await tool_get_file_content(repo_id=repo_id, file_path=fpath, branch=branch)
        elif tool_name == "get_blast_radius":
            syms = (
                tool_args.get("changed_symbols")
                or tool_args.get("symbols")
                or tool_args.get("changed_symbol")
                or tool_args.get("symbol")
                or []
            )
            if isinstance(syms, str):
                syms = [syms]
            return await tool_get_blast_radius(graph_client, repo_id=repo_id, changed_symbols=syms, branch=branch)
        elif tool_name == "get_repo_structure":
            return await tool_get_repo_structure(graph_client, repo_id=repo_id, branch=branch)
        elif tool_name == "search_symbols":
            query = (
                tool_args.get("query")
                or tool_args.get("query_str")
                or tool_args.get("q")
                or tool_args.get("symbol")
                or ""
            )
            return await tool_search_symbols(graph_client, repo_id=repo_id, query_str=query, branch=branch)
        else:
            query = tool_args.get("query", str(tool_args))
            return await tool_hybrid_search(
                graph_client,
                vector_client,
                repo_id=repo_id,
                query_text=query,
                branch=branch,
                project_id=project_id,
            )
    except Exception as e:
        return json.dumps({"error": f"Failed to execute tool '{tool_name}': {str(e)}"})
