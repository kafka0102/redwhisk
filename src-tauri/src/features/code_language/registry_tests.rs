use super::*;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tempfile::tempdir;

use crate::features::code_language::host::LanguageHost;
use crate::types::code_language::{CodeLanguageHostStatusKind, CodeLanguageUnavailableReason};

fn write_file(path: &Path, contents: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent");
    }
    fs::write(path, contents).expect("write file");
}

fn bundled_runtime(root: &Path) -> BundledLanguageRuntime {
    let tsserver_path = root.join("bundled/typescript/lib/tsserver.js");
    let language_server_entry = root.join("bundled/typescript-language-server/lib/cli.mjs");
    write_file(&tsserver_path, "bundled-tsserver");
    write_file(&language_server_entry, "bundled-language-server");
    BundledLanguageRuntime {
        tsserver_path,
        language_server_entry,
    }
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
    elif method == "shutdown":
        write_msg({"jsonrpc": "2.0", "id": message["id"], "result": None})
    elif method == "exit":
        break
"#
}

fn spawn_fake(runtime: &LanguageRuntime) -> Result<LanguageHost, SpawnLanguageHostError> {
    let mut fake_runtime = runtime.clone();
    fake_runtime.program = "python3".to_string();
    fake_runtime.args = vec![runtime
        .cwd
        .join("fake_lsp.py")
        .to_string_lossy()
        .into_owned()];
    LanguageHost::spawn(&fake_runtime)
}

#[test]
fn ensure_returns_unavailable_when_node_is_missing() {
    let temp_dir = tempdir().expect("temp dir");
    let workspace = temp_dir.path().join("repo");
    fs::create_dir_all(&workspace).expect("workspace");
    let bundled = bundled_runtime(temp_dir.path());
    let registry = CodeLanguageHostRegistry::new();
    let spawn_count = Arc::new(AtomicUsize::new(0));
    let spawn_count_for_spawn = Arc::clone(&spawn_count);

    let status = registry.ensure(
        7,
        workspace.to_str().expect("utf8"),
        Some(&bundled),
        || Err("missing node".to_string()),
        move |_| {
            spawn_count_for_spawn.fetch_add(1, Ordering::SeqCst);
            Err(SpawnLanguageHostError::Unavailable(
                CodeLanguageUnavailableReason::SpawnFailed,
            ))
        },
    );

    assert_eq!(status.status, CodeLanguageHostStatusKind::Unavailable);
    assert_eq!(
        status.reason,
        Some(CodeLanguageUnavailableReason::NodeNotFound)
    );
    assert_eq!(spawn_count.load(Ordering::SeqCst), 0);
    assert_eq!(
        registry.stored_reason(7, workspace.to_str().expect("utf8")),
        Some(CodeLanguageUnavailableReason::NodeNotFound)
    );
}

#[test]
fn ensure_returns_bundled_runtime_unavailable_when_bundled_runtime_is_missing() {
    let temp_dir = tempdir().expect("temp dir");
    let workspace = temp_dir.path().join("repo");
    fs::create_dir_all(&workspace).expect("workspace");
    let registry = CodeLanguageHostRegistry::new();
    let spawn_count = Arc::new(AtomicUsize::new(0));
    let spawn_count_for_spawn = Arc::clone(&spawn_count);

    let status = registry.ensure(
        7,
        workspace.to_str().expect("utf8"),
        None,
        || Ok("/usr/local/bin/node".to_string()),
        move |_| {
            spawn_count_for_spawn.fetch_add(1, Ordering::SeqCst);
            Err(SpawnLanguageHostError::Unavailable(
                CodeLanguageUnavailableReason::SpawnFailed,
            ))
        },
    );

    assert_eq!(status.status, CodeLanguageHostStatusKind::Unavailable);
    assert_eq!(
        status.reason,
        Some(CodeLanguageUnavailableReason::BundledRuntimeUnavailable)
    );
    assert_eq!(spawn_count.load(Ordering::SeqCst), 0);
    assert_eq!(
        registry.stored_reason(7, workspace.to_str().expect("utf8")),
        Some(CodeLanguageUnavailableReason::BundledRuntimeUnavailable)
    );
}

