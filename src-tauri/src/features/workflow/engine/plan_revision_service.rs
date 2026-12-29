use serde_json::json;

use crate::db::workflow_plan_revision_repository::{
    NewPlanRevisionInput, WorkflowPlanRevisionRepository,
};
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::errors::CommandError;
use crate::types::workflow_directive::{
    DecideWorkflowPlanRevisionInput, DecideWorkflowPlanRevisionResponse, PlanRevisionOperation,
    PlanRevisionStatus, WorkflowPlanRevisionRecord,
};
use crate::types::workflow_run::{WorkflowRunEventType, WorkflowRunStatus};

use super::effects::RunEventDraft;
use super::plan_revision_apply::apply_operations_to_plan;
use super::runtime_events::{
    emit_workflow_issue_timeline_changed, emit_workflow_node_updated, emit_workflow_progress_event,
    emit_workflow_run_updated,
};
use super::runtime_service::WorkflowEngineService;
use super::runtime_support::{
    current_epoch_millis, load_run_detail, open_db, persistence_err, validation_err,
};
use super::sanitize::sanitize_text;

impl WorkflowEngineService<'_> {
    pub fn propose_plan_revision(
        &self,
        run_id: i64,
        proposed_by_member_id: Option<i64>,
        reason: String,
        operations: Vec<PlanRevisionOperation>,
    ) -> Result<WorkflowPlanRevisionRecord, CommandError> {
        let trimmed_reason = reason.trim();
        if trimmed_reason.is_empty() {
            return Err(validation_err(
                "planRevisionReasonRequired",
                "Plan revision reason must not be empty.",
            ));
        }
        if operations.is_empty() {
            return Err(validation_err(
                "planRevisionOperationsRequired",
                "Plan revision must include at least one operation.",
            ));
        }

        let lock = self.runtime.run_lock(run_id);
        let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
        let db = open_db(self.data_dir)?;
        let detail = load_run_detail(&db.connection, run_id)?;
        if detail.run.status == WorkflowRunStatus::Cancelled {
            return Err(validation_err(
                "workflowRunCancelled",
                "Cannot propose a plan revision on a cancelled workflow run.",
            ));
        }

        let now_ms = current_epoch_millis()?;
        let _ = apply_operations_to_plan(&detail.run.snapshot, &detail.nodes, &operations, now_ms)?;

        let proposed_by_name = proposed_by_member_id
            .and_then(|mid| {
                detail
                    .run
                    .snapshot
                    .execution
                    .members
                    .iter()
                    .find(|m| m.member.id == mid)
                    .map(|m| m.member.name.clone())
            })
            .unwrap_or_default();
        let clean_reason = sanitize_text(trimmed_reason);

        let (revision, event) = {
            let tx = db
                .connection
                .unchecked_transaction()
                .map_err(persistence_err)?;
            let rev_repo = WorkflowPlanRevisionRepository::new(&tx);
            let revision = rev_repo
                .create_revision(&NewPlanRevisionInput {
                    run_id: detail.run.id,
                    base_revision: detail.run.revision,
                    proposed_by_member_id,
                    proposed_by_name: &proposed_by_name,
                    reason: &clean_reason,
                    operations: &operations,
                    created_at: now_ms,
                })
                .map_err(persistence_err)?;
            let draft = RunEventDraft::sanitized(
                &detail.run,
                detail.run.active_node_id.clone(),
                WorkflowRunEventType::PlanRevisionProposed,
                0,
                0,
                json!({
                    "revisionId": revision.id,
                    "baseRevision": revision.base_revision,
                    "proposedByMemberId": revision.proposed_by_member_id,
                    "proposedByName": revision.proposed_by_name,
                    "reason": revision.reason,
                    "operationCount": revision.operations.len(),
                }),
                now_ms,
            );
            let event = WorkflowRunRepository::new(&tx)
                .append_event(&draft.to_new_record())
                .map_err(persistence_err)?;
            let _ = crate::features::issue::progress_sync::sync_workflow_progress_in_transaction(
                &tx,
                detail.run.id,
                std::slice::from_ref(&event),
                now_ms,
            )?;
            tx.commit().map_err(persistence_err)?;
            (revision, event)
        };

        let app = self.runtime.app_handle();
        emit_workflow_progress_event(app, Some(self.runtime), &event);
        emit_workflow_run_updated(app, Some(self.runtime), &detail.run);
        emit_workflow_issue_timeline_changed(app, detail.run.issue_id, None);
        self.runtime.notify_outbox_worker();
        Ok(revision)
    }

    pub fn decide_workflow_plan_revision(
        &self,
        input: DecideWorkflowPlanRevisionInput,
    ) -> Result<DecideWorkflowPlanRevisionResponse, CommandError> {
        let db = open_db(self.data_dir)?;
        let initial_rev = WorkflowPlanRevisionRepository::new(&db.connection)
            .find_by_id(input.revision_id)
            .map_err(persistence_err)?
            .ok_or_else(|| {
                validation_err(
                    "planRevisionNotFound",
                    "Workflow plan revision was not found.",
                )
            })?;

        let lock = self.runtime.run_lock(initial_rev.run_id);
        let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
        let now_ms = current_epoch_millis()?;
        let clean_reason = input
            .reason
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(sanitize_text);

        let (updated_rev, updated_detail, persisted_event, prev_nodes) = {
            let tx = db
                .connection
                .unchecked_transaction()
                .map_err(persistence_err)?;
            let rev_repo = WorkflowPlanRevisionRepository::new(&tx);
            let run_repo = WorkflowRunRepository::new(&tx);

            let rev = rev_repo
                .find_by_id(input.revision_id)
                .map_err(persistence_err)?
                .ok_or_else(|| {
                    validation_err(
                        "planRevisionNotFound",
                        "Workflow plan revision was not found.",
                    )
                })?;
            if rev.status != PlanRevisionStatus::PendingApproval {
                return Err(validation_err(
                    "planRevisionAlreadyDecided",
                    "Workflow plan revision has already been decided.",
                ));
            }
            let detail = load_run_detail(&tx, rev.run_id)?;
            if detail.run.status == WorkflowRunStatus::Cancelled {
                return Err(validation_err(
                    "workflowRunCancelled",
                    "Cannot decide a plan revision on a cancelled workflow run.",
                ));
            }

            if !input.approve {
                let rejected = rev_repo
                    .mark_rejected(rev.id, clean_reason.as_deref(), now_ms)
                    .map_err(persistence_err)?;
                let draft = RunEventDraft::sanitized(
                    &detail.run,
                    detail.run.active_node_id.clone(),
                    WorkflowRunEventType::PlanRevisionRejected,
                    0,
                    0,
                    json!({
                        "revisionId": rejected.id,
                        "baseRevision": rejected.base_revision,
                        "reason": clean_reason,
                    }),
                    now_ms,
                );
                let ev = run_repo
                    .append_event(&draft.to_new_record())
                    .map_err(persistence_err)?;
                let _ =
                    crate::features::issue::progress_sync::sync_workflow_progress_in_transaction(
                        &tx,
                        detail.run.id,
                        std::slice::from_ref(&ev),
                        now_ms,
                    )?;
                let fresh_detail = load_run_detail(&tx, detail.run.id)?;
                tx.commit().map_err(persistence_err)?;
                (rejected, fresh_detail, ev, detail.nodes)
            } else {
                if rev.base_revision != detail.run.revision {
                    return Err(validation_err(
                        "planRevisionStale",
                        "Workflow plan revision is stale because the run revision has changed.",
                    ));
                }
                let plan_diff = apply_operations_to_plan(
                    &detail.run.snapshot,
                    &detail.nodes,
                    &rev.operations,
                    now_ms,
                )?;
                let next_revision = detail.run.revision + 1;

                for inserted in &plan_diff.inserted_nodes {
                    rev_repo
                        .insert_run_node(detail.run.id, inserted)
                        .map_err(persistence_err)?;
                }
                for (node_id, skip_reason) in &plan_diff.skipped_nodes {
                    rev_repo
                        .mark_node_skipped(detail.run.id, node_id, skip_reason, now_ms)
                        .map_err(persistence_err)?;
                }
                for (node_id, member_id, member_name, agent_type) in &plan_diff.rebound_nodes {
                    rev_repo
                        .rebind_node_member(
                            detail.run.id,
                            node_id,
                            *member_id,
                            member_name.as_deref(),
                            agent_type.as_ref().map(|a| a.as_db_str()),
                            now_ms,
                        )
                        .map_err(persistence_err)?;
                }
                for (idx, node) in plan_diff.nodes.iter().enumerate() {
                    rev_repo
                        .update_node_order(detail.run.id, &node.node_id, idx as i64)
                        .map_err(persistence_err)?;
                }

                rev_repo
                    .update_run_snapshot_and_revision(
                        detail.run.id,
                        next_revision,
                        &plan_diff.snapshot,
                        now_ms,
                    )
                    .map_err(persistence_err)?;
                let applied = rev_repo
                    .mark_applied(rev.id, next_revision, clean_reason.as_deref(), now_ms)
                    .map_err(persistence_err)?;
                let fresh_detail = load_run_detail(&tx, detail.run.id)?;
                let draft = RunEventDraft::sanitized(
                    &fresh_detail.run,
                    fresh_detail.run.active_node_id.clone(),
                    WorkflowRunEventType::PlanRevisionApplied,
                    0,
                    0,
                    json!({
                        "revisionId": applied.id,
                        "baseRevision": applied.base_revision,
                        "appliedRevision": next_revision,
                        "reason": clean_reason,
                        "operationCount": applied.operations.len(),
                    }),
                    now_ms,
                );
                let ev = run_repo
                    .append_event(&draft.to_new_record())
                    .map_err(persistence_err)?;
                let _ =
                    crate::features::issue::progress_sync::sync_workflow_progress_in_transaction(
                        &tx,
                        detail.run.id,
                        std::slice::from_ref(&ev),
                        now_ms,
                    )?;
                tx.commit().map_err(persistence_err)?;
                (applied, fresh_detail, ev, detail.nodes)
            }
        };

        let app = self.runtime.app_handle();
        emit_workflow_progress_event(app, Some(self.runtime), &persisted_event);
        for next in &updated_detail.nodes {
            let changed = prev_nodes
                .iter()
                .find(|p| p.node_id == next.node_id)
                .map_or(true, |p| {
                    p.status != next.status
                        || p.node_order != next.node_order
                        || p.team_member_id != next.team_member_id
                });
            if changed {
                emit_workflow_node_updated(app, Some(self.runtime), &updated_detail.run, next);
            }
        }
        emit_workflow_run_updated(app, Some(self.runtime), &updated_detail.run);
        emit_workflow_issue_timeline_changed(app, updated_detail.run.issue_id, None);
        self.runtime.notify_outbox_worker();

        Ok(DecideWorkflowPlanRevisionResponse {
            revision: updated_rev,
            run: updated_detail,
        })
    }

    pub fn list_workflow_plan_revisions(
        &self,
        run_id: i64,
    ) -> Result<Vec<WorkflowPlanRevisionRecord>, CommandError> {
        let db = open_db(self.data_dir)?;
        let _ = load_run_detail(&db.connection, run_id)?;
        WorkflowPlanRevisionRepository::new(&db.connection)
            .list_by_run_id(run_id)
            .map_err(persistence_err)
    }
}
