/**
 * Main connection controller for the WeChat data path.
 *
 * The controller is pure: dialogs, file reads, host RPC, the service
 * supervisor, and the generation id are injected, so these tests never start
 * Electron, a utility process, or a real key ring. Synthetic keys only.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire, register } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { IPC } from "@pi-desktop/shared";
import { catalogs } from "@pi-desktop/i18n";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const {
  createWechatConnectionController,
  parseKeyRing,
  wechatConsentApproved,
  wechatConsentDialogOptions,
  wechatDialogLabels,
  wechatOpenDialogOptions,
} = await import("../electron/main/wechat-connection.ts");
// Pure contract module, reused by the transpiled IPC harness below.
const wechatContract = await import("../electron/main/wechat-connection-contract.ts");

/** The service-side canonical normalizer; the Settings parser must agree. */
const require = createRequire(import.meta.url);
const { normalizeKeyRing } = require("../../../packages/wechat-data/src/key-ring.cjs");

/**
 * The native copy resolves from the shipped catalog, exactly as Main does
 * through `catalogs[resolveLocale(getLocale())]`. English is the test locale.
 */
const DIALOG_LABELS = wechatDialogLabels(catalogs.en);

/** Synthetic values only: these never come from a real account. */
const KEY_HEX = "a".repeat(64);
const KEY_RING = {
  version: 2,
  keys: {
    "session/session.db": KEY_HEX,
    "contact/contact.db": KEY_HEX,
    "message/message_0.db": KEY_HEX,
  },
};
const IMAGE_KEYS = { xorKey: 18, aesKey: "0123456789abcdef" };
const COVERAGE = {
  layer: "db-keys",
  matched: 3,
  total: 3,
  missing: [],
  invalid: [],
  skipped: [],
  required: { session: true, contact: true, message: true },
  ok: true,
  partial: false,
};
const ACQUISITION = {
  keyRing: KEY_RING,
  coverage: COVERAGE,
  provider: { id: "config-cipher-2026", version: "1.0.0", wechatVersion: null },
  candidates: 3,
  versionUnknown: true,
};
const PREVIOUS = {
  version: 1,
  dataRoot: "D:\\old-account",
  consentedAt: "2026-01-01T00:00:00.000Z",
  keyRingSecretRef: "secret:app:wechat-key-ring-old",
  imageKeysSecretRef: "secret:app:wechat-image-keys-old",
  secretBackend: "file_fallback",
};

function hasCode(code) {
  return (error) => {
    assert.equal(error?.errorCode ?? error?.code, code, error?.message);
    return true;
  };
}

function previousSecrets() {
  return new Map([
    [PREVIOUS.keyRingSecretRef, JSON.stringify(KEY_RING)],
    [PREVIOUS.imageKeysSecretRef, JSON.stringify(IMAGE_KEYS)],
  ]);
}

/**
 * In-memory host RPC. `connection` is the kv record the Rust host owns; the
 * secrets map stands in for the encrypted store. Every call is recorded.
 */
function createHost({ connection = null, secrets = new Map(), failures = {} } = {}) {
  const calls = [];
  let current = connection;
  const values = new Map(secrets);
  return {
    calls,
    secrets: values,
    get connection() {
      return current;
    },
    async call(method, params) {
      calls.push([method, params]);
      switch (method) {
        case "wechat.connection.get":
          if (failures.connectionGet) throw new Error("host unavailable");
          return { connection: current };
        case "wechat.connection.set":
          if (failures.connectionSet) throw new Error("config write failed");
          current = structuredClone(params);
          return { ok: true };
        case "wechat.connection.clear":
          if (failures.connectionClear) throw new Error("config clear failed");
          current = null;
          return { ok: true };
        case "secrets.set":
          if (failures.secretSet) throw new Error("secret write failed");
          values.set(params.secretRef, params.value);
          return { ok: true, backend: "file_fallback" };
        case "secrets.getForRuntime":
          if (failures.secretGet) throw new Error("secret decryption failed");
          return { value: values.get(params.secretRef) ?? null };
        case "secrets.delete":
          if (failures.secretDelete) throw new Error("secret delete failed");
          values.delete(params.secretRef);
          return { ok: true };
        default:
          throw new Error(`unexpected host method: ${method}`);
      }
    },
  };
}

/** A supervisor-shaped fake: one live generation, one candidate at a time. */
function createSupervisor({ state = "disconnected", connect, failPromote = false } = {}) {
  const events = [];
  let live = state === "connected";
  let candidate = null;
  let started = 0;
  let liveExitHandler = null;
  return {
    events,
    get started() {
      return started;
    },
    get live() {
      return live;
    },
    subscribeLiveExit(handler) {
      liveExitHandler = handler;
      return () => {
        if (liveExitHandler === handler) liveExitHandler = null;
      };
    },
    /** Simulates the live utility process exiting without a request. */
    crashLive() {
      live = false;
      candidate = null;
      liveExitHandler?.();
    },
    async startCandidate(payload) {
      started += 1;
      candidate = payload;
      events.push(["startCandidate", payload]);
      if (connect) return connect(payload);
      return { coverage: structuredClone(COVERAGE) };
    },
    promoteCandidate() {
      events.push(["promoteCandidate"]);
      if (failPromote) throw new Error("promotion failed");
      if (!candidate) throw new Error("no candidate");
      live = true;
      candidate = null;
    },
    cancelCandidate() {
      events.push(["cancelCandidate"]);
      candidate = null;
    },
    disconnect() {
      events.push(["disconnect"]);
      live = false;
      candidate = null;
    },
    status() {
      return live ? { state: "connected" } : candidate ? { state: "error" } : { state: "disconnected" };
    },
  };
}

function createHarness({
  platform = "win32",
  host,
  supervisor,
  ids,
  dialogResults,
  acquireKeys,
  acquireImageKeys,
  showAcquireConsent,
  rootList,
} = {}) {
  const hostRpc = host ?? createHost();
  const service = supervisor ?? createSupervisor();
  const dialogCalls = [];
  const consentCalls = [];
  const acquireConsentCalls = [];
  const acquireCalls = [];
  const imageAcquireCalls = [];
  const results = dialogResults ? [...dialogResults] : [];
  const idList = ids ? [...ids] : ["gen-test"];
  const state = { readFileText: JSON.stringify(KEY_RING) };
  const reads = [];
  const controller = createWechatConnectionController({
    platform,
    dialogLabels: () => DIALOG_LABELS,
    showOpenDialog: async (options) => {
      dialogCalls.push(options);
      return results.shift() ?? { canceled: false, filePaths: ["C:\\wechat"] };
    },
    showConsent: async (request) => {
      consentCalls.push(request);
      return true;
    },
    showAcquireConsent: async (request) => {
      acquireConsentCalls.push(request);
      return showAcquireConsent ? showAcquireConsent(request) : true;
    },
    acquireKeys: async (params) => {
      acquireCalls.push(params);
      return acquireKeys ? acquireKeys(params) : structuredClone(ACQUISITION);
    },
    ...(acquireImageKeys === undefined
      ? {}
      : {
          acquireImageKeys: async (params) => {
            imageAcquireCalls.push(params);
            return acquireImageKeys(params);
          },
        }),
    readFile: async (path, maxBytes) => {
      reads.push([path, maxBytes]);
      return state.readFileText;
    },
    hostCall: (method, params) => hostRpc.call(method, params),
    ...(rootList === undefined ? {} : { listRoots: () => rootList }),
    supervisor: service,
    randomUUID: () => {
      const id = idList.shift();
      assert.ok(id, "the test must provide enough generation ids");
      return id;
    },
    now: () => new Date("2026-12-04T00:00:00.000Z"),
  });
  return {
    controller,
    host: hostRpc,
    supervisor: service,
    dialogCalls,
    consentCalls,
    acquireConsentCalls,
    acquireCalls,
    imageAcquireCalls,
    state,
    reads,
  };
}

function methods(host) {
  return host.calls.map(([method]) => method);
}

function secretWrites(host) {
  return host.calls.filter(([method]) => method === "secrets.set");
}

/** Holds the first matching host call until the returned release runs. */
function holdNextHostCall(host, method) {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const call = host.call.bind(host);
  let used = false;
  host.call = async (name, params) => {
    if (!used && name === method) {
      used = true;
      await held;
    }
    return call(name, params);
  };
  return () => release();
}

