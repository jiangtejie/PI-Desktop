# Contacts Data Path and Customers Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Customers placeholder with a read-only, searchable contact list backed by the WeChat data service, using a typed contacts channel and a framework-free controller. Message/session search and the model-facing contacts tool stay for later slices.

**Architecture:** Add `contacts.list` to the data service (contact preflight, query filter, 500-row cap, coverage), expose it through a typed IPC channel and renderer data client, and add a Contacts controller/hook with stale-query protection. The Customers surface reuses the connection flow for loading/connect states and renders a debounced search input plus a semantic contact list; no global store data.

**Tech Stack:** Node data service, shared TypeScript contracts, Electron Main forwarder, React, Zustand (connection flow only), Node `node:test`, Vite SSR, existing CSS tokens/primitives.

**Spec:** `docs/superpowers/specs/2026-12-05-wechat-contacts-design.md`

## Global Constraints

- Read-only: no contact writes, no sending, no Moments, no avatars, no network fetch.
- The renderer receives only bounded contact metadata; no database paths, keys, raw rows, or descriptions.
- Contact-key coverage uses the existing stable `WECHAT_*` codes; missing key material is an error, not an empty list.
- Contact search is server-side (query + limit) and debounced; stale queries cannot overwrite newer results.
- All user-visible strings use i18n in all nine locales.
- Keep data state out of the central Zustand store; use the contacts controller/hook.
- No full Windows desktop suite and no `verify:ui:*` unless explicitly requested.

---

### Task 1: Service contacts.list and shared contract

**Files:**
- Modify: `packages/shared/src/wechat.ts`
- Modify: `packages/shared/src/protocol.ts`
- Modify: `packages/shared/src/protocol.test.ts`
- Modify: `packages/wechat-data/src/real.cjs`
- Modify: `packages/wechat-data/src/handler.cjs`
- Modify: `packages/wechat-data/src/service.test.mjs`

**Interfaces:**
- Produces:
  ```ts
  export type WechatContactSummary = {
    id: string;
    username: string;
    displayName: string;
    remark?: string;
    nickname?: string;
    alias?: string;
  };
  export type WechatContactPage = {
    contacts: WechatContactSummary[];
    coverage?: WechatKeyCoverage;
    nextCursor: null;
  };
  export type WechatContactsQuery = { query?: string; limit?: number };
  // IPC.invoke
  wechatContactsList: "pi-desktop/wechat/contacts.list";
  ```

- [ ] **Step 1: Add the shared contract**

Add the types near the session/message types and the channel beside
`wechatSessionsList`. Extend the protocol whitelist test for the exact
channel string.

- [ ] **Step 2: Write the failing service tests**

In `service.test.mjs`, with a fake real exposing `preflight()` and
`listContacts()`:
- maps rows to `{id, username, displayName, remark?, nickname?, alias?}`;
- filters case-insensitively across display name, remark, nickname,
  alias, and username;
- clamps the limit (default 200, max 500);
- returns `coverage` from preflight;
- missing/invalid contact coverage → `WECHAT_KEY_PARTIAL` /
  `WECHAT_KEY_INVALID` and no rows;
- fixture mode returns synthetic contacts;
- an unexpected reader error maps to a stable code without details.

- [ ] **Step 3: Implement the reader forwarder**

`real.cjs`:
```js
async function listContacts() {
  const options = init();
  return dbExplorer.getContactsData(options);
}
```
Export it.

- [ ] **Step 4: Implement the handler**

Add `FIXTURE_CONTACTS` (three rows: a friend, a group, an official
account) and `mapContact(row)`:
```js
function mapContact(row) {
  const username = String(row.username ?? "").trim();
  if (!username) return null;
  const remark = String(row.remark ?? "").trim();
  const nickname = String(row.nick_name ?? "").trim();
  const alias = String(row.alias ?? "").trim();
  const displayName = String(
    row.displayName || remark || nickname || alias || username,
  ).trim();
  return {
    id: username,
    username,
    displayName: displayName || username,
    ...(remark ? { remark } : {}),
    ...(nickname ? { nickname } : {}),
    ...(alias ? { alias } : {}),
  };
}
```
`getContacts(params)`:
- `limit = clamp(params.limit, 1, 500, 200)` (write a small helper if
  the existing clamp differs).
- `query = String(params.query ?? "").trim().toLowerCase()`.
- Fixture mode uses `FIXTURE_CONTACTS`; real mode checks
  `preflight.required.contact` (`WECHAT_KEY_INVALID` for invalid
  contact DB, `WECHAT_KEY_PARTIAL` otherwise), then
  `await real.listContacts()` with a stable error mapping.
