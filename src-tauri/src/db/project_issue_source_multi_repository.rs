use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::secret_store::SecretStore;
use crate::types::project_issue_source::{
    IssueProgressMode, IssueSyncScope, ProjectIssueSourceRecord,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredProjectIssueSource {
    pub record: ProjectIssueSourceRecord,
    pub credential_ref: String,
}

#[derive(Debug, Clone)]
pub struct NewProjectIssueSource<'a> {
    pub project_id: i64,
    pub tracker_kind: &'a str,
    pub tracker_instance: &'a str,
    pub scope: &'a str,
    pub enabled: bool,
    pub sync_scope: IssueSyncScope,
    pub sync_filter_json: &'a str,
    pub sync_interval_seconds: i64,
    pub create_default: bool,
    pub writeback_close_on_complete: bool,
    pub writeback_close_on_pr_merge: bool,
    pub writeback_comment: bool,
    pub default_progress_mode: IssueProgressMode,
    pub base_url: &'a str,
    pub workspace_id: &'a str,
    pub workspace_name: &'a str,
    pub remote_project_id: &'a str,
    pub remote_project_name: &'a str,
    pub credential_ref: &'a str,
    pub auth_status: &'a str,
    pub account_login: Option<&'a str>,
    pub now: i64,
}

#[derive(Debug, Clone)]
pub struct UpdateProjectIssueSource<'a> {
    pub tracker_instance: &'a str,
    pub scope: &'a str,
    pub enabled: bool,
    pub sync_scope: IssueSyncScope,
    pub sync_filter_json: &'a str,
    pub sync_interval_seconds: i64,
    pub create_default: bool,
    pub writeback_close_on_complete: bool,
    pub writeback_close_on_pr_merge: bool,
    pub writeback_comment: bool,
    pub default_progress_mode: IssueProgressMode,
    pub base_url: &'a str,
    pub workspace_id: &'a str,
    pub workspace_name: &'a str,
    pub remote_project_id: &'a str,
    pub remote_project_name: &'a str,
    pub credential_ref: &'a str,
    pub auth_status: &'a str,
    pub account_login: Option<&'a str>,
    pub now: i64,
}

#[derive(Debug, Clone, Copy)]
pub enum SyncStateUpdate<'a> {
    Success {
        next_cursor: Option<&'a str>,
        synced_at: i64,
    },
    Failure {
        error: &'a str,
        auth_status: Option<&'a str>,
    },
}

const SELECT_COLUMNS: &str = "id, project_id, tracker_kind, tracker_instance, scope, enabled,
    sync_scope, sync_filter_json, sync_interval_seconds, create_default,
    writeback_close_on_complete, writeback_close_on_pr_merge, writeback_comment,
    default_progress_mode, base_url, workspace_id, workspace_name,
    remote_project_id, remote_project_name, credential_ref, auth_status,
    account_login, sync_cursor, last_synced_at, last_sync_error,
    created_at, updated_at";

pub struct ProjectIssueSourceMultiRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> ProjectIssueSourceMultiRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn list_for_project(
        &self,
        project_id: i64,
    ) -> rusqlite::Result<Vec<StoredProjectIssueSource>> {
        let sql = format!(
            "SELECT {SELECT_COLUMNS}
             FROM project_issue_sources
             WHERE project_id = ?1
             ORDER BY CASE WHEN tracker_kind IN ('github', 'gitlab') THEN 0 ELSE 1 END, id ASC"
        );
        let mut stmt = self.connection.prepare(&sql)?;
        let rows = stmt.query_map(params![project_id], row_to_stored)?;
        rows.collect()
    }

    pub fn find_by_id(&self, source_id: i64) -> rusqlite::Result<Option<StoredProjectIssueSource>> {
        let sql = format!("SELECT {SELECT_COLUMNS} FROM project_issue_sources WHERE id = ?1");
        self.connection
            .query_row(&sql, params![source_id], row_to_stored)
            .optional()
    }

    pub fn find_by_scope(
        &self,
        project_id: i64,
        tracker_kind: &str,
        tracker_instance: &str,
        scope: &str,
    ) -> rusqlite::Result<Option<StoredProjectIssueSource>> {
        let sql = format!(
            "SELECT {SELECT_COLUMNS}
             FROM project_issue_sources
             WHERE project_id = ?1 AND tracker_kind = ?2 AND tracker_instance = ?3 AND scope = ?4
             LIMIT 1"
        );
        self.connection
            .query_row(
                &sql,
                params![
                    project_id,
                    tracker_kind,
                    tracker_instance.to_ascii_lowercase(),
                    scope
                ],
                row_to_stored,
            )
            .optional()
    }

    pub fn create_source(&self, input: &NewProjectIssueSource<'_>) -> rusqlite::Result<i64> {
        self.connection.execute(
            "INSERT INTO project_issue_sources (
                project_id, tracker_kind, tracker_instance, scope, enabled,
                sync_scope, sync_filter_json, sync_interval_seconds, create_default,
                writeback_close_on_complete, writeback_close_on_pr_merge, writeback_comment,
                default_progress_mode, base_url, workspace_id, workspace_name,
                remote_project_id, remote_project_name, credential_ref, auth_status,
                account_login, created_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9,
                ?10, ?11, ?12,
                ?13, ?14, ?15, ?16,
                ?17, ?18, ?19, ?20,
                ?21, ?22, ?22
             )",
            params![
                input.project_id,
                input.tracker_kind,
                input.tracker_instance.to_ascii_lowercase(),
                input.scope,
                i64::from(input.enabled),
                input.sync_scope.as_str(),
                input.sync_filter_json,
                input.sync_interval_seconds,
                i64::from(input.create_default),
                i64::from(input.writeback_close_on_complete),
                i64::from(input.writeback_close_on_pr_merge),
                i64::from(input.writeback_comment),
                input.default_progress_mode.as_str(),
                input.base_url,
                input.workspace_id,
                input.workspace_name,
                input.remote_project_id,
                input.remote_project_name,
                input.credential_ref,
                input.auth_status,
                input.account_login,
                input.now,
            ],
        )?;
        Ok(self.connection.last_insert_rowid())
    }

    pub fn set_credential_ref(&self, source_id: i64, credential_ref: &str) -> rusqlite::Result<()> {
        self.connection.execute(
            "UPDATE project_issue_sources SET credential_ref = ?1 WHERE id = ?2",
            params![credential_ref, source_id],
        )?;
        Ok(())
    }

    pub fn update_source(
        &self,
        source_id: i64,
        patch: &UpdateProjectIssueSource<'_>,
    ) -> rusqlite::Result<bool> {
        let updated = self.connection.execute(
            "UPDATE project_issue_sources
             SET tracker_instance = ?2,
                 scope = ?3,
                 enabled = ?4,
                 sync_scope = ?5,
                 sync_filter_json = ?6,
                 sync_interval_seconds = ?7,
                 create_default = ?8,
                 writeback_close_on_complete = ?9,
                 writeback_close_on_pr_merge = ?10,
                 writeback_comment = ?11,
                 default_progress_mode = ?12,
                 base_url = ?13,
                 workspace_id = ?14,
                 workspace_name = ?15,
                 remote_project_id = ?16,
                 remote_project_name = ?17,
                 credential_ref = ?18,
                 auth_status = ?19,
                 account_login = ?20,
                 updated_at = ?21
             WHERE id = ?1",
            params![
                source_id,
                patch.tracker_instance.to_ascii_lowercase(),
                patch.scope,
                i64::from(patch.enabled),
                patch.sync_scope.as_str(),
                patch.sync_filter_json,
                patch.sync_interval_seconds,
                i64::from(patch.create_default),
                i64::from(patch.writeback_close_on_complete),
                i64::from(patch.writeback_close_on_pr_merge),
                i64::from(patch.writeback_comment),
                patch.default_progress_mode.as_str(),
                patch.base_url,
                patch.workspace_id,
                patch.workspace_name,
                patch.remote_project_id,
                patch.remote_project_name,
                patch.credential_ref,
                patch.auth_status,
                patch.account_login,
                patch.now,
            ],
        )?;
        Ok(updated > 0)
    }

    pub fn delete_source(
        &self,
        project_id: i64,
        source_id: i64,
    ) -> rusqlite::Result<Option<String>> {
        let existing: Option<String> = self
            .connection
            .query_row(
                "SELECT credential_ref FROM project_issue_sources WHERE id = ?1 AND project_id = ?2",
                params![source_id, project_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(cred_ref) = existing else {
            return Ok(None);
        };
        self.connection.execute(
            "DELETE FROM project_issue_sources WHERE id = ?1 AND project_id = ?2",
            params![source_id, project_id],
        )?;
        Ok(Some(cred_ref))
    }

    pub fn update_sync_state(
        &self,
        source_id: i64,
        update: SyncStateUpdate<'_>,
        updated_at: i64,
    ) -> rusqlite::Result<()> {
        match update {
            SyncStateUpdate::Success {
                next_cursor,
                synced_at,
            } => {
                self.connection.execute(
                    "UPDATE project_issue_sources
                     SET sync_cursor = COALESCE(?1, sync_cursor),
                         last_synced_at = ?2,
                         last_sync_error = NULL,
                         auth_status = 'ready',
                         updated_at = ?3
                     WHERE id = ?4",
                    params![next_cursor, synced_at, updated_at, source_id],
                )?;
            }
            SyncStateUpdate::Failure { error, auth_status } => {
                self.connection.execute(
                    "UPDATE project_issue_sources
                     SET last_sync_error = ?1,
                         auth_status = COALESCE(?2, auth_status),
                         updated_at = ?3
                     WHERE id = ?4",
                    params![error, auth_status, updated_at, source_id],
                )?;
            }
        }
        Ok(())
    }

    pub fn update_auth_state(
        &self,
        source_id: i64,
        auth_status: &str,
        account_login: Option<&str>,
        updated_at: i64,
    ) -> rusqlite::Result<()> {
        self.connection.execute(
            "UPDATE project_issue_sources
             SET auth_status = ?1,
                 account_login = ?2,
                 updated_at = ?3
             WHERE id = ?4",
            params![auth_status, account_login, updated_at, source_id],
        )?;
        Ok(())
    }
}

pub fn hydrate_source_record(
    stored: StoredProjectIssueSource,
    secret_store: &dyn SecretStore,
) -> ProjectIssueSourceRecord {
    let mut record = stored.record;
    record.has_pat = if stored.credential_ref.trim().is_empty() {
        false
    } else {
        secret_store
            .get_secret(&stored.credential_ref)
            .ok()
            .flatten()
            .is_some_and(|val| !val.trim().is_empty())
    };
    record
}

fn row_to_stored(row: &Row<'_>) -> rusqlite::Result<StoredProjectIssueSource> {
    let sync_scope =
        IssueSyncScope::parse(&row.get::<_, String>(6)?).ok_or(rusqlite::Error::InvalidQuery)?;
    let default_progress_mode = IssueProgressMode::parse(&row.get::<_, String>(13)?)
        .ok_or(rusqlite::Error::InvalidQuery)?;
    let credential_ref: String = row.get(19)?;
    Ok(StoredProjectIssueSource {
        record: ProjectIssueSourceRecord {
            id: row.get(0)?,
            project_id: row.get(1)?,
            tracker_kind: row.get(2)?,
            tracker_instance: row.get(3)?,
            scope: row.get(4)?,
            enabled: row.get::<_, i64>(5)? != 0,
            sync_scope,
            sync_filter_json: row.get(7)?,
            sync_interval_seconds: row.get(8)?,
            create_default: row.get::<_, i64>(9)? != 0,
            writeback_close_on_complete: row.get::<_, i64>(10)? != 0,
            writeback_close_on_pr_merge: row.get::<_, i64>(11)? != 0,
            writeback_comment: row.get::<_, i64>(12)? != 0,
            default_progress_mode,
            base_url: row.get(14)?,
            workspace_id: row.get(15)?,
            workspace_name: row.get(16)?,
            remote_project_id: row.get(17)?,
            remote_project_name: row.get(18)?,
            has_pat: false,
            auth_status: row.get(20)?,
            account_login: row.get(21)?,
            sync_cursor: row.get(22)?,
            last_synced_at: row.get(23)?,
            last_sync_error: row.get(24)?,
            created_at: row.get(25)?,
            updated_at: row.get(26)?,
        },
        credential_ref,
    })
}
