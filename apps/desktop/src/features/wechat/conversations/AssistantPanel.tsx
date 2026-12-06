/*
 * The Conversations workbench's assistant body.
 *
 * `AssistantPanel` is the container: it runs the session hook against the
 * `open` prop, and builds the live transcript plus composer only for a ready
 * assistant session. The transcript is the existing `SessionPane`, so
 * streaming, permissions, asks, and approvals come with it. The panel is
 * controlled: the workbench's side panel owns the rail, the tabs, and the
 * collapse control, and remembers expansion per connection in renderer memory,
 * so a launch or reload still starts collapsed and never activates an
 * assistant session no one asked for.
 *
 * `AssistantPanelView` is the presentational SSR seam: every body phase (open
 * without a conversation, preparing, create failure, ready body) renders from
 * one prop set without the store. It never mounts `SessionPane`; the ready
 * subtree arrives as `children` from the container. The conversation title
 * renders as text — it is a label, never markup.
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SessionPane } from "../../../components/SessionPane";
import { Button } from "../../../components/ui";
import { AssistantComposer } from "./AssistantComposer";
import { useAssistantSession } from "./use-assistant-session";
import type { AssistantSessionPhase } from "./use-assistant-session";
import type { ConversationsSessionRef } from "./conversations-controller";

export type AssistantPanelProps = {
  connectionKey: string;
  wechatSession: ConversationsSessionRef | null;
  /** Whether the side panel currently shows the assistant tab. */
  open: boolean;
};

export function AssistantPanel({
  connectionKey,
  wechatSession,
  open,
}: AssistantPanelProps) {
  const { phase, assistantSessionId, retry } = useAssistantSession({
    open,
    accountKey: connectionKey,
    wechatSession,
  });
  const sessionId = phase === "ready" ? assistantSessionId : null;
  return (
    <AssistantPanelView
      wechatSession={wechatSession}
      phase={phase}
      onRetry={retry}
    >
      {sessionId === null || wechatSession === null ? null : (
        <>
          <div className="assistant-panel-transcript">
            <SessionPane sessionId={sessionId} visible />
          </div>
          <AssistantComposer
            key={sessionId}
            sessionId={sessionId}
            wechatSession={wechatSession}
          />
        </>
      )}
    </AssistantPanelView>
  );
}

export type AssistantPanelViewProps = {
  wechatSession: ConversationsSessionRef | null;
  phase: AssistantSessionPhase;
  onRetry: () => void;
  /** Transcript + composer subtree, rendered only in the ready phase. */
  children?: ReactNode;
};

export function AssistantPanelView({
  wechatSession,
  phase,
  onRetry,
  children,
}: AssistantPanelViewProps) {
  const { t } = useTranslation();

  return (
    <>
      <header className="assistant-panel-head">
        <div className="assistant-panel-context">
          <span className="assistant-panel-context-label">
            {t("privateDomain.assistant.contextLabel")}
          </span>
          {wechatSession === null ? null : (
            <span className="assistant-panel-context-title">{wechatSession.title}</span>
          )}
          <p className="assistant-panel-context-hint">
            {t("privateDomain.assistant.contextHint")}
          </p>
        </div>
      </header>
      <div className="assistant-panel-body">
        {phase === "preparing" ? (
          <div className="private-domain-loading" role="status">
            {t("privateDomain.assistant.preparing")}
          </div>
        ) : phase === "error" ? (
          <div className="assistant-panel-error" role="alert">
            <p>{t("privateDomain.assistant.createFailed")}</p>
            <Button size="sm" variant="secondary" onClick={onRetry}>
              {t("privateDomain.assistant.retry")}
            </Button>
          </div>
        ) : phase === "ready" ? (
          children
        ) : (
          <div className="assistant-panel-empty">
            <h3>{t("privateDomain.assistant.emptyTitle")}</h3>
            <p>{t("privateDomain.assistant.emptyBody")}</p>
          </div>
        )}
      </div>
    </>
  );
}
