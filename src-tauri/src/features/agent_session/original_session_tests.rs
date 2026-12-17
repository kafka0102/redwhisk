//! `open_original_agent_session` 成功与全失败边界测试。

#[path = "original_session_list_tests.rs"]
mod list_tests;

use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::params;

use crate::agent::command_detector::pin_test_interactive_shell_path;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::features::agent_session::service::AgentSessionService;
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::types::agent_session::AgentSessionStatus;
use crate::types::agent_session_original::{
    OpenOriginalAgentSessionInput, OpenOriginalAgentSessionResult,
};
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue::IssueStatus;

use super::tui_start_tests::{open_db, service, test_pty};

pub(super) const ARCHIVE_BODY: &str = "archived-session-body\n";
const RUNTIME_BODY: &str = "original-runtime-log\n";

const HOST_HOOK_ENV_KEYS: [&str; 4] = [
    "REDWHISK_SESSION_ID",
    "REDWHISK_AGENT_KIND",
    "REDWHISK_HOOK_SOCKET",
    "REDWHISK_HOOK_TOKEN",
];

/// 修改进程全局 `SHELL` 并清理宿主 hook 环境变量的测试守卫。
/// 调用方必须先通过 `test_pty()` 或 `pty_test_lock()` 持有进程级 PTY/ENV 锁，
/// 禁止在本守卫内部重复加锁（避免与 `test_pty()` 在不可重入 Mutex 上死锁）。
pub(super) struct ShellGuard(Vec<(&'static str, Option<OsString>)>);

impl ShellGuard {
    pub(super) fn set(shell: &str) -> Self {
        let mut saved = vec![("SHELL", std::env::var_os("SHELL"))];
        std::env::set_var("SHELL", shell);
        for key in HOST_HOOK_ENV_KEYS {
            saved.push((key, std::env::var_os(key)));
            std::env::remove_var(key);
        }
        Self(saved)
    }
}

impl Drop for ShellGuard {
    fn drop(&mut self) {
        for (key, prev) in self.0.drain(..) {
            match prev {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }
    }
}

pub(super) struct SeedSpec<'a> {
    pub(super) repo_path: &'a str,
    pub(super) agent_type: &'a str,
    pub(super) profile_command: &'a str,
    pub(super) command_snapshot: &'a str,
    pub(super) display_mode: &'a str,
    pub(super) provider_session_id: Option<&'a str>,
    pub(super) workspace_path: &'a str,
    pub(super) issue_status: Option<&'a str>,
    pub(super) session_status: &'a str,
    pub(super) startup_model: Option<&'a str>,
}

impl<'a> SeedSpec<'a> {
    pub(super) fn completed(
        repo_path: &'a str,
        workspace_path: &'a str,
        agent_type: &'a str,
        command: &'a str,
        provider_session_id: Option<&'a str>,
    ) -> Self {
        Self {
            repo_path,
            agent_type,
            profile_command: command,
            command_snapshot: command,
            display_mode: "tui",
            provider_session_id,
            workspace_path,
            issue_status: Some("completed"),
            session_status: "closed",
            startup_model: None,
        }
    }
}

pub(super) struct SeedPaths {
    pub(super) session_id: i64,
    archive_path: String,
    runtime_path: String,
}

pub(super) fn seed_session(connection: &rusqlite::Connection, spec: SeedSpec<'_>) -> SeedPaths {
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'Demo', ?1, 1, 1)",
            params![spec.repo_path],
        )
        .expect("project");
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (101, 'Agent', ?1, ?2, 'project', 1, 'full-access', 1, '', '', 0, ?3, 1)",
            params![spec.agent_type, spec.profile_command, spec.display_mode],
        )
        .expect("profile");
    let issue_id = spec.issue_status.map(|status| {
        connection
            .execute(
                "INSERT INTO issues (
                   id, project_id, number, title, description, status, created_at, updated_at, del
                 ) VALUES (11, 1, 1, 'Issue', 'd', ?1, 1, 1, 0)",
                params![status],
            )
            .expect("issue");
        11_i64
    });
    let logs_root = Path::new(spec.repo_path)
        .parent()
        .unwrap_or_else(|| Path::new("/tmp"));
    let archive_path = format!("{}/archive-40.log", logs_root.display());
    let runtime_path = format!("{}/runtime-40.log", logs_root.display());
    fs::write(&archive_path, ARCHIVE_BODY).expect("archive body");
    fs::write(&runtime_path, RUNTIME_BODY).expect("runtime body");
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
               status, attention, working_dir, workspace_path, command_snapshot, prompt_snapshot,
               log_path, runtime_log_path, last_active_at, started_at, display_mode, startup_model, del
             ) VALUES (
               40, 1, 1, ?1, NULL, 101, ?2, ?3, 'none', ?4, ?4, ?5, '', ?6, ?7, 1, 1, ?8, ?9, 0
             )",
            params![
                issue_id,
                spec.provider_session_id,
                spec.session_status,
                spec.workspace_path,
                spec.command_snapshot,
                archive_path,
                runtime_path,
                spec.display_mode,
                spec.startup_model,
            ],
        )
        .expect("session");
    SeedPaths {
        session_id: 40,
        archive_path,
        runtime_path,
    }
}

