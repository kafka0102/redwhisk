use std::collections::{BTreeSet, HashSet};
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use super::retro_aggregator::{is_high_friction_telemetry, query_session_log_paths};
use super::retro_evidence::{read_bounded_sanitized_log_lines, EvidenceAggregator};
use super::run_eval::db_err;
use super::run_eval_scoring::RunEvalEventRow;
use crate::types::agent_team::ToolPermission;
use crate::types::errors::CommandError;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{
    RetroDimensionBucket, RunEvalRetroAdvice, RunManualRetroCandidate, RunManualRetroCandidateMode,
    RunRetroEvidenceSummary, WorkflowRunNodeTelemetryRecord,
};
use crate::types::workflow_run::{
    WorkflowRunDetail, WorkflowRunEventType, WorkflowRunNodeRecord, WorkflowRunNodeStatus,
};

pub(super) struct SessionResumeReadiness {
    pub can_resume: bool,
    pub cannot_resume_reason: Option<String>,
    pub provider_session_id: Option<String>,
}

pub(super) fn compute_run_eval_retro_advice(
    conn: &Connection,
    detail: &WorkflowRunDetail,
    events: &[RunEvalEventRow],
    telemetry: &[WorkflowRunNodeTelemetryRecord],
) -> Result<RunEvalRetroAdvice, CommandError> {
    Ok(build_retro_advice_and_evidence(conn, detail, events, telemetry)?.0)
}

pub(super) fn build_retro_advice_and_evidence(
    conn: &Connection,
    detail: &WorkflowRunDetail,
    events: &[RunEvalEventRow],
    telemetry: &[WorkflowRunNodeTelemetryRecord],
) -> Result<(RunEvalRetroAdvice, Vec<RetroDimensionBucket>), CommandError> {
    let high_friction_rows: Vec<&WorkflowRunNodeTelemetryRecord> = telemetry
        .iter()
        .filter(|row| is_high_friction_telemetry(row))
        .collect();
    let high_friction_sids: BTreeSet<i64> = high_friction_rows
        .iter()
        .filter_map(|row| row.session_id)
        .collect();

    let has_circuit_breaker = events
        .iter()
        .any(|ev| ev.event_type == WorkflowRunEventType::CircuitBreakerTripped);
    let has_node_failed = events
        .iter()
        .any(|ev| ev.event_type == WorkflowRunEventType::NodeFailed);
    let has_rework = events
        .iter()
        .any(|ev| ev.event_type == WorkflowRunEventType::Rework);
    let has_anomaly_event = has_circuit_breaker || has_node_failed || has_rework;

    let should_recommend = !high_friction_rows.is_empty() || has_anomaly_event;
    let high_friction_session_count = high_friction_sids.len() as i64;
    let (reason_code, reason) = if has_circuit_breaker {
        (
            "circuit_breaker_tripped".to_string(),
            "Circuit breaker tripped during this run; targeted retro recommended.".to_string(),
        )
    } else if has_node_failed {
        (
            "node_failed".to_string(),
            "One or more nodes failed during this run; targeted retro recommended.".to_string(),
        )
    } else if has_rework {
        (
            "rework_triggered".to_string(),
            "Rework occurred during this run; targeted retro recommended.".to_string(),
        )
    } else if !high_friction_rows.is_empty() {
        (
            "high_friction_detected".to_string(),
            format!(
                "{high_friction_session_count} high-friction session(s) detected; targeted retro recommended."
            ),
        )
    } else {
        (
            "clean_run".to_string(),
            "Run completed cleanly with no high-friction signals.".to_string(),
        )
    };

    let buckets = if should_recommend {
        let mut aggregator = EvidenceAggregator::default();
        for row in &high_friction_rows {
            aggregator.ingest_telemetry_row(row);
        }
        // Only read bounded sanitized logs for high-friction sessions; never query clean sessions.
        for &sid in &high_friction_sids {
            let paths = query_session_log_paths(conn, sid)?;
            for path_str in paths {
                let lines = read_bounded_sanitized_log_lines(Path::new(&path_str));
                for line in lines {
                    aggregator.ingest_log_line(sid, &[detail.run.id], &line);
                }
            }
        }
        aggregator.into_buckets()
    } else {
        Vec::new()
    };
    let evidence_summary_by_dim = buckets
        .iter()
        .filter(|b| b.evidence_count > 0)
        .map(|b| RunRetroEvidenceSummary {
            dimension: b.dimension,
            count: b.evidence_count,
        })
        .collect();

    let candidates = build_candidates(conn, detail, telemetry)?;
    let recommended_target_id = candidates
        .iter()
        .find(|c| c.is_recommended)
        .map(|c| c.target_id.clone());

    let advice = RunEvalRetroAdvice {
        should_recommend,
        reason_code,
        reason,
        high_friction_session_count,
        evidence_summary_by_dim,
        recommended_target_id,
        candidates,
    };
    Ok((advice, buckets))
}

