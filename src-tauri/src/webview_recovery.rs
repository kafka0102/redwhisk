use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::app_menu::{self, AppMenuAction};
use crate::app_state::AppState;
use crate::logging;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::webview_recovery::ReloadMainWindowMode;
use crate::MAIN_WINDOW_LABEL;

pub const WEB_CONTENT_CRASH_WINDOW_MS: u64 = 60_000;
pub const WEB_CONTENT_MAX_AUTO_RELOADS: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CrashRecoveryDecision {
    AutoReload {
        attempt: usize,
        max_attempts: usize,
        window_ms: u64,
    },
    CircuitBroken {
        crashes_in_window: usize,
        max_attempts: usize,
        window_ms: u64,
    },
}

/// 单个 WebView 渲染进程终止熔断器：在时间窗口内限制自动重载次数，防止崩溃死循环。
#[derive(Debug, Clone)]
pub struct WebContentCrashGuard {
    window_ms: u64,
    max_auto_reloads: usize,
    timestamps_ms: VecDeque<u64>,
}

impl Default for WebContentCrashGuard {
    fn default() -> Self {
        Self::new(WEB_CONTENT_CRASH_WINDOW_MS, WEB_CONTENT_MAX_AUTO_RELOADS)
    }
}

impl WebContentCrashGuard {
    pub fn new(window_ms: u64, max_auto_reloads: usize) -> Self {
        Self {
            window_ms,
            max_auto_reloads,
            timestamps_ms: VecDeque::new(),
        }
    }

    /// 记录一次渲染进程终止事件，并判定应自动重载还是熔断告警。
    pub fn record_termination(&mut self, now_ms: u64) -> CrashRecoveryDecision {
        while let Some(&oldest) = self.timestamps_ms.front() {
            if now_ms.saturating_sub(oldest) > self.window_ms {
                self.timestamps_ms.pop_front();
            } else {
                break;
            }
        }
        self.timestamps_ms.push_back(now_ms);
        let crashes_in_window = self.timestamps_ms.len();
        if crashes_in_window <= self.max_auto_reloads {
            CrashRecoveryDecision::AutoReload {
                attempt: crashes_in_window,
                max_attempts: self.max_auto_reloads,
                window_ms: self.window_ms,
            }
        } else {
            CrashRecoveryDecision::CircuitBroken {
                crashes_in_window,
                max_attempts: self.max_auto_reloads,
                window_ms: self.window_ms,
            }
        }
    }

    /// 人工触发重载或重置窗口后清空失败计数。
    pub fn reset(&mut self) {
        self.timestamps_ms.clear();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SavedWindowGeometry {
    pub position: Option<(i32, i32)>,
    pub size: Option<(u32, u32)>,
    pub maximized: bool,
}

/// 主窗口重建与各 WebView 崩溃熔断的共享运行期状态。
#[derive(Default)]
pub struct MainWindowRecoveryState {
    recreating_main_window: AtomicBool,
    saved_geometry: Mutex<Option<SavedWindowGeometry>>,
    crash_guards: Mutex<HashMap<String, WebContentCrashGuard>>,
}

impl MainWindowRecoveryState {
    pub fn new() -> Self {
        Self::default()
    }

    /// 原子进入主窗口重建保护期；已在重建中则返回 `false` 以防重入。
    pub fn begin_main_window_recreate(&self) -> bool {
        self.recreating_main_window
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    pub fn finish_main_window_recreate(&self) {
        self.recreating_main_window.store(false, Ordering::Release);
    }

    pub fn is_recreating_main_window(&self) -> bool {
        self.recreating_main_window.load(Ordering::Acquire)
    }

    pub fn save_geometry(&self, geometry: SavedWindowGeometry) {
        if let Ok(mut guard) = self.saved_geometry.lock() {
            *guard = Some(geometry);
        }
    }

    pub fn take_saved_geometry(&self) -> Option<SavedWindowGeometry> {
        self.saved_geometry
            .lock()
            .ok()
            .and_then(|mut guard| guard.take())
    }

    pub fn record_web_content_termination(
        &self,
        window_label: &str,
        now_ms: u64,
    ) -> CrashRecoveryDecision {
        let mut guard = self
            .crash_guards
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard
            .entry(window_label.to_string())
            .or_default()
            .record_termination(now_ms)
    }

    pub fn reset_crash_guard(&self, window_label: &str) {
        if let Ok(mut guard) = self.crash_guards.lock() {
            if let Some(crash_guard) = guard.get_mut(window_label) {
                crash_guard.reset();
            }
        }
    }
}

struct RecreateGuard<'a>(&'a MainWindowRecoveryState);

impl Drop for RecreateGuard<'_> {
    fn drop(&mut self) {
        self.0.finish_main_window_recreate();
    }
}

pub(crate) fn current_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn reload_main_window_error(message: &str, cause: impl Into<String>) -> CommandError {
    CommandError::new(CommandErrorCode::UnknownCommandError, message)
        .with_reason("mainWindowReloadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", cause.into()))
}

