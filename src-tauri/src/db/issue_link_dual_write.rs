use rusqlite::{params, Connection, OptionalExtension, Row};

use super::issue_external_ref_repository::NewIssueExternalRef;
use super::issue_link_repository::IssueLinkRecord;

pub fn legacy_sync_status(sync_status: &str) -> &'static str {
    match sync_status {
        "synced" | "creating" | "stale" => "synced",
        "unavailable" => "unavailable",
        "kept_local" => "kept_local",
        "unlinked" => "unlinked",
        "read_only" | "error" => "error",
        _ => "error",
    }
}

pub(super) fn upsert_from_external_ref(
    connection: &Connection,
    row: &NewIssueExternalRef<'_>,
    role: &str,
) -> rusqlite::Result<()> {
    let instance = row.host.to_ascii_lowercase();
    let key = format_external_key(row.provider, row.external_number);
    let lifecycle = if row.remote_state == "closed" {
        "closed"
    } else {
        "unstarted"
    };
    let revision = row.remote_updated_at.to_string();
    connection.execute(
        "INSERT INTO issue_links (
            issue_id, project_id, tracker_kind, tracker_instance, scope,
            external_id, external_number, external_key, external_url, role,
            remote_lifecycle, remote_status_raw, remote_revision,
            remote_author_login, remote_assignees_json, remote_labels_json,
            sync_status, remote_closed_while_running, remote_reopened,
            remote_updated_at, synced_at, created_at, updated_at
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
            ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?21, ?21
         )
         ON CONFLICT(issue_id, tracker_kind, tracker_instance, scope) DO UPDATE SET
            external_id = excluded.external_id,
            external_number = excluded.external_number,
            external_key = excluded.external_key,
            external_url = excluded.external_url,
            remote_lifecycle = excluded.remote_lifecycle,
            remote_status_raw = excluded.remote_status_raw,
            remote_revision = excluded.remote_revision,
            remote_author_login = excluded.remote_author_login,
            remote_assignees_json = excluded.remote_assignees_json,
            remote_labels_json = excluded.remote_labels_json,
            sync_status = excluded.sync_status,
            remote_closed_while_running = excluded.remote_closed_while_running,
            remote_reopened = excluded.remote_reopened,
            remote_updated_at = excluded.remote_updated_at,
            synced_at = excluded.synced_at,
            updated_at = excluded.updated_at",
        params![
            row.issue_id,
            row.project_id,
            row.provider,
            instance,
            row.repo,
            row.external_id,
            row.external_number,
            key,
            row.external_url,
            role,
            lifecycle,
            row.remote_state,
            revision,
            row.author_login,
            row.assignees_json,
            row.labels_json,
            row.sync_status,
            bool_to_int(row.remote_closed_while_running),
            bool_to_int(row.remote_reopened),
            row.remote_updated_at,
            row.synced_at,
        ],
    )?;
    Ok(())
}

