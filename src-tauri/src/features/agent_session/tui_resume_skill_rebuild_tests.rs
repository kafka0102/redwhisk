use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use rusqlite::params;

use super::display_mode_switch::NativeSessionHomes;
use super::skill_materialization_tests::{
    make_svc, seed_managed_and_local_skills, setup_env, CapturingFactory, Env,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::command_detector::pin_test_interactive_shell_path;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::db::skill_delivery_receipt_repository::{
    NewSkillDeliveryReceipt, SkillDeliveryReceiptRepository,
};
use crate::types::agent_session::{ResumeAgentSessionInput, SwitchAgentSessionDisplayModeInput};
use crate::types::managed_skill::SkillDeliveryMode;
use crate::types::saved_agent_skill::SkillSourceKind;

fn write_probe_script(path: &Path, probe_out: &Path) {
    let tmp_out = probe_out.with_extension("tmp");
    let script = format!(
        "#!/bin/sh\n\
         if [ \"$1\" = \"models\" ]; then\n  printf 'qwen\\n'\n  exit 0\nfi\n\
         printf 'CODEX_HOME=%s\\n' \"${{CODEX_HOME:-}}\" > \"{tmp}\"\n\
         printf 'REDWHISK_SESSION_ID=%s\\n' \"${{REDWHISK_SESSION_ID:-}}\" >> \"{tmp}\"\n\
         printf 'REDWHISK_AGENT_KIND=%s\\n' \"${{REDWHISK_AGENT_KIND:-}}\" >> \"{tmp}\"\n\
         printf 'OPENCODE_CONFIG_CONTENT=%s\\n' \"${{OPENCODE_CONFIG_CONTENT:-}}\" >> \"{tmp}\"\n\
         for a in \"$@\"; do\n  printf 'ARG=%s\\n' \"$a\" >> \"{tmp}\"\ndone\n\
         mv \"{tmp}\" \"{out}\"\nsleep 30\n",
        tmp = tmp_out.display(),
        out = probe_out.display()
    );
    fs::write(path, script).unwrap();
    let mut perms = fs::metadata(path).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).unwrap();
}

fn wait_probe(path: &Path) -> String {
    (0..60)
        .find_map(|_| {
            thread::sleep(Duration::from_millis(25));
            fs::read_to_string(path).ok()
        })
        .expect("probe output")
}

fn seed_stopped_session(
    env: &Env,
    startup_model: Option<&str>,
    agent_type: &str,
    command: &str,
    display_mode: &str,
    provider_session_id: &str,
    skill_id: Option<i64>,
) -> i64 {
    env.conn
        .execute(
            "INSERT INTO agent_profiles (name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, display_mode, del)
             VALUES (?1, ?2, ?3, 'global', NULL, 'full-access', 1, '', '', ?4, 0)",
            params![format!("p-{provider_session_id}"), agent_type, command, display_mode],
        )
        .unwrap();
    let own_profile_id = env.conn.last_insert_rowid();
    env.conn
        .execute(
            "INSERT INTO issues (project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (1, (SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = 1), ?1, '', 'running', 1, 1, 0)",
            params![format!("t03-{agent_type}-{display_mode}")],
        )
        .unwrap();
    let issue_id = env.conn.last_insert_rowid();
    let issue_number: i64 = env
        .conn
        .query_row("SELECT number FROM issues WHERE id = ?1", [issue_id], |r| {
            r.get(0)
        })
        .unwrap();
    let log_path = env.data_dir.join(format!("logs/{provider_session_id}.log"));
    fs::create_dir_all(log_path.parent().unwrap()).unwrap();
    fs::write(&log_path, "").unwrap();
    let worktree = env._root.path().join(format!("wt-{provider_session_id}"));
    fs::create_dir_all(&worktree).unwrap();

    env.conn
        .execute(
            "INSERT INTO agent_sessions (project_id, issue_id, agent_profile_id, number, working_dir, command_snapshot, prompt_snapshot, workspace_mode, workspace_path, log_path, status, attention, display_mode, provider_session_id, startup_model, last_active_at, started_at, del)
             VALUES (1, ?1, ?2, ?3, ?4, ?5, 'p', 'worktree', ?4, ?6, 'stopped', 'none', ?7, ?8, ?9, 10, 10, 0)",
            params![
                issue_id,
                own_profile_id,
                issue_number,
                worktree.to_string_lossy().to_string(),
                command,
                log_path.to_string_lossy().to_string(),
                display_mode,
                provider_session_id,
                startup_model
            ],
        )
        .unwrap();
    let session_id = env.conn.last_insert_rowid();
    if let Some(sid) = skill_id {
        SkillDeliveryReceiptRepository::new(&env.conn)
            .insert_receipts(
                session_id,
                &[NewSkillDeliveryReceipt {
                    skill_id: Some(sid),
                    source_kind: SkillSourceKind::Managed,
                    skill_name: "managed-a",
                    delivery_mode: match agent_type {
                        "claude" => SkillDeliveryMode::PointerCli,
                        "codex" => SkillDeliveryMode::CodexHome,
                        _ => SkillDeliveryMode::WorktreeNativeFallback,
                    },
                    materialized_path: None,
                    byte_size: 10,
                    content_sha256: "abc",
                    verified: true,
                }],
                10,
            )
            .unwrap();
    }
    session_id
}

