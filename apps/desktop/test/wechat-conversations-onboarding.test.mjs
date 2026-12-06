/**
 * Conversations onboarding surface.
 *
 * Conversations is the product's first screen, so its first-run form is driven
 * by the same `wechat-connection-flow` snapshot as Settings -> WeChat. These
 * tests render the real components through Vite's SSR graph with a synthetic
 * flow snapshot: the card stays presentational, the surface picks its branch
 * from the snapshot, and nothing here needs the preload bridge.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const UNCONFIGURED = { state: "disconnected", configured: false, platformSupported: true };

/** A flow snapshot with the same shape `wechat-connection-flow` publishes. */
function flowState(overrides = {}) {
  return {
    status: UNCONFIGURED,
    loading: false,
    busy: null,
    actionError: null,
    staged: { root: null, keyRing: null, imageKeys: false },
    acquisition: null,
    consentChecked: false,
    replacing: false,
    ...overrides,
  };
}

/** No-op `WechatConnectionFlow` for presentational renders. */
function fakeFlow(state) {
  const noop = async () => undefined;
  return {
    subscribe: () => () => undefined,
    getState: () => state,
    load: noop,
    refresh: noop,
    setConsent: () => undefined,
    chooseRoot: noop,
    importKeyRing: noop,
    importImageKeys: noop,
    acquireKeys: noop,
    connect: noop,
    cancel: noop,
    disconnect: noop,
    replace: noop,
    discardStaged: () => undefined,
    dispose: () => undefined,
  };
}

async function withConversationsModules(run) {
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
    const { ConversationsOnboarding } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/ConversationsOnboarding.tsx",
    );
    const { ConversationsWorkbench } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/ConversationsWorkbench.tsx",
    );
    const { ConversationsSurface, conversationsSurfaceView } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/ConversationsSurface.tsx",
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
      ConversationsOnboarding,
      ConversationsWorkbench,
      ConversationsSurface,
      conversationsSurfaceView,
    });
  } finally {
    await server.close();
  }
}

test("unconfigured Conversations shows the connect flow and product copy", async () => {
  await withConversationsModules(({ render, ConversationsOnboarding }) => {
    const state = flowState();
    const html = render(ConversationsOnboarding, { state, flow: fakeFlow(state) });
    assert.match(html, /class="conversations-onboarding"/);
    assert.match(html, /Connect your WeChat account/);
    assert.match(html, /Read your local WeChat conversations/);
    assert.match(html, /Choose folder/);
    assert.match(html, /Connect WeChat/);
    assert.match(html, /local and read-only/);
  });
});

test("onboarding shows the loading copy until the first status read answers", async () => {
  await withConversationsModules(({ render, ConversationsOnboarding }) => {
    const state = flowState({ status: null, loading: true });
    const html = render(ConversationsOnboarding, { state, flow: fakeFlow(state) });
    assert.match(html, /class="private-domain-loading"[^>]*role="status"/);
    assert.match(html, /Loading…/);
    assert.doesNotMatch(html, /Connect your WeChat account/);
  });
});

test("a failed action keeps its stable code and a retry in the onboarding", async () => {
  await withConversationsModules(({ render, ConversationsOnboarding }) => {
    const state = flowState({ actionError: "WECHAT_TIMEOUT" });
    const html = render(ConversationsOnboarding, { state, flow: fakeFlow(state) });
    assert.match(html, /role="alert"/);
    assert.match(html, /did not answer in time/);
    assert.match(html, /<code>WECHAT_TIMEOUT<\/code>/);
    assert.match(html, /role="alert"[\s\S]*?Retry/);

    const busyState = flowState({ actionError: "WECHAT_TIMEOUT", busy: "connect" });
    const busyHtml = render(ConversationsOnboarding, {
      state: busyState,
      flow: fakeFlow(busyState),
    });
    assert.match(
      busyHtml,
      /role="alert"[\s\S]*?<button[^>]*disabled[^>]*>[\s\S]*?Retry/,
      "a busy flow disables the retry action",
    );
  });
});

test("the surface branch prefers loading, then onboarding, then the ready workbench", async () => {
  await withConversationsModules(({ conversationsSurfaceView }) => {
    assert.equal(
      conversationsSurfaceView(flowState({ status: null, loading: true })),
      "loading",
      "the first status read owns the frame",
    );
    assert.equal(
      conversationsSurfaceView(flowState({ loading: true })),
      "loading",
      "a refresh keeps the loading frame instead of flashing the card",
    );
    assert.equal(conversationsSurfaceView(flowState()), "onboarding");
    assert.equal(
      conversationsSurfaceView(
        flowState({
          status: { state: "connected", configured: true, platformSupported: true },
        }),
      ),
      "ready",
    );
    assert.equal(
      conversationsSurfaceView(
        flowState({
          status: {
            state: "error",
            configured: false,
            platformSupported: true,
            errorCode: "WECHAT_KEY_INVALID",
          },
        }),
      ),
      "onboarding",
      "a failed first connect stays in the onboarding",
    );
  });
});

