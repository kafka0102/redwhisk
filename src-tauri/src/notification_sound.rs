use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::notification_sound::{
    NotificationSoundBackend, NotificationSoundUrgency, PlayNotificationSoundInput,
    PlayNotificationSoundResponse,
};

pub fn macos_sound_name(urgency: NotificationSoundUrgency) -> &'static str {
    match urgency {
        NotificationSoundUrgency::Normal => "Glass",
        NotificationSoundUrgency::Urgent => "Ping",
    }
}

pub fn play_with_fallback(
    urgency: NotificationSoundUrgency,
    ns_sound_fn: impl FnOnce(&str) -> bool,
    system_sound_fn: impl FnOnce() -> bool,
) -> PlayNotificationSoundResponse {
    let sound_name = macos_sound_name(urgency);
    if ns_sound_fn(sound_name) {
        return PlayNotificationSoundResponse {
            played: true,
            backend: NotificationSoundBackend::MacosNsSound,
        };
    }

    PlayNotificationSoundResponse {
        played: system_sound_fn(),
        backend: NotificationSoundBackend::MacosSystemSound,
    }
}

#[cfg(any(not(target_os = "macos"), test))]
pub(crate) fn unsupported_notification_sound_response() -> PlayNotificationSoundResponse {
    PlayNotificationSoundResponse {
        played: false,
        backend: NotificationSoundBackend::Unsupported,
    }
}

pub(crate) fn notification_sound_play_failed_error(message: &str) -> CommandError {
    CommandError::new(
        CommandErrorCode::UnknownCommandError,
        "Notification sound playback failed.",
    )
    .with_reason("notificationSoundPlayFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", message.to_string()))
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn run_on_main_thread_with_result<T, F>(
    dispatch: impl FnOnce(Box<dyn FnOnce() + Send>) -> Result<(), String>,
    task: F,
) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    dispatch(Box::new(move || {
        let _ = tx.send(task());
    }))
    .map_err(|message| notification_sound_play_failed_error(&message))?;
    rx.recv()
        .map_err(|_| notification_sound_play_failed_error("sound playback dropped"))
}

#[cfg(target_os = "macos")]
mod macos {
    use std::cell::RefCell;

    use objc2::rc::Retained;
    use objc2_app_kit::NSSound;
    use objc2_foundation::NSString;

    const SYSTEM_SOUND_ID_USER_PREFERRED_ALERT: u32 = 4096;

    #[link(name = "AudioToolbox", kind = "framework")]
    extern "C" {
        fn AudioServicesPlaySystemSound(in_system_sound_id: u32);
    }

    thread_local! {
        static ACTIVE_SOUND: RefCell<Option<Retained<NSSound>>> = const { RefCell::new(None) };
    }

    pub(super) fn play_ns_sound(name: &str) -> bool {
        let sound_name = NSString::from_str(name);
        let Some(sound) = NSSound::soundNamed(&sound_name) else {
            return false;
        };

        ACTIVE_SOUND.with(|slot| {
            if let Some(previous) = slot.borrow_mut().take() {
                let _ = previous.stop();
            }
            if sound.play() {
                *slot.borrow_mut() = Some(sound);
                true
            } else {
                false
            }
        })
    }

    pub(super) fn play_system_sound() -> bool {
        // SAFETY: AudioServicesPlaySystemSound is a thread-safe AudioToolbox C API
        // accepting a constant macOS system sound ID (kSystemSoundID_UserPreferredAlert).
        unsafe {
            AudioServicesPlaySystemSound(SYSTEM_SOUND_ID_USER_PREFERRED_ALERT);
        }
        true
    }
}

fn play_notification_sound_blocking(
    app: tauri::AppHandle,
    input: PlayNotificationSoundInput,
) -> Result<PlayNotificationSoundResponse, CommandError> {
    #[cfg(target_os = "macos")]
    {
        let urgency = input.urgency;
        run_on_main_thread_with_result(
            |callback| {
                app.run_on_main_thread(callback)
                    .map_err(|error| error.to_string())
            },
            move || play_with_fallback(urgency, macos::play_ns_sound, macos::play_system_sound),
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, input);
        Ok(unsupported_notification_sound_response())
    }
}

#[tauri::command]
pub async fn play_notification_sound(
    app: tauri::AppHandle,
    input: PlayNotificationSoundInput,
) -> Result<PlayNotificationSoundResponse, CommandError> {
    tauri::async_runtime::spawn_blocking(move || play_notification_sound_blocking(app, input))
        .await
        .unwrap_or_else(|_| Err(notification_sound_play_failed_error("sound task dropped")))
}

#[cfg(test)]
#[path = "notification_sound_tests.rs"]
mod tests;
