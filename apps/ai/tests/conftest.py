import json
from urllib.parse import urlencode, urlsplit

import pytest
from httpx import AsyncClient
from src.web.middleware.internal_auth import (
    INTERNAL_AUTH_HEADER,
    sign_internal_token,
)
from starlette.testclient import TestClient


def _extract_body_bytes(kwargs: dict) -> bytes:
    if kwargs.get("content") is not None:
        raw = kwargs["content"]
        return raw if isinstance(raw, bytes) else str(raw).encode("utf-8")
    if kwargs.get("json") is not None:
        return json.dumps(
            kwargs["json"], ensure_ascii=False, allow_nan=False, indent=None, separators=(",", ":")
        ).encode("utf-8")
    return b""


def _ensure_internal_auth_header(method: str, url: str, kwargs: dict) -> None:
    """Injects a valid request-bound internal auth header into kwargs if not already specified."""
    headers = kwargs.get("headers")
    if headers is not None and isinstance(headers, dict):
        has_auth = any(k.lower() == INTERNAL_AUTH_HEADER.lower() for k in headers.keys())
        if has_auth:
            return

    split = urlsplit(str(url))
    path = split.path or "/"
    query = split.query
    params = kwargs.get("params")
    if params:
        extra_query = urlencode(params, doseq=True) if isinstance(params, (dict, list, tuple)) else str(params)
        query = f"{query}&{extra_query}" if query else extra_query
    body_bytes = _extract_body_bytes(kwargs)
    token = sign_internal_token(method=method, path=path, query=query, body=body_bytes)
    if headers is None:
        kwargs["headers"] = {INTERNAL_AUTH_HEADER: token}
    elif isinstance(headers, dict):
        kwargs["headers"] = {**headers, INTERNAL_AUTH_HEADER: token}


@pytest.fixture(autouse=True)
def auto_internal_auth_for_legacy_tests(request, monkeypatch):
    """
    Automatically injects a valid X-Gitami-Internal-Auth header for all existing
    test suites simulating internal gateway traffic, while allowing
    test_internal_auth_middleware to exercise unauthenticated or malformed requests directly.
    """
    if "test_internal_auth_middleware" in request.node.nodeid:
        return

    # Patch TestClient (sync HTTP tests)
    orig_sync_request = TestClient.request

    def authenticated_sync_request(self, method, url, *args, **kwargs):
        _ensure_internal_auth_header(method, url, kwargs)
        return orig_sync_request(self, method, url, *args, **kwargs)

    monkeypatch.setattr(TestClient, "request", authenticated_sync_request)

    # Patch AsyncClient (async streaming HTTP tests)
    orig_async_request = AsyncClient.request

    async def authenticated_async_request(self, method, url, *args, **kwargs):
        _ensure_internal_auth_header(method, url, kwargs)
        return await orig_async_request(self, method, url, *args, **kwargs)

    monkeypatch.setattr(AsyncClient, "request", authenticated_async_request)
