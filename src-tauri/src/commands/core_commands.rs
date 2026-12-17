use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::app_state::AppState;
use crate::local_data_service::{initialize_shared_local_data, LocalDataService};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::local_data::LocalDataStatus;
use tauri_plugin_clipboard_manager::ClipboardExt;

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
    local_data: Arc<Mutex<LocalDataService>>,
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

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::{
        clipboard_command_error, initialize_local_data_with_shared, CommandError, CommandErrorCode,
    };
    use crate::local_data_service::LocalDataService;

    #[test]
    fn initialize_local_data_with_shared_reuses_cache_and_rejects_poisoned_lock() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let shared = Arc::new(Mutex::new(LocalDataService::new()));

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

        let poisoned = Arc::new(Mutex::new(LocalDataService::new()));
        let poisoned_clone = Arc::clone(&poisoned);
        let _ = std::thread::spawn(move || {
            let _guard = poisoned_clone.lock().expect("lock to poison");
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
}
