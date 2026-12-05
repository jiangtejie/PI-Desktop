/**
 * Framework-free state for the Conversations workbench.
 *
 * The controller owns one read-only view of the WeChat conversation list and
 * the selected thread. Every load goes through the typed data API: the connect
 * edge first, then the bounded session page, then the bounded message page for
 * the active session — a load keeps the selected session when the new page
 * still contains it and falls back to the first one otherwise, so a list
 * refresh never moves the reading position back to the top row. A generation
 * counter makes every in-flight answer stale the moment a newer load or
 * selection starts, so a slow earlier request can never overwrite a later one,
 * and a disposed controller never publishes again. Superseded work also loses
 * its loading flags: the newer load or selection publishes the cleared flags
 * itself, because the stale answer that would have cleared them is dropped.
 *
 * The initial snapshot starts in the list's loading state, so the workbench's
 * first frame is the loading row instead of a flash of "No conversations yet"
 * before the mount load runs.
 *
 * Each pane owns its failure: connect and session failures stay in
 * `sessionsErrorCode`, message failures stay in `messagesErrorCode`, so a
 * failed thread never paints as a failed list (and vice versa). A load start
 * clears both, and a message read start clears its own field, so a retry
 * cannot inherit the previous failure.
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
  sessionsErrorCode: string | null;
  messagesErrorCode: string | null;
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
    // The first frame renders before the mount load runs; starting in the
    // loading state avoids flashing the empty state at the user.
    sessionsLoading: true,
    activeSessionId: null,
    messages: [],
    messagesLoading: false,
    coverage: null,
    sessionsErrorCode: null,
    messagesErrorCode: null,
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
    publish({
      messagesLoading: true,
      activeSessionId: sessionId,
      messages: [],
      messagesErrorCode: null,
    });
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
        messagesErrorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
      });
    }
  };
  const load = async () => {
    // A remount after a disposed one reuses the same controller; the page's
    // effect calls `load` again, so a dispose must not be terminal.
    disposed = false;
    const token = ++generation;
    // Starting a load supersedes every pending read, and their loading flags
    // would otherwise stay raised forever: the superseded answers fail the
    // generation check and never publish again. Both panes' failures belong to
    // the superseded reads, so the load start clears them together.
    publish({
      sessionsLoading: true,
      messagesLoading: false,
      sessionsErrorCode: null,
      messagesErrorCode: null,
    });
    try {
      const status = await api.ensureConnected();
      if (disposed || token !== generation) return;
      if (status.state !== "connected") {
        publish({
          sessionsLoading: false,
          sessionsErrorCode: status.errorCode ?? "WECHAT_NOT_CONNECTED",
        });
        return;
      }
      const page = await api.sessions({ limit: 50 });
      if (disposed || token !== generation) return;
      // A refresh keeps the reading position: the selected session survives
      // when the new page still has it, and only a vanished selection falls
      // back to the first row (or none).
      const next =
        page.sessions.find((session) => session.id === state.activeSessionId) ??
        page.sessions[0] ??
        null;
      publish({
        sessions: page.sessions,
        sessionsLoading: false,
        coverage: page.coverage ?? null,
        activeSessionId: next?.id ?? null,
        // With no sessions nothing is selected any more, so the previous
        // thread and its loading flag must not survive on screen.
        ...(next === null ? { messages: [], messagesLoading: false } : {}),
      });
      if (next) await loadMessages(next.id, token);
    } catch (error) {
      if (disposed || token !== generation) return;
      publish({
        sessionsLoading: false,
        sessionsErrorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
      });
    }
  };
  const selectSession = async (sessionId: string) => {
    const token = ++generation;
    // Selecting during a pending load ends that load's list spinner here; the
    // late answer is stale and can never clear it itself.
    if (state.sessionsLoading) publish({ sessionsLoading: false });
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
