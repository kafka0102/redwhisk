//! 独立会话启动准备阶段。
//! 注意：完整回滚边界止于 `standalone_launch.rs` 的首条输入写入之后，删源草稿等不可逆清理必须在那里之后执行。

use std::path::{Path, PathBuf};

use crate::agent::descriptor_for;
use crate::agent::provider_descriptor::plan_tui_initial_prompt;
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::git::worktree::{
    cleanup_worktree, create_worktree_for_branch_with_progress, list_local_branches,
};
use crate::git::worktree_name::session_worktree_base_name;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::{
    IssueSessionStartProgressPhase, StandaloneSessionStartProgressEvent,
    StartStandaloneAgentSessionInput, WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_standalone::StandaloneInitialAttachmentInput;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

use super::attachment_storage::prepare_tui_prompt_with_attachments;
use super::claude_tui_session_id::{persist_claude_tui_session_id, plan_claude_tui_session_launch};
use super::log_path::build_log_path;
use super::service::{
    agent_session_database_error, agent_session_start_error, current_epoch_millis,
    normalize_submitted_prompt, resolve_target_branch, resolve_worktree_root_path,
    worktree_create_error, AgentSessionService, SessionLaunchContext,
};
use super::start_progress::{
    notify_standalone_creating_worktree_in_root, notify_standalone_running_setup_if_present,
    notify_standalone_session_start_progress,
};
use super::validation::{
    validate_profile_not_deleted, validate_profile_scope, validate_working_dir,
};
use super::worktree_setup::run_worktree_setup_command;

pub(super) type StandaloneSessionStartProgressSink<'a> =
    dyn Fn(StandaloneSessionStartProgressEvent) + Send + Sync + 'a;

impl AgentSessionService<'_> {
    pub(super) fn prepare_standalone_session_launch(
        &self,
        data_dir: &Path,
        input: &StartStandaloneAgentSessionInput,
        progress: Option<&StandaloneSessionStartProgressSink<'_>>,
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
            WorkspaceMode::CurrentBranch => {
                let working_dir = validate_working_dir(&project.repo_path)?;
                notify_standalone_session_start_progress(
                    progress,
                    input.request_id.as_deref(),
                    input.project_id,
                    IssueSessionStartProgressPhase::StartingSession,
                    None,
                );
                Ok(SessionLaunchContext {
                    profile,
                    working_dir,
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
                    reused_existing_worktree: false,
                })
            }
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
                notify_standalone_creating_worktree_in_root(
                    progress,
                    input.request_id.as_deref(),
                    input.project_id,
                    &worktree_root_path,
                    &workspace_branch,
                    &target_branch,
                );
                let on_before_copy_includes = || {
                    notify_standalone_session_start_progress(
                        progress,
                        input.request_id.as_deref(),
                        input.project_id,
                        IssueSessionStartProgressPhase::CopyingWorktreeIncludes,
                        Some(".worktreeinclude".to_string()),
                    );
                };
                let created = create_worktree_for_branch_with_progress(
                    &project.repo_path,
                    &worktree_root_path,
                    &workspace_branch,
                    &target_branch,
                    Some(&on_before_copy_includes),
                )
                .map_err(worktree_create_error)?;
                notify_standalone_running_setup_if_present(
                    progress,
                    input.request_id.as_deref(),
                    input.project_id,
                    worktree_setup_command.as_deref(),
                );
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
                notify_standalone_session_start_progress(
                    progress,
                    input.request_id.as_deref(),
                    input.project_id,
                    IssueSessionStartProgressPhase::StartingSession,
                    None,
                );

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
                    reused_existing_worktree: false,
                })
            }
        }
    }
}

pub(super) struct StandaloneTuiLaunchPlan {
    pub(super) spawn_command: String,
    pub(super) trailing_prompt: Option<String>,
    pub(super) stdin_prompt: Option<String>,
    pub(super) claude_session_id: Option<String>,
    pub(super) consumed_draft_paths: Vec<PathBuf>,
}

impl AgentSessionService<'_> {
    pub(super) fn prepare_standalone_tui_spawn(
        &self,
        data_dir: &Path,
        session_id: i64,
        launch: &SessionLaunchContext,
        initial_prompt: Option<&str>,
        initial_attachments: Option<&[StandaloneInitialAttachmentInput]>,
    ) -> Result<StandaloneTuiLaunchPlan, CommandError> {
        let (effective_prompt, consumed_draft_paths) = match prepare_tui_prompt_with_attachments(
            data_dir,
            self.issue_repository.connection(),
            session_id,
            initial_prompt,
            initial_attachments,
        ) {
            Ok(prepared) => prepared,
            Err(error) => {
                let _ = self.rollback_standalone_session(data_dir, session_id);
                return Err(error);
            }
        };
        let mut tui_plan = plan_standalone_tui_launch(
            &launch.profile.agent_type,
            &launch.command_snapshot,
            &launch.working_dir,
            effective_prompt.as_deref(),
        );
        if let Err(error) = persist_claude_tui_session_id(
            &self.agent_session_repository,
            session_id,
            tui_plan.claude_session_id.as_deref(),
        ) {
            let _ = self.rollback_standalone_session(data_dir, session_id);
            return Err(error);
        }
        tui_plan.consumed_draft_paths = consumed_draft_paths;
        Ok(tui_plan)
    }
}

pub(super) fn plan_standalone_tui_launch(
    agent_type: &AgentType,
    command_snapshot: &str,
    working_dir: &str,
    effective_prompt: Option<&str>,
) -> StandaloneTuiLaunchPlan {
    let tui_spawn_base =
        descriptor_for(agent_type).prepare_tui_spawn_command(command_snapshot, working_dir);
    let (spawn_base, claude_session_id) =
        plan_claude_tui_session_launch(agent_type, &tui_spawn_base);
    match effective_prompt {
        Some(prompt) => {
            let plan = plan_tui_initial_prompt(agent_type, &spawn_base, prompt);
            let stdin_prompt = plan
                .inject_stdin_after_register
                .then(|| normalize_submitted_prompt(prompt));
            StandaloneTuiLaunchPlan {
                spawn_command: plan.spawn_command,
                trailing_prompt: plan.trailing_prompt,
                stdin_prompt,
                claude_session_id,
                consumed_draft_paths: Vec::new(),
            }
        }
        None => StandaloneTuiLaunchPlan {
            spawn_command: spawn_base,
            trailing_prompt: None,
            stdin_prompt: None,
            claude_session_id,
            consumed_draft_paths: Vec::new(),
        },
    }
}

#[cfg(test)]
#[path = "standalone_prepare_draft_tests.rs"]
mod draft_tests;
