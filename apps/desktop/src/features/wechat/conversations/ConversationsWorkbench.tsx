/**
 * The Conversations workbench: session column, reading pane, and assistant.
 *
 * `ConversationsWorkbench` owns the controller hook: it loads on mount,
 * disposes on unmount, and forwards row selection, Retry, and the thread's
 * load-older action. The two panes
 * retry at different scopes. The list's Retry repeats the current query
 * (a failed search has no other way back) and falls back
 * to the whole workbench reload — connect, the session page, then the active
 * thread (the controller keeps the selected session when the new page still
 * has it) — so a failed list read never leaves the user with a stuck spinner
 * or jumps the reading position back to the first session. The thread's Retry
 * re-selects the active session, which re-reads only that session's messages,
 * so a failed message read keeps the user's selection.
 *
 * The container also owns the search text: typing is local state, reaches the
 * controller's `search` after a 200 ms debounce, and never clears on row
 * selection, because selecting a result must not undo the search that found
 * it. The empty query belongs to the hook's mount load, so the effect tracks
 * the last query it requested instead of skipping the first render: a
 * StrictMode effect replay finds `""` already requested and schedules nothing,
 * while a later edit (including clearing back to `""`) reaches the controller
 * after the debounce. The controller keeps the rows on screen while a search
 * loads and drops stale answers itself.
 *
 * The container also derives the active WeChat conversation from the same
 * controller snapshot and hands it to the assistant body inside the side
 * panel's assistant slot, so the panel always talks about the thread on
 * screen. A message-search hit is not a row of the session page, so the
 * container opens it by handing the controller the hit's own `{id, title}`
 * ref; the reading pane then heads the thread even when the filtered rows no
 * longer contain it. The connection identity scopes the assistant's session
 * map for the workbench's whole mount lifetime.
 *
 * The container also owns the right side panel's state. The panel is a
 * two-destination rail — Issues and Assistant — and its `open`/`mode` state
 * lives here rather than in a nested container, because ReactNode children
 * cannot react to a mode held deeper: the assistant child is built with
 * `open={mode === "assistant"}`, so the assistant session hook never ensures
 * while the panel is collapsed or showing the issues tab. Expansion is
 * remembered in renderer memory per connection under `${key}:right-panel` for
 * the running app, so page navigation does not collapse it; it is never
 * written to storage, so a launch or reload starts collapsed.
 *
 * The issues destination is the real `IssuesPanel`: the same container mounts
 * the smart-issue hook once per connection, derives the per-session open
 * counts the session column badges, reads the active conversation's watch row
 * for the thread head's toggle, and turns an evidence jump into the
 * message-search focus path. The engine switch is the persisted settings
 * snapshot, so the panel never offers analysis the engine cannot run, the
 * rail badge never counts issues that switch hides, and the thread toggle
 * appears only once the stored watch flag is known.
 *
 * `ConversationsWorkbenchView` is the presentational seam: it derives the
 * reading pane from `state.activeSession` on every render — the id only marks
 * the list row — so a search that filters the open session out narrows the
 * column without taking the thread down, and forwards user intent (including
 * the caller's search text), so every combined state is renderable in tests
 * without the preload bridge. The session column also renders the snapshot's
 * message-body hits with their own loading and hint fields; a hit is not a
 * row of the session page, so selecting one asks the container to open its
 * session with the hit's own title. The container derives the thread's
 * load-older flag (a full window below the service cap on an idle pane and an
 * idle list) and threads the controller's paging fields through the view.
 * Each pane takes its own failure field, so
 * a failed thread never paints as a failed list, and the partial-key coverage
 * banner renders once here above both panes instead of once per pane. The
 * `assistant` slot is the panes' last child, which is the anchor the
 * narrow-window overlay needs.
 *
 * A reply suggestion rides the same send store, so its state survives a
 * conversation switch and settles on its own conversation. The container
 * forwards the store's four suggestion actions to the open thread — Suggest
 * names the active conversation and its real title, Insert and Dismiss touch
 * only the open conversation's draft, and Cancel aborts the one global run —
 * and raises a toast only for a run that settles after the operator left.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import type {
  WechatIssue,
  WechatIssueCounts,
  WechatMessageSearchHit,
} from "@pi-desktop/shared";
import { normalizeWechatIssueSettings } from "@pi-desktop/shared";
import {
  MESSAGE_MAX_LIMIT,
  type ConversationsState,
} from "./conversations-controller";
import { AssistantPanel } from "./AssistantPanel";
import {
  readAssistantPanelExpanded,
  writeAssistantPanelExpanded,
} from "./assistant-panel-preferences";
import { ConversationList } from "./ConversationList";
import { SESSION_PAGE_LIMIT } from "./conversations-controller";
import { ConversationThread } from "./ConversationThread";
import type { ConversationExportChoice } from "./ThreadExportMenu";
import { WechatCoverageNotice } from "./WechatCoverageNotice";
import { WorkbenchSidePanelView } from "./WorkbenchSidePanel";
import type { SidePanelMode } from "./WorkbenchSidePanel";
import { useWechatConversations } from "./use-wechat-conversations";
import { IssuesPanel } from "../issues/IssuesPanel";
import type { IssuesScope } from "../issues/IssuesPanel";
import { useWechatIssues } from "../issues/use-wechat-issues";
import type { WechatIssuesState } from "../issues/use-wechat-issues";
import { useAppStore } from "../../../stores/app-store";
import { useWechatOperator } from "../../operators/use-wechat-operator";
import type { ConversationListFilter } from "./conversation-waiting";
import type { WechatDataApi } from "../wechat-data-api";
import { sendWechatMessage } from "../wechat-send-api";
import { readWechatErrorCode } from "../wechat-api";
import {
  canExportWechatConversation,
  exportErrorCopyKey,
  exportWechatConversation,
} from "../wechat-export-api";
import {
  archiveErrorCopyKey,
  exportWechatConversationArchive,
} from "../wechat-archive-api";
import {
  cancelWechatReplySuggest,
  suggestWechatReply,
} from "../wechat-suggest-api";
import {
  createSendComposerStore,
  sendSettleDecision,
  type SendComposerEntry,
} from "./send-composer-state";

/** How long typing settles before a query reaches the data service. */
const SEARCH_DEBOUNCE_MS = 200;

