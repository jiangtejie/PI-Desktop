# WeChat Contacts: Read-Only Customers Page (D1) Design

- Status: Implemented (D1); directory refinement added 2026-12-06
- Date: 2026-12-05
- Related: [P0 specification](../../spec/01-product/04-wechat-private-domain-assistant.md), [P1-A data path](../../spec/01-product/05-wechat-assistant-p1a-data-path.md), [P1-B shell design](2026-12-05-wechat-p1b-private-domain-shell-design.md)

## Context

After P1-B, the product shell has Conversations (list, thread, Assistant
panel, image/voice/video) and placeholder Customers, Monitor, and Data
pages. The most visible gap is the Customers destination and contact
search: the user can discuss chats with the assistant but cannot browse
or search the people behind them.

The vendored reader already returns contact rows from
`contact/contact.db` (`getContactsData`): username, alias, nickname,
remark, description, display name, and a session classification. The
service holds the database keys and the contact preflight; the renderer
must receive only bounded contact metadata.

## Scope (D1)

In scope:

1. A typed `contacts.list` data-service method with a query and bounded
   limit, returning contact summaries plus key coverage.
2. A typed renderer data client and a framework-free contacts
   controller with query, stale-result protection, retry, and disposal.
3. A native Customers page replacing the placeholder: connection-aware
   empty/connect states, search input, coverage/error/loading/empty
   states, and a searchable read-only contact list.
4. i18n in all nine locales and focused tests.

Out of scope (later slices):

- `wechat_list_contacts` as a model-facing tool and contact details in
  the Assistant panel.
- Moments, labels/groups, customer tagging, and any write path. (Contact
  detail and local avatars were added in the 2026-12-06 refinement
  below.)
- Message/session search and FTS (`wechat_search_messages`,
  `wechat.search`); these follow as D2/D3.
- Contact write operations, network fetch, and live contact watching.

## Data contract

### Service `contacts.list`

Request:

```ts
{ query?: string; limit?: number }
```

- `limit`: fallback 200, clamped 1..500.
- `query`: trimmed, case-insensitive substring. Matches display name,
  remark, nickname, alias, or username.
- Requires the contact database key (`preflight.required.contact`).
- Returns:

```ts
{
  contacts: WechatContactSummary[];
  coverage?: WechatKeyCoverage;
  nextCursor: null;
}
```

`WechatContactSummary`:

```ts
{
  id: string;          // username
  username: string;    // wxid / gh_ / group id
  displayName: string; // remark || nickname || alias || username
  remark?: string;
  nickname?: string;
  alias?: string;
}
```

- No description, avatar URL, database path, key material, or raw row.
- Contacts are sorted by the reader's nickname order; the renderer
  preserves that order.
- Missing/invalid contact keys map to the existing
  `WECHAT_KEY_INVALID` / `WECHAT_KEY_PARTIAL` codes. An unavailable
  contact database is an explicit error, not an empty list.

### Renderer

- Typed channel `pi-desktop/wechat/contacts.list`.
- `wechatDataApi.contacts({ query?, limit? })` unwraps the existing
  `Result` envelope and preserves stable codes.
- `createContactsController(api)` state:
  `{ contacts, loading, errorCode, coverage, query }`.
  `load(query)` runs `ensureConnected()` first; a non-connected status
  sets `sessionsErrorCode`-style contact error; responses are
  generation-guarded and disposed controllers never publish. Rows are
  retained while a newer query loads; an error keeps the last rows and
  shows the stable code.
- The Customers page debounces search input (~200 ms), calls the
  controller, and never blocks the list.

## UI

- The product route `customers` renders `CustomersSurface` instead of
  the placeholder.
- Connection-aware views:
  - loading before the passive status read;
  - connect card when unconfigured (button navigates to Conversations);
  - contacts view when configured.
- Contacts view:
  - header title/subtitle;
  - search input (`Input` primitive) with an accessible label;
  - partial-coverage notice (shared `WechatCoverageNotice`);
  - error notice with Retry (shared `WechatActionErrorNotice`);
  - loading row only when there are no rows; retained rows get
    `aria-busy` while a query loads;
  - semantic list of contacts: display name, secondary remark/nickname/
    username line; no contact is selectable in D1;
  - empty state distinguishes "no contacts" from "no matches" under a
    clean read (a failure with no rows shows only the notice), and the
    variant follows the loaded query rather than the field text.
  - browsing is capped at the service's 500-row page while narrower
    results come only from the service-side search query; D1 has no
    pagination (`nextCursor` stays null).
- The page re-reads after Settings closes (same transition pattern as
  Conversations), so a reconnect or account change does not leave
  stale contacts.
- No Assistant panel on Customers; no global store data.

## Directory refinement (2026-12-06)

The original D1 list was static and flat. The configured Customers page now
follows WeChat's contact reading model while staying read-only.

Data:

- `WechatContactSummary` adds `kind` (`direct` / `group` / `official`),
  `sortLetter` (A–Z or `#`, from the contact table's `py_initial` when
  present), and `sortKey` (pinyin `quan_pin` when present, else the display
  name). The vendored reader selects the optional pinyin columns; builds
  without them read null and the service falls back to a Latin initial or
  `#` rather than inventing pinyin.
- A typed `contacts.avatar` channel reads one locally cached
  `head_image` buffer by username. The service returns a bounded data URL
  with an allowed image MIME, or `null`; it never returns a path, a remote
  URL, or a page failure. The renderer re-checks the payload and falls back
  to a monogram. List rows arm their read only when they approach the
  viewport (one shared `IntersectionObserver`, 160px margin) and share a
  four-slot queue plus an in-flight/cache map, so a long directory never
  bursts the avatar database. The Customers surface reserves the product
  titlebar height like Conversations.

UI:

- Group chats and official accounts render as their own sections before
  direct contacts; direct contacts group under their pinyin letter (A–Z,
  `#` last). Sections and rows are sorted by the service's sort key.
- Section headings are buttons (`aria-expanded` / `aria-controls`); every
  section starts expanded and collapses to a hidden list without unmounting
  it, so a collapsed group's avatars cannot arm on visibility.
- Rows are buttons. Selecting one opens a right-hand read-only identity
  card with a large local avatar or monogram, display name, kind, remark,
  nickname, WeChat alias, and WeChat ID, plus a read-only note. There are
  no message/call actions.
- The selection follows the filtered page: a search that removes the
  selected id returns the detail pane to its neutral prompt.
- Moments remain out of scope: `sns.db` has no read-only channel in the
  current data service, and its media/thumbnail protocol would be a
  separate slice.

## Testing

- Service: query/limit/coverage, contact-key errors, no row leakage,
  fixture behavior.
- Renderer data client: exact channel/params and stable error.
- Controller: load, query replacement, stale query, dispose, not
  connected.
- SSR Customers view: loading, connect card, rows, empty/no-match,
  coverage, error + Retry, text escaping; search input label.
- Refinement: section order (groups, official, A–Z/#), pinyin sort-key
  ordering, selectable rows and detail card, avatar payload validation,
  avatar channel params/unwrapping, and the no-avatar monogram fallback.
- AppShell routing: Customers no longer renders the placeholder; the
  other placeholders remain.
- i18n parity in all nine locales.
- No full Windows suite, no `verify:ui:*`, no real-account UI run.
