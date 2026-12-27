use super::{SnapshotLogState, SNAPSHOT_PERSIST_STRIDE};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, AgentUsage, ToolCallDetail,
    ToolCallStatus,
};
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

fn assistant_env(seq: u64, msg_id: &str, text: &str) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                text: text.into(),
                message_id: Some(msg_id.to_string()),
                subagent_id: None,
            },
            turn_id: Some("turn".to_string()),
            seq,
            timestamp: seq as i64,
        },
        log_offset: None,
    }
}

fn turn_started_env(seq: u64) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::TurnStarted {
            turn_id: Some("turn".to_string()),
        },
        log_offset: None,
    }
}

fn tool_call_env(seq: u64) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id: format!("call-{seq}"),
                name: "shell".to_string(),
                detail: ToolCallDetail::Shell {
                    command: "pwd".to_string(),
                    output: None,
                    exit_code: None,
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
            turn_id: Some("turn".to_string()),
            seq,
            timestamp: seq as i64,
        },
        log_offset: None,
    }
}

fn usage_env(seq: u64) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::UsageUpdated {
            usage: AgentUsage {
                input_tokens: Some(12),
                output_tokens: Some(34),
                ..Default::default()
            },
        },
        log_offset: None,
    }
}

fn read_envelope_at(path: &Path, offset: u64) -> AgentStreamEventEnvelope {
    let mut file = File::open(path).expect("open for read");
    file.seek(SeekFrom::Start(offset)).expect("seek offset");
    let mut line = String::new();
    let read = BufReader::new(file)
        .read_line(&mut line)
        .expect("read line");
    assert!(read > 0, "expected non-empty line at offset {offset}");
    assert!(line.starts_with('{'), "offset {offset} mid-line: {line}");
    assert!(line.ends_with('\n'), "line missing trailing newline");
    serde_json::from_str(line.trim_end()).expect("deserialize envelope")
}

fn assert_envelope_eq(actual: &AgentStreamEventEnvelope, expected: &AgentStreamEventEnvelope) {
    assert_eq!(actual.project_id, expected.project_id);
    assert_eq!(actual.session_id, expected.session_id);
    assert_eq!(actual.seq, expected.seq);
    assert_eq!(actual.epoch, expected.epoch);
    assert_eq!(actual.event, expected.event);
    assert_eq!(actual.log_offset, expected.log_offset);
}

fn state_for_path(dir: &tempfile::TempDir, name: &str) -> (std::path::PathBuf, SnapshotLogState) {
    let path = dir.path().join(name);
    let mut state = SnapshotLogState::default();
    state.set_metadata_sync_policy(crate::agent::session_log_handle::MetadataSyncPolicy::always());
    state.reset_for_path(path.to_string_lossy().into_owned());
    (path, state)
}

fn open_counting(path: &Path, opens: &AtomicUsize) -> std::io::Result<File> {
    opens.fetch_add(1, Ordering::SeqCst);
    OpenOptions::new().create(true).write(true).open(path)
}

#[test]
fn session_log_coalesce_handle_reuses_single_open_across_events_and_snapshots() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (path, mut state) = state_for_path(&dir, "session.jsonl");
    let opens = AtomicUsize::new(0);
    let open = || open_counting(&path, &opens);

    let stride_one = "a".repeat(SNAPSHOT_PERSIST_STRIDE + 8);
    let stride_two = "a".repeat(SNAPSHOT_PERSIST_STRIDE * 2 + 16);
    let inputs = [
        turn_started_env(1),
        tool_call_env(2),
        usage_env(3),
        assistant_env(4, "m1", &stride_one),
        assistant_env(5, "m1", &stride_two),
        turn_started_env(6),
    ];

    let mut recorded = Vec::new();
    for env in &inputs {
        let offset = state
            .write_envelope_lazy(open, env)
            .expect("write")
            .expect("persisted offset");
        recorded.push((offset, env.clone()));
    }

    assert_eq!(
        opens.load(Ordering::SeqCst),
        1,
        "持久句柄应仅调用 1 次 open_file"
    );
    for (offset, expected) in recorded {
        assert_envelope_eq(&read_envelope_at(&path, offset), &expected);
    }
}