fn active_agent_nodes(detail: &WorkflowRunDetail) -> Vec<&WorkflowRunNodeRecord> {
    detail
        .nodes
        .iter()
        .filter(|n| {
            n.node_type == WorkflowNodeType::Agent && n.status != WorkflowRunNodeStatus::Skipped
        })
        .collect()
}

fn select_primary_dev_node<'a>(detail: &'a WorkflowRunDetail) -> Option<&'a WorkflowRunNodeRecord> {
    let active_agents = active_agent_nodes(detail);
    if active_agents.is_empty() {
        return None;
    }

    let reject_targets: HashSet<&str> = detail
        .nodes
        .iter()
        .filter(|n| n.status != WorkflowRunNodeStatus::Skipped)
        .filter_map(|n| n.reject_to_node_id.as_deref())
        .collect();
    if let Some(node) = active_agents
        .iter()
        .copied()
        .find(|n| reject_targets.contains(n.node_id.as_str()))
    {
        return Some(node);
    }

    if let Some(node) = active_agents.iter().copied().find(|n| {
        n.team_member_id.is_some_and(|mid| {
            detail.run.snapshot.execution.members.iter().any(|m| {
                m.member.id == mid && m.member.tool_permission == ToolPermission::ReadWrite
            })
        })
    }) {
        return Some(node);
    }

    active_agents.last().copied()
}

fn collect_node_attempts(
    node: &WorkflowRunNodeRecord,
    telemetry: &[WorkflowRunNodeTelemetryRecord],
) -> Vec<(i64, Option<i64>)> {
    let mut attempts: Vec<(i64, Option<i64>)> = telemetry
        .iter()
        .filter(|t| t.node_id == node.node_id)
        .map(|t| (t.attempt, t.session_id))
        .collect();
    let node_pair = (node.attempt.max(1), node.session_id);
    if !attempts.iter().any(|p| p == &node_pair) {
        attempts.push(node_pair);
    }
    attempts.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    attempts.dedup();
    attempts
}

pub(super) fn member_name_for_node(
    detail: &WorkflowRunDetail,
    node: &WorkflowRunNodeRecord,
) -> String {
    if let Some(name) = node
        .member_name_snapshot
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return name.to_string();
    }
    if let Some(mid) = node.team_member_id {
        if let Some(snap) = detail
            .run
            .snapshot
            .execution
            .members
            .iter()
            .find(|m| m.member.id == mid)
        {
            return snap.member.name.clone();
        }
    }
    String::new()
}

fn build_resume_candidate(
    conn: &Connection,
    detail: &WorkflowRunDetail,
    node: &WorkflowRunNodeRecord,
    attempt: i64,
    session_id: Option<i64>,
    is_recommended: bool,
) -> Result<RunManualRetroCandidate, CommandError> {
    let readiness = inspect_session_resume_readiness(conn, detail.run.issue_id, session_id)?;
    let sid_tag = session_id.map_or_else(|| "none".to_string(), |s| s.to_string());
    Ok(RunManualRetroCandidate {
        target_id: format!("resume:{}:{attempt}:{sid_tag}", node.node_id),
        node_id: node.node_id.clone(),
        node_name: node.name.clone(),
        member_id: node.team_member_id,
        member_name: member_name_for_node(detail, node),
        attempt: Some(attempt),
        session_id,
        provider_session_id: readiness.provider_session_id,
        mode: RunManualRetroCandidateMode::Resume,
        can_resume: readiness.can_resume,
        cannot_resume_reason: readiness.cannot_resume_reason,
        is_recommended,
    })
}

