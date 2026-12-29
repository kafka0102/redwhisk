use std::collections::HashMap;
use std::path::{Path, PathBuf};
#[cfg(test)]
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::agent::broadcaster_persistence::BroadcasterDbPool;
use crate::agent::session_title::{sanitize_auto_session_title, OscTitleScanner};
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;

const TITLE_DEBOUNCE_MS: u64 = 800;
const FINISH_SESSION_WAIT_SECS: u64 = 2;

pub type PtyTitleSink = Arc<dyn Fn(i64, i64, String) + Send + Sync>;

#[derive(Clone)]
pub struct PtyTitleWriter {
    // 声明顺序重要：sender 必须在 _shutdown_guard 之前释放以断开通道唤醒后台线程退出。
    sender: mpsc::Sender<TitleCommand>,
    #[cfg(test)]
    db_pool: Arc<BroadcasterDbPool>,
    #[cfg(test)]
    data_dir: PathBuf,
    #[cfg(test)]
    worker_exited: Arc<AtomicBool>,
    #[cfg(test)]
    finish_dispatch_count: Arc<AtomicUsize>,
    _shutdown_guard: Arc<TitleShutdownGuard>,
}

struct TitleShutdownGuard {
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl Drop for TitleShutdownGuard {
    fn drop(&mut self) {
        if let Ok(mut worker) = self.worker.lock() {
            if let Some(handle) = worker.take() {
                if handle.thread().id() != std::thread::current().id() {
                    let _ = handle.join();
                }
            }
        }
    }
}

enum TitleCommand {
    Update(TitleUpdate),
    FinishSession {
        session_id: i64,
        done: mpsc::SyncSender<()>,
    },
}

#[derive(Debug, Clone)]
struct TitleUpdate {
    project_id: i64,
    session_id: i64,
    title: String,
}

#[derive(Debug, Clone)]
struct PendingTitle {
    project_id: i64,
    session_id: i64,
    title: String,
    due_at: Instant,
}

impl PtyTitleWriter {
    pub fn new<F>(data_dir: PathBuf, on_updated: F) -> Self
    where
        F: Fn(i64, i64) + Send + Sync + 'static,
    {
        Self::with_debounce(
            data_dir,
            Duration::from_millis(TITLE_DEBOUNCE_MS),
            on_updated,
        )
    }

    pub(crate) fn with_debounce<F>(data_dir: PathBuf, debounce: Duration, on_updated: F) -> Self
    where
        F: Fn(i64, i64) + Send + Sync + 'static,
    {
        let (sender, receiver) = mpsc::channel();
        let callback: Arc<dyn Fn(i64, i64) + Send + Sync> = Arc::new(on_updated);
        let db_pool = Arc::new(BroadcasterDbPool::default());
        #[cfg(test)]
        let data_dir_for_test = data_dir.clone();
        #[cfg(test)]
        let worker_exited = Arc::new(AtomicBool::new(false));
        #[cfg(test)]
        let worker_exited_for_thread = Arc::clone(&worker_exited);
        #[cfg(test)]
        let db_pool_for_test = Arc::clone(&db_pool);
        let handle = thread::spawn(move || {
            run_writer(data_dir, debounce, callback, db_pool, receiver);
            #[cfg(test)]
            worker_exited_for_thread.store(true, Ordering::SeqCst);
        });
        Self {
            sender,
            #[cfg(test)]
            db_pool: db_pool_for_test,
            #[cfg(test)]
            data_dir: data_dir_for_test,
            #[cfg(test)]
            worker_exited,
            #[cfg(test)]
            finish_dispatch_count: Arc::new(AtomicUsize::new(0)),
            _shutdown_guard: Arc::new(TitleShutdownGuard {
                worker: Mutex::new(Some(handle)),
            }),
        }
    }

    pub fn record_title(&self, project_id: i64, session_id: i64, title: String) {
        if project_id <= 0 || session_id <= 0 {
            return;
        }
        let Some(clean) = sanitize_auto_session_title(&title) else {
            return;
        };
        let _ = self.sender.send(TitleCommand::Update(TitleUpdate {
            project_id,
            session_id,
            title: clean,
        }));
    }

    pub fn finish_session(&self, session_id: i64) {
        if session_id <= 0 {
            return;
        }
        #[cfg(test)]
        self.finish_dispatch_count.fetch_add(1, Ordering::SeqCst);
        let (done_tx, done_rx) = mpsc::sync_channel(1);
        if self
            .sender
            .send(TitleCommand::FinishSession {
                session_id,
                done: done_tx,
            })
            .is_ok()
        {
            let _ = done_rx.recv_timeout(Duration::from_secs(FINISH_SESSION_WAIT_SECS));
        }
    }

    #[cfg(test)]
    pub(crate) fn db_open_count(&self) -> usize {
        self.db_pool.open_count()
    }

    #[cfg(test)]
    pub(crate) fn invalidate_db_connection_for_test(&self) {
        self.db_pool.invalidate_connection_for_test(&self.data_dir);
    }

    #[cfg(test)]
    pub(crate) fn finish_dispatch_count(&self) -> usize {
        self.finish_dispatch_count.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn worker_exited_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.worker_exited)
    }
}

