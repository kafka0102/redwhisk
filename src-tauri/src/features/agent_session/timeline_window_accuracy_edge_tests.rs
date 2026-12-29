use std::fs;

use super::super::timeline_bidirectional_window_tests::{msg, msg_ids, write_events};
use super::{find_tool, tl_event};
use crate::features::agent_session::session_log_gzip::write_gzip_atomic;
use crate::features::agent_session::timeline_filter::TimelineQueryOptions;
use crate::features::agent_session::timeline_window_replay::{
    read_timeline_window, TimelineWindowMode,
};
use crate::types::agent_session_stream::{
    AgentStreamEventEnvelope, AgentTimelineItem, TodoItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::agent_session_timeline::TimelineViewScope;

fn reasoning_event(
    seq: u64,
    ts: i64,
    text: &str,
    duration_ms: Option<u64>,
    sub: Option<&str>,
) -> AgentStreamEventEnvelope {
    tl_event(
        seq,
        ts,
        AgentTimelineItem::Reasoning {
            text: text.to_string().into(),
            duration_ms,
            subagent_id: sub.map(str::to_string),
        },
    )
}

fn todo_event(seq: u64, label: &str) -> AgentStreamEventEnvelope {
    tl_event(
        seq,
        seq as i64 * 10,
        AgentTimelineItem::Todo {
            items: vec![TodoItem {
                text: label.to_string(),
                completed: false,
            }],
        },
    )
}

fn todo_texts(items: &[crate::types::agent_session::TimelineHistoryItem]) -> Vec<&str> {
    items
        .iter()
        .filter_map(|entry| match &entry.item {
            AgentTimelineItem::Todo { items } => items.first().map(|t| t.text.as_str()),
            _ => None,
        })
        .collect()
}

#[test]
fn keep_all_folds_consecutive_reasoning_in_open_and_after_preserving_duration() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/reasoning-fold.jsonl");
    let mut events = vec![msg(1, "anchor", "go", None)];
    for i in 0..100u64 {
        events.push(reasoning_event(
            i + 2,
            1000 + i as i64 * 10,
            &format!("think-{i}"),
            None,
            None,
        ));
    }
    events.push(tl_event(
        200,
        2500,
        AgentTimelineItem::AssistantMessage {
            text: "final".into(),
            message_id: Some("ans-1".to_string()),
            subagent_id: None,
        },
    ));
    let offs = write_events(&p, &events);

    let open_opts = TimelineQueryOptions {
        max_items: 3,
        ..TimelineQueryOptions::default()
    };
    let (ho, _) =
        read_timeline_window(&p, TimelineWindowMode::Open, &open_opts, false, true).unwrap();
    assert!(!ho.has_earlier && !ho.has_later);
    assert_eq!(ho.items.len(), 3);
    assert_eq!(ho.window_start_offset, None);
    assert_eq!(ho.items[0].log_offset, Some(offs[0]));
    match &ho.items[1].item {
        AgentTimelineItem::Reasoning {
            text, duration_ms, ..
        } => {
            assert_eq!(text.as_str(), "think-99");
            assert_eq!(*duration_ms, Some(1500));
        }
        other => panic!("expected folded reasoning, got {other:?}"),
    }

    let only_r = dir.path().join("runtime/project-1/reasoning-only.jsonl");
    let mut only_r_events = vec![msg(1, "head-cut", "cut", None)];
    for i in 0..10u64 {
        only_r_events.push(reasoning_event(
            i + 2,
            1000 + i as i64 * 10,
            &format!("r-{i}"),
            None,
            None,
        ));
    }
    let only_r_offs = write_events(&only_r, &only_r_events);
    let one_opts = TimelineQueryOptions {
        max_items: 1,
        ..TimelineQueryOptions::default()
    };
    let (hr, _) =
        read_timeline_window(&only_r, TimelineWindowMode::Open, &one_opts, false, true).unwrap();
    assert!(hr.has_earlier && hr.items.len() == 1);
    assert_eq!(hr.window_start_offset, Some(only_r_offs[1]));

    let after_opts = TimelineQueryOptions {
        max_items: 2,
        ..TimelineQueryOptions::default()
    };
    let (ha, _) = read_timeline_window(
        &p,
        TimelineWindowMode::After(offs[0]),
        &after_opts,
        false,
        true,
    )
    .unwrap();
    assert!(!ha.has_later && ha.items.len() == 2);

    // Non-positive earlier reasoning timestamp must not overwrite a valid start timestamp.
    let zero_ts = dir.path().join("runtime/project-1/reasoning-zero-ts.jsonl");
    write_events(
        &zero_ts,
        &[
            reasoning_event(1, 0, "no-ts", None, None),
            reasoning_event(2, 1000, "valid-ts", None, None),
            tl_event(
                3,
                2500,
                AgentTimelineItem::AssistantMessage {
                    text: "answer".into(),
                    message_id: Some("ans-z".to_string()),
                    subagent_id: None,
                },
            ),
        ],
    );
    let (hz, _) = read_timeline_window(
        &zero_ts,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    match &hz.items[0].item {
        AgentTimelineItem::Reasoning { duration_ms, .. } => {
            assert_eq!(*duration_ms, Some(1500));
        }
        other => panic!("expected reasoning, got {other:?}"),
    }
}

#[test]
fn consecutive_todo_frames_fold_in_open_and_after_and_reset_after_other_item() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/todo-fold.jsonl");
    let events = vec![
        msg(1, "m-0", "zero", None),
        todo_event(2, "t-1"),
        todo_event(3, "t-2"),
        todo_event(4, "t-3"),
        msg(5, "m-1", "one", None),
        todo_event(6, "t-4"),
        todo_event(7, "t-5"),
    ];
    let offs = write_events(&p, &events);

    let open_4 = TimelineQueryOptions {
        max_items: 4,
        ..TimelineQueryOptions::default()
    };
    let (h4, _) = read_timeline_window(&p, TimelineWindowMode::Open, &open_4, false, true).unwrap();
    assert!(!h4.has_earlier);
    assert_eq!(msg_ids(&h4.items), vec!["m-0", "m-1"]);
    assert_eq!(todo_texts(&h4.items), vec!["t-3", "t-5"]);

    let open_3 = TimelineQueryOptions {
        max_items: 3,
        ..TimelineQueryOptions::default()
    };
    let (h3, _) = read_timeline_window(&p, TimelineWindowMode::Open, &open_3, false, true).unwrap();
    assert!(h3.has_earlier);
    assert_eq!(todo_texts(&h3.items), vec!["t-3", "t-5"]);
    assert_eq!(h3.window_start_offset, Some(offs[1]));

    let (ha3, _) =
        read_timeline_window(&p, TimelineWindowMode::After(offs[0]), &open_3, false, true).unwrap();
    assert!(!ha3.has_later);
    assert_eq!(todo_texts(&ha3.items), vec!["t-3", "t-5"]);

    let after_2 = TimelineQueryOptions {
        max_items: 2,
        ..TimelineQueryOptions::default()
    };
    let (ha2, _) = read_timeline_window(
        &p,
        TimelineWindowMode::After(offs[0]),
        &after_2,
        false,
        true,
    )
    .unwrap();
    assert!(ha2.has_later);
}

