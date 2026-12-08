use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::issue_activity_tests::{
    create_git_repo, open_db, seed_two_projects, service, write_sleep_script,
};
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionError, AgentSessionHandle,
};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::index::AgentSkillIndex;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, SendAgentMessageInput,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::agent_skill::{AgentSkillRecord, AgentSkillRefreshStatus, AgentSkillScope};

#[derive(Default)]
struct SpyHandleState {
    sent: Vec<(String, AgentMessageDispatchContext)>,
    steered: Vec<(String, AgentMessageDispatchContext)>,
}

struct SpySkillHandle {
    cwd: Option<String>,
    calls: Arc<Mutex<SpyHandleState>>,
}

impl AgentSessionHandle for SpySkillHandle {
    fn send_message(
        &self,
        _text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        panic!("expected send_message_with_context");
    }
    fn send_message_with_context(
        &self,
        text: String,
        _attachments: Vec<AgentMessageAttachment>,
        context: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        self.calls.lock().expect("spy").sent.push((text, context));
        Ok(())
    }
    fn steer_turn(
        &self,
        _text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        panic!("expected steer_turn_with_context");
    }
    fn steer_turn_with_context(
        &self,
        text: String,
        _attachments: Vec<AgentMessageAttachment>,
        context: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        self.calls
            .lock()
            .expect("spy")
            .steered
            .push((text, context));
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _request_id: &str,
        _decision: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_model(&self, _model_id: String) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_effort(&self, _effort: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_mode(&self, _mode_id: &str) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        Ok(Vec::new())
    }
    fn list_modes(&self) -> Vec<AgentMode> {
        Vec::new()
    }
    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        Ok(Vec::new())
    }
    fn shutdown(&self) {}
    fn thread_id(&self) -> Option<String> {
        Some("thr-spy".into())
    }
    fn last_known_cwd(&self) -> Option<String> {
        self.cwd.clone()
    }
}

#[test]
fn issue_activity_send_and_steer_resolve_cold_worktree_skills_and_keep_raw_standalone_title() {
    let temp = tempdir().expect("tempdir");
    let data_dir = temp.path().join("data");
    let repo_a = temp.path().join("repo-a");
    let repo_b = temp.path().join("repo-b");
    let worktree_dir = temp.path().join("wt-branch");
    create_git_repo(&repo_a);
    create_git_repo(&repo_b);
    fs::create_dir_all(worktree_dir.join(".agents/skills/wt-skill")).expect("wt skill dir");
    fs::write(
        worktree_dir.join(".agents/skills/wt-skill/SKILL.md"),
        "---\ndescription: Worktree skill\n---\n",
    )
    .expect("wt skill");
    fs::create_dir_all(worktree_dir.join(".agents/skills/hidden")).expect("hidden dir");
    fs::write(
        worktree_dir.join(".agents/skills/hidden/SKILL.md"),
        "---\nuser-invocable: false\n---\n",
    )
    .expect("hidden skill");
    fs::create_dir_all(worktree_dir.join(".claude/skills/claude-only")).expect("claude dir");
    fs::write(
        worktree_dir.join(".claude/skills/claude-only/SKILL.md"),
        "---\ndescription: Claude only\n---\n",
    )
    .expect("claude skill");

    let script = temp.path().join("fake-tui.sh");
    write_sleep_script(&script);
    let db = open_db(&data_dir);
    seed_two_projects(&db.connection, &repo_a, &repo_b, &script);

    db.connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               workspace_mode, worktree_owner, log_path, list_inserted_at,
               last_active_at, started_at, del, display_mode, title_source
             ) VALUES (
               910, 1, 10, NULL, 101, 'thr-910',
               'running', 'none', ?1, 'codex', '',
               'worktree', 'redwhisk', '/tmp/s910.log', 1,
               1, 1, 0, 'json', 'placeholder'
             )",
            params![repo_a.to_string_lossy().to_string()],
        )
        .expect("insert standalone session");

    let registry = AgentSessionRegistry::new();
    let calls = Arc::new(Mutex::new(SpyHandleState::default()));
    registry.register(
        1,
        910,
        Arc::new(SpySkillHandle {
            cwd: Some(worktree_dir.to_string_lossy().into_owned()),
            calls: Arc::clone(&calls),
        }),
    );

    let skill_index = AgentSkillIndex::default();
    let svc = service(&db.connection);
    let raw_prompt = "Apply $wt-skill $hidden $claude-only";
    let (title_updated, has_issue) = svc
        .send_agent_message(
            SendAgentMessageInput {
                project_id: 1,
                session_id: 910,
                message: raw_prompt.into(),
                attachments: Vec::new(),
            },
            &registry,
            &skill_index,
        )
        .expect("send with cold worktree");
    assert!(title_updated);
    assert!(!has_issue);

    let session_after = AgentSessionRepository::new(&db.connection)
        .find_by_id(910)
        .expect("find session")
        .expect("session exists");
    assert_eq!(session_after.title.as_deref(), Some(raw_prompt));

    db.connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               workspace_mode, worktree_owner, log_path, list_inserted_at,
               last_active_at, started_at, del, display_mode, title_source
             ) VALUES (
               911, 1, 11, NULL, 101, 'thr-911',
               'running', 'none', ?1, 'codex', '',
               'worktree', 'redwhisk', '/tmp/s911.log', 1,
               1, 1, 0, 'json', 'placeholder'
             )",
            params![worktree_dir.to_string_lossy().to_string()],
        )
        .expect("insert fallback session");
    registry.register(
        1,
        911,
        Arc::new(SpySkillHandle {
            cwd: Some("   ".into()),
            calls: Arc::clone(&calls),
        }),
    );
    svc.steer_agent_turn(
        SendAgentMessageInput {
            project_id: 1,
            session_id: 911,
            message: "Steer with $wt-skill".into(),
            attachments: Vec::new(),
        },
        &registry,
        &skill_index,
    )
    .expect("steer fallback working_dir");

    let recorded = calls.lock().expect("calls");
    assert_eq!(recorded.sent.len(), 1);
    assert_eq!(recorded.sent[0].0, raw_prompt);
    assert_eq!(recorded.sent[0].1.resolved_skills.len(), 1);
    assert_eq!(recorded.sent[0].1.resolved_skills[0].name, "wt-skill");
    assert!(recorded.sent[0].1.resolved_skills[0]
        .path
        .contains("wt-skill/SKILL.md"));

    assert_eq!(recorded.steered.len(), 1);
    assert_eq!(recorded.steered[0].0, "Steer with $wt-skill");
    assert_eq!(recorded.steered[0].1.resolved_skills.len(), 1);
    assert_eq!(recorded.steered[0].1.resolved_skills[0].name, "wt-skill");
}

