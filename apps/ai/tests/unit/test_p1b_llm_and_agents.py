"""Regression tests for P1-B: LLM outages, model config, json_mode, diff_parser, ReviewAgent, and CodeAgent guards."""

import importlib
import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from src.agents.agent_loop import AutonomousAgentLoop
from src.agents.code_agent import CodeAgent
from src.agents.diff_parser import parse_git_diff
from src.agents.llm_client import (
    DEFAULT_GEMINI_MODELS,
    DEFAULT_GROQ_MODELS,
    GEMINI_MODELS,
    DualLLMClient,
    LLMUnavailableError,
    _parse_model_list,
)
from src.agents.review_agent import ReviewAgent
from src.config import Settings
from src.web.app import app

# ── 1. config.py: load_dotenv must not use override=True ────────────────────


def test_config_load_dotenv_does_not_override_env(monkeypatch):
    """Real process/container env vars must take precedence over .env files."""
    import src.config as config_mod

    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    with (
        patch("dotenv.load_dotenv") as mock_load_dotenv,
        patch("pathlib.Path.exists", return_value=True),
    ):
        importlib.reload(config_mod)
        try:
            mock_load_dotenv.assert_called_once()
            _, kwargs = mock_load_dotenv.call_args
            assert kwargs.get("override") is not True
        finally:
            monkeypatch.setenv("PYTEST_CURRENT_TEST", "1")
            importlib.reload(config_mod)


def test_config_local_llm_url_defaults_empty(monkeypatch):
    """local_llm_url defaults to empty string so unconfigured instances do not probe localhost."""
    monkeypatch.delenv("LOCAL_LLM_URL", raising=False)
    s = Settings(_env_file=None)
    assert s.local_llm_url == ""


# ── 2. llm_client.py: LLMUnavailableError, models, timeout, has_local, json_mode ──


def test_retired_gemini_models_removed():
    assert "gemini-1.5-flash" not in GEMINI_MODELS
    assert "gemini-1.5-flash-8b" not in GEMINI_MODELS
    assert "gemini-2.5-flash" in GEMINI_MODELS
    assert "gemini-2.0-flash" in GEMINI_MODELS


def test_model_lists_support_env_override(monkeypatch):
    monkeypatch.setenv("GEMINI_MODELS", "gemini-2.5-pro, gemini-2.5-flash")
    monkeypatch.setenv("GROQ_MODELS", "llama-3.3-70b-versatile")

    assert _parse_model_list("GEMINI_MODELS", DEFAULT_GEMINI_MODELS) == ["gemini-2.5-pro", "gemini-2.5-flash"]
    assert _parse_model_list("GROQ_MODELS", DEFAULT_GROQ_MODELS) == ["llama-3.3-70b-versatile"]
    assert DualLLMClient.get_default_model("gemini") == "gemini-2.5-pro"
    assert DualLLMClient.get_default_model("groq") == "llama-3.3-70b-versatile"

    monkeypatch.delenv("GEMINI_MODELS", raising=False)
    monkeypatch.delenv("GROQ_MODELS", raising=False)
    assert _parse_model_list("GEMINI_MODELS", DEFAULT_GEMINI_MODELS) == DEFAULT_GEMINI_MODELS
    assert _parse_model_list("GROQ_MODELS", DEFAULT_GROQ_MODELS) == DEFAULT_GROQ_MODELS


