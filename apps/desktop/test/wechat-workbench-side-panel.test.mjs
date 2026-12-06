/**
 * Workbench side panel presentation.
 *
 * `WorkbenchSidePanelView` is the SSR seam for the workbench's right rail: it
 * renders either the collapsed rail with both destinations or the open panel
 * with its two tabs, the collapse control, and the active mode's body. It owns
 * no state — the workbench holds `open`/`mode` — so every combination renders
 * from one prop set with the real English catalog.
 *
 * The assistant body keeps its own contract in `wechat-assistant-panel.test.mjs`;
 * this file pins the rail/tab chrome and that the open body shows only the
 * active mode's child.
 *
 * Only synthetic conversation summaries are used; no account data, keys, or
 * message bodies.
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

async function renderView(props) {
  const server = await createServer({ root: ROOT, configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, esbuild: { jsx: "automatic" }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { WorkbenchSidePanelView } = await server.ssrLoadModule("/src/features/wechat/conversations/WorkbenchSidePanel.tsx");
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } }, interpolation: { escapeValue: false } });
    return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(WorkbenchSidePanelView, props)));
  } finally {
    await server.close();
  }
}

const base = { open: false, mode: "issues", issueCount: 2, assistant: null, issues: null, onToggle: () => undefined, onModeChange: () => undefined };

test("the collapsed rail keeps both destinations", async () => {
  const html = await renderView(base);
  assert.match(html, /aria-label="Issues"/);
  assert.match(html, /aria-label="Assistant"/);
  assert.match(html, /workbench-side-rail-badge[^>]*>2/);
});

test("the open panel shows both tabs and the active mode content", async () => {
  const issues = createElement("div", { id: "issues-child" }, "issues");
  const html = await renderView({ ...base, open: true, issues });
  assert.match(html, /role="tab"/);
  assert.match(html, /aria-selected="true"[^>]*>Issues/);
  assert.match(html, /aria-selected="false"[^>]*>Assistant/);
  assert.match(html, /id="issues-child"/);
});

test("the open assistant tab shows only the assistant child", async () => {
  const assistant = createElement("div", { id: "assistant-child" }, "assistant");
  const issues = createElement("div", { id: "issues-child" }, "issues");
  const html = await renderView({ ...base, open: true, mode: "assistant", assistant, issues });
  assert.match(html, /aria-selected="false"[^>]*>Issues/);
  assert.match(html, /aria-selected="true"[^>]*>Assistant/);
  assert.match(html, /id="assistant-child"/);
  assert.doesNotMatch(html, /id="issues-child"/, "the inactive tab's body is not rendered");
  assert.match(html, /role="tabpanel"/, "the body is the tabs' panel");
});

test("an empty issue count drops the rail badge and the tab count", async () => {
  const collapsed = await renderView({ ...base, issueCount: 0 });
  assert.doesNotMatch(collapsed, /workbench-side-rail-badge/, "zero issues shows no badge");
  const open = await renderView({ ...base, open: true, issueCount: 0 });
  assert.doesNotMatch(open, /workbench-side-tab-count/, "zero issues shows no tab count");
});

test("the collapse control lives in the open panel's tab strip", async () => {
  const html = await renderView({ ...base, open: true });
  assert.match(html, /role="tablist"[\s\S]*aria-label="Collapse assistant"/);
  assert.match(html, /aria-label="Collapse assistant"/);
});