/**
 * A wider window is only worth offering while the current page fills it:
 * fewer rows than the window means the history is exhausted, the cap has no
 * wider read, an initial or selection read owns the pane, and a list refresh
 * owns the whole workbench — the controller's `loadOlder` refuses during
 * `sessionsLoading` too, so an action shown then would silently no-op and
 * leave a stray scroll anchor. The controller enforces the same guards again;
 * this derivation only decides whether the action is shown.
 */
export function deriveCanLoadOlder(state: ConversationsState): boolean {
  return (
    state.messageFocusAt === null &&
    state.messages.length >= state.messageLimit &&
    state.messageLimit < MESSAGE_MAX_LIMIT &&
    !state.messagesLoading &&
    !state.sessionsLoading
  );
}

/**
 * Groups the issue hook's open rows by session for the session column's row
 * indicator. Done, stalled, and archived issues never badge a row, and a
 * session without open issues is absent from the map, so the list can render
 * the count straight from the entry.
 */
export function deriveIssueCounts(
  issues: WechatIssue[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const issue of issues) {
    if (issue.status !== "open") continue;
    counts[issue.sessionId] = (counts[issue.sessionId] ?? 0) + 1;
  }
  return counts;
}

/**
 * The open-issue badge count mirrors the issues panel: a disabled engine
 * shows the settings explanation instead of tabs, so a stale stored count
 * must not advertise issues the panel cannot present.
 */
export function deriveIssueBadgeCount(
  engineEnabled: boolean,
  counts: WechatIssueCounts | null,
): number {
  if (!engineEnabled) return 0;
  return counts?.open ?? 0;
}

