use rusqlite::{params, Connection, OptionalExtension, Transaction};

use crate::db::agent_session_repository::AgentSessionRepository;
use crate::types::agent_session::{
    workspace_mode_to_str, AgentSessionRecord, SessionTitleSource, WorkspaceMode, WorktreeOwner,
};

pub struct StandaloneSessionInsert<'a> {
    pub project_id: i64,
    pub title: Option<&'a str>,
    pub title_source: SessionTitleSource,
    pub agent_profile_id: i64,
    pub working_dir: &'a str,
    pub command_snapshot: &'a str,
    pub prompt_snapshot: &'a str,
    pub workspace_mode: &'a WorkspaceMode,
    pub target_branch: Option<&'a str>,
    pub workspace_branch: Option<&'a str>,
    pub workspace_path: Option<&'a str>,
    pub origin_branch: Option<&'a str>,
    pub worktree_owner: WorktreeOwner,
    pub worktree_root_path: Option<&'a str>,
    pub worktree_setup_command: Option<&'a str>,
    pub log_path: &'a str,
    pub display_mode: &'a str,
    pub startup_model: Option<&'a str>,
    pub startup_model_display_name: Option<&'a str>,
    pub started_at: i64,
}

pub struct AgentSessionStandaloneRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> AgentSessionStandaloneRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn next_session_number(&self, project_id: i64) -> rusqlite::Result<i64> {
        self.connection.query_row(
            "SELECT COALESCE(MAX(number), 0) + 1 FROM agent_sessions WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )
    }

