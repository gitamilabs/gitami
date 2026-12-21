from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from src.indexer.contracts import ChangedFileType, DiffResult
from src.indexer.remote import GitHubApiDiffer, RemoteGitHubSnapshot


@pytest.fixture
def sample_compare_payload():
    return {
        "status": "ahead",
        "ahead_by": 2,
        "behind_by": 0,
        "total_commits": 2,
        "files": [
            {
                "filename": "src/utils.ts",
                "status": "added",
                "additions": 15,
                "deletions": 0,
                "changes": 15,
                "patch": "@@ -0,0 +1,15 @@\n+export function helper() {}",
            },
            {
                "filename": "src/auth.ts",
                "status": "modified",
                "additions": 5,
                "deletions": 2,
                "changes": 7,
                "patch": "@@ -10,2 +10,5 @@",
            },
            {
                "filename": "src/old_helpers.ts",
                "status": "removed",
                "additions": 0,
                "deletions": 20,
                "changes": 20,
            },
            {
                "filename": "src/services/user_service.ts",
                "previous_filename": "src/user_service.ts",
                "status": "renamed",
                "additions": 1,
                "deletions": 1,
                "changes": 2,
            },
        ],
    }


@pytest.mark.asyncio
async def test_github_differ_computes_delta_successfully(sample_compare_payload):
    differ = GitHubApiDiffer()

    with patch.object(differ, "_fetch_compare_api", new=AsyncMock(return_value=sample_compare_payload)):
        res = await differ.compute_diff(
            full_name="owner/repo",
            base_commit_sha="base_111",
            target_commit_sha="head_222",
            access_token="test_token",
        )

        assert isinstance(res, DiffResult)
        assert res.base_commit_sha == "base_111"
        assert res.target_commit_sha == "head_222"
        assert res.is_ancestor is True
        assert res.is_safe_incremental is True
        assert res.fallback_reason is None

        # Verify categorization
        assert len(res.added) == 1
        assert res.added[0].path == "src/utils.ts"
        assert res.added[0].change_type == ChangedFileType.ADDED

        assert len(res.modified) == 1
        assert res.modified[0].path == "src/auth.ts"
        assert res.modified[0].change_type == ChangedFileType.MODIFIED

        assert len(res.deleted) == 1
        assert res.deleted[0].path == "src/old_helpers.ts"
        assert res.deleted[0].change_type == ChangedFileType.DELETED

        assert len(res.renamed) == 1
        assert res.renamed[0].path == "src/services/user_service.ts"
        assert res.renamed[0].old_path == "src/user_service.ts"
        assert res.renamed[0].change_type == ChangedFileType.RENAMED


@pytest.mark.asyncio
async def test_github_differ_detects_force_push_divergence():
    differ = GitHubApiDiffer()
    diverged_payload = {
        "status": "diverged",
        "ahead_by": 3,
        "behind_by": 5,
        "files": [{"filename": "src/auth.ts", "status": "modified"}],
    }

    with patch.object(differ, "_fetch_compare_api", new=AsyncMock(return_value=diverged_payload)):
        res = await differ.compute_diff(
            full_name="owner/repo",
            base_commit_sha="base_111",
            target_commit_sha="head_222",
        )

        assert res.is_ancestor is False
        assert res.is_safe_incremental is False
        assert "diverged" in (res.fallback_reason or "").lower()


@pytest.mark.asyncio
async def test_github_differ_detects_oversized_diff_threshold():
    differ = GitHubApiDiffer(max_changed_files_threshold=50)
    oversized_files = [{"filename": f"src/file_{i}.ts", "status": "modified"} for i in range(55)]
    oversized_payload = {
        "status": "ahead",
        "ahead_by": 1,
        "behind_by": 0,
        "files": oversized_files,
    }

    with patch.object(differ, "_fetch_compare_api", new=AsyncMock(return_value=oversized_payload)):
        res = await differ.compute_diff(
            full_name="owner/repo",
            base_commit_sha="base_111",
            target_commit_sha="head_222",
        )

        assert res.is_safe_incremental is False
        assert "exceeds" in (res.fallback_reason or "").lower()


@pytest.mark.asyncio
async def test_github_differ_detects_root_config_alteration():
    differ = GitHubApiDiffer()
    config_payload = {
        "status": "ahead",
        "ahead_by": 1,
        "behind_by": 0,
        "files": [
            {"filename": "src/auth.ts", "status": "modified"},
            {"filename": "tsconfig.json", "status": "modified"},
        ],
    }

    with patch.object(differ, "_fetch_compare_api", new=AsyncMock(return_value=config_payload)):
        res = await differ.compute_diff(
            full_name="owner/repo",
            base_commit_sha="base_111",
            target_commit_sha="head_222",
        )

        assert res.is_safe_incremental is False
        assert "configuration file" in (res.fallback_reason or "").lower()


def test_remote_github_snapshot_reads_in_memory_bytes_without_disk(tmp_path):
    # Remote snapshot holds files in memory
    preloaded = {
        "src/auth.ts": b"export function login() { return true; }",
        "src/utils.ts": b"export const PI = 3.14;",
    }

    snapshot = RemoteGitHubSnapshot(
        full_name="owner/repo",
        commit_sha="target_commit_sha_123",
        access_token="mock_token",
        preloaded_files=preloaded,
    )

    with snapshot:
        assert snapshot.resolved_commit_sha == "target_commit_sha_123"
        assert snapshot.read_bytes("src/auth.ts") == b"export function login() { return true; }"
        assert snapshot.read_bytes("src/utils.ts") == b"export const PI = 3.14;"
        assert sorted(snapshot.list_files()) == ["src/auth.ts", "src/utils.ts"]

    # Trying to read a non-existent file raises FileNotFoundError
    with pytest.raises(FileNotFoundError):
        snapshot.read_bytes("src/missing.ts")


