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
 * Search owns the list through a separate list generation and runs two reads
 * under it: the session page and, for a non-empty query, the bounded
 * message-body hits from WeChat's FTS index. A newer search, or a load,
 * supersedes both reads without touching the selected thread or its messages,
 * so typing never cancels a message read and a refresh still wins over a
 * stale answer. Rows, retained hits, and the typed query stay on screen while
 * a search loads, and a failed session search keeps the rows and reports its
 * stable code on the list pane. The message search owns its own loading and
 * error fields: an absent index is a non-fatal hint on the messages section,
 * never a list failure, and a failed query clears its hits so no snippet from
 * another query stays on screen. An empty query or a load clears the message
 * fields with the typed query.
 *
 * The selected thread is carried as both its id and its summary. The list can
 * be filtered to rows that no longer contain the open session (a search only
 * changes the list), so the reading pane and the thread retry read the
 * summary, never a lookup in the filtered rows: a load publishes the chosen
 * summary (first or preserved), a selection publishes the row's summary, and
 * re-selecting the open session keeps the summary it already has so the
 * retry still targets the thread that is on screen.
 *
 * A selection only needs the open session's id and title, so it takes a
 * `ConversationsSessionRef`. A message-search hit carries exactly that pair
 * (`sessionId` / `sessionTitle`) but is not a row of the session page, so a
 * hit row passes its ref explicitly and the thread still opens. Resolution
 * order is: the explicit summary, then the row in the current list, then the
 * open summary when its id matches (the thread retry).
 *
 * The thread's latest-message window starts at `MESSAGE_INITIAL_LIMIT` and
 * grows by `MESSAGE_PAGE_STEP` on demand up to `MESSAGE_MAX_LIMIT`, the widest
 * single read the data service serves. An older read retains the rows and the
 * open session, owns `loadingOlder`, and reports failure on its own
 * `olderErrorCode` — the main `messagesErrorCode` stays reserved for initial
 * and selection reads, so an older Retry never repaints the thread alert. A
 * newer load or selection supersedes a pending older read and resets the
 * window; a disposed controller drops it with everything else. History beyond
 * the maximum stays unavailable until true cursor paging lands.
 *
 * `refreshQuiet` is the background poll: it re-reads the current list (same
 * query) and the open thread's current window in place, but it never raises a
 * loading flag, never paints a failure, never resets the query, the selection,
 * or the paging window, and skips focused threads. It yields to any user-
 * initiated read (load, selection, search, older read) and uses the same
 * generation discipline, so a user action always wins over a late poll answer.
 */
import type {
  WechatKeyCoverage,
  WechatMessageSearchHit,
  WechatMessageSummary,
  WechatSessionKind,
  WechatSessionPage,
  WechatSessionSummary,
} from "@pi-desktop/shared";
import { readWechatErrorCode } from "../wechat-api";
import type { WechatDataApi } from "../wechat-data-api";

/**
 * The thread opens on the latest 100 messages and grows its window by one
 * 100-message step per older read. The data service caps a single
 * latest-message read at 500, so older history stays unavailable beyond it.
 */
/** The session page is one bounded read; a fuller page shows a quiet note. */
export const SESSION_PAGE_LIMIT = 100;

export const MESSAGE_INITIAL_LIMIT = 100;
export const MESSAGE_MAX_LIMIT = 500;
export const MESSAGE_PAGE_STEP = 100;

/** Background refresh cadence while the workbench is visible. */
export const AUTO_REFRESH_MS = 15_000;

/**
 * The minimum a selection needs to label the open thread. A full
 * `WechatSessionSummary` is assignable; a message-search hit supplies the
 * pair (and no kind) even though it is not a row of the session page.
 */
export type ConversationsSessionRef = {
  id: string;
  title: string;
  /** Present when the selection came from the session page, not a search hit. */
  kind?: WechatSessionKind;
};

