use std::fs::{self, File};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};

use tempfile::TempDir;

use super::session_log_gc::{
    global_gc_throttle, replace_active_log_paths_provider_for_test, run_session_log_gc_in_data_dir,
    spawn_session_log_gc_throttled, try_acquire_gc_slot, ActiveLogPathsProvider, GcThrottleState,
    SessionLogBudgetConfig, DEFAULT_GC_THROTTLE_INTERVAL,
};
use super::tui_start_tests::{open_db, seed_project_issue_profile};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::db::connection::mark_data_dir_initialized;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
};

struct ScopedProviderGuard {
    _lock: MutexGuard<'static, ()>,
    previous: Option<ActiveLogPathsProvider>,
}

impl ScopedProviderGuard {
    fn install(provider: ActiveLogPathsProvider) -> Self {
        static TEST_LOCK: Mutex<()> = Mutex::new(());
        let lock = TEST_LOCK.lock().unwrap_or_else(|err| err.into_inner());
        let previous = replace_active_log_paths_provider_for_test(Some(provider));
        Self {
            _lock: lock,
            previous,
        }
    }
}

impl Drop for ScopedProviderGuard {
    fn drop(&mut self) {
        let _ = replace_active_log_paths_provider_for_test(self.previous.take());
    }
}

fn setup() -> (TempDir, PathBuf) {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");
    drop(db);
    mark_data_dir_initialized(&data_dir);
    (temp, data_dir)
}

fn stale_orphan(data_dir: &Path, name: &str) -> PathBuf {
    let path = data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-9")
        .join(name);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent");
    }
    fs::write(&path, b"stale").expect("write orphan");
    let old = SystemTime::now() - Duration::from_secs(20 * 60);
    File::options()
        .write(true)
        .open(&path)
        .expect("open orphan")
        .set_modified(old)
        .expect("set mtime");
    path
}

fn sample_envelope(session_id: i64) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id,
        seq: 1,
        epoch: "e".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                text: "active".into(),
                message_id: None,
                subagent_id: None,
            },
            turn_id: None,
            seq: 1,
            timestamp: 1,
        },
        log_offset: None,
    }
}

#[test]
fn gc_throttle_blocks_in_flight_and_within_interval_then_allows_after_interval() {
    let temp = tempfile::tempdir().expect("temp dir");
    let dir_a = temp.path().join("a");
    let dir_b = temp.path().join("b");
    fs::create_dir_all(&dir_a).expect("mkdir a");
    fs::create_dir_all(&dir_b).expect("mkdir b");

    let state = Mutex::new(GcThrottleState::default());
    let interval = Duration::from_secs(600);
    let base = Instant::now();

    let guard_a = try_acquire_gc_slot(&state, &dir_a, interval, base);
    assert!(guard_a.is_some());
    assert!(try_acquire_gc_slot(&state, &dir_a, interval, base + interval).is_none());
    assert!(try_acquire_gc_slot(&state, &dir_b, interval, base).is_some());
    drop(guard_a);

    assert!(try_acquire_gc_slot(
        &state,
        &dir_a,
        interval,
        base + interval - Duration::from_millis(1)
    )
    .is_none());
    assert!(try_acquire_gc_slot(&state, &dir_a, interval, base + interval).is_some());
}

#[test]
fn gc_slot_guard_releases_in_flight_slot_on_panic() {
    let temp = tempfile::tempdir().expect("temp dir");
    let dir = temp.path().join("panic-dir");
    fs::create_dir_all(&dir).expect("mkdir");

    let state = Mutex::new(GcThrottleState::default());
    let interval = Duration::from_secs(600);
    let base = Instant::now();

    let result = catch_unwind(AssertUnwindSafe(|| {
        let _guard = try_acquire_gc_slot(&state, &dir, interval, base).expect("slot");
        panic!("simulated panic during gc");
    }));
    assert!(result.is_err());

    assert!(try_acquire_gc_slot(&state, &dir, interval, base + interval).is_some());
}

