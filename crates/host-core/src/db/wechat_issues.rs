use super::*;
use serde::Deserialize;

/// Smart-issue storage (schema v37). One batch so a fresh database and the
/// v36 -> v37 migration cannot drift in tables or indexes.
///
/// - `wechat_watch_sessions` is the watched-conversation list plus the
///   per-session read watermark the engine polls from. `last_*` columns keep
///   the most recent analysis trace.
/// - `wechat_issues` is the issue state machine (`open`, `done`, `stalled`,
///   `archived`), anchored to the message that produced it. JSON columns keep
///   the customer list; counters back rule-only settlement.
/// - `wechat_issue_evidence` keeps the ordered message anchors an issue cites.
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

/// v37 adds the smart-issue tables. No existing table is touched; the upgrade
/// only creates the new objects.
pub(super) fn migrate(conn: &Connection, path: &Path) -> Result<()> {
    create_migration_backup(conn, path, 36)?;
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(SCHEMA)?;
    tx.pragma_update(None, "user_version", 37)?;
    tx.commit().context("commit wechat issues migration")
}

/// One watched-conversation row: the watch flag, the read watermark the engine
/// polls from, and the most recent analysis trace. `watermark_ids` is the JSON
/// array of message ids already processed at `watermark_ms`.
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

/// Per-status totals for one account (optionally one session). Archived issues
/// are counted but never shown in the panel's primary tabs.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IssueCounts {
    pub open: i64,
    pub done: i64,
    pub stalled: i64,
    pub archived: i64,
}

/// One evidence anchor supplied by the engine. `role` is `anchor` for the
/// message that produced the issue and `evidence` for supporting rows.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EvidenceInput {
    pub message_id: String,
    pub role: String,
    pub sender: String,
    pub snippet: String,
    pub created_at: i64,
}

/// Engine upsert payload. Deserialized straight from the RPC params (with
/// `accountKey` stripped first) so one schema check covers the whole shape.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct IssueUpsertInput {
    pub session_id: String,
    pub session_title: String,
    #[serde(rename = "type")]
    pub issue_type: String,
    pub title: String,
    pub summary: String,
    #[serde(default)]
    pub severity: Option<String>,
    pub customers: Vec<String>,
    pub anchor_message_id: String,
    pub anchor_at: i64,
    #[serde(default)]
    pub doubt: bool,
    #[serde(default)]
    pub existing_issue_id: Option<String>,
    pub evidence: Vec<EvidenceInput>,
}

/// Evidence rows per issue. The newest fifty anchors are kept; a merge
/// replaces the older tail instead of growing without bound.
const ISSUE_EVIDENCE_KEEP: usize = 50;
/// Hard cap on a single list read, mirroring the renderer's paging ceiling.
const ISSUE_LIST_MAX: i64 = 500;

/// A stored JSON column that no longer parses (an older build, a manual edit)
/// degrades to an empty list: one bad cell must not make the whole list
/// unreadable, and the next write repairs it.
fn parse_string_list(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn watch_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<WatchRecord> {
    let watermark_ids: String = row.get(4)?;
    Ok(WatchRecord {
        session_id: row.get(0)?,
        session_title: row.get(1)?,
        watched: row.get::<_, i64>(2)? != 0,
        watermark_ms: row.get(3)?,
        watermark_ids: parse_string_list(&watermark_ids),
        last_analyzed_at: row.get(5)?,
        last_method: row.get(6)?,
        last_error: row.get(7)?,
        last_coverage: row.get(8)?,
    })
}

const WATCH_COLUMNS: &str = "session_id, session_title, watched, watermark_ms, watermark_ids, \
     last_analyzed_at, last_method, last_error, last_coverage";

const ISSUE_COLUMNS: &str = "id, session_id, session_title, type, title, summary, status, doubt, \
     severity, customers, anchor_message_id, anchor_at, follow_up, follow_up_at, auto_done, \
     reopen_count, resolved_at, created_at, updated_at";

fn issue_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<IssueRecord> {
    let customers: String = row.get(9)?;
    Ok(IssueRecord {
        id: row.get(0)?,
        session_id: row.get(1)?,
        session_title: row.get(2)?,
        issue_type: row.get(3)?,
        title: row.get(4)?,
        summary: row.get(5)?,
        status: row.get(6)?,
        doubt: row.get::<_, i64>(7)? != 0,
        severity: row.get(8)?,
        customers: parse_string_list(&customers),
        anchor_message_id: row.get(10)?,
        anchor_at: row.get(11)?,
        follow_up: row.get::<_, i64>(12)? != 0,
        follow_up_at: row.get(13)?,
        auto_done: row.get::<_, i64>(14)? != 0,
        reopen_count: row.get(15)?,
        resolved_at: row.get(16)?,
        created_at: row.get(17)?,
        updated_at: row.get(18)?,
        evidence: Vec::new(),
    })
}

fn evidence_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<EvidenceRecord> {
    Ok(EvidenceRecord {
        message_id: row.get(0)?,
        role: row.get(1)?,
        sender: row.get(2)?,
        snippet: row.get(3)?,
        created_at: row.get(4)?,
    })
}

/// Load one issue with its evidence in display order. Used by every write
/// path that returns the updated row, and by the merge verification.
fn load_issue(conn: &Connection, id: &str) -> Result<Option<IssueRecord>> {
    let record = conn
        .query_row(
            &format!("SELECT {ISSUE_COLUMNS} FROM wechat_issues WHERE id = ?1"),
            params![id],
            issue_record,
        )
        .optional()?;
    let Some(mut record) = record else {
        return Ok(None);
    };
    let mut stmt = conn.prepare(
        "SELECT message_id, role, sender, snippet, created_at FROM wechat_issue_evidence
         WHERE issue_id = ?1 ORDER BY created_at ASC, message_id ASC",
    )?;
    let rows = stmt.query_map(params![id], evidence_record)?;
    record.evidence = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Some(record))
}

