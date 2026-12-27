//! 已完成 Issue 在临时终端打开原始 Agent 会话。不改 Issue / Session 状态，不重写日志。

use std::path::Path;

use crate::agent::descriptor_for;
use crate::agent::provider_descriptor::shell_single_quote;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::db::agent_profile_repository::AgentProfileRow;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::AgentSessionRecord;
use crate::types::agent_session_original::{
    OpenOriginalAgentSessionInput, OpenOriginalAgentSessionResult, OriginalSessionUnavailableReason,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::IssueStatus;
use crate::types::original_session::{
    GetOriginalSessionAvailabilityInput, OriginalSessionAvailabilityResponse,
};

use super::service::{
    agent_session_database_error, backfill_missing_tui_provider_session_id, preferred_session_cwd,
    AgentSessionService,
};
use super::startup_model::resume_model_arg;

pub(super) struct OriginalSessionLaunchSpec {
    pub(super) spawn_command: String,
    pub(super) launch_command: String,
    pub(super) extra_env: Vec<(String, String)>,
}

/// Pure DB rule check without filesystem `is_dir()` calls, safe for session list projection.
pub(super) fn compute_original_session_db_unavailable_reason(
    issue_status: Option<&IssueStatus>,
    is_completed_standalone: bool,
    agent_type: &AgentType,
    provider_session_id: Option<&str>,
) -> Option<OriginalSessionUnavailableReason> {
    if issue_status != Some(&IssueStatus::Completed) && !is_completed_standalone {
        return None;
    }

    let descriptor = descriptor_for(agent_type);
    if !descriptor.ui_capabilities().supports_tui_resume {
        return Some(OriginalSessionUnavailableReason::TuiResumeNotSupported);
    }

    if provider_session_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .is_none()
    {
        return Some(OriginalSessionUnavailableReason::MissingSessionId);
    }

    None
}

/// 纯判定已完成 Issue 或已完成归档独立会话是否允许在临时终端打开原始会话；非完成态固定返回 `None`。
pub(super) fn compute_original_session_unavailable_reason(
    issue_status: Option<&IssueStatus>,
    is_completed_standalone: bool,
    agent_type: &AgentType,
    provider_session_id: Option<&str>,
    workspace_path: Option<&str>,
    working_dir: &str,
    project_repo_path: &str,
) -> Option<OriginalSessionUnavailableReason> {
    if issue_status != Some(&IssueStatus::Completed) && !is_completed_standalone {
        return None;
    }

    if let Some(reason) = compute_original_session_db_unavailable_reason(
        issue_status,
        is_completed_standalone,
        agent_type,
        provider_session_id,
    ) {
        return Some(reason);
    }

    let preferred_cwd = workspace_path
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(working_dir);
    resolve_original_session_working_dir(agent_type, preferred_cwd, project_repo_path).err()
}

pub(super) fn get_original_session_availability(
    service: &AgentSessionService<'_>,
    data_dir: &Path,
    input: GetOriginalSessionAvailabilityInput,
) -> Result<OriginalSessionAvailabilityResponse, CommandError> {
    let project = service.project_by_id(input.project_id)?;
    let session = service.find_project_session(input.project_id, input.session_id)?;
    let issue_status = match session.issue_id {
        Some(issue_id) => service
            .issue_repository
            .find_by_id(issue_id)
            .map_err(agent_session_database_error)?
            .map(|issue| issue.status),
        None => None,
    };
    let is_completed_standalone = super::log_path::is_completed_standalone_session(
        data_dir,
        session.status.clone(),
        session.issue_id,
        &session.log_path,
    );
    let profile = service
        .agent_profile_repository
        .find_profile_by_id(session.agent_profile_id)
        .map_err(agent_session_database_error)?
        .ok_or_else(|| profile_not_found_error(session.agent_profile_id))?;

    let unavailable_reason = compute_original_session_unavailable_reason(
        issue_status.as_ref(),
        is_completed_standalone,
        &profile.agent_type,
        session.provider_session_id.as_deref(),
        session.workspace_path.as_deref(),
        &session.working_dir,
        &project.repo_path,
    );

    Ok(OriginalSessionAvailabilityResponse {
        session_id: session.id,
        unavailable_reason,
    })
}

pub(super) fn resolve_original_session_working_dir(
    agent_type: &AgentType,
    preferred_cwd: &str,
    project_repo_path: &str,
) -> Result<(String, bool), OriginalSessionUnavailableReason> {
    if Path::new(preferred_cwd).is_dir() {
        return Ok((preferred_cwd.to_string(), false));
    }

    let descriptor = descriptor_for(agent_type);
    if !descriptor.supports_original_session_fallback_cwd() {
        return Err(OriginalSessionUnavailableReason::WorkspaceMissingUnsupportedAgent);
    }

    if !Path::new(project_repo_path).is_dir() {
        return Err(OriginalSessionUnavailableReason::ProjectDirMissing);
    }

    Ok((project_repo_path.to_string(), true))
}

pub(super) fn build_original_session_launch_spec(
    data_dir: &Path,
    session: &AgentSessionRecord,
    profile: &AgentProfileRow,
    provider_session_id: &str,
    working_dir: &str,
    used_fallback_dir: bool,
    startup_model: Option<&str>,
) -> OriginalSessionLaunchSpec {
    let descriptor = descriptor_for(&profile.agent_type);
    let base_snapshot = if session.display_mode == "tui" {
        session.command_snapshot.clone()
    } else if profile.command.trim().is_empty() {
        session.command_snapshot.clone()
    } else {
        let candidate = descriptor.build_tui_command_snapshot(
            &profile.command,
            &profile.mode,
            profile.dangerous,
        );
        if candidate.trim().is_empty() {
            session.command_snapshot.clone()
        } else {
            candidate
        }
    };

    let mut resume_command = descriptor.build_original_session_resume_command(
        &base_snapshot,
        provider_session_id,
        used_fallback_dir.then_some(working_dir),
    );
    let mut extra_env = Vec::new();
    if profile.agent_type == AgentType::OpenCode {
        let resume_model =
            resume_model_arg(&profile.agent_type, data_dir, &base_snapshot, startup_model);
        let overrides = descriptor.tui_launch_overrides(&resume_command, resume_model.as_deref());
        resume_command = overrides.command;
        extra_env = overrides.extra_env;
    }
    resume_command = descriptor.prepare_tui_spawn_command(&resume_command, working_dir);

    let spawn_command = format!(
        "cd {} && {}",
        shell_single_quote(working_dir),
        resume_command
    );
    OriginalSessionLaunchSpec {
        spawn_command,
        launch_command: resume_command,
        extra_env,
    }
}

pub(super) fn open_original_agent_session(
    service: &AgentSessionService<'_>,
    data_dir: &Path,
    input: OpenOriginalAgentSessionInput,
    registry: &ProjectTerminalRegistry,
    pty_sessions: &PtySessionManager,
) -> Result<OpenOriginalAgentSessionResult, CommandError> {
    let project = service.project_by_id(input.project_id)?;
    let session = service.find_project_session(input.project_id, input.session_id)?;
    let is_completed_target = match session.issue_id {
        Some(issue_id) => service
            .issue_repository
            .find_by_id(issue_id)
            .map_err(agent_session_database_error)?
            .is_some_and(|issue| issue.status == IssueStatus::Completed),
        None => super::log_path::is_completed_standalone_session(
            data_dir,
            session.status.clone(),
            session.issue_id,
            &session.log_path,
        ),
    };
    if !is_completed_target {
        return Err(validation_error(
            "originalSessionRequiresCompletedIssue",
            "Only completed Issues can open the original Agent session.",
        )
        .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id)));
    }

    let profile = service
        .agent_profile_repository
        .find_profile_by_id(session.agent_profile_id)
        .map_err(agent_session_database_error)?
        .ok_or_else(|| profile_not_found_error(session.agent_profile_id))?;

    let descriptor = descriptor_for(&profile.agent_type);
    if !descriptor.ui_capabilities().supports_tui_resume {
        return Err(validation_error(
            "tuiResumeNotSupported",
            "Current Agent does not support TUI session resume.",
        )
        .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id)));
    }

    let provider_session_id =
        backfill_missing_tui_provider_session_id(service, data_dir, &session, &profile.agent_type)
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .ok_or_else(|| {
                validation_error(
                    "missingResumeSessionId",
                    "Current session is missing a resumable session identifier.",
                )
                .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id))
            })?;

    let preferred_cwd = preferred_session_cwd(&session);
    let (working_dir, used_fallback_dir) = match resolve_original_session_working_dir(
        &profile.agent_type,
        &preferred_cwd,
        &project.repo_path,
    ) {
        Ok(resolved) => resolved,
        Err(OriginalSessionUnavailableReason::WorkspaceMissingUnsupportedAgent) => {
            return Err(validation_error(
                    "originalSessionWorkspaceMissingUnsupported",
                    "The original workspace directory is gone and this Agent cannot resume in the project directory.",
                )
                .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id))
                .with_detail(ErrorDetail::new("Workspace").with_value("path", preferred_cwd)));
        }
        Err(OriginalSessionUnavailableReason::ProjectDirMissing) => {
            return Err(validation_error(
                "originalSessionProjectDirMissing",
                "The original workspace and project directory do not exist.",
            )
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id))
            .with_detail(ErrorDetail::new("Workspace").with_value("path", preferred_cwd))
            .with_detail(ErrorDetail::new("Project").with_value("repoPath", project.repo_path)));
        }
        Err(_) => {
            return Err(validation_error(
                "originalSessionWorkspaceMissingUnsupported",
                "The original workspace directory is unavailable.",
            )
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id)));
        }
    };

    let startup_model = service
        .agent_session_repository
        .startup_model_for_session(session.id)
        .ok()
        .flatten();
    let launch_spec = build_original_session_launch_spec(
        data_dir,
        &session,
        &profile,
        &provider_session_id,
        &working_dir,
        used_fallback_dir,
        startup_model.as_deref(),
    );

    let terminal_name = descriptor.ui_capabilities().model_type_label;
    let created = ProjectTerminalService::spawn_temporary_terminal_command(
        data_dir,
        input.project_id,
        Some(session.id),
        terminal_name,
        working_dir,
        launch_spec.spawn_command,
        launch_spec.launch_command,
        launch_spec.extra_env,
        registry,
        pty_sessions,
    )
    .map_err(|error| spawn_failed_error(session.id, error.message))?;

    Ok(OpenOriginalAgentSessionResult {
        terminal_session_id: created.session_id,
        name: created.name,
        working_dir: created.working_dir,
        launch_command: created.launch_command,
        used_fallback_dir,
    })
}

fn validation_error(reason: &str, message: &str) -> CommandError {
    CommandError::new(CommandErrorCode::AgentSessionValidationFailed, message).with_reason(reason)
}

fn profile_not_found_error(agent_profile_id: i64) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentProfileValidationFailed,
        "Agent Profile does not exist.",
    )
    .with_reason("profileNotFound")
    .with_detail(ErrorDetail::new("AgentProfile").with_value("agentProfileId", agent_profile_id))
}

fn spawn_failed_error(session_id: i64, cause: String) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionStartFailed,
        "Failed to start the original Agent session.",
    )
    .with_reason("originalSessionSpawnFailed")
    .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session_id))
    .with_detail(ErrorDetail::new("Cause").with_value("message", cause))
}
