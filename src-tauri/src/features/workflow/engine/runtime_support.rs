use std::collections::HashSet;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};

use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::agent_team_repository::AgentTeamRepository;
use crate::db::connection::{Database, DatabaseConfig};
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::db::user_profile_repository::UserProfileRepository;
use crate::db::workflow_repository::WorkflowRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::db::worktree_refcount_repository::{
    RegisterWorktreeLeaseInput, WorktreeRefcountRepository,
};
use crate::features::issue::IssueService;
use crate::git::worktree::list_code_workspaces;
use crate::types::agent_session::{AgentSessionRecord, WorktreeOwner};
use crate::types::agent_session_multi::ManagedWorktreeStatus;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::IssueRecord;
use crate::types::issue_action::IssueActionActor;
use crate::types::workflow::WorkflowExecutionSnapshot;
use crate::types::workflow_run::{
    NewWorkflowRunNodeRecord, WorkflowRunDetail, WorkflowRunNodeRecord, WorkflowRunRecord,
};

use super::effects::{EngineEffect, EngineError, EngineTransition};
use super::runtime_events::emit_workflow_issue_timeline_changed;
use super::runtime_manager::WorkflowRuntimeManager;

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
}

pub(super) fn open_db(data_dir: &Path) -> Result<Database, CommandError> {
    let db = DatabaseConfig::new(data_dir)
        .open()
        .map_err(CommandError::from)?;
    MigrationRunner::default()
        .run(&db.connection)
        .map_err(persistence_err)?;
    Ok(db)
}

pub(super) fn require_project(
    conn: &Connection,
    project_id: i64,
) -> Result<crate::types::project::ProjectSummary, CommandError> {
    ProjectRepository::new(conn)
        .find_by_id(project_id)
        .map_err(persistence_err)?
        .ok_or_else(|| CommandError::new(CommandErrorCode::ProjectNotFound, "Project not found."))
}

pub(super) fn require_issue(
    conn: &Connection,
    project_id: i64,
    issue_id: i64,
) -> Result<IssueRecord, CommandError> {
    let issue = IssueRepository::new(conn)
        .find_by_id(issue_id)
        .map_err(persistence_err)?
        .ok_or_else(|| issue_not_found(issue_id))?;
    if issue.project_id != project_id {
        return Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "Issue does not belong to this project.",
        )
        .with_reason("issueNotInProject"));
    }
    Ok(issue)
}

pub(super) fn load_run_detail(
    conn: &Connection,
    run_id: i64,
) -> Result<WorkflowRunDetail, CommandError> {
    WorkflowRunRepository::new(conn)
        .get_run_detail(run_id)
        .map_err(persistence_err)?
        .ok_or_else(|| validation_err("workflowRunNotFound", "Workflow run was not found."))
}

pub(super) fn resolve_execution_snapshot(
    conn: &Connection,
    workflow_id: Option<i64>,
    team_id: Option<i64>,
) -> Result<WorkflowExecutionSnapshot, CommandError> {
    let wf_repo = WorkflowRepository::new(conn);
    match team_id {
        Some(tid) => {
            let team = AgentTeamRepository::new(conn)
                .find_team_by_id(tid)
                .map_err(persistence_err)?
                .ok_or_else(|| validation_err("agentTeamNotFound", "Agent team was not found."))?;
            wf_repo.get_execution_snapshot_with_team(workflow_id, team)
        }
        None => wf_repo.get_execution_snapshot(workflow_id),
    }
    .map_err(persistence_err)?
    .ok_or_else(|| {
        validation_err(
            "workflowDefinitionNotFound",
            "Workflow definition was not found.",
        )
    })
}

pub(super) fn require_non_empty_id(raw: Option<&str>) -> Result<String, CommandError> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| {
            validation_err(
                "workflowNodeIdInvalid",
                "Workflow node id must not be empty.",
            )
        })
}

pub(super) fn issue_not_found(issue_id: i64) -> CommandError {
    CommandError::new(CommandErrorCode::IssueNotFound, "Issue not found.")
        .with_reason("issueNotFound")
        .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
}

pub(super) fn validation_err(reason: &'static str, message: &str) -> CommandError {
    CommandError::new(CommandErrorCode::AgentProfileValidationFailed, message).with_reason(reason)
}

pub(super) fn persistence_err(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionPersistenceFailed,
        "Workflow persistence operation failed.",
    )
    .with_reason("queryFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

pub(super) fn map_engine_error(error: EngineError) -> CommandError {
    validation_err(error.reason, &error.message)
}

pub(super) fn current_epoch_millis() -> Result<i64, CommandError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .map_err(persistence_err)
}

