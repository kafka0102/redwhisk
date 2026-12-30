use std::path::PathBuf;

use serde::Serialize;
use tauri::{Emitter, Manager, State};

use super::service::AgentSessionService;
use super::startup_model::{
    agent_config_read_error, build_models_result_with_refresh, build_session_models_result,
};
use crate::agent::descriptor_for;
use crate::agent::provider_descriptor::AgentProviderDescriptor;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::app_state::AppState;
use crate::features::agent_session::NativeSessionHomes;
use crate::features::project::commands::emit_project_list_changed;
use crate::logging::CommandResultExt;
use crate::types::agent_session::{
    AgentPermissionDecision, AgentSessionListResponse, AgentSessionStatus, CancelAgentTurnInput,
    DeleteAgentSessionInput, DeleteAgentSessionResult, InjectAgentSessionPromptInput,
    InjectAgentSessionPromptResult, IssueSessionStartProgressEvent, ListAgentModelsInput,
    ListAgentModelsResult, ListAgentModesInput, ListAgentModesResult, ListAgentProfileModelsInput,
    ProjectGitBranchListInput, ProjectGitBranchListResult, ReadAgentTimelineInput,
    ReadAgentTimelineResult, ReadTimelineItemAtOffsetInput, RespondAgentPermissionInput,
    ResumeAgentSessionInput, ResumeAgentSessionResult, SaveAgentAttachmentInput,
    SaveAgentAttachmentResult, SendAgentMessageInput, SetAgentModeInput, SetAgentModelInput,
    SetAgentSessionAttentionInput, SetAgentSessionAttentionResult, SetAgentThinkingInput,
    StartAgentSessionInput, StartAgentSessionResult, SwitchAgentSessionDisplayModeInput,
    SwitchAgentSessionDisplayModeResult, UpdateAgentSessionTitleInput,
    UpdateAgentSessionTitleResult,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

const AGENT_SESSION_LIST_CHANGED_EVENT: &str = "agent-session-list-changed";
pub(crate) const ISSUE_SESSION_START_PROGRESS_EVENT: &str = "issue-session-start-progress";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentSessionListChangedPayload {
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
}

#[tauri::command]
pub async fn list_agent_sessions(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: Option<i64>,
    status: Option<AgentSessionStatus>,
) -> Result<AgentSessionListResponse, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = AgentSessionService::list_agent_sessions_for_scope_in_initialized_data_dir(
            data_dir,
            project_id,
            status,
            &pty_sessions,
            &agent_sessions,
        )?;
        Ok(result.response)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 查询失败。",
        )
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("list_agent_sessions")
}

#[tauri::command]
pub async fn start_agent_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: StartAgentSessionInput,
) -> Result<StartAgentSessionResult, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let agent_event_broadcaster = state.agent_event_broadcaster.clone();
    let project_id = input.project_id;
    let event_data_dir = data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;

        let app_for_progress = app.clone();
        let progress = move |event: IssueSessionStartProgressEvent| {
            emit_issue_session_start_progress(&app_for_progress, &event);
        };
        let extras = super::workflow_launch::InternalSessionLaunchExtras::default();
        let factory = crate::agent::provider_factory::DefaultAgentSessionProviderFactory;
        let (result, skill_usage_recorded) = build_agent_session_service(&database.connection)
            .start_agent_session_with_runtime_ports_and_usage(
                data_dir,
                input,
                super::workflow_launch::IssueSessionLaunchPorts {
                    pty_sessions: &pty_sessions,
                    agent_registry: &agent_sessions,
                    broadcaster: &agent_event_broadcaster,
                    progress: Some(&progress),
                    extras: &extras,
                    factory: &factory,
                },
            )?;
        if skill_usage_recorded {
            crate::features::settings::skill_usage_commands::emit_skill_usage_updated(
                &app,
                crate::types::skill_usage::SkillUsageScene::IssueLaunch,
            );
        }
        emit_agent_session_list_changed(
            &app,
            project_id,
            Some(result.session_id),
            "session_started",
        );
        emit_project_list_changed(&app, project_id, "issue_activity");
        crate::features::agent_session::workspace_commands::emit_code_workspace_roots_updated(
            &app,
            &event_data_dir,
            project_id,
        );
        Ok(result)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 启动失败。",
        )
        .with_reason("startFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("start_agent_session")
}

