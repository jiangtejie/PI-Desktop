/**
 * Product placeholders.
 *
 * Monitor, Customers, and Data have no surface yet, so each renders one
 * centered settings card through the shared `ProductPlaceholder` — never a
 * mock dashboard. These tests render the real components through Vite's SSR
 * graph: the card is presentational and needs only the translation catalog.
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

const PLACEHOLDER_MODULES = [
  "ProductPlaceholder",
  "MonitorPlaceholder",
  "CustomersPlaceholder",
  "DataPlaceholder",
];

async function withPlaceholders(run) {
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
    const components = {};
    for (const name of PLACEHOLDER_MODULES) {
      Object.assign(
        components,
        await server.ssrLoadModule(`/src/features/wechat/placeholders/${name}.tsx`),
      );
    }
    const { ConversationsReadyPlaceholder } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/ConversationsReadyPlaceholder.tsx",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    const render = (Component, props = {}) =>
      renderToStaticMarkup(
        createElement(I18nextProvider, { i18n }, createElement(Component, props)),
      );
    return await run({
      render,
      ConversationsReadyPlaceholder,
      ...components,
    });
  } finally {
    await server.close();
  }
}

test("placeholders state that the surfaces are not available yet", async () => {
  await withPlaceholders(
    ({ render, MonitorPlaceholder, CustomersPlaceholder, DataPlaceholder }) => {
      const monitor = render(MonitorPlaceholder);
      assert.match(monitor, /Monitor is not available yet/);
      assert.match(monitor, /Issue tracking and follow-up will be added in a later phase/);

      const customers = render(CustomersPlaceholder);
      assert.match(customers, /Customers is not available yet/);
      assert.match(customers, /Read-only customer profiles will be added in a later phase/);

      const data = render(DataPlaceholder);
      assert.match(data, /Data is not available yet/);
      assert.match(data, /Export and archive tools will be added in a later phase/);
    },
  );
});

test("each placeholder is one centered card in the page slot, not a dashboard", async () => {
  await withPlaceholders(
    ({ render, MonitorPlaceholder, CustomersPlaceholder, DataPlaceholder }) => {
      for (const Placeholder of [
        MonitorPlaceholder,
        CustomersPlaceholder,
        DataPlaceholder,
      ]) {
        const html = render(Placeholder);
        assert.match(html, /class="product-placeholder"[^>]*role="status"/);
        assert.equal(
          html.match(/settings-card-block/g)?.length,
          1,
          "a placeholder is exactly one settings card",
        );
        assert.match(html, /class="settings-card-heading"/);
        assert.equal(
          html.match(/class="settings-panel"/g)?.length,
          1,
          "the copy lives in the card body, not in a second panel",
        );
      }
    },
  );
});

test("each placeholder carries only its own product copy", async () => {
  await withPlaceholders(
    ({ render, MonitorPlaceholder, CustomersPlaceholder, DataPlaceholder }) => {
      const monitor = render(MonitorPlaceholder);
      assert.doesNotMatch(monitor, /Customers is not available yet/);
      assert.doesNotMatch(monitor, /Data is not available yet/);

      const customers = render(CustomersPlaceholder);
      assert.doesNotMatch(customers, /Monitor is not available yet/);
      assert.doesNotMatch(customers, /Data is not available yet/);

      const data = render(DataPlaceholder);
      assert.doesNotMatch(data, /Monitor is not available yet/);
      assert.doesNotMatch(data, /Customers is not available yet/);
    },
  );
});

test("ProductPlaceholder renders any title and body through the shared card", async () => {
  await withPlaceholders(({ render, ProductPlaceholder }) => {
    const html = render(ProductPlaceholder, {
      title: "Example title",
      body: "Example body.",
    });
    assert.match(html, /class="product-placeholder"[^>]*role="status"/);
    assert.match(html, /<h3 class="settings-card-heading">Example title<\/h3>/);
    assert.match(html, /<p>Example body\.<\/p>/);
  });
});

test("the Conversations ready boundary keeps one card in the same pattern", async () => {
  await withPlaceholders(({ render, ConversationsReadyPlaceholder }) => {
    const html = render(ConversationsReadyPlaceholder);
    assert.match(html, /class="conversations-ready-placeholder"[^>]*role="status"/);
    assert.match(html, /Your conversations will appear here/);
    assert.match(html, /The conversation list will be added in a later phase/);
    assert.equal(
      html.match(/settings-card-block/g)?.length,
      1,
      "the ready boundary composes the same single-card placeholder",
    );
  });
});