fn write_codex_skill(workspace: &Path, name: &str, contents: &str) {
    let dir = workspace.join(".agents/skills").join(name);
    fs::create_dir_all(&dir).expect("create skill dir");
    fs::write(dir.join("SKILL.md"), contents).expect("write skill");
}

fn setup_two_project_db(temp_root: &Path) -> (PathBuf, crate::db::connection::Database) {
    let data_dir = temp_root.join("data");
    let repo_a = temp_root.join("repo-a");
    let repo_b = temp_root.join("repo-b");
    create_git_repo(&repo_a);
    create_git_repo(&repo_b);
    let script = temp_root.join("fake-tui.sh");
    write_sleep_script(&script);
    let db = open_db(&data_dir);
    seed_two_projects(&db.connection, &repo_a, &repo_b, &script);
    (repo_a, db)
}

fn insert_standalone_json_session(conn: &Connection, id: i64, number: i64, working_dir: &Path) {
    let log_path = format!("/tmp/s{id}.log");
    let provider_session_id = format!("thr-{id}");
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, issue_id, agent_profile_id, provider_session_id,
           status, attention, working_dir, command_snapshot, prompt_snapshot,
           workspace_mode, worktree_owner, log_path, list_inserted_at,
           last_active_at, started_at, del, display_mode, title_source
         ) VALUES (
           ?1, 1, ?2, NULL, 101, ?3,
           'running', 'none', ?4, 'codex', '',
           'worktree', 'redwhisk', ?5, 1,
           1, 1, 0, 'json', 'placeholder'
         )",
        params![
            id,
            number,
            provider_session_id,
            working_dir.to_string_lossy().to_string(),
            log_path,
        ],
    )
    .expect("insert standalone session");
}

