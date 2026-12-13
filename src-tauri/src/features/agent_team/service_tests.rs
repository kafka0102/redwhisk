use rusqlite::{params, Connection};

use super::service::{
    delete_agent_team_in_connection, duplicate_agent_team_in_connection,
    get_agent_team_delete_impact_in_connection, get_agent_team_in_connection,
    get_team_member_delete_impact_in_connection, list_agent_teams_in_connection,
    list_agent_teams_in_data_dir, save_agent_team_in_connection,
    set_default_agent_team_in_connection,
};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_team::{
    DeleteAgentTeamInput, DuplicateAgentTeamInput, GetAgentTeamDeleteImpactInput,
    GetAgentTeamInput, GetTeamMemberDeleteImpactInput, SaveAgentTeamInput, SaveTeamMemberInput,
    SetDefaultAgentTeamInput, ToolPermission,
};
use crate::types::errors::CommandErrorCode;

fn setup_agent_team_db() -> Connection {
    let connection = Connection::open_in_memory().expect("open in-memory database");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
}

fn seed_profile_and_skills(connection: &Connection) -> (i64, i64, i64, i64) {
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, enabled, del)
             VALUES
               (101, 'Claude', 'claude', 'claude', 'global', NULL, 1, 0),
               (102, 'Deleted', 'codex', 'codex', 'global', NULL, 1, 1)",
            [],
        )
        .expect("insert profiles");
    connection
        .execute(
            "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, del, created_at, updated_at)
             VALUES
               (201, 'tdd', 'global', NULL, '[]', 0, 1, 1),
               (202, 'review', 'global', NULL, '[]', 0, 1, 1),
               (203, 'deleted-skill', 'global', NULL, '[]', 1, 1, 1)",
            [],
        )
        .expect("insert skills");
    (101, 102, 201, 202)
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
fn list_and_get_agent_team_return_seeded_default_and_reject_invalid_inputs() {
    let connection = setup_agent_team_db();
    let list = list_agent_teams_in_connection(&connection).expect("list agent teams");
    assert_eq!(list.teams.len(), 1);
    let default_team = &list.teams[0];
    assert!(default_team.is_default);
    assert_eq!(default_team.members.len(), 4);

    let fetched = get_agent_team_in_connection(
        &connection,
        GetAgentTeamInput {
            id: default_team.id,
        },
    )
    .expect("get_agent_team");
    assert_eq!(fetched.id, default_team.id);

    let get_err = get_agent_team_in_connection(&connection, GetAgentTeamInput { id: 999_999 })
        .expect_err("get_agent_team missing must fail");
    assert_eq!(get_err.reason.as_deref(), Some("agentTeamNotFound"));

    let temp = tempfile::tempdir().expect("tempdir");
    let invalid_data_dir = temp.path().join("not-a-dir");
    std::fs::write(&invalid_data_dir, b"occupied").expect("write marker");
    let list_err = list_agent_teams_in_data_dir(&invalid_data_dir)
        .expect_err("list_agent_teams must fail when data_dir is not a directory");
    assert_eq!(
        list_err.code,
        CommandErrorCode::LocalDataInitializationFailed
    );
}

#[test]
fn save_agent_team_normalizes_defaults_maps_leader_and_dedups_skills() {
    let connection = setup_agent_team_db();
    let (profile_id, _, skill_req, skill_avail) = seed_profile_and_skills(&connection);

    let mut m1 = sample_member("需求分析");
    m1.id = Some(-10);
    m1.client_key = Some("lead-key".to_string());
    m1.agent_profile_id = Some(profile_id);
    m1.default_model = Some("  claude-sonnet  ".to_string());
    m1.tool_permission = ToolPermission::ReadOnly;
    m1.required_skill_ids = vec![skill_req, skill_req];
    m1.available_skill_ids = vec![skill_req, skill_avail, skill_avail];

    let mut m2 = sample_member("开发工程师");
    m2.id = Some(-20);
    m2.abbr = " 开 ".to_string();
    m2.avatar_color = "#0F766E".to_string();
    m2.default_model = Some("stale-model".to_string());

    let saved = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "  产品研发小队  ".to_string(),
            description: "  核心团队  ".to_string(),
            enable_leader: true,
            leader_member_id: None,
            leader_client_key: Some("lead-key".to_string()),
            max_dispatch_rounds: 8,
            members: vec![m1, m2],
        },
    )
    .expect("save_agent_team");

    assert_eq!(saved.name, "产品研发小队");
    assert_eq!(saved.description, "核心团队");
    assert!(!saved.is_default);
    assert!(saved.enable_leader);
    assert_eq!(saved.leader_member_id, Some(saved.members[0].id));
    assert_eq!(saved.members[0].abbr, "需");
    assert_eq!(saved.members[0].avatar_color, "#2563eb");
    assert_eq!(
        saved.members[0].default_model.as_deref(),
        Some("claude-sonnet")
    );
    assert_eq!(saved.members[0].required_skill_ids, vec![skill_req]);
    assert_eq!(saved.members[0].available_skill_ids, vec![skill_avail]);
    assert_eq!(saved.members[1].abbr, "开");
    assert_eq!(saved.members[1].avatar_color, "#0f766e");
    assert_eq!(saved.members[1].default_model, None);

    // Negative temporary leaderMemberId without client_key also maps correctly.
    let mut m_temp = sample_member("测试");
    m_temp.id = Some(-5);
    let saved_temp_leader = save_agent_team_in_connection(
        &connection,
        SaveAgentTeamInput {
            id: None,
            name: "临时ID小队".to_string(),
            description: String::new(),
            enable_leader: true,
            leader_member_id: Some(-5),
            leader_client_key: None,
            max_dispatch_rounds: 6,
            members: vec![m_temp],
        },
    )
    .expect("save with negative leader id");
    assert_eq!(
        saved_temp_leader.leader_member_id,
        Some(saved_temp_leader.members[0].id)
    );
}

