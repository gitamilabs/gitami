"""Regression tests for Phase 0 P0 bug & security fixes."""

import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from pydantic import ValidationError
from src.agents.investigation_agent import InvestigationAgent
from src.agents.review_agent import ReviewAgent
from src.analysis.blast_radius import AffectedSymbol, BlastRadiusResult
from src.config import DEFAULT_DEV_INTERNAL_API_SECRET, Settings
from src.mcp.tools import tool_get_blast_radius, tool_get_file_content
from src.vector.client import ContentType, VectorKBClient
from src.vector.stores.chroma_store import ChromaStore
from src.web.schemas import (
    CodeExecuteRequest,
    CodePlanRequest,
    DocGenerateRequest,
    InvestigationRequest,
    IssueAnalyzeRequest,
    PRFixRequest,
)


def test_blast_radius_result_risk_level():
    low = BlastRadiusResult(changed_symbols=["a"], affected_symbols=[], risk_score=0.0)
    assert low.risk_level == "LOW"

    med = BlastRadiusResult(
        changed_symbols=["a"],
        affected_symbols=[AffectedSymbol("b", "b.py", 1), AffectedSymbol("c", "c.py", 1)],
        risk_score=4.5,
    )
    assert med.risk_level == "MEDIUM"

    high = BlastRadiusResult(
        changed_symbols=["a"],
        affected_symbols=[AffectedSymbol(f"s{i}", "f.py", 1) for i in range(11)],
        risk_score=11.0,
    )
    assert high.risk_level == "HIGH"


@pytest.mark.asyncio
async def test_tool_get_blast_radius_emits_risk_level():
    mock_res = BlastRadiusResult(
        changed_symbols=["foo"],
        affected_symbols=[AffectedSymbol("bar", "bar.py", 1)],
        risk_score=1.0,
    )
    with patch("src.mcp.tools.compute_blast_radius", new=AsyncMock(return_value=mock_res)):
        raw = await tool_get_blast_radius(MagicMock(), repo_id="org/repo", changed_symbols=["foo"])
    parsed = json.loads(raw)
    assert parsed["risk_level"] == "LOW"
    assert len(parsed["affected_symbols"]) == 1


@pytest.mark.asyncio
async def test_review_agent_uses_typed_blast_radius():
    blast_res = BlastRadiusResult(
        changed_symbols=["a"],
        affected_symbols=[AffectedSymbol(f"caller_{i}", "f.py", 1) for i in range(12)],
        risk_score=12.0,
    )
    llm = MagicMock()
    llm.run_worker = AsyncMock(return_value="[]")
    agent = ReviewAgent(llm_client=llm, graph_client=MagicMock(), vector_client=MagicMock())
    agent.fetch_governed_context = AsyncMock(return_value=[])

    with patch("src.agents.review_agent.compute_blast_radius", new=AsyncMock(return_value=blast_res)):
        result = await agent.run(
            repo_id="org/repo",
            pr_number=1,
            base_branch="main",
            head_branch="feat",
            title="Test",
            body="",
            diff_text="diff --git a/a.py b/a.py\n@@ -1,1 +1,2 @@\n+def a(): pass\n",
        )

    assert result.blast_radius["risk_level"] == "HIGH"
    assert result.blast_radius["total_affected"] == 12
    assert any(item.category == "blast_radius" for item in result.checklist)


@pytest.mark.asyncio
async def test_investigation_agent_reads_typed_blast_and_vector_dict():
    blast_res = BlastRadiusResult(
        changed_symbols=["auth_fn"],
        affected_symbols=[AffectedSymbol("api.py::handler", "api.py", 1)],
        risk_score=1.0,
    )
    llm = MagicMock()
    llm.run_worker = AsyncMock(
        return_value='{"hypothesis":"auth bug","confidence":0.4,"investigation_target":"auth_fn"}'
    )
    llm.run_orchestrator = AsyncMock(
        return_value='{"verdict":"found","root_cause":"bad token","confidence":0.9,"recommended_steps":[],"summary_markdown":"ok"}'
    )
    agent = InvestigationAgent(llm_client=llm, graph_client=MagicMock(), vector_client=MagicMock())
    agent.fetch_governed_context = AsyncMock(
        return_value=[
            {"title": "auth_fn", "symbol": "auth_fn", "file_path": "auth.py", "content": "def auth_fn(): ..."}
        ]
    )

    vec_payload = json.dumps(
        {"query": "q", "results": [{"metadata": {"file_path": "edge.py", "name": "check"}, "text": "edge case code"}]}
    )
    with (
        patch("src.agents.investigation_agent.compute_blast_radius", new=AsyncMock(return_value=blast_res)),
        patch("src.agents.investigation_agent.tool_vector_search", new=AsyncMock(return_value=vec_payload)),
    ):
        res = await agent.run(query="why does auth fail", repo_id="org/repo", is_incident=True, max_steps=3)

    step2 = next(t for t in res.reasoning_trace if t["step"] == 2)
    step3 = next(t for t in res.reasoning_trace if t["step"] == 3)
    assert "api.py::handler" in step2["evidence"]
    assert "edge.py" in step3["evidence"]


