# Bounded Older-Message Loading Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the thread grow its latest-message window from 100 to 500 in 100-message steps through a "Load older messages" action, retaining rows and the reading position. True cursor paging and jump-to-message remain later work.

**Architecture:** Raise the typed `messages.list` cap to 500; add a paging action and window state to the conversations controller; render a load-older action in the thread with scroll-offset preservation and an isolated older-read error.

**Tech Stack:** Node data service, typed IPC, React, Node `node:test`, Vite SSR, existing CSS tokens/primitives.

**Spec:** `docs/superpowers/specs/2026-12-06-wechat-message-paging-design.md`

## Global Constraints

- Read-only; no cursor paging beyond the latest 500, no jump-to-message, no media changes.
- `wechat_get_messages` keeps its 50-message tool cap; only the typed renderer `messages.list` max rises to 500.
- Older reads retain current rows, preserve the reader's scroll position, and never blank the thread.
- Older-read failures use a separate `olderErrorCode`; the main `messagesErrorCode` stays for initial/selection reads.
- Session switches/full loads reset the window to 100 and discard pending older reads.
- All user-visible strings use i18n in all nine locales.
- No full Windows suite and no `verify:ui:*` unless explicitly requested.

---

### Task 1: Service cap and client query

**Files:**
- Modify: `packages/wechat-data/src/handler.cjs`
- Modify: `packages/wechat-data/src/service.test.mjs`
- Modify: `apps/desktop/test/wechat-data-api.test.mjs` (only if a window case is missing)

**Interfaces:**
- `messages.list` limit default stays 10; max becomes 500; `wechat_get_messages` unchanged at 50.
- The renderer data client already forwards `limit`; add a test for a 500/200 window if absent.

- [ ] **Step 1: Failing service test**

Add a `messages.list` case asserting:
- `limit: 500` reaches the reader with 500 (not 100);
- `limit: 999` clamps to 500;
- `limit: 50` is unchanged;
- the tool path still clamps at 50 (existing test should already cover this;
  extend if not).

- [ ] **Step 2: Implement**

In `listMessages`, use a dedicated max:
```js
const MESSAGES_LIST_LIMIT_MAX = 500;
const limit = clampLimit(params.limit, 10, MESSAGES_LIST_LIMIT_MAX);
```
Do not change `clampLimit` itself or the tool limits.

- [ ] **Step 3: Run and commit**

```bash
# packages/wechat-data
node --test src/service.test.mjs
# apps/desktop
node --test test/wechat-data-api.test.mjs
```

```bash
git add packages/wechat-data/src/handler.cjs packages/wechat-data/src/service.test.mjs apps/desktop/test/wechat-data-api.test.mjs
git commit -m "feat(wechat): allow a wider latest-message window"
```

---

### Task 2: Controller paging state

**Files:**
- Modify: `apps/desktop/src/features/wechat/conversations/conversations-controller.ts`
- Modify: `apps/desktop/src/features/wechat/conversations/use-wechat-conversations.ts`
- Modify: `apps/desktop/test/wechat-conversations-controller.test.mjs`

**Interfaces:**
- Produces:
  ```ts
  export const MESSAGE_INITIAL_LIMIT = 100;
  export const MESSAGE_MAX_LIMIT = 500;
  export const MESSAGE_PAGE_STEP = 100;

  type ConversationsState = {
    // existing fields...
    messageLimit: number;
    loadingOlder: boolean;
    olderErrorCode: string | null;
  };
  type ConversationsController = {
    // ...existing...
    loadOlder(): Promise<void>;
  };
  ```
  The hook exposes `loadOlder`.

- [ ] **Step 1: Failing tests**

- `loadOlder` with an active session increments `messageLimit` by 100,
  calls `messages({sessionId, limit:200})`, retains the previous rows
  while loading, and replaces them with the larger page;
- at 500 it does not call the API;
- no active session / initial load / older load in flight → no call;
- an older-read failure keeps rows and sets only `olderErrorCode`;
- a newer selection/load supersedes an older read; dispose drops it;
- `load`/`selectSession` reset the window to 100 and clear the paging
  fields.

- [ ] **Step 2: Implement**

- `loadMessages(sessionId, token, limit, preserve)`:
  - start: `messagesLoading: preserve ? false : true`, `loadingOlder:
    preserve`, `olderErrorCode: null`, and clear `messages` only when
    not preserving;
  - request `api.messages({sessionId, limit})`;
  - success: messages, `messageLimit: limit`, both loading flags false;
  - failure: preserve keeps messages and sets `olderErrorCode`; the
    initial path keeps today's behavior.
- `loadOlder`:
  - guards: active session, not sessionsLoading/messagesLoading/
    loadingOlder, `messageLimit < MESSAGE_MAX_LIMIT`;
  - `const token = ++generation;` and
    `loadMessages(activeId, token, Math.min(500, messageLimit + 100), true)`.
- `load`/`selectSession` pass 100 and reset `messageLimit`,
  `loadingOlder`, `olderErrorCode`.

- [ ] **Step 3: Run and commit**

```bash
node --test test/wechat-conversations-controller.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```

