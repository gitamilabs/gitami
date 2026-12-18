from __future__ import annotations

import asyncio
import logging
from typing import Any, Dict, List, Optional

from src.context.contracts import (
    AuthorizedScope,
    ContextItem,
    ContextItemType,
)
from src.context.provenance import create_source
from src.vector.client import VectorKBClient

logger = logging.getLogger(__name__)


def _normalize_content_type(content_type: Optional[str]) -> Optional[str]:
    if not content_type:
        return None
    ct_lower = content_type.lower()
    if "code" in ct_lower:
        return "code"
    if "pr" in ct_lower or "pull" in ct_lower:
        return "pr"
    if "commit" in ct_lower:
        return "commit"
    if "issue" in ct_lower:
        return "issue"
    return content_type


class SemanticRetriever:
    """
    Retrieves semantic code snippets from the vector store.
    Strictly post-filters results to prevent cross-repository leakage.
    """

    def __init__(self, client: VectorKBClient):
        self.client = client

    async def retrieve(
        self,
        query: str,
        scope: AuthorizedScope,
        limit: int = 10,
        repo_status: Optional[str] = None,
        content_type: Optional[str] = None,
    ) -> List[ContextItem]:
        if not scope.allowed_repo_ids:
            return []

        items: List[ContextItem] = []
        n_per_repo = max(2, limit // max(len(scope.allowed_repo_ids), 1))
        normalized_ct = _normalize_content_type(content_type)

        for repo_id in scope.allowed_repo_ids:
            try:
                base_filter: Dict[str, Any] = {"repo": repo_id}
                if scope.project_id and scope.project_id != "default":
                    base_filter["project_id"] = scope.project_id

                where_filter = dict(base_filter)
                if normalized_ct:
                    where_filter["content_type"] = normalized_ct

                res = await asyncio.to_thread(
                    self.client.query,
                    query_texts=[query],
                    n_results=n_per_repo,
                    where=where_filter,
                    project_id=scope.project_id,
                )
                has_docs = bool(res and res.get("documents") and len(res["documents"]) > 0 and res["documents"][0])
                if not has_docs and normalized_ct:
                    res = await asyncio.to_thread(
                        self.client.query,
                        query_texts=[query],
                        n_results=n_per_repo,
                        where=base_filter,
                        project_id=scope.project_id,
                    )
            except Exception as e:
                logger.warning(f"Vector search failed for repo '{repo_id}': {e}")
                continue

            if not res:
                continue

            documents = res.get("documents", [[]])[0] if res.get("documents") else []
            metadatas = res.get("metadatas", [[]])[0] if res.get("metadatas") else []
            distances = res.get("distances", [[]])[0] if res.get("distances") else []
            ids = res.get("ids", [[]])[0] if res.get("ids") else []

            for idx, doc in enumerate(documents):
                meta = metadatas[idx] if idx < len(metadatas) else {}
                doc_id = ids[idx] if idx < len(ids) else f"vec_{repo_id}_{idx}"
                dist = distances[idx] if idx < len(distances) else 0.5

                # STRICT SECURITY GATE: Enforce repository boundary
                hit_repo = meta.get("repo") or repo_id
                if hit_repo not in scope.allowed_repo_ids:
                    logger.warning(
                        f"Cross-repo vector leakage prevented! Hit repo '{hit_repo}' not in authorized scope {scope.allowed_repo_ids}"
                    )
                    continue

                hit_proj = meta.get("project_id")
                if (
                    hit_proj
                    and scope.project_id
                    and scope.project_id != "default"
                    and hit_proj != "default"
                    and hit_proj != scope.project_id
                ):
                    logger.warning(
                        f"Cross-project vector leakage prevented! Hit project '{hit_proj}' does not match authorized scope project '{scope.project_id}'"
                    )
                    continue

                file_path = meta.get("file_path", "")
                symbol = meta.get("symbol") or meta.get("name", "")
                commit_sha = meta.get("commit_hash") or meta.get("last_valid_commit")
                start_line = meta.get("start_line")

                # Convert distance to normalized similarity (0.0 - 1.0)
                raw_sim = max(0.0, min(1.0, 1.0 - float(dist)))
                is_degraded = repo_status == "DEGRADED_VECTOR"
                sim_score = raw_sim * 0.5 if is_degraded else raw_sim
                rel_score = round(raw_sim * 0.4 if is_degraded else raw_sim * 0.8, 4)

                source = create_source(
                    kind="semantic",
                    repository_id=hit_repo,
                    file_path=file_path,
                    entity_uid=meta.get("uid"),
                    commit_sha=commit_sha,
                    start_line=start_line,
                    confidence=sim_score,
                )

                title_text = (
                    f"Code: {symbol} in {file_path}" if symbol and file_path else f"Snippet: {file_path or doc_id}"
                )

                meta_dict = {
                    "similarity": sim_score,
                    "symbol": symbol,
                    "file_path": file_path,
                    "distance": dist,
                }
                if is_degraded:
                    meta_dict["degraded_vector"] = True

                items.append(
                    ContextItem(
                        id=f"sem:{doc_id}",
                        type=ContextItemType.SEMANTIC_CODE,
                        title=title_text,
                        content=doc,
                        relevance_score=rel_score,
                        source=source,
                        metadata=meta_dict,
                    )
                )

        return items
