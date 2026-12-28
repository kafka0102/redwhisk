//! Antigravity 启动期 `Unknown model ID` 空目录重启与 >10s 兜底退避回归测试。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use super::{
    boot_antigravity_session_with_sleep, STARTUP_MODEL_RESPAWN_DELAYS_MS,
    UNKNOWN_MODEL_FALLBACK_DELAYS_MS,
};
use crate::agent::antigravity_streaming::session::AntigravitySessionHandle;
use crate::agent::antigravity_streaming::session_test_support::{
    assert_process_gone, base_config, write_script,
};
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session_stream::AgentStreamEvent;

const FAKE_STARTUP_ACP_PY: &str = r#"#!/usr/bin/env python3
import json, os, sys

state_dir = __STATE_DIR__
mode = __MODE__
count_file = os.path.join(state_dir, "count.txt")
try:
    idx = int(open(count_file).read().strip()) + 1
except Exception:
    idx = 1
with open(count_file, "w") as f:
    f.write(str(idx))
with open(os.path.join(state_dir, f"pid-{idx}.txt"), "w") as f:
    f.write(str(os.getpid()))
log_path = os.path.join(state_dir, f"rpc-{idx}.jsonl")
set_cfg_calls = 0

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

def emit_commands(sid, name):
    send({
        "jsonrpc": "2.0",
        "method": "session/update",
        "params": {
            "sessionId": sid,
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [{"name": name, "description": name}],
            },
        },
    })

def catalog_result(sid, populated):
    if not populated:
        return {
            "sessionId": sid,
            "modes": {"currentModeId": "default", "availableModes": [{"id": "default", "name": "Default"}]},
            "configOptions": [{"id": "mode", "currentValue": "default", "options": [{"value": "default", "name": "Default"}]}],
        }
    return {
        "sessionId": sid,
        "modes": {"currentModeId": "default", "availableModes": [{"id": "default", "name": "Default"}]},
        "configOptions": [
            {"id": "model", "currentValue": "gemini-4-neon", "options": [{"value": "gemini-4-neon", "name": "Gemini 4 Neon"}, {"value": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)"}]},
            {"id": "mode", "currentValue": "default", "options": [{"value": "default", "name": "Default"}]},
        ],
    }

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
        if mode == "respawn_reuse":
            emit_commands("ag-ephem-1", "poisoned-cmd")
            send({"jsonrpc": "2.0", "id": mid, "result": catalog_result("ag-ephem-1", False)})
        elif mode == "reuse_fallback_new":
            sid = "ag-ephem-1" if idx == 1 else "ag-fresh-2"
            send({"jsonrpc": "2.0", "id": mid, "result": catalog_result(sid, idx > 1)})
        elif mode == "non_empty_unknown":
            send({"jsonrpc": "2.0", "id": mid, "result": catalog_result("ag-populated-1", True)})
        else:
            send({"jsonrpc": "2.0", "id": mid, "result": catalog_result(f"ag-new-{idx}", False)})
    elif method == "session/load":
        sid = params.get("sessionId")
        if mode == "respawn_reuse" and idx == 2 and sid == "ag-ephem-1":
            emit_commands(sid, "healthy-cmd")
            send({"jsonrpc": "2.0", "id": mid, "result": catalog_result(sid, True)})
        elif mode == "resume_ok" and sid == "ag-orig-9":
            send({"jsonrpc": "2.0", "id": mid, "result": catalog_result(sid, idx > 1)})
        elif mode == "resume_reload_fail" and idx == 1 and sid == "ag-orig-9":
            send({"jsonrpc": "2.0", "id": mid, "result": catalog_result(sid, False)})
        elif mode in ("fallback_final_ok", "exhausted"):
            send({"jsonrpc": "2.0", "id": mid, "result": catalog_result(sid, False)})
        else:
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": "session load rejected"}})
    elif method == "session/resume":
        send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": "session resume rejected"}})
    elif method == "session/set_config_option":
        set_cfg_calls += 1
        val = params.get("value")
        if mode in ("respawn_reuse", "reuse_fallback_new", "resume_ok", "resume_reload_fail") and idx == 1:
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"Unknown model ID: {val}"}})
        elif mode == "fallback_final_ok":
            if idx < 3 or set_cfg_calls < 3:
                send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"Unknown model ID: {val}"}})
            else:
                send({"jsonrpc": "2.0", "id": mid, "result": {"configOptions": catalog_result("ag-new-1", True)["configOptions"]}})
        elif mode in ("non_empty_unknown", "exhausted"):
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"Unknown model ID: {val}"}})
        elif mode == "non_unknown_error":
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": "permission denied"}})
        else:
            send({"jsonrpc": "2.0", "id": mid, "result": {}})
