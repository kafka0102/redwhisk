use std::fs;
use std::path::Path;

use crate::features::agent_session::timeline::{
    read_timeline_from_log_path_since, take_last_incremental_read_stats, IncrementalReadStats,
    StructuredTimelineHistory,
};
use crate::types::agent_session::TimelineHistoryItem;
use crate::types::agent_session_stream::{
    AgentPermissionRequest, AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
    PermissionKind, SubagentRosterStatus, ToolCallDetail, ToolCallStatus,
};

pub(super) fn ev(seq: u64, event: AgentStreamEvent) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 42,
        seq,
        epoch: "e".into(),
        event,
        log_offset: None,
    }
}
pub(super) fn tl(seq: u64, item: AgentTimelineItem) -> AgentStreamEventEnvelope {
    ev(
        seq,
        AgentStreamEvent::Timeline {
            item,
            turn_id: Some("t".into()),
            seq,
            timestamp: seq as i64,
        },
    )
}
pub(super) fn roster(seq: u64, id: &str, status: SubagentRosterStatus) -> AgentStreamEventEnvelope {
    tl(
        seq,
        AgentTimelineItem::SubagentRoster {
            subagent_id: id.into(),
            status,
        },
    )
}
pub(super) fn msg(seq: u64, id: &str, text: &str) -> AgentStreamEventEnvelope {
    tl(
        seq,
        AgentTimelineItem::AssistantMessage {
            text: text.into(),
            message_id: Some(id.into()),
            subagent_id: None,
        },
    )
}
pub(super) fn shell(seq: u64, id: &str) -> AgentStreamEventEnvelope {
    let detail = ToolCallDetail::Shell {
        command: id.into(),
        output: Some("ok".into()),
        exit_code: Some(0),
    };
    tl(
        seq,
        AgentTimelineItem::ToolCall {
            call_id: id.into(),
            name: "sh".into(),
            detail,
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: None,
        },
    )
}
pub(super) fn perm(seq: u64, id: &str, resolved: bool) -> AgentStreamEventEnvelope {
    if resolved {
        return ev(
            seq,
            AgentStreamEvent::PermissionResolved {
                request_id: id.into(),
                resolution: "allow".into(),
            },
        );
    }
    let request = AgentPermissionRequest {
        id: id.into(),
        turn_id: Some("t".into()),
        kind: PermissionKind::Tool,
        title: Some(id.into()),
        description: None,
        actions: vec![],
    };
    ev(seq, AgentStreamEvent::PermissionRequested { request })
}
pub(super) fn eff(seq: u64, v: Option<&str>) -> AgentStreamEventEnvelope {
    ev(
        seq,
        AgentStreamEvent::EffortChanged {
            effort: v.map(Into::into),
        },
    )
}
pub(super) fn mdl(seq: u64, id: &str) -> AgentStreamEventEnvelope {
    ev(
        seq,
        AgentStreamEvent::ModelChanged {
            model_id: id.into(),
        },
    )
}
pub(super) fn put(path: &Path, events: &[AgentStreamEventEnvelope], append: bool) -> Vec<u64> {
    if let Some(p) = path.parent() {
        fs::create_dir_all(p).expect("mkdir");
    }
    let mut body = if append {
        fs::read_to_string(path).expect("read")
    } else {
        String::new()
    };
    let offsets = events
        .iter()
        .map(|e| {
            let off = body.len() as u64;
            body.push_str(&serde_json::to_string(e).expect("json"));
            body.push('\n');
            off
        })
        .collect();
    fs::write(path, body).expect("write");
    offsets
}
pub(super) fn has_r(items: &[TimelineHistoryItem], id: &str, st: SubagentRosterStatus) -> bool {
    items.iter().any(|e| matches!(&e.item, AgentTimelineItem::SubagentRoster { subagent_id, status } if subagent_id == id && *status == st))
}
pub(super) fn tool_ids(items: &[TimelineHistoryItem]) -> Vec<&str> {
    items
        .iter()
        .filter_map(|e| match &e.item {
            AgentTimelineItem::ToolCall {
                call_id,
                subagent_id: None,
                ..
            } => Some(call_id.as_str()),
            _ => None,
        })
        .collect()
}
pub(super) fn pids(h: &StructuredTimelineHistory) -> Vec<&str> {
    h.pending_permissions
        .iter()
        .map(|p| p.id.as_str())
        .collect()
}
pub(super) fn read_s(p: &Path, c: Option<u64>) -> (StructuredTimelineHistory, bool) {
    read_timeline_from_log_path_since(p.to_str().expect("utf8"), c).expect("read")
}
pub(super) fn len(p: &Path) -> u64 {
    fs::metadata(p).expect("meta").len()
}
pub(super) const ZERO: IncrementalReadStats = IncrementalReadStats {
    prefix_bytes_read: 0,
    tail_bytes_read: 0,
};

