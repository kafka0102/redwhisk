//! Codex session 结构化事件广播器。
//!
//! 负责把 `AgentStreamEvent` 包装成 `AgentStreamEventEnvelope` 并经 Tauri event
//! 广播给前端。每个 session 维护独立的 `seq` 计数器与 `epoch`，供前端做游标
//! 续传与历史回放对齐。事件名遵循项目 kebab-case 约定：
//! `agent-session-stream-event`。

use std::collections::HashMap;
use std::fs::OpenOptions;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter};

use crate::agent::reasoning_duration::ReasoningDurationTracker;
use crate::agent::session_log_coalesce::SnapshotLogState;
use crate::agent::session_title_persist::{
    persist_sanitized_title, sanitized_title_from_event,
    should_refresh_session_list_for_stream_event,
};
use crate::agent::session_token_usage::{
    persist_session_token_usage_with, session_token_usage_from_event, SessionTokenAccumulator,
};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::local_data_path::redwhisk_data_dir;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::agent_slash_command::AgentSlashCommand;

/// 结构化 Agent 事件流的 Tauri event 名。
pub const AGENT_SESSION_STREAM_EVENT: &str = "agent-session-stream-event";
pub const AGENT_SESSION_LIST_CHANGED_EVENT: &str = "agent-session-list-changed";
const LATEST_OUTPUT_UPDATE_INTERVAL: Duration = Duration::from_millis(750);
/// turn 正常完成后保留 "running" 展示的 grace 时长；过期后由延迟任务收尾。
pub const TURN_GRACE_MS: i64 = 3000;
/// grace 收尾延迟任务的额外缓冲，确保越过 grace 边界后再执行 CAS。
const TURN_GRACE_FINALIZE_BUFFER_MS: u64 = 1000;

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentSessionListChangedPayload {
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
}

/// 单个 session 的游标状态。
#[derive(Debug, Clone)]
struct SessionCursor {
    seq: u64,
    epoch: String,
}

#[derive(Debug, Clone)]
struct SessionPersistenceState {
    log_path: Option<String>,
    last_latest_output_write_at: Option<SystemTime>,
    token_accumulator: SessionTokenAccumulator,
}

/// TurnCompleted 信号订阅方（Issue 交付摘要等）。
/// 参数：session_id + 快照 turn_source + turn_id；领域反应由 feature 自行完成。
type TurnCompletedHandler = std::sync::Arc<dyn Fn(i64, String, String) + Send + Sync>;
type AvailableCommandsHandler =
    std::sync::Arc<dyn Fn(AgentType, i64, &[AgentSlashCommand]) + Send + Sync>;

/// 跨 session 共享的事件广播器。
///
/// `AppHandle` 在 Tauri setup 阶段经 `set_app_handle` 注入（与
/// `PtySessionManager::set_output_sink` 同一模式），因为 `AppState::new`
/// 在 `manage()` 调用时还没有 `AppHandle`。`Clone` 廉价（内部 `Arc`），
/// 可被各 codex session 句柄持有。
#[derive(Clone, Default)]
pub struct AgentEventBroadcaster {
    app_handle: std::sync::Arc<OnceLock<AppHandle>>,
    cursors: std::sync::Arc<Mutex<HashMap<i64, SessionCursor>>>,
    persistence: std::sync::Arc<Mutex<HashMap<i64, SessionPersistenceState>>>,
    snapshot_logs: std::sync::Arc<Mutex<HashMap<i64, SnapshotLogState>>>,
    reasoning_durations: std::sync::Arc<Mutex<ReasoningDurationTracker>>,
    session_agent_types: std::sync::Arc<Mutex<HashMap<i64, AgentType>>>,
    log_write_lock: std::sync::Arc<Mutex<()>>,
    turn_completed_handler: std::sync::Arc<OnceLock<TurnCompletedHandler>>,
    available_commands_handler: std::sync::Arc<OnceLock<AvailableCommandsHandler>>,
}

