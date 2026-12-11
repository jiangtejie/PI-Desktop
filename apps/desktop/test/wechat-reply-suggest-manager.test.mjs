/**
 * Hidden reply-suggest session manager (Task 7a).
 *
 * Drives the manager through a fake host/sidecar pair and injected timers.
 * The fake `agent.prompt` only records the call and queues the configured
 * events; the test feeds them back through `manager.observe` exactly the way
 * the real sidecar observer (Task 7b) will.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const { createWechatReplySuggestManager } = await import(
  "../electron/main/runtime/wechat-reply-suggest/index.ts"
);
const { buildReplySuggestPrompt, WECHAT_REPLY_SUGGEST_TOOL_ALLOWLIST } = await import(
  "../electron/main/runtime/wechat-reply-suggest/prompt.ts"
);

const NOW = 1_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const PROVIDER = { id: "p", modelId: "m" };
const COMMAND_SHELL = {
  id: "bash",
  label: "Bash",
  dialect: "posix",
  available: true,
  isDefault: true,
};
const TARGET_TITLE = "客户咨询";
const TARGET_ISSUES = [{ title: "发货时间", snippet: "什么时候发货？" }];
const OK_TEXT = "您好，稍后回复您。";

const nextTask = () => new Promise((resolve) => setImmediate(resolve));

/** `turns` entries: "ok" | "error" | "hold" | an explicit event list. */
function harness({
  provider = PROVIDER,
  connected = true,
  turns = ["ok"],
  targetTitle = TARGET_TITLE,
  issues = TARGET_ISSUES,
  deleteFails = false,
  createFails = false,
  createGate,
  promptFails = false,
  reapFails = false,
  hostAvailable = true,
  sidecarAvailable = true,
  resolveProvider,
  ensureConnected,
} = {}) {
  const calls = [];
  const events = [];
  const timers = [];
  const logs = [];
  const clock = { value: NOW };
  let hiddenCount = 0;
  const host = {
    async call(method, params) {
      calls.push([method, params]);
      if (method === "session.get") return { session: { title: targetTitle, messages: [] } };
      if (method === "session.create") {
        if (createFails) throw new Error("create failed");
        if (createGate) await createGate;
        hiddenCount += 1;
        return { session: { id: `hidden-${hiddenCount}` } };
      }
      if (method === "session.delete") {
        if (deleteFails) throw new Error("delete failed");
        return { ok: true };
      }
      if (method === "session.reapStale") {
        if (reapFails) throw new Error("reap failed");
        return { deleted: 0 };
      }
      throw new Error(`unexpected host method ${method}`);
    },
  };
  const sidecar = {
    call(method, params) {
      calls.push(["sidecar:" + method, params]);
      if (method !== "agent.prompt") return Promise.resolve({ ok: true });
      if (promptFails) return Promise.reject(new Error("prompt rejected"));
      const turn = turns.length > 1 ? turns.shift() : turns[0];
      if (Array.isArray(turn)) {
        queueMicrotask(() => {
          for (const event of turn) events.push({ sessionId: params.sessionId, event });
        });
        return Promise.resolve({ accepted: true, turnId: "t1" });
      }
      if (turn === "ok") {
        queueMicrotask(() => {
          events.push({
            sessionId: params.sessionId,
            event: {
              type: "message_end",
              message: { role: "assistant", content: [{ type: "text", text: OK_TEXT }] },
            },
          });
          events.push({ sessionId: params.sessionId, event: { type: "agent_end", messageIds: [] } });
        });
      } else if (turn === "error") {
        queueMicrotask(() => {
          events.push({
            sessionId: params.sessionId,
            event: { type: "error", error: { code: "MODEL_ERROR", message: "boom" } },
          });
        });
      }
      // "hold": the turn never emits; the test cancels, aborts, or fires the timer.
      return Promise.resolve({ accepted: true, turnId: "t1" });
    },
  };
  const manager = createWechatReplySuggestManager({
    host: () => (hostAvailable ? host : null),
    sidecar: () => (sidecarAvailable ? sidecar : null),
    resolveProvider: resolveProvider ?? (async () => provider),
    commandShell: () => COMMAND_SHELL,
    readIssues: async () => issues,
    ensureConnected: ensureConnected ?? (async () => connected),
    dropSession: async (sessionId) => {
      calls.push(["outbox:dropSession", { id: sessionId }]);
    },
    setActiveTurn: (sessionId, turnId) => {
      calls.push(["active:set", { sessionId, turnId }]);
    },
    clearActiveTurn: (sessionId, turnId) => {
      calls.push(["active:clear", { sessionId, turnId }]);
    },
    log: (record) => logs.push(record),
    now: () => clock.value,
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms, cleared: false });
      return timers.length;
    },
    clearTimeout: (handle) => {
      const entry = timers[handle - 1];
      if (entry) entry.cleared = true;
    },
  });
  return { manager, calls, events, timers, logs, clock };
}

