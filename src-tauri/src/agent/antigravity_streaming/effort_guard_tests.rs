//! Antigravity startup effort guard and `set_model` effort broadcast tests.

use std::fs;
use std::sync::{Arc, Mutex};

use super::catalog::AntigravityCatalog;
use super::effort_guard::{
    is_unsupported_thinking_level_error, merge_models_preserving_efforts,
    should_skip_startup_effort,
};
use super::session::AntigravitySessionHandle;
use super::session_test_support::{base_config, write_script};
use super::transport::AntigravityStreamingError;
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session_stream::{AgentModel, AgentStreamEvent};

const ORCHESTRATOR_ACP_PY: &str = r#"#!/usr/bin/env python3
import json, sys

log_path = __LOG_PATH__
mode = __MODE__

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

def orch_options():
    return [
        {
            "id": "model",
            "currentValue": "gemini-pro-orchestrator-neon",
            "options": [
                {"value": "gemini-4-neon", "name": "Gemini 4 Neon"},
                {"value": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)"},
            ],
        },
        {
            "id": "mode",
            "currentValue": "default",
            "options": [{"value": "default", "name": "Default"}],
        },
    ]

def multi_options(current_effort="high"):
    return [
        {
            "id": "model",
            "currentValue": "gemini-4-neon",
            "options": [
                {"value": "gemini-4-neon", "name": "Gemini 4 Neon"},
                {"value": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)"},
            ],
        },
        {
            "id": "thought_level",
            "currentValue": current_effort,
            "options": [
                {"value": "low", "name": "Low"},
                {"value": "medium", "name": "Medium"},
                {"value": "high", "name": "High"},
            ],
        },
    ]

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    with open(log_path, "a") as lf:
        lf.write(json.dumps(msg) + "\n")
    mid = msg.get("id")
    method = msg.get("method")
    params = msg.get("params") or {}
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": 1}})
    elif method == "session/new":
        if mode == "switch_to_orch":
            send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": "ag-eg-1", "configOptions": multi_options()}})
        elif mode == "switch_empty_then_reject_effort":
            send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": "ag-eg-1", "configOptions": multi_options("medium")}})
        elif mode in ("reject_effort", "non_effort_error"):
            send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": "ag-eg-1", "models": {"currentModelId": "gemini-pro-orchestrator-neon", "availableModels": [{"modelId": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)"}]}}})
        else:
            send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": "ag-eg-1", "configOptions": orch_options()}})
    elif method == "session/set_config_option":
        cfg_id = params.get("configId")
        val = params.get("value")
        if cfg_id == "model" and val == "gemini-pro-orchestrator-neon":
            if mode == "switch_empty_then_reject_effort":
                send({"jsonrpc": "2.0", "id": mid, "result": {}})
            else:
                send({"jsonrpc": "2.0", "id": mid, "result": {"configOptions": orch_options()}})
        elif cfg_id == "thought_level" and mode in ("reject_effort", "switch_empty_then_reject_effort"):
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "Thinking level is not offered for this model"}})
        elif cfg_id == "thought_level" and mode == "non_effort_error":
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": "permission denied"}})
        else:
            send({"jsonrpc": "2.0", "id": mid, "result": {}})
"#;

fn write_fake_orch_acp(
    dir: &std::path::Path,
    name: &str,
    log: &std::path::Path,
    mode: &str,
) -> std::path::PathBuf {
    let source = ORCHESTRATOR_ACP_PY
        .replace(
            "__LOG_PATH__",
            &serde_json::to_string(&log.to_string_lossy().into_owned()).expect("log json"),
        )
        .replace("__MODE__", &serde_json::to_string(mode).expect("mode json"));
    write_script(dir, name, &source)
}

#[test]
fn should_skip_startup_effort_respects_thought_level_known_and_case_insensitive_match() {
    let mut unknown = AntigravityCatalog::default();
    assert!(!should_skip_startup_effort(&unknown, "high"));

    unknown.thought_level_known = true;
    assert!(should_skip_startup_effort(&unknown, "high"));

    unknown.supported_efforts = vec!["low".into(), "high".into()];
    assert!(!should_skip_startup_effort(&unknown, "HIGH"));
    assert!(should_skip_startup_effort(&unknown, "xhigh"));
}

