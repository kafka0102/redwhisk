use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::MutexGuard;
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::params;
use tempfile::{tempdir, TempDir};

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::AgentSessionError;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::Database;
use crate::types::agent_session::{
    AgentSessionAttention, AgentSessionRecord, AgentSessionStatus,
    SwitchAgentSessionDisplayModeInput, WorkspaceMode, WorktreeOwner,
};

use super::super::log_path::{build_log_path, build_standalone_archive_log_path};
use super::super::tui_start_tests::{
    create_git_repo, open_db, service, test_pty, write_sleep_script,
};
use super::tests::{call_switch, seed_standalone};
use super::{build_tui_switch_log_path_from_epoch, NativeSessionHomes};

struct FailingFactory;

impl AgentSessionProviderFactory for FailingFactory {
    fn start(
        &self,
        _request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        Err(AgentSessionError::NotRunning(
            "injected structured start failure".to_string(),
        ))
    }
}

enum CommandFixture {
    Sleep,
    Echo,
    Missing,
}

struct SwitchFixture {
    temp: TempDir,
    database: Database,
    _pty_lock: MutexGuard<'static, ()>,
    pty: PtySessionManager,
    runtime_dir: PathBuf,
    old_log_path: PathBuf,
    session_id: i64,
}

impl SwitchFixture {
    fn new(cmd_kind: CommandFixture, display_mode: &str, archive: bool, old_content: &str) -> Self {
        let temp = tempdir().expect("temp");
        let repo_dir = temp.path().join("repo");
        create_git_repo(&repo_dir);
        let database = open_db(temp.path());
        let (pty_lock, pty) = test_pty();

        let command_path = match cmd_kind {
            CommandFixture::Sleep => {
                let path = temp.path().join("fake-codex.sh");
                write_sleep_script(&path);
                path
            }
            CommandFixture::Echo => {
                let path = temp.path().join("echo-cat.sh");
                fs::write(
                    &path,
                    "#!/bin/sh\nprintf '\\033[31mANSI_BOOT\\033[0m\\n'\ncat\n",
                )
                .expect("write echo script");
                let mut perms = fs::metadata(&path).expect("meta").permissions();
                perms.set_mode(0o755);
                fs::set_permissions(&path, perms).expect("chmod");
                path
            }
            CommandFixture::Missing => temp.path().join("nonexistent-agent-binary-for-switch"),
        };

        let runtime_dir = temp.path().join("session-logs/runtime/project-1");
        let ext = if display_mode == "tui" {
            "log"
        } else {
            "jsonl"
        };
        let old_log = if archive {
            PathBuf::from(build_standalone_archive_log_path(temp.path(), 1, 1).expect("archive"))
        } else {
            runtime_dir.join(format!("standalone-session-1-profile-101-1.{ext}"))
        };
        fs::create_dir_all(old_log.parent().expect("log parent")).expect("create log dir");
        fs::write(&old_log, old_content).expect("write old log");

        let session_id = seed_standalone(
            &database.connection,
            &repo_dir.to_string_lossy(),
            &command_path.to_string_lossy(),
            "running",
            display_mode,
            &old_log.to_string_lossy(),
        );

        Self {
            temp,
            database,
            _pty_lock: pty_lock,
            pty,
            runtime_dir,
            old_log_path: old_log,
            session_id,
        }
    }

    fn session(&self) -> AgentSessionRecord {
        AgentSessionRepository::new(&self.database.connection)
            .find_by_id(self.session_id)
            .expect("query session")
            .expect("session exists")
    }

    fn runtime_files_with_ext(&self, ext: &str) -> Vec<PathBuf> {
        if !self.runtime_dir.exists() {
            return Vec::new();
        }
        fs::read_dir(&self.runtime_dir)
            .expect("read runtime dir")
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .filter(|path| path.extension().and_then(|s| s.to_str()) == Some(ext))
            .collect()
    }
    fn wait_snapshot_contains(&self, needle: &str) {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Ok(snapshot) = self.pty.restore_snapshot(self.session_id) {
                let text: Vec<u8> = snapshot.chunks.into_iter().flatten().collect();
                if String::from_utf8_lossy(&text).contains(needle) {
                    return;
                }
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for PTY snapshot to contain {needle:?}"
            );
            thread::sleep(Duration::from_millis(15));
        }
    }

    fn write_and_flush_tui_marker(&self, marker: &str) {
        self.wait_snapshot_contains("ANSI_BOOT");
        self.pty
            .write_input(self.session_id, &format!("{marker}\r"))
            .expect("write input");
        self.wait_snapshot_contains(marker);
        self.pty
            .kill_and_wait(self.session_id)
            .expect("kill and flush");
    }

    fn assert_rolled_back(&self, mode: &str, old_content: &str, cleaned_ext: &str) {
        let record = self.session();
        assert_eq!(record.display_mode, mode);
        assert_eq!(record.log_path, self.old_log_path.to_string_lossy());
        assert_eq!(fs::read_to_string(&self.old_log_path).unwrap(), old_content);
        assert!(self.runtime_files_with_ext(cleaned_ext).is_empty());
    }

    fn assert_switched_to_tui_log(&self) -> AgentSessionRecord {
        let record = self.session();
        assert_eq!(record.display_mode, "tui");
        assert_ne!(record.log_path, self.old_log_path.to_string_lossy());
        assert!(record.log_path.ends_with(".log"));
        assert!(Path::new(&record.log_path).starts_with(&self.runtime_dir));
        record
    }

    fn assert_new_log_has_ansi_and_marker(&self, log_path: &str, marker: &str) {
        let new_log = fs::read_to_string(log_path).expect("read new tui log");
        assert!(new_log.contains("\x1b[31mANSI_BOOT\x1b[0m"));
        assert!(new_log.contains(marker));
    }
}

