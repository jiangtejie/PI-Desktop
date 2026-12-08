use super::*;
use serde::Serialize;
use serde_json::json;

/// Team identity storage (schema v38). One batch so a fresh database and the
/// v37 -> v38 migration cannot drift in tables or indexes.
///
/// - `wechat_operators` is the operator directory. PIN material is stored as
///   the scrypt hash and salt Main computed; the host never sees a plaintext
///   PIN.
/// - `wechat_shift_log` records shift boundaries (start, end, end reason).
///   Rows are audit metadata, not a permission grant.
/// - `wechat_audit` is the append-only ledger every later phase writes to.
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

/// One operator directory row. `pin_hash` and `pin_salt` serialize as absent
/// on purpose: the hash material leaves the host only through
/// `wechat.operators.secret`, which builds its answer from
/// [`Database::wechat_operator_secret`], so no RPC can leak it by serializing
/// a record.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OperatorRecord {
    pub id: String,
    pub name: String,
    pub role: String,
    #[serde(skip_serializing)]
    pub pin_hash: String,
    #[serde(skip_serializing)]
    pub pin_salt: String,
    pub disabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

/// One shift log row. `ended_at`/`end_reason` are `None` while the shift is
/// open.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShiftRecord {
    pub id: i64,
    pub operator_id: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub end_reason: Option<String>,
}

const OPERATOR_COLUMNS: &str =
    "id, name, role, pin_hash, pin_salt, disabled, created_at, updated_at";
const SHIFT_COLUMNS: &str = "id, operator_id, started_at, ended_at, end_reason";
/// Hard cap on a single audit read, mirroring the issue list ceiling.
const AUDIT_LIST_MAX: i64 = 500;

