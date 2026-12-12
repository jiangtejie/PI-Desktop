import { basename, join } from "node:path";
import type {
  WechatConversationExportRequest,
  WechatConversationExportResult,
  WechatExportFormat,
  WechatMessageAppType,
  WechatMessageKind,
  WechatMessageSummary,
  WechatSessionKind,
} from "@pi-desktop/shared";

/**
 * Conversation audit export (P2-1a).
 *
 * One bounded local message window becomes a Markdown or JSON document. The
 * formatter is pure and deterministic; the service owns only the injected
 * side effects (admin gate, data read, save dialog, file write, audit append),
 * so the security order and the audit payload are testable without Electron.
 *
 * The document never carries raw appmsg XML, internal media handles, key
 * material, or remote URLs: structured rich semantics are projected into
 * readable text, media rows become labels, and path/ID fields outside the
 * explicit projection are dropped by the per-message mapper.
 */

export const WECHAT_EXPORT_MESSAGE_LIMIT = 500;
export const WECHAT_EXPORT_SCHEMA_VERSION = 1;

const MAX_FILE_STEM = 60;
const MESSAGE_KINDS: readonly WechatMessageKind[] = [
  "text",
  "image",
  "voice",
  "video",
  "file",
  "other",
];
const APP_TYPES: readonly WechatMessageAppType[] = [
  "transfer",
  "red_packet",
  "mini_program",
  "live",
  "video_channel",
];
const APP_LABELS: Record<WechatMessageAppType, string> = {
  transfer: "transfer",
  red_packet: "red packet",
  mini_program: "mini program",
  live: "live",
  video_channel: "video channel",
};
const XML_TAG = /<[a-z!/?][^>]*>/i;

export type WechatExportDocument = {
  session: { id: string; title: string; kind?: WechatSessionKind };
  messages: WechatMessageSummary[];
  exportedAt: number;
  appVersion: string;
};

export type WechatExportDialogChoice = {
  canceled: boolean;
  filePath?: string;
};

/**
 * The shared save-dialog / write / audit-append stage used by both export
 * slices. The policy lives in one place: a cancel or a failed write writes
 * nothing, a failed audit append never fails the saved file, and the write
 * error stays the stable `WECHAT_EXPORT_WRITE_FAILED` code.
 */
export type WechatExportFileDeps = {
  showSaveDialog(options: {
    title: string;
    defaultPath: string;
    filters: { name: string; extensions: string[] }[];
  }): Promise<WechatExportDialogChoice>;
  writeFile(filePath: string, content: string | Uint8Array): Promise<void>;
  appendAudit(entry: Record<string, unknown>): Promise<void>;
  defaultDirectory: string;
};

export type WechatExportFileRequest = {
  /** Native dialog title (Main-owned English). */
  title: string;
  suggestedName: string;
  content: string | Uint8Array;
  filters: { name: string; extensions: string[] }[];
  auditEntry: Record<string, unknown>;
};

export type WechatExportFileResult =
  | { status: "saved"; fileName: string; auditFailed?: true }
  | { status: "canceled" };

export async function saveWechatExportFile(
  deps: WechatExportFileDeps,
  request: WechatExportFileRequest,
): Promise<WechatExportFileResult> {
  let choice: WechatExportDialogChoice;
  try {
    choice = await deps.showSaveDialog({
      title: request.title,
      defaultPath: join(deps.defaultDirectory, request.suggestedName),
      filters: request.filters,
    });
  } catch {
    throw exportError(
      "WECHAT_EXPORT_WRITE_FAILED",
      "the export file could not be created",
    );
  }
  if (
    choice.canceled ||
    typeof choice.filePath !== "string" ||
    choice.filePath === ""
  ) {
    return { status: "canceled" };
  }
  try {
    await deps.writeFile(choice.filePath, request.content);
  } catch {
    throw exportError(
      "WECHAT_EXPORT_WRITE_FAILED",
      "the export file could not be written",
    );
  }
  let auditFailed = false;
  try {
    await deps.appendAudit(request.auditEntry);
  } catch {
    // The file already exists; reporting the export as failed would invite a
    // duplicate. Surface the missing ledger row instead.
    auditFailed = true;
  }
  const fileName = basename(choice.filePath) || request.suggestedName;
  return auditFailed
    ? { status: "saved", fileName, auditFailed: true }
    : { status: "saved", fileName };
}

