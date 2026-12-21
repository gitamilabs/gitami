import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from src.web.routes.ingest import ingest_repository
from src.web.schemas import IngestRequest


@pytest.mark.asyncio
async def test_ingest_endpoint_cancels_worker_on_client_disconnect():
    """Verify POST /api/ingest cancels the background worker task when the client disconnects."""
    worker_started = asyncio.Event()
    worker_cancelled = asyncio.Event()

    async def slow_indexer_run(*args, **kwargs):
        worker_started.set()
        try:
            await asyncio.sleep(5)
        except asyncio.CancelledError:
            worker_cancelled.set()
            raise

    mock_indexer = MagicMock()
    mock_indexer.run = AsyncMock(side_effect=slow_indexer_run)

    req = IngestRequest(repo_id="local-repo", repo_dir=".")

    with (
        patch("src.web.routes.ingest.get_shared_graph_client", AsyncMock(return_value=MagicMock())),
        patch("src.web.routes.ingest.get_shared_vector_client", MagicMock()),
        patch("src.web.routes.ingest.RepositoryIndexer", return_value=mock_indexer),
    ):
        response = await ingest_repository(req)
        gen = response.body_iterator

        # Read the initial SNAPSHOT event so worker() has started.
        first_chunk = await gen.__anext__()
        assert b"SNAPSHOT" in first_chunk
        await asyncio.wait_for(worker_started.wait(), timeout=1.0)

        # Simulate client disconnect by closing the streaming generator early.
        await gen.aclose()
        await asyncio.wait_for(worker_cancelled.wait(), timeout=1.0)
        assert worker_cancelled.is_set()
