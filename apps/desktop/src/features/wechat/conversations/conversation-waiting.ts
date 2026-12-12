/**
 * Waiting-for-reply rule for the conversation list (spec 06 §5.1/§6.1).
 *
 * The waiting state is deterministic: a conversation waits when its last
 * message is inbound, it is not an official account or a system notice, and —
 * for groups — it is watched for smart issues or carries unread messages.
 * Everything reads the service's opt-in `lastMessageIsSend`/`lastMessageKind`
 * and semantic fields; a row without them (a read that did not ask, or a
 * thread that could not be read) fails closed instead of claiming a wait.
 *
 * `sortWaitingFirst` is the queue order: the longest wait first (ascending
 * `lastMessageAt`), stable on equal moments so the service's own order
 * survives ties. It never mutates the caller's array.
 *
 * Pure and framework-free: the list renders what these functions decide, and
 * tests exercise them without the preload bridge.
 */
import type { WechatSessionSummary } from "@pi-desktop/shared";

/** The row filter the conversation list offers above its rows. */
export type ConversationListFilter = "all" | "waiting";

export function isWaitingForReply(
  session: WechatSessionSummary,
  watched: ReadonlySet<string>,
): boolean {
  // Official accounts are never reply targets, and a system notice is not a
  // customer message; neither ever enters the reply queue. Forwarded chats,
  // app cards, and stickers are still customer messages, so an `other` kind
  // with one of those semantics can wait; an unsupported `other` fails closed.
  if (session.kind === "official") return false;
  if (session.lastMessageSemantic === "system") return false;
  if (
    session.lastMessageKind === "other" &&
    session.lastMessageSemantic === undefined
  ) {
    return false;
  }
  // Fail closed: only a known inbound last message waits. `undefined` is a
  // row read without the direction flag, or a thread the service skipped.
  if (session.lastMessageIsSend !== false) return false;
  // Groups are noise until they are watched or carry unread messages; a
  // direct chat always waits on an inbound last message.
  return session.kind !== "group" || watched.has(session.id) || session.unread > 0;
}

/**
 * Longest wait first: ascending last-message time, ties keep the input order
 * (the sort is stable), so the returned queue is deterministic. Returns a new
 * array; the caller's rows keep their service order.
 */
export function sortWaitingFirst(
  sessions: readonly WechatSessionSummary[],
): WechatSessionSummary[] {
  return [...sessions].sort((left, right) => left.lastMessageAt - right.lastMessageAt);
}
