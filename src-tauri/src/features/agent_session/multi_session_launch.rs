use std::path::Path;

use rusqlite::Transaction;

use super::service::{
    agent_session_database_error, current_epoch_millis, AgentSessionService, SessionLaunchContext,
};
use crate::db::agent_profile_repository::AgentProfileRow;
use crate::db::agent_session_multi_repository::AgentSessionMultiRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::worktree_refcount_repository::{
    RegisterWorktreeLeaseInput, WorktreeRefcountRepository,
};
use crate::git::worktree::{cleanup_worktree, list_code_workspaces, GitBranchInfo};
use crate::types::agent_session::{
    AgentSessionKind, AgentSessionRecord, AgentSessionStatus, ManagedWorktreeStatus,
    StartAgentSessionInput, WorkspaceMode, WorktreeOwner,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{IssueRecord, IssueStatus};
use crate::types::project::ProjectSummary;

pub(super) enum LaunchPolicyRejection {
    AlreadyExists(AgentSessionRecord),
    OnlyBacklogCanStart(IssueStatus),
}

pub(super) struct ValidatedIssueSessionLaunch<'a> {
    pub(super) issue: IssueRecord,
    pub(super) session_kind: AgentSessionKind,
    pub(super) parent_session_id: Option<i64>,
    pub(super) workflow_run_node_id: Option<&'a str>,
    pub(super) previous_issue_status: IssueStatus,
}

pub(super) struct ReusableIssueWorktree {
    pub(super) workspace_path: String,
    pub(super) workspace_branch: Option<String>,
    pub(super) target_branch: Option<String>,
    pub(super) worktree_root_path: Option<String>,
}

impl ReusableIssueWorktree {
    pub(super) fn into_launch_context(
        self,
        profile: AgentProfileRow,
        log_path: String,
        command_snapshot: String,
        started_at: i64,
        origin_branch: String,
        worktree_setup_command: Option<String>,
    ) -> SessionLaunchContext {
        SessionLaunchContext {
            profile,
            working_dir: self.workspace_path.clone(),
            log_path,
            command_snapshot,
            started_at,
            workspace_mode: WorkspaceMode::Worktree,
            target_branch: self.target_branch,
            workspace_branch: self.workspace_branch,
            workspace_path: Some(self.workspace_path),
            origin_branch: Some(origin_branch),
            worktree_owner: WorktreeOwner::Redwhisk,
            worktree_root_path: self.worktree_root_path,
            worktree_setup_command,
            reused_existing_worktree: true,
        }
    }
}

pub(super) fn normalized_workflow_run_node_id(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|value| !value.is_empty())
}

pub(super) fn resolved_session_kind(input: &StartAgentSessionInput) -> AgentSessionKind {
    input
        .session_kind
        .unwrap_or(AgentSessionKind::SingleExecution)
}

pub(super) fn is_multi_session_launch(input: &StartAgentSessionInput) -> bool {
    resolved_session_kind(input) != AgentSessionKind::SingleExecution
        || input.parent_session_id.is_some()
        || normalized_workflow_run_node_id(input.workflow_run_node_id.as_deref()).is_some()
        || input.reuse_existing_worktree
}

fn validation_error(reason: &str, message: &str, detail: ErrorDetail) -> CommandError {
    CommandError::new(CommandErrorCode::AgentSessionValidationFailed, message)
        .with_reason(reason)
        .with_detail(detail)
}

