//! `AntigravityStreamingTransport` 帧分发单测与假脚本 stdio 集成测试。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::dispatch::build_server_request_response;
use super::*;

fn state_with(request_handler: Option<ServerRequestHandler>) -> TransportState {
    TransportState {
        pending: Mutex::new(HashMap::new()),
        notification_handler: Mutex::new(None),
        request_handler: Mutex::new(request_handler),
        exit_state: Mutex::new(ExitState::default()),
        stderr_buffer: Mutex::new(String::new()),
        closed: Mutex::new(None),
        next_id: AtomicI64::new(1),
        stdin: Mutex::new(None),
    }
}

fn write_fake_acp_script(dir: &Path, name: &str, body: &str) -> PathBuf {
    let path = dir.join(name);
    fs::write(&path, body).expect("write fake acp script");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(&path).expect("meta").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).expect("chmod");
    }
    path
}

#[test]
fn dispatch_handles_responses_errors_and_notifications() {
    let state = state_with(None);
    let (tx_ok, rx_ok) = mpsc::channel();
    let (tx_err, rx_err) = mpsc::channel();
    {
        let mut pending = state.pending.lock().expect("pending");
        pending.insert(
            1,
            PendingRequest {
                sender: Some(tx_ok),
            },
        );
        pending.insert(
            2,
            PendingRequest {
                sender: Some(tx_err),
            },
        );
    }

    dispatch_message(
        &state,
        json!({ "jsonrpc": "2.0", "id": 1, "result": { "sessionId": "agy-1" } }),
    );
    assert_eq!(
        rx_ok.recv().expect("recv").expect("ok")["sessionId"],
        "agy-1"
    );

    dispatch_message(
        &state,
        json!({ "jsonrpc": "2.0", "id": 2, "error": { "code": -32000, "message": "boom" } }),
    );
    let err = rx_err.recv().expect("recv").expect_err("server error");
    assert!(matches!(err, AntigravityStreamingError::ServerError { message } if message == "boom"));

    let seen = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
    let sink = Arc::clone(&seen);
    *state.notification_handler.lock().expect("handler") = Some(Arc::new(move |method, params| {
        sink.lock()
            .expect("sink")
            .push((method.to_string(), params.clone()));
    }));
    dispatch_message(
        &state,
        json!({ "jsonrpc": "2.0", "method": "session/update", "params": { "sessionId": "agy-1" } }),
    );
    let guard = seen.lock().expect("seen");
    assert_eq!(guard.len(), 1);
    assert_eq!(guard[0].0, "session/update");
    assert_eq!(guard[0].1["sessionId"], "agy-1");
}

#[test]
fn server_request_response_uses_32601_for_unhandled_or_missing_method() {
    let missing_handler =
        build_server_request_response(json!("req-1"), "unknown/method", &Value::Null, None);
    assert_eq!(missing_handler["id"], json!("req-1"));
    assert_eq!(missing_handler["error"]["code"], json!(-32601));

    let unsupported: ServerRequestHandler = Arc::new(|_, method, _| {
        Err(AntigravityStreamingError::MethodNotFound(format!(
            "unsupported method: {method}"
        )))
    });
    let unsupported_resp = build_server_request_response(
        json!(42),
        "fs/read_text_file",
        &Value::Null,
        Some(unsupported),
    );
    assert_eq!(unsupported_resp["id"], json!(42));
    assert_eq!(unsupported_resp["error"]["code"], json!(-32601));

    let internal: ServerRequestHandler =
        Arc::new(|_, _, _| Err(AntigravityStreamingError::Protocol("bad payload".into())));
    let internal_resp = build_server_request_response(
        json!(9),
        "session/request_permission",
        &Value::Null,
        Some(internal),
    );
    assert_eq!(internal_resp["id"], json!(9));
    assert_eq!(internal_resp["error"]["code"], json!(-32603));
}

