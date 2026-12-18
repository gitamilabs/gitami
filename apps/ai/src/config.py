import os
from pathlib import Path

from dotenv import load_dotenv
from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_DEV_INTERNAL_API_SECRET = "gitami_dev_internal_api_secret_default_32bytes"

_env_file = Path(__file__).resolve().parent.parent / ".env"
if "PYTEST_CURRENT_TEST" not in os.environ and _env_file.exists():
    load_dotenv(_env_file, override=True)


class Settings(BaseSettings):
    """Application settings loaded from environment or .env file."""

    # ── Selector keys ─────────────────────────────────────────────────────────
    # VECTOR_DB: chroma_local | chroma_cloud | memory
    vector_db: str = "chroma_local"
    # EMBEDDER: gemini | openai | fastembed
    embedder: str = "fastembed"

    # ── ChromaDB ──────────────────────────────────────────────────────────────
    chroma_persist_dir: str = "./chroma_db"
    chroma_api_key: str = ""
    chroma_tenant: str = ""
    chroma_database: str = ""
    chroma_batch_size: int = 40

    # ── Gemini embedder ───────────────────────────────────────────────────────
    gemini_api_key: str = ""
    gemini_embedding_model: str = "models/gemini-embedding-001"

    # ── OpenAI embedder ───────────────────────────────────────────────────────
    openai_api_key: str = ""
    openai_embedding_model: str = "text-embedding-3-small"

    # ── FastEmbed (local ONNX, ~130 MB, no GPU needed) ────────────────────────
    fastembed_model: str = "BAAI/bge-small-en-v1.5"

    # ── Neo4j ─────────────────────────────────────────────────────────────────
    neo4j_uri: str = ""
    neo4j_user: str = "neo4j"
    neo4j_password: str = ""
    neo4j_database: str = "neo4j"

    # ── Groq ──────────────────────────────────────────────────────────────────
    groq_api_key: str = ""

    # ── Local LLM (Ollama / vLLM / LM Studio / LocalAI / llama.cpp) ────────────
    # Endpoint compatible with OpenAI chat completions protocol
    local_llm_url: str = "http://localhost:11434/v1"
    local_llm_api_key: str = "ollama"
    local_llm_timeout: float = 120.0
    local_orchestrator_model: str = "qwen2.5-coder:32b"
    local_worker_model: str = "qwen2.5-coder:32b"

    # Provider routing: "auto" | "local" | "gemini" | "groq"
    orchestrator_provider: str = "gemini"
    worker_provider: str = "local"

    # ── Internal Service Authentication ───────────────────────────────────────
    # Shared secret for gateway-to-ai service HMAC-SHA256 authentication
    internal_api_secret: str = DEFAULT_DEV_INTERNAL_API_SECRET

    @model_validator(mode="after")
    def validate_production_secrets(self) -> "Settings":
        env_name = (
            (os.environ.get("ENVIRONMENT") or os.environ.get("APP_ENV") or os.environ.get("NODE_ENV") or "")
            .strip()
            .lower()
        )
        if env_name == "production":
            if not self.internal_api_secret or self.internal_api_secret == DEFAULT_DEV_INTERNAL_API_SECRET:
                raise ValueError("INTERNAL_API_SECRET must be explicitly set to a strong secret in production.")
        return self

    model_config = SettingsConfigDict(
        env_file=(
            ".env",
            ".env.local",
            str(__import__("pathlib").Path(__file__).resolve().parent.parent / ".env"),
            str(__import__("pathlib").Path(__file__).resolve().parent.parent / ".env.local"),
        ),
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
