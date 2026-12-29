use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection};

use super::commands::list_workflow_template_suites;
use super::template_suites::{
    builtin_workflow_template_suites, find_workflow_template_suite_workflow,
    parse_workflow_template_suites_json, resolve_effective_reject_target,
};
use super::wizard_service::{
    build_member_input, create_workflow_from_wizard_in_connection, with_command_savepoint,
};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_team::ToolPermission;
use crate::types::errors::CommandErrorCode;
use crate::types::workflow::{WorkflowNodeType, WorkflowReportMode};
use crate::types::workflow_wizard::{
    CreateWorkflowFromWizardInput, WizardNodeAssignmentInput, WorkflowTemplateSuiteNode,
};

fn setup_wizard_db() -> Connection {
    let connection = Connection::open_in_memory().expect("open in-memory database");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
}

fn seed_profile(connection: &Connection, id: i64, name: &str, agent_type: &str, enabled: i64) {
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, enabled, del)
             VALUES (?1, ?2, ?3, ?3, 'global', NULL, 'plan', 0, ?4, 0)",
            params![id, name, agent_type, enabled],
        )
        .expect("insert profile");
}

fn seed_skill(
    connection: &Connection,
    id: i64,
    name: &str,
    source_kind: &str,
    skill_paths_json: &str,
) {
    let (managed_path, source_origin): (Option<&str>, &str) = if source_kind == "managed" {
        (Some("/tmp/managed-skills"), "git")
    } else {
        (None, "local_scan")
    };
    connection
        .execute(
            "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, source_kind, source_origin, summary, managed_path, del, created_at, updated_at)
             VALUES (?1, ?2, 'global', NULL, ?3, ?4, ?5, 'skill summary', ?6, 0, 1, 1)",
            params![id, name, skill_paths_json, source_kind, source_origin, managed_path],
        )
        .expect("insert skill");
}

fn n(id: &str, profile: i64, skill: i64) -> WizardNodeAssignmentInput {
    node(id, Some(profile), vec![skill], None, None)
}

fn node(
    id: &str,
    profile: Option<i64>,
    skills: Vec<i64>,
    instr: Option<&str>,
    cmd: Option<&str>,
) -> WizardNodeAssignmentInput {
    WizardNodeAssignmentInput {
        node_id: id.into(),
        agent_profile_id: profile,
        required_skill_ids: skills,
        instruction: instr.map(str::to_string),
        command: cmd.map(str::to_string),
    }
}

fn input(
    suite: &str,
    wf: &str,
    name: &str,
    team: &str,
    nodes: Vec<WizardNodeAssignmentInput>,
) -> CreateWorkflowFromWizardInput {
    CreateWorkflowFromWizardInput {
        suite_key: suite.into(),
        workflow_type_key: wf.into(),
        workflow_name: name.into(),
        team_name: team.into(),
        nodes,
    }
}

fn member_perms(team: &crate::types::agent_team::AgentTeamRecord) -> Vec<ToolPermission> {
    team.members.iter().map(|m| m.tool_permission).collect()
}

fn count_rows(connection: &Connection, table: &str) -> i64 {
    let sql = format!("SELECT COUNT(*) FROM {table}");
    connection
        .query_row(&sql, [], |row| row.get(0))
        .expect("count rows")
}

fn seed_managed(connection: &Connection, skills: &[(i64, &str)]) {
    for &(id, name) in skills {
        seed_skill(connection, id, name, "managed", "[]");
    }
}

fn is_hex_color(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value.chars().skip(1).all(|ch| ch.is_ascii_hexdigit())
}

fn required_ids(nodes: &[WorkflowTemplateSuiteNode]) -> Vec<&str> {
    nodes
        .iter()
        .filter(|n| !n.optional)
        .map(|n| n.id.as_str())
        .collect()
}

