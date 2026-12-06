/*
 * The assistant panel's minimal prompt box.
 *
 * The full composer (attachments, model menus, queues) stays on the Chat page;
 * this one only sends text into the panel's assistant session and stops that
 * session's running turn. It rides the shared prompt path so streaming,
 * permissions, and approvals behave exactly like the main chat.
 *
 * Everything is scoped to the panel's own session. Stop aborts `sessionId`
 * rather than whatever session happens to be active, and the context decision
 * reads only that session's transcript: the panel activates its session before
 * rendering this box, so a composer whose session is not active is a stale
 * frame and must stay inert.
 *
 * The context prefix is decided at submit time: it rides only the first prompt
 * of a conversation (the session has no user message yet), so later turns do
 * not repeat it. The Enter contract follows Settings → Conversation →
 * Enter-to-send, and an IME composition never submits, matching the main
 * composer.
 */
import { useState } from "react";
import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button, Textarea } from "../../../components/ui";
import { IconArrowUp, IconStop } from "../../../components/icons";
import { useAppStore } from "../../../stores/app-store";
import { submitAssistantPrompt } from "./assistant-context";
import type { ConversationsSessionRef } from "./conversations-controller";
import { assistantComposerSubmits } from "./assistant-composer-keys";

export type AssistantComposerProps = {
  sessionId: string;
  wechatSession: ConversationsSessionRef;
};

export function AssistantComposer({ sessionId, wechatSession }: AssistantComposerProps) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const active = useAppStore((state) => state.activeSessionId === sessionId);
  const running = useAppStore((state) => state.runningSessions[sessionId] ?? false);
  const messages = useAppStore((state) =>
    state.activeSessionId === sessionId ? state.messages : null,
  );
  const sendPrompt = useAppStore((state) => state.sendPrompt);
  const abortSession = useAppStore((state) => state.abortSession);
  const enterToSend = useAppStore((state) => state.settings?.enterToSend ?? true);
  const includeContext =
    messages !== null && !messages.some((message) => message.role === "user");

  const submit = () => {
    if (!active || text.trim() === "" || running) return;
    void submitAssistantPrompt({
      text,
      sessionId,
      includeContext,
      context: { id: wechatSession.id, title: wechatSession.title },
      sendPrompt,
    }).then((sent) => {
      if (sent) setText("");
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!assistantComposerSubmits(event, enterToSend)) return;
    event.preventDefault();
    submit();
  };

  return (
    <div className="assistant-composer">
      <Textarea
        className="assistant-composer-input"
        rows={2}
        aria-label={t("privateDomain.assistant.composerPlaceholder")}
        placeholder={t("privateDomain.assistant.composerPlaceholder")}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="assistant-composer-actions">
        {running ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-label={t("privateDomain.assistant.stop")}
            disabled={!active}
            onClick={() => void abortSession(sessionId)}
          >
            <IconStop size={12} />
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="primary"
          aria-label={t("privateDomain.assistant.send")}
          disabled={text.trim() === "" || running || !active}
          onClick={submit}
        >
          <IconArrowUp size={14} />
        </Button>
      </div>
    </div>
  );
}
