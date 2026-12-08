# 06. WeChat Team Console (Positioning & Rollout)

- Status: Draft for approval
- Date: 2026-12-08
- Product line: WeChat team console, delivered as a thin fork of PI-Desktop
- Base: PI-Desktop `0.25.0-beta.2` (host protocol v11, storage schema v37)
- Supersedes: the personal, read-only positioning goals and P0 non-goals of
  [04](04-wechat-private-domain-assistant.md) for this product line. The data
  path decisions in [05](05-wechat-assistant-p1a-data-path.md) remain in force.
- Scope: product positioning, identity and permissions, the controlled
  full-auto reply contract, phased small-step delivery, and regression gates.
  This document does not implement production code.

## 1. Positioning

A local customer-service console for a 2–5 person team that shares **one
Windows workstation** and rotates shifts on **one WeChat customer-service
account**.

The product:

- replies automatically to direct chats with common questions, under a
  controlled envelope (default off, scoped, risk-gated);
- routes low-confidence, high-risk, and failed sends to a human queue;
- keeps every outbound send auditable, pausable, and replayable;
- keeps the existing read-only issue ledger as the quality backstop.

It remains a thin fork: one WeChat account per machine, local-first, no
cloud, and the PI agent stack is the only AI runtime.

The value metric is **automatic resolution rate × trustworthiness**, not the
number of features.

## 2. Core loop

```
new inbound message
  → risk/intent classification
  → reply generation (templates + watched issues + history)
  → confidence and risk gate
  → send guards (quota, burst, duplicate, breaker, pause)
  → injection send
  → post-send watermark verification
  → audit record (decision + evidence, replayable)
        ├─ low confidence / high risk → human queue → operator takeover
        │     (auto reply pauses for that conversation) → reply → resume
        └─ verification missing → human queue, never auto-retried
```

The issue ledger (watchlist extraction, follow-up, settlement) stays as it
is today: it catches conversations, complaints, and follow-ups that the
auto-reply loop did not resolve.

## 3. Non-goals

- Multi-machine sync, cloud backend, or shared data across workstations.
- Multiple WeChat accounts on one machine; non-Windows WeChat.
- Automatic replies in groups without an explicit whitelist.
- Unconditional auto-send without confidence/risk gates.
- Moments interactions, KPI dashboards, manager reports, or assignment.
- Three-level RBAC, network login, or a server-side account system.
- Mobile clients.

## 4. Identity and permissions

### 4.1 Roles

| Capability | Admin | On-shift operator |
| --- | --- | --- |
| Auto-reply enablement, scope, group whitelist, templates, limits, breaker reset | yes | no |
| Operator directory and roles | yes | no |
| Export and full audit view | yes | own shift only |
| WeChat connection, keys, data folder | yes | no |
| Takeover, manual send, resolve issues, resume auto | yes | yes |
| View auto decision records for conversations | yes | yes |

Enforcement is authoritative in Electron Main: every admin-only IPC channel
checks the operator session role before calling host or service. Hiding
controls in the renderer is presentation only.

### 4.2 Light login (PIN)

- The app boots into an operator selection screen; the last operator is
  preselected. Selecting an operator with a PIN verifies it locally.
- Admin actions (policy, whitelist, templates, limits, breaker reset,
  operator management, export, connection settings) require the admin PIN
  re-entry, not a full re-login.
- Idle auto-lock returns to the operator selection screen. Defaults:
  operator session 10 minutes, unlocked admin session 5 minutes. Both are
  settings, not hard-coded.
- The rail footer shows the on-shift operator; switching shifts goes through
  the same selection screen.
- PINs are stored in host-core as scrypt hashes (per-PIN salt, 32-byte
  derived key, constant-time compare). PINs never enter logs, audits, or the
  renderer after verification. Five failed attempts lock selection for 60
  seconds (local only).
- Recovery: a forgotten admin PIN can only be reset with OS-level access to
  the machine. The product documents this rather than providing a bypass.
- Security boundary: because the team shares one Windows account, local PIN
  is accountability and misuse prevention, not a defense against someone
  with disk or OS access. Real isolation requires Windows accounts, disk
  encryption, or a server; those are out of scope.

