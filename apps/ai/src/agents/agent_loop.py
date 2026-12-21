import asyncio
import json
import logging
import time
from typing import Any, AsyncGenerator, Dict, List, Optional

from src.agents.llm_client import DualLLMClient, LLMUnavailableError
from src.mcp.tools import execute_tool_by_name
from src.prompts import get_prompt

logger = logging.getLogger(__name__)


def _format_conversation_history(history: Optional[List[Dict[str, str]]]) -> str:
    if not history:
        return ""
    lines = ["\n### RECENT CONVERSATION HISTORY:"]
    for msg in history[-6:]:  # keep last 6 turns (user/assistant)
        role = msg.get("role", "user").upper()
        content = msg.get("content", "")[:500]
        lines.append(f"{role}: {content}")
    return "\n".join(lines) + "\n"


class AutonomousAgentLoop:
    """
    Autonomous ReAct (Reasoning + Action) Agent Loop.
    Executes iterative tool calls, streams reasoning thoughts and tool execution trace,
    and returns synthesized final answers with citations.
    """

    def __init__(self, llm_client: DualLLMClient):
        self.llm_client = llm_client

    async def run(
        self,
        user_query: str,
        repo_id: str,
        branch: str,
        graph_client: Any,
        vector_client: Any,
        history: Optional[List[Dict[str, str]]] = None,
        max_steps: int = 3,
        root_directory: Optional[str] = None,
        project_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Executes the ReAct loop and aggregates structured events into a response
        dictionary for synchronous chat callers.
        """
        answer_parts: List[str] = []
        citations: List[Dict[str, Any]] = []
        tool_steps: List[Dict[str, Any]] = []
        total_latency_ms = 0.0

        async for event in self._run_events(
            user_query=user_query,
            repo_id=repo_id,
            branch=branch,
            graph_client=graph_client,
            vector_client=vector_client,
            history=history,
            max_steps=max_steps,
            root_directory=root_directory,
            project_id=project_id,
        ):
            etype = event.get("type")
            if etype == "tool_end":
                tool_steps.append(
                    {
                        "id": event.get("step_id", f"step_{len(tool_steps) + 1}"),
                        "tool_name": event.get("tool_name", "unknown"),
                        "title": event.get("title", ""),
                        "status": event.get("status", "completed"),
                        "latency_ms": float(event.get("latency_ms", 0.0)),
                        "args": event.get("args", {}),
                        "summary": event.get("summary", ""),
                        "raw_output": event.get("raw_output", {}),
                    }
                )
            elif etype == "answer_delta":
                delta = event.get("delta", "")
                if delta:
                    answer_parts.append(delta)
            elif etype == "citations":
                citations = event.get("citations", [])
            elif etype == "error":
                err_code = event.get("error", "agent_error")
                err_msg = event.get("message", "Agent execution failed.")
                if err_code == "llm_unavailable":
                    raise LLMUnavailableError(err_msg)
                raise RuntimeError(err_msg)
            elif etype == "done":
                total_latency_ms = float(event.get("total_latency_ms", 0.0))

        return {
            "answer": "".join(answer_parts),
            "citations": citations,
            "tool_steps": tool_steps,
            "total_latency_ms": total_latency_ms,
        }

    async def run_stream(
        self,
        user_query: str,
        repo_id: str,
        branch: str,
        graph_client: Any,
        vector_client: Any,
        history: Optional[List[Dict[str, str]]] = None,
        max_steps: int = 3,
        root_directory: Optional[str] = None,
        project_id: Optional[str] = None,
    ) -> AsyncGenerator[str, None]:
        """
        Runs the ReAct loop and yields Server-Sent Events (SSE) formatted strings.
        """
        async for event in self._run_events(
            user_query=user_query,
            repo_id=repo_id,
            branch=branch,
            graph_client=graph_client,
            vector_client=vector_client,
            history=history,
            max_steps=max_steps,
            root_directory=root_directory,
            project_id=project_id,
        ):
            if event.get("type") == "ping":
                yield ": ping\n\n"
            else:
                yield f"data: {json.dumps(event)}\n\n"

    async def _run_events(
        self,
        user_query: str,
        repo_id: str,
        branch: str,
        graph_client: Any,
        vector_client: Any,
        history: Optional[List[Dict[str, str]]] = None,
        max_steps: int = 3,
        root_directory: Optional[str] = None,
        project_id: Optional[str] = None,
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """
        Core ReAct loop yielding structured event dicts (consumed by both run() and run_stream()).
        """
        loop_start = time.perf_counter()
        observations: List[Dict[str, Any]] = []
        citations: List[Dict[str, Any]] = []
        citation_counter = 1

        # Keep connection alive while starting up
        yield {"type": "ping"}

        history_context = _format_conversation_history(history)

        # Pre-fetch high-confidence governed context via ContextEngine
        effective_project = project_id or repo_id
        initial_context_str = ""
        try:
            from src.context import ContextRequest, get_governed_engine

            engine = get_governed_engine(repo_id, graph_client, vector_client, project_id=effective_project)
            ctx_res = await engine.retrieve(
                ContextRequest(
                    project_id=effective_project,
                    query=user_query,
                    repository_ids=[repo_id],
                    branch=branch,
                    max_items=3,
                    max_tokens=800,
                )
            )
            if ctx_res and ctx_res.items:
                ctx_parts = []
                for item in ctx_res.items:
                    snippet = item.content[:300]
                    ctx_parts.append(f"- [{item.type.value}] {item.title}: {snippet}")
                    if item.file_path:
                        src_kind = item.source.kind if hasattr(item.source, "kind") else str(item.source)
                        citations.append(
                            {
                                "id": citation_counter,
                                "file_path": item.file_path,
                                "symbol": item.symbol,
                                "lines": item.line_range,
                                "snippet": snippet,
                                "source_type": src_kind,
                                "distance": round(1.0 - item.score, 4) if item.score else None,
                            }
                        )
                        citation_counter += 1
                if ctx_parts:
                    initial_context_str = "\n### INITIAL GOVERNED REPOSITORY CONTEXT:\n" + "\n".join(ctx_parts) + "\n"
        except Exception as e:
            logger.debug(f"ContextEngine pre-fetch notice: {e}")

        for step_idx in range(1, max_steps + 1):
            # Keep connection warm while LLM generates
            yield {"type": "ping"}

            # Formulate conversation prompt history for LLM
            history_str = ""
            if observations:
                history_str = "\n\n### PREVIOUS TOOL OBSERVATIONS IN THIS REASONING LOOP:\n"
                for obs in observations:
                    history_str += (
                        f"Step {obs['step']}:\n"
                        f"- Thought: {obs['thought']}\n"
                        f"- Tool Called: {obs['tool_name']}({json.dumps(obs['args'])})\n"
                        f"- Summary: {obs['output_summary']}\n"
                        f"- Retrieved Payload Snippet:\n{obs['raw'][:500]}\n\n"
                    )

            scope_str = (
                f"Scoped Subdirectory: '{root_directory}' (focus all search & answers strictly on this directory)\n"
                if root_directory
                else ""
            )
            prompt = (
                f"Repository: '{repo_id}' (branch: '{branch}')\n"
                f"{scope_str}"
                f"User Question: '{user_query}'\n"
                f"{history_context}"
                f"{initial_context_str}"
                f"{history_str}\n"
                f"Current Reasoning Step #{step_idx}. Decide your next action (call_tool or final_answer) in valid JSON."
            )

            # Call LLM for reasoning turn with keepalive pings
            llm_response_text = ""
            try:
                llm_task = asyncio.create_task(
                    self._call_llm_json(
                        prompt=prompt,
                        system_prompt=get_prompt("react_agent"),
                    )
                )
                while not llm_task.done():
                    try:
                        await asyncio.wait_for(asyncio.shield(llm_task), timeout=2.5)
                    except asyncio.TimeoutError:
                        if not llm_task.done():
                            yield {"type": "ping"}
                llm_response_text = await llm_task
            except LLMUnavailableError as e:
                logger.error(f"LLM unavailable during reasoning step #{step_idx}: {e}")
                total_latency = round((time.perf_counter() - loop_start) * 1000.0, 2)
                yield {
                    "type": "error",
                    "step_index": step_idx,
                    "error": "llm_unavailable",
                    "message": str(e),
                }
                yield {"type": "done", "total_latency_ms": total_latency, "status": "error"}
                return
            except Exception as e:
                logger.exception(f"Unexpected error during reasoning step #{step_idx}: {e}")
                total_latency = round((time.perf_counter() - loop_start) * 1000.0, 2)
                yield {
                    "type": "error",
                    "step_index": step_idx,
                    "error": "agent_error",
                    "message": "Agent reasoning failed unexpectedly.",
                }
                yield {"type": "done", "total_latency_ms": total_latency, "status": "error"}
                return

            # Parse JSON action
            decision = self._parse_llm_json(llm_response_text)
            thought = decision.get("thought", f"Analyzing codebase context for step #{step_idx}...")
            action = decision.get("action", "call_tool")

            # Stream thought event to frontend
            yield {
                "type": "thought",
                "step_index": step_idx,
                "content": thought,
            }

            if action == "final_answer":
                answer_text = decision.get("answer", "")
                if not answer_text and "final_answer" in decision:
                    answer_text = str(decision["final_answer"])
                if not answer_text:
                    answer_text = "I have reviewed the repository context and completed your request."

                # Stream answer delta and citations
                yield {"type": "answer_delta", "delta": answer_text}
                yield {"type": "citations", "citations": citations}

                total_latency = round((time.perf_counter() - loop_start) * 1000.0, 2)
                yield {"type": "done", "total_latency_ms": total_latency}
                return

            # Otherwise, execute requested tool call
            tool_name = decision.get("tool_name", "hybrid_search")
            tool_args = decision.get("tool_args", {"query": user_query})
            step_id = f"step_{step_idx}_{tool_name}"
            title = self._get_tool_title(tool_name)

            # Stream tool_start event
            yield {
                "type": "tool_start",
                "step_id": step_id,
                "step_index": step_idx,
                "tool_name": tool_name,
                "title": title,
                "args": tool_args,
            }

            # Execute tool dynamically
            t0 = time.perf_counter()
            tool_raw_str = await execute_tool_by_name(
                tool_name=tool_name,
                tool_args=tool_args,
                graph_client=graph_client,
                vector_client=vector_client,
                repo_id=repo_id,
                branch=branch,
                project_id=project_id,
            )
            t_latency = round((time.perf_counter() - t0) * 1000.0, 2)

            parsed_raw = {}
            try:
                parsed_raw = json.loads(tool_raw_str)
            except Exception:
                parsed_raw = {"text": tool_raw_str[:1000]}

            # Extract citations and build step summary
            summary, step_citations = self._extract_summary_and_citations(
                tool_name=tool_name,
                parsed_raw=parsed_raw,
                start_citation_id=citation_counter,
            )
            citation_counter += len(step_citations)
            citations.extend(step_citations)

            # Yield tool_end event
            tool_status = "failed" if isinstance(parsed_raw, dict) and parsed_raw.get("error") else "completed"
            yield {
                "type": "tool_end",
                "step_id": step_id,
                "step_index": step_idx,
                "tool_name": tool_name,
                "title": title,
                "status": tool_status,
                "latency_ms": t_latency,
                "args": tool_args,
                "summary": summary,
                "raw_output": parsed_raw,
            }

            # Record observation in loop context
            observations.append(
                {
                    "step": step_idx,
                    "thought": thought,
                    "tool_name": tool_name,
                    "args": tool_args,
                    "output_summary": summary,
                    "raw": tool_raw_str[:3000],
                }
            )

            # Brief non-blocking delay for smooth UI streaming
            await asyncio.sleep(0.05)

        # Fallback if max_steps reached: synthesize answer with collected context
        synth_obs = [
            {"step": o["step"], "tool": o["tool_name"], "summary": o["output_summary"], "snippet": o["raw"][:350]}
            for o in observations
        ]
        synth_prompt = (
            f"Repository: '{repo_id}' (branch: '{branch}')\n"
            f"User Query: '{user_query}'\n\n"
            f"{history_context}"
            f"--- REASONING TOOL OBSERVATIONS ---\n"
            f"{json.dumps(synth_obs, indent=2)}\n\n"
            f"Synthesize a final cited answer to the user query."
        )
        try:
            synth_task = asyncio.create_task(
                self.llm_client.run_orchestrator(
                    prompt=synth_prompt,
                    system_prompt=get_prompt(
                        "chat_synthesis", "Synthesize an accurate codebase answer using bracketed citations [1], [2]."
                    ),
                    max_tokens=600,
                )
            )
            while not synth_task.done():
                try:
                    await asyncio.wait_for(asyncio.shield(synth_task), timeout=2.5)
                except asyncio.TimeoutError:
                    if not synth_task.done():
                        yield {"type": "ping"}
            final_answer = await synth_task
        except LLMUnavailableError as e:
            logger.error(f"LLM unavailable during final synthesis: {e}")
            total_latency = round((time.perf_counter() - loop_start) * 1000.0, 2)
            yield {
                "type": "error",
                "error": "llm_unavailable",
                "message": str(e),
            }
            yield {"type": "done", "total_latency_ms": total_latency, "status": "error"}
            return
        except Exception as e:
            logger.exception(f"Unexpected error during final synthesis: {e}")
            total_latency = round((time.perf_counter() - loop_start) * 1000.0, 2)
            yield {
                "type": "error",
                "error": "agent_error",
                "message": "Answer synthesis failed unexpectedly.",
            }
            yield {"type": "done", "total_latency_ms": total_latency, "status": "error"}
            return
        yield {"type": "answer_delta", "delta": final_answer}
        yield {"type": "citations", "citations": citations}

        total_latency = round((time.perf_counter() - loop_start) * 1000.0, 2)
        yield {"type": "done", "total_latency_ms": total_latency}

    async def _call_llm_json(self, prompt: str, system_prompt: str) -> str:
        """Helper to invoke Orchestrator LLM with JSON format expectation."""
        return await self.llm_client.call_orchestrator_json(prompt, system_prompt)

    def _parse_llm_json(self, text: str) -> Dict[str, Any]:
        if not text:
            return {
                "action": "call_tool",
                "tool_name": "hybrid_search",
                "thought": "Executing default hybrid search...",
            }
        try:
            clean = text.strip()
            if "```json" in clean:
                clean = clean.split("```json")[1].split("```")[0]
            elif "```" in clean:
                clean = clean.split("```")[1].split("```")[0]

            # Find outermost JSON object braces
            first_brace = clean.find("{")
            last_brace = clean.rfind("}")
            if first_brace != -1 and last_brace != -1 and last_brace > first_brace:
                clean = clean[first_brace : last_brace + 1]

            return json.loads(clean.strip())
        except Exception:
            return {"action": "call_tool", "tool_name": "hybrid_search", "thought": text[:200]}

    def _get_tool_title(self, tool_name: str) -> str:
        titles = {
            "retrieve_context": "Governed Context Engine",
            "get_governed_context": "Governed Context Engine",
            "context_engine": "Governed Context Engine",
            "hybrid_search": "Unified Vector & Neo4j Graph Search",
            "vector_search": "ChromaDB Semantic Vector Search",
            "get_symbol_details": "Neo4j Symbol & Call Graph Analysis",
            "get_file_dependencies": "Neo4j File Dependency Graph Traversal",
            "get_file_content": "Fetch Repository File Content",
            "get_blast_radius": "Neo4j Blast Radius Ripple Analysis",
            "get_repo_structure": "Neo4j Repository File Hierarchy",
            "search_symbols": "Neo4j Fuzzy Symbol Search",
        }
        return titles.get(tool_name, tool_name.replace("_", " ").title())

    def _extract_summary_and_citations(
        self, tool_name: str, parsed_raw: Dict[str, Any], start_citation_id: int
    ) -> tuple[str, List[Dict[str, Any]]]:
        citations = []
        c_id = start_citation_id

        if tool_name in ("retrieve_context", "get_governed_context", "context_engine"):
            items = parsed_raw.get("items", [])
            for itm in items:
                src = itm.get("source", {}) if isinstance(itm, dict) else {}
                meta = itm.get("metadata", {}) if isinstance(itm, dict) else {}
                content = itm.get("content", "") if isinstance(itm, dict) else ""
                file_path = src.get("file_path") or meta.get("file_path") or itm.get("title", "repository")
                symbol = meta.get("symbol") or meta.get("name") or src.get("entity_uid")
                start_l = src.get("start_line")
                end_l = src.get("end_line")
                lines_str = f"{start_l}-{end_l}" if start_l and end_l else meta.get("line_range")
                score = itm.get("relevance_score", 0.0) if isinstance(itm, dict) else 0.0
                citations.append(
                    {
                        "id": c_id,
                        "file_path": file_path,
                        "symbol": symbol,
                        "lines": lines_str,
                        "snippet": content[:300] + ("..." if len(content) > 300 else ""),
                        "source_type": src.get("kind", "graph"),
                        "distance": round(1.0 - float(score), 4) if score else None,
                    }
                )
                c_id += 1
            return f"Retrieved {len(items)} governed item(s) across graph, vector, and source.", citations

        elif tool_name == "vector_search":
            hits = parsed_raw.get("results", [])
            for h in hits:
                meta = h.get("metadata", {})
                text = h.get("text", "")
                citations.append(
                    {
                        "id": c_id,
                        "file_path": meta.get("file_path", "codebase"),
                        "symbol": meta.get("symbol_name") or meta.get("name"),
                        "lines": f"{meta.get('start_line', '')}-{meta.get('end_line', '')}"
                        if meta.get("start_line")
                        else None,
                        "snippet": text[:300] + ("..." if len(text) > 300 else ""),
                        "source_type": "vector",
                    }
                )
                c_id += 1
            return f"Retrieved {len(hits)} semantic code passage(s) from ChromaDB.", citations

        elif tool_name == "get_file_content":
            f_path = parsed_raw.get("file_path", "file")
            content = parsed_raw.get("content", "")
            lines_cnt = parsed_raw.get("lines_count", 0)
            source = parsed_raw.get("source", "repository")
            if content and lines_cnt > 0:
                citations.append(
                    {
                        "id": c_id,
                        "file_path": f_path,
                        "symbol": None,
                        "lines": f"1-{lines_cnt}",
                        "snippet": content[:350] + ("..." if len(content) > 350 else ""),
                        "source_type": "repository",
                    }
                )
                return f"Fetched {lines_cnt} line(s) of '{f_path}' from repository ({source}).", citations
            else:
                return f"File '{f_path}' could not be retrieved from repository.", citations

        elif tool_name == "hybrid_search":
            vec_hits = parsed_raw.get("vector_hits", [])
            g_hits = parsed_raw.get("graph_hits", [])
            for g in g_hits:
                if isinstance(g, dict):
                    citations.append(
                        {
                            "id": c_id,
                            "file_path": g.get("file_path", g.get("name", "knowledge-graph")),
                            "symbol": g.get("name") or g.get("qualified_name"),
                            "lines": f"{g.get('start_line', '')}-{g.get('end_line', '')}"
                            if g.get("start_line")
                            else None,
                            "snippet": f"Neo4j Symbol: {g.get('name')}\nDocstring: {g.get('docstring', 'None')}",
                            "source_type": "graph",
                        }
                    )
                    c_id += 1
            return f"Retrieved {len(vec_hits)} vector hit(s) and {len(g_hits)} Neo4j graph symbol hit(s).", citations

        elif tool_name == "get_symbol_details":
            callers = len(parsed_raw.get("callers", []))
            callees = len(parsed_raw.get("callees", []))
            return f"Analyzed symbol: {callers} caller(s), {callees} callee(s) in Neo4j graph.", citations

        elif tool_name == "get_file_dependencies":
            imp_by = len(parsed_raw.get("imported_by_files", []))
            imp_files = len(parsed_raw.get("imports_files", []))
            pkgs = len(parsed_raw.get("external_packages", []))
            return (
                f"Imported by {imp_by} file(s); imports {imp_files} local file(s) and {pkgs} external package(s).",
                citations,
            )

        elif tool_name == "get_blast_radius":
            risk = parsed_raw.get("risk_score", 0.0)
            aff = parsed_raw.get("total_affected", 0)
            return f"Calculated ripple effect risk score: {risk}. Total downstream affected symbols: {aff}.", citations

        elif tool_name == "get_repo_structure":
            files_list = parsed_raw.get("files", [])
            key_files = [
                f
                for f in files_list
                if any(
                    k in f.get("file_path", "").lower() for k in ["readme", "package.json", "app.", "index.", "main."]
                )
            ]
            for kf in key_files[:4] if key_files else files_list[:3]:
                syms_summary = ", ".join([s.get("name", "") for s in kf.get("symbols", []) if s.get("name")][:5])
                citations.append(
                    {
                        "id": c_id,
                        "file_path": kf.get("file_path", "structure"),
                        "symbol": None,
                        "lines": None,
                        "snippet": f"Repository File: {kf.get('file_path')} ({kf.get('language') or 'text'})"
                        + (f" - Symbols: {syms_summary}" if syms_summary else ""),
                        "source_type": "graph",
                    }
                )
                c_id += 1
            return f"Retrieved hierarchy for {len(files_list)} file(s) in repository.", citations

        else:
            return f"Executed {tool_name} tool call successfully.", citations
