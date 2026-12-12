import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate as flushImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const T0 = Date.UTC(2026, 11, 6, 9, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Lets pending promise chains and event-loop ticks run without sleeping. */
const flush = async () => {
  await flushImmediate();
  await flushImmediate();
};

async function withEngineModules(run) {
  const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const cycle = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/cycle.ts");
    const segments = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/segments.ts");
    return await run({ ...cycle, ...segments });
  } finally {
    await server.close();
  }
}

const msg = (id, sender, isSend, at, text = "") => ({
  id,
  sessionId: "s1",
  sender,
  kind: "text",
  text,
  createdAt: at,
  isSend,
});

const draft = (anchorMessageId, overrides = {}) => ({
  type: "inquiry",
  title: "要尺码表",
  summary: "s",
  customers: ["Li"],
  anchorMessageId,
  evidenceMessageIds: [anchorMessageId],
  ...overrides,
});

const reply = (issues = [], sameAs = []) => JSON.stringify({ issues, sameAs });

/**
 * The engine store as the cycle sees it. `setState` mirrors the host row shape
 * (the RPC fields are `watermarkMs`/`watermarkIds`/`lastMethod`/...), and
 * settlement candidates default to the provided open issues.
 */
function fakeStore(init = {}) {
  const store = {
    state: {
      watermarkMs: init.watermarkMs ?? 0,
      ids: init.ids ?? [],
      lastMethod: null,
      lastError: null,
    },
    stateRow: init.stateRow ?? null,
    watched: init.watched ?? [],
    openIssues: init.openIssues ?? [],
    settleCandidates: init.settleCandidates ?? init.openIssues ?? [],
    upserts: [],
    statusUpdates: [],
    setStateCalls: 0,
    getStateCalls: 0,
    listWatchedCalls: 0,
    listSettleCalls: 0,
    async listWatched() {
      store.listWatchedCalls += 1;
      return store.watched;
    },
    async getState() {
      store.getStateCalls += 1;
      return store.stateRow;
    },
    async setState(sessionId, sessionTitle, state) {
      store.setStateCalls += 1;
      store.session = { sessionId, sessionTitle };
      // The host row names the analysis trace `last*`; the write payload uses
      // the bare names. The fake records the row shape the brief asserts on.
      store.state = { ...state, lastMethod: state.method, lastError: state.error };
    },
    async listOpenIssues() {
      return store.openIssues;
    },
    async upsertIssue(input) {
      store.upserts.push(input);
      return `issue-${store.upserts.length}`;
    },
    async listSettleCandidates() {
      store.listSettleCalls += 1;
      return store.settleCandidates;
    },
    async setIssueStatus(issueId, status, extra) {
      store.statusUpdates.push({ issueId, status, ...extra });
      return true;
    },
  };
  return store;
}

const depsFor = (store, overrides = {}) => ({
  store,
  read: async () => ({ messages: [], truncated: false }),
  model: async () => reply(),
  now: () => T0,
  log: () => undefined,
  ...overrides,
});

test("a successful cycle advances the watermark; a failed batch does not", async () => {
  await withEngineModules(async ({ runExtractionCycle }) => {
    const store = fakeStore({ watermarkMs: 0 });
    const read = async () => ({ messages: [msg("a", "Li", false, T0, "有尺码表吗")], truncated: false });
    const model = async () => reply([draft("a")]);
    const result = await runExtractionCycle(
      depsFor(store, { read, model, now: () => T0 + 1000 }),
      { sessionId: "s1", sessionTitle: "S", watermarkMs: 0, watched: true },
    );
    assert.equal(result.issuesAdded, 1);
    assert.equal(store.state.watermarkMs, T0, "the watermark is the newest processed message moment");
    assert.deepEqual(store.state.ids, ["a"]);
    assert.equal(store.state.lastMethod, "llm");
    assert.equal(store.state.lastError, null);

    const failingModel = async () => {
      throw new Error("provider down");
    };
    const failingStore = fakeStore({ watermarkMs: 0 });
    const failing = await runExtractionCycle(
      depsFor(failingStore, { read, model: failingModel, now: () => T0 }),
      { sessionId: "s1", sessionTitle: "S", watermarkMs: 0, watched: true },
    );
    assert.equal(failing.errorCode, "LLM_FAILED");
    assert.equal(failingStore.state.watermarkMs, 0, "a failed batch keeps the watermark");
    assert.equal(failingStore.state.lastError, "LLM_FAILED");
    assert.equal(failingStore.state.lastMethod, "rule");
  });
});