#[test]
fn transport_handles_request_notify_reverse_request_and_unhandled_32601_over_stdio() {
    let temp = tempfile::tempdir().expect("tempdir");
    let log_path = temp.path().join("traffic.log");
    let script_body = format!(
        r#"#!/usr/bin/env python3
import json, sys

log_path = {log:?}

def record(item):
    with open(log_path, "a", encoding="utf-8") as f:
        f.write(json.dumps(item) + "\n")

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    record(msg)
    method = msg.get("method")
    req_id = msg.get("id")
    if method == "initialize":
        send({{"jsonrpc": "2.0", "method": "session/update", "params": {{"update": {{"sessionUpdate": "ready"}}}}}})
        send({{"jsonrpc": "2.0", "id": req_id, "result": {{"protocolVersion": 1}}}})
    elif method == "trigger/reverse":
        send({{"jsonrpc": "2.0", "id": "perm-7", "method": "session/request_permission", "params": {{"tool": "shell"}}}})
        reply = json.loads(sys.stdin.readline())
        record(reply)
        send({{"jsonrpc": "2.0", "id": req_id, "result": {{"echoReply": reply}}}})
    elif method == "trigger/unsupported":
        send({{"jsonrpc": "2.0", "id": 99, "method": "custom/unsupported", "params": {{}}}})
        reply = json.loads(sys.stdin.readline())
        record(reply)
        send({{"jsonrpc": "2.0", "id": req_id, "result": {{"echoReply": reply}}}})
"#,
        log = log_path.to_string_lossy()
    );
    let script = write_fake_acp_script(temp.path(), "fake-agy.py", &script_body);

    let transport = AntigravityStreamingTransport::spawn(
        &script.to_string_lossy(),
        &["acp".to_string()],
        Some(&temp.path().to_string_lossy()),
    )
    .expect("spawn fake acp");

    let notifications = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
    let notif_sink = Arc::clone(&notifications);
    transport.set_notification_handler(Arc::new(move |method, params| {
        notif_sink
            .lock()
            .expect("notif")
            .push((method.to_string(), params.clone()));
    }));

    let init = transport
        .request_with_timeout("initialize", json!({ "protocolVersion": 1 }), 15_000)
        .expect("initialize");
    assert_eq!(init["protocolVersion"], json!(1));
    assert_eq!(notifications.lock().expect("notif").len(), 1);

    // 未注册 request_handler 时，反向请求必须回写 -32601 而非静默丢弃。
    let unhandled = transport
        .request_with_timeout("trigger/unsupported", json!({}), 15_000)
        .expect("unhandled reverse request must still receive reply");
    assert_eq!(unhandled["echoReply"]["id"], json!(99));
    assert_eq!(unhandled["echoReply"]["error"]["code"], json!(-32601));

    // 注册 handler：支持的方法回同 id result，未支持的方法回 -32601。
    transport.set_request_handler(Arc::new(|_id, method, params| {
        if method == "session/request_permission" {
            Ok(json!({ "approved": true, "tool": params["tool"] }))
        } else {
            Err(AntigravityStreamingError::MethodNotFound(format!(
                "Method not found: {method}"
            )))
        }
    }));

    let reverse = transport
        .request_with_timeout("trigger/reverse", json!({}), 15_000)
        .expect("reverse request");
    assert_eq!(reverse["echoReply"]["id"], json!("perm-7"));
    assert_eq!(reverse["echoReply"]["result"]["approved"], json!(true));
    assert_eq!(reverse["echoReply"]["result"]["tool"], json!("shell"));

    let rejected = transport
        .request_with_timeout("trigger/unsupported", json!({}), 15_000)
        .expect("method not found reply");
    assert_eq!(rejected["echoReply"]["id"], json!(99));
    assert_eq!(rejected["echoReply"]["error"]["code"], json!(-32601));

    transport
        .notify("session/cancel", json!({ "sessionId": "agy-1" }))
        .expect("notify");

    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let log = fs::read_to_string(&log_path).unwrap_or_default();
        if log.contains("\"session/cancel\"") {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "notify not observed in log: {log}"
        );
        thread::sleep(Duration::from_millis(20));
    }

    transport.shutdown();
    assert!(transport.is_closed());
}

