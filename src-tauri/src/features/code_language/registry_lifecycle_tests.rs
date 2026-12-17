use super::*;
use std::fs;
use std::path::Path;
use std::sync::{mpsc, Barrier};
use std::thread;
use std::time::{Duration, Instant};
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

fn fake_lsp_script(init_delay_ms: u64, write_init_flag: bool) -> String {
    let delay_secs = (init_delay_ms as f64) / 1000.0;
    let flag_line = if write_init_flag {
        r#"        with open("init_received.flag", "w", encoding="utf-8") as fp: fp.write("1")"#
    } else {
        "        pass"
    };
    format!(
        r#"
import json, sys, time
def read_msg():
    headers = {{}}
    while True:
        line = sys.stdin.buffer.readline()
        if not line: return None
        if line in (b"\r\n", b"\n"): break
        k, v = line.decode("utf-8").split(":", 1)
        headers[k.strip().lower()] = v.strip()
    n = int(headers.get("content-length", "0"))
    return json.loads(sys.stdin.buffer.read(n))
def write_msg(payload):
    raw = json.dumps(payload).encode("utf-8")
    sys.stdout.buffer.write(f"Content-Length: {{len(raw)}}\r\n\r\n".encode("ascii") + raw)
    sys.stdout.buffer.flush()
while True:
    m = read_msg()
    if m is None: break
    if m.get("method") == "initialize":
{flag_line}
        if {delay_secs} > 0: time.sleep({delay_secs})
        write_msg({{"jsonrpc": "2.0", "id": m["id"], "result": {{"capabilities": {{}}}}}})
    elif m.get("method") == "shutdown":
        write_msg({{"jsonrpc": "2.0", "id": m["id"], "result": None}})
    elif m.get("method") == "exit":
        break
"#,
    )
}

fn spawn_fake_in_workspace(
    runtime: &LanguageRuntime,
) -> Result<LanguageHost, SpawnLanguageHostError> {
    let mut fake_runtime = runtime.clone();
    fake_runtime.program = "python3".to_string();
    fake_runtime.args = vec![runtime
        .cwd
        .join("fake_lsp.py")
        .to_string_lossy()
        .into_owned()];
    LanguageHost::spawn(&fake_runtime)
}

fn ensure_project_host(
    registry: &CodeLanguageHostRegistry,
    project_id: i64,
    workspace: &Path,
    bundled: &BundledLanguageRuntime,
    script: &str,
) -> String {
    write_file(&workspace.join("fake_lsp.py"), script);
    write_file(
        &workspace.join("node_modules/typescript/lib/tsserver.js"),
        "project-tsserver",
    );
    let ws_str = workspace.to_str().expect("utf8").to_string();
    let status = registry.ensure(
        project_id,
        &ws_str,
        Some(bundled),
        || Ok("/usr/local/bin/node".to_string()),
        spawn_fake_in_workspace,
    );
    assert_eq!(status.status, CodeLanguageHostStatusKind::Ready);
    ws_str
}

fn spawn_child_lock_and_trigger<F>(
    registry: &CodeLanguageHostRegistry,
    host: &Arc<LanguageHost>,
    ws_str: &str,
    operation: F,
) -> (thread::JoinHandle<()>, thread::JoinHandle<()>)
where
    F: FnOnce(&CodeLanguageHostRegistry, &str) + Send + 'static,
{
    let (lock_tx, lock_rx) = mpsc::channel();
    let (trigger_tx, trigger_rx) = mpsc::channel();
    let locker = thread::spawn({
        let host = Arc::clone(host);
        move || {
            let _child_guard = host.lock_child_for_test();
            lock_tx.send(()).expect("signal lock acquired");
            thread::sleep(Duration::from_millis(250));
        }
    });
    lock_rx.recv().expect("wait lock acquired");

    let stopper = thread::spawn({
        let registry = registry.clone();
        let ws_str = ws_str.to_string();
        move || {
            trigger_tx.send(()).expect("signal trigger");
            operation(&registry, &ws_str);
        }
    });
    trigger_rx.recv().expect("wait trigger");
    thread::sleep(Duration::from_millis(30));
    (locker, stopper)
}

