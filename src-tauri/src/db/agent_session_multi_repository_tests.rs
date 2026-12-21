use rusqlite::{params, Connection};

use super::{AgentSessionMultiRepository, IssueSessionWithMetaInsert};
use crate::db::agent_session_standalone_repository::{
    AgentSessionStandaloneRepository, StandaloneSessionInsert,
};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_session::{
    AgentSessionStatus, SessionTitleSource, WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_multi::AgentSessionKind;

fn setup_db() -> Connection {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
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
             VALUES (10, 1, 1, 'Issue 10', '', 'running', 1, 1, 0)",
            [],
        )
        .expect("insert issue");
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope)
             VALUES (1, 'Codex', 'codex', 'codex', 'global')",
            [],
        )
        .expect("insert profile");
    connection
}

fn insert_meta<'a>(
    session_kind: AgentSessionKind,
    parent_session_id: Option<i64>,
    workflow_run_node_id: Option<&'a str>,
    started_at: i64,
) -> IssueSessionWithMetaInsert<'a> {
    IssueSessionWithMetaInsert {
        project_id: 1,
        issue_id: 10,
        agent_profile_id: 1,
        workflow_skill_name: None,
        working_dir: "/tmp/redwhisk",
        command_snapshot: "codex",
        prompt_snapshot: "prompt",
        workspace_mode: &WorkspaceMode::Worktree,
        target_branch: Some("main"),
        workspace_branch: Some("rw/issue-10"),
        workspace_path: Some("/tmp/wt/issue-10"),
        origin_branch: Some("main"),
        worktree_owner: WorktreeOwner::Redwhisk,
        worktree_root_path: Some("/tmp/wt"),
        worktree_setup_command: None,
        log_path: "/tmp/s.log",
        display_mode: "json",
        started_at,
        session_kind,
        parent_session_id,
        workflow_run_node_id,
    }
}

#[test]
fn insert_list_find_workflow_node_and_count_siblings_work_for_multi_session() {
    let mut conn = setup_db();
    let tx = conn.transaction().expect("begin tx");

    let parent = AgentSessionMultiRepository::insert_issue_session_with_meta_in_transaction(
        &tx,
        insert_meta(AgentSessionKind::WorkflowNode, None, Some("node-plan"), 100),
    )
    .expect("insert parent workflow_node");
    assert_eq!(parent.session_kind, AgentSessionKind::WorkflowNode);
    assert_eq!(parent.parent_session_id, None);
    assert_eq!(parent.workflow_run_node_id.as_deref(), Some("node-plan"));

    let sub = AgentSessionMultiRepository::insert_issue_session_with_meta_in_transaction(
        &tx,
        insert_meta(AgentSessionKind::Subagent, Some(parent.id), None, 200),
    )
    .expect("insert subagent");
    assert_eq!(sub.session_kind, AgentSessionKind::Subagent);
    assert_eq!(sub.parent_session_id, Some(parent.id));
    assert_eq!(sub.workflow_run_node_id, None);

    let in_tx_list =
        AgentSessionMultiRepository::list_non_deleted_by_issue_id_in_transaction(&tx, 10)
            .expect("list in tx");
    assert_eq!(
        in_tx_list.iter().map(|s| s.id).collect::<Vec<_>>(),
        vec![parent.id, sub.id],
        "non-subagent must sort before subagent even when subagent started later"
    );
    tx.commit().expect("commit");

    let repo = AgentSessionMultiRepository::new(&conn);
    assert_eq!(repo.count_non_deleted_by_issue_id(10).unwrap(), 2);
    assert_eq!(
        repo.count_sibling_non_deleted_by_issue_id(10, parent.id)
            .unwrap(),
        1
    );
    assert_eq!(
        repo.find_active_by_workflow_run_node_id(10, "node-plan")
            .unwrap()
            .map(|s| s.id),
        Some(parent.id)
    );

    // Closed workflow_node must no longer block find_active_by_workflow_run_node_id
    conn.execute(
        "UPDATE agent_sessions SET status = 'closed' WHERE id = ?1",
        params![parent.id],
    )
    .expect("close parent");
    assert!(repo
        .find_active_by_workflow_run_node_id(10, "node-plan")
        .unwrap()
        .is_none());

    // Soft-deleted session must be excluded from counts and lists
    conn.execute(
        "UPDATE agent_sessions SET del = 1 WHERE id = ?1",
        params![sub.id],
    )
    .expect("soft delete subagent");
    assert_eq!(repo.count_non_deleted_by_issue_id(10).unwrap(), 1);
    assert_eq!(
        repo.count_sibling_non_deleted_by_issue_id(10, parent.id)
            .unwrap(),
        0
    );
    assert_eq!(
        repo.list_non_deleted_by_issue_id(10)
            .unwrap()
            .into_iter()
            .map(|s| s.id)
            .collect::<Vec<_>>(),
        vec![parent.id]
    );
}

#[test]
fn standalone_insert_v2_persists_standalone_session_kind() {
    let mut conn = setup_db();
    let tx = conn.transaction().expect("begin tx");
    let record = AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
        &tx,
        StandaloneSessionInsert {
            project_id: 1,
            title: Some("Standalone"),
            title_source: SessionTitleSource::User,
            agent_profile_id: 1,
            working_dir: "/tmp/redwhisk",
            command_snapshot: "codex",
            prompt_snapshot: "hi",
            workspace_mode: &WorkspaceMode::CurrentBranch,
            target_branch: None,
            workspace_branch: None,
            workspace_path: None,
            origin_branch: None,
            worktree_owner: WorktreeOwner::External,
            worktree_root_path: None,
            worktree_setup_command: None,
            log_path: "/tmp/standalone.log",
            display_mode: "json",
            startup_model: None,
            startup_model_display_name: None,
            started_at: 500,
        },
    )
    .expect("insert standalone v2");
    tx.commit().expect("commit");

    assert_eq!(record.session_kind, AgentSessionKind::Standalone);
    assert_eq!(record.status, AgentSessionStatus::Running);
    assert_eq!(record.parent_session_id, None);
    assert_eq!(record.workflow_run_node_id, None);
}

#[test]
fn find_active_by_workflow_run_node_id_excludes_soft_deleted_running_session() {
    let mut conn = setup_db();
    let tx = conn.transaction().expect("begin tx");
    let running_node = AgentSessionMultiRepository::insert_issue_session_with_meta_in_transaction(
        &tx,
        insert_meta(AgentSessionKind::WorkflowNode, None, Some("node-plan"), 100),
    )
    .expect("insert running workflow_node");
    assert_eq!(running_node.status, AgentSessionStatus::Running);
    tx.commit().expect("commit");

    let repo = AgentSessionMultiRepository::new(&conn);
    assert_eq!(
        repo.find_active_by_workflow_run_node_id(10, "node-plan")
            .unwrap()
            .map(|s| s.id),
        Some(running_node.id)
    );

    // Keep status = 'running' (not closed) while soft-deleting (del = 1)
    conn.execute(
        "UPDATE agent_sessions SET del = 1 WHERE id = ?1",
        params![running_node.id],
    )
    .expect("soft delete running workflow_node session");

    assert!(
        repo.find_active_by_workflow_run_node_id(10, "node-plan")
            .unwrap()
            .is_none(),
        "soft-deleted running session must not be returned as active workflow node"
    );
}