"#;

fn write_fake_startup_acp(dir: &Path, name: &str, state_dir: &Path, mode: &str) -> PathBuf {
    fs::create_dir_all(state_dir).expect("state dir");
    let source = FAKE_STARTUP_ACP_PY
        .replace(
            "__STATE_DIR__",
            &serde_json::to_string(&state_dir.to_string_lossy().into_owned()).expect("state json"),
        )
        .replace("__MODE__", &serde_json::to_string(mode).expect("mode json"));
    write_script(dir, name, &source)
}

fn spawn_count(state_dir: &Path) -> usize {
    fs::read_to_string(state_dir.join("count.txt"))
        .expect("count")
        .trim()
        .parse()
        .expect("usize")
}

fn read_rpc_lines(state_dir: &Path, idx: usize) -> Vec<serde_json::Value> {
    let path = state_dir.join(format!("rpc-{idx}.jsonl"));
    fs::read_to_string(path)
        .expect("rpc log")
        .lines()
        .map(|line| serde_json::from_str(line).expect("json"))
        .collect()
}

fn method_count(lines: &[serde_json::Value], method: &str) -> usize {
    lines
        .iter()
        .filter(|entry| entry.get("method").and_then(serde_json::Value::as_str) == Some(method))
        .count()
}

#[test]
fn startup_recovery_default_delays_exceed_ten_second_negative_cache_ttl() {
    assert_eq!(STARTUP_MODEL_RESPAWN_DELAYS_MS, [500, 1500]);
    let fallback_total_ms: u64 = UNKNOWN_MODEL_FALLBACK_DELAYS_MS.iter().sum();
    assert!(
        fallback_total_ms > 10_000,
        "fallback retry window must exceed 10s negative cache ttl, got {fallback_total_ms}ms"
    );
}

#[test]
fn respawns_clean_process_and_reuses_created_session_id_on_empty_catalog_unknown_model() {
    let temp = tempfile::tempdir().expect("temp");
    let state_dir = temp.path().join("state");
    let binary =
        write_fake_startup_acp(temp.path(), "fake-startup.py", &state_dir, "respawn_reuse");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.model = Some("gemini-pro-orchestrator-neon".to_string());
    cfg.startup_model_respawn_delays_ms = Some(vec![0, 0]);
    cfg.startup_model_fallback_delays_ms = Some(vec![0, 0]);

    let handle = AntigravitySessionHandle::start(cfg).expect("respawn should recover");

    assert_eq!(handle.thread_id().as_deref(), Some("ag-ephem-1"));
    assert_process_gone(&state_dir.join("pid-1.txt"));
    assert_eq!(spawn_count(&state_dir), 2);

    let rpc1 = read_rpc_lines(&state_dir, 1);
    let rpc2 = read_rpc_lines(&state_dir, 2);
    assert_eq!(method_count(&rpc1, "session/new"), 1);
    assert_eq!(method_count(&rpc1, "session/set_config_option"), 1);
    assert_eq!(method_count(&rpc2, "session/new"), 0);
    assert_eq!(method_count(&rpc2, "session/load"), 1);
    assert!(rpc2.iter().any(|entry| {
        entry.get("method").and_then(serde_json::Value::as_str) == Some("session/load")
            && entry["params"]["sessionId"] == "ag-ephem-1"
    }));
    assert_eq!(method_count(&rpc2, "session/set_config_option"), 1);

    let commands: Vec<String> = handle
        .available_slash_commands()
        .into_iter()
        .map(|cmd| cmd.name)
        .collect();
    assert_eq!(commands, vec!["healthy-cmd".to_string()]);
    assert!(!AgentSessionHandle::list_models(&handle)
        .expect("list_models")
        .is_empty());
    let events = event_log.lock().expect("events");
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ModelChanged { model_id } if model_id == "gemini-pro-orchestrator-neon"
    )));

    handle.shutdown();
}

