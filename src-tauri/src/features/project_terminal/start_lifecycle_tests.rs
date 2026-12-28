use std::path::Path;

use crate::agent::test_support::pty_test_lock;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::project_terminal::{
    ListProjectTerminalsInput, StartProjectTerminalInput, StartProjectTerminalResult,
};

use super::lifecycle_tests::Harness;
use super::registry::ProjectTerminalSession;
use super::service::TEMPORARY_PROJECT_TERMINAL_CONFIG_ID;
use super::ProjectTerminalService;

struct EnvGuard(Option<std::ffi::OsString>, Option<std::ffi::OsString>);

impl EnvGuard {
    fn isolated_sh(home: &Path) -> Self {
        let guard = Self(std::env::var_os("SHELL"), std::env::var_os("HOME"));
        std::env::set_var("SHELL", "/bin/sh");
        std::env::set_var("HOME", home);
        guard
    }

    fn invalid_shell() -> Self {
        let guard = Self(std::env::var_os("SHELL"), std::env::var_os("HOME"));
        std::env::set_var("SHELL", "/path/that/does/not/exist/redwhisk-shell");
        guard
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (key, value) in [("SHELL", self.0.take()), ("HOME", self.1.take())] {
            if let Some(val) = value {
                std::env::set_var(key, val);
            } else {
                std::env::remove_var(key);
            }
        }
    }
}

fn start(
    h: &Harness,
    project_id: i64,
    config_id: i64,
) -> Result<StartProjectTerminalResult, CommandError> {
    h.svc().start_project_terminal(
        h.dir.path(),
        StartProjectTerminalInput {
            project_id,
            config_id,
        },
        &h.reg,
        &h.pty,
    )
}

fn register_stale_session(
    h: &Harness,
    project_id: i64,
    config_id: i64,
    is_active: bool,
    log_path: &Path,
) -> i64 {
    std::fs::write(log_path, b"stale output").expect("write stale log");
    let session_id = h.reg.allocate_session_id();
    h.reg
        .insert(
            session_id,
            ProjectTerminalSession {
                project_id,
                config_id,
                agent_session_id: None,
                name: "stale".to_string(),
                log_path: log_path.to_string_lossy().to_string(),
                is_active,
                last_access_seq: 0,
            },
        )
        .expect("insert stale session");
    session_id
}

#[test]
fn start_launches_inactive_shell_and_clears_stale_records_and_logs() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let _shell = EnvGuard::isolated_sh(h.dir.path());
    let project = h.project("start-owner", "start-owner-repo");
    let cfg_shell = h.cfg(project.id, "Shell", &project.repo_path, "");

    let stale_inactive_log = h.dir.path().join("stale-inactive.log");
    let stale_orphan_log = h.dir.path().join("stale-orphan.log");
    let stale_inactive_sid =
        register_stale_session(&h, project.id, cfg_shell.id, false, &stale_inactive_log);
    let stale_orphan_sid =
        register_stale_session(&h, project.id, cfg_shell.id, true, &stale_orphan_log);
    assert!(stale_inactive_log.exists() && stale_orphan_log.exists());

    let started = start(&h, project.id, cfg_shell.id).expect("start_project_terminal");
    h.assert_active(&started.terminal, &cfg_shell);
    assert_ne!(started.terminal.session_id, stale_inactive_sid);
    assert_ne!(started.terminal.session_id, stale_orphan_sid);
    assert!(!stale_inactive_log.exists());
    assert!(!stale_orphan_log.exists());

    let sessions = h
        .reg
        .sessions_by_config_id(project.id, cfg_shell.id)
        .expect("sessions after start");
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].0, started.terminal.session_id);
    assert!(sessions[0].1.is_active);
    assert!(Path::new(&sessions[0].1.log_path).exists());

    h.kill_all(&[started.terminal.session_id]);
}

