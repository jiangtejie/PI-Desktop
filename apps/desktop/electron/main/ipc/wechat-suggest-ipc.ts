/**
 * The guarded reply-suggest channels (Reply Suggestions, stage B4).
 *
 * Main owns every gate: only the trusted main window may call, an on-shift
 * operator session must exist, and only the installed Main manager resolves a
 * provider, creates the hidden session, and drives the bounded turn. The
 * renderer supplies the target conversation and its display title only — never
 * an operator id, a model binding, or a hidden session id.
 *
 * The manager answers with a typed result or a typed error object; the error
 * branch rethrows with the same `errorCode` so the renderer's existing WeChat
 * error reader maps it to i18n copy.
 */
import { IPC } from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type {
  ReplySuggestError,
  ReplySuggestResult,
  WechatReplySuggestManager,
} from "../runtime/wechat-reply-suggest";
import type { IpcRegistrar } from "./types";

type OperatorSession = {
  requireSession(): Promise<{ operatorId: string }>;
};

const SUGGEST_FIELDS = ["sessionId", "sessionTitle"] as const;
const CANCEL_FIELDS = ["sessionId"] as const;
const MAX_SESSION_ID = 512;
const MAX_TITLE = 200;

function suggestError(code: string, message: string): Error {
  return Object.assign(new Error(message), { errorCode: code, code });
}

function invalidParams(message: string): Error {
  return suggestError("INVALID_PARAMS", message);
}

function readFields(params: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) {
    throw invalidParams("params must be an object");
  }
  const fields = params as Record<string, unknown>;
  for (const key of Object.keys(fields)) {
    if (!allowed.includes(key)) {
      throw invalidParams(`unsupported parameter: ${key}`);
    }
  }
  return fields;
}

function boundedText(
  fields: Record<string, unknown>,
  field: string,
  max: number,
): string {
  const value = fields[field];
  if (typeof value !== "string") throw invalidParams(`${field} required`);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max) {
    throw invalidParams(`${field} out of bounds`);
  }
  return trimmed;
}

/**
 * The renderer's conversation title. Absent is valid — the manager then probes
 * the transcript; present but malformed is not, because the title drives the
 * hidden session row and the prompt's target line.
 */
function optionalTitle(fields: Record<string, unknown>): string | undefined {
  if (!Object.hasOwn(fields, "sessionTitle")) return undefined;
  return boundedText(fields, "sessionTitle", MAX_TITLE);
}

export function registerWechatSuggestIpc(options: {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  session: OperatorSession;
  /** The installed Main manager; null only before composition completes. */
  getManager: () => WechatReplySuggestManager | null;
}): void {
  const { registrar, getMainWindow, session, getManager } = options;

  const assertSender = (event: IpcMainInvokeEvent): void => {
    registrar.assertMainWindowSender(event);
    const window = getMainWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw suggestError("PERMISSION_DENIED", "renderer is not the main window");
    }
  };

  registrar.handleWithEvent(IPC.invoke.wechatSuggestReply, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, SUGGEST_FIELDS);
    const sessionId = boundedText(fields, "sessionId", MAX_SESSION_ID);
    const sessionTitle = optionalTitle(fields);
    // Session first, mirroring the send channel: a locked workstation learns
    // nothing about the manager or the model binding.
    const acting = await session.requireSession();
    const manager = getManager();
    if (!manager) {
      throw suggestError("WECHAT_RESTARTING", "the reply-suggest manager is not installed");
    }
    const result: ReplySuggestResult | ReplySuggestError = await manager.suggest({
      sessionId,
      operatorId: acting.operatorId,
      ...(sessionTitle === undefined ? {} : { sessionTitle }),
    });
    if ("errorCode" in result) {
      throw suggestError(result.errorCode, result.message);
    }
    return result;
  });

  registrar.handleWithEvent(IPC.invoke.wechatSuggestReplyCancel, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, CANCEL_FIELDS);
    const sessionId = boundedText(fields, "sessionId", MAX_SESSION_ID);
    await session.requireSession();
    // No manager means no run could exist; cancelling is then a no-op success.
    getManager()?.cancel(sessionId);
    return { ok: true };
  });
}
