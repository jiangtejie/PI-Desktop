import {
  IPC,
  type WechatConversationArchiveRequest,
  type WechatConversationArchiveResult,
} from "@pi-desktop/shared";
import { invokeWechat } from "./wechat-api";

/**
 * Renderer access to the admin-gated HTML archive. Main owns the unlocked
 * admin gate, the bounded read, local media/avatar collection, the save
 * dialog, the ZIP write, and the export audit row.
 */
export function exportWechatConversationArchive(
  input: WechatConversationArchiveRequest,
): Promise<WechatConversationArchiveResult> {
  return invokeWechat<WechatConversationArchiveResult>(
    IPC.invoke.wechatExportConversationArchive,
    input,
  );
}

/** Literal catalog keys so the parity scan can resolve every mapped code. */
export function archiveErrorCopyKey(code: string | null): string {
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
      return "privateDomain.export.archiveFailed";
  }
}
