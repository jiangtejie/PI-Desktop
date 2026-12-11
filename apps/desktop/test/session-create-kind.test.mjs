import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { IPC, ErrorCodes, isModeId } from "@pi-desktop/shared";

// Execute the production registrar with only external services replaced, so
// the guard is verified through the real IPC entry point and not a source
// pattern. The session kind is a host-side privilege: only Electron Main may
// create hidden `reply_suggest` sessions, and a renderer payload carrying a
// kind must fail before the host call.
const source = readFileSync(new URL("../electron/main/ipc/session-ipc.ts", import.meta.url), "utf8");
const module = { exports: {} };
const imports = {
  electron: { shell: {} }, "node:fs": {}, "node:path": {},
  "@pi-desktop/shared": { IPC, ErrorCodes, isModeId }, "../importers": {},
  "../services/session-collaboration": {}, "../bootstrap/remote-hosts.js": {},
  "../services/session-search": {},
};
new Function("require", "exports", "module", ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)((id) => {
  assert.ok(Object.hasOwn(imports, id), `unexpected dependency: ${id}`);
  return imports[id];
}, module.exports, module);

function register(calls, overrides = {}) {
  const handlers = new Map();
  module.exports.registerSessionIpc({
    registrar: { handle: (channel, handler) => handlers.set(channel, handler) },
    getHost: () => ({
      async call(...args) {
        calls.push(args);
        return { session: { id: "created" } };
      },
    }),
    getSidecar: () => null,
    logger: { app() {} },
    sessionCapabilityContext: async () => ({ providers: [], defaults: {} }),
    enrichSession: (session) => session,
    modeCatalog: { snapshotFor: async (mode) => ({ mode }) },
    ...overrides,
  });
  return handlers;
}

test("a renderer payload cannot name the session kind", async () => {
  const calls = [];
  const handlers = register(calls, {
    modeCatalog: { snapshotFor: async () => assert.fail("a reserved kind reached the catalog") },
  });
  const create = handlers.get(IPC.invoke.sessionCreate);
  for (const input of [
    { kind: "reply_suggest" },
    { kind: "normal" },
    { kind: undefined },
    { sessionKind: "reply_suggest" },
    { title: "Visible", kind: "reply_suggest" },
  ]) {
    await assert.rejects(() => create(input), {
      errorCode: ErrorCodes.INVALID_ARGUMENT,
    });
  }
  assert.equal(calls.length, 0, "a reserved kind never reaches the host");
});

test("ordinary create input reaches the host unchanged and without a kind", async () => {
  const calls = [];
  const handlers = register(calls);
  const created = await handlers.get(IPC.invoke.sessionCreate)({
    title: "Hello",
    providerId: "p",
  });
  assert.deepEqual(created, { session: { id: "created" } });
  assert.deepEqual(calls, [
    [
      "session.create",
      { title: "Hello", providerId: "p", mode: "agent", modeSnapshot: { mode: "agent" } },
    ],
  ]);
  assert.equal(
    Object.prototype.hasOwnProperty.call(calls[0][1], "kind"),
    false,
    "the forwarded payload never gains a kind",
  );
});