test("verifies before writing secrets and refuses arbitrary paths", async () => {
  const writes = [];
  const controller = createWechatConnectionController({
    platform: "win32",
    dialogLabels: () => DIALOG_LABELS,
    showOpenDialog: async () => ({ canceled: false, filePaths: ["C:\\wechat"] }),
    showConsent: async () => true,
    readFile: async () => JSON.stringify({ version: 2, keys: { "session/session.db": "a".repeat(64) } }),
    hostCall: async (method, params) => {
      writes.push([method, params]);
      if (method === "wechat.connection.get") return { connection: null };
      if (method === "secrets.set") return { ok: true, backend: "file_fallback" };
      return { ok: true };
    },
    supervisor: {
      startCandidate: async () => ({ coverage: { required: { session: true, contact: true, message: true } } }),
      promoteCandidate() {},
      cancelCandidate() {},
      disconnect() {},
      status: () => ({ state: "connected" }),
    },
    randomUUID: () => "gen-1",
  });
  await controller.chooseRoot();
  await controller.importKeyRing();
  const status = await controller.connect();
  assert.equal(status.state, "connected");
  const secretWrites = writes.filter(([method]) => method === "secrets.set");
  assert.equal(secretWrites.length, 1);
  assert.match(secretWrites[0][1].secretRef, /wechat-key-ring-gen-1/);
  assert.equal(JSON.stringify(status).includes("a".repeat(64)), false);
});

test("discovers account folders and stages one by its opaque id", async () => {
  const rootList = {
    baseRoot: "C:/Users/tester/Documents/xwechat_files",
    roots: [
      {
        id: "wxid_alpha",
        label: "wxid_alpha",
        path: "C:/Users/tester/Documents/xwechat_files/wxid_alpha",
      },
      {
        id: "wxid_beta",
        label: "wxid_beta",
        path: "C:/Users/tester/Documents/xwechat_files/wxid_beta",
      },
    ],
  };
  const h = createHarness({ rootList });
  assert.deepEqual(await h.controller.listRoots(), rootList);
  assert.deepEqual(await h.controller.selectRoot("wxid_beta"), {
    path: rootList.roots[1].path,
  });
  assert.equal(h.dialogCalls.length, 0, "a dropdown selection never opens the picker");
  await assert.rejects(
    h.controller.selectRoot("../escape"),
    (error) => error.errorCode === "WECHAT_CONNECTION_INVALID",
    "the id is resolved against discovery, never used as a path",
  );
  await h.controller.chooseRoot();
  assert.equal(
    h.dialogCalls[0].defaultPath,
    rootList.baseRoot,
    "the manual picker starts at the discovered xwechat_files root",
  );
});

test("the staged root always comes from the directory picker", async () => {
  const h = createHarness({ dialogResults: [{ canceled: false, filePaths: ["C:\\picked"] }] });
  // A renderer-shaped argument is ignored: chooseRoot takes no parameters.
  const selection = await h.controller.chooseRoot({ path: "C:\\renderer-supplied" });
  assert.deepEqual(selection, { path: "C:\\picked" });
  assert.equal(h.dialogCalls[0].mode, "directory");
  await h.controller.importKeyRing();
  const status = await h.controller.connect();
  assert.equal(status.state, "connected");
  const start = h.supervisor.events.find(([name]) => name === "startCandidate");
  assert.equal(start[1].dataRoot, "C:\\picked");
  assert.equal(JSON.stringify(h.supervisor.events).includes("renderer-supplied"), false);
});

test("connect without a staged root or key ring never starts a candidate", async () => {
  const h = createHarness();
  const status = await h.controller.connect();
  assert.equal(status.state, "error");
  assert.equal(status.errorCode, "WECHAT_CONNECTION_INVALID");
  assert.equal(h.supervisor.started, 0);
  assert.equal(h.consentCalls.length, 0);
  assert.equal(secretWrites(h.host).length, 0);
});

test("a cancelled directory picker stages nothing", async () => {
  const h = createHarness({ dialogResults: [{ canceled: true, filePaths: [] }] });
  assert.deepEqual(await h.controller.chooseRoot(), { canceled: true });
  await h.controller.importKeyRing();
  const status = await h.controller.connect();
  assert.equal(status.errorCode, "WECHAT_CONNECTION_INVALID");
  assert.equal(h.supervisor.started, 0);
});

test("importKeyRing returns metadata only and rejects oversized or malformed files", async () => {
  const h = createHarness();
  const meta = await h.controller.importKeyRing();
  assert.deepEqual(meta, { version: 2, keyCount: 3 });
  assert.equal(JSON.stringify(meta).includes(KEY_HEX), false);
  assert.deepEqual(h.reads[0], ["C:\\wechat", 256 * 1024], "the read is bounded");

  h.state.readFileText = "x".repeat(256 * 1024 + 1);
  await assert.rejects(h.controller.importKeyRing(), hasCode("WECHAT_CONNECTION_INVALID"));

  for (const invalid of [
    "{",
    JSON.stringify({ version: 3, keys: { a: KEY_HEX } }),
    JSON.stringify({ version: 2, keys: {} }),
    JSON.stringify({ version: 2, keys: { a: 1 } }),
    JSON.stringify({ version: 2, keys: { a: KEY_HEX }, passphrase: 5 }),
  ]) {
    h.state.readFileText = invalid;
    await assert.rejects(h.controller.importKeyRing(), hasCode("WECHAT_CONNECTION_INVALID"));
  }
});

test("parseKeyRing accepts the P0 passphrase-only, alias, and flat-map shapes", () => {
  const passphraseOnly = [
    { version: 2, passphrase: KEY_HEX },
    { version: 2, keys: {}, passphrase: KEY_HEX },
    { version: 2, accountKey: KEY_HEX },
    { account_key: KEY_HEX },
    { passphraseHex: KEY_HEX },
  ];
  for (const document of passphraseOnly) {
    assert.deepEqual(
      parseKeyRing(JSON.stringify(document)),
      { version: document.version === 2 ? 2 : 1, passphrase: KEY_HEX, keys: {} },
      JSON.stringify(Object.keys(document)),
    );
  }

  assert.deepEqual(parseKeyRing(JSON.stringify({ "session/session.db": KEY_HEX })), {
    version: 1,
    keys: { "session/session.db": KEY_HEX },
  });
  assert.deepEqual(
    parseKeyRing(
      JSON.stringify({ version: 2, "message/message_0.db": KEY_HEX, accountKey: "b".repeat(64) }),
    ),
    {
      version: 2,
      passphrase: "b".repeat(64),
      keys: { "message/message_0.db": KEY_HEX },
    },
  );
  assert.deepEqual(
    parseKeyRing(JSON.stringify({ version: 1, keys: { a: KEY_HEX }, passphraseHex: KEY_HEX })),
    { version: 1, passphrase: KEY_HEX, keys: { a: KEY_HEX } },
  );
});

test("parseKeyRing agrees with the service key-ring normalizer for accepted shapes", () => {
  const shapes = [
    { version: 1, keys: { "session/session.db": KEY_HEX } },
    { version: 2, keys: { "message/message_0.db": KEY_HEX }, passphrase: "c".repeat(64) },
    { version: 2, keys: {}, passphrase: KEY_HEX },
    { version: 2, passphrase: KEY_HEX },
    { version: 2, accountKey: KEY_HEX },
    { account_key: KEY_HEX },
    { passphraseHex: KEY_HEX },
    { version: 2, "contact/contact.db": KEY_HEX },
    { version: 2, "contact/contact.db": KEY_HEX, accountKey: "d".repeat(64) },
  ];
  for (const shape of shapes) {
    const parsed = parseKeyRing(JSON.stringify(shape));
    assert.ok(parsed, JSON.stringify(Object.keys(shape)));
    assert.deepEqual(
      { version: parsed.version, passphrase: parsed.passphrase ?? null, keys: parsed.keys },
      normalizeKeyRing(shape),
      JSON.stringify(Object.keys(shape)),
    );
  }
});

test("parseKeyRing still refuses documents with no usable key layer", () => {
  for (const invalid of [
    null,
    [],
    "x",
    {},
    { version: 2 },
    { version: 2, keys: null },
    { version: 2, keys: [] },
    { version: 3, keys: {}, passphrase: KEY_HEX },
    { version: 2, keys: {}, passphrase: "nothex" },
    { passphrase: "nothex" },
    { accountKey: "nothex" },
    { version: 2, "message/message_0.db": 5 },
    { version: 2, keys: { a: "" } },
  ]) {
    assert.equal(parseKeyRing(JSON.stringify(invalid)), null, JSON.stringify(invalid));
  }
});

test("importKeyRing accepts a P0 passphrase-only ring without inventing db keys", async () => {
  const h = createHarness();
  h.state.readFileText = JSON.stringify({ version: 2, accountKey: KEY_HEX });
  assert.deepEqual(await h.controller.importKeyRing(), { version: 2, keyCount: 0 });
  await h.controller.chooseRoot();
  const status = await h.controller.connect();
  assert.equal(status.state, "connected");
  const start = h.supervisor.events.find(([name]) => name === "startCandidate");
  assert.deepEqual(start[1].keyRing, { version: 2, passphrase: KEY_HEX, keys: {} });
});