#[test]
fn unexpected_child_exit_wakes_pending_request_and_fires_exit_handler() {
    let temp = tempfile::tempdir().expect("tempdir");
    let script_body = r#"#!/usr/bin/env python3
import json, sys

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    if msg.get("method") == "ping":
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": {"ok": True}}) + "\n")
        sys.stdout.flush()
    else:
        sys.stderr.write("fatal crash in fake agy\n")
        sys.stderr.flush()
        sys.exit(2)
"#;
    let script = write_fake_acp_script(temp.path(), "crash-agy.py", script_body);

    let transport =
        AntigravityStreamingTransport::spawn(&script.to_string_lossy(), &["acp".to_string()], None)
            .expect("spawn crash script");

    // 先完成一次握手，排除冷启动耗时，再精确验证挂起请求的即时唤醒。
    let ping = transport
        .request_with_timeout("ping", json!({}), 10_000)
        .expect("ping");
    assert_eq!(ping["ok"], json!(true));

    let (exit_tx, exit_rx) = mpsc::channel::<String>();
    transport.set_exit_handler(Arc::new(move |reason| {
        let _ = exit_tx.send(reason);
    }));

    let start = Instant::now();
    let error = transport
        .request_with_timeout("session/prompt", json!({ "sessionId": "s-1" }), 30_000)
        .expect_err("pending request must fail on exit");
    assert!(
        matches!(error, AntigravityStreamingError::Closed(_)),
        "expected Closed, got {error:?}"
    );
    assert!(
        start.elapsed() < Duration::from_secs(5),
        "must wake up immediately instead of timing out"
    );

    let exit_reason = exit_rx
        .recv_timeout(Duration::from_secs(2))
        .expect("exit handler must fire");
    assert_eq!(exit_reason, "stdout EOF");

    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        if transport.stderr_tail().contains("fatal crash in fake agy") {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "stderr tail missing: {}",
            transport.stderr_tail()
        );
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn spawn_rejects_empty_or_missing_binary() {
    let empty = AntigravityStreamingTransport::spawn("   ", &["acp".into()], None)
        .err()
        .expect("empty program must fail");
    assert!(matches!(empty, AntigravityStreamingError::SpawnFailed(_)));

    let missing = AntigravityStreamingTransport::spawn(
        "/nonexistent/path/definitely-no-agy-binary",
        &["acp".into()],
        None,
    )
    .err()
    .expect("missing binary must fail");
    assert!(matches!(
        missing,
        AntigravityStreamingError::BinaryNotFound(_)
    ));
}

#[test]
fn start_request_allows_concurrent_prompts_and_cleans_up_pending_on_write_failure() {
    let temp = tempfile::tempdir().expect("tempdir");
    let script_body = r#"#!/usr/bin/env python3
import json, sys, threading, time

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    req_id = msg.get("id")
    method = msg.get("method")
    if method == "slow":
        def delayed(rid):
            time.sleep(0.15)
            send({"jsonrpc": "2.0", "id": rid, "result": {"which": "slow"}})
        threading.Thread(target=delayed, args=(req_id,), daemon=True).start()
    elif method == "fast":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"which": "fast"}})
"#;
    let script = write_fake_acp_script(temp.path(), "concurrent-agy.py", script_body);
    let transport =
        AntigravityStreamingTransport::spawn(&script.to_string_lossy(), &["acp".into()], None)
            .expect("spawn");

    let pending_slow = transport
        .start_request("slow", json!({}))
        .expect("start slow");
    let pending_fast = transport
        .start_request("fast", json!({}))
        .expect("start fast concurrently");

    let fast_res = pending_fast.wait_timeout(5_000).expect("fast result");
    assert_eq!(fast_res["which"], json!("fast"));
    let slow_res = pending_slow.wait().expect("slow result");
    assert_eq!(slow_res["which"], json!("slow"));

    // 写入失败（stdin 置空）时 start_request 必须同步报错且不残留 pending 条目。
    {
        let mut stdin_guard = transport.state.stdin.lock().expect("stdin");
        stdin_guard.take();
    }
    let write_err = transport
        .start_request("fast", json!({}))
        .err()
        .expect("write failure must error synchronously");
    assert!(matches!(write_err, AntigravityStreamingError::Closed(_)));
    assert!(transport.state.pending.lock().expect("pending").is_empty());

    transport.shutdown();
    let closed_err = transport
        .start_request("fast", json!({}))
        .err()
        .expect("closed transport must error");
    assert!(matches!(closed_err, AntigravityStreamingError::Closed(_)));
}
