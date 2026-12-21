import hashlib
import hmac
import time
from typing import Set
from urllib.parse import parse_qsl, quote, unquote

from src.config import settings
from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

INTERNAL_AUTH_HEADER = "X-Gitami-Internal-Auth"
DEFAULT_MAX_DRIFT_MS = 60_000
DEFAULT_MAX_BODY_BYTES = 25 * 1024 * 1024  # 25 MB
DEFAULT_WHITELIST_PATHS: frozenset[str] = frozenset(
    {
        "/api/health",
        "/health",
        "/docs",
        "/openapi.json",
    }
)


def _canonicalize_path(path: str | None) -> str:
    """Single-pass percent-decode path to match TypeScript canonical HMAC signing."""
    if not path:
        return ""
    return unquote(path)


def _canonicalize_query(query: str | bytes | None) -> str:
    """Canonicalize a query string by sorting RFC-3986 encoded (key, value) pairs."""
    if not query:
        return ""
    query_str = query.decode("latin-1") if isinstance(query, (bytes, bytearray)) else query
    if query_str.startswith("?"):
        query_str = query_str[1:]
    if not query_str:
        return ""
    pairs = [
        (quote(k, safe="-_.~"), quote(v, safe="-_.~"))
        for k, v in parse_qsl(query_str, keep_blank_values=True)
    ]
    pairs.sort()
    return "&".join(f"{k}={v}" for k, v in pairs)


def _build_canonical_target(path: str | None = None, query: str | bytes | None = None) -> str:
    raw_path = path or ""
    raw_query = query

    if "?" in raw_path:
        path_part, embedded_query = raw_path.split("?", 1)
        raw_path = path_part
        if raw_query is None:
            raw_query = embedded_query

    norm_path = _canonicalize_path(raw_path)
    norm_query = _canonicalize_query(raw_query)
    return f"{norm_path}?{norm_query}" if norm_query else norm_path


def _build_signing_payload(
    ts_str: str,
    method: str | None = None,
    path: str | None = None,
    body: bytes | None = None,
    query: str | bytes | None = None,
) -> str:
    """
    Build the HMAC signing payload.
    When method/path/query are supplied, binds signature to HTTP method, canonical path+query,
    and SHA-256 of the body.
    """
    if method is None and path is None and query is None:
        return ts_str
    norm_method = (method or "").upper()
    norm_target = _build_canonical_target(path=path, query=query)
    body_hash = hashlib.sha256(body or b"").hexdigest()
    return f"{ts_str}.{norm_method}.{norm_target}.{body_hash}"


