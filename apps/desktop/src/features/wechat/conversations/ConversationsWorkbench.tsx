/**
 * The Conversations workbench: session column plus reading pane.
 *
 * `ConversationsWorkbench` owns the controller hook: it loads on mount,
 * disposes on unmount, and forwards row selection and Retry. A retry re-reads
 * the list (which then re-opens the first thread), so a failed read never
 * leaves the user with a stuck spinner.
 *
 * `ConversationsWorkbenchView` is the presentational seam: it derives the
 * reading pane from `state.activeSessionId` on every render and forwards user
 * intent, so every combined state is renderable in tests without the preload
 * bridge. Each pane takes its own failure field, so a failed thread never
 * paints as a failed list.
 */
import type { ConversationsState } from "./conversations-controller";
import { ConversationList } from "./ConversationList";
import { ConversationThread } from "./ConversationThread";
import { useWechatConversations } from "./use-wechat-conversations";
import type { WechatDataApi } from "../wechat-data-api";

export type ConversationsWorkbenchViewProps = {
  state: ConversationsState;
  onSelect: (sessionId: string) => void;
  onRetry: () => void;
};

export function ConversationsWorkbenchView({
  state,
  onSelect,
  onRetry,
}: ConversationsWorkbenchViewProps) {
  const active =
    state.sessions.find((session) => session.id === state.activeSessionId) ?? null;
  return (
    <div className="conversations-workbench">
      <ConversationList
        sessions={state.sessions}
        activeSessionId={state.activeSessionId}
        loading={state.sessionsLoading}
        coverage={state.coverage}
        errorCode={state.sessionsErrorCode}
        onSelect={onSelect}
        onRetry={onRetry}
      />
      <ConversationThread
        session={active}
        messages={state.messages}
        loading={state.messagesLoading}
        coverage={state.coverage}
        errorCode={state.messagesErrorCode}
        onRetry={onRetry}
      />
    </div>
  );
}

export type ConversationsWorkbenchProps = {
  /** Data API override for tests; defaults to the preload-backed singleton. */
  api?: WechatDataApi;
};

export function ConversationsWorkbench({ api }: ConversationsWorkbenchProps = {}) {
  const { state, selectSession, refresh } = useWechatConversations(api);
  return (
    <ConversationsWorkbenchView
      state={state}
      onSelect={(id) => void selectSession(id)}
      onRetry={() => void refresh()}
    />
  );
}
