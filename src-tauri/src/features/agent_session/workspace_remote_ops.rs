//! 变更 Activity 工作区远端操作：pull / push / delete worktree。
//! 从 `workspace.rs` 拆出，避免继续胀大白名单主文件。

use std::path::{Path, PathBuf};

use crate::git::worktree::cleanup_worktree;
use crate::types::agent_session::AgentSessionStatus;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::session_workspace::ProjectWorkspaceInput;

use super::workspace::{
    canonical_workspace_root, list_code_workspace_roots, map_git_command_error,
    workspace_persistence_error, SessionWorkspaceService,
};

impl<'connection> SessionWorkspaceService<'connection> {
    /// 仅允许项目主 checkout 拉取。
    pub fn pull(&self, input: ProjectWorkspaceInput) -> Result<(), CommandError> {
        let root = self.require_project_root_for_remote_ops(&input)?;
        crate::git::remote::pull(&root).map_err(map_pull_error)
    }

    /// 仅允许项目主 checkout 推送（安全策略见 `git::remote::push`）。
    pub fn push(&self, input: ProjectWorkspaceInput) -> Result<(), CommandError> {
        let root = self.require_project_root_for_remote_ops(&input)?;
        crate::git::remote::push(&root).map_err(map_push_error)
    }

    /// 删除 linked worktree（禁止主 checkout；running turn 拒绝）。
    pub fn delete_worktree(&self, input: ProjectWorkspaceInput) -> Result<(), CommandError> {
        let workspace_path = input.workspace_path.as_deref().ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Deleting a worktree requires a workspace path.",
            )
            .with_reason("worktreePathRequired")
        })?;

        let project = self
            .project_repository
            .find_by_id(input.project_id)
            .map_err(workspace_persistence_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::ProjectNotFound, "Project 不存在。")
                    .with_detail(
                        ErrorDetail::new("Project").with_value("projectId", input.project_id),
                    )
            })?;

        let roots = list_code_workspace_roots(Path::new(&project.repo_path))?.roots;
        let target = roots
            .iter()
            .find(|root| root.path == workspace_path)
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentSessionValidationFailed,
                    "Code workspace not found.",
                )
                .with_reason("codeWorkspaceNotFound")
                .with_detail(
                    ErrorDetail::new("WorkspaceRoot")
                        .with_value("path", workspace_path.to_string()),
                )
            })?;

        if target.is_project_root {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Cannot delete the project main checkout.",
            )
            .with_reason("cannotDeleteProjectRoot")
            .with_detail(
                ErrorDetail::new("WorkspaceRoot").with_value("path", workspace_path.to_string()),
            ));
        }

        let sessions = self
            .agent_session_repository
            .list_by_project_id(input.project_id)
            .map_err(workspace_persistence_error)?;
        let has_running_turn = sessions.iter().any(|session| {
            session.workspace_path.as_deref() == Some(workspace_path)
                && session.status == AgentSessionStatus::Running
                && session.is_turn_running
        });
        if has_running_turn {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "This workspace still has a running agent turn and cannot be deleted.",
            )
            .with_reason("worktreeHasRunningTurn")
            .with_detail(
                ErrorDetail::new("WorkspaceRoot").with_value("path", workspace_path.to_string()),
            ));
        }

        super::worktree_cleanup_gate::ensure_worktree_unreferenced(
            self.project_repository.connection(),
            workspace_path,
            &[],
        )?;

        cleanup_worktree(&project.repo_path, workspace_path, &target.branch).map_err(|error| {
            CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Failed to delete worktree.",
            )
            .with_reason("worktreeDeleteFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
        super::worktree_cleanup_gate::mark_worktree_cleaned(
            self.project_repository.connection(),
            workspace_path,
        )?;

        Ok(())
    }

    pub(super) fn require_project_root_for_remote_ops(
        &self,
        input: &ProjectWorkspaceInput,
    ) -> Result<PathBuf, CommandError> {
        let project = self
            .project_repository
            .find_by_id(input.project_id)
            .map_err(workspace_persistence_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::ProjectNotFound, "Project 不存在。")
                    .with_detail(
                        ErrorDetail::new("Project").with_value("projectId", input.project_id),
                    )
            })?;

        let roots = list_code_workspace_roots(Path::new(&project.repo_path))?.roots;
        let target = if let Some(workspace_path) = input.workspace_path.as_deref() {
            roots.iter().find(|root| root.path == workspace_path)
        } else {
            roots.iter().find(|root| root.is_project_root)
        }
        .ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Code workspace not found.",
            )
            .with_reason("codeWorkspaceNotFound")
            .with_detail(
                ErrorDetail::new("WorkspaceRoot").with_value(
                    "path",
                    input
                        .workspace_path
                        .clone()
                        .unwrap_or_else(|| project.repo_path.clone()),
                ),
            )
        })?;

        if !target.is_project_root {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Pull and push are only allowed on the project main checkout.",
            )
            .with_reason("remoteOpsRequireProjectRoot")
            .with_detail(
                ErrorDetail::new("WorkspaceRoot").with_value("path", target.path.clone()),
            ));
        }

        canonical_workspace_root(&target.path)
    }
}

fn map_pull_error(error: crate::git::command::GitCommandError) -> CommandError {
    use crate::git::command::GitCommandError;
    use crate::git::remote::PULL_ABORTED_DUE_TO_CONFLICT;

    if let GitCommandError::Failed { message, .. } = &error {
        if message == PULL_ABORTED_DUE_TO_CONFLICT {
            return CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Pull had conflicts and was aborted. The worktree is clean.",
            )
            .with_reason(PULL_ABORTED_DUE_TO_CONFLICT);
        }
    }
    map_git_command_error(error)
}

fn map_push_error(error: crate::git::command::GitCommandError) -> CommandError {
    use crate::git::command::GitCommandError;
    use crate::git::remote::PUSH_REQUIRES_MANUAL_SYNC;

    if let GitCommandError::Failed { message, .. } = &error {
        if message == PUSH_REQUIRES_MANUAL_SYNC {
            return CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Push requires manual sync because the branch has diverged from its upstream.",
            )
            .with_reason(PUSH_REQUIRES_MANUAL_SYNC);
        }
    }
    map_git_command_error(error)
}

#[cfg(test)]
#[path = "workspace_remote_ops_tests.rs"]
mod tests;
