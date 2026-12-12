# 06. WeChat Team Console — Product & Delivery Specification

- Status: Current
- Date: 2026-12-08
- Product line: WeChat team console, delivered as a thin fork of PI-Desktop
- Base: PI-Desktop `0.25.0-beta.2` (host protocol v11, storage schema v39)
- Supersedes: the positioning, navigation, and sending/automation non-goals of
  [04](04-wechat-private-domain-assistant.md) for this product line. 04 remains
  the historical P0 record; [05](05-wechat-assistant-p1a-data-path.md) remains
  the authority for the WeChat data path and security envelope.
- Scope: the product definition, the identity/permissions model, the shipped
  contracts and behaviors, and the phased delivery that remains. Items marked
  **[Shipped]** match the current code; items marked **[Planned]** are not
  implemented and must not be treated as present behavior.

## 1. Product definition

A local customer-service console for a 2–5 person team that shares **one
Windows workstation** and rotates shifts on **one WeChat customer-service
account**.

The product:

- replies automatically to direct chats with common questions, under a
  controlled envelope (default off, scoped, risk-gated); **[Planned]**
- routes low-confidence, high-risk, and failed sends to a human queue;
  **[Planned]**
- keeps every outbound send auditable, pausable, and replayable; **[Planned]**
- keeps the read-only issue ledger as the quality backstop. **[Shipped]**

The value metric is **automatic resolution rate × trustworthiness**, not the
number of features. Until sending exists, the product delivers the team's
identity, audit, and inbox clarity.

## 2. Scope boundaries

- One WeChat account per workstation; Windows-gated WeChat capabilities.
- Local-first: no cloud backend, no multi-machine sync, no telemetry.
- The PI agent stack is the only AI runtime.
- Moments interactions (read-only query is Phase D), KPI dashboards, manager
  reports, multi-account, three-level RBAC, and mobile clients are non-goals.

## 3. Identity and permissions [Shipped]

### 3.1 Roles

| Capability | Admin | On-shift operator |
| --- | --- | --- |
| Auto-reply policy, group whitelist, templates | yes **[Planned B/C]** | no |
| Send guard limits and breaker reset | yes **[Shipped]** | no |
| Operator directory and roles | yes | no |
| Full audit view | yes, cross-operator reads need the unlocked admin window | own rows only |
| Conversation export (Markdown/JSON/CSV) | yes — requires the unlocked admin window **[Shipped P2-1a]** | no |
| Conversation HTML archive (local media, ZIP) | yes — requires the unlocked admin window **[Shipped P3-1a]** | no |
| Audit export (Data page, current scope) | yes — requires the unlocked admin window **[Shipped P2-1b]** | no |
| Issue-ledger export (Data page) | yes — requires the unlocked admin window **[Shipped P2-1c]** | no |
| WeChat connection, keys, data folder | yes **[Shipped gate — the WeChat settings page and its IPC channels require the unlocked admin window]** | no |
| Takeover, manual send, resolve issues | yes **[Planned B]** | yes **[Planned B]** |
| View conversation identity/audit surfaces | yes | yes |

Enforcement is authoritative in Electron Main: each admin channel re-checks
`requireAdmin()` before any host call. Renderer hiding is presentation only.

### 3.2 Light login

- The app boots into a full-screen operator gate. The gate cannot be closed
  and global shortcuts/menu commands do not dispatch while it is up; the
  covered shell is inert (`OperatorGateCover`).
- **First run**: the operator directory is empty, so exactly one bootstrap
  administrator may be created (name + PIN ≥ 4). Bootstrap is refused once any
  operator exists, and it can only create an administrator.
- **Selection**: operators verify with a PIN when the row has one; operators
  may exist without a PIN. The last operator id is remembered; PINs are never
  persisted.
- **Admin window**: admin actions require the current administrator to
  re-enter the PIN. Unlocking lasts 5 minutes; the operator shift lasts 10
  minutes of inactivity, extended by activity at most once per 60 seconds.
  Both windows are enforced on the next Main call; the renderer timer is
  presentation only.
