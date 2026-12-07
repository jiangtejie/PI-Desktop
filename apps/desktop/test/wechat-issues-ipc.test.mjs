/**
 * Renderer-facing smart-issue channels.
 *
 * The renderer never supplies the account key, never selects a host method
 * beyond the five registered channels, and never reaches the engine-only
 * writes: Main derives the key from the live connection, restricts the
 * operator status channel to open / done / archived, and fails closed while
 * the engine is absent. These tests exercise the registered handlers with a
 * fake registrar, controller, host, and engine, then pin the source contract
 * that keeps the key inside Main.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { IPC } from "@pi-desktop/shared";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const CONNECTED = { configured: true, dataRoot: "C:\\wx\\account-a\\db_storage" };
const ACCOUNT_KEY = createHash("sha256")
  .update("C:/wx/account-a/db_storage")
  .digest("hex")
  .slice(0, 32);

const CHANNELS = [
  IPC.invoke.wechatIssuesList,
  IPC.invoke.wechatIssuesWatchList,
  IPC.invoke.wechatIssuesWatchSet,
  IPC.invoke.wechatIssuesSetStatus,
  IPC.invoke.wechatIssuesAnalyze,
];

function rejectsWithCode(promise, code) {
  return assert.rejects(promise, (error) => {
    assert.equal(error.errorCode, code);
    return true;
  });
}

async function withRegistered(overrides, run) {
  const server = await createServer({ root: ROOT, configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { registerWechatIssuesIpc } = await server.ssrLoadModule("/electron/main/ipc/wechat-issues-ipc.ts");
    const handlers = new Map();
    const calls = [];
    const engineCalls = [];
    const mainWindow = { isDestroyed: () => false, webContents: { id: 1 } };
    const trustedEvent = { sender: mainWindow.webContents };
    let senderTrusted = true;
    const registrar = {
      ipcMain: {},
      handle(channel, handler) {
        handlers.set(channel, handler);
      },
      handleWithEvent(channel, handler) {
        handlers.set(channel, handler);
      },
      assertMainWindowSender(event) {
        if (!senderTrusted || event?.sender !== mainWindow.webContents) {
          throw Object.assign(new Error("renderer is not the main window"), {
            errorCode: "PERMISSION_DENIED",
          });
        }
      },
    };
    const controller = {
      status: async () => ("status" in overrides ? overrides.status : CONNECTED),
    };
    const host = {
      call: async (method, params) => {
        calls.push({ method, params });
        return { method, params };
      },
    };
    const engine = {
      analyzeNow: async (sessionId, sessionTitle) => {
        engineCalls.push({ sessionId, sessionTitle });
        return { analyzed: true };
      },
    };
    registerWechatIssuesIpc({
      registrar,
      getMainWindow: () => mainWindow,
      controller,
      getHost: () => ("host" in overrides ? overrides.host : host),
      getEngine: () => ("engine" in overrides ? overrides.engine : engine),
    });
    await run({
      handlers,
      calls,
      engineCalls,
      trustedEvent,
      setSenderTrusted: (value) => {
        senderTrusted = value;
      },
    });
  } finally {
    await server.close();
  }
}

test("the five issue channels are registered and reject an untrusted sender", async () => {
  await withRegistered({}, async ({ handlers, calls, engineCalls, trustedEvent, setSenderTrusted }) => {
    for (const channel of CHANNELS) {
      assert.equal(typeof handlers.get(channel), "function", channel);
    }
    setSenderTrusted(false);
    for (const channel of CHANNELS) {
      await rejectsWithCode(handlers.get(channel)(trustedEvent, {}), "PERMISSION_DENIED");
    }
    assert.equal(calls.length, 0, "no host call may run for an untrusted sender");
    assert.equal(engineCalls.length, 0);
  });
});

test("list derives the account key in Main and forwards only the query", async () => {
  await withRegistered({}, async ({ handlers, calls, trustedEvent }) => {
    await handlers.get(IPC.invoke.wechatIssuesList)(trustedEvent, {
      sessionId: "s1",
      statuses: ["open", "done"],
      limit: 50,
      includeEvidence: false,
    });
    assert.deepEqual(calls, [
      {
        method: "wechat.issues.list",
        params: { accountKey: ACCOUNT_KEY, sessionId: "s1", statuses: ["open", "done"], limit: 50, includeEvidence: false },
      },
    ]);
    calls.length = 0;
    await handlers.get(IPC.invoke.wechatIssuesList)(trustedEvent);
    assert.deepEqual(calls, [{ method: "wechat.issues.list", params: { accountKey: ACCOUNT_KEY } }]);
  });
});

test("a renderer-supplied account key is rejected, never forwarded", async () => {
  await withRegistered({}, async ({ handlers, calls, trustedEvent }) => {
    for (const channel of [IPC.invoke.wechatIssuesList, IPC.invoke.wechatIssuesWatchList, IPC.invoke.wechatIssuesAnalyze]) {
      await rejectsWithCode(
        handlers.get(channel)(trustedEvent, { accountKey: "spoof", sessionId: "s1", sessionTitle: "Studio" }),
        "INVALID_PARAMS",
      );
    }
    await rejectsWithCode(
      handlers.get(IPC.invoke.wechatIssuesWatchSet)(trustedEvent, {
        accountKey: "spoof",
        sessionId: "s1",
        sessionTitle: "Studio",
        watched: true,
      }),
      "INVALID_PARAMS",
    );
    assert.equal(calls.length, 0, "the host must not see a renderer-selected scope");
  });
});

test("every channel fails closed while no account is configured", async () => {
  for (const status of [{ configured: false, dataRoot: "C:/wx/account-a/db_storage" }, { configured: true }]) {
    await withRegistered({ status }, async ({ handlers, calls, engineCalls, trustedEvent }) => {
      const payloads = {
        [IPC.invoke.wechatIssuesList]: {},
        [IPC.invoke.wechatIssuesWatchList]: undefined,
        [IPC.invoke.wechatIssuesWatchSet]: { sessionId: "s1", sessionTitle: "Studio", watched: true },
        [IPC.invoke.wechatIssuesSetStatus]: { issueId: "i1", status: "done" },
        [IPC.invoke.wechatIssuesAnalyze]: { sessionId: "s1", sessionTitle: "Studio" },
      };
      for (const channel of CHANNELS) {
        await rejectsWithCode(handlers.get(channel)(trustedEvent, payloads[channel]), "WECHAT_NOT_CONNECTED");
      }
      assert.equal(calls.length, 0);
      assert.equal(engineCalls.length, 0);
    });
  }
});

test("an unavailable host fails the read and write channels closed", async () => {
  await withRegistered({ host: null }, async ({ handlers, calls, trustedEvent }) => {
    const payloads = {
      [IPC.invoke.wechatIssuesList]: {},
      [IPC.invoke.wechatIssuesWatchList]: undefined,
      [IPC.invoke.wechatIssuesWatchSet]: { sessionId: "s1", sessionTitle: "Studio", watched: true },
      [IPC.invoke.wechatIssuesSetStatus]: { issueId: "i1", status: "done" },
    };
    for (const channel of Object.keys(payloads)) {
      await rejectsWithCode(handlers.get(channel)(trustedEvent, payloads[channel]), "WECHAT_RESTARTING");
    }
    assert.equal(calls.length, 0);
  });
});

test("watch channels proxy the list and the set with the derived key", async () => {
  await withRegistered({}, async ({ handlers, calls, trustedEvent }) => {
    await handlers.get(IPC.invoke.wechatIssuesWatchList)(trustedEvent);
    await handlers.get(IPC.invoke.wechatIssuesWatchSet)(trustedEvent, {
      sessionId: "s1",
      sessionTitle: "Studio",
      watched: true,
    });
    assert.deepEqual(calls, [
      { method: "wechat.issues.watch.list", params: { accountKey: ACCOUNT_KEY } },
      {
        method: "wechat.issues.watch.set",
        params: { accountKey: ACCOUNT_KEY, sessionId: "s1", sessionTitle: "Studio", watched: true },
      },
    ]);
    await rejectsWithCode(
      handlers.get(IPC.invoke.wechatIssuesWatchSet)(trustedEvent, { sessionId: "s1", sessionTitle: "  ", watched: true }),
      "INVALID_PARAMS",
    );
    await rejectsWithCode(
      handlers.get(IPC.invoke.wechatIssuesWatchSet)(trustedEvent, { sessionId: "s1", sessionTitle: "Studio" }),
      "INVALID_PARAMS",
    );
    assert.equal(calls.length, 2, "invalid watch writes never reach the host");
  });
});

test("setStatus accepts operator transitions only", async () => {
  await withRegistered({}, async ({ handlers, calls, trustedEvent }) => {
    const handler = handlers.get(IPC.invoke.wechatIssuesSetStatus);
    for (const status of ["open", "done", "archived"]) {
      calls.length = 0;
      await handler(trustedEvent, { issueId: "i1", status });
      assert.deepEqual(calls, [
        { method: "wechat.issues.setStatus", params: { accountKey: ACCOUNT_KEY, issueId: "i1", status } },
      ]);
    }
    calls.length = 0;
    const rejected = [
      { issueId: "i1", status: "stalled" },
      { issueId: "i1", status: "done", autoDone: true },
      { issueId: "i1", status: "done", followUp: true },
      { issueId: "i1", status: "done", followUpAt: 1_796_000_100_000 },
      // The engine settle precondition stays on the Main-to-host path.
      { issueId: "i1", status: "done", expectedStatus: "open" },
      { issueId: "i1", status: "done", accountKey: "spoof" },
      { issueId: "  ", status: "done" },
      { status: "done" },
      "not-an-object",
    ];
    for (const payload of rejected) {
      await rejectsWithCode(handler(trustedEvent, payload), "INVALID_PARAMS");
    }
    assert.equal(calls.length, 0, "a renderer write is validated before the host sees it");
  });
});

test("analyze requires a connected account and fails closed without the engine", async () => {
  await withRegistered({ engine: null }, async ({ handlers, calls, engineCalls, trustedEvent }) => {
    await rejectsWithCode(
      handlers.get(IPC.invoke.wechatIssuesAnalyze)(trustedEvent, { sessionId: "s1", sessionTitle: "Studio" }),
      "WECHAT_RESTARTING",
    );
    assert.equal(calls.length, 0);
    assert.equal(engineCalls.length, 0);
  });
  await withRegistered({}, async ({ handlers, calls, engineCalls, trustedEvent }) => {
    const result = await handlers.get(IPC.invoke.wechatIssuesAnalyze)(trustedEvent, {
      sessionId: "s1",
      sessionTitle: "Studio",
    });
    assert.deepEqual(result, { analyzed: true });
    assert.deepEqual(engineCalls, [{ sessionId: "s1", sessionTitle: "Studio" }]);
    assert.equal(calls.length, 0, "analyze is engine-only, not a host proxy");
    await rejectsWithCode(
      handlers.get(IPC.invoke.wechatIssuesAnalyze)(trustedEvent, { sessionId: "s1" }),
      "INVALID_PARAMS",
    );
  });
});

test("the source keeps the account key and the method choice in Main", async () => {
  const source = await readFile(new URL("../electron/main/ipc/wechat-issues-ipc.ts", import.meta.url), "utf8");
  assert.match(source, /controller\.status\(\)/);
  assert.match(source, /wechatAccountKey\(status\)/);
  assert.match(source, /host\.call\("wechat\.issues\.list"/);
  assert.match(source, /host\.call\("wechat\.issues\.watch\.list"/);
  assert.match(source, /host\.call\("wechat\.issues\.watch\.set"/);
  assert.match(source, /host\.call\("wechat\.issues\.setStatus"/);
  assert.match(source, /assertMainWindowSender/);
  assert.match(source, /analyzeNow/);
  assert.doesNotMatch(source, /sessionId[^\n]*accountKey/, "the renderer never supplies the account key");
  assert.doesNotMatch(source, /\.\.\.\s*\(?\s*params\b/, "renderer params are never forwarded wholesale");
});

test("the engine's since helper rides the same long service timeout", async () => {
  const source = await readFile(new URL("../electron/main/wechat-service.ts", import.meta.url), "utf8");
  assert.match(
    source,
    /export function wechatMessagesSince\(params\?: unknown\): Promise<unknown> \{\s*return callWechatService\("messages\.since", params, 60000\);\s*\}/,
    "wechatMessagesSince mirrors wechatMessagesList: messages.since with a 60s timeout",
  );
});