#[test]
fn reverse_window_merges_prior_running_frame_at_max_items_without_false_has_earlier() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/exact-max-merge.jsonl");
    write_events(
        &p,
        &[
            tl_event(
                1,
                10,
                AgentTimelineItem::ToolCall {
                    call_id: "c-0".to_string(),
                    name: "shell".to_string(),
                    detail: ToolCallDetail::Shell {
                        command: "echo hi".to_string(),
                        output: Some("init".to_string()),
                        exit_code: None,
                    },
                    status: ToolCallStatus::Running,
                    error: None,
                    subagent_id: None,
                },
            ),
            msg(2, "m-1", "between", None),
            tl_event(
                3,
                30,
                AgentTimelineItem::ToolCall {
                    call_id: "c-0".to_string(),
                    name: String::new(),
                    detail: ToolCallDetail::Shell {
                        command: String::new(),
                        output: Some("done".to_string()),
                        exit_code: Some(0),
                    },
                    status: ToolCallStatus::Completed,
                    error: None,
                    subagent_id: None,
                },
            ),
        ],
    );
    let opts = TimelineQueryOptions {
        max_items: 2,
        ..TimelineQueryOptions::default()
    };
    let (h, _) = read_timeline_window(&p, TimelineWindowMode::Open, &opts, false, true).unwrap();
    assert!(!h.has_earlier);
    assert_eq!(h.items.len(), 2);
    match find_tool(&h.items, "c-0") {
        AgentTimelineItem::ToolCall {
            name,
            status,
            detail: ToolCallDetail::Shell {
                command, output, ..
            },
            ..
        } => {
            assert_eq!(name, "shell");
            assert_eq!(command, "echo hi");
            assert_eq!(output.as_deref(), Some("done"));
            assert_eq!(*status, ToolCallStatus::Completed);
        }
        other => panic!("expected merged tool call, got {other:?}"),
    }
}