#[test]
fn tui_to_json_success_deletes_old_runtime_log() {
    let f = SwitchFixture::new(CommandFixture::Sleep, "tui", false, "legacy tui output\n");
    let result = call_switch(&f.database.connection, f.temp.path(), f.session_id, &f.pty)
        .expect("switch tui to json");
    assert_eq!(result.display_mode, "json");

    let record = f.session();
    assert_eq!(record.display_mode, "json");
    assert!(record.log_path.ends_with(".jsonl"));
    assert!(Path::new(&record.log_path).starts_with(&f.runtime_dir));
    assert!(Path::new(&record.log_path).exists());
    assert!(!f.old_log_path.exists());
}

#[test]
fn tui_to_json_relaunch_failure_rolls_back_and_cleans_temp_jsonl() {
    let old_content = "original tui log content\n";
    let f = SwitchFixture::new(CommandFixture::Sleep, "tui", false, old_content);

    let err = service(&f.database.connection)
        .switch_agent_session_display_mode(
            f.temp.path(),
            SwitchAgentSessionDisplayModeInput {
                project_id: 1,
                session_id: f.session_id,
            },
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
            &f.pty,
            &FailingFactory,
            NativeSessionHomes {
                codex_home: None,
                user_home: None,
            },
        )
        .expect_err("structured start failure should abort switch");
    assert!(!err.message.is_empty());
    f.assert_rolled_back("tui", old_content, "jsonl");
}

#[test]
fn tui_to_json_snapshot_failure_cleans_temp_jsonl_and_keeps_old_log() {
    let old_content = "original tui log before snapshot failure\n";
    let f = SwitchFixture::new(CommandFixture::Sleep, "tui", false, old_content);
    f.database
        .connection
        .execute_batch(
            "CREATE TEMP TRIGGER abort_tui_to_json_snapshot
             BEFORE UPDATE ON agent_sessions
             WHEN NEW.display_mode = 'json'
             BEGIN
                 SELECT RAISE(ABORT, 'injected snapshot failure');
             END;",
        )
        .expect("create failure trigger");

    let err = call_switch(&f.database.connection, f.temp.path(), f.session_id, &f.pty)
        .expect_err("snapshot failure should abort switch");
    assert!(!err.message.is_empty());
    f.assert_rolled_back("tui", old_content, "jsonl");
}

#[test]
fn json_to_tui_creates_isolated_log_and_deletes_old_runtime_jsonl() {
    let f = SwitchFixture::new(
        CommandFixture::Echo,
        "json",
        false,
        "{\"type\":\"session_meta\"}\n",
    );
    let result = call_switch(&f.database.connection, f.temp.path(), f.session_id, &f.pty)
        .expect("switch json to tui");
    assert_eq!(result.display_mode, "tui");

    let record = f.assert_switched_to_tui_log();
    let file_name = Path::new(&record.log_path)
        .file_name()
        .and_then(|s| s.to_str())
        .expect("log file name");
    assert!(
        file_name.starts_with("standalone-session-1-switch-"),
        "expected standalone-session-1-switch-* name, got {file_name}"
    );
    assert!(!f.old_log_path.exists());

    let marker = "ANSI_ISOLATION_MARKER";
    f.write_and_flush_tui_marker(marker);
    f.assert_new_log_has_ansi_and_marker(&record.log_path, marker);
    assert!(!f.old_log_path.exists());
}

#[test]
fn json_to_tui_preserves_archive_log_and_writes_new_runtime_log() {
    let archive_content = "archived structured log entry\n";
    let f = SwitchFixture::new(CommandFixture::Echo, "json", true, archive_content);

    let result = call_switch(&f.database.connection, f.temp.path(), f.session_id, &f.pty)
        .expect("switch json to tui");
    assert_eq!(result.display_mode, "tui");

    let record = f.assert_switched_to_tui_log();

    let marker = "ARCHIVE_PRESERVED_MARKER";
    f.write_and_flush_tui_marker(marker);
    assert!(f.old_log_path.exists());
    assert_eq!(
        fs::read_to_string(&f.old_log_path).unwrap(),
        archive_content
    );
    f.assert_new_log_has_ansi_and_marker(&record.log_path, marker);
}

