import networkx as nx
from src.analysis.graph_analysis import derive_community_label


def _make_graph(nodes: list[tuple[str, str, str]]) -> nx.DiGraph:
    """Build a minimal DiGraph from (node_id, label, file_path) tuples."""
    G = nx.DiGraph()
    for node_id, label, file_path in nodes:
        G.add_node(node_id, label=label, props={"file_path": file_path})
    return G


def test_derive_community_label_prevents_single_token_hijacking():
    """One stray 'admin' or 'auth' symbol in a billing community must not hijack the label."""
    nodes = [
        ("billing/invoice.py::create_invoice", "create_invoice", "src/billing/invoice.py"),
        ("billing/invoice.py::send_invoice", "send_invoice", "src/billing/invoice.py"),
        ("billing/stripe.py::charge_card", "charge_card", "src/billing/stripe.py"),
        ("billing/stripe.py::refund_card", "refund_card", "src/billing/stripe.py"),
        ("billing/admin_flag.py::is_admin_override", "is_admin_override", "src/billing/admin_flag.py"),
    ]
    G = _make_graph(nodes)
    label = derive_community_label([n[0] for n in nodes], G)
    assert label == "Billing Module"


def test_derive_community_label_ignores_substring_false_positives():
    """Words like 'environment' ('env') or 'latest' ('test') must not trigger domain matches."""
    nodes = [
        ("payments/latest.py::fetch_latest", "fetch_latest", "src/payments/latest.py"),
        ("payments/env_ctx.py::load_environment", "load_environment", "src/payments/env_ctx.py"),
        ("payments/ledger.py::record_entry", "record_entry", "src/payments/ledger.py"),
    ]
    G = _make_graph(nodes)
    label = derive_community_label([n[0] for n in nodes], G)
    assert label == "Payments Module"


def test_derive_community_label_uses_majority_domain_when_dominant():
    """When a majority of members match a semantic domain, that domain label wins."""
    nodes = [
        ("auth/jwt.py::verify_jwt", "verify_jwt", "src/auth/jwt.py"),
        ("auth/token.py::issue_token", "issue_token", "src/auth/token.py"),
        ("auth/password.py::hash_password", "hash_password", "src/auth/password.py"),
        ("utils/strings.py::slugify", "slugify", "src/utils/strings.py"),
    ]
    G = _make_graph(nodes)
    label = derive_community_label([n[0] for n in nodes], G)
    assert label == "Authentication & Auth Middleware"


def test_derive_community_label_high_degree_symbol_fallback():
    """When no file paths or majority domain match, fall back to the highest-degree symbol."""
    G = nx.DiGraph()
    G.add_node("CoreService", label="CoreService", props={})
    G.add_node("HelperA", label="HelperA", props={})
    G.add_node("HelperB", label="HelperB", props={})
    G.add_edge("HelperA", "CoreService")
    G.add_edge("HelperB", "CoreService")

    label = derive_community_label(["CoreService", "HelperA", "HelperB"], G)
    assert label == "CoreService"
