# Conversations Message-Content Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the Conversations search from session titles/ids to WeChat message bodies through the existing FTS index, showing a Messages section under session results. Selecting a hit opens that session; jump-to-message, fallback search, and model tools remain later work.

**Architecture:** Add an additive patch to the vendored FTS search exposing raw session ids/titles, a typed `messages.search` service method returning bounded hits, and a renderer controller that runs session and message searches in parallel under the same list generation. Message-search failures (especially a missing FTS index) are non-fatal hints; session results and the main list error stay independent.

**Tech Stack:** Node data service, vendored FTS reader patch, shared TypeScript contracts, typed IPC, React, Node `node:test`, Vite SSR, existing CSS tokens/primitives.

**Spec:** `docs/superpowers/specs/2026-12-05-wechat-message-search-design.md`

## Global Constraints

- Read-only; only snippets (≤200 chars) of the user's own messages reach the renderer; no keys, paths, or raw rows.
- FTS only; when the index database is absent return `WECHAT_INDEX_NOT_READY` and show a hint, not a hard list failure.
- Message search limit default 20, clamp 1..50; empty query is an empty success page and is not called by the UI.
- Session and message searches share the D2 list generation; stale searches publish neither result type.
- Selecting a message hit opens its session at the latest thread; no jump-to-message.
- No model-facing search tool in this slice.
- All user-visible strings use i18n in all nine locales.
- No full Windows suite and no `verify:ui:*` unless explicitly requested.

---

### Task 1: FTS patch, service method, typed client

**Files:**
- Modify: `packages/wechat-data/vendor/wx-decode/dist/dbExplorer.js`
- Modify: `packages/wechat-data/vendor/wx-decode/NOTICE.md`
- Modify: `packages/wechat-data/src/real.cjs`
- Modify: `packages/wechat-data/src/handler.cjs`
- Modify: `packages/wechat-data/src/service.test.mjs`
- Modify: `packages/shared/src/wechat.ts`
- Modify: `packages/shared/src/protocol.ts`
- Modify: `packages/shared/src/protocol.test.ts`
- Modify: `apps/desktop/src/features/wechat/wechat-data-api.ts`
- Modify: `apps/desktop/test/wechat-data-api.test.mjs`

**Interfaces:**
- Produces:
  ```ts
  export type WechatMessageSearchHit = {
    sessionId: string;
    sessionTitle: string;
    sender: string;
    snippet: string;
    createdAt: number;
  };
  export type WechatMessageSearchPage = {
    messages: WechatMessageSearchHit[];
    coverage?: WechatKeyCoverage;
    nextCursor: null;
  };
  wechatMessagesSearch: "pi-desktop/wechat/messages.search";
  searchMessages(input: { query: string; limit?: number }): Promise<WechatMessageSearchPage>;
  ```

- [ ] **Step 1: Patch the vendored FTS rows**

In `searchFtsRowsData`, keep `sessionId` as the display name (CLI
behavior) and add:
```js
const displaySession = contactMap.get(rawSession) || rawSession || `会话 ${String(hit.c4 || '')}`;
rows.push({
  time: Number(hit.c6 || 0),
  sessionId: displaySession,
  sessionIdRaw: rawSession,
  sessionTitle: contactMap.get(rawSession) || rawSession || displaySession,
  sender,
  content: String(hit.c0 || ''),
});
```
Add a NOTICE line documenting the additive fields.

- [ ] **Step 2: Service tests**

With a fake real exposing `hasMessageFts()`/`searchMessages()`:
- mapping raw id/title/sender/snippet/ms time; rows without a raw id
  dropped;
- empty query is an empty success page and does not call the reader;
- limit default 20/max 50;
- `hasMessageFts() === false` → `WECHAT_INDEX_NOT_READY` with no rows;
- message-key errors mirror messages.list;
- coverage; fixture hits filter synthetic messages and use fixture titles.

- [ ] **Step 3: Implement the service**

