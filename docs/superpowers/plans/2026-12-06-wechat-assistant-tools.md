# Read-Only Contacts and Message-Search Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `wechat_list_contacts` and `wechat_search_messages` to the native WeChat tool family through the existing host-owned provider, desktop bridge, and data service, both low-risk and Plan/Goal-safe.

**Architecture:** Extend the fixed tool declarations in host-core and agent-runtime, add two service text-payload methods over the existing contact list and FTS message search, and map them in the Main executor. No new IPC to the renderer, no new permission/transport/persistence path, and no media policy change.

**Tech Stack:** Rust host-core, TypeScript agent-runtime declarations (TypeBox), Electron Main executor, Node data service, Node/Rust tests.

**Spec:** `docs/superpowers/specs/2026-12-06-wechat-assistant-tools-design.md`

## Global Constraints

- Read-only; no Moments, sending, contact detail/avatars, jump-to-message, or UI work.
- Both tools are `low` risk and Plan/Goal-safe; media stays medium and denied there.
- Tool text stays under the existing 64 KiB budget; snippets ≤200 chars; no paths, keys, raw rows, or descriptions.
- `WECHAT_INDEX_NOT_READY` is a stable tool error for message search.
- Descriptions are identical in Rust and TypeScript; the cross-language contract test must see five tools.
- No new renderer IPC; no i18n/UI changes.

---

### Task 1: Host-core and agent-runtime declarations

**Files:**
- Modify: `crates/host-core/src/rpc/wechat_tools.rs`
- Modify: `crates/host-core/src/permissions.rs`
- Modify: `packages/agent-runtime/src/wechat-tools.ts`
- Modify: `apps/desktop/test/wechat-tool-contract.test.mjs`

**Interfaces:**
- Tool names:
  ```ts
  "wechat_list_contacts" | "wechat_search_messages"
  ```
- Parameters:
  ```ts
  wechat_list_contacts: {
    query?: string;  // 1..200 chars
    limit?: number;  // 1..50
  }
  wechat_search_messages: {
    query: string;   // 1..200 chars, required
    limit?: number;  // 1..20
  }
  ```

- [ ] **Step 1: Update host-core definitions**

In `wechat_tools.rs`:
- `TOOL_NAMES: [&str; 5]` adds both names.
- Add definitions:
  ```json
  {
    "name": "wechat_list_contacts",
    "description": "List or search WeChat contacts. Read-only. Requires Settings -> WeChat. `query` matches display name, remark, nickname, alias, or username; at most `limit` contacts (default 20, max 50).",
    "risk": "low",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "query": { "type": "string", "minLength": 1, "maxLength": 200 },
        "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
      },
      "required": []
    }
  }
  ```
  ```json
  {
    "name": "wechat_search_messages",
    "description": "Search WeChat message bodies on the connected account. Read-only. Requires the WeChat search index. At most `limit` hits (default 10, max 20); snippets are truncated. Use wechat_get_messages for a session's history.",
    "risk": "low",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "query": { "type": "string", "minLength": 1, "maxLength": 200 },
        "limit": { "type": "integer", "minimum": 1, "maximum": 20 }
      },
      "required": ["query"]
    }
  }
  ```
- Update tests: five definitions, both required arrays, low risk.

- [ ] **Step 2: Policy and budget**

`permissions.rs`:
- `tool_risk_with_declared`: both names → `Risk::Low`.
- `plan_mode_allows`: both join the read tools.
- Tests: risk low, plan-safe true, media still denied; the read-tool loop includes four names.

`tool_budget.rs` already classifies any `wechat_` name as Read; add a test
name if the existing list is explicit.

- [ ] **Step 3: Agent-runtime declarations**

`wechat-tools.ts`:
- `WECHAT_TOOL_NAMES` five names.
- `WECHAT_PLAN_SAFE_TOOL_NAMES` four read names.
- `wechatToolParameters` both shapes with the exact ranges.
- `wechatToolDescriptions` verbatim from the Rust definitions.

- [ ] **Step 4: Cross-language contract test**

Update `wechat-tool-contract.test.mjs` to require all five names and the
new required/description/limit strings in both sources.

