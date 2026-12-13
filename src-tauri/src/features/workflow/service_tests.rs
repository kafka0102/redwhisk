use rusqlite::{params, Connection};

use super::service::{
    create_workflow_from_template_in_connection, delete_workflow_definition_in_connection,
    duplicate_workflow_definition_in_connection, get_workflow_definition_in_connection,
    get_workflow_delete_impact_in_connection, list_workflow_definitions_in_connection,
    set_default_workflow_definition_in_connection,
};
use super::templates::parse_workflow_templates_json;
use crate::db::agent_team_repository::AgentTeamRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::errors::CommandErrorCode;
use crate::types::workflow::{
    CreateWorkflowFromTemplateInput, DeleteWorkflowDefinitionInput,
    DuplicateWorkflowDefinitionInput, GetWorkflowDefinitionInput, GetWorkflowDeleteImpactInput,
    SetDefaultWorkflowDefinitionInput,
};

fn setup_workflow_db() -> Connection {
    let connection = Connection::open_in_memory().expect("open in-memory database");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
}

#[test]
fn list_workflow_templates_returns_four_templates_without_issue_stage_fields() {
    let response = super::commands::list_workflow_templates().expect("list_workflow_templates");
    let keys: Vec<&str> = response.templates.iter().map(|t| t.key.as_str()).collect();
    assert_eq!(keys, vec!["fullstack", "bugfix", "single", "blank"]);

    for template in &response.templates {
        assert!(!template.nodes.is_empty());
        for node in &template.nodes {
            assert_eq!(node.max_reworks, 1);
            let value = serde_json::to_value(node).expect("serialize node");
            assert!(value.get("stage").is_none());
            assert!(value.get("issueStatus").is_none());
        }
    }

    let err = parse_workflow_templates_json("{not valid json")
        .expect_err("list_workflow_templates parser must fail on invalid json");
    assert_eq!(err.code, CommandErrorCode::SettingsPersistenceFailed);
}

#[test]
fn list_get_create_duplicate_and_set_default_workflows() {
    let connection = setup_workflow_db();
    let list = list_workflow_definitions_in_connection(&connection).expect("list workflows");
    assert_eq!(list.workflows.len(), 3);
    assert!(list.workflows[0].is_default);
    let default_team_id = list.workflows[0].default_team_id;

    let fetched = get_workflow_definition_in_connection(
        &connection,
        GetWorkflowDefinitionInput {
            id: list.workflows[0].id,
        },
    )
    .expect("get workflow");
    assert_eq!(fetched.id, list.workflows[0].id);

    let err = get_workflow_definition_in_connection(
        &connection,
        GetWorkflowDefinitionInput { id: 999_999 },
    )
    .expect_err("missing workflow should fail");
    assert_eq!(err.code, CommandErrorCode::AgentProfileValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("workflowDefinitionNotFound"));

    let created = create_workflow_from_template_in_connection(
        &connection,
        CreateWorkflowFromTemplateInput {
            template_key: "blank".to_string(),
            name: Some("自定义空流".to_string()),
            default_team_id: Some(default_team_id),
        },
    )
    .expect("create from blank template");
    assert_eq!(created.name, "自定义空流");
    assert_eq!(created.template_key.as_deref(), Some("blank"));
    assert!(!created.is_default);
    assert_eq!(created.nodes.len(), 1);
    assert_eq!(created.nodes[0].max_reworks, 1);

    let err = create_workflow_from_template_in_connection(
        &connection,
        CreateWorkflowFromTemplateInput {
            template_key: "unknown-tpl".to_string(),
            name: None,
            default_team_id: None,
        },
    )
    .expect_err("unknown template should fail");
    assert_eq!(err.reason.as_deref(), Some("workflowTemplateNotFound"));

    let dup1 = duplicate_workflow_definition_in_connection(
        &connection,
        DuplicateWorkflowDefinitionInput { id: created.id },
    )
    .expect("duplicate 1");
    assert_eq!(dup1.name, "自定义空流 副本");
    assert!(!dup1.is_default);

    let dup2 = duplicate_workflow_definition_in_connection(
        &connection,
        DuplicateWorkflowDefinitionInput { id: created.id },
    )
    .expect("duplicate 2");
    assert_eq!(dup2.name, "自定义空流 副本 2");

    let promoted = set_default_workflow_definition_in_connection(
        &connection,
        SetDefaultWorkflowDefinitionInput { id: created.id },
    )
    .expect("set default workflow");
    assert!(promoted.is_default);

    let err = set_default_workflow_definition_in_connection(
        &connection,
        SetDefaultWorkflowDefinitionInput { id: 999_999 },
    )
    .expect_err("missing set default id");
    assert_eq!(err.reason.as_deref(), Some("workflowDefinitionNotFound"));
}

