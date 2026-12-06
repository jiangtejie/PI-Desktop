/**
 * Thread grouping, divider labels, and voice waveform bars.
 *
 * The visual rhythm of the reading pane is pure logic: which rows start a
 * sender run, where a time divider lands, and how the voice bubble's bars are
 * derived. Pinning it here keeps the thread's DOM/scroll lifecycle out of the
 * assertions.
 *
 * All messages are synthetic; no account data or real message bodies appear.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const T0 = Date.UTC(2026, 11, 5, 9, 42, 0);

function message(overrides = {}) {
  return {
    id: "m1",
    sessionId: "session-1",
    sender: "Li Wei",
    kind: "text",
    text: "hello",
    createdAt: T0,
    ...overrides,
  };
}

async function withModules(run) {
  const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { groupWechatMessages, MESSAGE_TIME_GAP_MS } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/wechat-message-groups.ts",
    );
    const { wechatDividerParts, wechatListTimeLabel } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/wechat-time.ts",
    );
    const { wechatVoiceBars } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/wechat-voice-bars.ts",
    );
    return await run({
      groupWechatMessages,
      MESSAGE_TIME_GAP_MS,
      wechatDividerParts,
      wechatListTimeLabel,
      wechatVoiceBars,
    });
  } finally {
    await server.close();
  }
}

test("a sender run keeps one head line and one divider", async () => {
  await withModules(({ groupWechatMessages }) => {
    const messages = [
      message({ id: "m1" }),
      message({ id: "m2", createdAt: T0 + 30_000 }),
      message({ id: "m3", createdAt: T0 + 60_000 }),
    ];
    const items = groupWechatMessages(messages);
    assert.deepEqual(
      items.map((item) => item.type),
      ["divider", "message", "message", "message"],
    );
    const rows = items.filter((item) => item.type === "message");
    assert.deepEqual(
      rows.map((row) => row.showHead),
      [true, false, false],
      "only the first row of a run carries the sender line",
    );
    assert.equal(items[0].at, T0);
  });
});

test("a five-minute gap starts a new block with its own divider and head", async () => {
  await withModules(({ groupWechatMessages, MESSAGE_TIME_GAP_MS }) => {
    const messages = [
      message({ id: "m1" }),
      message({ id: "m2", createdAt: T0 + MESSAGE_TIME_GAP_MS }),
    ];
    const items = groupWechatMessages(messages);
    assert.deepEqual(
      items.map((item) => item.type),
      ["divider", "message", "divider", "message"],
    );
    const rows = items.filter((item) => item.type === "message");
    assert.deepEqual(rows.map((row) => row.showHead), [true, true]);

    // One millisecond short of the gap stays in the same run.
    const short = groupWechatMessages([
      message({ id: "s1" }),
      message({ id: "s2", createdAt: T0 + MESSAGE_TIME_GAP_MS - 1 }),
    ]);
    assert.deepEqual(
      short.map((item) => item.type),
      ["divider", "message", "message"],
    );
  });
});

test("a sender or direction change within a run starts a new head line", async () => {
  await withModules(({ groupWechatMessages }) => {
    const messages = [
      message({ id: "m1", sender: "Li Wei", isSend: false }),
      message({ id: "m2", sender: "Chen Yu", isSend: false, createdAt: T0 + 1_000 }),
      message({ id: "m3", sender: "Chen Yu", isSend: true, createdAt: T0 + 2_000 }),
      message({ id: "m4", sender: "Chen Yu", isSend: true, createdAt: T0 + 3_000 }),
    ];
    const rows = groupWechatMessages(messages).filter((item) => item.type === "message");
    assert.deepEqual(rows.map((row) => row.showHead), [true, true, true, false]);
  });
});

test("a system notice carries no head line and breaks the run", async () => {
  await withModules(({ groupWechatMessages }) => {
    const messages = [
      message({ id: "m1" }),
      message({ id: "sys", kind: "other", text: "recalled", createdAt: T0 + 1_000 }),
      message({ id: "m3", createdAt: T0 + 2_000 }),
    ];
    const items = groupWechatMessages(messages);
    const rows = items.filter((item) => item.type === "message");
    assert.deepEqual(rows.map((row) => row.showHead), [true, false, true]);
    assert.equal(rows[1].message.kind, "other");
  });
});

test("a corrupt timestamp blocks the divider but never merges the run", async () => {
  await withModules(({ groupWechatMessages }) => {
    const items = groupWechatMessages([
      message({ id: "m1" }),
      message({ id: "bad", createdAt: 0 }),
      message({ id: "m3", createdAt: Number.NaN }),
    ]);
    assert.deepEqual(
      items.map((item) => item.type),
      ["divider", "message", "message", "message"],
      "invalid moments never claim a divider",
    );
    const rows = items.filter((item) => item.type === "message");
    assert.deepEqual(rows.map((row) => row.showHead), [true, true, true]);
  });
});

test("the session row label stays relative for today and yesterday", async () => {
  await withModules(({ wechatListTimeLabel }) => {
    const now = new Date(2026, 11, 5, 18, 0, 0).getTime();
    const today = new Date(2026, 11, 5, 9, 42, 0).getTime();
    const yesterday = new Date(2026, 11, 4, 21, 5, 0).getTime();
    const older = new Date(2026, 10, 28, 8, 0, 0).getTime();
    const words = { yesterday: "Yesterday" };

    assert.match(wechatListTimeLabel(today, "en", words, now), /9:42/);
    assert.equal(wechatListTimeLabel(yesterday, "en", words, now), "Yesterday");
    assert.match(wechatListTimeLabel(older, "en", words, now), /11\/28\/26/);
    assert.equal(wechatListTimeLabel(0, "en", words, now), null);
    assert.equal(wechatListTimeLabel(1e300, "en", words, now), null);
  });
});

test("divider parts stay relative for today and yesterday and absolute otherwise", async () => {
  await withModules(({ wechatDividerParts }) => {
    const now = new Date(2026, 11, 5, 18, 0, 0).getTime();
    const today = new Date(2026, 11, 5, 9, 42, 0).getTime();
    const yesterday = new Date(2026, 11, 4, 21, 5, 0).getTime();
    const older = new Date(2026, 10, 28, 8, 0, 0).getTime();

    const todayParts = wechatDividerParts(today, "en", now);
    assert.equal(todayParts.relative, "today");
    assert.match(todayParts.text, /9:42/);

    const yesterdayParts = wechatDividerParts(yesterday, "en", now);
    assert.equal(yesterdayParts.relative, "yesterday");

    const olderParts = wechatDividerParts(older, "en", now);
    assert.equal(olderParts.relative, null);
    assert.match(olderParts.text, /11\/28\/26/);

    for (const invalid of [0, -1, Number.NaN, 1e300]) {
      assert.equal(wechatDividerParts(invalid, "en", now), null, String(invalid));
    }
  });
});

test("voice bars are deterministic, bounded, and id-specific", async () => {
  await withModules(({ wechatVoiceBars }) => {
    const first = wechatVoiceBars("srv:10001");
    const again = wechatVoiceBars("srv:10001");
    const other = wechatVoiceBars("srv:10002");
    assert.deepEqual(first, again, "the same message id always paints the same bars");
    assert.notDeepEqual(first, other, "different rows get different waveforms");
    assert.equal(first.length, 17);
    assert.equal(wechatVoiceBars("id", 5).length, 5);
    for (const height of first) {
      assert.ok(Number.isInteger(height) && height >= 4 && height <= 15, String(height));
    }
  });
});
