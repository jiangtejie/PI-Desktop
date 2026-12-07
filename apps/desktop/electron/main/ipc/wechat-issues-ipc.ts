import { ErrorCodes, IPC } from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { WechatConnectionController } from "../wechat-connection";
import { controllerError } from "../wechat-connection-contract";
import { wechatAccountKey } from "../wechat-issues-account";
import type { IpcRegistrar } from "./types";

/**
 * Renderer-facing WeChat smart-issue channels (L1, read-only).
 *
 * Host-core owns the issue tables and validates every request again; Main's
 * job here is the trust boundary:
 *
 * - Every channel is pinned to the trusted main window.
 * - The account key is derived from the live connection (`controller.status`)
 *   and never read from renderer input; renderer fields outside each
 *   channel's allowlist are rejected before any host call.
 * - The status channel carries operator transitions only (open / done /
 *   archived). Engine-only writes (`stalled`, auto-done, follow-up flags) stay
 *   on the Main-to-host path that the engine owns.
 * - `analyze` runs the engine, not the host, and fails closed while the
 *   engine is not wired.
 */

/** The host call surface these channels proxy; the account key is injected. */
type Host = {
  call<T>(method: string, params?: Record<string, unknown>): Promise<T>;
};

/** The issue engine's manual entry point; the live engine arrives in Task 8. */
export type WechatIssueEngine = {
  analyzeNow(sessionId: string, sessionTitle: string): Promise<unknown>;
};

export type WechatIssuesIpcOptions = {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  controller: WechatConnectionController;
  getHost: () => Host | null;
  /** Null until the engine is wired; `analyze` then fails closed. */
  getEngine: () => WechatIssueEngine | null;
};

const LIST_FIELDS = ["sessionId", "statuses", "limit", "includeEvidence"] as const;
const WATCH_SET_FIELDS = ["sessionId", "sessionTitle", "watched"] as const;
const SET_STATUS_FIELDS = ["issueId", "status"] as const;
const ANALYZE_FIELDS = ["sessionId", "sessionTitle"] as const;

/** The only statuses an operator may write through the renderer channel. */
const OPERATOR_STATUSES = ["open", "done", "archived"] as const;

function invalidParams(message: string): Error {
  return Object.assign(new Error(message), {
    errorCode: ErrorCodes.INVALID_PARAMS,
    code: ErrorCodes.INVALID_PARAMS,
  });
}

/** Keeps only the channel's declared fields; anything else is a renderer bug. */
function readFields(params: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) {
    throw invalidParams("params must be an object");
  }
  const fields = params as Record<string, unknown>;
  for (const field of Object.keys(fields)) {
    if (!allowed.includes(field)) throw invalidParams(`unsupported parameter: ${field}`);
  }
  return fields;
}

function requireText(fields: Record<string, unknown>, field: string): string {
  const value = fields[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidParams(`${field} required`);
  }
  return value;
}

export function registerWechatIssuesIpc(options: WechatIssuesIpcOptions): void {
  const { registrar, getMainWindow, controller, getHost, getEngine } = options;

  const assertSender = (event: IpcMainInvokeEvent): void => {
    registrar.assertMainWindowSender(event);
    const window = getMainWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw Object.assign(new Error("renderer is not the main window"), {
        errorCode: "PERMISSION_DENIED",
      });
    }
  };

  /**
   * The key comes from the live connection, never from renderer input. A
   * disconnect or an unconfigured connection fails the channel closed before
   * the host is touched, so a stale renderer cannot address another account.
   */
  const requireAccountKey = async (): Promise<string> => {
    const status = await controller.status();
    const accountKey = wechatAccountKey(status);
    if (!accountKey) throw controllerError("WECHAT_NOT_CONNECTED", "connect WeChat first");
    return accountKey;
  };

  const requireHost = (): Host => {
    const host = getHost();
    if (!host) throw controllerError("WECHAT_RESTARTING", "host unavailable");
    return host;
  };

  registrar.handleWithEvent(IPC.invoke.wechatIssuesList, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, LIST_FIELDS);
    const query: Record<string, unknown> = {};
    if (fields.sessionId !== undefined) query.sessionId = requireText(fields, "sessionId");
    if (fields.statuses !== undefined) {
      const statuses = fields.statuses;
      if (!Array.isArray(statuses) || statuses.some((entry) => typeof entry !== "string")) {
        throw invalidParams("statuses must be an array of strings");
      }
      query.statuses = statuses;
    }
    if (fields.limit !== undefined) {
      const limit = fields.limit;
      if (typeof limit !== "number" || !Number.isFinite(limit)) {
        throw invalidParams("limit must be a number");
      }
      query.limit = limit;
    }
    if (fields.includeEvidence !== undefined) {
      const includeEvidence = fields.includeEvidence;
      if (typeof includeEvidence !== "boolean") {
        throw invalidParams("includeEvidence must be a boolean");
      }
      query.includeEvidence = includeEvidence;
    }
    const accountKey = await requireAccountKey();
    const host = requireHost();
    return host.call("wechat.issues.list", { accountKey, ...query });
  });

  registrar.handleWithEvent(IPC.invoke.wechatIssuesWatchList, async (event, params) => {
    assertSender(event);
    readFields(params, []);
    const accountKey = await requireAccountKey();
    const host = requireHost();
    return host.call("wechat.issues.watch.list", { accountKey });
  });

  registrar.handleWithEvent(IPC.invoke.wechatIssuesWatchSet, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, WATCH_SET_FIELDS);
    const sessionId = requireText(fields, "sessionId");
    const sessionTitle = requireText(fields, "sessionTitle");
    const watched = fields.watched;
    if (typeof watched !== "boolean") throw invalidParams("watched must be a boolean");
    const accountKey = await requireAccountKey();
    const host = requireHost();
    return host.call("wechat.issues.watch.set", { accountKey, sessionId, sessionTitle, watched });
  });

  registrar.handleWithEvent(IPC.invoke.wechatIssuesSetStatus, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, SET_STATUS_FIELDS);
    const issueId = requireText(fields, "issueId");
    const status = fields.status;
    // Stalled and the engine-only flags are deliberately not writable here;
    // the engine applies them through the host RPC it owns.
    if (typeof status !== "string" || !(OPERATOR_STATUSES as readonly string[]).includes(status)) {
      throw invalidParams("status must be open, done or archived");
    }
    const accountKey = await requireAccountKey();
    const host = requireHost();
    return host.call("wechat.issues.setStatus", { accountKey, issueId, status });
  });

  registrar.handleWithEvent(IPC.invoke.wechatIssuesAnalyze, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, ANALYZE_FIELDS);
    const sessionId = requireText(fields, "sessionId");
    const sessionTitle = requireText(fields, "sessionTitle");
    await requireAccountKey();
    const engine = getEngine();
    if (!engine) throw controllerError("WECHAT_RESTARTING", "the issue engine is unavailable");
    return engine.analyzeNow(sessionId, sessionTitle);
  });
}
