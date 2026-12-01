use std::path::Path;

use crate::agent::descriptor_for;
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::git::worktree::{cleanup_worktree, create_worktree_for_branch, list_local_branches};
use crate::git::worktree_name::session_worktree_base_name;
use crate::types::agent_session::{StartStandaloneAgentSessionInput, WorkspaceMode, WorktreeOwner};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

use super::log_path::build_log_path;
use super::service::{
    agent_session_database_error, agent_session_start_error, current_epoch_millis,
    resolve_target_branch, resolve_worktree_root_path, worktree_create_error, AgentSessionService,
    SessionLaunchContext,
};
use super::validation::{
    validate_profile_not_deleted, validate_profile_scope, validate_working_dir,
};
use super::worktree_setup::run_worktree_setup_command;

impl AgentSessionService<'_> {
    pub(super) fn prepare_standalone_session_launch(
        &self,
        data_dir: &Path,
        input: &StartStandaloneAgentSessionInput,
    ) -> Result<SessionLaunchContext, CommandError> {
        let project = self.project_by_id(input.project_id)?;
        let profile = self
            .agent_profile_repository
            .find_profile_by_id(input.agent_profile_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "Agent profile does not exist.",
                )
                .with_reason("profileNotFound")
                .with_detail(
                    ErrorDetail::new("AgentProfile")
                        .with_value("agentProfileId", input.agent_profile_id),
                )
            })?;

        validate_profile_not_deleted(&profile)?;
        validate_profile_scope(&profile, input.project_id)?;
        let mut profile = profile;
        profile.display_mode = descriptor_for(&profile.agent_type)
            .accepted_display_mode(&profile.display_mode)
            .map_err(|_| {
                CommandError::new(
                    CommandErrorCode::AgentSessionValidationFailed,
                    "This agent only supports json display mode.",
                )
                .with_reason("displayModeLocked")
                .with_detail(ErrorDetail::new("Field").with_value("name", "displayMode"))
            })?;

        let started_at = current_epoch_millis()?;
        let log_path = build_log_path(
            data_dir,
            input.project_id,
            "standalone",
            input.agent_profile_id,
            started_at,
        )?;
        let command_snapshot =
            descriptor_for(&profile.agent_type).build_launch_command_snapshot(&profile.command);
        let branch_info =
            list_local_branches(&project.repo_path).map_err(agent_session_start_error)?;
        let workspace_mode = input.workspace_mode.unwrap_or(WorkspaceMode::CurrentBranch);
        let worktree_setup_command = Some(
            input
                .worktree_setup_command
                .as_deref()
                .unwrap_or(&project.worktree_setup_command)
                .trim()
                .to_string(),
        );

        match workspace_mode {
            WorkspaceMode::CurrentBranch => Ok(SessionLaunchContext {
                profile,
                working_dir: validate_working_dir(&project.repo_path)?,
                log_path,
                command_snapshot,
                started_at,
                workspace_mode: WorkspaceMode::CurrentBranch,
                target_branch: Some(branch_info.current_branch.clone()),
                workspace_branch: Some(branch_info.current_branch.clone()),
                workspace_path: Some(project.repo_path.clone()),
                origin_branch: Some(branch_info.current_branch),
                worktree_owner: WorktreeOwner::External,
                worktree_root_path: None,
                worktree_setup_command,
            }),
            WorkspaceMode::Worktree => {
                let target_branch =
                    resolve_target_branch(&branch_info, input.target_branch.as_deref())?;
                let worktree_root_path = resolve_worktree_root_path(&project)?;
                let next_number =
                    AgentSessionStandaloneRepository::new(self.issue_repository.connection())
                        .next_session_number(input.project_id)
                        .map_err(agent_session_database_error)?;
                let workspace_branch =
                    session_worktree_base_name(next_number, Path::new(&project.repo_path));
                let created = create_worktree_for_branch(
                    &project.repo_path,
                    &worktree_root_path,
                    &workspace_branch,
                    &target_branch,
                )
                .map_err(worktree_create_error)?;
                if let Err(error) = run_worktree_setup_command(
                    &created.workspace_path,
                    worktree_setup_command.as_deref(),
                ) {
                    let _ = cleanup_worktree(
                        &project.repo_path,
                        &created.workspace_path,
                        &created.workspace_branch,
                    );
                    return Err(error);
                }

                Ok(SessionLaunchContext {
                    profile,
                    working_dir: created.workspace_path.clone(),
                    log_path,
                    command_snapshot,
                    started_at,
                    workspace_mode: WorkspaceMode::Worktree,
                    target_branch: Some(created.target_branch),
                    workspace_branch: Some(created.workspace_branch),
                    workspace_path: Some(created.workspace_path),
                    origin_branch: Some(branch_info.current_branch),
                    worktree_owner: WorktreeOwner::Redwhisk,
                    worktree_root_path: Some(created.worktree_root_path),
                    worktree_setup_command,
                })
            }
        }
    }
}
