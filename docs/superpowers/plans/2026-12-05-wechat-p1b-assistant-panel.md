# Assistant Right Panel (P1-B-3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a collapsible right-side Assistant panel to the Conversations workbench: each selected WeChat conversation maps to a dedicated PI session, the panel reuses the existing PI transcript and tools, and only `{sessionId, title}` enters the prompt context — never message bodies.

**Architecture:** Activate the mapped PI session **in place** (a new `selectSession({ inPlace: true })` option) so the Conversations page stays mounted while the existing `SessionPane` streams the assistant transcript. A tiny panel composer sends prompts with a fixed English context line containing only the WeChat session id and title. The mapping lives in localStorage keyed by connection identity + WeChat session id. No Main, data-service, agent-runtime, or protocol changes.

**Tech Stack:** React, TypeScript, existing Zustand slices, existing `SessionPane`/`ChatTranscript`, `api.createSession` / `session.create`, Node `node:test`, Vite SSR render tests, existing CSS tokens/primitives.

**Spec:** `docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md`

## Global Constraints

- WeChat data is read-only. No sends, hooks, UI automation, or message-body injection.
- The assistant context is exactly `{ wechatSessionId, title }`; the panel never receives message bodies.
- Reuse the existing PI session runtime, transcript, tools, permissions, and approvals; no second agent loop or transcript projection.
- The panel is default-closed and collapsible. Collapsing does not clear the mapped session.
- Do not persist the panel-open state in this slice (avoids activating an assistant session at boot).
- Account identity in storage is `connectionKey` (`consentedAt:keyRingVersion`), never a filesystem path.
- All user-visible strings use i18n in all nine locales; the model context line stays English.
- Panel composer is minimal (send/stop only); the full composer remains available from More → Assistant.
- No full Windows desktop suite and no `verify:ui:*` unless explicitly requested.

---

### Task 1: In-place session selection

**Files:**
- Modify: `apps/desktop/src/stores/app-state.ts`
- Modify: `apps/desktop/src/stores/slices/session-slice.ts`
- Create: `apps/desktop/test/session-select-in-place.test.mjs`

**Interfaces:**
- Consumes: existing `selectSession`, `SessionRuntime`, `retainSessionPane`, `switchWorkPanelSession`.
- Produces:
  ```ts
  export type NavigationOptions = {
    navigationIntent?: number;
    /** Activate without opening the chat page, changing nav history, or aligning the workspace. */
    inPlace?: boolean;
  };
  ```

- [ ] **Step 1: Write the failing store test**

Build the same slice harness as `session-select-stale-read.test.mjs`, with the fields `switchWorkPanelSession` reads. Start on the product page:

