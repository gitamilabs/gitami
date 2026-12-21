import io
import tarfile
from typing import List, Optional

import httpx

from src.indexer.discovery import IGNORED_DIRECTORIES, IGNORED_EXTENSIONS, MAX_FILE_SIZE_BYTES
from src.parsing.models import ParseResult
from src.parsing.parser import CodeParser

MAX_TARBALL_BYTES: int = 100 * 1024 * 1024  # 100 MB cap


async def stream_and_parse_github_repo(
    full_name: str,
    token: Optional[str] = None,
    branch: str = "main",
    parser: Optional[CodeParser] = None,
    root_directory: Optional[str] = None,
    max_tarball_bytes: int = MAX_TARBALL_BYTES,
) -> List[ParseResult]:
    """
    Streams a repository tarball from GitHub directly into memory (0 local disk writes),
    decompresses files in-memory, and parses them with Tree-sitter AST parser.
    If root_directory is provided, only files within that subdirectory are parsed.
    """
    url = f"https://api.github.com/repos/{full_name}/tarball/{branch}"
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "Gitami-AI-Service",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    timeout = httpx.Timeout(60.0, connect=15.0)
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            response = await client.get(url, headers=headers)
            response.raise_for_status()
            raw_headers = getattr(response, "headers", None)
            content_length = raw_headers.get("content-length") if raw_headers else None
            if content_length:
                try:
                    if int(content_length) > max_tarball_bytes:
                        raise RuntimeError(
                            f"Repository archive exceeds maximum allowed size ({content_length} > {max_tarball_bytes} bytes)"
                        )
                except ValueError:
                    pass
            tar_bytes = response.content
            if len(tar_bytes) > max_tarball_bytes:
                raise RuntimeError(
                    f"Repository archive exceeds maximum allowed size ({len(tar_bytes)} > {max_tarball_bytes} bytes)"
                )
    except httpx.HTTPStatusError as e:
        raise RuntimeError(
            f"GitHub Tarball API failed with status {e.response.status_code}: {e.response.reason_phrase}"
        ) from e
    except RuntimeError:
        raise
    except Exception as e:
        raise RuntimeError(f"Failed to fetch repository archive: {str(e)}") from e

    if parser is None:
        parser = CodeParser()

    parse_results: List[ParseResult] = []
    clean_root = root_directory.strip("/") if root_directory else None

    with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:*") as tar:
        for member in tar.getmembers():
            if not member.isfile():
                continue

            # GitHub tarballs prefix files with '{owner}-{repo}-{commit_sha}/'
            parts = member.name.split("/")
            if len(parts) <= 1:
                continue

            # Normalized relative path inside the repo
            rel_path = "/".join(parts[1:])

            # Check root directory filter
            if clean_root:
                if not (rel_path == clean_root or rel_path.startswith(f"{clean_root}/")):
                    continue

            # Skip ignored directories
            if any(part in IGNORED_DIRECTORIES for part in parts[1:]):
                continue

            # Skip binary / non-code extensions
            dot_idx = rel_path.rfind(".")
            if dot_idx != -1:
                ext = rel_path[dot_idx:].lower()
                if ext in IGNORED_EXTENSIONS:
                    continue

            # Extract file bytes directly from in-memory tarball
            f = tar.extractfile(member)
            if f is None:
                continue

            code_bytes = f.read()

            # Skip very large files
            if len(code_bytes) > MAX_FILE_SIZE_BYTES:
                continue

            res = parser.parse_code_bytes(code_bytes, rel_path)
            if res:
                parse_results.append(res)

    return parse_results
