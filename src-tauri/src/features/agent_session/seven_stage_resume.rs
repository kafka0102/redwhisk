use serde_json::json;

use crate::db::event_repository::EventRepository;
use crate::db::issue_repository::IssueRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::IssueStatus;
use crate::types::issue_action::{IssueActionActor, IssueActionType};

use super::service::{agent_session_database_error, AgentSessionService};

pub(super) fn validate_resume_issue_status(
    issue_id: i64,
    session_id: i64,
    issue_status: IssueStatus,
    reopen_completed: bool,
) -> Result<(), CommandError> {
    match issue_status {
        IssueStatus::Running | IssueStatus::Review | IssueStatus::Blocked => Ok(()),
        IssueStatus::Planning => Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "Cannot resume a session on a planning issue.",
        )
        .with_reason("planningIssueSessionCannotRun")
        .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
        .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session_id))),
        IssueStatus::Backlog => Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "Cannot resume a session on a backlog issue.",
        )
        .with_reason("backlogIssueSessionCannotRun")
        .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
        .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session_id))),
        IssueStatus::Completed if reopen_completed => Ok(()),
        IssueStatus::Completed => Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "Cannot resume a session on a completed issue.",
        )
        .with_reason("completedIssueSessionCannotRun")
        .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
        .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session_id))),
        IssueStatus::Cancelled => Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "Cannot resume a session on a cancelled issue.",
        )
        .with_reason("cancelledIssueSessionCannotRun")
        .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
        .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session_id))),
    }
}

pub(super) fn mark_resumed_issue_running(
    service: &AgentSessionService<'_>,
    project_id: i64,
    issue_id: i64,
    session_id: i64,
    from_status: &str,
    reopen_completed: bool,
) -> Result<(), CommandError> {
    let transaction =
        crate::db::transaction::begin_immediate_transaction(service.issue_repository.connection())
            .map_err(agent_session_database_error)?;
    let updated = IssueRepository::update_status_in_transaction(
        &transaction,
        project_id,
        issue_id,
        IssueStatus::Running,
    )
    .map_err(agent_session_database_error)?
    .ok_or_else(|| {
        CommandError::new(CommandErrorCode::IssueNotFound, "Issue not found.")
            .with_reason("issueNotFound")
            .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
    })?;
    let payload = if reopen_completed {
        json!({
            "fromStatus": from_status,
            "toStatus": "running",
            "linkedSessionId": session_id,
            "reopenCompleted": true,
        })
    } else {
        json!({
            "fromStatus": from_status,
            "toStatus": "running",
            "linkedSessionId": session_id,
        })
    }
    .to_string();
    EventRepository::insert_issue_action_in_transaction(
        &transaction,
        updated.id,
        IssueActionType::IssueStatusChanged,
        &payload,
        updated.updated_at,
        IssueActionActor::User { profile_id: 1 },
    )
    .map_err(agent_session_database_error)?;
    transaction.commit().map_err(agent_session_database_error)?;
    Ok(())
}
