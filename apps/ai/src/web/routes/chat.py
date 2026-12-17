from fastapi import APIRouter
from fastapi.responses import StreamingResponse
from src.agents.agent_loop import AutonomousAgentLoop
from src.agents.llm_client import DualLLMClient
from src.web.deps import get_shared_graph_client, get_shared_vector_client
from src.web.schemas import ChatRequest, ChatResponse, Citation, ToolStep

router = APIRouter(tags=["chat"])


@router.post("/api/chat/stream")
async def agent_chat_stream(req: ChatRequest):
    """
    Autonomous ReAct Agentic RAG Streaming Endpoint (SSE):
    1. Agent runs iterative ReAct reasoning loop.
    2. Streams thoughts, tool calls, tool responses, answer text deltas, and citations.
    """
    graph_client = await get_shared_graph_client()
    vector_client = get_shared_vector_client()
    llm_client = DualLLMClient()
    agent_loop = AutonomousAgentLoop(llm_client=llm_client)

    history_payload = (
        [{"role": m.role, "content": m.content} for m in req.history]
        if req.history
        else None
    )

    async def event_generator():
        async for event in agent_loop.run_stream(
            user_query=req.message,
            repo_id=req.repo_id,
            branch=req.branch or "main",
            graph_client=graph_client,
            vector_client=vector_client,
            history=history_payload,
            root_directory=req.root_directory,
            project_id=req.project_id,
        ):
            yield event

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/api/chat", response_model=ChatResponse)
async def agent_chat_query(req: ChatRequest):
    """
    Autonomous Agentic RAG Endpoint backed by the unified AutonomousAgentLoop
    and ContextEngine retrieval pipeline.
    """
    graph_client = await get_shared_graph_client()
    vector_client = get_shared_vector_client()
    llm_client = DualLLMClient()
    agent_loop = AutonomousAgentLoop(llm_client=llm_client)

    history_payload = (
        [{"role": m.role, "content": m.content} for m in req.history]
        if req.history
        else None
    )
    branch = req.branch or "main"

    result = await agent_loop.run(
        user_query=req.message,
        repo_id=req.repo_id,
        branch=branch,
        graph_client=graph_client,
        vector_client=vector_client,
        history=history_payload,
        root_directory=req.root_directory,
        project_id=req.project_id,
    )

    citations = [Citation(**c) for c in result.get("citations", [])]
    tool_steps = [ToolStep(**s) for s in result.get("tool_steps", [])]

    return ChatResponse(
        answer=result.get("answer", ""),
        citations=citations,
        tool_steps=tool_steps,
        repo_id=req.repo_id,
        branch=branch,
        total_latency_ms=result.get("total_latency_ms", 0.0),
    )
