# WeChat Smart Issues (L1) — Design

- Status: Draft for review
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
- No cross-account aggregation; data is scoped by connection key.

## 3. Decisions

| Area | Decision |
| --- | --- |
| Monitoring scope | Watchlist only. Analyses anything only after the operator watches a conversation or presses "Analyse now". Empty default; onboarding suggests recent groups. |
| Panel | The right rail becomes a two-tab panel: **Issues** (default when the panel opens) and **Assistant**. Collapsed rail keeps both destinations. |
| Ownership | Issue persistence lives in host-core SQLite (schema v37) per the frozen persistence model; the data service remains the only WeChat reader; Electron Main orchestrates the engine; `@pi-desktop/agent-runtime` performs the one-shot model call; the renderer only presents and issues operator actions. |
| Extraction | LLM extraction with a strict JSON output, plus a deterministic rule fallback. LLM never decides closure; rules own follow-up, auto-close, and stalling (the `syd` split). |
| Watermark | Per watched conversation: `watermark_ms` plus the bounded set of message ids seen at that millisecond; a read window overlaps 5 minutes before the watermark to catch backfilled rows, deduped by message id. |
| State model | `open` / `done` (auto or manual, recorded) / `stalled` / `archived`, plus a `doubt` flag for rule-only weak hits that require confirmation. |
| Evidence | Every issue keeps bounded evidence message ids (max 50) with an anchor message; the detail view reuses the existing search-jump focus path to locate the message. |
| Safety | Read-only; engine off by default; message bodies of **watched** conversations only; the same provider boundary as the assistant; no keys, paths, or hidden telemetry in logs. |

## 4. Data model (host-core schema v37)

All tables are account-scoped by `account_key` (the existing connection
identity used to scope the assistant and panel memory).

```sql
CREATE TABLE wechat_watch_sessions (
  account_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  session_title TEXT NOT NULL,
  watched INTEGER NOT NULL DEFAULT 1,
  watermark_ms INTEGER NOT NULL DEFAULT 0,
  watermark_ids TEXT NOT NULL DEFAULT '[]', -- bounded JSON array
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
  created_at INTEGER NOT NULL,
  PRIMARY KEY (issue_id, message_id)
);

CREATE INDEX wechat_issues_scope
  ON wechat_issues (account_key, session_id, status);
CREATE INDEX wechat_issues_recent
  ON wechat_issues (account_key, updated_at DESC);
```

Retention: issues persist until archived; evidence is trimmed to the newest
50 rows per issue on upsert. Deleting a watch entry does not delete its
issues by default; the operator may archive them from the panel.

## 5. Contracts

### 5.1 Data service (read-only addition)

New retained UI read, same sender-asserted channel family as
`sessions.list` / `messages.list`:

```ts
wechat.messages.since({ sessionId, sinceMs, limit? }) → {
  messages: WechatMessageSummary[],   // oldest → newest
  truncated: boolean,                 // window cap hit
  nextCursor: null,
}
```

- Chronological window of messages with `createdAt > sinceMs` (strictly newer;
  a row exactly at the watermark counts as already seen), served from the
  latest bounded reader window (500 rows) and filtered in the service; no
  vendor SQL change.
- The engine passes `watermark_ms - 5min` and dedupes by message id, so a
  backfilled older row is still read while an already-seen row never creates
  a duplicate issue.
- When the reader's 500-row window starts after `sinceMs`, the service sets
  `truncated: true`; the engine records coverage and advances the watermark
  to the oldest returned row (no silent gap).

### 5.2 Host-core RPC

New family `wechat.issues.*` (host-core owns the tables):

| Method | Caller | Purpose |
| --- | --- | --- |
| `wechat.issues.watch.list` | renderer, engine | Watched sessions for the account |
| `wechat.issues.watch.set` | renderer | Watch / unwatch one conversation |
| `wechat.issues.list` | renderer | Issues by account, optional session and status filter, plus counts |
| `wechat.issues.setStatus` | renderer | Operator transitions: done / reopen / archive |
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

New module group `apps/desktop/electron/main/runtime/wechat-issue-engine/`,
started and stopped by `bootstrap/startup.ts` beside the scheduled runner;
one engine per connection key; it refuses to run while disconnected and
disposes on disconnect, account replacement, or app quit.

```
poll (60s) ─▶ for each watched session with new rows:
              read since (watermark - 5min, ≤200)
              ─▶ LLM extract (open issues appendix + rules config)
              ─▶ merge/dedupe ─▶ upsert issues + evidence
              ─▶ advance watermark (only on success)
settle (2min) ─▶ rule-only follow-up / auto-close / stalled for open issues
manual ─▶ "Analyse now" runs the same extraction path once for the open
          session (watched or not), with visible progress
```