    pub fn insert_standalone_v2_in_transaction(
        transaction: &Transaction<'_>,
        input: StandaloneSessionInsert<'_>,
    ) -> rusqlite::Result<AgentSessionRecord> {
        let number: i64 = transaction.query_row(
            "SELECT COALESCE(MAX(number), 0) + 1 FROM agent_sessions WHERE project_id = ?1",
            params![input.project_id],
            |row| row.get(0),
        )?;
        transaction.execute(
            "INSERT INTO agent_sessions (
               project_id,
               number,
               issue_id,
               title,
               title_source,
               agent_profile_id,
               status,
               attention,
               working_dir,
               command_snapshot,
               prompt_snapshot,
               workspace_mode,
               target_branch,
               workspace_branch,
               workspace_path,
               origin_branch,
               worktree_owner,
               worktree_root_path,
               worktree_setup_command,
               log_path,
               display_mode,
               session_kind,
               startup_model,
               startup_model_display_name,
               is_turn_running,
               list_inserted_at,
               last_active_at,
               started_at
             ) VALUES (
               ?1, ?2, NULL, ?3, ?4, ?5, 'running', 'none', ?6, ?7, ?8, ?9,
               ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, 'standalone', ?19, ?20, 0, ?21, ?21, ?21
             )",
            params![
                input.project_id,
                number,
                input.title,
                input.title_source.as_db_str(),
                input.agent_profile_id,
                input.working_dir,
                input.command_snapshot,
                input.prompt_snapshot,
                workspace_mode_to_str(input.workspace_mode),
                input.target_branch,
                input.workspace_branch,
                input.workspace_path,
                input.origin_branch,
                input.worktree_owner.as_str(),
                input.worktree_root_path,
                input.worktree_setup_command,
                input.log_path,
                input.display_mode,
                input.startup_model,
                input.startup_model_display_name,
                input.started_at,
            ],
        )?;
        let id = transaction.last_insert_rowid();
        AgentSessionRepository::find_by_id_in_transaction(transaction, id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn title_source_for_session(&self, session_id: i64) -> rusqlite::Result<Option<String>> {
        self.connection
            .query_row(
                "SELECT title_source FROM agent_sessions WHERE id = ?1 AND del = 0",
                params![session_id],
                |row| row.get(0),
            )
            .optional()
    }

    pub fn update_title_with_source(
        &self,
        session_id: i64,
        title: &str,
        title_source: SessionTitleSource,
        updated_at: i64,
    ) -> rusqlite::Result<Option<AgentSessionRecord>> {
        self.connection.execute(
            "UPDATE agent_sessions
             SET title = ?1,
                 title_source = ?2,
                 last_active_at = MAX(last_active_at + 1, ?3)
             WHERE id = ?4 AND del = 0",
            params![title, title_source.as_db_str(), updated_at, session_id],
        )?;
        AgentSessionRepository::new(self.connection).find_by_id(session_id)
    }

    pub fn update_auto_title_if_unlocked(
        &self,
        session_id: i64,
        title: &str,
        updated_at: i64,
    ) -> rusqlite::Result<bool> {
        let changed = self.connection.execute(
            "UPDATE agent_sessions
             SET title = ?1,
                 title_source = 'auto',
                 last_active_at = MAX(last_active_at + 1, ?2)
             WHERE id = ?3
               AND del = 0
               AND issue_id IS NULL
               AND title_source != 'user'",
            params![title, updated_at, session_id],
        )?;
        Ok(changed > 0)
    }

    pub fn update_prompt_title_if_placeholder(
        &self,
        session_id: i64,
        title: &str,
        updated_at: i64,
    ) -> rusqlite::Result<bool> {
        let changed = self.connection.execute(
            "UPDATE agent_sessions
             SET title = ?1,
                 title_source = 'prompt',
                 last_active_at = MAX(last_active_at + 1, ?2)
             WHERE id = ?3
               AND del = 0
               AND issue_id IS NULL
               AND title_source = 'placeholder'",
            params![title, updated_at, session_id],
        )?;
        Ok(changed > 0)
    }

    pub fn find_running_turn_by_workspace_path(
        &self,
        project_id: i64,
        workspace_path: &str,
    ) -> rusqlite::Result<Option<i64>> {
        self.connection
            .query_row(
                "SELECT id
                 FROM agent_sessions
                 WHERE project_id = ?1
                   AND workspace_path = ?2
                   AND del = 0
                   AND status = 'running'
                   AND is_turn_running = 1
                 ORDER BY id DESC
                 LIMIT 1",
                params![project_id, workspace_path],
                |row| row.get(0),
            )
            .optional()
    }

    pub fn update_prompt_snapshot(
        &self,
        session_id: i64,
        prompt_snapshot: &str,
    ) -> rusqlite::Result<()> {
        self.connection.execute(
            "UPDATE agent_sessions SET prompt_snapshot = ?1 WHERE id = ?2 AND del = 0",
            params![prompt_snapshot, session_id],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use rusqlite::{params, Connection};

    use crate::db::migrations::MigrationRunner;
    use crate::types::agent_session::{
        AgentSessionStatus, SessionTitleSource, WorkspaceMode, WorktreeOwner,
    };

    use super::{AgentSessionStandaloneRepository, StandaloneSessionInsert};

    fn seed_project_and_profile(connection: &Connection) {
        connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
                [],
            )
            .expect("insert project");
        connection
            .execute(
                "INSERT INTO agent_profiles (
                   id, name, agent_type, command, scope, project_id, mode, dangerous,
                   default_skill, prompt_template, del, display_mode, enabled
                 ) VALUES (
                   101, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1,
                   '', '', 0, 'json', 1
                 )",
                [],
            )
            .expect("insert profile");
    }

    #[test]
    fn migration_0069_upgrades_existing_rows_to_user_and_supports_fresh_db() {
        let fresh = Connection::open_in_memory().expect("open fresh db");
        let fresh_status = MigrationRunner::default()
            .run(&fresh)
            .expect("fresh migrate");
        assert!(
            fresh_status
                .applied_versions
                .iter()
                .any(|version| version == "0069_standalone_session_title_source"),
            "fresh db must apply 0069_standalone_session_title_source"
        );

        let connection = Connection::open_in_memory().expect("open db");
        MigrationRunner::runner_skipping(&["0069_standalone_session_title_source"])
            .run(&connection)
            .expect("migrate up to 0068");
        seed_project_and_profile(&connection);
        connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, issue_id, title, agent_profile_id, status, attention,
                   working_dir, command_snapshot, prompt_snapshot, log_path,
                   last_active_at, started_at, del
                 ) VALUES (
                   1, 1, 1, NULL, 'Existing Standalone', 101, 'stopped', 'none',
                   '/tmp/redwhisk', 'codex', '', '/tmp/s1.log', 10, 10, 0
                 )",
                [],
            )
            .expect("insert legacy session");

        MigrationRunner::default()
            .run(&connection)
            .expect("upgrade to 0069");

