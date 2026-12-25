use rusqlite::{params, Connection};

use super::load_ref_counts_for_skills;
use crate::agent::command_detector::ShellAgentCommandDetector;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_label_repository::ProjectLabelRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::saved_agent_skill_repository::SavedAgentSkillRepository;
use crate::features::settings::SettingsService;
use crate::types::agent_skill::AgentSkillScope;
use crate::types::saved_agent_skill::{
    ListSavedAgentSkillsInput, SavedAgentSkillRecord, SkillSourceKind,
};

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

fn seed_skill(connection: &Connection, id: i64, name: &str) {
    connection
        .execute(
            "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, del, created_at, updated_at)
             VALUES (?1, ?2, 'global', NULL, '[]', 0, 1, 1)",
            params![id, name],
        )
        .expect("insert skill");
}

fn seed_label(
    connection: &Connection,
    id: i64,
    name: &str,
    workflow_skill: Option<&str>,
    del: i64,
) {
    connection
        .execute(
            "INSERT INTO project_labels (id, name, scope, project_id, color, workflow_skill, del)
             VALUES (?1, ?2, 'global', NULL, '#2563eb', ?3, ?4)",
            params![id, name, workflow_skill, del],
        )
        .expect("insert label");
}

fn seed_team_member(
    connection: &Connection,
    team_id: i64,
    team_del: i64,
    member_id: i64,
    member_del: i64,
) {
    connection
        .execute(
            "INSERT OR IGNORE INTO agent_teams (id, name, description, is_default, enable_leader, max_dispatch_rounds, del, created_at, updated_at)
             VALUES (?1, ?2, '', 0, 0, 6, ?3, 1, 1)",
            params![team_id, format!("Team-{team_id}"), team_del],
        )
        .expect("insert team");
    connection
        .execute(
            "INSERT INTO team_members (id, team_id, name, abbr, avatar_color, summary, tool_permission, instructions, sort_order, del, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'M', '#2563eb', '', 'read_write', '', 0, ?4, 1, 1)",
            params![member_id, team_id, format!("Member-{member_id}"), member_del],
        )
        .expect("insert member");
}

#[test]
fn load_ref_counts_returns_empty_map_for_empty_skills() {
    let connection = open_db();
    let counts = load_ref_counts_for_skills(&connection, &[]).expect("query");
    assert!(counts.is_empty());
}

#[test]
fn load_ref_counts_returns_zero_for_unreferenced_skill() {
    let connection = open_db();
    seed_skill(&connection, 1, "unused-skill");

    let counts = load_ref_counts_for_skills(&connection, &[(1, "unused-skill")]).expect("query");
    assert_eq!(counts.get(&1), Some(&0));
}

#[test]
fn load_ref_counts_deduplicates_label_skill_link_and_case_insensitive_workflow_skill() {
    let connection = open_db();
    seed_skill(&connection, 10, "TddFlow");
    seed_label(&connection, 100, "bug", Some("tddflow"), 0);
    connection
        .execute(
            "INSERT INTO label_skills (label_id, skill_id, sort_order) VALUES (100, 10, 0)",
            [],
        )
        .expect("link label_skill");

    let counts = load_ref_counts_for_skills(&connection, &[(10, "TddFlow")]).expect("query");
    assert_eq!(counts.get(&10), Some(&1));
}

#[test]
fn load_ref_counts_counts_workflow_skill_only_label_case_insensitively() {
    let connection = open_db();
    seed_skill(&connection, 11, "ReviewSkill");
    seed_label(&connection, 101, "review", Some("reviewskill"), 0);

    let counts = load_ref_counts_for_skills(&connection, &[(11, "ReviewSkill")]).expect("query");
    assert_eq!(counts.get(&11), Some(&1));
}

