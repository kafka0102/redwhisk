use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use tempfile::tempdir;

use super::session_log_latest_output::{
    latest_output_from_session_log_for_status, read_log_read_metrics, reset_log_read_metrics,
    LatestOutputCache,
};

fn assistant_log_line(seq: usize, text: &str) -> String {
    serde_json::json!({
        "projectId": 1,
        "sessionId": 1,
        "seq": seq,
        "epoch": "epoch-test",
        "event": {
            "type": "timeline",
            "seq": seq,
            "timestamp": seq,
            "turnId": "turn-1",
            "item": {
                "type": "assistant_message",
                "text": text,
                "messageId": format!("m{seq}")
            }
        }
    })
    .to_string()
}

fn turn_started_log_line(seq: usize) -> String {
    serde_json::json!({
        "projectId": 1,
        "sessionId": 1,
        "seq": seq,
        "epoch": "epoch-test",
        "event": {
            "type": "turn_started",
            "turnId": format!("turn-{seq}")
        }
    })
    .to_string()
}

fn write_log_file(dir: &tempfile::TempDir, name: &str, content: &[u8]) -> PathBuf {
    let path = dir.path().join(name);
    fs::write(&path, content).expect("write log file");
    path
}

#[test]
fn reverse_scan_early_stops_before_reading_head() {
    let dir = tempdir().expect("tempdir");
    let mut content = format!("{}\n", assistant_log_line(1, "stale head output"));
    let filler = format!("not-json-{}\n", "x".repeat(250));
    while content.len() < 160 * 1024 {
        content.push_str(&filler);
    }
    content.push_str(&assistant_log_line(2, "line one\nfinal assistant reply"));
    content.push('\n');
    content.push_str(&turn_started_log_line(3));
    content.push('\n');

    let path = write_log_file(&dir, "large-early-stop.jsonl", content.as_bytes());
    let path_str = path.to_string_lossy().to_string();

    reset_log_read_metrics();
    let output = latest_output_from_session_log_for_status(&path_str, false);
    let metrics = read_log_read_metrics();

    assert_eq!(output.as_deref(), Some("final assistant reply"));
    assert_eq!(metrics.file_opens, 1);
    assert!(
        metrics.bytes_read <= 64 * 1024,
        "expected reverse scan to early-stop within 64 KiB, read {} of {}",
        metrics.bytes_read,
        content.len()
    );
}

#[test]
fn structured_log_without_output_returns_none_without_terminal_fallback() {
    let dir = tempdir().expect("tempdir");
    let content = format!(
        "plain terminal fallback trap\n{}\n{}\n",
        turn_started_log_line(1),
        assistant_log_line(2, "   \n  "),
    );
    let path = write_log_file(&dir, "structured-empty.jsonl", content.as_bytes());
    reset_log_read_metrics();
    assert_eq!(
        latest_output_from_session_log_for_status(&path.to_string_lossy(), false),
        None
    );
}

#[test]
fn plain_tui_log_without_structured_events_falls_back_to_terminal_snapshot() {
    let dir = tempdir().expect("tempdir");
    let content = b"booting agent\r\n\x1b[32mfinal tui prompt> ready\x1b[0m\r\n";
    let path = write_log_file(&dir, "plain-tui.log", content);
    reset_log_read_metrics();
    assert_eq!(
        latest_output_from_session_log_for_status(&path.to_string_lossy(), false).as_deref(),
        Some("final tui prompt> ready")
    );
}

#[test]
fn terminal_cache_hits_zero_disk_reads_and_invalidates_on_mtime_or_len() {
    let dir = tempdir().expect("tempdir");
    let initial = format!("{}\n", assistant_log_line(1, "cached aaa"));
    let path = write_log_file(&dir, "terminal-cached.jsonl", initial.as_bytes());
    let path_str = path.to_string_lossy().to_string();
    let orig_mtime = fs::metadata(&path)
        .expect("meta")
        .modified()
        .expect("mtime");

    reset_log_read_metrics();
    assert_eq!(
        latest_output_from_session_log_for_status(&path_str, true).as_deref(),
        Some("cached aaa")
    );
    assert_eq!(read_log_read_metrics().file_opens, 1);

    reset_log_read_metrics();
    assert_eq!(
        latest_output_from_session_log_for_status(&path_str, true).as_deref(),
        Some("cached aaa")
    );
    assert_eq!(read_log_read_metrics().file_opens, 0);
    assert_eq!(read_log_read_metrics().bytes_read, 0);

    // 同长度改写 + 修改 mtime，验证 `entry.modified == modified` 失效分支。
    let same_len = format!("{}\n", assistant_log_line(1, "cached bbb"));
    assert_eq!(same_len.len(), initial.len());
    let file = OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&path)
        .expect("open");
    (&file).write_all(same_len.as_bytes()).expect("write");
    file.set_modified(orig_mtime + Duration::from_secs(5))
        .expect("set_modified");

    reset_log_read_metrics();
    assert_eq!(
        latest_output_from_session_log_for_status(&path_str, true).as_deref(),
        Some("cached bbb")
    );
    assert_eq!(read_log_read_metrics().file_opens, 1);

    // 同 mtime + 改写长度，验证 `entry.len == len` 失效分支。
    let pinned_mtime = fs::metadata(&path)
        .expect("meta")
        .modified()
        .expect("mtime");
    let longer = format!("{same_len}{}\n", assistant_log_line(2, "updated longer"));
    let file = OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&path)
        .expect("open2");
    (&file).write_all(longer.as_bytes()).expect("write2");
    file.set_modified(pinned_mtime).expect("pin mtime");

    reset_log_read_metrics();
    assert_eq!(
        latest_output_from_session_log_for_status(&path_str, true).as_deref(),
        Some("updated longer")
    );
    assert_eq!(read_log_read_metrics().file_opens, 1);
}

