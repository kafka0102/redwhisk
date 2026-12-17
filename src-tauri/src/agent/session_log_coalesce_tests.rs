use super::{SnapshotLogState, SNAPSHOT_PERSIST_STRIDE};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::sync::atomic::{AtomicUsize, Ordering};

fn open_temp_log() -> (tempfile::TempDir, std::path::PathBuf, File) {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("session.jsonl");
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&path)
        .expect("open");
    (dir, path, file)
}

fn assistant(seq: u64, text: &str) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                text: text.into(),
                message_id: Some("same".to_string()),
                subagent_id: Some("child".to_string()),
            },
            turn_id: Some("turn".to_string()),
            seq,
            timestamp: seq as i64,
        },
        log_offset: None,
    }
}

fn turn_started(seq: u64) -> AgentStreamEventEnvelope {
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

#[test]
fn repeated_assistant_snapshots_do_not_append_every_frame() {
    let (_dir, path, mut file) = open_temp_log();
    let mut state = SnapshotLogState::default();
    let frames = 40;
    for index in 1..=frames {
        let text = "a".repeat(index * 1_000);
        state
            .write_envelope(&mut file, &assistant(index as u64, &text))
            .expect("write");
    }
    let written = file.metadata().expect("meta").len();
    let all_frames = (1..=frames).map(|index| index * 1_000).sum::<usize>();
    assert!(
        written < (all_frames / 4) as u64,
        "log grew to {written} bytes across {frames} snapshots (naive sum {all_frames})"
    );
    let body = std::fs::read_to_string(&path).expect("read");
    let lines = body.lines().count();
    assert!(lines <= 4, "persisted {lines} snapshot lines");
    assert!(
        body.contains(&"a".repeat(SNAPSHOT_PERSIST_STRIDE)),
        "missing a persisted stride"
    );
}

#[test]
fn following_event_flushes_the_latest_snapshot() {
    let (_dir, path, mut file) = open_temp_log();
    let mut state = SnapshotLogState::default();
    state
        .write_envelope(&mut file, &assistant(1, "\u{77ed}\u{56de}\u{590d}"))
        .expect("snapshot");
    state
        .write_envelope(&mut file, &turn_started(2))
        .expect("turn");
    let body = std::fs::read_to_string(&path).expect("read");
    assert!(body.contains("\u{77ed}\u{56de}\u{590d}"), "{body}");
    assert!(body.contains("turn_started"), "{body}");
}

#[test]
fn oversize_shell_tool_output_is_truncated_to_64kib_with_notice() {
    const MAX_TOOL_PAYLOAD_BYTES: usize = 64 * 1024;
    let (_dir, path, mut file) = open_temp_log();
    let mut state = SnapshotLogState::default();
    let big_output = format!("HEAD-{}-TAIL", "x".repeat(90 * 1024));
    let envelope = AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq: 1,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id: "call-1".to_string(),
                name: "shell".to_string(),
                detail: ToolCallDetail::Shell {
                    command: "cat huge.log".to_string(),
                    output: Some(big_output),
                    exit_code: Some(0),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
            turn_id: Some("turn".to_string()),
            seq: 1,
            timestamp: 1,
        },
        log_offset: None,
    };
    let offset = state
        .write_envelope(&mut file, &envelope)
        .expect("write")
        .expect("offset");
    assert_eq!(offset, 0);

    let line = std::fs::read_to_string(&path).expect("read");
    let persisted: AgentStreamEventEnvelope =
        serde_json::from_str(line.trim_end()).expect("parse persisted line");
    match persisted.event {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::ToolCall {
                    detail:
                        ToolCallDetail::Shell {
                            output: Some(out), ..
                        },
                    ..
                },
            ..
        } => {
            assert!(
                out.len() <= MAX_TOOL_PAYLOAD_BYTES,
                "persisted shell output length {} exceeds {}",
                out.len(),
                MAX_TOOL_PAYLOAD_BYTES
            );
            assert!(
                out.contains("truncated"),
                "missing truncation notice: {out}"
            );
            assert!(out.starts_with("HEAD-"), "lost head context");
            assert!(out.ends_with("-TAIL"), "lost tail context");
        }
        other => panic!("unexpected persisted event: {other:?}"),
    }
}

