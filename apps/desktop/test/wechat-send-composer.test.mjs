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
test("the send composer disables empty input and shows the verdict", async () => {
  const server = await createServer({ root: ROOT, configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, esbuild: { jsx: "automatic" }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { ThreadSendComposerView } = await server.ssrLoadModule("/src/features/wechat/conversations/ThreadSendComposer.tsx");
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } }, interpolation: { escapeValue: false } });
    const render = (props) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ThreadSendComposerView, { busy: false, onTextChange: () => undefined, onSend: () => undefined, ...props })));
    const empty = render({ text: "", status: null });
    assert.match(empty, /disabled=""/);
    assert.match(empty, /Type a reply/);
    const verdict = render({ text: "你好", status: "missing" });
    assert.doesNotMatch(verdict, /<button[^>]*disabled=""/);
    assert.match(verdict, /Not found in WeChat/);
  } finally { await server.close(); }
});
