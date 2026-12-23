use std::path::Path;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::features::issue::CompletionProgressSink;
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::git::operation_state::{
    git_operation_blocking_message, GitOperationBlockContext, GitOperationState,
};
use crate::git::status::{read_git_snapshot, GitSnapshot};
use crate::types::agent_session::{AgentSessionRecord, WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_standalone_complete::{
    CompleteStandaloneAgentSessionInput, CompleteStandaloneAgentSessionResult,
};
use crate::types::completion_progress::{CompletionNoMergeReason, CompletionProgressPhase};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_completion::{CompleteIssueFlowAction, DirtyWorkspaceOption};

use super::lifecycle::{
    inject_prompt, runtime_transport_from_raw, InjectRuntimePorts, RuntimeTransport,
};
use super::log_path::is_completed_standalone_session;
use super::service::{normalize_submitted_prompt, AgentSessionService};
use super::standalone_complete_git::{
    assess_missing_standalone_worktree, build_standalone_commit_completion_prompt,
    effective_standalone_worktree_owner, is_standalone_workspace_missing, read_branch_or_default,
    reconcile_standalone_worktree_with_progress, resolve_standalone_execution_path,
    resolve_standalone_target_branch, StandaloneExecutionPath, StandaloneMergeBlock,
};
use super::standalone_complete_progress::emit_no_merge_and_archive;

pub(super) struct StandaloneCompleteCtx<'a> {
    pub(super) data_dir: &'a Path,
    pub(super) session: &'a AgentSessionRecord,
    pub(super) actual: &'a StandaloneExecutionPath,
    pub(super) target_branch: Option<String>,
    pub(super) workspace_branch: Option<String>,
    pub(super) ignore_dirty: bool,
}