- **Switch**: the rail footer shows the on-shift operator; switching goes
  through the gate and closes the current shift.
- **Storage**: PINs are scrypt hashes (N=16384, r=8, p=1, 32-byte key,
  per-PIN 16-byte salt) stored in host-core; constant-time comparison happens
  in Main. PINs never enter logs, audits, errors, or renderer state.
- **Recovery**: a forgotten admin PIN is reset only with OS-level access to
  the machine. This is documented in the Team settings page.

### 3.3 Security boundary

Because the team shares one Windows account, the local PIN is accountability
and misuse prevention, not a defense against someone with disk or OS access.
Real isolation requires Windows accounts, disk encryption, or a server — out
of scope.

### 3.4 Shift and audit semantics

- One shift is open at a time. Starting a shift auto-closes a previously open
  one with reason `switch`; an idle expiry closes it with reason `idle`.
- There is no quit hook: after an app exit, the next shift start closes the
  stale row.
- Audit rows record operator create/update, shift start/end, failed logins,
  and are written by Main only. Every row carries the acting operator id
  (null for the bootstrap create). The Data page shows the newest 50 rows:
  operators see their own rows; any cross-operator or unfiltered read requires
  the unlocked admin window.

## 4. Conversation surface [Shipped]

### 4.1 Waiting for reply

The conversations list filters between **All** and **Waiting**, derived
deterministically (no model):

- excluded: official accounts, system notices (`kind === "other"`), and any
  session whose last message is not inbound (`lastMessageIsSend !== false`);
- direct chats are eligible; groups only when watched or `unread > 0`;
- waiting mode sorts by longest wait (ascending `lastMessageAt`).

`sessions.list` gains optional `lastMessageIsSend` / `lastMessageKind`, filled
only when the caller passes `includeLastDirection: true` and only for the
returned page (≤100 rows); per-row read failures skip the fields instead of
failing the page. The controller always requests the flag so the filter stays
correct across search.

### 4.2 Image quality tiers

WeChat caches up to three copies of one image; the service now reports which
copy it decoded:

- file suffix → tier: `<md5>_h.dat` = `hd`, `<md5>_t.dat` = `thumb`, otherwise
  `orig`;
- candidates are tried `hd → orig → thumb` (byte size only breaks ties inside
  one tier); a decode failure falls through to the next tier;
- `media.get` results may carry `tier` and, only when a strictly better copy
  existed but could not be decoded, `degradedReason`
  (`ffmpeg-missing` | `hevc-decode-failed`);
- the thumbnail shows a compact tier chip; the lightbox labels the copy and
  shows an actionable hint (view the original in WeChat, or install ffmpeg).
  Nine locales are complete. Payloads without a tier render exactly as before;
  the model-facing tool payloads are unchanged.

### 4.3 Existing surfaces

Conversations, media (image/video/voice/file cards), search with focus jumps,
the read-only issue ledger, the scoped assistant panel, and the Customers
directory keep the behavior documented in
[05](05-wechat-assistant-p1a-data-path.md) and the product changelog. Official
accounts stay folded into one "Official accounts" row in the All view, placed
at the latest official moment and carrying their aggregate unread count;
opening it switches the column to the official-account sublist with a back
action. Official-account threads are read-only and do not render the reply
composer. A query or the Waiting filter keeps the normal rows so accounts stay
searchable and the waiting queue stays customer-only. WeChat messages keep
their rich semantics: quotes, first-level merged-forward previews, system
events, transfer/red-packet/mini-program/live cards, and sticker labels render
as local structured content. System events never enter the waiting queue or
issue extraction; the AI tools receive the same bounded flat semantics. An
analysis failure recorded on the watch row stays visible in the open
conversation, including while issues are listed. Extraction replies may be
wrapped in a markdown fence or prose; the wrapper is stripped before the strict
issue/evidence validation, and every anchor/evidence id is still checked
against the analyzed batch.
Settings → WeChat also offers a read-only self-check of the connection, key
coverage, image keys, key storage, the message search index, local media
folders, and decoder availability; it never reads message content, key
material, the data-root path, or remote media. The data-service checks are
admin-gated booleans: Main strips the selected root and reports "not verified"
when the service cannot answer. Outbound sending lives behind
the guards in §5; the send row can also request an operator-reviewed draft
(§5.4).

