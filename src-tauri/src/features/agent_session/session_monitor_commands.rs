use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};

use super::service::AgentSessionService;
use crate::app_state::AppState;
use crate::types::agent_session::AgentSessionListResponse;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::window_mode::WindowMode;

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
pub fn list_monitored_agent_sessions(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<AgentSessionListResponse, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(&app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session 查询失败。",
        )
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    {
        let mut local_data = state.local_data.lock().map_err(|_| {
            CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "Agent Session 查询失败。",
            )
            .with_reason("queryFailed")
        })?;
        local_data
            .initialize(&data_dir)
            .map_err(CommandError::from)?;
    }

    AgentSessionService::list_monitored_agent_sessions_in_data_dir(
        data_dir,
        &state.pty_sessions,
        &state.agent_sessions,
    )
}

#[tauri::command]
pub async fn open_monitored_agent_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: OpenMonitoredAgentSessionInput,
) -> Result<OpenMonitoredAgentSessionResponse, CommandError> {
    let resolved_label = resolve_monitored_session_target_window(
        state.running_window_mode(),
        &input.owner_window_label,
        input.project_id,
        |label| app.get_webview_window(label).is_some(),
    );
    let target_window = resolved_label
        .as_deref()
        .and_then(|label| app.get_webview_window(label))
        .ok_or_else(|| {
            let fallback_label = match state.running_window_mode() {
                WindowMode::Single => "main",
                WindowMode::Multi => input.owner_window_label.as_str(),
            };
            session_monitor_error(
                fallback_label,
                "Target project window not found.",
                "No target window found".to_string(),
            )
            .with_reason("targetWindowNotFound")
        })?;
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
    running_window_mode: WindowMode,
    owner_window_label: &str,
    project_id: i64,
    mut has_window: F,
) -> Option<String>
where
    F: FnMut(&str) -> bool,
{
    if running_window_mode == WindowMode::Single {
        return has_window("main").then(|| "main".to_string());
    }
    if has_window(owner_window_label) {
        return Some(owner_window_label.to_string());
    }
    let project_label = format!("project-{project_id}");
    if has_window(&project_label) {
        return Some(project_label);
    }
    if has_window("main") {
        return Some("main".to_string());
    }
    None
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
    use crate::types::window_mode::WindowMode;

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
    fn resolve_monitored_session_target_window_forces_main_in_single_mode() {
        let target =
            resolve_monitored_session_target_window(WindowMode::Single, "project-7", 9, |label| {
                matches!(label, "project-7" | "project-9" | "main")
            });
        assert_eq!(target.as_deref(), Some("main"));

        let missing_main =
            resolve_monitored_session_target_window(WindowMode::Single, "project-7", 9, |label| {
                matches!(label, "project-7" | "project-9")
            });
        assert_eq!(missing_main, None);
    }

    #[test]
    fn resolve_monitored_session_target_window_follows_fallback_chain_in_multi_mode() {
        assert_eq!(
            resolve_monitored_session_target_window(
                WindowMode::Multi,
                "project-7",
                9,
                |label| matches!(label, "project-7" | "project-9" | "main"),
            )
            .as_deref(),
            Some("project-7")
        );
        assert_eq!(
            resolve_monitored_session_target_window(
                WindowMode::Multi,
                "project-7",
                9,
                |label| matches!(label, "project-9" | "main"),
            )
            .as_deref(),
            Some("project-9")
        );
        assert_eq!(
            resolve_monitored_session_target_window(
                WindowMode::Multi,
                "project-7",
                9,
                |label| label == "main",
            )
            .as_deref(),
            Some("main")
        );
        assert_eq!(
            resolve_monitored_session_target_window(WindowMode::Multi, "project-7", 9, |_| false,),
            None
        );
    }
}
