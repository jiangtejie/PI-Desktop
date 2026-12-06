# Conversations Message-Content Search (D3) Design

- Status: Implemented (D3; match highlighting added 2026-12-06)
- Date: 2026-12-05
- Related: [Session search](2026-12-05-wechat-session-search-design.md), [P1-B shell design](2026-12-05-wechat-p1b-private-domain-shell-design.md)

## Context

Session search (D2) matches conversation titles/ids. The vendored reader
already exposes WeChat's message FTS index (`message_fts_v4_*_content`)
through `searchMessagesData`, but its rows carry display names rather than
stable session ids and expose no session title. The Conversations search
UI can show message hits only if those gaps are closed and the index
absence is handled explicitly.

## Scope

In scope:

1. An additive vendored-reader patch exposing the raw session id and
   session title on FTS hits (the CLI keeps its display behavior).
2. A typed `messages.search` data-service method (query, 20/50 limit,
   message-key preflight, `WECHAT_INDEX_NOT_READY` when the FTS database
   is absent, stable errors) and a `messages.search` handler for the
   fixture.
3. A typed renderer data client and controller fields for message hits,
   loading, and a non-fatal message-search error; session and message
   searches run under the same list generation.
4. Mixed Conversations search results: session rows plus a Messages
   section (session title, sender, snippet, time); selecting a hit opens
   that session. No jump-to-message.
5. i18n and focused tests.
6. Match highlighting added after D3: while a query is active, the
   session title, message-hit session title, sender, and snippet mark
   each literal, case-insensitive occurrence.

Out of scope:

- FTS/LIKE fallback when the index is absent (the UI shows a hint).
- Jump-to-message, message search model tool.
- Contact/Moments search; any write path.

## Contract

`messages.search` request: `{ query: string; limit?: number }`.

- `query` trims; empty returns an empty success page (the UI does not
  call it for an empty query).
- `limit` default 20, clamp 1..50.
- Requires the message key (`preflight.required.message`).
- If the FTS database is absent, fail `WECHAT_INDEX_NOT_READY` with a
  generic message (no paths).
- Returns:

```ts
type WechatMessageSearchHit = {
  sessionId: string;    // raw session id, matches sessions.list ids
  sessionTitle: string; // display name
  sender: string;
  snippet: string;      // truncated message text (<= 200 chars)
  createdAt: number;    // ms
};
type WechatMessageSearchPage = {
  messages: WechatMessageSearchHit[];
  coverage?: WechatKeyCoverage;
  nextCursor: null;
};
```

Vendored patch: `searchFtsRowsData` keeps `sessionId` as the display name
for the CLI and adds `sessionIdRaw` plus `sessionTitle`. The service maps
`sessionIdRaw` to `sessionId`; rows without a raw id are dropped.

Renderer:

- `wechatDataApi.searchMessages({ query, limit? })`.
- Controller state adds `messageHits`, `messageSearchLoading`, and
  `messageSearchErrorCode`.
- `search(query)` runs the session query and, for a non-empty query, the
  message query in parallel under the same list generation. A message
  failure (especially `WECHAT_INDEX_NOT_READY`) is non-fatal: it sets
  `messageSearchErrorCode` and clears loading, while session results and
  the main list error stay independent.
- An empty query clears message hits; a full `load` clears hits/error and
  the query. Stale searches cannot publish either result type.
- Message hits are retained while a newer message search loads; a failed
  message search keeps the last hits? No: a failed search clears hits for
  that query to avoid showing hits from another query; the hint explains
  the failure. (Session rows remain.)

UI:

- While a query is active, the list shows session rows and, when
  present, a Messages section with `h3` heading. A message row shows the
  session title, sender, snippet, and time; it is a button selecting the
  hit's session.
- `WECHAT_INDEX_NOT_READY` renders a small muted note, not the main
  error alert. Other message-search errors render the same note with
  their stable copy/code (non-fatal).
- The no-match state appears only when both sessions and message hits
  are empty and neither is loading.
- The search input, debounce, clearing, active-thread preservation, and
  query-aware retry remain as shipped in D2.

Match highlighting (2026-12-06 polish):

- `highlightSegments(text, query)` trims the query and treats it as
  literal text: regex metacharacters are escaped, matching is
  case-insensitive, and a query never becomes a live pattern. Occurrences
  are non-overlapping and capped at 50 per text; segments always
  reconstruct the original string.
- `HighlightedText` renders only React text nodes, wrapping each match in
  `<mark class="conversation-search-mark">`. A blank query marks nothing,
  and a title or snippet can never inject markup.
- The session rows, message-hit titles, senders, and snippets all use the
  same highlighter. No copy or catalog change is needed.

## Testing

- Service: mapping (raw id/title/snippet/ms time), limit/empty query,
  index-not-ready, message-key errors, coverage, fixture hits.
- Data client: channel/params.
- Controller: parallel searches, message index error non-fatal, stale
  both, clear/load clears, session error independence, dispose.
- SSR list: message rows/section, index hint, no-match only when both
  empty, retained hits while loading, select wiring.
- Highlighter: literal/case-insensitive matching, metacharacter escape,
  non-overlap, the 50-match cap, segment reconstruction, and SSR escaping
  of titles/snippets that contain markup.
- i18n parity; docs.
- No full Windows suite, no `verify:ui:*`, no real-account UI run.
