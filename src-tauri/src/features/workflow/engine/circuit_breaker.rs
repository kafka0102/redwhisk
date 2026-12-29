use rusqlite::{params, Connection};
use serde_json::json;

use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::errors::CommandError;
use crate::types::workflow_run::{
    WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunNodeUpdate, WorkflowRunRecord,
    WorkflowRunStatus,
};

use super::effects::RunEventDraft;
use super::runtime_events::{
    emit_workflow_issue_timeline_changed, emit_workflow_node_updated, emit_workflow_progress_event,
    emit_workflow_run_updated,
};
use super::runtime_service::WorkflowEngineService;
use super::runtime_support::{
    current_epoch_millis, load_run_detail, persistence_err, validation_err,
};

pub const DEFAULT_MAX_DISPATCH_ROUNDS: i64 = 6;
pub const MAX_CONSECUTIVE_PAIR_ROUNDS: i64 = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CircuitBreakerDecision {
    Allowed {
        next_rounds_used: i64,
        pair_key: String,
        next_consecutive_pair_rounds: i64,
    },
    Tripped {
        trip_reason: &'static str,
        pair_key: String,
        max_rounds: i64,
    },
}

pub fn canonical_directive_pair(from_member_id: Option<i64>, to_member_id: i64) -> String {
    let from = from_member_id.unwrap_or(0);
    let (a, b) = if from <= to_member_id {
        (from, to_member_id)
    } else {
        (to_member_id, from)
    };
    format!("{a}:{b}")
}

pub fn evaluate_circuit_breaker(
    run: &WorkflowRunRecord,
    from_member_id: Option<i64>,
    to_member_id: i64,
) -> CircuitBreakerDecision {
    let max_rounds = if run.snapshot.execution.team.max_dispatch_rounds > 0 {
        run.snapshot.execution.team.max_dispatch_rounds
    } else {
        DEFAULT_MAX_DISPATCH_ROUNDS
    };
    let pair_key = canonical_directive_pair(from_member_id, to_member_id);
    let next_rounds_used = run.directive_rounds_used + 1;
    let next_consecutive_pair_rounds = if run.last_directive_pair.as_deref() == Some(&pair_key) {
        run.consecutive_pair_rounds + 1
    } else {
        1
    };

    if next_rounds_used > max_rounds {
        return CircuitBreakerDecision::Tripped {
            trip_reason: "max_dispatch_rounds_exceeded",
            pair_key,
            max_rounds,
        };
    }
    if next_consecutive_pair_rounds > MAX_CONSECUTIVE_PAIR_ROUNDS {
        return CircuitBreakerDecision::Tripped {
            trip_reason: "consecutive_pair_ping_pong",
            pair_key,
            max_rounds,
        };
    }

    CircuitBreakerDecision::Allowed {
        next_rounds_used,
        pair_key,
        next_consecutive_pair_rounds,
    }
}

fn is_circuit_breaker_parkable(status: WorkflowRunNodeStatus) -> bool {
    matches!(
        status,
        WorkflowRunNodeStatus::Running
            | WorkflowRunNodeStatus::Pending
            | WorkflowRunNodeStatus::WaitingApproval
            | WorkflowRunNodeStatus::WaitingChildren
            | WorkflowRunNodeStatus::Failed
            | WorkflowRunNodeStatus::Stale
    )
}