test("a cancelled key-ring picker keeps the previous staged key ring", async () => {
  const h = createHarness({
    dialogResults: [
      { canceled: false, filePaths: ["C:\\key-ring-1.json"] },
      { canceled: true, filePaths: [] },
    ],
  });
  assert.deepEqual(await h.controller.importKeyRing(), { version: 2, keyCount: 3 });
  assert.deepEqual(await h.controller.importKeyRing(), { canceled: true });
  await h.controller.chooseRoot();
  const status = await h.controller.connect();
  // The cancelled pick did not clear the earlier staged ring.
  assert.equal(status.state, "connected");
  assert.equal(secretWrites(h.host).length, 1);
});

test("importImageKeys accepts the bounded pair and passes it to the candidate", async () => {
  const h = createHarness();
  h.state.readFileText = JSON.stringify(IMAGE_KEYS);
  assert.deepEqual(await h.controller.importImageKeys(), { configured: true });
  assert.deepEqual(h.reads[0], ["C:\\wechat", 4 * 1024], "the image-key read is bounded");
  h.state.readFileText = JSON.stringify(KEY_RING);
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const status = await h.controller.connect();

  assert.equal(status.state, "connected");
  assert.equal(status.hasImageKeys, true);
  const start = h.supervisor.events.find(([name]) => name === "startCandidate");
  assert.deepEqual(start[1].imageKeys, IMAGE_KEYS);
  const writes = secretWrites(h.host);
  assert.equal(writes.length, 2);
  assert.match(writes[0][1].secretRef, /wechat-key-ring-gen-test$/);
  assert.match(writes[1][1].secretRef, /wechat-image-keys-gen-test$/);
  assert.equal(h.host.connection.imageKeysSecretRef, "secret:app:wechat-image-keys-gen-test");
});

test("importImageKeys rejects oversized and malformed pairs", async () => {
  const h = createHarness();
  h.state.readFileText = "x".repeat(4 * 1024 + 1);
  await assert.rejects(h.controller.importImageKeys(), hasCode("WECHAT_CONNECTION_INVALID"));
  for (const invalid of [
    "{",
    JSON.stringify({ xorKey: "18", aesKey: "0123456789abcdef" }),
    JSON.stringify({ xorKey: 18, aesKey: "too-short" }),
    JSON.stringify({ aesKey: "0123456789abcdef" }),
  ]) {
    h.state.readFileText = invalid;
    await assert.rejects(h.controller.importImageKeys(), hasCode("WECHAT_CONNECTION_INVALID"));
  }
});

test("consent is default-deny and denial starts nothing", async () => {
  const h = createHarness();
  // The native adapter maps anything but button 1 to deny; the labels are the
  // shipped catalog copy, not a test-local string.
  const options = wechatConsentDialogOptions(DIALOG_LABELS.consent);
  assert.equal(DIALOG_LABELS.consent.denyLabel, catalogs.en.wechat.consent.deny);
  assert.equal(DIALOG_LABELS.consent.allowLabel, catalogs.en.wechat.consent.allow);
  assert.deepEqual(options.buttons, ["Cancel", "Allow and connect"]);
  assert.deepEqual(options.buttons, [
    catalogs.en.wechat.consent.deny,
    catalogs.en.wechat.consent.allow,
  ]);
  assert.equal(options.defaultId, 0);
  assert.equal(options.cancelId, 0);
  assert.equal(options.noLink, true);
  assert.equal(wechatConsentApproved(0), false);
  assert.equal(wechatConsentApproved(1), true);
  assert.equal(wechatConsentApproved(2), false);

  // Deny the dialog: the harness answers true by default, so flip the
  // controller's consent dependency for this test.
  const controlled = createWechatConnectionController({
    platform: "win32",
    dialogLabels: () => DIALOG_LABELS,
    showOpenDialog: async () => ({ canceled: false, filePaths: ["C:\\wechat"] }),
    showConsent: async () => false,
    readFile: async () => JSON.stringify(KEY_RING),
    hostCall: (method, params) => h.host.call(method, params),
    supervisor: h.supervisor,
    randomUUID: () => "gen-denied",
  });
  await controlled.chooseRoot();
  await controlled.importKeyRing();
  const status = await controlled.connect();
  assert.equal(status.errorCode, "WECHAT_PERMISSION_DENIED");
  assert.equal(status.state, "error");
  assert.equal(h.supervisor.started, 0);
  assert.equal(secretWrites(h.host).length, 0);
  assert.equal(h.host.connection, null);
});

test("the consent copy states local read-only access, AI egress, and no sends", async () => {
  const h = createHarness();
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  await h.controller.connect();
  assert.equal(h.consentCalls.length, 1);
  assert.equal(h.consentCalls[0], DIALOG_LABELS.consent, "the native dialog uses the catalog copy");
  const { detail } = h.consentCalls[0];
  assert.match(detail, /local and read-only/);
  assert.match(detail, /sent to the AI provider you configured/);
  assert.match(detail, /does not send WeChat messages/);
  assert.match(detail, /does not make network requests/);
});

test("the native dialog copy follows the app language", async () => {
  // The same projection Main uses with `catalogs[resolveLocale(getLocale())]`.
  const chinese = wechatDialogLabels(catalogs["zh-CN"]);
  assert.notEqual(chinese.consent.title, DIALOG_LABELS.consent.title);
  assert.equal(chinese.consent.allowLabel, catalogs["zh-CN"].wechat.consent.allow);
  assert.equal(chinese.chooseRootTitle, catalogs["zh-CN"].wechat.picker.chooseRoot);
  assert.deepEqual(wechatConsentDialogOptions(chinese.consent).buttons, [
    catalogs["zh-CN"].wechat.consent.deny,
    catalogs["zh-CN"].wechat.consent.allow,
  ]);

  // A controller with a live label source opens the picker in the new language
  // without being rebuilt.
  let locale = "en";
  const titles = [];
  const options = [];
  const controller = createWechatConnectionController({
    platform: "win32",
    dialogLabels: () => wechatDialogLabels(catalogs[locale]),
    showOpenDialog: async (dialogOptions) => {
      titles.push(dialogOptions.title);
      options.push(dialogOptions);
      return { canceled: true, filePaths: [] };
    },
    showConsent: async () => false,
    readFile: async () => JSON.stringify(KEY_RING),
    hostCall: async () => ({ connection: null }),
    supervisor: createSupervisor(),
  });
  await controller.chooseRoot();
  locale = "zh-CN";
  await controller.chooseRoot();
  await controller.importKeyRing();
  assert.deepEqual(titles, [
    catalogs.en.wechat.picker.chooseRoot,
    catalogs["zh-CN"].wechat.picker.chooseRoot,
    catalogs["zh-CN"].wechat.picker.keyRing,
  ]);
  assert.equal(options.at(-1).filterName, catalogs["zh-CN"].wechat.picker.jsonFiles);
});

test("a verification failure leaves the old connection and secret refs untouched", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({
    state: "connected",
    connect: async () => {
      throw Object.assign(new Error("root unavailable"), { code: "WECHAT_PERMISSION_DENIED" });
    },
  });
  const h = createHarness({ host, supervisor });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const status = await h.controller.connect();

  assert.equal(status.state, "connected", "the old live generation still serves");
  assert.equal(status.errorCode, "WECHAT_PERMISSION_DENIED");
  assert.equal(status.dataRoot, PREVIOUS.dataRoot);
  assert.deepEqual(host.connection, PREVIOUS);
  assert.equal(secretWrites(host).length, 0);
  assert.equal(methods(host).includes("secrets.delete"), false);
  assert.equal(methods(host).includes("wechat.connection.set"), false);
  assert.equal(supervisor.events.filter(([name]) => name === "promoteCandidate").length, 0);
  assert.equal(supervisor.events.filter(([name]) => name === "cancelCandidate").length, 1);
  assert.deepEqual([...host.secrets.keys()].sort(), [
    PREVIOUS.imageKeysSecretRef,
    PREVIOUS.keyRingSecretRef,
  ].sort());
});

test("incomplete coverage cancels the candidate before any write", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({
    state: "connected",
    connect: async () => ({
      coverage: { ...structuredClone(COVERAGE), required: { session: true, contact: true, message: false }, ok: false },
    }),
  });
  const h = createHarness({ host, supervisor });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const status = await h.controller.connect();

  assert.equal(status.errorCode, "WECHAT_KEY_INVALID");
  assert.equal(status.state, "connected");
  assert.equal(secretWrites(host).length, 0);
  assert.equal(methods(host).includes("wechat.connection.set"), false);
  assert.equal(supervisor.events.filter(([name]) => name === "promoteCandidate").length, 0);
  assert.equal(supervisor.events.filter(([name]) => name === "cancelCandidate").length, 1);
  assert.deepEqual(host.connection, PREVIOUS);
});