#[test]
fn session_log_coalesce_handle_reopens_after_external_remove_file() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (path, mut state) = state_for_path(&dir, "session.jsonl");
    let opens = AtomicUsize::new(0);
    let open = || open_counting(&path, &opens);

    assert_eq!(
        state
            .write_envelope_lazy(open, &turn_started_env(1))
            .unwrap(),
        Some(0)
    );
    assert!(
        state
            .write_envelope_lazy(open, &tool_call_env(2))
            .unwrap()
            .unwrap()
            > 0
    );
    assert_eq!(opens.load(Ordering::SeqCst), 1);

    std::fs::remove_file(&path).expect("remove log file");

    let new_offset = state
        .write_envelope_lazy(open, &turn_started_env(3))
        .expect("reopen after remove")
        .expect("offset");
    assert_eq!(new_offset, 0);
    assert_eq!(opens.load(Ordering::SeqCst), 2);
    assert_envelope_eq(&read_envelope_at(&path, 0), &turn_started_env(3));
}

#[test]
fn session_log_coalesce_handle_reopens_after_external_rename_rotation() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (path, mut state) = state_for_path(&dir, "session.jsonl");
    let rotated = dir.path().join("session.jsonl.1");
    let opens = AtomicUsize::new(0);
    let open = || open_counting(&path, &opens);

    assert_eq!(
        state
            .write_envelope_lazy(open, &turn_started_env(1))
            .unwrap(),
        Some(0)
    );
    assert!(state
        .write_envelope_lazy(open, &tool_call_env(2))
        .unwrap()
        .is_some());
    assert_eq!(opens.load(Ordering::SeqCst), 1);

    std::fs::rename(&path, &rotated).expect("rotate log file");
    let rotated_len = std::fs::metadata(&rotated).expect("rotated meta").len();

    let new_offset = state
        .write_envelope_lazy(open, &turn_started_env(3))
        .expect("reopen after rename")
        .expect("offset");
    assert_eq!(new_offset, 0);
    assert_eq!(opens.load(Ordering::SeqCst), 2);
    assert_eq!(
        std::fs::metadata(&rotated).expect("rotated meta").len(),
        rotated_len,
        "旧 inode 轮转后不得继续增长"
    );
    assert_envelope_eq(&read_envelope_at(&path, 0), &turn_started_env(3));
}

#[test]
fn session_log_coalesce_handle_realigns_offset_after_external_append() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (path, mut state) = state_for_path(&dir, "session.jsonl");
    let opens = AtomicUsize::new(0);
    let open = || open_counting(&path, &opens);

    state
        .write_envelope_lazy(open, &turn_started_env(1))
        .unwrap();
    state.write_envelope_lazy(open, &tool_call_env(2)).unwrap();
    assert_eq!(opens.load(Ordering::SeqCst), 1);

    let mut external = OpenOptions::new()
        .append(true)
        .open(&path)
        .expect("open append");
    writeln!(external, r#"{{"external":"cancel_turn"}}"#).expect("external append");
    external.flush().expect("flush external");
    drop(external);
    let expected_offset = std::fs::metadata(&path).expect("meta").len();

    let actual_offset = state
        .write_envelope_lazy(open, &turn_started_env(3))
        .expect("write after external append")
        .expect("offset");
    assert_eq!(
        opens.load(Ordering::SeqCst),
        1,
        "同 inode 外部追加应通过 seek(End) 校正偏移而不重开文件"
    );
    assert_eq!(actual_offset, expected_offset);
    assert_envelope_eq(
        &read_envelope_at(&path, actual_offset),
        &turn_started_env(3),
    );
}