pub(super) fn to_new_node(node: &WorkflowRunNodeRecord) -> NewWorkflowRunNodeRecord {
    NewWorkflowRunNodeRecord {
        node_id: node.node_id.clone(),
        node_order: node.node_order,
        name: node.name.clone(),
        node_type: node.node_type,
        status: node.status,
        attempt: node.attempt,
        rework_count: node.rework_count,
        max_reworks: node.max_reworks,
        reject_to_node_id: node.reject_to_node_id.clone(),
        require_confirm_after: node.require_confirm_after,
        report_mode: node.report_mode,
        team_member_id: node.team_member_id,
        member_name_snapshot: node.member_name_snapshot.clone(),
        agent_type_snapshot: node.agent_type_snapshot.clone(),
        session_id: node.session_id,
        gate_decision: node.gate_decision,
        gate_reason: node.gate_reason.clone(),
        summary: node.summary.clone(),
        gate_result: node.gate_result.clone(),
        skip_reason: node.skip_reason.clone(),
        waiting_reason: node.waiting_reason.clone(),
        started_at: node.started_at,
        finished_at: node.finished_at,
        updated_at: node.updated_at,
    }
}

pub(super) fn rewrite_effects_run_id(effects: Vec<EngineEffect>, run_id: i64) -> Vec<EngineEffect> {
    effects
        .into_iter()
        .map(|effect| match effect {
            EngineEffect::LaunchNodeSession {
                node_id,
                attempt,
                node_type,
                force_structured,
                enable_gate_mcp,
                team_member_id,
                agent_profile_id,
                model,
                instruction,
                gate_reason,
                rework_source_summary,
                report_mode,
                workspace_path,
                ..
            } => EngineEffect::LaunchNodeSession {
                run_id,
                workflow_run_node_id: format!("run:{run_id}:node:{node_id}:attempt:{attempt}"),
                node_id,
                attempt,
                node_type,
                force_structured,
                enable_gate_mcp,
                team_member_id,
                agent_profile_id,
                model,
                instruction,
                gate_reason,
                rework_source_summary,
                report_mode,
                workspace_path,
            },
            EngineEffect::ExecuteScript {
                node_id,
                attempt,
                command,
                timeout_sec,
                workspace_path,
                ..
            } => EngineEffect::ExecuteScript {
                run_id,
                node_id,
                attempt,
                command,
                timeout_sec,
                workspace_path,
            },
            EngineEffect::AdvanceIssueToReview { issue_id, .. } => {
                EngineEffect::AdvanceIssueToReview { run_id, issue_id }
            }
            EngineEffect::LaunchSubWorkflow {
                parent_node_id,
                attempt,
                sub_workflow_id,
                nesting_depth,
                workspace_path,
                ..
            } => EngineEffect::LaunchSubWorkflow {
                parent_run_id: run_id,
                parent_node_id,
                attempt,
                sub_workflow_id,
                nesting_depth,
                workspace_path,
            },
            EngineEffect::DispatchChildIssueStageBarrier {
                node_id,
                issue_id,
                attempt,
                ..
            } => EngineEffect::DispatchChildIssueStageBarrier {
                run_id,
                node_id,
                issue_id,
                attempt,
            },
            other => other,
        })
        .collect()
}

pub(super) fn collect_sessions_to_close(
    prev_nodes: &[WorkflowRunNodeRecord],
    tr: &EngineTransition,
) -> Vec<i64> {
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    for effect in &tr.effects {
        match effect {
            EngineEffect::CloseNodeSession { session_id, .. } if seen.insert(*session_id) => {
                ids.push(*session_id);
            }
            EngineEffect::CancelActiveWork { session_ids, .. } => {
                for &sid in session_ids {
                    if seen.insert(sid) {
                        ids.push(sid);
                    }
                }
            }
            _ => {}
        }
    }
    for prev in prev_nodes {
        if let Some(old_sid) = prev.session_id {
            let changed = tr
                .state
                .nodes
                .iter()
                .find(|n| n.node_id == prev.node_id)
                .is_some_and(|n| n.session_id != Some(old_sid));
            if changed && seen.insert(old_sid) {
                ids.push(old_sid);
            }
        }
    }
    ids
}

pub(super) fn post_node_comment(
    conn: &Connection,
    runtime: &WorkflowRuntimeManager,
    run: &WorkflowRunRecord,
    node: &WorkflowRunNodeRecord,
) {
    let status_label = match node.status {
        crate::types::workflow_run::WorkflowRunNodeStatus::Succeeded => "succeeded",
        crate::types::workflow_run::WorkflowRunNodeStatus::WaitingApproval => "awaiting review",
        crate::types::workflow_run::WorkflowRunNodeStatus::Failed => "failed",
        _ => return,
    };
    let detail_text = node
        .summary
        .as_deref()
        .or(node.gate_reason.as_deref())
        .or(node.waiting_reason.as_deref())
        .unwrap_or("completed");
    let body = format!("[{}] ({status_label}): {detail_text}", node.name);
    let actor = resolve_comment_actor(conn, node);
    let turn_key = format!(
        "workflow:{}:node:{}:attempt:{}:{}",
        run.id,
        node.node_id,
        node.attempt,
        node.status.as_db_str()
    );
    let issue_svc = IssueService::new(IssueRepository::new(conn), ProjectRepository::new(conn));
    if issue_svc
        .add_issue_comment(run.issue_id, &body, actor, node.session_id, Some(&turn_key))
        .is_ok()
    {
        emit_workflow_issue_timeline_changed(runtime.app_handle(), run.issue_id, node.session_id);
    }
}