test("a fenced or prose-wrapped JSON reply parses instead of failing the batch", async () => {
  await withEngineModules(async ({ runExtractionCycle }) => {
    const read = async () => ({
      messages: [msg("a", "Li", false, T0, "有尺码表吗")],
      truncated: false,
    });
    const replies = [
      async () => "```json\n" + reply([draft("a")]) + "\n```",
      async () => "Here is the extraction:\n" + reply([draft("a")]) + "\nDone.",
    ];
    for (const model of replies) {
      const store = fakeStore();
      const result = await runExtractionCycle(
        depsFor(store, { read, model }),
        { sessionId: "s1", sessionTitle: "S", watermarkMs: 0, watched: true },
      );
      assert.equal(result.errorCode, null, "a wrapper is not a model failure");
      assert.equal(result.issuesAdded, 1);
      assert.equal(store.state.lastMethod, "llm");
    }
  });
});

test("a structurally invalid fenced reply still fails closed", async () => {
  await withEngineModules(async ({ runExtractionCycle }) => {
    const store = fakeStore();
    const read = async () => ({
      messages: [msg("a", "Li", false, T0, "有尺码表吗")],
      truncated: false,
    });
    const model = async () =>
      "```json\n" +
      JSON.stringify({ issues: [{ type: "nope" }], sameAs: [] }) +
      "\n```";
    const result = await runExtractionCycle(
      depsFor(store, { read, model }),
      { sessionId: "s1", sessionTitle: "S", watermarkMs: 0, watched: true },
    );
    assert.equal(result.errorCode, "LLM_FAILED");
    assert.equal(store.state.lastMethod, "rule");
  });
});

test("a model error keeps its stable code instead of the LLM_FAILED default", async () => {
  await withEngineModules(async ({ runExtractionCycle }) => {
    const store = fakeStore();
    const read = async () => ({ messages: [msg("a", "Li", false, T0, "有尺码表吗")], truncated: false });
    const model = async () => {
      throw Object.assign(new Error("no usable binding"), { errorCode: "MODEL_UNAVAILABLE" });
    };
    const result = await runExtractionCycle(
      depsFor(store, { read, model }),
      { sessionId: "s1", sessionTitle: "S", watermarkMs: 0, watched: true },
    );
    assert.equal(result.errorCode, "MODEL_UNAVAILABLE", "the provider code survives the fallback");
    assert.equal(store.state.lastError, "MODEL_UNAVAILABLE");
    assert.equal(store.state.watermarkMs, 0, "the failed batch keeps the watermark");
  });
});

test("settle applies rule updates without a model call", async () => {
  await withEngineModules(async ({ runSettleCycle }) => {
    const store = fakeStore({
      openIssues: [{ id: "i1", status: "open", anchorAt: T0, customers: ["Li"], sessionId: "s1" }],
    });
    let modelCalls = 0;
    const result = await runSettleCycle(
      depsFor(store, {
        read: async () => ({ messages: [], truncated: false }),
        model: async () => {
          modelCalls += 1;
          return "";
        },
        now: () => T0 + 15 * DAY,
      }),
    );
    assert.equal(modelCalls, 0);
    assert.equal(result.stalled, 1);
    assert.equal(store.statusUpdates[0].status, "stalled");
    assert.equal(store.statusUpdates[0].autoDone, false);
  });
});

