# Images and Voice (P1-B-4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Render cached WeChat images and voice messages in the Conversations thread: a bounded image preview and an accessible WAV player, loaded per row on visibility, cancelled in the UI on message/session change, with explicit unavailable/unsupported fallbacks. Video stays for P1-B-5.

**Architecture:** Extend the renderer data client with `media.get`, add a framework-free per-row media controller with stale-result protection, and a presentational media view switched by message kind. The thread mounts the media container only for image/voice messages that carry a `mediaId`; file/video rows keep the pending placeholder. Loading is armed by IntersectionObserver (immediate when unavailable), so a 100-message page never blocks or decodes every image at once. No Main, data-service, or protocol changes; the retained `media.get` path already returns bounded data URLs.

**Tech Stack:** React, TypeScript, existing typed IPC, shared `WechatMediaResult`, `useSyncExternalStore`, Node `node:test`, Vite SSR render tests, existing CSS tokens/primitives.

**Spec:** `docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md` (section 8.1, phase table)

## Global Constraints

- WeChat data stays read-only. No sends, hooks, UI automation, keys, filesystem paths, or raw rows.
- Renderer receives only the service's bounded result: `{kind, mime, bytes, dataUrl, ...}`; no `src` on error.
- Image preview bounds and voice delivery limits are service-owned (8 MB decoded image, 10 MB WAV).
- `media.get` may only run after the message list populated the service's media descriptors; the thread loads messages before rows mount.
- Media requests are per row, armed when visible, and ignored after unmount/session change; they never block the list.
- Video (`mediaKind === "video"`) and file messages keep the pending placeholder; video is P1-B-5.
- All user-visible strings use i18n in all nine locales.
- No full Windows desktop suite and no `verify:ui:*` unless explicitly requested.

---

### Task 1: Media data API and per-row controller

**Files:**
- Modify: `apps/desktop/src/features/wechat/wechat-data-api.ts`
- Modify: `apps/desktop/test/wechat-data-api.test.mjs`
- Create: `apps/desktop/src/features/wechat/conversations/wechat-media-controller.ts`
- Create: `apps/desktop/test/wechat-media-controller.test.mjs`

**Interfaces:**
- Consumes: `IPC.invoke.wechatMediaGet`, `WechatMediaResult`, `readWechatErrorCode`.
- Produces:
  ```ts
  export type WechatMediaQuery = { mediaId: string };
  export type WechatDataApi = {
    ensureConnected(): Promise<WechatConnectionStatus>;
    sessions(query?: WechatSessionsQuery): Promise<WechatSessionPage>;
    messages(query: WechatMessagesQuery): Promise<WechatMessagePage>;
    media(query: WechatMediaQuery): Promise<WechatMediaResult>;
  };

  export type WechatMediaState = {
    phase: "idle" | "loading" | "ready" | "error";
    result: WechatMediaResult | null;
    errorCode: string | null;
  };
  export type WechatMediaController = {
    subscribe(listener: () => void): () => void;
    getState(): WechatMediaState;
    start(): void;
    retry(): void;
    dispose(): void;
  };
  export function createWechatMediaController(
    mediaId: string,
    load: (mediaId: string) => Promise<WechatMediaResult>,
  ): WechatMediaController;
  ```

- [ ] **Step 1: Write the failing data-contract test**

Add to `wechat-data-api.test.mjs`:

```js
test("media reads go through the typed channel with the media id", async () => {
  const calls = [];
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        return { ok: true, data: { kind: "image", mime: "image/png", bytes: 1, dataUrl: "data:image/png;base64,AA==" } };
      },
    },
  };
  try {
    const result = await wechatDataApi.media({ mediaId: "srv:1" });
    assert.equal(result.kind, "image");
    assert.deepEqual(calls, [[IPC.invoke.wechatMediaGet, { mediaId: "srv:1" }]]);
  } finally {
    delete globalThis.window;
  }
});
```

- [ ] **Step 2: Run it and verify it fails**

Run from `apps/desktop`: `node --test test/wechat-data-api.test.mjs`
Expected: FAIL — `wechatDataApi.media` is not a function.

- [ ] **Step 3: Extend the client**