export type ConversationsState = {
  sessions: WechatSessionSummary[];
  query: string;
  sessionsLoading: boolean;
  activeSessionId: string | null;
  /**
   * The open session's summary. Kept beside the id so the thread survives a
   * filtered list that no longer contains its row (search changes only the
   * list). `null` means the reading pane is neutral. A message-search hit is
   * not a list row, so the state only guarantees the `{id, title}` subset.
   */
  activeSession: ConversationsSessionRef | null;
  messages: WechatMessageSummary[];
  messagesLoading: boolean;
  coverage: WechatKeyCoverage | null;
  sessionsErrorCode: string | null;
  messagesErrorCode: string | null;
  /**
   * Bounded message-body hits for the typed query. Retained while a newer
   * message search loads and cleared when that search fails or the query
   * empties, so the list never shows snippets from another query.
   */
  messageHits: WechatMessageSearchHit[];
  messageSearchLoading: boolean;
  /** The message search's own failure code; never set by a session failure. */
  messageSearchErrorCode: string | null;
  /**
   * The open thread's current latest-message window. Starts at
   * `MESSAGE_INITIAL_LIMIT`, grows by `MESSAGE_PAGE_STEP` per `loadOlder` up
   * to `MESSAGE_MAX_LIMIT`, and resets with every load or selection.
   */
  messageLimit: number;
  /** An older-page read is in flight; the rows stay on screen. */
  loadingOlder: boolean;
  /**
   * An older-page read failed. Kept apart from `messagesErrorCode` so the
   * thread alert never paints an older-read failure (and vice versa).
   */
  olderErrorCode: string | null;
  /**
   * The open thread is a bounded window around this moment (epoch ms), not
   * the latest page. `null` is normal latest mode.
   */
  messageFocusAt: number | null;
  /** The row closest to `messageFocusAt`; the thread scrolls to it. */
  focusMessageId: string | null;
};