### 4.3 Operator data

Host-core owns the operator directory (storage schema v38):

- `wechat_operators`: id, display name, role (`admin` | `operator`), pin
  hash, pin salt, disabled flag, created/updated timestamps.
- `wechat_shift_log`: operator id, started/ended timestamps, end reason
  (switch, idle lock, quit). Shift log rows are audit metadata, not a
  permission grant.
- Every audit row (section 6.4) carries `operator_id`; rows written by the
  auto-reply engine carry the on-shift operator id when one exists, else
  null (system).

## 5. Controlled full-auto reply

### 5.1 Scope rules

- Default off. Enabling is an admin action and requires an on-shift operator.
- Direct chats are eligible once enabled.
- Groups are eligible only through the group whitelist; a whitelisted group
  may additionally require an @-mention.
- Official accounts, system notices, and messages sent by the account
  itself are never auto-replied.
- A conversation with no inbound message newer than its last outbound
  message is not a reply target.

### 5.2 Decision pipeline

For each eligible inbound message:

1. intent and risk classification (deterministic rules + model);
2. context composition (recent messages, watched issues, templates);
3. reply generation with confidence;
4. gate: confidence threshold, high-risk categories, scope, conversation
   pause state, on-shift presence, limits;
5. send through the guarded injector;
6. post-send verification;
7. audit write.

High-risk categories (refunds, complaints, pricing commitments, personal
data requests, legal threats) always go to the human queue regardless of
confidence.

Mention detection for @-only groups is textual; when it cannot be
determined, the message is not auto-replied and no queue entry is created
(conservative default).

### 5.3 Hard rules (product promises)

1. Default off; enabling is scoped and audited.
2. Low confidence and high-risk categories never auto-send.
3. Daily quota, same-conversation burst limit, duplicate-content limit, a
   persistent breaker (survives restart), and a one-click global pause.
4. Post-send verification uses a pre-send watermark (max sort sequence plus
   the identity set at that sequence). Only strictly-after-watermark
   messages count. Only `missing` increments the breaker; verification
   failures are never retried automatically and go to the human queue.
5. Every auto send stores its decision basis: intent, confidence, template/
   knowledge references, risk flags, gate results. Records are replayable.
6. Operator takeover pauses auto reply for that conversation (default 30
   minutes, resumable). With no operator on shift, the engine degrades to
   draft-only; it never sends.

Defaults (all configurable): daily cap 200, same-conversation 3 per 90
seconds, duplicate content to 20 conversations per 24 hours, breaker after
2 consecutive `missing`, takeover pause 30 minutes.

## 6. Contracts and data (additive)

### 6.1 Read-side additions

- `sessions.list` rows gain `lastMessageIsSend` (boolean) and
  `lastMessageKind` so the renderer can derive the waiting state without
  inference.
- Waiting state is deterministic: last message inbound, not a system
  notice, not an official account. Groups require whitelist or unread > 0
  to appear in the waiting filter.

### 6.2 Host RPC (indicative names)

- `wechat.operators.list/create/update/verify`
- `wechat.shift.start/end/current`
- `wechat.auto.policy.get/set`
- `wechat.auto.decision.list` (read-only decision records)
- `wechat.audit.list` (role-filtered)

### 6.3 Renderer IPC

New sender-asserted channels follow the existing `pi-desktop/wechat/*`
pattern. Admin-only channels re-check the operator role in Main; renderer
never supplies an operator id or role.

### 6.4 Audit record

One audit row per send attempt, policy change, takeover/pause/resume, breaker
reset, export, and shift boundary:

```
id, operator_id, kind, conversation_id?, message_id?, decision_id?,
status, reason_code, payload (bounded), created_at
```

Auto decision records additionally store intent, confidence, model/provider,
template refs, risk flags, gate results, and the verification outcome
(`verified | unverified | missing | unverifiable`).

## 7. IA changes

- Boot: operator selection overlay (last operator preselected; PIN when
  configured).
- Conversations: list filter `All / Waiting / Auto`; thread head shows the
  auto state and on-shift operator; the right panel keeps its issues and
  assistant tabs. The assistant becomes the human-assist/draft view.