```ts
import type {
  WechatConnectionStatus,
  WechatMediaResult,
  WechatMessagePage,
  WechatSessionPage,
} from "@pi-desktop/shared";

export type WechatMediaQuery = { mediaId: string };

export type WechatDataApi = {
  ensureConnected(): Promise<WechatConnectionStatus>;
  sessions(query?: WechatSessionsQuery): Promise<WechatSessionPage>;
  messages(query: WechatMessagesQuery): Promise<WechatMessagePage>;
  media(query: WechatMediaQuery): Promise<WechatMediaResult>;
};

export const wechatDataApi: WechatDataApi = {
  // ...existing members...
  media: (query) =>
    invokeWechat<WechatMediaResult>(IPC.invoke.wechatMediaGet, {
      mediaId: query.mediaId,
    }),
};
```

- [ ] **Step 4: Write the failing controller tests**

Cover:
1. `idle` → `start()` publishes `loading` once, even if called again while loading;
2. resolve → `ready` with the result;
3. reject with `errorCode`/`code` → `error` preserving the stable code and `WECHAT_MEDIA_UNAVAILABLE` fallback;
4. `retry()` after error starts a new load and the late first failure cannot overwrite it;
5. `dispose()` makes a late resolve/reject a no-op and clears listeners;
6. a session/message change can dispose the controller without an unhandled rejection.

Use deferred promises, no sleeps.

- [ ] **Step 5: Run and verify red**

`node --test test/wechat-media-controller.test.mjs`
Expected: FAIL — module missing.

- [ ] **Step 6: Implement the controller**

```ts
export function createWechatMediaController(
  mediaId: string,
  load: (mediaId: string) => Promise<WechatMediaResult>,
): WechatMediaController {
  let state: WechatMediaState = { phase: "idle", result: null, errorCode: null };
  let generation = 0;
  let disposed = false;
  const listeners = new Set<() => void>();
  const publish = (next: WechatMediaState) => {
    if (disposed) return;
    state = next;
    for (const listener of listeners) listener();
  };
  const run = () => {
    if (disposed) return;
    const token = ++generation;
    publish({ phase: "loading", result: null, errorCode: null });
    void load(mediaId)
      .then((result) => {
        if (disposed || token !== generation) return;
        publish({ phase: "ready", result, errorCode: null });
      })
      .catch((error: unknown) => {
        if (disposed || token !== generation) return;
        publish({
          phase: "error",
          result: null,
          errorCode: readWechatErrorCode(error) ?? "WECHAT_MEDIA_UNAVAILABLE",
        });
      });
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    start() {
      if (state.phase === "idle") run();
    },
    retry() {
      run();
    },
    dispose() {
      disposed = true;
      listeners.clear();
      generation += 1;
    },
  };
}
```

- [ ] **Step 7: Run both suites**