### 4.4 Background refresh [Shipped]

The conversation list and the open thread re-read silently every 15 seconds
while the window is visible; a hidden window pauses the poll and becoming
visible refreshes once immediately. A quiet refresh keeps the typed query,
the selection, the waiting filter, the reading position, and the grown
message window; it skips focused threads, never raises loading states, never
paints failures (the manual Retry owns recovery), and yields to any
user-initiated read or a guarded send. If no thread is open when the first
conversation appears, the poll opens it like an initial load. The issue panel
keeps its separate 60-second poll.

## 5. Controlled auto-reply

> **Send link and guards [Shipped — Phase B1/B2].** Manual sending is behind
> the on-shift operator, the default-off `wechatSendEnabled` flag, and the
> workstation-wide `wechatSendPaused` stop. Target uniqueness, pre-send
> watermark, a single pre-paste retry, post-send verification, audit rows,
> the daily cap (200), same-conversation burst (3/90s), duplicate content
> (20/24h), and the two-consecutive-`missing` breaker are enforced in Main.
> The composer, admin toggles, guard-limit rows, and the breaker reset button
> are live. The row says whether manual sending is off or paused; a send
> submits on Enter according to the Enter-to-send setting, caps the body at
> 2000 characters, and names the blocking rule (pause, daily limit, burst,
> duplicate, breaker, restart, shift). A settled send reconciles the list and
> the open thread in place, keeping the query, selection, reading window, and
> focus; a missing audit row is surfaced without changing the verdict. Auto
> reply itself stays **[Planned — Phase C]**.
>
> **Real-account send result (2026-12-11).** On WeChat 4.x (Qt 5.15) a
> controlled probe brought WeChat to the foreground, but the client ignores
> synthetic mouse and keyboard input: `mouse_event`, `SendInput` (returns 2),
> `PostMessage`, and `SendKeys` leave the UI unchanged, with the target window
> foregrounded and both processes non-elevated. UIA exposes only the Qt
> render pane and its window container, with no edit or button elements, so a
> UIA chain cannot set the search box either. No message was sent. The
> injector now falls back to the shell AppActivate path and aborts with a
> localized `focus` reason when another window owns the foreground; the
> search placeholder is matched by suffix because OCR reads its magnifier
> icon as a leading glyph. The guarded send therefore stays default off and
> experimental on this client; the supported path is the operator sending the
> smart-reply draft in WeChat itself. Phase C remains blocked on an input
> channel the client accepts. The draft and suggestion preview stay available
> while the guarded send is off or paused; only Send is disabled. A draft the
> operator sends manually in WeChat is outside the §5 guards and audit.

### 5.1 Scope rules

- Default off. Enabling is an admin action and requires an on-shift operator.
- Direct chats are eligible once enabled.
- Groups only through the group whitelist; a whitelisted group may require an
  @-mention (textual; when undetermined, no auto reply and no queue entry).
- Official accounts, system notices, and the account's own messages are never
  auto-replied.

### 5.2 Decision pipeline

```
new inbound → intent/risk classification → reply generation (templates +
watched issues + history) → confidence/risk gate → send guards (quota,
burst, duplicate, breaker, pause) → injection send → post-send watermark
verification → audit record
      ├─ low confidence / high risk → human queue → operator takeover
      │     (auto reply pauses for the conversation) → reply → resume
      └─ verification missing → human queue, never auto-retried
```

High-risk categories (refunds, complaints, pricing commitments, personal-data
requests, legal threats) always go to the human queue regardless of
confidence.

### 5.3 Hard rules

