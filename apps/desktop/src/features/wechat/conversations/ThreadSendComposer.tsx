import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { WECHAT_SEND_TEXT_MAX } from "@pi-desktop/shared";
import { Button, Textarea } from "../../../components/ui";
import { useAppStore } from "../../../stores/app-store";
import { composerSubmits } from "./composer-keys";
import {
  sendReasonCopyKey,
  type SendComposerEntry,
  type SendComposerStatus,
} from "./send-composer-state";

export type SendDisabledReason = "off" | "paused";

/**
 * The thread's guarded send row (Phase B1, default off).
 *
 * The view only renders the per-conversation state it receives: drafts,
 * verdicts, and errors are keyed by conversation in `send-composer-state`, so
 * switching threads can neither move a draft nor show another conversation's
 * verdict. Main still re-checks the flag, the shift, the guards, and verifies
 * the send; this row never assumes success.
 */
export function ThreadSendComposerView({
  text,
  busy,
  status,
  errorCode = null,
  auditFailed = false,
  disabledReason = null,
  enterToSend = true,
  onTextChange,
  onSend,
}: {
  text: string;
  busy: boolean;
  status: SendComposerStatus;
  errorCode?: string | null;
  auditFailed?: boolean;
  disabledReason?: SendDisabledReason | null;
  enterToSend?: boolean;
  onTextChange: (value: string) => void;
  onSend: () => void;
}) {
  const { t } = useTranslation();
  if (disabledReason !== null) {
    return (
      <div className="wechat-send-composer is-disabled" role="status">
        <span>{t(`privateDomain.send.disabled.${disabledReason}`)}</span>
      </div>
    );
  }
  const disabled = busy || text.trim().length === 0;
  const reasonKey = sendReasonCopyKey(errorCode);
  const verdictKey =
    status === "failed" && reasonKey !== null
      ? reasonKey
      : status === null
        ? null
        : `privateDomain.send.${status}`;
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!composerSubmits(event, enterToSend)) return;
    event.preventDefault();
    if (!disabled) onSend();
  };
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
        maxLength={WECHAT_SEND_TEXT_MAX}
        value={text}
        disabled={busy}
        onChange={(event) => onTextChange(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <span className="wechat-send-composer-count" aria-hidden>
        {text.length}/{WECHAT_SEND_TEXT_MAX}
      </span>
      <Button type="submit" variant="primary" size="sm" disabled={disabled}>
        {busy ? t("privateDomain.send.sending") : t("privateDomain.send.send")}
      </Button>
      {verdictKey === null ? null : (
        <p
          className={`wechat-send-composer-status is-${status ?? "failed"}`}
          role="status"
        >
          {t(verdictKey)}
        </p>
      )}
      {auditFailed ? (
        <p className="wechat-send-composer-audit" role="alert">
          {t("privateDomain.send.auditFailed")}
        </p>
      ) : null}
    </form>
  );
}

export function ThreadSendComposer({
  entry,
  onTextChange,
  onSend,
}: {
  entry: SendComposerEntry;
  onTextChange: (text: string) => void;
  onSend: () => void;
}) {
  const enabled = useAppStore(
    (state) => state.settings?.wechatSendEnabled === true,
  );
  const paused = useAppStore(
    (state) => state.settings?.wechatSendPaused === true,
  );
  const enterToSend = useAppStore(
    (state) => state.settings?.enterToSend ?? true,
  );
  const disabledReason: SendDisabledReason | null = !enabled
    ? "off"
    : paused
      ? "paused"
      : null;
  return (
    <ThreadSendComposerView
      text={entry.text}
      busy={entry.busy}
      status={entry.status}
      errorCode={entry.errorCode}
      auditFailed={entry.auditFailed}
      disabledReason={disabledReason}
      enterToSend={enterToSend}
      onTextChange={onTextChange}
      onSend={onSend}
    />
  );
}
