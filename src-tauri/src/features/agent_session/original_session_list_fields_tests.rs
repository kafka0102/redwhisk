use std::fs;

use rusqlite::params;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::features::agent_session::service::AgentSessionService;
use crate::features::agent_session::tui_start_tests::{open_db, service};
use crate::types::agent_session_original::OriginalSessionUnavailableReason;

#[test]
fn list_agent_sessions_exposes_issue_source_provider_target_branch_and_standalone_original_reason()
{
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let ws_dir = temp.path().join("ws");
    fs::create_dir_all(&repo_dir).expect("repo");
    fs::create_dir_all(&ws_dir).expect("ws");
    let db = open_db(temp.path());
    let conn = &db.connection;
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', ?1, 1, 1)",
        params![repo_dir.to_string_lossy()],
    )
    .expect("project");
    for (pid, kind) in [(101, "codex"), (105, "deepseek")] {
        conn.execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (?1, ?2, ?2, ?2, 'global', NULL, 'auto', 0, '', '', 0, 'tui', 1)",
            params![pid, kind],
        )
        .expect("profile");
    }
    for (iid, source) in [(11, "local"), (12, "remote"), (13, "remote")] {
        conn.execute(
            "INSERT INTO issues (
               id, project_id, number, title, description, status, source, created_at, updated_at, del
             ) VALUES (?1, 1, ?1, 'Issue', '', 'completed', ?2, 1, 1, 0)",
            params![iid, source],
        )
        .expect("issue");
    }
    for (iid, provider, ext_num) in [(12, "github", 101), (13, "gitlab", 202)] {
        conn.execute(
            "INSERT INTO issue_external_refs (
               issue_id, project_id, provider, host, repo, external_id, external_number,
               external_url, remote_state, remote_updated_at, synced_at
             ) VALUES (?1, 1, ?2, 'host', 'org/repo', ?3, ?4, 'https://example.invalid', 'open', 1, 1)",
            params![iid, provider, format!("ext-{iid}"), ext_num],
        )
        .expect("external ref");
    }

    let archive_valid =
        crate::features::agent_session::build_standalone_archive_log_path(temp.path(), 1, 4)
            .expect("archive valid");
    let archive_missing_id =
        crate::features::agent_session::build_standalone_archive_log_path(temp.path(), 1, 5)
            .expect("archive missing id");
    let archive_deepseek =
        crate::features::agent_session::build_standalone_archive_log_path(temp.path(), 1, 6)
            .expect("archive deepseek");
    let runtime_closed = temp
        .path()
        .join("session-logs/runtime/project-1/standalone-7.log")
        .to_string_lossy()
        .to_string();

    let sessions = [
        (
            1,
            Some(11),
            101,
            Some("c-local"),
            None,
            "closed",
            "/tmp/i1.log",
        ),
        (
            2,
            Some(12),
            101,
            Some("c-gh"),
            Some("main"),
            "closed",
            "/tmp/i2.log",
        ),
        (
            3,
            Some(13),
            101,
            Some("c-gl"),
            Some("release"),
            "closed",
            "/tmp/i3.log",
        ),
        (
            4,
            None,
            101,
            Some("c-st-ok"),
            Some("feature/base"),
            "closed",
            archive_valid.as_str(),
        ),
        (
            5,
            None,
            101,
            None,
            Some("main"),
            "closed",
            archive_missing_id.as_str(),
        ),
        (
            6,
            None,
            105,
            Some("ds-st"),
            None,
            "closed",
            archive_deepseek.as_str(),
        ),
        (
            7,
            None,
            101,
            None,
            Some("develop"),
            "closed",
            runtime_closed.as_str(),
        ),
        (8, None, 101, None, None, "stopped", archive_valid.as_str()),
    ];
    for (sid, iid, pid, psid, target_branch, st, log_path) in sessions {
        conn.execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, agent_profile_id, provider_session_id,
               status, attention, working_dir, workspace_path, command_snapshot,
               prompt_snapshot, target_branch, log_path, last_active_at, started_at, del
             ) VALUES (?1, 1, ?1, ?2, ?3, ?4, ?5, 'none', ?6, ?6, 'cmd', '', ?7, ?8, 1, 1, 0)",
            params![
                sid,
                iid,
                pid,
                psid,
                st,
                ws_dir.to_string_lossy(),
                target_branch,
                log_path,
            ],
        )
        .expect("session");
    }

    let list = service(conn).list_agent_sessions(1).expect("list").sessions;
    let find = |id: i64| list.iter().find(|s| s.session_id == id).unwrap().clone();

    let s1 = find(1);
    assert_eq!(s1.issue_source.as_deref(), Some("local"));
    assert_eq!(s1.issue_external_provider, None);
    assert_eq!(s1.target_branch, None);

    let s2 = find(2);
    assert_eq!(s2.issue_source.as_deref(), Some("remote"));
    assert_eq!(s2.issue_external_provider.as_deref(), Some("github"));
    assert_eq!(s2.target_branch.as_deref(), Some("main"));

    let s3 = find(3);
    assert_eq!(s3.issue_source.as_deref(), Some("remote"));
    assert_eq!(s3.issue_external_provider.as_deref(), Some("gitlab"));
    assert_eq!(s3.target_branch.as_deref(), Some("release"));

    let s4 = find(4);
    assert_eq!(s4.issue_source, None);
    assert_eq!(s4.issue_external_provider, None);
    assert_eq!(s4.target_branch.as_deref(), Some("feature/base"));
    assert_eq!(s4.original_session_unavailable_reason, None);

    assert_eq!(
        find(5).original_session_unavailable_reason,
        Some(OriginalSessionUnavailableReason::MissingSessionId)
    );
    assert_eq!(
        find(6).original_session_unavailable_reason,
        Some(OriginalSessionUnavailableReason::TuiResumeNotSupported)
    );
    assert_eq!(find(7).original_session_unavailable_reason, None);
    assert_eq!(find(8).original_session_unavailable_reason, None);
}

