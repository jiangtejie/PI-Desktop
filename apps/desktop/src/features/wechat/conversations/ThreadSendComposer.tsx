import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Textarea } from "../../../components/ui";
import { useAppStore } from "../../../stores/app-store";
import { sendWechatMessage } from "../wechat-send-api";

export type SendComposerStatus =
  | "verified"
  | "unverified"
  | "missing"
  | "failed"
  | "rejected"
  | null;

/**
 * The thread's guarded send row (Phase B1, default off).
 *
 * It renders only when the admin enabled `wechatSendEnabled`; Main re-checks
 * the flag, the on-shift session, target uniqueness, and post-send
 * verification. The status line shows the verification verdict so an
 * `unverified` or `missing` send is visible, never silently assumed.
 */
export function ThreadSendComposerView({
  text,
  busy,
  status,
  onTextChange,
  onSend,
}: {
  text: string;
  busy: boolean;
  status: SendComposerStatus;
  onTextChange: (value: string) => void;
  onSend: () => void;
}) {
  const { t } = useTranslation();
  const disabled = busy || text.trim().length === 0;
  return (
    <form
      className="wechat-send-composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        onSend();
      }}
    >
      <Textarea
        rows={2}
        className="wechat-send-composer-input"
        aria-label={t("privateDomain.send.placeholder")}
        placeholder={t("privateDomain.send.placeholder")}
        value={text}
        disabled={busy}
        onChange={(event) => onTextChange(event.target.value)}
      />
      <Button type="submit" variant="primary" size="sm" disabled={disabled}>
        {busy ? t("privateDomain.send.sending") : t("privateDomain.send.send")}
      </Button>
      {status === null ? null : (
        <p
          className={`wechat-send-composer-status is-${status}`}
          role="status"
        >
          {t(`privateDomain.send.${status}`)}
        </p>
      )}
    </form>
  );
}

export function ThreadSendComposer({
  sessionId,
  sessionTitle,
  onSent,
}: {
  sessionId: string;
  sessionTitle: string;
  onSent?: () => void;
}) {
  const enabled = useAppStore(
    (state) => state.settings?.wechatSendEnabled === true,
  );
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<SendComposerStatus>(null);
  if (!enabled) return null;

  const send = () => {
    if (busy) return;
    const body = text.trim();
    if (body.length === 0) return;
    setBusy(true);
    setStatus(null);
    void (async () => {
      try {
        const result = await sendWechatMessage({ sessionId, sessionTitle, text: body });
        setStatus(result.status);
        if (result.status === "verified") {
          setText("");
          onSent?.();
        }
      } catch {
        setStatus("failed");
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <ThreadSendComposerView
      text={text}
      busy={busy}
      status={status}
      onTextChange={setText}
      onSend={send}
    />
  );
}
