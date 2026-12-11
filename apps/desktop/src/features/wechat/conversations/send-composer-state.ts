/**
 * Per-conversation state for the guarded send row.
 *
 * The row is only visible for the open thread, but its send keeps running
 * when the operator switches conversations. Drafts, the busy flag, the last
 * verdict, a policy error code, and an audit warning therefore belong to the
 * conversation id, never to the mounted component. A late verdict updates
 * only its own conversation; the switched-to draft and status stay untouched.
 *
 * The reply-suggestion lifecycle lives in the same per-conversation entry for
 * the same reason: a run keeps going when the operator switches threads, only
 * one request exists at a time in Main, and a suggestion that lands after a
 * switch must never fill the conversation on screen. Insert only ever
 * replaces its own draft — a suggestion is never sent automatically.
 */
import { readWechatErrorCode } from "../wechat-api";
import type { WechatSendOutcome } from "../wechat-send-api";

export type SendComposerStatus = WechatSendOutcome["status"] | null;

/** One reply-suggestion outcome, ready to preview and insert. */
export type ReplySuggestion = {
  draft: string;
  providerId: string;
  modelId: string;
  toolCalls: number;
};

export type SendComposerEntry = {
  text: string;
  busy: boolean;
  status: SendComposerStatus;
  /** Stable Main error code for a thrown send (pause, limit, breaker, …). */
  errorCode: string | null;
  /** The injector phase that failed (window, target, header, paste, …). */
  phase: string | null;
  /** The message was sent but its audit row could not be written. */
  auditFailed: boolean;
  /** A reply-suggestion run for this conversation is in flight. */
  suggestBusy: boolean;
  /** Stable `WECHAT_SUGGEST_*` code for a failed or cancelled run. */
  suggestError: string | null;
  /** The last suggestion that settled for this conversation. */
  suggestion: ReplySuggestion | null;
};

export type SendComposerInput = {
  sessionId: string;
  sessionTitle: string;
  text: string;
};

export type SendComposerStore = {
  get(sessionId: string): SendComposerEntry;
  subscribe(listener: () => void): () => void;
  setText(sessionId: string, text: string): void;
  submit(sessionId: string, sessionTitle: string): Promise<void>;
  /**
   * Starts a reply suggestion for the conversation. A supplied title is
   * trimmed; blank or over-long titles are omitted so the IPC bound is never
   * violated and Main falls back to its own probe.
   */
  suggest(sessionId: string, sessionTitle?: string): Promise<void>;
  /** Asks Main to abort the running suggestion; the settle owns the state. */
  cancelSuggest(sessionId: string): Promise<void>;
  /** Replaces the draft with the ready suggestion (never sends it). */
  insertSuggestion(sessionId: string): void;
  /** Drops the ready suggestion and its error. */
  dismissSuggestion(sessionId: string): void;
  dispose(): void;
};

const EMPTY: SendComposerEntry = Object.freeze({
  text: "",
  busy: false,
  status: null,
  errorCode: null,
  phase: null,
  auditFailed: false,
  suggestBusy: false,
  suggestError: null,
  suggestion: null,
});

/** The IPC rejects a supplied conversation title outside these bounds. */
const SUGGEST_TITLE_MAX = 200;

/**
 * A conversation title the suggest channel accepts. A blank or oversized
 * display title is omitted (the key must be absent, never `undefined`: Main
 * treats a present but malformed title as invalid instead of falling back).
 */
function normalizeSuggestTitle(title: string | undefined): string | undefined {
  if (title === undefined) return undefined;
  const trimmed = title.trim();
  if (trimmed.length === 0 || trimmed.length > SUGGEST_TITLE_MAX) {
    return undefined;
  }
  return trimmed;
}

/**
 * One send-policy failure code → the row that explains it. A thrown send
 * keeps its stable Main code; mapping it here turns "failed" into "paused",
 * "limit reached", or "breaker tripped".
 */
export function sendReasonCopyKey(
  errorCode: string | null | undefined,
): string | null {
  switch (errorCode) {
    case "WECHAT_SEND_PAUSED":
      return "privateDomain.send.reason.paused";
    case "WECHAT_SEND_DISABLED":
      return "privateDomain.send.reason.disabled";
    case "WECHAT_SEND_LIMIT":
      return "privateDomain.send.reason.limit";
    case "WECHAT_SEND_BURST":
      return "privateDomain.send.reason.burst";
    case "WECHAT_SEND_DUPLICATE":
      return "privateDomain.send.reason.duplicate";
    case "WECHAT_SEND_HALTED":
      return "privateDomain.send.reason.halted";
    case "WECHAT_RESTARTING":
      return "privateDomain.send.reason.restarting";
    case "WECHAT_NOT_CONNECTED":
      return "privateDomain.send.reason.notConnected";
    case "WECHAT_TIMEOUT":
      return "privateDomain.send.reason.timeout";
    case "PERMISSION_DENIED":
      return "privateDomain.send.reason.permission";
    default:
      return null;
  }
}

export type SendSettleDecision = {
  /** The settled conversation is open and not focused: follow the new tail. */
  scrollToLatest: boolean;
  /** A toast for a failure in a conversation the operator already left. */
  toastKey: string | null;
};

