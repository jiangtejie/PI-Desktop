# Conversations List and Text Thread (P1-B-2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the connected Conversations placeholder with a read-only WeChat conversation list and text/system message thread, using the existing typed data channels and leaving Assistant/media to later P1-B slices.

**Architecture:** Add a renderer-only typed data client and a pure conversations controller/hook; the presentational list and thread live in `features/wechat/conversations/`. `ConversationsSurface` keeps ownership of the connection flow and swaps the ready placeholder for the workbench only when configured. No new Main/service protocol is required for text data; `wechatApi.status()` is the explicit lazy-start entry before `sessions.list`.

**Tech Stack:** React, TypeScript, existing `window.piDesktop.invoke` IPC, shared WeChat types, `features/wechat/wechat-api.ts`, Node `node:test`, Vite SSR render tests, existing CSS tokens/primitives.

**Spec:** `docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md`

## Global Constraints

- Read-only: no WeChat writes, sends, hooks, or UI automation.
- Renderer never receives keys, key-ring content, image-key content, or a filesystem path.
- Use the retained typed channels `sessions.list` / `messages.list`; do not call Electron Main internals or the data service directly.
- All user-visible strings use i18n in all nine locales.
- Use existing `Button`, `Badge`, `Panel`, `SettingsCard`/`SettingsRow` primitives; no inline reimplementation.
- Start the WeChat service only when the workbench needs data; boot remains passive (`api.get()`).
- No Assistant panel, media playback, search/contacts, or FTS in this slice.
- Keep data state out of the central Zustand store; use the conversations controller/hook.
- No full Windows desktop suite as a gate; use focused tests and typecheck.

---

### Task 1: Typed renderer data client for sessions and messages

**Files:**
- Modify: `apps/desktop/src/features/wechat/wechat-api.ts`
- Create: `apps/desktop/src/features/wechat/wechat-data-api.ts`
- Create: `apps/desktop/test/wechat-data-api.test.mjs`

**Interfaces:**
- Consumes: `IPC.invoke.wechatSessionsList`, `IPC.invoke.wechatMessagesList`, `wechatApi.status()`, `WechatSessionPage`, `WechatMessagePage`.
- Produces:
  ```ts
  export type WechatSessionsQuery = { limit?: number };
  export type WechatMessagesQuery = { sessionId: string; limit?: number };

  export type WechatDataApi = {
    ensureConnected(): Promise<WechatConnectionStatus>;
    sessions(query?: WechatSessionsQuery): Promise<WechatSessionPage>;
    messages(query: WechatMessagesQuery): Promise<WechatMessagePage>;
  };

  export const wechatDataApi: WechatDataApi;
  ```

- [ ] **Step 1: Write the failing IPC contract test**

```js
// apps/desktop/test/wechat-data-api.test.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { IPC } from "@pi-desktop/shared";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { wechatDataApi } = await import("../src/features/wechat/wechat-data-api.ts");

test("sessions and messages go through the typed channels with params", async () => {
  const calls = [];
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        if (channel === IPC.invoke.wechatSessionsList) {
          return { ok: true, data: { sessions: [], nextCursor: null } };
        }
        return { ok: true, data: { messages: [], nextCursor: null } };
      },
    },
  };
  await wechatDataApi.sessions({ limit: 50 });
  await wechatDataApi.messages({ sessionId: "group-1", limit: 100 });
  assert.deepEqual(calls, [
    [IPC.invoke.wechatSessionsList, { limit: 50 }],
    [IPC.invoke.wechatMessagesList, { sessionId: "group-1", limit: 100 }],
  ]);
});

test("data API preserves the stable WeChat error code", async () => {
  globalThis.window = {
    piDesktop: {
      invoke: async () => ({
        ok: false,
        error: { code: "WECHAT_KEY_PARTIAL", message: "partial coverage" },
      }),
    },
  };
  await assert.rejects(
    wechatDataApi.sessions(),
    (error) => error.code === "WECHAT_KEY_PARTIAL" &&
      error.errorCode === "WECHAT_KEY_PARTIAL",
  );
});
```