impl AgentEventBroadcaster {
    pub fn new() -> Self {
        Self::default()
    }

    /// 注入 `AppHandle`，仅在 setup 阶段调用一次。
    ///
    /// 重复调用会被忽略，保留首次注入的 handle，避免运行期被替换。
    pub fn set_app_handle(&self, app_handle: AppHandle) {
        let _ = self.app_handle.set(app_handle);
    }

    /// 注入 TurnCompleted 反应 handler（setup 阶段一次）。
    ///
    /// 重复调用忽略，保留首次注入。Issue feature 用此信号发表交付摘要评论。
    pub fn set_turn_completed_handler<F>(&self, handler: F)
    where
        F: Fn(i64, String, String) + Send + Sync + 'static,
    {
        let _ = self
            .turn_completed_handler
            .set(std::sync::Arc::new(handler));
    }

    /// 注入 AvailableCommandsUpdated 缓存同步回调（setup 阶段一次）。
    pub fn set_available_commands_handler<F>(&self, handler: F)
    where
        F: Fn(AgentType, i64, &[AgentSlashCommand]) + Send + Sync + 'static,
    {
        let _ = self
            .available_commands_handler
            .set(std::sync::Arc::new(handler));
    }

    /// 记录会话对应的 AgentType，供 `AvailableCommandsUpdated` 写入按 `(AgentType, project_id)` 隔离的缓存。
    pub fn register_session_agent_type(&self, session_id: i64, agent_type: AgentType) {
        if let Ok(mut guard) = self.session_agent_types.lock() {
            guard.insert(session_id, agent_type);
        }
    }

    fn session_agent_type(&self, session_id: i64) -> Option<AgentType> {
        self.session_agent_types
            .lock()
            .ok()
            .and_then(|guard| guard.get(&session_id).cloned())
    }

    /// 注册一个新 session，分配起始游标。
    ///
    /// `epoch` 用纳秒时间戳，保证 session 重建后前端能识别历史游标失效。
    pub fn register_session(&self, session_id: i64) {
        let epoch = format!(
            "epoch-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        if let Ok(mut cursors) = self.cursors.lock() {
            cursors.insert(session_id, SessionCursor { seq: 0, epoch });
        }
        if let Ok(mut persistence) = self.persistence.lock() {
            persistence.insert(
                session_id,
                SessionPersistenceState {
                    log_path: None,
                    last_latest_output_write_at: None,
                    token_accumulator: SessionTokenAccumulator::default(),
                },
            );
        }
        if let Ok(mut durations) = self.reasoning_durations.lock() {
            durations.clear_session(session_id);
        }
    }

    /// 注销 session，清理游标。
    pub fn unregister_session(&self, session_id: i64) {
        if let Ok(mut cursors) = self.cursors.lock() {
            cursors.remove(&session_id);
        }
        if let Ok(mut persistence) = self.persistence.lock() {
            persistence.remove(&session_id);
        }
        if let Ok(mut snapshot_logs) = self.snapshot_logs.lock() {
            snapshot_logs.remove(&session_id);
        }
        if let Ok(mut agent_types) = self.session_agent_types.lock() {
            agent_types.remove(&session_id);
        }
        if let Ok(mut durations) = self.reasoning_durations.lock() {
            durations.clear_session(session_id);
        }
    }

    /// 广播一条结构化事件。
    ///
    /// `seq` 自增后写入 envelope；若 session 未注册（异常路径）则按 0 起步
    /// 并补一个临时 epoch，避免事件丢失，同时不会污染已注册 session 的游标。
    /// 若 `AppHandle` 尚未注入（setup 未完成），事件被丢弃——此路径不应发生
    /// 在正常运行期，调用方无需处理。
    pub fn emit_stream_event(&self, project_id: i64, session_id: i64, event: AgentStreamEvent) {
        if let AgentStreamEvent::AvailableCommandsUpdated { commands } = &event {
            if let (Some(handler), Some(agent_type)) = (
                self.available_commands_handler.get(),
                self.session_agent_type(session_id),
            ) {
                handler(agent_type, project_id, commands);
            }
        }
        if self.app_handle.get().is_none() {
            return;
        }
        for prepared in self.prepare_stream_events(session_id, event, current_epoch_millis()) {
            self.emit_prepared_stream_event(project_id, session_id, prepared);
        }
    }

