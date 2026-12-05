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
 *
 * Search reads the same bounded page with a typed query and owns the list
 * through a separate list generation: a newer search, or a load, supersedes
 * the list without touching the selected thread or its messages, so typing
 * never cancels a message read and a refresh still wins over a stale answer.
 * Rows and the typed query stay on screen while a search loads, and a failed
 * search keeps the rows and reports its stable code on the list pane.
 *
 * The selected thread is carried as both its id and its summary. The list can
 * be filtered to rows that no longer contain the open session (a search only
 * changes the list), so the reading pane and the thread retry read the
 * summary, never a lookup in the filtered rows: a load publishes the chosen
 * summary (first or preserved), a selection publishes the row's summary, and
 * re-selecting the open session keeps the summary it already has so the
 * retry still targets the thread that is on screen.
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
  query: string;
  sessionsLoading: boolean;
  activeSessionId: string | null;
  /**
   * The open session's summary. Kept beside the id so the thread survives a
   * filtered list that no longer contains its row (search changes only the
   * list). `null` means the reading pane is neutral.
   */
  activeSession: WechatSessionSummary | null;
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
  search(query: string): Promise<void>;
  selectSession(sessionId: string): Promise<void>;
  refresh(): Promise<void>;
  dispose(): void;
};

export function createConversationsController(api: WechatDataApi): ConversationsController {
  let state: ConversationsState = {
    sessions: [],
    query: "",
    // The first frame renders before the mount load runs; starting in the
    // loading state avoids flashing the empty state at the user.
    sessionsLoading: true,
    activeSessionId: null,
    activeSession: null,
    messages: [],
    messagesLoading: false,
    coverage: null,
    sessionsErrorCode: null,
    messagesErrorCode: null,
  };
  let generation = 0;
  let listGeneration = 0;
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
    // The list has its own generation: a search started while this load is in
    // flight owns the list from that moment on.
    const listToken = ++listGeneration;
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
        if (listToken !== listGeneration) return;
        publish({
          sessionsLoading: false,
          sessionsErrorCode: status.errorCode ?? "WECHAT_NOT_CONNECTED",
        });
        return;
      }
      const page = await api.sessions({ limit: 50 });
      if (disposed || token !== generation) return;
      // A search started while the page was pending owns the list now: this
      // load must not publish its page or open a thread from it.
      if (listToken !== listGeneration) return;
      // A refresh keeps the reading position: the selected session survives
      // when the new page still has it, and only a vanished selection falls
      // back to the first row (or none).
      const next =
        page.sessions.find((session) => session.id === state.activeSessionId) ??
        page.sessions[0] ??
        null;
      publish({
        sessions: page.sessions,
        query: "",
        sessionsLoading: false,
        coverage: page.coverage ?? null,
        activeSessionId: next?.id ?? null,
        // The summary travels with the id, so a preserved selection re-reads
        // the new page's row (a search may have removed it from the list) and
        // a vanished selection clears the reading pane with the thread.
        activeSession: next,
        // With no sessions nothing is selected any more, so the previous
        // thread and its loading flag must not survive on screen.
        ...(next === null ? { messages: [], messagesLoading: false } : {}),
      });
      if (next) await loadMessages(next.id, token);
    } catch (error) {
      if (disposed || token !== generation) return;
      if (listToken !== listGeneration) return;
      publish({
        sessionsLoading: false,
        sessionsErrorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
      });
    }
  };
  const search = async (query: string) => {
    const token = ++listGeneration;
    // The rows stay while the new page loads; the previous list failure
    // belongs to the superseded read. Only the list fields change: search
    // never moves the selected thread or cancels its message read.
    publish({ sessionsLoading: true, sessionsErrorCode: null, query });
    try {
      const page = await api.sessions({ query, limit: 50 });
      if (disposed || token !== listGeneration) return;
      publish({
        sessions: page.sessions,
        sessionsLoading: false,
        coverage: page.coverage ?? state.coverage,
      });
    } catch (error) {
      if (disposed || token !== listGeneration) return;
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
    // The summary follows the id. A row selection reads it from the list; the
    // thread retry re-selects the open session, which a filtered list may no
    // longer hold, so the current summary survives when the ids match.
    const summary =
      state.sessions.find((session) => session.id === sessionId) ??
      (state.activeSession?.id === sessionId ? state.activeSession : null);
    publish({ activeSession: summary });
    await loadMessages(sessionId, token);
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    load,
    search,
    selectSession,
    refresh: load,
    dispose() {
      disposed = true;
      listeners.clear();
      generation += 1;
    },
  };
}
