use std::fs;
use std::path::Path;

use rusqlite::params;
use tempfile::tempdir;

use super::super::startup_model_display::StartupModelSnapshot;
use super::{
    pick_remembered_model_from_catalog, read_last_used_agent_launch_from_connection,
    record_last_used_agent_launch_best_effort, resolve_remembered_model_id,
    resolve_startup_and_remembered_models,
};
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::features::agent_session::launch_preference_commands::get_last_used_agent_launch_in_data_dir;
use crate::types::agent_launch_preference::LastUsedAgentLaunchPreference;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::AgentModel;
use crate::types::errors::CommandErrorCode;

fn open_db(data_dir: &Path) -> crate::db::connection::Database {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
}

fn set_raw_pref(conn: &rusqlite::Connection, raw: &str) {
    conn.execute(
        "INSERT INTO app_preferences (key, value, updated_at)
         VALUES ('last_used_agent_launch', ?1, '2026-01-01T00:00:00Z')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![raw],
    )
    .expect("insert raw pref");
}

#[test]
fn read_last_used_agent_launch_sanitizes_missing_corrupted_invalid_and_blank_values() {
    let temp = tempdir().expect("temp");
    let db = open_db(temp.path());
    assert_eq!(
        read_last_used_agent_launch_from_connection(&db.connection).expect("missing"),
        LastUsedAgentLaunchPreference::default()
    );

    for invalid in [
        "{bad-json",
        r#"{"agentProfileId":0,"modelId":"gpt-5"}"#,
        r#"{"agentProfileId":-3,"modelId":"gpt-5"}"#,
        r#"{"agentProfileId":null,"modelId":"gpt-5"}"#,
    ] {
        set_raw_pref(&db.connection, invalid);
        assert_eq!(
            read_last_used_agent_launch_from_connection(&db.connection).expect(invalid),
            LastUsedAgentLaunchPreference::default()
        );
    }

    set_raw_pref(&db.connection, r#"{"agentProfileId":101,"modelId":"   "}"#);
    assert_eq!(
        read_last_used_agent_launch_from_connection(&db.connection).expect("blank model"),
        LastUsedAgentLaunchPreference {
            agent_profile_id: Some(101),
            model_id: None,
        }
    );

    set_raw_pref(&db.connection, r#"{"agentProfileId":101}"#);
    assert_eq!(
        read_last_used_agent_launch_from_connection(&db.connection).expect("omitted model"),
        LastUsedAgentLaunchPreference {
            agent_profile_id: Some(101),
            model_id: None,
        }
    );

    set_raw_pref(
        &db.connection,
        r#"{"agentProfileId":101,"modelId":"  gpt-5.5  "}"#,
    );
    assert_eq!(
        read_last_used_agent_launch_from_connection(&db.connection).expect("valid"),
        LastUsedAgentLaunchPreference {
            agent_profile_id: Some(101),
            model_id: Some("gpt-5.5".to_string()),
        }
    );
}

#[test]
fn record_last_used_agent_launch_overwrites_previous_and_ignores_write_errors() {
    let temp = tempdir().expect("temp");
    let db = open_db(temp.path());

    record_last_used_agent_launch_best_effort(&db.connection, 101, Some("  gpt-5.5  "));
    assert_eq!(
        read_last_used_agent_launch_from_connection(&db.connection).expect("first write"),
        LastUsedAgentLaunchPreference {
            agent_profile_id: Some(101),
            model_id: Some("gpt-5.5".to_string()),
        }
    );

    record_last_used_agent_launch_best_effort(&db.connection, 102, None);
    assert_eq!(
        read_last_used_agent_launch_from_connection(&db.connection).expect("overwrite"),
        LastUsedAgentLaunchPreference {
            agent_profile_id: Some(102),
            model_id: None,
        }
    );

    // 非法 agent_profile_id <= 0 不得覆写既有有效偏好
    record_last_used_agent_launch_best_effort(&db.connection, 0, Some("ignored"));
    assert_eq!(
        read_last_used_agent_launch_from_connection(&db.connection).expect("preserve valid"),
        LastUsedAgentLaunchPreference {
            agent_profile_id: Some(102),
            model_id: None,
        }
    );

    // 写库失败仅记日志，不 panic
    db.connection
        .execute("DROP TABLE app_preferences", [])
        .expect("drop table");
    record_last_used_agent_launch_best_effort(&db.connection, 103, Some("gpt-6"));
}

#[test]
fn resolve_remembered_model_id_follows_explicit_default_first_and_empty_priority() {
    let temp = tempdir().expect("temp");
    let codex_dir = temp.path().join(".codex");
    fs::create_dir_all(&codex_dir).expect("codex dir");
    fs::write(codex_dir.join("config.toml"), "model = \"gpt-5.5\"\n").expect("write config");

    // Claude 官方配置（未指定 model 时默认 sonnet，而非首项 opus），验证 is_default == Some(true) 优先于 first()
    let claude_dir = temp.path().join(".claude");
    fs::create_dir_all(&claude_dir).expect("claude dir");
    fs::write(claude_dir.join("settings.json"), "{}").expect("write claude settings");

    assert_eq!(
        resolve_remembered_model_id(&AgentType::Codex, temp.path(), "codex", Some("  custom  ")),
        Some("custom".to_string())
    );
    assert_eq!(
        resolve_remembered_model_id(&AgentType::Codex, temp.path(), "codex", Some("   ")),
        Some("gpt-5.5".to_string())
    );
    assert_eq!(
        resolve_remembered_model_id(&AgentType::Claude, temp.path(), "claude", None),
        Some("sonnet".to_string())
    );
    assert_eq!(
        resolve_remembered_model_id(&AgentType::DeepSeek, temp.path(), "deepseek", None),
        None
    );

    let no_default_models = vec![
        AgentModel {
            model_id: "first-model".to_string(),
            wire_model: None,
            display_name: None,
            is_default: Some(false),
            default_reasoning_effort: None,
            supported_reasoning_efforts: Vec::new(),
            supports_reasoning_effort: None,
            cost_tier: None,
        },
        AgentModel {
            model_id: "second-model".to_string(),
            wire_model: None,
            display_name: None,
            is_default: None,
            default_reasoning_effort: None,
            supported_reasoning_efforts: Vec::new(),
            supports_reasoning_effort: None,
            cost_tier: None,
        },
    ];
    assert_eq!(
        pick_remembered_model_from_catalog(&no_default_models),
        Some("first-model".to_string())
    );
    assert_eq!(pick_remembered_model_from_catalog(&[]), None);

    // Grok 别名配置：startup_model 存 wire_model，remembered_model 保留用户选择别名
    let grok_dir = temp.path().join(".grok");
    fs::create_dir_all(&grok_dir).expect("grok dir");
    fs::write(
        grok_dir.join("config.toml"),
        "[model.my-model]\nmodel = \"grok-4.7\"\n\n[models]\ndefault = \"my-model\"\n",
    )
    .expect("write grok config");
    assert_eq!(
        resolve_startup_and_remembered_models(&AgentType::Grok, temp.path(), "grok", None),
        (
            StartupModelSnapshot {
                model: Some("grok-4.7".to_string()),
                display_name: None,
            },
            Some("my-model".to_string()),
        )
    );
}

#[test]
fn get_last_used_agent_launch_returns_persistence_error_when_db_read_fails() {
    let temp = tempdir().expect("temp");
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");
    let db = open_db(&data_dir);
    db.connection
        .execute("DROP TABLE app_preferences", [])
        .expect("drop app_preferences");

    let err = get_last_used_agent_launch_in_data_dir(&data_dir)
        .expect_err("get_last_used_agent_launch must fail when app_preferences is missing");
    assert_eq!(err.code, CommandErrorCode::AgentSessionPersistenceFailed);
    assert_eq!(err.reason.as_deref(), Some("lastUsedAgentLaunchReadFailed"));
}