1. Default off; enabling is scoped and audited.
2. Low confidence and high-risk categories never auto-send.
3. Daily quota, same-conversation burst limit, duplicate-content limit, a
   persistent breaker (survives restart), and a one-click global pause.
4. Post-send verification uses a pre-send watermark (max sort sequence plus
   the identity set at that sequence); only strictly-after-watermark messages
   count. Only `missing` increments the breaker; verification failures are
   never retried automatically and go to the human queue.
5. Every auto send stores its decision basis (intent, confidence, template/
   knowledge refs, risk flags, gate results) and is replayable.
6. Operator takeover pauses auto reply for that conversation (default 30
   minutes, resumable). With no operator on shift, the engine degrades to
   draft-only; it never sends.

Defaults (configurable): daily cap 200, same-conversation 3 per 90 seconds,
duplicate content to 20 conversations per 24 hours, breaker after 2
consecutive `missing`, takeover pause 30 minutes.

### 5.4 Smart reply suggestions [Shipped — Phase B4]

An operator can ask the PI agent for a reply draft on the open conversation.
This is an operator-initiated suggestion, not auto reply: the human remains
the sender.

- **Draft only.** The agent reads through the four low-risk WeChat read tools
  (`wechat_list_sessions`, `wechat_get_messages`, `wechat_list_contacts`,
  `wechat_search_messages`) and returns one draft. No media tool, no send or
  write tool, and no shell, filesystem, plugin, or browser tools.
- **Hidden, bounded session.** Each request creates one hidden
  `reply_suggest` host session that never appears in any user-facing list or
  search, does not count toward the onboarding session count, and is
  reachable only by Main. (A plugin session scope of All lists and reads
  sessions unfiltered, so it can list and read hidden sessions — a
  deliberate exception.) Bounds: 60 s wall clock covering setup and the
  turn, at most 4 policy-passing tool calls, 1200 output tokens, and a
  2000-character final draft. Cancel and the deadline end a request still in
  setup; it never creates a hidden session afterwards. The session is
  deleted after the run; a startup sweep removes crash leftovers older than
  24 h. Hidden-run model spend is not recorded in host token-usage
  accounting, so usage rollups omit it. Hidden events persist to the
  transcript but are not fanned out to the renderer or the LAN.
- **Preview, never send.** A preview card offers Insert / Regenerate /
  Dismiss; Insert fills the draft and focuses the composer. The same drafting
  path stays available while the guarded send is off or paused; only Send is
  disabled. Nothing is sent automatically — a guarded send still goes through
  the §5 guards, while a draft the operator sends manually in WeChat is
  outside the app's send audit.
- **One global run.** A new request from any conversation cancels the older
  run, whose conversation resolves `WECHAT_SUGGEST_CANCELLED`. Drafts stay
  with their own conversation and never cross.
- **Model.** The WeChat issue model when configured, otherwise the default
  provider/model; no separate setting.

Typed failures render localized copy in the send row, and an exhausted tool
budget blocks further calls but still returns the final draft; the
`WECHAT_SUGGEST_LIMIT` code and its copy are reserved and unreachable in
v1. All nine locales are complete.

## 6. Data model and contracts

### 6.1 Host-core storage [Shipped]

- Schema v38 adds `wechat_operators`, `wechat_shift_log`, and `wechat_audit`
  as one additive batch; fresh init and the v37→v38 migration execute the
  same DDL, take a pre-migration backup, and stamp `user_version` in the same
  transaction.
- The last enabled administrator cannot be demoted or disabled; an
  administrator row always carries a non-empty PIN hash (enforced in the RPC
  and the store).
- Schema v39 adds `sessions.session_kind` (`normal` | `reply_suggest`) as an
  additive column; fresh init and the v38→v39 migration share the DDL and
  the pre-migration backup, and every user-facing session list/search
  filters hidden rows.
- Schema v37 issue tables are unchanged.

### 6.2 Host RPC [Shipped]

