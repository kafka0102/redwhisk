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
