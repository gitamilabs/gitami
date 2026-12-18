import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from src.agents.agent_loop import AutonomousAgentLoop
from src.agents.base import BaseAgent
from src.context.contracts import (
    ContextItem,
    ContextItemType,
    ContextResult,
    ContextSource,
    RetrievalMetadata,
)
from src.mcp.tools import tool_vector_search
from src.web.app import app


@pytest.mark.asyncio
async def test_base_agent_fetch_governed_context_uses_explicit_project_id():
    mock_gc = AsyncMock()
    mock_vc = MagicMock()
    mock_llm = MagicMock()
    agent = BaseAgent(llm_client=mock_llm, graph_client=mock_gc, vector_client=mock_vc)

    mock_result = ContextResult(
        query="auth flow",
        project_id="proj-42",
        items=[],
        sources=[],
        total_candidates=0,
        returned_items=0,
        truncated=False,
        retrieval_metadata=RetrievalMetadata(),
    )

    with patch("src.agents.base.get_governed_engine") as mock_get_engine:
        mock_engine = MagicMock()
        mock_engine.retrieve = AsyncMock(return_value=mock_result)
        mock_get_engine.return_value = mock_engine

        await agent.fetch_governed_context(
            repo_id="org/repo",
            query="auth flow",
            branch="main",
            project_id="proj-42",
        )

        mock_get_engine.assert_called_once_with("org/repo", mock_gc, mock_vc, project_id="proj-42")
        req = mock_engine.retrieve.call_args[0][0]
        assert req.project_id == "proj-42"
        assert req.repository_ids == ["org/repo"]


@pytest.mark.asyncio
async def test_tool_vector_search_delegates_to_context_engine():
    mock_vc = MagicMock()
    mock_result = ContextResult(
        query="auth",
        project_id="proj-1",
        items=[
            ContextItem(
                id="sem:1",
                type=ContextItemType.SEMANTIC_CODE,
                title="Code: login in auth.py",
                content="def login(): pass",
                source=ContextSource(
                    kind="semantic",
                    repository_id="org/repo",
                    file_path="auth.py",
                ),
                metadata={"file_path": "auth.py", "symbol": "login"},
            )
        ],
        sources=[],
        total_candidates=1,
        returned_items=1,
        truncated=False,
        retrieval_metadata=RetrievalMetadata(),
    )

    with patch("src.context.ContextEngine.retrieve", new_callable=AsyncMock) as mock_retrieve:
        mock_retrieve.return_value = mock_result

        res_str = await tool_vector_search(
            vector_client=mock_vc,
            query_text="auth",
            repo_id="org/repo",
            n_results=3,
            project_id="proj-1",
        )

        assert mock_retrieve.called
        req = mock_retrieve.call_args[0][0]
        assert req.project_id == "proj-1"
        assert req.repository_ids == ["org/repo"]
        assert req.include_semantic is True
        assert req.include_graph is False
        assert req.max_items == 3

        res = json.loads(res_str)
        assert res["query"] == "auth"
        assert len(res["results"]) == 1
        assert res["results"][0]["text"] == "def login(): pass"
        assert res["results"][0]["metadata"]["file_path"] == "auth.py"


@pytest.mark.asyncio
async def test_mcp_graph_tools_delegate_to_graph_reader():
    from src.mcp import tools as mcp_tools

    mock_gc = AsyncMock()
    with (
        patch("src.mcp.tools.get_repo_structure", new_callable=AsyncMock) as mock_struct,
        patch("src.mcp.tools.get_file_dependencies", new_callable=AsyncMock) as mock_deps,
        patch("src.mcp.tools.search_symbols", new_callable=AsyncMock) as mock_search,
    ):
        mock_struct.return_value = [{"file_path": "a.py", "language": "python", "symbols": []}]
        mock_deps.return_value = [
            {
                "file_path": "a.py",
                "imported_by_files": [],
                "imports_files": ["b.py"],
                "external_packages": [],
            }
        ]
        mock_search.return_value = [{"name": "foo", "qualified_name": "a.py::foo"}]

        struct_res = json.loads(await mcp_tools.tool_get_repo_structure(mock_gc, "org/repo", "main"))
        deps_res = json.loads(await mcp_tools.tool_get_file_dependencies(mock_gc, "org/repo", "a.py", "main"))
        search_res = json.loads(await mcp_tools.tool_search_symbols(mock_gc, "org/repo", "foo", "main"))

        assert struct_res["files"][0]["file_path"] == "a.py"
        assert deps_res["imports_files"] == ["b.py"]
        assert search_res[0]["name"] == "foo"
        mock_struct.assert_awaited_once()
        mock_deps.assert_awaited_once()
        mock_search.assert_awaited_once()


