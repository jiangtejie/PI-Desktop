import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { register } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));

// The slices and the bootstrap path read renderer preferences through
// `localStorage` both at import time and during boot; install the same
// in-memory shim the other store tests use so the landing state is
// deterministic.
const previousLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const storedValues = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  writable: true,
  value: {
    getItem: (key) => (storedValues.has(key) ? storedValues.get(key) : null),
    setItem: (key, value) => storedValues.set(key, String(value)),
  },
});
test.after(() => {
  if (previousLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", previousLocalStorage);
  } else {
    delete globalThis.localStorage;
  }
});

const { createInitialState } = await import("../src/stores/slices/initial-state.ts");
const {
  DEFAULT_PRIVATE_DOMAIN_PAGE,
} = await import("../src/lib/private-domain-pages.ts");
const {
  LAST_SHELL_STORAGE_KEY,
  readLastShell,
} = await import("../src/lib/last-shell.ts");
const { isPendingPlan, latestPlanProposal } = await import("../src/lib/plan-mode-state.ts");
const sidebar = await import("../src/lib/sidebar-preferences.ts");
const { settleBootstrapRequests } = await import("../src/lib/bootstrap-result.ts");

// Run the store's real `bootstrap` method, not a copy of its logic: the
// property initializer is lifted out of `app-store.ts` and executed against a
// seeded initial state and mocked host ports.
const source = await readFile(new URL("../src/stores/app-store.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("app-store.ts", source, ts.ScriptTarget.Latest, true);
let bootstrap;
function visit(node) {
  if (ts.isPropertyAssignment(node) && node.name.getText(ast) === "bootstrap") {
    bootstrap = node.initializer;
  }
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(bootstrap, "app-store.ts declares the bootstrap method");
const code = ts.transpileModule(`let bootstrapGeneration = 0; return (${bootstrap.getText(ast)});`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

/** One successful host boot with no persisted renderer state. */
async function runBootstrap({ plans = [], lastShell = null } = {}) {
  storedValues.clear();
  if (lastShell) storedValues.set(LAST_SHELL_STORAGE_KEY, lastShell);
  let state = createInitialState();
  let selectedSessionId;
  const bindings = {
    get: () => ({
      ...state,
      refreshPluginViews: async () => {},
      selectSession: async (id) => {
        selectedSessionId = id;
      },
    }),
    set: (update) => {
      const patch = typeof update === "function" ? update(state) : update;
      state = { ...state, ...patch };
    },
    api: {
      getSidebarPreferences: async () => null,
      setSidebarPreferences: async () => {},
      listProjects: async () => ({ projects: [] }),
      getSettings: async () => ({ defaultMode: "agent" }),
      getVersion: async () => ({ protocolVersion: 11 }),
      health: async () => ({ ok: true }),
      listSessions: async () => ({ sessions: [] }),
      listProviders: async () => ({ providers: [] }),
      getProject: async () => ({ workspace: null }),
      getOnboarding: async () => ({}),
      listPlugins: async () => ({ plugins: [] }),
      listNotifications: async () => ({ notifications: [], unreadCount: 0 }),
      pendingPlans: async () => ({ plans }),
    },
    normalizeMode: (mode) => mode,
    migrateKeybindingOverrides: (value) => value,
    restoreSidebarPreferences: sidebar.restoreSidebarPreferences,
    sidebarPreferencesState: sidebar.sidebarPreferencesState,
    settleBootstrapRequests,
    PROTOCOL_VERSION: 11,
    withProjectDisplayName: (value) => value,
    projectWorkspaceFromPath: (path) => ({ path }),
    promoteProjectPath: (paths, path) => [...new Set([...paths, path])],
    upsertWorkspace: (projects, workspace) => [
      ...projects.filter((project) => project.path !== workspace.path),
      workspace,
    ],
    decorateSessions: (value) => value,
    isPendingPlan,
    latestPlanProposal,
    latestSessionOutcomes: () => ({}),
    openPlanArtifact: () => {},
    saveSidebarPreferences: () => {},
    preferencesFromState: (value) => value,
    rememberProject: () => {},
    switchWorkPanelSession: () => ({}),
    clearSessionPanes: () => ({}),
    readLastShell,
    DEFAULT_PRIVATE_DOMAIN_PAGE,
  };
  const run = new Function(...Object.keys(bindings), code)(...Object.values(bindings));
  await run();
  return { state, selectedSessionId };
}

test("the first launch lands on the Conversations home", async () => {
  const { state, selectedSessionId } = await runBootstrap();
  assert.equal(state.ready, true);
  assert.equal(state.error, null);
  // Task 1 defines Conversations as the product home; the boot must not
  // override it with the legacy chat route.
  assert.equal(state.page, DEFAULT_PRIVATE_DOMAIN_PAGE);
  assert.equal(state.page, "conversations");
  assert.deepEqual(state.navStack[state.navIndex], { page: "conversations" });
  assert.equal(state.navIndex, state.navStack.length - 1);
  // The home landing keeps the empty draft: opening the app must not create
  // or restore a session on its own.
  assert.equal(state.activeSessionId, undefined);
  assert.equal(state.draftConfiguration, null);
  assert.deepEqual(state.messages, []);
  assert.equal(selectedSessionId, undefined);
});

test("a returning Assistant shell reopens the Assistant empty home", async () => {
  const { state, selectedSessionId } = await runBootstrap({ lastShell: "chat" });
  assert.equal(state.ready, true);
  assert.equal(state.page, "chat");
  assert.deepEqual(state.navStack[state.navIndex], { page: "chat" });
  // The shell is restored, never a transcript: launch still shows the
  // unpersisted home and does not create or select a session.
  assert.equal(state.activeSessionId, undefined);
  assert.equal(state.draftConfiguration, null);
  assert.deepEqual(state.messages, []);
  assert.equal(selectedSessionId, undefined);
});

test("a live host plan still selects its owning session instead of the home landing", async () => {
  const { state, selectedSessionId } = await runBootstrap({
    plans: [{ id: "plan-live", sessionId: "session-live", status: "pending" }],
  });
  assert.equal(selectedSessionId, "session-live");
  // The plan exception hands the landing to selectSession; bootstrap itself
  // must not append a home entry that would cover the plan's session.
  assert.equal(state.page, "conversations");
  assert.equal(state.navStack.length, 1);
});
