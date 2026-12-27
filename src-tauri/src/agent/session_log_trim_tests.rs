use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use super::{
    maybe_trim_after_write, trim_runtime_log_file_with_limits,
    RUNTIME_STRUCTURED_LOG_KEEP_TAIL_BYTES, RUNTIME_STRUCTURED_LOG_MAX_BYTES,
};
use crate::agent::session_log_coalesce::SnapshotLogState;
use crate::agent::session_log_handle::{MetadataSyncPolicy, PersistentLogFile};
use crate::features::agent_session::timeline::read_timeline_from_log_path_since;
use crate::types::agent_session_stream::{
    AgentPermissionRequest, AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
    PermissionKind, SubagentRosterStatus, ToolCallDetail, ToolCallStatus,
};

pub(super) fn env(seq: u64, event: AgentStreamEvent) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq,
        epoch: "epoch-1".to_string(),
        event,
        log_offset: None,
    }
}

pub(super) fn turn_started_env(seq: u64) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::TurnStarted {
            turn_id: Some(format!("turn-{seq}")),
        },
    )
}

pub(super) fn tool_call_env(seq: u64, output: &str) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id: format!("call-{seq}"),
                name: "shell".to_string(),
                detail: ToolCallDetail::Shell {
                    command: format!("echo {seq}"),
                    output: Some(output.to_string()),
                    exit_code: Some(0),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
            turn_id: Some("turn-1".to_string()),
            seq,
            timestamp: seq as i64,
        },
    )
}

pub(super) fn model_env(seq: u64, model_id: &str) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::ModelChanged {
            model_id: model_id.to_string(),
        },
    )
}

pub(super) fn effort_env(seq: u64, effort: Option<&str>) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::EffortChanged {
            effort: effort.map(str::to_string),
        },
    )
}

pub(super) fn roster_env(
    seq: u64,
    id: &str,
    status: SubagentRosterStatus,
) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::SubagentRoster {
                subagent_id: id.to_string(),
                status,
            },
            turn_id: Some("turn-1".to_string()),
            seq,
            timestamp: seq as i64,
        },
    )
}

fn perm_req_env(seq: u64, id: &str) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::PermissionRequested {
            request: AgentPermissionRequest {
                id: id.to_string(),
                turn_id: Some("turn-1".to_string()),
                kind: PermissionKind::Tool,
                title: Some(format!("Approve {id}")),
                description: None,
                actions: Vec::new(),
            },
        },
    )
}

fn perm_res_env(seq: u64, id: &str) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::PermissionResolved {
            request_id: id.to_string(),
            resolution: "allow".to_string(),
        },
    )
}

fn write_jsonl(path: &Path, events: &[AgentStreamEventEnvelope]) -> Vec<u64> {
    let mut body = String::new();
    let offsets = events
        .iter()
        .map(|e| {
            let offset = body.len() as u64;
            body.push_str(&serde_json::to_string(e).expect("serialize envelope"));
            body.push('\n');
            offset
        })
        .collect();
    fs::write(path, body).expect("write jsonl");
    offsets
}

pub(super) fn read_all_envelopes(path: &Path) -> Vec<AgentStreamEventEnvelope> {
    let raw = fs::read_to_string(path).expect("read jsonl");
    raw.lines()
        .map(|line| serde_json::from_str(line).expect("every line must be valid JSON envelope"))
        .collect()
}

pub(super) fn read_envelope_at(path: &Path, offset: u64) -> AgentStreamEventEnvelope {
    let mut file = File::open(path).expect("open for read");
    file.seek(SeekFrom::Start(offset)).expect("seek offset");
    let mut line = String::new();
    let read = BufReader::new(file)
        .read_line(&mut line)
        .expect("read line");
    assert!(read > 0, "expected line at offset {offset}");
    serde_json::from_str(line.trim_end()).expect("valid JSON envelope at offset")
}

fn open_counting(path: &Path, opens: &AtomicUsize) -> std::io::Result<File> {
    opens.fetch_add(1, Ordering::SeqCst);
    OpenOptions::new().create(true).write(true).open(path)
}

pub(super) fn state_for_path(path: &Path) -> SnapshotLogState {
    let mut state = SnapshotLogState::default();
    state.reset_for_path(path.to_string_lossy().into_owned());
    state
}

