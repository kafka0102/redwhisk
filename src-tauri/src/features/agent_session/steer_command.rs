//! 把 Session 输入框的消息插入正在运行的 Turn。

use tauri::State;

use super::commands::{build_agent_session_service, open_agent_session_database};
use crate::app_state::AppState;
use crate::features::project::commands::emit_project_list_changed;
use crate::logging::CommandResultExt;
use crate::types::agent_session::SendAgentMessageInput;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

#[tauri::command]
pub async fn steer_agent_turn(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SendAgentMessageInput,
) -> Result<(), CommandError> {
    let agent_sessions = state.agent_sessions.clone();
    let agent_skills = state.agent_skills.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        let service = build_agent_session_service(&database.connection);
        let project_id = input.project_id;
        let (has_issue, skill_usage_recorded) =
            service.steer_agent_turn_with_usage(input, &agent_sessions, &agent_skills)?;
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
            "Agent 消息插入失败。",
        )
        .with_reason("turnSteerFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("steer_agent_turn")
}