pub(crate) fn recreate_main_window_error(message: &str, cause: impl Into<String>) -> CommandError {
    CommandError::new(CommandErrorCode::UnknownCommandError, message)
        .with_reason("mainWindowRecreateFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", cause.into()))
}

/// 触发主窗口前端重载；若重载失败或窗口不存在，自动降级为主窗口重建并保留后端运行态。
pub fn reload_main_window(
    app: &AppHandle,
    source: &str,
) -> Result<ReloadMainWindowMode, CommandError> {
    if let Some(state) = app.try_state::<AppState>() {
        state.webview_recovery.reset_crash_guard(MAIN_WINDOW_LABEL);
    }
    logging::info_kv(
        "webview_reload",
        "reloading main webview",
        &[("source", source), ("windowLabel", MAIN_WINDOW_LABEL)],
    );

    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        match window.reload() {
            Ok(()) => return Ok(ReloadMainWindowMode::Reload),
            Err(error) => {
                let cause = error.to_string();
                logging::error_kv(
                    "webview_reload",
                    "main webview reload failed; falling back to window recreate",
                    &[
                        ("source", source),
                        ("windowLabel", MAIN_WINDOW_LABEL),
                        ("error", cause.as_str()),
                    ],
                );
                request_main_window_recreate(app, "reload_failed_fallback").map_err(|_| {
                    reload_main_window_error("Failed to reload main window.", cause)
                })?;
                return Ok(ReloadMainWindowMode::Recreate);
            }
        }
    }

    request_main_window_recreate(app, source)?;
    Ok(ReloadMainWindowMode::Recreate)
}

/// 请求销毁并重建主窗口；期间 `AppState` 保护期阻止销毁事件杀掉后台 Agent 与终端进程。
pub fn request_main_window_recreate(app: &AppHandle, source: &str) -> Result<(), CommandError> {
    let Some(state) = app.try_state::<AppState>() else {
        return Err(recreate_main_window_error(
            "Failed to recreate main window.",
            "AppState is unavailable",
        ));
    };

    state.webview_recovery.reset_crash_guard(MAIN_WINDOW_LABEL);
    if !state.webview_recovery.begin_main_window_recreate() {
        logging::info_kv(
            "webview_recreate",
            "main window recreate already in progress",
            &[("source", source)],
        );
        return Ok(());
    }

    logging::info_kv(
        "webview_recreate",
        "recreating main window while preserving backend runtimes",
        &[("source", source), ("windowLabel", MAIN_WINDOW_LABEL)],
    );

    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let geometry = SavedWindowGeometry {
            position: window.outer_position().ok().map(|p| (p.x, p.y)),
            size: window.inner_size().ok().map(|s| (s.width, s.height)),
            maximized: window.is_maximized().unwrap_or(false),
        };
        state.webview_recovery.save_geometry(geometry);

        if let Err(error) = window.destroy() {
            state.webview_recovery.finish_main_window_recreate();
            let cause = error.to_string();
            logging::error_kv(
                "webview_recreate",
                "failed to destroy main window during recreate",
                &[
                    ("source", source),
                    ("windowLabel", MAIN_WINDOW_LABEL),
                    ("error", cause.as_str()),
                ],
            );
            return Err(recreate_main_window_error(
                "Failed to recreate main window.",
                cause,
            ));
        }
        return Ok(());
    }

    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || spawn_recreated_main_window(&app_handle));
    Ok(())
}

/// 在主窗口 `WindowEvent::Destroyed` 回调中调度后台线程重建窗口，避开事件回调借用冲突。
pub fn handle_main_window_destroyed_for_recreate(app: &AppHandle) {
    let should_recreate = app
        .try_state::<AppState>()
        .is_some_and(|state| state.webview_recovery.is_recreating_main_window());
    if !should_recreate {
        return;
    }
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || spawn_recreated_main_window(&app_handle));
}

fn spawn_recreated_main_window(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let _guard = RecreateGuard(&state.webview_recovery);
    let geometry = state.webview_recovery.take_saved_geometry();
    let Some(config) = app.config().app.windows.first().cloned() else {
        logging::error_kv(
            "webview_recreate",
            "missing main window config during recreate",
            &[("windowLabel", MAIN_WINDOW_LABEL)],
        );
        return;
    };

    let builder = match WebviewWindowBuilder::from_config(app, &config) {
        Ok(builder) => builder,
        Err(error) => {
            let cause = error.to_string();
            logging::error_kv(
                "webview_recreate",
                "failed to configure recreated main window",
                &[
                    ("windowLabel", MAIN_WINDOW_LABEL),
                    ("error", cause.as_str()),
                ],
            );
            return;
        }
    };

    let window = match builder.build() {
        Ok(window) => window,
        Err(error) => {
            let cause = error.to_string();
            logging::error_kv(
                "webview_recreate",
                "failed to build recreated main window",
                &[
                    ("windowLabel", MAIN_WINDOW_LABEL),
                    ("error", cause.as_str()),
                ],
            );
            return;
        }
    };

    if let Err(error) = window.set_resizable(true) {
        let cause = error.to_string();
        logging::error_kv(
            "webview_recreate",
            "failed to restore resizable flag on recreated main window",
            &[
                ("windowLabel", MAIN_WINDOW_LABEL),
                ("error", cause.as_str()),
            ],
        );
    }

    if let Some(saved) = geometry {
        if saved.maximized {
            let _ = window.maximize();
        } else {
            if let Some((width, height)) = saved.size {
                let _ = window.set_size(PhysicalSize::new(width, height));
            }
            if let Some((x, y)) = saved.position {
                let _ = window.set_position(PhysicalPosition::new(x, y));
            }
        }
    }

    let _ = window.show();
    let _ = window.set_focus();
    logging::info_kv(
        "webview_recreate",
        "recreated main window successfully",
        &[("windowLabel", MAIN_WINDOW_LABEL)],
    );
}

