# WeChat Smart Issues (L1) — Design

- Status: Implemented (L1, read-only); this document is synced to the
  shipped code — see §16 for the implementation sync notes
- Date: 2026-12-06
- Scope: L1 only — read-only extraction, issue state machine, and the
  right-rail issues panel. Automation, approvals, and outbound sending are
  later phases (§14) and are not part of this design's implementation.
- References: `docs/spec/01-product/04-wechat-private-domain-assistant.md`
  (product direction), `docs/adr/0348-wechat-data-service-ownership.md`,
  the `syd` group-issue closed-loop engine (source domain project) as the
  proven rule set.

## 1. Context and goal

The connected Conversations workbench shows parsed WeChat history but does
not tell the operator **what needs action**. The source domain project
(`syd`) solves this with a group-issue closed loop: incremental message
windows, LLM extraction with rule fallback, a persisted issue state machine
(open / done / stalled / archived), rule-based follow-up and auto-close, and
a per-group issue panel.

L1 brings that loop to PI-Desktop as a **read-only** feature for a
user-curated watchlist of conversations:

1. The operator marks conversations to watch (nothing is analysed by
   default).
2. A background engine extracts actionable issues from new messages in
   watched conversations.
3. The right rail gains a **待办 / 已办 / 异常** panel beside the assistant,
   with evidence that jumps to the original message.
4. No message is sent, no WeChat database is written, and no UI automation
   runs in L1.

## 2. Non-goals (L1)

- No outbound sending, no UI Automation, no clipboard/keyboard injection.
- No automatic agent execution, reply suggestions, or approvals (L2).
- No knowledge base or per-conversation prompt rules (L3).
- No writes to WeChat databases; the data service stays read-only.
- No re-analysis of unwatched conversations in the background; manual
  analysis of the open conversation is allowed.
- No cross-account aggregation; data is scoped by the hashed account key
  (`sha256` of the normalized data root, first 32 hex, computed in Main).

## 3. Decisions

| Area | Decision |
| --- | --- |
| Monitoring scope | Watchlist only. Analyses anything only after the operator watches a conversation or presses "Analyse now". Empty default; onboarding suggests recent groups. |
| Panel | The right rail becomes a two-tab panel: **Issues** (default when the panel opens) and **Assistant**. Collapsed rail keeps both destinations. |
| Ownership | Issue persistence lives in host-core SQLite (schema v37) per the frozen persistence model; the data service remains the only WeChat reader; Electron Main orchestrates the engine; `@pi-desktop/agent-runtime` performs the one-shot model call; the renderer only presents and issues operator actions. |
| Extraction | LLM extraction with a strict JSON output, plus a deterministic rule fallback. LLM never decides closure; rules own follow-up, auto-close, and stalling (the `syd` split). |
| Watermark | Per watched conversation: `watermark_ms` plus the bounded set of message ids seen at that millisecond (recent 200 ids); a read window overlaps 5 minutes before the watermark to catch backfilled rows, deduped by message id. |
| State model | `open` / `done` (auto or manual, recorded) / `stalled` / `archived`, plus a `doubt` flag for rule-only weak hits that require confirmation. |
| Evidence | Every issue keeps bounded evidence rows (max 50, each with sender and a bounded snippet) with an anchor message; selecting an evidence row reuses the existing search-jump focus path to locate the message. |
| Safety | Read-only; engine off by default; message bodies of **watched** conversations, plus the one conversation an operator explicitly analyses, reach the provider; the same provider boundary as the assistant; no keys, paths, or hidden telemetry in logs. |

## 4. Data model (host-core schema v37)

All tables are account-scoped by `account_key`: the `sha256` of the
normalized WeChat data root (separators unified, trailing slashes
dropped), first 32 hex characters, computed in Main from the live
connection. The renderer never supplies it, and the raw path never
reaches host-core or the renderer; reconnecting the same root keeps the
same scope.

