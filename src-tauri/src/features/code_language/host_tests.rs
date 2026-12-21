use super::*;
use crate::types::code_language::CodeLanguageDiagnostic;
use serde_json::json;
use std::fs;
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;
use tempfile::tempdir;

fn write_file(path: &Path, contents: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent");
    }
    fs::write(path, contents).expect("write file");
}

fn fake_lsp_script() -> &'static str {
    r#"
import json
import sys

def read_msg():
    headers = {}
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            return None
        if line in (b"\r\n", b"\n"):
            break
        key, value = line.decode("utf-8").split(":", 1)
        headers[key.strip().lower()] = value.strip()
    length = int(headers.get("content-length", "0"))
    body = sys.stdin.buffer.read(length)
    return json.loads(body)

def write_msg(payload):
    raw = json.dumps(payload).encode("utf-8")
    sys.stdout.buffer.write(f"Content-Length: {len(raw)}\r\n\r\n".encode("ascii") + raw)
    sys.stdout.buffer.flush()

while True:
    message = read_msg()
    if message is None:
        break
    method = message.get("method")
    if method == "initialize":
        write_msg({"jsonrpc": "2.0", "id": message["id"], "result": {"capabilities": {}}})
    elif method == "textDocument/didOpen":
        uri = message["params"]["textDocument"]["uri"]
        write_msg({
            "jsonrpc": "2.0",
            "method": "textDocument/publishDiagnostics",
            "params": {
                "uri": uri,
                "diagnostics": [{
                    "range": {
                        "start": {"line": 0, "character": 12},
                        "end": {"line": 0, "character": 15}
                    },
                    "severity": 1,
                    "message": "Cannot find name 'bar'."
                }]
            }
        })
    elif method == "shutdown":
        write_msg({"jsonrpc": "2.0", "id": message["id"], "result": None})
    elif method == "exit":
        break
"#
}

fn runtime_with_script(workspace: &Path, script: &str) -> LanguageRuntime {
    let script_path = workspace.join("fake_lsp.py");
    write_file(&script_path, script);
    write_file(&workspace.join("tsserver.js"), "fake-tsserver");
    LanguageRuntime {
        program: "python3".to_string(),
        args: vec![script_path.to_string_lossy().into_owned()],
        cwd: workspace.to_path_buf(),
        tsserver_path: workspace.join("tsserver.js"),
    }
}

#[test]
fn handshake_ready_after_initialize() {
    let temp_dir = tempdir().expect("temp dir");
    let workspace = temp_dir.path().join("repo");
    let runtime = runtime_with_script(&workspace, fake_lsp_script());
    let host = LanguageHost::spawn(&runtime).expect("spawn fake host");
    assert!(host.is_alive(), "拉起后宿主应仍在运行");
    host.stop();
    assert!(!host.is_alive(), "停止后宿主应退出");
}

#[test]
fn did_open_delivers_publish_diagnostics() {
    let temp_dir = tempdir().expect("temp dir");
    let workspace = temp_dir.path().join("repo");
    let runtime = runtime_with_script(&workspace, fake_lsp_script());
    let (sender, receiver) = mpsc::channel::<(String, Vec<CodeLanguageDiagnostic>)>();
    let host = LanguageHost::spawn_with_diagnostics(
        &runtime,
        Arc::new(move |uri, diagnostics| {
            let _ = sender.send((uri, diagnostics));
        }),
    )
    .expect("spawn fake host");

    let uri = file_uri(&workspace.join("src/file.ts"));
    host.write_message(&json!({
        "jsonrpc": "2.0",
        "method": "textDocument/didOpen",
        "params": {
            "textDocument": {
                "uri": uri,
                "languageId": "typescript",
                "version": 1,
                "text": "const foo = bar;\n"
            }
        }
    }))
    .expect("didOpen");

    let (received_uri, diagnostics) = receiver
        .recv_timeout(Duration::from_secs(5))
        .expect("diagnostics from fake host");
    assert_eq!(received_uri, uri);
    assert_eq!(diagnostics[0].message, "Cannot find name 'bar'.");
    host.stop();
}

