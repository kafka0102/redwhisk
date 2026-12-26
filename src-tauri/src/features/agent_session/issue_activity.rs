use std::path::Path;
use std::time::Instant;

use super::service::{
    agent_session_database_error, agent_session_error_to_command_error, current_epoch_millis,
    AgentSessionService,
};
use super::tui_provider_session_capture::refresh_provider_session_id_in_data_dir;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{AgentMessageDispatchContext, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::skill_prompt::extract_resolved_skill_mentions;
use crate::agent_skill::index::{
    normalize_workspace_key, trim_workspace_path, AgentSkillIndex, SkillRefreshKey,
    DEFAULT_SKILL_CACHE_TTL,
};
use crate::agent_skill::service::AgentSkillService;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentSessionRecord, InjectAgentSessionPromptInput,
    InjectAgentSessionPromptResult, ResumeAgentSessionInput, ResumeAgentSessionResult,
    SendAgentMessageInput,
};
use crate::types::agent_skill::AgentSkillRefreshStatus;
use crate::types::errors::{CommandError, CommandErrorCode};

fn ensure_message_or_attachments(
    message: &str,
    attachments: &[AgentMessageAttachment],
) -> Result<(), CommandError> {
    if message.trim().is_empty() && attachments.is_empty() {
        return Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "Message text or at least one attachment is required.",
        ));
    }
    Ok(())
}