#[test]
fn delete_workflow_definition_clears_references_promotes_default_and_blocks_last() {
    let connection = setup_workflow_db();
    let workflows = list_workflow_definitions_in_connection(&connection)
        .expect("list")
        .workflows;
    assert_eq!(workflows.len(), 3);
    let default_id = workflows[0].id;
    let second_id = workflows[1].id;
    let third_id = workflows[2].id;

    let project = ProjectRepository::new(&connection)
        .insert("demo-proj", "/tmp/demo-proj")
        .expect("insert project");
    connection
        .execute(
            "UPDATE projects SET default_workflow_id = ?1 WHERE id = ?2",
            params![default_id, project.id],
        )
        .expect("bind project default workflow");
    connection
        .execute(
            "INSERT INTO project_labels (name, scope, project_id, color, del) VALUES ('feature', 'global', NULL, '#2563eb', 0)",
            [],
        )
        .expect("insert label");
    let label_id = connection.last_insert_rowid();
    connection
        .execute(
            "INSERT INTO label_workflows (label_id, workflow_id, sort_order) VALUES (?1, ?2, 0)",
            params![label_id, default_id],
        )
        .expect("insert label_workflows");

    let impact = get_workflow_delete_impact_in_connection(
        &connection,
        GetWorkflowDeleteImpactInput { id: default_id },
    )
    .expect("delete impact");
    assert!(!impact.is_last_workflow);
    assert!(impact.is_default);
    assert_eq!(impact.bound_project_names, vec!["demo-proj"]);
    assert_eq!(impact.bound_label_names, vec!["feature"]);

    delete_workflow_definition_in_connection(
        &connection,
        DeleteWorkflowDefinitionInput { id: default_id },
    )
    .expect("delete default workflow");

    let project_wf: Option<i64> = connection
        .query_row(
            "SELECT default_workflow_id FROM projects WHERE name = 'demo-proj'",
            [],
            |row| row.get(0),
        )
        .expect("query project");
    assert_eq!(project_wf, None);
    let label_wf_count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM label_workflows WHERE workflow_id = ?1",
            params![default_id],
            |row| row.get(0),
        )
        .expect("query label_workflows");
    assert_eq!(label_wf_count, 0);

    let promoted = get_workflow_definition_in_connection(
        &connection,
        GetWorkflowDefinitionInput { id: second_id },
    )
    .expect("promoted workflow");
    assert!(promoted.is_default);

    delete_workflow_definition_in_connection(
        &connection,
        DeleteWorkflowDefinitionInput { id: second_id },
    )
    .expect("delete second workflow");

    let last_impact = get_workflow_delete_impact_in_connection(
        &connection,
        GetWorkflowDeleteImpactInput { id: third_id },
    )
    .expect("last workflow impact");
    assert!(last_impact.is_last_workflow);

    let err = delete_workflow_definition_in_connection(
        &connection,
        DeleteWorkflowDefinitionInput { id: third_id },
    )
    .expect_err("cannot delete last workflow");
    assert_eq!(err.code, CommandErrorCode::AgentProfileValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("lastWorkflowCannotDelete"));
}

#[test]
fn create_workflow_from_template_fullstack_binds_default_team_members_and_rejects_missing_team() {
    let connection = setup_workflow_db();
    let default_team = AgentTeamRepository::new(&connection)
        .find_default_team()
        .expect("find default team")
        .expect("default team exists");

    let member_id_by_name = |name: &str| -> i64 {
        default_team
            .members
            .iter()
            .find(|member| member.name == name)
            .unwrap_or_else(|| panic!("missing default team member {name}"))
            .id
    };

    let created = create_workflow_from_template_in_connection(
        &connection,
        CreateWorkflowFromTemplateInput {
            template_key: "fullstack".to_string(),
            name: None,
            default_team_id: None,
        },
    )
    .expect("create fullstack workflow with default name and team");

    assert_eq!(created.name, "标准研发交付");
    assert_eq!(created.default_team_id, default_team.id);
    assert_eq!(created.template_key.as_deref(), Some("fullstack"));
    assert_eq!(created.nodes.len(), 4);
    assert_eq!(created.nodes[0].id, "nd-clarify");
    assert_eq!(
        created.nodes[0].team_member_id,
        Some(member_id_by_name("需求澄清"))
    );
    assert_eq!(created.nodes[1].id, "nd-dev");
    assert_eq!(
        created.nodes[1].team_member_id,
        Some(member_id_by_name("开发实现"))
    );
    assert_eq!(created.nodes[2].id, "nd-cr");
    assert_eq!(
        created.nodes[2].team_member_id,
        Some(member_id_by_name("Code Review"))
    );
    assert_eq!(created.nodes[3].id, "nd-test");
    assert_eq!(created.nodes[3].team_member_id, None);

    let err = create_workflow_from_template_in_connection(
        &connection,
        CreateWorkflowFromTemplateInput {
            template_key: "fullstack".to_string(),
            name: Some("不存在小队".to_string()),
            default_team_id: Some(999_999),
        },
    )
    .expect_err("missing default_team_id should fail");
    assert_eq!(err.code, CommandErrorCode::AgentProfileValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("agentTeamNotFound"));
}
