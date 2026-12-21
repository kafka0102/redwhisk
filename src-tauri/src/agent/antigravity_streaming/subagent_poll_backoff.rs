//! Antigravity 子智能体轮询退避与变化判定纯辅助函数。

use std::time::Duration;

const SUBAGENT_POLL_BACKOFF_MULTIPLIER: u32 = 2;
const SUBAGENT_UNCHANGED_POLLS_BEFORE_BACKOFF: u8 = 2;

/// 轮询间隔退避状态：连续无变化时退避至 2 倍间隔（默认 500ms -> 1000ms），唤醒或变化时立即恢复。
#[derive(Debug)]
pub(in crate::agent::antigravity_streaming) struct PollBackoff {
    base_interval: Duration,
    max_interval: Duration,
    unchanged_polls: u8,
}

impl PollBackoff {
    pub(in crate::agent::antigravity_streaming) fn new(base_interval: Duration) -> Self {
        Self {
            base_interval,
            max_interval: base_interval.saturating_mul(SUBAGENT_POLL_BACKOFF_MULTIPLIER),
            unchanged_polls: 0,
        }
    }

    pub(in crate::agent::antigravity_streaming) fn current_interval(&self) -> Duration {
        if self.unchanged_polls >= SUBAGENT_UNCHANGED_POLLS_BEFORE_BACKOFF {
            self.max_interval
        } else {
            self.base_interval
        }
    }

    pub(in crate::agent::antigravity_streaming) fn reset(&mut self) {
        self.unchanged_polls = 0;
    }

    pub(in crate::agent::antigravity_streaming) fn record_scan(&mut self, changed: bool) {
        self.unchanged_polls = if changed {
            0
        } else {
            self.unchanged_polls
                .saturating_add(1)
                .min(SUBAGENT_UNCHANGED_POLLS_BEFORE_BACKOFF)
        };
    }
}

/// 判断本轮 `scan_once` 是否产生任意需重置轮询退避的变化。
pub(in crate::agent::antigravity_streaming) fn is_scan_changed(
    snapshot_refreshed: bool,
    has_usage_event: bool,
    had_events: bool,
    has_subscriptions: bool,
) -> bool {
    snapshot_refreshed || has_usage_event || had_events || has_subscriptions
}
