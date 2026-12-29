use serde_json::json;

use crate::db::event_repository::EventRepository;
use crate::db::issue_repository::IssueRepository;
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{issue_status_to_str, AdvanceIssueStatusInput, IssueRecord, IssueStatus};
use crate::types::issue_action::{IssueActionActor, IssueActionType};

use super::archive::{cleanup_runtime_issue_log, rollback_issue_archive};
use super::completion::progress::{CompletionProgressSink, CompletionStepPlan};
use super::completion::remote_close::{
    close_remote_links_before_completion, pending_remote_close_target_labels,
    remote_close_failed_command_error, RemoteCloseOutcome,
};
use super::completion::writeback_store::after_local_completion_with_options;
use super::service::IssueService;
use super::validation::{issue_database_error, issue_not_found};
use crate::types::completion_progress::CompletionProgressPhase;

#[cfg(test)]
pub(super) fn advance_to_execution_or_done(
    service: &IssueService<'_>,
    input: AdvanceIssueStatusInput,
    issue: IssueRecord,
) -> Result<IssueRecord, CommandError> {
    advance_to_execution_or_done_with_secrets(
        service,
        input,
        issue,
        Some(&crate::secret_store::InMemorySecretStore::new()),
    )
}

#[cfg(test)]
pub(super) fn advance_to_execution_or_done_with_secrets(
    service: &IssueService<'_>,
    input: AdvanceIssueStatusInput,
    issue: IssueRecord,
    secret_store: Option<&dyn SecretStore>,
) -> Result<IssueRecord, CommandError> {
    advance_to_execution_or_done_with_secrets_and_progress(
        service,
        input,
        issue,
        secret_store,
        None,
    )
}

pub(super) fn advance_to_execution_or_done_with_secrets_and_progress(
    service: &IssueService<'_>,
    input: AdvanceIssueStatusInput,
    issue: IssueRecord,
    secret_store: Option<&dyn SecretStore>,
    on_progress: Option<&CompletionProgressSink<'_>>,
) -> Result<IssueRecord, CommandError> {
    if input.target_status == IssueStatus::Completed {
        if issue.linked_session_id.is_some() {
            return Err(must_use_completion_flow_error(input.issue_id));
        }
        if !input.skip_remote_close {
            let secret_store = secret_store.ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::IssueValidationFailed,
                    "Secret store is required to close remote links before completion.",
                )
            })?;
            let pending_labels = pending_remote_close_target_labels(
                service.issue_repository.connection(),
                input.project_id,
                input.issue_id,
                None,
            )?;
            let remote_close_plan = if pending_labels.is_empty() {
                None
            } else {
                let plan = CompletionStepPlan::issue_no_session_remote_close(
                    input.project_id,
                    input.issue_id,
                    pending_labels.join(", "),
                );
                plan.emit(
                    on_progress,
                    CompletionProgressPhase::ClosingRemoteIssue,
                    plan.remote_close_detail.clone(),
                );
                Some(plan)
            };
            if let RemoteCloseOutcome::Failed(info) = close_remote_links_before_completion(
                service.issue_repository.connection(),
                input.project_id,
                input.issue_id,
                None,
                secret_store,
            )? {
                return Err(remote_close_failed_command_error(&info));
            }
            if let Some(plan) = remote_close_plan {
                plan.emit(
                    on_progress,
                    CompletionProgressPhase::CommittingCompletion,
                    None,
                );
            }
        }
    }

    let transaction =
        crate::db::transaction::begin_immediate_transaction(service.issue_repository.connection())
            .map_err(issue_database_error)?;
    let mut issue_archive = None;

    let updated_issue = match input.target_status {
        IssueStatus::Running => service.update_issue_status_with_audit_in_transaction(
            &transaction,
            input.project_id,
            input.issue_id,
            issue.status,
            IssueStatus::Running,
            IssueActionType::IssueStatusChanged,
            None,
        )?,
        IssueStatus::Review => advance_to_review_in_transaction(
            service,
            &transaction,
            input.project_id,
            input.issue_id,
            issue.status,
        )?,
        IssueStatus::Completed => {
            let linked_session_id = IssueRepository::find_linked_session_id_in_transaction(
                &transaction,
                input.project_id,
                input.issue_id,
            )
            .map_err(issue_database_error)?;

            let (completed_issue, archive) = complete_in_transaction(
                service,
                &transaction,
                input.project_id,
                input.issue_id,
                issue.status,
                linked_session_id,
            )?;
            issue_archive = archive;
            completed_issue
        }
        IssueStatus::Planning
        | IssueStatus::Backlog
        | IssueStatus::Blocked
        | IssueStatus::Cancelled => issue,
    };

    if let Err(error) = transaction.commit() {
        rollback_issue_archive(issue_archive.as_ref());
        return Err(issue_database_error(error));
    }
    cleanup_runtime_issue_log(&service.data_dir, issue_archive.as_ref());
    if input.target_status == IssueStatus::Completed {
        crate::features::workflow::telemetry::run_eval::refresh_terminal_run_evals_for_issue(
            service.issue_repository.connection(),
            updated_issue.id,
            updated_issue.updated_at,
        );
        after_local_completion_with_options(
            service.issue_repository.connection(),
            updated_issue.id,
            "",
            None,
            None,
            false,
        )?;
    }
    let updated_issue = service
        .issue_repository
        .find_by_id(updated_issue.id)
        .map_err(issue_database_error)?
        .ok_or_else(|| issue_not_found(updated_issue.id))?;
    service.hydrate_issue(updated_issue)
}

