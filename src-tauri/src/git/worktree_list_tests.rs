use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Barrier, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tempfile::tempdir;

use super::{
    cache_key, invalidate_in_state, load_coalesced, load_coalesced_with_ttl, CoalesceState,
    DEFAULT_CACHE_TTL,
};
use crate::git::worktree::GitWorktreeError;
use crate::types::session_workspace::CodeWorkspaceRoot;

struct FakeClock {
    base: Instant,
    offset_ms: AtomicU64,
}

impl FakeClock {
    fn new() -> Self {
        Self {
            base: Instant::now(),
            offset_ms: AtomicU64::new(0),
        }
    }

    fn now(&self) -> Instant {
        self.base + Duration::from_millis(self.offset_ms.load(Ordering::SeqCst))
    }

    fn advance(&self, delta: Duration) {
        self.offset_ms
            .fetch_add(delta.as_millis() as u64, Ordering::SeqCst);
    }
}

fn key() -> PathBuf {
    PathBuf::from("/tmp/redwhisk-worktree-list")
}

fn sample_root(branch: &str) -> CodeWorkspaceRoot {
    CodeWorkspaceRoot {
        branch: branch.to_string(),
        path: format!("/tmp/redwhisk-worktree-list/{branch}"),
        is_project_root: false,
    }
}

fn load_ok(
    state: &Mutex<CoalesceState>,
    clock: &FakeClock,
    calls: &AtomicUsize,
    branch: &str,
) -> Vec<CodeWorkspaceRoot> {
    load_coalesced_with_ttl(
        state,
        key(),
        || clock.now(),
        DEFAULT_CACHE_TTL,
        || {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(vec![sample_root(branch)])
        },
    )
    .expect("load ok")
}

fn load_err(
    state: &Mutex<CoalesceState>,
    clock: &FakeClock,
    calls: &AtomicUsize,
) -> Result<Vec<CodeWorkspaceRoot>, GitWorktreeError> {
    load_coalesced_with_ttl(
        state,
        key(),
        || clock.now(),
        DEFAULT_CACHE_TTL,
        || {
            calls.fetch_add(1, Ordering::SeqCst);
            Err(GitWorktreeError::InvalidRepoPath("busy".to_string()))
        },
    )
}

