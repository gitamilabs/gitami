import { create } from "zustand";
import { Citation, ToolStep, SSEEvent, AIServiceConfig } from "../lib/types";
import { aiApi } from "../lib/api";

export interface ReasoningItem {
  id: string;
  type: "thought" | "tool";
  text?: string;
  toolStep?: ToolStep;
  status?: "running" | "completed" | "failed";
  latencyMs?: number;
  stepIndex?: number;
}

export interface DisplayMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  toolSteps?: ToolStep[];
  citations?: Citation[];
  thoughts?: string[];
  reasoningTimeline?: ReasoningItem[];
  latencyMs?: number;
  isStreaming?: boolean;
}

export interface ChatThread {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  projectId?: string;
  repoId: string;
  branch: string;
  rootDirectory?: string | null;
  messages: DisplayMessage[];
}

const DEFAULT_WELCOME_MESSAGE: DisplayMessage = {
  id: "welcome-msg",
  role: "assistant",
  content:
    "Hello! I am your **GitAmi Codebase Intelligence Assistant**. I can trace functions across repositories, run AST call graph traversals in Neo4j, calculate ripple blast radius, and retrieve semantic vector passages. What would you like to explore?",
  timestamp: new Date().toISOString(),
};

interface ChatState {
  currentProjectId: string | null;
  selectedRepo: string;
  selectedBranch: string;
  rootDirectory: string | null;
  threads: ChatThread[];
  activeThreadId: string | null;
  messages: DisplayMessage[];
  isStreaming: boolean;
  streamingMessageId: string | null;
  activeThoughts: string[];
  activeToolSteps: ToolStep[];
  activeReasoningTimeline: ReasoningItem[];
  activeCitations: Citation[];
  activeAnswerDelta: string;
  currentLatency: number;
  error: string | null;
  abortController: AbortController | null;
  aiConfig: AIServiceConfig | null;

  initProject: (
    projectId: string,
    defaultRepo?: string,
    defaultBranch?: string,
    defaultRootDir?: string | null
  ) => void;
  createNewThread: () => void;
  switchThread: (threadId: string) => void;
  deleteThread: (threadId: string) => void;
  setSelectedRepo: (repo: string) => void;
  setSelectedBranch: (branch: string) => void;
  setRootDirectory: (rootDir: string | null) => void;
  clearMessages: () => void;
  sendMessage: (text: string) => Promise<void>;
  addAssistantMessage: (content: string) => void;
  stopStreaming: () => void;
  fetchAIConfig: () => Promise<void>;
}

function getStoredThreads(projectId: string): ChatThread[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(`gitami_chat_threads_${projectId}`);
    return raw ? (JSON.parse(raw) as ChatThread[]) : [];
  } catch {
    return [];
  }
}

let activeStreamCleanup: (() => void) | null = null;

const INITIAL_STREAMING_STATE = {
  isStreaming: false,
  streamingMessageId: null as string | null,
  activeThoughts: [] as string[],
  activeToolSteps: [] as ToolStep[],
  activeReasoningTimeline: [] as ReasoningItem[],
  activeCitations: [] as Citation[],
  activeAnswerDelta: "",
  currentLatency: 0,
  abortController: null as AbortController | null,
};

const MAX_PERSISTED_THREADS = 20;
const MAX_PERSISTED_MESSAGES = 40;

function stripToolStepRawOutput(step: ToolStep): ToolStep {
  return {
    ...step,
    raw_output: undefined,
  };
}

export function sanitizeThreadsForStorage(threads: ChatThread[]): ChatThread[] {
  return threads.slice(0, MAX_PERSISTED_THREADS).map((thread) => ({
    ...thread,
    messages: (thread.messages || []).slice(-MAX_PERSISTED_MESSAGES).map((msg) => ({
      ...msg,
      toolSteps: msg.toolSteps?.map(stripToolStepRawOutput),
      reasoningTimeline: msg.reasoningTimeline?.map((item) =>
        item.toolStep
          ? { ...item, toolStep: stripToolStepRawOutput(item.toolStep) }
          : item
      ),
    })),
  }));
}