- [ ] **Step 2: Run it and verify it fails**

Run: `node --test test/wechat-data-api.test.mjs`
Expected: FAIL because `wechat-data-api.ts` does not exist.

- [ ] **Step 3: Extend the shared invoke helper**

In `wechat-api.ts`, allow one params argument and expose it to the data client:

```ts
export async function invokeWechat<T>(channel: string, params?: unknown): Promise<T> {
  const bridge = typeof window === "undefined" ? undefined : window.piDesktop;
  if (!bridge?.invoke) {
    throw wechatApiError("WECHAT_CONNECTION_INVALID", "the desktop bridge is unavailable");
  }
  const result: Result<T> = params === undefined
    ? await bridge.invoke<T>(channel)
    : await bridge.invoke<T>(channel, params);
  if (result.ok) return result.data;
  throw wechatApiError(result.error.code, result.error.message, result.error.details);
}
```

All existing callers remain argument-free and unchanged.

Create the data client:

```ts
// apps/desktop/src/features/wechat/wechat-data-api.ts
import type {
  WechatConnectionStatus,
  WechatMessagePage,
  WechatSessionPage,
} from "@pi-desktop/shared";
import { IPC } from "@pi-desktop/shared";
import { invokeWechat, wechatApi } from "./wechat-api";

export type WechatSessionsQuery = { limit?: number };
export type WechatMessagesQuery = { sessionId: string; limit?: number };

export type WechatDataApi = {
  ensureConnected(): Promise<WechatConnectionStatus>;
  sessions(query?: WechatSessionsQuery): Promise<WechatSessionPage>;
  messages(query: WechatMessagesQuery): Promise<WechatMessagePage>;
};

export const wechatDataApi: WechatDataApi = {
  ensureConnected: () => wechatApi.status(),
  sessions: (query = {}) =>
    invokeWechat<WechatSessionPage>(IPC.invoke.wechatSessionsList, {
      limit: query.limit ?? 50,
    }),
  messages: (query) =>
    invokeWechat<WechatMessagePage>(IPC.invoke.wechatMessagesList, {
      sessionId: query.sessionId,
      limit: query.limit ?? 100,
    }),
};
```

`ensureConnected` is the explicit lazy-start edge; it must not be called during passive boot.

- [ ] **Step 4: Run the test and the existing WeChat API tests**

Run: `node --test test/wechat-data-api.test.mjs test/wechat-connection.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/features/wechat/wechat-api.ts apps/desktop/src/features/wechat/wechat-data-api.ts apps/desktop/test/wechat-data-api.test.mjs
git commit -m "feat(wechat): add typed renderer data access for conversations"
```

---

### Task 2: Pure conversations controller with stale-request protection

**Files:**
- Create: `apps/desktop/src/features/wechat/conversations/conversations-controller.ts`
- Create: `apps/desktop/src/features/wechat/conversations/use-wechat-conversations.ts`
- Create: `apps/desktop/test/wechat-conversations-controller.test.mjs`

**Interfaces:**
- Consumes: `WechatDataApi`, `WechatConnectionStatus`, `WechatKeyCoverage`, `WechatSessionSummary`, `WechatMessageSummary`.
- Produces:
  ```ts
  export type ConversationsState = {
    sessions: WechatSessionSummary[];
    sessionsLoading: boolean;
    sessionsErrorCode: string | null;
    activeSessionId: string | null;
    messages: WechatMessageSummary[];
    messagesLoading: boolean;
    messagesErrorCode: string | null;
    coverage: WechatKeyCoverage | null;
  };

  export type ConversationsController = {
    subscribe(listener: () => void): () => void;
    getState(): ConversationsState;
    load(): Promise<void>;
    selectSession(sessionId: string): Promise<void>;
    refresh(): Promise<void>;
    dispose(): void;
  };

  export function createConversationsController(api: WechatDataApi): ConversationsController;
  export function useWechatConversations(api?: WechatDataApi): {
    state: ConversationsState;
    selectSession: (sessionId: string) => Promise<void>;
    refresh: () => Promise<void>;
  };
  ```