`wechat.operators.list/create/update/secret`, `wechat.shift.start/end/current`,
`wechat.audit.append/list`. `secret` is Main-only and returns the hash/salt;
`list` never does. The session surface gains the Main-only hidden-row
contract: `session.create` accepts `kind: "normal" | "reply_suggest"` (the
renderer create IPC rejects any `kind`), and
`session.reapStale({ kind: "reply_suggest", beforeMs })` deletes old hidden
transcripts and returns `{ deleted }`. Auto-reply RPC and policy storage are
**[Planned]**.

### 6.3 Renderer IPC [Shipped]

Sender-asserted channels: `operators.list/verify/touch/lock/create/update/
adminUnlock`, `audit.list`, and the reply-suggest pair
`wechatSuggestReply` / `wechatSuggestReplyCancel` (§5.4). Each channel
forwards one fixed method literal (no generic host passthrough); admin
channels re-check the role in Main; an operator audit read is forced to the
session operator.

## 7. Information architecture [Shipped]

- Boot: full-screen translucent operator gate (setup/select/locked), no close
  path, covered shell inert.
- Rail: on-shift operator chip above the settings gear; the rail keeps only
  the three product destinations and the gear. There is no Monitor
  destination: the read-only issue ledger lives in the conversation side
  panel, and a dedicated Monitor surface remains deferred.
- Conversations: All/Waiting filter with a waiting count; the thread head
  offers the Markdown/JSON/CSV audit export and the media-inclusive HTML
  archive to an on-shift administrator, with Main enforcing the unlocked
  admin window.
- Customers: directory unchanged (auto policy is **[Planned]**).
- Data: operator audit list; an administrator exports the current operator
  filter (newest 500 rows) or the whole issue ledger with evidence as
  Markdown/JSON/CSV.
- Settings: Team & permissions tab (operators, roles, read-only 10/5 lock
  values, recovery note); the WeChat settings page (connection, keys, data
  folder, issue-model setup) renders only behind the unlocked admin window,
  with Main re-checking every connection/key channel; auto-reply settings are
  **[Planned]**.

## 8. Delivery status and remaining phases

Every step is a separate commit series on the integrated branch, default-off
where user-visible, additive contracts only, with its own tests and
regression gates.

### Phase A — identity and read-only foundation [Shipped]

Operator directory v38 and audit ledger; Main sessions with scrypt PINs, role
enforcement, idle/admin windows; full-screen gate, rail identity, Team
settings, Data audit page; deterministic waiting fields and filter.

### Phase B0 — admin settings gating [Shipped]

The WeChat settings page and its connection/key/data-folder IPC channels
require the unlocked admin window; an on-shift operator sees the forbidden
notice, a locked administrator sees the shared unlock card. The conversation
and audit-trail exports join this gate.

### Phase B — send link [Implemented; client input block]

1. Guarded send + watermark verification + audit, behind a default-off flag;
   no retry beyond pre-paste failures.
2. Quota, burst, duplicate limits, persistent breaker, global pause.
3. Data audit detail and export of audit rows **[Shipped P2-1b]**.
4. Real-account send is blocked by the WeChat 4.x input behaviour recorded in
   §5; the guarded path is not a supported operator flow on this client until
   an accepted input channel exists.

### P2-1a — conversation audit export [Shipped]

An unlocked administrator exports one conversation's latest bounded local
window (≤500 messages) from the thread head as Markdown, JSON, or CSV:

- Main owns the admin gate, the bounded data read, the native save dialog,
  the UTF-8 write, and the export audit row; the renderer supplies the
  conversation id, display title, kind, and format only. It never supplies a
  path, operator id, or content.
- The document keeps the parsed quote / merged-forward / app-card / system /
  sticker semantics, turns media rows into labels, and carries no raw appmsg
  XML, remote URL, media bytes, internal media handle, or key material.
- A successful write appends one `wechat_audit` row (`kind=export`,
  `reason=conversation`, operator, conversation id, format, message count);
  message content never enters the ledger. A canceled dialog, an empty
  conversation, or a failed write writes nothing; a failed audit reports the
  saved file without inviting a duplicate.
