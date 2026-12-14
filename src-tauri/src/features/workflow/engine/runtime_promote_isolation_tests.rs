use rusqlite::params;
use serde_json::json;

use super::runtime_test_fixtures::{
    call_gate_mcp_submit, make_node, run_git, setup_env_with_nodes,
};
use crate::agent::pty_session_manager::PtyExitStatus;
use crate::db::worktree_refcount_repository::{
    RegisterWorktreeLeaseInput, WorktreeRefcountRepository,
};
use crate::features::agent_session::AgentSessionService;
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::types::agent_session::WorktreeOwner;
use crate::types::agent_session_multi::ManagedWorktreeStatus;
use crate::types::errors::CommandErrorCode;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{WorkflowRunNodeStatus, WorkflowRunStatus};

#[test]
fn promote_session_to_workflow_rejects_cross_project_and_conflicting_bound_target() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let svc = env.svc();

    let other_repo = env._root.path().join("other-repo");
    std::fs::create_dir_all(&other_repo).unwrap();
    env.conn
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (2, 'Other', ?1, 1, 1)",
            params![other_repo.to_string_lossy().to_string()],
        )
        .unwrap();
    env.conn
        .execute(
            "INSERT INTO agent_sessions (id, project_id, issue_id, number, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, workspace_mode, session_kind, last_active_at, started_at, del)
             VALUES (301, 2, NULL, 1, 1, 'running', 'none', ?1, 'claude', 'hi', '/tmp/s301.log', 'current_branch', 'standalone', 1, 1, 0)",
            params![env.repo_dir.to_string_lossy().to_string()],
        )
        .unwrap();
    let cross_err = svc
        .promote_session_to_workflow(env.promote_input(301))
        .expect_err("promote must reject session from another project");
    assert_eq!(
        cross_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(cross_err.reason.as_deref(), Some("sessionNotInProject"));

    env.insert_issue(20, "Other issue");
    env.conn
        .execute(
            "INSERT INTO agent_sessions (id, project_id, issue_id, number, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, workspace_mode, session_kind, last_active_at, started_at, del)
             VALUES (302, 1, 10, 2, 1, 'running', 'none', ?1, 'claude', 'hi', '/tmp/s302.log', 'current_branch', 'single_execution', 1, 1, 0)",
            params![env.repo_dir.to_string_lossy().to_string()],
        )
        .unwrap();
    let mut conflict_input = env.promote_input(302);
    conflict_input.target_issue_id = Some(20);
    let target_err = svc
        .promote_session_to_workflow(conflict_input)
        .expect_err("promote must reject conflicting target_issue_id for bound session");
    assert_eq!(
        target_err.reason.as_deref(),
        Some("workflowPromoteTargetInvalid")
    );
}

#[test]
fn promote_session_to_workflow_prevalidates_template_before_creating_local_issue() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let svc = env.svc();
    env.conn
        .execute(
            "INSERT INTO agent_sessions (id, project_id, issue_id, number, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, workspace_mode, session_kind, last_active_at, started_at, del)
             VALUES (303, 1, NULL, 3, 1, 'running', 'none', ?1, 'claude', 'explore', '/tmp/s303.log', 'current_branch', 'standalone', 1, 1, 0)",
            params![env.repo_dir.to_string_lossy().to_string()],
        )
        .unwrap();

    let count_before: i64 = env
        .conn
        .query_row("SELECT COUNT(*) FROM issues", [], |r| r.get(0))
        .unwrap();

    let mut bad_wf = env.promote_input(303);
    bad_wf.workflow_id = Some(999_999);
    bad_wf.new_issue_title = Some("Orphan local issue".to_string());
    let wf_err = svc
        .promote_session_to_workflow(bad_wf)
        .expect_err("invalid workflow_id must fail");
    assert_eq!(wf_err.reason.as_deref(), Some("workflowDefinitionNotFound"));

    let count_after_wf: i64 = env
        .conn
        .query_row("SELECT COUNT(*) FROM issues", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        count_after_wf, count_before,
        "invalid workflow_id must not leave an orphan local issue"
    );

    let mut bad_team = env.promote_input(303);
    bad_team.team_id = Some(999_999);
    bad_team.new_issue_title = Some("Orphan local issue 2".to_string());
    let team_err = svc
        .promote_session_to_workflow(bad_team)
        .expect_err("invalid team_id must fail");
    assert_eq!(team_err.reason.as_deref(), Some("agentTeamNotFound"));

    let count_after_team: i64 = env
        .conn
        .query_row("SELECT COUNT(*) FROM issues", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        count_after_team, count_before,
        "invalid team_id must not leave an orphan local issue"
    );
}

