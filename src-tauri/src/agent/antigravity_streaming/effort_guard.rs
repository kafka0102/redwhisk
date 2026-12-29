//! Startup reasoning-effort compatibility guards for Antigravity ACP sessions.

use crate::agent::antigravity_streaming::catalog::AntigravityCatalog;
use crate::agent::antigravity_streaming::transport::AntigravityStreamingError;
use crate::types::agent_session_stream::AgentModel;

/// Returns `true` when `configOptions` already reported `thought_level` state and
/// either offers no values or excludes `requested` (case-insensitive).
pub(super) fn should_skip_startup_effort(catalog: &AntigravityCatalog, requested: &str) -> bool {
    if !catalog.thought_level_known {
        return false;
    }
    if catalog.supported_efforts.is_empty() {
        return true;
    }
    let trimmed = requested.trim();
    !catalog
        .supported_efforts
        .iter()
        .any(|effort| effort.eq_ignore_ascii_case(trimmed))
}

/// Returns `true` when ACP rejects `thought_level` because the active model does
/// not offer or support thinking levels.
pub(super) fn is_unsupported_thinking_level_error(err: &AntigravityStreamingError) -> bool {
    let AntigravityStreamingError::ServerError { message } = err else {
        return false;
    };
    let lower = message.to_ascii_lowercase();
    (lower.contains("thinking level")
        && (lower.contains("not offered") || lower.contains("not supported")))
        || (lower.contains("thought_level") && lower.contains("not supported"))
}

/// Downgrades catalog effort state when ACP reports thinking levels are unsupported.
pub(super) fn apply_unsupported_effort_fallback(catalog: &mut AntigravityCatalog) {
    catalog.supported_efforts.clear();
    catalog.thought_level_known = true;
    catalog.set_current_effort(None);
}

/// Preserves previously observed per-model reasoning efforts when an update omits them.
pub(super) fn merge_models_preserving_efforts(
    previous: &[AgentModel],
    mut incoming: Vec<AgentModel>,
) -> Vec<AgentModel> {
    for model in &mut incoming {
        let Some(prev) = previous
            .iter()
            .find(|item| item.model_id == model.model_id)
            .filter(|item| !item.supported_reasoning_efforts.is_empty())
        else {
            continue;
        };
        if model.supported_reasoning_efforts.is_empty() {
            model.supported_reasoning_efforts = prev.supported_reasoning_efforts.clone();
            model.default_reasoning_effort = model
                .default_reasoning_effort
                .take()
                .or_else(|| prev.default_reasoning_effort.clone());
            model.supports_reasoning_effort = model
                .supports_reasoning_effort
                .or(prev.supports_reasoning_effort);
        }
    }
    incoming
}