export type WechatConversationExportDeps = WechatExportFileDeps & {
  /** Main's unlocked-admin gate; runs before any conversation read. */
  requireAdmin(): Promise<{ operatorId: string }>;
  readMessages(params: { sessionId: string; limit: number }): Promise<unknown>;
  appVersion: string;
  now?: () => number;
};

export type WechatConversationExport = {
  export(request: WechatConversationExportRequest): Promise<WechatConversationExportResult>;
};

function exportError(code: string, message: string): Error {
  return Object.assign(new Error(message), { errorCode: code, code });
}

function unavailable(): Error {
  return exportError(
    "WECHAT_EXPORT_UNAVAILABLE",
    "the conversation could not be read for export",
  );
}

function exportStamp(at: number): string {
  const iso = new Date(at).toISOString();
  return `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 19).replace(/:/g, "")}`;
}

/**
 * A safe suggested file name: control characters and reserved path glyphs
 * become spaces, runs collapse, the stem is bounded on code points (never
 * splitting a surrogate pair), and the UTC export moment keeps repeated
 * exports from colliding.
 */
function exportFileStem(title: string): string {
  const cleaned = title
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
  return (
    Array.from(cleaned).slice(0, MAX_FILE_STEM).join("").trim() ||
    "wechat-conversation"
  );
}

export function exportFileName(
  title: string,
  format: WechatExportFormat,
  at: number,
): string {
  const extension =
    format === "json" ? "json" : format === "csv" ? "csv" : "md";
  return `${exportFileStem(title)}-${exportStamp(at)}.${extension}`;
}

/** Save-dialog filters for one text format, shared by all three exports. */
export function exportFormatFilters(
  format: WechatExportFormat,
): { name: string; extensions: string[] }[] {
  if (format === "json") return [{ name: "JSON", extensions: ["json"] }];
  if (format === "csv") return [{ name: "CSV", extensions: ["csv"] }];
  return [{ name: "Markdown", extensions: ["md"] }];
}

