use std::path::Path;

use super::multi_session_launch::rollback_failed_issue_session_in_transaction;
use super::service::{
    agent_session_database_error, current_epoch_millis, AgentSessionService, SessionLaunchContext,
};
use super::skill_materialization::{
    materialize_and_persist_session_skills, merge_tui_skill_launch,
    rollback_session_materialization_with_receipts,
};
use super::tui_hook_env::build_tui_spawn_env;
use super::workflow_launch::InternalSessionLaunchExtras;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::descriptor_for;
use crate::agent::provider_factory::{AgentSessionProviderFactory, AgentSessionStartRequest};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::ProviderSpawnOverrides;
use crate::features::workflow::gate_mcp::provider_injection::{
    cleanup_session_control_dir, inject_gate_mcp_with_context,
};
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::{StartAgentSessionInput, StartStandaloneAgentSessionInput};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::IssueStatus;

impl AgentSessionService<'_> {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn prepare_issue_tui_skill_launch(
        &self,
        data_dir: &Path,
        input: &StartAgentSessionInput,
        launch: &SessionLaunchContext,
        session_id: i64,
        previous_issue_status: &IssueStatus,
        agent_registry: Option<&AgentSessionRegistry>,
        spawn_command: String,
    ) -> Result<(String, Vec<(String, String)>), CommandError> {
        let mut cmd = spawn_command;
        let mut env = build_tui_spawn_env(
            &launch.profile.agent_type,
            session_id,
            &launch.command_snapshot,
            input.model.as_deref(),
        );
        match materialize_and_persist_session_skills(
            self.issue_repository.connection(),
            data_dir,
            session_id,
            launch,
            &input.skill_ids,
            input.workflow_skill_name.as_deref(),
        ) {
            Ok(mat) => {
                merge_tui_skill_launch(&mut cmd, &mut env, &mat);
                Ok((cmd, env))
            }
            Err(error) => {
                self.rollback_issue_tui_start(
                    input,
                    session_id,
                    previous_issue_status.clone(),
                    agent_registry,
                );
                rollback_session_materialization_with_receipts(
                    self.issue_repository.connection(),
                    Some(data_dir),
                    session_id,
                );
                Err(error)
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn finish_issue_structured_with_skills_and_extras(
        &self,
        data_dir: &Path,
        input: &StartAgentSessionInput,
        launch: &SessionLaunchContext,
        prompt_snapshot: &str,
        session_id: i64,
        previous_issue_status: IssueStatus,
        previous_archive_path: Option<&str>,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        factory: &dyn AgentSessionProviderFactory,
        extras: &InternalSessionLaunchExtras,
    ) -> Result<(), CommandError> {
        let mat = match materialize_and_persist_session_skills(
            self.issue_repository.connection(),
            data_dir,
            session_id,
            launch,
            &input.skill_ids,
            input.workflow_skill_name.as_deref(),
        ) {
            Ok(mat) => mat,
            Err(error) => {
                agent_registry.unmark_starting(session_id);
                let _ = self.rollback_failed_structured_issue_session(
                    input.project_id,
                    input.issue_id,
                    session_id,
                    previous_issue_status,
                );
                rollback_session_materialization_with_receipts(
                    self.issue_repository.connection(),
                    Some(data_dir),
                    session_id,
                );
                return Err(error);
            }
        };
        let runtime = descriptor_for(&launch.profile.agent_type).resolve_runtime_config(
            data_dir,
            &launch.command_snapshot,
            input.model.as_deref(),
            extras.effort_override.as_deref(),
        );
        let mut spawn_overrides = ProviderSpawnOverrides {
            extra_args: mat.extra_args,
            extra_env: mat.extra_env,
            mcp_servers: Vec::new(),
        };
        spawn_overrides.merge_from(extras.extra_spawn_overrides.clone());
        if let Some(mcp_spec) = extras.gate_mcp_spec.as_ref() {
            let base_codex_home = extras
                .base_codex_home_override
                .as_deref()
                .or(runtime.config_home.as_deref());
            let host_opencode = extras
                .base_opencode_config_content
                .clone()
                .or_else(|| std::env::var("OPENCODE_CONFIG_CONTENT").ok());
            spawn_overrides = match inject_gate_mcp_with_context(
                &launch.profile.agent_type,
                data_dir,
                session_id,
                spawn_overrides,
                mcp_spec,
                base_codex_home,
                host_opencode.as_deref(),
            ) {
                Ok(injected) => injected,
                Err(message) => {
                    agent_registry.unmark_starting(session_id);
                    let _ = self.rollback_failed_structured_issue_session(
                        input.project_id,
                        input.issue_id,
                        session_id,
                        previous_issue_status,
                    );
                    rollback_session_materialization_with_receipts(
                        self.issue_repository.connection(),
                        Some(data_dir),
                        session_id,
                    );
                    cleanup_session_control_dir(data_dir, session_id);
                    return Err(CommandError::new(
                        CommandErrorCode::AgentSessionStartFailed,
                        "Failed to prepare workflow gate MCP configuration.",
                    )
                    .with_detail(ErrorDetail::new("Cause").with_value("message", message)));
                }
            };
        }
        let config_home = if launch.profile.agent_type == AgentType::Codex {
            spawn_overrides
                .extra_env
                .iter()
                .find(|(k, v)| k == "CODEX_HOME" && !v.trim().is_empty())
                .map(|(_, v)| std::path::PathBuf::from(v))
                .or(runtime.config_home)
        } else {
            runtime.config_home
        };
        let request = AgentSessionStartRequest {
            agent_type: launch.profile.agent_type.clone(),
            project_id: input.project_id,
            session_id,
            binary: launch.command_snapshot.clone(),
            cwd: launch.working_dir.clone(),
            mode_id: Some(launch.profile.mode.clone()),
            dangerous: launch.profile.dangerous,
            model: runtime.model,
            effort: runtime.effort,
            resume_thread_id: None,
            broadcaster: broadcaster.clone(),
            config_home,
            spawn_overrides,
        };
        if let Err(error) = self.finish_structured_issue_provider_start_with_hooks(
            factory,
            request,
            agent_registry,
            broadcaster,
            prompt_snapshot,
            input.project_id,
            input.issue_id,
            session_id,
            previous_issue_status,
            previous_archive_path,
            extras.on_session_registered.as_ref(),
            extras.on_session_rolled_back.as_ref(),
        ) {
            rollback_session_materialization_with_receipts(
                self.issue_repository.connection(),
                Some(data_dir),
                session_id,
            );
            cleanup_session_control_dir(data_dir, session_id);
            return Err(error);
        }
        Ok(())
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(super) fn finish_structured_issue_provider_start(
        &self,
        factory: &dyn AgentSessionProviderFactory,
        request: AgentSessionStartRequest,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        prompt_snapshot: &str,
        project_id: i64,
        issue_id: i64,
        session_id: i64,
        previous_issue_status: IssueStatus,
        previous_archive_path: Option<&str>,
    ) -> Result<(), CommandError> {
        self.finish_structured_issue_provider_start_with_hooks(
            factory,
            request,
            agent_registry,
            broadcaster,
            prompt_snapshot,
            project_id,
            issue_id,
            session_id,
            previous_issue_status,
            previous_archive_path,
            None,
            None,
        )
    }

    pub(super) fn rollback_failed_structured_issue_session(
        &self,
        project_id: i64,
        issue_id: i64,
        session_id: i64,
        previous_issue_status: IssueStatus,
    ) -> Result<(), CommandError> {
        let transaction =
            crate::db::transaction::begin_immediate_transaction(self.issue_repository.connection())
                .map_err(agent_session_database_error)?;
        rollback_failed_issue_session_in_transaction(
            &transaction,
            project_id,
            issue_id,
            session_id,
            previous_issue_status,
            current_epoch_millis()?,
        )
        .map_err(agent_session_database_error)?;
        transaction.commit().map_err(agent_session_database_error)?;
        rollback_session_materialization_with_receipts(
            self.issue_repository.connection(),
            None,
            session_id,
        );
        Ok(())
    }

    pub(super) fn prepare_standalone_tui_launch_with_skills(
        &self,
        data_dir: &Path,
        session_id: i64,
        launch: &SessionLaunchContext,
        input: &StartStandaloneAgentSessionInput,
        spawn_command: String,
    ) -> Result<(String, Vec<(String, String)>), CommandError> {
        let env = build_tui_spawn_env(
            &launch.profile.agent_type,
            session_id,
            &launch.command_snapshot,
            input.model.as_deref(),
        );
        self.materialize_standalone_tui_skills_or_rollback(
            data_dir,
            session_id,
            launch,
            &input.skill_ids,
            spawn_command,
            env,
        )
    }

    pub(super) fn build_standalone_structured_start_request(
        &self,
        data_dir: &Path,
        session_id: i64,
        launch: &SessionLaunchContext,
        input: &StartStandaloneAgentSessionInput,
        broadcaster: &AgentEventBroadcaster,
    ) -> Result<AgentSessionStartRequest, CommandError> {
        let runtime = descriptor_for(&launch.profile.agent_type).resolve_runtime_config(
            data_dir,
            &launch.command_snapshot,
            input.model.as_deref(),
            None,
        );
        let mat = self.materialize_standalone_structured_skills_or_rollback(
            data_dir,
            session_id,
            launch,
            &input.skill_ids,
        )?;
        Ok(AgentSessionStartRequest {
            agent_type: launch.profile.agent_type.clone(),
            project_id: input.project_id,
            session_id,
            binary: launch.command_snapshot.clone(),
            cwd: launch.working_dir.clone(),
            mode_id: Some(launch.profile.mode.clone()),
            dangerous: launch.profile.dangerous,
            model: runtime.model,
            effort: runtime.effort,
            resume_thread_id: None,
            broadcaster: broadcaster.clone(),
            config_home: runtime.config_home,
            spawn_overrides: ProviderSpawnOverrides {
                extra_args: mat.extra_args,
                extra_env: mat.extra_env,
                mcp_servers: Vec::new(),
            },
        })
    }
}
