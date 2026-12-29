use super::timeline_bidirectional_window_tests::{model, msg, roster, write_events};
use crate::features::agent_session::session_log_window::take_last_prefix_probe_bytes;
use crate::features::agent_session::timeline_filter::{
    TimelineQueryOptions, PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES, PREFIX_HEADER_PROBE_BYTES,
};
use crate::features::agent_session::timeline_window_replay::{
    read_timeline_window, TimelineWindowMode,
};
use crate::types::agent_session_stream::{
    AgentPermissionRequest, AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
    PermissionKind, SubagentRosterStatus,
};
use crate::types::agent_session_timeline::TimelineViewScope;

fn env_ev(seq: u64, event: AgentStreamEvent) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 644,
        seq,
        epoch: "e-644".to_string(),
        event,
        log_offset: None,
    }
}

fn effort_ev(seq: u64, value: Option<&str>) -> AgentStreamEventEnvelope {
    env_ev(
        seq,
        AgentStreamEvent::EffortChanged {
            effort: value.map(str::to_string),
        },
    )
}

fn perm_req_ev(seq: u64, id: &str) -> AgentStreamEventEnvelope {
    env_ev(
        seq,
        AgentStreamEvent::PermissionRequested {
            request: AgentPermissionRequest {
                id: id.to_string(),
                turn_id: None,
                kind: PermissionKind::Tool,
                title: None,
                description: None,
                actions: Vec::new(),
            },
        },
    )
}

fn perm_res_ev(seq: u64, id: &str) -> AgentStreamEventEnvelope {
    env_ev(
        seq,
        AgentStreamEvent::PermissionResolved {
            request_id: id.to_string(),
            resolution: "approved".to_string(),
        },
    )
}

#[test]
fn running_capped_prefix_ignores_header_roster_and_permissions_across_gap() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("runtime/project-1/gap-header-roster.jsonl");
    let pad1 = "a".repeat(2 * 1024 * 1024);
    let pad2 = "b".repeat(4 * 1024 * 1024 + 256 * 1024);
    write_events(
        &path,
        &[
            model(1, "m-head"),
            effort_ev(2, Some("high")),
            roster(3, 30, "sub-early", SubagentRosterStatus::Running),
            perm_req_ev(4, "perm-early"),
            msg(5, "pad-1", &pad1, None),
            roster(6, 60, "sub-early", SubagentRosterStatus::Ended),
            perm_res_ev(7, "perm-early"),
            msg(8, "pad-2", &pad2, None),
            roster(9, 90, "sub-tail-ended", SubagentRosterStatus::Running),
            roster(10, 100, "sub-tail-ended", SubagentRosterStatus::Ended),
            roster(11, 110, "sub-tail-live", SubagentRosterStatus::Running),
            perm_req_ev(12, "perm-tail-live"),
            msg(13, "tail-last", "done", None),
        ],
    );
    let check = |scope: TimelineViewScope| {
        let opts = TimelineQueryOptions {
            view_scope: scope,
            max_items: 1,
            ..TimelineQueryOptions::default()
        };
        let (h, _) =
            read_timeline_window(&path, TimelineWindowMode::Open, &opts, false, true).unwrap();
        let probed = take_last_prefix_probe_bytes();
        assert!(probed <= PREFIX_HEADER_PROBE_BYTES + PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES);
        assert_eq!(h.model.as_deref(), Some("m-head"));
        assert_eq!(h.effort.as_deref(), Some("high"));
        let perm_ids: Vec<_> = h
            .pending_permissions
            .iter()
            .map(|p| p.id.as_str())
            .collect();
        assert_eq!(perm_ids, vec!["perm-tail-live"]);
        h
    };
    let main_h = check(TimelineViewScope::Main);
    let status_of = |id: &str| {
        main_h
            .subagent_summaries
            .iter()
            .find(|s| s.subagent_id == id)
            .map(|s| s.status)
    };
    assert_eq!(status_of("sub-early"), None, "header roster leaked in main");
    assert_eq!(
        status_of("sub-tail-ended"),
        Some(SubagentRosterStatus::Ended)
    );
    assert_eq!(
        status_of("sub-tail-live"),
        Some(SubagentRosterStatus::Running)
    );
    let all_h = check(TimelineViewScope::All);
    let all_status_of = |id: &str| {
        all_h.items.iter().rev().find_map(|e| match &e.item {
            AgentTimelineItem::SubagentRoster {
                subagent_id,
                status,
            } if subagent_id == id => Some(*status),
            _ => None,
        })
    };
    assert_eq!(
        all_status_of("sub-early"),
        None,
        "header roster leaked in all"
    );
    assert_eq!(
        all_status_of("sub-tail-ended"),
        Some(SubagentRosterStatus::Ended)
    );
    assert_eq!(
        all_status_of("sub-tail-live"),
        Some(SubagentRosterStatus::Running)
    );
}