#[test]
fn drop_reasoning_ignores_other_view_scopes_across_open_after_and_legacy_gzip() {
    let dir = tempfile::tempdir().unwrap();
    let plain = dir.path().join("archive/project-1/cross-scope.jsonl");
    let events = vec![
        msg(1, "m-1", "hello", None),
        reasoning_event(2, 20, "sub-a-think", Some(10), Some("sub-a")),
        reasoning_event(3, 30, "sub-b-think", Some(10), Some("sub-b")),
        msg(4, "m-2", "world", None),
    ];
    let offs = write_events(&plain, &events);
    let gz = dir.path().join("archive/project-1/cross-scope.jsonl.gz");
    write_gzip_atomic(&gz, &fs::read(&plain).unwrap()).unwrap();

    let main_opts = TimelineQueryOptions {
        view_scope: TimelineViewScope::Main,
        ..TimelineQueryOptions::default()
    };
    let (om, _) =
        read_timeline_window(&plain, TimelineWindowMode::Open, &main_opts, true, false).unwrap();
    assert!(!om.reasoning_omitted);
    assert!(om.subagent_summaries.is_empty());
    let (am, _) = read_timeline_window(
        &plain,
        TimelineWindowMode::After(offs[0]),
        &main_opts,
        true,
        false,
    )
    .unwrap();
    assert!(!am.reasoning_omitted);
    let (gm, _) =
        read_timeline_window(&gz, TimelineWindowMode::Open, &main_opts, true, false).unwrap();
    assert!(!gm.reasoning_omitted);

    let sub_opts = TimelineQueryOptions {
        view_scope: TimelineViewScope::Subagent,
        subagent_id: Some("sub-a".to_string()),
        ..TimelineQueryOptions::default()
    };
    let (os, _) =
        read_timeline_window(&plain, TimelineWindowMode::Open, &sub_opts, true, false).unwrap();
    assert!(os.reasoning_omitted);
    let (sub_rt, _) =
        read_timeline_window(&plain, TimelineWindowMode::Open, &sub_opts, false, true).unwrap();
    assert!(sub_rt.subagent_summaries.is_empty());
    let (as_, _) = read_timeline_window(
        &plain,
        TimelineWindowMode::After(offs[0]),
        &sub_opts,
        true,
        false,
    )
    .unwrap();
    assert!(as_.reasoning_omitted);
    let (gs, _) =
        read_timeline_window(&gz, TimelineWindowMode::Open, &sub_opts, true, false).unwrap();
    assert!(gs.reasoning_omitted);

    let all_opts = TimelineQueryOptions::default();
    let (oa, _) =
        read_timeline_window(&plain, TimelineWindowMode::Open, &all_opts, true, false).unwrap();
    assert!(oa.reasoning_omitted);
}
