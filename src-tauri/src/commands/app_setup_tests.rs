use std::path::Path;
use std::sync::{Arc, Mutex, RwLock};

use rusqlite::params;

use super::run_startup_database_pipeline_with;
use crate::db::agent_session_maintenance_repository::SOFT_DELETE_GC_TTL_MS;
use crate::db::connection::DatabaseConfig;
use crate::local_data_service::LocalDataService;
use crate::types::errors::{CommandError, CommandErrorCode};

fn create_freelist_bloat(data_dir: &Path) -> (i64, i64) {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .expect("open initialized db for bloat");
    let padding = "p".repeat(4096);
    {
        let tx = database
            .connection
            .unchecked_transaction()
            .expect("begin tx");
        for id in 1..=120 {
            let name = format!("startup-bloat-{id}");
            let repo_path = format!("/tmp/startup-bloat-{id}-{padding}");
            tx.execute(
                "INSERT INTO projects (name, repo_path, created_at, last_opened_at)
                 VALUES (?1, ?2, 1, 1)",
                params![name, repo_path],
            )
            .expect("insert bloat");
        }
        tx.commit().expect("commit bloat");
    }
    database
        .connection
        .execute("DELETE FROM projects WHERE name LIKE 'startup-bloat-%'", [])
        .expect("delete bloat");
    let freelist: i64 = database
        .connection
        .query_row("PRAGMA freelist_count;", [], |row| row.get(0))
        .expect("freelist");
    let page_count: i64 = database
        .connection
        .query_row("PRAGMA page_count;", [], |row| row.get(0))
        .expect("page_count");
    assert!(freelist > 0);
    (freelist, page_count)
}

#[test]
fn startup_database_pipeline_runs_steps_in_order_after_releasing_lock_and_reclaims_freelist() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    // 预先初始化并造出 freelist 碎片，验证启动链会复用已初始化目录并在末尾回收空闲页。
    let mut preload = LocalDataService::new();
    preload.initialize(temp_dir.path()).expect("preload");
    let (freelist_before, page_count_before) = create_freelist_bloat(temp_dir.path());

    let local_data = Arc::new(RwLock::new(LocalDataService::new()));
    let steps = Arc::new(Mutex::new(Vec::<&'static str>::new()));

    let steps_outbox = Arc::clone(&steps);
    let ld_outbox = Arc::clone(&local_data);
    let dir_outbox = temp_dir.path().to_path_buf();

    let steps_recover = Arc::clone(&steps);
    let steps_seed = Arc::clone(&steps);

    run_startup_database_pipeline_with(
        &local_data,
        temp_dir.path(),
        |_| false,
        1_000_000_000_000,
        || {
            assert!(
                ld_outbox.try_write().is_ok(),
                "local_data lock must be released before outbox worker starts"
            );
            assert!(
                ld_outbox
                    .read()
                    .expect("lock local_data")
                    .is_initialized(&dir_outbox),
                "database must be initialized before outbox worker starts"
            );
            steps_outbox.lock().expect("steps").push("outbox");
        },
        || {
            steps_recover.lock().expect("steps").push("recover");
        },
        |_| {
            steps_seed.lock().expect("steps").push("seed");
            Ok(())
        },
    );

    assert_eq!(
        *steps.lock().expect("steps"),
        vec!["outbox", "recover", "seed"]
    );

    let reopened = DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("reopen after pipeline");
    let freelist_after: i64 = reopened
        .connection
        .query_row("PRAGMA freelist_count;", [], |row| row.get(0))
        .expect("freelist_after");
    let page_count_after: i64 = reopened
        .connection
        .query_row("PRAGMA page_count;", [], |row| row.get(0))
        .expect("page_count_after");
    assert!(freelist_after < freelist_before);
    assert!(page_count_after < page_count_before);
}

#[test]
fn startup_database_pipeline_degrades_gracefully_on_init_failure_and_seed_error() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let file_instead_of_dir = temp_dir.path().join("not-a-dir");
    std::fs::write(&file_instead_of_dir, b"blocking").expect("write file");

    let local_data = RwLock::new(LocalDataService::new());
    let ran_downstream = std::cell::Cell::new(false);
    run_startup_database_pipeline_with(
        &local_data,
        &file_instead_of_dir,
        |_| false,
        1_000_000_000_000,
        || ran_downstream.set(true),
        || ran_downstream.set(true),
        |_| {
            ran_downstream.set(true);
            Ok(())
        },
    );
    assert!(
        !ran_downstream.get(),
        "downstream steps must not run when initialize fails"
    );

    // 初始化成功但 seed 失败时，不应 panic，且仍执行末尾 freelist 回收。
    let ok_dir = tempfile::tempdir().expect("ok dir");
    let ok_local_data = RwLock::new(LocalDataService::new());
    let mut seed_called = false;
    run_startup_database_pipeline_with(
        &ok_local_data,
        ok_dir.path(),
        |_| false,
        1_000_000_000_000,
        || {},
        || {},
        |_| {
            seed_called = true;
            Err(CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "seed failed",
            ))
        },
    );
    assert!(seed_called);

    // local_data 锁已 poison 时也应安全降级返回，不触发下游且不 panic。
    let poisoned = Arc::new(RwLock::new(LocalDataService::new()));
    let poisoned_clone = Arc::clone(&poisoned);
    let _ = std::thread::spawn(move || {
        let _guard = poisoned_clone.write().expect("lock to poison");
        panic!("intentional poison");
    })
    .join();
    let poisoned_downstream = std::cell::Cell::new(false);
    run_startup_database_pipeline_with(
        &poisoned,
        ok_dir.path(),
        |_| false,
        1_000_000_000_000,
        || poisoned_downstream.set(true),
        || poisoned_downstream.set(true),
        |_| {
            poisoned_downstream.set(true);
            Ok(())
        },
    );
    assert!(
        !poisoned_downstream.get(),
        "downstream steps must not run when local_data lock is poisoned"
    );
}

