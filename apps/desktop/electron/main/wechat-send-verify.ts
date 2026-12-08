import type { WechatMessageSummary } from "@pi-desktop/shared";

/**
 * Post-send verification against the local message store.
 *
 * The sender snapshots the visible message ids, runs the injector, then polls
 * the latest page: a fresh message from the account itself whose text matches
 * is `verified`; any other fresh self message is `unverified`; nothing new is
 * `missing`. We never compare WeChat's server timestamps to the local clock,
 * only message identity and a coarse not-before guard.
 */
export type SendVerifyVerdict = "verified" | "unverified" | "missing";

export function messageIdSet(messages: ReadonlyArray<WechatMessageSummary>): Set<string> {
  return new Set(messages.map((message) => message.id));
}

export function verifySendOutcome({
  beforeIds,
  after,
  text,
  notBefore,
}: {
  beforeIds: ReadonlySet<string>;
  after: ReadonlyArray<WechatMessageSummary>;
  text: string;
  notBefore: number;
}): SendVerifyVerdict {
  const wanted = text.trim();
  const freshSelf = after.filter(
    (message) =>
      message.isSend === true &&
      !beforeIds.has(message.id) &&
      message.createdAt >= notBefore - 2000,
  );
  if (freshSelf.length === 0) return "missing";
  return freshSelf.some((message) => message.text.trim() === wanted)
    ? "verified"
    : "unverified";
}
