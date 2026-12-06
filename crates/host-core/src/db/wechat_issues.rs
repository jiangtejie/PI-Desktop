use super::*;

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
