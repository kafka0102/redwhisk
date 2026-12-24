use std::path::Path;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::test_support::pty_test_lock;
use crate::db::connection::{Database, DatabaseConfig};
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::project::ProjectService;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::project::{CreateProjectInput, ProjectSummary, ProjectWorktreeLocation};
use crate::types::project_terminal::{
    ClearProjectTerminalsInput, ClearProjectTerminalsResult, CreateProjectTerminalInput,
    CreateProjectTerminalResult, EnsureProjectTerminalsInput, ListProjectTerminalsInput,
    ListProjectTerminalsResult, ProjectTerminalSummary, ResetProjectTerminalsInput,
    ResetProjectTerminalsResult,
};
use crate::types::project_terminal_config::ProjectTerminalConfig;

use super::registry::ProjectTerminalSession;
use super::service::TEMPORARY_PROJECT_TERMINAL_CONFIG_ID;
use super::{ProjectTerminalRegistry, ProjectTerminalService};

struct EnvGuard(Option<std::ffi::OsString>, Option<std::ffi::OsString>);
impl EnvGuard {
    fn isolated_sh(home: &Path) -> Self {
        let g = Self(std::env::var_os("SHELL"), std::env::var_os("HOME"));
        std::env::set_var("SHELL", "/bin/sh");
        std::env::set_var("HOME", home);
        g
    }
}
impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (k, v) in [("SHELL", self.0.take()), ("HOME", self.1.take())] {
            if let Some(val) = v {
                std::env::set_var(k, val);
            } else {
                std::env::remove_var(k);
            }
        }
    }
}

pub(super) struct Harness {
    pub(super) dir: tempfile::TempDir,
    pub(super) db: Database,
    pub(super) reg: ProjectTerminalRegistry,
    pub(super) pty: PtySessionManager,
}

impl Harness {
    pub(super) fn new() -> Self {
        let dir = tempfile::tempdir().expect("temp dir");
        let db = DatabaseConfig::new(dir.path()).open().expect("open db");
        MigrationRunner::default()
            .run(&db.connection)
            .expect("migrate");
        Self {
            dir,
            db,
            reg: ProjectTerminalRegistry::new(),
            pty: PtySessionManager::new(),
        }
    }

    pub(super) fn svc(&self) -> ProjectTerminalService<'_> {
        ProjectTerminalService::new(ProjectRepository::new(&self.db.connection))
    }

    pub(super) fn project(&self, name: &str, rel: &str) -> ProjectSummary {
        let repo = self.dir.path().join(rel);
        std::fs::create_dir_all(repo.join(".git")).expect("git dir");
        ProjectService::create_project_in_data_dir(
            self.dir.path(),
            CreateProjectInput {
                name: name.to_string(),
                repo_path: repo.to_string_lossy().to_string(),
                worktree_location: ProjectWorktreeLocation::RepoSibling,
                worktree_setup_command: String::new(),
                ..Default::default()
            },
        )
        .expect("create project")
    }

    pub(super) fn cfg(&self, pid: i64, name: &str, dir: &str, cmd: &str) -> ProjectTerminalConfig {
        ProjectRepository::new(&self.db.connection)
            .insert_project_terminal_config(pid, name, dir, cmd)
            .expect("insert cfg")
    }

    pub(super) fn create_term(&self, pid: i64) -> CreateProjectTerminalResult {
        self.svc()
            .create_terminal(
                self.dir.path(),
                CreateProjectTerminalInput { project_id: pid },
                &self.reg,
                &self.pty,
            )
            .expect("create term")
    }

    fn reset(&self, pid: i64) -> Result<ResetProjectTerminalsResult, CommandError> {
        self.svc().reset_project_terminals(
            self.dir.path(),
            ResetProjectTerminalsInput { project_id: pid },
            &self.reg,
            &self.pty,
        )
    }
    fn clear(&self, pid: i64) -> Result<ClearProjectTerminalsResult, CommandError> {
        self.svc().clear_project_terminals(
            ClearProjectTerminalsInput { project_id: pid },
            &self.reg,
            &self.pty,
        )
    }
    pub(super) fn assert_isolated(
        &self,
        owner: i64,
        temp: i64,
        other: i64,
    ) -> ListProjectTerminalsResult {
        let listed = self
            .svc()
            .list_project_terminals(
                ListProjectTerminalsInput { project_id: owner },
                &self.reg,
                &self.pty,
            )
            .expect("list");
        assert_eq!(listed.active_temporary_session_ids, Some(vec![temp]));
        assert!(self.pty.contains(temp) && self.pty.contains(other));
        listed
    }

    pub(super) fn reg_session(
        &self,
        pid: i64,
        cfg_id: i64,
        active: bool,
        failing_writer: bool,
    ) -> i64 {
        let sid = self.reg.allocate_session_id();
        if failing_writer {
            self.pty.insert_failing_session_for_test(sid);
        } else if cfg_id == TEMPORARY_PROJECT_TERMINAL_CONFIG_ID {
            self.pty.insert_capturing_session_for_test(sid);
        }
        self.reg
            .insert(
                sid,
                ProjectTerminalSession {
                    project_id: pid,
                    config_id: cfg_id,
                    agent_session_id: (cfg_id == TEMPORARY_PROJECT_TERMINAL_CONFIG_ID).then_some(1),
                    name: "s".into(),
                    log_path: String::new(),
                    is_active: active,
                    last_access_seq: 0,
                },
            )
            .expect("insert reg");
        sid
    }

    pub(super) fn log_of(&self, pid: i64, cfg_id: i64) -> String {
        self.reg.sessions_by_config_id(pid, cfg_id).expect("s")[0]
            .1
            .log_path
            .clone()
    }

    pub(super) fn assert_active(&self, t: &ProjectTerminalSummary, cfg: &ProjectTerminalConfig) {
        assert_eq!(
            (t.config_id, &t.name, &t.working_dir, &t.launch_command),
            (cfg.id, &cfg.name, &cfg.working_dir, &cfg.launch_command)
        );
        assert!(t.session_id < 0 && self.pty.contains(t.session_id));
    }

    pub(super) fn assert_exited(&self, sids: &[i64]) {
        for &sid in sids {
            for _ in 0..20 {
                if !self.pty.contains(sid) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            assert!(!self.pty.contains(sid), "expected PTY {sid} to exit");
        }
    }

    pub(super) fn kill_all(&self, ids: &[i64]) {
        for &id in ids {
            let _ = self.pty.kill(id);
        }
    }
}

