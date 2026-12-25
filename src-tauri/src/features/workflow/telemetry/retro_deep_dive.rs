use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use super::retro_aggregator::{build_deep_dive_prompt, get_retro_report_by_id};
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
use crate::features::agent_session::AgentSessionService;
use crate::types::agent_session::{
    SendAgentMessageInput, StartStandaloneAgentSessionInput, WorkspaceMode,
};
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::workflow_eval::{LaunchRetroDeepDiveInput, LaunchRetroDeepDiveResponse};

fn db_err(context: &str, err: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionPersistenceFailed,
        format!("{context}: {err}"),
    )
    .with_reason("queryFailed")
}

fn val_err(reason: &'static str, msg: impl Into<String>) -> CommandError {
    CommandError::new(CommandErrorCode::AgentProfileValidationFailed, msg).with_reason(reason)
}

pub fn launch_retro_deep_dive_session(
    conn: &Connection,
    data_dir: &Path,
    input: LaunchRetroDeepDiveInput,
    pty_sessions: &PtySessionManager,
    agent_registry: &AgentSessionRegistry,
    broadcaster: &AgentEventBroadcaster,
    agent_skills: &AgentSkillIndex,
    #[cfg(test)] factory: &dyn AgentSessionProviderFactory,
) -> Result<LaunchRetroDeepDiveResponse, CommandError> {
    let report = get_retro_report_by_id(conn, input.report_id)?
        .ok_or_else(|| val_err("retroReportNotFound", "Retro report was not found."))?;
    let profile_id = resolve_deep_dive_profile_id(conn, report.project_id, input.agent_profile_id)?;
    let prompt = build_deep_dive_prompt(&report);
    let title = format!("Retro Deep Dive #{}", report.id);

    let session_svc = AgentSessionService::new(
        IssueRepository::new(conn),
        ProjectRepository::new(conn),
        AgentProfileRepository::new(conn),
        AgentSessionRepository::new(conn),
    );
    let start_input = StartStandaloneAgentSessionInput {
        project_id: report.project_id,
        agent_profile_id: profile_id,
        workspace_mode: Some(WorkspaceMode::CurrentBranch),
        target_branch: None,
        worktree_setup_command: None,
        model: None,
        title: Some(title),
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
                project_id: report.project_id,
                session_id: started.session_id,
                message: prompt,
                attachments: Vec::new(),
            },
            agent_registry,
            agent_skills,
        )?;
    }

    conn.execute(
        "UPDATE retro_reports SET deep_dive_session_id = ?1 WHERE id = ?2",
        params![started.session_id, report.id],
    )
    .map_err(|e| db_err("Failed to record retro deep dive session id", e))?;

    Ok(LaunchRetroDeepDiveResponse {
        report_id: report.id,
        session_id: started.session_id,
    })
}

pub(super) fn resolve_deep_dive_profile_id(
    conn: &Connection,
    project_id: i64,
    explicit_profile_id: Option<i64>,
) -> Result<i64, CommandError> {
    if let Some(pid) = explicit_profile_id {
        let valid: Option<i64> = conn
            .query_row(
                "SELECT id FROM agent_profiles
                 WHERE id = ?1 AND del = 0 AND enabled = 1
                   AND (scope = 'global' OR (scope = 'project' AND project_id = ?2))",
                params![pid, project_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| db_err("Failed to query explicit agent profile", e))?;
        return valid.ok_or_else(|| val_err("profileNotFound", "Agent profile was not found."));
    }
    let auto_id: Option<i64> = conn
        .query_row(
            "SELECT id FROM agent_profiles
             WHERE del = 0 AND enabled = 1
               AND (scope = 'global' OR (scope = 'project' AND project_id = ?1))
             ORDER BY
               CASE WHEN scope = 'project' THEN 0 ELSE 1 END,
               CASE WHEN display_mode = 'json' THEN 0 ELSE 1 END,
               COALESCE(display_order, 2147483647) ASC,
               id ASC
             LIMIT 1",
            params![project_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| db_err("Failed to resolve agent profile for retro deep dive", e))?;
    auto_id.ok_or_else(|| val_err("profileNotFound", "No enabled agent profile available."))
}
