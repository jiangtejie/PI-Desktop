/**
 * Issue account key derivation.
 *
 * Host-core keys every smart-issue row by an opaque per-account key that Main
 * derives from the connected data root. These tests pin the contract the
 * engine and the renderer channels rely on: a stable 32-hex identity for one
 * connected account, the same identity regardless of path separators or a
 * trailing separator, and nothing at all while no account is configured — the
 * raw path must never have to leave Main for the key to be reconstructed.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("the account key is stable per data root and absent without one", async () => {
  const server = await createServer({ root: ROOT, configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { wechatAccountKey } = await server.ssrLoadModule("/electron/main/wechat-issues-account.ts");
    const a = wechatAccountKey({ dataRoot: "C:/wx/account-a/db_storage", configured: true });
    const b = wechatAccountKey({ dataRoot: "C:/wx/account-a/db_storage", configured: true });
    const c = wechatAccountKey({ dataRoot: "C:/wx/account-b/db_storage", configured: true });
    assert.match(a, /^[0-9a-f]{32}$/);
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.equal(wechatAccountKey({}), null);
  } finally {
    await server.close();
  }
});

test("the key hashes the normalized root and requires a configured connection", async () => {
  const server = await createServer({ root: ROOT, configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { wechatAccountKey } = await server.ssrLoadModule("/electron/main/wechat-issues-account.ts");
    // The key is sha256 of the separator-normalized root, first 32 hex chars.
    const expected = createHash("sha256")
      .update("C:/wx/account-a/db_storage")
      .digest("hex")
      .slice(0, 32);
    const canonical = wechatAccountKey({ configured: true, dataRoot: "C:/wx/account-a/db_storage" });
    assert.equal(canonical, expected);
    // Windows separators, trailing separators, and surrounding whitespace are
    // the same account: a reconnect must not orphan the account's issues.
    assert.equal(wechatAccountKey({ configured: true, dataRoot: "C:\\wx\\account-a\\db_storage" }), canonical);
    assert.equal(wechatAccountKey({ configured: true, dataRoot: "C:/wx/account-a/db_storage///" }), canonical);
    assert.equal(wechatAccountKey({ configured: true, dataRoot: "  C:\\wx\\account-a\\db_storage  " }), canonical);
    // No key unless the connection is configured and names a root.
    assert.equal(wechatAccountKey({ configured: false, dataRoot: "C:/wx/account-a/db_storage" }), null);
    assert.equal(wechatAccountKey({ configured: true }), null);
    assert.equal(wechatAccountKey({ configured: true, dataRoot: "" }), null);
    assert.equal(wechatAccountKey({ configured: true, dataRoot: "   " }), null);
  } finally {
    await server.close();
  }
});