```bash
node --test test/wechat-data-api.test.mjs test/wechat-media-controller.test.mjs
```
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add apps/desktop/src/features/wechat/wechat-data-api.ts apps/desktop/src/features/wechat/conversations/wechat-media-controller.ts apps/desktop/test/wechat-data-api.test.mjs apps/desktop/test/wechat-media-controller.test.mjs
git commit -m "feat(wechat): load message media through a per-row controller"
```

---

### Task 2: Media view and visibility-armed container

**Files:**
- Create: `apps/desktop/src/features/wechat/conversations/WechatMedia.tsx`
- Modify: `apps/desktop/src/styles/private-domain.css`
- Add i18n keys to all nine catalogs
- Create: `apps/desktop/test/wechat-media-view.test.mjs`

**Interfaces:**
- Consumes: `createWechatMediaController`, `wechatDataApi.media`, `WechatMessageSummary`, `Button`, `wechatErrorCopyKey`.
- Produces:
  ```ts
  export type WechatMediaViewProps = {
    kind: "image" | "voice";
    sender: string;
    state: WechatMediaState;
    onRetry: () => void;
  };
  export function WechatMediaView(props: WechatMediaViewProps): JSX.Element;

  export type WechatMediaProps = {
    message: WechatMessageSummary;
  };
  export function WechatMedia(props: WechatMediaProps): JSX.Element;
  ```
  The view is the SSR seam; the container owns the controller and the IntersectionObserver arming.

- [ ] **Step 1: Write the failing view tests**

Render `WechatMediaView` through Vite SSR with `en` i18n. Assert:
- idle/loading image → the image loading copy, no `src`;
- idle/loading voice → the voice loading copy, no `src`;
- ready image → `<img>` with the data URL, a non-empty `alt` containing the sender, and `loading="lazy"`;
- ready voice → `<audio controls>` with the data URL and an accessible label containing the sender;
- error → the stable WeChat error copy + `<code>` + Retry, and no `src`;
- the sender/title text is React-escaped, not HTML.

- [ ] **Step 2: Add catalog keys**

Add to `privateDomain.conversations` in every locale (English copy elsewhere, real zh-CN/zh-TW):

```ts
mediaLoadingImage: "Loading image…",
mediaLoadingVoice: "Loading voice…",
mediaImageAlt: "Image from {{sender}}",
mediaVoiceLabel: "Voice message from {{sender}}",
mediaRetry: "Retry",
```

zh-CN: `正在加载图片…`, `正在加载语音…`, `来自 {{sender}} 的图片`, `来自 {{sender}} 的语音消息`, `重试`.
zh-TW: `正在載入圖片…`, `正在載入語音…`, `來自 {{sender}} 的圖片`, `來自 {{sender}} 的語音訊息`, `重試`.

- [ ] **Step 3: Implement the view**

```tsx
export function WechatMediaView({ kind, sender, state, onRetry }: WechatMediaViewProps) {
  const { t } = useTranslation();
  if (state.phase !== "ready" || !state.result) {
    if (state.phase !== "error") {
      return (
        <p className="wechat-media-loading" role="status">
          {t(kind === "image"
            ? "privateDomain.conversations.mediaLoadingImage"
            : "privateDomain.conversations.mediaLoadingVoice")}
        </p>
      );
    }
    const code = state.errorCode ?? "WECHAT_MEDIA_UNAVAILABLE";
    return (
      <div className="wechat-media-error" role="alert">
        <p>
          {t(wechatErrorCopyKey(code))} <code>{code}</code>
        </p>
        <Button size="sm" variant="secondary" onClick={onRetry}>
          {t("privateDomain.conversations.mediaRetry")}
        </Button>
      </div>
    );
  }
  if (kind === "image") {
    return (
      <img
        className="wechat-media-image"
        src={state.result.dataUrl}
        alt={t("privateDomain.conversations.mediaImageAlt", { sender })}
        loading="lazy"
        decoding="async"
      />
    );
  }
  return (
    <audio
      className="wechat-media-voice"
      src={state.result.dataUrl}
      controls
      preload="metadata"
      aria-label={t("privateDomain.conversations.mediaVoiceLabel", { sender })}
    />
  );
}
```

- [ ] **Step 4: Implement the container**

```tsx
export function WechatMedia({ message }: WechatMediaProps) {
  const mediaId = message.mediaId ?? "";
  const kind = message.kind === "image" ? "image" : "voice";
  const controller = useMemo(
    () => createWechatMediaController(mediaId, wechatDataApi.media),
    [mediaId],
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const [armed, setArmed] = useState(false);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => () => controller.dispose(), [controller]);
  useEffect(() => {
    if (armed) return;
    const node = host.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setArmed(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setArmed(true);
        observer.disconnect();
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [armed]);
  useEffect(() => {
    if (armed) controller.start();
  }, [armed, controller]);

  return (
    <div ref={host} className="wechat-media" data-media-kind={kind}>
      <WechatMediaView
        kind={kind}
        sender={message.sender}
        state={state}
        onRetry={controller.retry}
      />
    </div>
  );
}
```

Guard: render this container only when `message.kind` is `image` or `voice` and `message.mediaId` is non-empty; the thread handles the rest.

- [ ] **Step 5: Add bounded CSS**

Append token-only rules:
- `.wechat-media { min-width: 0; }`
- `.wechat-media-image { display: block; max-width: min(100%, 320px); max-height: 240px; width: auto; height: auto; border-radius: var(--radius-md); border: 1px solid var(--ds-border-default); object-fit: contain; }`
- `.wechat-media-voice { width: min(100%, 320px); }`
- loading/error blocks keep the row's text sizes and muted ink; Retry uses the shared button.

- [ ] **Step 6: Run the view tests and catalogs**

```bash
node --test test/wechat-media-view.test.mjs
node node_modules/vitest/vitest.mjs run   # from packages/i18n
```
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/desktop/src/features/wechat/conversations/WechatMedia.tsx apps/desktop/src/styles/private-domain.css packages/i18n/src/locales apps/desktop/test/wechat-media-view.test.mjs
git commit -m "feat(wechat): preview images and play voice"
```

---

### Task 3: Thread integration

**Files:**
- Modify: `apps/desktop/src/features/wechat/conversations/WechatMessage.tsx`
- Modify: `apps/desktop/test/wechat-conversation-thread.test.mjs`
- Modify: `apps/desktop/test/wechat-conversations-workbench.test.mjs` if its fixtures assert the pending copy for image/voice

**Interfaces:**
- Consumes: `WechatMedia`.
- Produces: image/voice rows with a media boundary; file/video rows unchanged.

- [ ] **Step 1: Write the failing thread tests**

Update/extend the thread test:
- an image message with `mediaId` renders a `.wechat-media[data-media-kind="image"]` boundary and the image loading copy, and no `src` in the SSR frame;
- a voice message with `mediaId` renders the voice boundary and loading copy;
- a video or file message still renders `privateDomain.conversations.mediaPending` and no media element;
- an image/voice message without `mediaId` keeps the pending copy;
- the message text/filename still renders above the media boundary.

- [ ] **Step 2: Run and verify red**

`node --test test/wechat-conversation-thread.test.mjs`
Expected: FAIL — image/voice still show the pending copy.

- [ ] **Step 3: Integrate**

In `WechatMessage`:

```tsx
{message.kind === "text" ? (
  <p className="wechat-message-text">{message.text}</p>
) : message.kind === "image" || message.kind === "voice" ? (
  <>
    {hasText ? <p className="wechat-message-text">{message.text}</p> : null}
    {message.mediaId ? (
      <WechatMedia message={message} />
    ) : (
      <p className="wechat-message-pending">
        {t("privateDomain.conversations.mediaPending")}
      </p>
    )}
  </>
) : MEDIA_KINDS.has(message.kind) ? (
  <>
    {hasText ? <p className="wechat-message-text">{message.text}</p> : null}
    <p className="wechat-message-pending">
      {t("privateDomain.conversations.mediaPending")}
    </p>
  </>
) : hasText ? ( ... )}
```

Update the component docstring: image/voice now preview via the per-row media path; video/file stay pending; still no HTML injection.

- [ ] **Step 4: Run the thread, workbench, and controller suites**

```bash
node --test test/wechat-conversation-thread.test.mjs test/wechat-conversations-workbench.test.mjs test/wechat-media-controller.test.mjs test/wechat-media-view.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/features/wechat/conversations/WechatMessage.tsx apps/desktop/test/wechat-conversation-thread.test.mjs apps/desktop/test/wechat-conversations-workbench.test.mjs
git commit -m "feat(wechat): render image and voice messages in the thread"
```

---

### Task 4: Documentation and acceptance

**Files:**
- Modify: `docs/spec/01-product/04-wechat-private-domain-assistant.md`
- Modify: `docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md`
- Include: `docs/superpowers/plans/2026-12-05-wechat-p1b-media.md`
- Test: focused P1-B-4 suite

**Interfaces:**
- Consumes: completed P1-B-4.
- Produces: a truthful P1-B-4 change-log entry and an aligned design.

- [ ] **Step 1: Update the docs**

Product spec change log: image messages render a bounded preview from the existing `media.get` full image result; voice messages render an accessible WAV player; media loads per row when visible, ignores late results after message/session change, and never blocks the list; unavailable/oversized media keeps a metadata/error fallback with Retry; video and file messages remain placeholders; no keys or paths reach the renderer.

P1-B design §8.1: record the shipped per-row visibility arming, the bounded preview/WAV player, the fallback behavior, and that video remains P1-B-5.

- [ ] **Step 2: Run final checks**

```bash
node --test test/wechat-data-api.test.mjs test/wechat-media-controller.test.mjs test/wechat-media-view.test.mjs test/wechat-conversation-thread.test.mjs test/wechat-conversations-workbench.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node node_modules/vitest/vitest.mjs run   # from packages/i18n
node scripts/check-style-tokens.mjs
node scripts/check-architecture.mjs
```

Do not run the full Windows desktop suite or `verify:ui:*`. Record residuals: no real-account UI run, no Electron E2E, no click-to-enlarge image (bounded preview only), video/file placeholders, voice duration/transcript not shown.

- [ ] **Step 3: Commit**

```bash
git add docs/spec/01-product/04-wechat-private-domain-assistant.md docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md docs/superpowers/plans/2026-12-05-wechat-p1b-media.md
git commit -m "docs(wechat): record the P1-B-4 media slice"
```

---

## Self-Review

- **Spec coverage:** Task 1 provides the typed media call and per-row stale protection; Task 2 provides the bounded image preview, WAV player, visibility arming, and fallbacks; Task 3 wires image/voice into the thread while leaving video/file pending; Task 4 records acceptance.
- **Placeholder scan:** no TBD/TODO; "placeholder" only describes video/file and product empty states.
- **Type consistency:** `WechatDataApi.media`, `WechatMediaState`, `WechatMediaController`, `WechatMediaView`, and `WechatMedia` use the same signatures across tasks.
- **Scope check:** no service/Main/protocol changes; video, enlarging, and media transcripts stay later slices.
