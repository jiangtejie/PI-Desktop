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

function suggestion(draft) {
  return { draft, providerId: "p", modelId: "m", toolCalls: 2 };
}

const EMPTY_ENTRY = {
  text: "",
  busy: false,
  status: null,
  errorCode: null,
  phase: null,
  auditFailed: false,
  suggestBusy: false,
  suggestError: null,
  suggestion: null,
};

test("a suggestion stays with its conversation and inserts into its draft", async () => {
  const store = createSendComposerStore({
    send: async () => ({ status: "verified" }),
    suggest: async ({ sessionId }) => suggestion(`draft for ${sessionId}`),
    cancelSuggest: async () => ({ ok: true }),
  });
  store.setText("a", "typed draft");

  await store.suggest("a", "Alpha");

  assert.deepEqual(store.get("a").suggestion, suggestion("draft for a"));
  assert.equal(store.get("a").suggestBusy, false);
  assert.equal(store.get("a").suggestError, null);
  assert.equal(store.get("a").text, "typed draft", "the preview never fills the draft by itself");
  assert.deepEqual(store.get("b"), EMPTY_ENTRY, "the other conversation keeps no suggestion");

  store.insertSuggestion("a");
  assert.equal(store.get("a").text, "draft for a", "insert replaces the draft");
  assert.equal(store.get("a").suggestion, null);
  assert.equal(store.get("a").suggestError, null);
  assert.deepEqual(store.get("b"), EMPTY_ENTRY);
});

test("a cancelled suggestion surfaces the cancel code only for its conversation", async () => {
  const store = createSendComposerStore({
    send: async () => ({ status: "verified" }),
    suggest: async ({ sessionId }) => {
      if (sessionId === "a") {
        throw Object.assign(new Error("cancelled"), {
          code: "WECHAT_SUGGEST_CANCELLED",
        });
      }
      return suggestion("kept draft");
    },
  });

  await store.suggest("a");
  await store.suggest("b");

  const cancelled = store.get("a");
  assert.equal(cancelled.suggestBusy, false);
  assert.equal(cancelled.suggestError, "WECHAT_SUGGEST_CANCELLED");
  assert.equal(cancelled.suggestion, null);
  assert.equal(store.get("b").suggestError, null, "the other run keeps its suggestion");
  assert.deepEqual(store.get("b").suggestion, suggestion("kept draft"));
});

test("dismiss clears the suggestion, and insert without one keeps the draft", async () => {
  const store = createSendComposerStore({
    send: async () => ({ status: "verified" }),
    suggest: async () => suggestion("ready draft"),
  });
  store.setText("a", "typed draft");
  await store.suggest("a");

  store.dismissSuggestion("a");
  assert.equal(store.get("a").suggestion, null);
  assert.equal(store.get("a").suggestError, null);
  assert.equal(store.get("a").text, "typed draft", "dismiss never touches the draft");

  store.insertSuggestion("a");
  assert.equal(store.get("a").text, "typed draft", "insert without a suggestion is a no-op");
});

test("dismiss also clears a failed suggestion's code", async () => {
  const store = createSendComposerStore({
    send: async () => ({ status: "verified" }),
    suggest: async () => {
      throw Object.assign(new Error("timeout"), {
        code: "WECHAT_SUGGEST_TIMEOUT",
      });
    },
  });
  await store.suggest("a");
  assert.equal(store.get("a").suggestError, "WECHAT_SUGGEST_TIMEOUT");

  store.dismissSuggestion("a");
  assert.equal(store.get("a").suggestError, null);
});

test("a suggestion failure without a stable code reports the fallback and a retry clears it", async () => {
  let attempts = 0;
  const store = createSendComposerStore({
    send: async () => ({ status: "verified" }),
    suggest: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("boom");
      return suggestion("second try");
    },
  });

  await store.suggest("a", "Alpha");
  assert.equal(store.get("a").suggestError, "WECHAT_SUGGEST_FAILED");
  assert.equal(store.get("a").suggestion, null);
  assert.equal(store.get("a").suggestBusy, false);

  await store.suggest("a", "Alpha");
  assert.equal(store.get("a").suggestError, null);
  assert.deepEqual(store.get("a").suggestion, suggestion("second try"));
});

test("a running suggestion refuses a second start but not another conversation's", async () => {
  const gates = { a: deferred(), b: deferred() };
  let starts = 0;
  const store = createSendComposerStore({
    send: async () => ({ status: "verified" }),
    suggest: ({ sessionId }) => {
      starts += 1;
      return gates[sessionId].promise;
    },
  });

  const runningA = store.suggest("a", "Alpha");
  assert.equal(store.get("a").suggestBusy, true);
  await store.suggest("a", "Alpha");
  assert.equal(starts, 1, "the second press does not start another run");

  const runningB = store.suggest("b", "Beta");
  assert.equal(store.get("b").suggestBusy, true, "another conversation runs its own suggestion");
  assert.equal(starts, 2);

  gates.a.resolve(suggestion("a draft"));
  gates.b.resolve(suggestion("b draft"));
  await runningA;
  await runningB;
  assert.equal(store.get("a").suggestion.draft, "a draft");
  assert.equal(store.get("b").suggestion.draft, "b draft");
});