#[test]
fn ac07_trim_runtime_log_constants_and_skip_when_at_or_below_limit() {
    assert_eq!(RUNTIME_STRUCTURED_LOG_MAX_BYTES, 32 * 1024 * 1024);
    assert_eq!(RUNTIME_STRUCTURED_LOG_KEEP_TAIL_BYTES, 16 * 1024 * 1024);

    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("small.jsonl");
    write_jsonl(&path, &[turn_started_env(1), tool_call_env(2, "ok")]);
    let exact_len = fs::metadata(&path).expect("meta").len();

    assert!(!trim_runtime_log_file_with_limits(&path, exact_len, exact_len / 2).expect("exact"));
    assert!(!trim_runtime_log_file_with_limits(&path, exact_len + 100, exact_len / 2).expect("gt"));
    assert_eq!(fs::metadata(&path).expect("meta after").len(), exact_len);

    let missing_err =
        trim_runtime_log_file_with_limits(&dir.path().join("missing.jsonl"), 1024, 512);
    assert!(missing_err.is_err());
}

#[test]
fn ac07_trim_runtime_log_preserves_compact_summary_and_valid_tail_lines() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("oversize.jsonl");
    let mut events = vec![
        model_env(1, "old-model"),
        effort_env(2, Some("low")),
        roster_env(3, "sub-done", SubagentRosterStatus::Running),
        roster_env(4, "sub-done", SubagentRosterStatus::Ended),
        roster_env(5, "sub-live", SubagentRosterStatus::Running),
        perm_req_env(6, "perm-done"),
        perm_res_env(7, "perm-done"),
        perm_req_env(8, "perm-live"),
        perm_req_env(9, "perm-live"),
        model_env(10, "latest-model"),
        effort_env(11, Some("high")),
    ];
    let pad = "p".repeat(512);
    for seq in 12..=32 {
        events.push(tool_call_env(seq, &pad));
    }
    write_jsonl(&path, &events);
    let max_bytes = 8 * 1024;
    let keep_tail = 3 * 1024;
    assert!(fs::metadata(&path).expect("meta").len() > max_bytes);

    let trimmed = trim_runtime_log_file_with_limits(&path, max_bytes, keep_tail).expect("trim");
    assert!(trimmed, "file over max_bytes must be trimmed");

    let new_len = fs::metadata(&path).expect("trimmed meta").len();
    assert!(
        new_len < max_bytes,
        "trimmed len {new_len} must be < {max_bytes}"
    );
    let leftovers: Vec<_> = fs::read_dir(dir.path())
        .expect("read dir")
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().contains(".trim."))
        .collect();
    assert!(leftovers.is_empty(), "temp trim files must be cleaned up");

    let envs = read_all_envelopes(&path);
    let body = fs::read_to_string(&path).expect("read trimmed");
    assert!(body.contains("latest-model"));
    assert!(!body.contains("old-model"));
    assert!(body.contains("\"effort\":\"high\""));
    assert!(!body.contains("\"effort\":\"low\""));
    assert!(body.contains("sub-live"));
    assert!(!body.contains("sub-done"));
    assert!(body.contains("perm-live"));
    assert!(!body.contains("perm-done"));
    let perm_live_count = envs
        .iter()
        .filter(|e| {
            matches!(&e.event, AgentStreamEvent::PermissionRequested { request } if request.id == "perm-live")
        })
        .count();
    assert_eq!(
        perm_live_count, 1,
        "duplicate pending permission must be deduplicated"
    );
    assert_eq!(
        envs.last().map(|e| e.seq),
        Some(32),
        "latest tail line must be retained"
    );
    assert!(
        !envs.iter().any(|e| e.seq == 12),
        "early bulky prefix line must be trimmed away"
    );
}

#[test]
fn ac07_trim_runtime_log_keeps_boundary_state_effort_none_and_single_huge_line() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("boundary.jsonl");
    let events = vec![
        effort_env(1, Some("high")),
        effort_env(2, None),
        model_env(3, "boundary-model"),
        tool_call_env(4, &"z".repeat(4 * 1024)),
    ];
    let offsets = write_jsonl(&path, &events);
    let crlf_body = fs::read_to_string(&path)
        .expect("read boundary")
        .replace('\n', "\r\n");
    fs::write(&path, crlf_body).expect("write crlf boundary");
    let total = fs::metadata(&path).expect("meta").len();
    // Choose keep_tail so raw_tail_start lands inside event 3 (boundary-model).
    let inside_model = offsets[2] + 7;
    let keep_tail = total - inside_model;
    assert!(trim_runtime_log_file_with_limits(&path, total - 1, keep_tail).expect("trim"));
    let envs = read_all_envelopes(&path);
    assert!(envs.iter().any(|e| matches!(
        &e.event,
        AgentStreamEvent::ModelChanged { model_id } if model_id == "boundary-model"
    )));
    assert!(envs
        .iter()
        .any(|e| matches!(&e.event, AgentStreamEvent::EffortChanged { effort: None })));

    // Single line without trailing newline exceeding keep_tail leaves empty tail safely.
    let huge_path = dir.path().join("single-huge.jsonl");
    let huge = serde_json::to_string(&tool_call_env(1, &"h".repeat(6 * 1024))).expect("json");
    fs::write(&huge_path, huge).expect("write single line");
    assert!(trim_runtime_log_file_with_limits(&huge_path, 4 * 1024, 1024).expect("trim huge"));
    assert_eq!(fs::metadata(&huge_path).expect("meta").len(), 0);
}

