from __future__ import annotations

import asyncio
import logging
import os
import urllib.request
from pathlib import Path, PurePosixPath
from typing import List, Optional, Tuple

from src.context.contracts import (
    AuthorizedScope,
    ContextItem,
    ContextItemType,
)
from src.context.provenance import create_source
from src.indexer.snapshot import RepositorySnapshot

logger = logging.getLogger(__name__)


def _sanitize_remote_path(file_path: str) -> Optional[str]:
    """Normalize and reject path traversal attempts in remote GitHub paths."""
    if not file_path or "\x00" in file_path:
        return None
    normalized = file_path.strip().replace("\\", "/").lstrip("/")
    if not normalized:
        return None
    posix = PurePosixPath(normalized)
    if ".." in posix.parts:
        return None
    clean = str(posix)
    if clean in ("", "."):
        return None
    return clean


def _fetch_remote_lines(url: str, headers: dict[str, str], timeout: int = 6) -> Optional[List[str]]:
    """Blocking HTTP fetch for remote GitHub raw content."""
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as response:
        if response.status == 200:
            full_text = response.read().decode("utf-8", errors="replace")
            return full_text.splitlines()
    return None


class SourceRetriever:
    """
    Retrieves focused source code snippets for candidate entities/files.
    Strictly reuses RepositorySnapshot for commit isolation to ensure that
    if a commit_sha is requested, source is guaranteed to come from that revision.
    """

    def __init__(self, default_repo_root: Optional[str | Path] = None):
        self._default_repo_root = Path(default_repo_root).resolve() if default_repo_root else None

    def _resolve_repo_path(self, repo_id: str, scope: AuthorizedScope) -> Optional[Path]:
        """Resolves local filesystem directory for repo_id if strictly available."""
        if repo_id in scope.repo_paths and scope.repo_paths[repo_id] is not None:
            p = scope.repo_paths[repo_id]
            if p.exists():
                return p

        # Fallback to default_repo_root ONLY if it matches the target repo name
        if self._default_repo_root and self._default_repo_root.exists():
            repo_name = repo_id.split("/")[-1]
            if self._default_repo_root.name == repo_name or (self._default_repo_root / repo_name).exists():
                return self._default_repo_root

        return None

    def _read_local_lines(
        self, repo_id: str, file_path: str, scope: AuthorizedScope, target_sha: str
    ) -> Tuple[List[str], str]:
        lines: List[str] = []
        resolved_sha = target_sha
        repo_path = self._resolve_repo_path(repo_id, scope)
        if repo_path and repo_path.exists():
            snapshot: Optional[RepositorySnapshot] = None
            try:
                snapshot = RepositorySnapshot(repo_path, target_sha)
                raw_bytes = snapshot.read_bytes(file_path)
                full_text = raw_bytes.decode("utf-8", errors="replace")
                lines = full_text.splitlines()
                resolved_sha = snapshot.resolved_commit_sha
            except Exception as e:
                logger.warning(f"SourceRetriever could not read '{file_path}' from local repo '{repo_id}': {e}")
            finally:
                if snapshot:
                    snapshot.close()
        return lines, resolved_sha

    def _prepare_remote_request(
        self, repo_id: str, file_path: str, scope: AuthorizedScope, commit_sha: Optional[str]
    ) -> Optional[Tuple[str, dict[str, str], str]]:
        clean_path = _sanitize_remote_path(file_path)
        if clean_path is None:
            logger.warning(f"SourceRetriever rejected invalid or traversal remote path '{file_path}'")
            return None

        from src.config import settings

        token = (
            getattr(settings, "github_token", None) or os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
        )
        headers = {"User-Agent": "GitAmi-Agent"}
        if token:
            headers["Authorization"] = f"Bearer {token}"

        ref = commit_sha or scope.default_branch or "main"
        url = f"https://raw.githubusercontent.com/{repo_id}/{ref}/{clean_path}"
        return url, headers, ref

    def _build_snippet_item(
        self,
        repo_id: str,
        file_path: str,
        lines: List[str],
        resolved_sha: str,
        target_sha: str,
        entity_uid: Optional[str],
        symbol_name: Optional[str],
        start_line: Optional[int],
        end_line: Optional[int],
    ) -> ContextItem:
        if start_line is not None and end_line is not None and 1 <= start_line <= len(lines):
            actual_end = min(end_line, len(lines))
            slice_lines = lines[start_line - 1 : actual_end]
            snippet = "\n".join(f"{start_line + i:4d} | {line}" for i, line in enumerate(slice_lines))
            title = f"Source: {symbol_name or file_path} (lines {start_line}-{actual_end})"
        else:
            max_head = min(50, len(lines))
            snippet = "\n".join(f"{i + 1:4d} | {lines[i]}" for i in range(max_head))
            start_line = 1
            end_line = max_head
            title = f"Source: {file_path} (lines 1-{max_head})"

        source = create_source(
            kind="source_code",
            repository_id=repo_id,
            file_path=file_path,
            entity_uid=entity_uid,
            commit_sha=resolved_sha,
            start_line=start_line,
            end_line=end_line,
        )

        item_id = f"source:{repo_id}:{file_path}:{start_line}_{end_line}"
        return ContextItem(
            id=item_id,
            type=ContextItemType.SYMBOL if symbol_name else ContextItemType.FILE,
            title=title,
            content=snippet,
            relevance_score=0.85,
            source=source,
            metadata={
                "resolved_commit_sha": resolved_sha,
                "requested_commit_sha": target_sha,
                "file_path": file_path,
                "start_line": start_line,
                "end_line": end_line,
            },
        )

    def retrieve_snippet(
        self,
        repo_id: str,
        file_path: str,
        scope: AuthorizedScope,
        commit_sha: Optional[str] = None,
        entity_uid: Optional[str] = None,
        symbol_name: Optional[str] = None,
        start_line: Optional[int] = None,
        end_line: Optional[int] = None,
    ) -> Optional[ContextItem]:
        """
        Retrieves a focused code snippet at an explicit commit revision.
        Supports both local on-disk repos and remote GitHub repos.
        """
        if repo_id not in scope.allowed_repo_ids:
            logger.warning(f"SourceRetriever rejected access to unauthorized repo '{repo_id}'")
            return None

        target_sha = commit_sha or "HEAD"
        lines, resolved_sha = self._read_local_lines(repo_id, file_path, scope, target_sha)

        if not lines and "/" in repo_id and not repo_id.startswith("local:"):
            prepared = self._prepare_remote_request(repo_id, file_path, scope, commit_sha)
            if prepared:
                url, headers, ref = prepared
                try:
                    remote_lines = _fetch_remote_lines(url, headers)
                    if remote_lines is not None:
                        lines = remote_lines
                        resolved_sha = ref
                except Exception as e:
                    logger.debug(f"SourceRetriever remote fetch note for '{file_path}': {e}")

        if not lines:
            return None

        return self._build_snippet_item(
            repo_id=repo_id,
            file_path=file_path,
            lines=lines,
            resolved_sha=resolved_sha,
            target_sha=target_sha,
            entity_uid=entity_uid,
            symbol_name=symbol_name,
            start_line=start_line,
            end_line=end_line,
        )

    async def retrieve_snippet_async(
        self,
        repo_id: str,
        file_path: str,
        scope: AuthorizedScope,
        commit_sha: Optional[str] = None,
        entity_uid: Optional[str] = None,
        symbol_name: Optional[str] = None,
        start_line: Optional[int] = None,
        end_line: Optional[int] = None,
    ) -> Optional[ContextItem]:
        """
        Async counterpart to retrieve_snippet that offloads blocking local snapshot
        reads and remote urllib.request.urlopen calls via asyncio.to_thread.
        """
        if repo_id not in scope.allowed_repo_ids:
            logger.warning(f"SourceRetriever rejected access to unauthorized repo '{repo_id}'")
            return None

        target_sha = commit_sha or "HEAD"
        lines, resolved_sha = await asyncio.to_thread(
            self._read_local_lines, repo_id, file_path, scope, target_sha
        )

        if not lines and "/" in repo_id and not repo_id.startswith("local:"):
            prepared = self._prepare_remote_request(repo_id, file_path, scope, commit_sha)
            if prepared:
                url, headers, ref = prepared
                try:
                    remote_lines = await asyncio.to_thread(_fetch_remote_lines, url, headers)
                    if remote_lines is not None:
                        lines = remote_lines
                        resolved_sha = ref
                except Exception as e:
                    logger.debug(f"SourceRetriever remote fetch note for '{file_path}': {e}")

        if not lines:
            return None

        return self._build_snippet_item(
            repo_id=repo_id,
            file_path=file_path,
            lines=lines,
            resolved_sha=resolved_sha,
            target_sha=target_sha,
            entity_uid=entity_uid,
            symbol_name=symbol_name,
            start_line=start_line,
            end_line=end_line,
        )
