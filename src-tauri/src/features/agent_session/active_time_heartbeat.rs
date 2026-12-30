//! 活跃时长心跳：应用运行期按固定间隔把可信的活跃毫秒累加到会话累计处理时长，
//! 并在同一循环内推进 TUI + Codex 会话的 session log 用量同步。
//!
//! 间隔判定见 [`super::active_time`]；写入范围与 Turn 边界夹取见
//! [`AgentSessionRepository::accumulate_active_time_ms`]。口径见
//! `docs/adr/0043-session-duration-active-time.md`；TUI session log 同步见
//! `docs/adr/0046-tui-session-log-usage-from-heartbeat.md`。

use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::active_time::{active_ms_between, ActiveTimeSample};
use super::antigravity_session_id_capture::resolve_summaries_db_path;
use super::resolve_codex_home;
use super::service::AgentSessionService;
use super::tui_antigravity_turn_sync::AntigravityTuiTurnSync;
use super::tui_hook_dispatch::rebind_tui_hook_listener_if_unlinked;
use super::tui_hook_turn::expire_recorded_silent_tui_hook_turns;
use super::tui_session_metrics_sync::TuiSessionMetricsSync;
use crate::agent::agent_event_broadcaster::AGENT_SESSION_LIST_CHANGED_EVENT;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::app_nap_guard::AppNapGuard;
use crate::app_state::AppState;
use crate::db::agent_session_cross_project_query::list_active_project_sessions_with_status;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::{is_data_dir_initialized, open_initialized, DatabaseConfig};
use crate::features::workflow::engine::runtime_manager::WorkflowRuntimeManager;
use crate::local_data_path::redwhisk_data_dir;
use crate::types::agent_session::AgentSessionStatus;

pub(crate) fn has_active_app_nap_workload(
    connection: &rusqlite::Connection,
    workflow_runtime: &WorkflowRuntimeManager,
    agent_sessions: &AgentSessionRegistry,
) -> bool {
    if workflow_runtime.has_active_scripts() || agent_sessions.has_any_pending_permissions() {
        return true;
    }
    let has_running_turn = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_sessions WHERE del = 0 AND status = 'running' AND is_turn_running = 1)",
            [],
            |row| row.get::<_, bool>(0),
        )
        .unwrap_or(false);
    if has_running_turn {
        return true;
    }
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM workflow_runs WHERE status = 'running')",
            [],
            |row| row.get::<_, bool>(0),
        )
        .unwrap_or(false)
}

/// 心跳间隔：每 5 秒推进一次活跃时长。
const ACTIVE_TIME_HEARTBEAT_INTERVAL: Duration = Duration::from_secs(5);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentSessionListChangedPayload {
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
}

fn emit_agent_session_list_changed(
    app_handle: &AppHandle,
    project_id: i64,
    session_id: i64,
    reason: &'static str,
) {
    let _ = app_handle.emit(
        AGENT_SESSION_LIST_CHANGED_EVENT,
        AgentSessionListChangedPayload {
            project_id,
            session_id: Some(session_id),
            reason,
        },
    );
}

fn emit_session_list_changed_for_ids(
    repository: &AgentSessionRepository<'_>,
    session_ids: &[i64],
    reason: &'static str,
    emit_changed: &mut impl FnMut(i64, i64, &'static str),
) {
    for session_id in session_ids {
        let Ok(Some(project_id)) = repository.find_session_project_id(*session_id) else {
            continue;
        };
        emit_changed(project_id, *session_id, reason);
    }
}

/// 启动活跃时长心跳后台线程；应用 setup 阶段调用一次。
pub fn spawn_active_time_heartbeat(app_handle: AppHandle) {
    std::thread::spawn(move || run_active_time_heartbeat(app_handle));
}

struct HeartbeatTickContext<'a> {
    data_dir: &'a Path,
    antigravity_summaries_db: Option<&'a Path>,
    codex_home: Option<&'a Path>,
    antigravity_turn_sync: &'a mut AntigravityTuiTurnSync,
    tui_metrics_sync: &'a mut TuiSessionMetricsSync,
}

fn run_active_time_heartbeat(app_handle: AppHandle) {
    let Ok(data_dir) = redwhisk_data_dir(&app_handle) else {
        return;
    };
    let codex_home = resolve_codex_home();
    let antigravity_summaries_db = resolve_summaries_db_path(&data_dir);
    let mut antigravity_turn_sync = AntigravityTuiTurnSync::new();
    let mut tui_metrics_sync = TuiSessionMetricsSync::new();
    let mut context = HeartbeatTickContext {
        data_dir: &data_dir,
        antigravity_summaries_db: antigravity_summaries_db.as_deref(),
        codex_home: codex_home.as_deref(),
        antigravity_turn_sync: &mut antigravity_turn_sync,
        tui_metrics_sync: &mut tui_metrics_sync,
    };
    let mut previous = current_sample();
    loop {
        std::thread::sleep(ACTIVE_TIME_HEARTBEAT_INTERVAL);
        let current = current_sample();
        let active_ms = active_ms_between(previous, current);
        previous = current;
        let _ = rebind_tui_hook_listener_if_unlinked(&app_handle, &data_dir);
        let state = app_handle.try_state::<AppState>();
        let app_nap = state
            .as_ref()
            .map(|s| (&s.workflow_runtime, &s.agent_sessions, &s.app_nap_guard));
        run_active_time_heartbeat_tick_with_app_nap(
            &mut context,
            active_ms,
            current.wall_clock_ms,
            app_nap,
            |project_id, session_id, reason| {
                emit_agent_session_list_changed(&app_handle, project_id, session_id, reason);
            },
        );
    }
}

