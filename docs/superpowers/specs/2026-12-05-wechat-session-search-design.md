# Conversations Session Search (D2) Design

- Status: Proposed for implementation
- Date: 2026-12-05
- Related: [Contacts design](2026-12-05-wechat-contacts-design.md), [P1-B shell design](2026-12-05-wechat-p1b-private-domain-shell-design.md)

## Context

Conversations lists the latest bounded session page and has no search.
The typed sessions channel already returns titles and ids; the data
service can filter the account's session list by a query without new
database access. Message-content search needs FTS and follows in a
separate slice.

## Scope

In scope:

1. `sessions.list` accepts an optional `query`; the service scans a
   bounded session set (500) and returns matching sessions (title or
   id, case-insensitive), capped by the existing limit.
2. The renderer data client passes the query; the conversations
   controller gains `search(query)` that updates only the session list
   (never auto-selects a thread), with stale-search protection.
3. The Conversation list header gets a labeled search input with a
   200 ms debounce; a non-empty query with no results shows a dedicated
   "no matching conversations" state. Clearing restores the latest list.
4. i18n in nine locales and focused tests.

Out of scope:

- Message-content search, FTS, search snippets, jump-to-message.
- Contacts search (shipped in D1) and the model-facing search tool.
- Server-side pagination of search results; the result stays bounded.

## Contract

`sessions.list` request: `{ query?: string; limit?: number }`.

- `query` is trimmed; empty means the current latest-page behavior.
- When non-empty, the service reads up to 500 sessions and filters by
  display title or session id containing the query (case-insensitive),
  then applies the requested limit (channel cap unchanged).
- Coverage and stable errors are unchanged.

Renderer controller:

```ts
type ConversationsState = {
  // existing fields...
  query: string;
};
search(query: string): Promise<void>;
```

- `search` does not call `ensureConnected` per keystroke (the workbench
  is already configured and the initial `load` ensured the service); it
  calls `sessions({query, limit:50})`.
- A separate list generation makes the newest search win; a search
  never cancels an in-flight message read, and a full `load` supersedes
  a pending search.
- Rows are retained while a search loads; an error keeps the rows and
  shows the stable code. The active session/thread are unchanged.
- Retry in search mode repeats the current query; clearing the input
  calls `search("")`.

UI:

- The list header gets an `Input` with `privateDomain.conversations.
  searchPlaceholder` / `searchLabel`.
- A query with no rows shows `searchEmptyTitle` / `searchEmptyBody`;
  a clean account keeps the existing empty state.
- Results keep the last-activity order from the service; selecting a
  row uses the existing thread load.

## Testing

- Service: query matches title/id, case-insensitivity, scan cap,
  limit/filter order, no-query behavior, coverage, fixture.
- Data client: exact params/defaults.
- Controller: search updates sessions only, preserves active/messages,
  stale search, load supersedes search, error retention, clear.
- SSR list: input value/label, no-match state, rows retained while
  loading; workbench debounce/retry wiring as honest source checks.
- AppShell/conversations regression suites; i18n parity.
- No full Windows suite, no `verify:ui:*`, no real-account UI run.
