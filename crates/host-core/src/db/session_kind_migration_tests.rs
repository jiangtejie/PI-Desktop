//! Schema 39 is additive: a v38 file gains `session_kind` with every
//! existing row reading as `normal`.

use super::*;

#[test]
fn v38_database_gains_the_session_kind_and_stamps_39() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("host.db");
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(
        "CREATE TABLE sessions (
           id TEXT PRIMARY KEY,
           title TEXT NOT NULL DEFAULT '',
           created_at INTEGER NOT NULL DEFAULT 0,
           updated_at INTEGER NOT NULL DEFAULT 0
         );
         PRAGMA user_version = 38;",
    )
    .unwrap();
    super::migrate_v38_to_v39(&conn, &path).unwrap();
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, 39, "the migration stamps v39");
    let has_column: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'session_kind')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(has_column, "the session_kind column exists");
    let default_kind: String = conn
        .query_row(
            "INSERT INTO sessions (id, title, created_at, updated_at)
             VALUES ('s-old', 'old', 1, 1) RETURNING session_kind",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(default_kind, "normal", "existing rows read as normal");
    let rejected = conn.execute(
        "UPDATE sessions SET session_kind = 'other' WHERE id = 's-old'",
        [],
    );
    assert!(rejected.is_err(), "the CHECK rejects unknown kinds");
}
