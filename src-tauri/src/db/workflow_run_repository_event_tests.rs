use rusqlite::params;

use super::workflow_run_repository_test_fixtures::{
    make_event, new_run, open_db_with_fixtures, sample_node,
};
use super::WorkflowRunRepository;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    WorkflowGateDecision, WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunNodeUpdate,
    WorkflowRunStatus, WorkflowWorkspaceMode,
};

#[test]
fn append_event_and_list_events_support_monotonic_seq_and_after_seq_cursor() {
    let (connection, fx) = open_db_with_fixtures();
    let repo = WorkflowRunRepository::new(&connection);
    let run = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.issue_id,
                WorkflowRunStatus::Running,
                1000,
            ),
            &[],
            &[],
        )
        .expect("run1")
        .run;
    let other_run = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.other_issue_id,
                WorkflowRunStatus::Running,
                1000,
            ),
            &[],
            &[],
        )
        .expect("run2")
        .run;

    let e1 = repo
        .append_event(&make_event(
            run.id,
            &fx,
            Some("nd0"),
            WorkflowRunEventType::NodeStarted,
            1,
            1001,
        ))
        .expect("e1");
    let _other = repo
        .append_event(&make_event(
            other_run.id,
            &fx,
            None,
            WorkflowRunEventType::RunStarted,
            0,
            1001,
        ))
        .expect("other event");
    let e2 = repo
        .append_event(&make_event(
            run.id,
            &fx,
            Some("nd0"),
            WorkflowRunEventType::NodeSucceeded,
            1,
            1002,
        ))
        .expect("e2");
    let e3 = repo
        .append_event(&make_event(
            run.id,
            &fx,
            None,
            WorkflowRunEventType::RunFinished,
            3,
            1003,
        ))
        .expect("e3");
    assert!(e1.seq < e2.seq && e2.seq < e3.seq);

    let after_e1 = repo
        .list_events(run.id, Some(e1.seq), None)
        .expect("after e1");
    assert_eq!(
        after_e1.iter().map(|e| e.seq).collect::<Vec<_>>(),
        vec![e2.seq, e3.seq]
    );
    let limited = repo
        .list_events(run.id, Some(e1.seq), Some(1))
        .expect("limited");
    assert_eq!(
        limited.iter().map(|e| e.seq).collect::<Vec<_>>(),
        vec![e2.seq]
    );
    assert!(repo
        .list_events(run.id, None, Some(0))
        .expect("zero limit")
        .is_empty());
}

#[test]
fn find_active_runs_for_recovery_and_find_run_by_node_session_id() {
    let (connection, fx) = open_db_with_fixtures();
    let repo = WorkflowRunRepository::new(&connection);

    let mut node_a = sample_node("nd0", 0, WorkflowNodeType::Agent);
    node_a.session_id = Some(fx.session_id);
    let mut node_b = sample_node("nd0", 0, WorkflowNodeType::Interactive);
    node_b.session_id = Some(fx.other_session_id);

    let active_running = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.issue_id,
                WorkflowRunStatus::Running,
                3000,
            ),
            &[node_a],
            &[],
        )
        .expect("running")
        .run;
    let active_waiting = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.other_issue_id,
                WorkflowRunStatus::WaitingApproval,
                2000,
            ),
            &[node_b],
            &[],
        )
        .expect("waiting")
        .run;
    let active_failed = repo
        .create_run(
            new_run(
                &fx,
                fx.other_project_id,
                20,
                WorkflowRunStatus::Failed,
                1000,
            ),
            &[],
            &[],
        )
        .expect("failed")
        .run;
    repo.create_run(
        new_run(
            &fx,
            fx.project_id,
            fx.issue_id,
            WorkflowRunStatus::Completed,
            4000,
        ),
        &[],
        &[],
    )
    .expect("completed");
    repo.create_run(
        new_run(
            &fx,
            fx.project_id,
            fx.issue_id,
            WorkflowRunStatus::Cancelled,
            5000,
        ),
        &[],
        &[],
    )
    .expect("cancelled");

    let recovery = repo.find_active_runs_for_recovery().expect("recovery");
    assert_eq!(
        recovery.iter().map(|d| d.run.id).collect::<Vec<_>>(),
        vec![active_running.id, active_waiting.id, active_failed.id]
    );
    assert_eq!(recovery[0].nodes.len(), 1);

    let found = repo
        .find_run_by_node_session_id(fx.other_session_id)
        .expect("find by session")
        .expect("matched run");
    assert_eq!(found.run.id, active_waiting.id);
    assert_eq!(
        repo.find_run_by_node_session_id(999_999).expect("missing"),
        None
    );

    connection
        .execute("DELETE FROM projects WHERE id = ?1", params![fx.project_id])
        .expect("cleanup");
}

