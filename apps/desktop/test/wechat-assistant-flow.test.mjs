/**
 * The WeChat assistant's representative user path, exercised without a DOM.
 *
 * Opening the panel on a conversation runs the real session manager against
 * the real in-place selection slice: one session is created, mapped,
 * refreshed into inventory, and activated while the Conversations page and
 * its navigation stack stay exactly where the user left them. The panel's
 * prompt path then targets that same session with only the conversation id
 * and title as context.
 *
 * Only the host edge is fake: `api.getSession` is mocked, the manager gets an
 * in-memory map plus fake create/refresh effects, and `selectInPlace` calls
 * the real `selectSession(id, { inPlace: true })`. Everything else is the
 * production wiring the panel uses. Synthetic conversation summaries only;
 * no account data, keys, or message bodies.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const { createSessionSlice } = await import("../src/stores/slices/session-slice.ts");
const { createSessionCoordination } = await import("../src/stores/runtime/session-coordination.ts");
const { createSessionRuntime } = await import("../src/stores/runtime/session-runtime.ts");
const { api } = await import("../src/lib/api.ts");
const { withoutRecordKey } = await import("../src/stores/helpers/store-helpers.ts");
const { createAssistantSessionManager } = await import(
  "../src/features/wechat/conversations/assistant-session-manager.ts"
);
const contextModule = await import(
  "../src/features/wechat/conversations/assistant-context.ts"
);

function buildStore() {
  const projectActivations = [];
  let state = {
    activeSessionId: "session",
    sessions: [{ id: "session", mode: "agent" }],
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
    set: (patch) => {
      state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
    },
  };
  const runtime = createSessionRuntime(access);
  const coordination = createSessionCoordination({ ...access, runtime, withoutRecordKey });
  const slice = createSessionSlice({ ...access, runtime, ...coordination });
  return { stateRef: () => state, slice, projectActivations };
}

test("opening a conversation activates one mapped assistant session, then the prompt targets it", async (t) => {
  const { stateRef, slice, projectActivations } = buildStore();
  t.mock.method(api, "getSession", async () => ({
    session: { id: "assistant-wx-1", messages: [] },
  }));

  const creates = [];
  let refreshes = 0;
  const map = {};
  const manager = createAssistantSessionManager({
    loadMap: () => ({ ...map }),
    saveMap: (next) => {
      Object.assign(map, next);
    },
    listSessions: () => stateRef().sessions,
    createSession: async (title) => {
      creates.push(title);
      return { id: "assistant-wx-1" };
    },
    refreshSessions: async () => {
      refreshes += 1;
      // The store's own refresh publishes the created session, which is how
      // the in-place selection then finds its summary.
      stateRef().sessions = [
        { id: "assistant-wx-1", mode: "agent", messageCount: 0 },
        ...stateRef().sessions,
      ];
    },
    selectInPlace: (id) => slice.selectSession(id, { inPlace: true }),
  });

  const assistantId = await manager.ensure({
    accountKey: "account-a",
    wechatSessionId: "wx-1",
    title: "Assistant: Li Wei",
  });

  assert.equal(assistantId, "assistant-wx-1");
  assert.deepEqual(creates, ["Assistant: Li Wei"], "one create for the conversation");
  assert.equal(refreshes, 1, "the created session is refreshed into inventory");
  assert.deepEqual(
    map,
    { "account-a|wx-1": "assistant-wx-1" },
    "the conversation is mapped to its assistant session",
  );
  assert.equal(stateRef().activeSessionId, "assistant-wx-1", "the assistant session is active");
  assert.equal(stateRef().page, "conversations", "the Conversations page stays mounted");
  assert.deepEqual(stateRef().navStack, [{ page: "conversations" }], "no chat entry is pushed");
  assert.equal(stateRef().navIndex, 0);
  assert.deepEqual(projectActivations, [], "in-place activation never remaps the workspace");

  // The panel composer sends through the shared prompt path to that session.
  const sent = [];
  const sendPrompt = async (content, draft, sessionId) => {
    sent.push({ content, draft, sessionId });
    return true;
  };
  const context = { id: "wx-1", title: "Li Wei" };
  const accepted = await contextModule.submitAssistantPrompt({
    text: "  Summarize today  ",
    sessionId: assistantId,
    includeContext: true,
    context,
    sendPrompt,
  });

  assert.equal(accepted, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].sessionId, "assistant-wx-1", "the prompt goes to the mapped session");
  assert.equal(sent[0].draft, undefined);
  assert.equal(
    sent[0].content,
    `${contextModule.buildAssistantPromptPrefix(context)}\n\nSummarize today`,
    "the prompt is exactly the id/title context line plus the user text",
  );
  assert.match(sent[0].content, /wx-1/);
  assert.match(sent[0].content, /Li Wei/);
});