pub(crate) fn dispatch_osc_titles(
    title_sink: &Mutex<Option<PtyTitleSink>>,
    scanner: Option<&mut OscTitleScanner>,
    data: &[u8],
    project_id: i64,
    session_id: i64,
    registered: bool,
) {
    let Some(scanner) = scanner else {
        return;
    };
    let raw_titles = scanner.feed_titles(data);
    if !registered || project_id <= 0 || session_id <= 0 || raw_titles.is_empty() {
        return;
    }
    let Some(clean) = raw_titles
        .into_iter()
        .filter_map(|raw| sanitize_auto_session_title(&raw))
        .last()
    else {
        return;
    };
    let Ok(guard) = title_sink.lock() else {
        return;
    };
    let Some(sink) = guard.as_ref().map(Arc::clone) else {
        return;
    };
    drop(guard);
    sink(project_id, session_id, clean);
}

fn run_writer(
    data_dir: PathBuf,
    debounce: Duration,
    on_updated: Arc<dyn Fn(i64, i64) + Send + Sync>,
    db_pool: Arc<BroadcasterDbPool>,
    receiver: mpsc::Receiver<TitleCommand>,
) {
    let mut pending: HashMap<i64, PendingTitle> = HashMap::new();
    let mut last_submitted: HashMap<i64, String> = HashMap::new();

    loop {
        let next_due = pending.values().map(|entry| entry.due_at).min();
        let recv_result = match next_due {
            None => receiver.recv().map_err(|_| RecvTimeoutError::Disconnected),
            Some(due) => receiver.recv_timeout(due.saturating_duration_since(Instant::now())),
        };
        match recv_result {
            Ok(TitleCommand::Update(update)) => {
                record_pending(&mut pending, update, debounce);
            }
            Ok(TitleCommand::FinishSession { session_id, done }) => {
                finish_pending_session(
                    &data_dir,
                    &db_pool,
                    &mut pending,
                    &mut last_submitted,
                    &on_updated,
                    session_id,
                );
                let _ = done.send(());
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                flush_due_titles(
                    &data_dir,
                    &db_pool,
                    &mut pending,
                    &mut last_submitted,
                    &on_updated,
                    true,
                );
                break;
            }
        }
        flush_due_titles(
            &data_dir,
            &db_pool,
            &mut pending,
            &mut last_submitted,
            &on_updated,
            false,
        );
    }
}

fn record_pending(
    pending: &mut HashMap<i64, PendingTitle>,
    update: TitleUpdate,
    debounce: Duration,
) {
    pending.insert(
        update.session_id,
        PendingTitle {
            project_id: update.project_id,
            session_id: update.session_id,
            title: update.title,
            due_at: Instant::now() + debounce,
        },
    );
}

fn finish_pending_session(
    data_dir: &Path,
    db_pool: &BroadcasterDbPool,
    pending: &mut HashMap<i64, PendingTitle>,
    last_submitted: &mut HashMap<i64, String>,
    on_updated: &Arc<dyn Fn(i64, i64) + Send + Sync>,
    session_id: i64,
) {
    if let Some(item) = pending.remove(&session_id) {
        persist_pending_items(data_dir, db_pool, vec![item], last_submitted, on_updated);
    }
    last_submitted.remove(&session_id);
}

fn flush_due_titles(
    data_dir: &Path,
    db_pool: &BroadcasterDbPool,
    pending: &mut HashMap<i64, PendingTitle>,
    last_submitted: &mut HashMap<i64, String>,
    on_updated: &Arc<dyn Fn(i64, i64) + Send + Sync>,
    flush_all: bool,
) {
    let now = Instant::now();
    let due_ids: Vec<i64> = pending
        .iter()
        .filter(|(_, item)| flush_all || item.due_at <= now)
        .map(|(&session_id, _)| session_id)
        .collect();
    if due_ids.is_empty() {
        return;
    }

    let items: Vec<PendingTitle> = due_ids
        .into_iter()
        .filter_map(|session_id| pending.remove(&session_id))
        .collect();
    persist_pending_items(data_dir, db_pool, items, last_submitted, on_updated);
}

fn persist_pending_items(
    data_dir: &Path,
    db_pool: &BroadcasterDbPool,
    items: Vec<PendingTitle>,
    last_submitted: &mut HashMap<i64, String>,
    on_updated: &Arc<dyn Fn(i64, i64) + Send + Sync>,
) {
    let to_write: Vec<PendingTitle> = items
        .into_iter()
        .filter(|item| last_submitted.get(&item.session_id) != Some(&item.title))
        .collect();
    if to_write.is_empty() {
        return;
    }

    let updated_at = current_epoch_millis();
    let Ok(updated) = db_pool.with_connection(data_dir, |conn| {
        let tx = crate::db::transaction::begin_immediate_transaction(conn)?;
        let mut emitted = Vec::new();
        {
            let repo = AgentSessionStandaloneRepository::new(&tx);
            for item in &to_write {
                if repo.update_auto_title_if_unlocked(item.session_id, &item.title, updated_at)? {
                    emitted.push((item.project_id, item.session_id));
                }
            }
        }
        tx.commit()?;
        Ok(emitted)
    }) else {
        return;
    };

    for item in to_write {
        last_submitted.insert(item.session_id, item.title);
    }
    for (project_id, session_id) in updated {
        on_updated(project_id, session_id);
    }
}

fn current_epoch_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
#[path = "pty_title_writer_tests.rs"]
mod tests;
