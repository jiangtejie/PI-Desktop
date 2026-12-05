# WeChat Assistant P1-A Data Path Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the host-owned, read-only WeChat data path: three agent tools, explicit connection consent, host secret storage, candidate-service verification, and the Settings -> WeChat onboarding surface.

**Architecture:** Host-core owns tool policy and dispatches native `wechat_*` tools through a shared desktop bridge. Electron Main supervises a candidate/live WeChat Data Service, stores only config in host `kv` and versioned key material in host `SecretStore`, and forwards bounded tool results. The service owns read-only WeChat access and media shaping.

**Tech Stack:** Electron 43, React 19, TypeScript, Rust host-core, Node utilityProcess, Vitest, `node --test`, Cargo.

**Spec:** [P1-A design](../../spec/01-product/05-wechat-assistant-p1a-data-path.md), [ADR 0349](../../adr/0349-host-owned-wechat-tool-provider.md), [P0 specification](../../spec/01-product/04-wechat-private-domain-assistant.md)

## Global Constraints

- WeChat features are Windows-only; non-Windows builds show an unsupported state.
- Host protocol v11, storage schema v36. P1-A introduces no SQLite schema or migration.
- Read-only: no WeChat writes, sending, UI automation, or service network calls.
- Key material never enters the renderer, logs, tool results, documentation, or repository files. Keys live in host `SecretStore` and service memory only.
- Message bodies, titles, wxids, and contact names never enter repository files or test fixtures.
- Renderer paths come only from a Main picker; renderer key material is never accepted.
- Tool limits: sessions 1–100 (default 50); messages 1–50 (default 20); 2000 text characters per message; 64 KiB text payload; image thumbnail 256 KiB decoded; voice/video metadata only.
- Risk: list/get messages low and Plan/Goal-readable; media medium and Plan/Goal-denied. `wechat_*` uses the read budget, not the plugin budget.
- `SecretStore` currently returns `file_fallback`; Settings must show the warning.
- Do not run `pnpm install` solely for this task unless the existing host environment is missing or incompatible. Reuse the primary checkout's toolchain.
- Do not commit, push, merge, or delete branches/worktrees without explicit user authorization. Each task ends at a review checkpoint.
- Use a dedicated implementation worktree from current `origin/main`; run all code edits there.

## Preflight

Create the implementation worktree from current `origin/main` before Task 1:

```bash
git fetch origin main
git worktree add -b feat/wechat-p1a-data-path worktrees/p1a-wechat-data-path origin/main
cd worktrees/p1a-wechat-data-path
```

The approved design and this plan live on the docs worktree. If they are not yet merged into `origin/main`, read them by absolute path from `worktrees/p1a-wechat-data-path-docs`; do not copy generated or unapproved docs into the implementation branch.

## File Structure

| Area | Files | Responsibility |
|---|---|---|
| Shared contract | `packages/shared/src/wechat.ts`, `protocol.ts`, `wechat.test.ts` | Types, error codes, IPC channels |
| Host bridge | `crates/host-core/src/state.rs`, `rpc/mod.rs` | Shared desktop pending/timeout/turn bridge |
| Host config | `crates/host-core/src/rpc/wechat_connection.rs` | Device-local consent/config in `kv('wechat','connection')` |
| Host tools | `crates/host-core/src/rpc/wechat_tools.rs`, `permissions.rs`, `tool_budget.rs` | Tool defs, risk, Plan gate, budget, dispatch |
| Agent runtime | `packages/agent-runtime/src/wechat-tools.ts`, `runtime.ts` | Model-facing declarations and fixed/contract-mode visibility |
| Service | `packages/wechat-data/src/handler.cjs`, `service.cjs`, `real.cjs` | Idle/connect/verify, in-memory keys, bounded tool results |
| Main supervision | `apps/desktop/electron/main/wechat-service-supervisor.ts`, `wechat-service.ts` | Candidate/live process, generation fence |
| Main connection | `apps/desktop/electron/main/wechat-connection.ts`, `ipc/wechat-ipc.ts` | Pickers, consent, secrets/config, status |
| Main tool bridge | `apps/desktop/electron/main/wechat-tools.ts`, `runtime/host.ts` | `wechat.execute` receiver and result mapping |
| Renderer | `apps/desktop/src/features/wechat/*`, settings tab files, locale catalogs | Settings -> WeChat connection UI |
| Cleanup/docs | plugin/probe/env removals, `scripts/e2e-wechat-tools.mjs`, runtime/spec docs | Single product path and acceptance |

---

### Task 1: Shared WeChat contracts and channels

**Files:**
- Modify: `packages/shared/src/wechat.ts`
- Modify: `packages/shared/src/protocol.ts`
- Test: `packages/shared/src/wechat.test.ts` (create)

**Interfaces:**
- Consumes: existing `WechatKeyCoverage` and IPC convention.
- Produces: `WechatConnectionState`, `WechatConnectionConfig`, `WechatConnectionStatus`, `WechatKeyImportMeta`, `WechatToolName`, `WechatToolErrorCode`, and the new `IPC.invoke.wechatConnection*` channels.

- [ ] **Step 1: Write the failing contract test**

```ts
import { describe, expect, it } from "vitest";
import { IPC } from "./protocol.js";
import type {
  WechatConnectionStatus,
  WechatToolErrorCode,
  WechatToolName,
} from "./wechat.js";

describe("WeChat P1-A contract", () => {
  it("publishes the connection channels", () => {
    expect(IPC.invoke.wechatConnectionGet).toBe("pi-desktop/wechat/connection.get");
    expect(IPC.invoke.wechatConnectionChooseRoot).toBe(
      "pi-desktop/wechat/connection.chooseRoot",
    );
    expect(IPC.invoke.wechatConnectionImportKeyRing).toBe(
      "pi-desktop/wechat/connection.importKeyRing",
    );
    expect(IPC.invoke.wechatConnectionImportImageKeys).toBe(
      "pi-desktop/wechat/connection.importImageKeys",
    );
    expect(IPC.invoke.wechatConnectionConnect).toBe(
      "pi-desktop/wechat/connection.connect",
    );
    expect(IPC.invoke.wechatConnectionCancel).toBe(
      "pi-desktop/wechat/connection.cancel",
    );
    expect(IPC.invoke.wechatConnectionDisconnect).toBe(
      "pi-desktop/wechat/connection.disconnect",
    );
    expect(IPC.invoke.wechatConnectionStatus).toBe(
      "pi-desktop/wechat/connection.status",
    );
  });

  it("keeps the three tool names stable", () => {
    const names: WechatToolName[] = [
      "wechat_list_sessions",
      "wechat_get_messages",
      "wechat_get_media",
    ];
    expect(names).toHaveLength(3);
  });

  it("keeps the P1-A error codes stable", () => {
    const codes: WechatToolErrorCode[] = [
      "WECHAT_NOT_CONNECTED",
      "WECHAT_KEY_INVALID",
      "WECHAT_KEY_PARTIAL",
      "WECHAT_DB_UNSUPPORTED",
      "WECHAT_DB_BUSY",
      "WECHAT_MEDIA_UNAVAILABLE",
      "WECHAT_MEDIA_UNSUPPORTED",
      "WECHAT_IMAGE_KEY_REQUIRED",
      "WECHAT_PERMISSION_DENIED",
      "WECHAT_SECRET_UNAVAILABLE",
      "WECHAT_RESTARTING",
      "WECHAT_TIMEOUT",
      "WECHAT_CONNECTION_INVALID",
      "WECHAT_UNSUPPORTED",
    ];
    expect(new Set(codes).size).toBe(codes.length);
    const status: Pick<WechatConnectionStatus, "state"> = { state: "disconnected" };
    expect(status.state).toBe("disconnected");
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `pnpm --filter @pi-desktop/shared test -- wechat`
Expected: FAIL because the new channels/types do not exist.

- [ ] **Step 3: Implement the shared contract**

Add to `packages/shared/src/wechat.ts`:

```ts
export type WechatConnectionState =
  | "disconnected"
  | "verifying"
  | "connected"
  | "error";

export type WechatConnectionConfig = {
  version: 1;
  dataRoot: string;
  consentedAt: string;
  keyRingSecretRef: string;
  imageKeysSecretRef: string | null;
  secretBackend: "file_fallback";
};

export type WechatKeyImportMeta = {
  version: number;
  keyCount: number;
};

export type WechatConnectionStatus = {
  state: WechatConnectionState;
  configured: boolean;
  platformSupported: boolean;
  dataRoot?: string;
  consentedAt?: string;
  keyRingVersion?: number;
  coverage?: WechatKeyCoverage;
  hasImageKeys?: boolean;
  secretBackend?: "file_fallback";
  errorCode?: WechatToolErrorCode;
};

export type WechatToolName =
  | "wechat_list_sessions"
  | "wechat_get_messages"
  | "wechat_get_media";

