use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::db::connection::{
    ensure_incremental_auto_vacuum, invalidate_data_dir_pool, mark_data_dir_initialized,
    reclaim_incremental_pages, DatabaseConfig, DatabaseError, DEFAULT_INCREMENTAL_VACUUM_PAGES,
};
use crate::db::migrations::MigrationRunner;
use crate::types::errors::CommandError;
use crate::types::local_data::LocalDataStatus;

pub struct LocalDataService {
    migration_runner: MigrationRunner,
    initialized_dirs: HashMap<PathBuf, LocalDataStatus>,
}

impl LocalDataService {
    pub fn new() -> Self {
        Self {
            migration_runner: MigrationRunner::default(),
            initialized_dirs: HashMap::new(),
        }
    }

    pub fn is_initialized(&self, data_dir: impl AsRef<Path>) -> bool {
        let key = data_dir.as_ref();
        self.initialized_dirs.contains_key(key) && DatabaseConfig::new(key).path().exists()
    }

    pub fn initialize(
        &mut self,
        data_dir: impl AsRef<Path>,
    ) -> Result<LocalDataStatus, DatabaseError> {
        let key = data_dir.as_ref();
        if DatabaseConfig::new(key).path().exists() {
            if let Some(cached) = self.initialized_dirs.get(key) {
                return Ok(cached.clone());
            }
        } else {
            self.initialized_dirs.remove(key);
        }

        invalidate_data_dir_pool(key);
        let database = DatabaseConfig::new(key).open()?;
        let migration_status = self.migration_runner.run(&database.connection)?;
        ensure_incremental_auto_vacuum(&database.connection)?;
        mark_data_dir_initialized(key);

        let status = LocalDataStatus {
            database_exists: database.path.exists(),
            current_version: migration_status.current_version,
            applied_versions: migration_status.applied_versions,
        };
        self.initialized_dirs
            .insert(key.to_path_buf(), status.clone());
        Ok(status)
    }

    /// 后台维护用：仅在数据库文件已存在时回收增量空闲页，失败静默忽略。
    pub fn reclaim_incremental_pages_in_data_dir(data_dir: impl AsRef<Path>) {
        let config = DatabaseConfig::new(data_dir);
        if !config.path().exists() {
            return;
        }
        if let Ok(database) = config.open() {
            reclaim_incremental_pages(&database.connection, DEFAULT_INCREMENTAL_VACUUM_PAGES);
        }
    }
}

/// 供异步命令在 `spawn_blocking` 中复用：锁 `LocalDataService` 初始化后立即释放锁。
pub(crate) fn initialize_shared_local_data(
    local_data: &Mutex<LocalDataService>,
    data_dir: &Path,
    lock_error: impl FnOnce() -> CommandError,
) -> Result<LocalDataStatus, CommandError> {
    let mut guard = local_data.lock().map_err(|_| lock_error())?;
    guard.initialize(data_dir).map_err(CommandError::from)
}

impl Default for LocalDataService {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
#[path = "local_data_service_tests.rs"]
mod tests;
