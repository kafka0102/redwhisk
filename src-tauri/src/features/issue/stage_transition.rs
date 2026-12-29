use serde_json::json;

use crate::db::app_preferences_repository::AppPreferencesRepository;
use crate::db::event_repository::EventRepository;
use crate::db::issue_repository::IssueRepository;
use crate::logging::info_kv;
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{issue_status_to_str, AdvanceIssueStatusInput, IssueRecord, IssueStatus};
use crate::types::issue_action::{IssueActionActor, IssueActionType};

use super::completion::progress::CompletionProgressSink;
use super::service::IssueService;
use super::stage_transition_execution::advance_to_execution_or_done_with_secrets_and_progress;
use super::stage_transition_sessions::{
    cancel_active_workflow_runs_for_issue_in_transaction,
    cleanup_issue_sessions_for_return_in_transaction, cleanup_returned_sessions_after_commit,
    close_sessions_for_cancelled_in_transaction, pause_running_sessions_for_blocked_in_transaction,
};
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

pub(super) fn advance_issue_status_with_secrets(
    service: &IssueService<'_>,
    input: AdvanceIssueStatusInput,
    secret_store: Option<&dyn SecretStore>,
) -> Result<IssueRecord, CommandError> {
    advance_issue_status_with_secrets_and_progress(service, input, secret_store, None)
}

pub(super) fn advance_issue_status_with_secrets_and_progress(
    service: &IssueService<'_>,
    input: AdvanceIssueStatusInput,
    secret_store: Option<&dyn SecretStore>,
    on_progress: Option<&CompletionProgressSink<'_>>,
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
            advance_to_execution_or_done_with_secrets_and_progress(
                service,
                input.clone(),
                issue,
                secret_store,
                on_progress,
            )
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
    let transaction =
        crate::db::transaction::begin_immediate_transaction(service.issue_repository.connection())
            .map_err(issue_database_error)?;

    let updated_issue = IssueRepository::update_status_in_transaction(
        &transaction,
        input.project_id,
        input.issue_id,
        target_status,
    )
    .map_err(issue_database_error)?
    .ok_or_else(|| issue_not_found(input.issue_id))?;

    let session_cleanups = cleanup_issue_sessions_for_return_in_transaction(
        &transaction,
        input.issue_id,
        updated_issue.updated_at,
        session_close_reason,
        close_err,
        remove_err,
    )?;

    cancel_active_workflow_runs_for_issue_in_transaction(
        &transaction,
        input.issue_id,
        session_close_reason,
        updated_issue.updated_at,
    )?;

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

    cleanup_returned_sessions_after_commit(
        &service.data_dir,
        service.issue_repository.connection(),
        &session_cleanups,
    );

    service.hydrate_issue(saved_issue)
}

fn transition_to_blocked(
    service: &IssueService<'_>,
    input: AdvanceIssueStatusInput,
    issue: IssueRecord,
) -> Result<IssueRecord, CommandError> {
    let transaction =
        crate::db::transaction::begin_immediate_transaction(service.issue_repository.connection())
            .map_err(issue_database_error)?;

    let updated_issue = IssueRepository::update_status_in_transaction(
        &transaction,
        input.project_id,
        input.issue_id,
        IssueStatus::Blocked,
    )
    .map_err(issue_database_error)?
    .ok_or_else(|| issue_not_found(input.issue_id))?;

    pause_running_sessions_for_blocked_in_transaction(
        &transaction,
        input.issue_id,
        updated_issue.updated_at,
    )?;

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
    let transaction =
        crate::db::transaction::begin_immediate_transaction(service.issue_repository.connection())
            .map_err(issue_database_error)?;

    let updated_issue = IssueRepository::update_status_in_transaction(
        &transaction,
        input.project_id,
        input.issue_id,
        IssueStatus::Cancelled,
    )
    .map_err(issue_database_error)?
    .ok_or_else(|| issue_not_found(input.issue_id))?;

    let cancelled_session_ids = close_sessions_for_cancelled_in_transaction(
        &transaction,
        input.issue_id,
        updated_issue.updated_at,
    )?;

    cancel_active_workflow_runs_for_issue_in_transaction(
        &transaction,
        input.issue_id,
        "issue_cancelled",
        updated_issue.updated_at,
    )?;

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
    crate::features::workflow::telemetry::run_eval::refresh_terminal_run_evals_for_issue(
        service.issue_repository.connection(),
        cancelled_issue.id,
        cancelled_issue.updated_at,
    );
    for session_id in cancelled_session_ids {
        let _ = crate::features::agent_session::rollback_session_materialization(
            &service.data_dir,
            session_id,
        );
    }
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