test("a secret write failure cancels and never writes the record", async () => {
  const host = createHost({
    connection: structuredClone(PREVIOUS),
    secrets: previousSecrets(),
    failures: { secretSet: true },
  });
  const supervisor = createSupervisor({ state: "connected" });
  const h = createHarness({ host, supervisor });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const status = await h.controller.connect();

  assert.equal(status.errorCode, "WECHAT_SECRET_UNAVAILABLE");
  assert.equal(status.state, "connected");
  assert.deepEqual(host.connection, PREVIOUS);
  assert.equal(methods(host).includes("wechat.connection.set"), false);
  assert.equal(supervisor.events.filter(([name]) => name === "cancelCandidate").length, 1);
  assert.equal(supervisor.events.filter(([name]) => name === "promoteCandidate").length, 0);
  assert.deepEqual([...host.secrets.keys()].sort(), [
    PREVIOUS.imageKeysSecretRef,
    PREVIOUS.keyRingSecretRef,
  ].sort());
});

test("a config write failure deletes only the new refs and keeps the old record", async () => {  const host = createHost({
    connection: structuredClone(PREVIOUS),
    secrets: previousSecrets(),
    failures: { connectionSet: true },
  });
  const supervisor = createSupervisor({ state: "connected" });
  const h = createHarness({ host, supervisor });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const status = await h.controller.connect();

  assert.equal(status.errorCode, "WECHAT_CONNECTION_INVALID");
  assert.equal(status.state, "connected");
  assert.deepEqual(host.connection, PREVIOUS);
  const writes = secretWrites(host);
  assert.equal(writes.length, 1);
  const newRef = writes[0][1].secretRef;
  assert.equal(host.secrets.has(newRef), false, "the new ref is removed");
  assert.deepEqual([...host.secrets.keys()].sort(), [
    PREVIOUS.imageKeysSecretRef,
    PREVIOUS.keyRingSecretRef,
  ].sort());
  assert.equal(supervisor.events.filter(([name]) => name === "promoteCandidate").length, 0);
  assert.equal(supervisor.events.filter(([name]) => name === "cancelCandidate").length, 1);
});

test("a promotion failure restores the previous record and deletes the new refs", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({ state: "connected", failPromote: true });
  const h = createHarness({ host, supervisor });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const status = await h.controller.connect();

  assert.equal(status.errorCode, "WECHAT_RESTARTING");
  assert.equal(status.state, "connected");
  assert.deepEqual(host.connection, PREVIOUS);
  const newRef = secretWrites(host)[0][1].secretRef;
  assert.equal(host.secrets.has(newRef), false);
  assert.deepEqual([...host.secrets.keys()].sort(), [
    PREVIOUS.imageKeysSecretRef,
    PREVIOUS.keyRingSecretRef,
  ].sort(), "old refs survive a failed switch");
  assert.equal(supervisor.live, true, "the old live generation is kept");
});

test("a first-connect promotion failure clears the new record", async () => {
  const host = createHost();
  const supervisor = createSupervisor({ failPromote: true });
  const h = createHarness({ host, supervisor });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const status = await h.controller.connect();

  assert.equal(status.errorCode, "WECHAT_RESTARTING");
  assert.equal(status.state, "error");
  assert.equal(host.connection, null);
  assert.equal(methods(host).includes("wechat.connection.clear"), true);
  const newRef = secretWrites(host)[0][1].secretRef;
  assert.equal(host.secrets.has(newRef), false);
});

test("a successful reimport writes versioned refs, promotes, then deletes old refs", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({ state: "connected" });
  const h = createHarness({ host, supervisor, ids: ["gen-new"] });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  h.state.readFileText = JSON.stringify(IMAGE_KEYS);
  await h.controller.importImageKeys();
  const status = await h.controller.connect();

  assert.equal(status.state, "connected");
  assert.equal(status.configured, true);
  assert.equal(status.dataRoot, "C:\\wechat");
  assert.equal(status.consentedAt, "2026-12-04T00:00:00.000Z");
  assert.equal(status.keyRingVersion, 2);
  assert.equal(status.hasImageKeys, true);
  assert.equal(status.secretBackend, "file_fallback");
  assert.deepEqual(status.coverage, COVERAGE);

  const expected = {
    version: 1,
    dataRoot: "C:\\wechat",
    consentedAt: "2026-12-04T00:00:00.000Z",
    keyRingSecretRef: "secret:app:wechat-key-ring-gen-new",
    imageKeysSecretRef: "secret:app:wechat-image-keys-gen-new",
    secretBackend: "file_fallback",
  };
  assert.deepEqual(host.connection, expected);
  assert.equal(host.secrets.has(PREVIOUS.keyRingSecretRef), false);
  assert.equal(host.secrets.has(PREVIOUS.imageKeysSecretRef), false);
  assert.equal(host.secrets.has(expected.keyRingSecretRef), true);
  assert.equal(host.secrets.has(expected.imageKeysSecretRef), true);
  assert.equal(JSON.stringify(status).includes(KEY_HEX), false);
  assert.equal(JSON.stringify(status).includes(IMAGE_KEYS.aesKey), false);

  // The promoted generation is live before the old refs are removed.
  const setIndex = host.calls.findIndex(([method]) => method === "wechat.connection.set");
  const oldDeleteIndex = host.calls.findIndex(
    ([method, params]) =>
      method === "secrets.delete" && params.secretRef === PREVIOUS.keyRingSecretRef,
  );
  assert.ok(setIndex >= 0 && oldDeleteIndex > setIndex);
  assert.equal(supervisor.live, true);
  assert.equal(supervisor.events.filter(([name]) => name === "promoteCandidate").length, 1);

  // Staged values are cleared: the next connect cannot reuse them.
  const before = supervisor.started;
  const again = await h.controller.connect();
  assert.equal(again.errorCode, "WECHAT_CONNECTION_INVALID");
  assert.equal(supervisor.started, before);
});

test("status without a stored config never spawns a service", async () => {
  const h = createHarness();
  const status = await h.controller.status();
  assert.equal(status.state, "disconnected");
  assert.equal(status.configured, false);
  assert.equal(status.platformSupported, true);
  assert.equal(h.supervisor.started, 0);
  assert.equal(h.consentCalls.length, 0);
});

test("status lazily starts a stored, consented connection without asking again", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor();
  const h = createHarness({ host, supervisor });
  const status = await h.controller.status();

  assert.equal(status.state, "connected");
  assert.equal(status.configured, true);
  assert.equal(status.dataRoot, PREVIOUS.dataRoot);
  assert.equal(status.keyRingVersion, 2);
  assert.equal(status.hasImageKeys, true);
  assert.equal(status.secretBackend, "file_fallback");
  assert.deepEqual(status.coverage, COVERAGE);
  assert.equal(supervisor.started, 1);
  assert.equal(h.consentCalls.length, 0, "consent was already persisted");
  const start = supervisor.events.find(([name]) => name === "startCandidate");
  assert.equal(start[1].dataRoot, PREVIOUS.dataRoot);
  assert.deepEqual(start[1].keyRing, KEY_RING);
  assert.deepEqual(start[1].imageKeys, IMAGE_KEYS);
  assert.equal(secretWrites(host).length, 0, "lazy start writes no secrets");
  assert.equal(methods(host).includes("wechat.connection.set"), false);
  assert.equal(JSON.stringify(status).includes(KEY_HEX), false);
  assert.equal(JSON.stringify(status).includes(IMAGE_KEYS.aesKey), false);
  assert.equal(JSON.stringify(status).includes("secret:app:"), false, "refs stay in Main");
});

test("get reports the stored state without starting the service", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor();
  const h = createHarness({ host, supervisor });
  const status = await h.controller.get();

  assert.equal(status.state, "disconnected");
  assert.equal(status.configured, true);
  assert.equal(status.dataRoot, PREVIOUS.dataRoot);
  assert.equal(status.hasImageKeys, true);
  assert.equal(supervisor.started, 0);
  assert.equal(h.consentCalls.length, 0);
  assert.deepEqual(methods(host), ["wechat.connection.get"]);
  assert.equal(JSON.stringify(status).includes("secret:app:"), false);
});

test("status returns the live state without reading secrets", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({ state: "connected" });
  const h = createHarness({ host, supervisor });
  const status = await h.controller.status();
  assert.equal(status.state, "connected");
  assert.equal(supervisor.started, 0);
  assert.deepEqual(methods(host), ["wechat.connection.get"]);
});

