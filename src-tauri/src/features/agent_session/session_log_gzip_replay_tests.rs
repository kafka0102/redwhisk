use std::fs;

use super::cancel_turn::execute_cancel_agent_turn;
use super::session_log_gzip::{read_gzip_session_log_line_at, read_session_log_to_bytes};
use super::session_log_gzip_tests::{
    assistant_line, ev_line, sample_session, seed_reopen_db, write_gz,
};
use super::session_log_latest_output::latest_output_from_session_log_for_status;
use super::session_log_line::read_session_log_line_at;
use super::session_log_lookup::{read_assistant_texts_for_turn, read_timeline_item_at_log_offset};
use super::timeline::{
    close_running_subagents_from_items_in_log, close_running_subagents_in_log,
    latest_effort_and_model_from_session_log, read_structured_timeline_log_with_archive_threshold,
    read_timeline_from_log_path, read_timeline_from_log_path_before,
    read_timeline_from_log_path_since,
};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::types::agent_session::*;
use crate::types::agent_session_stream::{
    AgentStreamEvent as Ev, AgentTimelineItem as Item, SubagentRosterStatus as RS, ToolCallDetail,
    ToolCallStatus,
};

fn tool_line(seq: u64, call_id: &str, out: &str, sub: Option<&str>) -> String {
    let sub_field = sub.map_or(String::new(), |id| format!(r#","subagentId":"{id}""#));
    ev_line(
        seq,
        &format!(
            r#"{{"type":"timeline","turnId":"t-main","seq":{seq},"timestamp":{seq},"item":{{"type":"tool_call","callId":"{call_id}","name":"shell","status":"completed","detail":{{"type":"shell","command":"echo {call_id}","output":"{out}","exitCode":0}}{sub_field}}}}}"#
        ),
    )
}

fn roster_line(seq: u64, sub_id: &str, status: &str) -> String {
    ev_line(
        seq,
        &format!(
            r#"{{"type":"timeline","turnId":"t","seq":{seq},"timestamp":{seq},"item":{{"type":"subagent_roster","subagentId":"{sub_id}","status":"{status}"}}}}"#
        ),
    )
}

fn build_replay_payload() -> String {
    let mut lines = vec![
        ev_line(1, r#"{"type":"turn_started","turnId":"t-early"}"#),
        assistant_line(2, "t-early", "m-early", "early reply"),
        ev_line(3, r#"{"type":"turn_started","turnId":"t-target"}"#),
        assistant_line(4, "t-target", "m-1", "draft"),
        assistant_line(5, "t-target", "m-1", "final-中文"),
    ];
    for idx in 0..65u64 {
        lines.push(tool_line(10 + idx, &format!("call-{idx}"), "ok", None));
    }
    lines.push(tool_line(
        99,
        "sub-call-1",
        "HUGE-SUBAGENT-PAYLOAD",
        Some("sub-1"),
    ));
    format!("{}\n", lines.join("\n"))
}

fn tool_ids(items: &[TimelineHistoryItem], main_only: bool) -> Vec<&str> {
    items
        .iter()
        .filter_map(|e| match &e.item {
            Item::ToolCall {
                call_id,
                subagent_id,
                ..
            } if !main_only || subagent_id.is_none() => Some(call_id.as_str()),
            _ => None,
        })
        .collect()
}

#[test]
fn gzip_archive_replays_full_windows_pages_incremental_and_collapsed_lookup() {
    let dir = tempfile::tempdir().expect("tempdir");
    let payload = build_replay_payload();
    let gz_path = dir
        .path()
        .join("session-logs/archive/project-1/archive-project-1-issue-16-session-1.jsonl.gz");
    write_gz(&gz_path, payload.as_bytes());
    let gz_str = gz_path.to_str().expect("u");

    let full = read_timeline_from_log_path(gz_str).expect("full");
    let ids = tool_ids(&full.items, false);
    assert_eq!(ids.len(), 66);
    assert_eq!((ids[0], ids[65]), ("call-0", "sub-call-1"));
    assert!(!full.has_earlier);
    let sub_off = full.items.last().expect("sub").log_offset.expect("off");
    let expanded = read_timeline_item_at_log_offset(gz_str, sub_off).expect("expand");
    assert!(matches!(
        expanded,
        Item::ToolCall {
            detail: ToolCallDetail::Shell { output: Some(ref out), .. },
            status: ToolCallStatus::Completed,
            ..
        } if out == "HUGE-SUBAGENT-PAYLOAD"
    ));
    assert!(read_gzip_session_log_line_at(&gz_path, sub_off + 3).is_err());
    assert!(read_session_log_line_at(&gz_path, payload.len() as u64 + 1).is_err());

    let threshold = payload.len() as u64 - 1;
    let windowed =
        read_structured_timeline_log_with_archive_threshold(&gz_path, None, true, threshold)
            .expect("windowed")
            .expect("structured");
    let win_main = tool_ids(&windowed.items, true);
    assert_eq!(win_main.len(), 50);
    assert_eq!((win_main[0], win_main[49]), ("call-15", "call-64"));
    assert!(tool_ids(&windowed.items, false).contains(&"sub-call-1"));
    assert!(windowed.has_earlier);

    let win_start = windowed.window_start_offset.expect("win start");
    let (prev, prev_reset) = read_timeline_from_log_path_before(gz_str, win_start).expect("before");
    assert!(!prev_reset && tool_ids(&prev.items, true).contains(&"call-0"));

    let c63 = full
        .items
        .iter()
        .find_map(|e| match &e.item {
            Item::ToolCall { call_id, .. } if call_id == "call-63" => e.log_offset,
            _ => None,
        })
        .expect("c63");
    let (inc, inc_reset) = read_timeline_from_log_path_since(gz_str, Some(c63)).expect("inc");
    assert!(!inc_reset && tool_ids(&inc.items, false) == vec!["call-64", "sub-call-1"]);

    let (mid, mid_reset) = read_timeline_from_log_path_since(gz_str, Some(c63 + 3)).expect("mid");
    assert!(mid_reset && mid.items.is_empty());
    let (eof, eof_reset) =
        read_timeline_from_log_path_since(gz_str, Some(payload.len() as u64)).expect("eof");
    assert!(!eof_reset && eof.items.is_empty());

    assert_eq!(
        read_assistant_texts_for_turn(gz_str, "t-target"),
        vec!["final-中文"]
    );

    let magic_no_ext = dir
        .path()
        .join("session-logs/archive/project-1/magic.jsonl");
    write_gz(&magic_no_ext, payload.as_bytes());
    let magic_full = read_timeline_from_log_path(magic_no_ext.to_str().expect("u")).expect("magic");
    assert_eq!(tool_ids(&magic_full.items, false).len(), 66);
}

#[test]
fn gzip_metadata_and_plain_fallback_return_expected_values() {
    let dir = tempfile::tempdir().expect("tempdir");
    let meta_gz = dir
        .path()
        .join("session-logs/archive/project-1/meta.jsonl.gz");
    let meta_high = format!(
        "{}\n{}\n{}\n",
        ev_line(1, r#"{"type":"effort_changed","effort":"high"}"#),
        ev_line(2, r#"{"type":"model_changed","modelId":"gpt-5.5"}"#),
        assistant_line(3, "t1", "m1", "latest-gz-out"),
    );
    write_gz(&meta_gz, meta_high.as_bytes());
    let meta_str = meta_gz.to_str().expect("u");
    assert_eq!(
        latest_effort_and_model_from_session_log(&sample_session(
            &meta_gz,
            AgentSessionStatus::Closed
        )),
        (Some("high".into()), Some("gpt-5.5".into()))
    );
    let meta_null = format!(
        "{meta_high}{}\n",
        ev_line(4, r#"{"type":"effort_changed","effort":null}"#),
    );
    write_gz(&meta_gz, meta_null.as_bytes());
    assert_eq!(
        latest_effort_and_model_from_session_log(&sample_session(
            &meta_gz,
            AgentSessionStatus::Closed
        )),
        (None, Some("gpt-5.5".into()))
    );
    assert_eq!(
        latest_output_from_session_log_for_status(meta_str, false).as_deref(),
        Some("latest-gz-out")
    );
    assert_eq!(
        latest_output_from_session_log_for_status(meta_str, true).as_deref(),
        Some("latest-gz-out")
    );

    let turn_gz = dir.path().join("turn-window.jsonl.gz");
    let mut turn_lines = Vec::new();
    for idx in 0..52u64 {
        turn_lines.push(ev_line(
            idx * 2 + 1,
            &format!(r#"{{"type":"turn_started","turnId":"tw-{idx}"}}"#),
        ));
        turn_lines.push(assistant_line(
            idx * 2 + 2,
            &format!("tw-{idx}"),
            &format!("mw-{idx}"),
            &format!("reply-{idx}"),
        ));
    }
    write_gz(&turn_gz, format!("{}\n", turn_lines.join("\n")).as_bytes());
    let turn_str = turn_gz.to_str().expect("u");
    assert!(read_assistant_texts_for_turn(turn_str, "tw-0").is_empty());
    assert_eq!(
        read_assistant_texts_for_turn(turn_str, "tw-51"),
        vec!["reply-51"]
    );
    let ws_gz = dir.path().join("ws-before.jsonl.gz");
    write_gz(&ws_gz, b"   \n\t\n{\"k\":1}\n");
    assert!(
        !super::session_log_gzip::has_matching_gzip_line_before(&ws_gz, 6, |line| line
            .iter()
            .all(u8::is_ascii_whitespace))
        .expect("ws check")
    );
    assert!(
        super::session_log_gzip::has_matching_gzip_line_before(&ws_gz, 20, |line| line
            .starts_with(b"{"))
        .expect("match check")
    );
    let snap_gz = dir.path().join("snap.jsonl.gz");
    write_gz(&snap_gz, "prefix-中中中中".as_bytes());
    assert_eq!(
        super::session_log_gzip::read_terminal_snapshot_compat(&snap_gz, 0).expect("zero"),
        ""
    );
    assert_eq!(
        super::session_log_gzip::read_terminal_snapshot_compat(&snap_gz, 7).expect("tail"),
        "中中"
    );

    let plain_gz = dir.path().join("plain-text.jsonl.gz");
    write_gz(&plain_gz, b"plain gzip line\n");
    let plain_str = plain_gz.to_str().expect("u");
    assert_eq!(
        latest_output_from_session_log_for_status(plain_str, false).as_deref(),
        Some("plain gzip line")
    );
    let (plain_hist, plain_reset) =
        read_timeline_from_log_path_since(plain_str, Some(3)).expect("plain fallback");
    assert!(!plain_reset && !plain_hist.items.is_empty());

    let empty_struct_gz = dir.path().join("structured-empty.jsonl.gz");
    write_gz(
        &empty_struct_gz,
        format!(
            "{}\n",
            ev_line(1, r#"{"type":"turn_started","turnId":"t"}"#)
        )
        .as_bytes(),
    );
    assert_eq!(
        latest_output_from_session_log_for_status(empty_struct_gz.to_str().expect("u"), false),
        None
    );
}

#[test]
fn orphan_subagent_cleanup_and_cancel_turn_refuse_archive_and_gzip_paths() {
    let dir = tempfile::tempdir().expect("tempdir");
    let arc_plain = dir.path().join("session-logs/archive/project-1/arc.jsonl");
    let rt_gz = dir
        .path()
        .join("session-logs/runtime/project-1/rt.jsonl.gz");
    let rt_magic = dir
        .path()
        .join("session-logs/runtime/project-1/magic.jsonl");
    let rt_live = dir.path().join("session-logs/runtime/project-1/live.jsonl");
    let roster_body = format!("{}\n", roster_line(1, "sub-live", "running"));
    fs::create_dir_all(arc_plain.parent().expect("p")).expect("md");
    fs::create_dir_all(rt_gz.parent().expect("p")).expect("md");
    fs::write(&arc_plain, &roster_body).expect("w");
    write_gz(&rt_gz, roster_body.as_bytes());
    write_gz(&rt_magic, roster_body.as_bytes());
    fs::write(&rt_live, &roster_body).expect("w");
    let items = vec![TimelineHistoryItem {
        item: Item::SubagentRoster {
            subagent_id: "sub-live".into(),
            status: RS::Running,
        },
        log_offset: None,
        turn_id: None,
    }];
    for p in [&arc_plain, &rt_gz, &rt_magic] {
        let before = fs::read(p).expect("b");
        assert!(
            close_running_subagents_in_log(p.to_str().expect("u"), None, 1, 7)
                .expect("ok")
                .is_empty()
        );
        assert!(close_running_subagents_from_items_in_log(
            p.to_str().expect("u"),
            &items,
            None,
            1,
            7
        )
        .expect("ok")
        .is_empty());
        assert_eq!(fs::read(p).expect("a"), before);
    }
    assert_eq!(
        close_running_subagents_in_log(rt_live.to_str().expect("u"), None, 1, 7).expect("live"),
        vec!["sub-live"]
    );

    let before_cancel = fs::read(&rt_gz).expect("before cancel");
    let conn = seed_reopen_db(&rt_gz);
    let registry = AgentSessionRegistry::new();
    let mut emitted = Vec::new();
    execute_cancel_agent_turn(&conn, &registry, 1, 7, |ev| emitted.push(ev)).expect("cancel gz");
    assert!(matches!(
        emitted.as_slice(),
        [Ev::TurnCanceled { turn_id: None, reason }] if reason == "no_interruptible_turn"
    ));
    assert_eq!(fs::read(&rt_gz).expect("after cancel"), before_cancel);
}

#[test]
fn corrupt_gzip_returns_error_or_safe_fallback_without_panic() {
    let dir = tempfile::tempdir().expect("tempdir");
    for (name, bytes) in [
        ("corrupt.jsonl.gz", b"\x1f\x8b\x08\x00corrupt".as_slice()),
        ("notgz.jsonl.gz", b"not-gzip-at-all".as_slice()),
    ] {
        let bad = dir.path().join(name);
        fs::write(&bad, bytes).expect("w bad");
        let bs = bad.to_str().expect("u");
        assert!(read_session_log_to_bytes(&bad).is_err());
        assert!(read_gzip_session_log_line_at(&bad, 0).is_err());
        assert!(read_timeline_from_log_path(bs).is_err());
        assert!(
            read_timeline_from_log_path_since(bs, Some(0))
                .expect("safe reset")
                .1
        );
        assert!(
            read_timeline_from_log_path_before(bs, 10)
                .expect("safe reset")
                .1
        );
        assert!(read_timeline_item_at_log_offset(bs, 0).is_err());
        assert_eq!(
            latest_effort_and_model_from_session_log(&sample_session(
                &bad,
                AgentSessionStatus::Closed
            )),
            (None, None)
        );
        assert_eq!(latest_output_from_session_log_for_status(bs, false), None);
        assert!(read_assistant_texts_for_turn(bs, "t-1").is_empty());
    }
}
