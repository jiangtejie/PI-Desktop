# Private-Domain Shell and Conversations (P1-B) Design

- Status: Proposed for implementation
- Date: 2026-12-05
- Product line: standalone WeChat private-domain assistant (thin fork of PI-Desktop)
- Base: PI-Desktop `0.25.0-beta.2`, main `224b463ff` (host protocol v11, storage schema v36)
- Product P0 spec: [04-wechat-private-domain-assistant.md](../../../spec/01-product/04-wechat-private-domain-assistant.md)
- P1-A data path: [05-wechat-assistant-p1a-data-path.md](../../../spec/01-product/05-wechat-assistant-p1a-data-path.md)
- Relevant ADRs: [0348](../../../adr/0348-wechat-data-service-ownership.md), [0349](../../../adr/0349-host-owned-wechat-tool-provider.md)

## 1. Summary

P1-B turns the existing PI-Desktop renderer into the first native product
surface of the private-domain assistant:

- the app opens on Conversations, not the generic task composer;
- the primary IA is Conversations / Monitor / Customers / Data, with
  Settings in the footer and existing PI destinations under a secondary
  "More" surface;
- a selected WeChat conversation renders its read-only messages;
- a right-hand Assistant panel reuses the existing PI agent and tools;
- first-run connection setup happens inside Conversations;
- images, voice, and cached video are viewable.

P1-B does not add a second AI SDK, a second permission model, WeChat
writes, sending, or a new persistence owner. It extends the existing
renderer shell and uses the P1-A typed data channels and host-owned
tools.

## 2. Product decisions

| Decision | Choice |
|---|---|
| Scope | Complete Conversations, including a right Assistant panel and media |
| Brand | `私域助手`; English fallback `Private-Domain Assistant` |
| Primary IA | Conversations / Monitor / Customers / Data / Settings |
| Placeholders | Monitor, Customers, and Data ship explicit read-only/not-yet-available empty states |
| Assistant placement | Right-side panel, collapsible |
| Assistant context | Current WeChat `sessionId`/title only; message bodies are read on demand through host-owned tools |
| Media | Images and voice in the core slice; cached MP4 video in the video slice |
| Existing PI destinations | Moved under a secondary "More" surface, not deleted from the runtime |
| Onboarding | In-Conversations connection flow; no separate first-run modal |

The internal Electron app identity, updater feed, and installer identity
stay unchanged in P1-B. They are rebranded in the productization phase.

## 3. Goals and non-goals

### Goals

- Make the first screen unmistakably the private-domain assistant.
- Let a connected user browse WeChat conversations and read messages
  without touching the generic PI home.
- Let the user ask the existing PI assistant about the selected WeChat
  conversation without automatically copying message bodies into prompts.
- Provide a clear, recoverable first-run connection flow.
- Keep WeChat data read-only and keep all key material outside the
  renderer.
- Preserve the existing AI/runtime, sessions, tools, approvals, i18n,
  settings, and packaging behavior.

### Non-goals

- Sending messages, UI automation, hooks, or writes to WeChat.
- Monitor/Customers business logic, customer notes, issue extraction, or
  analytics.
- Search, contacts, FTS, Moments, or scheduled exports in P1-B.
- A second project/worktree/coding IA.
- Rebranding the installer/update feed in P1-B.

## 4. Architecture

### 4.1 Shell strategy

Extend the existing `AppShell` instead of introducing a second product
shell.

```text
PrivateDomainNav (new primary rail)
  Conversations  -> ConversationsSurface
  Monitor        -> PlaceholderSurface
  Customers      -> PlaceholderSurface
  Data           -> PlaceholderSurface
  More           -> existing PI destinations
  Settings       -> existing Settings dialog (footer)

ConversationsSurface
  ConversationList | MessageThread | AssistantPanel
  Onboarding (when not connected)

AssistantPanel
  existing PI SessionPane + Composer
  one PI assistant session per WeChat conversation
```

The existing `AppShell`, `Sidebar`, `ChatSurface`, `SessionPane`,
Settings dialog, and shared UI primitives remain the underlying
implementation. The product rail is a thin navigation layer; it does not
own conversation data.

### 4.2 Page state

Add `conversations`, `monitor`, `customers`, and `data` to the renderer
page union. The bootstrap default becomes `conversations`.

