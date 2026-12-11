import { useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { WECHAT_SEND_TEXT_MAX } from "@pi-desktop/shared";
import { Button, Textarea } from "../../../components/ui";
import { IconSparkles } from "../../../components/icons";
import { useAppStore } from "../../../stores/app-store";
import { composerSubmits } from "./composer-keys";
import {
  sendReasonCopyKey,
  type ReplySuggestion,
  type SendComposerEntry,
  type SendComposerStatus,
} from "./send-composer-state";

export type SendDisabledReason = "off" | "paused";

/**
 * The injector's failure phase → the actionable catalog line. A failed send
 * used to collapse to the bare "Send failed"; the phase tells the operator
 * whether WeChat itself, the search, the opened conversation, or the paste
 * needs attention.
 */
export function sendPhaseCopyKey(phase: string | null | undefined): string | null {
  switch (phase) {
    case "window":
      return "privateDomain.send.phase.window";
    case "search":
      return "privateDomain.send.phase.search";
    case "dropdown":
      return "privateDomain.send.phase.dropdown";
    case "target":
      return "privateDomain.send.phase.target";
    case "header":
      return "privateDomain.send.phase.header";
    case "paste":
      return "privateDomain.send.phase.paste";
    case "process":
      return "privateDomain.send.phase.process";
    default:
      return null;
  }
}

/**
 * Stable suggest failure codes → the catalog line that explains them, or
 * `null` when the code has no specific line (the view then falls back to the
 * generic copy instead of leaving a raw `WECHAT_*` string on screen).
 *
 * The renderer-keys scan only reads literal `t("…")` calls, so these keys are
 * invisible to it; `wechat-suggest-reason-copy.test.mjs` closes that gap by
 * proving every mapped key resolves to copy in all nine catalogs.
 */
export function suggestReasonCopyKey(errorCode: string): string | null {
  switch (errorCode) {
    case "WECHAT_SUGGEST_UNAVAILABLE":
      return "privateDomain.send.suggestReason.unavailable";
    case "WECHAT_SUGGEST_CANCELLED":
      return "privateDomain.send.suggestReason.cancelled";
    case "WECHAT_SUGGEST_TIMEOUT":
      return "privateDomain.send.suggestReason.timeout";
    case "WECHAT_SUGGEST_LIMIT":
      return "privateDomain.send.suggestReason.limit";
    case "WECHAT_SUGGEST_EMPTY":
      return "privateDomain.send.suggestReason.empty";
    case "WECHAT_SUGGEST_TOO_LONG":
      return "privateDomain.send.suggestReason.tooLong";
    case "WECHAT_SUGGEST_FAILED":
      return "privateDomain.send.suggestReason.failed";
    case "WECHAT_NOT_CONNECTED":
      return "privateDomain.send.suggestReason.notConnected";
    case "WECHAT_RESTARTING":
      return "privateDomain.send.suggestReason.restarting";
    default:
      return null;
  }
}

/**
 * The thread's guarded send row (Phase B1, default off).
 *
 * The view only renders the per-conversation state it receives: drafts,
 * verdicts, and errors are keyed by conversation in `send-composer-state`, so
 * switching threads can neither move a draft nor show another conversation's
 * verdict. Main still re-checks the flag, the shift, the guards, and verifies
 * the send; this row never assumes success.
 *
 * The reply-suggestion surface shares the row: the Suggest control sits before
 * Send and becomes Cancel while a run is in flight, and a ready draft previews
 * above the input with its model label and Insert / Copy / Regenerate /
 * Dismiss. Insert is the operator's explicit choice: it replaces the draft and
 * moves focus into the input, while the preview alone never fills the textarea
 * and never sends. A failed run renders its stable reason beside the same
 * input. When the guarded send itself is off or paused, the draft, suggestion,
 * and copy actions stay available so the operator can send the copied text in
 * WeChat directly; only Send is disabled.
 */
export function ThreadSendComposerView({
  text,
  busy,
  status,
  errorCode = null,
  phase = null,
  auditFailed = false,
  disabledReason = null,
  enterToSend = true,
  suggestBusy = false,
  suggestError = null,
  suggestion = null,
  onTextChange,
  onSend,
  onSuggest,
  onCancelSuggest,
  onInsertSuggestion,
  onCopySuggestion,
  onDismissSuggestion,
}: {
  text: string;
  busy: boolean;
  status: SendComposerStatus;
  errorCode?: string | null;
  phase?: string | null;
  auditFailed?: boolean;
  disabledReason?: SendDisabledReason | null;
  enterToSend?: boolean;
  suggestBusy?: boolean;
  suggestError?: string | null;
  suggestion?: ReplySuggestion | null;
  onTextChange: (value: string) => void;
  onSend: () => void;
  onSuggest?: () => void;
  onCancelSuggest?: () => void;
  onInsertSuggestion?: () => void;
  onCopySuggestion?: () => void;
  onDismissSuggestion?: () => void;
}) {
  const { t } = useTranslation();
  // Insert moves the caret into the draft it just replaced, so the operator
  // can keep editing without reaching for the pointer.
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const sendBlocked = disabledReason !== null;
  const disabled = sendBlocked || busy || text.trim().length === 0;
  const reasonKey = sendReasonCopyKey(errorCode);
  const phaseKey = sendPhaseCopyKey(phase);
  const verdictKey =
    status === "failed"
      ? (reasonKey ?? phaseKey ?? "privateDomain.send.failed")
      : status === null
        ? null
        : `privateDomain.send.${status}`;
  // The suggestion surface appears only when the caller wires its actions, so
  // an unwired row (tests, SSR frames) stays the plain send composer.
  const suggestWired = onSuggest !== undefined && onCancelSuggest !== undefined;
  const suggestionHasDraft =
    suggestion !== null && suggestion.draft.trim().length > 0;
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!composerSubmits(event, enterToSend)) return;
    event.preventDefault();
    if (!disabled) onSend();
  };
  const handleInsertSuggestion = () => {
    onInsertSuggestion?.();
    textareaRef.current?.focus();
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
      {disabledReason === null ? null : (
        <p className="wechat-send-composer-notice" role="status">
          <span>{t(`privateDomain.send.disabled.${disabledReason}`)}</span>
          <span>{t("privateDomain.send.manualCopyHint")}</span>
        </p>
      )}
      {suggestWired && (suggestBusy || suggestion !== null) ? (
        <div
          className="wechat-send-suggest-preview"
          role="region"
          aria-label={t("privateDomain.send.suggest")}
        >
          {suggestBusy || suggestion === null ? (
            <p className="wechat-send-suggest-status" role="status">
              {t("privateDomain.send.suggesting")}
            </p>
          ) : (
            <>
              {suggestionHasDraft ? (
                <p className="wechat-send-suggest-draft">{suggestion.draft}</p>
              ) : (
                <p className="wechat-send-suggest-draft is-empty">
                  {t("privateDomain.send.suggestEmpty")}
                </p>
              )}
              <div className="wechat-send-suggest-meta">
                <span className="wechat-send-suggest-model">
                  {t("privateDomain.send.suggestModel", {
                    provider: suggestion.providerId,
                    model: suggestion.modelId,
                  })}
                </span>
                <div className="wechat-send-suggest-actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    disabled={busy || !suggestionHasDraft}
                    onClick={handleInsertSuggestion}
                  >
                    {t("privateDomain.send.suggestInsert")}
                  </Button>
                  {onCopySuggestion === undefined ? null : (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={busy || !suggestionHasDraft}
                      onClick={onCopySuggestion}
                    >
                      {t("privateDomain.send.suggestCopy")}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={onSuggest}
                  >
                    {t("privateDomain.send.suggestRegenerate")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={onDismissSuggestion}
                  >
                    {t("privateDomain.send.suggestDismiss")}
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      ) : null}
      {suggestError === null ? null : (
        <p className="wechat-send-suggest-error" role="alert">
          {t(
            suggestReasonCopyKey(suggestError) ??
              "privateDomain.send.suggestError",
          )}
        </p>
      )}
      <Textarea
        ref={textareaRef}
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
      {suggestWired ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="wechat-send-composer-suggest"
          disabled={!suggestBusy && busy}
          onClick={suggestBusy ? onCancelSuggest : onSuggest}
        >
          {suggestBusy ? (
            t("privateDomain.send.suggestCancel")
          ) : (
            <>
              <IconSparkles size={14} aria-hidden />
              {t("privateDomain.send.suggest")}
            </>
          )}
        </Button>
      ) : null}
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
  onSuggest,
  onCancelSuggest,
  onInsertSuggestion,
  onCopySuggestion,
  onDismissSuggestion,
}: {
  entry: SendComposerEntry;
  onTextChange: (text: string) => void;
  onSend: () => void;
  onSuggest: () => void;
  onCancelSuggest: () => void;
  onInsertSuggestion: () => void;
  onCopySuggestion: () => void;
  onDismissSuggestion: () => void;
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
      phase={entry.phase}
      auditFailed={entry.auditFailed}
      disabledReason={disabledReason}
      enterToSend={enterToSend}
      suggestBusy={entry.suggestBusy}
      suggestError={entry.suggestError}
      suggestion={entry.suggestion}
      onTextChange={onTextChange}
      onSend={onSend}
      onSuggest={onSuggest}
      onCancelSuggest={onCancelSuggest}
      onInsertSuggestion={onInsertSuggestion}
      onCopySuggestion={onCopySuggestion}
      onDismissSuggestion={onDismissSuggestion}
    />
  );
}
