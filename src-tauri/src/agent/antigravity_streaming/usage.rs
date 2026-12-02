//! Antigravity ACP 用量与上下文窗口占用 → `AgentUsage` 归一。
//!
//! - `session/prompt` 返回的 `usage` 表示本轮消耗：
//!   `session_token_input = inputTokens.saturating_sub(cachedReadTokens).saturating_add(cachedWriteTokens)`，
//!   `session_token_output = outputTokens`，`session_token_cache = cachedReadTokens`，
//!   落库策略为 `SessionTokenMerge::TurnCommit`；缺 `inputTokens`/`outputTokens` 时不伪造三分量。
//! - `session/update` 的 `usage_update`（`used` / `size`）仅反映上下文窗口占用，
//!   写入 `context_window_used_tokens` / `context_window_max_tokens`，绝不伪造三分量。

use serde_json::Value;

use crate::agent::session_token_usage::SessionTokenUsage;
use crate::types::agent_session_stream::{AgentUsage, SessionTokenMerge};

/// 从 ACP `usage` 对象解析本轮三分量（不双算 `cachedReadTokens`）。
pub fn session_usage_from_value(usage: &Value) -> Option<SessionTokenUsage> {
    let input_tokens = u64_field(usage, "inputTokens")?;
    let output = u64_field(usage, "outputTokens")?;
    let cache = u64_field(usage, "cachedReadTokens").unwrap_or(0);
    let cache_write = u64_field(usage, "cachedWriteTokens")
        .or_else(|| u64_field(usage, "cacheCreationTokens"))
        .unwrap_or(0);
    Some(SessionTokenUsage {
        input: input_tokens
            .saturating_sub(cache)
            .saturating_add(cache_write),
        output,
        cache,
    })
}

/// 从 `session/update` 的 `usage_update` 解析上下文窗口占用（不伪造 Token 三分量）。
pub fn usage_from_window_update(update: &Value) -> Option<AgentUsage> {
    let used = u64_field(update, "used");
    let size = u64_field(update, "size");
    if used.is_none() && size.is_none() {
        return None;
    }
    Some(AgentUsage {
        input_tokens: None,
        output_tokens: None,
        context_window_max_tokens: size,
        context_window_used_tokens: used,
        session_token_input: None,
        session_token_output: None,
        session_token_cache: None,
        session_token_merge: SessionTokenMerge::TurnCommit,
    })
}

/// 从 `session/prompt` 的返回体解析本轮 `AgentUsage`。
///
/// 优先读取顶层 `usage`，兼容 `_meta.usage`。缺 `inputTokens`/`outputTokens` 时返回 `None`。
pub fn usage_from_prompt_result(result: &Value) -> Option<AgentUsage> {
    let usage = result
        .get("usage")
        .or_else(|| result.pointer("/_meta/usage"))?;
    let turn = session_usage_from_value(usage)?;
    Some(AgentUsage {
        input_tokens: u64_field(usage, "inputTokens"),
        output_tokens: u64_field(usage, "outputTokens"),
        context_window_max_tokens: None,
        context_window_used_tokens: u64_field(usage, "totalTokens"),
        session_token_input: Some(turn.input),
        session_token_output: Some(turn.output),
        session_token_cache: Some(turn.cache),
        session_token_merge: SessionTokenMerge::TurnCommit,
    })
}

/// 跟踪会话最近一次 `usage_update` 上下文窗口占用与运行中 Turn 插入的步级累积，并在结算时合并保留。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct AntigravityUsageTracker {
    last_context_used: Option<u64>,
    last_context_max: Option<u64>,
    carried_usage: Option<SessionTokenUsage>,
    carried_input_tokens: Option<u64>,
    carried_output_tokens: Option<u64>,
    carried_total_tokens: Option<u64>,
}

impl AntigravityUsageTracker {
    pub fn on_usage_update(&mut self, update: &Value) -> Option<AgentUsage> {
        let mut parsed = usage_from_window_update(update)?;
        if let Some(used) = parsed.context_window_used_tokens {
            self.last_context_used = Some(used);
        }
        if let Some(size) = parsed.context_window_max_tokens {
            self.last_context_max = Some(size);
        }
        parsed.context_window_used_tokens = self.last_context_used;
        parsed.context_window_max_tokens = self.last_context_max;
        Some(parsed)
    }