#[test]
fn start_reuses_existing_active_session_without_spawning_or_killing() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let _shell = EnvGuard::isolated_sh(h.dir.path());
    let project = h.project("reuse-owner", "reuse-owner-repo");
    let cfg_api = h.cfg(project.id, "API", &project.repo_path, "sleep 30");

    let first = start(&h, project.id, cfg_api.id).expect("first start");
    h.assert_active(&first.terminal, &cfg_api);
    let first_log = h.log_of(project.id, cfg_api.id);

    let second = start(&h, project.id, cfg_api.id).expect("second start");
    assert_eq!(second.terminal, first.terminal);
    assert!(h.pty.contains(first.terminal.session_id));

    let sessions = h
        .reg
        .sessions_by_config_id(project.id, cfg_api.id)
        .expect("sessions after reuse");
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].0, first.terminal.session_id);
    assert_eq!(sessions[0].1.log_path, first_log);
    assert!(Path::new(&first_log).exists());

    h.kill_all(&[first.terminal.session_id]);
}

#[test]
fn start_isolates_other_configs_other_projects_and_temporary_terminals() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let _shell = EnvGuard::isolated_sh(h.dir.path());
    let owner = h.project("iso-owner", "iso-owner-repo");
    let other = h.project("iso-other", "iso-other-repo");

    let temp_sid = h.reg_session(owner.id, TEMPORARY_PROJECT_TERMINAL_CONFIG_ID, true, false);
    let running_term = h.create_term(owner.id);
    let cfg_target = h.cfg(owner.id, "Target", &owner.repo_path, "");
    let cfg_other_idle = h.cfg(owner.id, "OtherIdle", &owner.repo_path, "sleep 30");
    let other_term = h.create_term(other.id);

    let started = start(&h, owner.id, cfg_target.id).expect("start target");
    h.assert_active(&started.terminal, &cfg_target);

    let listed = h.assert_isolated(owner.id, temp_sid, other_term.session_id);
    let target_summary = listed
        .terminals
        .iter()
        .find(|t| t.config_id == cfg_target.id)
        .expect("target summary");
    assert_eq!(target_summary.session_id, started.terminal.session_id);

    let idle_summary = listed
        .terminals
        .iter()
        .find(|t| t.config_id == cfg_other_idle.id)
        .expect("idle summary");
    assert_eq!(idle_summary.session_id, 0);
    assert!(h
        .reg
        .sessions_by_config_id(owner.id, cfg_other_idle.id)
        .expect("idle sessions")
        .is_empty());

    let running_summary = listed
        .terminals
        .iter()
        .find(|t| t.config_id == running_term.config_id)
        .expect("running summary");
    assert_eq!(running_summary.session_id, running_term.session_id);
    assert!(h.pty.contains(running_term.session_id));

    let other_listed = h
        .svc()
        .list_project_terminals(
            ListProjectTerminalsInput {
                project_id: other.id,
            },
            &h.reg,
            &h.pty,
        )
        .expect("other list");
    assert_eq!(other_listed.terminals.len(), 1);
    assert_eq!(other_listed.terminals[0].session_id, other_term.session_id);

    h.kill_all(&[
        started.terminal.session_id,
        running_term.session_id,
        other_term.session_id,
        temp_sid,
    ]);
}

