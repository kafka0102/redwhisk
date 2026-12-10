//! Antigravity ACP 用量与上下文窗口占用 → `AgentUsage` 归一。
//!
//! - `session/prompt` 返回的 `usage` 表示本轮消耗：
//!   Antigravity ACP 的 `inputTokens` 本身已是未命中缓存输入（不含 `cachedReadTokens`），
//!   仅将可选 `cachedWriteTokens` / `cacheCreationTokens` 计入输入；
//!   `session_token_input = inputTokens.saturating_add(cachedWriteTokens)`，
//!   `session_token_output = outputTokens`，`session_token_cache = cachedReadTokens`，
//!   落库策略为 `SessionTokenMerge::TurnCommit`；缺 `inputTokens`/`outputTokens` 时不伪造三分量。
//! - 本机整棵会话树（主会话 + 子智能体）`transcript.jsonl` 快照通过
//!   `usage_from_tree_snapshot` 映射为 `SessionTokenMerge::Overwrite` 全量快照。
//! - `session/update` 的 `usage_update`（`used` / `size`）仅反映上下文窗口占用，
//!   写入 `context_window_used_tokens` / `context_window_max_tokens`，绝不伪造三分量。

use serde_json::Value;

use crate::agent::session_token_usage::SessionTokenUsage;
use crate::types::agent_session_stream::{AgentUsage, SessionTokenMerge};

/// 从 ACP `usage` 对象解析本轮三分量（`inputTokens` 本身不含 `cachedReadTokens`）。
pub fn session_usage_from_value(usage: &Value) -> Option<SessionTokenUsage> {
    let input_tokens = u64_field(usage, "inputTokens")?;
    let output = u64_field(usage, "outputTokens")?;
    let cache = u64_field(usage, "cachedReadTokens").unwrap_or(0);
    let cache_write = u64_field(usage, "cachedWriteTokens")
        .or_else(|| u64_field(usage, "cacheCreationTokens"))
        .unwrap_or(0);
    Some(SessionTokenUsage {
        input: input_tokens.saturating_add(cache_write),
        output,
        cache,
    })
}

/// 将整棵会话树（主 + 子智能体）累计快照映射为 `Overwrite` 用量事件（不触碰上下文窗口占用）。
pub fn usage_from_tree_snapshot(snapshot: SessionTokenUsage) -> AgentUsage {
    AgentUsage {
        input_tokens: None,
        output_tokens: None,
        context_window_max_tokens: None,
        context_window_used_tokens: None,
        session_token_input: Some(snapshot.input),
        session_token_output: Some(snapshot.output),
        session_token_cache: Some(snapshot.cache),
        session_token_merge: SessionTokenMerge::Overwrite,
    }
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

    /// 结合整棵会话树快照结算本轮：有树快照时取各分量较大值并以 `Overwrite` 落库，无快照时沿用 ACP `TurnCommit`。
    pub fn on_prompt_result_with_tree_snapshot(
        &mut self,
        result: &Value,
        tree_snapshot: Option<SessionTokenUsage>,
    ) -> Option<AgentUsage> {
        let base = self.on_prompt_result(result);
        let Some(tree) = tree_snapshot else {
            return base;
        };
        match base {
            Some(mut usage) => {
                usage.session_token_input =
                    Some(tree.input.max(usage.session_token_input.unwrap_or(0)));
                usage.session_token_output =
                    Some(tree.output.max(usage.session_token_output.unwrap_or(0)));
                usage.session_token_cache =
                    Some(tree.cache.max(usage.session_token_cache.unwrap_or(0)));
                usage.session_token_merge = SessionTokenMerge::Overwrite;
                Some(usage)
            }
            None => {
                let mut usage = usage_from_tree_snapshot(tree);
                if self.last_context_used.is_some() {
                    usage.context_window_used_tokens = self.last_context_used;
                }
                if self.last_context_max.is_some() {
                    usage.context_window_max_tokens = self.last_context_max;
                }
                Some(usage)
            }
        }
    }

    /// 结算脱离 `session/prompt` RPC 的后台续跑：合并已暂存步级用量与最新整树快照，保留窗口占用。
    pub fn on_detached_completion(
        &mut self,
        tree_snapshot: Option<SessionTokenUsage>,
    ) -> Option<AgentUsage> {
        self.on_prompt_result_with_tree_snapshot(&Value::Null, tree_snapshot)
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
#[path = "usage_tests.rs"]
mod tests;
