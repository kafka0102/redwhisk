//! Issue 未完成时切换 Session 展示形式快照（ADR-0053）。
//!
//! 终止当前进程，改这一条 Session 的快照，再用同一个 Provider 会话标识按新形式拉起。
//! 不改 Agent profile 的默认展示形式，也不自动发送「继续」。

use std::path::Path;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::descriptor_for;
use crate::agent::provider_factory::AgentSessionProviderFactory;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::types::agent_session::{
    AgentSessionRecord, SwitchAgentSessionDisplayModeInput, SwitchAgentSessionDisplayModeResult,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{IssueRecord, IssueStatus};

use super::display_mode_switch_backfill::{completed_turns, write_backfill_jsonl};
use super::display_mode_switch_relaunch::{relaunch_structured, relaunch_tui};
use super::lifecycle::{parse_session_display_mode, SessionDisplayMode};
use super::log_path::{
    build_issue_runtime_structured_log_path, build_log_path,
    build_standalone_runtime_structured_log_path,
};
use super::service::{agent_session_database_error, current_epoch_millis, AgentSessionService};
use super::storage_cleanup::cleanup_replaced_runtime_log;

/// 本机会话记录根。测试传入临时目录；缺省时 Codex 用 `CODEX_HOME`，其余用用户 home。
#[derive(Clone, Copy, Default)]
pub struct NativeSessionHomes<'a> {
    pub codex_home: Option<&'a Path>,
    pub user_home: Option<&'a Path>,
}

impl<'connection> AgentSessionService<'connection> {
    pub fn switch_agent_session_display_mode(
        &self,
        data_dir: &Path,
        input: SwitchAgentSessionDisplayModeInput,
        agent_registry: &AgentSessionRegistry,
        broadcaster: &AgentEventBroadcaster,
        pty_sessions: &PtySessionManager,
        factory: &dyn AgentSessionProviderFactory,
        homes: NativeSessionHomes<'_>,
    ) -> Result<SwitchAgentSessionDisplayModeResult, CommandError> {
        let session = self.find_project_session(input.project_id, input.session_id)?;
        let issue = self.validate_switchable_issue(data_dir, &session)?;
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
        let agent_type = profile.agent_type.clone();
        let current = parse_session_display_mode(&session.display_mode)?;
        let target = opposite_display_mode(current);
        let descriptor = descriptor_for(&agent_type);
        descriptor
            .accepted_display_mode(target.as_db_str())
            .map_err(|_| display_mode_switch_rejected(session.id, "displayModeNotSwitchable"))?;
        let provider_session_id = super::service::backfill_missing_tui_provider_session_id(
            self,
            data_dir,
            &session,
            &agent_type,
        )
        .ok_or_else(|| display_mode_switch_rejected(session.id, "missingResumeSessionId"))?;

        let log_path = if target == SessionDisplayMode::Json {
            let path = match issue.as_ref() {
                Some(issue) => build_issue_runtime_structured_log_path(
                    data_dir,
                    session.project_id,
                    issue.number,
                    session.number,
                )?,
                None => build_standalone_runtime_structured_log_path(
                    data_dir,
                    session.project_id,
                    session.number,
                )?,
            };
            write_backfill_jsonl(
                &path,
                &completed_turns(&session, &agent_type, homes, &provider_session_id),
                session.project_id,
                session.id,
            )?;
            path
        } else {
            build_tui_switch_log_path(data_dir, issue.as_ref(), &session)?
        };

        // 先停进程再改快照。TUI 退出回调会按当时的 display_mode 收尾；
        // 若先改成 json，杀进程失败时界面仍停在终端，却去读这份 JSONL。
        let pre_relaunch = (|| -> Result<(), CommandError> {
            release_live_session(agent_registry, pty_sessions, session.id)
                .map_err(|error| display_mode_switch_rejected(session.id, error))?;
            self.persist_display_mode_snapshot(&session, target, &log_path)
        })();
        if let Err(error) = pre_relaunch {
            cleanup_replaced_runtime_log(data_dir, &log_path, &session.log_path);
            return Err(error);
        }

        let mut relaunched = session.clone();
        relaunched.display_mode = target.as_db_str().to_string();
        relaunched.log_path = log_path.clone();

        let relaunch = match target {
            SessionDisplayMode::Json => relaunch_structured(
                self,
                data_dir,
                &relaunched,
                &profile,
                &provider_session_id,
                agent_registry,
                broadcaster,
                factory,
            ),
            SessionDisplayMode::Tui => relaunch_tui(
                self,
                data_dir,
                &relaunched,
                &agent_type,
                &provider_session_id,
                agent_registry,
                pty_sessions,
            ),
        };
        if let Err(error) = relaunch {
            // 拉起失败时界面仍按旧展示形式渲染。快照留在目标侧会让终端去读 JSONL。
            let _ = self.persist_display_mode_snapshot(&session, current, &session.log_path);
            cleanup_replaced_runtime_log(data_dir, &log_path, &session.log_path);
            return Err(error);
        }

        cleanup_replaced_runtime_log(data_dir, &session.log_path, &log_path);

        Ok(SwitchAgentSessionDisplayModeResult {
            session_id: session.id,
            display_mode: target.as_db_str().to_string(),
            provider_session_id,
        })
    }

