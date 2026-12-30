use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::{
    macos_sound_name, play_with_fallback, run_on_main_thread_with_result,
    unsupported_notification_sound_response,
};
use crate::types::errors::CommandErrorCode;
use crate::types::notification_sound::{
    NotificationSoundBackend, NotificationSoundUrgency, PlayNotificationSoundInput,
    PlayNotificationSoundResponse,
};

#[test]
fn macos_sound_name_maps_urgency_to_expected_system_names() {
    assert_eq!(macos_sound_name(NotificationSoundUrgency::Normal), "Glass");
    assert_eq!(macos_sound_name(NotificationSoundUrgency::Urgent), "Ping");
}

#[test]
fn play_with_fallback_returns_ns_sound_without_calling_system_sound_on_success() {
    let system_sound_called = AtomicBool::new(false);
    let mut captured_name = None;

    let response = play_with_fallback(
        NotificationSoundUrgency::Normal,
        |name| {
            captured_name = Some(name.to_string());
            true
        },
        || {
            system_sound_called.store(true, Ordering::SeqCst);
            true
        },
    );

    assert_eq!(captured_name.as_deref(), Some("Glass"));
    assert!(!system_sound_called.load(Ordering::SeqCst));
    assert_eq!(
        response,
        PlayNotificationSoundResponse {
            played: true,
            backend: NotificationSoundBackend::MacosNsSound,
        }
    );
}

#[test]
fn play_with_fallback_falls_back_to_system_sound_when_ns_sound_fails() {
    let system_sound_called = AtomicBool::new(false);
    let mut captured_name = None;

    let response = play_with_fallback(
        NotificationSoundUrgency::Urgent,
        |name| {
            captured_name = Some(name.to_string());
            false
        },
        || {
            system_sound_called.store(true, Ordering::SeqCst);
            true
        },
    );

    assert_eq!(captured_name.as_deref(), Some("Ping"));
    assert!(system_sound_called.load(Ordering::SeqCst));
    assert_eq!(
        response,
        PlayNotificationSoundResponse {
            played: true,
            backend: NotificationSoundBackend::MacosSystemSound,
        }
    );
}

#[test]
fn play_with_fallback_reports_unplayed_when_both_backends_fail() {
    let response = play_with_fallback(NotificationSoundUrgency::Normal, |_| false, || false);

    assert_eq!(
        response,
        PlayNotificationSoundResponse {
            played: false,
            backend: NotificationSoundBackend::MacosSystemSound,
        }
    );
}

#[test]
fn unsupported_response_reports_unplayed_unsupported_backend() {
    assert_eq!(
        unsupported_notification_sound_response(),
        PlayNotificationSoundResponse {
            played: false,
            backend: NotificationSoundBackend::Unsupported,
        }
    );
}

#[test]
fn play_notification_sound_succeeds_when_main_thread_dispatch_runs_task() {
    let response = run_on_main_thread_with_result(
        |callback| {
            callback();
            Ok(())
        },
        || play_with_fallback(NotificationSoundUrgency::Urgent, |_| true, || false),
    )
    .expect("main thread dispatch should return playback response");

    assert_eq!(
        response,
        PlayNotificationSoundResponse {
            played: true,
            backend: NotificationSoundBackend::MacosNsSound,
        }
    );
}

#[test]
fn play_notification_sound_returns_error_when_main_thread_dispatch_fails() {
    let err = run_on_main_thread_with_result(
        |_| Err("main thread unavailable".to_string()),
        || play_with_fallback(NotificationSoundUrgency::Normal, |_| true, || false),
    )
    .expect_err("dispatch failure must map to CommandError");

    assert_eq!(err.code, CommandErrorCode::UnknownCommandError);
    assert_eq!(err.reason.as_deref(), Some("notificationSoundPlayFailed"));
}

#[test]
fn play_notification_sound_returns_error_when_main_thread_callback_is_dropped() {
    let dropped_flag = Arc::new(AtomicBool::new(false));
    let err = run_on_main_thread_with_result(
        |callback| {
            dropped_flag.store(true, Ordering::SeqCst);
            drop(callback);
            Ok(())
        },
        || play_with_fallback(NotificationSoundUrgency::Normal, |_| true, || false),
    )
    .expect_err("dropped callback must map to CommandError");

    assert!(dropped_flag.load(Ordering::SeqCst));
    assert_eq!(err.code, CommandErrorCode::UnknownCommandError);
    assert_eq!(err.reason.as_deref(), Some("notificationSoundPlayFailed"));
}

#[test]
fn notification_sound_dtos_serialize_with_expected_wire_names() {
    let input: PlayNotificationSoundInput =
        serde_json::from_str(r#"{"urgency":"urgent"}"#).expect("deserialize input");
    assert_eq!(input.urgency, NotificationSoundUrgency::Urgent);

    let ns_sound_json = serde_json::to_string(&PlayNotificationSoundResponse {
        played: true,
        backend: NotificationSoundBackend::MacosNsSound,
    })
    .expect("serialize ns sound response");
    assert_eq!(
        ns_sound_json,
        r#"{"played":true,"backend":"macos_ns_sound"}"#
    );

    let sys_sound_json = serde_json::to_string(&PlayNotificationSoundResponse {
        played: true,
        backend: NotificationSoundBackend::MacosSystemSound,
    })
    .expect("serialize system sound response");
    assert_eq!(
        sys_sound_json,
        r#"{"played":true,"backend":"macos_system_sound"}"#
    );

    let unsupported_json = serde_json::to_string(&PlayNotificationSoundResponse {
        played: false,
        backend: NotificationSoundBackend::Unsupported,
    })
    .expect("serialize unsupported response");
    assert_eq!(
        unsupported_json,
        r#"{"played":false,"backend":"unsupported"}"#
    );
}