export type WechatToolErrorCode =
  | "WECHAT_NOT_CONNECTED"
  | "WECHAT_KEY_INVALID"
  | "WECHAT_KEY_PARTIAL"
  | "WECHAT_DB_UNSUPPORTED"
  | "WECHAT_DB_BUSY"
  | "WECHAT_MEDIA_UNAVAILABLE"
  | "WECHAT_MEDIA_UNSUPPORTED"
  | "WECHAT_IMAGE_KEY_REQUIRED"
  | "WECHAT_PERMISSION_DENIED"
  | "WECHAT_SECRET_UNAVAILABLE"
  | "WECHAT_RESTARTING"
  | "WECHAT_TIMEOUT"
  | "WECHAT_CONNECTION_INVALID"
  | "WECHAT_UNSUPPORTED";
```

Add to `IPC.invoke` in `packages/shared/src/protocol.ts`:

```ts
wechatConnectionGet: "pi-desktop/wechat/connection.get",
wechatConnectionChooseRoot: "pi-desktop/wechat/connection.chooseRoot",
wechatConnectionImportKeyRing: "pi-desktop/wechat/connection.importKeyRing",
wechatConnectionImportImageKeys: "pi-desktop/wechat/connection.importImageKeys",
wechatConnectionConnect: "pi-desktop/wechat/connection.connect",
wechatConnectionCancel: "pi-desktop/wechat/connection.cancel",
wechatConnectionDisconnect: "pi-desktop/wechat/connection.disconnect",
wechatConnectionStatus: "pi-desktop/wechat/connection.status",
```

Keep the old spike channels until Task 12 so intermediate builds and tests remain green.

Also add `WECHAT_UNSUPPORTED` to the P1-A design error list (§5.4) as the non-Windows platform gate.

- [ ] **Step 4: Run the tests and typecheck**

Run: `pnpm --filter @pi-desktop/shared test -- wechat`
Run: `pnpm --filter @pi-desktop/shared typecheck`
Expected: PASS.

- [ ] **Step 5: Checkpoint**

Review the diff with `git diff --check` and `git status`. Stop for authorization before committing.

---

### Task 2: Shared host-core desktop dispatch bridge

**Files:**
- Modify: `crates/host-core/src/state.rs`
- Modify: `crates/host-core/src/rpc/mod.rs`
- Test: `crates/host-core/src/rpc/mod.rs` test module (or `desktop_bridge_tests.rs` referenced from it)

**Interfaces:**
- Consumes: existing `plugins.execute` / `plugins.resolveExecution` behavior and `ToolsExecuteParams`.
- Produces: a shared `desktop_execs` map and `execute_desktop_tool(..., DesktopProvider)` used by plugin, MCP, and WeChat tools; a new `wechat.resolveExecution` host RPC.

- [ ] **Step 1: Write the failing bridge test**

Add a test module in `crates/host-core/src/rpc/mod.rs` (or a sibling test file) that starts a `wechat.execute` dispatch, reads the emitted notification, resolves it, and asserts the result. Use `ToolsExecuteParams` via `serde_json::from_value` so the test does not depend on private field construction.

```rust
#[tokio::test]
async fn wechat_desktop_dispatch_resolves_through_the_shared_bridge() {
    let dir = tempfile::tempdir().unwrap();
    let mut st = AppState::open(dir.path()).unwrap();
    st.handshook = true;
    let state = std::sync::Arc::new(tokio::sync::Mutex::new(st));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let params: ToolsExecuteParams = serde_json::from_value(serde_json::json!({
        "sessionId": "session-1",
        "toolCallId": "call-1",
        "toolName": "wechat_list_sessions",
        "args": {},
        "mode": "agent"
    }))
    .unwrap();
    let dispatch_state = state.clone();
    let dispatch_tx = tx.clone();
    let task = tokio::spawn(async move {
        super::execute_desktop_tool(
            &dispatch_state,
            &dispatch_tx,
            &params,
            1_000,
            "agent",
            DesktopProvider::Wechat,
        )
        .await
    });
    let notification = rx.recv().await.expect("notification");
    let value: serde_json::Value = serde_json::from_str(&notification).unwrap();
    assert_eq!(value["method"], "wechat.execute");
    let execution_id = value["params"]["executionId"].as_str().unwrap().to_string();
    let response = serde_json::json!({
        "executionId": execution_id,
        "ok": true,
        "content": {"text": "{\"sessions\":[]}"}
    });
    let resolved = handle_request(
        state.clone(),
        "wechat.resolveExecution",
        response,
        tokio::sync::mpsc::unbounded_channel().0,
    )
    .await
    .unwrap();
    assert_eq!(resolved["ok"], true);
    let result = task.await.unwrap();
    assert!(result.ok);
    assert_eq!(result.content["text"], "{\"sessions\":[]}");
}
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `cargo test -p host-core --locked wechat_desktop_dispatch`
Expected: FAIL because `execute_desktop_tool` / `DesktopProvider` do not exist.

- [ ] **Step 3: Extract the shared bridge**

In `crates/host-core/src/state.rs`, rename `plugin_execs` to `desktop_execs` and update its initialization and shutdown clear.

In `crates/host-core/src/rpc/mod.rs`:

```rust
#[derive(Debug, Clone, Copy)]
enum DesktopProvider {
    Plugin,
    Wechat,
}

impl DesktopProvider {
    fn event(self) -> &'static str {
        match self {
            Self::Plugin => "plugins.execute",
            Self::Wechat => "wechat.execute",
        }
    }
    fn label(self) -> &'static str {
        match self {
            Self::Plugin => "plugin",
            Self::Wechat => "wechat",
        }
    }
}

async fn execute_desktop_tool(
    state: &Arc<Mutex<AppState>>,
    tx: &mpsc::UnboundedSender<String>,
    p: &ToolsExecuteParams,
    timeout_ms: u64,
    session_mode: &str,
    provider: DesktopProvider,
) -> tools::ToolsExecuteResult {
    // Same executionId, pending map, payload fields, timeout and error mapping
    // as the existing plugin bridge; only the event name, resolver event and
    // timeout label differ.
}
```

- Move the body of `execute_plugin_tool` into the new function.
- Emit `provider.event()` instead of the literal `"plugins.execute"`.
- Keep the payload fields exactly: `executionId`, `sessionId`, `turnId`, `toolCallId`, `toolName`, `args`, `mode`, `planSafeActions`.
- Keep the error message parameterized by `provider.label()`.
- `execute_plugin_tool` becomes a thin wrapper calling `execute_desktop_tool(..., DesktopProvider::Plugin)`.
- Add a `wechat.resolveExecution` match arm mirroring `plugins.resolveExecution`, removing from `desktop_execs` and sending the payload.
- Update all `plugin_execs` references to `desktop_execs`.

- [ ] **Step 4: Run bridge, plugin, and Rust tests**

Run: `cargo test -p host-core --locked wechat_desktop_dispatch`
Run: `cargo test -p host-core --locked plugin`
Run: `cargo fmt --check`
Expected: PASS; existing plugin dispatch tests unchanged.

- [ ] **Step 5: Checkpoint**

Review the diff. Do not change the plugin payload or resolver semantics beyond the shared helper.

---

### Task 3: Host-core WeChat connection config

**Files:**
- Create: `crates/host-core/src/rpc/wechat_connection.rs`
- Modify: `crates/host-core/src/rpc/mod.rs`
- Test: module tests in `wechat_connection.rs`

**Interfaces:**
- Consumes: `AppState.db.kv_get/kv_set/kv_delete`.
- Produces: `wechat.connection.get`, `wechat.connection.set`, `wechat.connection.clear`, and a device-local `kv('wechat','connection')` record containing no key values.

- [ ] **Step 1: Write the failing config test**

```rust
#[test]
fn connection_record_round_trips_and_clears_without_keys() {
    let dir = tempfile::tempdir().unwrap();
    let st = AppState::open(dir.path()).unwrap();
    let config = serde_json::json!({
        "version": 1,
        "dataRoot": "C:\\wechat\\account",
        "consentedAt": "2026-12-04T00:00:00Z",
        "keyRingSecretRef": "secret:app:wechat-key-ring-abc",
        "imageKeysSecretRef": null,
        "secretBackend": "file_fallback"
    });
    super::set(&st, config.clone()).unwrap();
    assert_eq!(super::get(&st).unwrap(), Some(config.clone()));
    let serialized = serde_json::to_string(&super::get(&st).unwrap()).unwrap();
    assert!(!serialized.contains("version 2"));
    assert!(!serialized.contains("passphrase"));
    super::clear(&st).unwrap();
    assert_eq!(super::get(&st).unwrap(), None);
}

#[test]
fn rejects_missing_secret_refs_and_unknown_fields() {
    let dir = tempfile::tempdir().unwrap();
    let st = AppState::open(dir.path()).unwrap();
    assert!(super::set(&st, serde_json::json!({
        "version": 1,
        "dataRoot": "C:\\wechat",
        "consentedAt": "2026-12-04T00:00:00Z",
        "keyRingSecretRef": "",
        "imageKeysSecretRef": null,
        "secretBackend": "file_fallback"
    })).is_err());
    assert!(super::set(&st, serde_json::json!({
        "version": 1,
        "dataRoot": "C:\\wechat",
        "consentedAt": "2026-12-04T00:00:00Z",
        "keyRingSecretRef": "secret:app:wechat-key-ring-abc",
        "imageKeysSecretRef": null,
        "secretBackend": "file_fallback",
        "keys": {}
    })).is_err());
}
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `cargo test -p host-core --locked wechat_connection`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the connection module**

`crates/host-core/src/rpc/wechat_connection.rs`:

```rust
use super::{rpc_err, AppState, JsonRpcError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const NS: &str = "wechat";
const KEY: &str = "connection";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectionConfig {
    pub version: u32,
    pub data_root: String,
    pub consented_at: String,
    pub key_ring_secret_ref: String,
    pub image_keys_secret_ref: Option<String>,
    pub secret_backend: String,
}

pub fn get(st: &AppState) -> Result<Option<Value>, JsonRpcError> {
    st.db
        .kv_get(NS, KEY)
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))
}

