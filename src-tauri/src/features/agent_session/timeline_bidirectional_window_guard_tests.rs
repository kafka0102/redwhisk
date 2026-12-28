use std::fs::{self, OpenOptions};
use std::io::{Seek, SeekFrom, Write};

use super::timeline_bidirectional_window_tests::{model, msg, msg_ids, write_events};
use crate::features::agent_session::session_log_chunked_gzip::{
    read_chunk_index, with_atomic_chunked_gzip_writer,
};
use crate::features::agent_session::session_log_window::take_last_prefix_probe_bytes;
use crate::features::agent_session::timeline_filter::{
    validate_timeline_input, TimelineQueryOptions, PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES,
    PREFIX_HEADER_PROBE_BYTES, RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES, TIMELINE_PAGE_MAX_BYTES,
    TIMELINE_PAGE_MAX_ITEMS, TIMELINE_PAGE_MAX_TOOL_CALLS,
};
use crate::features::agent_session::timeline_window_replay::{
    read_timeline_window, TimelineWindowMode,
};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::agent_session_timeline::{ReadAgentTimelineInput, TimelineViewScope};
use crate::types::errors::CommandErrorCode;

fn env(seq: u64, event: AgentStreamEvent) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 644,
        seq,
        epoch: "e-644".into(),
        event,
        log_offset: None,
    }
}

fn tl(seq: u64, ts: i64, item: AgentTimelineItem) -> AgentStreamEventEnvelope {
    let event = AgentStreamEvent::Timeline {
        item,
        turn_id: Some("turn-1".into()),
        seq,
        timestamp: ts,
    };
    env(seq, event)
}

fn effort(seq: u64, value: Option<&str>) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::EffortChanged {
            effort: value.map(str::to_string),
        },
    )
}

fn reasoning_ts(
    seq: u64,
    ts: i64,
    text: &str,
    duration_ms: Option<u64>,
) -> AgentStreamEventEnvelope {
    tl(
        seq,
        ts,
        AgentTimelineItem::Reasoning {
            text: text.to_string().into(),
            duration_ms,
            subagent_id: None,
        },
    )
}

fn sub_tool(
    seq: u64,
    call_id: &str,
    name: &str,
    detail: ToolCallDetail,
) -> AgentStreamEventEnvelope {
    tl(
        seq,
        seq as i64 * 10,
        AgentTimelineItem::ToolCall {
            call_id: call_id.into(),
            name: name.into(),
            detail,
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: Some("sub-1".into()),
        },
    )
}

