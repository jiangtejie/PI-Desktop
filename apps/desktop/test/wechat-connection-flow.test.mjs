/**
 * Settings -> WeChat connection workflow.
 *
 * `wechat-connection-flow` is DOM-free and takes the typed connection API as a
 * dependency, so these tests drive the page workflow against a fake Main:
 * mount load, staging gates, action results, error persistence, stale answers,
 * replace ordering, and busy/settled transitions. The render suite covers the
 * card; this suite covers the page's workflow and state transitions.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

let server;
let createWechatConnectionFlow;

before(async () => {
  server = await createServer({
    root: ROOT,
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  ({ createWechatConnectionFlow } = await server.ssrLoadModule(
    "/src/features/wechat/wechat-connection-flow.ts",
  ));
});

after(async () => {
  await server?.close();
});

function status(overrides = {}) {
  return { state: "disconnected", configured: false, platformSupported: true, ...overrides };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Records every API call by channel name, in order. */
function createFakeApi(overrides = {}) {
  const calls = [];
  const handlers = {
    get: async () => status(),
    status: async () => status(),
    chooseRoot: async () => ({ canceled: true }),
    selectRoot: async () => ({ canceled: true }),
    importKeyRing: async () => ({ canceled: true }),
    importImageKeys: async () => ({ canceled: true }),
    acquireKeys: async () => ({
      version: 2,
      keyCount: 20,
      coverage: {
        layer: "db-keys",
        matched: 20,
        total: 20,
        missing: [],
        invalid: [],
        skipped: [],
        required: { session: true, contact: true, message: true },
        ok: true,
        partial: false,
      },
      provider: { id: "config-cipher-2026", version: "1.0.0", wechatVersion: null },
      candidates: 46,
      versionUnknown: true,
    }),
    connect: async () => status({ state: "connected", configured: true }),
    cancel: async () => status(),
    disconnect: async () => status(),
    ...overrides,
  };
  const api = { calls };
  for (const [name, handler] of Object.entries(handlers)) {
    api[name] = async (...args) => {
      calls.push(name);
      return handler(...args);
    };
  }
  return api;
}

function count(api, name) {
  return api.calls.filter((call) => call === name).length;
}

function recordBusy(flow) {
  const transitions = [flow.getState().busy];
  flow.subscribe(() => {
    const busy = flow.getState().busy;
    if (transitions.at(-1) !== busy) transitions.push(busy);
  });
  return transitions;
}

test("mount load publishes the stored snapshot without starting the service", async () => {
  const pending = deferred();
  const api = createFakeApi({ get: () => pending.promise });
  const flow = createWechatConnectionFlow(api);

  const load = flow.load();
  let state = flow.getState();
  assert.equal(state.status, null);
  assert.equal(state.loading, true);
  assert.equal(state.busy, "load");

  pending.resolve(status());
  await load;
  state = flow.getState();
  assert.equal(state.status.state, "disconnected");
  assert.equal(state.loading, false);
  assert.equal(state.busy, null);
  assert.equal(count(api, "get"), 1);
  assert.equal(
    count(api, "status"),
    0,
    "the mount load reads the stored snapshot and never asks for a lazy start",
  );
});

test("passive reads stay on the stored snapshot and only Refresh asks for status", async () => {
  const api = createFakeApi({
    get: async () => status({ state: "disconnected", configured: true }),
    status: async () => status({ state: "connected", configured: true }),
  });
  const flow = createWechatConnectionFlow(api);

  await flow.load();
  assert.equal(flow.getState().status.state, "disconnected");
  assert.equal(flow.getState().status.configured, true);
  assert.equal(count(api, "get"), 1);
  assert.equal(count(api, "status"), 0, "the mount load never starts the service");

  // The settings-overlay close re-reads through the same passive channel.
  await flow.sync();
  assert.equal(count(api, "get"), 2);
  assert.equal(count(api, "status"), 0, "a visibility re-read never starts the service");
  assert.equal(flow.getState().loading, false);
  assert.equal(flow.getState().busy, null);

  // Refresh is the explicit lazy-start entry and reads the live status.
  await flow.refresh();
  assert.equal(count(api, "status"), 1);
  assert.equal(flow.getState().status.state, "connected");
});

