"""Central registry and management for AI system prompts."""

import importlib
import logging
from typing import Any, Dict, List, Optional

from src.prompts.chat_synthesis import PROMPT as CHAT_SYNTHESIS_SYSTEM_PROMPT
from src.prompts.context_compressor import PROMPT as CONTEXT_COMPRESSOR_SYSTEM_PROMPT
from src.prompts.fixer_orchestrator import PROMPT as FIXER_ORCHESTRATOR_SYSTEM_PROMPT
from src.prompts.fixer_worker import PROMPT as FIXER_WORKER_SYSTEM_PROMPT
from src.prompts.pr_orchestrator import PROMPT as PR_ORCHESTRATOR_SYSTEM_PROMPT
from src.prompts.pr_reviewer_worker import PROMPT as PR_REVIEWER_WORKER_SYSTEM_PROMPT
from src.prompts.pr_worker import PROMPT as PR_WORKER_SYSTEM_PROMPT
from src.prompts.react_agent import PROMPT as REACT_AGENT_SYSTEM_PROMPT
from src.prompts.tool_planner import PROMPT as TOOL_PLANNER_SYSTEM_PROMPT

__all__ = [
    "PROMPT_MODULES",
    "list_prompts",
    "get_prompt_info",
    "update_prompt",
    "reset_prompt",
    "CHAT_SYNTHESIS_SYSTEM_PROMPT",
    "CONTEXT_COMPRESSOR_SYSTEM_PROMPT",
    "FIXER_ORCHESTRATOR_SYSTEM_PROMPT",
    "FIXER_WORKER_SYSTEM_PROMPT",
    "PR_ORCHESTRATOR_SYSTEM_PROMPT",
    "PR_REVIEWER_WORKER_SYSTEM_PROMPT",
    "PR_WORKER_SYSTEM_PROMPT",
    "REACT_AGENT_SYSTEM_PROMPT",
    "TOOL_PLANNER_SYSTEM_PROMPT",
]

logger = logging.getLogger(__name__)

# In-memory runtime overrides keyed by prompt_key.
# NOTE: Do NOT mutate Python source files on disk at runtime.
# Follow-up: persist prompt overrides in PostgreSQL instead of process memory.
_PROMPT_OVERRIDES: Dict[str, str] = {}

# Registry mapping prompt_key -> module_name
PROMPT_MODULES = {
    "react_agent": "src.prompts.react_agent",
    "chat_synthesis": "src.prompts.chat_synthesis",
    "context_compressor": "src.prompts.context_compressor",
    "tool_planner": "src.prompts.tool_planner",
    "pr_orchestrator": "src.prompts.pr_orchestrator",
    "pr_worker": "src.prompts.pr_worker",
    "pr_reviewer_worker": "src.prompts.pr_reviewer_worker",
    "fixer_orchestrator": "src.prompts.fixer_orchestrator",
    "fixer_worker": "src.prompts.fixer_worker",
}


def _get_module(key: str):
    if key not in PROMPT_MODULES:
        return None
    try:
        mod_name = PROMPT_MODULES[key]
        return importlib.import_module(mod_name)
    except Exception as e:
        logger.error(f"Failed to import prompt module {key}: {e}")
        return None


def _get_default_prompt(mod: Any) -> str:
    return getattr(mod, "DEFAULT_PROMPT", getattr(mod, "PROMPT", ""))


def get_prompt(key: str, default: str = "") -> str:
    """Get the active prompt string for a key."""
    if key in _PROMPT_OVERRIDES:
        return _PROMPT_OVERRIDES[key]
    mod = _get_module(key)
    if mod and hasattr(mod, "PROMPT"):
        return getattr(mod, "PROMPT")
    return default


def get_prompt_info(key: str) -> Optional[Dict[str, Any]]:
    """Get full metadata for a prompt."""
    mod = _get_module(key)
    if not mod:
        return None
    default_prompt = _get_default_prompt(mod)
    current_prompt = _PROMPT_OVERRIDES.get(key, getattr(mod, "PROMPT", ""))
    return {
        "key": key,
        "title": getattr(mod, "TITLE", key.replace("_", " ").title()),
        "description": getattr(mod, "DESCRIPTION", ""),
        "prompt": current_prompt,
        "default_prompt": default_prompt,
        "is_customized": current_prompt != default_prompt,
    }


def list_prompts() -> List[Dict[str, Any]]:
    """List all registered prompts and their metadata."""
    results = []
    for key in PROMPT_MODULES:
        info = get_prompt_info(key)
        if info:
            results.append(info)
    return results


def update_prompt(key: str, new_text: str) -> Optional[Dict[str, Any]]:
    """Update a prompt via in-memory runtime override without mutating source files on disk."""
    if key not in PROMPT_MODULES:
        return None
    mod = _get_module(key)
    if not mod:
        return None

    # Store override in memory only; PostgreSQL persistence is tracked as a follow-up.
    if new_text == getattr(mod, "PROMPT", ""):
        _PROMPT_OVERRIDES.pop(key, None)
    else:
        _PROMPT_OVERRIDES[key] = new_text
    return get_prompt_info(key)


def reset_prompt(key: str) -> Optional[Dict[str, Any]]:
    """Reset a prompt override back to its original default text."""
    mod = _get_module(key)
    if not mod:
        return None
    default_prompt = _get_default_prompt(mod)
    if getattr(mod, "PROMPT", "") == default_prompt:
        _PROMPT_OVERRIDES.pop(key, None)
    else:
        _PROMPT_OVERRIDES[key] = default_prompt
    return get_prompt_info(key)