#[test]
fn reset_preserves_configs_replaces_pty_removes_logs_and_keeps_temp_and_other() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let owner = h.project("owner", "owner-repo");
    let other = h.project("other", "other-repo");
    let owner_src = Path::new(&owner.repo_path).join("src");
    std::fs::create_dir_all(&owner_src).expect("src");

    let temp_sid = h.reg_session(owner.id, TEMPORARY_PROJECT_TERMINAL_CONFIG_ID, true, false);
    let cfg_api = h.cfg(owner.id, "API", &owner_src.to_string_lossy(), "sleep 30");
    let cfg_sh = h.cfg(owner.id, "Shell", &owner.repo_path, "");
    let ensured = h
        .svc()
        .ensure_project_terminals(
            h.dir.path(),
            EnsureProjectTerminalsInput {
                project_id: owner.id,
            },
            &h.reg,
            &h.pty,
        )
        .expect("ensure");
    let other_t = h.create_term(other.id);

    let (old_api_sid, old_sh_sid) = (
        ensured.terminals[0].session_id,
        ensured.terminals[1].session_id,
    );
    let (old_api_log, old_sh_log) = (
        h.log_of(owner.id, cfg_api.id),
        h.log_of(owner.id, cfg_sh.id),
    );
    assert!(Path::new(&old_api_log).exists() && Path::new(&old_sh_log).exists());

    let reset = h.reset(owner.id).expect("reset_project_terminals");
    assert!(reset.shell_failures.is_empty());
    assert_eq!(reset.terminals.len(), 2);
    h.assert_active(&reset.terminals[0], &cfg_api);
    h.assert_active(&reset.terminals[1], &cfg_sh);
    assert_ne!(reset.terminals[0].session_id, old_api_sid);
    assert_ne!(reset.terminals[1].session_id, old_sh_sid);

    h.assert_exited(&[old_api_sid, old_sh_sid]);
    assert!(!Path::new(&old_api_log).exists() && !Path::new(&old_sh_log).exists());

    h.assert_isolated(owner.id, temp_sid, other_t.session_id);
    h.kill_all(&[
        reset.terminals[0].session_id,
        reset.terminals[1].session_id,
        temp_sid,
        other_t.session_id,
    ]);
}