```js
// apps/desktop/test/session-select-in-place.test.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createSessionSlice } = await import("../src/stores/slices/session-slice.ts");
const { createSessionCoordination } = await import("../src/stores/runtime/session-coordination.ts");
const { createSessionRuntime } = await import("../src/stores/runtime/session-runtime.ts");
const { api } = await import("../src/lib/api.ts");
const { withoutRecordKey } = await import("../src/stores/helpers/store-helpers.ts");

function buildStore() {
  let state = {
    activeSessionId: "session",
    sessions: [
      { id: "session", mode: "agent" },
      { id: "assistant", mode: "agent" },
    ],
    runningSessions: {},
    pendingPlans: {},
    sessionMeta: {},
    planningStates: {},
    retainedTranscripts: {},
    retainedSessionIds: [],
    sessionHistory: {},
    navStack: [{ page: "conversations" }],
    navIndex: 0,
    page: "conversations",
    settingsOpen: false,
    settings: {},
    providers: [],
    recentModels: [],
    messages: [],
    workPanelContexts: {},
    workPanelOpen: false,
    workPanelTabs: [],
    activeWorkPanelTabId: undefined,
    workPanelFileRequest: null,
    fileManagerTabReceipts: {},
    pluginViews: [],
    acknowledgeSessionOutcome: () => Promise.resolve(),
    restorePendingPlan: () => {},
    restorePendingInteractive: () => {},
    showToast: () => {},
  };
  const access = {
    get: () => state,
    set: patch => { state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }; },
  };
  const runtime = createSessionRuntime(access);
  const coordination = createSessionCoordination({ ...access, runtime, withoutRecordKey });
  const slice = createSessionSlice({ ...access, runtime, ...coordination });
  return { stateRef: () => state, slice };
}

test("in-place selection activates the session without leaving Conversations", async (t) => {
  const { stateRef, slice } = buildStore();
  t.mock.method(api, "getSession", async () => ({
    session: { id: "assistant", messages: [{ id: "m", role: "user", content: "hi" }] },
  }));
  await slice.selectSession("assistant", { inPlace: true });
  const state = stateRef();
  assert.equal(state.activeSessionId, "assistant");
  assert.equal(state.page, "conversations", "the product page stays mounted");
  assert.deepEqual(state.navStack, [{ page: "conversations" }], "no chat entry is pushed");
  assert.equal(state.navIndex, 0);
  assert.ok(state.retainedSessionIds.includes("assistant"));
  assert.equal(state.selectingSessionId, undefined);
});

test("normal selection still opens the chat page and records history", async (t) => {
  const { stateRef, slice } = buildStore();
  t.mock.method(api, "getSession", async () => ({
    session: { id: "assistant", messages: [] },
  }));
  await slice.selectSession("assistant");
  const state = stateRef();
  assert.equal(state.page, "chat");
  assert.deepEqual(state.navStack.at(-1), { page: "chat", sessionId: "assistant" });
});
```

- [ ] **Step 2: Run it and verify it fails**

Run from `apps/desktop`: `node --test test/session-select-in-place.test.mjs`
Expected: FAIL — the in-place case lands on `"chat"`.

- [ ] **Step 3: Add the option and thread it through `selectSession`**

In `app-state.ts`:

```ts
export type NavigationOptions = {
  /** Reuse an owning navigation's generation across nested async operations. */
  navigationIntent?: number;
  /**
   * Activate a session without opening the chat page, changing nav history,
   * or aligning the workspace. Used by in-page surfaces such as the WeChat
   * assistant panel.
   */
  inPlace?: boolean;
};
```

In `session-slice.ts`:

```ts
selectSession: async (id, opts) => {
  const inPlace = opts?.inPlace === true;
  // ...existing intent/selection setup unchanged...
  set({
    selectingSessionId: id,
    settingsOpen: false,
    ...(inPlace ? {} : { page: "chat" as const }),
  });
  // ...
  const commitSelection = (...) => {
    const record = opts?.record !== false && !inPlace;
    const commit = (state: AppState) => ({
      ...(state.activeSessionId === id ? {} : switchWorkPanelSession(state, id)),
      ...retainSessionPane(state, id, messages),
      activeSessionId: id,
      selectingSessionId: revalidating ? id : undefined,
      messages,
      sessionHistory: { ...state.sessionHistory, [id]: historyWindow },
      ...(inPlace ? {} : { page: "chat" as const }),
      isRunning: state.runningSessions[id] ?? false,
    });
    // ...
  };
  // Replace both workspace-alignment blocks with:
  if (summary) {
    if (
      !inPlace &&
      !(await runtime.queueWorkspaceAlignment(() => alignWorkspace(summary)))
    ) {
      return;
    }
  } else {
    detail = await detailPromise;
    if (!runtime.navigationIntentIsCurrent(intent)) return;
    if (
      !inPlace &&
      !(await runtime.queueWorkspaceAlignment(() => alignWorkspace(detail?.session)))
    ) {
      return;
    }
  }
```

Everything else (selection guards, provisional commits, live-tail merge, stale-read protection) stays unchanged.

- [ ] **Step 4: Run the new test and the existing selection suites**

