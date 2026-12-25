use std::path::Path;

use rusqlite::Connection;

use super::collector::list_run_node_telemetry;
use super::retro_deep_dive::resolve_deep_dive_profile_id;
use super::run_eval::{db_err, load_run_eval_events, val_err};
pub(super) use super::run_eval_retro_advice::compute_run_eval_retro_advice;
use super::run_eval_retro_advice::{
    build_retro_advice_and_evidence, inspect_session_resume_readiness, member_name_for_node,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
#[cfg(test)]
use crate::agent::provider_factory::AgentSessionProviderFactory;
#[cfg(not(test))]
use crate::agent::provider_factory::DefaultAgentSessionProviderFactory;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::index::AgentSkillIndex;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::agent_session::AgentSessionService;
use crate::features::workflow::engine::sanitize::redact_secret_text;
use crate::types::agent_session::{
    ResumeAgentSessionInput, SendAgentMessageInput, StartStandaloneAgentSessionInput, WorkspaceMode,
};
use crate::types::errors::CommandError;
use crate::types::workflow_eval::{
    LaunchRunManualRetroInput, LaunchRunManualRetroMode, LaunchRunManualRetroResponse,
    RetroDimensionBucket, RunEvalRetroAdvice,
};
use crate::types::workflow_run::{WorkflowRunDetail, WorkflowRunStatus};

struct TargetSelection {
    node_id: String,
    node_name: String,
    member_id: Option<i64>,
    member_name: String,
    session_id: Option<i64>,
}

fn resolve_target_selection(
    detail: &WorkflowRunDetail,
    advice: &RunEvalRetroAdvice,
    input: &LaunchRunManualRetroInput,
) -> Result<TargetSelection, CommandError> {
    if let Some(tsid) = input.target_session_id {
        let Some(c) = advice.candidates.iter().find(|c| {
            c.session_id == Some(tsid)
                && input
                    .target_node_id
                    .as_deref()
                    .is_none_or(|nid| c.node_id == nid)
        }) else {
            return Err(val_err(
                "retroTargetNotInRun",
                "Target session does not belong to this workflow run.",
            ));
        };
        return Ok(TargetSelection {
            node_id: c.node_id.clone(),
            node_name: c.node_name.clone(),
            member_id: c.member_id,
            member_name: c.member_name.clone(),
            session_id: Some(tsid),
        });
    }

    if let Some(tnid) = input.target_node_id.as_deref() {
        let Some(c) = advice.candidates.iter().find(|c| c.node_id == tnid) else {
            return Err(val_err(
                "retroTargetNotInRun",
                "Target node does not belong to this workflow run.",
            ));
        };
        return Ok(TargetSelection {
            node_id: c.node_id.clone(),
            node_name: c.node_name.clone(),
            member_id: c.member_id,
            member_name: c.member_name.clone(),
            session_id: c.session_id,
        });
    }

    if let Some(c) = advice
        .recommended_target_id
        .as_deref()
        .and_then(|id| advice.candidates.iter().find(|c| c.target_id == id))
    {
        return Ok(TargetSelection {
            node_id: c.node_id.clone(),
            node_name: c.node_name.clone(),
            member_id: c.member_id,
            member_name: c.member_name.clone(),
            session_id: c.session_id,
        });
    }

    let fallback_node = detail.nodes.last();
    Ok(TargetSelection {
        node_id: fallback_node.map_or_else(String::new, |n| n.node_id.clone()),
        node_name: fallback_node.map_or_else(String::new, |n| n.name.clone()),
        member_id: fallback_node.and_then(|n| n.team_member_id),
        member_name: fallback_node.map_or_else(String::new, |n| member_name_for_node(detail, n)),
        session_id: None,
    })
}

fn build_manual_retro_prompt(
    detail: &WorkflowRunDetail,
    target: &TargetSelection,
    buckets: &[RetroDimensionBucket],
) -> String {
    let mut lines = vec![
        format!(
            "Manual Retro for workflow run #{} targeting node '{}' ({}).",
            detail.run.id, target.node_name, target.node_id
        ),
        "Perform read-only analysis first.".to_string(),
        "Output prioritized High/Medium/Low recommendations with concrete evidence and target files before making any edits.".to_string(),
        "Do not modify repository files, AGENTS.md, or scripts until user confirms.".to_string(),
    ];
    let has_evidence = buckets.iter().any(|b| b.evidence_count > 0);
    if has_evidence {
        lines.push("\n## High-friction evidence from prior attempts".to_string());
        for bucket in buckets.iter().filter(|b| b.evidence_count > 0) {
            let dim_name = serde_json::to_string(&bucket.dimension)
                .unwrap_or_default()
                .trim_matches('"')
                .to_string();
            lines.push(format!("\n### {dim_name} ({})", bucket.evidence_count));
            for item in &bucket.items {
                lines.push(format!(
                    "- [{}] target={} | {}",
                    item.pattern_key,
                    item.target_hint,
                    redact_secret_text(&item.summary)
                ));
                for ex in &item.sample_excerpts {
                    lines.push(format!("  > {}", redact_secret_text(ex)));
                }
            }
        }
    }
    redact_secret_text(&lines.join("\n"))
}

fn resolve_member_profile_and_model(
    conn: &Connection,
    detail: &WorkflowRunDetail,
    member_id: Option<i64>,
) -> Result<(i64, Option<String>), CommandError> {
    let snap_member = member_id.and_then(|mid| {
        detail
            .run
            .snapshot
            .execution
            .members
            .iter()
            .find(|m| m.member.id == mid)
    });
    let default_model = snap_member
        .and_then(|m| m.member.default_model.clone())
        .filter(|s| !s.trim().is_empty());
    let candidate_profile_id = snap_member.and_then(|m| {
        m.member
            .agent_profile_id
            .or(m.agent_profile.as_ref().map(|p| p.id))
    });
    if let Some(pid) = candidate_profile_id {
        if let Ok(resolved) = resolve_deep_dive_profile_id(conn, detail.run.project_id, Some(pid)) {
            return Ok((resolved, default_model));
        }
    }
    let fallback_pid = resolve_deep_dive_profile_id(conn, detail.run.project_id, None)?;
    Ok((fallback_pid, default_model))
}

#[allow(clippy::too_many_arguments)]
pub fn launch_run_manual_retro(
    conn: &Connection,
    data_dir: &Path,
    input: LaunchRunManualRetroInput,
    pty_sessions: &PtySessionManager,
    agent_registry: &AgentSessionRegistry,
    broadcaster: &AgentEventBroadcaster,
    agent_skills: &AgentSkillIndex,
    #[cfg(test)] factory: &dyn AgentSessionProviderFactory,
) -> Result<LaunchRunManualRetroResponse, CommandError> {
    let detail = WorkflowRunRepository::new(conn)
        .get_run_detail(input.run_id)
        .map_err(|e| db_err("Failed to query workflow run for manual retro", e))?
        .ok_or_else(|| val_err("workflowRunNotFound", "Workflow run was not found."))?;
    if !matches!(
        detail.run.status,
        WorkflowRunStatus::Completed | WorkflowRunStatus::Failed | WorkflowRunStatus::Cancelled
    ) {
        return Err(val_err(
            "runEvalNotTerminal",
            "Manual retro can only be launched for terminal workflow runs.",
        ));
    }

    let telemetry = list_run_node_telemetry(conn, detail.run.id)?;
    let events = load_run_eval_events(conn, detail.run.id)?;
    let (advice, buckets) = build_retro_advice_and_evidence(conn, &detail, &events, &telemetry)?;
    let target = resolve_target_selection(&detail, &advice, &input)?;
    let prompt = build_manual_retro_prompt(&detail, &target, &buckets);

    let session_svc = AgentSessionService::new(
        IssueRepository::new(conn),
        ProjectRepository::new(conn),
        AgentProfileRepository::new(conn),
        AgentSessionRepository::new(conn),
    );

    let fallback_reason = if input.force_new_session.unwrap_or(false) {
        "force_new_session".to_string()
    } else if let Some(sid) = target.session_id {
        let readiness = inspect_session_resume_readiness(conn, detail.run.issue_id, Some(sid))?;
        if readiness.can_resume {
            let resume_input = ResumeAgentSessionInput {
                project_id: detail.run.project_id,
                session_id: sid,
                reopen_completed: false,
                workspace_branch: None,
            };
            #[cfg(test)]
            let resumed = session_svc.resume_agent_session_with_factory(
                data_dir,
                resume_input,
                agent_registry,
                broadcaster,
                pty_sessions,
                factory,
            );
            #[cfg(not(test))]
            let resumed = session_svc.resume_agent_session(
                data_dir,
                resume_input,
                agent_registry,
                broadcaster,
                pty_sessions,
            );
            match resumed {
                Ok(ok_res) => {
                    session_svc.send_agent_message(
                        SendAgentMessageInput {
                            project_id: detail.run.project_id,
                            session_id: ok_res.session_id,
                            message: prompt,
                            attachments: Vec::new(),
                        },
                        agent_registry,
                        agent_skills,
                    )?;
                    return Ok(LaunchRunManualRetroResponse {
                        run_id: detail.run.id,
                        session_id: ok_res.session_id,
                        target_node_id: target.node_id,
                        target_member_name: target.member_name,
                        mode: LaunchRunManualRetroMode::ResumedDevSession,
                        fallback_reason: None,
                    });
                }
                Err(_) => "resume_failed".to_string(),
            }
        } else {
            match readiness.cannot_resume_reason.as_deref() {
                Some("workspace_missing") => "workspace_missing".to_string(),
                Some("issue_not_resumable") => "issue_not_resumable".to_string(),
                Some("non_json_display_mode") => "non_json_display_mode".to_string(),
                _ => "missing_provider_session_id".to_string(),
            }
        }
    } else {
        "missing_provider_session_id".to_string()
    };

    let (profile_id, default_model) =
        resolve_member_profile_and_model(conn, &detail, target.member_id)?;
    let start_input = StartStandaloneAgentSessionInput {
        project_id: detail.run.project_id,
        agent_profile_id: profile_id,
        workspace_mode: Some(WorkspaceMode::CurrentBranch),
        target_branch: None,
        worktree_setup_command: None,
        model: default_model,
        title: Some(format!(
            "Manual Retro Run #{} ({})",
            detail.run.id, target.node_id
        )),
        initial_prompt: Some(prompt.clone()),
        initial_attachments: None,
        request_id: None,
        skill_ids: Vec::new(),
    };
    #[cfg(test)]
    let started = session_svc.start_standalone_agent_session(
        data_dir,
        start_input,
        pty_sessions,
        agent_registry,
        broadcaster,
        factory,
    )?;
    #[cfg(not(test))]
    let started = session_svc.start_standalone_agent_session(
        data_dir,
        start_input,
        pty_sessions,
        agent_registry,
        broadcaster,
        &DefaultAgentSessionProviderFactory,
    )?;

    if agent_registry.contains(started.session_id) {
        session_svc.send_agent_message(
            SendAgentMessageInput {
                project_id: detail.run.project_id,
                session_id: started.session_id,
                message: prompt,
                attachments: Vec::new(),
            },
            agent_registry,
            agent_skills,
        )?;
    }

    Ok(LaunchRunManualRetroResponse {
        run_id: detail.run.id,
        session_id: started.session_id,
        target_node_id: target.node_id,
        target_member_name: target.member_name,
        mode: LaunchRunManualRetroMode::StandaloneFallback,
        fallback_reason: Some(fallback_reason),
    })
}
