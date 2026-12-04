import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));

const { executeWechatTool } = await import("../electron/main/wechat-tools.ts");
const { createHostRuntime } = await import("../electron/main/runtime/host.ts");
const { createSessionCoordination } = await import(
  "../electron/main/runtime/session-coordination.ts"
);

const CONNECTED = async () => ({ state: "connected" });

function serviceCalls() {
  const calls = [];
  const callService = async (method, params) => {
    calls.push({ method, params });
    return { text: JSON.stringify({ sessions: [] }) };
  };
  return { calls, callService };
}

function errorContent(result) {
  assert.equal(result.content.length, 1, "a refusal is one text block");
  assert.equal(result.content[0].type, "text");
  return JSON.parse(result.content[0].text).error;
}

// ---------------------------------------------------------------------------
// Executor: service results become content blocks, failures become stable
// codes. The service edge is injected, exactly as the receiver injects the
// Task 9 controller gate and the data service in production.
// ---------------------------------------------------------------------------

test("maps an image thumbnail and text into content blocks", async () => {
  const text = JSON.stringify({ mediaId: "srv:1", delivered: "thumbnail" });
  const result = await executeWechatTool({
    toolName: "wechat_get_media",
    args: { mediaId: "srv:1" },
    ensureConnected: CONNECTED,
    callService: async () => ({
      text,
      image: { data: "abc", mimeType: "image/jpeg" },
    }),
  });
  assert.deepEqual(result.content, [
    { type: "text", text },
    { type: "image", data: "abc", mimeType: "image/jpeg" },
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.errorCode, undefined);
});

test("keeps metadata-only media as a single text block", async () => {
  const text = JSON.stringify({ mediaId: "srv:2", kind: "voice" });
  const result = await executeWechatTool({
    toolName: "wechat_get_media",
    args: { mediaId: "srv:2" },
    ensureConnected: CONNECTED,
    callService: async () => ({ text, image: { data: "", mimeType: "image/jpeg" } }),
  });
  assert.deepEqual(result.content, [{ type: "text", text }]);
  assert.equal(result.ok, true);
});

test("returns stable tool errors", async () => {
  const result = await executeWechatTool({
    toolName: "wechat_list_sessions",
    args: {},
    ensureConnected: CONNECTED,
    callService: async () => {
      throw Object.assign(new Error("no"), { code: "WECHAT_NOT_CONNECTED" });
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "WECHAT_NOT_CONNECTED");
  assert.equal(errorContent(result).code, "WECHAT_NOT_CONNECTED");
});

// The service has one fallback code of its own (`WECHAT_SERVICE_FAILED`); it is
// not part of the shared union, so it (and any future unmapped code) must not
// reach host-core or the model. A generic failure maps to the bridge's own
// stable `TOOL_FAILED`, and the raw service message never travels.
test("an unknown service code becomes TOOL_FAILED without the raw message", async () => {
  const result = await executeWechatTool({
    toolName: "wechat_get_messages",
    args: { sessionId: "session-1" },
    ensureConnected: CONNECTED,
    callService: async () => {
      throw Object.assign(new Error("do-not-leak"), { code: "WECHAT_SERVICE_FAILED" });
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TOOL_FAILED");
  assert.equal(errorContent(result).code, "TOOL_FAILED");
  assert.ok(
    !JSON.stringify(result.content).includes("do-not-leak"),
    "the raw service message must never reach the content",
  );
});

test("an empty service answer is a stable failure", async () => {
  const result = await executeWechatTool({
    toolName: "wechat_list_sessions",
    args: {},
    ensureConnected: CONNECTED,
    callService: async () => undefined,
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TOOL_FAILED");
});

test("an unknown tool is refused before the service is touched", async () => {
  const { calls, callService } = serviceCalls();
  const result = await executeWechatTool({
    toolName: "wechat_probe",
    args: {},
    ensureConnected: CONNECTED,
    callService,
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TOOL_NOT_FOUND");
  assert.equal(calls.length, 0);
});

test("required arguments are validated in Main", async () => {
  const { calls, callService } = serviceCalls();
  const cases = [
    { toolName: "wechat_get_messages", args: {} },
    { toolName: "wechat_get_messages", args: { sessionId: "   " } },
    { toolName: "wechat_get_media", args: {} },
    { toolName: "wechat_list_sessions", args: { limit: 0 } },
    { toolName: "wechat_list_sessions", args: { limit: 101 } },
    { toolName: "wechat_list_sessions", args: { limit: 10.5 } },
    { toolName: "wechat_get_messages", args: { sessionId: "session-1", limit: 51 } },
    { toolName: "wechat_list_sessions", args: "not-an-object" },
  ];
  for (const input of cases) {
    const result = await executeWechatTool({
      ...input,
      ensureConnected: CONNECTED,
      callService,
    });
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.equal(result.errorCode, "INVALID_ARGUMENT", JSON.stringify(input));
  }
  assert.equal(calls.length, 0, "invalid arguments never reach the service");
});

test("validated arguments are forwarded without unrelated keys", async () => {
  const { calls, callService } = serviceCalls();
  const result = await executeWechatTool({
    toolName: "wechat_get_messages",
    args: { sessionId: " session-1 ", limit: 5, extra: "ignored" },
    ensureConnected: CONNECTED,
    callService,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [
    { method: "tools.get_messages", params: { sessionId: "session-1", limit: 5 } },
  ]);
});

// A call must not reach the data service before the Task 9 controller says the
// account is connected: the controller owns the only lazy-start path.
test("the connection gate runs before the service and fails closed", async () => {
  const events = [];
  const result = await executeWechatTool({
    toolName: "wechat_list_sessions",
    args: {},
    ensureConnected: async () => {
      events.push("connect");
      return { state: "disconnected" };
    },
    callService: async () => {
      events.push("call");
      return { text: "{}" };
    },
  });
  assert.deepEqual(events, ["connect"], "the service must not run while disconnected");
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "WECHAT_NOT_CONNECTED");
});

test("a gate failure keeps its stable code", async () => {
  const result = await executeWechatTool({
    toolName: "wechat_list_sessions",
    args: {},
    ensureConnected: async () => ({ state: "error", errorCode: "WECHAT_KEY_INVALID" }),
    callService: async () => ({ text: "{}" }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "WECHAT_KEY_INVALID");
});

test("the connection gate runs exactly once before the service", async () => {
  const events = [];
  const result = await executeWechatTool({
    toolName: "wechat_list_sessions",
    args: {},
    ensureConnected: async () => {
      events.push("connect");
      return { state: "connected" };
    },
    callService: async () => {
      events.push("call");
      return { text: "{}" };
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(events, ["connect", "call"]);
});

// ---------------------------------------------------------------------------
// Receiver: `wechat.execute` crosses a language boundary. host-core writes the
// payload in Rust, Electron main reads it back by field name, and nothing
// type-checks the two against each other. A dropped field would throw inside
// the receiver and host-core would wait out its RPC timeout, so the field list
// is read from the Rust dispatch that emits it and the real receiver is driven
// with those fields.
// ---------------------------------------------------------------------------

const rustBridge = readFileSync(
  join(here, "..", "..", "..", "crates", "host-core", "src", "rpc", "desktop_bridge.rs"),
  "utf8",
);
const rustRpc = readFileSync(
  join(here, "..", "..", "..", "crates", "host-core", "src", "rpc", "mod.rs"),
  "utf8",
);

/**
 * Field names of the desktop dispatch payload, taken from the `json!({ ... })`
 * literal in the shared bridge. Brace matching ignores nesting; the payload
 * holds no braces inside strings or comments, so a depth count is enough.
 */
function desktopExecutePayloadFields(source) {
  const dispatch = source.indexOf("async fn execute_desktop_tool");
  assert.ok(dispatch >= 0, "the shared desktop dispatch bridge is gone");
  assert.ok(source.includes('"wechat.execute"'), "the wechat.execute method is gone");
  const emit = source.indexOf("emit_notification(", dispatch);
  assert.ok(emit >= 0, "the dispatch no longer emits its notification");
  const literal = source.indexOf("json!({", emit);
  assert.ok(literal >= 0, "the desktop payload literal is gone");
  const open = source.indexOf("{", literal);
  let depth = 0;
  let end = -1;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  assert.ok(end > open, "the desktop payload literal is unbalanced");
  return [...source.slice(open + 1, end).matchAll(/^\s*"([A-Za-z][A-Za-z0-9]*)":/gm)].map(
    (match) => match[1],
  );
}

const FIELDS = desktopExecutePayloadFields(rustBridge);

const SESSION_ID = "session-1";
const TURN_ID = "turn-1";
const TOOL_NAME = "wechat_list_sessions";

const VALUE_BY_FIELD = {
  executionId: "exec-1",
  sessionId: SESSION_ID,
  turnId: TURN_ID,
  toolCallId: "call-1",
  toolName: TOOL_NAME,
  args: { limit: 10 },
  mode: "agent",
  planSafeActions: [],
};

function fixture({ activeTurn, gate = "connected" } = {}) {
  const calls = [];
  const serviceCalls = [];
  const events = [];
  let notification = null;

  const activeTurns = new Map();
  if (activeTurn !== undefined) activeTurns.set(SESSION_ID, activeTurn);
  const coordination = createSessionCoordination({
    activeTurns,
    getMainWindow: () => null,
    getViewingSessionId: () => null,
  });

  const host = {
    onNotification: (handler) => {
      notification = handler;
    },
    onExit() {},
    async call(method, params) {
      calls.push({ method, params });
      return {};
    },
  };

  const wechatTools = {
    execute: (input) =>
      executeWechatTool({
        ...input,
        ensureConnected: async () => {
          events.push("connect");
          return gate === "connected" ? { state: "connected" } : { state: "disconnected" };
        },
        callService: async (method, params) => {
          events.push("call");
          serviceCalls.push({ method, params });
          return { text: JSON.stringify({ sessions: [] }) };
        },
      }),
  };

  const runtime = createHostRuntime({
    runtimeState: { host, sidecar: null, agentHostBridge: null },
    dataDir: "/tmp/pi-desktop-test",
    logger: { app() {}, child: () => ({ app() {} }), flushChild() {} },
    persistenceOutbox: { size: () => 0, flush: async () => undefined },
    activeToolCalls: new Map(),
    activeToolCallKey: (sessionId, toolCallId) => `${sessionId}:${toolCallId}`,
    sessionProjects: new Map(),
    plugins: { getTools: () => [], drainToasts: () => [] },
    userMcp: { callTool: async () => null },
    pluginActiveInProject: () => true,
    sendToRenderer() {},
    settleModeReturn: async () => false,
    emitAgentEvent() {},
    togglePluginLauncher: async () => undefined,
    finishTurn: async () => undefined,
    isTurnDispatchable: coordination.isTurnDispatchable,
    finishApprovedExecution: async () => undefined,
    activeTurns,
    approvedExecutionIdsBySession: new Map(),
    claimedExecutionSessions: new Map(),
    importLegacyScheduled: async () => undefined,
    superviseRestart: async () => undefined,
    isQuitting: () => false,
    ensureSystemProxyRelay: async () => "socks5://system-auto:test@127.0.0.1:1",
    wechatTools,
  });
  runtime.wireHost(host);

  return {
    calls,
    serviceCalls,
    events,
    notify: (method, params) => notification(method, params),
  };
}

function fullPayload() {
  return Object.fromEntries(FIELDS.map((field) => [field, VALUE_BY_FIELD[field]]));
}

function payloadWithout(missing) {
  return Object.fromEntries(
    FIELDS.filter((field) => field !== missing).map((field) => [field, VALUE_BY_FIELD[field]]),
  );
}

async function dispatch(f, payload) {
  f.notify("wechat.execute", payload);
  await setImmediate();
  await setImmediate();
  return f.calls.filter((call) => call.method === "wechat.resolveExecution");
}

function assertRefused(resolved, expectedExecutionId) {
  assert.equal(resolved.length, 1, "host-core must be answered exactly once");
  assert.equal(resolved[0].params.ok, false, "the call must be refused");
  assert.equal(resolved[0].params.errorCode, "TOOL_TURN_CANCELLED");
  assert.equal(resolved[0].params.executionId, expectedExecutionId);
}

test("the host-core notification carries every field the receiver reads", () => {
  for (const field of ["executionId", "sessionId", "turnId", "toolCallId", "toolName", "args"]) {
    assert.ok(FIELDS.includes(field), `wechat.execute no longer sends ${field}`);
  }
  assert.match(
    rustRpc,
    /"wechat\.resolveExecution"/,
    "host-core no longer answers wechat.resolveExecution",
  );
});

test("the live turn's payload runs the WeChat tool and is answered", async () => {
  const f = fixture({ activeTurn: TURN_ID });
  const payload = fullPayload();

  const resolved = await dispatch(f, payload);

  assert.equal(resolved.length, 1, "host-core must be answered exactly once");
  assert.equal(
    resolved[0].params.ok,
    true,
    `the tool must run: ${JSON.stringify(resolved[0].params)}`,
  );
  assert.equal(resolved[0].params.executionId, payload.executionId);
  assert.deepEqual(resolved[0].params.content, [
    { type: "text", text: JSON.stringify({ sessions: [] }) },
  ]);

  assert.deepEqual(f.events, ["connect", "call"], "the gate must run before the service");
  assert.deepEqual(f.serviceCalls, [
    { method: "tools.list_sessions", params: payload.args },
  ]);
});

// A turn that no longer owns the session was already settled, so nothing may
// start work on its behalf. The refusal is answered on the original execution
// id, otherwise host-core waits out its RPC timeout.
test("a payload naming a turn that no longer owns the session is refused", async () => {
  const f = fixture({ activeTurn: "turn-elsewhere" });
  const payload = fullPayload();

  assertRefused(await dispatch(f, payload), payload.executionId);
  assert.equal(f.serviceCalls.length, 0, "a settled turn must not touch the service");
  assert.equal(f.events.length, 0, "a settled turn must not even start the connection gate");
});

test("a payload for a turn that already ended is refused", async () => {
  const f = fixture();
  const payload = fullPayload();

  assertRefused(await dispatch(f, payload), payload.executionId);
  assert.equal(f.serviceCalls.length, 0);
});

test("a payload without a turn identity is refused rather than executed", async () => {
  const f = fixture({ activeTurn: TURN_ID });
  const payload = payloadWithout("turnId");

  assertRefused(await dispatch(f, payload), payload.executionId);
  assert.equal(f.serviceCalls.length, 0);
});

test("a payload without a session identity is refused on the same grounds", async () => {
  const f = fixture({ activeTurn: TURN_ID });
  const payload = payloadWithout("sessionId");

  assertRefused(await dispatch(f, payload), payload.executionId);
  assert.equal(f.serviceCalls.length, 0);
});

test("a disconnect while the turn is live is answered with the stable code", async () => {
  const f = fixture({ activeTurn: TURN_ID, gate: "disconnected" });
  const payload = fullPayload();

  const resolved = await dispatch(f, payload);

  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].params.ok, false);
  assert.equal(resolved[0].params.errorCode, "WECHAT_NOT_CONNECTED");
  assert.equal(f.serviceCalls.length, 0);
});
