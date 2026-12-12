use rusqlite::params;

use super::issue_board_stage_settings::{
    build_issue_board_stage_settings_changed_event,
    update_issue_board_stage_settings_with_outcome_in_data_dir,
};
use super::issue_board_stage_settings_tests::{
    attach_session, insert_issue, insert_project, insert_project_profile, open_migrated_db,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::issue_repository::IssueRepository;
use crate::features::issue::shutdown_runtime_session;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_session::AgentSessionStatus;
use crate::types::issue::IssueStatus;
use crate::types::issue_board_stage::{
    IssueBoardStageSettingsRecord, UpdateIssueBoardStageSettingsInput,
};
use crate::types::project_terminal::CreateTemporaryProjectTerminalInput;

#[test]
fn update_issue_board_stage_settings_migrates_planning_and_blocked_and_cleans_sessions() {
    let temp = tempfile::tempdir().expect("temp");
    let data_dir = temp.path();
    let conn = open_migrated_db(data_dir);

    let project_a = insert_project(&conn, "alpha", None);
    let project_b = insert_project(&conn, "beta", None);
    let removed_c = insert_project(&conn, "removed", Some(5000));
    let profile_a = insert_project_profile(&conn, project_a);

    let issue_plan_a = insert_issue(&conn, project_a, 1, "plan-a", IssueStatus::Planning, 0);
    let issue_blocked_stopped = insert_issue(
        &conn,
        project_a,
        2,
        "blocked-stopped",
        IssueStatus::Blocked,
        0,
    );
    let issue_blocked_running = insert_issue(
        &conn,
        project_a,
        3,
        "blocked-running",
        IssueStatus::Blocked,
        0,
    );
    let issue_cancelled = insert_issue(
        &conn,
        project_a,
        4,
        "cancelled-a",
        IssueStatus::Cancelled,
        0,
    );
    let issue_deleted_plan = insert_issue(
        &conn,
        project_a,
        5,
        "deleted-plan",
        IssueStatus::Planning,
        1,
    );
    let issue_plan_b = insert_issue(&conn, project_b, 1, "plan-b", IssueStatus::Planning, 0);
    let issue_removed_plan = insert_issue(
        &conn,
        removed_c,
        1,
        "removed-plan",
        IssueStatus::Planning,
        0,
    );

    let stopped_log = data_dir.join("blocked-stopped.jsonl");
    let running_log = data_dir.join("blocked-running.jsonl");
    let stopped_session_id = attach_session(
        &conn,
        project_a,
        issue_blocked_stopped,
        profile_a,
        &stopped_log,
        AgentSessionStatus::Stopped,
    );
    let running_session_id = attach_session(
        &conn,
        project_a,
        issue_blocked_running,
        profile_a,
        &running_log,
        AgentSessionStatus::Running,
    );

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let terminals = ProjectTerminalRegistry::new();
    let temp_term =
        ProjectTerminalService::create_temporary_terminal_for_agent_session_in_data_dir(
            data_dir,
            CreateTemporaryProjectTerminalInput {
                project_id: project_a,
                agent_session_id: running_session_id,
            },
            &terminals,
            &pty,
        )
        .expect("create temp terminal");

    let outcome = update_issue_board_stage_settings_with_outcome_in_data_dir(
        data_dir,
        UpdateIssueBoardStageSettingsInput {
            enable_planning_stage: false,
            enable_blocked_stage: false,
            enable_cancelled_stage: true,
            confirm_migrate_to_backlog: true,
        },
    )
    .expect("confirmed migration succeeds");

    assert_eq!(
        outcome.settings,
        IssueBoardStageSettingsRecord {
            enable_planning_stage: false,
            enable_blocked_stage: false,
            enable_cancelled_stage: true,
            planning_count: 0,
            blocked_count: 0,
            cancelled_count: 1,
        }
    );
    assert_eq!(outcome.migrated_issue_count, 4);
    assert_eq!(outcome.affected_project_ids, vec![project_a, project_b]);
    assert_eq!(outcome.cleaned_sessions.len(), 2);

    for session in &outcome.cleaned_sessions {
        shutdown_runtime_session(&pty, &registry, &terminals, session.session_id);
    }
    assert!(!pty.contains(temp_term.session_id));

    for (issue_id, expected_from, expected_session) in [
        (issue_plan_a, "planning", None),
        (issue_blocked_stopped, "blocked", Some(stopped_session_id)),
        (issue_blocked_running, "blocked", Some(running_session_id)),
        (issue_plan_b, "planning", None),
    ] {
        let migrated = IssueRepository::new(&conn)
            .find_by_id(issue_id)
            .expect("find")
            .expect("exists");
        assert_eq!(migrated.status, IssueStatus::Backlog);
        assert!(migrated.updated_at > 1000);
        assert!(migrated.status_changed_at > 1000);
        assert_eq!(migrated.linked_session_id, None);

        let payload_str: String = conn
            .query_row(
                "SELECT payload_json FROM issue_actions
                 WHERE issue_id = ?1 AND action_type = 'issue_status_changed'
                 ORDER BY id DESC LIMIT 1",
                params![issue_id],
                |row| row.get(0),
            )
            .expect("issue action");
        let payload: serde_json::Value = serde_json::from_str(&payload_str).expect("json");
        assert_eq!(payload["fromStatus"], expected_from);
        assert_eq!(payload["toStatus"], "backlog");
        assert_eq!(payload["reason"], "stage_disabled_migration");
        assert_eq!(
            payload["linkedSessionId"],
            expected_session.map_or(serde_json::Value::Null, |id| serde_json::json!(id))
        );
    }

    assert!(!stopped_log.exists(), "stopped session log must be cleaned");
    assert!(!running_log.exists(), "running session log must be cleaned");
    let stopped_del: i64 = conn
        .query_row(
            "SELECT del FROM agent_sessions WHERE id = ?1",
            params![stopped_session_id],
            |row| row.get(0),
        )
        .expect("stopped del");
    assert_eq!(stopped_del, 1);

    let (running_status, running_del): (String, i64) = conn
        .query_row(
            "SELECT status, del FROM agent_sessions WHERE id = ?1",
            params![running_session_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("running session");
    assert_eq!(running_status, "closed");
    assert_eq!(running_del, 1);

    let closed_event_payload: String = conn
        .query_row(
            "SELECT payload_json FROM session_events
             WHERE session_id = ?1 AND event_type = 'session_closed'",
            params![running_session_id],
            |row| row.get(0),
        )
        .expect("session closed event");
    let closed_event_json: serde_json::Value =
        serde_json::from_str(&closed_event_payload).expect("json");
    assert_eq!(closed_event_json["reason"], "stage_disabled_migration");

    // 保留 cancelled、已软删与已移除项目中的记录
    assert_eq!(
        IssueRepository::new(&conn)
            .find_by_id(issue_cancelled)
            .expect("find")
            .expect("exists")
            .status,
        IssueStatus::Cancelled
    );
    let deleted_status: String = conn
        .query_row(
            "SELECT status FROM issues WHERE id = ?1",
            params![issue_deleted_plan],
            |row| row.get(0),
        )
        .expect("deleted plan");
    assert_eq!(deleted_status, "planning");
    let removed_status: String = conn
        .query_row(
            "SELECT status FROM issues WHERE id = ?1",
            params![issue_removed_plan],
            |row| row.get(0),
        )
        .expect("removed plan");
    assert_eq!(removed_status, "planning");

    let event = build_issue_board_stage_settings_changed_event(&outcome);
    assert_eq!(event.migrated_issue_count, 4);
    assert_eq!(event.affected_project_ids, vec![project_a, project_b]);
}

#[test]
fn update_issue_board_stage_settings_migrates_only_disabled_stage_when_other_stays_enabled() {
    let temp = tempfile::tempdir().expect("temp");
    let data_dir = temp.path();
    let conn = open_migrated_db(data_dir);
    let project_id = insert_project(&conn, "alpha", None);

    let plan_id = insert_issue(&conn, project_id, 1, "plan-1", IssueStatus::Planning, 0);
    let blocked_id = insert_issue(&conn, project_id, 2, "block-1", IssueStatus::Blocked, 0);

    let outcome = update_issue_board_stage_settings_with_outcome_in_data_dir(
        data_dir,
        UpdateIssueBoardStageSettingsInput {
            enable_planning_stage: false,
            enable_blocked_stage: true,
            enable_cancelled_stage: true,
            confirm_migrate_to_backlog: true,
        },
    )
    .expect("disable planning only");

    assert_eq!(outcome.migrated_issue_count, 1);
    assert_eq!(outcome.settings.planning_count, 0);
    assert_eq!(outcome.settings.blocked_count, 1);
    assert_eq!(
        IssueRepository::new(&conn)
            .find_by_id(plan_id)
            .expect("find")
            .expect("exists")
            .status,
        IssueStatus::Backlog
    );
    assert_eq!(
        IssueRepository::new(&conn)
            .find_by_id(blocked_id)
            .expect("find")
            .expect("exists")
            .status,
        IssueStatus::Blocked
    );
}