#[test]
fn list_agent_sessions_in_data_dir_and_scope_compute_standalone_original_reason() {
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let ws_dir = temp.path().join("ws");
    fs::create_dir_all(&repo_dir).expect("repo");
    fs::create_dir_all(&ws_dir).expect("ws");
    let missing_repo = temp.path().join("missing-repo");
    let missing_ws = temp.path().join("missing-ws");

    let db = open_db(temp.path());
    let conn = &db.connection;
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', ?1, 2, 2), (2, 'P2', ?2, 1, 1)",
        params![repo_dir.to_string_lossy(), missing_repo.to_string_lossy()],
    )
    .expect("projects");
    for (pid, kind) in [(101, "codex"), (105, "deepseek")] {
        conn.execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (?1, ?2, ?2, ?2, 'global', NULL, 'auto', 0, '', '', 0, 'tui', 1)",
            params![pid, kind],
        )
        .expect("profile");
    }

    let archive_ok =
        crate::features::agent_session::build_standalone_archive_log_path(temp.path(), 1, 1)
            .expect("archive ok");
    let archive_missing_id =
        crate::features::agent_session::build_standalone_archive_log_path(temp.path(), 1, 2)
            .expect("archive missing id");
    let archive_deepseek =
        crate::features::agent_session::build_standalone_archive_log_path(temp.path(), 1, 3)
            .expect("archive deepseek");
    let archive_missing_dir =
        crate::features::agent_session::build_standalone_archive_log_path(temp.path(), 2, 1)
            .expect("archive missing dir");
    let runtime_closed = temp
        .path()
        .join("session-logs/runtime/project-1/standalone-4.log")
        .to_string_lossy()
        .to_string();

    let rows = [
        (
            1,
            1,
            101,
            Some("c-st-ok"),
            "closed",
            ws_dir.to_string_lossy().to_string(),
            archive_ok.as_str(),
        ),
        (
            2,
            1,
            101,
            None,
            "closed",
            ws_dir.to_string_lossy().to_string(),
            archive_missing_id.as_str(),
        ),
        (
            3,
            1,
            105,
            Some("ds-st"),
            "closed",
            ws_dir.to_string_lossy().to_string(),
            archive_deepseek.as_str(),
        ),
        (
            4,
            1,
            101,
            None,
            "closed",
            ws_dir.to_string_lossy().to_string(),
            runtime_closed.as_str(),
        ),
        (
            5,
            1,
            101,
            None,
            "stopped",
            ws_dir.to_string_lossy().to_string(),
            archive_ok.as_str(),
        ),
        (
            6,
            2,
            101,
            Some("c-st-missing-dir"),
            "closed",
            missing_ws.to_string_lossy().to_string(),
            archive_missing_dir.as_str(),
        ),
    ];
    for (sid, proj_id, prof_id, psid, st, working_dir, log_path) in rows {
        conn.execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, agent_profile_id, provider_session_id,
               status, attention, working_dir, workspace_path, command_snapshot,
               prompt_snapshot, log_path, list_inserted_at, last_active_at, started_at, del
             ) VALUES (?1, ?2, ?1, NULL, ?3, ?4, ?5, 'none', ?6, ?6, 'cmd', '', ?7, ?1, 1, 1, 0)",
            params![sid, proj_id, prof_id, psid, st, working_dir, log_path],
        )
        .expect("session");
    }

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();

    let project_one_result =
        AgentSessionService::list_agent_sessions_in_data_dir(temp.path(), 1, &pty, &registry)
            .expect("list_agent_sessions_in_data_dir project 1");
    let scope_one_result = AgentSessionService::list_agent_sessions_for_scope_in_data_dir(
        temp.path(),
        Some(1),
        &pty,
        &registry,
    )
    .expect("list_agent_sessions_for_scope_in_data_dir Some(1)");
    let scope_all_result = AgentSessionService::list_agent_sessions_for_scope_in_data_dir(
        temp.path(),
        None,
        &pty,
        &registry,
    )
    .expect("list_agent_sessions_for_scope_in_data_dir None");

    let assert_project_one = |items: &[crate::types::agent_session::AgentSessionListItem]| {
        let find = |id: i64| items.iter().find(|s| s.session_id == id).unwrap();
        assert_eq!(find(1).original_session_unavailable_reason, None);
        assert_eq!(
            find(2).original_session_unavailable_reason,
            Some(OriginalSessionUnavailableReason::MissingSessionId)
        );
        assert_eq!(
            find(3).original_session_unavailable_reason,
            Some(OriginalSessionUnavailableReason::TuiResumeNotSupported)
        );
        assert_eq!(find(4).original_session_unavailable_reason, None);
        assert_eq!(find(5).original_session_unavailable_reason, None);
    };

    assert_project_one(&project_one_result.response.sessions);
    assert_project_one(&scope_one_result.response.sessions);
    assert_project_one(&scope_all_result.response.sessions);
    assert_eq!(
        scope_all_result
            .response
            .sessions
            .iter()
            .find(|s| s.session_id == 6)
            .unwrap()
            .original_session_unavailable_reason,
        None,
        "list projection skips Path::is_dir(); directory checks run on demand"
    );
}
