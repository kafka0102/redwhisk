use std::fs::{self, OpenOptions};
use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};

use super::tests::{
    env, read_all_envelopes, read_envelope_at, roster_env, state_for_path, tool_call_env,
    turn_started_env,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::session_log_coalesce::{
    snapshot_key_matches, SnapshotKey, SNAPSHOT_PERSIST_STRIDE,
};
use crate::agent::session_log_handle::{
    MetadataSyncPolicy, DEFAULT_METADATA_SYNC_INTERVAL, DEFAULT_METADATA_SYNC_MAX_WRITES,
};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::migrations::MigrationRunner;
use crate::features::agent_session::lifecycle::read_timeline_for_session_with_bounds_and_broadcaster;
use crate::features::agent_session::timeline::close_running_subagents_in_log_with_broadcaster;
use crate::types::agent_session::{
    AgentSessionAttention, AgentSessionKind, AgentSessionRecord, AgentSessionStatus, WorkspaceMode,
    WorktreeOwner,
};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, SubagentRosterStatus,
};

fn assistant_env(
    seq: u64,
    message_id: &str,
    subagent_id: Option<&str>,
    text: &str,
) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                text: text.into(),
                message_id: Some(message_id.to_string()),
                subagent_id: subagent_id.map(str::to_string),
            },
            turn_id: Some("turn-1".to_string()),
            seq,
            timestamp: seq as i64,
        },
    )
}

fn reasoning_env(
    seq: u64,
    subagent_id: Option<&str>,
    text: &str,
    duration_ms: Option<u64>,
) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning {
                text: text.into(),
                duration_ms,
                subagent_id: subagent_id.map(str::to_string),
            },
            turn_id: Some("turn-1".to_string()),
            seq,
            timestamp: seq as i64,
        },
    )
}

fn sample_session(log_path: &Path, status: AgentSessionStatus) -> AgentSessionRecord {
    AgentSessionRecord {
        id: 9,
        number: 1,
        project_id: 1,
        issue_id: None,
        title: None,
        agent_profile_id: 10,
        workflow_skill_name: None,
        provider_session_id: Some("parent-thread".to_string()),
        status,
        attention: AgentSessionAttention::None,
        working_dir: "/tmp/rw".to_string(),
        command_snapshot: String::new(),
        prompt_snapshot: String::new(),
        display_mode: "json".to_string(),
        workspace_mode: WorkspaceMode::CurrentBranch,
        target_branch: None,
        workspace_branch: None,
        workspace_path: None,
        origin_branch: None,
        worktree_owner: WorktreeOwner::External,
        worktree_root_path: None,
        worktree_setup_command: None,
        log_path: log_path.to_string_lossy().into_owned(),
        runtime_log_path: None,
        latest_output: None,
        last_active_at: 1,
        started_at: 1,
        closed_at: Some(2),
        session_kind: AgentSessionKind::Standalone,
        parent_session_id: None,
        workflow_run_node_id: None,
    }
}

fn setup_cancel_db(log_path: &Path) -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    MigrationRunner::default()
        .run(&conn)
        .expect("run migrations");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', '/tmp/rw', 1, 1)",
        [],
    )
    .expect("insert project");
    conn.execute(
        "INSERT INTO agent_profiles (
           id, name, agent_type, command, scope, project_id, mode, dangerous,
           default_skill, prompt_template, del
         ) VALUES (10, 'Antigravity', 'antigravity', 'agy', 'project', 1, 'full-access', 1, '', '', 0)",
        [],
    )
    .expect("insert profile");
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, agent_profile_id, provider_session_id, status, attention,
           working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at,
           started_at, del, display_mode, is_turn_running, turn_ended_at
         ) VALUES (
           9, 1, 1, 10, 'parent-thread', 'running', 'none',
           '/tmp/rw', '', '', ?1, 1, 1, 0, 'json', 1, NULL
         )",
        params![log_path.to_string_lossy()],
    )
    .expect("insert session");
    conn
}

