/**
 * Private-domain shell integration.
 *
 * AppShell decides between the product rail (Conversations, Monitor,
 * Customers, Data) and the legacy PI session sidebar. AppShell itself owns
 * runtime hooks and cannot be server-rendered, so the route split is pinned as
 * a source contract; the two new presentational pieces (ProductTitlebar,
 * MoreMenu) render through the real Vite SSR graph, like the rail.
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

const appShell = await readFile(
  new URL("../src/features/app/AppShell.tsx", import.meta.url),
  "utf8",
);
const sidebar = await readFile(
  new URL("../src/components/Sidebar.tsx", import.meta.url),
  "utf8",
);
const conversationTopbar = await readFile(
  new URL("../src/components/ConversationTopbar.tsx", import.meta.url),
  "utf8",
);
const privateDomainStyles = await readFile(
  new URL("../src/styles/private-domain.css", import.meta.url),
  "utf8",
);
const moreMenu = await readFile(
  new URL("../src/features/wechat/shell/MoreMenu.tsx", import.meta.url),
  "utf8",
);
const privateDomainNav = await readFile(
  new URL("../src/features/wechat/shell/PrivateDomainNav.tsx", import.meta.url),
  "utf8",
);

// The titlebar renders the real BrandLogo, which reads the theme off the
// document during render. Server rendering runs no effects: what these tests
// see is the first frame of the mount, before any tooltip timer exists.
const previousDocument = globalThis.document;
globalThis.document = { documentElement: { dataset: {} } };
test.after(() => {
  globalThis.document = previousDocument;
});

async function withShell(run) {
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
    const { ProductTitlebar } = await server.ssrLoadModule(
      "/src/features/wechat/shell/ProductTitlebar.tsx",
    );
    const { MoreMenu } = await server.ssrLoadModule(
      "/src/features/wechat/shell/MoreMenu.tsx",
    );
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } } });
    const render = (Component, props = {}) =>
      renderToStaticMarkup(
        createElement(I18nextProvider, { i18n }, createElement(Component, props)),
      );
    return await run({ render, ProductTitlebar, MoreMenu });
  } finally {
    await server.close();
  }
}

const noop = () => undefined;

test("AppShell separates the product rail from the More shell", () => {
  assert.match(appShell, /import \{ PrivateDomainNav \} from "\.\.\/wechat\/shell\/PrivateDomainNav"/);
  assert.match(appShell, /import \{ ProductTitlebar \} from "\.\.\/wechat\/shell\/ProductTitlebar"/);
  assert.match(appShell, /import \{ MoreMenu \} from "\.\.\/wechat\/shell\/MoreMenu"/);
  assert.match(appShell, /import \{ ConversationsSurface \} from "\.\.\/wechat\/conversations\/ConversationsSurface"/);
  assert.match(appShell, /import \{ isPrivateDomainPage \} from "\.\.\/\.\.\/lib\/private-domain-pages"/);
  assert.match(appShell, /const productPage = isPrivateDomainPage\(page\);/);

  // The rail replaces the PI session sidebar for product pages; a product
  // page never mounts the Sidebar, so the rail's and the footer's
  // `data-nav="settings"` hooks can never be on screen at once.
  assert.match(appShell, /\{productPage \? \(\s*<PrivateDomainNav/);
  assert.match(
    appShell,
    /\{!productPage && \(!sidebarCollapsed \|\| sidebarExiting\) \? \(\s*<Sidebar/,
  );
});

test("product pages route to the Conversations and Customers surfaces and the remaining placeholders", () => {
  assert.match(appShell, /import \{ MonitorPlaceholder \} from "\.\.\/wechat\/placeholders\/MonitorPlaceholder"/);
  assert.match(appShell, /import \{ DataPlaceholder \} from "\.\.\/wechat\/placeholders\/DataPlaceholder"/);
  assert.match(appShell, /import \{ CustomersSurface \} from "\.\.\/wechat\/customers\/CustomersSurface"/);
  assert.doesNotMatch(
    appShell,
    /CustomersPlaceholder/,
    "the Customers placeholder is gone: the route renders the contact directory",
  );

  // Both surfaces get the overlay state so a connect or disconnect performed
  // in Settings -> WeChat is re-read when that overlay closes.
  assert.match(
    appShell,
    /page === "conversations" \? \(\s*<ConversationsSurface settingsOpen=\{settingsOpen\} \/>/,
  );
  assert.match(appShell, /page === "monitor" \? \(\s*<MonitorPlaceholder \/>/);
  assert.match(
    appShell,
    /page === "customers" \? \(\s*<CustomersSurface settingsOpen=\{settingsOpen\} \/>/,
  );
  assert.match(appShell, /: \(\s*<DataPlaceholder \/>/);

  // The More destinations keep their legacy routes and the lazily loaded
  // chat surface.
  assert.match(appShell, /page === "scheduled" \?/);
  assert.match(appShell, /page === "plugins" \?/);
  assert.match(appShell, /page === "pluginView" \?/);
  assert.match(appShell, /<ChatSurface visible=\{page === "chat"\} \/>/);
});

test("More opens the existing PI destinations and the sidebar brand returns to Conversations", () => {
  assert.match(appShell, /\{productPage && moreOpen \? \(\s*<MoreMenu/);
  assert.match(appShell, /moreOpen=\{moreOpen\}/);
  assert.match(appShell, /onNavigate=\{\(target\) => setPage\(target\)\}/);
  assert.match(appShell, /onMore=\{\(\) => setMoreOpen\(\(open\) => !open\)\}/);
  // The legacy Sidebar brand is the way back from the More destinations.
  assert.match(sidebar, /data-nav="home"[\s\S]*?onClick=\{\(\) => setPage\("conversations"\)\}/);

  // Window chrome, overlays, and search stay shell-level on every route.
  assert.match(appShell, /<WindowControls \/>/);
  assert.match(appShell, /<AppOverlayHost active=\{!showSplash\} \/>/);
  assert.match(appShell, /<SearchDialog open=\{searchOpen\}/);
});

test("the non-product chrome keeps a visible return to Conversations", () => {
  /*
   * macOS hides the legacy sidebar brand (`.sidebar-header > .brand`), so the
   * Assistant route (conversation topbar) and the Scheduled/Extensions route
   * band must each carry their own always-visible Conversations return.
   */
  assert.match(
    conversationTopbar,
    /data-nav="product-home"[\s\S]*?onClick=\{\(\) => setPage\("conversations"\)\}/,
  );
  assert.match(conversationTopbar, /ariaLabel=\{t\("privateDomain\.nav\.conversations"\)\}/);

  // The route band's return lives in the leading no-drag cluster beside the
  // collapsed-sidebar actions, so the window drag rectangle stays intact.
  assert.match(appShell, /<div className="main-titlebar-left no-drag">/);
  const routeBandReturn = appShell.match(
    /<TooltipButton[^>]*titlebar-brand-return[\s\S]*?<\/TooltipButton>/,
  )?.[0] ?? "";
  assert.match(routeBandReturn, /data-nav="product-home"/);
  assert.match(routeBandReturn, /onClick=\{\(\) => setPage\("conversations"\)\}/);
  assert.match(routeBandReturn, /<BrandLogo size=\{16\} \/>/);
  // Window controls are not reimplemented in the route band.
  assert.doesNotMatch(routeBandReturn, /window-controls|WindowControls/);
  assert.match(
    appShell,
    /\{sidebarCollapsed && \(\s*<CollapsedTitlebarActions[\s\S]*?onToggleSidebar=\{reopenSidebar\}/,
  );
});