- Map, filter by any of the five fields containing the query, stop at
  `limit`, and return `{contacts, coverage?, nextCursor:null}`.
- Add `case "contacts.list": return getContacts(params);` to the
  method switch.

- [ ] **Step 5: Run and commit**

```bash
# from packages/wechat-data
node --test src/service.test.mjs
# from packages/shared
node ../../node_modules/vitest/vitest.mjs run
```

```bash
git add packages/shared/src/wechat.ts packages/shared/src/protocol.ts packages/shared/src/protocol.test.ts packages/wechat-data/src/real.cjs packages/wechat-data/src/handler.cjs packages/wechat-data/src/service.test.mjs
git commit -m "feat(wechat): expose the read-only contact list"
```

---

### Task 2: Typed renderer contacts client and controller

**Files:**
- Modify: `apps/desktop/electron/main/wechat-service.ts`
- Modify: `apps/desktop/electron/main/ipc/wechat-ipc.ts`
- Modify: `apps/desktop/src/features/wechat/wechat-data-api.ts`
- Modify: `apps/desktop/test/wechat-data-api.test.mjs`
- Create: `apps/desktop/src/features/wechat/customers/contacts-controller.ts`
- Create: `apps/desktop/src/features/wechat/customers/use-wechat-contacts.ts`
- Create: `apps/desktop/test/wechat-contacts-controller.test.mjs`

**Interfaces:**
- Produces:
  ```ts
  // wechat-data-api.ts
  export type WechatContactsQuery = { query?: string; limit?: number };
  contacts(query?: WechatContactsQuery): Promise<WechatContactPage>;

  // contacts-controller.ts
  export type ContactsState = {
    contacts: WechatContactSummary[];
    loading: boolean;
    errorCode: string | null;
    coverage: WechatKeyCoverage | null;
    query: string;
  };
  export type ContactsController = {
    subscribe(listener: () => void): () => void;
    getState(): ContactsState;
    load(query: string): Promise<void>;
    retry(): Promise<void>;
    dispose(): void;
  };
  export function createContactsController(api: WechatDataApi): ContactsController;
  export function useWechatContacts(api?: WechatDataApi): {
    state: ContactsState;
    search: (query: string) => Promise<void>;
    retry: () => Promise<void>;
  };
  ```

- [ ] **Step 1: Main forwarder + IPC**

`wechat-service.ts`: `wechatContactsList(params)` calls
`contacts.list` with the 60 s timeout (same pattern as sessions).

`wechat-ipc.ts`: `handleData(IPC.invoke.wechatContactsList, (params) =>
wechatContactsList(params))`.

- [ ] **Step 2: Data-client test**

Add a `contacts({query:"wang",limit:500})` case asserting
`IPC.invoke.wechatContactsList` with exactly
`{query:"wang", limit:500}` and the stable error code. Defaults send
`{query:"", limit:200}` when called without arguments.

- [ ] **Step 3: Implement the data client**

```ts
contacts: (query = {}) =>
  invokeWechat<WechatContactPage>(IPC.invoke.wechatContactsList, {
    query: query.query ?? "",
    limit: query.limit ?? 200,
  }),
```

- [ ] **Step 4: Write the failing controller tests**

Cover:
1. `load("")` calls `ensureConnected()` then `contacts({query:"",
   limit:500})` and publishes rows/coverage;
2. a non-connected status sets a stable error and does not call
   `contacts`;
3. two overlapping queries keep the newer rows (deferred promises);
4. `load` retains previous rows while the next query loads and marks
   `loading`;
5. a failure keeps the previous rows, sets `errorCode`, clears
   `loading`;
6. `dispose()` ignores late results; `retry()` reloads the last query.

- [ ] **Step 5: Implement the controller/hook**

Controller:
```ts
export function createContactsController(api: WechatDataApi): ContactsController {
  let state: ContactsState = {
    contacts: [], loading: false, errorCode: null, coverage: null, query: "",
  };
  let generation = 0;
  let disposed = false;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<ContactsState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const load = async (query: string) => {
    disposed = false;
    const token = ++generation;
    publish({ loading: true, errorCode: null, query });
    try {
      const status = await api.ensureConnected();
      if (disposed || token !== generation) return;
      if (status.state !== "connected") {
        publish({
          loading: false,
          errorCode: status.errorCode ?? "WECHAT_NOT_CONNECTED",
        });
        return;
      }
      const page = await api.contacts({ query, limit: 500 });
      if (disposed || token !== generation) return;
      publish({
        contacts: page.contacts,
        coverage: page.coverage ?? null,
        loading: false,
      });
    } catch (error) {
      if (disposed || token !== generation) return;
      publish({
        loading: false,
        errorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
      });
    }
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    load,
    retry: () => load(state.query),
    dispose() {
      disposed = true;
      generation += 1;
      listeners.clear();
    },
  };
}
```
The hook uses `useMemo`, `useSyncExternalStore`, loads `""` once on
mount, disposes on unmount, and exposes `search`/`retry`.

