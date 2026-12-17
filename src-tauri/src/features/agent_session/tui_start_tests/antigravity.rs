//! Antigravity TUI 启动、会话 ID 捕获/补查与重启续接集成测试。

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use chrono::{SecondsFormat, Utc};
use rusqlite::Connection;
use tempfile::TempDir;

use super::*;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::features::agent_session::display_mode_switch::NativeSessionHomes;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, ResumeAgentSessionInput,
    SwitchAgentSessionDisplayModeInput,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::errors::CommandErrorCode;

struct AntigravityEnv {
    _temp_dir: TempDir,
    home_dir: PathBuf,
    data_dir: PathBuf,
    repo_dir: PathBuf,
    script: PathBuf,
    database: crate::db::connection::Database,
}

impl AntigravityEnv {
    fn new(mode: &str, dangerous: i64) -> Self {
        let temp_dir = tempdir().expect("temp");
        let home_dir = temp_dir.path().to_path_buf();
        let data_dir = home_dir.join(".redwhisk");
        fs::create_dir_all(&data_dir).expect("create data dir");
        let repo_dir = home_dir.join("repo");
        create_git_repo(&repo_dir);
        let script = home_dir.join("fake-agy.sh");
        write_sleep_script(&script);
        let database = open_db(&data_dir);
        seed_antigravity_tui_profile(
            &database.connection,
            &repo_dir.to_string_lossy(),
            &script.to_string_lossy(),
            mode,
            dangerous,
        );
        Self {
            _temp_dir: temp_dir,
            home_dir,
            data_dir,
            repo_dir,
            script,
            database,
        }
    }

    fn write_summary(&self, conversation_id: &str) {
        let cli_dir = self.home_dir.join(".gemini").join("antigravity-cli");
        fs::create_dir_all(&cli_dir).expect("create antigravity cli dir");
        let conn = Connection::open(cli_dir.join("conversation_summaries.db")).expect("open db");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS conversation_summaries (
                conversation_id TEXT PRIMARY KEY,
                summary TEXT NOT NULL,
                workspace_uris TEXT NOT NULL,
                last_modified_time TEXT NOT NULL
            );",
        )
        .expect("create table");
        let canonical =
            fs::canonicalize(&self.repo_dir).unwrap_or_else(|_| self.repo_dir.to_path_buf());
        let uris_json = serde_json::json!([format!("file://{}", canonical.display())]).to_string();
        let modified = Utc::now().to_rfc3339_opts(SecondsFormat::Micros, true);
        conn.execute(
            "INSERT OR REPLACE INTO conversation_summaries
               (conversation_id, summary, workspace_uris, last_modified_time)
             VALUES (?1, 'Antigravity task', ?2, ?3)",
            params![conversation_id, uris_json, modified],
        )
        .expect("insert summary");
    }

    fn start_tui(&self, pty: &PtySessionManager, prompt: &str) -> i64 {
        let svc = service(&self.database.connection);
        svc.start_agent_session_with_runtime(
            &self.data_dir,
            StartAgentSessionInput {
                model: None,
                project_id: 1,
                issue_id: 11,
                agent_profile_id: 101,
                prompt_snapshot: prompt.to_string(),
                workflow_skill_name: None,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                ..Default::default()
            },
            pty,
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
        )
        .expect("start antigravity tui session")
        .session_id
    }

    fn seed_stopped_session(&self, command_snapshot: &str, started_at: i64) -> i64 {
        self.database
            .connection
            .execute("UPDATE issues SET status = 'running' WHERE id = 11", [])
            .expect("mark running");
        let log_path = format!("{}/session-antigravity-tui.log", self.repo_dir.display());
        self.database
            .connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
                   status, attention, working_dir, command_snapshot, prompt_snapshot, log_path,
                   last_active_at, started_at, display_mode, del
                 ) VALUES (
                   55, 1, 1, 11, NULL, 101, NULL,
                   'stopped', 'none', ?1, ?2, '', ?3,
                   ?4, ?4, 'tui', 0
                 )",
                params![
                    self.repo_dir.to_string_lossy(),
                    command_snapshot,
                    log_path,
                    started_at
                ],
            )
            .expect("seed stopped session");
        55
    }
}

