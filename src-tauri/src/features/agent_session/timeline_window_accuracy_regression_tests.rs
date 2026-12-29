use super::super::timeline_bidirectional_window_tests::{msg, shell_tool, write_events};
use super::{tl_event, tool_output};
use crate::features::agent_session::timeline_filter::TimelineQueryOptions;
use crate::features::agent_session::timeline_window_replay::{
    read_timeline_window, TimelineWindowMode,
};
use crate::types::agent_session_stream::{
    AgentStreamEventEnvelope, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::agent_session_timeline::TimelineViewScope;

fn shell_ev(
    seq: u64,
    id: &str,
    name: &str,
    cmd: &str,
    out: Option<&str>,
    exit: Option<i32>,
    status: ToolCallStatus,
    sub: Option<&str>,
) -> AgentStreamEventEnvelope {
    tl_event(
        seq,
        seq as i64 * 10,
        AgentTimelineItem::ToolCall {
            call_id: id.to_string(),
            name: name.to_string(),
            detail: ToolCallDetail::Shell {
                command: cmd.to_string(),
                output: out.map(str::to_string),
                exit_code: exit,
            },
            status,
            error: None,
            subagent_id: sub.map(str::to_string),
        },
    )
}

fn reasoning_ev(
    seq: u64,
    ts: i64,
    text: &str,
    duration_ms: Option<u64>,
) -> AgentStreamEventEnvelope {
    tl_event(
        seq,
        ts,
        AgentTimelineItem::Reasoning {
            text: text.to_string().into(),
            duration_ms,
            subagent_id: None,
        },
    )
}

#[test]
fn after_cold_tool_late_frames_stay_stripped_and_growth_tracks_budget() {
    let dir = tempfile::tempdir().unwrap();
    let big = "x".repeat(300 * 1024);
    let fill = "f".repeat(200 * 1024);

    // Must-Fix 1: late Running and summaryless Completed must not re-inject body or double-deduct bytes.
    let p1 = dir.path().join("runtime/project-1/after-cold-late.jsonl");
    let mut ev1 = vec![
        msg(1, "a", "a", None),
        shell_tool(2, "c-0", "cmd-0", &big, None),
    ];
    ev1.extend(
        (1..=40u64).map(|i| shell_tool(i + 2, &format!("c-{i}"), &format!("cmd-{i}"), "ok", None)),
    );
    ev1.push(shell_ev(
        90,
        "c-0",
        "",
        "",
        Some("stale"),
        None,
        ToolCallStatus::Running,
        None,
    ));
    let offs1 = write_events(&p1, &ev1);
    let opts1 = TimelineQueryOptions {
        max_bytes: 500 * 1024,
        ..TimelineQueryOptions::default()
    };
    let (h1, _) = read_timeline_window(
        &p1,
        TimelineWindowMode::After(offs1[0]),
        &opts1,
        false,
        true,
    )
    .unwrap();
    assert_eq!(
        tool_output(&h1.items, "c-0"),
        None,
        "late Running frame re-injected body"
    );
    ev1.push(msg(91, "fill", &"f".repeat(350 * 1024), None));
    ev1.push(shell_ev(
        92,
        "c-0",
        "",
        "",
        Some(&big),
        None,
        ToolCallStatus::Completed,
        None,
    ));
    ev1.push(msg(93, "over", &"o".repeat(200 * 1024), None));
    let offs1b = write_events(&p1, &ev1);
    let (h1b, _) = read_timeline_window(
        &p1,
        TimelineWindowMode::After(offs1b[0]),
        &opts1,
        false,
        true,
    )
    .unwrap();
    assert_eq!(
        tool_output(&h1b.items, "c-0"),
        None,
        "late summaryless Completed re-injected body"
    );
    assert!(
        h1b.has_later,
        "summaryless Completed double-deducted budget_bytes"
    );

    // Must-Fix 2: Running -> Completed growth must update budget_bytes so eviction does not zero it.
    let p2 = dir
        .path()
        .join("runtime/project-1/after-growth-evict.jsonl");
    let mut ev2 = vec![
        msg(1, "a", "a", None),
        shell_ev(
            2,
            "c-0",
            "shell",
            "cmd-0",
            None,
            None,
            ToolCallStatus::Running,
            None,
        ),
        shell_ev(
            3,
            "c-0",
            "shell",
            "cmd-0",
            Some(&big),
            Some(0),
            ToolCallStatus::Completed,
            None,
        ),
        msg(4, "fill", &fill, None),
    ];
    ev2.extend(
        (1..=40u64).map(|i| shell_tool(i + 4, &format!("c-{i}"), &format!("cmd-{i}"), "ok", None)),
    );
    ev2.push(msg(90, "tail", &"t".repeat(380 * 1024), None));
    let offs2 = write_events(&p2, &ev2);
    let opts2 = TimelineQueryOptions {
        max_bytes: 550 * 1024,
        ..TimelineQueryOptions::default()
    };
    let (h2, _) = read_timeline_window(
        &p2,
        TimelineWindowMode::After(offs2[0]),
        &opts2,
        false,
        true,
    )
    .unwrap();
    assert_eq!(tool_output(&h2.items, "c-0"), None);
    assert!(
        h2.has_later,
        "evicting c-0 zeroed budget_bytes after untracked growth"
    );
}

#[test]
fn reverse_window_merges_existing_tool_frame_only_matching_call_id_and_subagent() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/tool-sub-iso.jsonl");
    write_events(
        &p,
        &[
            shell_ev(
                1,
                "shared",
                "sub-shell",
                "echo sub",
                Some("sub-init"),
                None,
                ToolCallStatus::Running,
                Some("sub-1"),
            ),
            shell_ev(
                2,
                "shared",
                "",
                "",
                Some("sub-done"),
                Some(0),
                ToolCallStatus::Completed,
                Some("sub-1"),
            ),
            shell_ev(
                3,
                "shared",
                "",
                "",
                Some("main-done"),
                Some(0),
                ToolCallStatus::Completed,
                None,
            ),
            shell_ev(
                4,
                "other",
                "other-shell",
                "echo other",
                Some("other-done"),
                Some(0),
                ToolCallStatus::Completed,
                None,
            ),
        ],
    );
    let opts = TimelineQueryOptions {
        view_scope: TimelineViewScope::All,
        max_items: 3,
        ..TimelineQueryOptions::default()
    };
    let (h, _) = read_timeline_window(&p, TimelineWindowMode::Open, &opts, false, true).unwrap();
    assert!(!h.has_earlier && h.items.len() == 3);
    let get = |id: &str, sub: Option<&str>| {
        h.items
            .iter()
            .map(|e| &e.item)
            .find(|it| {
                matches!(
                    it,
                    AgentTimelineItem::ToolCall { call_id, subagent_id, .. }
                    if call_id == id && subagent_id.as_deref() == sub
                )
            })
            .unwrap()
    };
    match get("shared", Some("sub-1")) {
        AgentTimelineItem::ToolCall {
            name,
            detail: ToolCallDetail::Shell {
                command, exit_code, ..
            },
            ..
        } => {
            assert_eq!(name, "sub-shell");
            assert_eq!(command, "echo sub");
            assert_eq!(*exit_code, Some(0));
        }
        other => panic!("expected sub tool, got {other:?}"),
    }
    match get("shared", None) {
        AgentTimelineItem::ToolCall {
            name,
            detail:
                ToolCallDetail::Shell {
                    command,
                    output,
                    exit_code,
                },
            ..
        } => {
            assert_eq!(
                (
                    name.as_str(),
                    command.as_str(),
                    output.as_deref(),
                    *exit_code
                ),
                ("", "", Some("main-done"), Some(0))
            );
        }
        other => panic!("expected main tool, got {other:?}"),
    }
    match get("other", None) {
        AgentTimelineItem::ToolCall {
            name,
            detail:
                ToolCallDetail::Shell {
                    command,
                    output,
                    exit_code,
                },
            ..
        } => {
            assert_eq!(
                (
                    name.as_str(),
                    command.as_str(),
                    output.as_deref(),
                    *exit_code
                ),
                ("other-shell", "echo other", Some("other-done"), Some(0))
            );
        }
        other => panic!("expected other tool, got {other:?}"),
    }
}

