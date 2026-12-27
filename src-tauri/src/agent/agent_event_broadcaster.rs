//! Codex session 结构化事件广播器。
//!
//! 负责把 `AgentStreamEvent` 包装成 `AgentStreamEventEnvelope` 并经 Tauri event
//! 广播给前端。每个 session 维护独立的 `seq` 计数器与 `epoch`，供前端做游标
//! 续传与历史回放对齐。事件名遵循项目 kebab-case 约定：
//! `agent-session-stream-event`。

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::AppHandle;

use crate::agent::broadcaster_control_events::{
    emit_stream_and_control, AgentSessionListChangedPayload,
};
pub use crate::agent::broadcaster_control_events::{
    AGENT_SESSION_CONTROL_EVENT, AGENT_SESSION_LIST_CHANGED_EVENT, AGENT_SESSION_STREAM_EVENT,
};
use crate::agent::broadcaster_lifecycle::{
    turn_running_from_stream_event, AgentTurnLifecycleEvent, AgentTurnLifecycleRegistry,
    TurnRunningDecision,
};
use crate::agent::broadcaster_persistence::{
    persist_stream_event_to_db, BroadcasterDbPool, SessionLogLocks, StreamDbPersistInput,
    UsageListBroadcastThrottle,
};
use crate::agent::broadcaster_text_delta::{
    flush_session_snapshot_log, persist_and_prepare_wire_event, take_split_event,
    BroadcasterTextDelta,
};
use crate::agent::broadcaster_throttle_timer::{
    emit_throttled_stream_event, flush_throttled_on_unregister, BroadcasterThrottleTimer,
};
use crate::agent::broadcaster_turn_grace::BroadcasterTurnGrace;
pub use crate::agent::broadcaster_turn_grace::TURN_GRACE_MS;
use crate::agent::reasoning_duration::ReasoningDurationTracker;
use crate::agent::session_log_coalesce::SnapshotLogState;
use crate::agent::session_title_persist::{
    sanitized_title_from_event, should_refresh_session_list_for_stream_event,
};
use crate::agent::session_token_usage::{session_token_usage_from_event, SessionTokenAccumulator};
use crate::agent::stream_delta_throttle::StreamDeltaThrottler;
use crate::agent::stream_flush_scheduler::{global_stream_flush_scheduler, StreamFlushScheduler};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::local_data_path::redwhisk_data_dir;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentStreamEventEnvelope};
use crate::types::agent_slash_command::AgentSlashCommand;

const LATEST_OUTPUT_UPDATE_INTERVAL: Duration = Duration::from_millis(750);

/// 单个 session 的游标状态。
#[derive(Debug, Clone)]
pub(super) struct SessionCursor {
    pub(super) seq: u64,
    pub(super) epoch: String,
    pub(super) project_id: Option<i64>,
    pub(super) registered: bool,
}

#[derive(Debug, Clone, Default)]
pub(super) struct SessionPersistenceState {
    pub(super) log_path: Option<String>,
    last_latest_output_write_at: Option<SystemTime>,
    token_accumulator: SessionTokenAccumulator,
}

/// TurnCompleted 信号订阅方（Issue 交付摘要等）。
/// 参数：session_id + 快照 turn_source + turn_id；领域反应由 feature 自行完成。
type TurnCompletedHandler = std::sync::Arc<dyn Fn(i64, String, String) + Send + Sync>;
type AvailableCommandsHandler =
    std::sync::Arc<dyn Fn(AgentType, i64, &[AgentSlashCommand]) + Send + Sync>;
type StreamEventHook = std::sync::Arc<dyn Fn(i64, i64, &AgentStreamEvent) + Send + Sync>;

