/**
 * Per-conversation state for the guarded send row.
 *
 * The row is only visible for the open thread, but its send keeps running
 * when the operator switches conversations. Drafts, the busy flag, the last
 * verdict, a policy error code, and an audit warning therefore belong to the
 * conversation id, never to the mounted component. A late verdict updates
 * only its own conversation; the switched-to draft and status stay untouched.
 */
import { readWechatErrorCode } from "../wechat-api";
import type { WechatSendOutcome } from "../wechat-send-api";

export type SendComposerStatus = WechatSendOutcome["status"] | null;

export type SendComposerEntry = {
  text: string;
  busy: boolean;
  status: SendComposerStatus;
  /** Stable Main error code for a thrown send (pause, limit, breaker, …). */
  errorCode: string | null;
  /** The message was sent but its audit row could not be written. */
  auditFailed: boolean;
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
  dispose(): void;
};

const EMPTY: SendComposerEntry = Object.freeze({
  text: "",
  busy: false,
  status: null,
  errorCode: null,
  auditFailed: false,
});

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
}): SendComposerStore {
  const entries = new Map<string, SendComposerEntry>();
  const listeners = new Set<() => void>();

  const get = (sessionId: string): SendComposerEntry =>
    entries.get(sessionId) ?? EMPTY;
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const write = (sessionId: string, patch: Partial<SendComposerEntry>) => {
    entries.set(sessionId, { ...get(sessionId), ...patch });
    emit();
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
        auditFailed: false,
      };
    }
    entries.set(sessionId, entry);
    emit();
    deps.onSendSettled?.(sessionId, entry);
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
    dispose() {
      // A StrictMode effect replay remounts the same store; dropping the
      // listeners is enough. The entries stay for that remount, and a late
      // verdict still reaches the disposed controller's no-op guards.
      listeners.clear();
    },
  };
}