#[test]
fn is_unsupported_thinking_level_error_matches_only_expected_server_errors() {
    assert!(is_unsupported_thinking_level_error(
        &AntigravityStreamingError::ServerError {
            message: "Thinking level high is NOT OFFERED by model".into(),
        }
    ));
    assert!(is_unsupported_thinking_level_error(
        &AntigravityStreamingError::ServerError {
            message: "thinking level not supported".into(),
        }
    ));
    assert!(is_unsupported_thinking_level_error(
        &AntigravityStreamingError::ServerError {
            message: "option thought_level is not supported".into(),
        }
    ));
    for rejected in [
        "permission denied",
        "mode is not offered",
        "model option not supported",
        "thinking level rate limited",
        "thought_level internal error",
    ] {
        assert!(
            !is_unsupported_thinking_level_error(&AntigravityStreamingError::ServerError {
                message: rejected.into(),
            }),
            "must not classify {rejected:?} as unsupported thinking level"
        );
    }
    assert!(!is_unsupported_thinking_level_error(
        &AntigravityStreamingError::Protocol("thinking level not supported".into())
    ));
}

#[test]
fn startup_skips_thought_level_rpc_when_orchestrator_omits_thought_level() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("skip.jsonl");
    let binary = write_fake_orch_acp(temp.path(), "fake-skip.py", &log_path, "skip_effort");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.model = Some("gemini-pro-orchestrator-neon".into());
    cfg.effort = Some("high".into());

    let handle = AntigravitySessionHandle::start(cfg).expect("start should skip effort");
    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(
        !traffic.contains(r#""configId": "thought_level""#),
        "must skip thought_level RPC:\n{traffic}"
    );
    let events = event_log.lock().expect("events").clone();
    assert!(events
        .iter()
        .any(|event| matches!(event, AgentStreamEvent::EffortChanged { effort: None })));
    handle.shutdown();
}

#[test]
fn startup_downgrades_unsupported_thinking_level_error_and_propagates_other_errors() {
    let temp = tempfile::tempdir().expect("temp");
    let reject_log = temp.path().join("reject.jsonl");
    let reject_bin =
        write_fake_orch_acp(temp.path(), "fake-reject.py", &reject_log, "reject_effort");
    let reject_events = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut reject_cfg = base_config(&reject_bin, temp.path(), Arc::clone(&reject_events));
    reject_cfg.effort = Some("high".into());

    let handle = AntigravitySessionHandle::start(reject_cfg).expect("downgrade on reject");
    let events = reject_events.lock().expect("events").clone();
    assert!(events
        .iter()
        .any(|event| matches!(event, AgentStreamEvent::EffortChanged { effort: None })));
    handle.shutdown();

    let err_log = temp.path().join("err.jsonl");
    let err_bin = write_fake_orch_acp(temp.path(), "fake-err.py", &err_log, "non_effort_error");
    let mut err_cfg = base_config(&err_bin, temp.path(), Arc::new(Mutex::new(Vec::new())));
    err_cfg.effort = Some("high".into());
    let err = AntigravitySessionHandle::start(err_cfg)
        .err()
        .expect("non-effort error must propagate");
    assert!(err.to_string().contains("permission denied"), "{err}");
}

#[test]
fn set_model_to_orchestrator_clears_effort_and_emits_effort_changed_none() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("switch.jsonl");
    let binary = write_fake_orch_acp(temp.path(), "fake-switch.py", &log_path, "switch_to_orch");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    AgentSessionHandle::set_model(&handle, "gemini-pro-orchestrator-neon".into())
        .expect("set_model");

    let events = event_log.lock().expect("events").clone();
    let model_idx = events
        .iter()
        .position(|event| matches!(event, AgentStreamEvent::ModelChanged { model_id } if model_id == "gemini-pro-orchestrator-neon"))
        .expect("ModelChanged emitted");
    let effort_idx = events
        .iter()
        .position(|event| matches!(event, AgentStreamEvent::EffortChanged { effort: None }))
        .expect("EffortChanged None emitted");
    assert!(
        model_idx < effort_idx,
        "ModelChanged must precede EffortChanged"
    );

    let models = AgentSessionHandle::list_models(&handle).expect("list_models");
    let orch = models
        .iter()
        .find(|m| m.model_id == "gemini-pro-orchestrator-neon")
        .expect("orch model");
    assert!(orch.supported_reasoning_efforts.is_empty());
    assert_eq!(orch.default_reasoning_effort, None);
    assert_eq!(orch.supports_reasoning_effort, Some(false));
    let neon = models
        .iter()
        .find(|m| m.model_id == "gemini-4-neon")
        .expect("neon model");
    assert_eq!(
        neon.supported_reasoning_efforts,
        vec!["low", "medium", "high"]
    );
    assert_eq!(neon.supports_reasoning_effort, Some(true));
    handle.shutdown();
}

