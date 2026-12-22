import asyncio
import logging
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse
from src.graph.writer import delete_repo_data
from src.web.deps import get_shared_graph_client, get_shared_vector_client
from src.web.routes.graph import invalidate_graph_cache

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/repos", tags=["Repositories"])


def _read_vector_repo_summary():
    vector_client = get_shared_vector_client()
    return set(vector_client.get_distinct_repos()), vector_client.count()


@router.get("")
async def list_repositories(project_id: Optional[str] = Query(None)):
    """List indexed repositories from Vector KB and Graph DB, optionally scoped by project_id."""
    try:
        vector_repos, vector_count = await asyncio.to_thread(_read_vector_repo_summary)

        graph_repos = set()
        graph_client = await get_shared_graph_client()
        if project_id:
            records = await graph_client.execute_query(
                "MATCH (n) WHERE (n:Repository OR n:File) AND n.project_id = $project_id AND n.repo_id IS NOT NULL "
                "RETURN DISTINCT n.repo_id AS repo",
                {"project_id": project_id},
            )
        else:
            records = await graph_client.execute_query(
                "MATCH (n) WHERE (n:Repository OR n:File) AND n.repo_id IS NOT NULL RETURN DISTINCT n.repo_id AS repo"
            )
        for r in records:
            if r.get("repo"):
                graph_repos.add(r["repo"])

        all_repos = sorted(list(graph_repos if project_id else vector_repos.union(graph_repos)))

        return {
            "repos": all_repos,
            "vector_count": vector_count,
            "graph_repos": list(graph_repos),
        }
    except Exception as e:
        logger.exception("Failed to list repositories")
        raise HTTPException(status_code=500, detail=f"Failed to list repositories ({type(e).__name__})")


@router.delete("/{repo_id:path}")
async def delete_repository(
    repo_id: str,
    branch: Optional[str] = Query(None),
    project_id: Optional[str] = Query(None),
):
    """
    Purge all data for a repository from Neo4j Graph DB and Chroma Vector DB.
    Optionally scoped to a specific branch and/or project_id.
    """
    deleted_graph = False
    deleted_vector = False
    error_msgs = []

    # 1. Purge from Neo4j
    try:
        graph_client = await get_shared_graph_client()
        await delete_repo_data(graph_client, repo_id=repo_id, branch=branch, project_id=project_id)
        invalidate_graph_cache(repo_id)
        deleted_graph = True
    except Exception as e:
        logger.exception("Graph deletion failed for repo %s", repo_id)
        error_msgs.append(f"Graph deletion error ({type(e).__name__})")

    # 2. Purge from Chroma Vector DB
    try:
        vector_client = get_shared_vector_client()
        clauses = [{"repo": repo_id}]
        if branch:
            clauses.append({"branch": branch})
        if project_id:
            clauses.append({"project_id": project_id})
        where_filter = clauses[0] if len(clauses) == 1 else {"$and": clauses}
        vector_client.delete(where=where_filter)
        deleted_vector = True
    except Exception as e:
        logger.exception("Vector deletion failed for repo %s", repo_id)
        error_msgs.append(f"Vector deletion error ({type(e).__name__})")

    payload = {
        "success": len(error_msgs) == 0,
        "repo_id": repo_id,
        "branch": branch,
        "deleted_graph": deleted_graph,
        "deleted_vector": deleted_vector,
        "errors": error_msgs,
    }
    if error_msgs:
        return JSONResponse(status_code=500, content=payload)
    return payload
