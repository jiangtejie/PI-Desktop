import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import i18n from "i18next";
import { createServer } from "vite";
import { en } from "@pi-desktop/i18n/locales/en";
import { flattenCatalog } from "@pi-desktop/i18n/locale-info";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("the document title follows app.shellName across language changes", async () => {
  const previousDocument = globalThis.document;
  globalThis.document = {
    title: "Private-Domain Assistant",
    documentElement: { lang: "" },
  };
  const server = await createServer({
    root: ROOT,
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { applyAppLanguage } = await server.ssrLoadModule(
      "/src/lib/renderer-language.ts",
    );
    // Mirror the boot order in src/main.tsx: i18n is initialized with the
    // English catalog before the persisted language is applied.
    await i18n.init({
      lng: "en",
      fallbackLng: "en",
      resources: { en: { translation: flattenCatalog(en) } },
      interpolation: { escapeValue: false },
    });

    await applyAppLanguage("en");
    assert.equal(globalThis.document.title, "Private-Domain Assistant");
    assert.equal(globalThis.document.documentElement.lang, "en");

    await applyAppLanguage("zh-CN");
    assert.equal(globalThis.document.title, "私域助手");
    assert.equal(globalThis.document.documentElement.lang, "zh-CN");
  } finally {
    await server.close();
    globalThis.document = previousDocument;
  }
});