- `navStack`/`navBack` continue to work for the new pages.
- Existing `chat`, `scheduled`, `plugins`, and `pluginView` destinations
  remain available through More.
- Settings remains the existing modal and footer entry; it does not
  become a page.

### 4.3 New renderer modules

```text
features/wechat/
  wechat-data-api.ts             typed sessions/messages/media IPC
  conversations/
    ConversationsSurface.tsx     route-level composition
    ConversationList.tsx         sessions list, loading/empty/error
    ConversationThread.tsx       selected session messages
    WechatMessage.tsx            text/media/system message rendering
    AssistantPanel.tsx           PI session + composer shell
    ConversationsOnboarding.tsx  in-surface connection flow
  shell/
    PrivateDomainNav.tsx         primary rail
    MoreSurface.tsx              existing PI destinations
  placeholders/
    MonitorPlaceholder.tsx
    CustomersPlaceholder.tsx
    DataPlaceholder.tsx
```

All new components use `components/ui.tsx` and
`features/settings/primitives.tsx`; no inline reimplementation of
buttons, badges, cards, tabs, or toggles. The WeChat conversation → PI
session map lives in `src/lib/wechat-assistant-sessions.ts`, outside the
feature folder, because the shared New Task empty-slot rule reads it to
reserve those sessions from reuse.

### 4.4 Data boundary

Renderer calls a new `wechat-data-api.ts` wrapper for the retained typed
channels:

```text
wechatSessionsList -> { sessions, coverage, nextCursor }
wechatMessagesList -> { messages, coverage, nextCursor }
wechatMediaGet    -> image/voice full result, or video stream descriptor
```

The wrapper uses the existing typed IPC bridge and stable WeChat error
codes. Conversation list/thread state lives in page-local hooks/services,
not in the central Zustand store. The store is only touched where
existing PI session state is genuinely needed.

The renderer never receives key material, a filesystem path, or a raw
WeChat database row.

## 5. Navigation and branding

### 5.1 Primary rail

The rail contains, in order:

1. Conversations
2. Monitor
3. Customers
4. Data

Settings stays in the footer. The brand button opens Conversations.

The existing `Sidebar` session/project tree is not the primary rail. It
is reused only inside the More surface for existing PI destinations.

### 5.2 More surface

More opens the existing PI capabilities in a secondary workspace:

- Assistant history / full chat
- Scheduled tasks
- Plugin marketplace and plugin views
- Projects/worktrees

The More surface is visually secondary: a back-to-Conversations action
and the existing PI sidebar are visible only there. It is not a hidden
coding mode in the primary IA.

### 5.3 Branding

- `私域助手` in zh-CN/zh-TW, `Private-Domain Assistant` elsewhere.
- Sidebar brand, window title, startup/splash, empty states, and the
  product rail use the resolved brand.
- The package name, app ID, updater feed, and installer identity remain
  unchanged until productization. This avoids invalidating existing
  installs and update channels.

## 6. Conversations workbench

### 6.1 Onboarding

When the connection status is unconfigured:

- show a branded welcome panel inside Conversations;
- reuse `wechat-connection-flow` for choose root, optional local key
  acquisition, key-ring import, image-key import, consent, and connect;
- show provider/coverage metadata only;
- on success, transition to the conversation list without a page
  reload;
- on failure, keep the stable error code and retry actions in place.

The Settings → WeChat page remains available for reconnect, replacement,
and diagnostics.

### 6.2 Conversation list

- Load `wechatSessionsList` with a bounded limit.
- Show title, kind, unread count, and last-message time.
- Keep the service's last-activity order and show the conversation kind
  as a badge on each row, not as section headings.
- Loading, empty, partial-coverage, and error states are explicit.
- Selecting a conversation loads `wechatMessagesList` for that session.
- The list is local to the page; switching away does not require a
  global store.

### 6.3 Message thread

- Render text and system rows; media kinds render their text first.
  Image and voice rows preview per §8.1, video rows play through §8.2,
  and file rows keep the pending placeholder.
- Keep message content read-only; no composer into WeChat.
- The thread opens on a bounded latest-message page of 100 and can
  grow that same latest window to 500 in 100-message steps through an
  explicit "Load older messages" action, which retains the rows and the
  reading position and isolates an older-read failure on its own Retry
  notice. Session switches and full loads reset the window to 100, and
  the typed `messages.list` cap is 500 while the model-facing
  `wechat_get_messages` tool keeps its 50-message cap. The vendored
  reader still exposes only a latest-N query, so messages beyond 500,
  true multi-database cursor paging, and jump-to-message follow in a
  later slice with a service-level contract of their own.
