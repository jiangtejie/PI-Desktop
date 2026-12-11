/**
 * Every suggestion failure reason maps to copy that ships in every locale.
 *
 * The composer resolves `WECHAT_SUGGEST_*` / connection codes through the
 * exported `suggestReasonCopyKey` switch instead of literal `t("…")` calls, so
 * the renderer-keys scan cannot see these keys, and the catalogs test only
 * proves the locales mirror English. Without this table-driven guard a typo in
 * the switch would ship a raw key on screen in all nine locales. A code
 * without a specific line returns `null`; the view then renders the generic
 * `privateDomain.send.suggestError` copy, which this suite also pins.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Every suggestion failure code the composer can receive today. */
const SUGGEST_ERROR_CODES = [
  "WECHAT_SUGGEST_UNAVAILABLE",
  "WECHAT_SUGGEST_CANCELLED",
  "WECHAT_SUGGEST_TIMEOUT",
  "WECHAT_SUGGEST_LIMIT",
  "WECHAT_SUGGEST_EMPTY",
  "WECHAT_SUGGEST_TOO_LONG",
  "WECHAT_SUGGEST_FAILED",
  "WECHAT_NOT_CONNECTED",
  "WECHAT_RESTARTING",
];

async function withSuggestReasonCopyKey(run) {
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
    const { suggestReasonCopyKey } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/ThreadSendComposer.tsx",
    );
    assert.equal(
      typeof suggestReasonCopyKey,
      "function",
      "the reason map is exported so this guard can see it",
    );
    return await run(suggestReasonCopyKey);
  } finally {
    await server.close();
  }
}

test("every suggestion failure code names its own copy in all nine catalogs", async () => {
  await withSuggestReasonCopyKey((suggestReasonCopyKey) => {
    const locales = Object.entries(catalogs);
    assert.equal(locales.length, 9, "all nine locales ship the copy");
    const keys = new Set();
    for (const code of SUGGEST_ERROR_CODES) {
      const key = suggestReasonCopyKey(code);
      assert.equal(
        typeof key,
        "string",
        `${code} falls through the map to the generic copy`,
      );
      assert.match(
        key,
        /^privateDomain\.send\.suggestReason\./,
        `${code} keeps its own reason line`,
      );
      keys.add(key);
      for (const [locale, catalog] of locales) {
        const copy = flattenCatalog(catalog)[key];
        assert.equal(
          typeof copy,
          "string",
          `${locale} is missing ${key} for ${code}`,
        );
        assert.ok(
          copy.trim().length > 0,
          `${locale} has blank copy for ${key} (${code})`,
        );
      }
    }
    assert.equal(
      keys.size,
      SUGGEST_ERROR_CODES.length,
      "no two codes share a reason line",
    );
  });
});

test("an unmapped code falls back to the generic copy in every locale", async () => {
  await withSuggestReasonCopyKey((suggestReasonCopyKey) => {
    for (const code of [
      "WECHAT_SUGGEST_PERMISSION_DENIED",
      "WECHAT_SUGGEST_SOMETHING_NEW",
    ]) {
      assert.equal(
        suggestReasonCopyKey(code),
        null,
        `${code} has no specific line yet; the view shows the generic copy`,
      );
    }
    const fallback = "privateDomain.send.suggestError";
    for (const [locale, catalog] of Object.entries(catalogs)) {
      const copy = flattenCatalog(catalog)[fallback];
      assert.equal(
        typeof copy,
        "string",
        `${locale} is missing the generic ${fallback}`,
      );
      assert.ok(
        copy.trim().length > 0,
        `${locale} has blank generic suggestion copy`,
      );
    }
  });
});
