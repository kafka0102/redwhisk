use std::collections::HashSet;
use std::path::Path;

use rusqlite::Connection;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::issue_board_batch_query::{
    count_board_status_totals, list_attachments_by_issue_ids, list_label_links_by_ids,
    list_labels_by_ids, list_latest_pull_request_urls_by_issue_ids, query_board_rows,
    resolve_board_scope_state, BoardScopeState, RawBoardIssueRow,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{IssueStatus, IssueStatusTotals};
use crate::types::issue_mirror::IssueBoardRecord;

use super::archive::open_issue_database;
use super::github_issue_mirror::{first_board_assignee, IssueBoardListResponse};
use super::validation::{is_issue_label_accessible, to_issue_label_record};

/// Query parameters for `list_issues` across single-project and all-project boards.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct IssueBoardQuery<'a> {
    pub source_filter: Option<&'a str>,
    pub status: Option<IssueStatus>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub per_status_limit: Option<i64>,
}

/// Read-only board loader for both single-project and cross-project scopes.
/// Uses constant-count batched SQL without write-on-read session reconciliation.
pub(crate) fn load_issue_board_for_scope_in_data_dir(
    data_dir: &Path,
    project_id: Option<i64>,
    _pty_sessions: &PtySessionManager,
    _agent_registry: &AgentSessionRegistry,
    query: IssueBoardQuery<'_>,
) -> Result<IssueBoardListResponse, CommandError> {
    let database = open_issue_database(data_dir)?;
    load_issue_board_for_scope_on_connection(&database.connection, project_id, query)
}

pub(crate) fn load_issue_board_for_scope_on_connection(
    connection: &Connection,
    project_id: Option<i64>,
    query: IssueBoardQuery<'_>,
) -> Result<IssueBoardListResponse, CommandError> {
    let has_mixed = match resolve_board_scope_state(connection, project_id)
        .map_err(board_query_error)?
    {
        BoardScopeState::Empty => {
            return Ok(IssueBoardListResponse {
                issues: Vec::new(),
                status_totals: Some(IssueStatusTotals::default()),
            });
        }
        BoardScopeState::Missing(missing_id) => {
            return Err(
                CommandError::new(CommandErrorCode::ProjectNotFound, "Project not found.")
                    .with_detail(ErrorDetail::new("Project").with_value("projectId", missing_id)),
            );
        }
        BoardScopeState::Active { has_mixed } => has_mixed,
    };

    let source_filter = normalize_source_filter(query.source_filter);
    let rows = query_board_rows(
        connection,
        project_id,
        source_filter,
        query.status,
        query.limit,
        query.offset,
        query.per_status_limit,
    )
    .map_err(board_query_error)?;
    let status_totals =
        if query.per_status_limit.is_some() || (source_filter.is_some() && has_mixed) {
            Some(
                count_board_status_totals(connection, project_id, source_filter)
                    .map_err(board_query_error)?,
            )
        } else {
            None
        };

    let issues = hydrate_board_rows(connection, rows)?;
    Ok(IssueBoardListResponse {
        issues,
        status_totals,
    })
}

fn normalize_source_filter(source_filter: Option<&str>) -> Option<&'static str> {
    match source_filter.unwrap_or("").trim() {
        "local" => Some("local"),
        "remote" => Some("remote"),
        _ => None,
    }
}

fn hydrate_board_rows(
    connection: &Connection,
    rows: Vec<RawBoardIssueRow>,
) -> Result<Vec<IssueBoardRecord>, CommandError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let issue_ids: Vec<i64> = rows.iter().map(|row| row.issue.id).collect();
    let mut seen_label_ids = HashSet::new();
    let mut unique_label_ids = Vec::new();
    for row in &rows {
        for &label_id in &row.issue.label_ids {
            if seen_label_ids.insert(label_id) {
                unique_label_ids.push(label_id);
            }
        }
    }

    let mut attachments_by_issue =
        list_attachments_by_issue_ids(connection, &issue_ids).map_err(board_query_error)?;
    let mut pr_urls_by_issue = list_latest_pull_request_urls_by_issue_ids(connection, &issue_ids)
        .map_err(board_query_error)?;
    let (labels_by_id, links_by_label) = if unique_label_ids.is_empty() {
        (
            std::collections::HashMap::new(),
            std::collections::HashMap::new(),
        )
    } else {
        (
            list_labels_by_ids(connection, &unique_label_ids).map_err(board_query_error)?,
            list_label_links_by_ids(connection, &unique_label_ids).map_err(board_query_error)?,
        )
    };

    let records = rows
        .into_iter()
        .map(|row| {
            let RawBoardIssueRow {
                mut issue,
                projection,
            } = row;
            issue.attachments = attachments_by_issue.remove(&issue.id).unwrap_or_default();
            issue.labels = issue
                .label_ids
                .iter()
                .filter_map(|label_id| {
                    let label = labels_by_id.get(label_id)?;
                    if !is_issue_label_accessible(issue.project_id, label) {
                        return None;
                    }
                    let links = links_by_label.get(&label.id).cloned().unwrap_or_default();
                    Some(to_issue_label_record(label.clone(), links))
                })
                .collect();
            let pull_request_url = pr_urls_by_issue.remove(&issue.id);
            let remote_labels = projection
                .remote_labels_json
                .as_deref()
                .and_then(|json| serde_json::from_str(json).ok())
                .unwrap_or_default();
            let remote_assignee = projection
                .remote_assignees_json
                .as_deref()
                .and_then(first_board_assignee);

            IssueBoardRecord {
                source: projection.source,
                provider: projection.provider,
                external_number: projection.external_number,
                remote_state: projection.remote_state,
                remote_labels,
                sync_status: projection.sync_status,
                remote_closed_while_running: projection.remote_closed_while_running,
                remote_reopened: projection.remote_reopened,
                pull_request_url,
                remote_assignee,
                issue,
            }
        })
        .collect();
    Ok(records)
}

fn board_query_error(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::IssuePersistenceFailed,
        "Issue query failed.",
    )
    .with_reason("queryFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

#[cfg(test)]
#[path = "cross_project_board_remote_tests.rs"]
mod cross_project_board_remote_tests;

#[cfg(test)]
#[path = "cross_project_board_perf_tests.rs"]
mod cross_project_board_perf_tests;

#[cfg(test)]
#[path = "cross_project_board_batch_tests.rs"]
mod cross_project_board_batch_tests;

#[cfg(test)]
#[path = "cross_project_board_batch_edges_tests.rs"]
mod cross_project_board_batch_edges_tests;
