"""VectorKBClient — public facade over pluggable vector store and embedding model.

The backend is selected entirely by the .env keys:
    VECTOR_DB : chroma_local | chroma_cloud | memory
    EMBEDDER  : gemini | openai | fastembed

All callers (cli.py, pipeline.py, web/app.py, mcp/server.py, etc.)
continue to instantiate VectorKBClient() with no arguments — the factories handle
backend selection transparently.
"""
import asyncio
import hashlib
import logging
import re
from enum import Enum
from typing import Any, Dict, List, Optional

from src.vector.embedders.factory import get_embedding_function
from src.vector.splitter import split_markdown_text
from src.vector.stores.factory import get_vector_store

logger = logging.getLogger(__name__)

# Chroma Cloud enforces a maximum document size limit of 16,384 bytes (16 KB) per document
# and an ID size quota limit of 128 bytes per document ID.
# We set safe limits with headroom to guarantee no upsert payload fails quota validation.
MAX_DOCUMENT_BYTES = 12000
MAX_CODE_BODY_CHARS = 4000
MAX_DOC_ID_BYTES = 64


def generate_doc_id(prefix: str, unique_key: str, hint: str = "", max_bytes: int = MAX_DOC_ID_BYTES) -> str:
    """
    Generate a deterministic, collision-proof document ID guaranteed to be <= max_bytes
    (default 64, well within Chroma Cloud's 128-byte quota limit).

    Includes a human-readable slug from `hint` (e.g. symbol or filename) + 32-hex-char SHA256 of `unique_key`.
    Format: {prefix}_{clean_hint[:24]}_{sha256(unique_key)[:32]}
    """
    clean_hint = re.sub(r"[^a-zA-Z0-9_]", "_", hint).strip("_")
    if clean_hint:
        clean_hint = clean_hint[:24]
        slug = f"{prefix}_{clean_hint}"
    else:
        slug = prefix

    key_hash = hashlib.sha256(unique_key.encode("utf-8")).hexdigest()[:32]
    candidate = f"{slug}_{key_hash}"
    if len(candidate.encode("utf-8")) <= max_bytes:
        return candidate
    return f"{prefix}_{key_hash}"


def _sanitize_document_size(doc: str, max_bytes: int = MAX_DOCUMENT_BYTES) -> str:
    """
    Ensure the document text does not exceed `max_bytes` when UTF-8 encoded.
    Truncates cleanly along character boundaries and appends a truncation notice.
    """
    if not doc:
        return ""
    encoded = doc.encode("utf-8")
    if len(encoded) <= max_bytes:
        return doc

    trunc_indicator = "\n... [truncated for vector index]"
    indicator_bytes = len(trunc_indicator.encode("utf-8"))
    budget = max(0, max_bytes - indicator_bytes)
    truncated_text = encoded[:budget].decode("utf-8", errors="ignore")
    return truncated_text + trunc_indicator


class ContentType(str, Enum):
    CODE = "code"
    PR = "pr"
    COMMIT = "commit"
    ISSUE = "issue"


