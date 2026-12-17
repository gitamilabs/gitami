"""
Context Engine V1 for Gitami.

Governed retrieval and context-assembly layer sitting between
indexed project intelligence (Neo4j, VectorKB, Git, GitHub) and agents/chat.
"""

from src.context.authorization import (
    AuthorizationError,
    ContextAuthorizer,
    Neo4jAuthResolver,
    ProjectAuthResolver,
    StaticAuthResolver,
)
from src.context.budgeting import ContextBudgeter
from src.context.contracts import (
    AuthorizedScope,
    ContextBudget,
    ContextItem,
    ContextItemType,
    ContextRequest,
    ContextResult,
    ContextSource,
    ProviderError,
    RetrievalMetadata,
)
from src.context.deduplication import ProviderAwareDeduplicator
from src.context.engine import ContextEngine, get_governed_engine
from src.context.github_retriever import GitHubRetriever
from src.context.graph_retriever import GraphRetriever
from src.context.provenance import create_source, validate_provenance
from src.context.ranking import (
    DEFAULT_BACKGROUND_SCORE,
    DEFAULT_DIRECT_DEFINITION_SCORE,
    DEFAULT_DIRECT_RELATIONSHIP_SCORE,
    DEFAULT_EXACT_MATCH_SCORE,
    DEFAULT_MULTI_HOP_SCORE,
    DEFAULT_SEMANTIC_WEIGHT,
    DeterministicRanker,
    ScoringConfig,
)
from src.context.semantic_retriever import SemanticRetriever
from src.context.source_retriever import SourceRetriever

__all__ = [
    "ContextEngine",
    "get_governed_engine",
    "ContextItemType",
    "ContextSource",
    "ContextItem",
    "AuthorizedScope",
    "ContextBudget",
    "ContextRequest",
    "ProviderError",
    "RetrievalMetadata",
    "ContextResult",
    "AuthorizationError",
    "ProjectAuthResolver",
    "StaticAuthResolver",
    "Neo4jAuthResolver",
    "ContextAuthorizer",
    "ScoringConfig",
    "DeterministicRanker",
    "ProviderAwareDeduplicator",
    "ContextBudgeter",
    "validate_provenance",
    "create_source",
    "GraphRetriever",
    "SemanticRetriever",
    "SourceRetriever",
    "GitHubRetriever",
    "DEFAULT_EXACT_MATCH_SCORE",
    "DEFAULT_DIRECT_DEFINITION_SCORE",
    "DEFAULT_DIRECT_RELATIONSHIP_SCORE",
    "DEFAULT_SEMANTIC_WEIGHT",
    "DEFAULT_MULTI_HOP_SCORE",
    "DEFAULT_BACKGROUND_SCORE",
]
