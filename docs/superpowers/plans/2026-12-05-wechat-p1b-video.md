# Cached WeChat Video Streaming (P1-B-5) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Play locally cached WeChat MP4 videos in the Conversations thread through a host-owned token URL and a privileged `pi-wechat-media` Electron protocol, without exposing filesystem paths, keys, or raw files to the renderer.

**Architecture:** The data service resolves a cached MP4 from the message md5 hint and returns `{accountRoot, relativePath, mime, bytes, mtimeMs}`. Main re-validates the path against the connected account root, mints a 128-bit short-lived token, and serves `pi-wechat-media://<token>` with single-range streaming. The renderer receives only `{url, mime, bytes, expiresAt}` and renders a bounded `<video>` through the existing visibility-arming media queue. ADR-0350 is the binding decision.

**Tech Stack:** Node data service, Electron `protocol.handle` + `registerSchemesAsPrivileged`, shared `parseByteRange`, React, TypeScript, Node `node:test`, Vite SSR, existing CSS tokens/primitives.

**Spec:** `docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md` (8.2, phase table)
**ADR:** `docs/adr/0350-wechat-host-owned-video-streaming.md`

## Global Constraints

- WeChat data stays read-only. No sends, hooks, UI automation, network fetch, or transcoding.
- The renderer never receives keys, database files, raw bytes, or filesystem paths; only a validated token URL.
- The token URL is `pi-wechat-media://<32 lowercase hex>`, bound to one real cached file, the supervisor generation, and a 30-minute expiry.
- Only cached `.mp4` files under `<accountRoot>/msg/video` are playable, at most 512 MiB; other extensions and missing caches show `WECHAT_MEDIA_UNAVAILABLE`.
- Main validates every descriptor and every token request; the service also confines itself. Duplication is intentional defense in depth.
- CSP adds only `pi-wechat-media:` to `media-src`.
- The video row reuses the P1-B-4 media queue/error/retry patterns; it never autoplays.
- All user-visible strings use i18n in all nine locales.
- No real-account video E2E or `verify:ui:*` unless explicitly requested; synthetic cache fixtures only.

---

### Task 1: ADR and shared transport contract

**Files:**
- Include: `docs/adr/0350-wechat-host-owned-video-streaming.md` (already written)
- Modify: `packages/shared/src/protocol.ts`
- Modify: `packages/shared/src/wechat.ts`
- Modify: `packages/shared/src/protocol.test.ts`
- Test: shared package tests

**Interfaces:**
- Produces:
  ```ts
  // protocol.ts
  wechatMediaVideo: "pi-desktop/wechat/media.video",

  // wechat.ts
  export type WechatVideoResult = {
    kind: "video";
    mime: "video/mp4";
    bytes: number;
    expiresAt: number;
    /** pi-wechat-media://<32 hex>; never a filesystem path. */
    url: string;
  };
  ```

- [ ] **Step 1: Add the channel and type**

Add `wechatMediaVideo` beside `wechatMediaGet` in `IPC.invoke`, and the
`WechatVideoResult` type near `WechatMediaResult`.

- [ ] **Step 2: Pin the contract**

Extend `packages/shared/src/protocol.test.ts` (or the existing
whitelist test) to assert the channel is whitelisted and maps to
`pi-desktop/wechat/media.video`. Add a type-level/unit assertion that
`WechatVideoResult.url` is a string and the mime is `video/mp4` if the
package has a type test; otherwise the desktop tests cover it.

- [ ] **Step 3: Run and commit**

```bash
# from packages/shared
node ../../node_modules/vitest/vitest.mjs run
```

```bash
git add docs/adr/0350-wechat-host-owned-video-streaming.md packages/shared/src/protocol.ts packages/shared/src/wechat.ts packages/shared/src/protocol.test.ts
git commit -m "feat(wechat): define the host-owned video transport"
```

Commit body: the ADR records the security boundary; this task only
adds the typed channel and renderer result shape.

---

### Task 2: Service video descriptor

**Files:**
- Modify: `packages/wechat-data/src/real.cjs`
- Modify: `packages/wechat-data/src/handler.cjs`
- Modify: `packages/wechat-data/src/service.test.mjs`
- Create: `packages/wechat-data/src/media-video.test.mjs` (locator helper)

