import { createHash } from "node:crypto";
import { IPC, WECHAT_SEND_TEXT_MAX } from "@pi-desktop/shared";
import { evaluateSendPolicy } from "../wechat-send-policy";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { WechatSendRequest, WechatSendResult } from "../wechat-send-service";
import type { IpcRegistrar } from "./types";

type Host = {
  call<T>(method: string, params?: Record<string, unknown>): Promise<T>;
};

type OperatorSession = {
  requireSession(): Promise<{ operatorId: string }>;
};

const SEND_FIELDS = ["sessionId", "sessionTitle", "text"] as const;
const MAX_SESSION_ID = 512;
const MAX_TITLE = 200;
const MAX_TEXT = WECHAT_SEND_TEXT_MAX;

function sendError(code: string, message: string): Error {
  return Object.assign(new Error(message), { errorCode: code, code });
}

function invalidParams(message: string): Error {
  return sendError("INVALID_PARAMS", message);
}

function readFields(params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) {
    throw invalidParams("params must be an object");
  }
  const fields = params as Record<string, unknown>;
  for (const key of Object.keys(fields)) {
    if (!(SEND_FIELDS as readonly string[]).includes(key)) {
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
 * The guarded manual send channel (Phase B1, default off).
 *
 * Main is authoritative for both gates: the settings flag must be exactly
 * `true`, and an on-shift operator session must exist. Every attempt — sent,
 * rejected, or failed — writes one audit row bound to that operator. The
 * renderer never supplies an operator id, role, or the enable flag.
 */
export function registerWechatSendIpc(options: {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  getHost: () => Host | null;
  session: OperatorSession;
  send: (request: WechatSendRequest) => Promise<WechatSendResult>;
}): void {
  const { registrar, getMainWindow, getHost, session, send } = options;

  const assertSender = (event: IpcMainInvokeEvent): void => {
    registrar.assertMainWindowSender(event);
    const window = getMainWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw sendError("PERMISSION_DENIED", "renderer is not the main window");
    }
  };

  registrar.handleWithEvent(IPC.invoke.wechatSendMessage, async (event, params) => {
    assertSender(event);
    const fields = readFields(params);
    const sessionId = boundedText(fields, "sessionId", MAX_SESSION_ID);
    const sessionTitle = boundedText(fields, "sessionTitle", MAX_TITLE);
    const text = boundedText(fields, "text", MAX_TEXT);
    // Session first: a locked workstation learns nothing about the flag path.
    const acting = await session.requireSession();
    const host = getHost();
    if (!host) throw sendError("WECHAT_RESTARTING", "host unavailable");
    const settings = await host.call<{
      wechatSendEnabled?: unknown;
      wechatSendPaused?: unknown;
    }>("settings.get");
    if (settings?.wechatSendEnabled !== true) {
      throw sendError("WECHAT_SEND_DISABLED", "outbound sending is disabled");
    }
    if (settings?.wechatSendPaused === true) {
      throw sendError("WECHAT_SEND_PAUSED", "sending is paused workstation-wide");
    }

    const textHash = createHash("sha256").update(text).digest("hex").slice(0, 16);
    const settingsPolicy = settings as {
      wechatSendDailyLimit?: number;
      wechatSendBurstMax?: number;
      wechatSendDupMax?: number;
      wechatSendBreakerResetAt?: number;
    };
    const history = await host.call<{ rows?: unknown[] }>("wechat.audit.list", {
      limit: 500,
    });
    const verdict = evaluateSendPolicy({
      now: Date.now(),
      settings: {
        dailyLimit: settingsPolicy.wechatSendDailyLimit,
        burstMax: settingsPolicy.wechatSendBurstMax,
        duplicateMax: settingsPolicy.wechatSendDupMax,
        breakerResetAt: settingsPolicy.wechatSendBreakerResetAt,
      },
      rows: (Array.isArray(history?.rows) ? history.rows : []).map((row) => {
        const record = (row ?? {}) as Record<string, unknown>;
        let textHash: string | undefined;
        if (typeof record.payload === "string") {
          try {
            const parsed = JSON.parse(record.payload) as { textHash?: unknown };
            if (typeof parsed.textHash === "string") textHash = parsed.textHash;
          } catch {
            // A malformed historical payload simply carries no hash.
          }
        }
        return {
          kind: String(record.kind ?? ""),
          status: String(record.status ?? ""),
          conversationId:
            typeof record.conversationId === "string" ? record.conversationId : undefined,
          createdAt: Number(record.createdAt ?? 0),
          textHash,
        };
      }),
      sessionId,
      textHash,
    });
    if (!verdict.ok) {
      throw sendError(
        verdict.reason === "daily_limit"
          ? "WECHAT_SEND_LIMIT"
          : verdict.reason === "burst"
            ? "WECHAT_SEND_BURST"
            : verdict.reason === "duplicate"
              ? "WECHAT_SEND_DUPLICATE"
              : "WECHAT_SEND_HALTED",
        `sending blocked by policy: ${verdict.reason}`,
      );
    }
    const result = await send({ sessionId, sessionTitle, text });
    const status = result.status;
    const reasonCode =
      result.status === "rejected"
        ? result.reason
        : result.status === "failed"
          ? result.phase
          : undefined;
    const auditRow = {
      kind: "send",
      operatorId: acting.operatorId,
      conversationId: sessionId,
      decisionId: undefined,
      messageId: undefined,
      status,
      reasonCode,
      payload: JSON.stringify({
        phase: "phase" in result ? result.phase : undefined,
        textHash,
      }),
      at: Date.now(),
    };
    let auditFailed = false;
    try {
      try {
        await host.call("wechat.audit.append", auditRow);
      } catch {
        // One immediate retry: the ledger is the send guards' shared memory,
        // and a dropped row silently weakens every later limit and breaker.
        // The ledger has no idempotency key: if the first append committed but
        // its reply was lost, the retry writes a second row. Overcounting a
        // send is the safe bias because it can only tighten a guard.
        await host.call("wechat.audit.append", auditRow);
      }
    } catch {
      // The message was already sent; reporting the send as failed would
      // invite a duplicate. Surface the missing row instead.
      auditFailed = true;
    }
    return auditFailed ? { ...result, auditFailed: true } : result;
  });
}
