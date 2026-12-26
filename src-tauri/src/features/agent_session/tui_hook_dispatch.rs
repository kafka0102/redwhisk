//! 本机 hook socket 的接受循环。业务判断只调用 ticket 01 的 resolve / apply。

use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::tui_hook_socket::{
    hook_event_name, parse_hook_line, run_hook_command, should_rebind_unlinked_socket,
    tui_hook_socket_path, HookCommandEnv, TuiHookChannel, TuiHookChannelStatus, TuiHookEnvelope,
    TuiHookListener, TuiHookSocketIdentity,
};
use super::tui_hook_turn::{
    apply_tui_hook_event, resolve_tui_hook_session, ResolvedTuiHookEvent, TuiHookCorrelation,
    TuiHookCorrelationFailure, TuiHookSource,
};
use crate::agent::agent_event_broadcaster::AGENT_SESSION_LIST_CHANGED_EVENT;
use crate::app_state::AppState;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::local_data_path::{redwhisk_data_dir, redwhisk_data_dir_from_home};

static UNMATCHED_TUI_HOOK_EVENTS: AtomicU64 = AtomicU64::new(0);
static TUI_HOOK_REBIND_COUNT: AtomicU64 = AtomicU64::new(0);
const MAX_TUI_HOOK_REBINDS: u64 = 8;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentSessionListChangedPayload {
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
}

/// 应用启动时绑定。成功返回本进程实际持有的 socket 身份，失败返回 `None`。
pub(crate) fn spawn_tui_hook_listener(app: AppHandle) -> Option<TuiHookSocketIdentity> {
    let Ok(data_dir) = redwhisk_data_dir(&app) else {
        return None;
    };
    let channel = TuiHookChannel::start(&tui_hook_socket_path(&data_dir));
    if channel.status() != TuiHookChannelStatus::Available {
        return None;
    }
    let listener = channel.into_listener()?;
    let identity = listener.identity();
    thread::spawn(move || serve(listener, app, data_dir));
    identity
}

/// 若本进程原本持有 socket 且磁盘路径已被意外摘链，则在次数上限内重绑恢复。
pub(super) fn rebind_tui_hook_listener_if_unlinked(
    app: &AppHandle,
    data_dir: &Path,
) -> Option<TuiHookSocketIdentity> {
    let state = app.try_state::<AppState>()?;
    if !state.tui_hook_channel_available() {
        return None;
    }
    let socket_path = tui_hook_socket_path(data_dir);
    if !should_rebind_unlinked_socket(&socket_path, state.tui_hook_socket_identity()) {
        return None;
    }
    if TUI_HOOK_REBIND_COUNT.load(Ordering::Relaxed) >= MAX_TUI_HOOK_REBINDS {
        return None;
    }
    let channel = TuiHookChannel::start(&socket_path);
    if channel.status() != TuiHookChannelStatus::Available {
        return None;
    }
    let listener = channel.into_listener()?;
    let identity = listener.identity();
    TUI_HOOK_REBIND_COUNT.fetch_add(1, Ordering::Relaxed);
    state.set_tui_hook_socket_identity(identity);
    let app_clone = app.clone();
    let data_dir_buf = data_dir.to_path_buf();
    thread::spawn(move || serve(listener, app_clone, data_dir_buf));
    identity
}

fn emit_agent_session_list_changed(
    app: &AppHandle,
    project_id: i64,
    session_id: i64,
    reason: &'static str,
) {
    let _ = app.emit(
        AGENT_SESSION_LIST_CHANGED_EVENT,
        AgentSessionListChangedPayload {
            project_id,
            session_id: Some(session_id),
            reason,
        },
    );
}

fn serve(listener: TuiHookListener, app: AppHandle, data_dir: PathBuf) {
    loop {
        let line = match listener.accept_next_line() {
            Ok(line) => line,
            Err(_) => {
                thread::sleep(Duration::from_millis(200));
                continue;
            }
        };
        if let Err(error) =
            handle_hook_line_in_data_dir(&data_dir, &line, |project_id, session_id, reason| {
                emit_agent_session_list_changed(&app, project_id, session_id, reason);
            })
        {
            eprintln!("[tui_hook] failed to handle hook event: {error}");
        }
    }
}