fn reasoning_texts(items: &[crate::types::agent_session::TimelineHistoryItem]) -> Vec<&str> {
    items
        .iter()
        .filter_map(|e| match &e.item {
            AgentTimelineItem::Reasoning { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn shell_detail(cmd: &str, out: &str) -> ToolCallDetail {
    ToolCallDetail::Shell {
        command: cmd.into(),
        output: Some(out.into()),
        exit_code: Some(0),
    }
}

fn unknown_detail(inp: Option<&str>, out: &str) -> ToolCallDetail {
    ToolCallDetail::Unknown {
        raw_input: inp.map(str::to_string),
        raw_output: Some(out.into()),
    }
}

#[test]
fn reverse_duplicate_subagent_tool_call_merges_summary_without_resurrecting_body() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/dup-sub-tool.jsonl");
    write_events(
        &p,
        &[
            sub_tool(
                1,
                "shell-dup",
                "bash_exec",
                shell_detail("cargo test", "OLD_SHELL_BODY"),
            ),
            sub_tool(2, "shell-dup", "tool", shell_detail("", "NEW_SHELL_BODY")),
            sub_tool(
                3,
                "unk-dup",
                "custom_mcp",
                unknown_detail(Some(r#"{"q":"rs"}"#), "OLD_RAW_OUTPUT"),
            ),
            sub_tool(4, "unk-dup", "tool", unknown_detail(None, "NEW_RAW_OUTPUT")),
        ],
    );

    let all_opts = TimelineQueryOptions {
        view_scope: TimelineViewScope::All,
        ..Default::default()
    };
    let (h, reset) =
        read_timeline_window(&p, TimelineWindowMode::Open, &all_opts, false, true).unwrap();
    assert!(!reset && h.items.len() == 2);

    let shell = h
        .items
        .iter()
        .find_map(|e| match &e.item {
            AgentTimelineItem::ToolCall {
                call_id,
                name,
                detail:
                    ToolCallDetail::Shell {
                        command, output, ..
                    },
                ..
            } if call_id == "shell-dup" => Some((name, command, output)),
            _ => None,
        })
        .expect("merged shell tool call");
    assert_eq!(shell.0, "bash_exec");
    assert_eq!(shell.1, "cargo test");
    assert_eq!(shell.2, &None, "stripped shell output must not resurrect");

    let unk = h
        .items
        .iter()
        .find_map(|e| match &e.item {
            AgentTimelineItem::ToolCall {
                call_id,
                name,
                detail:
                    ToolCallDetail::Unknown {
                        raw_input,
                        raw_output,
                    },
                ..
            } if call_id == "unk-dup" => Some((name, raw_input, raw_output)),
            _ => None,
        })
        .expect("merged unknown tool call");
    assert_eq!(unk.0, "custom_mcp");
    assert_eq!(unk.1.as_deref(), Some(r#"{"q":"rs"}"#));
    assert_eq!(unk.2, &None, "stripped raw_output must not resurrect");
}

#[test]
fn after_window_enforces_max_bytes_on_assistant_snapshots_with_single_item_floor() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/after-bytes.jsonl");
    let chunk = "a".repeat(500 * 1024);
    let mut events = vec![msg(1, "anchor", "start", None)];
    events.extend((0..6u64).map(|i| msg(i + 2, &format!("big-{i}"), &chunk, None)));
    let offs = write_events(&p, &events);
    let opts = TimelineQueryOptions::default();

    let (h, reset) =
        read_timeline_window(&p, TimelineWindowMode::After(offs[0]), &opts, false, true).unwrap();
    assert!(
        !reset && h.has_later,
        "after window must truncate at max_bytes"
    );
    assert_eq!(msg_ids(&h.items), vec!["big-0", "big-1", "big-2", "big-3"]);

    let huge = dir.path().join("runtime/project-1/after-single-huge.jsonl");
    let huge_body = "z".repeat(TIMELINE_PAGE_MAX_BYTES as usize + 4096);
    let huge_offs = write_events(
        &huge,
        &[
            msg(1, "anchor", "start", None),
            msg(2, "huge-0", &huge_body, None),
        ],
    );
    let (hh, hreset) = read_timeline_window(
        &huge,
        TimelineWindowMode::After(huge_offs[0]),
        &opts,
        false,
        true,
    )
    .unwrap();
    assert!(!hreset && !hh.has_later);
    assert_eq!(msg_ids(&hh.items), vec!["huge-0"]);
}

#[test]
fn archive_probes_tail_when_effort_missing_and_skips_early_chunked_gzip_chunks() {
    let dir = tempfile::tempdir().unwrap();
    let plain = dir
        .path()
        .join("archive/project-1/model-head-effort-tail.jsonl");
    let pad = "p".repeat(5 * 1024 * 1024);
    write_events(
        &plain,
        &[
            model(1, "m-head"),
            msg(2, "pad-0", &pad, None),
            effort(3, Some("high")),
            msg(4, "between", "mid", None),
            msg(5, "tail-last", "done", None),
        ],
    );
    let opts = TimelineQueryOptions {
        view_scope: TimelineViewScope::Main,
        max_items: 1,
        ..Default::default()
    };
    let (ph, _) = read_timeline_window(&plain, TimelineWindowMode::Open, &opts, true, false)
        .expect("plain archive open");
    let probed = take_last_prefix_probe_bytes();
    assert_eq!(ph.model.as_deref(), Some("m-head"));
    assert_eq!(ph.effort.as_deref(), Some("high"));
    assert!(
        probed <= PREFIX_HEADER_PROBE_BYTES + PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES,
        "probe exceeded budget: {probed}"
    );

    // Split padding into small lines so chunked gzip emits many 256 KiB chunks.
    let small_pad = "q".repeat(16 * 1024);
    let mut gz_events = vec![model(1, "m-head-gz")];
    gz_events.extend((0..380u64).map(|i| msg(i + 2, &format!("p-{i}"), &small_pad, None)));
    gz_events.push(effort(400, Some("xhigh")));
    gz_events.push(msg(401, "between-gz", "mid", None));
    gz_events.push(msg(402, "tail-gz", "end", None));

    let src_plain = dir.path().join("archive/project-1/gz-src.jsonl");
    write_events(&src_plain, &gz_events);
    let raw = fs::read(&src_plain).unwrap();
    let chunked = dir.path().join("archive/project-1/chunked-skip.jsonl.gz");
    with_atomic_chunked_gzip_writer(&chunked, |e| e, |w| w.write_all(&raw)).unwrap();

    // Corrupt a chunk strictly between header probe (64 KiB) and tail probe (window_start - 4 MiB).
    let mut f = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&chunked)
        .unwrap();
    let index = read_chunk_index(&mut f).unwrap().expect("chunk index");
    let tail_floor =
        (index.total_uncompressed_bytes - 1024).saturating_sub(PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES);
    let victim = index
        .chunks
        .iter()
        .find(|c| {
            c.uncompressed_offset >= PREFIX_HEADER_PROBE_BYTES
                && c.uncompressed_offset + c.uncompressed_len < tail_floor
        })
        .expect("middle chunk outside header and tail probe ranges");
    f.seek(SeekFrom::Start(victim.compressed_offset + 12))
        .unwrap();
    f.write_all(&[0xff; 64]).unwrap();
    f.flush().unwrap();
    drop(f);

    let (gh, _) = read_timeline_window(&chunked, TimelineWindowMode::Open, &opts, true, false)
        .expect("chunked archive must not decompress skipped middle chunk");
    assert_eq!(gh.model.as_deref(), Some("m-head-gz"));
    assert_eq!(gh.effort.as_deref(), Some("xhigh"));
}

#[test]
fn validate_timeline_input_accepts_valid_scopes_and_bounds_and_keeps_errors() {
    let base = ReadAgentTimelineInput {
        project_id: 1,
        session_id: 2,
        since_log_offset: None,
        before_log_offset: None,
        after_log_offset: None,
        view_scope: None,
        subagent_id: None,
        max_bytes: None,
        max_items: None,
    };
    let defaults = (
        TIMELINE_PAGE_MAX_ITEMS,
        TIMELINE_PAGE_MAX_TOOL_CALLS,
        TIMELINE_PAGE_MAX_BYTES,
    );

    let all_ok = validate_timeline_input(&ReadAgentTimelineInput {
        view_scope: Some(TimelineViewScope::All),
        ..base.clone()
    })
    .expect("all + none");
    assert_eq!(
        (all_ok.view_scope, all_ok.subagent_id),
        (TimelineViewScope::All, None)
    );
    assert_eq!(
        (all_ok.max_items, all_ok.max_tool_calls, all_ok.max_bytes),
        defaults
    );

    let main_ok = validate_timeline_input(&ReadAgentTimelineInput {
        view_scope: Some(TimelineViewScope::Main),
        ..base.clone()
    })
    .expect("main + none");
    assert_eq!(
        (main_ok.view_scope, main_ok.subagent_id),
        (TimelineViewScope::Main, None)
    );

    let sub_ok = validate_timeline_input(&ReadAgentTimelineInput {
        view_scope: Some(TimelineViewScope::Subagent),
        subagent_id: Some(" sub-1 ".into()),
        ..base.clone()
    })
    .expect("subagent + id");
    assert_eq!(
        (sub_ok.view_scope, sub_ok.subagent_id.as_deref()),
        (TimelineViewScope::Subagent, Some("sub-1"))
    );

    assert!(validate_timeline_input(&ReadAgentTimelineInput {
        before_log_offset: Some(100),
        ..base.clone()
    })
    .is_ok());
    assert!(validate_timeline_input(&ReadAgentTimelineInput {
        after_log_offset: Some(100),
        ..base.clone()
    })
    .is_ok());

    let missing_sub = validate_timeline_input(&ReadAgentTimelineInput {
        view_scope: Some(TimelineViewScope::Subagent),
        subagent_id: Some("   ".into()),
        ..base.clone()
    })
    .expect_err("subagent requires id");
    assert_eq!(
        missing_sub.code,
        CommandErrorCode::AgentSessionValidationFailed
    );

    let both_bounds = validate_timeline_input(&ReadAgentTimelineInput {
        before_log_offset: Some(10),
        after_log_offset: Some(20),
        ..base
    })
    .expect_err("before and after are mutually exclusive");
    assert_eq!(
        both_bounds.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
}

#[test]
fn large_runtime_reasoning_byte_budget_keeps_only_newest_in_both_directions() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/reasoning-bytes.jsonl");
    let pad = "p".repeat(RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES as usize);
    let r_old = format!("OLD-{}", "r".repeat(600 * 1024));
    let r_new = format!("NEW-{}", "n".repeat(600 * 1024));
    let offs = write_events(
        &p,
        &[
            msg(1, "pad", &pad, None),
            reasoning_ts(2, 100, &r_old, Some(10)),
            msg(3, "mid", "m1", None),
            reasoning_ts(4, 200, &r_new, Some(20)),
            msg(5, "end", "m2", None),
        ],
    );
    let opts = TimelineQueryOptions::default();

    let (open_h, _) =
        read_timeline_window(&p, TimelineWindowMode::Open, &opts, false, true).unwrap();
    assert!(open_h.reasoning_omitted);
    let open_rs = reasoning_texts(&open_h.items);
    assert!(open_rs.len() == 1 && open_rs[0].starts_with("NEW-"));

    let (after_h, _) =
        read_timeline_window(&p, TimelineWindowMode::After(offs[0]), &opts, false, true).unwrap();
    assert!(after_h.reasoning_omitted);
    let after_rs = reasoning_texts(&after_h.items);
    assert!(after_rs.len() == 1 && after_rs[0].starts_with("NEW-"));
}

#[test]
fn consecutive_none_duration_reasoning_merges_and_backfills_duration_from_timestamps() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir
        .path()
        .join("runtime/project-1/reasoning-duration.jsonl");
    write_events(
        &p,
        &[
            reasoning_ts(1, 1000, "part-1", None),
            reasoning_ts(2, 1300, "part-2", None),
            tl(
                3,
                2500,
                AgentTimelineItem::AssistantMessage {
                    text: "answer".into(),
                    message_id: Some("ans-1".into()),
                    subagent_id: None,
                },
            ),
        ],
    );
    let (h, reset) = read_timeline_window(
        &p,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert!(!reset && h.items.len() == 2);
    match &h.items[0].item {
        AgentTimelineItem::Reasoning {
            text, duration_ms, ..
        } => {
            assert_eq!(text.as_str(), "part-2");
            assert_eq!(*duration_ms, Some(1500));
        }
        other => panic!("expected merged reasoning, got {other:?}"),
    }
}
