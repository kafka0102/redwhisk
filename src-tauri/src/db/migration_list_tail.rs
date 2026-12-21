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
pub(super) const ISSUES_SEVEN_STAGE_STATUS_MIGRATION_VERSION: &str =
    "0073_issues_seven_stage_status";
const ISSUES_SEVEN_STAGE_STATUS_MIGRATION_SQL: &str =
    include_str!("../../migrations/0073_issues_seven_stage_status.sql");
pub(super) const MULTI_SESSION_AND_WORKTREE_REFCOUNT_MIGRATION_VERSION: &str =
    "0074_multi_session_and_worktree_refcount";
const MULTI_SESSION_AND_WORKTREE_REFCOUNT_MIGRATION_SQL: &str =
    include_str!("../../migrations/0074_multi_session_and_worktree_refcount.sql");
pub(super) const DUAL_TRACK_SKILLS_AND_RECEIPTS_MIGRATION_VERSION: &str =
    "0075_dual_track_skills_and_delivery_receipts";
const DUAL_TRACK_SKILLS_AND_RECEIPTS_MIGRATION_SQL: &str =
    include_str!("../../migrations/0075_dual_track_skills_and_delivery_receipts.sql");
pub(super) const AGENT_TEAMS_WORKFLOWS_LABELS_MIGRATION_VERSION: &str =
    "0076_agent_teams_workflows_and_multi_link_labels";
const AGENT_TEAMS_WORKFLOWS_LABELS_MIGRATION_SQL: &str =
    include_str!("../../migrations/0076_agent_teams_workflows_and_multi_link_labels.sql");
pub(super) const WORKFLOW_RUNS_AND_NODES_MIGRATION_VERSION: &str = "0077_workflow_runs_and_nodes";
pub(super) const WORKFLOW_RUNS_AND_NODES_MIGRATION_SQL: &str =
    include_str!("../../migrations/0077_workflow_runs_and_nodes.sql");
pub(super) const WORKFLOW_RUN_EVENTS_USER_STEER_MIGRATION_VERSION: &str =
    "0078_workflow_run_events_user_steer";
pub(super) const WORKFLOW_RUN_EVENTS_USER_STEER_MIGRATION_SQL: &str =
    include_str!("../../migrations/0078_workflow_run_events_user_steer.sql");
pub(super) const UNIFIED_ISSUE_LINKS_SOURCES_OUTBOX_MIGRATION_VERSION: &str =
    "0079_unified_issue_links_sources_and_outbox";
pub(super) const UNIFIED_ISSUE_LINKS_SOURCES_OUTBOX_MIGRATION_SQL: &str =
    include_str!("../../migrations/0079_unified_issue_links_sources_and_outbox.sql");
pub(super) const MULTICA_MULTI_SOURCE_AND_CURSORS_MIGRATION_VERSION: &str =
    "0080_multica_multi_source_and_cursors";
pub(super) const MULTICA_MULTI_SOURCE_AND_CURSORS_MIGRATION_SQL: &str =
    include_str!("../../migrations/0080_multica_multi_source_and_cursors.sql");
pub(super) const SUBWORKFLOW_AND_CHILD_ISSUES_STAGE_MIGRATION_VERSION: &str =
    "0081_subworkflow_and_child_issues_stage";
pub(super) const SUBWORKFLOW_AND_CHILD_ISSUES_STAGE_MIGRATION_SQL: &str =
    include_str!("../../migrations/0081_subworkflow_and_child_issues_stage.sql");
pub(super) const DIRECTIVES_AND_PLAN_REVISIONS_MIGRATION_VERSION: &str =
    "0082_directives_and_plan_revisions";
pub(super) const DIRECTIVES_AND_PLAN_REVISIONS_MIGRATION_SQL: &str =
    include_str!("../../migrations/0082_directives_and_plan_revisions.sql");
pub(super) const RUN_TELEMETRY_EVAL_AND_RETRO_MIGRATION_VERSION: &str =
    "0083_run_telemetry_eval_and_retro";
pub(super) const RUN_TELEMETRY_EVAL_AND_RETRO_MIGRATION_SQL: &str =
    include_str!("../../migrations/0083_run_telemetry_eval_and_retro.sql");
pub(super) const HOT_PATH_QUERY_INDEXES_MIGRATION_VERSION: &str = "0084_hot_path_query_indexes";
pub(super) const HOT_PATH_QUERY_INDEXES_MIGRATION_SQL: &str =
    include_str!("../../migrations/0084_hot_path_query_indexes.sql");
pub(super) const AGENT_SESSIONS_STARTUP_MODEL_DISPLAY_NAME_MIGRATION_VERSION: &str =
    "0085_agent_sessions_startup_model_display_name";
pub(super) const AGENT_SESSIONS_STARTUP_MODEL_DISPLAY_NAME_MIGRATION_SQL: &str =
    include_str!("../../migrations/0085_agent_sessions_startup_model_display_name.sql");