const callsOf = (h, method) => h.calls.filter(([name]) => name === method);

async function runTurn(h, input = { sessionId: "s1", operatorId: "op1" }) {
  const resultPromise = h.manager.suggest(input);
  await nextTask();
  h.events.forEach((event) => h.manager.observe(event));
  return resultPromise;
}

test("a run creates a hidden session, prompts with the allowlist, and deletes it", async () => {
  const h = harness();
  const result = await runTurn(h);

  assert.equal(result.draft, OK_TEXT);
  assert.equal(result.providerId, "p");
  assert.equal(result.modelId, "m");
  assert.equal(result.toolCalls, 0);
  assert.equal(Object.hasOwn(result, "errorCode"), false);

  const create = callsOf(h, "session.create")[0][1];
  assert.equal(create.title, "Reply suggestion · 客户咨询");
  assert.equal(create.mode, "agent");
  assert.equal(create.providerId, "p");
  assert.equal(create.modelId, "m");
  assert.equal(create.kind, "reply_suggest");
  assert.equal(create.projectPath, undefined);
  assert.equal(create.isolated, undefined);

  const prompt = callsOf(h, "sidecar:agent.prompt")[0][1];
  assert.equal(prompt.sessionId, "hidden-1");
  const activeSet = callsOf(h, "active:set")[0][1];
  assert.equal(activeSet.sessionId, "hidden-1");
  assert.equal(typeof activeSet.turnId, "string");
  assert.equal(prompt.turnId, activeSet.turnId, "the sidecar gets the registered turn id");
  assert.deepEqual(callsOf(h, "active:clear")[0][1], activeSet);
  assert.deepEqual(prompt.toolAllowlist, WECHAT_REPLY_SUGGEST_TOOL_ALLOWLIST);
  assert.equal(prompt.maxToolCalls, 4);
  assert.equal(prompt.maxOutputTokens, 1200);
  assert.deepEqual(prompt.provider, PROVIDER);
  assert.deepEqual(prompt.commandShell, COMMAND_SHELL);
  assert.equal(Object.hasOwn(prompt, "customSystemPrompt"), false);
  const expected = buildReplySuggestPrompt({
    sessionId: "s1",
    sessionTitle: TARGET_TITLE,
    issues: TARGET_ISSUES,
  });
  assert.equal(prompt.systemPrompt, expected.systemPrompt);
  assert.equal(prompt.content, expected.userMessage);

  // Dispose the runtime, delete the hidden transcript, then drop its queued
  // outbox appends — the renderer session-delete contract — before resolving.
  const ordered = h.calls
    .map(([name]) => name)
    .filter((name) => name !== "session.get");
  assert.deepEqual(ordered, [
    "session.create",
    "active:set",
    "sidecar:agent.prompt",
    "active:clear",
    "sidecar:agent.disposeSession",
    "session.delete",
    "outbox:dropSession",
  ]);
  assert.deepEqual(callsOf(h, "outbox:dropSession")[0][1], { id: "hidden-1" });

  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, 60_000);
  assert.equal(h.timers[0].cleared, true);
});

test("the prompt names the conversation by its session id when no title exists", async () => {
  const h = harness({ targetTitle: "" });
  const result = await runTurn(h);
  assert.equal(result.draft, OK_TEXT);
  const create = callsOf(h, "session.create")[0][1];
  assert.equal(create.title, "Reply suggestion · s1");
  const prompt = callsOf(h, "sidecar:agent.prompt")[0][1];
  assert.match(prompt.content, /id: s1/);
});