**Interfaces:**
- Produces:
  ```js
  // real.cjs
  function videoCandidate(accountRoot, file) // -> descriptor | throws WECHAT_* error
  async function mediaVideo(descriptor)      // -> descriptor
  // descriptor
  {
    kind: "video",
    accountRoot,       // realpath of dirname(dbStoragePath)
    relativePath,      // POSIX, starts "msg/video/", ends ".mp4"
    mime: "video/mp4",
    bytes,
    mtimeMs,
  }
  ```
  `handler.cjs` handles `media.video` and returns
  `{ ok: true, data: descriptor }`; non-video descriptors and missing
  caches use `WECHAT_MEDIA_UNSUPPORTED` / `WECHAT_MEDIA_UNAVAILABLE`.

- [ ] **Step 1: Write the failing locator tests**

`media-video.test.mjs` creates a temp tree:

```text
<tmp>/<wxid>/db_storage/            (directory marker only)
<tmp>/<wxid>/msg/video/2026-01/abcdef0123456789abcdef0123456789.mp4
<tmp>/outside.mp4
```

Assert:
- a valid file returns `kind:"video"`, the real `accountRoot`, relative
  path with `/`, `mime:"video/mp4"`, size, mtime;
- a path outside `msg/video` is rejected;
- a non-`.mp4` extension is rejected;
- a file over 512 MiB is rejected (sparse `truncateSync`);
- a symlink inside `msg/video` pointing outside is rejected when the
  platform permits creating one (skip the case on `EPERM`);
- a missing file is rejected.

- [ ] **Step 2: Implement `videoCandidate`**

```js
const VIDEO_MAX_BYTES = 512 * 1024 * 1024;

function videoCandidate(accountRoot, file) {
  if (!/\.mp4$/i.test(file)) {
    throw realError("WECHAT_MEDIA_UNSUPPORTED", "only cached MP4 is supported");
  }
  let root;
  let real;
  try {
    root = fs.realpathSync(accountRoot);
    real = fs.realpathSync(file);
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "video file is not cached locally");
  }
  const relative = path.relative(root, real);
  const posix = relative.split(path.sep).join("/");
  const expectedRoot = path.relative(root, path.join(root, "msg", "video"));
  if (
    !relative ||
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    !posix.startsWith("msg/video/")
  ) {
    throw realError("WECHAT_PERMISSION_DENIED", "video path escapes the account cache");
  }
  let stat;
  try {
    stat = fs.statSync(real);
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "video file is not cached locally");
  }
  if (!stat.isFile() || stat.size > VIDEO_MAX_BYTES) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "video file is unavailable or too large");
  }
  return {
    kind: "video",
    accountRoot: root,
    relativePath: posix,
    mime: "video/mp4",
    bytes: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}
```

Do not keep the unused `expectedRoot` line; it is shown only to make
the intended prefix explicit. Export `videoCandidate` for tests.

- [ ] **Step 3: Implement `mediaVideo`**

```js
async function mediaVideo(descriptor) {
  const options = init();
  const accountRoot = path.dirname(options.dbStoragePath);
  const hint = datHint(descriptor);
  if (!hint) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "video media hint was not found");
  }
  const files = mediaIndex
    .findMediaByPrefix(getMediaIndex(options), hint)
    .filter((file) => /\.mp4$/i.test(file));
  if (!files.length) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "video file is not cached locally");
  }
  return videoCandidate(accountRoot, files[0]);
}
```

Export `mediaVideo` and `videoCandidate` from `module.exports`.

- [ ] **Step 4: Wire the handler**

Add `getVideo(params)`:
```js
async function getVideo(params) {
  const mediaId = String(params.mediaId ?? "").trim();
  if (!mediaId) return fail("INVALID_ARGUMENT", "mediaId required");
  const descriptor = mediaDescriptors.get(mediaId);
  if (!descriptor) return fail("NOT_FOUND", "media descriptor not found");
  if (!real) return fail("WECHAT_NOT_CONNECTED", "WeChat is not connected");
  if (descriptor.mediaKind !== "video") {
    return fail("WECHAT_MEDIA_UNSUPPORTED", "media type is not a video");
  }
  try {
    return { ok: true, data: await real.mediaVideo(descriptor) };
  } catch (error) {
    return toolError(error, "video could not be delivered");
  }
}
```

Add `case "media.video": return getVideo(params);` in the method
switch. Keep `media.get`/`tools.get_media` behavior unchanged.

- [ ] **Step 5: Service handler tests**

