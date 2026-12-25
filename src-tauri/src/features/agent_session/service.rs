use std::fs::{self, File};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::agent::agent_event_broadcaster::{AgentEventBroadcaster, TURN_GRACE_MS};
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, DefaultAgentSessionProviderFactory,
    ThreadIdBackfill,
};
use crate::agent::pty_session_manager::{
    read_terminal_snapshot, PtyCommandMode, PtyExitStatus, PtySessionManager, PtySpawnRequest,
};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_profile_repository::{AgentProfileRepository, AgentProfileRow};
use crate::db::agent_session_multi_repository::{
    AgentSessionMultiRepository, IssueSessionWithMetaInsert,
};
use crate::db::agent_session_repository::{AgentSessionListRow, AgentSessionRepository};
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::event_repository::EventRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::IssueService;
use crate::git::worktree::{
    cleanup_worktree, list_local_branches, recreate_issue_worktree_from_base_with_progress,
    restore_worktree_for_branch, GitBranchInfo,
};
use crate::types::agent_profile::{AgentScope, AgentType};
use crate::types::agent_session::{
    AgentSessionAttention, AgentSessionListResponse, AgentSessionPromptKind, AgentSessionStatus,
    DeleteAgentSessionInput, InjectAgentSessionPromptInput, InjectAgentSessionPromptResult,
    IssueSessionStartProgressEvent, ProjectGitBranchListInput, ProjectGitBranchListResult,
    ReadAgentTimelineResult, ResumeAgentSessionInput, ResumeAgentSessionResult, SessionTitleSource,
    SetAgentSessionAttentionInput, SetAgentSessionAttentionResult, StartAgentSessionInput,
    StartAgentSessionResult, UpdateAgentSessionTitleInput, WorkspaceMode, WorktreeOwner,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{
    issue_status_to_str, CompleteIssueCleanInput, CompleteIssueManualInput,
    DeleteIssueWorktreeInput, DeleteIssueWorktreeResult, GetIssueWorktreeStatusInput, IssueRecord,
    IssueStatus, IssueWorktreeStatusResult,
};
use crate::types::issue_action::{IssueActionActor, IssueActionType};
use crate::types::project::{ProjectSummary, ProjectWorktreeLocation};
use crate::types::session_event::SessionEventType;

use super::claude_tui_session_id::prepare_issue_tui_launch_plan;
use super::codex_session_id_capture::should_attempt_codex_session_capture;
use super::launch::{start_provider_session, OwnedWorktreeCleanupGuard};
use super::log_path::{
    build_issue_runtime_structured_log_path, build_pending_structured_log_path,
    is_archived_issue_log_path, is_completed_standalone_session,
};
use super::multi_session_launch::{
    acquire_session_worktree_lease_in_transaction, validate_issue_session_launch_policy,
    LaunchPolicyRejection,
};
use super::tui_hook_env::build_tui_spawn_env;
#[cfg(test)]
pub(super) use super::tui_provider_session_capture::backfill_missing_grok_provider_session_id;
pub(super) use super::tui_provider_session_capture::{
    backfill_missing_tui_provider_session_id, refresh_provider_session_id_in_data_dir,
    spawn_launch_provider_session_id_capture,
};
use super::validation::{
    validate_injected_prompt, validate_profile_not_deleted, validate_profile_scope,
    validate_prompt_snapshot, validate_session_title,
};
use super::worktree_setup::run_worktree_setup_command;
use crate::agent::descriptor_for;

pub(super) const STARTUP_CHECK_TOTAL_MS: u64 = 500;
pub(super) const STARTUP_CHECK_INTERVAL_MS: u64 = 25;
const ATTENTION_SNAPSHOT_MAX_BYTES: usize = 32_768;

pub(super) struct SessionLaunchContext {
    pub(super) profile: AgentProfileRow,
    pub(super) working_dir: String,
    pub(super) log_path: String,
    pub(super) command_snapshot: String,
    pub(super) started_at: i64,
    pub(super) workspace_mode: WorkspaceMode,
    pub(super) target_branch: Option<String>,
    pub(super) workspace_branch: Option<String>,
    pub(super) workspace_path: Option<String>,
    pub(super) origin_branch: Option<String>,
    pub(super) worktree_owner: WorktreeOwner,
    pub(super) worktree_root_path: Option<String>,
    pub(super) worktree_setup_command: Option<String>,
    pub(super) reused_existing_worktree: bool,
}

/// `session_started` 事件里记下的 provider 面向启动参数。
///
/// 结构化（json）会话的 argv 每次 spawn 现算，续接与切形态重拉各有一条独立路径：
/// 只有把这些真正下发的 mode / dangerous / model 记进审计事件，才能在不复现的情况下
/// 回答「这次跑的是不是全权限、哪个模型」，也才能复查重建路径有没有漏传启动参数。
#[derive(Clone, Copy)]
pub(super) struct SessionSpawnParams<'a> {
    pub(super) agent_type: &'a AgentType,
    pub(super) mode_id: &'a str,
    pub(super) dangerous: bool,
    /// 下发给 provider 的模型入参；未指定模型时为 `None`。
    pub(super) model: Option<&'a str>,
}

/// 把 [`SessionSpawnParams`] 以扁平键并进 `session_started` 的 payload。
///
/// `spawn` 为 `None` 表示本次没有真正拉起进程（幂等短路），不加这些键。
pub(super) fn merge_spawn_params(
    mut payload: serde_json::Value,
    spawn: Option<SessionSpawnParams<'_>>,
) -> serde_json::Value {
    let Some(spawn) = spawn else {
        return payload;
    };
    if let Some(object) = payload.as_object_mut() {
        object.insert("agentType".to_string(), json!(spawn.agent_type.as_db_str()));
        object.insert("modeId".to_string(), json!(spawn.mode_id));
        object.insert("dangerous".to_string(), json!(spawn.dangerous));
        object.insert("model".to_string(), json!(spawn.model));
    }
    payload
}

#[derive(Debug)]
pub struct AgentSessionRuntimeListResult {
    pub response: AgentSessionListResponse,
    pub pruned_runtime_session_ids: Vec<i64>,
}

pub type IssueSessionStartProgressSink<'a> =
    dyn Fn(IssueSessionStartProgressEvent) + Send + Sync + 'a;

pub struct AgentSessionService<'connection> {
    pub(super) issue_repository: IssueRepository<'connection>,
    pub(super) project_repository: ProjectRepository<'connection>,
    pub(super) agent_profile_repository: AgentProfileRepository<'connection>,
    pub(super) agent_session_repository: AgentSessionRepository<'connection>,
}

impl<'connection> AgentSessionService<'connection> {
    pub fn new(
        issue_repository: IssueRepository<'connection>,
        project_repository: ProjectRepository<'connection>,
        agent_profile_repository: AgentProfileRepository<'connection>,
        agent_session_repository: AgentSessionRepository<'connection>,
    ) -> Self {
        Self {
            issue_repository,
            project_repository,
            agent_profile_repository,
            agent_session_repository,
        }
    }

    pub fn start_agent_session(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
    ) -> Result<StartAgentSessionResult, CommandError> {
        self.start_agent_session_internal(data_dir, input, None, None)
    }

    pub fn start_agent_session_with_progress(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
        progress: &IssueSessionStartProgressSink<'_>,
    ) -> Result<StartAgentSessionResult, CommandError> {
        self.start_agent_session_internal(data_dir, input, None, Some(progress))
    }

    /// 标记当前 turn 来源为 `follow_up`（用户在 session 中追问）。在 send_message
    /// 前调用：写 source 同时清空 current_turn_id，待 TurnStarted 回流时由
    /// broadcaster 写入新 turn_id。completion turn 自动评论提取仅在 source 为
    /// completion 时触发，故 follow_up turn 不会发表评论。
    pub fn record_follow_up_turn_source(&self, session_id: i64) -> Result<(), CommandError> {
        self.agent_session_repository
            .update_current_turn_source(session_id, "follow_up")
            .map_err(agent_session_database_error)?;
        Ok(())
    }

    pub fn start_agent_session_with_pty(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
        pty_sessions: &PtySessionManager,
    ) -> Result<StartAgentSessionResult, CommandError> {
        self.start_agent_session_internal(data_dir, input, Some(pty_sessions), None)
    }

    pub fn start_agent_session_with_runtime(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
    ) -> Result<StartAgentSessionResult, CommandError> {
        self.start_agent_session_with_runtime_progress(
            data_dir,
            input,
            pty_sessions,
            agent_registry,
            broadcaster,
            None,
        )
    }

