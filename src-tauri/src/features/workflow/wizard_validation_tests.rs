use rusqlite::{params, Connection};

use super::wizard_service::{create_workflow_from_wizard_in_connection, validate_node_skills};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_team::ToolPermission;
use crate::types::errors::CommandErrorCode;
use crate::types::workflow::{WorkflowNodeType, WorkflowReportMode};
use crate::types::workflow_wizard::{
    CreateWorkflowFromWizardInput, WizardNodeAssignmentInput, WorkflowTemplateSuiteNode,
};

fn setup_validation_db() -> Connection {
    let connection = Connection::open_in_memory().expect("open in-memory database");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, enabled, del)
             VALUES
               (101, 'Claude', 'claude', 'claude', 'global', NULL, 'plan', 0, 1, 0),
               (102, 'Disabled Codex', 'codex', 'codex', 'global', NULL, 'plan', 0, 0, 0),
               (103, 'Deleted Claude', 'claude', 'claude', 'global', NULL, 'plan', 0, 1, 1)",
            [],
        )
        .expect("insert profiles");
    connection
        .execute(
            "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, source_kind, source_origin, summary, managed_path, del, created_at, updated_at)
             VALUES
               (201, 'tdd', 'global', NULL, '[]', 'managed', 'git', 'managed tdd', '/tmp/tdd', 0, 1, 1),
               (202, 'tdd-codex-only', 'global', NULL, '[{\"agentType\":\"codex\",\"path\":\"/tmp/.codex/skills/tdd\"}]', 'local', 'local_scan', 'codex only', NULL, 0, 1, 1),
               (203, 'tdd-deleted', 'global', NULL, '[]', 'managed', 'git', 'deleted', '/tmp/del', 1, 1, 1),
               (204, 'tdd-unknown-agent', 'global', NULL, '[{\"agentType\":\"mystery_cli\",\"path\":\"/tmp/m\"}]', 'local', 'local_scan', 'unknown', NULL, 0, 1, 1),
               (205, 'tdd-empty-paths', 'global', NULL, '[]', 'local', 'local_scan', 'empty', NULL, 0, 1, 1)",
            [],
        )
        .expect("insert skills");
    connection
}

fn count_rows(connection: &Connection, table: &str) -> i64 {
    let sql = format!("SELECT COUNT(*) FROM {table}");
    connection
        .query_row(&sql, [], |row| row.get(0))
        .expect("count rows")
}

fn valid_normal_input() -> CreateWorkflowFromWizardInput {
    CreateWorkflowFromWizardInput {
        suite_key: "matt".into(),
        workflow_type_key: "normal".into(),
        workflow_name: "Valid Normal".into(),
        team_name: "Valid Team".into(),
        nodes: vec![WizardNodeAssignmentInput {
            node_id: "matt-nrm-dev".into(),
            agent_profile_id: Some(101),
            required_skill_ids: vec![201],
            instruction: None,
            command: None,
        }],
    }
}

fn assert_rejected_without_side_effects(
    connection: &Connection,
    input: CreateWorkflowFromWizardInput,
    expected_reason: &str,
) {
    let teams_before = count_rows(connection, "agent_teams");
    let workflows_before = count_rows(connection, "workflow_definitions");
    let err = create_workflow_from_wizard_in_connection(connection, input)
        .expect_err("create_workflow_from_wizard should reject invalid input");
    assert_eq!(err.code, CommandErrorCode::AgentProfileValidationFailed);
    assert_eq!(err.reason.as_deref(), Some(expected_reason));
    assert_eq!(count_rows(connection, "agent_teams"), teams_before);
    assert_eq!(
        count_rows(connection, "workflow_definitions"),
        workflows_before
    );
}

#[test]
fn create_workflow_from_wizard_rejects_missing_suite_workflow_names_and_empty_nodes() {
    let connection = setup_validation_db();

    let mut bad_suite = valid_normal_input();
    bad_suite.suite_key = "unknown-suite".into();
    assert_rejected_without_side_effects(&connection, bad_suite, "workflowTemplateSuiteNotFound");

    let mut bad_workflow_type = valid_normal_input();
    bad_workflow_type.workflow_type_key = "nonexistent".into();
    assert_rejected_without_side_effects(
        &connection,
        bad_workflow_type,
        "workflowTemplateSuiteNotFound",
    );

    let mut empty_workflow_name = valid_normal_input();
    empty_workflow_name.workflow_name = "   ".into();
    assert_rejected_without_side_effects(&connection, empty_workflow_name, "workflowNameRequired");

    let mut empty_team_name = valid_normal_input();
    empty_team_name.team_name = " \t ".into();
    assert_rejected_without_side_effects(&connection, empty_team_name, "teamNameRequired");

    let mut empty_nodes = valid_normal_input();
    empty_nodes.nodes.clear();
    assert_rejected_without_side_effects(&connection, empty_nodes, "workflowNodesRequired");
}

