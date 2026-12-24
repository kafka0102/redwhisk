use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

use crate::agent::test_support::pty_test_lock;
use crate::db::connection::DatabaseConfig;
use crate::db::project_repository::ProjectRepository;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::project_terminal::{
    CloseProjectTerminalsInput, CloseProjectTerminalsResult, EnsureProjectTerminalsInput,
};

use super::lifecycle::BeforeCloseConfigLockGuard;
use super::lifecycle_tests::Harness;
use super::service::TEMPORARY_PROJECT_TERMINAL_CONFIG_ID;
use super::ProjectTerminalService;

fn close(h: &Harness, pid: i64) -> Result<CloseProjectTerminalsResult, CommandError> {
    h.svc().close_project_terminals(
        CloseProjectTerminalsInput { project_id: pid },
        &h.reg,
        &h.pty,
    )
}

#[test]
fn close_kills_ptys_clears_logs_preserves_configs_and_keeps_temp_and_other() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let owner = h.project("owner-close", "owner-close-repo");
    let other = h.project("other-close", "other-close-repo");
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
    let stale_inactive = h.reg_session(owner.id, cfg_api.id, false, true);
    let _stale_orphan = h.reg_session(owner.id, cfg_api.id, true, false);

    let closed = close(&h, owner.id).expect("close_project_terminals");
    assert_eq!(closed.closed_config_ids, vec![cfg_api.id, cfg_sh.id]);
    h.assert_exited(&[old_api_sid, old_sh_sid]);
    assert!(!Path::new(&old_api_log).exists() && !Path::new(&old_sh_log).exists());
    assert!(h
        .reg
        .sessions_by_config_id(owner.id, cfg_api.id)
        .expect("api sessions")
        .is_empty());
    assert!(h
        .reg
        .sessions_by_config_id(owner.id, cfg_sh.id)
        .expect("sh sessions")
        .is_empty());

    let cfgs = ProjectRepository::new(&h.db.connection)
        .list_project_terminal_configs(owner.id)
        .expect("cfgs");
    assert_eq!(cfgs.len(), 2);
    for (actual, expected) in cfgs.iter().zip([&cfg_api, &cfg_sh]) {
        assert_eq!(
            (
                actual.id,
                &actual.name,
                &actual.working_dir,
                &actual.launch_command
            ),
            (
                expected.id,
                &expected.name,
                &expected.working_dir,
                &expected.launch_command
            )
        );
    }

    let listed = h.assert_isolated(owner.id, temp_sid, other_t.session_id);
    assert_eq!(listed.terminals.len(), 2);
    assert_eq!(
        (
            listed.terminals[0].config_id,
            listed.terminals[0].session_id
        ),
        (cfg_api.id, 0)
    );
    assert_eq!(
        (
            listed.terminals[1].config_id,
            listed.terminals[1].session_id
        ),
        (cfg_sh.id, 0)
    );

    let restarted = h
        .svc()
        .ensure_project_terminals(
            h.dir.path(),
            EnsureProjectTerminalsInput {
                project_id: owner.id,
            },
            &h.reg,
            &h.pty,
        )
        .expect("ensure after close");
    assert!(restarted.shell_failures.is_empty());
    assert_eq!(restarted.terminals.len(), 2);
    h.assert_active(&restarted.terminals[0], &cfg_api);
    h.assert_active(&restarted.terminals[1], &cfg_sh);
    h.kill_all(&[
        restarted.terminals[0].session_id,
        restarted.terminals[1].session_id,
        temp_sid,
        other_t.session_id,
        stale_inactive,
    ]);
}

#[test]
fn close_is_idempotent_when_empty() {
    let h = Harness::new();
    let project = h.project("empty-close", "empty-close-repo");
    let closed = close(&h, project.id).expect("close empty");
    assert!(closed.closed_config_ids.is_empty());
}