test("a passive sync keeps a visible action error and applies the new status", async () => {
  const failure = Object.assign(new Error("invalid keys"), {
    code: "WECHAT_KEY_INVALID",
    errorCode: "WECHAT_KEY_INVALID",
  });
  let fail = true;
  const api = createFakeApi({
    get: async () => status(),
    status: async () => {
      if (fail) throw failure;
      return status({ state: "connected", configured: true });
    },
  });
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  await flow.refresh();
  assert.equal(flow.getState().actionError, "WECHAT_KEY_INVALID");

  fail = false;
  await flow.sync();
  const state = flow.getState();
  assert.equal(
    state.actionError,
    "WECHAT_KEY_INVALID",
    "only an explicit Refresh/Retry accepts the stored state",
  );
  assert.equal(state.status.configured, false);
});

test("a discovered account selection stages its path and resets stale keys", async () => {
  const api = createFakeApi({
    selectRoot: async (rootId) => ({
      path: `D:/WeChat/accounts/${rootId}`,
    }),
    importKeyRing: async () => ({ version: 2, keyCount: 20 }),
  });
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  await flow.importKeyRing();
  assert.deepEqual(flow.getState().staged.keyRing, { version: 2, keyCount: 20 });

  await flow.selectRoot("wxid_alpha");
  assert.equal(flow.getState().staged.root, "D:/WeChat/accounts/wxid_alpha");
  assert.equal(flow.getState().staged.keyRing, null, "a new folder clears the old keys");
  assert.equal(count(api, "chooseRoot"), 0, "the dropdown never opens the native picker");
  assert.deepEqual(
    api.calls.filter((name) => name === "selectRoot").length,
    1,
  );
});

test("connect needs a staged folder and key ring and applies the returned status", async () => {
  const api = createFakeApi({
    chooseRoot: async () => ({ path: "D:\\WeChat\\account" }),
    importKeyRing: async () => ({ version: 2, keyCount: 20 }),
    connect: async () =>
      status({ state: "connected", configured: true, dataRoot: "D:\\WeChat\\account" }),
  });
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  const statusReads = count(api, "status");

  await flow.connect();
  assert.equal(count(api, "connect"), 0, "nothing staged: no connect is attempted");
  assert.equal(flow.getState().actionError, null);

  await flow.chooseRoot();
  assert.equal(flow.getState().staged.root, "D:\\WeChat\\account");
  await flow.connect();
  assert.equal(count(api, "connect"), 0, "a folder without keys is not connectable");

  await flow.importKeyRing();
  assert.deepEqual(flow.getState().staged.keyRing, { version: 2, keyCount: 20 });
  await flow.connect();

  assert.equal(count(api, "connect"), 1);
  const state = flow.getState();
  assert.equal(state.status.state, "connected");
  assert.equal(state.staged.root, null);
  assert.equal(state.staged.keyRing, null);
  assert.equal(state.busy, null);
  assert.equal(
    count(api, "status"),
    statusReads,
    "a successful connect applies its own status without an extra refresh",
  );
});

test("a rejected action keeps its error visible after the automatic status re-read", async () => {
  const failure = Object.assign(new Error("invalid keys"), {
    code: "WECHAT_KEY_INVALID",
    errorCode: "WECHAT_KEY_INVALID",
  });
  const api = createFakeApi({
    chooseRoot: async () => ({ path: "D:\\WeChat\\account" }),
    importKeyRing: async () => ({ version: 2, keyCount: 20 }),
    connect: async () => {
      throw failure;
    },
  });
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  await flow.chooseRoot();
  await flow.importKeyRing();
  const statusReads = count(api, "status");

  await flow.connect();
  let state = flow.getState();
  assert.equal(count(api, "status"), statusReads + 1, "the failed action re-reads the truth");
  assert.equal(state.status.state, "disconnected");
  assert.equal(state.actionError, "WECHAT_KEY_INVALID");
  assert.equal(state.busy, null);

  // A deliberate Retry/Refresh accepts the stored state and clears the banner.
  await flow.refresh();
  state = flow.getState();
  assert.equal(state.actionError, null);
});

test("a stale read answer is ignored when a newer read already answered", async () => {
  const first = deferred();
  const second = deferred();
  const api = createFakeApi({ get: () => first.promise, status: () => second.promise });
  const flow = createWechatConnectionFlow(api);

  const older = flow.load();
  const newer = flow.refresh();
  assert.equal(flow.getState().busy, "refresh");

  second.resolve(status({ state: "connected", configured: true }));
  await newer;
  first.resolve(status({ state: "error", configured: false, errorCode: "WECHAT_DB_UNSUPPORTED" }));
  await older;

  const state = flow.getState();
  assert.equal(state.status.state, "connected");
  assert.equal(state.busy, null);
  assert.equal(state.loading, false);
});