#[test]
fn oversize_unknown_payloads_and_multibyte_utf8_truncate_safely_with_accurate_offsets() {
    const MAX_TOOL_PAYLOAD_BYTES: usize = 64 * 1024;
    let (_dir, path, mut file) = open_temp_log();
    let mut state = SnapshotLogState::default();

    // 1 字节前缀 + 3 字节中文重复，使头尾切分点落在多字节字符中间
    let chinese_input = format!("a{}", "\u{4e2d}".repeat(30_000));
    let chinese_output = format!("ab{}", "\u{6587}".repeat(30_000));
    let unknown_env = AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq: 1,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id: "call-u".to_string(),
                name: "custom_mcp".to_string(),
                detail: ToolCallDetail::Unknown {
                    raw_input: Some(chinese_input),
                    raw_output: Some(chinese_output),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
            turn_id: Some("turn".to_string()),
            seq: 1,
            timestamp: 1,
        },
        log_offset: None,
    };
    let off1 = state
        .write_envelope(&mut file, &unknown_env)
        .expect("write unknown")
        .expect("offset 1");

    // 非截尾变体（如 Plan）超限保持原样，且偏移可精确回读
    let huge_plan = "P".repeat(80 * 1024);
    let plan_env = AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq: 2,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id: "call-p".to_string(),
                name: "plan".to_string(),
                detail: ToolCallDetail::Plan {
                    text: huge_plan.clone(),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
            turn_id: Some("turn".to_string()),
            seq: 2,
            timestamp: 2,
        },
        log_offset: None,
    };
    let off2 = state
        .write_envelope(&mut file, &plan_env)
        .expect("write plan")
        .expect("offset 2");

    // 恰好 64 KiB 的 Shell output 原样保留
    let exact_shell = "S".repeat(MAX_TOOL_PAYLOAD_BYTES);
    let exact_env = AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq: 3,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id: "call-s".to_string(),
                name: "shell".to_string(),
                detail: ToolCallDetail::Shell {
                    command: "echo ok".to_string(),
                    output: Some(exact_shell.clone()),
                    exit_code: Some(0),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
            turn_id: Some("turn".to_string()),
            seq: 3,
            timestamp: 3,
        },
        log_offset: None,
    };
    let off3 = state
        .write_envelope(&mut file, &exact_env)
        .expect("write exact shell")
        .expect("offset 3");

    let mut reader_file = OpenOptions::new().read(true).open(&path).expect("reopen");
    let read_at = |f: &mut std::fs::File, offset: u64| -> AgentStreamEventEnvelope {
        f.seek(SeekFrom::Start(offset)).expect("seek");
        let mut line = String::new();
        BufReader::new(f).read_line(&mut line).expect("read_line");
        serde_json::from_str(line.trim_end()).expect("parse")
    };

    let p1 = read_at(&mut reader_file, off1);
    match p1.event {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::ToolCall {
                    detail:
                        ToolCallDetail::Unknown {
                            raw_input: Some(ri),
                            raw_output: Some(ro),
                        },
                    ..
                },
            ..
        } => {
            assert!(ri.len() <= MAX_TOOL_PAYLOAD_BYTES);
            assert!(ro.len() <= MAX_TOOL_PAYLOAD_BYTES);
            assert!(ri.contains("... [truncated ") && ri.contains(" bytes] ..."));
            assert!(ro.contains("... [truncated ") && ro.contains(" bytes] ..."));
            assert!(ri.starts_with('a') && ri.ends_with('\u{4e2d}'));
            assert!(ro.starts_with("ab") && ro.ends_with('\u{6587}'));
        }
        other => panic!("unexpected p1: {other:?}"),
    }

    let p2 = read_at(&mut reader_file, off2);
    match p2.event {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::ToolCall {
                    detail: ToolCallDetail::Plan { text },
                    ..
                },
            ..
        } => {
            assert_eq!(text.len(), huge_plan.len());
        }
        other => panic!("unexpected p2: {other:?}"),
    }

    let p3 = read_at(&mut reader_file, off3);
    match p3.event {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::ToolCall {
                    detail:
                        ToolCallDetail::Shell {
                            output: Some(o), ..
                        },
                    ..
                },
            ..
        } => {
            assert_eq!(o, exact_shell);
        }
        other => panic!("unexpected p3: {other:?}"),
    }
}

fn reasoning_envelope(seq: u64, text: &str, duration_ms: Option<u64>) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning {
                text: text.into(),
                duration_ms,
                subagent_id: None,
            },
            turn_id: Some("turn".to_string()),
            seq,
            timestamp: seq as i64 * 1000,
        },
        log_offset: None,
    }
}

fn tool_call_envelope(seq: u64) -> AgentStreamEventEnvelope {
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
            timestamp: seq as i64 * 1000,
        },
        log_offset: None,
    }
}

