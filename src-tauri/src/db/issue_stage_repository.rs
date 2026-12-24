use rusqlite::{params, params_from_iter, types::Value, Connection, Transaction};
use serde_json::json;

use super::agent_session_multi_repository::AgentSessionMultiRepository;
use super::agent_session_repository::AgentSessionRepository;
use super::event_repository::EventRepository;
use super::issue_repository::IssueRepository;
use super::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::types::agent_session::{AgentSessionRecord, AgentSessionStatus};
use crate::types::issue::{issue_status_from_str, issue_status_to_str, IssueRecord, IssueStatus};
use crate::types::issue_action::{IssueActionActor, IssueActionType};
use crate::types::session_event::SessionEventType;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct OptionalIssueStageCounts {
    pub planning_count: i64,
    pub blocked_count: i64,
    pub cancelled_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigratedDisabledStageSession {
    pub project_id: i64,
    pub session_id: i64,
    pub log_path: Option<String>,
    pub was_running: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DisabledStageMigrationOutcome {
    pub migrated_issue_count: i64,
    pub affected_project_ids: Vec<i64>,
    pub cleaned_sessions: Vec<MigratedDisabledStageSession>,
}

pub struct IssueStageRepository;

impl IssueStageRepository {
    /// 在事务内插入远端同步的镜像 Issue，直接写入指定状态、`source = 'remote'` 与远端创建/更新时间戳。
    pub fn insert_remote_mirror_in_transaction(
        transaction: &Transaction<'_>,
        project_id: i64,
        title: &str,
        description: &str,
        status: IssueStatus,
        created_at_ms: i64,
        updated_at_ms: i64,
    ) -> rusqlite::Result<i64> {
        let number: i64 = transaction.query_row(
            "SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        transaction.execute(
            "INSERT INTO issues (
                project_id, number, title, description, label_ids, status, source,
                created_at, updated_at, status_changed_at
             ) VALUES (?1, ?2, ?3, ?4, '[]', ?5, 'remote', ?6, ?7, ?7)",
            params![
                project_id,
                number,
                title,
                description,
                issue_status_to_str(&status),
                created_at_ms,
                updated_at_ms,
            ],
        )?;
        Ok(transaction.last_insert_rowid())
    }

    /// 在事务内插入指定初始阶段（`planning` 或 `backlog`）的新建 Issue。
    pub fn insert_issue_with_status_in_transaction(
        transaction: &Transaction<'_>,
        project_id: i64,
        title: &str,
        description: &str,
        label_ids_json: &str,
        status: IssueStatus,
    ) -> rusqlite::Result<IssueRecord> {
        let number: i64 = transaction.query_row(
            "SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        transaction.execute(
            "INSERT INTO issues (
                project_id, number, title, description, label_ids, status,
                created_at, updated_at, status_changed_at
             ) VALUES (
                ?1,
                ?2,
                ?3,
                ?4,
                ?5,
                ?6,
                CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
                CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
                CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
             )",
            params![
                project_id,
                number,
                title,
                description,
                label_ids_json,
                issue_status_to_str(&status),
            ],
        )?;
        let id = transaction.last_insert_rowid();
        IssueRepository::find_by_id_in_transaction(transaction, id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    /// 将任意未关闭且未软删的关联 Session（包含已有 `closed_at` 的 `stopped` / `crashed`）统一收敛为 `closed`。
    pub fn close_non_closed_session_in_transaction(
        transaction: &Transaction<'_>,
        session_id: i64,
        closed_at: i64,
    ) -> rusqlite::Result<Option<AgentSessionRecord>> {
        let changed = transaction.execute(
            "UPDATE agent_sessions
             SET status = 'closed',
                 is_turn_running = 0,
                 turn_ended_at = NULL,
                 turn_started_at = NULL,
                 last_active_at = MAX(last_active_at + 1, ?2),
                 closed_at = COALESCE(closed_at, ?2)
             WHERE id = ?1 AND status != 'closed' AND del = 0",
            params![session_id, closed_at],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        WorktreeRefcountRepository::release_lease_for_session_in_transaction(
            transaction,
            session_id,
            closed_at,
        )?;
        AgentSessionRepository::find_by_id_in_transaction(transaction, session_id)
    }

    /// 统计未移除项目中未删除（`del = 0`）的可裁剪阶段活跃 Issue 数。
    pub fn count_optional_stage_issues(
        connection: &Connection,
    ) -> rusqlite::Result<OptionalIssueStageCounts> {
        let mut statement = connection.prepare(
            "SELECT issues.status, COUNT(*)
             FROM issues
             INNER JOIN projects ON projects.id = issues.project_id
             WHERE projects.removed_at IS NULL
               AND issues.del = 0
               AND issues.status IN ('planning', 'blocked', 'cancelled')
             GROUP BY issues.status",
        )?;
        let rows = statement.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?;
        let mut counts = OptionalIssueStageCounts::default();
        for row in rows {
            let (status, count) = row?;
            match status.as_str() {
                "planning" => counts.planning_count = count,
                "blocked" => counts.blocked_count = count,
                "cancelled" => counts.cancelled_count = count,
                _ => {}
            }
        }
        Ok(counts)
    }

    /// 在单事务内将已关闭的可选阶段（`planning` / `blocked`）活跃 Issue 批量迁入 `backlog`，
    /// 写 `issue_actions` 并按退回待办同等规则终止（若运行中）且软删除关联 Session。
    pub fn migrate_disabled_stages_to_backlog_in_transaction(
        transaction: &Transaction<'_>,
        disabled_statuses: &[IssueStatus],
    ) -> rusqlite::Result<DisabledStageMigrationOutcome> {
        if disabled_statuses.is_empty() {
            return Ok(DisabledStageMigrationOutcome::default());
        }

        let placeholders = vec!["?"; disabled_statuses.len()].join(", ");
        let sql = format!(
            "SELECT issues.id, issues.project_id, issues.status
             FROM issues
             INNER JOIN projects ON projects.id = issues.project_id
             WHERE projects.removed_at IS NULL
               AND issues.del = 0
               AND issues.status IN ({placeholders})
             ORDER BY issues.project_id ASC, issues.id ASC"
        );
        let candidates = {
            let mut statement = transaction.prepare(&sql)?;
            let params_iter = disabled_statuses
                .iter()
                .map(|status| Value::Text(issue_status_to_str(status).to_string()));
            let rows = statement.query_map(params_from_iter(params_iter), |row| {
                let id: i64 = row.get(0)?;
                let project_id: i64 = row.get(1)?;
                let status = issue_status_from_str(&row.get::<_, String>(2)?)?;
                Ok((id, project_id, status))
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };

        let mut outcome = DisabledStageMigrationOutcome::default();
        for (issue_id, project_id, from_status) in candidates {
            let Some(updated_issue) = IssueRepository::update_status_in_transaction(
                transaction,
                project_id,
                issue_id,
                IssueStatus::Backlog,
            )?
            else {
                continue;
            };

            outcome.migrated_issue_count += 1;
            if outcome.affected_project_ids.last().copied() != Some(project_id) {
                outcome.affected_project_ids.push(project_id);
            }

            let primary_session_id = updated_issue.linked_session_id;
            let sessions =
                AgentSessionMultiRepository::list_non_deleted_by_issue_id_in_transaction(
                    transaction,
                    issue_id,
                )?;
            for session in sessions {
                let was_running = session.status == AgentSessionStatus::Running;
                if was_running {
                    if let Some(closed_session) =
                        AgentSessionRepository::mark_terminated_in_transaction(
                            transaction,
                            session.id,
                            AgentSessionStatus::Closed,
                            updated_issue.updated_at,
                        )?
                    {
                        let session_event_payload = json!({
                            "sessionId": closed_session.id,
                            "issueId": closed_session.issue_id,
                            "status": "closed",
                            "reason": "stage_disabled_migration",
                            "logPath": closed_session.log_path,
                        })
                        .to_string();
                        EventRepository::insert_session_event_in_transaction(
                            transaction,
                            closed_session.id,
                            SessionEventType::SessionClosed,
                            &session_event_payload,
                            updated_issue.updated_at,
                        )?;
                    }
                }

                AgentSessionRepository::soft_delete_in_transaction(
                    transaction,
                    session.id,
                    updated_issue.updated_at,
                )?;

                outcome.cleaned_sessions.push(MigratedDisabledStageSession {
                    project_id,
                    session_id: session.id,
                    log_path: (!session.log_path.is_empty()).then_some(session.log_path),
                    was_running,
                });
            }

            let action_payload = json!({
                "fromStatus": issue_status_to_str(&from_status),
                "toStatus": "backlog",
                "linkedSessionId": primary_session_id,
                "reason": "stage_disabled_migration",
            })
            .to_string();
            EventRepository::insert_issue_action_in_transaction(
                transaction,
                updated_issue.id,
                IssueActionType::IssueStatusChanged,
                &action_payload,
                updated_issue.updated_at,
                IssueActionActor::User { profile_id: 1 },
            )?;
        }

        Ok(outcome)
    }
}
