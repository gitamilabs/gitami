import io
import tarfile
import threading
from unittest.mock import AsyncMock, MagicMock, patch

import networkx as nx
import pytest
from src.agents.review_agent import ReviewAgent
from src.analysis.conventions import check_diff_conventions
from src.analysis.graph_analysis import find_god_nodes, find_import_cycles
from src.context.budgeting import ContextBudgeter
from src.context.contracts import AuthorizedScope, ContextBudget, ContextItem, ContextItemType
from src.context.provenance import create_source
from src.context.ranking import DeterministicRanker
from src.context.source_retriever import SourceRetriever
from src.graph.resolver import resolve_repo_imports
from src.repo.streamer import stream_and_parse_github_repo


def test_source_retriever_rejects_remote_path_traversal():
    retriever = SourceRetriever(default_repo_root=None)
    scope = AuthorizedScope(
        project_id="proj_1",
        allowed_repo_ids={"owner/repo"},
        repo_paths={},
        default_branch="main",
    )

    with patch("urllib.request.urlopen") as mock_open:
        item = retriever.retrieve_snippet(
            repo_id="owner/repo",
            file_path="../../etc/passwd",
            scope=scope,
        )
    assert item is None
    mock_open.assert_not_called()


@pytest.mark.asyncio
async def test_source_retriever_async_offloads_remote_fetch_to_thread():
    event_loop_thread = threading.get_ident()
    observed = {}

    def fake_urlopen(req, timeout=6):
        observed["thread_id"] = threading.get_ident()
        resp = MagicMock()
        resp.status = 200
        resp.read.return_value = b"def ok():\n    return True\n"
        resp.__enter__.return_value = resp
        resp.__exit__.return_value = False
        return resp

    retriever = SourceRetriever(default_repo_root=None)
    scope = AuthorizedScope(
        project_id="proj_1",
        allowed_repo_ids={"owner/repo"},
        repo_paths={},
        default_branch="main",
    )

    with patch("urllib.request.urlopen", side_effect=fake_urlopen):
        item = await retriever.retrieve_snippet_async(
            repo_id="owner/repo",
            file_path="src/app.py",
            scope=scope,
            start_line=1,
            end_line=2,
        )

    assert item is not None
    assert "ok" in item.content
    assert observed["thread_id"] != event_loop_thread


def test_ranking_avoids_extension_exact_match_and_substring_overlap():
    ranker = DeterministicRanker()

    file_item = ContextItem(
        id="f1",
        type=ContextItemType.FILE,
        title="Source: service.py (lines 1-10)",
        content="pass",
        source=create_source(kind="graph", repository_id="r1"),
        metadata={"hop_distance": 1},
    )
    # "py" must NOT trigger exact_match_score (1.0) on ".py"
    assert ranker.score_item(file_item, "py") < 1.0

    # Short token "id" must NOT match "provider" as title overlap
    provider_item = ContextItem(
        id="p1",
        type=ContextItemType.DOCUMENTATION,
        title="AuthProvider",
        content="provider docs",
        source=create_source(kind="graph", repository_id="r1"),
        metadata={"hop_distance": 2},
    )
    base_no_match = ranker.score_item(provider_item, "xyz")
    score_id = ranker.score_item(provider_item, "id")
    assert score_id == base_no_match


def test_budgeting_continues_past_oversized_item_to_fit_smaller_items():
    budgeter = ContextBudgeter()
    small_1 = ContextItem(
        id="s1",
        type=ContextItemType.SYMBOL,
        title="Small1",
        content="a" * 40,
        relevance_score=0.95,
    )
    huge = ContextItem(
        id="huge",
        type=ContextItemType.SYMBOL,
        title="Huge",
        content="x" * 2000,
        relevance_score=0.9,
    )
    small_2 = ContextItem(
        id="s2",
        type=ContextItemType.SYMBOL,
        title="Small2",
        content="b" * 40,
        relevance_score=0.85,
    )

    selected, truncated = budgeter.apply_budget(
        [small_1, huge, small_2],
        ContextBudget(max_items=5, max_tokens=100),
    )
    assert truncated is True
    assert [i.id for i in selected] == ["s1", "s2"]


def test_find_import_cycles_restricts_edges_and_guards_max_nodes():
    G = nx.DiGraph()
    G.add_edge("a.py", "b.py", relation="CALLS")
    G.add_edge("b.py", "a.py", relation="CALLS")
    # CALLS cycle must be ignored
    assert find_import_cycles(G) == []

    G.add_edge("x.py", "y.py", relation="IMPORTS")
    G.add_edge("y.py", "x.py", relation="DEPENDS_ON_FILE")
    cycles = find_import_cycles(G)
    assert len(cycles) == 1
    assert set(cycles[0]) == {"x.py", "y.py"}

    # Guard max_nodes
    assert find_import_cycles(G, max_nodes=1) == []