    pub fn reset_turn_carried(&mut self) {
        self.carried_usage = None;
        self.carried_input_tokens = None;
        self.carried_output_tokens = None;
        self.carried_total_tokens = None;
    }

    pub fn record_superseded_prompt_result(&mut self, result: &Value) {
        let Some(step) = usage_from_prompt_result(result) else {
            return;
        };
        let step_session = SessionTokenUsage {
            input: step.session_token_input.unwrap_or(0),
            output: step.session_token_output.unwrap_or(0),
            cache: step.session_token_cache.unwrap_or(0),
        };
        self.carried_usage = Some(match self.carried_usage {
            Some(prev) => SessionTokenUsage {
                input: prev.input.saturating_add(step_session.input),
                output: prev.output.saturating_add(step_session.output),
                cache: prev.cache.saturating_add(step_session.cache),
            },
            None => step_session,
        });
        self.carried_input_tokens = add_opt_u64(self.carried_input_tokens, step.input_tokens);
        self.carried_output_tokens = add_opt_u64(self.carried_output_tokens, step.output_tokens);
        self.carried_total_tokens =
            add_opt_u64(self.carried_total_tokens, step.context_window_used_tokens);
    }

    pub fn on_prompt_result(&mut self, result: &Value) -> Option<AgentUsage> {
        let current = usage_from_prompt_result(result);
        let carried_session = self.carried_usage.take();
        let carried_input = self.carried_input_tokens.take();
        let carried_output = self.carried_output_tokens.take();
        let carried_total = self.carried_total_tokens.take();

        let mut usage = match (carried_session, current) {
            (None, None) => return None,
            (None, Some(current)) => current,
            (Some(carried), None) => AgentUsage {
                input_tokens: carried_input,
                output_tokens: carried_output,
                context_window_max_tokens: None,
                context_window_used_tokens: carried_total,
                session_token_input: Some(carried.input),
                session_token_output: Some(carried.output),
                session_token_cache: Some(carried.cache),
                session_token_merge: SessionTokenMerge::TurnCommit,
            },
            (Some(carried), Some(current)) => AgentUsage {
                input_tokens: add_opt_u64(carried_input, current.input_tokens),
                output_tokens: add_opt_u64(carried_output, current.output_tokens),
                context_window_max_tokens: None,
                context_window_used_tokens: add_opt_u64(
                    carried_total,
                    current.context_window_used_tokens,
                ),
                session_token_input: Some(
                    carried
                        .input
                        .saturating_add(current.session_token_input.unwrap_or(0)),
                ),
                session_token_output: Some(
                    carried
                        .output
                        .saturating_add(current.session_token_output.unwrap_or(0)),
                ),
                session_token_cache: Some(
                    carried
                        .cache
                        .saturating_add(current.session_token_cache.unwrap_or(0)),
                ),
                session_token_merge: SessionTokenMerge::TurnCommit,
            },
        };
        if self.last_context_used.is_some() {
            usage.context_window_used_tokens = self.last_context_used;
        }
        if self.last_context_max.is_some() {
            usage.context_window_max_tokens = self.last_context_max;
        }
        Some(usage)
    }
}