#[test]
fn running_capped_prefix_skips_header_when_window_has_model_and_effort_and_tail_overrides_header() {
    let dir = tempfile::tempdir().unwrap();
    let pad = "p".repeat(4 * 1024 * 1024 + 256 * 1024);
    let opts = TimelineQueryOptions {
        view_scope: TimelineViewScope::Main,
        max_items: 1,
        ..TimelineQueryOptions::default()
    };

    // Subcase 1: window already carries model and effort, so header 64 KiB must be skipped.
    let win_path = dir.path().join("runtime/project-1/gap-win-meta.jsonl");
    write_events(
        &win_path,
        &[
            model(1, "m-head"),
            effort_ev(2, Some("high")),
            roster(3, 30, "sub-early", SubagentRosterStatus::Running),
            msg(4, "pad", &pad, None),
            msg(5, "tail-last", "done", None),
            model(6, "m-win"),
            effort_ev(7, Some("low")),
        ],
    );
    let (wh, _) =
        read_timeline_window(&win_path, TimelineWindowMode::Open, &opts, false, true).unwrap();
    let probed = take_last_prefix_probe_bytes();
    assert!(
        probed <= PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES,
        "header probe should be skipped when window has model+effort: {probed}"
    );
    assert_eq!(wh.model.as_deref(), Some("m-win"));
    assert_eq!(wh.effort.as_deref(), Some("low"));
    assert!(wh.subagent_summaries.is_empty());

    // Subcase 2: tail prefix overrides header model and clears effort to None.
    let ov_path = dir.path().join("runtime/project-1/gap-tail-override.jsonl");
    write_events(
        &ov_path,
        &[
            model(1, "m-head"),
            effort_ev(2, Some("high")),
            msg(3, "pad", &pad, None),
            model(4, "m-tail"),
            effort_ev(5, None),
            msg(6, "tail-last", "done", None),
        ],
    );
    let (oh, _) =
        read_timeline_window(&ov_path, TimelineWindowMode::Open, &opts, false, true).unwrap();
    assert_eq!(oh.model.as_deref(), Some("m-tail"));
    assert_eq!(oh.effort, None);

    // Subcase 3: window_start <= 4 MiB keeps continuous full prefix scan.
    let small_path = dir.path().join("runtime/project-1/small-prefix.jsonl");
    write_events(
        &small_path,
        &[
            roster(1, 10, "sub-small-live", SubagentRosterStatus::Running),
            perm_req_ev(2, "perm-small-live"),
            msg(3, "mid", "m", None),
            msg(4, "last", "l", None),
        ],
    );
    let (sh, _) =
        read_timeline_window(&small_path, TimelineWindowMode::Open, &opts, false, true).unwrap();
    assert_eq!(
        sh.subagent_summaries
            .iter()
            .find(|s| s.subagent_id == "sub-small-live")
            .map(|s| s.status),
        Some(SubagentRosterStatus::Running)
    );
    let small_perms: Vec<_> = sh
        .pending_permissions
        .iter()
        .map(|p| p.id.as_str())
        .collect();
    assert_eq!(small_perms, vec!["perm-small-live"]);
}
