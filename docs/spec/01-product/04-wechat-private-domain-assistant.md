# 04. WeChat Private-Domain Assistant (P0 Specification)

- Status: Draft for approval
- Date: 2026-12-04
- Product line: standalone WeChat private-domain assistant, delivered as a thin fork of PI-Desktop
- Base: PI-Desktop `0.25.0-beta.2` (host protocol v11, storage schema v36)
- Source domain project: `syd` (`wechat-cs-desktop`), a separate local-first WeChat operations assistant
- Scope: P0 decisions, product UX and architecture boundaries, data-service contract draft, spike checklist. This document does not implement production code.

> This is a fork product specification. It is not part of the upstream
> PI-Desktop baseline and does not change the frozen decisions in
> [00-baseline.md](../00-baseline.md). Any conflict with the frozen process,
> data-ownership, or security model is resolved by an ADR before code lands.
>
> Positioning update (2026-12-08): for the team-console product line, the
> target users, navigation, and the sending/automation non-goals of this
> document are superseded by
> [06-wechat-team-console.md](06-wechat-team-console.md). The data-path and
> security decisions here still apply unless 06 says otherwise.

## 1. Decision summary

1. The product is a **native thin fork**. The first screen, primary
   navigation, onboarding, settings, and branding present a WeChat
   private-domain assistant. A plugin page inside PI-Desktop does not
   satisfy this requirement.
2. **AI remains PI-Desktop's agent stack**: `pi-ai` / `pi-agent-core`,
   provider and model settings, sessions, tools, permissions, approvals,
   notifications, and context compaction. No second AI SDK, provider
   store, or agent loop is introduced.
3. **WeChat data is provided by one dedicated WeChat Data Service**. It
   owns WeChat database discovery, key handling, decryption, read-only
   access, parsing, media decode, full-text indexing, and its local
   metadata/index database. It exposes one typed contract to the native
   UI and to the agent tool layer.
4. **P0 is read-only.** Sending, issue workflows, reply suggestions, and
   other AI business features are later phases built on PI capabilities.
5. **Core data and primary UI are not delivered as a plugin.** The plugin
   system remains available for optional extensions only.

## 2. Goals

- First-run experience: connect a local WeChat account, see conversations
  and messages, and ask the built-in assistant about them.
- Native product identity: sidebar, home, settings, empty states,
  onboarding, installer, and app metadata all present the private-domain
  product.
- Reuse PI's AI/runtime: one agent, one provider system, one
  permission/approval model.
- Deterministic data foundation: text, images, video, voice, emoji,
  files, quotes, transfers, and system messages parse and render
  consistently; history is searchable.
- Clear security boundary: user-consented WeChat data access, read-only
  in P0, redacted logs, and no background network egress to
  non-configured providers.

## 3. Non-goals (P0)

- Sending messages, UI Automation injection, or reply automation.
- Issue extraction/settlement engine, team workflows, KPI, or dashboards.
- Feishu notifications, exports, or a Moments UI. A read-only Moments
  query may arrive in P1 as a data method.
- Marketplace distribution of the WeChat data service.
- WeChat capabilities on macOS or Linux. The shell may build, but WeChat
  features are Windows-gated.
- Migration of existing `syd` user data. Default is a fresh store; an
  import path is an open question.

## 4. Target UX and IA

### 4.1 First screen

The app opens to the **Conversations** workbench, not a generic task
composer:

- Left: conversation list (groups, direct chats, official accounts) with
  pending and unread signals.
- Center: message panel for the selected conversation.
- Right: assistant panel (reply context, ask assistant), or a docked
  assistant overlay.
- The assistant uses the existing PI agent surface; no new chat runtime.

### 4.2 Primary navigation

`Conversations / Monitor / Customers / Data / Settings`

| Destination | P0/P1 behavior |
|---|---|
| Conversations | WeChat conversations, message panel, assistant |
| Monitor | Issue/triage surface; an explicit empty state until the business layer exists |
| Customers | Read-only customer profile, notes, and history projection |
| Data | Export and archive surface; placeholder in P0 |
| Settings | WeChat / Agent / Sending / General / Logs; Sending disabled or hidden in P0 |

A global assistant overlay opens the PI agent as "Assistant". Its
history, approvals, and tools remain PI-owned.

### 4.3 Keep and prune

Keep:

- PI agent runtime, provider/model settings, sessions, streaming
  transcript, tool permissions, and approvals.
- Notifications, scheduled tasks, auto-update, and packaging.
- The i18n framework, design tokens, and shared renderer primitives.
- The plugin system internally, without a marketplace entry in the
  product IA.

Prune from the product IA:

- Projects, worktrees, code review, file manager, and the browser/work
  panel unless the WeChat workflow uses them.
- Coding onboarding, the "new task" home, and coding tool suggestions.
- Plugin market and plugin sidebar entries. The update feed stays on
  PI's fixed feed until the fork rebrands it.

Do not maintain two product IAs. Pruned surfaces are removed from the
product build once the new IA is stable; the fork does not ship a hidden
coding mode.

### 4.4 Smart issues (L1, read-only loop)

The product ships an opt-in, read-only issue loop for a user-curated
watchlist. It tells the operator what needs action without ever
writing to WeChat or sending a message:

- **Watchlist.** Nothing is analysed by default. The operator watches
  or unwatches a conversation from the thread head (Watch this
  conversation / Stop watching) or from the issues panel's empty
  state, and only watched conversations are polled. Manual "Analyse
  now" covers a one-off read of the open conversation.