- [ ] **Step 5: Run and commit**

```bash
cargo fmt --check
cargo test -p host-core --locked
cargo clippy -p host-core --all-targets
# from apps/desktop
node --test test/wechat-tool-contract.test.mjs
```

```bash
git add crates/host-core/src/rpc/wechat_tools.rs crates/host-core/src/permissions.rs packages/agent-runtime/src/wechat-tools.ts apps/desktop/test/wechat-tool-contract.test.mjs
git commit -m "feat(wechat): declare contacts and message-search tools"
```

---

### Task 2: Data-service tool payloads

**Files:**
- Modify: `packages/wechat-data/src/handler.cjs`
- Modify: `packages/wechat-data/src/service.test.mjs`

**Interfaces:**
- Service methods `tools.list_contacts` and `tools.search_messages`
  return `{ ok: true, data: { text } }` where `text` is JSON:
  ```json
  {"contacts":[{"id":"...","title":"...","remark":"..."}],"truncated":false}
  {"messages":[{"sessionId":"...","sessionTitle":"...","sender":"...","text":"...","createdAt":0}],"truncated":false}
  ```
- Limits: contacts default 20/max 50; messages default 10/max 20;
  query trimmed and capped at 200 chars; snippets ≤200.

- [ ] **Step 1: Failing service tests**

With a fake real:
- contact payload maps `{id,title,remark?}` only, filters by query,
  clamps the limit, includes coverage when present, and truncates under
  the text cap;
- contact key errors mirror `contacts.list`; fixture contacts work;
- message-search payload maps raw session id/title/sender/snippet/ms,
  newest-first, clamps the limit; empty query is an empty success page;
- message key errors and `WECHAT_INDEX_NOT_READY` (missing or invalid
  FTS) are stable; fixture hits work;
- no description/avatar/path/keys appear anywhere in the text.

- [ ] **Step 2: Implement**

Add constants:
```js
const TOOL_CONTACT_LIMIT_DEFAULT = 20;
const TOOL_CONTACT_LIMIT_MAX = 50;
const TOOL_SEARCH_LIMIT_DEFAULT = 10;
const TOOL_SEARCH_LIMIT_MAX = 20;
const TOOL_QUERY_MAX = 200;
```
`toolListContacts(params)`:
- query trimmed/sliced to `TOOL_QUERY_MAX`; limit via `clampToolLimit`.
- fixture `FIXTURE_CONTACTS` or real `listContacts()` with contact
  preflight (`WECHAT_KEY_INVALID` / `WECHAT_KEY_PARTIAL`).
- map through `mapContact`, filter through `contactMatches`, cap.
- `boundToolText` over `{contacts: [{id, title: displayName, remark?}],
  truncated}` plus `coverage` from `toolCoverage()` when present.

`toolSearchMessages(params)`:
- query trim/required; empty → empty success text.
- limit default 10/max 20.
- fixture filtered messages or real preflight + `hasMessageFts` +
  `searchMessages`; map `{sessionId, sessionTitle, sender, text:
  snippet, createdAt}`, drop empty ids, sort newest-first, cap.
- `WECHAT_INDEX_NOT_READY` for missing/invalid FTS; `boundToolText`.

Add switch cases:
```js
case "tools.list_contacts": return toolListContacts(params);
case "tools.search_messages": return toolSearchMessages(params);
```

- [ ] **Step 3: Run and commit**

```bash
# packages/wechat-data
node --test src/service.test.mjs
```

```bash
git add packages/wechat-data/src/handler.cjs packages/wechat-data/src/service.test.mjs
git commit -m "feat(wechat): serve contact and message-search tool payloads"
```

---

### Task 3: Main executor mapping

**Files:**
- Modify: `apps/desktop/electron/main/wechat-tools.ts`
- Modify: `apps/desktop/electron/main/wechat-connection-contract.ts`
- Modify: `apps/desktop/test/wechat-tool-contract.test.mjs`
- Modify: `apps/desktop/test/wechat-tools.test.mjs` (or the existing executor suite)

