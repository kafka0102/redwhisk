use std::collections::HashMap;
use std::path::{Path, PathBuf};
#[cfg(test)]
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::agent::broadcaster_persistence::BroadcasterDbPool;
use crate::agent::pty_session_manager::PtyOutputEvent;
use crate::agent::terminal_log_tail::safe_terminal_log_tail_start;
use crate::db::agent_session_repository::AgentSessionRepository;

const FLUSH_AFTER_QUIET_MS: u64 = 750;
const FLUSH_MAX_LATENCY_MS: u64 = 2_000;
const LATEST_OUTPUT_MAX_CHARS: usize = 500;
const OUTPUT_BUFFER_MAX_CHARS: usize = 4_000;
const RAW_TAIL_MAX_BYTES: usize = 16 * 1024;
const FINISH_SESSION_WAIT_SECS: u64 = 2;

#[derive(Clone)]
pub struct LatestOutputWriter {
    shared: Arc<SharedWriter>,
    _shutdown_guard: Arc<WriterShutdownGuard>,
}

struct SharedWriter {
    data_dir: PathBuf,
    queue: Mutex<SharedOutputQueue>,
    cvar: Condvar,
    states: Mutex<HashMap<i64, SessionOutputState>>,
    db_pool: BroadcasterDbPool,
    #[cfg(test)]
    worker_exited: Arc<AtomicBool>,
    #[cfg(test)]
    finish_dispatch_count: AtomicUsize,
}

struct WriterShutdownGuard {
    shared: Arc<SharedWriter>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl Drop for WriterShutdownGuard {
    fn drop(&mut self) {
        {
            let mut queue = self
                .shared
                .queue
                .lock()
                .unwrap_or_else(|err| err.into_inner());
            queue.shutdown = true;
            self.shared.cvar.notify_one();
        }
        if let Ok(mut worker) = self.worker.lock() {
            if let Some(handle) = worker.take() {
                if handle.thread().id() != std::thread::current().id() {
                    let _ = handle.join();
                }
            }
        }
    }
}

#[derive(Debug, Default)]
struct PendingRawTail {
    latest_sequence: u64,
    bytes: Vec<u8>,
}

#[derive(Debug, Clone, Copy)]
struct DirtyWindow {
    first_dirty_at: Instant,
    last_event_at: Instant,
}

struct FinishSessionRequest {
    session_id: i64,
    done: mpsc::SyncSender<()>,
}

#[derive(Default)]
struct SharedOutputQueue {
    pending_raw: HashMap<i64, PendingRawTail>,
    dirty_window: Option<DirtyWindow>,
    finish_requests: Vec<FinishSessionRequest>,
    shutdown: bool,
}

#[derive(Debug, Clone)]
struct PendingOutput {
    session_id: i64,
    text: String,
}

#[derive(Debug, Default)]
struct SessionOutputState {
    buffer: String,
    pending: Option<PendingOutput>,
}

struct WriterBatch {
    drained: Vec<(i64, Vec<u8>)>,
    finish_requests: Vec<FinishSessionRequest>,
    only_finished_sessions: bool,
    shutdown: bool,
}

impl LatestOutputWriter {
    pub fn new(data_dir: PathBuf) -> Self {
        let shared = Arc::new(SharedWriter {
            data_dir,
            queue: Mutex::new(SharedOutputQueue::default()),
            cvar: Condvar::new(),
            states: Mutex::new(HashMap::new()),
            db_pool: BroadcasterDbPool::default(),
            #[cfg(test)]
            worker_exited: Arc::new(AtomicBool::new(false)),
            #[cfg(test)]
            finish_dispatch_count: AtomicUsize::new(0),
        });
        let worker_shared = Arc::clone(&shared);
        let handle = thread::spawn(move || run_writer(&worker_shared));
        Self {
            _shutdown_guard: Arc::new(WriterShutdownGuard {
                shared: Arc::clone(&shared),
                worker: Mutex::new(Some(handle)),
            }),
            shared,
        }
    }