test("get reports verifying while a lazy start verifies its candidate", async () => {
  let release;
  const verification = new Promise((resolve) => {
    release = resolve;
  });
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({
    connect: async () => {
      await verification;
      return { coverage: structuredClone(COVERAGE) };
    },
  });
  const h = createHarness({ host, supervisor });
  const starting = h.controller.ensureConnected();
  await new Promise((resolve) => setImmediate(resolve));

  const snapshot = await h.controller.get();
  assert.equal(snapshot.state, "verifying");
  assert.equal(snapshot.configured, true);
  assert.equal(snapshot.dataRoot, PREVIOUS.dataRoot);
  assert.equal(supervisor.started, 1, "the snapshot never starts another candidate");
  assert.equal(JSON.stringify(snapshot).includes("secret:app:"), false);

  release();
  const status = await starting;
  assert.equal(status.state, "connected");
  assert.equal(supervisor.started, 1);
});

test("ensureConnected answers with the live generation while a replacement verifies", async () => {
  let releaseConsent;
  const consent = new Promise((resolve) => {
    releaseConsent = resolve;
  });
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({ state: "connected" });
  const controller = createWechatConnectionController({
    platform: "win32",
    dialogLabels: () => DIALOG_LABELS,
    showOpenDialog: async () => ({ canceled: false, filePaths: ["C:\\wechat"] }),
    showConsent: async () => {
      await consent;
      return true;
    },
    readFile: async () => JSON.stringify(KEY_RING),
    hostCall: (method, params) => host.call(method, params),
    supervisor,
    randomUUID: () => "gen-reimport",
  });
  await controller.chooseRoot();
  await controller.importKeyRing();
  const replacing = controller.connect();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    supervisor.events.filter(([name]) => name === "startCandidate").length,
    0,
    "the explicit connect is still waiting for consent",
  );

  // A tool call must use the old live service instead of queueing behind the
  // reimport's consent/verification operation.
  const answer = await Promise.race([
    controller.ensureConnected(),
    new Promise((resolve) => setImmediate(() => resolve("blocked"))),
  ]);
  assert.notEqual(answer, "blocked", "ensureConnected waited for the replacement");
  assert.equal(answer.state, "connected");
  assert.equal(answer.dataRoot, PREVIOUS.dataRoot, "the old live generation answers");
  assert.equal(supervisor.started, 0, "no second start was triggered");

  releaseConsent();
  const promoted = await replacing;
  assert.equal(promoted.state, "connected");
  assert.equal(supervisor.started, 1, "the explicit replacement still verifies");
});

test("a malformed stored record fails closed without spawning", async () => {
  const invalidRecords = [
    "not-a-record",
    { ...structuredClone(PREVIOUS), version: 2 },
    { ...structuredClone(PREVIOUS), keyRingSecretRef: "secret:app:wx-key-ring-old" },
    { ...structuredClone(PREVIOUS), imageKeysSecretRef: "secret:app:wx-image-keys-old" },
    { ...structuredClone(PREVIOUS), dataRoot: "   " },
    { ...structuredClone(PREVIOUS), secretBackend: "keychain" },
  ];
  for (const connection of invalidRecords) {
    const host = createHost({ connection, secrets: previousSecrets() });
    const h = createHarness({ host, supervisor: createSupervisor() });

    const status = await h.controller.status();
    assert.equal(status.state, "disconnected");
    assert.equal(status.configured, false);
    assert.equal(status.errorCode, "WECHAT_CONNECTION_INVALID");
    assert.equal(h.supervisor.started, 0);
    assert.deepEqual(methods(host), ["wechat.connection.get"], "the record is only read");

    const tool = await h.controller.ensureConnected();
    assert.equal(tool.state, "disconnected");
    assert.equal(tool.errorCode, "WECHAT_CONNECTION_INVALID");
    assert.equal(h.supervisor.started, 0);
    assert.equal(methods(host).includes("secrets.getForRuntime"), false);

    const snapshot = await h.controller.get();
    assert.equal(snapshot.state, "error");
    assert.equal(snapshot.configured, false);
    assert.equal(snapshot.errorCode, "WECHAT_CONNECTION_INVALID");
    assert.equal(JSON.stringify(snapshot).includes("secret:app:"), false);
    assert.equal(h.supervisor.started, 0);
  }
});

test("a missing or undecryptable secret fails closed without spawning", async () => {
  const missingKey = createHost({
    connection: structuredClone(PREVIOUS),
    secrets: new Map([[PREVIOUS.imageKeysSecretRef, JSON.stringify(IMAGE_KEYS)]]),
  });
  const missing = createHarness({ host: missingKey, supervisor: createSupervisor() });
  const missingStatus = await missing.controller.status();
  assert.equal(missingStatus.state, "error");
  assert.equal(missingStatus.errorCode, "WECHAT_SECRET_UNAVAILABLE");
  assert.equal(missing.supervisor.started, 0);

  const undecryptable = createHarness({
    host: createHost({
      connection: structuredClone(PREVIOUS),
      secrets: previousSecrets(),
      failures: { secretGet: true },
    }),
    supervisor: createSupervisor(),
  });
  const undecryptableStatus = await undecryptable.controller.status();
  assert.equal(undecryptableStatus.errorCode, "WECHAT_SECRET_UNAVAILABLE");
  assert.equal(undecryptable.supervisor.started, 0);

  const corrupt = createHost({
    connection: structuredClone(PREVIOUS),
    secrets: new Map([[PREVIOUS.keyRingSecretRef, "{not json"]]),
  });
  const corruptHarness = createHarness({ host: corrupt, supervisor: createSupervisor() });
  const corruptStatus = await corruptHarness.controller.status();
  assert.equal(corruptStatus.errorCode, "WECHAT_SECRET_UNAVAILABLE");
  assert.equal(corruptHarness.supervisor.started, 0);
});

test("ensureConnected without a stored config does not spawn", async () => {
  const h = createHarness();
  const status = await h.controller.ensureConnected();
  assert.equal(status.state, "disconnected");
  assert.equal(status.configured, false);
  assert.equal(h.supervisor.started, 0);
  assert.equal(h.consentCalls.length, 0);
});

test("concurrent ensureConnected calls share one candidate", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({
    connect: async () => {
      await gate;
      return { coverage: structuredClone(COVERAGE) };
    },
  });
  const h = createHarness({ host, supervisor });

  const first = h.controller.ensureConnected();
  const second = h.controller.ensureConnected();
  release();
  const [a, b] = await Promise.all([first, second]);

  assert.equal(a.state, "connected");
  assert.equal(b.state, "connected");
  assert.equal(supervisor.started, 1, "two tool calls must not start two candidates");
  assert.equal(supervisor.events.filter(([name]) => name === "promoteCandidate").length, 1);
  assert.equal(secretWrites(host).length, 0);
  assert.equal(h.consentCalls.length, 0);
});

test("ensureConnected cancels a failed verification and leaves the live generation", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({
    connect: async () => {
      throw Object.assign(new Error("bad key"), { code: "WECHAT_KEY_INVALID" });
    },
  });
  const h = createHarness({ host, supervisor });
  const status = await h.controller.ensureConnected();

  assert.equal(status.state, "error");
  assert.equal(status.errorCode, "WECHAT_KEY_INVALID");
  assert.equal(supervisor.events.filter(([name]) => name === "cancelCandidate").length, 1);
  assert.equal(supervisor.events.filter(([name]) => name === "promoteCandidate").length, 0);
  assert.equal(supervisor.events.filter(([name]) => name === "disconnect").length, 0);
  assert.equal(secretWrites(host).length, 0);
  assert.deepEqual(host.connection, PREVIOUS);
});

test("disconnect stops the service, deletes refs, and clears the config", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({ state: "connected" });
  const h = createHarness({ host, supervisor });
  const status = await h.controller.disconnect();

  assert.equal(status.state, "disconnected");
  assert.equal(status.configured, false);
  assert.equal(supervisor.live, false);
  assert.deepEqual(methods(host).filter((method) => method === "secrets.delete").length, 2);
  assert.equal(host.connection, null);
  assert.equal(host.secrets.size, 0);
  assert.equal(methods(host).includes("wechat.connection.clear"), true);
});

test("a failed config clear after disconnect reports an error code", async () => {
  const host = createHost({
    connection: structuredClone(PREVIOUS),
    secrets: previousSecrets(),
    failures: { connectionClear: true },
  });
  const supervisor = createSupervisor({ state: "connected" });
  const h = createHarness({ host, supervisor });
  const status = await h.controller.disconnect();
  assert.equal(status.state, "disconnected");
  assert.equal(status.errorCode, "WECHAT_CONNECTION_INVALID");
  assert.equal(supervisor.live, false);
  assert.deepEqual(host.connection, PREVIOUS, "the record stays when its clear fails");
});

