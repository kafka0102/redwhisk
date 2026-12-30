use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};

use super::service::AgentSessionService;
use crate::app_state::AppState;
use crate::types::agent_session::AgentSessionListResponse;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

pub const OPEN_AGENT_SESSION_EVENT: &str = "open-agent-session";
const SESSION_MONITOR_HEIGHT: f64 = 44.0;
const SESSION_MONITOR_WIDTH: f64 = 44.0;
const SESSION_MONITOR_WINDOW_LABEL: &str = "session-monitor";

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSessionMonitorWindowInput {
    pub owner_window_label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSessionMonitorWindowResponse {
    pub window_label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseSessionMonitorWindowInput {
    pub owner_window_label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseSessionMonitorWindowResponse {
    pub window_label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenMonitoredAgentSessionInput {
    pub owner_window_label: String,
    pub project_id: i64,
    pub session_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenMonitoredAgentSessionResponse {
    pub emitted: bool,
    pub window_label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenAgentSessionEventPayload {
    pub project_id: i64,
    pub session_id: i64,
}

#[tauri::command]
pub async fn open_session_monitor_window(
    app: tauri::AppHandle,
    input: OpenSessionMonitorWindowInput,
) -> Result<OpenSessionMonitorWindowResponse, CommandError> {
    let window_label = session_monitor_window_label();

    if let Some(existing_window) = app.get_webview_window(&window_label) {
        existing_window.show().map_err(|error| {
            session_monitor_error(&window_label, "会话监控窗口显示失败。", error.to_string())
                .with_reason("windowShowFailed")
        })?;

        return Ok(OpenSessionMonitorWindowResponse { window_label });
    }

    let monitor_window = tauri::WebviewWindowBuilder::new(
        &app,
        window_label.clone(),
        tauri::WebviewUrl::App(build_session_monitor_url(&input.owner_window_label).into()),
    )
    .title("RedWhisk Session Monitor")
    .inner_size(SESSION_MONITOR_WIDTH, SESSION_MONITOR_HEIGHT)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .focused(false)
    .shadow(false)
    .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
    .build()
    .map_err(|error| {
        session_monitor_error(&window_label, "会话监控窗口打开失败。", error.to_string())
            .with_reason("windowOpenFailed")
    })?;

    let _ = monitor_window.set_visible_on_all_workspaces(true);

    Ok(OpenSessionMonitorWindowResponse { window_label })
}

#[tauri::command]
pub async fn close_session_monitor_window(
    app: tauri::AppHandle,
    _input: CloseSessionMonitorWindowInput,
) -> Result<CloseSessionMonitorWindowResponse, CommandError> {
    let window_label = session_monitor_window_label();

    if let Some(existing_window) = app.get_webview_window(&window_label) {
        existing_window.close().map_err(|error| {
            session_monitor_error(&window_label, "会话监控窗口关闭失败。", error.to_string())
                .with_reason("windowCloseFailed")
        })?;
    }

    Ok(CloseSessionMonitorWindowResponse { window_label })
}

#[tauri::command]
pub async fn list_monitored_agent_sessions(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<AgentSessionListResponse, CommandError> {
    let data_dir = super::commands::prepare_agent_session_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    list_monitored_agent_sessions_blocking(data_dir, pty_sessions, agent_sessions).await
}

pub(super) async fn list_monitored_agent_sessions_blocking(
    data_dir: std::path::PathBuf,
    pty_sessions: crate::agent::pty_session_manager::PtySessionManager,
    agent_sessions: crate::agent::session_registry::AgentSessionRegistry,
) -> Result<AgentSessionListResponse, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        AgentSessionService::list_monitored_agent_sessions_in_initialized_data_dir(
            data_dir,
            &pty_sessions,
            &agent_sessions,
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to query monitored Agent Sessions.",
        )
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub async fn open_monitored_agent_session(
    app: tauri::AppHandle,
    input: OpenMonitoredAgentSessionInput,
) -> Result<OpenMonitoredAgentSessionResponse, CommandError> {
    let resolved_label = resolve_monitored_session_target_window(
        &input.owner_window_label,
        input.project_id,
        |label| app.get_webview_window(label).is_some(),
    )?;
    let target_window = app
        .get_webview_window(&resolved_label)
        .ok_or_else(target_window_not_found_error)?;
    let emitted_window_label = target_window.label().to_string();

    target_window.unminimize().map_err(|error| {
        session_monitor_error(
            &emitted_window_label,
            "目标项目窗口恢复失败。",
            error.to_string(),
        )
        .with_reason("targetWindowRestoreFailed")
    })?;
    target_window.show().map_err(|error| {
        session_monitor_error(
            &emitted_window_label,
            "目标项目窗口显示失败。",
            error.to_string(),
        )
        .with_reason("targetWindowShowFailed")
    })?;
    target_window.set_focus().map_err(|error| {
        session_monitor_error(
            &emitted_window_label,
            "目标项目窗口聚焦失败。",
            error.to_string(),
        )
        .with_reason("targetWindowFocusFailed")
    })?;
    app.emit_to(
        emitted_window_label.as_str(),
        OPEN_AGENT_SESSION_EVENT,
        monitored_agent_session_payload(input.project_id, input.session_id),
    )
    .map_err(|error| {
        session_monitor_error(
            &emitted_window_label,
            "目标项目窗口事件发送失败。",
            error.to_string(),
        )
        .with_reason("targetWindowEmitFailed")
    })?;

    Ok(OpenMonitoredAgentSessionResponse {
        emitted: true,
        window_label: emitted_window_label,
    })
}

fn resolve_monitored_session_target_window<F>(
    _owner_window_label: &str,
    _project_id: i64,
    mut has_window: F,
) -> Result<String, CommandError>
where
    F: FnMut(&str) -> bool,
{
    has_window("main")
        .then(|| "main".to_string())
        .ok_or_else(target_window_not_found_error)
}

fn target_window_not_found_error() -> CommandError {
    CommandError::new(
        CommandErrorCode::ProjectPersistenceFailed,
        "Target project window not found.",
    )
    .with_reason("targetWindowNotFound")
    .with_detail(ErrorDetail::new("Window").with_value("label", "main".to_string()))
    .with_detail(
        ErrorDetail::new("Cause").with_value("message", "No target window found".to_string()),
    )
}

fn build_session_monitor_url(owner_window_label: &str) -> String {
    format!("index.html?surface=session-monitor&ownerWindowLabel={owner_window_label}")
}

fn monitored_agent_session_payload(
    project_id: i64,
    session_id: i64,
) -> OpenAgentSessionEventPayload {
    OpenAgentSessionEventPayload {
        project_id,
        session_id,
    }
}

fn session_monitor_window_label() -> String {
    SESSION_MONITOR_WINDOW_LABEL.to_string()
}

fn session_monitor_error(window_label: &str, message: &str, cause: String) -> CommandError {
    CommandError::new(CommandErrorCode::ProjectPersistenceFailed, message)
        .with_detail(ErrorDetail::new("Window").with_value("label", window_label.to_string()))
        .with_detail(ErrorDetail::new("Cause").with_value("message", cause))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{
        build_session_monitor_url, monitored_agent_session_payload,
        resolve_monitored_session_target_window, session_monitor_window_label,
    };
    use crate::types::errors::CommandErrorCode;

    #[test]
    fn monitor_window_label_is_global() {
        assert_eq!(session_monitor_window_label(), "session-monitor");
    }

    #[test]
    fn monitor_url_carries_owner_window() {
        assert_eq!(
            build_session_monitor_url("project-7"),
            "index.html?surface=session-monitor&ownerWindowLabel=project-7"
        );
    }

    #[test]
    fn monitored_agent_session_payload_uses_camel_case_fields() {
        assert_eq!(
            serde_json::to_value(monitored_agent_session_payload(1, 9)).unwrap(),
            json!({
                "projectId": 1,
                "sessionId": 9
            })
        );
    }

    #[test]
    fn resolve_monitored_session_target_window_always_targets_main_regardless_of_owner_label() {
        for owner_label in ["main", "project-7", "session-monitor", ""] {
            let target = resolve_monitored_session_target_window(owner_label, 9, |label| {
                matches!(
                    label,
                    "project-7" | "project-9" | "session-monitor" | "main"
                )
            })
            .expect("main window exists");
            assert_eq!(target, "main");
        }
    }

    #[test]
    fn resolve_monitored_session_target_window_returns_error_when_main_is_missing() {
        let err = resolve_monitored_session_target_window("project-7", 9, |label| {
            matches!(label, "project-7" | "project-9")
        })
        .expect_err("missing main window must fail even when project windows exist");
        assert_eq!(err.code, CommandErrorCode::ProjectPersistenceFailed);
        assert_eq!(err.reason.as_deref(), Some("targetWindowNotFound"));
    }

    #[test]
    fn resolve_monitored_session_target_window_ignores_multi_mode_and_targets_main() {
        let target = resolve_monitored_session_target_window("project-7", 9, |label| {
            matches!(label, "project-7" | "project-9" | "main")
        })
        .expect("fixed main routing succeeds when main exists");
        assert_eq!(target, "main");
    }
}
