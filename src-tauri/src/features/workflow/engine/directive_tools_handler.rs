use rusqlite::Connection;
use serde_json::{json, Value};

use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::issue::child_issue_service::create_child_issue_record;
use crate::features::workflow::gate_mcp::socket::{
    DirectiveCompleteArgs, DirectiveCreateChildIssueArgs, DirectiveDispatchMemberArgs,
};
use crate::types::agent_session::AgentSessionKind;
use crate::types::errors::CommandError;
use crate::types::issue::{CreateChildIssueInput, IssueRecord};
use crate::types::workflow::WorkflowSnapshotMember;
use crate::types::workflow_directive::DispatchWorkflowDirectiveInput;
use crate::types::workflow_run::{
    NewWorkflowRunEventRecord, WorkflowRunDetail, WorkflowRunEventType,
};

use super::effects::RunEventDraft;
use super::runtime_events::{
    emit_workflow_issue_timeline_changed, emit_workflow_progress_event,
    emit_workflow_project_list_changed,
};
use super::runtime_service::WorkflowEngineService;
use super::runtime_support::{
    current_epoch_millis, load_run_detail, open_db, persistence_err, validation_err,
};

impl WorkflowEngineService<'_> {
    pub(super) fn dispatch_member_directive_from_socket(
        &self,
        run_id: i64,
        from_member_id: Option<i64>,
        args: DirectiveDispatchMemberArgs,
    ) -> Result<Value, CommandError> {
        let target_member_id = match args.target_member_id {
            Some(id) => Some(id),
            None => match args.target_member_name.as_deref() {
                Some(name) => {
                    let db = open_db(self.data_dir)?;
                    let detail = load_run_detail(&db.connection, run_id)?;
                    let needle = name.trim().to_ascii_lowercase();
                    let found = detail
                        .run
                        .snapshot
                        .execution
                        .members
                        .iter()
                        .find(|m| {
                            m.member.name.to_ascii_lowercase() == needle
                                || m.member.abbr.to_ascii_lowercase() == needle
                        })
                        .ok_or_else(|| {
                            validation_err(
                                "workflowDirectiveTargetNotFound",
                                "Target team member was not found in this workflow run.",
                            )
                        })?;
                    Some(found.member.id)
                }
                None => None,
            },
        };
        let resp = self.dispatch_workflow_directive(DispatchWorkflowDirectiveInput {
            run_id,
            target_member_id,
            prompt: args.prompt,
            from_member_id,
            model: None,
            effort: None,
        })?;
        Ok(json!({
            "eventSeq": resp.event.seq,
            "sessionId": resp.session_id,
            "targetMemberId": resp.target_member_id,
            "targetMemberName": resp.target_member_name,
            "origin": resp.origin,
            "directiveRoundsUsed": resp.directive_rounds_used,
        }))
    }

    pub(super) fn build_get_run_status_payload(&self, run_id: i64) -> Result<Value, CommandError> {
        let db = open_db(self.data_dir)?;
        let detail = load_run_detail(&db.connection, run_id)?;
        let children = IssueRepository::list_children_by_parent_id(
            &db.connection,
            detail.run.project_id,
            detail.run.issue_id,
        )
        .map_err(persistence_err)?;
        let team = &detail.run.snapshot.execution.team;
        let nodes: Vec<Value> = detail
            .nodes
            .iter()
            .map(|n| {
                json!({
                    "nodeId": n.node_id,
                    "nodeOrder": n.node_order,
                    "name": n.name,
                    "nodeType": n.node_type.as_db_str(),
                    "status": n.status.as_db_str(),
                    "attempt": n.attempt,
                    "teamMemberId": n.team_member_id,
                    "memberName": n.member_name_snapshot,
                    "waitingReason": n.waiting_reason,
                    "summary": n.summary,
                })
            })
            .collect();
        let child_issues: Vec<Value> = children
            .iter()
            .map(|c| {
                json!({
                    "id": c.id,
                    "number": c.number,
                    "title": c.title,
                    "status": c.status,
                    "stage": c.stage,
                })
            })
            .collect();
        let members: Vec<Value> = detail
            .run
            .snapshot
            .execution
            .members
            .iter()
            .map(|m| {
                json!({
                    "id": m.member.id,
                    "name": m.member.name,
                    "abbr": m.member.abbr,
                    "summary": m.member.summary,
                    "isLeader": team.enable_leader && team.leader_member_id == Some(m.member.id),
                })
            })
            .collect();
        Ok(json!({
            "runId": detail.run.id,
            "issueId": detail.run.issue_id,
            "status": detail.run.status.as_db_str(),
            "revision": detail.run.revision,
            "activeNodeId": detail.run.active_node_id,
            "directiveRoundsUsed": detail.run.directive_rounds_used,
            "maxDispatchRounds": team.max_dispatch_rounds,
            "enableLeader": team.enable_leader,
            "leaderMemberId": team.leader_member_id,
            "nodes": nodes,
            "childIssues": child_issues,
            "members": members,
        }))
    }

    pub(super) fn create_child_issue_from_directive(
        &self,
        run_id: i64,
        member_id: Option<i64>,
        args: DirectiveCreateChildIssueArgs,
    ) -> Result<Value, CommandError> {
        let db = open_db(self.data_dir)?;
        let detail = load_run_detail(&db.connection, run_id)?;
        let child = create_child_issue_record(
            &db.connection,
            CreateChildIssueInput {
                project_id: detail.run.project_id,
                parent_issue_id: detail.run.issue_id,
                stage: args.stage.unwrap_or(0),
                title: args.title,
                description: args.description.unwrap_or_default(),
                label_ids: args.label_ids,
                status: None,
                attachments: Vec::new(),
            },
        )?;
        let now_ms = current_epoch_millis()?;
        let event = WorkflowRunRepository::new(&db.connection)
            .append_event(&NewWorkflowRunEventRecord {
                run_id: detail.run.id,
                issue_id: detail.run.issue_id,
                project_id: detail.run.project_id,
                node_id: detail.run.active_node_id.clone(),
                event_type: WorkflowRunEventType::ChildIssueCreated,
                attempt: detail.run.directive_rounds_used,
                rework_count: 0,
                payload: super::sanitize::sanitize_event_payload(json!({
                    "childIssueId": child.id,
                    "number": child.number,
                    "title": child.title,
                    "stage": child.stage,
                    "createdByMemberId": member_id,
                })),
                created_at: now_ms,
            })
            .map_err(persistence_err)?;
        let app = self.runtime.app_handle();
        emit_workflow_progress_event(app, Some(self.runtime), &event);
        emit_workflow_project_list_changed(app, detail.run.project_id, "issue_activity");
        emit_workflow_issue_timeline_changed(app, detail.run.issue_id, None);
        self.runtime.notify_outbox_worker();
        Ok(json!({
            "childIssueId": child.id,
            "number": child.number,
            "title": child.title,
            "stage": child.stage,
        }))
    }

    pub(super) fn complete_directive_from_socket(
        &self,
        run_id: i64,
        round: i64,
        member_id: Option<i64>,
        args: DirectiveCompleteArgs,
    ) -> Result<Value, CommandError> {
        let db = open_db(self.data_dir)?;
        let detail = load_run_detail(&db.connection, run_id)?;
        let member_name = member_id.and_then(|mid| {
            detail
                .run
                .snapshot
                .execution
                .members
                .iter()
                .find(|m| m.member.id == mid)
                .map(|m| m.member.name.clone())
        });
        let now_ms = current_epoch_millis()?;
        let draft = RunEventDraft::sanitized(
            &detail.run,
            detail.run.active_node_id.clone(),
            WorkflowRunEventType::DirectiveCompleted,
            round,
            0,
            json!({
                "memberId": member_id,
                "memberName": member_name,
                "round": round,
                "summary": args.summary,
                "artifacts": args.artifacts,
            }),
            now_ms,
        );
        let event = WorkflowRunRepository::new(&db.connection)
            .append_event(&draft.to_new_record())
            .map_err(persistence_err)?;
        let _ = crate::features::issue::progress_sync::sync_workflow_progress_in_connection(
            &db.connection,
            detail.run.id,
            std::slice::from_ref(&event),
        );
        let app = self.runtime.app_handle();
        emit_workflow_progress_event(app, Some(self.runtime), &event);
        emit_workflow_issue_timeline_changed(app, detail.run.issue_id, None);
        self.runtime.notify_outbox_worker();
        Ok(json!({ "recorded": true, "eventSeq": event.seq }))
    }

    pub(super) fn record_directive_session_ended_if_pending(
        &self,
        conn: &Connection,
        session_id: i64,
        message: Option<String>,
    ) {
        let Ok(Some(session)) = AgentSessionRepository::new(conn).find_by_id(session_id) else {
            return;
        };
        if session.session_kind != AgentSessionKind::Subagent {
            return;
        }
        let Some(ref tag) = session.workflow_run_node_id else {
            return;
        };
        let Some((run_id, member_id, round)) = parse_directive_tag(tag) else {
            return;
        };
        let already_recorded: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM workflow_run_events WHERE run_id = ?1 AND event_type = 'directive_completed' AND attempt = ?2)",
                rusqlite::params![run_id, round],
                |row| row.get(0),
            )
            .unwrap_or(true);
        if already_recorded {
            return;
        }
        let summary = message.unwrap_or_else(|| "Directive session finished.".to_string());
        let _ = self.complete_directive_from_socket(
            run_id,
            round,
            Some(member_id),
            DirectiveCompleteArgs {
                summary,
                artifacts: Vec::new(),
            },
        );
    }
}