- **Extraction.** Every 60 s the Main-owned engine reads messages
  strictly newer than the stored watermark (a 5-minute overlap re-read
  deduped by message id) and extracts actionable issues through the
  operator's configured provider, with a deterministic keyword
  fallback when the model fails. Each tick analyses at most three
  watched conversations in a cursor-based round-robin — the first pass
  starts from the least recently analysed conversation, and later ticks
  continue after the last visited session — so every watched
  conversation is visited within ceil(N/3) ticks. A rule-only
  settlement pass runs every 2 minutes and never calls a model.
- **State machine.** Issues start `open` (a weak rule-only hit carries
  a doubt flag that needs confirmation) and move to `done` (operator,
  or rule-based auto-close after 72 h of customer silence following a
  reply), `stalled` (anchor older than 14 days with no reply), or
  `archived` (dismissed; not shown in the panel tabs). Reopening
  returns an issue to `open` and counts the reopen once.
- **Evidence.** Every issue keeps bounded evidence anchored to the
  message that raised it, with sender and snippet, so the detail view
  can jump to the original message through the existing focus path.
- **No sending, no UIA, no WeChat writes.** The loop only reads WeChat
  data and writes its own host-owned issue state; the WeChat data
  service contract grows by one read.
- **Off by default.** The global switch lives in Settings → WeChat →
  Smart issues; while off the engine makes zero model calls, the panel
  points at that section, and a manual analysis fails closed
  (`WECHAT_UNSUPPORTED`).

## 5. Architecture

```text
Native Renderer (private-domain shell)
  |-- Conversations / Monitor / Customers / Data / Settings
  |-- Assistant (existing PI chat/agent UI)
  `-- Approvals / notifications
        |
        | typed preload IPC (`pi-desktop/wechat/*`)
Electron Main (thin orchestrator and supervision)
  |-- Rust host-core (PI app data, permissions, audit, secrets)
  |-- Node pi agent sidecar (AI, unchanged)
  `-- WeChat Data Service (Node utilityProcess)
        |-- WeChat DB discovery, decryption, read-only access
        |-- message / contact / media parsing
        |-- FTS index and media cache
        `-- `wechat.db` (service-owned metadata and index)