export type ConversationsController = {
  subscribe(listener: () => void): () => void;
  getState(): ConversationsState;
  load(): Promise<void>;
  loadOlder(): Promise<void>;
  search(query: string): Promise<void>;
  selectSession(sessionId: string, summary?: ConversationsSessionRef): Promise<void>;
  /** Opens the hit's session around its moment and exposes the focus row. */
  selectMessageHit(hit: WechatMessageSearchHit): Promise<void>;
  /** Leaves focus mode and reloads the normal latest window. */
  clearMessageFocus(): Promise<void>;
  refresh(): Promise<void>;
  /**
   * Background poll: silently re-reads the current list and the open thread's
   * current window without touching loading flags, failures, or the reading
   * position. Skips focused threads and yields while a user read or a send is
   * in flight.
   */
  refreshQuiet(): Promise<void>;
  /**
   * Marks a guarded send as in flight for one conversation. While any send is
   * in flight the quiet poll stays out of the way, and a poll that started
   * before the send cannot publish its stale answer afterwards.
   */
  setSendInFlight(sessionId: string, inFlight: boolean): void;
  /**
   * Reconciles the list (same query) and, when the sent conversation is still
   * open and not focused, its thread tail. Never moves the selection, resets
   * the window, or paints loading/failure states; the send status owns the
   * outcome, the next poll owns recovery.
   */
  refreshAfterSend(sessionId: string): Promise<void>;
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
    messageHits: [],
    messageSearchLoading: false,
    messageSearchErrorCode: null,
    messageLimit: MESSAGE_INITIAL_LIMIT,
    loadingOlder: false,
    olderErrorCode: null,
    messageFocusAt: null,
    focusMessageId: null,
  };
  let generation = 0;
  let listGeneration = 0;
  let disposed = false;
  // A poll never overlaps itself: it publishes no loading flag, so a slow tick
  // would otherwise start a second read of the same list.
  let polling = false;
  /**
   * Send attempts per conversation. A second send can start while the first
   * one is still reconciling, so the gate releases only when the last one
   * settles; a plain boolean would reopen the stale-poll window.
   */
  const sendInFlight = new Map<string, number>();
  /** Advanced when a send starts, so a poll that crossed it cannot publish. */
  let sendEpoch = 0;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<ConversationsState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const loadMessages = async (
    sessionId: string,
    token: number,
    limit: number,
    preserve: boolean,
    focusAt: number | null = null,
  ) => {
    // A preserve read grows the same window, so the rows stay on screen and
    // only the older flags move; an initial/selection read still starts from a
    // blank thread and owns the main loading flag and failure. Either way the
    // previous older failure belongs to the read this one supersedes.
    publish({
      messagesLoading: !preserve,
      loadingOlder: preserve,
      olderErrorCode: null,
      activeSessionId: sessionId,
      messageFocusAt: focusAt,
      focusMessageId: null,
      ...(preserve ? {} : { messages: [], messagesErrorCode: null }),
    });
    try {
      const page = await api.messages({
        sessionId,
        limit,
        ...(focusAt === null ? {} : { focusAt }),
      });
      if (disposed || token !== generation) return;
      publish({
        messages: page.messages,
        coverage: page.coverage ?? state.coverage,
        messageLimit: limit,
        messagesLoading: false,
        loadingOlder: false,
        messagesErrorCode: null,
        olderErrorCode: null,
        focusMessageId: focusAt === null ? null : (page.focusMessageId ?? null),
      });
    } catch (error) {
      if (disposed || token !== generation) return;
      if (preserve) {
        // An older read keeps the rows it was growing and reports on its own
        // field, so the thread alert never paints over a readable thread.
        publish({
          loadingOlder: false,
          olderErrorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
        });
        return;
      }
      publish({
        messagesLoading: false,
        messages: [],
        messagesErrorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
        messageFocusAt: null,
        focusMessageId: null,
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
    // the superseded reads, so the load start clears them together. The
    // message search is a read of the list, so its fields reset with it. The
    // thread reopens on the initial window, so a pending older read's window
    // and failure reset with it too.
    publish({
      sessionsLoading: true,
      messagesLoading: false,
      sessionsErrorCode: null,
      messagesErrorCode: null,
      messageHits: [],
      messageSearchLoading: false,
      messageSearchErrorCode: null,
      messageLimit: MESSAGE_INITIAL_LIMIT,
      loadingOlder: false,
      olderErrorCode: null,
      messageFocusAt: null,
      focusMessageId: null,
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
      const page = await api.sessions({
        limit: SESSION_PAGE_LIMIT,
        // The list's waiting filter derives from the last message's direction
        // (spec 06 §6.1); the service reads it for this bounded page only.
        includeLastDirection: true,
      });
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
      if (next) await loadMessages(next.id, token, MESSAGE_INITIAL_LIMIT, false);
    } catch (error) {
      if (disposed || token !== generation) return;
      if (listToken !== listGeneration) return;
      publish({
        sessionsLoading: false,
        sessionsErrorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
      });
    }
  };
  const searchSessions = async (query: string, token: number) => {
    try {
      // The search page replaces the list rows, so it carries the direction
      // fields too; a query cleared back to "" must not blank the waiting
      // state (only a full load re-reads it otherwise).
      const page = await api.sessions({
        query,
        limit: SESSION_PAGE_LIMIT,
        includeLastDirection: true,
      });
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
  // The message search is a second, independent read under the same list
  // generation. Its failure lands only on its own field and clears the failed
  // query's hits, while the session rows and the list failure stay untouched.
  const searchMessageHits = async (query: string, token: number) => {
    try {
      const page = await api.searchMessages({ query, limit: 20 });
      if (disposed || token !== listGeneration) return;
      publish({
        messageHits: page.messages,
        messageSearchLoading: false,
        messageSearchErrorCode: null,
      });
    } catch (error) {
      if (disposed || token !== listGeneration) return;
      publish({
        messageHits: [],
        messageSearchLoading: false,
        messageSearchErrorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
      });
    }
  };
  const search = async (query: string) => {
    const token = ++listGeneration;
    // The rows and the retained hits stay while the new pages load; the
    // previous failures belong to the superseded reads. Only the list fields
    // change: search never moves the selected thread or cancels its message
    // read.
    const messageQuery = query.trim().length > 0;
    if (!messageQuery) {
      // An empty or whitespace-only query has nothing to match in message
      // bodies, so the message read is skipped and its fields reset instead
      // of keeping the previous query's hits. The session read still runs
      // with the raw query, exactly as before.
      publish({
        sessionsLoading: true,
        sessionsErrorCode: null,
        query,
        messageHits: [],
        messageSearchLoading: false,
        messageSearchErrorCode: null,
      });
    } else {
      publish({
        sessionsLoading: true,
        sessionsErrorCode: null,
        query,
        messageSearchLoading: true,
        messageSearchErrorCode: null,
      });
    }
    // Both reads start before either is awaited, so the pages arrive in
    // parallel under the one list generation that owns them.
    const reads = [searchSessions(query, token)];
    if (messageQuery) reads.push(searchMessageHits(query, token));
    await Promise.all(reads);
  };
  const selectSession = async (sessionId: string, summary?: ConversationsSessionRef) => {
    const token = ++generation;
    // Selecting during a pending load ends that load's list spinner here; the
    // late answer is stale and can never clear it itself.
    if (state.sessionsLoading) publish({ sessionsLoading: false });
    // The summary follows the id, in this order: the caller's explicit ref
    // (a message-search hit is not a list row), the row in the current list,
    // then the open summary when its id matches — the thread retry re-selects
    // the open session, which a filtered list may no longer hold.
    const resolved =
      summary ??
      state.sessions.find((session) => session.id === sessionId) ??
      (state.activeSession?.id === sessionId ? state.activeSession : null);
    // The thread reopens on the initial window; the paging fields belong to
    // the superseded thread, so they reset with it.
    publish({
      activeSession: resolved,
      messageLimit: MESSAGE_INITIAL_LIMIT,
      loadingOlder: false,
      olderErrorCode: null,
      messageFocusAt: null,
      focusMessageId: null,
    });
    await loadMessages(sessionId, token, MESSAGE_INITIAL_LIMIT, false);
  };
  const selectMessageHit = async (hit: WechatMessageSearchHit) => {
    if (!(hit.createdAt > 0)) {
      // A corrupt hit has no moment to focus; opening the latest thread is the
      // pre-jump behavior and still takes the user to the right conversation.
      await selectSession(hit.sessionId, { id: hit.sessionId, title: hit.sessionTitle });
      return;
    }
    const token = ++generation;
    if (state.sessionsLoading) publish({ sessionsLoading: false });
    publish({
      activeSession: { id: hit.sessionId, title: hit.sessionTitle },
      messageLimit: MESSAGE_INITIAL_LIMIT,
      loadingOlder: false,
      olderErrorCode: null,
    });
    await loadMessages(
      hit.sessionId,
      token,
      MESSAGE_INITIAL_LIMIT,
      false,
      hit.createdAt,
    );
  };
  const clearMessageFocus = async () => {
    const activeId = state.activeSessionId;
    if (activeId === null) return;
    const token = ++generation;
    publish({
      messageFocusAt: null,
      focusMessageId: null,
      messageLimit: MESSAGE_INITIAL_LIMIT,
      loadingOlder: false,
      olderErrorCode: null,
    });
    await loadMessages(activeId, token, MESSAGE_INITIAL_LIMIT, false, null);
  };
  const loadOlder = async () => {
    const activeId = state.activeSessionId;
    // Growing the open thread needs a thread and an idle pane: an initial
    // load, a selection read, or another older read in flight owns the
    // message fields, and the ceiling has no wider page to ask for.
    if (activeId === null) return;
    if (state.messageFocusAt !== null) return;
    if (state.sessionsLoading || state.messagesLoading || state.loadingOlder) return;
    if (state.messageLimit >= MESSAGE_MAX_LIMIT) return;
    const token = ++generation;
    const nextLimit = Math.min(MESSAGE_MAX_LIMIT, state.messageLimit + MESSAGE_PAGE_STEP);
    await loadMessages(activeId, token, nextLimit, true);
  };
  const refreshQuiet = async () => {
    if (disposed || polling) return;
    // A send owns the conversation's store row until verification settles; a
    // poll would only race the tail it is about to read.
    if (sendInFlight.size > 0) return;
    // A user-initiated read owns every pane it touches; a poll waits for it.
    // Failures are recovered by the manual Retry, so a poll of a broken list
    // would only repeat the same failed read.
    if (
      state.sessionsLoading ||
      state.messagesLoading ||
      state.loadingOlder ||
      state.messageSearchLoading ||
      state.sessionsErrorCode !== null
    ) {
      return;
    }
    polling = true;
    const sendToken = sendEpoch;
    const token = ++generation;
    const listToken = ++listGeneration;
    try {
      let listPage: WechatSessionPage;
      try {
        listPage = await api.sessions({
          ...(state.query.trim().length > 0 ? { query: state.query } : {}),
          limit: SESSION_PAGE_LIMIT,
          includeLastDirection: true,
        });
      } catch {
        // Silent by design: the rows stay readable and the next tick retries.
        return;
      }
      if (disposed || token !== generation || listToken !== listGeneration) return;
      if (sendToken !== sendEpoch) return;
      const active =
        state.activeSessionId === null
          ? null
          : listPage.sessions.find((session) => session.id === state.activeSessionId) ??
            state.activeSession;
      publish({
        sessions: listPage.sessions,
        coverage: listPage.coverage ?? state.coverage,
        activeSession: active,
      });
      // No thread was open when the list was empty; the first row that appears
      // opens like a load so the reading pane never stays blank on fresh traffic.
      if (state.activeSessionId === null) {
        const first = state.sessions[0];
        if (!first) return;
        publish({ activeSessionId: first.id, activeSession: first });
        await loadMessages(first.id, token, MESSAGE_INITIAL_LIMIT, false);
        return;
      }
      const activeId = state.activeSessionId;
      // A focused window is a bounded read around a chosen moment; a poll must
      // not silently move it. A failed thread waits for its own Retry.
      if (state.messageFocusAt !== null || state.messagesErrorCode !== null) return;
      if (sendToken !== sendEpoch) return;
      try {
        const page = await api.messages({ sessionId: activeId, limit: state.messageLimit });
        if (disposed || token !== generation || state.activeSessionId !== activeId) return;
        if (sendToken !== sendEpoch) return;
        publish({
          messages: page.messages,
          coverage: page.coverage ?? state.coverage,
        });
      } catch {
        // Same as the list: keep the readable thread, retry on the next tick.
      }
    } finally {
      polling = false;
    }
  };
  const setSendInFlight = (sessionId: string, inFlight: boolean) => {
    if (disposed) return;
    if (inFlight) {
      sendInFlight.set(sessionId, (sendInFlight.get(sessionId) ?? 0) + 1);
      // Fence any poll that started before this send; its page and tail belong
      // to the pre-send store and would repaint over the verification window.
      sendEpoch += 1;
      return;
    }
    const remaining = (sendInFlight.get(sessionId) ?? 0) - 1;
    if (remaining > 0) sendInFlight.set(sessionId, remaining);
    else sendInFlight.delete(sessionId);
  };
  const refreshAfterSend = async (sessionId: string) => {
    if (disposed) return;
    // A user read owns the panes; it will answer with the post-send store by
    // itself, and the next poll reconciles anything it missed.
    if (state.sessionsLoading || state.messagesLoading || state.loadingOlder) return;
    // Do not take a new generation: this read must lose to any user action
    // that starts while it is pending instead of cancelling that action.
    const token = generation;
    const listToken = listGeneration;
    let listPage: WechatSessionPage;
    try {
      listPage = await api.sessions({
        ...(state.query.trim().length > 0 ? { query: state.query } : {}),
        limit: SESSION_PAGE_LIMIT,
        includeLastDirection: true,
      });
    } catch {
      // The send verdict is already on screen; the next poll owns recovery.
      return;
    }
    if (disposed || token !== generation || listToken !== listGeneration) return;
    // Keep a selection the filtered page no longer contains: the user is still
    // reading that conversation, and its summary already carries the title.
    const active =
      state.activeSessionId === null
        ? null
        : listPage.sessions.find((session) => session.id === state.activeSessionId) ??
          state.activeSession;
    publish({
      sessions: listPage.sessions,
      coverage: listPage.coverage ?? state.coverage,
      activeSession: active,
    });
    if (state.activeSessionId !== sessionId) return;
    if (state.messageFocusAt !== null || state.messagesErrorCode !== null) return;
    try {
      const page = await api.messages({ sessionId, limit: state.messageLimit });
      if (disposed || token !== generation || state.activeSessionId !== sessionId) return;
      publish({
        messages: page.messages,
        coverage: page.coverage ?? state.coverage,
      });
    } catch {
      // Same as above: the readable thread stays, the poll retries quietly.
    }
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    load,
    loadOlder,
    search,
    selectSession,
    selectMessageHit,
    clearMessageFocus,
    refresh: load,
    refreshQuiet,
    setSendInFlight,
    refreshAfterSend,
    dispose() {
      disposed = true;
      sendInFlight.clear();
      listeners.clear();
      generation += 1;
    },
  };
}