```bash
git add apps/desktop/src/features/wechat/conversations/conversations-controller.ts apps/desktop/src/features/wechat/conversations/use-wechat-conversations.ts apps/desktop/test/wechat-conversations-controller.test.mjs
git commit -m "feat(wechat): grow the message window on demand"
```

---

### Task 3: Thread load-older UI

**Files:**
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationThread.tsx`
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx`
- Modify: `apps/desktop/src/styles/private-domain.css`
- Add i18n keys to all nine catalogs
- Modify: `apps/desktop/test/wechat-conversation-thread.test.mjs`
- Modify: `apps/desktop/test/wechat-conversations-workbench.test.mjs`

**Interfaces:**
- `ConversationThreadProps` adds:
  ```ts
  canLoadOlder: boolean;
  loadingOlder: boolean;
  olderErrorCode?: string | null;
  onLoadOlder: () => void;
  ```
- Workbench view props thread the same; the container derives
  `canLoadOlder = messages.length >= messageLimit && messageLimit < 500
  && !messagesLoading`, and passes `loadOlder`.

- [ ] **Step 1: Catalog keys**

`privateDomain.conversations`:
```ts
loadOlder: "Load older messages",
loadingOlder: "Loading older messages…",
```
zh-CN: `加载更早的消息`, `正在加载更早的消息…`.
zh-TW: `載入更早的訊息`, `正在載入更早的訊息…`.
Six other locales English.

- [ ] **Step 2: Failing SSR tests**

- `canLoadOlder` renders the labeled button; clicking calls the
  `onLoadOlder` expression (wiring check absent a DOM harness);
- `loadingOlder` renders the loading copy and disables the button,
  while the message rows stay;
- `olderErrorCode` renders the stable copy/code + Retry and no main
  alert duplication;
- hidden when `canLoadOlder` is false and no older error;
- the workbench view passes the new props and derives the flag.

- [ ] **Step 3: Implement**

- Thread: add a ref to the `<ol>` plus the mount pin; a
  `preserveScrollRef` records `scrollHeight` in the load-older handler;
  a `useLayoutEffect` on `messages` adds the height delta to `scrollTop`;
  reset the ref on session change.
- Render a compact older row above the list when the button/loading/error
  is present; use the shared `Button`; older errors use
  `wechatErrorCopyKey(code)` + code + the shared Retry copy and call
  `onLoadOlder`.
- CSS: a small actions row, muted error text; tokens only.
- Workbench container/view: thread `canLoadOlder/loadingOlder/
  olderErrorCode/onLoadOlder`.

- [ ] **Step 4: Run and commit**

```bash
node --test test/wechat-conversation-thread.test.mjs test/wechat-conversations-workbench.test.mjs test/wechat-conversations-controller.test.mjs test/wechat-data-api.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node ../../node_modules/vitest/vitest.mjs run   # packages/i18n
node scripts/check-style-tokens.mjs
```

```bash
git add apps/desktop/src/features/wechat/conversations/ConversationThread.tsx apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx apps/desktop/src/styles/private-domain.css packages/i18n/src/locales apps/desktop/test/wechat-conversation-thread.test.mjs apps/desktop/test/wechat-conversations-workbench.test.mjs
git commit -m "feat(wechat): load older messages from the thread"
```

---

### Task 4: Documentation and acceptance

**Files:**
- Modify: `docs/spec/01-product/04-wechat-private-domain-assistant.md`
- Modify: `docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md`
- Include: `docs/superpowers/specs/2026-12-06-wechat-message-paging-design.md`
- Include: `docs/superpowers/plans/2026-12-06-wechat-message-paging.md`

- [ ] **Step 1: Docs**

Product change log: the thread can grow its latest window from 100 to
500 in 100-message steps, retaining rows and scroll position; older-read
failures are isolated; session switches reset the window; messages
beyond 500, true cursor paging, and jump-to-message remain later work;
six non-zh locales English copy.

P1-B design 6.3: note the bounded window growth (still no cursor/jump).

- [ ] **Step 2: Final checks**

```bash
# apps/desktop
node --test test/wechat-conversations-controller.test.mjs test/wechat-conversation-thread.test.mjs test/wechat-conversations-workbench.test.mjs test/wechat-data-api.test.mjs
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
no real-account UI run, no cursor paging beyond 500, no jump-to-message,
six non-zh locales English copy.

- [ ] **Step 3: Commit**

```bash
git add docs/spec/01-product/04-wechat-private-domain-assistant.md docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md docs/superpowers/specs/2026-12-06-wechat-message-paging-design.md docs/superpowers/plans/2026-12-06-wechat-message-paging.md
git commit -m "docs(wechat): record the bounded message paging slice"
```

---

## Self-Review

- **Spec coverage:** Task 1 raises the typed window cap; Task 2 owns the
  paging state and error isolation; Task 3 renders the action and
  preserves reading position; Task 4 records acceptance.
- **Placeholder scan:** no TBD/TODO.
- **Type consistency:** window constants, state fields, the thread props,
  and the workbench wiring use the same names.
- **Scope check:** latest-window growth only; no cursor/jump/media.
