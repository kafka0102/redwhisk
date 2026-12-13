//! Antigravity 续接测试：优先 `session/load`，失败回退 `session/resume`，均失败发 `TurnFailed` 并关闭进程。

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::session::AntigravitySessionHandle;
use super::session_test_support::{
    assert_process_gone, base_config, timeline_texts, turn_completed_count, wait_until,
    write_script,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, DefaultAgentSessionProviderFactory,
    ThreadIdBackfill,
};
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::AgentStreamEvent;

const SAVED_SESSION_ID: &str = "ag-saved-uuid-1";

fn resume_script(load_ok: bool, resume_ok: bool) -> String {
    let load_body = if load_ok {
        format!(
            r#"printf '{{"jsonrpc":"2.0","id":%s,"result":{{"sessionId":"{SAVED_SESSION_ID}"}}}}\n' "$id""#
        )
    } else {
        r#"printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32001,"message":"load failed"}}\n' "$id""#
            .to_string()
    };
    let resume_body = if resume_ok {
        format!(
            r#"printf '{{"jsonrpc":"2.0","id":%s,"result":{{"sessionId":"{SAVED_SESSION_ID}"}}}}\n' "$id""#
        )
    } else {
        r#"printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32002,"message":"resume rejected"}}\n' "$id""#
            .to_string()
    };
    format!(
        r#"#!/usr/bin/env bash
log="__LOG__"
printf '%s\n' "$$" > "$log.pid"
printf 'ARGV:%s\n' "$*" >> "$log"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"protocolVersion":1}}}}\n' "$id"
      ;;
    session/load)
      {load_body}
      ;;
    session/resume)
      {resume_body}
      ;;
    session/new)
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"sessionId":"ag-new-1"}}}}\n' "$id"
      ;;
    session/prompt)
      printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"update":{{"sessionUpdate":"agent_message_chunk","messageId":"msg-r","content":{{"type":"text","text":"resumed reply"}}}}}}}}'
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"stopReason":"end_turn"}}}}\n' "$id"
      ;;
  esac
done
"#
    )
}

#[test]
fn resume_prefers_session_load_and_emits_thread_started() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("load.log");
    let binary = write_script(
        temp.path(),
        "fake-load.sh",
        &resume_script(true, false).replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.resume_session_id = Some(SAVED_SESSION_ID.to_string());

    let handle = AntigravitySessionHandle::start(cfg).expect("resume via session/load");
    assert_eq!(handle.thread_id().as_deref(), Some(SAVED_SESSION_ID));

    handle.send_message("continue".into()).expect("prompt");
    let events = wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ThreadStarted { thread_id } if thread_id == SAVED_SESSION_ID
    )));
    assert_eq!(
        timeline_texts(&events, "assistant"),
        vec!["resumed reply".to_string()]
    );

    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(traffic.contains("\"method\":\"session/load\""));
    assert!(!traffic.contains("\"method\":\"session/resume\""));
    assert!(!traffic.contains("\"method\":\"session/new\""));
    handle.shutdown();
}

#[test]
fn resume_falls_back_to_session_resume_when_session_load_fails() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("fallback.log");
    let binary = write_script(
        temp.path(),
        "fake-fallback.sh",
        &resume_script(false, true).replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.resume_session_id = Some(SAVED_SESSION_ID.to_string());

    let handle = AntigravitySessionHandle::start(cfg).expect("fallback to session/resume");
    assert_eq!(handle.thread_id().as_deref(), Some(SAVED_SESSION_ID));

    let traffic = fs::read_to_string(&log_path).expect("log");
    let load_pos = traffic
        .find("\"method\":\"session/load\"")
        .expect("session/load first");
    let resume_pos = traffic
        .find("\"method\":\"session/resume\"")
        .expect("session/resume fallback");
    assert!(load_pos < resume_pos);
    assert!(!traffic.contains("\"method\":\"session/new\""));
    handle.shutdown();
}

#[test]
fn failed_load_and_resume_emit_turn_failed_and_shutdown_transport() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("reject.log");
    let binary = write_script(
        temp.path(),
        "fake-reject.sh",
        &resume_script(false, false).replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.resume_session_id = Some(SAVED_SESSION_ID.to_string());

    let error = AntigravitySessionHandle::start(cfg)
        .map(|handle| {
            handle.shutdown();
            panic!("resume failure must not return live handle");
        })
        .expect_err("both load and resume failed");

    assert!(error.to_string().contains("resume rejected"), "{error}");
    let events = event_log.lock().expect("events").clone();
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::TurnFailed {
            turn_id: None,
            error,
            ..
        } if error == "resume rejected"
    )));
    assert_process_gone(&PathBuf::from(format!("{}.pid", log_path.display())));
    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(traffic.contains("\"method\":\"session/load\""));
    assert!(traffic.contains("\"method\":\"session/resume\""));
    assert!(!traffic.contains("\"method\":\"session/new\""));
}

#[test]
fn factory_starts_new_and_resumed_antigravity_sessions() {
    let temp = tempfile::tempdir().expect("temp");
    let new_log = temp.path().join("factory-new.log");
    let new_bin = write_script(
        temp.path(),
        "fake-factory-new.sh",
        &resume_script(true, true).replace("__LOG__", &new_log.to_string_lossy()),
    );
    let started_new = DefaultAgentSessionProviderFactory
        .start(AgentSessionStartRequest {
            agent_type: AgentType::Antigravity,
            project_id: 1,
            session_id: 2,
            binary: new_bin.to_string_lossy().into_owned(),
            cwd: temp.path().to_string_lossy().into_owned(),
            mode_id: Some("full-access".into()),
            dangerous: true,
            model: None,
            effort: None,
            resume_thread_id: None,
            broadcaster: AgentEventBroadcaster::new(),
            config_home: Some(temp.path().to_path_buf()),
            spawn_overrides: ProviderSpawnOverrides::default(),
        })
        .expect("factory start new");
    assert_eq!(started_new.backfill, ThreadIdBackfill::DeferToStream);
    assert_eq!(started_new.thread_id.as_deref(), Some("ag-new-1"));
    started_new.handle.shutdown();

    let resume_log = temp.path().join("factory-resume.log");
    let resume_bin = write_script(
        temp.path(),
        "fake-factory-resume.sh",
        &resume_script(true, false).replace("__LOG__", &resume_log.to_string_lossy()),
    );
    let started_resume = DefaultAgentSessionProviderFactory
        .start(AgentSessionStartRequest {
            agent_type: AgentType::Antigravity,
            project_id: 1,
            session_id: 3,
            binary: resume_bin.to_string_lossy().into_owned(),
            cwd: temp.path().to_string_lossy().into_owned(),
            mode_id: None,
            dangerous: false,
            model: None,
            effort: None,
            resume_thread_id: Some(SAVED_SESSION_ID.to_string()),
            broadcaster: AgentEventBroadcaster::new(),
            config_home: Some(temp.path().to_path_buf()),
            spawn_overrides: ProviderSpawnOverrides::default(),
        })
        .expect("factory resume");
    assert_eq!(started_resume.backfill, ThreadIdBackfill::WhenPresent);
    assert_eq!(started_resume.thread_id.as_deref(), Some(SAVED_SESSION_ID));
    started_resume.handle.shutdown();
}
