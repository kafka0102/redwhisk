use std::path::Path;

use rusqlite::{Connection, Transaction};

use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::git::worktree::{cleanup_worktree, prune_and_delete_branch_if_exists};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

use super::service::{agent_session_database_error, current_epoch_millis};

/// 构造统一的 `worktreeInUse` 错误，附带 `workspacePath` 与 `refCount` 详情。
pub(crate) fn worktree_in_use_error(workspace_path: &str, ref_count: i64) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionValidationFailed,
        "Worktree is still in use by active agent sessions and cannot be deleted.",
    )
    .with_reason("worktreeInUse")
    .with_detail(
        ErrorDetail::new("Worktree")
            .with_value("workspacePath", workspace_path.to_string())
            .with_value("refCount", ref_count),
    )
}

/// 查询排除指定会话后是否仍有其他活跃租约。
pub(crate) fn count_other_active_refs(
    connection: &Connection,
    workspace_path: &str,
    exclude_session_ids: &[i64],
) -> Result<i64, CommandError> {
    WorktreeRefcountRepository::new(connection)
        .count_other_active_refs_by_workspace_path(workspace_path, exclude_session_ids)
        .map_err(agent_session_database_error)
}

/// 校验排除指定会话后不再存在活跃 Worktree 租约；若仍有租约则返回 `worktreeInUse`。
pub(crate) fn ensure_worktree_unreferenced(
    connection: &Connection,
    workspace_path: &str,
    exclude_session_ids: &[i64],
) -> Result<(), CommandError> {
    let remaining_refs = count_other_active_refs(connection, workspace_path, exclude_session_ids)?;
    if remaining_refs > 0 {
        return Err(worktree_in_use_error(workspace_path, remaining_refs));
    }
    Ok(())
}

/// 校验显式清理前无外部活跃租约且无运行中 Turn。
pub(crate) fn can_physically_cleanup_managed_worktree(
    connection: &Connection,
    project_id: i64,
    workspace_path: &str,
    exclude_session_ids: &[i64],
    running_turn_reason: &'static str,
) -> Result<bool, CommandError> {
    ensure_worktree_unreferenced(connection, workspace_path, exclude_session_ids)?;
    ensure_no_running_turn_in_workspace(
        connection,
        project_id,
        workspace_path,
        exclude_session_ids,
        running_turn_reason,
    )?;
    Ok(true)
}

/// 校验指定工作区没有正在运行的 Turn（排除 `exclude_session_ids`）。
pub(crate) fn ensure_no_running_turn_in_workspace(
    connection: &Connection,
    project_id: i64,
    workspace_path: &str,
    exclude_session_ids: &[i64],
    running_turn_reason: &'static str,
) -> Result<(), CommandError> {
    if let Some(running_session_id) = AgentSessionStandaloneRepository::new(connection)
        .find_running_turn_by_workspace_path(project_id, workspace_path)
        .map_err(agent_session_database_error)?
    {
        if !exclude_session_ids.contains(&running_session_id) {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Cannot delete the worktree while a turn is running in this workspace.",
            )
            .with_reason(running_turn_reason)
            .with_detail(
                ErrorDetail::new("Worktree").with_value("workspacePath", workspace_path),
            ));
        }
    }
    Ok(())
}

/// 删除工作区目录与本地分支；目录已不在时仅清理残留分支。
pub(crate) fn cleanup_worktree_disk_or_branch(
    repo_path: &str,
    workspace_path: &str,
    workspace_branch: &str,
) -> Result<(), CommandError> {
    let cleanup_res = if Path::new(workspace_path).exists() {
        cleanup_worktree(repo_path, workspace_path, workspace_branch)
    } else {
        prune_and_delete_branch_if_exists(repo_path, workspace_branch)
    };
    cleanup_res.map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Failed to delete worktree.",
        )
        .with_reason("worktreeDeleteFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })
}

/// 在给定事务内将已清盘的托管 Worktree 标记为 `cleaned`。
pub(crate) fn mark_worktree_cleaned_in_transaction(
    transaction: &Transaction<'_>,
    workspace_path: &str,
    now_ms: i64,
) -> rusqlite::Result<bool> {
    WorktreeRefcountRepository::mark_cleaned_by_workspace_path_in_transaction(
        transaction,
        workspace_path,
        now_ms,
    )
}

/// 在独立事务中将已清盘的托管 Worktree 标记为 `cleaned`。
pub(crate) fn mark_worktree_cleaned(
    connection: &Connection,
    workspace_path: &str,
) -> Result<(), CommandError> {
    let now_ms = current_epoch_millis()?;
    let transaction = crate::db::transaction::begin_immediate_transaction(connection)
        .map_err(agent_session_database_error)?;
    mark_worktree_cleaned_in_transaction(&transaction, workspace_path, now_ms)
        .map_err(agent_session_database_error)?;
    transaction.commit().map_err(agent_session_database_error)
}