def test_find_god_nodes_includes_v1_ast_labels():
    G = nx.DiGraph()
    G.add_node("fn1", label="handle_login", type="Function")
    G.add_node("cls1", label="AuthService", type="Class")
    G.add_node("r1", label="auth_router", type="Router")
    G.add_node("m1", label="verify", type="Method")
    G.add_node("dir1", label="src", type="Directory")

    G.add_edge("r1", "fn1")
    G.add_edge("fn1", "cls1")
    G.add_edge("cls1", "m1")
    G.add_edge("dir1", "r1")
    G.add_edge("dir1", "cls1")

    gods = find_god_nodes(G, top_n=5)
    types = {g["type"] for g in gods}
    assert "Function" in types
    assert "Class" in types
    assert "Router" in types
    assert "Method" in types
    assert "Directory" not in types


def test_conventions_ignores_console_error_and_flags_console_log():
    diff = "\n".join(
        [
            "+++ b/src/app.ts",
            "@@ -1,2 +1,2 @@",
            '+console.error("fatal error");',
            '+console.log("debug value");',
        ]
    )
    violations = check_diff_conventions(diff)
    rule_006 = [v for v in violations if v.rule_id == "RULE-006"]
    assert len(rule_006) == 1
    assert rule_006[0].line == 2


@pytest.mark.asyncio
async def test_review_agent_deduplicates_secret_findings_with_rule_009():
    mock_graph = AsyncMock()
    mock_llm = AsyncMock()
    mock_llm.run_worker.return_value = '{"issues": []}'

    agent = ReviewAgent(graph_client=mock_graph, llm_client=mock_llm)
    diff = (
        "diff --git a/src/config.py b/src/config.py\n"
        "new file mode 100644\n"
        "index 0000000..1111111\n"
        "--- /dev/null\n"
        "+++ b/src/config.py\n"
        "@@ -0,0 +1,1 @@\n"
        '+api_key = "sk_test_1234567890abcdef"\n'
    )
    with patch("src.agents.review_agent.compute_blast_radius", new_callable=AsyncMock) as mock_br:
        mock_br.return_value = MagicMock(
            total_affected=0,
            risk_score=0.0,
            risk_level="LOW",
            changed_symbols=[],
            affected_symbols=[],
        )
        res = await agent.run(
            repo_id="org/repo",
            pr_number=1,
            base_branch="main",
            head_branch="feat",
            title="add config",
            body="",
            diff_text=diff,
        )

    secret_items = [
        i
        for i in res.checklist
        if (i.category == "security" and "credential" in i.title.lower())
        or ("RULE-009" in i.title)
    ]
    assert len(secret_items) == 1
    assert secret_items[0].category == "security"


@pytest.mark.asyncio
async def test_resolve_repo_imports_batches_with_unwind():
    client = AsyncMock()

    async def fake_execute(query, params=None):
        if "RETURN f.file_path AS file_path" in query:
            return [{"file_path": "src/a.js"}, {"file_path": "src/b.js"}, {"file_path": "src/c.js"}]
        if "RETURN f.file_path AS importer_file" in query:
            return [
                {"importer_file": "src/a.js", "module_path": "./b", "imported_symbol": "foo"},
                {"importer_file": "src/a.js", "module_path": "./c", "imported_symbol": "bar"},
            ]
        return []

    client.execute_query.side_effect = fake_execute

    stats = await resolve_repo_imports(client, repo_id="org/repo", branch="main")
    assert stats == {"resolved_internal": 2, "file_dependencies": 2}
    # 4 queries total: fetch files, fetch imports, UNWIND merge edges, UNWIND delete relative Package stubs
    assert client.execute_query.await_count == 4
    merge_call_query = client.execute_query.await_args_list[2].args[0]
    assert "UNWIND $rows AS row" in merge_call_query


@pytest.mark.asyncio
async def test_streamer_enforces_max_tarball_bytes():
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        content = b"x" * 1024
        ti = tarfile.TarInfo(name="org-repo-123/src/app.py")
        ti.size = len(content)
        tar.addfile(ti, io.BytesIO(content))
    tar_bytes = buf.getvalue()

    mock_resp = MagicMock()
    mock_resp.content = tar_bytes
    mock_resp.headers = {"content-length": str(len(tar_bytes))}
    mock_resp.raise_for_status = MagicMock()

    mock_client = AsyncMock()
    mock_client.get = AsyncMock(return_value=mock_resp)
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=False)

    with patch("src.repo.streamer.httpx.AsyncClient", return_value=mock_client):
        with pytest.raises(RuntimeError, match="exceeds maximum allowed size"):
            await stream_and_parse_github_repo(
                full_name="org/repo",
                branch="main",
                max_tarball_bytes=10,
            )
