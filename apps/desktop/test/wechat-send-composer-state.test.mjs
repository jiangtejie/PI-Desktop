/**
 * Per-conversation send composer state.
 *
 * The guarded send row belongs to one conversation. Its draft, busy flag,
 * verdict, error code, and audit warning must not leak into another
 * conversation when the operator switches threads or when a verdict arrives
 * after the switch. The store is the seam; the React view only renders it.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { createSendComposerStore, sendReasonCopyKey, sendSettleDecision } =
  await import("../src/features/wechat/conversations/send-composer-state.ts");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("drafts and verdicts stay with their conversation", async () => {
  const calls = [];
  const store = createSendComposerStore({
    send: async (input) => {
      calls.push(input);
      return { status: "verified" };
    },
  });
  store.setText("a", "hello");
  store.setText("b", "beta draft");

  await store.submit("a", "Alpha");

  assert.deepEqual(calls, [{ sessionId: "a", sessionTitle: "Alpha", text: "hello" }]);
  assert.equal(store.get("a").text, "", "a verified send clears only its own body");
  assert.equal(store.get("a").status, "verified");
  assert.equal(store.get("b").text, "beta draft", "the other conversation keeps its draft");
  assert.equal(store.get("b").status, null);
  assert.equal(store.get("b").busy, false);
});

test("a busy conversation refuses a second submit until the first settles", async () => {
  const gate = deferred();
  let sends = 0;
  const store = createSendComposerStore({
    send: () => {
      sends += 1;
      return gate.promise;
    },
  });
  store.setText("a", "one");
  const first = store.submit("a", "Alpha");
  assert.equal(store.get("a").busy, true);

  await store.submit("a", "Alpha");
  assert.equal(sends, 1, "the second press does not send again");

  gate.resolve({ status: "verified" });
  await first;
  assert.equal(store.get("a").busy, false);
});

test("a thrown send keeps the body and exposes the policy code", async () => {
  const settled = [];
  const store = createSendComposerStore({
    send: async () => {
      throw Object.assign(new Error("paused"), { code: "WECHAT_SEND_PAUSED" });
    },
    onSendSettled: (sessionId, entry) => settled.push([sessionId, entry]),
  });
  store.setText("a", "hold on");

  await store.submit("a", "Alpha");

  const entry = store.get("a");
  assert.equal(entry.busy, false);
  assert.equal(entry.status, "failed");
  assert.equal(entry.errorCode, "WECHAT_SEND_PAUSED");
  assert.equal(entry.text, "hold on", "a failed send keeps the draft for a retry");
  assert.equal(settled.length, 1);
  assert.equal(settled[0][0], "a");
  assert.equal(settled[0][1].errorCode, "WECHAT_SEND_PAUSED");
});

test("a verdict that lands after a switch only touches its own conversation", async () => {
  const gate = deferred();
  const started = [];
  const settled = [];
  const store = createSendComposerStore({
    send: (input) =>
      input.sessionId === "a"
        ? gate.promise
        : Promise.resolve({ status: "verified" }),
    onSendStart: (sessionId) => started.push(sessionId),
    onSendSettled: (sessionId, entry) => settled.push([sessionId, entry.status]),
  });
  store.setText("a", "alpha body");
  store.setText("b", "beta body");
  const sendingA = store.submit("a", "Alpha");
  await store.submit("b", "Beta");
  store.setText("b", "newer beta draft");

  gate.resolve({ status: "missing" });
  await sendingA;

  assert.equal(store.get("a").status, "missing");
  assert.equal(store.get("a").busy, false);
  assert.equal(store.get("b").text, "newer beta draft", "the switched-to draft survives");
  assert.equal(store.get("b").status, "verified");
  assert.deepEqual(started, ["a", "b"]);
  assert.deepEqual(settled, [
    ["b", "verified"],
    ["a", "missing"],
  ]);
});

test("an audit warning rides the verdict without changing its status", async () => {
  const store = createSendComposerStore({
    send: async () => ({ status: "verified", auditFailed: true }),
  });
  store.setText("a", "hello");

  await store.submit("a", "Alpha");

  const entry = store.get("a");
  assert.equal(entry.status, "verified", "the message was sent");
  assert.equal(entry.auditFailed, true, "the missing ledger row is still visible");
});

test("empty and whitespace bodies never call the sender", async () => {
  let sends = 0;
  const store = createSendComposerStore({
    send: async () => {
      sends += 1;
      return { status: "verified" };
    },
  });
  store.setText("a", "   ");
  await store.submit("a", "Alpha");
  assert.equal(sends, 0);
  assert.equal(store.get("a").busy, false);
});

test("policy codes map to literal catalog keys and unknown codes fall back", () => {
  assert.equal(sendReasonCopyKey("WECHAT_SEND_PAUSED"), "privateDomain.send.reason.paused");
  assert.equal(sendReasonCopyKey("WECHAT_SEND_HALTED"), "privateDomain.send.reason.halted");
  assert.equal(
    sendReasonCopyKey("WECHAT_NOT_CONNECTED"),
    "privateDomain.send.reason.notConnected",
  );
  assert.equal(sendReasonCopyKey("WECHAT_TIMEOUT"), "privateDomain.send.reason.timeout");
  assert.equal(sendReasonCopyKey("NOT_A_SEND_CODE"), null);
  assert.equal(sendReasonCopyKey(null), null);
});

test("a settled send scrolls only the open, unfocused conversation", () => {
  const entry = {
    text: "",
    busy: false,
    status: "verified",
    errorCode: null,
    auditFailed: false,
  };
  assert.deepEqual(
    sendSettleDecision({
      sessionId: "a",
      entry,
      activeSessionId: "a",
      focused: false,
    }),
    { scrollToLatest: true, toastKey: null },
  );
  assert.deepEqual(
    sendSettleDecision({
      sessionId: "a",
      entry,
      activeSessionId: "a",
      focused: true,
    }),
    { scrollToLatest: false, toastKey: null },
  );
  assert.deepEqual(
    sendSettleDecision({
      sessionId: "b",
      entry,
      activeSessionId: "a",
      focused: false,
    }),
    { scrollToLatest: false, toastKey: null },
  );
});

test("a failure in a conversation the operator left raises a toast key", () => {
  const failed = (status, errorCode = null) => ({
    text: "kept",
    busy: false,
    status,
    errorCode,
    auditFailed: false,
  });
  assert.deepEqual(
    sendSettleDecision({
      sessionId: "b",
      entry: failed("failed", "WECHAT_SEND_PAUSED"),
      activeSessionId: "a",
      focused: false,
    }),
    { scrollToLatest: false, toastKey: "privateDomain.send.reason.paused" },
  );
  assert.deepEqual(
    sendSettleDecision({
      sessionId: "b",
      entry: failed("missing"),
      activeSessionId: "a",
      focused: false,
    }),
    { scrollToLatest: false, toastKey: "privateDomain.send.missing" },
  );
  assert.deepEqual(
    sendSettleDecision({
      sessionId: "b",
      entry: failed("verified"),
      activeSessionId: "a",
      focused: false,
    }),
    { scrollToLatest: false, toastKey: null },
  );
});
