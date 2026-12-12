use std::path::Path;

use rusqlite::params;

use super::issue_board_stage_settings::{
    get_issue_board_stage_settings_in_data_dir, update_issue_board_stage_settings_in_data_dir,
};
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::types::agent_profile::{AgentScope, AgentType};
use crate::types::agent_session::{AgentSessionStatus, WorkspaceMode, WorktreeOwner};
use crate::types::errors::CommandErrorCode;
use crate::types::issue::{issue_status_to_str, IssueStatus};
use crate::types::issue_board_stage::{
    IssueBoardStageSettingsChangedEvent, IssueBoardStageSettingsRecord,
    UpdateIssueBoardStageSettingsInput, ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
};

pub(super) fn open_migrated_db(data_dir: &Path) -> rusqlite::Connection {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database.connection
}

pub(super) fn insert_project(
    conn: &rusqlite::Connection,
    name: &str,
    removed_at: Option<i64>,
) -> i64 {
    conn.execute(
        "INSERT INTO projects (name, repo_path, created_at, last_opened_at, removed_at)
         VALUES (?1, ?2, 1000, 1000, ?3)",
        params![name, format!("/tmp/{name}"), removed_at],
    )
    .expect("insert project");
    conn.last_insert_rowid()
}

pub(super) fn insert_issue(
    conn: &rusqlite::Connection,
    project_id: i64,
    number: i64,
    title: &str,
    status: IssueStatus,
    del: i64,
) -> i64 {
    conn.execute(
        "INSERT INTO issues (
            project_id, number, title, description, label_ids, status, del,
            created_at, updated_at, status_changed_at
         ) VALUES (?1, ?2, ?3, '', '[]', ?4, ?5, 1000, 1000, 1000)",
        params![project_id, number, title, issue_status_to_str(&status), del],
    )
    .expect("insert issue");
    conn.last_insert_rowid()
}

pub(super) fn insert_project_profile(conn: &rusqlite::Connection, project_id: i64) -> i64 {
    AgentProfileRepository::new(conn)
        .save_profile(
            None,
            "Codex",
            AgentType::Codex,
            "codex",
            &AgentScope::Project,
            Some(project_id),
            "full-auto",
            false,
            "",
            "",
            "json",
            true,
        )
        .expect("save profile")
        .id
}

pub(super) fn attach_session(
    conn: &rusqlite::Connection,
    project_id: i64,
    issue_id: i64,
    profile_id: i64,
    log_path: &Path,
    status: AgentSessionStatus,
) -> i64 {
    std::fs::write(log_path, "{\"type\":\"note\"}\n").expect("write log");
    let tx = conn.unchecked_transaction().expect("tx");
    let session = AgentSessionRepository::insert_in_transaction(
        &tx,
        project_id,
        issue_id,
        profile_id,
        None,
        "/tmp/repo",
        "codex",
        "",
        &WorkspaceMode::CurrentBranch,
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        None,
        None,
        &log_path.to_string_lossy(),
        "json",
        1,
    )
    .expect("insert session");
    if status == AgentSessionStatus::Stopped {
        AgentSessionRepository::mark_terminated_in_transaction(
            &tx,
            session.id,
            AgentSessionStatus::Stopped,
            1500,
        )
        .expect("stop session");
    }
    tx.commit().expect("commit");
    session.id
}

#[test]
fn get_issue_board_stage_settings_defaults_to_all_enabled_and_counts_only_active_issues() {
    let temp = tempfile::tempdir().expect("temp");
    let data_dir = temp.path();
    let conn = open_migrated_db(data_dir);

    let active_a = insert_project(&conn, "alpha", None);
    let active_b = insert_project(&conn, "beta", None);
    let removed_c = insert_project(&conn, "removed", Some(9999));

    insert_issue(&conn, active_a, 1, "a-plan", IssueStatus::Planning, 0);
    insert_issue(&conn, active_a, 2, "a-block", IssueStatus::Blocked, 0);
    insert_issue(&conn, active_a, 3, "a-cancel", IssueStatus::Cancelled, 0);
    insert_issue(&conn, active_a, 4, "a-backlog", IssueStatus::Backlog, 0);
    insert_issue(&conn, active_a, 5, "a-del-plan", IssueStatus::Planning, 1);
    insert_issue(&conn, active_a, 6, "a-del-block", IssueStatus::Blocked, 1);
    insert_issue(
        &conn,
        active_a,
        7,
        "a-del-cancel",
        IssueStatus::Cancelled,
        1,
    );

    insert_issue(&conn, active_b, 1, "b-plan", IssueStatus::Planning, 0);

    insert_issue(&conn, removed_c, 1, "c-plan", IssueStatus::Planning, 0);
    insert_issue(&conn, removed_c, 2, "c-block", IssueStatus::Blocked, 0);
    insert_issue(&conn, removed_c, 3, "c-cancel", IssueStatus::Cancelled, 0);

    let settings = get_issue_board_stage_settings_in_data_dir(data_dir).expect("get settings");
    assert_eq!(
        settings,
        IssueBoardStageSettingsRecord {
            enable_planning_stage: true,
            enable_blocked_stage: true,
            enable_cancelled_stage: true,
            planning_count: 2,
            blocked_count: 1,
            cancelled_count: 1,
        }
    );
}

