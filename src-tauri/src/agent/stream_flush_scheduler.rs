use std::collections::HashMap;
#[cfg(test)]
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Instant;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct FlushTimerToken(u64);

struct ScheduledEntry {
    callback: Arc<dyn Fn() + Send + Sync>,
    deadline: Option<Instant>,
}

struct SchedulerState {
    next_token: u64,
    entries: HashMap<u64, ScheduledEntry>,
    shutdown: bool,
}

struct SharedScheduler {
    state: Mutex<SchedulerState>,
    cvar: Condvar,
    #[cfg(test)]
    callback_runs: AtomicUsize,
    #[cfg(test)]
    worker_exited_cleanly: Arc<AtomicBool>,
}

/// 共享单线程 `Condvar::wait_timeout` 定时调度器。
///
/// 空闲无挂起任务时使用 `Condvar::wait` 阻塞，做到零轮询唤醒；
/// 回调执行前会先彻底释放内部互斥锁，避免与外部调用形成锁序死锁。
pub(crate) struct StreamFlushScheduler {
    shared: Arc<SharedScheduler>,
    worker: Option<JoinHandle<()>>,
}

impl Default for StreamFlushScheduler {
    fn default() -> Self {
        Self::new()
    }
}

impl StreamFlushScheduler {
    pub(crate) fn new() -> Self {
        let shared = Arc::new(SharedScheduler {
            state: Mutex::new(SchedulerState {
                next_token: 1,
                entries: HashMap::new(),
                shutdown: false,
            }),
            cvar: Condvar::new(),
            #[cfg(test)]
            callback_runs: AtomicUsize::new(0),
            #[cfg(test)]
            worker_exited_cleanly: Arc::new(AtomicBool::new(false)),
        });
        let worker_shared = Arc::clone(&shared);
        let worker = std::thread::Builder::new()
            .name("stream-flush-scheduler".to_string())
            .spawn(move || run_scheduler_loop(&worker_shared))
            .ok();
        Self { shared, worker }
    }

    pub(crate) fn register(&self, cb: Arc<dyn Fn() + Send + Sync>) -> FlushTimerToken {
        let mut guard = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
        let id = guard.next_token;
        guard.next_token = guard.next_token.saturating_add(1);
        guard.entries.insert(
            id,
            ScheduledEntry {
                callback: cb,
                deadline: None,
            },
        );
        FlushTimerToken(id)
    }

    pub(crate) fn schedule_at(&self, token: FlushTimerToken, deadline: Instant) {
        let mut guard = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
        let prev_earliest = guard.entries.values().filter_map(|e| e.deadline).min();
        let Some(entry) = guard.entries.get_mut(&token.0) else {
            return;
        };
        let updated = match entry.deadline {
            Some(prev) => prev.min(deadline),
            None => deadline,
        };
        entry.deadline = Some(updated);
        if prev_earliest.is_none_or(|prev| updated < prev) {
            self.shared.cvar.notify_one();
        }
    }

    pub(crate) fn cancel(&self, token: FlushTimerToken) {
        let mut guard = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.entries.get_mut(&token.0) {
            entry.deadline = None;
        }
    }

    pub(crate) fn unregister(&self, token: FlushTimerToken) {
        let mut guard = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.entries.remove(&token.0);
    }

    #[cfg(test)]
    pub(crate) fn entry_count(&self) -> usize {
        self.shared
            .state
            .lock()
            .map(|guard| guard.entries.len())
            .unwrap_or(0)
    }

    #[cfg(test)]
    pub(crate) fn callback_runs(&self) -> usize {
        self.shared.callback_runs.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn snapshot_callbacks(&self) -> Vec<Arc<dyn Fn() + Send + Sync>> {
        self.shared
            .state
            .lock()
            .map(|guard| {
                guard
                    .entries
                    .values()
                    .map(|entry| Arc::clone(&entry.callback))
                    .collect()
            })
            .unwrap_or_default()
    }

    #[cfg(test)]
    pub(crate) fn worker_exited_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.shared.worker_exited_cleanly)
    }
}

impl Drop for StreamFlushScheduler {
    fn drop(&mut self) {
        {
            let mut guard = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
            guard.shutdown = true;
            self.shared.cvar.notify_one();
        }
        if let Some(handle) = self.worker.take() {
            if handle.thread().id() != std::thread::current().id() {
                let join_res = handle.join();
                #[cfg(test)]
                assert!(join_res.is_ok(), "scheduler worker panicked or self-joined");
                #[cfg(not(test))]
                let _ = join_res;
            }
        }
    }
}

pub(crate) fn global_stream_flush_scheduler() -> &'static Arc<StreamFlushScheduler> {
    static GLOBAL: OnceLock<Arc<StreamFlushScheduler>> = OnceLock::new();
    GLOBAL.get_or_init(|| Arc::new(StreamFlushScheduler::new()))
}

fn run_scheduler_loop(shared: &SharedScheduler) {
    while let Some(callbacks) = next_due_callbacks(shared) {
        for cb in callbacks {
            #[cfg(test)]
            shared.callback_runs.fetch_add(1, Ordering::SeqCst);
            cb();
        }
    }
    #[cfg(test)]
    shared.worker_exited_cleanly.store(true, Ordering::SeqCst);
}

fn next_due_callbacks(shared: &SharedScheduler) -> Option<Vec<Arc<dyn Fn() + Send + Sync>>> {
    let mut guard = shared.state.lock().unwrap_or_else(|e| e.into_inner());
    loop {
        if guard.shutdown {
            return None;
        }
        let now = Instant::now();
        let mut due = Vec::new();
        let mut earliest: Option<Instant> = None;
        for entry in guard.entries.values_mut() {
            let Some(deadline) = entry.deadline else {
                continue;
            };
            if deadline <= now {
                entry.deadline = None;
                due.push(Arc::clone(&entry.callback));
            } else {
                earliest = Some(match earliest {
                    Some(prev) => prev.min(deadline),
                    None => deadline,
                });
            }
        }
        if !due.is_empty() {
            return Some(due);
        }
        guard = match earliest {
            None => shared.cvar.wait(guard).unwrap_or_else(|e| e.into_inner()),
            Some(deadline) => {
                let wait_dur = deadline.saturating_duration_since(now);
                let (next_guard, _) = shared
                    .cvar
                    .wait_timeout(guard, wait_dur)
                    .unwrap_or_else(|e| e.into_inner());
                next_guard
            }
        };
    }
}

#[cfg(test)]
#[path = "stream_flush_scheduler_tests.rs"]
mod tests;