    fn prepare_stream_events(
        &self,
        session_id: i64,
        event: AgentStreamEvent,
        now_ms: i64,
    ) -> Vec<AgentStreamEvent> {
        match self.reasoning_durations.lock() {
            Ok(mut tracker) => tracker.prepare_events(session_id, event, now_ms),
            Err(_) => vec![event],
        }
    }

    fn emit_prepared_stream_event(&self, pid: i64, sid: i64, event: AgentStreamEvent) {
        let Some(app_handle) = self.app_handle.get() else {
            return;
        };
        let (seq, epoch) = self.advance_cursor(sid);
        let is_commands_update = matches!(event, AgentStreamEvent::AvailableCommandsUpdated { .. });
        let mut envelope = AgentStreamEventEnvelope {
            project_id: pid,
            session_id: sid,
            seq,
            epoch,
            event,
            log_offset: None,
        };
        let should_refresh_list = !is_commands_update
            && (self.persist_stream_event(&mut envelope)
                || should_refresh_session_list_for_stream_event(&envelope.event));
        // 广播失败只忽略：前端可经 read_agent_timeline 补历史，不应阻塞 Agent 执行。
        let _ = app_handle.emit(AGENT_SESSION_STREAM_EVENT, envelope);
        if should_refresh_list {
            let _ = app_handle.emit(
                AGENT_SESSION_LIST_CHANGED_EVENT,
                AgentSessionListChangedPayload {
                    project_id: pid,
                    session_id: Some(sid),
                    reason: "session_stream_updated",
                },
            );
        }
    }

    /// grace 收尾：turn 正常完成进入 grace 后，由延迟任务在 GRACE_MS 过后调用。
    /// 用 CAS 仅在 turn 仍是预期结束态时置 `is_turn_running=0`，命中则广播
    /// list 刷新，让前端拿到 `is_turn_running=false`（解锁 composer / 停止 card 转圈）。
    fn finalize_turn_after_grace(
        &self,
        project_id: i64,
        session_id: i64,
        expected_turn_ended_at: i64,
    ) {
        let Some(app_handle) = self.app_handle.get() else {
            return;
        };
        let Ok(data_dir) = redwhisk_data_dir(app_handle) else {
            return;
        };
        let Ok(database) = DatabaseConfig::new(&data_dir).open() else {
            return;
        };
        let repository = AgentSessionRepository::new(&database.connection);
        let finalized = repository
            .finalize_turn_after_grace(session_id, expected_turn_ended_at)
            .unwrap_or(false);
        if finalized {
            let _ = app_handle.emit(
                AGENT_SESSION_LIST_CHANGED_EVENT,
                AgentSessionListChangedPayload {
                    project_id,
                    session_id: Some(session_id),
                    reason: "turn_grace_finalized",
                },
            );
        }
    }

    fn advance_cursor(&self, session_id: i64) -> (u64, String) {
        let mut cursors = match self.cursors.lock() {
            Ok(cursors) => cursors,
            Err(_) => return (0, "epoch-unknown".into()),
        };
        let cursor = cursors.entry(session_id).or_insert_with(|| SessionCursor {
            seq: 0,
            epoch: "epoch-unknown".into(),
        });
        cursor.seq = cursor.seq.saturating_add(1);
        (cursor.seq, cursor.epoch.clone())
    }