#[test]
fn update_issue_board_stage_settings_disables_zero_count_stage_without_confirmation() {
    let temp = tempfile::tempdir().expect("temp");
    let data_dir = temp.path();
    let conn = open_migrated_db(data_dir);
    let project_id = insert_project(&conn, "alpha", None);
    let blocked_id = insert_issue(
        &conn,
        project_id,
        1,
        "keep-blocked",
        IssueStatus::Blocked,
        0,
    );

    let updated = update_issue_board_stage_settings_in_data_dir(
        data_dir,
        UpdateIssueBoardStageSettingsInput {
            enable_planning_stage: false,
            enable_blocked_stage: true,
            enable_cancelled_stage: true,
            confirm_migrate_to_backlog: false,
        },
    )
    .expect("disabling empty planning must succeed without confirmation");

    assert!(!updated.enable_planning_stage);
    assert!(updated.enable_blocked_stage);
    assert!(updated.enable_cancelled_stage);
    assert_eq!(updated.planning_count, 0);
    assert_eq!(updated.blocked_count, 1);

    let blocked = IssueRepository::new(&conn)
        .find_by_id(blocked_id)
        .expect("find")
        .expect("exists");
    assert_eq!(blocked.status, IssueStatus::Blocked);
}

#[test]
fn update_issue_board_stage_settings_rejects_unconfirmed_disable_of_nonempty_planning_or_blocked() {
    let temp = tempfile::tempdir().expect("temp");
    let data_dir = temp.path();
    let conn = open_migrated_db(data_dir);
    let project_id = insert_project(&conn, "alpha", None);
    let planning_id = insert_issue(&conn, project_id, 1, "plan-1", IssueStatus::Planning, 0);

    let err = update_issue_board_stage_settings_in_data_dir(
        data_dir,
        UpdateIssueBoardStageSettingsInput {
            enable_planning_stage: false,
            enable_blocked_stage: true,
            enable_cancelled_stage: true,
            confirm_migrate_to_backlog: false,
        },
    )
    .expect_err("non-empty planning without confirmation must fail");
    assert_eq!(err.code, CommandErrorCode::SettingsValidationFailed);
    assert_eq!(
        err.reason.as_deref(),
        Some("stageMigrationConfirmationRequired")
    );

    let after_reject = get_issue_board_stage_settings_in_data_dir(data_dir).expect("re-read");
    assert!(after_reject.enable_planning_stage);
    assert_eq!(after_reject.planning_count, 1);
    assert_eq!(
        IssueRepository::new(&conn)
            .find_by_id(planning_id)
            .expect("find")
            .expect("exists")
            .status,
        IssueStatus::Planning
    );

    // 独立验证 blocked 存量 > 0 且 planning 为 0 的单独拦截分支
    conn.execute(
        "UPDATE issues SET del = 1 WHERE id = ?1",
        params![planning_id],
    )
    .expect("soft delete planning");
    let blocked_id = insert_issue(&conn, project_id, 2, "block-1", IssueStatus::Blocked, 0);

    let blocked_err = update_issue_board_stage_settings_in_data_dir(
        data_dir,
        UpdateIssueBoardStageSettingsInput {
            enable_planning_stage: true,
            enable_blocked_stage: false,
            enable_cancelled_stage: true,
            confirm_migrate_to_backlog: false,
        },
    )
    .expect_err("non-empty blocked without confirmation must fail");
    assert_eq!(blocked_err.code, CommandErrorCode::SettingsValidationFailed);
    assert_eq!(
        blocked_err.reason.as_deref(),
        Some("stageMigrationConfirmationRequired")
    );
    let blocked_err_json = serde_json::to_value(&blocked_err).expect("json");
    assert_eq!(blocked_err_json["details"][0]["blockedCount"], 1);
    assert_eq!(blocked_err_json["details"][0]["planningCount"], 0);
    assert_eq!(
        IssueRepository::new(&conn)
            .find_by_id(blocked_id)
            .expect("find")
            .expect("exists")
            .status,
        IssueStatus::Blocked
    );
}

#[test]
fn update_issue_board_stage_settings_disables_cancelled_without_migration() {
    let temp = tempfile::tempdir().expect("temp");
    let data_dir = temp.path();
    let conn = open_migrated_db(data_dir);
    let project_id = insert_project(&conn, "alpha", None);
    let cancelled_id = insert_issue(
        &conn,
        project_id,
        1,
        "keep-cancelled",
        IssueStatus::Cancelled,
        0,
    );

    let updated = update_issue_board_stage_settings_in_data_dir(
        data_dir,
        UpdateIssueBoardStageSettingsInput {
            enable_planning_stage: true,
            enable_blocked_stage: true,
            enable_cancelled_stage: false,
            confirm_migrate_to_backlog: false,
        },
    )
    .expect("disabling cancelled never requires migration confirmation");

    assert!(!updated.enable_cancelled_stage);
    assert_eq!(updated.cancelled_count, 1);
    assert_eq!(
        IssueRepository::new(&conn)
            .find_by_id(cancelled_id)
            .expect("find")
            .expect("exists")
            .status,
        IssueStatus::Cancelled
    );
}

#[test]
fn issue_board_stage_settings_changed_event_serializes_as_camel_case() {
    assert_eq!(
        ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
        "issue-board-stage-settings-changed"
    );
    let event = IssueBoardStageSettingsChangedEvent {
        settings: IssueBoardStageSettingsRecord {
            enable_planning_stage: false,
            enable_blocked_stage: true,
            enable_cancelled_stage: false,
            planning_count: 0,
            blocked_count: 2,
            cancelled_count: 3,
        },
        migrated_issue_count: 5,
        affected_project_ids: vec![1, 4],
    };
    let json = serde_json::to_value(&event).expect("serialize");
    assert_eq!(
        json,
        serde_json::json!({
            "settings": {
                "enablePlanningStage": false,
                "enableBlockedStage": true,
                "enableCancelledStage": false,
                "planningCount": 0,
                "blockedCount": 2,
                "cancelledCount": 3,
            },
            "migratedIssueCount": 5,
            "affectedProjectIds": [1, 4],
        })
    );
}