function persistThreads(projectId: string, threads: ChatThread[]) {
  if (typeof window === "undefined" || !projectId) return;
  try {
    const sanitized = sanitizeThreadsForStorage(threads);
    localStorage.setItem(`gitami_chat_threads_${projectId}`, JSON.stringify(sanitized));
  } catch (err) {
    console.warn("Failed to persist chat threads to localStorage:", err);
  }
}

export const useChatStore = create<ChatState>((set, get) => ({
  currentProjectId: null,
  selectedRepo: "",
  selectedBranch: "main",
  rootDirectory: null,
  threads: [],
  activeThreadId: null,
  messages: [DEFAULT_WELCOME_MESSAGE],
  ...INITIAL_STREAMING_STATE,
  error: null,
  aiConfig: null,

  initProject: (
    projectId: string,
    defaultRepo = "",
    defaultBranch = "main",
    defaultRootDir = null
  ) => {
    const prevProj = get().currentProjectId;
    if (prevProj === projectId && get().threads.length > 0) {
      if (defaultRepo && !get().selectedRepo) {
        set({ selectedRepo: defaultRepo, selectedBranch: defaultBranch, rootDirectory: defaultRootDir });
      }
      return;
    }

    const stored = getStoredThreads(projectId);
    const active = stored[0];
    if (active) {
      set({
        currentProjectId: projectId,
        threads: stored,
        activeThreadId: active.id,
        messages: active.messages && active.messages.length > 0 ? active.messages : [DEFAULT_WELCOME_MESSAGE],
        selectedRepo: active.repoId || defaultRepo,
        selectedBranch: active.branch || defaultBranch,
        rootDirectory: active.rootDirectory ?? defaultRootDir,
      });
    } else {
      const initialThreadId = `thread-${Date.now()}`;
      const initialThread: ChatThread = {
        id: initialThreadId,
        title: "New Chat",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        projectId,
        repoId: defaultRepo,
        branch: defaultBranch,
        rootDirectory: defaultRootDir,
        messages: [DEFAULT_WELCOME_MESSAGE],
      };
      persistThreads(projectId, [initialThread]);
      set({
        currentProjectId: projectId,
        threads: [initialThread],
        activeThreadId: initialThreadId,
        messages: [DEFAULT_WELCOME_MESSAGE],
        selectedRepo: defaultRepo,
        selectedBranch: defaultBranch,
        rootDirectory: defaultRootDir,
      });
    }
  },

  createNewThread: () => {
    if (get().isStreaming || get().abortController || activeStreamCleanup) {
      get().stopStreaming();
    }
    const { currentProjectId, selectedRepo, selectedBranch, rootDirectory, threads } = get();
    const newId = `thread-${Date.now()}`;
    const newThread: ChatThread = {
      id: newId,
      title: "New Chat",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      projectId: currentProjectId || "default",
      repoId: selectedRepo,
      branch: selectedBranch,
      rootDirectory,
      messages: [DEFAULT_WELCOME_MESSAGE],
    };
    const updated = [newThread, ...threads];
    if (currentProjectId) {
      persistThreads(currentProjectId, updated);
    }
    set({
      threads: updated,
      activeThreadId: newId,
      messages: [DEFAULT_WELCOME_MESSAGE],
      ...INITIAL_STREAMING_STATE,
      error: null,
    });
  },

  switchThread: (threadId: string) => {
    if (threadId === get().activeThreadId) return;
    if (get().isStreaming || get().abortController || activeStreamCleanup) {
      get().stopStreaming();
    }
    const { threads } = get();
    const target = threads.find((t) => t.id === threadId);
    if (target) {
      set({
        activeThreadId: target.id,
        messages: target.messages && target.messages.length > 0 ? target.messages : [DEFAULT_WELCOME_MESSAGE],
        selectedRepo: target.repoId || get().selectedRepo,
        selectedBranch: target.branch || get().selectedBranch,
        rootDirectory: target.rootDirectory ?? get().rootDirectory,
        ...INITIAL_STREAMING_STATE,
        error: null,
      });
    }
  },

  deleteThread: (threadId: string) => {
    const { threads, activeThreadId, currentProjectId } = get();
    const updated = threads.filter((t) => t.id !== threadId);
    if (currentProjectId) {
      persistThreads(currentProjectId, updated);
    }
    if (activeThreadId === threadId) {
      const next = updated[0];
      if (next) {
        set({
          threads: updated,
          activeThreadId: next.id,
          messages: next.messages,
        });
      } else {
        get().createNewThread();
      }
    } else {
      set({ threads: updated });
    }
  },

  fetchAIConfig: async () => {
    try {
      const cfg = await aiApi.getConfig();
      set({ aiConfig: cfg });
    } catch (e) {
      console.warn("Could not fetch AI service config:", e);
    }
  },

  setSelectedRepo: (repo: string) => {
    set({ selectedRepo: repo });
    const { activeThreadId, threads, currentProjectId } = get();
    if (activeThreadId && currentProjectId) {
      const updated = threads.map((t) =>
        t.id === activeThreadId ? { ...t, repoId: repo } : t
      );
      set({ threads: updated });
      persistThreads(currentProjectId, updated);
    }
  },

  setSelectedBranch: (branch: string) => {
    set({ selectedBranch: branch });
    const { activeThreadId, threads, currentProjectId } = get();
    if (activeThreadId && currentProjectId) {
      const updated = threads.map((t) =>
        t.id === activeThreadId ? { ...t, branch } : t
      );
      set({ threads: updated });
      persistThreads(currentProjectId, updated);
    }
  },

  setRootDirectory: (rootDir: string | null) => {
    set({ rootDirectory: rootDir });
    const { activeThreadId, threads, currentProjectId } = get();
    if (activeThreadId && currentProjectId) {
      const updated = threads.map((t) =>
        t.id === activeThreadId ? { ...t, rootDirectory: rootDir } : t
      );
      set({ threads: updated });
      persistThreads(currentProjectId, updated);
    }
  },

  clearMessages: () => {
    const { activeThreadId, threads, currentProjectId } = get();
    const updatedMessages = [DEFAULT_WELCOME_MESSAGE];
    set({
      messages: updatedMessages,
      ...INITIAL_STREAMING_STATE,
      error: null,
    });
    if (activeThreadId && currentProjectId) {
      const updated = threads.map((t) =>
        t.id === activeThreadId ? { ...t, messages: updatedMessages, title: "New Chat" } : t
      );
      set({ threads: updated });
      persistThreads(currentProjectId, updated);
    }
  },

  addAssistantMessage: (content: string) => {
    const newMsg: DisplayMessage = {
      id: `assistant-${Date.now()}`,
      role: "assistant",
      content,
      timestamp: new Date().toISOString(),
      isStreaming: false,
    };
    const updated = [...get().messages, newMsg];
    set({ messages: updated });
    const { activeThreadId, threads, currentProjectId } = get();
    if (activeThreadId && currentProjectId) {
      const updatedThreads = threads.map((t) =>
        t.id === activeThreadId ? { ...t, messages: updated, updatedAt: new Date().toISOString() } : t
      );
      set({ threads: updatedThreads });
      persistThreads(currentProjectId, updatedThreads);
    }
  },

  stopStreaming: () => {
    const { abortController } = get();
    if (abortController) {
      abortController.abort();
    }
    if (activeStreamCleanup) {
      activeStreamCleanup();
      activeStreamCleanup = null;
    } else {
      set({ isStreaming: false, abortController: null, streamingMessageId: null });
    }
  },

  sendMessage: async (text: string) => {
    const {
      selectedRepo,
      selectedBranch,
      rootDirectory,
      messages,
      isStreaming,
      activeThreadId,
      threads,
      currentProjectId,
    } = get();

    if (!text.trim() || isStreaming) return;
    if (!selectedRepo) {
      set({ error: "Please select a connected repository to begin querying." });
      return;
    }

    const userMessage: DisplayMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: text,
      timestamp: new Date().toISOString(),
    };

    const assistantPlaceholderId = `assistant-${Date.now()}`;
    const controller = new AbortController();
    const updatedMessages = [...messages, userMessage];

    // Determine thread title if this is the first user message
    let threadTitle = threads.find((t) => t.id === activeThreadId)?.title;
    if (!threadTitle || threadTitle === "New Chat") {
      threadTitle = text.slice(0, 42).trim() + (text.length > 42 ? "…" : "");
    }

    set({
      messages: updatedMessages,
      ...INITIAL_STREAMING_STATE,
      isStreaming: true,
      streamingMessageId: assistantPlaceholderId,
      error: null,
      abortController: controller,
    });

    const historyPayload = messages
      .filter((m) => m.content.trim() !== "" && m.id !== "welcome-msg")
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    let answerAccumulator = "";
    let pendingDelta = "";
    let scheduledFlushId: number | null = null;
    let scheduledViaTimeout = false;
    let finalized = false;

    const thoughtsAccumulator: string[] = [];
    const toolStepsAccumulator: ToolStep[] = [];
    const reasoningTimelineAccumulator: ReasoningItem[] = [];
    let citationsAccumulator: Citation[] = [];
    let latencyAccumulator = 0;

    const cancelScheduledFlush = () => {
      if (scheduledFlushId === null) return;
      if (!scheduledViaTimeout && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(scheduledFlushId);
      } else {
        globalThis.clearTimeout(scheduledFlushId);
      }
      scheduledFlushId = null;
    };

    const flushDelta = (updateStore: boolean) => {
      if (!pendingDelta) return;
      answerAccumulator += pendingDelta;
      pendingDelta = "";
      if (updateStore) {
        set({ activeAnswerDelta: answerAccumulator });
      }
    };

    const scheduleFlush = () => {
      if (scheduledFlushId !== null) return;
      if (typeof globalThis.requestAnimationFrame === "function") {
        scheduledViaTimeout = false;
        scheduledFlushId = globalThis.requestAnimationFrame(() => {
          scheduledFlushId = null;
          flushDelta(true);
        });
      } else {
        scheduledViaTimeout = true;
        scheduledFlushId = globalThis.setTimeout(() => {
          scheduledFlushId = null;
          flushDelta(true);
        }, 16) as unknown as number;
      }
    };

    const syncThreadMessages = (msgs: DisplayMessage[]) => {
      if (activeThreadId && currentProjectId) {
        const updatedThreads = get().threads.map((t) =>
          t.id === activeThreadId
            ? {
                ...t,
                title: threadTitle || t.title,
                messages: msgs,
                updatedAt: new Date().toISOString(),
              }
            : t
        );
        set({ threads: updatedThreads });
        persistThreads(currentProjectId, updatedThreads);
      }
    };

    const finalizeStream = (options: {
      resolveContent: () => string;
      error?: string | null;
    }) => {
      if (finalized) return;
      finalized = true;
      activeStreamCleanup = null;

      cancelScheduledFlush();
      flushDelta(false);

      const finalAssistantMsg: DisplayMessage = {
        id: assistantPlaceholderId,
        role: "assistant",
        content: options.resolveContent(),
        timestamp: new Date().toISOString(),
        thoughts: [...thoughtsAccumulator],
        toolSteps: [...toolStepsAccumulator],
        reasoningTimeline: [...reasoningTimelineAccumulator],
        citations: [...citationsAccumulator],
        latencyMs: latencyAccumulator,
        isStreaming: false,
      };

      const finalMsgs = [...get().messages, finalAssistantMsg];
      set({
        ...INITIAL_STREAMING_STATE,
        ...(options.error !== undefined ? { error: options.error } : {}),
        messages: finalMsgs,
      });

      syncThreadMessages(finalMsgs);
    };

    activeStreamCleanup = () => {
      finalizeStream({
        resolveContent: () => answerAccumulator || "Generation stopped.",
      });
    };

    const handleEvent = (event: SSEEvent) => {
      switch (event.type) {
        case "thought": {
          thoughtsAccumulator.push(event.content);
          reasoningTimelineAccumulator.push({
            id: `thought-${thoughtsAccumulator.length}-${Date.now()}`,
            type: "thought",
            text: event.content,
            stepIndex: event.step_index,
          });
          set({
            activeThoughts: [...thoughtsAccumulator],
            activeReasoningTimeline: [...reasoningTimelineAccumulator],
          });
          break;
        }

        case "tool_start": {
          const newStep: ToolStep = {
            id: event.step_id,
            tool_name: event.tool_name,
            title: event.title,
            status: "running",
            latency_ms: 0,
            args: event.args || {},
            summary: "Executing query...",
            raw_output: {},
            step_index: event.step_index,
          };
          const existingIdx = toolStepsAccumulator.findIndex((s) => s.id === event.step_id);
          if (existingIdx >= 0) {
            toolStepsAccumulator[existingIdx] = newStep;
          } else {
            toolStepsAccumulator.push(newStep);
          }

          const existingTimelineIdx = reasoningTimelineAccumulator.findIndex(
            (item) => item.type === "tool" && item.id === event.step_id
          );
          if (existingTimelineIdx >= 0) {
            reasoningTimelineAccumulator[existingTimelineIdx] = {
              id: event.step_id,
              type: "tool",
              toolStep: newStep,
              status: "running",
              stepIndex: event.step_index,
            };
          } else {
            reasoningTimelineAccumulator.push({
              id: event.step_id,
              type: "tool",
              toolStep: newStep,
              status: "running",
              stepIndex: event.step_index,
            });
          }
          set({
            activeToolSteps: [...toolStepsAccumulator],
            activeReasoningTimeline: [...reasoningTimelineAccumulator],
          });
          break;
        }

        case "tool_end": {
          const completedStep: ToolStep = {
            id: event.step_id,
            tool_name: event.tool_name,
            title: event.title,
            status: event.status || "completed",
            latency_ms: event.latency_ms,
            args: event.args || {},
            summary: event.summary,
            raw_output: event.raw_output,
            step_index: event.step_index,
          };
          const existingIdx = toolStepsAccumulator.findIndex((s) => s.id === event.step_id);
          if (existingIdx >= 0) {
            toolStepsAccumulator[existingIdx] = completedStep;
          } else {
            toolStepsAccumulator.push(completedStep);
          }

          const existingTimelineIdx = reasoningTimelineAccumulator.findIndex(
            (item) => item.type === "tool" && item.id === event.step_id
          );
          const existingTimelineItem =
            existingTimelineIdx >= 0
              ? reasoningTimelineAccumulator[existingTimelineIdx]
              : undefined;
          if (existingTimelineItem) {
            reasoningTimelineAccumulator[existingTimelineIdx] = {
              ...existingTimelineItem,
              toolStep: completedStep,
              status: completedStep.status,
              latencyMs: completedStep.latency_ms,
            };
          } else {
            reasoningTimelineAccumulator.push({
              id: event.step_id,
              type: "tool",
              toolStep: completedStep,
              status: completedStep.status,
              latencyMs: completedStep.latency_ms,
              stepIndex: event.step_index,
            });
          }
          set({
            activeToolSteps: [...toolStepsAccumulator],
            activeReasoningTimeline: [...reasoningTimelineAccumulator],
          });
          break;
        }

        case "answer_delta": {
          pendingDelta += event.delta;
          scheduleFlush();
          break;
        }

        case "citations": {
          citationsAccumulator = [...citationsAccumulator, ...event.citations];
          set({ activeCitations: [...citationsAccumulator] });
          break;
        }

        case "done": {
          cancelScheduledFlush();
          flushDelta(true);
          latencyAccumulator = event.total_latency_ms;
          set({ currentLatency: latencyAccumulator });
          break;
        }

        case "error": {
          finalizeStream({
            resolveContent: () =>
              answerAccumulator ||
              `⚠️ Request encountered an error: ${event.message}`,
            error: event.message,
          });
          break;
        }
      }
    };

    const handleError = (err: Error) => {
      console.error("Streaming error:", err);
      finalizeStream({
        resolveContent: () =>
          answerAccumulator ||
          `⚠️ Request encountered an error: ${err.message}. Please verify the AI Service connection.`,
        error: err.message,
      });
    };

    const handleComplete = () => {
      finalizeStream({
        resolveContent: () =>
          answerAccumulator || "I have analyzed the codebase and completed the query.",
      });
    };

    await aiApi.streamChat(
      {
        repo_id: selectedRepo,
        branch: selectedBranch,
        root_directory: rootDirectory,
        message: text,
        history: historyPayload,
      },
      handleEvent,
      handleError,
      handleComplete,
      controller.signal
    );
  },
}));
