use rusqlite::{params, Connection};

use super::{AgentTeamRepository, SaveAgentTeamDbInput, SaveAgentTeamDbMember};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_team::ToolPermission;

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

fn seed_profile_and_skills(connection: &Connection) -> (i64, i64, i64) {
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, enabled, del)
             VALUES (100, 'Claude', 'claude', 'claude', 'global', NULL, 1, 0)",
            [],
        )
        .expect("insert profile");
    connection
        .execute(
            "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, del, created_at, updated_at)
             VALUES
               (201, 'tdd', 'global', NULL, '[]', 0, 1, 1),
               (202, 'review', 'global', NULL, '[]', 0, 1, 1)",
            [],
        )
        .expect("insert skills");
    (100, 201, 202)
}

#[test]
fn save_team_creates_updates_syncs_members_and_dedups_required_over_available_skills() {
    let connection = open_db();
    let (profile_id, skill_req, skill_avail) = seed_profile_and_skills(&connection);
    let repo = AgentTeamRepository::new(&connection);

    let created = repo
        .save_team(&SaveAgentTeamDbInput {
            id: None,
            name: "后端小队",
            description: "专注后端",
            enable_leader: true,
            leader_member_index: Some(0),
            max_dispatch_rounds: 8,
            members: &[
                SaveAgentTeamDbMember {
                    id: None,
                    name: "架构师",
                    abbr: "架",
                    avatar_color: "#2563eb",
                    summary: "设计方案",
                    agent_profile_id: Some(profile_id),
                    default_model: Some("claude-sonnet"),
                    tool_permission: ToolPermission::ReadOnly,
                    instructions: "先设计",
                    required_skill_ids: &[skill_req],
                    available_skill_ids: &[skill_req, skill_avail],
                },
                SaveAgentTeamDbMember {
                    id: None,
                    name: "工程师",
                    abbr: "工",
                    avatar_color: "#0f766e",
                    summary: "编码",
                    agent_profile_id: None,
                    default_model: None,
                    tool_permission: ToolPermission::ReadWrite,
                    instructions: "编码实现",
                    required_skill_ids: &[],
                    available_skill_ids: &[skill_avail],
                },
            ],
        })
        .expect("create team");

    assert!(!created.is_default);
    assert_eq!(created.members.len(), 2);
    assert_eq!(created.leader_member_id, Some(created.members[0].id));
    assert_eq!(created.members[0].required_skill_ids, vec![skill_req]);
    assert_eq!(created.members[0].available_skill_ids, vec![skill_avail]);

    let kept_id = created.members[1].id;
    let updated = repo
        .save_team(&SaveAgentTeamDbInput {
            id: Some(created.id),
            name: "精简小队",
            description: "仅保留工程师",
            enable_leader: true,
            leader_member_index: Some(0),
            max_dispatch_rounds: 4,
            members: &[SaveAgentTeamDbMember {
                id: Some(kept_id),
                name: "高级工程师",
                abbr: "高",
                avatar_color: "#0f766e",
                summary: "全栈",
                agent_profile_id: Some(profile_id),
                default_model: None,
                tool_permission: ToolPermission::ReadWrite,
                instructions: "全权负责",
                required_skill_ids: &[skill_avail],
                available_skill_ids: &[],
            }],
        })
        .expect("update team");

    assert_eq!(updated.name, "精简小队");
    assert_eq!(updated.members.len(), 1);
    assert_eq!(updated.members[0].id, kept_id);
    assert_eq!(updated.leader_member_id, Some(kept_id));
}

#[test]
fn duplicate_set_default_and_soft_delete_team_manage_default_flag_and_refs() {
    let connection = open_db();
    let (profile_id, skill_req, _) = seed_profile_and_skills(&connection);
    let repo = AgentTeamRepository::new(&connection);

    let default_team = repo.find_default_team().expect("query").expect("seed");
    let custom = repo
        .save_team(&SaveAgentTeamDbInput {
            id: None,
            name: "专项小队",
            description: "",
            enable_leader: true,
            leader_member_index: Some(0),
            max_dispatch_rounds: 5,
            members: &[SaveAgentTeamDbMember {
                id: None,
                name: "核心成员",
                abbr: "核",
                avatar_color: "#2563eb",
                summary: "",
                agent_profile_id: Some(profile_id),
                default_model: Some("opus"),
                tool_permission: ToolPermission::ReadWrite,
                instructions: "",
                required_skill_ids: &[skill_req],
                available_skill_ids: &[],
            }],
        })
        .expect("create custom");

    let profile_refs = repo
        .list_active_member_refs_for_agent_profile(profile_id)
        .expect("profile refs");
    assert_eq!(profile_refs.len(), 1);
    assert_eq!(profile_refs[0].member_id, custom.members[0].id);

    let skill_refs = repo
        .list_active_member_refs_for_skill(skill_req)
        .expect("skill refs");
    assert_eq!(skill_refs.len(), 1);

    let copy = repo
        .duplicate_team(custom.id, "专项小队 副本")
        .expect("duplicate")
        .expect("copied");
    assert!(!copy.is_default);
    assert_eq!(copy.members.len(), 1);
    assert_ne!(copy.members[0].id, custom.members[0].id);
    assert_eq!(copy.leader_member_id, Some(copy.members[0].id));

    assert!(repo.set_default_team(custom.id).expect("set default"));
    assert_eq!(
        repo.find_default_team().expect("q").map(|t| t.id),
        Some(custom.id)
    );

    repo.clear_agent_profile_references(profile_id)
        .expect("clear profile");
    let after_clear = repo.find_team_by_id(custom.id).expect("q").expect("exists");
    assert_eq!(after_clear.members[0].agent_profile_id, None);
    assert_eq!(after_clear.members[0].default_model, None);

    repo.delete_skill_references(skill_req)
        .expect("delete skill ref");
    let after_skill_del = repo.find_team_by_id(custom.id).expect("q").expect("exists");
    assert!(after_skill_del.members[0].required_skill_ids.is_empty());

    let next_default = repo.soft_delete_team(custom.id).expect("delete");
    assert_eq!(next_default, Some(default_team.id));
    assert!(repo.find_team_by_id(custom.id).expect("q").is_none());
    let del_members: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM team_members WHERE team_id = ?1 AND del = 0",
            params![custom.id],
            |r| r.get(0),
        )
        .expect("count members");
    assert_eq!(del_members, 0);
}