test("a renderer-supplied title skips the probe and drives the hidden row and prompt", async () => {
  // The harness's probe title differs on purpose: only the supplied title may
  // reach the hidden session, and no session.get may be issued at all.
  const h = harness({ targetTitle: "探针标题" });
  const result = await runTurn(h, {
    sessionId: "s1",
    operatorId: "op1",
    sessionTitle: "  渲染标题  ",
  });
  assert.equal(result.draft, OK_TEXT);
  assert.equal(callsOf(h, "session.get").length, 0);

  const create = callsOf(h, "session.create")[0][1];
  assert.equal(create.title, "Reply suggestion · 渲染标题");
  const prompt = callsOf(h, "sidecar:agent.prompt")[0][1];
  const expected = buildReplySuggestPrompt({
    sessionId: "s1",
    sessionTitle: "渲染标题",
    issues: TARGET_ISSUES,
  });
  assert.equal(prompt.systemPrompt, expected.systemPrompt);
  assert.equal(prompt.content, expected.userMessage);
  assert.match(prompt.content, /id: s1/);

  // A blank supplied title is treated as absent and falls back to the probe.
  const blank = harness({ targetTitle: "探针标题" });
  const blankResult = await runTurn(blank, {
    sessionId: "s1",
    operatorId: "op1",
    sessionTitle: "   ",
  });
  assert.equal(blankResult.draft, OK_TEXT);
  assert.equal(callsOf(blank, "session.get").length, 1);
  assert.equal(callsOf(blank, "session.create")[0][1].title, "Reply suggestion · 探针标题");
});

test("a long supplied title is clamped on the hidden row and kept whole in the prompt", async () => {
  // The IPC bound admits titles up to 200 characters; the hidden row still
  // respects the host's 80-code-point session-title limit.
  const longTitle = "超长标题".repeat(50);
  assert.equal(Array.from(longTitle).length, 200);
  const h = harness();
  const result = await runTurn(h, {
    sessionId: "s1",
    operatorId: "op1",
    sessionTitle: longTitle,
  });
  assert.equal(result.draft, OK_TEXT);
  assert.equal(callsOf(h, "session.get").length, 0);

  const create = callsOf(h, "session.create")[0][1];
  assert.equal(Array.from(create.title).length, 80, "the hidden row title is clamped");
  assert.equal(
    create.title,
    Array.from(`Reply suggestion · ${longTitle}`).slice(0, 80).join(""),
  );

  const prompt = callsOf(h, "sidecar:agent.prompt")[0][1];
  assert.ok(
    prompt.content.startsWith(`Target conversation: ${longTitle} (id: s1)`),
    "the prompt targets the conversation with its full supplied title",
  );
  const expected = buildReplySuggestPrompt({
    sessionId: "s1",
    sessionTitle: longTitle,
    issues: TARGET_ISSUES,
  });
  assert.equal(prompt.systemPrompt, expected.systemPrompt);
  assert.equal(prompt.content, expected.userMessage);
});

test("a new request cancels the running suggestion with WECHAT_SUGGEST_CANCELLED", async () => {
  const h = harness({ turns: ["hold", "ok"] });
  const first = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();
  assert.deepEqual(
    callsOf(h, "sidecar:agent.prompt").map(([, params]) => params.sessionId),
    ["hidden-1"],
  );

  const second = h.manager.suggest({ sessionId: "s2", operatorId: "op1" });
  const firstResult = await first;
  assert.equal(firstResult.errorCode, "WECHAT_SUGGEST_CANCELLED");

  await nextTask();
  h.events.forEach((event) => h.manager.observe(event));
  const secondResult = await second;
  assert.equal(secondResult.draft, OK_TEXT);

  assert.deepEqual(callsOf(h, "sidecar:agent.abort").map(([, params]) => params), [
    { sessionId: "hidden-1" },
  ]);
  assert.ok(
    h.calls.some(([name, params]) => name === "session.delete" && params.id === "hidden-1"),
  );
  assert.deepEqual(
    callsOf(h, "sidecar:agent.prompt").map(([, params]) => params.sessionId),
    ["hidden-1", "hidden-2"],
  );
});

test("a request superseded before its session exists resolves CANCELLED without a hidden session", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let pending = 0;
  const h = harness({
    resolveProvider: async () => {
      pending += 1;
      if (pending === 1) await gate;
      return PROVIDER;
    },
  });
  const first = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  const second = h.manager.suggest({ sessionId: "s2", operatorId: "op1" });
  await nextTask();
  release();

  const firstResult = await first;
  assert.equal(firstResult.errorCode, "WECHAT_SUGGEST_CANCELLED");
  await nextTask();
  h.events.forEach((event) => h.manager.observe(event));
  const secondResult = await second;
  assert.equal(secondResult.draft, OK_TEXT);
  assert.equal(callsOf(h, "session.create").length, 1);
});