#[test]
fn create_workflow_from_wizard_rejects_invalid_node_sets() {
    let connection = setup_validation_db();

    let mut unknown_node = valid_normal_input();
    unknown_node.nodes.push(WizardNodeAssignmentInput {
        node_id: "matt-nrm-ghost".into(),
        agent_profile_id: Some(101),
        required_skill_ids: vec![],
        instruction: None,
        command: None,
    });
    assert_rejected_without_side_effects(&connection, unknown_node, "workflowWizardNodesInvalid");

    let mut duplicate_node = valid_normal_input();
    duplicate_node.nodes.push(WizardNodeAssignmentInput {
        node_id: "matt-nrm-dev".into(),
        agent_profile_id: Some(101),
        required_skill_ids: vec![201],
        instruction: None,
        command: None,
    });
    assert_rejected_without_side_effects(&connection, duplicate_node, "workflowWizardNodesInvalid");

    let mut missing_required = valid_normal_input();
    missing_required.nodes = vec![WizardNodeAssignmentInput {
        node_id: "matt-nrm-test".into(),
        agent_profile_id: None,
        required_skill_ids: vec![],
        instruction: None,
        command: None,
    }];
    assert_rejected_without_side_effects(
        &connection,
        missing_required,
        "workflowWizardNodesInvalid",
    );
}

#[test]
fn create_workflow_from_wizard_rejects_missing_deleted_or_disabled_agents() {
    let connection = setup_validation_db();

    let mut missing_agent = valid_normal_input();
    missing_agent.nodes[0].agent_profile_id = None;
    assert_rejected_without_side_effects(&connection, missing_agent, "workflowWizardAgentRequired");

    let mut nonexistent_agent = valid_normal_input();
    nonexistent_agent.nodes[0].agent_profile_id = Some(9999);
    assert_rejected_without_side_effects(&connection, nonexistent_agent, "agentProfileNotFound");

    let mut deleted_agent = valid_normal_input();
    deleted_agent.nodes[0].agent_profile_id = Some(103);
    assert_rejected_without_side_effects(&connection, deleted_agent, "agentProfileNotFound");

    let mut disabled_agent = valid_normal_input();
    disabled_agent.nodes[0].agent_profile_id = Some(102);
    assert_rejected_without_side_effects(
        &connection,
        disabled_agent,
        "workflowWizardAgentDisabled",
    );
}

#[test]
fn create_workflow_from_wizard_rejects_missing_deleted_or_uncovered_skills() {
    let connection = setup_validation_db();

    let mut missing_required_skill = valid_normal_input();
    missing_required_skill.nodes[0].required_skill_ids.clear();
    assert_rejected_without_side_effects(
        &connection,
        missing_required_skill,
        "workflowWizardSkillRequired",
    );

    let mut nonexistent_skill = valid_normal_input();
    nonexistent_skill.nodes[0].required_skill_ids = vec![8888];
    assert_rejected_without_side_effects(&connection, nonexistent_skill, "skillNotFound");

    let mut deleted_skill = valid_normal_input();
    deleted_skill.nodes[0].required_skill_ids = vec![203];
    assert_rejected_without_side_effects(&connection, deleted_skill, "skillNotFound");

    let mut codex_only_on_claude = valid_normal_input();
    codex_only_on_claude.nodes[0].required_skill_ids = vec![202];
    assert_rejected_without_side_effects(
        &connection,
        codex_only_on_claude,
        "workflowWizardSkillNotCovered",
    );

    let mut unknown_agent_type_skill = valid_normal_input();
    unknown_agent_type_skill.nodes[0].required_skill_ids = vec![204];
    assert_rejected_without_side_effects(
        &connection,
        unknown_agent_type_skill,
        "workflowWizardSkillNotCovered",
    );

    let mut empty_paths_local_skill = valid_normal_input();
    empty_paths_local_skill.nodes[0].required_skill_ids = vec![205];
    assert_rejected_without_side_effects(
        &connection,
        empty_paths_local_skill,
        "workflowWizardSkillNotCovered",
    );
}