#[test]
fn list_workflow_template_suites_returns_matt_and_gstack_and_invalid_json_fails() {
    let response = list_workflow_template_suites().expect("list_workflow_template_suites");
    let suite_keys: Vec<&str> = response.suites.iter().map(|s| s.key.as_str()).collect();
    assert_eq!(suite_keys, vec!["matt", "gstack"]);

    for suite in &response.suites {
        let wf_keys: Vec<&str> = suite.workflows.iter().map(|w| w.key.as_str()).collect();
        assert_eq!(wf_keys, vec!["standard", "bugfix", "normal"]);
        assert_eq!(suite.skills.len(), 6);
        assert!(!suite.default_team_name.trim().is_empty());
        assert!(suite.repo_base_url.starts_with("https://"));
        for skill in &suite.skills {
            assert!(!skill.name.trim().is_empty());
            assert!(!skill.summary.trim().is_empty());
            assert!(skill.git_url.starts_with("https://"));
        }
        for workflow in &suite.workflows {
            for item in &workflow.nodes {
                if item.node_type != WorkflowNodeType::Script {
                    assert!(
                        item.instruction.lines().count() >= 3,
                        "expected three-part instruction on {}",
                        item.id
                    );
                }
            }
        }
    }

    let suites = builtin_workflow_template_suites().expect("builtin suites");
    let expected: [(&str, usize, &[(usize, &[&str])]); 2] = [
        (
            "matt",
            0,
            &[
                (6, &["matt-std-clarify", "matt-std-dev"]),
                (4, &["matt-bug-diag", "matt-bug-fix"]),
                (3, &["matt-nrm-dev"]),
            ],
        ),
        (
            "gstack",
            1,
            &[
                (6, &["gs-std-oh", "gs-std-dev", "gs-std-rev"]),
                (4, &["gs-bug-repro", "gs-bug-fix"]),
                (3, &["gs-nrm-dev"]),
            ],
        ),
    ];
    for (suite_key, suite_idx, wf_specs) in expected {
        let suite = &suites[suite_idx];
        assert_eq!(suite.key, suite_key);
        for (wf_idx, (count, req)) in wf_specs.iter().enumerate() {
            assert_eq!(suite.workflows[wf_idx].nodes.len(), *count);
            assert_eq!(required_ids(&suite.workflows[wf_idx].nodes), *req);
        }
    }

    let err = parse_workflow_template_suites_json("{invalid")
        .expect_err("list_workflow_template_suites invalid json must fail");
    assert_eq!(err.code, CommandErrorCode::SettingsPersistenceFailed);
}

#[test]
fn create_workflow_from_wizard_creates_bound_team_and_workflow_with_overrides_and_permissions() {
    let connection = setup_wizard_db();
    seed_profile(&connection, 101, "Claude Dev", "claude", 1);
    seed_profile(&connection, 102, "Codex Dev", "codex", 1);
    seed_managed(
        &connection,
        &[
            (201, "grill-with-docs"),
            (202, "to-spec"),
            (203, "to-tickets"),
            (204, "tdd"),
            (205, "code-review"),
        ],
    );

    let (_, wf) = find_workflow_template_suite_workflow("matt", "standard")
        .expect("lookup")
        .expect("matt/standard exists");
    let default_clarify = wf.nodes[0].instruction.clone();
    let default_cr = wf.nodes[4].instruction.clone();

    let result = create_workflow_from_wizard_in_connection(
        &connection,
        input(
            "matt",
            "standard",
            "Wizard Matt Standard",
            "Wizard Matt Team",
            vec![
                node(
                    "matt-std-clarify",
                    Some(101),
                    vec![201, 201],
                    Some("   "),
                    None,
                ),
                n("matt-std-spec", 101, 202),
                n("matt-std-tickets", 101, 203),
                node(
                    "matt-std-dev",
                    Some(102),
                    vec![204],
                    Some("Custom dev instruction"),
                    None,
                ),
                n("matt-std-cr", 101, 205),
                node("matt-std-test", None, vec![], None, Some("pnpm test:ci")),
            ],
        ),
    )
    .expect("create_workflow_from_wizard");

    assert_eq!(result.workflow.name, "Wizard Matt Standard");
    assert_eq!(
        result.workflow.template_key.as_deref(),
        Some("matt_standard")
    );
    assert_eq!(result.workflow.default_team_id, result.team.id);
    assert_eq!(result.team.name, "Wizard Matt Team");
    assert_eq!(result.team.members.len(), 5);
    assert_eq!(result.workflow.nodes.len(), 6);

    for (index, member) in result.team.members.iter().enumerate() {
        assert!(is_hex_color(&member.avatar_color));
        assert_eq!(result.workflow.nodes[index].team_member_id, Some(member.id));
    }
    assert_ne!(
        result.team.members[0].avatar_color,
        result.team.members[1].avatar_color
    );
    assert_eq!(result.team.members[0].agent_profile_id, Some(101));
    assert_eq!(result.team.members[0].required_skill_ids, vec![201]);
    let expected_summaries = [
        "grill-with-docs",
        "to-spec",
        "to-tickets",
        "tdd",
        "code-review",
    ];
    for (index, expected_summary) in expected_summaries.iter().enumerate() {
        assert_eq!(result.team.members[index].summary, *expected_summary);
    }
    assert_eq!(
        member_perms(&result.team),
        vec![
            ToolPermission::ReadOnly,
            ToolPermission::ReadWrite,
            ToolPermission::ReadWrite,
            ToolPermission::ReadWrite,
            ToolPermission::ReadOnly,
        ]
    );
    assert_eq!(result.team.members[3].agent_profile_id, Some(102));

    assert_eq!(result.workflow.nodes[0].instruction, default_clarify);
    assert_eq!(
        result.workflow.nodes[3].instruction,
        "Custom dev instruction"
    );
    assert_eq!(result.workflow.nodes[4].instruction, default_cr);
    assert_eq!(result.workflow.nodes[5].team_member_id, None);
    assert_eq!(result.workflow.nodes[5].command, "pnpm test:ci");
}