- [ ] **Step 6: Run and commit**

```bash
node --test test/wechat-contacts-controller.test.mjs test/wechat-data-api.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```

```bash
git add apps/desktop/electron/main/wechat-service.ts apps/desktop/electron/main/ipc/wechat-ipc.ts apps/desktop/src/features/wechat/wechat-data-api.ts apps/desktop/test/wechat-data-api.test.mjs apps/desktop/src/features/wechat/customers/contacts-controller.ts apps/desktop/src/features/wechat/customers/use-wechat-contacts.ts apps/desktop/test/wechat-contacts-controller.test.mjs
git commit -m "feat(wechat): load contacts through a typed controller"
```

---

### Task 3: Customers surface

**Files:**
- Create: `apps/desktop/src/features/wechat/customers/CustomersSurface.tsx`
- Modify: `apps/desktop/src/features/app/AppShell.tsx`
- Modify: `apps/desktop/src/styles/private-domain.css`
- Add i18n keys to all nine catalogs
- Create: `apps/desktop/test/wechat-customers-surface.test.mjs`
- Modify: `apps/desktop/test/private-domain-placeholders.test.mjs`
- Modify: `apps/desktop/test/private-domain-app-shell.test.mjs`

**Interfaces:**
- Produces:
  ```ts
  export type CustomersSurfaceProps = { settingsOpen?: boolean };
  export function customersSurfaceView(
    state: WechatConnectionFlowState,
  ): "loading" | "connect" | "ready";
  export function CustomersSurface(props: CustomersSurfaceProps): JSX.Element;

  export type CustomersViewProps = {
    query: string;
    state: ContactsState;
    onQueryChange: (query: string) => void;
    onRetry: () => void;
  };
  export function CustomersView(props: CustomersViewProps): JSX.Element;
  ```
  `CustomersView` is the SSR seam for the configured page. The connect /
  loading gates are pure/tested via `customersSurfaceView` and a small
  gate view.

- [ ] **Step 1: Add catalog keys**

Add a `privateDomain.customers` block to every locale:
```ts
customers: {
  title: "Customers",
  subtitle: "Read-only WeChat contacts from the connected account.",
  searchPlaceholder: "Search contacts",
  searchLabel: "Search contacts",
  loading: "Loading contacts…",
  emptyTitle: "No contacts yet",
  emptyBody: "Contacts from the connected WeChat account will appear here.",
  emptySearchTitle: "No matching contacts",
  emptySearchBody: "Try a different name, remark, or WeChat ID.",
  connectTitle: "Connect WeChat first",
  connectBody: "Open Conversations to connect your WeChat account.",
  connectAction: "Go to Conversations",
}
```
The page has no bespoke retry key: Retry is the shared
`wechat.error.retry` label rendered inside `WechatActionErrorNotice`.
zh-CN: `客户`, `已连接账号的只读微信联系人。`, `搜索联系人`,
`搜索联系人`, `正在加载联系人…`, `还没有联系人`,
`已连接微信账号的联系人会显示在这里。`, `没有匹配的联系人`,
`试试其他姓名、备注或微信号。`, `请先连接微信`,
`打开“对话”连接你的微信账号。`, `前往对话`.
zh-TW equivalent with 客戶/連線/聯絡人/載入/開啟「對話」.

- [ ] **Step 2: Write the failing SSR tests**

`CustomersView` with `en` i18n:
- loading with no rows → loading copy, `role="status"`;
- rows render display name plus remark/nickname/username (raw, no `@`
  prefix), in order;
- empty (no query) → empty title/body; empty with a loaded search
  query → no-match title/body; a failed read with no rows → the error
  notice only, never the empty copy;
- partial coverage → the shared notice;
- error → stable code + Retry;
- search input label/placeholder and value;
- retained rows + `aria-busy` when loading with rows.

Also test `customersSurfaceView`: null/loading → loading, unconfigured →
connect, configured → ready.

- [ ] **Step 3: Implement the surface**