#[test]
fn bind_standalone_worktree_active_session_without_and_with_managed_record_releases_cleanly() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Implement",
            WorkflowNodeType::Agent,
            Some(mid),
        )]
    });
    let svc = env.svc();
    let _server = env.bind_gate_socket();
    let sock_path = workflow_gate_socket_path(&env.data_dir);

    // Case A: Active standalone session (closed_at IS NULL) WITHOUT existing managed_worktrees row
    let wt_a = env._root.path().join("wt-active-no-record");
    run_git(
        &env.repo_dir,
        &[
            "worktree",
            "add",
            "-b",
            "standalone-a",
            &wt_a.to_string_lossy(),
            "main",
        ],
    );
    let wt_a_str = wt_a.to_string_lossy().to_string();
    env.conn
        .execute(
            "INSERT INTO agent_sessions (id, project_id, issue_id, number, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, workspace_mode, target_branch, workspace_branch, workspace_path, worktree_owner, session_kind, last_active_at, started_at, closed_at, del)
             VALUES (401, 1, NULL, 401, 1, 'running', 'none', ?1, 'claude', 'explore', '/tmp/s401.log', 'worktree', 'main', 'standalone-a', ?1, 'redwhisk', 'standalone', 1, 1, NULL, 0)",
            params![wt_a_str],
        )
        .unwrap();

    let mut p_a = env.promote_input(401);
    p_a.new_issue_title = Some("Promote active without record".to_string());
    let run_a = svc
        .promote_session_to_workflow(p_a)
        .expect("promote active standalone without managed row");
    assert_eq!(run_a.run.workspace_path.as_deref(), Some(wt_a_str.as_str()));

    let wt_rec_a = WorktreeRefcountRepository::new(&env.conn)
        .find_by_workspace_path(&wt_a_str)
        .unwrap()
        .expect("managed_worktrees row created");
    assert_eq!(wt_rec_a.issue_id, Some(run_a.run.issue_id));
    assert_eq!(wt_rec_a.status, ManagedWorktreeStatus::Active);
    assert_eq!(wt_rec_a.ref_count, 2);

    assert!(
        call_gate_mcp_submit(
            &sock_path,
            run_a.run.id,
            "n0",
            1,
            json!({ "decision": "pass", "summary": "Done A" }),
        )
        .accepted
    );
    let done_a = svc.get_workflow_run(run_a.run.id).unwrap();
    assert_eq!(done_a.run.status, WorkflowRunStatus::Completed);
    assert_eq!(done_a.nodes[0].status, WorkflowRunNodeStatus::Succeeded);
    let after_node_a = WorktreeRefcountRepository::new(&env.conn)
        .find_by_workspace_path(&wt_a_str)
        .unwrap()
        .unwrap();
    assert_eq!(after_node_a.ref_count, 1);

    AgentSessionService::record_session_termination_in_data_dir(
        &env.data_dir,
        401,
        PtyExitStatus { exit_code: Some(0) },
    )
    .unwrap();
    let released_a = WorktreeRefcountRepository::new(&env.conn)
        .find_by_workspace_path(&wt_a_str)
        .unwrap()
        .unwrap();
    assert_eq!(released_a.ref_count, 0);
    assert_eq!(released_a.status, ManagedWorktreeStatus::Released);

    // Case B: Active standalone session (closed_at IS NULL) WITH existing managed_worktrees row (issue_id IS NULL)
    let wt_b = env._root.path().join("wt-active-with-record");
    run_git(
        &env.repo_dir,
        &[
            "worktree",
            "add",
            "-b",
            "standalone-b",
            &wt_b.to_string_lossy(),
            "main",
        ],
    );
    let wt_b_str = wt_b.to_string_lossy().to_string();
    env.conn
        .execute(
            "INSERT INTO agent_sessions (id, project_id, issue_id, number, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, workspace_mode, target_branch, workspace_branch, workspace_path, worktree_owner, session_kind, last_active_at, started_at, closed_at, del)
             VALUES (602, 1, NULL, 602, 1, 'running', 'none', ?1, 'claude', 'explore', '/tmp/s602.log', 'worktree', 'main', 'standalone-b', ?1, 'redwhisk', 'standalone', 1, 1, NULL, 0)",
            params![wt_b_str],
        )
        .unwrap();
    let existing_b = {
        let tx = env.conn.unchecked_transaction().unwrap();
        let rec = WorktreeRefcountRepository::register_and_acquire_in_transaction(
            &tx,
            RegisterWorktreeLeaseInput {
                project_id: 1,
                issue_id: None,
                workspace_path: &wt_b_str,
                workspace_branch: Some("standalone-b"),
                target_branch: Some("main"),
                worktree_owner: WorktreeOwner::Redwhisk,
                session_id: 602,
                now_ms: 100,
            },
        )
        .unwrap();
        tx.commit().unwrap();
        rec
    };

    let mut p_b = env.promote_input(602);
    p_b.new_issue_title = Some("Promote active with record".to_string());
    let run_b = svc
        .promote_session_to_workflow(p_b)
        .expect("promote active standalone with existing managed row");
    assert_eq!(run_b.run.workspace_path.as_deref(), Some(wt_b_str.as_str()));

    let wt_rec_b = WorktreeRefcountRepository::new(&env.conn)
        .find_by_workspace_path(&wt_b_str)
        .unwrap()
        .unwrap();
    assert_eq!(wt_rec_b.id, existing_b.id);
    assert_eq!(wt_rec_b.issue_id, Some(run_b.run.issue_id));
    assert_eq!(wt_rec_b.status, ManagedWorktreeStatus::Active);
    assert_eq!(wt_rec_b.ref_count, 2);

    assert!(
        call_gate_mcp_submit(
            &sock_path,
            run_b.run.id,
            "n0",
            1,
            json!({ "decision": "pass", "summary": "Done B" }),
        )
        .accepted
    );
    let after_node_b = WorktreeRefcountRepository::new(&env.conn)
        .find_by_workspace_path(&wt_b_str)
        .unwrap()
        .unwrap();
    assert_eq!(after_node_b.ref_count, 1);

    AgentSessionService::record_session_termination_in_data_dir(
        &env.data_dir,
        602,
        PtyExitStatus { exit_code: Some(0) },
    )
    .unwrap();
    let released_b = WorktreeRefcountRepository::new(&env.conn)
        .find_by_workspace_path(&wt_b_str)
        .unwrap()
        .unwrap();
    assert_eq!(released_b.ref_count, 0);
    assert_eq!(released_b.status, ManagedWorktreeStatus::Released);
}
