//! 变更 Activity 工作区远端操作：pull / push / delete worktree。
//! 从 `workspace.rs` 拆出，避免继续胀大白名单主文件。

use std::path::{Path, PathBuf};

use crate::git::worktree::cleanup_worktree;
use crate::types::agent_session::AgentSessionStatus;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::session_workspace::ProjectWorkspaceInput;
use crate::types::workspace_remote_progress::{
    WorkspaceRemoteOperation, WorkspaceRemoteProgressEvent,
};

use super::workspace::{
    canonical_workspace_root, list_code_workspace_roots, map_git_command_error,
    workspace_persistence_error, SessionWorkspaceService,
};

impl<'connection> SessionWorkspaceService<'connection> {
    /// 仅允许项目主 checkout 拉取（无回调便捷入口，仅供测试复用）。
    #[cfg(test)]
    pub fn pull(&self, input: ProjectWorkspaceInput) -> Result<(), CommandError> {
        self.pull_with_progress(input, None)
    }

    /// 仅允许项目主 checkout 拉取，并向回调发射 `workspace-remote-progress` 事件。
    pub fn pull_with_progress(
        &self,
        input: ProjectWorkspaceInput,
        progress: Option<&dyn Fn(WorkspaceRemoteProgressEvent)>,
    ) -> Result<(), CommandError> {
        let project_id = input.project_id;
        let (root, event_workspace_path) = self.require_project_root_for_remote_ops(&input)?;
        run_remote_with_progress(
            project_id,
            event_workspace_path,
            WorkspaceRemoteOperation::Pull,
            progress,
            |callback| crate::git::remote::pull_with_progress(&root, callback),
        )
        .map_err(map_pull_error)
    }

    /// 仅允许项目主 checkout 推送（无回调便捷入口，仅供测试复用）。
    #[cfg(test)]
    pub fn push(&self, input: ProjectWorkspaceInput) -> Result<(), CommandError> {
        self.push_with_progress(input, None)
    }

    /// 仅允许项目主 checkout 推送，并向回调发射 `workspace-remote-progress` 事件。
    pub fn push_with_progress(
        &self,
        input: ProjectWorkspaceInput,
        progress: Option<&dyn Fn(WorkspaceRemoteProgressEvent)>,
    ) -> Result<(), CommandError> {
        let project_id = input.project_id;
        let (root, event_workspace_path) = self.require_project_root_for_remote_ops(&input)?;
        run_remote_with_progress(
            project_id,
            event_workspace_path,
            WorkspaceRemoteOperation::Push,
            progress,
            |callback| crate::git::remote::push_with_progress(&root, callback),
        )
        .map_err(map_push_error)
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
    ) -> Result<(PathBuf, String), CommandError> {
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
            roots
                .iter()
                .find(|root| root.path == workspace_path)
                .or_else(|| {
                    // git worktree list 在 macOS 上会解析 symlink，未命中精确路径时回退 canonical 匹配。
                    let target_canonical = Path::new(workspace_path).canonicalize().ok()?;
                    roots.iter().find(|root| {
                        Path::new(&root.path).canonicalize().ok().as_deref()
                            == Some(target_canonical.as_path())
                    })
                })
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

        let event_workspace_path = input
            .workspace_path
            .clone()
            .unwrap_or_else(|| target.path.clone());
        Ok((
            canonical_workspace_root(&target.path)?,
            event_workspace_path,
        ))
    }
}

fn run_remote_with_progress(
    project_id: i64,
    workspace_path: String,
    operation: WorkspaceRemoteOperation,
    progress: Option<&dyn Fn(WorkspaceRemoteProgressEvent)>,
    run: impl FnOnce(
        Option<&dyn Fn(crate::git::remote::RemoteProgressUpdate)>,
    ) -> Result<(), crate::git::command::GitCommandError>,
) -> Result<(), crate::git::command::GitCommandError> {
    match progress {
        Some(emit) => {
            let callback = |update: crate::git::remote::RemoteProgressUpdate| {
                emit(WorkspaceRemoteProgressEvent {
                    project_id,
                    workspace_path: workspace_path.clone(),
                    operation,
                    phase: update.phase,
                    steps: update.steps,
                    detail: update.detail,
                });
            };
            run(Some(&callback))
        }
        None => run(None),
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
