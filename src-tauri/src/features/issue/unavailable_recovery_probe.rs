use std::path::Path;

use rusqlite::{Connection, OptionalExtension};

use super::super::github_issue_mirror::{
    apply_remote, parse_remote_issue_view, view_remote_issue, ForgeIssueError,
};
use super::super::time::current_epoch_millis;
use super::super::validation::{issue_database_error, issue_not_found};
use super::{apply_issue_recovery_request, sync_status, IssueRecoveryRequest, RemoteProbeKind};
use crate::types::errors::CommandError;
use crate::types::issue_mirror::{IssueSyncChangedEvent, IssueSyncOutcome};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct ProbeApplyOutcome {
    pub(crate) status_changed: bool,
    pub(crate) created_at_changed: bool,
}

pub(in crate::features::issue) fn apply_probe_remote_issue_if_active(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    provider: &str,
    stdout: &str,
) -> Result<ProbeApplyOutcome, CommandError> {
    if matches!(
        sync_status(connection, issue_id)?.as_deref(),
        Some("kept_local" | "unlinked")
    ) {
        return Ok(ProbeApplyOutcome::default());
    }
    let Ok(remote) = parse_remote_issue_view(provider, stdout) else {
        return Ok(ProbeApplyOutcome::default());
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
        return Ok(ProbeApplyOutcome::default());
    };
    let read_state = || -> Result<Option<(String, i64)>, CommandError> {
        connection
            .query_row(
                "SELECT status, created_at FROM issues WHERE id = ?1 AND project_id = ?2",
                rusqlite::params![issue_id, project_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(issue_database_error)
    };
    let before = read_state()?;
    apply_remote(
        connection,
        project_id,
        provider,
        &host,
        &repo,
        &remote,
        current_epoch_millis()?,
    )?;
    let after = read_state()?;
    Ok(match (before, after) {
        (Some((b_status, b_created)), Some((a_status, a_created))) => ProbeApplyOutcome {
            status_changed: b_status != a_status,
            created_at_changed: b_created != a_created,
        },
        _ => ProbeApplyOutcome::default(),
    })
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

pub(super) fn run_retry_recovery(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
) -> Result<ProbeApplyOutcome, CommandError> {
    let (probe, viewed) = probe_for_retry(connection, project_id, issue_id)?;
    if matches!(
        sync_status(connection, issue_id)?.as_deref(),
        Some("kept_local" | "unlinked")
    ) {
        return Ok(ProbeApplyOutcome::default());
    }
    apply_issue_recovery_request(
        connection,
        project_id,
        issue_id,
        IssueRecoveryRequest::Retry(probe),
    )?;
    let Some((provider, stdout)) = viewed else {
        return Ok(ProbeApplyOutcome::default());
    };
    apply_probe_remote_issue_if_active(connection, project_id, issue_id, &provider, &stdout)
}

fn should_emit_sync_changed(outcome: ProbeApplyOutcome) -> bool {
    outcome.status_changed || outcome.created_at_changed
}

pub(super) fn emit_probe_outcome_events(
    app: &tauri::AppHandle,
    project_id: i64,
    issue_id: i64,
    outcome: ProbeApplyOutcome,
) {
    if should_emit_sync_changed(outcome) {
        super::super::commands::emit_issue_sync_changed(
            app,
            &IssueSyncChangedEvent {
                project_id,
                outcome: IssueSyncOutcome::Synced,
            },
        );
    }
    if outcome.status_changed {
        super::super::outbox_worker::emit_issue_detail_changed(app, issue_id);
        crate::features::project::commands::emit_project_list_changed(
            app,
            project_id,
            "issue_activity",
        );
    }
}

#[cfg(test)]
mod tests {
    use super::{should_emit_sync_changed, ProbeApplyOutcome};

    #[test]
    fn should_emit_sync_changed_when_either_status_or_created_at_changed() {
        assert!(!should_emit_sync_changed(ProbeApplyOutcome {
            status_changed: false,
            created_at_changed: false,
        }));
        assert!(should_emit_sync_changed(ProbeApplyOutcome {
            status_changed: true,
            created_at_changed: false,
        }));
        assert!(should_emit_sync_changed(ProbeApplyOutcome {
            status_changed: false,
            created_at_changed: true,
        }));
        assert!(should_emit_sync_changed(ProbeApplyOutcome {
            status_changed: true,
            created_at_changed: true,
        }));
    }
}