#[test]
fn json_to_tui_relaunch_failure_rolls_back_and_cleans_temp_log() {
    let initial_jsonl = "{\"type\":\"thread.started\"}\n";
    let f = SwitchFixture::new(CommandFixture::Missing, "json", false, initial_jsonl);

    let err = call_switch(&f.database.connection, f.temp.path(), f.session_id, &f.pty)
        .expect_err("nonexistent binary should fail TUI relaunch");
    assert!(!err.message.is_empty());
    f.assert_rolled_back("json", initial_jsonl, "log");
}

#[test]
fn json_to_tui_issue_session_uses_issue_switch_log_name() {
    let f = SwitchFixture::new(
        CommandFixture::Echo,
        "json",
        false,
        "{\"type\":\"session_meta\"}\n",
    );
    f.database
        .connection
        .execute(
            "INSERT INTO issues (
               id, project_id, number, title, description, status, created_at, updated_at, del
             ) VALUES (11, 1, 7, 'Issue Seven', 'desc', 'running', 1, 1, 0)",
            [],
        )
        .expect("insert issue");
    f.database
        .connection
        .execute(
            "UPDATE agent_sessions SET issue_id = 11 WHERE id = ?1",
            params![f.session_id],
        )
        .expect("bind session to issue");

    call_switch(&f.database.connection, f.temp.path(), f.session_id, &f.pty)
        .expect("switch issue session json to tui");
    let record = f.session();
    let file_name = Path::new(&record.log_path)
        .file_name()
        .and_then(|s| s.to_str())
        .expect("log file name");
    assert!(
        file_name.starts_with("issue-7-session-1-switch-"),
        "expected issue-7-session-1-switch-* name, got {file_name}"
    );
    assert!(file_name.ends_with(".log"));
    assert!(!f.old_log_path.exists());

    let _ = f.pty.kill_and_wait(f.session_id);
}

fn sample_switch_session(log_path: String) -> AgentSessionRecord {
    AgentSessionRecord {
        id: 40,
        number: 1,
        project_id: 1,
        issue_id: None,
        title: None,
        agent_profile_id: 101,
        workflow_skill_name: None,
        provider_session_id: Some("thread-standalone-switch".to_string()),
        status: AgentSessionStatus::Running,
        attention: AgentSessionAttention::None,
        working_dir: "/tmp/repo".to_string(),
        command_snapshot: "codex".to_string(),
        prompt_snapshot: String::new(),
        display_mode: "json".to_string(),
        workspace_mode: WorkspaceMode::CurrentBranch,
        target_branch: None,
        workspace_branch: None,
        workspace_path: None,
        origin_branch: None,
        worktree_owner: WorktreeOwner::External,
        worktree_root_path: None,
        worktree_setup_command: None,
        log_path,
        runtime_log_path: None,
        latest_output: None,
        last_active_at: 1,
        started_at: 1,
        closed_at: None,
        session_kind: crate::types::agent_session::AgentSessionKind::Standalone,
        parent_session_id: None,
        workflow_run_node_id: None,
    }
}

#[test]
fn build_tui_switch_log_path_avoids_equal_session_log_path_without_disk_file() {
    let temp = tempdir().expect("temp");
    let start_epoch_ms = 1_700_000_000_000_i64;
    let initial_candidate = build_log_path(
        temp.path(),
        1,
        "standalone-session-1-switch",
        101,
        start_epoch_ms,
    )
    .expect("initial candidate");
    assert!(
        !Path::new(&initial_candidate).exists(),
        "disk must remain empty to isolate candidate != session.log_path"
    );

    let session = sample_switch_session(initial_candidate);
    let resolved =
        build_tui_switch_log_path_from_epoch(temp.path(), None, &session, start_epoch_ms)
            .expect("resolve switch log path");
    let expected = build_log_path(
        temp.path(),
        1,
        "standalone-session-1-switch-1",
        101,
        start_epoch_ms + 1,
    )
    .expect("expected path");
    assert_eq!(resolved, expected);
    assert!(resolved.ends_with(&format!("-1-profile-101-{}.log", start_epoch_ms + 1)));
}

#[test]
fn build_tui_switch_log_path_avoids_existing_disk_file_with_different_session_log_path() {
    let temp = tempdir().expect("temp");
    let start_epoch_ms = 1_700_000_000_000_i64;
    let colliding_candidate = build_log_path(
        temp.path(),
        1,
        "standalone-session-1-switch",
        101,
        start_epoch_ms,
    )
    .expect("colliding candidate");
    fs::write(&colliding_candidate, "existing tui log\n").expect("write colliding log");

    let old_jsonl = temp
        .path()
        .join("session-logs/runtime/project-1/standalone-session-1-profile-101-1.jsonl");
    let session = sample_switch_session(old_jsonl.to_string_lossy().to_string());
    assert_ne!(colliding_candidate, session.log_path);

    let resolved =
        build_tui_switch_log_path_from_epoch(temp.path(), None, &session, start_epoch_ms)
            .expect("resolve switch log path");
    let expected = build_log_path(
        temp.path(),
        1,
        "standalone-session-1-switch-1",
        101,
        start_epoch_ms + 1,
    )
    .expect("expected path");
    assert_eq!(resolved, expected);
    assert!(resolved.ends_with(&format!("-1-profile-101-{}.log", start_epoch_ms + 1)));
}