#[test]
fn session_log_coalesce_handle_realigns_offset_after_external_truncate() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (path, mut state) = state_for_path(&dir, "session.jsonl");
    let opens = AtomicUsize::new(0);
    let open = || open_counting(&path, &opens);

    state
        .write_envelope_lazy(open, &turn_started_env(1))
        .unwrap();
    state.write_envelope_lazy(open, &tool_call_env(2)).unwrap();
    assert_eq!(opens.load(Ordering::SeqCst), 1);

    let truncator = OpenOptions::new().write(true).open(&path).expect("open");
    truncator.set_len(0).expect("truncate");
    drop(truncator);

    let offset = state
        .write_envelope_lazy(open, &turn_started_env(3))
        .expect("write after truncate")
        .expect("offset");
    assert_eq!(opens.load(Ordering::SeqCst), 1);
    assert_eq!(offset, 0);
    assert_envelope_eq(&read_envelope_at(&path, 0), &turn_started_env(3));
}

#[test]
fn session_log_coalesce_handle_reset_for_path_drops_handle_and_switches_file() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path_a = dir.path().join("a.jsonl");
    let path_b = dir.path().join("b.jsonl");
    let opens_a = AtomicUsize::new(0);
    let opens_b = AtomicUsize::new(0);
    let open_a = || {
        opens_a.fetch_add(1, Ordering::SeqCst);
        OpenOptions::new().create(true).write(true).open(&path_a)
    };
    let open_b = || {
        opens_b.fetch_add(1, Ordering::SeqCst);
        OpenOptions::new().create(true).write(true).open(&path_b)
    };

    let mut state = SnapshotLogState::default();
    state.reset_for_path(path_a.to_string_lossy().into_owned());
    state
        .write_envelope_lazy(open_a, &turn_started_env(1))
        .unwrap();
    state
        .write_envelope_lazy(open_a, &tool_call_env(2))
        .unwrap();
    assert_eq!(opens_a.load(Ordering::SeqCst), 1);
    let len_a = std::fs::metadata(&path_a).expect("meta a").len();

    state.reset_for_path(path_b.to_string_lossy().into_owned());
    let offset_b = state
        .write_envelope_lazy(open_b, &turn_started_env(3))
        .expect("write b")
        .expect("offset b");
    assert_eq!(offset_b, 0);
    assert_eq!(opens_b.load(Ordering::SeqCst), 1);
    assert_eq!(std::fs::metadata(&path_a).expect("meta a").len(), len_a);
    assert_envelope_eq(&read_envelope_at(&path_b, 0), &turn_started_env(3));
}

#[test]
fn session_log_coalesce_handle_reopens_and_retries_once_on_write_error() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("retry.jsonl");
    std::fs::write(&path, "").expect("precreate");

    let attempts = AtomicUsize::new(0);
    let open = || {
        let idx = attempts.fetch_add(1, Ordering::SeqCst);
        if idx == 0 {
            OpenOptions::new().read(true).open(&path)
        } else {
            OpenOptions::new().create(true).write(true).open(&path)
        }
    };

    let mut state = SnapshotLogState::default();
    state.reset_for_path(path.to_string_lossy().into_owned());
    let offset = state
        .write_envelope_lazy(open, &turn_started_env(1))
        .expect("写入报错后应丢弃旧句柄重开并重试一次")
        .expect("offset");
    assert_eq!(offset, 0);
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
    assert_envelope_eq(&read_envelope_at(&path, 0), &turn_started_env(1));
}

#[test]
fn session_log_coalesce_handle_returns_error_after_single_retry_exhausted() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("fail.jsonl");
    std::fs::write(&path, "").expect("precreate");

    let attempts = AtomicUsize::new(0);
    let open = || {
        attempts.fetch_add(1, Ordering::SeqCst);
        OpenOptions::new().read(true).open(&path)
    };

    let mut state = SnapshotLogState::default();
    state.reset_for_path(path.to_string_lossy().into_owned());
    let err = state
        .write_envelope_lazy(open, &turn_started_env(1))
        .expect_err("重试一次仍失败应返回 Err");
    assert_ne!(err.raw_os_error(), None);
    assert_eq!(
        attempts.load(Ordering::SeqCst),
        2,
        "写入失败最多重开重试一次（共调用 open_file 2 次）"
    );
}

