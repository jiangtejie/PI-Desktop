/**
 * The thread's "Back to latest" threshold.
 *
 * The control appears only when the reader has scrolled away from the newest
 * message. The threshold is a pure predicate so the visibility rule is pinned
 * without a DOM scroll simulation.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("the away-from-latest threshold only trips past the boundary", async () => {
  const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { isAwayFromLatest, AWAY_FROM_LATEST_PX } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/thread-scroll.ts",
    );
    assert.equal(AWAY_FROM_LATEST_PX, 80);
    assert.equal(isAwayFromLatest(1000, 500, 500), false, "pinned to the bottom");
    assert.equal(isAwayFromLatest(1000, 420, 500), false, "exactly at the boundary");
    assert.equal(isAwayFromLatest(1000, 419, 500), true, "one pixel past the boundary");
    assert.equal(isAwayFromLatest(Number.NaN, 0, 500), false);
    assert.equal(isAwayFromLatest(1000, Number.NaN, 500), false);
    assert.equal(isAwayFromLatest(1000, 0, Number.NaN), false);
  } finally {
    await server.close();
  }
});
