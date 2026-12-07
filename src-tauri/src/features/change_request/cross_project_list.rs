use rusqlite::Connection;

use super::list::{list_project_change_requests, normalize_filter, query_failed};
use crate::types::change_request::{ChangeRequestFilterCounts, ChangeRequestListResponse};
use crate::types::errors::CommandError;

/// 按作用域查询 Change Request 列表：
/// - `Some(project_id)` 复用单项目逻辑，项目不存在时返回 `ProjectNotFound`；
/// - `None` 聚合全部未移除项目：行按 `remote_updated_at DESC, number DESC, project_id ASC` 合并，
///   `tab_count` / `counts` 求和，`pull_request_refs` 按项目顺序拼接，
///   `last_synced_at` 取最大值，`sync_error` 取项目顺序里第一个非空值。
pub(crate) fn list_change_requests_for_scope(
    connection: &Connection,
    project_id: Option<i64>,
    filter: &str,
    viewer_login: &str,
) -> Result<ChangeRequestListResponse, CommandError> {
    if let Some(project_id) = project_id {
        return list_project_change_requests(connection, project_id, filter, viewer_login);
    }

    // 无项目时也要先校验 filter，保持与单项目一致的错误语义。
    normalize_filter(filter)?;

    let mut merged = ChangeRequestListResponse {
        rows: Vec::new(),
        tab_count: 0,
        counts: ChangeRequestFilterCounts { open: 0, closed: 0 },
        pull_request_refs: Vec::new(),
        last_synced_at: None,
        sync_error: None,
    };
    for project_id in list_active_project_ids(connection)? {
        let response = list_project_change_requests(connection, project_id, filter, viewer_login)?;
        merged.rows.extend(response.rows);
        merged.tab_count += response.tab_count;
        merged.counts.open += response.counts.open;
        merged.counts.closed += response.counts.closed;
        merged.pull_request_refs.extend(response.pull_request_refs);
        merged.last_synced_at = merged.last_synced_at.max(response.last_synced_at);
        if merged.sync_error.is_none() {
            merged.sync_error = response.sync_error.filter(|error| !error.is_empty());
        }
    }
    merged.rows.sort_by(|left, right| {
        right
            .remote_updated_at
            .cmp(&left.remote_updated_at)
            .then_with(|| right.number.cmp(&left.number))
            // 依赖「项目按 id 升序枚举 + sort_by 稳定排序」；此处显式比较 project_id 仅作保险。
            .then_with(|| left.project_id.cmp(&right.project_id))
    });
    Ok(merged)
}

fn list_active_project_ids(connection: &Connection) -> Result<Vec<i64>, CommandError> {
    let mut statement = connection
        .prepare(
            "SELECT id FROM projects WHERE removed_at IS NULL AND hidden_in_all = 0 ORDER BY id",
        )
        .map_err(query_failed)?;
    let ids = statement
        .query_map([], |row| row.get::<_, i64>(0))
        .map_err(query_failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(query_failed)?;
    Ok(ids)
}
