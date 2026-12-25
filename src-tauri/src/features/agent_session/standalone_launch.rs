use std::path::Path;

use serde_json::json;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::AgentSessionProviderFactory;
use crate::agent::pty_session_manager::{
    PtyCommandMode, PtyExitStatus, PtySessionManager, PtySpawnRequest,
};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::session_title::summarize_first_prompt_title;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::agent_session_standalone_repository::{
    AgentSessionStandaloneRepository, StandaloneSessionInsert,
};
use crate::db::event_repository::EventRepository;
use crate::features::issue::cleanup_consumed_attachment_drafts;
use crate::types::agent_session::{
    AgentSessionRecord, SessionTitleSource, StartStandaloneAgentSessionInput,
    StartStandaloneAgentSessionResult,
};
use crate::types::errors::CommandError;
use crate::types::session_event::SessionEventType;

use super::command_snapshot::build_tui_command_snapshot_for_profile;
use super::launch::{
    persist_started_session_thread_id, start_provider_session, OwnedWorktreeCleanupGuard,
};
use super::launch_preference::{
    record_last_used_agent_launch_best_effort, resolve_startup_and_remembered_models,
};
use super::lifecycle::{runtime_transport_from_raw, RuntimeTransport};
use super::log_path::{
    build_pending_structured_log_path, build_standalone_runtime_structured_log_path,
    remove_session_attachments_dir,
};
use super::multi_session_launch::{
    acquire_session_worktree_lease_in_transaction, release_session_worktree_lease_in_transaction,
};
use super::service::{
    agent_session_database_error, agent_session_start_error, command_error_to_sqlite,
    current_epoch_millis, merge_spawn_params, spawn_launch_provider_session_id_capture,
    AgentSessionService, SessionLaunchContext, SessionSpawnParams, STARTUP_CHECK_INTERVAL_MS,
    STARTUP_CHECK_TOTAL_MS,
};
use super::standalone_prepare::StandaloneSessionStartProgressSink;
use super::startup_model::user_home_for_startup_model;