- Show coverage/partial-key banners without exposing keys.
- Media rows call `wechatMediaGet` only after their message list has
  populated the service's media descriptors.

## 7. Assistant panel

The right panel reuses the existing PI session surface and agent tools.
It does not introduce a second agent loop.

- The panel starts collapsed after app launch. Within the running app,
  its expanded state is remembered in renderer memory per connection
  identity, so navigating to another product page and back keeps it
  open; the state is never written to storage and never restored at
  boot, so no assistant session is activated unasked. Opening it on a
  selected WeChat conversation ensures one dedicated PI assistant
  session, created lazily and titled `Assistant · <WeChat title>`
  (localized in zh-CN and zh-TW).
- The mapping from WeChat conversation to PI session is stored in
  renderer localStorage keyed by connection identity (consent time and
  key-ring version) plus WeChat session id; it never uses a filesystem
  path or account root. It is not domain data and can be rebuilt: a
  blocked or corrupt store degrades to a fresh session.
- Activation is in-place through the store's `inPlace` selection option:
  the Conversations page stays mounted and navigation history does not
  change, so the panel's transcript is the existing `SessionPane` with
  its streaming, asks, permissions, and approvals.
- The prompt context is a fixed English model-instruction line naming
  only the WeChat session id and title, prepended to the conversation's
  first user message. Later turns do not repeat it, and no message
  bodies are copied into the prompt automatically.
- A visible context card identifies the current WeChat conversation with
  its title.
- A minimal panel composer sends prompts into the mapped session and
  stops its running turn. Attachments, model controls, and the full
  composer remain on the Chat page under More → Assistant.
- The model reads message bodies with `wechat_get_messages` (and
  `wechat_list_sessions` / `wechat_get_media`) through the existing
  host-owned tool path. The tool read budget, media risk, approvals, and
  redaction rules still apply.
- The panel can collapse; the mapped session stays active and stays
  mapped to its conversation.
- Opening the full Assistant history from More uses the same PI
  sessions, not a parallel chat runtime.
- A first-class context-message API — carrying the conversation context
  without a prompt-prefix convention — remains future work.

## 8. Media

### 8.1 Images and voice

Shipped in P1-B-4; click-to-enlarge added 2026-12-06.

- Image rows read the existing `media.get` full image result and render
  a bounded preview: the service owns an 8 MB decoded cap, the row caps
  the image at 320×240 CSS pixels, and the `<img>` is lazy-decoded with
  a sender `alt`.
- The thumbnail is a keyboard-reachable button that opens a native modal
  lightbox with the same bounded data URL at up to the viewport size.
  Escape, the close button, or a click on the surrounding dark area
  dismisses it, and focus returns to the thumbnail. The lightbox issues
  no additional media read.
- Voice rows render the service's decoded WAV in a native-controls
  `<audio>` player labelled by sender; the service owns a 10 MB delivery
  cap.
- Media loading is per row: a row arms its single read only when it
  enters a 200 px preload margin (immediately when
  `IntersectionObserver` is unavailable), so a bounded 100-message page
  never decodes every image at once and the list is never blocked.
- At most four media reads run concurrently: rows submit their read to a
  shared bounded FIFO queue, so a burst of newly visible rows cannot
  flood the data service. A row that unmounts while its read is still
  queued never issues a host read.
- A loaded row keeps its bounded data URL until it unmounts, so scrolling
  back to an already loaded row renders without another read. Releasing
  off-screen payloads or a thumbnail-tier preview remains a follow-up.
- Cancellation is UI-level. Unmounting a row (message page or session
  change) disposes its controller, so a late answer is ignored; the
  in-flight service request is not aborted.
- A failed, oversized, or non-renderable read keeps the message text and
  shows the stable WeChat error code with the shared Retry copy; a ready
  payload whose kind or MIME cannot render on its row falls back with
  `WECHAT_MEDIA_UNSUPPORTED`, and a failed row never sets `src`.
- Host errors that do not carry a `WECHAT_*` code are normalized to
  `WECHAT_MEDIA_UNAVAILABLE`, so a row never renders an unmapped code.
