use rusqlite::Connection;

use crate::agent::session_title::sanitize_auto_session_title;
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::types::agent_session_stream::AgentStreamEvent;

pub(crate) fn should_refresh_session_list_for_stream_event(event: &AgentStreamEvent) -> bool {
    !matches!(
        event,
        AgentStreamEvent::Timeline { .. }
            | AgentStreamEvent::TimelineDelta(_)
            | AgentStreamEvent::SessionTitleUpdated { .. }
            | AgentStreamEvent::UsageUpdated { .. }
            | AgentStreamEvent::ThreadStarted { .. }
            | AgentStreamEvent::AvailableCommandsUpdated { .. }
    )
}

pub(crate) fn sanitized_title_from_event(event: &AgentStreamEvent) -> Option<String> {
    let AgentStreamEvent::SessionTitleUpdated { title } = event else {
        return None;
    };
    sanitize_auto_session_title(title)
}

pub(crate) fn persist_sanitized_title(
    connection: &Connection,
    session_id: i64,
    sanitized_title: Option<&str>,
    updated_at: i64,
) -> bool {
    let Some(title) = sanitized_title else {
        return false;
    };
    AgentSessionStandaloneRepository::new(connection)
        .update_auto_title_if_unlocked(session_id, title, updated_at)
        .unwrap_or(false)
}

#[cfg(test)]
pub(crate) fn persist_title_from_stream_event(
    connection: &Connection,
    session_id: i64,
    event: &AgentStreamEvent,
    updated_at: i64,
) -> bool {
    let clean = sanitized_title_from_event(event);
    persist_sanitized_title(connection, session_id, clean.as_deref(), updated_at)
}

#[cfg(test)]
mod tests {
    use rusqlite::{params, Connection};

    use super::{persist_title_from_stream_event, should_refresh_session_list_for_stream_event};
    use crate::agent::session_title::summarize_first_prompt_title;
    use crate::db::agent_session_repository::AgentSessionRepository;
    use crate::db::agent_session_standalone_repository::{
        AgentSessionStandaloneRepository, StandaloneSessionInsert,
    };
    use crate::db::migrations::MigrationRunner;
    use crate::types::agent_session::{SessionTitleSource, WorkspaceMode, WorktreeOwner};
    use crate::types::agent_session_stream::AgentStreamEvent;

    fn seed_sessions() -> (Connection, i64, i64, i64) {
        let mut conn = Connection::open_in_memory().expect("open db");
        MigrationRunner::default().run(&conn).expect("migrate");
        conn.execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
            [],
        )
        .expect("project");
        conn.execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               10, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            [],
        )
        .expect("profile");
        conn.execute(
            "INSERT INTO issues (
               id, project_id, number, title, description, status, created_at, updated_at, del
             ) VALUES (50, 1, 1, 'Issue 1', '', 'running', 1, 1, 0)",
            [],
        )
        .expect("issue");

        let tx = conn.transaction().expect("tx");
        let placeholder = AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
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
                log_path: "/tmp/s1.jsonl",
                display_mode: "json",
                startup_model: None,
                startup_model_display_name: None,
                started_at: 100,
            },
        )
        .expect("placeholder");
        let user_locked = AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
            &tx,
            StandaloneSessionInsert {
                project_id: 1,
                title: Some("User Locked"),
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
                log_path: "/tmp/s2.jsonl",
                display_mode: "json",
                startup_model: None,
                startup_model_display_name: None,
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
               999, 1, 99, 50, 'Issue Session', 'auto', 10,
               'running', 'none', '/tmp/redwhisk', 'codex', '', '/tmp/s3.jsonl', 102, 102, 0
             )",
            params![],
        )
        .expect("issue session");
        tx.commit().expect("commit");
        (conn, placeholder.id, user_locked.id, 999)
    }

    #[test]
    fn list_refresh_skips_timeline_and_unpersisted_title_events() {
        use crate::types::agent_session_stream::AgentUsage;

        assert!(!should_refresh_session_list_for_stream_event(
            &AgentStreamEvent::SessionTitleUpdated {
                title: "Clean".into(),
            }
        ));
        assert!(!should_refresh_session_list_for_stream_event(
            &AgentStreamEvent::UsageUpdated {
                usage: AgentUsage::default(),
            }
        ));
        assert!(!should_refresh_session_list_for_stream_event(
            &AgentStreamEvent::ThreadStarted {
                thread_id: "thr_1".into(),
            }
        ));
        assert!(!should_refresh_session_list_for_stream_event(
            &AgentStreamEvent::AvailableCommandsUpdated { commands: vec![] }
        ));
        assert!(should_refresh_session_list_for_stream_event(
            &AgentStreamEvent::ModelChanged {
                model_id: "gpt-5".into(),
            }
        ));
    }

    #[test]
    fn upgrades_placeholder_to_prompt_to_auto_and_preserves_user_lock_and_issue() {
        let (conn, standalone_id, locked_id, issue_session_id) = seed_sessions();
        let standalone_repo = AgentSessionStandaloneRepository::new(&conn);
        let session_repo = AgentSessionRepository::new(&conn);

        // 1. placeholder -> prompt
        let prompt_title = summarize_first_prompt_title("Refactor session title capture flow")
            .expect("prompt title");
        assert!(standalone_repo
            .update_prompt_title_if_placeholder(standalone_id, &prompt_title, 110)
            .expect("prompt update"));
        assert_eq!(
            standalone_repo
                .title_source_for_session(standalone_id)
                .unwrap()
                .as_deref(),
            Some("prompt")
        );

        // Second prompt must not overwrite 'prompt'
        assert!(!standalone_repo
            .update_prompt_title_if_placeholder(standalone_id, "Second prompt", 115)
            .expect("second prompt"));

        // 2. Noise title from protocol does not persist or refresh list
        let noise = AgentStreamEvent::SessionTitleUpdated {
            title: "⠋ Working...".into(),
        };
        assert!(!persist_title_from_stream_event(
            &conn,
            standalone_id,
            &noise,
            120
        ));

        // 3. Clean protocol title upgrades 'prompt' -> 'auto'
        let auto_event = AgentStreamEvent::SessionTitleUpdated {
            title: "✳ Auto Protocol Title".into(),
        };
        assert!(persist_title_from_stream_event(
            &conn,
            standalone_id,
            &auto_event,
            130
        ));
        assert_eq!(
            session_repo
                .find_by_id(standalone_id)
                .unwrap()
                .unwrap()
                .title
                .as_deref(),
            Some("Auto Protocol Title")
        );
        assert_eq!(
            standalone_repo
                .title_source_for_session(standalone_id)
                .unwrap()
                .as_deref(),
            Some("auto")
        );

        // 4. User lock and linked issue are never overwritten
        assert!(!persist_title_from_stream_event(
            &conn,
            locked_id,
            &auto_event,
            140
        ));
        assert_eq!(
            session_repo
                .find_by_id(locked_id)
                .unwrap()
                .unwrap()
                .title
                .as_deref(),
            Some("User Locked")
        );
        assert!(!persist_title_from_stream_event(
            &conn,
            issue_session_id,
            &auto_event,
            141
        ));
        assert_eq!(
            session_repo
                .find_by_id(issue_session_id)
                .unwrap()
                .unwrap()
                .title
                .as_deref(),
            Some("Issue Session")
        );
    }
}