fn create_probe_session(
    env: &Env,
    probe_name: &str,
    startup_model: Option<&str>,
    agent_type: &str,
    display_mode: &str,
    provider_session_id: &str,
    skill_id: Option<i64>,
) -> (i64, PathBuf) {
    let probe = env._root.path().join(format!("{probe_name}.probe"));
    let bin = env._root.path().join(format!("fake-{probe_name}.sh"));
    write_probe_script(&bin, &probe);
    let sid = seed_stopped_session(
        env,
        startup_model,
        agent_type,
        &bin.to_string_lossy(),
        display_mode,
        provider_session_id,
        skill_id,
    );
    (sid, probe)
}

fn assert_codex_probe(out: &str, data_dir: &Path, session_id: i64) -> PathBuf {
    let expected_codex_home =
        data_dir.join(format!("runtime/sessions/session-{session_id}/codex-home"));
    assert!(
        out.contains(&format!("CODEX_HOME={}", expected_codex_home.display())),
        "{out}"
    );
    assert!(
        out.contains(&format!("REDWHISK_SESSION_ID={session_id}")),
        "{out}"
    );
    assert!(out.contains("REDWHISK_AGENT_KIND=codex"), "{out}");
    expected_codex_home
}

#[test]
fn resume_tui_rebuilds_skills_for_claude_and_codex_and_keeps_clean_without_receipts() {
    let env = setup_env();
    let (managed_id, _) = seed_managed_and_local_skills(&env);
    let (claude_sid, claude_probe) = create_probe_session(
        &env,
        "resume-claude",
        None,
        "claude",
        "tui",
        "11111111-1111-4111-8111-111111111111",
        Some(managed_id),
    );
    let (codex_sid, codex_probe) = create_probe_session(
        &env,
        "resume-codex",
        None,
        "codex",
        "tui",
        "codex-resume-1",
        Some(managed_id),
    );
    let (clean_sid, clean_probe) = create_probe_session(
        &env,
        "resume-clean",
        None,
        "claude",
        "tui",
        "22222222-2222-4222-8222-222222222222",
        None,
    );

    let (_pty_guard, pty) = (pty_test_lock(), PtySessionManager::new());
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let svc = make_svc(&env.conn);
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();

    for sid in [claude_sid, codex_sid, clean_sid] {
        svc.resume_agent_session(
            &env.data_dir,
            ResumeAgentSessionInput {
                project_id: 1,
                session_id: sid,
                workspace_branch: None,
                reopen_completed: false,
            },
            &registry,
            &broadcaster,
            &pty,
        )
        .expect("resume tui");
    }

    let claude_out = wait_probe(&claude_probe);
    assert!(claude_out.contains("ARG=--plugin-dir"), "{claude_out}");
    assert!(env
        .data_dir
        .join(format!(
            "runtime/sessions/session-{claude_sid}/claude-plugin/skills/managed-a/SKILL.md"
        ))
        .is_file());

    let codex_out = wait_probe(&codex_probe);
    let expected_codex_home = assert_codex_probe(&codex_out, &env.data_dir, codex_sid);
    assert!(expected_codex_home
        .join("skills/managed-a/SKILL.md")
        .is_file());

    let clean_out = wait_probe(&clean_probe);
    assert!(!clean_out.contains("--plugin-dir"), "{clean_out}");
    assert!(clean_out.contains("CODEX_HOME=\n"), "{clean_out}");

    for sid in [claude_sid, codex_sid, clean_sid] {
        let _ = pty.kill(sid);
    }
}