#[test]
fn ac05_immediate_flush_leaves_no_unflushed_envelope_and_caches_only_skipped_frames() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("coalesce.jsonl");
    let mut state = state_for_path(&path);
    let open = || OpenOptions::new().create(true).write(true).open(&path);

    let off1 = state
        .write_envelope_lazy(open, &assistant_env(1, "m1", None, "head"))
        .expect("first frame")
        .expect("first frame flushes immediately");
    assert_eq!(off1, 0);
    assert!(
        !state.has_unflushed_envelope(),
        "first flushed frame must not retain unflushed_envelope"
    );

    let skipped = state
        .write_envelope_lazy(open, &assistant_env(2, "m1", None, "head-small"))
        .expect("intermediate frame");
    assert_eq!(skipped, None);
    assert!(
        state.has_unflushed_envelope(),
        "skipped intermediate frame must be buffered in unflushed_envelope"
    );

    let big = "a".repeat(SNAPSHOT_PERSIST_STRIDE + 32);
    let off3 = state
        .write_envelope_lazy(open, &assistant_env(3, "m1", None, &big))
        .expect("stride frame")
        .expect("stride frame flushes immediately");
    assert!(off3 > 0);
    assert!(
        !state.has_unflushed_envelope(),
        "stride flushed frame must not retain unflushed_envelope"
    );

    assert_eq!(
        state
            .write_envelope_lazy(open, &assistant_env(4, "m1", None, &format!("{big}-tail")))
            .expect("second skipped frame"),
        None
    );
    assert!(state.has_unflushed_envelope());

    state
        .write_envelope_lazy(open, &turn_started_env(5))
        .expect("non-snapshot flushes pending")
        .expect("offset");
    assert!(!state.has_unflushed_envelope());

    let envs = read_all_envelopes(&path);
    assert_eq!(envs.len(), 4);
    assert_eq!(envs[2].seq, 4);
    assert_eq!(envs[3].seq, 5);

    // Settled same-length reasoning waits in unflushed_envelope until flushed.
    state
        .write_envelope_lazy(open, &reasoning_env(6, None, "think", None))
        .expect("initial reasoning")
        .expect("flushes immediately");
    assert!(!state.has_unflushed_envelope());
    assert_eq!(
        state
            .write_envelope_lazy(open, &reasoning_env(7, None, "think", Some(1200)))
            .expect("settled reasoning"),
        None
    );
    assert!(state.has_unflushed_envelope());
    state
        .flush_pending_and_close(open)
        .expect("flush settled")
        .expect("offset");
    assert!(!state.has_unflushed_envelope());
}

#[test]
fn ac05_snapshot_key_matches_checks_borrowed_variants_without_cross_match() {
    let assistant_key = SnapshotKey::Assistant {
        message_id: "m1".to_string(),
        subagent_id: Some("sub-a".to_string()),
    };
    let reasoning_key = SnapshotKey::Reasoning {
        subagent_id: Some("sub-a".to_string()),
    };
    assert!(snapshot_key_matches(
        &assistant_key,
        &assistant_env(1, "m1", Some("sub-a"), "x").event
    ));
    assert!(!snapshot_key_matches(
        &assistant_key,
        &assistant_env(1, "m2", Some("sub-a"), "x").event
    ));
    assert!(!snapshot_key_matches(
        &assistant_key,
        &assistant_env(1, "m1", Some("sub-b"), "x").event
    ));
    assert!(!snapshot_key_matches(
        &assistant_key,
        &reasoning_env(1, Some("sub-a"), "x", None).event
    ));
    assert!(!snapshot_key_matches(
        &assistant_key,
        &turn_started_env(1).event
    ));
    assert!(snapshot_key_matches(
        &reasoning_key,
        &reasoning_env(1, Some("sub-a"), "x", None).event
    ));
    assert!(!snapshot_key_matches(
        &reasoning_key,
        &reasoning_env(1, None, "x", None).event
    ));
    assert!(!snapshot_key_matches(
        &reasoning_key,
        &assistant_env(1, "m1", Some("sub-a"), "x").event
    ));
    let no_id_assistant = env(
        1,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                text: "x".into(),
                message_id: None,
                subagent_id: Some("sub-a".to_string()),
            },
            turn_id: None,
            seq: 1,
            timestamp: 1,
        },
    );
    assert!(!snapshot_key_matches(
        &assistant_key,
        &no_id_assistant.event
    ));
}