pub(super) const OUTBOX_PENDING_SENDING_INDEX_MIGRATION_VERSION: &str =
    "0086_outbox_pending_sending_index";
pub(super) const OUTBOX_PENDING_SENDING_INDEX_MIGRATION_SQL: &str =
    include_str!("../../migrations/0086_outbox_pending_sending_index.sql");

pub(super) fn should_skip_tail_migration(
    connection: &rusqlite::Connection,
    version: &str,
    table_has_column: fn(&rusqlite::Connection, &str, &str) -> rusqlite::Result<bool>,
) -> rusqlite::Result<bool> {
    if version == super::issue_external_ref_recovery_migration::VERSION
        && !table_has_column(connection, "issue_external_refs", "issue_id")?
    {
        return Ok(true);
    }
    if version == MULTICA_MULTI_SOURCE_AND_CURSORS_MIGRATION_VERSION
        && !table_has_column(connection, "project_issue_sources", "id")?
    {
        return Ok(true);
    }
    if version == HOT_PATH_QUERY_INDEXES_MIGRATION_VERSION
        && !table_has_column(connection, "issues", "status_changed_at")?
    {
        return Ok(true);
    }
    if version == OUTBOX_PENDING_SENDING_INDEX_MIGRATION_VERSION
        && !table_has_column(connection, "issue_sync_outbox", "status")?
    {
        return Ok(true);
    }
    Ok(false)
}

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
        Migration {
            version: ISSUES_SEVEN_STAGE_STATUS_MIGRATION_VERSION,
            sql: ISSUES_SEVEN_STAGE_STATUS_MIGRATION_SQL,
        },
        Migration {
            version: MULTI_SESSION_AND_WORKTREE_REFCOUNT_MIGRATION_VERSION,
            sql: MULTI_SESSION_AND_WORKTREE_REFCOUNT_MIGRATION_SQL,
        },
        Migration {
            version: DUAL_TRACK_SKILLS_AND_RECEIPTS_MIGRATION_VERSION,
            sql: DUAL_TRACK_SKILLS_AND_RECEIPTS_MIGRATION_SQL,
        },
        Migration {
            version: AGENT_TEAMS_WORKFLOWS_LABELS_MIGRATION_VERSION,
            sql: AGENT_TEAMS_WORKFLOWS_LABELS_MIGRATION_SQL,
        },
        Migration {
            version: WORKFLOW_RUNS_AND_NODES_MIGRATION_VERSION,
            sql: WORKFLOW_RUNS_AND_NODES_MIGRATION_SQL,
        },
        Migration {
            version: WORKFLOW_RUN_EVENTS_USER_STEER_MIGRATION_VERSION,
            sql: WORKFLOW_RUN_EVENTS_USER_STEER_MIGRATION_SQL,
        },
        Migration {
            version: UNIFIED_ISSUE_LINKS_SOURCES_OUTBOX_MIGRATION_VERSION,
            sql: UNIFIED_ISSUE_LINKS_SOURCES_OUTBOX_MIGRATION_SQL,
        },
        Migration {
            version: MULTICA_MULTI_SOURCE_AND_CURSORS_MIGRATION_VERSION,
            sql: MULTICA_MULTI_SOURCE_AND_CURSORS_MIGRATION_SQL,
        },
        Migration {
            version: SUBWORKFLOW_AND_CHILD_ISSUES_STAGE_MIGRATION_VERSION,
            sql: SUBWORKFLOW_AND_CHILD_ISSUES_STAGE_MIGRATION_SQL,
        },
        Migration {
            version: DIRECTIVES_AND_PLAN_REVISIONS_MIGRATION_VERSION,
            sql: DIRECTIVES_AND_PLAN_REVISIONS_MIGRATION_SQL,
        },
        Migration {
            version: RUN_TELEMETRY_EVAL_AND_RETRO_MIGRATION_VERSION,
            sql: RUN_TELEMETRY_EVAL_AND_RETRO_MIGRATION_SQL,
        },
        Migration {
            version: HOT_PATH_QUERY_INDEXES_MIGRATION_VERSION,
            sql: HOT_PATH_QUERY_INDEXES_MIGRATION_SQL,
        },
        Migration {
            version: AGENT_SESSIONS_STARTUP_MODEL_DISPLAY_NAME_MIGRATION_VERSION,
            sql: AGENT_SESSIONS_STARTUP_MODEL_DISPLAY_NAME_MIGRATION_SQL,
        },
        Migration {
            version: OUTBOX_PENDING_SENDING_INDEX_MIGRATION_VERSION,
            sql: OUTBOX_PENDING_SENDING_INDEX_MIGRATION_SQL,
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

    #[test]
    fn issues_seven_stage_status_migration_preserves_legacy_rows_and_enforces_seven_stages() {
        let connection = Connection::open_in_memory().expect("open database");
        connection
            .execute_batch("PRAGMA foreign_keys = ON;")
            .expect("enable foreign keys");
        MigrationRunner::runner_skipping(&["0073_issues_seven_stage_status"])
            .run(&connection)
            .expect("run migrations before 0073");

        connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
                [],
            )
            .expect("insert project");
        for (idx, status) in ["backlog", "running", "review", "completed"]
            .iter()
            .enumerate()
        {
            let id = (idx + 10) as i64;
            let number = (idx + 1) as i64;
            connection
                .execute(
                    "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
                     VALUES (?1, 1, ?2, ?3, '', ?4, 1, 1, 0)",
                    params![id, number, format!("Legacy {status}"), status],
                )
                .expect("insert legacy issue");
        }
        connection
            .execute(
                "INSERT INTO issue_actions (issue_id, action_type, payload_json, created_at)
                 VALUES (10, 'issue_created', '{}', 1)",
                [],
            )
            .expect("insert legacy issue action");
        connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope)
                 VALUES (1, 'Codex', 'codex', 'codex', 'global')",
                [],
            )
            .expect("insert agent profile");
        connection
            .execute(
                "INSERT INTO agent_sessions (
                    id, project_id, issue_id, agent_profile_id, status, attention,
                    working_dir, command_snapshot, prompt_snapshot, log_path,
                    last_active_at, started_at, number
                 ) VALUES (100, 1, 11, 1, 'running', 'none', '/tmp/redwhisk', 'codex', '', '/tmp/100.log', 1, 1, 1)",
                [],
            )
            .expect("insert legacy agent session");
        connection
            .execute(
                "INSERT INTO issue_external_refs (
                    issue_id, project_id, provider, host, repo, external_id, external_number,
                    external_url, remote_state, remote_updated_at, synced_at, sync_status
                 ) VALUES (
                    12, 1, 'github', 'github.com', 'acme/redwhisk', 'GH_12', 12,
                    'https://github.com/acme/redwhisk/issues/12', 'open', 10, 10, 'synced'
                 )",
                [],
            )
            .expect("insert legacy external ref");

        let status = MigrationRunner::default()
            .run(&connection)
            .expect("apply 0073 migration");
        assert_eq!(
            status.applied_versions,
            vec!["0073_issues_seven_stage_status".to_string()]
        );

        let legacy_issue_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM issues WHERE del = 0", [], |row| {
                row.get(0)
            })
            .expect("count legacy issues");
        assert_eq!(legacy_issue_count, 4);

        let child_counts: (i64, i64, i64) = (
            connection
                .query_row("SELECT COUNT(*) FROM issue_actions", [], |r| r.get(0))
                .expect("count issue_actions"),
            connection
                .query_row("SELECT COUNT(*) FROM agent_sessions", [], |r| r.get(0))
                .expect("count agent_sessions"),
            connection
                .query_row("SELECT COUNT(*) FROM issue_external_refs", [], |r| r.get(0))
                .expect("count issue_external_refs"),
        );
        assert_eq!(child_counts, (1, 1, 1));

        for (idx, new_status) in ["planning", "blocked", "cancelled"].iter().enumerate() {
            let id = (idx + 20) as i64;
            let number = (idx + 10) as i64;
            connection
                .execute(
                    "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
                     VALUES (?1, 1, ?2, ?3, '', ?4, 2, 2, 0)",
                    params![id, number, format!("Stage {new_status}"), new_status],
                )
                .expect("insert new seven-stage status");
        }

        let invalid_insert = connection.execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (99, 1, 99, 'Invalid stage', '', 'invalid_status', 2, 2, 0)",
            [],
        );
        assert!(
            invalid_insert.is_err(),
            "invalid status must still fail CHECK constraint"
        );
    }
}

#[cfg(test)]
#[path = "migration_0074_tests.rs"]
mod migration_0074_tests;

#[cfg(test)]
#[path = "migration_0075_tests.rs"]
mod migration_0075_tests;

#[cfg(test)]
#[path = "migration_0076_tests.rs"]
mod migration_0076_tests;

#[cfg(test)]
#[path = "migration_0077_tests.rs"]
mod migration_0077_tests;

#[cfg(test)]
#[path = "migration_0078_tests.rs"]
mod migration_0078_tests;

#[cfg(test)]
#[path = "migration_0080_tests.rs"]
mod migration_0080_tests;

#[cfg(test)]
#[path = "migration_0081_tests.rs"]
mod migration_0081_tests;

#[cfg(test)]
#[path = "migration_0082_tests.rs"]
mod migration_0082_tests;

#[cfg(test)]
#[path = "migration_0083_tests.rs"]
mod migration_0083_tests;

#[cfg(test)]
#[path = "migration_0084_tests.rs"]
mod migration_0084_tests;

#[cfg(test)]
#[path = "migration_0085_tests.rs"]
mod migration_0085_tests;

#[cfg(test)]
#[path = "migration_0086_tests.rs"]
mod migration_0086_tests;