test("a run that outlives the deadline aborts and resolves WECHAT_SUGGEST_TIMEOUT", async () => {
  const h = harness({ turns: ["hold"] });
  const resultPromise = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, 60_000);

  h.timers[0].fn();
  const result = await resultPromise;
  assert.equal(result.errorCode, "WECHAT_SUGGEST_TIMEOUT");
  assert.deepEqual(callsOf(h, "sidecar:agent.abort").map(([, params]) => params), [
    { sessionId: "hidden-1" },
  ]);
  assert.ok(callsOf(h, "sidecar:agent.disposeSession").length === 1);
  assert.ok(h.calls.some(([name, params]) => name === "session.delete" && params.id === "hidden-1"));
  assert.equal(h.timers[0].cleared, true);
});

test("observe ignores envelopes from other sessions", async () => {
  const h = harness({ turns: ["hold"] });
  const resultPromise = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();

  const foreign = { sessionId: "someone-else", event: { type: "agent_end", messageIds: [] } };
  h.manager.observe(foreign);
  h.manager.observe({
    sessionId: "someone-else",
    event: { type: "message_end", message: { role: "assistant", content: "foreign" } },
  });
  const settled = await Promise.race([resultPromise, nextTask().then(() => "pending")]);
  assert.equal(settled, "pending");
  assert.equal(callsOf(h, "session.delete").length, 0);

  h.manager.cancel("s1");
  const result = await resultPromise;
  assert.equal(result.errorCode, "WECHAT_SUGGEST_CANCELLED");
});

test("cancel(sessionId) aborts only its own conversation and ignores late events", async () => {
  const h = harness({ turns: ["hold"] });
  const resultPromise = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();

  h.manager.cancel("s9");
  assert.equal(callsOf(h, "sidecar:agent.abort").length, 0);

  h.manager.cancel("s1");
  const result = await resultPromise;
  assert.equal(result.errorCode, "WECHAT_SUGGEST_CANCELLED");
  assert.deepEqual(callsOf(h, "sidecar:agent.abort").map(([, params]) => params), [
    { sessionId: "hidden-1" },
  ]);

  // Duplicate/late terminal events after settlement must not re-settle the run.
  h.manager.observe({
    sessionId: "hidden-1",
    event: {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "late" }] },
    },
  });
  h.manager.observe({ sessionId: "hidden-1", event: { type: "agent_end", messageIds: [] } });
  assert.ok(callsOf(h, "session.create").length === 1);
});

test("cancel during setup settles CANCELLED and no hidden session is created", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = harness({
    ensureConnected: async () => {
      await gate;
      return true;
    },
  });
  const resultPromise = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();
  assert.equal(callsOf(h, "session.create").length, 0);

  // Another conversation's cancel must leave this request alone.
  h.manager.cancel("s9");
  const stillRunning = await Promise.race([resultPromise, nextTask().then(() => "pending")]);
  assert.equal(stillRunning, "pending");

  h.manager.cancel("s1");
  const outcome = await Promise.race([resultPromise, nextTask().then(() => "pending")]);
  release();
  assert.notEqual(outcome, "pending", "cancel must settle a request still in setup");
  assert.equal(outcome.errorCode, "WECHAT_SUGGEST_CANCELLED");

  // The token bump fails every setup checkpoint this request has not passed.
  await nextTask();
  assert.equal(callsOf(h, "session.create").length, 0);
  assert.equal(callsOf(h, "sidecar:agent.prompt").length, 0);
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0].outcome, "WECHAT_SUGGEST_CANCELLED");
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].cleared, true);
});

test("cancel while the hidden session is being created removes the orphan row", async () => {
  let releaseCreate;
  const createGate = new Promise((resolve) => {
    releaseCreate = resolve;
  });
  const h = harness({ createGate });
  const resultPromise = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();
  assert.equal(callsOf(h, "session.create").length, 1, "session.create is in flight");

  h.manager.cancel("s1");
  releaseCreate();
  const outcome = await Promise.race([resultPromise, nextTask().then(() => "pending")]);
  assert.notEqual(outcome, "pending", "cancel must settle while session.create is in flight");
  assert.equal(outcome.errorCode, "WECHAT_SUGGEST_CANCELLED");

  await nextTask();
  assert.equal(callsOf(h, "sidecar:agent.prompt").length, 0);
  assert.ok(
    h.calls.some(([name, params]) => name === "session.delete" && params.id === "hidden-1"),
    "the orphan hidden row is deleted",
  );
  assert.deepEqual(callsOf(h, "outbox:dropSession").map(([, params]) => params), [
    { id: "hidden-1" },
  ]);
});