fn assert_stop_operation_does_not_block_other_project<F>(
    expected_project_7_slots: usize,
    operation: F,
) where
    F: FnOnce(&CodeLanguageHostRegistry, &str) + Send + 'static,
{
    let temp_dir = tempdir().expect("temp dir");
    let bundled = bundled_runtime(temp_dir.path());
    let ws7 = temp_dir.path().join("project-7");
    let ws9 = temp_dir.path().join("project-9");
    let registry = CodeLanguageHostRegistry::new();
    let script = fake_lsp_script(0, false);

    let ws7_str = ensure_project_host(&registry, 7, &ws7, &bundled, &script);
    let ws9_str = ensure_project_host(&registry, 9, &ws9, &bundled, &script);
    let host7 = registry.host_for(7, &ws7_str).expect("host 7 present");
    assert!(host7.wait_until_handshake(Duration::from_secs(5)));
    let host9 = registry.host_for(9, &ws9_str).expect("host 9 present");
    assert!(host9.wait_until_handshake(Duration::from_secs(5)));

    let (locker, stopper) = spawn_child_lock_and_trigger(&registry, &host7, &ws7_str, operation);
    let started = Instant::now();
    registry.stop(9, &ws9_str);
    let elapsed = started.elapsed();

    assert!(
        elapsed < Duration::from_millis(80),
        "停止其他项目不得被当前项目 host.stop() 持锁阻塞，实际 {elapsed:?}"
    );
    assert_eq!(registry.project_slot_count_for_test(9), 0);
    assert!(!host9.is_alive());

    locker.join().expect("locker join");
    stopper.join().expect("stopper join");
    assert_eq!(
        registry.project_slot_count_for_test(7),
        expected_project_7_slots
    );
    assert!(!host7.is_alive());
}

#[test]
fn stop_releases_registry_lock_before_stopping_host() {
    assert_stop_operation_does_not_block_other_project(0, |registry, ws7_str| {
        registry.stop(7, ws7_str);
    });
}

#[test]
fn stop_project_releases_registry_lock_before_stopping_hosts() {
    assert_stop_operation_does_not_block_other_project(0, |registry, _| {
        registry.stop_project(7);
    });
}

#[test]
fn stop_other_workspaces_releases_registry_lock_before_stopping_hosts() {
    assert_stop_operation_does_not_block_other_project(0, |registry, _| {
        registry.stop_other_workspaces(7, "/tmp/next-workspace");
    });
}

#[test]
fn insert_status_releases_registry_lock_before_stopping_replaced_host() {
    assert_stop_operation_does_not_block_other_project(1, |registry, ws7_str| {
        registry.insert_status(
            HostKey {
                project_id: 7,
                workspace_path: ws7_str.to_string(),
            },
            CodeLanguageHostStatus::unavailable(CodeLanguageUnavailableReason::SpawnFailed),
            None,
        );
    });
}

#[test]
fn stop_all_releases_registry_lock_before_stopping_hosts() {
    let temp_dir = tempdir().expect("temp dir");
    let bundled = bundled_runtime(temp_dir.path());
    let ws7 = temp_dir.path().join("project-7");
    let ws9 = temp_dir.path().join("project-9");
    let registry = CodeLanguageHostRegistry::new();
    let script = fake_lsp_script(0, false);

    let ws7_str = ensure_project_host(&registry, 7, &ws7, &bundled, &script);
    let _ws9_str = ensure_project_host(&registry, 9, &ws9, &bundled, &script);
    let host7 = registry.host_for(7, &ws7_str).expect("host 7 present");
    assert!(host7.wait_until_handshake(Duration::from_secs(5)));

    let (locker, stopper) = spawn_child_lock_and_trigger(&registry, &host7, &ws7_str, |reg, _| {
        reg.stop_all();
    });
    let started = Instant::now();
    let remaining = registry.slot_count_for_test();
    let elapsed = started.elapsed();

    assert!(
        elapsed < Duration::from_millis(80),
        "stop_all 等待 host.stop() 期间不得继续持有 registry 锁，实际 {elapsed:?}"
    );
    assert_eq!(remaining, 0, "stop_all 释锁前应已清空所有槽位");

    locker.join().expect("locker join");
    stopper.join().expect("stopper join");
    assert!(!host7.is_alive());
}