fn seed_antigravity_tui_profile(
    connection: &Connection,
    repo_path: &str,
    command: &str,
    mode: &str,
    dangerous: i64,
) {
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'Demo', ?1, 1, 1)",
            params![repo_path],
        )
        .expect("project");
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               101, 'Antigravity', 'antigravity', ?1, 'project', 1, ?2, ?3,
               '', '', 0, 'tui', 1
             )",
            params![command, mode, dangerous],
        )
        .expect("antigravity profile");
    connection
        .execute(
            "INSERT INTO issues (
               id, project_id, number, title, description, status, created_at, updated_at, del
             ) VALUES (11, 1, 1, 'Issue One', 'desc', 'backlog', 1, 1, 0)",
            [],
        )
        .expect("issue");
}

#[derive(Default)]
struct RecordingFactory {
    resume_thread_ids: Mutex<Vec<Option<String>>>,
}

struct StubHandle(String);

impl AgentSessionProviderFactory for RecordingFactory {
    fn start(
        &self,
        request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        self.resume_thread_ids
            .lock()
            .expect("lock")
            .push(request.resume_thread_id.clone());
        Ok(StartedSession {
            handle: Arc::new(StubHandle(
                request.resume_thread_id.clone().unwrap_or_default(),
            )),
            thread_id: request.resume_thread_id,
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

impl AgentSessionHandle for StubHandle {
    fn send_message(
        &self,
        _: String,
        _: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _: &str,
        _: AgentPermissionDecision,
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
        Some(self.0.clone())
    }
}

#[test]
fn restart_reopens_antigravity_tui_session_with_backfilled_provider_session_id() {
    let env = AntigravityEnv::new("full-access", 1);
    let (_pty_guard, pty) = test_pty();
    let provider_session_id = "0f4c5e12-9a3b-4d70-8c21-7a9b6e3f1042";

    let session_id = env.start_tui(&pty, "hello from antigravity issue");
    env.write_summary(provider_session_id);

    let svc = service(&env.database.connection);
    let session = AgentSessionRepository::new(&env.database.connection)
        .find_by_id(session_id)
        .expect("find")
        .expect("session");
    let captured =
        crate::features::agent_session::service::backfill_missing_tui_provider_session_id(
            &svc,
            &env.data_dir,
            &session,
            &AgentType::Antigravity,
        )
        .expect("backfill antigravity provider session id");
    assert_eq!(captured, provider_session_id);

    let _ = pty.kill_and_wait(session_id);
    env.database
        .connection
        .execute(
            "UPDATE agent_sessions SET status = 'stopped' WHERE id = ?1",
            params![session_id],
        )
        .expect("mark stopped");

    let resumed = svc
        .resume_agent_session(
            &env.data_dir,
            ResumeAgentSessionInput {
                project_id: 1,
                session_id,
                reopen_completed: false,
                workspace_branch: None,
            },
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
            &pty,
        )
        .expect("antigravity tui session must resume after restart");

    assert_eq!(resumed.session_id, session_id);
    assert_eq!(resumed.thread_id, provider_session_id);
    assert!(pty.contains(session_id));
    let _ = pty.kill(session_id);
}

#[test]
fn start_runtime_tui_antigravity_captures_provider_session_id_in_background() {
    let env = AntigravityEnv::new("auto", 0);
    let (_pty_guard, pty) = test_pty();
    let provider_session_id = "bg-capture-1111-2222-3333-444444444444";

    let session_id = env.start_tui(&pty, "background capture");
    env.write_summary(provider_session_id);

    let deadline = Instant::now() + crate::agent::test_support::PTY_PROBE_TIMEOUT;
    let repository = AgentSessionRepository::new(&env.database.connection);
    let mut persisted = None;
    while Instant::now() < deadline {
        persisted = repository
            .find_by_id(session_id)
            .expect("find")
            .and_then(|record| record.provider_session_id);
        if persisted.as_deref() == Some(provider_session_id) {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let _ = pty.kill(session_id);
    assert_eq!(persisted.as_deref(), Some(provider_session_id));
}

#[test]
fn resume_agent_session_backfills_missing_antigravity_provider_session_id() {
    let env = AntigravityEnv::new("full-access", 1);
    let (_pty_guard, pty) = test_pty();
    let provider_session_id = "resume-backfill-aaaa-bbbb-cccccccccccc";
    let session_id = env.seed_stopped_session(
        &format!("{} --dangerously-skip-permissions", env.script.display()),
        Utc::now().timestamp_millis(),
    );
    env.write_summary(provider_session_id);

    let svc = service(&env.database.connection);
    let resumed = svc
        .resume_agent_session(
            &env.data_dir,
            ResumeAgentSessionInput {
                project_id: 1,
                session_id,
                reopen_completed: false,
                workspace_branch: None,
            },
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
            &pty,
        )
        .expect("resume should backfill missing provider session id");

    assert_eq!(resumed.session_id, session_id);
    assert_eq!(resumed.thread_id, provider_session_id);
    let persisted = AgentSessionRepository::new(&env.database.connection)
        .find_by_id(session_id)
        .expect("find")
        .expect("session");
    assert_eq!(
        persisted.provider_session_id.as_deref(),
        Some(provider_session_id)
    );
    let _ = pty.kill(session_id);
}

#[test]
fn resume_agent_session_rejects_antigravity_when_summaries_db_has_no_match() {
    let env = AntigravityEnv::new("full-access", 1);
    let (_pty_guard, pty) = test_pty();
    let session_id =
        env.seed_stopped_session(&env.script.to_string_lossy(), Utc::now().timestamp_millis());

    let svc = service(&env.database.connection);
    let error = svc
        .resume_agent_session(
            &env.data_dir,
            ResumeAgentSessionInput {
                project_id: 1,
                session_id,
                reopen_completed: false,
                workspace_branch: None,
            },
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
            &pty,
        )
        .expect_err("missing summaries match must reject resume");

    assert_eq!(error.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(error.reason.as_deref(), Some("missingResumeSessionId"));
    assert!(!pty.contains(session_id));
}

#[test]
fn switch_display_mode_backfills_missing_antigravity_provider_session_id() {
    let env = AntigravityEnv::new("full-access", 1);
    let (_pty_guard, pty) = test_pty();
    let provider_session_id = "switch-backfill-5555-6666-777777777777";
    let session_id =
        env.seed_stopped_session(&env.script.to_string_lossy(), Utc::now().timestamp_millis());
    env.write_summary(provider_session_id);

    let factory = RecordingFactory::default();
    let result = service(&env.database.connection)
        .switch_agent_session_display_mode(
            &env.data_dir,
            SwitchAgentSessionDisplayModeInput {
                project_id: 1,
                session_id,
            },
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
            &pty,
            &factory,
            NativeSessionHomes {
                codex_home: None,
                user_home: Some(&env.home_dir),
            },
        )
        .expect("switch should backfill antigravity provider session id");

    assert_eq!(result.display_mode, "json");
    assert_eq!(result.provider_session_id, provider_session_id);
    let record = AgentSessionRepository::new(&env.database.connection)
        .find_by_id(session_id)
        .expect("find")
        .expect("session");
    assert_eq!(
        record.provider_session_id.as_deref(),
        Some(provider_session_id)
    );
    assert_eq!(
        factory.resume_thread_ids.lock().expect("lock").as_slice(),
        &[Some(provider_session_id.to_string())]
    );
}

#[test]
fn start_runtime_tui_antigravity_command_snapshots_cover_modes_and_dangerous() {
    let cases = [
        ("plan", 0, "--mode plan"),
        ("auto", 0, "--mode auto"),
        ("accept-edits", 0, "--mode accept-edits"),
        ("auto", 1, "--dangerously-skip-permissions"),
    ];

    for (mode, dangerous, expected_suffix) in cases {
        let env = AntigravityEnv::new(mode, dangerous);
        let (_pty_guard, pty) = test_pty();
        let session_id = env.start_tui(&pty, &format!("hello {mode}"));

        assert!(session_id > 0);
        assert!(pty.contains(session_id));
        let record = AgentSessionRepository::new(&env.database.connection)
            .find_by_id(session_id)
            .expect("find")
            .expect("session");
        assert_eq!(record.display_mode, "tui");
        assert_eq!(record.status, AgentSessionStatus::Running);
        assert_eq!(
            record.command_snapshot,
            format!("{} {expected_suffix}", env.script.display())
        );
        assert!(
            !record.command_snapshot.contains(" acp")
                && !record.command_snapshot.contains(" -p")
                && !record.command_snapshot.contains("--output-format")
        );
        let _ = pty.kill(session_id);
    }
}
