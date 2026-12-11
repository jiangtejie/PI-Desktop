use super::{create_migration_backup, Connection, Context, Path, Result};
use rusqlite::Transaction;

/// v39 separates host-created hidden sessions (`reply_suggest`) from every
/// user-visible session. Existing rows keep the `normal` default.
fn migrate_v38_to_v39_tx(tx: &Transaction<'_>) -> Result<()> {
    let has_column: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'session_kind')",
        [],
        |row| row.get(0),
    )?;
    if !has_column {
        tx.execute_batch(
            "ALTER TABLE sessions ADD COLUMN session_kind TEXT NOT NULL DEFAULT 'normal'
             CHECK (session_kind IN ('normal', 'reply_suggest'));",
        )?;
    }
    tx.pragma_update(None, "user_version", 39i64)?;
    Ok(())
}

pub(crate) fn migrate_v38_to_v39(conn: &Connection, path: &Path) -> Result<()> {
    let backup = create_migration_backup(conn, path, 38)?;
    let tx = conn.unchecked_transaction()?;
    migrate_v38_to_v39_tx(&tx)?;
    tx.commit().with_context(|| {
        format!(
            "commit schema v38 to v39 migration; backup {} remains",
            backup.display()
        )
    })?;
    Ok(())
}