test("each settled suggestion notifies its own conversation with the final entry", async () => {
  const settled = [];
  const gate = deferred();
  const store = createSendComposerStore({
    send: async () => ({ status: "verified" }),
    suggest: ({ sessionId }) =>
      sessionId === "a"
        ? gate.promise
        : Promise.reject(
            Object.assign(new Error("no model"), {
              code: "WECHAT_SUGGEST_UNAVAILABLE",
            }),
          ),
    onSuggestionSettled: (sessionId, entry) =>
      settled.push([sessionId, entry.suggestion?.draft ?? null, entry.suggestError]),
  });

  const runningA = store.suggest("a", "Alpha");
  await store.suggest("b", "Beta");
  gate.resolve(suggestion("a draft"));
  await runningA;

  assert.deepEqual(settled, [
    ["b", null, "WECHAT_SUGGEST_UNAVAILABLE"],
    ["a", "a draft", null],
  ]);
});

test("a supplied title is trimmed, and a blank or over-long one is omitted", async () => {
  const inputs = [];
  const store = createSendComposerStore({
    send: async () => ({ status: "verified" }),
    suggest: async (input) => {
      inputs.push(input);
      return suggestion("ok");
    },
  });

  await store.suggest("a", "  Alpha  ");
  await store.suggest("b");
  await store.suggest("c", "   ");
  await store.suggest("d", "x".repeat(201));
  await store.suggest("e", "x".repeat(200));

  assert.deepEqual(inputs, [
    { sessionId: "a", sessionTitle: "Alpha" },
    { sessionId: "b" },
    { sessionId: "c" },
    { sessionId: "d" },
    { sessionId: "e", sessionTitle: "x".repeat(200) },
  ]);
});

test("cancel reaches the channel only for a running suggestion", async () => {
  const gate = deferred();
  const cancels = [];
  const store = createSendComposerStore({
    send: async () => ({ status: "verified" }),
    suggest: () => gate.promise,
    cancelSuggest: async (input) => {
      cancels.push(input);
      return { ok: true };
    },
  });

  await store.cancelSuggest("a");
  assert.deepEqual(cancels, [], "an idle conversation has nothing to cancel");

  const running = store.suggest("a", "Alpha");
  await store.cancelSuggest("a");
  assert.deepEqual(cancels, [{ sessionId: "a" }]);
  assert.equal(store.get("a").suggestBusy, true, "the settle owns the final state");

  gate.reject(
    Object.assign(new Error("cancelled"), { code: "WECHAT_SUGGEST_CANCELLED" }),
  );
  await running;
  assert.equal(store.get("a").suggestBusy, false);
  assert.equal(store.get("a").suggestError, "WECHAT_SUGGEST_CANCELLED");
});

test("a refused cancel leaves the run live for its own settle", async () => {
  const gate = deferred();
  const store = createSendComposerStore({
    send: async () => ({ status: "verified" }),
    suggest: () => gate.promise,
    cancelSuggest: async () => {
      throw Object.assign(new Error("locked"), {
        code: "WECHAT_AUTH_REQUIRED",
      });
    },
  });

  const running = store.suggest("a", "Alpha");
  await store.cancelSuggest("a");
  assert.equal(store.get("a").suggestBusy, true);
  assert.equal(store.get("a").suggestError, null);

  gate.resolve(suggestion("still landed"));
  await running;
  assert.equal(store.get("a").suggestError, null);
  assert.equal(store.get("a").suggestion.draft, "still landed");
});

test("a store without the suggestion channel ignores the suggestion actions", async () => {
  const store = createSendComposerStore({
    send: async () => ({ status: "verified" }),
  });
  store.setText("a", "draft");

  await store.suggest("a", "Alpha");
  await store.cancelSuggest("a");
  store.insertSuggestion("a");
  store.dismissSuggestion("a");

  assert.equal(store.get("a").text, "draft");
  assert.equal(store.get("a").suggestBusy, false);
  assert.equal(store.get("a").suggestion, null);
  assert.equal(store.get("a").suggestError, null);
});

test("a failed injector phase is kept for the send row's reason", async () => {
  const store = createSendComposerStore({
    send: async () => ({ status: "failed", phase: "target" }),
  });
  store.setText("a", "hello");
  await store.submit("a", "Alpha");
  assert.equal(store.get("a").status, "failed");
  assert.equal(store.get("a").phase, "target");
  assert.equal(store.get("a").busy, false);
});