test("replace clears Main's staged values before staging and connecting again", async () => {
  const api = createFakeApi({
    status: async () => status({ state: "connected", configured: true, dataRoot: "D:\\WeChat" }),
    chooseRoot: async () => ({ path: "D:\\WeChat\\account" }),
    importKeyRing: async () => ({ version: 2, keyCount: 20 }),
    connect: async () => status({ state: "connected", configured: true }),
  });
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  flow.setConsent(true);
  const busy = recordBusy(flow);

  await flow.replace();
  let state = flow.getState();
  assert.equal(api.calls.at(-1), "cancel");
  assert.deepEqual(busy.slice(1, 3), ["cancel", null]);
  assert.equal(state.replacing, true);
  assert.equal(state.staged.root, null);
  assert.equal(state.consentChecked, false);

  await flow.chooseRoot();
  await flow.importKeyRing();
  flow.setConsent(true);
  await flow.connect();

  assert.equal(count(api, "cancel"), 1, "replace must not cancel again after staging");
  assert.ok(
    api.calls.indexOf("cancel") < api.calls.indexOf("chooseRoot"),
    "cancel clears Main's staged memory before new staging",
  );
  assert.ok(api.calls.indexOf("cancel") < api.calls.indexOf("connect"));
  state = flow.getState();
  assert.equal(state.replacing, false);
  assert.equal(state.status.state, "connected");
  assert.equal(busy.at(-1), null);
});

test("overlapping actions are ignored while one is running", async () => {
  const picker = deferred();
  const api = createFakeApi({ chooseRoot: () => picker.promise });
  const flow = createWechatConnectionFlow(api);
  await flow.load();

  const choosing = flow.chooseRoot();
  assert.equal(flow.getState().busy, "chooseRoot");
  await flow.importKeyRing();
  await flow.connect();
  assert.deepEqual(api.calls, ["get", "chooseRoot"]);

  picker.resolve({ path: "D:\\WeChat\\account" });
  await choosing;
  const state = flow.getState();
  assert.equal(state.staged.root, "D:\\WeChat\\account");
  assert.equal(state.busy, null);
});

test("a canceled picker leaves the staged selection and busy state untouched", async () => {
  const api = createFakeApi();
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  await flow.chooseRoot();

  const state = flow.getState();
  assert.equal(state.staged.root, null);
  assert.equal(state.busy, null);
  assert.equal(state.actionError, null);
});

test("disconnect applies the stored state and clears staging and consent", async () => {
  const api = createFakeApi({
    status: async () => status({ state: "connected", configured: true }),
    disconnect: async () => status(),
  });
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  flow.setConsent(true);

  await flow.disconnect();
  const state = flow.getState();
  assert.equal(state.status.state, "disconnected");
  assert.equal(state.busy, null);
  assert.equal(state.consentChecked, false);
  assert.equal(state.replacing, false);
});

test("dispose drops in-flight answers and a later load revives the flow", async () => {
  const pending = deferred();
  const api = createFakeApi({ get: () => pending.promise });
  const flow = createWechatConnectionFlow(api);
  const load = flow.load();
  flow.dispose();
  pending.resolve(status({ state: "connected", configured: true }));
  await load;
  assert.equal(flow.getState().status, null, "a disposed flow never publishes");

  const revived = deferred();
  api.get = () => revived.promise;
  const reload = flow.load();
  revived.resolve(status());
  await reload;
  assert.equal(flow.getState().status.state, "disconnected");
});

test("cancel during verification supersedes the in-flight connect result", async () => {
  const verification = deferred();
  const api = createFakeApi({
    chooseRoot: async () => ({ path: "D:\\WeChat\\account" }),
    importKeyRing: async () => ({ version: 2, keyCount: 20 }),
    connect: () => verification.promise,
    cancel: async () => status({ state: "verifying", configured: true }),
  });
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  await flow.chooseRoot();
  await flow.importKeyRing();
  flow.setConsent(true);

  const connecting = flow.connect();
  assert.equal(flow.getState().busy, "connect");

  const cancelling = flow.cancel();
  assert.equal(flow.getState().busy, "cancel", "Cancel preempts the verification");
  await cancelling;
  let state = flow.getState();
  assert.equal(count(api, "cancel"), 1, "Main is asked to drop the candidate");
  assert.equal(state.busy, null);
  assert.equal(state.status.state, "verifying");
  assert.equal(state.staged.root, null, "cancel clears the staged selection");
  assert.equal(state.staged.keyRing, null);
  assert.equal(state.consentChecked, false);

  // The connect answer arrives after the cancel: it must not overwrite the
  // cancelled state or publish a second busy transition.
  verification.resolve(status({ state: "connected", configured: true, dataRoot: "D:\\WeChat" }));
  await connecting;
  state = flow.getState();
  assert.equal(state.status.state, "verifying", "a late connect result is ignored");
  assert.equal(state.staged.root, null);
  assert.equal(state.busy, null);
});

