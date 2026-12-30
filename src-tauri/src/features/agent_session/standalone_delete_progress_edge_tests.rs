//! Edge-case progress event tests for standalone agent session deletion.

use std::fs;

use rusqlite::params;

use super::super::multi_session_worktree_reuse_tests::setup_worktree_env;
use super::standalone_delete_progress_tests::{
    assert_common_fields, delete_and_capture, input_for, phases, seed_session_with_log,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::types::delete_progress::DeleteProgressPhase as P;

#[test]
fn standalone_delete_pty_present_without_matching_temp_terminal_skips_stopping_runtime() {
    let env = setup_worktree_env();
    seed_session_with_log(
        &env.conn,
        &env.data_dir,
        61,
        1,
        None,
        &env.repo.to_string_lossy(),
        "closed",
    );
    let empty_pty = PtySessionManager::new();
    let terminals = ProjectTerminalRegistry::new();
    // config_id = -1 attaches to agent_session_id = Some(1), not 61.
    let other_temp_sid = terminals.register_for_test_session(1, -1, false);
    assert!(terminals.contains_session(other_temp_sid));
    assert!(!terminals.has_temporary_sessions_for_agent_session(61));

    let (res, events) = delete_and_capture(
        &env.conn,
        input_for(1, 61, false),
        Some(&empty_pty),
        None,
        Some(&terminals),
    );
    res.expect("delete standalone with empty pty and unrelated temp terminal");
    assert_eq!(phases(&events), vec![P::DeletingRecord, P::CleaningStorage]);
    assert_common_fields(&events, 1, 61);
    assert!(events.iter().all(|event| event.detail.is_none()));
}

#[test]
fn standalone_delete_worktree_missing_branch_skips_cleaning_worktree() {
    let env = setup_worktree_env();
    let wt_dir = env.temp.path().join("managed-wt-no-branch");
    fs::create_dir_all(&wt_dir).expect("create fake worktree dir");
    let wt_str = wt_dir.to_string_lossy().to_string();
    seed_session_with_log(
        &env.conn,
        &env.data_dir,
        62,
        1,
        None,
        &env.repo.to_string_lossy(),
        "closed",
    );
    env.conn
        .execute(
            "UPDATE agent_sessions SET workspace_mode = 'worktree', worktree_owner = 'redwhisk', \
             workspace_path = ?1, workspace_branch = NULL WHERE id = 62",
            params![wt_str],
        )
        .expect("configure managed worktree without branch");

    let (res, events) = delete_and_capture(&env.conn, input_for(1, 62, true), None, None, None);
    res.expect("delete standalone worktree with missing branch");
    assert_eq!(phases(&events), vec![P::DeletingRecord, P::CleaningStorage]);
    assert_common_fields(&events, 1, 62);
    assert!(events.iter().all(|event| event.detail.is_none()));
    assert!(!events[0].steps.contains(&P::CleaningWorktree));
}