#[test]
fn startup_gc_records_throttle_so_follow_up_scheduled_gc_is_skipped_within_interval() {
    let (_temp, data_dir) = setup();
    run_session_log_gc_in_data_dir(&data_dir, SessionLogBudgetConfig::default());

    let orphan = stale_orphan(&data_dir, "after-startup.jsonl");
    assert!(
        spawn_session_log_gc_throttled(&data_dir, SessionLogBudgetConfig::default()).is_none(),
        "scheduled GC within 10min after startup GC must be throttled"
    );
    assert!(
        orphan.exists(),
        "throttled scheduled GC must leave newly added stale orphan untouched"
    );
    assert!(
        try_acquire_gc_slot(
            global_gc_throttle(),
            &data_dir,
            DEFAULT_GC_THROTTLE_INTERVAL,
            Instant::now()
        )
        .is_none(),
        "global throttle slot must record last_started_at from run_session_log_gc_in_data_dir"
    );
}

#[test]
fn run_session_log_gc_in_data_dir_skips_when_global_slot_is_in_flight() {
    let (_temp, data_dir) = setup();
    let orphan = stale_orphan(&data_dir, "during-in-flight.jsonl");

    let held_slot = try_acquire_gc_slot(
        global_gc_throttle(),
        &data_dir,
        DEFAULT_GC_THROTTLE_INTERVAL,
        Instant::now(),
    )
    .expect("acquire simulated in-flight slot");

    run_session_log_gc_in_data_dir(&data_dir, SessionLogBudgetConfig::default());
    assert!(
        orphan.exists(),
        "concurrent run_session_log_gc_in_data_dir must skip while slot is in_flight"
    );

    drop(held_slot);
    run_session_log_gc_in_data_dir(
        &data_dir,
        SessionLogBudgetConfig {
            gc_throttle_interval: Duration::ZERO,
            ..SessionLogBudgetConfig::default()
        },
    );
    assert!(
        !orphan.exists(),
        "GC must run once in_flight slot is released and interval elapsed"
    );
}

#[test]
fn scheduled_gc_protects_active_log_paths_from_broadcaster_without_db_reference() {
    let (_temp, data_dir) = setup();
    let active_snapshot_log = stale_orphan(&data_dir, "active-broadcaster.jsonl");
    let inactive_orphan = stale_orphan(&data_dir, "inactive-orphan.jsonl");

    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(77);
    let mut envelope = sample_envelope(77);
    broadcaster.append_log_envelope_locked(&mut envelope, &active_snapshot_log.to_string_lossy());
    // append_log_envelope_locked 会写入并刷新 mtime，这里重新置回超宽限期以锁定活跃句柄保护而非宽限期保护。
    let old = SystemTime::now() - Duration::from_secs(20 * 60);
    File::options()
        .write(true)
        .open(&active_snapshot_log)
        .expect("open active log")
        .set_modified(old)
        .expect("backdate active log");

    let broadcaster_for_provider = broadcaster.clone();
    let _provider = ScopedProviderGuard::install(Arc::new(move || {
        broadcaster_for_provider.active_log_paths()
    }));

    let handle = spawn_session_log_gc_throttled(&data_dir, SessionLogBudgetConfig::default())
        .expect("scheduled GC should start");
    handle.join().expect("gc thread join");

    assert!(
        active_snapshot_log.is_file(),
        "active broadcaster handle without DB reference must be preserved past grace period"
    );
    assert!(
        !inactive_orphan.exists(),
        "unreferenced inactive stale orphan must still be deleted"
    );
}

#[test]
fn run_session_log_gc_in_data_dir_protects_active_log_paths_from_provider() {
    let (_temp, data_dir) = setup();
    let active_log = stale_orphan(&data_dir, "sync-active.jsonl");
    let inactive_orphan = stale_orphan(&data_dir, "sync-inactive.jsonl");

    let protected = active_log.clone();
    let _provider = ScopedProviderGuard::install(Arc::new(move || [protected.clone()].into()));

    run_session_log_gc_in_data_dir(&data_dir, SessionLogBudgetConfig::default());

    assert!(
        active_log.is_file(),
        "run_session_log_gc_in_data_dir must preserve paths from active_log_paths provider"
    );
    assert!(
        !inactive_orphan.exists(),
        "unreferenced inactive stale orphan must still be deleted"
    );
}