- The thread head offers the menu to an on-shift administrator; Main requires
  the unlocked-admin window on every call and answers `WECHAT_AUTH_REQUIRED`
  (with an unlock hint) when it has lapsed. The text exports stay text-only;
  the P3-1a HTML archive carries local media. The Excel text format, batch
  export, date-range/per-type media controls, and encryption remain deferred.

### P2-1b — audit-trail export [Shipped]

An unlocked administrator exports the Data page's current operator filter —
all operators or one operator — as Markdown, JSON, or CSV:

- The document covers the newest ≤500 ledger rows with time, kind, resolved
  operator name (raw id fallback, `System` for no operator), status, reason,
  and conversation id. The host list never returns the audit payload, so the
  export cannot carry it.
- Main owns the admin gate, the bounded host read, the save dialog, the UTF-8
  write, and one `wechat_audit` row (`kind=export`, `reason=audit`,
  `target=audit`, format, row count, scope operator). A cancel, an empty
  ledger, or a failed write writes nothing; a failed audit reports the saved
  file without inviting a duplicate.
- The Data page offers the format controls to administrators and a forbidden
  hint to operators. The export inherits the page's filter, so it adds no
  second selection step, and the conversation export stays in the thread head.

### P2-1c — issue-ledger export [Shipped]

An unlocked administrator exports the whole read-only issue ledger (all
conversations) as Markdown, JSON, or CSV from the Data page:

- The document covers the newest ≤500 issues with status, type, severity,
  summary, customers, follow-up/doubt flags, anchors, and the stored bounded
  evidence snippets. It carries no raw message table, tool payload, key
  material, or path.
- Main owns the admin gate, the evidence-including host read, the save dialog,
  the UTF-8 write, and one `wechat_audit` row (`kind=export`, `reason=issues`,
  target, format, count). A cancel, an empty ledger, or a failed write writes
  nothing; a failed audit reports the saved file without inviting a duplicate.
- The Data page export card offers audit-trail and issue-ledger actions under
  the shared format selector; both require the unlocked administrator window,
  and operators see the forbidden hint.

### P3-1a — conversation HTML archive [Shipped]

An unlocked administrator exports one conversation from the thread head as a
single ZIP:

- `index.html` is a self-contained offline viewer (inline CSS/JS, sender/text
  search) and `manifest.json` records resource statuses. The archive covers
  the latest ≤500 messages and collects locally cached images, voices, videos,
  and sender avatars best-effort; a missing, keyless, or over-budget item is
  marked with a stable reason and rendered as a placeholder. Files keep their
  metadata only.
- Media is bounded to 200 MB per archive; a video larger than the remaining
  budget is skipped without being read. A text-only quick preset skips every
  media/avatar read and records the deliberate exclusions in the manifest.
  The HTML carries local relative media only — no remote fetch, raw appmsg
  XML, key material, or filesystem path. The manifest lists ids/statuses but
  never message bodies.
- Main owns the admin gate, the bounded data read, media/avatar collection,
  the native save dialog, the ZIP write, and one `wechat_audit` row
  (`kind=export`, `reason=archive`, message/asset/skipped counts). A cancel,
  an empty conversation, or a failed write writes nothing; a failed audit
  reports the saved file without inviting a duplicate.
- Date ranges, per-type media toggles, file bytes, encryption, and batch
  archives remain deferred.

### Phase B4 — smart reply suggestions [Shipped]

Operator-initiated reply drafts through a hidden, bounded agent session: the
four read-only WeChat tools, 60 s / 4 tool calls / 1200 output tokens,
per-conversation drafts, Insert / Regenerate / Dismiss, drafting while the
guarded send is off or paused, and no automatic send. The read-only
real-account acceptance has not run yet; see §10.

### Phase C — controlled auto reply [Planned]