#[tauri::command]
pub async fn get_project_git_branches(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ProjectGitBranchListInput,
) -> Result<ProjectGitBranchListResult, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;
        build_agent_session_service(&database.connection).get_project_git_branches(input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Git 分支查询失败。",
        )
        .with_reason("gitBranchQueryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("get_project_git_branches")
}

#[tauri::command]
pub async fn set_agent_session_attention(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SetAgentSessionAttentionInput,
) -> Result<SetAgentSessionAttentionResult, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;
        build_agent_session_service(&database.connection).set_session_attention(input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 关注状态更新失败。",
        )
        .with_reason("followStatusUpdateFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("set_agent_session_attention")
}

#[tauri::command]
pub async fn inject_agent_session_prompt(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: InjectAgentSessionPromptInput,
) -> Result<InjectAgentSessionPromptResult, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(&app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session prompt 注入失败。",
        )
        .with_reason("promptInjectFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let agent_event_broadcaster = state.agent_event_broadcaster.clone();
    let project_id = input.project_id;
    tauri::async_runtime::spawn_blocking(move || {
        let (result, has_issue) =
            AgentSessionService::inject_session_prompt_with_issue_flag_and_wake_in_data_dir(
                data_dir,
                input,
                &pty_sessions,
                &agent_sessions,
                &agent_event_broadcaster,
            )?;
        // 注入成功后 attention 已清除。结构化 session 还会经 TurnStarted 触发刷新，
        // 但 PTY session 没有 turn 事件，这里统一广播，保证前端拿到最新状态
        // （尤其 attention 由 requested 回落 none）。
        emit_agent_session_list_changed(
            &app,
            project_id,
            Some(result.session_id),
            "session_prompt_injected",
        );
        if has_issue {
            emit_project_list_changed(&app, project_id, "issue_activity");
        }
        Ok(result)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session prompt 注入失败。",
        )
        .with_reason("promptInjectFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("inject_agent_session_prompt")
}

// ---------------------------------------------------------------------------
// 结构化 Agent Session（codex app-server JSON-RPC 路径）命令
//
// 与上面的 PTY 命令并存。这些命令通过 `AppState.agent_sessions` 取回
// 运行中的 `CodexSessionHandle`，调用其方法驱动结构化事件流。
//
// 数据库打开沿用现有 PTY 命令范式（参见 `start_agent_session`）：每个命令
// 内联开库 + 跑迁移 + 构造 service，确保 service 的 `'connection` 借用
// 绑定到命令栈上的 `database`。
// ---------------------------------------------------------------------------

/// 从 registry 取回句柄；未注册时返回 `AgentSessionNotRunning`。
pub(crate) fn no_structured_session_error(session_id: i64) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionNotRunning,
        "No running structured session for the current session.",
    )
    .with_reason("noStructuredSession")
    .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session_id))
}

pub(crate) fn require_structured_handle(
    agent_sessions: &AgentSessionRegistry,
    session_id: i64,
) -> Result<crate::agent::session_registry::SessionLease, CommandError> {
    agent_sessions
        .checkout(session_id)
        .ok_or_else(|| no_structured_session_error(session_id))
}

/// 在 `spawn_blocking` 闭包前调用：解析 data_dir 并完成幂等本地数据初始化。
///
/// 这一步只做轻量的目录解析与迁移幂等检查，不涉及重计算，留在 async command
/// 体内同步执行即可；真正阻塞的 DB / git / spawn 操作应放入 `spawn_blocking`。
pub(super) fn prepare_agent_session_data_dir(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> Result<std::path::PathBuf, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 数据目录不可用。",
        )
        .with_reason("dataDirUnavailable")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    crate::local_data_service::initialize_shared_local_data(&state.local_data, &data_dir, || {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to acquire local data lock.",
        )
        .with_reason("dataDirUnavailable")
    })?;

    Ok(data_dir)
}

