//! `list_agent_sessions` 的 `original_session_unavailable_reason` 与 `provider_session_id` 矩阵测试。

use std::ffi::OsString;
use std::fs;
use std::path::Path;

use chrono::{DateTime, SecondsFormat};
use rusqlite::params;

use crate::agent::command_detector::pin_test_interactive_shell_path;
use crate::db::agent_profile_repository::AgentProfileRow;
use crate::features::agent_session::grok_tui_archive::encode_grok_session_cwd;
use crate::features::agent_session::original_session::build_original_session_launch_spec;
use crate::features::agent_session::tui_start_tests::{
    open_db, service, test_pty, write_sleep_script,
};
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::types::agent_profile::{AgentScope, AgentType};
use crate::types::agent_session::{
    AgentSessionAttention, AgentSessionListItem, AgentSessionRecord, AgentSessionStatus,
    WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_original::OriginalSessionUnavailableReason;

use super::{call_open, seed_session, SeedSpec, ShellGuard};

#[test]
fn list_agent_sessions_computes_original_session_unavailable_reason_matrix() {
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let ws_dir = temp.path().join("ws-exists");
    let missing_ws = temp.path().join("ws-missing");
    let missing_repo = temp.path().join("repo-missing");
    fs::create_dir_all(&repo_dir).expect("repo");
    fs::create_dir_all(&ws_dir).expect("ws");
    let db = open_db(temp.path());
    let conn = &db.connection;
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', ?1, 1, 1), (2, 'P2', ?2, 1, 1)",
        params![repo_dir.to_string_lossy(), missing_repo.to_string_lossy()],
    )
    .expect("projects");
    for (pid, kind) in [
        (101, "codex"),
        (102, "claude"),
        (103, "opencode"),
        (104, "grok"),
        (105, "deepseek"),
        (106, "antigravity"),
    ] {
        conn.execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (?1, ?2, ?2, ?2, 'global', NULL, 'auto', 0, '', '', 0, 'tui', 1)",
            params![pid, kind],
        )
        .expect("profile");
    }
    for (iid, proj, st) in [
        (11, 1, "running"),
        (12, 1, "review"),
        (13, 1, "backlog"),
        (14, 1, "completed"),
        (15, 1, "completed"),
        (16, 1, "completed"),
        (17, 1, "completed"),
        (18, 1, "completed"),
        (19, 1, "completed"),
        (20, 1, "completed"),
        (21, 1, "completed"),
        (22, 1, "completed"),
        (23, 2, "completed"),
    ] {
        conn.execute(
            "INSERT INTO issues (
               id, project_id, number, title, description, status, created_at, updated_at, del
             ) VALUES (?1, ?2, ?1, 'I', '', ?3, 1, 1, 0)",
            params![iid, proj, st],
        )
        .expect("issue");
    }
    let rows = [
        (1, 1, Some(11), 101, None, &missing_ws, "running"),
        (2, 1, Some(12), 105, None, &missing_ws, "running"),
        (3, 1, Some(13), 104, Some("  "), &missing_ws, "stopped"),
        (4, 1, None, 105, None, &missing_ws, "closed"),
        (5, 1, Some(14), 105, Some("ds-1"), &ws_dir, "closed"),
        (6, 1, Some(15), 101, Some("   "), &ws_dir, "closed"),
        (7, 1, Some(16), 104, Some("g-1"), &ws_dir, "closed"),
        (8, 1, Some(17), 103, Some("o-1"), &ws_dir, "closed"),
        (9, 1, Some(18), 104, Some("g-2"), &missing_ws, "closed"),
        (10, 1, Some(19), 103, Some("o-2"), &missing_ws, "closed"),
        (11, 1, Some(20), 101, Some("c-1"), &missing_ws, "closed"),
        (12, 1, Some(21), 102, Some("cl-1"), &missing_ws, "closed"),
        (13, 1, Some(22), 106, Some("ag-1"), &missing_ws, "closed"),
        (14, 2, Some(23), 101, Some("c-2"), &missing_ws, "closed"),
    ];
    for (sid, proj, iid, pid, psid, ws, st) in rows {
        conn.execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, agent_profile_id, provider_session_id,
               status, attention, working_dir, workspace_path, command_snapshot,
               prompt_snapshot, log_path, last_active_at, started_at, del
             ) VALUES (?1, ?2, ?1, ?3, ?4, ?5, ?6, 'none', ?7, ?7, 'cmd', '', '/tmp/s.log', 1, 1, 0)",
            params![sid, proj, iid, pid, psid, st, ws.to_string_lossy()],
        )
        .expect("session");
    }

    let svc = service(conn);
    let p1 = svc.list_agent_sessions(1).expect("list p1").sessions;
    let p2 = svc.list_agent_sessions(2).expect("list p2").sessions;
    let find = |list: &[AgentSessionListItem], id: i64| {
        list.iter().find(|s| s.session_id == id).unwrap().clone()
    };

    for non_done in [1, 2, 3, 4] {
        assert_eq!(
            find(&p1, non_done).original_session_unavailable_reason,
            None
        );
    }
    assert_eq!(find(&p1, 3).provider_session_id, None);
    assert_eq!(
        find(&p1, 5).original_session_unavailable_reason,
        Some(OriginalSessionUnavailableReason::TuiResumeNotSupported)
    );
    assert_eq!(find(&p1, 6).provider_session_id, None);
    assert_eq!(
        find(&p1, 6).original_session_unavailable_reason,
        Some(OriginalSessionUnavailableReason::MissingSessionId)
    );
    assert_eq!(find(&p1, 7).original_session_unavailable_reason, None);
    assert_eq!(find(&p1, 8).original_session_unavailable_reason, None);
    assert_eq!(
        find(&p1, 9).original_session_unavailable_reason,
        Some(OriginalSessionUnavailableReason::WorkspaceMissingUnsupportedAgent)
    );
    assert_eq!(
        find(&p1, 10).original_session_unavailable_reason,
        Some(OriginalSessionUnavailableReason::WorkspaceMissingUnsupportedAgent)
    );
    for fallback_ok in [11, 12, 13] {
        assert_eq!(
            find(&p1, fallback_ok).original_session_unavailable_reason,
            None
        );
    }
    assert_eq!(find(&p1, 11).provider_session_id.as_deref(), Some("c-1"));
    assert_eq!(
        find(&p2, 14).original_session_unavailable_reason,
        Some(OriginalSessionUnavailableReason::ProjectDirMissing)
    );
}