#[test]
fn close_project_terminals_returns_project_not_found_for_missing_project() {
    let h = Harness::new();
    let error = ProjectTerminalService::close_project_terminals_in_data_dir(
        h.dir.path(),
        CloseProjectTerminalsInput { project_id: 99_999 },
        &h.reg,
        &h.pty,
    )
    .expect_err("close_project_terminals should fail when project is missing");
    assert_eq!(error.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn close_propagates_kill_error_and_preserves_configs() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let project = h.project("fail-close", "fail-close-repo");
    let term = h.create_term(project.id);
    h.pty.fail_kill_for_session_for_test(term.session_id);

    let err =
        close(&h, project.id).expect_err("close_project_terminals should propagate kill error");
    assert_eq!(err.code, CommandErrorCode::ProjectTerminalPersistenceFailed);

    let cfgs = ProjectRepository::new(&h.db.connection)
        .list_project_terminal_configs(project.id)
        .expect("cfgs");
    assert_eq!(cfgs.len(), 1);
    assert_eq!(
        (
            cfgs[0].id,
            &cfgs[0].name,
            &cfgs[0].working_dir,
            &cfgs[0].launch_command
        ),
        (
            term.config_id,
            &term.name,
            &term.working_dir,
            &term.launch_command
        )
    );
    assert!(h.pty.contains(term.session_id));
    assert_eq!(
        h.reg
            .sessions_by_config_id(project.id, term.config_id)
            .expect("sessions")
            .len(),
        1
    );
    h.kill_all(&[term.session_id]);
}

#[test]
fn close_skips_config_deleted_before_config_lock() {
    let _env = pty_test_lock();
    let h = Harness::new();
    let project = h.project("race-close", "race-close-repo");
    let cfg_deleted = h.cfg(project.id, "Deleted", &project.repo_path, "sleep 30");
    let cfg_kept = h.cfg(project.id, "Kept", &project.repo_path, "sleep 30");
    let ensured = h
        .svc()
        .ensure_project_terminals(
            h.dir.path(),
            EnsureProjectTerminalsInput {
                project_id: project.id,
            },
            &h.reg,
            &h.pty,
        )
        .expect("ensure");
    let (deleted_sid, kept_sid) = (
        ensured.terminals[0].session_id,
        ensured.terminals[1].session_id,
    );

    let (locked_tx, locked_rx) = mpsc::channel();
    let (listed_tx, listed_rx) = mpsc::sync_channel(1);
    let (release_tx, release_rx) = mpsc::channel();
    let _hook = BeforeCloseConfigLockGuard::install(project.id, cfg_deleted.id, move || {
        listed_tx.send(()).expect("signal listed");
    });
    let closed = std::thread::scope(|scope| {
        let reg = &h.reg;
        let pty = &h.pty;
        let data_dir = h.dir.path();
        let locker = scope.spawn(move || {
            reg.with_config_lock(project.id, cfg_deleted.id, || {
                locked_tx.send(()).expect("signal locked");
                release_rx.recv().expect("wait release");
                let db = DatabaseConfig::new(data_dir).open().expect("open db");
                ProjectRepository::new(&db.connection)
                    .delete_project_terminal_config(project.id, cfg_deleted.id)
                    .expect("delete cfg");
                Ok(())
            })
            .expect("config lock");
        });
        locked_rx.recv().expect("wait locked");
        let closer = scope.spawn(move || {
            ProjectTerminalService::close_project_terminals_in_data_dir(
                data_dir,
                CloseProjectTerminalsInput {
                    project_id: project.id,
                },
                reg,
                pty,
            )
            .expect("close_project_terminals")
        });
        listed_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("wait closer listed configs");
        release_tx.send(()).expect("signal release");
        locker.join().expect("locker join");
        closer.join().expect("closer join")
    });

    assert_eq!(closed.closed_config_ids, vec![cfg_kept.id]);
    h.assert_exited(&[kept_sid]);
    assert!(h
        .reg
        .sessions_by_config_id(project.id, cfg_kept.id)
        .expect("kept sessions")
        .is_empty());
    assert!(h.pty.contains(deleted_sid));
    assert_eq!(
        h.reg
            .sessions_by_config_id(project.id, cfg_deleted.id)
            .expect("deleted sessions")
            .len(),
        1
    );
    let cfgs = ProjectRepository::new(&h.db.connection)
        .list_project_terminal_configs(project.id)
        .expect("cfgs");
    assert_eq!(cfgs.len(), 1);
    assert_eq!(cfgs[0].id, cfg_kept.id);
    h.kill_all(&[deleted_sid, kept_sid]);
}
