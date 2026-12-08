use super::migrations::Migration;

const PROJECT_FORGE_HOST_MIGRATION_VERSION: &str = "0059_project_forge_host";
const PROJECT_FORGE_HOST_MIGRATION_SQL: &str =
    include_str!("../../migrations/0059_project_forge_host.sql");
const PROJECT_ISSUE_SOURCE_SETTINGS_MIGRATION_VERSION: &str = "0060_project_issue_source_settings";
const PROJECT_ISSUE_SOURCE_SETTINGS_MIGRATION_SQL: &str =
    include_str!("../../migrations/0060_project_issue_source_settings.sql");
const ISSUE_EXTERNAL_REFS_MIGRATION_VERSION: &str = "0061_issue_external_refs";
const ISSUE_EXTERNAL_REFS_MIGRATION_SQL: &str =
    include_str!("../../migrations/0061_issue_external_refs.sql");
const CHANGE_REQUESTS_MIGRATION_VERSION: &str = "0065_change_requests";
const CHANGE_REQUESTS_MIGRATION_SQL: &str =
    include_str!("../../migrations/0065_change_requests.sql");
const CHANGE_REQUEST_SYNC_STATUS_MIGRATION_VERSION: &str = "0066_change_request_sync_status";
const CHANGE_REQUEST_SYNC_STATUS_MIGRATION_SQL: &str =
    include_str!("../../migrations/0066_change_request_sync_status.sql");
const PROJECT_ISSUE_DISPLAY_MODE_MIGRATION_VERSION: &str = "0067_project_issue_display_mode";
const PROJECT_ISSUE_DISPLAY_MODE_MIGRATION_SQL: &str =
    include_str!("../../migrations/0067_project_issue_display_mode.sql");
pub(super) const AGENT_PROFILES_ANTIGRAVITY_MIGRATION_VERSION: &str =
    "0068_agent_profiles_antigravity";
const AGENT_PROFILES_ANTIGRAVITY_MIGRATION_SQL: &str =
    include_str!("../../migrations/0068_agent_profiles_antigravity.sql");
const STANDALONE_SESSION_TITLE_SOURCE_MIGRATION_VERSION: &str =
    "0069_standalone_session_title_source";
const STANDALONE_SESSION_TITLE_SOURCE_MIGRATION_SQL: &str =
    include_str!("../../migrations/0069_standalone_session_title_source.sql");
const APP_PREFERENCES_MIGRATION_VERSION: &str = "0070_app_preferences";
const APP_PREFERENCES_MIGRATION_SQL: &str =
    include_str!("../../migrations/0070_app_preferences.sql");
const PROJECT_MANAGEMENT_SETTINGS_MIGRATION_VERSION: &str = "0071_project_management_settings";
const PROJECT_MANAGEMENT_SETTINGS_MIGRATION_SQL: &str =
    include_str!("../../migrations/0071_project_management_settings.sql");
const ISSUE_REMOTE_EVENT_AVATAR_MIGRATION_VERSION: &str = "0072_issue_remote_event_avatar";
const ISSUE_REMOTE_EVENT_AVATAR_MIGRATION_SQL: &str =
    include_str!("../../migrations/0072_issue_remote_event_avatar.sql");

