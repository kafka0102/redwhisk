use rusqlite::{params, Connection};

use super::tests::{connection_with_all_migrations, insert_agent_profile, insert_project};
use super::AgentSessionRepository;
use crate::types::agent_profile::AgentType;

fn insert_running_session_for_turn_state(connection: &Connection, id: i64, number: i64) {
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, log_path,
               last_active_at, started_at, del
             ) VALUES (
               ?1, 1, ?2, 100, 'running', 'none',
               '/tmp/repo', 'codex', '', '/tmp/s.log',
               10, 10, 0
             )",
            params![id, number],
        )
        .expect("insert running session");
}

fn read_turn_state(connection: &Connection, id: i64) -> (i64, Option<i64>) {
    connection
        .query_row(
            "SELECT is_turn_running, turn_ended_at FROM agent_sessions WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("read turn state")
}

#[test]
fn ensure_turn_running_restores_idle_and_clears_grace() {
    let connection = connection_with_all_migrations();
    insert_project(&connection, 1, "p1");
    insert_agent_profile(&connection, 100);
    insert_running_session_for_turn_state(&connection, 701, 1);
    insert_running_session_for_turn_state(&connection, 702, 2);
    insert_running_session_for_turn_state(&connection, 703, 3);
    // 701: grace 已收尾的 idle（is_turn_running=0, turn_ended_at=NULL）
    connection
        .execute(
            "UPDATE agent_sessions SET is_turn_running = 0, turn_ended_at = NULL WHERE id = 701",
            [],
        )
        .expect("set 701 idle");
    // 702: grace pending（is_turn_running=1, turn_ended_at 已写）
    connection
        .execute(
            "UPDATE agent_sessions SET is_turn_running = 1, turn_ended_at = 5000 WHERE id = 702",
            [],
        )
        .expect("set 702 grace");
    // 703: 正常活动 turn（is_turn_running=1, turn_ended_at=NULL）
    connection
        .execute(
            "UPDATE agent_sessions SET is_turn_running = 1, turn_ended_at = NULL WHERE id = 703",
            [],
        )
        .expect("set 703 active");

    let repository = AgentSessionRepository::new(&connection);

    // idle → 恢复 running 并清 turn_ended_at，返回 true。
    assert!(repository
        .ensure_turn_running(701, 6_000)
        .expect("ensure 701"));
    let (running, ended) = read_turn_state(&connection, 701);
    assert_eq!(running, 1);
    assert_eq!(ended, None);

    // grace pending → 清 turn_ended_at 并保持 running，返回 true。
    assert!(repository
        .ensure_turn_running(702, 6_000)
        .expect("ensure 702"));
    let (running, ended) = read_turn_state(&connection, 702);
    assert_eq!(running, 1);
    assert_eq!(ended, None);

    // 正常活动 turn → no-op，返回 false（不给每条 reasoning 加写）。
    assert!(!repository
        .ensure_turn_running(703, 6_000)
        .expect("ensure 703"));
}

#[test]
fn list_by_project_id_accepts_opencode_and_grok_agent_types() {
    let connection = connection_with_all_migrations();
    insert_project(&connection, 1, "p1");
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES
               (101, 'OpenCode', 'opencode', 'opencode', 'global', NULL, 'full-access', 1, '', '', 0, 'tui', 1),
               (102, 'Grok', 'grok', 'grok', 'global', NULL, 'full-access', 1, '', '', 0, 'tui', 1)",
            [],
        )
        .expect("insert opencode/grok profiles");
    for (id, number, profile_id) in [(801, 1, 101), (802, 2, 102)] {
        connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, agent_profile_id, status, attention,
                   working_dir, command_snapshot, prompt_snapshot, log_path,
                   last_active_at, started_at, del, display_mode
                 ) VALUES (
                   ?1, 1, ?2, ?3, 'running', 'none',
                   '/tmp/repo', 'cmd', '', '/tmp/s.log',
                   10, 10, 0, 'tui'
                 )",
                params![id, number, profile_id],
            )
            .expect("insert session");
    }

    let rows = AgentSessionRepository::new(&connection)
        .list_by_project_id(1)
        .expect("list sessions with opencode/grok");
    let types: Vec<_> = rows.iter().map(|row| row.agent_type.clone()).collect();
    assert!(
        types.contains(&AgentType::OpenCode),
        "opencode missing: {types:?}"
    );
    assert!(types.contains(&AgentType::Grok), "grok missing: {types:?}");
}