pub fn set(st: &AppState, value: Value) -> Result<(), JsonRpcError> {
    let config: ConnectionConfig = serde_json::from_value(value)
        .map_err(|e| rpc_err(1002, e.to_string(), "INVALID_PARAMS"))?;
    if config.version != 1
        || config.data_root.trim().is_empty()
        || config.data_root.len() > 32768
        || config.consented_at.trim().is_empty()
        || !config.key_ring_secret_ref.starts_with("secret:app:wechat-key-ring-")
        || config
            .image_keys_secret_ref
            .as_deref()
            .is_some_and(|value| !value.starts_with("secret:app:wechat-image-keys-"))
        || config.secret_backend.trim().is_empty()
    {
        return Err(rpc_err(1002, "invalid WeChat connection record", "INVALID_PARAMS"));
    }
    st.db
        .kv_set(NS, KEY, &serde_json::to_value(config).expect("serializable"))
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))
}

pub fn clear(st: &AppState) -> Result<(), JsonRpcError> {
    st.db
        .kv_delete(NS, KEY)
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))
}

pub fn handle(st: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    match method {
        "wechat.connection.get" => Ok(json!({ "connection": get(st)? })),
        "wechat.connection.set" => {
            set(st, params)?;
            Ok(json!({ "ok": true }))
        }
        "wechat.connection.clear" => {
            clear(st)?;
            Ok(json!({ "ok": true }))
        }
        _ => Err(rpc_err(1002, "unknown WeChat connection method", "INVALID_PARAMS")),
    }
}
```

- Add `mod wechat_connection;` and a match arm in `rpc/mod.rs` before the generic fallthrough:

```rust
method if method.starts_with("wechat.connection.") => {
    let st = state.lock().await;
    wechat_connection::handle(&st, method, params)
}
```

- Do not touch `settings.get/set` or add any schema migration.

- [ ] **Step 4: Run the tests**

Run: `cargo test -p host-core --locked wechat_connection`
Run: `cargo fmt --check`
Expected: PASS.

- [ ] **Step 5: Checkpoint**

Confirm the record contains no key material and `settings.get` is unchanged.

---

### Task 4: Host-core native WeChat tool family and policy

**Files:**
- Create: `crates/host-core/src/rpc/wechat_tools.rs`
- Modify: `crates/host-core/src/rpc/mod.rs`
- Modify: `crates/host-core/src/permissions.rs`
- Modify: `crates/host-core/src/tool_budget.rs`
- Test: module tests in `wechat_tools.rs`, `permissions.rs`, and `tool_budget.rs`

**Interfaces:**
- Consumes: `execute_desktop_tool(..., DesktopProvider::Wechat)` from Task 2.
- Produces: `wechat_list_sessions`, `wechat_get_messages`, `wechat_get_media` definitions; `tools.list` entries; risk/Plan/budget policy.

- [ ] **Step 1: Write failing policy and definition tests**

```rust
#[test]
fn definitions_match_the_p1a_contract() {
    let defs = super::definitions();
    assert_eq!(defs.len(), 3);
    let media = defs.iter().find(|d| d["name"] == "wechat_get_media").unwrap();
    assert_eq!(media["risk"], "medium");
    let messages = defs.iter().find(|d| d["name"] == "wechat_get_messages").unwrap();
    assert_eq!(messages["parameters"]["required"], json!(["sessionId"]));
}
```

Add to `permissions.rs` tests:

```rust
#[test]
fn wechat_read_tools_are_low_and_media_is_medium() {
    assert_eq!(PermissionManager::tool_risk_with_declared("wechat_list_sessions", None), Risk::Low);
    assert_eq!(PermissionManager::tool_risk_with_declared("wechat_get_messages", None), Risk::Low);
    assert_eq!(PermissionManager::tool_risk_with_declared("wechat_get_media", None), Risk::Medium);
}

#[test]
fn contract_modes_allow_wechat_reads_but_not_media() {
    assert!(PermissionManager::plan_mode_allows("wechat_list_sessions"));
    assert!(PermissionManager::plan_mode_allows("wechat_get_messages"));
    assert!(!PermissionManager::plan_mode_allows("wechat_get_media"));
}
```

Add to `tool_budget.rs` tests:

```rust
#[test]
fn wechat_tools_use_the_read_budget() {
    assert_eq!(ToolClass::from_name("wechat_list_sessions"), ToolClass::Read);
    assert_eq!(ToolClass::from_name("wechat_get_media"), ToolClass::Read);
}
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `cargo test -p host-core --locked wechat`
Expected: FAIL because the tool module and policy mappings do not exist.

- [ ] **Step 3: Implement the tool family**

`crates/host-core/src/rpc/wechat_tools.rs`:

```rust
use super::{execute_desktop_tool, rpc_err, AppState, DesktopProvider, JsonRpcError};
use crate::tools::{ToolsExecuteParams, ToolsExecuteResult};

pub const TOOL_NAMES: [&str; 3] = [
    "wechat_list_sessions",
    "wechat_get_messages",
    "wechat_get_media",
];

pub fn recognizes(name: &str) -> bool {
    TOOL_NAMES.contains(&name)
}

pub fn definitions() -> Vec<serde_json::Value> {
    use serde_json::json;
    vec![
        json!({
            "name": "wechat_list_sessions",
            "description": "List recent WeChat conversations. Read-only. Requires Settings -> WeChat. Returns sessions with key coverage; at most `limit` (default 50, max 100).",
            "risk": "low",
            "parameters": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                },
                "required": []
            }
        }),
        json!({
            "name": "wechat_get_messages",
            "description": "Read the most recent messages in one WeChat conversation. Read-only. Requires a prior connected account. At most `limit` messages (default 20, max 50); text is truncated.",
            "risk": "low",
            "parameters": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "sessionId": { "type": "string", "minLength": 1 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                },
                "required": ["sessionId"]
            }
        }),
        json!({
            "name": "wechat_get_media",
            "description": "Read one WeChat image, voice, or video reference from a mediaId returned by wechat_get_messages. Images may return a bounded thumbnail; voice and video return metadata only. Read-only; medium risk.",
            "risk": "medium",
            "parameters": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "mediaId": { "type": "string", "minLength": 1 }
                },
                "required": ["mediaId"]
            }
        }),
    ]
}

pub async fn execute(
    state: &std::sync::Arc<tokio::sync::Mutex<AppState>>,
    tx: &tokio::sync::mpsc::UnboundedSender<String>,
    p: &ToolsExecuteParams,
    timeout_ms: u64,
    session_mode: &str,
) -> ToolsExecuteResult {
    match p.tool_name.as_str() {
        "wechat_list_sessions" | "wechat_get_messages" | "wechat_get_media" => {
            execute_desktop_tool(state, tx, p, timeout_ms, session_mode, DesktopProvider::Wechat)
                .await
        }
        _ => ToolsExecuteResult {
            tool_call_id: p.tool_call_id.clone(),
            ok: false,
            is_error: Some(true),
            content: serde_json::json!({"error": "unknown WeChat tool", "code": "TOOL_NOT_FOUND"}),
            duration_ms: 0,
            denied: None,
            error_code: Some("TOOL_NOT_FOUND".into()),
            command_shell_id: None,
        },
    }
}
```

- In `rpc/mod.rs` dispatch, add before the generic builtin fallthrough:

```rust
} else if wechat_tools::recognizes(&p.tool_name) {
    wechat_tools::execute(
        &state,
        &tx,
        &p,
        tools::desktop_dispatch_timeout_ms(p.timeout_ms),
        authorization.plugin_mode(),
    )
    .await
}
```

- In `tools.list`, extend the definitions unconditionally:

```rust
"tools.list" => {
    let mut definitions = tools::builtin_tool_defs();
    if let Some(items) = definitions.as_array_mut() {
        items.extend(wechat_tools::definitions());
    }
    // existing scheduled append stays unchanged
    Ok(json!({ "tools": definitions }))
}
```

- In `permissions.rs`, add the risk mapping before the plugin branch:

```rust
"wechat_list_sessions" | "wechat_get_messages" => Risk::Low,
"wechat_get_media" => Risk::Medium,
```

- Add `"wechat_list_sessions" | "wechat_get_messages"` to `plan_mode_allows`.
- In `tool_budget.rs`, add:

```rust
name if name.starts_with("wechat_") => Self::Read,
```

- [ ] **Step 4: Run the targeted Rust tests**

Run: `cargo test -p host-core --locked wechat`
Run: `cargo test -p host-core --locked permission`
Run: `cargo test -p host-core --locked tool_budget`
Run: `cargo fmt --check`
Expected: PASS.

