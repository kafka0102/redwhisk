use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};

use crate::db::issue_link_repository::{IssueLinkRecord, IssueLinkRepository};
use crate::db::project_repository::ProjectRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_detail::ProjectIssueSourceSummary;
use crate::types::project_issue_source::ForgeProvider;

use super::github_issue_mirror::{ConnectedProjectForge, ForgeIssueError, TrackerCapabilities};
use super::validation::{issue_database_error, issue_not_found};

static TOKEN_SEQ: AtomicU64 = AtomicU64::new(1);

pub(super) struct IssueContext {
    pub title: String,
    pub description: String,
}

pub(super) fn ensure_issue_in_project(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
) -> Result<IssueContext, CommandError> {
    let row: Option<(i64, String, String)> = connection
        .query_row(
            "SELECT project_id, title, description FROM issues WHERE id = ?1 AND del = 0",
            params![issue_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(issue_database_error)?;
    let Some((actual_project_id, title, description)) = row else {
        return Err(issue_not_found(issue_id));
    };
    if actual_project_id != project_id {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Issue does not belong to the current Project.",
        )
        .with_reason("issueNotInProject")
        .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id)));
    }
    Ok(IssueContext { title, description })
}

pub(super) fn load_source_in_project(
    connection: &Connection,
    project_id: i64,
    source_id: i64,
) -> Result<ProjectIssueSourceSummary, CommandError> {
    connection
        .query_row(
            "SELECT id, tracker_kind, tracker_instance, scope, enabled, default_progress_mode
             FROM project_issue_sources
             WHERE id = ?1 AND project_id = ?2",
            params![source_id, project_id],
            |row| {
                Ok(ProjectIssueSourceSummary {
                    id: row.get(0)?,
                    tracker_kind: row.get(1)?,
                    tracker_instance: row.get(2)?,
                    scope: row.get(3)?,
                    enabled: row.get::<_, i64>(4)? != 0,
                    default_progress_mode: row.get(5)?,
                })
            },
        )
        .optional()
        .map_err(issue_database_error)?
        .ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::IssueValidationFailed,
                "Issue source not found in the current Project.",
            )
            .with_reason("issueSourceNotFound")
        })
}

pub(super) fn load_link_for_issue(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    link_id: i64,
) -> Result<IssueLinkRecord, CommandError> {
    let link = IssueLinkRepository::new(connection)
        .find_by_id(link_id)
        .map_err(issue_database_error)?
        .filter(|l| l.issue_id == issue_id && l.project_id == project_id);
    link.ok_or_else(|| {
        CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Issue link not found.",
        )
        .with_reason("issueLinkNotFound")
    })
}

pub(super) fn build_source_tracker_port(
    connection: &Connection,
    project_id: i64,
    source: &ProjectIssueSourceSummary,
) -> Result<ConnectedProjectForge, CommandError> {
    let provider = match source.tracker_kind.as_str() {
        "github" => ForgeProvider::Github,
        "gitlab" => ForgeProvider::Gitlab,
        _ => {
            return Err(CommandError::new(
                CommandErrorCode::IssueValidationFailed,
                "This issue tracker kind is not supported for direct operations yet.",
            )
            .with_reason("issueTrackerUnsupported"));
        }
    };
    let project = ProjectRepository::new(connection)
        .find_by_id(project_id)
        .map_err(issue_database_error)?
        .ok_or_else(|| {
            CommandError::new(CommandErrorCode::ProjectNotFound, "Project not found.")
        })?;
    Ok(ConnectedProjectForge::new(
        Some(provider),
        PathBuf::from(project.repo_path),
        Some(source.scope.clone()),
        "https".to_string(),
        source.tracker_instance.clone(),
    ))
}