/// 打开已由 `prepare_agent_session_data_dir` 初始化保障的数据库（跳过重复全量迁移）。
pub(crate) fn open_initialized_agent_session_database(
    data_dir: &std::path::Path,
) -> Result<crate::db::connection::PooledDatabase, CommandError> {
    crate::db::connection::open_initialized(&crate::db::connection::DatabaseConfig::new(data_dir))
        .map_err(CommandError::from)
}

/// 打开 agent session 数据库并跑迁移。返回的 `PooledDatabase` 由调用方持有，
/// 供 `build_agent_session_service` 借用并在作用域结束后归还连接池。
pub(crate) fn open_agent_session_database(
    app: &tauri::AppHandle,
) -> Result<crate::db::connection::PooledDatabase, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(&app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 数据目录不可用。",
        )
        .with_reason("dataDirUnavailable")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;
    open_agent_session_database_at(&data_dir)
}

pub(crate) fn open_agent_session_database_at(
    data_dir: &std::path::Path,
) -> Result<crate::db::connection::PooledDatabase, CommandError> {
    crate::db::connection::DatabaseConfig::new(data_dir).open_or_migrate_with(
        CommandError::from,
        |error| {
            CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "Agent Session 数据库迁移失败。",
            )
            .with_reason("migrationFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        },
    )
}

/// 基于已打开的连接构造 `AgentSessionService`。
pub(crate) fn build_agent_session_service(
    connection: &rusqlite::Connection,
) -> AgentSessionService<'_> {
    AgentSessionService::new(
        crate::db::issue_repository::IssueRepository::new(connection),
        crate::db::project_repository::ProjectRepository::new(connection),
        crate::db::agent_profile_repository::AgentProfileRepository::new(connection),
        crate::db::agent_session_repository::AgentSessionRepository::new(connection),
    )
}

pub(crate) fn emit_issue_session_start_progress(
    app: &tauri::AppHandle,
    event: &IssueSessionStartProgressEvent,
) {
    let _ = app.emit(ISSUE_SESSION_START_PROGRESS_EVENT, event);
}

pub(super) fn emit_agent_session_list_changed(
    app: &tauri::AppHandle,
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
) {
    let _ = app.emit(
        AGENT_SESSION_LIST_CHANGED_EVENT,
        AgentSessionListChangedPayload {
            project_id,
            session_id,
            reason,
        },
    );
}

#[tauri::command]
pub async fn resume_agent_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ResumeAgentSessionInput,
) -> Result<ResumeAgentSessionResult, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let agent_sessions = state.agent_sessions.clone();
    let agent_event_broadcaster = state.agent_event_broadcaster.clone();
    let pty_sessions = state.pty_sessions.clone();
    let project_id = input.project_id;
    let event_data_dir = data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;
        let app_for_progress = app.clone();
        let progress = move |event: IssueSessionStartProgressEvent| {
            emit_issue_session_start_progress(&app_for_progress, &event);
        };
        let (result, has_issue) = build_agent_session_service(&database.connection)
            .resume_agent_session_with_issue_flag_and_progress(
                &data_dir,
                input,
                &agent_sessions,
                &agent_event_broadcaster,
                &pty_sessions,
                Some(&progress),
            )?;
        emit_agent_session_list_changed(
            &app,
            project_id,
            Some(result.session_id),
            "session_resumed",
        );
        if has_issue {
            emit_project_list_changed(&app, project_id, "issue_activity");
        }
        crate::features::agent_session::workspace_commands::emit_code_workspace_roots_updated(
            &app,
            &event_data_dir,
            project_id,
        );
        Ok(result)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 恢复失败。",
        )
        .with_reason("restoreFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("resume_agent_session")
}