#[test]
fn open_original_agent_session_backfills_grok_id_and_builds_clean_specs() {
    let (_pty_guard, pty) = test_pty();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let _shell = ShellGuard::set("/bin/sh");
    let temp = tempfile::tempdir().expect("temp");
    let home = temp.path();
    let data_dir = home.join(".redwhisk");
    let repo_dir = home.join("repo");
    let ws_dir = home.join("ws");
    fs::create_dir_all(&data_dir).expect("data");
    fs::create_dir_all(&repo_dir).expect("repo");
    fs::create_dir_all(&ws_dir).expect("ws");
    let script = home.join("grok");
    write_sleep_script(&script);

    let encoded = encode_grok_session_cwd(&ws_dir.to_string_lossy());
    let summary_dir = home
        .join(".grok/sessions")
        .join(encoded)
        .join("grok-backfill-1");
    fs::create_dir_all(&summary_dir).expect("summary dir");
    let created_at = DateTime::from_timestamp_millis(1_500)
        .expect("ts")
        .to_rfc3339_opts(SecondsFormat::Micros, true);
    fs::write(
        summary_dir.join("summary.json"),
        format!(
            r#"{{"info":{{"id":"grok-backfill-1","cwd":"{}"}},"created_at":"{created_at}"}}"#,
            ws_dir.display()
        ),
    )
    .expect("summary");

    let db = open_db(&data_dir);
    let repo = repo_dir.to_string_lossy().to_string();
    let ws = ws_dir.to_string_lossy().to_string();
    let cmd = script.to_string_lossy().to_string();
    let seed = seed_session(
        &db.connection,
        SeedSpec::completed(&repo, &ws, "grok", &cmd, None),
    );
    let registry = ProjectTerminalRegistry::new();
    let res = call_open(
        &service(&db.connection),
        &data_dir,
        seed.session_id,
        &registry,
        &pty,
    )
    .expect("grok backfill open");
    assert!(!res.used_fallback_dir);
    assert_eq!(
        res.launch_command,
        format!("{cmd} --resume grok-backfill-1")
    );
    let _ = pty.kill(res.terminal_session_id);

    // 验证 Grok json 剥离 agent stdio，Claude / Antigravity 回落不加 -C，且均无 hook env。
    let dummy_session = |mode: &str, snap: &str| AgentSessionRecord {
        id: 1,
        number: 1,
        project_id: 1,
        issue_id: Some(11),
        title: None,
        agent_profile_id: 101,
        workflow_skill_name: None,
        provider_session_id: Some("id-1".into()),
        status: AgentSessionStatus::Closed,
        attention: AgentSessionAttention::None,
        working_dir: ws.clone(),
        command_snapshot: snap.into(),
        prompt_snapshot: String::new(),
        display_mode: mode.into(),
        workspace_mode: WorkspaceMode::Worktree,
        target_branch: None,
        workspace_branch: None,
        workspace_path: Some(ws.clone()),
        origin_branch: None,
        worktree_owner: WorktreeOwner::Redwhisk,
        worktree_root_path: None,
        worktree_setup_command: None,
        log_path: String::new(),
        runtime_log_path: None,
        latest_output: None,
        last_active_at: 1,
        started_at: 1,
        closed_at: Some(2),
        session_kind: crate::types::agent_session::AgentSessionKind::SingleExecution,
        parent_session_id: None,
        workflow_run_node_id: None,
    };
    let dummy_profile = |agent_type: AgentType, command: &str| AgentProfileRow {
        id: 101,
        name: "A".into(),
        agent_type,
        command: command.into(),
        scope: AgentScope::Project,
        project_id: Some(1),
        mode: "full-access".into(),
        dangerous: true,
        default_skill: String::new(),
        prompt_template: String::new(),
        del: 0,
        display_mode: "json".into(),
        enabled: true,
        display_order: Some(1),
    };

    let grok_spec = build_original_session_launch_spec(
        Path::new("/tmp/d"),
        &dummy_session("json", "grok agent stdio"),
        &dummy_profile(AgentType::Grok, "grok"),
        "g-9",
        &ws,
        false,
        None,
    );
    assert_eq!(
        grok_spec.launch_command,
        "grok --resume g-9 --always-approve"
    );
    assert!(grok_spec.extra_env.is_empty());

    let claude_spec = build_original_session_launch_spec(
        Path::new("/tmp/d"),
        &dummy_session("tui", "claude --permission-mode bypassPermissions"),
        &dummy_profile(AgentType::Claude, "claude"),
        "cl-9",
        &repo,
        true,
        None,
    );
    assert_eq!(
        claude_spec.launch_command,
        "claude --resume cl-9 --permission-mode bypassPermissions"
    );
    assert!(claude_spec.extra_env.is_empty());

    let agy_spec = build_original_session_launch_spec(
        Path::new("/tmp/d"),
        &dummy_session("json", "agy acp"),
        &dummy_profile(AgentType::Antigravity, "agy"),
        "ag-9",
        &repo,
        true,
        None,
    );
    let expected_agy = crate::agent::descriptor_for(&AgentType::Antigravity)
        .prepare_tui_spawn_command("agy -r ag-9 --dangerously-skip-permissions", &repo);
    assert_eq!(agy_spec.launch_command, expected_agy);
    assert!(
        agy_spec.launch_command.contains("--settings ")
            && agy_spec.launch_command.contains("trustedWorkspaces")
            && agy_spec.launch_command.contains(&repo),
        "{}",
        agy_spec.launch_command
    );
    assert!(agy_spec.extra_env.is_empty());
}