```sql
CREATE TABLE wechat_watch_sessions (
  account_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  session_title TEXT NOT NULL,
  watched INTEGER NOT NULL DEFAULT 1,
  watermark_ms INTEGER NOT NULL DEFAULT 0,
  watermark_ids TEXT NOT NULL DEFAULT '[]', -- bounded JSON, recent 200 ids
  last_analyzed_at INTEGER,
  last_method TEXT,                        -- 'llm' | 'rule'
  last_error TEXT,                         -- stable code only
  last_coverage TEXT,                      -- e.g. 'truncated'
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_key, session_id)
);

CREATE TABLE wechat_issues (
  id TEXT PRIMARY KEY,
  account_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  session_title TEXT NOT NULL,
  type TEXT NOT NULL,                      -- complaint|aftersales|logistics|price|inquiry|suggestion|other
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL,                    -- open|done|stalled|archived
  doubt INTEGER NOT NULL DEFAULT 0,        -- weak rule hit, needs confirmation
  severity TEXT,                           -- high|normal|low, optional
  customers TEXT NOT NULL DEFAULT '[]',    -- JSON display names
  anchor_message_id TEXT NOT NULL,
  anchor_at INTEGER NOT NULL,
  follow_up INTEGER NOT NULL DEFAULT 0,
  follow_up_at INTEGER,
  auto_done INTEGER NOT NULL DEFAULT 0,
  reopen_count INTEGER NOT NULL DEFAULT 0,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE wechat_issue_evidence (
  issue_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  role TEXT NOT NULL,                      -- 'anchor' | 'evidence'
  sender TEXT NOT NULL,                    -- sender display name
  snippet TEXT NOT NULL,                   -- bounded message text
  created_at INTEGER NOT NULL,
  PRIMARY KEY (issue_id, message_id)
);

CREATE INDEX wechat_issues_scope
  ON wechat_issues (account_key, session_id, status);
CREATE INDEX wechat_issues_recent
  ON wechat_issues (account_key, updated_at DESC);
```

Retention: archived rows are kept in the table; the panel has no archived
view in L1, so reopening an archived issue stays an RPC capability
(`wechat.issues.setStatus` with `open`). Evidence is trimmed to the newest
50 rows per issue on upsert. Deleting a watch entry does not delete its
issues by default; the operator may archive them from the panel.

## 5. Contracts

### 5.1 Data service (read-only addition)

New Main-facing read, not a renderer channel: the service gains
`messages.since`, called only by Electron Main through
`wechatMessagesSince` (`apps/desktop/electron/main/wechat-service.ts`).
The request/page types in `packages/shared/src/wechat.ts` are documented
as Main-facing, no `pi-desktop/wechat` IPC channel is added for it, and
the renderer reaches issue state only through the five `wechat.issues.*`
channels (§5.2).

```ts
wechat.messages.since({ sessionId, sinceMs, limit? }) → {
  messages: WechatMessageSummary[],   // oldest → newest
  truncated: boolean,                 // window cap hit
  nextCursor: null,
}
```

- Strict `>` semantics: only rows with `createdAt > sinceMs` are returned; a
  row exactly at the watermark counts as already seen. A non-negative
  `sinceMs` is required and an invalid one is `INVALID_ARGUMENT`.
- Chronological window served from the latest bounded reader window
  (500 rows) and filtered in the service; no vendor SQL change. `limit`
  defaults to 200 and clamps to 1..500.
- The engine passes `watermark_ms - 5min` and dedupes by message id, so a
  backfilled older row is still read while an already-seen row never creates
  a duplicate issue.
- When the reader's 500-row window starts after `sinceMs`, or unseen rows
  remain beyond the page, the service sets `truncated: true`. The engine
  records `lastCoverage = "truncated"` and, after a successful pass,
  advances the watermark to the newest processed row. Only a truncated
  page whose rows are all already seen jumps the watermark to the oldest
  returned row, so the next read starts below that window (no silent gap).

### 5.2 Host-core RPC

New family `wechat.issues.*` (host-core owns the tables):

| Method | Caller | Purpose |
| --- | --- | --- |
| `wechat.issues.watch.list` | renderer, engine | Watched sessions for the account |
| `wechat.issues.watch.set` | renderer | Watch / unwatch one conversation |
| `wechat.issues.list` | renderer, engine | Issues by account, optional session and status filter, plus counts |
| `wechat.issues.setStatus` | renderer, engine | Operator transitions (done / reopen / archive); the engine supplies the settle flags and, for settle writes, the engine-only `expectedStatus` precondition the renderer channel never forwards |
| `wechat.issues.state.get` / `set` | engine only | Watermarks and analysis stamps |
| `wechat.issues.upsert` | engine only | Issue create/merge with evidence |

Only the renderer methods are exposed on renderer IPC channels; the
engine-only methods stay on the Main ↔ host-core path (mirroring the
`scheduled-runner` boundary). The renderer gets a typed client alongside
`wechat-data-api.ts`; no component calls `invoke` directly.

