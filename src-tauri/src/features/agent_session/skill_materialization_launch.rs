use std::path::Path;

use super::service::{AgentSessionService, SessionLaunchContext};
use super::skill_materialization::{
    materialize_and_persist_session_skills, merge_tui_skill_launch,
    rollback_session_materialization_with_receipts,
};
use super::tui_hook_env::build_tui_spawn_env;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::descriptor_for;
use crate::agent::provider_factory::{AgentSessionProviderFactory, AgentSessionStartRequest};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::ProviderSpawnOverrides;
use crate::types::agent_session::{StartAgentSessionInput, StartStandaloneAgentSessionInput};
use crate::types::errors::CommandError;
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
    pub(super) fn finish_issue_structured_with_skills(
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
            None,
        );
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
            config_home: runtime.config_home,
            spawn_overrides: ProviderSpawnOverrides {
                extra_args: mat.extra_args,
                extra_env: mat.extra_env,
            },
        };
        if let Err(error) = self.finish_structured_issue_provider_start(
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
        ) {
            rollback_session_materialization_with_receipts(
                self.issue_repository.connection(),
                Some(data_dir),
                session_id,
            );
            return Err(error);
        }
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
            },
        })
    }
}