#[test]
fn load_ref_counts_excludes_soft_deleted_labels_members_and_teams() {
    let connection = open_db();
    seed_skill(&connection, 20, "Deploy");
    seed_label(&connection, 200, "deleted-link", None, 1);
    seed_label(&connection, 201, "deleted-wf", Some("deploy"), 1);
    connection
        .execute(
            "INSERT INTO label_skills (label_id, skill_id, sort_order) VALUES (200, 20, 0)",
            [],
        )
        .expect("link deleted label");
    seed_team_member(&connection, 50, 0, 500, 1);
    seed_team_member(&connection, 51, 1, 501, 0);
    connection
        .execute(
            "INSERT INTO team_member_skills (member_id, skill_id, requirement_kind, sort_order)
             VALUES (500, 20, 'required', 0), (501, 20, 'available', 0)",
            [],
        )
        .expect("link deleted team/member");

    let counts = load_ref_counts_for_skills(&connection, &[(20, "Deploy")]).expect("query");
    assert_eq!(counts.get(&20), Some(&0));
}

#[test]
fn load_ref_counts_sums_active_label_and_active_member_refs() {
    let connection = open_db();
    seed_skill(&connection, 30, "Refactor");
    seed_label(&connection, 300, "chore", None, 0);
    connection
        .execute(
            "INSERT INTO label_skills (label_id, skill_id, sort_order) VALUES (300, 30, 0)",
            [],
        )
        .expect("link label");
    seed_team_member(&connection, 60, 0, 600, 0);
    seed_team_member(&connection, 61, 0, 601, 0);
    connection
        .execute(
            "INSERT INTO team_member_skills (member_id, skill_id, requirement_kind, sort_order)
             VALUES (600, 30, 'required', 0), (601, 30, 'available', 0)",
            [],
        )
        .expect("link members");

    let counts = load_ref_counts_for_skills(&connection, &[(30, "Refactor")]).expect("query");
    assert_eq!(counts.get(&30), Some(&3));
}

#[test]
fn list_saved_agent_skills_populates_ref_count_end_to_end() {
    let connection = open_db();
    seed_skill(&connection, 40, "LintSkill");
    seed_skill(&connection, 41, "LonelySkill");
    seed_label(&connection, 400, "lint", Some("lintskill"), 0);
    seed_team_member(&connection, 70, 0, 700, 0);
    connection
        .execute(
            "INSERT INTO team_member_skills (member_id, skill_id, requirement_kind, sort_order)
             VALUES (700, 40, 'required', 0)",
            [],
        )
        .expect("link member");

    let service = SettingsService::new(
        AgentProfileRepository::new(&connection),
        ProjectLabelRepository::new(&connection),
        SavedAgentSkillRepository::new(&connection),
        ProjectRepository::new(&connection),
        ShellAgentCommandDetector::new(),
    );
    let response = service
        .list_saved_agent_skills(ListSavedAgentSkillsInput {
            scope: None,
            project_id: None,
        })
        .expect("list skills");
    let lint = response
        .skills
        .iter()
        .find(|s| s.id == 40)
        .expect("lint skill");
    let lonely = response
        .skills
        .iter()
        .find(|s| s.id == 41)
        .expect("lonely skill");
    assert_eq!(lint.ref_count, Some(2));
    assert_eq!(lonely.ref_count, Some(0));
    let lonely_json = serde_json::to_value(lonely).expect("serialize lonely");
    assert_eq!(lonely_json.get("refCount"), Some(&serde_json::json!(0)));
}

#[test]
fn saved_agent_skill_record_omits_ref_count_when_none() {
    let record = SavedAgentSkillRecord {
        id: 1,
        name: "demo".to_string(),
        scope: AgentSkillScope::Global,
        project_id: None,
        skill_paths: vec![],
        source_kind: SkillSourceKind::Local,
        source_origin: "local_manual".to_string(),
        source_url: None,
        managed_path: None,
        content_sha256: None,
        summary: String::new(),
        ref_count: None,
    };
    let json = serde_json::to_value(&record).expect("serialize");
    assert!(json.get("refCount").is_none());
}