- File rows keep the pending placeholder; video rows use the cached
  streaming path in §8.2.
- The renderer never receives image keys, database keys, or filesystem
  paths; image and voice rows only ever receive the service's bounded
  data URL.

### 8.2 Video transport

Shipped in P1-B-5 ([ADR 0350](../../../adr/0350-wechat-host-owned-video-streaming.md)).

Video is not a data URL. `media.get` stays image/voice only; a video row
reads the separate `media.video` method:

1. The data service locates the cached MP4 for the message's media hint
   and returns only a bounded descriptor
   `{kind:"video", accountRoot, relativePath, mime:"video/mp4", bytes,
   mtimeMs}`: a regular `.mp4` under `<accountRoot>/msg/video`, at most
   512 MiB, with no file bytes, keys, or absolute file path; the account
   root stays host-side and is consumed by Main only.
2. Main re-validates the descriptor against the connected root: the
   account root must be the configured `dataRoot` (or its parent when
   `dataRoot` is `db_storage`), the relative path must be a plain
   `msg/video/**.mp4` path, the file must resolve through `realpath`
   inside `realpath(accountRoot/msg/video)` (a symlink guard), and it
   must be a regular file whose size and mtime match the descriptor.
   Main mints a 32-hex token with a 30-minute expiry, keeps at most 64
   entries (FIFO prune), and binds each entry to the service supervisor
   generation.
3. The renderer receives only `{kind:"video", url, mime, bytes,
   expiresAt}`; the URL is `pi-wechat-media://<token>`.
4. The scheme is registered before app ready with `standard`, `secure`,
   and `stream` privileges (no CORS/fetch) and its handler is installed
   after ready. It answers GET/HEAD only, streams single ranges
   (`200`/`206`, with an explicit `416` for an unsatisfiable numeric
   range), sends `no-store`/`nosniff`, reopens and re-stats the file per
   request, and never returns a path or token in a response. CSP
   `media-src` adds only `pi-wechat-media:`.
5. Tokens are cleared on every connect completion and on disconnect, and
   invalidated when the live service exits or a candidate is promoted
   (the supervisor generation advances); the renderer never receives a
   filesystem path.

The video row accepts a source only when it matches
`^pi-wechat-media://[0-9a-f]{32}$`, arms its single read per visible row
through the shared bounded media queue like image/voice rows, and never
autoplays (`preload="metadata"`, native controls). A player error, an
expired token, or a replaced connection shows the stable
`WECHAT_MEDIA_UNAVAILABLE` frame with the shared Retry, which re-reads
`media.video` and re-mints the token; a ready payload that is not a
renderable token URL falls back with `WECHAT_MEDIA_UNSUPPORTED`. A video
message without a media id keeps the pending placeholder.

If no cached MP4 exists, the row shows `WECHAT_MEDIA_UNAVAILABLE` with
the read-only fallback. Transcoding wxgf, network fetching, poster
frames, and token refresh are out of scope; an expired token or a
connection change falls back to Retry instead.

The streaming protocol is a new media/security boundary, recorded in
ADR 0350.

## 9. Privacy and security

- WeChat data remains read-only; no send, hook, injection, or UI
  automation.
- Conversation bodies stay in the service/page; only the current
  session id/title enters the Assistant context.
- The Assistant gets message bodies only through host-owned tools and
  their existing budgets/risk levels.
- Media tokens are random, scoped, short-lived, and Main-owned.
- Logs and errors contain no key material, message bodies, or full
  filesystem paths.
- The renderer never receives image keys, database keys, or raw account
  filesystem paths.

## 10. Testing and acceptance

- Renderer component tests: product rail order, onboarding states,
  conversation empty/loading/error/partial states, message rendering,
  Assistant context, placeholders, and i18n copy in nine locales.
- Data API contract tests: sessions/messages/media wrappers and stable
  error mapping.
- Assistant tests: one mapping per WeChat session, no automatic message
  body injection, tool-driven context uses the selected session id.
- Media tests: image/voice loading, ready, and fallback frames,
  visibility arming, and stale-result disposal after unmount; video
  token validation, path traversal rejection, range/size policy, and
  disconnect invalidation.
- User-path test: unconfigured Conversations -> connect -> list ->
  select -> messages -> Assistant prompt -> media fallback.