impl AgentSessionService<'_> {
    pub(super) fn touch_project_issue_activity(&self, project_id: i64) -> Result<(), CommandError> {
        let timestamp_ms = current_epoch_millis()?;
        self.project_repository
            .touch_issue_activity_monotonic(project_id, timestamp_ms)
            .map_err(agent_session_database_error)
    }

    pub(crate) fn send_agent_message(
        &self,
        input: SendAgentMessageInput,
        agent_registry: &AgentSessionRegistry,
        agent_skills: &AgentSkillIndex,
    ) -> Result<(bool, bool), CommandError> {
        ensure_message_or_attachments(&input.message, &input.attachments)?;
        let session = self.find_project_session_record(input.project_id, input.session_id)?;
        let handle = super::commands::require_structured_handle(agent_registry, input.session_id)?;
        let _ = self.record_follow_up_turn_source(input.session_id);
        let dispatch_context = self.resolve_message_dispatch_context(
            input.project_id,
            &session,
            handle.as_ref(),
            &input.message,
            agent_skills,
        )?;
        let prompt_text = input.message.clone();
        handle
            .send_message_with_context(input.message, input.attachments, dispatch_context)
            .map_err(agent_session_error_to_command_error)?;
        let title_updated = self
            .maybe_update_standalone_title_from_first_prompt(input.session_id, &prompt_text)
            .unwrap_or(false);
        let has_issue = session.issue_id.is_some();
        if has_issue {
            self.touch_project_issue_activity(input.project_id)?;
        }
        Ok((title_updated, has_issue))
    }

    pub(crate) fn steer_agent_turn(
        &self,
        input: SendAgentMessageInput,
        agent_registry: &AgentSessionRegistry,
        agent_skills: &AgentSkillIndex,
    ) -> Result<bool, CommandError> {
        ensure_message_or_attachments(&input.message, &input.attachments)?;
        let session = self.find_project_session_record(input.project_id, input.session_id)?;
        let handle = super::commands::require_structured_handle(agent_registry, input.session_id)?;
        let dispatch_context = self.resolve_message_dispatch_context(
            input.project_id,
            &session,
            handle.as_ref(),
            &input.message,
            agent_skills,
        )?;
        handle
            .steer_turn_with_context(input.message, input.attachments, dispatch_context)
            .map_err(agent_session_error_to_command_error)?;
        let has_issue = session.issue_id.is_some();
        if has_issue {
            self.touch_project_issue_activity(input.project_id)?;
        }
        Ok(has_issue)
    }

    fn resolve_message_dispatch_context(
        &self,
        project_id: i64,
        session: &AgentSessionRecord,
        handle: &dyn AgentSessionHandle,
        message: &str,
        agent_skills: &AgentSkillIndex,
    ) -> Result<AgentMessageDispatchContext, CommandError> {
        if !message.contains('$') {
            return Ok(AgentMessageDispatchContext::default());
        }
        let Some(profile) = self
            .agent_profile_repository
            .find_profile_by_id(session.agent_profile_id)
            .map_err(agent_session_database_error)?
        else {
            return Ok(AgentMessageDispatchContext::default());
        };

        let last_cwd = handle.last_known_cwd();
        let workspace_path = last_cwd
            .as_deref()
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .unwrap_or(session.working_dir.as_str());

        if let Some(ws_trimmed) = trim_workspace_path(workspace_path) {
            let project_repo = self
                .project_repository
                .find_by_id(project_id)
                .map_err(agent_session_database_error)?
                .map(|project| project.repo_path);
            let is_distinct_worktree = project_repo
                .as_deref()
                .and_then(trim_workspace_path)
                .is_some_and(|repo| {
                    normalize_workspace_key(ws_trimmed) != normalize_workspace_key(repo)
                });
            if is_distinct_worktree
                && agent_skills.worktree_status(project_id, ws_trimmed)
                    == AgentSkillRefreshStatus::Idle
                && Path::new(ws_trimmed).is_dir()
            {
                if let Some(_guard) = agent_skills
                    .try_begin_refresh(SkillRefreshKey::worktree(project_id, ws_trimmed))
                {
                    AgentSkillService::refresh_worktree_if_changed(
                        agent_skills,
                        project_id,
                        Path::new(ws_trimmed),
                    );
                }
            }
        }

        let (list_response, _) = agent_skills.list_for_workspace(
            Some(profile.agent_type),
            Some(project_id),
            Some(workspace_path),
            Instant::now(),
            DEFAULT_SKILL_CACHE_TTL,
        );
        let (_, resolved_skills) = extract_resolved_skill_mentions(message, &list_response.skills);
        Ok(AgentMessageDispatchContext { resolved_skills })
    }

    pub(super) fn resume_agent_session_with_issue_flag_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: ResumeAgentSessionInput,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        pty_sessions: &PtySessionManager,
    ) -> Result<(ResumeAgentSessionResult, bool), CommandError> {
        let database = DatabaseConfig::new(&data_dir)
            .open_or_migrate_with(CommandError::from, agent_session_database_error)?;

        let service = AgentSessionService::new(
            IssueRepository::new(&database.connection),
            ProjectRepository::new(&database.connection),
            AgentProfileRepository::new(&database.connection),
            AgentSessionRepository::new(&database.connection),
        );
        service.resume_agent_session_with_issue_flag(
            data_dir.as_ref(),
            input,
            agent_registry,
            broadcaster,
            pty_sessions,
        )
    }

    pub(super) fn inject_session_prompt_with_issue_flag_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: InjectAgentSessionPromptInput,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<(InjectAgentSessionPromptResult, bool), CommandError> {
        let database = DatabaseConfig::new(&data_dir)
            .open_or_migrate_with(CommandError::from, agent_session_database_error)?;

        let service = AgentSessionService::new(
            IssueRepository::new(&database.connection),
            ProjectRepository::new(&database.connection),
            AgentProfileRepository::new(&database.connection),
            AgentSessionRepository::new(&database.connection),
        );

        let verified_session = service.find_project_session(input.project_id, input.session_id)?;
        let has_issue = verified_session.issue_id.is_some();
        let refreshed_provider_session_id = if verified_session.provider_session_id.is_some() {
            verified_session.provider_session_id
        } else {
            refresh_provider_session_id_in_data_dir(
                data_dir.as_ref(),
                verified_session.id,
                &verified_session.working_dir,
                verified_session.started_at,
            )
        };

        let mut result = service.inject_session_prompt(input, pty_sessions, agent_registry)?;
        if refreshed_provider_session_id.is_some() {
            result.provider_session_id = refreshed_provider_session_id;
        }
        Ok((result, has_issue))
    }
}
