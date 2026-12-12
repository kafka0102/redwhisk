use serde_json::{json, Value};

use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::app_preferences_repository::AppPreferencesRepository;
use crate::db::event_repository::EventRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::issue_stage_repository::IssueStageRepository;
use crate::logging::info_kv;
use crate::types::agent_session::AgentSessionStatus;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{issue_status_to_str, AdvanceIssueStatusInput, IssueRecord, IssueStatus};
use crate::types::issue_action::{IssueActionActor, IssueActionType};
use crate::types::session_event::SessionEventType;

use super::archive::cleanup_backlog_session_after_commit;
use super::service::IssueService;
use super::stage_transition_execution::advance_to_execution_or_done;
use super::validation::{issue_database_error, issue_not_found};

pub(super) fn resolve_initial_issue_status(
    connection: &rusqlite::Connection,
    requested_status: Option<IssueStatus>,
) -> Result<IssueStatus, CommandError> {
    match requested_status {
        None | Some(IssueStatus::Backlog) => Ok(IssueStatus::Backlog),
        Some(IssueStatus::Planning) => {
            ensure_target_stage_enabled(connection, IssueStatus::Planning)?;
            Ok(IssueStatus::Planning)
        }
        Some(other) => Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "New issues only allow planning or backlog as the initial status.",
        )
        .with_reason("initialStatusNotAllowed")
        .with_detail(
            ErrorDetail::new("IssueStatus").with_value("status", issue_status_to_str(&other)),
        )),
    }
}

pub(super) fn advance_issue_status(
    service: &IssueService<'_>,
    input: AdvanceIssueStatusInput,
) -> Result<IssueRecord, CommandError> {
    info_kv(
        "advance_issue_status",
        "issue status change requested",
        &[
            ("projectId", &input.project_id.to_string()),
            ("issueId", &input.issue_id.to_string()),
            ("targetStatus", issue_status_to_str(&input.target_status)),
        ],
    );
    service.ensure_project_exists(input.project_id)?;
    let issue = service
        .issue_repository
        .find_by_id(input.issue_id)
        .map_err(issue_database_error)?
        .filter(|issue| issue.project_id == input.project_id)
        .ok_or_else(|| issue_not_found(input.issue_id))?;

    if issue.status == input.target_status {
        return service.hydrate_issue(issue);
    }

    ensure_target_stage_enabled(service.issue_repository.connection(), input.target_status)?;

    if issue.status == IssueStatus::Completed && input.target_status != IssueStatus::Backlog {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Completed issues can only return to backlog.",
        )
        .with_reason("completedCanOnlyReturnToBacklog")
        .with_detail(
            ErrorDetail::new("IssueStatus")
                .with_value("issueId", input.issue_id)
                .with_value("status", issue_status_to_str(&issue.status))
                .with_value("targetStatus", issue_status_to_str(&input.target_status)),
        ));
    }

    if issue.status == IssueStatus::Cancelled
        && !matches!(
            input.target_status,
            IssueStatus::Backlog | IssueStatus::Planning
        )
    {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Cancelled issues can only return to backlog or planning.",
        )
        .with_reason("cancelledCanOnlyReturnToBacklog")
        .with_detail(
            ErrorDetail::new("IssueStatus")
                .with_value("issueId", input.issue_id)
                .with_value("status", issue_status_to_str(&issue.status))
                .with_value("targetStatus", issue_status_to_str(&input.target_status)),
        ));
    }

    let updated = match input.target_status {
        IssueStatus::Backlog => return_issue_with_session_cleanup(
            service,
            input.clone(),
            issue,
            IssueStatus::Backlog,
            "status_menu_backlog_return",
            (
                "backlogCloseSessionFailed",
                "Failed to close linked agent session when returning issue to backlog.",
            ),
            (
                "backlogRemoveSessionFailed",
                "Failed to remove linked agent session when returning issue to backlog.",
            ),
        ),
        IssueStatus::Planning => return_issue_with_session_cleanup(
            service,
            input.clone(),
            issue,
            IssueStatus::Planning,
            "status_menu_planning_return",
            (
                "planningCloseSessionFailed",
                "Failed to close linked agent session when returning issue to planning.",
            ),
            (
                "planningRemoveSessionFailed",
                "Failed to remove linked agent session when returning issue to planning.",
            ),
        ),
        IssueStatus::Blocked => transition_to_blocked(service, input.clone(), issue),
        IssueStatus::Cancelled => transition_to_cancelled(service, input.clone(), issue),
        IssueStatus::Running | IssueStatus::Review | IssueStatus::Completed => {
            advance_to_execution_or_done(service, input.clone(), issue)
        }
    }?;
    service.touch_project_issue_activity(input.project_id)?;
    Ok(updated)
}

