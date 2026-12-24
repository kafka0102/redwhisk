use rusqlite::{params, Connection};

use super::service::{
    create_workflow_from_template_in_data_dir, delete_workflow_definition_in_data_dir,
    duplicate_workflow_definition_in_data_dir, get_workflow_definition_in_data_dir,
    get_workflow_delete_impact_in_data_dir, get_workflow_execution_snapshot_in_connection,
    get_workflow_execution_snapshot_in_data_dir, list_workflow_definitions_in_data_dir,
    save_workflow_definition_in_data_dir, set_default_workflow_definition_in_data_dir,
};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_profile::AgentType;
use crate::types::errors::CommandErrorCode;
use crate::types::saved_agent_skill::SkillSourceKind;
use crate::types::workflow::{
    CreateWorkflowFromTemplateInput, DeleteWorkflowDefinitionInput,
    DuplicateWorkflowDefinitionInput, GetWorkflowDefinitionInput, GetWorkflowDeleteImpactInput,
    GetWorkflowExecutionSnapshotInput, SaveWorkflowDefinitionInput,
    SetDefaultWorkflowDefinitionInput, WorkflowNodeConfig, WorkflowNodeType, WorkflowReportMode,
};

fn setup_snapshot_db() -> Connection {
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
fn get_workflow_execution_snapshot_hydrates_team_profiles_and_skills_and_rejects_missing() {
    let connection = setup_snapshot_db();

    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, enabled, del)
             VALUES (501, 'Claude Dev', 'claude', 'claude', 'global', NULL, 'plan', 0, 1, 0)",
            [],
        )
        .expect("insert profile");
    connection
        .execute(
            "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, source_kind, source_origin, summary, managed_path, del, created_at, updated_at)
             VALUES
               (601, 'tdd', 'global', NULL, '[]', 'managed', 'git', 'TDD skill', '/tmp/skills/tdd', 0, 1, 1),
               (602, 'code-review', 'global', NULL, '[]', 'local', 'local_scan', 'CR skill', NULL, 0, 1, 1)",
            [],
        )
        .expect("insert skills");

    let snapshot_default = get_workflow_execution_snapshot_in_connection(
        &connection,
        GetWorkflowExecutionSnapshotInput { workflow_id: None },
    )
    .expect("default workflow snapshot");
    assert!(snapshot_default.workflow.is_default);
    assert_eq!(
        snapshot_default.team.id,
        snapshot_default.workflow.default_team_id
    );
    assert_eq!(snapshot_default.members.len(), 4);

    let first_member_id = snapshot_default.members[0].member.id;
    connection
        .execute(
            "UPDATE team_members SET agent_profile_id = 501 WHERE id = ?1",
            params![first_member_id],
        )
        .expect("bind agent profile to member");
    connection
        .execute(
            "INSERT INTO team_member_skills (member_id, skill_id, requirement_kind, sort_order)
             VALUES (?1, 601, 'required', 0), (?1, 602, 'available', 1)",
            params![first_member_id],
        )
        .expect("bind skills to member");

    let hydrated = get_workflow_execution_snapshot_in_connection(
        &connection,
        GetWorkflowExecutionSnapshotInput {
            workflow_id: Some(snapshot_default.workflow.id),
        },
    )
    .expect("hydrated snapshot");
    let first = &hydrated.members[0];
    let profile = first
        .agent_profile
        .as_ref()
        .expect("hydrated agent profile");
    assert_eq!(profile.id, 501);
    assert_eq!(profile.agent_type, AgentType::Claude);
    assert_eq!(profile.command, "claude");
    assert_eq!(first.required_skills.len(), 1);
    assert_eq!(first.required_skills[0].name, "tdd");
    assert_eq!(
        first.required_skills[0].source_kind,
        SkillSourceKind::Managed
    );
    assert_eq!(first.available_skills.len(), 1);
    assert_eq!(first.available_skills[0].name, "code-review");
    assert_eq!(
        first.available_skills[0].source_kind,
        SkillSourceKind::Local
    );

    let err = get_workflow_execution_snapshot_in_connection(
        &connection,
        GetWorkflowExecutionSnapshotInput {
            workflow_id: Some(999_999),
        },
    )
    .expect_err("missing workflow snapshot should fail");
    assert_eq!(err.code, CommandErrorCode::AgentProfileValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("workflowDefinitionNotFound"));
}