    pub fn start_agent_session_with_runtime_progress(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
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
            &super::workflow_launch::InternalSessionLaunchExtras::default(),
            &DefaultAgentSessionProviderFactory,
        )
    }

    /// 查询 Issue 最近一次 worktree 模式 session 的残留状态。
    ///
    /// 退回 Backlog 会软删旧 session 但不清理 worktree 目录与分支；再次运行前
    /// 前端据此判断是否需要弹出"删除同名 worktree"确认框。
    pub fn get_issue_worktree_status(
        &self,
        input: GetIssueWorktreeStatusInput,
    ) -> Result<IssueWorktreeStatusResult, CommandError> {
        self.project_by_id(input.project_id)?;

        let session = self
            .agent_session_repository
            .find_latest_worktree_session_by_issue_id(input.issue_id)
            .map_err(agent_session_database_error)?;

        let Some(session) = session else {
            return Ok(IssueWorktreeStatusResult {
                exists: false,
                can_delete: false,
                workspace_path: None,
                workspace_branch: None,
            });
        };

        let workspace_path = session.workspace_path.clone();
        let exists = workspace_path
            .as_deref()
            .is_some_and(|path| Path::new(path).exists());
        let can_delete = exists && session.worktree_owner == WorktreeOwner::Redwhisk;

        Ok(IssueWorktreeStatusResult {
            exists,
            can_delete,
            workspace_path: if exists { workspace_path } else { None },
            workspace_branch: if exists {
                session.workspace_branch.clone()
            } else {
                None
            },
        })
    }

    /// 删除 Issue 关联的 RedWhisk worktree（目录 + 工作分支 + prune）。
    ///
    /// 仅允许删除 `WorktreeOwner::Redwhisk` 管理的 worktree；外部 worktree 由
    /// 完成流程的二次确认处理，不在此处删除。
    pub fn delete_issue_worktree(
        &self,
        input: DeleteIssueWorktreeInput,
    ) -> Result<DeleteIssueWorktreeResult, CommandError> {
        let project = self.project_by_id(input.project_id)?;

        let session = self
            .agent_session_repository
            .find_latest_worktree_session_by_issue_id(input.issue_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::IssueValidationFailed,
                    "未找到关联的 worktree，无需删除。",
                )
                .with_reason("worktreeNotFound")
                .with_detail(ErrorDetail::new("Issue").with_value("issueId", input.issue_id))
            })?;

        if session.worktree_owner != WorktreeOwner::Redwhisk {
            return Err(CommandError::new(
                CommandErrorCode::IssueValidationFailed,
                "当前 worktree 非 RedWhisk 管理，无法删除。",
            )
            .with_reason("worktreeNotManaged")
            .with_detail(ErrorDetail::new("Issue").with_value("issueId", input.issue_id)));
        }

        let Some(workspace_path) = session.workspace_path.as_deref() else {
            return Err(CommandError::new(
                CommandErrorCode::IssueValidationFailed,
                "关联 worktree 缺少工作目录信息，无法删除。",
            )
            .with_reason("worktreeMissingWorkDir")
            .with_detail(ErrorDetail::new("Issue").with_value("issueId", input.issue_id)));
        };

        super::worktree_cleanup_gate::can_physically_cleanup_managed_worktree(
            self.issue_repository.connection(),
            input.project_id,
            workspace_path,
            &[],
            "worktreeHasRunningTurn",
        )?;

        if !Path::new(workspace_path).exists() {
            let _ = super::worktree_cleanup_gate::mark_worktree_cleaned(
                self.issue_repository.connection(),
                workspace_path,
            );
            return Ok(DeleteIssueWorktreeResult {
                issue_id: input.issue_id,
                deleted: false,
                workspace_path: Some(workspace_path.to_string()),
            });
        }

        let workspace_branch = session.workspace_branch.as_deref().ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::IssueValidationFailed,
                "关联 worktree 缺少工作分支信息，无法删除。",
            )
            .with_reason("worktreeMissingBranch")
            .with_detail(ErrorDetail::new("Issue").with_value("issueId", input.issue_id))
        })?;

        cleanup_worktree(&project.repo_path, workspace_path, workspace_branch).map_err(
            |error| {
                CommandError::new(
                    CommandErrorCode::AgentSessionStartFailed,
                    "删除 worktree 失败。",
                )
                .with_reason("worktreeDeleteFailed")
                .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
            },
        )?;
        super::worktree_cleanup_gate::mark_worktree_cleaned(
            self.issue_repository.connection(),
            workspace_path,
        )?;

        Ok(DeleteIssueWorktreeResult {
            issue_id: input.issue_id,
            deleted: true,
            workspace_path: Some(workspace_path.to_string()),
        })
    }

    pub fn get_issue_worktree_status_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: GetIssueWorktreeStatusInput,
    ) -> Result<IssueWorktreeStatusResult, CommandError> {
        let database = DatabaseConfig::new(&data_dir)
            .open()
            .map_err(CommandError::from)?;
        MigrationRunner::default()
            .run(&database.connection)
            .map_err(agent_session_database_error)?;

        AgentSessionService::new(
            IssueRepository::new(&database.connection),
            ProjectRepository::new(&database.connection),
            AgentProfileRepository::new(&database.connection),
            AgentSessionRepository::new(&database.connection),
        )
        .get_issue_worktree_status(input)
    }

    pub fn delete_issue_worktree_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: DeleteIssueWorktreeInput,
    ) -> Result<DeleteIssueWorktreeResult, CommandError> {
        let database = DatabaseConfig::new(&data_dir)
            .open()
            .map_err(CommandError::from)?;
        MigrationRunner::default()
            .run(&database.connection)
            .map_err(agent_session_database_error)?;

        AgentSessionService::new(
            IssueRepository::new(&database.connection),
            ProjectRepository::new(&database.connection),
            AgentProfileRepository::new(&database.connection),
            AgentSessionRepository::new(&database.connection),
        )
        .delete_issue_worktree(input)
    }

    fn start_agent_session_internal(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
        pty_sessions: Option<&PtySessionManager>,
        progress: Option<&IssueSessionStartProgressSink<'_>>,
    ) -> Result<StartAgentSessionResult, CommandError> {
        let project_id = input.project_id;
        let launch = self.prepare_issue_session_launch(data_dir.as_ref(), &input, progress)?;
        // 与 `start_agent_session_with_runtime_progress` 同理：创建 worktree 后
        // 启动失败自动清理，成功启动后 disarm。
        let mut worktree_cleanup = OwnedWorktreeCleanupGuard::new(self, project_id, &launch);
        let result = self.start_agent_session_internal_with_launch(
            data_dir,
            input,
            launch,
            pty_sessions,
            None,
        );
        match result {
            Ok(success) => {
                worktree_cleanup.disarm();
                self.touch_project_issue_activity(project_id)?;
                Ok(success)
            }
            Err(error) => Err(error),
        }
    }

    pub(super) fn map_launch_policy_rejection(
        issue_id: i64,
        rejection: LaunchPolicyRejection,
    ) -> CommandError {
        match rejection {
            LaunchPolicyRejection::AlreadyExists(existing_session) => CommandError::new(
                CommandErrorCode::AgentSessionAlreadyExists,
                "当前 Issue 已存在关联 Agent Session。",
            )
            .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
            .with_detail(
                ErrorDetail::new("AgentSession")
                    .with_value("sessionId", existing_session.id)
                    .with_value(
                        "status",
                        format!("{:?}", existing_session.status).to_lowercase(),
                    ),
            ),
            LaunchPolicyRejection::OnlyBacklogCanStart(status) => CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Only planning or backlog Issues can start an Agent Session.",
            )
            .with_reason("onlyBacklogCanStart")
            .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
            .with_detail(
                ErrorDetail::new("IssueStatus")
                    .with_value("status", format!("{status:?}").to_lowercase()),
            ),
        }
    }

    pub(super) fn start_agent_session_internal_with_launch(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
        launch: SessionLaunchContext,
        pty_sessions: Option<&PtySessionManager>,
        agent_registry: Option<&AgentSessionRegistry>,
    ) -> Result<StartAgentSessionResult, CommandError> {
        let prompt_snapshot = validate_prompt_snapshot(&input.prompt_snapshot)?;
        let validated = validate_issue_session_launch_policy(self, &input)?;
        let issue = validated.issue;
        let previous_issue_status = validated.previous_issue_status;
        let from_status = issue_status_to_str(&previous_issue_status);

        // ADR-0022：能作 CLI 参数则注入参数；否则 register 后再写 stdin。
        // codex/claude/grok → trailing argv；opencode → --prompt；其它 → stdin+CR。
        let (prompt_plan, claude_session_id) = prepare_issue_tui_launch_plan(
            &launch.profile.agent_type,
            &launch.command_snapshot,
            &launch.working_dir,
            &prompt_snapshot,
        );

        let normalized_prompt = normalize_submitted_prompt(&prompt_snapshot);
        // session id 在事务提交后才存在。hook 环境要这个 id，所以 PTY 在提交后再拉起。
        let mut child = if pty_sessions.is_none() {
            let mut child = spawn_agent_process(
                &launch.profile,
                &launch.working_dir,
                &launch.log_path,
                prompt_plan.trailing_prompt.as_deref(),
            )?;
            ensure_process_started(&mut child, &launch.command_snapshot)?;
            Some(child)
        } else {
            None
        };
        // 注意：不得在 register（启动 master reader）之前向 pending PTY write_input。
        // 仅 StdinSubmit 回退路径会在 register 后写 stdin；若子进程已大量写 stdout
        // 却无人 drain，再写 stdin 会因 PTY 双向缓冲回压死锁。
        let startup_snapshot = super::startup_model_display::resolve_startup_model_snapshot(
            &launch.profile.agent_type,
            super::startup_model::user_home_for_startup_model(data_dir.as_ref()),
            &launch.profile.command,
            input.model.as_deref(),
        );

        let transaction = self
            .issue_repository
            .connection()
            .unchecked_transaction()
            .map_err(agent_session_database_error)?;

        let mut marked_starting_session_id: Option<i64> = None;

        let transaction_result: Result<StartAgentSessionResult, rusqlite::Error> = (|| {
            let session =
                AgentSessionMultiRepository::insert_issue_session_with_meta_in_transaction(
                    &transaction,
                    IssueSessionWithMetaInsert {
                        project_id: input.project_id,
                        issue_id: issue.id,
                        agent_profile_id: input.agent_profile_id,
                        workflow_skill_name: input.workflow_skill_name.as_deref(),
                        working_dir: &launch.working_dir,
                        command_snapshot: &launch.command_snapshot,
                        prompt_snapshot: &prompt_snapshot,
                        workspace_mode: &launch.workspace_mode,
                        target_branch: launch.target_branch.as_deref(),
                        workspace_branch: launch.workspace_branch.as_deref(),
                        workspace_path: launch.workspace_path.as_deref(),
                        origin_branch: launch.origin_branch.as_deref(),
                        worktree_owner: launch.worktree_owner,
                        worktree_root_path: launch.worktree_root_path.as_deref(),
                        worktree_setup_command: launch.worktree_setup_command.as_deref(),
                        log_path: &launch.log_path,
                        display_mode: launch.profile.display_mode.as_str(),
                        started_at: launch.started_at,
                        session_kind: validated.session_kind,
                        parent_session_id: validated.parent_session_id,
                        workflow_run_node_id: validated.workflow_run_node_id,
                    },
                )?;
            acquire_session_worktree_lease_in_transaction(
                &transaction,
                &session,
                launch.started_at,
            )?;
            if pty_sessions.is_some() {
                if let Some(registry) = agent_registry {
                    registry.mark_starting(session.id);
                    marked_starting_session_id = Some(session.id);
                }
            }
            AgentSessionRepository::set_startup_model_snapshot_in_transaction(
                &transaction,
                session.id,
                startup_snapshot.model.as_deref(),
                startup_snapshot.display_name.as_deref(),
            )?;

            let updated_issue = IssueRepository::update_status_in_transaction(
                &transaction,
                input.project_id,
                issue.id,
                IssueStatus::Running,
            )?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)?;

            let session_event_payload = json!({
                "sessionId": session.id,
                "issueId": issue.id,
                "agentProfileId": input.agent_profile_id,
                "status": "running",
                "logPath": launch.log_path,
            })
            .to_string();
            EventRepository::insert_session_event_in_transaction(
                &transaction,
                session.id,
                SessionEventType::SessionStarted,
                &session_event_payload,
                launch.started_at,
            )?;

            let issue_action_payload = json!({
                "sessionId": session.id,
                "fromStatus": from_status,
                "toStatus": "running",
                "agentProfileId": input.agent_profile_id,
            })
            .to_string();
            EventRepository::insert_issue_action_in_transaction(
                &transaction,
                issue.id,
                IssueActionType::AgentSessionStarted,
                &issue_action_payload,
                updated_issue.updated_at,
                IssueActionActor::User { profile_id: 1 },
            )?;

            transaction.commit()?;

            Ok(StartAgentSessionResult {
                session_id: session.id,
                issue_id: issue.id,
            })
        })();

        match transaction_result {
            Ok(result) => {
                self.persist_issue_claude_tui_session_id(
                    &input,
                    result.session_id,
                    previous_issue_status.clone(),
                    claude_session_id.as_deref(),
                    agent_registry,
                    child.as_mut(),
                )?;

                spawn_launch_provider_session_id_capture(
                    data_dir.as_ref(),
                    result.session_id,
                    &launch.profile.agent_type,
                    &launch.profile.display_mode,
                    &launch.command_snapshot,
                    &launch.working_dir,
                    launch.started_at,
                );

                if let Some(pty_sessions) = pty_sessions {
                    let (spawn_cmd, extra_env) = self.prepare_issue_tui_skill_launch(
                        data_dir.as_ref(),
                        &input,
                        &launch,
                        result.session_id,
                        &previous_issue_status,
                        agent_registry,
                        prompt_plan.spawn_command.clone(),
                    )?;
                    let pending_pty = match pty_sessions.spawn_pending(&PtySpawnRequest {
                        mode: PtyCommandMode::ExecReplace,
                        command: spawn_cmd,
                        working_dir: launch.working_dir.clone(),
                        log_path: launch.log_path.clone(),
                        discard_log: false,
                        initial_prompt: prompt_plan.trailing_prompt.clone(),
                        rows: 32,
                        cols: 120,
                        startup_check_total_ms: STARTUP_CHECK_TOTAL_MS,
                        startup_check_interval_ms: STARTUP_CHECK_INTERVAL_MS,
                        extra_env,
                    }) {
                        Ok(pending) => pending,
                        Err(error) => {
                            self.rollback_issue_tui_start(
                                &input,
                                result.session_id,
                                previous_issue_status.clone(),
                                agent_registry,
                            );
                            return Err(agent_session_start_error(error));
                        }
                    };
                    let data_dir = data_dir.as_ref().to_path_buf();
                    let data_dir_for_exit = data_dir.clone();
                    if let Err(error) = pty_sessions.register_for_project(
                        input.project_id,
                        result.session_id,
                        pending_pty,
                        move |exit_status| {
                            let _ = AgentSessionService::record_session_termination_in_data_dir(
                                &data_dir_for_exit,
                                result.session_id,
                                exit_status,
                            );
                        },
                    ) {
                        error.pending.terminate();
                        let _ = AgentSessionService::record_session_termination_in_data_dir(
                            &data_dir,
                            result.session_id,
                            PtyExitStatus { exit_code: None },
                        );
                        self.rollback_issue_tui_start(
                            &input,
                            result.session_id,
                            previous_issue_status.clone(),
                            agent_registry,
                        );
                        return Err(agent_session_start_error(error.message));
                    }
                    if let Some(registry) = agent_registry {
                        registry.unmark_starting(result.session_id);
                    }

                    // reader 已启动后再注入首条 prompt（仅 CLI 无法携带时），避免 PTY 回压死锁。
                    if prompt_plan.inject_stdin_after_register {
                        if let Err(error) =
                            pty_sessions.write_input(result.session_id, &normalized_prompt)
                        {
                            let _ = pty_sessions.kill(result.session_id);
                            let _ = AgentSessionService::record_session_termination_in_data_dir(
                                &data_dir,
                                result.session_id,
                                PtyExitStatus { exit_code: None },
                            );
                            let _ = self.rollback_failed_structured_issue_session(
                                input.project_id,
                                input.issue_id,
                                result.session_id,
                                previous_issue_status,
                            );
                            return Err(agent_session_start_error(error));
                        }
                    }
                } else if let Some(child) = child.take() {
                    let data_dir = data_dir.as_ref().to_path_buf();
                    let session_id = result.session_id;
                    thread::spawn(move || {
                        let mut child = child;
                        let exit_status = child
                            .wait()
                            .ok()
                            .map(|status| PtyExitStatus {
                                exit_code: status.code(),
                            })
                            .unwrap_or(PtyExitStatus { exit_code: None });
                        let _ = AgentSessionService::record_session_termination_in_data_dir(
                            &data_dir,
                            session_id,
                            exit_status,
                        );
                    });
                }
                Ok(result)
            }
            Err(error) => {
                if let (Some(registry), Some(session_id)) =
                    (agent_registry, marked_starting_session_id)
                {
                    registry.unmark_starting(session_id);
                }
                if let Some(mut child) = child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                Err(agent_session_transaction_error_for_issue(
                    self.issue_repository.connection(),
                    error,
                    input.issue_id,
                ))
            }
        }
    }

    #[cfg(test)]
    pub(super) fn start_structured_issue_agent_session(
        &self,
        data_dir: &Path,
        input: StartAgentSessionInput,
        launch: SessionLaunchContext,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        factory: &dyn AgentSessionProviderFactory,
    ) -> Result<StartAgentSessionResult, CommandError> {
        self.start_structured_issue_agent_session_with_extras(
            data_dir,
            input,
            launch,
            agent_registry,
            broadcaster,
            factory,
            &super::workflow_launch::InternalSessionLaunchExtras::default(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn start_structured_issue_agent_session_with_extras(
        &self,
        data_dir: &Path,
        input: StartAgentSessionInput,
        launch: SessionLaunchContext,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        factory: &dyn AgentSessionProviderFactory,
        extras: &super::workflow_launch::InternalSessionLaunchExtras,
    ) -> Result<StartAgentSessionResult, CommandError> {
        let prompt_snapshot = validate_prompt_snapshot(&input.prompt_snapshot)?;
        let validated = validate_issue_session_launch_policy(self, &input)?;
        let issue = validated.issue;
        let previous_issue_status = validated.previous_issue_status;
        let from_status = issue_status_to_str(&previous_issue_status);

        let previous_archive_path =
            self.previous_issue_archive_log_path(data_dir, input.issue_id)?;
        let pending_log_path =
            build_pending_structured_log_path(data_dir, input.project_id, launch.started_at)?;
        let startup_snapshot = super::startup_model_display::resolve_startup_model_snapshot(
            &launch.profile.agent_type,
            super::startup_model::user_home_for_startup_model(data_dir),
            &launch.profile.command,
            input.model.as_deref(),
        );
        let mut marked_starting_session_id: Option<i64> = None;
        let transaction = self
            .issue_repository
            .connection()
            .unchecked_transaction()
            .map_err(agent_session_database_error)?;

        let transaction_result: Result<StartAgentSessionResult, rusqlite::Error> = (|| {
            let session =
                AgentSessionMultiRepository::insert_issue_session_with_meta_in_transaction(
                    &transaction,
                    IssueSessionWithMetaInsert {
                        project_id: input.project_id,
                        issue_id: issue.id,
                        agent_profile_id: input.agent_profile_id,
                        workflow_skill_name: input.workflow_skill_name.as_deref(),
                        working_dir: &launch.working_dir,
                        command_snapshot: &launch.command_snapshot,
                        prompt_snapshot: &prompt_snapshot,
                        workspace_mode: &launch.workspace_mode,
                        target_branch: launch.target_branch.as_deref(),
                        workspace_branch: launch.workspace_branch.as_deref(),
                        workspace_path: launch.workspace_path.as_deref(),
                        origin_branch: launch.origin_branch.as_deref(),
                        worktree_owner: launch.worktree_owner,
                        worktree_root_path: launch.worktree_root_path.as_deref(),
                        worktree_setup_command: launch.worktree_setup_command.as_deref(),
                        log_path: &pending_log_path,
                        display_mode: "json",
                        started_at: launch.started_at,
                        session_kind: validated.session_kind,
                        parent_session_id: validated.parent_session_id,
                        workflow_run_node_id: validated.workflow_run_node_id,
                    },
                )?;
            acquire_session_worktree_lease_in_transaction(
                &transaction,
                &session,
                launch.started_at,
            )?;
            agent_registry.mark_starting(session.id);
            marked_starting_session_id = Some(session.id);
            AgentSessionRepository::set_startup_model_snapshot_in_transaction(
                &transaction,
                session.id,
                startup_snapshot.model.as_deref(),
                startup_snapshot.display_name.as_deref(),
            )?;
            let structured_log_path = build_issue_runtime_structured_log_path(
                data_dir,
                input.project_id,
                issue.number,
                session.number,
            )
            .map_err(command_error_to_sqlite)?;
            let session = AgentSessionRepository::update_log_path_in_transaction(
                &transaction,
                session.id,
                &structured_log_path,
            )?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)?;

            let updated_issue = if extras.preserve_issue_status {
                issue.clone()
            } else {
                IssueRepository::update_status_in_transaction(
                    &transaction,
                    input.project_id,
                    issue.id,
                    IssueStatus::Running,
                )?
                .ok_or(rusqlite::Error::QueryReturnedNoRows)?
            };

            let session_event_payload = merge_spawn_params(
                json!({
                    "sessionId": session.id,
                    "issueId": issue.id,
                    "agentProfileId": input.agent_profile_id,
                    "status": "running",
                    "structuredStream": true,
                    "logPath": session.log_path,
                }),
                Some(SessionSpawnParams {
                    agent_type: &launch.profile.agent_type,
                    mode_id: &launch.profile.mode,
                    dangerous: launch.profile.dangerous,
                    model: input.model.as_deref(),
                }),
            )
            .to_string();
            EventRepository::insert_session_event_in_transaction(
                &transaction,
                session.id,
                SessionEventType::SessionStarted,
                &session_event_payload,
                launch.started_at,
            )?;

            let to_status = issue_status_to_str(&updated_issue.status);
            let issue_action_payload = json!({
                "sessionId": session.id,
                "fromStatus": from_status,
                "toStatus": to_status,
                "agentProfileId": input.agent_profile_id,
            })
            .to_string();
            EventRepository::insert_issue_action_in_transaction(
                &transaction,
                issue.id,
                IssueActionType::AgentSessionStarted,
                &issue_action_payload,
                updated_issue.updated_at,
                IssueActionActor::User { profile_id: 1 },
            )?;

            transaction.commit()?;

            Ok(StartAgentSessionResult {
                session_id: session.id,
                issue_id: issue.id,
            })
        })();

        let result = transaction_result.map_err(|error| {
            if let Some(session_id) = marked_starting_session_id {
                agent_registry.unmark_starting(session_id);
            }
            agent_session_transaction_error_for_issue(
                self.issue_repository.connection(),
                error,
                input.issue_id,
            )
        })?;
        // `mark_starting` 已在 DB commit 前落位，覆盖后续 skill materialization、
        // gate MCP 注入、provider 启动与首条 prompt 派发窗口，避免并发 reconcile
        // 将刚创建的 session 误判为重启遗留并标成 stopped。register 真实 handle 时
        // 自动清除该标记，失败路径需显式 unmark。
        self.finish_issue_structured_with_skills_and_extras(
            data_dir,
            &input,
            &launch,
            &prompt_snapshot,
            result.session_id,
            previous_issue_status,
            previous_archive_path.as_deref(),
            agent_registry,
            broadcaster,
            factory,
            extras,
        )?;
        Ok(result)
    }

    pub fn list_agent_sessions(
        &self,
        project_id: i64,
    ) -> Result<AgentSessionListResponse, CommandError> {
        self.list_agent_sessions_in_dir(None, project_id)
    }

    pub fn runtime_session_ids_to_cleanup(
        &self,
        project_id: i64,
        registered_session_ids: &[i64],
    ) -> Result<Vec<i64>, CommandError> {
        self.ensure_project_exists(project_id)?;
        self.agent_session_repository
            .list_runtime_cleanup_candidates(project_id, registered_session_ids)
            .map_err(agent_session_database_error)
    }

    pub fn get_project_git_branches(
        &self,
        input: ProjectGitBranchListInput,
    ) -> Result<ProjectGitBranchListResult, CommandError> {
        let project = self.project_by_id(input.project_id)?;
        let branch_info =
            list_local_branches(&project.repo_path).map_err(agent_session_start_error)?;

        Ok(ProjectGitBranchListResult {
            current_branch: branch_info.current_branch,
            local_branches: branch_info.local_branches,
            has_worktree_include: crate::git::worktree_include::has_repo_worktree_include_file(
                &project.repo_path,
            ),
        })
    }

    pub fn reconcile_unrecoverable_running_sessions(
        &self,
        project_id: i64,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<(), CommandError> {
        self.ensure_project_exists(project_id)?;

        let running_sessions = self
            .agent_session_repository
            .list_running_by_project_id(project_id)
            .map_err(agent_session_database_error)?;

        for session in running_sessions {
            if pty_sessions.contains(session.id) || agent_registry.contains(session.id) {
                continue;
            }

            self.mark_session_stopped_after_restart(&session)?;
        }

        Ok(())
    }

    fn ensure_project_exists(&self, project_id: i64) -> Result<(), CommandError> {
        self.project_by_id(project_id).map(|_| ())
    }

    pub(super) fn project_by_id(
        &self,
        project_id: i64,
    ) -> Result<crate::types::project::ProjectSummary, CommandError> {
        self.project_repository
            .find_by_id(project_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::ProjectNotFound, "Project 不存在。")
                    .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id))
            })
    }

    pub fn set_session_attention(
        &self,
        input: SetAgentSessionAttentionInput,
    ) -> Result<SetAgentSessionAttentionResult, CommandError> {
        let session = self.find_project_session(input.project_id, input.session_id)?;
        if session.status != AgentSessionStatus::Running {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "只有运行中的 Agent Session 可以更新关注状态。",
            )
            .with_reason("mustBeRunningToUpdateFollow")
            .with_detail(
                ErrorDetail::new("AgentSession").with_value("sessionId", input.session_id),
            ));
        }

        if session.attention == input.attention {
            return Ok(SetAgentSessionAttentionResult {
                session_id: session.id,
                attention: session.attention,
            });
        }

        let updated_at = current_epoch_millis()?;
        let updated_session = self
            .agent_session_repository
            .update_attention(input.session_id, input.attention.clone(), updated_at)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentSessionPersistenceFailed,
                    "Agent Session 关注状态更新失败。",
                )
                .with_reason("followStatusUpdateFailed")
                .with_detail(
                    ErrorDetail::new("AgentSession").with_value("sessionId", input.session_id),
                )
            })?;

        let payload = json!({
            "sessionId": session.id,
            "issueId": session.issue_id,
            "attention": attention_literal(&input.attention),
            "trigger": "manual",
        })
        .to_string();
        let event_type = match input.attention {
            AgentSessionAttention::Requested => SessionEventType::SessionAttentionRequested,
            AgentSessionAttention::None => SessionEventType::SessionAttentionCleared,
        };

        let transaction = self
            .issue_repository
            .connection()
            .unchecked_transaction()
            .map_err(agent_session_database_error)?;
        EventRepository::insert_session_event_in_transaction(
            &transaction,
            session.id,
            event_type,
            &payload,
            updated_at,
        )
        .map_err(agent_session_database_error)?;
        transaction.commit().map_err(agent_session_database_error)?;

        Ok(SetAgentSessionAttentionResult {
            session_id: updated_session.id,
            attention: updated_session.attention,
        })
    }

    pub fn inject_session_prompt(
        &self,
        input: InjectAgentSessionPromptInput,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<InjectAgentSessionPromptResult, CommandError> {
        let prompt = validate_injected_prompt(&input.prompt)?;
        let session = self.find_project_session(input.project_id, input.session_id)?;
        let submitted_prompt = normalize_submitted_prompt(&prompt);

        // 按 Session 展示形式快照选择运行时通道（ADR-0022）；membership 只检查是否在跑。
        let runtime_prompt =
            match super::lifecycle::runtime_transport_from_raw(&session.display_mode)? {
                super::lifecycle::RuntimeTransport::InteractiveTui => submitted_prompt,
                super::lifecycle::RuntimeTransport::StructuredJson => prompt.clone(),
            };
        super::lifecycle::inject_prompt(
            &session.display_mode,
            session.id,
            &runtime_prompt,
            super::lifecycle::InjectRuntimePorts {
                pty: pty_sessions,
                registry: agent_registry,
            },
        )?;
        self.clear_attention_after_successful_input(input.session_id)?;

        let provider_session_id = session.provider_session_id.clone();
        let recorded_at = current_epoch_millis()?;
        let payload = json!({
            "sessionId": session.id,
            "issueId": session.issue_id,
            "kind": prompt_kind_literal(&input.kind),
            "prompt": prompt,
            "submitted": true,
            "providerSessionId": provider_session_id,
        })
        .to_string();

        let transaction = self
            .issue_repository
            .connection()
            .unchecked_transaction()
            .map_err(agent_session_database_error)?;
        EventRepository::insert_session_event_in_transaction(
            &transaction,
            session.id,
            SessionEventType::SessionPromptInjected,
            &payload,
            recorded_at,
        )
        .map_err(agent_session_database_error)?;
        transaction.commit().map_err(agent_session_database_error)?;
        if session.issue_id.is_some() {
            self.touch_project_issue_activity(session.project_id)?;
        }

        Ok(InjectAgentSessionPromptResult {
            session_id: session.id,
            provider_session_id,
        })
    }

    pub(super) fn reconcile_running_session_attention_for_row(
        &self,
        row: &AgentSessionListRow,
    ) -> Result<AgentSessionAttention, CommandError> {
        if row.status != AgentSessionStatus::Running
            || row.attention == AgentSessionAttention::Requested
            || (row.display_mode == "json" && row.log_path.ends_with(".jsonl"))
            || !session_log_has_new_output(&row.log_path, row.last_active_at)
        {
            return Ok(row.attention.clone());
        }

        let snapshot =
            read_terminal_snapshot(Path::new(&row.log_path), ATTENTION_SNAPSHOT_MAX_BYTES)
                .map_err(agent_session_start_error)?;

        if !snapshot_ends_with_codex_input_prompt(&snapshot) {
            return Ok(row.attention.clone());
        }

        let updated_at = current_epoch_millis()?;
        let updated_session = self
            .agent_session_repository
            .update_attention(row.session_id, AgentSessionAttention::Requested, updated_at)
            .map_err(agent_session_database_error)?;

        Ok(updated_session
            .map(|record| record.attention)
            .unwrap_or(AgentSessionAttention::Requested))
    }

    fn clear_attention_after_successful_input(&self, session_id: i64) -> Result<(), CommandError> {
        let updated_at = current_epoch_millis()?;
        self.agent_session_repository
            .update_attention(session_id, AgentSessionAttention::None, updated_at)
            .map_err(agent_session_database_error)?;
        Ok(())
    }

    pub(super) fn find_project_session(
        &self,
        project_id: i64,
        session_id: i64,
    ) -> Result<crate::types::agent_session::AgentSessionRecord, CommandError> {
        self.ensure_project_exists(project_id)?;
        let session = self
            .agent_session_repository
            .find_by_id(session_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::IssueNotFound, "Agent Session 不存在。")
                    .with_reason("sessionNotFound")
                    .with_detail(
                        ErrorDetail::new("AgentSession").with_value("sessionId", session_id),
                    )
            })?;

        if session.project_id != project_id {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Agent Session 不属于当前 Project。",
            )
            .with_reason("sessionNotInProject")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session_id))
            .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id)));
        }

        Ok(session)
    }

    /// 结构化 Agent Session 命令的归属校验入口。
    ///
    /// 与私有 `find_project_session` 行为一致（确保 project 存在 + session
    /// 归属该 project），但公开给命令层调用，供 `send_agent_message` 等
    /// 结构化命令在操作句柄前校验 session 归属。
    pub fn find_project_session_record(
        &self,
        project_id: i64,
        session_id: i64,
    ) -> Result<crate::types::agent_session::AgentSessionRecord, CommandError> {
        self.find_project_session(project_id, session_id)
    }

    /// 查询指定 session 的 agent 类型与启动命令（经 profile / snapshot 反查）。
    ///
    /// 供 `list_agent_models` 按命令解析 Codex `CODEX_HOME`：`codex-asxs`
    /// 读 `~/.codex/profiles/asxs`，而不是默认 `~/.codex`。
    pub fn find_session_agent_identity(
        &self,
        project_id: i64,
        session_id: i64,
    ) -> Result<(AgentType, String), CommandError> {
        let session = self.find_project_session(project_id, session_id)?;
        let profile = self
            .agent_profile_repository
            .find_profile_by_id(session.agent_profile_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentSessionValidationFailed,
                    "Agent Session 关联的 Agent Profile 不存在。",
                )
                .with_reason("profileNotFound")
                .with_detail(
                    ErrorDetail::new("AgentProfile")
                        .with_value("profileId", session.agent_profile_id),
                )
            })?;
        let command = if session.command_snapshot.trim().is_empty() {
            profile.command
        } else {
            session.command_snapshot
        };
        Ok((profile.agent_type, command))
    }

    /// 按「项目（可选）+ Agent Profile」查模型目录用的 Profile 校验与取数。
    ///
    /// 供 `list_agent_profile_models`（Run Dialog 启动前与工作室详情查模型）与
    /// `list_agent_slash_commands` 共用同一份 Profile 校验语义：
    /// `project_id` 为 `Some(pid)` 时与 `prepare_issue_session_launch` 一致；
    /// `project_id` 为 `None` 时仅放行 `AgentScope::Global`，拒绝 `AgentScope::Project`。
    pub fn find_profile_for_models_query(
        &self,
        project_id: Option<i64>,
        agent_profile_id: i64,
    ) -> Result<crate::db::agent_profile_repository::AgentProfileRow, CommandError> {
        let profile = self
            .agent_profile_repository
            .find_profile_by_id(agent_profile_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "Agent Profile 不存在。",
                )
                .with_reason("profileNotFound")
                .with_detail(
                    ErrorDetail::new("AgentProfile").with_value("agentProfileId", agent_profile_id),
                )
            })?;
        validate_profile_not_deleted(&profile)?;
        match project_id {
            Some(pid) => validate_profile_scope(&profile, pid)?,
            None => {
                if profile.scope != AgentScope::Global {
                    return Err(CommandError::new(
                        CommandErrorCode::AgentSessionValidationFailed,
                        "Project-level Agent Profile cannot be queried without a projectId.",
                    )
                    .with_reason("profileScopeMismatch")
                    .with_detail(
                        ErrorDetail::new("AgentProfile").with_value("agentProfileId", profile.id),
                    ));
                }
            }
        }
        Ok(profile)
    }

    pub fn delete_standalone_session(
        &self,
        project_id: i64,
        session_id: i64,
    ) -> Result<crate::types::agent_session::DeleteAgentSessionResult, CommandError> {
        self.delete_standalone_session_with_runtime(
            DeleteAgentSessionInput {
                project_id,
                session_id,
                delete_worktree: false,
            },
            None,
            None,
        )
    }

    pub fn update_standalone_session_title(
        &self,
        input: UpdateAgentSessionTitleInput,
    ) -> Result<crate::types::agent_session::UpdateAgentSessionTitleResult, CommandError> {
        let session = self.find_project_session(input.project_id, input.session_id)?;
        if session.issue_id.is_some() {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "关联 Issue 的 Agent Session 不能从 Sessions 视图修改标题。",
            )
            .with_reason("linkedSessionCannotRename")
            .with_detail(
                ErrorDetail::new("AgentSession").with_value("sessionId", input.session_id),
            ));
        }

        let title = validate_session_title(&input.title)?;
        let updated_at = current_epoch_millis()?;
        let updated = AgentSessionStandaloneRepository::new(self.issue_repository.connection())
            .update_title_with_source(
                input.session_id,
                &title,
                SessionTitleSource::User,
                updated_at,
            )
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentSessionPersistenceFailed,
                    "Agent Session 标题更新失败。",
                )
                .with_reason("titleUpdateFailed")
                .with_detail(
                    ErrorDetail::new("AgentSession").with_value("sessionId", input.session_id),
                )
            })?;

        Ok(crate::types::agent_session::UpdateAgentSessionTitleResult {
            session_id: updated.id,
            title: updated.title.unwrap_or(title),
        })
    }

    #[cfg(test)]
    pub fn read_agent_timeline(
        &self,
        project_id: i64,
        session_id: i64,
        handle: Option<Arc<dyn AgentSessionHandle>>,
        since_log_offset: Option<u64>,
    ) -> Result<ReadAgentTimelineResult, CommandError> {
        self.read_agent_timeline_with_bounds(project_id, session_id, handle, since_log_offset, None)
    }

    pub fn read_agent_timeline_with_bounds(
        &self,
        project_id: i64,
        session_id: i64,
        handle: Option<Arc<dyn AgentSessionHandle>>,
        since_log_offset: Option<u64>,
        before_log_offset: Option<u64>,
    ) -> Result<ReadAgentTimelineResult, CommandError> {
        let session = self.find_project_session(project_id, session_id)?;
        super::lifecycle::read_timeline_for_session_with_bounds(
            &session,
            handle,
            since_log_offset,
            before_log_offset,
        )
    }

    pub fn read_timeline_item_at_offset(
        &self,
        project_id: i64,
        session_id: i64,
        log_offset: u64,
    ) -> Result<crate::types::agent_session_stream::AgentTimelineItem, CommandError> {
        let session = self.find_project_session(project_id, session_id)?;
        super::read_timeline_item_at_log_offset(&session.log_path, log_offset)
    }
}

pub(super) fn project_completion_capabilities(_repo_path: &str) -> (bool, bool) {
    // TODO(Impl-D): 重写为统一检测+弹框流程；当前 completion_policy 已移除，
    // completion 流程行为待重写，暂时返回全部不可用。
    (false, false)
}