def test_local_llm_timeout_respects_settings_and_env(monkeypatch):
    monkeypatch.delenv("LOCAL_LLM_TIMEOUT", raising=False)
    monkeypatch.delenv("LOCAL_LLM_URL", raising=False)

    with patch("src.agents.llm_client.settings") as mock_settings:
        mock_settings.gemini_api_key = ""
        mock_settings.groq_api_key = ""
        mock_settings.local_llm_url = ""
        mock_settings.local_llm_api_key = "ollama"
        mock_settings.local_llm_timeout = 120.0
        mock_settings.local_orchestrator_model = "qwen2.5-coder:32b"
        mock_settings.local_worker_model = "qwen2.5-coder:32b"
        mock_settings.orchestrator_provider = "gemini"
        mock_settings.worker_provider = "local"

        # Default falls through to settings.local_llm_timeout (120.0), not hardcoded 60.0
        client = DualLLMClient()
        assert client.local_timeout == 120.0
        assert client.has_local is False

        # Explicit arg takes precedence
        client_arg = DualLLMClient(local_timeout=15.0)
        assert client_arg.local_timeout == 15.0

        # Env var overrides settings
        monkeypatch.setenv("LOCAL_LLM_TIMEOUT", "45.5")
        client_env = DualLLMClient()
        assert client_env.local_timeout == 45.5


def test_has_local_gated_on_explicit_url(monkeypatch):
    monkeypatch.delenv("LOCAL_LLM_URL", raising=False)
    with patch("src.agents.llm_client.settings") as mock_settings:
        mock_settings.gemini_api_key = ""
        mock_settings.groq_api_key = ""
        mock_settings.local_llm_url = ""
        mock_settings.local_llm_api_key = "ollama"
        mock_settings.local_llm_timeout = 120.0
        mock_settings.local_orchestrator_model = "qwen2.5-coder:32b"
        mock_settings.local_worker_model = "qwen2.5-coder:32b"
        mock_settings.orchestrator_provider = "auto"
        mock_settings.worker_provider = "auto"

        client = DualLLMClient()
        assert client.local_url == ""
        assert client.has_local is False
        assert client._get_local_client() is None

        client_explicit = DualLLMClient(local_llm_url="http://my-ollama:11434/v1")
        assert client_explicit.has_local is True
        assert client_explicit.local_url == "http://my-ollama:11434/v1"


@pytest.mark.asyncio
async def test_run_orchestrator_raises_when_all_providers_fail():
    client = DualLLMClient(
        gemini_api_key="bad-key",
        groq_api_key="bad-key",
        local_llm_url="",
        orchestrator_provider="auto",
    )
    with (
        patch.object(client, "_call_gemini", new_callable=AsyncMock, return_value=None),
        patch.object(client, "_call_groq", new_callable=AsyncMock, return_value=None),
        patch.object(client, "_call_local", new_callable=AsyncMock, return_value=None),
    ):
        with pytest.raises(LLMUnavailableError):
            await client.run_orchestrator("hello", "system")


@pytest.mark.asyncio
async def test_run_worker_raises_when_all_providers_fail():
    client = DualLLMClient(
        gemini_api_key="bad-key",
        groq_api_key="bad-key",
        local_llm_url="",
        worker_provider="auto",
    )
    with (
        patch.object(client, "_call_gemini", new_callable=AsyncMock, return_value=None),
        patch.object(client, "_call_groq", new_callable=AsyncMock, return_value=None),
        patch.object(client, "_call_local", new_callable=AsyncMock, return_value=None),
    ):
        with pytest.raises(LLMUnavailableError):
            await client.run_worker("diff", "system")


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["local", "gemini", "groq", "auto"])
async def test_run_orchestrator_forwards_json_mode_to_gemini(provider):
    client = DualLLMClient(
        gemini_api_key="gem-key",
        groq_api_key="groq-key",
        local_llm_url="http://localhost:11434/v1",
        orchestrator_provider=provider,
    )
    with (
        patch.object(client, "_call_local", new_callable=AsyncMock, return_value=None),
        patch.object(client, "_call_groq", new_callable=AsyncMock, return_value=None),
        patch.object(client, "_call_gemini", new_callable=AsyncMock, return_value='{"ok": true}') as mock_gem,
    ):
        res = await client.run_orchestrator("prompt", "system", json_mode=True)
        assert res == '{"ok": true}'
        mock_gem.assert_awaited_once_with("prompt", "system", json_mode=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["local", "gemini", "groq", "auto"])