#[test]
fn spawn_failed_when_process_cannot_start() {
    let temp_dir = tempdir().expect("temp dir");
    let workspace = temp_dir.path().join("repo");
    fs::create_dir_all(&workspace).expect("workspace");
    let runtime = LanguageRuntime {
        program: workspace
            .join("missing-binary")
            .to_string_lossy()
            .into_owned(),
        args: vec!["--stdio".to_string()],
        cwd: workspace,
        tsserver_path: temp_dir.path().join("tsserver.js"),
    };

    let error = LanguageHost::spawn(&runtime).expect_err("missing binary");
    assert_eq!(
        error,
        SpawnLanguageHostError::Unavailable(CodeLanguageUnavailableReason::SpawnFailed)
    );
}

#[test]
fn spawn_failed_when_handshake_is_rejected() {
    let temp_dir = tempdir().expect("temp dir");
    let workspace = temp_dir.path().join("repo");
    let runtime = runtime_with_script(
        &workspace,
        r#"
import json
import sys

def read_msg():
    headers = {}
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            return None
        if line in (b"\r\n", b"\n"):
            break
        key, value = line.decode("utf-8").split(":", 1)
        headers[key.strip().lower()] = value.strip()
    length = int(headers.get("content-length", "0"))
    body = sys.stdin.buffer.read(length)
    return json.loads(body)

def write_msg(payload):
    raw = json.dumps(payload).encode("utf-8")
    sys.stdout.buffer.write(f"Content-Length: {len(raw)}\r\n\r\n".encode("ascii") + raw)
    sys.stdout.buffer.flush()

message = read_msg()
write_msg({"jsonrpc": "2.0", "id": message["id"], "error": {"code": -32000, "message": "no"}})
"#
        .trim(),
    );

    let host = LanguageHost::spawn(&runtime).expect("process started");
    let error = host
        .write_message(&json!({
            "jsonrpc": "2.0",
            "method": "textDocument/didOpen",
            "params": {}
        }))
        .expect_err("handshake rejected");
    assert_eq!(error.kind(), std::io::ErrorKind::NotConnected);
    host.stop();
}

#[test]
fn spawn_returns_before_slow_initialize() {
    let temp_dir = tempdir().expect("temp dir");
    let workspace = temp_dir.path().join("repo");
    let runtime = runtime_with_script(
        &workspace,
        r#"
import json
import sys
import time

def read_msg():
    headers = {}
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            return None
        if line in (b"\r\n", b"\n"):
            break
        key, value = line.decode("utf-8").split(":", 1)
        headers[key.strip().lower()] = value.strip()
    length = int(headers.get("content-length", "0"))
    body = sys.stdin.buffer.read(length)
    return json.loads(body)

def write_msg(payload):
    raw = json.dumps(payload).encode("utf-8")
    sys.stdout.buffer.write(f"Content-Length: {len(raw)}\r\n\r\n".encode("ascii") + raw)
    sys.stdout.buffer.flush()

while True:
    message = read_msg()
    if message is None:
        break
    method = message.get("method")
    if method == "initialize":
        time.sleep(2)
        write_msg({"jsonrpc": "2.0", "id": message["id"], "result": {"capabilities": {}}})
    elif method == "shutdown":
        write_msg({"jsonrpc": "2.0", "id": message["id"], "result": None})
    elif method == "exit":
        break
"#
        .trim(),
    );

    let started = std::time::Instant::now();
    let host = LanguageHost::spawn(&runtime).expect("spawn fake host");
    assert!(
        started.elapsed() < Duration::from_millis(500),
        "ensure/spawn 不得等待 initialize，实际 {:?}",
        started.elapsed()
    );
    host.stop();
}

