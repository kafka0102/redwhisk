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
    assert_eq!(usage.session_token_input, Some(26707));
    assert_eq!(usage.session_token_output, Some(112));
    assert_eq!(usage.session_token_cache, Some(22420));
    assert_eq!(usage.context_window_used_tokens, Some(49239));
    assert_eq!(usage.context_window_max_tokens, None);
    assert_eq!(usage.session_token_merge, SessionTokenMerge::TurnCommit);
}

#[test]
fn adds_cached_write_tokens_to_non_cached_input_without_subtracting_cache() {
    let usage = json!({
        "inputTokens": 1000,
        "outputTokens": 50,
        "cachedReadTokens": 400,
        "cachedWriteTokens": 150
    });
    assert_eq!(
        session_usage_from_value(&usage),
        Some(SessionTokenUsage {
            input: 1150,
            output: 50,
            cache: 400,
        })
    );

    let cache_exceeds_input = json!({
        "inputTokens": 100,
        "outputTokens": 10,
        "cachedReadTokens": 500,
        "cachedWriteTokens": 25
    });
    assert_eq!(
        session_usage_from_value(&cache_exceeds_input),
        Some(SessionTokenUsage {
            input: 125,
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

    assert_eq!(prompt_usage.session_token_input, Some(26707));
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
    assert_eq!(merged.session_token_input, Some(3550));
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
    assert_eq!(carried_only.session_token_input, Some(1200));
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
    assert_eq!(next.session_token_input, Some(300));
    assert_eq!(next.context_window_used_tokens, Some(9000));
    assert_eq!(next.context_window_max_tokens, Some(128000));
}

#[test]
fn preserves_uncached_input_when_cached_read_exceeds_input_tokens() {
    let result = json!({
        "stopReason": "end_turn",
        "usage": {
            "inputTokens": 92526,
            "outputTokens": 13900,
            "cachedReadTokens": 431811,
            "cachedWriteTokens": 0,
            "totalTokens": 538237
        }
    });

    let usage = usage_from_prompt_result(&result).expect("usage");
    assert_eq!(usage.session_token_input, Some(92526));
    assert_eq!(usage.session_token_output, Some(13900));
    assert_eq!(usage.session_token_cache, Some(431811));
}
