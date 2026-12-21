use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, DefaultAgentSessionProviderFactory,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::{ProviderSpawnOverrides, StdioMcpServerSpec};
use crate::features::workflow::gate_mcp::provider_injection::map_tool_permission;
use crate::types::agent_session::{StartAgentSessionInput, StartAgentSessionResult};
use crate::types::agent_team::ToolPermission;
use crate::types::errors::CommandError;

use super::command_snapshot::build_tui_command_snapshot_for_profile;
use super::launch::OwnedWorktreeCleanupGuard;
use super::service::{AgentSessionService, IssueSessionStartProgressSink};

#[derive(Clone)]
pub struct SessionRegisteredCallback(pub Arc<dyn Fn(i64) + Send + Sync>);

impl SessionRegisteredCallback {
    pub fn new<F>(handler: F) -> Self
    where
        F: Fn(i64) + Send + Sync + 'static,
    {
        Self(Arc::new(handler))
    }

    pub fn call(&self, session_id: i64) {
        (self.0)(session_id);
    }
}

impl std::fmt::Debug for SessionRegisteredCallback {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("SessionRegisteredCallback")
            .field(&Arc::as_ptr(&self.0))
            .finish()
    }
}

impl PartialEq for SessionRegisteredCallback {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

impl Eq for SessionRegisteredCallback {}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InternalSessionLaunchExtras {
    pub force_structured: bool,
    pub extra_spawn_overrides: ProviderSpawnOverrides,
    pub mode_id_override: Option<String>,
    pub dangerous_override: Option<bool>,
    pub effort_override: Option<String>,
    pub preserve_issue_status: bool,
    pub gate_mcp_spec: Option<StdioMcpServerSpec>,
    pub base_codex_home_override: Option<PathBuf>,
    pub base_opencode_config_content: Option<String>,
    pub on_session_registered: Option<SessionRegisteredCallback>,
    pub on_session_rolled_back: Option<SessionRegisteredCallback>,
}

impl InternalSessionLaunchExtras {
    pub fn with_tool_permission(mut self, permission: ToolPermission) -> Self {
        let (mode_id, dangerous) = map_tool_permission(permission);
        self.mode_id_override = Some(mode_id.to_string());
        self.dangerous_override = Some(dangerous);
        self
    }
}

impl AgentSessionService<'_> {
    pub fn start_workflow_node_session_with_runtime(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
        extras: &InternalSessionLaunchExtras,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
    ) -> Result<StartAgentSessionResult, CommandError> {
        self.start_workflow_node_session_with_runtime_with_progress(
            data_dir,
            input,
            extras,
            pty_sessions,
            agent_registry,
            broadcaster,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn start_workflow_node_session_with_runtime_with_progress(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
        extras: &InternalSessionLaunchExtras,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        progress: Option<&IssueSessionStartProgressSink<'_>>,
    ) -> Result<StartAgentSessionResult, CommandError> {
        self.start_agent_session_with_runtime_and_extras(
            data_dir,
            input,
            pty_sessions,
            agent_registry,
            broadcaster,
            progress,
            extras,
            &DefaultAgentSessionProviderFactory,
        )
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn start_workflow_node_session_with_runtime_and_factory(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
        extras: &InternalSessionLaunchExtras,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        factory: &dyn AgentSessionProviderFactory,
    ) -> Result<StartAgentSessionResult, CommandError> {
        self.start_workflow_node_session_with_runtime_and_factory_with_progress(
            data_dir,
            input,
            extras,
            pty_sessions,
            agent_registry,
            broadcaster,
            None,
            factory,
        )
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn start_workflow_node_session_with_runtime_and_factory_with_progress(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
        extras: &InternalSessionLaunchExtras,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        progress: Option<&IssueSessionStartProgressSink<'_>>,
        factory: &dyn AgentSessionProviderFactory,
    ) -> Result<StartAgentSessionResult, CommandError> {
        self.start_agent_session_with_runtime_and_extras(
            data_dir,
            input,
            pty_sessions,
            agent_registry,
            broadcaster,
            progress,
            extras,
            factory,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn start_agent_session_with_runtime_and_extras(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        progress: Option<&IssueSessionStartProgressSink<'_>>,
        extras: &InternalSessionLaunchExtras,
        factory: &dyn AgentSessionProviderFactory,
    ) -> Result<StartAgentSessionResult, CommandError> {
        let data_dir = data_dir.as_ref();
        let project_id = input.project_id;
        let mut launch = self.prepare_issue_session_launch(data_dir, &input, progress)?;
        let mut worktree_cleanup = OwnedWorktreeCleanupGuard::new(self, project_id, &launch);
        if let Some(mode_id) = extras.mode_id_override.as_deref() {
            launch.profile.mode = mode_id.to_string();
        }
        if let Some(dangerous) = extras.dangerous_override {
            launch.profile.dangerous = dangerous;
        }
        let transport = if extras.force_structured {
            super::lifecycle::RuntimeTransport::StructuredJson
        } else {
            super::lifecycle::runtime_transport_from_raw(&launch.profile.display_mode)?
        };
        let pending_launch_pref = super::launch_preference::prepare_last_used_launch(
            data_dir,
            &launch.profile,
            input.model.as_deref(),
        );
        let result = match transport {
            super::lifecycle::RuntimeTransport::InteractiveTui => {
                launch.command_snapshot =
                    build_tui_command_snapshot_for_profile(&launch.profile, input.model.as_deref());
                self.start_agent_session_internal_with_launch(
                    data_dir,
                    input,
                    launch,
                    Some(pty_sessions),
                    Some(agent_registry),
                )
            }
            super::lifecycle::RuntimeTransport::StructuredJson => {
                let _ = pty_sessions;
                self.start_structured_issue_agent_session_with_extras(
                    data_dir,
                    input,
                    launch,
                    agent_registry,
                    broadcaster,
                    factory,
                    extras,
                )
            }
        };
        match result {
            Ok(success) => {
                worktree_cleanup.disarm();
                self.touch_project_issue_activity(project_id)?;
                pending_launch_pref.record(self.project_repository.connection());
                Ok(success)
            }
            Err(error) => Err(error),
        }
    }
}