#[cfg(test)]
fn run_active_time_heartbeat_tick_in_data_dir(
    context: &mut HeartbeatTickContext<'_>,
    active_ms: i64,
    wall_clock_ms: i64,
    emit_changed: impl FnMut(i64, i64, &'static str),
) {
    run_active_time_heartbeat_tick_with_app_nap(
        context,
        active_ms,
        wall_clock_ms,
        None,
        emit_changed,
    );
}

fn run_active_time_heartbeat_tick_with_app_nap(
    context: &mut HeartbeatTickContext<'_>,
    active_ms: i64,
    wall_clock_ms: i64,
    app_nap: Option<(&WorkflowRuntimeManager, &AgentSessionRegistry, &AppNapGuard)>,
    mut emit_changed: impl FnMut(i64, i64, &'static str),
) {
    if !is_data_dir_initialized(context.data_dir) {
        if let Some((workflow_runtime, agent_sessions, app_nap_guard)) = app_nap {
            app_nap_guard.set_active(
                workflow_runtime.has_active_scripts()
                    || agent_sessions.has_any_pending_permissions(),
            );
        }
        return;
    }
    let Ok(database) = open_initialized(&DatabaseConfig::new(context.data_dir)) else {
        return;
    };
    let repository = AgentSessionRepository::new(&database.connection);
    // 挂起 / 墙钟跳变的间隔零写入：json 活跃时长只对「运行中且 Turn 在跑」的会话累加。
    // TUI 的 is_turn_running 由 hook 维护，不在这里累加墙钟。
    if active_ms > 0 {
        if let Err(error) = repository.accumulate_active_time_ms(active_ms, wall_clock_ms) {
            eprintln!("[agent_session] failed to persist active time heartbeat: {error:?}");
        }
    }
    let agy_changed = context.antigravity_turn_sync.sync_once(
        &repository,
        context.antigravity_summaries_db,
        wall_clock_ms,
    );
    emit_session_list_changed_for_ids(
        &repository,
        &agy_changed,
        "tui_hook_turn",
        &mut emit_changed,
    );
    match expire_recorded_silent_tui_hook_turns(&repository, wall_clock_ms) {
        Ok(expired) => emit_session_list_changed_for_ids(
            &repository,
            &expired,
            "tui_hook_turn",
            &mut emit_changed,
        ),
        Err(error) => {
            eprintln!("[agent_session] failed to expire silent TUI hook turns: {error:?}");
        }
    }
    // 同一循环内推进 TUI + Codex session log 用量同步；与 json 活跃时长按
    // `display_mode` 互斥（本路径只覆盖 tui）。失败静默跳过、不中断线程。
    // 进行中 turn 的时长每 tick 增长，但不产生结构化流事件；时长变了要主动
    // 通知列表刷新，否则详情会停在上一次 hook 事件看到的旧值。
    let duration_changed = context
        .tui_metrics_sync
        .sync_once(&repository, context.codex_home);
    emit_session_list_changed_for_ids(
        &repository,
        &duration_changed,
        "tui_processing_duration",
        &mut emit_changed,
    );
    reconcile_running_tui_attention_once(
        &database.connection,
        &repository,
        wall_clock_ms,
        &mut emit_changed,
    );
    if let Some((workflow_runtime, agent_sessions, app_nap_guard)) = app_nap {
        let active =
            has_active_app_nap_workload(&database.connection, workflow_runtime, agent_sessions);
        app_nap_guard.set_active(active);
    }
}

fn reconcile_running_tui_attention_once(
    connection: &rusqlite::Connection,
    repository: &AgentSessionRepository<'_>,
    wall_clock_ms: i64,
    emit_changed: &mut impl FnMut(i64, i64, &'static str),
) {
    let running_rows = match list_active_project_sessions_with_status(
        connection,
        Some(&AgentSessionStatus::Running),
    ) {
        Ok(rows) => rows,
        Err(error) => {
            eprintln!("[agent_session] failed to list running sessions for attention: {error}");
            return;
        }
    };
    for entry in running_rows {
        match AgentSessionService::reconcile_running_session_attention_for_repo(
            repository,
            &entry.row,
            wall_clock_ms,
        ) {
            Ok((_, true)) => emit_changed(
                entry.row.project_id,
                entry.row.session_id,
                "tui_attention_requested",
            ),
            Ok((_, false)) => {}
            Err(error) => {
                eprintln!(
                    "[agent_session] failed to inspect attention for session {}: {error:?}",
                    entry.row.session_id
                );
            }
        }
    }
}

fn current_sample() -> ActiveTimeSample {
    ActiveTimeSample {
        wall_clock_ms: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|elapsed| elapsed.as_millis() as i64)
            .unwrap_or_default(),
        monotonic: Instant::now(),
    }
}

#[cfg(test)]
#[path = "active_time_heartbeat_pool_tests.rs"]
mod pool_tests;

#[cfg(test)]
#[path = "active_time_heartbeat_pending_permission_tests.rs"]
mod pending_permission_tests;
