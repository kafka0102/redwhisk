#[cfg(test)]
use std::collections::HashMap;
#[cfg(test)]
use std::path::Path;

#[cfg(test)]
use rusqlite::Connection;

#[cfg(test)]
use crate::db::issue_external_ref_repository::IssueExternalRefRepository;
#[cfg(test)]
use crate::db::issue_repository::IssueRepository;
#[cfg(test)]
use crate::db::project_repository::ProjectRepository;
#[cfg(test)]
use crate::features::issue::archive::open_issue_database;
#[cfg(test)]
use crate::features::issue::service::IssueService;
#[cfg(test)]
use crate::types::errors::CommandError;
#[cfg(test)]
use crate::types::issue::{IssueListResponse, IssueRecord, IssueStatus};
pub use crate::types::issue_mirror::IssueBoardListResponse;
#[cfg(test)]
pub use crate::types::issue_mirror::IssueBoardRecord;

#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoardIssueView {
    pub id: i64,
    pub source: String,
    pub status: IssueStatus,
    pub external_number: Option<i64>,
    pub provider: Option<String>,
    pub remote_labels: Vec<String>,
    pub sync_status: Option<String>,
    pub remote_closed_while_running: bool,
    pub remote_reopened: bool,
    pub title: String,
}

#[cfg(test)]
pub fn list_board_issues(
    connection: &Connection,
    project_id: i64,
) -> Result<Vec<BoardIssueView>, CommandError> {
    use crate::db::issue_repository::IssueRepository;
    use crate::db::project_repository::ProjectRepository;
    use crate::features::issue::service::IssueService;

    let response = IssueService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
    )
    .list_issues(project_id)?;
    let projections = projection_map(connection, project_id)?;
    Ok(response
        .issues
        .into_iter()
        .map(|issue| view_from(&issue, projections.get(&issue.id)))
        .collect())
}

#[cfg(test)]
pub(crate) fn enrich_issue_list_on_connection(
    connection: &Connection,
    response: IssueListResponse,
) -> Result<IssueBoardListResponse, CommandError> {
    let Some(project_id) = response.issues.first().map(|issue| issue.project_id) else {
        return Ok(IssueBoardListResponse {
            issues: Vec::new(),
            status_totals: response.status_totals,
        });
    };
    let projections = projection_map(connection, project_id)?;
    let issue_ids: Vec<i64> = response.issues.iter().map(|issue| issue.id).collect();
    let pull_request_urls = latest_pull_request_urls(connection, project_id, &issue_ids)?;
    let issues = response.issues.into_iter().map(|issue| {
        let projection = projections.get(&issue.id);
        let view = view_from(&issue, projection);
        let pull_request_url = pull_request_urls.get(&issue.id).cloned();
        board_record(issue, &view, projection, pull_request_url)
    });
    Ok(IssueBoardListResponse {
        issues: issues.collect(),
        status_totals: response.status_totals,
    })
}

#[cfg(test)]
pub fn list_board_with_source_filter(
    connection: &Connection,
    project_id: i64,
    source_filter: &str,
) -> Result<IssueBoardListResponse, CommandError> {
    list_board_page(
        connection,
        project_id,
        Some(source_filter),
        None,
        None,
        None,
        None,
    )
}

#[cfg(test)]
pub fn list_board_page(
    connection: &Connection,
    project_id: i64,
    source_filter: Option<&str>,
    status: Option<IssueStatus>,
    limit: Option<i64>,
    offset: Option<i64>,
    per_status_limit: Option<i64>,
) -> Result<IssueBoardListResponse, CommandError> {
    let mut board = load_issue_board_on_connection(
        connection,
        project_id,
        source_filter,
        status,
        limit,
        offset,
        per_status_limit,
    )?;
    if board.status_totals.is_none() {
        board.status_totals = Some(
            IssueRepository::new(connection)
                .count_grouped_by_status(project_id)
                .map_err(|error| {
                    CommandError::new(
                        crate::types::errors::CommandErrorCode::IssuePersistenceFailed,
                        "Failed to count issue statuses.",
                    )
                    .with_reason("queryFailed")
                    .with_detail(
                        crate::types::errors::ErrorDetail::new("Cause")
                            .with_value("message", error.to_string()),
                    )
                })?,
        );
    }
    Ok(board)
}

#[cfg(test)]
pub fn load_issue_board(
    data_dir: &Path,
    project_id: i64,
    source_filter: Option<&str>,
    status: Option<IssueStatus>,
    limit: Option<i64>,
    offset: Option<i64>,
    per_status_limit: Option<i64>,
) -> Result<IssueBoardListResponse, CommandError> {
    let database = open_issue_database(data_dir)?;
    load_issue_board_on_connection(
        &database.connection,
        project_id,
        source_filter,
        status,
        limit,
        offset,
        per_status_limit,
    )
}

#[cfg(test)]
pub(crate) fn load_issue_board_on_connection(
    connection: &Connection,
    project_id: i64,
    source_filter: Option<&str>,
    status: Option<IssueStatus>,
    limit: Option<i64>,
    offset: Option<i64>,
    per_status_limit: Option<i64>,
) -> Result<IssueBoardListResponse, CommandError> {
    let filter = canonical_source_filter(source_filter.unwrap_or(""));
    let sql_source_filter = (filter != "all"
        && issue_source_mode(connection, project_id)? == "mixed")
        .then_some(filter);
    let service = IssueService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
    );
    let response = if let Some(per_status_limit) = per_status_limit {
        service.list_issues_per_status_with_source(
            project_id,
            sql_source_filter,
            per_status_limit,
        )?
    } else {
        let mut response = if status.is_some() || limit.is_some() || offset.is_some() {
            service.list_issues_page_with_source(
                project_id,
                sql_source_filter,
                status,
                limit,
                offset,
            )?
        } else {
            service.list_issues_with_source(project_id, sql_source_filter)?
        };
        if sql_source_filter.is_some() {
            response.status_totals =
                Some(service.count_status_totals_with_source(project_id, sql_source_filter)?);
        }
        response
    };
    enrich_issue_list_on_connection(connection, response)
}

