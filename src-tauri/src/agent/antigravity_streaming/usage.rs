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

/// 跟踪会话最近一次 `usage_update` 上下文窗口占用，并在 `session/prompt` 结算时合并保留。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct AntigravityUsageTracker {
    last_context_used: Option<u64>,
    last_context_max: Option<u64>,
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

    pub fn on_prompt_result(&self, result: &Value) -> Option<AgentUsage> {
        let mut usage = usage_from_prompt_result(result)?;
        if self.last_context_used.is_some() {
            usage.context_window_used_tokens = self.last_context_used;
        }
        if self.last_context_max.is_some() {
            usage.context_window_max_tokens = self.last_context_max;
        }
        Some(usage)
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
}
