use std::fs;
use std::path::Path;

use crate::features::agent_session::lifecycle::read_timeline_for_session;
use crate::features::agent_session::timeline::{
    close_running_subagents_from_items_in_log, close_running_subagents_in_log,
    latest_effort_and_model_from_session_log, structured_events_from_log_line,
};
use crate::types::agent_session::*;
use crate::types::agent_session_stream::{
    AgentStreamEvent as Ev, AgentTimelineItem as Item, SubagentRosterStatus as RS,
};

fn ros_line(seq: u64, id: &str, status: &str) -> String {
    format!(
        r#"{{"projectId":8,"sessionId":243,"seq":{seq},"epoch":"e","event":{{"type":"timeline","item":{{"type":"subagent_roster","subagentId":"{id}","status":"{status}"}},"turnId":"t","seq":0,"timestamp":{seq}}}}}"#
    )
}
fn shell_line(seq: u64) -> String {
    format!(
        r#"{{"projectId":8,"sessionId":243,"seq":{seq},"epoch":"e","event":{{"type":"timeline","item":{{"type":"tool_call","callId":"c-{seq}","name":"shell","detail":{{"type":"shell","command":"true","exitCode":0}},"status":"completed"}},"seq":0,"timestamp":{seq}}}}}"#
    )
}
fn ev_line(seq: u64, ev_json: &str) -> String {
    format!(r#"{{"projectId":8,"sessionId":243,"seq":{seq},"epoch":"e","event":{ev_json}}}"#)
}
fn eff_line(seq: u64, v: &str) -> String {
    ev_line(seq, &format!(r#"{{"type":"effort_changed","effort":{v}}}"#))
}
fn mdl_line(seq: u64, m: &str) -> String {
    ev_line(
        seq,
        &format!(r#"{{"type":"model_changed","modelId":"{m}"}}"#),
    )
}
fn session(log_path: &str, status: AgentSessionStatus) -> AgentSessionRecord {
    let e = String::new();
    AgentSessionRecord {
        id: 243,
        number: 0,
        project_id: 8,
        issue_id: None,
        title: None,
        agent_profile_id: 0,
        workflow_skill_name: None,
        provider_session_id: Some("sub-parent".into()),
        status,
        attention: AgentSessionAttention::None,
        working_dir: "/tmp/rw".into(),
        command_snapshot: e.clone(),
        prompt_snapshot: e,
        display_mode: "json".into(),
        workspace_mode: WorkspaceMode::CurrentBranch,
        target_branch: None,
        workspace_branch: None,
        workspace_path: None,
        origin_branch: None,
        worktree_owner: WorktreeOwner::External,
        worktree_root_path: None,
        worktree_setup_command: None,
        log_path: log_path.into(),
        runtime_log_path: None,
        latest_output: None,
        last_active_at: 1,
        started_at: 1,
        closed_at: Some(2),
        session_kind: AgentSessionKind::Standalone,
        parent_session_id: None,
        workflow_run_node_id: None,
    }
}
fn ended_count(path: &Path, id: &str) -> usize {
    let needle = format!(r#""subagentId":"{id}","status":"ended""#);
    let raw = fs::read(path).expect("r");
    String::from_utf8_lossy(&raw).matches(&needle).count()
}
fn latest_status(items: &[TimelineHistoryItem], id: &str) -> Option<RS> {
    items.iter().rev().find_map(|e| match &e.item {
        Item::SubagentRoster {
            subagent_id,
            status,
        } if subagent_id == id => Some(*status),
        _ => None,
    })
}
fn eff_model(path: &Path) -> (Option<String>, Option<String>) {
    latest_effort_and_model_from_session_log(&session(
        path.to_str().expect("u"),
        AgentSessionStatus::Stopped,
    ))
}
fn err_ev(message: &str, turn: &str, seq: u64, timestamp: i64) -> Ev {
    Ev::Timeline {
        item: Item::Error {
            message: message.into(),
        },
        turn_id: Some(turn.into()),
        seq,
        timestamp,
    }
}

#[test]
fn structured_events_deserializes_standard_and_fallback_lines() {
    let parse = structured_events_from_log_line;
    let std_ev = err_ev("hi", "t1", 3, 42);
    let std_line = format!(
        r#"{{"projectId":8,"sessionId":243,"seq":1,"epoch":"e","event":{{"type":"timeline","item":{{"type":"error","message":"hi"}},"turnId":"t1","seq":3,"timestamp":42}}}}"#
    );
    let bare = r#"{"event":{"type":"timeline","item":{"type":"error","message":"b"},"turnId":"t2","seq":7,"timestamp":8}}"#;
    let bare_ev = err_ev("b", "t2", 7, 8);
    assert_eq!(parse(&std_line), Some(vec![std_ev.clone()]));
    assert_eq!(parse(bare), Some(vec![bare_ev.clone()]));
    assert_eq!(
        parse(&format!("{std_line}{bare}")),
        Some(vec![std_ev, bare_ev])
    );
    let old =
        r#"{"event":{"type":"timeline","item":{"type":"error","message":"o"},"turnId":"t0"}}"#;
    assert_eq!(parse(old), Some(vec![err_ev("o", "t0", 0, 0)]));
    let ef = |v: Option<&str>| {
        Some(vec![Ev::EffortChanged {
            effort: v.map(Into::into),
        }])
    };
    let md = |v: &str| Some(vec![Ev::ModelChanged { model_id: v.into() }]);
    assert_eq!(
        parse(r#"{"event":{"type":"effort_changed","effort":"high"}}"#),
        ef(Some("high"))
    );
    assert_eq!(
        parse(r#"{"event":{"type":"effort_changed","effort":null}}"#),
        ef(None)
    );
    assert_eq!(
        parse(r#"{"event":{"type":"effort_changed","effort":123}}"#),
        ef(None)
    );
    assert_eq!(
        parse(r#"{"event":{"type":"model_changed","modelId":"gpt-5.5"}}"#),
        md("gpt-5.5")
    );
    let bad_list = "| |x|1|{}|{\"event\":1}|{\"event\":{\"type\":\"x\"}}|{\"event\":{\"type\":\"timeline\"}}|{\"event\":{\"type\":\"model_changed\"}}";
    for bad in bad_list.split('|') {
        assert_eq!(parse(bad), None, "{bad}");
    }
}

#[test]
fn close_running_subagents_in_log_prefilters_noise_and_respects_rules() {
    let dir = tempfile::tempdir().expect("d");
    let log = dir.path().join("orphan.jsonl");
    // Non-compact spacing omits the exact marker bytes so prefilter skips it.
    let spaced = r#"{"event":{"type":"timeline","item":{"type": "subagent_roster","subagentId":"sub-spaced","status":"running"}}}"#;
    let body = [
        spaced.into(),
        ros_line(1, "sub-parent", "running"),
        ros_line(2, "sub-done", "running"),
        ros_line(3, "sub-done", "ended"),
        ros_line(4, "sub-live", "running"),
    ]
    .join("\n");
    let mut bytes = b"\xff\xfe noise\n{broken\n".to_vec();
    bytes.extend_from_slice(format!("{body}\n").as_bytes());
    fs::write(&log, &bytes).expect("w");
    let p = log.to_str().expect("u");
    let run = || close_running_subagents_in_log(p, Some("sub-parent"), 8, 243).expect("c");
    assert_eq!(run(), vec!["sub-live"]);
    let after = fs::read(&log).expect("r");
    let ec = |id| ended_count(&log, id);
    assert_eq!(
        (
            ec("sub-live"),
            ec("sub-spaced"),
            ec("sub-parent"),
            ec("sub-done")
        ),
        (1, 0, 0, 1)
    );
    assert!(run().is_empty() && fs::read(&log).expect("r2") == after);
}

#[test]
fn close_running_subagents_from_items_in_log_skips_write_when_clean_and_writes_running() {
    let dir = tempfile::tempdir().expect("d");
    let missing = dir.path().join("missing.jsonl");
    let h = |id: &str, status: RS| TimelineHistoryItem {
        item: Item::SubagentRoster {
            subagent_id: id.into(),
            status,
        },
        log_offset: None,
        turn_id: None,
    };
    let mut items = vec![
        h("sub-parent", RS::Running),
        h("sub-done", RS::Running),
        h("sub-done", RS::Ended),
    ];
    let close = |p: &Path, list: &[TimelineHistoryItem]| {
        close_running_subagents_from_items_in_log(
            p.to_str().expect("u"),
            list,
            Some("sub-parent"),
            8,
            243,
        )
        .expect("c")
    };
    assert!(close(&missing, &items).is_empty() && !missing.exists());
    let log = dir.path().join("items.jsonl");
    fs::write(&log, "").expect("w");
    items.push(h("sub-live", RS::Running));
    assert!(close(&missing, &items).is_empty() && !missing.exists());
    assert_eq!(close(&log, &items), vec!["sub-live"]);
    assert_eq!(ended_count(&log, "sub-live"), 1);
}

#[test]
fn read_json_timeline_persists_ended_only_when_stopped_non_reset_non_archive() {
    let dir = tempfile::tempdir().expect("d");
    let live = dir.path().join("live.jsonl");
    let mut lines = vec![ros_line(1, "sub-live", "running")];
    lines.extend((2..54).map(shell_line));
    let orig = format!("{}\n", lines.join("\n"));
    fs::write(&live, &orig).expect("w");
    let read = |p: &Path, off| {
        let s = session(p.to_str().expect("u"), AgentSessionStatus::Stopped);
        read_timeline_for_session(&s, None, off).expect("ok")
    };
    let rst = read(&live, Some(orig.len() as u64 + 100));
    assert!(rst.reset_required && fs::read_to_string(&live).expect("r") == orig);
    let res = read(&live, None);
    assert!(!res.reset_required && latest_status(&res.items, "sub-live") == Some(RS::Ended));
    assert_eq!(ended_count(&live, "sub-live"), 1);
    let arc_dir = dir.path().join("session-logs").join("archive");
    fs::create_dir_all(&arc_dir).expect("md");
    let arc_log = arc_dir.join("archived.jsonl");
    let before = format!("{}\n", ros_line(1, "sub-live", "running"));
    fs::write(&arc_log, &before).expect("w");
    let arc = read(&arc_log, None);
    assert_eq!(latest_status(&arc.items, "sub-live"), Some(RS::Ended));
    assert_eq!(fs::read_to_string(&arc_log).expect("r"), before);
}

#[test]
fn latest_effort_and_model_from_session_log_handles_reverse_prefilter_and_null_override() {
    let dir = tempfile::tempdir().expect("d");
    let empty = dir.path().join("empty.jsonl");
    fs::write(&empty, "").expect("w");
    let empty_s = session("", AgentSessionStatus::Stopped);
    assert_eq!(
        latest_effort_and_model_from_session_log(&empty_s),
        (None, None)
    );
    assert_eq!(eff_model(&dir.path().join("missing.jsonl")), (None, None));
    assert_eq!(eff_model(&empty), (None, None));
    // Exceed 64 KiB chunk boundary; escaped key omits marker bytes so prefilter skips it.
    let mut b = format!("{}\n{}\n", eff_line(1, "\"low\""), mdl_line(2, "gpt-5.0")).into_bytes();
    b.extend_from_slice(format!("{}\n", "x".repeat(1024)).repeat(80).as_bytes());
    b.extend_from_slice(b"\xff\xfe bad\n");
    let tail = format!(
        "{}{}\r\n",
        eff_line(3, "\"high\""),
        eff_line(4, "\"xhigh\"")
    );
    b.extend_from_slice(tail.as_bytes());
    b.extend_from_slice(br#"{"event":{"type":"\u0065ffort_changed","effort":"escaped"}}"#);
    b.push(b'\n');
    b.extend_from_slice(br#"{"event":{"type":"\u006dodel_changed","modelId":"escaped"}}"#);
    b.push(b'\n');
    let both = dir.path().join("both.jsonl");
    fs::write(&both, &b).expect("w");
    assert_eq!(
        eff_model(&both),
        (Some("xhigh".into()), Some("gpt-5.0".into()))
    );
    let check = |name: &str, body: String, want: (Option<String>, Option<String>)| {
        let p = dir.path().join(name);
        fs::write(&p, body).expect("w");
        assert_eq!(eff_model(&p), want, "{name}");
    };
    check(
        "e",
        format!("{}\n", eff_line(1, "\"med\"")),
        (Some("med".into()), None),
    );
    check(
        "m",
        format!("{}{}\n", mdl_line(1, "gpt-4.9"), mdl_line(2, "gpt-5.0")),
        (None, Some("gpt-5.0".into())),
    );
    let null_body = format!(
        "{}\n{}\n{}\n",
        eff_line(1, "\"high\""),
        mdl_line(2, "gpt-5.5"),
        eff_line(3, "null")
    );
    check("n", null_body, (None, Some("gpt-5.5".into())));
}
