# Private-Domain Shell and Onboarding (P1-B-1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the app open on a branded Conversations surface, with a five-column private-domain IA, placeholders, and an in-surface first-run connection flow, while keeping the existing PI shell reachable under a secondary More surface.

**Architecture:** Extend the existing `AppShell` and renderer page state; do not add a second product shell. A new `PrivateDomainNav` rail is rendered for product pages, the existing `Sidebar` remains the secondary navigation for More destinations, and `ConversationsSurface` owns the unconfigured onboarding state until P1-B-2 adds the WeChat conversation list.

**Tech Stack:** React 19, TypeScript, Zustand renderer store, existing `components/ui.tsx` primitives, existing `wechat-connection-flow`, Electron preload API, Node `node:test`, Vite SSR render tests.

**Spec:** `docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md`

## Global Constraints

- Brand: `私域助手` in zh-CN/zh-TW, `Private-Domain Assistant` in other locales.
- Primary IA: Conversations / Monitor / Customers / Data, with Settings in the footer.
- Existing PI destinations stay reachable under the secondary More surface; do not remove the AI runtime, sessions, plugins, or scheduled tasks.
- No second AI SDK, agent loop, permission model, or product shell.
- WeChat data remains read-only; no sending, hooks, or UI automation.
- All user-visible strings use i18n in all nine locales; no literal UI copy.
- Use `components/ui.tsx` and `features/settings/primitives.tsx` primitives; do not reimplement buttons, badges, cards, or toggles.
- Keep `Sidebar.tsx` and `AppShell.tsx` from growing into new business logic; put new code in `features/wechat/shell/` and `features/wechat/conversations/`.
- Do not run `verify:ui:*` in this plan unless the user explicitly asks in the execution task.
- No real WeChat keys, message bodies, or account paths in tests or fixtures.

---

### Task 1: Product page model and default route

**Files:**
- Create: `apps/desktop/src/lib/private-domain-pages.ts`
- Modify: `apps/desktop/src/stores/app-state.ts:200`
- Modify: `apps/desktop/src/stores/slices/initial-state.ts:84-90`
- Test: `apps/desktop/test/private-domain-pages.test.mjs`

**Interfaces:**
- Consumes: existing `AppState` page union and Zustand navigation slice.
- Produces:
  ```ts
  export const PRIVATE_DOMAIN_PAGES = ["conversations", "monitor", "customers", "data"] as const;
  export type PrivateDomainPage = (typeof PRIVATE_DOMAIN_PAGES)[number];
  export const DEFAULT_PRIVATE_DOMAIN_PAGE = "conversations";
  export function isPrivateDomainPage(value: string): value is PrivateDomainPage;
  ```

- [ ] **Step 1: Write the failing test**

```js
// apps/desktop/test/private-domain-pages.test.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));

const {
  DEFAULT_PRIVATE_DOMAIN_PAGE,
  PRIVATE_DOMAIN_PAGES,
  isPrivateDomainPage,
} = await import("../src/lib/private-domain-pages.ts");

test("private-domain page guard accepts exactly the product destinations", () => {
  for (const page of PRIVATE_DOMAIN_PAGES) assert.equal(isPrivateDomainPage(page), true);
  for (const page of ["chat", "scheduled", "plugins", "pluginView", "more", ""]) {
    assert.equal(isPrivateDomainPage(page), false);
  }
});

test("the product opens on Conversations", () => {
  assert.equal(DEFAULT_PRIVATE_DOMAIN_PAGE, "conversations");
});
```

- [ ] **Step 2: Run it and verify it fails**

Run: `node --test test/private-domain-pages.test.mjs`
Expected: FAIL because `private-domain-pages.ts` does not exist.

- [ ] **Step 3: Implement the page model**

```ts
// apps/desktop/src/lib/private-domain-pages.ts
export const PRIVATE_DOMAIN_PAGES = [
  "conversations",
  "monitor",
  "customers",
  "data",
] as const;

export type PrivateDomainPage = (typeof PRIVATE_DOMAIN_PAGES)[number];
export const DEFAULT_PRIVATE_DOMAIN_PAGE: PrivateDomainPage = "conversations";

const privateDomainPages = new Set<string>(PRIVATE_DOMAIN_PAGES);

export function isPrivateDomainPage(value: string): value is PrivateDomainPage {
  return privateDomainPages.has(value);
}
```

