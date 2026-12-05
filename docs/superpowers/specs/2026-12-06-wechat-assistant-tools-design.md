# Read-Only Contacts and Message-Search Tools Design

- Status: Proposed for implementation
- Date: 2026-12-06
- Related: [P1-A data path](../../spec/01-product/05-wechat-assistant-p1a-data-path.md), [ADR 0349](../../adr/0349-host-owned-wechat-tool-provider.md), [Contacts](../specs/2026-12-05-wechat-contacts-design.md), [Message search](../specs/2026-12-05-wechat-message-search-design.md)

## Context

The product contract lists five read-only WeChat tools, but only
`wechat_list_sessions`, `wechat_get_messages`, and `wechat_get_media`
exist. The data service now has contact listing and FTS message search,
and the providers/executor follow a fixed five-layer path (host-core
definition + policy, agent-runtime declaration, Main executor, service
method). Adding the two remaining read-only tools completes that family
without a new permission, transport, or persistence path.

## Scope

Add:

1. `wechat_list_contacts` — list/search contacts (`query?`, `limit?`;
   default 20, max 50); low risk, Plan/Goal-safe.
2. `wechat_search_messages` — search message bodies through the FTS
   index (`query`, `limit?`; default 10, max 20); low risk,
   Plan/Goal-safe; `WECHAT_INDEX_NOT_READY` when the index is missing.

Out of scope:

- Moments, sending, contact detail/avatars, jump-to-message, new IPC
  channels to the renderer, and any new UI.
- Changing media risk or the Plan/Goal media denial.

## Contract

### Tools

| Tool | Input | Output (text JSON) |
| --- | --- | --- |
| `wechat_list_contacts` | `query?` (1..200 chars), `limit?` (1..50) | `{contacts:[{id,title,remark?}], truncated, deliveredCount?}` |
| `wechat_search_messages` | `query` (1..200), `limit?` (1..20) | `{messages:[{sessionId,sessionTitle,sender,text,createdAt}], truncated, deliveredCount?}` |

- Contact `query` matches display name, remark, nickname, alias, or
  username, case-insensitively; empty means all contacts.
- Message hits come from the FTS index only, newest-first, with
  snippets ≤200 chars; each hit carries the raw session id so
  `wechat_get_messages` can read that conversation. The tool requests
  one row past `limit` so a saturated window is detectable.
- `truncated` / `deliveredCount` cover the item window and the existing
  64 KiB tool text budget: `truncated` is true when more matches exist
  than the requested limit (contacts), when the search reader returned
  a row past the limit, or when the text budget shrank the page;
  `deliveredCount` appears whenever `truncated` is true and equals the
  items actually serialized.
- Per-field clipping is silent and never sets `truncated`: contact
  `title` and `remark` clip at 200 chars like session titles, and
  message snippets clip at 200 chars.
- No database path, key value, raw row, avatar, or description enters
  the tool text.
- Service method names: `tools.list_contacts`, `tools.search_messages`.
  Key preflight mirrors contacts/messages; `WECHAT_INDEX_NOT_READY` is
  a stable tool error.

### Policy

- Both tools are `low` risk and join the Plan/Goal-safe reads; media
  remains medium and denied there.
- They use the existing read tool budget and shared desktop-dispatch
  bridge (ADR 0349); no new timeout, approval, or execution path.
- The four read tools plus media remain fixed declarations, not
  ToolSearch-deferred.

### Layers

- Host-core `rpc/wechat_tools.rs`: names, definitions, descriptions,
  tests; `permissions.rs` risk/Plan lists.
- Agent-runtime `wechat-tools.ts`: names, plan-safe names, TypeBox
  parameters, verbatim descriptions; the cross-language contract test
  must see five tools.
- Main `wechat-tools.ts`: method map, argument validation/limits, and
  `WECHAT_INDEX_NOT_READY` added to its accepted code set/hints.
- Data service `handler.cjs`: `tools.list_contacts` and
  `tools.search_messages` text payloads over the existing contact and
  FTS reads; fixtures for tests.

## Testing

- Rust: five definitions/descriptions, risk/Plan tables, existing
  dispatch/timeout tests; `cargo test -p host-core --locked`,
  `cargo fmt --check`, `cargo clippy -p host-core --all-targets`.
- Cross-language contract: desktop `wechat-tool-contract.test.mjs`
  expects five names, new parameters/descriptions, low risk.
- Data service: payload shapes, limits/defaults, query filtering,
  message FTS/index errors, key errors, truncation, fixtures.
- Main executor: method mapping, arg validation/limits, stable error
  mapping including `WECHAT_INDEX_NOT_READY`.
- No new UI/i18n; no `verify:ui:*`; no real-account tool run required
  beyond targeted service/Main tests.