pub(super) fn write_probe_sleep_script(script_path: &Path, probe_path: &Path) {
    let tmp_probe = format!("{}.tmp", probe_path.display());
    let body = format!(
        "#!/bin/sh\nif [ \"$1\" = \"models\" ]; then exit 0; fi\nprintf 'CWD=%s\\nARGS=%s\\nREDWHISK_SESSION_ID=%s\\nREDWHISK_AGENT_KIND=%s\\nOPENCODE_CONFIG_CONTENT=%s\\n' \"$(pwd -P)\" \"$*\" \"${{REDWHISK_SESSION_ID:-MISSING}}\" \"${{REDWHISK_AGENT_KIND:-MISSING}}\" \"${{OPENCODE_CONFIG_CONTENT:-MISSING}}\" > '{tmp_probe}'\nmv '{tmp_probe}' '{}'\nsleep 30\n",
        probe_path.display()
    );
    fs::write(script_path, body).expect("write probe script");
    let mut perms = fs::metadata(script_path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(script_path, perms).expect("chmod");
}

pub(super) fn wait_for_probe(probe_path: &Path) -> String {
    let deadline = Instant::now() + crate::agent::test_support::PTY_PROBE_TIMEOUT;
    while Instant::now() < deadline {
        if let Ok(text) = fs::read_to_string(probe_path) {
            return text;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("probe file not written: {}", probe_path.display());
}

pub(super) fn call_open(
    svc: &AgentSessionService<'_>,
    data_dir: &Path,
    session_id: i64,
    registry: &ProjectTerminalRegistry,
    pty: &PtySessionManager,
) -> Result<OpenOriginalAgentSessionResult, CommandError> {
    svc.open_original_agent_session(
        data_dir,
        OpenOriginalAgentSessionInput {
            project_id: 1,
            session_id,
        },
        registry,
        pty,
    )
}

fn assert_unchanged(connection: &rusqlite::Connection, seed: &SeedPaths, issue_id: i64) {
    let session = AgentSessionRepository::new(connection)
        .find_by_id(seed.session_id)
        .expect("find session")
        .expect("session");
    assert_ne!(session.status, AgentSessionStatus::Running);
    assert_eq!(session.log_path, seed.archive_path);
    assert_eq!(
        session.runtime_log_path.as_deref(),
        Some(seed.runtime_path.as_str())
    );
    let issue = IssueRepository::new(connection)
        .find_by_id(issue_id)
        .expect("find issue")
        .expect("issue");
    assert_eq!(issue.status, IssueStatus::Completed);
    let events: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM session_events WHERE session_id = ?1",
            params![seed.session_id],
            |r| r.get(0),
        )
        .expect("events");
    assert_eq!(events, 0);
    let actions: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM issue_actions WHERE issue_id = ?1",
            params![issue_id],
            |r| r.get(0),
        )
        .expect("actions");
    assert_eq!(actions, 0);
    assert_eq!(
        fs::read_to_string(&seed.archive_path).unwrap(),
        ARCHIVE_BODY
    );
    assert_eq!(
        fs::read_to_string(&seed.runtime_path).unwrap(),
        RUNTIME_BODY
    );
}

#[test]
fn open_original_agent_session_opens_existing_dir_without_hook_env_or_db_changes() {
    let (_pty_guard, pty) = test_pty();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let _shell = ShellGuard::set("/bin/sh");
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let ws_dir = temp.path().join("worktree");
    fs::create_dir_all(&repo_dir).expect("repo");
    fs::create_dir_all(&ws_dir).expect("ws");
    let script = temp.path().join("codex");
    let probe = temp.path().join("probe.txt");
    write_probe_sleep_script(&script, &probe);
    let db = open_db(temp.path());
    let repo = repo_dir.to_string_lossy().to_string();
    let ws = ws_dir.to_string_lossy().to_string();
    let cmd = script.to_string_lossy().to_string();
    let seed = seed_session(
        &db.connection,
        SeedSpec::completed(&repo, &ws, "codex", &cmd, Some("thread-codex")),
    );
    let registry = ProjectTerminalRegistry::new();
    let result = call_open(
        &service(&db.connection),
        temp.path(),
        seed.session_id,
        &registry,
        &pty,
    )
    .expect("open original");

    assert!(!result.used_fallback_dir);
    assert!(result.terminal_session_id < 0);
    assert_eq!(result.working_dir, ws);
    assert_eq!(result.launch_command, format!("{cmd} resume thread-codex"));
    let output = wait_for_probe(&probe);
    let canonical_ws = fs::canonicalize(&ws_dir).expect("canonical");
    assert!(
        output.contains(&format!("CWD={}", canonical_ws.display())),
        "unexpected probe:\n{output}"
    );
    assert!(
        output.contains("ARGS=resume thread-codex"),
        "unexpected probe:\n{output}"
    );
    assert!(
        output.contains("REDWHISK_SESSION_ID=MISSING"),
        "unexpected probe:\n{output}"
    );
    assert!(
        output.contains("REDWHISK_AGENT_KIND=MISSING"),
        "unexpected probe:\n{output}"
    );
    assert_unchanged(&db.connection, &seed, 11);
    let _ = pty.kill(result.terminal_session_id);
}

#[test]
fn open_original_agent_session_falls_back_to_repo_and_handles_json_opencode_overrides() {
    let (_pty_guard, pty) = test_pty();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let _shell = ShellGuard::set("/bin/sh");
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let missing_ws = temp.path().join("deleted-worktree");
    fs::create_dir_all(&repo_dir).expect("repo");
    let script = temp.path().join("codex");
    let probe = temp.path().join("probe-fallback.txt");
    write_probe_sleep_script(&script, &probe);
    let db = open_db(temp.path());
    let repo = repo_dir.to_string_lossy().to_string();
    let missing = missing_ws.to_string_lossy().to_string();
    let cmd = script.to_string_lossy().to_string();
    let mut spec = SeedSpec::completed(&repo, &missing, "codex", &cmd, Some("thread-fb"));
    spec.display_mode = "json";
    let seed = seed_session(&db.connection, spec);
    let registry = ProjectTerminalRegistry::new();
    let result = call_open(
        &service(&db.connection),
        temp.path(),
        seed.session_id,
        &registry,
        &pty,
    )
    .expect("fallback open");

    assert!(result.used_fallback_dir);
    assert_eq!(result.working_dir, repo);
    assert_eq!(
        result.launch_command,
        format!("{cmd} resume thread-fb --dangerously-bypass-approvals-and-sandbox -C '{repo}'")
    );
    let output = wait_for_probe(&probe);
    let canonical_repo = fs::canonicalize(&repo_dir).expect("canonical");
    assert!(
        output.contains(&format!("CWD={}", canonical_repo.display())),
        "unexpected probe:\n{output}"
    );
    assert!(
        output.contains("REDWHISK_SESSION_ID=MISSING"),
        "unexpected probe:\n{output}"
    );
    assert_unchanged(&db.connection, &seed, 11);
    let _ = pty.kill(result.terminal_session_id);

    // OpenCode json + startup_model 应叠加 --standalone 与 OPENCODE_CONFIG_CONTENT，无 hook env。
    let oc_dir = temp.path().join("oc-ws");
    fs::create_dir_all(&oc_dir).expect("oc ws");
    let oc_script = temp.path().join("opencode");
    let oc_probe = temp.path().join("probe-oc.txt");
    write_probe_sleep_script(&oc_script, &oc_probe);
    let oc_data = temp.path().join("oc-data");
    let oc_db = open_db(&oc_data);
    let oc_ws = oc_dir.to_string_lossy().to_string();
    let oc_cmd = oc_script.to_string_lossy().to_string();
    let oc_snap = format!("{oc_cmd} run --format json");
    let mut oc_spec = SeedSpec::completed(&repo, &oc_ws, "opencode", &oc_cmd, Some("ses_oc"));
    oc_spec.command_snapshot = &oc_snap;
    oc_spec.display_mode = "json";
    oc_spec.startup_model = Some("opencode/glm-5");
    seed_session(&oc_db.connection, oc_spec);
    let oc_res = call_open(&service(&oc_db.connection), &oc_data, 40, &registry, &pty)
        .expect("opencode open");
    assert_eq!(
        oc_res.launch_command,
        format!("{oc_cmd} --auto -s ses_oc --standalone")
    );
    let oc_out = wait_for_probe(&oc_probe);
    assert!(oc_out.contains(r#"OPENCODE_CONFIG_CONTENT={"model":"opencode/glm-5"}"#));
    assert!(oc_out.contains("REDWHISK_SESSION_ID=MISSING"));
    let _ = pty.kill(oc_res.terminal_session_id);
}

#[test]
fn open_original_agent_session_rejects_all_validation_and_spawn_failures() {
    let (_pty_guard, pty) = test_pty();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let ws_dir = temp.path().join("ws");
    let missing_ws = temp.path().join("missing-ws");
    let missing_repo = temp.path().join("missing-repo");
    fs::create_dir_all(&repo_dir).expect("repo");
    fs::create_dir_all(&ws_dir).expect("ws");
    let repo = repo_dir.to_string_lossy().to_string();
    let ws = ws_dir.to_string_lossy().to_string();
    let mws = missing_ws.to_string_lossy().to_string();
    let mrepo = missing_repo.to_string_lossy().to_string();
    let registry = ProjectTerminalRegistry::new();

    let mut running = SeedSpec::completed(&repo, &ws, "codex", "codex", Some("t-1"));
    running.issue_status = Some("running");
    running.session_status = "running";
    let mut standalone = SeedSpec::completed(&repo, &ws, "codex", "codex", Some("t-2"));
    standalone.issue_status = None;
    let mut deepseek = SeedSpec::completed(&repo, &ws, "deepseek", "dsh", Some("ds-1"));
    deepseek.command_snapshot = "dsh --profile acp";
    deepseek.display_mode = "json";

    let cases = [
        (
            "running",
            running,
            CommandErrorCode::AgentSessionValidationFailed,
            "originalSessionRequiresCompletedIssue",
        ),
        (
            "standalone",
            standalone,
            CommandErrorCode::AgentSessionValidationFailed,
            "originalSessionRequiresCompletedIssue",
        ),
        (
            "deepseek",
            deepseek,
            CommandErrorCode::AgentSessionValidationFailed,
            "tuiResumeNotSupported",
        ),
        (
            "missing id",
            SeedSpec::completed(&repo, &ws, "codex", "codex", None),
            CommandErrorCode::AgentSessionValidationFailed,
            "missingResumeSessionId",
        ),
        (
            "grok missing ws",
            SeedSpec::completed(&repo, &mws, "grok", "grok", Some("g-1")),
            CommandErrorCode::AgentSessionValidationFailed,
            "originalSessionWorkspaceMissingUnsupported",
        ),
        (
            "codex missing repo",
            SeedSpec::completed(&mrepo, &mws, "codex", "codex", Some("c-1")),
            CommandErrorCode::AgentSessionValidationFailed,
            "originalSessionProjectDirMissing",
        ),
    ];

    for (idx, (label, spec, expected_code, expected_reason)) in cases.into_iter().enumerate() {
        let case_dir = temp.path().join(format!("case-{idx}"));
        fs::create_dir_all(&case_dir).expect("case dir");
        let db = open_db(&case_dir);
        let seed = seed_session(&db.connection, spec);
        let err = service(&db.connection)
            .open_original_agent_session(
                &case_dir,
                OpenOriginalAgentSessionInput {
                    project_id: 1,
                    session_id: seed.session_id,
                },
                &registry,
                &pty,
            )
            .expect_err(label);
        assert_eq!(err.code, expected_code, "{label}");
        assert_eq!(err.reason.as_deref(), Some(expected_reason), "{label}");
    }

    let _bad_shell = ShellGuard::set("/nonexistent/redwhisk-missing-shell");
    let spawn_fail_dir = temp.path().join("spawn-fail");
    fs::create_dir_all(&spawn_fail_dir).expect("spawn fail dir");
    let db = open_db(&spawn_fail_dir);
    let seed = seed_session(
        &db.connection,
        SeedSpec::completed(&repo, &ws, "codex", "codex", Some("c-spawn")),
    );
    let err = service(&db.connection)
        .open_original_agent_session(
            &spawn_fail_dir,
            OpenOriginalAgentSessionInput {
                project_id: 1,
                session_id: seed.session_id,
            },
            &registry,
            &pty,
        )
        .expect_err("spawn failed");
    assert_eq!(err.code, CommandErrorCode::AgentSessionStartFailed);
    assert_eq!(err.reason.as_deref(), Some("originalSessionSpawnFailed"));
}
