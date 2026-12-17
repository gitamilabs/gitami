import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { apiClient, ApiClientError } from "../lib/api";
import { useAuthStore } from "./authStore";

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;
const originalLocalStorage = globalThis.localStorage;
const originalDocument = globalThis.document;

function createStorageMock() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

function createDocumentMock() {
  const cookieWrites: string[] = [];
  const cookies = new Map<string, string>();
  return {
    cookieWrites,
    cookies,
    get cookie(): string {
      return Array.from(cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
    },
    set cookie(raw: string) {
      cookieWrites.push(raw);
      const [pair] = raw.split(";");
      if (!pair) return;
      const eqIdx = pair.indexOf("=");
      if (eqIdx === -1) return;
      const name = pair.slice(0, eqIdx).trim();
      const value = pair.slice(eqIdx + 1).trim();
      if (raw.includes("max-age=0") || value === "") {
        cookies.delete(name);
      } else {
        cookies.set(name, value);
      }
    },
  };
}

let storageMock: ReturnType<typeof createStorageMock>;
let documentMock: ReturnType<typeof createDocumentMock>;

const TEST_USER = {
  id: "usr_1",
  username: "octocat",
  name: "Octo Cat",
  email: "octo@gitami.dev",
  avatarUrl: "https://example.com/a.png",
  githubId: "123",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

beforeEach(() => {
  storageMock = createStorageMock();
  documentMock = createDocumentMock();

  (globalThis as Record<string, unknown>).window = {
    location: { href: "http://localhost:3000/" },
    localStorage: storageMock,
  };
  (globalThis as Record<string, unknown>).localStorage = storageMock;
  (globalThis as Record<string, unknown>).document = documentMock;

  useAuthStore.setState({
    token: null,
    user: null,
    isLoading: false,
    isInitialized: false,
    error: null,
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  (globalThis as Record<string, unknown>).window = originalWindow;
  (globalThis as Record<string, unknown>).localStorage = originalLocalStorage;
  (globalThis as Record<string, unknown>).document = originalDocument;
});

describe("useAuthStore", () => {
  it("persists token in localStorage and gitami_token cookie with 7-day max-age and SameSite=Lax", () => {
    useAuthStore.getState().setToken("jwt_valid_token");

    expect(storageMock.getItem("gitami_token")).toBe("jwt_valid_token");
    expect(useAuthStore.getState().token).toBe("jwt_valid_token");
    expect(documentMock.cookieWrites).toContain(
      "gitami_token=jwt_valid_token; path=/; max-age=604800; SameSite=Lax",
    );

    useAuthStore.getState().setToken(null);
    expect(storageMock.getItem("gitami_token")).toBeNull();
    expect(useAuthStore.getState().token).toBeNull();
    expect(documentMock.cookies.has("gitami_token")).toBe(false);
  });

  it("does not bypass /auth/me for mock_ tokens during initialize and clears invalid session on 401", async () => {
    storageMock.setItem("gitami_token", "mock_dev_token");
    documentMock.cookie = "gitami_token=mock_dev_token; path=/; max-age=604800; SameSite=Lax";
    documentMock.cookie = "gitami_team=acme; path=/; max-age=604800; SameSite=Lax";

    const fetchMock = mock(async () => {
      return new Response(
        JSON.stringify({
          success: false,
          error: { code: "UNAUTHORIZED", message: "Invalid token" },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await useAuthStore.getState().initialize();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const state = useAuthStore.getState();
    expect(state.token).toBeNull();
    expect(state.user).toBeNull();
    expect(state.isInitialized).toBe(true);
    expect(state.isLoading).toBe(false);
    expect(storageMock.getItem("gitami_token")).toBeNull();
    expect(documentMock.cookies.has("gitami_token")).toBe(false);
    expect(documentMock.cookies.has("gitami_team")).toBe(false);
  });

  it("initializes session from localStorage when /auth/me succeeds", async () => {
    storageMock.setItem("gitami_token", "jwt_valid_token");

    globalThis.fetch = mock(async () => {
      return new Response(
        JSON.stringify({ success: true, data: { user: TEST_USER } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await useAuthStore.getState().initialize();

    const state = useAuthStore.getState();
    expect(state.token).toBe("jwt_valid_token");
    expect(state.user).toEqual(TEST_USER);
    expect(state.isInitialized).toBe(true);
    expect(state.isLoading).toBe(false);
    expect(state.error).toBeNull();
  });

  it("clears localStorage, cookies, and store state when apiClient triggers 401 onUnauthorized", async () => {
    storageMock.setItem("gitami_token", "jwt_expired");
    storageMock.setItem("sentinel_token", "legacy_token");
    documentMock.cookie = "gitami_token=jwt_expired; path=/; max-age=604800; SameSite=Lax";
    documentMock.cookie = "gitami_team=acme; path=/; max-age=604800; SameSite=Lax";

    useAuthStore.setState({
      token: "jwt_expired",
      user: TEST_USER,
      isInitialized: true,
      isLoading: false,
      error: null,
    });

    globalThis.fetch = mock(async () => {
      return new Response(
        JSON.stringify({
          success: false,
          error: { code: "UNAUTHORIZED", message: "Token expired" },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await expect(apiClient("/teams", { token: "jwt_expired" })).rejects.toThrow(
      ApiClientError,
    );

    const state = useAuthStore.getState();
    expect(state.token).toBeNull();
    expect(state.user).toBeNull();
    expect(state.isInitialized).toBe(true);
    expect(state.isLoading).toBe(false);
    expect(storageMock.getItem("gitami_token")).toBeNull();
    expect(storageMock.getItem("sentinel_token")).toBeNull();
    expect(documentMock.cookies.has("gitami_token")).toBe(false);
    expect(documentMock.cookies.has("gitami_team")).toBe(false);
  });

  it("calls /auth/logout even for mock_-prefixed tokens and clears session", async () => {
    storageMock.setItem("gitami_token", "mock_token");
    documentMock.cookie = "gitami_token=mock_token; path=/; max-age=604800; SameSite=Lax";
    useAuthStore.setState({ token: "mock_token", isInitialized: true });

    const fetchMock = mock(async () => {
      return new Response(JSON.stringify({ success: true, data: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await useAuthStore.getState().logout();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(storageMock.getItem("gitami_token")).toBeNull();
    expect(documentMock.cookies.has("gitami_token")).toBe(false);
    expect(useAuthStore.getState().token).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
  });
});
