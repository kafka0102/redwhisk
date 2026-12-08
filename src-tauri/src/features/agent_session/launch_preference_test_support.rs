use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use rusqlite::{params, Connection};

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
use crate::features::agent_session::service::AgentSessionService;
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};

pub(super) struct FakeFactory {
    pub(super) fail_start: bool,
}

impl AgentSessionProviderFactory for FakeFactory {
    fn start(
        &self,
        _request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        if self.fail_start {
            return Err(AgentSessionError::Protocol("boom".to_string()));
        }
        Ok(StartedSession {
            handle: Arc::new(FakeHandle),
            thread_id: Some("thread-launch-pref-1".to_string()),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

struct FakeHandle;

impl AgentSessionHandle for FakeHandle {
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
        Some("thread-launch-pref-1".to_string())
    }
}

pub(super) struct TestEnvGuard(Vec<(&'static str, Option<OsString>)>);

impl TestEnvGuard {
    pub(super) fn set(vars: &[(&'static str, &Path)]) -> Self {
        let mut saved = Vec::with_capacity(vars.len());
        for (key, value) in vars {
            saved.push((*key, std::env::var_os(key)));
            std::env::set_var(key, value);
        }
        Self(saved)
    }
}

impl Drop for TestEnvGuard {
    fn drop(&mut self) {
        for (key, prev) in self.0.drain(..) {
            match prev {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }
    }
}

pub(super) fn create_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo");
    for args in [
        vec!["init"],
        vec!["config", "user.email", "redwhisk@example.test"],
        vec!["config", "user.name", "RedWhisk Test"],
        vec!["checkout", "-b", "main"],
    ] {
        let out = Command::new("git")
            .args(&args)
            .current_dir(repo_dir)
            .output()
            .expect("git");
        assert!(out.status.success());
    }
    fs::write(repo_dir.join("README.md"), "base\n").expect("write readme");
    for args in [vec!["add", "README.md"], vec!["commit", "-m", "initial"]] {
        let out = Command::new("git")
            .args(&args)
            .current_dir(repo_dir)
            .output()
            .expect("git");
        assert!(out.status.success());
    }
}

pub(super) fn write_sleep_script(path: &Path) {
    fs::write(path, "#!/bin/sh\nsleep 5\n").expect("write script");
    let mut perms = fs::metadata(path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).expect("chmod");
}

pub(super) fn open_db(data_dir: &Path) -> crate::db::connection::Database {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
}

pub(super) fn seed_project_and_profiles(conn: &Connection, repo: &Path, tui_script: &Path) {
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', ?1, 1, 1)",
        params![repo.to_string_lossy().to_string()],
    )
    .expect("insert project");
    conn.execute(
        "INSERT INTO agent_profiles (
           id, name, agent_type, command, scope, project_id, mode, dangerous,
           default_skill, prompt_template, del, display_mode, enabled
         ) VALUES
           (101, 'Codex JSON', 'codex', 'codex', 'project', 1, 'full-access', 1, '', '', 0, 'json', 1),
           (102, 'Codex TUI', 'codex', ?1, 'project', 1, 'full-access', 1, '', '', 0, 'tui', 1),
           (103, 'DeepSeek JSON', 'deepseek', 'deepseek', 'project', 1, 'default', 0, '', '', 0, 'json', 1)",
        params![tui_script.to_string_lossy().to_string()],
    )
    .expect("insert profiles");
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (11, 1, 1, 'Issue One', '', 'backlog', 1, 1, 0)",
        [],
    )
    .expect("insert issue");
}

pub(super) fn build_service(connection: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
        AgentProfileRepository::new(connection),
        AgentSessionRepository::new(connection),
    )
}
