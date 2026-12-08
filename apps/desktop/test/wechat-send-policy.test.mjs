import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { evaluateSendPolicy, SEND_POLICY_DEFAULTS } = await import(
  "../electron/main/wechat-send-policy.ts"
);
const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
const row = (status, extra = {}) => ({
  kind: "send", status, conversationId: "s1", createdAt: now - 1000, ...extra,
});
const ok = (rows, extra = {}) =>
  evaluateSendPolicy({ now, rows, sessionId: "s1", textHash: "h1", ...extra });

test("the daily cap counts today's verified sends only", () => {
  const today = Array.from({ length: SEND_POLICY_DEFAULTS.dailyLimit }, () => row("verified"));
  assert.deepEqual(ok(today), { ok: false, reason: "daily_limit" });
  const yesterday = Array.from({ length: 500 }, () =>
    row("verified", { createdAt: now - 25 * 60 * 60 * 1000 }),
  );
  assert.deepEqual(ok(yesterday), { ok: true });
});

test("the same-conversation burst and duplicate content are blocked", () => {
  const burst = Array.from({ length: 3 }, () => row("verified", { createdAt: now - 10_000 }));
  assert.deepEqual(ok(burst), { ok: false, reason: "burst" });
  const dup = Array.from({ length: 20 }, () =>
    row("verified", { conversationId: "other", textHash: "h1", createdAt: now - 60_000 }),
  );
  assert.deepEqual(ok(dup), { ok: false, reason: "duplicate" });
});

test("two consecutive missing sends halt until a reset, verified breaks the chain", () => {
  assert.deepEqual(ok([row("missing", { createdAt: now - 5000 }), row("missing", { createdAt: now - 3000 })]), {
    ok: false, reason: "halted",
  });
  assert.deepEqual(ok([row("missing", { createdAt: now - 5000 }), row("verified", { createdAt: now - 3000 }), row("missing", { createdAt: now - 1000 })]), { ok: true });
  assert.deepEqual(ok([row("missing", { createdAt: now - 5000 }), row("missing", { createdAt: now - 3000 })], { settings: { breakerResetAt: now - 2000 } }), { ok: true });
});