#[test]
fn list_by_project_id_accepts_deepseek_agent_type() {
    let connection = connection_with_all_migrations();
    insert_project(&connection, 1, "p1");
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES
               (103, 'DeepSeek', 'deepseek', 'dsh', 'global', NULL, 'full-access', 1, '', '', 0, 'json', 1)",
            [],
        )
        .expect("insert deepseek profile");
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, log_path,
               last_active_at, started_at, del, display_mode
             ) VALUES (
               803, 1, 1, 103, 'running', 'none',
               '/tmp/repo', 'dsh --profile acp', '', '/tmp/s.log',
               10, 10, 0, 'json'
             )",
            [],
        )
        .expect("insert deepseek session");

    let rows = AgentSessionRepository::new(&connection)
        .list_by_project_id(1)
        .expect("list sessions with deepseek");
    assert_eq!(rows[0].agent_type, AgentType::DeepSeek);
    assert_eq!(rows[0].display_mode, "json");
}

#[test]
fn list_by_project_id_trims_and_normalizes_provider_session_id() {
    let connection = connection_with_all_migrations();
    insert_project(&connection, 1, "p1");
    insert_agent_profile(&connection, 100);
    for (id, number, provider_id) in [
        (901, 1, Some("  thread-123  ")),
        (902, 2, Some("   \t ")),
        (903, 3, None),
    ] {
        connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, agent_profile_id, provider_session_id, status, attention,
                   working_dir, command_snapshot, prompt_snapshot, log_path,
                   last_active_at, started_at, del
                 ) VALUES (
                   ?1, 1, ?2, 100, ?3, 'closed', 'none',
                   '/tmp/repo', 'codex', '', '/tmp/s.log',
                   10, 10, 0
                 )",
                params![id, number, provider_id],
            )
            .expect("insert session");
    }

    let rows = AgentSessionRepository::new(&connection)
        .list_by_project_id(1)
        .expect("list sessions");
    let by_id = |target: i64| {
        rows.iter()
            .find(|row| row.session_id == target)
            .expect("session row")
            .provider_session_id
            .clone()
    };
    assert_eq!(by_id(901).as_deref(), Some("thread-123"));
    assert_eq!(by_id(902), None);
    assert_eq!(by_id(903), None);
}

#[test]
fn mark_completed_in_transaction_updates_stopped_crashed_and_unarchived_closed_sessions() {
    let mut connection = connection_with_all_migrations();
    insert_project(&connection, 1, "p1");
    insert_agent_profile(&connection, 100);

    for (id, number, status, closed_at, latest_output) in [
        (911, 1, "stopped", Some(500_i64), Some("old stopped")),
        (912, 2, "crashed", Some(600_i64), Some("old crashed")),
        (913, 3, "closed", Some(700_i64), Some("old closed")),
        (914, 4, "running", None, None),
    ] {
        connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, agent_profile_id, status, attention,
                   working_dir, command_snapshot, prompt_snapshot, log_path,
                   latest_output, last_active_at, started_at, closed_at,
                   is_turn_running, turn_started_at, turn_ended_at, del
                 ) VALUES (
                   ?1, 1, ?2, 100, ?3, 'none',
                   '/tmp/repo', 'codex', '', '/tmp/runtime.log',
                   ?4, 1000, 100, ?5,
                   1, 900, 950, 0
                 )",
                params![id, number, status, latest_output, closed_at],
            )
            .expect("insert session");
    }

    let tx = connection.transaction().expect("begin tx");
    let completed_stopped = AgentSessionRepository::mark_completed_in_transaction(
        &tx,
        911,
        800,
        "/tmp/archive-1.log",
        None,
    )
    .expect("mark stopped completed")
    .expect("stopped row");
    assert_eq!(
        completed_stopped.status,
        crate::types::agent_session::AgentSessionStatus::Closed
    );
    assert_eq!(completed_stopped.closed_at, Some(500));
    assert_eq!(completed_stopped.log_path, "/tmp/archive-1.log");
    assert_eq!(
        completed_stopped.latest_output.as_deref(),
        Some("old stopped")
    );
    assert_eq!(completed_stopped.last_active_at, 1001);
    let (stopped_running, stopped_t_start, stopped_t_end): (i64, Option<i64>, Option<i64>) = tx
        .query_row(
            "SELECT is_turn_running, turn_started_at, turn_ended_at FROM agent_sessions WHERE id = 911",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .expect("query stopped turn columns");
    assert_eq!(stopped_running, 0);
    assert_eq!(stopped_t_start, None);
    assert_eq!(stopped_t_end, None);

    let completed_crashed = AgentSessionRepository::mark_completed_in_transaction(
        &tx,
        912,
        2000,
        "/tmp/archive-2.log",
        Some("new output"),
    )
    .expect("mark crashed completed")
    .expect("crashed row");
    assert_eq!(completed_crashed.closed_at, Some(600));
    assert_eq!(
        completed_crashed.latest_output.as_deref(),
        Some("new output")
    );
    assert_eq!(completed_crashed.last_active_at, 2000);

    let completed_closed = AgentSessionRepository::mark_completed_in_transaction(
        &tx,
        913,
        2100,
        "/tmp/archive-3.log",
        None,
    )
    .expect("mark closed completed")
    .expect("closed row");
    assert_eq!(completed_closed.closed_at, Some(700));
    assert_eq!(completed_closed.log_path, "/tmp/archive-3.log");

    let completed_running = AgentSessionRepository::mark_completed_in_transaction(
        &tx,
        914,
        2200,
        "/tmp/archive-4.log",
        Some("final"),
    )
    .expect("mark running completed")
    .expect("running row");
    assert_eq!(completed_running.closed_at, Some(2200));
    assert_eq!(completed_running.latest_output.as_deref(), Some("final"));

    assert!(AgentSessionRepository::mark_completed_in_transaction(
        &tx,
        9999,
        2200,
        "/tmp/x.log",
        None
    )
    .expect("missing")
    .is_none());
    tx.commit().expect("commit");
}