    pub fn record_terminal_output(&self, event: &PtyOutputEvent) {
        if event.session_id <= 0 {
            return;
        }
        if event.data.is_empty() {
            return;
        }
        let mut queue = self
            .shared
            .queue
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let tail = queue.pending_raw.entry(event.session_id).or_default();
        if event.sequence <= tail.latest_sequence {
            return;
        }
        tail.latest_sequence = event.sequence;
        tail.bytes.extend_from_slice(&event.data);
        if tail.bytes.len() > RAW_TAIL_MAX_BYTES {
            let start = safe_terminal_log_tail_start(&tail.bytes, RAW_TAIL_MAX_BYTES);
            if start > 0 {
                tail.bytes.drain(..start);
            }
        }
        let now = Instant::now();
        let was_clean = queue.dirty_window.is_none();
        match &mut queue.dirty_window {
            Some(window) => {
                window.last_event_at = now;
            }
            None => {
                queue.dirty_window = Some(DirtyWindow {
                    first_dirty_at: now,
                    last_event_at: now,
                });
            }
        }
        if was_clean {
            self.shared.cvar.notify_one();
        }
    }

    pub fn finish_session(&self, session_id: i64) {
        if session_id <= 0 {
            return;
        }
        #[cfg(test)]
        self.shared
            .finish_dispatch_count
            .fetch_add(1, Ordering::SeqCst);
        let (done_tx, done_rx) = mpsc::sync_channel(1);
        {
            let mut queue = self
                .shared
                .queue
                .lock()
                .unwrap_or_else(|err| err.into_inner());
            queue.finish_requests.push(FinishSessionRequest {
                session_id,
                done: done_tx,
            });
            self.shared.cvar.notify_one();
        }
        let _ = done_rx.recv_timeout(Duration::from_secs(FINISH_SESSION_WAIT_SECS));
    }
}

fn next_writer_batch(
    shared: &SharedWriter,
    quiet_window: Duration,
    max_latency: Duration,
) -> WriterBatch {
    let mut queue = shared.queue.lock().unwrap_or_else(|err| err.into_inner());
    loop {
        if queue.shutdown {
            let drained = drain_all_pending_raw(&mut queue);
            queue.dirty_window = None;
            let finish_requests = std::mem::take(&mut queue.finish_requests);
            return WriterBatch {
                drained,
                finish_requests,
                only_finished_sessions: false,
                shutdown: true,
            };
        }

        if !queue.finish_requests.is_empty() {
            let finish_requests = std::mem::take(&mut queue.finish_requests);
            let mut drained = Vec::new();
            for req in &finish_requests {
                if let Some(tail) = queue.pending_raw.remove(&req.session_id) {
                    if !tail.bytes.is_empty() {
                        drained.push((req.session_id, tail.bytes));
                    }
                }
            }
            if !queue
                .pending_raw
                .values()
                .any(|tail| !tail.bytes.is_empty())
            {
                queue.dirty_window = None;
            }
            return WriterBatch {
                drained,
                finish_requests,
                only_finished_sessions: true,
                shutdown: false,
            };
        }

        if let Some(window) = queue.dirty_window {
            let due =
                (window.last_event_at + quiet_window).min(window.first_dirty_at + max_latency);
            let now = Instant::now();
            if now >= due {
                let drained = drain_all_pending_raw(&mut queue);
                queue.dirty_window = None;
                return WriterBatch {
                    drained,
                    finish_requests: Vec::new(),
                    only_finished_sessions: false,
                    shutdown: false,
                };
            }
            let wait_for = due.saturating_duration_since(now);
            let (next_guard, _) = shared
                .cvar
                .wait_timeout(queue, wait_for)
                .unwrap_or_else(|err| err.into_inner());
            queue = next_guard;
        } else {
            queue = shared
                .cvar
                .wait(queue)
                .unwrap_or_else(|err| err.into_inner());
        }
    }
}

fn run_writer(shared: &SharedWriter) {
    let quiet_window = Duration::from_millis(FLUSH_AFTER_QUIET_MS);
    let max_latency = Duration::from_millis(FLUSH_MAX_LATENCY_MS);

    loop {
        let batch = next_writer_batch(shared, quiet_window, max_latency);
        let updates = {
            let mut states = shared.states.lock().unwrap_or_else(|err| err.into_inner());
            for (session_id, bytes) in batch.drained {
                apply_raw_chunk(&mut states, session_id, &bytes);
            }
            if batch.only_finished_sessions {
                batch
                    .finish_requests
                    .iter()
                    .filter_map(|req| {
                        states
                            .get_mut(&req.session_id)
                            .and_then(|state| state.pending.take())
                    })
                    .collect::<Vec<_>>()
            } else {
                states
                    .values_mut()
                    .filter_map(|state| state.pending.take())
                    .collect::<Vec<_>>()
            }
        };
        flush_updates(&shared.data_dir, &shared.db_pool, updates);
        if !batch.finish_requests.is_empty() {
            let mut states = shared.states.lock().unwrap_or_else(|err| err.into_inner());
            for req in &batch.finish_requests {
                states.remove(&req.session_id);
            }
        }
        for req in batch.finish_requests {
            let _ = req.done.send(());
        }
        if batch.shutdown {
            #[cfg(test)]
            shared.worker_exited.store(true, Ordering::SeqCst);
            break;
        }
    }
}

fn drain_all_pending_raw(queue: &mut SharedOutputQueue) -> Vec<(i64, Vec<u8>)> {
    let mut drained = Vec::new();
    for (&session_id, tail) in queue.pending_raw.iter_mut() {
        if !tail.bytes.is_empty() {
            drained.push((session_id, std::mem::take(&mut tail.bytes)));
        }
    }
    drained
}

fn apply_raw_chunk(states: &mut HashMap<i64, SessionOutputState>, session_id: i64, data: &[u8]) {
    let fragment = terminal_text_fragment(data);
    if fragment.is_empty() {
        return;
    }

    let state = states.entry(session_id).or_default();
    state.buffer.push_str(&fragment);
    truncate_output_buffer(&mut state.buffer);

    let Some(text) = latest_output_text(&state.buffer) else {
        return;
    };

    state.pending = Some(PendingOutput { session_id, text });
}

fn flush_updates(data_dir: &Path, db_pool: &BroadcasterDbPool, updates: Vec<PendingOutput>) {
    if updates.is_empty() {
        return;
    }

    let updated_at = current_epoch_millis();
    let _ = db_pool.with_connection(data_dir, |conn| {
        let tx = conn.unchecked_transaction()?;
        {
            let repository = AgentSessionRepository::new(&tx);
            for update in &updates {
                repository.update_latest_output(update.session_id, &update.text, updated_at)?;
            }
        }
        tx.commit()?;
        Ok(())
    });
}

fn current_epoch_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn terminal_text_fragment(data: &[u8]) -> String {
    let raw = String::from_utf8_lossy(data);
    strip_terminal_controls(&raw).replace('\r', "\n")
}

fn latest_output_text(text: &str) -> Option<String> {
    let latest_line = text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())?;

    let truncated = latest_line
        .chars()
        .take(LATEST_OUTPUT_MAX_CHARS)
        .collect::<String>();
    if truncated.is_empty() {
        None
    } else {
        Some(truncated)
    }
}

fn truncate_output_buffer(buffer: &mut String) {
    if buffer.len() <= OUTPUT_BUFFER_MAX_CHARS {
        return;
    }
    let Some((cut_idx, _)) = buffer.char_indices().rev().nth(OUTPUT_BUFFER_MAX_CHARS - 1) else {
        return;
    };
    if cut_idx > 0 {
        buffer.drain(..cut_idx);
    }
}

fn strip_terminal_controls(input: &str) -> String {
    let mut output = String::new();
    let mut chars = input.chars().peekable();

    while let Some(character) = chars.next() {
        if character == '\u{1b}' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if next == '\u{7}' {
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
            continue;
        }

        if character.is_control() && character != '\n' && character != '\r' && character != '\t' {
            continue;
        }

        output.push(character);
    }

    output
}

#[cfg(test)]
#[path = "latest_output_writer_tests.rs"]
mod tests;