#[tauri::command]
pub async fn switch_agent_session_display_mode(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SwitchAgentSessionDisplayModeInput,
) -> Result<SwitchAgentSessionDisplayModeResult, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let agent_sessions = state.agent_sessions.clone();
    let agent_event_broadcaster = state.agent_event_broadcaster.clone();
    let pty_sessions = state.pty_sessions.clone();
    let project_id = input.project_id;
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;
        let service = build_agent_session_service(&database.connection);
        let result = service.switch_agent_session_display_mode(
            &data_dir,
            input,
            &agent_sessions,
            &agent_event_broadcaster,
            &pty_sessions,
            &crate::agent::provider_factory::DefaultAgentSessionProviderFactory,
            NativeSessionHomes::default(),
        )?;
        emit_agent_session_list_changed(
            &app,
            project_id,
            Some(result.session_id),
            "display_mode_switched",
        );
        Ok(result)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 展示形式切换失败。",
        )
        .with_reason("displayModeSwitchFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("switch_agent_session_display_mode")
}

#[tauri::command]
pub async fn delete_agent_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteAgentSessionInput,
) -> Result<DeleteAgentSessionResult, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let agent_sessions = state.agent_sessions.clone();
    let pty_sessions = state.pty_sessions.clone();
    let project_terminals = state.project_terminals.clone();
    let project_id = input.project_id;
    let session_id = input.session_id;
    let delete_worktree = input.delete_worktree;
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;
        let service = build_agent_session_service(&database.connection);
        let app_for_progress = app.clone();
        let on_progress = move |event| {
            crate::features::issue::emit_delete_progress(&app_for_progress, &event);
        };
        let result = service.delete_standalone_session_with_all_runtimes_and_progress(
            input,
            Some(&pty_sessions),
            Some(&agent_sessions),
            Some(&project_terminals),
            Some(&on_progress),
        )?;
        emit_agent_session_list_changed(&app, project_id, Some(session_id), "session_deleted");
        if delete_worktree {
            super::workspace_commands::emit_code_workspace_roots_updated(
                &app, &data_dir, project_id,
            );
        }

        Ok(result)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 删除失败。",
        )
        .with_reason("deleteFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("delete_agent_session")
}

#[tauri::command]
pub async fn update_agent_session_title(
    app: tauri::AppHandle,
    input: UpdateAgentSessionTitleInput,
) -> Result<UpdateAgentSessionTitleResult, CommandError> {
    let project_id = input.project_id;
    let session_id = input.session_id;
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        let result = service.update_standalone_session_title(input)?;
        emit_agent_session_list_changed(&app, project_id, Some(session_id), "session_updated");
        Ok(result)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 标题更新失败。",
        )
        .with_reason("titleUpdateFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("update_agent_session_title")
}

#[tauri::command]
pub async fn send_agent_message(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SendAgentMessageInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let agent_sessions = state.agent_sessions.clone();
    let agent_event_broadcaster = state.agent_event_broadcaster.clone();
    let agent_skills = state.agent_skills.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        let project_id = input.project_id;
        let session_id = input.session_id;
        let (title_updated, has_issue, skill_usage_recorded) = service
            .send_agent_message_with_wake_and_usage(
                input,
                &data_dir,
                &agent_sessions,
                &agent_event_broadcaster,
                &agent_skills,
            )?;
        if title_updated {
            emit_agent_session_list_changed(
                &app,
                project_id,
                Some(session_id),
                "session_title_updated",
            );
        }
        if has_issue {
            emit_project_list_changed(&app, project_id, "issue_activity");
        }
        if skill_usage_recorded {
            crate::features::settings::skill_usage_commands::emit_skill_usage_updated(
                &app,
                crate::types::skill_usage::SkillUsageScene::SessionComposer,
            );
        }
        Ok(())
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent 消息发送失败。",
        )
        .with_reason("messageSendFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("send_agent_message")
}

