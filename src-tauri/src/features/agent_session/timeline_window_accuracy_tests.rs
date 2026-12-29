use std::fs;

use super::timeline_bidirectional_window_tests::{model, msg, msg_ids, shell_tool, write_events};
use crate::features::agent_session::session_log_gzip::write_gzip_atomic;
use crate::features::agent_session::timeline_filter::{
    validate_timeline_input, TimelineQueryOptions,
};
use crate::features::agent_session::timeline_window_replay::{
    read_timeline_window, TimelineWindowMode,
};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::agent_session_timeline::ReadAgentTimelineInput;

#[path = "timeline_window_accuracy_edge_tests.rs"]
mod edge;
#[path = "timeline_window_accuracy_regression_tests.rs"]
mod regression;

const EXPECTED_MAX_ITEMS: usize = 300;
const EXPECTED_MAX_BYTES: u64 = 8 * 1024 * 1024;
const EXPECTED_HOT_TOOLS: usize = 40;

pub(super) fn tl_event(seq: u64, ts: i64, item: AgentTimelineItem) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 662,
        seq,
        epoch: "e-662".to_string(),
        event: AgentStreamEvent::Timeline {
            item,
            turn_id: Some("turn-1".to_string()),
            seq,
            timestamp: ts,
        },
        log_offset: None,
    }
}

fn running_shell(seq: u64, id: &str, cmd: &str, out: &str) -> AgentStreamEventEnvelope {
    tl_event(
        seq,
        seq as i64 * 10,
        AgentTimelineItem::ToolCall {
            call_id: id.to_string(),
            name: "shell".to_string(),
            detail: ToolCallDetail::Shell {
                command: cmd.to_string(),
                output: Some(out.to_string()),
                exit_code: None,
            },
            status: ToolCallStatus::Running,
            error: None,
            subagent_id: None,
        },
    )
}

pub(super) fn tool_output<'a>(
    items: &'a [crate::types::agent_session::TimelineHistoryItem],
    call_id: &str,
) -> Option<&'a str> {
    items.iter().find_map(|entry| match &entry.item {
        AgentTimelineItem::ToolCall {
            call_id: id,
            detail: ToolCallDetail::Shell { output, .. },
            ..
        } if id == call_id => output.as_deref(),
        _ => None,
    })
}

pub(super) fn find_tool<'a>(
    items: &'a [crate::types::agent_session::TimelineHistoryItem],
    call_id: &str,
) -> &'a AgentTimelineItem {
    items
        .iter()
        .map(|entry| &entry.item)
        .find(
            |item| matches!(item, AgentTimelineItem::ToolCall { call_id: id, .. } if id == call_id),
        )
        .unwrap_or_else(|| panic!("missing tool call {call_id}"))
}

fn base_input(max_items: Option<usize>, max_bytes: Option<u64>) -> ReadAgentTimelineInput {
    ReadAgentTimelineInput {
        project_id: 1,
        session_id: 662,
        since_log_offset: None,
        before_log_offset: None,
        after_log_offset: None,
        view_scope: None,
        subagent_id: None,
        max_items,
        max_bytes,
    }
}

#[test]
fn validate_timeline_input_uses_new_budget_defaults_and_caps() {
    let default_opts = validate_timeline_input(&base_input(None, None)).unwrap();
    assert_eq!(default_opts.max_items, EXPECTED_MAX_ITEMS);
    assert_eq!(default_opts.max_bytes, EXPECTED_MAX_BYTES);

    let clamped =
        validate_timeline_input(&base_input(Some(9_999), Some(64 * 1024 * 1024))).unwrap();
    assert_eq!(clamped.max_items, EXPECTED_MAX_ITEMS);
    assert_eq!(clamped.max_bytes, EXPECTED_MAX_BYTES);

    let tightened = validate_timeline_input(&base_input(Some(25), Some(1024))).unwrap();
    assert_eq!(tightened.max_items, 25);
    assert_eq!(tightened.max_bytes, 1024);
}