#[test]
fn reset_initializes_default_terminal_when_empty() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let project = h.project("empty-project", "empty-repo");
    let reset = h.reset(project.id).expect("reset empty");

    assert!(reset.shell_failures.is_empty());
    assert_eq!(reset.terminals.len(), 1);
    assert_eq!(reset.terminals[0].name, "terminal-1");
    assert_eq!(reset.terminals[0].working_dir, project.repo_path);
    assert!(!reset.terminals[0].launch_command.trim().is_empty());
    assert!(reset.terminals[0].session_id < 0 && h.pty.contains(reset.terminals[0].session_id));
    h.kill_all(&[reset.terminals[0].session_id]);
}

#[test]
fn reset_records_shell_failures_and_continues_other_configs() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let _shell = EnvGuard::isolated_sh(h.dir.path());
    let project = h.project("partial-project", "partial-repo");

    let broken = h.cfg(project.id, "broken", &project.repo_path, "exit 1; /bin/sh");
    let cmd_fail = h.cfg(project.id, "failing-cmd", &project.repo_path, "exit 1");
    let healthy = h.cfg(project.id, "healthy-shell", &project.repo_path, "");

    let reset = h.reset(project.id).expect("reset partial");
    assert_eq!(reset.terminals.len(), 3);
    assert_eq!(
        (reset.terminals[0].config_id, reset.terminals[0].session_id),
        (broken.id, 0)
    );
    assert_eq!(
        (reset.terminals[1].config_id, reset.terminals[1].session_id),
        (cmd_fail.id, 0)
    );
    h.assert_active(&reset.terminals[2], &healthy);
    assert_eq!(reset.shell_failures.len(), 1);
    assert_eq!(reset.shell_failures[0].config_id, broken.id);
    assert_eq!(reset.shell_failures[0].name, "broken");
    assert!(!reset.shell_failures[0].message.is_empty());
    h.kill_all(&[reset.terminals[2].session_id]);
}

#[test]
fn reset_project_terminals_returns_project_not_found_for_missing_project() {
    let h = Harness::new();
    let error = ProjectTerminalService::reset_project_terminals_in_data_dir(
        h.dir.path(),
        ResetProjectTerminalsInput { project_id: 99_999 },
        &h.reg,
        &h.pty,
    )
    .expect_err("reset_project_terminals should fail when project is missing");
    assert_eq!(error.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn clear_deletes_configs_kills_ptys_clears_logs_and_keeps_temp_and_other() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let owner = h.project("owner-clear", "owner-clear-repo");
    let other = h.project("other-clear", "other-clear-repo");
    let temp_sid = h.reg_session(owner.id, TEMPORARY_PROJECT_TERMINAL_CONFIG_ID, true, false);
    let first = h.create_term(owner.id);
    let second = h.create_term(owner.id);
    let other_t = h.create_term(other.id);
    let stale_inactive = h.reg_session(owner.id, first.config_id, false, true);
    let _stale_orphan = h.reg_session(owner.id, first.config_id, true, false);
    let first_log = h.log_of(owner.id, first.config_id);
    let second_log = h.log_of(owner.id, second.config_id);

    let cleared = h.clear(owner.id).expect("clear_project_terminals");
    assert_eq!(
        cleared.deleted_config_ids,
        vec![first.config_id, second.config_id]
    );
    let cfgs = ProjectRepository::new(&h.db.connection)
        .list_project_terminal_configs(owner.id)
        .expect("cfgs");
    assert!(cfgs.is_empty());
    h.assert_exited(&[first.session_id, second.session_id]);
    assert!(!Path::new(&first_log).exists() && !Path::new(&second_log).exists());

    let listed = h.assert_isolated(owner.id, temp_sid, other_t.session_id);
    assert!(listed.terminals.is_empty());
    h.kill_all(&[temp_sid, other_t.session_id, stale_inactive]);
}

#[test]
fn clear_is_idempotent_when_empty() {
    let h = Harness::new();
    let project = h.project("empty-clear", "empty-clear-repo");
    let cleared = h.clear(project.id).expect("clear empty");
    assert!(cleared.deleted_config_ids.is_empty());
}

#[test]
fn clear_project_terminals_returns_project_not_found_for_missing_project() {
    let h = Harness::new();
    let error = ProjectTerminalService::clear_project_terminals_in_data_dir(
        h.dir.path(),
        ClearProjectTerminalsInput { project_id: 99_999 },
        &h.reg,
        &h.pty,
    )
    .expect_err("clear_project_terminals should fail when project is missing");
    assert_eq!(error.code, CommandErrorCode::ProjectNotFound);
}
