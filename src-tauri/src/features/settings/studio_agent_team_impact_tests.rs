use rusqlite::{params, Connection};

use super::service::SettingsService;
use super::studio_agent_service::get_agent_profile_delete_impact_in_connection;
use crate::agent::command_detector::ShellAgentCommandDetector;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_team_repository::{
    AgentTeamRepository, SaveAgentTeamDbInput, SaveAgentTeamDbMember,
};
use crate::db::migrations::MigrationRunner;
use crate::db::project_label_repository::ProjectLabelRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::saved_agent_skill_repository::SavedAgentSkillRepository;
use crate::types::agent_profile::DeleteAgentProfileInput;
use crate::types::agent_team::ToolPermission;
use crate::types::studio_agent::GetAgentProfileDeleteImpactInput;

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

fn insert_profile(connection: &Connection, id: i64, name: &str) {
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id,
               mode, dangerous, default_skill, prompt_template, del, display_mode, enabled, display_order
             ) VALUES (?1, ?2, 'claude', 'claude', 'global', NULL, 'full-access', 1, '', '', 0, 'json', 1, ?1)",
            params![id, name],
        )
        .expect("insert profile");
}

#[test]
fn agent_profile_delete_impact_lists_active_team_members_and_delete_clears_member_bindings() {
    let connection = setup_db();
    insert_profile(&connection, 10, "Primary Claude");
    insert_profile(&connection, 11, "Keep Codex");

    let team_repo = AgentTeamRepository::new(&connection);
    let active_team = team_repo
        .save_team(&SaveAgentTeamDbInput {
            id: None,
            name: "核心研发组".to_string().as_str(),
            description: "",
            enable_leader: false,
            leader_member_index: None,
            max_dispatch_rounds: 6,
            members: &[
                SaveAgentTeamDbMember {
                    id: None,
                    name: "架构师",
                    abbr: "架",
                    avatar_color: "#2563eb",
                    summary: "",
                    agent_profile_id: Some(10),
                    default_model: Some("claude-sonnet"),
                    tool_permission: ToolPermission::ReadOnly,
                    instructions: "",
                    required_skill_ids: &[],
                    available_skill_ids: &[],
                },
                SaveAgentTeamDbMember {
                    id: None,
                    name: "协作者",
                    abbr: "协",
                    avatar_color: "#0f766e",
                    summary: "",
                    agent_profile_id: Some(11),
                    default_model: Some("gpt-5"),
                    tool_permission: ToolPermission::ReadWrite,
                    instructions: "",
                    required_skill_ids: &[],
                    available_skill_ids: &[],
                },
            ],
        })
        .expect("create active team");

    let deleted_team = team_repo
        .save_team(&SaveAgentTeamDbInput {
            id: None,
            name: "已归档组",
            description: "",
            enable_leader: false,
            leader_member_index: None,
            max_dispatch_rounds: 6,
            members: &[SaveAgentTeamDbMember {
                id: None,
                name: "已删成员",
                abbr: "删",
                avatar_color: "#2563eb",
                summary: "",
                agent_profile_id: Some(10),
                default_model: Some("claude-opus"),
                tool_permission: ToolPermission::ReadWrite,
                instructions: "",
                required_skill_ids: &[],
                available_skill_ids: &[],
            }],
        })
        .expect("create deleted team");
    team_repo
        .soft_delete_team(deleted_team.id)
        .expect("soft delete team");

    let impact = get_agent_profile_delete_impact_in_connection(
        &connection,
        GetAgentProfileDeleteImpactInput { id: 10 },
    )
    .expect("impact");
    assert_eq!(impact.team_member_refs.len(), 1);
    assert_eq!(impact.team_member_refs[0].team_id, active_team.id);
    assert_eq!(impact.team_member_refs[0].team_name, "核心研发组");
    assert_eq!(
        impact.team_member_refs[0].member_id,
        active_team.members[0].id
    );
    assert_eq!(impact.team_member_refs[0].member_name, "架构师");

    SettingsService::new(
        AgentProfileRepository::new(&connection),
        ProjectLabelRepository::new(&connection),
        SavedAgentSkillRepository::new(&connection),
        ProjectRepository::new(&connection),
        ShellAgentCommandDetector::new(),
    )
    .delete_agent_profile(DeleteAgentProfileInput { id: 10 })
    .expect("delete agent profile");

    let refreshed = team_repo
        .find_team_by_id(active_team.id)
        .expect("query")
        .expect("team exists");
    assert_eq!(refreshed.members[0].agent_profile_id, None);
    assert_eq!(refreshed.members[0].default_model, None);
    assert_eq!(refreshed.members[1].agent_profile_id, Some(11));
    assert_eq!(refreshed.members[1].default_model.as_deref(), Some("gpt-5"));
}
