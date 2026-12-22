use std::path::Path;

use rusqlite::{Connection, OptionalExtension};

use super::super::github_issue_mirror::{
    apply_remote, parse_remote_issue_view, view_remote_issue, ForgeIssueError,
};
use super::super::time::current_epoch_millis;
use super::super::validation::{issue_database_error, issue_not_found};
use super::{sync_status, RemoteProbeKind};
use crate::types::errors::CommandError;

pub(in crate::features::issue) fn apply_probe_remote_issue_if_active(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    provider: &str,
    stdout: &str,
) -> Result<bool, CommandError> {
    if matches!(
        sync_status(connection, issue_id)?.as_deref(),
        Some("kept_local" | "unlinked")
    ) {
        return Ok(false);
    }
    let Ok(remote) = parse_remote_issue_view(provider, stdout) else {
        return Ok(false);
    };
    let identity: Option<(String, String)> = connection
        .query_row(
            "SELECT host, repo FROM issue_external_refs WHERE issue_id = ?1 AND project_id = ?2",
            rusqlite::params![issue_id, project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(issue_database_error)?;
    let Some((host, repo)) = identity else {
        return Ok(false);
    };
    let read_status = || -> Result<Option<String>, CommandError> {
        connection
            .query_row(
                "SELECT status FROM issues WHERE id = ?1 AND project_id = ?2",
                rusqlite::params![issue_id, project_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(issue_database_error)
    };
    let before = read_status()?;
    apply_remote(
        connection,
        project_id,
        provider,
        &host,
        &repo,
        &remote,
        current_epoch_millis()?,
    )?;
    Ok(before != read_status()?)
}

pub(super) fn probe_for_retry(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
) -> Result<(RemoteProbeKind, Option<(String, String)>), CommandError> {
    let linked = connection
        .query_row(
            "SELECT provider, external_number
             FROM issue_external_refs
             WHERE issue_id = ?1 AND project_id = ?2",
            rusqlite::params![issue_id, project_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(issue_database_error)?
        .ok_or_else(|| issue_not_found(issue_id))?;
    let repo_path: String = connection
        .query_row(
            // allow-removed-projects: 按已知 project_id 读取仓库路径用于远端重试探活，保持既有行为
            "SELECT repo_path FROM projects WHERE id = ?1",
            rusqlite::params![project_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(issue_database_error)?
        .filter(|path: &String| !path.trim().is_empty())
        .ok_or_else(|| issue_not_found(issue_id))?;
    Ok(
        match view_remote_issue(&linked.0, Path::new(&repo_path), linked.1) {
            Ok(stdout) => (RemoteProbeKind::Available, Some((linked.0, stdout))),
            Err(ForgeIssueError::NotFound) => (RemoteProbeKind::NotFound, None),
            Err(ForgeIssueError::Gone) => (RemoteProbeKind::Gone, None),
            Err(ForgeIssueError::Forbidden) => (RemoteProbeKind::Forbidden, None),
            Err(_) => (RemoteProbeKind::Failed, None),
        },
    )
}
