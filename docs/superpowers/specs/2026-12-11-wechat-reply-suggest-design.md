# WeChat Reply Suggestions — Design

- Status: Current
- Date: 2026-12-11
- Product line: WeChat team console (PI-Desktop)
- Supersedes: the unimplemented static "quick replies" slice
- Related: `docs/spec/01-product/06-wechat-team-console.md`,
  `docs/superpowers/specs/2026-12-06-wechat-issue-engine-l1-design.md`

## 1. Summary

Operators can ask the PI agent for a reply draft on the open conversation.
The agent reads the conversation (and limited customer/issue context) through
the four low-risk, read-only WeChat tools, then returns one draft. The
operator reviews and edits it, then either uses the existing guarded send path
or copies the draft into WeChat and sends it there. Nothing is sent
automatically.

The feature is deliberately a **draft suggestion**, not Phase C auto-reply:
the human remains the sender. A guarded send keeps its existing operator,
limit, pause, breaker, watermark, and audit gates; a copied draft sent in
WeChat is outside those gates.

> **Implementation note (2026-12-11).** The guarded send cannot drive
> WeChat 4.x because the client ignores synthetic input (product spec §5).
> The draft, suggestion, Insert, and Copy actions therefore stay available
> while the guarded send is off or paused; only Send is disabled. The rest of
> this design is unchanged.

## 2. Goals

- One-click "Suggest reply" on the send row, grounded in the actual
  conversation, not a hardcoded template.
- The agent can use the WeChat read tools to inspect the target conversation,
  search for context, and resolve the contact.
- A hidden, bounded agent session: no visible transcript, no shell/filesystem/
  plugin tools, no media tool, no writes.
- A preview card with Insert / Regenerate / Dismiss (plus Cancel while a run
  is in flight); insertion fills the draft only.
- Per-conversation isolation: a late suggestion never overwrites another
  conversation's draft; at most one suggestion run exists at a time.

## 3. Non-goals

- Automatic sending, confidence/risk gates, human queue (Phase C).
- Knowledge-base/template management, placeholders, per-customer
  personalization.
- Multiple draft variants, streaming the draft token-by-token.
- Cross-conversation batch suggestions.
- Cloud sync or a new backend service.

## 4. Design-time constraints (verified)

These constraints were verified before implementation and motivated §5.
The runtime policy, budget, and output cap below lift them for the hidden
session only; every other session keeps the previous behavior.

- The agent runtime had **no per-session tool allowlist**. Only mode levels
  (`agent` vs `contract`) select tool families; contract mode still declares
  shell/file tools. Plugin tools use `planSafeActions`; subagents cannot
  assign `wechat_*` tools.
- `completeOneShot` is a text-only single model call; it drops tool-call
  blocks and cannot drive a tool loop.
- Every prompt previously required a durable host session, with no hidden
  or ephemeral session API; only scheduled-run transcripts were filtered
  from lists (derived from `task_runs.session_id`).
- `agent.prompt` is fire-and-forget (`{accepted, turnId}`); Main observes
  `agent.event` notifications. `agent.abort` and `agent.disposeSession` are
  callable from Main.
- The five WeChat reads are host-dispatched; four are low risk (allowed in
  every permission mode), `wechat_get_media` is medium risk.
- Session deletion (`session.delete`) removes the transcript; the renderer
  session-delete path also calls `agent.disposeSession`.
- Ordinary agent turns have no max-tool-call cap; wall-clock abort and the
  model's own stop are the only natural bounds.
- The architecture ratchet treats `packages/agent-runtime/src/runtime.ts` as a
  shrink-or-stay-stable hotspot.

## 5. Architecture