/// 跨 session 共享的事件广播器。
///
/// `AppHandle` 在 Tauri setup 阶段经 `set_app_handle` 注入（与
/// `PtySessionManager::set_output_sink` 同一模式），因为 `AppState::new`
/// 在 `manage()` 调用时还没有 `AppHandle`。`Clone` 廉价（内部 `Arc`），
/// 可被各 codex session 句柄持有。
#[derive(Clone, Default)]
pub struct AgentEventBroadcaster {
    app_handle: Arc<OnceLock<AppHandle>>,
    pub(super) cursors: Arc<Mutex<HashMap<i64, SessionCursor>>>,
    pub(super) persistence: Arc<Mutex<HashMap<i64, SessionPersistenceState>>>,
    snapshot_logs: Arc<Mutex<HashMap<i64, Arc<Mutex<SnapshotLogState>>>>>,
    reasoning_durations: Arc<Mutex<ReasoningDurationTracker>>,
    text_deltas: Arc<Mutex<BroadcasterTextDelta>>,
    pub(super) delta_throttler: Arc<Mutex<StreamDeltaThrottler>>,
    session_agent_types: Arc<Mutex<HashMap<i64, AgentType>>>,
    log_locks: Arc<SessionLogLocks>,
    db_pool: Arc<BroadcasterDbPool>,
    usage_list_throttle: Arc<Mutex<UsageListBroadcastThrottle>>,
    turn_completed_handler: Arc<OnceLock<TurnCompletedHandler>>,
    available_commands_handler: Arc<OnceLock<AvailableCommandsHandler>>,
    turn_lifecycle_hooks: AgentTurnLifecycleRegistry,
    stream_event_hooks: Arc<Mutex<Vec<StreamEventHook>>>,
    pub(super) throttle_timer: BroadcasterThrottleTimer,
    pub(super) turn_grace: BroadcasterTurnGrace,
}

impl AgentEventBroadcaster {
    pub fn new() -> Self {
        Self::with_scheduler(Arc::clone(global_stream_flush_scheduler()))
    }

