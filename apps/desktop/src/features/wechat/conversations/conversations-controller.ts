/**
 * Framework-free state for the Conversations workbench.
 *
 * The controller owns one read-only view of the WeChat conversation list and
 * the selected thread. Every load goes through the typed data API: the connect
 * edge first, then the bounded session page, then the bounded message page for
 * the first (or selected) session. A generation counter makes every in-flight
 * answer stale the moment a newer load or selection starts, so a slow earlier
 * request can never overwrite a later one, and a disposed controller never
 * publishes again.
 */
import type {
  WechatKeyCoverage,
  WechatMessageSummary,
  WechatSessionSummary,
} from "@pi-desktop/shared";
import { readWechatErrorCode } from "../wechat-api";
import type { WechatDataApi } from "../wechat-data-api";

export type ConversationsState = {
  sessions: WechatSessionSummary[];
  sessionsLoading: boolean;
  activeSessionId: string | null;
  messages: WechatMessageSummary[];
  messagesLoading: boolean;
  coverage: WechatKeyCoverage | null;
  errorCode: string | null;
};

export type ConversationsController = {
  subscribe(listener: () => void): () => void;
  getState(): ConversationsState;
  load(): Promise<void>;
  selectSession(sessionId: string): Promise<void>;
  refresh(): Promise<void>;
  dispose(): void;
};

export function createConversationsController(api: WechatDataApi): ConversationsController {
  let state: ConversationsState = {
    sessions: [],
    sessionsLoading: false,
    activeSessionId: null,
    messages: [],
    messagesLoading: false,
    coverage: null,
    errorCode: null,
  };
  let generation = 0;
  let disposed = false;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<ConversationsState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const loadMessages = async (sessionId: string, token: number) => {
    publish({ messagesLoading: true, activeSessionId: sessionId, messages: [], errorCode: null });
    try {
      const page = await api.messages({ sessionId, limit: 100 });
      if (disposed || token !== generation) return;
      publish({
        messages: page.messages,
        coverage: page.coverage ?? state.coverage,
        messagesLoading: false,
      });
    } catch (error) {
      if (disposed || token !== generation) return;
      publish({
        messagesLoading: false,
        messages: [],
        errorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
      });
    }
  };
  const load = async () => {
    // A remount after a disposed one reuses the same controller; the page's
    // effect calls `load` again, so a dispose must not be terminal.
    disposed = false;
    const token = ++generation;
    publish({ sessionsLoading: true, errorCode: null });
    try {
      const status = await api.ensureConnected();
      if (disposed || token !== generation) return;
      if (status.state !== "connected") {
        publish({
          sessionsLoading: false,
          errorCode: status.errorCode ?? "WECHAT_NOT_CONNECTED",
        });
        return;
      }
      const page = await api.sessions({ limit: 50 });
      if (disposed || token !== generation) return;
      const first = page.sessions[0] ?? null;
      publish({
        sessions: page.sessions,
        sessionsLoading: false,
        coverage: page.coverage ?? null,
        activeSessionId: first?.id ?? null,
      });
      if (first) await loadMessages(first.id, token);
    } catch (error) {
      if (disposed || token !== generation) return;
      publish({
        sessionsLoading: false,
        errorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
      });
    }
  };
  const selectSession = async (sessionId: string) => {
    const token = ++generation;
    await loadMessages(sessionId, token);
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    load,
    selectSession,
    refresh: load,
    dispose() {
      disposed = true;
      listeners.clear();
      generation += 1;
    },
  };
}