- `CustomersSurface` uses `useWechatConnectionFlow`,
  `useSettingsCloseRefresh(flow, settingsOpen)`, and
  `customersSurfaceView`.
- Loading → `common.loading` status; connect → a centered card with
  title/body and a `Button` that calls
  `useAppStore.getState().setPage("conversations")`.
- Ready → `CustomersReady`, which owns `useWechatContacts`, a local
  query state, a 200 ms debounced effect for subsequent queries (the
  hook already loads the initial empty query), and renders
  `CustomersView`.
- `CustomersView`: header, `Input` search, `WechatCoverageNotice`,
  `WechatActionErrorNotice` on error, list/empty/loading, Retry.
- On Settings close, reload the current query (a `settingsOpen`
  true→false transition inside `CustomersReady`, or pass a refresh
  nonce from the surface).
- Replace the `customers` route in `AppShell` with
  `<CustomersSurface settingsOpen={settingsOpen} />`; remove the
  placeholder import.
- Update the placeholder tests: Customers is no longer a placeholder;
  Monitor/Data remain.

- [ ] **Step 4: Add CSS**

Token-only `.customers-*` rules: centered max-width content, header,
search width, list rows with borders/radius, secondary muted line,
empty/connect cards; one scroll container.

- [ ] **Step 5: Run and commit**

```bash
node --test test/wechat-customers-surface.test.mjs test/wechat-contacts-controller.test.mjs test/private-domain-placeholders.test.mjs test/private-domain-app-shell.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node ../../node_modules/vitest/vitest.mjs run   # from packages/i18n
node scripts/check-style-tokens.mjs
```

```bash
git add apps/desktop/src/features/wechat/customers/CustomersSurface.tsx apps/desktop/src/features/app/AppShell.tsx apps/desktop/src/styles/private-domain.css packages/i18n/src/locales apps/desktop/test/wechat-customers-surface.test.mjs apps/desktop/test/private-domain-placeholders.test.mjs apps/desktop/test/private-domain-app-shell.test.mjs
git commit -m "feat(wechat): render the Customers contact page"
```

---

### Task 4: Documentation and acceptance

**Files:**
- Modify: `docs/spec/01-product/04-wechat-private-domain-assistant.md`
- Include: `docs/superpowers/specs/2026-12-05-wechat-contacts-design.md`
- Include: `docs/superpowers/plans/2026-12-05-wechat-contacts.md`
- Test: focused contacts suite

- [ ] **Step 1: Update the product spec**

Add a change-log entry: the Customers page now renders a read-only
searchable contact list from `contacts.list` (bounded 500, contact-key
coverage, stable errors); no contact writes, avatars, details, Moments,
or model-facing contacts tool yet; message/session search follows.
Note the typed channel and the debounced server-side query.

- [ ] **Step 2: Run final checks**

```bash
# apps/desktop
node --test test/wechat-contacts-controller.test.mjs test/wechat-customers-surface.test.mjs test/wechat-data-api.test.mjs test/private-domain-placeholders.test.mjs test/private-domain-app-shell.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
# packages/wechat-data
node --test src/service.test.mjs
# packages/shared
node ../../node_modules/vitest/vitest.mjs run
# packages/i18n
node ../../node_modules/vitest/vitest.mjs run
# repo root
node scripts/check-style-tokens.mjs
node scripts/check-architecture.mjs
```

Do not run the full Windows suite or `verify:ui:*`. Record residuals:
no real-account contact UI run, no contact detail/avatars/tool, no
message/session search/FTS, six non-zh locales English customers copy,
and server-side query performance over large contact DBs unmeasured.

- [ ] **Step 3: Commit**

```bash
git add docs/spec/01-product/04-wechat-private-domain-assistant.md docs/superpowers/specs/2026-12-05-wechat-contacts-design.md docs/superpowers/plans/2026-12-05-wechat-contacts.md
git commit -m "docs(wechat): record the Contacts customers slice"
```

---

## Self-Review

- **Spec coverage:** Task 1 provides the service contract and coverage;
  Task 2 provides the typed renderer path and stale-query controller;
  Task 3 provides the Customers page, search, states, and routing; Task
  4 records acceptance.
- **Placeholder scan:** no TBD/TODO; "placeholder" only refers to the
  remaining Monitor/Data surfaces.
- **Type consistency:** `WechatContactSummary`, `WechatContactPage`,
  `WechatContactsQuery`, `ContactsState`, `createContactsController`,
  `CustomersView`, and `customersSurfaceView` use the same signatures
  across tasks.
- **Scope check:** contacts only; no tools/search/FTS/avatars/writes.
