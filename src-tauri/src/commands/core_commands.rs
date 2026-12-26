use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use crate::app_state::AppState;
use crate::local_data_service::{initialize_shared_local_data, LocalDataService};
use crate::logging;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::local_data::LocalDataStatus;
use crate::types::webview_recovery::{
    ReloadMainWindowInput, ReloadMainWindowMode, ReloadMainWindowResponse, ReportFrontendErrorInput,
};
use crate::webview_recovery;
use tauri_plugin_clipboard_manager::ClipboardExt;

const MAX_FRONTEND_ERROR_FIELD_CHARS: usize = 4_000;

fn local_data_init_error(message: impl Into<String>) -> CommandError {
    CommandError::new(
        CommandErrorCode::LocalDataInitializationFailed,
        "Local data initialization failed.",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", message.into()))
}

fn local_data_lock_error() -> CommandError {
    local_data_init_error("local_data mutex poisoned")
}

pub(crate) async fn initialize_local_data_with_shared(
    local_data: Arc<RwLock<LocalDataService>>,
    data_dir: PathBuf,
) -> Result<LocalDataStatus, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        initialize_shared_local_data(&local_data, &data_dir, local_data_lock_error)
    })
    .await
    .map_err(|error| local_data_init_error(error.to_string()))?
}

#[tauri::command]
pub async fn initialize_local_data(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<LocalDataStatus, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(&app)
        .map_err(|error| local_data_init_error(error.to_string()))?;

    // 开库 + 迁移是阻塞 IO，必须离开 async 运行时线程；新窗口冷启动时若堵在这里，
    // 会与其它 command 争用运行时，放大「正在打开项目…」空态时间。
    initialize_local_data_with_shared(state.local_data.clone(), data_dir).await
}

/// 写入系统剪贴板纯文本。
///
/// macOS 的 `NSPasteboard.clearContents` 会进 `_NSPasteboardDeclareTypes`。
/// 插件的 async command 跑在 tokio worker 上，和主线程的 WebKit 剪贴板并发改
/// owner 表，会在 `objc_retain` 里崩。这里在 macOS 上把写入切回主线程。
/// Linux 不能在主线程写剪贴板，否则可能死锁，所以仍在调用线程写。
#[tauri::command]
pub async fn write_clipboard_text(app: tauri::AppHandle, text: String) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || write_clipboard_text_blocking(app, text))
        .await
        .unwrap_or_else(|_| Err(clipboard_command_error("clipboard task dropped")))
}

fn write_clipboard_text_blocking(app: tauri::AppHandle, text: String) -> Result<(), CommandError> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let app_for_main = app.clone();
        app.run_on_main_thread(move || {
            let outcome = app_for_main
                .clipboard()
                .write_text(text)
                .map_err(|error| error.to_string());
            let _ = tx.send(outcome);
        })
        .map_err(|error| clipboard_command_error(&error.to_string()))?;
        return match rx.recv() {
            Ok(Ok(())) => Ok(()),
            Ok(Err(message)) => Err(clipboard_command_error(&message)),
            Err(_) => Err(clipboard_command_error("clipboard write dropped")),
        };
    }
    #[cfg(not(target_os = "macos"))]
    {
        app.clipboard()
            .write_text(text)
            .map_err(|error| clipboard_command_error(&error.to_string()))
    }
}

fn clipboard_command_error(message: &str) -> CommandError {
    CommandError::new(
        CommandErrorCode::UnknownCommandError,
        "Clipboard write failed.",
    )
    .with_reason("clipboardWriteFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", message.to_string()))
}

fn frontend_error_message_empty_error() -> CommandError {
    CommandError::new(
        CommandErrorCode::UnknownCommandError,
        "Frontend error message cannot be empty.",
    )
    .with_reason("frontendErrorMessageEmpty")
}

fn truncate_utf8_chars(value: &str, max_chars: usize) -> String {
    let mut chars = value.chars();
    let truncated: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{truncated}...[truncated]")
    } else {
        truncated
    }
}

pub(crate) fn record_frontend_error_input(
    input: ReportFrontendErrorInput,
) -> Result<(), CommandError> {
    let message = input.message.trim();
    if message.is_empty() {
        return Err(frontend_error_message_empty_error());
    }
    let surface = truncate_utf8_chars(input.surface.trim(), 128);
    let truncated_message = truncate_utf8_chars(message, MAX_FRONTEND_ERROR_FIELD_CHARS);
    let stack = input
        .stack
        .as_deref()
        .map(|s| truncate_utf8_chars(s.trim(), MAX_FRONTEND_ERROR_FIELD_CHARS))
        .filter(|s| !s.is_empty());
    let component_stack = input
        .component_stack
        .as_deref()
        .map(|s| truncate_utf8_chars(s.trim(), MAX_FRONTEND_ERROR_FIELD_CHARS))
        .filter(|s| !s.is_empty());

    let mut fields: Vec<(&str, &str)> = vec![("surface", &surface)];
    if let Some(ref stack_text) = stack {
        fields.push(("stack", stack_text));
    }
    if let Some(ref component_stack_text) = component_stack {
        fields.push(("componentStack", component_stack_text));
    }
    logging::error_kv("frontend_render_error", &truncated_message, &fields);
    Ok(())
}