**Interfaces:**
- `TOOL_METHODS` adds `tools.list_contacts` / `tools.search_messages`.
- `TOOL_LIMITS` adds 50 / 20.
- `parseArgs`:
  - contacts: optional trimmed `query` ≤200, optional `limit`;
  - messages: required trimmed `query` ≤200, optional `limit`.
- `WECHAT_TOOL_ERROR_CODES` includes `WECHAT_INDEX_NOT_READY`; a short
  model-facing hint is added.

- [ ] **Step 1: Failing executor tests**

- each new tool maps to its service method with only known fields;
- contact query/limit validation (empty query omitted; limit 1..50);
- search query required/trimmed and limit 1..20;
- `WECHAT_INDEX_NOT_READY` passes through as a stable code with its
  hint; unknown service codes still map to `TOOL_FAILED`;
- media/messages/sessions behavior unchanged.

- [ ] **Step 2: Implement and run**

Update the map/limits/parse/code set. Run from apps/desktop:
```bash
node --test test/wechat-tool-contract.test.mjs test/wechat-tools.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```
(Adjust the executor test filename to the suite that exists.)

- [ ] **Step 3: Commit**

```bash
git add apps/desktop/electron/main/wechat-tools.ts apps/desktop/electron/main/wechat-connection-contract.ts apps/desktop/test/wechat-tool-contract.test.mjs apps/desktop/test/wechat-tools.test.mjs
git commit -m "feat(wechat): execute contacts and message-search tools"
```

---

### Task 4: Documentation and acceptance

**Files:**
- Modify: `docs/spec/01-product/05-wechat-assistant-p1a-data-path.md`
- Modify: `docs/spec/01-product/04-wechat-private-domain-assistant.md`
- Modify: `docs/adr/0349-host-owned-wechat-tool-provider.md` (addendum only)
- Include: `docs/superpowers/specs/2026-12-06-wechat-assistant-tools-design.md`
- Include: `docs/superpowers/plans/2026-12-06-wechat-assistant-tools.md`

- [ ] **Step 1: Docs**

- P1-A spec: the provider now exposes five tools; remove
  “Search and contacts tools” from open follow-ups, leaving FTS
  fallback, OS keychain, packaging/clean VM/S7.
- Product change log: the two read-only tools, limits, Plan/Goal-safe
  low risk, text payloads, `WECHAT_INDEX_NOT_READY`, no new UI/IPC.
- ADR-0349 addendum: the two product-contract read-only tools joined
  later through the same provider path; no new policy/transport.
- Commit the design and plan.

- [ ] **Step 2: Final checks**

```bash
cargo fmt --check
cargo test -p host-core --locked
cargo clippy -p host-core --all-targets
# apps/desktop
node --test test/wechat-tool-contract.test.mjs test/wechat-tools.test.mjs test/wechat-connection.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
# packages/wechat-data
node --test src/service.test.mjs
# packages/shared
node ../../node_modules/vitest/vitest.mjs run
node scripts/check-style-tokens.mjs
node scripts/check-architecture.mjs
```

Record residuals: no real-account tool run, no model turn exercising the
new tools, FTS absence returns the stable hint, six non-zh locales
unaffected (tool text is model-facing English).

- [ ] **Step 3: Commit**

```bash
git add docs/spec/01-product/05-wechat-assistant-p1a-data-path.md docs/spec/01-product/04-wechat-private-domain-assistant.md docs/adr/0349-host-owned-wechat-tool-provider.md docs/superpowers/specs/2026-12-06-wechat-assistant-tools-design.md docs/superpowers/plans/2026-12-06-wechat-assistant-tools.md
git commit -m "docs(wechat): record the contacts and message-search tools"
```

---

## Self-Review

- **Spec coverage:** Task 1 declares and polices both tools; Task 2
  serves bounded text payloads; Task 3 validates and dispatches them;
  Task 4 records the tool-surface completion.
- **Placeholder scan:** no TBD/TODO.
- **Type consistency:** names, ranges, descriptions, method names, and
  error codes match across Rust, TypeScript, Main, and the service.
- **Scope check:** read-only tools only; no UI/IPC/transport changes.