        let source = AgentSessionStandaloneRepository::new(&connection)
            .title_source_for_session(1)
            .expect("read title_source")
            .expect("session exists");
        assert_eq!(source, "user");
    }

    #[test]
    fn insert_standalone_v2_sets_placeholder_and_explicit_user_title_source() {
        let mut connection = Connection::open_in_memory().expect("open db");
        MigrationRunner::default()
            .run(&connection)
            .expect("migrate");
        seed_project_and_profile(&connection);

        let tx = connection.transaction().expect("tx");
        let s1 = AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
            &tx,
            StandaloneSessionInsert {
                project_id: 1,
                title: None,
                title_source: SessionTitleSource::Placeholder,
                agent_profile_id: 101,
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
                startup_model: Some("gpt-5.5"),
                startup_model_display_name: Some("GPT-5.5"),
                started_at: 100,
            },
        )
        .expect("insert placeholder standalone");
        let s2 = AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
            &tx,
            StandaloneSessionInsert {
                project_id: 1,
                title: Some("Custom Title"),
                title_source: SessionTitleSource::User,
                agent_profile_id: 101,
                working_dir: "/tmp/wt",
                command_snapshot: "codex",
                prompt_snapshot: "",
                workspace_mode: &WorkspaceMode::Worktree,
                target_branch: Some("main"),
                workspace_branch: Some("session-2-redwhisk"),
                workspace_path: Some("/tmp/wt"),
                origin_branch: Some("main"),
                worktree_owner: WorktreeOwner::Redwhisk,
                worktree_root_path: Some("/tmp/worktrees"),
                worktree_setup_command: Some("pnpm install"),
                log_path: "/tmp/s2.jsonl",
                display_mode: "json",
                startup_model: Some("gpt-5.5"),
                startup_model_display_name: Some("GPT-5.5"),
                started_at: 200,
            },
        )
        .expect("insert user titled standalone");
        tx.commit().expect("commit");

        assert_eq!(s1.issue_id, None);
        assert_eq!(s1.title, None);
        assert_eq!(s1.status, AgentSessionStatus::Running);
        let repo = AgentSessionStandaloneRepository::new(&connection);
        assert_eq!(
            repo.title_source_for_session(s1.id).unwrap().as_deref(),
            Some("placeholder")
        );
        assert_eq!(
            repo.title_source_for_session(s2.id).unwrap().as_deref(),
            Some("user")
        );
    }

    #[test]
    fn update_title_with_source_locks_against_auto_updates() {
        let mut connection = Connection::open_in_memory().expect("open db");
        MigrationRunner::default()
            .run(&connection)
            .expect("migrate");
        seed_project_and_profile(&connection);

        let tx = connection.transaction().expect("tx");
        let session = AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
            &tx,
            StandaloneSessionInsert {
                project_id: 1,
                title: None,
                title_source: SessionTitleSource::Placeholder,
                agent_profile_id: 101,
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
        .expect("insert standalone");
        tx.commit().expect("commit");

        let repo = AgentSessionStandaloneRepository::new(&connection);
        assert!(repo
            .update_auto_title_if_unlocked(session.id, "Auto Title", 110)
            .expect("auto update"));
        assert_eq!(
            repo.title_source_for_session(session.id)
                .unwrap()
                .as_deref(),
            Some("auto")
        );

        let updated = repo
            .update_title_with_source(session.id, "Manual Lock", SessionTitleSource::User, 120)
            .expect("manual update")
            .expect("record");
        assert_eq!(updated.title.as_deref(), Some("Manual Lock"));
        assert_eq!(
            repo.title_source_for_session(session.id)
                .unwrap()
                .as_deref(),
            Some("user")
        );

        assert!(!repo
            .update_auto_title_if_unlocked(session.id, "Should Not Overwrite", 130)
            .expect("locked auto update"));
    }

    #[test]
    fn find_running_turn_by_workspace_path_checks_running_turn_state() {
        let mut connection = Connection::open_in_memory().expect("open db");
        MigrationRunner::default()
            .run(&connection)
            .expect("migrate");
        seed_project_and_profile(&connection);

        let tx = connection.transaction().expect("tx");
        let session = AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
            &tx,
            StandaloneSessionInsert {
                project_id: 1,
                title: None,
                title_source: SessionTitleSource::Placeholder,
                agent_profile_id: 101,
                working_dir: "/tmp/wt-1",
                command_snapshot: "codex",
                prompt_snapshot: "",
                workspace_mode: &WorkspaceMode::Worktree,
                target_branch: Some("main"),
                workspace_branch: Some("session-1-redwhisk"),
                workspace_path: Some("/tmp/wt-1"),
                origin_branch: Some("main"),
                worktree_owner: WorktreeOwner::Redwhisk,
                worktree_root_path: Some("/tmp/worktrees"),
                worktree_setup_command: None,
                log_path: "/tmp/s1.jsonl",
                display_mode: "json",
                startup_model: None,
                startup_model_display_name: None,
                started_at: 100,
            },
        )
        .expect("insert standalone");
        tx.commit().expect("commit");

        let repo = AgentSessionStandaloneRepository::new(&connection);
        assert_eq!(
            repo.find_running_turn_by_workspace_path(1, "/tmp/wt-1")
                .expect("query"),
            None
        );

        connection
            .execute(
                "UPDATE agent_sessions SET is_turn_running = 1 WHERE id = ?1",
                params![session.id],
            )
            .expect("set turn running");
        assert_eq!(
            repo.find_running_turn_by_workspace_path(1, "/tmp/wt-1")
                .expect("query"),
            Some(session.id)
        );
    }
}