```

Ownership:

| Component | Owns | Must not own |
|---|---|---|
| Renderer | UI, view state, assistant surface | DB, files, WeChat access |
| Electron Main | Windows, supervision, IPC routing | WeChat parsing, AI loop, host DB |
| Rust host-core | PI app DB, permissions, audit, secrets | WeChat content |
| Node pi sidecar | Agent loop, providers, tools | WeChat DB/files, final permission |
| WeChat Data Service | WeChat read-only access, parsing, media, `wechat.db`, FTS | PI sessions/settings, AI, sending |

The frozen process model is described in
[01-architecture.md](../02-architecture/01-architecture.md) and
[07-process-model.md](../03-runtime/07-process-model.md). This fork adds
one supervised utility process and one service-owned database. That is a
data-ownership change and requires ADR-0002 before implementation.

### 5.1 Why the data service is not a plugin

- The native UI needs a first-class typed data API. Plugin views are
  isolated HTML, and plugin calls are not a host data API.
- The data service feeds both native pages and agent tools through one
  contract.
- A plugin's private path is namespacing, not an OS sandbox. A
  first-class service has explicit supervision and permission
  boundaries.
- The plugin system remains the optional extension surface, not the
  core data path.

### 5.2 Agent tool exposure

- Read-only tools are exposed to the PI agent through a host-owned
  `wechat` tool provider: `wechat_list_sessions`,
  `wechat_get_messages`, `wechat_search_messages`, `wechat_get_media`,
  `wechat_list_contacts`, and optional `wechat_query_moments`.
- Risk is `low` for list/search/read and `medium` for media reads.
  Plan/Goal safe actions are declared only for read-only actions.
- The provider dispatches to the data service through Main. Host-core
  remains the policy and approval authority.
- The exact provider wiring is an ADR output of P0/P1; it must not create
  a second permission or persistence implementation.

## 6. WeChat Data Service contract (draft)

### 6.1 Package and process

- Service package: `packages/wechat-data`.
- Shared contracts: `packages/shared/src/wechat/` with exported types,
  RPC schemas, and error codes.
- Runtime: Electron `utilityProcess`, so native modules can be built for
  the Electron ABI. Main supervises it with restart backoff and a
  process-generation fence, following the existing sidecar supervision
  model.
- Transport: typed request/response over `MessagePort` or NDJSON
  JSON-RPC. The renderer never talks to the service directly.
- Persistence: a service-owned `wechat.db` for metadata, contact cache,
  FTS, and media index, plus a media cache under the service data
  directory. WeChat databases are opened read-only; P0 never writes to
  them.

### 6.2 RPC surface (draft)

```ts
wechat.health(): Promise<WechatHealth>
wechat.accounts.discover(): Promise<WechatAccountCandidate[]>
wechat.keys.import(input: WechatKeyImport): Promise<WechatKeyStatus>
wechat.keys.verify(input: { accountId: string }): Promise<WechatKeyStatus>
wechat.connect(input: { accountId: string }): Promise<WechatConnection>
wechat.disconnect(): Promise<void>
wechat.sessions.list(input: WechatPageQuery): Promise<WechatSessionPage>
wechat.messages.list(input: WechatMessageQuery): Promise<WechatMessagePage>
wechat.messages.watch(input: { sessionId?: string }): AsyncIterable<WechatMessageEvent>
wechat.contacts.list(input: WechatContactQuery): Promise<WechatContactPage>
wechat.media.get(input: WechatMediaQuery): Promise<WechatMediaResult>
wechat.search(input: WechatSearchQuery): Promise<WechatSearchPage>
wechat.moments.list(input: WechatPageQuery): Promise<WechatMomentPage> // optional P1
```

Error codes: `WECHAT_NOT_CONNECTED`, `WECHAT_KEY_INVALID`,
`WECHAT_DB_UNSUPPORTED`, `WECHAT_DB_BUSY`, `WECHAT_MEDIA_UNAVAILABLE`,
`WECHAT_INDEX_NOT_READY`, `WECHAT_PERMISSION_DENIED`.

Renderer channels use the existing IPC convention:
`pi-desktop/wechat/<action>`. Main maps each channel to the service RPC
and returns the common `Result<T>` envelope.

## 7. Security and privacy

- Explicit opt-in: the user selects the WeChat data directory. The
  service receives only that scope.
- Read-only P0: no writes to WeChat databases or media caches.
- Key material lives in the host secrets adapter. The current backend
  is `file_fallback`, so P1-A must surface the risk in Settings; an OS
  keychain backend is a follow-up. Key material is never returned to
  the renderer or written to logs.
- No telemetry. Logs are redacted, and message bodies are not logged.
- AI egress happens only through the user's configured PI provider. The
  data service never calls an LLM.
- WeChat features are Windows-gated. Non-Windows builds show an explicit
  unsupported state, not a silent failure.
- If sending is added later: host-core approval, audit, and rate limits;
  never a direct renderer-to-UIA path.

## 8. P0 spike checklist

Detailed execution checklist:
[P0 spike checklist](../../project/wechat-private-domain-assistant-p0-spike.md).

1. Thin fork builds and runs on Electron 43 with the new IA shell stub.
2. The utility-process data service loads `better-sqlite3-multiple-ciphers`
   built for Electron 43's ABI. Document a fallback if packaging fails.
3. Open a real WeChat database, decrypt one shard, and read sessions and
   messages. Verify multi-shard behavior on a test account.
4. Parse one text, one image, and one voice message. Render a thumbnail
   and play one voice sample in the native renderer.
5. End-to-end: `pi-desktop/wechat/sessions.list` -> Main -> service ->
   renderer.
6. End-to-end: the PI agent calls one read-only `wechat_*` tool and
   returns a result.
7. Measure large-database latency for session list, message page, and
   search; record memory and startup impact.
8. Verify consent and path scope: the service opens only the
   user-selected directory, and logs contain no message bodies or keys.
9. Package the service and native module in the fork installer.

Exit: a spike report with go/no-go and a documented fallback for any
failed item.

## 9. P0 deliverables and acceptance

Deliverables:

- This specification, approved.
- IA wireframe and keep/prune inventory.
- Data-service contract draft refined after the spike.
- Five ADR drafts:
  1. Thin-fork product boundary and upstream sync policy.
  2. WeChat Data Service ownership and process model ([ADR 0348](../../adr/0348-wechat-data-service-ownership.md)).
  3. Native UI identity and primary IA.
  4. AI reuse and `wechat_*` tool-provider boundary.
  5. Windows-only capability gating and release scope.
- Spike report with measurements.

Acceptance:

- All spike items pass or have a documented fallback.
- No production code outside the spike branch.
- P1 can be planned without unresolved architecture questions.

## 10. Later phases (outline)

| Phase | Scope |
|---|---|
| P1-A | Host-owned assistant data path: read-only WeChat tools, connection consent/secrets, bounded media results ([design](05-wechat-assistant-p1a-data-path.md)) |
| P1-B | Native shell, IA, branding, onboarding, Conversations surface |
| P2 | Data service foundation: connect, read, parse, media, FTS, agent tools |
| P3 | Native data pages: conversations, message rendering, media preview, search |
| P4 | Productization: installer, signing, updates, permissions, beta |
| Later | AI business layer (issues, suggestions) on PI skills/tools; sending as an approved high-risk tool |

## 11. Reuse inventory (from `syd`)

Reuse:

- WeChat database discovery, decryption, key handling, multi-shard
  reads, and WAL watch.
- Message, contact, and group parsing; media decode (image `.dat`,
  video cache, SILK voice, emoji); image tier selection.
- FTS and search text rules.
- Display logic for message types, virtual lists, and media previews,
  adapted to the PI theme and IA.
- Issue similarity, reply attribution, and text filters when the
  business layer is added.

Do not reuse:

- The Electron main-process service layout.
- The AI SDK, agent loop, or workbench.
- `cs:*` IPC and `window.api.cs`.
- The hand-written CSS shell and four-page app shell.
- Any second model, key, or session store.

## 12. Open questions

1. Product name and brand. Working title: WeChat Private-Domain Assistant.
2. Whether existing `syd` users need a `cs.db` migration in P1. Default
   is a fresh store.
3. Whether P1 ships Monitor and Customers as placeholders or only
   Conversations and Settings.
4. Supported Windows versions and WeChat client versions, plus the
   response policy for WeChat upgrades.
5. Whether macOS and Linux shell builds ship at all.
6. LGPL-3.0-or-later distribution and relinking obligations for the fork
   (see [LICENSE](https://github.com/vastsa/PI-Desktop/blob/main/LICENSE)).
7. Long-term home for issue and reply business logic: PI skills/tools or
   a later domain module.

## 13. Change log

- 2026-12-04: Initial P0 specification.
- 2026-12-05: P1-B-1 shell slice implemented. The app boots on a
  branded Conversations page in a native private-domain shell:
  five-column IA (Conversations / Monitor / Customers / Data, Settings
  in the footer), `私域助手` / `Private-Domain Assistant` branding,
  explicit not-yet-available placeholder surfaces, and in-Conversations
  connection onboarding. Existing PI destinations (Assistant, Scheduled,
  Plugins) stay reachable under a secondary More surface. This slice
  renders no WeChat conversation content yet: the Conversations
  list/thread, the Assistant panel, image/voice media, and cached video
  remain later P1-B slices.
- 2026-12-05: P1-B-2 conversations slice implemented. A configured
  connection now renders a read-only conversation list (last-activity
  order, kind badge, unread count, last-message time) and the latest
  bounded text/system message page for the selected conversation, with
  explicit loading, empty, partial-coverage, and error states; the
  thread Retry re-reads only the active session, keeping the selection.
  Media kinds stay text plus a pending placeholder. Older-message
  paging, the Assistant panel, image/voice media, cached video,
  search/contacts, and FTS remain later slices. Six non-zh locales
  (de, es, fr, ko, pt-BR, tr) currently carry English copy for the new
  conversation keys; translation is a recorded deferred minor.
- 2026-12-05: P1-B-3 assistant panel implemented. The configured
  Conversations workbench now has a collapsible Assistant panel that
  starts collapsed; its open state is React-local and not persisted.
  A selected WeChat conversation maps to one dedicated PI session
  titled `Assistant · <title>` (localized for zh-CN/zh-TW), recorded
  in renderer localStorage keyed by connection identity and WeChat
  session id. Activating the mapped session is in-place: the
  Conversations page and navigation history do not change, and the
  panel reuses the existing PI transcript, session runtime, tools,
  permissions, and approvals. A minimal panel composer sends prompts
  to that session and can stop its running turn; it follows the global
  Enter-to-send preference (plain Enter inserts a newline when the
  preference is off, Cmd/Ctrl+Enter submits, and Shift+Enter always
  inserts a newline). The prompt context is
  a fixed English line containing only the WeChat session id and
  title, prepended to the conversation's first user message; no
  message bodies enter the prompt, and the model reads bodies with
  `wechat_get_messages`. Collapsing the panel keeps the mapped session
  active, and the full Assistant history under More uses the same PI
  sessions. Media playback, older-message paging, attachments and
  model controls in the panel, and a first-class context-message API
  remain later work. Six non-zh locales also carry English copy for
  the new assistant keys; translation stays a recorded deferred
  minor.
- 2026-12-05: P1-B-3 assistant panel review fixes. Mapped assistant
  sessions are reserved from empty-slot reuse, so New Task never
  adopts a conversation's assistant session before its first prompt,
  and a mapped session archived before the panel mounts is replaced by
  a fresh one. In-place
  activation no longer closes an open Settings dialog. The panel
  reports its failure state with Retry, instead of ready, when the
  ensured session did not become the active one, and a Retry after a
  failed session-list refresh reuses the session already created for
  that conversation. The expanded panel and its collapse toggle are
  linked by `id` / `aria-controls`.
- 2026-12-05: P1-B-4 image and voice slice implemented. Image messages
  render a bounded preview from the existing `media.get` full image
  result (the service owns a decoded cap of 8 MB); voice messages render
  an accessible WAV player with native controls (10 MB service-owned
  delivery cap). Media loads per row only after the row becomes visible
  (200 px preload margin) and never blocks the list; an answer that
  lands after the message page or session changed is ignored. At most
  four media reads run concurrently through a shared bounded FIFO queue,
  and a loaded row keeps its bounded data URL until it unmounts;
  releasing off-screen payloads or a thumbnail-tier preview remains a
  follow-up. Unavailable or oversized media keeps the message text
  plus a stable-code error fallback with Retry and no `src`; a ready
  payload whose kind or MIME cannot render on the row falls back the
  same way with `WECHAT_MEDIA_UNSUPPORTED`. Video and file
  messages keep the pending placeholder; cached video is P1-B-5. No keys
  or filesystem paths reach the renderer, only bounded data URLs. Six
  non-zh locales (de, es, fr, ko, pt-BR, tr) currently carry English copy
  for the new media keys; translation is a recorded deferred minor.
- 2026-12-05: P1-B-5 cached video slice implemented. Video messages play
  a locally cached MP4 through a host-owned token URL; nothing else is
  playable. The data service returns only
  `{kind:"video", accountRoot, relativePath, mime, bytes, mtimeMs}` for a
  regular `.mp4` under `<accountRoot>/msg/video`, at most 512 MiB, with no
  file bytes, keys, or absolute file path; the account root stays
  host-side and is consumed by Main only. Main re-validates the
  descriptor against the
  connected root (account-root match, `msg/video/**.mp4` relative path,
  `realpath` containment with a symlink guard, regular file, matching
  size and mtime) and mints a 32-hex token with a 30-minute expiry, at
  most 64 entries, bound to the service supervisor generation; tokens
  are cleared on connect and disconnect and invalidated when the live
  service exits. The renderer plays `pi-wechat-media://<token>` through
  a privileged stream scheme (`standard`, `secure`, `stream`) whose
  handler answers GET/HEAD only, streams single ranges (`200`/`206`,
  with an explicit `416` for an unsatisfiable numeric range), sends
  `no-store`/`nosniff`, and never puts a filesystem path in a response;
  CSP `media-src` adds only `pi-wechat-media:`. The typed channel
  returns only `{kind, url, mime, bytes, expiresAt}`; the row accepts
  only the 32-hex token URL, arms per visible row through the shared
  four-read media queue, never autoplays, and falls back to a stable
  error code with Retry when playback fails or the token expires. No
  transcoding, network fetch, poster, or token refresh; a missing cache
  reports `WECHAT_MEDIA_UNAVAILABLE`, and no real-account video E2E has
  run. Six non-zh locales (de, es, fr, ko, pt-BR, tr) currently carry
  English copy for the new video keys; translation is a recorded
  deferred minor.
- 2026-12-05: D1 contacts slice implemented. The Customers destination
  now renders a read-only, searchable contact list from the typed
  `pi-desktop/wechat/contacts.list` channel instead of a
  not-yet-available placeholder. The service `contacts.list` method
  applies a trimmed, case-insensitive substring query over display name,
  remark, nickname, alias, and username, returns rows in the reader's
  nickname order, and bounds every page: a 200-row fallback, a requested
  limit clamped to 1..500, and the Customers page always asking for the
  widest 500-row page. Contact database key coverage comes from the
  connection preflight: a missing or invalid contact key is the stable
  `WECHAT_KEY_PARTIAL` / `WECHAT_KEY_INVALID` error, never an empty
  list, and unexpected reader failures keep the existing stable codes.
  The renderer receives only
  `{id, username, displayName, remark?, nickname?, alias?}` summaries —
  no description, avatar URL, database path, key material, or raw row.
  Search is server-side and debounced at 200 ms, and browsing without a
  query is silently capped at that 500-row page; D1 has no pagination,
  so a narrower result comes only from the service-side search. The
  page reuses the Conversations connection flow (loading / connect card
  / ready) through a framework-free contacts controller that runs the
  connect edge first, keeps the previous rows visible while a newer
  query loads and when a read fails (stable code plus Retry), and
  ignores the answers of superseded queries and disposed controllers.
  The configured directory has loading, empty, no-match,
  partial-coverage, and error states, and re-reads after Settings
  closes so a reconnect or account change never leaves stale contacts.
  No contact writes, avatars, contact detail, Moments, model-facing
  contacts tool, or message/session search and FTS exist in this slice;
  those follow as later slices. Six non-zh locales (de, es, fr, ko, pt-BR, tr) currently
  carry English copy for the new customers keys; translation is a
  recorded deferred minor.
- 2026-12-06: Conversations session search implemented. The Conversations
  list header gains a labeled search field; typing is debounced 200 ms
  and issues a service-side session query, while an empty query keeps
  the existing latest-page behavior. The data service `sessions.list`
  accepts an optional `query` that is trimmed and matched
  case-insensitively against the display title or the session id inside
  a bounded 500-session scan; matches keep last-activity order and are
  trimmed to the renderer's 50-result page. A search updates only the
  list: the selected thread and its messages stay unchanged through the
  active-session summary even when the filtered list no longer contains
  that row, and a search never cancels an in-flight message read. A
  non-empty query with no rows shows a dedicated no-match state instead
  of the empty-account state; clearing the field restores the latest
  list, Retry repeats the query the list currently holds, and stale searches
  and loads are generation-guarded so only the newest answer publishes.
  Selecting a row keeps the typed query in place. Message-content/FTS
  search, snippets, jump-to-message, and a model-facing search tool
  remain later work. Six non-zh locales (de, es, fr, ko, pt-BR, tr)
  currently carry English copy for the four new search keys; translation
  is a recorded deferred minor.
- 2026-12-06: Conversations message-body search implemented. The
  Conversations search now merges WeChat FTS message hits into the
  session search. A vendored-reader patch keeps the CLI's display-name
  `sessionId` and adds the raw session id plus the contact display title
  to `searchFtsRowsData` rows, and one typed `messages.search` read
  (`pi-desktop/wechat/messages.search`) serves `{query, limit?}`: the
  query trims, an empty query is an empty success page (the UI does not
  call it), the limit defaults to 20 and clamps to 1..50, and the
  message key must be verified (`WECHAT_KEY_INVALID` /
  `WECHAT_KEY_PARTIAL`). Hits carry the raw session id already used by
  `sessions.list`, the session title, sender, an at-most-200-char
  snippet, and a millisecond timestamp; rows without a raw id are
  dropped, and the FTS tables' oldest-first windows are merged
  newest-first before the limit truncates, so the page keeps the newest
  hits globally. A missing or undecryptable FTS database fails one
  stable, generic `WECHAT_INDEX_NOT_READY` with no path; no LIKE or
  table-scan fallback exists. The renderer runs the session query and
  the message query in parallel under the same list generation, so a
  stale or rejected search publishes neither result type; the message
  search owns its own hit, loading, and error fields, which an empty
  query or a full reload clears, and a message failure clears that
  query's hits without touching the session rows or the list's main
  error. While a query is active, the list renders the session rows
  under a Conversations heading and, when hits, a pending read, or a
  hint exists, a Messages section; a hit shows the session title,
  sender, bounded snippet, and time, and selecting it opens that session
  at its latest thread, not the matched message.
  `WECHAT_INDEX_NOT_READY` renders a muted unavailable note and any
  other message-search code renders its stable copy plus code in the
  same muted note, never the main alert; the no-match body appears only
  when both reads finished empty. No jump-to-message or model-facing
  search tool ships in this slice, and no real-account message search has
  run. Six non-zh locales (de, es, fr,
  ko, pt-BR, tr) currently carry English copy for the five new keys
  (four Conversations section/hint labels and the
  `WECHAT_INDEX_NOT_READY` copy); translation is a recorded deferred
  minor.
- 2026-12-06: Model-facing contacts and message-search tools implemented.
  The host-owned WeChat provider now declares five read-only tools; the
  two product-contract additions are `wechat_list_contacts` (optional
  `query`, matched case-insensitively over display name, remark,
  nickname, alias, and username; optional `limit`, default 20, max 50;
  text payload of `{id, title, remark?}`) and
  `wechat_search_messages` (required `query`; optional `limit`, default
  10, max 20; newest-first FTS hits carrying the raw session id,
  session title, sender, an at-most-200-char snippet, and a
  millisecond timestamp). Both are low risk and Plan/Goal-safe, run on
  the read tool budget, and reuse the same host-core provider, shared
  desktop bridge, Main executor, and data service as the existing
  reads. A missing or undecryptable search index returns the stable
  `WECHAT_INDEX_NOT_READY` (no LIKE or table-scan fallback); both
  payloads are text JSON under the 64 KiB cap with
  `truncated`/`deliveredCount`. No new renderer UI or IPC channel
  ships, media risk and the Plan/Goal media denial are unchanged, and
  no real-account tool execution or model turn has exercised the two
  new tools.
- 2026-12-06: Conversations bounded older-message loading implemented.
  The message thread can grow its latest-message window from 100 to 500
  in 100-message steps through a "Load older messages" action shown
  above the list while the current page fills the window; an in-flight
  older read keeps the rows on screen, shows loading copy, and disables
  the action. The typed data-service `messages.list` keeps its default
  of 10 for callers that omit the limit but raises its clamp maximum to
  500, while the model-facing `wechat_get_messages` tool keeps its own
  50-message cap. A successful older read retains the reading position
  by adding the list's height delta to the scroll offset once the
  larger page renders; a fresh thread still pins to its newest row. An
  older-read failure keeps the rows, reports its stable code with Retry
  on the older row itself, and never paints the main thread alert,
  which stays reserved for initial and selection reads. A session
  switch or a full load resets the window to 100 and discards a
  pending older read. Messages beyond 500, true cursor paging,
  and jump-to-message remain later work. Six
  non-zh locales (de, es, fr, ko, pt-BR, tr) currently carry English
  copy for the two new thread keys; translation is a recorded deferred
  minor.
- 2026-12-06: Conversations search highlights matches. While a query is
  active, the session title, message-hit session title, sender, and
  snippet mark each literal, case-insensitive occurrence with a tinted
  `<mark>` (at most 50 per text). The query is escaped before it becomes
  a pattern, so metacharacters match literally, and rendering stays on
  React text nodes, so a title or snippet can never inject markup. A
  blank query marks nothing; no copy or locale change is needed.
- 2026-12-06: WeChat image messages enlarge in a local lightbox. A ready
  image renders its bounded 320×240 thumbnail as a keyboard-reachable
  button named by the sender; activating it opens a native modal dialog
  with the same bounded data URL at up to the viewport size. Escape, the
  close button, or a click on the surrounding dark area dismisses it,
  and focus returns to the thumbnail. The lightbox issues no additional
  media read, the service payload stays the only image source, and no
  copy or locale keys are added.
- 2026-12-06: Assistant panel expansion is remembered for the app
  session. The panel still starts collapsed after launch, and a new
  connection starts collapsed on its own; within one running app it
  remembers, per connection identity, whether the user expanded it, so
  navigating to another product page and back keeps the panel open. The
  memory is renderer-only (never written to storage or restored at
  boot), so a launch never activates an assistant session unasked. No
  copy or locale change is needed.
- 2026-12-06: Six non-zh locales now translate the WeChat surfaces. The
  `privateDomain` shell (navigation, onboarding, Customers,
  Conversations, media, and the Assistant panel) and the WeChat
  connection, consent, picker, status, and error catalogs for de, es,
  fr, ko, pt-BR, and tr no longer fall back to English. Keys and
  interpolation variables are unchanged; zh-CN and zh-TW remain the
  source copy.
- 2026-12-06: Conversations jump-to-message implemented. Selecting a
  message-search hit now loads a bounded 100-message window around the
  closest match and returns its id, instead of opening the latest
  thread. The reader gains an additive around read that merges
  before/after rows across message databases; `messages.list` accepts
  an optional millisecond `focusAt`, validates it as a positive
  timestamp, and exposes `focusMessageId` only for that read. The
  reading pane centers and tints the matched row, replaces the
  load-older action with a "Showing messages around a search result"
  status banner and a "Back to latest" action, and keeps older paging
  disabled until latest mode returns. A hit without a usable timestamp
  still opens the latest thread; no new IPC channel, tool, or FTS
  fallback ships. The focus banner copy is added to all nine locales.
  The around SQL path has fixture and mocked-adapter coverage only; no
  real-account jump has run.
- 2026-12-06: Assistant panel composer input follows Settings →
  Conversation → Enter-to-send instead of always sending on plain Enter.
  The panel's own session scoping, context prefix, and Stop behavior are
  unchanged.
- 2026-12-06: The PI Assistant moved from More to a first-class item in the
  product rail footer. A later launch remembers whether the user last used
  Conversations or the Assistant and reopens that shell's unpersisted home;
  first launch stays on Conversations, and no transcript is restored.
- 2026-12-06: Conversations surface follows the WeChat reading model. The
  product rail narrows to 64px and renders every destination as one
  aligned 44px square hit target with a shared hover wash and press
  squeeze; the current destination adds a 3px edge marker, and the
  More/Settings footer sits below a divider. The connected workbench
  reserves the product titlebar's height (the absolute drag band used to
  cover the list and thread headers) and puts the contact column's
  search, the reading pane's title, and the assistant toggle on one 48px
  header band. The contact column uses 36px rounded-square monogram
  avatars, a two-line grid (title plus last-activity time over kind plus
  unread), and a count-only soft status badge whose localized word stays
  in the markup for assistive tech. The reading pane renders each
  message as a monogram avatar, a sender/moment line, and a 15px chat
  bubble with one small corner; system/`other` notices center as one
  quiet pill instead of a bubble. The data path, selection behavior,
  search, paging, media boundaries, errors, and Assistant panel
  contracts are unchanged; no new IPC channel, tool, or stored value
  ships. The monogram is the first glyph of the displayed title/sender
  because the read-only data path carries no avatar image.
- 2026-12-06: Smart issues (L1, read-only) implemented. A user-curated
  watchlist feeds a Main-owned engine that reads messages strictly
  newer than a per-session watermark through the new `messages.since`
  service read, extracts issues with the operator's configured
  provider plus a deterministic keyword fallback, and persists them in
  host-core schema v37 (`wechat_watch_sessions`, `wechat_issues`,
  `wechat_issue_evidence`; evidence rows carry sender and snippet and
  are trimmed to the newest 50 per issue). Rule-only settlement
  records follow-up, auto-closes after customer silence (72 h
  default), and stalls anchors older than 14 days; the model never
  closes an issue. The right side panel has no permanent rail: the
  reading pane's head carries the Issues and Assistant toggles and the
  session column's head carries the all-scope issues entry; the issues
  destination groups Open /
  Done / Stalled issues with per-tab counts and offers Mark done,
  Reopen, Not an issue, and evidence jumps through the existing
  message-focus path, and a watched contact row with open issues
  shows a quiet count whose assistive label reads "Open issues:
  {{count}}" in all nine locales. The renderer calls only `list`,
  `watch.list`, `watch.set`, and `setStatus` with operator statuses
  through sender-asserted channels that derive the account key in Main
  (`sha256` of the normalized data root, first 32 hex); `state.*` and
  `upsert` stay engine-only. The engine is off by default — zero model
  calls while off, and manual analysis fails closed with
  `WECHAT_UNSUPPORTED` — and is configured in Settings → WeChat →
  Smart issues (`AppSettings.wechatIssues`). No sending, UI
  automation, or WeChat write ships, and no real-account visual pass
  has run.
- 2026-12-06: Customers directory refined to WeChat's contact model.
  Group chats and official accounts render as their own sections before
  direct contacts, which group under the contact table's pinyin initial
  (A–Z, `#` last); the service exposes `kind`, `sortLetter`, and
  `sortKey` read from the optional `py_initial`/`quan_pin` columns, with
  a Latin/`#` fallback when a build lacks them. Rows are selectable and
  open a read-only detail card with a large monogram or locally cached
  `head_image` avatar, display name, kind, remark, nickname, alias, and
  username. List rows arm their avatar reads only as they approach the
  viewport and share a four-slot read queue, so a 500-row directory does
  not burst the avatar database. Section headings are expandable buttons
  (`aria-expanded` / `aria-controls`); every group starts expanded, and a
  collapsed group keeps its list mounted but hidden, so its avatars cannot
  arm on visibility. The Customers surface reserves the
  product titlebar height like Conversations, so the page heading and
  detail avatar never paint under the drag band. A new sender-asserted `contacts.avatar` channel returns at
  most a 512 KiB image data URL or null; missing keys, rows, or
  unsupported images fall back to the monogram, and no path or remote
  URL crosses the boundary. No messaging/call actions, Moments, tags,
  or writes ship; Moments would need a separate SNS read/media
  contract. New copy is present in all nine locales; tests cover section
  ordering, selectable detail, avatar validation, and the new channel.
  No real-account contact-page walkthrough has run.

- 2026-12-06: Conversations workbench interaction refinement. The
  permanent 52px side-panel rail is gone: the panel starts closed and
  renders nothing, and its two destinations live in context. The
  reading pane's head carries a trailing action cluster — the watch
  chip (star plus the stored flag's label, tinted on the brand wash
  while watched) and one side-panel toggle whose badge is the open
  conversation's open-issue count; the panel's own tab strip is the
  single switch between its issues and assistant destinations, so no
  destination is reachable twice, and the toggle that opened the panel
  is also its only close control (the panel carries no collapse of its
  own). The watch chip is likewise the single watch entry: the panel's
  not-watched state explains it and keeps only the one-off Analyse now
  action. Empty states centre as one block in the panel column with a
  bounded reading measure. While no
  conversation is open, the session column's search row carries the
  all-scope issues entry instead, so the two scopes never compete. The
  private-domain rail's duplicate entries are removed: the rail keeps
  only the four product destinations and the Settings gear, and the
  brand button is the single return path to the PI Assistant shell,
  whose sidebar owns the Scheduled and Plugins destinations. Media failure rows are compact: one line of stable copy
  plus Retry, with the raw error code moved to the frame's tooltip
  instead of the message body. No IPC, stored data, engine, or
  assistant behavior changes.
- 2026-12-06: Conversation avatars. The contact column's rows and the
  reading pane's head render the account's locally cached `head_image`
  for the session username through the existing `contacts.avatar`
  channel — no new IPC, no remote fetch. List rows arm their read only
  as they near the viewport and share the contact directory's
  renderer cache and four-slot read queue; the head reads at once and
  is served from that cache after the row. Missing rows, missing keys,
  unsupported images, or a null answer keep the title monogram, so the
  fallback is unchanged. Message sender rows also resolve avatars from
  the bounded `senderUsername` field added below. The avatar hook and
  its visibility observer moved from the Customers feature to the
  WeChat feature root so every surface uses one loader.
- 2026-12-06: Official-account and link cards. The data service parses
  link app messages (`appmsg` type 5/49) out of the raw XML into a
  bounded card payload (title, description) carried on
  `WechatMessageSummary.card`; the renderer draws the title over the
  body and preserves the body's own line breaks instead of the
  flattened `[链接] title · description` text. The vendored reader's
  XML value extractor now actually strips CDATA wrappers (a
  precedence bug left `<![CDATA[…]]>` in titles, descriptions,
  quotes, and previews), so every app-message field and session
  preview reads clean. File and other app messages keep their text,
  and no new IPC, remote fetch, or write ships.
- 2026-12-06: Contact names. Chatroom names now also resolve from the
  `stranger` table when the contact row itself carries no name (the
  contact table always wins and strangers never become listed
  contacts), so sessions, message sender lines, and the directory share
  the same name map. A chatroom that still has no stored name renders a
  labeled fallback (`群聊 <id>`) in the directory list and detail
  instead of presenting its raw `…@chatroom` username as the title;
  the full id stays in the meta line and the WeChat ID field, and the
  meta line no longer repeats the display name.
- 2026-12-06: Conversation message rows paint the account's locally cached
  WeChat head image for the raw sender identity when the data service has
  one. `messages.list` rows gain an optional bounded `senderUsername`
  (display-only, additive); the renderer arms the read only as the row
  approaches the viewport, reuses the shared WeChat avatar unit's cache
  and four-slot queue, and falls back to the monogram for missing
  identities, rows, or unsupported images. No remote avatar URL, path,
  or messaging action ships.
- 2026-12-06: Key acquisition shows progress and explains missing image
  keys. While `keys.acquire` runs, Settings and onboarding render an
  indeterminate progress bar and a status hint instead of only disabling
  the button; the bar yields to the acquisition summary when the scan
  finishes. If database keys were verified but no local image keys were
  found, the image-keys row shows a note to import a file or configure
  the local wdecode helper. The local helper remains an explicit
  `PI_WECHAT_WDECODE_CLI` deployment/developer configuration; the app
  still does not ship the third-party helper, and no key material is
  logged or rendered. New copy is present in all nine locales.
- 2026-12-07: File cards and video posters. `messages.list` rows gain
  optional display-only `file` (name, lower-case extension, declared
  size for appmsg type 6) and `videoDurationSec` (the video message's
  declared `playlength`); the thread renders a file card with an
  extension tile, name, and locale-aware size instead of the flattened
  text, and a video row shows its duration on the poster. The appmsg
  XML helpers and both card parsers moved to a pure module tested
  without a database or account. `media.video` may now carry a
  `posterDataUrl`: a cached plain jpeg/png/webp thumbnail beside the
  video, at most 256 KiB, returned as a data URL and re-bounded in Main
  (shape and length) before it reaches the typed result. A missing or
  unreadable poster never blocks playback; the row falls back to the
  plain player, and a failed poster image swaps to the player too.
- 2026-12-07: Customers page limit notice. A contact page that fills the
  service's 500-row cap now states the limit above the retained rows
  (same add-on-doubt rule as the conversation list); the rows, query,
  and failure behavior are unchanged.
- 2026-12-07: Smart-issue model setup feedback. A failed provider
  catalog read keeps a visible message with its own Retry in the model
  row instead of silently offering only the default option, and a
  stored binding outside the catalog renders as an unavailable-model
  option instead of a bare `providerId:modelId`. The stored binding is
  never rewritten by rendering; the user picks another option or clears
  it.
- 2026-12-07: Smart-issue polling payload. The issue hook now polls badge
  data only while the issues panel is closed or the assistant tab is
  active (`wechat.issues.list` with `includeEvidence: false`, returning
  empty evidence arrays), and swaps to the full rows immediately when
  the issues tab opens. Counts, badges, and watch rows stay current at
  the same cadence; the panel renders no evidence list for an
  evidence-free poll instead of an empty one.

- 2026-12-07: WeChat data-folder quick selection. Settings and onboarding
  discover account folders under the app documents directory's
  `xwechat_files` folder (immediate children containing `db_storage`;
  names only, no database reads) and render them in a dropdown next to
  the existing "Choose folder" action. `connection.selectRoot` stages
  one discovered folder by its opaque id and re-validates it in Main;
  `connection.chooseRoot` now defaults the native picker to the
  discovered `xwechat_files` root. A missing folder or empty list leaves
  the manual picker as the only action and never fails the page. No
  renderer-supplied path is accepted. New copy is present in all nine
  locales.
- 2026-12-07: Built-in image-key derivation. After `keys.acquire`
  verifies database keys, the flow now asks the service for
  `keys.deriveImage`: the service reads the account's uin candidates
  from `%APPDATA%/Tencent/xwechat/*/kvcomm` file names, derives
  `md5(uin + wxid)[0:16]` (ASCII hex used directly as the AES-128 key),
  and verifies the candidate against a cached V2 `_t.dat` template
  (decrypting its first AES block to an image magic; the XOR key comes
  from the template pool's last-two-byte vote; Main passes the kvcomm
  root explicitly because the service env has no `APPDATA`). It is
  read-only and process-free — no memory scan, hook, DLL, or network — so image keys
  no longer require a manual import or the external helper on accounts
  with cached templates and kvcomm history. Only a verified pair is
  staged; a failed derivation keeps verified database keys and falls
  back to the optional `PI_WECHAT_WDECODE_CLI` helper, then the manual
  import. The key never enters logs, tool output, or the renderer.
- 2026-12-08: Positioning moves to a team console. The product now targets
  a 2–5 person team sharing one Windows workstation and rotating one
  WeChat account; sending becomes a core capability under a controlled
  full-auto envelope, with light local login/PIN and two-level roles. See
  [06-wechat-team-console.md](06-wechat-team-console.md) for the new
  positioning, identity model, and phased rollout; this document remains
  the P0 read-only data-path baseline.

