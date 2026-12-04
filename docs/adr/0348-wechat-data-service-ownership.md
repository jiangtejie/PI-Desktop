# ADR 0348: A dedicated read-only WeChat Data Service owns WeChat domain data

- Status: Proposed (P0; implementation gated by the P0 spike)
- Date: 2026-12-04
- Related: [P0 specification](../spec/01-product/04-wechat-private-domain-assistant.md), [architecture](../spec/02-architecture/01-architecture.md), [process model](../spec/03-runtime/07-process-model.md), [data storage](../spec/03-runtime/04-data-storage.md)

## Context

The fork product must present WeChat conversations, messages, media, and
search to a native shell, and must let the PI agent query the same data
through read-only tools. The data path has unusual constraints:

- WeChat local databases need key handling, page-level decryption,
  multi-shard reads, WAL observation, and media decoding. The proven
  implementation is Node with native modules
  (`better-sqlite3-multiple-ciphers` and media codecs), not the existing
  Rust host-core.
- The native UI needs a first-class typed API, not an isolated plugin
  page.
- The capability is Windows-only and must be opt-in, read-only in P0,
  and auditable.
- The frozen architecture keeps Electron Main thin, host-core as the
  owner of PI application SQLite, and the renderer unprivileged.
  Plugins are capability packs; a plugin's private path is namespacing,
  not an OS sandbox, and plugin views are isolated HTML.

Four placements were considered: Electron Main, Rust host-core, a
plugin background service, and a dedicated supervised Node process.

## Decision

1. **A dedicated Node WeChat Data Service** runs as an Electron
   `utilityProcess` supervised by Main. It exposes one typed RPC
   contract to Main and never to the renderer.
2. **The service owns WeChat domain data access**: read-only opens of
   WeChat databases, key handling through the host secrets adapter,
   parsing, media decode and cache, full-text index, and a
   service-owned `wechat.db`.
3. **`wechat.db` is a derived, rebuildable store**, not a second source
   of truth. WeChat databases remain authoritative. P0 stores no
   user-authored primary data. Losing `wechat.db` must be recoverable
   by rebuilding from WeChat data.
4. **The PI application database remains exclusively owned by Rust
   host-core.** The service never opens it, and no process holds
   handles into both databases. There are no cross-database
   transactions.
5. **Main remains a thin orchestrator.** It supervises the service,
   routes typed IPC/RPC, and exposes status. It does not parse WeChat
   data or own domain state.
6. **Host-core remains the permission, approval, and audit authority.**
   The user grants a WeChat data root once; read-only
   list/read/search operate inside that consent. Any future write or
   send action requires the host-core approval path and audit ledger;
   the service never makes that decision.
7. **Agent tools are exposed through a host-owned `wechat` tool
   provider** that dispatches to the service through Main. Read-only
   actions may declare Plan/Goal safe actions. This adds no second
   permission or persistence implementation.
8. **The plugin system is not the carrier for this data or the primary
   UI.** Plugins remain the optional extension surface.
9. **The service is Windows-gated and packaged with the app.** Native
   modules are built for the Electron ABI. Non-Windows builds expose an
   explicit unsupported state.
10. **Lifecycle is fail-closed.** Main uses a process-generation fence,
    bounded restart backoff, and a version handshake. Service failure
    disables WeChat data surfaces; it never falls back to Main-process
    file access or renderer reads.

## Consequences

- The native UI and the agent consume one contract; the AI stack stays
  single and PI-owned.
- Heavy Node/native WeChat code is isolated from Main and host-core,
  which keeps the main process responsive and the PI database boundary
  intact.
- A second privileged process and a second SQLite file are introduced.
  Supervision, packaging, upgrade, backup, and crash recovery become
  first-class work.
- Because `wechat.db` is derived, the service can be rebuilt or reset
  without user data loss. The service must still define schema
  versioning and a rebuild path.
- Adding writes or sending later requires a new decision: either the
  service gains a host-approved mutation path or the action moves to
  host-core computer use. This ADR does not pre-approve either.
- Distribution must account for LGPL-3.0-or-later obligations of the
  fork and for the WeChat platform terms.

## Alternatives

- **Extend Rust host-core.** Cleanest single-database ownership, but
  requires rewriting decryption, media, parsers, and native codec work
  in Rust. Rejected for P0 on cost and risk; revisit if the WeChat
  domain becomes the core product engine.
- **Run in Electron Main.** Violates the thin-orchestrator boundary and
  would block the main process on decryption and large reads. Rejected.
- **Run as a plugin background service.** The plugin private path is
  not an OS sandbox, plugin views are isolated HTML, and plugin calls
  are not a first-class host data API. Rejected for the core data path;
  plugins remain optional extensions.
- **Read WeChat data in the renderer.** Violates the unprivileged
  renderer and file-boundary rules. Rejected.

## Follow-ups

- P0 spike: Electron 43 ABI/native module, real database read, media
  serving, agent tool end-to-end, packaging.
- Define `wechat.db` schema versioning, rebuild, and backup.
- Decide the long-term home for issue/reply business logic and any
  future sending path.
- Decide whether existing `syd` data needs an import path.
