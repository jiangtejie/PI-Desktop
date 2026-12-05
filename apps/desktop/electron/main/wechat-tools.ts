import type { WechatConnectionState, WechatToolErrorCode } from "@pi-desktop/shared";
import { isRecord, readErrorCode, WECHAT_TOOL_ERROR_CODES } from "./wechat-connection-contract";

/**
 * Electron-main executor for the native WeChat tool family (ADR 0349).
 *
 * host-core approves and dispatches a declared tool; this module is the single
 * place where one approved call becomes a WeChat data service request and an
 * answer host-core can consume:
 *
 * - arguments are validated again here, so a caller that skipped the sidecar's
 *   schema still cannot reach the service with a missing identity or an
 *   out-of-range window, and unrelated keys are dropped;
 * - the Task 9 controller's `ensureConnected()` runs first, because it owns the
 *   only lazy-start path and the single supervisor instance (spec §4.4);
 * - `{ text, image? }` becomes model content blocks;
 * - every failure maps to a stable code from the shared union (or the bridge's
 *   own `TOOL_FAILED` / `TOOL_NOT_FOUND` / `INVALID_ARGUMENT`). The service's
 *   `WECHAT_SERVICE_FAILED` fallback and any future unknown code never reach
 *   host-core, and no service message, path, key value, or message body is
 *   copied into the content.
 *
 * The service edge and the connection gate are injected by the composition
 * root. Keeping them out of this module keeps it importable in `node --test`
 * without Electron, and keeps the production supervisor/controller wiring in
 * one place.
 */

/** Main's own service budget; the shared bridge deadline is 150s. */
export const WECHAT_TOOL_SERVICE_TIMEOUT_MS = 60_000;

const TOOL_METHODS = {
  wechat_list_sessions: "tools.list_sessions",
  wechat_get_messages: "tools.get_messages",
  wechat_list_contacts: "tools.list_contacts",
  wechat_search_messages: "tools.search_messages",
  wechat_get_media: "tools.get_media",
} as const;

type WechatToolName = keyof typeof TOOL_METHODS;

const TOOL_LIMITS: Partial<Record<WechatToolName, number>> = {
  wechat_list_sessions: 100,
  wechat_get_messages: 50,
  wechat_list_contacts: 50,
  wechat_search_messages: 20,
};

/** Declared maximum for both tool queries, matching the sidecar schema. */
const TOOL_QUERY_MAX = 200;

export type WechatToolContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

/** Every code this executor may answer host-core with. */
export type WechatToolFailureCode =
  | WechatToolErrorCode
  | "TOOL_FAILED"
  | "TOOL_NOT_FOUND"
  | "INVALID_ARGUMENT";

export type WechatToolResult = {
  ok: boolean;
  content: WechatToolContentBlock[];
  errorCode?: WechatToolFailureCode;
};

/**
 * The part of the controller's status this executor needs. Kept structural so
 * the full `WechatConnectionStatus` is assignable and a test gate stays small.
 */
export type WechatConnectionGate = {
  state: WechatConnectionState;
  errorCode?: WechatToolErrorCode;
};

export type WechatToolExecutorDeps = {
  /** Task 9 controller gate; production wires the installed controller. */
  ensureConnected: () => Promise<WechatConnectionGate>;
  /** `callWechatService("tools.*")` in production. */
  callService: (method: string, params: unknown) => Promise<unknown>;
};

/** What `runtime/host.ts` depends on, so the receiver stays Electron-free. */
export type WechatToolExecutor = {
  execute(input: { toolName: string; args: unknown }): Promise<WechatToolResult>;
};

/** Short model-facing guidance; never a raw service message. */
const ERROR_HINTS: Partial<Record<WechatToolErrorCode, string>> = {
  WECHAT_NOT_CONNECTED: "Open Settings -> WeChat and connect an account.",
  WECHAT_KEY_INVALID: "Open Settings -> WeChat and re-import the key files.",
  WECHAT_KEY_PARTIAL: "Open Settings -> WeChat and re-import the key files.",
  WECHAT_INDEX_NOT_READY: "The WeChat message search index is unavailable.",
  WECHAT_IMAGE_KEY_REQUIRED: "Open Settings -> WeChat and import the image keys.",
  WECHAT_SECRET_UNAVAILABLE: "Open Settings -> WeChat and connect again.",
  WECHAT_RESTARTING: "The WeChat data service is restarting; retry the call.",
  WECHAT_TIMEOUT: "The WeChat data service timed out; retry the call.",
  WECHAT_UNSUPPORTED: "WeChat data access is only available on Windows.",
};

function failure(code: WechatToolFailureCode, message?: string): WechatToolResult {
  const hint = message ?? (ERROR_HINTS as Partial<Record<string, string>>)[code];
  const error = hint ? { code, message: hint } : { code };
  return {
    ok: false,
    errorCode: code,
    content: [{ type: "text", text: JSON.stringify({ error }) }],
  };
}

/** Known WeChat codes pass through; the service fallback and unknown do not. */
function stableFailureCode(value: unknown): WechatToolFailureCode {
  const code = readErrorCode(value);
  return code !== null && WECHAT_TOOL_ERROR_CODES.has(code)
    ? (code as WechatToolErrorCode)
    : "TOOL_FAILED";
}