pub(super) fn parse_remote_ref_for_source(
    raw: &str,
    source: &ProjectIssueSourceSummary,
) -> Result<i64, CommandError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(invalid_target());
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        let (_, rest) = trimmed.split_once("://").ok_or_else(invalid_target)?;
        let (host_port, path_and_query) = rest.split_once('/').ok_or_else(invalid_target)?;
        let host = host_port
            .split(':')
            .next()
            .unwrap_or(host_port)
            .to_ascii_lowercase();
        if host != source.tracker_instance.to_ascii_lowercase() {
            return Err(mismatched_target());
        }
        let path = path_and_query
            .split(['?', '#'])
            .next()
            .unwrap_or("")
            .trim_matches('/');
        let scope_lower = source.scope.trim_matches('/').to_ascii_lowercase();
        let path_lower = path.to_ascii_lowercase();
        let tail = path_lower
            .strip_prefix(&format!("{scope_lower}/-/issues/"))
            .or_else(|| path_lower.strip_prefix(&format!("{scope_lower}/issues/")))
            .ok_or_else(mismatched_target)?;
        return tail
            .split('/')
            .next()
            .unwrap_or("")
            .parse::<i64>()
            .ok()
            .filter(|n| *n > 0)
            .ok_or_else(invalid_target);
    }
    let numeric = trimmed
        .strip_prefix("GH #")
        .or_else(|| trimmed.strip_prefix("GL #"))
        .or_else(|| trimmed.strip_prefix('#'))
        .unwrap_or(trimmed)
        .trim();
    numeric
        .parse::<i64>()
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(invalid_target)
}

fn invalid_target() -> CommandError {
    CommandError::new(
        CommandErrorCode::IssueValidationFailed,
        "Remote issue reference must be a valid URL or issue number.",
    )
    .with_reason("issueLinkTargetInvalid")
}

fn mismatched_target() -> CommandError {
    CommandError::new(
        CommandErrorCode::IssueValidationFailed,
        "Remote issue URL does not match the selected source.",
    )
    .with_reason("issueLinkTargetMismatch")
}

pub(super) fn capabilities_snapshot_json(caps: &TrackerCapabilities) -> String {
    serde_json::json!({
        "canWrite": caps.can_write,
        "canEditComment": caps.can_edit_comment,
        "canPinComment": caps.can_pin_comment,
        "supportsCustomStatus": caps.supports_custom_status,
        "supportsParentChild": caps.supports_parent_child,
        "maxCommentChars": caps.max_comment_chars,
    })
    .to_string()
}

pub(super) fn read_only_capabilities() -> TrackerCapabilities {
    TrackerCapabilities {
        can_write: false,
        can_edit_comment: false,
        can_pin_comment: false,
        supports_custom_status: false,
        supports_parent_child: false,
        max_comment_chars: 65_536,
    }
}

pub(super) fn map_forge_error(error: ForgeIssueError) -> CommandError {
    match error {
        ForgeIssueError::NotFound | ForgeIssueError::Gone => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "The remote issue was not found.",
        )
        .with_reason("issueLinkRemoteNotFound"),
        ForgeIssueError::Offline => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "The network is unavailable, so the host was not reached.",
        )
        .with_reason("forgeOffline"),
        ForgeIssueError::Unauthenticated => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "Sign in before accessing the remote issue.",
        )
        .with_reason("credentialExpired"),
        ForgeIssueError::CliMissing => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "gh / glab was not found.",
        )
        .with_reason("forgeCliMissing"),
        ForgeIssueError::RateLimited => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "The host rate limit was reached. Try again later.",
        )
        .with_reason("rateLimited"),
        ForgeIssueError::Forbidden => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "Write permission is required.",
        )
        .with_reason("writeForbidden"),
        ForgeIssueError::Unparseable | ForgeIssueError::CommandFailed => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "The remote issue operation failed.",
        )
        .with_reason("issueLinkRemoteUnavailable"),
    }
}

pub(super) fn generate_client_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TOKEN_SEQ.fetch_add(1, Ordering::Relaxed);
    format!(
        "rw-{:016x}-{:06x}-{:06x}",
        nanos as u64,
        std::process::id(),
        seq
    )
}

pub(super) fn format_external_key(tracker_kind: &str, number: i64) -> String {
    match tracker_kind {
        "github" => format!("GH #{number}"),
        "gitlab" => format!("GL #{number}"),
        _ => format!("#{number}"),
    }
}
