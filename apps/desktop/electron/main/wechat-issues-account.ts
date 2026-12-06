import { createHash } from "node:crypto";
import type { WechatConnectionStatus } from "@pi-desktop/shared";

/**
 * Opaque, stable identity for one connected WeChat account: a hash of the
 * selected data root. The raw path never reaches host-core or the renderer;
 * a reconnect or key replacement keeps the same data root and therefore the
 * same key, so smart-issue state survives it.
 *
 * Only a configured connection names an account. Without one there is no
 * account to scope issues to, so the caller gets `null` and must fail the
 * channel instead of deriving a key from an empty root.
 */
export function wechatAccountKey(
  status: Pick<WechatConnectionStatus, "dataRoot" | "configured">,
): string | null {
  const root = typeof status.dataRoot === "string" ? status.dataRoot.trim() : "";
  if (!root || status.configured !== true) return null;
  return createHash("sha256")
    .update(root.replace(/\\/g, "/").replace(/\/+$/, ""))
    .digest("hex")
    .slice(0, 32);
}