#[cfg(test)]
fn canonical_source_filter(source_filter: &str) -> &'static str {
    match source_filter.trim() {
        "local" => "local",
        "remote" => "remote",
        _ => "all",
    }
}

#[cfg(test)]
fn issue_source_mode(connection: &Connection, project_id: i64) -> Result<String, CommandError> {
    connection
        .query_row(
            "SELECT issue_source_mode FROM projects WHERE id = ?1",
            rusqlite::params![project_id],
            |row| row.get(0),
        )
        .map_err(|error| {
            CommandError::new(
                crate::types::errors::CommandErrorCode::IssuePersistenceFailed,
                "Failed to read issue source mode.",
            )
            .with_reason("queryFailed")
            .with_detail(
                crate::types::errors::ErrorDetail::new("Cause")
                    .with_value("message", error.to_string()),
            )
        })
}

#[cfg(test)]
fn board_record(
    issue: IssueRecord,
    view: &BoardIssueView,
    projection: Option<&crate::db::issue_external_ref_repository::IssueMirrorProjection>,
    pull_request_url: Option<String>,
) -> IssueBoardRecord {
    IssueBoardRecord {
        source: view.source.clone(),
        provider: view.provider.clone(),
        external_number: view.external_number,
        remote_state: projection.and_then(|item| item.remote_state.clone()),
        remote_labels: view.remote_labels.clone(),
        sync_status: view.sync_status.clone(),
        remote_closed_while_running: view.remote_closed_while_running,
        remote_reopened: view.remote_reopened,
        pull_request_url,
        remote_assignee: projection
            .and_then(|item| item.remote_assignees_json.as_deref())
            .and_then(super::assignee::first_board_assignee),
        issue,
    }
}

#[cfg(test)]
fn view_from(
    issue: &IssueRecord,
    projection: Option<&crate::db::issue_external_ref_repository::IssueMirrorProjection>,
) -> BoardIssueView {
    let Some(projection) = projection else {
        return BoardIssueView {
            id: issue.id,
            source: "local".to_string(),
            status: issue.status,
            external_number: None,
            provider: None,
            remote_labels: Vec::new(),
            sync_status: None,
            remote_closed_while_running: false,
            remote_reopened: false,
            title: issue.title.clone(),
        };
    };
    BoardIssueView {
        id: issue.id,
        source: projection.source.clone(),
        status: issue.status,
        external_number: projection.external_number,
        provider: projection.provider.clone(),
        remote_labels: projection
            .remote_labels_json
            .as_deref()
            .and_then(|json| serde_json::from_str(json).ok())
            .unwrap_or_default(),
        sync_status: projection.sync_status.clone(),
        remote_closed_while_running: projection.remote_closed_while_running,
        remote_reopened: projection.remote_reopened,
        title: issue.title.clone(),
    }
}

#[cfg(test)]
fn projection_map(
    connection: &Connection,
    project_id: i64,
) -> Result<
    HashMap<i64, crate::db::issue_external_ref_repository::IssueMirrorProjection>,
    CommandError,
> {
    let rows = IssueExternalRefRepository::new(connection)
        .projections_for_project(project_id)
        .map_err(|error| {
            crate::types::errors::CommandError::new(
                crate::types::errors::CommandErrorCode::IssuePersistenceFailed,
                "Failed to list GitHub issues.",
            )
            .with_reason("queryFailed")
            .with_detail(
                crate::types::errors::ErrorDetail::new("Cause")
                    .with_value("message", error.to_string()),
            )
        })?;
    Ok(rows.into_iter().collect())
}

#[cfg(test)]
pub(crate) fn latest_pull_request_urls(
    connection: &Connection,
    project_id: i64,
    issue_ids: &[i64],
) -> Result<HashMap<i64, String>, CommandError> {
    if issue_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut urls = HashMap::new();
    for chunk in issue_ids.chunks(500) {
        let placeholders = (0..chunk.len())
            .map(|index| format!("?{}", index + 2))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT pull_requests.issue_id, pull_requests.url
             FROM issue_pull_requests AS pull_requests
             INNER JOIN issues ON issues.id = pull_requests.issue_id
             WHERE issues.project_id = ?1
               AND issues.del = 0
               AND pull_requests.issue_id IN ({placeholders})
             ORDER BY pull_requests.created_at DESC"
        );
        let mut bindings: Vec<rusqlite::types::Value> = Vec::with_capacity(1 + chunk.len());
        bindings.push(rusqlite::types::Value::Integer(project_id));
        bindings.extend(chunk.iter().copied().map(rusqlite::types::Value::Integer));
        let mut statement = connection.prepare(&sql).map_err(pull_request_query_error)?;
        let rows = statement
            .query_map(rusqlite::params_from_iter(bindings.iter()), |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(pull_request_query_error)?;
        for row in rows {
            let (issue_id, url) = row.map_err(pull_request_query_error)?;
            urls.entry(issue_id).or_insert(url);
        }
    }
    Ok(urls)
}

#[cfg(test)]
fn pull_request_query_error(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        crate::types::errors::CommandErrorCode::IssuePersistenceFailed,
        "Failed to read issue pull requests.",
    )
    .with_reason("queryFailed")
    .with_detail(
        crate::types::errors::ErrorDetail::new("Cause").with_value("message", error.to_string()),
    )
}
