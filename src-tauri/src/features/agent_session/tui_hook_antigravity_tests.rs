use serde_json::json;

use super::tui_hook_turn::{
    apply_tui_hook_event, provider_session_id_from_payload, resolve_tui_hook_session,
    TuiHookCorrelation, TuiHookSource,
};
use super::tui_hook_turn_tests::{database, event, insert_session, read_turn, tui, SessionSeed};
use crate::db::agent_session_repository::AgentSessionRepository;

#[test]
fn antigravity_turn_lifecycle_starts_keeps_alive_and_stops() {
    let database = database();
    insert_session(
        &database,
        SessionSeed {
            turn_ended_at: Some(50),
            ..tui(1, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&database);

    let start = apply_tui_hook_event(
        &repository,
        &event(1, TuiHookSource::Antigravity, "PreInvocation", json!({})),
        1_000,
    )
    .expect("start");
    assert!(start.changed);
    assert!(start.marked_running);
    assert_eq!(start.list_changed_reason, Some("tui_hook_turn"));
    let row = read_turn(&database, 1);
    assert_eq!(row.is_turn_running, 1);
    assert_eq!(row.turn_started_at, Some(1_000));
    assert_eq!(row.turn_ended_at, None);

    for name in ["PreInvocation", "PostToolUse", "PostInvocation"] {
        let keep_alive = apply_tui_hook_event(
            &repository,
            &event(1, TuiHookSource::Antigravity, name, json!({})),
            4_000,
        )
        .expect(name);
        assert!(!keep_alive.changed, "{name} should only keep alive");
        assert!(!keep_alive.marked_running);
        assert_eq!(read_turn(&database, 1).turn_started_at, Some(1_000));
    }

    let stop = apply_tui_hook_event(
        &repository,
        &event(1, TuiHookSource::Antigravity, "Stop", json!({})),
        5_000,
    )
    .expect("stop");
    assert!(stop.changed);
    assert!(!stop.marked_running);
    assert_eq!(stop.list_changed_reason, Some("tui_hook_turn"));
    let stopped_row = read_turn(&database, 1);
    assert_eq!(stopped_row.is_turn_running, 0);
    assert_eq!(stopped_row.turn_ended_at, None);
}

#[test]
fn antigravity_ignores_pre_tool_use_and_idle_post_events() {
    let database = database();
    insert_session(&database, tui(1, "antigravity"));
    let repository = AgentSessionRepository::new(&database);

    for name in ["PreToolUse", "PostToolUse", "PostInvocation"] {
        let outcome = apply_tui_hook_event(
            &repository,
            &event(1, TuiHookSource::Antigravity, name, json!({})),
            2_000,
        )
        .expect(name);
        assert!(!outcome.changed, "{name}");
        assert_eq!(read_turn(&database, 1).is_turn_running, 0);
    }
}

#[test]
fn antigravity_correlation_falls_back_to_conversation_id() {
    let database = database();
    insert_session(
        &database,
        SessionSeed {
            provider_session_id: Some("agy-conv-123"),
            ..tui(8, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&database);

    assert_eq!(
        provider_session_id_from_payload(&json!({"conversationId": "agy-conv-123"})).as_deref(),
        Some("agy-conv-123")
    );

    let resolved = resolve_tui_hook_session(
        &repository,
        &TuiHookCorrelation {
            redwhisk_session_id: None,
            agent_kind: Some(TuiHookSource::Antigravity),
            payload: json!({"conversationId": "agy-conv-123"}),
        },
    )
    .expect("resolve")
    .expect("matched");
    assert_eq!(resolved, 8);
}