- [ ] **Step 1: Write the failing controller tests**

Cover:
1. `load()` calls `ensureConnected()`, then `sessions({limit:50})`, then selects the first session and loads messages.
2. Selecting session B after a slow session A response leaves B's messages, not A's (use deferred promises).
3. A failed `ensureConnected()` with `errorCode: "WECHAT_KEY_INVALID"` sets `sessionsErrorCode` and does not call `sessions`.
4. `dispose()` makes a late response a no-op.

Use synthetic data:
```js
const SESSION_A = { id: "a", title: "Alpha", kind: "direct", unread: 1, lastMessageAt: 2 };
const SESSION_B = { id: "b", title: "Beta", kind: "group", unread: 0, lastMessageAt: 1 };
const MESSAGE_A = { id: "a:1", sessionId: "a", sender: "A", kind: "text", text: "hello", createdAt: 1 };
const MESSAGE_B = { id: "b:1", sessionId: "b", sender: "B", kind: "text", text: "world", createdAt: 1 };
```

- [ ] **Step 2: Run it and verify it fails**

Run: `node --test test/wechat-conversations-controller.test.mjs`
Expected: FAIL because the controller/hook do not exist.

- [ ] **Step 3: Implement the pure controller**

```ts
export function createConversationsController(api: WechatDataApi): ConversationsController {
  let state: ConversationsState = {
    sessions: [],
    sessionsLoading: false,
    sessionsErrorCode: null,
    activeSessionId: null,
    messages: [],
    messagesLoading: false,
    messagesErrorCode: null,
    coverage: null,
  };
  let generation = 0;
  let disposed = false;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<ConversationsState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const loadMessages = async (sessionId: string, token: number) => {
    publish({ messagesLoading: true, activeSessionId: sessionId, messages: [], messagesErrorCode: null });
    try {
      const page = await api.messages({ sessionId, limit: 100 });
      if (disposed || token !== generation) return;
      publish({
        messages: page.messages,
        coverage: page.coverage ?? state.coverage,
        messagesLoading: false,
      });
    } catch (error) {
      if (disposed || token !== generation) return;
      publish({
        messagesLoading: false,
        messages: [],
        messagesErrorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
      });
    }
  };
  const load = async () => {
    const token = ++generation;
    publish({ sessionsLoading: true, sessionsErrorCode: null, messagesErrorCode: null });
    try {
      const status = await api.ensureConnected();
      if (disposed || token !== generation) return;
      if (status.state !== "connected") {
        publish({
          sessionsLoading: false,
          sessionsErrorCode: status.errorCode ?? "WECHAT_NOT_CONNECTED",
        });
        return;
      }
      const page = await api.sessions({ limit: 50 });
      if (disposed || token !== generation) return;
      const first = page.sessions[0] ?? null;
      publish({
        sessions: page.sessions,
        sessionsLoading: false,
        coverage: page.coverage ?? null,
        activeSessionId: first?.id ?? null,
      });
      if (first) await loadMessages(first.id, token);
    } catch (error) {
      if (disposed || token !== generation) return;
      publish({
        sessionsLoading: false,
        sessionsErrorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
      });
    }
  };
  const selectSession = async (sessionId: string) => {
    const token = ++generation;
    await loadMessages(sessionId, token);
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    load,
    selectSession,
    refresh: load,
    dispose() {
      disposed = true;
      listeners.clear();
      generation += 1;
    },
  };
}
```

Use `readWechatErrorCode` from `wechat-api.ts`; import it. The hook creates one controller with `useMemo`, subscribes with `useSyncExternalStore`, calls `load` once on mount, and disposes on unmount:

```ts
export function useWechatConversations(api: WechatDataApi = wechatDataApi) {
  const controller = useMemo(() => createConversationsController(api), [api]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  useEffect(() => {
    void controller.load();
    return () => controller.dispose();
  }, [controller]);
  return {
    state,
    selectSession: controller.selectSession,
    refresh: controller.refresh,
  };
}
```

- [ ] **Step 4: Run the controller tests**

Run: `node --test test/wechat-conversations-controller.test.mjs`
Expected: PASS, including the stale-selection and dispose cases.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/features/wechat/conversations/conversations-controller.ts apps/desktop/src/features/wechat/conversations/use-wechat-conversations.ts apps/desktop/test/wechat-conversations-controller.test.mjs
git commit -m "feat(wechat): add the conversations data controller"
```

---

### Task 3: Conversation list presentation

**Files:**
- Create: `apps/desktop/src/features/wechat/conversations/wechat-time.ts`
- Create: `apps/desktop/src/features/wechat/conversations/WechatCoverageNotice.tsx`
- Create: `apps/desktop/src/features/wechat/conversations/ConversationList.tsx`
- Modify: `apps/desktop/src/styles/private-domain.css`
- Add i18n keys to all nine catalogs
- Create: `apps/desktop/test/wechat-conversation-list.test.mjs`

**Interfaces:**
- Consumes: `WechatSessionSummary`, `WechatKeyCoverage`, `useTranslation`, existing `Panel`/`Badge`/`Button` primitives, `WechatActionErrorNotice`.
- Produces:
  ```ts
  export function wechatTimeLabel(ms: number, locale: string): string | null;

  export function WechatCoverageNotice(props: {
    coverage?: WechatKeyCoverage | null;
  }): JSX.Element | null;

  export type ConversationListProps = {
    sessions: WechatSessionSummary[];
    activeSessionId: string | null;
    loading: boolean;
    coverage?: WechatKeyCoverage | null;
    errorCode?: string | null;
    onSelect: (sessionId: string) => void;
    onRetry: () => void;
  };
  ```
  `wechatTimeLabel` returns `null` for `0`/non-finite timestamps; components substitute `privateDomain.conversations.messageTimeUnknown`. It formats with `Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" })`. `WechatCoverageNotice` returns `null` unless `coverage.partial`, so the list and thread share one banner.

- [ ] **Step 1: Add failing render tests**

Assert:
- loading row is rendered;
- empty state uses `privateDomain.conversations.emptyTitle/Body`;
- sessions render title, kind badge, unread count, a `<time>` element for `lastMessageAt`, and `aria-current="true"` on the active row;
- rows keep the service order (last activity); no regrouping;
- selecting a row calls `onSelect` with the id;
- partial coverage renders `privateDomain.conversations.partialCoverage` with matched/total;
- error renders the stable code and Retry through the shared `WechatActionErrorNotice`.

Use the SSR helper pattern from `wechat-settings-render.test.mjs`; synthetic sessions only.

- [ ] **Step 2: Add catalog keys**

Add this shape to every locale, with English fallback and zh-CN/zh-TW translations:

```ts
privateDomain.conversations = {
  title: "Conversations",
  loading: "Loading conversations…",
  emptyTitle: "No conversations yet",
  emptyBody: "Open a conversation in WeChat and refresh.",
  emptyAction: "Refresh",
  group: "Group",
  direct: "Direct",
  official: "Official",
  unread: "Unread",
  partialCoverage: "Keys cover {{matched}} of {{total}} databases.",
  messageLoading: "Loading messages…",
  messagesEmptyTitle: "No messages",
  messagesEmptyBody: "This conversation has no loaded messages.",
  messageTimeUnknown: "Time unavailable",
  mediaPending: "Media preview is not available yet",
}
```

Use `t("privateDomain.conversations.*")`; no literal copy.

- [ ] **Step 3: Implement the list**

