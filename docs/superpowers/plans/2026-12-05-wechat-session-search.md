# Conversations Session Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a debounced, service-side search over WeChat conversation titles and ids to the Conversations list, without changing the selected thread. Message-content/FTS search and model tools stay for later slices.

**Architecture:** Extend `sessions.list` with an optional `query` (500-session scan, title/id match, existing limit), pass it through the typed data client, and add a `search(query)` to the conversations controller with a separate list generation so searches never cancel message reads and loads supersede searches. The list header gains a labeled search input; a non-empty query with no rows shows a dedicated no-match state.

**Tech Stack:** Node data service, shared TypeScript contracts, typed IPC, React, `useSyncExternalStore`, Node `node:test`, Vite SSR, existing CSS tokens/primitives.

**Spec:** `docs/superpowers/specs/2026-12-05-wechat-session-search-design.md`

## Global Constraints

- Read-only; no message content search, FTS, snippets, jump-to-message, or model tools in this slice.
- Search matches display title or session id, case-insensitive; results keep last-activity order; bounded scan 500 and limit 50.
- A search updates only the session list; the active thread and its messages stay unchanged.
- Stale searches cannot overwrite newer searches/loads; searches never cancel message reads.
- All user-visible strings use i18n in all nine locales.
- No full Windows suite and no `verify:ui:*` unless explicitly requested.

---

### Task 1: Service query and typed client

**Files:**
- Modify: `packages/shared/src/wechat.ts` (only if the query alias lives there; otherwise the renderer-local alias)
- Modify: `packages/wechat-data/src/handler.cjs`
- Modify: `packages/wechat-data/src/service.test.mjs`
- Modify: `apps/desktop/src/features/wechat/wechat-data-api.ts`
- Modify: `apps/desktop/test/wechat-data-api.test.mjs`

**Interfaces:**
- Produces:
  ```ts
  export type WechatSessionsQuery = { query?: string; limit?: number };
  sessions(query?: WechatSessionsQuery): Promise<WechatSessionPage>;
  ```
  Service `sessions.list` accepts `{query?, limit?}`; `query` trims and
  matches title or id case-insensitively after scanning up to 500
  sessions; the requested limit is applied after filtering.

- [ ] **Step 1: Write the failing service tests**

With a fake real `listSessions` returning synthetic sessions:
- no query keeps the current behavior and limit;
- a query matches titles and ids case-insensitively;
- a 600-session fake proves the scan cap (500) and filter-before-limit;
- coverage is preserved;
- fixture sessions filter the same way;
- an empty result is `{sessions: [], nextCursor: null}`, not an error.

- [ ] **Step 2: Implement the service**

Add `SESSION_SEARCH_SCAN_MAX = 500`. In `listSessions(limit, params)`:
- `query = String(params.query ?? "").trim().toLowerCase()`.
- `scanLimit = query ? SESSION_SEARCH_SCAN_MAX : limit`.
- Fetch `real.listSessions(scanLimit)` or fixture rows; map; filter by
  `title.toLowerCase().includes(query) || id.toLowerCase().includes(query)`;
  slice to `limit`; return coverage.
- The switch passes `params` into `listSessions` (currently only
  `limit`).

- [ ] **Step 3: Data client + tests**

`sessions(query = {})` sends `{query: query.query ?? "", limit: query.limit ?? 50}`.
Update the existing data-api assertions to the new params and add a
query case asserting `{query:"wang", limit:25}`.

- [ ] **Step 4: Run and commit**

```bash
# packages/wechat-data
node --test src/service.test.mjs
# apps/desktop
node --test test/wechat-data-api.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```

```bash
git add packages/wechat-data/src/handler.cjs packages/wechat-data/src/service.test.mjs apps/desktop/src/features/wechat/wechat-data-api.ts apps/desktop/test/wechat-data-api.test.mjs
git commit -m "feat(wechat): filter conversations by a service-side query"
```

---

### Task 2: Controller search and list generation

