import assert from "node:assert/strict";
import test from "node:test";
import { createHandler } from "./handler.cjs";

const KEY_HEX = "0123456789abcdef".repeat(4);
const DATA_ROOT = "/tmp/wechat-account";

function fakeReal(overrides = {}) {
  const calls = { configure: [], init: 0, status: 0 };
  const instance = {
    configure(payload) {
      calls.configure.push(payload);
    },
    init() {
      calls.init += 1;
      return { dbStoragePath: `${DATA_ROOT}/db_storage` };
    },
    status() {
      calls.status += 1;
      return {
        mode: "real",
        configured: true,
        keyRingVersion: 2,
        coverage: { layer: "db-keys", matched: 2, total: 2 },
      };
    },
    ...overrides,
  };
  return { instance, calls };
}

function connectionPayload(extra = {}) {
  return {
    dataRoot: DATA_ROOT,
    keyRing: { version: 2, passphrase: KEY_HEX, keys: { "session/session.db": KEY_HEX } },
    ...extra,
  };
}

test("starts idle and refuses data before connect", async () => {
  const handler = createHandler();
  const result = await handler.handle({ method: "sessions.list", params: {} });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "WECHAT_NOT_CONNECTED");
});

test("connects fixture data only when explicitly asked", async () => {
  const handler = createHandler();
  const connected = await handler.handle({
    method: "connection.connect",
    params: { fixture: true },
  });
  assert.equal(connected.ok, true);
  const sessions = await handler.handle({ method: "sessions.list", params: { limit: 10 } });
  assert.equal(sessions.ok, true);
  assert.equal(sessions.data.sessions.length, 3);
  await handler.handle({ method: "connection.disconnect", params: {} });
  const after = await handler.handle({ method: "sessions.list", params: {} });
  assert.equal(after.error.code, "WECHAT_NOT_CONNECTED");
});

test("does not read key paths from the environment", async () => {
  process.env.PI_WECHAT_KEYS_FILE = "C:\\should-not-be-read.json";
  try {
    const handler = createHandler();
    const result = await handler.handle({ method: "connection.status", params: {} });
    assert.equal(JSON.stringify(result).includes("should-not-be-read"), false);
    assert.deepEqual(result.data, { mode: "none", configured: false });
  } finally {
    delete process.env.PI_WECHAT_KEYS_FILE;
  }
});

test("rejects payloads outside the connection contract", async () => {
  const handler = createHandler({
    realFactory: () => {
      throw new Error("the real adapter must not be created");
    },
  });
  const keyRing = connectionPayload().keyRing;
  const cases = [
    undefined,
    { dataRoot: "", keyRing },
    { dataRoot: "x".repeat(32 * 1024 + 1), keyRing },
    { dataRoot: DATA_ROOT, keyRing: { version: 3, keys: keyRing.keys } },
    { dataRoot: DATA_ROOT, keyRing: { version: 1, keys: [] } },
    { dataRoot: DATA_ROOT, keyRing: { version: 1, keys: {} } },
    { dataRoot: DATA_ROOT, keyRing: { version: 1 } },
    { dataRoot: DATA_ROOT, keyRing, imageKeys: { xorKey: "12", aesKey: "0123456789abcdef" } },
    { dataRoot: DATA_ROOT, keyRing, imageKeys: { xorKey: 18, aesKey: "too-short" } },
  ];
  for (const params of cases) {
    const result = await handler.handle({ method: "connection.connect", params });
    assert.equal(result.ok, false, JSON.stringify(params));
    assert.equal(result.error.code, "WECHAT_CONNECTION_INVALID", JSON.stringify(params));
  }
  const status = await handler.handle({ method: "connection.status", params: {} });
  assert.deepEqual(status.data, { mode: "none", configured: false });
});

test("connects a real key ring in memory without echoing keys", async () => {
  const { instance, calls } = fakeReal();
  const handler = createHandler({ realFactory: () => instance });
  const payload = connectionPayload({ imageKeys: { xorKey: 18, aesKey: "0123456789abcdef" } });
  const connected = await handler.handle({ method: "connection.connect", params: payload });
  assert.equal(connected.ok, true);
  assert.deepEqual(calls.configure, [payload]);
  assert.equal(calls.init, 1);
  assert.equal(JSON.stringify(connected).includes(KEY_HEX), false);
  const status = await handler.handle({ method: "connection.status", params: {} });
  assert.deepEqual(status.data, {
    mode: "real",
    configured: true,
    coverage: { layer: "db-keys", matched: 2, total: 2 },
  });
  assert.equal(JSON.stringify(status).includes(KEY_HEX), false);
  const keys = await handler.handle({ method: "keys.status", params: {} });
  assert.equal(keys.ok, true);
  assert.equal(JSON.stringify(keys).includes(KEY_HEX), false);
});

test("resets to idle when the real connection cannot be verified", async () => {
  const handler = createHandler({
    realFactory: () => ({
      configure() {},
      init() {},
      status() {
        const error = new Error("keys are not verified");
        error.code = "WECHAT_KEY_INVALID";
        throw error;
      },
    }),
  });
  const failed = await handler.handle({
    method: "connection.connect",
    params: connectionPayload(),
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, "WECHAT_KEY_INVALID");
  assert.equal(JSON.stringify(failed).includes(KEY_HEX), false);
  const status = await handler.handle({ method: "connection.status", params: {} });
  assert.deepEqual(status.data, { mode: "none", configured: false });
  const sessions = await handler.handle({ method: "sessions.list", params: {} });
  assert.equal(sessions.error.code, "WECHAT_NOT_CONNECTED");
});