def test_vector_client_fails_closed_and_skips_distinct_scan():
    store = MagicMock()
    store.batch_size = 10
    store.query.side_effect = RuntimeError("filter error")

    client = VectorKBClient.__new__(VectorKBClient)
    client._store = store
    client._embedder = MagicMock()
    client._batch_size = 10
    client.get_distinct_repos = MagicMock(side_effect=AssertionError("must not scan distinct repos"))

    res = client.query(query_texts=["hello"], where={"repo_id": "org/repo"}, project_id="proj-1")
    assert res == {"documents": [[]], "metadatas": [[]], "distances": [[]]}
    assert store.query.call_count == 1
    assert ContentType.DOC.value == "doc"


def test_chroma_store_dimension_mismatch_raises():
    fake_store = ChromaStore.__new__(ChromaStore)
    fake_store._embedder = MagicMock(dimension=768)
    fake_store._client = MagicMock()
    col = MagicMock()
    col.get.return_value = {"embeddings": [[0.1] * 384]}

    with pytest.raises(RuntimeError, match="dimension mismatch"):
        fake_store._validate_dimension(col)
    fake_store._client.delete_collection.assert_not_called()


def test_chroma_store_validate_dimension_handles_numpy_arrays():
    import numpy as np

    fake_store = ChromaStore.__new__(ChromaStore)
    fake_store._embedder = MagicMock(dimension=768)
    fake_store._client = MagicMock()
    col = MagicMock()

    col.get.return_value = {"embeddings": np.empty((0, 768))}
    assert fake_store._validate_dimension(col) is col

    col.get.return_value = {"embeddings": np.zeros((1, 768))}
    assert fake_store._validate_dimension(col) is col

    col.get.return_value = {"embeddings": np.zeros((1, 384))}
    with pytest.raises(RuntimeError, match="dimension mismatch"):
        fake_store._validate_dimension(col)
    fake_store._client.delete_collection.assert_not_called()


def test_chroma_store_get_or_create_does_not_wipe_collection_on_errors():
    fake_store = ChromaStore.__new__(ChromaStore)
    fake_store._embedder = MagicMock(dimension=768)
    fake_store._client = MagicMock()
    col = MagicMock()
    col.get.return_value = {"embeddings": [[0.1] * 384]}
    fake_store._client.get_or_create_collection.return_value = col

    with pytest.raises(RuntimeError, match="dimension mismatch"):
        fake_store._get_or_create_collection()
    fake_store._client.delete_collection.assert_not_called()

    fake_store._client.get_or_create_collection.side_effect = ValueError("transient chroma error")
    with pytest.raises(ValueError, match="transient chroma error"):
        fake_store._get_or_create_collection()
    fake_store._client.delete_collection.assert_not_called()


def test_roll_forward_commit_noop_when_same_hash():
    client = VectorKBClient.__new__(VectorKBClient)
    client._store = MagicMock()
    client.roll_forward_commit("org/repo", "main", "abc123", "abc123")
    client._store.get.assert_not_called()


def test_config_rejects_default_secret_in_production(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    with pytest.raises(ValidationError, match="INTERNAL_API_SECRET"):
        Settings(internal_api_secret=DEFAULT_DEV_INTERNAL_API_SECRET)


@pytest.mark.asyncio
async def test_tool_get_file_content_blocks_path_traversal():
    raw = await tool_get_file_content("org/repo", "../../etc/passwd")
    parsed = json.loads(raw)
    assert "error" in parsed
    assert parsed["content"] == ""


def test_agent_schemas_preserve_tenancy_fields():
    for cls, kwargs in [
        (PRFixRequest, {"repo_id": "r", "pr_number": 1, "issues": []}),
        (InvestigationRequest, {"query": "q", "repo_id": "r"}),
        (IssueAnalyzeRequest, {"repo_id": "r", "issue_number": 1, "title": "t"}),
        (DocGenerateRequest, {"repo_id": "r", "topic": "t"}),
        (CodePlanRequest, {"repo_id": "r", "issue_title": "t", "issue_description": "d"}),
        (CodeExecuteRequest, {"plan": {}, "existing_file_contents": {}}),
    ]:
        obj = cls(**kwargs, project_id="proj-1", team_id="team-1", user_id="user-1")
        assert obj.project_id == "proj-1"
        assert obj.team_id == "team-1"
        assert obj.user_id == "user-1"