/** The HTML archive is one ZIP; the stem keeps the sanitized-title rule. */
export function exportZipFileName(title: string, at: number): string {
  return `${exportFileStem(title)}-${exportStamp(at)}.zip`;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Number.isInteger(kb) ? kb : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

/**
 * Readable text for one row. Structured semantics come first; card and file
 * rows never echo their raw appmsg body, media rows become labels, and an
 * unknown row that still looks like XML collapses to its kind label.
 */
function messageBody(message: WechatMessageSummary): string {
  if (message.quote) {
    const context = message.quote.text
      ? `${message.quote.sender}: ${message.quote.text}`
      : message.quote.sender;
    return `[quote ${context}] ${message.text}`.trim();
  }
  if (message.forward) {
    const title = message.forward.title ? `: ${message.forward.title}` : "";
    const preview = message.forward.preview.join(" / ");
    return `[forward ${message.forward.count}${title}] ${preview}`.trim();
  }
  if (message.app) {
    const detail = [message.app.title, message.app.description]
      .filter(Boolean)
      .join(" · ");
    const label = APP_LABELS[message.app.type];
    return detail ? `[${label}] ${detail}` : `[${label}]`;
  }
  if (message.system) return `[system] ${message.system.text}`.trim();
  if (message.card) {
    const description = message.card.description
      ? ` · ${message.card.description}`
      : "";
    return `[link] ${message.card.title}${description}`;
  }
  if (message.file) {
    const size =
      message.file.sizeBytes === undefined
        ? ""
        : ` (${formatSize(message.file.sizeBytes)})`;
    return `[file] ${message.file.name}${size}`;
  }
  if (message.sticker) return "[sticker]";
  switch (message.kind) {
    case "image":
      return "[image]";
    case "voice":
      return "[voice]";
    case "video":
      return message.videoDurationSec === undefined
        ? "[video]"
        : `[video ${message.videoDurationSec}s]`;
    case "file":
      return "[file]";
    default:
      break;
  }
  const text = message.text.trim();
  if (text === "") return "[empty]";
  if (message.kind === "other" && XML_TAG.test(text)) return "[other]";
  return text;
}

export function formatWechatExportMarkdown(
  document: WechatExportDocument,
): string {
  const source = document.session.kind
    ? `WeChat conversation (${document.session.kind})`
    : "WeChat conversation";
  const lines = [
    `# ${oneLine(document.session.title)}`,
    "",
    `- Exported: ${new Date(document.exportedAt).toISOString()}`,
    `- Source: ${source}`,
    `- Messages: ${document.messages.length}`,
    "",
    "---",
    "",
  ];
  for (const message of document.messages) {
    const direction =
      typeof message.isSend === "boolean"
        ? message.isSend
          ? "out"
          : "in"
        : "unknown";
    lines.push(
      `## ${new Date(message.createdAt).toISOString()} · ${oneLine(message.sender)} · ${direction}`,
      "",
    );
    for (const line of messageBody(message).split(/\r?\n/)) {
      lines.push(`> ${line}`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function formatWechatExportJson(document: WechatExportDocument): string {
  const messages = document.messages.map((message) => ({
    id: message.id,
    sender: message.sender,
    ...(typeof message.isSend === "boolean" ? { isSend: message.isSend } : {}),
    kind: message.kind,
    createdAt: new Date(message.createdAt).toISOString(),
    text: messageBody(message),
    ...(message.quote ? { quote: message.quote } : {}),
    ...(message.forward ? { forward: message.forward } : {}),
    ...(message.app ? { app: message.app } : {}),
    ...(message.system ? { system: message.system } : {}),
    ...(message.sticker ? { sticker: message.sticker } : {}),
    ...(message.card ? { card: message.card } : {}),
    ...(message.file ? { file: message.file } : {}),
    ...(message.mediaKind ? { mediaKind: message.mediaKind } : {}),
    ...(message.videoDurationSec !== undefined
      ? { videoDurationSec: message.videoDurationSec }
      : {}),
  }));
  const payload = {
    schemaVersion: WECHAT_EXPORT_SCHEMA_VERSION,
    exportedAt: new Date(document.exportedAt).toISOString(),
    appVersion: document.appVersion,
    session: document.session,
    messageCount: messages.length,
    messages,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function csvRow(values: string[]): string {
  return values.map(csvCell).join(",");
}

/** One row per message; rich semantics use the same flat projection. */
export function formatWechatExportCsv(
  document: WechatExportDocument,
): string {
  const rows = [
    "Time,Sender,Direction,Kind,Text",
    ...document.messages.map((message) =>
      csvRow([
        new Date(message.createdAt).toISOString(),
        message.sender,
        typeof message.isSend === "boolean"
          ? message.isSend
            ? "out"
            : "in"
          : "unknown",
        message.kind,
        messageBody(message),
      ]),
    ),
  ];
  return `${rows.join("\r\n")}\r\n`;
}

export function formatWechatExport(
  document: WechatExportDocument,
  format: WechatExportFormat,
): string {
  if (format === "json") return formatWechatExportJson(document);
  if (format === "csv") return formatWechatExportCsv(document);
  return formatWechatExportMarkdown(document);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The service's messages are an internal boundary, but the export is a
 * durable artifact: map every row explicitly so unknown fields, raw bodies,
 * and malformed rows cannot slip into a file or an audit trail.
 */
function asMessage(value: unknown): WechatMessageSummary {
  if (!isRecord(value)) throw unavailable();
  const { id, sessionId, sender, kind, text, createdAt } = value;
  if (
    typeof id !== "string" ||
    typeof sessionId !== "string" ||
    typeof sender !== "string" ||
    !MESSAGE_KINDS.includes(kind as WechatMessageKind) ||
    typeof text !== "string" ||
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt)
  ) {
    throw unavailable();
  }
  const message: WechatMessageSummary = {
    id,
    sessionId,
    sender,
    kind: kind as WechatMessageKind,
    text,
    createdAt,
  };
  if (typeof value.isSend === "boolean") message.isSend = value.isSend;
  // Kept for the HTML archive (local media lookup and avatar lookup); the
  // text projections below never emit these internal handles.
  if (typeof value.senderUsername === "string") {
    message.senderUsername = value.senderUsername;
  }
  if (typeof value.mediaId === "string" && value.mediaId !== "") {
    message.mediaId = value.mediaId;
  }
  const quote = value.quote;
  if (
    isRecord(quote) &&
    typeof quote.sender === "string" &&
    typeof quote.text === "string"
  ) {
    message.quote = { sender: quote.sender, text: quote.text };
  }
  const forward = value.forward;
  if (
    isRecord(forward) &&
    typeof forward.count === "number" &&
    Array.isArray(forward.preview)
  ) {
    message.forward = {
      ...(typeof forward.title === "string" ? { title: forward.title } : {}),
      count: forward.count,
      preview: forward.preview.filter(
        (item): item is string => typeof item === "string",
      ),
    };
  }
  const app = value.app;
  if (isRecord(app) && APP_TYPES.includes(app.type as WechatMessageAppType)) {
    message.app = {
      type: app.type as WechatMessageAppType,
      ...(typeof app.title === "string" ? { title: app.title } : {}),
      ...(typeof app.description === "string"
        ? { description: app.description }
        : {}),
    };
  }
  const system = value.system;
  if (isRecord(system) && typeof system.text === "string") {
    message.system = { text: system.text };
  }
  const sticker = value.sticker;
  if (isRecord(sticker) && typeof sticker.animated === "boolean") {
    message.sticker = { animated: sticker.animated };
  }
  const card = value.card;
  if (isRecord(card) && typeof card.title === "string") {
    message.card = {
      title: card.title,
      ...(typeof card.description === "string"
        ? { description: card.description }
        : {}),
    };
  }
  const file = value.file;
  if (isRecord(file) && typeof file.name === "string") {
    message.file = {
      name: file.name,
      ...(typeof file.extension === "string"
        ? { extension: file.extension }
        : {}),
      ...(typeof file.sizeBytes === "number"
        ? { sizeBytes: file.sizeBytes }
        : {}),
    };
  }
  if (
    value.mediaKind === "image" ||
    value.mediaKind === "voice" ||
    value.mediaKind === "video"
  ) {
    message.mediaKind = value.mediaKind;
  }
  if (
    typeof value.videoDurationSec === "number" &&
    Number.isFinite(value.videoDurationSec)
  ) {
    message.videoDurationSec = value.videoDurationSec;
  }
  return message;
}

export function readWechatExportMessages(
  envelope: unknown,
): WechatMessageSummary[] {
  // Main's service supervisor already unwraps `{ ok, data }`, while the raw
  // data-service shape (and tests) may still carry it. Accept both; anything
  // else fails closed.
  const payload =
    isRecord(envelope) && envelope.ok === true && isRecord(envelope.data)
      ? envelope.data
      : envelope;
  if (!isRecord(payload) || !Array.isArray(payload.messages)) {
    throw unavailable();
  }
  return payload.messages.map(asMessage);
}

export function createWechatConversationExport(
  deps: WechatConversationExportDeps,
): WechatConversationExport {
  const now = deps.now ?? Date.now;
  return {
    async export(request) {
      // Admin first: a refused caller must not learn whether the conversation
      // exists, cannot read it, and cannot open a dialog.
      const acting = await deps.requireAdmin();
      let envelope: unknown;
      try {
        envelope = await deps.readMessages({
          sessionId: request.sessionId,
          limit: WECHAT_EXPORT_MESSAGE_LIMIT,
        });
      } catch {
        throw unavailable();
      }
      // The service returns the latest window in ascending order; an
      // over-long answer keeps its newest rows, never the oldest.
      const messages = readWechatExportMessages(envelope).slice(
        -WECHAT_EXPORT_MESSAGE_LIMIT,
      );
      if (messages.length === 0) {
        throw exportError(
          "WECHAT_EXPORT_EMPTY",
          "the conversation has no messages to export",
        );
      }
      const at = now();
      const document: WechatExportDocument = {
        session: {
          id: request.sessionId,
          title: request.sessionTitle,
          ...(request.sessionKind ? { kind: request.sessionKind } : {}),
        },
        messages,
        exportedAt: at,
        appVersion: deps.appVersion,
      };
      const content = formatWechatExport(document, request.format);
      const suggestedName = exportFileName(
        request.sessionTitle,
        request.format,
        at,
      );
      const saved = await saveWechatExportFile(deps, {
        title: "Export WeChat conversation",
        suggestedName,
        content,
        filters: exportFormatFilters(request.format),
        auditEntry: {
          kind: "export",
          operatorId: acting.operatorId,
          conversationId: request.sessionId,
          status: "ok",
          reasonCode: "conversation",
          payload: JSON.stringify({
            format: request.format,
            messageCount: messages.length,
          }),
          at,
        },
      });
      if (saved.status === "canceled") return { status: "canceled" };
      const result = {
        status: "saved" as const,
        format: request.format,
        messageCount: messages.length,
        fileName: saved.fileName,
      };
      return saved.auditFailed ? { ...result, auditFailed: true } : result;
    },
  };
}