@pytest.mark.asyncio
async def test_autonomous_agent_loop_run_collects_stream_events():
    mock_llm = MagicMock()
    mock_llm.call_orchestrator_json = AsyncMock(
        side_effect=[
            json.dumps(
                {
                    "thought": "Need to search auth",
                    "action": "call_tool",
                    "tool_name": "retrieve_context",
                    "tool_args": {"query": "login"},
                }
            ),
            json.dumps(
                {
                    "thought": "Ready to answer",
                    "action": "final_answer",
                    "answer": "Login is handled in auth.py [1].",
                }
            ),
        ]
    )

    loop = AutonomousAgentLoop(llm_client=mock_llm)
    mock_gc = AsyncMock()
    mock_vc = MagicMock()

    mock_result = ContextResult(
        query="login",
        project_id="proj-1",
        items=[
            ContextItem(
                id="c1",
                type=ContextItemType.SYMBOL,
                title="login",
                content="def login(): pass",
                source=ContextSource(
                    kind="graph",
                    repository_id="org/repo",
                    file_path="auth.py",
                    start_line=1,
                    end_line=2,
                ),
                metadata={"symbol": "login"},
            )
        ],
        sources=[],
        total_candidates=1,
        returned_items=1,
        truncated=False,
        retrieval_metadata=RetrievalMetadata(),
    )

    with patch("src.context.get_governed_engine") as mock_get_engine:
        mock_engine = MagicMock()
        mock_engine.retrieve = AsyncMock(return_value=mock_result)
        mock_get_engine.return_value = mock_engine

        result = await loop.run(
            user_query="how does login work?",
            repo_id="org/repo",
            branch="main",
            graph_client=mock_gc,
            vector_client=mock_vc,
            project_id="proj-1",
        )

    assert result["answer"] == "Login is handled in auth.py [1]."
    assert len(result["citations"]) >= 1
    assert result["citations"][0]["file_path"] == "auth.py"
    assert result["citations"][0]["source_type"]
    assert len(result["tool_steps"]) == 1
    assert result["tool_steps"][0]["tool_name"] == "retrieve_context"
    assert result["tool_steps"][0]["status"] == "completed"


def test_post_api_chat_delegates_to_autonomous_agent_loop():
    test_client = TestClient(app)

    with (
        patch("src.web.routes.chat.get_shared_graph_client", new_callable=AsyncMock) as mock_gc,
        patch("src.web.routes.chat.get_shared_vector_client") as mock_vc,
        patch("src.web.routes.chat.get_shared_llm_client") as mock_llm_cls,
        patch("src.web.routes.chat.AutonomousAgentLoop.run", new_callable=AsyncMock) as mock_run,
    ):
        mock_gc.return_value = MagicMock()
        mock_vc.return_value = MagicMock()
        mock_llm_cls.return_value = MagicMock()
        mock_run.return_value = {
            "answer": "Unified answer [1]",
            "citations": [
                {
                    "id": 1,
                    "file_path": "auth.py",
                    "symbol": "login",
                    "lines": "1-2",
                    "snippet": "def login(): pass",
                    "source_type": "graph",
                    "distance": None,
                }
            ],
            "tool_steps": [
                {
                    "id": "step_1_retrieve_context",
                    "tool_name": "retrieve_context",
                    "title": "Governed Context Engine",
                    "status": "completed",
                    "latency_ms": 12.5,
                    "args": {"query": "login"},
                    "summary": "Retrieved 1 governed item(s).",
                    "raw_output": {},
                }
            ],
            "total_latency_ms": 42.0,
        }

        resp = test_client.post(
            "/api/chat",
            json={
                "repo_id": "org/repo",
                "message": "how does login work?",
                "project_id": "proj-1",
            },
        )

        assert resp.status_code == 200
        data = resp.json()
        assert data["answer"] == "Unified answer [1]"
        assert data["repo_id"] == "org/repo"
        assert data["branch"] == "main"
        assert data["total_latency_ms"] == 42.0
        assert len(data["citations"]) == 1
        assert len(data["tool_steps"]) == 1
        assert mock_run.call_args.kwargs["project_id"] == "proj-1"
