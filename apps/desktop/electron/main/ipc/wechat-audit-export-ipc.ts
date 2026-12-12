import { IPC, type WechatExportFormat } from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { WechatAuditExport } from "../wechat-audit-export";
import type { IpcRegistrar } from "./types";

/**
 * The admin-gated audit-trail export channel (P2-1b).
 *
 * Main owns the trusted-window check, the field allowlist, and the unlocked
 * admin gate (inside the exporter). The renderer supplies the optional
 * operator scope and the format only — never a path, an operator id for the
 * acting administrator, or ledger content.
 */

const AUDIT_EXPORT_FIELDS = ["operatorId", "format"] as const;
const MAX_OPERATOR_ID = 200;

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
    if (!(AUDIT_EXPORT_FIELDS as readonly string[]).includes(key)) {
      throw invalidParams(`unsupported parameter: ${key}`);
    }
  }
  return fields;
}

function readOperatorId(fields: Record<string, unknown>): string | undefined {
  const value = fields.operatorId;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw invalidParams("operatorId must be a string");
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > MAX_OPERATOR_ID) {
    throw invalidParams("operatorId out of bounds");
  }
  return trimmed;
}

function readFormat(value: unknown): WechatExportFormat {
  if (value === "markdown" || value === "json" || value === "csv") return value;
  throw invalidParams("format must be markdown, json or csv");
}

export function registerWechatAuditExportIpc(options: {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  exporter: WechatAuditExport;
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
    IPC.invoke.wechatExportAudit,
    async (event, params): Promise<unknown> => {
      assertSender(event);
      const fields = readFields(params);
      const operatorId = readOperatorId(fields);
      const format = readFormat(fields.format);
      return exporter.export({
        ...(operatorId ? { operatorId } : {}),
        format,
      });
    },
  );
}