impl AgentSessionService<'_> {
    #[cfg(test)]
    pub fn complete_standalone_agent_session(
        &self,
        data_dir: &Path,
        input: CompleteStandaloneAgentSessionInput,
        pty_sessions: &PtySessionManager,
        agent_sessions: &AgentSessionRegistry,
        project_terminals: Option<&ProjectTerminalRegistry>,
    ) -> Result<CompleteStandaloneAgentSessionResult, CommandError> {
        self.complete_standalone_agent_session_with_progress(
            data_dir,
            input,
            pty_sessions,
            agent_sessions,
            project_terminals,
            None,
        )
    }

    pub fn complete_standalone_agent_session_with_progress(
        &self,
        data_dir: &Path,
        input: CompleteStandaloneAgentSessionInput,
        pty_sessions: &PtySessionManager,
        agent_sessions: &AgentSessionRegistry,
        project_terminals: Option<&ProjectTerminalRegistry>,
        progress: Option<&CompletionProgressSink<'_>>,
    ) -> Result<CompleteStandaloneAgentSessionResult, CommandError> {
        let project = self.project_by_id(input.project_id)?;
        let session = self.find_project_session(input.project_id, input.session_id)?;
        validate_completable_standalone_session(data_dir, &session)?;

        let actual = resolve_standalone_execution_path(
            input.actual_path.as_deref(),
            &session,
            agent_sessions,
        );
        let target_branch = resolve_standalone_target_branch(&session);
        let workspace_branch = if actual.drifted && actual.worktree_branch.is_some() {
            actual.worktree_branch.clone()
        } else {
            session.workspace_branch.clone().or_else(|| {
                input
                    .branch_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|b| !b.is_empty())
                    .map(str::to_string)
            })
        };
        let mut ctx = StandaloneCompleteCtx {
            data_dir,
            session: &session,
            actual: &actual,
            target_branch,
            workspace_branch,
            ignore_dirty: false,
        };

        if input.dirty_decision == Some(DirtyWorkspaceOption::Cancel)
            || input.continue_after_commit == Some(false)
        {
            return Ok(project_standalone_result(
                &ctx,
                CompleteIssueFlowAction::Cancelled,
                "Standalone session completion cancelled.",
                None,
                None,
                None,
                false,
            ));
        }

        if session.workspace_mode != WorkspaceMode::Worktree {
            return self.finish_standalone_completion(
                &ctx,
                pty_sessions,
                agent_sessions,
                project_terminals,
                false,
            );
        }

        let workspace_missing = is_standalone_workspace_missing(&session, &actual);
        let effective_owner = effective_standalone_worktree_owner(&session, &actual);

        if workspace_missing {
            if effective_owner == WorktreeOwner::Redwhisk {
                if let Err(err_msg) =
                    assess_missing_standalone_worktree(&project.repo_path, &session)
                {
                    return Ok(project_standalone_result(
                        &ctx,
                        CompleteIssueFlowAction::Blocked,
                        err_msg,
                        None,
                        None,
                        None,
                        false,
                    ));
                }
            }
            emit_no_merge_and_archive(
                &session,
                progress,
                CompletionNoMergeReason::AlreadyMerged,
                None,
            );
            return self.finish_standalone_completion(
                &ctx,
                pty_sessions,
                agent_sessions,
                project_terminals,
                false,
            );
        }

        let detection_path = if !actual.path.is_empty() {
            actual.path.as_str()
        } else {
            session.working_dir.as_str()
        };
        let snapshot = read_git_snapshot(detection_path).unwrap_or_else(|_| empty_clean_snapshot());

        if snapshot.operation_state != GitOperationState::None {
            let message = git_operation_blocking_message(
                snapshot.operation_state,
                GitOperationBlockContext::CompleteIssue,
                Some(detection_path),
            );
            return Ok(project_standalone_result(
                &ctx,
                CompleteIssueFlowAction::Blocked,
                message,
                Some("git_operation".to_string()),
                None,
                None,
                false,
            ));
        }

        if input.dirty_decision == Some(DirtyWorkspaceOption::AutoCommit)
            && input.continue_after_commit != Some(true)
        {
            return self.trigger_standalone_auto_commit(
                &ctx,
                &snapshot,
                pty_sessions,
                agent_sessions,
            );
        }

        let dirty_skipped = input.ignore_dirty == Some(true)
            || input.dirty_decision == Some(DirtyWorkspaceOption::Skip);
        let effective_ignore_dirty = dirty_skipped || input.continue_after_commit == Some(true);
        let skip_dirty_prompt = effective_ignore_dirty
            || (effective_owner == WorktreeOwner::External
                && input.worktree_cleanup_decision == Some(false));
        if !snapshot.is_clean && !skip_dirty_prompt {
            return Ok(project_standalone_result(
                &ctx,
                CompleteIssueFlowAction::PromptDirtyDecision,
                "Workspace has uncommitted changes. Choose auto-commit, skip, or cancel.",
                None,
                None,
                None,
                false,
            ));
        }
        ctx.ignore_dirty = effective_ignore_dirty;

        let current_branch = read_branch_or_default(detection_path, ctx.target_branch.as_deref());
        let branch_mismatch = ctx.target_branch.as_deref() != Some(current_branch.as_str());
        if !branch_mismatch {
            emit_no_merge_and_archive(
                &session,
                progress,
                CompletionNoMergeReason::CurrentBranch,
                (!current_branch.is_empty()).then_some(current_branch),
            );
            return self.finish_standalone_completion(
                &ctx,
                pty_sessions,
                agent_sessions,
                project_terminals,
                false,
            );
        }

        let reconcile_path = if actual.drifted {
            Some(actual.path.as_str())
        } else {
            session.workspace_path.as_deref()
        };

        match effective_owner {
            WorktreeOwner::Redwhisk => {
                let plan = match reconcile_standalone_worktree_with_progress(
                    self.issue_repository.connection(),
                    ctx.data_dir,
                    &session,
                    &project.repo_path,
                    reconcile_path,
                    ctx.workspace_branch.as_deref(),
                    ctx.target_branch.as_deref(),
                    dirty_skipped,
                    progress,
                )? {
                    Ok(plan) => plan,
                    Err(block) => return Ok(blocked_from_merge(&ctx, block)),
                };
                plan.emit(
                    progress,
                    CompletionProgressPhase::ArchivingAndCompleting,
                    None,
                );
                self.finish_standalone_completion(
                    &ctx,
                    pty_sessions,
                    agent_sessions,
                    project_terminals,
                    true,
                )
            }
            WorktreeOwner::External => match input.worktree_cleanup_decision {
                None => Ok(project_standalone_result(
                    &ctx,
                    CompleteIssueFlowAction::ConfirmWorktreeCleanup,
                    "External worktree detected. Confirm whether to merge and remove it.",
                    None,
                    None,
                    None,
                    false,
                )),
                Some(false) => {
                    emit_no_merge_and_archive(
                        &session,
                        progress,
                        CompletionNoMergeReason::KeepExternalWorktree,
                        None,
                    );
                    self.finish_standalone_completion(
                        &ctx,
                        pty_sessions,
                        agent_sessions,
                        project_terminals,
                        false,
                    )
                }
                Some(true) => {
                    let plan = match reconcile_standalone_worktree_with_progress(
                        self.issue_repository.connection(),
                        ctx.data_dir,
                        &session,
                        &project.repo_path,
                        reconcile_path,
                        ctx.workspace_branch.as_deref(),
                        ctx.target_branch.as_deref(),
                        dirty_skipped,
                        progress,
                    )? {
                        Ok(plan) => plan,
                        Err(block) => return Ok(blocked_from_merge(&ctx, block)),
                    };
                    plan.emit(
                        progress,
                        CompletionProgressPhase::ArchivingAndCompleting,
                        None,
                    );
                    self.finish_standalone_completion(
                        &ctx,
                        pty_sessions,
                        agent_sessions,
                        project_terminals,
                        true,
                    )
                }
            },
        }
    }

    fn trigger_standalone_auto_commit(
        &self,
        ctx: &StandaloneCompleteCtx<'_>,
        snapshot: &GitSnapshot,
        pty_sessions: &PtySessionManager,
        agent_sessions: &AgentSessionRegistry,
    ) -> Result<CompleteStandaloneAgentSessionResult, CommandError> {
        let prompt =
            build_standalone_commit_completion_prompt(ctx.session.title.as_deref(), &snapshot.head);
        let runtime_prompt = match runtime_transport_from_raw(&ctx.session.display_mode)? {
            RuntimeTransport::InteractiveTui => {
                normalize_submitted_prompt(prompt.trim_end_matches('\n'))
            }
            RuntimeTransport::StructuredJson => prompt,
        };
        inject_prompt(
            &ctx.session.display_mode,
            ctx.session.id,
            &runtime_prompt,
            InjectRuntimePorts {
                pty: pty_sessions,
                registry: agent_sessions,
            },
        )?;
        let _ = AgentSessionRepository::new(self.issue_repository.connection())
            .update_current_turn_source(ctx.session.id, "completion");

        Ok(project_standalone_result(
            ctx,
            CompleteIssueFlowAction::WaitingAutoCommit,
            "Requested agent auto-commit. Confirm after the commit is created.",
            None,
            Some(snapshot.head.clone()),
            None,
            false,
        ))
    }
}

