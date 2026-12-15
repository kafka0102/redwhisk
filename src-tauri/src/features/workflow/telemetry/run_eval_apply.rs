use rusqlite::{params, Connection, OptionalExtension};

use super::run_eval::{db_err, get_run_eval_by_id, val_err};
use crate::db::workflow_node_codec::{decode_workflow_nodes, encode_workflow_nodes};
use crate::types::errors::CommandError;
use crate::types::workflow_eval::{RunEvalRecommendationKind, WorkflowRunEvalRecord};

pub fn apply_run_eval_recommendation(
    conn: &Connection,
    eval_id: i64,
    recommendation_id: &str,
    now_ms: i64,
) -> Result<WorkflowRunEvalRecord, CommandError> {
    let mut eval = get_run_eval_by_id(conn, eval_id)?
        .ok_or_else(|| val_err("runEvalNotFound", "RunEval record was not found."))?;
    let rec_idx = eval
        .recommendations
        .iter()
        .position(|r| r.id == recommendation_id)
        .ok_or_else(|| {
            val_err(
                "runEvalRecommendationNotFound",
                "RunEval recommendation was not found.",
            )
        })?;
    if eval.recommendations[rec_idx].applied {
        return Err(val_err(
            "runEvalRecommendationAlreadyApplied",
            "This RunEval recommendation has already been applied.",
        ));
    }

    let rec = eval.recommendations[rec_idx].clone();
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| db_err("Failed to start recommendation transaction", e))?;
    match rec.kind {
        RunEvalRecommendationKind::IncreaseMaxReworks
        | RunEvalRecommendationKind::EnableRequireConfirmAfter
        | RunEvalRecommendationKind::AppendNodeInstruction => {
            let target_node_id = rec.target_node_id.as_deref().ok_or_else(|| {
                val_err("workflowNodeNotFound", "Recommendation has no target node.")
            })?;
            let nodes_json: String = tx
                .query_row(
                    "SELECT nodes_json FROM workflow_definitions WHERE id = ?1 AND del = 0",
                    params![eval.workflow_definition_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| db_err("Failed to load workflow template", e))?
                .ok_or_else(|| {
                    val_err(
                        "workflowDefinitionNotFound",
                        "Target workflow definition was not found.",
                    )
                })?;
            let mut nodes = decode_workflow_nodes(&nodes_json)
                .map_err(|e| db_err("Failed to decode workflow nodes", e))?;
            let node = nodes
                .iter_mut()
                .find(|n| n.id == target_node_id)
                .ok_or_else(|| {
                    val_err(
                        "workflowNodeNotFound",
                        "Target workflow node no longer exists in template.",
                    )
                })?;
            match rec.kind {
                RunEvalRecommendationKind::IncreaseMaxReworks => {
                    let next_val = rec
                        .payload
                        .get("maxReworks")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(2)
                        .clamp(1, 5);
                    node.max_reworks = node.max_reworks.max(next_val);
                }
                RunEvalRecommendationKind::EnableRequireConfirmAfter => {
                    node.require_confirm_after = true;
                }
                RunEvalRecommendationKind::AppendNodeInstruction => {
                    let suffix = rec
                        .payload
                        .get("instructionSuffix")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    if !suffix.is_empty() && !node.instruction.contains(suffix) {
                        if node.instruction.trim().is_empty() {
                            node.instruction = suffix.to_string();
                        } else {
                            node.instruction = format!("{}\n{suffix}", node.instruction.trim_end());
                        }
                    }
                }
                RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds => {}
            }
            let updated_nodes_json = encode_workflow_nodes(&nodes)
                .map_err(|e| db_err("Failed to encode updated workflow nodes", e))?;
            tx.execute(
                "UPDATE workflow_definitions SET nodes_json = ?1, updated_at = ?2 WHERE id = ?3 AND del = 0",
                params![updated_nodes_json, now_ms, eval.workflow_definition_id],
            )
            .map_err(|e| db_err("Failed to update workflow template", e))?;
        }
        RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds => {
            let team_id = rec.target_team_id.ok_or_else(|| {
                val_err("agentTeamNotFound", "Recommendation has no target team.")
            })?;
            let next_rounds = rec
                .payload
                .get("maxDispatchRounds")
                .and_then(|v| v.as_i64())
                .unwrap_or(8)
                .clamp(1, 20);
            let affected = tx
                .execute(
                    "UPDATE agent_teams SET max_dispatch_rounds = ?1, updated_at = ?2 WHERE id = ?3 AND del = 0",
                    params![next_rounds, now_ms, team_id],
                )
                .map_err(|e| db_err("Failed to update agent team max_dispatch_rounds", e))?;
            if affected == 0 {
                return Err(val_err(
                    "agentTeamNotFound",
                    "Target agent team was not found.",
                ));
            }
        }
    }

    eval.recommendations[rec_idx].applied = true;
    eval.recommendations[rec_idx].applied_at = Some(now_ms);
    let updated_recs_json = serde_json::to_string(&eval.recommendations)
        .map_err(|e| db_err("Failed to encode recommendations", e))?;
    tx.execute(
        "UPDATE workflow_run_evals SET recommendations_json = ?1 WHERE id = ?2",
        params![updated_recs_json, eval.id],
    )
    .map_err(|e| db_err("Failed to mark recommendation applied", e))?;
    tx.commit()
        .map_err(|e| db_err("Failed to commit recommendation transaction", e))?;

    Ok(eval)
}
