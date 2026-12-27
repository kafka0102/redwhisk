//! `DeepSeekSessionHandle` 80ms 节流定时尾帧、`request_permission` 前置刷出与 `Broadcaster` 链路测试。

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::session::{DeepSeekSessionConfig, DeepSeekSessionHandle};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session::AgentPermissionDecision;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
};

fn assistant_texts(envs: &[AgentStreamEventEnvelope]) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for env in envs {
        match &env.event {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage { text, .. },
                ..
            } => {
                cur = text.to_string();
                out.push(cur.clone());
            }
            AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                kind: AgentTimelineDeltaKind::AssistantMessage,
                delta,
                ..
            }) => {
                cur.push_str(delta);
                out.push(cur.clone());
            }
            _ => {}
        }
    }
    out
}

fn reasoning_entries(envs: &[AgentStreamEventEnvelope]) -> Vec<(String, Option<u64>)> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for env in envs {
        match &env.event {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::Reasoning {
                        text, duration_ms, ..
                    },
                ..
            } => {
                cur = text.to_string();
                out.push((cur.clone(), *duration_ms));
            }
            AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                kind: AgentTimelineDeltaKind::Reasoning,
                delta,
                duration_ms,
                ..
            }) => {
                cur.push_str(delta);
                out.push((cur.clone(), *duration_ms));
            }
            _ => {}
        }
    }
    out
}

fn install_sink_and_log(
    broadcaster: &AgentEventBroadcaster,
    session_id: i64,
    log_path: &Path,
) -> Arc<Mutex<Vec<AgentStreamEventEnvelope>>> {
    let sink = Arc::new(Mutex::new(Vec::new()));
    let sink_cb = Arc::clone(&sink);
    let _ = broadcaster
        .throttle_timer
        .test_sink
        .set(Arc::new(move |env| {
            sink_cb.lock().expect("sink").push(env);
        }));
    broadcaster.register_session(session_id);
    broadcaster
        .persistence
        .lock()
        .expect("persistence")
        .get_mut(&session_id)
        .expect("session registered")
        .log_path = Some(log_path.to_string_lossy().into_owned());
    sink
}

fn assert_envelopes_valid(
    envs: &[AgentStreamEventEnvelope],
    session_id: i64,
    start_seq: u64,
) -> u64 {
    assert!(!envs.is_empty(), "test_sink 不应为空");
    let expected_epoch = envs[0].epoch.clone();
    assert!(expected_epoch.starts_with("epoch-"));
    let mut seq = start_seq;
    for env in envs {
        seq += 1;
        assert_eq!(env.session_id, session_id);
        assert_eq!(env.epoch, expected_epoch);
        assert_eq!(
            env.seq, seq,
            "seq 必须严格连续无丢帧: expected={seq}, got={}, event={:?}",
            env.seq, env.event
        );
    }
    assert!(
        envs.iter().any(|env| env.log_offset.is_some()),
        "穿过 broadcaster 落盘后应有 Timeline 事件带 log_offset: {envs:?}"
    );
    seq
}

fn write_fake_ds_throttle(dir: &Path) -> PathBuf {
    let script_path = dir.join("fake-ds-throttle.py");
    let script = r#"#!/usr/bin/env python3
import json, sys, threading, time
io_lock = threading.Lock()
def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()
def handle_prompt(msg_id, text):
    if text == "stall_tail":
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_thought_chunk", "messageId": "th-1", "content": {"type": "text", "text": "th-1"}}}})
        time.sleep(0.002)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_thought_chunk", "messageId": "th-1", "content": {"type": "text", "text": "+th-2"}}}})
        time.sleep(0.25)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-1", "content": {"type": "text", "text": "msg-1"}}}})
        time.sleep(0.002)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-1", "content": {"type": "text", "text": "+msg-2"}}}})
        time.sleep(0.25)
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    elif text == "perm_flush":
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-p", "content": {"type": "text", "text": "bp-1"}}}})
        time.sleep(0.002)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-p", "content": {"type": "text", "text": "+bp-2"}}}})
        send({"jsonrpc": "2.0", "id": 77, "method": "session/request_permission", "params": {"sessionId": "ds-th-1", "toolCall": {"toolCallId": "call-p", "title": "Read"}, "options": [{"optionId": "allow-once", "name": "Allow", "kind": "allow_once"}]}})
pending_prompt_id = None
for raw in sys.stdin:
    raw = raw.strip()
    if not raw: continue
    msg = json.loads(raw)
    if "method" not in msg:
        if pending_prompt_id is not None:
            send({"jsonrpc": "2.0", "id": pending_prompt_id, "result": {"stopReason": "end_turn"}})
            pending_prompt_id = None
        continue
    m, mid, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if m == "initialize": send({"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": 1}})
    elif m == "session/new": send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": "ds-th-1"}})
    elif m == "session/prompt":
        t = ((params.get("prompt") or [{}])[0]).get("text", "")
        if t == "perm_flush":
            pending_prompt_id = mid
        threading.Thread(target=handle_prompt, args=(mid, t), daemon=True).start()
"#;
    fs::write(&script_path, script).expect("write");
    let mut perms = fs::metadata(&script_path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&script_path, perms).expect("chmod");
    script_path
}