#[test]
fn start_project_terminal_returns_project_not_found_for_missing_project() {
    let h = Harness::new();
    let error = ProjectTerminalService::start_project_terminal_in_data_dir(
        h.dir.path(),
        StartProjectTerminalInput {
            project_id: 99_999,
            config_id: 1,
        },
        &h.reg,
        &h.pty,
    )
    .expect_err("start_project_terminal should fail when project is missing");
    assert_eq!(error.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn start_project_terminal_returns_terminal_not_found_for_missing_config() {
    let h = Harness::new();
    let project = h.project("missing-cfg", "missing-cfg-repo");
    let error = ProjectTerminalService::start_project_terminal_in_data_dir(
        h.dir.path(),
        StartProjectTerminalInput {
            project_id: project.id,
            config_id: 99_999,
        },
        &h.reg,
        &h.pty,
    )
    .expect_err("start_project_terminal should fail when config is missing");
    assert_eq!(
        error.code,
        CommandErrorCode::ProjectTerminalValidationFailed
    );
    assert_eq!(error.reason.as_deref(), Some("terminalNotFound"));
    assert_eq!(error.message, "Project terminal not found.");
}

#[test]
fn start_project_terminal_returns_terminal_not_found_for_cross_project_config() {
    let h = Harness::new();
    let owner = h.project("cross-owner", "cross-owner-repo");
    let other = h.project("cross-other", "cross-other-repo");
    let other_cfg = h.cfg(other.id, "OtherOnly", &other.repo_path, "");

    let error = ProjectTerminalService::start_project_terminal_in_data_dir(
        h.dir.path(),
        StartProjectTerminalInput {
            project_id: owner.id,
            config_id: other_cfg.id,
        },
        &h.reg,
        &h.pty,
    )
    .expect_err("start_project_terminal should fail for cross-project config");
    assert_eq!(
        error.code,
        CommandErrorCode::ProjectTerminalValidationFailed
    );
    assert_eq!(error.reason.as_deref(), Some("terminalNotFound"));
    assert_eq!(error.message, "Project terminal not found.");
    assert!(h
        .reg
        .sessions_by_config_id(other.id, other_cfg.id)
        .expect("other sessions")
        .is_empty());
    assert!(h
        .reg
        .sessions_by_config_id(owner.id, other_cfg.id)
        .expect("owner sessions")
        .is_empty());
}

#[test]
fn start_replaces_inactive_session_even_when_pty_is_still_present() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let _shell = EnvGuard::isolated_sh(h.dir.path());
    let project = h.project("inactive-with-pty", "inactive-with-pty-repo");
    let cfg_shell = h.cfg(project.id, "Shell", &project.repo_path, "");

    let stale_log = h.dir.path().join("inactive-with-pty.log");
    let inactive_sid = register_stale_session(&h, project.id, cfg_shell.id, false, &stale_log);
    h.pty.insert_capturing_session_for_test(inactive_sid);

    let started = start(&h, project.id, cfg_shell.id).expect("start replaces inactive session");
    h.assert_active(&started.terminal, &cfg_shell);
    assert_ne!(started.terminal.session_id, inactive_sid);
    assert!(!stale_log.exists());

    let sessions = h
        .reg
        .sessions_by_config_id(project.id, cfg_shell.id)
        .expect("sessions after replacing inactive");
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].0, started.terminal.session_id);
    assert!(sessions[0].1.is_active);

    h.kill_all(&[started.terminal.session_id, inactive_sid]);
}

#[test]
fn start_replaces_orphan_active_session_when_pty_is_missing() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let _shell = EnvGuard::isolated_sh(h.dir.path());
    let project = h.project("orphan-active", "orphan-active-repo");
    let cfg_shell = h.cfg(project.id, "Shell", &project.repo_path, "");

    let stale_log = h.dir.path().join("orphan-active.log");
    let orphan_sid = register_stale_session(&h, project.id, cfg_shell.id, true, &stale_log);
    assert!(!h.pty.contains(orphan_sid));

    let started = start(&h, project.id, cfg_shell.id).expect("start replaces orphan session");
    h.assert_active(&started.terminal, &cfg_shell);
    assert_ne!(started.terminal.session_id, orphan_sid);
    assert!(!stale_log.exists());

    let sessions = h
        .reg
        .sessions_by_config_id(project.id, cfg_shell.id)
        .expect("sessions after replacing orphan");
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].0, started.terminal.session_id);
    assert!(sessions[0].1.is_active);

    h.kill_all(&[started.terminal.session_id]);
}

#[test]
fn start_project_terminal_returns_start_failed_when_shell_spawn_fails() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let _shell = EnvGuard::invalid_shell();
    let project = h.project("bad-shell", "bad-shell-repo");
    let bad_cfg = h.cfg(project.id, "Broken", &project.repo_path, "");

    let error = ProjectTerminalService::start_project_terminal_in_data_dir(
        h.dir.path(),
        StartProjectTerminalInput {
            project_id: project.id,
            config_id: bad_cfg.id,
        },
        &h.reg,
        &h.pty,
    )
    .expect_err("start_project_terminal should fail when shell spawn fails");
    assert_eq!(error.code, CommandErrorCode::ProjectTerminalStartFailed);
    assert!(h
        .reg
        .sessions_by_config_id(project.id, bad_cfg.id)
        .expect("sessions after start failure")
        .is_empty());

    let listed = h
        .svc()
        .list_project_terminals(
            ListProjectTerminalsInput {
                project_id: project.id,
            },
            &h.reg,
            &h.pty,
        )
        .expect("list after start failure");
    assert_eq!(listed.terminals.len(), 1);
    assert_eq!(listed.terminals[0].session_id, 0);
}
