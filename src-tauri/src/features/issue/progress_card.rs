use crate::features::workflow::engine::sanitize::sanitize_text;
use crate::types::workflow_run::{WorkflowRunDetail, WorkflowRunNodeRecord, WorkflowRunNodeStatus};

pub const PROGRESS_CARD_HEADER: &str =
    "> \u{1f916} RedWhisk \u{81ea}\u{52a8}\u{66f4}\u{65b0} · \u{672c}\u{8bc4}\u{8bba}\u{7531} RedWhisk \u{7ef4}\u{62a4}\u{ff0c}\u{8bf7}\u{52ff}\u{624b}\u{52a8}\u{7f16}\u{8f91}";
pub const DEFAULT_PROGRESS_CARD_MAX_CHARS: usize = 8_000;
const LOCAL_VIEW_HINT: &str =
    "Open RedWhisk locally to view the full workflow log and step details.";

pub(crate) fn progress_marker(run_id: i64, version: i64) -> String {
    format!("<!-- redwhisk:progress run={run_id} v={version} -->")
}

pub(crate) fn delivery_marker(session_id: i64, turn_id: &str) -> String {
    format!("<!-- redwhisk:delivery session={session_id} turn={turn_id} -->")
}

pub(crate) fn render_workflow_progress_card(
    detail: &WorkflowRunDetail,
    version: i64,
    max_chars: usize,
) -> String {
    let limit = max_chars.min(DEFAULT_PROGRESS_CARD_MAX_CHARS);
    let marker = progress_marker(detail.run.id, version);
    let workflow_name = sanitize_cell(&detail.run.workflow_name_snapshot);
    let team_name = sanitize_cell(&detail.run.team_name_snapshot);
    let status_label = detail.run.status.as_db_str();
    let duration = format_duration_ms(
        detail.run.started_at,
        detail.run.finished_at.unwrap_or(detail.run.updated_at),
    );
    let header_block = format!(
        "{PROGRESS_CARD_HEADER}\n{marker}\n\n**Workflow**: {workflow_name} · **Team**: {team_name}\n**Status**: {status_label} · **Duration**: {duration}\n\n"
    );

    let full = build_with_rows(&header_block, &detail.nodes, 0, None);
    if full.chars().count() <= limit {
        return full;
    }

    let collapsible = count_leading_completed(&detail.nodes);
    for collapse_count in 1..=collapsible {
        let collapsed = build_with_rows(&header_block, &detail.nodes, collapse_count, None);
        if collapsed.chars().count() <= limit {
            return collapsed;
        }
    }

    for note_cap in [160usize, 80, 40, 16] {
        let shrunk = build_with_rows(
            &header_block,
            &detail.nodes,
            collapsible.max(detail.nodes.len().saturating_sub(3)),
            Some(note_cap),
        );
        if shrunk.chars().count() <= limit {
            return shrunk;
        }
    }

    let minimal = format!(
        "{PROGRESS_CARD_HEADER}\n{marker}\n\n**Workflow**: {workflow_name} · **Status**: {status_label} · **Duration**: {duration}\n\n> Collapsed all step details. {LOCAL_VIEW_HINT}\n"
    );
    truncate_chars(&minimal, limit)
}

fn build_with_rows(
    header_block: &str,
    nodes: &[WorkflowRunNodeRecord],
    collapse_count: usize,
    note_cap: Option<usize>,
) -> String {
    let mut out = String::from(header_block);
    out.push_str("| Step | Assignee | Status | Notes |\n| --- | --- | --- | --- |\n");
    if collapse_count > 0 {
        out.push_str(&format!(
            "| … | - | collapsed | Collapsed {collapse_count} earlier completed step(s) ({LOCAL_VIEW_HINT}) |\n"
        ));
    }
    let start_idx = collapse_count.min(nodes.len());
    for node in &nodes[start_idx..] {
        let step = sanitize_cell(&node.name);
        let actor = node
            .member_name_snapshot
            .as_deref()
            .map(sanitize_cell)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "-".to_string());
        let status = node_status_label(node.status);
        let raw_note = node
            .summary
            .as_deref()
            .or(node.waiting_reason.as_deref())
            .or(node.gate_reason.as_deref())
            .or(node.skip_reason.as_deref())
            .unwrap_or("-");
        let mut note = sanitize_cell(raw_note);
        if let Some(cap) = note_cap {
            note = truncate_chars(&note, cap);
        }
        out.push_str(&format!("| {step} | {actor} | {status} | {note} |\n"));
    }
    if collapse_count > 0 {
        out.push_str(&format!("\n> {LOCAL_VIEW_HINT}\n"));
    }
    out
}

fn count_leading_completed(nodes: &[WorkflowRunNodeRecord]) -> usize {
    nodes
        .iter()
        .take_while(|n| {
            matches!(
                n.status,
                WorkflowRunNodeStatus::Succeeded | WorkflowRunNodeStatus::Skipped
            )
        })
        .count()
}

fn sanitize_cell(raw: &str) -> String {
    sanitize_text(raw)
        .replace(['\r', '\n'], " ")
        .replace('|', "\\|")
        .trim()
        .to_string()
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    if max_chars <= 1 {
        return text.chars().take(max_chars).collect();
    }
    let mut s: String = text.chars().take(max_chars - 1).collect();
    s.push('…');
    s
}

fn node_status_label(status: WorkflowRunNodeStatus) -> &'static str {
    match status {
        WorkflowRunNodeStatus::Pending => "pending",
        WorkflowRunNodeStatus::Running => "running",
        WorkflowRunNodeStatus::WaitingApproval => "waiting_approval",
        WorkflowRunNodeStatus::WaitingChildren => "waiting_children",
        WorkflowRunNodeStatus::Succeeded => "succeeded",
        WorkflowRunNodeStatus::Skipped => "skipped",
        WorkflowRunNodeStatus::Stale => "stale",
        WorkflowRunNodeStatus::Failed => "failed",
    }
}

fn format_duration_ms(start_ms: i64, end_ms: i64) -> String {
    let elapsed_ms = (end_ms - start_ms).max(0);
    let secs = elapsed_ms / 1000;
    if secs < 60 {
        format!("{secs}s")
    } else if secs < 3600 {
        format!("{}m{}s", secs / 60, secs % 60)
    } else {
        format!("{}h{}m", secs / 3600, (secs % 3600) / 60)
    }
}
