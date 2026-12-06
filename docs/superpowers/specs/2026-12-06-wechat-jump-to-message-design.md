# Conversations Jump-to-Message Design

- Status: Implemented (2026-12-06)
- Date: 2026-12-06
- Related: [Message search](2026-12-05-wechat-message-search-design.md), [Bounded message paging](2026-12-06-wechat-message-paging-design.md)

## Context

Selecting a message-search hit opens the session at its latest thread. The
matched message may be far outside the latest window, so the user still has
to hunt for it. The reader can list only the latest N rows; there is no
cursor or around-window read. The FTS hit carries the session, sender,
bounded snippet, and millisecond timestamp, but no message id.

Jump-to-message needs a bounded read that returns the messages around the
hit, plus a renderer mode that scrolls to and highlights the closest match
without disturbing normal latest-window paging.

## Scope

In scope:

1. A typed `messages.list` option `focusAt` (milliseconds) that returns a
   bounded window around the closest message at or before that time, plus
   the id of the closest message.
2. An additive vendored-reader read for the around window (before/after
   rows per message table, merged across message databases).
3. A renderer focus flow: selecting a message hit loads the focus window,
   highlights and centers the matched row, shows a status banner, and
   offers "Back to latest".
4. Disabling older-message paging while focus mode is active.
5. i18n in all nine locales and focused tests.

Out of scope:

- FTS/LIKE fallback when the search index is absent.
- Tool/agent APIs for jumping; `wechat_get_messages` stays latest-only.
- Exact snippet matching when several messages share one timestamp.
- A general cursor-paging contract beyond this focus read.
- Real-account UI verification.

## UX

- A hit click behaves exactly like opening its session (title, list
  selection, active-session summary), then replaces the latest window with
  a focus window of up to 100 messages: roughly half before and half after
  the hit time, chronological order.
- The closest matched row is scrolled to the center of the thread and
  marked with an accent highlight. The mark stays until the user leaves
  focus mode.
- A status banner above the thread reads "Showing messages around a search
  result." and carries a "Back to latest" button. The banner is
  `role="status"` so the mode change is announced.
- The load-older action is hidden in focus mode; the window is bounded and
  a match older than the window is still surrounded by context.
- "Back to latest" reloads the normal latest 100 messages, clears the
  highlight, restores paging, and pins to the newest row.
- Selecting another conversation or a full refresh leaves focus mode
  through the normal selection/load paths. Search-text changes do not
  reload the thread today, so they keep the focused window until the user
  selects a row or returns to latest.
- A hit without a usable timestamp (`createdAt <= 0`) opens the latest
  thread as today; no focus request is issued.

## Contract

`messages.list` request gains `focusAt?: number` (milliseconds since epoch).

- `focusAt` is optional. When absent, behavior is unchanged: the latest
  `limit` messages, ascending, no `focusMessageId`.
- `focusAt` must be a finite positive number; anything else fails
  `INVALID_ARGUMENT` (callers only send a validated hit).
- `limit` keeps its existing default 10 and clamp 1..500. The focus caller
  sends 100. In focus mode the returned count is at most `limit`.
- The service locates the closest message with `createdAt <= focusAt`;
  if none exists, it uses the earliest message after `focusAt`. That
  message becomes `focusMessageId`.
- The response window contains up to `limit` messages around that anchor,
  ordered ascending by `createdAt` (ties by local/server identity).
- `WechatMessagePage` gains `focusMessageId?: string | null`, present only
  for a focus read. `nextCursor` stays null until a real cursor exists.
- The page still carries the same stable error codes and coverage.
- No new IPC channel; the existing typed `messages.list` handler validates
  the new field and the preload allowlist keeps its bounded parameter
  validation.

## Reader

Additive vendored function `getMessagesAroundData(options, sessionId,
focusSec, limit)` in `dist/dbExplorer.js`:

- Reuse `messageIndexFor`, `withPlainDb`, `rowToDisplayMessage`, and the
  contact map exactly like `collectMessages`.
- Per message-table ref, read at most `before + 1` rows with
  `create_time <= focusSec` ordered by rowid descending, and at most
  `after + 1` rows with `create_time > focusSec` ordered by rowid
  ascending, where `before = ceil(limit / 2)` and
  `after = limit - before`.
- Merge rows across refs, dedupe by server id when present or
  `localId|createTime`, sort ascending by `createTime` then local id, keep
  the anchor's preceding window and the following window, and trim to
  `limit` while preserving the anchor.