1. Shadow mode: full decision pipeline writes records, never sends.
2. Direct-chat auto reply with confidence/risk gates, human queue, takeover.
3. Group whitelist with optional @-only and the conservative mention fallback.

### Phase D — extensions [Planned]

Templates/knowledge, customer profile with read-only Moments, additional text
export formats (Excel), richer archive options, daily summary.

## 9. Metrics and guardrails

- Now: shift coverage (every send/update carries an operator), audit
  completeness, waiting-queue latency.
- Target (Phase C): automatic resolution rate, first-response latency,
  human-queue rate and reasons; zero duplicate sends, zero auto sends without
  an on-shift operator, zero verification-missing sends without a queue entry.

## 10. Known gaps and deferred items

These are accepted deferrals and must not be read as implemented:

- Five-attempt/60 s selection lockout and push-based admin expiry (expiry is
  enforced on the next Main call).
- Idle-lock values are fixed at 10/5 minutes; editing remains deferred.
- No quit hook for the shift row; next start closes it as `switch`.
- The waiting direction read is page-bounded N+1 (≤100 single-row reads per
  page/search); batching is a Phase B service follow-up.
- Multi-shard sessions may take the last row of the last shard as "newest";
  this mirrors the pre-existing thread read and is deferred with it.
- Real-account Electron E2E for login/idle lock and the HEVC-degraded image
  path has not run; synthetic coverage exists.
- The real-account read-only smart-reply acceptance has not run; the
  suggestion path is covered synthetically (manager, IPC, view, and locale
  tests).
- The real-account send acceptance ran on 2026-12-11 and failed at the client
  input boundary (§5); no message was sent. The guarded send remains
  default-off and experimental, and the supported operator path is copying
  the smart-reply draft and sending it in WeChat itself. Manual sending in
  WeChat stays outside the app's audit; the actual message is observed in the
  synced thread, so a separate confirmation row is not implemented.
- Hidden smart-reply runs are not recorded in host token-usage accounting
  (no host turn; usage rows are dropped), so their provider spend is
  invisible in usage rollups. Recording it is deferred.
- A crash between the hidden-row delete and the transcript-file removal, or
  a persistence-outbox append still in flight when the drop runs, can
  restore hidden content as a visible `normal` "Recovered session": the boot
  orphan restore and the append-time row recreation both insert the default
  `normal` kind. Tombstone / atomic-delete hardening is deferred.
- Conversation export is covered synthetically (formatter, service gate,
  audit payload, IPC fields, thread SSR, nine locales); real-account Windows
  E2E for the native save dialog and the written file has not run.
- Audit-trail export is covered synthetically (formatter, service gate, scope
  filter, audit payload, IPC fields, Data page SSR, nine locales); the same
  real-account Windows E2E has not run. HTML/Excel, encryption, and filters
  beyond the page scope are deferred.
- Issue-ledger export is covered synthetically (formatter, service gate,
  evidence projection, audit payload, IPC fields, Data page SSR, nine
  locales); real-account Windows E2E has not run.
- The conversation HTML archive is covered synthetically (HTML escaping,
  media/avatar collection, budget skips, text-only exclusions, manifest, ZIP
  entries, audit, IPC, nine locales); real-account Windows E2E for the ZIP
  write has not run. It includes cached images/voices/videos and a text-only
  quick preset, but not file bytes, per-type toggles, date ranges, or
  encryption yet.
- The Markdown/JSON/CSV conversation export carries text and rich semantics
  only; the Excel text format and batch export are deferred.

## 11. Related documents

- [04](04-wechat-private-domain-assistant.md): historical P0 positioning and
  data-path baseline.
- [05](05-wechat-assistant-p1a-data-path.md): host-owned data path, media,
  search, and issue-ledger contracts.
- ADR [0350](../adr/0350-wechat-host-owned-video-streaming.md) and
  [0351](../adr/0351-wechat-issue-engine-read-only.md).
- Implementation plan for Phase A:
  `docs/superpowers/plans/2026-12-08-wechat-team-console-phase-a.md`.
