# WeChat Smart Issues (L1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the read-only smart-issue loop: a watched-conversation engine extracts actionable issues from new WeChat messages, persists them in host-core, and presents 待办 / 已办 / 异常 in a new right-rail issues tab with message evidence.

**Architecture:** host-core (Rust) owns the v37 issue tables and `wechat.issues.*` RPC; the wechat-data Node utility process gains one read-only `messages.since`; an Electron Main background engine (precedent: `runtime/scheduled-runner.ts`) orchestrates polling, one-shot LLM extraction, and rule-only settlement; the renderer gains a typed issues client, a two-tab right panel (Issues / Assistant), and a Settings → WeChat section. No sending, no UI automation, engine off by default.

**Tech Stack:** Rust (rusqlite, serde), Node CJS data service (better-sqlite3), TypeScript (Electron Main, React renderer), `@pi-desktop/agent-runtime` `completeOneShot`, `node --test` + Vite SSR tests, 9-locale i18n.

**Spec:** `docs/superpowers/specs/2026-12-06-wechat-issue-engine-l1-design.md` (branch `docs/wechat-issue-l1-spec`, commit `b855b5fe3`).

## Global Constraints

- L1 is read-only. Never write to WeChat databases, never send messages, never run UI Automation, never add a renderer channel that can start the engine's write path.
- The engine is off by default; `wechatIssues.enabled !== true` means zero model calls.
- Implement in a dedicated worktree/branch forked from `docs/wechat-issue-l1-spec` (this branch carries the approved spec and this plan). One commit per task; no push/PR/merge without explicit authorization.
- TypeScript/TSX files stay below 800 LOC, Rust below 1000 LOC; split by responsibility, not line count.
- All user-visible strings go through i18n in all nine locales; no hard-coded copy in components.
- Contract changes are additive and optional. Host database change requires a v37 migration with upgrade tests. Never assume an empty database.
- No `any`, `as any`, `@ts-ignore`; no `unwrap()`/`expect()` on external-failure paths in Rust.
- `scripts/check-style-tokens.mjs` and biome must pass; no raw typography/radius/colour literals outside token roots.
- Test commands run from `apps/desktop`: `node --test test/<file>.test.mjs`; Rust from the repo root: `cargo test -p host-core --locked`, `cargo fmt --check`, `cargo clippy -p host-core --all-targets`.
- Do not run `verify:ui:*`. Electron-level manual verification stays a delivery note.

---

### Task 1: Shared contracts — issue types, `messages.since`, settings

**Files:**
- Modify: `packages/shared/src/wechat.ts` (append after `WechatMessagePage`)
- Modify: `packages/shared/src/types/settings.ts` (add `wechatIssues`)
- Test: `packages/shared/src/wechat-issue-contract.test.ts` (new, vitest)

**Interfaces:**
- Produces: `WechatIssueType`, `WechatIssueStatus`, `WechatIssue`, `WechatIssueEvidence`, `WechatIssueCounts`, `WechatWatchSession`, `WechatIssueSettings`, `WechatMessagesSinceQuery`, `WechatMessagesSincePage`.
- Consumes: existing `WechatMessageSummary`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/shared/src/wechat-issue-contract.test.ts
import { describe, expect, it } from "vitest";
import {
  normalizeWechatIssueSettings,
  isWechatIssueStatus,
  WECHAT_ISSUE_TYPES,
} from "./wechat.js";