Use a `Panel`-based list or a focused `section` with existing button rows; preserve a single scroll container. Render `Badge` for kind/unread, a `<time>` label, and `WechatCoverageNotice`. Errors reuse `WechatActionErrorNotice`; the empty state keeps its own Refresh action. The list keeps the service's last-activity order with the kind visible as a badge; do not implement search, contacts, or sectioned headings in this task.

- [ ] **Step 4: Run the list tests and catalog tests**

Run: `node --test test/wechat-conversation-list.test.mjs && pnpm --filter @pi-desktop/i18n test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/features/wechat/conversations/ConversationList.tsx apps/desktop/src/styles/private-domain.css packages/i18n/src/locales apps/desktop/test/wechat-conversation-list.test.mjs
git commit -m "feat(wechat): render the conversation list"
```

---

### Task 4: Text message thread presentation

**Files:**
- Create: `apps/desktop/src/features/wechat/conversations/ConversationThread.tsx`
- Create: `apps/desktop/src/features/wechat/conversations/WechatMessage.tsx`
- Modify: `apps/desktop/src/styles/private-domain.css`
- Add `selectTitle`/`selectBody` keys to all nine catalogs
- Create: `apps/desktop/test/wechat-conversation-thread.test.mjs`

**Interfaces:**
- Consumes: `WechatMessageSummary`, `WechatSessionSummary`, `WechatKeyCoverage`, existing primitives.
- Produces:
  ```ts
  export type ConversationThreadProps = {
    session: WechatSessionSummary | null;
    messages: WechatMessageSummary[];
    loading: boolean;
    coverage?: WechatKeyCoverage | null;
    errorCode?: string | null;
    onRetry: () => void;
  };
  ```

- [ ] **Step 1: Write failing render tests**

Assert:
- no selected session shows the neutral selection state;
- messages render sender, text, and a `<time>` element (`message.timeText` when present, otherwise `wechatTimeLabel(createdAt, locale)`);
- image/voice/video/file rows render `privateDomain.conversations.mediaPending` and no media src;
- a partial coverage banner renders through `WechatCoverageNotice`;
- an error shows the stable code and Retry through `WechatActionErrorNotice`.

Use synthetic messages only; no media get calls in this task.

- [ ] **Step 2: Implement the thread**

Add `privateDomain.conversations.selectTitle` / `selectBody` to all nine catalogs (`Select a conversation` / `Choose a conversation on the left to read its messages.`; zh-CN `选择一个对话` / `从左侧选择一个对话来查看消息。`; zh-TW `選擇一個對話` / `從左側選擇一個對話來檢視訊息。`).

Use a semantic list/scroll region and `WechatCoverageNotice`. `WechatMessage` renders:
- text messages as text blocks;
- `other` messages as text when `message.text` is non-empty (system notices), otherwise the pending copy;
- a `<time dateTime={...}>` label from `message.timeText` or `wechatTimeLabel`, falling back to `privateDomain.conversations.messageTimeUnknown`; omit `dateTime` when the timestamp is not a valid date;
- media kinds with the pending copy plus `message.text` when non-empty (file names), and no `src`;
- errors through `WechatActionErrorNotice`;
- no HTML injection from message text; React text rendering only.

Do not add message sending, selection, quoting, or Assistant context in this task.

- [ ] **Step 3: Run the thread tests**

Run: `node --test test/wechat-conversation-thread.test.mjs`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/src/features/wechat/conversations/ConversationThread.tsx apps/desktop/src/features/wechat/conversations/WechatMessage.tsx apps/desktop/src/styles/private-domain.css packages/i18n/src/locales apps/desktop/test/wechat-conversation-thread.test.mjs
git commit -m "feat(wechat): render the text conversation thread"
```

---

### Task 5: Conversations workbench and surface integration

**Files:**
- Create: `apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx`
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationsSurface.tsx`
- Modify: `apps/desktop/src/styles/private-domain.css`
- Modify: `apps/desktop/test/wechat-conversations-onboarding.test.mjs`
- Create: `apps/desktop/test/wechat-conversations-workbench.test.mjs`