#[test]
fn startup_empty_model_switch_then_rejected_effort_clears_stale_supported_efforts() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("switch-reject.jsonl");
    let binary = write_fake_orch_acp(
        temp.path(),
        "fake-switch-reject.py",
        &log_path,
        "switch_empty_then_reject_effort",
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.model = Some("gemini-pro-orchestrator-neon".into());
    cfg.effort = Some("medium".into());

    let handle = AntigravitySessionHandle::start(cfg).expect("start should downgrade stale effort");
    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(
        traffic.contains(r#""configId": "thought_level""#),
        "must issue thought_level RPC so ACP rejection exercises fallback:\n{traffic}"
    );
    let events = event_log.lock().expect("events").clone();
    assert!(events
        .iter()
        .any(|event| matches!(event, AgentStreamEvent::EffortChanged { effort: None })));

    let models = AgentSessionHandle::list_models(&handle).expect("list_models");
    let orch = models
        .iter()
        .find(|m| m.model_id == "gemini-pro-orchestrator-neon")
        .expect("orch model");
    assert_eq!(orch.supports_reasoning_effort, Some(false));
    assert!(orch.supported_reasoning_efforts.is_empty());
    assert_eq!(orch.default_reasoning_effort, None);
    handle.shutdown();
}

#[test]
fn merge_models_preserving_efforts_keeps_incoming_default_over_previous() {
    let previous = vec![
        AgentModel {
            model_id: "gemini-4-neon".into(),
            wire_model: None,
            display_name: Some("Gemini 4 Neon".into()),
            is_default: Some(true),
            default_reasoning_effort: Some("low".into()),
            supported_reasoning_efforts: vec!["low".into(), "high".into()],
            supports_reasoning_effort: Some(true),
            cost_tier: None,
        },
        AgentModel {
            model_id: "gemini-4-carbon".into(),
            wire_model: None,
            display_name: Some("Gemini 4 Carbon".into()),
            is_default: Some(false),
            default_reasoning_effort: Some("medium".into()),
            supported_reasoning_efforts: vec!["low".into(), "medium".into()],
            supports_reasoning_effort: Some(true),
            cost_tier: None,
        },
    ];
    let incoming = vec![
        AgentModel {
            model_id: "gemini-4-neon".into(),
            wire_model: None,
            display_name: Some("Gemini 4 Neon".into()),
            is_default: Some(false),
            default_reasoning_effort: Some("high".into()),
            supported_reasoning_efforts: Vec::new(),
            supports_reasoning_effort: None,
            cost_tier: None,
        },
        AgentModel {
            model_id: "gemini-4-carbon".into(),
            wire_model: None,
            display_name: Some("Gemini 4 Carbon".into()),
            is_default: Some(true),
            default_reasoning_effort: None,
            supported_reasoning_efforts: Vec::new(),
            supports_reasoning_effort: None,
            cost_tier: None,
        },
    ];

    let merged = merge_models_preserving_efforts(&previous, incoming);
    assert_eq!(merged[0].supported_reasoning_efforts, vec!["low", "high"]);
    assert_eq!(merged[0].default_reasoning_effort.as_deref(), Some("high"));
    assert_eq!(merged[0].supports_reasoning_effort, Some(true));
    assert_eq!(merged[1].supported_reasoning_efforts, vec!["low", "medium"]);
    assert_eq!(
        merged[1].default_reasoning_effort.as_deref(),
        Some("medium")
    );
    assert_eq!(merged[1].supports_reasoning_effort, Some(true));
}
