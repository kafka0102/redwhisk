use rusqlite::{params, Connection};

use super::WorkflowRepository;
use crate::db::agent_team_repository::{
    AgentTeamRepository, SaveAgentTeamDbInput, SaveAgentTeamDbMember,
};
use crate::db::migrations::MigrationRunner;
use crate::db::project_label_links_repository::ProjectLabelLinksRepository;
use crate::db::project_label_repository::ProjectLabelRepository;
use crate::types::agent_team::ToolPermission;
use crate::types::project_label::ProjectLabelScope;
use crate::types::workflow::{WorkflowNodeConfig, WorkflowNodeType, WorkflowReportMode};

fn open_db() -> Connection {
    let connection = Connection::open_in_memory().expect("open db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("fk on");
    MigrationRunner::default()
        .run(&connection)
        .expect("migrations");
    connection
}

fn sample_node(id: &str, name: &str, member_id: Option<i64>) -> WorkflowNodeConfig {
    WorkflowNodeConfig {
        id: id.to_string(),
        name: name.to_string(),
        node_type: WorkflowNodeType::Agent,
        enabled: true,
        optional: false,
        reject_to_node_id: None,
        max_reworks: 1,
        report_mode: WorkflowReportMode::Card,
        instruction: "执行任务".to_string(),
        team_member_id: member_id,
        model_override: None,
        require_confirm_after: false,
        command: String::new(),
        timeout_sec: 300,
        approval_checklist: String::new(),
        sub_workflow_id: None,
        gate_evidence_mode: crate::types::workflow::WorkflowGateEvidenceMode::Auto,
        pre_submit_check_command: None,
    }
}

#[test]
fn save_duplicate_set_default_and_delete_workflow_cleanup_projects_and_labels() {
    let connection = open_db();
    let team_repo = AgentTeamRepository::new(&connection);
    let default_team = team_repo.find_default_team().expect("q").expect("team");
    let wf_repo = WorkflowRepository::new(&connection);

    let created = wf_repo
        .save_workflow(
            None,
            "自定义流程",
            default_team.id,
            Some("custom"),
            &[sample_node("n1", "开发", Some(default_team.members[1].id))],
        )
        .expect("save workflow");
    assert!(!created.is_default);

    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, default_workflow_id, created_at, last_opened_at)
             VALUES (1, 'DemoProj', '/tmp/demo', ?1, 1, 1)",
            params![created.id],
        )
        .expect("insert project");
    let label = ProjectLabelRepository::new(&connection)
        .save_label(
            None,
            "feat",
            &ProjectLabelScope::Global,
            None,
            "#2563eb",
            None,
        )
        .expect("save label");
    ProjectLabelLinksRepository::new(&connection)
        .replace_label_links(label.id, &[created.id], &[])
        .expect("link label");

    assert_eq!(
        wf_repo.list_bound_project_names(created.id).expect("proj"),
        vec!["DemoProj".to_string()]
    );
    assert_eq!(
        wf_repo.list_bound_label_names(created.id).expect("lbl"),
        vec!["feat".to_string()]
    );

    let dup = wf_repo
        .duplicate_workflow(created.id, "自定义流程 副本")
        .expect("dup")
        .expect("exists");
    assert!(!dup.is_default);
    assert_eq!(dup.nodes.len(), 1);

    assert!(wf_repo
        .set_default_workflow(created.id)
        .expect("set default"));
    assert!(wf_repo.soft_delete_workflow(created.id).expect("delete"));

    let proj_wf: Option<i64> = connection
        .query_row(
            "SELECT default_workflow_id FROM projects WHERE id = 1",
            [],
            |r| r.get(0),
        )
        .expect("query proj");
    assert_eq!(proj_wf, None);
    let label_links = ProjectLabelLinksRepository::new(&connection)
        .get_label_links(label.id)
        .expect("links");
    assert!(label_links.workflow_ids.is_empty());
    assert!(wf_repo.find_default_workflow().expect("q").is_some());
}