test("the configured surface renders the conversations workbench boundary", async () => {
  await withConversationsModules(({ render, ConversationsWorkbench }) => {
    // Server rendering runs no effects, so this is the workbench's first frame:
    // no bridge, no data, but the session-column and reading-pane boundary must
    // already hold where the P1-B-1 placeholder used to sit. The controller
    // starts in the list's loading state, so the first frame is the loading row
    // instead of a flash of the empty account. The side panel starts closed and
    // renders nothing; the session column's head carries the all-scope issues
    // entry while no conversation is open.
    const html = render(ConversationsWorkbench, { connectionKey: "acct:1" });
    assert.match(html, /class="conversations-workbench"/);
    assert.match(html, /class="conversation-list"/);
    assert.match(html, /class="conversation-thread/);
    assert.match(html, /Loading conversations…/);
    assert.doesNotMatch(html, /No conversations yet/, "the first frame is not the empty state");
    assert.match(html, /Select a conversation/);
    assert.doesNotMatch(html, /assistant-panel-rail/, "no permanent side rail mounts");
    assert.match(
      html,
      /class="conversation-list-issues-toggle"/,
      "the session column head carries the all-scope issues entry",
    );
    assert.doesNotMatch(html, /product-placeholder/, "no placeholder card replaces the workbench");
  });
});

test("the ready surface hands the workbench its connection identity", async () => {
  // The ready branch cannot be reached by SSR: the surface's connection-flow
  // hook starts in the loading frame. This is therefore an explicit source
  // wiring check: the same connection key remounts the workbench and scopes
  // the assistant's session map.
  const surface = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationsSurface.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    surface,
    /connectionKey=\{conversationsConnectionKey\(status\)\}/,
    "the workbench's assistant receives the connection identity",
  );
  assert.match(
    surface,
    /key=\{conversationsConnectionKey\(status\)\}/,
    "the same identity still keys the remount",
  );
});

test("ConversationsSurface renders the loading frame before the first status read", async () => {
  await withConversationsModules(({ render, ConversationsSurface }) => {
    // Server rendering runs no effects, so this is the hook's first frame: no
    // preload bridge, no status yet, and the surface must stay a loading frame.
    const html = render(ConversationsSurface);
    assert.match(html, /class="conversations-surface"/);
    assert.match(html, /Loading…/);
    assert.doesNotMatch(html, /Connect your WeChat account/);
  });
});

test("every onboarding action forwards to the shared flow", async () => {
  const onboarding = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationsOnboarding.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(onboarding, /onConsentChange=\{flow\.setConsent\}/);
  assert.match(onboarding, /busy=\{state\.busy !== null\}/);
  for (const action of [
    "chooseRoot",
    "importKeyRing",
    "importImageKeys",
    "acquireKeys",
    "connect",
    "cancel",
    "disconnect",
    "replace",
    "refresh",
  ]) {
    assert.match(
      onboarding,
      new RegExp(`on[A-Z]\\w*=\\{\\(\\) => void flow\\.${action}\\(\\)\\}`),
      `the card's ${action} callback must reach the flow`,
    );
  }
});

test("Settings -> WeChat keeps its behavior on the shared hook", async () => {
  const page = await readFile(
    new URL("../src/features/wechat/WechatSettingsPage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /useWechatConnectionFlow\(\)/);
  assert.doesNotMatch(page, /createWechatConnectionFlow\(/);
  assert.doesNotMatch(page, /useSyncExternalStore/);
  assert.match(
    page,
    /window\.confirm\(t\("wechat\.connection\.disconnectConfirm"\)\)/,
    "the disconnect confirmation stays on the page",
  );

  const hook = await readFile(
    new URL("../src/features/wechat/use-wechat-connection-flow.ts", import.meta.url),
    "utf8",
  );
  assert.match(hook, /void flow\.load\(\)/);
  assert.match(
    hook,
    /discardStaged\(\);\s*\n\s*flow\.dispose\(\)/,
    "unmount releases a connect or staged selection before dispose",
  );
});

test("the shell reports the Settings overlay so the surface re-reads on close", async () => {
  // Server rendering runs no effects, so the transition itself is covered by
  // wechat-conversations-settings-refresh.test.mjs; this pins the wiring: the
  // shell owns `settingsOpen` and the surface hands it to the transition hook.
  const shell = await readFile(
    new URL("../src/features/app/AppShell.tsx", import.meta.url),
    "utf8",
  );
  assert.match(shell, /useAppStore\(\(s\) => s\.settingsOpen\)/);
  assert.match(shell, /<ConversationsSurface settingsOpen=\{settingsOpen\} \/>/);

  const surface = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationsSurface.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(surface, /useSettingsCloseRefresh\(flow, settingsOpen\)/);
  assert.match(
    surface,
    /export function ConversationsSurface\(\{ settingsOpen = false \}/,
    "the surface stays renderable without the shell (tests, future callers)",
  );
});
