//! Antigravity 启动期配置同步与会话内动态切换测试（model / effort / mode / catalog 更新）。

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::session::AntigravitySessionHandle;
use super::session_test_support::{base_config, turn_completed_count, wait_until, write_script};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session_stream::AgentStreamEvent;

const CONTROL_ACP: &str = r#"#!/usr/bin/env bash
log="__LOG__"
printf 'ARGV:%s\n' "$*" >> "$log"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"ag-ctrl-1","configOptions":[{"id":"model","currentValue":"gemini-4-neon","options":[{"value":"gemini-4-neon","name":"Gemini 4 Neon"},{"value":"gemini-4-carbon","name":"Gemini 4 Carbon"}]},{"id":"thought_level","currentValue":"medium","options":[{"value":"low","name":"Low"},{"value":"medium","name":"Medium"},{"value":"high","name":"High"}]}],"modes":{"currentModeId":"default","availableModes":[{"id":"default","name":"Default"},{"id":"accept-edits","name":"Accept Edits"},{"id":"auto","name":"Auto"},{"id":"plan","name":"Plan"}]}}}\n' "$id"
      ;;
    session/set_config_option)
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id"
      ;;
    session/set_mode)
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id"
      ;;
    session/prompt)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"config_option_update","configOptions":[{"id":"model","currentValue":"claude-opus-5-5","options":[{"value":"gemini-4-neon","name":"Gemini 4 Neon"},{"value":"claude-opus-5-5","name":"Claude Opus 5.5"}]},{"id":"thought_level","currentValue":"high","options":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]},{"id":"mode","currentValue":"plan","options":[{"value":"default","name":"Default"},{"value":"plan","name":"Plan"}]}]}}}'
      printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$id"
      ;;
  esac
done
"#;

#[test]
fn startup_syncs_model_effort_and_non_full_access_mode_and_emits_config_events() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("startup-sync.log");
    let binary = write_script(
        temp.path(),
        "fake-ctrl-start.sh",
        &CONTROL_ACP.replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.model = Some("gemini-4-carbon".to_string());
    cfg.effort = Some("high".to_string());
    cfg.mode_id = Some("plan".to_string());

    let handle = AntigravitySessionHandle::start(cfg).expect("start with startup config");

    let events = event_log.lock().expect("events").clone();
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ThreadStarted { thread_id } if thread_id == "ag-ctrl-1"
    )));
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ModelChanged { model_id } if model_id == "gemini-4-carbon"
    )));
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::EffortChanged { effort: Some(effort) } if effort == "high"
    )));
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ModeChanged { current_mode_id, .. } if current_mode_id == "plan"
    )));

    let models = AgentSessionHandle::list_models(&handle).expect("list models");
    let default_model = models
        .iter()
        .find(|model| model.is_default == Some(true))
        .expect("default model");
    assert_eq!(default_model.model_id, "gemini-4-carbon");
    assert_eq!(
        default_model.default_reasoning_effort.as_deref(),
        Some("high")
    );

    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(traffic.contains("ARGV:acp\n"), "{traffic}");
    let model_pos = traffic
        .find("\"configId\":\"model\"")
        .expect("model set_config_option");
    let effort_pos = traffic
        .find("\"configId\":\"thought_level\"")
        .expect("thought_level set_config_option");
    let mode_pos = traffic
        .find("\"method\":\"session/set_mode\"")
        .expect("startup session/set_mode");
    assert!(model_pos < effort_pos && effort_pos < mode_pos);
    assert!(traffic.contains("\"value\":\"gemini-4-carbon\""));
    assert!(traffic.contains("\"value\":\"high\""));
    assert!(traffic.contains("\"modeId\":\"plan\""));

    handle.shutdown();
}