#[test]
fn startup_database_pipeline_reconciles_orphans_before_recover_and_purges_expired_files_after_seed()
{
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let data_dir = temp_dir.path();
    let mut preload = LocalDataService::new();
    preload.initialize(data_dir).expect("preload");

    let runtime_dir = data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-1");
    std::fs::create_dir_all(&runtime_dir).expect("runtime dir");
    let orphan_log = runtime_dir.join("orphan.jsonl");
    std::fs::write(
        &orphan_log,
        format!(
            "{}\n",
            serde_json::json!({
                "projectId": 1,
                "sessionId": 1,
                "seq": 1,
                "epoch": "e1",
                "event": {
                    "type": "timeline",
                    "seq": 1,
                    "timestamp": 1,
                    "item": {
                        "type": "subagent_roster",
                        "subagentId": "sub-1",
                        "status": "running"
                    }
                }
            })
        ),
    )
    .expect("write orphan log");
    let expired_log = runtime_dir.join("expired.jsonl");
    std::fs::write(&expired_log, b"expired").expect("write expired log");
    let expired_runtime_log = runtime_dir.join("expired-rt.jsonl");
    std::fs::write(&expired_runtime_log, b"expired-rt").expect("write expired rt");
    let expired_attach_dir = data_dir.join("agent-attachments").join("3");
    std::fs::create_dir_all(&expired_attach_dir).expect("attach dir");
    std::fs::write(expired_attach_dir.join("img.png"), b"png").expect("attach file");

    let now_ms: i64 = 100 * 24 * 60 * 60 * 1000;
    let expired_ms = now_ms - SOFT_DELETE_GC_TTL_MS - 1;
    {
        let db = DatabaseConfig::new(data_dir).open().expect("open db");
        db.connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at, removed_at)
                 VALUES (1, 'P1', '/tmp/p1', 1, 1, 10)",
                [],
            )
            .expect("project");
        db.connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled)
                 VALUES (100, 'Codex', 'codex', 'codex', 'global', 'full-access', 1, '', '', 0, 'json', 1)",
                [],
            )
            .expect("profile");
        db.connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, agent_profile_id, status, attention, is_turn_running,
                   working_dir, command_snapshot, prompt_snapshot, log_path, runtime_log_path,
                   list_inserted_at, last_active_at, started_at, del, deleted_at
                 ) VALUES
                   (1, 1, 1, 100, 'running', 'none', 1, '/tmp/p1', 'codex', '', ?1, NULL, 1, 1, 1, 0, NULL),
                   (2, 1, 2, 100, 'running', 'none', 1, '/tmp/p1', 'codex', '', '/tmp/active.jsonl', NULL, 2, 2, 2, 0, NULL),
                   (3, 1, 3, 100, 'closed', 'none', 0, '/tmp/p1', 'codex', '', ?2, ?3, 3, ?4, 3, 1, ?4),
                   (4, 1, 4, 100, 'closed', 'none', 0, '/tmp/p1', 'codex', '', '/tmp/sentinel.jsonl', NULL, 4, ?4, 4, 1, ?4)",
                params![
                    orphan_log.to_string_lossy().to_string(),
                    expired_log.to_string_lossy().to_string(),
                    expired_runtime_log.to_string_lossy().to_string(),
                    expired_ms,
                ],
            )
            .expect("seed sessions");
    }

    let local_data = RwLock::new(LocalDataService::new());
    let recover_saw_orphan_stopped = std::cell::Cell::new(false);
    let seed_saw_expired_present = std::cell::Cell::new(false);
    run_startup_database_pipeline_with(
        &local_data,
        data_dir,
        |session_id| session_id == 2,
        now_ms,
        || {},
        || {
            let db = DatabaseConfig::new(data_dir).open().expect("open recover");
            let status: String = db
                .connection
                .query_row("SELECT status FROM agent_sessions WHERE id = 1", [], |r| {
                    r.get(0)
                })
                .expect("status");
            recover_saw_orphan_stopped.set(status == "stopped");
        },
        |_| {
            let db = DatabaseConfig::new(data_dir).open().expect("open seed");
            let exists: i64 = db
                .connection
                .query_row(
                    "SELECT COUNT(*) FROM agent_sessions WHERE id = 3",
                    [],
                    |r| r.get(0),
                )
                .expect("exists");
            seed_saw_expired_present.set(exists == 1);
            Ok(())
        },
    );

    assert!(
        recover_saw_orphan_stopped.get(),
        "orphan running session must be stopped before recover_workflows"
    );
    assert!(
        seed_saw_expired_present.get(),
        "expired soft-deleted session must be purged after seed_builtin_agents"
    );

    let orphan_content = std::fs::read_to_string(&orphan_log).expect("read orphan log");
    assert!(
        orphan_content.contains("\"status\":\"ended\""),
        "orphan subagent roster must be closed in log"
    );
    assert!(!expired_log.exists(), "expired log must be removed");
    assert!(
        !expired_runtime_log.exists(),
        "expired runtime log must be removed"
    );
    assert!(
        !expired_attach_dir.exists(),
        "expired attachments dir must be removed"
    );

    let reopened = DatabaseConfig::new(data_dir).open().expect("reopen");
    let active_status: String = reopened
        .connection
        .query_row("SELECT status FROM agent_sessions WHERE id = 2", [], |r| {
            r.get(0)
        })
        .expect("active status");
    assert_eq!(active_status, "running");
    let expired_count: i64 = reopened
        .connection
        .query_row(
            "SELECT COUNT(*) FROM agent_sessions WHERE id = 3",
            [],
            |r| r.get(0),
        )
        .expect("expired count");
    assert_eq!(expired_count, 0);
    let sentinel_count: i64 = reopened
        .connection
        .query_row(
            "SELECT COUNT(*) FROM agent_sessions WHERE id = 4",
            [],
            |r| r.get(0),
        )
        .expect("sentinel count");
    assert_eq!(sentinel_count, 1);
}
