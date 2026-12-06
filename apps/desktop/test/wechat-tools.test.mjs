/**
 * Electron-main executor for the native WeChat tool family (ADR 0349).
 *
 * `executeWechatTool` is the only place an approved call becomes a WeChat data
 * service request, so these tests pin the second validation boundary: every
 * declared tool maps onto its exact service method, only declared fields are
 * forwarded, and a caller that skipped the sidecar schema still cannot reach
 * the service with a missing, blank, or overlong query or an out-of-range
 * window. The service edge and the connection gate are injected, exactly as
 * the composition root injects them in production; synthetic data only.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));

const { executeWechatTool } = await import("../electron/main/wechat-tools.ts");

const CONNECTED = async () => ({ state: "connected" });

/** Records every service call; answers the `{ text }` envelope the service returns. */
function service() {
  const calls = [];
  return {
    calls,
    callService: async (method, params) => {
      calls.push({ method, params });
      return { text: JSON.stringify({ ok: true }) };
    },
  };
}

function run(callService, toolName, args) {
  return executeWechatTool({ toolName, args, ensureConnected: CONNECTED, callService });
}

function errorContent(result) {
  assert.equal(result.content.length, 1, "a refusal is one text block");
  assert.equal(result.content[0].type, "text");
  return JSON.parse(result.content[0].text).error;
}

// ---------------------------------------------------------------------------
// Method map: five declared tools, five service methods, no shared fallback.
// Unrelated keys are dropped, never forwarded.
// ---------------------------------------------------------------------------

test("each declared tool maps to its own service method", async () => {
  const cases = [
    {
      toolName: "wechat_list_sessions",
      args: { limit: 10, query: "ignored", extra: "ignored" },
      call: { method: "tools.list_sessions", params: { limit: 10 } },
    },
    {
      toolName: "wechat_get_messages",
      args: { sessionId: " session-1 ", limit: 5, extra: "ignored" },
      call: { method: "tools.get_messages", params: { sessionId: "session-1", limit: 5 } },
    },
    {
      toolName: "wechat_list_contacts",
      args: { query: " wang ", limit: 5, sessionId: "ignored", extra: "ignored" },
      call: { method: "tools.list_contacts", params: { query: "wang", limit: 5 } },
    },
    {
      toolName: "wechat_search_messages",
      args: { query: " invoice ", limit: 3, sessionId: "ignored", extra: "ignored" },
      call: { method: "tools.search_messages", params: { query: "invoice", limit: 3 } },
    },
    {
      toolName: "wechat_get_media",
      args: { mediaId: " srv:1 ", extra: "ignored" },
      call: { method: "tools.get_media", params: { mediaId: "srv:1" } },
    },
  ];
  for (const { toolName, args, call } of cases) {
    const { calls, callService } = service();
    const result = await run(callService, toolName, args);
    assert.equal(result.ok, true, toolName);
    assert.deepEqual(calls, [call], toolName);
  }
});

// ---------------------------------------------------------------------------
// Contacts: the query is optional (blank means "all contacts"); the window is
// 1..50. Anything else is refused before the service is touched.
// ---------------------------------------------------------------------------

test("contact arguments are forwarded within the declared bounds", async () => {
  const cases = [
    { args: {}, params: {} },
    { args: { query: "" }, params: {} },
    { args: { query: "   " }, params: {} },
    { args: { query: "  wang  " }, params: { query: "wang" } },
    { args: { limit: 1 }, params: { limit: 1 } },
    { args: { limit: 50 }, params: { limit: 50 } },
    {
      args: { query: "q".repeat(200), limit: 2 },
      params: { query: "q".repeat(200), limit: 2 },
    },
  ];
  for (const { args, params } of cases) {
    const { calls, callService } = service();
    const result = await run(callService, "wechat_list_contacts", args);
    assert.equal(result.ok, true, JSON.stringify(args));
    assert.deepEqual(
      calls,
      [{ method: "tools.list_contacts", params }],
      JSON.stringify(args),
    );
  }
});

test("invalid contact arguments are refused before the service", async () => {
  const { calls, callService } = service();
  const rejected = [
    { query: "q".repeat(201) },
    { query: 7 },
    { query: true },
    { limit: 0 },
    { limit: 51 },
    { limit: 10.5 },
    { limit: "5" },
    { query: "wang", limit: 0 },
    "not-an-object",
  ];
  for (const args of rejected) {
    const result = await run(callService, "wechat_list_contacts", args);
    assert.equal(result.ok, false, JSON.stringify(args));
    assert.equal(result.errorCode, "INVALID_ARGUMENT", JSON.stringify(args));
  }
  assert.equal(calls.length, 0, "invalid arguments never reach the service");
});

// ---------------------------------------------------------------------------
// Message search: the query is required and trimmed; the window is 1..20.
// ---------------------------------------------------------------------------

test("message-search arguments are forwarded within the declared bounds", async () => {
  const cases = [
    { args: { query: "  invoice  " }, params: { query: "invoice" } },
    { args: { query: "invoice", limit: 1 }, params: { query: "invoice", limit: 1 } },
    { args: { query: "invoice", limit: 20 }, params: { query: "invoice", limit: 20 } },
    {
      args: { query: "q".repeat(200), limit: 5 },
      params: { query: "q".repeat(200), limit: 5 },
    },
  ];
  for (const { args, params } of cases) {
    const { calls, callService } = service();
    const result = await run(callService, "wechat_search_messages", args);
    assert.equal(result.ok, true, JSON.stringify(args));
    assert.deepEqual(
      calls,
      [{ method: "tools.search_messages", params }],
      JSON.stringify(args),
    );
  }
});

