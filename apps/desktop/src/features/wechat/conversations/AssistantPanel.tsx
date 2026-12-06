/*
 * The Conversations workbench's assistant panel.
 *
 * `AssistantPanel` is the container: it owns the open state, runs the session
 * hook, and builds the live transcript plus composer only for a ready assistant
 * session. The transcript is the existing `SessionPane`, so streaming,
 * permissions, asks, and approvals come with it. Expansion is remembered in
 * renderer memory per connection for the running app, so page navigation does
 * not collapse it; it is never written to storage, so a launch or reload still
 * starts collapsed and never activates an assistant session no one asked for.
 *
 * `AssistantPanelView` is the presentational SSR seam: every state (closed
 * rail, open without a conversation, preparing, create failure, ready body)
 * renders from one prop set without the store. It never mounts `SessionPane`;
 * the ready subtree arrives as `children` from the container. The conversation
 * title renders as text — it is a label, never markup.
 */
import { useState } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SessionPane } from "../../../components/SessionPane";
import { Button, TooltipButton } from "../../../components/ui";
import { IconPanel, IconSparkles } from "../../../components/icons";
import { AssistantComposer } from "./AssistantComposer";
import {
  readAssistantPanelExpanded,
  writeAssistantPanelExpanded,
} from "./assistant-panel-preferences";
import { useAssistantSession } from "./use-assistant-session";
import type { AssistantSessionPhase } from "./use-assistant-session";
import type { ConversationsSessionRef } from "./conversations-controller";

export type AssistantPanelProps = {
  connectionKey: string;
  wechatSession: ConversationsSessionRef | null;
  /** Test/embedded override; production always starts collapsed. */
  defaultOpen?: boolean;
};

export function AssistantPanel({
  connectionKey,
  wechatSession,
  defaultOpen = false,
}: AssistantPanelProps) {
  const [open, setOpen] = useState(
    () => defaultOpen || readAssistantPanelExpanded(connectionKey),
  );
  const toggle = () => {
    const next = !open;
    writeAssistantPanelExpanded(connectionKey, next);
    setOpen(next);
  };
  const { phase, assistantSessionId, retry } = useAssistantSession({
    open,
    accountKey: connectionKey,
    wechatSession,
  });
  const sessionId = phase === "ready" ? assistantSessionId : null;
  return (
    <AssistantPanelView
      open={open}
      wechatSession={wechatSession}
      phase={phase}
      onToggle={toggle}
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
  open: boolean;
  wechatSession: ConversationsSessionRef | null;
  phase: AssistantSessionPhase;
  onToggle: () => void;
  onRetry: () => void;
  /** Transcript + composer subtree, rendered only in the ready phase. */
  children?: ReactNode;
};

export function AssistantPanelView({
  open,
  wechatSession,
  phase,
  onToggle,
  onRetry,
  children,
}: AssistantPanelViewProps) {
  const { t } = useTranslation();

  if (!open) {
    return (
      <aside
        className="assistant-panel-rail"
        aria-label={t("privateDomain.assistant.panelLabel")}
      >
        <TooltipButton
          type="button"
          className="assistant-panel-toggle"
          tooltip={t("privateDomain.assistant.toggle")}
          aria-expanded={false}
          onClick={onToggle}
        >
          <IconSparkles size={18} />
        </TooltipButton>
      </aside>
    );
  }

  return (
    <aside
      id="wechat-assistant-panel"
      className="assistant-panel"
      aria-label={t("privateDomain.assistant.panelLabel")}
    >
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
        <TooltipButton
          type="button"
          className="assistant-panel-collapse"
          tooltip={t("privateDomain.assistant.collapse")}
          aria-expanded={true}
          aria-controls="wechat-assistant-panel"
          onClick={onToggle}
        >
          <IconPanel size={16} />
        </TooltipButton>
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
    </aside>
  );
}