In `service.test.mjs`, with a fake real:
- `media.video` returns the descriptor for a video descriptor
  populated by `messages.list`;
- an image descriptor → `WECHAT_MEDIA_UNSUPPORTED`;
- a missing descriptor → `NOT_FOUND`;
- a real throw with `WECHAT_MEDIA_UNAVAILABLE` passes through without
  paths or file bytes.

- [ ] **Step 6: Run and commit**

```bash
# from packages/wechat-data
node --test src/media-video.test.mjs src/service.test.mjs
```

```bash
git add packages/wechat-data/src/real.cjs packages/wechat-data/src/handler.cjs packages/wechat-data/src/service.test.mjs packages/wechat-data/src/media-video.test.mjs
git commit -m "feat(wechat): locate cached video descriptors"
```

---

### Task 3: Main token store, validation, and protocol

**Files:**
- Create: `apps/desktop/electron/main/wechat-media-protocol.ts`
- Modify: `apps/desktop/electron/main/plugin-schemes.ts`
- Modify: `apps/desktop/electron/main/bootstrap/startup.ts`
- Modify: `apps/desktop/electron/main/wechat-service.ts`
- Modify: `apps/desktop/electron/main/ipc/wechat-ipc.ts`
- Modify: `apps/desktop/electron/main/wechat-service-supervisor.ts` (generation getter, if absent)
- Modify: `apps/desktop/index.html`
- Test: `apps/desktop/test/wechat-media-protocol.test.mjs`
- Test: `apps/desktop/test/wechat-media-tokens.test.mjs`
- Test: `apps/desktop/test/gen-ui-protocol.test.mjs` (privileges list)

**Interfaces:**
- Produces:
  ```ts
  export const WECHAT_MEDIA_SCHEME = "pi-wechat-media";
  export const WECHAT_MEDIA_SCHEME_PRIVILEGES: CustomScheme;
  export const wechatMediaTokens: WechatMediaTokenStore;
  export function clearWechatMediaTokens(): void;
  export function validateWechatVideoDescriptor(
    value: unknown,
    dataRoot: string,
  ): { filePath: string; size: number; mtimeMs: number };
  export function createWechatMediaProtocol(options: {
    tokens: WechatMediaTokenStore;
    generation: () => number;
  }): (request: Request) => Promise<Response>;
  export function installWechatMediaProtocol(options: {
    tokens: WechatMediaTokenStore;
    generation: () => number;
  }): void;
  ```
  Renderer result: `WechatVideoResult` from Task 1.

- [ ] **Step 1: Write token-store tests**

Cover:
- mint returns a 32-hex URL and `expiresAt`; resolve returns the entry;
- unknown, expired, and generation-mismatched tokens resolve to null;
- the store prunes to 64 entries (oldest out);
- `clear()` invalidates all;
- no entry exposes a path in errors.

- [ ] **Step 2: Implement the token store and descriptor validation**

