use rusqlite::{params, Connection};

use super::service::AgentSessionService;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::agent_session::{
    AgentSessionKind, ListIssueAgentSessionsInput, ManagedWorktreeStatus, WorktreeOwner,
};

type SeedRow<'a> = (
    i64,
    Option<i64>,
    &'a str,
    &'a str,
    Option<i64>,
    Option<&'a str>,
    i64,
    i64,
);

fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open db");
    MigrationRunner::default().run(&conn).expect("migrate");
    let base_repo = std::env::temp_dir().to_string_lossy().to_string();
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', ?1, 1, 1), (2, 'Other', ?2, 2, 2)",
        params![
            format!("{base_repo}/redwhisk-p1"),
            format!("{base_repo}/redwhisk-p2")
        ],
    )
    .expect("projects");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
         VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)",
        [],
    )
    .expect("profile");
    conn
}

fn service(conn: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(conn),
        ProjectRepository::new(conn),
        AgentProfileRepository::new(conn),
        AgentSessionRepository::new(conn),
    )
}

fn seed_issue(conn: &Connection, issue_id: i64, project_id: i64, status: &str) {
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (?1, ?2, ?1, ?3, '', ?4, 1, 1, 0)",
        params![issue_id, project_id, format!("Issue {issue_id}"), status],
    )
    .expect("seed issue");
}

fn seed_sessions(conn: &Connection, rows: &[SeedRow<'_>]) {
    let dir = std::env::temp_dir().to_string_lossy().to_string();
    for &(id, issue_id, status, kind, parent_id, node_id, started_at, del) in rows {
        conn.execute(
            "INSERT INTO agent_sessions (
                id, project_id, number, issue_id, title, agent_profile_id, status, attention,
                working_dir, command_snapshot, prompt_snapshot, workspace_mode,
                workspace_path, log_path, session_kind, parent_session_id, workflow_run_node_id,
                list_inserted_at, last_active_at, started_at, closed_at, del
             ) VALUES (
                ?1, 1, ?1, ?2, NULL, 101, ?3, 'none',
                ?4, '', '', 'current_branch',
                NULL, ?5, ?6, ?7, ?8,
                ?9, ?9, ?9, CASE WHEN ?3 = 'closed' THEN ?9 + 10 ELSE NULL END, ?10
             )",
            params![
                id,
                issue_id,
                status,
                dir,
                format!("/tmp/redwhisk-issue-sessions-{id}.jsonl"),
                kind,
                parent_id,
                node_id,
                started_at,
                del,
            ],
        )
        .expect("seed session");
    }
}

fn query_ids(conn: &Connection, include_closed: bool, include_deleted: bool) -> Vec<i64> {
    service(conn)
        .list_issue_agent_sessions(
            None,
            ListIssueAgentSessionsInput {
                project_id: 1,
                issue_id: 10,
                include_closed,
                include_deleted,
            },
        )
        .expect("list_issue_agent_sessions")
        .sessions
        .into_iter()
        .map(|s| s.session_id)
        .collect()
}

