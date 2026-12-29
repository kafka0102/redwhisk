use rusqlite::{params, Connection, OptionalExtension};

use super::run_eval::{db_err, get_run_eval_by_id, val_err};
use super::run_eval_anchor::{
    build_anchor_position_info, default_instruction_already_satisfied,
    default_trigger_reason_for_kind, field_key_for_kind, field_label_for_kind,
    impact_info_for_kind, insert_snippet_at_anchor, parse_instruction_anchors,
    pick_default_instruction_suffix, resolve_anchor_option,
};
use crate::db::workflow_node_codec::{decode_workflow_nodes, encode_workflow_nodes};
use crate::types::errors::CommandError;
use crate::types::workflow::WorkflowNodeConfig;
use crate::types::workflow_eval::{
    RunEvalRecommendation, RunEvalRecommendationKind, RunEvalRecommendationPreview,
    WorkflowRunEvalRecord,
};

fn load_eval_and_rec(
    conn: &Connection,
    eval_id: i64,
    recommendation_id: &str,
) -> Result<(WorkflowRunEvalRecord, usize), CommandError> {
    let eval = get_run_eval_by_id(conn, eval_id)?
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
    Ok((eval, rec_idx))
}

fn load_workflow_template(
    conn: &Connection,
    workflow_definition_id: i64,
) -> Result<(String, Vec<WorkflowNodeConfig>), CommandError> {
    let (name, nodes_json): (String, String) = conn
        .query_row(
            "SELECT name, nodes_json FROM workflow_definitions WHERE id = ?1 AND del = 0",
            params![workflow_definition_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| db_err("Failed to load workflow template", e))?
        .ok_or_else(|| {
            val_err(
                "workflowDefinitionNotFound",
                "Target workflow definition was not found.",
            )
        })?;
    let nodes = decode_workflow_nodes(&nodes_json)
        .map_err(|e| db_err("Failed to decode workflow nodes", e))?;
    Ok((name, nodes))
}

fn payload_non_empty_str<'a>(rec: &'a RunEvalRecommendation, key: &str) -> Option<&'a str> {
    rec.payload
        .get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub fn preview_run_eval_recommendation(
    conn: &Connection,
    eval_id: i64,
    recommendation_id: &str,
    anchor_id: Option<&str>,
    instruction_text: Option<&str>,
) -> Result<RunEvalRecommendationPreview, CommandError> {
    let (eval, rec_idx) = load_eval_and_rec(conn, eval_id, recommendation_id)?;
    let rec = &eval.recommendations[rec_idx];
    let field_key = payload_non_empty_str(rec, "fieldKey")
        .unwrap_or_else(|| field_key_for_kind(rec.kind))
        .to_string();
    let field_label = payload_non_empty_str(rec, "fieldLabel")
        .unwrap_or_else(|| field_label_for_kind(rec.kind))
        .to_string();
    let trigger_reason = payload_non_empty_str(rec, "triggerReason")
        .unwrap_or_else(|| default_trigger_reason_for_kind(rec.kind))
        .to_string();
    let (impact_key, impact_note) = impact_info_for_kind(rec.kind);

    match rec.kind {
        RunEvalRecommendationKind::IncreaseMaxReworks
        | RunEvalRecommendationKind::EnableRequireConfirmAfter
        | RunEvalRecommendationKind::AppendNodeInstruction => {
            let target_node_id = rec.target_node_id.as_deref().ok_or_else(|| {
                val_err("workflowNodeNotFound", "Recommendation has no target node.")
            })?;
            let (workflow_name, nodes) = load_workflow_template(conn, eval.workflow_definition_id)?;
            let node = nodes
                .iter()
                .find(|n| n.id == target_node_id)
                .ok_or_else(|| {
                    val_err(
                        "workflowNodeNotFound",
                        "Target workflow node no longer exists in template.",
                    )
                })?;
            let target_node_name = payload_non_empty_str(rec, "nodeName")
                .unwrap_or(&node.name)
                .to_string();

            let (
                position_key,
                position_reason,
                before_value,
                after_value,
                selected_anchor_id,
                anchor_options,
                default_snippet,
                already_satisfied,
            ) = match rec.kind {
                RunEvalRecommendationKind::IncreaseMaxReworks => {
                    let next_val = rec
                        .payload
                        .get("maxReworks")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(2)
                        .clamp(1, 5);
                    let after_num = node.max_reworks.max(next_val);
                    (
                        "field_update",
                        "Updates template node maxReworks field directly".to_string(),
                        node.max_reworks.to_string(),
                        after_num.to_string(),
                        None,
                        Vec::new(),
                        None,
                        node.max_reworks >= next_val,
                    )
                }
                RunEvalRecommendationKind::EnableRequireConfirmAfter => (
                    "field_update",
                    "Updates template node requireConfirmAfter field directly".to_string(),
                    node.require_confirm_after.to_string(),
                    "true".to_string(),
                    None,
                    Vec::new(),
                    None,
                    node.require_confirm_after,
                ),
                RunEvalRecommendationKind::AppendNodeInstruction => {
                    let options = parse_instruction_anchors(&node.instruction);
                    let selected = resolve_anchor_option(&options, anchor_id)?;
                    let fallback_suffix = pick_default_instruction_suffix(&node.instruction);
                    let default_snip = rec
                        .payload
                        .get("instructionSuffix")
                        .and_then(|v| v.as_str())
                        .unwrap_or(fallback_suffix)
                        .trim()
                        .to_string();
                    let effective_snippet = instruction_text
                        .map(str::trim)
                        .unwrap_or(default_snip.as_str());
                    let equiv_satisfied = instruction_text.is_none()
                        && default_instruction_already_satisfied(&node.instruction, &default_snip);
                    let (after_val, satisfied) = if effective_snippet.is_empty() {
                        (node.instruction.clone(), false)
                    } else if equiv_satisfied {
                        (node.instruction.clone(), true)
                    } else {
                        let (updated, inserted) = insert_snippet_at_anchor(
                            &node.instruction,
                            effective_snippet,
                            &selected.id,
                        )?;
                        (updated, !inserted)
                    };
                    let (pos_key, pos_reason) = build_anchor_position_info(selected);
                    (
                        pos_key,
                        pos_reason,
                        node.instruction.clone(),
                        after_val,
                        Some(selected.id.clone()),
                        options,
                        Some(default_snip),
                        satisfied,
                    )
                }
                RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds => unreachable!(),
            };

            Ok(RunEvalRecommendationPreview {
                eval_id: eval.id,
                recommendation_id: rec.id.clone(),
                kind: rec.kind,
                workflow_name,
                target_node_id: Some(target_node_id.to_string()),
                target_node_name: Some(target_node_name),
                target_team_id: None,
                target_team_name: None,
                field_key,
                field_label,
                trigger_reason,
                position_key: position_key.to_string(),
                position_reason,
                impact_key: impact_key.to_string(),
                impact_note: impact_note.to_string(),
                before_value,
                after_value,
                selected_anchor_id,
                anchor_options,
                default_snippet,
                already_satisfied,
                applied: rec.applied,
            })
        }
        RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds => {
            let team_id = rec.target_team_id.ok_or_else(|| {
                val_err("agentTeamNotFound", "Recommendation has no target team.")
            })?;
            let (team_name, current_rounds): (String, i64) = conn
                .query_row(
                    "SELECT name, max_dispatch_rounds FROM agent_teams WHERE id = ?1 AND del = 0",
                    params![team_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| db_err("Failed to load agent team template", e))?
                .ok_or_else(|| val_err("agentTeamNotFound", "Target agent team was not found."))?;
            let workflow_name: String = conn
                .query_row(
                    "SELECT name FROM workflow_definitions WHERE id = ?1 AND del = 0",
                    params![eval.workflow_definition_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| db_err("Failed to load workflow name", e))?
                .unwrap_or_default();
            let next_rounds = rec
                .payload
                .get("maxDispatchRounds")
                .and_then(|v| v.as_i64())
                .unwrap_or(8)
                .clamp(1, 20);
            let effective_next = current_rounds.max(next_rounds);
            Ok(RunEvalRecommendationPreview {
                eval_id: eval.id,
                recommendation_id: rec.id.clone(),
                kind: rec.kind,
                workflow_name,
                target_node_id: None,
                target_node_name: None,
                target_team_id: Some(team_id),
                target_team_name: Some(team_name),
                field_key,
                field_label,
                trigger_reason,
                position_key: "field_update".to_string(),
                position_reason: "Updates team template maxDispatchRounds field directly"
                    .to_string(),
                impact_key: impact_key.to_string(),
                impact_note: impact_note.to_string(),
                before_value: current_rounds.to_string(),
                after_value: effective_next.to_string(),
                selected_anchor_id: None,
                anchor_options: Vec::new(),
                default_snippet: None,
                already_satisfied: current_rounds >= next_rounds,
                applied: rec.applied,
            })
        }
    }
}

pub fn apply_run_eval_recommendation(
    conn: &Connection,
    eval_id: i64,
    recommendation_id: &str,
    anchor_id: Option<&str>,
    instruction_text: Option<&str>,
    now_ms: i64,
) -> Result<WorkflowRunEvalRecord, CommandError> {
    let (mut eval, rec_idx) = load_eval_and_rec(conn, eval_id, recommendation_id)?;
    if eval.recommendations[rec_idx].applied {
        return Err(val_err(
            "runEvalRecommendationAlreadyApplied",
            "This RunEval recommendation has already been applied.",
        ));
    }

    let rec = eval.recommendations[rec_idx].clone();
    let tx = crate::db::transaction::begin_immediate_transaction(conn)
        .map_err(|e| db_err("Failed to start recommendation transaction", e))?;
    match rec.kind {
        RunEvalRecommendationKind::IncreaseMaxReworks
        | RunEvalRecommendationKind::EnableRequireConfirmAfter
        | RunEvalRecommendationKind::AppendNodeInstruction => {
            let target_node_id = rec.target_node_id.as_deref().ok_or_else(|| {
                val_err("workflowNodeNotFound", "Recommendation has no target node.")
            })?;
            let (_, mut nodes) = load_workflow_template(&tx, eval.workflow_definition_id)?;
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
                    let fallback_suffix = pick_default_instruction_suffix(&node.instruction);
                    let raw_snippet = instruction_text.unwrap_or_else(|| {
                        rec.payload
                            .get("instructionSuffix")
                            .and_then(|v| v.as_str())
                            .unwrap_or(fallback_suffix)
                    });
                    let snippet = raw_snippet.trim();
                    if snippet.is_empty() {
                        return Err(val_err(
                            "runEvalInstructionSnippetEmpty",
                            "Instruction snippet must not be empty.",
                        ));
                    }
                    let options = parse_instruction_anchors(&node.instruction);
                    let selected = resolve_anchor_option(&options, anchor_id)?;
                    if !(instruction_text.is_none()
                        && default_instruction_already_satisfied(&node.instruction, snippet))
                    {
                        let (updated, _) =
                            insert_snippet_at_anchor(&node.instruction, snippet, &selected.id)?;
                        node.instruction = updated;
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
            let current_rounds: i64 = tx
                .query_row(
                    "SELECT max_dispatch_rounds FROM agent_teams WHERE id = ?1 AND del = 0",
                    params![team_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| db_err("Failed to load agent team template", e))?
                .ok_or_else(|| val_err("agentTeamNotFound", "Target agent team was not found."))?;
            let next_rounds = rec
                .payload
                .get("maxDispatchRounds")
                .and_then(|v| v.as_i64())
                .unwrap_or(8)
                .clamp(1, 20);
            let effective_next = current_rounds.max(next_rounds);
            let affected = tx
                .execute(
                    "UPDATE agent_teams SET max_dispatch_rounds = ?1, updated_at = ?2 WHERE id = ?3 AND del = 0",
                    params![effective_next, now_ms, team_id],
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
