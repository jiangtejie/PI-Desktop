/**
 * Reply-suggest IPC pair (Task 8).
 *
 * The channels mirror the guarded send channel: only the trusted main window
 * may call, an on-shift operator session must exist before the manager is
 * consulted, and the manager's typed error result crosses the boundary as an
 * `errorCode` the renderer's existing error reader understands. A fake
 * manager stands in for the installed Main handle; no hidden session runs.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import test from "node:test";
import { IPC } from "@pi-desktop/shared";
import ts from "typescript";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

function loadSuggestIpc() {
  const file = new URL("../electron/main/ipc/wechat-suggest-ipc.ts", import.meta.url);
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    fileName: file.pathname,
  });
  const module = { exports: {} };
  new Function("require", "exports", "module", outputText)(
    (id) => {
      if (id === "@pi-desktop/shared") return { IPC };
      throw new Error(`unexpected dependency: ${id}`);
    },
    module.exports,
    module,
  );
  return module.exports;
}

function harness({ manager, requireSession } = {}) {
  const handlers = new Map();
  const registrar = {
    handle: (channel, handler) => handlers.set(channel, handler),
    handleWithEvent: (channel, handler) => handlers.set(channel, handler),
    assertMainWindowSender: () => undefined,
  };
  const mainWindow = { isDestroyed: () => false, webContents: { id: 1 } };
  const { registerWechatSuggestIpc } = loadSuggestIpc();
  const calls = { requireSession: 0 };
  registerWechatSuggestIpc({
    registrar,
    getMainWindow: () => mainWindow,
    session: {
      requireSession: async () => {
        calls.requireSession += 1;
        if (requireSession) return requireSession();
        return { operatorId: "op1" };
      },
    },
    getManager: () => manager ?? null,
  });
  return {
    suggest: handlers.get(IPC.invoke.wechatSuggestReply),
    cancel: handlers.get(IPC.invoke.wechatSuggestReplyCancel),
    event: { sender: mainWindow.webContents },
    calls,
  };
}

function fakeManager({ result, onSuggest, onCancel } = {}) {
  const suggestCalls = [];
  const cancelCalls = [];
  return {
    suggestCalls,
    cancelCalls,
    suggest: async (input) => {
      suggestCalls.push(input);
      onSuggest?.(input);
      return result ?? { draft: "您好", providerId: "p", modelId: "m", toolCalls: 1 };
    },
    cancel: (sessionId) => {
      cancelCalls.push(sessionId);
      onCancel?.(sessionId);
    },
    isHiddenSession: () => false,
  };
}

test("the suggestion channel requires the main window and the on-shift operator", async () => {
  const manager = fakeManager();
  const h = harness({ manager });

  await assert.rejects(
    h.suggest({ sender: { id: 2 } }, { sessionId: "s1" }),
    (error) => error.errorCode === "PERMISSION_DENIED",
  );
  assert.equal(manager.suggestCalls.length, 0, "a foreign sender reaches no manager");
  assert.equal(h.calls.requireSession, 0, "a foreign sender learns nothing about the shift");

  const locked = harness({
    manager,
    requireSession: async () => {
      throw Object.assign(new Error("operator required"), {
        errorCode: "WECHAT_AUTH_REQUIRED",
        code: "WECHAT_AUTH_REQUIRED",
      });
    },
  });
  await assert.rejects(
    locked.suggest(locked.event, { sessionId: "s1" }),
    (error) => error.errorCode === "WECHAT_AUTH_REQUIRED",
  );
  assert.equal(manager.suggestCalls.length, 0, "no operator means no suggestion");
});

test("suggest forwards the conversation, the supplied title, and the acting operator", async () => {
  const manager = fakeManager();
  const h = harness({ manager });

  const result = await h.suggest(h.event, {
    sessionId: " s1 ",
    sessionTitle: " 客户甲 ",
  });
  assert.deepEqual(result, { draft: "您好", providerId: "p", modelId: "m", toolCalls: 1 });
  assert.deepEqual(manager.suggestCalls, [
    { sessionId: "s1", operatorId: "op1", sessionTitle: "客户甲" },
  ]);
  assert.equal(h.calls.requireSession, 1, "the operator check ran before the manager");

  // Without a title the manager's own probe is the only source; the renderer
  // must not fabricate one.
  await h.suggest(h.event, { sessionId: "s2" });
  assert.deepEqual(manager.suggestCalls[1], { sessionId: "s2", operatorId: "op1" });
});

test("a typed manager error crosses the boundary as its error code", async () => {
  const manager = fakeManager({
    result: { errorCode: "WECHAT_SUGGEST_TIMEOUT", message: "The reply suggestion timed out" },
  });
  const h = harness({ manager });

  await assert.rejects(h.suggest(h.event, { sessionId: "s1" }), (error) => {
    assert.equal(error.errorCode, "WECHAT_SUGGEST_TIMEOUT");
    assert.equal(error.message, "The reply suggestion timed out");
    return true;
  });
});

test("a missing manager reports WECHAT_RESTARTING after the operator check", async () => {
  const h = harness({ manager: null });
  await assert.rejects(
    h.suggest(h.event, { sessionId: "s1" }),
    (error) => error.errorCode === "WECHAT_RESTARTING",
  );
  assert.equal(h.calls.requireSession, 1, "the operator check ran before the manager");
});

test("cancel forwards the session id and answers ok", async () => {
  const manager = fakeManager();
  const h = harness({ manager });

  assert.deepEqual(await h.cancel(h.event, { sessionId: " s1 " }), { ok: true });
  assert.deepEqual(manager.cancelCalls, ["s1"]);
  assert.equal(h.calls.requireSession, 1);
});

test("the channels bound their inputs and refuse unknown parameters", async () => {
  const manager = fakeManager();
  const h = harness({ manager });

  await assert.rejects(
    h.suggest(h.event, {}),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    h.suggest(h.event, { sessionId: "x".repeat(513) }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    h.suggest(h.event, { sessionId: "s1", sessionTitle: 42 }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    h.suggest(h.event, { sessionId: "s1", sessionTitle: "  " }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    h.suggest(h.event, { sessionId: "s1", sessionTitle: "标".repeat(201) }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    h.suggest(h.event, { sessionId: "s1", operatorId: "forged" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    h.cancel(h.event, { sessionId: "s1", sessionTitle: "客户甲" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  assert.equal(manager.suggestCalls.length, 0);
  assert.equal(manager.cancelCalls.length, 0);

  // The bounds are inclusive at their edges.
  await h.suggest(h.event, { sessionId: "x".repeat(512), sessionTitle: "标".repeat(200) });
  assert.equal(manager.suggestCalls.length, 1);
});
