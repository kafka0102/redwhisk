use rusqlite::{params, Connection};

use super::{NewSkillDeliveryReceipt, SkillDeliveryMode, SkillDeliveryReceiptRepository};
use crate::db::migrations::MigrationRunner;
use crate::db::saved_agent_skill_repository::{SaveDualTrackSkillInput, SavedAgentSkillRepository};
use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::AgentSkillScope;
use crate::types::saved_agent_skill::{SavedAgentSkillPath, SkillSourceKind};

fn open_migrated_db() -> Connection {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
}

fn seed_session(connection: &Connection, session_id: i64) {
    connection
        .execute(
            "INSERT OR IGNORE INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
            [],
        )
        .expect("insert project");
    connection
        .execute(
            "INSERT OR IGNORE INTO agent_profiles (id, name, agent_type, command, scope)
             VALUES (1, 'Codex', 'codex', 'codex', 'global')",
            [],
        )
        .expect("insert profile");
    connection
        .execute(
            "INSERT INTO agent_sessions (
                id, project_id, issue_id, agent_profile_id, status, attention,
                working_dir, command_snapshot, prompt_snapshot, log_path,
                last_active_at, started_at, number
             ) VALUES (?1, 1, NULL, 1, 'running', 'none', '/tmp/redwhisk', 'codex', '', '/tmp/s.log', 1, 1, ?1)",
            params![session_id],
        )
        .expect("insert session");
}

#[test]
fn inserts_and_lists_receipts_in_insertion_order_and_cascades_on_session_delete() {
    let connection = open_migrated_db();
    seed_session(&connection, 101);
    seed_session(&connection, 102);

    let repo = SkillDeliveryReceiptRepository::new(&connection);
    let inserted = repo
        .insert_receipts(
            101,
            &[
                NewSkillDeliveryReceipt {
                    skill_id: Some(7),
                    source_kind: SkillSourceKind::Managed,
                    skill_name: "alpha",
                    delivery_mode: SkillDeliveryMode::PointerCli,
                    materialized_path: Some("/data/runtime/sessions/session-101/claude-plugin"),
                    byte_size: 2048,
                    content_sha256: "sha-alpha",
                    verified: true,
                },
                NewSkillDeliveryReceipt {
                    skill_id: Some(8),
                    source_kind: SkillSourceKind::Local,
                    skill_name: "beta",
                    delivery_mode: SkillDeliveryMode::WorktreeNativeFallback,
                    materialized_path: Some("/wt/.opencode/skills/beta/SKILL.md"),
                    byte_size: 512,
                    content_sha256: "sha-beta",
                    verified: false,
                },
            ],
            5000,
        )
        .expect("insert receipts");

    assert_eq!(inserted.len(), 2);
    assert!(inserted[0].id < inserted[1].id);
    assert_eq!(inserted[0].source_kind, SkillSourceKind::Managed);
    assert_eq!(inserted[0].delivery_mode, SkillDeliveryMode::PointerCli);
    assert!(inserted[0].verified);

    let listed = repo.list_by_session_id(101).expect("list session 101");
    assert_eq!(listed, inserted);
    assert!(repo
        .list_by_session_id(102)
        .expect("list session 102")
        .is_empty());

    connection
        .execute("DELETE FROM agent_sessions WHERE id = 101", [])
        .expect("delete session 101");
    assert!(repo
        .list_by_session_id(101)
        .expect("after cascade")
        .is_empty());
}

#[test]
fn rejects_invalid_delivery_mode_via_check_constraint() {
    let connection = open_migrated_db();
    seed_session(&connection, 201);

    let err = connection
        .execute(
            "INSERT INTO skill_delivery_receipts (
                session_id, skill_id, source_kind, skill_name, delivery_mode, created_at
             ) VALUES (201, 1, 'local', 'demo', 'unsupported_mode', 1000)",
            [],
        )
        .expect_err("invalid delivery_mode must fail CHECK constraint");
    assert!(err.to_string().contains("CHECK constraint"));
}

#[test]
fn saved_agent_skill_repository_persists_and_updates_dual_track_fields() {
    let connection = open_migrated_db();
    let repo = SavedAgentSkillRepository::new(&connection);

    let managed = repo
        .save_dual_track_skill(SaveDualTrackSkillInput {
            id: None,
            name: "managed-skill".to_string().as_str(),
            scope: &AgentSkillScope::Global,
            project_id: None,
            skill_paths: &[],
            source_kind: SkillSourceKind::Managed,
            source_origin: "git",
            source_url: Some("https://github.com/acme/skills/tree/main/managed-skill"),
            managed_path: Some("/data/skills/managed-skill"),
            content_sha256: Some("sha-v1"),
            summary: "Managed summary",
        })
        .expect("save managed skill");

    assert_eq!(managed.source_kind, SkillSourceKind::Managed);
    assert_eq!(managed.source_origin, "git");
    assert_eq!(
        managed.source_url.as_deref(),
        Some("https://github.com/acme/skills/tree/main/managed-skill")
    );
    assert_eq!(
        managed.managed_path.as_deref(),
        Some("/data/skills/managed-skill")
    );
    assert_eq!(managed.content_sha256.as_deref(), Some("sha-v1"));
    assert_eq!(managed.summary, "Managed summary");

    let local = repo
        .save_skill(
            None,
            "local-skill",
            &AgentSkillScope::Global,
            None,
            &[SavedAgentSkillPath {
                agent_type: AgentType::Codex,
                path: "/home/me/.codex/skills/local-skill/SKILL.md".to_string(),
            }],
        )
        .expect("save legacy local skill");
    assert_eq!(local.source_kind, SkillSourceKind::Local);
    assert_eq!(local.source_origin, "local_scan");
    assert_eq!(local.summary, "");

    let updated = repo
        .update_managed_content_metadata(managed.id, "sha-v2", "Updated summary")
        .expect("update metadata")
        .expect("row exists");
    assert_eq!(updated.content_sha256.as_deref(), Some("sha-v2"));
    assert_eq!(updated.summary, "Updated summary");

    assert!(repo
        .find_active_by_lower_name("MANAGED-SKILL", None)
        .expect("find by lower name")
        .is_some());
    assert_eq!(
        repo.find_skills_by_ids(&[managed.id, local.id])
            .expect("find by ids")
            .len(),
        2
    );
}