fn build_candidates(
    conn: &Connection,
    detail: &WorkflowRunDetail,
    telemetry: &[WorkflowRunNodeTelemetryRecord],
) -> Result<Vec<RunManualRetroCandidate>, CommandError> {
    let active_agents = active_agent_nodes(detail);
    let primary = select_primary_dev_node(detail);
    let mut out = Vec::new();

    if let Some(primary_node) = primary {
        let attempts = collect_node_attempts(primary_node, telemetry);
        let (latest_attempt, latest_sid) = attempts[0];
        out.push(build_resume_candidate(
            conn,
            detail,
            primary_node,
            latest_attempt,
            latest_sid,
            true,
        )?);
        out.push(RunManualRetroCandidate {
            target_id: format!("new:{}", primary_node.node_id),
            node_id: primary_node.node_id.clone(),
            node_name: primary_node.name.clone(),
            member_id: primary_node.team_member_id,
            member_name: member_name_for_node(detail, primary_node),
            attempt: None,
            session_id: None,
            provider_session_id: None,
            mode: RunManualRetroCandidateMode::New,
            can_resume: false,
            cannot_resume_reason: None,
            is_recommended: false,
        });
        let mut seen_sids: HashSet<i64> = latest_sid.into_iter().collect();
        for (attempt, sid) in attempts.into_iter().skip(1) {
            if let Some(s) = sid {
                if !seen_sids.insert(s) {
                    continue;
                }
            }
            out.push(build_resume_candidate(
                conn,
                detail,
                primary_node,
                attempt,
                sid,
                false,
            )?);
        }
    }

    for node in active_agents {
        if primary.is_some_and(|p| p.node_id == node.node_id) {
            continue;
        }
        let attempts = collect_node_attempts(node, telemetry);
        let mut seen_sids = HashSet::new();
        for (attempt, sid) in attempts {
            if let Some(s) = sid {
                if !seen_sids.insert(s) {
                    continue;
                }
            }
            out.push(build_resume_candidate(
                conn, detail, node, attempt, sid, false,
            )?);
        }
    }

    Ok(out)
}

pub(super) fn inspect_session_resume_readiness(
    conn: &Connection,
    fallback_issue_id: i64,
    session_id: Option<i64>,
) -> Result<SessionResumeReadiness, CommandError> {
    let Some(sid) = session_id else {
        return Ok(SessionResumeReadiness {
            can_resume: false,
            cannot_resume_reason: Some("missing_session".to_string()),
            provider_session_id: None,
        });
    };
    let row: Option<(Option<String>, Option<String>, String, Option<i64>, String)> = conn
        .query_row(
            "SELECT provider_session_id, workspace_path, working_dir, issue_id, display_mode
             FROM agent_sessions WHERE id = ?1 AND del = 0",
            params![sid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(|e| db_err("Failed to query session readiness", e))?;
    let Some((raw_provider_sid, workspace_path, working_dir, session_issue_id, display_mode)) = row
    else {
        return Ok(SessionResumeReadiness {
            can_resume: false,
            cannot_resume_reason: Some("missing_session".to_string()),
            provider_session_id: None,
        });
    };
    let provider_session_id = raw_provider_sid
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if provider_session_id.is_none() {
        return Ok(SessionResumeReadiness {
            can_resume: false,
            cannot_resume_reason: Some("missing_provider_session_id".to_string()),
            provider_session_id: None,
        });
    }
    if display_mode != "json" {
        return Ok(SessionResumeReadiness {
            can_resume: false,
            cannot_resume_reason: Some("non_json_display_mode".to_string()),
            provider_session_id,
        });
    }
    let cwd = workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| working_dir.trim());
    if !Path::new(cwd).is_dir() {
        return Ok(SessionResumeReadiness {
            can_resume: false,
            cannot_resume_reason: Some("workspace_missing".to_string()),
            provider_session_id,
        });
    }
    let issue_id = session_issue_id.unwrap_or(fallback_issue_id);
    let issue_status: Option<String> = conn
        .query_row(
            "SELECT status FROM issues WHERE id = ?1",
            params![issue_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| db_err("Failed to query issue status for retro resume", e))?;
    if !matches!(issue_status.as_deref(), Some("running" | "review")) {
        return Ok(SessionResumeReadiness {
            can_resume: false,
            cannot_resume_reason: Some("issue_not_resumable".to_string()),
            provider_session_id,
        });
    }
    Ok(SessionResumeReadiness {
        can_resume: true,
        cannot_resume_reason: None,
        provider_session_id,
    })
}