test("a lazy start that races disconnect can never promote afterwards", async () => {
  let releaseVerification;
  const verification = new Promise((resolve) => {
    releaseVerification = resolve;
  });
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({
    connect: async () => {
      await verification;
      return { coverage: structuredClone(COVERAGE) };
    },
  });
  const h = createHarness({ host, supervisor });
  // Park disconnect after it stopped the service but before it removes the
  // record and secrets: the window where a lazy start used to slip in.
  const releaseDelete = holdNextHostCall(host, "secrets.delete");

  const disconnecting = h.controller.disconnect();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    supervisor.events.some(([name]) => name === "disconnect"),
    true,
    "disconnect has already stopped the service",
  );

  // Settings or a tool call now still sees the stored record.
  const lazy = h.controller.ensureConnected();
  await new Promise((resolve) => setImmediate(resolve));

  releaseDelete();
  const disconnectStatus = await disconnecting;
  releaseVerification();
  const lazyStatus = await lazy;

  assert.equal(disconnectStatus.state, "disconnected");
  assert.equal(disconnectStatus.configured, false);
  assert.equal(lazyStatus.state, "disconnected", "the racing start fails closed");
  assert.equal(lazyStatus.configured, false);
  assert.equal(supervisor.live, false, "no start may promote after disconnect");
  assert.equal(supervisor.started, 0, "the racing start never spawns a candidate");
  assert.equal(host.connection, null);
  assert.equal(host.secrets.size, 0, "the configured secrets stay deleted");
  assert.equal(h.consentCalls.length, 0);

  // A later entry point does not resurrect the connection either.
  const after = await h.controller.ensureConnected();
  assert.equal(after.state, "disconnected");
  assert.equal(after.configured, false);
  assert.equal(supervisor.started, 0);
});

test("connect that races disconnect fails closed instead of rewriting the record", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor();
  const h = createHarness({ host, supervisor });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const releaseDelete = holdNextHostCall(host, "secrets.delete");

  const disconnecting = h.controller.disconnect();
  await new Promise((resolve) => setImmediate(resolve));
  const connecting = h.controller.connect();
  await new Promise((resolve) => setImmediate(resolve));
  releaseDelete();
  const [disconnectStatus, connectStatus] = await Promise.all([disconnecting, connecting]);

  assert.equal(disconnectStatus.state, "disconnected");
  assert.equal(connectStatus.state, "error", "the racing connect has nothing staged");
  assert.equal(connectStatus.configured, false);
  assert.equal(connectStatus.errorCode, "WECHAT_CONNECTION_INVALID");
  assert.equal(h.consentCalls.length, 0, "the racing connect never asks for consent");
  assert.equal(supervisor.started, 0);
  assert.equal(secretWrites(host).length, 0);
  assert.equal(methods(host).includes("wechat.connection.set"), false);
  assert.equal(host.connection, null);
  assert.equal(host.secrets.size, 0);
});

test("disconnect during the secret write deletes the fenced refs and never persists", async () => {
  const host = createHost();
  const supervisor = createSupervisor();
  const h = createHarness({ host, supervisor });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const releaseSet = holdNextHostCall(host, "secrets.set");

  const connecting = h.controller.connect();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, 1);

  const disconnecting = h.controller.disconnect();
  await new Promise((resolve) => setImmediate(resolve));
  releaseSet();
  const [connectStatus, disconnectStatus] = await Promise.all([connecting, disconnecting]);

  assert.equal(connectStatus.state, "disconnected", "the fenced connect reports the truth");
  assert.equal(disconnectStatus.state, "disconnected");
  assert.equal(supervisor.live, false);
  assert.equal(host.connection, null);
  assert.equal(host.secrets.size, 0, "the fenced secret is deleted again");
  assert.equal(methods(host).includes("wechat.connection.set"), false, "the record is never written");
  assert.equal(supervisor.events.filter(([name]) => name === "promoteCandidate").length, 0);
});

test("disconnect during the config write restores the record and never promotes", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({ state: "connected" });
  const h = createHarness({ host, supervisor });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const releaseSet = holdNextHostCall(host, "wechat.connection.set");

  const connecting = h.controller.connect();
  await new Promise((resolve) => setImmediate(resolve));

  const disconnecting = h.controller.disconnect();
  await new Promise((resolve) => setImmediate(resolve));
  releaseSet();
  await Promise.all([connecting, disconnecting]);

  assert.equal(supervisor.live, false);
  assert.equal(host.connection, null);
  assert.equal(host.secrets.size, 0);
  assert.equal(supervisor.events.filter(([name]) => name === "promoteCandidate").length, 0);
});

test("cancel stops only the candidate and clears staged values", async () => {
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({ state: "connected" });
  const h = createHarness({ host, supervisor });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const status = await h.controller.cancel();

  assert.equal(status.state, "connected");
  assert.equal(supervisor.live, true);
  assert.equal(supervisor.events.some(([name]) => name === "cancelCandidate"), true);
  assert.equal(supervisor.events.some(([name]) => name === "disconnect"), false);
  const before = supervisor.started;
  const again = await h.controller.connect();
  assert.equal(again.errorCode, "WECHAT_CONNECTION_INVALID", "staged values were cleared");
  assert.equal(supervisor.started, before);
});

test("cancel during verification prevents all writes and promotion", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const host = createHost({ connection: structuredClone(PREVIOUS), secrets: previousSecrets() });
  const supervisor = createSupervisor({
    state: "connected",
    connect: async () => {
      await gate;
      return { coverage: structuredClone(COVERAGE) };
    },
  });
  const h = createHarness({ host, supervisor });
  await h.controller.chooseRoot();
  await h.controller.importKeyRing();
  const pending = h.controller.connect();
  // The candidate is verifying by the time the next macrotask runs.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, 1);

  const cancelled = await h.controller.cancel();
  release();
  const status = await pending;

  assert.equal(cancelled.state, "connected", "cancel leaves the live connection");
  assert.equal(status.state, "connected");
  assert.equal(secretWrites(host).length, 0);
  assert.equal(methods(host).includes("wechat.connection.set"), false);
  assert.equal(supervisor.events.filter(([name]) => name === "promoteCandidate").length, 0);
  assert.deepEqual(host.connection, PREVIOUS);
  assert.equal(h.supervisor.events.some(([name]) => name === "disconnect"), false);
});

test("cancel while consent is open prevents the candidate from starting", async () => {
  let answerConsent;
  const consent = new Promise((resolve) => {
    answerConsent = resolve;
  });
  const host = createHost();
  const supervisor = createSupervisor();
  const controller = createWechatConnectionController({
    platform: "win32",
    dialogLabels: () => DIALOG_LABELS,
    showOpenDialog: async () => ({ canceled: false, filePaths: ["C:\\wechat"] }),
    showConsent: () => consent,
    readFile: async () => JSON.stringify(KEY_RING),
    hostCall: (method, params) => host.call(method, params),
    supervisor,
    randomUUID: () => "gen-consent",
  });
  await controller.chooseRoot();
  await controller.importKeyRing();
  const pending = controller.connect();
  await new Promise((resolve) => setImmediate(resolve));

  const cancelled = await controller.cancel();
  answerConsent(true);
  const status = await pending;

  assert.equal(cancelled.state, "disconnected");
  assert.equal(status.state, "disconnected");
  assert.equal(status.errorCode, undefined);
  assert.equal(supervisor.started, 0);
  assert.equal(secretWrites(host).length, 0);
});

test("non-Windows platforms are gated out before any work", async () => {
  const h = createHarness({ platform: "darwin" });
  const status = await h.controller.status();
  assert.equal(status.platformSupported, false);
  assert.equal(status.errorCode, "WECHAT_UNSUPPORTED");

  const connect = await h.controller.connect();
  assert.equal(connect.errorCode, "WECHAT_UNSUPPORTED");
  assert.equal(h.supervisor.started, 0);
  assert.equal(h.host.calls.length, 0);
  await assert.rejects(h.controller.chooseRoot(), hasCode("WECHAT_UNSUPPORTED"));
});

test("the open-dialog mapper only ever offers a directory or a filtered file", () => {
  assert.deepEqual(wechatOpenDialogOptions({ title: "Root", mode: "directory" }), {
    title: "Root",
    properties: ["openDirectory"],
  });
  assert.equal(DIALOG_LABELS.jsonFilesFilterName, catalogs.en.wechat.picker.jsonFiles);
  assert.deepEqual(
    wechatOpenDialogOptions({
      title: "Keys",
      mode: "file",
      extensions: ["json"],
      filterName: DIALOG_LABELS.jsonFilesFilterName,
    }),
    {
      title: "Keys",
      properties: ["openFile"],
      filters: [{ name: DIALOG_LABELS.jsonFilesFilterName, extensions: ["json"] }],
    },
  );
  // Without a localized filter name the dialog omits the filter instead of
  // falling back to hard-coded English.
  assert.deepEqual(
    wechatOpenDialogOptions({ title: "Keys", mode: "file", extensions: ["json"] }),
    { title: "Keys", properties: ["openFile"] },
  );
});

