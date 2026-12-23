use serde::Serialize;
use tauri::{Emitter, State};

use super::workspace::SessionWorkspaceService;
use crate::app_state::AppState;
use crate::types::commit_author_avatar::{
    ResolveWorkspaceCommitAuthorAvatarsInput, ResolveWorkspaceCommitAuthorAvatarsResponse,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::session_workspace::{
    CodeWorkspaceRootsResponse, ProbeGithubCommitInput, ProbeGithubCommitResponse,
    ProjectCheckoutBranchInput, ProjectCheckoutBranchResponse, ProjectCheckoutBranchesResponse,
    ProjectCreateBranchInput, ProjectCreateBranchResponse, ProjectMergeBranchInput,
    ProjectMergeBranchResponse, ProjectWorkspaceInput, ProjectWorkspacePathInput,
    ProjectWorkspaceTransferPathInput, ProjectWorkspaceWriteFileInput,
    ProjectWorktreeChangesResponse, ProjectWorktreeCommitHistoryResponse,
    ProjectWorktreeFileTreeResponse, ReadSessionImagePreviewInput,
    ResolveWorkspaceGithubRemoteResponse, SessionImagePreviewResponse, WorkspaceContentSearchInput,
    WorkspaceContentSearchResponse, WorkspaceDiffContent, WorkspaceFileContent, WorkspaceFileStat,
};

pub const CODE_WORKSPACE_ROOTS_UPDATED_EVENT: &str = "code-workspace-roots-updated";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeWorkspaceRootsUpdatedEvent {
    pub project_id: i64,
    pub roots: Vec<crate::types::session_workspace::CodeWorkspaceRoot>,
}

#[tauri::command]
pub async fn get_project_worktree_changes(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceInput,
) -> Result<ProjectWorktreeChangesResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.get_changes(input)).await
}

#[tauri::command]
pub async fn list_code_workspace_roots(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
) -> Result<CodeWorkspaceRootsResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| {
        service.list_code_workspace_roots(project_id)
    })
    .await
}

#[tauri::command]
pub async fn get_project_worktree_file_tree(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceInput,
) -> Result<ProjectWorktreeFileTreeResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.get_file_tree(input)).await
}

#[tauri::command]
pub async fn search_project_worktree_content(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: WorkspaceContentSearchInput,
) -> Result<WorkspaceContentSearchResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.search_content(input)).await
}

#[tauri::command]
pub async fn get_project_worktree_commit_history(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceInput,
) -> Result<ProjectWorktreeCommitHistoryResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.get_commit_history(input)).await
}

#[tauri::command]
pub async fn resolve_workspace_commit_author_avatars(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ResolveWorkspaceCommitAuthorAvatarsInput,
) -> Result<ResolveWorkspaceCommitAuthorAvatarsResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| {
        service.resolve_commit_author_avatars(input)
    })
    .await
}

#[tauri::command]
pub async fn read_project_worktree_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspacePathInput,
) -> Result<WorkspaceFileContent, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.read_file(input)).await
}

#[tauri::command]
pub async fn read_session_image_preview(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ReadSessionImagePreviewInput,
) -> Result<SessionImagePreviewResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    let attachment_data_dir = data_dir.clone();
    run_workspace_blocking(data_dir, move |service| {
        service.read_session_image_preview(&attachment_data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn write_project_worktree_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceWriteFileInput,
) -> Result<WorkspaceFileContent, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.write_file(input)).await
}

#[tauri::command]
pub async fn stat_project_worktree_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspacePathInput,
) -> Result<WorkspaceFileStat, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.stat_file(input)).await
}

#[tauri::command]
pub async fn create_project_worktree_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspacePathInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.create_file(input)).await
}

#[tauri::command]
pub async fn create_project_worktree_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspacePathInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.create_directory(input)).await
}

#[tauri::command]
pub async fn delete_project_worktree_path(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspacePathInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.delete_path(input)).await
}