`wechat-media-protocol.ts`:
```ts
const TOKEN_TTL_MS = 30 * 60 * 1000;
const MAX_TOKENS = 64;
const MAX_VIDEO_BYTES = 512 * 1024 * 1024;

export function createWechatMediaTokens() {
  const entries = new Map<string, {
    filePath: string; size: number; mtimeMs: number;
    generation: number; expiresAt: number;
  }>();
  return {
    mint(input: { filePath: string; size: number; mtimeMs: number; generation: number }) {
      const token = randomBytes(16).toString("hex");
      const expiresAt = Date.now() + TOKEN_TTL_MS;
      entries.set(token, { ...input, expiresAt });
      while (entries.size > MAX_TOKENS) {
        entries.delete(entries.keys().next().value as string);
      }
      return { url: `${WECHAT_MEDIA_SCHEME}://${token}`, expiresAt };
    },
    resolve(token: string, generation: number) {
      if (!/^[0-9a-f]{32}$/.test(token)) return null;
      const entry = entries.get(token);
      if (!entry || entry.expiresAt <= Date.now() || entry.generation !== generation) {
        entries.delete(token);
        return null;
      }
      return entry;
    },
    clear() { entries.clear(); },
  };
}
```

Validation:
- `dataRoot` must be a non-empty string; realpath it.
- `allowedRoots` = [real(dataRoot)] plus [real(dirname(dataRoot))] when
  `basename(dataRoot).toLowerCase() === "db_storage"`.
- `value.accountRoot` must equal one allowed root.
- `relativePath` must be a string, not absolute, start `msg/video/`,
  contain no `..` segment, end `.mp4`.
- `videoRoot = realpath(join(accountRoot, "msg/video"))`; candidate =
  `resolve(accountRoot, relativePath)`; lexical and realpath
  containment under videoRoot.
- File must be regular, `size === value.bytes`, `mtimeMs` equal within
  1 ms, `size <= MAX_VIDEO_BYTES`.
- Errors are `Error` with `code: "WECHAT_MEDIA_UNAVAILABLE"` /
  `"WECHAT_PERMISSION_DENIED"`; messages contain no paths.

- [ ] **Step 3: Implement the protocol handler**

- Parse `new URL(request.url)`; require the scheme and a 32-hex host;
  resolve the token with `generation()`.
- Re-`stat`/open the file; compare size/mtime; reject on change.
- `HEAD` → headers only.
- `Range` → `parseByteRange(range, size)` from `@pi-desktop/shared`;
  valid → 206 with `content-range`; invalid header → 200 full;
  unsatisfiable numeric range → 416 with `content-range: bytes */size`.
- Stream with `createReadStream(filePath, { fd, start, end, autoClose: true })`
  wrapped by `Readable.toWeb`.
- Headers: `content-type: video/mp4`, `accept-ranges: bytes`,
  `cache-control: no-store`, `x-content-type-options: nosniff`,
  `content-disposition: inline`, `content-length`.
- Errors: 404/403/416 with plain text; never paths.
- `installWechatMediaProtocol` calls `protocol.handle(WECHAT_MEDIA_SCHEME, handler)`.

- [ ] **Step 4: Register scheme and CSP**

- Add `WECHAT_MEDIA_SCHEME_PRIVILEGES` to the single
  `registerSchemesAsPrivileged` array in `plugin-schemes.ts`
  (`standard: true, secure: true, stream: true`; no CORS/fetch).
- Install the handler after ready in `bootstrap/startup.ts`, with
  `wechatMediaTokens` and `wechatServiceSupervisor.generation`.
- Add `pi-wechat-media:` to `media-src` in `index.html`.
- Add a `generation` getter to the supervisor if it is private.
- Extend the existing privileges test to assert the scheme is in the
  single registration call.

- [ ] **Step 5: Wire the service call and IPC**

`wechat-service.ts`:
```ts
export function wechatMediaVideo(params?: unknown): Promise<unknown> {
  return callWechatService("media.video", params, 60000);
}
```

`wechat-ipc.ts`:
- Import the controller already passed in; add a custom handler for
  `IPC.invoke.wechatMediaVideo` that:
  1. asserts the trusted sender (reuse `assertTrustedSender`);
  2. gets the stored connection status (`controller.get()`; await if
     async) and rejects without `dataRoot` as `WECHAT_NOT_CONNECTED`;
  3. calls `wechatMediaVideo(params)`, requires the service envelope
     `{ok:true,data}`, maps failures to the stable code (never details);
  4. validates with `validateWechatVideoDescriptor(data, status.dataRoot)`;
  5. mints via `wechatMediaTokens.mint({filePath,size,mtimeMs,generation:
     wechatServiceSupervisor.generation})` and returns
     `{kind:"video", mime:"video/mp4", bytes, expiresAt, url}`.
- Clear tokens in the connect and disconnect handlers (`try/finally`),
  so an account switch or disconnect invalidates every URL.

- [ ] **Step 6: Protocol tests**

Use temp files and a real token store. Cover:
- full GET streams the bytes; 206 range returns the exact slice;
  open-ended/suffix ranges; HEAD; 416; unknown/expired/generation
  tokens; file changed after mint; token URL never contains a path;
  response headers; no path in error bodies.
- `validateWechatVideoDescriptor`: valid tree, traversal, outside
  root, bad extension, size mismatch, mtime mismatch, oversized,
  wrong account root, symlink escape (skip on EPERM).

- [ ] **Step 7: Run and commit**

```bash
# from apps/desktop
node --test test/wechat-media-protocol.test.mjs test/wechat-media-tokens.test.mjs test/gen-ui-protocol.test.mjs test/wechat-connection.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```

```bash
git add apps/desktop/electron/main/wechat-media-protocol.ts apps/desktop/electron/main/plugin-schemes.ts apps/desktop/electron/main/bootstrap/startup.ts apps/desktop/electron/main/wechat-service.ts apps/desktop/electron/main/ipc/wechat-ipc.ts apps/desktop/electron/main/wechat-service-supervisor.ts apps/desktop/index.html apps/desktop/test/wechat-media-protocol.test.mjs apps/desktop/test/wechat-media-tokens.test.mjs apps/desktop/test/gen-ui-protocol.test.mjs
git commit -m "feat(wechat): stream cached video through a host token"
```

---

### Task 4: Renderer video row

**Files:**
- Modify: `apps/desktop/src/features/wechat/wechat-data-api.ts`
- Modify: `apps/desktop/test/wechat-data-api.test.mjs`
- Modify: `apps/desktop/src/features/wechat/conversations/wechat-media-controller.ts`
- Create: `apps/desktop/src/features/wechat/conversations/WechatVideo.tsx`
- Modify: `apps/desktop/src/features/wechat/conversations/WechatMessage.tsx`
- Modify: `apps/desktop/src/styles/private-domain.css`
- Add i18n keys to all nine catalogs
- Test: `apps/desktop/test/wechat-video-view.test.mjs`
- Modify: `apps/desktop/test/wechat-conversation-thread.test.mjs`

**Interfaces:**
- Produces:
  ```ts
  // wechat-data-api.ts
  video(query: { mediaId: string }): Promise<WechatVideoResult>;

  // wechat-media-controller.ts (generic, behavior-preserving)
  export type MediaState<T> = { phase; result: T | null; errorCode: string | null };
  export type MediaController<T> = {
    subscribe(listener: () => void): () => void;
    getState(): MediaState<T>;
    start(): void;
    retry(): void;
    dispose(): void;
  };
  export function createMediaController<T>(
    mediaId: string,
    load: (mediaId: string) => Promise<T>,
    schedule?: MediaRequestScheduler,
  ): MediaController<T>;

  // WechatVideo.tsx
  export function WechatVideoView(props: {
    sender: string;
    state: MediaState<WechatVideoResult>;
    onRetry: () => void;
  }): JSX.Element;
  export function WechatVideo(props: { message: WechatMessageSummary }): JSX.Element;
  export function isRenderableVideoResult(result: WechatVideoResult): boolean;
  ```
  Existing `WechatMediaState`/`WechatMediaController` become aliases for
  `MediaState<WechatMediaResult>`/`MediaController<WechatMediaResult>`.

- [ ] **Step 1: Data API test**

Add a case: `wechatDataApi.video({mediaId:"srv:9"})` invokes
`IPC.invoke.wechatMediaVideo` with exactly `{mediaId:"srv:9"}` and
preserves the stable error code.

- [ ] **Step 2: Generic controller refactor**

Change the existing controller to the generic `createMediaController`
and keep `createWechatMediaController` as a thin alias so the image/
voice caller and its tests are unchanged. Do not change queue, revival,
normalization, or error semantics.

- [ ] **Step 3: Video view tests (red)**

SSR `WechatVideoView`:
- loading → `mediaLoadingVideo`, no `src`;
- error → stable copy + code + Retry, no `src`;
- ready with a valid `pi-wechat-media://[0-9a-f]{32}` URL → `<video controls preload="metadata" src>` with a sender `aria-label`;
- ready with `https:`, `file:`, a data URL, a short token, or a
  non-video mime → unsupported error, no `src`;