**Files:**
- Modify: `apps/desktop/src/features/wechat/conversations/conversations-controller.ts`
- Modify: `apps/desktop/src/features/wechat/conversations/use-wechat-conversations.ts`
- Modify: `apps/desktop/test/wechat-conversations-controller.test.mjs`

**Interfaces:**
- Produces:
  ```ts
  export type ConversationsState = {
    // existing fields...
    query: string;
  };
  export type ConversationsController = {
    // ...load/selectSession/refresh/dispose...
    search(query: string): Promise<void>;
  };
  export function useWechatConversations(api?: WechatDataApi): {
    state: ConversationsState;
    selectSession: (id: string) => Promise<void>;
    search: (query: string) => Promise<void>;
    refresh: () => Promise<void>;
  };
  ```

- [ ] **Step 1: Write the failing tests**

Cover:
1. `search("wang")` calls `sessions({query:"wang", limit:50})`,
   updates rows/coverage/query/`sessionsLoading`, and does **not**
   change `activeSessionId`, `messages`, or `messagesLoading`;
2. a newer search wins over a slow earlier search;
3. a full `load()` started after a search supersedes it, and a search
   started after a load's sessions fetch supersedes that list publish;
4. search error sets `sessionsErrorCode`, keeps rows, clears loading;
5. clearing with `search("")` restores the empty-query list;
6. dispose drops late search results;
7. search does not call `ensureConnected` (the workbench already did).

- [ ] **Step 2: Implement**

- State `query: ""`; `let listGeneration = 0`.
- `load()`: `const listToken = ++listGeneration;` keep the existing
  generation/token for status/messages. Before publishing the sessions
  page or starting the first messages load, require
  `listToken === listGeneration` (a newer search owns the list).
  Publish `query:""`.
- `search(query)`:
  ```ts
  const token = ++listGeneration;
  publish({ sessionsLoading: true, sessionsErrorCode: null, query });
  try {
    const page = await api.sessions({ query, limit: 50 });
    if (disposed || token !== listGeneration) return;
    publish({
      sessions: page.sessions,
      sessionsLoading: false,
      coverage: page.coverage ?? state.coverage,
    });
  } catch (error) {
    if (disposed || token !== listGeneration) return;
    publish({
      sessionsLoading: false,
      sessionsErrorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
    });
  }
  ```
  Do not touch active/messages/generation.
- The hook exposes `search` (stable controller method).

- [ ] **Step 3: Run and commit**

```bash
node --test test/wechat-conversations-controller.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```

```bash
git add apps/desktop/src/features/wechat/conversations/conversations-controller.ts apps/desktop/src/features/wechat/conversations/use-wechat-conversations.ts apps/desktop/test/wechat-conversations-controller.test.mjs
git commit -m "feat(wechat): search sessions without changing the thread"
```

---

### Task 3: Search UI

**Files:**
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationList.tsx`
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx`
- Modify: `apps/desktop/src/styles/private-domain.css`
- Add i18n keys to all nine catalogs
- Modify: `apps/desktop/test/wechat-conversation-list.test.mjs`
- Modify: `apps/desktop/test/wechat-conversations-workbench.test.mjs`

**Interfaces:**
- `ConversationListProps` gains:
  ```ts
  query: string;
  onQueryChange: (query: string) => void;
  ```
- `ConversationsWorkbenchViewProps` gains:
  ```ts
  searchQuery: string;
  onSearchQueryChange: (query: string) => void;
  ```
- The container owns the debounced query; the view passes it through.

- [ ] **Step 1: Add catalog keys**

`privateDomain.conversations`:
```ts
searchPlaceholder: "Search conversations",
searchLabel: "Search conversations",
searchEmptyTitle: "No matching conversations",
searchEmptyBody: "Try a different name or WeChat ID.",
```
zh-CN: `搜索对话`, `搜索对话`, `没有匹配的对话`, `试试其他名称或微信号。`.
zh-TW: `搜尋對話`, `搜尋對話`, `沒有符合的對話`, `試試其他名稱或微信號。`.
Six other locales use English.

- [ ] **Step 2: Write failing list/workbench tests**

- The list header renders a labeled search input with the controlled
  value; changing it calls `onQueryChange` (source/wiring check absent a
  DOM harness).