    pub(crate) fn with_scheduler(scheduler: Arc<StreamFlushScheduler>) -> Self {
        let broadcaster = Self::default();
        broadcaster.turn_grace.bind_scheduler(&scheduler);
        broadcaster
            .turn_grace
            .bind_broadcaster_target(&broadcaster.app_handle, &broadcaster.db_pool);
        broadcaster
            .throttle_timer
            .bind_scheduler(&broadcaster, scheduler);
        broadcaster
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

    /// 注册多订阅 Turn 生命周期钩子（无 `AppHandle` 时亦会触发）。
    pub fn register_turn_lifecycle_hook<F>(&self, handler: F)
    where
        F: Fn(&AgentTurnLifecycleEvent) + Send + Sync + 'static,
    {
        self.turn_lifecycle_hooks.register(handler);
    }

    /// 注册全量结构化流事件钩子（如实时 ToolCallCounter，无 `AppHandle` 时亦会触发）。
    pub fn register_stream_event_hook<F>(&self, handler: F)
    where
        F: Fn(i64, i64, &AgentStreamEvent) + Send + Sync + 'static,
    {
        if let Ok(mut guard) = self.stream_event_hooks.lock() {
            guard.push(std::sync::Arc::new(handler));
        }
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
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let epoch = format!("epoch-{nanos}");
        let emit_lock = self.throttle_timer.emit_locks.lock_for(session_id);
        let _emit_guard = emit_lock.lock();
        if let Ok(mut cursors) = self.cursors.lock() {
            cursors.insert(
                session_id,
                SessionCursor {
                    seq: 0,
                    epoch,
                    project_id: None,
                    registered: true,
                },
            );
        }
        if let Ok(mut persistence) = self.persistence.lock() {
            persistence.insert(session_id, SessionPersistenceState::default());
        }
        if let Ok(mut snapshot_logs) = self.snapshot_logs.lock() {
            snapshot_logs.remove(&session_id);
        }
        if let Ok(mut durations) = self.reasoning_durations.lock() {
            durations.clear_session(session_id);
        }
        if let Ok(mut text_deltas) = self.text_deltas.lock() {
            text_deltas.clear_session(session_id);
        }
        if let Ok(mut throttler) = self.delta_throttler.lock() {
            throttler.clear_session(session_id);
            self.throttle_timer
                .sync_deadline(throttler.next_due_deadline());
        }
        if let Ok(mut throttle) = self.usage_list_throttle.lock() {
            throttle.remove(session_id);
        }
    }

    /// 注销 session，清理游标。
    pub fn unregister_session(&self, session_id: i64) {
        self.turn_grace.cancel(session_id);
        {
            let emit_lock = self.throttle_timer.emit_locks.lock_for(session_id);
            let _emit_guard = emit_lock.lock();
            flush_throttled_on_unregister(self, session_id);
            {
                let session_lock = self.log_locks.lock_for(session_id);
                let _write_guard = session_lock.lock();
                if let Ok(mut cursors) = self.cursors.lock() {
                    cursors.remove(&session_id);
                }
                let fallback_path = self
                    .persistence
                    .lock()
                    .ok()
                    .and_then(|mut map| map.remove(&session_id))
                    .and_then(|state| state.log_path);
                let state_arc = self
                    .snapshot_logs
                    .lock()
                    .ok()
                    .and_then(|mut logs| logs.remove(&session_id));
                if let Some(mut state) = state_arc.as_ref().and_then(|arc| arc.lock().ok()) {
                    if let Some(path) = state.log_path().map(str::to_owned).or(fallback_path) {
                        let _ = state.flush_pending_and_close_for_path(&path);
                    }
                };
            }
            if let Ok(mut agent_types) = self.session_agent_types.lock() {
                agent_types.remove(&session_id);
            }
            if let Ok(mut durations) = self.reasoning_durations.lock() {
                durations.clear_session(session_id);
            }
            if let Ok(mut text_deltas) = self.text_deltas.lock() {
                text_deltas.clear_session(session_id);
            }
            self.log_locks.remove(session_id);
            if let Ok(mut throttle) = self.usage_list_throttle.lock() {
                throttle.remove(session_id);
            }
        }
        self.throttle_timer.emit_locks.prune_dead();
    }

    /// Flush any buffered `< 16 KiB` JSONL snapshot tail for `session_id` before replay.
    pub fn flush_session_log(&self, session_id: i64) {
        let emit_lock = self.throttle_timer.emit_locks.lock_for(session_id);
        let _emit_guard = emit_lock.lock();
        let fallback_path = self
            .persistence
            .lock()
            .ok()
            .and_then(|m| m.get(&session_id).and_then(|s| s.log_path.clone()));
        flush_session_snapshot_log(
            &self.log_locks,
            &self.snapshot_logs,
            fallback_path,
            session_id,
        );
    }

    pub(super) fn has_emit_target(&self) -> bool {
        self.throttle_timer.has_emit_target(&self.app_handle)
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
        self.turn_lifecycle_hooks
            .dispatch_stream_event(project_id, session_id, &event);
        if let Ok(hooks) = self.stream_event_hooks.lock() {
            let hooks_snapshot = hooks.clone();
            drop(hooks);
            for hook in hooks_snapshot {
                hook(project_id, session_id, &event);
            }
        }
        if !self.has_emit_target() {
            return;
        }
        emit_throttled_stream_event(self, project_id, session_id, event, current_epoch_millis());
    }

    pub(super) fn prepare_stream_events(
        &self,
        session_id: i64,
        event: AgentStreamEvent,
        now_ms: i64,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let prepared = match self.reasoning_durations.lock() {
            Ok(mut tracker) => tracker.prepare_events(session_id, event, now_ms),
            Err(_) => vec![event],
        };
        match self.delta_throttler.lock() {
            Ok(mut throttler) => throttler.process_events(session_id, prepared, now),
            Err(_) => prepared,
        }
    }

    fn prepare_broadcast_envelope(
        &self,
        pid: i64,
        sid: i64,
        event: AgentStreamEvent,
    ) -> AgentStreamEventEnvelope {
        let (seq, epoch) = self.advance_cursor(sid);
        let envelope = AgentStreamEventEnvelope {
            project_id: pid,
            session_id: sid,
            seq,
            epoch,
            event,
            log_offset: None,
        };
        match crate::agent::session_log_coalesce::truncate_oversize_tool_payload(&envelope) {
            Cow::Owned(truncated) => truncated,
            Cow::Borrowed(_) => envelope,
        }
    }

    pub(super) fn emit_prepared_stream_event(&self, pid: i64, sid: i64, event: AgentStreamEvent) {
        let skip_list = matches!(event, AgentStreamEvent::AvailableCommandsUpdated { .. });
        let split = take_split_event(&self.text_deltas, sid, event);
        let (wire_envelope, should_refresh_list) = persist_and_prepare_wire_event(
            split,
            skip_list,
            |ev| self.prepare_broadcast_envelope(pid, sid, ev),
            |env| self.persist_stream_event(env),
            should_refresh_session_list_for_stream_event,
        );
        #[cfg(test)]
        self.throttle_timer.emit_to_test_sink(&wire_envelope);
        let Some(app_handle) = self.app_handle.get() else {
            return;
        };
        let list_payload = should_refresh_list.then_some(AgentSessionListChangedPayload {
            project_id: pid,
            session_id: Some(sid),
            reason: "session_stream_updated",
        });
        emit_stream_and_control(app_handle, &wire_envelope, list_payload);
    }

    fn advance_cursor(&self, session_id: i64) -> (u64, String) {
        let mut cursors = match self.cursors.lock() {
            Ok(cursors) => cursors,
            Err(_) => return (0, "epoch-unknown".into()),
        };
        let cursor = cursors.entry(session_id).or_insert(SessionCursor {
            seq: 0,
            epoch: "epoch-unknown".into(),
            project_id: None,
            registered: false,
        });
        cursor.seq = cursor.seq.saturating_add(1);
        (cursor.seq, cursor.epoch.clone())
    }

    fn persist_stream_event(&self, envelope: &mut AgentStreamEventEnvelope) -> bool {
        let Some(log_path) = self.resolve_log_path(envelope.session_id) else {
            return false;
        };

        self.append_log_envelope_locked(envelope, &log_path);
        let decision = turn_running_from_stream_event(&envelope.event);
        if matches!(
            decision,
            TurnRunningDecision::Running | TurnRunningDecision::EndedImmediately
        ) {
            self.turn_grace.cancel(envelope.session_id);
        }
        let Some(app_handle) = self.app_handle.get() else {
            return false;
        };

        let latest_output = latest_output_from_stream_event(&envelope.event);
        let should_update_latest_output = latest_output
            .as_ref()
            .map(|_| self.should_update_latest_output(envelope.session_id, &envelope.event))
            .unwrap_or(false);
        // ThreadStarted 携带 agent 会话标识（Codex threadId / Claude session_id）。
        // Claude 首轮 send_message 在后台异步产生 session_id，无法在启动路径同步
        // 回填 DB；此处作为统一回流入口，把会话标识写入 provider_session_id 列，
        // 使崩溃后的 resume 续接能拿到标识（update SQL 自带
        // `WHERE provider_session_id IS NULL`，幂等且不覆盖已写入值）。
        let resume_session_id = session_id_from_thread_started(&envelope.event);
        let has_session_token_usage = session_token_usage_from_event(&envelope.event).is_some();
        let title_candidate = sanitized_title_from_event(&envelope.event);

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
        let updated_at = current_epoch_millis();
        let token_accumulator = self
            .persistence
            .lock()
            .ok()
            .and_then(|map| map.get(&envelope.session_id).map(|s| s.token_accumulator))
            .unwrap_or_default();
        let turn_completed_turn_id = match &envelope.event {
            AgentStreamEvent::TurnCompleted {
                turn_id: Some(t), ..
            } if matches!(decision, TurnRunningDecision::EndedWithGrace)
                && self.turn_completed_handler.get().is_some() =>
            {
                Some(t.clone())
            }
            _ => None,
        };
        let Some(output) = persist_stream_event_to_db(
            &self.db_pool,
            &data_dir,
            &self.usage_list_throttle,
            StreamDbPersistInput {
                session_id: envelope.session_id,
                event: &envelope.event,
                decision: decision.clone(),
                latest_output: should_update_latest_output
                    .then_some(latest_output.as_deref())
                    .flatten(),
                resume_session_id,
                has_session_token_usage,
                title_candidate: title_candidate.as_deref(),
                updated_at,
                capture_turn_source: turn_completed_turn_id.is_some(),
                token_accumulator,
            },
            Instant::now(),
        ) else {
            return false;
        };

        if has_session_token_usage {
            if let Ok(mut persistence) = self.persistence.lock() {
                persistence
                    .entry(envelope.session_id)
                    .or_default()
                    .token_accumulator = output.token_accumulator;
            }
        }
        if matches!(decision, TurnRunningDecision::EndedWithGrace) {
            self.turn_grace
                .bind_broadcaster_target(&self.app_handle, &self.db_pool);
            self.turn_grace.schedule(
                envelope.session_id,
                envelope.project_id,
                updated_at,
                Instant::now(),
            );
            if let (Some(handler), Some(turn_id)) =
                (self.turn_completed_handler.get(), turn_completed_turn_id)
            {
                let handler = Arc::clone(handler);
                let session_id = envelope.session_id;
                let turn_source = output.turn_source.unwrap_or_default();
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    handler(session_id, turn_source, turn_id);
                });
            }
        }
        output.should_refresh_list
    }

    fn append_log_envelope_locked(&self, envelope: &mut AgentStreamEventEnvelope, log_path: &str) {
        let session_lock = self.log_locks.lock_for(envelope.session_id);
        let Ok(_write_guard) = session_lock.lock() else {
            return;
        };
        let is_registered = self.cursors.lock().is_ok_and(|cursors| {
            cursors
                .get(&envelope.session_id)
                .is_some_and(|cursor| cursor.registered)
        });
        if !is_registered {
            let mut ephemeral = SnapshotLogState::default();
            ephemeral.append_for_broadcaster(envelope, log_path);
            return;
        }
        let Ok(mut snapshot_logs) = self.snapshot_logs.lock() else {
            return;
        };
        let state_arc = Arc::clone(
            snapshot_logs
                .entry(envelope.session_id)
                .or_insert_with(|| Arc::new(Mutex::new(SnapshotLogState::default()))),
        );
        drop(snapshot_logs);
        if let Ok(mut state) = state_arc.lock() {
            state.append_for_broadcaster(envelope, log_path);
        };
    }

    fn resolve_log_path(&self, session_id: i64) -> Option<String> {
        if let Ok(persistence) = self.persistence.lock() {
            if let Some(state) = persistence.get(&session_id) {
                if let Some(log_path) = &state.log_path {
                    return Some(log_path.clone());
                }
            }
        }
        let app_handle = self.app_handle.get()?;
        let Ok(data_dir) = redwhisk_data_dir(app_handle) else {
            return None;
        };
        let Ok(Some(session)) = self.db_pool.with_connection(&data_dir, |conn| {
            AgentSessionRepository::new(conn).find_by_id(session_id)
        }) else {
            return None;
        };
        if session.log_path.is_empty() {
            return None;
        }
        if let Ok(mut persistence) = self.persistence.lock() {
            persistence.entry(session_id).or_default().log_path = Some(session.log_path.clone());
        }
        Some(session.log_path)
    }

    fn should_update_latest_output(&self, session_id: i64, event: &AgentStreamEvent) -> bool {
        let now = SystemTime::now();
        let is_important = !matches!(
            event,
            AgentStreamEvent::Timeline { .. } | AgentStreamEvent::TimelineDelta(_)
        );
        let Ok(mut persistence) = self.persistence.lock() else {
            return true;
        };
        let state = persistence.entry(session_id).or_default();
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

pub(super) fn latest_output_from_stream_event(event: &AgentStreamEvent) -> Option<String> {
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
#[path = "agent_event_broadcaster_lifecycle_tests.rs"]
mod lifecycle_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::agent_session_stream::{AgentTimelineItem, ToolCallDetail, ToolCallStatus};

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