    fn persist_stream_event(&self, envelope: &mut AgentStreamEventEnvelope) -> bool {
        let Some(app_handle) = self.app_handle.get() else {
            return false;
        };
        let latest_output = latest_output_from_stream_event(&envelope.event);
        let should_update_latest_output = latest_output
            .as_ref()
            .map(|_| self.should_update_latest_output(envelope.session_id, &envelope.event))
            .unwrap_or(false);
        let decision = turn_running_from_stream_event(&envelope.event);
        // ThreadStarted 携带 agent 会话标识（Codex threadId / Claude session_id）。
        // Claude 首轮 send_message 在后台异步产生 session_id，无法在启动路径同步
        // 回填 DB；此处作为统一回流入口，把会话标识写入 provider_session_id 列，
        // 使崩溃后的 resume 续接能拿到标识（update SQL 自带
        // `WHERE provider_session_id IS NULL`，幂等且不覆盖已写入值）。
        let resume_session_id = session_id_from_thread_started(&envelope.event);
        let has_session_token_usage = session_token_usage_from_event(&envelope.event).is_some();
        let title_candidate = sanitized_title_from_event(&envelope.event);
        let Some(log_path) = self.resolve_log_path(envelope.session_id, app_handle) else {
            return false;
        };

        let Ok(_write_guard) = self.log_write_lock.lock() else {
            return false;
        };

        if let Ok(mut file) = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .open(&log_path)
        {
            if let Ok(mut snapshot_logs) = self.snapshot_logs.lock() {
                let state = snapshot_logs.entry(envelope.session_id).or_default();
                if state.log_path() != Some(log_path.as_str()) {
                    state.reset_for_path(log_path.clone());
                }
                // 同一条助手/推理快照的中间帧不追加。偏移只在真正落盘时填上。
                if let Ok(Some(offset)) = state.write_envelope(&mut file, envelope) {
                    if matches!(envelope.event, AgentStreamEvent::Timeline { .. }) {
                        envelope.log_offset = Some(offset);
                    }
                }
            }
        }

        // ContinueRunning / None 的 timeline 事件只在 latest_output 需要写入（节流
        // 750ms）时才开库：ContinueRunning 顺带调用 ensure_turn_running 恢复运行态，
        // 避免每条 reasoning 都打开 DB。
        let needs_db_write = should_update_latest_output
            || matches!(
                decision,
                TurnRunningDecision::Running
                    | TurnRunningDecision::EndedWithGrace
                    | TurnRunningDecision::EndedImmediately
            )
            || resume_session_id.is_some()
            || has_session_token_usage
            || title_candidate.is_some();
        if !needs_db_write {
            return false;
        }
        let Ok(data_dir) = redwhisk_data_dir(app_handle) else {
            return false;
        };
        let Ok(database) = DatabaseConfig::new(&data_dir).open() else {
            return false;
        };
        let repository = AgentSessionRepository::new(&database.connection);
        let updated_at = current_epoch_millis();
        if should_update_latest_output {
            if let Some(latest_output) = latest_output.as_deref() {
                let _ =
                    repository.update_latest_output(envelope.session_id, latest_output, updated_at);
            }
        }
        match decision {
            TurnRunningDecision::Running => {
                let _ = repository.update_turn_running(envelope.session_id, true, updated_at);
                let _ = repository.clear_turn_ended_at(envelope.session_id);
                let _ = repository.update_turn_started_at(envelope.session_id, updated_at);
                // 写入 TurnStarted 携带的 turn_id，供 TurnCompleted 提取任务做配对校验。
                if let AgentStreamEvent::TurnStarted { turn_id: Some(t) } = &envelope.event {
                    let _ = repository.update_current_turn_id(envelope.session_id, t);
                }
            }
            TurnRunningDecision::EndedWithGrace => {
                let _ = repository.record_turn_completed(envelope.session_id, updated_at);
                // 安排 grace 收尾：GRACE_MS 过后若 turn 未被新 turn 抢占，原子置
                // is_turn_running=0 并广播 list 刷新，避免前端单次刷新落在 grace
                // 窗口内导致 is_turn_running 永久卡 true。
                let broadcaster = self.clone();
                let project_id = envelope.project_id;
                let session_id = envelope.session_id;
                let expected_turn_ended_at = updated_at;
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(
                        (TURN_GRACE_MS as u64) + TURN_GRACE_FINALIZE_BUFFER_MS,
                    ));
                    broadcaster.finalize_turn_after_grace(
                        project_id,
                        session_id,
                        expected_turn_ended_at,
                    );
                });
                // TurnCompleted 信号：快照 turn_source + turn_id 后转发，领域反应由注入的 handler 完成。
                if let AgentStreamEvent::TurnCompleted {
                    turn_id: Some(t), ..
                } = &envelope.event
                {
                    if let Some(handler) = self.turn_completed_handler.get() {
                        let handler = std::sync::Arc::clone(handler);
                        let session_id = envelope.session_id;
                        let turn_id = t.clone();
                        let turn_source = repository
                            .find_current_turn(session_id)
                            .ok()
                            .and_then(|(source, _)| source)
                            .unwrap_or_default();
                        std::thread::spawn(move || handler(session_id, turn_source, turn_id));
                    }
                }
            }
            TurnRunningDecision::EndedImmediately => {
                let _ = repository.update_turn_running(envelope.session_id, false, updated_at);
                let _ = repository.clear_turn_ended_at(envelope.session_id);
            }
            // 仅与 latest_output 写入（节流）同路径到达：按需把被 spurious
            // turn_completed 落到 idle / grace 的 turn 恢复成 running。
            TurnRunningDecision::ContinueRunning => {
                let _ = repository.ensure_turn_running(envelope.session_id, updated_at);
            }
            TurnRunningDecision::None => {}
        }
        if let Some(session_id) = resume_session_id {
            let _ = repository.update_provider_session_id(envelope.session_id, session_id);
        }
        if has_session_token_usage {
            if let Ok(mut persistence) = self.persistence.lock() {
                let accumulator = &mut persistence
                    .entry(envelope.session_id)
                    .or_insert(SessionPersistenceState {
                        log_path: None,
                        last_latest_output_write_at: None,
                        token_accumulator: SessionTokenAccumulator::default(),
                    })
                    .token_accumulator;
                let _ = persist_session_token_usage_with(
                    &repository,
                    envelope.session_id,
                    &envelope.event,
                    accumulator,
                );
            }
        }
        let title_updated = persist_sanitized_title(
            &database.connection,
            envelope.session_id,
            title_candidate.as_deref(),
            updated_at,
        );
        if matches!(envelope.event, AgentStreamEvent::SessionTitleUpdated { .. }) {
            return title_updated;
        }
        true
    }

    fn resolve_log_path(&self, session_id: i64, app_handle: &AppHandle) -> Option<String> {
        if let Ok(persistence) = self.persistence.lock() {
            if let Some(state) = persistence.get(&session_id) {
                if let Some(log_path) = &state.log_path {
                    return Some(log_path.clone());
                }
            }
        }

        let Ok(data_dir) = redwhisk_data_dir(app_handle) else {
            return None;
        };
        let Ok(database) = DatabaseConfig::new(&data_dir).open() else {
            return None;
        };
        let repository = AgentSessionRepository::new(&database.connection);
        let Ok(Some(session)) = repository.find_by_id(session_id) else {
            return None;
        };
        if session.log_path.is_empty() {
            return None;
        }
        if let Ok(mut persistence) = self.persistence.lock() {
            persistence
                .entry(session_id)
                .or_insert(SessionPersistenceState {
                    log_path: None,
                    last_latest_output_write_at: None,
                    token_accumulator: SessionTokenAccumulator::default(),
                })
                .log_path = Some(session.log_path.clone());
        }
        Some(session.log_path)
    }

    fn should_update_latest_output(&self, session_id: i64, event: &AgentStreamEvent) -> bool {
        let now = SystemTime::now();
        let is_important = !matches!(event, AgentStreamEvent::Timeline { .. });
        let Ok(mut persistence) = self.persistence.lock() else {
            return true;
        };
        let state = persistence
            .entry(session_id)
            .or_insert(SessionPersistenceState {
                log_path: None,
                last_latest_output_write_at: None,
                token_accumulator: SessionTokenAccumulator::default(),
            });
        let should_update = is_important
            || match state.last_latest_output_write_at {
                Some(last_write) => now
                    .duration_since(last_write)
                    .map(|elapsed| elapsed >= LATEST_OUTPUT_UPDATE_INTERVAL)
                    .unwrap_or(true),
                None => true,
            };
        if should_update {
            state.last_latest_output_write_at = Some(now);
        }
        should_update
    }
}

