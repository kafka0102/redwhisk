use rusqlite::Connection;

use super::service::{
    list_workflow_definitions_in_connection, save_workflow_definition_in_connection,
};
use crate::db::agent_team_repository::AgentTeamRepository;
use crate::db::migrations::MigrationRunner;
use crate::types::workflow::{
    SaveWorkflowDefinitionInput, WorkflowNodeConfig, WorkflowNodeType, WorkflowReportMode,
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

fn sample_node(id: &str, name: &str, node_type: WorkflowNodeType) -> WorkflowNodeConfig {
    WorkflowNodeConfig {
        id: id.to_string(),
        name: name.to_string(),
        node_type,
        enabled: true,
        optional: false,
        reject_to_node_id: None,
        max_reworks: 1,
        report_mode: WorkflowReportMode::Card,
        instruction: String::new(),
        team_member_id: None,
        model_override: None,
        require_confirm_after: false,
        command: if node_type == WorkflowNodeType::Script {
            "pnpm test".to_string()
        } else {
            String::new()
        },
        timeout_sec: 300,
        approval_checklist: String::new(),
        sub_workflow_id: None,
        gate_evidence_mode: crate::types::workflow::WorkflowGateEvidenceMode::Auto,
        pre_submit_check_command: None,
    }
}

#[test]
fn save_workflow_definition_validates_nodes_reject_targets_and_references() {
    let connection = setup_workflow_db();
    let default_wf = list_workflow_definitions_in_connection(&connection)
        .expect("list")
        .workflows
        .remove(0);
    let team_id = default_wf.default_team_id;

    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "   ".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![sample_node("n1", "步骤 1", WorkflowNodeType::Agent)],
        },
    )
    .expect_err("empty name");
    assert_eq!(err.reason.as_deref(), Some("workflowNameRequired"));

    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "空节点流".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![],
        },
    )
    .expect_err("empty nodes");
    assert_eq!(err.reason.as_deref(), Some("workflowNodesRequired"));

    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "重复节点ID".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![
                sample_node("n1", "步骤 1", WorkflowNodeType::Agent),
                sample_node("n1", "步骤 2", WorkflowNodeType::Agent),
            ],
        },
    )
    .expect_err("duplicate node id");
    assert_eq!(err.reason.as_deref(), Some("workflowNodeIdInvalid"));

    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "空节点名".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![sample_node("n1", "  ", WorkflowNodeType::Agent)],
        },
    )
    .expect_err("empty node name");
    assert_eq!(err.reason.as_deref(), Some("workflowNodeNameRequired"));

    let mut bad_rework = sample_node("n1", "步骤 1", WorkflowNodeType::Agent);
    bad_rework.max_reworks = -1;
    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "非法返工次数".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![bad_rework],
        },
    )
    .expect_err("negative max_reworks");
    assert_eq!(err.reason.as_deref(), Some("workflowMaxReworksInvalid"));

    let mut bad_timeout = sample_node("n1", "步骤 1", WorkflowNodeType::Agent);
    bad_timeout.timeout_sec = 0;
    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "非法超时".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![bad_timeout],
        },
    )
    .expect_err("zero timeout_sec");
    assert_eq!(err.reason.as_deref(), Some("workflowTimeoutSecInvalid"));

    let mut self_reject = sample_node("n1", "步骤 1", WorkflowNodeType::Agent);
    self_reject.reject_to_node_id = Some("n1".to_string());
    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "打回自己".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![self_reject],
        },
    )
    .expect_err("self reject target");
    assert_eq!(
        err.reason.as_deref(),
        Some("workflowRejectTargetNotUpstream")
    );

    let mut downstream_reject = sample_node("n1", "步骤 1", WorkflowNodeType::Agent);
    downstream_reject.reject_to_node_id = Some("n2".to_string());
    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "打回下游".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![
                downstream_reject,
                sample_node("n2", "步骤 2", WorkflowNodeType::Approval),
            ],
        },
    )
    .expect_err("downstream reject target");
    assert_eq!(
        err.reason.as_deref(),
        Some("workflowRejectTargetNotUpstream")
    );

    let mut bad_member = sample_node("n1", "步骤 1", WorkflowNodeType::Agent);
    bad_member.team_member_id = Some(999_999);
    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "非法成员".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![bad_member],
        },
    )
    .expect_err("missing team member");
    assert_eq!(err.reason.as_deref(), Some("workflowTeamMemberNotFound"));

    let mut empty_script = sample_node("n1", "脚本", WorkflowNodeType::Script);
    empty_script.command = "   ".to_string();
    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "空脚本命令".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![empty_script.clone()],
        },
    )
    .expect_err("enabled script missing command");
    assert_eq!(err.reason.as_deref(), Some("workflowScriptCommandRequired"));

    empty_script.enabled = false;
    let saved = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "禁用脚本允许空命令".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![
                sample_node("n0", "澄清", WorkflowNodeType::Interactive),
                empty_script,
            ],
        },
    )
    .expect("disabled script with empty command should save");
    assert_eq!(saved.nodes.len(), 2);
}

#[test]
fn save_workflow_definition_covers_blank_node_id_missing_refs_and_valid_upstream_member() {
    let connection = setup_workflow_db();
    let default_team = AgentTeamRepository::new(&connection)
        .find_default_team()
        .expect("find default team")
        .expect("default team exists");
    let team_id = default_team.id;
    let valid_member_id = default_team.members[0].id;

    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "空白节点ID".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![sample_node("   ", "步骤 1", WorkflowNodeType::Agent)],
        },
    )
    .expect_err("blank node id should fail");
    assert_eq!(err.reason.as_deref(), Some("workflowNodeIdInvalid"));

    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "不存在小队".to_string(),
            default_team_id: 999_999,
            template_key: None,
            nodes: vec![sample_node("n1", "步骤 1", WorkflowNodeType::Agent)],
        },
    )
    .expect_err("missing team id should fail");
    assert_eq!(err.reason.as_deref(), Some("agentTeamNotFound"));

    let err = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: Some(999_999),
            name: "不存在工作流".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![sample_node("n1", "步骤 1", WorkflowNodeType::Agent)],
        },
    )
    .expect_err("updating nonexistent workflow id should fail");
    assert_eq!(err.reason.as_deref(), Some("workflowDefinitionNotFound"));

    let mut upstream_node = sample_node("n1", "开发", WorkflowNodeType::Agent);
    upstream_node.team_member_id = Some(valid_member_id);
    let mut downstream_node = sample_node("n2", "评审", WorkflowNodeType::Agent);
    downstream_node.reject_to_node_id = Some("n1".to_string());
    downstream_node.team_member_id = Some(valid_member_id);

    let saved = save_workflow_definition_in_connection(
        &connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "合法上游与成员绑定".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![upstream_node, downstream_node],
        },
    )
    .expect("strictly upstream rejectToNodeId and valid team_member_id should save");
    assert_eq!(saved.nodes.len(), 2);
    assert_eq!(saved.nodes[0].team_member_id, Some(valid_member_id));
    assert_eq!(saved.nodes[1].reject_to_node_id.as_deref(), Some("n1"));
    assert_eq!(saved.nodes[1].team_member_id, Some(valid_member_id));
}