impl AgentSessionService<'_> {
    pub fn start_agent_session_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: StartAgentSessionInput,
    ) -> Result<StartAgentSessionResult, CommandError> {
        let database = DatabaseConfig::new(&data_dir)
            .open()
            .map_err(CommandError::from)?;
        MigrationRunner::default()
            .run(&database.connection)
            .map_err(agent_session_database_error)?;

        AgentSessionService::new(
            IssueRepository::new(&database.connection),
            ProjectRepository::new(&database.connection),
            AgentProfileRepository::new(&database.connection),
            AgentSessionRepository::new(&database.connection),
        )
        .start_agent_session(data_dir, input)
    }

    fn previous_issue_archive_log_path(
        &self,
        data_dir: &Path,
        issue_id: i64,
    ) -> Result<Option<String>, CommandError> {
        let previous_session = self
            .agent_session_repository
            .find_latest_session_by_issue_id(issue_id)
            .map_err(agent_session_database_error)?;
        Ok(previous_session
            .filter(|session| is_archived_issue_log_path(data_dir, &session.log_path))
            .map(|session| session.log_path))
    }

    pub fn resume_agent_session_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: ResumeAgentSessionInput,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        pty_sessions: &PtySessionManager,
    ) -> Result<ResumeAgentSessionResult, CommandError> {
        Self::resume_agent_session_with_issue_flag_in_data_dir(
            data_dir,
            input,
            agent_registry,
            broadcaster,
            pty_sessions,
        )
        .map(|(result, _)| result)
    }

    pub fn open_original_agent_session(
        &self,
        data_dir: &Path,
        input: crate::types::agent_session_original::OpenOriginalAgentSessionInput,
        registry: &crate::features::project_terminal::ProjectTerminalRegistry,
        pty_sessions: &PtySessionManager,
    ) -> Result<crate::types::agent_session_original::OpenOriginalAgentSessionResult, CommandError>
    {
        super::original_session::open_original_agent_session(
            self,
            data_dir,
            input,
            registry,
            pty_sessions,
        )
    }

    pub fn resume_agent_session(
        &self,
        data_dir: &Path,
        input: ResumeAgentSessionInput,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        pty_sessions: &PtySessionManager,
    ) -> Result<ResumeAgentSessionResult, CommandError> {
        self.resume_agent_session_with_issue_flag(
            data_dir,
            input,
            agent_registry,
            broadcaster,
            pty_sessions,
        )
        .map(|(result, _)| result)
    }

    pub(super) fn resume_agent_session_with_issue_flag(
        &self,
        data_dir: &Path,
        input: ResumeAgentSessionInput,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        pty_sessions: &PtySessionManager,
    ) -> Result<(ResumeAgentSessionResult, bool), CommandError> {
        self.resume_agent_session_with_issue_flag_and_progress(
            data_dir,
            input,
            agent_registry,
            broadcaster,
            pty_sessions,
            None,
        )
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn resume_agent_session_with_factory(
        &self,
        data_dir: &Path,
        input: ResumeAgentSessionInput,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        pty_sessions: &PtySessionManager,
        factory: &dyn AgentSessionProviderFactory,
    ) -> Result<ResumeAgentSessionResult, CommandError> {
        self.resume_agent_session_with_issue_flag_and_progress_and_factory(
            data_dir,
            input,
            agent_registry,
            broadcaster,
            pty_sessions,
            None,
            factory,
        )
        .map(|(result, _)| result)
    }

    pub(super) fn resume_agent_session_with_issue_flag_and_progress(
        &self,
        data_dir: &Path,
        input: ResumeAgentSessionInput,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        pty_sessions: &PtySessionManager,
        progress: Option<&IssueSessionStartProgressSink<'_>>,
    ) -> Result<(ResumeAgentSessionResult, bool), CommandError> {
        self.resume_agent_session_with_issue_flag_and_progress_and_factory(
            data_dir,
            input,
            agent_registry,
            broadcaster,
            pty_sessions,
            progress,
            &DefaultAgentSessionProviderFactory,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn resume_agent_session_with_issue_flag_and_progress_and_factory(
        &self,
        data_dir: &Path,
        input: ResumeAgentSessionInput,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        pty_sessions: &PtySessionManager,
        progress: Option<&IssueSessionStartProgressSink<'_>>,
        factory: &dyn AgentSessionProviderFactory,
    ) -> Result<(ResumeAgentSessionResult, bool), CommandError> {
        let session = self.find_project_session(input.project_id, input.session_id)?;

        // 统一门禁：running / review 与未归档独立 Session 可续接；已完成仅显式重开放行；backlog 拒绝。
        let Some(issue_id) = session.issue_id else {
            if is_completed_standalone_session(
                data_dir,
                session.status.clone(),
                session.issue_id,
                &session.log_path,
            ) {
                return Err(CommandError::new(
                    CommandErrorCode::AgentSessionValidationFailed,
                    "Completed standalone Sessions cannot continue running.",
                )
                .with_reason("completedStandaloneSessionCannotRun")
                .with_detail(
                    ErrorDetail::new("AgentSession").with_value("sessionId", session.id),
                ));
            }
            let result = self.resume_agent_session_body(
                data_dir,
                &session,
                input.project_id,
                input.workspace_branch.as_deref(),
                false,
                agent_registry,
                broadcaster,
                pty_sessions,
                factory,
                None,
            )?;
            return Ok((result, false));
        };
        let issue = self
            .issue_repository
            .find_by_id(issue_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::IssueNotFound, "Issue 不存在。")
                    .with_reason("issueNotFound")
                    .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
            })?;
        let issue_status = issue.status.clone();
        super::seven_stage_resume::validate_resume_issue_status(
            issue_id,
            session.id,
            issue_status.clone(),
            input.reopen_completed,
        )?;

        let reopen_completed = input.reopen_completed && issue_status == IssueStatus::Completed;
        let result = self.resume_agent_session_body(
            data_dir,
            &session,
            input.project_id,
            input.workspace_branch.as_deref(),
            reopen_completed,
            agent_registry,
            broadcaster,
            pty_sessions,
            factory,
            progress,
        )?;
        if reopen_completed {
            super::seven_stage_resume::mark_resumed_issue_running(
                self,
                input.project_id,
                issue_id,
                session.id,
                "completed",
                true,
            )?;
        } else if issue_status == IssueStatus::Blocked {
            super::seven_stage_resume::mark_resumed_issue_running(
                self,
                input.project_id,
                issue_id,
                session.id,
                "blocked",
                false,
            )?;
        }
        self.touch_project_issue_activity(input.project_id)?;
        Ok((result, true))
    }

    #[allow(clippy::too_many_arguments)]
    fn resume_agent_session_body(
        &self,
        data_dir: &Path,
        session: &crate::types::agent_session::AgentSessionRecord,
        project_id: i64,
        workspace_branch: Option<&str>,
        reopen_completed: bool,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        pty_sessions: &PtySessionManager,
        factory: &dyn AgentSessionProviderFactory,
        progress: Option<&IssueSessionStartProgressSink<'_>>,
    ) -> Result<ResumeAgentSessionResult, CommandError> {
        // 幂等：structured live handle / TUI 活跃 PTY / mark_starting 均 short-circuit。
        if let Some(handle) = agent_registry.get(session.id) {
            let active_thread_id = handle
                .thread_id()
                .or_else(|| {
                    session
                        .provider_session_id
                        .clone()
                        .filter(|value| !value.trim().is_empty())
                })
                .unwrap_or_default();
            self.mark_structured_session_resumed(session, &active_thread_id, None, None)?;
            Ok(ResumeAgentSessionResult {
                session_id: session.id,
                thread_id: active_thread_id,
            })
        } else if pty_sessions.contains(session.id) || agent_registry.contains(session.id) {
            let active_thread_id = session
                .provider_session_id
                .clone()
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_default();
            self.mark_structured_session_resumed(session, &active_thread_id, None, None)?;
            Ok(ResumeAgentSessionResult {
                session_id: session.id,
                thread_id: active_thread_id,
            })
        } else {
            match super::lifecycle::runtime_transport_from_raw(&session.display_mode)? {
                super::lifecycle::RuntimeTransport::InteractiveTui => self
                    .resume_tui_agent_session(
                        data_dir,
                        session,
                        project_id,
                        workspace_branch,
                        reopen_completed,
                        agent_registry,
                        pty_sessions,
                        progress,
                    ),
                super::lifecycle::RuntimeTransport::StructuredJson => self
                    .resume_structured_agent_session_with_progress(
                        data_dir,
                        session,
                        project_id,
                        workspace_branch,
                        reopen_completed,
                        agent_registry,
                        broadcaster,
                        factory,
                        progress,
                    ),
            }
        }
    }

    /// 续接 / 切形态重建 provider 进程时，按 Session 的启动期模型还原 CLI 模型入参。
    ///
    /// 落库存的是发给 LLM 的模型参数（Grok 别名场景下是 wire 名），交由
    /// `startup_model::resume_model_arg` 反查回当时的模型 id / 别名。
    pub(super) fn resume_model_arg(
        &self,
        profile: &AgentProfileRow,
        data_dir: &Path,
        command: &str,
        session_id: i64,
    ) -> Result<Option<String>, CommandError> {
        let startup_model = self
            .agent_session_repository
            .startup_model_for_session(session_id)
            .map_err(agent_session_database_error)?;
        Ok(super::startup_model::resume_model_arg(
            &profile.agent_type,
            data_dir,
            command,
            startup_model.as_deref(),
        ))
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    fn resume_structured_agent_session(
        &self,
        data_dir: &Path,
        session: &crate::types::agent_session::AgentSessionRecord,
        project_id: i64,
        workspace_branch: Option<&str>,
        reopen_completed: bool,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        factory: &dyn AgentSessionProviderFactory,
    ) -> Result<ResumeAgentSessionResult, CommandError> {
        self.resume_structured_agent_session_with_progress(
            data_dir,
            session,
            project_id,
            workspace_branch,
            reopen_completed,
            agent_registry,
            broadcaster,
            factory,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn resume_structured_agent_session_with_progress(
        &self,
        data_dir: &Path,
        session: &crate::types::agent_session::AgentSessionRecord,
        project_id: i64,
        workspace_branch: Option<&str>,
        reopen_completed: bool,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        factory: &dyn AgentSessionProviderFactory,
        progress: Option<&IssueSessionStartProgressSink<'_>>,
    ) -> Result<ResumeAgentSessionResult, CommandError> {
        let thread_id = session
            .provider_session_id
            .clone()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentSessionValidationFailed,
                    "当前 Session 缺少可续接的会话标识。",
                )
                .with_reason("missingResumeSessionId")
                .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id))
            })?;

        let profile = self
            .agent_profile_repository
            .find_profile_by_id(session.agent_profile_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "Agent Profile 不存在。",
                )
                .with_reason("profileNotFound")
                .with_detail(
                    ErrorDetail::new("AgentProfile")
                        .with_value("agentProfileId", session.agent_profile_id),
                )
            })?;
        let descriptor = descriptor_for(&profile.agent_type);
        let binary = if session.command_snapshot.trim().is_empty() {
            descriptor.fallback_command_when_snapshot_empty()
        } else {
            session.command_snapshot.clone()
        };
        let session = self.prepare_reopen_workspace(session, workspace_branch, progress)?;
        let log_path = self.prepare_reopened_runtime_log(data_dir, &session, reopen_completed)?;
        let cwd = self.resolve_session_cwd_for_resume(&session)?;
        agent_registry.mark_starting(session.id);
        // 续接沿用启动期模型（落库的是发给 LLM 的参数，按目录反查回当时的模型入参）。
        let resume_model = self.resume_model_arg(&profile, data_dir, &binary, session.id)?;
        let runtime =
            descriptor.resolve_runtime_config(data_dir, &binary, resume_model.as_deref(), None);
        let spawn_overrides = super::skill_materialization::resolve_resume_skill_materialization(
            self.issue_repository.connection(),
            data_dir,
            &session,
            &profile.agent_type,
        );
        let started = match start_provider_session(
            factory,
            AgentSessionStartRequest {
                agent_type: profile.agent_type.clone(),
                project_id,
                session_id: session.id,
                binary,
                cwd,
                // 结构化路径的 argv 每次 spawn 现算（不像 TUI 把 `--always-approve`
                // 冻结在 command_snapshot 里），续接必须沿用 profile 的权限策略，
                // 否则 Grok 会退回「逐条命令问审批」，表现为莫名其妙的权限卡。
                mode_id: Some(profile.mode.clone()),
                dangerous: profile.dangerous,
                model: runtime.model,
                effort: runtime.effort,
                resume_thread_id: Some(thread_id.clone()),
                broadcaster: broadcaster.clone(),
                config_home: runtime.config_home,
                spawn_overrides,
            },
        ) {
            Ok(started) => started,
            Err(error) => {
                agent_registry.unmark_starting(session.id);
                return Err(error);
            }
        };
        let resumed_thread_id = started
            .thread_id
            .clone()
            .unwrap_or_else(|| thread_id.clone());
        if started.backfill == ThreadIdBackfill::Required && started.thread_id.is_none() {
            agent_registry.unmark_starting(session.id);
            started.handle.shutdown();
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionStreamFailed,
                "Agent 会话启动后未拿到 threadId。",
            )
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id)));
        }
        if let Err(error) = self.mark_structured_session_resumed(
            &session,
            &resumed_thread_id,
            Some(log_path.as_str()),
            Some(SessionSpawnParams {
                agent_type: &profile.agent_type,
                mode_id: &profile.mode,
                dangerous: profile.dangerous,
                model: resume_model.as_deref(),
            }),
        ) {
            agent_registry.unmark_starting(session.id);
            started.handle.shutdown();
            return Err(error);
        }
        broadcaster.register_session(session.id);
        agent_registry.register(project_id, session.id, started.handle);

        Ok(ResumeAgentSessionResult {
            session_id: session.id,
            thread_id: resumed_thread_id,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn resume_tui_agent_session(
        &self,
        data_dir: &Path,
        session: &crate::types::agent_session::AgentSessionRecord,
        project_id: i64,
        workspace_branch: Option<&str>,
        reopen_completed: bool,
        agent_registry: &AgentSessionRegistry,
        pty_sessions: &PtySessionManager,
        progress: Option<&IssueSessionStartProgressSink<'_>>,
    ) -> Result<ResumeAgentSessionResult, CommandError> {
        let profile = self
            .agent_profile_repository
            .find_profile_by_id(session.agent_profile_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "Agent profile does not exist.",
                )
                .with_reason("profileNotFound")
                .with_detail(
                    ErrorDetail::new("AgentProfile")
                        .with_value("agentProfileId", session.agent_profile_id),
                )
            })?;
        let thread_id =
            backfill_missing_tui_provider_session_id(self, data_dir, session, &profile.agent_type)
                .ok_or_else(|| {
                    CommandError::new(
                        CommandErrorCode::AgentSessionValidationFailed,
                        "Current session is missing a resumable session id.",
                    )
                    .with_reason("missingResumeSessionId")
                    .with_detail(
                        ErrorDetail::new("AgentSession").with_value("sessionId", session.id),
                    )
                })?;
        let descriptor = descriptor_for(&profile.agent_type);
        if !descriptor.ui_capabilities().supports_tui_resume {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "当前 Agent 不支持 TUI 会话续接。",
            )
            .with_reason("tuiResumeNotSupported")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id)));
        }

        let session = self.prepare_reopen_workspace(session, workspace_branch, progress)?;
        let log_path = self.prepare_reopened_runtime_log(data_dir, &session, reopen_completed)?;
        let cwd = self.resolve_session_cwd_for_resume(&session)?;
        // resume 命令现算，不改写 DB 中的 command_snapshot；不注入 prompt。
        let resume_model = self
            .resume_model_arg(&profile, data_dir, &session.command_snapshot, session.id)
            .ok()
            .flatten();
        let mut resume_command =
            descriptor.build_tui_resume_command(&session.command_snapshot, &thread_id);
        if profile.agent_type == crate::types::agent_profile::AgentType::OpenCode {
            resume_command = descriptor
                .tui_launch_overrides(&resume_command, resume_model.as_deref())
                .command;
        }
        resume_command = descriptor.prepare_tui_spawn_command(&resume_command, &cwd);
        let mut extra_env = build_tui_spawn_env(
            &profile.agent_type,
            session.id,
            &resume_command,
            resume_model.as_deref(),
        );
        let skill_overrides = super::skill_materialization::resolve_resume_skill_materialization(
            self.issue_repository.connection(),
            data_dir,
            &session,
            &profile.agent_type,
        );
        super::skill_materialization::merge_tui_overrides(
            &mut resume_command,
            &mut extra_env,
            &skill_overrides,
        );

        agent_registry.mark_starting(session.id);
        let pending_pty = match pty_sessions.spawn_pending(&PtySpawnRequest {
            mode: PtyCommandMode::ExecReplace,
            command: resume_command,
            working_dir: cwd.clone(),
            log_path: log_path.clone(),
            discard_log: false,
            initial_prompt: None,
            rows: 32,
            cols: 120,
            startup_check_total_ms: STARTUP_CHECK_TOTAL_MS,
            startup_check_interval_ms: STARTUP_CHECK_INTERVAL_MS,
            extra_env,
        }) {
            Ok(pending) => pending,
            Err(error) => {
                agent_registry.unmark_starting(session.id);
                return Err(CommandError::new(
                    CommandErrorCode::AgentSessionStartFailed,
                    "TUI Session 续接启动失败。",
                )
                .with_reason("tuiResumeSpawnFailed")
                .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id))
                .with_detail(ErrorDetail::new("Cause").with_value("message", error)));
            }
        };

        // TUI 路径的启动参数冻结在 `command_snapshot` 里，按快照重放，无需另记。
        if let Err(error) = self.mark_structured_session_resumed(
            &session,
            &thread_id,
            Some(log_path.as_str()),
            None,
        ) {
            agent_registry.unmark_starting(session.id);
            pending_pty.terminate();
            return Err(error);
        }

        let data_dir_for_exit = data_dir.to_path_buf();
        let session_id = session.id;
        if let Err(error) = pty_sessions.register_for_project(
            project_id,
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
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionStartFailed,
                "TUI Session 续接注册失败。",
            )
            .with_reason("tuiResumeSpawnFailed")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session_id))
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.message)));
        }

        agent_registry.unmark_starting(session_id);

        // 尽力回写 Provider 会话标识；失败不阻断 resume 成功。
        if should_attempt_codex_session_capture(&session.command_snapshot) {
            let data_dir_buf = data_dir.to_path_buf();
            let working_dir = cwd;
            let started_at = session.started_at;
            thread::spawn(move || {
                refresh_provider_session_id_in_data_dir(
                    &data_dir_buf,
                    session_id,
                    &working_dir,
                    started_at,
                );
            });
        }

        Ok(ResumeAgentSessionResult {
            session_id,
            thread_id,
        })
    }

    pub fn resolve_session_cwd_for_model_list(
        &self,
        session: &crate::types::agent_session::AgentSessionRecord,
    ) -> Result<String, CommandError> {
        let cwd = preferred_session_cwd(session);
        if Path::new(&cwd).is_dir() {
            return Ok(cwd);
        }

        let project = self.find_project_summary(session.project_id)?;
        if Path::new(&project.repo_path).is_dir() {
            return Ok(project.repo_path);
        }

        Err(missing_session_workspace_error(
            session,
            &cwd,
            "Agent Session 工作区不存在，模型列表不可用。",
        )
        .with_reason("workspaceMissingForModelList"))
    }

    fn resolve_session_cwd_for_resume(
        &self,
        session: &crate::types::agent_session::AgentSessionRecord,
    ) -> Result<String, CommandError> {
        let cwd = preferred_session_cwd(session);
        if Path::new(&cwd).is_dir() {
            return Ok(cwd);
        }

        let project = self.find_project_summary(session.project_id)?;
        if should_restore_redwhisk_worktree(session) {
            let workspace_path = session.workspace_path.as_deref().unwrap_or(&cwd);
            let workspace_branch = session.workspace_branch.as_deref().unwrap_or_default();
            restore_worktree_for_branch(&project.repo_path, workspace_path, workspace_branch)
                .map_err(agent_session_start_error)?;
            run_worktree_setup_command(workspace_path, session.worktree_setup_command.as_deref())?;
            if Path::new(workspace_path).is_dir() {
                return Ok(workspace_path.to_string());
            }
        }

        Err(missing_session_workspace_error(
            session,
            &cwd,
            "Agent Session 工作区不存在，无法恢复。",
        )
        .with_reason("workspaceMissingForResume"))
    }

    fn find_project_summary(
        &self,
        project_id: i64,
    ) -> Result<crate::types::project::ProjectSummary, CommandError> {
        self.project_repository
            .find_by_id(project_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::ProjectNotFound, "Project 不存在。")
                    .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id))
            })
    }

    fn prepare_reopen_workspace(
        &self,
        session: &crate::types::agent_session::AgentSessionRecord,
        requested_branch: Option<&str>,
        progress: Option<&IssueSessionStartProgressSink<'_>>,
    ) -> Result<crate::types::agent_session::AgentSessionRecord, CommandError> {
        let mut session = session.clone();
        let Some(requested_branch) = requested_branch
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            return Ok(session);
        };
        if !should_restore_redwhisk_worktree(&session) {
            return Ok(session);
        }
        let cwd = preferred_session_cwd(&session);
        if Path::new(&cwd).is_dir() {
            return Ok(session);
        }

        let project = self.find_project_summary(session.project_id)?;
        if !crate::git::worktree::branch_exists(&project.repo_path, requested_branch)
            .map_err(agent_session_start_error)?
        {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "指定的本地分支不存在，不能新建同名分支。",
            )
            .with_reason("workspaceBranchMissing")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id))
            .with_detail(
                ErrorDetail::new("GitBranch").with_value("branch", requested_branch.to_string()),
            ));
        }

        let workspace_branch = session.workspace_branch.clone().ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Agent Session 缺少可重建的工作分支。",
            )
            .with_reason("workspaceBranchMissing")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id))
        })?;
        let workspace_path = session.workspace_path.clone().unwrap_or(cwd);
        let emit_progress = |phase, command| {
            if let Some(issue_id) = session.issue_id {
                super::start_progress::notify_issue_session_start_progress(
                    progress,
                    session.project_id,
                    issue_id,
                    phase,
                    command,
                );
            }
        };
        emit_progress(
            crate::types::agent_session::IssueSessionStartProgressPhase::CreatingWorktree,
            Some(super::start_progress::format_git_worktree_add_command(
                &workspace_branch,
                &workspace_path,
                requested_branch,
            )),
        );
        let on_before_copy_includes = || {
            emit_progress(
                crate::types::agent_session::IssueSessionStartProgressPhase::CopyingWorktreeIncludes,
                Some(".worktreeinclude".to_string()),
            );
        };
        recreate_issue_worktree_from_base_with_progress(
            &project.repo_path,
            &workspace_path,
            &workspace_branch,
            requested_branch,
            Some(&on_before_copy_includes),
        )
        .map_err(agent_session_start_error)?;
        if let Some(setup_cmd) =
            super::start_progress::trimmed_setup_command(session.worktree_setup_command.as_deref())
        {
            emit_progress(
                crate::types::agent_session::IssueSessionStartProgressPhase::RunningSetupCommand,
                Some(setup_cmd),
            );
        }
        run_worktree_setup_command(&workspace_path, session.worktree_setup_command.as_deref())?;

        let transaction = self
            .issue_repository
            .connection()
            .unchecked_transaction()
            .map_err(agent_session_database_error)?;
        let changed = transaction
            .execute(
                "UPDATE agent_sessions
                 SET workspace_path = ?1, working_dir = ?1, target_branch = ?2
                 WHERE id = ?3 AND del = 0",
                rusqlite::params![workspace_path, requested_branch, session.id],
            )
            .map_err(agent_session_database_error)?;
        if changed == 0 {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "Agent Session 工作区更新失败。",
            )
            .with_reason("restoreFailed")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id)));
        }
        transaction.commit().map_err(agent_session_database_error)?;
        emit_progress(
            crate::types::agent_session::IssueSessionStartProgressPhase::StartingSession,
            None,
        );
        session.workspace_path = Some(workspace_path.clone());
        session.working_dir = workspace_path;
        session.target_branch = Some(requested_branch.to_string());
        Ok(session)
    }

    fn prepare_reopened_runtime_log(
        &self,
        data_dir: &Path,
        session: &crate::types::agent_session::AgentSessionRecord,
        reopen_completed: bool,
    ) -> Result<String, CommandError> {
        if !reopen_completed || !is_archived_issue_log_path(data_dir, &session.log_path) {
            return Ok(session.log_path.clone());
        }
        let issue_id = session.issue_id.ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "未关联 Issue 的 Session 不能续接。",
            )
            .with_reason("missingLinkedIssue")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id))
        })?;
        let issue = self
            .issue_repository
            .find_by_id(issue_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::IssueNotFound, "Issue 不存在。")
                    .with_reason("issueNotFound")
                    .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
            })?;
        let runtime_path = if session.display_mode == "tui" {
            super::log_path::build_log_path(
                data_dir,
                session.project_id,
                &format!("issue-{}", issue.number),
                session.agent_profile_id,
                session.started_at,
            )?
        } else {
            super::log_path::build_issue_runtime_structured_log_path(
                data_dir,
                session.project_id,
                issue.number,
                session.number,
            )?
        };
        let archive_bytes = fs::read(&session.log_path).unwrap_or_default();
        if let Some(parent) = Path::new(&runtime_path).parent() {
            fs::create_dir_all(parent).map_err(agent_session_start_error)?;
        }
        fs::write(&runtime_path, archive_bytes).map_err(agent_session_start_error)?;
        Ok(runtime_path)
    }

    fn mark_structured_session_resumed(
        &self,
        session: &crate::types::agent_session::AgentSessionRecord,
        thread_id: &str,
        log_path: Option<&str>,
        spawn: Option<SessionSpawnParams<'_>>,
    ) -> Result<(), CommandError> {
        let resumed_at = current_epoch_millis()?;
        let transaction = self
            .issue_repository
            .connection()
            .unchecked_transaction()
            .map_err(agent_session_database_error)?;
        let updated_session = AgentSessionRepository::mark_running_in_transaction(
            &transaction,
            session.id,
            resumed_at,
        )
        .map_err(agent_session_database_error)?;

        if updated_session.is_none() {
            transaction.commit().map_err(agent_session_database_error)?;
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "Agent Session 恢复失败。",
            )
            .with_reason("restoreFailed")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id)));
        }

        let persisted_log_path = if let Some(log_path) = log_path {
            AgentSessionRepository::update_log_path_in_transaction(
                &transaction,
                session.id,
                log_path,
            )
            .map_err(agent_session_database_error)?;
            log_path.to_string()
        } else {
            session.log_path.clone()
        };

        let payload = merge_spawn_params(
            json!({
                "sessionId": session.id,
                "issueId": session.issue_id,
                "status": "running",
                "resumed": true,
                "structuredStream": true,
                "providerSessionId": thread_id,
                "logPath": persisted_log_path,
            }),
            spawn,
        )
        .to_string();
        EventRepository::insert_session_event_in_transaction(
            &transaction,
            session.id,
            SessionEventType::SessionStarted,
            &payload,
            resumed_at,
        )
        .map_err(agent_session_database_error)?;
        acquire_session_worktree_lease_in_transaction(&transaction, session, resumed_at)
            .map_err(agent_session_database_error)?;
        transaction.commit().map_err(agent_session_database_error)?;
        Ok(())
    }

    pub fn list_agent_sessions_in_data_dir(
        data_dir: impl AsRef<Path>,
        project_id: i64,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionRuntimeListResult, CommandError> {
        let data_dir = data_dir.as_ref();
        let database = DatabaseConfig::new(data_dir)
            .open()
            .map_err(CommandError::from)?;
        MigrationRunner::default()
            .run(&database.connection)
            .map_err(agent_session_database_error)?;
        Self::list_agent_sessions_on_connection(
            &database.connection,
            data_dir,
            project_id,
            None,
            pty_sessions,
            agent_registry,
        )
    }

    pub fn list_monitored_agent_sessions_in_data_dir(
        data_dir: impl AsRef<Path>,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionListResponse, CommandError> {
        let data_dir = data_dir.as_ref();
        let database = DatabaseConfig::new(data_dir)
            .open()
            .map_err(CommandError::from)?;
        MigrationRunner::default()
            .run(&database.connection)
            .map_err(agent_session_database_error)?;
        Self::list_monitored_agent_sessions_on_connection(
            &database.connection,
            data_dir,
            pty_sessions,
            agent_registry,
        )
    }

    pub fn get_project_git_branches_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: ProjectGitBranchListInput,
    ) -> Result<ProjectGitBranchListResult, CommandError> {
        let database = DatabaseConfig::new(data_dir)
            .open()
            .map_err(CommandError::from)?;
        MigrationRunner::default()
            .run(&database.connection)
            .map_err(agent_session_database_error)?;

        AgentSessionService::new(
            IssueRepository::new(&database.connection),
            ProjectRepository::new(&database.connection),
            AgentProfileRepository::new(&database.connection),
            AgentSessionRepository::new(&database.connection),
        )
        .get_project_git_branches(input)
    }

    pub fn complete_issue_manual_in_data_dir_with_secrets(
        data_dir: impl AsRef<Path>,
        input: CompleteIssueManualInput,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
        secret_store: &dyn crate::secret_store::SecretStore,
    ) -> Result<IssueRecord, CommandError> {
        let completed_issue = IssueService::complete_issue_manual_in_data_dir_with_secrets(
            &data_dir,
            input,
            pty_sessions,
            agent_registry,
            secret_store,
        )?;

        if let Some(session_id) = completed_issue.linked_session_id {
            if pty_sessions.contains(session_id) {
                if let Err(error) = pty_sessions.kill(session_id) {
                    if error != "session not found" {
                        return Err(CommandError::new(
                            CommandErrorCode::AgentSessionPersistenceFailed,
                            "Agent Session 关闭失败。",
                        )
                        .with_reason("closeFailed")
                        .with_detail(
                            ErrorDetail::new("AgentSession").with_value("sessionId", session_id),
                        )
                        .with_detail(ErrorDetail::new("Cause").with_value("message", error)));
                    }
                }
            }
        }

        Ok(completed_issue)
    }

    pub fn complete_issue_clean_in_data_dir_with_secrets(
        data_dir: impl AsRef<Path>,
        input: CompleteIssueCleanInput,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
        secret_store: &dyn crate::secret_store::SecretStore,
    ) -> Result<IssueRecord, CommandError> {
        let completed_issue = IssueService::complete_issue_clean_in_data_dir_with_secrets(
            &data_dir,
            input,
            pty_sessions,
            agent_registry,
            secret_store,
        )?;

        if let Some(session_id) = completed_issue.linked_session_id {
            if pty_sessions.contains(session_id) {
                if let Err(error) = pty_sessions.kill(session_id) {
                    if error != "session not found" {
                        return Err(CommandError::new(
                            CommandErrorCode::AgentSessionPersistenceFailed,
                            "Agent Session 关闭失败。",
                        )
                        .with_reason("closeFailed")
                        .with_detail(
                            ErrorDetail::new("AgentSession").with_value("sessionId", session_id),
                        )
                        .with_detail(ErrorDetail::new("Cause").with_value("message", error)));
                    }
                }
            }
        }

        Ok(completed_issue)
    }

    pub fn set_session_attention_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: SetAgentSessionAttentionInput,
    ) -> Result<SetAgentSessionAttentionResult, CommandError> {
        let database = DatabaseConfig::new(data_dir)
            .open()
            .map_err(CommandError::from)?;
        MigrationRunner::default()
            .run(&database.connection)
            .map_err(agent_session_database_error)?;

        AgentSessionService::new(
            IssueRepository::new(&database.connection),
            ProjectRepository::new(&database.connection),
            AgentProfileRepository::new(&database.connection),
            AgentSessionRepository::new(&database.connection),
        )
        .set_session_attention(input)
    }

    pub fn inject_session_prompt_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: InjectAgentSessionPromptInput,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<InjectAgentSessionPromptResult, CommandError> {
        Self::inject_session_prompt_with_issue_flag_in_data_dir(
            data_dir,
            input,
            pty_sessions,
            agent_registry,
        )
        .map(|(result, _)| result)
    }

    pub fn record_session_termination_in_data_dir(
        data_dir: impl AsRef<Path>,
        session_id: i64,
        exit_status: PtyExitStatus,
    ) -> Result<(), CommandError> {
        let database = DatabaseConfig::new(&data_dir)
            .open()
            .map_err(CommandError::from)?;
        MigrationRunner::default()
            .run(&database.connection)
            .map_err(agent_session_database_error)?;

        let session_repository = AgentSessionRepository::new(&database.connection);
        let session = session_repository
            .find_by_id(session_id)
            .map_err(agent_session_database_error)?;
        let Some(session) = session else {
            return Ok(());
        };

        if session.closed_at.is_some() {
            return Ok(());
        }

        let terminated_at = current_epoch_millis()?;
        let termination_status = if exit_status.exit_code == Some(0) {
            AgentSessionStatus::Closed
        } else {
            AgentSessionStatus::Crashed
        };
        let reason = termination_reason(exit_status.exit_code);
        let status_literal = termination_status_literal(&termination_status);

        let transaction = database
            .connection
            .unchecked_transaction()
            .map_err(agent_session_database_error)?;

        let updated_session = AgentSessionRepository::mark_terminated_in_transaction(
            &transaction,
            session_id,
            termination_status.clone(),
            terminated_at,
        )
        .map_err(agent_session_database_error)?;

        if updated_session.is_none() {
            transaction.commit().map_err(agent_session_database_error)?;
            return Ok(());
        }

        let payload = json!({
            "sessionId": session.id,
            "issueId": session.issue_id,
            "status": status_literal,
            "exitCode": exit_status.exit_code,
            "reason": reason,
            "logPath": session.log_path,
        })
        .to_string();
        EventRepository::insert_session_event_in_transaction(
            &transaction,
            session.id,
            SessionEventType::SessionExited,
            &payload,
            terminated_at,
        )
        .map_err(agent_session_database_error)?;

        transaction.commit().map_err(agent_session_database_error)?;
        super::storage_cleanup::invalidate_prune_throttle(data_dir.as_ref(), session.project_id);
        let _ = crate::agent_skill::materialization::rollback_session_materialization(
            data_dir.as_ref(),
            session_id,
        );
        super::termination_hooks::notify(data_dir.as_ref(), session_id, exit_status);
        Ok(())
    }

    pub fn reconcile_unrecoverable_running_sessions_in_data_dir(
        data_dir: impl AsRef<Path>,
        project_id: i64,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<(), CommandError> {
        let database = DatabaseConfig::new(data_dir)
            .open_or_migrate_with(CommandError::from, agent_session_database_error)?;

        AgentSessionService::new(
            IssueRepository::new(&database.connection),
            ProjectRepository::new(&database.connection),
            AgentProfileRepository::new(&database.connection),
            AgentSessionRepository::new(&database.connection),
        )
        .reconcile_unrecoverable_running_sessions(project_id, pty_sessions, agent_registry)
    }

    fn mark_session_stopped_after_restart(
        &self,
        session: &crate::types::agent_session::AgentSessionRecord,
    ) -> Result<(), CommandError> {
        let terminated_at = current_epoch_millis()?;
        let transaction = self
            .issue_repository
            .connection()
            .unchecked_transaction()
            .map_err(agent_session_database_error)?;

        let updated_session = AgentSessionRepository::mark_terminated_in_transaction(
            &transaction,
            session.id,
            AgentSessionStatus::Stopped,
            terminated_at,
        )
        .map_err(agent_session_database_error)?;

        if updated_session.is_none() {
            transaction.commit().map_err(agent_session_database_error)?;
            return Ok(());
        }

        let payload = json!({
            "sessionId": session.id,
            "issueId": session.issue_id,
            "status": "stopped",
            "exitCode": Value::Null,
            "reason": "app_restarted_no_active_pty",
            "logPath": session.log_path,
        })
        .to_string();
        EventRepository::insert_session_event_in_transaction(
            &transaction,
            session.id,
            SessionEventType::SessionExited,
            &payload,
            terminated_at,
        )
        .map_err(agent_session_database_error)?;

        transaction.commit().map_err(agent_session_database_error)?;
        // 进程已不在。花名册若停在 running，重开后停止按钮会一直在。
        super::timeline::close_running_subagents_in_log(
            &session.log_path,
            session.provider_session_id.as_deref(),
            session.project_id,
            session.id,
        )?;
        Ok(())
    }
}