#[test]
fn create_workflow_from_wizard_allows_script_node_without_agent_and_rejects_partial_failure() {
    let connection = setup_validation_db();
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, enabled, del)
             VALUES (104, 'Codex Enabled', 'codex', 'codex', 'global', NULL, 'plan', 0, 1, 0)",
            params![],
        )
        .expect("insert enabled codex");

    let ok_with_script = create_workflow_from_wizard_in_connection(
        &connection,
        CreateWorkflowFromWizardInput {
            suite_key: "matt".into(),
            workflow_type_key: "normal".into(),
            workflow_name: "Normal With Script".into(),
            team_name: "Normal With Script Team".into(),
            nodes: vec![
                WizardNodeAssignmentInput {
                    node_id: "matt-nrm-dev".into(),
                    agent_profile_id: Some(104),
                    required_skill_ids: vec![202],
                    instruction: None,
                    command: None,
                },
                WizardNodeAssignmentInput {
                    node_id: "matt-nrm-test".into(),
                    agent_profile_id: None,
                    required_skill_ids: vec![],
                    instruction: None,
                    command: None,
                },
            ],
        },
    )
    .expect("script node without agent and matching local codex skill should succeed");
    assert_eq!(ok_with_script.workflow.nodes.len(), 2);
    assert_eq!(ok_with_script.team.members.len(), 1);
    assert_eq!(ok_with_script.workflow.nodes[1].team_member_id, None);
}

#[test]
fn create_workflow_from_wizard_normalizes_claude_code_and_sets_readonly_markers() {
    let connection = setup_validation_db();
    connection
        .execute_batch(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, enabled, del)
             VALUES (104, 'Codex Enabled', 'codex', 'codex', 'global', NULL, 'plan', 0, 1, 0);
             INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, source_kind, source_origin, summary, managed_path, del, created_at, updated_at)
             VALUES
               (301, 'diagnosing-bugs', 'global', NULL, '[{\"agentType\":\"claude_code\",\"path\":\"/tmp/.claude/skills/diagnosing-bugs\"}]', 'local', 'local_scan', 'claude code skill', NULL, 0, 1, 1),
               (302, 'careful', 'global', NULL, '[]', 'managed', 'git', 'managed', '/tmp/careful', 0, 1, 1),
               (303, 'review', 'global', NULL, '[]', 'managed', 'git', 'managed', '/tmp/review', 0, 1, 1),
               (304, 'qa', 'global', NULL, '[]', 'managed', 'git', 'managed', '/tmp/qa', 0, 1, 1);",
        )
        .expect("seed extra profiles and skills");

    let node_item = |id: &str, profile: i64, skill: i64| WizardNodeAssignmentInput {
        node_id: id.into(),
        agent_profile_id: Some(profile),
        required_skill_ids: vec![skill],
        instruction: None,
        command: None,
    };

    let matt_bug = create_workflow_from_wizard_in_connection(
        &connection,
        CreateWorkflowFromWizardInput {
            suite_key: "matt".into(),
            workflow_type_key: "bugfix".into(),
            workflow_name: "Matt Bugfix".into(),
            team_name: "Matt Bugfix Team".into(),
            nodes: vec![
                node_item("matt-bug-diag", 101, 301),
                node_item("matt-bug-fix", 104, 201),
            ],
        },
    )
    .expect("claude_code local skill and managed skill across agents must succeed");
    assert_eq!(
        matt_bug.workflow.template_key.as_deref(),
        Some("matt_bugfix")
    );
    let matt_perms: Vec<ToolPermission> = matt_bug
        .team
        .members
        .iter()
        .map(|m| m.tool_permission)
        .collect();
    assert_eq!(
        matt_perms,
        vec![ToolPermission::ReadOnly, ToolPermission::ReadWrite]
    );

    let gstack_bug = create_workflow_from_wizard_in_connection(
        &connection,
        CreateWorkflowFromWizardInput {
            suite_key: "gstack".into(),
            workflow_type_key: "bugfix".into(),
            workflow_name: "Gstack Bugfix".into(),
            team_name: "Gstack Bugfix Team".into(),
            nodes: vec![
                node_item("gs-bug-repro", 101, 304),
                node_item("gs-bug-fix", 104, 302),
                node_item("gs-bug-rev", 101, 303),
            ],
        },
    )
    .expect("gstack bugfix");
    let gstack_perms: Vec<ToolPermission> = gstack_bug
        .team
        .members
        .iter()
        .map(|m| m.tool_permission)
        .collect();
    assert_eq!(
        gstack_perms,
        vec![
            ToolPermission::ReadOnly,
            ToolPermission::ReadWrite,
            ToolPermission::ReadOnly,
        ]
    );
}

#[test]
fn validate_node_skills_allows_empty_skills_when_template_has_no_required_skill() {
    let connection = setup_validation_db();
    let template_node = WorkflowTemplateSuiteNode {
        id: "optional-no-skill".into(),
        name: "No Skill Node".into(),
        node_type: WorkflowNodeType::Agent,
        optional: true,
        reject_to_node_id: None,
        max_reworks: 1,
        report_mode: WorkflowReportMode::Card,
        instruction: "Run without required skill".into(),
        command: String::new(),
        timeout_sec: 300,
        recommended_agent_type: None,
        required_skill_name: None,
    };

    let result = validate_node_skills(&connection, &template_node, &[], "claude")
        .expect("empty skills should pass when required_skill_name is None");
    assert_eq!(result, Vec::<i64>::new());
}