#[test]
fn falls_back_to_session_new_when_reused_session_load_and_resume_fail() {
    let temp = tempfile::tempdir().expect("temp");
    let state_dir = temp.path().join("state");
    let binary = write_fake_startup_acp(
        temp.path(),
        "fake-fallback-new.py",
        &state_dir,
        "reuse_fallback_new",
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.model = Some("gemini-pro-orchestrator-neon".to_string());
    cfg.startup_model_respawn_delays_ms = Some(vec![0]);
    cfg.startup_model_fallback_delays_ms = Some(vec![0]);

    let handle = AntigravitySessionHandle::start(cfg).expect("fallback to session/new");
    assert_eq!(handle.thread_id().as_deref(), Some("ag-fresh-2"));
    assert_eq!(spawn_count(&state_dir), 2);

    let rpc2 = read_rpc_lines(&state_dir, 2);
    assert_eq!(method_count(&rpc2, "session/load"), 1);
    assert_eq!(method_count(&rpc2, "session/resume"), 1);
    assert_eq!(method_count(&rpc2, "session/new"), 1);
    let events = event_log.lock().expect("events");
    assert!(!events
        .iter()
        .any(|event| matches!(event, AgentStreamEvent::TurnFailed { .. })));

    handle.shutdown();
}

#[test]
fn respawn_on_explicit_resume_keeps_original_session_id_and_emits_turn_failed_if_reload_fails() {
    let temp = tempfile::tempdir().expect("temp");
    let ok_state = temp.path().join("ok");
    let ok_bin = write_fake_startup_acp(temp.path(), "fake-resume-ok.py", &ok_state, "resume_ok");
    let ok_events = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut ok_cfg = base_config(&ok_bin, temp.path(), Arc::clone(&ok_events));
    ok_cfg.resume_session_id = Some("ag-orig-9".to_string());
    ok_cfg.model = Some("gemini-pro-orchestrator-neon".to_string());
    ok_cfg.startup_model_respawn_delays_ms = Some(vec![0]);
    ok_cfg.startup_model_fallback_delays_ms = Some(vec![0]);

    let handle = AntigravitySessionHandle::start(ok_cfg).expect("resume respawn ok");
    assert_eq!(handle.thread_id().as_deref(), Some("ag-orig-9"));
    assert_eq!(spawn_count(&ok_state), 2);
    assert_eq!(
        method_count(&read_rpc_lines(&ok_state, 2), "session/new"),
        0
    );
    handle.shutdown();

    let fail_state = temp.path().join("fail");
    let fail_bin = write_fake_startup_acp(
        temp.path(),
        "fake-resume-fail.py",
        &fail_state,
        "resume_reload_fail",
    );
    let fail_events = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut fail_cfg = base_config(&fail_bin, temp.path(), Arc::clone(&fail_events));
    fail_cfg.resume_session_id = Some("ag-orig-9".to_string());
    fail_cfg.model = Some("gemini-pro-orchestrator-neon".to_string());
    fail_cfg.startup_model_respawn_delays_ms = Some(vec![0]);
    fail_cfg.startup_model_fallback_delays_ms = Some(vec![0]);

    let err = AntigravitySessionHandle::start(fail_cfg)
        .err()
        .expect("resume reload failure must error");
    assert!(err.to_string().contains("session resume rejected"));
    assert_eq!(spawn_count(&fail_state), 2);
    assert_eq!(
        method_count(&read_rpc_lines(&fail_state, 2), "session/new"),
        0
    );
    let emitted = fail_events.lock().expect("events");
    let turn_failed_count = emitted
        .iter()
        .filter(|event| matches!(event, AgentStreamEvent::TurnFailed { .. }))
        .count();
    assert_eq!(turn_failed_count, 1);
}

#[test]
fn falls_back_to_in_process_retry_on_final_process_when_all_respawns_still_have_empty_catalog() {
    let temp = tempfile::tempdir().expect("temp");
    let state_dir = temp.path().join("state");
    let binary = write_fake_startup_acp(
        temp.path(),
        "fake-fallback-final.py",
        &state_dir,
        "fallback_final_ok",
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.model = Some("gemini-pro-orchestrator-neon".to_string());
    cfg.startup_model_respawn_delays_ms = Some(vec![7, 13]);
    cfg.startup_model_fallback_delays_ms = Some(vec![0, 0, 0]);

    let mut sleeps = Vec::new();
    let booted = boot_antigravity_session_with_sleep(&cfg, |d| sleeps.push(d.as_millis()))
        .expect("final process fallback should recover");
    booted.transport.shutdown();

    assert_eq!(sleeps, vec![7, 13]);
    assert_eq!(spawn_count(&state_dir), 3);
    assert_eq!(
        method_count(&read_rpc_lines(&state_dir, 1), "session/set_config_option"),
        1
    );
    assert_eq!(
        method_count(&read_rpc_lines(&state_dir, 2), "session/set_config_option"),
        1
    );
    assert_eq!(
        method_count(&read_rpc_lines(&state_dir, 3), "session/set_config_option"),
        3
    );
    assert!(!booted.opened.catalog.models.is_empty());
}

#[test]
fn fails_fast_without_respawn_or_in_process_retry_when_catalog_is_non_empty() {
    let temp = tempfile::tempdir().expect("temp");
    for (label, respawn_delays) in [("with-respawn", vec![0]), ("final-only", vec![])] {
        let state_dir = temp.path().join(label);
        let binary = write_fake_startup_acp(
            temp.path(),
            &format!("fake-{label}.py"),
            &state_dir,
            "non_empty_unknown",
        );
        let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
        let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
        cfg.model = Some("bad-model".to_string());
        cfg.startup_model_respawn_delays_ms = Some(respawn_delays);
        cfg.startup_model_fallback_delays_ms = Some(vec![0, 0]);

        let err = AntigravitySessionHandle::start(cfg)
            .err()
            .expect("populated catalog unknown model must fail fast");
        assert!(err.to_string().contains("Unknown model ID: bad-model"));
        assert_eq!(spawn_count(&state_dir), 1, "{label}");
        assert_eq!(
            method_count(&read_rpc_lines(&state_dir, 1), "session/set_config_option"),
            1,
            "{label}"
        );
    }
}

#[test]
fn fails_fast_without_respawn_on_non_unknown_model_error_even_with_empty_catalog() {
    let temp = tempfile::tempdir().expect("temp");
    let state_dir = temp.path().join("state");
    let binary = write_fake_startup_acp(
        temp.path(),
        "fake-non-unknown.py",
        &state_dir,
        "non_unknown_error",
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.model = Some("gemini-pro-orchestrator-neon".to_string());
    cfg.startup_model_respawn_delays_ms = Some(vec![0, 0]);
    cfg.startup_model_fallback_delays_ms = Some(vec![0, 0]);

    let err = AntigravitySessionHandle::start(cfg)
        .err()
        .expect("non-unknown error must fail fast");
    assert!(err.to_string().contains("permission denied"));
    assert_eq!(spawn_count(&state_dir), 1);
    assert_eq!(
        method_count(&read_rpc_lines(&state_dir, 1), "session/set_config_option"),
        1
    );
}

#[test]
fn returns_unknown_model_error_and_stops_child_when_respawns_and_fallback_exhausted() {
    let temp = tempfile::tempdir().expect("temp");
    let state_dir = temp.path().join("state");
    let binary = write_fake_startup_acp(temp.path(), "fake-exhausted.py", &state_dir, "exhausted");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.model = Some("gemini-pro-orchestrator-neon".to_string());
    cfg.startup_model_respawn_delays_ms = Some(vec![0]);
    cfg.startup_model_fallback_delays_ms = Some(vec![0, 0]);

    let err = AntigravitySessionHandle::start(cfg)
        .err()
        .expect("exhausted startup recovery must return error");
    assert!(err.to_string().contains("Unknown model ID"));
    assert_eq!(spawn_count(&state_dir), 2);
    assert_eq!(
        method_count(&read_rpc_lines(&state_dir, 1), "session/set_config_option"),
        1
    );
    assert_eq!(
        method_count(&read_rpc_lines(&state_dir, 2), "session/set_config_option"),
        3
    );
    assert_process_gone(&state_dir.join("pid-2.txt"));
}
