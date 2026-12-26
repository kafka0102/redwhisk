use std::fs;
use std::sync::{Arc, RwLock};

use super::tui_hook_commands::{
    codex_feature_from_list, detect_in_data_dir, detect_with_connection,
    enable_feature_in_data_dir, install_in_data_dir, run_tui_hook_blocking_in_data_dir,
    uninstall_in_data_dir,
};
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::tui_hook_preference_repository::TuiHookPreferenceRepository;
use crate::local_data_service::LocalDataService;
use crate::types::errors::CommandErrorCode;

use crate::features::agent_session::TuiHookAgentKind;

fn feature_off() -> Option<crate::features::agent_session::CodexHooksFeature> {
    codex_feature_from_list("hooks stable false\n")
}

const COMMAND: &str = "/tmp/redwhisk-test-bin";

fn roots() -> (tempfile::TempDir, tempfile::TempDir) {
    let data = tempfile::tempdir().expect("data");
    let home = tempfile::tempdir().expect("home");
    let codex = home.path().join(".codex");
    fs::create_dir_all(&codex).expect("codex");
    fs::write(codex.join("config.toml"), "[features]\nhooks = false\n").expect("config");
    (data, home)
}

#[test]
fn install_records_preference_and_does_not_rewrite_disabled_hooks_feature() {
    let (data, home) = roots();
    let config = home.path().join(".codex/config.toml");
    let original = fs::read_to_string(&config).expect("config");

    install_in_data_dir(
        data.path(),
        home.path(),
        COMMAND,
        TuiHookAgentKind::Codex,
        true,
        feature_off(),
    )
    .expect("install");

    let detected =
        detect_in_data_dir(data.path(), home.path(), COMMAND, true, feature_off()).expect("detect");
    assert!(detected.codex_registered);
    assert!(detected.registration_allowed);
    assert!(!detected.codex_hooks_feature_enabled);
    assert_eq!(fs::read_to_string(&config).expect("config"), original);
    let hooks = fs::read_to_string(home.path().join(".codex/hooks.json")).expect("hooks");
    assert!(hooks.contains("hook --source codex"));
    assert!(!hooks.contains("已信任"));
}

#[test]
fn install_refuses_when_channel_unavailable_and_keeps_preference_false() {
    let (data, home) = roots();

    let error = install_in_data_dir(
        data.path(),
        home.path(),
        COMMAND,
        TuiHookAgentKind::Codex,
        false,
        feature_off(),
    )
    .expect_err("channel");

    assert_eq!(error.reason.as_deref(), Some("channelUnavailable"));
    assert!(!home.path().join(".codex/hooks.json").exists());
}

#[test]
fn detect_reads_installed_hook_without_spawning() {
    let (data, home) = roots();
    install_in_data_dir(
        data.path(),
        home.path(),
        COMMAND,
        TuiHookAgentKind::Grok,
        true,
        feature_off(),
    )
    .expect("install grok");

    let status =
        detect_in_data_dir(data.path(), home.path(), COMMAND, true, feature_off()).expect("detect");

    assert!(status.grok_registered);
    assert!(!status.codex_registered);
    assert!(status.registration_allowed);
}

#[test]
fn uninstall_removes_only_the_requested_agent() {
    let (data, home) = roots();
    install_in_data_dir(
        data.path(),
        home.path(),
        COMMAND,
        TuiHookAgentKind::Codex,
        true,
        feature_off(),
    )
    .expect("install codex");
    install_in_data_dir(
        data.path(),
        home.path(),
        COMMAND,
        TuiHookAgentKind::Grok,
        true,
        feature_off(),
    )
    .expect("install grok");

    uninstall_in_data_dir(
        data.path(),
        home.path(),
        COMMAND,
        TuiHookAgentKind::Codex,
        true,
        feature_off(),
    )
    .expect("uninstall");

    let status =
        detect_in_data_dir(data.path(), home.path(), COMMAND, true, feature_off()).expect("detect");
    assert!(!status.codex_registered);
    assert!(status.grok_registered);
    assert!(status.registration_allowed);
    let codex_hooks = fs::read_to_string(home.path().join(".codex/hooks.json")).expect("hooks");
    assert!(!codex_hooks.contains("hook --source codex"));
    assert!(home.path().join(".grok/hooks/redwhisk.json").exists());
}

#[test]
fn enable_feature_is_separate_from_install() {
    let (data, home) = roots();

    enable_feature_in_data_dir(
        data.path(),
        home.path(),
        COMMAND,
        true,
        codex_feature_from_list("hooks stable true\n"),
    )
    .expect("enable");

    let detected = detect_in_data_dir(
        data.path(),
        home.path(),
        COMMAND,
        true,
        codex_feature_from_list("hooks stable true\n"),
    )
    .expect("detect after enable");
    assert!(detected.codex_hooks_feature_enabled);
    assert!(!detected.codex_registered);
    assert!(!home.path().join(".codex/hooks.json").exists());
}

