import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createHandler } from "./handler.cjs";

const require = createRequire(import.meta.url);
const { formatMessageContent } = require("../vendor/wx-decode/dist/watch.js");

const KEY_HEX = "0123456789abcdef".repeat(4);
const DATA_ROOT = "/tmp/wechat-account";
const TOOL_TEXT_CAP_BYTES = 64 * 1024;
const TOOL_TITLE_MAX = 200;
const TOOL_MESSAGE_TEXT_MAX = 2000;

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

test("health reports the wechat-data service identity", async () => {
  const handler = createHandler();
  const idle = await handler.handle({ method: "health", params: {} });
  assert.equal(idle.ok, true);
  assert.equal(idle.data.service, "wechat-data");
  assert.equal(idle.data.mode, "none");
  assert.equal(idle.data.configured, false);

  await handler.handle({ method: "connection.connect", params: { fixture: true } });
  const fixture = await handler.handle({ method: "health", params: {} });
  assert.equal(fixture.data.service, "wechat-data");
  assert.equal(fixture.data.mode, "fixture");
  assert.equal(fixture.data.sessions, 3);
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

function sessionsPreflight() {
  return {
    layer: "db-keys",
    matched: 2,
    total: 2,
    missing: [],
    invalid: [],
    skipped: [],
    required: { session: true, contact: true, message: false },
    ok: true,
    partial: false,
  };
}

function sessionRow(index, { id, title } = {}) {
  return {
    会话: id ?? `session-${index}`,
    显示名: title ?? `Session ${index}`,
    sessionType: "private",
    未读: 0,
    最后时间: 1_796_000_000 + index,
  };
}

/** Real-shaped adapter for `sessions.list`: raw dbExplorer rows plus coverage. */
async function connectedSessionHandler(rows) {
  const calls = { listSessions: [] };
  const { instance } = fakeReal({
    preflight: sessionsPreflight,
    async listSessions(limit) {
      calls.listSessions.push(limit);
      return rows.slice(0, limit);
    },
  });
  const handler = createHandler({ realFactory: () => instance });
  const connected = await handler.handle({
    method: "connection.connect",
    params: connectionPayload(),
  });
  assert.equal(connected.ok, true, JSON.stringify(connected));
  return { handler, calls };
}

test("lists the latest sessions with the requested limit when no query is given", async () => {
  const rows = [sessionRow(0), sessionRow(1), sessionRow(2)];
  const { handler, calls } = await connectedSessionHandler(rows);
  const page = await handler.handle({ method: "sessions.list", params: { limit: 2 } });
  assert.equal(page.ok, true, JSON.stringify(page));
  assert.deepEqual(calls.listSessions, [2]);
  assert.deepEqual(
    page.data.sessions.map((session) => session.id),
    ["session-0", "session-1"],
  );
  assert.deepEqual(page.data.sessions[0], {
    id: "session-0",
    title: "Session 0",
    kind: "direct",
    unread: 0,
    lastMessageAt: 1_796_000_000_000,
  });
  assert.deepEqual(page.data.coverage, sessionsPreflight());
  assert.equal(page.data.nextCursor, null);

  const fallback = await handler.handle({ method: "sessions.list", params: {} });
  assert.deepEqual(calls.listSessions, [2, 10]);
  assert.equal(fallback.data.sessions.length, 3);

  const blank = await handler.handle({
    method: "sessions.list",
    params: { limit: 2, query: "   " },
  });
  assert.deepEqual(calls.listSessions, [2, 10, 2]);
  assert.equal(blank.data.sessions.length, 2);
});

test("sessions.list carries the reader's preview and sender only when present", async () => {
  const rows = [
    {
      会话: "group-1",
      显示名: "Studio",
      sessionType: "group",
      未读: 2,
      最后时间: 1_796_000_300,
      摘要: "  See you at six.  ",
      最后发送者: "Li Wei",
    },
    {
      会话: "direct-1",
      显示名: "Chen",
      sessionType: "private",
      未读: 0,
      最后时间: 1_796_000_200,
      摘要: "   ",
      最后发送者: "",
    },
    {
      会话: "long-1",
      显示名: "Long",
      sessionType: "official",
      未读: 0,
      最后时间: 1_796_000_100,
      摘要: "x".repeat(400),
      最后发送者: "y".repeat(400),
    },
  ];
  const { handler } = await connectedSessionHandler(rows);
  const page = await handler.handle({ method: "sessions.list", params: { limit: 3 } });
  assert.equal(page.ok, true, JSON.stringify(page));
  const [group, direct, long] = page.data.sessions;
  assert.equal(group.lastMessagePreview, "See you at six.");
  assert.equal(group.lastSender, "Li Wei");
  assert.equal("lastMessagePreview" in direct, false, "a blank summary stays absent");
  assert.equal("lastSender" in direct, false, "a blank sender stays absent");
  assert.equal(long.lastMessagePreview.length, 120, "the preview is bounded");
  assert.equal(long.lastSender.length, TOOL_TITLE_MAX, "the sender is bounded");
});


test("filters sessions by title or id case-insensitively", async () => {
  const rows = [
    { 会话: "GROUP-SALES", 显示名: "产品交流群", sessionType: "group", 未读: 3, 最后时间: 1_796_000_300 },
    { 会话: "wm-abc123", 显示名: "Wang Lei", sessionType: "private", 未读: 1, 最后时间: 1_796_000_200 },
    { 会话: "official-notice", 显示名: "公众号通知", sessionType: "official", 未读: 0, 最后时间: 1_796_000_100 },
  ];
  const { handler, calls } = await connectedSessionHandler(rows);
  const byTitle = await handler.handle({
    method: "sessions.list",
    params: { query: "  WANG  " },
  });
  assert.equal(byTitle.ok, true, JSON.stringify(byTitle));
  assert.deepEqual(
    byTitle.data.sessions.map((session) => session.id),
    ["wm-abc123"],
  );
  assert.deepEqual(byTitle.data.coverage, sessionsPreflight());

  const byId = await handler.handle({ method: "sessions.list", params: { query: "group" } });
  assert.deepEqual(
    byId.data.sessions.map((session) => session.id),
    ["GROUP-SALES"],
  );

  const byChineseTitle = await handler.handle({
    method: "sessions.list",
    params: { query: "公众号" },
  });
  assert.deepEqual(
    byChineseTitle.data.sessions.map((session) => session.id),
    ["official-notice"],
  );

  assert.deepEqual(calls.listSessions, [500, 500, 500]);
});

test("scans at most 500 sessions and filters before applying the limit", async () => {
  const rows = Array.from({ length: 600 }, (_, index) =>
    sessionRow(index, index === 3 || index === 7 ? { title: "needle team" } : undefined),
  );
  rows[550] = sessionRow(550, { title: "needle far away" });
  const { handler, calls } = await connectedSessionHandler(rows);

  const first = await handler.handle({
    method: "sessions.list",
    params: { query: "needle", limit: 1 },
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(
    first.data.sessions.map((session) => session.id),
    ["session-3"],
  );

  const beyondScan = await handler.handle({
    method: "sessions.list",
    params: { query: "far" },
  });
  assert.equal(beyondScan.ok, true, JSON.stringify(beyondScan));
  assert.deepEqual(beyondScan.data.sessions, []);
  assert.deepEqual(calls.listSessions, [500, 500]);
});

test("filters fixture sessions by title or id", async () => {
  const handler = createHandler();
  await handler.handle({ method: "connection.connect", params: { fixture: true } });
  const byTitle = await handler.handle({ method: "sessions.list", params: { query: "客户" } });
  assert.equal(byTitle.ok, true, JSON.stringify(byTitle));
  assert.deepEqual(byTitle.data, {
    sessions: [
      {
        id: "direct-customer-a",
        title: "客户 A",
        kind: "direct",
        unread: 1,
        lastMessageAt: 1_796_000_200_000,
      },
    ],
    nextCursor: null,
  });

  const byId = await handler.handle({ method: "sessions.list", params: { query: "OFFICIAL" } });
  assert.deepEqual(
    byId.data.sessions.map((session) => session.id),
    ["official-notice"],
  );
});

test("returns an empty page for a query that matches nothing", async () => {
  const { handler } = await connectedSessionHandler([sessionRow(0), sessionRow(1)]);
  const missed = await handler.handle({ method: "sessions.list", params: { query: "zzz" } });
  assert.equal(missed.ok, true, JSON.stringify(missed));
  assert.deepEqual(missed.data, {
    sessions: [],
    coverage: sessionsPreflight(),
    nextCursor: null,
  });

  const fixture = createHandler();
  await fixture.handle({ method: "connection.connect", params: { fixture: true } });
  const empty = await fixture.handle({ method: "sessions.list", params: { query: "zzz" } });
  assert.equal(empty.ok, true, JSON.stringify(empty));
  assert.deepEqual(empty.data, { sessions: [], nextCursor: null });
});

function messageSearchPreflight({ requiredMessage = true, invalid = [], missing = [] } = {}) {
  return {
    layer: "db-keys",
    matched: 3,
    total: 3,
    missing,
    invalid,
    skipped: [],
    required: { session: true, contact: true, message: requiredMessage },
    ok: requiredMessage,
    partial: false,
  };
}

/** Real-shaped adapter for `messages.search`: FTS availability plus hit rows. */
async function connectedMessageSearchHandler({
  rows = [],
  preflight = messageSearchPreflight(),
  hasMessageFts = true,
  pageByLimit = false,
  searchError = null,
} = {}) {
  const calls = { searchMessages: [], hasMessageFts: 0, preflight: 0 };
  const { instance } = fakeReal({
    preflight() {
      calls.preflight += 1;
      return preflight;
    },
    async hasMessageFts() {
      calls.hasMessageFts += 1;
      return hasMessageFts;
    },
    async searchMessages(query, limit) {
      calls.searchMessages.push([query, limit]);
      if (searchError) throw searchError;
      // `pageByLimit` mirrors the reader contract (at most `limit` rows);
      // otherwise the fake returns its whole recording regardless.
      return pageByLimit ? rows.slice(0, limit) : rows;
    },
  });
  const handler = createHandler({ realFactory: () => instance });
  const connected = await handler.handle({
    method: "connection.connect",
    params: connectionPayload(),
  });
  assert.equal(connected.ok, true, JSON.stringify(connected));
  return { handler, calls };
}

test("message search maps FTS rows to stable hits", async () => {
  const rows = [
    {
      time: 1_796_000_300,
      sessionId: "产品交流群",
      sessionIdRaw: "group-product",
      sessionTitle: "产品交流群",
      sender: "客户 B",
      content: "帮我留两件。",
    },
    {
      time: 1_796_000_200,
      sessionId: "会话 4",
      sessionIdRaw: "",
      sessionTitle: "",
      sender: "未知",
      content: "这段没有会话标识",
    },
    {
      time: 1_796_000_100,
      sessionId: "客户 A",
      sessionIdRaw: "direct-customer-a",
      sessionTitle: "客户 A",
      sender: "客户 A",
      content: "长".repeat(250),
    },
  ];
  const { handler, calls } = await connectedMessageSearchHandler({ rows });
  const page = await handler.handle({
    method: "messages.search",
    params: { query: "  货  ", limit: 2 },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  assert.deepEqual(calls.searchMessages, [["货", 2]]);
  assert.equal(page.data.messages.length, 2);
  assert.deepEqual(page.data.messages[0], {
    sessionId: "group-product",
    sessionTitle: "产品交流群",
    sender: "客户 B",
    snippet: "帮我留两件。",
    createdAt: 1_796_000_300_000,
  });
  assert.equal(page.data.messages[1].sessionId, "direct-customer-a");
  assert.equal(page.data.messages[1].snippet.length, 200);
  assert.equal(page.data.messages[1].createdAt, 1_796_000_100_000);
  assert.deepEqual(page.data.coverage, messageSearchPreflight());
  assert.equal(page.data.nextCursor, null);
});

test("message search orders merged FTS hits newest first before the limit", async () => {
  // The FTS reader returns each content table oldest-first and concatenates
  // the tables, so the newest hits can sit behind older ones when the limit
  // truncates the merged window.
  const rows = [
    {
      time: 1_796_000_100,
      sessionId: "客户 A",
      sessionIdRaw: "direct-customer-a",
      sessionTitle: "客户 A",
      sender: "客户 A",
      content: "最早的一条命中",
    },
    {
      time: 1_796_000_200,
      sessionId: "会话 4",
      sessionIdRaw: "",
      sessionTitle: "",
      sender: "未知",
      content: "没有会话标识的行不占窗口",
    },
    {
      time: 1_796_000_500,
      sessionId: "产品交流群",
      sessionIdRaw: "group-product",
      sessionTitle: "产品交流群",
      sender: "客户 B",
      content: "最新的一条命中",
    },
    {
      time: 1_796_000_400,
      sessionId: "客户 C",
      sessionIdRaw: "direct-customer-c",
      sessionTitle: "客户 C",
      sender: "客户 C",
      content: "次新的一条命中",
    },
    {
      time: 1_796_000_300,
      sessionId: "客户 D",
      sessionIdRaw: "direct-customer-d",
      sessionTitle: "客户 D",
      sender: "客户 D",
      content: "第三条命中",
    },
  ];
  const { handler, calls } = await connectedMessageSearchHandler({ rows });
  const truncated = await handler.handle({
    method: "messages.search",
    params: { query: "货", limit: 2 },
  });
  assert.equal(truncated.ok, true, JSON.stringify(truncated));
  assert.deepEqual(
    truncated.data.messages.map((message) => message.sessionId),
    ["group-product", "direct-customer-c"],
    "the newest hits survive truncation regardless of FTS table order",
  );
  assert.deepEqual(
    truncated.data.messages.map((message) => message.createdAt),
    [1_796_000_500_000, 1_796_000_400_000],
  );

  const full = await handler.handle({
    method: "messages.search",
    params: { query: "货", limit: 50 },
  });
  assert.equal(full.ok, true, JSON.stringify(full));
  assert.deepEqual(
    full.data.messages.map((message) => message.createdAt),
    [1_796_000_500_000, 1_796_000_400_000, 1_796_000_300_000, 1_796_000_100_000],
  );
  assert.deepEqual(calls.searchMessages, [
    ["货", 2],
    ["货", 50],
  ]);
});

test("message search returns an empty page for an empty query without reading", async () => {
  const { handler, calls } = await connectedMessageSearchHandler();
  const page = await handler.handle({
    method: "messages.search",
    params: { query: "   ", limit: 5 },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  assert.deepEqual(page.data, { messages: [], nextCursor: null });
  assert.deepEqual(calls.searchMessages, []);
  assert.equal(calls.hasMessageFts, 0);
  assert.equal(calls.preflight, 0);
});

test("message search defaults the limit to 20 and clamps it at 50", async () => {
  const { handler, calls } = await connectedMessageSearchHandler();
  for (const params of [{ query: "货" }, { query: "货", limit: 999 }, { query: "货", limit: 3 }]) {
    const page = await handler.handle({ method: "messages.search", params });
    assert.equal(page.ok, true, JSON.stringify(page));
  }
  assert.deepEqual(calls.searchMessages, [
    ["货", 20],
    ["货", 50],
    ["货", 3],
  ]);
});

test("message search reports a missing FTS index instead of rows", async () => {
  const { handler, calls } = await connectedMessageSearchHandler({ hasMessageFts: false });
  const page = await handler.handle({ method: "messages.search", params: { query: "货" } });
  assert.equal(page.ok, false);
  assert.equal(page.error.code, "WECHAT_INDEX_NOT_READY");
  // The hint stays generic: no database path or file name reaches the renderer.
  assert.equal(JSON.stringify(page).includes("message_fts.db"), false);
  assert.deepEqual(calls.searchMessages, []);
});

test("message search returns a stable envelope when the reader throws", async () => {
  const { handler } = await connectedMessageSearchHandler({
    searchError: Object.assign(new Error("reader exploded"), {
      code: "WECHAT_DB_BUSY",
    }),
  });
  const page = await handler.handle({
    method: "messages.search",
    params: { query: "货" },
  });
  assert.equal(page.ok, false);
  assert.equal(page.error.code, "WECHAT_DB_BUSY");
  assert.equal(
    JSON.stringify(page).includes("reader exploded"),
    false,
    "the raw reader message never reaches the caller",
  );
});

test("message search reports an undecryptable FTS index instead of searching", async () => {
  const invalidFts = await connectedMessageSearchHandler({
    preflight: messageSearchPreflight({ invalid: ["message/message_fts.db"] }),
  });
  const page = await invalidFts.handler.handle({
    method: "messages.search",
    params: { query: "货" },
  });
  assert.equal(page.ok, false);
  assert.equal(page.error.code, "WECHAT_INDEX_NOT_READY");
  assert.equal(JSON.stringify(page).includes("message_fts.db"), false);
  assert.equal(invalidFts.calls.hasMessageFts, 0);
  assert.deepEqual(invalidFts.calls.searchMessages, []);
});

test("message search mirrors the message-key preflight of messages.list", async () => {
  const invalid = await connectedMessageSearchHandler({
    preflight: messageSearchPreflight({
      requiredMessage: false,
      invalid: ["message/message_0.db"],
    }),
  });
  const invalidResult = await invalid.handler.handle({
    method: "messages.search",
    params: { query: "货" },
  });
  assert.equal(invalidResult.ok, false);
  assert.equal(invalidResult.error.code, "WECHAT_KEY_INVALID");
  assert.equal(invalid.calls.hasMessageFts, 0);
  assert.deepEqual(invalid.calls.searchMessages, []);

  const partial = await connectedMessageSearchHandler({
    preflight: messageSearchPreflight({
      requiredMessage: false,
      missing: ["message/message_0.db"],
    }),
  });
  const partialResult = await partial.handler.handle({
    method: "messages.search",
    params: { query: "货" },
  });
  assert.equal(partialResult.ok, false);
  assert.equal(partialResult.error.code, "WECHAT_KEY_PARTIAL");
  assert.equal(partial.calls.hasMessageFts, 0);
  assert.deepEqual(partial.calls.searchMessages, []);
});

test("searches fixture messages by text with their session titles", async () => {
  const handler = createHandler();
  await handler.handle({ method: "connection.connect", params: { fixture: true } });
  const page = await handler.handle({
    method: "messages.search",
    params: { query: "货", limit: 20 },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  // The fixture mirrors the FTS contract: newest hits first, so the capped
  // page below keeps the newest match.
  assert.deepEqual(page.data, {
    messages: [
      {
        sessionId: "group-product",
        sessionTitle: "产品交流群",
        sender: "客服",
        snippet: "有货，今天可以发。",
        createdAt: 1_796_000_200_000,
      },
      {
        sessionId: "group-product",
        sessionTitle: "产品交流群",
        sender: "客户 A",
        snippet: "这个型号还有货吗？",
        createdAt: 1_796_000_100_000,
      },
    ],
    nextCursor: null,
  });

  const capped = await handler.handle({
    method: "messages.search",
    params: { query: "货", limit: 1 },
  });
  assert.deepEqual(capped.data.messages, [
    {
      sessionId: "group-product",
      sessionTitle: "产品交流群",
      sender: "客服",
      snippet: "有货，今天可以发。",
      createdAt: 1_796_000_200_000,
    },
  ]);

  const blank = await handler.handle({
    method: "messages.search",
    params: { query: "  " },
  });
  assert.deepEqual(blank.data, { messages: [], nextCursor: null });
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

test("accepts P0 passphrase-only and legacy flat key rings at the service boundary", async () => {
  const rings = [
    { keyRing: { version: 2, passphrase: KEY_HEX, keys: {} }, keys: {} },
    { keyRing: { passphraseHex: KEY_HEX }, keys: {} },
    {
      keyRing: { "session/session.db": KEY_HEX, accountKey: KEY_HEX },
      keys: { "session/session.db": KEY_HEX },
    },
  ];
  for (const { keyRing, keys } of rings) {
    const { instance, calls } = fakeReal();
    const handler = createHandler({ realFactory: () => instance });
    const connected = await handler.handle({
      method: "connection.connect",
      params: { dataRoot: DATA_ROOT, keyRing },
    });
    assert.equal(connected.ok, true, JSON.stringify(keyRing));
    assert.equal(calls.init, 1);
    assert.equal(JSON.stringify(connected).includes(KEY_HEX), false);
    const normalized = calls.configure[0].keyRing;
    assert.equal(normalized.version, keyRing.version ?? 1, JSON.stringify(keyRing));
    assert.equal(normalized.passphrase, KEY_HEX, "aliases are canonicalized");
    assert.equal(
      Object.prototype.hasOwnProperty.call(normalized, "accountKey"),
      false,
      "alias fields never reach the adapter",
    );
    assert.deepEqual(normalized.keys, keys, JSON.stringify(keyRing));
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
    { dataRoot: DATA_ROOT, keyRing: { version: 2, passphrase: "not-hex", keys: {} } },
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

function toolPayload(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(typeof result.data.text, "string");
  return JSON.parse(result.data.text);
}

/** A real-shaped adapter: raw dbExplorer rows, no `preflight` (tools skip it). */
function toolReal(overrides = {}) {
  return fakeReal({
    async listSessions(limit) {
      return Array.from({ length: limit }, (_, index) => ({
        会话: `session-${index}`,
        显示名: `Session ${index}`,
        sessionType: "private",
        未读: index,
        最后时间: index,
      }));
    },
    async listMessages(_sessionId, limit) {
      return Array.from({ length: limit }, (_, index) => ({
        localId: index + 1,
        serverId: String(index + 1),
        sender: "peer",
        localType: 1,
        content: "x".repeat(10),
        createTime: 1_796_000_000 + index,
      }));
    },
    ...overrides,
  });
}

async function connectedToolHandler(overrides = {}) {
  const fake = toolReal(overrides);
  const handler = createHandler({ realFactory: () => fake.instance });
  const connected = await handler.handle({
    method: "connection.connect",
    params: connectionPayload(),
  });
  assert.equal(connected.ok, true, JSON.stringify(connected));
  return { handler, calls: fake.calls };
}

test("tool methods fail closed before connect", async () => {
  const handler = createHandler({
    realFactory: () => {
      throw new Error("the real adapter must not be created");
    },
  });
  for (const method of [
    "tools.list_sessions",
    "tools.get_messages",
    "tools.list_contacts",
    "tools.search_messages",
    "tools.get_media",
  ]) {
    const result = await handler.handle({
      method,
      params: { sessionId: "session-1", mediaId: "srv:1", query: "q" },
    });
    assert.equal(result.ok, false, method);
    assert.equal(result.error.code, "WECHAT_NOT_CONNECTED", method);
  }
});

test("clamps session tool limits and truncates titles", async () => {
  const { handler } = await connectedToolHandler({
    async listSessions(limit) {
      return Array.from({ length: limit }, (_, index) => ({
        会话: `session-${index}`,
        显示名: "s".repeat(TOOL_TITLE_MAX + 50),
        sessionType: "private",
        未读: index,
        最后时间: index,
      }));
    },
  });
  const capped = toolPayload(
    await handler.handle({ method: "tools.list_sessions", params: { limit: 500 } }),
  );
  assert.equal(capped.sessions.length, 100);
  assert.equal(capped.sessions[0].title.length, TOOL_TITLE_MAX);
  assert.equal(capped.truncated, true);
  assert.equal(capped.deliveredCount, 100);
  assert.deepEqual(capped.coverage, { layer: "db-keys", matched: 2, total: 2 });

  const floor = toolPayload(
    await handler.handle({ method: "tools.list_sessions", params: { limit: 0 } }),
  );
  assert.equal(floor.sessions.length, 1);

  const short = await connectedToolHandler();
  const fallback = toolPayload(
    await short.handler.handle({ method: "tools.list_sessions", params: {} }),
  );
  assert.equal(fallback.sessions.length, 50);
  assert.equal(fallback.truncated, false);
  assert.equal(fallback.deliveredCount, undefined);

  const wide = await connectedToolHandler({
    async listSessions(limit) {
      return Array.from({ length: limit }, (_, index) => ({
        会话: `session-${index}`,
        显示名: "通".repeat(TOOL_TITLE_MAX),
        sessionType: "private",
        未读: index,
        最后时间: index,
      }));
    },
  });
  const bounded = await wide.handler.handle({
    method: "tools.list_sessions",
    params: { limit: 100 },
  });
  assert.equal(bounded.ok, true, JSON.stringify(bounded));
  assert.ok(Buffer.byteLength(bounded.data.text, "utf8") <= TOOL_TEXT_CAP_BYTES);
  const boundedPayload = JSON.parse(bounded.data.text);
  assert.equal(boundedPayload.truncated, true);
  assert.ok(boundedPayload.sessions.length < 100);
  assert.equal(boundedPayload.sessions.length, boundedPayload.deliveredCount);
});

test("clamps message tool limits and truncates each message", async () => {
  const { handler } = await connectedToolHandler({
    async listMessages(_sessionId, limit) {
      return Array.from({ length: limit }, (_, index) => ({
        localId: index + 1,
        serverId: String(index + 1),
        sender: "peer",
        localType: 1,
        content: "x".repeat(10),
        createTime: 1_796_000_000 + index,
      }));
    },
  });
  const capped = toolPayload(
    await handler.handle({
      method: "tools.get_messages",
      params: { sessionId: "session-1", limit: 500 },
    }),
  );
  assert.equal(capped.messages.length, 50);
  assert.equal(capped.deliveredCount, 50);
  assert.equal(capped.truncated, false);
  assert.equal(capped.sessionId, "session-1");

  const fallback = toolPayload(
    await handler.handle({ method: "tools.get_messages", params: { sessionId: "session-1" } }),
  );
  assert.equal(fallback.messages.length, 20);

  const floor = toolPayload(
    await handler.handle({
      method: "tools.get_messages",
      params: { sessionId: "session-1", limit: 0 },
    }),
  );
  assert.equal(floor.messages.length, 1);

  const missing = await handler.handle({ method: "tools.get_messages", params: {} });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "INVALID_ARGUMENT");
});

function messagesPreflight() {
  return {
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
}

/** Real-shaped adapter for `messages.list`: records the reader's limit. */
async function connectedMessagesHandler({ rows = [], aroundRows } = {}) {
  const calls = { listMessages: [], listMessagesAround: [] };
  const { instance } = fakeReal({
    preflight: messagesPreflight,
    async listMessages(sessionId, limit) {
      calls.listMessages.push([sessionId, limit]);
      return rows.slice(0, limit);
    },
    async listMessagesAround(sessionId, focusAt, limit) {
      calls.listMessagesAround.push([sessionId, focusAt, limit]);
      return (aroundRows ?? rows).slice(0, limit);
    },
  });
  const handler = createHandler({ realFactory: () => instance });
  const connected = await handler.handle({
    method: "connection.connect",
    params: connectionPayload(),
  });
  assert.equal(connected.ok, true, JSON.stringify(connected));
  return { handler, calls };
}

test("messages.list accepts a 500-message window while the tool path keeps 50", async () => {
  const rows = Array.from({ length: 600 }, (_, index) => ({
    localId: index + 1,
    serverId: String(index + 1),
    sender: "peer",
    localType: 1,
    content: `message ${index}`,
    createTime: 1_796_000_000 + index,
  }));
  const { handler, calls } = await connectedMessagesHandler({ rows });

  const wide = await handler.handle({
    method: "messages.list",
    params: { sessionId: "session-1", limit: 500 },
  });
  assert.equal(wide.ok, true, JSON.stringify(wide));
  assert.equal(wide.data.messages.length, 500);

  const clamped = await handler.handle({
    method: "messages.list",
    params: { sessionId: "session-1", limit: 999 },
  });
  assert.equal(clamped.ok, true, JSON.stringify(clamped));
  assert.equal(clamped.data.messages.length, 500);

  const fifty = await handler.handle({
    method: "messages.list",
    params: { sessionId: "session-1", limit: 50 },
  });
  assert.equal(fifty.ok, true, JSON.stringify(fifty));
  assert.equal(fifty.data.messages.length, 50);

  const fallback = await handler.handle({
    method: "messages.list",
    params: { sessionId: "session-1" },
  });
  assert.equal(fallback.ok, true, JSON.stringify(fallback));
  assert.equal(fallback.data.messages.length, 10);

  assert.deepEqual(calls.listMessages, [
    ["session-1", 500],
    ["session-1", 500],
    ["session-1", 50],
    ["session-1", 10],
  ]);

  // The model-facing tool path shares the reader but keeps its own 50 cap.
  const tool = toolPayload(
    await handler.handle({
      method: "tools.get_messages",
      params: { sessionId: "session-1", limit: 500 },
    }),
  );
  assert.equal(tool.messages.length, 50);
  assert.deepEqual(calls.listMessages.at(-1), ["session-1", 50]);
});

test("app message fields drop their CDATA wrappers", () => {
  const xml =
    "<msg><appmsg appid=\"\" sdkver=\"0\">" +
    "<title><![CDATA[医保账户变动提醒]]></title>" +
    "<des><![CDATA[变动类型：医保消费\n变动原因：关联账户支付 32.80 元]]></des>" +
    "<type>5</type></appmsg></msg>";
  const text = formatMessageContent(xml, null, 49);
  assert.equal(text.includes("<![CDATA["), false, text);
  assert.equal(text.includes("]]>"), false, text);
  assert.match(text, /^\[链接\] 医保账户变动提醒 · 变动类型：医保消费/);
});

test("messages.list turns link app messages into cards, not flattened text", async () => {
  const cardXml =
    "<msg><appmsg><title><![CDATA[医保账户变动提醒]]></title>" +
    "<des><![CDATA[变动类型：医保消费\n变动原因：关联账户支付 32.80 元\n变动时间：2026-11-23 15:29:24]]></des>" +
    "<type>5</type></appmsg></msg>";
  const fileXml =
    "<msg><appmsg><title>报告.pdf</title><type>6</type>" +
    "<appattach><fileext>PDF</fileext><totallen>15360</totallen></appattach></appmsg></msg>";
  const rows = [
    {
      localId: 1,
      serverId: "1",
      sender: "重庆市医疗保障局",
      localType: 49,
      content: "[链接] 医保账户变动提醒 · 变动类型：医保消费",
      rawContent: cardXml,
      createTime: 1_796_000_000,
    },
    {
      localId: 2,
      serverId: "2",
      sender: "重庆市医疗保障局",
      localType: 49,
      content: "[文件] 报告.pdf",
      rawContent: fileXml,
      createTime: 1_796_000_001,
    },
    {
      localId: 3,
      serverId: "3",
      sender: "peer",
      localType: 1,
      content: "普通文本",
      rawContent: "普通文本",
      createTime: 1_796_000_002,
    },
  ];
  const { handler } = await connectedMessagesHandler({ rows });
  const page = await handler.handle({
    method: "messages.list",
    params: { sessionId: "session-1" },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  const [card, file, text] = page.data.messages;
  assert.deepEqual(card.card, {
    title: "医保账户变动提醒",
    description:
      "变动类型：医保消费\n变动原因：关联账户支付 32.80 元\n变动时间：2026-11-23 15:29:24",
  });
  assert.equal(file.card, undefined, "file app messages are not link cards");
  assert.deepEqual(file.file, {
    name: "报告.pdf",
    extension: "pdf",
    sizeBytes: 15360,
  });
  assert.equal(text.card, undefined, "plain text rows never carry a card");
  assert.equal(text.file, undefined, "plain text rows never carry a file");
});

test("a video row carries its declared playback length", async () => {
  const rows = [
    {
      localId: 1,
      serverId: "1",
      sender: "peer",
      localType: 43,
      content: "",
      rawContent: '<msg><videomsg md5="abc" length="75" playlength="75" /></msg>',
      createTime: 1_796_000_000,
    },
    {
      localId: 2,
      serverId: "2",
      sender: "peer",
      localType: 43,
      content: "",
      rawContent: '<msg><videomsg md5="def" /></msg>',
      createTime: 1_796_000_001,
    },
  ];
  const { handler } = await connectedMessagesHandler({ rows });
  const page = await handler.handle({
    method: "messages.list",
    params: { sessionId: "session-1" },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  const [timed, untimed] = page.data.messages;
  assert.equal(timed.videoDurationSec, 75);
  assert.equal(untimed.videoDurationSec, undefined);
});

test("messages.list focus reads a window around the fixture anchor", async () => {
  const handler = createHandler();
  await handler.handle({ method: "connection.connect", params: { fixture: true } });
  const target = 1_796_000_200_000;

  const focused = await handler.handle({
    method: "messages.list",
    params: { sessionId: "group-product", limit: 100, focusAt: target },
  });
  assert.equal(focused.ok, true, JSON.stringify(focused));
  assert.deepEqual(
    focused.data.messages.map((message) => message.id),
    ["m1", "m2", "m3"],
  );
  assert.equal(focused.data.focusMessageId, "m2");

  const narrow = await handler.handle({
    method: "messages.list",
    params: { sessionId: "group-product", limit: 2, focusAt: target },
  });
  assert.equal(narrow.ok, true, JSON.stringify(narrow));
  assert.deepEqual(
    narrow.data.messages.map((message) => message.id),
    ["m2", "m3"],
    "a narrow window still contains the anchor",
  );
  assert.equal(narrow.data.focusMessageId, "m2");

  const beforeFirst = await handler.handle({
    method: "messages.list",
    params: { sessionId: "group-product", limit: 2, focusAt: target - 200_000 },
  });
  assert.equal(beforeFirst.data.focusMessageId, "m1");

  const afterLast = await handler.handle({
    method: "messages.list",
    params: { sessionId: "group-product", limit: 2, focusAt: target + 200_000 },
  });
  assert.equal(afterLast.data.focusMessageId, "m3");

  const normal = await handler.handle({
    method: "messages.list",
    params: { sessionId: "group-product", limit: 100 },
  });
  assert.equal(normal.ok, true);
  assert.equal("focusMessageId" in normal.data, false, "a latest read has no focus id");

  for (const focusAt of [0, -1, Number.NaN]) {
    const invalid = await handler.handle({
      method: "messages.list",
      params: { sessionId: "group-product", focusAt },
    });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error.code, "INVALID_ARGUMENT", String(focusAt));
  }
});

test("messages.list maps the reader's own-message flag without guessing", async () => {
  const rows = [
    {
      localId: 1,
      serverId: "11",
      sender: "我",
      localType: 1,
      content: "on my way",
      createTime: 1_796_000_001,
      isSend: true,
    },
    {
      localId: 2,
      serverId: "12",
      sender: "Li Wei",
      localType: 1,
      content: "ok",
      createTime: 1_796_000_002,
      isSend: false,
    },
    {
      localId: 3,
      serverId: "13",
      sender: "Li Wei",
      localType: 1,
      content: "no flag",
      createTime: 1_796_000_003,
    },
  ];
  const { handler } = await connectedMessagesHandler({ rows });
  const page = await handler.handle({
    method: "messages.list",
    params: { sessionId: "session-1", limit: 10 },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  const [sent, received, unknown] = page.data.messages;
  assert.equal(sent.isSend, true);
  assert.equal(received.isSend, false);
  assert.equal("isSend" in unknown, false, "a row without the flag keeps the field absent");
});


test("messages.list maps the raw sender identity for avatar lookups", async () => {
  const rows = [
    {
      localId: 1,
      serverId: "21",
      sender: "Li Wei",
      senderRaw: "  wxid_liwei  ",
      localType: 1,
      content: "hi",
      createTime: 1_796_000_001,
    },
    {
      localId: 2,
      serverId: "22",
      sender: "Group",
      senderRaw: "   ",
      localType: 1,
      content: "blank",
      createTime: 1_796_000_002,
    },
    {
      localId: 3,
      serverId: "23",
      sender: "No identity",
      localType: 1,
      content: "absent",
      createTime: 1_796_000_003,
    },
    {
      localId: 4,
      serverId: "24",
      sender: "Long",
      senderRaw: "x".repeat(400),
      localType: 1,
      content: "long",
      createTime: 1_796_000_004,
    },
  ];
  const { handler } = await connectedMessagesHandler({ rows });
  const page = await handler.handle({
    method: "messages.list",
    params: { sessionId: "session-1", limit: 10 },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  const [trimmed, blank, absent, long] = page.data.messages;
  assert.equal(trimmed.senderUsername, "wxid_liwei");
  assert.equal("senderUsername" in blank, false, "a blank raw identity stays absent");
  assert.equal("senderUsername" in absent, false, "a missing raw identity stays absent");
  assert.equal(long.senderUsername.length, TOOL_TITLE_MAX, "the identity is bounded");
});

test("messages.list focus uses the around reader and marks the closest row", async () => {
  const rows = [1, 2, 3].map((index) => ({
    localId: index,
    serverId: String(index),
    sender: "peer",
    localType: 1,
    content: `message ${index}`,
    createTime: 1_796_000_000 + index,
  }));
  const { handler, calls } = await connectedMessagesHandler({ rows });

  const focused = await handler.handle({
    method: "messages.list",
    params: { sessionId: "session-1", limit: 100, focusAt: 1_796_000_002_000 },
  });
  assert.equal(focused.ok, true, JSON.stringify(focused));
  assert.deepEqual(calls.listMessagesAround, [["session-1", 1_796_000_002_000, 100]]);
  assert.equal(calls.listMessages.length, 0, "a focus read never asks for the latest page");
  assert.equal(focused.data.focusMessageId, "srv:2");
  assert.equal(focused.data.messages.length, 3);

  const invalid = await handler.handle({
    method: "messages.list",
    params: { sessionId: "session-1", focusAt: "not-a-timestamp" },
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, "INVALID_ARGUMENT");
  assert.equal(calls.listMessagesAround.length, 1, "an invalid anchor never reaches the reader");
});

test("messages.since returns the oldest unseen window with a truncation flag", async () => {
  const rows = [1, 2, 3, 4, 5].map((index) => ({
    localId: index,
    serverId: String(index),
    sender: "peer",
    localType: 1,
    content: `message ${index}`,
    createTime: 1_796_000_000 + index,
  }));
  const { handler } = await connectedMessagesHandler({ rows });

  const page = await handler.handle({
    method: "messages.since",
    params: { sessionId: "session-1", sinceMs: (1_796_000_000 + 2) * 1000, limit: 2 },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  assert.deepEqual(page.data.messages.map((m) => m.id), ["srv:3", "srv:4"]);
  assert.equal(page.data.truncated, true, "one more unseen row stays for the next cycle");
  assert.equal(page.data.nextCursor, null);

  const rest = await handler.handle({
    method: "messages.since",
    params: { sessionId: "session-1", sinceMs: (1_796_000_000 + 4) * 1000, limit: 10 },
  });
  assert.deepEqual(rest.data.messages.map((m) => m.id), ["srv:5"]);
  assert.equal(rest.data.truncated, false);

  const invalid = await handler.handle({
    method: "messages.since",
    params: { sessionId: "session-1", sinceMs: -1 },
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, "INVALID_ARGUMENT");
});

test("messages.since flags a reader window that starts after the watermark", async () => {
  const rows = Array.from({ length: 500 }, (_, index) => ({
    localId: index + 1,
    serverId: String(index + 1),
    sender: "peer",
    localType: 1,
    content: "x",
    createTime: 1_796_100_000 + index, // all newer than the requested watermark
  }));
  const { handler } = await connectedMessagesHandler({ rows });
  const page = await handler.handle({
    method: "messages.since",
    params: { sessionId: "session-1", sinceMs: 1_796_000_000_000, limit: 200 },
  });
  assert.equal(page.ok, true);
  assert.equal(page.data.messages.length, 200);
  assert.equal(
    page.data.truncated,
    true,
    "the 500-row reader window does not reach the watermark; coverage is incomplete",
  );
});

test("messages.since truncates a full page when the reader window misses the watermark", async () => {
  const rows = Array.from({ length: 500 }, (_, index) => ({
    localId: index + 1,
    serverId: String(index + 1),
    sender: "peer",
    localType: 1,
    content: "x",
    createTime: 1_796_100_000 + index, // all newer than the requested watermark
  }));
  const { handler, calls } = await connectedMessagesHandler({ rows });
  const page = await handler.handle({
    method: "messages.since",
    params: { sessionId: "session-1", sinceMs: 1_796_000_000_000, limit: 500 },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  assert.deepEqual(calls.listMessages, [["session-1", 500]], "the saturated reader window is read");
  assert.equal(page.data.messages.length, 500, "the page itself fits the limit");
  assert.equal(
    page.data.truncated,
    true,
    "only the reader cut can flag truncation; no unseen row remains beyond the page",
  );
  assert.equal(page.data.messages.at(0).id, "srv:1", "the window's oldest row opens the page");
  assert.equal(page.data.messages.at(-1).id, "srv:500", "the window's newest row closes the page");
});

test("messages.since reads the fixture window strictly newer than the watermark", async () => {
  const handler = createHandler();
  await handler.handle({ method: "connection.connect", params: { fixture: true } });

  const page = await handler.handle({
    method: "messages.since",
    params: { sessionId: "group-product", sinceMs: 1_796_000_100_000, limit: 1 },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  assert.deepEqual(page.data.messages.map((message) => message.id), ["m2"]);
  assert.equal(page.data.truncated, true, "one more unseen row stays for the next cycle");
  assert.equal(page.data.nextCursor, null);

  const rest = await handler.handle({
    method: "messages.since",
    params: { sessionId: "group-product", sinceMs: 1_796_000_200_000 },
  });
  assert.equal(rest.ok, true, JSON.stringify(rest));
  assert.deepEqual(rest.data.messages.map((message) => message.id), ["m3"]);
  assert.equal(rest.data.truncated, false, "the row exactly at the watermark counts as seen");
});

test("caps tool text at 64 KiB with truncated and deliveredCount", async () => {
  const { handler } = await connectedToolHandler({
    async listMessages(_sessionId, limit) {
      return Array.from({ length: limit }, (_, index) => ({
        localId: index + 1,
        serverId: String(index + 1),
        sender: "peer",
        localType: 1,
        content: "x".repeat(4000),
        createTime: index,
      }));
    },
  });
  const result = await handler.handle({
    method: "tools.get_messages",
    params: { sessionId: "session-1", limit: 100 },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(Buffer.byteLength(result.data.text, "utf8") <= TOOL_TEXT_CAP_BYTES);
  const payload = JSON.parse(result.data.text);
  assert.equal(payload.truncated, true);
  assert.ok(payload.deliveredCount < 50);
  assert.equal(payload.messages.length, payload.deliveredCount);
  for (const message of payload.messages) {
    assert.equal(message.text.length, TOOL_MESSAGE_TEXT_MAX);
  }
});

function mediaMessages() {
  return [
    { localId: 1, serverId: "1", sender: "peer", localType: 3, content: "", createTime: 1 },
    { localId: 2, serverId: "2", sender: "peer", localType: 34, content: "", createTime: 2 },
    { localId: 3, serverId: "3", sender: "peer", localType: 43, content: "", createTime: 3 },
  ];
}

function recordingMedia(mediaCalls) {
  return {
    mediaImage(descriptor, options) {
      mediaCalls.push({ kind: "image", serverId: descriptor.serverId, options });
      return options?.delivery === "tool"
        ? {
            kind: "image",
            mime: "image/jpeg",
            bytes: 100,
            delivered: "thumbnail",
            image: { data: "abc", mimeType: "image/jpeg" },
          }
        : {
            kind: "image",
            mime: "image/jpeg",
            bytes: 100,
            dataUrl: "data:image/jpeg;base64,abc",
          };
    },
    mediaVoice(descriptor, options) {
      mediaCalls.push({ kind: "voice", serverId: descriptor.serverId, options });
      return options?.delivery === "tool"
        ? { kind: "voice", available: true, delivered: "metadata-only" }
        : { kind: "voice", mime: "audio/wav", bytes: 100, dataUrl: "data:audio/wav;base64,abc" };
    },
  };
}

test("returns image thumbnails and voice metadata only", async () => {
  const mediaCalls = [];
  const { handler } = await connectedToolHandler({
    async listMessages() {
      return mediaMessages();
    },
    ...recordingMedia(mediaCalls),
  });
  const listed = toolPayload(
    await handler.handle({
      method: "tools.get_messages",
      params: { sessionId: "session-1", limit: 10 },
    }),
  );
  assert.deepEqual(listed.messages.map((message) => message.mediaId), [
    "srv:1",
    "srv:2",
    "srv:3",
  ]);
  assert.deepEqual(listed.messages.map((message) => message.mediaKind), [
    "image",
    "voice",
    "video",
  ]);

  const image = await handler.handle({ method: "tools.get_media", params: { mediaId: "srv:1" } });
  assert.equal(image.ok, true, JSON.stringify(image));
  assert.deepEqual(image.data.image, { data: "abc", mimeType: "image/jpeg" });
  assert.equal(image.data.text.includes("data:"), false);
  assert.equal(JSON.stringify(image.data).includes("dataUrl"), false);
  assert.equal(JSON.parse(image.data.text).delivered, "thumbnail");
  assert.deepEqual(mediaCalls[0], {
    kind: "image",
    serverId: "1",
    options: { delivery: "tool" },
  });

  const voice = await handler.handle({ method: "tools.get_media", params: { mediaId: "srv:2" } });
  assert.equal(voice.ok, true, JSON.stringify(voice));
  assert.equal(voice.data.image, undefined);
  assert.equal(voice.data.text.includes("data:"), false);
  const voicePayload = JSON.parse(voice.data.text);
  assert.equal(voicePayload.delivered, "metadata-only");
  assert.equal(voicePayload.available, true);
  assert.deepEqual(mediaCalls[1], {
    kind: "voice",
    serverId: "2",
    options: { delivery: "tool" },
  });

  const video = await handler.handle({ method: "tools.get_media", params: { mediaId: "srv:3" } });
  assert.equal(video.ok, false);
  assert.equal(video.error.code, "WECHAT_MEDIA_UNSUPPORTED");
  assert.equal(mediaCalls.length, 2);

  const missing = await handler.handle({
    method: "tools.get_media",
    params: { mediaId: "srv:99" },
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "WECHAT_MEDIA_UNAVAILABLE");

  const missingId = await handler.handle({ method: "tools.get_media", params: {} });
  assert.equal(missingId.ok, false);
  assert.equal(missingId.error.code, "INVALID_ARGUMENT");

  await handler.handle({ method: "connection.disconnect", params: {} });
  const disconnected = await handler.handle({
    method: "tools.get_media",
    params: { mediaId: "srv:1" },
  });
  assert.equal(disconnected.error.code, "WECHAT_NOT_CONNECTED");

  await handler.handle({ method: "connection.connect", params: connectionPayload() });
  const stale = await handler.handle({ method: "tools.get_media", params: { mediaId: "srv:1" } });
  assert.equal(stale.ok, false);
  assert.equal(stale.error.code, "WECHAT_MEDIA_UNAVAILABLE");
});

test("maps tool adapter failures to stable codes without details", async () => {
  const { handler } = await connectedToolHandler({
    async listMessages() {
      const error = new Error("raw sqlite detail");
      error.code = "WECHAT_DB_BUSY";
      throw error;
    },
  });
  const result = await handler.handle({
    method: "tools.get_messages",
    params: { sessionId: "session-1" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "WECHAT_DB_BUSY");
  assert.equal(result.error.message, "WeChat data could not be read");
  assert.equal(JSON.stringify(result).includes("raw sqlite detail"), false);

  const { handler: mediaHandler } = await connectedToolHandler({
    async listMessages() {
      return [mediaMessages()[0]];
    },
    mediaImage() {
      const error = new Error("image key detail");
      error.code = "WECHAT_IMAGE_KEY_REQUIRED";
      throw error;
    },
  });
  await mediaHandler.handle({
    method: "tools.get_messages",
    params: { sessionId: "session-1", limit: 1 },
  });
  const media = await mediaHandler.handle({
    method: "tools.get_media",
    params: { mediaId: "srv:1" },
  });
  assert.equal(media.ok, false);
  assert.equal(media.error.code, "WECHAT_IMAGE_KEY_REQUIRED");
  assert.equal(media.error.message, "media could not be delivered");
  assert.equal(JSON.stringify(media).includes("image key detail"), false);
});

test("keeps full delivery for the legacy media.get path", async () => {
  const mediaCalls = [];
  const { handler } = await connectedToolHandler({
    async listMessages() {
      return [mediaMessages()[0]];
    },
    ...recordingMedia(mediaCalls),
  });
  await handler.handle({
    method: "tools.get_messages",
    params: { sessionId: "session-1", limit: 10 },
  });
  const full = await handler.handle({ method: "media.get", params: { mediaId: "srv:1" } });
  assert.equal(full.ok, true, JSON.stringify(full));
  assert.equal(full.data.dataUrl, "data:image/jpeg;base64,abc");
  assert.equal(mediaCalls.at(-1).options, undefined);
});

function mediaPreflight() {
  return {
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
}

function locatedVideo() {
  return {
    kind: "video",
    accountRoot: DATA_ROOT,
    relativePath: `msg/video/2026-01/${"a".repeat(32)}.mp4`,
    mime: "video/mp4",
    bytes: 512,
    mtimeMs: 1_796_000_003_000,
  };
}

async function connectedVideoHandler(overrides = {}) {
  return connectedToolHandler({
    preflight: mediaPreflight,
    async listMessages() {
      return mediaMessages();
    },
    ...overrides,
  });
}

test("media.video returns the located descriptor for a video message", async () => {
  const videoCalls = [];
  const { handler } = await connectedVideoHandler({
    async mediaVideo(descriptor) {
      videoCalls.push(descriptor);
      return locatedVideo();
    },
  });
  const listed = await handler.handle({
    method: "messages.list",
    params: { sessionId: "session-1", limit: 10 },
  });
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(
    listed.data.messages.map((message) => message.mediaKind),
    ["image", "voice", "video"],
  );

  const video = await handler.handle({ method: "media.video", params: { mediaId: "srv:3" } });
  assert.equal(video.ok, true, JSON.stringify(video));
  assert.deepEqual(video.data, locatedVideo());
  assert.equal(videoCalls.length, 1);
  assert.equal(videoCalls[0].serverId, "3");
  assert.equal(videoCalls[0].mediaKind, "video");
  const serialized = JSON.stringify(video);
  assert.equal(serialized.includes("dataUrl"), false);
  assert.equal(serialized.includes("base64"), false);
});

test("media.video rejects non-video descriptors without adapter delivery", async () => {
  const videoCalls = [];
  const { handler } = await connectedVideoHandler({
    async mediaVideo(descriptor) {
      videoCalls.push(descriptor);
      return locatedVideo();
    },
  });
  await handler.handle({ method: "messages.list", params: { sessionId: "session-1", limit: 10 } });
  for (const mediaId of ["srv:1", "srv:2"]) {
    const result = await handler.handle({ method: "media.video", params: { mediaId } });
    assert.equal(result.ok, false, mediaId);
    assert.equal(result.error.code, "WECHAT_MEDIA_UNSUPPORTED", mediaId);
  }
  assert.equal(videoCalls.length, 0);
});

test("media.video reports missing descriptors and arguments", async () => {
  const { handler } = await connectedVideoHandler();
  const missing = await handler.handle({ method: "media.video", params: { mediaId: "srv:99" } });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "NOT_FOUND");
  const blank = await handler.handle({ method: "media.video", params: {} });
  assert.equal(blank.ok, false);
  assert.equal(blank.error.code, "INVALID_ARGUMENT");
});

test("media.video fails closed before connect", async () => {
  const handler = createHandler({
    realFactory: () => {
      throw new Error("the real adapter must not be created");
    },
  });
  const result = await handler.handle({ method: "media.video", params: { mediaId: "srv:3" } });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "WECHAT_NOT_CONNECTED");
});

test("media.video maps locator failures to a stable error without paths or bytes", async () => {
  const sourcePath = "/home/user/.wechat/wxid_demo/msg/video/2026-01/secret.mp4";
  const { handler } = await connectedVideoHandler({
    async mediaVideo() {
      const error = new Error(`video file is not cached locally: ${sourcePath}`);
      error.code = "WECHAT_MEDIA_UNAVAILABLE";
      throw error;
    },
  });
  await handler.handle({ method: "messages.list", params: { sessionId: "session-1", limit: 10 } });
  const result = await handler.handle({ method: "media.video", params: { mediaId: "srv:3" } });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "WECHAT_MEDIA_UNAVAILABLE");
  assert.equal(result.error.message, "video could not be delivered");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("secret.mp4"), false);
  assert.equal(serialized.includes(sourcePath), false);
  assert.equal(serialized.includes("base64"), false);
});

test("serves bounded tool payloads from the fixture harness", async () => {
  const handler = createHandler();
  await handler.handle({ method: "connection.connect", params: { fixture: true } });
  const sessions = toolPayload(
    await handler.handle({ method: "tools.list_sessions", params: {} }),
  );
  assert.equal(sessions.sessions.length, 3);
  assert.equal(sessions.coverage, undefined);

  const messages = toolPayload(
    await handler.handle({
      method: "tools.get_messages",
      params: { sessionId: "group-product", limit: 2 },
    }),
  );
  assert.equal(messages.messages.length, 2);
  assert.equal(messages.deliveredCount, 2);
  assert.ok(messages.messages[0].text.length <= TOOL_MESSAGE_TEXT_MAX);

  const media = await handler.handle({
    method: "tools.get_media",
    params: { mediaId: "srv:1" },
  });
  assert.equal(media.ok, false);
  assert.equal(media.error.code, "WECHAT_MEDIA_UNAVAILABLE");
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

test("routes keys.acquire through the injected orchestrator while idle", async () => {
  const calls = [];
  const handler = createHandler({
    keyAcquirer: async (options) => {
      calls.push(options);
      return {
        keyRing: {
          version: 2,
          keys: { "session/session.db": "a".repeat(64) },
        },
        coverage: {
          layer: "db-keys",
          matched: 1,
          total: 1,
          required: { session: true, contact: false, message: false },
          ok: false,
        },
        provider: { id: "fake-config-cipher", version: "1.0.0" },
        candidates: 1,
        versionUnknown: false,
      };
    },
  });
  const result = await handler.handle({
    method: "keys.acquire",
    params: {
      accountDir: "C:\account",
      wechatVersion: "4.2.0.53",
      timeoutMs: 2_000,
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.data.provider.id, "fake-config-cipher");
  assert.equal(calls[0].accountDir, "C:\account");
  assert.equal(calls[0].wechatVersion, "4.2.0.53");
  assert.equal(calls[0].timeoutMs, 2_000);
});

test("returns a stable keys.acquire error without leaking key material", async () => {
  const handler = createHandler({
    keyAcquirer: async () => {
      const error = new Error("scan failed");
      error.code = "KEY_PROVIDER_ACQUIRE_FAILED";
      throw error;
    },
  });
  const result = await handler.handle({
    method: "keys.acquire",
    params: { accountDir: "C:\account" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "KEY_PROVIDER_ACQUIRE_FAILED");
  assert.equal(JSON.stringify(result).includes("a".repeat(64)), false);
});

test("routes keys.deriveImage through the injected deriver while idle", async () => {
  const calls = [];
  const handler = createHandler({
    imageKeyDeriver: (params) => {
      calls.push(params);
      return {
        imageKeys: { xorKey: 1, aesKey: "0123456789abcdef" },
        templateCount: 2,
        reason: "derived",
      };
    },
  });
  const result = await handler.handle({
    method: "keys.deriveImage",
    params: { accountDir: "C:/account" },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.data.imageKeys, {
    xorKey: 1,
    aesKey: "0123456789abcdef",
  });
  assert.equal(calls[0].accountDir, "C:/account");
  assert.equal(calls[0].kvcommRoot, undefined, "no root passed stays undefined");

  const withRoot = await handler.handle({
    method: "keys.deriveImage",
    params: {
      accountDir: "C:/account",
      kvcommRoot: "C:/Users/u/AppData/Roaming/Tencent/xwechat",
    },
  });
  assert.equal(withRoot.ok, true);
  assert.equal(
    calls[1].kvcommRoot,
    "C:/Users/u/AppData/Roaming/Tencent/xwechat",
    "an absolute kvcomm root is forwarded",
  );
  const relative = await handler.handle({
    method: "keys.deriveImage",
    params: { accountDir: "C:/account", kvcommRoot: "relative/path" },
  });
  assert.equal(relative.ok, true);
  assert.equal(calls[2].kvcommRoot, undefined, "a relative root is ignored");

  const missing = await handler.handle({
    method: "keys.deriveImage",
    params: {},
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "INVALID_ARGUMENT");
});

test("returns a stable keys.deriveImage error without leaking key material", async () => {
  const handler = createHandler({
    imageKeyDeriver: () => {
      throw new Error("derive failed");
    },
  });
  const result = await handler.handle({
    method: "keys.deriveImage",
    params: { accountDir: "C:ccount" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "IMAGE_KEY_DERIVE_FAILED");
  assert.equal(JSON.stringify(result).includes("derive failed"), false);
});

test("keys.deriveImage derives from kvcomm file names on the default path", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "wechat-imgkey-svc-"));
  const previousAppData = process.env.APPDATA;
  t.after(() => {
    if (previousAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = previousAppData;
    fs.rmSync(base, { recursive: true, force: true });
  });
  process.env.APPDATA = base;

  const uin = "123456789";
  const wxid = "wxid_synth";
  const aesHex = crypto
    .createHash("md5")
    .update(`${uin}${wxid}`)
    .digest("hex")
    .slice(0, 16);
  const magic = Buffer.alloc(16);
  magic.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const cipher = crypto.createCipheriv(
    "aes-128-ecb",
    Buffer.from(aesHex, "ascii"),
    null,
  );
  cipher.setAutoPadding(false);
  const aesBlock = Buffer.concat([cipher.update(magic), cipher.final()]);
  const header = Buffer.alloc(15);
  header.set([0x07, 0x08, 0x56, 0x32, 0x08, 0x07], 0);
  header.writeUInt32LE(16, 6);
  header[14] = 1;
  const xorKey = 0x88;
  const template = Buffer.concat([
    header,
    aesBlock,
    Buffer.from([xorKey ^ 0xff, xorKey ^ 0xd9]),
  ]);

  const accountDir = path.join(base, "wxid_synth_ab12");
  const imgDir = path.join(accountDir, "msg", "attach", "x", "Img");
  fs.mkdirSync(imgDir, { recursive: true });
  fs.writeFileSync(path.join(imgDir, "abc_t.dat"), template);
  const kvDir = path.join(base, "Tencent", "xwechat", "net", "kvcomm");
  fs.mkdirSync(kvDir, { recursive: true });
  fs.writeFileSync(
    path.join(kvDir, `1_${uin}_1_1799999999_1_3600_input.statistic`),
    "",
  );

  const handler = createHandler();
  const result = await handler.handle({
    method: "keys.deriveImage",
    params: { accountDir },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.data.imageKeys, { xorKey, aesKey: aesHex });
  assert.equal(result.data.reason, "derived");
});

test("keys.deriveImage works under the minimal service env with an explicit root", async (t) => {
  // The service process gets no APPDATA; Main passes the kvcomm root instead.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "wechat-imgkey-env-"));
  const previousAppData = process.env.APPDATA;
  const previousProfile = process.env.USERPROFILE;
  t.after(() => {
    if (previousAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = previousAppData;
    if (previousProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousProfile;
    fs.rmSync(base, { recursive: true, force: true });
  });
  delete process.env.APPDATA;
  // Also drop the profile fallback so this test proves the explicit root path.
  process.env.USERPROFILE = "";

  const uin = "123456789";
  const wxid = "wxid_synth";
  const aesHex = crypto
    .createHash("md5")
    .update(`${uin}${wxid}`)
    .digest("hex")
    .slice(0, 16);
  const magic = Buffer.alloc(16);
  magic.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const cipher = crypto.createCipheriv(
    "aes-128-ecb",
    Buffer.from(aesHex, "ascii"),
    null,
  );
  cipher.setAutoPadding(false);
  const header = Buffer.alloc(15);
  header.set([0x07, 0x08, 0x56, 0x32, 0x08, 0x07], 0);
  header.writeUInt32LE(16, 6);
  header[14] = 1;
  const xorKey = 0x88;
  const accountDir = path.join(base, "wxid_synth_ab12");
  const imgDir = path.join(accountDir, "msg", "attach", "x", "Img");
  fs.mkdirSync(imgDir, { recursive: true });
  fs.writeFileSync(
    path.join(imgDir, "abc_t.dat"),
    Buffer.concat([
      header,
      Buffer.concat([cipher.update(magic), cipher.final()]),
      Buffer.from([xorKey ^ 0xff, xorKey ^ 0xd9]),
    ]),
  );
  const kvcommRoot = path.join(base, "Tencent", "xwechat");
  const kvDir = path.join(kvcommRoot, "net", "kvcomm");
  fs.mkdirSync(kvDir, { recursive: true });
  fs.writeFileSync(
    path.join(kvDir, `1_${uin}_1_1799999999_1_3600_input.statistic`),
    "",
  );

  const handler = createHandler();
  const withoutRoot = await handler.handle({
    method: "keys.deriveImage",
    params: { accountDir },
  });
  assert.equal(withoutRoot.ok, true);
  assert.equal(
    withoutRoot.data.reason,
    "no-kvcomm",
    "without APPDATA and without an explicit root nothing is derivable",
  );

  const result = await handler.handle({
    method: "keys.deriveImage",
    params: { accountDir, kvcommRoot },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.data.imageKeys, { xorKey, aesKey: aesHex });
});

function contactPreflight(overrides = {}) {
  return {
    layer: "db-keys",
    matched: 3,
    total: 3,
    missing: [],
    invalid: [],
    skipped: [],
    required: { session: true, contact: true, message: true },
    ok: true,
    partial: false,
    ...overrides,
  };
}

/** A raw contact row shaped like the vendored reader output. */
function contactRow(overrides = {}) {
  return {
    username: "wxid_fixture_contact",
    alias: "",
    nick_name: "",
    remark: "",
    description: "never crosses the channel",
    displayName: "",
    avatarUrl: "/api/avatar?user=wxid_fixture_contact",
    sessionType: "private",
    ...overrides,
  };
}

async function connectedContactHandler({ rows = [], preflight, listContacts, contactAvatar } = {}) {
  const calls = { listContacts: 0, contactAvatar: [] };
  const fake = fakeReal({
    preflight: preflight ?? (() => contactPreflight()),
    async listContacts() {
      calls.listContacts += 1;
      return listContacts ? listContacts() : rows;
    },
    async contactAvatar(username) {
      calls.contactAvatar.push(username);
      return contactAvatar ? contactAvatar(username) : null;
    },
  });
  const handler = createHandler({ realFactory: () => fake.instance });
  const connected = await handler.handle({
    method: "connection.connect",
    params: connectionPayload(),
  });
  assert.equal(connected.ok, true, JSON.stringify(connected));
  return { handler, calls };
}

test("maps contact rows to bounded summaries", async () => {
  const { handler } = await connectedContactHandler({
    rows: [
      contactRow({
        username: " wxid_alice ",
        displayName: " Alice Display ",
        remark: " Alice Remark ",
        nick_name: " Alice ",
        alias: " alice-alias ",
        description: "private note",
      }),
      contactRow({
        username: "wxid_bob",
        displayName: "",
        remark: "",
        nick_name: "Bob Nick",
        alias: "",
      }),
      contactRow({ username: "  ", nick_name: "Ghost" }),
      contactRow({
        username: "wxid_carol",
        displayName: "",
        remark: "   ",
        nick_name: "  ",
        alias: " ",
      }),
    ],
  });
  const result = await handler.handle({ method: "contacts.list", params: {} });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.data.contacts, [
    {
      id: "wxid_alice",
      username: "wxid_alice",
      displayName: "Alice Display",
      remark: "Alice Remark",
      nickname: "Alice",
      alias: "alice-alias",
      kind: "direct",
      sortLetter: "A",
      sortKey: "Alice Display",
    },
    {
      id: "wxid_bob",
      username: "wxid_bob",
      displayName: "Bob Nick",
      nickname: "Bob Nick",
      kind: "direct",
      sortLetter: "B",
      sortKey: "Bob Nick",
    },
    {
      id: "wxid_carol",
      username: "wxid_carol",
      displayName: "wxid_carol",
      kind: "direct",
      sortLetter: "W",
      sortKey: "wxid_carol",
    },
  ]);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("private note"), false);
  assert.equal(serialized.includes("avatar"), false);
});

test("filters contacts case-insensitively across the five display fields", async () => {
  const { handler } = await connectedContactHandler({
    rows: [
      contactRow({ username: "wxid_1", displayName: "ACME Customer A" }),
      contactRow({ username: "wxid_2", displayName: "Customer B", remark: "Acme Remark" }),
      contactRow({ username: "wxid_3", displayName: "Customer C", nick_name: "ACME Nick" }),
      contactRow({ username: "wxid_4", displayName: "Customer D", alias: "acme-alias" }),
      contactRow({ username: "wxid_acme_5", displayName: "Customer E" }),
      contactRow({ username: "wxid_6", displayName: "Other" }),
    ],
  });
  const result = await handler.handle({
    method: "contacts.list",
    params: { query: "  ACME  " },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(
    result.data.contacts.map((contact) => contact.id),
    ["wxid_1", "wxid_2", "wxid_3", "wxid_4", "wxid_acme_5"],
  );
});

test("clamps contact limits and applies the query before the cap", async () => {
  const rows = Array.from({ length: 600 }, (_, index) =>
    contactRow({ username: `wxid_c${index}`, displayName: `Contact ${index}` }),
  );
  const { handler } = await connectedContactHandler({ rows });

  const fallback = await handler.handle({ method: "contacts.list", params: {} });
  assert.equal(fallback.ok, true, JSON.stringify(fallback));
  assert.equal(fallback.data.contacts.length, 200);

  const capped = await handler.handle({ method: "contacts.list", params: { limit: 1000 } });
  assert.equal(capped.data.contacts.length, 500);

  const floor = await handler.handle({ method: "contacts.list", params: { limit: 0 } });
  assert.equal(floor.data.contacts.length, 1);

  const short = await handler.handle({ method: "contacts.list", params: { limit: 3 } });
  assert.equal(short.data.contacts.length, 3);

  const late = await handler.handle({
    method: "contacts.list",
    params: { query: "Contact 599", limit: 1 },
  });
  assert.deepEqual(late.data.contacts.map((contact) => contact.id), ["wxid_c599"]);
});

test("returns contact coverage from preflight", async () => {
  const expected = contactPreflight({
    matched: 4,
    total: 5,
    missing: ["message/message_0.db"],
    partial: true,
  });
  const { handler } = await connectedContactHandler({
    rows: [contactRow({ username: "wxid_1", displayName: "Contact 1" })],
    preflight: () => expected,
  });
  const result = await handler.handle({ method: "contacts.list", params: {} });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.data.coverage, expected);
  assert.equal(result.data.nextCursor, null);
});

test("fails contact reads with stable key codes and no rows", async () => {
  const missing = await connectedContactHandler({
    rows: [contactRow({ username: "wxid_1", displayName: "Contact 1" })],
    preflight: () =>
      contactPreflight({
        matched: 2,
        ok: false,
        partial: true,
        missing: ["contact/contact.db"],
        required: { session: true, contact: false, message: true },
      }),
  });
  const missingResult = await missing.handler.handle({
    method: "contacts.list",
    params: {},
  });
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.error.code, "WECHAT_KEY_PARTIAL");
  assert.equal(missingResult.data, undefined);
  assert.equal(missing.calls.listContacts, 0);

  const invalid = await connectedContactHandler({
    rows: [contactRow({ username: "wxid_1", displayName: "Contact 1" })],
    preflight: () =>
      contactPreflight({
        matched: 2,
        ok: false,
        partial: true,
        invalid: ["contact/contact.db"],
        required: { session: true, contact: false, message: true },
      }),
  });
  const invalidResult = await invalid.handler.handle({
    method: "contacts.list",
    params: {},
  });
  assert.equal(invalidResult.ok, false);
  assert.equal(invalidResult.error.code, "WECHAT_KEY_INVALID");
  assert.equal(invalidResult.data, undefined);
  assert.equal(invalid.calls.listContacts, 0);
});

test("serves synthetic contacts from the fixture harness without coverage", async () => {
  const handler = createHandler();
  const idle = await handler.handle({ method: "contacts.list", params: {} });
  assert.equal(idle.ok, false);
  assert.equal(idle.error.code, "WECHAT_NOT_CONNECTED");

  await handler.handle({ method: "connection.connect", params: { fixture: true } });
  const result = await handler.handle({ method: "contacts.list", params: {} });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.data.contacts, [
    {
      id: "wxid_fixture_friend",
      username: "wxid_fixture_friend",
      displayName: "示例客户",
      remark: "示例客户",
      nickname: "示例好友",
      alias: "fixture-friend",
      kind: "direct",
      sortLetter: "#",
      sortKey: "示例客户",
    },
    {
      id: "88888888@chatroom",
      username: "88888888@chatroom",
      displayName: "示例群聊",
      nickname: "示例群聊",
      kind: "group",
      sortLetter: "#",
      sortKey: "示例群聊",
    },
    {
      id: "gh_fixture_official",
      username: "gh_fixture_official",
      displayName: "示例公众号",
      nickname: "示例公众号",
      kind: "official",
      sortLetter: "#",
      sortKey: "示例公众号",
    },
  ]);
  assert.equal(result.data.coverage, undefined);
  assert.equal(result.data.nextCursor, null);

  const search = await handler.handle({
    method: "contacts.list",
    params: { query: "群聊" },
  });
  assert.deepEqual(search.data.contacts.map((contact) => contact.username), [
    "88888888@chatroom",
  ]);
});

test("contacts.avatar returns a bounded local image or null", async () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(16, 1),
  ]);
  const { handler, calls } = await connectedContactHandler({
    contactAvatar: async (username) => (username === "wxid_empty" ? null : png),
  });
  const avatar = await handler.handle({
    method: "contacts.avatar",
    params: { username: " wxid_alice " },
  });
  assert.equal(avatar.ok, true, JSON.stringify(avatar));
  assert.equal(avatar.data.avatar.mime, "image/png");
  assert.equal(avatar.data.avatar.bytes, png.length);
  assert.ok(avatar.data.avatar.dataUrl.startsWith("data:image/png;base64,"));
  assert.deepEqual(calls.contactAvatar, ["wxid_alice"]);
  const serialized = JSON.stringify(avatar);
  assert.equal(serialized.includes("/tmp/"), false);
  assert.equal(serialized.includes("avatarUrl"), false);

  const empty = await handler.handle({
    method: "contacts.avatar",
    params: { username: "wxid_empty" },
  });
  assert.equal(empty.ok, true);
  assert.equal(empty.data.avatar, null);

  const invalid = await handler.handle({
    method: "contacts.avatar",
    params: { username: "   " },
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, "INVALID_ARGUMENT");
});

test("contacts.avatar rejects oversized or non-image buffers and falls back to null", async () => {
  for (const buffer of [Buffer.alloc(512 * 1024 + 1, 1), Buffer.from("not an image")]) {
    const { handler } = await connectedContactHandler({
      contactAvatar: async () => buffer,
    });
    const avatar = await handler.handle({
      method: "contacts.avatar",
      params: { username: "wxid_alice" },
    });
    assert.equal(avatar.ok, true, JSON.stringify(avatar));
    assert.equal(avatar.data.avatar, null);
  }

  const fixture = createHandler();
  await fixture.handle({ method: "connection.connect", params: { fixture: true } });
  const none = await fixture.handle({
    method: "contacts.avatar",
    params: { username: "wxid_fixture_friend" },
  });
  assert.equal(none.ok, true);
  assert.equal(none.data.avatar, null);
});

test("maps contact reader failures to a stable error without details", async () => {
  const { handler } = await connectedContactHandler({
    listContacts() {
      const error = new Error(
        "raw sqlite detail: /tmp/wechat-account/contact/contact.db is busy",
      );
      error.code = "WECHAT_DB_BUSY";
      throw error;
    },
  });
  const result = await handler.handle({ method: "contacts.list", params: {} });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "WECHAT_DB_BUSY");
  assert.equal(result.error.message, "WeChat contacts could not be read");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("raw sqlite detail"), false);
  assert.equal(serialized.includes("/tmp/wechat-account"), false);

  const unexpected = await connectedContactHandler({
    listContacts() {
      throw new Error("unexpected failure with /tmp/private/path");
    },
  });
  const unexpectedResult = await unexpected.handler.handle({
    method: "contacts.list",
    params: {},
  });
  assert.equal(unexpectedResult.ok, false);
  assert.equal(unexpectedResult.error.code, "WECHAT_SERVICE_FAILED");
  assert.equal(
    JSON.stringify(unexpectedResult).includes("/tmp/private/path"),
    false,
  );
});

const TOOL_COVERAGE = { layer: "db-keys", matched: 2, total: 2 };
const TOOL_CONTACT_LIMIT_DEFAULT = 20;
const TOOL_CONTACT_LIMIT_MAX = 50;
const TOOL_SEARCH_LIMIT_DEFAULT = 10;
const TOOL_SEARCH_LIMIT_MAX = 20;
const TOOL_QUERY_MAX = 200;
const TOOL_SNIPPET_MAX = 200;

test("serves contact tool payloads with only id, title, and remark", async () => {
  const { handler, calls } = await connectedContactHandler({
    rows: [
      contactRow({
        username: " wxid_alice ",
        displayName: "Alice Display",
        remark: " Alice Remark ",
        nick_name: "Alice Nick",
        alias: "alice-alias",
        description: "never crosses the channel",
        avatarUrl: "/api/avatar?user=wxid_alice",
      }),
      contactRow({
        username: "wxid_bob",
        displayName: "",
        remark: "",
        nick_name: "Bob Nick",
        alias: "",
      }),
    ],
  });
  const result = await handler.handle({ method: "tools.list_contacts", params: {} });
  const payload = toolPayload(result);
  assert.deepEqual(payload.contacts, [
    { id: "wxid_alice", title: "Alice Display", remark: "Alice Remark" },
    { id: "wxid_bob", title: "Bob Nick" },
  ]);
  assert.equal(payload.truncated, false);
  assert.equal(payload.deliveredCount, undefined);
  assert.deepEqual(payload.coverage, TOOL_COVERAGE);
  assert.equal(calls.listContacts, 1);
  const serialized = result.data.text;
  for (const leak of [
    "never crosses the channel",
    "avatar",
    "description",
    "nick_name",
    "username",
    "displayName",
    "alias",
    KEY_HEX,
  ]) {
    assert.equal(serialized.includes(leak), false, leak);
  }
});

test("filters contact tool pages by query and clamps the limit", async () => {
  const rows = Array.from({ length: 60 }, (_, index) =>
    contactRow({ username: `wxid_c${index}`, displayName: `Contact ${index}` }),
  );
  const { handler, calls } = await connectedContactHandler({ rows });

  const fallback = toolPayload(
    await handler.handle({ method: "tools.list_contacts", params: {} }),
  );
  assert.equal(fallback.contacts.length, TOOL_CONTACT_LIMIT_DEFAULT);
  assert.equal(fallback.truncated, true, "60 matches fill the default window");
  assert.equal(fallback.deliveredCount, TOOL_CONTACT_LIMIT_DEFAULT);

  const capped = toolPayload(
    await handler.handle({ method: "tools.list_contacts", params: { limit: 999 } }),
  );
  assert.equal(capped.contacts.length, TOOL_CONTACT_LIMIT_MAX);
  assert.equal(capped.truncated, true);
  assert.equal(capped.deliveredCount, TOOL_CONTACT_LIMIT_MAX);

  const floor = toolPayload(
    await handler.handle({ method: "tools.list_contacts", params: { limit: 0 } }),
  );
  assert.equal(floor.contacts.length, 1);
  assert.equal(floor.truncated, true);
  assert.equal(floor.deliveredCount, 1);

  const filtered = toolPayload(
    await handler.handle({
      method: "tools.list_contacts",
      params: { query: "  CONTACT 59  ", limit: 1 },
    }),
  );
  assert.deepEqual(
    filtered.contacts.map((contact) => contact.id),
    ["wxid_c59"],
  );
  assert.equal(filtered.truncated, false);

  // "Contact 5" matches 5 and 50..59: eleven rows, so an eleven-row page is
  // exact and must not claim truncation.
  const exact = toolPayload(
    await handler.handle({
      method: "tools.list_contacts",
      params: { query: "contact 5", limit: 11 },
    }),
  );
  assert.equal(exact.contacts.length, 11);
  assert.equal(exact.truncated, false);
  assert.equal(exact.deliveredCount, undefined);
  assert.equal(calls.listContacts, 5);
});

test("slices contact tool queries at 200 characters", async () => {
  const displayName = `prefix${"z".repeat(300)}`;
  const { handler } = await connectedContactHandler({
    rows: [contactRow({ username: "wxid_long", displayName })],
  });
  const overlong = `prefix${"z".repeat(TOOL_QUERY_MAX - 6)}a${"z".repeat(10)}`;
  assert.ok(overlong.length > TOOL_QUERY_MAX);
  const payload = toolPayload(
    await handler.handle({
      method: "tools.list_contacts",
      params: { query: `  ${overlong}  ` },
    }),
  );
  // The slice keeps the first 200 trimmed characters, which still match.
  assert.deepEqual(
    payload.contacts.map((contact) => contact.id),
    ["wxid_long"],
  );
});

test("mirrors contact key errors on the contact tool", async () => {
  const invalid = await connectedContactHandler({
    rows: [contactRow({ username: "wxid_1", displayName: "Contact 1" })],
    preflight: () =>
      contactPreflight({
        ok: false,
        partial: true,
        invalid: ["contact/contact.db"],
        required: { session: true, contact: false, message: true },
      }),
  });
  const invalidResult = await invalid.handler.handle({
    method: "tools.list_contacts",
    params: {},
  });
  assert.equal(invalidResult.ok, false);
  assert.equal(invalidResult.error.code, "WECHAT_KEY_INVALID");
  assert.equal(invalid.calls.listContacts, 0);

  const missing = await connectedContactHandler({
    rows: [contactRow({ username: "wxid_1", displayName: "Contact 1" })],
    preflight: () =>
      contactPreflight({
        ok: false,
        partial: true,
        missing: ["contact/contact.db"],
        required: { session: true, contact: false, message: true },
      }),
  });
  const missingResult = await missing.handler.handle({
    method: "tools.list_contacts",
    params: {},
  });
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.error.code, "WECHAT_KEY_PARTIAL");
  assert.equal(missing.calls.listContacts, 0);
});

test("maps contact tool reader failures to a stable error without details", async () => {
  const { handler } = await connectedContactHandler({
    listContacts() {
      const error = new Error(
        "raw sqlite detail: /tmp/wechat-account/contact/contact.db is busy",
      );
      error.code = "WECHAT_DB_BUSY";
      throw error;
    },
  });
  const result = await handler.handle({ method: "tools.list_contacts", params: {} });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "WECHAT_DB_BUSY");
  assert.equal(result.error.message, "WeChat contacts could not be read");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("raw sqlite detail"), false);
  assert.equal(serialized.includes("/tmp/wechat-account"), false);
});

test("serves synthetic contacts from the fixture harness on the contact tool", async () => {
  const handler = createHandler();
  await handler.handle({ method: "connection.connect", params: { fixture: true } });
  const payload = toolPayload(
    await handler.handle({ method: "tools.list_contacts", params: {} }),
  );
  assert.deepEqual(payload, {
    contacts: [
      { id: "wxid_fixture_friend", title: "示例客户", remark: "示例客户" },
      { id: "88888888@chatroom", title: "示例群聊" },
      { id: "gh_fixture_official", title: "示例公众号" },
    ],
    truncated: false,
  });
  const filtered = toolPayload(
    await handler.handle({ method: "tools.list_contacts", params: { query: "公众号" } }),
  );
  assert.deepEqual(
    filtered.contacts.map((contact) => contact.id),
    ["gh_fixture_official"],
  );
});

test("caps contact tool text at 64 KiB with deliveredCount", async () => {
  const rows = Array.from({ length: TOOL_CONTACT_LIMIT_MAX }, (_, index) =>
    contactRow({
      // `id` is the addressing key and stays uncapped: with title and remark
      // clipped to 200 chars, only long rows can still saturate the budget.
      username: `wxid_${index}_${"u".repeat(1000)}`,
      displayName: "客".repeat(4000),
      remark: "客".repeat(4000),
    }),
  );
  const { handler } = await connectedContactHandler({ rows });
  const result = await handler.handle({
    method: "tools.list_contacts",
    params: { limit: TOOL_CONTACT_LIMIT_MAX },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(Buffer.byteLength(result.data.text, "utf8") <= TOOL_TEXT_CAP_BYTES);
  const payload = JSON.parse(result.data.text);
  assert.equal(payload.truncated, true);
  assert.ok(payload.deliveredCount > 0);
  assert.ok(payload.deliveredCount < TOOL_CONTACT_LIMIT_MAX);
  assert.equal(payload.contacts.length, payload.deliveredCount);
  assert.ok(
    payload.contacts.every(
      (contact) =>
        contact.title.length === TOOL_TITLE_MAX && contact.remark.length === TOOL_TITLE_MAX,
    ),
    "title and remark clip silently at 200 chars",
  );
});

test("serves message-search tool payloads with mapped FTS hits", async () => {
  const rows = [
    {
      time: 1_796_000_300,
      sessionId: "产品交流群",
      sessionIdRaw: "group-product",
      sessionTitle: "产品交流群",
      sender: "客户 B",
      content: "帮我留两件。",
    },
    {
      time: 1_796_000_200,
      sessionId: "会话 4",
      sessionIdRaw: "",
      sessionTitle: "",
      sender: "未知",
      content: "这段没有会话标识",
    },
    {
      time: 1_796_000_100,
      sessionId: "客户 A",
      sessionIdRaw: "direct-customer-a",
      sessionTitle: "客户 A",
      sender: "客户 A",
      content: "长".repeat(250),
    },
  ];
  const { handler, calls } = await connectedMessageSearchHandler({ rows });
  const result = await handler.handle({
    method: "tools.search_messages",
    params: { query: "  货  ", limit: 2 },
  });
  const payload = toolPayload(result);
  assert.deepEqual(calls.searchMessages, [["货", 3]]);
  assert.equal(payload.messages.length, 2);
  assert.deepEqual(payload.messages[0], {
    sessionId: "group-product",
    sessionTitle: "产品交流群",
    sender: "客户 B",
    text: "帮我留两件。",
    createdAt: 1_796_000_300_000,
  });
  assert.equal(payload.messages[1].sessionId, "direct-customer-a");
  assert.equal(payload.messages[1].text.length, TOOL_SNIPPET_MAX);
  assert.equal(payload.messages[1].createdAt, 1_796_000_100_000);
  assert.deepEqual(payload.coverage, TOOL_COVERAGE);
  assert.equal(payload.truncated, false);
  assert.equal(payload.deliveredCount, undefined);
  const serialized = result.data.text;
  for (const leak of ["sessionIdRaw", "content", "未知", KEY_HEX]) {
    assert.equal(serialized.includes(leak), false, leak);
  }
});

test("orders message-search tool hits newest first before the limit", async () => {
  const rows = [
    {
      time: 1_796_000_100,
      sessionId: "客户 A",
      sessionIdRaw: "direct-customer-a",
      sessionTitle: "客户 A",
      sender: "客户 A",
      content: "最早的一条命中",
    },
    {
      time: 1_796_000_200,
      sessionId: "会话 4",
      sessionIdRaw: "",
      sessionTitle: "",
      sender: "未知",
      content: "没有会话标识的行不占窗口",
    },
    {
      time: 1_796_000_500,
      sessionId: "产品交流群",
      sessionIdRaw: "group-product",
      sessionTitle: "产品交流群",
      sender: "客户 B",
      content: "最新的一条命中",
    },
    {
      time: 1_796_000_400,
      sessionId: "客户 C",
      sessionIdRaw: "direct-customer-c",
      sessionTitle: "客户 C",
      sender: "客户 C",
      content: "次新的一条命中",
    },
    {
      time: 1_796_000_300,
      sessionId: "客户 D",
      sessionIdRaw: "direct-customer-d",
      sessionTitle: "客户 D",
      sender: "客户 D",
      content: "第三条命中",
    },
  ];
  const { handler, calls } = await connectedMessageSearchHandler({ rows });
  const capped = toolPayload(
    await handler.handle({
      method: "tools.search_messages",
      params: { query: "货", limit: 2 },
    }),
  );
  assert.deepEqual(
    capped.messages.map((message) => message.sessionId),
    ["group-product", "direct-customer-c"],
  );
  assert.deepEqual(
    capped.messages.map((message) => message.createdAt),
    [1_796_000_500_000, 1_796_000_400_000],
  );
  assert.equal(capped.truncated, true, "rows beyond the limit flag the window");
  assert.equal(capped.deliveredCount, 2);

  const full = toolPayload(
    await handler.handle({
      method: "tools.search_messages",
      params: { query: "货", limit: 20 },
    }),
  );
  assert.deepEqual(
    full.messages.map((message) => message.createdAt),
    [1_796_000_500_000, 1_796_000_400_000, 1_796_000_300_000, 1_796_000_100_000],
  );
  assert.equal(full.truncated, false);
  assert.equal(full.deliveredCount, undefined);
  assert.deepEqual(calls.searchMessages, [
    ["货", 3],
    ["货", 21],
  ]);
});

test("flags a saturated message-search window and delivers the newest page", async () => {
  // The reader is asked for one row past the limit; exactly `limit + 1` rows
  // come back, so the page is saturated even though an exact page is not.
  const rows = [
    {
      time: 1_796_000_500,
      sessionId: "产品交流群",
      sessionIdRaw: "group-product",
      sessionTitle: "产品交流群",
      sender: "客户 B",
      content: "最新的一条命中",
    },
    {
      time: 1_796_000_100,
      sessionId: "客户 A",
      sessionIdRaw: "direct-customer-a",
      sessionTitle: "客户 A",
      sender: "客户 A",
      content: "最早的一条命中",
    },
    {
      time: 1_796_000_300,
      sessionId: "客户 D",
      sessionIdRaw: "direct-customer-d",
      sessionTitle: "客户 D",
      sender: "客户 D",
      content: "第三条命中",
    },
  ];
  const { handler, calls } = await connectedMessageSearchHandler({
    rows,
    pageByLimit: true,
  });
  const payload = toolPayload(
    await handler.handle({
      method: "tools.search_messages",
      params: { query: "货", limit: 2 },
    }),
  );
  assert.deepEqual(calls.searchMessages, [["货", 3]]);
  assert.equal(payload.messages.length, 2);
  assert.equal(payload.truncated, true);
  assert.equal(payload.deliveredCount, 2);
  assert.deepEqual(
    payload.messages.map((message) => message.createdAt),
    [1_796_000_500_000, 1_796_000_300_000],
    "the newest hits survive the limit",
  );
});

test("leaves an exact message-search page unflagged", async () => {
  const rows = [
    {
      time: 1_796_000_200,
      sessionId: "产品交流群",
      sessionIdRaw: "group-product",
      sessionTitle: "产品交流群",
      sender: "客服",
      content: "有货，今天可以发。",
    },
    {
      time: 1_796_000_100,
      sessionId: "产品交流群",
      sessionIdRaw: "group-product",
      sessionTitle: "产品交流群",
      sender: "客户 A",
      content: "这个型号还有货吗？",
    },
  ];
  const { handler, calls } = await connectedMessageSearchHandler({
    rows,
    pageByLimit: true,
  });
  const payload = toolPayload(
    await handler.handle({
      method: "tools.search_messages",
      params: { query: "货", limit: 2 },
    }),
  );
  assert.deepEqual(calls.searchMessages, [["货", 3]]);
  assert.equal(payload.messages.length, 2);
  assert.equal(payload.truncated, false, "an unsaturated window is not truncated");
  assert.equal(payload.deliveredCount, undefined);
});

test("returns an empty message-search tool text for an empty query without reading", async () => {
  const { handler, calls } = await connectedMessageSearchHandler();
  const payload = toolPayload(
    await handler.handle({
      method: "tools.search_messages",
      params: { query: "   ", limit: 5 },
    }),
  );
  assert.deepEqual(payload, { messages: [], truncated: false });
  assert.deepEqual(calls.searchMessages, []);
  assert.equal(calls.hasMessageFts, 0);
  assert.equal(calls.preflight, 0);
});

test("clamps message-search tool limits and slices the query at 200 characters", async () => {
  const { handler, calls } = await connectedMessageSearchHandler();
  for (const params of [
    { query: "货" },
    { query: "货", limit: 999 },
    { query: "货", limit: 0 },
    { query: "货", limit: 3 },
  ]) {
    const page = await handler.handle({ method: "tools.search_messages", params });
    assert.equal(page.ok, true, JSON.stringify(page));
  }
  const overlong = `${"搜".repeat(TOOL_QUERY_MAX + 50)}`;
  const sliced = await handler.handle({
    method: "tools.search_messages",
    params: { query: `  ${overlong}  ` },
  });
  assert.equal(sliced.ok, true, JSON.stringify(sliced));
  assert.deepEqual(calls.searchMessages, [
    // The tool asks for one row past the limit so saturation is detectable.
    ["货", TOOL_SEARCH_LIMIT_DEFAULT + 1],
    ["货", TOOL_SEARCH_LIMIT_MAX + 1],
    ["货", 2],
    ["货", 4],
    ["搜".repeat(TOOL_QUERY_MAX), TOOL_SEARCH_LIMIT_DEFAULT + 1],
  ]);
});

test("reports a missing message-search index on the search tool", async () => {
  const { handler, calls } = await connectedMessageSearchHandler({ hasMessageFts: false });
  const result = await handler.handle({
    method: "tools.search_messages",
    params: { query: "货" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "WECHAT_INDEX_NOT_READY");
  // The hint stays generic: no database path or file name reaches the model.
  assert.equal(JSON.stringify(result).includes("message_fts.db"), false);
  assert.deepEqual(calls.searchMessages, []);
});

test("reports an undecryptable message-search index without searching on the search tool", async () => {
  const { handler, calls } = await connectedMessageSearchHandler({
    preflight: messageSearchPreflight({ invalid: ["message/message_fts.db"] }),
  });
  const result = await handler.handle({
    method: "tools.search_messages",
    params: { query: "货" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "WECHAT_INDEX_NOT_READY");
  assert.equal(JSON.stringify(result).includes("message_fts.db"), false);
  assert.equal(calls.hasMessageFts, 0);
  assert.deepEqual(calls.searchMessages, []);
});

test("mirrors the message-key preflight on the search tool", async () => {
  const invalid = await connectedMessageSearchHandler({
    preflight: messageSearchPreflight({
      requiredMessage: false,
      invalid: ["message/message_0.db"],
    }),
  });
  const invalidResult = await invalid.handler.handle({
    method: "tools.search_messages",
    params: { query: "货" },
  });
  assert.equal(invalidResult.ok, false);
  assert.equal(invalidResult.error.code, "WECHAT_KEY_INVALID");
  assert.equal(invalid.calls.hasMessageFts, 0);
  assert.deepEqual(invalid.calls.searchMessages, []);

  const partial = await connectedMessageSearchHandler({
    preflight: messageSearchPreflight({
      requiredMessage: false,
      missing: ["message/message_0.db"],
    }),
  });
  const partialResult = await partial.handler.handle({
    method: "tools.search_messages",
    params: { query: "货" },
  });
  assert.equal(partialResult.ok, false);
  assert.equal(partialResult.error.code, "WECHAT_KEY_PARTIAL");
  assert.equal(partial.calls.hasMessageFts, 0);
  assert.deepEqual(partial.calls.searchMessages, []);
});

test("maps message-search adapter failures to stable errors without details", async () => {
  const failingFts = fakeReal({
    preflight: messageSearchPreflight,
    async hasMessageFts() {
      const error = new Error("cannot open /tmp/wechat-account/message/message_fts.db");
      error.code = "WECHAT_DB_BUSY";
      throw error;
    },
  });
  const ftsHandler = createHandler({ realFactory: () => failingFts.instance });
  await ftsHandler.handle({ method: "connection.connect", params: connectionPayload() });
  const ftsResult = await ftsHandler.handle({
    method: "tools.search_messages",
    params: { query: "货" },
  });
  assert.equal(ftsResult.ok, false);
  assert.equal(ftsResult.error.code, "WECHAT_DB_BUSY");
  assert.equal(JSON.stringify(ftsResult).includes("/tmp/wechat-account"), false);

  const failingSearch = fakeReal({
    preflight: messageSearchPreflight,
    async hasMessageFts() {
      return true;
    },
    async searchMessages() {
      const error = new Error(
        "raw sqlite detail at /tmp/wechat-account/message/message_0.db",
      );
      error.code = "WECHAT_DB_BUSY";
      throw error;
    },
  });
  const searchHandler = createHandler({ realFactory: () => failingSearch.instance });
  await searchHandler.handle({ method: "connection.connect", params: connectionPayload() });
  const searchResult = await searchHandler.handle({
    method: "tools.search_messages",
    params: { query: "货" },
  });
  assert.equal(searchResult.ok, false);
  assert.equal(searchResult.error.code, "WECHAT_DB_BUSY");
  assert.equal(searchResult.error.message, "WeChat data could not be read");
  assert.equal(JSON.stringify(searchResult).includes("raw sqlite detail"), false);
});

test("serves fixture message-search tool hits with session titles", async () => {
  const handler = createHandler();
  await handler.handle({ method: "connection.connect", params: { fixture: true } });
  const payload = toolPayload(
    await handler.handle({
      method: "tools.search_messages",
      params: { query: "货", limit: 20 },
    }),
  );
  assert.deepEqual(payload, {
    messages: [
      {
        sessionId: "group-product",
        sessionTitle: "产品交流群",
        sender: "客服",
        text: "有货，今天可以发。",
        createdAt: 1_796_000_200_000,
      },
      {
        sessionId: "group-product",
        sessionTitle: "产品交流群",
        sender: "客户 A",
        text: "这个型号还有货吗？",
        createdAt: 1_796_000_100_000,
      },
    ],
    truncated: false,
  });

  const capped = toolPayload(
    await handler.handle({
      method: "tools.search_messages",
      params: { query: "货", limit: 1 },
    }),
  );
  assert.equal(capped.messages.length, 1);
  assert.equal(capped.messages[0].createdAt, 1_796_000_200_000);
  assert.equal(capped.truncated, true, "the second fixture hit fills the window");
  assert.equal(capped.deliveredCount, 1);

  const blank = toolPayload(
    await handler.handle({
      method: "tools.search_messages",
      params: { query: "  " },
    }),
  );
  assert.deepEqual(blank, { messages: [], truncated: false });
});

test("caps message-search tool text at 64 KiB with deliveredCount", async () => {
  const rows = Array.from({ length: TOOL_SEARCH_LIMIT_MAX }, (_, index) => ({
    time: 1_796_000_000 + index,
    sessionId: "展示名",
    sessionIdRaw: `direct-${index}`,
    sessionTitle: "题".repeat(4000),
    sender: "sender",
    content: "x".repeat(300),
  }));
  const { handler } = await connectedMessageSearchHandler({ rows });
  const result = await handler.handle({
    method: "tools.search_messages",
    params: { query: "x", limit: TOOL_SEARCH_LIMIT_MAX },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(Buffer.byteLength(result.data.text, "utf8") <= TOOL_TEXT_CAP_BYTES);
  const payload = JSON.parse(result.data.text);
  assert.equal(payload.truncated, true);
  assert.ok(payload.deliveredCount > 0);
  assert.ok(payload.deliveredCount < TOOL_SEARCH_LIMIT_MAX);
  assert.equal(payload.messages.length, payload.deliveredCount);
  // Newest hits survive the cap and every snippet stays bounded.
  assert.equal(payload.messages[0].createdAt, 1_796_000_019_000);
  assert.ok(payload.messages.every((message) => message.text.length <= TOOL_SNIPPET_MAX));
});

/**
 * Real-shaped adapter for `sessions.list` with last-direction reads: two
 * private sessions whose latest message carries the direction, and an
 * optional session whose thread read throws.
 */
async function connectedDirectionHandler({ failingSessionId = null } = {}) {
  const calls = { listSessions: [], listMessages: [] };
  const { instance } = fakeReal({
    preflight: messagesPreflight,
    async listSessions(limit) {
      calls.listSessions.push(limit);
      return [
        sessionRow(0, { id: "direct-in" }),
        sessionRow(1, { id: "direct-out" }),
      ].slice(0, limit);
    },
    async listMessages(sessionId, limit) {
      calls.listMessages.push([sessionId, limit]);
      if (sessionId === failingSessionId) {
        throw Object.assign(new Error("thread is unreadable"), {
          code: "WECHAT_DB_BUSY",
        });
      }
      return [
        {
          localId: 1,
          serverId: "10",
          sender: sessionId === "direct-out" ? "account" : "peer",
          localType: 1,
          content: "the latest word",
          createTime: 1_796_000_000,
          isSend: sessionId === "direct-out",
        },
      ].slice(0, limit);
    },
  });
  const handler = createHandler({ realFactory: () => instance });
  const connected = await handler.handle({
    method: "connection.connect",
    params: connectionPayload(),
  });
  assert.equal(connected.ok, true, JSON.stringify(connected));
  return { handler, calls };
}

test("sessions.list fills the last message direction only when asked", async () => {
  const { handler, calls } = await connectedDirectionHandler();

  const plain = await handler.handle({ method: "sessions.list", params: { limit: 2 } });
  assert.equal(plain.ok, true, JSON.stringify(plain));
  assert.equal(
    "lastMessageIsSend" in plain.data.sessions[0],
    false,
    "the default page carries no direction",
  );
  assert.equal("lastMessageKind" in plain.data.sessions[1], false);
  assert.deepEqual(calls.listMessages, [], "a default read never opens a thread");

  const directed = await handler.handle({
    method: "sessions.list",
    params: { limit: 2, includeLastDirection: true },
  });
  assert.equal(directed.ok, true, JSON.stringify(directed));
  assert.deepEqual(
    calls.listMessages,
    [
      ["direct-in", 1],
      ["direct-out", 1],
    ],
    "one bounded latest-message read per returned row",
  );
  const [inbound, outbound] = directed.data.sessions;
  assert.equal(inbound.lastMessageIsSend, false);
  assert.equal(inbound.lastMessageKind, "text");
  assert.equal(outbound.lastMessageIsSend, true);
  assert.equal(outbound.lastMessageKind, "text");
});

test("a thread that cannot be read keeps its row without a direction", async () => {
  const { handler } = await connectedDirectionHandler({ failingSessionId: "direct-in" });
  const page = await handler.handle({
    method: "sessions.list",
    params: { limit: 2, includeLastDirection: true },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  const [failed, intact] = page.data.sessions;
  assert.equal(
    "lastMessageIsSend" in failed,
    false,
    "the failed row keeps the field absent instead of guessing",
  );
  assert.equal("lastMessageKind" in failed, false);
  assert.equal(intact.lastMessageIsSend, true, "the other row keeps its direction");
});

test("the direction fill only reads the returned page", async () => {
  const { handler, calls } = await connectedDirectionHandler();
  const page = await handler.handle({
    method: "sessions.list",
    params: { limit: 1, includeLastDirection: true },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  assert.equal(page.data.sessions.length, 1);
  assert.deepEqual(
    calls.listMessages,
    [["direct-in", 1]],
    "rows beyond the page are never read",
  );
});

test("fixture sessions derive the last direction from the store's latest row", async () => {
  const handler = createHandler();
  await handler.handle({ method: "connection.connect", params: { fixture: true } });

  const plain = await handler.handle({ method: "sessions.list", params: {} });
  assert.equal(plain.ok, true, JSON.stringify(plain));
  for (const session of plain.data.sessions) {
    assert.equal("lastMessageIsSend" in session, false, "no flag, no direction");
    assert.equal("lastMessageKind" in session, false);
  }

  const directed = await handler.handle({
    method: "sessions.list",
    params: { limit: 10, includeLastDirection: true },
  });
  assert.equal(directed.ok, true, JSON.stringify(directed));
  const byId = new Map(directed.data.sessions.map((session) => [session.id, session]));
  // Every fixture thread ends with a customer message; "客服" would mark the
  // account side.
  for (const id of ["group-product", "direct-customer-a", "official-notice"]) {
    assert.equal(byId.get(id).lastMessageIsSend, false, id);
    assert.equal(byId.get(id).lastMessageKind, "text", id);
  }
});

test("scope status reports capability booleans for the self-check", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wechat-scope-"));
  try {
    const { instance } = fakeReal({
      hasMessageFts: async () => true,
      hasMediaRoot: async () => false,
      ffmpegAvailable: () => true,
    });
    const handler = createHandler({ realFactory: () => instance });
    await handler.handle({
      method: "connection.connect",
      params: connectionPayload({ dataRoot: root }),
    });

    const result = await handler.handle({ method: "scope.status", params: {} });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.data.configured, true);
    assert.equal(result.data.fts, true);
    assert.equal(result.data.mediaRoot, false);
    assert.equal(result.data.ffmpeg, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("scope status degrades failing capability probes to not verified", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wechat-scope-"));
  try {
    const { instance } = fakeReal({
      hasMessageFts: async () => {
        throw new Error("fts probe failed");
      },
      hasMediaRoot: async () => {
        throw new Error("media probe failed");
      },
      ffmpegAvailable: () => {
        throw new Error("decoder probe failed");
      },
    });
    const handler = createHandler({ realFactory: () => instance });
    await handler.handle({
      method: "connection.connect",
      params: connectionPayload({ dataRoot: root }),
    });

    const result = await handler.handle({ method: "scope.status", params: {} });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.data.configured, true);
    assert.equal(result.data.fts, null);
    assert.equal(result.data.mediaRoot, null);
    assert.equal(result.data.ffmpeg, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("scope status requires a connection like every configured data read", async () => {
  const handler = createHandler();
  const result = await handler.handle({ method: "scope.status", params: {} });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "WECHAT_NOT_CONNECTED");
});