fn latest_output_from_stream_event(event: &AgentStreamEvent) -> Option<String> {
    let text = match event {
        AgentStreamEvent::Timeline { item, .. } => latest_output_from_timeline_item(item),
        AgentStreamEvent::TurnFailed { error, .. } => Some(error.as_str()),
        AgentStreamEvent::PermissionRequested { request } => {
            request.title.as_deref().or(request.description.as_deref())
        }
        AgentStreamEvent::ModeChanged {
            current_mode_id, ..
        } => Some(current_mode_id.as_str()),
        AgentStreamEvent::ModelChanged { model_id } => Some(model_id.as_str()),
        _ => None,
    }?;
    truncate_latest_output(text)
}

/// turn 运行态决策，供 `persist_stream_event` 决定如何写 DB。
///
/// - `Running`：turn 开始，置 `is_turn_running=1` 并清 `turn_ended_at`。
/// - `EndedWithGrace`：turn 正常结束或 codex 瞬态空错误，进入 grace period：
///   只写 `turn_ended_at`，不置 `is_turn_running=0`，由后续 grace 扫描收尾。
/// - `EndedImmediately`：turn 真失败或被取消，立即置 `is_turn_running=0` 并清
///   `turn_ended_at`。
/// - `ContinueRunning`：收到「有产出」的 timeline 事件（reasoning /
///   assistant_message / status=running 的 tool_call）。某些 provider（如经代理桥接的 claude
///   流）会发 spurious `turn_completed`，但随后继续产出 reasoning/tool_call
///   却不再发 `turn_started`；若不处理，grace 收尾会把 `is_turn_running` 置 0，
///   导致「明明还在跑」却显示空闲（蓝点）。此时按需恢复运行态。
/// - `None`：非 turn 事件，不动 turn 相关字段。
#[derive(Debug, Clone, PartialEq, Eq)]
enum TurnRunningDecision {
    Running,
    EndedWithGrace,
    EndedImmediately,
    ContinueRunning,
    None,
}

