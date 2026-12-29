use std::time::Duration;

use rusqlite::{Connection, ErrorCode, Transaction, TransactionBehavior};

const BEGIN_IMMEDIATE_RETRY_DELAYS_MS: &[u64] = &[10, 25, 50, 100, 200];

pub fn is_sqlite_busy_or_locked(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(ffi, _)
            if matches!(ffi.code, ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
    )
}

pub fn begin_immediate_transaction(conn: &Connection) -> rusqlite::Result<Transaction<'_>> {
    begin_immediate_transaction_with_delays(conn, BEGIN_IMMEDIATE_RETRY_DELAYS_MS)
}

pub(crate) fn begin_immediate_transaction_with_delays<'a>(
    conn: &'a Connection,
    delays_ms: &[u64],
) -> rusqlite::Result<Transaction<'a>> {
    let mut attempt = 0usize;
    loop {
        match Transaction::new_unchecked(conn, TransactionBehavior::Immediate) {
            Ok(tx) => return Ok(tx),
            Err(err) if is_sqlite_busy_or_locked(&err) => {
                let Some(&delay_ms) = delays_ms.get(attempt) else {
                    return Err(err);
                };
                std::thread::sleep(Duration::from_millis(delay_ms));
                attempt += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

pub fn with_immediate_or_savepoint<T, E, F, M>(
    conn: &Connection,
    savepoint_name: &str,
    map_db_err: M,
    op: F,
) -> Result<T, E>
where
    F: FnOnce() -> Result<T, E>,
    M: Fn(rusqlite::Error) -> E,
{
    if conn.is_autocommit() {
        let tx = begin_immediate_transaction(conn).map_err(&map_db_err)?;
        match op() {
            Ok(value) => {
                tx.commit().map_err(&map_db_err)?;
                Ok(value)
            }
            Err(error) => {
                let _ = tx.rollback();
                Err(error)
            }
        }
    } else {
        conn.execute_batch(&format!("SAVEPOINT {savepoint_name};"))
            .map_err(&map_db_err)?;
        match op() {
            Ok(value) => {
                conn.execute_batch(&format!("RELEASE SAVEPOINT {savepoint_name};"))
                    .map_err(&map_db_err)?;
                Ok(value)
            }
            Err(error) => {
                let _ = conn.execute_batch(&format!(
                    "ROLLBACK TO SAVEPOINT {savepoint_name}; RELEASE SAVEPOINT {savepoint_name};"
                ));
                Err(error)
            }
        }
    }
}

#[cfg(test)]
#[path = "transaction_tests.rs"]
mod tests;
