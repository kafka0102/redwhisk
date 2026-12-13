use tauri::State;

use super::commands::prepare_issue_data_dir;
use super::service::IssueService;
use crate::app_state::AppState;
use crate::features::project::commands::emit_project_list_changed;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::AddIssueCommentInput;

#[tauri::command]
pub async fn add_issue_comment(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: AddIssueCommentInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let project_id = input.project_id;
    let issue_id = input.issue_id;
    tauri::async_runtime::spawn_blocking(move || {
        IssueService::add_issue_comment_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Failed to add issue comment.",
        )
        .with_reason("saveFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })??;
    super::completion_comment::emit_issue_timeline_changed(&app, Some(issue_id), None);
    emit_project_list_changed(&app, project_id, "issue_activity");
    Ok(())
}