- [ ] **Step 5: Checkpoint**

Verify `tools.list` includes exactly three WeChat entries and no plugin budget usage.

---

### Task 5: Agent-runtime WeChat declarations

**Files:**
- Create: `packages/agent-runtime/src/wechat-tools.ts`
- Modify: `packages/agent-runtime/src/runtime.ts`
- Test: `packages/agent-runtime/src/wechat-tools.test.ts` (create)
- Test: `packages/agent-runtime/src/runtime.test.ts` (add contract-mode visibility case)

**Interfaces:**
- Consumes: the host-core tool names and the shared `WechatToolName` type.
- Produces: fixed agent declarations; Plan/Goal declarations for the two read tools only.

- [ ] **Step 1: Write the failing declaration test**

```ts
import { describe, expect, it } from "vitest";
import {
  WECHAT_PLAN_SAFE_TOOL_NAMES,
  WECHAT_TOOL_NAMES,
  wechatToolDescriptions,
  wechatToolParameters,
} from "./wechat-tools.js";

describe("WeChat tool declarations", () => {
  it("names exactly three tools", () => {
    expect(WECHAT_TOOL_NAMES).toEqual([
      "wechat_list_sessions",
      "wechat_get_messages",
      "wechat_get_media",
    ]);
  });

  it("keeps media out of contract modes", () => {
    expect(WECHAT_PLAN_SAFE_TOOL_NAMES).toEqual([
      "wechat_list_sessions",
      "wechat_get_messages",
    ]);
  });

  it("declares limits and required mediaId", () => {
    expect(wechatToolParameters.wechat_list_sessions.limit).toBeDefined();
    expect(wechatToolParameters.wechat_get_messages.sessionId).toBeDefined();
    expect(wechatToolParameters.wechat_get_media.mediaId).toBeDefined();
    expect(wechatToolDescriptions.wechat_get_media).toContain("metadata");
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `pnpm --filter @pi-desktop/agent-runtime test -- wechat-tools`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement declarations and wiring**

`packages/agent-runtime/src/wechat-tools.ts`:

```ts
import { Type } from "typebox";
import type { WechatToolName } from "@pi-desktop/shared";

export const WECHAT_TOOL_NAMES = [
  "wechat_list_sessions",
  "wechat_get_messages",
  "wechat_get_media",
] as const satisfies readonly WechatToolName[];

export const WECHAT_PLAN_SAFE_TOOL_NAMES = [
  "wechat_list_sessions",
  "wechat_get_messages",
] as const satisfies readonly WechatToolName[];

export const wechatToolParameters = {
  wechat_list_sessions: {
    limit: Type.Optional(Type.Number({ minimum: 1, maximum: 100 })),
  },
  wechat_get_messages: {
    sessionId: Type.String({ minLength: 1 }),
    limit: Type.Optional(Type.Number({ minimum: 1, maximum: 50 })),
  },
  wechat_get_media: {
    mediaId: Type.String({ minLength: 1 }),
  },
};

export const wechatToolDescriptions: Record<WechatToolName, string> = {
  wechat_list_sessions:
    "List recent WeChat conversations. Read-only and requires Settings -> WeChat. Returns key coverage and at most limit sessions.",
  wechat_get_messages:
    "Read the most recent messages in one WeChat conversation. Read-only. Text is truncated; media messages include mediaId/mediaKind.",
  wechat_get_media:
    "Read one WeChat media reference returned by wechat_get_messages. Images may return a bounded thumbnail; voice and video return metadata only. Medium risk.",
};
```

In `runtime.ts`:

- Import the declarations.
- Add all three names to the agent-level `tools` array and the two plan-safe names to the contract-level array.
- Add all three to `AGENT_CORE_TOOL_NAMES`; add the two plan-safe names to `CONTRACT_CORE_TOOL_NAMES`.
- Add `...wechatToolParameters` to the `parameters` object.
- Add each name's description in `describe`.
- Do not add `wechat_get_media` to `CONTRACT_CORE_TOOL_NAMES` or `CONTRACT_ALLOWED_TOOL_NAMES`.

Add a runtime test that creates a Plan runtime and asserts `declaredTools()` includes the two read tools and excludes media; create an Agent runtime and assert all three.

- [ ] **Step 4: Add the cross-language parity check**

Create `apps/desktop/test/wechat-tool-contract.test.mjs`:

```js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const rust = readFileSync(
  new URL("../../crates/host-core/src/rpc/wechat_tools.rs", import.meta.url),
  "utf8",
);
const ts = readFileSync(
  new URL("../../packages/agent-runtime/src/wechat-tools.ts", import.meta.url),
  "utf8",
);

test("Rust and TypeScript declare the same WeChat tools", () => {
  for (const name of [
    "wechat_list_sessions",
    "wechat_get_messages",
    "wechat_get_media",
  ]) {
    assert.match(rust, new RegExp(`"${name}"`));
    assert.match(ts, new RegExp(`"${name}"`));
  }
  assert.match(ts, /sessionId: Type\.String/);
  assert.match(ts, /mediaId: Type\.String/);
  assert.match(rust, /"required": \["sessionId"\]/);
  assert.match(rust, /"required": \["mediaId"\]/);
  assert.match(rust, /"risk": "medium"/);
});
```

The parity contract covers names, required fields, and the media risk string; the runtime and service behavior tests cover execution.

- [ ] **Step 5: Run the tests and typecheck**

Run: `pnpm --filter @pi-desktop/agent-runtime test -- wechat`
Run: `node --test apps/desktop/test/wechat-tool-contract.test.mjs`
Run: `pnpm --filter @pi-desktop/agent-runtime typecheck`
Expected: PASS; Plan/Goal declarations contain exactly the two read tools.

- [ ] **Step 6: Checkpoint**

Confirm the declarations are fixed (not ToolSearch-deferred) and match the Rust definitions.

---

### Task 6: Service idle/connect with in-memory keys

**Files:**
- Create: `packages/wechat-data/src/handler.cjs`
- Modify: `packages/wechat-data/src/service.cjs`
- Modify: `packages/wechat-data/src/real.cjs`
- Modify: `packages/wechat-data/package.json`
- Test: `packages/wechat-data/src/service.test.mjs` (create)
- Test: `packages/wechat-data/src/scope.test.mjs` (keep passing)

**Interfaces:**
- Consumes: the vendored `dbKeys` parser and `real.cjs` page-1 verification.
- Produces: `createHandler({ realFactory })` with idle state and `connection.connect`, `connection.disconnect`, `connection.status`; no environment or key-file reads.

- [ ] **Step 1: Write the failing service test**

```js
import assert from "node:assert/strict";
import test from "node:test";
import { createHandler } from "./handler.cjs";

test("starts idle and refuses data before connect", async () => {
  const handler = createHandler();
  const result = await handler.handle({ method: "sessions.list", params: {} });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "WECHAT_NOT_CONNECTED");
});

test("connects fixture data only when explicitly asked", async () => {
  const handler = createHandler();
  const connected = await handler.handle({
    method: "connection.connect",
    params: { fixture: true },
  });
  assert.equal(connected.ok, true);
  const sessions = await handler.handle({ method: "sessions.list", params: { limit: 10 } });
  assert.equal(sessions.ok, true);
  assert.equal(sessions.data.sessions.length, 3);
  await handler.handle({ method: "connection.disconnect", params: {} });
  const after = await handler.handle({ method: "sessions.list", params: {} });
  assert.equal(after.error.code, "WECHAT_NOT_CONNECTED");
});