async def test_run_worker_forwards_json_mode_to_gemini(provider):
    client = DualLLMClient(
        gemini_api_key="gem-key",
        groq_api_key="groq-key",
        local_llm_url="http://localhost:11434/v1",
        worker_provider=provider,
    )
    with (
        patch.object(client, "_call_local", new_callable=AsyncMock, return_value=None),
        patch.object(client, "_call_groq", new_callable=AsyncMock, return_value=None),
        patch.object(client, "_call_gemini", new_callable=AsyncMock, return_value='{"ok": true}') as mock_gem,
    ):
        res = await client.run_worker("prompt", "system", json_mode=True)
        assert res == '{"ok": true}'
        mock_gem.assert_awaited_once_with("prompt", "system", json_mode=True)


# ── 3. agent_loop.py: explicit SSE error + done on LLM failures ─────────────


def _parse_sse_events(chunks):
    events = []
    for chunk in chunks:
        if chunk.startswith("data: "):
            events.append(json.loads(chunk[6:].strip()))
    return events


@pytest.mark.asyncio
async def test_agent_loop_emits_error_and_done_when_step_llm_unavailable():
    mock_llm = MagicMock()
    mock_llm.call_orchestrator_json = AsyncMock(side_effect=LLMUnavailableError("All providers down"))
    loop = AutonomousAgentLoop(llm_client=mock_llm)

    with patch("src.context.get_governed_engine") as mock_engine_fn:
        mock_engine = MagicMock()
        mock_engine.retrieve = AsyncMock(return_value=MagicMock(items=[]))
        mock_engine_fn.return_value = mock_engine

        chunks = [
            c
            async for c in loop.run_stream(
                user_query="explain auth",
                repo_id="org/repo",
                branch="main",
                graph_client=MagicMock(),
                vector_client=MagicMock(),
                max_steps=2,
            )
        ]

    events = _parse_sse_events(chunks)
    assert events[-2]["type"] == "error"
    assert events[-2]["error"] == "llm_unavailable"
    assert "All providers down" in events[-2]["message"]
    assert events[-1]["type"] == "done"
    assert not any(e["type"] == "thought" for e in events)
    assert not any(e["type"] == "answer_delta" for e in events)


@pytest.mark.asyncio
async def test_agent_loop_emits_error_and_done_when_synthesis_llm_unavailable():
    mock_llm = MagicMock()
    mock_llm.call_orchestrator_json = AsyncMock(
        return_value=json.dumps(
            {
                "thought": "Search first",
                "action": "call_tool",
                "tool_name": "hybrid_search",
                "tool_args": {"query": "auth"},
            }
        )
    )
    mock_llm.run_orchestrator = AsyncMock(side_effect=LLMUnavailableError("Synthesis providers down"))
    loop = AutonomousAgentLoop(llm_client=mock_llm)

    with (
        patch("src.context.get_governed_engine") as mock_engine_fn,
        patch("src.agents.agent_loop.execute_tool_by_name", new_callable=AsyncMock, return_value='{"vector_hits": [], "graph_hits": []}'),
    ):
        mock_engine = MagicMock()
        mock_engine.retrieve = AsyncMock(return_value=MagicMock(items=[]))
        mock_engine_fn.return_value = mock_engine

        chunks = [
            c
            async for c in loop.run_stream(
                user_query="explain auth",
                repo_id="org/repo",
                branch="main",
                graph_client=MagicMock(),
                vector_client=MagicMock(),
                max_steps=1,
            )
        ]

    events = _parse_sse_events(chunks)
    assert events[-2]["type"] == "error"
    assert events[-2]["error"] == "llm_unavailable"
    assert events[-1]["type"] == "done"
    assert not any(e["type"] == "answer_delta" for e in events)