/// 判断 timeline item 是否代表当前用户 Turn 仍在产出。
///
/// reasoning / assistant_message / 仍 running 的 tool_call 视为产出。
/// 子智能体那一路的输出、以及拉起记录本身，都不算用户 Turn：父 Turn 结束后
/// 子线程还会继续写消息，不能据此把 `is_turn_running` 拉回去。
fn timeline_item_indicates_active_work(item: &AgentTimelineItem) -> bool {
    if timeline_item_belongs_to_subagent(item) {
        return false;
    }
    match item {
        AgentTimelineItem::AssistantMessage { .. } | AgentTimelineItem::Reasoning { .. } => true,
        AgentTimelineItem::ToolCall {
            status: ToolCallStatus::Running,
            detail,
            ..
        } => !matches!(detail, ToolCallDetail::CollabAgent { .. }),
        _ => false,
    }
}

fn timeline_item_belongs_to_subagent(item: &AgentTimelineItem) -> bool {
    match item {
        AgentTimelineItem::AssistantMessage { subagent_id, .. }
        | AgentTimelineItem::Reasoning { subagent_id, .. }
        | AgentTimelineItem::ToolCall { subagent_id, .. }
        | AgentTimelineItem::Compaction { subagent_id, .. } => subagent_id.is_some(),
        _ => false,
    }
}