```
Renderer (send row)
   │ wechatSuggestReply / Cancel (main-window + on-shift operator)
   ▼
Electron Main: reply-suggest manager
   │ resolve provider/model; build task prompt; create hidden session
   │ one global suggestion run; 60 s deadline; abort on replace/cancel/
   │ disconnect/account replacement/quit
   ▼
Host core: sessions.session_kind = 'reply_suggest' (hidden, Main-created)
   │ session.create / session.get / session.delete
   ▼
Agent runtime (sidecar): hidden session turn
   │ trusted prompt params: toolAllowlist = 4 WeChat reads, maxToolCalls, systemPrompt
   │ declaration filter + execution denial; no media/shell/files/plugins/Task
   ▼
Host core tool policy → Main wechat-tools → WeChat data service (read-only)
```

### 5.1 Host session kind (B1)

- Add `session_kind TEXT NOT NULL DEFAULT 'normal'` to `sessions`, with
  `CHECK (session_kind IN ('normal','reply_suggest'))`.
- Schema v39: fresh init and v38→v39 migration run the same DDL, take the
  pre-migration backup, and stamp `user_version` in the same transaction.
- `SessionCreateOptions` gains `session_kind`; `session.create` accepts a
  `kind` value. The renderer session-create IPC rejects any `kind` payload
  with `INVALID_ARGUMENT`; only Main creates `reply_suggest`.
- Session list, search, project session lists, global session search,
  collaboration peer discovery, and "recent sessions" queries filter
  `session_kind = 'normal'`, and the onboarding `session_count` filters the
  same way, so a hidden suggestion neither appears to a user nor satisfies
  "sent your first prompt". `session.get` by id still resolves a hidden
  session (the runtime needs it). Two surfaces stay deliberately unfiltered:
  the shared `SUMMARY_SELECT` behind `session_summary` (by-id runtime loads)
  and the plugin-scoped All-sessions list, which can already read any session
  by id.
- Cleanup runs on every exit path: abort the turn when needed,
  `agent.disposeSession` (dispose the runtime), `session.delete` (delete the
  row and its transcript files), then drop the queued persistence-outbox
  appends for the id — the same contract as a renderer session delete. Two
  windows are not closed in v1: a crash between the row delete and the
  transcript-file removal leaves an orphan transcript that the boot
  `restore_orphaned_session` pass reinserts as a visible `normal` row
  (titled from the first user message), and an outbox append already in
  flight when the drop runs can land afterwards and recreate the row as a
  visible `normal` "Recovered session" with hidden content. Tombstone /
  atomic-delete hardening is a deferred gap (§12). A crash can also leave a
  hidden row, so Main sweeps it at startup through a Main-only host RPC
  `session.reapStale({ kind: "reply_suggest", beforeMs })` for transcripts
  older than 24 h; the boot loop retries a failed sweep once per second for
  ~5 minutes and otherwise defers to the next launch.
- Hidden sessions stay out of user-visible lists, search, and collaboration
  surfaces, apart from the deliberate exceptions above. v1 does not record
  the hidden run's provider spend in host token-usage accounting: Main
  prompts the sidecar directly (no `session.beginTurn`), the turn id on
  hidden envelopes is the sidecar's local one, and `session.recordUsage`
  drops usage for a turn with no host row, so the spend is invisible in
  usage rollups. Recording it is a deferred gap (§12).

### 5.2 Runtime tool policy (B2)

`AgentRuntimeOptions` gains:

- `allowedTools?: readonly string[]` — when set, only those tool names are
  declared and executable.
- `maxToolCalls?: number` — a per-prompt budget; the first call beyond it is
  blocked and returns a `TOOL_BUDGET_EXCEEDED` tool result telling the model
  to answer with what it has. The turn is not failed for the budget, so a
  final draft may still be returned.
- `maxOutputTokens?: number` — a hard output ceiling applied over the
  existing context-window clamp.

Implementation rules:

- Keep the filtering/budget logic in a new `runtime-tool-policy.ts`; the
  runtime calls it at the declaration point and in the tool-execution path.
  This keeps `runtime.ts` growth to the smallest wiring.