#[tauri::command]
pub async fn cancel_agent_turn(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CancelAgentTurnInput,
) -> Result<(), CommandError> {
    let agent_sessions = state.agent_sessions.clone();
    let broadcaster = state.agent_event_broadcaster.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let broadcaster_for_cancel = broadcaster.clone();
        super::cancel_turn::execute_cancel_agent_turn_with_broadcaster(
            &database.connection,
            &agent_sessions,
            input.project_id,
            input.session_id,
            Some(&broadcaster_for_cancel),
            |event| broadcaster.emit_stream_event(input.project_id, input.session_id, event),
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent 取消失败。",
        )
        .with_reason("cancelFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("cancel_agent_turn")
}

#[tauri::command]
pub async fn respond_agent_permission(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: RespondAgentPermissionInput,
) -> Result<(), CommandError> {
    let agent_sessions = state.agent_sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        service.find_project_session_record(input.project_id, input.session_id)?;
        let handle = require_structured_handle(&agent_sessions, input.session_id)?;
        let decision =
            AgentPermissionDecision::from_str_literal(&input.decision).ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentSessionValidationFailed,
                    "不支持的权限决策。",
                )
                .with_reason("unsupportedPermissionDecision")
                .with_detail(ErrorDetail::new("Field").with_value("name", "decision"))
                .with_detail(
                    ErrorDetail::new("Value").with_value("decision", input.decision.clone()),
                )
            })?;
        handle
            .respond_permission(&input.request_id, decision)
            .map_err(super::service::agent_session_error_to_command_error)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent 权限响应失败。",
        )
        .with_reason("permissionResponseFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("respond_agent_permission")
}

