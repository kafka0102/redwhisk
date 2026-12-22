use std::collections::HashSet;

use rusqlite::Connection;

use crate::db::issue_external_ref_repository::IssueExternalRefRepository;
use crate::db::issue_repository::IssueRepository;
use crate::types::errors::CommandError;
use crate::types::issue::{issue_status_from_str, issue_status_to_str};

use super::port::{ForgeIssueError, RemoteIssue, TrackerPort};
use super::sync_decision::decide;
use super::sync_upsert::{apply_remote, persistence};

pub(super) fn find_existing_issue_id(
    refs: &IssueExternalRefRepository<'_>,
    project_id: i64,
    provider: &str,
    host: &str,
    repo: &str,
    remote: &RemoteIssue,
) -> Result<Option<i64>, CommandError> {
    if let Some(id) = refs
        .find_by_external_id(provider, host, &remote.external_id)
        .map_err(persistence)?
    {
        return Ok(Some(id));
    }
    refs.find_by_external_number(project_id, provider, host, repo, remote.number)
        .map_err(persistence)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn reconcile_missing_open_issues(
    connection: &Connection,
    refs: &IssueExternalRefRepository<'_>,
    project_id: i64,
    provider: &str,
    host: &str,
    repo: &str,
    seen_numbers: &HashSet<i64>,
    forge: &impl TrackerPort,
    now_ms: i64,
    timeline_targets: &mut Vec<(i64, i64, i64)>,
) -> Result<Option<ForgeIssueError>, CommandError> {
    let tracked = refs
        .list_tracked_open_numbers(project_id, provider, host, repo)
        .map_err(persistence)?;
    for (_issue_id, external_number) in tracked {
        if seen_numbers.contains(&external_number) {
            continue;
        }
        match forge.get_issue(&external_number.to_string()) {
            Ok(remote) => {
                if remote.is_pull_request {
                    continue;
                }
                if find_existing_issue_id(refs, project_id, provider, host, repo, &remote)?
                    .is_none()
                {
                    continue;
                }
                if let Some(issue_id) = apply_remote(
                    connection, project_id, provider, host, repo, &remote, now_ms,
                )? {
                    timeline_targets.push((issue_id, remote.number, remote.updated_at));
                }
            }
            Err(
                error @ (ForgeIssueError::Unauthenticated
                | ForgeIssueError::CliMissing
                | ForgeIssueError::Offline
                | ForgeIssueError::RateLimited),
            ) => return Ok(Some(error)),
            Err(
                ForgeIssueError::NotFound
                | ForgeIssueError::Gone
                | ForgeIssueError::Forbidden
                | ForgeIssueError::CommandFailed
                | ForgeIssueError::Unparseable,
            ) => {}
        }
    }
    Ok(None)
}

pub(super) fn heal_closed_ref_active_issues(
    connection: &Connection,
    refs: &IssueExternalRefRepository<'_>,
    project_id: i64,
    now_ms: i64,
) -> Result<(), CommandError> {
    let active = refs
        .list_closed_ref_active_issues(project_id)
        .map_err(persistence)?;
    for (issue_id, status_str) in active {
        let local = issue_status_from_str(&status_str).map_err(persistence)?;
        let has_session = refs
            .linked_session_count(project_id, issue_id)
            .map_err(persistence)?
            > 0;
        let decision = decide(local, false, has_session, true);
        if decision.next == local {
            continue;
        }
        let tx = connection.unchecked_transaction().map_err(persistence)?;
        IssueRepository::update_status_in_transaction(&tx, project_id, issue_id, decision.next)
            .map_err(persistence)?;
        if decision.write_action {
            refs.insert_remote_status_action(
                issue_id,
                issue_status_to_str(&local),
                issue_status_to_str(&decision.next),
                now_ms,
            )
            .map_err(persistence)?;
        }
        tx.commit().map_err(persistence)?;
    }
    Ok(())
}