#[tauri::command]
pub async fn copy_project_worktree_path(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceTransferPathInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.copy_path(input)).await
}

#[tauri::command]
pub async fn move_project_worktree_path(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceTransferPathInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.move_path(input)).await
}

#[tauri::command]
pub async fn read_project_worktree_diff(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspacePathInput,
) -> Result<WorkspaceDiffContent, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.read_diff(input)).await
}

#[tauri::command]
pub async fn list_project_checkout_branches(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceInput,
) -> Result<ProjectCheckoutBranchesResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| {
        service.list_checkout_branches(input)
    })
    .await
}

#[tauri::command]
pub async fn fetch_project_remotes(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.fetch_remotes(input)).await
}

#[tauri::command]
pub async fn checkout_project_branch(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectCheckoutBranchInput,
) -> Result<ProjectCheckoutBranchResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    let project_id = input.project_id;
    let event_data_dir = data_dir.clone();
    let response =
        run_workspace_blocking(data_dir, move |service| service.checkout_branch(input)).await?;
    emit_code_workspace_roots_updated(&app, &event_data_dir, project_id);
    Ok(response)
}

#[tauri::command]
pub async fn create_project_branch(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectCreateBranchInput,
) -> Result<ProjectCreateBranchResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    let project_id = input.project_id;
    let event_data_dir = data_dir.clone();
    let response =
        run_workspace_blocking(data_dir, move |service| service.create_branch(input)).await?;
    emit_code_workspace_roots_updated(&app, &event_data_dir, project_id);
    Ok(response)
}

#[tauri::command]
pub async fn list_project_merge_branches(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceInput,
) -> Result<ProjectCheckoutBranchesResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.list_merge_branches(input)).await
}

#[tauri::command]
pub async fn merge_project_branch(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectMergeBranchInput,
) -> Result<ProjectMergeBranchResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.merge_branch(input)).await
}

#[tauri::command]
pub async fn pull_project_worktree(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    let event_app = app.clone();
    run_workspace_blocking(data_dir, move |service| {
        super::workspace_remote_progress::run_pull_with_progress(&event_app, service, input)
    })
    .await
}

#[tauri::command]
pub async fn push_project_worktree(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    let event_app = app.clone();
    run_workspace_blocking(data_dir, move |service| {
        super::workspace_remote_progress::run_push_with_progress(&event_app, service, input)
    })
    .await
}

#[tauri::command]
pub async fn delete_code_workspace_worktree(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    let project_id = input.project_id;
    let agent_skills = state.agent_skills.clone();
    let event_data_dir = data_dir.clone();
    run_workspace_blocking(data_dir, move |service| {
        delete_code_workspace_worktree_with_service(service, input, &agent_skills)
    })
    .await?;
    emit_code_workspace_roots_updated(&app, &event_data_dir, project_id);
    Ok(())
}

pub(crate) fn delete_code_workspace_worktree_with_service(
    service: SessionWorkspaceService<'_>,
    input: ProjectWorkspaceInput,
    agent_skills: &crate::agent_skill::index::AgentSkillIndex,
) -> Result<(), CommandError> {
    let project_id = input.project_id;
    let workspace_path = input.workspace_path.clone();
    service.delete_worktree(input)?;
    if let Some(ws_path) = workspace_path.as_deref() {
        agent_skills.remove_worktree(project_id, ws_path);
    }
    Ok(())
}

#[tauri::command]
pub async fn resolve_workspace_github_remote(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectWorkspaceInput,
) -> Result<ResolveWorkspaceGithubRemoteResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| {
        service.resolve_github_remote(input)
    })
    .await
}

/// 探测 github.com 上 commit 是否存在。不读本地 git；纯 HTTP。
#[tauri::command]
pub async fn probe_github_commit(
    input: ProbeGithubCommitInput,
) -> Result<ProbeGithubCommitResponse, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        super::workspace_github::probe_github_commit_for_input(input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "探测 GitHub 提交失败。",
        )
        .with_reason("githubCommitProbeFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })
}