- No full `verify:ui:*` run unless explicitly requested; targeted
  Electron checks are for cross-process media/protocol risk.

## 11. Delivery phases

| Phase | Deliverable | Acceptance |
|---|---|---|
| P1-B-1 | Product rail, page union, brand, placeholders, Conversations onboarding | App opens on Conversations; unconfigured flow connects; primary IA and branding are correct |
| P1-B-2 | Conversation list + latest bounded text page (older-page loading follows) | Configured Conversations renders sessions/messages with explicit states |
| P1-B-3 | Assistant right panel | Selected context maps to a PI session; no automatic message bodies; tools work |
| P1-B-4 | Images and voice | Image preview and WAV playback with fallbacks |
| P1-B-5 | Cached video streaming (complete) | ADR + `pi-wechat-media` protocol + token/path/security tests |

P1-B-5 is part of P1-B scope but is independently validated because it
adds a new Electron protocol and a data-service method.

## 12. Risks and follow-ups

- The existing `Sidebar.tsx` and `AppShell.tsx` are architectural
  hotspots; new code must live in focused product-shell components, not
  grow those files.
- Per-conversation assistant sessions can create many PI sessions; the
  session map is UI-local and can be reset. A future revision may add a
  first-class context message API.
- Video playback depends on cached MP4 files and the streaming ADR.
- Monitor/Customers/Data empty states are intentional; no synthetic
  business data.
- The generic PI More surface must not become a second primary IA.

## 13. Change log

- 2026-12-05: Initial P1-B design after product decisions on full
  Conversations, right Assistant panel, five-column IA, local
  onboarding, media, and secondary More surface.
- 2026-12-05: P1-B-2 alignment. Phase table, 6.2, and 6.3 now describe
  the shipped latest-bounded text slice: last-activity order with the
  kind as a badge, and no older-message loading or scroll preservation
  yet. Older-page loading and scroll preservation follow in a later
  slice; media playback stays in P1-B-4/P1-B-5.
- 2026-12-05: P1-B-3 alignment. Section 7 now records the shipped
  assistant panel: the mapping key is connection identity plus WeChat
  session id (no account root path), activation is in-place, the panel
  starts collapsed with a minimal composer while the full composer
  stays on Chat, and the prompt context is a fixed English id/title
  line prepended to the first user message. The first-class
  context-message API is still future work.
- 2026-12-05: P1-B-3 review alignment. The conversation → session map
  moved to `src/lib/wechat-assistant-sessions.ts` so the shared New
  Task empty-slot rule can reserve mapped assistant sessions before
  their first prompt. The panel reports its failure state with Retry
  unless the ensured session became the active one, a mapped session
  archived before the panel mounts is replaced by a fresh one, and
  in-place activation keeps an open Settings dialog. The expanded
  panel and its collapse toggle are linked by `id` / `aria-controls`.
- 2026-12-05: P1-B-4 alignment. Section 8.1 now describes the shipped
  per-row visibility arming, bounded image preview, accessible WAV
  player, UI-level late-result cancellation, and unavailable/oversized
  fallbacks. Video and file rows stay placeholders; video streaming
  remains P1-B-5.
- 2026-12-05: P1-B-4 review alignment. Section 8.1 records the shared
  four-read FIFO queue, the queued-unmount skip (no host read), the
  retained bounded data URL per loaded row, the kind/MIME renderability
  fallback, and the non-WeChat error normalization. Releasing
  off-screen payloads and a thumbnail tier remain follow-ups.
- 2026-12-05: P1-B-5 alignment. Section 8.2 now describes the shipped
  host-owned video transport: the `media.video` descriptor, Main's
  re-validation and 30-minute generation-bound tokens, the
  `pi-wechat-media` stream with single ranges and no path in responses,
  and the renderer token-URL/arming/fallback behavior. The phase table
  marks P1-B-5 complete; no real-account playback E2E has run, and
  transcoding, network fetching, posters, and token refresh stay out of
  scope.
- 2026-12-06: Message-paging alignment. Section 6.3 now records the
  shipped bounded window growth: the thread grows its latest window
  from 100 to 500 in 100-message steps with retained rows and reading
  position, an isolated older-read failure with Retry, and a reset on
  session switch or full load. Cursor paging beyond 500 and
  jump-to-message remain later work.