#[test]
fn relaunch_tui_rebuilds_skills_for_claude_and_codex_and_keeps_clean_without_receipts() {
    let env = setup_env();
    let (managed_id, _) = seed_managed_and_local_skills(&env);
    let (claude_sid, claude_probe) = create_probe_session(
        &env,
        "relaunch-claude",
        None,
        "claude",
        "json",
        "33333333-3333-4333-8333-333333333333",
        Some(managed_id),
    );
    let (codex_sid, codex_probe) = create_probe_session(
        &env,
        "relaunch-codex",
        None,
        "codex",
        "json",
        "codex-relaunch-1",
        Some(managed_id),
    );
    let (clean_sid, clean_probe) = create_probe_session(
        &env,
        "relaunch-clean",
        None,
        "codex",
        "json",
        "codex-relaunch-clean",
        None,
    );
    let (opencode_sid, opencode_probe) = create_probe_session(
        &env,
        "relaunch-opencode",
        Some("qwen"),
        "opencode",
        "json",
        "opencode-relaunch-1",
        Some(managed_id),
    );

    let (_pty_guard, pty) = (pty_test_lock(), PtySessionManager::new());
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let svc = make_svc(&env.conn);
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = CapturingFactory::new(false);

    for sid in [claude_sid, codex_sid, clean_sid, opencode_sid] {
        svc.switch_agent_session_display_mode(
            &env.data_dir,
            SwitchAgentSessionDisplayModeInput {
                project_id: 1,
                session_id: sid,
            },
            &registry,
            &broadcaster,
            &pty,
            &factory,
            NativeSessionHomes {
                codex_home: None,
                user_home: None,
            },
        )
        .expect("relaunch tui");
    }

    let claude_out = wait_probe(&claude_probe);
    assert!(claude_out.contains("ARG=--plugin-dir"), "{claude_out}");
    let codex_out = wait_probe(&codex_probe);
    let _ = assert_codex_probe(&codex_out, &env.data_dir, codex_sid);
    let clean_out = wait_probe(&clean_probe);
    assert!(!clean_out.contains("--plugin-dir"), "{clean_out}");
    assert!(clean_out.contains("CODEX_HOME=\n"), "{clean_out}");
    let opencode_out = wait_probe(&opencode_probe);
    assert!(
        opencode_out.contains("OPENCODE_CONFIG_CONTENT={\"model\":\"qwen\"}"),
        "{opencode_out}"
    );
    assert!(opencode_out.contains("ARG=--standalone"), "{opencode_out}");
    assert!(env
        ._root
        .path()
        .join("wt-opencode-relaunch-1/.opencode/skills/managed-a/SKILL.md")
        .is_file());

    for sid in [claude_sid, codex_sid, clean_sid, opencode_sid] {
        let _ = pty.kill(sid);
    }
}
