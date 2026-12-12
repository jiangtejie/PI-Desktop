import {
  IPC,
  type WechatAuditExportResult,
  type WechatExportFormat,
} from "@pi-desktop/shared";
import { invokeWechat } from "./wechat-api";

/**
 * Renderer access to the admin-gated audit-trail export.
 *
 * The Data page forwards its current operator scope and the format; Main owns
 * the unlocked-admin gate, the bounded host read, the save dialog, the write,
 * and the audit row.
 */

export type WechatAuditExportInput = {
  operatorId?: string;
  format: WechatExportFormat;
};

export function exportWechatAudit(
  input: WechatAuditExportInput,
): Promise<WechatAuditExportResult> {
  return invokeWechat<WechatAuditExportResult>(
    IPC.invoke.wechatExportAudit,
    input,
  );
}

/** The Data page offers export controls to administrators; Main re-checks. */
export function canExportWechatAudit(
  session: { role?: string | null } | null,
): boolean {
  return session?.role === "admin";
}

/** Literal catalog keys so the parity scan can resolve every mapped code. */
export function auditExportErrorCopyKey(code: string | null): string {
  switch (code) {
    case "WECHAT_EXPORT_EMPTY":
      return "privateDomain.data.exportEmpty";
    case "WECHAT_EXPORT_UNAVAILABLE":
      return "privateDomain.data.exportUnavailable";
    case "WECHAT_EXPORT_WRITE_FAILED":
      return "privateDomain.export.writeFailed";
    case "WECHAT_AUTH_REQUIRED":
      return "operators.errorAuthRequired";
    case "WECHAT_FORBIDDEN":
      return "operators.errorForbidden";
    default:
      return "privateDomain.data.exportFailed";
  }
}
