import {
  IPC,
  type WechatConversationExportResult,
  type WechatExportFormat,
  type WechatSessionKind,
} from "@pi-desktop/shared";
import { invokeWechat } from "./wechat-api";

/**
 * Renderer access to the admin-gated conversation export.
 *
 * Main owns the admin gate, the bounded read, the save dialog, the write, and
 * the audit row. This module only forwards the selected conversation's public
 * identity and the requested format.
 */

export type WechatConversationExportInput = {
  sessionId: string;
  sessionTitle: string;
  sessionKind?: WechatSessionKind;
  format: WechatExportFormat;
};

export function exportWechatConversation(
  input: WechatConversationExportInput,
): Promise<WechatConversationExportResult> {
  return invokeWechat<WechatConversationExportResult>(
    IPC.invoke.wechatExportConversation,
    input,
  );
}

/**
 * The thread head offers the export menu to an on-shift administrator. Main
 * still requires the unlocked-admin window on every export, so a locked or
 * lapsed renderer view can never widen access; the Main answer drives the
 * unlock hint.
 */
export function canExportWechatConversation(
  session: { role?: string | null } | null,
): boolean {
  return session?.role === "admin";
}

/** Literal catalog keys so the parity scan can resolve every mapped code. */
export function exportErrorCopyKey(code: string | null): string {
  switch (code) {
    case "WECHAT_EXPORT_EMPTY":
      return "privateDomain.export.empty";
    case "WECHAT_EXPORT_UNAVAILABLE":
      return "privateDomain.export.unavailable";
    case "WECHAT_EXPORT_WRITE_FAILED":
      return "privateDomain.export.writeFailed";
    case "WECHAT_AUTH_REQUIRED":
      return "privateDomain.export.authRequired";
    case "WECHAT_FORBIDDEN":
      return "privateDomain.export.forbidden";
    default:
      return "privateDomain.export.failed";
  }
}
