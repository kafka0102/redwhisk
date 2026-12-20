use std::cell::Cell;

use super::{
    dispatch_web_content_termination, recreate_main_window_error, reload_main_window_error,
    CrashRecoveryDecision, MainWindowRecoveryState, SavedWindowGeometry, WebContentCrashGuard,
};
use crate::types::errors::CommandErrorCode;

#[test]
fn crash_guard_auto_reloads_within_limit_and_circuit_breaks_afterward() {
    let mut guard = WebContentCrashGuard::new(60_000, 3);

    assert_eq!(
        guard.record_termination(1_000),
        CrashRecoveryDecision::AutoReload {
            attempt: 1,
            max_attempts: 3,
            window_ms: 60_000,
        }
    );
    assert_eq!(
        guard.record_termination(10_000),
        CrashRecoveryDecision::AutoReload {
            attempt: 2,
            max_attempts: 3,
            window_ms: 60_000,
        }
    );
    assert_eq!(
        guard.record_termination(20_000),
        CrashRecoveryDecision::AutoReload {
            attempt: 3,
            max_attempts: 3,
            window_ms: 60_000,
        }
    );
    assert_eq!(
        guard.record_termination(30_000),
        CrashRecoveryDecision::CircuitBroken {
            crashes_in_window: 4,
            max_attempts: 3,
            window_ms: 60_000,
        }
    );
}

#[test]
fn crash_guard_expires_old_events_outside_window_and_manual_reset_clears_state() {
    let mut guard = WebContentCrashGuard::new(60_000, 3);
    assert!(matches!(
        guard.record_termination(1_000),
        CrashRecoveryDecision::AutoReload { attempt: 1, .. }
    ));
    assert!(matches!(
        guard.record_termination(2_000),
        CrashRecoveryDecision::AutoReload { attempt: 2, .. }
    ));
    assert!(matches!(
        guard.record_termination(3_000),
        CrashRecoveryDecision::AutoReload { attempt: 3, .. }
    ));
    assert!(matches!(
        guard.record_termination(4_000),
        CrashRecoveryDecision::CircuitBroken { .. }
    ));

    // 冷却窗口过后重新计数
    assert_eq!(
        guard.record_termination(70_000),
        CrashRecoveryDecision::AutoReload {
            attempt: 1,
            max_attempts: 3,
            window_ms: 60_000,
        }
    );

    // 连续触发熔断后人工 reset 清零
    let _ = guard.record_termination(71_000);
    let _ = guard.record_termination(72_000);
    assert!(matches!(
        guard.record_termination(73_000),
        CrashRecoveryDecision::CircuitBroken { .. }
    ));
    guard.reset();
    assert_eq!(
        guard.record_termination(74_000),
        CrashRecoveryDecision::AutoReload {
            attempt: 1,
            max_attempts: 3,
            window_ms: 60_000,
        }
    );
}

#[test]
fn recovery_state_prevents_reentrant_recreate_and_isolates_window_guards() {
    let state = MainWindowRecoveryState::new();
    assert!(!state.is_recreating_main_window());
    assert!(state.begin_main_window_recreate());
    assert!(state.is_recreating_main_window());
    assert!(!state.begin_main_window_recreate());

    let geometry = SavedWindowGeometry {
        position: Some((10, 20)),
        size: Some((1200, 780)),
        maximized: false,
    };
    state.save_geometry(geometry);
    assert_eq!(state.take_saved_geometry(), Some(geometry));
    assert_eq!(state.take_saved_geometry(), None);

    state.finish_main_window_recreate();
    assert!(!state.is_recreating_main_window());
    assert!(state.begin_main_window_recreate());
    state.finish_main_window_recreate();

    // main 与 session-monitor 的熔断计数器相互隔离
    for t in [1_000, 2_000, 3_000] {
        assert!(matches!(
            state.record_web_content_termination("main", t),
            CrashRecoveryDecision::AutoReload { .. }
        ));
    }
    assert!(matches!(
        state.record_web_content_termination("main", 4_000),
        CrashRecoveryDecision::CircuitBroken { .. }
    ));
    assert_eq!(
        state.record_web_content_termination("session-monitor", 4_000),
        CrashRecoveryDecision::AutoReload {
            attempt: 1,
            max_attempts: 3,
            window_ms: 60_000,
        }
    );

    state.reset_crash_guard("main");
    assert_eq!(
        state.record_web_content_termination("main", 5_000),
        CrashRecoveryDecision::AutoReload {
            attempt: 1,
            max_attempts: 3,
            window_ms: 60_000,
        }
    );
}

