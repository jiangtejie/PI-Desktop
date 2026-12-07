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

const base = { open: false, mode: "issues", issueCount: 2, assistant: null, issues: null, onModeChange: () => undefined };

test("a closed panel renders nothing at all", async () => {
  const html = await renderView(base);
  assert.equal(html, "", "the workbench head owns the destinations; no rail exists");
});

test("the open panel shows both tabs and the active mode content", async () => {
  const issues = createElement("div", { id: "issues-child" }, "issues");
  const html = await renderView({ ...base, open: true, issues });
  assert.equal(
    (html.match(/role="tab"/g) ?? []).length,
    2,
    "the tablist holds exactly the two destinations",
  );
  assert.match(html, /aria-selected="true"[^>]*>Issues/);
  assert.match(html, /aria-selected="false"[^>]*>Assistant/);
  assert.match(html, /id="issues-child"/);
  // Each tab names the body it controls, and the body names its active tab,
  // so assistive tech can pair them without guessing from reading order.
  assert.match(
    html,
    /role="tab" id="workbench-side-issues-tab" aria-controls="workbench-side-panel-body"/,
  );
  assert.match(
    html,
    /role="tab" id="workbench-side-assistant-tab" aria-controls="workbench-side-panel-body"/,
  );
  assert.match(
    html,
    /role="tabpanel" id="workbench-side-panel-body" aria-labelledby="workbench-side-issues-tab"/,
  );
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

test("an empty issue count drops the tab count", async () => {
  const open = await renderView({ ...base, open: true, issueCount: 0 });
  assert.doesNotMatch(open, /workbench-side-tab-count/, "zero issues shows no tab count");
});

test("the open panel carries no collapse control; the tabs are its only chrome", async () => {
  const html = await renderView({ ...base, open: true });
  assert.match(html, /role="tablist"/, "the open panel has its tab strip");
  assert.doesNotMatch(
    html,
    /assistant-panel-collapse/,
    "the head's side-panel toggle is the only open/close control",
  );
  assert.equal(
    (html.match(/role="tab"/g) ?? []).length,
    2,
    "the tab strip holds exactly the two destinations",
  );
});

test("the open panel carries its own close control", async () => {
  const html = await renderView({
    ...base,
    open: true,
    issues: createElement("div", { id: "issues-child" }, "issues"),
    onClose: () => undefined,
  });
  assert.match(html, /class="workbench-side-close"/);
  assert.match(html, /aria-label="Close panel"/);
  assert.match(
    html,
    /aria-label="Close panel"[\s\S]*?<svg/,
    "the close control is an icon button, not a text row",
  );
});

test("without a close handler the header keeps only the tabs", async () => {
  const html = await renderView({
    ...base,
    open: true,
    issues: createElement("div", { id: "issues-child" }, "issues"),
  });
  assert.doesNotMatch(html, /workbench-side-close/);
});

