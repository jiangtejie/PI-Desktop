/**
 * Admin self-check diagnostics channel.
 *
 * The data service's scope status carries the selected root; this channel must
 * return capability booleans only, and a missing or failing service answers
 * "not verified" instead of failing the page. The admin gate runs before any
 * service read.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const {
  dataDiagnosticsFromScopeStatus,
  registerWechatDiagnosticsIpc,
} = await import("../electron/main/ipc/wechat-diagnostics-ipc.ts");

test("the projection keeps capability booleans and drops the root", () => {
  const raw = {
    configured: true,
    root: "C:\\Users\\operator\\Documents\\xwechat_files",
    readOnly: true,
    fts: true,
    mediaRoot: false,
    ffmpeg: true,
  };
  // Main's supervisor unwraps `{ ok, data }`; both shapes must project the
  // same capability object.
  for (const value of [raw, { ok: true, data: raw }]) {
    const projected = dataDiagnosticsFromScopeStatus(value);
    assert.deepEqual(projected, { fts: true, mediaRoot: false, ffmpeg: true });
    assert.doesNotMatch(JSON.stringify(projected), /xwechat_files/);
  }
});

test("unconfigured, failed, and malformed answers are not verified", () => {
  assert.deepEqual(dataDiagnosticsFromScopeStatus({ ok: false }), {
    fts: null,
    mediaRoot: null,
    ffmpeg: null,
  });
  assert.deepEqual(
    dataDiagnosticsFromScopeStatus({
      ok: true,
      data: { configured: false, fts: true },
    }),
    { fts: null, mediaRoot: null, ffmpeg: null },
  );
  assert.deepEqual(
    dataDiagnosticsFromScopeStatus({
      ok: true,
      data: { configured: true, fts: "yes", mediaRoot: 1, ffmpeg: null },
    }),
    { fts: null, mediaRoot: null, ffmpeg: null },
  );
});

function harness(overrides = {}) {
  const calls = { admin: 0, reads: 0 };
  let handler = null;
  const registrar = {
    ipcMain: {},
    handle: () => undefined,
    handleWithEvent: (_channel, next) => {
      handler = next;
    },
    assertMainWindowSender: () => undefined,
  };
  const window = { isDestroyed: () => false, webContents: {} };
  registerWechatDiagnosticsIpc({
    registrar,
    getMainWindow: () => window,
    requireAdmin: async () => {
      calls.admin += 1;
      if (overrides.denied) throw Object.assign(new Error("forbidden"), { errorCode: "WECHAT_FORBIDDEN" });
      return {};
    },
    readScopeStatus: async () => {
      calls.reads += 1;
      if (overrides.readError) throw overrides.readError;
      return overrides.status ?? {
        ok: true,
        data: { configured: true, root: "C:\\secret", fts: true, mediaRoot: true, ffmpeg: false },
      };
    },
  });
  return { handler, calls, event: { sender: window.webContents } };
}

test("the channel checks the admin gate before reading the service", async () => {
  const { handler, calls, event } = harness({ denied: true });
  await assert.rejects(handler(event), /forbidden/);
  assert.equal(calls.admin, 1);
  assert.equal(calls.reads, 0);
});

test("the channel answers the sanitized capability object", async () => {
  const { handler, calls, event } = harness();
  const result = await handler(event);
  assert.deepEqual(result, { fts: true, mediaRoot: true, ffmpeg: false });
  assert.equal(calls.admin, 1);
  assert.equal(calls.reads, 1);
});

test("a failing service read answers not verified instead of throwing", async () => {
  const { handler, event } = harness({ readError: new Error("service down") });
  assert.deepEqual(await handler(event), {
    fts: null,
    mediaRoot: null,
    ffmpeg: null,
  });
});
