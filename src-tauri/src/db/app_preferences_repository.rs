use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};

pub const WINDOW_MODE_PREFERENCE_KEY: &str = "window_mode";
pub const LAST_USED_AGENT_LAUNCH_PREFERENCE_KEY: &str = "last_used_agent_launch";

pub struct AppPreferencesRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> AppPreferencesRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn get(&self, key: &str) -> rusqlite::Result<Option<String>> {
        self.connection
            .query_row(
                "SELECT value FROM app_preferences WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()
    }

    pub fn set(&self, key: &str, value: &str) -> rusqlite::Result<()> {
        let updated_at = Utc::now().to_rfc3339();
        self.connection.execute(
            "INSERT INTO app_preferences (key, value, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE
             SET value = excluded.value,
                 updated_at = excluded.updated_at",
            params![key, value, updated_at],
        )?;
        Ok(())
    }

    pub fn get_window_mode_raw(&self) -> rusqlite::Result<Option<String>> {
        self.get(WINDOW_MODE_PREFERENCE_KEY)
    }

    pub fn set_window_mode_raw(&self, value: &str) -> rusqlite::Result<()> {
        self.set(WINDOW_MODE_PREFERENCE_KEY, value)
    }

    pub fn get_last_used_agent_launch_raw(&self) -> rusqlite::Result<Option<String>> {
        self.get(LAST_USED_AGENT_LAUNCH_PREFERENCE_KEY)
    }

    pub fn set_last_used_agent_launch_raw(&self, value: &str) -> rusqlite::Result<()> {
        self.set(LAST_USED_AGENT_LAUNCH_PREFERENCE_KEY, value)
    }
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;

    use super::{
        AppPreferencesRepository, LAST_USED_AGENT_LAUNCH_PREFERENCE_KEY, WINDOW_MODE_PREFERENCE_KEY,
    };
    use crate::db::connection::DatabaseConfig;
    use crate::db::migrations::MigrationRunner;

    fn open_migrated_connection() -> (tempfile::TempDir, Connection) {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let database = DatabaseConfig::new(temp_dir.path())
            .open()
            .expect("open database");
        MigrationRunner::default()
            .run(&database.connection)
            .expect("run migrations");
        (temp_dir, database.connection)
    }

    #[test]
    fn app_preferences_migration_creates_table_on_empty_database() {
        let (_dir, conn) = open_migrated_connection();
        let table_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'app_preferences'",
                [],
                |row| row.get(0),
            )
            .expect("query sqlite_master");
        assert_eq!(table_exists, 1, "app_preferences table must exist");

        let applied: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version = '0070_app_preferences'",
                [],
                |row| row.get(0),
            )
            .expect("query schema_migrations");
        assert_eq!(applied, 1, "0070_app_preferences must be recorded");
    }

    #[test]
    fn app_preferences_migration_upgrades_existing_legacy_database() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let database = DatabaseConfig::new(temp_dir.path())
            .open()
            .expect("open database");

        // 模拟旧库：先跳过 0070 迁移，再运行完整迁移验证可平滑升级。
        MigrationRunner::runner_skipping(&["0070_app_preferences"])
            .run(&database.connection)
            .expect("migrate pre-0070 database");

        let upgrade_status = MigrationRunner::default()
            .run(&database.connection)
            .expect("upgrade migration");
        assert_eq!(
            upgrade_status.applied_versions,
            vec!["0070_app_preferences".to_string()]
        );

        let repo = AppPreferencesRepository::new(&database.connection);
        assert_eq!(repo.get_window_mode_raw().expect("read"), None);
    }

    #[test]
    fn app_preferences_get_set_and_overwrite_work() {
        let (_dir, conn) = open_migrated_connection();
        let repo = AppPreferencesRepository::new(&conn);

        assert_eq!(repo.get(WINDOW_MODE_PREFERENCE_KEY).expect("empty"), None);

        repo.set(WINDOW_MODE_PREFERENCE_KEY, "single")
            .expect("insert");
        assert_eq!(
            repo.get(WINDOW_MODE_PREFERENCE_KEY).expect("read single"),
            Some("single".to_string())
        );

        repo.set(WINDOW_MODE_PREFERENCE_KEY, "multi")
            .expect("overwrite");
        assert_eq!(
            repo.get(WINDOW_MODE_PREFERENCE_KEY).expect("read multi"),
            Some("multi".to_string())
        );

        let updated_at: String = conn
            .query_row(
                "SELECT updated_at FROM app_preferences WHERE key = ?1",
                [WINDOW_MODE_PREFERENCE_KEY],
                |row| row.get(0),
            )
            .expect("read updated_at");
        assert!(
            !updated_at.trim().is_empty(),
            "updated_at must be non-empty"
        );
    }

    #[test]
    fn app_preferences_last_used_agent_launch_raw_round_trips() {
        let (_dir, conn) = open_migrated_connection();
        let repo = AppPreferencesRepository::new(&conn);

        assert_eq!(repo.get_last_used_agent_launch_raw().expect("empty"), None);

        let payload = r#"{"agentProfileId":42,"modelId":"gpt-5.5"}"#;
        repo.set_last_used_agent_launch_raw(payload)
            .expect("insert last used launch");
        assert_eq!(
            repo.get(LAST_USED_AGENT_LAUNCH_PREFERENCE_KEY)
                .expect("read via key"),
            Some(payload.to_string())
        );
        assert_eq!(
            repo.get_last_used_agent_launch_raw().expect("read raw"),
            Some(payload.to_string())
        );
    }
}