test("cancel preempts a verifying status read and invalidates its late answer", async () => {
  const refreshAnswer = deferred();
  const api = createFakeApi({
    get: async () => status({ state: "verifying", configured: true }),
    status: () => refreshAnswer.promise,
    cancel: async () => status(),
  });
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  assert.equal(flow.getState().status.state, "verifying");

  const refreshing = flow.refresh();
  assert.equal(flow.getState().busy, "refresh");
  const cancelling = flow.cancel();
  assert.equal(flow.getState().busy, "cancel", "Cancel is not a dead affordance during a read");
  await cancelling;
  assert.equal(count(api, "cancel"), 1);
  assert.equal(flow.getState().status.state, "disconnected");

  // The read was already on its way out; its answer must not resurrect the
  // verification the user just cancelled.
  refreshAnswer.resolve(status({ state: "connected", configured: true, dataRoot: "D:\\WeChat" }));
  await refreshing;
  const state = flow.getState();
  assert.equal(state.status.state, "disconnected", "the superseded read never applies");
  assert.equal(state.busy, null);
  assert.equal(state.loading, false);
});

test("cancel preempts a pending load instead of leaving it stuck", async () => {
  const reload = deferred();
  let reads = 0;
  const api = createFakeApi({
    get: () => {
      reads += 1;
      return reads === 1
        ? Promise.resolve(status({ state: "verifying", configured: true }))
        : reload.promise;
    },
    cancel: async () => status(),
  });
  const flow = createWechatConnectionFlow(api);
  await flow.load();

  const loading = flow.load();
  assert.equal(flow.getState().busy, "load");
  assert.equal(flow.getState().loading, true);
  await flow.cancel();
  let state = flow.getState();
  assert.equal(state.busy, null);
  assert.equal(state.loading, false, "a cancelled load is not stuck loading");

  reload.resolve(status({ state: "connected", configured: true }));
  await loading;
  state = flow.getState();
  assert.equal(state.status.state, "disconnected", "the superseded load never applies");
});

test("a failed replacement keeps the staged selection and surfaces the error", async () => {
  const api = createFakeApi({
    status: async () => status({ state: "connected", configured: true, dataRoot: "D:\\WeChat" }),
    chooseRoot: async () => ({ path: "D:\\WeChat\\account" }),
    importKeyRing: async () => ({ version: 2, keyCount: 20 }),
    connect: async () =>
      status({
        state: "connected",
        configured: true,
        dataRoot: "D:\\WeChat",
        errorCode: "WECHAT_KEY_INVALID",
      }),
  });
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  await flow.replace();
  await flow.chooseRoot();
  await flow.importKeyRing();
  flow.setConsent(true);

  await flow.connect();
  const state = flow.getState();
  assert.equal(state.replacing, true, "the live connection still owns the surface");
  assert.equal(state.staged.root, "D:\\WeChat\\account", "the new selection can be retried");
  assert.deepEqual(state.staged.keyRing, { version: 2, keyCount: 20 });
  assert.equal(state.actionError, "WECHAT_KEY_INVALID", "the failed switch stays visible");
  assert.equal(state.status.state, "connected");
  assert.equal(state.busy, null);
});

test("cancel resets the review checkbox together with the staged selection", async () => {
  const api = createFakeApi({
    chooseRoot: async () => ({ path: "D:\\WeChat\\account" }),
    importKeyRing: async () => ({ version: 2, keyCount: 20 }),
  });
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  await flow.chooseRoot();
  await flow.importKeyRing();
  flow.setConsent(true);

  await flow.cancel();

  const state = flow.getState();
  assert.equal(state.consentChecked, false);
  assert.equal(state.staged.root, null);
  assert.equal(state.staged.keyRing, null);
});