test("the 60 s deadline covers setup, not only the turn", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = harness({
    resolveProvider: async () => {
      await gate;
      return PROVIDER;
    },
  });
  const resultPromise = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();
  assert.equal(h.timers.length, 1, "the deadline is armed before the first setup await");
  assert.equal(h.timers[0].ms, 60_000);

  h.timers[0].fn();
  const result = await resultPromise;
  assert.equal(result.errorCode, "WECHAT_SUGGEST_TIMEOUT");
  assert.equal(h.timers[0].cleared, true);

  // The timed-out request can no longer create a session or start a turn.
  release();
  await nextTask();
  assert.equal(callsOf(h, "session.create").length, 0);
  assert.equal(callsOf(h, "sidecar:agent.prompt").length, 0);
});

test("cancelling a live run leaves another conversation's setup request running", async () => {
  let connectedCalls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = harness({
    turns: ["hold", "ok"],
    ensureConnected: async () => {
      connectedCalls += 1;
      if (connectedCalls === 2) await gate;
      return true;
    },
  });
  const first = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();
  const second = h.manager.suggest({ sessionId: "s2", operatorId: "op1" });
  await nextTask();
  assert.deepEqual(
    callsOf(h, "sidecar:agent.prompt").map(([, params]) => params.sessionId),
    ["hidden-1"],
  );

  // Cancel the older conversation: only its run ends; the newer request is
  // still in setup and must not be failed by the same cancel.
  h.manager.cancel("s1");
  assert.equal((await first).errorCode, "WECHAT_SUGGEST_CANCELLED");

  release();
  await nextTask();
  h.events.forEach((event) => h.manager.observe(event));
  const secondResult = await second;
  assert.equal(secondResult.draft, OK_TEXT);
  assert.deepEqual(
    callsOf(h, "sidecar:agent.prompt").map(([, params]) => params.sessionId),
    ["hidden-1", "hidden-2"],
  );
});

test("empty, overlong, and fenced drafts map to the typed outcomes", async () => {
  const empty = harness({
    turns: [
      [
        { type: "message_end", message: { role: "assistant", content: [] } },
        { type: "agent_end", messageIds: [] },
      ],
    ],
  });
  const emptyResult = await runTurn(empty);
  assert.equal(emptyResult.errorCode, "WECHAT_SUGGEST_EMPTY");
  assert.ok(callsOf(empty, "sidecar:agent.disposeSession").length === 1);
  assert.ok(empty.calls.some(([name]) => name === "session.delete"));

  const overlong = harness({
    turns: [
      [
        {
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "长".repeat(2001) }] },
        },
        { type: "agent_end", messageIds: [] },
      ],
    ],
  });
  const overlongResult = await runTurn(overlong);
  assert.equal(overlongResult.errorCode, "WECHAT_SUGGEST_TOO_LONG");

  const fenced = harness({
    turns: [
      [
        {
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "```\n您好\n```" }] },
        },
        { type: "agent_end", messageIds: [] },
      ],
    ],
  });
  const fencedResult = await runTurn(fenced);
  assert.equal(fencedResult.draft, "您好");
});

test("tool calls are counted and only the latest assistant text wins", async () => {
  const h = harness({
    turns: [
      [
        { type: "tool_start", toolCallId: "c1", toolName: "wechat_get_messages", args: {} },
        {
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "first" }] },
        },
        { type: "tool_start", toolCallId: "c2", toolName: "wechat_search_messages", args: {} },
        {
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "最终回复" }] },
        },
        { type: "tool_start", toolCallId: "c3", toolName: "wechat_list_contacts", args: {} },
        { type: "agent_end", messageIds: [] },
        { type: "error", error: { code: "LATE", message: "ignored" } },
      ],
    ],
  });
  const result = await runTurn(h);
  assert.equal(result.draft, "最终回复");
  assert.equal(result.toolCalls, 3);
});