test("the overlap re-read drops seen ids and clamps a zero watermark to the epoch", async () => {
  await withEngineModules(async ({ runExtractionCycle }) => {
    const reads = [];
    const prompts = [];
    const store = fakeStore({ watermarkMs: T0 + 1000, ids: ["a"] });
    const read = async (sessionId, sinceMs, limit) => {
      reads.push({ sessionId, sinceMs, limit });
      return {
        messages: [
          msg("a", "Li", false, T0, "老的尺码表问题"),
          msg("b", "Li", false, T0 + 1000, "新的颜色问题"),
        ],
        truncated: false,
      };
    };
    const model = async (input) => {
      prompts.push(input);
      return reply([draft("b", { title: "要颜色", evidenceMessageIds: ["b"] })]);
    };
    await runExtractionCycle(
      depsFor(store, { read, model }),
      { sessionId: "s1", sessionTitle: "S", watermarkMs: T0 + 1000, watermarkIds: ["a"], watched: true },
    );
    assert.deepEqual(reads, [
      { sessionId: "s1", sinceMs: T0 + 1000 - 5 * MINUTE, limit: 200 },
    ], "the read starts five minutes before the watermark");
    assert.equal(prompts.length, 1);
    assert.ok(prompts[0].user.includes("新的颜色问题"));
    assert.ok(!prompts[0].user.includes("老的尺码表问题"), "seen ids never reach the model again");
    assert.equal(store.upserts.length, 1);
    assert.deepEqual(store.state.ids, ["a", "b"], "the seen set keeps the old id and appends the new one");
    assert.equal(store.state.watermarkMs, T0 + 1000);

    const fresh = fakeStore({ watermarkMs: 0 });
    const zeroRead = async (sessionId, sinceMs, limit) => {
      zeroRead.sinceMs = sinceMs;
      return { messages: [], truncated: false };
    };
    await runExtractionCycle(
      depsFor(fresh, { read: zeroRead }),
      { sessionId: "s1", sessionTitle: "S", watermarkMs: 0, watched: true },
    );
    assert.equal(zeroRead.sinceMs, 0, "a fresh watch row reads from the epoch, never negative");
  });
});

test("a truncated window whose whole page is seen still advances the watermark", async () => {
  await withEngineModules(async ({ runExtractionCycle }) => {
    const store = fakeStore({ watermarkMs: T0, ids: ["seen", "a", "b"] });
    const logs = [];
    let modelCalls = 0;
    const page = [
      msg("a", "Li", false, T0 + 10 * MINUTE),
      msg("b", "Li", false, T0 + 20 * MINUTE),
    ];
    const result = await runExtractionCycle(
      depsFor(store, {
        read: async () => ({ messages: page, truncated: true }),
        model: async () => {
          modelCalls += 1;
          return reply();
        },
        log: (message, data) => logs.push([message, data]),
      }),
      { sessionId: "s1", sessionTitle: "S", watermarkMs: T0, watermarkIds: ["seen", "a", "b"], watched: true },
    );
    assert.deepEqual(result, { issuesAdded: 0, merged: 0, batches: 0, errorCode: null });
    assert.equal(modelCalls, 0, "a fully seen page never reaches the model");
    assert.equal(store.setStateCalls, 1, "the stalled corner still records coverage");
    assert.equal(store.state.watermarkMs, T0 + 10 * MINUTE, "the watermark jumps to the oldest returned row");
    assert.deepEqual(store.state.ids, ["seen", "a", "b"], "the seen ids stay unchanged");
    assert.equal(store.state.coverage, "truncated");
    assert.ok(
      logs.some(([, data]) => String(data).includes("s1")),
      "the session is logged",
    );

    const idle = fakeStore({ watermarkMs: T0, ids: ["a"] });
    await runExtractionCycle(
      depsFor(idle, {
        read: async () => ({ messages: [msg("a", "Li", false, T0)], truncated: false }),
      }),
      { sessionId: "s1", sessionTitle: "S", watermarkMs: T0, watermarkIds: ["a"], watched: true },
    );
    assert.equal(idle.setStateCalls, 0, "a non-truncated fully seen page stays a no-op");
  });
});

test("the seen-id set keeps the newest ids by moment and evicts the oldest", async () => {
  await withEngineModules(({ mergeSeenIds }) => {
    const previous = Array.from({ length: 200 }, (_, index) => `old-${index}`);
    const merged = mergeSeenIds(previous, [msg("new-1", "Li", false, T0 + 2000), msg("new-2", "Li", false, T0 + 3000)]);
    assert.equal(merged.length, 200, "the set stays bounded at 200");
    assert.deepEqual(merged.slice(-2), ["new-1", "new-2"]);
    assert.ok(!merged.includes("old-0"), "the oldest id is evicted first");

    assert.deepEqual(mergeSeenIds(["a"], [msg("a", "Li", false, T0), msg("b", "Li", false, T0 + 1000)]), ["a", "b"]);
    assert.deepEqual(
      mergeSeenIds([], [msg("late", "Li", false, T0 + 2000), msg("early", "Li", false, T0 + 1000)]),
      ["early", "late"],
      "processed ids sort by moment, ties keep input order",
    );
    assert.deepEqual(
      mergeSeenIds([], [msg("x", "Li", false, T0), msg("y", "Li", false, T0)]),
      ["x", "y"],
    );
    assert.deepEqual(mergeSeenIds([], [], 200), []);
  });
});