/// 解析 data_dir 并完成幂等本地数据初始化。仅目录解析与迁移幂等检查，轻量，留在
/// async command 体内同步执行；真正阻塞的开库 / git / spawn 放入 `run_workspace_blocking`。
fn prepare_workspace_data_dir(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> Result<std::path::PathBuf, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "工作区读取失败。",
        )
        .with_reason("workspaceReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    {
        let mut local_data = state.local_data.lock().map_err(|_| {
            CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "工作区读取失败。",
            )
            .with_reason("workspaceReadFailed")
        })?;
        local_data
            .initialize(&data_dir)
            .map_err(CommandError::from)?;
    }

    Ok(data_dir)
}

/// 打开已由 `prepare_workspace_data_dir` 初始化保障的工作区数据库（阻塞，须在 `spawn_blocking` 内调用）。
pub(crate) fn open_workspace_database(
    data_dir: &std::path::Path,
) -> Result<crate::db::connection::PooledDatabase, CommandError> {
    crate::db::connection::open_initialized(&crate::db::connection::DatabaseConfig::new(data_dir))
        .map_err(CommandError::from)
}

fn build_workspace_service(connection: &rusqlite::Connection) -> SessionWorkspaceService<'_> {
    SessionWorkspaceService::new(
        crate::db::project_repository::ProjectRepository::new(connection),
        crate::db::agent_session_repository::AgentSessionRepository::new(connection),
    )
}

/// 在 `spawn_blocking` 阻塞线程内开库、构造 service、执行 action。工作区命令均为
/// 阻塞型（DB + git 子进程），必须经阻塞线程池执行，避免占用 Tauri async 运行时
/// 导致并发命令串行化（曾表现为进入「变更」页时多个命令同时卡数秒）。
async fn run_workspace_blocking<T>(
    data_dir: std::path::PathBuf,
    action: impl FnOnce(SessionWorkspaceService<'_>) -> Result<T, CommandError> + Send + 'static,
) -> Result<T, CommandError>
where
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_workspace_database(&data_dir)?;
        let service = build_workspace_service(&database.connection);
        action(service)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "工作区读取失败。",
        )
        .with_reason("workspaceReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

pub fn emit_code_workspace_roots_updated(
    app: &tauri::AppHandle,
    data_dir: &std::path::Path,
    project_id: i64,
) {
    let Ok(database) =
        crate::db::connection::DatabaseConfig::new(data_dir).open_or_migrate_with(|_| (), |_| ())
    else {
        return;
    };
    let service = SessionWorkspaceService::new(
        crate::db::project_repository::ProjectRepository::new(&database.connection),
        crate::db::agent_session_repository::AgentSessionRepository::new(&database.connection),
    );
    let Ok(response) = service.list_code_workspace_roots(project_id) else {
        return;
    };
    let _ = app.emit(
        CODE_WORKSPACE_ROOTS_UPDATED_EVENT,
        CodeWorkspaceRootsUpdatedEvent {
            project_id,
            roots: response.roots,
        },
    );
}

#[cfg(test)]
mod tests {
    use super::build_workspace_service;
    use crate::db::migrations::MigrationRunner;
    use crate::types::session_workspace::ReadSessionImagePreviewInput;
    use rusqlite::Connection;

    #[test]
    fn read_session_image_preview_rejects_missing_session() {
        let dir = tempfile::tempdir().expect("tempdir");
        let connection = Connection::open_in_memory().expect("open db");
        MigrationRunner::default()
            .run(&connection)
            .expect("run migrations");
        let service = build_workspace_service(&connection);

        let err = service
            .read_session_image_preview(
                dir.path(),
                ReadSessionImagePreviewInput {
                    project_id: 1,
                    session_id: 999,
                    path: "shot.png".to_string(),
                },
            )
            .expect_err("missing session should fail");
        assert_eq!(err.reason.as_deref(), Some("sessionNotFound"));
    }
}