#[test]
fn create_workflow_from_wizard_recomputes_reject_targets_and_script_command_fallback() {
    let connection = setup_wizard_db();
    seed_profile(&connection, 101, "Claude Dev", "claude", 1);
    seed_managed(
        &connection,
        &[(201, "grill-with-docs"), (203, "to-tickets"), (204, "tdd")],
    );

    let result = create_workflow_from_wizard_in_connection(
        &connection,
        input(
            "matt",
            "standard",
            "Pruned Matt",
            "Pruned Matt Team",
            vec![
                n("matt-std-dev", 101, 204),
                n("matt-std-tickets", 101, 203),
                n("matt-std-clarify", 101, 201),
                node("matt-std-test", None, vec![], None, Some("   ")),
            ],
        ),
    )
    .expect("create pruned workflow");

    let ids: Vec<&str> = result
        .workflow
        .nodes
        .iter()
        .map(|n| n.id.as_str())
        .collect();
    assert_eq!(
        ids,
        vec![
            "matt-std-clarify",
            "matt-std-tickets",
            "matt-std-dev",
            "matt-std-test"
        ]
    );
    assert_eq!(result.workflow.nodes[0].reject_to_node_id, None);
    let rejects: Vec<Option<&str>> = result
        .workflow
        .nodes
        .iter()
        .map(|n| n.reject_to_node_id.as_deref())
        .collect();
    assert_eq!(
        rejects,
        vec![
            None,
            Some("matt-std-clarify"),
            Some("matt-std-clarify"),
            Some("matt-std-dev")
        ]
    );
    assert_eq!(result.workflow.nodes[3].command, "pnpm test");

    let (_, wf) = find_workflow_template_suite_workflow("matt", "standard")
        .expect("lookup")
        .expect("matt/standard");
    let by_id: HashMap<&str, &WorkflowTemplateSuiteNode> =
        wf.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let only_tickets: HashSet<&str> = HashSet::from(["matt-std-tickets"]);
    assert_eq!(
        resolve_effective_reject_target(Some("matt-std-spec"), &only_tickets, &by_id),
        None
    );
}

#[test]
fn create_workflow_from_wizard_rolls_back_team_when_workflow_insert_fails() {
    let connection = setup_wizard_db();
    seed_profile(&connection, 101, "Codex", "codex", 1);
    seed_skill(&connection, 201, "tdd", "managed", "[]");
    connection
        .execute_batch(
            "CREATE TRIGGER fail_workflow_insert
             BEFORE INSERT ON workflow_definitions
             BEGIN
               SELECT RAISE(ABORT, 'forced_workflow_failure');
             END;",
        )
        .expect("create abort trigger");

    let counts = |c: &Connection| {
        [
            count_rows(c, "agent_teams"),
            count_rows(c, "team_members"),
            count_rows(c, "team_member_skills"),
            count_rows(c, "workflow_definitions"),
        ]
    };
    let before = counts(&connection);

    let err = create_workflow_from_wizard_in_connection(
        &connection,
        input(
            "matt",
            "normal",
            "Rollback Check",
            "Rollback Orphan Team",
            vec![n("matt-nrm-dev", 101, 201)],
        ),
    )
    .expect_err("create_workflow_from_wizard must fail and roll back");

    assert_eq!(err.code, CommandErrorCode::SettingsPersistenceFailed);
    let details = serde_json::to_string(&err.details).expect("serialize details");
    assert!(details.contains("forced_workflow_failure"), "{details}");
    assert_eq!(counts(&connection), before);
}

#[test]
fn build_member_input_defaults_summary_to_empty_without_required_skill() {
    let template_node = WorkflowTemplateSuiteNode {
        id: "node-without-skill".into(),
        name: "Custom Node".into(),
        node_type: WorkflowNodeType::Agent,
        optional: true,
        reject_to_node_id: None,
        max_reworks: 1,
        report_mode: WorkflowReportMode::Card,
        instruction: "Do custom work".into(),
        command: String::new(),
        timeout_sec: 300,
        recommended_agent_type: None,
        required_skill_name: None,
    };

    let member = build_member_input(&template_node, 0, 101, vec![]);
    assert_eq!(member.summary, "");
}

#[test]
fn with_command_savepoint_maps_savepoint_sqlite_error_when_action_error_absent() {
    let connection = setup_wizard_db();

    let err = with_command_savepoint(&connection, "invalid savepoint", || Ok::<(), _>(()))
        .expect_err("invalid savepoint name must fail");
    assert_eq!(err.code, CommandErrorCode::SettingsPersistenceFailed);
}