test("one extraction pass is in flight at a time and manual analysis waits for it", async () => {
  await withEngineModules(async ({ createWechatIssueCycleRunner }) => {
    let prepareCalls = 0;
    let releaseFirst;
    const holdFirst = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const watchedStore = fakeStore();
    const analyzeStore = fakeStore();
    const analyzeDeps = depsFor(analyzeStore, {
      read: async () => ({ messages: [msg("a", "Li", false, T0, "有尺码表吗")], truncated: false }),
      model: async () => reply([draft("a")]),
    });
    const purposes = [];
    const runner = createWechatIssueCycleRunner({
      prepare: async (input) => {
        prepareCalls += 1;
        purposes.push(input.manual);
        const call = prepareCalls;
        if (call === 1) await holdFirst;
        return {
          enabled: true,
          thresholds: { autoCloseHours: 72, stalledDays: 14 },
          deps: call === 1 ? depsFor(watchedStore) : analyzeDeps,
        };
      },
      now: () => T0,
      log: () => undefined,
    });

    const firstPass = runner.runWatchedPass();
    await flush();
    assert.equal(prepareCalls, 1, "the first tick took the extraction slot");
    await runner.runWatchedPass();
    assert.equal(prepareCalls, 1, "a tick while busy skips without preparing");

    let analyzed = null;
    const analyze = runner
      .analyzeNow("s1", "S")
      .then((result) => {
        analyzed = result;
        return result;
      });
    await flush();
    assert.equal(analyzed, null, "analyzeNow awaits the in-flight pass");
    assert.equal(prepareCalls, 1, "no second prepare happens while the first pass is busy");

    releaseFirst();
    await firstPass;
    const result = await analyze;
    assert.equal(prepareCalls, 2, "analyze prepares its own pass once the slot is free");
    assert.deepEqual(purposes, [false, true], "the tick prepares a cycle pass; analyze prepares a manual one");
    assert.equal(result.issuesAdded, 1);
    assert.equal(analyzed.issuesAdded, 1);
    assert.equal(analyzeStore.setStateCalls, 1);
  });
});

test("settle repairs non-positive thresholds with its defaults", async () => {
  await withEngineModules(async ({ runSettleCycle }) => {
    const store = fakeStore({
      settleCandidates: [
        { id: "fresh", sessionId: "s1", status: "open", anchorAt: T0, customers: ["Li"], followUp: false, autoDone: false },
        { id: "followed", sessionId: "s2", status: "open", anchorAt: T0, customers: ["Wang"], followUp: true, followUpAt: T0 + HOUR, autoDone: false },
      ],
    });
    const read = async (sessionId) => ({
      messages: sessionId === "s2" ? [msg("r", "Me", true, T0 + HOUR)] : [],
      truncated: false,
    });
    // A settings normalizer can floor a sub-unit value to 0; treating that as
    // the value would stall a one-hour-old issue and close nothing at 74h.
    const result = await runSettleCycle(
      depsFor(store, { read, now: () => T0 + 74 * HOUR }),
      { autoCloseHours: 0, stalledDays: 0 },
    );
    assert.equal(result.closed, 1, "the default 72h auto-close still applies");
    assert.equal(result.stalled, 0, "the default 14d stall window still applies");
    assert.deepEqual(store.statusUpdates.map((update) => [update.issueId, update.status]), [["followed", "done"]]);
  });
});

test("settle skips truncated sessions and applies the rest", async () => {
  await withEngineModules(async ({ runSettleCycle }) => {
    const store = fakeStore({
      settleCandidates: [
        { id: "i1", sessionId: "s1", status: "open", anchorAt: T0, customers: ["Li"], followUp: false, autoDone: false },
        { id: "i2", sessionId: "s2", status: "open", anchorAt: T0 + HOUR, customers: ["Wang"], followUp: false, autoDone: false },
      ],
    });
    const reads = [];
    const logs = [];
    const read = async (sessionId, sinceMs, limit) => {
      reads.push({ sessionId, sinceMs, limit });
      return { messages: [], truncated: sessionId === "s1" };
    };
    const result = await runSettleCycle(
      depsFor(store, {
        read,
        now: () => T0 + 15 * DAY,
        log: (message, data) => logs.push([message, data]),
      }),
    );
    assert.deepEqual(reads, [
      { sessionId: "s1", sinceMs: T0, limit: 200 },
      { sessionId: "s2", sinceMs: T0 + HOUR, limit: 200 },
    ]);
    assert.equal(result.stalled, 1);
    assert.deepEqual(store.statusUpdates.map((update) => update.issueId), ["i2"], "the truncated session is not settled");
    assert.ok(
      logs.some(([message, data]) => /truncated/.test(message) && String(data).includes("s1")),
      "the skipped session is logged with its id",
    );
  });
});