@pytest.mark.asyncio
async def test_github_differ_fetch_compare_api_uses_async_httpx(sample_compare_payload):
    differ = GitHubApiDiffer()
    mock_resp = MagicMock()
    mock_resp.json.return_value = sample_compare_payload
    mock_resp.raise_for_status = MagicMock()

    mock_client = AsyncMock()
    mock_client.get = AsyncMock(return_value=mock_resp)
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=False)

    with patch("src.indexer.remote.httpx.AsyncClient", return_value=mock_client) as mock_cls:
        res = await differ.compute_diff(
            full_name="owner/repo",
            base_commit_sha="base_111",
            target_commit_sha="head_222",
            access_token="tok",
        )

    assert mock_cls.called
    assert mock_cls.call_args.kwargs.get("timeout") is not None
    assert res.is_safe_incremental is True
    assert len(res.added) == 1


@pytest.mark.asyncio
async def test_remote_github_snapshot_aread_bytes_fetches_via_httpx():
    snapshot = RemoteGitHubSnapshot(
        full_name="owner/repo",
        commit_sha="sha123",
        access_token="tok",
    )
    mock_resp = MagicMock()
    mock_resp.content = b"print('hello')"
    mock_resp.raise_for_status = MagicMock()

    mock_client = AsyncMock()
    mock_client.get = AsyncMock(return_value=mock_resp)
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=False)

    with patch("src.indexer.remote.httpx.AsyncClient", return_value=mock_client) as mock_cls:
        data = await snapshot.aread_bytes("src/app.py")

    assert mock_cls.called
    assert data == b"print('hello')"
    assert snapshot.read_bytes("src/app.py") == b"print('hello')"

    request = httpx.Request("GET", "https://raw.githubusercontent.com/owner/repo/sha123/src/missing.py")
    resp_404 = httpx.Response(404, request=request)
    mock_resp_404 = MagicMock()
    mock_resp_404.raise_for_status.side_effect = httpx.HTTPStatusError("404", request=request, response=resp_404)
    mock_client.get = AsyncMock(return_value=mock_resp_404)

    with patch("src.indexer.remote.httpx.AsyncClient", return_value=mock_client):
        with pytest.raises(FileNotFoundError):
            await snapshot.aread_bytes("src/missing.py")


@pytest.mark.asyncio
async def test_remote_incremental_rewiring_uses_async_read():
    """Verify remote incremental rewiring reads affected files via async aread_bytes."""
    from src.indexer.contracts import ChangedFile
    from src.indexer.pipeline import RepositoryIndexer
    from src.parsing.models import ParseResult

    mock_graph = AsyncMock()
    indexer = RepositoryIndexer(graph_client=mock_graph, vector_client=None)

    diff_res = DiffResult(
        base_commit_sha="base_111",
        target_commit_sha="head_222",
        is_ancestor=True,
        is_safe_incremental=True,
        changed_files=[ChangedFile(path="src/lib.py", change_type=ChangedFileType.MODIFIED)],
    )

    async def fake_aread_bytes(self, file_path: str) -> bytes:
        return b"def foo():\n    return 42\n"

    fake_pr = ParseResult(file_path="src/caller.py", language="python", symbols=[])

    with (
        patch("src.indexer.pipeline.GitHubApiDiffer") as mock_differ_cls,
        patch("src.indexer.pipeline.GraphIndexer") as mock_gi_cls,
        patch.object(RemoteGitHubSnapshot, "aread_bytes", new=fake_aread_bytes),
        patch.object(indexer.parser, "parse_code_bytes", return_value=fake_pr),
    ):
        mock_differ_cls.return_value.compute_diff = AsyncMock(return_value=diff_res)

        gi = mock_gi_cls.return_value
        gi.find_affected_files = AsyncMock(return_value={"src/caller.py"})
        gi.delete_file_and_symbols = AsyncMock()
        gi.reconcile_file_symbols = AsyncMock(return_value=(0, 1, 0))
        gi.purge_file_outgoing_relationships = AsyncMock()
        gi.index_heritage = AsyncMock(return_value=0)
        gi.index_calls_and_imports = AsyncMock(return_value=(0, 0))
        gi.index_tests = AsyncMock(return_value=0)
        gi.rewire_affected_relationships = AsyncMock(return_value=1)
        gi.cleanup_empty_directories = AsyncMock()
        gi.cleanup_orphaned_external_entities = AsyncMock()
        gi.index_repository_node = AsyncMock()

        job, _state, report = await indexer.run_incremental(
            repo_id="owner/repo",
            full_name="owner/repo",
            base_commit_sha="base_111",
            target_commit_sha="head_222",
            branch="main",
            project_id="proj_1",
            access_token="tok",
        )

    assert not any("Failed to parse affected file" in w for w in report.warnings)
    assert gi.rewire_affected_relationships.await_count == 1
    assert job.stats.relationships_reconciled == 1