### 5.3 Shared types

`packages/shared/src/wechat.ts` gains the issue view types
(`WechatIssue`, `WechatIssueType`, `WechatIssueStatus`, `WechatWatchSession`,
`WechatIssueCounts`) plus the RPC request/response shapes. No existing type
changes.

## 6. Engine

New module group `apps/desktop/electron/main/runtime/wechat-issue-engine/`:
one boot-level engine is created and started by `bootstrap/startup.ts` and
stopped only on a confirmed app quit. Every pass re-reads the live
connection and settings, so it skips while disconnected and re-scopes to
the new account key after an account replacement without a restart; there
is no separate stop control.

```
poll (60s) ─▶ up to 3 watched sessions, cursor round-robin:
              read since (watermark - 5min, ≤200)
              ─▶ LLM extract (open issues appendix + rules config)
              ─▶ merge/dedupe ─▶ upsert issues + evidence
              ─▶ advance watermark (only on success)
settle (2min) ─▶ rule-only follow-up / auto-close / stalled for open issues
manual ─▶ "Analyse now" runs the same extraction path once for the open
          session (watched or not), with visible progress; the global
          switch must be on — while it is off the request fails closed
          with WECHAT_UNSUPPORTED and no model call or issue read happens
```

- **Batching**: global concurrency 1 — the serialized extraction pass runs
  at most one session at a time. One 60 s tick analyses at most three
  watched sessions (`WATCHED_SESSIONS_PER_PASS = 3`); every watched
  session is visited within ceil(N / 3) ticks. The first pass orders the
  watchlist fairly — least recently analysed first, a never-analysed row
  ahead of any analysed one, ties by session id — and each later tick
  continues after an in-memory cursor (the last visited session id) in
  session-id order with wraparound, so idle passes that write no state
  cannot pin the same rows and starve the rest; a cursor whose session is
  no longer watched restarts from the first ordered row. Within one
  session at most 3 LLM batches per cycle; messages split by ≥15-minute
  gaps, ≤200 rows per batch; leftover rows continue next cycle. A batch
  failure runs the keyword fallback exactly once, records the stable code
  on the session stamp, and does not advance the watermark, so the next
  poll retries; L1 has no consecutive-failure circuit breaker.
- **Prompt**: system prompt describes a private-domain issue extractor and
  returns strict JSON: `issues[] { type, title, summary, customers,
  severity?, anchorMessageId, evidenceMessageIds }` and
  `sameAs[] { index, existingIssueId }` for dedupe. The appendix carries
  each open issue's id, type, title, and anchor line so the model can point
  at an existing issue. No free-form HTML; titles and summaries are plain
  text and bounded (title ≤ 120, summary ≤ 400).
- **Rules fallback** (also the only closure authority): a keyword table maps
  typed words to issue types. When the model path fails, the newest message
  from anyone but the connected account is inspected and a hit becomes one
  low-confidence `doubt` draft anchored at that message. Rules own follow-up,
  auto-close, and stalling.
- **Dedupe (three layers)**: model `sameAs` → merge into the existing issue
  (keep the earliest anchor, replace evidence with the newest 50 rows);
  title bigram similarity ≥0.40 with an open issue of the same type in the
  same session → merge; otherwise create.
- **Settle rules** (`syd` proven semantics): a reply is any message the
  connected account sent after the issue's anchor, and the customer tail is
  every customer message after the last reply (or after the anchor when no
  reply is known). An issue is followed up once such a reply exists;
  auto-done after 72h of customer silence following the newest reply, and
  `stalled` when the anchor is 14 days old and no reply was ever sent (both
  configurable; a non-positive stored threshold falls back to its default).
  LLM never closes an issue.
- **Model call**: `completeOneShot` from `@pi-desktop/agent-runtime` with
  the same provider binding used by the assistant (an explicit automation
  model from settings, or the default chat model). Thinking is off, the
  output is bounded (2048 tokens), and the strict JSON contract bounds the
  payload. Usage is recorded through the existing accounting path. Every
  call runs under a per-call deadline (120 s by default, injected in
  tests); when it expires the request is aborted and the batch fails with
  the stable `LLM_TIMEOUT` code through the normal fallback path, so a hung
  provider never wedges the pass slot.