#[test]
fn antigravity_command_install_detect_uninstall_and_channel_guard() {
    let (data, home) = roots();

    let unavailable = install_in_data_dir(
        data.path(),
        home.path(),
        COMMAND,
        TuiHookAgentKind::Antigravity,
        false,
        feature_off(),
    )
    .expect_err("channel unavailable");
    assert_eq!(unavailable.reason.as_deref(), Some("channelUnavailable"));
    assert!(!home.path().join(".gemini/config/hooks.json").exists());

    let installed = install_in_data_dir(
        data.path(),
        home.path(),
        COMMAND,
        TuiHookAgentKind::Antigravity,
        true,
        feature_off(),
    )
    .expect("install antigravity");
    assert!(installed.antigravity_registered);
    assert!(!installed.antigravity_hooks_outdated);
    assert!(!installed.codex_registered);
    assert!(!installed.grok_registered);

    let hooks =
        fs::read_to_string(home.path().join(".gemini/config/hooks.json")).expect("hooks file");
    assert!(hooks.contains("hook --source antigravity"));

    let uninstalled = uninstall_in_data_dir(
        data.path(),
        home.path(),
        COMMAND,
        TuiHookAgentKind::Antigravity,
        true,
        feature_off(),
    )
    .expect("uninstall antigravity");
    assert!(!uninstalled.antigravity_registered);
}

#[test]
fn detect_with_connection_reads_preference_on_caller_connection() {
    let (_data, home) = roots();
    let conn = rusqlite::Connection::open_in_memory().expect("in memory db");
    MigrationRunner::default().run(&conn).expect("migrate");

    let initial = detect_with_connection(&conn, home.path(), COMMAND, true, feature_off())
        .expect("initial detect_with_connection");
    assert!(!initial.registration_allowed);

    TuiHookPreferenceRepository::new(&conn)
        .set_registration_allowed(true)
        .expect("set allowed");

    let status = detect_with_connection(&conn, home.path(), COMMAND, true, feature_off())
        .expect("detect_with_connection");
    assert!(status.registration_allowed);
    assert!(!status.codex_registered);
}

#[test]
fn run_tui_hook_blocking_initializes_shared_local_data_and_maps_failures() {
    let (data, home) = roots();
    let local_data = Arc::new(RwLock::new(LocalDataService::new()));
    let home_path = home.path().to_path_buf();

    let status = tauri::async_runtime::block_on(run_tui_hook_blocking_in_data_dir(
        Arc::clone(&local_data),
        data.path().to_path_buf(),
        move |dir| {
            install_in_data_dir(
                dir,
                &home_path,
                COMMAND,
                TuiHookAgentKind::Codex,
                true,
                feature_off(),
            )
        },
    ))
    .expect("blocking install");
    assert!(status.codex_registered);
    assert!(status.registration_allowed);
    assert!(local_data.read().expect("lock").is_initialized(data.path()));

    let poisoned = Arc::new(RwLock::new(LocalDataService::new()));
    let clone = Arc::clone(&poisoned);
    let _ = std::thread::spawn(move || {
        let _g = clone.write().expect("lock");
        panic!("poison");
    })
    .join();
    let lock_err = tauri::async_runtime::block_on(run_tui_hook_blocking_in_data_dir(
        poisoned,
        data.path().to_path_buf(),
        |_| unreachable!(),
    ))
    .expect_err("poisoned lock must fail");
    assert_eq!(lock_err.code, CommandErrorCode::SettingsPersistenceFailed);
    assert_eq!(lock_err.message, "Failed to update TUI hook registration.");

    let join_err = tauri::async_runtime::block_on(run_tui_hook_blocking_in_data_dir(
        local_data,
        data.path().to_path_buf(),
        |_| panic!("boom"),
    ))
    .expect_err("panic must map to JoinError");
    assert_eq!(join_err.code, CommandErrorCode::SettingsPersistenceFailed);
    assert_eq!(join_err.message, "Failed to update TUI hook registration.");
    assert!(join_err.reason.is_none());
}

#[test]
fn install_in_data_dir_returns_err_when_home_is_regular_file() {
    let data = tempfile::tempdir().expect("data");
    let dir = tempfile::tempdir().expect("home parent");
    let invalid_home = dir.path().join("not-a-directory");
    fs::write(&invalid_home, "file").expect("write file");
    let _ = DatabaseConfig::new(data.path());

    let err = install_in_data_dir(
        data.path(),
        &invalid_home,
        COMMAND,
        TuiHookAgentKind::Codex,
        true,
        feature_off(),
    )
    .expect_err("invalid home path must fail");
    assert_eq!(err.code, CommandErrorCode::SettingsPersistenceFailed);
}
