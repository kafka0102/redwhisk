use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::db::connection::{
    ensure_incremental_auto_vacuum, invalidate_data_dir_pool, mark_data_dir_initialized,
    reclaim_incremental_pages, DatabaseConfig, DatabaseError, DEFAULT_INCREMENTAL_VACUUM_PAGES,
};
use crate::db::migrations::MigrationRunner;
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
        reclaim_incremental_pages(&database.connection, DEFAULT_INCREMENTAL_VACUUM_PAGES);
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
}

impl Default for LocalDataService {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
#[path = "local_data_service_tests.rs"]
mod tests;
