import os
from pathlib import Path
from typing import Dict, List, Optional, Set

from src.graph.client import Neo4jClient


def resolve_relative_path(importer_file: str, module_path: str, known_files: Set[str]) -> Optional[str]:
    """Resolve an import path (relative ./, ../ or aliases @/, ~/) against known file paths in the repo."""
    if module_path.startswith(("@/", "~/")):
        clean_path = module_path[2:]
        for pfx in ["src/", ""]:
            target_cand = f"{pfx}{clean_path}".strip("/")
            candidates = [
                target_cand,
                f"{target_cand}.js",
                f"{target_cand}.jsx",
                f"{target_cand}.ts",
                f"{target_cand}.tsx",
                f"{target_cand}/index.js",
                f"{target_cand}/index.jsx",
                f"{target_cand}/index.ts",
                f"{target_cand}/index.tsx",
            ]
            for cand in candidates:
                if cand in known_files:
                    return cand
        return None

    importer_dir = Path(importer_file).parent

    # Clean leading ./ or ../ for Path join
    raw_target = (importer_dir / module_path).as_posix()

    # Normalize path strings (strip double slashes, collapse ../ and . components)
    try:
        norm_target = os.path.normpath(raw_target).replace("\\", "/")
    except Exception:
        norm_target = raw_target

    candidates = [
        norm_target,
        f"{norm_target}.js",
        f"{norm_target}.jsx",
        f"{norm_target}.ts",
        f"{norm_target}.tsx",
        f"{norm_target}/index.js",
        f"{norm_target}/index.jsx",
        f"{norm_target}/index.ts",
        f"{norm_target}/index.tsx",
    ]

    for cand in candidates:
        if cand in known_files:
            return cand
    return None


def resolve_python_path(importer_file: str, module_path: str, known_files: Set[str]) -> Optional[str]:
    """Resolve a Python import (e.g. user_model, utils.helpers) against known files in the repo."""
    importer_dir = Path(importer_file).parent
    as_path = module_path.replace(".", "/")

    candidates = [
        f"{as_path}.py",
        f"{as_path}/__init__.py",
        (importer_dir / f"{as_path}.py").as_posix(),
        (importer_dir / f"{as_path}/__init__.py").as_posix(),
    ]

    for cand in candidates:
        if cand in known_files:
            return cand
    return None


async def resolve_repo_imports(client: Neo4jClient, repo_id: str, branch: str) -> Dict[str, int]:
    """Post-processing pass to link File nodes to target internal Symbols and Files, cleaning up local Package stubs."""
    # 1. Fetch all known File paths for this repo_id + branch
    files_query = """
    MATCH (f:File {repo_id: $repo_id, branch: $branch})
    RETURN f.file_path AS file_path
    """
    file_records = await client.execute_query(files_query, {"repo_id": repo_id, "branch": branch})
    known_files = {r["file_path"] for r in file_records if r.get("file_path")}

    if not known_files:
        return {"resolved_internal": 0, "file_dependencies": 0}

    # 2. Fetch all DEPENDS_ON relationships to Package nodes or raw module imports
    imports_query = """
    MATCH (f:File {repo_id: $repo_id, branch: $branch})-[r:DEPENDS_ON]->(p:Package {repo_id: $repo_id, branch: $branch})
    RETURN f.file_path AS importer_file, p.name AS module_path, r.imported_symbol AS imported_symbol
    """
    import_records = await client.execute_query(imports_query, {"repo_id": repo_id, "branch": branch})

    resolved_edges: List[Dict[str, str]] = []
    relative_modules: Set[str] = set()

    for rec in import_records:
        importer_file = rec["importer_file"]
        module_path = rec["module_path"]
        imported_symbol = rec.get("imported_symbol", "")

        if module_path.startswith((".", "@/", "~/")):
            target_file = resolve_relative_path(importer_file, module_path, known_files)
        else:
            target_file = resolve_python_path(importer_file, module_path, known_files)

        if target_file:
            resolved_edges.append(
                {
                    "importer_file": importer_file,
                    "target_file": target_file,
                    "imported_symbol": imported_symbol,
                    "module_path": module_path,
                }
            )
            if module_path.startswith("."):
                relative_modules.add(module_path)

    if not resolved_edges:
        return {"resolved_internal": 0, "file_dependencies": 0}

    # 3. Batch create DEPENDS_ON_FILE and IMPORTS relationships via UNWIND
    link_query = """
    UNWIND $rows AS row
    MATCH (f:File {repo_id: $repo_id, branch: $branch, file_path: row.importer_file})
    MATCH (target:File {repo_id: $repo_id, branch: $branch, file_path: row.target_file})
    MERGE (f)-[:DEPENDS_ON_FILE]->(target)
    WITH f, row
    OPTIONAL MATCH (s:Symbol {repo_id: $repo_id, branch: $branch, file_path: row.target_file, name: row.imported_symbol})
    FOREACH (_ IN CASE WHEN s IS NOT NULL THEN [1] ELSE [] END | MERGE (f)-[:IMPORTS {module_path: row.module_path}]->(s))
    """
    await client.execute_query(link_query, {"repo_id": repo_id, "branch": branch, "rows": resolved_edges})

    # 4. Batch remove redundant external Package stub nodes for relative paths
    if relative_modules:
        del_pkg_query = """
        UNWIND $modules AS module_path
        MATCH (p:Package {repo_id: $repo_id, branch: $branch, name: module_path})
        DETACH DELETE p
        """
        await client.execute_query(
            del_pkg_query, {"repo_id": repo_id, "branch": branch, "modules": sorted(relative_modules)}
        )

    count = len(resolved_edges)
    return {"resolved_internal": count, "file_dependencies": count}
