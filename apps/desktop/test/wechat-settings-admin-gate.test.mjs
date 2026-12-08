/**
 * WeChat settings behind the unlocked-admin window.
 *
 * `WechatSettingsGateView` is the SSR seam: a locked administrator gets the
 * shared unlock card, a plain on-shift operator gets the forbidden notice and
 * no PIN field. Main re-checks the same rule on the IPC channels, so this view
 * is presentation only. Only synthetic session facts are used.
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

async function withGate(run) {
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
    const { WechatSettingsGateView } = await server.ssrLoadModule(
      "/src/features/wechat/WechatSettingsGate.tsx",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    const render = (props) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(WechatSettingsGateView, {
            busy: false,
            error: null,
            onUnlock: () => undefined,
            ...props,
          }),
        ),
      );
    return await run({ render });
  } finally {
    await server.close();
  }
}

test("a locked administrator gets the shared unlock card", async () => {
  await withGate(({ render }) => {
    const html = render({ isAdmin: true });
    assert.match(html, /Administrator settings are locked/);
    assert.match(html, /type="password"/);
    assert.match(html, />Unlock</);
    assert.doesNotMatch(html, /does not have access|permission/);
  });
});

test("a plain operator sees the forbidden notice and no PIN field", async () => {
  await withGate(({ render }) => {
    const html = render({ isAdmin: false });
    assert.doesNotMatch(html, /type="password"/);
    assert.doesNotMatch(html, /Administrator settings are locked/);
    assert.match(html, /team-settings-notice/);
  });
});
