import type { WechatMessageSummary } from "@pi-desktop/shared";
import type { SettleCandidate, SettleUpdate } from "./types.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/**
 * Rule-only settlement for open issues. Pure: no I/O, no clock reads — the
 * caller passes `now` and the per-session message window it has already read.
 *
 * - A reply is any message the connected account sent after the issue anchor.
 *   The newest one confirms the issue is being followed up.
 * - The customer tail is everything the customer sent after the last reply
 *   (or after the anchor when no reply is known yet).
 * - Silence: a reply exists, the customer has not spoken since, and enough
 *   quiet hours have passed → close unattended (`autoDone`).
 * - Stalled: the anchor is old enough and no reply was ever sent.
 */
export function settleIssues(
  issues: SettleCandidate[],
  messagesBySession: Map<string, WechatMessageSummary[]>,
  now: number,
  options: { autoCloseHours: number; stalledDays: number },
): SettleUpdate[] {
  const updates: SettleUpdate[] = [];
  for (const issue of issues) {
    if (issue.status !== "open") continue;
    const messages = messagesBySession.get(issue.sessionId) ?? [];
    let lastReply: WechatMessageSummary | undefined;
    for (const message of messages) {
      if (message.isSend !== true || message.createdAt <= issue.anchorAt) continue;
      if (lastReply === undefined || message.createdAt > lastReply.createdAt) lastReply = message;
    }
    const followUpAt = lastReply?.createdAt ?? issue.followUpAt;
    const followUp = followUpAt !== undefined;
    const customerTail = messages.filter(
      (message) => message.isSend !== true && message.createdAt > (followUpAt ?? issue.anchorAt),
    );
    if (
      followUpAt !== undefined &&
      options.autoCloseHours > 0 &&
      customerTail.length === 0 &&
      now - followUpAt >= options.autoCloseHours * HOUR
    ) {
      updates.push({
        issueId: issue.id,
        status: "done",
        followUp: true,
        followUpAt,
        autoDone: true,
        reason: "silence",
      });
      continue;
    }
    const stale = now - issue.anchorAt >= options.stalledDays * DAY;
    if (stale && !followUp) {
      updates.push({
        issueId: issue.id,
        status: "stalled",
        followUp: false,
        autoDone: false,
        reason: "stalled",
      });
      continue;
    }
    updates.push({
      issueId: issue.id,
      followUp,
      ...(followUpAt !== undefined ? { followUpAt } : {}),
      autoDone: issue.autoDone,
      reason: "follow",
    });
  }
  return updates;
}