/**
 * Whether the stored watch flag is known yet. The thread head's toggle is
 * withheld while no refresh has answered yet (`!loadedOnce`) and no watch
 * rows are retained, so it never offers "Watch this conversation" for a
 * conversation that is already watched; once any answer lands (even an empty
 * watch list) an absent row genuinely means unwatched, and a later poll on an
 * account with no watch rows never hides the toggle again.
 */
export function deriveWatchToggleAvailable(
  state: Pick<WechatIssuesState, "loading" | "loadedOnce" | "sessions">,
): boolean {
  return !state.loading || state.loadedOnce || state.sessions.length > 0;
}

export type ConversationsWorkbenchViewProps = {
  state: ConversationsState;
  /** The search text currently in the list field, owned by the container. */
  searchQuery: string;
  onSearchQueryChange: (query: string) => void;
  onSelect: (sessionId: string) => void;
  /**
   * Opens the hit's session. The hit supplies the session title the filtered
   * rows may not contain, so the container forwards it as the selection ref.
   */
  onSelectMessageHit: (hit: WechatMessageSearchHit) => void;
  onRetry: () => void;
  /**
   * A wider latest-message window is possible. Derived by the container from
   * the snapshot's window, the service cap, and the pane's and list's loading
   * flags; the view only threads it to the reading pane.
   */
  canLoadOlder: boolean;
  /** An older-page read is in flight; the thread keeps its rows. */
  loadingOlder: boolean;
  /** An older-page read failed; kept apart from the pane's own failure. */
  olderErrorCode: string | null;
  onLoadOlder: () => void;
  /** Leaves a search-focus window and reloads the latest page. */
  onClearFocus?: () => void;
  /** Right side panel slot; the panes' last child below the reading pane. */
  assistant?: ReactNode;
  /**
   * Open smart issues per session id for the session column's row indicator,
   * derived by the container from the issue hook's open rows.
   */
  issueCounts?: Record<string, number>;
  /** The open conversation is watched for smart issues; absent means not. */
  watched?: boolean;
  /** The thread head's watch toggle, forwarded from the container. */
  onSetWatch?: (sessionId: string, sessionTitle: string, watched: boolean) => void;
  /** Open smart issues of the open conversation; zero hides the badge. */
  threadIssueCount?: number;
  /**
   * The session column's row filter, owned by the container so a refresh or a
   * thread selection never silently resets it. Defaults to All.
   */
  listFilter?: ConversationListFilter;
  onListFilterChange?: (filter: ConversationListFilter) => void;
  /** The session column shows the official-account folder. */
  officialFolderOpen?: boolean;
  onOpenOfficialFolder?: () => void;
  onCloseOfficialFolder?: () => void;
  /**
   * Watched session ids from the issue hook; the waiting rule lets a watched
   * group wait on an inbound last message even when it is read.
   */
  watchedSessionIds?: ReadonlySet<string>;
  /** The side panel is open; its tab strip owns the destination switch. */
  sidePanelOpen?: boolean;
  /** Opens or closes the side panel (the last destination is remembered). */
  onToggleSidePanel?: () => void;
  /** The all-scope issues entry, shown only while no conversation is open. */
  allIssuesAction?: { count: number; pressed: boolean; onToggle: () => void };
  /**
   * Per-conversation guarded send state and its user actions. The entry
   * carries the suggestion fields; the suggestion callbacks forward straight
   * to the store, which owns the per-conversation lifecycle.
   */
  sendComposer?: {
    entry: SendComposerEntry;
    onTextChange: (text: string) => void;
    onSend: () => void;
    onSuggest: () => void;
    onCancelSuggest: () => void;
    onInsertSuggestion: () => void;
    onDismissSuggestion: () => void;
  };
  /** Bumped after a send for the open conversation settles. */
  sendTick?: number;
  sendTickSessionId?: string | null;
  /** The admin-only export menu; Main enforces the unlocked window. */
  exportConversation?: {
    busy: boolean;
    onExport: (choice: ConversationExportChoice) => void;
  };
};