test("does not read key paths from the environment", async () => {
  process.env.PI_WECHAT_KEYS_FILE = "C:\\should-not-be-read.json";
  const handler = createHandler();
  const result = await handler.handle({ method: "connection.status", params: {} });
  assert.equal(JSON.stringify(result).includes("should-not-be-read"), false);
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `pnpm --filter @pi-desktop/wechat-data test`
Expected: FAIL because `handler.cjs` does not exist.

- [ ] **Step 3: Split the service into transport and handler**

`handler.cjs` owns the fixture database, connection state, and method dispatch. `service.cjs` becomes only:

```js
const { createHandler } = require("./handler.cjs");
const handler = createHandler();
process.parentPort.on("message", (event) => {
  const request = event && event.data !== undefined ? event.data : event;
  if (!request || typeof request.id !== "number") return;
  Promise.resolve(handler.handle(request)).then(
    (result) => process.parentPort.postMessage({ id: request.id, ...result }),
    (error) =>
      process.parentPort.postMessage({
        id: request.id,
        ok: false,
        error: {
          code: typeof error?.code === "string" ? error.code : "WECHAT_SERVICE_FAILED",
          message: String(error?.message || error),
        },
      }),
  );
});
```

`handler.cjs` exposes:

```js
function createHandler({ realFactory = () => require("./real.cjs") } = {}) {
  let real = null;
  let fixture = false;
  let configured = false;

  const fail = (code, message) => ({ ok: false, error: { code, message } });

  async function connect(params = {}) {
    if (params.fixture === true) {
      real = null;
      fixture = true;
      configured = true;
      return { ok: true, data: { mode: "fixture", configured: true } };
    }
    if (
      typeof params.dataRoot !== "string" ||
      !params.dataRoot.trim() ||
      !params.keyRing ||
      typeof params.keyRing !== "object" ||
      !params.keyRing.keys ||
      typeof params.keyRing.keys !== "object"
    ) {
      return fail("WECHAT_CONNECTION_INVALID", "invalid connection payload");
    }
    try {
      const instance = realFactory();
      instance.configure({
        dataRoot: params.dataRoot,
        keyRing: params.keyRing,
        imageKeys: params.imageKeys,
      });
      instance.init();
      const status = instance.status();
      real = instance;
      fixture = false;
      configured = true;
      return { ok: true, data: status };
    } catch (error) {
      real = null;
      fixture = false;
      configured = false;
      return fail(error?.code ?? "WECHAT_CONNECTION_INVALID", "connection could not be verified");
    }
  }

  async function handle(request) {
    if (request.method === "connection.connect") return connect(request.params);
    if (request.method === "connection.disconnect") {
      real = null;
      fixture = false;
      configured = false;
      return { ok: true, data: { ok: true } };
    }
    if (request.method === "connection.status") {
      return {
        ok: true,
        data: { mode: fixture ? "fixture" : real ? "real" : "none", configured },
      };
    }
    if (!configured) return fail("WECHAT_NOT_CONNECTED", "WeChat is not connected");

    // The existing fixture prepared statements, fixture rows, mapMessage and
    // mapMessageKind code move here from service.cjs unchanged. The real
    // branch delegates to the configured real instance for sessions.list,
    // messages.list, media.get, keys.status, scope.status, and tools.*.
  }

  return { handle };
}
module.exports = { createHandler };
```

- Remove the module-load `PI_WECHAT_*` constants and the `PI_WECHAT_REAL` branch.
- `connection.connect` validates an object payload: `dataRoot` is a non-empty string of at most 32 KiB; `keyRing` is an object with `version` 1 or 2 and a non-array `keys` object with at least one entry; `imageKeys` is absent or has a numeric `xorKey` and a 16-character `aesKey`. For `fixture: true`, it sets fixture mode and returns `{mode:"fixture",configured:true}`. For real, it calls `real.configure({dataRoot,keyRing,imageKeys})`, `real.init()`, and `real.status()`; on failure it resets to idle and returns `WECHAT_CONNECTION_INVALID` or the service error code.
- `connection.disconnect` resets both modes.
- `connection.status` returns `{mode,configured,coverage?}` and no keys.
- Existing `sessions.list`, `messages.list`, `media.get`, `keys.status`, and `scope.status` dispatch to real when configured or fixture when fixture-connected; idle returns `WECHAT_NOT_CONNECTED`.

In `real.cjs`:

```js
function configure({ dataRoot, keyRing, imageKeys }) {
  const dbStoragePath = resolveDbStorage(dataRoot);
  dbKeys.resetKeyMap();
  if (keyRing && typeof keyRing.passphrase === "string" && keyRing.passphrase) {
    dbKeys.setAccountPassphrase(keyRing.passphrase);
  }
  const count = dbKeys.registerKeyMap(keyRing?.keys ?? {});
  if (!count) throw realError("WECHAT_KEY_INVALID", "key ring is empty");
  cachedOptions = { dbStoragePath, keyHex: "", myWxid: accountWxid(dbStoragePath), useCache: true };
  cachedPreflight = null;
  cachedPreflightSignature = null;
  imageKeys = imageKeys ?? null;
}
```

- Remove `loadKeyFile`, `fileSignature` key-file use, `PI_*` reads, and image-key file reads. Keep `resolveDbStorage` and page-1 verification.
- Image keys are held in memory and used by media decode.

- [ ] **Step 4: Run service tests**

Run: `pnpm --filter @pi-desktop/wechat-data test`
Expected: PASS for idle, fixture connect, disconnect, and environment non-read.

- [ ] **Step 5: Checkpoint**

Confirm no key file path is read and the service starts idle.

---

### Task 7: Service agent tools and bounded media

**Files:**
- Modify: `packages/wechat-data/src/handler.cjs`
- Modify: `packages/wechat-data/src/real.cjs`
- Test: `packages/wechat-data/src/service.test.mjs`

**Interfaces:**
- Consumes: Task 6 connection state and the fake real adapter in tests.
- Produces: `tools.list_sessions`, `tools.get_messages`, `tools.get_media` returning `{ text, image? }`; `delivery: "tool" | "full"` media behavior.

- [ ] **Step 1: Write the failing tool tests**

```js
const fakeReal = {
  configure() {},
  init() { return { dbStoragePath: "/tmp/db_storage" }; },
  status() { return { mode: "real", configured: true, coverage: { layer: "db-keys", matched: 1, total: 1 } }; },
  async listSessions(limit) { return Array.from({ length: limit }, (_, i) => ({
    id: `s${i}`, title: `Session ${i}`, kind: "direct", unread: 0, lastMessageAt: i,
  })); },
  async listMessages(sessionId, limit) { return Array.from({ length: limit }, (_, i) => ({
    id: `m${i}`, sessionId, sender: "s", kind: "text", text: "x".repeat(4000), createdAt: i,
  })); },
  mediaImage(descriptor, options) {
    return { kind: "image", mime: "image/jpeg", bytes: 100, image: { data: "abc", mimeType: "image/jpeg" } };
  },
  mediaVoice() { return { kind: "voice", available: true }; },
};

test("clamps tool limits and truncates message text", async () => {
  const handler = createHandler({ realFactory: () => fakeReal });
  await handler.handle({ method: "connection.connect", params: {
    dataRoot: "/tmp", keyRing: { version: 2, keys: { "session/session.db": "a".repeat(64) } },
  }});
  const sessions = await handler.handle({ method: "tools.list_sessions", params: { limit: 500 } });
  assert.equal(sessions.data.sessions.length, 100);
  const messages = await handler.handle({ method: "tools.get_messages", params: {
    sessionId: "s1", limit: 500,
  }});
  assert.equal(messages.data.messages.length, 50);
  assert.equal(messages.data.messages[0].text.length, 2000);
  assert.equal(messages.data.truncated, true);
});

test("returns image thumbnails and voice metadata only", async () => {
  const handler = createHandler({ realFactory: () => fakeReal });
  await handler.handle({ method: "connection.connect", params: {
    dataRoot: "/tmp", keyRing: { version: 2, keys: { "session/session.db": "a".repeat(64) } },
  }});
  const image = await handler.handle({ method: "tools.get_media", params: { mediaId: "srv:1" } });
  assert.equal(image.data.image.mimeType, "image/jpeg");
  const voice = await handler.handle({ method: "tools.get_media", params: { mediaId: "srv:2" } });
  assert.equal(voice.data.delivered, "metadata-only");
  assert.equal(voice.data.image, undefined);
});
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `pnpm --filter @pi-desktop/wechat-data test`
Expected: FAIL because `tools.*` methods do not exist.

- [ ] **Step 3: Implement the bounded tool methods**

In `handler.cjs`:

- `tools.list_sessions`: clamp `limit` to 1–100 (default 50), call `real.listSessions(limit)`, truncate titles to 200 characters, cap the JSON text at 64 KiB, return `{ text: JSON.stringify(payload) }`.
- `tools.get_messages`: require a non-empty `sessionId`; clamp `limit` to 1–50 (default 20); call `real.listMessages`; truncate each text to 2000 characters; cap total text at 64 KiB with `truncated: true` and `deliveredCount`; return `{ text }`.
- `tools.get_media`: require `mediaId`; call `real.mediaImage(descriptor, { delivery: "tool" })` for image descriptors and `real.mediaVoice(descriptor, { delivery: "tool" })` for voice; video returns `WECHAT_MEDIA_UNSUPPORTED`; return `{ text, image? }` where `image` is `{ data, mimeType }` and the text contains metadata only.
- The descriptor cache remains in `handler.cjs`; `tools.get_messages` populates it; a missing descriptor returns `WECHAT_MEDIA_UNAVAILABLE`.
- `media.get` keeps the existing full delivery path for P1-B; it must not be used by the agent tools.

In `real.cjs`:

- Add a pure helper `pickThumbnailCandidate(candidates, capBytes)` that returns the largest candidate whose decoded size is within 256 KiB, or null.
- `mediaImage(descriptor, { delivery })`:
  - `delivery: "tool"`: select a candidate under the cap, decode, validate magic, return metadata and optional `image: { data, mimeType }`.
  - `delivery: "full"` (default): preserve the existing largest-tier data URL behavior.
- `mediaVoice(descriptor, { delivery })`:
  - `tool`: verify the `VoiceInfo` row exists without SILK/WAV decoding; return `{ kind:"voice", available:true, delivered:"metadata-only" }`.
  - `full`: preserve the existing WAV data URL path.
- Do not log keys, message bodies, or media bytes.

Export the pure `pickThumbnailCandidate` for tests and add a case that a 300 KiB candidate is rejected while a 200 KiB candidate is accepted.

- [ ] **Step 4: Run the tests**

Run: `pnpm --filter @pi-desktop/wechat-data test`
Expected: PASS for limits, truncation, image thumbnail, voice metadata, and missing media errors.

- [ ] **Step 5: Checkpoint**

Confirm tool text contains no data URL and voice/video payloads are absent.

---

### Task 8: Main service supervisor with candidate/live generations

**Files:**
- Create: `apps/desktop/electron/main/wechat-service-supervisor.ts`
- Modify: `apps/desktop/electron/main/wechat-service.ts`
- Test: `apps/desktop/test/wechat-service-supervisor.test.mjs` (create)

**Interfaces:**
- Consumes: a `utilityProcess`-shaped process injected by the adapter.
- Produces: candidate start/verify, promotion, cancellation, disconnect, generation-fenced `call`, and status.

- [ ] **Step 1: Write the failing supervisor test**

```js
import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { WechatServiceSupervisor } = await import(
  "../electron/main/wechat-service-supervisor.ts"
);

function fakeProcess() {
  const handlers = new Map();
  return {
    sent: [],
    postMessage(message) {
      this.sent.push(message);
      const reply = message.method === "connection.connect"
        ? { id: message.id, ok: true, data: { mode: "real", coverage: { matched: 1, total: 1 } } }
        : { id: message.id, ok: true, data: {} };
      queueMicrotask(() => handlers.get("message")?.(reply));
    },
    on(event, handler) { handlers.set(event, handler); },
    kill() { handlers.get("exit")?.(0); },
  };
}

test("promotes a candidate and rejects old-generation calls", async () => {
  const processes = [];
  const supervisor = new WechatServiceSupervisor({
    fork: () => { const p = fakeProcess(); processes.push(p); return p; },
  });
  const verified = await supervisor.startCandidate({
    dataRoot: "/tmp", keyRing: { version: 2, keys: {} },
  });
  assert.equal(verified.mode, "real");
  const oldCall = supervisor.call("sessions.list", {}, 1000);
  supervisor.promoteCandidate();
  await assert.rejects(oldCall, /WECHAT_RESTARTING/);
  assert.equal(supervisor.status().state, "connected");
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `node --test apps/desktop/test/wechat-service-supervisor.test.mjs`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the supervisor**

`wechat-service-supervisor.ts`:

```ts
export type ServiceProcess = {
  postMessage(message: unknown): void;
  on(event: "message" | "exit", handler: (value: any) => void): void;
  kill(): void;
};

type Pending = {
  process: ServiceProcess;
  generation: number;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export class WechatServiceSupervisor {
  private candidate: ServiceProcess | null = null;
  private live: ServiceProcess | null = null;
  private generation = 0;
  private nextId = 1;
  private pending = new Map<number, Pending>();

  constructor(private readonly deps: {
    fork: (env: Record<string, string>) => ServiceProcess;
    now?: () => number;
  }) {}

  async startCandidate(connect: unknown): Promise<unknown> {
    this.cancelCandidate();
    const process = this.deps.fork({});
    this.candidate = process;
    process.on("message", (message) => this.onMessage(process, message));
    process.on("exit", () => {
      if (this.candidate === process) this.candidate = null;
      this.rejectFor(process, new Error("WECHAT_RESTARTING"));
    });
    return this.request(process, this.generation, "connection.connect", connect, 60_000);
  }

  promoteCandidate(): void {
    if (!this.candidate) throw new Error("no WeChat candidate service");
    const previous = this.live;
    const previousGeneration = this.generation;
    this.live = this.candidate;
    this.candidate = null;
    this.generation += 1;
    this.rejectWhere(
      (entry) => entry.generation === previousGeneration,
      new Error("WECHAT_RESTARTING"),
    );
    previous?.kill();
  }

  cancelCandidate(): void {
    const candidate = this.candidate;
    this.candidate = null;
    if (candidate) {
      this.rejectFor(candidate, new Error("WECHAT_RESTARTING"));
      candidate.kill();
    }
  }

  disconnect(): void {
    const live = this.live;
    this.live = null;
    this.candidate = null;
    this.rejectAll(new Error("WECHAT_NOT_CONNECTED"));
    live?.kill();
  }

  call<T>(method: string, params: unknown, timeoutMs = 60_000): Promise<T> {
    if (!this.live) return Promise.reject(new Error("WECHAT_NOT_CONNECTED"));
    return this.request(this.live, this.generation, method, params, timeoutMs) as Promise<T>;
  }

  status(): { state: "disconnected" | "connected" | "error"; processId?: number } {
    return this.live
      ? { state: "connected" }
      : this.candidate
        ? { state: "error" }
        : { state: "disconnected" };
  }

  private request(
    process: ServiceProcess,
    generation: number,
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("WECHAT_TIMEOUT"));
      }, timeoutMs);
      this.pending.set(id, { process, generation, resolve, reject, timer });
      process.postMessage({ id, method, params });
    });
  }

  private onMessage(process: ServiceProcess, message: unknown): void {
    const response = message as { id?: number; ok?: boolean; data?: unknown; error?: { code?: string; message?: string } };
    if (typeof response?.id !== "number") return;
    const entry = this.pending.get(response.id);
    if (!entry || entry.process !== process) return;
    this.pending.delete(response.id);
    clearTimeout(entry.timer);
    if (response.ok) entry.resolve(response.data);
    else entry.reject(Object.assign(new Error(response.error?.message ?? "WECHAT_SERVICE_FAILED"), {
      code: response.error?.code,
    }));
  }

  private rejectFor(process: ServiceProcess, error: Error): void {
    this.rejectWhere((entry) => entry.process === process, error);
  }

  private rejectWhere(predicate: (entry: Pending) => boolean, error: Error): void {
    for (const [id, entry] of this.pending) {
      if (!predicate(entry)) continue;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(Object.assign(error, { code: error.message }));
    }
  }

  private rejectAll(error: Error): void {
    this.rejectWhere(() => true, error);
  }
}
```

- Each pending request stores its generation. Promotion increments the generation and rejects old pending promises with `WECHAT_RESTARTING`.
- `startCandidate` sends `{ method: "connection.connect", params }`; a non-ok response throws the service error.
- `cancelCandidate` kills the candidate and leaves the live process untouched.
- `disconnect` kills the live process, rejects pending, and resets state.
- The adapter `wechat-service.ts` creates one supervisor with `utilityProcess.fork` and `env: {}` (plus only values required by Electron), never `...process.env` and never key paths. Rename the serviceName to `wechat-data`.
- Remove the old module-level `child`, `pending`, `nextId`, `ensureService`, and env injection from the adapter; keep exported `wechat*` functions delegating to the singleton.

- [ ] **Step 4: Run supervisor and existing desktop tests**

Run: `node --test apps/desktop/test/wechat-service-supervisor.test.mjs`
Run: `node --test apps/desktop/test/*.test.mjs` for the touched dispatch tests.
Expected: PASS; old-generation calls reject with `WECHAT_RESTARTING`.

- [ ] **Step 5: Checkpoint**

Confirm no environment secrets reach the child and old live calls are not routed to a candidate.

---

### Task 9: Main connection controller and sender-asserted IPC

**Files:**
- Create: `apps/desktop/electron/main/wechat-connection.ts`
- Modify: `apps/desktop/electron/main/ipc/wechat-ipc.ts`
- Modify: `apps/desktop/electron/main/ipc/register.ts`
- Test: `apps/desktop/test/wechat-connection.test.mjs` (create)

**Interfaces:**
- Consumes: `WechatServiceSupervisor`, host RPC `wechat.connection.*`, host secrets RPC, Electron dialogs/fs.
- Produces: staged root/key-ring/image-key state; consent; candidate verification; versioned secret refs; config promotion/rollback; status/disconnect; sender-asserted channels.

- [ ] **Step 1: Write the failing connection test**

```js
import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { createWechatConnectionController } = await import(
  "../electron/main/wechat-connection.ts"
);

test("verifies before writing secrets and refuses arbitrary paths", async () => {
  const writes = [];
  const controller = createWechatConnectionController({
    platform: "win32",
    showOpenDialog: async () => ({ canceled: false, filePaths: ["C:\\wechat"] }),
    showConsent: async () => true,
    readFile: async () => JSON.stringify({ version: 2, keys: { "session/session.db": "a".repeat(64) } }),
    hostCall: async (method, params) => {
      writes.push([method, params]);
      if (method === "wechat.connection.get") return { connection: null };
      if (method === "secrets.set") return { ok: true, backend: "file_fallback" };
      return { ok: true };
    },
    supervisor: {
      startCandidate: async () => ({ coverage: { required: { session: true, contact: true, message: true } } }),
      promoteCandidate() {},
      cancelCandidate() {},
      disconnect() {},
      status: () => ({ state: "connected" }),
    },
    randomUUID: () => "gen-1",
  });
  await controller.chooseRoot();
  await controller.importKeyRing();
  const status = await controller.connect();
  assert.equal(status.state, "connected");
  const secretWrites = writes.filter(([method]) => method === "secrets.set");
  assert.equal(secretWrites.length, 1);
  assert.match(secretWrites[0][1].secretRef, /wechat-key-ring-gen-1/);
  assert.equal(JSON.stringify(status).includes("a".repeat(64)), false);
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `node --test apps/desktop/test/wechat-connection.test.mjs`
Expected: FAIL because the controller does not exist.

- [ ] **Step 3: Implement the controller**

`createWechatConnectionController(deps)` with:

- `chooseRoot()`: opens the directory picker; stores the selected path in Main memory; returns `{ path }`.
- `importKeyRing()`: opens a JSON file picker; rejects files over 256 KiB; parses and validates `{version, keys}`; stores the parsed object in Main memory; returns `{version, keyCount}` only.
- `importImageKeys()`: opens a JSON file picker; rejects files over 4 KiB; validates `{xorKey:number, aesKey:string}`; stores in memory; returns `{configured:true}`.
- `connect()`: requires Windows, a staged root and key ring; shows a default-deny native consent dialog with the agreed copy; calls `supervisor.startCandidate({dataRoot,keyRing,imageKeys})`; verifies `coverage.required`; on failure cancels and returns `WECHAT_KEY_INVALID` or `WECHAT_PERMISSION_DENIED`; on success:
  1. read the previous config and remember its secret refs;
  2. generate refs with `wechat-key-ring-${uuid}` and optional `wechat-image-keys-${uuid}`;
  3. `secrets.set` for the key ring and image keys;
  4. `wechat.connection.set` with `{version:1,dataRoot,consentedAt,keyRingSecretRef,imageKeysSecretRef,secretBackend}`;
  5. on a config failure, delete the new refs, cancel the candidate, and return an error;
  6. `supervisor.promoteCandidate()`; on a promotion failure, restore the previous config (or clear it on first connect), keep the old live service, delete the new refs, and return an error;
  7. delete the previous config's secret refs when they differ from the new refs;
  8. clear staged values and return status.
- `cancel()`: cancels the candidate and clears staged values; leaves the live connection.
- `disconnect()`: stops the live supervisor; deletes configured secret refs; calls `wechat.connection.clear()`; returns disconnected.
- `status()`: reads config and supervisor state; returns `platformSupported`, configured/dataRoot/consentedAt/keyRingVersion/coverage/hasImageKeys/secretBackend; never key material.
- On platform not `win32`, `connect` returns `WECHAT_UNSUPPORTED`; status has `platformSupported:false`.
- Use `crypto.randomUUID()` for refs; no fixed refs.
- Do not log key values or file contents.

In `wechat-ipc.ts`:

- Add handlers for all eight connection channels; each handler calls `registrar.assertMainWindowSender(event)` before doing work.
- `registerWechatIpc` receives `getMainWindow` and a controller instance (or factory); `register.ts` passes `getMainWindow`.
- Keep the old channels until Task 12.

- [ ] **Step 4: Run connection tests and sender assertions**

Run: `node --test apps/desktop/test/wechat-connection.test.mjs`
Run: `node --test apps/desktop/test/*.test.mjs` for touched IPC tests.
Expected: PASS; the response contains no key values; an invalid file path cannot be supplied.

- [ ] **Step 5: Checkpoint**

Verify a verification failure leaves the old connection and secret refs untouched.

---

### Task 10: Main WeChat tool executor and host receiver

**Files:**
- Create: `apps/desktop/electron/main/wechat-tools.ts`
- Modify: `apps/desktop/electron/main/runtime/host.ts`
- Test: `apps/desktop/test/wechat-execute-notification.test.mjs` (create)

**Interfaces:**
- Consumes: `wechat.execute` notification, `callWechatService("tools.*")`, `isTurnDispatchable`.
- Produces: `wechat.resolveExecution` response with content blocks and stable error codes.

- [ ] **Step 1: Write the failing executor test**

```js
import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { executeWechatTool } = await import("../electron/main/wechat-tools.ts");

test("maps an image thumbnail and text into content blocks", async () => {
  const result = await executeWechatTool({
    toolName: "wechat_get_media",
    args: { mediaId: "srv:1" },
    callService: async () => ({
      text: JSON.stringify({ mediaId: "srv:1", delivered: "thumbnail" }),
      image: { data: "abc", mimeType: "image/jpeg" },
    }),
  });
  assert.deepEqual(result.content, [
    { type: "text", text: JSON.stringify({ mediaId: "srv:1", delivered: "thumbnail" }) },
    { type: "image", data: "abc", mimeType: "image/jpeg" },
  ]);
  assert.equal(result.ok, true);
});

test("returns stable tool errors", async () => {
  const result = await executeWechatTool({
    toolName: "wechat_list_sessions",
    args: {},
    callService: async () => { throw Object.assign(new Error("no"), { code: "WECHAT_NOT_CONNECTED" }); },
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "WECHAT_NOT_CONNECTED");
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `node --test apps/desktop/test/wechat-execute-notification.test.mjs`
Expected: FAIL because the executor does not exist.

- [ ] **Step 3: Implement the executor and receiver**

`wechat-tools.ts`:

```ts
export async function executeWechatTool(input: {
  toolName: string;
  args: unknown;
  callService?: (method: string, params: unknown) => Promise<unknown>;
}): Promise<{ ok: boolean; content: unknown; errorCode?: string }> {
  const methods: Record<string, string> = {
    wechat_list_sessions: "tools.list_sessions",
    wechat_get_messages: "tools.get_messages",
    wechat_get_media: "tools.get_media",
  };
  const method = methods[input.toolName];
  if (!method) {
    return {
      ok: false,
      errorCode: "TOOL_NOT_FOUND",
      content: [{ type: "text", text: JSON.stringify({ error: { code: "TOOL_NOT_FOUND" } }) }],
    };
  }
  const args = (input.args ?? {}) as Record<string, unknown>;
  if (input.toolName === "wechat_get_messages" && typeof args.sessionId !== "string") {
    return { ok: false, errorCode: "INVALID_ARGUMENT", content: [{ type: "text", text: "sessionId required" }] };
  }
  if (input.toolName === "wechat_get_media" && typeof args.mediaId !== "string") {
    return { ok: false, errorCode: "INVALID_ARGUMENT", content: [{ type: "text", text: "mediaId required" }] };
  }
  try {
    const call = input.callService ?? ((name, params) => callWechatService(name, params, 60_000));
    const result = await call(method, args) as { text?: string; image?: { data?: string; mimeType?: string } };
    const content: Array<Record<string, unknown>> = [
      { type: "text", text: typeof result?.text === "string" ? result.text : JSON.stringify(result) },
    ];
    if (result?.image?.data && result.image.mimeType) {
      content.push({ type: "image", data: result.image.data, mimeType: result.image.mimeType });
    }
    return { ok: true, content };
  } catch (error) {
    const code = (error as { code?: string })?.code ?? "TOOL_FAILED";
    return {
      ok: false,
      errorCode: code,
      content: [{ type: "text", text: JSON.stringify({ error: { code } }) }],
    };
  }
}
```

- Validate `limit` ranges and required `sessionId`/`mediaId` in Main as a second boundary; the service validates again.
- Never include the raw service error or key material.
- `runtime/host.ts`: add a `wechat.execute` branch analogous to `plugins.execute`:
  - Parse `executionId`, `sessionId`, `turnId`, `toolCallId`, `toolName`, `args`.
  - If `!isTurnDispatchable(sessionId, turnId)`, answer `{ok:false,errorCode:"TOOL_TURN_CANCELLED",content:{error:...}}`.
  - Otherwise call `executeWechatTool` and answer via `host.call("wechat.resolveExecution", payload)`.
  - Log only toolName/ok; never args/content.

- Add a test that reads the `"wechat.execute"` payload field list from `crates/host-core/src/rpc/mod.rs` and asserts the receiver consumes the same fields, following `plugin-execute-notification.test.mjs`.

- [ ] **Step 4: Run the tests**

Run: `node --test apps/desktop/test/wechat-execute-notification.test.mjs`
Run: `node --test apps/desktop/test/plugin-execute-notification.test.mjs`
Expected: PASS.

- [ ] **Step 5: Checkpoint**

Confirm no renderer or plugin path can invoke `wechat.execute` directly.

---

### Task 11: Settings -> WeChat renderer surface

**Files:**
- Modify: `apps/desktop/src/lib/settings-search.ts`
- Modify: `apps/desktop/src/features/settings/SettingsPage.tsx` (icon map)
- Modify: `apps/desktop/src/features/settings/SettingsDestinationContent.tsx`
- Create: `apps/desktop/src/features/wechat/wechat-api.ts`
- Create: `apps/desktop/src/features/wechat/WechatSettingsPage.tsx`
- Create: `apps/desktop/src/features/wechat/WechatConnectionCard.tsx`
- Modify: nine `packages/i18n/src/locales/*/index.ts` catalogs
- Test: `apps/desktop/test/wechat-settings-render.test.mjs` (create)

**Interfaces:**
- Consumes: IPC connection channels and shared `WechatConnectionStatus`.
- Produces: a `wechat` Settings destination with disconnected/verifying/connected/error states.

- [ ] **Step 1: Write the failing UI test**

```js
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

async function withWechatRender(run) {
  const server = await createServer({
    root: ROOT,
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { WechatConnectionCard } = await server.ssrLoadModule(
      "/src/features/wechat/WechatConnectionCard.tsx",
    );
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } } });
    return run((status) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(WechatConnectionCard, { status }),
        ),
      ),
    );
  } finally {
    await server.close();
  }
}