**Interfaces:**
- Consumes: `ConversationList`, `ConversationThread`, `useWechatConversations`.
- Produces:
  ```ts
  export function ConversationsWorkbenchView(props: {
    state: ConversationsState;
    onSelect: (sessionId: string) => void;
    onRetry: () => void;
  }): JSX.Element;
  export function ConversationsWorkbench(props?: {
    api?: WechatDataApi;
  }): JSX.Element;
  ```
  `ConversationsSurface` renders `ConversationsWorkbench` in the configured branch instead of `ConversationsReadyPlaceholder`. `ConversationsWorkbench` owns the hook; `ConversationsWorkbenchView` is presentational and is the SSR test seam.

- [ ] **Step 1: Write the failing view test**

Render `ConversationsWorkbenchView` directly with a synthetic `ConversationsState` (SSR helper pattern from `wechat-settings-render.test.mjs`). Effects do not run in SSR, so this test exercises the presentational seam only; async loading and stale-selection behavior stay in the Task 2 controller tests. Assert:
1. the session list rows render from `state.sessions`;
2. the active session's messages render in the thread;
3. selecting the second row calls `onSelect` with its id;
4. re-rendering with a state whose active session is the second one shows the second thread, not the first (the view derives the thread from `activeSessionId`, not from the previous render);
5. retry from an error state calls `onRetry`.

Also update the P1-B-1 onboarding test that currently expects `ConversationsReadyPlaceholder` for configured status: it must now expect the workbench/list boundary.

- [ ] **Step 2: Implement the workbench**

Structure:

```tsx
export function ConversationsWorkbenchView({
  state,
  onSelect,
  onRetry,
}: {
  state: ConversationsState;
  onSelect: (sessionId: string) => void;
  onRetry: () => void;
}) {
  const active = state.sessions.find((session) => session.id === state.activeSessionId) ?? null;
  return (
    <div className="conversations-workbench">
      <ConversationList
        sessions={state.sessions}
        activeSessionId={state.activeSessionId}
        loading={state.sessionsLoading}
        coverage={state.coverage}
        errorCode={state.sessionsErrorCode}
        onSelect={onSelect}
        onRetry={onRetry}
      />
      <ConversationThread
        session={active}
        messages={state.messages}
        loading={state.messagesLoading}
        coverage={state.coverage}
        errorCode={state.messagesErrorCode}
        onRetry={onRetry}
      />
    </div>
  );
}

export function ConversationsWorkbench({ api }: { api?: WechatDataApi } = {}) {
  const { state, selectSession, refresh } = useWechatConversations(api);
  return (
    <ConversationsWorkbenchView
      state={state}
      onSelect={(id) => void selectSession(id)}
      onRetry={() => void refresh()}
    />
  );
}
```

Use a two-column layout inside the existing surface, with the list as a bounded scroll region and the thread as the flexible pane. Leave space for the later Assistant panel; do not add it in this task.

- [ ] **Step 3: Split the error field and wire the surface**

Before wiring, split the controller's single `errorCode` into `sessionsErrorCode` and `messagesErrorCode` so a message-load failure is not shown as a list failure (and vice versa). Update the controller tests to assert the field that owns each failure; the stale/loading assertions stay as they are.

Then, in `ConversationsSurface`, replace the configured branch:

```tsx
view === "onboarding" ? (
  <ConversationsOnboarding state={state} flow={flow} />
) : (
  <ConversationsWorkbench />
)
```

Remove `ConversationsReadyPlaceholder` from the surface. Delete the placeholder module, its render test block in `wechat-conversations-onboarding.test.mjs`, and the now-unused `privateDomain.placeholders.conversationsReadyTitle/Body` keys from all nine catalogs and the key list in `packages/i18n/test/catalogs.test.mjs`; do not leave dead UI or copy. Update the surface's doc comment to describe the workbench.

- [ ] **Step 4: Run focused tests**

