import {
  IPC,
  type WechatConversationArchiveRequest,
  type WechatSessionKind,
} from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { WechatConversationArchive } from "../wechat-conversation-archive";
import type { IpcRegistrar } from "./types";

/**
 * The admin-gated conversation HTML archive channel (P3-1a).
 *
 * Main owns the trusted-window check, the field allowlist, the bounded read,
 * the media/avatar collection, the save dialog, the ZIP write, and the export
 * audit row. The renderer supplies the conversation identity only; never a
 * path, an operator id, or content.
 */

const ARCHIVE_FIELDS = [
  "sessionId",
  "sessionTitle",
  "sessionKind",
  "textOnly",
] as const;
const MAX_SESSION_ID = 512;
const MAX_TITLE = 200;
const SESSION_KINDS: readonly WechatSessionKind[] = [
  "group",
  "direct",
  "official",
];

function invalidParams(message: string): Error {
  return Object.assign(new Error(message), {
    errorCode: "INVALID_PARAMS",
    code: "INVALID_PARAMS",
  });
}

function readFields(params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) {
    throw invalidParams("params must be an object");
  }
  const fields = params as Record<string, unknown>;
  for (const key of Object.keys(fields)) {
    if (!(ARCHIVE_FIELDS as readonly string[]).includes(key)) {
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

function readSessionKind(value: unknown): WechatSessionKind | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    typeof value === "string" &&
    (SESSION_KINDS as readonly string[]).includes(value)
  ) {
    return value as WechatSessionKind;
  }
  throw invalidParams("sessionKind must be group, direct or official");
}

function readTextOnly(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") {
    throw invalidParams("textOnly must be a boolean");
  }
  return value;
}

export function registerWechatConversationArchiveIpc(options: {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  exporter: WechatConversationArchive;
}): void {
  const { registrar, getMainWindow, exporter } = options;

  const assertSender = (event: IpcMainInvokeEvent): void => {
    registrar.assertMainWindowSender(event);
    const window = getMainWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw Object.assign(new Error("renderer is not the main window"), {
        errorCode: "PERMISSION_DENIED",
      });
    }
  };

  registrar.handleWithEvent(
    IPC.invoke.wechatExportConversationArchive,
    async (event, params): Promise<unknown> => {
      assertSender(event);
      const fields = readFields(params);
      const sessionId = boundedText(fields, "sessionId", MAX_SESSION_ID);
      const sessionTitle = boundedText(fields, "sessionTitle", MAX_TITLE);
      const sessionKind = readSessionKind(fields.sessionKind);
      const textOnly = readTextOnly(fields.textOnly);
      const request: WechatConversationArchiveRequest = {
        sessionId,
        sessionTitle,
        ...(sessionKind ? { sessionKind } : {}),
        ...(textOnly ? { textOnly: true } : {}),
      };
      return exporter.export(request);
    },
  );
}
