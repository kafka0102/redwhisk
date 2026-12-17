use std::path::Path;

use crate::git::worktree::unique_worktree_path;
use crate::types::agent_session::{
    IssueSessionStartProgressEvent, IssueSessionStartProgressPhase,
    StandaloneSessionStartProgressEvent,
};

use super::service::IssueSessionStartProgressSink;
use super::standalone_prepare::StandaloneSessionStartProgressSink;

fn is_shell_safe_arg(arg: &str) -> bool {
    !arg.is_empty()
        && arg
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | '/' | ':' | '-'))
}

fn shell_quote_arg(arg: &str) -> String {
    if is_shell_safe_arg(arg) {
        return arg.to_string();
    }
    format!("'{}'", arg.replace('\'', "'\\''"))
}

pub(crate) fn format_git_worktree_add_command(
    workspace_branch: &str,
    workspace_path: &str,
    target_branch: &str,
) -> String {
    format!(
        "git worktree add -B {} {} {}",
        shell_quote_arg(workspace_branch),
        shell_quote_arg(workspace_path),
        shell_quote_arg(target_branch),
    )
}

pub(crate) fn trimmed_setup_command(command: Option<&str>) -> Option<String> {
    command
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

pub(crate) fn notify_issue_session_start_progress(
    progress: Option<&IssueSessionStartProgressSink<'_>>,
    project_id: i64,
    issue_id: i64,
    phase: IssueSessionStartProgressPhase,
    command: Option<String>,
) {
    if let Some(sink) = progress {
        sink(IssueSessionStartProgressEvent {
            project_id,
            issue_id,
            phase,
            command,
        });
    }
}

pub(crate) fn notify_issue_creating_worktree_in_root(
    progress: Option<&IssueSessionStartProgressSink<'_>>,
    project_id: i64,
    issue_id: i64,
    worktree_root_path: &str,
    workspace_branch: &str,
    target_branch: &str,
) {
    let worktree_path = unique_worktree_path(Path::new(worktree_root_path), workspace_branch);
    let command = format_git_worktree_add_command(
        workspace_branch,
        &worktree_path.to_string_lossy(),
        target_branch,
    );
    notify_issue_session_start_progress(
        progress,
        project_id,
        issue_id,
        IssueSessionStartProgressPhase::CreatingWorktree,
        Some(command),
    );
}

pub(crate) fn notify_issue_running_setup_if_present(
    progress: Option<&IssueSessionStartProgressSink<'_>>,
    project_id: i64,
    issue_id: i64,
    setup_command: Option<&str>,
) {
    if let Some(setup_cmd) = trimmed_setup_command(setup_command) {
        notify_issue_session_start_progress(
            progress,
            project_id,
            issue_id,
            IssueSessionStartProgressPhase::RunningSetupCommand,
            Some(setup_cmd),
        );
    }
}

fn normalize_request_id(request_id: Option<&str>) -> Option<&str> {
    request_id.map(str::trim).filter(|value| !value.is_empty())
}

pub(crate) fn notify_standalone_session_start_progress(
    progress: Option<&StandaloneSessionStartProgressSink<'_>>,
    request_id: Option<&str>,
    project_id: i64,
    phase: IssueSessionStartProgressPhase,
    command: Option<String>,
) {
    let (Some(sink), Some(request_id)) = (progress, normalize_request_id(request_id)) else {
        return;
    };
    sink(StandaloneSessionStartProgressEvent {
        request_id: request_id.to_string(),
        project_id,
        phase,
        command,
    });
}

pub(crate) fn notify_standalone_creating_worktree_in_root(
    progress: Option<&StandaloneSessionStartProgressSink<'_>>,
    request_id: Option<&str>,
    project_id: i64,
    worktree_root_path: &str,
    workspace_branch: &str,
    target_branch: &str,
) {
    let worktree_path = unique_worktree_path(Path::new(worktree_root_path), workspace_branch);
    let command = format_git_worktree_add_command(
        workspace_branch,
        &worktree_path.to_string_lossy(),
        target_branch,
    );
    notify_standalone_session_start_progress(
        progress,
        request_id,
        project_id,
        IssueSessionStartProgressPhase::CreatingWorktree,
        Some(command),
    );
}

pub(crate) fn notify_standalone_running_setup_if_present(
    progress: Option<&StandaloneSessionStartProgressSink<'_>>,
    request_id: Option<&str>,
    project_id: i64,
    setup_command: Option<&str>,
) {
    if let Some(setup_cmd) = trimmed_setup_command(setup_command) {
        notify_standalone_session_start_progress(
            progress,
            request_id,
            project_id,
            IssueSessionStartProgressPhase::RunningSetupCommand,
            Some(setup_cmd),
        );
    }
}