type ParsedArgs = { ok: true; value: Record<string, unknown> } | { ok: false; message: string };

/**
 * Trimmed `query` off an already-record-checked argument object.
 *
 * A caller that skipped the sidecar schema may send anything, so only a string
 * becomes a query and an overlong one is refused, not truncated. `null` reads
 * as absent, like the service's own `params.query ?? ""`.
 */
function readQuery(input: Record<string, unknown>): { query: string; error?: string } {
  const raw = input.query;
  if (raw === undefined || raw === null) return { query: "" };
  if (typeof raw !== "string") return { query: "", error: "query must be a string" };
  const query = raw.trim();
  if (query.length > TOOL_QUERY_MAX) {
    return { query, error: `query must be at most ${TOOL_QUERY_MAX} characters` };
  }
  return { query };
}

/**
 * Second boundary for the five declared shapes. The service validates again;
 * this rejects before any process work and forwards only known fields.
 */
function parseArgs(toolName: WechatToolName, args: unknown): ParsedArgs {
  const input = args === undefined || args === null ? {} : args;
  if (!isRecord(input)) return { ok: false, message: "args must be an object" };
  const forwarded: Record<string, unknown> = {};
  const maxLimit = TOOL_LIMITS[toolName];
  if (maxLimit !== undefined && input.limit !== undefined) {
    const limit = input.limit;
    if (
      typeof limit !== "number" ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > maxLimit
    ) {
      return { ok: false, message: `limit must be an integer between 1 and ${maxLimit}` };
    }
    forwarded.limit = limit;
  }
  if (toolName === "wechat_list_contacts" || toolName === "wechat_search_messages") {
    const { query, error } = readQuery(input);
    if (error) return { ok: false, message: error };
    if (query) {
      forwarded.query = query;
    } else if (toolName === "wechat_search_messages") {
      // Contacts treat a blank query as "all contacts"; message search cannot.
      return { ok: false, message: "query required" };
    }
  }
  if (toolName === "wechat_get_messages") {
    const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
    if (!sessionId) return { ok: false, message: "sessionId required" };
    forwarded.sessionId = sessionId;
  }
  if (toolName === "wechat_get_media") {
    const mediaId = typeof input.mediaId === "string" ? input.mediaId.trim() : "";
    if (!mediaId) return { ok: false, message: "mediaId required" };
    forwarded.mediaId = mediaId;
  }
  return { ok: true, value: forwarded };
}

/**
 * `{ text, image? }` -> content blocks. The text block is always present; the
 * image block only for a non-empty base64 payload with a mime type, which is
 * the shape the runtime's image admission accepts.
 */
function contentBlocks(value: unknown): WechatToolContentBlock[] | null {
  const record = isRecord(value) ? value : null;
  const text = typeof record?.text === "string" ? record.text : JSON.stringify(record ?? null);
  if (typeof text !== "string") return null;
  const blocks: WechatToolContentBlock[] = [{ type: "text", text }];
  const image = isRecord(record?.image) ? record.image : null;
  if (
    image &&
    typeof image.data === "string" &&
    image.data.length > 0 &&
    typeof image.mimeType === "string" &&
    image.mimeType.length > 0
  ) {
    blocks.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }
  return blocks;
}

function connectionFailureCode(gate: WechatConnectionGate): WechatToolErrorCode {
  const code = gate.errorCode;
  return code !== undefined && WECHAT_TOOL_ERROR_CODES.has(code)
    ? (code as WechatToolErrorCode)
    : "WECHAT_NOT_CONNECTED";
}

export async function executeWechatTool(
  input: WechatToolExecutorDeps & { toolName: string; args: unknown },
): Promise<WechatToolResult> {
  // A plain property read would inherit Object.prototype names (`constructor`,
  // `toString`, ...), letting an undeclared name slip past this gate.
  if (!Object.hasOwn(TOOL_METHODS, input.toolName)) {
    return failure("TOOL_NOT_FOUND", "unknown WeChat tool");
  }
  const toolName = input.toolName as WechatToolName;
  const method = TOOL_METHODS[toolName];
  const parsed = parseArgs(toolName, input.args);
  if (!parsed.ok) return failure("INVALID_ARGUMENT", parsed.message);

  // Connect before touching the service: the controller owns lazy start, the
  // candidate/live switch, and the only supervisor instance. A gate failure is
  // answered with its own stable code and never reaches `callService`.
  let gate: WechatConnectionGate;
  try {
    gate = await input.ensureConnected();
  } catch (error) {
    return failure(stableFailureCode(error));
  }
  if (gate.state !== "connected") {
    return failure(connectionFailureCode(gate));
  }

  let result: unknown;
  try {
    result = await input.callService(method, parsed.value);
  } catch (error) {
    return failure(stableFailureCode(error));
  }
  // The service contract always answers data; an absent answer is a protocol
  // failure, not an empty successful read.
  if (result === undefined || result === null) return failure("TOOL_FAILED");
  const content = contentBlocks(result);
  if (content === null) return failure("TOOL_FAILED");
  return { ok: true, content };
}