```bash
node --test test/session-select-in-place.test.mjs test/session-select-stale-read.test.mjs test/session-collaboration-navigation.test.mjs
```
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/stores/app-state.ts apps/desktop/src/stores/slices/session-slice.ts apps/desktop/test/session-select-in-place.test.mjs
git commit -m "feat(chat): allow in-place session activation"
```

---

### Task 2: Assistant session map, manager, and prompt context

**Files:**
- Create: `apps/desktop/src/features/wechat/conversations/assistant-session-map.ts`
- Create: `apps/desktop/src/features/wechat/conversations/assistant-session-manager.ts`
- Create: `apps/desktop/src/features/wechat/conversations/assistant-context.ts`
- Create: `apps/desktop/test/wechat-assistant-session.test.mjs`

**Interfaces:**
- Consumes: no store or React imports; everything is injected for tests.
- Produces:
  ```ts
  export const WECHAT_ASSISTANT_MAP_STORAGE_KEY = "pi.desktop.wechatAssistantSessions.v1";
  export type AssistantSessionMap = Record<string, string>;
  export function assistantSessionMapKey(accountKey: string, wechatSessionId: string): string;
  export function loadAssistantSessionMap(storage?: Pick<Storage, "getItem"> | null): AssistantSessionMap;
  export function saveAssistantSessionMap(
    map: AssistantSessionMap,
    storage?: Pick<Storage, "setItem"> | null,
  ): void;

  export type AssistantSessionManagerDeps = {
    loadMap(): AssistantSessionMap;
    saveMap(map: AssistantSessionMap): void;
    listSessions(): Array<{ id: string }>;
    createSession(title: string): Promise<{ id: string }>;
    refreshSessions(): Promise<void>;
    selectInPlace(id: string): Promise<void>;
  };
  export type AssistantSessionManager = {
    ensure(input: { accountKey: string; wechatSessionId: string; title: string }): Promise<string | null>;
    invalidate(): void;
  };
  export function createAssistantSessionManager(
    deps: AssistantSessionManagerDeps,
  ): AssistantSessionManager;

  export function buildAssistantPromptPrefix(input: { id: string; title: string }): string;
  export function submitAssistantPrompt(input: {
    text: string;
    sessionId: string;
    includeContext: boolean;
    context: { id: string; title: string };
    sendPrompt(content: string, draft: undefined, sessionId: string): Promise<boolean>;
  }): Promise<boolean>;
  ```

- [ ] **Step 1: Write the failing tests**

Cover:
1. map round-trip and corrupt-JSON degradation;
2. existing mapped session → `selectInPlace` only, no create;
3. stale mapped id → create, save, refresh, select;
4. creation path → one create, map written, refresh before select;
5. same key concurrent ensures → one create (StrictMode replay);
6. different keys racing → only the latest ensure selects;
7. `invalidate()` while creating → map saved but no late select;
8. `buildAssistantPromptPrefix` contains only id/title; `submitAssistantPrompt` prepends only when `includeContext`, trims, and targets the passed session.

Use fake deps and deferred promises:

```js
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}
```

- [ ] **Step 2: Run and verify it fails**

Run from `apps/desktop`: `node --test test/wechat-assistant-session.test.mjs`
Expected: FAIL — modules do not exist.

- [ ] **Step 3: Implement the map**

```ts
export const WECHAT_ASSISTANT_MAP_STORAGE_KEY = "pi.desktop.wechatAssistantSessions.v1";
export type AssistantSessionMap = Record<string, string>;

export function assistantSessionMapKey(accountKey: string, wechatSessionId: string): string {
  return `${accountKey}|${wechatSessionId}`;
}

function defaultStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

