"""Unit tests for centralized FastAPI error hygiene."""

import logging
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from src.context import AuthorizationError
from src.web.app import app

client = TestClient(app, raise_server_exceptions=False)


def _assert_internal_error_hidden(resp, secret: str) -> None:
    assert resp.status_code == 500
    assert resp.json() == {"detail": "Internal server error"}
    assert secret not in resp.text


@pytest.mark.parametrize("endpoint", ["/api/graph/owner/repo", "/api/graph-report/owner/repo"])
def test_graph_routes_hide_internal_exception_details(endpoint: str, caplog):
    secret = "neo4j://user:supersecret@db:7687 connection failed"
    with (
        patch("src.web.routes.graph.get_shared_graph_client", AsyncMock(return_value=MagicMock())),
        patch("src.web.routes.graph.get_entire_graph", AsyncMock(side_effect=RuntimeError(secret))),
        caplog.at_level(logging.ERROR),
    ):
        resp = client.get(endpoint)

    _assert_internal_error_hidden(resp, secret)
    assert any(
        secret in rec.getMessage() or (rec.exc_info and secret in str(rec.exc_info[1])) for rec in caplog.records
    )


def test_context_route_preserves_403_and_hides_500_details():
    with (
        patch("src.web.routes.context.get_shared_graph_client", AsyncMock(return_value=MagicMock())),
        patch("src.web.routes.context.get_shared_vector_client", return_value=MagicMock()),
        patch("src.web.routes.context.ContextEngine") as mock_engine_cls,
    ):
        mock_engine_cls.return_value.retrieve = AsyncMock(side_effect=AuthorizationError("Access denied"))
        resp_403 = client.post("/api/projects/proj-1/context", json={"query": "auth"})
        assert resp_403.status_code == 403
        assert "Access denied" in resp_403.json()["detail"]

        secret = "chroma-internal-secret-path"
        mock_engine_cls.return_value.retrieve = AsyncMock(side_effect=RuntimeError(secret))
        resp_500 = client.post("/api/projects/proj-1/context", json={"query": "auth"})
        _assert_internal_error_hidden(resp_500, secret)


def test_ingest_url_route_hides_internal_exception_details():
    secret = "internal-pipeline-secret-failure"
    with (
        patch("git.Repo.clone_from", return_value=MagicMock()),
        patch("src.web.routes.ingest.get_shared_graph_client", AsyncMock(return_value=MagicMock())),
        patch("src.web.routes.ingest.get_shared_vector_client", return_value=MagicMock()),
        patch("src.web.routes.ingest.RepositoryIndexer") as mock_indexer_cls,
    ):
        mock_indexer_cls.return_value.run = AsyncMock(side_effect=RuntimeError(secret))
        resp = client.post(
            "/api/ingest-url",
            json={"repo_url": "https://github.com/owner/repo.git", "repo_id": "owner/repo"},
        )

    _assert_internal_error_hidden(resp, secret)


def test_chat_route_hides_internal_exception_details():
    secret = "groq-api-key-leak-12345"
    with (
        patch("src.web.routes.chat.get_shared_graph_client", AsyncMock(return_value=MagicMock())),
        patch("src.web.routes.chat.get_shared_vector_client", return_value=MagicMock()),
        patch("src.web.routes.chat.get_shared_llm_client"),
        patch("src.web.routes.chat.AutonomousAgentLoop") as mock_loop_cls,
    ):
        mock_loop_cls.return_value.run = AsyncMock(side_effect=RuntimeError(secret))
        resp = client.post("/api/chat", json={"message": "hello", "repo_id": "owner/repo"})

    _assert_internal_error_hidden(resp, secret)


def test_pr_review_route_hides_internal_exception_details():
    secret = "pr-review-secret-key"
    with (
        patch("src.web.deps.get_shared_graph_client", AsyncMock(return_value=MagicMock())),
        patch("src.web.deps.get_shared_vector_client", return_value=MagicMock()),
        patch("src.web.routes.pr.get_shared_llm_client"),
        patch("src.web.routes.pr.ReviewAgent") as mock_agent_cls,
    ):
        mock_agent_cls.return_value.run = AsyncMock(side_effect=RuntimeError(secret))
        resp = client.post(
            "/api/pr/review",
            json={
                "repo_id": "owner/repo",
                "pr_number": 1,
                "base_branch": "main",
                "head_branch": "feat/x",
                "title": "Test PR",
            },
        )

    _assert_internal_error_hidden(resp, secret)


def test_investigate_route_hides_internal_exception_details():
    secret = "investigate-secret-key"
    with (
        patch("src.web.routes.agents.get_shared_graph_client", AsyncMock(return_value=MagicMock())),
        patch("src.web.routes.agents.get_shared_vector_client", return_value=MagicMock()),
        patch("src.web.routes.agents.get_shared_llm_client"),
        patch("src.web.routes.agents.InvestigationAgent") as mock_agent_cls,
    ):
        mock_agent_cls.return_value.run = AsyncMock(side_effect=RuntimeError(secret))
        resp = client.post(
            "/api/investigate",
            json={"query": "why did it fail?", "repo_id": "owner/repo"},
        )

    _assert_internal_error_hidden(resp, secret)
