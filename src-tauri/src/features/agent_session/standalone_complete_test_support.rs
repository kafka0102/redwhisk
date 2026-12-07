use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection};

use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_standalone_complete::CompleteStandaloneAgentSessionInput;
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};

pub(super) struct FakeCompleteHandle {
    pub(super) messages: Arc<Mutex<Vec<String>>>,
    pub(super) shutdowns: Arc<AtomicUsize>,
    pub(super) cwd: Option<String>,
}

impl FakeCompleteHandle {
    pub(super) fn new(cwd: Option<String>) -> Self {
        Self {
            messages: Arc::new(Mutex::new(Vec::new())),
            shutdowns: Arc::new(AtomicUsize::new(0)),
            cwd,
        }
    }
}

impl AgentSessionHandle for FakeCompleteHandle {
    fn send_message(
        &self,
        text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        self.messages.lock().expect("lock").push(text);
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
    fn shutdown(&self) {
        self.shutdowns.fetch_add(1, Ordering::SeqCst);
    }
    fn thread_id(&self) -> Option<String> {
        Some("thread-standalone-complete".to_string())
    }
    fn last_known_cwd(&self) -> Option<String> {
        self.cwd.clone()
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn seed_standalone_session(
    conn: &Connection,
    session_id: i64,
    number: i64,
    issue_id: Option<i64>,
    status: &str,
    display_mode: &str,
    workspace_mode: WorkspaceMode,
    working_dir: &str,
    workspace_path: Option<&str>,
    workspace_branch: Option<&str>,
    target_branch: Option<&str>,
    origin_branch: Option<&str>,
    worktree_owner: WorktreeOwner,
    log_path: &str,
    closed_at: Option<i64>,
    is_turn_running: i64,
) {
    let mode_str = match workspace_mode {
        WorkspaceMode::CurrentBranch => "current_branch",
        WorkspaceMode::Worktree => "worktree",
    };
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
           status, attention, working_dir, command_snapshot, prompt_snapshot,
           workspace_mode, target_branch, workspace_branch, workspace_path, origin_branch,
           worktree_owner, log_path, last_active_at, started_at, closed_at,
           is_turn_running, display_mode, del
         ) VALUES (
           ?1, 1, ?2, ?3, 'Standalone work', 101, 'thread-standalone',
           ?4, 'none', ?5, 'codex', '',
           ?6, ?7, ?8, ?9, ?10,
           ?11, ?12, 100, 10, ?13,
           ?14, ?15, 0
         )",
        params![
            session_id,
            number,
            issue_id,
            status,
            working_dir,
            mode_str,
            target_branch,
            workspace_branch,
            workspace_path,
            origin_branch,
            worktree_owner.as_str(),
            log_path,
            closed_at,
            is_turn_running,
            display_mode,
        ],
    )
    .expect("seed standalone session");
}

pub(super) fn git_head(repo_dir: &Path) -> String {
    let out = Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(repo_dir)
        .output()
        .expect("rev-parse HEAD");
    assert!(out.status.success());
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

pub(super) fn commit_worktree_file(
    worktree_dir: &Path,
    relative_path: &str,
    content: &str,
    message: &str,
) -> String {
    std::fs::write(worktree_dir.join(relative_path), content).expect("write worktree file");
    super::tui_start_tests::run_git(worktree_dir, &["add", relative_path]);
    super::tui_start_tests::run_git(worktree_dir, &["commit", "-m", message]);
    git_head(worktree_dir)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn seed_json_worktree_session(
    conn: &Connection,
    temp_dir: &Path,
    session_id: i64,
    number: i64,
    status: &str,
    workspace_path: &str,
    workspace_branch: Option<&str>,
    worktree_owner: WorktreeOwner,
    is_turn_running: i64,
) {
    let log = temp_dir.join(format!("standalone-{session_id}.jsonl"));
    std::fs::write(&log, "").expect("write standalone runtime log");
    let closed_at = (status != "running").then_some(10);
    seed_standalone_session(
        conn,
        session_id,
        number,
        None,
        status,
        "json",
        WorkspaceMode::Worktree,
        workspace_path,
        Some(workspace_path),
        workspace_branch,
        Some("main"),
        Some("main"),
        worktree_owner,
        &log.to_string_lossy(),
        closed_at,
        is_turn_running,
    );
}

pub(super) fn git_dir_path(worktree_dir: &Path) -> PathBuf {
    let out = Command::new("git")
        .args(["rev-parse", "--git-dir"])
        .current_dir(worktree_dir)
        .output()
        .expect("rev-parse git-dir");
    assert!(out.status.success());
    let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let path = PathBuf::from(&raw);
    if path.is_absolute() {
        path
    } else {
        worktree_dir.join(path)
    }
}

pub(super) fn default_complete_input(session_id: i64) -> CompleteStandaloneAgentSessionInput {
    CompleteStandaloneAgentSessionInput {
        project_id: 1,
        session_id,
        dirty_decision: None,
        ignore_dirty: None,
        branch_name: None,
        actual_path: None,
        continue_after_commit: None,
        worktree_cleanup_decision: None,
    }
}
