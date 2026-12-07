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
    ]
}
