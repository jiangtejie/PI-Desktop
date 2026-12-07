/**
 * Settings -> WeChat renderer surface.
 *
 * The connection card is presentational: it renders one `WechatConnectionStatus`
 * with optional action callbacks, so these tests drive every state without a
 * preload bridge. The typed API is loaded through the same Vite SSR graph and
 * checked against a stubbed `window.piDesktop.invoke`, because that is the only
 * place the renderer is allowed to cross into Main.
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

async function withWechatRender(run) {
  const server = await createServer({
    root: ROOT,
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { WechatConnectionCard } = await server.ssrLoadModule(
      "/src/features/wechat/WechatConnectionCard.tsx",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    return await run((status, props = {}) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(WechatConnectionCard, { status, ...props }),
        ),
      ),
    );
  } finally {
    await server.close();
  }
}

test("renders disconnected, connected, and error states", async () => {
  await withWechatRender((render) => {
    assert.match(
      render({ state: "disconnected", configured: false, platformSupported: true }),
      /Connect WeChat/,
    );
    assert.match(
      render({
        state: "connected",
        configured: true,
        platformSupported: true,
        coverage: { matched: 20, total: 20 },
      }),
      /20 \/ 20/,
    );
    assert.match(
      render({
        state: "error",
        configured: false,
        platformSupported: true,
        errorCode: "WECHAT_KEY_INVALID",
      }),
      /WECHAT_KEY_INVALID/,
    );
  });
});

test("staged picks render counts and the shared consent copy, never key material", async () => {
  await withWechatRender((render) => {
    const html = render(
      { state: "disconnected", configured: false, platformSupported: true },
      {
        staged: {
          root: "D:\\WeChat\\account",
          keyRing: { version: 2, keyCount: 20 },
          imageKeys: true,
        },
        consentChecked: true,
      },
    );
    assert.match(html, /Imported \(20 keys, v2\)/);
    assert.match(html, /D:\\WeChat\\account/);
    // The page review is the native consent detail, from the same key.
    assert.match(html, /local and read-only/);
    assert.match(html, /sent to the AI provider you configured/);
    // Consent is one shared settings row, not a bare settings-row div.
    assert.match(html, /settings-row-title">I understand and consent to this access/);
    assert.match(html, /<button[^>]*>Connect WeChat/, "a complete, consented selection enables Connect");
    assert.doesNotMatch(html, /[0-9a-f]{32,}/i, "no key material may be rendered");
  });
});

test("verifying keeps cancel and unsupported keeps actions disabled", async () => {
  await withWechatRender((render) => {
    const verifying = render(
      { state: "verifying", configured: true, platformSupported: true },
      { busy: true },
    );
    assert.match(verifying, /Verifying/);
    assert.match(verifying, /<button[^>]*>Cancel/, "verifying still offers Cancel");
    assert.doesNotMatch(
      verifying,
      /<button[^>]*disabled[^>]*>Cancel/,
      "busy disables the other actions, not the verifying Cancel",
    );

    const unsupported = render({
      state: "disconnected",
      configured: false,
      platformSupported: false,
    });
    assert.match(unsupported, /only available on Windows/);
    assert.match(unsupported, /<button[^>]*disabled[^>]*>Connect WeChat/);
  });
});

test("a connected file_fallback connection warns and offers the connected actions", async () => {
  await withWechatRender((render) => {
    const html = render({
      state: "connected",
      configured: true,
      platformSupported: true,
      dataRoot: "D:\\WeChat\\account",
      secretBackend: "file_fallback",
      hasImageKeys: true,
      keyRingVersion: 2,
      coverage: {
        layer: "db-keys",
        matched: 18,
        total: 20,
        missing: ["message/message_1.db"],
        invalid: [],
        skipped: [],
        required: { session: true, contact: true, message: true },
        ok: false,
        partial: true,
      },
    });
    assert.match(html, /local encrypted file/);
    assert.match(html, /18 \/ 20/);
    assert.match(html, /Refresh/);
    assert.match(html, /Replace keys/);
    assert.match(html, /Disconnect/);
    assert.doesNotMatch(html, /[0-9a-f]{32,}/i, "no key material may be rendered");
  });
});

test("the typed api unwraps Result and preserves code and errorCode", async () => {
  const server = await createServer({
    root: ROOT,
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const calls = [];
  const reply = { type: "ok" };
  globalThis.window = {
    piDesktop: {
      invoke: async (channel) => {
        calls.push(channel);
        if (reply.type === "ok") {
          return { ok: true, data: { state: "connected", configured: true, platformSupported: true } };
        }
        return { ok: false, error: { code: "WECHAT_KEY_INVALID", message: "invalid keys" } };
      },
    },
  };
  try {
    const { wechatApi } = await server.ssrLoadModule("/src/features/wechat/wechat-api.ts");
    const status = await wechatApi.status();
    assert.equal(status.state, "connected");
    assert.equal(calls.at(-1), "pi-desktop/wechat/connection.status");

    reply.type = "error";
    await assert.rejects(wechatApi.connect(), (error) => {
      assert.equal(error.code, "WECHAT_KEY_INVALID");
      assert.equal(error.errorCode, "WECHAT_KEY_INVALID");
      return true;
    });
    assert.equal(calls.at(-1), "pi-desktop/wechat/connection.connect");
  } finally {
    delete globalThis.window;
    await server.close();
  }
});

test("every WeChat status code has localized copy in every shipped catalog", () => {
  // The card resolves codes through wechatErrorCopyKey; a missing key would
  // render the raw key string, so the whole union is checked against English
  // and against fallback drift in the other locales.
  const codes = [
    "WECHAT_NOT_CONNECTED",
    "WECHAT_KEY_INVALID",
    "WECHAT_KEY_PARTIAL",
    "WECHAT_DB_UNSUPPORTED",
    "WECHAT_DB_BUSY",
    "WECHAT_MEDIA_UNAVAILABLE",
    "WECHAT_MEDIA_UNSUPPORTED",
    "WECHAT_IMAGE_KEY_REQUIRED",
    "WECHAT_PERMISSION_DENIED",
    "WECHAT_SECRET_UNAVAILABLE",
    "WECHAT_RESTARTING",
    "WECHAT_TIMEOUT",
    "WECHAT_CONNECTION_INVALID",
    "WECHAT_UNSUPPORTED",
  ];
  const english = flattenCatalog(catalogs.en);
  for (const code of codes) {
    assert.equal(typeof english[`wechat.error.${code}`], "string", code);
  }
  for (const [locale, catalog] of Object.entries(catalogs)) {
    const flat = flattenCatalog(catalog);
    for (const code of codes) {
      const key = `wechat.error.${code}`;
      assert.equal(typeof flat[key], "string", `${locale} ${key}`);
      assert.ok(flat[key].trim(), `${locale} ${key} must not be blank`);
      if (locale !== "en") {
        assert.notEqual(flat[key], english[key], `${locale} ${key} must not fall back to English`);
      }
    }
  }
});

test("the message-search index code maps to its own catalog copy", async () => {
  // WECHAT_INDEX_NOT_READY is part of the shared WechatToolErrorCode union and
  // must resolve through the literal copy table in every locale. The
  // Conversations column keeps its own dedicated hint for this code, but the
  // shared mapping must not fall through to `wechat.error.unknown`.
  const server = await createServer({
    root: ROOT,
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { wechatErrorCopyKey } = await server.ssrLoadModule(
      "/src/features/wechat/wechat-api.ts",
    );
    const key = wechatErrorCopyKey("WECHAT_INDEX_NOT_READY");
    assert.equal(key, "wechat.error.WECHAT_INDEX_NOT_READY");
    const english = flattenCatalog(catalogs.en);
    assert.equal(english[key], "Message search is unavailable on this account.");
    assert.equal(
      flattenCatalog(catalogs["zh-CN"])[key],
      "此账号暂不支持消息搜索。",
    );
    assert.equal(
      flattenCatalog(catalogs["zh-TW"])[key],
      "此帳號暫不支援訊息搜尋。",
    );
    for (const [locale, catalog] of Object.entries(catalogs)) {
      const flat = flattenCatalog(catalog);
      assert.equal(typeof flat[key], "string", `${locale} ${key}`);
      assert.ok(flat[key].trim(), `${locale} ${key} must not be blank`);
    }
    assert.equal(
      wechatErrorCopyKey(undefined),
      "wechat.error.unknown",
      "an absent code keeps the unknown fallback",
    );
  } finally {
    await server.close();
  }
});

test("a busy connect never disables the user-visible Cancel", async () => {
  const staged = {
    root: "D:\\WeChat\\account",
    keyRing: { version: 2, keyCount: 20 },
    imageKeys: false,
  };
  await withWechatRender((render) => {
    // The flow is verifying while the last status snapshot still says
    // disconnected: Connect is disabled, but Cancel must remain actionable.
    const busyConnect = render(
      { state: "disconnected", configured: false, platformSupported: true },
      { busy: true, staged, consentChecked: true, onCancel: () => undefined },
    );
    assert.match(busyConnect, /<button[^>]*>Cancel/, "a busy connect still renders Cancel");
    assert.doesNotMatch(
      busyConnect,
      /<button[^>]*disabled[^>]*>Cancel/,
      "busy disables the other actions, not the staged Cancel",
    );
    assert.match(busyConnect, /<button[^>]*disabled[^>]*>Connect WeChat/);

    const verifyingStaging = render(
      { state: "verifying", configured: false, platformSupported: true },
      { busy: true, staged, onCancel: () => undefined },
    );
    assert.match(verifyingStaging, /<button[^>]*>Cancel/);
    assert.doesNotMatch(verifyingStaging, /<button[^>]*disabled[^>]*>Cancel/);

    const verifyingDetails = render(
      { state: "verifying", configured: true, platformSupported: true },
      { busy: true, onCancel: () => undefined },
    );
    assert.match(verifyingDetails, /<button[^>]*>Cancel/);
    assert.doesNotMatch(verifyingDetails, /<button[^>]*disabled[^>]*>Cancel/);
  });

  // Every Cancel render site is wired to the card's callback, and the page
  // forwards that callback to the flow's cancel.
  const card = await readFile(
    new URL("../src/features/wechat/WechatConnectionCard.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(
    (card.match(/onClick=\{onCancel \?\? NOOP\}/g) ?? []).length,
    3,
    "every Cancel button invokes the cancel callback",
  );
  const page = await readFile(
    new URL("../src/features/wechat/WechatSettingsPage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /onCancel=\{\(\) => void flow\.cancel\(\)\}/);
});

test("cancel stays available for any staged selection and while replacing", async () => {
  await withWechatRender((render) => {
    const disconnected = render({ state: "disconnected", configured: false, platformSupported: true });
    assert.doesNotMatch(disconnected, /<button[^>]*>Cancel/, "nothing staged: no Cancel button");

    const onlyRoot = render(
      { state: "disconnected", configured: false, platformSupported: true },
      { staged: { root: "D:\\WeChat", keyRing: null, imageKeys: false } },
    );
    assert.match(onlyRoot, /<button[^>]*>Cancel/, "a staged folder can be cleared");

    const onlyImageKeys = render(
      { state: "disconnected", configured: false, platformSupported: true },
      { staged: { root: null, keyRing: null, imageKeys: true } },
    );
    assert.match(onlyImageKeys, /<button[^>]*>Cancel/, "staged image keys can be cleared");

    const replacing = render(
      { state: "connected", configured: true, platformSupported: true },
      { replacing: true },
    );
    assert.match(replacing, /<button[^>]*>Cancel/, "a replacement can be abandoned");
  });
});

test("the settings destination wires the page and no component calls invoke directly", async () => {
  const read = (path) => readFile(new URL(`../src/${path}`, import.meta.url), "utf8");
  const search = await read("lib/settings-search.ts");
  assert.match(search, /"wechat"/);
  assert.match(search, /settings\.nav\.wechat/);
  assert.match(search, /titleKey: "settings\.wechat"/);

  const page = await read("features/settings/SettingsPage.tsx");
  assert.match(page, /wechat: <IconSmartphone size=\{14\} \/>/);

  const destination = await read("features/settings/SettingsDestinationContent.tsx");
  assert.match(
    destination,
    /tab === "wechat" && settings && \(\s*<WechatSettingsPage settings=\{settings\} saveSettings=\{saveSettings\} \/>/,
    "the settings snapshot reaches the page",
  );

  const pageSource = await read("features/wechat/WechatSettingsPage.tsx");
  assert.match(
    pageSource,
    /useWechatConnectionFlow\(\)/,
    "the page shares the connection-flow hook with the Conversations onboarding",
  );
  const hookSource = await read("features/wechat/use-wechat-connection-flow.ts");
  assert.match(
    hookSource,
    /discardStaged\(\);\s*\n\s*flow\.dispose\(\)/,
    "unmount releases a verifying candidate or staged selection before dispose",
  );

  const card = await read("features/wechat/WechatConnectionCard.tsx");
  assert.doesNotMatch(card, /<div className="settings-row">/, "use the shared SettingsRow");
  for (const path of [
    "features/wechat/WechatSettingsPage.tsx",
    "features/wechat/WechatConnectionCard.tsx",
    "features/wechat/wechat-connection-flow.ts",
  ]) {
    const source = await read(path);
    assert.doesNotMatch(source, /window\.piDesktop/, `${path} must go through wechat-api`);
    assert.doesNotMatch(source, /\.invoke\(/, `${path} must not invoke IPC`);
  }
});

test("offers key acquisition and renders its metadata without key material", async () => {
  await withWechatRender((render) => {
    const status = { state: "disconnected", configured: false, platformSupported: true };
    const staged = { root: "D:\WeChat\account", keyRing: null, imageKeys: false };
    const before = render(status, { staged, onAcquireKeys: () => undefined });
    assert.match(before, /Get keys from WeChat/);
    assert.match(before, /Read-only scan of the running WeChat process/);

    const acquisition = {
      version: 2,
      keyCount: 20,
      coverage: {
        layer: "db-keys",
        matched: 20,
        total: 20,
        missing: [],
        invalid: [],
        skipped: [],
        required: { session: true, contact: true, message: true },
        ok: true,
        partial: false,
      },
      provider: { id: "config-cipher-2026", version: "1.0.0", wechatVersion: null },
      candidates: 46,
      versionUnknown: true,
    };
    const after = render(status, {
      staged: { ...staged, keyRing: { version: 2, keyCount: 20 } },
      acquisition,
      onAcquireKeys: () => undefined,
    });
    assert.match(after, /20 keys from config-cipher-2026/);
    assert.match(after, /WeChat version not detected/);
    assert.doesNotMatch(after, /[0-9a-f]{32,}/i, "no key material may be rendered");
  });
});

test("key acquisition shows an indeterminate progress bar and a missing-image note", async () => {
  await withWechatRender((render) => {
    const status = { state: "disconnected", configured: false, platformSupported: true };
    const staged = { root: "D:\WeChat\account", keyRing: null, imageKeys: false };
    const acquiring = render(status, {
      staged,
      busy: true,
      acquiring: true,
      onAcquireKeys: () => undefined,
    });
    assert.match(acquiring, /role="progressbar"/);
    assert.match(acquiring, /Reading keys from WeChat…/);
    assert.match(acquiring, /Scanning the running WeChat process and verifying databases/);
    assert.match(
      acquiring,
      /<button[^>]*disabled[^>]*>Reading keys from WeChat…/,
      "the action shows the running state and stays disabled",
    );

    const acquisition = {
      version: 2,
      keyCount: 20,
      coverage: {
        layer: "db-keys",
        matched: 20,
        total: 20,
        missing: [],
        invalid: [],
        skipped: [],
        required: { session: true, contact: true, message: true },
        ok: true,
        partial: false,
      },
      provider: { id: "config-cipher-2026", version: "1.0.0", wechatVersion: null },
      candidates: 46,
      versionUnknown: false,
      imageKeys: false,
    };
    const missing = render(status, {
      staged: { ...staged, keyRing: { version: 2, keyCount: 20 } },
      acquisition,
    });
    assert.match(missing, /image keys were not found locally/);
    assert.doesNotMatch(missing, /role="progressbar"/, "the bar yields to the result");

    const withImages = render(status, {
      staged: { ...staged, keyRing: { version: 2, keyCount: 20 }, imageKeys: true },
      acquisition: { ...acquisition, imageKeys: true },
    });
    assert.doesNotMatch(withImages, /image keys were not found locally/);
    assert.match(withImages, /Image keys.*Imported/);
  });
});

test("discovered account folders share the settings menu and keep the manual picker", async () => {
  await withWechatRender((render) => {
    const status = { state: "disconnected", configured: false, platformSupported: true };
    const rootOptions = [
      { id: "wxid_alpha", label: "wxid_alpha", path: "D:/WeChat/accounts/wxid_alpha" },
      { id: "wxid_beta", label: "wxid_beta", path: "D:/WeChat/accounts/wxid_beta" },
    ];
    const html = render(status, {
      staged: {
        root: "D:/WeChat/accounts/wxid_beta",
        keyRing: null,
        imageKeys: false,
      },
      rootOptions,
      onSelectRoot: () => undefined,
    });
    assert.match(
      html,
      /class="settings-menu-select-anchor is-full"/,
      "the picker opens the themed menu surface, not an OS popup",
    );
    assert.match(html, /aria-label="Select an account folder"/);
    assert.doesNotMatch(html, /<select/, "no native dropdown renders in Settings");
    assert.match(html, /wxid_beta/, "the staged account labels the trigger");
    assert.match(html, /Choose folder/, "the manual picker stays available");
  });

  const source = await readFile(
    new URL("../src/features/wechat/WechatConnectionCard.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /options=\{\s*\[\s*\{ id: "", label: t\("wechat\.connection\.chooseAccount"\) \},[\s\S]*?\.\.\.rootOptions\.map/,
    "the menu offers the placeholder first, then every discovered account",
  );
  assert.match(source, /if \(rootId\) onSelectRoot\?\.\(rootId\);/);
});

test("a discovered account gets its own row and the folder keeps one action", async () => {
  await withWechatRender((render) => {
    const html = render(
      { state: "disconnected", configured: false, platformSupported: true },
      {
        rootOptions: [
          { id: "a", label: "wxid_alpha", path: "D:/wx/alpha" },
          { id: "b", label: "wxid_beta", path: "D:/wx/beta" },
        ],
        staged: { root: "D:/wx/beta", keyRing: null, imageKeys: false },
        onSelectRoot: () => undefined,
        onChooseRoot: () => undefined,
      },
    );
    assert.match(html, /Discovered account/, "the account choice has its own row");
    assert.match(
      html,
      /class="settings-menu-select-anchor is-full"/,
      "the account picker uses the shared settings menu, not a native popup",
    );
    assert.match(html, /aria-label="Select an account folder"/);
    assert.doesNotMatch(html, /<select/, "no OS-styled dropdown renders");
    assert.match(html, /wxid_beta/, "the stored account labels the closed trigger");
    assert.doesNotMatch(
      html,
      /wechat-root-picker-actions/,
      "the folder row no longer stacks two controls",
    );
    const folderRow = html.split("Data folder")[1] ?? "";
    assert.match(folderRow, /D:\/wx\/beta/, "the folder row carries the chosen path");
    assert.match(folderRow, /Choose folder/, "the folder row keeps the native picker action");
  });

  await withWechatRender((render) => {
    const html = render(
      { state: "disconnected", configured: false, platformSupported: true },
      { onChooseRoot: () => undefined },
    );
    assert.doesNotMatch(html, /Discovered account/, "no discovered accounts: no empty row");
    assert.match(html, /Choose folder/);
  });
});