pub(super) fn validate_completable_standalone_session(
    data_dir: &Path,
    session: &AgentSessionRecord,
) -> Result<(), CommandError> {
    if session.issue_id.is_some() {
        return Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "Sessions linked to an Issue cannot be completed as standalone sessions.",
        )
        .with_reason("standaloneSessionRequired")
        .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id)));
    }
    if is_completed_standalone_session(
        data_dir,
        session.status.clone(),
        session.issue_id,
        &session.log_path,
    ) {
        return Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "This standalone Agent Session has already been completed.",
        )
        .with_reason("standaloneSessionAlreadyCompleted")
        .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id)));
    }
    Ok(())
}

fn empty_clean_snapshot() -> GitSnapshot {
    GitSnapshot {
        head: String::new(),
        status_porcelain: String::new(),
        changed_files: Vec::new(),
        operation_state: GitOperationState::None,
        is_clean: true,
    }
}

fn blocked_from_merge(
    ctx: &StandaloneCompleteCtx<'_>,
    block: StandaloneMergeBlock,
) -> CompleteStandaloneAgentSessionResult {
    project_standalone_result(
        ctx,
        CompleteIssueFlowAction::Blocked,
        block.message,
        Some(block.reason),
        None,
        None,
        false,
    )
}

pub(super) fn project_standalone_result(
    ctx: &StandaloneCompleteCtx<'_>,
    action: CompleteIssueFlowAction,
    message: impl Into<String>,
    merge_block_reason: Option<String>,
    head_before: Option<String>,
    archive_log_path: Option<String>,
    worktree_cleaned: bool,
) -> CompleteStandaloneAgentSessionResult {
    CompleteStandaloneAgentSessionResult {
        action,
        session_id: ctx.session.id,
        message: message.into(),
        merge_block_reason,
        target_branch: ctx.target_branch.clone(),
        workspace_branch: ctx.workspace_branch.clone(),
        workspace_path: ctx.session.workspace_path.clone(),
        actual_path: (!ctx.actual.path.is_empty()).then(|| ctx.actual.path.clone()),
        drifted: ctx.actual.drifted,
        head_before,
        archive_log_path,
        worktree_cleaned,
        ignore_dirty: ctx.ignore_dirty,
    }
}
