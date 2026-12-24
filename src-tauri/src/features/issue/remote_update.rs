use rusqlite::{params, Connection};

use crate::db::issue_link_dual_write::sync_legacy_ref_for_link;
use crate::db::issue_link_repository::IssueLinkRecord;
use crate::features::issue::github_issue_mirror::{ForgeIssueError, TrackerPort};
use crate::features::issue::outbox_ops::link_issue_ref;
use crate::features::issue::outbox_tracker::resolve_forge_tracker_port_for_link;
use crate::features::issue::time::current_epoch_millis;
use crate::features::workflow::engine::sanitize::sanitize_text;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
#[cfg(test)]
use crate::types::issue::{IssueRecord, UpdateIssueInput};

use super::completion::writeback_legacy::ensure_links_backfilled_from_legacy_ref;
use super::completion::writeback_store::active_writeback_links;
use super::link_publish_service::append_client_token;
#[cfg(test)]
use super::service::IssueService;
use super::validation::issue_database_error;

pub(crate) fn sync_remote_links_before_update(
    conn: &Connection,
    project_id: i64,
    issue_id: i64,
    title: &str,
    description: &str,
) -> Result<(), CommandError> {
    sync_remote_links_before_update_with_resolver(
        conn,
        project_id,
        issue_id,
        title,
        description,
        |link| resolve_forge_tracker_port_for_link(conn, link),
    )
}

pub(crate) fn sync_remote_links_before_update_with_resolver<F>(
    conn: &Connection,
    _project_id: i64,
    issue_id: i64,
    title: &str,
    description: &str,
    mut resolve_port: F,
) -> Result<(), CommandError>
where
    F: FnMut(&IssueLinkRecord) -> Result<Box<dyn TrackerPort>, ForgeIssueError>,
{
    ensure_links_backfilled_from_legacy_ref(conn, issue_id)?;
    let targets: Vec<IssueLinkRecord> = active_writeback_links(conn, issue_id)?
        .into_iter()
        .filter(|link| {
            matches!(link.tracker_kind.as_str(), "github" | "gitlab")
                && link.sync_status != "creating"
        })
        .collect();
    if targets.is_empty() {
        return Ok(());
    }

    let now_ms = current_epoch_millis()?;
    let sanitized_body = sanitize_text(description);
    let mut first_reason: Option<&'static str> = None;
    let mut failed_targets = Vec::new();
    let mut failure_details = Vec::new();
    let mut record_failure = |label: String, err: &ForgeIssueError| {
        let reason = canonical_reason(err);
        first_reason.get_or_insert(reason);
        failure_details.push(format!("{label}: {reason}"));
        failed_targets.push(label);
    };

    for link in &targets {
        let label = target_label(link);
        let issue_ref = match link_issue_ref(link).map_err(|_| ForgeIssueError::CommandFailed) {
            Ok(issue_ref) => issue_ref,
            Err(err) => {
                record_failure(label, &err);
                continue;
            }
        };
        let port = match resolve_port(link) {
            Ok(port) => port,
            Err(err) => {
                record_failure(label, &err);
                continue;
            }
        };
        let body_to_push = match link.client_token.as_deref() {
            Some(token) => append_client_token(&sanitized_body, token),
            None => sanitized_body.clone(),
        };
        let updated = match port.update_fields(&issue_ref, Some(title), Some(&body_to_push), None) {
            Ok(updated) => updated,
            Err(err) => {
                record_failure(label, &err);
                continue;
            }
        };
        let remote_revision = (updated.updated_at > 0).then(|| updated.updated_at.to_string());
        conn.execute(
            "UPDATE issue_links
             SET remote_revision = ?1,
                 remote_updated_at = ?2,
                 synced_at = ?3,
                 updated_at = ?3,
                 last_error = NULL
             WHERE id = ?4",
            params![remote_revision, updated.updated_at, now_ms, link.id],
        )
        .map_err(issue_database_error)?;
        sync_legacy_ref_for_link(conn, link.id).map_err(issue_database_error)?;
    }

    if let Some(reason) = first_reason {
        let detail = failure_details.join("; ");
        return Err(CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "Failed to sync remote issue(s) before saving.",
        )
        .with_reason("remoteUpdateFailed")
        .with_detail(
            ErrorDetail::new("RemoteUpdate")
                .with_value("reason", reason.to_string())
                .with_value("detail", detail.clone())
                .with_value("failedTargets", failed_targets),
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", detail)));
    }
    Ok(())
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

#[cfg(test)]
impl IssueService<'_> {
    pub(crate) fn update_issue_with_remote_resolver<F>(
        &self,
        input: UpdateIssueInput,
        mut resolve_port: F,
    ) -> Result<IssueRecord, CommandError>
    where
        F: FnMut(&IssueLinkRecord) -> Result<Box<dyn TrackerPort>, ForgeIssueError>,
    {
        self.update_issue_inner(input, |conn, project_id, issue_id, title, description| {
            sync_remote_links_before_update_with_resolver(
                conn,
                project_id,
                issue_id,
                title,
                description,
                &mut resolve_port,
            )
        })
    }
}