test("renders disconnected, connected, and error states", async () => {
  await withWechatRender((render) => {
    assert.match(
      render({ state: "disconnected", configured: false, platformSupported: true }),
      /Connect WeChat/,
    );
    assert.match(
      render({
        state: "connected",
        configured: true,
        platformSupported: true,
        coverage: { matched: 20, total: 20 },
      }),
      /20 \/ 20/,
    );
    assert.match(
      render({
        state: "error",
        configured: false,
        platformSupported: true,
        errorCode: "WECHAT_KEY_INVALID",
      }),
      /WECHAT_KEY_INVALID/,
    );
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `node --test apps/desktop/test/wechat-settings-render.test.mjs`
Expected: FAIL because the component/page do not exist.

- [ ] **Step 3: Implement the Settings surface**

- Add `"wechat"` to `SettingsTabId` and `SETTINGS_NAV` in `settings-search.ts`; use group `workspace`, label/title keys `settings.nav.wechat` / `settings.wechat`, and keyword keys for the connection rows.
- Add `wechat: <IconChat size={14} />` to the `SettingsPage.tsx` icon map.
- Add `{tab === "wechat" && <WechatSettingsPage />}` in `SettingsDestinationContent.tsx`.
- `wechat-api.ts` wraps the eight connection channels with `window.piDesktop.invoke`, unwraps `Result<T>`, and preserves `code`/`errorCode`.
- `WechatSettingsPage.tsx` owns loading/refreshing/error state, calls `status()` on mount and after actions, and renders `WechatConnectionCard`.
- `WechatConnectionCard.tsx` is presentational, accepts optional action callbacks (defaulting to no-ops so the render test can render status alone), and uses `SettingsCard`, `SettingsRow`, `Button`, `Field`, `Badge`, and existing settings classes:
  - disconnected: choose root, import key ring, optional image keys, consent checkbox, Connect.
  - verifying: spinner/status and Cancel.
  - connected: data root, layer/matched/total, image-key status, `file_fallback` warning, Refresh, Replace keys, Disconnect.
  - error: error code/i18n message and retry.
  - unsupported platform: explicit unsupported state, actions disabled.
- The consent checkbox is presentation only; Main's native dialog remains authoritative. The UI copy includes the local read-only and AI-provider egress notice.
- Add i18n keys to all nine catalogs; run `pnpm --filter @pi-desktop/i18n test`.
- No raw `window.piDesktop.invoke` in components; no arbitrary path input; no key display.

- [ ] **Step 4: Run UI, i18n, style, and typecheck**

Run: `node --test apps/desktop/test/wechat-settings-render.test.mjs`
Run: `pnpm --filter @pi-desktop/i18n test`
Run: `pnpm --filter @pi-desktop/desktop typecheck`
Run: `pnpm lint`
Expected: PASS; no raw invoke or inline primitives.

- [ ] **Step 5: Checkpoint**

Review the Settings diff and confirm the first-run wizard/Conversations screen is untouched.

---

### Task 12: Remove the spike path, add E2E/real acceptance, and sync docs

**Files:**
- Delete: `apps/desktop/resources/plugins/spike.wechat/` (manifest and `main.cjs`)
- Modify: `packages/shared/src/protocol.ts`, `apps/desktop/electron/main/ipc/wechat-ipc.ts`, `apps/desktop/electron/main/wechat-service.ts`
- Create: `scripts/e2e-wechat-tools.mjs`
- Create: `scripts/wechat/accept-real-tools.mjs` (manual, authorized test account)
- Modify: P0 report/SOP and relevant spec docs
- Remove the plugin/probe/env-dependent spike harness files under `spikes/wechat-data-service/`: `accept-s5s6.mjs`, `accept-s3.mjs`, `accept-s4.mjs`, `main.cjs`, and `service.cjs`. Keep `package.json`, `package-lock.json`, `.gitignore`, `stage-packaged-service.mjs`, and the README for the still-pending real-mode packaging work; update the README to state that P1-A did not change packaging and that the staging script must be extended for the P1 service files/deps before use. The P0 report/SOP keep their historical evidence but mark the removed commands as retired.

**Interfaces:**
- Consumes: all earlier tasks.
- Produces: one product path, a fixture model-tool E2E, a real-account acceptance command, and synchronized docs.

- [ ] **Step 1: Write the failing E2E**

Create `scripts/e2e-wechat-tools.mjs` following `scripts/e2e-fixed-tool-declarations.mjs`:

- Start a real host-core process and an agent sidecar with a mock provider that emits a tool call to `wechat_list_sessions`.
- Act as the desktop runner for `wechat.execute`; answer with a fixture sessions payload.
- Assert the model receives a successful tool result and the host emitted `wechat.execute`.
- Also assert a cancelled turn does not execute the tool.

Run: `node scripts/e2e-wechat-tools.mjs`
Expected: FAIL until the spike path is removed and the new bridge is wired.

- [ ] **Step 2: Remove the spike path**

- Delete `apps/desktop/resources/plugins/spike.wechat`.
- Remove `wechatPluginToolProbe` and `wechatReadFile` from `IPC.invoke` and `wechat-ipc.ts`; remove the probe registry type and `wechatReadFile` from `wechat-service.ts`.
- Apply `assertMainWindowSender` to the retained `sessions.list`, `messages.list`, `media.get`, `keys.status`, and `scope.status` handlers. They stay typed and sender-asserted for P1-B/tests, but the P1-A Settings page uses only the connection/status channels.
- Remove the `files.read` service method if no test still needs it; keep `scope.status`.
- Remove `PI_SPIKE_*` / `PI_WECHAT_*` env fallbacks and `...process.env` from the service adapter. The supervisor's `env: {}` is the single path.
- Rename the service process name from `wechat-data-spike` to `wechat-data`.
- Delete/retire `spikes/wechat-data-service` scripts that depend on the plugin/probe/env; update the P0 report/SOP with a note that the spike harness was retired and the P1 commands live in the new script.
- Keep the vendored `wdecode` reader and the service tests.

- [ ] **Step 3: Add real-account acceptance**

`scripts/wechat/accept-real-tools.mjs`:

- Runs in Node, not in the product UI, and reads `PI_WECHAT_TEST_ACCOUNT`, `PI_WECHAT_TEST_KEYS`, and optional `PI_WECHAT_TEST_IMAGE_KEYS` from the shell only; this is a test harness, not the production path.
- Creates `packages/wechat-data/src/handler.cjs` with the real mode, connects with the authorized root/key ring, and calls `tools.list_sessions`, `tools.get_messages`, and `tools.get_media` directly. It does not open native dialogs or the renderer.
- Asserts sessions/messages counts, coverage, image thumbnail or metadata, and that stdout contains no key or message content. It records only redacted counts.
- Uses no persistent decrypted copies and deletes temporary profiles/artifacts.
- Run only with the authorized test account after explicit user approval. The Main consent/secrets path is covered by Task 9 tests and the fixture tool E2E, not by this real-data harness.

- [ ] **Step 4: Sync docs and run the full gate**

Update:

- `docs/spec/03-runtime/06-host-rpc-protocol.md`: `wechat.connection.*`, `wechat.execute`, `wechat.resolveExecution`.
- `docs/spec/03-runtime/03-tools-and-permissions.md`: WeChat risk/Plan/budget and the native family.
- `docs/spec/03-runtime/14-secrets-storage.md`: app-scoped WeChat refs and `file_fallback` warning.
- `docs/spec/04-ux/01-ui-ia.md`: Settings -> WeChat destination.
- `docs/spec/06-delivery/04-e2e-test-plan.md`: the new fixture/real scenarios.
- P0 report/SOP: retired spike paths and P1-A commands.

Run:

```bash
pnpm build:js
pnpm --filter @pi-desktop/shared test
pnpm --filter @pi-desktop/agent-runtime test
pnpm --filter @pi-desktop/wechat-data test
pnpm --filter @pi-desktop/desktop typecheck
pnpm lint
cargo fmt --check
cargo test -p host-core --locked
cargo clippy -p host-core --all-targets
node scripts/e2e-wechat-tools.mjs
node scripts/check-architecture.mjs
```

Expected: all pass except the real-account acceptance, which remains a manual authorized run.

- [ ] **Step 5: Final checkpoint**

Review `git status`, the task diff, and the delivery report. Do not push, merge, or delete worktrees without explicit authorization.

---

## Self-Review

- Spec coverage: connection consent/secrets (Task 9), candidate/live verification (Task 8), native tool policy (Task 4), runtime declarations (Task 5), service tool limits/media (Task 7), model E2E (Task 12), Settings UI (Task 11), spike cleanup (Task 12).
- No placeholders: every task names files, interfaces, test commands, expected results, and behavior.
- Type consistency: `WechatToolName`, `WechatConnectionStatus`, `WECHAT_*` codes, `tools.*` service methods, and `wechat.execute`/`wechat.resolveExecution` names are used consistently.

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-12-04-wechat-assistant-p1a-data-path.md`.

Two execution options:

1. **Subagent-Driven (recommended)** — dispatch a fresh subagent per task, review between tasks, fast iteration.
2. **Inline Execution** — execute tasks in this session with checkpoints, using the executing-plans skill.

No commits, pushes, merges, or worktree cleanup happen without explicit authorization.