/// 触发主窗口前端重载或兜底重建（保留后台 Agent 会话与项目终端）。
#[tauri::command]
pub async fn reload_main_window(
    app: tauri::AppHandle,
    input: ReloadMainWindowInput,
) -> Result<ReloadMainWindowResponse, CommandError> {
    match input.mode {
        ReloadMainWindowMode::Reload => {
            let action = webview_recovery::reload_main_window(&app, "frontend_command")?;
            Ok(ReloadMainWindowResponse { action })
        }
        ReloadMainWindowMode::Recreate => {
            webview_recovery::request_main_window_recreate(&app, "frontend_command")?;
            Ok(ReloadMainWindowResponse {
                action: ReloadMainWindowMode::Recreate,
            })
        }
    }
}

/// 记录前端顶层 ErrorBoundary 捕获的渲染错误上下文到后端错误日志。
#[tauri::command]
pub async fn report_frontend_error(input: ReportFrontendErrorInput) -> Result<(), CommandError> {
    record_frontend_error_input(input)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, RwLock};

    use super::{
        clipboard_command_error, initialize_local_data_with_shared, CommandError, CommandErrorCode,
    };
    use crate::local_data_service::LocalDataService;

    #[test]
    fn initialize_local_data_with_shared_reuses_cache_and_rejects_poisoned_lock() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let shared = Arc::new(RwLock::new(LocalDataService::new()));

        let first = tauri::async_runtime::block_on(initialize_local_data_with_shared(
            Arc::clone(&shared),
            temp_dir.path().to_path_buf(),
        ))
        .expect("first initialize_local_data_with_shared");
        assert!(!first.applied_versions.is_empty());

        let second = tauri::async_runtime::block_on(initialize_local_data_with_shared(
            Arc::clone(&shared),
            temp_dir.path().to_path_buf(),
        ))
        .expect("second initialize_local_data_with_shared hits cache");
        assert_eq!(second, first);

        let poisoned = Arc::new(RwLock::new(LocalDataService::new()));
        let poisoned_clone = Arc::clone(&poisoned);
        let _ = std::thread::spawn(move || {
            let _guard = poisoned_clone.write().expect("lock to poison");
            panic!("intentional poison");
        })
        .join();

        let err = tauri::async_runtime::block_on(initialize_local_data_with_shared(
            poisoned,
            temp_dir.path().to_path_buf(),
        ))
        .expect_err("poisoned lock should return CommandError");
        assert_eq!(err.code, CommandErrorCode::LocalDataInitializationFailed);
        assert_eq!(err.message, "Local data initialization failed.");
        assert_eq!(err.reason, None);
    }

    #[test]
    fn write_clipboard_text_rejects_pasteboard_error() {
        let result: Result<(), CommandError> = Err(clipboard_command_error(
            "NSPasteboard#writeObjects: returned false",
        ));
        let error = result.expect_err("write_clipboard_text");
        assert_eq!(error.code, CommandErrorCode::UnknownCommandError);
        assert_eq!(error.reason.as_deref(), Some("clipboardWriteFailed"));
        assert_eq!(error.message, "Clipboard write failed.");
    }

    #[test]
    fn reload_main_window_error_maps_to_expected_reason() {
        let result: Result<(), CommandError> =
            Err(super::webview_recovery::reload_main_window_error(
                "Failed to reload main window.",
                "io",
            ));
        let error = result.expect_err("reload_main_window");
        assert_eq!(error.code, CommandErrorCode::UnknownCommandError);
        assert_eq!(error.reason.as_deref(), Some("mainWindowReloadFailed"));
    }

    #[test]
    fn report_frontend_error_rejects_empty_message_and_truncates_utf8_safely() {
        let empty = super::record_frontend_error_input(super::ReportFrontendErrorInput {
            surface: "main".to_string(),
            message: "   ".to_string(),
            stack: None,
            component_stack: None,
        })
        .expect_err("report_frontend_error");
        assert_eq!(empty.code, CommandErrorCode::UnknownCommandError);
        assert_eq!(empty.reason.as_deref(), Some("frontendErrorMessageEmpty"));

        let long_utf8 = "x".repeat(4_500);
        let truncated = super::truncate_utf8_chars(&long_utf8, 4_000);
        assert!(truncated.ends_with("...[truncated]"));
        assert_eq!(truncated.chars().count(), 4_000 + "...[truncated]".len());

        super::record_frontend_error_input(super::ReportFrontendErrorInput {
            surface: "main".to_string(),
            message: "render failed".to_string(),
            stack: Some("Error: boom".to_string()),
            component_stack: Some("at App".to_string()),
        })
        .expect("valid frontend error should be accepted");
    }
}