Modify `apps/desktop/src/stores/app-state.ts`:

```ts
page:
  | "conversations"
  | "monitor"
  | "customers"
  | "data"
  | "chat"
  | "scheduled"
  | "plugins"
  | "pluginView";
```

Modify `apps/desktop/src/stores/slices/initial-state.ts`:

```ts
import { DEFAULT_PRIVATE_DOMAIN_PAGE } from "../../lib/private-domain-pages";
// ...
page: DEFAULT_PRIVATE_DOMAIN_PAGE,
navStack: [{ page: DEFAULT_PRIVATE_DOMAIN_PAGE }],
```

Update any existing test that asserts the bootstrap page is `chat` to expect
`conversations`; do not change `dropStalePluginPages` or plugin routing in this
task.

- [ ] **Step 4: Run the test and the affected store tests**

Run:
```bash
node --test test/private-domain-pages.test.mjs test/app-store-sidebar.test.mjs test/plugin-page-routing.test.mjs
```
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/lib/private-domain-pages.ts apps/desktop/src/stores/app-state.ts apps/desktop/src/stores/slices/initial-state.ts apps/desktop/test/private-domain-pages.test.mjs
git commit -m "feat(wechat): add the private-domain product page model"
```

---

### Task 2: Branding keys and the private-domain navigation rail

**Files:**
- Create: `apps/desktop/src/features/wechat/shell/PrivateDomainNav.tsx`
- Create: `apps/desktop/src/styles/private-domain.css`
- Modify: `apps/desktop/src/styles/globals.css`
- Modify: `apps/desktop/src/components/icons.tsx` only if an icon export is missing
- Modify: `packages/i18n/src/locales/en/index.ts` and all eight sibling locale catalogs
- Modify: `packages/shared/src/protocol.ts` to add `APP_DISPLAY_NAME = "Private-Domain Assistant"`
- Modify: `apps/desktop/electron/main/bootstrap/window.ts` to use `APP_DISPLAY_NAME` for the window title
- Test: `apps/desktop/test/private-domain-nav.test.mjs`

**Interfaces:**
- Consumes: `PrivateDomainPage` and `isPrivateDomainPage` from Task 1; existing `TooltipButton`, `BrandLogo`, `IconChat`, `IconMonitor`, `IconUser`, `IconDatabase`, `IconMore`, `IconSettings`.
- Produces:
  ```ts
  export type PrivateDomainNavProps = {
    page: AppState["page"];
    onNavigate: (page: PrivateDomainPage) => void;
    onMore: () => void;
    onOpenSettings: () => void;
  };
  ```

- [ ] **Step 1: Add failing catalog and render tests**

Add a test that renders the rail with English i18n and asserts the order:
```js
// apps/desktop/test/private-domain-nav.test.mjs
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