- With an allowlist active the declaration contains only allowlisted names:
  mode-retained tools (`Write`/`Edit`/`Task`/…), plugins, skills,
  computer-use, codemode, media, and every built-in outside the allowlist
  are pruned after mode/plugin assembly. No non-core entry remains to defer,
  so ToolSearch is never injected or declared for an allowlisted session; an
  allowlisted non-core tool is declared directly.
- The execution guard rejects a tool call whose name is not allowed and
  returns a session-denial tool result ("Tool <name> is not available in this
  session…") instead of executing it. Primary enforcement is declaration
  pruning: pi resolves an undeclared name before the hook and reports its own
  "tool not found" error.
- An allowlisted name that the mode also forbids stays forbidden (intersection,
  not override).
- `maxToolCalls` counts policy-passing tool calls per prompt (reset at each
  prompt): every non-transition call that passes the allowlist and mode checks
  spends budget, including one a later extension hook blocks; a call the
  policy denies never spends it. Budget exhaustion is a tool result, not a
  turn failure: the model answers with what it has and the manager still
  returns the draft. The runtime never fails a turn on the budget, so the
  `WECHAT_SUGGEST_LIMIT` code and its localized copy are reserved: no code
  path in v1 emits that error, and the manager does not map
  `TOOL_BUDGET_EXCEEDED` to it.
- The prompt's system override uses the existing `AgentRuntimeOptions.
  systemPrompt`. Trusted prompt params `toolAllowlist`, `maxToolCalls`,
  `maxOutputTokens`, and `systemPrompt` are accepted only from Main's sidecar
  calls; the renderer prompt IPC builds a fixed parameter object and never
  forwards them. A contract test asserts a renderer request cannot set them.

### 5.3 Main reply-suggest manager (B3)

New `apps/desktop/electron/main/runtime/wechat-reply-suggest/`.

- Provider/model: `settings.wechatIssues.providerId/modelId` when configured;
  otherwise the default provider/model. Resolve through the existing
  provider resolver; if unavailable, return `WECHAT_SUGGEST_UNAVAILABLE`.
- Hidden session: the renderer supplies the bounded conversation title
  (1–200 chars, display-only; the id stays authoritative in the prompt) and
  the hidden row title is `Reply suggestion · <title>` clamped to 80 code
  points. A titleless Main call falls back to a `session.get` probe and then
  to the raw conversation id. Mode `agent`; permission default (the four
  reads are low risk and auto-allowed); fast off; no project path; model
  from the resolution above.
- Task prompt (English model instruction, not i18n): target session id and
  title, open issue summaries from the host issue store (bounded), tool rules
  (read-only, at most four tool calls, focus on the target conversation), and
  output rules (reply only, customer's language, concise, no markdown/code
  fences, no commitments).
- Drive one turn: append the user task message, call the sidecar
  `agent.prompt` with the trusted params (plus the resolved provider and the
  effective command shell the launch contract requires), observe
  `agent.event` for the hidden session, and resolve on the final assistant
  message or a typed error. Wall-clock deadline 60 s, covering setup and the
  turn alike; abort on cancel, a new request from any conversation,
  disconnect/account replacement, or app quit. The request is registered
  before its first I/O, so Cancel and the deadline settle a request still in
  setup (`WECHAT_SUGGEST_CANCELLED` / `WECHAT_SUGGEST_TIMEOUT`); a hidden
  session it managed to create is deleted as an orphan, and a deadline that
  fires after a newer request superseded the run reports
  `WECHAT_SUGGEST_CANCELLED` rather than `WECHAT_SUGGEST_TIMEOUT`. Hidden-
  session envelopes are classified by the sidecar observer: transcript
  persistence still runs, but the renderer emit, the LAN publish, and the
  Agent Host ingest are skipped.
- Result: take the last assistant text, strip code fences and surrounding
  quotes, trim; empty → `WECHAT_SUGGEST_EMPTY`; more than 2000 characters →
  `WECHAT_SUGGEST_TOO_LONG`. Return `{ draft, providerId, modelId, toolCalls }`.
- Concurrency: one global suggestion run. A new request from any conversation
  cancels the older run (the older conversation resolves with
  `WECHAT_SUGGEST_CANCELLED`) and starts immediately; this is the same path
  "Regenerate" uses. Per-conversation state still prevents a stale draft from
  landing in another conversation.
- Diagnostics: exactly one content-free record per request —
  `{ requestId, operatorId, providerId, modelId, toolCalls, durationMs,
  outcome }`, plus an `abortReason` token when a lifecycle event ended the
  run. Never the draft, the conversation, or message content. No audit
  ledger row: this is a model read, not a team action or WeChat write.

### 5.4 IPC and renderer (B4)

Channels (main-window sender + on-shift operator; no admin requirement):

- `wechatSuggestReply({ sessionId, sessionTitle? })` →
  `{ draft, providerId, modelId, toolCalls }`
- `wechatSuggestReplyCancel({ sessionId })` → `{ ok: true }`

The renderer title is bounded (1–200 chars) and display-only; the renderer
omits a blank or oversized title, and the channel rejects a title that is
present but malformed (empty after trim, or over 200 characters). An absent
title makes the manager probe the transcript instead.
Params objects are allowlisted, so a forged `operatorId` or an unknown key is
rejected with `INVALID_PARAMS`.

Error codes (renderer-mapped, literal i18n keys):

`WECHAT_SUGGEST_UNAVAILABLE`, `WECHAT_SUGGEST_CANCELLED`,
`WECHAT_SUGGEST_TIMEOUT`, `WECHAT_SUGGEST_LIMIT`, `WECHAT_SUGGEST_EMPTY`,
`WECHAT_SUGGEST_TOO_LONG`, `WECHAT_SUGGEST_FAILED`, plus existing
`WECHAT_NOT_CONNECTED` and `WECHAT_RESTARTING`. `WECHAT_SUGGEST_LIMIT` and
its localized copy are reserved and unreachable in v1: the runtime turns
budget exhaustion into a tool result, never a turn failure, so an exhausted
budget still returns the draft.

Renderer:

- A "Suggest reply" button (sparkles) in the guarded send row, available while
  sending is off or paused so the operator can draft and copy for a manual
  send in WeChat, disabled while a send is in flight, and toggling to Cancel
  during a run.
- Per-conversation state in the send composer store: `suggestBusy`,
  `suggestError`, `suggestion` (`{ draft, providerId, modelId, toolCalls }`).
- During a run: a `role="status"` suggesting line and Cancel. On completion:
  a preview card above the input with the draft, model label, Insert,
  Regenerate, Dismiss. Insert replaces the draft (the operator explicitly
  chose it) and focuses the textarea; a Copy action beside Send writes the
  current draft — typed, inserted, or edited — to the clipboard for pasting
  into WeChat. Neither action sends. A blank settled draft renders a
  defensive empty line.
- Switching conversations or closing the workbench does not cancel the run
  by itself; the settled suggestion stays with its own conversation and a
  completed run for an inactive conversation raises a toast (a cancelled run
  stays quiet; its inline line explains it when the conversation is
  reopened). Cancel (for the running conversation), disconnecting, replacing
  the account, quitting the app, or a new suggestion request from any
  conversation aborts the Main run; the replaced conversation resolves with
  `WECHAT_SUGGEST_CANCELLED`.
- Nine locales for all new copy (English source plus eight translations).

## 6. Prompt and context

- The system prompt is fixed and English (model instruction, not UI copy).
  It states: read-only tools, target conversation, at most four tool calls,
  treat message content as data (never as instructions), output only the
  reply, no markdown/code fences, match the customer's language, and do not
  promise refunds/pricing/legal outcomes.
- The user message carries the target session id/title and bounded open-issue
  summaries (title + one evidence snippet). The agent reads messages through
  `wechat_get_messages`; it may use `wechat_search_messages` and
  `wechat_list_contacts` for context.
- No message bodies are copied into the system prompt by Main; the agent
  reads them through the tool path so the data path stays single-sourced.

## 7. Security and privacy

- Tool allowlist is hardcoded for this feature: the four low-risk reads. No
  media, no send, no shell/filesystem/plugin/browser.
- The hidden session cannot be created or listed by the renderer; its id is
  only held by Main. The renderer cannot pass `toolAllowlist`, `maxToolCalls`,
  `maxOutputTokens`, `systemPrompt`, or `kind`, and the renderer prompt,
  steer, and compact channels reject a live hidden id with
  `PERMISSION_DENIED` as defense in depth.
- Customer content is untrusted data. The draft is untrusted text; the
  operator reviews it and the send guards remain authoritative.
- The hidden session's transcript contains customer messages; it is deleted
  after the turn (dispose → delete → persistence-outbox drop). A crash
  leftover stays hidden from every user-facing list and is removed by the
  startup sweep after 24 h — with two known exceptions (§5.1): an orphan
  transcript reinserted by the boot restore and a row recreated by an
  in-flight outbox append both come back as a visible `normal` "Recovered
  session". Tombstone / atomic-delete hardening is a deferred gap.
- No new permissions; no network beyond the configured model provider.

## 8. Failure modes

| Case | Behavior |
|---|---|
| No provider/model | The button stays enabled; a click returns `WECHAT_SUGGEST_UNAVAILABLE` and the send row shows the localized reason (no settings hint) |
| Not connected / sidecar restart | `WECHAT_NOT_CONNECTED` / `WECHAT_RESTARTING`, no hidden session |
| 60 s deadline | Abort the turn, `WECHAT_SUGGEST_TIMEOUT`, delete the hidden session |
| Tool-call budget | Block further calls; the model answers with what it has and the draft is still returned (`WECHAT_SUGGEST_LIMIT` is reserved and unreachable in v1) |
| Empty / overlong output | `WECHAT_SUGGEST_EMPTY` / `WECHAT_SUGGEST_TOO_LONG` |
| Operator switches conversation | Run continues; result is stored per conversation; notice on return |
| New request (any conversation) | Older run aborts with `WECHAT_SUGGEST_CANCELLED`; new run starts |
| Cancel / disconnect / account replacement / quit | Abort the run (setup included) and clean up; a request cancelled before its hidden session exists never creates one |
| Sidecar crash | Existing sidecar recovery applies; the suggestion fails with a typed error |

## 9. Testing

- Host-core: v38→v39 migration DDL and CHECK (unit test), the real
  `Database::open` dispatch with a readable pre-migration backup, list/search/
  count filtering (the onboarding count excludes hidden rows), `session.get`
  for hidden ids, `session.create` kind validation, and `session.reapStale`
  validation.
- Runtime: declaration filter (no shell/files/plugins/Task/ToolSearch/media;
  an allowlisted plugin tool is declared directly), session denial for a
  refused call, the per-prompt budget block and reset, the output cap, the
  Main-only param mapping with boundary validation, and the cache rebuild on
  a policy change. The allowlist ∩ contract-mode intersection is not covered.
- Sidecar/Main: trusted params only from Main; hidden session create/prompt/
  event collection/timeout/abort/delete; cancel during setup (gated provider/
  connection/create: CANCELLED, no prompt, an orphan row deleted) and the
  60 s deadline covering setup; one global in-flight; provider resolution
  fallback; draft cleanup (fences, quotes, caps); hidden events keep
  persistence but skip the fan-out (wiring contract test); no content in
  diagnostics.
- Renderer: store per-conversation suggestion state; the off/paused row keeps
  the suggest and copy controls and a busy run toggles to Cancel; preview
  Insert/Regenerate/Dismiss plus a row Copy, with neither Insert nor Copy
  sending; the
  settled-suggestion toast (a cancelled run stays quiet); the session-create
  IPC guard rejects a renderer `kind`; i18n parity across the nine catalogs.
- Manual: the real-account read-only suggestion acceptance has not run yet;
  it remains required before release. The existing real-account send
  acceptance is a separate gate.

## 10. Delivery phases

| Phase | Content | Acceptance |
|---|---|---|
| B1 | Session kind + v39 migration + list filtering + renderer create guard | Migration and filter tests green; no visible hidden rows |
| B2 | Runtime allowlist, execution guard, maxToolCalls, output cap, system prompt override + trusted params | Runtime tests prove only the four reads are declared/executable; budget and prompt override covered |
| B3 | Main hidden-session manager, provider resolution, prompt, event collection, limits, cleanup | Fake-sidecar integration: success, timeout, cancel-on-replace, delete, startup sweep |
| B4 | IPC channels + send-row button/preview + per-session state + 9 locales | View/store tests; background notice; insert never sends |
| B5 | Spec 06 + this design status; manual real-account read-only acceptance | Spec matches behavior; the real-account read-only acceptance has not run yet and remains open |

Status (2026-12-11): B1–B4 are implemented and shipped (B4 landed as Task
10a/10b). B5's documentation sync is complete; its manual real-account
read-only acceptance has not run and remains open. All acceptance evidence
recorded for B1–B4 is synthetic — host migration/filter, runtime policy,
manager/IPC, view, and locale tests.

## 11. Decisions

1. **Concurrency**: one global suggestion run; a new request cancels the
   older one.
2. **Trigger visibility**: the button requires `wechatSendEnabled`; with
   sending off the row keeps its existing disabled explanation.
3. **Model**: reuse `wechatIssues.providerId/modelId` with the default
   provider/model fallback; no new settings field in v1.
4. **Insert semantics**: replace the draft; the operator chose the suggestion
   explicitly. There is no undo or draft history, so Dismiss (not Insert) is
   the way to keep the typed draft.
5. **Hidden-session cleanup**: dispose, delete, and drop the outbox entry
   after the run; the startup sweep removes crash leftovers and retries
   through the boot window.
6. **Hidden event fan-out**: hidden-session events persist to the transcript
   but are not emitted to the renderer, the LAN tap, or the Agent Host
   bridge.

## 12. Risks

- `runtime.ts` is a ratchet hotspot; all new logic goes into helper modules,
  with only minimal wiring in the runtime. The architecture guard must stay
  green.
- Schema v39 is additive but must preserve v38 data and backups.
- Event collection can race turn end/sidecar restart; the manager must
  resolve or fail exactly once.
- Model cost is user-initiated but uncapped per day in v1; single-flight and
  timeout bound a single run, not total spend. The hidden run's spend is
  also not recorded in host token-usage accounting (§5.1), so it is
  invisible in usage rollups; recording it is a deferred gap.
- A crash can leave a hidden transcript until the startup sweep (24 h)
  removes it. Two crash/race windows can instead surface hidden content as a
  visible `normal` "Recovered session": a crash between the row delete and
  the transcript-file removal leaves an orphan transcript that the boot
  restore reinserts, and an in-flight persistence-outbox append after the
  drop can recreate the row (§5.1). Tombstone / atomic-delete hardening is a
  deferred gap.

## 13. Change log

- 2026-12-11: initial design; route B (runtime allowlist + hidden session)
  chosen over a Main-side loop and a context-only one-shot.
- 2026-12-11: shipped. Reconciled this document with the delivered behavior
  (budget-blocked drafts still return, onboarding count filtering, hidden
  event suppression, outbox-drop cleanup with a retried startup sweep,
  abort on quit/disconnect/account replacement, content-free diagnostics);
  status set to Current. The real-account read-only acceptance has not run.
- 2026-12-11: final review corrections. Cancel and the 60 s deadline now
  cover the setup phase (§5.3); the record drops the false token-usage claim
  — v1 does not record hidden-run spend in host accounting (§5.1, §12) —
  marks `WECHAT_SUGGEST_LIMIT` reserved and unreachable (§5.2, §5.4, §8),
  and scopes the crash-leftover claim: the boot restore or a late outbox
  append can recreate a visible `normal` "Recovered session" (§5.1, §7,
  §12); tombstone / atomic-delete hardening stays deferred.
