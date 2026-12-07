use std::path::Path;

use super::service::{
    agent_session_database_error, agent_session_error_to_command_error, current_epoch_millis,
    AgentSessionService,
};
use super::tui_provider_session_capture::refresh_provider_session_id_in_data_dir;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::agent_session::{
    InjectAgentSessionPromptInput, InjectAgentSessionPromptResult, ResumeAgentSessionInput,
    ResumeAgentSessionResult, SendAgentMessageInput,
};
use crate::types::errors::CommandError;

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
    ) -> Result<(bool, bool), CommandError> {
        let session = self.find_project_session_record(input.project_id, input.session_id)?;
        let handle = super::commands::require_structured_handle(agent_registry, input.session_id)?;
        let _ = self.record_follow_up_turn_source(input.session_id);
        let prompt_text = input.message.clone();
        handle
            .send_message(input.message, input.attachments)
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
    ) -> Result<bool, CommandError> {
        let session = self.find_project_session_record(input.project_id, input.session_id)?;
        let handle = super::commands::require_structured_handle(agent_registry, input.session_id)?;
        handle
            .steer_turn(input.message, input.attachments)
            .map_err(agent_session_error_to_command_error)?;
        let has_issue = session.issue_id.is_some();
        if has_issue {
            self.touch_project_issue_activity(input.project_id)?;
        }
        Ok(has_issue)
    }

    pub(super) fn resume_agent_session_with_issue_flag_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: ResumeAgentSessionInput,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        pty_sessions: &PtySessionManager,
    ) -> Result<(ResumeAgentSessionResult, bool), CommandError> {
        let database = DatabaseConfig::new(&data_dir)
            .open()
            .map_err(CommandError::from)?;
        MigrationRunner::default()
            .run(&database.connection)
            .map_err(agent_session_database_error)?;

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
            .open()
            .map_err(CommandError::from)?;
        MigrationRunner::default()
            .run(&database.connection)
            .map_err(agent_session_database_error)?;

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