async function renderNav(run) {
  const server = await createServer({
    root: ROOT,
    configFile: false,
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

test("renders the five product destinations in order", async () => {
  await renderNav((render) => {
    const html = render({
      page: "conversations",
      onNavigate: () => undefined,
      onMore: () => undefined,
      onOpenSettings: () => undefined,
    });
    const order = [...html.matchAll(/data-nav="(conversations|monitor|customers|data)"/g)]
      .map((match) => match[1]);
    assert.deepEqual(order, ["conversations", "monitor", "customers", "data"]);
    assert.match(html, /Conversations/);
    assert.match(html, /Private-Domain Assistant/);
    assert.match(html, /More/);
    assert.doesNotMatch(html, /Plugin marketplace/);
  });
});
```

- [ ] **Step 2: Add the i18n keys to every catalog**

Use this shape at the top level of each locale catalog. English values:

```ts
privateDomain: {
  nav: {
    label: "Private-domain navigation",
    conversations: "Conversations",
    monitor: "Monitor",
    customers: "Customers",
    data: "Data",
    more: "More",
  },
  more: {
    assistant: "Assistant",
    scheduled: "Scheduled",
    plugins: "Plugins",
  },
  onboarding: {
    title: "Connect your WeChat account",
    body: "Read your local WeChat conversations with the assistant. WeChat data stays read-only.",
  },
  placeholders: {
    monitorTitle: "Monitor is not available yet",
    monitorBody: "Issue tracking and follow-up will be added in a later phase.",
    customersTitle: "Customers is not available yet",
    customersBody: "Read-only customer profiles will be added in a later phase.",
    dataTitle: "Data is not available yet",
    dataBody: "Export and archive tools will be added in a later phase.",
    conversationsReadyTitle: "Your conversations will appear here",
    conversationsReadyBody: "The conversation list is the next product slice.",
  },
},
```

Use the same keys in all nine catalogs. Translate zh-CN/zh-TW; use the English values as the fallback copy in the other locales. Set `app.shellName` to `私域助手` in zh-CN/zh-TW and `Private-Domain Assistant` in the other catalogs; keep the existing tagline behavior unless a catalog has no tagline key.

Add the display-name constant without changing the installer/update identity:

```ts
// packages/shared/src/protocol.ts
export const APP_DISPLAY_NAME = "Private-Domain Assistant";
```

Import and use `APP_DISPLAY_NAME` only for the window title in
`apps/desktop/electron/main/bootstrap/window.ts`. Do not change `APP_NAME`
or the Electron app ID/package identity.

- [ ] **Step 3: Write the rail component**

```tsx
// apps/desktop/src/features/wechat/shell/PrivateDomainNav.tsx
import { useTranslation } from "react-i18next";
import {
  IconChat,
  IconDatabase,
  IconMonitor,
  IconMore,
  IconSettings,
  IconUser,
} from "../../../components/icons";
import { BrandLogo } from "../../../components/BrandLogo";
import { TooltipButton } from "../../../components/ui";
import {
  type PrivateDomainPage,
  isPrivateDomainPage,
} from "../../../lib/private-domain-pages";
import type { AppState } from "../../../stores/app-state";

export type PrivateDomainNavProps = {
  page: AppState["page"];
  onNavigate: (page: PrivateDomainPage) => void;
  onMore: () => void;
  onOpenSettings: () => void;
};

const items = [
  { page: "conversations", label: "privateDomain.nav.conversations", Icon: IconChat },
  { page: "monitor", label: "privateDomain.nav.monitor", Icon: IconMonitor },
  { page: "customers", label: "privateDomain.nav.customers", Icon: IconUser },
  { page: "data", label: "privateDomain.nav.data", Icon: IconDatabase },
] as const;

export function PrivateDomainNav({
  page,
  onNavigate,
  onMore,
  onOpenSettings,
}: PrivateDomainNavProps) {
  const { t } = useTranslation();
  return (
    <nav className="private-domain-nav" aria-label={t("privateDomain.nav.label")}>
      <div className="private-domain-brand">
        <BrandLogo size={22} />
        <span>{t("app.shellName")}</span>
      </div>
      <div className="private-domain-items">
        {items.map(({ page: target, label, Icon }) => (
          <TooltipButton
            key={target}
            type="button"
            className={isPrivateDomainPage(page) && page === target ? "active" : undefined}
            tooltip={t(label)}
            ariaLabel={t(label)}
            data-nav={target}
            onClick={() => onNavigate(target)}
          >
            <Icon size={18} aria-hidden />
          </TooltipButton>
        ))}
      </div>
      <div className="private-domain-footer">
        <TooltipButton
          type="button"
          tooltip={t("privateDomain.nav.more")}
          ariaLabel={t("privateDomain.nav.more")}
          data-nav="more"
          onClick={onMore}
        >
          <IconMore size={18} aria-hidden />
        </TooltipButton>
        <TooltipButton
          type="button"
          tooltip={t("nav.settings")}
          ariaLabel={t("nav.settings")}
          data-nav="settings"
          onClick={onOpenSettings}
        >
          <IconSettings size={18} aria-hidden />
        </TooltipButton>
      </div>
    </nav>
  );
}
```

- [ ] **Step 4: Add the rail styles**

Create `apps/desktop/src/styles/private-domain.css` with token-based rules, and import it in `globals.css` before `responsive.css`:

```css
.private-domain-nav {
  display: flex;
  flex-direction: column;
  width: 72px;
  min-width: 72px;
  height: 100%;
  padding: 16px 8px;
  gap: 12px;
  border-right: 1px solid var(--border);
  background: var(--surface);
}

.private-domain-brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  font-weight: 600;
  text-align: center;
  color: var(--text);
}

.private-domain-items,
.private-domain-footer {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.private-domain-footer {
  margin-top: auto;
}

.private-domain-nav [data-nav] {
  width: 44px;
  height: 40px;
  border-radius: 10px;
}

.private-domain-nav [data-nav].active {
  background: var(--accent-soft);
  color: var(--accent);
}
```

At narrow widths, hide the brand text and keep the icons; add a media query in the same file. Do not add inline styles.

- [ ] **Step 5: Run the nav test and catalogs test**

Run:
```bash
node --test test/private-domain-nav.test.mjs
pnpm --filter @pi-desktop/i18n test
```
Expected: PASS. If existing tests assert `PI-Desktop` as `app.shellName`, update those expectations to the new brand in the same task.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/features/wechat/shell/PrivateDomainNav.tsx apps/desktop/src/styles/private-domain.css apps/desktop/src/styles/globals.css apps/desktop/src/components/icons.tsx packages/i18n/src/locales packages/shared/src/protocol.ts apps/desktop/electron/main/bootstrap/window.ts apps/desktop/test/private-domain-nav.test.mjs
git commit -m "feat(wechat): add the private-domain navigation rail and branding"
```

---

### Task 3: Reusable connection-flow hook and Conversations onboarding

**Files:**
- Create: `apps/desktop/src/features/wechat/use-wechat-connection-flow.ts`
- Create: `apps/desktop/src/features/wechat/conversations/ConversationsOnboarding.tsx`
- Create: `apps/desktop/src/features/wechat/conversations/ConversationsReadyPlaceholder.tsx`
- Create: `apps/desktop/src/features/wechat/conversations/ConversationsSurface.tsx`
- Modify: `apps/desktop/src/features/wechat/WechatSettingsPage.tsx` to use the hook
- Test: `apps/desktop/test/wechat-conversations-onboarding.test.mjs`

**Interfaces:**
- Consumes: `createWechatConnectionFlow`, `wechatApi`, `WechatConnectionCard`.
- Produces:
  ```ts
  export function useWechatConnectionFlow(): {
    flow: WechatConnectionFlow;
    state: WechatConnectionFlowState;
  };

  export function ConversationsOnboarding(props: {
    state: WechatConnectionFlowState;
    flow: WechatConnectionFlow;
  }): JSX.Element;

  export function ConversationsSurface(): JSX.Element;
  ```

- [ ] **Step 1: Write a failing render test for the unconfigured surface**

Use a presentational test with a synthetic status and the existing `WechatConnectionCard` model:
```js
test("unconfigured Conversations shows the connect flow and product copy", async () => {
  const server = await createServer({ /* same SSR setup as Task 2 */ });
  try {
    const { ConversationsOnboarding } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/ConversationsOnboarding.tsx",
    );
    const state = {
      status: { state: "disconnected", configured: false, platformSupported: true },
      loading: false,
      busy: null,
      actionError: null,
      staged: { root: null, keyRing: null, imageKeys: false },
      acquisition: null,
      consentChecked: false,
      replacing: false,
    };
    const noop = async () => undefined;
    const fakeFlow = {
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
    const html = renderToStaticMarkup(
      createElement(ConversationsOnboarding, {
        state,
        flow: fakeFlow,
      }),
    );
    assert.match(html, /Connect your WeChat account/);
    assert.match(html, /Read your local WeChat conversations/);
    assert.match(html, /Choose folder/);
  } finally {
    await server.close();
  }
});
```
Define `fakeFlow` with no-op actions that match `WechatConnectionFlow`.

- [ ] **Step 2: Run it and verify it fails**

Run: `node --test test/wechat-conversations-onboarding.test.mjs`
Expected: FAIL because the components do not exist.

- [ ] **Step 3: Implement the shared flow hook**

```ts
// apps/desktop/src/features/wechat/use-wechat-connection-flow.ts
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { wechatApi } from "./wechat-api";
import {
  createWechatConnectionFlow,
  type WechatConnectionFlow,
  type WechatConnectionFlowState,
} from "./wechat-connection-flow";

export function useWechatConnectionFlow(): {
  flow: WechatConnectionFlow;
  state: WechatConnectionFlowState;
} {
  const flow = useMemo(() => createWechatConnectionFlow(wechatApi), []);
  const state = useSyncExternalStore(flow.subscribe, flow.getState, flow.getState);
  useEffect(() => {
    void flow.load();
    return () => {
      flow.discardStaged();
      flow.dispose();
    };
  }, [flow]);
  return { flow, state };
}
```

Move the equivalent `useMemo`/`useSyncExternalStore`/`useEffect` logic out of `WechatSettingsPage.tsx` to use this hook. Keep its existing action wiring and confirmation dialog unchanged.

- [ ] **Step 4: Implement onboarding and the surface**

`ConversationsOnboarding` renders a centered product intro and the existing connection card. It must use `SettingsCard`/existing primitives, not new buttons or cards:

```tsx
export function ConversationsOnboarding({ state, flow }: Props) {
  const { t } = useTranslation();
  if (state.status === null) return <div className="private-domain-loading">{t("common.loading")}</div>;
  return (
    <div className="conversations-onboarding">
      <header className="conversations-onboarding-intro">
        <h1>{t("privateDomain.onboarding.title")}</h1>
        <p>{t("privateDomain.onboarding.body")}</p>
      </header>
      <WechatConnectionCard
        status={state.status}
        staged={state.staged}
        acquisition={state.acquisition}
        consentChecked={state.consentChecked}
        onConsentChange={flow.setConsent}
        busy={state.busy !== null}
        replacing={state.replacing}
        onChooseRoot={() => void flow.chooseRoot()}
        onImportKeyRing={() => void flow.importKeyRing()}
        onImportImageKeys={() => void flow.importImageKeys()}
        onAcquireKeys={() => void flow.acquireKeys()}
        onConnect={() => void flow.connect()}
        onCancel={() => void flow.cancel()}
        onDisconnect={() => void flow.disconnect()}
        onReplaceKeys={() => void flow.replace()}
        onRefresh={() => void flow.refresh()}
        onRetry={() => void flow.refresh()}
      />
    </div>
  );
}
```

Create the connected placeholder in its own file so P1-B-2 can replace it without
touching the onboarding container:

```tsx
// apps/desktop/src/features/wechat/conversations/ConversationsReadyPlaceholder.tsx
import { useTranslation } from "react-i18next";
import { SettingsCard } from "../../settings/primitives";

export function ConversationsReadyPlaceholder() {
  const { t } = useTranslation();
  return (
    <div className="conversations-ready-placeholder" role="status">
      <SettingsCard
        title={t("privateDomain.placeholders.conversationsReadyTitle")}
      >
        <p>{t("privateDomain.placeholders.conversationsReadyBody")}</p>
      </SettingsCard>
    </div>
  );
}
```

`ConversationsSurface` owns the hook and chooses:
- `status === null` or loading: a loading state;
- `status.configured === false`: `ConversationsOnboarding`;
- configured: `ConversationsReadyPlaceholder` until P1-B-2 lands.

Add focused CSS `.conversations-onboarding`, `.conversations-surface`, and
`.conversations-ready-placeholder` to `private-domain.css`; use a single
scroll container and the design tokens.

- [ ] **Step 5: Run tests**

```bash
node --test test/wechat-conversations-onboarding.test.mjs test/wechat-settings-render.test.mjs
pnpm --filter @pi-desktop/desktop typecheck
```
Expected: PASS; the Settings page behavior is unchanged.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/features/wechat/use-wechat-connection-flow.ts apps/desktop/src/features/wechat/conversations/ConversationsOnboarding.tsx apps/desktop/src/features/wechat/conversations/ConversationsReadyPlaceholder.tsx apps/desktop/src/features/wechat/conversations/ConversationsSurface.tsx apps/desktop/src/features/wechat/WechatSettingsPage.tsx apps/desktop/src/styles/private-domain.css apps/desktop/test/wechat-conversations-onboarding.test.mjs
git commit -m "feat(wechat): add in-surface onboarding for Conversations"
```

---

### Task 4: Product placeholders and the Conversations route shell

**Files:**
- Create: `apps/desktop/src/features/wechat/placeholders/ProductPlaceholder.tsx`
- Create: `apps/desktop/src/features/wechat/placeholders/MonitorPlaceholder.tsx`
- Create: `apps/desktop/src/features/wechat/placeholders/CustomersPlaceholder.tsx`
- Create: `apps/desktop/src/features/wechat/placeholders/DataPlaceholder.tsx`
- Test: `apps/desktop/test/private-domain-placeholders.test.mjs`

**Interfaces:**
- Consumes: `SettingsCard`, `Badge`, `t`, and the i18n keys from Task 2.
- Produces:
  ```ts
  export function ProductPlaceholder(props: {
    title: string;
    body: string;
  }): JSX.Element;
  export function MonitorPlaceholder(): JSX.Element;
  export function CustomersPlaceholder(): JSX.Element;
  export function DataPlaceholder(): JSX.Element;
  ```

- [ ] **Step 1: Write a render test**

```js
test("placeholders state that the surfaces are not available yet", async () => {
  // use the same SSR helper and render MonitorPlaceholder/CustomersPlaceholder/DataPlaceholder
  assert.match(html, /Monitor is not available yet/);
  assert.match(html, /Customers is not available yet/);
  assert.match(html, /Data is not available yet/);
});
```

- [ ] **Step 2: Run it and verify it fails**

Run: `node --test test/private-domain-placeholders.test.mjs`
Expected: FAIL because the components do not exist.

- [ ] **Step 3: Implement the placeholder component and wrappers**

```tsx
export function ProductPlaceholder({ title, body }: { title: string; body: string }) {
  return (
    <div className="product-placeholder" role="status">
      <SettingsCard title={title}>
        <p>{body}</p>
      </SettingsCard>
    </div>
  );
}

export function MonitorPlaceholder() {
  const { t } = useTranslation();
  return (
    <ProductPlaceholder
      title={t("privateDomain.placeholders.monitorTitle")}
      body={t("privateDomain.placeholders.monitorBody")}
    />
  );
}
```

Implement Customers and Data with the corresponding keys. Add `.product-placeholder` to `private-domain.css`; it should be a single centered card, not a fake dashboard.

- [ ] **Step 4: Run the test**

Run: `node --test test/private-domain-placeholders.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/features/wechat/placeholders apps/desktop/src/styles/private-domain.css apps/desktop/test/private-domain-placeholders.test.mjs
git commit -m "feat(wechat): add private-domain placeholder surfaces"
```

---

### Task 5: Integrate the product rail, Conversations route, and More surface into AppShell

**Files:**
- Create: `apps/desktop/src/features/wechat/shell/ProductTitlebar.tsx`
- Create: `apps/desktop/src/features/wechat/shell/MoreMenu.tsx`
- Modify: `apps/desktop/src/features/app/AppShell.tsx:148-335`
- Modify: `apps/desktop/src/components/Sidebar.tsx` brand target from `chat` to `conversations` when returning from More
- Modify: `apps/desktop/src/components/SidebarNavigation.tsx` only if the More return label belongs there
- Test: `apps/desktop/test/private-domain-app-shell.test.mjs`

**Interfaces:**
- Consumes: `PrivateDomainNav`, `ConversationsSurface`, placeholder components, `isPrivateDomainPage`, existing `setPage`, `openSettings`.
- Produces: product pages render without the PI session sidebar; More renders the existing `Sidebar` and existing PI routes; the brand/back action returns to Conversations.

- [ ] **Step 1: Write failing source/SSR shell tests**

Add a source-contract test that asserts:
- `AppShell` imports `PrivateDomainNav`, `ConversationsSurface`, and `isPrivateDomainPage`;
- product pages are rendered through the new branch;
- the existing `Sidebar` remains rendered for non-product pages;
- the brand/back action returns to `conversations`.

```js
test("AppShell separates the product rail from the More shell", async () => {
  const app = await readFile(new URL("../src/features/app/AppShell.tsx", import.meta.url), "utf8");
  assert.match(app, /PrivateDomainNav/);
  assert.match(app, /ConversationsSurface/);
  assert.match(app, /isPrivateDomainPage/);
  assert.match(app, /page === "monitor"/);
  assert.match(app, /<Sidebar/);
});
```

- [ ] **Step 2: Run it and verify it fails**

Run: `node --test test/private-domain-app-shell.test.mjs`
Expected: FAIL because the integration does not exist.

- [ ] **Step 3: Implement the product route switch**

In `AppShell`, compute:

```ts
const productPage = isPrivateDomainPage(page);
```

Render the product rail and the existing sidebar as alternatives:

```tsx
{productPage ? (
  <PrivateDomainNav
    page={page}
    onNavigate={(target) => setPage(target)}
    onMore={() => setMoreOpen(true)}
    onOpenSettings={() => openSettings()}
  />
) : null}
{!productPage && (!sidebarCollapsed || sidebarExiting) ? (
  <Sidebar /* existing props unchanged */ />
) : null}
```

Add a `MoreMenu` component in `apps/desktop/src/features/wechat/shell/MoreMenu.tsx`:

```tsx
// apps/desktop/src/features/wechat/shell/MoreMenu.tsx
import { useTranslation } from "react-i18next";
import { Button } from "../../../components/ui";
import type { AppState } from "../../../stores/app-state";

export function MoreMenu({
  onNavigate,
  onOpenSettings,
  onClose,
}: {
  onNavigate: (page: AppState["page"]) => void;
  onOpenSettings: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const go = (page: AppState["page"]) => {
    onNavigate(page);
    onClose();
  };
  return (
    <div className="private-domain-more-menu" role="menu">
      <Button variant="ghost" size="sm" role="menuitem" onClick={() => go("chat")}>
        {t("privateDomain.more.assistant")}
      </Button>
      <Button variant="ghost" size="sm" role="menuitem" onClick={() => go("scheduled")}>
        {t("privateDomain.more.scheduled")}
      </Button>
      <Button variant="ghost" size="sm" role="menuitem" onClick={() => go("plugins")}>
        {t("privateDomain.more.plugins")}
      </Button>
      <Button variant="ghost" size="sm" role="menuitem" onClick={onOpenSettings}>
        {t("nav.settings")}
      </Button>
    </div>
  );
}
```

Add `privateDomain.more.assistant/scheduled/plugins` to all catalogs in Task 2,
with English values `Assistant`, `Scheduled`, and `Plugins`. The popover is
rendered by `AppShell` adjacent to `PrivateDomainNav` when `moreOpen` is true.

Add the titlebar and More popover state:

```tsx
// apps/desktop/src/features/wechat/shell/ProductTitlebar.tsx
import { useTranslation } from "react-i18next";
import type { AppState } from "../../../stores/app-state";

const TITLE_KEYS: Partial<Record<AppState["page"], string>> = {
  conversations: "privateDomain.nav.conversations",
  monitor: "privateDomain.nav.monitor",
  customers: "privateDomain.nav.customers",
  data: "privateDomain.nav.data",
};

export function ProductTitlebar({ page }: { page: AppState["page"] }) {
  const { t } = useTranslation();
  const key = TITLE_KEYS[page];
  return (
    <div className="main-titlebar product-titlebar">
      <span>{key ? t(key) : t("app.shellName")}</span>
      <div className="window-chrome-drag" aria-hidden />
    </div>
  );
}
```

In `AppShell`:

```tsx
const [moreOpen, setMoreOpen] = useState(false);
// ...
{productPage ? (
  <ProductTitlebar page={page} />
) : page === "chat" ? (
  <ConversationTopbar ... />
) : (
  <div className="main-titlebar">...</div>
)}
{moreOpen ? (
  <MoreMenu
    onNavigate={(target) => setPage(target)}
    onOpenSettings={() => openSettings()}
    onClose={() => setMoreOpen(false)}
  />
) : null}
```

```tsx
{productPage ? (
  page === "conversations" ? <ConversationsSurface /> :
  page === "monitor" ? <MonitorPlaceholder /> :
  page === "customers" ? <CustomersPlaceholder /> :
  <DataPlaceholder />
) : /* existing route switch */}
```

`ProductTitlebar` keeps the existing drag-only `main-titlebar` contract and does
not render window controls; those remain in `WindowControls`.

`ProductTitlebar` must include a drag region and a visible `More`/brand return affordance; do not reimplement window controls. It should use the current page's i18n label and the existing window chrome layout.

Change the old Sidebar brand target from `setPage("chat")` to `setPage("conversations")` so users can return from More. Keep the existing `data-nav="home"` test contract updated accordingly.

- [ ] **Step 4: Add shell tests for the product pages**

Extend `private-domain-app-shell.test.mjs` to assert:
- `page === "conversations"` renders `ConversationsSurface`;
- monitor/customers/data render placeholders;
- the existing `Sidebar` is not mounted for product pages;
- More opens the existing destinations and the brand/back action returns to conversations.

Use source contracts for the route branch, and SSR where the component is presentational. Do not run Electron UI E2E for this task.

- [ ] **Step 5: Run targeted checks**

```bash
node --test test/private-domain-app-shell.test.mjs test/sidebar-navigation.test.mjs test/app-shell-settings-accessibility.test.mjs test/home-empty-layout.test.mjs
pnpm --filter @pi-desktop/desktop typecheck
```
Expected: PASS. If existing tests encode the old default `chat` brand target, update only the assertions affected by the new product IA.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/features/app/AppShell.tsx apps/desktop/src/features/wechat/shell/ProductTitlebar.tsx apps/desktop/src/components/Sidebar.tsx apps/desktop/src/components/SidebarNavigation.tsx apps/desktop/test/private-domain-app-shell.test.mjs
git commit -m "feat(wechat): open the app on the private-domain shell"
```

---

### Task 6: Acceptance documentation and final P1-B-1 checks

**Files:**
- Create: `docs/superpowers/plans/2026-12-05-wechat-p1b-shell-onboarding-acceptance.md` only if the execution controller needs a run log
- Modify: `docs/spec/01-product/04-wechat-private-domain-assistant.md` only for the current P1-B status and delivered IA
- Include: `docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md`
- Include: `docs/superpowers/plans/2026-12-05-wechat-p1b-shell-onboarding.md`
- Test: the focused tests from Tasks 1-5, including `bootstrap-landing-page.test.mjs`

**Interfaces:**
- Consumes: completed P1-B-1 implementation.
- Produces: a short acceptance record with commands, pass/fail, and known gaps.

- [ ] **Step 1: Update the product spec status**

Add a concise P1-B-1 status line to the product spec change log, stating that the native shell, five-column IA, branding, placeholders, and in-Conversations onboarding are implemented; Conversations list/Assistant/media remain later P1-B slices.

- [ ] **Step 2: Run the final focused suite**

```bash
node --test test/private-domain-pages.test.mjs test/private-domain-nav.test.mjs test/wechat-conversations-onboarding.test.mjs test/private-domain-placeholders.test.mjs test/private-domain-app-shell.test.mjs test/bootstrap-landing-page.test.mjs test/sidebar-navigation.test.mjs test/wechat-settings-render.test.mjs
pnpm --filter @pi-desktop/desktop typecheck
pnpm --filter @pi-desktop/i18n test
```

Do not run the full Windows desktop suite as a gate; it is known to hang in Vite plugin tests. Do not run `verify:ui:*` unless explicitly authorized.

- [ ] **Step 3: Record the acceptance result**

Write the command list, pass counts, and any skipped checks in the execution report. State explicitly that this slice does not render WeChat conversations yet; P1-B-2 owns the list/thread.

- [ ] **Step 4: Commit**

```bash
git add docs/spec/01-product/04-wechat-private-domain-assistant.md docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md docs/superpowers/plans/2026-12-05-wechat-p1b-shell-onboarding.md
git commit -m "docs(wechat): record the P1-B-1 shell and onboarding state"
```

---

## Self-Review

- **Spec coverage:** Task 1 covers the page model; Task 2 covers brand, primary rail, and i18n; Task 3 covers in-surface onboarding; Task 4 covers placeholders; Task 5 covers AppShell/More integration; Task 6 records acceptance. Conversations list/thread, Assistant, media, and video are explicitly deferred to P1-B-2..5 plans.
- **Placeholder scan:** no TBD/TODO; placeholders are product UI states, not implementation gaps.
- **Type consistency:** `PrivateDomainPage`, `DEFAULT_PRIVATE_DOMAIN_PAGE`, `useWechatConnectionFlow`, `ConversationsOnboarding`, and the component names are used consistently across tasks.
- **Scope check:** P1-B-1 is independently buildable and testable; later phases have separate plans.

---

**Plan complete.** The next implementation step is Task 1, on a dedicated worktree; do not start it until the execution choice is confirmed.