test("settle persists a refreshed follow-up moment and skips unchanged rows", async () => {
  await withEngineModules(async ({ runSettleCycle }) => {
    const store = fakeStore({
      settleCandidates: [
        { id: "changed", sessionId: "s1", status: "open", anchorAt: T0, customers: ["Li"], followUp: false, autoDone: false },
        { id: "same", sessionId: "s2", status: "open", anchorAt: T0, customers: ["Wang"], followUp: true, followUpAt: T0 + HOUR, autoDone: false },
      ],
    });
    // Both sessions got a reply an hour after the anchor and a customer tail
    // two hours after it, so neither closes; "changed" gains a follow-up
    // moment, "same" already carries the one the pass would write.
    const read = async () => ({
      messages: [msg("reply", "Me", true, T0 + HOUR), msg("tail", "Li", false, T0 + 2 * HOUR)],
      truncated: false,
    });
    const result = await runSettleCycle(depsFor(store, { read, now: () => T0 + 20 * DAY }));
    assert.deepEqual(result, { closed: 0, stalled: 0 });
    assert.deepEqual(
      store.statusUpdates,
      [{ issueId: "changed", status: "open", autoDone: false, followUp: true, followUpAt: T0 + HOUR, expectedStatus: "open" }],
      "only the refreshed follow-up is written; the unchanged row costs no write",
    );
  });
});

test("settle writes carry the open precondition and a no-op is not an error", async () => {
  await withEngineModules(async ({ runSettleCycle }) => {
    const store = fakeStore({
      settleCandidates: [
        { id: "i1", sessionId: "s1", status: "open", anchorAt: T0, customers: ["Li"], followUp: false, autoDone: false },
        { id: "i2", sessionId: "s2", status: "open", anchorAt: T0, customers: ["Wang"], followUp: false, autoDone: false },
      ],
    });
    // The operator already moved i1 between the candidate read and the write,
    // so the host turns that guarded write into a no-op (resolves false).
    store.setIssueStatus = async (issueId, status, extra) => {
      store.statusUpdates.push({ issueId, status, ...extra });
      return issueId !== "i1";
    };
    const result = await runSettleCycle(
      depsFor(store, { read: async () => ({ messages: [], truncated: false }), now: () => T0 + 15 * DAY }),
    );
    assert.deepEqual(result, { closed: 0, stalled: 1 }, "only the applied transition is counted");
    assert.deepEqual(
      store.statusUpdates.map((update) => [update.issueId, update.expectedStatus]),
      [["i1", "open"], ["i2", "open"]],
      "every settle write expects the row to still be open",
    );
  });
});

test("a model call past its deadline fails the batch with LLM_TIMEOUT and frees the slot", async () => {
  await withEngineModules(async ({ createWechatIssueCycleRunner }) => {
    const store = fakeStore({
      watched: [{ sessionId: "s1", sessionTitle: "S", watched: true, watermarkMs: 0 }],
    });
    const logs = [];
    let modelCalls = 0;
    const runner = createWechatIssueCycleRunner({
      prepare: async () => ({
        enabled: true,
        thresholds: { autoCloseHours: 72, stalledDays: 14 },
        deps: depsFor(store, {
          read: async () => ({ messages: [msg("a", "Li", false, T0, "有尺码表吗")], truncated: false }),
          // A provider that never answers and ignores the abort signal.
          model: () => {
            modelCalls += 1;
            return new Promise(() => {});
          },
          log: (message, data) => logs.push([message, data]),
        }),
      }),
      now: () => T0,
      log: () => undefined,
      modelTimeoutMs: 20,
    });
    await runner.runWatchedPass();
    assert.equal(modelCalls, 1, "the pass reached the model once");
    assert.equal(store.state.lastError, "LLM_TIMEOUT", "the deadline stamps a stable code");
    assert.equal(store.state.watermarkMs, 0, "the timed-out batch keeps the watermark");
    assert.equal(store.upserts.length, 1, "the rule fallback still runs on the batch");
    assert.equal(store.upserts[0].draft.doubt, true, "the fallback draft is the doubtful rule hit");
    assert.ok(
      logs.some(([message, data]) => /batch failed/.test(message) && data === "LLM_TIMEOUT"),
      "the deadline failure is logged with its stable code",
    );
    assert.equal(runner.getState().extractionBusy, false, "the in-flight slot is released");
    // A follow-up tick takes the slot again instead of staying wedged.
    await runner.runWatchedPass();
    assert.equal(modelCalls, 2, "the next tick runs a fresh pass");
  });
});