#[test]
fn issue_activity_main_repo_working_dir_uses_project_skills_and_keeps_worktree_idle() {
    let temp = tempdir().expect("tempdir");
    let (repo_a, db) = setup_two_project_db(temp.path());
    write_codex_skill(&repo_a, "disk-only", "---\ndescription: Disk only\n---\n");

    let skill_index = AgentSkillIndex::default();
    skill_index.replace_project(
        1,
        vec![AgentSkillRecord {
            name: "proj-cached".into(),
            path: repo_a
                .join(".agents/skills/proj-cached/SKILL.md")
                .to_string_lossy()
                .into_owned(),
            agent_type: AgentType::Codex,
            scope: AgentSkillScope::Project,
            project_id: Some(1),
            source_root: repo_a.join(".agents/skills").to_string_lossy().into_owned(),
            description: Some("Cached project skill".into()),
            user_invocable: true,
            disable_model_invocation: false,
            overrides_global: false,
        }],
    );

    insert_standalone_json_session(&db.connection, 912, 12, &repo_a);
    let registry = AgentSessionRegistry::new();
    let calls = Arc::new(Mutex::new(SpyHandleState::default()));
    registry.register(
        1,
        912,
        Arc::new(SpySkillHandle {
            cwd: None,
            calls: Arc::clone(&calls),
        }),
    );

    service(&db.connection)
        .send_agent_message(
            SendAgentMessageInput {
                project_id: 1,
                session_id: 912,
                message: "Use $proj-cached and $disk-only".into(),
                attachments: Vec::new(),
            },
            &registry,
            &skill_index,
        )
        .expect("send on main repo working_dir");

    assert_eq!(
        skill_index.worktree_status(1, &repo_a.to_string_lossy()),
        AgentSkillRefreshStatus::Idle
    );
    let recorded = calls.lock().expect("calls");
    assert_eq!(recorded.sent.len(), 1);
    let names: Vec<&str> = recorded.sent[0]
        .1
        .resolved_skills
        .iter()
        .map(|s| s.name.as_str())
        .collect();
    assert_eq!(names, vec!["proj-cached"]);
}

#[test]
fn issue_activity_ready_worktree_skips_rescan_on_follow_up_send_and_steer() {
    let temp = tempdir().expect("tempdir");
    let (_repo_a, db) = setup_two_project_db(temp.path());
    let worktree_dir = temp.path().join("wt-ready");
    write_codex_skill(
        &worktree_dir,
        "wt-skill",
        "---\ndescription: Worktree skill\n---\n",
    );

    insert_standalone_json_session(&db.connection, 911, 11, &worktree_dir);
    let registry = AgentSessionRegistry::new();
    let calls = Arc::new(Mutex::new(SpyHandleState::default()));
    registry.register(
        1,
        911,
        Arc::new(SpySkillHandle {
            cwd: None,
            calls: Arc::clone(&calls),
        }),
    );

    let skill_index = AgentSkillIndex::default();
    let svc = service(&db.connection);
    svc.send_agent_message(
        SendAgentMessageInput {
            project_id: 1,
            session_id: 911,
            message: "Apply $wt-skill".into(),
            attachments: Vec::new(),
        },
        &registry,
        &skill_index,
    )
    .expect("first send warms worktree");
    assert_eq!(
        skill_index.worktree_status(1, &worktree_dir.to_string_lossy()),
        AgentSkillRefreshStatus::Ready
    );

    write_codex_skill(
        &worktree_dir,
        "late-skill",
        "---\ndescription: Late skill\n---\n",
    );
    svc.send_agent_message(
        SendAgentMessageInput {
            project_id: 1,
            session_id: 911,
            message: "Retry $wt-skill $late-skill".into(),
            attachments: Vec::new(),
        },
        &registry,
        &skill_index,
    )
    .expect("follow-up send reuses ready cache");
    svc.steer_agent_turn(
        SendAgentMessageInput {
            project_id: 1,
            session_id: 911,
            message: "Steer $wt-skill $late-skill".into(),
            attachments: Vec::new(),
        },
        &registry,
        &skill_index,
    )
    .expect("steer reuses ready cache");

    let recorded = calls.lock().expect("calls");
    assert_eq!(recorded.sent.len(), 2);
    let send_names: Vec<&str> = recorded.sent[1]
        .1
        .resolved_skills
        .iter()
        .map(|s| s.name.as_str())
        .collect();
    assert_eq!(send_names, vec!["wt-skill"]);

    assert_eq!(recorded.steered.len(), 1);
    let steer_names: Vec<&str> = recorded.steered[0]
        .1
        .resolved_skills
        .iter()
        .map(|s| s.name.as_str())
        .collect();
    assert_eq!(steer_names, vec!["wt-skill"]);
}