fn turn_running_from_stream_event(event: &AgentStreamEvent) -> TurnRunningDecision {
    match event {
        AgentStreamEvent::TurnStarted { .. } => TurnRunningDecision::Running,
        AgentStreamEvent::TurnCompleted { .. } => TurnRunningDecision::EndedWithGrace,
        AgentStreamEvent::TurnFailed { error, .. } => {
            if error.trim().is_empty() {
                TurnRunningDecision::EndedWithGrace
            } else {
                TurnRunningDecision::EndedImmediately
            }
        }
        AgentStreamEvent::TurnCanceled { .. } => TurnRunningDecision::EndedImmediately,
        AgentStreamEvent::Timeline { item, .. } => {
            if timeline_item_indicates_active_work(item) {
                TurnRunningDecision::ContinueRunning
            } else {
                TurnRunningDecision::None
            }
        }
        _ => TurnRunningDecision::None,
    }
}

/// 从 `ThreadStarted` 事件提取 agent 会话标识（Codex threadId / Claude session_id）。
///
/// 用于在事件回流时回填 DB 的 `provider_session_id` 列。空字符串视为缺失返回 None，
/// 避免把无效值写入。
fn session_id_from_thread_started(event: &AgentStreamEvent) -> Option<&str> {
    match event {
        AgentStreamEvent::ThreadStarted { thread_id } if !thread_id.is_empty() => {
            Some(thread_id.as_str())
        }
        _ => None,
    }
}

fn latest_output_from_timeline_item(
    item: &crate::types::agent_session_stream::AgentTimelineItem,
) -> Option<&str> {
    use crate::types::agent_session_stream::{AgentTimelineItem, ToolCallDetail};

    match item {
        AgentTimelineItem::AssistantMessage { text, .. }
        | AgentTimelineItem::Reasoning { text, .. } => Some(text.as_str()),
        AgentTimelineItem::UserMessage { text, .. } => Some(text.as_str()),
        AgentTimelineItem::ToolCall { name, detail, .. } => match detail {
            ToolCallDetail::Shell { command, .. } => Some(command.as_str()),
            ToolCallDetail::Read { path, .. }
            | ToolCallDetail::Edit { path, .. }
            | ToolCallDetail::Write { path, .. } => Some(path.as_str()),
            ToolCallDetail::Search { query, .. } => Some(query.as_str()),
            ToolCallDetail::Plan { text } => Some(text.as_str()),
            ToolCallDetail::SubAgent { .. }
            | ToolCallDetail::Unknown { .. }
            | ToolCallDetail::CollabAgent { .. } => Some(name.as_str()),
        },
        AgentTimelineItem::Todo { .. } => Some("Plan updated"),
        AgentTimelineItem::Error { message } => Some(message.as_str()),
        AgentTimelineItem::Compaction { .. } => Some("Context compacted"),
        AgentTimelineItem::SubagentRoster { .. } => None,
    }
}

fn truncate_latest_output(text: &str) -> Option<String> {
    let latest_line = text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    Some(latest_line.chars().take(500).collect())
}