/**
 * The IPC layer is transpiled with explicit edge stubs so the sender
 * assertion wiring is exercised without Electron.
 */
function loadWechatIpc() {
  const file = new URL("../electron/main/ipc/wechat-ipc.ts", import.meta.url);
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    fileName: path.resolve(file.pathname),
  });
  const serviceStub = {
    wechatSessionsList: async () => ({}),
    wechatContactsList: async () => ({}),
    wechatContactsAvatar: async () => ({}),
    wechatMessagesList: async () => ({}),
    wechatMessagesSearch: async () => ({}),
    wechatScopeStatus: async () => ({}),
    wechatKeyStatus: async () => ({}),
    wechatMediaGet: async () => ({}),
    wechatMediaVideo: async () => ({}),
    wechatServiceSupervisor: { generation: 0 },
  };
  const mediaProtocolStub = {
    clearWechatMediaTokens: () => {},
    validateWechatVideoDescriptor: () => ({ filePath: "", size: 0, mtimeMs: 0 }),
    wechatMediaTokens: { mint: () => ({ url: "", expiresAt: 0 }) },
  };
  const module = { exports: {} };
  new Function("require", "exports", "module", outputText)(
    (id) => {
      if (id === "@pi-desktop/shared") return { IPC };
      if (id === "../wechat-service") return serviceStub;
      if (id === "../wechat-media-protocol") return mediaProtocolStub;
      if (id === "../wechat-connection-contract") return wechatContract;
      throw new Error(`unexpected dependency: ${id}`);
    },
    module.exports,
    module,
  );
  return module.exports;
}

test("every connection channel asserts the main-window sender before work", async () => {
  const channels = [
    [IPC.invoke.wechatConnectionGet, "get"],
    [IPC.invoke.wechatConnectionListRoots, "listRoots"],
    [IPC.invoke.wechatConnectionChooseRoot, "chooseRoot"],
    [IPC.invoke.wechatConnectionImportKeyRing, "importKeyRing"],
    [IPC.invoke.wechatConnectionImportImageKeys, "importImageKeys"],
    [IPC.invoke.wechatConnectionConnect, "connect"],
    [IPC.invoke.wechatConnectionCancel, "cancel"],
    [IPC.invoke.wechatConnectionDisconnect, "disconnect"],
    [IPC.invoke.wechatConnectionStatus, "status"],
  ];
  const handlers = new Map();
  const order = [];
  const controllerCalls = [];
  const controller = Object.fromEntries(
    channels.map(([, method]) => [
      method,
      async (...args) => {
        order.push(method);
        controllerCalls.push([method, args]);
        return { state: method };
      },
    ]),
  );
  let mainWindow = { isDestroyed: () => false };
  const registrar = {
    handle: (channel, handler) => handlers.set(channel, handler),
    handleWithEvent: (channel, handler) => handlers.set(channel, handler),
    assertMainWindowSender: (event) => {
      order.push("assert");
      if (event?.sender?.id !== 1) {
        throw Object.assign(new Error("not the main window"), { errorCode: "PERMISSION_DENIED" });
      }
    },
  };
  controller.selectRoot = async (...args) => {
    order.push("selectRoot");
    controllerCalls.push(["selectRoot", args]);
    return { state: "selectRoot" };
  };
  const { registerWechatIpc } = loadWechatIpc();
  registerWechatIpc({
    registrar,
    getMainWindow: () => mainWindow,
    controller,
    // This suite exercises the channel plumbing; the operator gate itself is
    // covered by the dedicated operator/admin tests.
    requireAdmin: async () => undefined,
  });

  for (const [channel, method] of channels) {
    order.length = 0;
    const handler = handlers.get(channel);
    assert.equal(typeof handler, "function", `${channel} is registered with an event`);
    const result = await handler({ sender: { id: 1 } });
    assert.deepEqual(result, { state: method });
    assert.deepEqual(order, ["assert", method], `${channel} asserts before the controller`);
  }

  // The root dropdown is the one typed argument channel: only an opaque id
  // reaches the controller.
  const selectRoot = handlers.get(IPC.invoke.wechatConnectionSelectRoot);
  assert.equal(typeof selectRoot, "function");
  order.length = 0;
  assert.deepEqual(
    await selectRoot({ sender: { id: 1 } }, { rootId: "wxid_alpha" }),
    { state: "selectRoot" },
  );
  assert.deepEqual(order, ["assert", "selectRoot"]);
  assert.deepEqual(controllerCalls.at(-1), ["selectRoot", ["wxid_alpha"]]);
  await assert.rejects(
    selectRoot({ sender: { id: 1 } }, { rootId: "   " }),
    hasCode("WECHAT_CONNECTION_INVALID"),
  );
  await assert.rejects(
    selectRoot({ sender: { id: 2 } }, { rootId: "wxid_alpha" }),
    hasCode("PERMISSION_DENIED"),
  );

  // Renderer paths never reach the controller: Main uses staged state.
  const connectHandler = handlers.get(IPC.invoke.wechatConnectionConnect);
  await connectHandler({ sender: { id: 1 } }, { path: "C:\\renderer-supplied" });
  const connectCalls = controllerCalls.filter(([method]) => method === "connect");
  assert.deepEqual(connectCalls.at(-1)[1], []);

  // A foreign sender or a missing main window stops before the controller.
  const before = controllerCalls.length;
  await assert.rejects(
    handlers.get(IPC.invoke.wechatConnectionStatus)({ sender: { id: 2 } }),
    hasCode("PERMISSION_DENIED"),
  );
  mainWindow = null;
  await assert.rejects(
    handlers.get(IPC.invoke.wechatConnectionStatus)({ sender: { id: 1 } }),
    hasCode("PERMISSION_DENIED"),
  );
  assert.equal(controllerCalls.length, before);

  // Retained data channels are typed and sender-asserted; the spike probe and
  // renderer file access are gone from the product surface.
  mainWindow = { isDestroyed: () => false };
  const retained = [
    IPC.invoke.wechatSessionsList,
    IPC.invoke.wechatContactsList,
    IPC.invoke.wechatContactsAvatar,
    IPC.invoke.wechatMessagesList,
    IPC.invoke.wechatMessagesSearch,
    IPC.invoke.wechatScopeStatus,
    IPC.invoke.wechatKeyStatus,
    IPC.invoke.wechatMediaGet,
  ];
  for (const channel of retained) {
    const handler = handlers.get(channel);
    assert.equal(typeof handler, "function", `${channel} is registered with an event`);
    assert.deepEqual(await handler({ sender: { id: 1 } }, {}), {});
    await assert.rejects(handler({ sender: { id: 2 } }, {}), hasCode("PERMISSION_DENIED"));
  }
  assert.equal(handlers.has("pi-desktop/wechat/files.read"), false);
  assert.equal(handlers.has("pi-desktop/wechat/pluginToolProbe"), false);
});

test("only a live connection without an error counts as a replaced account", () => {
  const { connectReplacedAccount } = loadWechatIpc();
  assert.equal(connectReplacedAccount({ state: "connected" }), true);
  // A failed switch can restore the still-live previous generation, so the
  // status reports `connected` together with the failure code.
  assert.equal(
    connectReplacedAccount({ state: "connected", errorCode: "WECHAT_RESTARTING" }),
    false,
  );
  assert.equal(connectReplacedAccount({ state: "disconnected" }), false);
  assert.equal(
    connectReplacedAccount({ state: "error", errorCode: "WECHAT_PERMISSION_DENIED" }),
    false,
  );
  assert.equal(connectReplacedAccount({ state: "verifying" }), false);
});

