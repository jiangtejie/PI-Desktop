/**
 * WeChat self-check projection and settings card.
 *
 * The builder is a pure projection of the connection status; the report is
 * stable support text that must never carry the data-root path, key material,
 * messages, or remote URLs. The card and the media error hint are rendered
 * through Vite SSR with the real English catalog.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const COVERAGE_OK = {
  layer: "passphrase",
  matched: 12,
  total: 12,
  missing: [],
  invalid: [],
  skipped: [],
  required: { session: true, contact: true, message: true },
  ok: true,
  partial: false,
};

const STATUS_OK = {
  state: "connected",
  configured: true,
  platformSupported: true,
  dataRoot: "C:\\Users\\secret\\xwechat_files",
  coverage: COVERAGE_OK,
  hasImageKeys: true,
};

const STATUS_PARTIAL = {
  ...STATUS_OK,
  coverage: {
    ...COVERAGE_OK,
    matched: 10,
    missing: ["message/message_1.db"],
    ok: false,
    partial: true,
  },
  hasImageKeys: false,
  secretBackend: "file_fallback",
};

const STATUS_ERROR = {
  ...STATUS_OK,
  state: "error",
  platformSupported: false,
  errorCode: "WECHAT_KEY_INVALID",
};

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
    const diagnostics = await server.ssrLoadModule(
      "/src/features/wechat/wechat-diagnostics.ts",
    );
    const { WechatDiagnosticsCard } = await server.ssrLoadModule(
      "/src/features/wechat/WechatDiagnosticsCard.tsx",
    );
    const { MediaErrorFrame } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/media-error-frame.tsx",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    const render = (Component, props = {}) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(Component, props),
        ),
      );
    return await run({ ...diagnostics, render, WechatDiagnosticsCard, MediaErrorFrame });
  } finally {
    await server.close();
  }
}

const DATA_OK = { fts: true, mediaRoot: true, ffmpeg: true };

test("a fully ready connection projects an ok self-check", async () => {
  await withModules(({ buildWechatDiagnostics, formatWechatDiagnosticReport }) => {
    const summary = buildWechatDiagnostics(STATUS_OK, DATA_OK);
    assert.equal(summary.level, "ok");
    assert.equal(summary.checks.length, 10, "seven connection checks plus three data checks");
    const report = formatWechatDiagnosticReport(STATUS_OK, summary, {
      appVersion: "0.25.0-beta.2",
      generatedAt: Date.UTC(2026, 11, 12, 9, 0),
      dataChecks: DATA_OK,
    });
    assert.match(report, /^WeChat self-check/m);
    assert.match(report, /App version: 0\.25\.0-beta\.2/);
    assert.match(report, /connection: ok \(connected\)/);
    assert.match(report, /keys: ok \(12\/12 verified/);
    assert.match(report, /image keys: ok \(present\)/);
    assert.match(report, /full-text search: ok \(index present\)/);
    assert.match(report, /local media: ok \(folders present\)/);
    assert.match(report, /video decode: ok \(available\)/);
    assert.match(report, /overall: ok/);
    assert.doesNotMatch(report, /xwechat_files|Users|secret/i);
  });
});

test("partial keys, missing image keys, and file key storage warn", async () => {
  await withModules(({ buildWechatDiagnostics, formatWechatDiagnosticReport }) => {
    const summary = buildWechatDiagnostics(STATUS_PARTIAL, DATA_OK);
    assert.equal(summary.level, "warn");
    const report = formatWechatDiagnosticReport(STATUS_PARTIAL, summary, {
      generatedAt: Date.UTC(2026, 11, 12, 9, 0),
      dataChecks: DATA_OK,
    });
    assert.match(report, /keys: warn \(10\/12 verified, 1 missing/);
    assert.match(report, /image keys: warn \(missing\)/);
    assert.match(report, /key storage: warn \(local encrypted file\)/);
  });
});

test("missing data capabilities warn without failing the core read path", async () => {
  await withModules(({ buildWechatDiagnostics, formatWechatDiagnosticReport }) => {
    const dataChecks = { fts: false, mediaRoot: null, ffmpeg: false };
    const summary = buildWechatDiagnostics(STATUS_OK, dataChecks);
    assert.equal(summary.level, "warn");
    assert.equal(
      summary.checks.find((check) => check.id === "fts")?.code,
      "WECHAT_INDEX_NOT_READY",
    );
    assert.equal(
      summary.checks.find((check) => check.id === "media")?.code,
      undefined,
    );
    const report = formatWechatDiagnosticReport(STATUS_OK, summary, {
      generatedAt: Date.UTC(2026, 11, 12, 9, 0),
      dataChecks,
    });
    assert.match(report, /full-text search: warn \(index missing\)/);
    assert.match(report, /local media: warn \(not checked\)/);
    assert.match(report, /video decode: warn \(missing\)/);
    assert.match(report, /overall: warn/);
  });
});

test("an error state and unsupported platform make the summary an error", async () => {
  await withModules(({ buildWechatDiagnostics, formatWechatDiagnosticReport }) => {
    const summary = buildWechatDiagnostics(STATUS_ERROR, DATA_OK);
    assert.equal(summary.level, "error");
    const report = formatWechatDiagnosticReport(STATUS_ERROR, summary, {
      generatedAt: Date.UTC(2026, 11, 12, 9, 0),
      dataChecks: DATA_OK,
    });
    assert.match(report, /platform: error \(unsupported\)/);
    assert.match(report, /last error: WECHAT_KEY_INVALID/);
    assert.match(report, /overall: error/);
  });
});

test("the settings card renders the checks with localized labels", async () => {
  await withModules(({ render, WechatDiagnosticsCard }) => {
    const html = render(WechatDiagnosticsCard, {
      status: STATUS_OK,
      appVersion: "0.25.0-beta.2",
      dataChecks: DATA_OK,
      onRefresh: () => undefined,
    });
    assert.match(html, /Diagnostics &amp; self-check/);
    assert.match(html, /Connection/);
    assert.match(html, /Key coverage/);
    assert.match(html, /Image keys/);
    assert.match(html, /Message search/);
    assert.match(html, /Local media/);
    assert.match(html, /Video\/HEVC decode/);
    assert.match(html, /Search index found/);
    assert.match(html, /Overall: OK/);
    assert.match(html, /Refresh &amp; check/);
    assert.match(html, /Copy report/);
    assert.doesNotMatch(html, /xwechat_files|Users/);
  });
});

test("a failed media row explains the local-cache and key actions", async () => {
  await withModules(({ render, MediaErrorFrame }) => {
    const missing = render(MediaErrorFrame, {
      code: "WECHAT_MEDIA_UNAVAILABLE",
      onRetry: () => undefined,
    });
    assert.match(missing, /not cached locally/);
    assert.match(missing, /Open it in WeChat, then Retry/);

    const key = render(MediaErrorFrame, {
      code: "WECHAT_IMAGE_KEY_REQUIRED",
      onRetry: () => undefined,
    });
    assert.match(key, /image key is missing/);
    assert.match(key, /Settings → WeChat/);

    const databaseKey = render(MediaErrorFrame, {
      code: "WECHAT_KEY_PARTIAL",
      onRetry: () => undefined,
    });
    assert.match(databaseKey, /database keys are incomplete/);
    assert.doesNotMatch(databaseKey, /image key is missing/);

    const unsupported = render(MediaErrorFrame, {
      code: "WECHAT_MEDIA_UNSUPPORTED",
      onRetry: () => undefined,
    });
    assert.doesNotMatch(unsupported, /not cached locally|image key is missing/);
  });
});