export function sendSettleDecision(input: {
  sessionId: string;
  entry: SendComposerEntry;
  activeSessionId: string | null;
  focused: boolean;
}): SendSettleDecision {
  const scrollToLatest =
    input.sessionId === input.activeSessionId && !input.focused;
  if (input.sessionId === input.activeSessionId) {
    return { scrollToLatest, toastKey: null };
  }
  const { status, errorCode } = input.entry;
  if (status === null || status === "verified") {
    return { scrollToLatest, toastKey: null };
  }
  return {
    scrollToLatest,
    toastKey:
      status === "failed"
        ? (sendReasonCopyKey(errorCode) ?? "privateDomain.send.failed")
        : `privateDomain.send.${status}`,
  };
}

export function createSendComposerStore(deps: {
  send: (input: SendComposerInput) => Promise<WechatSendOutcome>;
  onSendStart?: (sessionId: string) => void;
  onSendSettled?: (sessionId: string, entry: SendComposerEntry) => void;
  /** The guarded suggest channel; absent until the workbench wires it. */
  suggest?: (input: {
    sessionId: string;
    sessionTitle?: string;
  }) => Promise<ReplySuggestion>;
  cancelSuggest?: (input: { sessionId: string }) => Promise<unknown>;
  onSuggestionSettled?: (
    sessionId: string,
    entry: SendComposerEntry,
  ) => void;
}): SendComposerStore {
  const entries = new Map<string, SendComposerEntry>();
  const listeners = new Set<() => void>();

  const get = (sessionId: string): SendComposerEntry =>
    entries.get(sessionId) ?? EMPTY;
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const write = (
    sessionId: string,
    patch: Partial<SendComposerEntry>,
  ): SendComposerEntry => {
    const next = { ...get(sessionId), ...patch };
    entries.set(sessionId, next);
    emit();
    return next;
  };
  const setText = (sessionId: string, text: string) => {
    if (get(sessionId).text === text) return;
    write(sessionId, { text });
  };
  const submit = async (sessionId: string, sessionTitle: string) => {
    const current = get(sessionId);
    if (current.busy) return;
    const body = current.text.trim();
    if (body.length === 0) return;
    write(sessionId, {
      busy: true,
      status: null,
      errorCode: null,
      auditFailed: false,
    });
    deps.onSendStart?.(sessionId);
    let entry: SendComposerEntry;
    try {
      const result = await deps.send({ sessionId, sessionTitle, text: body });
      const latest = get(sessionId);
      entry = {
        ...latest,
        busy: false,
        status: result.status,
        errorCode: null,
        phase: result.phase ?? null,
        auditFailed: result.auditFailed === true,
        // The textarea is disabled while busy, so this body is still the
        // draft that was sent; a verified verdict clears it.
        ...(result.status === "verified" ? { text: "" } : {}),
      };
    } catch (error) {
      entry = {
        ...get(sessionId),
        busy: false,
        status: "failed",
        errorCode: readWechatErrorCode(error),
        phase: null,
        auditFailed: false,
      };
    }
    entries.set(sessionId, entry);
    emit();
    deps.onSendSettled?.(sessionId, entry);
  };
  const suggest = async (sessionId: string, sessionTitle?: string) => {
    const runSuggest = deps.suggest;
    if (runSuggest === undefined) return;
    if (get(sessionId).suggestBusy) return;
    write(sessionId, {
      suggestBusy: true,
      suggestError: null,
      suggestion: null,
    });
    const title = normalizeSuggestTitle(sessionTitle);
    let patch: Pick<SendComposerEntry, "suggestError" | "suggestion">;
    try {
      const result = await runSuggest({
        sessionId,
        ...(title === undefined ? {} : { sessionTitle: title }),
      });
      patch = { suggestError: null, suggestion: result };
    } catch (error) {
      patch = {
        suggestError: readWechatErrorCode(error) ?? "WECHAT_SUGGEST_FAILED",
        suggestion: null,
      };
    }
    // Only this conversation was written while the run was in flight; the
    // merge keeps a draft typed meanwhile and a fresher send verdict.
    const settled = write(sessionId, { ...patch, suggestBusy: false });
    deps.onSuggestionSettled?.(sessionId, settled);
  };
  const cancelSuggest = async (sessionId: string) => {
    const cancel = deps.cancelSuggest;
    if (cancel === undefined) return;
    if (!get(sessionId).suggestBusy) return;
    try {
      await cancel({ sessionId });
    } catch {
      // Best effort: a cancel that is itself refused leaves the Main run
      // live, and that run still settles on its own (result, the deadline,
      // or the next replacement), which owns this conversation's state.
    }
  };
  const insertSuggestion = (sessionId: string) => {
    const { suggestion } = get(sessionId);
    if (suggestion === null) return;
    write(sessionId, {
      text: suggestion.draft,
      suggestion: null,
      suggestError: null,
    });
  };
  const dismissSuggestion = (sessionId: string) => {
    const current = get(sessionId);
    if (current.suggestion === null && current.suggestError === null) return;
    write(sessionId, { suggestion: null, suggestError: null });
  };

  return {
    get,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setText,
    submit,
    suggest,
    cancelSuggest,
    insertSuggestion,
    dismissSuggestion,
    dispose() {
      // A StrictMode effect replay remounts the same store; dropping the
      // listeners is enough. The entries stay for that remount, and a late
      // verdict still reaches the disposed controller's no-op guards.
      listeners.clear();
    },
  };
}