- sender text is escaped.

- [ ] **Step 4: Implement the video view/container**

- Reuse the P1-B-4 `IntersectionObserver` arming and shared
  `wechatMediaRequestQueue`; use `createMediaController<WechatVideoResult>`.
- `isRenderableVideoResult`: kind `video`, mime `video/mp4`, URL matches
  `^pi-wechat-media://[0-9a-f]{32}$`.
- Loading/error/retry markup mirrors `WechatMediaView`; use
  `wechatErrorCopyKey` for error copy.
- `<video className="wechat-media-video" controls preload="metadata"
  src={state.result.url} aria-label={t("...mediaVideoLabel",{sender})}>`.
- CSS: `width: min(100%, 320px); max-height: 240px; border-radius;
  background: var(--ds-bg-primary);` tokens only.

- [ ] **Step 5: Thread integration**

- `WechatMessage`: `image|voice` unchanged; `video` with a truthy
  mediaId → `<WechatVideo message={message} />`; video without an id,
  and `file`, keep the pending copy + text.
- i18n keys in all nine: `mediaLoadingVideo` ("Loading video…"),
  `mediaVideoLabel` ("Video from {{sender}}"); zh-CN
  `正在加载视频…` / `来自 {{sender}} 的视频`; zh-TW `正在載入影片…` /
  `來自 {{sender}} 的影片`.