- `focusSec` is derived from `focusAt` by the service (`floor(ms / 1000)`).
- Add the patch to `NOTICE.md` as a local additive change; the CLI
  behavior stays untouched.

Handler:

- The fixture store gains the same around query over its messages table.
- After mapping, the handler picks `focusMessageId` as the mapped message
  with the smallest absolute `createdAt - focusAt` distance; ties prefer
  the earlier message, then the mapped id order.
- An empty session returns an empty page with `focusMessageId: null`.

Known assumption: within one session, `create_time` is monotonic enough to
order the merged window. The existing latest-window read already relies on
this; the around read makes it explicit.

## Renderer

Data client:

- `wechatDataApi.listMessages({ sessionId, limit, focusAt? })` forwards the
  field through the typed channel.

Controller:

- State adds `messageFocus: { at: number } | null` and
  `focusMessageId: string | null`.
- `selectMessageHit(hit)` sets the active-session summary exactly like
  `selectSession`, then loads the focus window with the same generation
  guard. `selectSession`, `load`, a session switch, or a full refresh
  clears focus.
- `clearMessageFocus()` reloads the latest window for the current
  session, clears the focus fields, and keeps the same title/selection.
- `deriveCanLoadOlder` returns false while focus is active; `loadOlder`
  is a no-op in focus mode.
- Stale focus reads cannot publish after a newer selection or focus
  request.

Thread:

- Props gain `focusMessageId`, `focusActive`, and `onBackToLatest`.
- In focus mode, the older row is replaced by the focus banner with the
  "Back to latest" action.
- `WechatMessage` gains `highlighted` and a row ref. The row gets an
  accent class and `data-message-id`, so the layout effect can center it
  once per focus id. The focus effect runs after the list's mount pin and
  overrides it before paint; a page with no resolved anchor falls back to
  its newest row.
- If the page has messages but `focusMessageId` is null, the window still
  renders and the banner stays; there is no row highlight.

Workbench/list:

- The message-hit click calls `selectMessageHit(hit)` instead of
  `selectSession`. The session-row click and search behavior are
  unchanged.

i18n:

- `privateDomain.conversations.focusNotice`: "Showing messages around a
  search result."
- `privateDomain.conversations.focusBack`: "Back to latest"
- Added to en, zh-CN, zh-TW, de, es, fr, ko, pt-BR, and tr.

## Testing

- Service: `focusAt` validation, fixture around-window shape/limits,
  anchor selection (at/before, none before, no timestamp), empty session,
  coverage/errors, and normal latest reads unchanged.
- Data client: channel parameters include `focusAt` only when requested.
- Controller: hit selection loads focus and exposes `focusMessageId`;
  normal selection/load clears focus; stale focus reads are dropped;
  `loadOlder` and `canLoadOlder` are inert in focus mode;
  `clearMessageFocus` restores latest.
- SSR: focus banner/back action, no older button while focused, matched
  row highlight/ref markup, and the latest mode unchanged.
- Source wiring: hit click forwards the hit to `selectMessageHit`; the
  row is scrolled once per focus id; the mount pin yields to focus.
- i18n parity in nine locales; docs updated.
- No real-account UI run and no `verify:ui:*`.

## Risks

- Multi-database merge ordering can misplace a window if timestamps are
  not monotonic; the anchor is still the closest by time, and the window
  is bounded.
- Messages sharing one second are disambiguated only by time; the
  highlight marks the closest mapped row, not the exact FTS row.
- The vendored patch is additive but must be re-applied if the vendored
  reader is upgraded.
- Without a real account, the SQL path is covered by mocks and fixtures
  only; the acceptance should include one real-account jump when the user
  authorizes it.

## Task split

1. Shared contract and service around read (fixture, vendored additive
   read, handler, service tests, NOTICE).
2. Data client and controller focus flow with stale/clear tests.
3. Thread focus UI (banner, row highlight/ref, centered scroll, older
   suppression) and tests.
4. Workbench hit wiring and nine-locale copy.
5. Product/design docs, full focused checks, and final review.

## Acceptance

- Clicking a message hit opens its session scrolled to the closest matched
  message, highlighted, with the focus banner and a working "Back to
  latest".
- A normal session selection, full refresh, or Back to latest leaves focus
  mode and restores latest paging.
- No keys, paths, or message bodies beyond the existing bounded payloads
  cross a boundary; no new channel.
- Focused tests, typecheck, style, and architecture gates pass; real
  account verification remains explicitly optional.
