use rusqlite::params;

use super::run_eval::{
    evaluate_and_persist_run_eval, get_run_eval_by_run_id, maybe_evaluate_terminal_run_eval,
    refresh_terminal_run_evals_for_issue,
};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::app_preferences_repository::{
    AppPreferencesRepository, ENABLE_CANCELLED_STAGE_PREFERENCE_KEY,
};
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::completion::use_case::CompletionFlow;
use crate::features::issue::IssueService;
use crate::features::workflow::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::git::operation_state::GitOperationState;
use crate::git::status::GitSnapshot;
use crate::types::completion_attempt::CompletionAttemptOption;
use crate::types::issue::{AdvanceIssueStatusInput, IssueStatus};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::RunEvalDimensionKey;
use crate::types::workflow_run::WorkflowWorkspaceMode;

fn delivery_outcome_score(eval: &crate::types::workflow_eval::WorkflowRunEvalRecord) -> i64 {
    eval.dimensions
        .iter()
        .find(|d| d.key == RunEvalDimensionKey::DeliveryOutcome)
        .expect("delivery_outcome dimension")
        .score
}

#[test]
fn issue_completion_and_cancellation_auto_refresh_terminal_run_evals() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 5000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', summary = 'done', finished_at = 5000 WHERE run_id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute("UPDATE issues SET status = 'review' WHERE id = 10", [])
        .unwrap();
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let before = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000).unwrap();
    assert_eq!(delivery_outcome_score(&before), 85);

    let sid = env.svc().get_workflow_run(run_id).unwrap().nodes[0]
        .session_id
        .expect("session");
    let issue_svc = IssueService::new(
        IssueRepository::new(&env.conn),
        ProjectRepository::new(&env.conn),
    );
    let issue = IssueRepository::new(&env.conn)
        .find_by_id(10)
        .unwrap()
        .unwrap();
    let session = AgentSessionRepository::new(&env.conn)
        .find_by_id(sid)
        .unwrap()
        .unwrap();
    let snap = GitSnapshot {
        head: "abc".to_string(),
        status_porcelain: String::new(),
        changed_files: vec![],
        operation_state: GitOperationState::None,
        is_clean: true,
    };
    CompletionFlow::new(&issue_svc)
        .complete_issue_flow_transaction(
            &issue,
            &session,
            &snap,
            CompletionAttemptOption::CompleteManual,
            None,
            None,
            false,
            false,
        )
        .expect("complete issue flow transaction");
    let after_complete = get_run_eval_by_run_id(&env.conn, run_id).unwrap().unwrap();
    assert_eq!(delivery_outcome_score(&after_complete), 100);

    // 取消场景：新建 Issue 11 与其 completed Run，transition_to_cancelled 后刷新为 60。
    env.insert_issue(11, "Cancel Me");
    AppPreferencesRepository::new(&env.conn)
        .set(ENABLE_CANCELLED_STAGE_PREFERENCE_KEY, "true")
        .unwrap();
    let run_cancel = env
        .svc()
        .start_workflow_run(env.start_input(11, WorkflowWorkspaceMode::CurrentBranch))
        .unwrap()
        .run
        .id;
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 5000 WHERE id = ?1",
            params![run_cancel],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', summary = 'done' WHERE run_id = ?1",
            params![run_cancel],
        )
        .unwrap();
    env.conn
        .execute("UPDATE issues SET status = 'review' WHERE id = 11", [])
        .unwrap();
    let fresh_cancel = env.svc().get_workflow_run(run_cancel).unwrap();
    assert_eq!(
        delivery_outcome_score(
            &evaluate_and_persist_run_eval(&env.conn, &fresh_cancel, 6_000).unwrap()
        ),
        85
    );
    issue_svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id: 1,
            issue_id: 11,
            target_status: IssueStatus::Cancelled,
            skip_remote_close: false,
        })
        .expect("advance to cancelled");
    let after_cancel = get_run_eval_by_run_id(&env.conn, run_cancel)
        .unwrap()
        .unwrap();
    assert_eq!(delivery_outcome_score(&after_cancel), 60);
}

#[test]
fn stage_transition_completed_without_session_auto_refreshes_terminal_run_eval() {
    let env = setup_env_with_nodes(|_| {
        vec![
            make_node("n0", "Check", WorkflowNodeType::Script, None),
            make_node("n1", "Approve", WorkflowNodeType::Approval, None),
        ]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 5000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', summary = 'done', finished_at = 5000 WHERE run_id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute("UPDATE issues SET status = 'review' WHERE id = 10", [])
        .unwrap();

    let issue_before = IssueRepository::new(&env.conn)
        .find_by_id(10)
        .unwrap()
        .unwrap();
    assert!(issue_before.linked_session_id.is_none());

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let before = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000).unwrap();
    assert_eq!(delivery_outcome_score(&before), 85);

    let issue_svc = IssueService::new(
        IssueRepository::new(&env.conn),
        ProjectRepository::new(&env.conn),
    );
    issue_svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id: 1,
            issue_id: 10,
            target_status: IssueStatus::Completed,
            skip_remote_close: false,
        })
        .expect("advance sessionless issue to completed");

    let after_complete = get_run_eval_by_run_id(&env.conn, run_id).unwrap().unwrap();
    assert_eq!(delivery_outcome_score(&after_complete), 100);
}

#[test]
fn maybe_evaluate_and_refresh_skip_failed_and_evaluate_completed_and_cancelled() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    env.insert_issue(12, "Cancelled Run");
    env.insert_issue(13, "Failed Run");
    let completed_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    let cancelled_id = env
        .svc()
        .start_workflow_run(env.start_input(12, WorkflowWorkspaceMode::CurrentBranch))
        .unwrap()
        .run
        .id;
    let failed_id = env
        .svc()
        .start_workflow_run(env.start_input(13, WorkflowWorkspaceMode::CurrentBranch))
        .unwrap()
        .run
        .id;

    for (rid, status) in [
        (completed_id, "completed"),
        (cancelled_id, "cancelled"),
        (failed_id, "failed"),
    ] {
        env.conn
            .execute(
                "UPDATE workflow_runs SET status = ?1, finished_at = 5000 WHERE id = ?2",
                params![status, rid],
            )
            .unwrap();
        let detail = env.svc().get_workflow_run(rid).unwrap();
        maybe_evaluate_terminal_run_eval(&env.conn, &detail);
    }
    assert!(get_run_eval_by_run_id(&env.conn, completed_id)
        .unwrap()
        .is_some());
    assert!(get_run_eval_by_run_id(&env.conn, cancelled_id)
        .unwrap()
        .is_some());
    assert!(get_run_eval_by_run_id(&env.conn, failed_id)
        .unwrap()
        .is_none());

    env.conn
        .execute("DELETE FROM workflow_run_evals", [])
        .unwrap();
    for issue_id in [10, 12, 13] {
        refresh_terminal_run_evals_for_issue(&env.conn, issue_id, 6_000);
    }
    assert!(get_run_eval_by_run_id(&env.conn, completed_id)
        .unwrap()
        .is_some());
    assert!(get_run_eval_by_run_id(&env.conn, cancelled_id)
        .unwrap()
        .is_some());
    assert!(get_run_eval_by_run_id(&env.conn, failed_id)
        .unwrap()
        .is_none());
}