/// 分发原生菜单栏触发的界面恢复动作。
pub fn handle_menu_event(app: &AppHandle, menu_id: &str) {
    let Some(action) = app_menu::classify_menu_action(menu_id) else {
        return;
    };
    let result = match action {
        AppMenuAction::ReloadInterface => reload_main_window(app, "native_menu").map(|_| ()),
        AppMenuAction::RecreateMainWindow => request_main_window_recreate(app, "native_menu"),
    };
    if let Err(error) = result {
        logging::error_kv(
            "webview_menu_action",
            "native menu recovery action failed",
            &[("menuId", menu_id), ("error", error.message.as_str())],
        );
    }
}

pub(crate) fn dispatch_web_content_termination<FReload, FFallbackRecreate, FNotify>(
    state: &MainWindowRecoveryState,
    window_label: &str,
    now_ms: u64,
    reload: FReload,
    fallback_recreate: FFallbackRecreate,
    notify_circuit_broken: FNotify,
) -> CrashRecoveryDecision
where
    FReload: FnOnce() -> Result<(), String>,
    FFallbackRecreate: FnOnce(&str),
    FNotify: FnOnce(usize, usize, u64),
{
    let decision = state.record_web_content_termination(window_label, now_ms);
    match decision {
        CrashRecoveryDecision::AutoReload {
            attempt,
            max_attempts,
            window_ms,
        } => {
            let attempt_s = attempt.to_string();
            let max_s = max_attempts.to_string();
            let window_s = window_ms.to_string();
            logging::error_kv(
                "webview_content_process_terminated",
                "web content process terminated; attempting automatic reload",
                &[
                    ("windowLabel", window_label),
                    ("attempt", &attempt_s),
                    ("maxAttempts", &max_s),
                    ("windowMs", &window_s),
                ],
            );
            if let Err(error) = reload() {
                logging::error_kv(
                    "webview_content_process_terminated",
                    "automatic reload failed after renderer termination",
                    &[("windowLabel", window_label), ("error", error.as_str())],
                );
                if window_label == MAIN_WINDOW_LABEL {
                    fallback_recreate(&error);
                }
            }
        }
        CrashRecoveryDecision::CircuitBroken {
            crashes_in_window,
            max_attempts,
            window_ms,
        } => {
            let count_s = crashes_in_window.to_string();
            let max_s = max_attempts.to_string();
            let window_s = window_ms.to_string();
            logging::error_kv(
                "webview_content_process_terminated",
                "automatic reload paused after repeated terminations",
                &[
                    ("windowLabel", window_label),
                    ("crashesInWindow", &count_s),
                    ("maxAttempts", &max_s),
                    ("windowMs", &window_s),
                ],
            );
            notify_circuit_broken(crashes_in_window, max_attempts, window_ms);
        }
    }
    decision
}

/// 监听 macOS WKWebView `webViewWebContentProcessDidTerminate` 回调并执行熔断保护的自动重载。
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn handle_web_content_process_terminate(webview: &tauri::Webview) {
    let app = webview.app_handle();
    let label = webview.label().to_string();
    let Some(state) = app.try_state::<AppState>() else {
        let _ = webview.reload();
        return;
    };

    dispatch_web_content_termination(
        &state.webview_recovery,
        &label,
        current_epoch_ms(),
        || webview.reload().map_err(|error| error.to_string()),
        |_| {
            let _ = request_main_window_recreate(app, "web_content_terminated_reload_failed");
        },
        |crashes, max_attempts, window_ms| {
            let seconds = window_ms / 1000;
            let message = format!(
                "The RedWhisk renderer crashed {crashes} times within {seconds}s (auto-reload limit: {max_attempts}). Automatic reloading has been paused. Background agent sessions and terminals are still running. Use View -> Reload Interface or View -> Reset Window to recover."
            );
            app.dialog()
                .message(message)
                .title("RedWhisk Renderer Crashed")
                .kind(MessageDialogKind::Warning)
                .show(|_| {});
        },
    );
}

#[cfg(test)]
#[path = "webview_recovery_tests.rs"]
mod tests;
