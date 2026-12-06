use std::collections::HashMap;

use rusqlite::{params, Connection};
use serde_json::json;

use super::tui_hook_turn::{
    apply_tui_hook_event, expire_silent_tui_hook_turns, forget_tui_hook_turn_clock,
    note_tui_hook_turn_started, provider_session_id_from_payload, resolve_tui_hook_session,
    tui_hook_turn_last_marked_at, TuiHookCorrelation, TuiHookSource, TUI_HOOK_SILENCE_WINDOW,
};
use super::tui_hook_turn_tests::{database, event, insert_session, read_turn, tui, SessionSeed};
use crate::db::agent_session_repository::AgentSessionRepository;

fn read_provider_session_id(connection: &Connection, id: i64) -> Option<String> {
    connection
        .query_row(
            "SELECT provider_session_id FROM agent_sessions WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .expect("read provider_session_id")
}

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

#[test]
fn antigravity_stop_with_fully_idle_false_keeps_running_and_refreshes_silence_clock() {
    let database = database();
    insert_session(
        &database,
        SessionSeed {
            is_turn_running: 1,
            turn_started_at: Some(10_000_000),
            ..tui(701, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&database);
    let start_ms = 10_000_000_i64;
    let stop_ms = start_ms + 170_000;
    note_tui_hook_turn_started(701, start_ms);

    let outcome = apply_tui_hook_event(
        &repository,
        &event(
            701,
            TuiHookSource::Antigravity,
            "Stop",
            json!({
                "conversationId": "root-1",
                "rootConversationId": "root-1",
                "fullyIdle": false,
                "terminationReason": "NO_TOOL_CALL"
            }),
        ),
        stop_ms,
    )
    .expect("apply");
    assert!(!outcome.changed);
    assert!(!outcome.marked_running);
    assert!(outcome.list_changed_reason.is_none());
    assert_eq!(read_turn(&database, 701).is_turn_running, 1);
    assert_eq!(tui_hook_turn_last_marked_at(701), Some(stop_ms));

    let window_ms = TUI_HOOK_SILENCE_WINDOW.as_millis() as i64;
    let clocks = HashMap::from([(701_i64, tui_hook_turn_last_marked_at(701).unwrap())]);
    let (expired, _) =
        expire_silent_tui_hook_turns(&repository, &clocks, start_ms + window_ms).expect("expire");
    assert!(expired.is_empty());
    assert_eq!(read_turn(&database, 701).is_turn_running, 1);

    forget_tui_hook_turn_clock(701);
}

#[test]
fn antigravity_subagent_stop_with_fully_idle_true_keeps_parent_running() {
    let database = database();
    insert_session(
        &database,
        SessionSeed {
            is_turn_running: 1,
            turn_started_at: Some(10_000_000),
            ..tui(702, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&database);
    note_tui_hook_turn_started(702, 10_000_000);

    let outcome = apply_tui_hook_event(
        &repository,
        &event(
            702,
            TuiHookSource::Antigravity,
            "Stop",
            json!({
                "conversationId": "child-1",
                "rootConversationId": "root-1",
                "fullyIdle": true,
                "terminationReason": "NO_TOOL_CALL"
            }),
        ),
        10_050_000,
    )
    .expect("apply");
    assert!(!outcome.changed);
    assert_eq!(read_turn(&database, 702).is_turn_running, 1);
    assert_eq!(tui_hook_turn_last_marked_at(702), Some(10_050_000));

    forget_tui_hook_turn_clock(702);
}

#[test]
fn antigravity_subagent_stop_without_root_id_uses_stored_provider_session_id() {
    let database = database();
    insert_session(
        &database,
        SessionSeed {
            provider_session_id: Some("root-1"),
            is_turn_running: 1,
            turn_started_at: Some(10_000_000),
            ..tui(703, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&database);
    note_tui_hook_turn_started(703, 10_000_000);

    let outcome = apply_tui_hook_event(
        &repository,
        &event(
            703,
            TuiHookSource::Antigravity,
            "Stop",
            json!({
                "conversationId": "child-1",
                "fullyIdle": true
            }),
        ),
        10_060_000,
    )
    .expect("apply");
    assert!(!outcome.changed);
    assert_eq!(read_turn(&database, 703).is_turn_running, 1);
    assert_eq!(tui_hook_turn_last_marked_at(703), Some(10_060_000));

    forget_tui_hook_turn_clock(703);
}

#[test]
fn antigravity_parent_stop_with_fully_idle_true_clears_running_and_forgets_clock() {
    let database = database();
    insert_session(
        &database,
        SessionSeed {
            provider_session_id: Some("root-1"),
            is_turn_running: 1,
            turn_started_at: Some(10_000_000),
            ..tui(704, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&database);
    note_tui_hook_turn_started(704, 10_000_000);

    let outcome = apply_tui_hook_event(
        &repository,
        &event(
            704,
            TuiHookSource::Antigravity,
            "Stop",
            json!({
                "conversationId": "root-1",
                "rootConversationId": "root-1",
                "fullyIdle": true,
                "terminationReason": "NO_TOOL_CALL"
            }),
        ),
        10_070_000,
    )
    .expect("apply");
    assert!(outcome.changed);
    assert!(!outcome.marked_running);
    assert_eq!(outcome.list_changed_reason, Some("tui_hook_turn"));
    assert_eq!(read_turn(&database, 704).is_turn_running, 0);
    assert_eq!(tui_hook_turn_last_marked_at(704), None);
}

#[test]
fn antigravity_parallel_subagent_sequence_stays_running_until_parent_fully_idle() {
    let database = database();
    insert_session(&database, tui(705, "antigravity"));
    let repository = AgentSessionRepository::new(&database);

    let sequence = [
        (
            "SessionStart",
            json!({ "conversationId": "root-p", "rootConversationId": "root-p" }),
            0_i64,
            10_000_000_i64,
        ),
        (
            "PreInvocation",
            json!({ "conversationId": "root-p", "rootConversationId": "root-p" }),
            1,
            10_001_000,
        ),
        (
            "PostToolUse",
            json!({
                "conversationId": "root-p",
                "rootConversationId": "root-p",
                "toolCall": { "name": "invoke_subagent" }
            }),
            1,
            10_002_000,
        ),
        (
            "SessionStart",
            json!({ "conversationId": "child-a", "rootConversationId": "root-p" }),
            1,
            10_003_000,
        ),
        (
            "PreInvocation",
            json!({ "conversationId": "child-a", "rootConversationId": "root-p" }),
            1,
            10_004_000,
        ),
        (
            "SessionStart",
            json!({ "conversationId": "child-b", "rootConversationId": "root-p" }),
            1,
            10_005_000,
        ),
        (
            "PreInvocation",
            json!({ "conversationId": "child-b", "rootConversationId": "root-p" }),
            1,
            10_006_000,
        ),
        (
            "Stop",
            json!({ "conversationId": "child-a", "rootConversationId": "root-p", "fullyIdle": true }),
            1,
            10_007_000,
        ),
        (
            "Stop",
            json!({ "conversationId": "root-p", "rootConversationId": "root-p", "fullyIdle": false }),
            1,
            10_008_000,
        ),
        (
            "PreInvocation",
            json!({ "conversationId": "root-p", "rootConversationId": "root-p" }),
            1,
            10_009_000,
        ),
        (
            "Stop",
            json!({ "conversationId": "child-b", "rootConversationId": "root-p", "fullyIdle": true }),
            1,
            10_010_000,
        ),
        (
            "Stop",
            json!({ "conversationId": "root-p", "rootConversationId": "root-p", "fullyIdle": true }),
            0,
            10_011_000,
        ),
    ];

    for (index, (event_name, payload, expected_running, now)) in sequence.into_iter().enumerate() {
        apply_tui_hook_event(
            &repository,
            &event(705, TuiHookSource::Antigravity, event_name, payload),
            now,
        )
        .expect("apply sequence step");
        assert_eq!(
            read_turn(&database, 705).is_turn_running,
            expected_running,
            "step {index} ({event_name})"
        );
    }
    assert_eq!(
        read_provider_session_id(&database, 705).as_deref(),
        Some("root-p")
    );
    assert_eq!(tui_hook_turn_last_marked_at(705), None);
}

#[test]
fn antigravity_session_start_backfills_empty_provider_session_id_without_marking_running() {
    let database = database();
    insert_session(&database, tui(706, "antigravity"));
    insert_session(
        &database,
        SessionSeed {
            provider_session_id: Some("existing-root"),
            ..tui(707, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&database);

    let backfilled = apply_tui_hook_event(
        &repository,
        &event(
            706,
            TuiHookSource::Antigravity,
            "SessionStart",
            json!({ "conversationId": "child-1", "rootConversationId": "root-new" }),
        ),
        10_000_000,
    )
    .expect("apply");
    assert!(!backfilled.changed);
    assert_eq!(read_turn(&database, 706).is_turn_running, 0);
    assert_eq!(
        read_provider_session_id(&database, 706).as_deref(),
        Some("root-new")
    );

    apply_tui_hook_event(
        &repository,
        &event(
            707,
            TuiHookSource::Antigravity,
            "SessionStart",
            json!({ "conversationId": "root-other", "rootConversationId": "root-other" }),
        ),
        10_000_000,
    )
    .expect("apply");
    assert_eq!(
        read_provider_session_id(&database, 707).as_deref(),
        Some("existing-root")
    );
}

#[test]
fn antigravity_correlation_prefers_root_conversation_id_for_subagent_events() {
    let database = database();
    insert_session(
        &database,
        SessionSeed {
            provider_session_id: Some("root-conv-99"),
            ..tui(708, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&database);

    let payload = json!({
        "conversationId": "child-conv-1",
        "rootConversationId": "root-conv-99"
    });
    assert_eq!(
        provider_session_id_from_payload(&payload).as_deref(),
        Some("root-conv-99")
    );

    let resolved = resolve_tui_hook_session(
        &repository,
        &TuiHookCorrelation {
            redwhisk_session_id: None,
            agent_kind: Some(TuiHookSource::Antigravity),
            payload,
        },
    )
    .expect("resolve")
    .expect("matched");
    assert_eq!(resolved, 708);
}