def sign_internal_token(
    secret: str | None = None,
    timestamp_ms: int | None = None,
    method: str | None = None,
    path: str | None = None,
    body: bytes | None = None,
    query: str | bytes | None = None,
) -> str:
    """
    Signs an internal service token formatted as `<timestamp>.<signature>` using HMAC-SHA256.
    When method/path/query are supplied, binds the signature to the exact HTTP request.
    """
    effective_secret = secret if secret is not None else settings.internal_api_secret
    effective_ts = int(time.time() * 1000) if timestamp_ms is None else timestamp_ms
    ts_str = str(effective_ts)
    payload = _build_signing_payload(ts_str, method=method, path=path, body=body, query=query)

    signature = hmac.new(
        effective_secret.encode("utf-8"),
        payload.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    return f"{ts_str}.{signature}"


def verify_internal_token(
    token: str,
    secret: str | None = None,
    max_drift_ms: int = DEFAULT_MAX_DRIFT_MS,
    current_time_ms: int | None = None,
    method: str | None = None,
    path: str | None = None,
    body: bytes | None = None,
    query: str | bytes | None = None,
) -> tuple[bool, str | None]:
    """
    Verifies an internal service token against the internal API secret and checks
    for timestamp drift (replay protection).

    Args:
        token: The `<timestamp>.<signature>` token string.
        secret: Optional secret key override. Defaults to settings.internal_api_secret.
        max_drift_ms: Maximum allowable timestamp drift in milliseconds.
        current_time_ms: Optional current time in milliseconds override (useful for testing).

    Returns:
        (True, None) if the token is valid, or (False, reason) if verification fails.
    """
    if not token or not isinstance(token, str) or not token.strip():
        return False, "Missing or invalid internal authentication token"

    token = token.strip()
    parts = token.split(".")
    if len(parts) != 2:
        return False, "Malformed token format: expected <timestamp>.<signature>"

    timestamp_str, provided_sig = parts[0], parts[1]
    if not timestamp_str or not provided_sig:
        return False, "Malformed token format: expected <timestamp>.<signature>"

    try:
        timestamp_num = int(timestamp_str)
    except ValueError:
        return False, "Invalid timestamp in token: expected integer milliseconds"

    if str(timestamp_num) != timestamp_str or timestamp_num <= 0:
        return False, "Invalid timestamp in token"

    now_ms = current_time_ms if current_time_ms is not None else int(time.time() * 1000)
    drift = abs(now_ms - timestamp_num)
    if drift > max_drift_ms:
        return False, f"Token expired: drift of {drift}ms exceeds limit of {max_drift_ms}ms"

    if len(provided_sig) != 64 or not all(c in "0123456789abcdefABCDEF" for c in provided_sig):
        return False, "Invalid signature format: expected 64-character hexadecimal digest"

    effective_secret = secret if secret is not None else settings.internal_api_secret
    payload = _build_signing_payload(timestamp_str, method=method, path=path, body=body, query=query)
    expected_sig = hmac.new(
        effective_secret.encode("utf-8"),
        payload.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(provided_sig.lower(), expected_sig.lower()):
        return False, "Invalid internal service signature"

    return True, None


class InternalServiceAuthMiddleware:
    """
    ASGI middleware that validates the `X-Gitami-Internal-Auth` header on incoming requests.
    Rejects unsigned, expired (> 60s drift), or invalid HMAC-SHA256 signatures with HTTP 401 Unauthorized.
    Operational endpoints (/api/health, /health, /docs, /openapi.json) and OPTIONS requests bypass authentication.
    """

    def __init__(
        self,
        app: ASGIApp,
        secret: str | None = None,
        whitelist_paths: Set[str] | frozenset[str] | None = None,
        max_drift_ms: int = DEFAULT_MAX_DRIFT_MS,
        max_body_bytes: int = DEFAULT_MAX_BODY_BYTES,
    ):
        self.app = app
        self.secret = secret
        self.whitelist_paths = set(whitelist_paths) if whitelist_paths is not None else set(DEFAULT_WHITELIST_PATHS)
        self.max_drift_ms = max_drift_ms
        self.max_body_bytes = max_body_bytes

    def _is_whitelisted(self, path: str) -> bool:
        norm_path = path.rstrip("/") if path != "/" else "/"
        if norm_path in self.whitelist_paths or path in self.whitelist_paths:
            return True
        if path == "/docs" or path.startswith("/docs/"):
            return True
        return False

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        method = scope.get("method", "").upper()
        if method == "OPTIONS":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        if self._is_whitelisted(path):
            await self.app(scope, receive, send)
            return

        headers = Headers(scope=scope)
        auth_header = headers.get(INTERNAL_AUTH_HEADER)

        if not auth_header:
            response = JSONResponse(
                status_code=401,
                content={"detail": "Missing internal authentication header (X-Gitami-Internal-Auth)"},
            )
            await response(scope, receive, send)
            return

        content_length_header = headers.get("content-length")
        if content_length_header is not None:
            try:
                content_length = int(content_length_header)
            except ValueError:
                content_length = None
            if content_length is not None and content_length > self.max_body_bytes:
                response = JSONResponse(
                    status_code=413,
                    content={
                        "detail": f"Payload Too Large: request body exceeds {self.max_body_bytes} bytes"
                    },
                )
                await response(scope, receive, send)
                return

        # Buffer raw body up to max_body_bytes so HMAC binds method, path, query, and body hash.
        body_chunks: list[bytes] = []
        total_bytes = 0
        more_body = True
        while more_body:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            if chunk:
                total_bytes += len(chunk)
                if total_bytes > self.max_body_bytes:
                    response = JSONResponse(
                        status_code=413,
                        content={
                            "detail": f"Payload Too Large: request body exceeds {self.max_body_bytes} bytes"
                        },
                    )
                    await response(scope, receive, send)
                    return
                body_chunks.append(chunk)
            more_body = message.get("more_body", False)
        raw_body = b"".join(body_chunks)

        # Prefer raw_path so _canonicalize_path performs a single percent-decode
        # (matching TS decodeURIComponent on URL.pathname even for %252F).
        raw_path = scope.get("raw_path")
        signing_path = raw_path.decode("latin-1") if raw_path else path
        raw_query = scope.get("query_string", b"")

        valid, reason = verify_internal_token(
            auth_header,
            secret=self.secret,
            max_drift_ms=self.max_drift_ms,
            method=method,
            path=signing_path,
            body=raw_body,
            query=raw_query,
        )

        if not valid:
            response = JSONResponse(
                status_code=401,
                content={"detail": f"Unauthorized: {reason}"},
            )
            await response(scope, receive, send)
            return

        body_sent = False

        async def replay_receive():
            nonlocal body_sent
            if not body_sent:
                body_sent = True
                return {"type": "http.request", "body": raw_body, "more_body": False}
            return await receive()

        await self.app(scope, replay_receive, send)