`real.cjs`:
```js
async function hasMessageFts() {
  const options = init();
  return dbSession.withState(options, (state) =>
    Boolean(dbSession.findFtsDb(state)),
  );
}
async function searchMessages(query, limit) {
  const options = init();
  return dbExplorer.searchMessagesData(options, query, limit);
}
```
Handler `getMessageSearch(params)`:
- `query.trim()`, empty → `{messages:[], nextCursor:null}`.
- `limit` default 20, clamp 1..50.
- Fixture: filter `FIXTURE_MESSAGES` by text, map titles from
  `FIXTURE_SESSIONS`, cap.
- Real: message preflight (`WECHAT_KEY_INVALID`/`PARTIAL`),
  `hasMessageFts()` else `WECHAT_INDEX_NOT_READY`, then map rows:
  `sessionId = sessionIdRaw`, `sessionTitle`, `sender`,
  `snippet = truncateText(content, 200)`, `createdAt = time*1000`,
  drop empty ids.
- Switch `case "messages.search": return getMessageSearch(params);`.

- [ ] **Step 4: Shared/channel/data client**

Add the types/channel, whitelist test, and:
```ts
searchMessages: (input) =>
  invokeWechat<WechatMessageSearchPage>(IPC.invoke.wechatMessagesSearch, {
    query: input.query,
    limit: input.limit ?? 20,
  }),
```
Main forwarder `wechatMessagesSearch` + `handleData` registration (same
60 s pattern). Data-api tests: exact params/defaults/stable error.

- [ ] **Step 5: Run and commit**

```bash
# packages/wechat-data
node --test src/service.test.mjs
# packages/shared
node ../../node_modules/vitest/vitest.mjs run
# apps/desktop
node --test test/wechat-data-api.test.mjs test/wechat-connection.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```

```bash
git add <the files above>
git commit -m "feat(wechat): search message bodies through the FTS index"
```

---

### Task 2: Controller message hits

**Files:**
- Modify: `apps/desktop/src/features/wechat/conversations/conversations-controller.ts`
- Modify: `apps/desktop/test/wechat-conversations-controller.test.mjs`

**Interfaces:**
- `ConversationsState` adds:
  ```ts
  messageHits: WechatMessageSearchHit[];
  messageSearchLoading: boolean;
  messageSearchErrorCode: string | null;
  ```
- `search(query)` runs both queries; `load()` clears the message fields
  and query.

- [ ] **Step 1: Failing tests**

- non-empty search calls `searchMessages({query, limit:20})` in parallel
  with sessions and publishes hits;
- empty query clears hits/error and does not call the message API;
- `WECHAT_INDEX_NOT_READY` sets only `messageSearchErrorCode`, leaves
  session rows and `sessionsErrorCode` untouched;
- a message failure clears hits (no stale snippets), keeps sessions;
- a newer search/load supersedes both result types; dispose drops both;
- message hits are retained while a newer message search loads;
- session failure does not block message hits.

- [ ] **Step 2: Implement**

In `search(query)` under the existing list token:
- reset/clear message fields for an empty query.
- For a non-empty query, set `messageSearchLoading: true`, start
  `api.searchMessages({query, limit:20})`, and publish hits/error with
  the token/dispose guards; message errors never set
  `sessionsErrorCode`.
- `load()` publishes empty message fields.

- [ ] **Step 3: Run and commit**

```bash
node --test test/wechat-conversations-controller.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```

```bash
git add apps/desktop/src/features/wechat/conversations/conversations-controller.ts apps/desktop/test/wechat-conversations-controller.test.mjs
git commit -m "feat(wechat): merge message hits into conversation search"
```

---

### Task 3: Mixed search results UI

**Files:**
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationList.tsx`
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx`
- Modify: `apps/desktop/src/styles/private-domain.css`
- Add i18n keys to all nine catalogs
- Modify: `apps/desktop/test/wechat-conversation-list.test.mjs`
- Modify: `apps/desktop/test/wechat-conversations-workbench.test.mjs`

**Interfaces:**
- `ConversationListProps` adds:
  ```ts
  messageHits: WechatMessageSearchHit[];
  messageSearchLoading: boolean;
  messageSearchErrorCode: string | null;
  onSelectMessageHit: (sessionId: string) => void;
  ```