test("a watched pass starts from the fair order and continues round-robin from the cursor", async () => {
  await withEngineModules(async ({ createWechatIssueCycleRunner }) => {
    const watched = [
      { sessionId: "s1", sessionTitle: "S1", watched: true, watermarkMs: 0, lastAnalyzedAt: T0 - 10 * MINUTE },
      { sessionId: "s2", sessionTitle: "S2", watched: true, watermarkMs: 0, lastAnalyzedAt: T0 - 50 * MINUTE },
      { sessionId: "s3", sessionTitle: "S3", watched: true, watermarkMs: 0, lastAnalyzedAt: T0 - 30 * MINUTE },
      { sessionId: "s4", sessionTitle: "S4", watched: true, watermarkMs: 0, lastAnalyzedAt: T0 - 5 * MINUTE },
      { sessionId: "s5", sessionTitle: "S5", watched: true, watermarkMs: 0 },
    ];
    const store = fakeStore({ watched });
    const reads = [];
    const runner = createWechatIssueCycleRunner({
      prepare: async () => ({
        enabled: true,
        thresholds: { autoCloseHours: 72, stalledDays: 14 },
        deps: depsFor(store, {
          read: async (sessionId) => {
            reads.push(sessionId);
            return { messages: [], truncated: false };
          },
        }),
      }),
      now: () => T0,
      log: () => undefined,
    });
    let cursor = await runner.runWatchedPass();
    assert.deepEqual(
      reads,
      ["s5", "s2", "s3"],
      "the first pass keeps the fair order: the never-analysed row goes first, then the oldest analysis moments",
    );
    assert.equal(cursor, "s3", "the cursor is the last visited session");
    assert.equal(store.listWatchedCalls, 1);

    // The first tick wrote no state (idle reads), yet the second tick must
    // not re-select the same oldest stamps: it continues after the cursor in
    // session-id order with wraparound and reaches the sessions behind them.
    reads.length = 0;
    cursor = await runner.runWatchedPass(cursor);
    assert.deepEqual(reads, ["s4", "s5", "s1"], "the second tick visits the remaining sessions, not the same three");
    assert.equal(cursor, "s1", "the cursor advances to the second tick's last session");
    const visited = new Set(["s5", "s2", "s3", ...reads]);
    assert.equal(visited.size, 5, "two ticks cover the whole watchlist (ceil(5 / 3) = 2)");

    // A cursor whose session left the watchlist restarts from the fair
    // order's first row instead of stalling the rotation.
    reads.length = 0;
    store.watched = watched.filter((row) => row.sessionId !== "s1");
    cursor = await runner.runWatchedPass("s1");
    assert.deepEqual(reads, ["s5", "s2", "s3"], "a lost cursor restarts from the fair order");
    assert.equal(cursor, "s3");
  });
});