impl AgentSessionService<'_> {
    pub fn start_standalone_agent_session(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartStandaloneAgentSessionInput,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        factory: &dyn AgentSessionProviderFactory,
    ) -> Result<StartStandaloneAgentSessionResult, CommandError> {
        self.start_standalone_agent_session_with_runtime_progress(
            data_dir,
            input,
            pty_sessions,
            agent_registry,
            broadcaster,
            factory,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start_standalone_agent_session_with_runtime_progress(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartStandaloneAgentSessionInput,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        factory: &dyn AgentSessionProviderFactory,
        progress: Option<&StandaloneSessionStartProgressSink<'_>>,
    ) -> Result<StartStandaloneAgentSessionResult, CommandError> {
        let data_dir = data_dir.as_ref();
        let mut launch = self.prepare_standalone_session_launch(data_dir, &input, progress)?;
        let mut worktree_cleanup = OwnedWorktreeCleanupGuard::new(self, input.project_id, &launch);

        let transport = runtime_transport_from_raw(&launch.profile.display_mode)?;
        let (startup, remembered_model) = resolve_startup_and_remembered_models(
            &launch.profile.agent_type,
            user_home_for_startup_model(data_dir),
            &launch.profile.command,
            input.model.as_deref(),
        );
        let profile_id = launch.profile.id;
        let explicit_title = input
            .title
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let tui_initial_prompt = match transport {
            RuntimeTransport::InteractiveTui => input
                .initial_prompt
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty()),
            RuntimeTransport::StructuredJson => None,
        };
        let (title, title_source) = if let Some(explicit) = explicit_title {
            (Some(explicit), SessionTitleSource::User)
        } else if let Some(summary) = tui_initial_prompt.and_then(summarize_first_prompt_title) {
            (Some(summary), SessionTitleSource::Prompt)
        } else {
            (None, SessionTitleSource::Placeholder)
        };

        let result = match transport {
            RuntimeTransport::InteractiveTui => {
                launch.command_snapshot =
                    build_tui_command_snapshot_for_profile(&launch.profile, input.model.as_deref());
                self.start_standalone_tui_session(
                    data_dir,
                    &input,
                    &launch,
                    title.as_deref(),
                    title_source,
                    tui_initial_prompt,
                    &startup,
                    pty_sessions,
                    agent_registry,
                )
            }
            RuntimeTransport::StructuredJson => self.start_standalone_structured_session(
                data_dir,
                &input,
                &launch,
                title.as_deref(),
                title_source,
                &startup,
                agent_registry,
                broadcaster,
                factory,
            ),
        };

        if result.is_ok() {
            worktree_cleanup.disarm();
            record_last_used_agent_launch_best_effort(
                self.project_repository.connection(),
                profile_id,
                remembered_model.as_deref(),
            );
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    fn start_standalone_tui_session(
        &self,
        data_dir: &Path,
        input: &StartStandaloneAgentSessionInput,
        launch: &SessionLaunchContext,
        title: Option<&str>,
        title_source: SessionTitleSource,
        initial_prompt: Option<&str>,
        startup: &super::startup_model_display::StartupModelSnapshot,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<StartStandaloneAgentSessionResult, CommandError> {
        let session = self.insert_standalone_session_record(
            data_dir,
            input.project_id,
            launch,
            title,
            title_source,
            initial_prompt.unwrap_or(""),
            startup,
            "tui",
            false,
            None,
            agent_registry,
        )?;
        let tui_plan = self
            .prepare_standalone_tui_spawn(
                data_dir,
                session.id,
                launch,
                initial_prompt,
                input.initial_attachments.as_deref(),
            )
            .inspect_err(|_| agent_registry.unmark_starting(session.id))?;
        let (spawn_cmd, extra_env) = self
            .prepare_standalone_tui_launch_with_skills(
                data_dir,
                session.id,
                &launch,
                &input,
                tui_plan.spawn_command,
            )
            .inspect_err(|_| agent_registry.unmark_starting(session.id))?;

        let pending_pty = match pty_sessions.spawn_pending(&PtySpawnRequest {
            mode: PtyCommandMode::ExecReplace,
            command: spawn_cmd,
            working_dir: launch.working_dir.clone(),
            log_path: launch.log_path.clone(),
            discard_log: false,
            initial_prompt: tui_plan.trailing_prompt,
            rows: 32,
            cols: 120,
            startup_check_total_ms: STARTUP_CHECK_TOTAL_MS,
            startup_check_interval_ms: STARTUP_CHECK_INTERVAL_MS,
            extra_env,
        }) {
            Ok(pending) => pending,
            Err(error) => {
                agent_registry.unmark_starting(session.id);
                let _ = self.rollback_standalone_session(data_dir, session.id);
                return Err(agent_session_start_error(error));
            }
        };

        let data_dir_for_exit = data_dir.to_path_buf();
        let session_id = session.id;
        if let Err(error) = pty_sessions.register_for_project(
            input.project_id,
            session_id,
            pending_pty,
            move |exit_status| {
                let _ = AgentSessionService::record_session_termination_in_data_dir(
                    &data_dir_for_exit,
                    session_id,
                    exit_status,
                );
            },
        ) {
            agent_registry.unmark_starting(session_id);
            error.pending.terminate();
            let _ = AgentSessionService::record_session_termination_in_data_dir(
                data_dir,
                session_id,
                PtyExitStatus { exit_code: None },
            );
            let _ = self.rollback_standalone_session(data_dir, session_id);
            return Err(agent_session_start_error(error.message));
        }

        agent_registry.unmark_starting(session_id);
        if let Some(normalized_prompt) = tui_plan.stdin_prompt {
            if let Err(error) = pty_sessions.write_input(session_id, &normalized_prompt) {
                let _ = pty_sessions.kill(session_id);
                let _ = AgentSessionService::record_session_termination_in_data_dir(
                    data_dir,
                    session_id,
                    PtyExitStatus { exit_code: None },
                );
                let _ = self.rollback_standalone_session(data_dir, session_id);
                return Err(agent_session_start_error(error));
            }
        }
        cleanup_consumed_attachment_drafts(data_dir, &tui_plan.consumed_draft_paths);
        spawn_launch_provider_session_id_capture(
            data_dir,
            session_id,
            &launch.profile.agent_type,
            &launch.profile.display_mode,
            &launch.command_snapshot,
            &launch.working_dir,
            launch.started_at,
        );

        Ok(StartStandaloneAgentSessionResult { session_id })
    }

    #[allow(clippy::too_many_arguments)]
    fn start_standalone_structured_session(
        &self,
        data_dir: &Path,
        input: &StartStandaloneAgentSessionInput,
        launch: &SessionLaunchContext,
        title: Option<&str>,
        title_source: SessionTitleSource,
        startup: &super::startup_model_display::StartupModelSnapshot,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        factory: &dyn AgentSessionProviderFactory,
    ) -> Result<StartStandaloneAgentSessionResult, CommandError> {
        let spawn_params = SessionSpawnParams {
            agent_type: &launch.profile.agent_type,
            mode_id: &launch.profile.mode,
            dangerous: launch.profile.dangerous,
            model: input.model.as_deref(),
        };
        let session = self.insert_standalone_session_record(
            data_dir,
            input.project_id,
            launch,
            title,
            title_source,
            "",
            startup,
            "json",
            true,
            Some(spawn_params),
            agent_registry,
        )?;

        let start_request = self
            .build_standalone_structured_start_request(
                data_dir,
                session.id,
                &launch,
                &input,
                broadcaster,
            )
            .inspect_err(|_| agent_registry.unmark_starting(session.id))?;
        let started = match start_provider_session(factory, start_request) {
            Ok(started) => started,
            Err(error) => {
                agent_registry.unmark_starting(session.id);
                let _ = self.rollback_standalone_session(data_dir, session.id);
                return Err(error);
            }
        };

        if let Err(error) =
            persist_started_session_thread_id(&self.agent_session_repository, session.id, &started)
        {
            agent_registry.unmark_starting(session.id);
            started.handle.shutdown();
            let _ = self.rollback_standalone_session(data_dir, session.id);
            return Err(error);
        }

        broadcaster.register_session(session.id);
        super::register_replacing(agent_registry, input.project_id, session.id, started.handle);
        Ok(StartStandaloneAgentSessionResult {
            session_id: session.id,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn insert_standalone_session_record(
        &self,
        data_dir: &Path,
        project_id: i64,
        launch: &SessionLaunchContext,
        title: Option<&str>,
        title_source: SessionTitleSource,
        prompt_snapshot: &str,
        startup: &super::startup_model_display::StartupModelSnapshot,
        display_mode: &str,
        structured_stream: bool,
        spawn_params: Option<SessionSpawnParams<'_>>,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionRecord, CommandError> {
        let initial_log_path = if structured_stream {
            build_pending_structured_log_path(data_dir, project_id, launch.started_at)?
        } else {
            launch.log_path.clone()
        };
        let mut marked_starting_id = None;
        let transaction = self
            .issue_repository
            .connection()
            .unchecked_transaction()
            .map_err(agent_session_database_error)?;
        let session = (|| -> Result<AgentSessionRecord, rusqlite::Error> {
            let mut session =
                AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
                    &transaction,
                    StandaloneSessionInsert {
                        project_id,
                        title,
                        title_source,
                        agent_profile_id: launch.profile.id,
                        working_dir: &launch.working_dir,
                        command_snapshot: &launch.command_snapshot,
                        prompt_snapshot,
                        workspace_mode: &launch.workspace_mode,
                        target_branch: launch.target_branch.as_deref(),
                        workspace_branch: launch.workspace_branch.as_deref(),
                        workspace_path: launch.workspace_path.as_deref(),
                        origin_branch: launch.origin_branch.as_deref(),
                        worktree_owner: launch.worktree_owner,
                        worktree_root_path: launch.worktree_root_path.as_deref(),
                        worktree_setup_command: launch.worktree_setup_command.as_deref(),
                        log_path: &initial_log_path,
                        display_mode,
                        startup_model: startup.model.as_deref(),
                        startup_model_display_name: startup.display_name.as_deref(),
                        started_at: launch.started_at,
                    },
                )?;
            if structured_stream {
                let final_log_path = build_standalone_runtime_structured_log_path(
                    data_dir,
                    project_id,
                    session.number,
                )
                .map_err(command_error_to_sqlite)?;
                session = AgentSessionRepository::update_log_path_in_transaction(
                    &transaction,
                    session.id,
                    &final_log_path,
                )?
                .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
            }
            let payload = merge_spawn_params(
                json!({
                    "sessionId": session.id,
                    "issueId": serde_json::Value::Null,
                    "agentProfileId": launch.profile.id,
                    "status": "running",
                    "structuredStream": structured_stream,
                    "standalone": true,
                    "logPath": session.log_path,
                }),
                spawn_params,
            )
            .to_string();
            EventRepository::insert_session_event_in_transaction(
                &transaction,
                session.id,
                SessionEventType::SessionStarted,
                &payload,
                launch.started_at,
            )?;
            acquire_session_worktree_lease_in_transaction(
                &transaction,
                &session,
                launch.started_at,
            )?;
            agent_registry.mark_starting(session.id);
            marked_starting_id = Some(session.id);
            transaction.commit()?;
            Ok(session)
        })()
        .map_err(|error| {
            if let Some(session_id) = marked_starting_id {
                agent_registry.unmark_starting(session_id);
            }
            agent_session_database_error(error)
        })?;
        Ok(session)
    }

    pub(super) fn rollback_standalone_session(
        &self,
        data_dir: &Path,
        session_id: i64,
    ) -> Result<(), CommandError> {
        remove_session_attachments_dir(data_dir, session_id);
        super::skill_materialization::rollback_session_materialization_with_receipts(
            self.issue_repository.connection(),
            Some(data_dir),
            session_id,
        );
        let transaction = self
            .issue_repository
            .connection()
            .unchecked_transaction()
            .map_err(agent_session_database_error)?;
        let now_ms = current_epoch_millis()?;
        AgentSessionRepository::soft_delete_in_transaction(&transaction, session_id, now_ms)
            .map_err(agent_session_database_error)?;
        release_session_worktree_lease_in_transaction(&transaction, session_id, now_ms)
            .map_err(agent_session_database_error)?;
        transaction.commit().map_err(agent_session_database_error)?;
        Ok(())
    }

    pub fn maybe_update_standalone_title_from_first_prompt(
        &self,
        session_id: i64,
        prompt: &str,
    ) -> Result<bool, CommandError> {
        let Some(title) = crate::agent::session_title::summarize_first_prompt_title(prompt) else {
            return Ok(false);
        };
        let updated_at = current_epoch_millis()?;
        AgentSessionStandaloneRepository::new(self.issue_repository.connection())
            .update_prompt_title_if_placeholder(session_id, &title, updated_at)
            .map_err(agent_session_database_error)
    }
}

#[cfg(test)]
#[path = "standalone_launch_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "standalone_lifecycle_tests.rs"]
mod lifecycle_tests;

#[cfg(test)]
#[path = "standalone_tui_prompt_tests.rs"]
mod tui_prompt_tests;

#[cfg(test)]
#[path = "standalone_tui_model_tests.rs"]
mod tui_model_tests;