test("the macOS rail starts below the native traffic lights", () => {
  /*
   * The 64px product rail reaches the window's left edge, where macOS paints
   * the traffic-light cluster (x16–76, y16). The rail must start its column
   * below that band, and fullscreen (no native lights) must collapse back.
   */
  assert.match(
    privateDomainStyles,
    /:root\[data-platform="darwin"\] \.private-domain-nav \{\s*padding-top: var\(--ds-toolbar-height\);\s*\}/,
  );
  assert.match(
    privateDomainStyles,
    /:root\[data-platform="darwin"\]\[data-fullscreen="true"\] \.private-domain-nav \{\s*padding-top: 12px;\s*\}/,
  );
  // The brand lockup and the icons stay inside that padded column.
  assert.match(
    privateDomainStyles,
    /\.private-domain-nav \{\s*display: flex;[\s\S]*?width: 64px;[\s\S]*?padding: 12px 6px 14px;/,
  );
  // One square hit target per destination, centered on the rail's axis.
  assert.match(
    privateDomainStyles,
    /\.private-domain-nav \[data-nav\] \{\s*position: relative;\s*display: grid;\s*width: 44px;\s*height: 44px;\s*place-items: center;/,
  );
  // The active destination sits on the window edge, level with its icon.
  assert.match(
    privateDomainStyles,
    /\.private-domain-nav \[data-nav\]\.active::before \{[\s\S]*?width: 3px;[\s\S]*?background: var\(--ds-accent\);/,
  );
});

test("the product titlebar shows only the page label", async () => {
  await withShell(({ render, ProductTitlebar }) => {
    const html = render(ProductTitlebar, { page: "monitor" });
    assert.match(html, /class="main-titlebar product-titlebar"/);
    // The rail already owns the destinations; the bar repeats no brand or
    // second home button.
    assert.doesNotMatch(html, /data-nav="product-home"/);
    assert.doesNotMatch(html, /product-titlebar-brand/);
    assert.match(html, /class="product-titlebar-title"[^>]*>Monitor</);
    assert.match(html, /class="window-chrome-drag"/);
    // Window controls stay in WindowControls; the product bar never copies
    // them.
    assert.doesNotMatch(html, /window-controls|Minimize|Maximize/);
  });
});

test("More lists the secondary PI destinations and no Settings duplicate", async () => {
  await withShell(({ render, MoreMenu }) => {
    const html = render(MoreMenu, {
      onNavigate: noop,
      onClose: noop,
    });
    assert.match(html, /class="private-domain-more-menu"[^>]*role="menu"/);
    assert.match(html, /aria-label="More"/);
    const items = [...html.matchAll(/role="menuitem"[^>]*>([^<]+)</g)].map(
      (match) => match[1],
    );
    assert.deepEqual(items, ["Scheduled", "Plugins"]);
    // Stable automation hooks for the destinations behind More, so E2E probes
    // never have to match localized labels.
    for (const hook of ["more-scheduled", "more-plugins"]) {
      assert.match(html, new RegExp(`data-nav="${hook}"`));
    }
    // Settings stays the rail gear's single entry.
    assert.doesNotMatch(html, /more-settings/);
    assert.doesNotMatch(html, /more-assistant/);
  });
});

test("the brand is the return path to the PI Assistant, not a More item", () => {
  assert.match(privateDomainNav, /className="private-domain-brand"/);
  assert.match(
    privateDomainNav,
    /onClick=\{\(\) => onNavigate\("chat"\)\}/,
    "the brand opens the PI Assistant shell",
  );
  assert.doesNotMatch(privateDomainNav, /data-nav="assistant"/);
  assert.doesNotMatch(privateDomainNav, /IconSparkles/);
  assert.doesNotMatch(moreMenu, /more-assistant/);
  assert.doesNotMatch(moreMenu, /privateDomain\.more\.assistant/);
});

test("More returns keyboard focus to its rail trigger on Escape and selection", () => {
  // The trigger lives in the rail; both dismiss paths put focus back on it so
  // a keyboard user never falls through to the document.
  assert.match(
    moreMenu,
    /function returnFocusToTrigger\(\) \{\s*document\.querySelector<HTMLElement>\('\[data-nav="more"\]'\)\?\.focus\(\);/,
  );
  assert.match(
    moreMenu,
    /onClose\(\);\s*\/\/ Escape dismisses without a pointer[\s\S]*?returnFocusToTrigger\(\);/,
  );
  assert.match(
    moreMenu,
    /const go = \(page: AppState\["page"\]\) => \{\s*onNavigate\(page\);\s*onClose\(\);\s*returnFocusToTrigger\(\);/,
  );
  // role="menu" also owns arrow-key roving between its menuitem buttons.
  assert.match(moreMenu, /nextMenuItemIndex\(/);
  // A pointer dismissal must not steal focus from what the pointer landed on.
  const pointerDismiss = moreMenu.match(
    /const onPointerDown = \(event: PointerEvent\) => \{[\s\S]*?\n    \};/,
  )?.[0] ?? "";
  assert.match(pointerDismiss, /onClose\(\);/);
  assert.doesNotMatch(pointerDismiss, /returnFocusToTrigger/);
});
