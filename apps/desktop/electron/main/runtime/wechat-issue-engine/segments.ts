import type { WechatMessageSummary } from "@pi-desktop/shared";

/** A pause of at least this long starts a new analysis segment. */
export const SEGMENT_GAP_MS = 15 * 60 * 1000;

/** Upper bound of messages handed to one analysis batch. */
export const MESSAGES_PER_BATCH = 200;

/** Watermark id lists stay bounded so a busy second cannot bloat the row. */
const WATERMARK_ID_LIMIT = 50;

/**
 * Split a session's messages into analysis batches. A batch ends when the next
 * message arrives at least {@link SEGMENT_GAP_MS} after its predecessor, or
 * when it already holds `maxPerBatch` messages. Messages are assumed to be in
 * ascending time order; the split itself never reorders them.
 */
export function segmentMessages(
  messages: WechatMessageSummary[],
  maxPerBatch = MESSAGES_PER_BATCH,
): WechatMessageSummary[][] {
  const batches: WechatMessageSummary[][] = [];
  let current: WechatMessageSummary[] = [];
  for (const message of messages) {
    const previous = current.at(-1);
    const boundary =
      previous === undefined ||
      message.createdAt - previous.createdAt >= SEGMENT_GAP_MS ||
      current.length >= maxPerBatch;
    if (boundary && current.length > 0) {
      batches.push(current);
      current = [];
    }
    current.push(message);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * The next read watermark after analyzing `messages`: the newest moment plus
 * the ids recorded at that exact moment (bounded), so a later `since` read can
 * exclude already-analyzed rows without skipping same-moment siblings.
 */
export function nextWatermark(messages: WechatMessageSummary[]): {
  watermarkMs: number;
  ids: string[];
} {
  let watermarkMs = 0;
  for (const message of messages) {
    if (message.createdAt > watermarkMs) watermarkMs = message.createdAt;
  }
  if (watermarkMs === 0) return { watermarkMs: 0, ids: [] };
  return {
    watermarkMs,
    ids: messages
      .filter((message) => message.createdAt === watermarkMs)
      .slice(-WATERMARK_ID_LIMIT)
      .map((message) => message.id),
  };
}
