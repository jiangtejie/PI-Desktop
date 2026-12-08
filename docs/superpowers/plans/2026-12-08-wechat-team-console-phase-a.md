# WeChat Team Console — Phase A Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the identity and read-only foundation of the team console: host-core operator directory (schema v38), Main-enforced operator sessions with light PIN login and idle lock, the boot/shift/settings UI, an audit skeleton, and deterministic waiting-for-reply data for the conversation list.

**Architecture:** Operators, shift log, and audit rows live in host-core (Rust) and are reached through `wechat.operators.*` / `wechat.shift.*` / `wechat.audit.*` RPC. Electron Main owns the session state (role checks, scrypt hashing, idle expiry) and exposes sender-asserted IPC to the renderer. The renderer only presents state and collects PINs; it never decides a role. Waiting-for-reply is derived deterministically from the last inbound message and adds two optional session fields plus a list filter.

**Tech Stack:** Rust (rusqlite), Electron Main (TypeScript, node:crypto scrypt), React + zustand renderer, i18next 9 locales, node:test + Vite SSR harness, wechat-data fixture service.

**Spec:** `docs/spec/01-product/06-wechat-team-console.md`

## Global Constraints

- WeChat capabilities are Windows-gated; other platforms keep the shell but hide WeChat surfaces.
- Additive contracts only in Phase A: new optional fields, new tables, new channels. No existing IPC/RPC field changes semantics.
- Role enforcement is authoritative in Electron Main; renderer hiding is presentation only.
- PINs never enter logs, audit payloads, error messages, or renderer state after verification. scrypt params: N=16384, r=8, p=1, 32-byte key, 16-byte random salt.
- Schema upgrades are forward-only with `create_migration_backup` and `user_version` stamping (v38).
- Behavior that could send/reply stays out of Phase A; nothing in this plan performs WeChat writes.
- Commits: semantic prefix + body; stage explicit paths; no unrelated refactors.
- Regression gates per task: the listed commands must pass before commit; never report a skipped command as passing.

---

## File Structure

Created:

- `crates/host-core/src/db/wechat_team.rs` — v38 schema (operators, shift log, audit), records, store methods, migration, unit tests.
- `crates/host-core/src/rpc/wechat_team.rs` — `wechat.operators.*`, `wechat.shift.*`, `wechat.audit.*` handlers + tests.
- `apps/desktop/electron/main/wechat-operator-session.ts` — session manager (scrypt, roles, idle/admin expiry).
- `apps/desktop/electron/main/ipc/wechat-operators-ipc.ts` — sender-asserted operator channels.
- `apps/desktop/src/features/operators/use-wechat-operator.ts` — renderer session store (IPC-backed).
- `apps/desktop/src/features/operators/OperatorGate.tsx` — boot/shift/lock overlay (setup, select, PIN).
- `apps/desktop/src/features/settings/team/TeamSettingsPage.tsx` — operator directory + idle-lock settings.
- `apps/desktop/src/features/wechat/data/WechatDataPage.tsx` — audit list shell (export stays a placeholder).
- `apps/desktop/src/features/wechat/conversations/conversation-waiting.ts` — pure waiting rule.
- `apps/desktop/test/wechat-operators-ipc.test.mjs`, `wechat-operator-gate.test.mjs`, `wechat-team-settings.test.mjs`, `wechat-data-audit.test.mjs`, `wechat-conversation-waiting.test.mjs`.

Modified:

- `crates/host-core/src/db.rs` — version 38, re-export, migration registration.
- `crates/host-core/src/db/repositories.rs` — fresh-DB init + v37→v38 arm.
- `crates/host-core/src/rpc/mod.rs` — route `wechat.operators.` / `wechat.shift.` / `wechat.audit.`.
- `packages/shared/src/protocol.ts` — IPC channel names.
- `packages/shared/src/wechat.ts` — operator/session/audit types, session `lastMessageIsSend`/`lastMessageKind`.
- `apps/desktop/electron/main/ipc/register.ts` — register the operator IPC.
- `apps/desktop/src/features/app/AppShell.tsx` — gate the shell on the operator session; Data route.
- `apps/desktop/src/lib/settings-search.ts` — `team` settings tab.
- `apps/desktop/src/features/settings/SettingsDestinationContent.tsx` — render the team page.
- `apps/desktop/src/features/wechat/conversations/conversations-controller.ts` — request last direction.
- `apps/desktop/src/features/wechat/conversations/ConversationList.tsx` — all/waiting filter.
- `packages/wechat-data/src/handler.cjs` — `includeLastDirection` for `sessions.list`.
- All nine locale catalogs under `packages/i18n/src/locales/*/index.ts`.

---

### Task 1: A1 — host-core v38 team identity store and RPC

**Files:**
- Create: `crates/host-core/src/db/wechat_team.rs`
- Create: `crates/host-core/src/rpc/wechat_team.rs`
- Modify: `crates/host-core/src/db.rs`
- Modify: `crates/host-core/src/db/repositories.rs`
- Modify: `crates/host-core/src/rpc/mod.rs`
- Test: inline `#[cfg(test)]` modules in both new files

