//! Codex 会话空闲休眠判定与运行时覆盖态快照采集辅助。

use std::sync::Mutex;

use super::session::SessionState;
use crate::agent::session_handle::HibernatedRuntimeSnapshot;

pub(super) fn is_idle_for_hibernation(state: &Mutex<SessionState>) -> bool {
    state.lock().is_ok_and(|guard| {
        guard.current_turn_id.is_none()
            && guard.pending_permissions.is_empty()
            && guard.active_child_turns.is_empty()
    })
}

pub(super) fn pending_permission_count(state: &Mutex<SessionState>) -> usize {
    state
        .lock()
        .map(|guard| guard.pending_permissions.len())
        .unwrap_or(0)
}

pub(super) fn hibernation_snapshot(state: &Mutex<SessionState>) -> HibernatedRuntimeSnapshot {
    state
        .lock()
        .map(|guard| HibernatedRuntimeSnapshot {
            mode_id: Some(guard.current_mode.id().into()),
            model: guard.model.clone(),
            effort: guard.effort.clone(),
            last_known_cwd: guard.last_known_cwd.clone(),
        })
        .unwrap_or_default()
}
