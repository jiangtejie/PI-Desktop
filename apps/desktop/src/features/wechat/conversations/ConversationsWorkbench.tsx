/**
 * The Conversations workbench: session column, reading pane, and assistant.
 *
 * `ConversationsWorkbench` owns the controller hook: it loads on mount,
 * disposes on unmount, and forwards row selection and Retry. The two panes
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
 * controller snapshot and mounts `AssistantPanel` in the view's assistant
 * slot, so the panel always talks about the thread on screen. A message-search
 * hit is not a row of the session page, so the container opens it by handing
 * the controller the hit's own `{id, title}` ref; the reading pane then heads
 * the thread even when the filtered rows no longer contain it. The connection
 * identity scopes the assistant's session map for the workbench's whole mount
 * lifetime.
 *
 * `ConversationsWorkbenchView` is the presentational seam: it derives the
 * reading pane from `state.activeSession` on every render — the id only marks
 * the list row — so a search that filters the open session out narrows the
 * column without taking the thread down, and forwards user intent (including
 * the caller's search text), so every combined state is renderable in tests
 * without the preload bridge. The session column also renders the snapshot's
 * message-body hits with their own loading and hint fields; a hit is not a
 * row of the session page, so selecting one asks the container to open its
 * session with the hit's own title. Each pane takes its own failure field, so
 * a failed thread never paints as a failed list, and the partial-key coverage
 * banner renders once here above both panes instead of once per pane. The
 * `assistant` slot is the panes' last child, which is the anchor the
 * narrow-window overlay needs.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { WechatMessageSearchHit } from "@pi-desktop/shared";
import type { ConversationsState } from "./conversations-controller";
import { AssistantPanel } from "./AssistantPanel";
import { ConversationList } from "./ConversationList";
import { ConversationThread } from "./ConversationThread";
import { WechatCoverageNotice } from "./WechatCoverageNotice";
import { useWechatConversations } from "./use-wechat-conversations";
import type { WechatDataApi } from "../wechat-data-api";

/** How long typing settles before a query reaches the data service. */
const SEARCH_DEBOUNCE_MS = 200;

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
  /** Assistant column slot; the panes' last child below the reading pane. */
  assistant?: ReactNode;
};

export function ConversationsWorkbenchView({
  state,
  searchQuery,
  onSearchQueryChange,
  onSelect,
  onSelectMessageHit,
  onRetry,
  assistant,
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
        />
        <ConversationThread
          session={active}
          messages={state.messages}
          loading={state.messagesLoading}
          errorCode={state.messagesErrorCode}
          onRetry={retryThread}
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
  const { state, selectSession, search, refresh } = useWechatConversations(api);
  const [query, setQuery] = useState("");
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
  return (
    <ConversationsWorkbenchView
      state={state}
      searchQuery={query}
      onSearchQueryChange={setQuery}
      onSelect={(id) => void selectSession(id)}
      onSelectMessageHit={(hit) =>
        void selectSession(hit.sessionId, { id: hit.sessionId, title: hit.sessionTitle })
      }
      onRetry={retry}
      assistant={
        <AssistantPanel connectionKey={connectionKey} wechatSession={activeWechat} />
      }
    />
  );
}
