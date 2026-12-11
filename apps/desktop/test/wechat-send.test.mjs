/**
 * Guarded send core (Phase B1, default off): target uniqueness, post-send
 * verification, the service's single pre-paste retry, and the IPC gates
 * (enable flag, on-shift session, audit binding). No real UI automation runs.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { IPC, WECHAT_SEND_TEXT_MAX } from "@pi-desktop/shared";
import ts from "typescript";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const { checkSendTarget } = await import("../electron/main/wechat-send-target.ts");
const { verifySendOutcome, messageIdSet } = await import(
  "../electron/main/wechat-send-verify.ts"
);
const { createWechatSendService } = await import(
  "../electron/main/wechat-send-service.ts"
);
const { evaluateSendPolicy } = await import(
  "../electron/main/wechat-send-policy.ts"
);

function loadSendIpc() {
  const file = new URL("../electron/main/ipc/wechat-send-ipc.ts", import.meta.url);
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    fileName: file.pathname,
  });
  const module = { exports: {} };
  new Function("require", "exports", "module", outputText)(
    (id) => {
      if (id === "@pi-desktop/shared") return { IPC, WECHAT_SEND_TEXT_MAX };
      if (id === "node:crypto") return { createHash };
      if (id === "../wechat-send-policy") return { evaluateSendPolicy };
      throw new Error(`unexpected dependency: ${id}`);
    },
    module.exports,
    module,
  );
  return module.exports;
}

function sendHarness({ host, send }) {
  const handlers = new Map();
  const registrar = {
    handle: (channel, handler) => handlers.set(channel, handler),
    handleWithEvent: (channel, handler) => handlers.set(channel, handler),
    assertMainWindowSender: () => undefined,
  };
  const mainWindow = { isDestroyed: () => false, webContents: { id: 1 } };
  const { registerWechatSendIpc } = loadSendIpc();
  registerWechatSendIpc({
    registrar,
    getMainWindow: () => mainWindow,
    getHost: () => host,
    session: { requireSession: async () => ({ operatorId: "op1" }) },
    send,
  });
  return {
    handler: handlers.get(IPC.invoke.wechatSendMessage),
    event: { sender: mainWindow.webContents },
    payload: { sessionId: "s1", sessionTitle: "客户甲", text: "您好" },
  };
}

const session = (id, title) => ({ id, title, kind: "direct", unread: 0, lastMessageAt: 1 });
const msg = (id, text, isSend = true, createdAt = 2_000) => ({
  id, sessionId: "s1", sender: "me", kind: "text", text, createdAt, isSend,
});

test("target uniqueness rejects ambiguity and prefix collisions", () => {
  const sessions = [session("a", "王总"), session("b", "王总经理"), session("c", "客户群")];
  assert.deepEqual(checkSendTarget(sessions, "王总"), { ok: false, reason: "prefix_collision" });
  assert.deepEqual(
    checkSendTarget([session("a", "同一人"), session("b", "同一人")], "同一人"),
    { ok: false, reason: "ambiguous" },
  );
  assert.deepEqual(checkSendTarget(sessions, "不存在"), { ok: false, reason: "not_found" });
  assert.deepEqual(checkSendTarget([session("c", "客户群")], "客户群"), {
    ok: true, sessionId: "c",
  });
});

test("verification distinguishes verified, unverified, and missing", () => {
  const before = messageIdSet([msg("old", "hi", true, 1_000)]);
  const fresh = msg("new", "收到", true, 2_500);
  assert.equal(
    verifySendOutcome({ beforeIds: before, after: [msg("old", "hi", true, 1_000), fresh], text: "收到", notBefore: 2_000 }),
    "verified",
  );
  assert.equal(
    verifySendOutcome({ beforeIds: before, after: [msg("x", "别的", true, 2_500)], text: "收到", notBefore: 2_000 }),
    "unverified",
  );
  assert.equal(
    verifySendOutcome({ beforeIds: before, after: [msg("old", "hi", true, 1_000)], text: "收到", notBefore: 2_000 }),
    "missing",
  );
});

test("the service retries only pre-paste failures and verifies the send", async () => {
  const injectCalls = [];
  let after = [];
  const service = createWechatSendService({
    listSessions: async () => ({ sessions: [session("s1", "客户甲")] }),
    listMessages: async () => ({ messages: after }),
    inject: async (input) => {
      injectCalls.push(input);
      if (injectCalls.length === 1) {
        return { ok: false, phase: "window", error: "no_wechat_window" };
      }
      after = [msg("new", "您好", true, 2_000)];
      return { ok: true, phase: "sent", header: "客户甲" };
    },
    now: (() => { let t = 1_000; return () => (t += 100); })(),
    sleep: async () => {},
    verifyTimeoutMs: 500,
  });
  const result = await service.send({
    sessionId: "s1",
    sessionTitle: "客户甲",
    text: "您好",
  });
  assert.equal(injectCalls.length, 2, "one retry after a pre-paste failure");
  assert.equal(result.status, "verified");
  assert.equal(result.phase, "sent");
});

test("the IPC channel enforces the flag, the shift, and the audit binding", async () => {
  const { registerWechatSendIpc } = loadSendIpc();

  const audits = [];
  let sendCalls = 0;
  let enabled = false;
  let paused = false;
  const host = {
    call: async (method, params) => {
      if (method === "settings.get") return { wechatSendEnabled: enabled, wechatSendPaused: paused };
      if (method === "wechat.audit.append") { audits.push(params); return { id: 1 }; }
      if (method === "wechat.audit.list") return { rows: [] };
      throw new Error(`unexpected host call ${method}`);
    },
  };
  const handlers = new Map();
  const registrar = {
    handle: (channel, handler) => handlers.set(channel, handler),
    handleWithEvent: (channel, handler) => handlers.set(channel, handler),
    assertMainWindowSender: () => undefined,
  };
  const mainWindow = { isDestroyed: () => false, webContents: { id: 1 } };
  registerWechatSendIpc({
    registrar,
    getMainWindow: () => mainWindow,
    getHost: () => host,
    session: { requireSession: async () => ({ operatorId: "op1" }) },
    send: async () => { sendCalls += 1; return { status: "verified", phase: "sent" }; },
  });
  const handler = handlers.get(IPC.invoke.wechatSendMessage);
  const event = { sender: mainWindow.webContents };
  const payload = { sessionId: "s1", sessionTitle: "客户甲", text: "您好" };

  await assert.rejects(handler(event, payload), (error) => error.errorCode === "WECHAT_SEND_DISABLED");
  assert.equal(sendCalls, 0);

  enabled = true;
  paused = true;
  await assert.rejects(handler(event, payload), (error) => error.errorCode === "WECHAT_SEND_PAUSED");
  paused = false;
  const result = await handler(event, payload);
  assert.equal(result.status, "verified");
  assert.equal(sendCalls, 1);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].kind, "send");
  assert.equal(audits[0].operatorId, "op1");
  assert.equal(audits[0].status, "verified");

  await assert.rejects(
    handler(event, { ...payload, text: "x".repeat(2_001) }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
});

test("a failed audit write is retried once before the verdict returns", async () => {
  let appendAttempts = 0;
  const host = {
    call: async (method) => {
      if (method === "settings.get") {
        return { wechatSendEnabled: true, wechatSendPaused: false };
      }
      if (method === "wechat.audit.list") return { rows: [] };
      if (method === "wechat.audit.append") {
        appendAttempts += 1;
        if (appendAttempts === 1) throw new Error("ledger busy");
        return { id: 1 };
      }
      throw new Error(`unexpected host call ${method}`);
    },
  };
  const { handler, event, payload } = sendHarness({
    host,
    send: async () => ({ status: "verified", phase: "sent" }),
  });

  const result = await handler(event, payload);

  assert.equal(result.status, "verified");
  assert.equal(result.auditFailed, undefined, "the retry wrote the row");
  assert.equal(appendAttempts, 2);
});

test("a persistent audit failure marks the result without failing the send", async () => {
  let appendAttempts = 0;
  const host = {
    call: async (method) => {
      if (method === "settings.get") {
        return { wechatSendEnabled: true, wechatSendPaused: false };
      }
      if (method === "wechat.audit.list") return { rows: [] };
      if (method === "wechat.audit.append") {
        appendAttempts += 1;
        throw new Error("ledger busy");
      }
      throw new Error(`unexpected host call ${method}`);
    },
  };
  const { handler, event, payload } = sendHarness({
    host,
    send: async () => ({ status: "verified", phase: "sent" }),
  });

  const result = await handler(event, payload);

  assert.equal(result.status, "verified", "the message was sent");
  assert.equal(result.auditFailed, true, "the missing ledger row is surfaced");
  assert.equal(appendAttempts, 2, "one retry, then the verdict stands");
});