#[test]
fn initialize_request_includes_host_process_id() {
    let temp_dir = tempdir().expect("temp dir");
    let workspace = temp_dir.path().join("repo");
    let captured_path = workspace.join("captured_initialize.json");
    let runtime = runtime_with_script(
        &workspace,
        r#"
import json
import os
import sys

def read_msg():
    headers = {}
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            return None
        if line in (b"\r\n", b"\n"):
            break
        key, value = line.decode("utf-8").split(":", 1)
        headers[key.strip().lower()] = value.strip()
    length = int(headers.get("content-length", "0"))
    body = sys.stdin.buffer.read(length)
    return json.loads(body)

def write_msg(payload):
    raw = json.dumps(payload).encode("utf-8")
    sys.stdout.buffer.write(f"Content-Length: {len(raw)}\r\n\r\n".encode("ascii") + raw)
    sys.stdout.buffer.flush()

while True:
    message = read_msg()
    if message is None:
        break
    method = message.get("method")
    if method == "initialize":
        with open("captured_initialize.json", "w", encoding="utf-8") as fp:
            json.dump(message, fp)
        write_msg({"jsonrpc": "2.0", "id": message["id"], "result": {"capabilities": {}}})
    elif method == "shutdown":
        write_msg({"jsonrpc": "2.0", "id": message["id"], "result": None})
    elif method == "exit":
        break
"#
        .trim(),
    );

    let host = LanguageHost::spawn(&runtime).expect("spawn fake host");
    assert!(
        host.wait_until_handshake(Duration::from_secs(5)),
        "initialize 握手应在超时前完成"
    );
    let captured: Value =
        serde_json::from_str(&fs::read_to_string(&captured_path).expect("read captured init"))
            .expect("parse captured init");
    assert_eq!(
        captured["params"]["processId"],
        json!(std::process::id()),
        "LSP initialize params.processId 必须注入当前宿主 PID"
    );
    host.stop();
}