- A non-empty `query` with no rows shows the search-empty copy, not the
  account empty state.
- Rows/data/loading/coverage/error/selection remain unchanged.
- Workbench: the container debounces 200 ms and calls `search(query)` on
  changes, skips the initial query (the hook's load owns it), and the
  list Retry calls `search(state.query)` when a query is active, else
  `refresh()`.
- The view test passes the new required props.

- [ ] **Step 3: Implement**

- `ConversationList`: add `query`/`onQueryChange`; render an `Input`
  under the title with `aria-label`/placeholder; empty state chooses
  search-empty when `query.trim()` is non-empty.
- `ConversationsWorkbench`: local `query` state; a `useRef` skip for the
  first render; a 200 ms debounce effect calling `search(query)` with
  cleanup; pass `searchQuery`/`onSearchQueryChange` to the view; thread
  `onRetry` and list `onRetry` choose `search(query)` when the query is
  non-empty. Do not clear the query when selecting a row.
- `ConversationsWorkbenchView`: thread the two props to the list.
- CSS: search field spacing/width in the list head; no new raw colors.

- [ ] **Step 4: Run and commit**

```bash
node --test test/wechat-conversation-list.test.mjs test/wechat-conversations-workbench.test.mjs test/wechat-conversations-controller.test.mjs test/wechat-data-api.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node ../../node_modules/vitest/vitest.mjs run   # from packages/i18n
node scripts/check-style-tokens.mjs
```

```bash
git add apps/desktop/src/features/wechat/conversations/ConversationList.tsx apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx apps/desktop/src/styles/private-domain.css packages/i18n/src/locales apps/desktop/test/wechat-conversation-list.test.mjs apps/desktop/test/wechat-conversations-workbench.test.mjs
git commit -m "feat(wechat): search conversations from the list header"
```

---

### Task 4: Documentation and acceptance

**Files:**
- Modify: `docs/spec/01-product/04-wechat-private-domain-assistant.md`
- Include: `docs/superpowers/specs/2026-12-05-wechat-session-search-design.md`
- Include: `docs/superpowers/plans/2026-12-05-wechat-session-search.md`
- Test: focused search suite

- [ ] **Step 1: Update docs**

Product change log: Conversations list now has a debounced service-side
session search by title/id (500 scan cap, 50 results, last-activity
order); it updates only the list and preserves the selected thread;
no message-content/FTS search, snippets, jump-to-message, or model
search tool yet. Six non-zh locales carry English search copy.

- [ ] **Step 2: Run final checks**

```bash
# apps/desktop
node --test test/wechat-conversations-controller.test.mjs test/wechat-conversation-list.test.mjs test/wechat-conversations-workbench.test.mjs test/wechat-data-api.test.mjs test/wechat-conversations-onboarding.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
# packages/wechat-data
node --test src/service.test.mjs
# packages/i18n
node ../../node_modules/vitest/vitest.mjs run
# repo root
node scripts/check-style-tokens.mjs
node scripts/check-architecture.mjs
```

Do not run the full Windows suite or `verify:ui:*`. Record residuals:
no real-account search UI run, no message/FTS search, no jump-to-
message, no model search tool, six non-zh locales English copy, and the
500-session scan cap.

- [ ] **Step 3: Commit**

```bash
git add docs/spec/01-product/04-wechat-private-domain-assistant.md docs/superpowers/specs/2026-12-05-wechat-session-search-design.md docs/superpowers/plans/2026-12-05-wechat-session-search.md
git commit -m "docs(wechat): record the session search slice"
```

---

## Self-Review

- **Spec coverage:** Task 1 provides the service query and typed client;
  Task 2 provides the controller search and generation rules; Task 3
  provides the input, debounce, no-match state, and retry semantics;
  Task 4 records acceptance.
- **Placeholder scan:** no TBD/TODO.
- **Type consistency:** `WechatSessionsQuery`, `search`,
  `searchQuery`/`onSearchQueryChange`, and the state `query` are used
  consistently.
- **Scope check:** session titles/ids only; no message search/FTS/tools.