const THINKING: &str = "\u{601d}\u{8003}\u{4e2d}";

#[test]
fn settled_same_length_reasoning_is_persisted_instead_of_coalesced() {
    let (_dir, path, mut file) = open_temp_log();
    let mut state = SnapshotLogState::default();

    state
        .write_envelope(&mut file, &reasoning_envelope(1, THINKING, None))
        .expect("write pending reasoning");
    state
        .write_envelope(&mut file, &reasoning_envelope(2, THINKING, Some(1500)))
        .expect("write settled reasoning");
    state
        .write_envelope(&mut file, &tool_call_envelope(3))
        .expect("write tool call");

    let body = std::fs::read_to_string(&path).expect("read");
    let lines: Vec<&str> = body.lines().collect();
    assert_eq!(lines.len(), 3, "expected 3 lines in jsonl, got:\n{body}");
    assert!(
        body.contains("\"durationMs\":1500"),
        "settled reasoning with durationMs missing from jsonl:\n{body}"
    );
}

#[test]
fn repeated_unsettled_same_length_reasoning_is_still_coalesced() {
    let (_dir, path, mut file) = open_temp_log();
    let mut state = SnapshotLogState::default();

    state
        .write_envelope(&mut file, &reasoning_envelope(1, THINKING, None))
        .expect("write first unsettled reasoning");
    state
        .write_envelope(&mut file, &reasoning_envelope(2, THINKING, None))
        .expect("write duplicate unsettled reasoning");
    state
        .write_envelope(&mut file, &tool_call_envelope(3))
        .expect("write tool call");

    let body = std::fs::read_to_string(&path).expect("read");
    let lines: Vec<&str> = body.lines().collect();
    assert_eq!(
        lines.len(),
        2,
        "duplicate unsettled reasoning should be skipped:\n{body}"
    );
    assert!(
        !body.contains("durationMs"),
        "unexpected durationMs:\n{body}"
    );
}

#[test]
fn already_settled_same_length_reasoning_is_still_coalesced() {
    let (_dir, path, mut file) = open_temp_log();
    let mut state = SnapshotLogState::default();

    state
        .write_envelope(&mut file, &reasoning_envelope(1, THINKING, Some(500)))
        .expect("write initial settled reasoning");
    state
        .write_envelope(&mut file, &reasoning_envelope(2, THINKING, Some(1500)))
        .expect("write second settled reasoning");
    state
        .write_envelope(&mut file, &tool_call_envelope(3))
        .expect("write tool call");

    let body = std::fs::read_to_string(&path).expect("read");
    let lines: Vec<&str> = body.lines().collect();
    assert_eq!(
        lines.len(),
        2,
        "already settled same-length reasoning should coalesce:\n{body}"
    );
    assert!(body.contains("\"durationMs\":500"), "{body}");
    assert!(!body.contains("\"durationMs\":1500"), "{body}");
}

#[test]
fn write_envelope_lazy_opens_once_on_first_write_and_reuses_handle() {
    let (_dir, path, _) = open_temp_log();
    let opens = AtomicUsize::new(0);
    let open = || {
        opens.fetch_add(1, Ordering::SeqCst);
        OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .open(&path)
    };
    let mut state = SnapshotLogState::default();
    assert_eq!(
        state.write_envelope_lazy(open, &assistant(1, "a")).unwrap(),
        Some(0)
    );
    assert_eq!(opens.load(Ordering::SeqCst), 1);

    opens.store(0, Ordering::SeqCst);
    assert_eq!(
        state
            .write_envelope_lazy(open, &assistant(2, "ab"))
            .unwrap(),
        None
    );
    assert_eq!(
        opens.load(Ordering::SeqCst),
        0,
        "stride 内跳过帧不应调用 open_file"
    );

    let big = "x".repeat(SNAPSHOT_PERSIST_STRIDE + 10);
    let big_offset = state
        .write_envelope_lazy(open, &assistant(3, &big))
        .unwrap()
        .unwrap();
    assert!(big_offset > 0);
    assert_eq!(opens.load(Ordering::SeqCst), 0, "stride 落盘应复用持久句柄");

    opens.store(0, Ordering::SeqCst);
    let turn_offset = state
        .write_envelope_lazy(open, &turn_started(4))
        .unwrap()
        .unwrap();
    assert!(turn_offset > big_offset);
    assert_eq!(opens.load(Ordering::SeqCst), 0, "新事件落盘应复用持久句柄");
}
