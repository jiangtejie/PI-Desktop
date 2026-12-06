import type { WechatMessageSummary } from "@pi-desktop/shared";

/**
 * Minimum silent gap before the thread starts a new time block. WeChat folds
 * consecutive chatter into one block; five minutes is the same threshold the
 * data workbench uses, so a fast exchange never grows a divider per message.
 */
export const MESSAGE_TIME_GAP_MS = 5 * 60 * 1000;

/**
 * One renderable row of the thread: a time divider or a message. The grouping
 * is pure so the visual rules (block boundaries, sender runs) stay testable
 * without the thread's DOM or scroll lifecycle.
 */
export type WechatThreadItem =
  | { type: "divider"; key: string; at: number }
  | {
      type: "message";
      key: string;
      message: WechatMessageSummary;
      /** The sender line renders only on the first row of a run. */
      showHead: boolean;
    };

function hasTime(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * Split a message page into time dividers and rows with their head lines.
 *
 * A row starts a run (and shows sender + time) at the first message, after an
 * invalid or missing timestamp, after a gap of at least five minutes, after a
 * system notice, or when the sender/direction changes. A system notice itself
 * never carries a head line. A valid gap inserts one divider at the boundary;
 * an invalid timestamp gets its own block but no divider, because a corrupt
 * moment must not claim a position on the time axis.
 */
export function groupWechatMessages(
  messages: WechatMessageSummary[],
): WechatThreadItem[] {
  const items: WechatThreadItem[] = [];
  let previous: WechatMessageSummary | null = null;
  for (const message of messages) {
    const validAt = hasTime(message.createdAt);
    const previousValid = previous !== null && hasTime(previous.createdAt);
    const gap =
      previous !== null && previousValid && validAt
        ? message.createdAt - previous.createdAt
        : null;
    const blockBoundary =
      previous === null || !validAt || !previousValid || (gap !== null && gap >= MESSAGE_TIME_GAP_MS);
    if (blockBoundary && validAt) {
      items.push({ type: "divider", key: `divider:${message.id}`, at: message.createdAt });
    }
    const sameRun =
      previous !== null &&
      previous.kind !== "other" &&
      message.kind !== "other" &&
      previous.sender === message.sender &&
      (previous.isSend ?? null) === (message.isSend ?? null);
    items.push({
      type: "message",
      key: message.id,
      message,
      showHead: message.kind !== "other" && (blockBoundary || !sameRun),
    });
    previous = message;
  }
  return items;
}
