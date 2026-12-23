use std::path::Path;

use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::git::operation_state::{
    git_operation_blocking_message, GitOperationBlockContext, GitOperationState,
};
use crate::git::status::read_git_snapshot;
use crate::git::worktree::{
    assess_missing_worktree, classify_merge_block, current_branch, discard_worktree_changes,
    inspect_execution_path, reconcile_worktree_with_progress, worktree_has_no_new_commits,
    GitWorktreeError, MergeBlockClassification, MissingWorktreeAssessment,
    WorktreeReconcileProgressPhase, WorktreeReconcileRequest,
};
use crate::types::agent_session::{AgentSessionRecord, WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_standalone_complete::{
    DetectStandaloneAgentCommitCompletionInput, DetectStandaloneAgentCommitCompletionResult,
};
use crate::types::completion_progress::CompletionProgressPhase;
use crate::types::errors::CommandError;
use crate::types::issue::DetectAgentCommitCompletionOutcome;

use super::service::{agent_session_database_error, AgentSessionService};
use super::standalone_complete::validate_completable_standalone_session;
use super::standalone_complete_progress::StandaloneProgressPlan;
use crate::features::issue::CompletionProgressSink;

pub(super) struct StandaloneExecutionPath {
    pub(super) path: String,
    pub(super) worktree_branch: Option<String>,
    pub(super) drifted: bool,
}

pub(super) struct StandaloneMergeBlock {
    pub(super) reason: String,
    pub(super) message: String,
}

impl AgentSessionService<'_> {
    pub fn detect_standalone_agent_commit_completion(
        &self,
        data_dir: &Path,
        input: DetectStandaloneAgentCommitCompletionInput,
        agent_sessions: &AgentSessionRegistry,
    ) -> Result<DetectStandaloneAgentCommitCompletionResult, CommandError> {
        let _project = self.project_by_id(input.project_id)?;
        let session = self.find_project_session(input.project_id, input.session_id)?;
        validate_completable_standalone_session(data_dir, &session)?;

        let detection_path = input
            .actual_path
            .as_deref()
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .map(str::to_string)
            .or_else(|| {
                agent_sessions
                    .get(session.id)
                    .and_then(|handle| handle.last_known_cwd())
                    .as_deref()
                    .map(str::trim)
                    .filter(|path| !path.is_empty())
                    .map(str::to_string)
            })
            .or_else(|| {
                session
                    .workspace_path
                    .as_deref()
                    .map(str::trim)
                    .filter(|path| !path.is_empty())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| session.working_dir.clone());

        let snapshot = match read_git_snapshot(&detection_path) {
            Ok(snapshot) => snapshot,
            Err(_) => {
                return Ok(DetectStandaloneAgentCommitCompletionResult {
                    outcome: DetectAgentCommitCompletionOutcome::NoCommitDetected,
                    head: None,
                    message: "Repository status unavailable; no new commit detected.".to_string(),
                });
            }
        };

        if snapshot.operation_state != GitOperationState::None {
            return Ok(DetectStandaloneAgentCommitCompletionResult {
                outcome: DetectAgentCommitCompletionOutcome::GitOperationBlocked,
                head: None,
                message: git_operation_blocking_message(
                    snapshot.operation_state,
                    GitOperationBlockContext::DetectCommit,
                    Some(&detection_path),
                ),
            });
        }

        if snapshot.head.is_empty() || snapshot.head == input.head_before {
            let turn_in_progress = AgentSessionRepository::new(self.issue_repository.connection())
                .is_turn_in_progress(session.id)
                .map_err(agent_session_database_error)?;
            if !turn_in_progress && !snapshot.is_clean {
                return Ok(DetectStandaloneAgentCommitCompletionResult {
                    outcome: DetectAgentCommitCompletionOutcome::CommitTurnFinishedDirty,
                    head: None,
                    message: "Auto-commit finished, but uncommitted files remain in workspace."
                        .to_string(),
                });
            }
            return Ok(DetectStandaloneAgentCommitCompletionResult {
                outcome: DetectAgentCommitCompletionOutcome::NoCommitDetected,
                head: None,
                message: "No new commit detected yet.".to_string(),
            });
        }

        Ok(DetectStandaloneAgentCommitCompletionResult {
            outcome: DetectAgentCommitCompletionOutcome::CommitDetected,
            head: Some(snapshot.head),
            message: "Commit detected. Confirm continuing completion.".to_string(),
        })
    }
}

pub(super) fn resolve_standalone_target_branch(session: &AgentSessionRecord) -> Option<String> {
    session
        .target_branch
        .as_deref()
        .map(str::trim)
        .filter(|branch| !branch.is_empty())
        .or_else(|| {
            session
                .origin_branch
                .as_deref()
                .map(str::trim)
                .filter(|branch| !branch.is_empty())
        })
        .map(str::to_string)
}

pub(super) fn resolve_standalone_execution_path(
    input_actual_path: Option<&str>,
    session: &AgentSessionRecord,
    agent_registry: &AgentSessionRegistry,
) -> StandaloneExecutionPath {
    let startup_path = session
        .workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .or_else(|| {
            let working_dir = session.working_dir.trim();
            (!working_dir.is_empty()).then_some(working_dir)
        })
        .unwrap_or_default()
        .to_string();

    let path = if let Some(user_path) = input_actual_path
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        user_path.to_string()
    } else if let Some(cwd) = agent_registry
        .get(session.id)
        .and_then(|handle| handle.last_known_cwd())
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        cwd.to_string()
    } else {
        startup_path.clone()
    };

    if path.is_empty() {
        return StandaloneExecutionPath {
            path,
            worktree_branch: None,
            drifted: false,
        };
    }

    let facts = inspect_execution_path(&path, &startup_path);
    StandaloneExecutionPath {
        path,
        worktree_branch: facts.worktree_branch,
        drifted: facts.drifted,
    }
}