- Monitor: existing issue list plus an "Auto-reply run" section: human
  queue, why auto declined, verification failures.
- Customers: profile aggregation plus per-customer/group auto policy
  (whitelist, pause, quiet).
- Data: audit view and export (auto-reply log, resolution metrics, session
  export).
- Settings: "Team & permissions" (operators, roles, idle lock) and
  "Auto-reply" (scope, whitelist, templates, limits, breaker).

## 8. Phased delivery with small steps and regression gates

Every step is a separate branch/worktree, default-off where behavior is
user-visible, additive contracts only, and lands with its own tests and
regression evidence. No unrelated refactors ride along.

### Phase A — identity and read-only foundation

1. **A1 host-core v38**: operators and shift-log tables, migration, store
   tests, store-level permission checks. Gate: `cargo fmt`, `cargo test -p
   host-core --locked`, clippy baseline unchanged.
2. **A2 Main operator session**: verify/list operators, on-shift session,
   idle lock timers, role-checked IPC, scrypt hashing; contract and IPC
   tests. Gate: desktop typecheck, host-core and Main suites.
3. **A3 renderer**: boot selection overlay, rail footer, Team & permissions
   settings, switching and idle-lock behavior; component and interaction
   tests.
4. **A4 audit skeleton**: audit table, write path, role-filtered read, Data
   view shell; audit contract tests.
5. **A5 waiting fields**: `lastMessageIsSend`/`lastMessageKind`, waiting
   filter, deterministic rules; service and controller tests.

### Phase B — send link

1. **B1 guarded send + verification + audit** behind a default-off flag;
   watermark identity-set verification; no retry beyond pre-paste failures.
2. **B2 limits and breaker**: quota, burst, duplicate, persistent breaker,
   global pause; unit tests plus service gates.
3. **B3 Data audit detail**: replay of decision and verification records;
   export of audit rows.

### Phase C — controlled auto reply

1. **C1 shadow mode**: full decision pipeline writes decision records, never
   sends; Monitor's auto-run section shows what would happen.
2. **C2 direct-chat auto reply**: enablement, confidence/risk gates, human
   queue, takeover pause.
3. **C3 group whitelist**: whitelist, optional @-only, conservative mention
   fallback.

### Phase D — extensions

Templates and knowledge base, customer profile and read-only Moments,
session export formats, daily summary.

### Per-step regression policy

- Identify affected surfaces before coding; list the observable behaviors
  preserved or changed.
- Run the narrowest authoritative gates: typecheck, lint, style tokens, the
  affected package suites, host-core tests for schema changes, and contract
  tests for new channels.
- Electron E2E only for real cross-process behavior (login/idle lock,
  injection + verification, role-checked IPC); record task-candidate and
  PR-integration evidence separately.
- Keep the known environment baselines documented; never report a skipped
  command as passing.
- Each step states its rollback: feature flag off for behavior, additive
  schema forward-only (no destructive migration), and no dependency on
  uncommitted work.

## 9. Success and guardrail metrics

- Automatic resolution rate; first-response latency; human-queue rate and
  reasons; takeover count; issue ledger close rate.
- Guardrails: zero duplicate sends, zero auto sends without an on-shift
  operator, zero sends failing verification without a queue entry, verified
  ratio of auto sends, audit coverage (every send has a record).

## 10. Risks

- **UIA injection stability** across WeChat builds: guarded send, watermark
  verification, no blind retries, breaker, manual fallback.
- **Wrong-recipient sends** in groups: whitelist plus @-only plus burst
  limits.
- **Platform/compliance**: auto-reply is user-enabled on the user's own
  account; defaults are conservative and the app documents the risk.
- **Local PIN misuse**: accountability only; documented OS boundary.
- **Read races** during decryption/monitoring: keep the existing read-only
  service contract; verification reads must tolerate `unverifiable`.

## 11. Defaults (settings, changeable)

- Idle lock: operator session 10 minutes; unlocked admin session 5
  minutes.
- Audit retention: 90 days, pruned beyond; export remains available.
- Knowledge sources: reply templates plus watched issues. A document
  knowledge base is Phase D.
- Session export formats: TXT, HTML, and JSON with attachment references
  only (no embedded media), matching the Data page contract.
