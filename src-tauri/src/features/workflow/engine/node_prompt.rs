use crate::db::workflow_run_repository::format_initial_issue_prompt;
use crate::types::issue::IssueRecord;
use crate::types::workflow_run::WorkflowRunRecord;

use super::effects::GateBlockingItem;

pub(super) struct LaunchNodeArgs<'a> {
    pub(super) run_id: i64,
    pub(super) node_id: &'a str,
    pub(super) attempt: i64,
    pub(super) force_structured: bool,
    pub(super) enable_gate_mcp: bool,
    pub(super) workflow_run_node_id: String,
    pub(super) team_member_id: Option<i64>,
    pub(super) agent_profile_id: Option<i64>,
    pub(super) model: Option<String>,
    pub(super) instruction: String,
    pub(super) gate_reason: Option<String>,
    pub(super) rework_source_summary: Option<String>,
    pub(super) blocking: Vec<GateBlockingItem>,
    pub(super) baseline_isolation_section: Option<String>,
}

pub(super) fn build_node_prompt(
    issue: &IssueRecord,
    run: &WorkflowRunRecord,
    args: &LaunchNodeArgs<'_>,
) -> String {
    let mut parts = vec![format_initial_issue_prompt(
        issue.number,
        &issue.title,
        &issue.description,
        run.snapshot.source_context_summary.as_deref(),
    )];
    if !args.instruction.trim().is_empty() {
        parts.push(format!(
            "Workflow step instruction:\n{}",
            args.instruction.trim()
        ));
    }
    if let Some(reason) = args.gate_reason.as_deref() {
        parts.push(format!("Rework / rerun reason:\n{reason}"));
    }
    if let Some(src_summary) = args
        .rework_source_summary
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let same_as_reason = args
            .gate_reason
            .as_deref()
            .map(str::trim)
            .is_some_and(|r| r == src_summary);
        if !same_as_reason {
            parts.push(format!("Upstream feedback summary:\n{src_summary}"));
        }
    }
    if !args.blocking.is_empty() {
        parts.push(format_blocking_checklist(&args.blocking));
    }
    if let Some(baseline) = args
        .baseline_isolation_section
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parts.push(baseline.to_string());
    }
    if args.enable_gate_mcp {
        parts.push(
            "When finished, you MUST submit your result via the `submit_gate_result` MCP tool with `decision` (`pass` | `rework` | `fail` | `human`) and `summary`. When `decision` is `rework`, you MUST include a `blocking` array containing at least one item with `blocking=true`."
                .to_string(),
        );
    }
    parts.join("\n\n")
}

fn format_blocking_checklist(items: &[GateBlockingItem]) -> String {
    let mut lines = Vec::with_capacity(items.len() + 1);
    lines.push("Blocking checklist to resolve:".to_string());
    for item in items {
        let label = if item.blocking { "BLOCKING" } else { "NOTE" };
        let base = format!(
            "[{label}] [{}] {} — {}",
            item.category.as_str(),
            item.location,
            item.message
        );
        let line = match item
            .fix_requirement
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(fix) => format!("{base} (Fix: {fix})"),
            None => base,
        };
        lines.push(line);
    }
    lines.join("\n")
}
