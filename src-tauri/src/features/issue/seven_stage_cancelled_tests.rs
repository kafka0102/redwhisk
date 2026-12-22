use rusqlite::params;

use super::session_runtime_cleanup::shutdown_issue_session_after_status_change;
use super::seven_stage_transition_tests::{
    attach_session, create_backlog_issue, issue_service, setup_project_db,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::app_preferences_repository::{
    AppPreferencesRepository, ENABLE_CANCELLED_STAGE_PREFERENCE_KEY,
};
use crate::db::issue_repository::IssueRepository;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_session::AgentSessionStatus;
use crate::types::errors::CommandErrorCode;
use crate::types::issue::{AdvanceIssueStatusInput, IssueStatus};
use crate::types::issue_completion::CompleteIssueFlowInput;
use crate::types::project_terminal::CreateTemporaryProjectTerminalInput;

#[test]
fn cancelled_transition_closes_running_and_stopped_sessions_and_guards_reopen_and_completion() {
    let temp = tempfile::tempdir().expect("temp");
    let (conn, project_id, profile_id) = setup_project_db(temp.path());
    let svc = issue_service(&conn);

    let i1 = create_backlog_issue(&svc, project_id, "Cancel running");
    svc.advance_issue_status(AdvanceIssueStatusInput {
        project_id,
        issue_id: i1.id,
        target_status: IssueStatus::Running,
        skip_remote_close: false,
    })
    .expect("running");
    let log1 = temp.path().join("data").join("cancel1.jsonl");
    let s1 = attach_session(&conn, project_id, i1.id, profile_id, &log1);
    let prev1 = IssueRepository::new(&conn)
        .find_by_id(i1.id)
        .unwrap()
        .unwrap();
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let terminals = ProjectTerminalRegistry::new();
    let term = ProjectTerminalService::create_temporary_terminal_for_agent_session_in_data_dir(
        temp.path().join("data"),
        CreateTemporaryProjectTerminalInput {
            project_id,
            agent_session_id: s1,
        },
        &terminals,
        &pty,
    )
    .expect("term");

    let cancelled1 = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: i1.id,
            target_status: IssueStatus::Cancelled,
            skip_remote_close: false,
        })
        .expect("running -> cancelled");
    assert_eq!(cancelled1.status, IssueStatus::Cancelled);
    assert_eq!(
        cancelled1.linked_session_status,
        Some(AgentSessionStatus::Closed)
    );
    assert!(log1.is_file(), "cancelled keeps session log");
    assert_eq!(
        shutdown_issue_session_after_status_change(
            &pty,
            &registry,
            &terminals,
            Some(&prev1),
            &cancelled1
        ),
        Some((s1, "session_closed"))
    );
    assert!(!pty.contains(term.session_id));

    let i2 = create_backlog_issue(&svc, project_id, "Cancel blocked");
    svc.advance_issue_status(AdvanceIssueStatusInput {
        project_id,
        issue_id: i2.id,
        target_status: IssueStatus::Running,
        skip_remote_close: false,
    })
    .expect("running");
    let log2 = temp.path().join("data").join("cancel2.jsonl");
    let s2 = attach_session(&conn, project_id, i2.id, profile_id, &log2);
    svc.advance_issue_status(AdvanceIssueStatusInput {
        project_id,
        issue_id: i2.id,
        target_status: IssueStatus::Blocked,
        skip_remote_close: false,
    })
    .expect("blocked");
    let cancelled2 = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: i2.id,
            target_status: IssueStatus::Cancelled,
            skip_remote_close: false,
        })
        .expect("blocked -> cancelled");
    assert_eq!(cancelled2.status, IssueStatus::Cancelled);
    assert_eq!(
        cancelled2.linked_session_status,
        Some(AgentSessionStatus::Closed)
    );
    let reason2: String = conn
        .query_row(
            "SELECT payload_json FROM session_events WHERE session_id = ?1 AND event_type = 'session_closed'",
            params![s2],
            |r| r.get(0),
        )
        .expect("session closed event");
    assert!(reason2.contains("status_menu_cancelled"));

    let flow_err = svc
        .complete_issue_flow(
            CompleteIssueFlowInput {
                project_id,
                issue_id: cancelled1.id,
                dirty_decision: None,
                ignore_dirty: None,
                branch_name: None,
                actual_path: None,
                continue_after_commit: None,
                worktree_cleanup_decision: None,
                closeout_action: None,
                closeout_base: None,
                closeout_draft: None,
                remote_close_decision: None,
            },
            temp.path().join("data"),
            &pty,
            &registry,
        )
        .expect_err("complete flow must reject cancelled");
    assert_eq!(flow_err.code, CommandErrorCode::IssueValidationFailed);
    assert_eq!(flow_err.reason.as_deref(), Some("alreadyCancelled"));

    for forbidden in [
        IssueStatus::Running,
        IssueStatus::Review,
        IssueStatus::Blocked,
        IssueStatus::Completed,
    ] {
        let err = svc
            .advance_issue_status(AdvanceIssueStatusInput {
                project_id,
                issue_id: cancelled1.id,
                target_status: forbidden,
                skip_remote_close: false,
            })
            .expect_err("cancelled cannot move directly");
        assert_eq!(
            err.reason.as_deref(),
            Some("cancelledCanOnlyReturnToBacklog")
        );
    }

    let replanned = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: cancelled1.id,
            target_status: IssueStatus::Planning,
            skip_remote_close: false,
        })
        .expect("cancelled -> planning");
    assert_eq!(replanned.status, IssueStatus::Planning);
    assert_eq!(replanned.linked_session_id, None);

    let backlogged = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: cancelled2.id,
            target_status: IssueStatus::Backlog,
            skip_remote_close: false,
        })
        .expect("cancelled -> backlog");
    assert_eq!(backlogged.status, IssueStatus::Backlog);
    assert_eq!(backlogged.linked_session_id, None);

    AppPreferencesRepository::new(&conn)
        .set(ENABLE_CANCELLED_STAGE_PREFERENCE_KEY, "false")
        .expect("disable cancelled");
    let err = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: backlogged.id,
            target_status: IssueStatus::Cancelled,
            skip_remote_close: false,
        })
        .expect_err("disabled cancelled must reject");
    assert_eq!(err.reason.as_deref(), Some("stageDisabled"));
}