#[test]
fn dispatch_handles_auto_reload_fallback_recreate_and_circuit_break_notification() {
    let state = MainWindowRecoveryState::new();
    let reload_calls = Cell::new(0);
    let fallback_calls = Cell::new(0);
    let notify_calls = Cell::new(0);

    // 第 1 次成功自动重载
    dispatch_web_content_termination(
        &state,
        "main",
        1_000,
        || {
            reload_calls.set(reload_calls.get() + 1);
            Ok(())
        },
        |_| fallback_calls.set(fallback_calls.get() + 1),
        |_, _, _| notify_calls.set(notify_calls.get() + 1),
    );
    assert_eq!(reload_calls.get(), 1);
    assert_eq!(fallback_calls.get(), 0);
    assert_eq!(notify_calls.get(), 0);

    // 第 2 次主窗口重载失败 -> 降级触发重建
    dispatch_web_content_termination(
        &state,
        "main",
        2_000,
        || {
            reload_calls.set(reload_calls.get() + 1);
            Err("reload failed".to_string())
        },
        |_| fallback_calls.set(fallback_calls.get() + 1),
        |_, _, _| notify_calls.set(notify_calls.get() + 1),
    );
    assert_eq!(reload_calls.get(), 2);
    assert_eq!(fallback_calls.get(), 1);
    assert_eq!(notify_calls.get(), 0);

    // 第 3 次重载成功；第 4 次触发熔断并通知而非继续自动刷新
    dispatch_web_content_termination(
        &state,
        "main",
        3_000,
        || {
            reload_calls.set(reload_calls.get() + 1);
            Ok(())
        },
        |_| fallback_calls.set(fallback_calls.get() + 1),
        |_, _, _| notify_calls.set(notify_calls.get() + 1),
    );
    dispatch_web_content_termination(
        &state,
        "main",
        4_000,
        || {
            reload_calls.set(reload_calls.get() + 1);
            Ok(())
        },
        |_| fallback_calls.set(fallback_calls.get() + 1),
        |_, _, _| notify_calls.set(notify_calls.get() + 1),
    );
    assert_eq!(reload_calls.get(), 3);
    assert_eq!(fallback_calls.get(), 1);
    assert_eq!(notify_calls.get(), 1);

    // 非主窗口重载失败不触发主窗口重建
    dispatch_web_content_termination(
        &state,
        "session-monitor",
        4_500,
        || Err("monitor reload failed".to_string()),
        |_| fallback_calls.set(fallback_calls.get() + 1),
        |_, _, _| notify_calls.set(notify_calls.get() + 1),
    );
    assert_eq!(fallback_calls.get(), 1);
}

#[test]
fn recovery_error_helpers_set_expected_codes_and_reasons() {
    let reload_err = reload_main_window_error("Failed to reload main window.", "boom");
    assert_eq!(reload_err.code, CommandErrorCode::UnknownCommandError);
    assert_eq!(reload_err.reason.as_deref(), Some("mainWindowReloadFailed"));

    let recreate_err = recreate_main_window_error("Failed to recreate main window.", "boom");
    assert_eq!(recreate_err.code, CommandErrorCode::UnknownCommandError);
    assert_eq!(
        recreate_err.reason.as_deref(),
        Some("mainWindowRecreateFailed")
    );
}
