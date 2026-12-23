use rusqlite::Connection;

use crate::db::issue_link_repository::IssueLinkRecord;
use crate::features::issue::github_issue_mirror::{ForgeIssueError, TrackerPort};
use crate::features::issue::outbox_state_ops::{
    close_completed_payload, handle_set_state, StateOpError,
};
use crate::features::issue::outbox_tracker::resolve_tracker_port_for_link_with_secrets;
use crate::features::issue::time::current_epoch_millis;
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_completion::{CloseoutAction, IssueCompletionPhase, RemoteCloseErrorInfo};

use super::state_machine::{CompletionState, RemoteCloseMode};
use super::writeback_legacy::ensure_links_backfilled_from_legacy_ref;
use super::writeback_store::{
    active_writeback_links, is_link_closed, load_switches, resolve_link_writeback_flags,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RemoteCloseOutcome {
    NoTargets,
    Skipped,
    Closed { closed_count: usize },
    Failed(RemoteCloseErrorInfo),
}

pub(crate) fn close_remote_links_before_completion(
    conn: &Connection,
    project_id: i64,
    issue_id: i64,
    closeout: Option<CloseoutAction>,
    secret_store: &dyn SecretStore,
) -> Result<RemoteCloseOutcome, CommandError> {
    close_remote_links_before_completion_with_resolver(
        conn,
        project_id,
        issue_id,
        closeout,
        |link| resolve_tracker_port_for_link_with_secrets(conn, link, secret_store),
    )
}

pub(crate) fn pending_remote_close_target_labels(
    conn: &Connection,
    project_id: i64,
    issue_id: i64,
    closeout: Option<CloseoutAction>,
) -> Result<Vec<String>, CommandError> {
    if closeout == Some(CloseoutAction::OpenPullRequest) {
        return Ok(Vec::new());
    }
    let targets = collect_pending_remote_close_links(conn, project_id, issue_id)?;
    Ok(targets.iter().map(target_label).collect())
}

fn collect_pending_remote_close_links(
    conn: &Connection,
    project_id: i64,
    issue_id: i64,
) -> Result<Vec<IssueLinkRecord>, CommandError> {
    let (close_on_complete, _close_on_pr_merge, _comment_switch) = load_switches(conn, project_id)?;
    if !close_on_complete {
        return Ok(Vec::new());
    }
    ensure_links_backfilled_from_legacy_ref(conn, issue_id)?;
    let links = active_writeback_links(conn, issue_id)?;
    if links.is_empty() {
        return Ok(Vec::new());
    }

    let mut targets = Vec::new();
    for link in links {
        let (allow_close, _allow_comment) =
            resolve_link_writeback_flags(conn, project_id, &link, close_on_complete, false, false)?;
        if allow_close && !is_link_closed(&link) {
            targets.push(link);
        }
    }
    Ok(targets)
}

pub(crate) fn close_remote_links_before_completion_with_resolver<F>(
    conn: &Connection,
    project_id: i64,
    issue_id: i64,
    closeout: Option<CloseoutAction>,
    mut resolve_port: F,
) -> Result<RemoteCloseOutcome, CommandError>
where
    F: FnMut(&IssueLinkRecord) -> Result<Box<dyn TrackerPort>, ForgeIssueError>,
{
    if closeout == Some(CloseoutAction::OpenPullRequest) {
        return Ok(RemoteCloseOutcome::Skipped);
    }
    let targets = collect_pending_remote_close_links(conn, project_id, issue_id)?;
    if targets.is_empty() {
        return Ok(RemoteCloseOutcome::NoTargets);
    }

    let now_ms = current_epoch_millis()?;
    let payload = close_completed_payload();
    let mut closed_count = 0usize;
    let mut first_reason: Option<&'static str> = None;
    let mut failed_targets = Vec::new();
    let mut failure_details = Vec::new();

    for link in &targets {
        let label = target_label(link);
        let port = match resolve_port(link) {
            Ok(port) => port,
            Err(err) => {
                let reason = canonical_reason(&err);
                first_reason.get_or_insert(reason);
                failure_details.push(format!("{label}: {reason}"));
                failed_targets.push(label);
                continue;
            }
        };
        match handle_set_state(conn, link, &payload, port.as_ref(), now_ms) {
            Ok(()) => closed_count += 1,
            Err(StateOpError::Forge(err)) => {
                let reason = canonical_reason(&err);
                first_reason.get_or_insert(reason);
                failure_details.push(format!("{label}: {reason}"));
                failed_targets.push(label);
            }
            Err(StateOpError::Db(err)) => return Err(err),
        }
    }

    if let Some(reason) = first_reason {
        return Ok(RemoteCloseOutcome::Failed(RemoteCloseErrorInfo {
            reason: reason.to_string(),
            detail: failure_details.join("; "),
            failed_targets,
        }));
    }
    Ok(RemoteCloseOutcome::Closed { closed_count })
}

pub(crate) fn try_close_before_commit_completion(
    conn: &Connection,
    project_id: i64,
    issue_id: i64,
    closeout: Option<CloseoutAction>,
    mode: RemoteCloseMode,
    secret_store: Option<&dyn SecretStore>,
) -> Result<Option<RemoteCloseErrorInfo>, CommandError> {
    if mode == RemoteCloseMode::Skip {
        return Ok(None);
    }
    let secret_store = secret_store.ok_or_else(|| {
        CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Secret store is required to close remote links before completion.",
        )
    })?;
    match close_remote_links_before_completion(conn, project_id, issue_id, closeout, secret_store)?
    {
        RemoteCloseOutcome::Failed(info) => Ok(Some(info)),
        RemoteCloseOutcome::NoTargets
        | RemoteCloseOutcome::Skipped
        | RemoteCloseOutcome::Closed { .. } => Ok(None),
    }
}

