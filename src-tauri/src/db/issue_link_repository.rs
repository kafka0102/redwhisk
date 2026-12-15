use rusqlite::{params, Connection, OptionalExtension};

use super::agent_team_repository_helpers::with_savepoint;
use super::issue_external_ref_repository::NewIssueExternalRef;
use super::issue_link_dual_write::{
    find_link_by_id, row_to_record, sync_legacy_ref_for_link, upsert_from_external_ref,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssueLinkRecord {
    pub id: i64,
    pub issue_id: i64,
    pub project_id: i64,
    pub tracker_kind: String,
    pub tracker_instance: String,
    pub scope: String,
    pub external_id: String,
    pub external_number: Option<i64>,
    pub external_key: String,
    pub external_url: String,
    pub role: String,
    pub remote_lifecycle: String,
    pub remote_status_raw: String,
    pub remote_revision: Option<String>,
    pub remote_author_login: Option<String>,
    pub remote_assignees_json: String,
    pub remote_labels_json: String,
    pub text_sync: String,
    pub progress_mode: String,
    pub capabilities_snapshot: String,
    pub sync_status: String,
    pub client_token: Option<String>,
    pub remote_closed_while_running: bool,
    pub remote_reopened: bool,
    pub last_error: Option<String>,
    pub remote_updated_at: i64,
    pub synced_at: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewIssueLink<'a> {
    pub issue_id: i64,
    pub project_id: i64,
    pub tracker_kind: &'a str,
    pub tracker_instance: &'a str,
    pub scope: &'a str,
    pub external_id: &'a str,
    pub external_number: Option<i64>,
    pub external_key: &'a str,
    pub external_url: &'a str,
    pub role: &'a str,
    pub sync_status: &'a str,
    pub client_token: Option<&'a str>,
    pub now: i64,
}

pub struct IssueLinkRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> IssueLinkRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    /// 插入关联，并在同一事务内对合格的 GitHub/GitLab 关联双写 `issue_external_refs`。
    pub fn insert(&self, link: &NewIssueLink<'_>) -> rusqlite::Result<i64> {
        with_savepoint(self.connection, "insert_issue_link", || {
            self.connection.execute(
                "INSERT INTO issue_links (
                    issue_id, project_id, tracker_kind, tracker_instance, scope,
                    external_id, external_number, external_key, external_url, role,
                    sync_status, client_token, remote_updated_at, synced_at, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13, ?13, ?13)",
                params![
                    link.issue_id,
                    link.project_id,
                    link.tracker_kind,
                    link.tracker_instance.to_ascii_lowercase(),
                    link.scope,
                    link.external_id,
                    link.external_number,
                    link.external_key,
                    link.external_url,
                    link.role,
                    link.sync_status,
                    link.client_token,
                    link.now,
                ],
            )?;
            let link_id = self.connection.last_insert_rowid();
            sync_legacy_ref_for_link(self.connection, link_id)?;
            Ok(link_id)
        })
    }

    pub fn list_for_issue(&self, issue_id: i64) -> rusqlite::Result<Vec<IssueLinkRecord>> {
        let mut stmt = self.connection.prepare(
            "SELECT id, issue_id, project_id, tracker_kind, tracker_instance, scope,
                    external_id, external_number, external_key, external_url, role,
                    remote_lifecycle, remote_status_raw, remote_revision,
                    remote_author_login, remote_assignees_json, remote_labels_json,
                    text_sync, progress_mode, capabilities_snapshot, sync_status,
                    client_token, remote_closed_while_running, remote_reopened,
                    last_error, remote_updated_at, synced_at, created_at, updated_at
             FROM issue_links
             WHERE issue_id = ?1
             ORDER BY CASE role WHEN 'origin' THEN 0 WHEN 'published' THEN 1 ELSE 2 END, id ASC",
        )?;
        let rows = stmt.query_map(params![issue_id], row_to_record)?;
        rows.collect()
    }

    pub fn find_by_id(&self, link_id: i64) -> rusqlite::Result<Option<IssueLinkRecord>> {
        find_link_by_id(self.connection, link_id)
    }

    pub fn find_by_external_id(
        &self,
        project_id: i64,
        tracker_kind: &str,
        tracker_instance: &str,
        external_id: &str,
    ) -> rusqlite::Result<Option<IssueLinkRecord>> {
        self.connection
            .query_row(
                "SELECT id, issue_id, project_id, tracker_kind, tracker_instance, scope,
                        external_id, external_number, external_key, external_url, role,
                        remote_lifecycle, remote_status_raw, remote_revision,
                        remote_author_login, remote_assignees_json, remote_labels_json,
                        text_sync, progress_mode, capabilities_snapshot, sync_status,
                        client_token, remote_closed_while_running, remote_reopened,
                        last_error, remote_updated_at, synced_at, created_at, updated_at
                 FROM issue_links
                 WHERE project_id = ?1
                   AND tracker_kind = ?2
                   AND tracker_instance = ?3
                   AND external_id = ?4
                 LIMIT 1",
                params![
                    project_id,
                    tracker_kind,
                    tracker_instance.to_ascii_lowercase(),
                    external_id
                ],
                row_to_record,
            )
            .optional()
    }

    pub fn find_by_client_token(
        &self,
        project_id: i64,
        client_token: &str,
    ) -> rusqlite::Result<Option<IssueLinkRecord>> {
        self.connection
            .query_row(
                "SELECT id, issue_id, project_id, tracker_kind, tracker_instance, scope,
                        external_id, external_number, external_key, external_url, role,
                        remote_lifecycle, remote_status_raw, remote_revision,
                        remote_author_login, remote_assignees_json, remote_labels_json,
                        text_sync, progress_mode, capabilities_snapshot, sync_status,
                        client_token, remote_closed_while_running, remote_reopened,
                        last_error, remote_updated_at, synced_at, created_at, updated_at
                 FROM issue_links
                 WHERE project_id = ?1 AND client_token = ?2",
                params![project_id, client_token],
                row_to_record,
            )
            .optional()
    }

    pub fn update_sync_status(
        &self,
        link_id: i64,
        sync_status: &str,
        last_error: Option<&str>,
        updated_at: i64,
    ) -> rusqlite::Result<()> {
        with_savepoint(self.connection, "update_issue_link_sync_status", || {
            self.connection.execute(
                "UPDATE issue_links
                 SET sync_status = ?1, last_error = ?2, updated_at = ?3
                 WHERE id = ?4",
                params![sync_status, last_error, updated_at, link_id],
            )?;
            sync_legacy_ref_for_link(self.connection, link_id)?;
            Ok(())
        })
    }

    pub fn delete_link(&self, link_id: i64) -> rusqlite::Result<bool> {
        with_savepoint(self.connection, "delete_issue_link", || {
            let existing = find_link_by_id(self.connection, link_id)?;
            let deleted = self
                .connection
                .execute("DELETE FROM issue_links WHERE id = ?1", params![link_id])?;
            if let Some(link) = existing {
                if matches!(link.tracker_kind.as_str(), "github" | "gitlab")
                    && matches!(link.role.as_str(), "origin" | "published")
                {
                    if let Some(number) = link.external_number {
                        self.connection.execute(
                            "DELETE FROM issue_external_refs
                             WHERE issue_id = ?1 AND provider = ?2 AND external_number = ?3 AND repo = ?4",
                            params![link.issue_id, link.tracker_kind, number, &link.scope],
                        )?;
                    }
                }
            }
            Ok(deleted > 0)
        })
    }

    /// 过渡期双写：从 `issue_external_refs` 写入参数同步 upsert `issue_links`。
    pub(crate) fn upsert_from_external_ref(
        connection: &Connection,
        row: &NewIssueExternalRef<'_>,
        role: &str,
    ) -> rusqlite::Result<()> {
        upsert_from_external_ref(connection, row, role)
    }

    pub(crate) fn update_sync_status_by_issue(
        connection: &Connection,
        project_id: Option<i64>,
        issue_id: i64,
        sync_status: &str,
    ) -> rusqlite::Result<()> {
        match project_id {
            Some(pid) => connection.execute(
                "UPDATE issue_links
                 SET sync_status = ?1
                 WHERE issue_id = ?2 AND project_id = ?3
                   AND tracker_kind IN ('github', 'gitlab')
                   AND role IN ('origin', 'published')",
                params![sync_status, issue_id, pid],
            )?,
            None => connection.execute(
                "UPDATE issue_links
                 SET sync_status = ?1
                 WHERE issue_id = ?2
                   AND tracker_kind IN ('github', 'gitlab')
                   AND role IN ('origin', 'published')",
                params![sync_status, issue_id],
            )?,
        };
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn mark_remote_closed_dual_write(
        connection: &Connection,
        issue_id: i64,
    ) -> rusqlite::Result<()> {
        with_savepoint(
            connection,
            "writeback_mark_remote_closed_dual_write",
            || {
                connection.execute(
                    "UPDATE issue_external_refs SET remote_state = 'closed' WHERE issue_id = ?1",
                    params![issue_id],
                )?;
                connection.execute(
                    "UPDATE issue_links
                 SET remote_lifecycle = 'closed', remote_status_raw = 'closed'
                 WHERE issue_id = ?1
                   AND tracker_kind IN ('github', 'gitlab')
                   AND role IN ('origin', 'published')",
                    params![issue_id],
                )?;
                Ok(())
            },
        )
    }
}