- Thread tests: video with mediaId boundary/loading/no src; video
  without id and file still pending; text preserved above.

- [ ] **Step 6: Run and commit**

```bash
# from apps/desktop
node --test test/wechat-data-api.test.mjs test/wechat-media-controller.test.mjs test/wechat-media-view.test.mjs test/wechat-video-view.test.mjs test/wechat-conversation-thread.test.mjs test/wechat-conversations-workbench.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
# from packages/i18n
node ../../node_modules/vitest/vitest.mjs run
```

```bash
git add apps/desktop/src/features/wechat/wechat-data-api.ts apps/desktop/src/features/wechat/conversations/wechat-media-controller.ts apps/desktop/src/features/wechat/conversations/WechatVideo.tsx apps/desktop/src/features/wechat/conversations/WechatMessage.tsx apps/desktop/src/styles/private-domain.css apps/desktop/test/wechat-data-api.test.mjs apps/desktop/test/wechat-video-view.test.mjs apps/desktop/test/wechat-conversation-thread.test.mjs packages/i18n/src/locales
git commit -m "feat(wechat): play cached video in the thread"
```

---

### Task 5: Documentation and acceptance

**Files:**
- Modify: `docs/spec/01-product/04-wechat-private-domain-assistant.md`
- Modify: `docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md`
- Include: `docs/adr/0350-wechat-host-owned-video-streaming.md`
- Include: `docs/superpowers/plans/2026-12-05-wechat-p1b-video.md`
- Test: focused P1-B-5 suite

- [ ] **Step 1: Update docs**

Product spec: add the 2026-12-05 P1-B-5 entry — cached MP4 only;
`media.video` descriptor; Main token + 30-minute expiry + generation
invalidation; `pi-wechat-media` stream with single ranges; renderer
gets only the token URL; CSP; no paths/keys/network/transcoding;
missing cache → `WECHAT_MEDIA_UNAVAILABLE`; no real-account video E2E.
P1-B design 8.2: align with the shipped scheme/token/range/expiry and
the no-transcode boundary. Phase table: mark P1-B-5 complete.

- [ ] **Step 2: Run final checks**

```bash
# apps/desktop
node --test test/wechat-media-protocol.test.mjs test/wechat-media-tokens.test.mjs test/wechat-video-view.test.mjs test/wechat-media-controller.test.mjs test/wechat-media-view.test.mjs test/wechat-conversation-thread.test.mjs test/wechat-conversations-workbench.test.mjs test/wechat-data-api.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
# packages/wechat-data
node --test src/media-video.test.mjs src/service.test.mjs
# packages/i18n
node ../../node_modules/vitest/vitest.mjs run
# repo root
node scripts/check-style-tokens.mjs
node scripts/check-architecture.mjs
```

Do not run the full Windows desktop suite or `verify:ui:*`. Record
residuals: no real cached-video playback E2E, no token refresh, no
poster/thumbnail, no transcoding/network fetch, six non-zh locales
English video copy, and playback fails after token expiry/reconnect
with Retry.

- [ ] **Step 3: Commit**

```bash
git add docs/spec/01-product/04-wechat-private-domain-assistant.md docs/superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md docs/adr/0350-wechat-host-owned-video-streaming.md docs/superpowers/plans/2026-12-05-wechat-p1b-video.md
git commit -m "docs(wechat): record the P1-B-5 video slice"
```

---

## Self-Review

- **Spec/ADR coverage:** Task 1 records the decision and shared
  contract; Task 2 locates and bounds the cache; Task 3 re-validates
  and streams through tokens with range/expiry/generation rules;
  Task 4 renders only validated token URLs through the existing
  visibility/queue/fallback pattern; Task 5 records acceptance.
- **Placeholder scan:** no TBD/TODO; "placeholder" only describes
  missing caches and future refinements.
- **Type consistency:** the service descriptor, `WechatVideoResult`,
  the token store, `createMediaController<T>`, `WechatVideoView`, and
  the IPC channel use the same names across tasks.
- **Scope check:** no transcoding, network fetch, token refresh,
  poster, or real-account E2E; video is cached-MP4 only.
