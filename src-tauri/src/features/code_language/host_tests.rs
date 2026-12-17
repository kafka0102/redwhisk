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