fn session_log_has_new_output(log_path: &str, last_active_at: i64) -> bool {
    let Ok(metadata) = fs::metadata(log_path) else {
        return false;
    };
    let Ok(modified_at) = metadata.modified() else {
        return false;
    };
    let Ok(duration) = modified_at.duration_since(UNIX_EPOCH) else {
        return false;
    };

    let modified_ms = i64::try_from(duration.as_millis()).unwrap_or(i64::MAX);
    modified_ms > last_active_at
}

fn snapshot_ends_with_codex_input_prompt(snapshot: &str) -> bool {
    last_non_empty_terminal_line(snapshot)
        .map(|line| {
            let trimmed = line.trim_start();
            trimmed == "›" || trimmed.starts_with("› ")
        })
        .unwrap_or(false)
}

fn last_non_empty_terminal_line(snapshot: &str) -> Option<String> {
    let normalized = strip_terminal_control_sequences(snapshot);
    normalized
        .replace('\r', "\n")
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(ToOwned::to_owned)
}

pub(super) fn strip_terminal_control_sequences(snapshot: &str) -> String {
    let mut cleaned = String::with_capacity(snapshot.len());
    let mut chars = snapshot.chars().peekable();

    while let Some(character) = chars.next() {
        if character == '\u{1b}' {
            match chars.peek().copied() {
                Some('[') => {
                    let _ = chars.next();
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    // OSC: ESC ] ... BEL / ST，避免标题泄漏成 `]0;title`
                    let _ = chars.next();
                    while let Some(next) = chars.next() {
                        if next == '\u{7}' {
                            break;
                        }
                        if next == '\u{1b}' && matches!(chars.peek(), Some('\\')) {
                            let _ = chars.next();
                            break;
                        }
                    }
                }
                Some(_) => {
                    let _ = chars.next();
                }
                None => {}
            }
            continue;
        }

        if character.is_control() && !matches!(character, '\n' | '\r' | '\t') {
            continue;
        }

        cleaned.push(character);
    }

    cleaned
}

/// 把 `AgentSessionError` 转成 `CommandError`。
///
/// agent 进程未运行 → `AgentSessionNotRunning`；协议层错误 / 不支持的
/// 模式 / 其他 → `AgentSessionStreamFailed`。各 provider 的内部错误
/// 经 `From` 归一化到 `AgentSessionError` 后统一走本函数。
pub(crate) fn agent_session_error_to_command_error(error: AgentSessionError) -> CommandError {
    match error {
        AgentSessionError::NoInterruptibleTurn => CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "没有可中断的 Turn。",
        )
        .with_reason("noInterruptibleTurn"),
        AgentSessionError::NoSteerableTurn => CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "没有可插入的 Turn。",
        )
        .with_reason("noSteerableTurn"),
        AgentSessionError::SteerRejected(message) => CommandError::new(
            CommandErrorCode::AgentSessionStreamFailed,
            "Turn 插入失败。",
        )
        .with_reason("turnSteerRejected")
        .with_detail(ErrorDetail::new("Cause").with_value("message", message)),
        AgentSessionError::NotRunning(_) => CommandError::new(
            CommandErrorCode::AgentSessionNotRunning,
            "Agent 会话调用失败。",
        )
        .with_reason("sessionNotRunning")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string())),
        AgentSessionError::Protocol(_)
        | AgentSessionError::UnsupportedMode(_)
        | AgentSessionError::Other(_) => CommandError::new(
            CommandErrorCode::AgentSessionStreamFailed,
            "Agent 会话调用失败。",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string())),
    }
}

pub(super) fn resolve_target_branch(
    branch_info: &GitBranchInfo,
    target_branch: Option<&str>,
) -> Result<String, CommandError> {
    let target_branch = target_branch
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(branch_info.current_branch.as_str());

    if branch_info
        .local_branches
        .iter()
        .any(|branch| branch == target_branch)
    {
        return Ok(target_branch.to_string());
    }

    Err(CommandError::new(
        CommandErrorCode::AgentSessionValidationFailed,
        "目标分支不存在。",
    )
    .with_reason("targetBranchNotFound")
    .with_detail(ErrorDetail::new("GitBranch").with_value("targetBranch", target_branch)))
}

pub(super) fn resolve_worktree_root_path(project: &ProjectSummary) -> Result<String, CommandError> {
    let repo_path = Path::new(&project.repo_path);
    let repo_name = repo_path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Project 路径无效。",
            )
            .with_reason("projectPathInvalid")
        })?;

    let path = match project.worktree_location {
        ProjectWorktreeLocation::RepoSibling => repo_path
            .parent()
            .unwrap_or_else(|| Path::new(""))
            .join(format!("{repo_name}.worktrees")),
        ProjectWorktreeLocation::RepoInternal => repo_path.join(".worktrees"),
        ProjectWorktreeLocation::UserHome => {
            let home_dir = std::env::var("HOME").map_err(|_| {
                CommandError::new(
                    CommandErrorCode::AgentSessionValidationFailed,
                    "无法解析用户 Home 目录。",
                )
                .with_reason("homeDirUnresolved")
            })?;
            Path::new(&home_dir)
                .join(".redwhisk")
                .join("worktrees")
                .join(repo_name)
        }
    };

    Ok(path.to_string_lossy().to_string())
}

pub(super) fn command_error_to_sqlite(error: CommandError) -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(error.message)))
}

pub(crate) fn spawn_agent_process(
    profile: &AgentProfileRow,
    working_dir: &str,
    log_path: &str,
    initial_prompt: Option<&str>,
) -> Result<Child, CommandError> {
    let log_file = File::create(log_path).map_err(agent_session_start_error)?;
    let stderr_file = log_file.try_clone().map_err(agent_session_start_error)?;
    let command_line =
        descriptor_for(&profile.agent_type).build_command_snapshot_with_bypass(&profile.command);
    let (program, args) = split_agent_command_line(&command_line)?;

    let mut command = Command::new(program);
    command.args(args);
    command.current_dir(working_dir);
    command.stdout(Stdio::from(log_file));
    command.stderr(Stdio::from(stderr_file));
    if let Some(prompt) = initial_prompt {
        command.arg(prompt);
    }
    crate::agent::provider_spawn::strip_leaked_multica_env(&mut command);
    command.spawn().map_err(agent_session_start_error)
}

fn split_agent_command_line(command: &str) -> Result<(&str, Vec<&str>), CommandError> {
    let mut parts = command.split_whitespace();
    let program = parts.next().ok_or_else(|| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Agent command 不能为空。",
        )
        .with_reason("commandRequired")
        .with_detail(ErrorDetail::new("Command").with_value("command", command))
    })?;
    Ok((program, parts.collect()))
}

fn ensure_process_started(child: &mut Child, command: &str) -> Result<(), CommandError> {
    let iterations = STARTUP_CHECK_TOTAL_MS / STARTUP_CHECK_INTERVAL_MS;

    for _ in 0..iterations {
        if let Some(status) = child.try_wait().map_err(agent_session_start_error)? {
            let mut error = CommandError::new(
                CommandErrorCode::AgentSessionStartFailed,
                "Agent 进程启动失败。",
            )
            .with_reason("processStartFailed")
            .with_detail(ErrorDetail::new("Command").with_value("command", command));

            if let Some(code) = status.code() {
                error = error.with_detail(ErrorDetail::new("ExitStatus").with_value("code", code));
            }

            return Err(error);
        }

        thread::sleep(Duration::from_millis(STARTUP_CHECK_INTERVAL_MS));
    }

    Ok(())
}

pub(super) fn current_epoch_millis() -> Result<i64, CommandError> {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(agent_session_start_error)?;
    Ok(duration.as_millis() as i64)
}

pub(super) fn turn_still_running_by_grace(turn_ended_at: Option<i64>, now: i64) -> bool {
    match turn_ended_at {
        None => true,
        Some(ended) => now - ended < TURN_GRACE_MS,
    }
}

pub(super) fn agent_session_database_error(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionPersistenceFailed,
        "Agent Session 启动失败。",
    )
    .with_reason("startFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

fn agent_session_transaction_error_for_issue(
    connection: &rusqlite::Connection,
    error: rusqlite::Error,
    issue_id: i64,
) -> CommandError {
    if let rusqlite::Error::SqliteFailure(_, Some(message)) = &error {
        if message.contains("UNIQUE constraint failed: agent_sessions.issue_id") {
            let mut command_error = CommandError::new(
                CommandErrorCode::AgentSessionAlreadyExists,
                "当前 Issue 已存在关联 Agent Session。",
            )
            .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
            .with_detail(ErrorDetail::new("Cause").with_value("message", message.clone()));

            if let Ok(Some(existing_session)) =
                AgentSessionRepository::new(connection).find_by_issue_id(issue_id)
            {
                command_error = command_error.with_detail(
                    ErrorDetail::new("AgentSession")
                        .with_value("sessionId", existing_session.id)
                        .with_value(
                            "status",
                            format!("{:?}", existing_session.status).to_lowercase(),
                        ),
                );
            }

            return command_error;
        }
    }

    agent_session_database_error(error)
}

pub(super) fn agent_session_start_error(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionStartFailed,
        "Agent 进程启动失败。",
    )
    .with_reason("processStartFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

/// worktree 创建失败（如分支已检出、路径冲突等 git 错误）的专属错误。
/// 与进程启动失败区分，避免把 git 错误误标成「Agent 进程启动失败。」。
pub(super) fn worktree_create_error(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionStartFailed,
        "Agent Session 工作区创建失败。",
    )
    .with_reason("worktreeCreateFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

pub(crate) fn inactive_terminal_error(error: String) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionValidationFailed,
        "当前 Session 没有活跃终端。",
    )
    .with_reason("noActiveTerminal")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error))
}

fn termination_reason(exit_code: Option<i32>) -> &'static str {
    match exit_code {
        Some(0) => "process_exited",
        Some(_) => "non_zero_exit_code",
        None => "missing_exit_code",
    }
}

fn termination_status_literal(status: &AgentSessionStatus) -> &'static str {
    match status {
        AgentSessionStatus::Running => "running",
        AgentSessionStatus::Closed => "closed",
        AgentSessionStatus::Crashed => "crashed",
        AgentSessionStatus::Stopped => "stopped",
    }
}

fn prompt_kind_literal(kind: &AgentSessionPromptKind) -> &'static str {
    match kind {
        AgentSessionPromptKind::FollowUp => "follow_up",
        AgentSessionPromptKind::Completion => "completion",
    }
}

fn attention_literal(attention: &AgentSessionAttention) -> &'static str {
    match attention {
        AgentSessionAttention::None => "none",
        AgentSessionAttention::Requested => "requested",
    }
}

pub(super) fn normalize_submitted_prompt(prompt: &str) -> String {
    if prompt.ends_with('\n') || prompt.ends_with('\r') {
        return prompt.to_string();
    }

    format!("{prompt}\r")
}

pub(super) fn preferred_session_cwd(
    session: &crate::types::agent_session::AgentSessionRecord,
) -> String {
    session
        .workspace_path
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(session.working_dir.as_str())
        .to_string()
}

fn should_restore_redwhisk_worktree(
    session: &crate::types::agent_session::AgentSessionRecord,
) -> bool {
    session.workspace_mode == WorkspaceMode::Worktree
        && session.worktree_owner == WorktreeOwner::Redwhisk
        && session
            .workspace_path
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
        && session
            .workspace_branch
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
}

fn missing_session_workspace_error(
    session: &crate::types::agent_session::AgentSessionRecord,
    cwd: &str,
    message: &'static str,
) -> CommandError {
    let mut error = CommandError::new(CommandErrorCode::AgentSessionValidationFailed, message)
        .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id))
        .with_detail(ErrorDetail::new("WorkingDir").with_value("path", cwd.to_string()));
    if let Some(workspace_branch) = session.workspace_branch.as_deref() {
        error = error.with_detail(
            ErrorDetail::new("GitBranch").with_value("branch", workspace_branch.to_string()),
        );
    }
    error
}

#[cfg(test)]
#[path = "resume_restore_tests.rs"]
mod resume_restore_tests;

#[cfg(test)]
mod tests {
    use super::{
        normalize_submitted_prompt, preferred_session_cwd, should_restore_redwhisk_worktree,
        AgentSessionService,
    };
    use crate::agent::provider_factory::{resolve_codex_mode, PlannedCodexMode};
    use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
    use crate::db::agent_profile_repository::AgentProfileRepository;
    use crate::db::agent_session_repository::AgentSessionRepository;
    use crate::db::event_repository::EventRepository;
    use crate::db::issue_repository::IssueRepository;
    use crate::db::migrations::MigrationRunner;
    use crate::db::project_repository::ProjectRepository;
    use crate::features::agent_session::log_path::{
        build_issue_archive_log_path, build_issue_archive_path,
        build_issue_runtime_structured_log_path, build_issue_session_archive,
    };
    use crate::features::agent_session::timeline::{
        latest_output_from_session_log, read_timeline_from_log_path,
    };
    use crate::types::agent_profile::{AgentScope, AgentType};
    use crate::types::agent_session::{
        AgentMessageAttachment, AgentPermissionDecision, AgentSessionAttention, AgentSessionRecord,
        AgentSessionStatus, StartAgentSessionInput, UpdateAgentSessionTitleInput, WorkspaceMode,
        WorktreeOwner,
    };
    use crate::types::agent_session_stream::{
        AgentMode, AgentModel, AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
        ToolCallDetail, ToolCallStatus,
    };
    use crate::types::errors::CommandErrorCode;
    use crate::types::issue::{DeleteIssueWorktreeInput, GetIssueWorktreeStatusInput};
    use crate::types::session_event::SessionEventType;
    use rusqlite::{params, Connection};
    use std::fs;
    use std::path::Path;
    use std::process::Command;
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tempfile::tempdir;

    struct TimelineProtocolErrorHandle {
        message: String,
    }

    impl AgentSessionHandle for TimelineProtocolErrorHandle {
        fn send_message(
            &self,
            _text: String,
            _attachments: Vec<AgentMessageAttachment>,
        ) -> Result<(), AgentSessionError> {
            Ok(())
        }

        fn cancel_turn(&self) -> Result<(), AgentSessionError> {
            Ok(())
        }

        fn respond_permission(
            &self,
            _request_id: &str,
            _decision: AgentPermissionDecision,
        ) -> Result<(), AgentSessionError> {
            Ok(())
        }

        fn set_model(&self, _model_id: String) -> Result<(), AgentSessionError> {
            Ok(())
        }

        fn set_effort(&self, _effort: Option<String>) -> Result<(), AgentSessionError> {
            Ok(())
        }

        fn set_mode(&self, _mode_id: &str) -> Result<(), AgentSessionError> {
            Ok(())
        }

        fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
            Ok(Vec::new())
        }

        fn list_modes(&self) -> Vec<AgentMode> {
            Vec::new()
        }

        fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
            Err(AgentSessionError::Protocol(self.message.clone()))
        }

        fn shutdown(&self) {}

        fn thread_id(&self) -> Option<String> {
            Some("thread-test".to_string())
        }
    }

    #[test]
    fn no_interruptible_turn_maps_to_visible_validation_error() {
        let error =
            super::agent_session_error_to_command_error(AgentSessionError::NoInterruptibleTurn);
        assert_eq!(error.code, CommandErrorCode::AgentSessionValidationFailed);
        assert_eq!(error.reason.as_deref(), Some("noInterruptibleTurn"));
        assert_eq!(error.message, "没有可中断的 Turn。");
        assert!(error.details.is_none());
    }

    #[test]
    fn normalize_submitted_prompt_appends_carriage_return_only_when_missing() {
        assert_eq!(normalize_submitted_prompt("hello"), "hello\r");
        assert_eq!(normalize_submitted_prompt("hello\n"), "hello\n");
        assert_eq!(normalize_submitted_prompt("hello\r"), "hello\r");
    }

    #[test]
    fn codex_profile_default_mode_uses_full_access() {
        assert_eq!(
            resolve_codex_mode(Some("default"), false).expect("mode"),
            PlannedCodexMode::FullAccess
        );
    }

    #[test]
    fn codex_profile_empty_mode_uses_full_access() {
        assert_eq!(
            resolve_codex_mode(Some(""), false).expect("mode"),
            PlannedCodexMode::FullAccess
        );
    }

    #[test]
    fn structured_codex_session_defaults_to_full_access() {
        assert_eq!(
            resolve_codex_mode(None, false).expect("mode"),
            PlannedCodexMode::FullAccess
        );
    }

    #[test]
    fn read_timeline_from_structured_log_replays_timeline_items() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_path = temp_dir.path().join("structured.jsonl");
        let assistant_event = AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 7,
            seq: 1,
            epoch: "epoch-test".to_string(),
            event: AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage {
                    text: ("历史回答".to_string()).into(),
                    message_id: Some("msg-1".to_string()),
                    subagent_id: None,
                },
                turn_id: None,
                seq: 0,
                timestamp: 1_700_000_000_000,
            },
            log_offset: None,
        };
        let usage_event = AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 7,
            seq: 2,
            epoch: "epoch-test".to_string(),
            event: AgentStreamEvent::ThreadStarted {
                thread_id: "thread-1".to_string(),
            },
            log_offset: None,
        };
        fs::write(
            &log_path,
            format!(
                "{}\n{}\n",
                serde_json::to_string(&assistant_event).expect("serialize assistant"),
                serde_json::to_string(&usage_event).expect("serialize thread")
            ),
        )
        .expect("write structured log");

        let session = test_session_record(log_path.to_string_lossy().as_ref());
        let history = read_timeline_from_log_path(&session.log_path).expect("read timeline");

        assert_eq!(
            history
                .items
                .into_iter()
                .map(|entry| entry.item)
                .collect::<Vec<_>>(),
            vec![AgentTimelineItem::AssistantMessage {
                text: ("历史回答".to_string()).into(),
                message_id: Some("msg-1".to_string()),
                subagent_id: None,
            }]
        );
        assert_eq!(history.effort, None);
        assert_eq!(history.model, None);
        assert_eq!(
            latest_output_from_session_log(log_path.to_string_lossy().as_ref()).as_deref(),
            Some("历史回答")
        );
    }

    #[test]
    fn structured_issue_log_paths_use_project_issue_session_segments() {
        let dir = tempfile::tempdir().expect("temp dir");
        let rt = build_issue_runtime_structured_log_path(dir.path(), 3, 16, 48).expect("rt");
        let tui = build_issue_archive_log_path(dir.path(), 3, 16, 48).expect("tui archive");
        let json = build_issue_archive_path(dir.path(), 3, 16, 48, "json").expect("json archive");
        assert!(rt.ends_with("session-logs/runtime/project-3/project-3-issue-16-session-48.jsonl"));
        assert!(tui
            .ends_with("session-logs/archive/project-3/archive-project-3-issue-16-session-48.log"));
        assert!(json.ends_with(
            "session-logs/archive/project-3/archive-project-3-issue-16-session-48.jsonl"
        ));
    }

    #[test]
    fn build_issue_session_archive_filters_out_tool_calls_and_reasoning() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let runtime_log_path = temp_dir.path().join("runtime.jsonl");
        let events = [
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 30,
                seq: 1,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::UserMessage {
                        text: "请总结".to_string(),
                        message_id: Some("u1".to_string()),
                    },
                    turn_id: None,
                    seq: 1,
                    timestamp: 1,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 30,
                seq: 2,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::Reasoning {
                        text: ("分析中".to_string()).into(),
                        duration_ms: Some(10),
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 2,
                    timestamp: 2,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 30,
                seq: 3,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::ToolCall {
                        call_id: "call-1".to_string(),
                        name: "shell".to_string(),
                        detail: ToolCallDetail::Unknown {
                            raw_input: Some("ls".to_string()),
                            raw_output: Some("file.txt".to_string()),
                        },
                        status: ToolCallStatus::Completed,
                        error: None,
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 3,
                    timestamp: 3,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 30,
                seq: 4,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::AssistantMessage {
                        text: ("已完成归纳".to_string()).into(),
                        message_id: Some("a1".to_string()),
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 4,
                    timestamp: 4,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 30,
                seq: 5,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::Error {
                        message: "收尾失败".to_string(),
                    },
                    turn_id: None,
                    seq: 5,
                    timestamp: 5,
                },
                log_offset: None,
            },
        ];
        let lines = events
            .iter()
            .map(|event| serde_json::to_string(event).expect("serialize event"))
            .collect::<Vec<_>>()
            .join("\n");
        fs::write(&runtime_log_path, format!("{lines}\n")).expect("write runtime log");

        let archive = build_issue_session_archive(
            temp_dir.path(),
            1,
            16,
            7,
            30,
            runtime_log_path.to_string_lossy().as_ref(),
            "json",
            crate::features::agent_session::TuiSessionLogSource::new(None, None, None),
        )
        .expect("build archive");

        assert_eq!(
            archive.runtime_path,
            runtime_log_path.to_string_lossy().to_string()
        );
        assert_eq!(archive.latest_output.as_deref(), Some("收尾失败"));

        assert!(archive.archive_path.ends_with(".jsonl"));
        let archived_lines = fs::read_to_string(&archive.archive_path).expect("read archive log");
        assert!(archived_lines.contains("tool_call"));
        assert!(archived_lines.contains("reasoning"));
        assert!(archived_lines.contains("user_message"));
        assert!(archived_lines.contains("assistant_message"));
        assert!(archived_lines.contains("error"));
    }

    #[test]
    fn read_timeline_from_structured_log_compacts_incremental_items() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_path = temp_dir.path().join("structured.jsonl");
        let events = [
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 7,
                seq: 1,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::AssistantMessage {
                        text: ("你".to_string()).into(),
                        message_id: Some("msg-1".to_string()),
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 0,
                    timestamp: 1,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 7,
                seq: 2,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::AssistantMessage {
                        text: ("你好".to_string()).into(),
                        message_id: Some("msg-1".to_string()),
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 0,
                    timestamp: 2,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 7,
                seq: 3,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::Reasoning {
                        text: ("分析一步".to_string()).into(),
                        duration_ms: None,
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 0,
                    timestamp: 3,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 7,
                seq: 4,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::Reasoning {
                        text: ("分析完成".to_string()).into(),
                        duration_ms: Some(4200),
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 0,
                    timestamp: 4,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 7,
                seq: 5,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::Reasoning {
                        text: ("分析完成".to_string()).into(),
                        duration_ms: None,
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 0,
                    timestamp: 5,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 7,
                seq: 6,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::ToolCall {
                        call_id: "call-1".to_string(),
                        name: "TodoWrite".to_string(),
                        detail: ToolCallDetail::Unknown {
                            raw_input: Some("{\"task\":\"优化浏览器 tab\"}".to_string()),
                            raw_output: None,
                        },
                        status: ToolCallStatus::Running,
                        error: None,
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 0,
                    timestamp: 6,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 7,
                seq: 7,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::ToolCall {
                        call_id: "call-1".to_string(),
                        name: "tool".to_string(),
                        detail: ToolCallDetail::Unknown {
                            raw_input: None,
                            raw_output: Some("Updated task #2 status".to_string()),
                        },
                        status: ToolCallStatus::Completed,
                        error: None,
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 0,
                    timestamp: 7,
                },
                log_offset: None,
            },
        ];
        let lines = events
            .iter()
            .map(|event| serde_json::to_string(event).expect("serialize event"))
            .collect::<Vec<_>>()
            .join("\n");
        fs::write(&log_path, format!("{lines}\n")).expect("write structured log");

        let session = test_session_record(log_path.to_string_lossy().as_ref());
        let history = read_timeline_from_log_path(&session.log_path).expect("read timeline");

        assert_eq!(
            history
                .items
                .iter()
                .map(|entry| entry.item.clone())
                .collect::<Vec<_>>(),
            vec![
                AgentTimelineItem::AssistantMessage {
                    text: ("你好".to_string()).into(),
                    message_id: Some("msg-1".to_string()),
                    subagent_id: None,
                },
                AgentTimelineItem::Reasoning {
                    text: ("分析完成".to_string()).into(),
                    duration_ms: Some(4200),
                    subagent_id: None,
                },
                AgentTimelineItem::ToolCall {
                    call_id: "call-1".to_string(),
                    name: "TodoWrite".to_string(),
                    detail: ToolCallDetail::Unknown {
                        raw_input: Some("{\"task\":\"优化浏览器 tab\"}".to_string()),
                        raw_output: Some("Updated task #2 status".to_string()),
                    },
                    status: ToolCallStatus::Completed,
                    error: None,
                    subagent_id: None,
                },
            ]
        );
    }

    #[test]
    fn read_timeline_from_structured_log_backfills_reasoning_duration_from_timestamps() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_path = temp_dir.path().join("structured-reasoning-duration.jsonl");
        let events = [
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 7,
                seq: 1,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::Reasoning {
                        text: ("分析中".to_string()).into(),
                        duration_ms: None,
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 0,
                    timestamp: 1_000,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 7,
                seq: 2,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::Reasoning {
                        text: ("分析完成".to_string()).into(),
                        duration_ms: None,
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 0,
                    timestamp: 2_500,
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 7,
                seq: 3,
                epoch: "epoch-test".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::AssistantMessage {
                        text: ("结论".to_string()).into(),
                        message_id: Some("msg-1".to_string()),
                        subagent_id: None,
                    },
                    turn_id: None,
                    seq: 0,
                    timestamp: 5_000,
                },
                log_offset: None,
            },
        ];
        let lines = events
            .iter()
            .map(|event| serde_json::to_string(event).expect("serialize event"))
            .collect::<Vec<_>>()
            .join("\n");
        fs::write(&log_path, format!("{lines}\n")).expect("write structured log");

        let session = test_session_record(log_path.to_string_lossy().as_ref());
        let history = read_timeline_from_log_path(&session.log_path).expect("read timeline");

        assert_eq!(
            history
                .items
                .iter()
                .map(|entry| entry.item.clone())
                .collect::<Vec<_>>(),
            vec![
                AgentTimelineItem::Reasoning {
                    text: ("分析完成".to_string()).into(),
                    duration_ms: Some(4_000),
                    subagent_id: None,
                },
                AgentTimelineItem::AssistantMessage {
                    text: ("结论".to_string()).into(),
                    message_id: Some("msg-1".to_string()),
                    subagent_id: None,
                },
            ]
        );
    }

    #[test]
    fn read_timeline_from_legacy_structured_log_does_not_render_json() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_path = temp_dir.path().join("legacy-structured.jsonl");
        fs::write(
            &log_path,
            concat!(
                "{\"projectId\":1,\"sessionId\":26,\"seq\":1,\"epoch\":\"epoch-unknown\",\"event\":{\"type\":\"thread_started\",\"threadId\":\"019ee3cc\"}}\n",
                "{\"projectId\":1,\"sessionId\":26,\"seq\":2,\"epoch\":\"epoch-unknown\",\"event\":{\"type\":\"timeline\",\"item\":{\"type\":\"user_message\",\"text\":\"北京今天天气如何？\",\"messageId\":\"u1\"},\"turnId\":\"t1\"}}\n",
                "{\"projectId\":1,\"sessionId\":26,\"seq\":3,\"epoch\":\"epoch-unknown\",\"event\":{\"type\":\"timeline\",\"item\":{\"type\":\"assistant_message\",\"text\":\"我会查询北京天气。\",\"messageId\":\"a1\"},\"turnId\":\"t1\"}}\n"
            ),
        )
        .expect("write legacy structured log");

        let session = test_session_record(log_path.to_string_lossy().as_ref());
        let history = read_timeline_from_log_path(&session.log_path).expect("read timeline");

        assert_eq!(
            history
                .items
                .iter()
                .map(|entry| entry.item.clone())
                .collect::<Vec<_>>(),
            vec![
                AgentTimelineItem::UserMessage {
                    text: "北京今天天气如何？".to_string(),
                    message_id: Some("u1".to_string()),
                },
                AgentTimelineItem::AssistantMessage {
                    text: ("我会查询北京天气。".to_string()).into(),
                    message_id: Some("a1".to_string()),
                    subagent_id: None,
                },
            ]
        );
        assert_eq!(history.effort, None);
        assert_eq!(history.model, None);
        assert_eq!(
            latest_output_from_session_log(log_path.to_string_lossy().as_ref()).as_deref(),
            Some("我会查询北京天气。")
        );
    }

    #[test]
    fn read_timeline_from_concatenated_structured_log_keeps_empty_messages_empty() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_path = temp_dir.path().join("concatenated-structured.jsonl");
        fs::write(
            &log_path,
            concat!(
                "{\"projectId\":2,\"sessionId\":26,\"seq\":1,\"epoch\":\"epoch-unknown\",\"event\":{\"type\":\"thread_started\",\"threadId\":\"019f042d\"}}",
                "{\"projectId\":2,\"sessionId\":26,\"seq\":2,\"epoch\":\"epoch-unknown\",\"event\":{\"type\":\"thread_started\",\"threadId\":\"019f042d\"}}\n",
                "\n",
                "{\"projectId\":2,\"sessionId\":26,\"seq\":3,\"epoch\":\"epoch-unknown\",\"event\":{\"type\":\"effort_changed\",\"effort\":\"high\"}}\n"
            ),
        )
        .expect("write concatenated structured log");

        let session = test_session_record(log_path.to_string_lossy().as_ref());
        let history = read_timeline_from_log_path(&session.log_path).expect("read timeline");

        assert!(history.items.is_empty());
        assert_eq!(history.effort.as_deref(), Some("high"));
        assert_eq!(history.model, None);
        assert_eq!(
            latest_output_from_session_log(log_path.to_string_lossy().as_ref()).as_deref(),
            None
        );
    }

    #[test]
    fn read_timeline_from_structured_log_replays_latest_model() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_path = temp_dir.path().join("structured-model.jsonl");
        let events = [
            AgentStreamEventEnvelope {
                project_id: 2,
                session_id: 26,
                seq: 1,
                epoch: "epoch-unknown".to_string(),
                event: AgentStreamEvent::ModelChanged {
                    model_id: "gpt-5.2".to_string(),
                },
                log_offset: None,
            },
            AgentStreamEventEnvelope {
                project_id: 2,
                session_id: 26,
                seq: 2,
                epoch: "epoch-unknown".to_string(),
                event: AgentStreamEvent::ModelChanged {
                    model_id: "gpt-5.5".to_string(),
                },
                log_offset: None,
            },
        ];
        let lines = events
            .iter()
            .map(|event| serde_json::to_string(event).expect("serialize event"))
            .collect::<Vec<_>>()
            .join("\n");
        fs::write(&log_path, format!("{lines}\n")).expect("write structured log");

        let session = test_session_record(log_path.to_string_lossy().as_ref());
        let history = read_timeline_from_log_path(&session.log_path).expect("read timeline");

        assert!(history.items.is_empty());
        assert_eq!(history.model.as_deref(), Some("gpt-5.5"));
    }

    #[test]
    fn read_timeline_from_pty_log_returns_clean_assistant_message() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_path = temp_dir.path().join("pty.log");
        fs::write(
            &log_path,
            "\u{1b}[2K\rThinking...\n\u{1b}[32m最终输出\u{1b}[0m\n",
        )
        .expect("write pty log");

        let session = test_session_record(log_path.to_string_lossy().as_ref());
        let history = read_timeline_from_log_path(&session.log_path).expect("read timeline");

        assert_eq!(history.items.len(), 1);
        assert_eq!(history.effort, None);
        match &history.items[0].item {
            AgentTimelineItem::AssistantMessage {
                text,
                message_id,
                subagent_id: _,
            } => {
                assert_eq!(message_id.as_deref(), Some("session-log"));
                assert!(text.contains("Thinking..."));
                assert!(text.contains("最终输出"));
                assert!(!text.contains('\u{1b}'));
            }
            other => panic!("expected assistant message, got {other:?}"),
        }
        assert_eq!(
            latest_output_from_session_log(log_path.to_string_lossy().as_ref()).as_deref(),
            Some("最终输出")
        );
    }

    #[test]
    fn read_agent_timeline_prefers_persisted_log_over_running_handle() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_path = temp_dir.path().join("structured.jsonl");
        let event = AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 401,
            seq: 1,
            epoch: "epoch-test".to_string(),
            event: AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage {
                    text: ("本地历史".to_string()).into(),
                    message_id: Some("msg-local".to_string()),
                    subagent_id: None,
                },
                turn_id: None,
                seq: 0,
                timestamp: 1,
            },
            log_offset: None,
        };
        fs::write(
            &log_path,
            format!(
                "{}\n",
                serde_json::to_string(&event).expect("serialize event")
            ),
        )
        .expect("write structured log");

        let database = setup_session_list_database();
        let started_at = current_millis();
        insert_session_list_row(
            &database,
            401,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            started_at,
            None,
        );
        database
            .execute(
                "UPDATE agent_sessions SET log_path = ?1 WHERE id = 401",
                params![log_path.to_string_lossy().to_string()],
            )
            .expect("update log path");

        let service = test_agent_session_service(&database);
        let handle: Arc<dyn AgentSessionHandle> = Arc::new(TimelineProtocolErrorHandle {
            message: "handle should not be read".to_string(),
        });
        let result = service
            .read_agent_timeline(1, 401, Some(handle), None)
            .expect("read persisted timeline");

        assert_eq!(
            result
                .items
                .into_iter()
                .map(|entry| entry.item)
                .collect::<Vec<_>>(),
            vec![AgentTimelineItem::AssistantMessage {
                text: ("本地历史".to_string()).into(),
                message_id: Some("msg-local".to_string()),
                subagent_id: None,
            }]
        );
    }

    #[test]
    fn read_timeline_item_at_offset_returns_that_sessions_line() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_path = temp_dir.path().join("structured.jsonl");
        let first = AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 401,
            seq: 1,
            epoch: "epoch-test".to_string(),
            event: AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage {
                    text: ("第一行".to_string()).into(),
                    message_id: Some("msg-1".to_string()),
                    subagent_id: None,
                },
                turn_id: None,
                seq: 0,
                timestamp: 1,
            },
            log_offset: None,
        };
        let second = AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 401,
            seq: 2,
            epoch: "epoch-test".to_string(),
            event: AgentStreamEvent::Timeline {
                item: AgentTimelineItem::ToolCall {
                    call_id: "call-1".to_string(),
                    name: "shell".to_string(),
                    detail: ToolCallDetail::Shell {
                        command: "echo".to_string(),
                        output: Some("第二行".to_string()),
                        exit_code: Some(0),
                    },
                    status: ToolCallStatus::Completed,
                    error: None,
                    subagent_id: None,
                },
                turn_id: None,
                seq: 1,
                timestamp: 2,
            },
            log_offset: None,
        };
        let first_line = serde_json::to_string(&first).expect("serialize first");
        let second_line = serde_json::to_string(&second).expect("serialize second");
        let offset = (first_line.len() + 1) as u64;
        fs::write(&log_path, format!("{first_line}\n{second_line}\n")).expect("write log");

        let database = setup_session_list_database();
        let started_at = current_millis();
        insert_session_list_row(
            &database,
            401,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            started_at,
            None,
        );
        database
            .execute(
                "UPDATE agent_sessions SET log_path = ?1 WHERE id = 401",
                params![log_path.to_string_lossy().to_string()],
            )
            .expect("update log path");

        let service = test_agent_session_service(&database);
        let item = service
            .read_timeline_item_at_offset(1, 401, offset)
            .expect("read one line");
        match item {
            AgentTimelineItem::ToolCall { call_id, .. } => assert_eq!(call_id, "call-1"),
            other => panic!("expected tool call, got {other:?}"),
        }
    }

    #[test]
    fn read_timeline_item_at_offset_rejects_unknown_session() {
        let database = setup_session_list_database();
        let service = test_agent_session_service(&database);
        let error = service
            .read_timeline_item_at_offset(1, 404, 0)
            .expect_err("missing session");
        assert_eq!(error.reason.as_deref(), Some("sessionNotFound"));
    }

    #[test]
    fn read_agent_timeline_treats_unmaterialized_standalone_thread_as_empty() {
        let database = setup_session_list_database();
        let started_at = current_millis();
        insert_session_list_row(
            &database,
            401,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            started_at,
            None,
        );

        let service = test_agent_session_service(&database);
        let handle: Arc<dyn AgentSessionHandle> = Arc::new(TimelineProtocolErrorHandle {
            message:
                "codex app-server 返回错误：thread test-thread is not materialized yet; includeTurns is unavailable before first user message".to_string(),
        });

        let result = service
            .read_agent_timeline(1, 401, Some(handle), None)
            .expect("read empty standalone timeline");

        assert!(result.items.is_empty());
        assert_eq!(result.effort, None);
        assert_eq!(result.model, None);
    }

    #[test]
    fn list_agent_sessions_keeps_pinned_order_when_activity_changes() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            301,
            Some(20),
            Some("First visible session"),
            Some("running"),
            AgentSessionStatus::Running,
            1_000,
            None,
        );
        insert_session_list_row(
            &database,
            302,
            Some(21),
            Some("Second visible session"),
            Some("running"),
            AgentSessionStatus::Running,
            2_000,
            None,
        );

        let service = test_agent_session_service(&database);
        let first_list = service.list_agent_sessions(1).expect("list sessions");
        assert_eq!(
            session_ids(&first_list.sessions),
            vec![302, 301],
            "newer inserted session should appear first"
        );

        database
            .execute(
                "UPDATE agent_sessions SET last_active_at = ?1 WHERE id = ?2",
                params![9_000_i64, 301_i64],
            )
            .expect("update activity");

        let second_list = service.list_agent_sessions(1).expect("list sessions");
        assert_eq!(session_ids(&second_list.sessions), vec![302, 301]);
    }

    #[test]
    fn list_agent_sessions_keeps_non_completed_sessions_when_completed_history_exceeds_limit() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            301,
            Some(20),
            Some("Running issue"),
            Some("running"),
            AgentSessionStatus::Running,
            10,
            None,
        );
        insert_session_list_row(
            &database,
            302,
            Some(21),
            Some("Review issue"),
            Some("review"),
            AgentSessionStatus::Running,
            11,
            None,
        );

        for index in 0..55 {
            insert_session_list_row(
                &database,
                400 + index,
                None,
                None,
                None,
                AgentSessionStatus::Closed,
                100 + index,
                Some(200 + index),
            );
        }

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list sessions");
        let ids = session_ids(&response.sessions);

        assert!(ids.contains(&301));
        assert!(ids.contains(&302));
        assert_eq!(response.sessions.len(), 52);
        assert!(!ids.contains(&400));
        assert!(ids.contains(&454));
    }

    #[test]
    fn list_agent_sessions_reads_persisted_turn_running_state() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            301,
            Some(20),
            Some("Completed turn issue"),
            Some("running"),
            AgentSessionStatus::Running,
            10,
            None,
        );
        insert_session_list_row(
            &database,
            302,
            Some(21),
            Some("Active turn issue"),
            Some("running"),
            AgentSessionStatus::Running,
            11,
            None,
        );
        database
            .execute(
                "UPDATE agent_sessions SET is_turn_running = 1 WHERE id = 302",
                [],
            )
            .expect("set active turn state");

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list sessions");
        let completed_turn_session = response
            .sessions
            .iter()
            .find(|session| session.session_id == 301)
            .expect("completed turn session");
        let active_turn_session = response
            .sessions
            .iter()
            .find(|session| session.session_id == 302)
            .expect("active turn session");

        assert!(!completed_turn_session.is_turn_running);
        assert!(active_turn_session.is_turn_running);
    }

    #[test]
    fn update_turn_ended_at_writes_timestamp_for_running_session() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            401,
            Some(30),
            Some("Grace issue"),
            Some("running"),
            AgentSessionStatus::Running,
            20,
            None,
        );
        let repository = AgentSessionRepository::new(&database);

        repository
            .update_turn_ended_at(401, 1_000)
            .expect("update turn_ended_at");

        let ended_at: Option<i64> = database
            .query_row(
                "SELECT turn_ended_at FROM agent_sessions WHERE id = 401",
                [],
                |row| row.get(0),
            )
            .expect("read turn_ended_at");
        assert_eq!(ended_at, Some(1_000));
    }

    #[test]
    fn clear_turn_ended_at_nulls_timestamp() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            402,
            Some(31),
            Some("Clear issue"),
            Some("running"),
            AgentSessionStatus::Running,
            21,
            None,
        );
        let repository = AgentSessionRepository::new(&database);
        repository.update_turn_ended_at(402, 1_000).expect("set");

        repository.clear_turn_ended_at(402).expect("clear");

        let ended_at: Option<i64> = database
            .query_row(
                "SELECT turn_ended_at FROM agent_sessions WHERE id = 402",
                [],
                |row| row.get(0),
            )
            .expect("read turn_ended_at");
        assert_eq!(ended_at, None);
    }

    #[test]
    fn mark_terminated_clears_turn_ended_at() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            403,
            Some(32),
            Some("Terminate issue"),
            Some("running"),
            AgentSessionStatus::Running,
            22,
            None,
        );
        let repository = AgentSessionRepository::new(&database);
        repository.update_turn_ended_at(403, 1_000).expect("set");

        database
            .execute(
                "UPDATE agent_sessions SET status = 'stopped', is_turn_running = 0, turn_ended_at = NULL, closed_at = 50 WHERE id = 403 AND closed_at IS NULL AND del = 0",
                [],
            )
            .expect("terminate");

        let ended_at: Option<i64> = database
            .query_row(
                "SELECT turn_ended_at FROM agent_sessions WHERE id = 403",
                [],
                |row| row.get(0),
            )
            .expect("read turn_ended_at");
        assert_eq!(ended_at, None);
    }

    #[test]
    fn record_turn_completed_writes_times_without_touching_processing_ms() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            410,
            Some(40),
            Some("Processing issue"),
            Some("running"),
            AgentSessionStatus::Running,
            30,
            None,
        );
        let repository = AgentSessionRepository::new(&database);
        repository
            .update_turn_running(410, true, 1_000)
            .expect("start turn");
        repository
            .update_turn_started_at(410, 1_000)
            .expect("set turn start");
        // 累计处理时长由活跃时长心跳独占写入；Turn 正常完成不再追加墙钟差。
        repository
            .accumulate_active_time_ms(3_000, 4_000)
            .expect("accumulate active time");
        repository
            .record_turn_completed(410, 4_200)
            .expect("complete turn");

        let (processing_ms, last_output_at, turn_ended_at): (i64, Option<i64>, Option<i64>) =
            database
                .query_row(
                    "SELECT processing_ms, last_output_at, turn_ended_at FROM agent_sessions WHERE id = 410",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
            .expect("read duration columns");
        assert_eq!(processing_ms, 3_000);
        assert_eq!(last_output_at, Some(4_200));
        assert_eq!(turn_ended_at, Some(4_200));

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list sessions");
        let session = response
            .sessions
            .iter()
            .find(|session| session.session_id == 410)
            .expect("find session");
        assert_eq!(session.processing_ms, 3_000);
        assert_eq!(session.last_output_at, Some(4_200));
    }

    #[test]
    fn record_turn_completed_does_not_accumulate_across_multiple_turns() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            411,
            Some(41),
            Some("Multi turn issue"),
            Some("running"),
            AgentSessionStatus::Running,
            30,
            None,
        );
        let repository = AgentSessionRepository::new(&database);
        repository
            .update_turn_started_at(411, 1_000)
            .expect("turn1 start");
        repository
            .record_turn_completed(411, 4_200)
            .expect("turn1 end");
        repository
            .update_turn_started_at(411, 10_000)
            .expect("turn2 start");
        repository
            .record_turn_completed(411, 12_000)
            .expect("turn2 end");

        let processing_ms: i64 = database
            .query_row(
                "SELECT processing_ms FROM agent_sessions WHERE id = 411",
                [],
                |row| row.get(0),
            )
            .expect("read processing_ms");
        assert_eq!(processing_ms, 0);
    }

    #[test]
    fn record_turn_completed_without_turn_start_keeps_processing_ms_and_writes_last_output_at() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            412,
            Some(42),
            Some("Missing start issue"),
            Some("running"),
            AgentSessionStatus::Running,
            30,
            None,
        );
        let repository = AgentSessionRepository::new(&database);
        // 漏记 turn_started_at 直接完成：仍照旧写最后输出时间，累计值不受影响。
        repository
            .record_turn_completed(412, 4_200)
            .expect("complete turn");

        let (processing_ms, last_output_at): (i64, Option<i64>) = database
            .query_row(
                "SELECT processing_ms, last_output_at FROM agent_sessions WHERE id = 412",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read columns");
        assert_eq!(processing_ms, 0);
        assert_eq!(last_output_at, Some(4_200));
    }

    fn active_time_processing_ms(connection: &Connection, session_id: i64) -> i64 {
        connection
            .query_row(
                "SELECT processing_ms FROM agent_sessions WHERE id = ?1",
                params![session_id],
                |row| row.get(0),
            )
            .expect("read processing_ms")
    }

    /// 直接置 Turn 运行标记：仓储方法带 status / del 守卫，构造「已停止 / 已删除但
    /// Turn 标记仍在」的组合只能写库。
    fn force_session_turn_running(connection: &Connection, session_id: i64, turn_started_at: i64) {
        connection
            .execute(
                "UPDATE agent_sessions SET is_turn_running = 1, turn_started_at = ?1 WHERE id = ?2",
                params![turn_started_at, session_id],
            )
            .expect("start turn");
    }

    #[test]
    fn active_time_heartbeat_accumulates_only_running_sessions_with_running_turn() {
        let database = setup_session_list_database();
        let repository = AgentSessionRepository::new(&database);
        insert_session_list_row(
            &database,
            420,
            Some(50),
            Some("Active issue"),
            Some("running"),
            AgentSessionStatus::Running,
            1_000,
            None,
        );
        repository
            .update_turn_running(420, true, 95_000)
            .expect("start turn");
        repository
            .update_turn_started_at(420, 95_000)
            .expect("set turn start");
        // 运行中但 Turn 不在跑：Turn 之间的用户等待不计入。
        insert_session_list_row(
            &database,
            421,
            Some(51),
            Some("Idle turn issue"),
            Some("running"),
            AgentSessionStatus::Running,
            1_000,
            None,
        );
        // 已停止：心跳不再累加。
        insert_session_list_row(
            &database,
            422,
            Some(52),
            Some("Stopped issue"),
            Some("running"),
            AgentSessionStatus::Stopped,
            1_000,
            Some(90_000),
        );
        force_session_turn_running(&database, 422, 95_000);
        // 已软删除：心跳不再累加。
        insert_session_list_row(
            &database,
            423,
            Some(53),
            Some("Deleted issue"),
            Some("running"),
            AgentSessionStatus::Running,
            1_000,
            None,
        );
        force_session_turn_running(&database, 423, 95_000);
        database
            .execute("UPDATE agent_sessions SET del = 1 WHERE id = 423", [])
            .expect("soft delete session");

        repository
            .accumulate_active_time_ms(5_000, 100_000)
            .expect("accumulate active time");

        assert_eq!(active_time_processing_ms(&database, 420), 5_000);
        assert_eq!(active_time_processing_ms(&database, 421), 0);
        assert_eq!(active_time_processing_ms(&database, 422), 0);
        assert_eq!(active_time_processing_ms(&database, 423), 0);
    }

    #[test]
    fn active_time_heartbeat_clamps_accumulation_to_turn_start() {
        let database = setup_session_list_database();
        let repository = AgentSessionRepository::new(&database);
        insert_session_list_row(
            &database,
            424,
            Some(54),
            Some("Clamped issue"),
            Some("running"),
            AgentSessionStatus::Running,
            1_000,
            None,
        );
        // Turn 只跑了 1 秒：本次 5 秒活跃增量里，Turn 开始前的 4 秒被夹掉。
        repository
            .update_turn_running(424, true, 99_000)
            .expect("start turn");
        repository
            .update_turn_started_at(424, 99_000)
            .expect("set turn start");

        repository
            .accumulate_active_time_ms(5_000, 100_000)
            .expect("accumulate active time");

        assert_eq!(active_time_processing_ms(&database, 424), 1_000);
    }

    #[test]
    fn active_time_heartbeat_accumulates_nothing_without_turn_start() {
        let database = setup_session_list_database();
        let repository = AgentSessionRepository::new(&database);
        insert_session_list_row(
            &database,
            425,
            Some(55),
            Some("Missing turn start issue"),
            Some("running"),
            AgentSessionStatus::Running,
            1_000,
            None,
        );
        repository
            .update_turn_running(425, true, 95_000)
            .expect("start turn without started_at");

        repository
            .accumulate_active_time_ms(5_000, 100_000)
            .expect("accumulate active time");

        assert_eq!(active_time_processing_ms(&database, 425), 0);
    }

    #[test]
    fn mark_terminated_clears_turn_started_at_but_keeps_processing_ms() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            413,
            Some(43),
            Some("Crash issue"),
            Some("running"),
            AgentSessionStatus::Running,
            30,
            None,
        );
        let repository = AgentSessionRepository::new(&database);
        repository
            .update_turn_running(413, true, 1_000)
            .expect("start turn");
        repository
            .update_turn_started_at(413, 1_000)
            .expect("set turn start");
        repository
            .accumulate_active_time_ms(3_000, 4_000)
            .expect("accumulate active time");

        // 模拟 crashed 收尾（mark_terminated SQL）：清 turn_started_at，processing_ms 保留。
        database
            .execute(
                "UPDATE agent_sessions SET status = 'crashed', is_turn_running = 0, turn_ended_at = NULL, turn_started_at = NULL, last_active_at = MAX(last_active_at + 1, 5000), closed_at = COALESCE(closed_at, 5000) WHERE id = 413 AND closed_at IS NULL AND del = 0",
                [],
            )
            .expect("terminate");

        let (turn_started_at, processing_ms): (Option<i64>, i64) = database
            .query_row(
                "SELECT turn_started_at, processing_ms FROM agent_sessions WHERE id = 413",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read columns");
        assert_eq!(turn_started_at, None);
        assert_eq!(processing_ms, 3_000);
    }

    #[test]
    fn list_agent_sessions_does_not_report_stopped_session_turn_as_running() {
        let database = setup_session_list_database();
        let log_path =
            std::env::temp_dir().join(format!("redwhisk-stopped-turn-{}.jsonl", current_millis()));
        fs::write(
            &log_path,
            "{\"projectId\":1,\"sessionId\":303,\"seq\":1,\"epoch\":\"test\",\"event\":{\"type\":\"turn_started\",\"turnId\":\"t3\"}}\n",
        )
        .expect("write stopped turn log");
        insert_session_list_row(
            &database,
            303,
            Some(22),
            Some("Stopped turn issue"),
            Some("running"),
            AgentSessionStatus::Stopped,
            12,
            Some(13),
        );
        database
            .execute(
                "UPDATE agent_sessions SET log_path = ?1 WHERE id = 303",
                params![log_path.to_string_lossy().to_string()],
            )
            .expect("set stopped log path");

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list sessions");
        let stopped_turn_session = response
            .sessions
            .iter()
            .find(|session| session.session_id == 303)
            .expect("stopped turn session");

        assert!(!stopped_turn_session.is_turn_running);

        fs::remove_file(log_path).ok();
    }

    #[test]
    fn list_agent_sessions_does_not_report_empty_standalone_session_turn_as_running() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            304,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            current_millis(),
            None,
        );

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list sessions");
        let standalone_session = response
            .sessions
            .iter()
            .find(|session| session.session_id == 304)
            .expect("standalone session");

        assert!(!standalone_session.is_turn_running);
    }

    #[test]
    fn list_reports_turn_running_within_grace_after_turn_ended() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            501,
            Some(40),
            Some("Grace within issue"),
            Some("running"),
            AgentSessionStatus::Running,
            30,
            None,
        );
        database
            .execute(
                "UPDATE agent_sessions SET is_turn_running = 1, turn_ended_at = ?1 WHERE id = 501",
                params![current_millis() - 1_000],
            )
            .expect("set grace within");

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list");
        let session = response
            .sessions
            .iter()
            .find(|s| s.session_id == 501)
            .expect("session");
        assert!(session.is_turn_running);
    }

    #[test]
    fn list_reports_turn_idle_after_grace_expires() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            502,
            Some(41),
            Some("Grace expired issue"),
            Some("running"),
            AgentSessionStatus::Running,
            31,
            None,
        );
        database
            .execute(
                "UPDATE agent_sessions SET is_turn_running = 1, turn_ended_at = ?1 WHERE id = 502",
                params![current_millis() - 4_000],
            )
            .expect("set grace expired");

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list");
        let session = response
            .sessions
            .iter()
            .find(|s| s.session_id == 502)
            .expect("session");
        assert!(!session.is_turn_running);
    }

    #[test]
    fn finalize_turn_after_grace_clears_flag_when_unpreempted() {
        let connection = setup_session_list_database();
        insert_session_list_row(
            &connection,
            604,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            current_millis(),
            None,
        );
        let ended_at = current_millis();
        connection
            .execute(
                "UPDATE agent_sessions SET is_turn_running = 1, turn_ended_at = ?1 WHERE id = 604",
                params![ended_at],
            )
            .expect("set grace ended");

        let repository = AgentSessionRepository::new(&connection);
        let finalized = repository
            .finalize_turn_after_grace(604, ended_at)
            .expect("finalize");
        assert!(finalized);

        let (is_turn_running, turn_ended_at): (i64, Option<i64>) = connection
            .query_row(
                "SELECT is_turn_running, turn_ended_at FROM agent_sessions WHERE id = 604",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read row");
        assert_eq!(is_turn_running, 0);
        assert!(turn_ended_at.is_none());
    }

    #[test]
    fn finalize_turn_after_grace_noop_when_turn_ended_at_refreshed() {
        let connection = setup_session_list_database();
        insert_session_list_row(
            &connection,
            605,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            current_millis(),
            None,
        );
        let first_ended_at = current_millis();
        connection
            .execute(
                "UPDATE agent_sessions SET is_turn_running = 1, turn_ended_at = ?1 WHERE id = 605",
                params![first_ended_at],
            )
            .expect("set first ended");
        // 并发 sub-turn 刷新 turn_ended_at 为更新的值（自身延迟任务接管收尾）。
        let refreshed_ended_at = first_ended_at + 1_000;
        connection
            .execute(
                "UPDATE agent_sessions SET turn_ended_at = ?1 WHERE id = 605",
                params![refreshed_ended_at],
            )
            .expect("refresh ended");

        let finalized = AgentSessionRepository::new(&connection)
            .finalize_turn_after_grace(605, first_ended_at)
            .expect("finalize");
        assert!(!finalized, "turn_ended_at 已被刷新，旧值的收尾应为 no-op");

        let turn_ended_at: Option<i64> = connection
            .query_row(
                "SELECT turn_ended_at FROM agent_sessions WHERE id = 605",
                [],
                |row| row.get(0),
            )
            .expect("read row");
        assert_eq!(turn_ended_at, Some(refreshed_ended_at));
    }

    #[test]
    fn finalize_turn_after_grace_noop_after_turn_started() {
        let connection = setup_session_list_database();
        insert_session_list_row(
            &connection,
            606,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            current_millis(),
            None,
        );
        let ended_at = current_millis();
        connection
            .execute(
                "UPDATE agent_sessions SET is_turn_running = 1, turn_ended_at = ?1 WHERE id = 606",
                params![ended_at],
            )
            .expect("set ended");
        // 新 turn 开始：clear turn_ended_at（CAS 守卫不再命中旧值）。
        AgentSessionRepository::new(&connection)
            .clear_turn_ended_at(606)
            .expect("clear");

        let finalized = AgentSessionRepository::new(&connection)
            .finalize_turn_after_grace(606, ended_at)
            .expect("finalize");
        assert!(!finalized, "新 turn 已抢占，收尾应为 no-op");
    }

    #[test]
    fn finalize_turn_after_grace_noop_when_deleted_or_stopped() {
        let connection = setup_session_list_database();
        let ended_at = current_millis();

        insert_session_list_row(
            &connection,
            607,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            current_millis(),
            None,
        );
        connection
            .execute(
                "UPDATE agent_sessions SET is_turn_running = 1, turn_ended_at = ?1, del = 1 WHERE id = 607",
                params![ended_at],
            )
            .expect("set deleted");
        let finalized_deleted = AgentSessionRepository::new(&connection)
            .finalize_turn_after_grace(607, ended_at)
            .expect("finalize deleted");
        assert!(!finalized_deleted, "已删除 session 不应被收尾");

        insert_session_list_row(
            &connection,
            608,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            current_millis(),
            None,
        );
        connection
            .execute(
                "UPDATE agent_sessions SET is_turn_running = 1, turn_ended_at = ?1, status = 'stopped' WHERE id = 608",
                params![ended_at],
            )
            .expect("set stopped");
        let finalized_stopped = AgentSessionRepository::new(&connection)
            .finalize_turn_after_grace(608, ended_at)
            .expect("finalize stopped");
        assert!(!finalized_stopped, "已停止 session 不应被收尾");
    }

    #[test]
    fn list_reports_turn_running_when_turn_ended_at_null_and_running() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            503,
            Some(42),
            Some("Null ended issue"),
            Some("running"),
            AgentSessionStatus::Running,
            32,
            None,
        );
        database
            .execute(
                "UPDATE agent_sessions SET is_turn_running = 1 WHERE id = 503",
                [],
            )
            .expect("set running");

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list");
        let session = response
            .sessions
            .iter()
            .find(|s| s.session_id == 503)
            .expect("session");
        assert!(session.is_turn_running);
    }

    #[test]
    fn empty_error_turn_failed_keeps_running_within_grace() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            601,
            Some(50),
            Some("Empty error issue"),
            Some("running"),
            AgentSessionStatus::Running,
            40,
            None,
        );
        // 模拟 broadcaster 对空 error turn_failed 的处理：写 turn_ended_at，不置 0。
        let repository = AgentSessionRepository::new(&database);
        repository
            .update_turn_running(601, true, 40)
            .expect("start");
        repository
            .update_turn_ended_at(601, current_millis() - 1_000)
            .expect("empty fail");

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list");
        let session = response
            .sessions
            .iter()
            .find(|s| s.session_id == 601)
            .expect("session");
        assert!(
            session.is_turn_running,
            "空 error turn_failed 在 grace 内应仍运行"
        );
    }

    #[test]
    fn concurrent_turn_completions_refresh_grace_window() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            602,
            Some(51),
            Some("Concurrent turns issue"),
            Some("running"),
            AgentSessionStatus::Running,
            41,
            None,
        );
        let repository = AgentSessionRepository::new(&database);
        repository
            .update_turn_running(602, true, 41)
            .expect("start");
        // 多个并发 sub turn 陆续 completed：每次刷新 turn_ended_at。
        repository
            .update_turn_ended_at(602, current_millis() - 2_500)
            .expect("sub turn 1");
        repository
            .update_turn_ended_at(602, current_millis() - 1_000)
            .expect("sub turn 2");

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list");
        let session = response
            .sessions
            .iter()
            .find(|s| s.session_id == 602)
            .expect("session");
        assert!(
            session.is_turn_running,
            "最近一次 completed 在 grace 内应仍运行"
        );
    }

    #[test]
    fn turn_canceled_and_error_turn_failed_terminate_immediately() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            603,
            Some(52),
            Some("Cancel issue"),
            Some("running"),
            AgentSessionStatus::Running,
            42,
            None,
        );
        let repository = AgentSessionRepository::new(&database);
        repository
            .update_turn_running(603, true, 42)
            .expect("start");
        // 模拟 EndedImmediately：置 is_turn_running=0 + 清 turn_ended_at。
        repository
            .update_turn_running(603, false, 42)
            .expect("cancel");
        repository.clear_turn_ended_at(603).expect("clear");

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list");
        let session = response
            .sessions
            .iter()
            .find(|s| s.session_id == 603)
            .expect("session");
        assert!(!session.is_turn_running, "turn_canceled 应立即非运行");
    }

    #[test]
    fn delete_standalone_session_soft_deletes_session() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            305,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            current_millis(),
            None,
        );

        let service = test_agent_session_service(&database);
        let result = service
            .delete_standalone_session(1, 305)
            .expect("delete standalone session");

        assert_eq!(result.session_id, 305);
        let response = service.list_agent_sessions(1).expect("list sessions");
        assert!(!session_ids(&response.sessions).contains(&305));

        let events = EventRepository::new(&database)
            .list_session_events(305)
            .expect("list session events");
        assert!(events.iter().any(|event| {
            event.event_type == SessionEventType::SessionClosed
                && event
                    .payload_json
                    .contains("\"reason\":\"session_deleted\"")
        }));
    }

    #[test]
    fn delete_standalone_session_rejects_linked_issue_session() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            306,
            Some(26),
            Some("Linked issue"),
            Some("running"),
            AgentSessionStatus::Running,
            current_millis(),
            None,
        );

        let service = test_agent_session_service(&database);
        let result = service.delete_standalone_session(1, 306);

        assert!(result.is_err());
        let response = service.list_agent_sessions(1).expect("list sessions");
        assert!(session_ids(&response.sessions).contains(&306));
    }

    #[test]
    fn delete_standalone_session_removes_session_log_file() {
        let database = setup_session_list_database();
        let temp_dir = tempdir().expect("temp dir");
        let log_file = temp_dir.path().join("standalone-308.jsonl");
        fs::write(&log_file, b"{}").expect("write session log file");
        assert!(log_file.exists());

        insert_session_list_row(
            &database,
            308,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            current_millis(),
            None,
        );
        database
            .execute(
                "UPDATE agent_sessions SET log_path = ?1 WHERE id = ?2",
                params![log_file.to_string_lossy().to_string(), 308],
            )
            .expect("point session log_path at temp file");

        let service = test_agent_session_service(&database);
        service
            .delete_standalone_session(1, 308)
            .expect("delete standalone session");

        assert!(
            !log_file.exists(),
            "自定义 session 删除后应同步删除磁盘上的 session log 文件"
        );
    }

    #[test]
    fn update_standalone_session_title_persists_title() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            307,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            current_millis(),
            None,
        );

        let service = test_agent_session_service(&database);
        let result = service
            .update_standalone_session_title(UpdateAgentSessionTitleInput {
                project_id: 1,
                session_id: 307,
                title: " Renamed Session ".to_string(),
            })
            .expect("update standalone session title");

        assert_eq!(result.session_id, 307);
        assert_eq!(result.title, "Renamed Session");
        let response = service.list_agent_sessions(1).expect("list sessions");
        let session = response
            .sessions
            .iter()
            .find(|session| session.session_id == 307)
            .expect("renamed session");
        assert_eq!(session.title.as_deref(), Some("Renamed Session"));
    }

    #[test]
    fn update_standalone_session_title_rejects_linked_issue_session() {
        let database = setup_session_list_database();
        insert_session_list_row(
            &database,
            308,
            Some(28),
            Some("Linked issue"),
            Some("running"),
            AgentSessionStatus::Running,
            current_millis(),
            None,
        );

        let service = test_agent_session_service(&database);
        let result = service.update_standalone_session_title(UpdateAgentSessionTitleInput {
            project_id: 1,
            session_id: 308,
            title: "Renamed Session".to_string(),
        });

        assert!(result.is_err());
        let response = service.list_agent_sessions(1).expect("list sessions");
        let session = response
            .sessions
            .iter()
            .find(|session| session.session_id == 308)
            .expect("linked session");
        assert_eq!(session.title, None);
    }

    #[test]
    fn list_agent_sessions_uses_persisted_turn_running_state() {
        let database = setup_session_list_database();
        let started_at = current_millis();
        insert_session_list_row(
            &database,
            309,
            Some(29),
            Some("Running issue"),
            Some("running"),
            AgentSessionStatus::Running,
            started_at,
            None,
        );
        let log_path = "/tmp/redwhisk-session-309.jsonl";
        fs::write(log_path, "{\"event\":{\"type\":\"turn_started\"}}\n")
            .expect("write session log");

        let service = test_agent_session_service(&database);
        let response = service.list_agent_sessions(1).expect("list sessions");
        let session = response
            .sessions
            .iter()
            .find(|session| session.session_id == 309)
            .expect("listed session");

        assert!(!session.is_turn_running);
    }

    #[test]
    fn resolve_session_cwd_for_resume_restores_missing_redwhisk_worktree() {
        let temp_dir = tempdir().expect("temp dir");
        let repo_dir = temp_dir.path().join("repo");
        let worktree_path = temp_dir.path().join("worktrees").join("issue-16");
        create_git_repo(&repo_dir);
        git(&repo_dir, &["branch", "issue-16"]);

        let database = setup_session_list_database();
        database
            .execute(
                "UPDATE projects SET repo_path = ?1 WHERE id = 1",
                params![repo_dir.to_string_lossy().to_string()],
            )
            .expect("update project repo");
        let service = test_agent_session_service(&database);
        let session = test_worktree_session(worktree_path.to_string_lossy().as_ref());

        let cwd = service
            .resolve_session_cwd_for_resume(&session)
            .expect("resolve cwd");

        assert_eq!(cwd, worktree_path.to_string_lossy());
        assert!(worktree_path.is_dir());
        assert_eq!(
            git_output(&worktree_path, &["branch", "--show-current"]),
            "issue-16"
        );
        assert!(should_restore_redwhisk_worktree(&session));
        assert_eq!(
            preferred_session_cwd(&session),
            worktree_path.to_string_lossy()
        );
    }

    #[test]
    fn resolve_session_cwd_for_model_list_falls_back_to_project_repo_when_worktree_is_missing() {
        let temp_dir = tempdir().expect("temp dir");
        let repo_dir = temp_dir.path().join("repo");
        let worktree_path = temp_dir.path().join("worktrees").join("issue-16");
        create_git_repo(&repo_dir);

        let database = setup_session_list_database();
        database
            .execute(
                "UPDATE projects SET repo_path = ?1 WHERE id = 1",
                params![repo_dir.to_string_lossy().to_string()],
            )
            .expect("update project repo");
        let service = test_agent_session_service(&database);
        let session = test_worktree_session(worktree_path.to_string_lossy().as_ref());

        let cwd = service
            .resolve_session_cwd_for_model_list(&session)
            .expect("resolve model cwd");

        assert_eq!(cwd, repo_dir.to_string_lossy());
        assert!(!worktree_path.exists());
    }

    fn test_session_record(log_path: &str) -> AgentSessionRecord {
        AgentSessionRecord {
            id: 7,
            number: 0,
            project_id: 1,
            issue_id: None,
            title: Some("test".to_string()),
            agent_profile_id: 0,
            workflow_skill_name: None,
            provider_session_id: None,
            status: AgentSessionStatus::Stopped,
            attention: AgentSessionAttention::None,
            working_dir: "/tmp/redwhisk".to_string(),
            command_snapshot: String::new(),
            prompt_snapshot: String::new(),
            display_mode: "json".to_string(),
            workspace_mode: WorkspaceMode::CurrentBranch,
            target_branch: None,
            workspace_branch: None,
            workspace_path: None,
            origin_branch: None,
            worktree_owner: WorktreeOwner::External,
            worktree_root_path: None,
            worktree_setup_command: None,
            log_path: log_path.to_string(),
            runtime_log_path: None,
            latest_output: None,
            last_active_at: 1,
            started_at: 1,
            closed_at: Some(2),
            session_kind: crate::types::agent_session::AgentSessionKind::Standalone,
            parent_session_id: None,
            workflow_run_node_id: None,
        }
    }

    fn test_worktree_session(worktree_path: &str) -> AgentSessionRecord {
        AgentSessionRecord {
            id: 30,
            number: 0,
            project_id: 1,
            issue_id: Some(16),
            title: None,
            agent_profile_id: 101,
            workflow_skill_name: None,
            provider_session_id: Some("thread-16".to_string()),
            status: AgentSessionStatus::Stopped,
            attention: AgentSessionAttention::None,
            working_dir: worktree_path.to_string(),
            command_snapshot: "codex".to_string(),
            prompt_snapshot: String::new(),
            display_mode: "json".to_string(),
            workspace_mode: WorkspaceMode::Worktree,
            target_branch: Some("devlop".to_string()),
            workspace_branch: Some("issue-16".to_string()),
            workspace_path: Some(worktree_path.to_string()),
            origin_branch: Some("devlop".to_string()),
            worktree_owner: WorktreeOwner::Redwhisk,
            worktree_root_path: None,
            worktree_setup_command: Some(String::new()),
            log_path: "/tmp/redwhisk-session-30.jsonl".to_string(),
            runtime_log_path: None,
            latest_output: None,
            last_active_at: 1,
            started_at: 1,
            closed_at: Some(2),
            session_kind: crate::types::agent_session::AgentSessionKind::SingleExecution,
            parent_session_id: None,
            workflow_run_node_id: None,
        }
    }

    fn test_agent_profile(
        agent_type: AgentType,
        command: &str,
    ) -> crate::db::agent_profile_repository::AgentProfileRow {
        crate::db::agent_profile_repository::AgentProfileRow {
            id: 101,
            name: "Test Agent".to_string(),
            agent_type,
            command: command.to_string(),
            scope: AgentScope::Project,
            project_id: Some(1),
            mode: "auto".to_string(),
            dangerous: false,
            default_skill: String::new(),
            prompt_template: String::new(),
            del: 0,
            display_mode: String::from("json"),
            enabled: true,
            display_order: Some(1),
        }
    }

    /// 读某 Session 最后一条 `session_started` 事件的 payload。
    pub(super) fn session_started_payload(
        connection: &Connection,
        session_id: i64,
    ) -> serde_json::Value {
        let payload: String = connection
            .query_row(
                "SELECT payload_json FROM session_events
                 WHERE session_id = ?1 AND event_type = 'session_started'
                 ORDER BY id DESC LIMIT 1",
                params![session_id],
                |row| row.get(0),
            )
            .expect("session_started payload");
        serde_json::from_str(&payload).expect("session_started payload json")
    }

    fn current_millis() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("unix time")
            .as_millis() as i64
    }

    pub(super) fn setup_session_list_database() -> Connection {
        let connection = Connection::open_in_memory().expect("open database");
        MigrationRunner::default()
            .run(&connection)
            .expect("run migrations");
        connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'RedWhisk', ?1, 1, 1)",
                params![std::env::temp_dir().to_string_lossy().to_string()],
            )
            .expect("insert project");
        connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
                 VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)",
                [],
            )
            .expect("insert profile");
        connection
    }

    pub(super) fn test_agent_session_service(connection: &Connection) -> AgentSessionService<'_> {
        AgentSessionService::new(
            IssueRepository::new(connection),
            ProjectRepository::new(connection),
            AgentProfileRepository::new(connection),
            AgentSessionRepository::new(connection),
        )
    }

    pub(super) fn insert_session_list_row(
        connection: &Connection,
        session_id: i64,
        issue_id: Option<i64>,
        issue_title: Option<&str>,
        issue_status: Option<&str>,
        session_status: AgentSessionStatus,
        started_at: i64,
        closed_at: Option<i64>,
    ) {
        if let (Some(issue_id), Some(issue_title), Some(issue_status)) =
            (issue_id, issue_title, issue_status)
        {
            connection
                .execute(
                    "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
                     VALUES (
                       ?1, 1,
                       (SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = 1),
                       ?2, '', ?3, ?4, ?4, 0
                     )",
                    params![issue_id, issue_title, issue_status, started_at],
                )
                .expect("insert issue");
        }

        connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, issue_id, title, agent_profile_id, status, attention,
                   working_dir, command_snapshot, prompt_snapshot, workspace_mode,
                   target_branch, workspace_branch, workspace_path,
                   worktree_root_path, log_path, list_inserted_at, last_active_at, started_at,
                   closed_at, del
                 ) VALUES (
                   ?1, 1,
                   (SELECT COALESCE(MAX(number), 0) + 1 FROM agent_sessions WHERE project_id = 1),
                   ?2, NULL, 101, ?3, 'none',
                   ?4, '', '', 'current_branch',
                   NULL, NULL, ?4,
                   NULL, ?5, ?6, ?6, ?7, ?8, 0
                 )",
                params![
                    session_id,
                    issue_id,
                    session_status_literal(&session_status),
                    std::env::temp_dir().to_string_lossy().to_string(),
                    format!("/tmp/redwhisk-session-{session_id}.jsonl"),
                    started_at,
                    started_at,
                    closed_at,
                ],
            )
            .expect("insert session");
    }

    fn session_status_literal(status: &AgentSessionStatus) -> &'static str {
        match status {
            AgentSessionStatus::Running => "running",
            AgentSessionStatus::Closed => "closed",
            AgentSessionStatus::Crashed => "crashed",
            AgentSessionStatus::Stopped => "stopped",
        }
    }

    fn session_ids(sessions: &[crate::types::agent_session::AgentSessionListItem]) -> Vec<i64> {
        sessions.iter().map(|session| session.session_id).collect()
    }

    fn create_git_repo(repo_dir: &Path) {
        fs::create_dir_all(repo_dir).expect("create repo dir");
        git(repo_dir, &["init"]);
        git(repo_dir, &["config", "user.email", "redwhisk@example.test"]);
        git(repo_dir, &["config", "user.name", "RedWhisk Test"]);
        git(repo_dir, &["checkout", "-b", "devlop"]);
        fs::write(repo_dir.join("base.txt"), "base\n").expect("write base file");
        git(repo_dir, &["add", "base.txt"]);
        git(repo_dir, &["commit", "-m", "initial"]);
    }

    fn git(repo_dir: &Path, args: &[&str]) {
        let output = Command::new("git")
            .args(args)
            .current_dir(repo_dir)
            .output()
            .expect("run git");
        assert!(
            output.status.success(),
            "git {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn git_output(repo_dir: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .args(args)
            .current_dir(repo_dir)
            .output()
            .expect("run git");
        assert!(
            output.status.success(),
            "git {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout)
            .expect("git output utf8")
            .trim()
            .to_string()
    }

    fn insert_issue_row(connection: &Connection, issue_id: i64, status: &str) {
        connection
            .execute(
                "INSERT INTO issues (id, project_id, title, description, status, created_at, updated_at, del)
                 VALUES (1, ?1, ?2, '', ?3, 1, 1, 0)",
                params![issue_id, format!("issue-{issue_id}"), status],
            )
            .expect("insert issue");
    }

    fn insert_worktree_session_row(
        connection: &Connection,
        session_id: i64,
        issue_id: i64,
        workspace_path: &str,
        workspace_branch: &str,
        owner: WorktreeOwner,
        del: bool,
    ) {
        connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, issue_id, title, agent_profile_id, status, attention,
                   working_dir, command_snapshot, prompt_snapshot, workspace_mode,
                   target_branch, workspace_branch, workspace_path,
                   origin_branch, worktree_owner, worktree_root_path, worktree_setup_command,
                   log_path, list_inserted_at, last_active_at, started_at, closed_at, del
                 ) VALUES (
                   ?1, 1,
                   (SELECT COALESCE(MAX(number), 0) + 1 FROM agent_sessions WHERE project_id = 1),
                   ?2, NULL, 101, 'closed', 'none',
                   ?3, '', '', 'worktree',
                   'devlop', ?4, ?3,
                   'devlop', ?5, NULL, NULL,
                   ?6, 1, 1, 1, 1, ?7
                 )",
                params![
                    session_id,
                    issue_id,
                    workspace_path,
                    workspace_branch,
                    owner.as_str(),
                    format!("/tmp/redwhisk-session-{session_id}.jsonl"),
                    if del { 1 } else { 0 },
                ],
            )
            .expect("insert worktree session");
    }

    #[test]
    fn get_issue_worktree_status_reports_not_exists_when_no_worktree_session() {
        let database = setup_session_list_database();
        insert_issue_row(&database, 16, "backlog");
        let service = test_agent_session_service(&database);

        let status = service
            .get_issue_worktree_status(GetIssueWorktreeStatusInput {
                project_id: 1,
                issue_id: 16,
            })
            .expect("status");

        assert!(!status.exists);
        assert!(!status.can_delete);
        assert!(status.workspace_path.is_none());
        assert!(status.workspace_branch.is_none());
    }

    #[test]
    fn get_issue_worktree_status_detects_existing_redwhisk_worktree() {
        let temp_dir = tempdir().expect("temp dir");
        let repo_dir = temp_dir.path().join("repo");
        let worktree_path = temp_dir.path().join("worktrees").join("issue-16");
        create_git_repo(&repo_dir);
        git(
            &repo_dir,
            &[
                "worktree",
                "add",
                "-b",
                "issue-16",
                worktree_path.to_string_lossy().as_ref(),
                "devlop",
            ],
        );

        let database = setup_session_list_database();
        database
            .execute(
                "UPDATE projects SET repo_path = ?1 WHERE id = 1",
                params![repo_dir.to_string_lossy().to_string()],
            )
            .expect("update project repo");
        insert_issue_row(&database, 16, "backlog");
        insert_worktree_session_row(
            &database,
            30,
            16,
            worktree_path.to_string_lossy().as_ref(),
            "issue-16",
            WorktreeOwner::Redwhisk,
            true,
        );

        let service = test_agent_session_service(&database);
        let status = service
            .get_issue_worktree_status(GetIssueWorktreeStatusInput {
                project_id: 1,
                issue_id: 16,
            })
            .expect("status");

        assert!(status.exists);
        assert!(status.can_delete);
        assert_eq!(
            status.workspace_path,
            Some(worktree_path.to_string_lossy().to_string())
        );
        assert_eq!(status.workspace_branch.as_deref(), Some("issue-16"));
    }

    #[test]
    fn get_issue_worktree_status_reports_not_deletable_for_external_owner() {
        let temp_dir = tempdir().expect("temp dir");
        let external_path = temp_dir.path().join("external-worktree");
        fs::create_dir_all(&external_path).expect("create external dir");

        let database = setup_session_list_database();
        insert_issue_row(&database, 16, "backlog");
        insert_worktree_session_row(
            &database,
            30,
            16,
            external_path.to_string_lossy().as_ref(),
            "issue-16",
            WorktreeOwner::External,
            true,
        );

        let service = test_agent_session_service(&database);
        let status = service
            .get_issue_worktree_status(GetIssueWorktreeStatusInput {
                project_id: 1,
                issue_id: 16,
            })
            .expect("status");

        assert!(status.exists);
        assert!(!status.can_delete);
    }

    #[test]
    fn delete_issue_worktree_removes_directory_and_branch() {
        let temp_dir = tempdir().expect("temp dir");
        let repo_dir = temp_dir.path().join("repo");
        let worktree_path = temp_dir.path().join("worktrees").join("issue-16");
        create_git_repo(&repo_dir);
        git(
            &repo_dir,
            &[
                "worktree",
                "add",
                "-b",
                "issue-16",
                worktree_path.to_string_lossy().as_ref(),
                "devlop",
            ],
        );

        let database = setup_session_list_database();
        database
            .execute(
                "UPDATE projects SET repo_path = ?1 WHERE id = 1",
                params![repo_dir.to_string_lossy().to_string()],
            )
            .expect("update project repo");
        insert_issue_row(&database, 16, "backlog");
        insert_worktree_session_row(
            &database,
            30,
            16,
            worktree_path.to_string_lossy().as_ref(),
            "issue-16",
            WorktreeOwner::Redwhisk,
            true,
        );

        let service = test_agent_session_service(&database);
        let result = service
            .delete_issue_worktree(DeleteIssueWorktreeInput {
                project_id: 1,
                issue_id: 16,
            })
            .expect("delete");

        assert!(result.deleted);
        assert!(!worktree_path.exists());
        assert!(!branch_exists(&repo_dir, "issue-16"));
    }

    #[test]
    fn delete_issue_worktree_rejects_external_owner() {
        let temp_dir = tempdir().expect("temp dir");
        let external_path = temp_dir.path().join("external-worktree");
        fs::create_dir_all(&external_path).expect("create external dir");

        let database = setup_session_list_database();
        insert_issue_row(&database, 16, "backlog");
        insert_worktree_session_row(
            &database,
            30,
            16,
            external_path.to_string_lossy().as_ref(),
            "issue-16",
            WorktreeOwner::External,
            true,
        );

        let service = test_agent_session_service(&database);
        let error = service
            .delete_issue_worktree(DeleteIssueWorktreeInput {
                project_id: 1,
                issue_id: 16,
            })
            .expect_err("should reject external");

        assert_eq!(error.code, CommandErrorCode::IssueValidationFailed);
    }

    #[test]
    fn delete_issue_worktree_errors_when_no_worktree_session() {
        let database = setup_session_list_database();
        insert_issue_row(&database, 16, "backlog");

        let service = test_agent_session_service(&database);
        let error = service
            .delete_issue_worktree(DeleteIssueWorktreeInput {
                project_id: 1,
                issue_id: 16,
            })
            .expect_err("should error without session");

        assert_eq!(error.code, CommandErrorCode::IssueValidationFailed);
    }

    #[test]
    fn prepare_issue_session_launch_blocks_when_worktree_already_occupied() {
        let temp_dir = tempdir().expect("temp dir");
        let repo_dir = temp_dir.path().join("repo");
        let worktree_path = temp_dir.path().join("worktrees").join("issue-16");
        create_git_repo(&repo_dir);
        git(
            &repo_dir,
            &[
                "worktree",
                "add",
                "-b",
                "issue-16",
                worktree_path.to_string_lossy().as_ref(),
                "devlop",
            ],
        );

        let database = setup_session_list_database();
        database
            .execute(
                "UPDATE projects SET repo_path = ?1 WHERE id = 1",
                params![repo_dir.to_string_lossy().to_string()],
            )
            .expect("update project repo");
        insert_issue_row(&database, 16, "backlog");
        // 退回 Backlog 后旧 session 被软删，但 worktree 目录与分支仍残留。
        insert_worktree_session_row(
            &database,
            30,
            16,
            worktree_path.to_string_lossy().as_ref(),
            "issue-16",
            WorktreeOwner::Redwhisk,
            true,
        );

        let service = test_agent_session_service(&database);
        let result = service.prepare_issue_session_launch(
            temp_dir.path(),
            &StartAgentSessionInput {
                model: None,
                project_id: 1,
                issue_id: 16,
                agent_profile_id: 101,
                prompt_snapshot: "do something".to_string(),
                workflow_skill_name: None,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("devlop".to_string()),
                worktree_setup_command: None,
                ..Default::default()
            },
            None,
        );
        let error = match result {
            Err(error) => error,
            Ok(_) => panic!("expected occupied worktree error"),
        };

        assert_eq!(error.code, CommandErrorCode::IssueWorktreeOccupied);
    }

    #[test]
    fn reconcile_marks_unrecoverable_running_session_stopped() {
        // 回归基线：DB 中存在 running session，既不在 pty 也不在 agent_registry，
        // reconcile 应将其标记为 stopped（模拟 app 重启后的遗留 session 清理）。
        let connection = setup_session_list_database();
        insert_session_list_row(
            &connection,
            40,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            100,
            None,
        );
        let service = test_agent_session_service(&connection);
        let pty_sessions = crate::agent::pty_session_manager::PtySessionManager::new();
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();

        service
            .reconcile_unrecoverable_running_sessions(1, &pty_sessions, &registry)
            .expect("reconcile");

        let session = AgentSessionRepository::new(&connection)
            .find_by_id(40)
            .expect("query")
            .expect("session exists");
        assert_eq!(session.status, AgentSessionStatus::Stopped);
    }

    #[test]
    fn reconcile_skips_session_marked_starting() {
        // 核心回归：start/resume 路径在 DB 写入 running 之后、register 真实 handle 之前
        // 调用 mark_starting。并发触发的 reconcile 此时 contains 返回 true，应跳过，
        // 不把刚创建的session 误判为"重启遗留"而标记 stopped。
        let connection = setup_session_list_database();
        insert_session_list_row(
            &connection,
            41,
            None,
            None,
            None,
            AgentSessionStatus::Running,
            100,
            None,
        );
        let service = test_agent_session_service(&connection);
        let pty_sessions = crate::agent::pty_session_manager::PtySessionManager::new();
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        // 模拟 start 闭包内 DB commit 之后、handle 启动之前的窗口。
        registry.mark_starting(41);
        assert!(registry.contains(41));
        assert!(registry.get(41).is_none()); // 尚无真实 handle

        service
            .reconcile_unrecoverable_running_sessions(1, &pty_sessions, &registry)
            .expect("reconcile");

        let session = AgentSessionRepository::new(&connection)
            .find_by_id(41)
            .expect("query")
            .expect("session exists");
        assert_eq!(
            session.status,
            AgentSessionStatus::Running,
            "starting 标记的 session 不应被 reconcile 误杀"
        );
    }

    struct ControllableHandle {
        thread_id: Option<String>,
        send_error: Option<String>,
        shutdown_count: Arc<std::sync::Mutex<u32>>,
    }

    impl AgentSessionHandle for ControllableHandle {
        fn send_message(
            &self,
            _text: String,
            _attachments: Vec<AgentMessageAttachment>,
        ) -> Result<(), AgentSessionError> {
            if let Some(message) = &self.send_error {
                return Err(AgentSessionError::Protocol(message.clone()));
            }
            Ok(())
        }

        fn cancel_turn(&self) -> Result<(), AgentSessionError> {
            Ok(())
        }

        fn respond_permission(
            &self,
            _request_id: &str,
            _decision: AgentPermissionDecision,
        ) -> Result<(), AgentSessionError> {
            Ok(())
        }

        fn set_model(&self, _model_id: String) -> Result<(), AgentSessionError> {
            Ok(())
        }

        fn set_effort(&self, _effort: Option<String>) -> Result<(), AgentSessionError> {
            Ok(())
        }

        fn set_mode(&self, _mode_id: &str) -> Result<(), AgentSessionError> {
            Ok(())
        }

        fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
            Ok(Vec::new())
        }

        fn list_modes(&self) -> Vec<AgentMode> {
            Vec::new()
        }

        fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
            Ok(Vec::new())
        }

        fn shutdown(&self) {
            *self.shutdown_count.lock().expect("lock") += 1;
        }

        fn thread_id(&self) -> Option<String> {
            self.thread_id.clone()
        }
    }

    struct ScriptedProviderFactory {
        result: std::sync::Mutex<
            Option<Result<crate::agent::provider_factory::StartedSession, AgentSessionError>>,
        >,
    }

    impl crate::agent::provider_factory::AgentSessionProviderFactory for ScriptedProviderFactory {
        fn start(
            &self,
            _request: crate::agent::provider_factory::AgentSessionStartRequest,
        ) -> Result<crate::agent::provider_factory::StartedSession, AgentSessionError> {
            self.result
                .lock()
                .expect("lock")
                .take()
                .expect("factory result already consumed")
        }
    }

    /// 记录 provider 收到的启动请求，供 Seam 3（service 启动编排）断言模型透传。
    pub(super) struct RecordingProviderFactory {
        pub(super) captured:
            std::sync::Mutex<Option<crate::agent::provider_factory::AgentSessionStartRequest>>,
    }

    impl crate::agent::provider_factory::AgentSessionProviderFactory for RecordingProviderFactory {
        fn start(
            &self,
            request: crate::agent::provider_factory::AgentSessionStartRequest,
        ) -> Result<crate::agent::provider_factory::StartedSession, AgentSessionError> {
            *self.captured.lock().expect("lock") = Some(request);
            Ok(crate::agent::provider_factory::StartedSession {
                handle: std::sync::Arc::new(ControllableHandle {
                    thread_id: None,
                    send_error: None,
                    shutdown_count: std::sync::Arc::new(std::sync::Mutex::new(0)),
                }),
                thread_id: None,
                backfill: crate::agent::provider_factory::ThreadIdBackfill::WhenPresent,
            })
        }
    }

    fn insert_backlog_issue(connection: &Connection, issue_id: i64) {
        connection
            .execute(
                "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
                 VALUES (?1, 1, 1, '启动期模型', '', 'backlog', 1, 1, 0)",
                params![issue_id],
            )
            .expect("insert backlog issue");
    }

    fn structured_start_input(model: Option<&str>) -> StartAgentSessionInput {
        StartAgentSessionInput {
            project_id: 1,
            issue_id: 60,
            agent_profile_id: 101,
            prompt_snapshot: "do work".to_string(),
            workflow_skill_name: None,
            workspace_mode: None,
            target_branch: None,
            worktree_setup_command: None,
            model: model.map(str::to_string),
            ..Default::default()
        }
    }

    #[test]
    fn structured_issue_start_forwards_requested_model_to_provider() {
        let temp = tempfile::tempdir().expect("temp dir");
        let data_dir = temp.path().join("redwhisk-data");
        fs::create_dir_all(&data_dir).expect("data dir");
        let connection = setup_session_list_database();
        insert_backlog_issue(&connection, 60);
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let factory = RecordingProviderFactory {
            captured: std::sync::Mutex::new(None),
        };

        let result = service
            .start_structured_issue_agent_session(
                &data_dir,
                structured_start_input(Some("gpt-5.5")),
                issue_launch_context(),
                &registry,
                &broadcaster,
                &factory,
            )
            .expect("structured start");

        assert!(result.session_id > 0);
        let captured = factory
            .captured
            .lock()
            .expect("lock")
            .take()
            .expect("provider 应收到启动请求");
        assert_eq!(captured.model.as_deref(), Some("gpt-5.5"));
        assert!(registry.contains(result.session_id));

        // 下发给 provider 的启动参数要落进 `session_started` 审计，
        // 供排查续接 / 切形态重建时是否漏传。
        let payload = session_started_payload(&connection, result.session_id);
        assert_eq!(payload["agentType"], "codex");
        assert_eq!(payload["model"].as_str(), captured.model.as_deref());
        assert_eq!(payload["modeId"].as_str(), captured.mode_id.as_deref());
        assert_eq!(payload["dangerous"], captured.dangerous);
    }

    #[test]
    fn structured_issue_start_writes_requested_startup_model_onto_list_item() {
        let temp = tempfile::tempdir().expect("temp dir");
        let data_dir = temp.path().join("redwhisk-data");
        fs::create_dir_all(&data_dir).expect("data dir");
        let connection = setup_session_list_database();
        insert_backlog_issue(&connection, 60);
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let factory = RecordingProviderFactory {
            captured: std::sync::Mutex::new(None),
        };

        let result = service
            .start_structured_issue_agent_session(
                &data_dir,
                structured_start_input(Some("gpt-5.5")),
                issue_launch_context(),
                &registry,
                &broadcaster,
                &factory,
            )
            .expect("structured start");

        let listed = service.list_agent_sessions(1).expect("list sessions");
        assert_eq!(listed.sessions.len(), 1);
        assert_eq!(listed.sessions[0].session_id, result.session_id);
        assert_eq!(listed.sessions[0].startup_model.as_deref(), Some("gpt-5.5"));
        assert_eq!(
            listed.sessions[0].startup_model_display_name.as_deref(),
            Some("GPT-5.5")
        );
        let stored_snapshot: (Option<String>, Option<String>) = connection
            .query_row(
                "SELECT startup_model, startup_model_display_name FROM agent_sessions WHERE id = ?1",
                rusqlite::params![result.session_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read stored snapshot");
        assert_eq!(
            stored_snapshot,
            (Some("gpt-5.5".to_string()), Some("GPT-5.5".to_string()))
        );

        let listed_again = test_agent_session_service(&connection)
            .list_agent_sessions(1)
            .expect("list after restart");
        assert_eq!(
            listed_again.sessions[0].startup_model.as_deref(),
            Some("gpt-5.5")
        );
        assert_eq!(
            listed_again.sessions[0]
                .startup_model_display_name
                .as_deref(),
            Some("GPT-5.5")
        );
    }

    #[test]
    fn structured_issue_start_without_requested_model_lists_catalog_default() {
        let temp = tempfile::tempdir().expect("temp dir");
        let data_dir = temp.path().join("redwhisk-data");
        fs::create_dir_all(&data_dir).expect("data dir");
        let codex_dir = temp.path().join(".codex");
        fs::create_dir_all(&codex_dir).expect("codex dir");
        fs::write(codex_dir.join("config.toml"), "model = \"gpt-5.2\"\n").expect("write config");
        let connection = setup_session_list_database();
        insert_backlog_issue(&connection, 60);
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let factory = RecordingProviderFactory {
            captured: std::sync::Mutex::new(None),
        };

        service
            .start_structured_issue_agent_session(
                &data_dir,
                structured_start_input(None),
                issue_launch_context(),
                &registry,
                &broadcaster,
                &factory,
            )
            .expect("structured start");

        let listed = service.list_agent_sessions(1).expect("list sessions");
        assert_eq!(listed.sessions[0].startup_model.as_deref(), Some("gpt-5.2"));
        assert_eq!(
            fs::read_to_string(codex_dir.join("config.toml")).expect("read config"),
            "model = \"gpt-5.2\"\n",
            "运行参数模型不得写回 Agent 全局配置"
        );
    }

    #[test]
    fn structured_issue_start_stores_grok_wire_model_not_alias() {
        let temp = tempfile::tempdir().expect("temp dir");
        let data_dir = temp.path().join("redwhisk-data");
        fs::create_dir_all(&data_dir).expect("data dir");
        let grok_dir = temp.path().join(".grok");
        fs::create_dir_all(&grok_dir).expect("grok dir");
        fs::write(
            grok_dir.join("config.toml"),
            "[model.my-model]\nmodel = \"grok-4.7\"\n\n[models]\ndefault = \"my-model\"\n",
        )
        .expect("write grok config");
        let connection = setup_session_list_database();
        insert_backlog_issue(&connection, 60);
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let factory = RecordingProviderFactory {
            captured: std::sync::Mutex::new(None),
        };
        let mut launch = issue_launch_context();
        launch.profile = test_agent_profile(AgentType::Grok, "grok");

        service
            .start_structured_issue_agent_session(
                &data_dir,
                structured_start_input(Some("my-model")),
                launch,
                &registry,
                &broadcaster,
                &factory,
            )
            .expect("structured start");

        let listed = service.list_agent_sessions(1).expect("list sessions");
        assert_eq!(
            listed.sessions[0].startup_model.as_deref(),
            Some("grok-4.7")
        );
        let captured = factory
            .captured
            .lock()
            .expect("lock")
            .take()
            .expect("provider 应收到启动请求");
        assert_eq!(captured.model.as_deref(), Some("my-model"));
    }

    #[test]
    fn structured_issue_start_without_model_or_catalog_default_lists_empty_startup_model() {
        let temp = tempfile::tempdir().expect("temp dir");
        let data_dir = temp.path().join("redwhisk-data");
        fs::create_dir_all(&data_dir).expect("data dir");
        let connection = setup_session_list_database();
        insert_backlog_issue(&connection, 60);
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let factory = RecordingProviderFactory {
            captured: std::sync::Mutex::new(None),
        };
        let mut launch = issue_launch_context();
        launch.profile = test_agent_profile(AgentType::OpenCode, "opencode");

        service
            .start_structured_issue_agent_session(
                &data_dir,
                structured_start_input(None),
                launch,
                &registry,
                &broadcaster,
                &factory,
            )
            .expect("structured start");

        let listed = service.list_agent_sessions(1).expect("list sessions");
        assert_eq!(listed.sessions[0].startup_model, None);
    }

    #[test]
    fn structured_issue_start_without_model_reads_local_config_and_does_not_write_back() {
        let temp = tempfile::tempdir().expect("temp dir");
        let data_dir = temp.path().join("redwhisk-data");
        fs::create_dir_all(&data_dir).expect("data dir");
        let codex_dir = temp.path().join(".codex");
        fs::create_dir_all(&codex_dir).expect("codex dir");
        let config_path = codex_dir.join("config.toml");
        let original_config = "model = \"gpt-5.2\"\n";
        fs::write(&config_path, original_config).expect("write config");
        let connection = setup_session_list_database();
        insert_backlog_issue(&connection, 60);
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let factory = RecordingProviderFactory {
            captured: std::sync::Mutex::new(None),
        };

        service
            .start_structured_issue_agent_session(
                &data_dir,
                structured_start_input(None),
                issue_launch_context(),
                &registry,
                &broadcaster,
                &factory,
            )
            .expect("structured start");

        let captured = factory
            .captured
            .lock()
            .expect("lock")
            .take()
            .expect("provider 应收到启动请求");
        assert_eq!(captured.model.as_deref(), Some("gpt-5.2"));
        assert_eq!(
            fs::read_to_string(&config_path).expect("read config"),
            original_config,
            "启动期模型选择不得写回 Agent 全局配置"
        );
    }

    #[test]
    fn profile_models_query_rejects_missing_profile() {
        let connection = setup_session_list_database();
        let service = test_agent_session_service(&connection);

        let error = service
            .find_profile_for_models_query(Some(1), 999)
            .expect_err("profile 不存在应返回命令错误");

        assert_eq!(error.code, CommandErrorCode::AgentProfileValidationFailed);
        assert_eq!(error.reason.as_deref(), Some("profileNotFound"));
    }

    #[test]
    fn profile_models_query_rejects_deleted_profile() {
        let connection = setup_session_list_database();
        connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
                 VALUES (202, 'Deleted', 'codex', 'codex', 'project', 1, 'auto', 0, '', '', 1)",
                [],
            )
            .expect("insert deleted profile");
        let service = test_agent_session_service(&connection);

        let error = service
            .find_profile_for_models_query(Some(1), 202)
            .expect_err("已删除 profile 应返回命令错误");

        assert_eq!(error.code, CommandErrorCode::AgentProfileValidationFailed);
        assert_eq!(error.reason.as_deref(), Some("profileDeleted"));
    }

    #[test]
    fn profile_models_query_rejects_profile_outside_project() {
        let connection = setup_session_list_database();
        connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
                 VALUES (203, 'Other Project', 'codex', 'codex', 'project', 2, 'auto', 0, '', '', 0)",
                [],
            )
            .expect("insert other-project profile");
        let service = test_agent_session_service(&connection);

        let error = service
            .find_profile_for_models_query(Some(1), 203)
            .expect_err("其他项目 profile 应返回命令错误");

        assert_eq!(error.code, CommandErrorCode::AgentSessionValidationFailed);
        assert_eq!(error.reason.as_deref(), Some("profileNotInProject"));
    }

    #[test]
    fn profile_models_query_allows_global_and_rejects_project_when_project_id_is_none() {
        let connection = setup_session_list_database();
        connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
                 VALUES (206, 'Global Codex', 'codex', 'codex', 'global', NULL, 'auto', 0, '', '', 0)",
                [],
            )
            .expect("insert global profile");
        let service = test_agent_session_service(&connection);

        let global = service
            .find_profile_for_models_query(None, 206)
            .expect("project_id=None should allow global profile");
        assert_eq!(global.id, 206);

        let scope_err = service
            .find_profile_for_models_query(None, 101)
            .expect_err("project_id=None must reject project-scoped profile");
        assert_eq!(
            scope_err.code,
            CommandErrorCode::AgentSessionValidationFailed
        );
        assert_eq!(scope_err.reason.as_deref(), Some("profileScopeMismatch"));
    }

    #[test]
    fn list_agent_profile_models_supports_null_project_for_global_and_rejects_invalid_scope() {
        let temp = tempfile::tempdir().expect("temp dir");
        let connection = setup_session_list_database();
        connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
                 VALUES (207, 'Global Grok', 'grok', 'grok', 'global', NULL, 'auto', 0, '', '', 0)",
                [],
            )
            .expect("insert global grok");

        let ok_result = super::super::commands::list_agent_profile_models_with_home(
            &connection,
            crate::types::agent_session::ListAgentProfileModelsInput {
                project_id: None,
                agent_profile_id: 207,
                force_refresh: false,
            },
            |_| Ok(temp.path().to_path_buf()),
        )
        .expect("list_agent_profile_models should succeed for global profile without projectId");
        assert_eq!(ok_result.capabilities.model_type_label, "Grok");

        let err = super::super::commands::list_agent_profile_models_with_home(
            &connection,
            crate::types::agent_session::ListAgentProfileModelsInput {
                project_id: None,
                agent_profile_id: 101,
                force_refresh: false,
            },
            |_| Ok(temp.path().to_path_buf()),
        )
        .expect_err(
            "list_agent_profile_models must fail for project-scoped profile without projectId",
        );
        assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
        assert_eq!(err.reason.as_deref(), Some("profileScopeMismatch"));
    }

    #[test]
    fn profile_models_query_resolves_codex_catalog_candidates() {
        let temp = tempfile::tempdir().expect("temp dir");
        let codex_dir = temp.path().join(".codex");
        fs::create_dir_all(&codex_dir).expect("codex dir");
        fs::write(
            codex_dir.join("models.json"),
            r#"{"models":[
              {"slug":"deepseek-flash","display_name":"DeepSeek-Flash","visibility":"list","priority":2},
              {"slug":"qwen3.8-max-aliyun","display_name":"Qwen3.8-Max","visibility":"list","priority":5},
              {"slug":"codex-auto-review","visibility":"hide","priority":1}
            ]}"#,
        )
        .expect("write catalog");
        fs::write(
            codex_dir.join("config.toml"),
            format!(
                "model_catalog_json = \"{}\"\n",
                codex_dir.join("models.json").display()
            ),
        )
        .expect("write config");
        let connection = setup_session_list_database();
        let service = test_agent_session_service(&connection);

        let profile = service
            .find_profile_for_models_query(Some(1), 101)
            .expect("profile");
        let models = crate::agent::descriptor_for(&profile.agent_type)
            .list_models(temp.path(), &profile.command);
        let ids: Vec<&str> = models.iter().map(|model| model.model_id.as_str()).collect();
        assert_eq!(ids, vec!["deepseek-flash", "qwen3.8-max-aliyun"]);
    }

    #[test]
    fn profile_models_query_resolves_grok_aliases() {
        let temp = tempfile::tempdir().expect("temp dir");
        let grok_dir = temp.path().join(".grok");
        fs::create_dir_all(&grok_dir).expect("grok dir");
        fs::write(
            grok_dir.join("config.toml"),
            "[model.grok-4]\n[model.grok-4-fast]\n[models]\ndefault = \"grok-4\"\n",
        )
        .expect("write config");
        let connection = setup_session_list_database();
        connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
                 VALUES (204, 'Grok', 'grok', 'grok', 'global', NULL, 'auto', 0, '', '', 0)",
                [],
            )
            .expect("insert grok profile");
        let service = test_agent_session_service(&connection);

        let profile = service
            .find_profile_for_models_query(Some(1), 204)
            .expect("profile");
        let models = crate::agent::descriptor_for(&profile.agent_type)
            .list_models(temp.path(), &profile.command);
        let ids: Vec<&str> = models.iter().map(|model| model.model_id.as_str()).collect();
        assert_eq!(ids, vec!["grok-4", "grok-4-fast"]);
        assert_eq!(models[0].is_default, Some(true));
    }

    #[test]
    fn profile_models_query_marks_claude_third_party_read_only() {
        let temp = tempfile::tempdir().expect("temp dir");
        let claude_dir = temp.path().join(".claude");
        fs::create_dir_all(&claude_dir).expect("claude dir");
        fs::write(
            claude_dir.join("settings.json"),
            r#"{"model":"gateway-model","env":{"ANTHROPIC_BASE_URL":"https://gateway.example.test"}}"#,
        )
        .expect("write settings");
        let connection = setup_session_list_database();
        connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
                 VALUES (205, 'Claude Gateway', 'claude', 'claude', 'global', NULL, 'auto', 0, '', '', 0)",
                [],
            )
            .expect("insert claude profile");
        let service = test_agent_session_service(&connection);

        let profile = service
            .find_profile_for_models_query(Some(1), 205)
            .expect("profile");
        let descriptor = crate::agent::descriptor_for(&profile.agent_type);
        let models = descriptor.list_models(temp.path(), &profile.command);
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].model_id, "gateway-model");
        assert!(descriptor.is_model_list_read_only(temp.path()));
    }

    fn issue_launch_context() -> super::SessionLaunchContext {
        super::SessionLaunchContext {
            profile: test_agent_profile(AgentType::Codex, "codex"),
            working_dir: std::env::temp_dir().to_string_lossy().to_string(),
            log_path: "/tmp/redwhisk-test.log".to_string(),
            command_snapshot: "codex".to_string(),
            started_at: current_millis(),
            workspace_mode: WorkspaceMode::CurrentBranch,
            target_branch: None,
            workspace_branch: None,
            workspace_path: None,
            origin_branch: None,
            worktree_owner: WorktreeOwner::External,
            worktree_root_path: None,
            worktree_setup_command: None,
            reused_existing_worktree: false,
        }
    }

    fn seed_running_issue_session(connection: &Connection, issue_id: i64, session_id: i64) {
        insert_session_list_row(
            connection,
            session_id,
            Some(issue_id),
            Some("running issue"),
            Some("running"),
            AgentSessionStatus::Running,
            100,
            None,
        );
    }

    fn base_start_request(
        broadcaster: &crate::agent::agent_event_broadcaster::AgentEventBroadcaster,
        session_id: i64,
    ) -> crate::agent::provider_factory::AgentSessionStartRequest {
        crate::agent::provider_factory::AgentSessionStartRequest {
            agent_type: AgentType::Codex,
            project_id: 1,
            session_id,
            binary: "codex".to_string(),
            cwd: std::env::temp_dir().to_string_lossy().to_string(),
            mode_id: Some("full-access".to_string()),
            dangerous: false,
            model: None,
            effort: None,
            resume_thread_id: None,
            broadcaster: broadcaster.clone(),
            config_home: None,
            spawn_overrides: crate::agent::ProviderSpawnOverrides::default(),
        }
    }

    #[test]
    fn finish_issue_provider_start_rolls_back_when_factory_fails() {
        let connection = setup_session_list_database();
        seed_running_issue_session(&connection, 50, 500);
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let factory = ScriptedProviderFactory {
            result: std::sync::Mutex::new(Some(Err(AgentSessionError::NotRunning(
                "spawn failed".into(),
            )))),
        };
        let error = service
            .finish_structured_issue_provider_start(
                &factory,
                base_start_request(&broadcaster, 500),
                &registry,
                &broadcaster,
                "do work",
                1,
                50,
                500,
                crate::types::issue::IssueStatus::Backlog,
                None,
            )
            .expect_err("factory failure should surface");
        assert_eq!(error.code, CommandErrorCode::AgentSessionNotRunning);
        assert!(!registry.contains(500));
        // soft delete 后 find_by_id 过滤 del；以 issue 回到 backlog 为准。
        assert!(AgentSessionRepository::new(&connection)
            .find_by_id(500)
            .expect("query")
            .is_none());
        let issue = IssueRepository::new(&connection)
            .find_by_id(50)
            .expect("issue query")
            .expect("issue");
        assert_eq!(format!("{:?}", issue.status).to_lowercase(), "backlog");
    }

    #[test]
    fn finish_issue_provider_start_rolls_back_when_required_thread_id_missing() {
        let connection = setup_session_list_database();
        seed_running_issue_session(&connection, 51, 501);
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let shutdown_count = Arc::new(std::sync::Mutex::new(0));
        let factory = ScriptedProviderFactory {
            result: std::sync::Mutex::new(Some(Ok(
                crate::agent::provider_factory::StartedSession {
                    handle: Arc::new(ControllableHandle {
                        thread_id: None,
                        send_error: None,
                        shutdown_count: Arc::clone(&shutdown_count),
                    }),
                    thread_id: None,
                    backfill: crate::agent::provider_factory::ThreadIdBackfill::Required,
                },
            ))),
        };
        let error = service
            .finish_structured_issue_provider_start(
                &factory,
                base_start_request(&broadcaster, 501),
                &registry,
                &broadcaster,
                "do work",
                1,
                51,
                501,
                crate::types::issue::IssueStatus::Backlog,
                None,
            )
            .expect_err("missing thread id should fail");
        assert_eq!(error.code, CommandErrorCode::AgentSessionStreamFailed);
        assert!(!registry.contains(501));
        assert_eq!(*shutdown_count.lock().expect("lock"), 1);
        let issue = IssueRepository::new(&connection)
            .find_by_id(51)
            .expect("issue query")
            .expect("issue");
        assert_eq!(format!("{:?}", issue.status).to_lowercase(), "backlog");
    }

    #[test]
    fn finish_issue_provider_start_rolls_back_when_initial_send_fails() {
        let connection = setup_session_list_database();
        seed_running_issue_session(&connection, 52, 502);
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let shutdown_count = Arc::new(std::sync::Mutex::new(0));
        let factory = ScriptedProviderFactory {
            result: std::sync::Mutex::new(Some(Ok(
                crate::agent::provider_factory::StartedSession {
                    handle: Arc::new(ControllableHandle {
                        thread_id: Some("thread-1".into()),
                        send_error: Some("send failed".into()),
                        shutdown_count: Arc::clone(&shutdown_count),
                    }),
                    thread_id: Some("thread-1".into()),
                    backfill: crate::agent::provider_factory::ThreadIdBackfill::Required,
                },
            ))),
        };
        let error = service
            .finish_structured_issue_provider_start(
                &factory,
                base_start_request(&broadcaster, 502),
                &registry,
                &broadcaster,
                "do work",
                1,
                52,
                502,
                crate::types::issue::IssueStatus::Backlog,
                None,
            )
            .expect_err("send failure should fail");
        assert_eq!(error.code, CommandErrorCode::AgentSessionStreamFailed);
        assert!(!registry.contains(502));
        assert_eq!(*shutdown_count.lock().expect("lock"), 1);
        let issue = IssueRepository::new(&connection)
            .find_by_id(52)
            .expect("issue query")
            .expect("issue");
        assert_eq!(format!("{:?}", issue.status).to_lowercase(), "backlog");
    }

    #[test]
    fn finish_issue_provider_start_registers_handle_on_success() {
        let connection = setup_session_list_database();
        seed_running_issue_session(&connection, 53, 503);
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let factory = ScriptedProviderFactory {
            result: std::sync::Mutex::new(Some(Ok(
                crate::agent::provider_factory::StartedSession {
                    handle: Arc::new(ControllableHandle {
                        thread_id: Some("thread-ok".into()),
                        send_error: None,
                        shutdown_count: Arc::new(std::sync::Mutex::new(0)),
                    }),
                    thread_id: Some("thread-ok".into()),
                    backfill: crate::agent::provider_factory::ThreadIdBackfill::Required,
                },
            ))),
        };
        service
            .finish_structured_issue_provider_start(
                &factory,
                base_start_request(&broadcaster, 503),
                &registry,
                &broadcaster,
                "do work",
                1,
                53,
                503,
                crate::types::issue::IssueStatus::Backlog,
                None,
            )
            .expect("success");
        assert!(registry.get(503).is_some());
        let session = AgentSessionRepository::new(&connection)
            .find_by_id(503)
            .expect("query")
            .expect("session");
        assert_eq!(session.provider_session_id.as_deref(), Some("thread-ok"));
        assert_eq!(session.status, AgentSessionStatus::Running);
        let issue = IssueRepository::new(&connection)
            .find_by_id(53)
            .expect("issue query")
            .expect("issue");
        assert_eq!(format!("{:?}", issue.status).to_lowercase(), "running");
    }

    #[test]
    fn resume_agent_session_allows_standalone_session() {
        let connection = setup_session_list_database();
        insert_session_list_row(
            &connection,
            701,
            None,
            None,
            None,
            AgentSessionStatus::Stopped,
            100,
            Some(200),
        );
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let pty = crate::agent::pty_session_manager::PtySessionManager::new();
        let missing_id_err = service
            .resume_agent_session(
                std::env::temp_dir().as_path(),
                crate::types::agent_session::ResumeAgentSessionInput {
                    project_id: 1,
                    session_id: 701,
                    reopen_completed: true,
                    workspace_branch: None,
                },
                &registry,
                &broadcaster,
                &pty,
            )
            .expect_err("missing provider session id should fail cleanly");
        assert_eq!(
            missing_id_err.reason.as_deref(),
            Some("missingResumeSessionId")
        );

        registry.register(
            1,
            701,
            Arc::new(ControllableHandle {
                thread_id: Some("thread-standalone-live".into()),
                send_error: None,
                shutdown_count: Arc::new(std::sync::Mutex::new(0)),
            }),
        );
        let result = service
            .resume_agent_session(
                std::env::temp_dir().as_path(),
                crate::types::agent_session::ResumeAgentSessionInput {
                    project_id: 1,
                    session_id: 701,
                    reopen_completed: true,
                    workspace_branch: None,
                },
                &registry,
                &broadcaster,
                &pty,
            )
            .expect("standalone session should resume");
        assert_eq!(result.session_id, 701);
        assert_eq!(result.thread_id, "thread-standalone-live");
    }

    #[test]
    fn resume_agent_session_rejects_backlog_issue() {
        let connection = setup_session_list_database();
        insert_session_list_row(
            &connection,
            702,
            Some(72),
            Some("backlog issue"),
            Some("backlog"),
            AgentSessionStatus::Stopped,
            100,
            Some(200),
        );
        connection
            .execute(
                "UPDATE agent_sessions SET provider_session_id = 'thread-backlog' WHERE id = 702",
                [],
            )
            .expect("set provider session id");
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let pty = crate::agent::pty_session_manager::PtySessionManager::new();
        let error = service
            .resume_agent_session(
                std::env::temp_dir().as_path(),
                crate::types::agent_session::ResumeAgentSessionInput {
                    project_id: 1,
                    session_id: 702,
                    reopen_completed: false,
                    workspace_branch: None,
                },
                &registry,
                &broadcaster,
                &pty,
            )
            .expect_err("backlog issue must reject resume");
        assert_eq!(error.code, CommandErrorCode::AgentSessionValidationFailed);
        assert_eq!(
            error.reason.as_deref(),
            Some("backlogIssueSessionCannotRun")
        );
    }

    #[test]
    fn resume_agent_session_rejects_completed_issue() {
        let connection = setup_session_list_database();
        insert_session_list_row(
            &connection,
            703,
            Some(73),
            Some("completed issue"),
            Some("completed"),
            AgentSessionStatus::Stopped,
            100,
            Some(200),
        );
        connection
            .execute(
                "UPDATE agent_sessions SET provider_session_id = 'thread-completed' WHERE id = 703",
                [],
            )
            .expect("set provider session id");
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let pty = crate::agent::pty_session_manager::PtySessionManager::new();
        let error = service
            .resume_agent_session(
                std::env::temp_dir().as_path(),
                crate::types::agent_session::ResumeAgentSessionInput {
                    project_id: 1,
                    session_id: 703,
                    reopen_completed: false,
                    workspace_branch: None,
                },
                &registry,
                &broadcaster,
                &pty,
            )
            .expect_err("completed issue must reject resume");
        assert_eq!(error.code, CommandErrorCode::AgentSessionValidationFailed);
        assert_eq!(
            error.reason.as_deref(),
            Some("completedIssueSessionCannotRun")
        );
    }

    #[test]
    fn provider_session_id_migration_preserves_existing_values() {
        use crate::db::migrations::MigrationRunner;
        let connection = Connection::open_in_memory().expect("open database");
        MigrationRunner::runner_skipping(&["0050_agent_sessions_provider_session_id"])
            .run(&connection)
            .expect("run migrations up to 0049");
        connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'RedWhisk', '/tmp/repo', 1, 1)",
                [],
            )
            .expect("insert project");
        connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
                 VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)",
                [],
            )
            .expect("insert profile");
        connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, agent_profile_id, codex_session_id, status, attention,
                   working_dir, command_snapshot, prompt_snapshot, log_path,
                   last_active_at, started_at, del
                 ) VALUES (
                   801, 1, 1, 101, 'thread-migrated', 'stopped', 'none',
                   '/tmp/repo', 'codex', '', '/tmp/s.log',
                   1, 1, 0
                 )",
                [],
            )
            .expect("insert session with legacy column");
        MigrationRunner::default()
            .run(&connection)
            .expect("apply provider_session_id migration");
        let value: String = connection
            .query_row(
                "SELECT provider_session_id FROM agent_sessions WHERE id = 801",
                [],
                |row| row.get(0),
            )
            .expect("read migrated value");
        assert_eq!(value, "thread-migrated");
        let has_old: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('agent_sessions') WHERE name = 'codex_session_id'",
                [],
                |row| row.get(0),
            )
            .expect("check old column");
        assert_eq!(has_old, 0);
        let session = AgentSessionRepository::new(&connection)
            .find_by_id(801)
            .expect("query")
            .expect("session");
        assert_eq!(
            session.provider_session_id.as_deref(),
            Some("thread-migrated")
        );
    }

    #[test]
    fn resume_agent_session_short_circuits_live_handle_without_provider_session_id() {
        let connection = setup_session_list_database();
        insert_session_list_row(
            &connection,
            602,
            Some(62),
            Some("live resume issue"),
            Some("running"),
            AgentSessionStatus::Running,
            100,
            None,
        );
        // 故意不写 provider_session_id：live handle 仍应 short-circuit 成功。
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let pty = crate::agent::pty_session_manager::PtySessionManager::new();
        registry.register(
            1,
            602,
            Arc::new(ControllableHandle {
                thread_id: Some("thread-live".into()),
                send_error: None,
                shutdown_count: Arc::new(std::sync::Mutex::new(0)),
            }),
        );
        let result = service
            .resume_agent_session(
                std::env::temp_dir().as_path(),
                crate::types::agent_session::ResumeAgentSessionInput {
                    project_id: 1,
                    session_id: 602,
                    reopen_completed: false,
                    workspace_branch: None,
                },
                &registry,
                &broadcaster,
                &pty,
            )
            .expect("live handle should short-circuit without provider_session_id");
        assert_eq!(result.session_id, 602);
        assert_eq!(result.thread_id, "thread-live");
    }

    #[test]
    fn resume_agent_session_short_circuits_when_already_registered() {
        let connection = setup_session_list_database();
        insert_session_list_row(
            &connection,
            601,
            Some(61),
            Some("registered resume issue"),
            Some("review"),
            AgentSessionStatus::Stopped,
            100,
            Some(200),
        );
        // 写入可续接 thread id
        connection
            .execute(
                "UPDATE agent_sessions SET provider_session_id = 'thread-resume', status = 'stopped' WHERE id = 601",
                [],
            )
            .expect("set thread id");
        let service = test_agent_session_service(&connection);
        let registry = crate::agent::session_registry::AgentSessionRegistry::new();
        let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
        let pty = crate::agent::pty_session_manager::PtySessionManager::new();
        registry.register(
            1,
            601,
            Arc::new(ControllableHandle {
                thread_id: Some("thread-active".into()),
                send_error: None,
                shutdown_count: Arc::new(std::sync::Mutex::new(0)),
            }),
        );
        let result = service
            .resume_agent_session(
                std::env::temp_dir().as_path(),
                crate::types::agent_session::ResumeAgentSessionInput {
                    project_id: 1,
                    session_id: 601,
                    reopen_completed: false,
                    workspace_branch: None,
                },
                &registry,
                &broadcaster,
                &pty,
            )
            .expect("resume short circuit");
        assert_eq!(result.session_id, 601);
        assert_eq!(result.thread_id, "thread-active");
    }

    fn branch_exists(repo_dir: &Path, branch: &str) -> bool {
        let output = Command::new("git")
            .args([
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/heads/{branch}"),
            ])
            .current_dir(repo_dir)
            .output()
            .expect("verify branch");
        output.status.success()
    }
}