#[test]
fn open_keeps_all_121_completed_tools_and_strips_cold_bodies_and_protects_running() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/open-121.jsonl");
    let mut events = vec![
        msg(1, "u-start", "start", None),
        running_shell(2, "c-0", "cmd-0", "old-running-output"),
        running_shell(3, "c-running-old", "cmd-run", "still-running"),
    ];
    for i in 0..121u64 {
        let ev = if i == 0 {
            tl_event(
                i + 4,
                (i + 4) as i64 * 10,
                AgentTimelineItem::ToolCall {
                    call_id: "c-0".to_string(),
                    name: String::new(),
                    detail: ToolCallDetail::Shell {
                        command: String::new(),
                        output: Some("out-0".to_string()),
                        exit_code: Some(0),
                    },
                    status: ToolCallStatus::Completed,
                    error: None,
                    subagent_id: None,
                },
            )
        } else {
            shell_tool(
                i + 4,
                &format!("c-{i}"),
                &format!("cmd-{i}"),
                &format!("out-{i}"),
                None,
            )
        };
        events.push(ev);
    }
    events.push(msg(200, "a-end", "done", None));
    write_events(&p, &events);

    let (h, reset) = read_timeline_window(
        &p,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert!(!reset && !h.has_earlier && !h.has_later);
    assert_eq!(h.items.len(), 124);
    assert_eq!(msg_ids(&h.items), vec!["u-start", "a-end"]);
    assert_eq!(
        tool_output(&h.items, "c-running-old"),
        Some("still-running")
    );
    assert_eq!(tool_output(&h.items, "c-0"), None);
    for i in 0..(121 - EXPECTED_HOT_TOOLS) {
        assert_eq!(
            tool_output(&h.items, &format!("c-{i}")),
            None,
            "cold tool c-{i} should be stripped"
        );
    }
    for i in (121 - EXPECTED_HOT_TOOLS)..121 {
        let id = format!("c-{i}");
        let expected = format!("out-{i}");
        assert_eq!(
            tool_output(&h.items, &id),
            Some(expected.as_str()),
            "hot tool {id} should keep output"
        );
    }
    match find_tool(&h.items, "c-0") {
        AgentTimelineItem::ToolCall {
            status,
            name,
            detail: ToolCallDetail::Shell {
                command, output, ..
            },
            ..
        } => {
            assert_eq!(*status, ToolCallStatus::Completed);
            assert_eq!(name, "shell");
            assert_eq!(command, "cmd-0");
            assert_eq!(output.as_deref(), None);
        }
        other => panic!("expected tool call, got {other:?}"),
    }
}

#[test]
fn after_evicts_cold_completed_tools_and_reclaims_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/after-evict.jsonl");
    let big_out = "b".repeat(220 * 1024);
    let mut events = vec![
        msg(1, "anchor", "anchor", None),
        running_shell(2, "c-0", "cmd-0", &big_out),
        running_shell(3, "c-running-cold", "cmd-run", "alive"),
    ];
    for i in 0..45u64 {
        let out = if !(5..40).contains(&i) {
            big_out.as_str()
        } else {
            "small-ok"
        };
        events.push(shell_tool(
            i + 4,
            &format!("c-{i}"),
            &format!("cmd-{i}"),
            out,
            None,
        ));
    }
    // Late duplicate for already-evicted cold tool must remain stripped.
    events.push(shell_tool(99, "c-0", "cmd-0", "late-body", None));
    let offs = write_events(&p, &events);
    let opts = TimelineQueryOptions {
        max_bytes: 1200 * 1024,
        ..TimelineQueryOptions::default()
    };

    let (h, reset) =
        read_timeline_window(&p, TimelineWindowMode::After(offs[0]), &opts, false, true).unwrap();
    assert!(!reset && !h.has_later);
    assert_eq!(h.items.len(), 46);
    assert_eq!(tool_output(&h.items, "c-running-cold"), Some("alive"));
    for i in 0..5 {
        assert_eq!(
            tool_output(&h.items, &format!("c-{i}")),
            None,
            "evicted cold tool c-{i} should be stripped"
        );
    }
    for i in 5..40 {
        assert_eq!(
            tool_output(&h.items, &format!("c-{i}")),
            Some("small-ok"),
            "hot tool c-{i} should keep output"
        );
    }
    for i in 40..45 {
        assert_eq!(
            tool_output(&h.items, &format!("c-{i}")),
            Some(big_out.as_str()),
            "hot big tool c-{i} should keep output"
        );
    }

    // Fewer than 40 completed tools must not treat the hot head as reclaimable.
    let small_p = dir.path().join("runtime/project-1/after-no-evict.jsonl");
    let huge_out = "h".repeat(700 * 1024);
    let small_offs = write_events(
        &small_p,
        &[
            msg(1, "anchor", "anchor", None),
            shell_tool(2, "h-0", "cmd-0", &huge_out, None),
            shell_tool(3, "h-1", "cmd-1", &huge_out, None),
        ],
    );
    let (hs, _) = read_timeline_window(
        &small_p,
        TimelineWindowMode::After(small_offs[0]),
        &opts,
        false,
        true,
    )
    .unwrap();
    assert!(hs.has_later);
    assert_eq!(hs.items.len(), 1);
    assert_eq!(tool_output(&hs.items, "h-0"), Some(huge_out.as_str()));

    // At 40 completed tools, a running tool must not treat the hot tool head as reclaimable.
    let non_tool_p = dir.path().join("runtime/project-1/after-non-tool.jsonl");
    let mut nt_events = vec![
        msg(1, "anchor", "anchor", None),
        shell_tool(2, "nt-0", "cmd-0", &huge_out, None),
    ];
    for i in 1..EXPECTED_HOT_TOOLS as u64 {
        nt_events.push(shell_tool(
            i + 2,
            &format!("nt-{i}"),
            &format!("cmd-{i}"),
            "ok",
            None,
        ));
    }
    nt_events.push(running_shell(90, "big-run", "cmd-run", &huge_out));
    let nt_offs = write_events(&non_tool_p, &nt_events);
    let (hnt, _) = read_timeline_window(
        &non_tool_p,
        TimelineWindowMode::After(nt_offs[0]),
        &opts,
        false,
        true,
    )
    .unwrap();
    assert!(hnt.has_later);
    assert_eq!(tool_output(&hnt.items, "big-run"), None);
    assert_eq!(tool_output(&hnt.items, "nt-0"), Some(huge_out.as_str()));
}

