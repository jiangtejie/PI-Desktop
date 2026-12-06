import type { WechatContactSummary } from "@pi-desktop/shared";

/**
 * The row/detail title for one contact. A chatroom whose contact row carries
 * no local name would otherwise present its raw `…@chatroom` username as the
 * title; WeChat itself shows a group label there, so the directory does the
 * same and keeps the full username in the meta line and the detail field.
 */
export function contactTitle(
  contact: Pick<WechatContactSummary, "displayName" | "username" | "kind">,
  groupLabel: string,
): string {
  if (contact.displayName !== contact.username) return contact.displayName;
  if (contact.kind === "group" && contact.username.endsWith("@chatroom")) {
    return `${groupLabel} ${contact.username.replace(/@chatroom$/, "")}`;
  }
  return contact.displayName;
}