#[test]
fn duplicate_and_set_default_agent_team_work_and_reject_missing() {
    let connection = setup_agent_team_db();
    let teams = list_agent_teams_in_connection(&connection)
        .expect("list")
        .teams;
    let source = &teams[0];

    let copy1 =
        duplicate_agent_team_in_connection(&connection, DuplicateAgentTeamInput { id: source.id })
            .expect("duplicate 1");
    assert_eq!(copy1.name, format!("{} 副本", source.name));
    assert!(!copy1.is_default);
    assert_eq!(copy1.members.len(), source.members.len());

    let copy2 =
        duplicate_agent_team_in_connection(&connection, DuplicateAgentTeamInput { id: source.id })
            .expect("duplicate 2");
    assert_eq!(copy2.name, format!("{} 副本 2", source.name));

    let dup_err =
        duplicate_agent_team_in_connection(&connection, DuplicateAgentTeamInput { id: 999_999 })
            .expect_err("duplicate_agent_team missing must fail");
    assert_eq!(dup_err.reason.as_deref(), Some("agentTeamNotFound"));

    let updated = set_default_agent_team_in_connection(
        &connection,
        SetDefaultAgentTeamInput { id: copy1.id },
    )
    .expect("set_default_agent_team");
    assert!(updated.is_default);

    let default_err =
        set_default_agent_team_in_connection(&connection, SetDefaultAgentTeamInput { id: 999_999 })
            .expect_err("set_default_agent_team missing must fail");
    assert_eq!(default_err.reason.as_deref(), Some("agentTeamNotFound"));
}

#[test]
fn last_team_delete_and_missing_impacts_fail_with_expected_reasons() {
    let connection = setup_agent_team_db();
    let default_team = &list_agent_teams_in_connection(&connection)
        .expect("list")
        .teams[0];

    let impact = get_agent_team_delete_impact_in_connection(
        &connection,
        GetAgentTeamDeleteImpactInput {
            id: default_team.id,
        },
    )
    .expect("get_agent_team_delete_impact");
    assert!(impact.is_last_team);
    assert!(impact.is_default);
    assert_eq!(impact.bound_workflow_names.len(), 3);

    let impact_err = get_agent_team_delete_impact_in_connection(
        &connection,
        GetAgentTeamDeleteImpactInput { id: 999_999 },
    )
    .expect_err("get_agent_team_delete_impact missing must fail");
    assert_eq!(impact_err.reason.as_deref(), Some("agentTeamNotFound"));

    let del_last_err = delete_agent_team_in_connection(
        &connection,
        DeleteAgentTeamInput {
            id: default_team.id,
        },
    )
    .expect_err("delete_agent_team last team must fail");
    assert_eq!(
        del_last_err.reason.as_deref(),
        Some("lastAgentTeamCannotDelete")
    );

    let member_err = get_team_member_delete_impact_in_connection(
        &connection,
        GetTeamMemberDeleteImpactInput {
            team_id: Some(default_team.id),
            member_id: 999_999,
        },
    )
    .expect_err("get_team_member_delete_impact missing must fail");
    assert_eq!(member_err.reason.as_deref(), Some("teamMemberNotFound"));

    // Verify soft-deleted team member is rejected as well.
    connection
        .execute(
            "UPDATE team_members SET del = 1 WHERE id = ?1",
            params![default_team.members[0].id],
        )
        .expect("soft delete member");
    let deleted_member_err = get_team_member_delete_impact_in_connection(
        &connection,
        GetTeamMemberDeleteImpactInput {
            team_id: None,
            member_id: default_team.members[0].id,
        },
    )
    .expect_err("get_team_member_delete_impact deleted member must fail");
    assert_eq!(
        deleted_member_err.reason.as_deref(),
        Some("teamMemberNotFound")
    );
}
