use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Transaction};

pub const LAST_USED_AGENT_LAUNCH_PREFERENCE_KEY: &str = "last_used_agent_launch";
pub const ENABLE_PLANNING_STAGE_PREFERENCE_KEY: &str = "enable_planning_stage";
pub const ENABLE_BLOCKED_STAGE_PREFERENCE_KEY: &str = "enable_blocked_stage";
pub const ENABLE_CANCELLED_STAGE_PREFERENCE_KEY: &str = "enable_cancelled_stage";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IssueBoardStageFlags {
    pub enable_planning_stage: bool,
    pub enable_blocked_stage: bool,
    pub enable_cancelled_stage: bool,
}

impl Default for IssueBoardStageFlags {
    fn default() -> Self {
        Self {
            enable_planning_stage: true,
            enable_blocked_stage: true,
            enable_cancelled_stage: true,
        }
    }
}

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
        set_preference_on_connection(self.connection, key, value)
    }

    pub fn set_issue_board_stage_flags_in_transaction(
        transaction: &Transaction<'_>,
        flags: IssueBoardStageFlags,
    ) -> rusqlite::Result<()> {
        for (key, enabled) in [
            (
                ENABLE_PLANNING_STAGE_PREFERENCE_KEY,
                flags.enable_planning_stage,
            ),
            (
                ENABLE_BLOCKED_STAGE_PREFERENCE_KEY,
                flags.enable_blocked_stage,
            ),
            (
                ENABLE_CANCELLED_STAGE_PREFERENCE_KEY,
                flags.enable_cancelled_stage,
            ),
        ] {
            set_preference_on_connection(transaction, key, if enabled { "true" } else { "false" })?;
        }
        Ok(())
    }

    pub fn get_last_used_agent_launch_raw(&self) -> rusqlite::Result<Option<String>> {
        self.get(LAST_USED_AGENT_LAUNCH_PREFERENCE_KEY)
    }

    pub fn set_last_used_agent_launch_raw(&self, value: &str) -> rusqlite::Result<()> {
        self.set(LAST_USED_AGENT_LAUNCH_PREFERENCE_KEY, value)
    }

    pub fn get_issue_board_stage_flags(&self) -> rusqlite::Result<IssueBoardStageFlags> {
        Ok(IssueBoardStageFlags {
            enable_planning_stage: self.get(ENABLE_PLANNING_STAGE_PREFERENCE_KEY)?.as_deref()
                != Some("false"),
            enable_blocked_stage: self.get(ENABLE_BLOCKED_STAGE_PREFERENCE_KEY)?.as_deref()
                != Some("false"),
            enable_cancelled_stage: self.get(ENABLE_CANCELLED_STAGE_PREFERENCE_KEY)?.as_deref()
                != Some("false"),
        })
    }
}

fn set_preference_on_connection(
    connection: &Connection,
    key: &str,
    value: &str,
) -> rusqlite::Result<()> {
    let updated_at = Utc::now().to_rfc3339();
    connection.execute(
        "INSERT INTO app_preferences (key, value, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE
         SET value = excluded.value,
             updated_at = excluded.updated_at",
        params![key, value, updated_at],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;

    use super::{
        AppPreferencesRepository, IssueBoardStageFlags, ENABLE_BLOCKED_STAGE_PREFERENCE_KEY,
        ENABLE_CANCELLED_STAGE_PREFERENCE_KEY, ENABLE_PLANNING_STAGE_PREFERENCE_KEY,
        LAST_USED_AGENT_LAUNCH_PREFERENCE_KEY,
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
        assert_eq!(repo.get_last_used_agent_launch_raw().expect("read"), None);
    }

    #[test]
    fn app_preferences_get_set_and_overwrite_work() {
        let (_dir, conn) = open_migrated_connection();
        let repo = AppPreferencesRepository::new(&conn);
        let preference_key = "custom_preference";

        assert_eq!(repo.get(preference_key).expect("empty"), None);

        repo.set(preference_key, "alpha").expect("insert");
        assert_eq!(
            repo.get(preference_key).expect("read alpha"),
            Some("alpha".to_string())
        );

        repo.set(preference_key, "beta").expect("overwrite");
        assert_eq!(
            repo.get(preference_key).expect("read beta"),
            Some("beta".to_string())
        );

        let updated_at: String = conn
            .query_row(
                "SELECT updated_at FROM app_preferences WHERE key = ?1",
                [preference_key],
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

    #[test]
    fn issue_board_stage_flags_default_to_true_and_only_false_disables() {
        let (_dir, conn) = open_migrated_connection();
        let repo = AppPreferencesRepository::new(&conn);
        assert_eq!(
            repo.get_issue_board_stage_flags().expect("defaults"),
            IssueBoardStageFlags::default()
        );

        repo.set(ENABLE_PLANNING_STAGE_PREFERENCE_KEY, "false")
            .expect("disable planning");
        repo.set(ENABLE_BLOCKED_STAGE_PREFERENCE_KEY, "true")
            .expect("enable blocked");
        repo.set(ENABLE_CANCELLED_STAGE_PREFERENCE_KEY, "unexpected")
            .expect("non-false stays true");
        assert_eq!(
            repo.get_issue_board_stage_flags().expect("flags"),
            IssueBoardStageFlags {
                enable_planning_stage: false,
                enable_blocked_stage: true,
                enable_cancelled_stage: true,
            }
        );
    }

    #[test]
    fn set_issue_board_stage_flags_in_transaction_persists_booleans_and_overwrites() {
        let (_dir, mut conn) = open_migrated_connection();
        {
            let tx = conn.transaction().expect("begin transaction");
            AppPreferencesRepository::set_issue_board_stage_flags_in_transaction(
                &tx,
                IssueBoardStageFlags {
                    enable_planning_stage: false,
                    enable_blocked_stage: false,
                    enable_cancelled_stage: true,
                },
            )
            .expect("write flags in transaction");
            tx.commit().expect("commit");
        }

        let repo = AppPreferencesRepository::new(&conn);
        assert_eq!(
            repo.get_issue_board_stage_flags().expect("read flags"),
            IssueBoardStageFlags {
                enable_planning_stage: false,
                enable_blocked_stage: false,
                enable_cancelled_stage: true,
            }
        );
        assert_eq!(
            repo.get(ENABLE_PLANNING_STAGE_PREFERENCE_KEY)
                .expect("raw planning")
                .as_deref(),
            Some("false")
        );
        assert_eq!(
            repo.get(ENABLE_BLOCKED_STAGE_PREFERENCE_KEY)
                .expect("raw blocked")
                .as_deref(),
            Some("false")
        );
        assert_eq!(
            repo.get(ENABLE_CANCELLED_STAGE_PREFERENCE_KEY)
                .expect("raw cancelled")
                .as_deref(),
            Some("true")
        );
    }
}