test("the connect handler notifies its owner only when the connect replaced the account", async () => {
  // `connect()` resolves with a status for every expected failure — denied
  // consent, the cancel/disconnect fence, invalid config or keys, and a failed
  // switch that restored the live previous generation. None of those replaced
  // the account, so none may end work that reads the previous one.
  const cases = [
    ["a live replacement", { state: "connected", configured: true, platformSupported: true }, 1],
    [
      "a failed switch that restored the live account",
      {
        state: "connected",
        configured: true,
        platformSupported: true,
        errorCode: "WECHAT_RESTARTING",
      },
      0,
    ],
    [
      "a denied consent",
      { state: "error", configured: true, platformSupported: true, errorCode: "WECHAT_PERMISSION_DENIED" },
      0,
    ],
    ["a cancelled attempt", { state: "disconnected", configured: false, platformSupported: true }, 0],
    [
      "an invalid config",
      { state: "error", configured: false, platformSupported: true, errorCode: "WECHAT_CONNECTION_INVALID" },
      0,
    ],
  ];
  for (const [name, status, expected] of cases) {
    const handlers = new Map();
    const { registerWechatIpc } = loadWechatIpc();
    let notified = 0;
    registerWechatIpc({
      registrar: {
        handle: (channel, handler) => handlers.set(channel, handler),
        handleWithEvent: (channel, handler) => handlers.set(channel, handler),
        assertMainWindowSender: () => undefined,
      },
      getMainWindow: () => ({ isDestroyed: () => false }),
      controller: { connect: async () => status },
      requireAdmin: async () => undefined,
      onConnected: () => {
        notified += 1;
      },
    });

    const result = await handlers.get(IPC.invoke.wechatConnectionConnect)({ sender: { id: 1 } });
    assert.deepEqual(result, status, `${name}: the status still crosses unchanged`);
    assert.equal(notified, expected, `${name}: the owner notification follows the replacement`);
  }
});

test("acquires verified keys into the staged connection without exposing key values", async () => {
  const harness = createHarness();
  await harness.controller.chooseRoot();
  const meta = await harness.controller.acquireKeys();
  assert.equal(meta.keyCount, 3);
  assert.equal(meta.provider.id, "config-cipher-2026");
  assert.equal(meta.versionUnknown, true);
  assert.deepEqual(harness.acquireCalls, [{ accountDir: String.raw`C:\wechat` }]);
  assert.equal(harness.acquireConsentCalls.length, 1);
  assert.equal(JSON.stringify(meta).includes(KEY_HEX), false);
  const connected = await harness.controller.connect();
  assert.equal(connected.state, "connected");
});

test("stages image keys from the optional local helper", async () => {
  const harness = createHarness({ acquireImageKeys: async () => structuredClone(IMAGE_KEYS) });
  await harness.controller.chooseRoot();
  const meta = await harness.controller.acquireKeys();
  assert.equal(meta.imageKeys, true);
  assert.deepEqual(harness.imageAcquireCalls, [{ accountDir: String.raw`C:\wechat` }]);
  const connected = await harness.controller.connect();
  assert.equal(connected.state, "connected");
  const start = harness.supervisor.events.find(([name]) => name === "startCandidate");
  assert.deepEqual(start[1].imageKeys, IMAGE_KEYS);
});

test("keeps verified database keys when the image helper fails", async () => {
  const harness = createHarness({
    acquireImageKeys: async () => {
      throw new Error("optional helper failed");
    },
  });
  await harness.controller.chooseRoot();
  const meta = await harness.controller.acquireKeys();
  assert.equal(meta.keyCount, 3);
  assert.equal(meta.imageKeys, false);
});

test("requires a staged root before acquiring keys", async () => {
  const harness = createHarness();
  await assert.rejects(harness.controller.acquireKeys(), hasCode("WECHAT_CONNECTION_INVALID"));
  assert.equal(harness.acquireConsentCalls.length, 0);
  assert.equal(harness.acquireCalls.length, 0);
});

test("does not acquire keys when the native memory-scan consent is denied", async () => {
  const harness = createHarness({ showAcquireConsent: async () => false });
  await harness.controller.chooseRoot();
  await assert.rejects(harness.controller.acquireKeys(), hasCode("WECHAT_PERMISSION_DENIED"));
  assert.equal(harness.acquireCalls.length, 0);
});

test("maps a key-provider failure to a stable code", async () => {
  const harness = createHarness({
    acquireKeys: async () => {
      const error = new Error("scan failed");
      error.code = "KEY_PROVIDER_TIMEOUT";
      throw error;
    },
  });
  await harness.controller.chooseRoot();
  await assert.rejects(harness.controller.acquireKeys(), hasCode("KEY_PROVIDER_TIMEOUT"));
});

test("the derived image-key envelope accepts only a verified pair", () => {
  const read = wechatContract.readDerivedImageKeys;
  assert.deepEqual(read({ imageKeys: { xorKey: 136, aesKey: "0123456789abcdef" } }), {
    xorKey: 136,
    aesKey: "0123456789abcdef",
  });
  for (const bad of [
    {},
    { imageKeys: null },
    { imageKeys: { xorKey: 256, aesKey: "0123456789abcdef" } },
    { imageKeys: { xorKey: -1, aesKey: "0123456789abcdef" } },
    { imageKeys: { xorKey: 1.5, aesKey: "0123456789abcdef" } },
    { imageKeys: { xorKey: 1, aesKey: "0123456789abcde" } },
    { imageKeys: { xorKey: 1, aesKey: "0123456789abcdeg" } },
    { imageKeys: { xorKey: 1, aesKey: 7 } },
  ]) {
    assert.equal(read(bad), null, JSON.stringify(bad));
  }
});

test("image acquisition prefers the built-in derivation and keeps the helper fallback", async () => {
  const source = await fs.promises.readFile(
    new URL("../electron/main/wechat-connection-electron.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /wechatImageKeysDerive\(\{\s*accountDir,\s*kvcommRoot: join\(app\.getPath\("appData"\), "Tencent", "xwechat"\),\s*\}\)/,
    "Main hands the service an explicit kvcomm root; its env has no APPDATA",
  );
  assert.match(source, /readDerivedImageKeys\(/);
  assert.match(source, /return readWdecodeImageKeys\(accountDir\);/);
  const deriveIndex = source.indexOf("wechatImageKeysDerive");
  const helperIndex = source.indexOf("readWdecodeImageKeys(accountDir)");
  assert.ok(
    deriveIndex >= 0 && helperIndex > deriveIndex,
    "the built-in derivation runs before the optional local helper",
  );
});


test("a crashed live service restarts with bounded backoff", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let failConnect = false;
  const supervisor = createSupervisor({
    connect: async () => {
      if (failConnect) {
        throw Object.assign(new Error("busy"), { code: "WECHAT_DB_BUSY" });
      }
      return { coverage: structuredClone(COVERAGE) };
    },
  });
  const host = createHost({
    connection: structuredClone(PREVIOUS),
    secrets: previousSecrets(),
  });
  const h = createHarness({ host, supervisor });
  const connected = await h.controller.status();
  assert.equal(connected.state, "connected");
  const before = supervisor.started;

  failConnect = true;
  supervisor.crashLive();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, before, "the restart waits for its backoff");

  t.mock.timers.tick(2_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, before + 1, "the first retry runs after 2s");

  t.mock.timers.tick(10_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, before + 2, "the second retry runs after 10s");

  t.mock.timers.tick(30_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, before + 3, "the third retry runs after 30s");

  t.mock.timers.tick(300_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, before + 3, "the restart stops after three attempts");
});

test("shutdown cancels a pending crash restart and its subscription", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = createHost({
    connection: structuredClone(PREVIOUS),
    secrets: previousSecrets(),
  });
  const supervisor = createSupervisor();
  const h = createHarness({ host, supervisor });
  const connected = await h.controller.status();
  assert.equal(connected.state, "connected");
  const before = supervisor.started;

  supervisor.crashLive();
  h.controller.shutdown();
  t.mock.timers.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, before, "a quit never spawns a replacement");

  supervisor.crashLive();
  t.mock.timers.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, before, "the exit subscription is gone after shutdown");
});

test("a requested disconnect cancels a pending crash restart", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = createHost({
    connection: structuredClone(PREVIOUS),
    secrets: previousSecrets(),
  });
  const supervisor = createSupervisor();
  const h = createHarness({ host, supervisor });
  const connected = await h.controller.status();
  assert.equal(connected.state, "connected");
  const before = supervisor.started;

  supervisor.crashLive();
  await h.controller.disconnect();
  t.mock.timers.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, before, "a user disconnect never restarts");
});

test("a successful restart resets the backoff", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let failConnect = false;
  const supervisor = createSupervisor({
    connect: async () => {
      if (failConnect) {
        throw Object.assign(new Error("busy"), { code: "WECHAT_DB_BUSY" });
      }
      return { coverage: structuredClone(COVERAGE) };
    },
  });
  const host = createHost({
    connection: structuredClone(PREVIOUS),
    secrets: previousSecrets(),
  });
  const h = createHarness({ host, supervisor });
  await h.controller.status();
  const before = supervisor.started;

  failConnect = true;
  supervisor.crashLive();
  t.mock.timers.tick(2_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, before + 1);

  failConnect = false;
  t.mock.timers.tick(10_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.started, before + 2);
  assert.equal(supervisor.live, true);
  const afterSuccess = supervisor.started;

  supervisor.crashLive();
  t.mock.timers.tick(2_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    supervisor.started,
    afterSuccess + 1,
    "the next crash starts from the first delay again",
  );
});