pub(super) fn migrations() -> Vec<Migration> {
    vec![
        Migration {
            version: PROJECT_FORGE_HOST_MIGRATION_VERSION,
            sql: PROJECT_FORGE_HOST_MIGRATION_SQL,
        },
        Migration {
            version: PROJECT_ISSUE_SOURCE_SETTINGS_MIGRATION_VERSION,
            sql: PROJECT_ISSUE_SOURCE_SETTINGS_MIGRATION_SQL,
        },
        Migration {
            version: ISSUE_EXTERNAL_REFS_MIGRATION_VERSION,
            sql: ISSUE_EXTERNAL_REFS_MIGRATION_SQL,
        },
        Migration {
            version: super::issue_remote_comments_migration::VERSION,
            sql: super::issue_remote_comments_migration::SQL,
        },
        Migration {
            version: super::issue_completion_writeback_migration::VERSION,
            sql: super::issue_completion_writeback_migration::SQL,
        },
        Migration {
            version: super::issue_external_ref_recovery_migration::VERSION,
            sql: super::issue_external_ref_recovery_migration::SQL,
        },
        Migration {
            version: CHANGE_REQUESTS_MIGRATION_VERSION,
            sql: CHANGE_REQUESTS_MIGRATION_SQL,
        },
        Migration {
            version: CHANGE_REQUEST_SYNC_STATUS_MIGRATION_VERSION,
            sql: CHANGE_REQUEST_SYNC_STATUS_MIGRATION_SQL,
        },
        Migration {
            version: PROJECT_ISSUE_DISPLAY_MODE_MIGRATION_VERSION,
            sql: PROJECT_ISSUE_DISPLAY_MODE_MIGRATION_SQL,
        },
        Migration {
            version: AGENT_PROFILES_ANTIGRAVITY_MIGRATION_VERSION,
            sql: AGENT_PROFILES_ANTIGRAVITY_MIGRATION_SQL,
        },
        Migration {
            version: STANDALONE_SESSION_TITLE_SOURCE_MIGRATION_VERSION,
            sql: STANDALONE_SESSION_TITLE_SOURCE_MIGRATION_SQL,
        },
        Migration {
            version: APP_PREFERENCES_MIGRATION_VERSION,
            sql: APP_PREFERENCES_MIGRATION_SQL,
        },
        Migration {
            version: PROJECT_MANAGEMENT_SETTINGS_MIGRATION_VERSION,
            sql: PROJECT_MANAGEMENT_SETTINGS_MIGRATION_SQL,
        },
        Migration {
            version: ISSUE_REMOTE_EVENT_AVATAR_MIGRATION_VERSION,
            sql: ISSUE_REMOTE_EVENT_AVATAR_MIGRATION_SQL,
        },
    ]
}

#[cfg(test)]
mod tests {
    use rusqlite::{params, Connection};

    use super::super::migrations::MigrationRunner;
    use super::ISSUE_REMOTE_EVENT_AVATAR_MIGRATION_VERSION;

    #[test]
    fn issue_remote_event_avatar_migration_preserves_legacy_rows_and_adds_nullable_column() {
        let connection = Connection::open_in_memory().expect("open database");
        connection
            .execute_batch("PRAGMA foreign_keys = ON;")
            .expect("enable foreign keys");
        MigrationRunner::runner_skipping(&[ISSUE_REMOTE_EVENT_AVATAR_MIGRATION_VERSION])
            .run(&connection)
            .expect("run 0001..0071 migrations");

        connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
                [],
            )
            .expect("insert project");
        connection
            .execute(
                "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
                 VALUES (10, 1, 1, 'Legacy remote issue', '', 'backlog', 1, 1, 0)",
                [],
            )
            .expect("insert issue");
        connection
            .execute(
                "INSERT INTO issue_remote_events (
                    issue_id, provider, remote_event_id, event_type, actor_login, remote_created_at
                 ) VALUES (10, 'github', 'e-legacy', 'closed', 'octocat', 1000)",
                [],
            )
            .expect("insert legacy remote event");

        let status = MigrationRunner::default()
            .run(&connection)
            .expect("apply 0072 migration");
        assert_eq!(
            status.applied_versions,
            vec![ISSUE_REMOTE_EVENT_AVATAR_MIGRATION_VERSION.to_string()]
        );

        let legacy: (String, Option<String>) = connection
            .query_row(
                "SELECT event_type, actor_avatar_url
                 FROM issue_remote_events
                 WHERE issue_id = 10 AND remote_event_id = 'e-legacy'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read legacy remote event");
        assert_eq!(legacy.0, "closed");
        assert_eq!(legacy.1, None);

        connection
            .execute(
                "INSERT INTO issue_remote_events (
                    issue_id, provider, remote_event_id, event_type, actor_login,
                    actor_avatar_url, remote_created_at
                 ) VALUES (10, 'gitlab', 'e-new', 'system_note', 'lin', ?1, 2000)",
                params!["https://gitlab.example.com/uploads/lin.png"],
            )
            .expect("insert remote event with actor_avatar_url");
        let new_avatar: Option<String> = connection
            .query_row(
                "SELECT actor_avatar_url
                 FROM issue_remote_events
                 WHERE issue_id = 10 AND remote_event_id = 'e-new'",
                [],
                |row| row.get(0),
            )
            .expect("read new remote event avatar");
        assert_eq!(
            new_avatar.as_deref(),
            Some("https://gitlab.example.com/uploads/lin.png")
        );
    }
}
