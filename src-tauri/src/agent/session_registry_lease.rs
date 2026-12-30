//! 在途借用租约与防淘汰 pin 守卫（`session_registry` 私有子模块）。

use std::ops::Deref;
use std::sync::Arc;
use std::time::Instant;

use super::AgentSessionStore;
use crate::agent::session_handle::AgentSessionHandle;

/// 阻止休眠回收器在持有期内淘汰目标会话的 RAII 守卫。
pub struct SessionPinGuard {
    pub(super) store: Arc<AgentSessionStore>,
    pub(super) session_id: i64,
}

impl Drop for SessionPinGuard {
    fn drop(&mut self) {
        // 严格保持 sessions -> pins 锁序：释放时刷新活跃时间再降引用。
        let _sessions = self.store.sessions.lock();
        if let Ok(mut guard) = _sessions {
            if let Some(entry) = guard.get_mut(&self.session_id) {
                entry.last_active_at = Instant::now();
            }
            self.store.pins.unpin(self.session_id);
        } else {
            self.store.pins.unpin(self.session_id);
        }
    }
}

/// 在途句柄借用租约：持有期间阻止休眠回收器淘汰目标会话。
pub struct SessionLease {
    pub(super) _pin: SessionPinGuard,
    pub(super) handle: Arc<dyn AgentSessionHandle>,
}

impl SessionLease {
    pub fn handle(&self) -> &Arc<dyn AgentSessionHandle> {
        &self.handle
    }
}

impl Deref for SessionLease {
    type Target = dyn AgentSessionHandle;

    fn deref(&self) -> &Self::Target {
        self.handle.as_ref()
    }
}