#[test]
fn fake_deepseek_session_flushes_tail_after_pause_and_before_permission() {
    let temp = tempfile::tempdir().expect("temp");
    let binary = write_fake_ds_throttle(temp.path());
    let disk_log_path = temp.path().join("ds-broadcaster.jsonl");
    let broadcaster = AgentEventBroadcaster::new();
    let sink = install_sink_and_log(&broadcaster, 93, &disk_log_path);
    let handle = DeepSeekSessionHandle::start(DeepSeekSessionConfig {
        project_id: 3,
        session_id: 93,
        binary: binary.to_string_lossy().into_owned(),
        cwd: temp.path().to_string_lossy().into_owned(),
        dangerous: false,
        mode_id: None,
        resume_session_id: None,
        broadcaster,
        spawn_overrides: ProviderSpawnOverrides::default(),
        event_log: Arc::new(Mutex::new(Vec::new())),
    })
    .expect("start deepseek");

    handle.send_message("stall_tail".into()).expect("send");
    let deadline_r1 = Instant::now() + Duration::from_secs(3);
    while !reasoning_entries(&sink.lock().expect("sink"))
        .iter()
        .any(|(t, _)| t == "th-1")
    {
        assert!(Instant::now() < deadline_r1);
        std::thread::sleep(Duration::from_millis(5));
    }
    std::thread::sleep(Duration::from_millis(25));
    assert!(
        !reasoning_entries(&sink.lock().expect("sink"))
            .iter()
            .any(|(t, _)| t == "th-1+th-2"),
        "80ms 窗口内思考尾帧不应提前发射到 test_sink"
    );

    let deadline_rt = Instant::now() + Duration::from_millis(220);
    loop {
        let cur = sink.lock().expect("sink").clone();
        if let Some((_, dur)) = reasoning_entries(&cur)
            .into_iter()
            .find(|(t, _)| t == "th-1+th-2")
        {
            assert!(dur.is_some_and(|d| d >= 1));
            assert!(assistant_texts(&cur).is_empty(), "应先由定时器刷出思考尾帧");
            break;
        }
        assert!(
            Instant::now() < deadline_rt,
            "停顿 >120ms 思考尾帧未到达 test_sink: {cur:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }

    let deadline_done = Instant::now() + Duration::from_secs(3);
    while !sink
        .lock()
        .expect("sink")
        .iter()
        .any(|e| matches!(e.event, AgentStreamEvent::TurnCompleted { .. }))
    {
        assert!(Instant::now() < deadline_done);
        std::thread::sleep(Duration::from_millis(10));
    }
    let settled_count = sink.lock().expect("sink").len();
    std::thread::sleep(Duration::from_millis(120));
    let first_turn_envs = sink.lock().expect("sink").clone();
    assert_eq!(
        first_turn_envs.len(),
        settled_count,
        "TurnCompleted 后不得出现延迟僵尸事件: {first_turn_envs:?}"
    );
    let seq_after_first = assert_envelopes_valid(&first_turn_envs, 93, 0);
    assert_eq!(
        reasoning_entries(&first_turn_envs)
            .iter()
            .map(|(t, _)| t.as_str())
            .collect::<Vec<_>>(),
        vec!["th-1", "th-1+th-2"],
        "穿过 ReasoningDurationTracker 后应无重复/僵尸 Reasoning 事件"
    );
    assert_eq!(
        assistant_texts(&first_turn_envs),
        vec!["msg-1", "msg-1+msg-2"],
        "消息首帧与聚合尾帧必须完整穿过双层节流器到达 test_sink"
    );

    sink.lock().expect("sink").clear();
    handle.send_message("perm_flush".into()).expect("send perm");
    let deadline_perm = Instant::now() + Duration::from_secs(3);
    loop {
        let cur = sink.lock().expect("sink").clone();
        if let Some(idx) = cur
            .iter()
            .position(|e| matches!(e.event, AgentStreamEvent::PermissionRequested { .. }))
        {
            assert!(
                assistant_texts(&cur[..idx])
                    .iter()
                    .any(|t| t == "bp-1+bp-2"),
                "PermissionRequested 前必须先刷出前序文本: {cur:?}"
            );
            break;
        }
        assert!(
            Instant::now() < deadline_perm,
            "等待 PermissionRequested 超时: {cur:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    AgentSessionHandle::respond_permission(&handle, "77", AgentPermissionDecision::Accept)
        .expect("accept perm");
    let deadline_perm_done = Instant::now() + Duration::from_secs(3);
    while !sink
        .lock()
        .expect("sink")
        .iter()
        .any(|e| matches!(e.event, AgentStreamEvent::TurnCompleted { .. }))
    {
        assert!(Instant::now() < deadline_perm_done);
        std::thread::sleep(Duration::from_millis(10));
    }
    let second_turn_envs = sink.lock().expect("sink").clone();
    let _ = assert_envelopes_valid(&second_turn_envs, 93, seq_after_first);
    handle.shutdown();

    let disk_content = fs::read_to_string(&disk_log_path).expect("read ds disk jsonl");
    assert!(disk_content.contains("th-1+th-2"));
    assert!(disk_content.contains("msg-1+msg-2"));
    assert!(disk_content.contains("bp-1+bp-2"));
}