fn operator_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<OperatorRecord> {
    Ok(OperatorRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        role: row.get(2)?,
        pin_hash: row.get(3)?,
        pin_salt: row.get(4)?,
        disabled: row.get::<_, i64>(5)? != 0,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn shift_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<ShiftRecord> {
    Ok(ShiftRecord {
        id: row.get(0)?,
        operator_id: row.get(1)?,
        started_at: row.get(2)?,
        ended_at: row.get(3)?,
        end_reason: row.get(4)?,
    })
}

fn load_operator(conn: &Connection, id: &str) -> Result<Option<OperatorRecord>> {
    Ok(conn
        .query_row(
            &format!("SELECT {OPERATOR_COLUMNS} FROM wechat_operators WHERE id = ?1"),
            params![id],
            operator_record,
        )
        .optional()?)
}

fn load_open_shift(conn: &Connection) -> Result<Option<ShiftRecord>> {
    Ok(conn
        .query_row(
            &format!(
                "SELECT {SHIFT_COLUMNS} FROM wechat_shift_log
                 WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1"
            ),
            [],
            shift_record,
        )
        .optional()?)
}

impl Database {
    // ---- operators --------------------------------------------------------

    pub(crate) fn wechat_operator_list(&self) -> Result<Vec<OperatorRecord>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {OPERATOR_COLUMNS} FROM wechat_operators ORDER BY created_at ASC, id ASC"
        ))?;
        let rows = stmt.query_map([], operator_record)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub(crate) fn wechat_operator_create(
        &self,
        id: &str,
        name: &str,
        role: &str,
        pin_hash: &str,
        pin_salt: &str,
    ) -> Result<OperatorRecord> {
        // An administrator row must always carry hash material: without it no
        // admin window could ever be unlocked, so the state is unrepresentable
        // no matter which caller asks.
        if role == "admin" && pin_hash.trim().is_empty() {
            return Err(anyhow!("an administrator needs a PIN hash"));
        }
        let now = now_ms();
        self.conn.execute(
            "INSERT INTO wechat_operators
               (id, name, role, pin_hash, pin_salt, disabled, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?6)",
            params![id, name, role, pin_hash, pin_salt, now],
        )?;
        load_operator(&self.conn, id)?.ok_or_else(|| anyhow!("operator row vanished after create"))
    }

    /// One operator row by id; `None` when the id is unknown.
    pub(crate) fn wechat_operator_get(&self, id: &str) -> Result<Option<OperatorRecord>> {
        load_operator(&self.conn, id)
    }

    /// Update the mutable fields of one operator. `secret` replaces the stored
    /// PIN material when present; `None` keeps the existing hash and salt. The
    /// last enabled admin cannot be demoted or disabled: the console must
    /// always keep a way back into admin actions, so the guard counts the
    /// other enabled admins in the same transaction that writes the row. An
    /// administrator row must also always end with a non-empty hash, so an
    /// update that would promote or leave a PIN-less row as admin is refused
    /// before anything is written.
    pub(crate) fn wechat_operator_update(
        &self,
        id: &str,
        name: Option<&str>,
        role: Option<&str>,
        disabled: Option<bool>,
        secret: Option<(&str, &str)>,
    ) -> Result<OperatorRecord> {
        let tx = self.conn.unchecked_transaction()?;
        let current = load_operator(&tx, id)?.ok_or_else(|| anyhow!("operator {id} not found"))?;
        let next_role = role.unwrap_or(&current.role);
        let next_disabled = disabled.unwrap_or(current.disabled);
        let (next_hash, next_salt) = match secret {
            Some((hash, salt)) => (hash, salt),
            None => (current.pin_hash.as_str(), current.pin_salt.as_str()),
        };
        if next_role == "admin" && next_hash.trim().is_empty() {
            return Err(anyhow!("an administrator needs a PIN hash"));
        }
        let leaves_admin_set =
            current.role == "admin" && !current.disabled && (next_role != "admin" || next_disabled);
        if leaves_admin_set {
            let others: i64 = tx.query_row(
                "SELECT COUNT(*) FROM wechat_operators
                 WHERE id <> ?1 AND role = 'admin' AND disabled = 0",
                params![id],
                |row| row.get(0),
            )?;
            if others == 0 {
                return Err(anyhow!(
                    "the last enabled admin cannot be demoted or disabled"
                ));
            }
        }
        tx.execute(
            "UPDATE wechat_operators
             SET name = ?2, role = ?3, disabled = ?4, pin_hash = ?5, pin_salt = ?6,
                 updated_at = ?7
             WHERE id = ?1",
            params![
                id,
                name.unwrap_or(&current.name),
                next_role,
                next_disabled as i64,
                next_hash,
                next_salt,
                now_ms()
            ],
        )?;
        let record = load_operator(&tx, id)?
            .ok_or_else(|| anyhow!("operator row vanished during update"))?;
        tx.commit()?;
        Ok(record)
    }

    /// Hash and salt for PIN verification in Main. A disabled operator has no
    /// secret, so selection fails with the same stable error as a bad PIN
    /// instead of revealing that the operator exists.
    pub(crate) fn wechat_operator_secret(&self, id: &str) -> Result<Option<(String, String)>> {
        Ok(self
            .conn
            .query_row(
                &format!(
                    "SELECT {OPERATOR_COLUMNS} FROM wechat_operators
                     WHERE id = ?1 AND disabled = 0"
                ),
                params![id],
                operator_record,
            )
            .optional()?
            .map(|record| (record.pin_hash, record.pin_salt)))
    }

    // ---- shifts -----------------------------------------------------------

    /// Open a shift for one enabled operator. One shift is open at a time:
    /// opening while another shift is open ends the previous one with reason
    /// `switch` (that is what switching operators is), so a crash leftover
    /// never blocks a login and the log keeps exactly one open row. An
    /// unknown or disabled operator cannot take a shift.
    pub(crate) fn wechat_shift_open(&self, operator_id: &str, at: i64) -> Result<ShiftRecord> {
        let tx = self.conn.unchecked_transaction()?;
        let known: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM wechat_operators WHERE id = ?1 AND disabled = 0",
                params![operator_id],
                |row| row.get(0),
            )
            .optional()?;
        if known.is_none() {
            return Err(anyhow!("unknown or disabled operator {operator_id}"));
        }
        tx.execute(
            "UPDATE wechat_shift_log SET ended_at = ?1, end_reason = 'switch'
             WHERE ended_at IS NULL",
            params![at],
        )?;
        tx.execute(
            "INSERT INTO wechat_shift_log (operator_id, started_at) VALUES (?1, ?2)",
            params![operator_id, at],
        )?;
        let id = tx.last_insert_rowid();
        let record = tx.query_row(
            &format!("SELECT {SHIFT_COLUMNS} FROM wechat_shift_log WHERE id = ?1"),
            params![id],
            shift_record,
        )?;
        tx.commit()?;
        Ok(record)
    }

    /// End the open shift, if any. `None` means nothing was open (a duplicate
    /// lock or a boot with no shift), which is not an error.
    pub(crate) fn wechat_shift_close(&self, at: i64, reason: &str) -> Result<Option<ShiftRecord>> {
        let tx = self.conn.unchecked_transaction()?;
        let Some(current) = load_open_shift(&tx)? else {
            return Ok(None);
        };
        tx.execute(
            "UPDATE wechat_shift_log SET ended_at = ?2, end_reason = ?3 WHERE id = ?1",
            params![current.id, at, reason],
        )?;
        let record = tx.query_row(
            &format!("SELECT {SHIFT_COLUMNS} FROM wechat_shift_log WHERE id = ?1"),
            params![current.id],
            shift_record,
        )?;
        tx.commit()?;
        Ok(Some(record))
    }

    pub(crate) fn wechat_shift_current(&self) -> Result<Option<ShiftRecord>> {
        load_open_shift(&self.conn)
    }

    // ---- audit ------------------------------------------------------------

    /// Append one audit row and return its id. `payload` is the bounded JSON
    /// detail (decision basis, gate results); `at` is the caller's timestamp
    /// so a shift-boundary pair records the same instant it acted on.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn wechat_audit_append(
        &self,
        kind: &str,
        operator_id: Option<&str>,
        conversation_id: Option<&str>,
        message_id: Option<&str>,
        decision_id: Option<&str>,
        status: &str,
        reason_code: Option<&str>,
        payload: &str,
        at: i64,
    ) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO wechat_audit
               (kind, operator_id, conversation_id, message_id, decision_id, status,
                reason_code, payload, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                kind,
                operator_id,
                conversation_id,
                message_id,
                decision_id,
                status,
                reason_code,
                payload,
                at
            ],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Audit rows newest first, optionally scoped to one operator. The payload
    /// stays out of the list: only role-filtered summaries reach the renderer.
    pub(crate) fn wechat_audit_list(
        &self,
        operator_filter: Option<&str>,
        limit: i64,
    ) -> Result<Vec<Value>> {
        let limit = limit.clamp(1, AUDIT_LIST_MAX);
        let mut stmt = self.conn.prepare(
            "SELECT id, kind, operator_id, conversation_id, message_id, decision_id,
                    status, reason_code, created_at
             FROM wechat_audit
             WHERE (?1 IS NULL OR operator_id = ?1)
             ORDER BY created_at DESC, id DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![operator_filter, limit], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "kind": row.get::<_, String>(1)?,
                "operatorId": row.get::<_, Option<String>>(2)?,
                "conversationId": row.get::<_, Option<String>>(3)?,
                "messageId": row.get::<_, Option<String>>(4)?,
                "decisionId": row.get::<_, Option<String>>(5)?,
                "status": row.get::<_, String>(6)?,
                "reasonCode": row.get::<_, Option<String>>(7)?,
                "createdAt": row.get::<_, i64>(8)?,
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    /// One throwaway database per test. The brief's shared-path helper would
    /// let the parallel test threads open the same file and collide on the
    /// operator ids, so each test gets its own file (the pattern
    /// `db/wechat_issues.rs` uses).
    fn db(name: &str) -> Database {
        Database::open(&test_path(name)).expect("open team db")
    }

    fn test_path(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("pi-team-{name}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    #[test]
    fn fresh_open_creates_the_team_tables() {
        let path = test_path("fresh");
        drop(Database::open(&path).expect("open"));
        let conn = Connection::open(&path).expect("reopen");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        for table in ["wechat_operators", "wechat_shift_log", "wechat_audit"] {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                    params![table],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(exists, 1, "{table}");
        }
        for index in ["wechat_audit_recent", "wechat_audit_operator"] {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name=?1",
                    params![index],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(exists, 1, "{index}");
        }
        drop(conn);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn operators_round_trip_and_secrets_are_readable() {
        let db = db("operators");
        db.wechat_operator_create("op1", "Li", "admin", "aa", "bb")
            .unwrap();
        assert_eq!(db.wechat_operator_list().unwrap().len(), 1);
        assert_eq!(
            db.wechat_operator_secret("op1").unwrap(),
            Some(("aa".into(), "bb".into()))
        );
    }

    #[test]
    fn the_last_enabled_admin_cannot_be_removed() {
        let db = db("last-admin");
        db.wechat_operator_create("op1", "Li", "admin", "aa", "bb")
            .unwrap();
        assert!(db
            .wechat_operator_update("op1", None, Some("operator"), None, None)
            .is_err());
        assert!(db
            .wechat_operator_update("op1", None, None, Some(true), None)
            .is_err());
        db.wechat_operator_create("op2", "Zhao", "admin", "cc", "dd")
            .unwrap();
        db.wechat_operator_update("op1", None, Some("operator"), None, None)
            .unwrap();
    }

    #[test]
    fn an_admin_row_always_carries_a_pin_hash() {
        let db = db("admin-pin");
        // Neither create nor update may leave an administrator without hash
        // material, whoever the caller is.
        assert!(db
            .wechat_operator_create("op1", "Li", "admin", "", "")
            .is_err());
        db.wechat_operator_create("op1", "Li", "admin", "aa", "bb")
            .unwrap();
        db.wechat_operator_create("op2", "Zhao", "operator", "", "")
            .unwrap();
        assert!(db
            .wechat_operator_update("op2", None, Some("admin"), None, None)
            .is_err());
        assert_eq!(
            db.wechat_operator_get("op2").unwrap().unwrap().role,
            "operator",
            "the refused promotion writes nothing"
        );

        // A new pair satisfies the invariant; renaming keeps the stored one.
        db.wechat_operator_update("op2", None, Some("admin"), None, Some(("cc", "dd")))
            .unwrap();
        assert_eq!(
            db.wechat_operator_secret("op2").unwrap(),
            Some(("cc".into(), "dd".into()))
        );
        db.wechat_operator_update("op2", Some("Zhao Wei"), None, None, None)
            .unwrap();
        assert_eq!(
            db.wechat_operator_secret("op2").unwrap(),
            Some(("cc".into(), "dd".into()))
        );

        // Demoting no longer needs a hash; the stored one is kept.
        db.wechat_operator_update("op2", None, Some("operator"), None, None)
            .unwrap();
        assert_eq!(
            db.wechat_operator_secret("op2").unwrap(),
            Some(("cc".into(), "dd".into()))
        );
    }

    #[test]
    fn a_disabled_operator_has_no_secret() {
        let db = db("disabled");
        db.wechat_operator_create("op1", "Li", "admin", "aa", "bb")
            .unwrap();
        db.wechat_operator_create("op2", "Zhao", "operator", "cc", "dd")
            .unwrap();
        db.wechat_operator_update("op2", None, None, Some(true), None)
            .unwrap();
        assert!(db.wechat_operator_secret("op2").unwrap().is_none());
    }

    #[test]
    fn one_shift_is_open_at_a_time() {
        let db = db("shift");
        db.wechat_operator_create("op1", "Li", "admin", "aa", "bb")
            .unwrap();
        let shift = db.wechat_shift_open("op1", 100).unwrap();
        assert_eq!(db.wechat_shift_current().unwrap().unwrap().id, shift.id);
        db.wechat_shift_close(200, "switch").unwrap();
        assert!(db.wechat_shift_current().unwrap().is_none());
    }

    #[test]
    fn opening_a_shift_closes_the_previous_one() {
        let db = db("shift-switch");
        db.wechat_operator_create("op1", "Li", "admin", "aa", "bb")
            .unwrap();
        db.wechat_operator_create("op2", "Zhao", "operator", "cc", "dd")
            .unwrap();
        let first = db.wechat_shift_open("op1", 100).unwrap();
        let second = db.wechat_shift_open("op2", 150).unwrap();
        let current = db.wechat_shift_current().unwrap().expect("open shift");
        assert_eq!(current.id, second.id);
        assert_eq!(current.operator_id, "op2");
        let closed: (Option<i64>, Option<String>) = db
            .conn
            .query_row(
                "SELECT ended_at, end_reason FROM wechat_shift_log WHERE id = ?1",
                params![first.id],
                |row| {
                    Ok((
                        row.get::<_, Option<i64>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(closed, (Some(150), Some("switch".into())));
    }

    #[test]
    fn unknown_operators_and_missing_shifts_are_reported() {
        let db = db("unknown");
        assert!(db
            .wechat_operator_update("missing", None, None, Some(false), None)
            .is_err());
        assert!(db.wechat_operator_secret("missing").unwrap().is_none());
        assert!(db.wechat_shift_open("missing", 100).is_err());
        assert!(db.wechat_shift_close(100, "quit").unwrap().is_none());
    }

    #[test]
    fn a_disabled_operator_cannot_open_a_shift() {
        let db = db("disabled-shift");
        db.wechat_operator_create("op1", "Li", "admin", "aa", "bb")
            .unwrap();
        db.wechat_operator_create("op2", "Zhao", "operator", "cc", "dd")
            .unwrap();
        db.wechat_operator_update("op2", None, None, Some(true), None)
            .unwrap();
        assert!(db.wechat_shift_open("op2", 100).is_err());
        assert!(db.wechat_shift_current().unwrap().is_none());
    }

    #[test]
    fn audit_rows_filter_by_operator_and_return_newest_first() {
        let db = db("audit");
        let first = db
            .wechat_audit_append("shift", Some("op1"), None, None, None, "ok", None, "{}", 10)
            .unwrap();
        let second = db
            .wechat_audit_append("shift", Some("op2"), None, None, None, "ok", None, "{}", 20)
            .unwrap();
        let rows = db.wechat_audit_list(Some("op1"), 10).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"].as_i64(), Some(first));
        let all = db.wechat_audit_list(None, 10).unwrap();
        assert_eq!(all[0]["id"].as_i64(), Some(second));
    }

    #[test]
    fn a_v37_database_upgrades_in_place_with_a_backup() {
        let path = test_path("upgrade");
        drop(Database::open(&path).expect("create"));
        {
            let conn = Connection::open(&path).expect("open raw");
            conn.execute_batch(
                "DROP TABLE wechat_audit; DROP TABLE wechat_shift_log; \
                 DROP TABLE wechat_operators; PRAGMA user_version=37;",
            )
            .unwrap();
        }
        drop(Database::open(&path).expect("upgrade"));
        let conn = Connection::open(&path).expect("reopen");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        for table in ["wechat_operators", "wechat_shift_log", "wechat_audit"] {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                    params![table],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(exists, 1, "{table}");
        }
        let backup = migration_backup_path(&path, 37);
        assert!(backup.exists(), "v37 backup {}", backup.display());
        drop(conn);
        let _ = std::fs::remove_file(&backup);
        let _ = std::fs::remove_file(&path);
    }
}
