use rusqlite::Connection;

use super::service::{delete_agent_team_in_connection, save_agent_team_in_connection};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_team::{
    DeleteAgentTeamInput, SaveAgentTeamInput, SaveTeamMemberInput, ToolPermission,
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

fn sample_member(name: &str) -> SaveTeamMemberInput {
    SaveTeamMemberInput {
        id: None,
        client_key: None,
        name: name.to_string(),
        abbr: String::new(),
        avatar_color: String::new(),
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
fn save_agent_team_rejects_invalid_fields_and_references() {
    let connection = setup_db();
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, enabled, del)
             VALUES (102, 'Deleted', 'codex', 'codex', 'global', NULL, 1, 1)",
            [],
        )
        .expect("insert deleted profile");
    connection
        .execute(
            "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, del, created_at, updated_at)
             VALUES (203, 'deleted-skill', 'global', NULL, '[]', 1, 1, 1)",
            [],
        )
        .expect("insert deleted skill");

    let err = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "   ".to_string(),
            description: String::new(),
            enable_leader: false,
            leader_member_id: None,
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![],
        },
    )
    .expect_err("save_agent_team empty name");
    assert_eq!(err.reason.as_deref(), Some("teamNameRequired"));

    let err = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "小队".to_string(),
            description: String::new(),
            enable_leader: false,
            leader_member_id: None,
            leader_client_key: None,
            max_dispatch_rounds: 0,
            members: vec![],
        },
    )
    .expect_err("save_agent_team invalid rounds");
    assert_eq!(err.reason.as_deref(), Some("teamMaxDispatchRoundsInvalid"));

    let err = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "小队".to_string(),
            description: String::new(),
            enable_leader: true,
            leader_member_id: Some(999),
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![sample_member("成员")],
        },
    )
    .expect_err("save_agent_team invalid leader");
    assert_eq!(err.reason.as_deref(), Some("teamLeaderMemberInvalid"));

    let err = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "小队".to_string(),
            description: String::new(),
            enable_leader: false,
            leader_member_id: None,
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![sample_member("   ")],
        },
    )
    .expect_err("save_agent_team empty member name");
    assert_eq!(err.reason.as_deref(), Some("teamMemberNameRequired"));

    let mut bad_color = sample_member("成员");
    bad_color.avatar_color = "blue".to_string();
    let err = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "小队".to_string(),
            description: String::new(),
            enable_leader: false,
            leader_member_id: None,
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![bad_color],
        },
    )
    .expect_err("save_agent_team bad avatar color");
    assert_eq!(err.reason.as_deref(), Some("teamAvatarColorInvalid"));

    let mut bad_profile = sample_member("成员");
    bad_profile.agent_profile_id = Some(102);
    let err = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "小队".to_string(),
            description: String::new(),
            enable_leader: false,
            leader_member_id: None,
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![bad_profile],
        },
    )
    .expect_err("save_agent_team deleted profile");
    assert_eq!(err.reason.as_deref(), Some("agentProfileNotFound"));

    let mut bad_skill = sample_member("成员");
    bad_skill.available_skill_ids = vec![203];
    let err = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "小队".to_string(),
            description: String::new(),
            enable_leader: false,
            leader_member_id: None,
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![bad_skill],
        },
    )
    .expect_err("save_agent_team deleted skill");
    assert_eq!(err.reason.as_deref(), Some("skillNotFound"));

    let err = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: Some(999_999),
            name: "小队".to_string(),
            description: String::new(),
            enable_leader: false,
            leader_member_id: None,
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![],
        },
    )
    .expect_err("save_agent_team missing id");
    assert_eq!(err.reason.as_deref(), Some("agentTeamNotFound"));

    let err = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "小队".to_string(),
            description: String::new(),
            enable_leader: true,
            leader_member_id: None,
            leader_client_key: Some("missing-key".to_string()),
            max_dispatch_rounds: 6,
            members: vec![sample_member("成员")],
        },
    )
    .expect_err("save_agent_team invalid leader_client_key");
    assert_eq!(err.reason.as_deref(), Some("teamLeaderMemberInvalid"));

    let no_leader_yet = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "暂未指定Leader小队".to_string(),
            description: String::new(),
            enable_leader: true,
            leader_member_id: None,
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![sample_member("成员")],
        },
    )
    .expect("enable_leader=true with leader_member_id=None is allowed");
    assert!(no_leader_yet.enable_leader);
    assert_eq!(no_leader_yet.leader_member_id, None);

    let err = delete_agent_team_in_connection(&connection, DeleteAgentTeamInput { id: 999_999 })
        .expect_err("delete_agent_team missing id");
    assert_eq!(err.reason.as_deref(), Some("agentTeamNotFound"));
}