fn wait_until_host_child_reaped(host: &LanguageHost, timeout: Duration) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    loop {
        // 仅检查槽位是否为 None，严禁在此调用 is_alive()（其 try_wait 会代为回收）。
        let reaped = host.lock_child_for_test().is_none();
        if reaped || std::time::Instant::now() >= deadline {
            return reaped;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn process_is_reaped(pid: u32) -> bool {
    // POSIX `kill -0` 对僵尸进程仍返回 0；只有父进程完成 wait() 回收后才返回非 0。
    std::process::Command::new("kill")
        .args(["-0", &pid.to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| !status.success())
        .unwrap_or(false)
}

fn host_pid(host: &LanguageHost) -> u32 {
    match host.lock_child_for_test().as_ref().map(Child::id) {
        Some(pid) => pid,
        None => panic!("spawn 后应持有子进程 PID"),
    }
}

fn assert_reaped_then_safe_stop(
    host: &LanguageHost,
    fast_check: Option<(std::time::Instant, u32)>,
    context: &str,
) {
    let reaped = wait_until_host_child_reaped(host, Duration::from_secs(2));
    if !reaped {
        host.stop();
    }
    assert!(reaped, "{context}");
    if let Some((trigger_at, pid)) = fast_check {
        let elapsed = trigger_at.elapsed();
        assert!(
            elapsed < Duration::from_millis(300),
            "{context}：应立即 kill+wait 而非等待宽限期，实际 {elapsed:?}"
        );
        assert!(
            process_is_reaped(pid),
            "{context}：槽位变 None 后 OS 进程 {pid} 必须已退出并完成 wait() 回收"
        );
    }
    assert!(!host.is_alive(), "回收后 is_alive() 应返回 false");
    host.stop();
    assert!(
        host.lock_child_for_test().is_none(),
        "重复 stop() 应保持空槽位"
    );
}

#[test]
fn short_lived_exit_zero_reaps_child_without_stop_or_drop() {
    let Ok(temp_dir) = tempdir() else {
        panic!("create temp dir failed");
    };
    let workspace = temp_dir.path().join("repo");
    if let Err(error) = fs::create_dir_all(&workspace) {
        panic!("create workspace failed: {error}");
    }
    let runtime = LanguageRuntime {
        program: "sh".to_string(),
        args: vec!["-c".to_string(), "exit 0".to_string()],
        cwd: workspace,
        tsserver_path: temp_dir.path().join("tsserver.js"),
    };
    let host = match LanguageHost::spawn(&runtime) {
        Ok(host) => host,
        Err(error) => panic!("spawn sh failed: {error:?}"),
    };
    assert_reaped_then_safe_stop(&host, None, "短命子进程自然退出后槽位应被回收为 None");
}

#[test]
fn dispatch_loop_eof_reaps_child_without_stop_or_drop() {
    let Ok(temp_dir) = tempdir() else {
        panic!("create temp dir failed");
    };
    let runtime = runtime_with_script(&temp_dir.path().join("repo"), fake_lsp_script());
    let host = match LanguageHost::spawn(&runtime) {
        Ok(host) => host,
        Err(error) => panic!("spawn fake host failed: {error:?}"),
    };
    assert!(host.wait_until_handshake(Duration::from_secs(5)));
    if let Err(error) =
        host.write_message(&json!({"jsonrpc": "2.0", "method": "exit", "params": null}))
    {
        panic!("send exit notification failed: {error}");
    }
    assert_reaped_then_safe_stop(&host, None, "dispatch_loop EOF 后槽位应被回收为 None");
}

#[test]
fn handshake_rejection_reaps_hanging_child_without_stop_or_drop() {
    let Ok(temp_dir) = tempdir() else {
        panic!("create temp dir failed");
    };
    let script = format!(
        "import time\n{}",
        fake_lsp_script().replace(
            "write_msg({\"jsonrpc\": \"2.0\", \"id\": message[\"id\"], \"result\": {\"capabilities\": {}}})",
            "write_msg({\"jsonrpc\": \"2.0\", \"id\": message[\"id\"], \"error\": {\"code\": -32000, \"message\": \"no\"}})\n        time.sleep(5)"
        )
    );
    let runtime = runtime_with_script(&temp_dir.path().join("repo"), &script);
    let host = match LanguageHost::spawn(&runtime) {
        Ok(host) => host,
        Err(error) => panic!("spawn rejected host failed: {error:?}"),
    };
    let pid = host_pid(&host);
    assert!(!host.wait_until_handshake(Duration::from_secs(5)));
    let failed_at = std::time::Instant::now();
    assert_reaped_then_safe_stop(
        &host,
        Some((failed_at, pid)),
        "握手失败后读线程应立即 kill+wait 回收挂起子进程",
    );
}

#[test]
fn dispatch_loop_invalid_data_reaps_hanging_child_quickly() {
    let Ok(temp_dir) = tempdir() else {
        panic!("create temp dir failed");
    };
    let workspace = temp_dir.path().join("repo");
    // 同一次 write 合并诊断通知与畸形帧头，避免调度间隔干扰计时。
    let script = format!(
        "import time\n{}",
        fake_lsp_script().replace(
            "    elif method == \"textDocument/didOpen\":",
            "    elif method == \"textDocument/didOpen\":\n        raw = json.dumps({\"jsonrpc\":\"2.0\",\"method\":\"textDocument/publishDiagnostics\",\"params\":{\"uri\":message[\"params\"][\"textDocument\"][\"uri\"],\"diagnostics\":[]}}).encode(\"utf-8\")\n        sys.stdout.buffer.write(f\"Content-Length: {len(raw)}\\r\\n\\r\\n\".encode(\"ascii\") + raw + b\"Malformed-Header\\r\\n\\r\\n\")\n        sys.stdout.buffer.flush()\n        time.sleep(5)\n    elif method == \"_unused\":"
        )
    );
    let runtime = runtime_with_script(&workspace, &script);
    let (sender, receiver) = mpsc::channel::<()>();
    let host = match LanguageHost::spawn_with_diagnostics(
        &runtime,
        Arc::new(move |_, _| {
            let _ = sender.send(());
        }),
    ) {
        Ok(host) => host,
        Err(error) => panic!("spawn invalid-data host failed: {error:?}"),
    };
    let pid = host_pid(&host);
    assert!(host.wait_until_handshake(Duration::from_secs(5)));
    let uri = file_uri(&workspace.join("src/file.ts"));
    if let Err(error) = host.write_message(&json!({
        "jsonrpc": "2.0", "method": "textDocument/didOpen",
        "params": { "textDocument": { "uri": uri, "languageId": "typescript", "version": 1, "text": "" } }
    })) {
        panic!("send didOpen failed: {error}");
    }
    if let Err(error) = receiver.recv_timeout(Duration::from_secs(5)) {
        host.stop();
        panic!("未收到畸形帧前的同步标记通知: {error}");
    }
    let bad_sent_at = std::time::Instant::now();
    assert_reaped_then_safe_stop(
        &host,
        Some((bad_sent_at, pid)),
        "dispatch_loop 收到 InvalidData 畸形输出时应立即 kill+wait 回收",
    );
}
