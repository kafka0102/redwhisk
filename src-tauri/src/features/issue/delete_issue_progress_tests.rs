//! Tests for issue deletion progress events across local, squad, worktree, and remote host paths.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use super::delete_issue_progress::run_delete_issue_command_with_emitters;
use super::github_issue_mirror::ForgeIssueError;
use super::session_runtime_cleanup::IssueRuntimeCleanupContext;
use super::sync_delete_host::resolve_host_delete_target;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::git::worktree::branch_exists;
use crate::types::delete_progress::{
    DeleteProgressEvent, DeleteProgressPhase as P, DeleteProgressScope as S,
};
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue::{DeleteIssueInput, DeleteIssueResult};

struct TestEnv {
    _temp: TempDir,
    data_dir: PathBuf,
    repo_dir: PathBuf,
    conn: Connection,
    project_id: i64,
    profile_id: i64,
}

struct DelOut {
    res: Result<DeleteIssueResult, CommandError>,
    events: Vec<DeleteProgressEvent>,
    list: Vec<(i64, Option<i64>, &'static str)>,
    roots: Vec<i64>,
}

fn setup_env(with_git: bool) -> TestEnv {
    let temp = tempdir().expect("temp dir");
    let (data_dir, repo_dir) = (temp.path().join("data"), temp.path().join("repo"));
    fs::create_dir_all(&repo_dir).expect("repo dir");
    if with_git {
        for args in [
            ["init"].as_slice(),
            &["config", "user.name", "RedWhisk Test"],
            &["config", "user.email", "test@redwhisk.local"],
            &["commit", "--allow-empty", "-m", "init"],
        ] {
            let ok = Command::new("git")
                .args(args)
                .current_dir(&repo_dir)
                .status()
                .unwrap()
                .success();
            assert!(ok, "git {args:?} failed");
        }
    }
    let db = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    let conn = db.connection;
    conn.execute("INSERT INTO projects (name, repo_path, created_at, last_opened_at) VALUES ('App', ?1, 1, 1)", params![repo_dir.to_str().unwrap()]).unwrap();
    let project_id = conn.last_insert_rowid();
    conn.execute("INSERT INTO agent_profiles (name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled) VALUES ('Codex', 'codex', 'codex', 'project', ?1, 'full-access', 1, '', '', 0, 'json', 1)", params![project_id]).unwrap();
    let profile_id = conn.last_insert_rowid();
    TestEnv {
        _temp: temp,
        data_dir,
        repo_dir,
        conn,
        project_id,
        profile_id,
    }
}

fn add_issue(env: &TestEnv, number: i64, source: &str) -> i64 {
    env.conn.execute("INSERT INTO issues (project_id, number, title, description, status, source, created_at, updated_at, status_changed_at, del) VALUES (?1, ?2, 'Issue', '', 'backlog', ?3, 10, 20, 20, 0)", params![env.project_id, number, source]).unwrap();
    env.conn.last_insert_rowid()
}

fn add_remote(env: &TestEnv, local_num: i64, provider: &str, ext_num: i64) -> i64 {
    let id = add_issue(env, local_num, "remote");
    env.conn.execute("INSERT INTO issue_external_refs (issue_id, project_id, provider, host, repo, external_id, external_number, external_url, remote_state, remote_updated_at, synced_at, sync_status) VALUES (?1, ?2, ?3, 'example.test', 'acme/redwhisk', ?4, ?5, 'https://example.test/issues/1', 'open', 10, 10, 'synced')", params![id, env.project_id, provider, ext_num.to_string(), ext_num]).unwrap();
    id
}

fn add_session(
    env: &TestEnv,
    issue_id: i64,
    num: i64,
    mode: &str,
    wt_dir: Option<&Path>,
    branch: Option<&str>,
    log_file: &Path,
) -> i64 {
    let wt = wt_dir.map(|p| p.to_str().unwrap());
    let working = wt.unwrap_or_else(|| env.repo_dir.to_str().unwrap());
    env.conn.execute("INSERT INTO agent_sessions (project_id, issue_id, number, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, workspace_mode, workspace_branch, workspace_path, worktree_owner, log_path, display_mode, list_inserted_at, last_active_at, started_at, del) VALUES (?1, ?2, ?3, ?4, 'stopped', 'none', ?5, 'codex', '', ?6, ?7, ?8, 'redwhisk', ?9, 'json', 10, 10, 10, 0)", params![env.project_id, issue_id, num, env.profile_id, working, mode, branch, wt, log_file.to_str().unwrap()]).unwrap();
    env.conn.last_insert_rowid()
}

fn add_worktree_issue(
    env: &TestEnv,
    num: i64,
    branch: &str,
    on_disk: bool,
) -> (i64, i64, PathBuf, PathBuf, PathBuf) {
    let wt_dir = env._temp.path().join(branch);
    if on_disk {
        let ok = Command::new("git")
            .args(["worktree", "add", "-b", branch, wt_dir.to_str().unwrap()])
            .current_dir(&env.repo_dir)
            .status()
            .unwrap()
            .success();
        assert!(ok);
    }
    let log_file = env.data_dir.join(format!("{branch}.jsonl"));
    fs::write(&log_file, "{}\n").unwrap();
    let issue_id = add_issue(env, num, "local");
    let sid = add_session(
        env,
        issue_id,
        num,
        "worktree",
        Some(&wt_dir),
        Some(branch),
        &log_file,
    );
    env.conn.execute("INSERT INTO managed_worktrees (project_id, issue_id, workspace_path, workspace_branch, worktree_owner, ref_count, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'redwhisk', 1, 'active', 10, 10)", params![env.project_id, issue_id, wt_dir.to_str().unwrap(), branch]).unwrap();
    let wt_id = env.conn.last_insert_rowid();
    env.conn.execute("INSERT INTO worktree_session_refs (worktree_id, session_id, created_at) VALUES (?1, ?2, 10)", params![wt_id, sid]).unwrap();
    let attach_dir = env.data_dir.join("agent-attachments").join(sid.to_string());
    fs::create_dir_all(&attach_dir).unwrap();
    fs::write(attach_dir.join("note.txt"), "hello").unwrap();
    (issue_id, sid, wt_dir, log_file, attach_dir)
}

fn del_flag(conn: &Connection, table: &str, id: i64) -> i64 {
    conn.query_row(
        &format!("SELECT del FROM {table} WHERE id = ?1"),
        params![id],
        |r| r.get(0),
    )
    .unwrap()
}

fn run_del_hook(
    env: &TestEnv,
    issue_id: i64,
    sync_delete_host: bool,
    on_event: impl Fn(&DeleteProgressEvent),
    host_delete: impl FnOnce(&str, i64, &str) -> Result<(), CommandError>,
) -> DelOut {
    let (pty, agents, terminals) = (
        PtySessionManager::new(),
        AgentSessionRegistry::new(),
        ProjectTerminalRegistry::new(),
    );
    let (events, roots, list) = (
        Mutex::new(Vec::new()),
        Arc::new(Mutex::new(Vec::new())),
        Arc::new(Mutex::new(Vec::new())),
    );
    let (r_ref, l_ref) = (Arc::clone(&roots), Arc::clone(&list));
    let sink = |e: DeleteProgressEvent| {
        on_event(&e);
        events.lock().unwrap().push(e);
    };
    let ctx = IssueRuntimeCleanupContext {
        data_dir: &env.data_dir,
        project_id: env.project_id,
        pty_sessions: &pty,
        agent_sessions: &agents,
        project_terminals: &terminals,
    };
    let res = run_delete_issue_command_with_emitters(
        ctx,
        DeleteIssueInput {
            project_id: env.project_id,
            issue_id,
            sync_delete_host,
        },
        Some(&sink),
        host_delete,
        |_, pid| r_ref.lock().unwrap().push(pid),
        |pid, sid, reason| l_ref.lock().unwrap().push((pid, sid, reason)),
    );
    let list_out = list.lock().unwrap().clone();
    let roots_out = roots.lock().unwrap().clone();
    DelOut {
        res,
        events: events.into_inner().unwrap(),
        list: list_out,
        roots: roots_out,
    }
}

fn run_del_local(env: &TestEnv, issue_id: i64) -> DelOut {
    run_del_hook(
        env,
        issue_id,
        false,
        |_| {},
        |_, _, _| panic!("unexpected host delete"),
    )
}

fn assert_seq(events: &[DeleteProgressEvent], expected: &[P]) {
    assert_eq!(events.iter().map(|e| e.phase).collect::<Vec<_>>(), expected);
    assert!(events.iter().all(|e| e.steps == expected));
}

#[test]
fn delete_issue_progress_pure_local_without_sessions_or_worktree() {
    let env = setup_env(false);
    let issue_id = add_issue(&env, 1, "local");
    let out = run_del_local(&env, issue_id);
    out.res.expect("ok");
    assert_eq!(del_flag(&env.conn, "issues", issue_id), 1);
    assert!(out.list.is_empty() && out.roots.is_empty());
    assert_seq(&out.events, &[P::DeletingRecord, P::CleaningStorage]);
    assert!(out.events.iter().all(|e| e.scope == S::Issue
        && e.project_id == env.project_id
        && e.issue_id == Some(issue_id)
        && e.session_id.is_none()
        && e.detail.is_none()));
}

#[test]
fn delete_issue_progress_with_squad_sessions_and_no_worktree() {
    let env = setup_env(false);
    let issue_id = add_issue(&env, 2, "local");
    let (log_a, log_b) = (env.data_dir.join("a.jsonl"), env.data_dir.join("b.jsonl"));
    fs::write(&log_a, "a\n").unwrap();
    fs::write(&log_b, "b\n").unwrap();
    let sa = add_session(&env, issue_id, 1, "current_branch", None, None, &log_a);
    let sb = add_session(&env, issue_id, 2, "current_branch", None, None, &log_b);
    let (aa, ab) = (
        env.data_dir.join("agent-attachments").join(sa.to_string()),
        env.data_dir.join("agent-attachments").join(sb.to_string()),
    );
    fs::create_dir_all(&aa).unwrap();
    fs::create_dir_all(&ab).unwrap();
    let out = run_del_local(&env, issue_id);
    out.res.expect("ok");
    assert_eq!(
        (
            del_flag(&env.conn, "issues", issue_id),
            del_flag(&env.conn, "agent_sessions", sa),
            del_flag(&env.conn, "agent_sessions", sb)
        ),
        (1, 1, 1)
    );
    assert!(!log_a.exists() && !log_b.exists() && !aa.exists() && !ab.exists());
    assert_eq!(
        out.list,
        vec![(env.project_id, Some(sb), "session_deleted")]
    );
    assert!(out.roots.is_empty());
    assert_seq(
        &out.events,
        &[P::DeletingRecord, P::StoppingRuntime, P::CleaningStorage],
    );
    assert!(out.events.iter().all(|e| e.detail.is_none()));
}

#[test]
fn delete_issue_progress_soft_deleted_only_session_keeps_stopping_runtime() {
    let env = setup_env(false);
    let issue_id = add_issue(&env, 3, "local");
    let log = env.data_dir.join("soft-del.jsonl");
    fs::write(&log, "x\n").unwrap();
    let sid = add_session(&env, issue_id, 1, "current_branch", None, None, &log);
    env.conn
        .execute("UPDATE agent_sessions SET del = 1 WHERE id = ?1", [sid])
        .unwrap();
    let out = run_del_local(&env, issue_id);
    out.res.expect("ok");
    assert!(!log.exists() && out.roots.is_empty());
    assert_seq(
        &out.events,
        &[P::DeletingRecord, P::StoppingRuntime, P::CleaningStorage],
    );
}

#[test]
fn delete_issue_progress_with_owned_worktree_orders_storage_after_worktree_cleanup() {
    let env = setup_env(true);
    let (issue_id, sid, wt_dir, log_file, attach_dir) =
        add_worktree_issue(&env, 99, "issue-99-redwhisk", true);
    let at_wt = Mutex::new(None);
    let out = run_del_hook(
        &env,
        issue_id,
        false,
        |e| {
            if e.phase == P::CleaningWorktree {
                *at_wt.lock().unwrap() =
                    Some((wt_dir.exists(), log_file.exists(), attach_dir.exists()));
            }
        },
        |_, _, _| panic!("unexpected host delete"),
    );
    out.res.expect("ok");
    assert_eq!(*at_wt.lock().unwrap(), Some((true, true, true)));
    assert!(!wt_dir.exists() && !branch_exists(&env.repo_dir, "issue-99-redwhisk").unwrap());
    assert!(!log_file.exists() && !attach_dir.exists());
    assert_eq!(
        out.list,
        vec![(env.project_id, Some(sid), "session_deleted")]
    );
    assert_eq!(out.roots, vec![env.project_id]);
    assert_seq(
        &out.events,
        &[
            P::DeletingRecord,
            P::StoppingRuntime,
            P::CleaningWorktree,
            P::CleaningStorage,
        ],
    );
    assert_eq!(out.events[2].detail.as_deref(), Some("issue-99-redwhisk"));
    assert!(
        out.events[0].detail.is_none()
            && out.events[1].detail.is_none()
            && out.events[3].detail.is_none()
    );
}

#[test]
fn delete_issue_progress_with_shared_or_missing_worktree_skips_cleaning_worktree() {
    let env = setup_env(true);
    let (shared_id, _, shared_dir, _, _) =
        add_worktree_issue(&env, 10, "issue-shared-redwhisk", true);
    let other_id = add_issue(&env, 500, "local");
    let other_sid = add_session(
        &env,
        other_id,
        500,
        "current_branch",
        None,
        None,
        &env.data_dir.join("o.jsonl"),
    );
    let wt_id: i64 = env
        .conn
        .query_row(
            "SELECT id FROM managed_worktrees WHERE workspace_branch = 'issue-shared-redwhisk'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    env.conn.execute("INSERT INTO worktree_session_refs (worktree_id, session_id, created_at) VALUES (?1, ?2, 11)", params![wt_id, other_sid]).unwrap();
    let out1 = run_del_local(&env, shared_id);
    out1.res.expect("ok");
    assert!(shared_dir.exists() && out1.roots.is_empty());
    assert_seq(
        &out1.events,
        &[P::DeletingRecord, P::StoppingRuntime, P::CleaningStorage],
    );

    let (missing_id, _, _, _, _) = add_worktree_issue(&env, 20, "issue-missing-redwhisk", false);
    let out2 = run_del_local(&env, missing_id);
    out2.res.expect("ok");
    assert_seq(
        &out2.events,
        &[P::DeletingRecord, P::StoppingRuntime, P::CleaningStorage],
    );
}

#[test]
fn delete_issue_progress_remote_sync_delete_success_for_github_and_gitlab() {
    for (provider, prog, ext_num) in [("github", "gh", 128), ("gitlab", "glab", 256)] {
        let env = setup_env(false);
        let issue_id = add_remote(&env, 10, provider, ext_num);
        assert_eq!(
            resolve_host_delete_target(&env.conn, env.project_id, issue_id).unwrap(),
            (prog, ext_num)
        );
        let call = Mutex::new(None);
        let out = run_del_hook(
            &env,
            issue_id,
            true,
            |_| {},
            |p, n, r| {
                *call.lock().unwrap() = Some((p.to_string(), n, r.to_string()));
                Ok(())
            },
        );
        out.res.expect("ok");
        assert_eq!(del_flag(&env.conn, "issues", issue_id), 1);
        assert_eq!(
            call.into_inner().unwrap(),
            Some((
                prog.to_string(),
                ext_num,
                env.repo_dir.to_str().unwrap().to_string()
            ))
        );
        assert_seq(
            &out.events,
            &[P::DeletingRemoteHost, P::DeletingRecord, P::CleaningStorage],
        );
        assert_eq!(
            out.events[0].detail.as_deref(),
            Some(format!("#{ext_num}").as_str())
        );
        assert!(out.events[1].detail.is_none() && out.events[2].detail.is_none());
    }
}

#[test]
fn delete_issue_progress_remote_prevalidation_failures_emit_zero_events() {
    let env = setup_env(false);
    let local_id = add_issue(&env, 1, "local");
    let no_ref_id = add_issue(&env, 2, "remote");
    for (issue_id, code, reason) in [
        (
            local_id,
            CommandErrorCode::IssueValidationFailed,
            Some("syncDeleteHostNotRemote"),
        ),
        (
            no_ref_id,
            CommandErrorCode::IssueValidationFailed,
            Some("syncDeleteHostIdentityMissing"),
        ),
        (999_999, CommandErrorCode::IssueNotFound, None),
    ] {
        let out = run_del_hook(
            &env,
            issue_id,
            true,
            |_| {},
            |_, _, _| panic!("must not call host"),
        );
        let err = out.res.expect_err("must fail");
        assert_eq!(err.code, code);
        if let Some(r) = reason {
            assert_eq!(err.reason.as_deref(), Some(r));
        }
        assert!(out.events.is_empty());
    }
    assert_eq!(
        (
            del_flag(&env.conn, "issues", local_id),
            del_flag(&env.conn, "issues", no_ref_id)
        ),
        (0, 0)
    );
}

#[test]
fn delete_issue_progress_remote_cli_failure_stops_after_remote_host_and_keeps_local() {
    let env = setup_env(false);
    let issue_id = add_remote(&env, 10, "github", 128);
    let log_path = env.data_dir.join("remote-fail.jsonl");
    fs::write(&log_path, "keep\n").unwrap();
    let sid = add_session(&env, issue_id, 1, "current_branch", None, None, &log_path);
    let out = run_del_hook(
        &env,
        issue_id,
        true,
        |_| {},
        |_, _, _| Err(ForgeIssueError::Offline.sync_delete_host_failure()),
    );
    let err = out.res.expect_err("must fail");
    assert_eq!(err.code, CommandErrorCode::ForgeUnavailable);
    assert_eq!(err.reason.as_deref(), Some("syncDeleteHostOffline"));
    assert_eq!(
        (
            del_flag(&env.conn, "issues", issue_id),
            del_flag(&env.conn, "agent_sessions", sid)
        ),
        (0, 0)
    );
    assert!(log_path.exists() && out.list.is_empty() && out.roots.is_empty());
    assert_eq!(out.events.len(), 1);
    assert_eq!(out.events[0].phase, P::DeletingRemoteHost);
    assert_eq!(out.events[0].detail.as_deref(), Some("#128"));
    assert_eq!(
        out.events[0].steps,
        vec![
            P::DeletingRemoteHost,
            P::DeletingRecord,
            P::StoppingRuntime,
            P::CleaningStorage
        ]
    );
}
