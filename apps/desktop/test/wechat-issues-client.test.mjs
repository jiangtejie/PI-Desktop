/**
 * Source pins for the renderer smart-issue client, plus executable behavior
 * tests for the stale-answer gate the hook delegates to.
 *
 * The hook's React wiring is pinned by its two mandated literals (the polling
 * interval and its cleanup); the race it must lose is proven on the
 * framework-free gate module instead of a text pin: a token stays current until
 * a newer request begins, a cancelled gate refuses every earlier token,
 * interleaved answers publish only the newest one, and an action's late
 * failure after a connection switch never reaches the next connection's state.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createRequestGate } from "../src/features/wechat/issues/wechat-issues-request-gate.ts";

test("the typed client uses only the issue channels through invokeWechat", async () => {
  const api = await readFile(new URL("../src/features/wechat/issues/wechat-issues-api.ts", import.meta.url), "utf8");
  for (const channel of ["wechatIssuesList", "wechatIssuesWatchList", "wechatIssuesWatchSet", "wechatIssuesSetStatus", "wechatIssuesAnalyze"]) {
    assert.match(api, new RegExp(channel), channel);
  }
  assert.match(api, /invokeWechat\(/);
  assert.doesNotMatch(api, /window\.piDesktop/);
});

test("the hook polls with cleanup", async () => {
  const hook = await readFile(new URL("../src/features/wechat/issues/use-wechat-issues.ts", import.meta.url), "utf8");
  assert.match(hook, /setInterval\(refresh, refreshMs \?\? 60_000\)/);
  assert.match(hook, /clearInterval\(handle\)/);
});

test("the hook asks for evidence only while the panel needs it", async () => {
  const hook = await readFile(new URL("../src/features/wechat/issues/use-wechat-issues.ts", import.meta.url), "utf8");
  assert.match(
    hook,
    /api\.list\(\{ includeEvidence: withEvidenceRef\.current \}\)/,
    "every poll carries the live mode without restarting the interval",
  );
  assert.match(
    hook,
    /if \(withEvidence && alive\.current\) void refresh\(\);/,
    "opening the panel swaps a lean poll for the full rows immediately",
  );
  assert.match(hook, /withEvidence = true/, "the default keeps the full payload");
});

test("the hook records the first successful refresh", async () => {
  const hook = await readFile(new URL("../src/features/wechat/issues/use-wechat-issues.ts", import.meta.url), "utf8");
  assert.match(hook, /loadedOnce: false/, "a fresh snapshot has not loaded once yet");
  assert.match(
    hook,
    /counts: list\.counts,\s*loading: false,\s*loadedOnce: true,/,
    "the success branch marks the answer as loaded even when both lists are empty",
  );
  assert.match(
    hook,
    /setState\(EMPTY\)/,
    "a connection change drops the flag with the old snapshot",
  );
});

test("a token stays current until a newer request begins", () => {
  const gate = createRequestGate();
  const first = gate.begin();
  assert.equal(gate.isCurrent(first), true, "an issued token with no successor is current");
  const second = gate.begin();
  assert.equal(gate.isCurrent(first), false, "a newer begin supersedes the older token");
  assert.equal(gate.isCurrent(second), true);
});

test("cancel invalidates every earlier token, and later requests start fresh", () => {
  const gate = createRequestGate();
  const first = gate.begin();
  const second = gate.begin();
  gate.cancel();
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isCurrent(second), false, "cancel kills even the newest pre-cancel token");
  const next = gate.begin();
  assert.equal(gate.isCurrent(next), true, "a begin after cancel is current again");
  assert.equal(gate.isCurrent(second), false, "the new begin does not revive cancelled tokens");
});

function deferred() {
  let resolve;
  const promise = new Promise((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

test("interleaved awaits cannot let an older token write", async () => {
  const gate = createRequestGate();
  const writes = [];
  const slowAnswer = deferred();
  const fastAnswer = deferred();

  const run = async (answer, label) => {
    const token = gate.begin();
    await answer;
    if (gate.isCurrent(token)) writes.push(label);
  };

  const older = run(slowAnswer.promise, "older");
  const newer = run(fastAnswer.promise, "newer");

  fastAnswer.resolve();
  await newer;
  slowAnswer.resolve();
  await older;

  assert.deepEqual(writes, ["newer"], "the older answer settles last and is dropped");
});

test("a cancelled in-flight answer cannot write", async () => {
  const gate = createRequestGate();
  const writes = [];
  const answer = deferred();

  const run = async () => {
    const token = gate.begin();
    await answer.promise;
    if (gate.isCurrent(token)) writes.push("old-connection");
  };

  const pending = run();
  gate.cancel();
  answer.resolve();
  await pending;

  assert.deepEqual(writes, [], "a connection switch cancels the old connection's pending write");
});

test("an action's failure is recorded only while its connection is current", async () => {
  const gate = createRequestGate();
  const alive = { current: true };
  const writes = [];

  // Same composition as `setWatch` / `setStatus`: the action takes its own
  // token, awaits its IPC call, and its catch records the error code only
  // while that token is still current; the action resolves either way.
  let failLate;
  const runAction = async (outcome) => {
    const token = gate.begin();
    try {
      await outcome;
    } catch (error) {
      if (alive.current && gate.isCurrent(token)) writes.push(error.message);
      return;
    }
    writes.push("refresh");
  };

  // Control: a failure on the live connection is recorded, not rethrown.
  await runAction(Promise.reject(new Error("setStatus failed")));
  assert.deepEqual(writes, ["setStatus failed"], "a same-connection failure is reported");

  // Connection switch: the old action's failure settles only after the
  // cleanup's gate.cancel(), so it must be dropped.
  const lateFailure = new Promise((_, reject) => {
    failLate = reject;
  });
  const pending = runAction(lateFailure);
  gate.cancel();
  failLate(new Error("setWatch failed"));
  await pending;

  assert.deepEqual(writes, ["setStatus failed"], "the switched-away connection's late failure is dropped");
});