test("a plain-string assistant message is captured too", async () => {
  const h = harness({
    turns: [
      [
        { type: "message_end", message: { role: "assistant", content: "纯文本回复" } },
        { type: "agent_end", messageIds: [] },
      ],
    ],
  });
  const result = await runTurn(h);
  assert.equal(result.draft, "纯文本回复");
});

test("a runtime error resolves WECHAT_SUGGEST_FAILED without echoing its text", async () => {
  const h = harness({ turns: ["error"] });
  const result = await runTurn(h);
  assert.equal(result.errorCode, "WECHAT_SUGGEST_FAILED");
  assert.equal(typeof result.message, "string");
  assert.equal(result.message.includes("boom"), false);
  assert.ok(h.calls.some(([name]) => name === "session.delete"));
});

test("provider and connection checks fail before any hidden session", async () => {
  const noProvider = harness({ provider: null });
  const unavailable = await noProvider.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  assert.equal(unavailable.errorCode, "WECHAT_SUGGEST_UNAVAILABLE");
  assert.equal(callsOf(noProvider, "session.create").length, 0);

  const offline = harness({ connected: false });
  const notConnected = await offline.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  assert.equal(notConnected.errorCode, "WECHAT_NOT_CONNECTED");
  assert.equal(callsOf(offline, "session.create").length, 0);
});

test("a failed hidden-session delete does not replace the draft", async () => {
  const h = harness({ deleteFails: true });
  const result = await runTurn(h);
  assert.equal(result.draft, OK_TEXT);
  // The outbox drop runs after the failed delete so a queued append cannot
  // recreate the row the delete could not remove.
  assert.deepEqual(callsOf(h, "outbox:dropSession").map(([, params]) => params), [
    { id: "hidden-1" },
  ]);
});

test("observe reports hidden membership so the sidecar can suppress its fan-out", async () => {
  const h = harness({ turns: ["hold"] });
  const resultPromise = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();

  assert.equal(h.manager.isHiddenSession("hidden-1"), true);
  assert.equal(h.manager.isHiddenSession("someone-else"), false);
  assert.equal(
    h.manager.observe({ sessionId: "hidden-1", event: { type: "agent_start" } }),
    true,
  );
  assert.equal(
    h.manager.observe({ sessionId: "someone-else", event: { type: "agent_start" } }),
    false,
  );

  h.manager.cancel("s1");
  const result = await resultPromise;
  assert.equal(result.errorCode, "WECHAT_SUGGEST_CANCELLED");
  // The transcript is deleted with the run; the id is no longer hidden.
  assert.equal(h.manager.isHiddenSession("hidden-1"), false);
  assert.equal(
    h.manager.observe({ sessionId: "hidden-1", event: { type: "agent_end", messageIds: [] } }),
    false,
  );
});

test("reapStale sweeps hidden transcripts older than 24 hours and reports success", async () => {
  const h = harness();
  assert.equal(await h.manager.reapStale(), true);
  assert.deepEqual(callsOf(h, "session.reapStale")[0][1], {
    kind: "reply_suggest",
    beforeMs: NOW - DAY_MS,
  });
});

test("reapStale reports failure so the startup sweep can retry", async () => {
  const failing = harness({ reapFails: true });
  assert.equal(await failing.manager.reapStale(), false);

  const down = harness({ hostAvailable: false });
  assert.equal(await down.manager.reapStale(), false);
  assert.equal(callsOf(down, "session.reapStale").length, 0);
});

test("abortActive ends the running suggestion, aborts the turn, and cleans up", async () => {
  const h = harness({ turns: ["hold"] });
  const resultPromise = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();

  await h.manager.abortActive("app-quit");
  const result = await resultPromise;
  assert.equal(result.errorCode, "WECHAT_SUGGEST_CANCELLED");
  assert.deepEqual(callsOf(h, "sidecar:agent.abort").map(([, params]) => params), [
    { sessionId: "hidden-1" },
  ]);
  assert.ok(h.calls.some(([name]) => name === "sidecar:agent.disposeSession"));
  assert.ok(h.calls.some(([name]) => name === "session.delete"));
  assert.ok(h.calls.some(([name]) => name === "outbox:dropSession"));
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0].outcome, "WECHAT_SUGGEST_CANCELLED");
  assert.equal(h.logs[0].abortReason, "app-quit");
});