#[tauri::command]
pub async fn set_agent_model(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SetAgentModelInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let agent_sessions = state.agent_sessions.clone();
    let agent_event_broadcaster = state.agent_event_broadcaster.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        service.find_project_session_record(input.project_id, input.session_id)?;
        super::transparent_wake::wake_and_set_model(
            &service,
            &data_dir,
            input.project_id,
            input.session_id,
            input.model_id,
            &agent_sessions,
            &agent_event_broadcaster,
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent 配置保存失败。",
        )
        .with_reason("configSaveFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("set_agent_model")
}

#[tauri::command]
pub async fn set_agent_thinking(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SetAgentThinkingInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let agent_sessions = state.agent_sessions.clone();
    let agent_event_broadcaster = state.agent_event_broadcaster.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        service.find_project_session_record(input.project_id, input.session_id)?;
        super::transparent_wake::wake_and_set_effort(
            &service,
            &data_dir,
            input.project_id,
            input.session_id,
            input.effort,
            &agent_sessions,
            &agent_event_broadcaster,
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent 配置保存失败。",
        )
        .with_reason("configSaveFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("set_agent_thinking")
}

#[tauri::command]
pub async fn set_agent_mode(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SetAgentModeInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let agent_sessions = state.agent_sessions.clone();
    let agent_event_broadcaster = state.agent_event_broadcaster.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        service.find_project_session_record(input.project_id, input.session_id)?;
        super::transparent_wake::wake_and_set_mode(
            &service,
            &data_dir,
            input.project_id,
            input.session_id,
            &input.mode_id,
            &agent_sessions,
            &agent_event_broadcaster,
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent 模式切换失败。",
        )
        .with_reason("modeSwitchFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("set_agent_mode")
}

#[tauri::command]
pub async fn list_agent_models(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListAgentModelsInput,
) -> Result<ListAgentModelsResult, CommandError> {
    let agent_sessions = state.agent_sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        let (agent_type, command) =
            service.find_session_agent_identity(input.project_id, input.session_id)?;
        let descriptor = descriptor_for(&agent_type);
        let home_dir = agent_home_dir(&app, descriptor)?;
        Ok(build_session_models_result(
            descriptor,
            &home_dir,
            &command,
            agent_sessions.get(input.session_id).as_deref(),
        ))
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent 模型列表读取失败。",
        )
        .with_reason("modelListReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("list_agent_models")
}

/// 解析 Agent 本机 home 目录；读取失败时按 provider 给稳定 reason 与文案。
fn agent_home_dir(
    app: &tauri::AppHandle,
    descriptor: &dyn AgentProviderDescriptor,
) -> Result<PathBuf, CommandError> {
    app.path()
        .home_dir()
        .map_err(|error| agent_config_read_error(&descriptor.agent_type(), error))
}

pub(super) fn list_agent_profile_models_with_home<F>(
    connection: &rusqlite::Connection,
    input: ListAgentProfileModelsInput,
    resolve_home: F,
) -> Result<ListAgentModelsResult, CommandError>
where
    F: FnOnce(&dyn AgentProviderDescriptor) -> Result<PathBuf, CommandError>,
{
    let service = build_agent_session_service(connection);
    let profile =
        service.find_profile_for_models_query(input.project_id, input.agent_profile_id)?;
    let descriptor = descriptor_for(&profile.agent_type);
    let home_dir = resolve_home(descriptor)?;
    Ok(build_models_result_with_refresh(
        descriptor,
        &home_dir,
        &profile.command,
        input.force_refresh,
    ))
}

/// 按「项目（可选）+ Agent Profile」查模型目录（Run Dialog 启动前或工作室详情使用，不依赖 session）。
#[tauri::command]
pub async fn list_agent_profile_models(
    app: tauri::AppHandle,
    input: ListAgentProfileModelsInput,
) -> Result<ListAgentModelsResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        list_agent_profile_models_with_home(&database.connection, input, |descriptor| {
            agent_home_dir(&app, descriptor)
        })
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent 模型列表读取失败。",
        )
        .with_reason("modelListReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("list_agent_profile_models")
}

#[tauri::command]
pub async fn list_agent_modes(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListAgentModesInput,
) -> Result<ListAgentModesResult, CommandError> {
    let agent_sessions = state.agent_sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        service.find_project_session_record(input.project_id, input.session_id)?;
        let handle = require_structured_handle(&agent_sessions, input.session_id)?;
        Ok(ListAgentModesResult {
            modes: handle.list_modes(),
        })
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent 模式列表读取失败。",
        )
        .with_reason("modeListReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("list_agent_modes")
}

#[tauri::command]
pub async fn save_agent_attachment(
    app: tauri::AppHandle,
    input: SaveAgentAttachmentInput,
) -> Result<SaveAgentAttachmentResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        // 归属校验（不依赖句柄，session 行存在即可）。
        service.find_project_session_record(input.project_id, input.session_id)?;

        let data_dir = crate::local_data_path::redwhisk_data_dir(&app).map_err(|error| {
            CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "附件保存失败：数据目录不可用。",
            )
            .with_reason("attachmentDataDirUnavailable")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;

        super::attachment_storage::save_session_attachment_file(
            &data_dir,
            input.session_id,
            &input.source_path,
            &input.display_name,
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "附件保存失败。",
        )
        .with_reason("attachmentSaveFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("save_agent_attachment")
}

#[tauri::command]
pub async fn read_agent_timeline(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ReadAgentTimelineInput,
) -> Result<ReadAgentTimelineResult, CommandError> {
    let options = super::timeline_filter::validate_timeline_input(&input)?;
    let agent_sessions = state.agent_sessions.clone();
    let broadcaster = state.agent_event_broadcaster.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        service.read_agent_timeline_with_options(
            &input,
            agent_sessions.get(input.session_id),
            &options,
            Some(&broadcaster),
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 历史读取失败。",
        )
        .with_reason("historyReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("read_agent_timeline")
}

#[tauri::command]
pub async fn read_timeline_item_at_offset(
    app: tauri::AppHandle,
    input: ReadTimelineItemAtOffsetInput,
) -> Result<crate::types::agent_session_stream::AgentTimelineItem, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        service.read_timeline_item_at_offset(input.project_id, input.session_id, input.log_offset)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 历史读取失败。",
        )
        .with_reason("historyReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("read_timeline_item_at_offset")
}
