import { IPC, type WechatExportFormat } from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { WechatIssueExport } from "../wechat-issue-export";
import type { IpcRegistrar } from "./types";

/**
 * The admin-gated issue-ledger export channel (P2-1c).
 *
 * Main owns the trusted-window check, the field allowlist, the bounded host
 * read, and the unlocked admin gate (inside the exporter). The renderer
 * supplies only the format.
 */

const ISSUE_EXPORT_FIELDS = ["format"] as const;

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
    if (!(ISSUE_EXPORT_FIELDS as readonly string[]).includes(key)) {
      throw invalidParams(`unsupported parameter: ${key}`);
    }
  }
  return fields;
}

function readFormat(value: unknown): WechatExportFormat {
  if (value === "markdown" || value === "json" || value === "csv") return value;
  throw invalidParams("format must be markdown, json or csv");
}

export function registerWechatIssueExportIpc(options: {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  exporter: WechatIssueExport;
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
    IPC.invoke.wechatExportIssues,
    async (event, params): Promise<unknown> => {
      assertSender(event);
      const fields = readFields(params);
      const format = readFormat(fields.format);
      return exporter.export({ format });
    },
  );
}