test("unmounting with a candidate or staging best-effort cancels without blocking", async () => {
  const picker = deferred();
  const api = createFakeApi({ chooseRoot: () => picker.promise });
  const flow = createWechatConnectionFlow(api);
  await flow.load();
  const choosing = flow.chooseRoot();
  flow.discardStaged();
  flow.dispose();
  assert.equal(count(api, "cancel"), 0, "another in-flight action is not preempted");

  picker.resolve({ path: "D:\\WeChat\\account" });
  await choosing;

  const staged = createFakeApi({
    chooseRoot: async () => ({ path: "D:\\WeChat\\account" }),
  });
  const stagedFlow = createWechatConnectionFlow(staged);
  await stagedFlow.load();
  await stagedFlow.chooseRoot();
  stagedFlow.discardStaged();
  assert.equal(count(staged, "cancel"), 1, "staged values are released on unmount");
  stagedFlow.dispose();

  // Observed verification belongs to the surface or tool call that started
  // it: closing a surface that merely watched "verifying" must not abort a
  // connect the user began elsewhere (Conversations connect, Settings closed).
  const verifying = createFakeApi({
    get: async () => status({ state: "verifying", configured: true }),
  });
  const verifyingFlow = createWechatConnectionFlow(verifying);
  await verifyingFlow.load();
  verifyingFlow.discardStaged();
  assert.equal(
    count(verifying, "cancel"),
    0,
    "an observed verifying candidate is left to its owner",
  );
  verifyingFlow.dispose();

  const connecting = deferred();
  const ownConnect = createFakeApi({
    chooseRoot: async () => ({ path: "D:\\WeChat\\account" }),
    importKeyRing: async () => ({ version: 2, keyCount: 20 }),
    connect: () => connecting.promise,
    cancel: async () => status(),
  });
  const connectingFlow = createWechatConnectionFlow(ownConnect);
  await connectingFlow.load();
  await connectingFlow.chooseRoot();
  await connectingFlow.importKeyRing();
  const pendingConnect = connectingFlow.connect();
  connectingFlow.discardStaged();
  assert.equal(count(ownConnect, "cancel"), 1, "the flow's own connect is released");
  connectingFlow.dispose();
  connecting.resolve(status({ state: "connected", configured: true }));
  await pendingConnect;
});

test("stages acquired key metadata and enables the connect path", async () => {
  const api = createFakeApi({
    chooseRoot: async () => ({ path: String.raw`D:\WeChat\account` }),
  });
  const flow = createWechatConnectionFlow(api);
  await flow.chooseRoot();
  await flow.acquireKeys();
  const state = flow.getState();
  assert.deepEqual(state.staged.keyRing, { version: 2, keyCount: 20 });
  assert.equal(state.acquisition.provider.id, "config-cipher-2026");
  assert.equal(state.acquisition.versionUnknown, true);
  assert.equal(state.busy, null);
  assert.deepEqual(api.calls, ["chooseRoot", "acquireKeys"]);
});

test("stages image keys supplied by the acquisition metadata", async () => {
  const api = createFakeApi({
    chooseRoot: async () => ({ path: String.raw`D:WeChataccount` }),
    acquireKeys: async () => ({
      version: 2,
      keyCount: 20,
      coverage: { layer: "db-keys", matched: 20, total: 20, missing: [], invalid: [], skipped: [], required: { session: true, contact: true, message: true }, ok: true, partial: false },
      provider: { id: "config-cipher-2026", version: "1.0.0", wechatVersion: null },
      candidates: 46,
      versionUnknown: true,
      imageKeys: true,
    }),
  });
  const flow = createWechatConnectionFlow(api);
  await flow.chooseRoot();
  await flow.acquireKeys();
  assert.equal(flow.getState().staged.imageKeys, true);
});

test("does not acquire without a staged root and keeps failures visible", async () => {
  const api = createFakeApi();
  const flow = createWechatConnectionFlow(api);
  await flow.acquireKeys();
  assert.deepEqual(api.calls, []);
  assert.equal(flow.getState().staged.root, null);

  const failing = createFakeApi({
    chooseRoot: async () => ({ path: String.raw`D:\WeChat\account` }),
    acquireKeys: async () => {
      const error = new Error("scan failed");
      error.code = "KEY_PROVIDER_TIMEOUT";
      throw error;
    },
  });
  const second = createWechatConnectionFlow(failing);
  await second.chooseRoot();
  await second.acquireKeys();
  assert.equal(second.getState().actionError, "KEY_PROVIDER_TIMEOUT");
  assert.equal(second.getState().busy, null);
  assert.equal(second.getState().staged.keyRing, null);
});