**Interfaces:**
- Consumes: `super::{Database, create_migration_backup}` patterns from `db/wechat_issues.rs`.
- Produces (libraries used by A2/A4):
  - `pub(crate) const SCHEMA: &str` (operators, shift log, audit tables)
  - `pub(super) fn migrate(conn: &Connection, path: &Path) -> Result<()>`
  - `pub(crate) struct OperatorRecord { id: String, name: String, role: String, pin_hash: String, pin_salt: String, disabled: bool, created_at: i64, updated_at: i64 }`
  - `pub(crate) struct ShiftRecord { id: i64, operator_id: String, started_at: i64, ended_at: Option<i64>, end_reason: Option<String> }`
  - `Database::wechat_operator_list() -> Result<Vec<OperatorRecord>>`
  - `Database::wechat_operator_create(id, name, role, pin_hash, pin_salt) -> Result<OperatorRecord>`
  - `Database::wechat_operator_update(id, name: Option<&str>, role: Option<&str>, disabled: Option<bool>) -> Result<OperatorRecord>` (rejects removing/disabling the last enabled admin)
  - `Database::wechat_operator_secret(id) -> Result<Option<(String, String)>>` (hash, salt; disabled → None)
  - `Database::wechat_shift_open(operator_id, at) -> Result<ShiftRecord>`, `wechat_shift_close(at, reason) -> Result<Option<ShiftRecord>>`, `wechat_shift_current() -> Result<Option<ShiftRecord>>`
  - `Database::wechat_audit_append(kind, operator_id: Option<&str>, conversation_id: Option<&str>, message_id: Option<&str>, decision_id: Option<&str>, status: &str, reason_code: Option<&str>, payload: &str, at) -> Result<i64>`
  - `Database::wechat_audit_list(operator_filter: Option<&str>, limit: i64) -> Result<Vec<Value>>` (newest first)
- RPC methods (Main-only client):
  - `wechat.operators.list` → `{ operators: [{ id, name, role, disabled, hasPin }] }` (never hash/salt)
  - `wechat.operators.create` `{ id, name, role, pinHash, pinSalt }` → `{ operator }`
  - `wechat.operators.update` `{ id, name?, role?, disabled? }` → `{ operator }`
  - `wechat.operators.secret` `{ id }` → `{ pinHash, pinSalt }` (Main-only; disabled → stable `WECHAT_AUTH_FAILED`)
  - `wechat.shift.start` `{ operatorId, at }` / `wechat.shift.end` `{ at, reason }` / `wechat.shift.current` → `{ shift }` / `{ shift: null }`
  - `wechat.audit.append` `{ kind, operatorId?, conversationId?, messageId?, decisionId?, status, reasonCode?, payload?, at }` → `{ id }`
  - `wechat.audit.list` `{ operatorId?, limit }` → `{ rows }`

- [ ] **Step 1: Write the failing store tests**