- **Clocks and tests**: the engine takes injected `now`, data reader, model
  client, and store client, so orchestration and every rule are unit
  testable without a provider, network, or real account.

## 7. State machine

```
create (rule or LLM) ─▶ open [doubt?]
open ──operator done──▶ done(manual)
open ──silence 72h after reply──▶ done(auto)
open ──anchor >14d, no reply──▶ stalled
open [doubt] ──operator "Not an issue"──▶ archived
done/stalled ──operator reopen──▶ open (reopen_count++)
archived ──RPC reopen──▶ open (reopen_count++)
```

Counts: 待办 = `open` including `doubt`; 已办 = `done`; 异常 = `stalled`.
Archived issues are not counted. A doubt issue is already `open`; the panel
offers Mark done and "Not an issue" for it — there is no separate confirm
step that clears the flag. Archived rows keep no panel view in L1, so
reopening an archived issue stays an RPC capability; done and stalled
issues keep their Reopen action in the panel. A failed analysis or action
is shown as a stable-code status line in the panel, never as an issue.

## 8. UI

- **Right rail**: two destinations — Issues (badge = open count) and
  Assistant. Opening the panel defaults to Issues; the assistant keeps its
  current transcript/composer. The expanded/collapsed state is remembered
  per connection in renderer memory (not persisted), matching the assistant
  expansion rule; the active destination starts at Issues for each mount so
  a launch or connection switch never lands on Assistant unasked.
- **Issues panel** (no conversation selected): the account's issues across
  conversations, grouped by tab 待办 / 已办 / 异常; each card shows type tag,
  title, one-line summary, its conversation title, anchor moment, and
  doubt/follow-up/auto-closed flags plus the evidence rows and actions.
- **Current conversation scope**: when a conversation is open, the panel
  scopes to it; with none selected it shows the account's issues and each
  card names its conversation. The scope follows the selection, so there is
  no separate "All watched" switch.
- **Issue card**: the card itself carries the summary, the actions 已办 /
  重开 / 不是问题, and its evidence rows (sender plus bounded snippet).
  There is no separate detail view and no per-row moment; selecting any
  evidence row jumps to that message via the existing `messages.list` focus
  window and tint, and the panel does not mark the anchor role.
- **Watch control**: a watch toggle (Watch this conversation / Stop
  watching) in the thread header beside the kind chip, shown once the
  stored watch flag is known; the panel's not-watched empty state carries
  the same watch action plus Analyse now.
- **Session list indicator**: a quiet count on rows with open issues, placed
  in the trailing column; the count derives from open issues alone, so watch
  state does not gate it, and it never replaces the unread badge or adds a
  new column.
- **Empty and error states**: not watched (explain + watch action), watched
  but nothing yet (last analysed time), engine off (explain the global
  switch), IPC failure (refresh, watch write, status write, or analyse — a
  stable-code alert; the panel's Analyse now action stays available in the
  conversation scope). In the watched-empty state the panel also surfaces
  the stored automatic-pass failure stamp as a muted line, "Last analysis
  failed (`LLM_TIMEOUT`)"; the alert stays reserved for IPC failures and
  `lastCoverage` remains diagnostic and is not shown.
- All copy goes through the nine locale catalogs; new keys cover tabs,
  actions, empty/error states, type labels, and accessibility labels.

## 9. Settings

Settings → WeChat gains a "Smart issues" section below the connection card
(inside the settings-gated destination, outside the product surface, so it
keeps the neutral Settings look):

- Global switch, default **off** (opt-in). While off, both engine timer
  passes exit before any issue read or provider resolution, and manual
  analysis fails closed with `WECHAT_UNSUPPORTED`.
- Automation model: default chat model, or an explicit provider/model
  (`providerId` / `modelId`; enabled providers only).
- Auto-close hours (default 72) and stalled days (default 14). The settings
  inputs clamp to 1..720 hours and 1..365 days; the shared normalizer only
  floors any positive value and caps it (720 h / 365 days), so a fraction
  below 1 can store 0, and the engine falls back to the default whenever a
  stored value is not positive.
- Poll cadence stays fixed at 60s in L1; the engine skips when the list is
  empty, so an idle watchlist costs no model calls.

## 10. Security and privacy

- Read-only: no WeChat writes, no sending, no UI automation; the data
  service contract grows only by a read (`messages.since`).
