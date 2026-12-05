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
  const projectActivations = [];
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
    settingsOpen: true,
    settings: {},
    providers: [],
    recentModels: [],
    messages: [],
    activeProjectPath: undefined,
    activateProject: async (path) => {
      projectActivations.push(path);
      return { path };
    },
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
  return { stateRef: () => state, slice, projectActivations };
}

test("in-place selection activates the session without leaving Conversations", async (t) => {
  const { stateRef, slice } = buildStore();
  t.mock.method(api, "getSession", async () => ({
    session: { id: "assistant", messages: [{ id: "m", role: "user", content: "hi" }] },
  }));
  await slice.selectSession("assistant", { inPlace: true });
  const state = stateRef();
  assert.equal(state.activeSessionId, "assistant");
  assert.deepEqual(
    state.messages,
    [{ id: "m", role: "user", content: "hi" }],
    "the detail read still commits to the visible transcript",
  );
  assert.equal(state.isRunning, false, "an idle session is not marked running");
  assert.equal(state.page, "conversations", "the product page stays mounted");
  assert.equal(
    state.settingsOpen,
    true,
    "in-place selection does not close a Settings dialog over the page",
  );
  assert.deepEqual(state.navStack, [{ page: "conversations" }], "no chat entry is pushed");
  assert.equal(state.navIndex, 0);
  assert.ok(state.retainedSessionIds.includes("assistant"));
  assert.equal(state.selectingSessionId, undefined);
});

test("in-place selection of a detail-only session skips workspace alignment", async (t) => {
  // The target is absent from `sessions`, so selection cannot align from a
  // summary and would otherwise align from the detail read. In-place
  // selection must skip that path too, or the panel remaps the active project
  // under a page that is merely observing the session.
  const { stateRef, slice, projectActivations } = buildStore();
  t.mock.method(api, "getSession", async () => ({
    session: {
      id: "detail-only",
      projectPath: "D:/work/project",
      messages: [{ id: "m", role: "user", content: "hi" }],
    },
  }));
  await slice.selectSession("detail-only", { inPlace: true });
  assert.equal(api.getSession.mock.callCount(), 1, "selection still reads the detail");
  assert.deepEqual(
    projectActivations,
    [],
    "in-place selection must not activate the detail project",
  );
  const state = stateRef();
  assert.equal(state.activeSessionId, "detail-only");
  assert.deepEqual(state.messages, [{ id: "m", role: "user", content: "hi" }]);
  assert.equal(state.isRunning, false);
  assert.equal(state.page, "conversations", "the product page stays mounted");
  assert.equal(state.settingsOpen, true, "in-place selection keeps Settings open");
  assert.deepEqual(state.navStack, [{ page: "conversations" }], "no chat entry is pushed");
  assert.equal(state.navIndex, 0);
  assert.ok(state.retainedSessionIds.includes("detail-only"));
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
  assert.equal(state.settingsOpen, false, "leaving for the chat page closes Settings");
  assert.deepEqual(state.navStack.at(-1), { page: "chat", sessionId: "assistant" });
});