#[test]
fn list_issue_agent_sessions_input_defaults_include_closed_true_and_include_deleted_false() {
    let default_input: ListIssueAgentSessionsInput =
        serde_json::from_str(r#"{"projectId": 1, "issueId": 10}"#).expect("deserialize default");
    assert_eq!(default_input.project_id, 1);
    assert_eq!(default_input.issue_id, 10);
    assert!(default_input.include_closed);
    assert!(!default_input.include_deleted);

    let explicit_input: ListIssueAgentSessionsInput = serde_json::from_str(
        r#"{"projectId": 1, "issueId": 10, "includeClosed": false, "includeDeleted": true}"#,
    )
    .expect("deserialize explicit");
    assert!(!explicit_input.include_closed);
    assert!(explicit_input.include_deleted);
}

#[test]
fn list_issue_agent_sessions_orders_primary_first_and_projects_multi_session_fields() {
    let conn = setup_db();
    seed_issue(&conn, 10, 1, "running");
    seed_issue(&conn, 11, 1, "running");

    // 刻意给出反向次级键，锁定主会话排序与同优先级 started_at DESC, id DESC。
    seed_sessions(
        &conn,
        &[
            (50, Some(10), "running", "subagent", Some(15), None, 900, 0),
            (
                40,
                Some(10),
                "closed",
                "workflow_node",
                None,
                Some("node-review"),
                800,
                0,
            ),
            (
                30,
                Some(10),
                "stopped",
                "single_execution",
                None,
                None,
                700,
                0,
            ),
            (
                15,
                Some(10),
                "running",
                "workflow_node",
                None,
                Some("node-build"),
                200,
                0,
            ),
            (
                16,
                Some(10),
                "running",
                "workflow_node",
                None,
                Some("node-test"),
                200,
                0,
            ),
            (
                25,
                Some(10),
                "running",
                "workflow_node",
                None,
                Some("node-plan"),
                100,
                0,
            ),
            (
                99,
                Some(11),
                "running",
                "single_execution",
                None,
                None,
                999,
                0,
            ),
        ],
    );

    let result = service(&conn)
        .list_issue_agent_sessions(
            None,
            ListIssueAgentSessionsInput {
                project_id: 1,
                issue_id: 10,
                include_closed: true,
                include_deleted: false,
            },
        )
        .expect("list_issue_agent_sessions");

    let ids: Vec<i64> = result.sessions.iter().map(|s| s.session_id).collect();
    assert_eq!(ids, vec![16, 15, 25, 30, 40, 50]);

    assert_eq!(
        result.sessions[0].session_kind,
        AgentSessionKind::WorkflowNode
    );
    assert_eq!(result.sessions[0].parent_session_id, None);
    assert_eq!(
        result.sessions[0].workflow_run_node_id.as_deref(),
        Some("node-test")
    );
    assert_eq!(
        result.sessions[3].session_kind,
        AgentSessionKind::SingleExecution
    );
    assert_eq!(result.sessions[5].session_kind, AgentSessionKind::Subagent);
    assert_eq!(result.sessions[5].parent_session_id, Some(15));
    assert_eq!(result.sessions[5].workflow_run_node_id, None);
}

#[test]
fn list_issue_agent_sessions_filters_closed_only_when_include_closed_is_false() {
    let conn = setup_db();
    seed_issue(&conn, 10, 1, "running");
    seed_sessions(
        &conn,
        &[
            (
                1,
                Some(10),
                "running",
                "workflow_node",
                None,
                Some("n1"),
                100,
                0,
            ),
            (
                2,
                Some(10),
                "stopped",
                "workflow_node",
                None,
                Some("n2"),
                200,
                0,
            ),
            (
                3,
                Some(10),
                "closed",
                "workflow_node",
                None,
                Some("n3"),
                300,
                0,
            ),
        ],
    );

    assert_eq!(query_ids(&conn, false, false), vec![1, 2]);
    assert_eq!(query_ids(&conn, true, false), vec![1, 2, 3]);
}

#[test]
fn list_issue_agent_sessions_filters_deleted_only_when_include_deleted_is_false() {
    let conn = setup_db();
    seed_issue(&conn, 10, 1, "running");
    // del = 1 且 status = 'running'：即使 include_closed = false 也必须仅由 include_deleted 控制
    seed_sessions(
        &conn,
        &[
            (
                1,
                Some(10),
                "running",
                "single_execution",
                None,
                None,
                100,
                0,
            ),
            (2, Some(10), "running", "subagent", Some(1), None, 200, 1),
            (
                3,
                Some(10),
                "closed",
                "workflow_node",
                None,
                Some("n1"),
                300,
                1,
            ),
        ],
    );

    assert_eq!(query_ids(&conn, true, false), vec![1]);
    assert_eq!(query_ids(&conn, true, true), vec![1, 3, 2]);
    assert_eq!(query_ids(&conn, false, true), vec![1, 2]);
}

#[test]
fn list_issue_agent_sessions_returns_shared_worktree_info_with_ascending_active_session_ids() {
    let conn = setup_db();
    seed_issue(&conn, 10, 1, "running");
    seed_issue(&conn, 11, 1, "running");
    seed_sessions(
        &conn,
        &[
            (
                10,
                Some(10),
                "running",
                "single_execution",
                None,
                None,
                100,
                0,
            ),
            (20, Some(10), "running", "subagent", Some(10), None, 200, 0),
            (
                30,
                Some(10),
                "stopped",
                "workflow_node",
                None,
                Some("n2"),
                300,
                0,
            ),
        ],
    );

    let no_wt = service(&conn)
        .list_issue_agent_sessions(
            None,
            ListIssueAgentSessionsInput {
                project_id: 1,
                issue_id: 11,
                include_closed: true,
                include_deleted: false,
            },
        )
        .expect("no worktree");
    assert!(no_wt.shared_worktree.is_none());

    conn.execute(
        "INSERT INTO managed_worktrees (
            id, project_id, issue_id, workspace_path, workspace_branch, target_branch,
            worktree_owner, ref_count, status, created_at, updated_at, cleaned_at
         ) VALUES (7, 1, 10, '/tmp/wt-10', 'issue-10', 'main', 'redwhisk', 3, 'active', 100, 500, NULL)",
        [],
    )
    .expect("managed_worktree");
    // 逆序插入租约，锁定 active_session_ids 必须按 session_id ASC 排序。
    conn.execute(
        "INSERT INTO worktree_session_refs (worktree_id, session_id, created_at)
         VALUES (7, 30, 10), (7, 10, 20), (7, 20, 30)",
        [],
    )
    .expect("worktree_session_refs");

    let with_wt = service(&conn)
        .list_issue_agent_sessions(
            None,
            ListIssueAgentSessionsInput {
                project_id: 1,
                issue_id: 10,
                include_closed: true,
                include_deleted: false,
            },
        )
        .expect("with worktree");
    let wt = with_wt.shared_worktree.expect("shared_worktree present");
    assert_eq!(wt.workspace_path, "/tmp/wt-10");
    assert_eq!(wt.workspace_branch, "issue-10");
    assert_eq!(wt.target_branch.as_deref(), Some("main"));
    assert_eq!(wt.worktree_owner, WorktreeOwner::Redwhisk);
    assert_eq!(wt.ref_count, 3);
    assert_eq!(wt.status, ManagedWorktreeStatus::Active);
    assert_eq!(wt.active_session_ids, vec![10, 20, 30]);
}