- **Batching**: one session per pass, global concurrency 1, at most 3 LLM
  batches per cycle; messages split by ≥15-minute gaps, ≤200 rows per batch;
  leftover rows continue next cycle. A batch failure is recorded on the
  session stamp and does not advance the watermark; three consecutive
  failures pause that session until the next manual analysis.
- **Prompt**: system prompt describes a private-domain issue extractor and
  returns strict JSON: `issues[] { type, title, summary, customers,
  severity?, anchorMessageId, evidenceMessageIds }` and
  `sameAs[] { index, existingIssueId }` for dedupe. The appendix carries
  each open issue's id, type, title, and anchor line so the model can point
  at an existing issue. No free-form HTML; titles and summaries are plain
  text and bounded (title ≤ 120, summary ≤ 400).
- **Rules fallback** (also the only closure authority): typed keyword hits
  grouped by same customer + type within 60 minutes; a trailing customer
  message with no attributable reply becomes a `doubt` issue.
- **Dedupe (three layers)**: model `sameAs` → merge into the existing issue
  (keep the earliest anchor, union evidence); title bigram similarity
  ≥0.40 within the same session/customer/type → merge; otherwise create.
- **Settle rules** (`syd` proven semantics): attribute every own/team message
  to the issue's customer; an issue is followed up when an attributable
  reply exists after the anchor; auto-done after 72h of customer silence
  after that reply (configurable, 0 disables); `stalled` when the anchor is
  older than 14 days and no closure can be decided (configurable). LLM never
  closes an issue.
- **Model call**: `completeOneShot` from `@pi-desktop/agent-runtime` with
  the same provider binding used by the assistant (default chat model, or a
  dedicated automation model from settings). Usage is recorded through the
  existing accounting path. Deterministic parameters (low temperature) and
  a bounded output.
- **Clocks and tests**: the engine takes injected `now`, data reader, model
  client, and store client, so orchestration and every rule are unit
  testable without a provider, network, or real account.

## 7. State machine

```
create (rule or LLM) ─▶ open [doubt?]
open ──operator done──▶ done(manual)
open ──silence 72h──▶ done(auto)
open ──anchor >14d──▶ stalled
doubt ──operator confirm──▶ open
doubt ──operator dismiss──▶ archived
done/stalled/archived ──operator reopen──▶ open (reopen_count++)
```

Counts: 待办 = `open` including `doubt`; 已办 = `done`; 异常 = `stalled`
plus per-session extraction failure stamps (shown as a status line, never as
an issue). Archived issues are not counted.

## 8. UI

- **Right rail**: two destinations — Issues (badge = open count) and
  Assistant. Opening the panel defaults to Issues; the assistant keeps its
  current transcript/composer. Panel mode is remembered per connection in
  renderer memory (not persisted), matching the assistant expansion rule.
- **Issues panel** (no conversation selected): all watched conversations,
  grouped by tab 待办 / 已办 / 异常; each card shows type tag, title,
  one-line summary, customer names, age, and a doubt/follow-up flag.
- **Current conversation scope**: when a conversation is open, the panel
  scopes to it by default with a "All watched" toggle in the panel header.
- **Issue detail**: summary, evidence timeline (sender, moment, snippet),
  and actions 已办 / 重开 / 不是问题. Selecting evidence jumps to the
  message via the existing `messages.list` focus window and tint.
- **Watch control**: a 关注本群 / 忽略本群 action in the thread header
  overflow menu, and the same action in the panel's empty state.
- **Session list indicator**: a quiet count dot on watched rows with open
  issues, placed in the trailing column; it never replaces the unread
  badge and adds no new column.
- **Empty and error states**: not watched (explain + watch action), watched
  but nothing yet (last analysed time), engine off (explain the global
  switch), extraction failure (stable code + last attempt time + re-analyse).
- All copy goes through the nine locale catalogs; new keys cover tabs,
  actions, empty/error states, type labels, and accessibility labels.

## 9. Settings

Settings → WeChat gains an "Smart issues" section (outside the product
surface, so it keeps the neutral Settings look):

- Global switch, default **off** (opt-in).
- Automation model: default chat model, or an explicit provider/model.
- Auto-close hours (default 72, 0 disables) and stalled days (default 14).
- Poll cadence stays fixed at 60s in L1; the engine skips when the list is
  empty, so an idle watchlist costs no model calls.

## 10. Security and privacy

- Read-only: no WeChat writes, no sending, no UI automation; the data
  service contract grows only by a read (`messages.since`).
- Message bodies of watched conversations are sent to the operator's
  configured provider only, through the same boundary and accounting as the
  assistant; logs and stamps keep stable codes and counts, never bodies.
- No keys, key-ring contents, filesystem paths, or account identifiers
  beyond the existing connection key reach the renderer, logs, or model.
- The engine is off by default and stops on disconnect, account replacement,
  Stop, or quit; manual actions remain available with the engine off.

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
  success advances the watermark, failure keeps it, three failures pause the
  session, settle runs without a model, disconnect stops the cycle.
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