test("abortActive supersedes a request still in setup before any hidden session", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = harness({
    resolveProvider: async () => {
      await gate;
      return PROVIDER;
    },
  });
  const resultPromise = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();
  await h.manager.abortActive("wechat-disconnect");
  release();

  const result = await resultPromise;
  assert.equal(result.errorCode, "WECHAT_SUGGEST_CANCELLED");
  assert.equal(callsOf(h, "session.create").length, 0);
  assert.equal(callsOf(h, "sidecar:agent.prompt").length, 0);
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0].outcome, "WECHAT_SUGGEST_CANCELLED");
});

test("a failed hidden-session create resolves FAILED without prompting", async () => {
  const h = harness({ createFails: true });
  const result = await h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  assert.equal(result.errorCode, "WECHAT_SUGGEST_FAILED");
  assert.equal(callsOf(h, "sidecar:agent.prompt").length, 0);
  assert.equal(callsOf(h, "session.delete").length, 0);
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0].outcome, "WECHAT_SUGGEST_FAILED");
});

test("a rejected prompt resolves FAILED after cleaning up the hidden session", async () => {
  const h = harness({ promptFails: true });
  const result = await h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  assert.equal(result.errorCode, "WECHAT_SUGGEST_FAILED");
  assert.ok(h.calls.some(([name]) => name === "sidecar:agent.disposeSession"));
  assert.ok(
    h.calls.some(([name, params]) => name === "session.delete" && params.id === "hidden-1"),
  );
  assert.deepEqual(callsOf(h, "outbox:dropSession").map(([, params]) => params), [
    { id: "hidden-1" },
  ]);
});

test("a missing host or sidecar reports WECHAT_RESTARTING before creating a session", async () => {
  const noHost = harness({ hostAvailable: false });
  const hostResult = await noHost.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  assert.equal(hostResult.errorCode, "WECHAT_RESTARTING");
  assert.equal(callsOf(noHost, "session.create").length, 0);

  const noSidecar = harness({ sidecarAvailable: false });
  const sidecarResult = await noSidecar.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  assert.equal(sidecarResult.errorCode, "WECHAT_RESTARTING");
  assert.equal(callsOf(noSidecar, "session.create").length, 0);
});

test("all failed tool calls map to a typed failure instead of the error prose", async () => {
  const h = harness({
    turns: [
      [
        { type: "tool_start", toolCallId: "c1", toolName: "wechat_get_messages", args: {} },
        { type: "tool_end", toolCallId: "c1", result: {}, isError: true },
        { type: "tool_start", toolCallId: "c2", toolName: "wechat_list_sessions", args: {} },
        { type: "tool_end", toolCallId: "c2", result: {}, isError: true },
        {
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "I couldn't complete the draft: all calls failed." }],
          },
        },
        { type: "agent_end", messageIds: [] },
      ],
    ],
  });
  const resultPromise = h.manager.suggest({ sessionId: "s1", operatorId: "op1" });
  await nextTask();
  h.events.forEach((event) => h.manager.observe(event));
  const result = await resultPromise;

  assert.equal(result.errorCode, "WECHAT_SUGGEST_FAILED");
  assert.equal(Object.hasOwn(result, "draft"), false);
  assert.equal(h.logs[0].toolCalls, 2);
  assert.equal(h.logs[0].toolFailures, 2);
});

test("a completed run logs one fixed, content-free diagnostics record", async () => {
  const h = harness({
    turns: [
      [
        { type: "tool_start", toolCallId: "c1", toolName: "wechat_get_messages", args: {} },
        {
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "内部草稿内容" }] },
        },
        { type: "agent_end", messageIds: [] },
      ],
    ],
  });
  const resultPromise = h.manager.suggest({ sessionId: "secret-conversation", operatorId: "op7" });
  h.clock.value = NOW + 1_500;
  await nextTask();
  h.events.forEach((event) => h.manager.observe(event));
  await resultPromise;

  assert.equal(h.logs.length, 1);
  assert.deepEqual(h.logs[0], {
    requestId: "reply-suggest-1",
    operatorId: "op7",
    providerId: "p",
    modelId: "m",
    toolCalls: 1,
    toolFailures: 0,
    durationMs: 1_500,
    outcome: "ok",
  });
  const serialized = JSON.stringify(h.logs[0]);
  assert.equal(serialized.includes("内部草稿内容"), false);
  assert.equal(serialized.includes("secret-conversation"), false);
  assert.equal(serialized.includes("op1"), false);
});