pub(super) fn build_directive_context_prompt(
    detail: &WorkflowRunDetail,
    issue: &IssueRecord,
    target_member: &WorkflowSnapshotMember,
    prompt: &str,
    origin: &str,
    round: i64,
) -> String {
    let node_lines: Vec<String> = detail
        .nodes
        .iter()
        .map(|n| {
            format!(
                "- {} ({}) [{}]: {}",
                n.node_id,
                n.name,
                n.node_type.as_db_str(),
                n.status.as_db_str()
            )
        })
        .collect();
    let mut artifacts: Vec<String> = Vec::new();
    for node in &detail.nodes {
        if let Some(list) = node
            .gate_result
            .as_ref()
            .and_then(|v| v.get("artifacts"))
            .and_then(|v| v.as_array())
        {
            for item in list.iter().filter_map(|v| v.as_str()) {
                if !artifacts.contains(&item.to_string()) {
                    artifacts.push(item.to_string());
                }
            }
        }
    }
    let member_lines: Vec<String> = detail
        .run
        .snapshot
        .execution
        .members
        .iter()
        .map(|m| {
            format!(
                "- id={} name={} ({})",
                m.member.id, m.member.name, m.member.abbr
            )
        })
        .collect();

    let mut sections = vec![
        format!(
            "Directive for @{} (origin: {}, round: {})",
            target_member.member.name, origin, round
        ),
        format!("Issue #{}: {}", issue.number, issue.title),
        format!(
            "Run #{} status: {}, revision: {}, activeNodeId: {}",
            detail.run.id,
            detail.run.status.as_db_str(),
            detail.run.revision,
            detail.run.active_node_id.as_deref().unwrap_or("none")
        ),
        format!("Workflow nodes:\n{}", node_lines.join("\n")),
        format!("Available team members:\n{}", member_lines.join("\n")),
    ];
    if !artifacts.is_empty() {
        sections.push(format!("Recent artifacts:\n- {}", artifacts.join("\n- ")));
    }
    sections.push(format!("Directive instruction:\n{prompt}"));
    sections.push(
        "Use the controlled directive MCP tools (`get_run_status`, `create_child_issue`, `propose_plan_revision`, `dispatch_member_directive`, `rerun_workflow_node`, `complete_directive`). If user feedback requires rerunning a workflow node, call `rerun_workflow_node`. Call `complete_directive` when finished. Write your final `complete_directive` summary for the end user in plain, concise natural language that matches the language of the user's directive: state the outcome and next workflow stage. Do not output internal fields or raw status enums such as `runId=`, `revision=`, `activeNodeId=`, `attempt=`, `nd-*`, `running`, `stale`, `succeeded`, or `skipped`."
            .to_string(),
    );
    sections.join("\n\n")
}

fn parse_directive_tag(tag: &str) -> Option<(i64, i64, i64)> {
    let parts: Vec<&str> = tag.split(':').collect();
    if parts.len() == 6 && parts[0] == "run" && parts[2] == "directive" && parts[4] == "round" {
        let run_id = parts[1].parse::<i64>().ok()?;
        let member_id = parts[3].parse::<i64>().ok()?;
        let round = parts[5].parse::<i64>().ok()?;
        return Some((run_id, member_id, round));
    }
    None
}