pub(super) fn validate_issue_session_launch_policy<'a>(
    service: &AgentSessionService<'_>,
    input: &'a StartAgentSessionInput,
) -> Result<ValidatedIssueSessionLaunch<'a>, CommandError> {
    let issue = service
        .issue_repository
        .find_by_id(input.issue_id)
        .map_err(agent_session_database_error)?
        .ok_or_else(|| {
            CommandError::new(CommandErrorCode::IssueNotFound, "Issue not found.")
                .with_reason("issueNotFound")
                .with_detail(ErrorDetail::new("Issue").with_value("issueId", input.issue_id))
        })?;

    if issue.project_id != input.project_id {
        return Err(validation_error(
            "issueNotInProject",
            "Issue does not belong to this project.",
            ErrorDetail::new("Issue").with_value("issueId", input.issue_id),
        )
        .with_detail(ErrorDetail::new("Project").with_value("projectId", input.project_id)));
    }

    let session_kind = resolved_session_kind(input);
    let workflow_run_node_id =
        normalized_workflow_run_node_id(input.workflow_run_node_id.as_deref());
    let reject = |r| {
        Err(AgentSessionService::map_launch_policy_rejection(
            input.issue_id,
            r,
        ))
    };
    if !is_multi_session_launch(input) {
        if let Some(existing) = service
            .agent_session_repository
            .find_by_issue_id(input.issue_id)
            .map_err(agent_session_database_error)?
        {
            return reject(LaunchPolicyRejection::AlreadyExists(existing));
        }
        if !matches!(issue.status, IssueStatus::Planning | IssueStatus::Backlog) {
            return reject(LaunchPolicyRejection::OnlyBacklogCanStart(issue.status));
        }
    } else {
        if !matches!(
            issue.status,
            IssueStatus::Planning
                | IssueStatus::Backlog
                | IssueStatus::Running
                | IssueStatus::Review
        ) {
            return reject(LaunchPolicyRejection::OnlyBacklogCanStart(issue.status));
        }
        if let Some(parent_session_id) = input.parent_session_id {
            validate_parent_session(service, input.project_id, input.issue_id, parent_session_id)?;
        }
        if let Some(node_id) = workflow_run_node_id {
            if let Some(existing) =
                AgentSessionMultiRepository::new(service.issue_repository.connection())
                    .find_active_by_workflow_run_node_id(input.issue_id, node_id)
                    .map_err(agent_session_database_error)?
            {
                return reject(LaunchPolicyRejection::AlreadyExists(existing));
            }
        }
    }

    Ok(ValidatedIssueSessionLaunch {
        previous_issue_status: issue.status.clone(),
        issue,
        session_kind,
        parent_session_id: input.parent_session_id,
        workflow_run_node_id,
    })
}

fn validate_parent_session(
    service: &AgentSessionService<'_>,
    project_id: i64,
    issue_id: i64,
    parent_session_id: i64,
) -> Result<(), CommandError> {
    let parent_detail =
        || ErrorDetail::new("AgentSession").with_value("parentSessionId", parent_session_id);
    let parent = service
        .agent_session_repository
        .find_by_id(parent_session_id)
        .map_err(agent_session_database_error)?
        .filter(|record| record.project_id == project_id)
        .ok_or_else(|| {
            validation_error(
                "parentSessionNotFound",
                "Parent agent session not found.",
                parent_detail(),
            )
        })?;
    if parent.issue_id != Some(issue_id) {
        return Err(validation_error(
            "parentSessionMismatch",
            "Parent agent session does not belong to this issue.",
            parent_detail(),
        )
        .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id)));
    }
    Ok(())
}

pub(super) fn try_resolve_reusable_issue_worktree(
    service: &AgentSessionService<'_>,
    project: &ProjectSummary,
    input: &StartAgentSessionInput,
    branch_info: &GitBranchInfo,
) -> Result<Option<ReusableIssueWorktree>, CommandError> {
    if !is_multi_session_launch(input) {
        return Ok(None);
    }

    let fallback_target = normalized_workflow_run_node_id(input.target_branch.as_deref())
        .unwrap_or(branch_info.current_branch.as_str());
    let repo_path = project.repo_path.as_str();
    let validate = |path: &str, branch, target, root| {
        validate_reusable_candidate(repo_path, path, branch, target, root, fallback_target)
    };
    let refcount_repo = WorktreeRefcountRepository::new(service.issue_repository.connection());
    if let Some(m) = refcount_repo
        .find_latest_reusable_by_issue_id(input.project_id, input.issue_id)
        .map_err(agent_session_database_error)?
    {
        if let Some(hit) = validate(&m.workspace_path, m.workspace_branch, m.target_branch, None) {
            return Ok(Some(hit));
        }
    }

    let Some(existing) = service
        .agent_session_repository
        .find_latest_worktree_session_by_issue_id(input.issue_id)
        .map_err(agent_session_database_error)?
        .filter(|r| {
            r.project_id == input.project_id && r.worktree_owner == WorktreeOwner::Redwhisk
        })
    else {
        return Ok(None);
    };
    let Some(workspace_path) = normalized_workflow_run_node_id(existing.workspace_path.as_deref())
    else {
        return Ok(None);
    };
    if refcount_repo
        .find_by_workspace_path(workspace_path)
        .map_err(agent_session_database_error)?
        .is_some_and(|r| {
            r.status == ManagedWorktreeStatus::Cleaned
                || r.worktree_owner != WorktreeOwner::Redwhisk
        })
    {
        return Ok(None);
    }
    Ok(validate(
        workspace_path,
        existing.workspace_branch,
        existing.target_branch,
        existing.worktree_root_path,
    ))
}

