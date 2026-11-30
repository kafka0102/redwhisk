//! Antigravity `json ↔ tui` 展示形式双向切换集成回归测试。

use super::harness::*;
use crate::agent::provider_factory::DefaultAgentSessionProviderFactory;

const FAKE_AGY_DUAL: &str = r#"#!/usr/bin/env bash
log="__LOG__"
if [[ "$1" == "acp" ]]; then
  printf 'ACP_ARGV:%s\n' "$*" >> "$log"
  while IFS= read -r line; do
    printf '%s\n' "$line" >> "$log"
    id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
    method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
    case "$method" in
      initialize)
        printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
        ;;
      session/load)
        sid=$(printf '%s' "$line" | sed -n 's/.*"sessionId":"\([^"]*\)".*/\1/p')
        printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"%s"}}\n' "$id" "$sid"
        ;;
      session/new)
        printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"unexpected-new"}}\n' "$id"
        ;;
    esac
  done
  exit 0
fi
printf 'TUI_ARGV:%s\n' "$*" >> "$log"
sleep 30
"#;

#[test]
fn antigravity_switch_display_mode_round_trips_json_to_tui_and_back_to_json() {
    let temp_dir = tempdir().expect("temp");
    let home_dir = temp_dir.path().to_path_buf();
    let data_dir = home_dir.join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("data dir");
    let repo_dir = home_dir.join("repo");
    create_git_repo(&repo_dir);

    let log_path = home_dir.join("dual-agy.log");
    let script = home_dir.join("fake-agy-dual.sh");
    fs::write(
        &script,
        FAKE_AGY_DUAL.replace("__LOG__", &log_path.to_string_lossy()),
    )
    .expect("write dual script");
    #[cfg(unix)]
    {
        let mut perms = fs::metadata(&script).expect("meta").permissions();
        std::os::unix::fs::PermissionsExt::set_mode(&mut perms, 0o755);
        fs::set_permissions(&script, perms).expect("chmod");
    }

    let database = open_db(&data_dir);
    let provider_session_id = "ag-bidir-1111-2222-3333-444444444444";
    let command_snapshot = format!("{} acp", script.display());
    let session_id = seed_switch_session(
        &database.connection,
        &repo_dir.to_string_lossy(),
        &command_snapshot,
        Some(provider_session_id),
        "stopped",
        "running",
        "antigravity",
        "json",
        "json",
    );

    let agent = service(&database.connection);
    let (_pty_guard, pty) = test_pty();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = DefaultAgentSessionProviderFactory;

    // 1. json -> tui
    let to_tui = agent
        .switch_agent_session_display_mode(
            &data_dir,
            SwitchAgentSessionDisplayModeInput {
                project_id: 1,
                session_id,
            },
            &registry,
            &broadcaster,
            &pty,
            &factory,
            NativeSessionHomes {
                codex_home: None,
                user_home: Some(&home_dir),
            },
        )
        .expect("switch antigravity json -> tui");

    assert_eq!(to_tui.session_id, session_id);
    assert_eq!(to_tui.display_mode, "tui");
    assert_eq!(to_tui.provider_session_id, provider_session_id);
    assert!(pty.contains(session_id));

    let tui_argv = (0..40)
        .find_map(|_| {
            std::thread::sleep(std::time::Duration::from_millis(25));
            fs::read_to_string(&log_path).ok().and_then(|text| {
                text.lines()
                    .find(|line| line.starts_with("TUI_ARGV:"))
                    .map(str::to_string)
            })
        })
        .expect("tui argv recorded");
    assert!(
        tui_argv.contains(&format!("-r {provider_session_id}")),
        "{tui_argv}"
    );
    assert!(!tui_argv.contains("acp"), "tui must strip acp: {tui_argv}");

    let after_tui = AgentSessionRepository::new(&database.connection)
        .find_by_id(session_id)
        .expect("find")
        .expect("session");
    assert_eq!(after_tui.display_mode, "tui");
    assert_eq!(
        after_tui.provider_session_id.as_deref(),
        Some(provider_session_id)
    );
    assert_eq!(profile_display_mode(&database.connection), "json");

    // 2. tui -> json (real DefaultAgentSessionProviderFactory -> AntigravitySessionHandle)
    let to_json = agent
        .switch_agent_session_display_mode(
            &data_dir,
            SwitchAgentSessionDisplayModeInput {
                project_id: 1,
                session_id,
            },
            &registry,
            &broadcaster,
            &pty,
            &factory,
            NativeSessionHomes {
                codex_home: None,
                user_home: Some(&home_dir),
            },
        )
        .expect("switch antigravity tui -> json");

    assert_eq!(to_json.session_id, session_id);
    assert_eq!(to_json.display_mode, "json");
    assert_eq!(to_json.provider_session_id, provider_session_id);
    assert!(!pty.contains(session_id));

    let live_handle = registry
        .get(session_id)
        .expect("live antigravity structured handle registered");
    assert_eq!(
        live_handle.thread_id().as_deref(),
        Some(provider_session_id)
    );

    let after_json = AgentSessionRepository::new(&database.connection)
        .find_by_id(session_id)
        .expect("find")
        .expect("session");
    assert_eq!(after_json.display_mode, "json");
    assert_eq!(
        after_json.provider_session_id.as_deref(),
        Some(provider_session_id)
    );
    assert_eq!(after_json.status, AgentSessionStatus::Running);

    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(
        traffic.contains("ACP_ARGV:acp --dangerously-skip-permissions\n"),
        "{traffic}"
    );
    assert!(traffic.contains("\"method\":\"session/load\""), "{traffic}");
    assert!(
        traffic.contains(&format!("\"sessionId\":\"{provider_session_id}\"")),
        "{traffic}"
    );
    assert!(!traffic.contains("\"method\":\"session/new\""), "{traffic}");

    if let Some(handle) = registry.unregister(session_id) {
        handle.shutdown();
    }
}
