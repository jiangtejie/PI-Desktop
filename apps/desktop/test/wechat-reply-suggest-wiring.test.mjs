/**
 * Hidden reply-suggest wiring (Task 7b, fix round 1).
 *
 * The manager itself is driven through its injected deps in
 * `wechat-reply-suggest-manager.test.mjs`. This file covers the composition:
 * the `runtime/sidecar.ts` fan-out seam is verified as a source contract (it
 * imports Electron), while `runtime/wechat-reply-suggest/main-wiring.ts` is
 * Electron-free and is exercised behaviorally where it matters — the startup
 * sweep retry and the install contract.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { readMainModule } from "./helpers/source-contracts.mjs";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const { startReplySuggestStartupSweep, installWechatReplySuggestManager, getInstalledWechatReplySuggestManager } =
  await import("../electron/main/runtime/wechat-reply-suggest/main-wiring.ts");
const { resetConfirmedQuitForTests } = await import(
  "../electron/main/bootstrap/confirmed-quit.ts"
);

const nextTask = () => new Promise((resolve) => setImmediate(resolve));

/** Body of the first `{ ... }` starting at the first match of `opening`. */
function braceBody(source, openIndex) {
  assert.ok(openIndex >= 0, "opening brace not found");
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    const character = source[index];
    if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex + 1, index);
    }
  }
  throw new Error("unbalanced braces");
}

/** The `agent.event` notification branch of the sidecar runtime. */
function agentEventBranch(sidecar) {
  const branch = sidecar.indexOf('if (method === "agent.event")');
  assert.ok(branch >= 0, "agent.event branch not found");
  return braceBody(sidecar, sidecar.indexOf("{", branch));
}

test("hidden suggestion envelopes skip the sidecar fan-out but keep persistence", async () => {
  const sidecar = await readMainModule("runtime/sidecar.ts");

  // The observer seam is exposed for registration and stored per runtime.
  assert.match(sidecar, /export type ReplySuggestEventObserver = \(envelope: AgentEventEnvelope\) => boolean;/);
  assert.match(sidecar, /setReplySuggestObserver: \(observer: ReplySuggestEventObserver \| undefined\) => void;/);
  assert.match(sidecar, /return \{ emitAgentEvent, wireSidecar, startSidecar, setReplySuggestObserver \};/);

  const branch = agentEventBranch(sidecar);
  const classify = branch.indexOf("const hiddenReplySuggest = isHiddenReplySuggestEvent(envelope);");
  const emit = branch.indexOf("if (!hiddenReplySuggest) emitAgentEvent(envelope);");
  const persist = branch.indexOf("const persistedMessage = persistAgentEvent(envelope);");
  const replay = branch.indexOf("if (!hiddenReplySuggest) {");

  assert.ok(classify >= 0, "the envelope is classified before fan-out");
  assert.ok(emit > classify, "the direct fan-out is gated on the hidden classification");
  assert.ok(persist > emit, "the transcript persistence call stays unconditional");
  assert.ok(replay > persist, "the persisted row replay is gated on the hidden classification");

  // The normal path is unchanged: a non-hidden envelope still takes the
  // existing emit call, and no prefix or title heuristic is used.
  assert.match(branch, /sendToRenderer|emitAgentEvent/);
  assert.doesNotMatch(sidecar, /Reply suggestion · /);
});

test("a throwing or absent observer leaves existing sessions visible", async () => {
  const sidecar = await readMainModule("runtime/sidecar.ts");
  const classifier = sidecar.indexOf("const isHiddenReplySuggestEvent");
  assert.ok(classifier >= 0, "hidden classifier not found");
  const body = braceBody(sidecar, sidecar.indexOf("{", classifier));
  assert.match(body, /if \(!replySuggestObserver\) return false;/);
  assert.match(body, /catch \{\s*return false;\s*\}/);
});