#[test]
fn terminal_negative_cache_caches_none_with_zero_disk_reads() {
    let dir = tempdir().expect("tempdir");
    let initial = format!("{}\n", turn_started_log_line(1));
    let path = write_log_file(&dir, "terminal-negative.jsonl", initial.as_bytes());
    let path_str = path.to_string_lossy().to_string();

    reset_log_read_metrics();
    assert_eq!(
        latest_output_from_session_log_for_status(&path_str, true),
        None
    );
    assert_eq!(read_log_read_metrics().file_opens, 1);

    reset_log_read_metrics();
    assert_eq!(
        latest_output_from_session_log_for_status(&path_str, true),
        None
    );
    assert_eq!(read_log_read_metrics().file_opens, 0);
    assert_eq!(read_log_read_metrics().bytes_read, 0);
}

#[test]
fn running_session_bypasses_cache_and_reads_latest() {
    let dir = tempdir().expect("tempdir");
    let initial = format!("{}\n", assistant_log_line(1, "first running output"));
    let path = write_log_file(&dir, "running-uncached.jsonl", initial.as_bytes());
    let path_str = path.to_string_lossy().to_string();

    reset_log_read_metrics();
    assert_eq!(
        latest_output_from_session_log_for_status(&path_str, false).as_deref(),
        Some("first running output")
    );
    assert_eq!(read_log_read_metrics().file_opens, 1);

    let mut file = OpenOptions::new().append(true).open(&path).expect("append");
    writeln!(file, "{}", assistant_log_line(2, "second running output")).expect("write");

    reset_log_read_metrics();
    assert_eq!(
        latest_output_from_session_log_for_status(&path_str, false).as_deref(),
        Some("second running output")
    );
    assert_eq!(read_log_read_metrics().file_opens, 1);
}

#[test]
fn reverse_scan_handles_utf8_crlf_chunk_split_multi_events_and_boundaries() {
    let dir = tempdir().expect("tempdir");

    // 1. 空路径 / 缺失文件 / 空文件
    reset_log_read_metrics();
    assert_eq!(latest_output_from_session_log_for_status("   ", true), None);
    assert_eq!(
        latest_output_from_session_log_for_status(
            &dir.path().join("nope.jsonl").to_string_lossy(),
            true
        ),
        None
    );
    assert_eq!(read_log_read_metrics().file_opens, 0);
    let empty_path = write_log_file(&dir, "empty.jsonl", b"");
    assert_eq!(
        latest_output_from_session_log_for_status(&empty_path.to_string_lossy(), false),
        None
    );

    // 2. 单行内包含多个 JSON 事件时取最后一条
    let concatenated = format!(
        "{}{}",
        assistant_log_line(1, "earlier on same line"),
        assistant_log_line(2, "later on same line")
    );
    let multi_path = write_log_file(&dir, "multi-per-line.jsonl", concatenated.as_bytes());
    assert_eq!(
        latest_output_from_session_log_for_status(&multi_path.to_string_lossy(), false).as_deref(),
        Some("later on same line")
    );

    // 3. 跨 64 KiB 块边界的多字节 UTF-8 + CRLF + 无末尾换行
    let mut content = format!("{}\r\n", assistant_log_line(1, "old prefix"));
    while content.len() < 80 * 1024 {
        content.push_str(&turn_started_log_line(2));
        content.push_str("\r\n");
    }
    let msg = format!("{}-跨块中文完整输出", "中".repeat(40));
    content.push_str(&assistant_log_line(3, &msg));
    content.push_str("\r\n");
    let mut tail_turns = String::new();
    while tail_turns.len() < 63 * 1024 {
        tail_turns.push_str(&turn_started_log_line(4));
        tail_turns.push_str("\r\n");
    }
    content.push_str(tail_turns.trim_end_matches("\r\n"));

    let split_path = write_log_file(&dir, "utf8-boundary.jsonl", content.as_bytes());
    reset_log_read_metrics();
    let output = latest_output_from_session_log_for_status(&split_path.to_string_lossy(), false);
    assert_eq!(output.as_deref(), Some(msg.as_str()));
    assert!(read_log_read_metrics().bytes_read < content.len() as u64);
}

#[test]
fn terminal_cache_evicts_oldest_when_over_capacity_and_oversized_line_errors_safely() {
    let mut cache = LatestOutputCache::with_capacity(2);
    let now = Some(SystemTime::UNIX_EPOCH);
    let p1 = PathBuf::from("/tmp/p1");
    let p2 = PathBuf::from("/tmp/p2");
    let p3 = PathBuf::from("/tmp/p3");
    cache.insert(p1.clone(), now, 10, Some("one".into()));
    cache.insert(p2.clone(), now, 20, Some("two".into()));
    cache.insert(p2.clone(), now, 21, Some("two-updated".into()));
    assert_eq!(cache.get(&p1, now, 10), Some(Some("one".into())));
    cache.insert(p3.clone(), now, 30, None);
    assert_eq!(cache.get(&p1, now, 10), None);
    assert_eq!(cache.get(&p2, now, 21), Some(Some("two-updated".into())));
    assert_eq!(cache.get(&p3, now, 30), Some(None));

    // 超过 32 MiB 单行防爆上限时安全返回 None，不退回输出原始半截 JSON。
    let dir = tempdir().expect("tempdir");
    let mut huge_line = format!("{}\n", assistant_log_line(1, "old"));
    huge_line.push_str(&"a".repeat(33 * 1024 * 1024));
    let huge_path = write_log_file(&dir, "oversized-line.jsonl", huge_line.as_bytes());
    assert_eq!(
        latest_output_from_session_log_for_status(&huge_path.to_string_lossy(), false),
        None
    );
}
