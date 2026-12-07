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

// The rail renders the real BrandLogo, which reads the theme off the document
// during render. Server rendering runs no effects: what these tests see is
// the first frame of the mount, before any tooltip timer or listener exists.
const previousDocument = globalThis.document;
globalThis.document = { documentElement: { dataset: {} } };
test.after(() => {
  globalThis.document = previousDocument;
});

async function renderNav(run) {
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
    const { PrivateDomainNav } = await server.ssrLoadModule(
      "/src/features/wechat/shell/PrivateDomainNav.tsx",
    );
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } } });
    return await run((props) =>
      renderToStaticMarkup(
        createElement(I18nextProvider, { i18n }, createElement(PrivateDomainNav, props)),
      ),
    );
  } finally {
    await server.close();
  }
}

const handlers = {
  onNavigate: () => undefined,
  onOpenSettings: () => undefined,
};

test("renders the four product destinations in order", async () => {
  await renderNav((render) => {
    const html = render({ page: "conversations", ...handlers });
    const order = [...html.matchAll(/data-nav="(conversations|monitor|customers|data)"/g)]
      .map((match) => match[1]);
    assert.deepEqual(order, ["conversations", "monitor", "customers", "data"]);
    assert.match(html, /aria-label="Conversations"/);
    assert.match(html, /aria-label="Monitor"/);
    assert.match(html, /aria-label="Customers"/);
    assert.match(html, /aria-label="Data"/);
    assert.match(html, /Private-Domain Assistant/);
    // The brand is the single return path to the PI Assistant shell; the
    // footer no longer carries a second assistant icon.
    assert.match(html, /class="private-domain-brand"/);
    assert.match(html, /class="private-domain-brand"[^>]*aria-label="Assistant"/);
    assert.doesNotMatch(html, /data-nav="assistant"/);
    assert.doesNotMatch(
      html,
      /data-nav="more"/,
      "the rail footer keeps only the settings gear",
    );
    assert.match(html, /aria-label="Settings"/);
    assert.match(html, /aria-label="Private-domain navigation"/);
    assert.doesNotMatch(html, /Plugin marketplace/);
  });
});

test("marks only the current product page as the rail's active destination", async () => {
  await renderNav((render) => {
    const products = render({ page: "customers", ...handlers });
    assert.match(products, /aria-current="page"[^>]*data-nav="customers"[^>]*class="active"/);
    assert.equal(products.match(/aria-current="page"/g)?.length, 1);
    assert.doesNotMatch(products, /data-nav="data"[^>]*aria-current/);

    // Routes outside the four products (chat, plugins, plugin views) keep
    // every destination unmarked. The Assistant entry is a shell switch, not
    // a current destination on this rail.
    const elsewhere = render({ page: "chat", ...handlers });
    assert.doesNotMatch(elsewhere, /aria-current="page"/);
    assert.doesNotMatch(elsewhere, /class="active"/);
  });
});