@pytest.mark.asyncio
async def test_agent_loop_emits_error_and_done_on_unexpected_exception():
    mock_llm = MagicMock()
    mock_llm.call_orchestrator_json = AsyncMock(side_effect=ValueError("boom secret"))
    loop = AutonomousAgentLoop(llm_client=mock_llm)

    with patch("src.context.get_governed_engine") as mock_engine_fn:
        mock_engine = MagicMock()
        mock_engine.retrieve = AsyncMock(return_value=MagicMock(items=[]))
        mock_engine_fn.return_value = mock_engine

        chunks = [
            c
            async for c in loop.run_stream(
                user_query="explain auth",
                repo_id="org/repo",
                branch="main",
                graph_client=MagicMock(),
                vector_client=MagicMock(),
                max_steps=2,
            )
        ]

    events = _parse_sse_events(chunks)
    assert events[-2]["type"] == "error"
    assert events[-1]["type"] == "done"
    assert "boom secret" not in events[-2]["message"]


# ── 4. diff_parser.py: deleted files must not become /dev/null ──────────────


def test_parse_git_diff_deleted_file_uses_source_path():
    deleted_diff = """diff --git a/src/removed.py b/src/removed.py
deleted file mode 100644
--- a/src/removed.py
+++ /dev/null
@@ -1,2 +0,0 @@
-def old_fn():
-    return 1
"""
    hunks = parse_git_diff(deleted_diff)
    assert len(hunks) == 1
    assert hunks[0].status == "deleted"
    assert hunks[0].file_path == "src/removed.py"
    assert hunks[0].file_path != "/dev/null"


# ── 5. review_agent.py: exec word boundary & LLMUnavailableError handling ───


def test_review_agent_exec_pattern_no_false_positive_on_re_exec():
    agent = ReviewAgent(llm_client=MagicMock(), graph_client=MagicMock(), vector_client=MagicMock())
    diff_text = """diff --git a/src/parser.ts b/src/parser.ts
--- a/src/parser.ts
+++ b/src/parser.ts
@@ -0,0 +1,3 @@
+const match = re.exec(input);
+const custom = myexec(input);
+exec("rm -rf /");
"""
    hunks = parse_git_diff(diff_text)
    findings = agent._scan_security_anti_patterns(diff_text, hunks)
    # Only the bare exec(...) call should match
    assert len(findings) == 1
    assert 'exec("rm -rf /")' in findings[0].description


@pytest.mark.asyncio
async def test_review_agent_marks_degraded_when_llm_unavailable():
    llm = MagicMock()
    llm.run_worker = AsyncMock(side_effect=LLMUnavailableError("All providers down"))
    agent = ReviewAgent(llm_client=llm, graph_client=MagicMock(), vector_client=MagicMock())

    with patch("src.agents.review_agent.compute_blast_radius", new_callable=AsyncMock) as mock_br:
        mock_br.return_value = MagicMock(
            risk_score=0.0,
            risk_level="LOW",
            total_affected=0,
            changed_symbols=[],
            affected_symbols=[],
        )
        result = await agent.run(
            repo_id="org/repo",
            pr_number=7,
            base_branch="main",
            head_branch="feat",
            title="Clean change",
            body="",
            diff_text="diff --git a/docs/readme.md b/docs/readme.md\n--- a/docs/readme.md\n+++ b/docs/readme.md\n@@ -1,1 +1,2 @@\n+hello\n",
        )

    assert result.verdict != "APPROVE"
    assert "llm_deep_review" in result.checks_degraded
    assert "degraded" in result.summary.lower()
    assert "llm_deep_review" in result.to_dict()["checks_degraded"]
    assert any(item.category == "degraded_check" for item in result.checklist)


# ── 6. routes/agents.py & code_agent.py: approval check & truncation guard ──


def test_code_execute_rejects_unapproved_plan():
    test_client = TestClient(app)

    for plan_payload in [
        {"plan_id": "p1", "repo_id": "org/repo"},
        {"plan_id": "p1", "repo_id": "org/repo", "approved": False},
        {"plan_id": "p1", "repo_id": "org/repo", "approved": "true"},
        {"plan_id": "p1", "repo_id": "org/repo", "approved": 1},
    ]:
        resp = test_client.post(
            "/api/code/execute",
            json={"plan": plan_payload, "existing_file_contents": {}},
        )
        assert resp.status_code == 400


