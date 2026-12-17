from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from src.indexer.contracts import (
    IndexJob,
    IndexJobStatus,
    IndexJobType,
    IndexStateStatus,
    RepositoryIndexState,
    ValidationReport,
)
from src.indexer.pipeline import RepositoryIndexer


@pytest.mark.asyncio
async def test_fallback_to_full_keeps_owned_graph_client_open_for_run_then_closes():
    mock_client = MagicMock()
    mock_client.connect = AsyncMock()
    mock_client.close = AsyncMock()
    mock_client.execute_query = AsyncMock(return_value=[])

    observed_graph_client_in_run = []
    closed_before_run = []

    indexer = RepositoryIndexer(graph_client=None)

    async def fake_run(*args, **kwargs):
        observed_graph_client_in_run.append(indexer.graph_client)
        closed_before_run.append(mock_client.close.await_count)
        job = IndexJob(repository_id="owner/repo", type=IndexJobType.FULL_REINDEX, target_commit_sha="main")
        job.transition_to(IndexJobStatus.RUNNING, stage="INITIALIZING")
        job.transition_to(IndexJobStatus.COMPLETED, stage="COMPLETED")
        state = RepositoryIndexState(
            repository_id="owner/repo",
            branch="main",
            indexed_commit_sha="main",
            status=IndexStateStatus.READY,
        )
        report = ValidationReport(
            is_valid=True,
            repository_exists=True,
            commit_exists=True,
            files_discovered=1,
            files_parsed=1,
            entities_created=1,
            relationships_created=0,
        )
        return job, state, report

    with (
        patch("src.indexer.pipeline.Neo4jClient", return_value=mock_client),
        patch("src.indexer.pipeline.stream_and_parse_github_repo", new=AsyncMock(return_value=[])),
        patch.object(indexer, "_run", side_effect=fake_run),
    ):
        await indexer.run_incremental(
            repo_id="owner/repo",
            target_commit_sha="main",
            base_commit_sha=None,
            full_name="owner/repo",
        )

    assert observed_graph_client_in_run == [mock_client]
    assert closed_before_run == [0]
    assert mock_client.close.await_count == 1


@pytest.mark.asyncio
async def test_fallback_to_full_preserves_injected_graph_client():
    injected_client = MagicMock()
    injected_client.close = AsyncMock()
    injected_client.execute_query = AsyncMock(return_value=[])

    observed_graph_client_in_run = []
    indexer = RepositoryIndexer(graph_client=injected_client)

    async def fake_run(*args, **kwargs):
        observed_graph_client_in_run.append(indexer.graph_client)
        job = IndexJob(repository_id="owner/repo", type=IndexJobType.FULL_REINDEX, target_commit_sha="main")
        job.transition_to(IndexJobStatus.RUNNING, stage="INITIALIZING")
        job.transition_to(IndexJobStatus.COMPLETED, stage="COMPLETED")
        state = RepositoryIndexState(
            repository_id="owner/repo",
            branch="main",
            indexed_commit_sha="main",
            status=IndexStateStatus.READY,
        )
        report = ValidationReport(
            is_valid=True,
            repository_exists=True,
            commit_exists=True,
            files_discovered=0,
            files_parsed=0,
            entities_created=0,
            relationships_created=0,
        )
        return job, state, report

    with (
        patch("src.indexer.pipeline.stream_and_parse_github_repo", new=AsyncMock(return_value=[])),
        patch.object(indexer, "_run", side_effect=fake_run),
    ):
        await indexer.run_incremental(
            repo_id="owner/repo",
            target_commit_sha="main",
            base_commit_sha=None,
            full_name="owner/repo",
        )

    assert observed_graph_client_in_run == [injected_client]
    injected_client.close.assert_not_awaited()
