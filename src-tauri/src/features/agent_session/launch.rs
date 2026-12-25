use std::path::Path;

use super::service::{AgentSessionService, SessionLaunchContext};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::session_handle::AgentSessionError;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_attachment_repository::IssueAttachmentRepository;
use crate::git::worktree::{
    cleanup_worktree, create_worktree_for_issue_with_progress, list_local_branches,
};
use crate::git::worktree_name::issue_worktree_base_name;
use crate::types::agent_session::{
    AgentMessageAttachment, IssueSessionStartProgressPhase, StartAgentSessionInput, WorkspaceMode,
    WorktreeOwner,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::IssueStatus;

use super::log_path::{build_log_path, remove_session_log_file};
use super::multi_session_launch::{
    cleanup_owned_worktree_if_unreferenced, try_resolve_reusable_issue_worktree,
};
use super::service::{
    agent_session_database_error, agent_session_error_to_command_error, agent_session_start_error,
    current_epoch_millis, resolve_target_branch, resolve_worktree_root_path, worktree_create_error,
};
use super::start_progress::{
    notify_issue_creating_worktree_in_root, notify_issue_running_setup_if_present,
    notify_issue_session_start_progress,
};
use super::validation::{
    validate_profile_not_deleted, validate_profile_scope, validate_working_dir,
};
use super::workflow_launch::SessionRegisteredCallback;
use super::worktree_setup::run_worktree_setup_command;
use crate::agent::descriptor_for;

impl AgentSessionService<'_> {
    /// DB commit 之后的共享启动后半段（issue 结构化路径）。
    ///
    /// mark_starting → factory.start → thread_id 回填 → broadcast/register →
    /// initial prompt；失败 unmark/shutdown/rollback。worktree 清理由调用方持有
    /// 的 [`OwnedWorktreeCleanupGuard`] 统一负责，不在本方法内重复执行。
    #[allow(clippy::too_many_arguments)]
    pub(super) fn finish_structured_issue_provider_start_with_hooks(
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
        on_session_registered: Option<&SessionRegisteredCallback>,
        on_session_rolled_back: Option<&SessionRegisteredCallback>,
    ) -> Result<(), CommandError> {
        // DB 事务已 commit（session 为 running），后续 handle 启动 + send_message
        // 仍耗时。mark_starting 让 contains 返回 true，reconcile 据此跳过；
        // register 真实 handle 时自动清除，失败路径需显式 unmark。
        agent_registry.mark_starting(session_id);
        let started = match start_provider_session(factory, request) {
            Ok(started) => started,
            Err(error) => {
                agent_registry.unmark_starting(session_id);
                let _ = self.rollback_failed_structured_issue_session(
                    project_id,
                    issue_id,
                    session_id,
                    previous_issue_status,
                );
                return Err(error);
            }
        };
        if let Err(error) =
            persist_started_session_thread_id(&self.agent_session_repository, session_id, &started)
        {
            agent_registry.unmark_starting(session_id);
            started.handle.shutdown();
            let _ = self.rollback_failed_structured_issue_session(
                project_id,
                issue_id,
                session_id,
                previous_issue_status,
            );
            return Err(error);
        }

        broadcaster.register_session(session_id);
        if let Some(cb) = on_session_registered {
            cb.call(session_id);
        }
        let handle = started.handle;
        // 首条派发消息标记为 initial turn 来源；写 source 同时清空 current_turn_id。
        let _ = self
            .agent_session_repository
            .update_current_turn_source(session_id, "initial");
        let attachments =
            match load_issue_message_attachments(self.issue_repository.connection(), issue_id) {
                Ok(attachments) => attachments,
                Err(error) => {
                    agent_registry.unmark_starting(session_id);
                    handle.shutdown();
                    let _ = self.rollback_failed_structured_issue_session(
                        project_id,
                        issue_id,
                        session_id,
                        previous_issue_status,
                    );
                    if let Some(cb) = on_session_rolled_back {
                        cb.call(session_id);
                    }
                    return Err(error);
                }
            };
        if let Err(error) = handle.send_message(prompt_snapshot.to_string(), attachments) {
            agent_registry.unmark_starting(session_id);
            handle.shutdown();
            let _ = self.rollback_failed_structured_issue_session(
                project_id,
                issue_id,
                session_id,
                previous_issue_status,
            );
            if let Some(cb) = on_session_rolled_back {
                cb.call(session_id);
            }
            return Err(agent_session_error_to_command_error(error));
        }
        super::register_replacing(agent_registry, project_id, session_id, handle);
        remove_session_log_file(previous_archive_path);
        Ok(())
    }

    pub(super) fn prepare_issue_session_launch(
        &self,
        data_dir: &Path,
        input: &StartAgentSessionInput,
        progress: Option<&super::service::IssueSessionStartProgressSink<'_>>,
    ) -> Result<SessionLaunchContext, CommandError> {
        let project = self.project_by_id(input.project_id)?;
        let profile = self
            .agent_profile_repository
            .find_profile_by_id(input.agent_profile_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "Agent Profile 不存在。",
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
                    "该智能体的展示形式只能是 json。",
                )
                .with_reason("displayModeLocked")
                .with_detail(ErrorDetail::new("Field").with_value("name", "displayMode"))
            })?;

        let started_at = current_epoch_millis()?;
        let log_path = build_log_path(
            data_dir,
            input.project_id,
            &format!("issue-{}", input.issue_id),
            input.agent_profile_id,
            started_at,
        )?;
        let command_snapshot =
            descriptor_for(&profile.agent_type).build_launch_command_snapshot(&profile.command);
        let branch_info =
            list_local_branches(&project.repo_path).map_err(agent_session_start_error)?;
        let workspace_mode = input
            .workspace_mode
            .clone()
            .unwrap_or(WorkspaceMode::CurrentBranch);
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
                worktree_setup_command: worktree_setup_command.clone(),
                reused_existing_worktree: false,
            }),
            WorkspaceMode::Worktree => {
                if let Some(reusable) =
                    try_resolve_reusable_issue_worktree(self, &project, input, &branch_info)?
                {
                    notify_issue_session_start_progress(
                        progress,
                        input.project_id,
                        input.issue_id,
                        IssueSessionStartProgressPhase::StartingSession,
                        None,
                    );
                    return Ok(reusable.into_launch_context(
                        profile,
                        log_path,
                        command_snapshot,
                        started_at,
                        branch_info.current_branch,
                        worktree_setup_command,
                    ));
                }

                if let Some(existing) = self
                    .agent_session_repository
                    .find_latest_worktree_session_by_issue_id(input.issue_id)
                    .map_err(agent_session_database_error)?
                {
                    if let Some(workspace_path) = existing.workspace_path.as_deref() {
                        if Path::new(workspace_path).exists() {
                            return Err(CommandError::new(
                                CommandErrorCode::IssueWorktreeOccupied,
                                "同名 worktree 已被占用，请删除后再运行。",
                            )
                            .with_detail(
                                ErrorDetail::new("Issue").with_value("issueId", input.issue_id),
                            )
                            .with_detail(
                                ErrorDetail::new("Worktree")
                                    .with_value("workspacePath", workspace_path),
                            ));
                        }
                    }
                }

                let target_branch =
                    resolve_target_branch(&branch_info, input.target_branch.as_deref())?;
                let worktree_root_path = resolve_worktree_root_path(&project)?;
                let issue_number = self
                    .issue_repository
                    .find_by_id(input.issue_id)
                    .map_err(agent_session_database_error)?
                    .ok_or_else(|| {
                        CommandError::new(CommandErrorCode::IssueNotFound, "Issue 不存在。")
                            .with_reason("issueNotFound")
                            .with_detail(
                                ErrorDetail::new("Issue").with_value("issueId", input.issue_id),
                            )
                    })?
                    .number;
                let workspace_base_name =
                    issue_worktree_base_name(issue_number, Path::new(&project.repo_path));
                let primary_worktree_path =
                    Path::new(&worktree_root_path).join(&workspace_base_name);
                if primary_worktree_path.exists() {
                    return Err(CommandError::new(
                        CommandErrorCode::IssueWorktreeOccupied,
                        "同名 worktree 已被占用，请删除后再运行。",
                    )
                    .with_detail(ErrorDetail::new("Issue").with_value("issueId", input.issue_id))
                    .with_detail(
                        ErrorDetail::new("Worktree")
                            .with_value("workspacePath", primary_worktree_path.to_string_lossy()),
                    ));
                }
                notify_issue_creating_worktree_in_root(
                    progress,
                    input.project_id,
                    input.issue_id,
                    &worktree_root_path,
                    &workspace_base_name,
                    &target_branch,
                );
                let on_before_copy_includes = || {
                    notify_issue_session_start_progress(
                        progress,
                        input.project_id,
                        input.issue_id,
                        IssueSessionStartProgressPhase::CopyingWorktreeIncludes,
                        Some(".worktreeinclude".to_string()),
                    );
                };
                let created = create_worktree_for_issue_with_progress(
                    &project.repo_path,
                    &worktree_root_path,
                    issue_number,
                    &target_branch,
                    Some(&on_before_copy_includes),
                )
                .map_err(worktree_create_error)?;
                notify_issue_running_setup_if_present(
                    progress,
                    input.project_id,
                    input.issue_id,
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
                notify_issue_session_start_progress(
                    progress,
                    input.project_id,
                    input.issue_id,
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

/// 启动期间对 RedWhisk 自建 worktree 的清理守卫。
///
/// `prepare_issue_session_launch` 创建 worktree 后、会话被完整启动前，任何失败
/// 路径都应在返回前删除该 worktree，避免残留未使用的目录与工作分支卡死后续
/// 启动（分支已检出会让 `git worktree add` 失败）。守卫持有清理所需的最小快照
/// （owner + 路径 + 分支），Drop 时 best-effort 清理；会话成功启动后调用方必须
/// `disarm()` 取消清理，避免误删运行中的 worktree。外部/当前分支（External）
/// 与 early-return（owner 非 Redwhisk、路径/分支缺失、项目查询失败）不动。
pub(super) struct OwnedWorktreeCleanupGuard<'a, 'connection> {
    service: &'a AgentSessionService<'connection>,
    project_id: i64,
    worktree_owner: WorktreeOwner,
    reused_existing_worktree: bool,
    workspace_path: Option<String>,
    workspace_branch: Option<String>,
    armed: bool,
}

impl<'a, 'connection> OwnedWorktreeCleanupGuard<'a, 'connection> {
    pub(super) fn new(
        service: &'a AgentSessionService<'connection>,
        project_id: i64,
        launch: &SessionLaunchContext,
    ) -> Self {
        Self {
            service,
            project_id,
            worktree_owner: launch.worktree_owner,
            reused_existing_worktree: launch.reused_existing_worktree,
            workspace_path: launch.workspace_path.clone(),
            workspace_branch: launch.workspace_branch.clone(),
            armed: true,
        }
    }

    pub(super) fn disarm(&mut self) {
        self.armed = false;
    }

    fn cleanup(&self) {
        cleanup_owned_worktree_if_unreferenced(
            self.service,
            self.project_id,
            self.worktree_owner,
            self.reused_existing_worktree,
            self.workspace_path.as_deref(),
            self.workspace_branch.as_deref(),
        );
    }
}

impl Drop for OwnedWorktreeCleanupGuard<'_, '_> {
    fn drop(&mut self) {
        if self.armed {
            self.cleanup();
        }
    }
}

/// 经可注入 factory 启动 provider 会话（构造侧 seam，ADR-0011）。
///
/// 将 `UnsupportedMode` 映射为校验失败，其余走 `agent_session_error_to_command_error`。
pub(super) fn start_provider_session(
    factory: &dyn AgentSessionProviderFactory,
    request: AgentSessionStartRequest,
) -> Result<StartedSession, CommandError> {
    factory.start(request).map_err(|error| match error {
        AgentSessionError::UnsupportedMode(mode) => CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "不支持的 Codex 协作模式。",
        )
        .with_reason("unsupportedCodexMode")
        .with_detail(ErrorDetail::new("Field").with_value("name", "mode"))
        .with_detail(ErrorDetail::new("Value").with_value("mode", mode)),
        other => agent_session_error_to_command_error(other),
    })
}

/// 按 `StartedSession.backfill` 声明写回 thread id；service 不按 agent_type 分支。
pub(super) fn persist_started_session_thread_id(
    repository: &AgentSessionRepository<'_>,
    session_id: i64,
    started: &StartedSession,
) -> Result<(), CommandError> {
    match started.backfill {
        ThreadIdBackfill::Required => {
            let thread_id = started.thread_id.as_deref().ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentSessionStreamFailed,
                    "Agent 会话启动后未拿到 threadId。",
                )
                .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session_id))
            })?;
            repository
                .update_provider_session_id(session_id, thread_id)
                .map_err(agent_session_database_error)?;
        }
        ThreadIdBackfill::WhenPresent => {
            if let Some(thread_id) = started.thread_id.as_deref() {
                repository
                    .update_provider_session_id(session_id, thread_id)
                    .map_err(agent_session_database_error)?;
            }
        }
        ThreadIdBackfill::DeferToStream => {}
    }
    Ok(())
}

/// 把 Issue 附件映射为协议中立的 agent 消息附件（仅保留磁盘上仍存在的文件）。
fn load_issue_message_attachments(
    connection: &rusqlite::Connection,
    issue_id: i64,
) -> Result<Vec<AgentMessageAttachment>, CommandError> {
    let records = IssueAttachmentRepository::new(connection)
        .list_by_issue_id(issue_id)
        .map_err(agent_session_database_error)?;
    Ok(records
        .into_iter()
        .filter(|record| Path::new(&record.absolute_path).is_file())
        .map(|record| AgentMessageAttachment {
            path: record.absolute_path,
            display_name: record.display_name,
            kind: record.kind.into(),
        })
        .collect())
}