#[test]
fn legacy_gzip_strips_cold_tools_and_checks_prefix_renderability() {
    let dir = tempfile::tempdir().unwrap();
    let plain_tools = dir.path().join("runtime/project-1/gzip-tools.jsonl");
    let mut tool_events = vec![
        model(1, "m-1"),
        running_shell(2, "c-run", "cmd-run", "keep-run"),
    ];
    for i in 0..45u64 {
        tool_events.push(shell_tool(
            i + 3,
            &format!("c-{i}"),
            &format!("cmd-{i}"),
            &format!("out-{i}"),
            None,
        ));
    }
    write_events(&plain_tools, &tool_events);
    let gz_tools = dir.path().join("archive/project-1/gzip-tools.jsonl.gz");
    write_gzip_atomic(&gz_tools, &fs::read(&plain_tools).unwrap()).unwrap();
    let (ht, _) = read_timeline_window(
        &gz_tools,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        true,
        false,
    )
    .unwrap();
    assert!(!ht.has_earlier && !ht.has_later);
    assert_eq!(ht.items.len(), 46);
    assert_eq!(tool_output(&ht.items, "c-run"), Some("keep-run"));
    for i in 0..5 {
        assert_eq!(tool_output(&ht.items, &format!("c-{i}")), None);
    }
    for i in 5..45 {
        assert_eq!(
            tool_output(&ht.items, &format!("c-{i}")),
            Some(format!("out-{i}").as_str())
        );
    }

    let opts = TimelineQueryOptions {
        max_items: 2,
        ..TimelineQueryOptions::default()
    };
    let ctrl_plain = dir.path().join("runtime/project-1/gzip-ctrl.jsonl");
    write_events(
        &ctrl_plain,
        &[
            model(1, "m-head-1"),
            model(2, "m-head-2"),
            shell_tool(3, "c-1", "cmd-1", "ok-1", None),
            shell_tool(4, "c-2", "cmd-2", "ok-2", None),
        ],
    );
    let ctrl_gz = dir.path().join("archive/project-1/gzip-ctrl.jsonl.gz");
    write_gzip_atomic(&ctrl_gz, &fs::read(&ctrl_plain).unwrap()).unwrap();
    let (hc, _) =
        read_timeline_window(&ctrl_gz, TimelineWindowMode::Open, &opts, true, false).unwrap();
    assert_eq!(hc.items.len(), 2);
    assert!(!hc.has_earlier);

    let rend_plain = dir.path().join("runtime/project-1/gzip-rend.jsonl");
    write_events(
        &rend_plain,
        &[
            msg(1, "m-0", "zero", None),
            shell_tool(2, "c-1", "cmd-1", "ok-1", None),
            shell_tool(3, "c-2", "cmd-2", "ok-2", None),
        ],
    );
    let rend_gz = dir.path().join("archive/project-1/gzip-rend.jsonl.gz");
    write_gzip_atomic(&rend_gz, &fs::read(&rend_plain).unwrap()).unwrap();
    let (hr, _) =
        read_timeline_window(&rend_gz, TimelineWindowMode::Open, &opts, true, false).unwrap();
    assert_eq!(hr.items.len(), 2);
    assert!(hr.has_earlier);
}