test("main-wiring constructs the manager with the real host, sidecar, outbox, and model edges", async () => {
  const wiring = await readMainModule("runtime/wechat-reply-suggest/main-wiring.ts");

  const call = wiring.indexOf("const manager = createWechatReplySuggestManager({");
  assert.ok(call >= 0, "manager construction not found");
  const body = braceBody(wiring, wiring.indexOf("{", call));
  for (const key of [
    "host: deps.getHost",
    "sidecar: deps.getSidecar",
    "resolveProvider,",
    "commandShell,",
    "readIssues,",
    "ensureConnected: deps.ensureConnected",
    "dropSession: deps.dropSession",
    "log:",
    "now: () => Date.now()",
    "setTimeout:",
    "clearTimeout:",
  ]) {
    assert.match(body, new RegExp(key.replace(/[()[\]{}]/g, "\\$&")), `manager wiring must pass ${key}`);
  }

  // Provider resolution mirrors the smart-issue engine's fallback.
  assert.match(wiring, /normalizeWechatIssueSettings\(settings\?\.wechatIssues\)/);
  assert.match(wiring, /issueSettings\.providerId \?\? settings\?\.defaultProviderId/);
  assert.match(wiring, /issueSettings\.modelId \?\? settings\?\.defaultModelId/);
  assert.match(wiring, /resolveComputerUseProvider\(\{/);
  // The effective shell comes from the host resolver; the catalog guard is
  // the single check (no cast, no duplicate guard at the composition root).
  assert.match(wiring, /await deps\.resolveCommandShell\(\)/);
  assert.match(wiring, /catalog\?\.effective/);
  assert.doesNotMatch(wiring, /as CommandShellCatalog/);

  // The issue read is account-scoped, open-only, newest-first, capped at 5,
  // and carries titles plus summary snippets.
  assert.match(wiring, /wechatAccountKey\(await deps\.getConnection\(\)\)/);
  assert.match(wiring, /"wechat\.issues\.list", \{[\s\S]*?statuses: \["open"\],[\s\S]*?limit: MAX_ISSUES,[\s\S]*?includeEvidence: false,/);
  assert.match(wiring, /title: issue\.title/);
  assert.match(wiring, /snippet: issue\.summary/);

  // The manager observes every envelope; its boolean answer gates fan-out.
  assert.match(wiring, /deps\.setObserver\(manager\.observe\);/);
  // The startup sweep retries through the manager's boolean report.
  assert.match(wiring, /reap: \(\) => manager\.reapStale\(\)/);
  assert.match(wiring, /startReplySuggestStartupSweep\(\{/);
  // A committed quit aborts the live hidden turn.
  assert.match(wiring, /onConfirmedQuit\(\(\) => \{/);
  assert.match(wiring, /void manager\.abortActive\("app-quit"\)\.catch\(\(\) => \{/);
  // The installed-manager getter backs later renderer IPC (Task 8).
  assert.match(wiring, /export function getInstalledWechatReplySuggestManager\(\)/);
});

test("register builds the manager through the install function and wires the lifecycle edges", async () => {
  const registerSource = await readMainModule("ipc/register.ts");

  const call = registerSource.indexOf("const wechatReplySuggestManager = installWechatReplySuggestManager({");
  assert.ok(call >= 0, "install call not found");
  const wiring = braceBody(registerSource, registerSource.indexOf("{", call));
  for (const key of [
    "getHost,",
    "getSidecar,",
    "getConnection: () => wechatConnectionController.get()",
    "ensureConnected:",
    "resolveCommandShell: resolveEffectiveCommandShell",
    "resolveAuth:",
    "dropSession: (sessionId) => persistenceOutbox.dropSession(sessionId)",
    "setObserver: setReplySuggestObserver",
    "logger,",
  ]) {
    assert.match(wiring, new RegExp(key.replace(/[()[\]{}]/g, "\\$&")), `install wiring must pass ${key}`);
  }
  // The composition root stays thin: no direct construction, no issue/model
  // helpers, no startup sweep loop.
  assert.doesNotMatch(registerSource, /createWechatReplySuggestManager\(/);
  assert.doesNotMatch(registerSource, /resolveComputerUseProvider\(/);
  assert.doesNotMatch(registerSource, /sweepReplySuggestSessions/);

  // A requested WeChat disconnect aborts the hidden turn with the account.
  assert.match(
    registerSource,
    /onDisconnected: \(\) => \{\s*void wechatReplySuggestManager\.abortActive\("wechat-disconnect"\);\s*\},/s,
  );
  // A requested connect replaces the account too; the hidden turn ends first.
  assert.match(
    registerSource,
    /onConnected: \(\) => \{\s*void wechatReplySuggestManager\.abortActive\("wechat-connect"\);\s*\},/s,
  );
  // The renderer kind guard belongs to Task 8, not this wiring.
  assert.doesNotMatch(registerSource, /reply_suggest.*agentPrompt/s);
});

test("the connect channel notifies its owner only when the connect replaced the account", async () => {
  const ipc = await readMainModule("ipc/wechat-ipc.ts");
  const handler = ipc.indexOf("IPC.invoke.wechatConnectionConnect");
  assert.ok(handler >= 0, "connect channel not found");
  const body = ipc.slice(handler, ipc.indexOf("handleConnection(", handler + 1));
  assert.match(body, /const status = await controller\.connect\(\);/);
  // `connect()` resolves with a status for every expected failure, so the
  // owner is told only after a live replacement without an error code.
  // The predicate itself is unit-tested in `wechat-connection.test.mjs`,
  // and the handler is driven behaviorally there through the same harness.
  assert.match(body, /if \(connectReplacedAccount\(status\)\) onConnected\?\.\(\);/);
  const statusCall = body.indexOf("await controller.connect()");
  const callback = body.indexOf("onConnected?.()");
  assert.ok(callback > statusCall, "the owner is notified after the connect completes");
});

test("the disconnect channel reports a completed disconnect to its owner", async () => {
  const ipc = await readMainModule("ipc/wechat-ipc.ts");
  const handler = ipc.indexOf("IPC.invoke.wechatConnectionDisconnect");
  assert.ok(handler >= 0, "disconnect channel not found");
  const body = ipc.slice(handler, ipc.indexOf("handleConnection(", handler + 1));
  assert.match(body, /const status = await controller\.disconnect\(\);/);
  assert.match(body, /onDisconnected\?\.\(\);/);
  const statusCall = body.indexOf("await controller.disconnect()");
  const callback = body.indexOf("onDisconnected?.()");
  assert.ok(callback > statusCall, "the owner is notified after the disconnect completes");
});

test("the composition root hands the observer seam to IPC registration", async () => {
  const index = await readMainModule("index.ts");
  assert.match(index, /const setReplySuggestObserver = sidecarRuntime\.setReplySuggestObserver;/);
  const registerCall = index.indexOf("return registerIpcHandlers({");
  assert.ok(registerCall >= 0, "registerIpcHandlers call not found");
  const wiring = braceBody(index, index.indexOf("{", registerCall));
  assert.match(wiring, /setReplySuggestObserver,/);
});

test("the startup sweep retries a failed attempt until one succeeds", async () => {
  const records = [];
  const timers = [];
  const outcomes = [false, false, true];
  startReplySuggestStartupSweep({
    reap: async () => outcomes.shift() ?? true,
    log: (fields) => records.push(fields),
    setTimeout: (callback, delayMs) => {
      timers.push({ callback, delayMs });
      return { unref: () => undefined };
    },
    maxAttempts: 5,
    intervalMs: 1_000,
  });

  await nextTask();
  assert.deepEqual(records, [{ attempt: 1, outcome: "failed" }]);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delayMs, 1_000);

  timers[0].callback();
  await nextTask();
  assert.deepEqual(records, [
    { attempt: 1, outcome: "failed" },
    { attempt: 2, outcome: "failed" },
  ]);

  timers[1].callback();
  await nextTask();
  assert.deepEqual(records, [
    { attempt: 1, outcome: "failed" },
    { attempt: 2, outcome: "failed" },
    { attempt: 3, outcome: "ok" },
  ]);
  // Success stops the loop: no further timer is armed.
  assert.equal(timers.length, 2);
});

test("a rejecting sweep attempt counts as failed and stays bounded", async () => {
  const records = [];
  const timers = [];
  let unrefCalls = 0;
  startReplySuggestStartupSweep({
    reap: async () => {
      throw new Error("host not ready");
    },
    log: (fields) => records.push(fields),
    setTimeout: (callback, delayMs) => {
      timers.push({ callback, delayMs });
      return {
        unref: () => {
          unrefCalls += 1;
        },
      };
    },
    maxAttempts: 2,
    intervalMs: 1_000,
  });

  await nextTask();
  assert.deepEqual(records, [{ attempt: 1, outcome: "failed" }]);
  assert.equal(timers.length, 1);
  assert.equal(unrefCalls, 1, "the retry timer never keeps the process alive");

  timers[0].callback();
  await nextTask();
  assert.deepEqual(records, [
    { attempt: 1, outcome: "failed" },
    { attempt: 2, outcome: "failed" },
  ]);
  // The boot window closed: the sweep defers to the next launch.
  assert.equal(timers.length, 1);
});

test("install registers the observer, the content-free sweep record, and the getter", async () => {
  resetConfirmedQuitForTests();
  const appLogs = [];
  const observers = [];
  const timers = [];
  let reaped = 0;
  const manager = installWechatReplySuggestManager({
    getHost: () => ({
      call: async (method) => {
        if (method === "session.reapStale") {
          reaped += 1;
          return { deleted: 0 };
        }
        throw new Error(`unexpected host method ${method}`);
      },
    }),
    getSidecar: () => null,
    getConnection: async () => ({ state: "disconnected", configured: false }),
    ensureConnected: async () => false,
    resolveCommandShell: async () => ({
      configuredId: null,
      effective: null,
      fallback: false,
      choices: [],
    }),
    resolveAuth: async () => undefined,
    dropSession: async () => undefined,
    setObserver: (observer) => observers.push(observer),
    logger: {
      app: (...args) => appLogs.push(args),
    },
    setTimeout: (callback, delayMs) => {
      timers.push({ callback, delayMs });
      return { unref: () => undefined };
    },
  });

  await nextTask();
  assert.equal(reaped, 1);
  assert.equal(observers.length, 1);
  assert.equal(typeof observers[0], "function");
  assert.deepEqual(appLogs, [
    ["runtime", "info", "reply-suggest startup sweep", { data: { attempt: 1, outcome: "ok" } }],
  ]);
  assert.equal(timers.length, 0);
  assert.equal(getInstalledWechatReplySuggestManager(), manager);
  assert.equal(typeof manager.suggest, "function");
  assert.equal(typeof manager.abortActive, "function");
  resetConfirmedQuitForTests();
});