- `ConversationsWorkbenchViewProps` adds the same fields/handler; the
  container passes `selectSession`.

- [ ] **Step 1: Catalog keys**

`privateDomain.conversations`:
```ts
messagesSection: "Messages",
messageSearchLoading: "Searching messages…",
messageSearchUnavailable: "Message search is unavailable on this account.",
```
zh-CN: `消息`, `正在搜索消息…`, `此账号暂不支持消息搜索。`.
zh-TW: `訊息`, `正在搜尋訊息…`, `此帳號暫不支援訊息搜尋。`.
Six other locales English.

- [ ] **Step 2: Failing SSR tests**

- a non-empty query with session rows + message hits renders both, with
  h3 section headings and hit title/sender/snippet/time;
- selecting a hit wires `onSelectMessageHit` with the session id (source
  check absent a DOM harness);
- `WECHAT_INDEX_NOT_READY` renders the muted hint, not the main alert,
  and still renders session rows;
- loading with retained hits marks the messages section busy;
- no-match appears only when sessions and hits are both empty and
  nothing is loading;
- view fixtures pass the new props.

- [ ] **Step 3: Implement**

- `ConversationList`: when a query is active, render session rows under
  a "Conversations" heading and, if hits/hint/loading, a Messages
  section. Message rows are buttons showing session title, sender,
  snippet, time; click calls `onSelectMessageHit(sessionId)`.
- Hint: `WECHAT_INDEX_NOT_READY` uses `messageSearchUnavailable`; other
  message errors use `wechatErrorCopyKey(code)` + code in the same muted
  note, never the main alert.
- No-match condition includes message hits/loading.
- CSS: section headings, hit rows, snippet ellipsis, muted hint; tokens
  only.
- Workbench: thread message props; selection of a hit uses the existing
  `selectSession`; the query remains.

- [ ] **Step 4: Run and commit**

```bash
node --test test/wechat-conversation-list.test.mjs test/wechat-conversations-workbench.test.mjs test/wechat-conversations-controller.test.mjs test/wechat-data-api.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node ../../node_modules/vitest/vitest.mjs run   # packages/i18n
node scripts/check-style-tokens.mjs
```

```bash
git add <the files above>
git commit -m "feat(wechat): show message hits in conversation search"
```

---

### Task 4: Docs and acceptance

**Files:**
- Modify: `docs/spec/01-product/04-wechat-private-domain-assistant.md`
- Include: `docs/superpowers/specs/2026-12-05-wechat-message-search-design.md`
- Include: `docs/superpowers/plans/2026-12-05-wechat-message-search.md`
- Test: focused suite

- [ ] **Step 1: Docs**

Product change log: Conversations search now includes message-body hits
from the FTS index (20/50 limit, ≤200-char snippets, raw session ids and
titles, ms times); selecting a hit opens the session at the latest
thread; a missing index shows a non-fatal hint (`WECHAT_INDEX_NOT_READY`)
while session results remain; no jump-to-message, fallback search, or
model search tool yet; six non-zh locales English copy.

- [ ] **Step 2: Final checks**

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

Do not run the full Windows suite or `verify:ui:*`. Record residuals: no
real-account message search run, no LIKE fallback when FTS is absent, no
snippets highlighting/jump/tool, six non-zh locales English copy, and
the 20/50 result bound.

- [ ] **Step 3: Commit**

```bash
git add docs/spec/01-product/04-wechat-private-domain-assistant.md docs/superpowers/specs/2026-12-05-wechat-message-search-design.md docs/superpowers/plans/2026-12-05-wechat-message-search.md
git commit -m "docs(wechat): record the message search slice"
```

---

## Self-Review

- **Spec coverage:** Task 1 closes the FTS identity gap and adds the
  typed service; Task 2 merges hits into the list generation; Task 3
  renders mixed results and non-fatal hints; Task 4 records acceptance.
- **Placeholder scan:** no TBD/TODO.
- **Type consistency:** hit/page types, `searchMessages`, message state
  fields, and list/view props match across tasks.
- **Scope check:** FTS only; no fallback/jump/tools.