export function ConversationsWorkbenchView({
  state,
  searchQuery,
  onSearchQueryChange,
  onSelect,
  onSelectMessageHit,
  onRetry,
  canLoadOlder,
  loadingOlder,
  olderErrorCode,
  onLoadOlder,
  onClearFocus = () => undefined,
  assistant,
  issueCounts,
  watched = false,
  onSetWatch,
  threadIssueCount = 0,
  listFilter = "all",
  onListFilterChange = () => undefined,
  officialFolderOpen = false,
  onOpenOfficialFolder = () => undefined,
  onCloseOfficialFolder = () => undefined,
  watchedSessionIds,
  sidePanelOpen = false,
  onToggleSidePanel,
  allIssuesAction,
  sendComposer,
  sendTick = 0,
  sendTickSessionId = null,
  exportConversation,
}: ConversationsWorkbenchViewProps) {
  // The list can be filtered to rows that no longer contain the open session
  // (search changes only the list), so the thread follows the state's summary,
  // never a lookup in the filtered rows.
  const active = state.activeSession;
  // The thread retry keeps the selection: re-selecting the active session
  // re-reads only its messages. The neutral pane has no session to re-read, so
  // it falls back to the view's retry.
  const retryThread = () => {
    if (active !== null) {
      onSelect(active.id);
      return;
    }
    onRetry();
  };
  return (
    <div className="conversations-workbench">
      <WechatCoverageNotice coverage={state.coverage} />
      <div className="conversations-workbench-panes">
        <ConversationList
          sessions={state.sessions}
          sessionsCapped={state.sessions.length >= SESSION_PAGE_LIMIT}
          activeSessionId={state.activeSessionId}
          loading={state.sessionsLoading}
          errorCode={state.sessionsErrorCode}
          query={searchQuery}
          onQueryChange={onSearchQueryChange}
          onSelect={onSelect}
          onRetry={onRetry}
          messageHits={state.messageHits}
          messageSearchLoading={state.messageSearchLoading}
          messageSearchErrorCode={state.messageSearchErrorCode}
          onSelectMessageHit={onSelectMessageHit}
          issueCounts={issueCounts}
          allIssuesAction={allIssuesAction}
          listFilter={listFilter}
          onListFilterChange={onListFilterChange}
          officialFolderOpen={officialFolderOpen}
          onOpenOfficialFolder={onOpenOfficialFolder}
          onCloseOfficialFolder={onCloseOfficialFolder}
          watchedSessionIds={watchedSessionIds}
        />
        <ConversationThread
          session={active}
          messages={state.messages}
          loading={state.messagesLoading}
          errorCode={state.messagesErrorCode}
          canLoadOlder={canLoadOlder}
          loadingOlder={loadingOlder}
          olderErrorCode={olderErrorCode}
          onLoadOlder={onLoadOlder}
          focusActive={state.messageFocusAt !== null}
          focusMessageId={state.focusMessageId}
          onBackToLatest={onClearFocus}
          onRetry={retryThread}
          watched={watched}
          onSetWatch={onSetWatch}
          issueCount={threadIssueCount}
          sidePanelOpen={sidePanelOpen}
          onToggleSidePanel={onToggleSidePanel}
          exportConversation={exportConversation}
          sendComposer={sendComposer}
          sendTick={sendTick}
          sendTickSessionId={sendTickSessionId}
        />
        {assistant}
      </div>
    </div>
  );
}

export type ConversationsWorkbenchProps = {
  /**
   * Stable connection identity (see `conversationsConnectionKey`). It scopes
   * the assistant's session map, so it must stay constant for one connection
   * and change on reconnect or key replacement.
   */
  connectionKey: string;
  /** Data API override for tests; defaults to the preload-backed singleton. */
  api?: WechatDataApi;
};