fn must_use_completion_flow_error(issue_id: i64) -> CommandError {
    CommandError::new(
        CommandErrorCode::IssueValidationFailed,
        "Issue completion must use complete_issue_flow.",
    )
    .with_reason("mustUseCompletionFlow")
    .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
}

fn advance_to_review_in_transaction(
    service: &IssueService<'_>,
    transaction: &rusqlite::Transaction<'_>,
    project_id: i64,
    issue_id: i64,
    from_status: IssueStatus,
) -> Result<IssueRecord, CommandError> {
    let linked_session_id =
        IssueRepository::find_linked_session_id_in_transaction(transaction, project_id, issue_id)
            .map_err(issue_database_error)?;

    if from_status == IssueStatus::Running {
        if let Some(linked_session_id) = linked_session_id {
            return mark_running_review_with_audit(
                transaction,
                project_id,
                issue_id,
                from_status,
                linked_session_id,
            );
        }
    }

    service.update_issue_status_with_audit_in_transaction(
        transaction,
        project_id,
        issue_id,
        from_status,
        IssueStatus::Review,
        IssueActionType::IssueStatusChanged,
        None,
    )
}

fn complete_in_transaction(
    service: &IssueService<'_>,
    transaction: &rusqlite::Transaction<'_>,
    project_id: i64,
    issue_id: i64,
    from_status: IssueStatus,
    linked_session_id: Option<i64>,
) -> Result<
    (
        IssueRecord,
        Option<crate::features::agent_session::IssueSessionArchive>,
    ),
    CommandError,
> {
    match (from_status, linked_session_id) {
        (IssueStatus::Running, Some(linked_session_id)) => {
            mark_running_review_with_audit(
                transaction,
                project_id,
                issue_id,
                from_status,
                linked_session_id,
            )?;
            service.complete_issue_from_review_in_transaction(
                transaction,
                project_id,
                issue_id,
                linked_session_id,
            )
        }
        (IssueStatus::Review, Some(linked_session_id)) => service
            .complete_issue_from_review_in_transaction(
                transaction,
                project_id,
                issue_id,
                linked_session_id,
            ),
        (_, linked_session_id) => service.complete_issue_without_review_in_transaction(
            transaction,
            project_id,
            issue_id,
            from_status,
            linked_session_id,
        ),
    }
}

fn mark_running_review_with_audit(
    transaction: &rusqlite::Transaction<'_>,
    project_id: i64,
    issue_id: i64,
    from_status: IssueStatus,
    linked_session_id: i64,
) -> Result<IssueRecord, CommandError> {
    let reviewed_issue = IssueRepository::mark_running_issue_review_in_transaction(
        transaction,
        project_id,
        issue_id,
        linked_session_id,
    )
    .map_err(issue_database_error)?
    .ok_or_else(|| {
        CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Only running issues can be marked for review.",
        )
        .with_reason("mustBeRunningToAccept")
        .with_detail(
            ErrorDetail::new("IssueStatus")
                .with_value("issueId", issue_id)
                .with_value("status", issue_status_to_str(&from_status)),
        )
    })?;

    let payload_json = json!({
        "fromStatus": "running",
        "toStatus": "review",
        "linkedSessionId": linked_session_id,
    })
    .to_string();
    EventRepository::insert_issue_action_in_transaction(
        transaction,
        reviewed_issue.id,
        IssueActionType::IssueReviewMarked,
        &payload_json,
        reviewed_issue.updated_at,
        IssueActionActor::User { profile_id: 1 },
    )
    .map_err(issue_database_error)?;

    Ok(reviewed_issue)
}
