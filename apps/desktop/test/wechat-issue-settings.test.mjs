/**
 * Settings -> WeChat -> Smart issues.
 *
 * The section is the only place the issue engine's decisions live: whether it
 * exists, which model analyses, and after how long a silent customer closes or
 * stalls an issue. It renders from the app settings snapshot, so SSR is enough
 * to pin the copy, the control states, and the defaults; server rendering runs
 * no handlers, so the write path is pinned at the source, the same way the
 * neighboring workbench surfaces pin their event wiring. `clampWechatIssueThreshold`
 * is exported and exercised directly: an empty or non-numeric draft must never
 * reach the settings write as NaN.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SECTION_PATH = "../src/features/settings/wechat-issues/WechatIssueSettings.tsx";

const defaultModelOptions = [{ id: "", label: "Use default chat model" }];

async function withSection(run) {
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
    const { WechatIssueSettings, clampWechatIssueThreshold } = await server.ssrLoadModule(
      "/src/features/settings/wechat-issues/WechatIssueSettings.tsx",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    const renderSection = (props = {}) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(WechatIssueSettings, {
            settings: { wechatIssues: { enabled: false } },
            modelOptions: defaultModelOptions,
            saveSettings: async () => {
              throw new Error("Rendering must not save settings");
            },
            ...props,
          }),
        ),
      );
    return await run({ renderSection, clampWechatIssueThreshold });
  } finally {
    await server.close();
  }
}

test("the smart-issue section renders and names every decision", async () => {
  await withSection(({ renderSection }) => {
    const html = renderSection();
    assert.match(html, /Smart issues/, "the card title is the engine-off reference target");
    assert.match(html, /Analyse watched conversations/);
    assert.match(html, /Analysis model/);
    assert.match(html, /Auto-close after customer silence \(hours\)/);
    assert.match(
      html,
      /class="settings-row-title">Mark as stalled after \(days\)/,
      "the defaults of each threshold stay visible",
    );
    // The engine defaults are on screen before anything was chosen.
    assert.match(html, /type="number"[^>]*value="72"/);
    assert.match(html, /type="number"[^>]*value="14"/);
    assert.doesNotMatch(html, /NaN/, "an untouched section never renders NaN");
    // One shared switch, off by default.
    assert.equal((html.match(/role="switch"/g) ?? []).length, 1);
    assert.match(html, /role="switch"[^>]*aria-checked="false"/);
  });
});

test("the stored selection drives the switch and the model trigger", async () => {
  await withSection(({ renderSection }) => {
    const html = renderSection({
      settings: {
        wechatIssues: {
          enabled: true,
          providerId: "provider-1",
          modelId: "model-1",
          autoCloseHours: 48,
          stalledDays: 7,
        },
      },
      modelOptions: [
        ...defaultModelOptions,
        { id: "provider-1:model-1", label: "Provider One · model-1" },
      ],
    });
    assert.match(html, /role="switch"[^>]*aria-checked="true"/);
    assert.match(html, /settings-menu-select-trigger-label[^>]*>Provider One · model-1</);
    assert.match(html, /type="number"[^>]*value="48"/);
    assert.match(html, /type="number"[^>]*value="7"/);
  });

  await withSection(({ renderSection }) => {
    // No persisted model: the picker leads with the engine fallback (the
    // chat model), whose empty id clears the stored binding.
    const html = renderSection();
    assert.match(html, /settings-menu-select-trigger-label[^>]*>Use default chat model</);
  });
});

test("typed thresholds clamp to their bounds; an empty draft never becomes NaN", async () => {
  await withSection(({ clampWechatIssueThreshold }) => {
    assert.equal(clampWechatIssueThreshold("", 1, 720), null);
    assert.equal(clampWechatIssueThreshold("   ", 1, 720), null);
    assert.equal(clampWechatIssueThreshold("soon", 1, 720), null);
    assert.equal(clampWechatIssueThreshold("0", 1, 720), 1, "hours never drop below 1");
    assert.equal(clampWechatIssueThreshold("721", 1, 720), 720, "hours cap at 30 days");
    assert.equal(clampWechatIssueThreshold("12.9", 1, 720), 12, "fractions floor like the host normalizer");
    assert.equal(clampWechatIssueThreshold("0", 1, 365), 1, "days never drop below 1");
    assert.equal(clampWechatIssueThreshold("366", 1, 365), 365, "days cap at a year");
    assert.equal(clampWechatIssueThreshold("14", 1, 365), 14);
  });
});

test("writes go through the shared normalizer with the merged snapshot", async () => {
  const source = await readFile(new URL(SECTION_PATH, import.meta.url), "utf8");
  assert.match(source, /import \{ normalizeWechatIssueSettings \} from "@pi-desktop\/shared"/);
  // Every write merges the stored value, applies the row's change, and is
  // normalized before it leaves the renderer.
  assert.match(
    source,
    /saveSettings\(\{\s*wechatIssues: normalizeWechatIssueSettings\(\{ \.\.\.value, \.\.\.next \}\),?\s*\}\)/,
  );
  // The model picker stores `${providerId}:${modelId}` and clears both fields
  // through the empty default option.
  assert.match(source, /id\.indexOf\(":"\)/);
  assert.match(source, /providerId: undefined, modelId: undefined/);
  // The number rows commit on blur, not on every keystroke, so a half-typed
  // value is never persisted.
  assert.match(source, /onBlur=\{/);
  assert.doesNotMatch(
    source,
    /patch\(\{ (?:autoCloseHours|stalledDays): Number\(/,
    "raw input numbers never reach the write path",
  );
  // Shared primitives only: no hand-rolled switch or select.
  for (const primitive of ["SettingsCard", "SettingsRow", "SettingsToggle", "SettingsMenuSelect", "Input"]) {
    assert.match(source, new RegExp(`<${primitive}[\\s>]`), `${primitive} is used`);
  }
});

test("the WeChat destination threads settings and model options into the section", async () => {
  const destination = await readFile(
    new URL("../src/features/settings/SettingsDestinationContent.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    destination,
    /tab === "wechat" && settings && \(\s*<WechatSettingsPage settings=\{settings\} saveSettings=\{saveSettings\} \/>/,
    "the settings snapshot reaches the WeChat page like the Computer-use section",
  );

  const page = await readFile(
    new URL("../src/features/wechat/WechatSettingsPage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /api\s*\.\s*listProviders\(\)/, "the provider catalog is the Computer-use source");
  assert.match(page, /provider\.enabled/, "only enabled providers offer analysis models");
  assert.match(page, /t\("wechat\.issuesSettings\.chooseModel"\)/, "the picker leads with the default option");
  assert.match(
    page,
    /<WechatConnectionCard[\s\S]*?\/>\s*\{issueSettings\}/,
    "the smart-issue card renders below the connection card",
  );
  assert.match(page, /modelOptions=\{modelOptions\}/);
  assert.match(page, /saveSettings=\{saveSettings\}/);
});

test("every shipped catalog carries the block and points at the same title", () => {
  const keys = [
    "title",
    "enable",
    "enableHint",
    "model",
    "modelHint",
    "autoCloseHours",
    "stalledDays",
    "chooseModel",
  ];
  const english = flattenCatalog(catalogs.en);
  for (const key of keys) {
    assert.equal(typeof english[`wechat.issuesSettings.${key}`], "string", key);
  }
  assert.equal(english["wechat.issuesSettings.title"], "Smart issues");
  assert.equal(english["wechat.issuesSettings.enable"], "Analyse watched conversations");

  for (const [locale, catalog] of Object.entries(catalogs)) {
    const flat = flattenCatalog(catalog);
    for (const key of keys) {
      const value = flat[`wechat.issuesSettings.${key}`];
      assert.equal(typeof value, "string", `${locale} wechat.issuesSettings.${key}`);
      assert.ok(value.trim(), `${locale} wechat.issuesSettings.${key} must not be blank`);
      if (locale !== "en") {
        assert.notEqual(
          value,
          english[`wechat.issuesSettings.${key}`],
          `${locale} wechat.issuesSettings.${key} must not fall back to English`,
        );
      }
    }
    // The engine-off copy sends users to Settings > WeChat > <panel label>;
    // the section title must be exactly that label or the pointer dangles.
    assert.equal(
      flat["wechat.issuesSettings.title"],
      flat["privateDomain.issues.panelLabel"],
      `${locale} section title matches the issues panel label`,
    );
  }
});

test("a stored binding outside the catalog renders as a readable option", async () => {
  await withSection(({ renderSection }) => {
    const html = renderSection({
      settings: {
        wechatIssues: { enabled: true, providerId: "openai", modelId: "gone-model" },
      },
    });
    assert.match(html, /This model is no longer available/);
    assert.doesNotMatch(
      html,
      /openai:gone-model/,
      "the raw provider:model pair never reaches the trigger",
    );
  });
});

test("a failed catalog read states the failure and offers Retry", async () => {
  await withSection(({ renderSection }) => {
    const html = renderSection({ catalogError: true, onRetryCatalog: () => undefined });
    assert.match(html, /The model list could not be loaded\./);
    assert.match(html, />Retry</);
  });
});

test("the settings page retries the provider catalog and forwards its state", async () => {
  const source = await readFile(
    new URL("../src/features/wechat/WechatSettingsPage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /setCatalogAttempt\(\(attempt\) => attempt \+ 1\)/);
  assert.match(source, /\[catalogAttempt\]/, "the read reruns on every retry");
  assert.match(source, /catalogError=\{catalogError\}/);
  assert.match(source, /onRetryCatalog=\{retryCatalog\}/);
});

