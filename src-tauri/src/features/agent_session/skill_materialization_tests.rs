use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection};
use tempfile::TempDir;

use super::service::AgentSessionService;
use super::skill_materialization::resolve_active_skills;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::db::saved_agent_skill_repository::{SaveDualTrackSkillInput, SavedAgentSkillRepository};
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::agent_skill::AgentSkillScope;
use crate::types::saved_agent_skill::{SavedAgentSkillPath, SkillSourceKind};

struct DummyHandle;
impl AgentSessionHandle for DummyHandle {
    fn send_message(
        &self,
        _: String,
        _: Vec<crate::types::agent_session::AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _: &str,
        _: crate::types::agent_session::AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_model(&self, _: String) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_effort(&self, _: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_mode(&self, _: &str) -> Result<(), AgentSessionError> {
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
        Some("thread-ok".into())
    }
}

pub(super) struct CapturingFactory {
    pub(super) fail: bool,
    pub(super) captured: Arc<Mutex<Vec<AgentSessionStartRequest>>>,
}

impl CapturingFactory {
    pub(super) fn new(fail: bool) -> Self {
        Self {
            fail,
            captured: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

impl AgentSessionProviderFactory for CapturingFactory {
    fn start(
        &self,
        request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        self.captured.lock().unwrap().push(request.clone());
        if self.fail {
            return Err(AgentSessionError::Other("forced start failure".into()));
        }
        Ok(StartedSession {
            handle: Arc::new(DummyHandle),
            thread_id: Some(format!("thread-{}", request.session_id)),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

pub(super) fn run_git(dir: &Path, args: &[&str], env: &[(String, String)]) -> String {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(dir);
    for (k, v) in env {
        cmd.env(k, v);
    }
    let out = cmd.output().expect("git");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).to_string()
}

pub(super) struct Env {
    pub(super) _root: TempDir,
    pub(super) data_dir: PathBuf,
    pub(super) repo_dir: PathBuf,
    pub(super) conn: Connection,
}

pub(super) fn setup_env() -> Env {
    let root = tempfile::tempdir().expect("tempdir");
    let data_dir = root.path().join(".redwhisk");
    fs::create_dir_all(&data_dir).unwrap();
    let repo_dir = root.path().join("repo");
    fs::create_dir_all(&repo_dir).unwrap();
    run_git(&repo_dir, &["init", "-b", "main"], &[]);
    run_git(&repo_dir, &["config", "user.name", "Test"], &[]);
    run_git(
        &repo_dir,
        &["config", "user.email", "t@redwhisk.local"],
        &[],
    );
    run_git(&repo_dir, &["commit", "--allow-empty", "-m", "init"], &[]);

    let db = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db.connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'RedWhisk', ?1, 1, 1)",
            params![repo_dir.to_string_lossy().to_string()],
        )
        .unwrap();
    for (id, agent_type) in [(1, "claude"), (2, "codex"), (3, "opencode"), (4, "grok")] {
        db.connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, display_mode, del)
                 VALUES (?1, ?2, ?2, ?2, 'global', NULL, 'full-access', 1, '', '', 'json', 0)",
                params![id, agent_type],
            )
            .unwrap();
    }
    Env {
        _root: root,
        data_dir,
        repo_dir,
        conn: db.connection,
    }
}

pub(super) fn make_svc(conn: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(conn),
        ProjectRepository::new(conn),
        AgentProfileRepository::new(conn),
        AgentSessionRepository::new(conn),
    )
}

pub(super) fn seed_managed_and_local_skills(env: &Env) -> (i64, i64) {
    let managed_dir = env.data_dir.join("skills/managed-a");
    fs::create_dir_all(&managed_dir).unwrap();
    fs::write(
        managed_dir.join("SKILL.md"),
        "---\nname: managed-a\ndescription: A\n---\n# A\n",
    )
    .unwrap();

    let opencode_dir = env._root.path().join("local/opencode/local-b");
    let fallback_dir = env._root.path().join("local/other/local-b");
    fs::create_dir_all(&opencode_dir).unwrap();
    fs::create_dir_all(&fallback_dir).unwrap();
    fs::write(
        opencode_dir.join("SKILL.md"),
        "---\nname: local-b\ndescription: OC\n---\n# OC\n",
    )
    .unwrap();
    fs::write(
        fallback_dir.join("SKILL.md"),
        "---\nname: local-b\ndescription: Other\n---\n# Other\n",
    )
    .unwrap();

    let repo = SavedAgentSkillRepository::new(&env.conn);
    let m = repo
        .save_dual_track_skill(SaveDualTrackSkillInput {
            id: None,
            name: "managed-a",
            scope: &AgentSkillScope::Global,
            project_id: None,
            skill_paths: &[],
            source_kind: SkillSourceKind::Managed,
            source_origin: "zip",
            source_url: None,
            managed_path: Some(&managed_dir.to_string_lossy()),
            content_sha256: Some("abc"),
            summary: "A",
        })
        .unwrap();
    let l = repo
        .save_skill(
            None,
            "local-b",
            &AgentSkillScope::Global,
            None,
            &[
                SavedAgentSkillPath {
                    agent_type: AgentType::Grok,
                    path: fallback_dir.join("SKILL.md").to_string_lossy().into(),
                },
                SavedAgentSkillPath {
                    agent_type: AgentType::OpenCode,
                    path: opencode_dir.join("SKILL.md").to_string_lossy().into(),
                },
            ],
        )
        .unwrap();
    (m.id, l.id)
}

#[test]
fn resolve_active_skills_deduplicates_ignores_deleted_and_prefers_matching_agent_path() {
    let env = setup_env();
    let (m_id, l_id) = seed_managed_and_local_skills(&env);
    env.conn
        .execute(
            "UPDATE saved_agent_skills SET del = 1 WHERE id = ?1",
            params![l_id],
        )
        .unwrap();

    let resolved = resolve_active_skills(
        &env.conn,
        &[m_id, m_id, l_id, 999],
        Some("managed-a"),
        &AgentType::OpenCode,
    )
    .unwrap();
    assert_eq!(resolved.len(), 1);
    assert_eq!(resolved[0].skill_id, Some(m_id));

    env.conn
        .execute(
            "UPDATE saved_agent_skills SET del = 0 WHERE id = ?1",
            params![l_id],
        )
        .unwrap();
    let resolved2 = resolve_active_skills(&env.conn, &[l_id], None, &AgentType::OpenCode).unwrap();
    assert!(resolved2[0].source_dir.ends_with("local/opencode/local-b"));
    let resolved_fallback =
        resolve_active_skills(&env.conn, &[l_id], None, &AgentType::DeepSeek).unwrap();
    assert!(resolved_fallback[0]
        .source_dir
        .ends_with("local/other/local-b"));
}
