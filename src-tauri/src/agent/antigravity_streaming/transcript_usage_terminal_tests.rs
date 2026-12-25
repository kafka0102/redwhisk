//! AC-2.4 `AntigravityTreeUsageTracker` 终态子会话跳过周期 `stat` 隔离单测。

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use tempfile::tempdir;

use super::subagent_discovery::DiscoveredSubagent;
use super::transcript_usage::AntigravityTreeUsageTracker;
use crate::agent::session_token_usage::SessionTokenUsage;

fn child(id: &str, is_running: bool, last_modified_time: &str) -> DiscoveredSubagent {
    DiscoveredSubagent {
        conversation_id: id.to_string(),
        parent_conversation_id: "root".to_string(),
        depth: 1,
        title: None,
        agent_name: None,
        is_running,
        last_modified_time: last_modified_time.to_string(),
    }
}

fn write_usage(cli_dir: &Path, cid: &str, input: u64, output: u64, cache: u64) -> PathBuf {
    let dir = cli_dir
        .join("brain")
        .join(cid)
        .join(".system_generated")
        .join("logs");
    fs::create_dir_all(&dir).expect("create logs dir");
    let path = dir.join("transcript.jsonl");
    let line = format!(
        "{{\"type\":\"PLANNER_RESPONSE\",\"input_tokens\":{input},\"output_tokens\":{output},\"cache_read_tokens\":{cache}}}\n"
    );
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .expect("open transcript");
    file.write_all(line.as_bytes()).expect("write usage");
    path
}

#[test]
fn preexisting_idle_child_is_sampled_once_then_skipped_until_modified_or_running() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path();
    write_usage(cli_dir, "root", 100, 10, 50);
    write_usage(cli_dir, "idle-1", 200, 20, 60);

    let mut tracker = AntigravityTreeUsageTracker::default();
    let descs = vec![child("idle-1", false, "t1")];
    let first = tracker.poll_snapshot(cli_dir, "root", &descs);
    assert_eq!(
        first,
        Some(SessionTokenUsage {
            input: 300,
            output: 30,
            cache: 110,
        })
    );
    assert_eq!(tracker.poll_attempts("root"), 1);
    assert_eq!(tracker.poll_attempts("idle-1"), 1);

    // 连续两轮保持 Idle 且 last_modified_time 不变 -> root 持续轮询，idle-1 0 次 stat。
    let _ = tracker.poll_snapshot(cli_dir, "root", &descs);
    let _ = tracker.poll_snapshot(cli_dir, "root", &descs);
    assert_eq!(tracker.poll_attempts("root"), 3);
    assert_eq!(tracker.poll_attempts("idle-1"), 1);

    // last_modified_time 变更 -> 补采 1 次，之后再次跳过。
    write_usage(cli_dir, "idle-1", 50, 5, 10);
    let descs_t2 = vec![child("idle-1", false, "t2")];
    let after_mtime = tracker.poll_snapshot(cli_dir, "root", &descs_t2);
    assert_eq!(
        after_mtime,
        Some(SessionTokenUsage {
            input: 350,
            output: 35,
            cache: 120,
        })
    );
    assert_eq!(tracker.poll_attempts("idle-1"), 2);
    let _ = tracker.poll_snapshot(cli_dir, "root", &descs_t2);
    assert_eq!(tracker.poll_attempts("idle-1"), 2);

    // Idle -> Running -> 清除 terminal_settled 并恢复每周期 poll。
    let descs_running = vec![child("idle-1", true, "t2")];
    let _ = tracker.poll_snapshot(cli_dir, "root", &descs_running);
    let _ = tracker.poll_snapshot(cli_dir, "root", &descs_running);
    assert_eq!(tracker.poll_attempts("idle-1"), 4);
    assert_eq!(tracker.poll_attempts("root"), 7);
}

#[test]
fn running_to_idle_and_disappeared_children_catch_up_once_without_regressing_usage() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path();
    write_usage(cli_dir, "root", 10, 1, 0);
    write_usage(cli_dir, "worker-idle", 100, 10, 0);
    write_usage(cli_dir, "worker-gone", 200, 20, 0);

    let mut tracker = AntigravityTreeUsageTracker::default();
    let running = vec![
        child("worker-idle", true, "t1"),
        child("worker-gone", true, "t1"),
    ];
    let s1 = tracker.poll_snapshot(cli_dir, "root", &running);
    assert_eq!(
        s1,
        Some(SessionTokenUsage {
            input: 310,
            output: 31,
            cache: 0,
        })
    );
    assert_eq!(tracker.poll_attempts("worker-idle"), 1);
    assert_eq!(tracker.poll_attempts("worker-gone"), 1);

    // 变为 Idle 前刚落盘的新增量必须在 Running -> Idle 补采 1 次时被捕获。
    write_usage(cli_dir, "worker-idle", 40, 4, 0);
    write_usage(cli_dir, "worker-gone", 60, 6, 0);

    // worker-idle 转为 Idle（同 t1），worker-gone 从 descendants 消失。
    let settled = vec![child("worker-idle", false, "t1")];
    let s2 = tracker.poll_snapshot(cli_dir, "root", &settled);
    let expected_total = SessionTokenUsage {
        input: 410,
        output: 41,
        cache: 0,
    };
    assert_eq!(s2, Some(expected_total));
    assert_eq!(tracker.poll_attempts("worker-idle"), 2);
    assert_eq!(tracker.poll_attempts("worker-gone"), 2);

    // 后续轮询：两个子会话均 0 次 stat，且累计总量不回退；root 仍持续轮询。
    let s3 = tracker.poll_snapshot(cli_dir, "root", &[]);
    let s4 = tracker.poll_snapshot(cli_dir, "root", &[]);
    assert_eq!(s3, Some(expected_total));
    assert_eq!(s4, Some(expected_total));
    assert_eq!(tracker.poll_attempts("worker-idle"), 2);
    assert_eq!(tracker.poll_attempts("worker-gone"), 2);
    assert_eq!(tracker.poll_attempts("root"), 4);
}

#[test]
fn idle_child_disappearing_does_not_repoll_after_settlement() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path();
    write_usage(cli_dir, "root", 5, 1, 0);
    write_usage(cli_dir, "done-1", 100, 10, 50);

    let mut tracker = AntigravityTreeUsageTracker::default();
    let initial = vec![child("done-1", false, "t1")];
    let expected = Some(SessionTokenUsage {
        input: 105,
        output: 11,
        cache: 50,
    });
    assert_eq!(tracker.poll_snapshot(cli_dir, "root", &initial), expected);
    assert_eq!(tracker.poll_attempts("done-1"), 1);

    assert_eq!(tracker.poll_snapshot(cli_dir, "root", &[]), expected);
    assert_eq!(tracker.poll_attempts("done-1"), 1);
    assert_eq!(tracker.poll_attempts("root"), 2);
}