- Message bodies of watched conversations, and of the one conversation an
  operator explicitly analyses, are sent to the operator's configured
  provider only, through the same boundary and accounting as the assistant;
  logs and stamps keep stable codes and counts, never bodies.
- No keys, key-ring contents, filesystem paths, or account identifiers
  beyond the existing connection key reach the renderer, logs, or model.
- The engine is off by default and the whole engine stops only on a
  confirmed app quit. While disconnected or unconfigured it skips every
  pass, and an account replacement re-scopes the next pass through the
  derived account key. Manual analysis requires the switch: while it is off
  the request fails closed with `WECHAT_UNSUPPORTED` and no model call or
  issue read happens. There is no user-facing stop.

## 11. Architecture and ownership

- Persistence: host-core (schema v37 migration + Rust repository + RPC) —
  the frozen SQLite owner.
- Orchestration: Electron Main background engine (precedent:
  `scheduled-runner`), lifecycle owned by bootstrap.
- Model execution: `@pi-desktop/agent-runtime` one-shot completion; the
  engine never imports provider SDKs directly.
- Rendering: renderer presents snapshots and forwards operator intents; it
  never runs extraction or reads WeChat.
- `packages/shared` carries the view/RPC types; no renderer- or host-specific
  dependency leaks into it.
- Implementation files stay below the architecture-ratchet limits; the
  engine is split by responsibility (cycle, extract, settle, similarity,
  prompt, store/data clients). A new ADR 0351 records the
  read-only issue-engine ownership decision at implementation time.

## 12. Testing plan

- **Pure rules** (`Rust` or `TS` per location): watermark advance/pause,
  overlap dedupe, ownership attribution, follow-up, auto-close, stalled,
  doubt lifecycle, similarity merge, segmentation.
- **Persistence**: host-core v36 → v37 migration tests (fresh and upgrade),
  RPC contract tests, account scoping, evidence trimming.
- **Data service**: `messages.since` handler tests with fixture data and a
  fake real reader (window cap, truncated flag, chronological order,
  no-seen-duplicates contract).
- **Engine**: orchestration tests with injected fake model/reader/store —
  success advances the watermark, failure keeps it and retries on the next
  poll (no consecutive-failure pause), settle runs without a model, a
  disconnected pass is skipped.
- **Renderer**: SSR tests for panel states (empty, loading, issues, doubt,
  stale failure, engine off), card/detail markup, action forwarding, watch
  toggle, and evidence jump wiring; i18n parity.
- No real provider, WeChat account, or timers in tests; the clock and
  scheduler are injected. Manual analysis and Electron-level behaviour are
  covered by component/engine tests, not `verify:ui:*`.

## 13. Delivery slices (for the implementation plan)

1. **Contracts + persistence**: shared issue types, `messages.since`,
   host-core v37 migration, repository, RPC, typed renderer client, tests.
2. **Engine core**: watchlist, cycle, rules/settle, stamps, config,
   start/stop lifecycle, fake-model tests.
3. **Extraction**: prompt + strict JSON, appendix of open issues, merge and
   similarity dedupe, rule fallback, provider wiring and usage accounting.
4. **UI**: right-rail tabs, issues panel/cards/detail, watch control,
   session indicator, manual analyse, settings section, i18n, specs.
5. **Hardening**: failure visibility, retention, ADR + spec updates,
   changelog if the surface is released.

## 14. Roadmap after L1 (not in this design)

- **L2 — automation and approvals**: per-conversation `off / suggest /
  auto` policy; the `syd` approval bridge (`ask | allow | deny`, allow/deny
  lists, per-session "allow this round", timeout = deny) wired to PI's
  permission model; event triggers (message arrival) for agent runs that may
  act internally but still cannot send.
- **L3 — knowledge and rules**: per-conversation prompt rules, project
  instructions/memory and skills as context; reply drafting from the issue
  panel.
- **L4 — outbound sending**: a separate ADR and design; `syd`'s
  "sent cannot be recalled" pipeline — unique-conversation precheck, window
  injection, post-send database watermark verification, burst/duplicate
  gates, circuit breaker, send log, cross-instance lock. UIA is probed but
  not the shipment channel.

## 15. Open questions (defaults chosen for review)

- Type taxonomy mirrors `syd`: 客诉 / 售后 / 物流 / 价格 / 咨询 / 建议 / 其他.
- Watch onboarding suggests the most recent groups; nothing is watched
  automatically.
