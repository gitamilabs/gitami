"""Tests for parallel MCP tool execution and vector client batch resilience."""

import asyncio
import json
from unittest.mock import MagicMock

import pytest
from src.mcp.tools import execute_tool_by_name
from src.vector.client import VectorKBClient


@pytest.mark.asyncio
async def test_parallel_tool_execution():
    graph_client = MagicMock()
    vector_client = MagicMock()
    vector_client.query.return_value = {
        "documents": [["def foo(): return 1"]],
        "metadatas": [[{"file_path": "foo.py", "symbol_name": "foo", "repo": "test/repo"}]],
        "distances": [[0.05]],
    }

    tasks = [
        execute_tool_by_name(
            tool_name="vector_search",
            tool_args={"query": "foo"},
            graph_client=graph_client,
            vector_client=vector_client,
            repo_id="test/repo",
        ),
        execute_tool_by_name(
            tool_name="vector_search",
            tool_args={"query": "foo"},
            graph_client=graph_client,
            vector_client=vector_client,
            repo_id="test/repo",
        ),
    ]

    results = await asyncio.gather(*tasks)
    assert len(results) == 2
    res1 = json.loads(results[0])
    res2 = json.loads(results[1])

    assert len(res1["results"]) == 1
    assert len(res2["results"]) == 1
    assert res1["results"][0]["metadata"]["file_path"] == "foo.py"


def test_vector_client_batch_resilience():
    client = VectorKBClient()
    client._store = MagicMock()
    client._batch_size = 2

    call_counts = 0

    def mock_upsert(*args, **kwargs):
        nonlocal call_counts
        call_counts += 1
        if call_counts == 1:
            raise ConnectionError("Transient network failure")
        return None

    client._store.upsert.side_effect = mock_upsert

    entries = [
        {
            "repo": "r",
            "branch": "b",
            "file_path": f"f_{i}.py",
            "symbol": f"s_{i}",
            "signature": "sig",
            "description": "desc",
            "commit_hash": "c",
        }
        for i in range(2)
    ]
    res = client.add_code_entries_batch(entries)
    assert res["total"] == 2
    assert res["successful"] == 2
    assert res["failed"] == 0
