# ADR 0349: Host-owned WeChat tools dispatch through a shared desktop bridge

- Status: Accepted (P1-A implementation complete; merge pending)
- Date: 2026-12-04
- Related: [P1-A design](../spec/01-product/05-wechat-assistant-p1a-data-path.md), [P0 specification](../spec/01-product/04-wechat-private-domain-assistant.md), [ADR 0348](0348-wechat-data-service-ownership.md), [tools and permissions](../spec/03-runtime/03-tools-and-permissions.md)

## Context

The P0 spike proved the WeChat Data Service, the utility-process
boundary, read-only path scope, key preflight, sessions/messages, and
image/voice media. It did not prove a model-initiated tool call through
host-core, and its agent tool was a fixture plugin tool. The P1 product
must expose read-only WeChat data to the PI agent without making the
plugin system the carrier for core data or creating a second
permission, approval, persistence, or execution path.

The current code has no tool-provider abstraction. Built-in tools are
declared in `packages/agent-runtime/src/runtime.ts`, classified and
authorized in `crates/host-core/src/permissions.rs`, admitted by
`crates/host-core/src/tool_budget.rs`, and dispatched from
`crates/host-core/src/rpc/mod.rs`. The scheduled-tools family is the
closest precedent: a Rust domain module, an agent-runtime declaration
module, and single-point wiring.

Desktop-dispatched tools already exist for plugins and MCP servers.
Host-core sends a notification, waits for Electron Main to answer, and
enforces a 150 s desktop-dispatch budget. Main applies the turn
cancellation/dispatchability gate before executing. A new WeChat path
must not copy that machinery and drift from it.

## Decision

1. **Three native tools.** P1-A exposes `wechat_list_sessions`,
   `wechat_get_messages`, and `wechat_get_media`. They are declared as
   native tools in `packages/agent-runtime` and as definitions in a new
   host-core `wechat_tools` module. The plugin system is not the
   carrier.
2. **Host-core owns policy.** Host-core classifies list/get messages as
   low risk and media as medium, admits the two read tools in Plan/Goal,
   denies media there, and uses the read budget rather than the plugin
   budget. Risk, approval, and audit remain in host-core.
3. **One shared desktop bridge.** Host-core dispatches WeChat tools
   through the same desktop-dispatch semantics as plugin/MCP tools:
   execution id, turn id, tool-call id, cancellation, dispatchability,
   timeout, and error mapping. The pending/timeout helper is shared;
   P1-A does not add a parallel permission or execution path.
4. **Main is a thin forwarder.** Main maps a validated
   `wechat.execute` request to the data service's bounded agent-tool
   methods, converts a thumbnail to an image content block, and returns
   the result. Main does not parse WeChat domain data.
5. **The service owns data shaping.** The data service exposes
   `tools.list_sessions`, `tools.get_messages`, and `tools.get_media`
   with the P1-A limits. It returns metadata plus at most a 256 KiB
   image thumbnail; voice and video payloads are not sent to the model.
6. **Connection and secrets are host-owned.** A connection record lives
   in host-core `kv('wechat','connection')`; key-ring and image-key
   values live in versioned host `SecretStore` refs. The renderer never
   receives key values and cannot supply an arbitrary path. A candidate
   service verifies page-1 HMAC before promotion; a failed candidate
   does not overwrite or stop the live connection.
7. **The spike path is removed.** The `spike.wechat` plugin, plugin-tool
   probe, and spike environment variables are retired from the product
   path. Fixture mode remains test-only.

## Consequences

- Host-core remains the single policy and approval authority; the data
  service remains the single WeChat data owner.
- A model-initiated WeChat tool call becomes testable through the
  existing mock-provider and desktop-dispatch harnesses.
- The change touches host-core `rpc/mod.rs`, the agent-runtime tool
  list, and Main supervision. New code lives in dedicated modules; the
  existing hotspots grow only by thin wiring and must pass the
  architecture check.
- Tool declarations exist in TypeScript and Rust, following the
  scheduled-tools precedent. A parity test is required to prevent
  drift.
- The host `SecretStore` currently uses `file_fallback`; the settings
  page must state that limitation. An OS keychain/DPAPI backend and
  migration are follow-ups.
- The data service must be refactored from environment/file inputs to
  an in-memory connection payload. It starts idle; fixture data is
  never a production default.
- The P0 spike acceptance scripts and documentation that depend on the
  plugin/probe/env path must be retired or adapted in the same change.
- No new SQLite schema or migration is introduced in P1-A. The
  connection record uses the existing `kv` table.

## Alternatives

- **Reuse `pluginTools`/`plugins.execute` with a `wechat_` prefix.**
  Rejected: it makes the plugin system the carrier for core data,
  blurs native and plugin risk/metadata handling, and conflicts with
  the P0 product decision that the plugin path is not the core data
  API.
- **Use the host-local `setLocalTool` seam.** Rejected: most local
  tools bypass host-core authorization, and media needs the normal
  medium-risk approval path. Extending that seam would add a second
  permission path.
- **Execute WeChat tools directly in Rust host-core.** Rejected: the
  proven decryption/media stack is Node with native modules; moving it
  to Rust would expand P1-A far beyond its scope.
- **A separate `wechat.execute` bridge with copied pending/timeout
  logic.** Rejected: duplication would drift from the existing turn
  cancellation and desktop-dispatch semantics.

## Follow-ups

- Implement P1-A and add the TS/Rust parity, permission, budget,
  candidate-service, generation-fence, and model-initiated tool tests.
- Update the host RPC protocol and secrets documentation.
- Retire the P0 spike plugin/probe/env and update the P0 report/SOP.
- Decide the OS keychain/DPAPI backend and migration.
- Add search/contacts, the P1-B Conversations UI, media playback,
  real-mode packaging, and S7 performance in later work.

## Addendum (2026-12-06)

The two remaining product-contract read-only tools joined the family
after P1-A. `wechat_list_contacts` and `wechat_search_messages` follow
the same provider path recorded above: host-core definition, risk, and
Plan/Goal policy; agent-runtime declarations; the shared desktop
dispatch bridge; the Main executor; and bounded data-service tool
methods. Both are low risk, Plan/Goal-readable, and read-budgeted;
message search reports the stable `WECHAT_INDEX_NOT_READY` when the
FTS index is missing. No new permission, approval, policy, transport,
or persistence path is introduced, and media risk and the Plan/Goal
media denial are unchanged. The Decision above remains the record of
the P1-A slice; the fixed family now declares five tools.