#[test]
fn ac07_snapshot_log_state_auto_trims_and_resets_handle() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("autotrim.jsonl");
    let mut state = state_for_path(&path);
    state.set_trim_limits(4 * 1024, 1024);
    let opens = AtomicUsize::new(0);
    let open = || open_counting(&path, &opens);

    state
        .write_envelope_lazy(open, &model_env(1, "persisted-model"))
        .expect("model");
    let pad = "q".repeat(700);
    for seq in 2..=12 {
        state
            .write_envelope_lazy(open, &tool_call_env(seq, &pad))
            .expect("tool call");
    }
    let trimmed_len = fs::metadata(&path).expect("meta").len();
    assert!(
        trimmed_len < 4 * 1024,
        "auto-trim must keep file below limit"
    );
    let opens_before_next = opens.load(Ordering::SeqCst);
    assert!(
        opens_before_next >= 2,
        "handle reset must reopen after trim"
    );

    let next_offset = state
        .write_envelope_lazy(open, &turn_started_env(99))
        .expect("write after trim")
        .expect("offset");
    assert_eq!(next_offset, trimmed_len);
    let body = fs::read_to_string(&path).expect("read");
    assert!(body.contains("persisted-model"));
    assert_eq!(read_envelope_at(&path, next_offset).seq, 99);
}

#[cfg(unix)]
#[test]
fn ac07_preflight_cursor_returns_reset_required_when_inode_changes_within_new_file_len() {
    for case in ["zero", "aligned_mid", "eof"] {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("inode-swap.jsonl");
        write_jsonl(&path, &[model_env(1, "old-m"), turn_started_env(2)]);
        let (initial, reset) =
            read_timeline_from_log_path_since(path.to_str().expect("utf8"), None).expect("initial");
        assert!(!reset);
        assert_eq!(initial.model.as_deref(), Some("old-m"));

        let tmp = dir.path().join("inode-swap.tmp");
        let new_offsets = write_jsonl(
            &tmp,
            &[
                model_env(1, "new-m"),
                tool_call_env(2, &"n".repeat(512)),
                turn_started_env(3),
            ],
        );
        fs::rename(&tmp, &path).expect("rename swap");
        let new_len = fs::metadata(&path).expect("new meta").len();
        let cursor = match case {
            "zero" => 0,
            "aligned_mid" => new_offsets[1],
            _ => new_len,
        };
        assert!(cursor <= new_len);

        let (history, is_reset) =
            read_timeline_from_log_path_since(path.to_str().expect("utf8"), Some(cursor))
                .expect("read after swap");
        assert!(
            is_reset,
            "inode change must return ResetRequired for case={case} cursor={cursor} <= new_len={new_len}"
        );
        assert!(history.items.is_empty());

        let (reloaded, reset_after) =
            read_timeline_from_log_path_since(path.to_str().expect("utf8"), None).expect("reload");
        assert!(!reset_after);
        assert_eq!(reloaded.model.as_deref(), Some("new-m"));
    }
}

#[test]
fn maybe_trim_after_write_resets_stale_handle_when_file_externally_shrunk() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("external-shrink.jsonl");
    let path_str = path.to_str().expect("utf8 path");
    let mut handle = PersistentLogFile::default();
    handle.set_metadata_sync_policy(MetadataSyncPolicy {
        interval: Duration::from_secs(60),
        max_writes_between_syncs: 64,
    });
    let open = || OpenOptions::new().create(true).write(true).open(&path);
    let t0 = Instant::now();
    let max_bytes = 2 * 1024;

    handle
        .append_envelope_at(
            Some(path_str),
            open,
            &tool_call_env(1, &"x".repeat(3 * 1024)),
            t0,
        )
        .expect("seed oversize log");
    assert!(handle.current_offset() > max_bytes);

    let shrunk_env = model_env(2, "after-shrink");
    write_jsonl(&path, &[shrunk_env]);
    let real_eof = fs::metadata(&path).expect("shrunk meta").len();
    assert!(real_eof <= max_bytes);

    maybe_trim_after_write(Some(path_str), &mut handle, Some((max_bytes, 1024)));

    let next_offset = handle
        .append_envelope_at(Some(path_str), open, &turn_started_env(3), t0)
        .expect("append after external shrink");
    assert_eq!(
        next_offset, real_eof,
        "handle must reset after Ok(false) trim check and align next write to real EOF"
    );
    let envs = read_all_envelopes(&path);
    assert_eq!(envs.len(), 2);
    assert_eq!(envs[0].seq, 2);
    assert_eq!(envs[1].seq, 3);
}