def test_code_execute_allows_explicitly_approved_plan():
    test_client = TestClient(app)
    fake_result = MagicMock()
    fake_result.to_dict.return_value = {"plan_id": "p1", "status": "ready_for_pr"}

    with (
        patch("src.web.routes.agents.get_shared_graph_client", AsyncMock(return_value=MagicMock())),
        patch("src.web.routes.agents.get_shared_vector_client", return_value=MagicMock()),
        patch("src.web.routes.agents.get_shared_llm_client", return_value=MagicMock()),
        patch("src.web.routes.agents.CodeAgent") as mock_agent_cls,
    ):
        mock_agent_cls.return_value.execute_approved_plan = AsyncMock(return_value=fake_result)
        resp = test_client.post(
            "/api/code/execute",
            json={
                "plan": {"plan_id": "p1", "repo_id": "org/repo", "approved": True},
                "existing_file_contents": {"a.py": "x = 1"},
            },
        )
        assert resp.status_code == 200
        assert resp.json()["status"] == "ready_for_pr"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "truncated_output",
    [
        "<<<FILE: src/app.ts>>>\n// ... rest of code\n<<<ENDFILE>>>",
        "<<<FILE: src/app.ts>>>\nexport function init() {}\n# ... existing code\n<<<ENDFILE>>>",
        "<<<FILE: src/app.ts>>>\n/* ... rest of the file ... */\n<<<ENDFILE>>>",
        "<<<FILE: src/app.ts>>>\n   \n<<<ENDFILE>>>",
        "<<<FILE: src/app.ts>>>\nexport const x = 1;\n<<<ENDFILE>>>",
    ],
)
async def test_code_agent_rejects_truncated_or_placeholder_output(truncated_output):
    original = "\n".join(f"export function fn{i}(x: number) {{ return x + {i}; }}" for i in range(15))
    mock_llm = MagicMock()
    mock_llm.run_orchestrator = AsyncMock(
        return_value=json.dumps(
            {
                "summary": "Fix bug",
                "files_to_touch": ["src/app.ts"],
                "approach": "Minimal edit",
                "test_strategy": "Unit test",
                "risk_assessment": "low",
            }
        )
    )
    mock_llm.run_worker = AsyncMock(return_value=truncated_output)
    agent = CodeAgent(llm_client=mock_llm, graph_client=MagicMock(), vector_client=MagicMock())
    agent.fetch_governed_context = AsyncMock(return_value=[])

    res = await agent.generate_file_fixes(
        repo_id="org/repo",
        issues=[{"file_path": "src/app.ts", "line": 1, "title": "bug", "description": "desc"}],
        existing_file_contents={"src/app.ts": original},
    )

    assert res["success"] is False
    assert res["file_fixes"] == []


@pytest.mark.asyncio
async def test_code_agent_accepts_complete_surgical_output():
    original = "\n".join(f"export function fn{i}(x: number) {{ return x + {i}; }}" for i in range(15))
    fixed = original.replace("return x + 0;", "return x + 1;")
    mock_llm = MagicMock()
    mock_llm.run_orchestrator = AsyncMock(
        return_value=json.dumps(
            {
                "summary": "Fix off-by-one",
                "files_to_touch": ["src/app.ts"],
                "approach": "Minimal edit",
                "test_strategy": "Unit test",
                "risk_assessment": "low",
            }
        )
    )
    mock_llm.run_worker = AsyncMock(return_value=f"<<<FILE: src/app.ts>>>\n{fixed}\n<<<ENDFILE>>>")
    agent = CodeAgent(llm_client=mock_llm, graph_client=MagicMock(), vector_client=MagicMock())
    agent.fetch_governed_context = AsyncMock(return_value=[])

    res = await agent.generate_file_fixes(
        repo_id="org/repo",
        issues=[{"file_path": "src/app.ts", "line": 1, "title": "off-by-one", "description": "desc"}],
        existing_file_contents={"src/app.ts": original},
    )

    assert res["success"] is True
    assert len(res["file_fixes"]) == 1
    assert res["file_fixes"][0]["content"] == fixed