export function ConversationsWorkbench({
  connectionKey,
  api,
}: ConversationsWorkbenchProps) {
  const {
    state,
    selectSession,
    selectMessageHit,
    clearMessageFocus,
    search,
    refresh,
    loadOlder,
    setSendInFlight,
    refreshAfterSend,
  } = useWechatConversations(api);
  const { t } = useTranslation();
  const showToast = useAppStore((store) => store.showToast);
  const operatorSession = useWechatOperator((store) => store.session);
  // The menu is offered to administrators; Main re-checks the unlocked-admin
  // window on every export and the error copy points at the unlock.
  const [exportBusy, setExportBusy] = useState(false);
  // The guarded send row outlives a conversation switch, so its state is
  // keyed by session id and kept outside the thread component.
  const [sendSignal, setSendSignal] = useState<{
    sessionId: string;
    tick: number;
  } | null>(null);
  const activeIdRef = useRef(state.activeSessionId);
  const focusRef = useRef(state.messageFocusAt);
  const mountedRef = useRef(true);
  const sendSettledRef = useRef<
    (sessionId: string, entry: SendComposerEntry) => void
  >(() => undefined);
  const suggestionSettledRef = useRef<
    (sessionId: string, entry: SendComposerEntry) => void
  >(() => undefined);
  // The refs follow the committed snapshot, so a settled send reads the
  // conversation the operator is actually looking at, not a discarded frame.
  useEffect(() => {
    activeIdRef.current = state.activeSessionId;
    focusRef.current = state.messageFocusAt;
  });
  useEffect(() => {
    sendSettledRef.current = (sessionId, entry) => {
      if (!mountedRef.current) return;
      const decision = sendSettleDecision({
        sessionId,
        entry,
        activeSessionId: activeIdRef.current,
        focused: focusRef.current !== null,
      });
      if (decision.scrollToLatest) {
        setSendSignal((previous) => ({
          sessionId,
          tick: (previous?.tick ?? 0) + 1,
        }));
      }
      // The thread carries the persistent audit warning when it is open; a
      // background conversation needs the toast or the operator misses it.
      if (entry.auditFailed && sessionId !== activeIdRef.current) {
        showToast(t("privateDomain.send.auditFailed"), { variant: "error" });
      }
      if (decision.toastKey !== null) {
        showToast(t(decision.toastKey), { variant: "error" });
      }
      // Keep the poll out until the list and thread agree with the send result.
      void refreshAfterSend(sessionId).finally(() => {
        setSendInFlight(sessionId, false);
      });
    };
  }, [t, showToast, refreshAfterSend, setSendInFlight]);
  // The open conversation paints its suggestion inline, so only a run that
  // settles after the operator left needs a notice. A replaced run is quiet:
  // `WECHAT_SUGGEST_CANCELLED` is caused by a newer request, a cancel, or the
  // account replacement, not by something the operator must act on, and the
  // inline line explains it when the conversation is opened again.
  useEffect(() => {
    suggestionSettledRef.current = (sessionId, entry) => {
      if (!mountedRef.current) return;
      if (sessionId === activeIdRef.current) return;
      if (entry.suggestion !== null) {
        showToast(t("privateDomain.send.suggestReady"), {
          variant: "success",
        });
        return;
      }
      if (
        entry.suggestError !== null &&
        entry.suggestError !== "WECHAT_SUGGEST_CANCELLED"
      ) {
        showToast(t("privateDomain.send.suggestFailed"), { variant: "error" });
      }
    };
  }, [t, showToast]);
  const sendStore = useMemo(
    () =>
      createSendComposerStore({
        send: sendWechatMessage,
        suggest: suggestWechatReply,
        cancelSuggest: cancelWechatReplySuggest,
        onSendStart: (sessionId) => setSendInFlight(sessionId, true),
        onSendSettled: (sessionId, entry) =>
          sendSettledRef.current(sessionId, entry),
        onSuggestionSettled: (sessionId, entry) =>
          suggestionSettledRef.current(sessionId, entry),
      }),
    [setSendInFlight],
  );
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sendStore.dispose();
    };
  }, [sendStore]);
  const sendEntry = useSyncExternalStore(
    sendStore.subscribe,
    () => sendStore.get(state.activeSessionId ?? ""),
    () => sendStore.get(state.activeSessionId ?? ""),
  );
  const [query, setQuery] = useState("");
  // The waiting filter is a reading mode beside the search text: it never
  // reaches the controller (the list only re-orders and narrows the rows it
  // already has), and it survives refreshes and selections.
  const [listFilter, setListFilter] = useState<ConversationListFilter>("all");
  // The official-account folder is a column navigation state, not data: a new
  // account/connection starts at the normal conversation list.
  const [officialFolderOpen, setOfficialFolderOpen] = useState(false);
  useEffect(() => {
    setOfficialFolderOpen(false);
  }, [connectionKey]);
  const lastRequested = useRef("");
  // The hook's mount load already asked for the empty query, so the effect
  // tracks the last query it requested instead of skipping the first frame: a
  // StrictMode effect replay sees `""` already requested and schedules
  // nothing, while a later edit — including clearing back to `""` — searches
  // after the debounce. A superseded keystroke cancels its pending search, and
  // the controller's list generation drops answers that were already sent for
  // an older query.
  useEffect(() => {
    if (query === lastRequested.current) return;
    lastRequested.current = query;
    const handle = window.setTimeout(() => {
      void search(query);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [query, search]);
  // A failed search has no fresh page to fall back to, so the list Retry
  // repeats the query the list currently holds; only a query-less list re-reads the
  // whole workbench. The reading pane keeps its own derived retry.
  const retry = () => {
    if (state.query.trim().length > 0) {
      void search(state.query);
      return;
    }
    void refresh();
  };
  // The list can be filtered to rows that no longer contain the open session,
  // so the panel reads the controller's summary of the thread on screen.
  const activeWechat = state.activeSession;
  const canLoadOlder = deriveCanLoadOlder(state);
  // The smart-issue engine switch comes from the persisted settings snapshot;
  // the issue hook itself always polls the read-only channels, and the panel
  // only offers analysis when the engine is on.
  const settings = useAppStore((s) => s.settings);
  const engineEnabled =
    normalizeWechatIssueSettings(settings?.wechatIssues).enabled === true;
  // The side panel's state lives here, not inside the panel: the assistant
  // child must see the active mode to receive `open`. The memory key names the
  // panel's own destination so it never collides with other remembered UI.
  const sidePanelMemoryKey = `${connectionKey}:right-panel`;
  const [sidePanelOpen, setSidePanelOpen] = useState(() =>
    readAssistantPanelExpanded(sidePanelMemoryKey),
  );
  const [sideMode, setSideMode] = useState<SidePanelMode>("issues");
  // Evidence rows are the bulk of each poll and only the open issues panel
  // renders them, so a closed panel (or the assistant tab) polls badges only.
  const issues = useWechatIssues({
    connectionKey,
    withEvidence: sidePanelOpen && sideMode === "issues",
  });
  const issuesState = issues.state;
  // Watch rows arrive per session; an absent row means the conversation is not
  // watched, and the thread head's toggle flips that stored flag.
  const watched =
    activeWechat !== null &&
    issuesState.sessions.some(
      (row) => row.sessionId === activeWechat.id && row.watched,
    );
  const issueCounts = deriveIssueCounts(issuesState.issues);
  // Watch rows arrive per session; the list's waiting rule reads the watched
  // ids as a set, so a watched group waits even when it is read.
  const watchedSessionIds = new Set(
    issuesState.sessions
      .filter((row) => row.watched)
      .map((row) => row.sessionId),
  );
  // The badge counts only what the panel can present: a disabled engine shows
  // its settings explanation, never a stored count. The thread toggle waits
  // for the first watch answer, so it never offers to watch a conversation
  // whose stored flag is still unknown.
  const issueBadgeCount = deriveIssueBadgeCount(engineEnabled, issuesState.counts);
  const watchFromThread = deriveWatchToggleAvailable(issuesState)
    ? (sessionId: string, sessionTitle: string, nextWatched: boolean) => {
        void issues.setWatch(sessionId, sessionTitle, nextWatched);
      }
    : undefined;
  const issuesScope: IssuesScope =
    activeWechat === null
      ? { kind: "all" }
      : {
          kind: "session",
          sessionId: activeWechat.id,
          sessionTitle: activeWechat.title,
          watched,
        };
  // A jumped evidence point reuses the message-search focus path: the reading
  // pane opens the hit's own window, centers and tints the row, and offers
  // "Back to latest" exactly like a search hit.
  const jumpToEvidence = (issue: WechatIssue, messageId: string) => {
    const point = issue.evidence.find(
      (evidence) => evidence.messageId === messageId,
    );
    if (point === undefined) return;
    void selectMessageHit({
      sessionId: issue.sessionId,
      sessionTitle: issue.sessionTitle,
      sender: point.sender,
      snippet: point.snippet,
      createdAt: point.createdAt,
    });
  };
  const setPanelExpanded = (next: boolean) => {
    writeAssistantPanelExpanded(sidePanelMemoryKey, next);
    setSidePanelOpen(next);
  };
  const toggleSidePanel = () => setPanelExpanded(!sidePanelOpen);
  // The session column's all-scope entry is the panel's only control while no
  // conversation is open, so it toggles: an open issues destination closes,
  // anything else opens (or switches to) the issues destination.
  const toggleAllIssues = () => {
    if (sidePanelOpen && sideMode === "issues") {
      setPanelExpanded(false);
      return;
    }
    setSideMode("issues");
    setPanelExpanded(true);
  };
  const handleSendText = (text: string) => {
    if (state.activeSessionId !== null) {
      sendStore.setText(state.activeSessionId, text);
    }
  };
  const handleSend = () => {
    const active = state.activeSession;
    if (active === null) return;
    void sendStore.submit(active.id, active.title);
  };
  // The suggestion run names the conversation exactly like a send does: the
  // display title rides the request so Main's probe and the hidden session's
  // title match the conversation on screen, without the renderer inventing a
  // title of its own.
  const handleSuggest = () => {
    const active = state.activeSession;
    if (active === null) return;
    void sendStore.suggest(active.id, active.title);
  };
  const handleCancelSuggest = () => {
    if (state.activeSessionId === null) return;
    void sendStore.cancelSuggest(state.activeSessionId);
  };
  const handleInsertSuggestion = () => {
    if (state.activeSessionId === null) return;
    sendStore.insertSuggestion(state.activeSessionId);
  };
  const handleDismissSuggestion = () => {
    if (state.activeSessionId === null) return;
    sendStore.dismissSuggestion(state.activeSessionId);
  };
  // The conversation and choice are fixed at click time; the native save
  // dialog, media collection, ZIP, and write all happen in Main. A canceled
  // dialog stays quiet.
  const handleExport = async (choice: ConversationExportChoice) => {
    const active = state.activeSession;
    if (active === null || exportBusy) return;
    setExportBusy(true);
    try {
      const identity = {
        sessionId: active.id,
        sessionTitle: active.title,
        ...(active.kind ? { sessionKind: active.kind } : {}),
      };
      if (choice === "archive" || choice === "archive-text") {
        const textOnly = choice === "archive-text";
        const result = await exportWechatConversationArchive({
          ...identity,
          ...(textOnly ? { textOnly: true } : {}),
        });
        if (result.status !== "saved") return;
        if (result.auditFailed) {
          showToast(
            t("privateDomain.export.auditFailed", {
              fileName: result.fileName,
            }),
            { variant: "error" },
          );
          return;
        }
        showToast(
          textOnly
            ? t("privateDomain.export.archiveTextSaved", {
                fileName: result.fileName,
              })
            : t("privateDomain.export.archiveSaved", {
                fileName: result.fileName,
                assets: result.assetCount,
                skipped: result.skippedCount,
              }),
          { variant: "success" },
        );
        return;
      }
      const result = await exportWechatConversation({
        ...identity,
        format: choice,
      });
      if (result.status !== "saved") return;
      if (result.auditFailed) {
        showToast(
          t("privateDomain.export.auditFailed", {
            fileName: result.fileName,
          }),
          { variant: "error" },
        );
        return;
      }
      showToast(
        t("privateDomain.export.saved", { fileName: result.fileName }),
        { variant: "success" },
      );
    } catch (error) {
      const code = readWechatErrorCode(error);
      showToast(
        t(
          choice === "archive" || choice === "archive-text"
            ? archiveErrorCopyKey(code)
            : exportErrorCopyKey(code),
        ),
        { variant: "error" },
      );
    } finally {
      setExportBusy(false);
    }
  };
  return (
    <ConversationsWorkbenchView
      state={state}
      searchQuery={query}
      onSearchQueryChange={setQuery}
      onSelect={(id) => void selectSession(id)}
      onSelectMessageHit={(hit) => void selectMessageHit(hit)}
      onRetry={retry}
      canLoadOlder={canLoadOlder}
      loadingOlder={state.loadingOlder}
      olderErrorCode={state.olderErrorCode}
      onLoadOlder={() => void loadOlder()}
      onClearFocus={() => void clearMessageFocus()}
      issueCounts={issueCounts}
      watched={watched}
      onSetWatch={watchFromThread}
      threadIssueCount={
        activeWechat === null ? 0 : issueCounts[activeWechat.id] ?? 0
      }
      listFilter={listFilter}
      onListFilterChange={setListFilter}
      officialFolderOpen={officialFolderOpen}
      onOpenOfficialFolder={() => setOfficialFolderOpen(true)}
      onCloseOfficialFolder={() => setOfficialFolderOpen(false)}
      watchedSessionIds={watchedSessionIds}
      sidePanelOpen={sidePanelOpen}
      onToggleSidePanel={toggleSidePanel}
      exportConversation={
        canExportWechatConversation(operatorSession)
          ? { busy: exportBusy, onExport: (format) => void handleExport(format) }
          : undefined
      }
      sendComposer={
        state.activeSessionId === null || activeWechat?.kind === "official"
          ? undefined
          : {
              entry: sendEntry,
              onTextChange: handleSendText,
              onSend: handleSend,
              onSuggest: handleSuggest,
              onCancelSuggest: handleCancelSuggest,
              onInsertSuggestion: handleInsertSuggestion,
              onDismissSuggestion: handleDismissSuggestion,
            }
      }
      sendTick={sendSignal?.tick ?? 0}
      sendTickSessionId={sendSignal?.sessionId ?? null}
      allIssuesAction={
        activeWechat === null
          ? {
              count: issueBadgeCount,
              pressed: sidePanelOpen && sideMode === "issues",
              onToggle: toggleAllIssues,
            }
          : undefined
      }
      assistant={
        <WorkbenchSidePanelView
          open={sidePanelOpen}
          mode={sideMode}
          issueCount={issueBadgeCount}
          onModeChange={setSideMode}
          onClose={() => setPanelExpanded(false)}
          assistant={
            <AssistantPanel
              connectionKey={connectionKey}
              wechatSession={activeWechat}
              open={sideMode === "assistant"}
            />
          }
          issues={
            <IssuesPanel
              scope={issuesScope}
              state={issuesState}
              engineEnabled={engineEnabled}
              onAnalyze={(sessionId, sessionTitle) =>
                void issues.analyze(sessionId, sessionTitle)
              }
              onSetStatus={(issueId, status) =>
                void issues.setStatus(issueId, status)
              }
              onJump={jumpToEvidence}
            />
          }
        />
      }
    />
  );
}