pub(super) fn is_standalone_workspace_missing(
    session: &AgentSessionRecord,
    actual: &StandaloneExecutionPath,
) -> bool {
    session.workspace_mode == WorkspaceMode::Worktree
        && !actual.drifted
        && session
            .workspace_path
            .as_deref()
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .is_some_and(|path| !Path::new(path).exists())
}

pub(super) fn effective_standalone_worktree_owner(
    session: &AgentSessionRecord,
    actual: &StandaloneExecutionPath,
) -> WorktreeOwner {
    if actual.drifted {
        WorktreeOwner::External
    } else {
        session.worktree_owner
    }
}

pub(super) fn read_branch_or_default(repo_dir: &str, fallback: Option<&str>) -> String {
    current_branch(repo_dir)
        .ok()
        .or_else(|| fallback.map(str::to_string))
        .unwrap_or_default()
}

pub(super) fn assess_missing_standalone_worktree(
    repo_path: &str,
    session: &AgentSessionRecord,
) -> Result<(), String> {
    let target_branch = resolve_standalone_target_branch(session)
        .ok_or_else(|| "Missing target branch metadata for RedWhisk worktree.".to_string())?;
    let workspace_branch = session
        .workspace_branch
        .as_deref()
        .map(str::trim)
        .filter(|branch| !branch.is_empty())
        .ok_or_else(|| "Missing workspace branch metadata for RedWhisk worktree.".to_string())?;

    match assess_missing_worktree(repo_path, &target_branch, workspace_branch) {
        Ok(MissingWorktreeAssessment::ClosedOut) => Ok(()),
        Ok(MissingWorktreeAssessment::NotMerged {
            workspace_branch,
            target_branch,
        }) => Err(format!(
            "RedWhisk worktree directory is missing, and branch {workspace_branch} is not merged into {target_branch}."
        )),
        Err(error) => Err(error.to_string()),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn reconcile_standalone_worktree_with_progress(
    connection: &rusqlite::Connection,
    data_dir: &Path,
    session: &AgentSessionRecord,
    repo_path: &str,
    workspace_path: Option<&str>,
    workspace_branch: Option<&str>,
    target_branch: Option<&str>,
    discard_dirty: bool,
    progress: Option<&CompletionProgressSink<'_>>,
) -> Result<Result<StandaloneProgressPlan, StandaloneMergeBlock>, CommandError> {
    let Some(workspace_path) = workspace_path
        .map(str::trim)
        .filter(|path| !path.is_empty())
    else {
        return Ok(Err(StandaloneMergeBlock {
            reason: "git_command_failed".to_string(),
            message: "Missing agent worktree path metadata; cannot merge into target branch."
                .to_string(),
        }));
    };
    let Some(workspace_branch) = workspace_branch
        .map(str::trim)
        .filter(|branch| !branch.is_empty())
    else {
        return Ok(Err(StandaloneMergeBlock {
            reason: "git_command_failed".to_string(),
            message: "Missing agent worktree branch metadata; cannot merge into target branch."
                .to_string(),
        }));
    };
    let Some(target_branch) = target_branch
        .map(str::trim)
        .filter(|branch| !branch.is_empty())
    else {
        return Ok(Err(StandaloneMergeBlock {
            reason: "git_command_failed".to_string(),
            message: "Missing target branch metadata; cannot merge into target branch.".to_string(),
        }));
    };

    super::worktree_cleanup_gate::ensure_worktree_unreferenced(
        connection,
        workspace_path,
        &[session.id],
    )?;

    let guard = crate::agent_skill::materialization::prepare_worktree_fallback_reconcile(
        data_dir,
        Path::new(workspace_path),
        &[session.id],
    )?;

    let no_new_commits = worktree_has_no_new_commits(
        Path::new(repo_path),
        Path::new(workspace_path),
        target_branch,
        workspace_branch,
    )
    .unwrap_or(false);
    let plan = StandaloneProgressPlan::worktree_reconcile(session, discard_dirty, no_new_commits);
    let initial_detail =
        (!no_new_commits).then(|| format!("{workspace_branch} -> {target_branch}"));
    plan.emit(
        progress,
        CompletionProgressPhase::DetectingWorkspace,
        initial_detail,
    );

    if discard_dirty {
        plan.emit(
            progress,
            CompletionProgressPhase::DiscardingChanges,
            Some("git reset --hard && git clean -fd".to_string()),
        );
        if let Err(error) = discard_worktree_changes(workspace_path) {
            return Ok(Err(merge_block_from_worktree_error(&error)));
        }
    }

    match reconcile_worktree_with_progress(
        WorktreeReconcileRequest {
            repo_path: Path::new(repo_path),
            workspace_path: Path::new(workspace_path),
            workspace_branch,
            target_branch,
        },
        |phase| match phase {
            WorktreeReconcileProgressPhase::Merging => plan.emit(
                progress,
                CompletionProgressPhase::MergingWorktree,
                Some(format!("rebase {target_branch} && merge --ff-only")),
            ),
            WorktreeReconcileProgressPhase::Cleaning => plan.emit(
                progress,
                CompletionProgressPhase::CleaningWorktree,
                Some(workspace_branch.to_string()),
            ),
        },
    ) {
        Ok(()) => {
            guard.commit();
            Ok(Ok(plan))
        }
        Err(error) => Ok(Err(merge_block_from_worktree_error(&error))),
    }
}

pub(super) fn mark_standalone_worktree_cleaned_in_transaction(
    transaction: &rusqlite::Transaction<'_>,
    workspace_path: Option<&str>,
    cleaned_at: i64,
) -> rusqlite::Result<()> {
    if let Some(path) = workspace_path
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        if !Path::new(path).exists() {
            super::worktree_cleanup_gate::mark_worktree_cleaned_in_transaction(
                transaction,
                path,
                cleaned_at,
            )?;
        }
    }
    Ok(())
}

pub(super) fn merge_block_from_worktree_error(error: &GitWorktreeError) -> StandaloneMergeBlock {
    let classification = classify_merge_block(error);
    let message = match &classification {
        MergeBlockClassification::TargetDirty { path, files } => format!(
            "Target branch workspace has uncommitted changes ({files}) at {path}; cannot merge agent worktree."
        ),
        MergeBlockClassification::WorkspaceDirty { path, files } => format!(
            "Agent worktree has uncommitted changes ({files}) at {path}; resolve them before merging."
        ),
        MergeBlockClassification::MergeConflict => {
            "Agent worktree merge conflicted. Please resolve the conflicts manually.".to_string()
        }
        MergeBlockClassification::GitCommandFailed => {
            format!("Agent worktree merge failed: {error}")
        }
    };
    StandaloneMergeBlock {
        reason: classification.reason().to_string(),
        message,
    }
}

pub(super) fn build_standalone_commit_completion_prompt(title: Option<&str>, head: &str) -> String {
    let label = title
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Standalone session");
    format!(
        "Inspect the workspace changes for this standalone session, stage and commit only files directly related to the current task, and do not commit unrelated changes.\n\
Session: {label}\n\
Current HEAD: {head}\n\
Requirements:\n\
- Include only files directly related to this session\n\
- Do not commit unrelated changes\n\
- Run verification checks and inspect git status --short before committing\n\
- Use Conventional Commit format\n\
- Reply with the commit hash, commit summary, and verification commands once done\n"
    )
}