class VectorKBClient:
    def __init__(self, persist_directory: Optional[str] = None, api_key: Optional[str] = None):
        """
        Initialise the vector knowledge base client.

        :param persist_directory: Deprecated — use CHROMA_PERSIST_DIR in .env instead.
                                  Accepted for backward-compatibility but ignored when
                                  a cloud or non-Chroma backend is active.
        :param api_key: Deprecated — use GEMINI_API_KEY in .env instead.
                        Accepted for backward-compatibility only.
        """
        import src.config as config_module

        current_settings = config_module.settings
        # Override chroma persist dir on a local copy so global settings are never mutated
        if persist_directory:
            current_settings = current_settings.model_copy(
                update={"chroma_persist_dir": persist_directory}
            )

        self._embedder = get_embedding_function(current_settings)
        self._store = get_vector_store(current_settings, self._embedder)
        self._batch_size: int = self._store.batch_size


    # ── Internal helpers ──────────────────────────────────────────────────────

    def _upsert(self, doc_id: str, document: str, metadata: Dict[str, Any]) -> None:
        """Upsert a single document with guaranteed size bounds."""
        sanitized_doc = _sanitize_document_size(document)
        self._store.upsert(ids=[doc_id], documents=[sanitized_doc], metadatas=[metadata])

    def _normalize_where(self, where: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        """Normalise a flat metadata dict into ChromaDB-style $and filter with key and casing normalization."""
        if not where:
            return None
        norm_dict = dict(where)
        # Normalize repo_id to repo
        if "repo_id" in norm_dict and "repo" not in norm_dict:
            norm_dict["repo"] = norm_dict.pop("repo_id")

        # Resolve repository casing if repo is present
        if "repo" in norm_dict and isinstance(norm_dict["repo"], str):
            target_repo = norm_dict["repo"]
            try:
                distinct_repos = self.get_distinct_repos()
                for dr in distinct_repos:
                    if dr.lower() == target_repo.lower():
                        norm_dict["repo"] = dr
                        break
            except Exception:
                pass

        for key in ("$and", "$or"):
            if key in norm_dict:
                return norm_dict
        clean_items = [{k: v} for k, v in norm_dict.items() if v is not None and v != ""]
        if not clean_items:
            return None
        if len(clean_items) == 1:
            return clean_items[0]
        return {"$and": clean_items}

    # ── Write methods (identical signatures to previous implementation) ────────

    def add_code_entry(
        self,
        repo: str,
        branch: str,
        file_path: str,
        symbol: str,
        signature: str,
        description: str,
        commit_hash: str,
        start_line: Optional[int] = None,
        code_body: str = "",
        project_id: str = "default",
        team_id: Optional[str] = None,
    ) -> None:
        """Add or update a single code symbol entry."""
        line_suffix = f":{start_line}" if start_line is not None else ""
        unique_key = f"{project_id}:{repo}:{branch}:{file_path}:{symbol}{line_suffix}"
        doc_id = generate_doc_id("code", unique_key, hint=symbol)

        doc_parts = [
            f"File: {file_path}" + (f" (lines {start_line})" if start_line else ""),
            f"Symbol: {symbol}",
            f"Signature:\n{signature}",
            f"Description:\n{description}",
        ]
        if code_body:
            if len(code_body) > MAX_CODE_BODY_CHARS:
                code_body = code_body[:MAX_CODE_BODY_CHARS] + "\n... [implementation truncated]"
            doc_parts.append(f"Implementation Code:\n{code_body}")
        document = _sanitize_document_size("\n\n".join(doc_parts))

        metadata = {
            "project_id": project_id,
            "team_id": team_id or "",
            "repo": repo,
            "repo_id": repo,
            "branch": branch,
            "file_path": file_path,
            "symbol": symbol,
            "content_type": ContentType.CODE.value,
            "commit_hash": commit_hash,
            "last_valid_commit": commit_hash,
        }
        self._upsert(doc_id, document, metadata)

    def add_code_entries_batch(self, entries: List[Dict[str, Any]]) -> Dict[str, int]:
        """
        Batch upsert multiple code entries with per-batch resilience and retry.
        Deduplicates by unique doc_id, enforces size quotas, and falls back to item-by-item upsert.
        """
        if not entries:
            return {"total": 0, "successful": 0, "failed": 0}

        unique_map: Dict[str, tuple] = {}
        for item in entries:
            start_line = item.get("start_line")
            project_id = item.get("project_id", "default")
            team_id = item.get("team_id", "")
            line_suffix = f":{start_line}" if start_line is not None else ""
            unique_key = f"{project_id}:{item['repo']}:{item['branch']}:{item['file_path']}:{item['symbol']}{line_suffix}"
            doc_id = generate_doc_id("code", unique_key, hint=item["symbol"])

            doc_parts = [
                f"File: {item['file_path']}" + (f" (lines {start_line})" if start_line else ""),
                f"Symbol: {item['symbol']}",
                f"Signature:\n{item['signature']}",
                f"Description:\n{item['description']}",
            ]
            code_body = item.get("code_body", "")
            if code_body:
                if len(code_body) > MAX_CODE_BODY_CHARS:
                    code_body = code_body[:MAX_CODE_BODY_CHARS] + "\n... [implementation truncated]"
                doc_parts.append(f"Implementation Code:\n{code_body}")
            document = _sanitize_document_size("\n\n".join(doc_parts))

            metadata = {
                "project_id": project_id,
                "team_id": team_id,
                "repo": item["repo"],
                "repo_id": item["repo"],
                "branch": item["branch"],
                "file_path": item["file_path"],
                "symbol": item["symbol"],
                "content_type": ContentType.CODE.value,
                "commit_hash": item["commit_hash"],
                "last_valid_commit": item["commit_hash"],
            }
            unique_map[doc_id] = (document, metadata)

        doc_ids = list(unique_map.keys())
        docs = [v[0] for v in unique_map.values()]
        metas = [v[1] for v in unique_map.values()]

        successful_count = 0
        failed_count = 0

        for i in range(0, len(doc_ids), self._batch_size):
            batch_ids = doc_ids[i:i + self._batch_size]
            batch_docs = docs[i:i + self._batch_size]
            batch_metas = metas[i:i + self._batch_size]
            batch_idx = (i // self._batch_size) + 1

            try:
                self._store.upsert(
                    ids=batch_ids,
                    documents=batch_docs,
                    metadatas=batch_metas,
                )
                successful_count += len(batch_ids)
            except Exception as e:
                logger.warning(
                    f"Vector upsert failed for batch {batch_idx} ({len(batch_ids)} docs): {e}. "
                    "Falling back to resilient item-by-item upsert..."
                )
                # Resilient fallback: Upsert item by item so a single oversized or malformed doc doesn't fail the batch
                for doc_id, doc_text, meta in zip(batch_ids, batch_docs, batch_metas):
                    try:
                        sanitized = _sanitize_document_size(doc_text)
                        self._store.upsert(
                            ids=[doc_id],
                            documents=[sanitized],
                            metadatas=[meta],
                        )
                        successful_count += 1
                    except Exception as item_err:
                        logger.error(f"Permanent vector upsert failure for doc {doc_id}: {item_err}")
                        failed_count += 1

        return {"total": len(doc_ids), "successful": successful_count, "failed": failed_count}

    async def batch_upsert(
        self,
        repo: str,
        records: List[Dict[str, Any]],
        project_id: str = "default",
        team_id: Optional[str] = None,
    ) -> Dict[str, int]:
        """
        Asynchronously batch upsert arbitrary records (used by DocAgent and agentic workflows).
        Validates document sizes and falls back to item-by-item upsert if batch fails.
        """
        if not records:
            return {"total": 0, "successful": 0, "failed": 0}

        doc_ids: List[str] = []
        documents: List[str] = []
        metadatas: List[Dict[str, Any]] = []

        for idx, rec in enumerate(records):
            file_path = rec.get("file_path", f"doc_{idx}")
            raw_name = rec.get("name", str(idx))
            rec_proj = rec.get("project_id", project_id)
            rec_team = rec.get("team_id", team_id or "")
            unique_key = f"{rec_proj}:{repo}:{file_path}:{raw_name}:{idx}"
            doc_id = generate_doc_id("doc", unique_key, hint=raw_name)
            content = _sanitize_document_size(rec.get("content", ""))
            meta = {
                "project_id": rec_proj,
                "team_id": rec_team,
                "repo": repo,
                "repo_id": repo,
                "file_path": file_path,
                "kind": rec.get("kind", "documentation"),
                "name": raw_name,
                "content_type": ContentType.PR.value if rec.get("kind") == "pr" else "doc",
            }
            doc_ids.append(doc_id)
            documents.append(content)
            metadatas.append(meta)

        try:
            await asyncio.to_thread(
                self._store.upsert, ids=doc_ids, documents=documents, metadatas=metadatas
            )
            return {"total": len(records), "successful": len(records), "failed": 0}
        except Exception as e:
            logger.warning(f"Batch upsert failed in batch_upsert: {e}. Falling back to item-by-item...")
            successful = 0
            failed = 0
            for d_id, d_doc, d_meta in zip(doc_ids, documents, metadatas):
                try:
                    await asyncio.to_thread(
                        self._store.upsert, ids=[d_id], documents=[d_doc], metadatas=[d_meta]
                    )
                    successful += 1
                except Exception as item_err:
                    logger.error(f"Failed to upsert doc {d_id}: {item_err}")
                    failed += 1
            return {"total": len(records), "successful": successful, "failed": failed}

    def add_pr_entry(
        self,
        repo: str,
        branch: str,
        pr_id: str,
        description_text: str,
        commit_hash: str,
        project_id: str = "default",
        team_id: Optional[str] = None,
    ) -> None:
        """Add or update a Pull Request entry, splitting into semantic markdown chunks if large."""
        chunks = split_markdown_text(description_text, chunk_size=800, chunk_overlap=80)
        if not chunks:
            chunks = [description_text]

        for idx, chunk in enumerate(chunks):
            unique_key = f"{project_id}:{repo}:{branch}:{pr_id}:{idx}"
            doc_id = generate_doc_id("pr", unique_key, hint=f"pr_{pr_id}_{idx}")
            metadata = {
                "project_id": project_id,
                "team_id": team_id or "",
                "repo": repo,
                "repo_id": repo,
                "branch": branch,
                "pr_id": pr_id,
                "content_type": ContentType.PR.value,
                "commit_hash": commit_hash,
                "last_valid_commit": commit_hash,
                "chunk_index": idx,
                "total_chunks": len(chunks),
            }
            self._upsert(doc_id, chunk, metadata)

    def add_commit_entry(
        self,
        repo: str,
        branch: str,
        commit_hash: str,
        commit_message: str,
        project_id: str = "default",
        team_id: Optional[str] = None,
    ) -> None:
        """Add a commit message entry, chunking if message is extensive."""
        chunks = split_markdown_text(commit_message, chunk_size=800, chunk_overlap=80)
        if not chunks:
            chunks = [commit_message]

        for idx, chunk in enumerate(chunks):
            unique_key = f"{project_id}:{repo}:{branch}:{commit_hash}:{idx}"
            doc_id = generate_doc_id("commit", unique_key, hint=commit_hash[:8])
            metadata = {
                "project_id": project_id,
                "team_id": team_id or "",
                "repo": repo,
                "repo_id": repo,
                "branch": branch,
                "content_type": ContentType.COMMIT.value,
                "commit_hash": commit_hash,
                "last_valid_commit": commit_hash,
                "chunk_index": idx,
                "total_chunks": len(chunks),
            }
            self._upsert(doc_id, chunk, metadata)

    def add_issue_entry(
        self,
        repo: str,
        issue_id: str,
        issue_text: str,
        project_id: str = "default",
        team_id: Optional[str] = None,
    ) -> None:
        """Add or update an Issue entry, chunking long issue descriptions semantically."""
        chunks = split_markdown_text(issue_text, chunk_size=800, chunk_overlap=80)
        if not chunks:
            chunks = [issue_text]

        for idx, chunk in enumerate(chunks):
            unique_key = f"{project_id}:{repo}:{issue_id}:{idx}"
            doc_id = generate_doc_id("issue", unique_key, hint=f"issue_{issue_id}_{idx}")
            metadata = {
                "project_id": project_id,
                "team_id": team_id or "",
                "repo": repo,
                "repo_id": repo,
                "issue_id": issue_id,
                "content_type": ContentType.ISSUE.value,
                "chunk_index": idx,
                "total_chunks": len(chunks),
            }
            self._upsert(doc_id, chunk, metadata)

    # ── Lifecycle methods ──────────────────────────────────────────────────────

    def roll_forward_commit(
        self, repo: str, branch: str, old_commit_hash: str, new_commit_hash: str
    ) -> None:
        """
        Update last_valid_commit and commit_hash for all entries in a repo/branch
        that still reference old_commit_hash.
        """
        while True:
            results = self._store.get(
                where={
                    "$and": [
                        {"repo": repo},
                        {"branch": branch},
                        {"last_valid_commit": old_commit_hash},
                    ]
                },
                include=["metadatas"],
                limit=1000,
            )

            if not results or not results.get("ids"):
                break

            ids_to_update = results["ids"]
            metadatas_to_update = results["metadatas"]

            for meta in metadatas_to_update:
                meta["last_valid_commit"] = new_commit_hash
                meta["commit_hash"] = new_commit_hash

            self._store.update(ids=ids_to_update, metadatas=metadatas_to_update)
            if len(ids_to_update) < 1000:
                break

    def delete_stale_entries(self, repo: str, branch: str, latest_commit_hash: str) -> None:
        """Delete entries for a repo/branch that do not have the latest commit hash."""
        self._store.delete(
            where={
                "$and": [
                    {"repo": repo},
                    {"branch": branch},
                    {"last_valid_commit": {"$ne": latest_commit_hash}},
                ]
            }
        )

    def delete(self, where: Dict[str, Any]) -> None:
        """
        Delete all documents matching the given metadata filter.
        Convenience method that replaces direct .collection.delete() calls.
        """
        self._store.delete(where=where)

    # ── Query ──────────────────────────────────────────────────────────────────

    def query(
        self,
        query_texts: List[str],
        n_results: int = 5,
        where: Optional[Dict[str, Any]] = None,
        project_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Semantic similarity search with automatic $and formatting and scoped fallback.
        Guarantees no cross-repository data leakage when a repository or project filter is specified.
        """
        norm_where = dict(where) if where else {}
        if "repo_id" in norm_where and "repo" not in norm_where:
            norm_where["repo"] = norm_where.pop("repo_id")

        if project_id and project_id != "default":
            if "$and" in norm_where:
                norm_where["$and"].append({"project_id": project_id})
            elif "project_id" not in norm_where:
                norm_where["project_id"] = project_id

        parsed_where = self._normalize_where(norm_where) if norm_where else None
        has_scope = bool(project_id and project_id != "default") or ("repo" in norm_where)

        try:
            res = self._store.query(
                query_texts=query_texts,
                n_results=n_results,
                where=parsed_where,
            )
        except Exception as e:
            logger.warning(f"Vector store query error with where={parsed_where}: {e}")
            # If query failed with a combined filter, attempt querying with only the repo filter
            if "repo" in norm_where:
                try:
                    repo_clause = self._normalize_where({"repo": norm_where["repo"]})
                    res = self._store.query(query_texts=query_texts, n_results=n_results, where=repo_clause)
                except Exception:
                    res = {"documents": [[]], "metadatas": [[]], "distances": [[]]}
            else:
                res = {"documents": [[]], "metadatas": [[]], "distances": [[]]}

        # If scoped to a specific repo or project, NEVER relax the query to unrestricted global search.
        # Global fallback is only permissible when no repository or project constraint was provided.
        if parsed_where and res and res.get("documents") and res["documents"][0] == []:
            if not has_scope:
                res = self._store.query(query_texts=query_texts, n_results=n_results)

        return res


    def count(self) -> int:

        """Return total document count in the active vector store."""
        if hasattr(self._store, "count"):
            return self._store.count()
        return 0

    def get_distinct_repos(self) -> List[str]:
        """Return list of unique repository identifiers stored in the active vector store."""
        if hasattr(self._store, "get_distinct_repos"):
            return self._store.get_distinct_repos()
        return []

    @property
    def collection(self):
        """Backward-compatibility property returning store or underlying collection."""
        if hasattr(self._store, "_collection"):
            return getattr(self._store, "_collection")
        return self._store