impl WorkflowEngineService<'_> {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn persist_circuit_breaker_trip(
        &self,
        conn: &Connection,
        run: &WorkflowRunRecord,
        from_member_id: Option<i64>,
        to_member_id: i64,
        trip_reason: &'static str,
        pair_key: &str,
        max_rounds: i64,
    ) -> Result<(), CommandError> {
        let now_ms = current_epoch_millis()?;
        let detail = load_run_detail(conn, run.id)?;
        if detail.run.status == WorkflowRunStatus::Completed {
            let last_node_id = detail
                .nodes
                .iter()
                .rev()
                .find(|n| n.status != WorkflowRunNodeStatus::Skipped)
                .map(|n| n.node_id.clone());
            let tx = crate::db::transaction::begin_immediate_transaction(conn)
                .map_err(persistence_err)?;
            let repo = WorkflowRunRepository::new(&tx);
            let draft = RunEventDraft::sanitized(
                &detail.run,
                last_node_id,
                WorkflowRunEventType::CircuitBreakerTripped,
                detail.run.directive_rounds_used,
                0,
                json!({
                    "tripReason": trip_reason,
                    "waitingReason": "directive_circuit_breaker",
                    "roundsUsed": detail.run.directive_rounds_used,
                    "maxDispatchRounds": max_rounds,
                    "pair": pair_key,
                    "consecutivePairRounds": detail.run.consecutive_pair_rounds,
                    "fromMemberId": from_member_id,
                    "toMemberId": to_member_id,
                }),
                now_ms,
            );
            let persisted = repo
                .append_event(&draft.to_new_record())
                .map_err(persistence_err)?;
            let _ = crate::features::issue::progress_sync::sync_workflow_progress_in_transaction(
                &tx,
                run.id,
                std::slice::from_ref(&persisted),
                now_ms,
            )?;
            tx.commit().map_err(persistence_err)?;

            let fresh_run = load_run_detail(conn, run.id)?.run;
            let app = self.runtime.app_handle();
            emit_workflow_progress_event(app, Some(self.runtime), &persisted);
            emit_workflow_run_updated(app, Some(self.runtime), &fresh_run);
            emit_workflow_issue_timeline_changed(app, fresh_run.issue_id, None);
            self.runtime.notify_outbox_worker();
            return Ok(());
        }
        let mut node = detail
            .run
            .active_node_id
            .as_deref()
            .and_then(|nid| {
                detail
                    .nodes
                    .iter()
                    .find(|n| n.node_id == nid && is_circuit_breaker_parkable(n.status))
            })
            .or_else(|| {
                detail
                    .nodes
                    .iter()
                    .find(|n| is_circuit_breaker_parkable(n.status))
            })
            .cloned()
            .ok_or_else(|| {
                validation_err(
                    "workflowInvalidRunState",
                    "Cannot park workflow run for circuit breaker without an unfinished node.",
                )
            })?;

        let tx =
            crate::db::transaction::begin_immediate_transaction(conn).map_err(persistence_err)?;
        let repo = WorkflowRunRepository::new(&tx);

        tx.execute(
            "UPDATE workflow_runs SET status = ?1, active_node_id = ?2, finished_at = NULL, updated_at = ?3 WHERE id = ?4",
            params![
                WorkflowRunStatus::WaitingApproval.as_db_str(),
                node.node_id,
                now_ms,
                run.id
            ],
        )
        .map_err(persistence_err)?;

        node.status = WorkflowRunNodeStatus::WaitingApproval;
        node.waiting_reason = Some("directive_circuit_breaker".to_string());
        node.updated_at = now_ms;
        let updated_node = repo
            .update_node(&WorkflowRunNodeUpdate::from_node(&node, now_ms))
            .map_err(persistence_err)?;

        let draft = RunEventDraft::sanitized(
            &detail.run,
            Some(updated_node.node_id.clone()),
            WorkflowRunEventType::CircuitBreakerTripped,
            detail.run.directive_rounds_used,
            0,
            json!({
                "tripReason": trip_reason,
                "waitingReason": "directive_circuit_breaker",
                "roundsUsed": detail.run.directive_rounds_used,
                "maxDispatchRounds": max_rounds,
                "pair": pair_key,
                "consecutivePairRounds": detail.run.consecutive_pair_rounds,
                "fromMemberId": from_member_id,
                "toMemberId": to_member_id,
            }),
            now_ms,
        );
        let persisted = repo
            .append_event(&draft.to_new_record())
            .map_err(persistence_err)?;
        let _ = crate::features::issue::progress_sync::sync_workflow_progress_in_transaction(
            &tx,
            run.id,
            std::slice::from_ref(&persisted),
            now_ms,
        )?;
        tx.commit().map_err(persistence_err)?;

        if updated_node.attempt > 0 {
            let _ = crate::features::workflow::telemetry::collector::record_attempt_telemetry(
                conn,
                self.runtime.tool_counter(),
                crate::features::workflow::telemetry::collector::RecordNodeAttemptTelemetryInput {
                    run_id: run.id,
                    node_id: updated_node.node_id.clone(),
                    attempt: updated_node.attempt,
                    session_id: updated_node.session_id,
                    team_member_id: updated_node.team_member_id,
                    agent_type: updated_node
                        .agent_type_snapshot
                        .as_ref()
                        .map(|t| t.as_db_str().to_string()),
                    rework_triggered: 0,
                    rework_reason: None,
                    outcome: crate::types::workflow_eval::TelemetryOutcome::WaitingApproval,
                    started_at: updated_node.started_at.unwrap_or(now_ms),
                    finished_at: updated_node.finished_at.unwrap_or(now_ms),
                },
            );
        }

        let fresh_run = load_run_detail(conn, run.id)?.run;
        let app = self.runtime.app_handle();
        emit_workflow_progress_event(app, Some(self.runtime), &persisted);
        emit_workflow_node_updated(app, Some(self.runtime), &fresh_run, &updated_node);
        emit_workflow_run_updated(app, Some(self.runtime), &fresh_run);
        emit_workflow_issue_timeline_changed(app, fresh_run.issue_id, None);
        self.runtime.notify_outbox_worker();
        Ok(())
    }
}