fn validate_reusable_candidate(
    repo_path: &str,
    workspace_path: &str,
    workspace_branch: Option<String>,
    target_branch: Option<String>,
    worktree_root_path: Option<String>,
    fallback_target: &str,
) -> Option<ReusableIssueWorktree> {
    let path = Path::new(workspace_path);
    let canonical = path.is_dir().then(|| path.canonicalize().ok()).flatten()?;
    let matched = list_code_workspaces(repo_path)
        .ok()?
        .into_iter()
        .find(|r| {
            !r.is_project_root
                && Path::new(&r.path)
                    .canonicalize()
                    .is_ok_and(|p| p == canonical)
        })?;
    Some(ReusableIssueWorktree {
        workspace_path: workspace_path.to_string(),
        workspace_branch: workspace_branch
            .filter(|b| !b.trim().is_empty())
            .or_else(|| {
                (!matched.branch.is_empty() && matched.branch != "HEAD").then_some(matched.branch)
            }),
        target_branch: target_branch
            .filter(|b| !b.trim().is_empty())
            .or_else(|| Some(fallback_target.to_string())),
        worktree_root_path: worktree_root_path
            .or_else(|| path.parent().map(|p| p.to_string_lossy().to_string())),
    })
}

pub(super) fn acquire_session_worktree_lease_in_transaction(
    transaction: &Transaction<'_>,
    session: &AgentSessionRecord,
    now_ms: i64,
) -> rusqlite::Result<()> {
    if session.workspace_mode != WorkspaceMode::Worktree {
        return Ok(());
    }
    let Some(workspace_path) = normalized_workflow_run_node_id(session.workspace_path.as_deref())
    else {
        return Ok(());
    };
    WorktreeRefcountRepository::register_and_acquire_in_transaction(
        transaction,
        RegisterWorktreeLeaseInput {
            project_id: session.project_id,
            issue_id: session.issue_id,
            workspace_path,
            workspace_branch: session.workspace_branch.as_deref(),
            target_branch: session.target_branch.as_deref(),
            worktree_owner: session.worktree_owner,
            session_id: session.id,
            now_ms,
        },
    )?;
    Ok(())
}

pub(super) fn release_session_worktree_lease_in_transaction(
    transaction: &Transaction<'_>,
    session_id: i64,
    now_ms: i64,
) -> rusqlite::Result<()> {
    WorktreeRefcountRepository::release_lease_for_session_in_transaction(
        transaction,
        session_id,
        now_ms,
    )?;
    Ok(())
}

pub(super) fn rollback_failed_issue_session_in_transaction(
    transaction: &Transaction<'_>,
    project_id: i64,
    issue_id: i64,
    session_id: i64,
    previous_issue_status: IssueStatus,
    now_ms: i64,
) -> rusqlite::Result<()> {
    AgentSessionRepository::soft_delete_in_transaction(transaction, session_id, now_ms)?;
    release_session_worktree_lease_in_transaction(transaction, session_id, now_ms)?;
    if previous_issue_status != IssueStatus::Backlog {
        return Ok(());
    }
    let remaining_active =
        AgentSessionMultiRepository::list_non_deleted_by_issue_id_in_transaction(
            transaction,
            issue_id,
        )?
        .into_iter()
        .any(|s| s.id != session_id && s.status != AgentSessionStatus::Closed);
    if !remaining_active {
        IssueRepository::update_status_in_transaction(
            transaction,
            project_id,
            issue_id,
            IssueStatus::Backlog,
        )?;
    }
    Ok(())
}

pub(super) fn cleanup_owned_worktree_if_unreferenced(
    service: &AgentSessionService<'_>,
    project_id: i64,
    worktree_owner: WorktreeOwner,
    reused_existing_worktree: bool,
    workspace_path: Option<&str>,
    workspace_branch: Option<&str>,
) {
    if reused_existing_worktree || worktree_owner != WorktreeOwner::Redwhisk {
        return;
    }
    let (Some(path), Some(branch)) = (workspace_path, workspace_branch) else {
        return;
    };
    let conn = service.issue_repository.connection();
    if !matches!(
        WorktreeRefcountRepository::new(conn).count_active_refs_by_workspace_path(path),
        Ok(0)
    ) {
        return;
    }
    let Ok(project) = service.project_by_id(project_id) else {
        return;
    };
    if cleanup_worktree(&project.repo_path, path, branch).is_err() {
        return;
    }
    if let (Ok(now_ms), Ok(tx)) = (current_epoch_millis(), conn.unchecked_transaction()) {
        if WorktreeRefcountRepository::mark_cleaned_by_workspace_path_in_transaction(
            &tx, path, now_ms,
        )
        .is_ok()
        {
            let _ = tx.commit();
        }
    }
}