#[test]
fn prune_queries_return_newly_pruned_targets_once_and_find_runtime_log_for_deleted_rows() {
    use super::PrunedSessionDiskTarget;

    let connection = connection_with_all_migrations();
    insert_project(&connection, 1, "p1");
    insert_agent_profile(&connection, 100);
    for (id, num, provider_id, log_path, runtime_path, inserted_at) in [
        (1, 1, Some("t-1"), "/tmp/a1.log", Some("/tmp/rt1.jsonl"), 10),
        (2, 2, Some("t-2"), "/tmp/a2.log", None, 20),
        (
            3,
            3,
            Some(""),
            "/tmp/structured-project-1-broken.jsonl",
            Some("/tmp/rt3.jsonl"),
            30,
        ),
    ] {
        connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, agent_profile_id, provider_session_id, status, attention,
                   working_dir, command_snapshot, prompt_snapshot, log_path, runtime_log_path,
                   list_inserted_at, last_active_at, started_at, del
                 ) VALUES (
                   ?1, 1, ?2, 100, ?3, 'closed', 'none',
                   '/tmp/repo', 'codex', '', ?4, ?5,
                   ?6, ?6, ?6, 0
                 )",
                params![id, num, provider_id, log_path, runtime_path, inserted_at],
            )
            .expect("insert session");
    }

    let repository = AgentSessionRepository::new(&connection);
    let broken = repository
        .prune_broken_structured_standalone_sessions(1, 500)
        .expect("prune broken");
    assert_eq!(
        broken,
        vec![PrunedSessionDiskTarget {
            session_id: 3,
            log_path: "/tmp/structured-project-1-broken.jsonl".to_string(),
            runtime_log_path: Some("/tmp/rt3.jsonl".to_string()),
        }]
    );
    assert!(repository
        .prune_broken_structured_standalone_sessions(1, 501)
        .expect("repeat prune broken")
        .is_empty());

    let over_limit = repository
        .prune_completed_over_limit(1, 1, 600)
        .expect("prune over limit");
    assert_eq!(
        over_limit,
        vec![PrunedSessionDiskTarget {
            session_id: 1,
            log_path: "/tmp/a1.log".to_string(),
            runtime_log_path: Some("/tmp/rt1.jsonl".to_string()),
        }]
    );
    assert!(repository
        .prune_completed_over_limit(1, 1, 601)
        .expect("repeat prune over limit")
        .is_empty());

    assert_eq!(
        repository
            .find_runtime_log_path_for_cleanup(1)
            .expect("find deleted 1"),
        Some("/tmp/rt1.jsonl".to_string())
    );
    assert_eq!(
        repository
            .find_runtime_log_path_for_cleanup(2)
            .expect("find null runtime"),
        None
    );
    assert_eq!(
        repository
            .find_runtime_log_path_for_cleanup(999)
            .expect("find missing"),
        None
    );
}