#[test]
fn ensure_reuses_ready_host_and_stop_clears_it() {
    let temp_dir = tempdir().expect("temp dir");
    let workspace = temp_dir.path().join("repo");
    write_file(&workspace.join("fake_lsp.py"), fake_lsp_script());
    write_file(
        &workspace.join("node_modules/typescript/lib/tsserver.js"),
        "project-tsserver",
    );
    let bundled = bundled_runtime(temp_dir.path());
    let registry = CodeLanguageHostRegistry::new();
    let spawn_count = Arc::new(AtomicUsize::new(0));

    let first = registry.ensure(
        7,
        workspace.to_str().expect("utf8"),
        Some(&bundled),
        || Ok("/usr/local/bin/node".to_string()),
        {
            let spawn_count = Arc::clone(&spawn_count);
            move |runtime| {
                spawn_count.fetch_add(1, Ordering::SeqCst);
                spawn_fake(runtime)
            }
        },
    );
    assert_eq!(first.status, CodeLanguageHostStatusKind::Ready);

    let second = registry.ensure(
        7,
        workspace.to_str().expect("utf8"),
        Some(&bundled),
        || Ok("/usr/local/bin/node".to_string()),
        {
            let spawn_count = Arc::clone(&spawn_count);
            move |runtime| {
                spawn_count.fetch_add(1, Ordering::SeqCst);
                spawn_fake(runtime)
            }
        },
    );
    assert_eq!(second.status, CodeLanguageHostStatusKind::Ready);
    assert_eq!(spawn_count.load(Ordering::SeqCst), 1);

    registry.stop(7, workspace.to_str().expect("utf8"));
    let third = registry.ensure(
        7,
        workspace.to_str().expect("utf8"),
        Some(&bundled),
        || Ok("/usr/local/bin/node".to_string()),
        {
            let spawn_count = Arc::clone(&spawn_count);
            move |runtime| {
                spawn_count.fetch_add(1, Ordering::SeqCst);
                spawn_fake(runtime)
            }
        },
    );
    assert_eq!(third.status, CodeLanguageHostStatusKind::Ready);
    assert_eq!(spawn_count.load(Ordering::SeqCst), 2);
    registry.stop(7, workspace.to_str().expect("utf8"));
}

#[test]
fn notify_document_returns_false_when_host_missing() {
    let registry = CodeLanguageHostRegistry::new();
    assert!(!registry.notify_document(7, "/tmp/missing", &serde_json::json!({})));
}

#[test]
fn stop_other_workspaces_keeps_current_workspace_and_other_projects() {
    let temp_dir = tempdir().expect("temp dir");
    let ws7_a = temp_dir.path().join("p7-a");
    let ws7_b = temp_dir.path().join("p7-b");
    let ws9 = temp_dir.path().join("p9");
    let ws7_a_str = ws7_a.to_str().expect("utf8");
    let ws7_b_str = ws7_b.to_str().expect("utf8");
    let ws9_str = ws9.to_str().expect("utf8");

    let registry = CodeLanguageHostRegistry::new();
    let host_7a = registry.register_fake_host_for_test(7, ws7_a_str, &ws7_a);
    let host_7b = registry.register_fake_host_for_test(7, ws7_b_str, &ws7_b);
    let host_9 = registry.register_fake_host_for_test(9, ws9_str, &ws9);

    registry.stop_other_workspaces(7, ws7_b_str);

    assert!(!host_7a.is_alive(), "同项目其余工作区应被停止");
    assert!(host_7b.is_alive(), "同项目当前工作区应保留");
    assert!(host_9.is_alive(), "其他项目宿主不得被误停");
    assert_eq!(registry.project_slot_count_for_test(7), 1);
    assert_eq!(registry.project_slot_count_for_test(9), 1);

    registry.stop_all();
}

#[test]
fn stop_all_is_idempotent_and_clears_unavailable_slots() {
    let temp_dir = tempdir().expect("temp dir");
    let bundled = bundled_runtime(temp_dir.path());
    let ws7 = temp_dir.path().join("project-7");
    let ws9 = temp_dir.path().join("project-9");
    let ws11 = temp_dir.path().join("project-11");
    fs::create_dir_all(&ws11).expect("ws11");
    let registry = CodeLanguageHostRegistry::new();

    let host7 = registry.register_fake_host_for_test(7, ws7.to_str().unwrap(), &ws7);
    let host9 = registry.register_fake_host_for_test(9, ws9.to_str().unwrap(), &ws9);
    let status11 = registry.ensure(
        11,
        ws11.to_str().unwrap(),
        Some(&bundled),
        || Err("missing node".to_string()),
        spawn_fake,
    );
    assert_eq!(status11.status, CodeLanguageHostStatusKind::Unavailable);
    assert_eq!(registry.slot_count_for_test(), 3);

    registry.stop_all();
    assert!(!host7.is_alive());
    assert!(!host9.is_alive());
    assert_eq!(registry.slot_count_for_test(), 0);
    assert!(registry.stored_reason(11, ws11.to_str().unwrap()).is_none());

    registry.stop_all();
    assert_eq!(registry.slot_count_for_test(), 0);
}