fn resolve_comment_actor(conn: &Connection, node: &WorkflowRunNodeRecord) -> IssueActionActor {
    if let Some(sid) = node.session_id {
        if let Ok(Some(session)) = AgentSessionRepository::new(conn).find_by_id(sid) {
            if let Ok(Some(profile)) =
                AgentProfileRepository::new(conn).find_profile_by_id(session.agent_profile_id)
            {
                return IssueActionActor::Agent {
                    profile_id: profile.id,
                    name_snapshot: node.member_name_snapshot.clone().unwrap_or(profile.name),
                };
            }
        }
    }
    let profile_id = UserProfileRepository::new(conn)
        .get_profile()
        .map(|p| p.id)
        .unwrap_or(1);
    IssueActionActor::User { profile_id }
}

pub(super) fn build_node_prompt(
    issue: &IssueRecord,
    run: &WorkflowRunRecord,
    args: &LaunchNodeArgs<'_>,
) -> String {
    let mut parts = vec![format!("Issue #{}: {}", issue.number, issue.title)];
    if !issue.description.trim().is_empty() {
        parts.push(format!("Description:\n{}", issue.description.trim()));
    }
    if let Some(summary) = run.snapshot.source_context_summary.as_deref() {
        parts.push(format!("Context from previous session:\n{summary}"));
    }
    if !args.instruction.trim().is_empty() {
        parts.push(format!(
            "Workflow step instruction:\n{}",
            args.instruction.trim()
        ));
    }
    if let Some(reason) = args.gate_reason.as_deref() {
        parts.push(format!("Rework / rerun reason:\n{reason}"));
    }
    if let Some(src_summary) = args.rework_source_summary.as_deref() {
        parts.push(format!("Upstream feedback summary:\n{src_summary}"));
    }
    if args.enable_gate_mcp {
        parts.push(
            "When finished, you MUST submit your result via the `submit_gate_result` MCP tool with `decision` (`pass` | `rework` | `fail` | `human`) and `summary`."
                .to_string(),
        );
    }
    parts.join("\n\n")
}

pub(super) fn bind_standalone_worktree_to_issue(
    conn: &Connection,
    repo_path: &str,
    project_id: i64,
    issue_id: i64,
    session: &AgentSessionRecord,
) -> Result<(), CommandError> {
    let Some(ws_path) = session
        .workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
    else {
        return Ok(());
    };
    if !Path::new(ws_path).is_dir() {
        return Ok(());
    }
    let ref_repo = WorktreeRefcountRepository::new(conn);
    if ref_repo
        .find_latest_reusable_by_issue_id(project_id, issue_id)
        .map_err(persistence_err)?
        .is_some()
    {
        return Ok(());
    }
    let now_ms = current_epoch_millis()?;
    if let Some(existing) = ref_repo
        .find_by_workspace_path(ws_path)
        .map_err(persistence_err)?
    {
        if existing.issue_id.is_none()
            && existing.worktree_owner == WorktreeOwner::Redwhisk
            && existing.status != ManagedWorktreeStatus::Cleaned
        {
            conn.execute(
                "UPDATE managed_worktrees SET issue_id = ?1, updated_at = ?2 WHERE id = ?3",
                params![issue_id, now_ms, existing.id],
            )
            .map_err(persistence_err)?;
        }
        return Ok(());
    }
    let is_valid_worktree = session.worktree_owner == WorktreeOwner::Redwhisk
        && list_code_workspaces(repo_path).ok().is_some_and(|roots| {
            let target_can = Path::new(ws_path).canonicalize().ok();
            roots
                .into_iter()
                .any(|r| !r.is_project_root && Path::new(&r.path).canonicalize().ok() == target_can)
        });
    if is_valid_worktree {
        let tx = conn.unchecked_transaction().map_err(persistence_err)?;
        if session.closed_at.is_none() {
            WorktreeRefcountRepository::register_and_acquire_in_transaction(
                &tx,
                RegisterWorktreeLeaseInput {
                    project_id,
                    issue_id: Some(issue_id),
                    workspace_path: ws_path,
                    workspace_branch: session.workspace_branch.as_deref(),
                    target_branch: session.target_branch.as_deref(),
                    worktree_owner: WorktreeOwner::Redwhisk,
                    session_id: session.id,
                    now_ms,
                },
            )
            .map_err(persistence_err)?;
        } else {
            tx.execute(
                "INSERT INTO managed_worktrees (
                    project_id, issue_id, workspace_path, workspace_branch, target_branch,
                    worktree_owner, ref_count, status, created_at, updated_at, cleaned_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, 'redwhisk', 0, 'released', ?6, ?6, NULL)",
                params![
                    project_id,
                    issue_id,
                    ws_path,
                    session.workspace_branch,
                    session.target_branch,
                    now_ms,
                ],
            )
            .map_err(persistence_err)?;
        }
        tx.commit().map_err(persistence_err)?;
    }
    Ok(())
}
