use rusqlite::{params, Connection};

use super::service::{
    delete_agent_team_in_connection, get_agent_team_delete_impact_in_connection,
    get_agent_team_in_connection, get_team_member_delete_impact_in_connection,
    list_agent_teams_in_connection, save_agent_team_in_connection,
};
use crate::db::migrations::MigrationRunner;
use crate::db::workflow_repository::WorkflowRepository;
use crate::types::agent_team::{
    DeleteAgentTeamInput, GetAgentTeamDeleteImpactInput, GetAgentTeamInput,
    GetTeamMemberDeleteImpactInput, SaveAgentTeamInput, SaveTeamMemberInput, ToolPermission,
};

fn setup_db() -> Connection {
    let connection = Connection::open_in_memory().expect("open in-memory database");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
}

fn member_input(id: Option<i64>, name: &str) -> SaveTeamMemberInput {
    SaveTeamMemberInput {
        id,
        client_key: None,
        name: name.to_string(),
        abbr: String::new(),
        avatar_color: "#2563eb".to_string(),
        summary: String::new(),
        agent_profile_id: None,
        default_model: None,
        tool_permission: ToolPermission::ReadWrite,
        instructions: String::new(),
        required_skill_ids: Vec::new(),
        available_skill_ids: Vec::new(),
    }
}

#[test]
fn deleting_default_team_promotes_next_team_and_reassigns_bound_workflows() {
    let connection = setup_db();
    let seeded_default = list_agent_teams_in_connection(&connection)
        .expect("list")
        .teams
        .remove(0);

    let custom = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "备选小队".to_string(),
            description: String::new(),
            enable_leader: false,
            leader_member_id: None,
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![member_input(None, "全栈")],
        },
    )
    .expect("create custom team");

    let impact = get_agent_team_delete_impact_in_connection(
        &connection,
        GetAgentTeamDeleteImpactInput {
            id: seeded_default.id,
        },
    )
    .expect("delete impact");
    assert!(!impact.is_last_team);
    assert!(impact.is_default);
    assert_eq!(impact.bound_workflow_names.len(), 3);

    delete_agent_team_in_connection(
        &connection,
        DeleteAgentTeamInput {
            id: seeded_default.id,
        },
    )
    .expect("delete default team");

    let promoted = get_agent_team_in_connection(&connection, GetAgentTeamInput { id: custom.id })
        .expect("promoted team");
    assert!(promoted.is_default);

    let wf_repo = WorkflowRepository::new(&connection);
    let reassigned_names = wf_repo
        .list_workflow_names_using_team(custom.id)
        .expect("workflows reassigned");
    assert_eq!(reassigned_names.len(), 3);

    let old_names = wf_repo
        .list_workflow_names_using_team(seeded_default.id)
        .expect("old workflows cleared");
    assert!(old_names.is_empty());

    let snapshot = wf_repo
        .get_execution_snapshot(None)
        .expect("snapshot")
        .expect("default workflow exists");
    assert_eq!(snapshot.team.id, custom.id);
    assert!(snapshot
        .workflow
        .nodes
        .iter()
        .all(|node| node.team_member_id.is_none()));
}

#[test]
fn saving_team_without_removed_member_clears_workflow_node_refs_and_member_impact_reports_refs() {
    let connection = setup_db();
    let custom = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "流水线小队".to_string(),
            description: String::new(),
            enable_leader: true,
            leader_member_id: Some(-1),
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![
                member_input(Some(-1), "架构师"),
                member_input(Some(-2), "开发者"),
            ],
        },
    )
    .expect("create team");

    let lead_id = custom.members[0].id;
    let dev_id = custom.members[1].id;

    let nodes_json = format!(
        r#"[
          {{"id":"n1","name":"方案","nodeType":"agent","enabled":true,"optional":false,"rejectToNodeId":null,"maxReworks":1,"reportMode":"card","instruction":"","teamMemberId":{lead_id},"modelOverride":null,"requireConfirmAfter":false,"command":"","timeoutSec":300,"approvalChecklist":""}},
          {{"id":"n2","name":"编码","nodeType":"agent","enabled":true,"optional":false,"rejectToNodeId":null,"maxReworks":1,"reportMode":"card","instruction":"","teamMemberId":{dev_id},"modelOverride":null,"requireConfirmAfter":false,"command":"","timeoutSec":300,"approvalChecklist":""}}
        ]"#
    );
    connection
        .execute(
            "INSERT INTO workflow_definitions (name, default_team_id, template_key, is_default, nodes_json, del, created_at, updated_at)
             VALUES ('自定义流水线', ?1, NULL, 0, ?2, 0, 1, 1)",
            params![custom.id, nodes_json],
        )
        .expect("insert workflow");

    let lead_impact = get_team_member_delete_impact_in_connection(
        &connection,
        GetTeamMemberDeleteImpactInput {
            team_id: Some(custom.id),
            member_id: lead_id,
        },
    )
    .expect("lead impact");
    assert!(lead_impact.is_leader);
    assert_eq!(lead_impact.workflow_node_refs.len(), 1);
    assert_eq!(lead_impact.workflow_node_refs[0].node_id, "n1");

    // Cross-team check must reject mismatched team_id.
    let mismatch_err = get_team_member_delete_impact_in_connection(
        &connection,
        GetTeamMemberDeleteImpactInput {
            team_id: Some(custom.id + 99),
            member_id: lead_id,
        },
    )
    .expect_err("mismatched team_id must fail");
    assert_eq!(mismatch_err.reason.as_deref(), Some("teamMemberNotFound"));

    // Save team keeping only dev_id; lead_id is removed, so n1.team_member_id must be cleared while n2 stays intact.
    let updated = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: Some(custom.id),
            name: custom.name,
            description: custom.description,
            enable_leader: false,
            leader_member_id: None,
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![member_input(Some(dev_id), "开发者")],
        },
    )
    .expect("remove lead member");
    assert_eq!(updated.leader_member_id, None);

    let wf = WorkflowRepository::new(&connection)
        .list_workflows()
        .expect("list workflows")
        .into_iter()
        .find(|w| w.name == "自定义流水线")
        .expect("workflow exists");
    assert_eq!(wf.nodes[0].team_member_id, None);
    assert_eq!(wf.nodes[1].team_member_id, Some(dev_id));
}