test("invalid message-search arguments are refused before the service", async () => {
  const { calls, callService } = service();
  const rejected = [
    {},
    { query: "" },
    { query: "   " },
    { query: 7 },
    { query: "q".repeat(201) },
    { query: "invoice", limit: 0 },
    { query: "invoice", limit: 21 },
    { query: "invoice", limit: 2.5 },
    { query: "invoice", limit: "5" },
    { query: "invoice", sessionId: "ignored", limit: 21 },
    "not-an-object",
  ];
  for (const args of rejected) {
    const result = await run(callService, "wechat_search_messages", args);
    assert.equal(result.ok, false, JSON.stringify(args));
    assert.equal(result.errorCode, "INVALID_ARGUMENT", JSON.stringify(args));
  }
  assert.equal(calls.length, 0, "invalid arguments never reach the service");
});

// ---------------------------------------------------------------------------
// Stable failure mapping. `WECHAT_INDEX_NOT_READY` is a declared code, so it
// reaches host-core unchanged with a short model-facing hint; the service's own
// fallback and any future code still collapse to `TOOL_FAILED`.
// ---------------------------------------------------------------------------

test("WECHAT_INDEX_NOT_READY passes through with its model-facing hint", async () => {
  const result = await run(
    async () => {
      throw Object.assign(new Error("do-not-leak: message/message_fts.db"), {
        code: "WECHAT_INDEX_NOT_READY",
      });
    },
    "wechat_search_messages",
    { query: "invoice" },
  );
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "WECHAT_INDEX_NOT_READY");
  const error = errorContent(result);
  assert.equal(error.code, "WECHAT_INDEX_NOT_READY");
  assert.equal(error.message, "The WeChat message search index is unavailable.");
  assert.ok(
    !JSON.stringify(result.content).includes("do-not-leak"),
    "the raw service message must never reach the content",
  );
});

test("an unknown message-search service code still becomes TOOL_FAILED", async () => {
  const result = await run(
    async () => {
      throw Object.assign(new Error("do-not-leak"), { code: "WECHAT_SERVICE_FAILED" });
    },
    "wechat_search_messages",
    { query: "invoice" },
  );
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TOOL_FAILED");
  assert.equal(errorContent(result).code, "TOOL_FAILED");
  assert.ok(!JSON.stringify(result.content).includes("do-not-leak"));
});

// ---------------------------------------------------------------------------
// Pre-existing tools keep their behavior: same map, same windows, same
// required identities.
// ---------------------------------------------------------------------------

test("the pre-existing tools keep their argument bounds", async () => {
  const { calls, callService } = service();
  const rejected = [
    { toolName: "wechat_list_sessions", args: { limit: 0 } },
    { toolName: "wechat_list_sessions", args: { limit: 101 } },
    { toolName: "wechat_get_messages", args: {} },
    { toolName: "wechat_get_messages", args: { sessionId: "  " } },
    { toolName: "wechat_get_messages", args: { sessionId: "session-1", limit: 51 } },
    { toolName: "wechat_get_media", args: {} },
    { toolName: "wechat_get_media", args: { mediaId: "  " } },
  ];
  for (const input of rejected) {
    const result = await run(callService, input.toolName, input.args);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.equal(result.errorCode, "INVALID_ARGUMENT", JSON.stringify(input));
  }
  assert.equal(calls.length, 0, "invalid arguments never reach the service");
});

test("an unknown tool is still refused before the service", async () => {
  const { calls, callService } = service();
  // Inherited Object.prototype names are not declared tools either.
  for (const toolName of ["wechat_probe", "constructor", "toString", "__proto__"]) {
    const result = await run(callService, toolName, {});
    assert.equal(result.ok, false, toolName);
    assert.equal(result.errorCode, "TOOL_NOT_FOUND", toolName);
  }
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------------------
// Gate and protocol edges: a refused connection never reaches the service, and
// an empty service answer is a protocol failure, not an empty read.
// ---------------------------------------------------------------------------

test("a disconnected gate answers WECHAT_NOT_CONNECTED without the service", async () => {
  const { calls, callService } = service();
  const result = await executeWechatTool({
    toolName: "wechat_list_sessions",
    args: {},
    ensureConnected: async () => ({ state: "disconnected" }),
    callService,
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "WECHAT_NOT_CONNECTED");
  assert.equal(errorContent(result).code, "WECHAT_NOT_CONNECTED");
  assert.equal(calls.length, 0, "a gate failure never reaches the service");
});

test("a null or undefined service answer becomes TOOL_FAILED", async () => {
  for (const answer of [null, undefined]) {
    const calls = [];
    const callService = async (method, params) => {
      calls.push({ method, params });
      return answer;
    };
    const result = await run(callService, "wechat_get_messages", { sessionId: "session-1" });
    assert.equal(result.ok, false, String(answer));
    assert.equal(result.errorCode, "TOOL_FAILED", String(answer));
    assert.equal(errorContent(result).code, "TOOL_FAILED", String(answer));
    assert.equal(calls.length, 1, "the service was asked before the protocol failure");
  }
});
