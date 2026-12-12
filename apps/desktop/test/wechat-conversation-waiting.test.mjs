/**
 * Waiting-for-reply rule (spec 06 §5.1/§6.1).
 *
 * The conversation list derives its waiting state from the session row's
 * last-message direction, never from inference: the service fills
 * `lastMessageIsSend`/`lastMessageKind` only when the caller asks for them, so
 * a row without them fails closed instead of claiming a wait. Official
 * accounts and system notices never wait, and a group waits only when it is
 * watched for smart issues or carries unread messages, so the filter stays a
 * reply queue instead of the whole account.
 *
 * Only synthetic sessions; no account data, keys, or real message bodies.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { isWaitingForReply, sortWaitingFirst } = await import(
  "../src/features/wechat/conversations/conversation-waiting.ts"
);

const NOW = 1_796_000_300_000;
const INBOUND = { lastMessageIsSend: false, lastMessageKind: "text" };
const NONE = new Set();

/** One session row as the service returns it with `includeLastDirection`. */
function session(overrides = {}) {
  return {
    id: "direct-1",
    title: "Li Wei",
    kind: "direct",
    unread: 0,
    lastMessageAt: NOW,
    ...INBOUND,
    ...overrides,
  };
}

test("a direct chat waits when its last message is inbound", () => {
  assert.equal(isWaitingForReply(session(), NONE), true);
  assert.equal(
    isWaitingForReply(session({ lastMessageIsSend: true }), NONE),
    false,
    "our own last word is not a wait",
  );
});

test("official accounts and system notices never wait", () => {
  assert.equal(
    isWaitingForReply(session({ kind: "official", unread: 5 }), NONE),
    false,
    "official accounts are never reply targets",
  );
  assert.equal(
    isWaitingForReply(session({ lastMessageKind: "other" }), NONE),
    false,
    "a system notice is not a customer message",
  );
  assert.equal(
    isWaitingForReply(
      session({ kind: "group", unread: 2, lastMessageKind: "other" }),
      new Set(["direct-1"]),
    ),
    false,
    "an unread or watched group still never waits on a notice",
  );
});

test("customer forwards, app cards, and stickers can wait; system events cannot", () => {
  assert.equal(
    isWaitingForReply(
      session({ lastMessageKind: "other", lastMessageSemantic: "forward" }),
      NONE,
    ),
    true,
    "a customer's forwarded chat is still a reply target",
  );
  assert.equal(
    isWaitingForReply(
      session({ lastMessageKind: "other", lastMessageSemantic: "app" }),
      NONE,
    ),
    true,
    "a transfer/red-packet card is a customer message",
  );
  assert.equal(
    isWaitingForReply(
      session({ lastMessageKind: "other", lastMessageSemantic: "sticker" }),
      NONE,
    ),
    true,
    "a sticker is a customer message",
  );
  assert.equal(
    isWaitingForReply(
      session({ lastMessageKind: "other", lastMessageSemantic: "system" }),
      NONE,
    ),
    false,
    "a system event never waits",
  );
});

test("groups wait only when watched or unread", () => {
  const group = session({ id: "group-1", kind: "group", unread: 0 });
  assert.equal(isWaitingForReply(group, NONE), false, "an idle group is not a reply queue row");
  assert.equal(
    isWaitingForReply({ ...group, unread: 2 }, NONE),
    true,
    "an unread inbound group message waits",
  );
  assert.equal(
    isWaitingForReply(group, new Set(["group-1"])),
    true,
    "a watched group waits even when read",
  );
  assert.equal(
    isWaitingForReply(group, new Set(["another-group"])),
    false,
    "another session's watch never counts",
  );
  assert.equal(
    isWaitingForReply({ ...group, lastMessageIsSend: true }, new Set(["group-1"])),
    false,
    "a watched group whose last word was ours does not wait",
  );
});

test("a row without a known direction never waits", () => {
  assert.equal(
    isWaitingForReply(
      session({ lastMessageIsSend: undefined, lastMessageKind: undefined }),
      NONE,
    ),
    false,
    "a row read without includeLastDirection fails closed",
  );
});

test("waiting sessions sort by longest wait first, ties keep input order", () => {
  const older = session({ id: "a", lastMessageAt: 1 });
  const middle = session({ id: "b", lastMessageAt: 2 });
  const tie = session({ id: "d", lastMessageAt: 2 });
  const newer = session({ id: "c", lastMessageAt: 3 });
  const input = [newer, tie, older, middle];

  assert.deepEqual(
    sortWaitingFirst(input).map((row) => row.id),
    ["a", "d", "b", "c"],
    "ascending lastMessageAt, stable on equal moments",
  );
  assert.deepEqual(
    input.map((row) => row.id),
    ["c", "d", "a", "b"],
    "the input array is never mutated",
  );
  assert.deepEqual(sortWaitingFirst([]), []);
});
