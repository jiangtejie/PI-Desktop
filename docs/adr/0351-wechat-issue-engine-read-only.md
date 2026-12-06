# ADR 0351: A read-only WeChat smart-issue engine is owned by host-core state and orchestrated by Main

- Status: Accepted (L1 read-only implementation complete; merge pending)
- Date: 2026-12-06
- Related: [L1 design](../superpowers/specs/2026-12-06-wechat-issue-engine-l1-design.md), [P0 specification](../spec/01-product/04-wechat-private-domain-assistant.md), [P1-A data path](../spec/01-product/05-wechat-assistant-p1a-data-path.md), [ADR 0348](0348-wechat-data-service-ownership.md), [ADR 0349](0349-host-owned-wechat-tool-provider.md), [data storage](../spec/03-runtime/04-data-storage.md)

## Context

The connected Conversations workbench shows parsed WeChat history but
does not tell the operator what needs action. The source domain project
(`syd`) proves a group-issue closed loop: incremental message windows,
LLM extraction with a rule fallback, a persisted issue state machine,
rule-based follow-up and auto-close, and a per-group issue panel.

L1 brings that loop to the product as a **read-only** feature for a
user-curated watchlist. The work intersects three frozen boundaries at
once:

- **Persistence.** PI application SQLite is owned exclusively by Rust
  host-core (ADR 0002 / D002). Issue state is queryable, filterable
  application state, not a derived cache.
- **WeChat reads.** The WeChat Data Service (ADR 0348) is the only
  WeChat reader and stays read-only in this phase.
- **AI execution.** The PI agent stack is the only model path; the data
  service never calls a model, and the renderer never executes
  extraction.

The question is where issue state lives, who orchestrates extraction,
and what the read-only guarantee means.

## Decision

1. **Host-core owns issue state.** Schema v37 adds three account-scoped
   tables — `wechat_watch_sessions` (watch flag plus the per-session
   read watermark and last analysis trace), `wechat_issues` (the
   `open` / `done` / `stalled` / `archived` state machine), and
   `wechat_issue_evidence` (bounded anchors with sender and snippet).
   No other database or store is introduced; issue state follows the
   frozen SQLite ownership model and the existing migration, backup,
   and scoping conventions.
2. **The data service gains exactly one read.** `messages.since`
   returns mapped messages strictly newer than a watermark, oldest
   first, with a `truncated` flag when the bounded reader window cannot
   promise completeness. It changes no vendor reader SQL and adds no
   write, send, or UI-automation path.
3. **Electron Main orchestrates the engine.** A background engine in
   Main (precedent: the scheduled runner) polls watched conversations
   every 60 s and settles open issues every 2 minutes; it owns the
   timers, the serialized passes, the abort on stop, and the manual
   analysis entry point. Main derives the per-account scope itself
   (`sha256` of the normalized WeChat data root, first 32 hex) and
   never accepts it from the renderer.
4. **The RPC surface is split by trust.** The renderer may call
   `wechat.issues.list`, `watch.list`, `watch.set`, and `setStatus`
   with operator transitions only (`open`, `done`, `archived`); the
   engine-only `state.get` / `state.set` / `upsert` stay on the
   Main-to-host path. Stalled transitions, auto-done flags, follow-up
   stamps, and every issue upsert are not renderer-writable. The
   engine's settle writes additionally carry an `expectedStatus`
   precondition (engine-only; the renderer channel never forwards it)
   so a transition the operator already made turns the settle write
   into a no-op instead of being overwritten.
5. **`@pi-desktop/agent-runtime` performs the model call.** The engine
   uses the same one-shot completion helper and provider binding as the
   assistant; the LLM extracts and proposes merges, while deterministic
   rules own follow-up, auto-close, and stalling. The engine never
   imports a provider SDK, keeps its own store, or bypasses usage
   accounting.
6. **The engine is off by default and costs zero model calls while
   off.** With `AppSettings.wechatIssues.enabled` false, both timer
   passes exit before any issue read or provider resolution, and manual
   analysis fails closed with `WECHAT_UNSUPPORTED`. Turning the switch
   on is the only way to run an extraction, including a one-off manual
   analysis.
7. **Read-only stays enforced at every layer.** No WeChat database is
   written, no message is sent, and no UI automation runs. Message
   bodies of watched conversations — and of the one conversation an
   operator explicitly analyses — may reach only the operator's
   configured provider, through the same consent and accounting
   boundary as the assistant; logs and analysis stamps keep stable
   codes and counts, never bodies.
8. **Sending and UI automation are explicitly out of scope.** L1 ships
   no outbound path. Any future send, reply automation, or
   window-injection path requires a separate ADR and design with its
   own approval, audit, rate-limit, and irreversibility analysis; it
   must not be added incrementally to this engine.

## Consequences

- Issue state survives reconnects, key replacement, and restarts, and
  is scoped per account hash; a moved or replaced data root starts a
  new scope rather than mixing accounts.
- Provider outages pause the affected conversation without losing
  progress: a failed pass (including a model call past its per-call
  deadline) keeps the watermark, records a stable error stamp on the
  watch row for debugging, and retries on the next poll. The panel's
  alert covers IPC failures (refresh, watch write, status write, or
  analyse) with its analysis action; the watched-empty state also
  surfaces the stored automatic-pass `lastError` as a muted line, and
  the alert stays reserved for IPC failures.
- Because the switch gates manual analysis too, enabling the section is
  a prerequisite for any one-off extraction. That is the price of
  "off means zero model calls".
- The engine adds a second timer group and a second Main-side consumer
  of the WeChat service; both are fixed-cadence and serialized, so an
  idle watchlist costs no model calls and the message reads stay
  bounded.
- Host-core grows one RPC family and three tables (schema v37
  migration with a v36 backup); the renderer grows one typed client
  and one panel destination.
- Issue retention is simple by construction: archived rows are kept in
  the table and the panel has no archived view in L1, so reopening an
  archived row stays an RPC capability; evidence is trimmed to the
  newest 50 rows per issue on upsert.
- L2 automation, L3 knowledge, and L4 sending remain unapproved; this
  ADR does not pre-approve them.

## Alternatives

- **Keep issue state in the data service's `wechat.db`.** The service
  would then own queryable application state, split issue state from
  the permission/audit boundary, and contradict the derived-store
  rule in ADR 0348. Rejected.
- **Run extraction in the renderer.** Violates the unprivileged
  renderer boundary and would put provider calls and message content
  on the wrong side of it. Rejected.
- **Rule-only extraction without a model.** Keyword rules alone miss
  most real issues; they remain the closure authority and the failure
  fallback, not the extraction engine. Rejected for L1.
- **Ship sending in the same slice.** Outbound sending is
  irreversible, needs approval/audit/rate limits, and gets its own
  ADR; folding it in would hide a high-risk capability inside a
  read-only feature. Rejected.

## Follow-ups

- L2 automation and approvals (per-conversation `off / suggest / auto`
  policy) built on the PI permission model.
- L3 knowledge and per-conversation rules.
- L4 outbound sending: a separate ADR with the window-injection and
  post-send verification pipeline.
- Real-account visual validation of the evidence jump and the watch
  flow (fixture and component coverage exist today).