```bash
node --test test/wechat-conversations-workbench.test.mjs test/wechat-conversations-onboarding.test.mjs test/wechat-conversations-controller.test.mjs test/wechat-conversation-list.test.mjs test/wechat-conversation-thread.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```
Expected: PASS. (Run from `apps/desktop`; the pnpm script shim is unreliable in this workspace.)

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx apps/desktop/src/features/wechat/conversations/ConversationsSurface.tsx apps/desktop/src/features/wechat/conversations/ConversationsReadyPlaceholder.tsx apps/desktop/src/features/wechat/conversations/conversations-controller.ts apps/desktop/src/styles/private-domain.css apps/desktop/test/wechat-conversations-workbench.test.mjs apps/desktop/test/wechat-conversations-onboarding.test.mjs apps/desktop/test/wechat-conversations-controller.test.mjs packages/i18n/src/locales packages/i18n/test/catalogs.test.mjs
git commit -m "feat(wechat): show conversations in the product surface"
```

---

### Task 6: Acceptance record and documentation

**Files:**
- Modify: `docs/spec/01-product/04-wechat-private-domain-assistant.md`
- Modify: `docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md`
- Include: `docs/superpowers/plans/2026-12-05-wechat-p1b-conversations.md`
- Test: focused P1-B-2 suite

**Interfaces:**
- Consumes: completed P1-B-2 implementation.
- Produces: a P1-B-2 change-log entry and a truthful acceptance report.

- [ ] **Step 1: Update the product spec change log and the P1-B design**

Add a P1-B-2 entry: the configured Conversations surface renders a read-only session list (last-activity order, kind badge) and the latest bounded text/system message page; Assistant, media, search/contacts, FTS, and older-message paging remain later slices. Do not claim those later features are implemented.

In the P1-B design doc, align the phase table and section 6 with what shipped: P1-B-2's phase row names the latest bounded text page and moves older-page loading to a follow-up slice; 6.2 keeps last-activity order with the kind shown as a badge (no sectioned headings); 6.3 marks older-message loading as pending rather than claiming it is done.

Ruling recorded for P1-B-2: older-message paging is deferred because the vendored reader exposes only a latest-N query and correct multi-database cursor paging needs a service-level contract of its own.

- [ ] **Step 2: Run final focused checks**

```bash
node --test test/wechat-data-api.test.mjs test/wechat-conversations-controller.test.mjs test/wechat-conversation-list.test.mjs test/wechat-conversation-thread.test.mjs test/wechat-conversations-workbench.test.mjs test/wechat-conversations-onboarding.test.mjs
pnpm --filter @pi-desktop/desktop typecheck
pnpm --filter @pi-desktop/i18n test
node scripts/check-style-tokens.mjs
node scripts/check-architecture.mjs
```

Do not run full Windows desktop suite or `verify:ui:*` without explicit authorization. Record any known residuals (no real-account UI run, no Assistant/media).

- [ ] **Step 3: Commit**

```bash
git add docs/spec/01-product/04-wechat-private-domain-assistant.md docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md docs/superpowers/plans/2026-12-05-wechat-p1b-conversations.md
git commit -m "docs(wechat): record the P1-B-2 conversations slice"
```

---

## Self-Review

- **Spec coverage:** Task 1 covers typed data access; Task 2 covers paging/selection/error/stale data; Task 3 covers the session list; Task 4 covers text/system rows and media placeholders; Task 5 covers the two-pane workbench and surface integration; Task 6 records acceptance. Assistant, media playback, search/contacts, and video remain later plans.
- **Placeholder scan:** no TBD/TODO; “placeholder” only refers to product media/empty states.
- **Type consistency:** `WechatDataApi`, `ConversationsState`, `createConversationsController`, `ConversationList`, `ConversationThread`, and `ConversationsWorkbench` are used consistently.
- **Scope check:** P1-B-2 is independently shippable and does not pretend to implement Assistant/media.

**Plan complete.** Do not start implementation until the execution choice is confirmed.
