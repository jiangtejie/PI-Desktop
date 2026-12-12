import {
  IPC,
  type WechatConversationExportRequest,
  type WechatExportFormat,
  type WechatSessionKind,
} from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { WechatConversationExport } from "../wechat-export";
import type { IpcRegistrar } from "./types";

/**
 * The admin-gated conversation export channel (P2-1a).
 *
 * Main owns every gate: the trusted main window, the field allowlist, and the
 * unlocked-admin window (checked inside the exporter before any conversation
 * read). The renderer supplies the conversation id, its display title, its
 * kind, and the format only — never a file path, an operator id, or the
 * message content.
 */

const EXPORT_FIELDS = [
  "sessionId",
  "sessionTitle",
  "sessionKind",
  "format",
] as const;
const MAX_SESSION_ID = 512;
const MAX_TITLE = 200;
const SESSION_KINDS: readonly WechatSessionKind[] = [
  "group",
  "direct",
  "official",
];

function exportError(code: string, message: string): Error {
  return Object.assign(new Error(message), { errorCode: code, code });
}

function invalidParams(message: string): Error {
  return exportError("INVALID_PARAMS", message);
}

function readFields(params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) {
    throw invalidParams("params must be an object");
  }
  const fields = params as Record<string, unknown>;
  for (const key of Object.keys(fields)) {
    if (!(EXPORT_FIELDS as readonly string[]).includes(key)) {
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

function readFormat(value: unknown): WechatExportFormat {
  if (value === "markdown" || value === "json" || value === "csv") return value;
  throw invalidParams("format must be markdown, json or csv");
}

function readSessionKind(value: unknown): WechatSessionKind | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" && (SESSION_KINDS as readonly string[]).includes(value)) {
    return value as WechatSessionKind;
  }
  throw invalidParams("sessionKind must be group, direct or official");
}

export function registerWechatExportIpc(options: {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  exporter: WechatConversationExport;
}): void {
  const { registrar, getMainWindow, exporter } = options;

  const assertSender = (event: IpcMainInvokeEvent): void => {
    registrar.assertMainWindowSender(event);
    const window = getMainWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw exportError("PERMISSION_DENIED", "renderer is not the main window");
    }
  };

  registrar.handleWithEvent(
    IPC.invoke.wechatExportConversation,
    async (event, params): Promise<unknown> => {
      assertSender(event);
      const fields = readFields(params);
      const sessionId = boundedText(fields, "sessionId", MAX_SESSION_ID);
      const sessionTitle = boundedText(fields, "sessionTitle", MAX_TITLE);
      const sessionKind = readSessionKind(fields.sessionKind);
      const format = readFormat(fields.format);
      const request: WechatConversationExportRequest = {
        sessionId,
        sessionTitle,
        ...(sessionKind ? { sessionKind } : {}),
        format,
      };
      return exporter.export(request);
    },
  );
}