#[test]
fn workflow_data_dir_entrypoints_and_failure_paths_work_end_to_end() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let data_dir = temp_dir.path();

    let listed = list_workflow_definitions_in_data_dir(data_dir).expect("list in data_dir");
    assert_eq!(listed.workflows.len(), 3);
    let default_wf = &listed.workflows[0];

    let fetched = get_workflow_definition_in_data_dir(
        data_dir,
        GetWorkflowDefinitionInput { id: default_wf.id },
    )
    .expect("get in data_dir");
    assert_eq!(fetched.id, default_wf.id);

    let created = create_workflow_from_template_in_data_dir(
        data_dir,
        CreateWorkflowFromTemplateInput {
            template_key: "single".to_string(),
            name: Some("单步测试".to_string()),
            default_team_id: Some(default_wf.default_team_id),
        },
    )
    .expect("create in data_dir");

    let saved = save_workflow_definition_in_data_dir(
        data_dir,
        SaveWorkflowDefinitionInput {
            id: Some(created.id),
            name: "单步更新".to_string(),
            default_team_id: created.default_team_id,
            template_key: created.template_key.clone(),
            nodes: vec![WorkflowNodeConfig {
                id: "s1".to_string(),
                name: "步骤".to_string(),
                node_type: WorkflowNodeType::Approval,
                enabled: true,
                optional: false,
                reject_to_node_id: None,
                max_reworks: 1,
                report_mode: WorkflowReportMode::Card,
                instruction: String::new(),
                team_member_id: None,
                model_override: None,
                require_confirm_after: false,
                command: String::new(),
                timeout_sec: 120,
                approval_checklist: "检查测试".to_string(),
                sub_workflow_id: None,
                gate_evidence_mode: crate::types::workflow::WorkflowGateEvidenceMode::Auto,
                pre_submit_check_command: None,
            }],
        },
    )
    .expect("save in data_dir");
    assert_eq!(saved.name, "单步更新");

    let duplicated = duplicate_workflow_definition_in_data_dir(
        data_dir,
        DuplicateWorkflowDefinitionInput { id: saved.id },
    )
    .expect("duplicate in data_dir");
    assert_eq!(duplicated.name, "单步更新 副本");

    let set_default = set_default_workflow_definition_in_data_dir(
        data_dir,
        SetDefaultWorkflowDefinitionInput { id: duplicated.id },
    )
    .expect("set default in data_dir");
    assert!(set_default.is_default);

    let impact = get_workflow_delete_impact_in_data_dir(
        data_dir,
        GetWorkflowDeleteImpactInput { id: duplicated.id },
    )
    .expect("impact in data_dir");
    assert!(impact.is_default);

    let snapshot = get_workflow_execution_snapshot_in_data_dir(
        data_dir,
        GetWorkflowExecutionSnapshotInput {
            workflow_id: Some(duplicated.id),
        },
    )
    .expect("snapshot in data_dir");
    assert_eq!(snapshot.workflow.id, duplicated.id);

    delete_workflow_definition_in_data_dir(
        data_dir,
        DeleteWorkflowDefinitionInput { id: duplicated.id },
    )
    .expect("delete in data_dir");

    let err = duplicate_workflow_definition_in_data_dir(
        data_dir,
        DuplicateWorkflowDefinitionInput { id: 999_999 },
    )
    .expect_err("duplicate missing id");
    assert_eq!(err.reason.as_deref(), Some("workflowDefinitionNotFound"));

    let err = get_workflow_delete_impact_in_data_dir(
        data_dir,
        GetWorkflowDeleteImpactInput { id: 999_999 },
    )
    .expect_err("impact missing id");
    assert_eq!(err.reason.as_deref(), Some("workflowDefinitionNotFound"));

    let err = delete_workflow_definition_in_data_dir(
        data_dir,
        DeleteWorkflowDefinitionInput { id: 999_999 },
    )
    .expect_err("delete missing id");
    assert_eq!(err.reason.as_deref(), Some("workflowDefinitionNotFound"));
}