#[test]
fn ac06_metadata_sync_policy_throttles_until_write_count_or_time_threshold() {
    assert_eq!(DEFAULT_METADATA_SYNC_INTERVAL, Duration::from_secs(1));
    assert_eq!(DEFAULT_METADATA_SYNC_MAX_WRITES, 64);
    let default_policy = MetadataSyncPolicy::default();
    assert_eq!(default_policy.interval, Duration::from_secs(1));
    assert_eq!(default_policy.max_writes_between_syncs, 64);

    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("throttled.jsonl");
    let mut state = state_for_path(&path);
    state.set_metadata_sync_policy(MetadataSyncPolicy {
        interval: Duration::from_secs(10),
        max_writes_between_syncs: 4,
    });
    let open = || OpenOptions::new().create(true).write(true).open(&path);
    let t0 = Instant::now();

    state
        .write_envelope_lazy_at(open, &turn_started_env(1), t0)
        .expect("write 1");
    assert_eq!(state.metadata_sync_count(), 0);

    for seq in 2..=4 {
        state
            .write_envelope_lazy_at(open, &turn_started_env(seq), t0 + Duration::from_secs(1))
            .expect("write within threshold");
    }
    assert_eq!(
        state.metadata_sync_count(),
        0,
        "writes below count and interval thresholds must not call fs::metadata"
    );

    state
        .write_envelope_lazy_at(open, &turn_started_env(5), t0 + Duration::from_secs(1))
        .expect("write hitting count threshold");
    assert_eq!(
        state.metadata_sync_count(),
        1,
        "reaching max_writes_between_syncs must trigger one fs::metadata"
    );

    state
        .write_envelope_lazy_at(open, &turn_started_env(6), t0 + Duration::from_secs(10))
        .expect("write just below elapsed interval");
    assert_eq!(
        state.metadata_sync_count(),
        1,
        "elapsed 9s < 10s interval must not trigger fs::metadata"
    );

    state
        .write_envelope_lazy_at(open, &turn_started_env(7), t0 + Duration::from_secs(11))
        .expect("write reaching interval threshold");
    assert_eq!(
        state.metadata_sync_count(),
        2,
        "reaching interval threshold must trigger one fs::metadata"
    );
}