fn ensure_target_stage_enabled(
    connection: &rusqlite::Connection,
    target_status: IssueStatus,
) -> Result<(), CommandError> {
    let flags = AppPreferencesRepository::new(connection)
        .get_issue_board_stage_flags()
        .map_err(issue_database_error)?;
    let enabled = match target_status {
        IssueStatus::Planning => flags.enable_planning_stage,
        IssueStatus::Blocked => flags.enable_blocked_stage,
        IssueStatus::Cancelled => flags.enable_cancelled_stage,
        IssueStatus::Backlog
        | IssueStatus::Running
        | IssueStatus::Review
        | IssueStatus::Completed => true,
    };
    if !enabled {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "This board stage is disabled in global settings.",
        )
        .with_reason("stageDisabled")
        .with_detail(
            ErrorDetail::new("IssueStatus")
                .with_value("targetStatus", issue_status_to_str(&target_status)),
        ));
    }
    Ok(())
}

fn return_issue_with_session_cleanup(
    service: &IssueService<'_>,
    input: AdvanceIssueStatusInput,
    issue: IssueRecord,
    target_status: IssueStatus,
    session_close_reason: &str,
    close_err: (&'static str, &'static str),
    remove_err: (&'static str, &'static str),
) -> Result<IssueRecord, CommandError> {
    let transaction = service
        .issue_repository
        .connection()
        .unchecked_transaction()
        .map_err(issue_database_error)?;

    let updated_issue = IssueRepository::update_status_in_transaction(
        &transaction,
        input.project_id,
        input.issue_id,
        target_status,
    )
    .map_err(issue_database_error)?
    .ok_or_else(|| issue_not_found(input.issue_id))?;

    if let Some(linked_session_id) = issue.linked_session_id {
        if issue.linked_session_status == Some(AgentSessionStatus::Running) {
            let closed_session = AgentSessionRepository::mark_terminated_in_transaction(
                &transaction,
                linked_session_id,
                AgentSessionStatus::Closed,
                updated_issue.updated_at,
            )
            .map_err(issue_database_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::IssueValidationFailed, close_err.1)
                    .with_reason(close_err.0)
                    .with_detail(
                        ErrorDetail::new("AgentSession").with_value("sessionId", linked_session_id),
                    )
            })?;

            let session_event_payload = json!({
                "sessionId": closed_session.id,
                "issueId": closed_session.issue_id,
                "status": "closed",
                "reason": session_close_reason,
                "logPath": closed_session.log_path,
            })
            .to_string();
            EventRepository::insert_session_event_in_transaction(
                &transaction,
                closed_session.id,
                SessionEventType::SessionClosed,
                &session_event_payload,
                updated_issue.updated_at,
            )
            .map_err(issue_database_error)?;
        }

        let deleted = AgentSessionRepository::soft_delete_in_transaction(
            &transaction,
            linked_session_id,
            updated_issue.updated_at,
        )
        .map_err(issue_database_error)?;
        if !deleted {
            return Err(
                CommandError::new(CommandErrorCode::IssueValidationFailed, remove_err.1)
                    .with_reason(remove_err.0)
                    .with_detail(
                        ErrorDetail::new("AgentSession").with_value("sessionId", linked_session_id),
                    ),
            );
        }
    }

    insert_status_changed_action(
        &transaction,
        updated_issue.id,
        issue.status,
        target_status,
        issue.linked_session_id,
        updated_issue.updated_at,
    )?;

    let saved_issue = IssueRepository::find_by_id_in_transaction(&transaction, input.issue_id)
        .map_err(issue_database_error)?
        .ok_or_else(|| issue_not_found(input.issue_id))?;

    transaction.commit().map_err(issue_database_error)?;

    if let Some(linked_session_id) = issue.linked_session_id {
        cleanup_backlog_session_after_commit(
            &service.data_dir,
            service.issue_repository.connection(),
            linked_session_id,
            issue.linked_session_log_path.as_deref(),
        );
    }

    service.hydrate_issue(saved_issue)
}

fn transition_to_blocked(
    service: &IssueService<'_>,
    input: AdvanceIssueStatusInput,
    issue: IssueRecord,
) -> Result<IssueRecord, CommandError> {
    let transaction = service
        .issue_repository
        .connection()
        .unchecked_transaction()
        .map_err(issue_database_error)?;

    let updated_issue = IssueRepository::update_status_in_transaction(
        &transaction,
        input.project_id,
        input.issue_id,
        IssueStatus::Blocked,
    )
    .map_err(issue_database_error)?
    .ok_or_else(|| issue_not_found(input.issue_id))?;

    if let Some(linked_session_id) = IssueRepository::find_linked_session_id_in_transaction(
        &transaction,
        input.project_id,
        input.issue_id,
    )
    .map_err(issue_database_error)?
    {
        if let Some(session) =
            AgentSessionRepository::find_by_id_in_transaction(&transaction, linked_session_id)
                .map_err(issue_database_error)?
        {
            if session.status == AgentSessionStatus::Running {
                let stopped_session = AgentSessionRepository::mark_terminated_in_transaction(
                    &transaction,
                    linked_session_id,
                    AgentSessionStatus::Stopped,
                    updated_issue.updated_at,
                )
                .map_err(issue_database_error)?
                .ok_or_else(|| {
                    CommandError::new(
                        CommandErrorCode::IssueValidationFailed,
                        "Failed to pause linked agent session when marking issue blocked.",
                    )
                    .with_reason("blockedPauseSessionFailed")
                    .with_detail(
                        ErrorDetail::new("AgentSession").with_value("sessionId", linked_session_id),
                    )
                })?;

                let session_event_payload = json!({
                    "sessionId": stopped_session.id,
                    "issueId": stopped_session.issue_id,
                    "status": "stopped",
                    "exitCode": Value::Null,
                    "reason": "status_menu_blocked",
                    "logPath": stopped_session.log_path,
                })
                .to_string();
                EventRepository::insert_session_event_in_transaction(
                    &transaction,
                    stopped_session.id,
                    SessionEventType::SessionExited,
                    &session_event_payload,
                    updated_issue.updated_at,
                )
                .map_err(issue_database_error)?;
            }
        }
    }

    insert_status_changed_action(
        &transaction,
        updated_issue.id,
        issue.status,
        IssueStatus::Blocked,
        issue.linked_session_id,
        updated_issue.updated_at,
    )?;

    let blocked_issue = IssueRepository::find_by_id_in_transaction(&transaction, input.issue_id)
        .map_err(issue_database_error)?
        .ok_or_else(|| issue_not_found(input.issue_id))?;
    transaction.commit().map_err(issue_database_error)?;
    service.hydrate_issue(blocked_issue)
}

