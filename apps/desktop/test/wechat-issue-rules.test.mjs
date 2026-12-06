import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const T0 = Date.UTC(2026, 11, 6, 9, 0, 0);

async function withModules(run) {
  const server = await createServer({ root: ROOT, configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, esbuild: { jsx: "automatic" }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const segments = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/segments.ts");
    const similarity = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/similarity.ts");
    const settle = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/settle.ts");
    return await run({ ...segments, ...similarity, ...settle });
  } finally {
    await server.close();
  }
}

const msg = (id, sender, isSend, at, text = "") => ({ id, sessionId: "s1", sender, kind: "text", text, createdAt: at, isSend });

test("segments split on a fifteen-minute gap and cap each batch", async () => {
  await withModules(({ segmentMessages }) => {
    const rows = [msg("a", "Li", false, T0), msg("b", "Li", false, T0 + 60_000), msg("c", "Li", false, T0 + 16 * 60_000)];
    assert.deepEqual(segmentMessages(rows).map((batch) => batch.map((m) => m.id)), [["a", "b"], ["c"]]);
    const many = Array.from({ length: 250 }, (_, i) => msg(`m${i}`, "Li", false, T0 + i * 1000));
    const batches = segmentMessages(many);
    assert.equal(batches.length, 2);
    assert.equal(batches[0].length, 200);
  });
});

test("the watermark keeps the max moment and its ids", async () => {
  await withModules(({ nextWatermark }) => {
    const rows = [msg("a", "Li", false, T0), msg("b", "Li", false, T0 + 1000), msg("c", "Li", false, T0 + 1000)];
    assert.deepEqual(nextWatermark(rows), { watermarkMs: T0 + 1000, ids: ["b", "c"] });
    assert.deepEqual(nextWatermark([]), { watermarkMs: 0, ids: [] });
  });
});

test("settlement follows attribution, silence, and stalling", async () => {
  await withModules(({ settleIssues }) => {
    const open = (id, anchorAt, followUp = false, followUpAt) => ({
      id, sessionId: "s1", sessionTitle: "S", type: "inquiry", title: "T", summary: "S",
      status: "open", doubt: false, customers: ["Li"], anchorMessageId: "a", anchorAt,
      followUp, followUpAt, autoDone: false, reopenCount: 0, createdAt: anchorAt, updatedAt: anchorAt,
      evidence: [{ messageId: "a", role: "anchor", sender: "Li", snippet: "", createdAt: anchorAt }],
    });
    const replies = new Map([["s1", [msg("r", "Me", true, T0 + 3600_000)]]]);
    const [replied] = settleIssues([open("i1", T0)], replies, T0 + 2 * 3600_000, { autoCloseHours: 72, stalledDays: 14 });
    assert.equal(replied.followUp, true);
    assert.equal(replied.followUpAt, T0 + 3600_000);

    const [closed] = settleIssues([open("i2", T0, true, T0 + 3600_000)], new Map(), T0 + 74 * 3600_000, { autoCloseHours: 72, stalledDays: 14 });
    assert.equal(closed.status, "done");
    assert.equal(closed.autoDone, true);

    const [stalled] = settleIssues([open("i3", T0)], new Map(), T0 + 15 * 24 * 3600_000, { autoCloseHours: 72, stalledDays: 14 });
    assert.equal(stalled.status, "stalled");
  });
});

test("title similarity merges near duplicates only", async () => {
  await withModules(({ titleSimilarity }) => {
    assert.ok(titleSimilarity("尺码表发我一下", "帮我发一下尺码表") >= 0.4);
    assert.ok(titleSimilarity("尺码表发我一下", "退款进度到哪了") < 0.2);
  });
});
