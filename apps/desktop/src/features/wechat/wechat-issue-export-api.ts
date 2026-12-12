import {
  IPC,
  type WechatExportFormat,
  type WechatIssueExportResult,
} from "@pi-desktop/shared";
import { invokeWechat } from "./wechat-api";

/**
 * Renderer access to the admin-gated issue-ledger export. Main owns the
 * unlocked-admin gate, the bounded host read, the save dialog, the write, and
 * the export audit row; the renderer supplies only the format.
 */
export function exportWechatIssues(
  format: WechatExportFormat,
): Promise<WechatIssueExportResult> {
  return invokeWechat<WechatIssueExportResult>(IPC.invoke.wechatExportIssues, {
    format,
  });
}

/** The Data page offers issue export to administrators; Main re-checks. */
export function canExportWechatIssues(
  session: { role?: string | null } | null,
): boolean {
  return session?.role === "admin";
}

/** Literal catalog keys so the parity scan can resolve every mapped code. */
export function issueExportErrorCopyKey(code: string | null): string {
  switch (code) {
    case "WECHAT_EXPORT_EMPTY":
      return "privateDomain.data.exportIssuesEmpty";
    case "WECHAT_EXPORT_UNAVAILABLE":
      return "privateDomain.data.exportIssuesUnavailable";
    case "WECHAT_EXPORT_WRITE_FAILED":
      return "privateDomain.export.writeFailed";
    case "WECHAT_AUTH_REQUIRED":
      return "operators.errorAuthRequired";
    case "WECHAT_FORBIDDEN":
      return "operators.errorForbidden";
    default:
      return "privateDomain.data.exportIssuesFailed";
  }
}