#[test]
fn startup_with_full_access_mode_skips_session_set_mode() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("startup-full.log");
    let binary = write_script(
        temp.path(),
        "fake-ctrl-full.sh",
        &CONTROL_ACP.replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.mode_id = Some("full-access".to_string());

    let handle = AntigravitySessionHandle::start(cfg).expect("start full-access");
    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(traffic.contains("ARGV:acp --dangerously-skip-permissions\n"));
    assert!(
        !traffic.contains("\"method\":\"session/set_mode\""),
        "full-access startup must not send session/set_mode:\n{traffic}"
    );
    let events = event_log.lock().expect("events").clone();
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ModeChanged { current_mode_id, .. } if current_mode_id == "full-access"
    )));
    handle.shutdown();
}

#[test]
fn dynamic_set_model_effort_mode_validation_and_live_catalog_update() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("dynamic-ctrl.log");
    let binary = write_script(
        temp.path(),
        "fake-ctrl-dyn.sh",
        &CONTROL_ACP.replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    let initial_modes: Vec<String> = AgentSessionHandle::list_modes(&handle)
        .into_iter()
        .map(|mode| mode.mode_id)
        .collect();
    assert_eq!(
        initial_modes,
        vec!["default", "accept-edits", "auto", "plan", "full-access"]
    );

    AgentSessionHandle::set_model(&handle, "gemini-4-carbon".to_string()).expect("set_model");
    AgentSessionHandle::set_effort(&handle, Some("low".to_string())).expect("set_effort");
    let events_after_set = event_log.lock().expect("events").clone();
    assert!(events_after_set.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ModelChanged { model_id } if model_id == "gemini-4-carbon"
    )));
    let models_after_set = AgentSessionHandle::list_models(&handle).expect("models after set");
    assert_eq!(models_after_set.len(), 2);
    for model in &models_after_set {
        assert_eq!(
            model.is_default,
            Some(model.model_id == "gemini-4-carbon"),
            "{model:?}"
        );
        assert_eq!(
            model.default_reasoning_effort.as_deref(),
            Some("low"),
            "{model:?}"
        );
    }
    for mode in ["default", "accept-edits", "auto", "plan", "full-access"] {
        AgentSessionHandle::set_mode(&handle, mode).expect("set supported mode");
    }
    let bad = AgentSessionHandle::set_mode(&handle, "invalid-mode").expect_err("invalid mode");
    assert!(matches!(
        bad,
        AgentSessionError::UnsupportedMode(ref id) if id == "invalid-mode"
    ));

    // Switch back to non-full-access so server config_option_update refreshes mode too.
    AgentSessionHandle::set_mode(&handle, "default").expect("reset mode");
    handle
        .send_message("refresh catalog".into())
        .expect("prompt");
    wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });

    let updated_models = AgentSessionHandle::list_models(&handle).expect("updated models");
    let model_ids: Vec<&str> = updated_models
        .iter()
        .map(|model| model.model_id.as_str())
        .collect();
    assert_eq!(model_ids, vec!["gemini-4-neon", "claude-opus-5-5"]);
    assert_eq!(updated_models[1].is_default, Some(true));
    assert_eq!(
        updated_models[1].default_reasoning_effort.as_deref(),
        Some("high")
    );
    let updated_modes: Vec<String> = AgentSessionHandle::list_modes(&handle)
        .into_iter()
        .map(|mode| mode.mode_id)
        .collect();
    assert_eq!(updated_modes, vec!["default", "plan", "full-access"]);

    let events = event_log.lock().expect("events").clone();
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ModelChanged { model_id } if model_id == "claude-opus-5-5"
    )));
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::EffortChanged { effort: Some(effort) } if effort == "low"
    )));
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ModeChanged { current_mode_id, .. } if current_mode_id == "accept-edits"
    )));
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ModeChanged { current_mode_id, .. } if current_mode_id == "full-access"
    )));

    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(traffic.contains("\"configId\":\"model\""));
    assert!(traffic.contains("\"configId\":\"thought_level\""));
    assert!(traffic.contains("\"modeId\":\"accept-edits\""));
    assert!(traffic.contains("\"modeId\":\"auto\""));
    handle.shutdown();
}