test("manual analyze of an unwatched session uses a virtual watermark and does not watch it", async () => {
  await withEngineModules(async ({ createWechatIssueCycleRunner }) => {
    const store = fakeStore();
    const reads = [];
    const deps = depsFor(store, {
      read: async (sessionId, sinceMs, limit) => {
        reads.push({ sessionId, sinceMs, limit });
        return { messages: [msg("a", "Li", false, T0, "有尺码表吗")], truncated: false };
      },
      model: async () => reply([draft("a")]),
    });
    const purposes = [];
    const runner = createWechatIssueCycleRunner({
      prepare: async (input) => {
        purposes.push(input.manual);
        return { enabled: true, thresholds: { autoCloseHours: 72, stalledDays: 14 }, deps };
      },
      now: () => T0,
      log: () => undefined,
    });
    const result = await runner.analyzeNow("s9", "Studio");
    assert.deepEqual(purposes, [true], "manual analysis is prepared as a manual pass");
    assert.deepEqual(reads, [{ sessionId: "s9", sinceMs: 0, limit: 200 }], "an unwatched row starts at the epoch");
    assert.equal(result.issuesAdded, 1);
    assert.equal(store.setStateCalls, 1);
    assert.equal(store.session.sessionTitle, "Studio");
    assert.equal(store.state.watermarkMs, T0, "the virtual analysis still remembers what it read");

    store.stateRow = { sessionId: "s9", sessionTitle: "Studio", watched: true, watermarkMs: T0 + 10 * MINUTE, watermarkIds: ["old"] };
    await runner.analyzeNow("s9", "Studio");
    assert.equal(reads.at(-1).sinceMs, T0 + 10 * MINUTE - 5 * MINUTE, "a stored row re-reads from its own overlap");
  });
});

test("a disabled engine performs no store reads and no model calls", async () => {
  await withEngineModules(async ({ createWechatIssueCycleRunner }) => {
    const store = fakeStore();
    let modelCalls = 0;
    const purposes = [];
    const runner = createWechatIssueCycleRunner({
      prepare: async (input) => {
        purposes.push(input.manual);
        return {
          enabled: false,
          thresholds: { autoCloseHours: 72, stalledDays: 14 },
          deps: depsFor(store, {
            model: async () => {
              modelCalls += 1;
              return reply();
            },
          }),
        };
      },
      now: () => T0,
      log: () => undefined,
    });
    await runner.runWatchedPass();
    await runner.runSettlePass();
    assert.deepEqual(purposes, [false, false]);
    assert.equal(store.listWatchedCalls, 0, "no watch-list read while the engine is off");
    assert.equal(store.listSettleCalls, 0, "no settle candidate read while the engine is off");
    assert.equal(modelCalls, 0);
  });
});

test("manual analysis fails closed with WECHAT_UNSUPPORTED while the engine is disabled", async () => {
  await withEngineModules(async ({ createWechatIssueCycleRunner }) => {
    const store = fakeStore();
    let modelCalls = 0;
    const runner = createWechatIssueCycleRunner({
      prepare: async () => ({
        enabled: false,
        thresholds: { autoCloseHours: 72, stalledDays: 14 },
        deps: depsFor(store, {
          model: async () => {
            modelCalls += 1;
            return reply();
          },
        }),
      }),
      now: () => T0,
      log: () => undefined,
    });
    await assert.rejects(
      runner.analyzeNow("s1", "S"),
      (error) => error.errorCode === "WECHAT_UNSUPPORTED",
      "the global switch off refuses manual analysis",
    );
    assert.equal(store.getStateCalls, 0, "the disabled manual path reads no issue state");
    assert.equal(store.setStateCalls, 0);
    assert.equal(modelCalls, 0, "no model call while disabled");
  });
});

test("manual analysis fails closed when no pass context is available", async () => {
  await withEngineModules(async ({ createWechatIssueCycleRunner }) => {
    const runner = createWechatIssueCycleRunner({
      prepare: async () => null,
      now: () => T0,
      log: () => undefined,
    });
    await assert.rejects(
      runner.analyzeNow("s1", "S"),
      (error) => error.errorCode === "WECHAT_RESTARTING",
      "no host, account, or connection means the manual channel reports a restartable failure",
    );
  });
});

test("the wiring reads open issues only and stamps an unavailable model without a call", async () => {
  const source = await readFile(
    new URL("../electron/main/runtime/wechat-issue-engine/index.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /normalizeWechatIssueSettings\(/);
  assert.match(source, /MODEL_UNAVAILABLE/);
  assert.match(source, /wechatMessagesSince\(/);
  assert.match(source, /statuses: \["open"\]/);
  assert.doesNotMatch(source, /wechat\.issues\.watch\.set/);
  assert.doesNotMatch(source, /"archived"/);
  // The settle precondition rides the engine-only store adapter, and the
  // per-call deadline composes with the engine stop signal.
  assert.match(source, /expectedStatus/);
  assert.match(source, /AbortSignal\.any\(\[signal, callSignal\]\)/);
});
