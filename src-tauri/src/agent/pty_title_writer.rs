use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::agent::session_title::{sanitize_auto_session_title, OscTitleScanner};
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::db::connection::DatabaseConfig;

const TITLE_DEBOUNCE_MS: u64 = 800;

pub type PtyTitleSink = Arc<dyn Fn(i64, i64, String) + Send + Sync>;

#[derive(Clone)]
pub struct PtyTitleWriter {
    sender: mpsc::Sender<TitleUpdate>,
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
        thread::spawn(move || run_writer(data_dir, debounce, callback, receiver));
        Self { sender }
    }

    pub fn record_title(&self, project_id: i64, session_id: i64, title: String) {
        if project_id <= 0 || session_id <= 0 {
            return;
        }
        let Some(clean) = sanitize_auto_session_title(&title) else {
            return;
        };
        let _ = self.sender.send(TitleUpdate {
            project_id,
            session_id,
            title: clean,
        });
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
    receiver: mpsc::Receiver<TitleUpdate>,
) {
    let mut pending: HashMap<i64, PendingTitle> = HashMap::new();
    let mut last_submitted: HashMap<i64, String> = HashMap::new();

    loop {
        let next_due = pending.values().map(|entry| entry.due_at).min();
        match next_due {
            None => match receiver.recv() {
                Ok(update) => record_pending(&mut pending, update, debounce),
                Err(_) => break,
            },
            Some(due) => {
                let wait = due.saturating_duration_since(Instant::now());
                match receiver.recv_timeout(wait) {
                    Ok(update) => {
                        record_pending(&mut pending, update, debounce);
                        flush_due_titles(
                            &data_dir,
                            &mut pending,
                            &mut last_submitted,
                            &on_updated,
                            false,
                        );
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        flush_due_titles(
                            &data_dir,
                            &mut pending,
                            &mut last_submitted,
                            &on_updated,
                            false,
                        );
                    }
                    Err(RecvTimeoutError::Disconnected) => {
                        flush_due_titles(
                            &data_dir,
                            &mut pending,
                            &mut last_submitted,
                            &on_updated,
                            true,
                        );
                        break;
                    }
                }
            }
        }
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

fn flush_due_titles(
    data_dir: &PathBuf,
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

    let mut to_write = Vec::new();
    for session_id in due_ids {
        if let Some(item) = pending.remove(&session_id) {
            if last_submitted.get(&session_id) != Some(&item.title) {
                to_write.push(item);
            }
        }
    }
    if to_write.is_empty() {
        return;
    }

    let Ok(database) = DatabaseConfig::new(data_dir).open() else {
        return;
    };
    let updated_at = current_epoch_millis();
    let repo = AgentSessionStandaloneRepository::new(&database.connection);
    for item in to_write {
        last_submitted.insert(item.session_id, item.title.clone());
        if repo
            .update_auto_title_if_unlocked(item.session_id, &item.title, updated_at)
            .unwrap_or(false)
        {
            on_updated(item.project_id, item.session_id);
        }
    }
}

fn current_epoch_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use rusqlite::{params, Connection};

    use super::PtyTitleWriter;
    use crate::db::agent_session_repository::AgentSessionRepository;
    use crate::db::agent_session_standalone_repository::{
        AgentSessionStandaloneRepository, StandaloneSessionInsert,
    };
    use crate::db::connection::DatabaseConfig;
    use crate::db::migrations::MigrationRunner;
    use crate::types::agent_session::{SessionTitleSource, WorkspaceMode, WorktreeOwner};

    fn seed_db(data_dir: &std::path::Path) -> (Connection, i64, i64, i64) {
        let db = DatabaseConfig::new(data_dir).open().expect("open db");
        MigrationRunner::default()
            .run(&db.connection)
            .expect("migrate");
        db.connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
                [],
            )
            .expect("project");
        db.connection
            .execute(
                "INSERT INTO agent_profiles (
                   id, name, agent_type, command, scope, project_id, mode, dangerous,
                   default_skill, prompt_template, del, display_mode, enabled
                 ) VALUES (
                   10, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1,
                   '', '', 0, 'tui', 1
                 )",
                [],
            )
            .expect("profile");
        db.connection
            .execute(
                "INSERT INTO issues (
                   id, project_id, number, title, description, status, created_at, updated_at, del
                 ) VALUES (50, 1, 1, 'Issue 1', '', 'running', 1, 1, 0)",
                [],
            )
            .expect("issue");

        let mut conn = db.connection;
        let tx = conn.transaction().expect("tx");
        let standalone_unlocked =
            AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
                &tx,
                StandaloneSessionInsert {
                    project_id: 1,
                    title: None,
                    title_source: SessionTitleSource::Placeholder,
                    agent_profile_id: 10,
                    working_dir: "/tmp/redwhisk",
                    command_snapshot: "codex",
                    prompt_snapshot: "",
                    workspace_mode: &WorkspaceMode::CurrentBranch,
                    target_branch: Some("main"),
                    workspace_branch: Some("main"),
                    workspace_path: Some("/tmp/redwhisk"),
                    origin_branch: Some("main"),
                    worktree_owner: WorktreeOwner::External,
                    worktree_root_path: None,
                    worktree_setup_command: None,
                    log_path: "/tmp/s1.log",
                    display_mode: "tui",
                    startup_model: None,
                    started_at: 100,
                },
            )
            .expect("unlocked");
        let standalone_locked =
            AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
                &tx,
                StandaloneSessionInsert {
                    project_id: 1,
                    title: Some("Locked By User"),
                    title_source: SessionTitleSource::User,
                    agent_profile_id: 10,
                    working_dir: "/tmp/redwhisk",
                    command_snapshot: "codex",
                    prompt_snapshot: "",
                    workspace_mode: &WorkspaceMode::CurrentBranch,
                    target_branch: Some("main"),
                    workspace_branch: Some("main"),
                    workspace_path: Some("/tmp/redwhisk"),
                    origin_branch: Some("main"),
                    worktree_owner: WorktreeOwner::External,
                    worktree_root_path: None,
                    worktree_setup_command: None,
                    log_path: "/tmp/s2.log",
                    display_mode: "tui",
                    startup_model: None,
                    started_at: 101,
                },
            )
            .expect("locked");
        tx.execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, title_source, agent_profile_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               log_path, last_active_at, started_at, del
             ) VALUES (
               999, 1, 99, 50, 'Linked Issue Title', 'auto', 10,
               'running', 'none', '/tmp/redwhisk', 'codex', '', '/tmp/s3.log', 102, 102, 0
             )",
            params![],
        )
        .expect("linked issue session");
        tx.commit().expect("commit");
        (conn, standalone_unlocked.id, standalone_locked.id, 999)
    }

    fn wait_until<F: Fn() -> bool>(timeout: Duration, predicate: F) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if predicate() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        predicate()
    }

    #[test]
    fn debounce_coalesces_titles_and_respects_user_lock_and_issue_guard() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (conn, unlocked_id, locked_id, issue_session_id) = seed_db(temp.path());
        let emitted: Arc<Mutex<Vec<(i64, i64)>>> = Arc::new(Mutex::new(Vec::new()));
        let emitted_clone = Arc::clone(&emitted);

        let writer = PtyTitleWriter::with_debounce(
            temp.path().to_path_buf(),
            Duration::from_millis(80),
            move |project_id, session_id| {
                emitted_clone
                    .lock()
                    .expect("lock emitted")
                    .push((project_id, session_id));
            },
        );

        writer.record_title(1, unlocked_id, "First draft".to_string());
        writer.record_title(1, unlocked_id, "⠋ Working...".to_string());
        writer.record_title(1, unlocked_id, "✳ Final clean title".to_string());
        writer.record_title(1, locked_id, "Overwrite attempt".to_string());
        writer.record_title(1, issue_session_id, "Issue overwrite attempt".to_string());

        assert!(
            wait_until(Duration::from_secs(2), || {
                emitted.lock().expect("lock emitted").len() == 1
            }),
            "expected single debounced emit for unlocked standalone session"
        );
        // Allow any trailing flush window to settle before checking locked/issue guards.
        std::thread::sleep(Duration::from_millis(150));

        assert_eq!(
            *emitted.lock().expect("lock emitted"),
            vec![(1, unlocked_id)]
        );
        let session_repo = AgentSessionRepository::new(&conn);
        let standalone_repo = AgentSessionStandaloneRepository::new(&conn);
        assert_eq!(
            session_repo
                .find_by_id(unlocked_id)
                .unwrap()
                .unwrap()
                .title
                .as_deref(),
            Some("Final clean title")
        );
        assert_eq!(
            standalone_repo
                .title_source_for_session(unlocked_id)
                .unwrap()
                .as_deref(),
            Some("auto")
        );
        assert_eq!(
            session_repo
                .find_by_id(locked_id)
                .unwrap()
                .unwrap()
                .title
                .as_deref(),
            Some("Locked By User")
        );
        assert_eq!(
            session_repo
                .find_by_id(issue_session_id)
                .unwrap()
                .unwrap()
                .title
                .as_deref(),
            Some("Linked Issue Title")
        );
    }
}