fn current_epoch_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
#[path = "agent_event_broadcaster_tests.rs"]
mod extra_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::agent_session_stream::ToolCallDetail;

    #[test]
    fn turn_running_state_is_derived_from_turn_events() {
        use TurnRunningDecision as D;
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::TurnStarted { turn_id: None }),
            D::Running
        );
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::TurnCompleted {
                turn_id: None,
                usage: None,
                stop_reason: None,
                subtype: None,
            }),
            D::EndedWithGrace
        );
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::TurnFailed {
                turn_id: None,
                error: "failed".to_string(),
                code: None,
            }),
            D::EndedImmediately
        );
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::TurnCanceled {
                turn_id: None,
                reason: "canceled".to_string(),
            }),
            D::EndedImmediately
        );
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::ModelChanged {
                model_id: "gpt-5".to_string(),
            }),
            D::None
        );
    }

    #[test]
    fn turn_decision_maps_turn_events() {
        use TurnRunningDecision as D;
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::TurnStarted { turn_id: None }),
            D::Running
        );
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::TurnCompleted {
                turn_id: None,
                usage: None,
                stop_reason: None,
                subtype: None,
            }),
            D::EndedWithGrace
        );
        // 空 error 的 turn_failed → grace（codex 瞬态空错误）
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::TurnFailed {
                turn_id: None,
                error: "".to_string(),
                code: None,
            }),
            D::EndedWithGrace
        );
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::TurnFailed {
                turn_id: None,
                error: "   ".to_string(),
                code: None,
            }),
            D::EndedWithGrace
        );
        // 带 error 的 turn_failed → 立即终止（真失败）
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::TurnFailed {
                turn_id: None,
                error: "boom".to_string(),
                code: None,
            }),
            D::EndedImmediately
        );
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::TurnCanceled {
                turn_id: None,
                reason: "user".to_string(),
            }),
            D::EndedImmediately
        );
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::ModelChanged {
                model_id: "gpt-5".to_string(),
            }),
            D::None
        );
        // 有产出的 timeline 事件 → ContinueRunning：spurious turn_completed 之后
        // 靠 reasoning/assistant_message/tool_call 维持运行态，避免被误判 idle。
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::Timeline {
                item: AgentTimelineItem::Reasoning {
                    text: "thinking".into(),
                    duration_ms: None,
                    subagent_id: None,
                },
                turn_id: None,
                seq: 0,
                timestamp: 0,
            }),
            D::ContinueRunning
        );
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage {
                    text: "hi".into(),
                    message_id: None,
                    subagent_id: None,
                },
                turn_id: None,
                seq: 0,
                timestamp: 0,
            }),
            D::ContinueRunning
        );
        // 子智能体自己的正文不能把已经结束的用户 Turn 拉回运行中。
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage {
                    text: "子线程还在写".into(),
                    message_id: None,
                    subagent_id: Some("thr_child".into()),
                },
                turn_id: None,
                seq: 0,
                timestamp: 0,
            }),
            D::None
        );
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::Timeline {
                item: AgentTimelineItem::ToolCall {
                    call_id: "spawn".into(),
                    name: "collabAgentToolCall".into(),
                    detail: ToolCallDetail::CollabAgent {
                        prompt: Some("/root/fact".into()),
                        receiver_thread_ids: vec!["thr_child".into()],
                        sender_thread_id: None,
                    },
                    status: ToolCallStatus::Running,
                    error: None,
                    subagent_id: None,
                },
                turn_id: None,
                seq: 0,
                timestamp: 0,
            }),
            D::None
        );
        // 非产出 timeline（user_message）→ None：用户输入不等于 agent 在跑。
        assert_eq!(
            turn_running_from_stream_event(&AgentStreamEvent::Timeline {
                item: AgentTimelineItem::UserMessage {
                    text: "继续".into(),
                    message_id: None,
                },
                turn_id: None,
                seq: 0,
                timestamp: 0,
            }),
            D::None
        );
        assert_eq!(
            turn_running_from_stream_event(&tool_call_timeline(ToolCallStatus::Running)),
            D::ContinueRunning
        );
        assert_eq!(
            turn_running_from_stream_event(&tool_call_timeline(ToolCallStatus::Completed)),
            D::None
        );
        assert_eq!(
            turn_running_from_stream_event(&tool_call_timeline(ToolCallStatus::Failed)),
            D::None
        );
        assert_eq!(
            turn_running_from_stream_event(&tool_call_timeline(ToolCallStatus::Canceled)),
            D::None
        );
    }

    fn tool_call_timeline(status: ToolCallStatus) -> AgentStreamEvent {
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id: "call-1".into(),
                name: "shell".into(),
                detail: ToolCallDetail::Unknown {
                    raw_input: None,
                    raw_output: None,
                },
                status,
                error: None,
                subagent_id: None,
            },
            turn_id: None,
            seq: 0,
            timestamp: 0,
        }
    }
}