pub(crate) fn sync_legacy_ref_for_link(
    connection: &Connection,
    link_id: i64,
) -> rusqlite::Result<()> {
    let Some(link) = find_link_by_id(connection, link_id)? else {
        return Ok(());
    };
    if !matches!(link.tracker_kind.as_str(), "github" | "gitlab")
        || !matches!(link.role.as_str(), "origin" | "published")
    {
        return Ok(());
    }
    let Some(external_number) = link.external_number.filter(|number| *number > 0) else {
        return Ok(());
    };
    if link.role == "published" {
        let has_origin: bool = connection.query_row(
            "SELECT EXISTS(
                SELECT 1 FROM issue_links
                WHERE issue_id = ?1 AND role = 'origin' AND id != ?2
             )",
            params![link.issue_id, link.id],
            |row| Ok(row.get::<_, i64>(0)? != 0),
        )?;
        if has_origin {
            return Ok(());
        }
    }
    let mapped_status = legacy_sync_status(&link.sync_status);
    let remote_state = if link.remote_lifecycle == "closed" || link.remote_status_raw == "closed" {
        "closed"
    } else {
        "open"
    };
    connection.execute(
        "INSERT INTO issue_external_refs (
            issue_id, project_id, provider, host, repo, external_id, external_number,
            external_url, remote_state, remote_author_login, remote_assignees_json,
            remote_labels_json, remote_updated_at, synced_at, sync_status,
            remote_closed_while_running, remote_reopened
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
         ON CONFLICT(issue_id) DO UPDATE SET
            provider = excluded.provider,
            host = excluded.host,
            repo = excluded.repo,
            external_id = excluded.external_id,
            external_number = excluded.external_number,
            external_url = excluded.external_url,
            remote_state = excluded.remote_state,
            remote_author_login = excluded.remote_author_login,
            remote_assignees_json = excluded.remote_assignees_json,
            remote_labels_json = excluded.remote_labels_json,
            remote_updated_at = excluded.remote_updated_at,
            synced_at = excluded.synced_at,
            sync_status = excluded.sync_status,
            remote_closed_while_running = excluded.remote_closed_while_running,
            remote_reopened = excluded.remote_reopened",
        params![
            link.issue_id,
            link.project_id,
            link.tracker_kind,
            link.tracker_instance,
            link.scope,
            link.external_id,
            external_number,
            link.external_url,
            remote_state,
            link.remote_author_login,
            link.remote_assignees_json,
            link.remote_labels_json,
            link.remote_updated_at,
            link.synced_at,
            mapped_status,
            bool_to_int(link.remote_closed_while_running),
            bool_to_int(link.remote_reopened),
        ],
    )?;
    Ok(())
}

pub(super) fn find_link_by_id(
    connection: &Connection,
    link_id: i64,
) -> rusqlite::Result<Option<IssueLinkRecord>> {
    connection
        .query_row(
            "SELECT id, issue_id, project_id, tracker_kind, tracker_instance, scope,
                    external_id, external_number, external_key, external_url, role,
                    remote_lifecycle, remote_status_raw, remote_revision,
                    remote_author_login, remote_assignees_json, remote_labels_json,
                    text_sync, progress_mode, capabilities_snapshot, sync_status,
                    client_token, remote_closed_while_running, remote_reopened,
                    last_error, remote_updated_at, synced_at, created_at, updated_at
             FROM issue_links WHERE id = ?1",
            params![link_id],
            row_to_record,
        )
        .optional()
}

pub(super) fn row_to_record(row: &Row<'_>) -> rusqlite::Result<IssueLinkRecord> {
    Ok(IssueLinkRecord {
        id: row.get(0)?,
        issue_id: row.get(1)?,
        project_id: row.get(2)?,
        tracker_kind: row.get(3)?,
        tracker_instance: row.get(4)?,
        scope: row.get(5)?,
        external_id: row.get(6)?,
        external_number: row.get(7)?,
        external_key: row.get(8)?,
        external_url: row.get(9)?,
        role: row.get(10)?,
        remote_lifecycle: row.get(11)?,
        remote_status_raw: row.get(12)?,
        remote_revision: row.get(13)?,
        remote_author_login: row.get(14)?,
        remote_assignees_json: row.get(15)?,
        remote_labels_json: row.get(16)?,
        text_sync: row.get(17)?,
        progress_mode: row.get(18)?,
        capabilities_snapshot: row.get(19)?,
        sync_status: row.get(20)?,
        client_token: row.get(21)?,
        remote_closed_while_running: row.get::<_, i64>(22)? != 0,
        remote_reopened: row.get::<_, i64>(23)? != 0,
        last_error: row.get(24)?,
        remote_updated_at: row.get(25)?,
        synced_at: row.get(26)?,
        created_at: row.get(27)?,
        updated_at: row.get(28)?,
    })
}

fn format_external_key(provider: &str, external_number: i64) -> String {
    match provider {
        "github" => format!("GH #{external_number}"),
        "gitlab" => format!("GL #{external_number}"),
        _ => format!("#{external_number}"),
    }
}

fn bool_to_int(value: bool) -> i64 {
    if value {
        1
    } else {
        0
    }
}