describe("wechat issue contract", () => {
  it("accepts only the four statuses", () => {
    for (const status of ["open", "done", "stalled", "archived"] as const) {
      expect(isWechatIssueStatus(status)).toBe(true);
    }
    expect(isWechatIssueStatus("pending")).toBe(false);
  });

  it("lists the seven issue types", () => {
    expect(WECHAT_ISSUE_TYPES).toEqual([
      "complaint", "aftersales", "logistics", "price", "inquiry", "suggestion", "other",
    ]);
  });

  it("normalizes settings and refuses non-positive thresholds", () => {
    expect(normalizeWechatIssueSettings(undefined)).toEqual({ enabled: false });
    expect(normalizeWechatIssueSettings({ enabled: true, autoCloseHours: -3 })).toEqual({
      enabled: true,
    });
    expect(
      normalizeWechatIssueSettings({ enabled: true, providerId: "p", modelId: "m", autoCloseHours: 48, stalledDays: 7 }),
    ).toEqual({ enabled: true, providerId: "p", modelId: "m", autoCloseHours: 48, stalledDays: 7 });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd packages/shared && node ../../node_modules/vitest/vitest.mjs run src/wechat-issue-contract.test.ts`
Expected: FAIL — `normalizeWechatIssueSettings` is not exported.

- [ ] **Step 3: Implement the contract**

```ts
// packages/shared/src/wechat.ts — append
export const WECHAT_ISSUE_TYPES = [
  "complaint", "aftersales", "logistics", "price", "inquiry", "suggestion", "other",
] as const;
export type WechatIssueType = (typeof WECHAT_ISSUE_TYPES)[number];

export type WechatIssueStatus = "open" | "done" | "stalled" | "archived";
export function isWechatIssueStatus(value: unknown): value is WechatIssueStatus {
  return value === "open" || value === "done" || value === "stalled" || value === "archived";
}

export type WechatIssueEvidence = {
  messageId: string;
  role: "anchor" | "evidence";
  sender: string;
  snippet: string;
  createdAt: number;
};

export type WechatIssue = {
  id: string;
  sessionId: string;
  sessionTitle: string;
  type: WechatIssueType;
  title: string;
  summary: string;
  status: WechatIssueStatus;
  doubt: boolean;
  severity?: "high" | "normal" | "low";
  customers: string[];
  anchorMessageId: string;
  anchorAt: number;
  followUp: boolean;
  followUpAt?: number;
  autoDone: boolean;
  reopenCount: number;
  resolvedAt?: number;
  createdAt: number;
  updatedAt: number;
  evidence: WechatIssueEvidence[];
};

export type WechatIssueCounts = {
  open: number;
  done: number;
  stalled: number;
  archived: number;
};

export type WechatWatchSession = {
  sessionId: string;
  sessionTitle: string;
  watched: boolean;
  watermarkMs: number;
  lastAnalyzedAt?: number;
  lastMethod?: "llm" | "rule";
  lastError?: string;
  lastCoverage?: "truncated";
};

export type WechatIssueSettings = {
  enabled?: boolean;
  providerId?: string;
  modelId?: string;
  autoCloseHours?: number;
  stalledDays?: number;
};

export function normalizeWechatIssueSettings(value: unknown): WechatIssueSettings {
  if (typeof value !== "object" || value === null) return { enabled: false };
  const raw = value as Record<string, unknown>;
  const out: WechatIssueSettings = { enabled: raw.enabled === true };
  if (typeof raw.providerId === "string" && raw.providerId.length > 0) out.providerId = raw.providerId;
  if (typeof raw.modelId === "string" && raw.modelId.length > 0) out.modelId = raw.modelId;
  if (typeof raw.autoCloseHours === "number" && Number.isFinite(raw.autoCloseHours) && raw.autoCloseHours > 0) {
    out.autoCloseHours = Math.min(24 * 30, Math.floor(raw.autoCloseHours));
  }
  if (typeof raw.stalledDays === "number" && Number.isFinite(raw.stalledDays) && raw.stalledDays > 0) {
    out.stalledDays = Math.min(365, Math.floor(raw.stalledDays));
  }
  return out;
}

/** Read-only query for the issue engine; Main-facing, not a renderer channel. */
export type WechatMessagesSinceQuery = { sessionId: string; sinceMs: number; limit?: number };
export type WechatMessagesSincePage = {
  messages: WechatMessageSummary[];
  truncated: boolean;
  nextCursor: null;
};
```

```ts
// packages/shared/src/types/settings.ts — inside AppSettings
/** Read-only smart-issue engine (L1); absent means off. */
wechatIssues?: import("../wechat.js").WechatIssueSettings;
```

- [ ] **Step 4: Run the tests and build**

Run: `cd packages/shared && node ../../node_modules/vitest/vitest.mjs run src/wechat-issue-contract.test.ts && node ../../node_modules/typescript/bin/tsc -p tsconfig.json`
Expected: PASS and clean typecheck.

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/wechat.ts packages/shared/src/types/settings.ts packages/shared/src/wechat-issue-contract.test.ts
git commit -m "feat(wechat): add smart-issue contracts and settings"
```

---

### Task 2: wechat-data `messages.since` (read-only)

**Files:**
- Modify: `packages/wechat-data/src/handler.cjs` (fixture store + `messagesSince` + dispatch)
- Modify: `packages/wechat-data/src/service.test.mjs`
- Test: same file

**Interfaces:**
- Produces: service method `messages.since` → `{ messages, truncated, nextCursor: null }`.
- Consumes: existing `mapMessage`, `clampLimit`, `MESSAGES_LIST_LIMIT_MAX`.

- [ ] **Step 1: Write the failing tests**

```js
// packages/wechat-data/src/service.test.mjs — after the focus-read tests
test("messages.since returns the oldest unseen window with a truncation flag", async () => {
  const rows = [1, 2, 3, 4, 5].map((index) => ({
    localId: index,
    serverId: String(index),
    sender: "peer",
    localType: 1,
    content: `message ${index}`,
    createTime: 1_796_000_000 + index,
  }));
  const { handler } = await connectedMessagesHandler({ rows });

  const page = await handler.handle({
    method: "messages.since",
    params: { sessionId: "session-1", sinceMs: (1_796_000_000 + 2) * 1000, limit: 2 },
  });
  assert.equal(page.ok, true, JSON.stringify(page));
  assert.deepEqual(page.data.messages.map((m) => m.id), ["srv:3", "srv:4"]);
  assert.equal(page.data.truncated, true, "one more unseen row stays for the next cycle");
  assert.equal(page.data.nextCursor, null);

  const rest = await handler.handle({
    method: "messages.since",
    params: { sessionId: "session-1", sinceMs: (1_796_000_000 + 4) * 1000, limit: 10 },
  });
  assert.deepEqual(rest.data.messages.map((m) => m.id), ["srv:5"]);
  assert.equal(rest.data.truncated, false);

  const invalid = await handler.handle({
    method: "messages.since",
    params: { sessionId: "session-1", sinceMs: -1 },
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, "INVALID_ARGUMENT");
});

test("messages.since flags a reader window that starts after the watermark", async () => {
  const rows = Array.from({ length: 500 }, (_, index) => ({
    localId: index + 1,
    serverId: String(index + 1),
    sender: "peer",
    localType: 1,
    content: "x",
    createTime: 1_796_100_000 + index, // all newer than the requested watermark
  }));
  const { handler } = await connectedMessagesHandler({ rows });
  const page = await handler.handle({
    method: "messages.since",
    params: { sessionId: "session-1", sinceMs: 1_796_000_000_000, limit: 200 },
  });
  assert.equal(page.ok, true);
  assert.equal(page.data.messages.length, 200);
  assert.equal(
    page.data.truncated,
    true,
    "the 500-row reader window does not reach the watermark; coverage is incomplete",
  );
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/desktop && node --test packages/wechat-data/src/service.test.mjs` — actually run `node --test packages/wechat-data/src/service.test.mjs` from the repo root.
Expected: FAIL — `messages.since` returns `WECHAT_SERVICE_FAILED`/unknown method.

- [ ] **Step 3: Implement the fixture query and handler method**

```js
// createFixtureStore(): add a prepared statement
const listMessagesSince = db.prepare(
  "SELECT id, session_id AS sessionId, sender, kind, text, created_at AS createdAt" +
    " FROM messages WHERE session_id = ? AND created_at >= ? ORDER BY created_at ASC LIMIT ?",
);
// expose:
listMessagesSince: (sessionId, sinceMs, limit) => listMessagesSince.all(sessionId, sinceMs, limit),
```

```js
// inside createHandler(), next to listMessages()
async function messagesSince(params) {
  const sessionId = String(params.sessionId ?? "").trim();
  const sinceMs = Number(params.sinceMs);
  if (!sessionId) return fail("INVALID_ARGUMENT", "sessionId required");
  if (!Number.isFinite(sinceMs) || sinceMs < 0) {
    return fail("INVALID_ARGUMENT", "sinceMs must be a non-negative timestamp");
  }
  const limit = clampLimit(params.limit, 200, MESSAGES_LIST_LIMIT_MAX);
  if (!real) {
    return {
      ok: true,
      data: {
        messages: ensureFixtureStore().listMessagesSince(sessionId, sinceMs, limit + 1).slice(0, limit),
        truncated: ensureFixtureStore().listMessagesSince(sessionId, sinceMs, limit + 1).length > limit,
        nextCursor: null,
      },
    };
  }
  const preflight = real.preflight();
  if (!preflight.required.message) {
    return fail("WECHAT_KEY_PARTIAL", "message database keys are not verified");
  }
  const window = await real.listMessages(sessionId, MESSAGES_LIST_LIMIT_MAX);
  const unseen = window
    .filter((row) => Number(row.createdAt ?? 0) >= sinceMs)
    .sort((left, right) => left.createdAt - right.createdAt);
  const readerCut =
    window.length >= MESSAGES_LIST_LIMIT_MAX &&
    Number(window[0]?.createdAt ?? 0) > sinceMs;
  const page = unseen.slice(0, limit);
  const truncated = readerCut || unseen.length > page.length;
  return { ok: true, data: { messages: page, truncated, nextCursor: null } };
}
```

Add the dispatch case after `messages.list`: `case "messages.since": return messagesSince(params);`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test packages/wechat-data/src/service.test.mjs`
Expected: PASS (70 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/wechat-data/src/handler.cjs packages/wechat-data/src/service.test.mjs
git commit -m "feat(wechat-data): read unseen messages since a watermark"
```

---

### Task 3: host-core v37 schema and migration

**Files:**
- Create: `crates/host-core/src/db/wechat_issues.rs` (schema const + migrate + tests)
- Modify: `crates/host-core/src/db.rs` (mod, exports, `SCHEMA_VERSION = 37`)
- Modify: `crates/host-core/src/db/repositories.rs` (fresh-open batch, match arm, version chain)
- Test: inside `db/wechat_issues.rs` `#[cfg(test)]`

**Interfaces:**
- Produces: tables `wechat_watch_sessions`, `wechat_issues`, `wechat_issue_evidence`; `pub(crate) const SCHEMA: &str`; `pub(super) fn migrate(conn, path) -> Result<()>`.
- Consumes: `create_migration_backup`, `Database` open chain.

- [ ] **Step 1: Write the failing tests**

```rust
// bottom of crates/host-core/src/db/wechat_issues.rs
#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("pi-wechat-issue-{name}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    #[test]
    fn fresh_open_creates_issue_tables() {
        let path = temp_path("fresh");
        drop(Database::open(&path).expect("open"));
        let conn = Connection::open(&path).expect("reopen");
        let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        for table in ["wechat_watch_sessions", "wechat_issues", "wechat_issue_evidence"] {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                    params![table],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(exists, 1, "{table}");
        }
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_v36_database_upgrades_in_place() {
        let path = temp_path("upgrade");
        drop(Database::open(&path).expect("create"));
        {
            let conn = Connection::open(&path).expect("open raw");
            conn.execute_batch(
                "DROP TABLE wechat_issue_evidence; DROP TABLE wechat_issues; DROP TABLE wechat_watch_sessions; PRAGMA user_version=36;",
            )
            .unwrap();
        }
        drop(Database::open(&path).expect("upgrade"));
        let conn = Connection::open(&path).expect("reopen");
        let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        let exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='wechat_issues'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(exists, 1);
        let _ = std::fs::remove_file(&path);
    }
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p host-core --locked wechat_issues`
Expected: FAIL — module/table do not exist.

- [ ] **Step 3: Implement the schema and wire the migration chain**

```rust
// crates/host-core/src/db/wechat_issues.rs
use super::*;

pub(crate) const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS wechat_watch_sessions (
  account_key   TEXT NOT NULL,
  session_id    TEXT NOT NULL,
  session_title TEXT NOT NULL,
  watched       INTEGER NOT NULL DEFAULT 1,
  watermark_ms  INTEGER NOT NULL DEFAULT 0,
  watermark_ids TEXT NOT NULL DEFAULT '[]',
  last_analyzed_at INTEGER,
  last_method   TEXT,
  last_error    TEXT,
  last_coverage TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (account_key, session_id)
);
CREATE TABLE IF NOT EXISTS wechat_issues (
  id TEXT PRIMARY KEY,
  account_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  session_title TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL,
  doubt INTEGER NOT NULL DEFAULT 0,
  severity TEXT,
  customers TEXT NOT NULL DEFAULT '[]',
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
CREATE TABLE IF NOT EXISTS wechat_issue_evidence (
  issue_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  role TEXT NOT NULL,
  sender TEXT NOT NULL,
  snippet TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (issue_id, message_id)
);
CREATE INDEX IF NOT EXISTS wechat_issues_scope ON wechat_issues (account_key, session_id, status);
CREATE INDEX IF NOT EXISTS wechat_issues_recent ON wechat_issues (account_key, updated_at DESC);
"#;

pub(super) fn migrate(conn: &Connection, path: &Path) -> Result<()> {
    create_migration_backup(conn, path, 36)?;
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(SCHEMA)?;
    tx.pragma_update(None, "user_version", 37)?;
    tx.commit().context("commit wechat issues migration")
}
```

`crates/host-core/src/db.rs`:
```rust
pub const SCHEMA_VERSION: i64 = 37;
mod wechat_issues;
pub(crate) use wechat_issues::SCHEMA as WECHAT_ISSUES_SCHEMA;
```

`crates/host-core/src/db/repositories.rs`:
- fresh branch (version 0) add `tx.execute_batch(WECHAT_ISSUES_SCHEMA)?;` beside the other schema batches.
- match arm: replace `34 | 35 => {}` with `34 | 35 | 36 => {}`.
- version chain before `let db = Self { conn, data_dir };`:
```rust
let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
if version == 36 {
    super::wechat_issues::migrate(&conn, path)?;
}
```

- [ ] **Step 4: Run the migration tests**

Run: `cargo test -p host-core --locked wechat_issues && cargo fmt --check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/host-core/src/db/wechat_issues.rs crates/host-core/src/db.rs crates/host-core/src/db/repositories.rs
git commit -m "feat(host-core): persist smart issues in schema v37"
```

---

### Task 4: host-core issue store and RPC

**Files:**
- Modify: `crates/host-core/src/db/wechat_issues.rs` (records + `impl Database` + tests)
- Create: `crates/host-core/src/rpc/wechat_issues.rs`
- Modify: `crates/host-core/src/rpc/mod.rs` (mod + dispatch arm)
- Test: `crates/host-core/src/rpc/wechat_issues.rs` `#[cfg(test)]` and db tests

**Interfaces:**
- Produces RPC methods (all require `accountKey` supplied by Main):
  - `wechat.issues.watch.list { } → { sessions: WechatWatchSession[] }`
  - `wechat.issues.watch.set { sessionId, sessionTitle, watched } → { session }`
  - `wechat.issues.list { sessionId?, statuses?, limit? } → { issues, counts }`
  - `wechat.issues.setStatus { issueId, status } → { issue }`
  - `wechat.issues.state.get { sessionId } → { state: WatchState | null }`
  - `wechat.issues.state.set { sessionId, sessionTitle, watermarkMs, watermarkIds, lastAnalyzedAt?, lastMethod?, lastError?, lastCoverage? } → { state }`
  - `wechat.issues.upsert { sessionId, sessionTitle, type, title, summary, severity?, customers, anchorMessageId, anchorAt, evidence[], doubt?, existingIssueId? } → { issue }`
- Consumes: Task 3 tables; `AppState.db`, `rpc_err`.

- [ ] **Step 1: Write the failing store tests**

```rust
// appended to crates/host-core/src/db/wechat_issues.rs tests
#[test]
fn watch_set_state_and_issue_round_trip() {
    let path = temp_path("store");
    let db = Database::open(&path).expect("open");
    db.wechat_watch_set("acct", "s1", "Studio", true).unwrap();
    let watches = db.wechat_watch_list("acct").unwrap();
    assert_eq!(watches.len(), 1);
    assert!(watches[0].watched);
    db.wechat_state_set("acct", "s1", 1_796_000_100_000, &["srv:9".to_string()], Some(1_796_000_100_000), Some("llm"), None, None).unwrap();
    let state = db.wechat_state_get("acct", "s1").unwrap().unwrap();
    assert_eq!(state.watermark_ms, 1_796_000_100_000);
    let issue = db.wechat_issue_upsert("acct", super::IssueUpsertInput {
        session_id: "s1".into(), session_title: "Studio".into(),
        issue_type: "inquiry".into(), title: "Ask about sizing".into(),
        summary: "Customer asked for the size chart.".into(), severity: None,
        customers: vec!["Li Wei".into()],
        anchor_message_id: "srv:9".into(), anchor_at: 1_796_000_100_000,
        doubt: false, existing_issue_id: None,
        evidence: vec![super::EvidenceInput { message_id: "srv:9".into(), role: "anchor".into(), sender: "Li Wei".into(), snippet: "size chart?".into(), created_at: 1_796_000_100_000 }],
    }).unwrap();
    assert_eq!(issue.status, "open");
    assert_eq!(issue.evidence.len(), 1);
    let counts = db.wechat_issue_counts("acct", None).unwrap();
    assert_eq!(counts.open, 1);
    let done = db.wechat_issue_set_status("acct", &issue.id, "done").unwrap().unwrap();
    assert_eq!(done.status, "done");
    let _ = std::fs::remove_file(&path);
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cargo test -p host-core --locked wechat_issues`
Expected: FAIL — methods not defined.

- [ ] **Step 3: Implement the store methods**

```rust
// crates/host-core/src/db/wechat_issues.rs — types
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WatchRecord {
    pub session_id: String,
    pub session_title: String,
    pub watched: bool,
    pub watermark_ms: i64,
    pub watermark_ids: Vec<String>,
    pub last_analyzed_at: Option<i64>,
    pub last_method: Option<String>,
    pub last_error: Option<String>,
    pub last_coverage: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IssueRecord {
    pub id: String,
    pub session_id: String,
    pub session_title: String,
    #[serde(rename = "type")]
    pub issue_type: String,
    pub title: String,
    pub summary: String,
    pub status: String,
    pub doubt: bool,
    pub severity: Option<String>,
    pub customers: Vec<String>,
    pub anchor_message_id: String,
    pub anchor_at: i64,
    pub follow_up: bool,
    pub follow_up_at: Option<i64>,
    pub auto_done: bool,
    pub reopen_count: i64,
    pub resolved_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
    pub evidence: Vec<EvidenceRecord>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EvidenceRecord {
    pub message_id: String,
    pub role: String,
    pub sender: String,
    pub snippet: String,
    pub created_at: i64,
}

pub(crate) struct EvidenceInput { pub message_id: String, pub role: String, pub sender: String, pub snippet: String, pub created_at: i64 }
pub(crate) struct IssueUpsertInput {
    pub session_id: String, pub session_title: String, pub issue_type: String,
    pub title: String, pub summary: String, pub severity: Option<String>,
    pub customers: Vec<String>, pub anchor_message_id: String, pub anchor_at: i64,
    pub doubt: bool, pub existing_issue_id: Option<String>, pub evidence: Vec<EvidenceInput>,
}
```

```rust
// impl Database in the same module — key SQL bodies
pub(crate) fn wechat_watch_list(&self, account: &str) -> Result<Vec<WatchRecord>> { /* SELECT * FROM wechat_watch_sessions WHERE account_key=?1 ORDER BY updated_at DESC; parse watermark_ids JSON */ }
pub(crate) fn wechat_watch_set(&self, account: &str, session_id: &str, session_title: &str, watched: bool) -> Result<()> {
    let now = now_ms();
    self.conn.execute(
        "INSERT INTO wechat_watch_sessions (account_key, session_id, session_title, watched, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)
         ON CONFLICT(account_key, session_id) DO UPDATE SET
           session_title=excluded.session_title, watched=excluded.watched, updated_at=excluded.updated_at",
        params![account, session_id, session_title, watched as i64, now],
    )?;
    Ok(())
}
pub(crate) fn wechat_state_get(&self, account: &str, session_id: &str) -> Result<Option<WatchRecord>> { /* same row read */ }
pub(crate) fn wechat_state_set(&self, account: &str, session_id: &str, watermark_ms: i64, watermark_ids: &[String], analyzed_at: Option<i64>, method: Option<&str>, error: Option<&str>, coverage: Option<&str>) -> Result<()> {
    let now = now_ms();
    let ids = serde_json::to_string(watermark_ids)?;
    self.conn.execute(
        "UPDATE wechat_watch_sessions SET watermark_ms=?3, watermark_ids=?4, last_analyzed_at=?5, last_method=?6, last_error=?7, last_coverage=?8, updated_at=?9
         WHERE account_key=?1 AND session_id=?2",
        params![account, session_id, watermark_ms, ids, analyzed_at, method, error, coverage, now],
    )?;
    Ok(())
}
pub(crate) fn wechat_issue_upsert(&self, account: &str, input: IssueUpsertInput) -> Result<IssueRecord> {
    // Resolve id: existing_issue_id (verified against account + session) else uuid::Uuid::new_v4().to_string().
    // Keep the earliest anchor: UPDATE ... SET updated_at, title, summary, follow_up fields preserved; INSERT when new.
    // Replace evidence rows (bounded: newest 50 by created_at).
}
pub(crate) fn wechat_issue_list(&self, account: &str, session_id: Option<&str>, statuses: &[String], limit: i64) -> Result<Vec<IssueRecord>> { /* two queries: issues + evidence IN (ids) */ }
pub(crate) fn wechat_issue_counts(&self, account: &str, session_id: Option<&str>) -> Result<Counts> { /* COUNT(*) GROUP BY status */ }
pub(crate) fn wechat_issue_set_status(&self, account: &str, id: &str, status: &str) -> Result<Option<IssueRecord>> {
    // done/stalled set resolved_at; reopen/open clears it and increments reopen_count
}
```

Use `uuid` only if the crate already depends on it; otherwise `st1.db` has no uuid — generate with `format!("{}-{}", now_ms(), self.conn.last_insert_rowid())` is unsafe. Check `crates/host-core/Cargo.toml` for `uuid`; if absent, `randomUUID` is not available in Rust. Use `crate::ids::new_id()` if one exists (search `fn new_id` / `new_uuid` before writing; if none, add `pub(crate) fn new_issue_id() -> String` using `uuid::Uuid` only after adding the dependency — adding a dependency needs justification). Alternative: derive the id from a random value using `std::time` + `std::collections::hash_map::RandomState` hasher; that is collision-resistant enough locally: `format!("{:016x}{:016x}", now_ms(), RandomState::new().build_hasher().finish())`. Document the choice in the code. The plan instructs to reuse an existing id helper if present, else this two-part id.

- [ ] **Step 4: Implement the RPC module and dispatch**

```rust
// crates/host-core/src/rpc/wechat_issues.rs
use super::{rpc_err, AppState, JsonRpcError};
use serde_json::{json, Value};

fn account_key(params: &Value) -> Result<String, JsonRpcError> {
    let key = params.get("accountKey").and_then(Value::as_str).unwrap_or("").trim();
    if key.is_empty() {
        return Err(rpc_err(1002, "accountKey required", "INVALID_PARAMS"));
    }
    Ok(key.to_string())
}

pub fn handle(st: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    let account = account_key(&params)?;
    match method {
        "wechat.issues.watch.list" => Ok(json!({ "sessions": st.db.wechat_watch_list(&account).map_err(internal)? })),
        "wechat.issues.watch.set" => {
            let session_id = params.get("sessionId").and_then(Value::as_str).unwrap_or("").trim();
            let title = params.get("sessionTitle").and_then(Value::as_str).unwrap_or("").trim();
            let watched = params.get("watched").and_then(Value::as_bool).unwrap_or(false);
            if session_id.is_empty() || title.is_empty() || title.len() > 200 {
                return Err(rpc_err(1002, "invalid watch target", "INVALID_PARAMS"));
            }
            st.db.wechat_watch_set(&account, session_id, title, watched).map_err(internal)?;
            Ok(json!({ "session": st.db.wechat_state_get(&account, session_id).map_err(internal)? }))
        }
        "wechat.issues.list" => { /* parse sessionId?, statuses whitelist, limit default 100 clamp 1..=500; query */ }
        "wechat.issues.setStatus" => { /* status must be done|open|archived (stalled is engine-only); call set_status */ }
        "wechat.issues.state.get" => Ok(json!({ "state": st.db.wechat_state_get(&account, session_id)? })),
        "wechat.issues.state.set" => { /* validate watermark ids <= 200 entries, strings <= 64 chars; call state_set */ }
        "wechat.issues.upsert" => { /* deserialize IssueUpsertInput via serde with deny_unknown_fields; verify type whitelist, title/summary bounds, evidence <= 50; call upsert */ }
        _ => Err(rpc_err(1004, "unknown wechat.issues method", "METHOD_NOT_FOUND")),
    }
}

fn internal(error: anyhow::Error) -> JsonRpcError { rpc_err(1000, error.to_string(), "INTERNAL") }
```

`rpc/mod.rs`: add `mod wechat_issues;` beside `wechat_connection`, and a dispatch arm after the connection arm:
```rust
method if method.starts_with("wechat.issues.") => {
    let st = state.lock().await;
    wechat_issues::handle(&st, method, params)
}
```

Add one RPC test per method in `wechat_issues.rs` tests using a temp `Database` + `AppState` construction helper copied from `rpc` test patterns (find the existing test helper that builds `AppState` with a temp DB; if none, test the store methods directly and pin the handler's param validation by calling `handle` with a `Database`-backed `AppState` constructed as the crate's other tests do).

- [ ] **Step 5: Run the tests and lints**

Run: `cargo test -p host-core --locked wechat_issues && cargo fmt --check && cargo clippy -p host-core --all-targets`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/host-core/src/db/wechat_issues.rs crates/host-core/src/rpc/wechat_issues.rs crates/host-core/src/rpc/mod.rs
git commit -m "feat(host-core): expose the smart-issue store over RPC"
```

---

### Task 5: Main issue account key, service helper, and renderer IPC

**Files:**
- Create: `apps/desktop/electron/main/wechat-issues-account.ts` (account key derivation)
- Modify: `apps/desktop/electron/main/wechat-service.ts` (`wechatMessagesSince`)
- Create: `apps/desktop/electron/main/ipc/wechat-issues-ipc.ts` (channels)
- Modify: `apps/desktop/electron/main/ipc/register.ts` (register)
- Modify: `packages/shared/src/protocol.ts` (invoke constants)
- Test: `apps/desktop/test/wechat-issues-account.test.mjs`, source pins in `apps/desktop/test/wechat-issues-ipc.test.mjs`

**Interfaces:**
- Produces: `wechatAccountKey(status) → string | null` (sha256 of the configured data root, first 32 hex chars); IPC constants `wechatIssuesList`, `wechatIssuesWatchList`, `wechatIssuesWatchSet`, `wechatIssuesSetStatus`, `wechatIssuesAnalyze`.
- Consumes: `host.call("wechat.issues.*")`, `controller.status()`.

- [ ] **Step 1: Write the failing tests**

```js
// apps/desktop/test/wechat-issues-account.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("the account key is stable per data root and absent without one", async () => {
  const server = await createServer({ root: ROOT, configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { wechatAccountKey } = await server.ssrLoadModule("/electron/main/wechat-issues-account.ts");
    const a = wechatAccountKey({ dataRoot: "C:/wx/account-a/db_storage" });
    const b = wechatAccountKey({ dataRoot: "C:/wx/account-a/db_storage" });
    const c = wechatAccountKey({ dataRoot: "C:/wx/account-b/db_storage" });
    assert.match(a, /^[0-9a-f]{32}$/);
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.equal(wechatAccountKey({}), null);
  } finally {
    await server.close();
  }
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd apps/desktop && node --test test/wechat-issues-account.test.mjs`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement the account key and service helper**

```ts
// apps/desktop/electron/main/wechat-issues-account.ts
import { createHash } from "node:crypto";
import type { WechatConnectionStatus } from "@pi-desktop/shared";

/**
 * Opaque, stable identity for one connected account: a hash of the selected
 * data root. The raw path never reaches host-core or the renderer; a reconnect
 * or key replacement keeps the same key, so issue state survives it.
 */
export function wechatAccountKey(status: Pick<WechatConnectionStatus, "dataRoot">): string | null {
  const root = typeof status.dataRoot === "string" ? status.dataRoot.trim() : "";
  if (!root || !status.configured) return null; // configured check is applied by the caller
  return createHash("sha256").update(root.replace(/\\/g, "/").replace(/\/+$/, "")).digest("hex").slice(0, 32);
}
```
(Implementation detail: take `Pick<WechatConnectionStatus, "dataRoot" | "configured">` and require `configured === true`.)

```ts
// apps/desktop/electron/main/wechat-service.ts — after wechatMessagesList
/** Read-only unseen window used only by the Main issue engine. */
export function wechatMessagesSince(params?: unknown): Promise<unknown> {
  return callWechatService("messages.since", params, 60000);
}
```

- [ ] **Step 4: Implement the IPC channels**

```ts
// packages/shared/src/protocol.ts — inside IPC.invoke
wechatIssuesList: "pi-desktop/wechat/issues.list",
wechatIssuesWatchList: "pi-desktop/wechat/issues.watch.list",
wechatIssuesWatchSet: "pi-desktop/wechat/issues.watch.set",
wechatIssuesSetStatus: "pi-desktop/wechat/issues.status",
wechatIssuesAnalyze: "pi-desktop/wechat/issues.analyze",
```

```ts
// apps/desktop/electron/main/ipc/wechat-issues-ipc.ts
import { IPC } from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { WechatConnectionController } from "../wechat-connection";
import { controllerError } from "../wechat-connection-contract";
import { wechatAccountKey } from "../wechat-issues-account";
import type { IpcRegistrar } from "./types";

type Host = { call<T>(method: string, params?: Record<string, unknown>): Promise<T> };

export function registerWechatIssuesIpc(options: {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  controller: WechatConnectionController;
  getHost: () => Host | null;
  getEngine: () => { analyzeNow(sessionId: string, sessionTitle: string): Promise<unknown> } | null;
}): void {
  const { registrar, getMainWindow, controller, getHost, getEngine } = options;
  const assertSender = (event: IpcMainInvokeEvent) => {
    const window = getMainWindow();
    if (!window || event.sender !== window.webContents) {
      throw controllerError("WECHAT_PERMISSION_DENIED", "unexpected sender");
    }
  };
  registrar.handle(IPC.invoke.wechatIssuesList, async (event, params) => {
    assertSender(event);
    const status = await controller.status();
    const accountKey = wechatAccountKey(status);
    if (!accountKey) throw controllerError("WECHAT_NOT_CONNECTED", "connect WeChat first");
    const host = getHost();
    if (!host) throw controllerError("WECHAT_RESTARTING", "host unavailable");
    return host.call("wechat.issues.list", { accountKey, ...(params as Record<string, unknown>) });
  });
  // watch.list / watch.set / status follow the same shape.
  registrar.handle(IPC.invoke.wechatIssuesAnalyze, async (event, params) => {
    assertSender(event);
    const status = await controller.status();
    if (!wechatAccountKey(status)) throw controllerError("WECHAT_NOT_CONNECTED", "connect WeChat first");
    const engine = getEngine();
    if (!engine) throw controllerError("WECHAT_RESTARTING", "the issue engine is unavailable");
    const { sessionId, sessionTitle } = params as { sessionId: string; sessionTitle: string };
    return engine.analyzeNow(sessionId, sessionTitle);
  });
}
```

Wire `registerWechatIssuesIpc` in `ipc/register.ts` beside `registerWechatIpc`, passing the live controller, `getHost`, and the engine accessor from the app state wiring (Task 9 adds the engine; until then pass `getEngine: () => null` and the analyze handler fails closed with `WECHAT_RESTARTING`).

Add a source-pin test:
```js
// apps/desktop/test/wechat-issues-ipc.test.mjs
const source = await readFile(new URL("../electron/main/ipc/wechat-issues-ipc.ts", import.meta.url), "utf8");
assert.match(source, /controller\.status\(\)/);
assert.match(source, /wechatAccountKey\(status\)/);
assert.match(source, /host\.call\("wechat\.issues\.list"/);
assert.doesNotMatch(source, /sessionId.*accountKey/s, "the renderer never supplies the account key");
```

- [ ] **Step 5: Run tests and typecheck**

Run: `cd apps/desktop && node --test test/wechat-issues-account.test.mjs test/wechat-issues-ipc.test.mjs && node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/electron/main/wechat-issues-account.ts apps/desktop/electron/main/wechat-service.ts apps/desktop/electron/main/ipc/wechat-issues-ipc.ts apps/desktop/electron/main/ipc/register.ts packages/shared/src/protocol.ts apps/desktop/test/wechat-issues-account.test.mjs apps/desktop/test/wechat-issues-ipc.test.mjs
git commit -m "feat(wechat): expose read-only issue channels to the renderer"
```

---

### Task 6: Engine pure rules — segmentation, watermark, similarity, settlement

**Files:**
- Create: `apps/desktop/electron/main/runtime/wechat-issue-engine/types.ts`
- Create: `apps/desktop/electron/main/runtime/wechat-issue-engine/segments.ts`
- Create: `apps/desktop/electron/main/runtime/wechat-issue-engine/similarity.ts`
- Create: `apps/desktop/electron/main/runtime/wechat-issue-engine/settle.ts`
- Test: `apps/desktop/test/wechat-issue-rules.test.mjs` (Vite SSR loads the modules)

**Interfaces:**
- Produces:
  - `segmentMessages(messages, maxPerBatch = 200): WechatMessageSummary[][]` — splits on ≥15-min gaps and caps batch size.
  - `nextWatermark(messages): { watermarkMs: number; ids: string[] }` — max moment plus bounded ids (≤50) at that moment.
  - `titleSimilarity(left: string, right: string): number` — bigram Dice, 0..1.
  - `settleIssues(issues: SettleCandidate[], messagesBySession: Map<string, WechatMessageSummary[]>, now: number, options: { autoCloseHours: number; stalledDays: number }): SettleUpdate[]` where `SettleUpdate = { issueId, status?: "done" | "stalled", followUp: boolean, followUpAt?: number, autoDone: boolean, reason: string }`.
- Consumes: `WechatMessageSummary`, `WechatIssue`.

- [ ] **Step 1: Write the failing tests**

```js
// apps/desktop/test/wechat-issue-rules.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const T0 = Date.UTC(2026, 11, 6, 9, 0, 0);

async function withModules(run) {
  const server = await createServer({ root: ROOT, configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, esbuild: { jsx: "automatic" }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const segments = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/segments.ts");
    const similarity = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/similarity.ts");
    const settle = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/settle.ts");
    return await run({ ...segments, ...similarity, ...settle });
  } finally {
    await server.close();
  }
}

const msg = (id, sender, isSend, at, text = "") => ({ id, sessionId: "s1", sender, kind: "text", text, createdAt: at, isSend });

test("segments split on a fifteen-minute gap and cap each batch", async () => {
  await withModules(({ segmentMessages }) => {
    const rows = [msg("a", "Li", false, T0), msg("b", "Li", false, T0 + 60_000), msg("c", "Li", false, T0 + 16 * 60_000)];
    assert.deepEqual(segmentMessages(rows).map((batch) => batch.map((m) => m.id)), [["a", "b"], ["c"]]);
    const many = Array.from({ length: 250 }, (_, i) => msg(`m${i}`, "Li", false, T0 + i * 1000));
    const batches = segmentMessages(many);
    assert.equal(batches.length, 2);
    assert.equal(batches[0].length, 200);
  });
});

test("the watermark keeps the max moment and its ids", async () => {
  await withModules(({ nextWatermark }) => {
    const rows = [msg("a", "Li", false, T0), msg("b", "Li", false, T0 + 1000), msg("c", "Li", false, T0 + 1000)];
    assert.deepEqual(nextWatermark(rows), { watermarkMs: T0 + 1000, ids: ["b", "c"] });
    assert.deepEqual(nextWatermark([]), { watermarkMs: 0, ids: [] });
  });
});

test("settlement follows attribution, silence, and stalling", async () => {
  await withModules(({ settleIssues }) => {
    const open = (id, anchorAt, followUp = false, followUpAt) => ({
      id, sessionId: "s1", sessionTitle: "S", type: "inquiry", title: "T", summary: "S",
      status: "open", doubt: false, customers: ["Li"], anchorMessageId: "a", anchorAt,
      followUp, followUpAt, autoDone: false, reopenCount: 0, createdAt: anchorAt, updatedAt: anchorAt,
      evidence: [{ messageId: "a", role: "anchor", sender: "Li", snippet: "", createdAt: anchorAt }],
    });
    const replies = new Map([["s1", [msg("r", "Me", true, T0 + 3600_000)]]]);
    const [replied] = settleIssues([open("i1", T0)], replies, T0 + 2 * 3600_000, { autoCloseHours: 72, stalledDays: 14 });
    assert.equal(replied.followUp, true);
    assert.equal(replied.followUpAt, T0 + 3600_000);

    const [closed] = settleIssues([open("i2", T0, true, T0 + 3600_000)], new Map(), T0 + 74 * 3600_000, { autoCloseHours: 72, stalledDays: 14 });
    assert.equal(closed.status, "done");
    assert.equal(closed.autoDone, true);

    const [stalled] = settleIssues([open("i3", T0)], new Map(), T0 + 15 * 24 * 3600_000, { autoCloseHours: 72, stalledDays: 14 });
    assert.equal(stalled.status, "stalled");
  });
});

test("title similarity merges near duplicates only", async () => {
  await withModules(({ titleSimilarity }) => {
    assert.ok(titleSimilarity("尺码表发我一下", "帮我发一下尺码表") >= 0.4);
    assert.ok(titleSimilarity("尺码表发我一下", "退款进度到哪了") < 0.2);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/desktop && node --test test/wechat-issue-rules.test.mjs`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement the modules**

```ts
// segments.ts
import type { WechatMessageSummary } from "@pi-desktop/shared";
export const SEGMENT_GAP_MS = 15 * 60 * 1000;
export const MESSAGES_PER_BATCH = 200;

export function segmentMessages(messages: WechatMessageSummary[], maxPerBatch = MESSAGES_PER_BATCH): WechatMessageSummary[][] {
  const batches: WechatMessageSummary[][] = [];
  let current: WechatMessageSummary[] = [];
  for (const message of messages) {
    const previous = current.at(-1);
    const boundary = previous === undefined || message.createdAt - previous.createdAt >= SEGMENT_GAP_MS || current.length >= maxPerBatch;
    if (boundary && current.length > 0) { batches.push(current); current = []; }
    current.push(message);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export function nextWatermark(messages: WechatMessageSummary[]): { watermarkMs: number; ids: string[] } {
  let watermarkMs = 0;
  for (const message of messages) if (message.createdAt > watermarkMs) watermarkMs = message.createdAt;
  if (watermarkMs === 0) return { watermarkMs: 0, ids: [] };
  return { watermarkMs, ids: messages.filter((m) => m.createdAt === watermarkMs).slice(-50).map((m) => m.id) };
}
```

```ts
// similarity.ts
/** Bigram Dice coefficient over normalized CJK/Latin text. */
export function titleSimilarity(left: string, right: string): number {
  const norm = (value: string) => value.replace(/\s+/g, "").toLowerCase();
  const a = norm(left);
  const b = norm(right);
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const grams = (value: string) => { const out = new Map<string, number>(); for (let i = 0; i < value.length - 1; i += 1) { const g = value.slice(i, i + 2); out.set(g, (out.get(g) ?? 0) + 1); } return out; };
  const ga = grams(a); const gb = grams(b);
  let hit = 0; let total = 0;
  for (const [g, n] of ga) { hit += Math.min(n, gb.get(g) ?? 0); total += n; }
  for (const n of gb.values()) total += n;
  return total === 0 ? 0 : (2 * hit) / total;
}
```

```ts
// settle.ts
import type { WechatMessageSummary } from "@pi-desktop/shared";
import type { EngineIssue } from "./types.js";

export type SettleUpdate = { issueId: string; status?: "done" | "stalled"; followUp: boolean; followUpAt?: number; autoDone: boolean; reason: string };

const HOUR = 3600_000;
const DAY = 24 * HOUR;

export type SettleCandidate = {
  id: string; sessionId: string; status: string; anchorAt: number; customers: string[];
  followUp: boolean; followUpAt?: number; autoDone: boolean;
};

export function settleIssues(issues: SettleCandidate[], messagesBySession: Map<string, WechatMessageSummary[]>, now: number, options: { autoCloseHours: number; stalledDays: number }): SettleUpdate[] {
  const updates: SettleUpdate[] = [];
  for (const issue of issues) {
    if (issue.status !== "open") continue;
    const replies = (messagesBySession.get(issue.sessionId) ?? []).filter(
      (m) => m.isSend === true && m.createdAt > issue.anchorAt && (m.sender === "我" || issue.customers.includes(m.sender) === false && m.isSend === true),
    );
    const lastReply = replies.at(-1);
    const followUp = lastReply !== undefined;
    const followUpAt = lastReply?.createdAt ?? issue.followUpAt;
    const customerTail = (messagesBySession.get(issue.sessionId) ?? []).filter(
      (m) => m.isSend !== true && m.createdAt > (lastReply?.createdAt ?? issue.anchorAt),
    );
    const silenceHours = followUp && customerTail.length === 0 && options.autoCloseHours > 0 && followUpAt !== undefined && now - followUpAt >= options.autoCloseHours * HOUR;
    if (silenceHours) {
      updates.push({ issueId: issue.id, status: "done", followUp, followUpAt, autoDone: true, reason: "silence" });
      continue;
    }
    const stale = now - issue.anchorAt >= options.stalledDays * DAY;
    if (stale && !followUp) {
      updates.push({ issueId: issue.id, status: "stalled", followUp: false, autoDone: false, reason: "stalled" });
      continue;
    }
    updates.push({ issueId: issue.id, followUp, ...(followUpAt !== undefined ? { followUpAt } : {}), autoDone: issue.autoDone, reason: "follow" });
  }
  return updates;
}
```

`types.ts` carries `EngineIssue` = `WechatIssue` (re-export alias) and `EngineDeps` used by later tasks; define it in Task 8 to keep this task compiling with local imports.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/desktop && node --test test/wechat-issue-rules.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/electron/main/runtime/wechat-issue-engine apps/desktop/test/wechat-issue-rules.test.mjs
git commit -m "feat(wechat): add issue segmentation and settlement rules"
```

---

### Task 7: Engine extraction — prompt, strict JSON, rules fallback, merge

**Files:**
- Create: `apps/desktop/electron/main/runtime/wechat-issue-engine/prompt.ts`
- Create: `apps/desktop/electron/main/runtime/wechat-issue-engine/extract.ts`
- Create: `apps/desktop/electron/main/runtime/wechat-issue-engine/rules.ts`
- Test: extend `apps/desktop/test/wechat-issue-rules.test.mjs` (load the new modules)

**Interfaces:**
- Produces:
  - `buildExtractionPrompt({ messages, openIssues, maxChars? }): { system: string; user: string }`
  - `parseExtractionOutput(text: string): ExtractionOutput | null` (null on malformed JSON; every issue validated: type whitelist, title ≤120, summary ≤400, evidence ids must exist in the batch)
  - `mergeExtraction({ output, messages, openIssues }): MergeResult` with `create: IssueDraft[]`, `merge: Array<{ issueId: string; draft: IssueDraft }>`
  - `ruleExtraction(messages): IssueDraft[]` — keyword fallback (weak hits `doubt: true`).
- Consumes: `segmentMessages`, `titleSimilarity`, shared issue types.

- [ ] **Step 1: Write the failing tests**

```js
// append to apps/desktop/test/wechat-issue-rules.test.mjs — extend withModules to load extract/prompt/rules
test("malformed model output is discarded, never half-applied", async () => {
  await withModules(({ parseExtractionOutput }) => {
    assert.equal(parseExtractionOutput("not json"), null);
    assert.equal(parseExtractionOutput(JSON.stringify({ issues: [{ type: "unknown" }] })), null);
    const batch = [msg("a", "Li", false, T0, "有尺码表吗")];
    const ok = parseExtractionOutput(JSON.stringify({
      issues: [{ type: "inquiry", title: "要尺码表", summary: "客户询问尺码表", customers: ["Li"], anchorMessageId: "a", evidenceMessageIds: ["a"] }],
      sameAs: [],
    }), batch);
    assert.equal(ok.issues.length, 1);
  });
});

test("merge reuses an existing issue when the model points at it", async () => {
  await withModules(({ mergeExtraction }) => {
    const open = [{ id: "i1", sessionId: "s1", type: "inquiry", title: "要尺码表" }];
    const batch = [msg("a", "Li", false, T0, "有尺码表吗")];
    const output = { issues: [{ type: "inquiry", title: "要尺码表", summary: "s", customers: ["Li"], anchorMessageId: "a", evidenceMessageIds: ["a"] }], sameAs: [{ index: 0, existingIssueId: "i1" }] };
    const merged = mergeExtraction({ output, openIssues: open });
    assert.equal(merged.create.length, 0);
    assert.equal(merged.merge[0].issueId, "i1");
  });
});

test("the keyword fallback produces a doubt issue for a trailing customer ask", async () => {
  await withModules(({ ruleExtraction }) => {
    const drafts = ruleExtraction([msg("a", "Li", false, T0, "这个还有货吗？")]);
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].doubt, true);
    assert.equal(drafts[0].type, "inquiry");
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop && node --test test/wechat-issue-rules.test.mjs`
Expected: FAIL — exports missing.

- [ ] **Step 3: Implement prompt, parser, merge, fallback**

```ts
// prompt.ts
import type { WechatMessageSummary } from "@pi-desktop/shared";
import type { OpenIssueRef } from "./extract.js";

export function buildExtractionPrompt(input: { messages: WechatMessageSummary[]; openIssues: OpenIssueRef[]; maxChars?: number }): { system: string; user: string } {
  const system = [
    "You extract actionable issues from a private-domain WeChat conversation.",
    "Return strict JSON only, no markdown:",
    '{"issues":[{"type":"complaint|aftersales|logistics|price|inquiry|suggestion|other","title":"<=120 chars","summary":"<=400 chars","customers":["..."],"severity":"high|normal|low","anchorMessageId":"...","evidenceMessageIds":["..."]}],"sameAs":[{"index":0,"existingIssueId":"..."}]}',
    "Only extract customer requests that still need action. Point sameAs at an existing issue when the new messages continue it.",
  ].join("\n");
  const limit = input.maxChars ?? 40_000;
  const lines = input.messages.map((m) => `${new Date(m.createdAt).toISOString()} | ${m.sender}${m.isSend ? " (me)" : ""} | ${m.text.slice(0, 500)}`);
  let user = lines.join("\n").slice(-limit);
  if (input.openIssues.length > 0) {
    user += "\n\nOpen issues:\n" + input.openIssues.map((i) => `${i.id} | ${i.type} | ${i.title} | anchor: ${i.anchorMessageId}`).join("\n");
  }
  return { system, user };
}
```

```ts
// extract.ts
import type { WechatIssueType, WechatMessageSummary } from "@pi-desktop/shared";
import { WECHAT_ISSUE_TYPES } from "@pi-desktop/shared";
import { titleSimilarity } from "./similarity.js";

export type OpenIssueRef = { id: string; type: string; title: string; anchorMessageId: string };
export type DraftIssue = { type: WechatIssueType; title: string; summary: string; customers: string[]; severity?: "high" | "normal" | "low"; anchorMessageId: string; evidenceMessageIds: string[]; doubt: boolean };
export type ExtractionOutput = { issues: DraftIssue[]; sameAs: Array<{ index: number; existingIssueId: string }> };

const isType = (value: unknown): value is WechatIssueType => typeof value === "string" && (WECHAT_ISSUE_TYPES as readonly string[]).includes(value);

export function parseExtractionOutput(text: string, batch?: WechatMessageSummary[]): ExtractionOutput | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.issues) || !Array.isArray(record.sameAs ?? [])) return null;
  const ids = new Set((batch ?? []).map((m) => m.id));
  const issues: DraftIssue[] = [];
  for (const item of record.issues) {
    if (typeof item !== "object" || item === null) return null;
    const i = item as Record<string, unknown>;
    if (!isType(i.type) || typeof i.title !== "string" || typeof i.summary !== "string" || typeof i.anchorMessageId !== "string") return null;
    if (i.title.length === 0 || i.title.length > 120 || i.summary.length > 400) return null;
    if (batch && !ids.has(i.anchorMessageId)) return null;
    const evidenceMessageIds = Array.isArray(i.evidenceMessageIds) ? i.evidenceMessageIds.filter((v): v is string => typeof v === "string" && (!batch || ids.has(v))) : [];
    issues.push({ type: i.type, title: i.title, summary: i.summary, customers: Array.isArray(i.customers) ? i.customers.filter((v): v is string => typeof v === "string").slice(0, 10) : [], severity: i.severity === "high" || i.severity === "low" ? i.severity : "normal", anchorMessageId: i.anchorMessageId, evidenceMessageIds, doubt: false });
  }
  const sameAs = (record.sameAs ?? []).flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const e = entry as Record<string, unknown>;
    return typeof e.index === "number" && typeof e.existingIssueId === "string" ? [{ index: e.index, existingIssueId: e.existingIssueId }] : [];
  });
  return { issues, sameAs };
}

export function mergeExtraction(input: { output: ExtractionOutput; openIssues: OpenIssueRef[] }): { create: DraftIssue[]; merge: Array<{ issueId: string; draft: DraftIssue }> } {
  const byId = new Map(input.openIssues.map((issue) => [issue.id, issue]));
  const merge: Array<{ issueId: string; draft: DraftIssue }> = [];
  const create: DraftIssue[] = [];
  input.output.issues.forEach((draft, index) => {
    const pointed = input.output.sameAs.find((entry) => entry.index === index)?.existingIssueId;
    if (pointed && byId.has(pointed)) { merge.push({ issueId: pointed, draft }); return; }
    const similar = input.openIssues.find((issue) => issue.type === draft.type && titleSimilarity(issue.title, draft.title) >= 0.4);
    if (similar) { merge.push({ issueId: similar.id, draft }); return; }
    create.push(draft);
  });
  return { create, merge };
}
```

```ts
// rules.ts
import type { WechatMessageSummary } from "@pi-desktop/shared";
import type { DraftIssue } from "./extract.js";

const KEYWORDS: Array<{ type: DraftIssue["type"]; words: string[] }> = [
  { type: "logistics", words: ["物流", "快递", "发货", "到货", "单号"] },
  { type: "aftersales", words: ["退货", "退款", "换货", "售后", "坏了", "破损"] },
  { type: "price", words: ["多少钱", "价格", "优惠", "便宜", "报价"] },
  { type: "inquiry", words: ["还有吗", "有货", "尺码", "怎么用", "在哪", "吗？", "吗?"] },
  { type: "complaint", words: ["投诉", "差评", "太差", "不满意"] },
  { type: "suggestion", words: ["建议", "希望"] },
];

export function ruleExtraction(messages: WechatMessageSummary[]): DraftIssue[] {
  const tail = [...messages].reverse().find((m) => m.isSend !== true);
  if (!tail) return [];
  const hit = KEYWORDS.find((entry) => entry.words.some((word) => tail.text.includes(word)));
  if (!hit) return [];
  const title = tail.text.trim().slice(0, 120) || "客户留言";
  return [{ type: hit.type, title, summary: tail.text.trim().slice(0, 400), customers: [tail.sender].filter(Boolean), anchorMessageId: tail.id, evidenceMessageIds: [tail.id], doubt: true }];
}
```

Note: `mergeExtraction`'s `messages` parameter is kept for signature stability with tests; if unused, drop it from both the implementation and test call.

- [ ] **Step 4: Run the tests**

Run: `cd apps/desktop && node --test test/wechat-issue-rules.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/electron/main/runtime/wechat-issue-engine apps/desktop/test/wechat-issue-rules.test.mjs
git commit -m "feat(wechat): add issue extraction prompt, parser, and rule fallback"
```

---

### Task 8: Engine cycle and lifecycle wiring

**Files:**
- Create: `apps/desktop/electron/main/runtime/wechat-issue-engine/cycle.ts`
- Create: `apps/desktop/electron/main/runtime/wechat-issue-engine/index.ts`
- Modify: `apps/desktop/electron/main/runtime/sidecar.ts` (extract `resolveRuntimeProvider` reuse) — optional; see step 3
- Test: `apps/desktop/test/wechat-issue-engine.test.mjs`

**Interfaces:**
- Produces: `createWechatIssueEngine(deps)` with `start()`, `stop()`, `analyzeNow(sessionId, sessionTitle)`, `getState()`; `runExtractionCycle(deps, session)` and `runSettleCycle(deps)` pure orchestration.
- Consumes: Task 6/7 modules; injected `store`, `readNewMessages`, `model`, `now`, `log`.

- [ ] **Step 1: Write the failing cycle tests**

```js
// apps/desktop/test/wechat-issue-engine.test.mjs
test("a successful cycle advances the watermark; a failed batch does not", async () => {
  await withEngineModules(({ runExtractionCycle }) => {
    const store = fakeStore({ watermarkMs: 0 });
    const read = async () => ({ messages: [msg("a", "Li", false, T0, "有尺码表吗")], truncated: false });
    const model = async () => JSON.stringify({ issues: [{ type: "inquiry", title: "要尺码表", summary: "s", customers: ["Li"], anchorMessageId: "a", evidenceMessageIds: ["a"] }], sameAs: [] });
    const result = await runExtractionCycle({ store, read, model, now: () => T0 + 1000, log: () => undefined }, { sessionId: "s1", sessionTitle: "S", watermarkMs: 0, watched: true });
    assert.equal(result.issuesAdded, 1);
    assert.equal(store.state.watermarkMs, T0, "the watermark is the newest processed message moment");
    assert.deepEqual(store.state.ids, ["a"]);
    assert.equal(store.state.lastMethod, "llm");

    const failingModel = async () => { throw new Error("provider down"); };
    const failing = await runExtractionCycle({ store: fakeStore({ watermarkMs: 0 }), read, model: failingModel, now: () => T0, log: () => undefined }, { sessionId: "s1", sessionTitle: "S", watermarkMs: 0, watched: true });
    assert.equal(failing.errorCode, "LLM_FAILED");
    assert.equal(failing.store.state.watermarkMs, 0, "a failed batch keeps the watermark");
  });
});

test("settle applies rule updates without a model call", async () => {
  await withEngineModules(({ runSettleCycle }) => {
    const store = fakeStore({ openIssues: [{ id: "i1", status: "open", anchorAt: T0, customers: ["Li"], sessionId: "s1" }] });
    let modelCalls = 0;
    const result = await runSettleCycle({ store, read: async () => ({ messages: [], truncated: false }), model: async () => { modelCalls += 1; return ""; }, now: () => T0 + 15 * 24 * 3600_000, log: () => undefined });
    assert.equal(modelCalls, 0);
    assert.equal(result.stalled, 1);
    assert.equal(store.statusUpdates[0].status, "stalled");
  });
});
```

Include a `withEngineModules` helper that loads `/electron/main/runtime/wechat-issue-engine/cycle.ts` via Vite SSR and a `fakeStore` with `listWatched/getState/setState/listOpenIssues/upsertIssue/setIssueStatus/listEvidence`.

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop && node --test test/wechat-issue-engine.test.mjs`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement cycle orchestration**

```ts
// cycle.ts
import type { WechatMessageSummary, WechatWatchSession } from "@pi-desktop/shared";
import { buildExtractionPrompt } from "./prompt.js";
import { mergeExtraction, parseExtractionOutput, type DraftIssue, type OpenIssueRef } from "./extract.js";
import { ruleExtraction } from "./rules.js";
import { nextWatermark, segmentMessages } from "./segments.js";
import { settleIssues } from "./settle.js";

export type EngineStore = {
  listWatched(): Promise<WechatWatchSession[]>;
  getState(sessionId: string): Promise<WechatWatchSession | null>;
  setState(sessionId: string, sessionTitle: string, state: { watermarkMs: number; ids: string[]; analyzedAt: number; method: "llm" | "rule" | null; error: string | null; coverage: "truncated" | null }): Promise<void>;
  listOpenIssues(sessionId: string): Promise<OpenIssueRef[]>;
  upsertIssue(input: { draft: DraftIssue; sessionId: string; sessionTitle: string; existingIssueId?: string; messages: WechatMessageSummary[] }): Promise<string>;
  listSettleCandidates(): Promise<Array<{ id: string; sessionId: string; status: string; anchorAt: number; customers: string[]; followUp: boolean; followUpAt?: number; autoDone: boolean }>>;
  setIssueStatus(issueId: string, status: "done" | "stalled", extra: { autoDone: boolean; followUp: boolean; followUpAt?: number }): Promise<void>;
};
export type EngineDeps = {
  store: EngineStore;
  read(sessionId: string, sinceMs: number, limit: number): Promise<{ messages: WechatMessageSummary[]; truncated: boolean }>;
  model(input: { system: string; user: string }): Promise<string>;
  now(): number;
  log(message: string, data?: unknown): void;
};

export async function runExtractionCycle(deps: EngineDeps, session: WechatWatchSession, options: { maxBatches?: number; messageLimit?: number; autoCloseHours?: number } = {}): Promise<{ issuesAdded: number; merged: number; batches: number; errorCode: string | null }> {
  const maxBatches = options.maxBatches ?? 3;
  const limit = options.messageLimit ?? 200;
  let added = 0; let mergedCount = 0; let batches = 0;
  try {
    const page = await deps.read(session.sessionId, session.watermarkMs, limit);
    const openIssues = await deps.store.listOpenIssues(session.sessionId);
    for (const batch of segmentMessages(page.messages).slice(0, maxBatches)) {
      batches += 1;
      let drafts: DraftIssue[] = [];
      try {
        const prompt = buildExtractionPrompt({ messages: batch, openIssues });
        const raw = await deps.model(prompt);
        const parsed = parseExtractionOutput(raw, batch);
        if (parsed === null) throw new Error("invalid model output");
        const mergedResult = mergeExtraction({ output: parsed, openIssues });
        for (const draft of mergedResult.create) { await deps.store.upsertIssue({ draft, sessionId: session.sessionId, sessionTitle: session.sessionTitle, messages: batch }); added += 1; }
        for (const entry of mergedResult.merge) { await deps.store.upsertIssue({ draft: entry.draft, sessionId: session.sessionId, sessionTitle: session.sessionTitle, existingIssueId: entry.issueId, messages: batch }); mergedCount += 1; }
        continue;
      } catch (error) {
        deps.log("issue extraction batch failed", String(error));
        drafts = ruleExtraction(batch);
      }
      for (const draft of drafts) { await deps.store.upsertIssue({ draft, sessionId: session.sessionId, sessionTitle: session.sessionTitle, messages: batch }); added += 1; }
      break; // one rule fallback pass per cycle; the next cycle keeps the watermark unchanged
    }
    const watermark = nextWatermark(page.messages.slice(0, batches * 200));
    await deps.store.setState(session.sessionId, session.sessionTitle, { watermarkMs: watermark.watermarkMs, ids: watermark.ids, analyzedAt: deps.now(), method: "llm", error: null, coverage: page.truncated ? "truncated" : null });
    return { issuesAdded: added, merged: mergedCount, batches, errorCode: null };
  } catch (error) {
    await deps.store.setState(session.sessionId, session.sessionTitle, { watermarkMs: session.watermarkMs, ids: [], analyzedAt: deps.now(), method: null, error: "ANALYSIS_FAILED", coverage: null });
    return { issuesAdded: added, merged: mergedCount, batches, errorCode: "ANALYSIS_FAILED" };
  }
}

export async function runSettleCycle(deps: EngineDeps): Promise<{ closed: number; stalled: number }> {
  const candidates = await deps.store.listSettleCandidates();
  const sessions = new Map<string, WechatMessageSummary[]>();
  for (const candidate of candidates) {
    if (!sessions.has(candidate.sessionId)) {
      const page = await deps.read(candidate.sessionId, candidate.anchorAt, 200);
      sessions.set(candidate.sessionId, page.messages);
    }
  }
  const updates = settleIssues(candidates, sessions, deps.now(), { autoCloseHours: 72, stalledDays: 14 });
  let closed = 0; let stalled = 0;
  for (const update of updates) {
    if (update.status === "done") { await deps.store.setIssueStatus(update.issueId, "done", { autoDone: true, followUp: update.followUp, followUpAt: update.followUpAt }); closed += 1; }
    else if (update.status === "stalled") { await deps.store.setIssueStatus(update.issueId, "stalled", { autoDone: false, followUp: update.followUp }); stalled += 1; }
  }
  return { closed, stalled };
}
```

Note: `settleIssues` expects full `EngineIssue`; adjust its signature in Task 6 to a structural type `SettleCandidate` to avoid the cast. Keep the cycle free of Electron imports.

`index.ts` wiring (not unit-tested):
```ts
// index.ts — createWechatIssueEngine
import { completeOneShot } from "@pi-desktop/agent-runtime";
import { resolveComputerUseProvider } from "../../computer-use/provider"; // or the renamed generic resolver
import { wechatMessagesSince } from "../../wechat-service"; // wiring only; engine modules stay Electron-free
// deps: host.call for wechat.issues.*, model via resolve provider binding from settings,
// timers: setInterval(60s extraction / 2min settle), start/stop, analyzeNow(session) runs one extraction.
```

The engine calls `settings.get` each tick; disabled means return. `analyzeNow` ignores watch/watermark advancement semantics only for the session being analysed: it loads the session's state (or a virtual state with watermark=0 for unwatched? Use the last 200 messages: read with `sinceMs = 0, limit 200`).

- [ ] **Step 4: Wire the engine in bootstrap**

In `bootstrap/startup.ts`, create the engine after the scheduled runner with deps `{ host: runtimeState.host, controller, log }`; stop it in the same shutdown path. Register the `getEngine` accessor used by Task 5's IPC (a small module-level getter in `wechat-issues-runtime.ts` or pass through the registration deps).

- [ ] **Step 5: Run tests and typecheck**

Run: `cd apps/desktop && node --test test/wechat-issue-engine.test.mjs && node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/electron/main/runtime/wechat-issue-engine apps/desktop/electron/main/bootstrap/startup.ts apps/desktop/electron/main/ipc/wechat-issues-ipc.ts apps/desktop/test/wechat-issue-engine.test.mjs
git commit -m "feat(wechat): run the smart-issue engine from Main"
```

---

### Task 9: Renderer issues client and hook

**Files:**
- Create: `apps/desktop/src/features/wechat/issues/wechat-issues-api.ts`
- Create: `apps/desktop/src/features/wechat/issues/use-wechat-issues.ts`
- Test: `apps/desktop/test/wechat-issues-client.test.mjs`

**Interfaces:**
- Produces: `wechatIssuesApi` with `list/watchList/setWatch/setStatus/analyze`; `useWechatIssues({ connectionKey, refreshMs? })` → `{ state, refresh, analyze, setWatch, setStatus }`.
- Consumes: `IPC.invoke.wechatIssues*`, `invokeWechat`, shared issue types.

- [ ] **Step 1: Write the failing tests**

```js
// apps/desktop/test/wechat-issues-client.test.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the typed client uses only the issue channels through invokeWechat", async () => {
  const api = await readFile(new URL("../src/features/wechat/issues/wechat-issues-api.ts", import.meta.url), "utf8");
  for (const channel of ["wechatIssuesList", "wechatIssuesWatchList", "wechatIssuesWatchSet", "wechatIssuesSetStatus", "wechatIssuesAnalyze"]) {
    assert.match(api, new RegExp(channel), channel);
  }
  assert.match(api, /invokeWechat\(/);
  assert.doesNotMatch(api, /window\.piDesktop/);
});

test("the hook polls with cleanup and guards stale answers", async () => {
  const hook = await readFile(new URL("../src/features/wechat/issues/use-wechat-issues.ts", import.meta.url), "utf8");
  assert.match(hook, /setInterval\(refresh, refreshMs \?\? 60_000\)/);
  assert.match(hook, /clearInterval\(handle\)/);
  assert.match(hook, /generation/, "stale answers are dropped by generation");
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/desktop && node --test test/wechat-issues-client.test.mjs`
Expected: FAIL — files missing.

- [ ] **Step 3: Implement the typed client**

```ts
// apps/desktop/src/features/wechat/issues/wechat-issues-api.ts
import {
  IPC,
  type WechatIssue,
  type WechatIssueCounts,
  type WechatIssueStatus,
  type WechatWatchSession,
} from "@pi-desktop/shared";
import { invokeWechat } from "../wechat-api";

export type WechatIssuesListQuery = {
  sessionId?: string;
  statuses?: WechatIssueStatus[];
  limit?: number;
};
export type WechatIssuesListResult = { issues: WechatIssue[]; counts: WechatIssueCounts };
export type WechatIssuesApi = {
  list(query?: WechatIssuesListQuery): Promise<WechatIssuesListResult>;
  watchList(): Promise<{ sessions: WechatWatchSession[] }>;
  setWatch(input: { sessionId: string; sessionTitle: string; watched: boolean }): Promise<{ session: WechatWatchSession | null }>;
  setStatus(input: { issueId: string; status: "open" | "done" | "archived" }): Promise<{ issue: WechatIssue | null }>;
  analyze(input: { sessionId: string; sessionTitle: string }): Promise<unknown>;
};

export const wechatIssuesApi: WechatIssuesApi = {
  list: (query = {}) => invokeWechat(IPC.invoke.wechatIssuesList, query),
  watchList: () => invokeWechat(IPC.invoke.wechatIssuesWatchList),
  setWatch: (input) => invokeWechat(IPC.invoke.wechatIssuesWatchSet, input),
  setStatus: (input) => invokeWechat(IPC.invoke.wechatIssuesSetStatus, input),
  analyze: (input) => invokeWechat(IPC.invoke.wechatIssuesAnalyze, input),
};
```

- [ ] **Step 4: Implement the hook**

```ts
// apps/desktop/src/features/wechat/issues/use-wechat-issues.ts
import { useCallback, useEffect, useRef, useState } from "react";
import type { WechatIssue, WechatIssueCounts, WechatWatchSession } from "@pi-desktop/shared";
import { readWechatErrorCode } from "../wechat-api";
import { wechatIssuesApi, type WechatIssuesApi } from "./wechat-issues-api";

export type WechatIssuesState = {
  sessions: WechatWatchSession[];
  issues: WechatIssue[];
  counts: WechatIssueCounts | null;
  loading: boolean;
  analyzing: boolean;
  errorCode: string | null;
};

const EMPTY: WechatIssuesState = { sessions: [], issues: [], counts: null, loading: false, analyzing: false, errorCode: null };

export function useWechatIssues(options: { connectionKey: string; refreshMs?: number; api?: WechatIssuesApi }) {
  const { connectionKey, refreshMs, api = wechatIssuesApi } = options;
  const [state, setState] = useState<WechatIssuesState>(EMPTY);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const run = generation.current + 1;
    generation.current = run;
    setState((prev) => ({ ...prev, loading: true }));
    try {
      const [list, watch] = await Promise.all([api.list({}), api.watchList()]);
      if (generation.current !== run) return;
      setState({ sessions: watch.sessions, issues: list.issues, counts: list.counts, loading: false, analyzing: false, errorCode: null });
    } catch (error) {
      if (generation.current !== run) return;
      setState((prev) => ({ ...prev, loading: false, analyzing: false, errorCode: readWechatErrorCode(error) }));
    }
  }, [api]);

  useEffect(() => {
    generation.current = 0;
    setState(EMPTY);
    void refresh();
    const handle = setInterval(refresh, refreshMs ?? 60_000);
    return () => {
      clearInterval(handle);
      generation.current += 1;
    };
  }, [connectionKey, refresh, refreshMs]);

  const analyze = useCallback(async (sessionId: string, sessionTitle: string) => {
    setState((prev) => ({ ...prev, analyzing: true }));
    try {
      await api.analyze({ sessionId, sessionTitle });
      await refresh();
    } catch (error) {
      setState((prev) => ({ ...prev, analyzing: false, errorCode: readWechatErrorCode(error) }));
    }
  }, [api, refresh]);

  const setWatch = useCallback(async (sessionId: string, sessionTitle: string, watched: boolean) => {
    await api.setWatch({ sessionId, sessionTitle, watched });
    await refresh();
  }, [api, refresh]);

  const setStatus = useCallback(async (issueId: string, status: "open" | "done" | "archived") => {
    await api.setStatus({ issueId, status });
    await refresh();
  }, [api, refresh]);

  return { state, refresh, analyze, setWatch, setStatus };
}
```

- [ ] **Step 5: Run the tests and typecheck**

Run: `cd apps/desktop && node --test test/wechat-issues-client.test.mjs && node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/features/wechat/issues/wechat-issues-api.ts apps/desktop/src/features/wechat/issues/use-wechat-issues.ts apps/desktop/test/wechat-issues-client.test.mjs
git commit -m "feat(wechat): add the renderer smart-issue client and hook"
```

---

### Task 10: Right rail becomes a two-tab panel (Issues / Assistant)

**Files:**
- Create: `apps/desktop/src/features/wechat/conversations/WorkbenchSidePanel.tsx`
- Modify: `apps/desktop/src/features/wechat/conversations/AssistantPanel.tsx`
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationsWorkbench.tsx`
- Modify: `apps/desktop/src/styles/private-domain-workbench.css`
- Test: update `apps/desktop/test/wechat-assistant-panel.test.mjs`; add `apps/desktop/test/wechat-workbench-side-panel.test.mjs`

**Interfaces:**
- Produces: `WorkbenchSidePanelView` props `{ open, mode, issueCount, assistant, issues, onToggle, onModeChange }`; `WorkbenchSidePanel` container props `{ connectionKey, issueCount, assistant, issues }`.
- Consumes: `readAssistantPanelExpanded/writeAssistantPanelExpanded`, `TooltipButton`, icons.

- [ ] **Step 1: Write the failing view tests**

```js
// apps/desktop/test/wechat-workbench-side-panel.test.mjs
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

async function renderView(props) {
  const server = await createServer({ root: ROOT, configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, esbuild: { jsx: "automatic" }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { WorkbenchSidePanelView } = await server.ssrLoadModule("/src/features/wechat/conversations/WorkbenchSidePanel.tsx");
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } }, interpolation: { escapeValue: false } });
    return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(WorkbenchSidePanelView, props)));
  } finally {
    await server.close();
  }
}

const base = { open: false, mode: "issues", issueCount: 2, assistant: null, issues: null, onToggle: () => undefined, onModeChange: () => undefined };

test("the collapsed rail keeps both destinations", async () => {
  const html = await renderView(base);
  assert.match(html, /aria-label="Issues"/);
  assert.match(html, /aria-label="Assistant"/);
  assert.match(html, /workbench-side-rail-badge[^>]*>2/);
});

test("the open panel shows both tabs and the active mode content", async () => {
  const issues = createElement("div", { id: "issues-child" }, "issues");
  const html = await renderView({ ...base, open: true, issues });
  assert.match(html, /role="tab"/);
  assert.match(html, /aria-selected="true"[^>]*>Issues/);
  assert.match(html, /aria-selected="false"[^>]*>Assistant/);
  assert.match(html, /id="issues-child"/);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/desktop && node --test test/wechat-workbench-side-panel.test.mjs`
Expected: FAIL — component missing.

- [ ] **Step 3: Implement the side panel**

```tsx
// apps/desktop/src/features/wechat/conversations/WorkbenchSidePanel.tsx
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { IconListChecks, IconPanel, IconSparkles } from "../../../components/icons";
import { TooltipButton } from "../../../components/ui";
import { readAssistantPanelExpanded, writeAssistantPanelExpanded } from "./assistant-panel-preferences";

export type SidePanelMode = "issues" | "assistant";

export function WorkbenchSidePanelView({
  open, mode, issueCount, assistant, issues, onToggle, onModeChange,
}: {
  open: boolean;
  mode: SidePanelMode;
  issueCount: number;
  assistant: ReactNode;
  issues: ReactNode;
  onToggle: () => void;
  onModeChange: (mode: SidePanelMode) => void;
}) {
  const { t } = useTranslation();
  if (!open) {
    return (
      <aside className="assistant-panel-rail" aria-label={t("privateDomain.issues.panelLabel")}>
        <TooltipButton type="button" className="assistant-panel-toggle" tooltip={t("privateDomain.issues.tabIssues")}
          ariaLabel={t("privateDomain.issues.tabIssues")} aria-expanded={false}
          onClick={() => { onModeChange("issues"); onToggle(); }}>
          <IconListChecks size={18} />
          {issueCount > 0 ? <span className="workbench-side-rail-badge">{issueCount}</span> : null}
        </TooltipButton>
        <TooltipButton type="button" className="assistant-panel-toggle" tooltip={t("privateDomain.issues.tabAssistant")}
          ariaLabel={t("privateDomain.issues.tabAssistant")} aria-expanded={false}
          onClick={() => { onModeChange("assistant"); onToggle(); }}>
          <IconSparkles size={18} />
        </TooltipButton>
      </aside>
    );
  }
  return (
    <aside className="assistant-panel workbench-side-panel" aria-label={t("privateDomain.issues.panelLabel")}>
      <header className="workbench-side-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={mode === "issues"} onClick={() => onModeChange("issues")}>
          {t("privateDomain.issues.tabIssues")}
          {issueCount > 0 ? <span className="workbench-side-tab-count">{issueCount}</span> : null}
        </button>
        <button type="button" role="tab" aria-selected={mode === "assistant"} onClick={() => onModeChange("assistant")}>
          {t("privateDomain.issues.tabAssistant")}
        </button>
        <TooltipButton type="button" className="assistant-panel-collapse" tooltip={t("privateDomain.assistant.collapse")}
          ariaLabel={t("privateDomain.assistant.collapse")} onClick={onToggle}>
          <IconPanel size={16} />
        </TooltipButton>
      </header>
      <div className="workbench-side-body" role="tabpanel">
        {mode === "issues" ? issues : assistant}
      </div>
    </aside>
  );
}

export function WorkbenchSidePanel({ connectionKey, issueCount, assistant, issues }: {
  connectionKey: string;
  issueCount: number;
  assistant: ReactNode;
  issues: ReactNode;
}) {
  const memoryKey = `${connectionKey}:right-panel`;
  const [open, setOpen] = useState(() => readAssistantPanelExpanded(memoryKey));
  const [mode, setMode] = useState<SidePanelMode>("issues");
  const toggle = () => {
    const next = !open;
    writeAssistantPanelExpanded(memoryKey, next);
    setOpen(next);
  };
  return (
    <WorkbenchSidePanelView open={open} mode={mode} issueCount={issueCount}
      assistant={assistant} issues={issues} onToggle={toggle} onModeChange={setMode} />
  );
}
```

Refactor `AssistantPanel.tsx`: delete its rail branch and internal open state. `AssistantPanelProps` becomes `{ connectionKey, wechatSession, open }`; `AssistantPanelView` renders only the context head + phase body + children (no `<aside>` wrapper, no collapse button — the side panel owns the chrome). Update the assistant tests: drop the rail test (covered above) and assert the body phases.

Workbench container: replace the `assistant` slot with `useWechatIssues({ connectionKey })` state and a `WorkbenchSidePanel` whose `assistant` child is `<AssistantPanel ... open={sideMode === "assistant"} />` and whose `issues` child is `<IssuesPanel ... />` (Task 11). Until Task 11 lands, pass a temporary empty `<div />` for issues and keep the task's tests green by pinning the new component name.

- [ ] **Step 4: Style the panel**

```css
/* apps/desktop/src/styles/private-domain-workbench.css — after the assistant-panel rules */
.workbench-side-rail-badge { position: absolute; top: 6px; right: 4px; min-width: 16px; height: 16px;
  padding: 0 4px; border-radius: var(--radius-full); background: var(--pd-brand); color: var(--pd-on-brand);
  font-family: var(--font-mono); font-size: var(--text-3xs); line-height: 16px; text-align: center; }
.assistant-panel-rail { position: relative; }
.workbench-side-tabs { display: flex; flex: none; height: var(--conversation-head-height, 48px); align-items: center;
  gap: 4px; padding: 0 8px; border-bottom: 1px solid var(--ds-border-default); }
.workbench-side-tabs [role="tab"] { display: inline-flex; height: 28px; align-items: center; gap: 6px;
  border: 0; border-radius: var(--radius-sm); padding: 0 10px; background: transparent;
  color: var(--ds-text-muted); font-size: var(--text-md); }
.workbench-side-tabs [role="tab"][aria-selected="true"] { background: var(--pd-brand-soft);
  box-shadow: inset 0 0 0 1px var(--pd-brand-line); color: var(--pd-brand); font-weight: var(--font-weight-semibold); }
.workbench-side-tab-count { font-family: var(--font-mono); font-size: var(--text-3xs); }
.workbench-side-tabs .assistant-panel-collapse { margin-left: auto; }
.workbench-side-body { display: flex; min-height: 0; flex: 1; flex-direction: column; overflow: hidden; }
```

- [ ] **Step 5: Run the tests**

Run: `cd apps/desktop && node --test test/wechat-workbench-side-panel.test.mjs test/wechat-assistant-panel.test.mjs test/wechat-conversations-workbench.test.mjs`
Expected: PASS after updating the changed pins.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/features/wechat/conversations apps/desktop/src/styles/private-domain-workbench.css apps/desktop/test
git commit -m "feat(wechat): turn the right rail into issues and assistant tabs"
```

---

### Task 11: Issues panel UI, watch control, session indicator, i18n

**Files:**
- Create: `apps/desktop/src/features/wechat/issues/IssuesPanel.tsx`
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationList.tsx` (count dot)
- Modify: `apps/desktop/src/features/wechat/conversations/ConversationThread.tsx` (watch toggle)
- Modify: `apps/desktop/src/styles/private-domain-workbench.css`
- Modify: all nine `packages/i18n/src/locales/*/index.ts`
- Test: `apps/desktop/test/wechat-issues-panel.test.mjs`; extend the list/thread tests

**Interfaces:**
- Produces: `IssuesPanel` props `{ scope, state, engineEnabled, onAnalyze, onSetWatch, onSetStatus, onJump }` where scope is `{ kind: "session"; sessionId; sessionTitle; watched }` or `{ kind: "all" }`.
- Consumes: `WechatIssuesState`, `wechatTimeLabel`, shared `Button`.

- [ ] **Step 1: Write failing SSR tests for the panel states**

```js
// apps/desktop/test/wechat-issues-panel.test.mjs
test("an unwatched conversation explains and offers watch", async () => {
  const html = await renderPanel({ scope: { kind: "session", sessionId: "s1", sessionTitle: "S", watched: false }, state: idleState });
  assert.match(html, /Not watched yet/);
  assert.match(html, /<button[^>]*>Watch this conversation<\/button>/);
});

test("a watched conversation with issues groups Open / Done / Stalled", async () => {
  const html = await renderPanel({ scope: sessionScope, state: stateWithIssues });
  assert.equal((html.match(/role="tab"/g) ?? []).length, 3);
  assert.match(html, /issues-tab-count[^>]*>1/, "the open tab counts its issues");
  assert.match(html, /class="issues-card"/);
});

test("doubt, follow-up and auto-done badges render", async () => {
  const html = await renderPanel({ scope: sessionScope, state: doubtFollowUpState });
  assert.match(html, /Needs confirmation/);
  assert.match(html, /Awaiting reply/);
  assert.match(html, /Closed automatically/);
});

test("engine off explains the settings switch", async () => {
  const html = await renderPanel({ scope: sessionScope, state: idleState, engineEnabled: false });
  assert.match(html, /Smart issues are off/);
  assert.match(html, /Settings &gt; WeChat &gt; Smart issues|Settings → WeChat/);
});

test("a stable failure shows the code and re-analyse stays available", async () => {
  const html = await renderPanel({ scope: sessionScope, state: { ...idleState, errorCode: "ANALYSIS_FAILED" } });
  assert.match(html, /<code>ANALYSIS_FAILED<\/code>/);
});

test("actions and evidence jumps forward their intents", async () => {
  const source = await readFile(new URL("../src/features/wechat/issues/IssuesPanel.tsx", import.meta.url), "utf8");
  assert.match(source, /onClick=\{\(\) => onSetStatus\(issue\.id, "done"\)\}/);
  assert.match(source, /onClick=\{\(\) => onJump\(issue, point\.messageId\)\}/);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/desktop && node --test test/wechat-issues-panel.test.mjs`
Expected: FAIL — component missing.

- [ ] **Step 3: Implement the panel**

```tsx
// apps/desktop/src/features/wechat/issues/IssuesPanel.tsx
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { WechatIssue, WechatIssueEvidence } from "@pi-desktop/shared";
import { Button } from "../../../components/ui";
import { wechatTimeLabel } from "../conversations/wechat-time";
import type { WechatIssuesState } from "./use-wechat-issues";

export type IssuesScope =
  | { kind: "session"; sessionId: string; sessionTitle: string; watched: boolean }
  | { kind: "all" };

export function IssuesPanel({ scope, state, engineEnabled, onAnalyze, onSetWatch, onSetStatus, onJump }: {
  scope: IssuesScope;
  state: WechatIssuesState;
  engineEnabled: boolean;
  onAnalyze: (sessionId: string, sessionTitle: string) => void;
  onSetWatch: (sessionId: string, sessionTitle: string, watched: boolean) => void;
  onSetStatus: (issueId: string, status: "open" | "done" | "archived") => void;
  onJump: (issue: WechatIssue, messageId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const [tab, setTab] = useState<"open" | "done" | "stalled">("open");
  if (!engineEnabled) {
    return <div className="issues-empty"><h3>{t("privateDomain.issues.engineOffTitle")}</h3><p>{t("privateDomain.issues.engineOffBody")}</p></div>;
  }
  if (scope.kind === "session" && !scope.watched) {
    return (
      <div className="issues-empty">
        <h3>{t("privateDomain.issues.emptyNotWatchedTitle")}</h3>
        <p>{t("privateDomain.issues.emptyNotWatchedBody")}</p>
        <Button size="sm" variant="secondary" onClick={() => onSetWatch(scope.sessionId, scope.sessionTitle, true)}>
          {t("privateDomain.issues.watch")}
        </Button>
      </div>
    );
  }
  const scoped = scope.kind === "session" ? state.issues.filter((issue) => issue.sessionId === scope.sessionId) : state.issues;
  const groups = {
    open: scoped.filter((issue) => issue.status === "open"),
    done: scoped.filter((issue) => issue.status === "done"),
    stalled: scoped.filter((issue) => issue.status === "stalled"),
  };
  return (
    <div className="issues-panel">
      <header className="issues-panel-head">
        <div className="issues-tabs" role="tablist">
          {(["open", "done", "stalled"] as const).map((key) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>
              {t(`privateDomain.issues.tab.${key}`)}
              <span className="issues-tab-count">{groups[key].length}</span>
            </button>
          ))}
        </div>
        {scope.kind === "session" ? (
          <Button size="sm" variant="secondary" disabled={state.analyzing}
            onClick={() => onAnalyze(scope.sessionId, scope.sessionTitle)}>
            {state.analyzing ? t("privateDomain.issues.analyzing") : t("privateDomain.issues.analyze")}
          </Button>
        ) : null}
      </header>
      {state.errorCode ? (
        <p className="issues-error" role="alert">{t("privateDomain.issues.errorBody")} <code>{state.errorCode}</code></p>
      ) : null}
      {groups[tab].length === 0 ? (
        <div className="issues-empty">
          <h3>{t("privateDomain.issues.emptyWatchedTitle")}</h3>
          <p>{t("privateDomain.issues.emptyWatchedBody")}</p>
        </div>
      ) : null}
      <ul className="issues-list">
        {groups[tab].map((issue) => (
          <li key={issue.id} className="issues-card">
            <span className="issues-type">{t(`privateDomain.issues.type.${issue.type}`)}</span>
            <span className="issues-title">{issue.title}</span>
            <span className="issues-summary">{issue.summary}</span>
            <span className="issues-meta">
              {issue.doubt ? <em className="issues-flag is-warn">{t("privateDomain.issues.doubt")}</em> : null}
              {issue.followUp ? <em className="issues-flag">{t("privateDomain.issues.followUp")}</em> : null}
              {issue.autoDone ? <em className="issues-flag is-quiet">{t("privateDomain.issues.autoDone")}</em> : null}
              <time>{wechatTimeLabel(issue.anchorAt, locale)}</time>
            </span>
            <div className="issues-actions">
              {issue.status === "open"
                ? <Button size="sm" variant="secondary" onClick={() => onSetStatus(issue.id, "done")}>{t("privateDomain.issues.markDone")}</Button>
                : <Button size="sm" variant="secondary" onClick={() => onSetStatus(issue.id, "open")}>{t("privateDomain.issues.reopen")}</Button>}
              {issue.doubt ? <Button size="sm" variant="ghost" onClick={() => onSetStatus(issue.id, "archived")}>{t("privateDomain.issues.dismiss")}</Button> : null}
            </div>
            <ol className="issues-evidence">
              {issue.evidence.map((point: WechatIssueEvidence) => (
                <li key={point.messageId}>
                  <button type="button" onClick={() => onJump(issue, point.messageId)}>
                    <span>{point.sender}</span><span>{point.snippet}</span>
                  </button>
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ul>
    </div>
  );
}
```

Watch toggle in the thread head (beside the kind chip):
```tsx
<Button size="sm" variant="ghost" onClick={() => onSetWatch(session.id, session.title, !watched)}>
  {t(watched ? "privateDomain.issues.unwatch" : "privateDomain.issues.watch")}
</Button>
```
`ConversationThread` gains optional `watched`/`onSetWatch`; the workbench container passes them from `useWechatIssues` by finding the active session's watch row.

Session indicator: `ConversationList` gains `issueCounts?: Record<string, number>`; in the bottom row, before the unread badge:
```tsx
{(issueCounts?.[session.id] ?? 0) > 0 ? (
  <span className="conversation-row-issue-count" aria-label={t("privateDomain.issues.countLabel", { count: issueCounts?.[session.id] })}>
    {issueCounts?.[session.id]}
  </span>
) : null}
```
Style it as a quiet brand dot with a mono count.

- [ ] **Step 4: Add the i18n keys to all nine locales**

```ts
// en
issues: {
  panelLabel: "Smart issues", tabIssues: "Issues", tabAssistant: "Assistant",
  tab: { open: "Open", done: "Done", stalled: "Stalled" },
  analyze: "Analyse now", analyzing: "Analysing…",
  watch: "Watch this conversation", unwatch: "Stop watching",
  emptyNotWatchedTitle: "Not watched yet",
  emptyNotWatchedBody: "Watch this conversation to extract issues from new messages, or analyse it once now.",
  emptyWatchedTitle: "No issues yet",
  emptyWatchedBody: "New messages in this conversation are analysed automatically.",
  emptyGlobalTitle: "No watched conversations",
  emptyGlobalBody: "Watch a conversation or analyse the open one to start.",
  lastAnalyzed: "Last analysed {{time}}",
  engineOffTitle: "Smart issues are off",
  engineOffBody: "Turn them on in Settings > WeChat > Smart issues.",
  errorTitle: "Analysis failed", errorBody: "The last analysis could not complete. Analyse again.",
  doubt: "Needs confirmation", followUp: "Awaiting reply", autoDone: "Closed automatically",
  markDone: "Mark done", dismiss: "Not an issue", reopen: "Reopen",
  evidence: "Evidence", countLabel: "{{count}} open issue(s)",
  type: {
    complaint: "Complaint", aftersales: "After-sales", logistics: "Logistics",
    price: "Price", inquiry: "Inquiry", suggestion: "Suggestion", other: "Other",
  },
},
```
zh-CN: 待办/已办/异常、立即分析/正在分析…、关注本群/取消关注、尚未关注本群、暂无待办、智能待办未开启、上次分析、待确认/待回复/已自动收尾、标记已办/不是问题/重开、证据、客诉/售后/物流/价格/咨询/建议/其他；zh-TW follows the TW wording. Translate the remaining six locales (de/es/fr/ko/pt-BR/tr) with the same meanings; the i18n package parity tests enforce completeness.

- [ ] **Step 5: Run the tests**

Run: `cd apps/desktop && node --test test/wechat-issues-panel.test.mjs test/wechat-conversation-list.test.mjs test/wechat-conversation-thread.test.mjs`
Then `cd packages/i18n && node ../../node_modules/typescript/bin/tsc -p tsconfig.json && node ../../node_modules/vitest/vitest.mjs run`.
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/features/wechat/issues apps/desktop/src/features/wechat/conversations apps/desktop/src/styles/private-domain-workbench.css packages/i18n/src/locales apps/desktop/test
git commit -m "feat(wechat): present smart issues with evidence and watch controls"
```

---

### Task 12: Settings → WeChat → Smart issues section

**Files:**
- Create: `apps/desktop/src/features/settings/wechat-issues/WechatIssueSettings.tsx`
- Modify: `apps/desktop/src/features/wechat/WechatSettingsPage.tsx`
- Modify: all nine locale catalogs (settings keys)
- Test: `apps/desktop/test/wechat-issue-settings.test.mjs`

**Interfaces:**
- Produces: `WechatIssueSettings({ settings, modelOptions, saveSettings })`.
- Consumes: shared `normalizeWechatIssueSettings`, `SettingsCard`, `SettingsRow`, `SettingsToggle`, `SettingsMenuSelect`, `Input`.

- [ ] **Step 1: Write the failing test**

```js
// apps/desktop/test/wechat-issue-settings.test.mjs
test("the smart-issue section renders and patches wechatIssues", async () => {
  const html = await renderSection({ settings: { wechatIssues: { enabled: false } } });
  assert.match(html, /Smart issues/);
  assert.match(html, /Analyse watched conversations/);
  const source = await readFile(new URL("../src/features/settings/wechat-issues/WechatIssueSettings.tsx", import.meta.url), "utf8");
  assert.match(source, /saveSettings\(\{ wechatIssues: \{ \.\.\.value, \.\.\.next \} \}\)/);
  assert.match(source, /normalizeWechatIssueSettings/);
});
```

- [ ] **Step 2: Run to verify failure** — `cd apps/desktop && node --test test/wechat-issue-settings.test.mjs`; FAIL.

- [ ] **Step 3: Implement the section**

```tsx
// apps/desktop/src/features/settings/wechat-issues/WechatIssueSettings.tsx
import { useTranslation } from "react-i18next";
import type { AppSettings, WechatIssueSettings as WechatIssueSettingsValue } from "@pi-desktop/shared";
import { normalizeWechatIssueSettings } from "@pi-desktop/shared";
import { Input, SettingsToggle } from "../../../components/ui";
import { SettingsMenuSelect } from "../../../components/settings/SettingsMenuSelect";
import { SettingsCard, SettingsRow } from "../../settings/primitives";

export function WechatIssueSettings({ settings, modelOptions, saveSettings }: {
  settings: AppSettings;
  modelOptions: Array<{ id: string; label: string }>;
  saveSettings: (patch: Partial<AppSettings>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const value = normalizeWechatIssueSettings(settings.wechatIssues);
  const patch = (next: WechatIssueSettingsValue) => {
    void saveSettings({ wechatIssues: { ...value, ...next } });
  };
  return (
    <SettingsCard title={t("wechat.issuesSettings.title")}>
      <SettingsRow title={t("wechat.issuesSettings.enable")} description={t("wechat.issuesSettings.enableHint")}>
        <SettingsToggle checked={value.enabled === true} label={t("wechat.issuesSettings.enable")}
          onChange={(enabled: boolean) => patch({ enabled })} />
      </SettingsRow>
      <SettingsRow title={t("wechat.issuesSettings.model")} description={t("wechat.issuesSettings.modelHint")}>
        <SettingsMenuSelect
          value={value.providerId && value.modelId ? `${value.providerId}:${value.modelId}` : ""}
          options={modelOptions}
          onChange={(id) => {
            const [providerId, modelId] = id.split(":");
            patch(id ? { providerId, modelId } : { providerId: undefined, modelId: undefined });
          }}
        />
      </SettingsRow>
      <SettingsRow title={t("wechat.issuesSettings.autoCloseHours")}>
        <Input type="number" min={1} max={720} value={String(value.autoCloseHours ?? 72)}
          onChange={(event) => patch({ autoCloseHours: Number(event.target.value) })} />
      </SettingsRow>
      <SettingsRow title={t("wechat.issuesSettings.stalledDays")}>
        <Input type="number" min={1} max={365} value={String(value.stalledDays ?? 14)}
          onChange={(event) => patch({ stalledDays: Number(event.target.value) })} />
      </SettingsRow>
    </SettingsCard>
  );
}
```

Render it in `WechatSettingsPage` below the connection card, resolving `modelOptions` from the same provider-catalog hook the Computer-use settings use (`apps/desktop/src/features/settings/computer-use/ComputerUseSettings.tsx`). Add the keys to all locales:
```ts
issuesSettings: {
  title: "Smart issues",
  enable: "Analyse watched conversations",
  enableHint: "New messages in watched conversations are summarised into issues. Nothing is sent automatically.",
  model: "Analysis model",
  modelHint: "Defaults to the chat model.",
  autoCloseHours: "Auto-close after customer silence (hours)",
  stalledDays: "Mark as stalled after (days)",
  chooseModel: "Use default chat model",
},
```
zh-CN: 智能待办 / 分析关注的会话 / 关注会话的新消息会被提炼为待办，不会自动发送任何消息。/ 分析模型 / 默认使用聊天模型。/ 客户静默后自动收尾（小时）/ 超期转异常（天）/ 使用默认聊天模型。

- [ ] **Step 4: Run the tests**

Run: `cd apps/desktop && node --test test/wechat-issue-settings.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/features/settings/wechat-issues apps/desktop/src/features/wechat/WechatSettingsPage.tsx packages/i18n/src/locales apps/desktop/test/wechat-issue-settings.test.mjs
git commit -m "feat(wechat): add smart-issue settings"
```

---

### Task 13: Specs, ADR, and final gates

**Files:**
- Create: `docs/adr/0351-wechat-issue-engine-read-only.md`
- Modify: `docs/spec/04-ux/01-ui-ia.md`
- Modify: `docs/spec/01-product/04-wechat-private-domain-assistant.md`
- Modify: `docs/spec/01-product/05-wechat-assistant-p1a-data-path.md`
- Modify: `docs/superpowers/specs/2026-12-06-wechat-issue-engine-l1-design.md`
- Modify: `docs/spec/06-delivery/e2e/ui-shell.md`

- [ ] **Step 1: ADR 0351** — follow `docs/adr/0348-wechat-data-service-ownership.md`'s structure. Record: read-only issue engine; host-core owns issue state (schema v37); the data service gains one read (`messages.since`); Main orchestrates; engine off by default; sending/UIA are explicitly out of scope and require a separate ADR.

- [ ] **Step 2: Spec updates**
  - IA: right rail becomes Issues/Assistant tabs; session rows gain the issue count dot; the thread head gains the watch toggle; manual analyse.
  - Product spec: add the L1 read-only loop under the WeChat assistant scope (watchlist, extraction, states, no sending).
  - Data path: document `messages.since`, `wechat.issues.*` RPC (renderer vs engine-only methods), `wechatIssues` settings, engine off by default.
  - Design spec: align the evidence columns (sender/snippet) and the account key derivation (`sha256` of the normalized data root, first 32 hex).
  - E2E doc: one manual scenario — watch a conversation → analyse → open an issue → jump to evidence → mark done → the 已办 tab shows it.

- [ ] **Step 3: Final gates**

```bash
cd apps/desktop && node --test test/wechat-*.test.mjs
node --test packages/wechat-data/src/service.test.mjs
cargo fmt --check
cargo test -p host-core --locked
cargo clippy -p host-core --all-targets
cd packages/i18n && node ../../node_modules/typescript/bin/tsc -p tsconfig.json && node ../../node_modules/vitest/vitest.mjs run
```
Then from the repo root:
```bash
node node_modules/typescript/bin/tsc -p apps/desktop/tsconfig.json --noEmit
node scripts/check-style-tokens.mjs
node node_modules/@biomejs/biome/bin/biome lint
node "C:/Users/江特捷/AppData/Local/node/corepack/v1/pnpm/12.8.1/bin/pnpm.mjs" --filter @pi-desktop/desktop build
```
Expected: WeChat tests green; host-core tests green; i18n parities green; typecheck/lints/build clean. The full desktop suite's ~112 failures are the known machine baseline (verified on the primary checkout); do not report them as regressions.

- [ ] **Step 4: Commit**

```bash
git add docs
git commit -m "docs(wechat): record and document the read-only issue engine"
```

- [ ] **Step 5: Delivery report** — state the observable behavior, files, commands actually run, skipped checks (`verify:ui:*`, real-account visual pass), and ask before push/PR/merge.

---

## Self-review notes (resolved during plan authoring)

- Spec coverage: watchlist (Tasks 1/4/5/10-12), extraction (6-8), state machine (6/7/11), panel (10-11), evidence jump (11), settings (1/12), read-only/privacy (constraints), `messages.since` (2), host-core v37 (3-4), engine (6-8), docs/ADR (13).
- The spec's evidence rows are ids-only; the plan adds `sender`/`snippet` columns so the detail panel needs no extra message reads. Task 13 updates the spec accordingly.
- The spec's "connection key" wording is resolved to an internal `sha256(dataRoot)` key computed in Main; the renderer never supplies it.
- Issue ids use `uuid::Uuid::new_v4()` (already a host-core dependency); no new crates.
- `settleIssues` takes a structural `SettleCandidate`, so the cycle passes RPC-shaped rows without casts.
