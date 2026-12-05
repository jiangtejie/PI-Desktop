# ADR 0350: WeChat video streams through a host-owned media protocol

- Status: Accepted (P1-B-5 implementation in progress)
- Date: 2026-12-05
- Related: [P1-B design](../superpowers/specs/2026-12-05-wechat-p1b-private-domain-shell-design.md), [ADR 0348](0348-wechat-data-service-ownership.md), [ADR 0349](0349-host-owned-wechat-tool-provider.md), [P1-A data path](../spec/01-product/05-wechat-assistant-p1a-data-path.md)

## Context

P1-B-5 must play cached WeChat MP4 videos from the local account
directory. The P1-B spec requires a new media/security boundary and an
ADR before implementation. Video cannot use the image/voice shape:

- a full base64 data URL would copy the whole file through both IPC
  hops and the renderer heap with no range support;
- `file://` or a renderer-visible path would leak the account layout
  and grant broad filesystem reads;
- a local HTTP server adds a listening port, origin policy, and a new
  network attack surface to a desktop app that otherwise has none;
- streaming chunks over IPC and feeding MediaSource would replace
  Chromium's media stack with custom demux/range logic.

The vendored reader already locates cached video under
`<accountDir>/msg/video/**/<md5>.mp4` from the message's md5 hint.
The account dir is `dirname(dbStoragePath)`, which may equal the
user-selected `dataRoot` or, when the user selects `db_storage`
itself, its parent.

Precedents to mirror:

- `pi-startup` is the existing privileged streaming scheme
  (`standard`, `secure`, `stream`) with `parseByteRange`, `206`/416,
  `no-store`, and no path in the page.
- `composer-picker` mints short-lived, pruned tokens from Main.
- `plugin-renderer-protocol` resolves generation-scoped URLs so the
  renderer never supplies a path.
- The data service's `scope.cjs` shows the realpath-confinement shape
  (but caps reads at 64 KiB and is not a streaming API).

## Decision

1. **The data service locates, Main validates and mints.** A new
   `media.video` service method returns a bounded descriptor:
   `{kind:"video", accountRoot, relativePath, mime:"video/mp4",
   bytes, mtimeMs}`. The service resolves only under
   `<accountDir>/msg/video`, only regular `.mp4` files, at most
   512 MiB, and returns a POSIX-relative path plus the resolved
   account root. It never returns image keys, database keys, or file
   bytes.
2. **Main re-validates the descriptor against the connected root.**
   The descriptor's `accountRoot` must equal the configured
   `dataRoot` or, when `dataRoot` is `db_storage`, its parent. The
   relative path must be relative, start with `msg/video/`, contain
   no `..`, end in `.mp4`, and resolve (through `realpath`) inside
   `realpath(accountRoot/msg/video)`. The file must be a regular
   file whose size and mtime match the descriptor, at most 512 MiB.
   Main never trusts a renderer-supplied path; the renderer never
   supplies one.
3. **Tokens are opaque, short-lived, and connection-bound.** Main
   mints a 128-bit lowercase-hex token stored in a bounded map
   (max 64 entries, FIFO prune). Each entry stores the validated
   canonical file path, size, mtime, the service supervisor
   generation, and an expiry (30 minutes); the canonical path is
   what binds the token to the connected account, so no separate
   account-root field is stored. Tokens are cleared on every connect
   completion (success or failure) and on disconnect; the handler
   also rejects a token whose generation no longer matches the live
   supervisor, and the generation advances on promotion, on
   disconnect, and when the live service exits. Tokens are never
   logged or returned anywhere except the renderer video URL.
4. **The renderer receives only a URL.** The `pi-wechat-media`
   scheme is registered before app ready with `standard`, `secure`,
   and `stream` privileges (no CORS/fetch privileges), and its
   handler is installed after ready. The URL is
   `pi-wechat-media://<token>`; the host is the 32-hex token. The
   handler supports GET/HEAD; it reuses `parseByteRange` for `200`/
   `206` and adds an explicit `416` for a numeric range whose start
   is at or beyond the file size (the shared helper returns `null`
   for both absent and unsatisfiable ranges). Headers are
   `Content-Type: video/mp4`, `Accept-Ranges: bytes`, `Content-Range`
   on 206, `no-store`, and `nosniff`. It streams from an opened file descriptor, re-checks
   realpath/size/mtime per request, and never returns a filesystem
   path in a body or error.
5. **CSP stays explicit.** `media-src` adds
   `pi-wechat-media:`; no other directive is widened.
6. **The renderer renders only validated URLs.** The typed
   `wechatMediaVideo` channel returns
   `{kind:"video", url, mime:"video/mp4", bytes, expiresAt}`. The video row
   accepts the URL only when it matches
   `^pi-wechat-media://[0-9a-f]{32}$`; it uses the shared
   visibility-arming queue, never autoplays, and shows the stable
   error/Retry fallback when the cache is missing
   (`WECHAT_MEDIA_UNAVAILABLE`) or the protocol rejects.
7. **No transcoding and no network fetch.** Only a locally cached
   MP4 is playable. wxgf, streaming from WeChat servers, and
   transcoding stay out of scope; a missing cache shows the
   unavailable fallback.

## Alternatives considered

- **Data URL / blob URL via IPC.** Rejected: full-file IPC and
  renderer memory, no range, no benefit over the existing image
  path.
- **Renderer-visible `file://` path.** Rejected: path disclosure and
  broad filesystem access.
- **Local HTTP server.** Rejected: listening port, origin/CSRF
  policy, and a new network surface for a local desktop playback.
- **IPC chunk streaming into MediaSource.** Rejected: custom
  demux/range logic and a parallel media pipeline; Chromium already
  implements it.
- **Reusing the tool media path.** Rejected: the tool path returns
  metadata only and is model-facing; it must not become a renderer
  transport.

## Consequences

- A new privileged Electron scheme and token store become part of
  the security boundary; path confinement, range handling, token
  expiry, and generation invalidation need dedicated tests.
- The service and Main validate independently. The duplication is
  deliberate defense in depth: the service prevents locating
  anything outside its account's video cache, and Main prevents a
  malformed service response from becoming a filesystem read.
- Tokens are bearer secrets. They are unguessable, short-lived, and
  never leave the renderer DOM; a leaked URL is limited to one
  validated cached MP4 until expiry or reconnect.
- Playback fails when a token expires, when the connection is
  replaced, when the live service exits, or when the cached file
  changes; the row falls back to the stable error/Retry path. No
  token refresh is added in this slice.
- Only cached MP4 is supported. No poster/thumbnail, no transcoding,
  no network fetch, and no real-account playback E2E without an
  authorized cached video.