impl Database {
    // ---- watch list -------------------------------------------------------

    pub(crate) fn wechat_watch_list(&self, account: &str) -> Result<Vec<WatchRecord>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {WATCH_COLUMNS} FROM wechat_watch_sessions
             WHERE account_key = ?1 ORDER BY updated_at DESC, session_id ASC"
        ))?;
        let rows = stmt.query_map(params![account], watch_record)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub(crate) fn wechat_watch_set(
        &self,
        account: &str,
        session_id: &str,
        session_title: &str,
        watched: bool,
    ) -> Result<()> {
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

    // ---- analysis state ---------------------------------------------------

    pub(crate) fn wechat_state_get(
        &self,
        account: &str,
        session_id: &str,
    ) -> Result<Option<WatchRecord>> {
        Ok(self
            .conn
            .query_row(
                &format!(
                    "SELECT {WATCH_COLUMNS} FROM wechat_watch_sessions
                     WHERE account_key = ?1 AND session_id = ?2"
                ),
                params![account, session_id],
                watch_record,
            )
            .optional()?)
    }

    /// Write the analysis watermark and trace. Missing rows are inserted with
    /// `watched = 0` ("analyse now" on an unwatched conversation must not
    /// start watching it); existing rows keep their watch flag, because only
    /// `wechat_watch_set` may change who the user follows.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn wechat_state_set(
        &self,
        account: &str,
        session_id: &str,
        session_title: &str,
        watermark_ms: i64,
        watermark_ids: &[String],
        analyzed_at: Option<i64>,
        method: Option<&str>,
        error: Option<&str>,
        coverage: Option<&str>,
    ) -> Result<()> {
        let now = now_ms();
        let ids = serde_json::to_string(watermark_ids)?;
        self.conn.execute(
            "INSERT INTO wechat_watch_sessions
               (account_key, session_id, session_title, watched, watermark_ms, watermark_ids,
                last_analyzed_at, last_method, last_error, last_coverage, created_at, updated_at)
             VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
             ON CONFLICT(account_key, session_id) DO UPDATE SET
               session_title=excluded.session_title,
               watermark_ms=excluded.watermark_ms,
               watermark_ids=excluded.watermark_ids,
               last_analyzed_at=excluded.last_analyzed_at,
               last_method=excluded.last_method,
               last_error=excluded.last_error,
               last_coverage=excluded.last_coverage,
               updated_at=excluded.updated_at",
            params![
                account,
                session_id,
                session_title,
                watermark_ms,
                ids,
                analyzed_at,
                method,
                error,
                coverage,
                now
            ],
        )?;
        Ok(())
    }

    // ---- issues -----------------------------------------------------------

    /// Create or merge one issue and replace its evidence with the newest
    /// [`ISSUE_EVIDENCE_KEEP`] anchors.
    ///
    /// A merge target is adopted only when `existing_issue_id` names a row of
    /// the same account and session; anything else falls back to creating a
    /// fresh issue so a stale id cannot rewrite another conversation. The
    /// merge keeps the earliest anchor, updates the descriptive fields, and
    /// never touches operator state (`status`, `reopen_count`, `resolved_at`)
    /// or the settle-managed follow-up flags.
    pub(crate) fn wechat_issue_upsert(
        &self,
        account: &str,
        input: IssueUpsertInput,
    ) -> Result<IssueRecord> {
        let now = now_ms();
        let tx = self.conn.unchecked_transaction()?;
        let existing = match input.existing_issue_id.as_deref() {
            Some(existing_id) if !existing_id.is_empty() => {
                let verified = tx
                    .query_row(
                        "SELECT 1 FROM wechat_issues
                         WHERE id = ?1 AND account_key = ?2 AND session_id = ?3",
                        params![existing_id, account, input.session_id],
                        |row| row.get::<_, i64>(0),
                    )
                    .optional()?
                    .is_some();
                if verified {
                    load_issue(&tx, existing_id)?
                } else {
                    None
                }
            }
            _ => None,
        };
        let issue_id = match &existing {
            Some(record) => record.id.clone(),
            None => uuid::Uuid::new_v4().to_string(),
        };
        // Keep the earliest anchor: the issue stays anchored to the message
        // that first raised it even when a later merge cites a newer one.
        let (anchor_message_id, anchor_at) = match &existing {
            Some(record) if input.anchor_at >= record.anchor_at => {
                (record.anchor_message_id.clone(), record.anchor_at)
            }
            _ => (input.anchor_message_id.clone(), input.anchor_at),
        };
        let customers = serde_json::to_string(&input.customers)?;
        match &existing {
            Some(record) => {
                tx.execute(
                    "UPDATE wechat_issues SET
                       type = ?2, title = ?3, summary = ?4, severity = ?5, customers = ?6,
                       anchor_message_id = ?7, anchor_at = ?8, updated_at = ?9
                     WHERE id = ?1",
                    params![
                        record.id,
                        input.issue_type,
                        input.title,
                        input.summary,
                        input.severity,
                        customers,
                        anchor_message_id,
                        anchor_at,
                        now
                    ],
                )?;
            }
            None => {
                tx.execute(
                    "INSERT INTO wechat_issues
                       (id, account_key, session_id, session_title, type, title, summary, status,
                        doubt, severity, customers, anchor_message_id, anchor_at, follow_up,
                        follow_up_at, auto_done, reopen_count, resolved_at, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'open', ?8, ?9, ?10, ?11, ?12, 0, NULL,
                             0, 0, NULL, ?13, ?13)",
                    params![
                        issue_id,
                        account,
                        input.session_id,
                        input.session_title,
                        input.issue_type,
                        input.title,
                        input.summary,
                        input.doubt as i64,
                        input.severity,
                        customers,
                        anchor_message_id,
                        anchor_at,
                        now
                    ],
                )?;
            }
        }
        // Every upsert replaces the evidence with the newest rows it carries.
        tx.execute(
            "DELETE FROM wechat_issue_evidence WHERE issue_id = ?1",
            params![issue_id],
        )?;
        let mut evidence = input.evidence;
        evidence.sort_by(|left, right| {
            left.created_at
                .cmp(&right.created_at)
                .then_with(|| left.message_id.cmp(&right.message_id))
        });
        let keep_from = evidence.len().saturating_sub(ISSUE_EVIDENCE_KEEP);
        for point in &evidence[keep_from..] {
            tx.execute(
                "INSERT OR REPLACE INTO wechat_issue_evidence
                   (issue_id, message_id, role, sender, snippet, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    issue_id,
                    point.message_id,
                    point.role,
                    point.sender,
                    point.snippet,
                    point.created_at
                ],
            )?;
        }
        let record = load_issue(&tx, &issue_id)?
            .ok_or_else(|| anyhow!("issue row vanished during upsert"))?;
        tx.commit()?;
        Ok(record)
    }

    /// Issues for one account, newest activity first, optionally scoped to one
    /// session and a status whitelist. Evidence is fetched in one extra query.
    pub(crate) fn wechat_issue_list(
        &self,
        account: &str,
        session_id: Option<&str>,
        statuses: &[String],
        limit: i64,
    ) -> Result<Vec<IssueRecord>> {
        let limit = limit.clamp(1, ISSUE_LIST_MAX);
        let mut sql = format!("SELECT {ISSUE_COLUMNS} FROM wechat_issues WHERE account_key = ?1");
        let mut values: Vec<rusqlite::types::Value> =
            vec![rusqlite::types::Value::Text(account.to_string())];
        if let Some(session_id) = session_id {
            values.push(rusqlite::types::Value::Text(session_id.to_string()));
            sql.push_str(&format!(" AND session_id = ?{}", values.len()));
        }
        if !statuses.is_empty() {
            let placeholders: Vec<String> = statuses
                .iter()
                .map(|status| {
                    values.push(rusqlite::types::Value::Text(status.clone()));
                    format!("?{}", values.len())
                })
                .collect();
            sql.push_str(&format!(" AND status IN ({})", placeholders.join(", ")));
        }
        sql.push_str(&format!(
            " ORDER BY updated_at DESC, id ASC LIMIT ?{}",
            values.len() + 1
        ));
        values.push(rusqlite::types::Value::Integer(limit));
        let mut stmt = self.conn.prepare(&sql)?;
        let mut issues = stmt
            .query_map(rusqlite::params_from_iter(values.iter()), issue_record)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if issues.is_empty() {
            return Ok(issues);
        }
        let id_values: Vec<rusqlite::types::Value> = issues
            .iter()
            .map(|issue| rusqlite::types::Value::Text(issue.id.clone()))
            .collect();
        let placeholders: Vec<String> = (1..=id_values.len()).map(|i| format!("?{i}")).collect();
        let mut stmt = self.conn.prepare(&format!(
            "SELECT issue_id, message_id, role, sender, snippet, created_at
             FROM wechat_issue_evidence
             WHERE issue_id IN ({})
             ORDER BY created_at ASC, message_id ASC",
            placeholders.join(", ")
        ))?;
        let rows = stmt.query_map(rusqlite::params_from_iter(id_values.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                EvidenceRecord {
                    message_id: row.get(1)?,
                    role: row.get(2)?,
                    sender: row.get(3)?,
                    snippet: row.get(4)?,
                    created_at: row.get(5)?,
                },
            ))
        })?;
        let by_id: std::collections::HashMap<String, usize> = issues
            .iter()
            .enumerate()
            .map(|(index, issue)| (issue.id.clone(), index))
            .collect();
        for row in rows {
            let (issue_id, point) = row?;
            if let Some(index) = by_id.get(&issue_id) {
                issues[*index].evidence.push(point);
            }
        }
        Ok(issues)
    }

    pub(crate) fn wechat_issue_counts(
        &self,
        account: &str,
        session_id: Option<&str>,
    ) -> Result<IssueCounts> {
        let mut sql =
            String::from("SELECT status, COUNT(*) FROM wechat_issues WHERE account_key = ?1");
        if session_id.is_some() {
            sql.push_str(" AND session_id = ?2");
        }
        sql.push_str(" GROUP BY status");
        let mut stmt = self.conn.prepare(&sql)?;
        let mut counts = IssueCounts {
            open: 0,
            done: 0,
            stalled: 0,
            archived: 0,
        };
        let mut rows = match session_id {
            Some(session_id) => stmt.query(params![account, session_id])?,
            None => stmt.query(params![account])?,
        };
        while let Some(row) = rows.next()? {
            let status: String = row.get(0)?;
            let count: i64 = row.get(1)?;
            match status.as_str() {
                "open" => counts.open = count,
                "done" => counts.done = count,
                "stalled" => counts.stalled = count,
                "archived" => counts.archived = count,
                _ => {}
            }
        }
        Ok(counts)
    }

    /// Operator-only status transition: `done`/`stalled` stamp `resolved_at`,
    /// `archived` leaves it untouched, and reopening (`open` from any other
    /// status) clears it and bumps `reopen_count`.
    ///
    /// The RPC layer always goes through [`Self::wechat_issue_set_status_with_flags`]
    /// because Main forwards the engine's settle flags; this shorthand keeps the
    /// operator-only contract (and the store tests) honest.
    #[allow(dead_code)]
    pub(crate) fn wechat_issue_set_status(
        &self,
        account: &str,
        id: &str,
        status: &str,
    ) -> Result<Option<IssueRecord>> {
        self.wechat_issue_set_status_with_flags(account, id, status, None, None, None, None)
    }

    /// Status transition plus the settle-managed flags the engine supplies.
    /// Only the provided flags are written; omitted ones keep their value.
    ///
    /// `expected_status` is the engine settle precondition: the write applies
    /// only while the row still holds that status, so a transition the
    /// operator already made (or any concurrent change) turns the engine's
    /// settle write into a no-op instead of overwriting it. `None` keeps the
    /// operator contract unconditional.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn wechat_issue_set_status_with_flags(
        &self,
        account: &str,
        id: &str,
        status: &str,
        auto_done: Option<bool>,
        follow_up: Option<bool>,
        follow_up_at: Option<i64>,
        expected_status: Option<&str>,
    ) -> Result<Option<IssueRecord>> {
        let now = now_ms();
        let changed = self.conn.execute(
            "UPDATE wechat_issues SET
               reopen_count = reopen_count + CASE WHEN ?3 = 'open' AND status <> 'open' THEN 1 ELSE 0 END,
               auto_done = COALESCE(?4, auto_done),
               follow_up = COALESCE(?5, follow_up),
               follow_up_at = COALESCE(?6, follow_up_at),
               resolved_at = CASE
                 WHEN ?3 = 'open' THEN NULL
                 WHEN ?3 IN ('done', 'stalled') THEN ?7
                 ELSE resolved_at
               END,
               status = ?3,
               updated_at = ?7
             WHERE id = ?1 AND account_key = ?2 AND (?8 IS NULL OR status = ?8)",
            params![
                id,
                account,
                status,
                auto_done.map(|value| value as i64),
                follow_up.map(|value| value as i64),
                follow_up_at,
                now,
                expected_status
            ],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        load_issue(&self.conn, id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("pi-wechat-issue-{name}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    #[test]
    fn fresh_open_creates_issue_tables() {
        let path = temp_path("fresh");
        drop(Database::open(&path).expect("open"));
        let conn = Connection::open(&path).expect("reopen");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        for table in [
            "wechat_watch_sessions",
            "wechat_issues",
            "wechat_issue_evidence",
        ] {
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
    fn watch_set_state_and_issue_round_trip() {
        let path = temp_path("store");
        let db = Database::open(&path).expect("open");
        db.wechat_watch_set("acct", "s1", "Studio", true).unwrap();
        let watches = db.wechat_watch_list("acct").unwrap();
        assert_eq!(watches.len(), 1);
        assert!(watches[0].watched);
        db.wechat_state_set(
            "acct",
            "s1",
            "Studio",
            1_796_000_100_000,
            &["srv:9".to_string()],
            Some(1_796_000_100_000),
            Some("llm"),
            None,
            None,
        )
        .unwrap();
        let state = db.wechat_state_get("acct", "s1").unwrap().unwrap();
        assert_eq!(state.watermark_ms, 1_796_000_100_000);
        let issue = db
            .wechat_issue_upsert(
                "acct",
                super::IssueUpsertInput {
                    session_id: "s1".into(),
                    session_title: "Studio".into(),
                    issue_type: "inquiry".into(),
                    title: "Ask about sizing".into(),
                    summary: "Customer asked for the size chart.".into(),
                    severity: None,
                    customers: vec!["Li Wei".into()],
                    anchor_message_id: "srv:9".into(),
                    anchor_at: 1_796_000_100_000,
                    doubt: false,
                    existing_issue_id: None,
                    evidence: vec![super::EvidenceInput {
                        message_id: "srv:9".into(),
                        role: "anchor".into(),
                        sender: "Li Wei".into(),
                        snippet: "size chart?".into(),
                        created_at: 1_796_000_100_000,
                    }],
                },
            )
            .unwrap();
        assert_eq!(issue.status, "open");
        assert_eq!(issue.evidence.len(), 1);
        let counts = db.wechat_issue_counts("acct", None).unwrap();
        assert_eq!(counts.open, 1);
        let done = db
            .wechat_issue_set_status("acct", &issue.id, "done")
            .unwrap()
            .unwrap();
        assert_eq!(done.status, "done");
        let _ = std::fs::remove_file(&path);
    }

    fn evidence(message_id: &str, created_at: i64) -> EvidenceInput {
        EvidenceInput {
            message_id: message_id.into(),
            role: "evidence".into(),
            sender: "Li Wei".into(),
            snippet: format!("<{message_id}>"),
            created_at,
        }
    }

    fn new_issue(anchor_message_id: &str, anchor_at: i64) -> IssueUpsertInput {
        IssueUpsertInput {
            session_id: "s1".into(),
            session_title: "Studio".into(),
            issue_type: "inquiry".into(),
            title: "Ask about sizing".into(),
            summary: "Customer asked for the size chart.".into(),
            severity: None,
            customers: vec!["Li Wei".into()],
            anchor_message_id: anchor_message_id.into(),
            anchor_at,
            doubt: false,
            existing_issue_id: None,
            evidence: vec![EvidenceInput {
                message_id: anchor_message_id.into(),
                role: "anchor".into(),
                sender: "Li Wei".into(),
                snippet: "size chart?".into(),
                created_at: anchor_at,
            }],
        }
    }

    #[test]
    fn state_set_upserts_without_flipping_watched() {
        let path = temp_path("state-upsert");
        let db = Database::open(&path).expect("open");
        db.wechat_watch_set("acct", "watched", "Studio", true)
            .unwrap();
        db.wechat_state_set(
            "acct",
            "watched",
            "Studio",
            1_796_000_100_000,
            &[],
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert!(
            db.wechat_state_get("acct", "watched")
                .unwrap()
                .expect("row")
                .watched,
            "an existing watch row keeps watching after a state write"
        );

        // A state write for an unwatched conversation creates the row with
        // `watched = 0`: "analyse now" must not start watching the session.
        db.wechat_state_set(
            "acct",
            "unwatched",
            "Other studio",
            1_796_000_200_000,
            &["srv:11".to_string()],
            Some(1_796_000_200_000),
            Some("rule"),
            None,
            Some("truncated"),
        )
        .unwrap();
        let created = db
            .wechat_state_get("acct", "unwatched")
            .unwrap()
            .expect("row");
        assert!(!created.watched);
        assert_eq!(created.session_title, "Other studio");
        assert_eq!(created.watermark_ids, vec!["srv:11".to_string()]);
        assert_eq!(created.last_method.as_deref(), Some("rule"));
        assert_eq!(created.last_coverage.as_deref(), Some("truncated"));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn issue_merge_keeps_the_earliest_anchor_and_operator_status() {
        let path = temp_path("merge");
        let db = Database::open(&path).expect("open");
        let first = db
            .wechat_issue_upsert("acct", new_issue("srv:20", 1_796_000_200_000))
            .unwrap();
        let done = db
            .wechat_issue_set_status_with_flags("acct", &first.id, "done", None, None, None, None)
            .unwrap()
            .expect("row");
        assert_eq!(done.status, "done");

        // A later extraction merges into the existing issue with an earlier
        // anchor: the anchor moves back, the title updates, and the operator
        // state (status, reopen count, resolved stamp) survives.
        let mut merge = new_issue("srv:10", 1_796_000_100_000);
        merge.existing_issue_id = Some(first.id.clone());
        merge.title = "Sizing chart request".into();
        merge.evidence.push(evidence("srv:20", 1_796_000_200_000));
        let merged = db.wechat_issue_upsert("acct", merge).unwrap();
        assert_eq!(merged.id, first.id);
        assert_eq!(merged.anchor_message_id, "srv:10");
        assert_eq!(merged.anchor_at, 1_796_000_100_000);
        assert_eq!(merged.title, "Sizing chart request");
        assert_eq!(merged.status, "done");
        assert_eq!(merged.reopen_count, 0);
        assert_eq!(merged.resolved_at, done.resolved_at);
        assert_eq!(merged.evidence.len(), 2);

        // A merge target from another session cannot be adopted: the write
        // falls back to creating a fresh issue instead of updating the row.
        let mut foreign = new_issue("srv:30", 1_796_000_300_000);
        foreign.session_id = "s2".into();
        foreign.existing_issue_id = Some(first.id.clone());
        let separate = db.wechat_issue_upsert("acct", foreign).unwrap();
        assert_ne!(separate.id, first.id);
        assert_eq!(separate.session_id, "s2");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn issue_evidence_is_trimmed_to_the_newest_fifty() {
        let path = temp_path("evidence-trim");
        let db = Database::open(&path).expect("open");
        let mut input = new_issue("m00", 0);
        input.evidence = (0..55)
            .map(|index| evidence(&format!("m{index:02}"), index))
            .collect();
        let issue = db.wechat_issue_upsert("acct", input).unwrap();
        assert_eq!(issue.evidence.len(), 50);
        assert_eq!(issue.evidence[0].message_id, "m05");
        assert_eq!(issue.evidence[49].message_id, "m54");
        let listed = db.wechat_issue_list("acct", None, &[], 10).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].evidence.len(), 50);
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
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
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