fn parse_valid_hook_line(line: &str) -> Option<(TuiHookSource, String, TuiHookEnvelope)> {
    let envelope = parse_hook_line(line)?;
    let source = source_from_name(&envelope.source)?;
    let event_name = hook_event_name(&envelope.payload)?;
    Some((source, event_name, envelope))
}

fn handle_hook_line_in_data_dir(
    data_dir: &Path,
    line: &str,
    emit_changed: impl FnOnce(i64, i64, &'static str),
) -> Result<(), String> {
    let Some((source, event_name, envelope)) = parse_valid_hook_line(line) else {
        return Ok(());
    };
    let database =
        DatabaseConfig::new(data_dir).open_or_migrate_with(|e| e.to_string(), |e| e.to_string())?;
    let repository = AgentSessionRepository::new(&database.connection);
    handle_valid_hook_event(&repository, source, &event_name, &envelope, emit_changed)
        .map_err(|e| e.to_string())
}

fn handle_valid_hook_event(
    repository: &AgentSessionRepository<'_>,
    source: TuiHookSource,
    event_name: &str,
    envelope: &TuiHookEnvelope,
    emit_changed: impl FnOnce(i64, i64, &'static str),
) -> rusqlite::Result<()> {
    let correlation = TuiHookCorrelation {
        redwhisk_session_id: parse_session_id(envelope.session_id.as_deref()),
        agent_kind: envelope.agent_kind.as_deref().and_then(source_from_name),
        payload: envelope.payload.clone(),
    };
    match resolve_tui_hook_session(repository, &correlation)? {
        Ok(session_id) => apply_resolved(
            repository,
            session_id,
            source,
            event_name,
            envelope,
            emit_changed,
        ),
        Err(TuiHookCorrelationFailure::Unmatched) => {
            UNMATCHED_TUI_HOOK_EVENTS.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }
    }
}

fn apply_resolved(
    repository: &AgentSessionRepository<'_>,
    session_id: i64,
    source: TuiHookSource,
    event_name: &str,
    envelope: &TuiHookEnvelope,
    emit_changed: impl FnOnce(i64, i64, &'static str),
) -> rusqlite::Result<()> {
    let outcome = apply_tui_hook_event(
        repository,
        &ResolvedTuiHookEvent {
            session_id,
            source,
            event_name: event_name.to_string(),
            payload: envelope.payload.clone(),
        },
        now_ms(),
    )?;
    let Some(reason) = outcome.list_changed_reason else {
        return Ok(());
    };
    let Some(project_id) = repository.find_session_project_id(session_id)? else {
        return Ok(());
    };
    emit_changed(project_id, session_id, reason);
    Ok(())
}

fn source_from_name(name: &str) -> Option<TuiHookSource> {
    match name {
        "codex" => Some(TuiHookSource::Codex),
        "grok" => Some(TuiHookSource::Grok),
        "antigravity" => Some(TuiHookSource::Antigravity),
        _ => None,
    }
}

fn parse_session_id(value: Option<&str>) -> Option<i64> {
    value?.parse().ok()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

/// `redwhisk hook --source codex|grok|antigravity`。socket 拒绝时 exit 0，
/// `antigravity` 输出 `{}`，其它 stdout 为空。
pub fn run_tui_hook_command_from_process() -> i32 {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let source = source_flag(&args).unwrap_or("");
    let mut stdin = String::new();
    let _ = io::stdin().read_to_string(&mut stdin);
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default();
    let socket = tui_hook_socket_path(&redwhisk_data_dir_from_home(home));
    let env = HookCommandEnv {
        session_id: std::env::var("REDWHISK_SESSION_ID").ok(),
        agent_kind: std::env::var("REDWHISK_AGENT_KIND").ok(),
    };
    let output = run_hook_command(source, &stdin, &socket, &env);
    let _ = io::stdout().write_all(output.stdout.as_bytes());
    output.exit_code
}

fn source_flag(args: &[String]) -> Option<&str> {
    args.iter().enumerate().find_map(|(index, arg)| {
        if let Some(value) = arg.strip_prefix("--source=") {
            return Some(value);
        }
        if arg == "--source" {
            return args.get(index + 1).map(String::as_str);
        }
        None
    })
}

#[cfg(test)]
#[path = "tui_hook_dispatch_pool_tests.rs"]
mod pool_tests;