fn add_opt_u64(acc: Option<u64>, next: Option<u64>) -> Option<u64> {
    match (acc, next) {
        (Some(a), Some(b)) => Some(a.saturating_add(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

fn u64_field(object: &Value, key: &str) -> Option<u64> {
    object.get(key).and_then(json_u64)
}

fn json_u64(value: &Value) -> Option<u64> {
    match value {
        Value::Number(number) => number.as_u64().or_else(|| {
            number.as_f64().and_then(|float| {
                if float.is_finite() && float >= 0.0 && float.fract() == 0.0 {
                    Some(float as u64)
                } else {
                    None
                }
            })
        }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_prompt_usage_without_double_counting_cache() {
        let result = json!({
            "stopReason": "end_turn",
            "usage": {
                "inputTokens": 26707,
                "outputTokens": 112,
                "cachedReadTokens": 22420,
                "cachedWriteTokens": 0,
                "totalTokens": 49239
            }
        });

        let usage = usage_from_prompt_result(&result).expect("usage");
        assert_eq!(usage.input_tokens, Some(26707));
        assert_eq!(usage.output_tokens, Some(112));
        assert_eq!(usage.session_token_input, Some(4287));
        assert_eq!(usage.session_token_output, Some(112));
        assert_eq!(usage.session_token_cache, Some(22420));
        assert_eq!(usage.context_window_used_tokens, Some(49239));
        assert_eq!(usage.context_window_max_tokens, None);
        assert_eq!(usage.session_token_merge, SessionTokenMerge::TurnCommit);
    }

    #[test]
    fn adds_cached_write_tokens_to_non_cached_input_and_saturates_underflow() {
        let usage = json!({
            "inputTokens": 1000,
            "outputTokens": 50,
            "cachedReadTokens": 400,
            "cachedWriteTokens": 150
        });
        assert_eq!(
            session_usage_from_value(&usage),
            Some(SessionTokenUsage {
                input: 750,
                output: 50,
                cache: 400,
            })
        );

        let underflow = json!({
            "inputTokens": 100,
            "outputTokens": 10,
            "cachedReadTokens": 500,
            "cachedWriteTokens": 25
        });
        assert_eq!(
            session_usage_from_value(&underflow),
            Some(SessionTokenUsage {
                input: 25,
                output: 10,
                cache: 500,
            })
        );
    }

    #[test]
    fn does_not_fabricate_session_tokens_when_input_or_output_missing() {
        assert!(session_usage_from_value(&json!({ "outputTokens": 12 })).is_none());
        assert!(session_usage_from_value(&json!({ "inputTokens": 100 })).is_none());
        assert!(usage_from_prompt_result(&json!({
            "stopReason": "end_turn",
            "usage": { "totalTokens": 500, "cachedReadTokens": 200 }
        }))
        .is_none());
        assert!(usage_from_prompt_result(&json!({ "stopReason": "end_turn" })).is_none());
    }

    #[test]
    fn window_update_populates_context_window_without_fabricating_session_tokens() {
        let mut tracker = AntigravityUsageTracker::default();
        let window = tracker
            .on_usage_update(&json!({
                "sessionUpdate": "usage_update",
                "used": 18240,
                "size": 1000000
            }))
            .expect("window update");

        assert_eq!(window.context_window_used_tokens, Some(18240));
        assert_eq!(window.context_window_max_tokens, Some(1000000));
        assert_eq!(window.input_tokens, None);
        assert_eq!(window.output_tokens, None);
        assert_eq!(window.session_token_input, None);
        assert_eq!(window.session_token_output, None);
        assert_eq!(window.session_token_cache, None);

        let prompt_usage = tracker
            .on_prompt_result(&json!({
                "stopReason": "end_turn",
                "usage": {
                    "inputTokens": 26707,
                    "outputTokens": 112,
                    "cachedReadTokens": 22420,
                    "cachedWriteTokens": 0,
                    "totalTokens": 49239
                }
            }))
            .expect("merged prompt usage");

        assert_eq!(prompt_usage.session_token_input, Some(4287));
        assert_eq!(prompt_usage.session_token_output, Some(112));
        assert_eq!(prompt_usage.session_token_cache, Some(22420));
        assert_eq!(prompt_usage.context_window_used_tokens, Some(18240));
        assert_eq!(prompt_usage.context_window_max_tokens, Some(1000000));
        assert_eq!(
            prompt_usage.session_token_merge,
            SessionTokenMerge::TurnCommit
        );
    }

    #[test]
    fn ignores_empty_usage_update() {
        assert!(usage_from_window_update(&json!({ "sessionUpdate": "usage_update" })).is_none());
    }

    #[test]
    fn accumulates_superseded_prompt_usage_and_keeps_when_final_lacks_usage() {
        let mut tracker = AntigravityUsageTracker::default();
        tracker.on_usage_update(&json!({
            "sessionUpdate": "usage_update",
            "used": 15000,
            "size": 200000
        }));

        tracker.record_superseded_prompt_result(&json!({
            "stopReason": "end_turn",
            "usage": {
                "inputTokens": 1000,
                "outputTokens": 40,
                "cachedReadTokens": 300,
                "cachedWriteTokens": 50,
                "totalTokens": 1090
            }
        }));
        tracker.record_superseded_prompt_result(&json!({
            "stopReason": "end_turn",
            "usage": {
                "inputTokens": 2000,
                "outputTokens": 60,
                "cachedReadTokens": 500,
                "cachedWriteTokens": 0,
                "totalTokens": 2060
            }
        }));

        // 最终结果携带 usage 时与先前累积合并。
        let merged = tracker
            .on_prompt_result(&json!({
                "stopReason": "end_turn",
                "usage": {
                    "inputTokens": 500,
                    "outputTokens": 25,
                    "cachedReadTokens": 100,
                    "cachedWriteTokens": 0,
                    "totalTokens": 525
                }
            }))
            .expect("merged usage");
        assert_eq!(merged.input_tokens, Some(3500));
        assert_eq!(merged.output_tokens, Some(125));
        assert_eq!(merged.session_token_input, Some(2650));
        assert_eq!(merged.session_token_output, Some(125));
        assert_eq!(merged.session_token_cache, Some(900));
        assert_eq!(merged.context_window_used_tokens, Some(15000));
        assert_eq!(merged.context_window_max_tokens, Some(200000));
        assert_eq!(merged.session_token_merge, SessionTokenMerge::TurnCommit);

        // 消费后再次无 usage 结算应返回 None（不残留上轮累积）。
        assert!(tracker
            .on_prompt_result(&json!({ "stopReason": "end_turn" }))
            .is_none());

        // 若最终结果缺失 usage，仍提交先前累积，并在无 usage_update 时累加 totalTokens。
        let mut no_window_tracker = AntigravityUsageTracker::default();
        no_window_tracker.record_superseded_prompt_result(&json!({
            "stopReason": "end_turn",
            "usage": {
                "inputTokens": 1200,
                "outputTokens": 30,
                "cachedReadTokens": 200,
                "totalTokens": 1230
            }
        }));
        let carried_only = no_window_tracker
            .on_prompt_result(&json!({ "stopReason": "end_turn" }))
            .expect("carried only usage");
        assert_eq!(carried_only.input_tokens, Some(1200));
        assert_eq!(carried_only.output_tokens, Some(30));
        assert_eq!(carried_only.session_token_input, Some(1000));
        assert_eq!(carried_only.session_token_output, Some(30));
        assert_eq!(carried_only.session_token_cache, Some(200));
        assert_eq!(carried_only.context_window_used_tokens, Some(1230));
        assert_eq!(carried_only.context_window_max_tokens, None);
        assert_eq!(
            carried_only.session_token_merge,
            SessionTokenMerge::TurnCommit
        );
    }

    #[test]
    fn reset_turn_carried_clears_accumulators_but_preserves_context_window() {
        let mut tracker = AntigravityUsageTracker::default();
        tracker.on_usage_update(&json!({
            "sessionUpdate": "usage_update",
            "used": 9000,
            "size": 128000
        }));
        tracker.record_superseded_prompt_result(&json!({
            "stopReason": "end_turn",
            "usage": {
                "inputTokens": 400,
                "outputTokens": 10,
                "cachedReadTokens": 100
            }
        }));
        tracker.reset_turn_carried();
        assert!(tracker
            .on_prompt_result(&json!({ "stopReason": "end_turn" }))
            .is_none());

        let next = tracker
            .on_prompt_result(&json!({
                "stopReason": "end_turn",
                "usage": {
                    "inputTokens": 300,
                    "outputTokens": 20,
                    "cachedReadTokens": 50
                }
            }))
            .expect("next turn usage");
        assert_eq!(next.session_token_input, Some(250));
        assert_eq!(next.context_window_used_tokens, Some(9000));
        assert_eq!(next.context_window_max_tokens, Some(128000));
    }
}
