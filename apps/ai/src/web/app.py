import logging
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from src.web.deps import close_shared_clients
from src.web.middleware import InternalServiceAuthMiddleware
from src.web.routes import all_routers
from src.web.routes.context import retrieve_project_context
from src.web.schemas import ContextApiRequest

load_dotenv()

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Lifecycle manager for FastAPI application, cleanly handling resource cleanup."""
    yield
    await close_shared_clients()


app = FastAPI(
    title="AI Service Knowledge Base & Agent API",
    description="API for Codebase RAG Chat, Graph & Vector Search, Agent Tool Visualization, and Ingestion.",
    version="1.0.0",
    lifespan=lifespan,
)

# Mount internal service authentication middleware (rejects unsigned / expired requests)
app.add_middleware(InternalServiceAuthMiddleware)

# Enable CORS for local Next.js frontend and API gateway
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:[0-9]+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Register modular route collections
for router in all_routers:
    app.include_router(router)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Log internal errors without leaking raw exception details to clients."""
    logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(status_code=500, content={"detail": "Internal server error"})


# Backward-compatibility re-exports still referenced by integration tests
__all__ = [
    "app",
    "ContextApiRequest",
    "retrieve_project_context",
]
