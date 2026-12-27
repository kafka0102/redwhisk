use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use thiserror::Error;

#[path = "connection_pool.rs"]
mod connection_pool;

pub(crate) use connection_pool::pool_invalidation_epoch;
pub use connection_pool::{
    invalidate_data_dir_pool, is_data_dir_initialized, mark_data_dir_initialized, open_initialized,
    open_initialized_fresh, PooledDatabase, MAX_IDLE_PER_BUCKET, MAX_POOL_BUCKETS,
};
#[cfg(test)]
pub(crate) use connection_pool::{
    pool_epoch_test_lock, pool_stats_for_dir, reset_pool_stats_for_dir, PoolDirStats,
};

pub const DATABASE_FILE_NAME: &str = "redwhisk.sqlite3";
pub const DEFAULT_JOURNAL_SIZE_LIMIT_BYTES: i64 = 128 * 1024 * 1024;
pub const DEFAULT_INCREMENTAL_VACUUM_PAGES: usize = 512;

#[derive(Debug, Error)]
pub enum DatabaseError {
    #[error("failed to create local data directory at {path}: {source}")]
    CreateDataDir {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("failed to open SQLite database at {path}: {source}")]
    OpenDatabase {
        path: PathBuf,
        source: rusqlite::Error,
    },
    #[error("failed to run database migration: {0}")]
    Migration(#[from] rusqlite::Error),
}

pub struct Database {
    pub path: PathBuf,
    pub connection: Connection,
}

pub struct DatabaseConfig {
    data_dir: PathBuf,
}

impl DatabaseConfig {
    pub fn new(data_dir: impl AsRef<Path>) -> Self {
        Self {
            data_dir: data_dir.as_ref().to_path_buf(),
        }
    }

    pub fn path(&self) -> PathBuf {
        self.data_dir.join(DATABASE_FILE_NAME)
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn open(&self) -> Result<Database, DatabaseError> {
        fs::create_dir_all(&self.data_dir).map_err(|source| DatabaseError::CreateDataDir {
            path: self.data_dir.clone(),
            source,
        })?;

        let path = self.path();
        let connection = Connection::open(&path).map_err(|source| DatabaseError::OpenDatabase {
            path: path.clone(),
            source,
        })?;
        // 多窗口下同一个库会被大量并发连接读写（每个 Tauri command 各开一次）。
        // 默认 rollback journal 下写事务与读者互斥，实测并发写探测会出现秒级停顿，
        // 并让并存读取以 SQLITE_BUSY 失败。WAL 让读写互不阻塞，busy_timeout 兜住
        // 残余的写-写竞争。
        connection
            .execute_batch(&format!(
                "PRAGMA foreign_keys = ON;
                 PRAGMA busy_timeout = 5000;
                 PRAGMA auto_vacuum = INCREMENTAL;
                 PRAGMA journal_mode = WAL;
                 PRAGMA synchronous = NORMAL;
                 PRAGMA journal_size_limit = {DEFAULT_JOURNAL_SIZE_LIMIT_BYTES};"
            ))
            .map_err(|source| DatabaseError::OpenDatabase {
                path: path.clone(),
                source,
            })?;

        Ok(Database { path, connection })
    }

    /// 若目录已初始化则直接借用连接池，否则执行完整初始化迁移并登记目录。
    pub fn open_or_migrate_with<E>(
        &self,
        map_db_error: impl FnOnce(DatabaseError) -> E,
        map_migration_error: impl FnOnce(rusqlite::Error) -> E,
    ) -> Result<PooledDatabase, E> {
        match connection_pool::try_open_initialized(self) {
            Ok(Some(db)) => return Ok(db),
            Ok(None) => {}
            Err(err) => return Err(map_db_error(err)),
        }

        let database = self.open().map_err(map_db_error)?;
        crate::db::migrations::MigrationRunner::default()
            .run(&database.connection)
            .map_err(map_migration_error)?;
        mark_data_dir_initialized(&self.data_dir);
        Ok(PooledDatabase::managed_cold(database, &self.data_dir))
    }
}

/// 确保数据库处于 `INCREMENTAL` 自动回收模式；若已开启则返回 `Ok(false)`，
/// 否则执行一次性 `VACUUM` 迁移后返回 `Ok(true)`。
pub fn ensure_incremental_auto_vacuum(connection: &Connection) -> Result<bool, rusqlite::Error> {
    let current_mode: i64 = connection.query_row("PRAGMA auto_vacuum;", [], |row| row.get(0))?;
    if current_mode == 2 {
        return Ok(false);
    }

    // 存量库必须在非事务态执行 VACUUM，auto_vacuum = INCREMENTAL 才会正式落盘生效。
    connection.execute_batch(
        "PRAGMA auto_vacuum = INCREMENTAL;
         VACUUM;",
    )?;
    let updated_mode: i64 = connection.query_row("PRAGMA auto_vacuum;", [], |row| row.get(0))?;
    Ok(updated_mode == 2)
}

/// 在非零页上限下 best-effort 回收空闲页，避免阻塞启动或业务主流程。
pub fn reclaim_incremental_pages(connection: &Connection, max_pages: usize) {
    if max_pages == 0 {
        return;
    }

    // SQLite 中 PRAGMA incremental_vacuum(0) 会回收全部空闲页，零上限必须提前跳过。
    let _ = connection.execute_batch(&format!("PRAGMA incremental_vacuum({max_pages});"));
}

#[cfg(test)]
#[path = "connection_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "connection_pool_tests.rs"]
mod connection_pool_tests;

#[cfg(test)]
#[path = "connection_pool_hot_path_tests.rs"]
mod connection_pool_hot_path_tests;