#[test]
fn clear_removed_member_and_reassign_team_and_snapshot_work_end_to_end() {
    let connection = open_db();
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, enabled, del)
             VALUES (88, 'Claude', 'claude', 'claude', 'global', NULL, 1, 0)",
            [],
        )
        .expect("profile");
    connection
        .execute(
            "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, source_kind, summary, del, created_at, updated_at)
             VALUES (77, 'tdd', 'global', NULL, '[]', 'local', 'TDD skill', 0, 1, 1)",
            [],
        )
        .expect("skill");

    let team_repo = AgentTeamRepository::new(&connection);
    let team_a = team_repo
        .save_team(&SaveAgentTeamDbInput {
            id: None,
            name: "小队A",
            description: "",
            enable_leader: false,
            leader_member_index: None,
            max_dispatch_rounds: 6,
            members: &[SaveAgentTeamDbMember {
                id: None,
                name: "成员A",
                abbr: "A",
                avatar_color: "#2563eb",
                summary: "",
                agent_profile_id: Some(88),
                default_model: Some("sonnet"),
                tool_permission: ToolPermission::ReadOnly,
                instructions: "do A",
                required_skill_ids: &[77],
                available_skill_ids: &[],
            }],
        })
        .expect("team A");
    let team_b = team_repo.find_default_team().expect("q").expect("team B");

    let wf_repo = WorkflowRepository::new(&connection);
    let member_id = team_a.members[0].id;
    let wf = wf_repo
        .save_workflow(
            None,
            "快照流程",
            team_a.id,
            None,
            &[sample_node("s1", "阶段1", Some(member_id))],
        )
        .expect("save wf");

    let member_refs = wf_repo
        .list_workflow_refs_using_member(team_a.id, member_id)
        .expect("refs");
    assert_eq!(member_refs.len(), 1);
    assert_eq!(member_refs[0].node_id, "s1");

    let snapshot = wf_repo
        .get_execution_snapshot(Some(wf.id))
        .expect("snapshot query")
        .expect("snapshot exists");
    assert_eq!(snapshot.workflow.id, wf.id);
    assert_eq!(snapshot.team.id, team_a.id);
    assert_eq!(snapshot.members.len(), 1);
    assert_eq!(
        snapshot.members[0].agent_profile.as_ref().map(|p| p.id),
        Some(88)
    );
    assert_eq!(snapshot.members[0].required_skills.len(), 1);
    assert_eq!(snapshot.members[0].required_skills[0].name, "tdd");

    assert_eq!(
        wf_repo
            .clear_removed_member_references(team_a.id, &[])
            .expect("clear"),
        1
    );
    let after_clear = wf_repo.find_workflow_by_id(wf.id).expect("q").expect("wf");
    assert_eq!(after_clear.nodes[0].team_member_id, None);

    assert_eq!(
        wf_repo
            .list_workflow_names_using_team(team_a.id)
            .expect("names"),
        vec!["快照流程".to_string()]
    );
    assert_eq!(
        wf_repo
            .reassign_team_workflows(team_a.id, team_b.id)
            .expect("reassign"),
        1
    );
    let reassigned = wf_repo.find_workflow_by_id(wf.id).expect("q").expect("wf");
    assert_eq!(reassigned.default_team_id, team_b.id);
}

#[test]
fn bound_project_queries_exclude_soft_removed_projects() {
    let connection = open_db();
    let default_team = AgentTeamRepository::new(&connection)
        .find_default_team()
        .expect("q")
        .expect("team");
    let wf_repo = WorkflowRepository::new(&connection);
    let wf = wf_repo
        .save_workflow(
            None,
            "项目过滤流程",
            default_team.id,
            None,
            &[sample_node("n1", "开发", None)],
        )
        .expect("save wf");

    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, default_workflow_id, created_at, last_opened_at, removed_at)
             VALUES (1, 'ActiveProj', '/tmp/active', ?1, 1, 1, NULL),
                    (2, 'RemovedProj', '/tmp/removed', ?1, 1, 1, 12345)",
            params![wf.id],
        )
        .expect("insert projects");

    assert_eq!(
        wf_repo.list_bound_project_names(wf.id).expect("bound"),
        vec!["ActiveProj".to_string()]
    );
    let listed = wf_repo.list_workflows().expect("list");
    let found = listed
        .into_iter()
        .find(|item| item.id == wf.id)
        .expect("wf exists");
    assert_eq!(found.bound_project_names, vec!["ActiveProj".to_string()]);
}