#[test]
fn session_log_coalesce_handle_flush_pending_and_close_persists_tail_and_releases_handle() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("flush.jsonl");
    let opens = AtomicUsize::new(0);
    let open = || {
        opens.fetch_add(1, Ordering::SeqCst);
        OpenOptions::new().create(true).write(true).open(&path)
    };

    let mut state = SnapshotLogState::default();
    state.reset_for_path(path.to_string_lossy().into_owned());
    assert_eq!(
        state
            .write_envelope_lazy(open, &assistant_env(1, "m1", "head"))
            .unwrap(),
        Some(0)
    );
    assert_eq!(
        state
            .write_envelope_lazy(open, &assistant_env(2, "m1", "head + tail"))
            .unwrap(),
        None
    );
    assert_eq!(opens.load(Ordering::SeqCst), 1);

    let tail_offset = state
        .flush_pending_and_close(open)
        .expect("flush tail")
        .expect("tail offset");
    assert!(tail_offset > 0);
    assert_eq!(opens.load(Ordering::SeqCst), 1);
    assert_envelope_eq(
        &read_envelope_at(&path, tail_offset),
        &assistant_env(2, "m1", "head + tail"),
    );

    assert_eq!(state.flush_pending_and_close(open).unwrap(), None);
    assert_eq!(opens.load(Ordering::SeqCst), 1);

    assert!(state
        .write_envelope_lazy(open, &turn_started_env(3))
        .unwrap()
        .is_some());
    assert_eq!(
        opens.load(Ordering::SeqCst),
        2,
        "flush_pending_and_close 释放句柄后下次写入应重新打开文件"
    );
}

#[test]
fn session_log_coalesce_handle_flush_pending_and_close_noop_when_empty() {
    let opens = AtomicUsize::new(0);
    let mut state = SnapshotLogState::default();
    let flushed = state
        .flush_pending_and_close(|| {
            opens.fetch_add(1, Ordering::SeqCst);
            unreachable!("空 pending 时不应调用 open_file");
        })
        .expect("noop flush");
    assert_eq!(flushed, None);
    assert_eq!(opens.load(Ordering::SeqCst), 0);
}

#[test]
fn session_log_coalesce_handle_open_error_does_not_retry() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (_path, mut state) = state_for_path(&dir, "missing.jsonl");
    let attempts = AtomicUsize::new(0);
    let err = state
        .write_envelope_lazy(
            || {
                attempts.fetch_add(1, Ordering::SeqCst);
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "open denied",
                ))
            },
            &turn_started_env(1),
        )
        .expect_err("open error must propagate");
    assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied);
    assert_eq!(attempts.load(Ordering::SeqCst), 1);
}

#[test]
fn session_log_coalesce_handle_flush_close_after_settled_write_skips_duplicate_and_closes() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (path, mut state) = state_for_path(&dir, "settled.jsonl");
    let opens = AtomicUsize::new(0);
    let open = || open_counting(&path, &opens);

    assert_eq!(
        state
            .write_envelope_lazy(open, &assistant_env(1, "m1", "already persisted"))
            .unwrap(),
        Some(0)
    );
    let len_before = std::fs::metadata(&path).expect("meta").len();
    assert_eq!(state.flush_pending_and_close(open).unwrap(), None);
    assert_eq!(std::fs::metadata(&path).expect("meta").len(), len_before);
    assert_eq!(opens.load(Ordering::SeqCst), 1);

    assert!(state
        .write_envelope_lazy(open, &turn_started_env(2))
        .unwrap()
        .is_some());
    assert_eq!(opens.load(Ordering::SeqCst), 2);
}
