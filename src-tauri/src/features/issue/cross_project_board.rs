use std::cmp::Ordering;
use std::path::Path;

use rusqlite::Connection;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::AgentSessionService;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{IssueStatus, IssueStatusTotals};
use crate::types::issue_mirror::IssueBoardRecord;

use super::archive::open_issue_database;
use super::github_issue_mirror::{load_issue_board_on_connection, IssueBoardListResponse};

const BOARD_LANES: [IssueStatus; 7] = [
    IssueStatus::Planning,
    IssueStatus::Backlog,
    IssueStatus::Running,
    IssueStatus::Review,
    IssueStatus::Blocked,
    IssueStatus::Completed,
    IssueStatus::Cancelled,
];

/// `list_issues` 的查询参数（与单项目看板路径一致）。
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct IssueBoardQuery<'a> {
    pub source_filter: Option<&'a str>,
    pub status: Option<IssueStatus>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub per_status_limit: Option<i64>,
}

/// 按作用域加载 Issue 看板：
/// - `Some(project_id)` 保持单项目路径（先修复不可恢复的 running Session，再读看板）；
/// - `None` 聚合全部未移除项目，按单项目同款排序规则全局合并，平手按项目 id 升序。
pub(crate) fn load_issue_board_for_scope_in_data_dir(
    data_dir: &Path,
    project_id: Option<i64>,
    pty_sessions: &PtySessionManager,
    agent_registry: &AgentSessionRegistry,
    query: IssueBoardQuery<'_>,
) -> Result<IssueBoardListResponse, CommandError> {
    let database = open_issue_database(data_dir)?;
    let connection = &database.connection;
    let session_service = AgentSessionService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
        AgentProfileRepository::new(connection),
        AgentSessionRepository::new(connection),
    );
    if let Some(project_id) = project_id {
        return load_project_board_on_connection(
            connection,
            &session_service,
            project_id,
            pty_sessions,
            agent_registry,
            query,
        );
    }

    let project_ids = list_active_project_ids_on_connection(connection)?;
    if project_ids.is_empty() {
        return Ok(IssueBoardListResponse {
            issues: Vec::new(),
            status_totals: Some(IssueStatusTotals::default()),
        });
    }

    let project_query = per_project_query(query);
    let mut issues: Vec<IssueBoardRecord> = Vec::new();
    let mut totals: Option<IssueStatusTotals> = None;
    for project_id in project_ids {
        let response = load_project_board_on_connection(
            connection,
            &session_service,
            project_id,
            pty_sessions,
            agent_registry,
            project_query,
        )?;
        issues.extend(response.issues);
        if let Some(project_totals) = response.status_totals {
            totals = Some(add_totals(totals.unwrap_or_default(), project_totals));
        }
    }

    issues.sort_by(compare_board_records);
    Ok(IssueBoardListResponse {
        issues: slice_merged(issues, query),
        status_totals: totals,
    })
}

fn load_project_board_on_connection(
    connection: &Connection,
    session_service: &AgentSessionService<'_>,
    project_id: i64,
    pty_sessions: &PtySessionManager,
    agent_registry: &AgentSessionRegistry,
    query: IssueBoardQuery<'_>,
) -> Result<IssueBoardListResponse, CommandError> {
    session_service.reconcile_unrecoverable_running_sessions(
        project_id,
        pty_sessions,
        agent_registry,
    )?;
    load_issue_board_on_connection(
        connection,
        project_id,
        query.source_filter,
        query.status,
        query.limit,
        query.offset,
        query.per_status_limit,
    )
}

/// 每个项目只需取到「全局切片」可能用到的前缀：分页取前 offset+limit 条，
/// 看板首屏取每状态前 N 条。
fn per_project_query(query: IssueBoardQuery<'_>) -> IssueBoardQuery<'_> {
    if query.per_status_limit.is_some() {
        return IssueBoardQuery {
            status: None,
            limit: None,
            offset: None,
            ..query
        };
    }
    let fetch_limit = query
        .limit
        .map(|limit| non_negative(query.offset).saturating_add(limit.max(0)));
    IssueBoardQuery {
        limit: fetch_limit,
        offset: None,
        ..query
    }
}

fn slice_merged(
    issues: Vec<IssueBoardRecord>,
    query: IssueBoardQuery<'_>,
) -> Vec<IssueBoardRecord> {
    if let Some(per_status_limit) = query.per_status_limit {
        let cap = usize::try_from(per_status_limit.max(0)).unwrap_or(usize::MAX);
        return BOARD_LANES
            .into_iter()
            .flat_map(|lane| {
                issues
                    .iter()
                    .filter(move |record| record.issue.status == lane)
                    .take(cap)
                    .cloned()
                    .collect::<Vec<_>>()
            })
            .collect();
    }

    let offset = usize::try_from(non_negative(query.offset)).unwrap_or(usize::MAX);
    let page = issues.into_iter().skip(offset);
    match query.limit {
        Some(limit) => page
            .take(usize::try_from(limit.max(0)).unwrap_or(usize::MAX))
            .collect(),
        None => page.collect(),
    }
}

fn non_negative(value: Option<i64>) -> i64 {
    value.unwrap_or(0).max(0)
}

/// 与单项目 SQL `ORDER BY status_changed_at DESC, created_at DESC, id DESC` 一致，
/// 并在时间戳全相同时先按项目 id 升序，保证跨项目顺序稳定。
fn compare_board_records(left: &IssueBoardRecord, right: &IssueBoardRecord) -> Ordering {
    right
        .issue
        .status_changed_at
        .cmp(&left.issue.status_changed_at)
        .then_with(|| right.issue.created_at.cmp(&left.issue.created_at))
        .then_with(|| left.issue.project_id.cmp(&right.issue.project_id))
        .then_with(|| right.issue.id.cmp(&left.issue.id))
}

fn add_totals(left: IssueStatusTotals, right: IssueStatusTotals) -> IssueStatusTotals {
    IssueStatusTotals {
        planning: left.planning + right.planning,
        backlog: left.backlog + right.backlog,
        running: left.running + right.running,
        review: left.review + right.review,
        blocked: left.blocked + right.blocked,
        completed: left.completed + right.completed,
        cancelled: left.cancelled + right.cancelled,
    }
}

fn list_active_project_ids_on_connection(
    connection: &Connection,
) -> Result<Vec<i64>, CommandError> {
    let mut statement = connection
        .prepare(
            "SELECT id FROM projects WHERE removed_at IS NULL AND hidden_in_all = 0 ORDER BY id",
        )
        .map_err(project_query_error)?;
    let ids = statement
        .query_map([], |row| row.get::<_, i64>(0))
        .map_err(project_query_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(project_query_error)?;
    Ok(ids)
}

fn project_query_error(error: rusqlite::Error) -> CommandError {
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
