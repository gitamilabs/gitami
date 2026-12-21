from unittest.mock import AsyncMock

import pytest
from src.analysis.blast_radius import compute_blast_radius


@pytest.mark.asyncio
async def test_compute_blast_radius_mocked():
    mock_client = AsyncMock()

    # Mock Neo4j query records for get_dependents
    mock_client.execute_query.return_value = [
        {"qualified_name": "app.py::main", "file_path": "app.py", "depth": 1},
        {"qualified_name": "server.py::start", "file_path": "server.py", "depth": 2},
    ]

    res = await compute_blast_radius(
        client=mock_client,
        repo_id="test_repo",
        branch="main",
        changed_symbols=["util.py::helper"],
        max_depth=3,
    )

    assert res.total_affected == 2
    assert res.risk_score > 0.0
    assert res.affected_symbols[0].qualified_name == "app.py::main"


@pytest.mark.asyncio
async def test_compute_blast_radius_expands_files_and_subsequent_symbols():
    """Verify multi-item changed_symbols with a file followed by a symbol expands both."""
    mock_client = AsyncMock()
    queried_callees = []

    async def fake_execute_query(query, params=None):
        params = params or {}
        if "MATCH (f:File" in query:
            fp = params.get("fp")
            if fp == "src/auth.py":
                return [{"name": "login", "qualified_name": "src/auth.py::login"}]
            return []
        if "callee_name" in params:
            callee = params["callee_name"]
            queried_callees.append(callee)
            if callee == "src/auth.py::login":
                return [{"qualified_name": "routes.py::post_login", "file_path": "routes.py", "depth": 1}]
            if callee == "util.py::helper":
                return [{"qualified_name": "worker.py::run_job", "file_path": "worker.py", "depth": 1}]
        return []

    mock_client.execute_query.side_effect = fake_execute_query

    res = await compute_blast_radius(
        client=mock_client,
        repo_id="test_repo",
        branch="main",
        changed_symbols=["src/auth.py", "util.py::helper"],
        max_depth=3,
    )

    assert set(queried_callees) == {"src/auth.py::login", "util.py::helper"}
    affected_qnames = {s.qualified_name for s in res.affected_symbols}
    assert affected_qnames == {"routes.py::post_login", "worker.py::run_job"}
