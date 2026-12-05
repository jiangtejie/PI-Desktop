import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createSessionSlice } = await import("../src/stores/slices/session-slice.ts");
const { createSessionCoordination } = await import("../src/stores/runtime/session-coordination.ts");
const { createSessionRuntime } = await import("../src/stores/runtime/session-runtime.ts");
const { api } = await import("../src/lib/api.ts");
const { withoutRecordKey } = await import("../src/stores/helpers/store-helpers.ts");

function buildStore() {
  let state = {
    activeSessionId: "session",
    sessions: [
      { id: "session", mode: "agent" },
      { id: "assistant", mode: "agent" },
    ],
    runningSessions: {},
    pendingPlans: {},
    sessionMeta: {},
    planningStates: {},
    retainedTranscripts: {},
    retainedSessionIds: [],
    sessionHistory: {},
    navStack: [{ page: "conversations" }],
    navIndex: 0,
    page: "conversations",
    settingsOpen: false,
    settings: {},
    providers: [],
    recentModels: [],
    messages: [],
    workPanelContexts: {},
    workPanelOpen: false,
    workPanelTabs: [],
    activeWorkPanelTabId: undefined,
    workPanelFileRequest: null,
    fileManagerTabReceipts: {},
    pluginViews: [],
    acknowledgeSessionOutcome: () => Promise.resolve(),
    restorePendingPlan: () => {},
    restorePendingInteractive: () => {},
    showToast: () => {},
  };
  const access = {
    get: () => state,
    set: patch => { state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }; },
  };
  const runtime = createSessionRuntime(access);
  const coordination = createSessionCoordination({ ...access, runtime, withoutRecordKey });
  const slice = createSessionSlice({ ...access, runtime, ...coordination });
  return { stateRef: () => state, slice };
}

test("in-place selection activates the session without leaving Conversations", async (t) => {
  const { stateRef, slice } = buildStore();
  t.mock.method(api, "getSession", async () => ({
    session: { id: "assistant", messages: [{ id: "m", role: "user", content: "hi" }] },
  }));
  await slice.selectSession("assistant", { inPlace: true });
  const state = stateRef();
  assert.equal(state.activeSessionId, "assistant");
  assert.equal(state.page, "conversations", "the product page stays mounted");
  assert.deepEqual(state.navStack, [{ page: "conversations" }], "no chat entry is pushed");
  assert.equal(state.navIndex, 0);
  assert.ok(state.retainedSessionIds.includes("assistant"));
  assert.equal(state.selectingSessionId, undefined);
});

test("normal selection still opens the chat page and records history", async (t) => {
  const { stateRef, slice } = buildStore();
  t.mock.method(api, "getSession", async () => ({
    session: { id: "assistant", messages: [] },
  }));
  await slice.selectSession("assistant");
  const state = stateRef();
  assert.equal(state.page, "chat");
  assert.deepEqual(state.navStack.at(-1), { page: "chat", sessionId: "assistant" });
});