#[test]
fn ac06_invalidate_log_handle_after_external_append_prevents_overwrite() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("broadcaster.jsonl");
    let log_path = path.to_string_lossy().into_owned();
    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(9);
    broadcaster.invalidate_log_handle(999);

    let mut first = roster_env(1, "sub-live", SubagentRosterStatus::Running);
    broadcaster.append_log_envelope_locked(&mut first, &log_path);
    assert_eq!(first.log_offset, Some(0));

    let closed = close_running_subagents_in_log_with_broadcaster(
        &log_path,
        Some("parent-thread"),
        1,
        9,
        Some(&broadcaster),
    )
    .expect("close orphan subagent");
    assert_eq!(closed, vec!["sub-live"]);
    let expected_eof = fs::metadata(&path)
        .expect("meta after external append")
        .len();

    let mut after = tool_call_env(2, "after-close");
    broadcaster.append_log_envelope_locked(&mut after, &log_path);
    assert_eq!(
        after.log_offset,
        Some(expected_eof),
        "broadcaster must append at real EOF after handle invalidation"
    );

    let envs = read_all_envelopes(&path);
    assert_eq!(
        envs.len(),
        3,
        "external ended roster must not be overwritten"
    );
    assert!(matches!(
        &envs[1].event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::SubagentRoster {
                subagent_id,
                status: SubagentRosterStatus::Ended,
            },
            ..
        } if subagent_id == "sub-live"
    ));
    assert_eq!(read_envelope_at(&path, expected_eof).seq, 2);

    let obs_path = dir.path().join("observe.jsonl");
    let obs_log = obs_path.to_string_lossy().into_owned();
    let obs_broadcaster = AgentEventBroadcaster::new();
    obs_broadcaster.register_session(9);
    let mut obs_first = roster_env(1, "sub-obs", SubagentRosterStatus::Running);
    obs_broadcaster.append_log_envelope_locked(&mut obs_first, &obs_log);
    let session = sample_session(&obs_path, AgentSessionStatus::Stopped);
    let _ = read_timeline_for_session_with_bounds_and_broadcaster(
        &session,
        None,
        None,
        None,
        Some(&obs_broadcaster),
    )
    .expect("observe timeline");
    let obs_eof = fs::metadata(&obs_path).expect("obs meta").len();
    let mut obs_after = tool_call_env(2, "after-obs");
    obs_broadcaster.append_log_envelope_locked(&mut obs_after, &obs_log);
    assert_eq!(obs_after.log_offset, Some(obs_eof));
    // Stopped sessions only close orphan subagents in memory without appending to disk.
    assert_eq!(read_all_envelopes(&obs_path).len(), 2);

    let cancel_path = dir.path().join("cancel.jsonl");
    let cancel_log = cancel_path.to_string_lossy().into_owned();
    let cancel_broadcaster = AgentEventBroadcaster::new();
    cancel_broadcaster.register_session(9);
    let mut cancel_first = roster_env(1, "sub-cancel", SubagentRosterStatus::Running);
    cancel_broadcaster.append_log_envelope_locked(&mut cancel_first, &cancel_log);
    let conn = setup_cancel_db(&cancel_path);
    let registry = AgentSessionRegistry::new();
    let _ =
        crate::features::agent_session::cancel_turn::execute_cancel_agent_turn_with_broadcaster(
            &conn,
            &registry,
            1,
            9,
            Some(&cancel_broadcaster),
            |_| {},
        )
        .expect("cancel stale turn");
    let cancel_eof = fs::metadata(&cancel_path).expect("cancel meta").len();
    let mut cancel_after = tool_call_env(2, "after-cancel");
    cancel_broadcaster.append_log_envelope_locked(&mut cancel_after, &cancel_log);
    assert_eq!(cancel_after.log_offset, Some(cancel_eof));
    assert_eq!(read_all_envelopes(&cancel_path).len(), 3);
}

#[test]
fn flush_pending_failure_restores_unflushed_envelope_for_retry() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("flush-retry.jsonl");
    let mut state = state_for_path(&path);
    let open = || OpenOptions::new().create(true).write(true).open(&path);

    state
        .write_envelope_lazy(open, &assistant_env(1, "m1", None, "head"))
        .expect("first frame")
        .expect("first frame flushes immediately");
    assert_eq!(
        state
            .write_envelope_lazy(open, &assistant_env(2, "m1", None, "head-full-tail"))
            .expect("buffered intermediate frame"),
        None
    );
    assert!(state.has_unflushed_envelope());

    state.invalidate_handle();
    let err = state
        .flush_pending_and_close(|| {
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "injected open failure",
            ))
        })
        .expect_err("first flush must propagate write error");
    assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied);
    assert!(
        state.has_unflushed_envelope(),
        "failed flush must restore unflushed_envelope for subsequent retry"
    );

    let retry_offset = state
        .flush_pending_and_close(open)
        .expect("retry flush")
        .expect("restored snapshot must flush on retry");
    assert!(!state.has_unflushed_envelope());
    assert!(retry_offset > 0);

    let envs = read_all_envelopes(&path);
    assert_eq!(envs.len(), 2);
    assert_eq!(envs[0].seq, 1);
    assert_eq!(envs[1].seq, 2);
    assert!(matches!(
        &envs[1].event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, .. },
            ..
        } if text.as_str() == "head-full-tail"
    ));
}