- Default automation model = current default chat model, overridable.
- Auto-close 72h, stalled 14 days, poll 60s, 200 messages/batch — all
  configurable later if evidence shows different needs.

## 16. Implementation sync notes

The L1 implementation landed on `feat/wechat-issue-engine-l1`; the
sections above are already updated where the shipped code differs from
the reviewed draft. This section records the sync points:

- **Evidence rows carry text.** `wechat_issue_evidence` gained `sender`
  and `snippet` columns (§4) so the panel renders an evidence timeline
  without a second message read; snippets are bounded to 400 characters
  and the newest 50 rows per issue are kept on upsert.
- **Account key.** The scope is `sha256` of the normalized data root
  (first 32 hex) computed in Main (§4); the renderer never supplies it,
  and a reconnect of the same root keeps the same scope.
- **Watermark.** `watermark_ms` plus a bounded seen-id set (recent 200)
  with a 5-minute overlap re-read (§4 and §6); the watermark advances
  only after a fully successful pass, and a truncated window whose page
  is entirely seen jumps to its oldest row with `lastCoverage =
  "truncated"`.
- **Strict `>` in `messages.since`.** A row exactly at the watermark
  counts as seen; `limit` defaults to 200 and clamps to 1..500 (§5.1).
- **Manual analysis needs the switch.** `analyse now` runs the engine
  pass, and with the global switch off it fails closed with
  `WECHAT_UNSUPPORTED` before any issue read or model call (§6).
- **Settings placement.** The Smart issues section renders on the
  existing Settings → WeChat page below the connection card — a
  settings-gated destination, not part of the product surface (§9).
- **Executable stale-answer guard.** The implementation plan pinned the
  hook's race behavior with a `/generation/` text match. That text pin
  was superseded by the executable request-gate helper
  (`apps/desktop/src/features/wechat/issues/wechat-issues-request-gate.ts`
  with its own tests); a text pin is not behavior coverage.
- **Panel scope.** The draft's "All watched" header toggle was not
  shipped; the panel scope follows the open conversation and shows the
  account's issues when none is open. The thread-head watch toggle replaced
  the draft's overflow-menu action.
- **Operator statuses only.** The renderer `setStatus` channel accepts
  `open` / `done` / `archived`; `stalled`, auto-done flags, follow-up
  stamps, and upserts stay on the engine-only host path (§5.2).
- **Narrower rule fallback.** The shipped fallback inspects only the newest
  non-own message of the failing batch and produces at most one `doubt`
  draft from a keyword hit; the draft's 60-minute grouping rule was not
  implemented. A failed batch therefore runs one rule pass, records the
  stable code, and retries on the next poll — there is no
  consecutive-failure pause.
- **Model-call bounds.** The one-shot call runs with thinking off and a
  2048-token output cap; no explicit temperature is set, so "deterministic
  parameters" means the strict JSON contract and the bounded output, not a
  temperature floor.
- **Settle never overwrites an operator transition.** Every settle write
  carries `expectedStatus: "open"`; the host applies the transition only
  while the row still holds that status and returns `{ issue: null }`
  otherwise, which the engine treats as "the operator already changed it"
  — a no-op, not an error. The renderer `setStatus` channel never forwards
  `expectedStatus`, so operator transitions stay unconditional.
- **Per-call model deadline.** Each model call races a 120 s deadline (an
  injectable option in tests); expiry aborts the request and fails the
  batch with `LLM_TIMEOUT` through the normal fallback path, so the
  serialized pass slot is always released.
- **Per-tick session budget.** The watched pass analyses at most three
  sessions per tick in a cursor-based round-robin instead of every
  watched session in one tick: the first pass starts from the fair order
  (least recently analysed first), each later tick continues after the
  in-memory cursor in session-id order with wraparound, and every watched
  session is visited within ceil(N / 3) ticks. The cursor lives in the
  runner wiring (`index.ts`), never in the store. The cap is
  `WATCHED_SESSIONS_PER_PASS` in `cycle.ts`.
- **Failure stamp surfaced.** The watched-empty state renders the stored
  `lastError` as a muted line, but only a non-empty string counts as a
  stamp: the host serializes an absent one as `null`, which (like
  `undefined` or `""`) renders nothing. The alert remains reserved for
  IPC failures.
- **Archived reopen.** The panel has no archived view in L1, so archived
  rows are kept in the table and reopening one stays an RPC capability;
  the panel's Reopen action covers done and stalled issues.