fn transition_to_cancelled(
    service: &IssueService<'_>,
    input: AdvanceIssueStatusInput,
    issue: IssueRecord,
) -> Result<IssueRecord, CommandError> {
    let transaction = service
        .issue_repository
        .connection()
        .unchecked_transaction()
        .map_err(issue_database_error)?;

    let updated_issue = IssueRepository::update_status_in_transaction(
        &transaction,
        input.project_id,
        input.issue_id,
        IssueStatus::Cancelled,
    )
    .map_err(issue_database_error)?
    .ok_or_else(|| issue_not_found(input.issue_id))?;

    if let Some(linked_session_id) = IssueRepository::find_linked_session_id_in_transaction(
        &transaction,
        input.project_id,
        input.issue_id,
    )
    .map_err(issue_database_error)?
    {
        if let Some(session) =
            AgentSessionRepository::find_by_id_in_transaction(&transaction, linked_session_id)
                .map_err(issue_database_error)?
        {
            if session.status != AgentSessionStatus::Closed {
                let closed_session = if session.status == AgentSessionStatus::Running
                    && session.closed_at.is_none()
                {
                    AgentSessionRepository::mark_terminated_in_transaction(
                        &transaction,
                        linked_session_id,
                        AgentSessionStatus::Closed,
                        updated_issue.updated_at,
                    )
                    .map_err(issue_database_error)?
                } else {
                    IssueStageRepository::close_non_closed_session_in_transaction(
                        &transaction,
                        linked_session_id,
                        updated_issue.updated_at,
                    )
                    .map_err(issue_database_error)?
                }
                .ok_or_else(|| {
                    CommandError::new(
                        CommandErrorCode::IssueValidationFailed,
                        "Failed to close linked agent session when cancelling issue.",
                    )
                    .with_reason("cancelledCloseSessionFailed")
                    .with_detail(
                        ErrorDetail::new("AgentSession").with_value("sessionId", linked_session_id),
                    )
                })?;

                let session_event_payload = json!({
                    "sessionId": closed_session.id,
                    "issueId": closed_session.issue_id,
                    "status": "closed",
                    "reason": "status_menu_cancelled",
                    "logPath": closed_session.log_path,
                })
                .to_string();
                EventRepository::insert_session_event_in_transaction(
                    &transaction,
                    closed_session.id,
                    SessionEventType::SessionClosed,
                    &session_event_payload,
                    updated_issue.updated_at,
                )
                .map_err(issue_database_error)?;
            }
        }
    }

    insert_status_changed_action(
        &transaction,
        updated_issue.id,
        issue.status,
        IssueStatus::Cancelled,
        issue.linked_session_id,
        updated_issue.updated_at,
    )?;

    let cancelled_issue = IssueRepository::find_by_id_in_transaction(&transaction, input.issue_id)
        .map_err(issue_database_error)?
        .ok_or_else(|| issue_not_found(input.issue_id))?;
    transaction.commit().map_err(issue_database_error)?;
    service.hydrate_issue(cancelled_issue)
}

fn insert_status_changed_action(
    transaction: &rusqlite::Transaction<'_>,
    issue_id: i64,
    from_status: IssueStatus,
    to_status: IssueStatus,
    linked_session_id: Option<i64>,
    created_at: i64,
) -> Result<(), CommandError> {
    let payload_json = json!({
        "fromStatus": issue_status_to_str(&from_status),
        "toStatus": issue_status_to_str(&to_status),
        "linkedSessionId": linked_session_id,
    })
    .to_string();
    EventRepository::insert_issue_action_in_transaction(
        transaction,
        issue_id,
        IssueActionType::IssueStatusChanged,
        &payload_json,
        created_at,
        IssueActionActor::User { profile_id: 1 },
    )
    .map_err(issue_database_error)?;
    Ok(())
}