#[test]
fn concurrent_callers_share_one_worktree_list() {
    let state = Arc::new(Mutex::new(CoalesceState::new()));
    let calls = Arc::new(AtomicUsize::new(0));
    let barrier = Arc::new(Barrier::new(8));
    let mut handles = Vec::new();

    for _ in 0..8 {
        let calls = Arc::clone(&calls);
        let barrier = Arc::clone(&barrier);
        let state = Arc::clone(&state);
        handles.push(thread::spawn(move || {
            barrier.wait();
            load_coalesced(&state, key(), || {
                calls.fetch_add(1, Ordering::SeqCst);
                thread::sleep(Duration::from_millis(40));
                Ok(Vec::new())
            })
            .expect("shared list")
        }));
    }

    for handle in handles {
        handle.join().expect("worker");
    }
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn positive_cache_hits_within_ttl_and_reloads_after_expiry() {
    let state = Mutex::new(CoalesceState::new());
    let clock = FakeClock::new();
    let calls = AtomicUsize::new(0);

    assert_eq!(
        load_ok(&state, &clock, &calls, "first"),
        vec![sample_root("first")]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    clock.advance(Duration::from_secs(1));
    assert_eq!(
        load_ok(&state, &clock, &calls, "unexpected"),
        vec![sample_root("first")]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    clock.advance(Duration::from_secs(1));
    assert_eq!(
        load_ok(&state, &clock, &calls, "second"),
        vec![sample_root("second")]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[test]
fn failed_worktree_list_is_not_reused_and_allows_recovery() {
    let state = Mutex::new(CoalesceState::new());
    let clock = FakeClock::new();
    let calls = AtomicUsize::new(0);

    assert!(load_err(&state, &clock, &calls).is_err());
    clock.advance(Duration::from_millis(500));
    assert!(load_err(&state, &clock, &calls).is_err());
    assert_eq!(calls.load(Ordering::SeqCst), 2);

    clock.advance(Duration::from_millis(100));
    assert_eq!(
        load_ok(&state, &clock, &calls, "recovered"),
        vec![sample_root("recovered")]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 3);

    clock.advance(DEFAULT_CACHE_TTL);
    assert!(load_err(&state, &clock, &calls).is_err());
    assert_eq!(calls.load(Ordering::SeqCst), 4);

    clock.advance(Duration::from_millis(100));
    assert_eq!(
        load_ok(&state, &clock, &calls, "fresh"),
        vec![sample_root("fresh")]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 5);
}

#[test]
fn invalidate_clears_positive_cache_within_ttl() {
    let state = Mutex::new(CoalesceState::new());
    let clock = FakeClock::new();
    let calls = AtomicUsize::new(0);

    assert_eq!(
        load_ok(&state, &clock, &calls, "before"),
        vec![sample_root("before")]
    );
    clock.advance(Duration::from_millis(500));
    assert_eq!(
        load_ok(&state, &clock, &calls, "unexpected"),
        vec![sample_root("before")]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    invalidate_in_state(&state, &key());
    clock.advance(Duration::from_millis(100));
    assert_eq!(
        load_ok(&state, &clock, &calls, "after"),
        vec![sample_root("after")]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

fn spawn_blocking_load(
    state: &Arc<Mutex<CoalesceState>>,
    clock: &Arc<FakeClock>,
    calls: &Arc<AtomicUsize>,
    branch: &'static str,
) -> (
    Arc<Barrier>,
    Arc<Barrier>,
    thread::JoinHandle<Vec<CodeWorkspaceRoot>>,
) {
    let entered = Arc::new(Barrier::new(2));
    let release = Arc::new(Barrier::new(2));
    let (s, c, k, e, r) = (
        Arc::clone(state),
        Arc::clone(clock),
        Arc::clone(calls),
        Arc::clone(&entered),
        Arc::clone(&release),
    );
    let handle = thread::spawn(move || {
        load_coalesced_with_ttl(
            &s,
            key(),
            || c.now(),
            DEFAULT_CACHE_TTL,
            || {
                k.fetch_add(1, Ordering::SeqCst);
                e.wait();
                r.wait();
                Ok(vec![sample_root(branch)])
            },
        )
        .expect("blocking load")
    });
    (entered, release, handle)
}

#[test]
fn inflight_invalidate_prevents_stale_cache_write() {
    let state = Arc::new(Mutex::new(CoalesceState::new()));
    let clock = Arc::new(FakeClock::new());
    let calls = Arc::new(AtomicUsize::new(0));
    let (entered, release, handle) = spawn_blocking_load(&state, &clock, &calls, "old");

    entered.wait();
    invalidate_in_state(&state, &key());
    release.wait();

    assert_eq!(handle.join().expect("worker"), vec![sample_root("old")]);

    clock.advance(Duration::from_millis(100));
    assert_eq!(
        load_ok(&state, &clock, &calls, "new"),
        vec![sample_root("new")]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);

    clock.advance(Duration::from_millis(100));
    assert_eq!(
        load_ok(&state, &clock, &calls, "unexpected"),
        vec![sample_root("new")]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[test]
fn cache_key_canonicalizes_existing_and_falls_back_when_missing() {
    let temp = tempdir().expect("temp dir");
    let sub = temp.path().join("sub");
    std::fs::create_dir_all(&sub).expect("create sub");
    let unnormalized = sub.join("..").join("sub");
    assert_eq!(
        cache_key(&unnormalized),
        sub.canonicalize().expect("canonical")
    );

    let missing = Path::new("/nonexistent/redwhisk/worktree-cache-missing");
    assert_eq!(cache_key(missing), missing.to_path_buf());
}

#[test]
fn inflight_invalidate_detaches_old_flight_for_immediate_reload() {
    let state = Arc::new(Mutex::new(CoalesceState::new()));
    let clock = Arc::new(FakeClock::new());
    let calls = Arc::new(AtomicUsize::new(0));
    let (old_entered, old_release, old_handle) = spawn_blocking_load(&state, &clock, &calls, "old");

    old_entered.wait();
    invalidate_in_state(&state, &key());
    assert!(!state.lock().expect("lock").inflight.contains_key(&key()));

    let (new_entered, new_release, fresh_handle) =
        spawn_blocking_load(&state, &clock, &calls, "new");

    new_entered.wait();
    old_release.wait();
    assert_eq!(
        old_handle.join().expect("old worker"),
        vec![sample_root("old")]
    );

    let (w_tx, w_rx) = mpsc::channel();
    let (state_w, clock_w, calls_w) = (Arc::clone(&state), Arc::clone(&clock), Arc::clone(&calls));
    let waiter_handle = thread::spawn(move || {
        let res = load_ok(&state_w, &clock_w, &calls_w, "waiter-must-coalesce");
        let _ = w_tx.send(res);
    });
    loop {
        let guard = state.lock().expect("lock");
        let flight = guard
            .inflight
            .get(&key())
            .expect("fresh flight must remain inflight after old flight finishes");
        if Arc::strong_count(flight) >= 3 {
            break;
        }
        drop(guard);
        thread::yield_now();
    }

    new_release.wait();
    assert_eq!(
        fresh_handle.join().expect("fresh worker"),
        vec![sample_root("new")]
    );
    assert_eq!(
        w_rx.recv_timeout(Duration::from_secs(2))
            .expect("waiter coalesced onto new flight"),
        vec![sample_root("new")]
    );
    waiter_handle.join().expect("waiter worker");
    assert_eq!(calls.load(Ordering::SeqCst), 2);

    clock.advance(Duration::from_millis(100));
    assert_eq!(
        load_ok(&state, &clock, &calls, "unexpected"),
        vec![sample_root("new")]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}