#[test]
fn concurrent_stop_all_and_stop_project_finish_without_deadlock() {
    let temp_dir = tempdir().expect("temp dir");
    let registry = CodeLanguageHostRegistry::new();
    let handles: Vec<_> = [7, 9, 11, 13]
        .into_iter()
        .map(|pid| {
            let dir = temp_dir.path().join(format!("project-{pid}"));
            registry.register_fake_host_for_test(pid, dir.to_str().unwrap(), &dir)
        })
        .collect();

    let barrier = Arc::new(Barrier::new(4));
    let threads: Vec<_> = [None, Some(7), None, Some(9)]
        .into_iter()
        .map(|pid| {
            let registry = registry.clone();
            let barrier = Arc::clone(&barrier);
            thread::spawn(move || {
                barrier.wait();
                match pid {
                    Some(id) => registry.stop_project(id),
                    None => registry.stop_all(),
                }
            })
        })
        .collect();

    for handle in threads {
        handle.join().expect("concurrent stop join");
    }
    assert_eq!(registry.slot_count_for_test(), 0);
    for host in handles {
        assert!(!host.is_alive());
    }
}

#[test]
fn notify_document_does_not_hold_registry_lock_while_waiting_handshake() {
    let temp_dir = tempdir().expect("temp dir");
    let bundled = bundled_runtime(temp_dir.path());
    let ws7 = temp_dir.path().join("project-7");
    let ws9 = temp_dir.path().join("project-9");
    let registry = CodeLanguageHostRegistry::new();

    let ws7_str = ensure_project_host(&registry, 7, &ws7, &bundled, &fake_lsp_script(350, true));
    let ws9_str = ensure_project_host(&registry, 9, &ws9, &bundled, &fake_lsp_script(0, false));
    let host9 = registry.host_for(9, &ws9_str).expect("host 9 present");
    assert!(host9.wait_until_handshake(Duration::from_secs(5)));

    let flag = ws7.join("init_received.flag");
    let wait_deadline = Instant::now() + Duration::from_secs(3);
    while !flag.exists() {
        assert!(
            Instant::now() < wait_deadline,
            "project 7 未在超时前收到 initialize"
        );
        thread::sleep(Duration::from_millis(10));
    }

    let (started_tx, started_rx) = mpsc::channel();
    let payload = serde_json::json!({
        "jsonrpc": "2.0", "method": "textDocument/didOpen",
        "params": { "textDocument": { "uri": "file:///tmp/a.ts", "languageId": "typescript", "version": 1, "text": "const x = 1;\n" } }
    });
    let notifier = thread::spawn({
        let registry = registry.clone();
        let ws7_str = ws7_str.clone();
        move || {
            started_tx.send(()).expect("signal notify start");
            registry.notify_document(7, &ws7_str, &payload)
        }
    });
    started_rx.recv().expect("wait notify start");
    thread::sleep(Duration::from_millis(30));

    let started = Instant::now();
    registry.stop(9, &ws9_str);
    let elapsed = started.elapsed();

    assert!(
        elapsed < Duration::from_millis(80),
        "notify_document 等握手时不得持锁阻塞其他项目操作，实际 {elapsed:?}"
    );
    assert_eq!(registry.project_slot_count_for_test(9), 0);
    assert!(!host9.is_alive());
    assert!(notifier.join().expect("notifier join"));
    registry.stop(7, &ws7_str);
}