export function loadAssistantSessionMap(
  storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): AssistantSessionMap {
  try {
    const raw = storage?.getItem(WECHAT_ASSISTANT_MAP_STORAGE_KEY);
    const value = raw ? JSON.parse(raw) : null;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string] =>
          typeof entry[0] === "string" && typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

export function saveAssistantSessionMap(
  map: AssistantSessionMap,
  storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(WECHAT_ASSISTANT_MAP_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // A blocked store only means the mapping is rebuilt next time.
  }
}
```

- [ ] **Step 4: Implement the manager**

```ts
export function createAssistantSessionManager(
  deps: AssistantSessionManagerDeps,
): AssistantSessionManager {
  let generation = 0;
  const inflight = new Map<string, Promise<string>>();

  const createAndRemember = (
    key: string,
    title: string,
  ): Promise<string> => {
    let pending = inflight.get(key);
    if (!pending) {
      pending = (async () => {
        const created = await deps.createSession(title);
        const map = deps.loadMap();
        map[key] = created.id;
        deps.saveMap(map);
        await deps.refreshSessions();
        return created.id;
      })().finally(() => {
        inflight.delete(key);
      });
      inflight.set(key, pending);
    }
    return pending;
  };

  return {
    async ensure({ accountKey, wechatSessionId, title }) {
      const run = ++generation;
      const key = assistantSessionMapKey(accountKey, wechatSessionId);
      const mapped = deps.loadMap()[key];
      if (mapped && deps.listSessions().some((session) => session.id === mapped)) {
        await deps.selectInPlace(mapped);
        return run === generation ? mapped : null;
      }
      const id = await createAndRemember(key, title);
      if (run !== generation) return null;
      await deps.selectInPlace(id);
      return run === generation ? id : null;
    },
    invalidate() {
      generation += 1;
    },
  };
}
```

A rejected `refreshSessions` rejects `ensure`; the panel surfaces the create error and Retry. The map is already written.

- [ ] **Step 5: Implement the prompt context**

```ts
export function buildAssistantPromptPrefix(input: { id: string; title: string }): string {
  return `WeChat conversation context: id=${input.id}, title=${JSON.stringify(input.title)}. Use the WeChat tools only when needed.`;
}

export async function submitAssistantPrompt(input: {
  text: string;
  sessionId: string;
  includeContext: boolean;
  context: { id: string; title: string };
  sendPrompt(content: string, draft: undefined, sessionId: string): Promise<boolean>;
}): Promise<boolean> {
  const text = input.text.trim();
  if (!text) return false;
  const content = input.includeContext
    ? `${buildAssistantPromptPrefix(input.context)}\n\n${text}`
    : text;
  return input.sendPrompt(content, undefined, input.sessionId);
}
```

The context line is fixed English model instruction; it is not a catalog string and never contains message content.

- [ ] **Step 6: Run the tests**

Run from `apps/desktop`: `node --test test/wechat-assistant-session.test.mjs`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/desktop/src/features/wechat/conversations/assistant-session-map.ts apps/desktop/src/features/wechat/conversations/assistant-session-manager.ts apps/desktop/src/features/wechat/conversations/assistant-context.ts apps/desktop/test/wechat-assistant-session.test.mjs
git commit -m "feat(wechat): map conversations to assistant sessions"
```

---

### Task 3: Assistant panel and minimal composer

**Files:**
- Create: `apps/desktop/src/features/wechat/conversations/use-assistant-session.ts`
- Create: `apps/desktop/src/features/wechat/conversations/AssistantPanel.tsx`
- Create: `apps/desktop/src/features/wechat/conversations/AssistantComposer.tsx`
- Modify: `apps/desktop/src/styles/private-domain.css`
- Add i18n keys to all nine catalogs
- Create: `apps/desktop/test/wechat-assistant-panel.test.mjs`

**Interfaces:**
- Consumes: `createAssistantSessionManager`, `submitAssistantPrompt`, `api.createSession`, store `sessions`/`refreshSessions`/`selectSession`/`sendPrompt`/`abort`, `SessionPane`, `Button`, `Badge`.
- Produces:
  ```ts
  export type AssistantPanelProps = {
    connectionKey: string;
    wechatSession: WechatSessionSummary | null;
    /** Test/embedded override; production always starts collapsed. */
    defaultOpen?: boolean;
  };
  export function AssistantPanel(props: AssistantPanelProps): JSX.Element;

  export type AssistantPanelViewProps = {
    open: boolean;
    wechatSession: WechatSessionSummary | null;
    phase: "idle" | "preparing" | "ready" | "error";
    onToggle: () => void;
    onRetry: () => void;
    /** Transcript + composer subtree, rendered only in the ready phase. */
    children?: ReactNode;
  };
  export function AssistantPanelView(props: AssistantPanelViewProps): JSX.Element;
  ```
  `AssistantPanelView` is the SSR test seam; it never mounts `SessionPane`.

- [ ] **Step 1: Write the failing view tests**

Render `AssistantPanelView` through Vite SSR with `en` i18n. Assert:
- closed: a rail button with `aria-expanded="false"` and the Assistant label; no panel body;
- open + no WeChat session: context-empty copy;
- open + WeChat session + `preparing`: the title in the context card and the preparing copy;
- open + `error`: the create-failed copy and Retry;
- open + `ready` with a marker child: the marker renders inside the panel;
- open + title is text, never HTML (React text rendering).

- [ ] **Step 2: Add catalog keys**

Add this block to `privateDomain.assistant` in every locale (English copy in six, real zh-CN/zh-TW):

```ts
assistant: {
  toggle: "Assistant",
  panelLabel: "WeChat assistant",
  contextLabel: "Current conversation",
  contextHint: "The assistant reads messages only through tools when needed.",
  collapse: "Collapse assistant",
  emptyTitle: "Select a conversation",
  emptyBody: "Choose a WeChat conversation to start the assistant.",
  preparing: "Preparing the assistant…",
  createFailed: "The assistant session could not be created.",
  retry: "Retry",
  composerPlaceholder: "Ask about this WeChat conversation…",
  send: "Send",
  stop: "Stop",
  sessionTitle: "Assistant · {{title}}",
}
```

zh-CN values: `助手`, `微信助手`, `当前对话`, `助手只在需要时通过工具读取消息。`, `收起助手`, `选择一个对话`, `选择一个微信对话以开始使用助手。`, `正在准备助手…`, `无法创建助手会话。`, `重试`, `询问这个微信对话…`, `发送`, `停止`, `助手 · {{title}}`.

zh-TW values: `助手`, `微信助手`, `目前對話`, `助手只在需要時透過工具讀取訊息。`, `收合助手`, `選擇一個對話`, `選擇一個微信對話以開始使用助手。`, `正在準備助手…`, `無法建立助手工作階段。`, `重試`, `詢問這個微信對話…`, `傳送`, `停止`, `助手 · {{title}}`.

- [ ] **Step 3: Implement the panel hook**

```ts
export type AssistantSessionPhase = "idle" | "preparing" | "ready" | "error";

export function useAssistantSession(input: {
  open: boolean;
  accountKey: string;
  wechatSession: WechatSessionSummary | null;
}) {
  const { t } = useTranslation();
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<{
    phase: AssistantSessionPhase;
    assistantSessionId: string | null;
  }>({ phase: "idle", assistantSessionId: null });
  const manager = useRef(
    createAssistantSessionManager({
      loadMap: loadAssistantSessionMap,
      saveMap: saveAssistantSessionMap,
      listSessions: () => useAppStore.getState().sessions,
      createSession: async (title) =>
        (await api.createSession({ title, mode: "agent" })).session,
      refreshSessions: () => useAppStore.getState().refreshSessions(),
      selectInPlace: (id) =>
        useAppStore.getState().selectSession(id, { inPlace: true }),
    }),
  );

  useEffect(() => {
    if (!input.open || !input.wechatSession) {
      setState({ phase: "idle", assistantSessionId: null });
      return;
    }
    let active = true;
    setState({ phase: "preparing", assistantSessionId: null });
    void manager.current
      .ensure({
        accountKey: input.accountKey,
        wechatSessionId: input.wechatSession.id,
        title: t("privateDomain.assistant.sessionTitle", {
          title: input.wechatSession.title,
        }),
      })
      .then((id) => {
        if (!active) return;
        setState(
          id
            ? { phase: "ready", assistantSessionId: id }
            : { phase: "idle", assistantSessionId: null },
        );
      })
      .catch(() => {
        if (active) setState({ phase: "error", assistantSessionId: null });
      });
    return () => {
      active = false;
      manager.current.invalidate();
    };
  }, [input.open, input.accountKey, input.wechatSession?.id, nonce, t]);

  return { ...state, retry: () => setNonce((value) => value + 1) };
}
```

`t` in the dependency array is stable per language; a language change re-runs ensure (selects the existing session; no duplicate create).

- [ ] **Step 4: Implement the panel and composer**

`AssistantPanel` renders `AssistantPanelView`; when `phase === "ready"` and an id exists it passes:

```tsx
<div className="assistant-panel-transcript">
  <SessionPane sessionId={id} visible />
</div>
<AssistantComposer sessionId={id} wechatSession={wechatSession} />
```

`AssistantPanelView` structure:
- closed: `<aside className="assistant-panel-rail"><button aria-expanded="false" ...><IconSparkles/></button></aside>`
- open: `<aside className="assistant-panel" aria-label={t("privateDomain.assistant.panelLabel")}>`
  - header: context label, `wechatSession.title`, hint, collapse button (`IconPanel`, `aria-expanded="true"`);
  - body by phase: empty / preparing / error+Retry / children.

`AssistantComposer`:
- reads `runningSessions[sessionId]`, `messages`, `sendPrompt`, `abort`;
- textarea + Send (`IconArrowUp`) + Stop (`IconStop`);
- Enter sends, Shift+Enter newline, `isComposing` guard;
- `includeContext = !messages.some((message) => message.role === "user")`;
- calls `submitAssistantPrompt`; clears the input when it returns true;
- disabled Send when blank or running.

- [ ] **Step 5: Add panel CSS**

Append to `private-domain.css` using tokens only:
- `.assistant-panel-rail` fixed 52px, right border, centered button;
- `.assistant-panel` fixed column `clamp(320px, 34%, 420px)`, `min-height: 0`, left border;
- `.assistant-panel-transcript` flex column, `min-height: 0`; `.assistant-panel-transcript .session-pane { flex: 1; min-height: 0; }`;
- `.assistant-composer` bottom block;
- below 1100px, `.assistant-panel` becomes an absolute overlay on the panes and `.conversations-workbench-panes` gains `position: relative`.

- [ ] **Step 6: Run the tests and typecheck**

```bash
node --test test/wechat-assistant-panel.test.mjs test/wechat-assistant-session.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node node_modules/vitest/vitest.mjs run
```
Run the i18n suite from `packages/i18n`. Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/desktop/src/features/wechat/conversations/use-assistant-session.ts apps/desktop/src/features/wechat/conversations/AssistantPanel.tsx apps/desktop/src/features/wechat/conversations/AssistantComposer.tsx apps/desktop/src/styles/private-domain.css packages/i18n/src/locales apps/desktop/test/wechat-assistant-panel.test.mjs
git commit -m "feat(wechat): add the assistant panel"
```

---

### Task 4: Workbench integration

**Files:**
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx`
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationsSurface.tsx`
- Modify: `apps/desktop/src/styles/private-domain.css`
- Modify: `apps/desktop/test/wechat-conversations-workbench.test.mjs`
- Modify: `apps/desktop/test/wechat-conversations-onboarding.test.mjs`

**Interfaces:**
- Consumes: `AssistantPanel`, `conversationsConnectionKey`.
- Produces: `ConversationsWorkbenchProps` gains `connectionKey: string`; `ConversationsWorkbenchViewProps` gains `assistant?: ReactNode`; the surface passes the connection key.

- [ ] **Step 1: Write the failing integration tests**

Extend the workbench view test:
- render `ConversationsWorkbenchView` with `assistant={<span>assistant-slot</span>}` and assert the marker renders after the thread;
- render the real `ConversationsWorkbench` container through SSR with a fake api and `connectionKey="acct:1"`; assert the assistant rail exists.

Extend the onboarding test:
- the ready surface still renders the workbench;
- `ConversationsSurface` passes `connectionKey={conversationsConnectionKey(state.status)}`.

- [ ] **Step 2: Wire the container and surface**

```tsx
export function ConversationsWorkbench({
  connectionKey,
  api,
}: {
  connectionKey: string;
  api?: WechatDataApi;
}) {
  const { state, selectSession, refresh } = useWechatConversations(api);
  const activeWechat =
    state.sessions.find((session) => session.id === state.activeSessionId) ?? null;
  return (
    <ConversationsWorkbenchView
      state={state}
      onSelect={(id) => void selectSession(id)}
      onRetry={() => void refresh()}
      assistant={
        <AssistantPanel
          connectionKey={connectionKey}
          wechatSession={activeWechat}
        />
      }
    />
  );
}
```

Use a normal typed signature, not the cast above; `connectionKey` is required for production and tests pass it explicitly.

In `ConversationsSurface`:

```tsx
<ConversationsWorkbench
  key={conversationsConnectionKey(state.status)}
  connectionKey={conversationsConnectionKey(state.status)}
/>
```

In the view, render `{assistant}` as the last child of `.conversations-workbench-panes`.

- [ ] **Step 3: Run the focused tests**

```bash
node --test test/wechat-conversations-workbench.test.mjs test/wechat-conversations-onboarding.test.mjs test/wechat-assistant-panel.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx apps/desktop/src/features/wechat/conversations/ConversationsSurface.tsx apps/desktop/src/styles/private-domain.css apps/desktop/test/wechat-conversations-workbench.test.mjs apps/desktop/test/wechat-conversations-onboarding.test.mjs
git commit -m "feat(wechat): mount the assistant beside conversations"
```

---

### Task 5: Documentation and acceptance

**Files:**
- Modify: `docs/spec/01-product/04-wechat-private-domain-assistant.md`
- Modify: `docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md`
- Include: `docs/superpowers/plans/2026-12-05-wechat-p1b-assistant-panel.md`
- Test: focused P1-B-3 suite

**Interfaces:**
- Consumes: the completed panel.
- Produces: a truthful P1-B-3 change-log entry and an aligned design.

- [ ] **Step 1: Update the docs**

Product spec change log: the Conversations workbench now has a collapsible Assistant panel; a selected WeChat conversation maps to a dedicated PI session titled `Assistant · <title>`; activation is in-place (no page change); the prompt context is only the conversation id/title; the panel uses the existing transcript, tools, permissions, and approvals; the minimal panel composer sends prompts; collapsing keeps the mapped session; the panel starts collapsed; image/voice/video and older paging remain later slices.

P1-B design §7: record the shipped implementation details — connection-identity mapping key, in-place activation, minimal composer, fixed English context line, panel default-closed — and mark the first-class context-message API as still future work. Note that the model still calls `wechat_get_messages` for bodies.

- [ ] **Step 2: Run final checks**

```bash
node --test test/wechat-assistant-session.test.mjs test/wechat-assistant-panel.test.mjs test/wechat-conversations-workbench.test.mjs test/wechat-conversations-onboarding.test.mjs test/session-select-in-place.test.mjs test/session-select-stale-read.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node node_modules/vitest/vitest.mjs run   # from packages/i18n
node scripts/check-style-tokens.mjs
node scripts/check-architecture.mjs
```

Do not run the full Windows desktop suite or `verify:ui:*`. Record residuals: no real-account UI run, no Electron E2E, minimal composer lacks attachments/model controls, panel open state not persisted.

- [ ] **Step 3: Commit**

```bash
git add docs/spec/01-product/04-wechat-private-domain-assistant.md docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md docs/superpowers/plans/2026-12-05-wechat-p1b-assistant-panel.md
git commit -m "docs(wechat): record the P1-B-3 assistant panel"
```

---

## Self-Review

- **Spec coverage:** Task 1 keeps the Conversations page mounted; Task 2 maps one PI session per WeChat conversation and keeps message bodies out; Task 3 provides the context card and panel transcript/composer; Task 4 mounts the panel; Task 5 records acceptance. Assistant history from More continues to use the same PI sessions.
- **Placeholder scan:** no TBD/TODO; "placeholder" only names existing product media/empty states.
- **Type consistency:** `inPlace`, `AssistantSessionManager`, `AssistantPanelView`, `submitAssistantPrompt`, and `connectionKey` are used with the same signatures across tasks.
- **Scope check:** no Main/Rust/protocol changes; no second agent loop; media/paging stay later slices.
