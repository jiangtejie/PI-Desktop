/**
 * The Conversations workbench: session column, reading pane, and assistant.
 *
 * `ConversationsWorkbench` owns the controller hook: it loads on mount,
 * disposes on unmount, and forwards row selection and Retry. The two panes
 * retry at different scopes. The list's Retry re-reads the whole workbench —
 * connect, the session page, then the active thread (the controller keeps the
 * selected session when the new page still has it) — so a failed list read
 * never leaves the user with a stuck spinner or jumps the reading position
 * back to the first session. The thread's Retry re-selects the active session,
 * which re-reads only that session's messages, so a failed message read keeps
 * the user's selection.
 *
 * The container also derives the active WeChat conversation from the same
 * controller snapshot and mounts `AssistantPanel` in the view's assistant
 * slot, so the panel always talks about the thread on screen. The connection
 * identity scopes the assistant's session map for the workbench's whole mount
 * lifetime.
 *
 * `ConversationsWorkbenchView` is the presentational seam: it derives the
 * reading pane from `state.activeSessionId` on every render and forwards user
 * intent, so every combined state is renderable in tests without the preload
 * bridge. Each pane takes its own failure field, so a failed thread never
 * paints as a failed list, and the partial-key coverage banner renders once
 * here above both panes instead of once per pane. The `assistant` slot is the
 * panes' last child, which is the anchor the narrow-window overlay needs.
 */
import type { ReactNode } from "react";
import type { ConversationsState } from "./conversations-controller";
import { AssistantPanel } from "./AssistantPanel";
import { ConversationList } from "./ConversationList";
import { ConversationThread } from "./ConversationThread";
import { WechatCoverageNotice } from "./WechatCoverageNotice";
import { useWechatConversations } from "./use-wechat-conversations";
import type { WechatDataApi } from "../wechat-data-api";

export type ConversationsWorkbenchViewProps = {
  state: ConversationsState;
  onSelect: (sessionId: string) => void;
  onRetry: () => void;
  /** Assistant column slot; the panes' last child below the reading pane. */
  assistant?: ReactNode;
};

export function ConversationsWorkbenchView({
  state,
  onSelect,
  onRetry,
  assistant,
}: ConversationsWorkbenchViewProps) {
  const active =
    state.sessions.find((session) => session.id === state.activeSessionId) ?? null;
  // The thread retry keeps the selection: re-selecting the active session
  // re-reads only its messages. The neutral pane has no session to re-read, so
  // it falls back to the full workbench reload.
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
          onSelect={onSelect}
          onRetry={onRetry}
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
  const { state, selectSession, refresh } = useWechatConversations(api);
  const activeWechat =
    state.sessions.find((session) => session.id === state.activeSessionId) ?? null;
  return (
    <ConversationsWorkbenchView
      state={state}
      onSelect={(id) => void selectSession(id)}
      onRetry={() => void refresh()}
      assistant={
        <AssistantPanel connectionKey={connectionKey} wechatSession={activeWechat} />
      }
    />
  );
}