#[test]
fn workflow_ref_queries_propagate_corrupted_nodes_json_errors_without_overwriting() {
    let connection = open_db();
    let team_repo = AgentTeamRepository::new(&connection);
    let default_team = team_repo.find_default_team().expect("q").expect("team");
    let target_team = team_repo
        .save_team(&SaveAgentTeamDbInput {
            id: None,
            name: "目标小队",
            description: "",
            enable_leader: false,
            leader_member_index: None,
            max_dispatch_rounds: 6,
            members: &[SaveAgentTeamDbMember {
                id: None,
                name: "成员B",
                abbr: "B",
                avatar_color: "#2563eb",
                summary: "",
                agent_profile_id: None,
                default_model: None,
                tool_permission: ToolPermission::ReadOnly,
                instructions: "do B",
                required_skill_ids: &[],
                available_skill_ids: &[],
            }],
        })
        .expect("target team");

    let wf_repo = WorkflowRepository::new(&connection);
    let member_id = default_team.members[0].id;
    let wf = wf_repo
        .save_workflow(
            None,
            "损坏节点流程",
            default_team.id,
            None,
            &[sample_node("n1", "开发", Some(member_id))],
        )
        .expect("save wf");

    let corrupted_json = "{not-valid-json";
    connection
        .execute(
            "UPDATE workflow_definitions SET nodes_json = ?1 WHERE id = ?2",
            params![corrupted_json, wf.id],
        )
        .expect("corrupt nodes_json");

    assert!(wf_repo
        .list_workflow_refs_using_member(default_team.id, member_id)
        .is_err());
    assert!(wf_repo
        .clear_removed_member_references(default_team.id, &[])
        .is_err());
    assert!(wf_repo
        .reassign_team_workflows(default_team.id, target_team.id)
        .is_err());

    let (stored_json, stored_team_id): (String, i64) = connection
        .query_row(
            "SELECT nodes_json, default_team_id FROM workflow_definitions WHERE id = ?1",
            params![wf.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("query wf");
    assert_eq!(stored_json, corrupted_json);
    assert_eq!(stored_team_id, default_team.id);
}

#[test]
fn load_run_stats_returns_empty_map_for_empty_workflow_ids() {
    let connection = open_db();
    let stats = super::workflow_ref_queries::load_run_stats_for_workflows(&connection, &[])
        .expect("query empty workflow_ids");
    assert!(stats.is_empty());
}

#[test]
fn workflow_run_stats_aggregates_counts_success_rate_and_rounded_avg_score() {
    use crate::types::workflow::WorkflowRunStatsSummary;

    let connection = open_db();
    let default_team = AgentTeamRepository::new(&connection)
        .find_default_team()
        .expect("q")
        .expect("team");
    let wf_repo = WorkflowRepository::new(&connection);
    let wf_empty = wf_repo
        .save_workflow(None, "空流程", default_team.id, None, &[])
        .expect("empty wf");
    let wf_mixed = wf_repo
        .save_workflow(None, "混合流程", default_team.id, None, &[])
        .expect("mixed wf");
    let wf_no_terminal = wf_repo
        .save_workflow(None, "未终态流程", default_team.id, None, &[])
        .expect("no terminal wf");

    connection
        .execute("INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'P', '/tmp/p', 1, 1)", [])
        .expect("project");
    connection
        .execute("INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del) VALUES (1, 1, 1, 'I', '', 'running', '[]', 1, 1, 0)", [])
        .expect("issue");

    let ins_run = |id: i64, wf_id: Option<i64>, status: &str| {
        connection
            .execute(
                "INSERT INTO workflow_runs (id, project_id, issue_id, workflow_definition_id, team_id, workflow_name_snapshot, team_name_snapshot, snapshot_json, status, revision, workspace_mode, started_at, updated_at)
                 VALUES (?1, 1, 1, ?2, ?3, 'W', 'T', '{}', ?4, 1, 'current_branch', 1, 1)",
                params![id, wf_id, default_team.id, status],
            )
            .expect("insert run");
    };
    let ins_eval = |id: i64, run_id: i64, wf_id: i64, score: i64| {
        connection
            .execute(
                "INSERT INTO workflow_run_evals (id, run_id, workflow_definition_id, project_id, total_score, passed_threshold, dimensions_json, recommendations_json, summary, created_at)
                 VALUES (?1, ?2, ?3, 1, ?4, 1, '[]', '[]', 'ok', 1)",
                params![id, run_id, wf_id, score],
            )
            .expect("insert eval");
    };
    for (id, status) in [
        (1, "completed"),
        (2, "completed"),
        (3, "failed"),
        (4, "cancelled"),
        (5, "waiting_approval"),
        (6, "running"),
    ] {
        ins_run(id, Some(wf_mixed.id), status);
    }
    ins_eval(1, 1, wf_mixed.id, 90);
    ins_eval(2, 2, wf_mixed.id, 91);
    ins_run(7, Some(wf_no_terminal.id), "cancelled");
    ins_run(8, Some(wf_no_terminal.id), "running");
    ins_run(9, None, "completed");

    let listed = wf_repo.list_workflows().expect("list");
    let stats_of = |id: i64| {
        listed
            .iter()
            .find(|w| w.id == id)
            .expect("wf")
            .run_stats
            .clone()
    };
    let empty_expected = WorkflowRunStatsSummary::default();
    let mixed_expected = WorkflowRunStatsSummary {
        run_total: 6,
        run_active: 2,
        success_rate: Some(67),
        avg_score: Some(91),
    };
    let no_term_expected = WorkflowRunStatsSummary {
        run_total: 2,
        run_active: 1,
        success_rate: None,
        avg_score: None,
    };
    assert_eq!(stats_of(wf_empty.id), Some(empty_expected.clone()));
    assert_eq!(stats_of(wf_mixed.id), Some(mixed_expected.clone()));
    assert_eq!(stats_of(wf_no_terminal.id), Some(no_term_expected));
    assert_eq!(
        wf_repo
            .find_workflow_by_id(wf_empty.id)
            .expect("q")
            .expect("wf")
            .run_stats,
        Some(empty_expected)
    );
    assert_eq!(
        wf_repo
            .find_workflow_by_id(wf_mixed.id)
            .expect("q")
            .expect("wf")
            .run_stats,
        Some(mixed_expected)
    );
}

#[test]
fn workflow_definition_record_omits_run_stats_when_none() {
    let record = crate::types::workflow::WorkflowDefinitionRecord {
        id: 1,
        name: "WF".to_string(),
        default_team_id: 1,
        template_key: None,
        is_default: false,
        nodes: vec![],
        bound_project_names: vec![],
        run_stats: None,
        created_at: 1,
        updated_at: 1,
    };
    let json = serde_json::to_value(&record).expect("serialize");
    assert!(json.get("runStats").is_none());
}