    fn validate_switchable_issue(
        &self,
        data_dir: &Path,
        session: &AgentSessionRecord,
    ) -> Result<Option<IssueRecord>, CommandError> {
        let Some(issue_id) = session.issue_id else {
            if super::log_path::is_completed_standalone_session(
                data_dir,
                session.status.clone(),
                session.issue_id,
                &session.log_path,
            ) {
                return Err(display_mode_switch_rejected(
                    session.id,
                    "standaloneSessionNotSwitchable",
                ));
            }
            return Ok(None);
        };
        let issue = self
            .issue_repository
            .find_by_id(issue_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::IssueNotFound, "Issue does not exist.")
                    .with_reason("issueNotFound")
                    .with_detail(ErrorDetail::new("Issue").with_value("issueId", issue_id))
            })?;
        match issue.status {
            IssueStatus::Running | IssueStatus::Review | IssueStatus::Blocked => Ok(Some(issue)),
            IssueStatus::Planning
            | IssueStatus::Backlog
            | IssueStatus::Completed
            | IssueStatus::Cancelled => Err(display_mode_switch_rejected(
                session.id,
                "issueNotSwitchable",
            )),
        }
    }

    fn persist_display_mode_snapshot(
        &self,
        session: &AgentSessionRecord,
        target: SessionDisplayMode,
        log_path: &str,
    ) -> Result<(), CommandError> {
        let transaction =
            crate::db::transaction::begin_immediate_transaction(self.issue_repository.connection())
                .map_err(agent_session_database_error)?;
        let changed = transaction
            .execute(
                "UPDATE agent_sessions
                 SET display_mode = ?1, log_path = ?2
                 WHERE id = ?3 AND del = 0",
                rusqlite::params![target.as_db_str(), log_path, session.id],
            )
            .map_err(agent_session_database_error)?;
        if changed == 0 {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "Failed to update the session display mode.",
            )
            .with_reason("displayModeUpdateFailed")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id)));
        }
        transaction.commit().map_err(agent_session_database_error)?;
        Ok(())
    }
}

fn tui_switch_log_name(issue: Option<&IssueRecord>, session: &AgentSessionRecord) -> String {
    match issue {
        Some(issue) => format!("issue-{}-session-{}-switch", issue.number, session.number),
        None => format!("standalone-session-{}-switch", session.number),
    }
}

fn build_tui_switch_log_path(
    data_dir: &Path,
    issue: Option<&IssueRecord>,
    session: &AgentSessionRecord,
) -> Result<String, CommandError> {
    build_tui_switch_log_path_from_epoch(data_dir, issue, session, current_epoch_millis()?)
}

fn build_tui_switch_log_path_from_epoch(
    data_dir: &Path,
    issue: Option<&IssueRecord>,
    session: &AgentSessionRecord,
    start_epoch_ms: i64,
) -> Result<String, CommandError> {
    let base_name = tui_switch_log_name(issue, session);
    let mut attempt = 0_i64;
    loop {
        let name = if attempt == 0 {
            base_name.clone()
        } else {
            format!("{base_name}-{attempt}")
        };
        let candidate = build_log_path(
            data_dir,
            session.project_id,
            &name,
            session.agent_profile_id,
            start_epoch_ms.saturating_add(attempt),
        )?;
        if candidate != session.log_path && !Path::new(&candidate).exists() {
            return Ok(candidate);
        }
        attempt = attempt.saturating_add(1);
    }
}

fn opposite_display_mode(current: SessionDisplayMode) -> SessionDisplayMode {
    match current {
        SessionDisplayMode::Json => SessionDisplayMode::Tui,
        SessionDisplayMode::Tui => SessionDisplayMode::Json,
    }
}

impl SessionDisplayMode {
    fn as_db_str(self) -> &'static str {
        match self {
            Self::Json => "json",
            Self::Tui => "tui",
        }
    }
}

pub(super) fn display_mode_switch_rejected(session_id: i64, reason: &'static str) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionValidationFailed,
        "This session cannot switch display mode.",
    )
    .with_reason(reason)
    .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session_id))
}

fn release_live_session(
    agent_registry: &AgentSessionRegistry,
    pty_sessions: &PtySessionManager,
    session_id: i64,
) -> Result<(), &'static str> {
    if let Some(handle) = agent_registry.unregister(session_id) {
        handle.shutdown();
    }
    if pty_sessions.contains(session_id) {
        // 等到退出回调把会话摘掉。先 forget 再 resume，Codex 仍认旧 TUI 为 writer。
        pty_sessions
            .kill_and_wait(session_id)
            .map_err(|_| "displayModeSwitchStopFailed")?;
        if pty_sessions.contains(session_id) {
            return Err("displayModeSwitchStopFailed");
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "display_mode_switch_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "display_mode_switch_cleanup_tests.rs"]
mod cleanup_tests;