Add to `crates/host-core/src/db/wechat_team.rs`:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn db() -> Database {
        // Fresh init runs the full schema chain, v38 included.
        let dir = std::env::temp_dir().join(format!("pi-team-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Database::open(dir.join("pi.db")).unwrap()
    }

    #[test]
    fn operators_round_trip_and_secrets_are_readable() {
        let db = db();
        db.wechat_operator_create("op1", "Li", "admin", "aa", "bb").unwrap();
        assert_eq!(db.wechat_operator_list().unwrap().len(), 1);
        assert_eq!(
            db.wechat_operator_secret("op1").unwrap(),
            Some(("aa".into(), "bb".into()))
        );
    }

    #[test]
    fn the_last_enabled_admin_cannot_be_removed() {
        let db = db();
        db.wechat_operator_create("op1", "Li", "admin", "aa", "bb").unwrap();
        assert!(db.wechat_operator_update("op1", None, Some("operator"), None).is_err());
        assert!(db.wechat_operator_update("op1", None, None, Some(true)).is_err());
        db.wechat_operator_create("op2", "Zhao", "admin", "cc", "dd").unwrap();
        db.wechat_operator_update("op1", None, Some("operator"), None).unwrap();
    }

    #[test]
    fn a_disabled_operator_has_no_secret() {
        let db = db();
        db.wechat_operator_create("op1", "Li", "admin", "aa", "bb").unwrap();
        db.wechat_operator_create("op2", "Zhao", "operator", "cc", "dd").unwrap();
        db.wechat_operator_update("op2", None, None, Some(true)).unwrap();
        assert!(db.wechat_operator_secret("op2").unwrap().is_none());
    }

    #[test]
    fn one_shift_is_open_at_a_time() {
        let db = db();
        db.wechat_operator_create("op1", "Li", "admin", "aa", "bb").unwrap();
        let shift = db.wechat_shift_open("op1", 100).unwrap();
        assert_eq!(db.wechat_shift_current().unwrap().unwrap().id, shift.id);
        db.wechat_shift_close(200, "switch").unwrap();
        assert!(db.wechat_shift_current().unwrap().is_none());
    }

    #[test]
    fn audit_rows_filter_by_operator_and_return_newest_first() {
        let db = db();
        let first = db.wechat_audit_append("shift", Some("op1"), None, None, None, "ok", None, "{}", 10).unwrap();
        let second = db.wechat_audit_append("shift", Some("op2"), None, None, None, "ok", None, "{}", 20).unwrap();
        let rows = db.wechat_audit_list(Some("op1"), 10).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"].as_i64(), Some(first));
        let all = db.wechat_audit_list(None, 10).unwrap();
        assert_eq!(all[0]["id"].as_i64(), Some(second));
    }
}
```

- [ ] **Step 2: Run the store tests and verify they fail**

Run: `cargo test -p host-core wechat_team --locked`
Expected: FAIL to compile (`wechat_team` module does not exist).

- [ ] **Step 3: Implement the schema, records, and store methods**

Create `crates/host-core/src/db/wechat_team.rs` (schema is one batch so fresh DB and migration cannot drift):

```rust
use super::*;
use serde::Serialize;

pub(crate) const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS wechat_operators (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','operator')),
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wechat_shift_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operator_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT
);
CREATE TABLE IF NOT EXISTS wechat_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  operator_id TEXT,
  conversation_id TEXT,
  message_id TEXT,
  decision_id TEXT,
  status TEXT NOT NULL,
  reason_code TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS wechat_audit_recent ON wechat_audit (created_at DESC);
CREATE INDEX IF NOT EXISTS wechat_audit_operator ON wechat_audit (operator_id, created_at DESC);
"#;

/// v38 adds the team identity tables and the audit ledger. No existing table
/// is touched.
pub(super) fn migrate(conn: &Connection, path: &Path) -> Result<()> {
    create_migration_backup(conn, path, 37)?;
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(SCHEMA)?;
    tx.pragma_update(None, "user_version", 38)?;
    tx.commit().context("commit team identity migration")
}
```

Add structs (`#[derive(Debug, Clone, Serialize)]`, camelCase serde) and the `impl Database` methods. Use `now_ms()` via `std::time::SystemTime` in tests' callers; methods take explicit timestamps where sensible. Constant-time compare:

```rust
fn hash_matches(stored: &str, provided: &str) -> bool {
    if stored.len() != provided.len() { return false; }
    stored.bytes().zip(provided.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}
```

Last-admin guard inside `update` reads the current row and counts other enabled admins in the same transaction.

- [ ] **Step 4: Register schema and migration**

- `crates/host-core/src/db.rs`: `pub const SCHEMA_VERSION: i64 = 38;`, `mod wechat_team;`, `pub(crate) use wechat_team::SCHEMA as WECHAT_TEAM_SCHEMA;`
- `crates/host-core/src/db/repositories.rs`: fresh DB `tx.execute_batch(WECHAT_TEAM_SCHEMA)?;` after the issues schema; post-match step:

```rust
if version == 37 {
    super::wechat_team::migrate(&conn, path)?;
}
```

- [ ] **Step 5: Run the store tests and the host-core gate**

Run: `cargo test -p host-core wechat_team --locked`
Expected: PASS (5 tests).
Run: `cargo fmt -p host-core -- --check`
Expected: no diff.

- [ ] **Step 6: Add the RPC handler tests (failing first)**

In `crates/host-core/src/rpc/wechat_team.rs`, mirror the `rpc/wechat_issues.rs` test harness (`test_state()`, `handle()`), then assert:

```rust
#[test]
fn operators_are_listed_without_secrets() {
    let (_dir, st) = test_state();
    handle(&st, "wechat.operators.create", json!({
        "id": "op1", "name": "Li", "role": "admin", "pinHash": "aa", "pinSalt": "bb"
    })).unwrap();
    let listed = handle(&st, "wechat.operators.list", json!({})).unwrap();
    let row = &listed["operators"][0];
    assert_eq!(row["name"], "Li");
    assert_eq!(row["hasPin"], true);
    assert!(row.get("pinHash").is_none() && row.get("pinSalt").is_none());
}

#[test]
fn secrets_come_from_the_secret_method_only() {
    let (_dir, st) = test_state();
    handle(&st, "wechat.operators.create", json!({
        "id": "op1", "name": "Li", "role": "admin", "pinHash": "aa", "pinSalt": "bb"
    })).unwrap();
    let secret = handle(&st, "wechat.operators.secret", json!({ "id": "op1" })).unwrap();
    assert_eq!(secret["pinHash"], "aa");
    assert_eq!(secret["pinSalt"], "bb");
    let unknown = handle(&st, "wechat.operators.secret", json!({ "id": "missing" }));
    assert!(unknown.is_err());
}

#[test]
fn shift_and_audit_methods_round_trip() {
    let (_dir, st) = test_state();
    handle(&st, "wechat.operators.create", json!({
        "id": "op1", "name": "Li", "role": "admin", "pinHash": "aa", "pinSalt": "bb"
    })).unwrap();
    handle(&st, "wechat.shift.start", json!({ "operatorId": "op1", "at": 100 })).unwrap();
    assert_eq!(handle(&st, "wechat.shift.current", json!({})).unwrap()["shift"]["operatorId"], "op1");
    let id = handle(&st, "wechat.audit.append", json!({
        "kind": "shift", "operatorId": "op1", "status": "ok", "at": 100
    })).unwrap()["id"].as_i64().unwrap();
    let rows = handle(&st, "wechat.audit.list", json!({ "operatorId": "op1", "limit": 10 })).unwrap();
    assert_eq!(rows["rows"][0]["id"].as_i64(), Some(id));
}
```

- [ ] **Step 7: Implement the RPC handlers and routing**

Copy the `rpc/wechat_issues.rs` structure: `handle(st, method, params)` match, `required_str`, `optional_bool`, `optional_i64`, `invalid()`. Serialize operators without `pin_hash`/`pin_salt` by mapping to a sanitized `json!` with `hasPin = !pin_hash.is_empty()`. `wechat.operators.secret` returns the hash and salt for Main only; a disabled or missing operator is a stable `WECHAT_AUTH_FAILED` error.

In `crates/host-core/src/rpc/mod.rs` add before the issues route:

```rust
method if method.starts_with("wechat.operators.")
    || method.starts_with("wechat.shift.")
    || method.starts_with("wechat.audit.") =>
{
    let st = state.lock().await;
    wechat_team::handle(&st, method, params)
}
```

Declare `mod wechat_team;` next to `mod wechat_issues;`.

- [ ] **Step 8: Run the full host-core gate and commit**

Run: `cargo test -p host-core wechat_team --locked`
Run: `cargo fmt -p host-core -- --check`
Run: `cargo clippy -p host-core --all-targets` (baseline warnings only: 3 known)
Run: `cargo build -p host-core`

```bash
git add crates/host-core/src/db/wechat_team.rs crates/host-core/src/rpc/wechat_team.rs crates/host-core/src/db.rs crates/host-core/src/db/repositories.rs crates/host-core/src/rpc/mod.rs
git commit -m "feat(host-core): add the v38 team identity and audit store"
```

---

### Task 2: A2 — Main operator session, scrypt, and role-checked IPC

**Files:**
- Create: `apps/desktop/electron/main/wechat-operator-session.ts`
- Create: `apps/desktop/electron/main/ipc/wechat-operators-ipc.ts`
- Modify: `packages/shared/src/protocol.ts`
- Modify: `packages/shared/src/wechat.ts`
- Modify: `apps/desktop/electron/main/ipc/register.ts`
- Test: `apps/desktop/test/wechat-operators-ipc.test.mjs`

**Interfaces:**
- Consumes: host RPC from A1 (`wechat.operators.*`, `wechat.shift.*`, `wechat.audit.*`).
- Produces:
  - Shared types: `WechatOperatorRole = "admin" | "operator"`; `WechatOperatorSummary { id, name, role, disabled, hasPin }`; `WechatOperatorSession { operatorId, name, role, adminUnlocked, expiresAt }`; `WechatOperatorList { operators, session }`; `WechatAuditRow { id, kind, operatorId, conversationId, messageId, decisionId, status, reasonCode, createdAt }`.
  - Channels in `IPC.invoke`: `wechatOperatorsList = "pi-desktop/wechat/operators.list"`, `wechatOperatorsVerify`, `wechatOperatorsTouch`, `wechatOperatorsLock`, `wechatOperatorsCreate`, `wechatOperatorsUpdate`, `wechatOperatorsAdminUnlock`, `wechatAuditList`.
  - `createWechatOperatorSession(deps: { getHost: () => Host | null; now?: () => number })` with `list()`, `verify(operatorId, pin?)`, `touch()`, `lock()`, `adminUnlock(pin)`, `requireAdmin()`, `snapshot()`.
  - IPC errors: `WECHAT_AUTH_REQUIRED` (no session / expired / admin locked), `WECHAT_FORBIDDEN` (wrong role), `WECHAT_AUTH_FAILED` (bad PIN).

- [ ] **Step 1: Write the failing session-manager tests**

Create `apps/desktop/test/wechat-operators-ipc.test.mjs` using the `wechat-issues-ipc.test.mjs` transpile harness (stub `electron`, `../wechat-connection`, `../wechat-service` if needed). Fake host:

```js
const hash = (pin, salt) =>
  scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex");
const operators = new Map([
  ["op1", { id: "op1", name: "Li", role: "admin", pinHash: hash("1234", "s1"), pinSalt: "s1", disabled: false }],
  ["op2", { id: "op2", name: "Zhao", role: "operator", pinHash: null, pinSalt: null, disabled: false }],
]);
const host = { call: async (method, params) => route(method, params) };
```

Tests to pin:

```js
test("verify starts a shift and returns the operator session", async () => {
  const session = createSession({ getHost: () => host, now: () => 1000 });
  const result = await session.verify("op1", "1234");
  assert.equal(result.operatorId, "op1");
  assert.equal(result.role, "admin");
  assert.equal(result.adminUnlocked, false);
});

test("an operator without a PIN verifies without one", async () => {
  const session = createSession({ getHost: () => host, now: () => 1000 });
  assert.equal((await session.verify("op2")).operatorId, "op2");
});

test("idle expiry locks the session and closes the shift", async () => {
  let now = 1000;
  const session = createSession({ getHost: () => host, now: () => now });
  await session.verify("op2");
  now += 10 * 60 * 1000 + 1;
  await rejectsCode(session.requireSession(), "WECHAT_AUTH_REQUIRED");
  assert.deepEqual(closedShifts.at(-1), { at: now, reason: "idle" });
});

test("admin actions require an unlocked admin session that expires", async () => {
  let now = 1000;
  const session = createSession({ getHost: () => host, now: () => now });
  await session.verify("op1", "1234");
  await rejectsCode(session.requireAdmin(), "WECHAT_AUTH_REQUIRED");
  await session.adminUnlock("1234");
  session.requireAdmin();
  now += 5 * 60 * 1000 + 1;
  await rejectsCode(session.requireAdmin(), "WECHAT_AUTH_REQUIRED");
});

test("an operator session is forbidden from admin actions", async () => {
  const session = createSession({ getHost: () => host, now: () => 1000 });
  await session.verify("op2");
  await session.adminUnlock("1234").catch((error) => assert.equal(error.errorCode, "WECHAT_FORBIDDEN"));
});
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `cd apps/desktop && node --test test/wechat-operators-ipc.test.mjs`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement the session manager**

`wechat-operator-session.ts`:

```ts
const SESSION_IDLE_MS = 10 * 60 * 1000;
const ADMIN_IDLE_MS = 5 * 60 * 1000;

function scryptHash(pin: string, salt: string): string {
  return scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex");
}

export function createWechatOperatorSession({ getHost, now = Date.now }: {...}) {
  let current: { operatorId: string; name: string; role: Role; shiftId: number; lastAt: number; adminUntil: number | null } | null = null;
  // requireSession(): throw auth error when null or now() - lastAt > SESSION_IDLE_MS
  // touch(): extend lastAt, host.call("wechat.shift.current") not needed per touch
  // verify(id, pin?): host.call("wechat.operators.list") find hasPin; when a PIN is
  //   required, host.call("wechat.operators.secret", { id }) -> { pinHash, pinSalt },
  //   compute scrypt(pin, pinSalt) and compare with pinHash using a constant-time
  //   hex comparison. Never log the PIN or the hash.
  //   start shift via wechat.shift.start; set current; audit "login" ok
  //   on failure audit login_failed and throw WECHAT_AUTH_FAILED
  // lock(reason): host.call("wechat.shift.end"); audit; current = null
  // adminUnlock(pin): requireSession + role admin; verify pin via secret + scrypt; adminUntil = now + ADMIN_IDLE_MS
  // requireAdmin(): requireSession(); if adminUntil === null || expired -> WECHAT_AUTH_REQUIRED
}
```

The host never sees plaintext PINs. Main fetches `wechat.operators.secret` (hash + salt across the trusted Main-only boundary), computes `scrypt(pin, salt)`, and compares with a constant-time hex comparison before recording the shift. Renderer-supplied PINs are bounded to 64 characters and dropped immediately after hashing; they are never logged or audited.

- [ ] **Step 4: Implement the IPC module**

`wechat-operators-ipc.ts` mirrors `wechat-issues-ipc.ts`: `assertSender`, `readFields` allowlists per channel, role checks via `session.requireAdmin()` for create/update/adminUnlock and `requireSession()` for touch/lock; PIN strings are bounded (≤64 chars) and never logged. Channels: list, verify, touch, lock, create, update, adminUnlock, auditList. `operators.list` returns `{ operators, session }`.

Wire in `register.ts`:

```ts
registerWechatOperatorsIpc({
  registrar, getMainWindow,
  getHost,
  session: wechatOperatorSession,
});
```

Create the singleton next to the connection controller.

- [ ] **Step 5: Run the tests, typecheck, and commit**

Run: `cd apps/desktop && node --test test/wechat-operators-ipc.test.mjs`
Run: `pnpm --filter @pi-desktop/desktop typecheck`
Run: `pnpm lint`

```bash
git add apps/desktop/electron/main/wechat-operator-session.ts apps/desktop/electron/main/ipc/wechat-operators-ipc.ts apps/desktop/electron/main/ipc/register.ts packages/shared/src/protocol.ts packages/shared/src/wechat.ts apps/desktop/test/wechat-operators-ipc.test.mjs
git commit -m "feat(wechat): enforce operator sessions and roles in Main"
```

---

### Task 3: A3 — Operator gate, rail identity, and Team settings

**Files:**
- Create: `apps/desktop/src/features/operators/use-wechat-operator.ts`
- Create: `apps/desktop/src/features/operators/OperatorGate.tsx`
- Create: `apps/desktop/src/features/settings/team/TeamSettingsPage.tsx`
- Modify: `apps/desktop/src/features/app/AppShell.tsx`
- Modify: `apps/desktop/src/features/wechat/shell/PrivateDomainNav.tsx`
- Modify: `apps/desktop/src/lib/settings-search.ts`
- Modify: `apps/desktop/src/features/settings/SettingsDestinationContent.tsx`
- Modify: nine locale catalogs
- Test: `apps/desktop/test/wechat-operator-gate.test.mjs`, `apps/desktop/test/wechat-team-settings.test.mjs`

**Interfaces:**
- Consumes: IPC from A2 (`operators.list/verify/touch/lock/create/update/adminUnlock`).
- Produces: `useWechatOperator()` store `{ status: "loading" | "setup" | "locked" | "active", operators, session, error, verify, touch, lock, create, update, adminUnlock }`; `<OperatorGate />` rendered by AppShell above all content while `status !== "active"`; `<TeamSettingsPage />` registered as the `team` settings tab.

- [ ] **Step 1: Write failing SSR tests for the gate**

`wechat-operator-gate.test.mjs` renders `OperatorGateView` (separate pure view component) through Vite SSR like `wechat-issues-panel.test.mjs`:

```js
test("the setup state creates the first administrator", ...);
// renders name + PIN + confirm fields and a disabled submit until valid
test("the select state lists operators and asks for a PIN only when needed", ...);
// operator without hasPin shows no PIN input; one with hasPin does
test("the locked state explains the idle lock and offers re-entry", ...);
```

Source pins in the same file: AppShell renders `<OperatorGate />`; the store touches on pointer/keyboard activity and calls `lock` when the session expiry passes.

- [ ] **Step 2: Run and verify failure**

Run: `cd apps/desktop && node --test test/wechat-operator-gate.test.mjs`
Expected: FAIL (component missing).

- [ ] **Step 3: Implement the store and the gate**

- `use-wechat-operator.ts`: zustand store; `refresh()` calls `operators.list`; `verify(id, pin)` calls IPC and stores the session; a `useEffect` timer checks `expiresAt` and flips to `locked`; activity listeners (`pointerdown`, `keydown`) call `touch` at most once per 60 s and extend `expiresAt`.
- `OperatorGate.tsx`: `portalOverlay` + `ModalLayer` full-screen gate (same primitives as dialogs). States: loading spinner; setup form (name, role fixed admin, PIN ≥4 and confirm); select list (operator cards, PIN input only when `hasPin`); locked copy with "switch operator" (same as select). Errors show the stable code mapping, never the PIN.
- Gate is rendered from AppShell:

```tsx
{operator.status !== "active" ? <OperatorGate /> : null}
```

and the shell body keeps rendering underneath (gate overlays it) so startup work is not blocked.

- [ ] **Step 4: Implement rail identity and Team settings**

- `PrivateDomainNav` footer: above the settings gear, a `TooltipButton` with the operator initials/name; tooltip shows name + role; click opens the gate (switch). Hide when no session (gate covers).
- `settings-search.ts`: extend `SettingsTabId` union with `"team"`; add nav entry `{ id: "team", labelKey: "settings.nav.team", titleKey: "settings.team", subtitleKey: "settings.teamSubtitle", group: "workspace", keywordKeys: ["settings.team", "settings.teamOperators", "settings.teamIdleLock", "settings.teamRole", "settings.teamPin"] }`.
- `SettingsDestinationContent.tsx`: render `<TeamSettingsPage />` for `tab === "team"`.
- `TeamSettingsPage.tsx`: operator list (name, role badge, disabled), add-operator dialog (name, role, PIN); an administrator role requires a PIN of at least 4 characters (otherwise admin actions could never be unlocked), operators may omit it. Role change and disable actions; an idle-lock row shows the enforced 10/5 defaults read-only (editing lands with the Phase B policy settings). Admin-only controls are disabled with an "unlock admin" prompt (calls `adminUnlock`) when `session.adminUnlocked` is false. Include one note with the PIN recovery boundary (OS-level access only).
- i18n: add keys in all nine catalogs. English source copy:

```ts
settings: {
  nav: { team: "Team" },
  team: "Team & permissions",
  teamSubtitle: "Operators on this workstation, their roles, and the idle lock.",
  teamOperators: "Operators",
  teamAdd: "Add operator",
  teamRoleAdmin: "Administrator",
  teamRoleOperator: "Operator",
  teamIdleLock: "Lock the workstation after",
  teamIdleLockValue: "Operators 10 minutes · unlocked admins 5 minutes",
  teamPinRecovery: "A forgotten admin PIN can only be reset with OS-level access to this machine.",
  teamPin: "PIN",
},
operators: {
  gateTitle: "Who is on shift?",
  gateBody: "The service desk shares one workstation. Pick an operator to start the shift.",
  setupTitle: "Create the first administrator",
  setupBody: "This account manages auto-reply policy and operators.",
  nameLabel: "Name",
  pinLabel: "PIN",
  pinConfirm: "Confirm PIN",
  pinOptional: "Leave empty for no PIN",
  pinRequired: "A PIN of at least 4 characters is required",
  verify: "Start shift",
  switchOperator: "Switch operator",
  lockedTitle: "Workstation locked",
  lockedBody: "Idle lock returned this workstation to the operator selection.",
  onShift: "On shift",
  admin: "Administrator",
  wrongPin: "PIN did not match",
}
```

Translate the same keys for de, es, fr, ko, pt-BR, tr, zh-CN, zh-TW (i18n parity tests fail otherwise).

- [ ] **Step 5: Run the renderer gates and commit**

Run: `cd apps/desktop && node --test test/wechat-operator-gate.test.mjs test/wechat-team-settings.test.mjs test/i18n*.test.mjs`
Run: `pnpm --filter @pi-desktop/desktop typecheck`
Run: `node scripts/check-style-tokens.mjs`
Run: `pnpm lint`

```bash
git add apps/desktop/src/features/operators apps/desktop/src/features/settings/team apps/desktop/src/features/app/AppShell.tsx apps/desktop/src/features/wechat/shell/PrivateDomainNav.tsx apps/desktop/src/lib/settings-search.ts apps/desktop/src/features/settings/SettingsDestinationContent.tsx packages/i18n/src/locales apps/desktop/test/wechat-operator-gate.test.mjs apps/desktop/test/wechat-team-settings.test.mjs
git commit -m "feat(wechat): gate the console on the on-shift operator"
```

---

### Task 4: A4 — Audit read surface

**Files:**
- Create: `apps/desktop/src/features/wechat/data/WechatDataPage.tsx`
- Modify: `apps/desktop/src/features/app/AppShell.tsx` (Data route)
- Modify: `apps/desktop/electron/main/ipc/wechat-operators-ipc.ts` (auditList forwarding; operator filter by role)
- Test: `apps/desktop/test/wechat-data-audit.test.mjs`

**Interfaces:**
- Consumes: `wechat.audit.list` RPC (A1), session role (A2).
- Produces: `wechatAuditList` IPC handler that forces `operatorId` to the current operator for non-admins and returns `{ rows }`; `<WechatDataPage />` renders recent audit rows plus the existing export placeholder.

- [ ] **Step 1: Write failing tests**

```js
test("an operator only sees their own audit rows", async () => {
  // IPC harness with role "operator": request { operatorId: "other" } must be
  // rejected or overridden; assert the host receives the session operator id.
});
test("an administrator can filter by operator", ...);
test("the data page renders rows and keeps the export placeholder", async () => {
  // SSR render with synthetic rows; assert kind/status/reason and time columns.
});
```

- [ ] **Step 2: Run and verify failure**

Run: `cd apps/desktop && node --test test/wechat-data-audit.test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement the audit IPC and Data page**

- IPC: admin may pass any `operatorId`; operator requests are forced to their own id (never trusted from renderer).
- Data page: read on mount, 50-row table (time, kind, operator name, status, reason), empty state, refresh; export card stays "not available yet" (link to settings or copy). Admin sees an operator filter chip row.
- AppShell: `page === "data" ? <WechatDataPage />` replaces `DataPlaceholder`; keep the placeholder component for Monitor.

- [ ] **Step 4: Run gates and commit**

Run: `cd apps/desktop && node --test test/wechat-data-audit.test.mjs test/wechat-operators-ipc.test.mjs`
Run: `pnpm --filter @pi-desktop/desktop typecheck`
Run: `pnpm lint`

```bash
git add apps/desktop/src/features/wechat/data/WechatDataPage.tsx apps/desktop/src/features/app/AppShell.tsx apps/desktop/electron/main/ipc/wechat-operators-ipc.ts apps/desktop/test/wechat-data-audit.test.mjs
git commit -m "feat(wechat): show the operator audit trail on the Data page"
```

---

### Task 5: A5 — Waiting-for-reply fields and conversation filter

**Files:**
- Modify: `packages/shared/src/wechat.ts`
- Modify: `packages/wechat-data/src/handler.cjs`
- Modify: `packages/wechat-data/src/service.test.mjs`
- Create: `apps/desktop/src/features/wechat/conversations/conversation-waiting.ts`
- Modify: `apps/desktop/src/features/wechat/conversations/conversations-controller.ts`
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationList.tsx`
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx`
- Test: `apps/desktop/test/wechat-conversation-waiting.test.mjs`; extend `wechat-conversations-controller.test.mjs`, `wechat-conversation-list.test.mjs`

**Interfaces:**
- Consumes: messages already parsed with `isSend`/`kind`.
- Produces:
  - `WechatSessionSummary.lastMessageIsSend?: boolean`, `lastMessageKind?: WechatMessageKind`.
  - `sessions.list` param `includeLastDirection?: boolean` (default false) — when true the service fills both fields for the returned page.
  - `conversation-waiting.ts`: `isWaitingForReply(session, { watched }) => boolean` and `sortWaitingFirst(sessions)`.

- [ ] **Step 1: Write the failing service test**

Append to `packages/wechat-data/src/service.test.mjs` using `connectedMessagesHandler`-style fakes:

```js
test("sessions.list can include the last message direction", async () => {
  // fake real: listSessions returns two rows; listMessages(id, 1) returns
  // [{ isSend: false, kind: "text" }] and [{ isSend: true, kind: "text" }].
  // Assert session 1 has lastMessageIsSend === false and session 2 === true,
  // and that a default call (no flag) carries neither field.
});
```

- [ ] **Step 2: Run and verify failure**

Run: `cd packages/wechat-data && node --test src/service.test.mjs`
Expected: FAIL (fields missing).

- [ ] **Step 3: Implement the service fields**

In `handler.cjs` `listSessions`, after mapping and slicing to the page, when `params.includeLastDirection === true`:
- real mode: for each session, `const page = await real.listMessages(session.id, 1)` and take the last mapped message; set `lastMessageIsSend = message.isSend === true`, `lastMessageKind = message.kind`.
- fixture mode: read the fixture store's latest row; `isSend = row.sender === "客服"`, `kind = row.kind`.
Guard with the existing limit (≤ the requested page) and wrap per-session failures (skip the fields for that row). Update the shared type.

- [ ] **Step 4: Write the failing waiting-rule and UI tests**

`wechat-conversation-waiting.test.mjs` (pure module via Vite SSR/ts hooks):

```js
test("a direct chat waits when the last message is inbound", ...);
test("official accounts and system notices never wait", ...);
test("groups wait only when watched or unread", ...);
test("waiting sessions sort by longest wait first", ...);
```

Extend the controller test: `sessions` API is called with `includeLastDirection: true`. Extend the list test: the filter renders `All / Waiting` with a count, and the waiting body lists only waiting sessions.

- [ ] **Step 5: Implement the rule, controller, and filter**

- Controller: `api.sessions({ limit: SESSION_PAGE_LIMIT, includeLastDirection: true })`; coverage/refresh behavior unchanged.
- `conversation-waiting.ts`:

```ts
export function isWaitingForReply(session: WechatSessionSummary, watched: ReadonlySet<string>): boolean {
  if (session.kind === "official") return false;
  if (session.lastMessageKind === "other") return false;
  if (session.lastMessageIsSend !== false) return false;
  return session.kind !== "group" || watched.has(session.id) || session.unread > 0;
}
```

- `ConversationList`: a compact `SegmentedControl` above the rows (`privateDomain.conversations.filterAll` / `filterWaiting`); waiting mode filters with `isWaitingForReply` (watched ids passed from the workbench's issues state) and sorts by `lastMessageAt` ascending; empty state copy `privateDomain.conversations.waitingEmpty`.
- i18n keys in all nine catalogs.

- [ ] **Step 6: Run the gates and commit**

Run: `cd packages/wechat-data && node --test src/service.test.mjs`
Run: `cd apps/desktop && node --test test/wechat-conversation-waiting.test.mjs test/wechat-conversations-controller.test.mjs test/wechat-conversation-list.test.mjs test/wechat-conversations-workbench.test.mjs`
Run: `node node_modules/typescript/bin/tsc -p packages/shared/tsconfig.json`
Run: `node node_modules/typescript/bin/tsc -p apps/desktop/tsconfig.json --noEmit`
Run: `pnpm lint` and `node scripts/check-style-tokens.mjs`

```bash
git add packages/shared/src/wechat.ts packages/wechat-data/src/handler.cjs packages/wechat-data/src/service.test.mjs apps/desktop/src/features/wechat/conversations/conversation-waiting.ts apps/desktop/src/features/wechat/conversations/conversations-controller.ts apps/desktop/src/features/wechat/conversations/ConversationList.tsx apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx apps/desktop/test/wechat-conversation-waiting.test.mjs apps/desktop/test/wechat-conversations-controller.test.mjs apps/desktop/test/wechat-conversation-list.test.mjs packages/i18n/src/locales
git commit -m "feat(wechat): add deterministic waiting-for-reply data and filter"
```

---

## Self-Review

- **Spec coverage:** roles/permissions (A2 enforcement, A3 UI), light login + PIN + idle lock (A2/A3), operator data v38 (A1), audit skeleton + Data view (A1 store/RPC, A4 UI), waiting fields and filter (A5), IA additions (A3/A4/A5). Auto-reply pipeline, send guards, and knowledge/templates are Phase B/C and deliberately absent.
- **Placeholders:** none. Defaults (10/5 minutes, 90-day retention) match spec §11; retention pruning is deferred to Phase B3 per spec (Phase A writes only).
- **Type consistency:** `pinHash`/`pinSalt` cross Main→host only; renderer types never include them; `adminUnlocked` and `expiresAt` are the renderer's only session truth.