#[test]
fn fold_pending_reasoning_checks_duration_text_equality_and_zero_last_ts() {
    let dir = tempfile::tempdir().unwrap();
    let ans = |seq: u64, ts: i64, id: &str| {
        tl_event(
            seq,
            ts,
            AgentTimelineItem::AssistantMessage {
                text: "ok".into(),
                message_id: Some(id.to_string()),
                subagent_id: None,
            },
        )
    };
    let read_dur = |name: &str, evs: &[AgentStreamEventEnvelope]| {
        let p = dir.path().join(name);
        write_events(&p, evs);
        let (h, _) = read_timeline_window(
            &p,
            TimelineWindowMode::Open,
            &TimelineQueryOptions::default(),
            false,
            true,
        )
        .unwrap();
        match &h.items[0].item {
            AgentTimelineItem::Reasoning { duration_ms, .. } => *duration_ms,
            other => panic!("expected reasoning, got {other:?}"),
        }
    };
    assert_eq!(
        read_dur(
            "same-dur.jsonl",
            &[
                reasoning_ev(1, 1000, "t", Some(4200)),
                reasoning_ev(2, 2000, "t", Some(1000)),
            ]
        ),
        Some(1000)
    );
    assert_eq!(
        read_dur(
            "diff-text.jsonl",
            &[
                reasoning_ev(1, 1000, "old", Some(4200)),
                reasoning_ev(2, 2000, "new", None),
                ans(3, 2500, "a-d"),
            ]
        ),
        Some(500)
    );
    assert_eq!(
        read_dur(
            "zero-last.jsonl",
            &[
                reasoning_ev(1, 1000, "t1", None),
                reasoning_ev(2, 0, "t2", None),
                ans(3, 2500, "a-z"),
            ]
        ),
        Some(1500)
    );
}

#[test]
fn after_duplicate_completed_hot_tool_does_not_double_count_toward_eviction() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/after-dup-hot.jsonl");
    let mut evs = vec![
        msg(1, "a", "a", None),
        shell_tool(2, "c-0", "cmd-0", "keep-hot", None),
        shell_tool(3, "c-0", "cmd-0", "keep-hot", None),
    ];
    evs.extend(
        (1..40u64).map(|i| shell_tool(i + 3, &format!("c-{i}"), &format!("cmd-{i}"), "ok", None)),
    );
    let offs = write_events(&p, &evs);
    let (h, _) = read_timeline_window(
        &p,
        TimelineWindowMode::After(offs[0]),
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert_eq!(
        tool_output(&h.items, "c-0"),
        Some("keep-hot"),
        "duplicate Completed must not inflate hot_completed queue"
    );
}