#[test]
fn find_run_by_node_session_id_orders_by_node_updated_at_desc_then_id_desc() {
    let (connection, fx) = open_db_with_fixtures();
    let repo = WorkflowRunRepository::new(&connection);

    let mut earlier_node = sample_node("nd0", 0, WorkflowNodeType::Agent);
    earlier_node.session_id = Some(fx.session_id);
    earlier_node.updated_at = 2000;
    let earlier = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.issue_id,
                WorkflowRunStatus::Running,
                1000,
            ),
            &[earlier_node],
            &[],
        )
        .expect("earlier run");

    let mut later_node = sample_node("nd0", 0, WorkflowNodeType::Agent);
    later_node.session_id = Some(fx.session_id);
    later_node.updated_at = 1000;
    let later = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.other_issue_id,
                WorkflowRunStatus::Running,
                5000,
            ),
            &[later_node],
            &[],
        )
        .expect("later run");

    assert!(earlier.nodes[0].id < later.nodes[0].id);

    let primary_hit = repo
        .find_run_by_node_session_id(fx.session_id)
        .expect("find primary")
        .expect("matched primary");
    assert_eq!(primary_hit.run.id, earlier.run.id);

    repo.update_run_state(
        earlier.run.id,
        WorkflowRunStatus::Running,
        Some("nd0"),
        2,
        None,
        9000,
    )
    .expect("bump earlier run updated_at");
    let earlier_tie = WorkflowRunNodeUpdate::from_node(&earlier.nodes[0], 3000);
    let later_tie = WorkflowRunNodeUpdate::from_node(&later.nodes[0], 3000);
    repo.update_node(&earlier_tie).expect("tie earlier node");
    repo.update_node(&later_tie).expect("tie later node");

    let tie_hit = repo
        .find_run_by_node_session_id(fx.session_id)
        .expect("find tie")
        .expect("matched tie");
    assert_eq!(tie_hit.run.id, later.run.id);
}

#[test]
fn enum_parsers_and_corrupted_json_rows_fail_cleanly() {
    assert_eq!(WorkflowRunStatus::from_db_str("invalid"), None);
    assert_eq!(WorkflowRunNodeStatus::from_db_str("invalid"), None);
    assert_eq!(WorkflowGateDecision::from_db_str("invalid"), None);
    assert_eq!(WorkflowRunEventType::from_db_str("invalid"), None);
    assert_eq!(WorkflowWorkspaceMode::from_db_str("invalid"), None);
    assert!(WorkflowRunStatus::Running.is_active());
    assert!(WorkflowRunStatus::WaitingApproval.is_active());
    assert!(WorkflowRunStatus::Failed.is_active());
    assert!(!WorkflowRunStatus::Completed.is_active());
    assert!(!WorkflowRunStatus::Cancelled.is_active());

    let (connection, fx) = open_db_with_fixtures();
    let repo = WorkflowRunRepository::new(&connection);
    let created = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.issue_id,
                WorkflowRunStatus::Running,
                1000,
            ),
            &[],
            &[],
        )
        .expect("create run");
    connection
        .execute(
            "UPDATE workflow_runs SET snapshot_json = '{not-valid-json' WHERE id = ?1",
            params![created.run.id],
        )
        .expect("corrupt snapshot_json");
    assert!(repo.get_run_detail(created.run.id).is_err());
}