#[test]
fn hot_hit_append_seeks_cursor_and_merges_state() {
    let dir = tempfile::tempdir().expect("dir");
    let p = dir.path().join("hot.jsonl");
    let off = put(
        &p,
        &[
            roster(1, "s1", SubagentRosterStatus::Ended),
            perm(2, "pk", false),
            perm(3, "pr", false),
            eff(4, Some("high")),
            mdl(5, "m1"),
            msg(6, "a", "old"),
        ],
        false,
    );
    let _ = read_s(&p, None);
    let app1 = put(
        &p,
        &[
            perm(7, "pr", true),
            perm(8, "pn", false),
            eff(9, None),
            mdl(10, "m2"),
            msg(11, "b", "new"),
        ],
        true,
    );
    let new_len = len(&p);
    let (h, reset) = read_s(&p, Some(off[5]));
    let s = take_last_incremental_read_stats();
    assert!(
        !reset
            && s.prefix_bytes_read == 0
            && s.tail_bytes_read > 0
            && s.tail_bytes_read <= new_len - off[5]
    );
    assert!(has_r(&h.items, "s1", SubagentRosterStatus::Ended) && pids(&h) == vec!["pk", "pn"]);
    assert_eq!(
        (h.effort.as_deref(), h.model.as_deref()),
        (None, Some("m2"))
    );
    assert!(h.items.iter().any(|e| matches!(&e.item, AgentTimelineItem::AssistantMessage { text, .. } if text.as_str() == "new")));
    assert!(!h.items.iter().any(|e| matches!(&e.item, AgentTimelineItem::AssistantMessage { text, .. } if text.as_str() == "old")));
    put(&p, &[eff(12, Some("low"))], true);
    let (h2, _) = read_s(&p, Some(app1[4]));
    assert!(
        take_last_incremental_read_stats().prefix_bytes_read == 0
            && h2.effort.as_deref() == Some("low")
    );
}

#[test]
fn hot_hit_at_eof_reads_zero_bytes_and_preserves_state() {
    let dir = tempfile::tempdir().expect("dir");
    let p = dir.path().join("eof.jsonl");
    put(
        &p,
        &[
            roster(1, "s1", SubagentRosterStatus::Ended),
            perm(2, "p1", false),
            eff(3, Some("med")),
            mdl(4, "m1"),
        ],
        false,
    );
    let _ = read_s(&p, None);
    let (h, reset) = read_s(&p, Some(len(&p)));
    assert_eq!(take_last_incremental_read_stats(), ZERO);
    assert!(!reset && has_r(&h.items, "s1", SubagentRosterStatus::Ended) && pids(&h) == vec!["p1"]);
    assert_eq!(
        (h.effort.as_deref(), h.model.as_deref()),
        (Some("med"), Some("m1"))
    );
}

#[test]
fn hot_hit_gap_scans_only_unseen_prefix_and_back_cursor_never_regresses() {
    let dir = tempfile::tempdir().expect("dir");
    let p = dir.path().join("gap.jsonl");
    put(
        &p,
        &[
            roster(1, "s1", SubagentRosterStatus::Running),
            eff(2, Some("low")),
            perm(3, "po", false),
            msg(4, "1", "l1"),
        ],
        false,
    );
    let _ = read_s(&p, None);
    let scanned = len(&p);
    let app = put(
        &p,
        &[
            roster(5, "s1", SubagentRosterStatus::Ended),
            eff(6, Some("high")),
            perm(7, "po", true),
            perm(8, "pg", false),
            msg(9, "2", "l2"),
            msg(10, "3", "l3"),
        ],
        true,
    );
    let total = len(&p);
    let (g, reset) = read_s(&p, Some(app[4]));
    let s = take_last_incremental_read_stats();
    assert!(
        !reset && s.prefix_bytes_read == app[5] - scanned && s.tail_bytes_read == total - app[4]
    );
    assert!(
        has_r(&g.items, "s1", SubagentRosterStatus::Ended)
            && g.effort.as_deref() == Some("high")
            && pids(&g) == vec!["pg"]
    );
    let (rw, _) = read_s(&p, Some(0));
    assert!(
        take_last_incremental_read_stats().prefix_bytes_read == 0
            && has_r(&rw.items, "s1", SubagentRosterStatus::Ended)
    );
    assert!(rw.effort.as_deref() == Some("high") && pids(&rw) == vec!["pg"]);
}

#[test]
fn cold_miss_prefilters_prefix_and_populates_cache() {
    let dir = tempfile::tempdir().expect("dir");
    let p = dir.path().join("cold.jsonl");
    let off = put(
        &p,
        &[
            roster(1, "sc", SubagentRosterStatus::Ended),
            mdl(2, "mc"),
            perm(3, "pc", false),
            msg(4, "1", "a"),
            msg(5, "2", "b"),
        ],
        false,
    );
    let total = len(&p);
    let (h, reset) = read_s(&p, Some(off[3]));
    let s = take_last_incremental_read_stats();
    assert!(!reset && s.prefix_bytes_read == off[4] && s.tail_bytes_read == total - off[3]);
    assert!(
        has_r(&h.items, "sc", SubagentRosterStatus::Ended)
            && h.model.as_deref() == Some("mc")
            && pids(&h) == vec!["pc"]
    );
    put(&p, &[msg(6, "3", "c")], true);
    let _ = read_s(&p, Some(off[4]));
    assert_eq!(take_last_incremental_read_stats().prefix_bytes_read, 0);
}