pub(crate) fn serialize_remote_close_error(info: &RemoteCloseErrorInfo) -> String {
    // RemoteCloseErrorInfo 仅含 String 与 Vec<String>，此分支为不可达防御回退。
    serde_json::to_string(info).unwrap_or_else(|_| info.detail.clone())
}

pub(crate) fn apply_remote_close_retry_state(
    state: &mut CompletionState,
    info: RemoteCloseErrorInfo,
) -> RemoteCloseErrorInfo {
    state.phase = IssueCompletionPhase::PromptingRemoteCloseRetry;
    state.failure_reason = Some(serialize_remote_close_error(&info));
    info
}

pub(crate) fn remote_close_failed_command_error(info: &RemoteCloseErrorInfo) -> CommandError {
    CommandError::new(
        CommandErrorCode::ForgeUnavailable,
        "Failed to close remote issue(s) before completion.",
    )
    .with_reason("remoteCloseFailed")
    .with_detail(
        ErrorDetail::new("RemoteClose")
            .with_value("reason", info.reason.clone())
            .with_value("detail", info.detail.clone())
            .with_value("failedTargets", info.failed_targets.clone()),
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", info.detail.clone()))
}

fn target_label(link: &IssueLinkRecord) -> String {
    let key = link.external_key.trim();
    if !key.is_empty() {
        return key.to_string();
    }
    if let Some(number) = link.external_number.filter(|n| *n > 0) {
        return format!("#{number}");
    }
    link.external_id.trim().to_string()
}

fn canonical_reason(err: &ForgeIssueError) -> &'static str {
    match err {
        ForgeIssueError::Unauthenticated => "unauthenticated",
        ForgeIssueError::Forbidden => "forbidden",
        ForgeIssueError::Offline => "offline",
        ForgeIssueError::RateLimited => "rate_limited",
        ForgeIssueError::CliMissing => "cli_missing",
        ForgeIssueError::NotFound => "not_found",
        ForgeIssueError::Gone => "gone",
        ForgeIssueError::CommandFailed | ForgeIssueError::Unparseable => "unavailable",
    }
}
