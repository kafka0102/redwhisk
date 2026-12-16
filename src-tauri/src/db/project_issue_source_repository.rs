use rusqlite::{params, OptionalExtension};

use super::agent_team_repository_helpers::{current_unix_timestamp, with_savepoint};
use super::issue_external_ref_repository::normalize_forge_host;
use crate::types::project_issue_source::{
    ForgeAuthStatus, ForgeProvider, IssueCreateSource, IssueDisplayMode, IssueProgressMode,
    IssueSourceMode, IssueSyncScope, ProjectIssueConnection, ProjectIssueSourceSettings,
    UpdateProjectIssueSourceSettings,
};

#[derive(Debug)]
pub enum ProjectIssueSourceError {
    NotFound,
    Validation(&'static str),
    Database(rusqlite::Error),
}

impl std::fmt::Display for ProjectIssueSourceError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => formatter.write_str("project not found"),
            Self::Validation(reason) => formatter.write_str(reason),
            Self::Database(error) => write!(formatter, "{error}"),
        }
    }
}

impl From<rusqlite::Error> for ProjectIssueSourceError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

pub struct ProjectIssueSourceRepository<'connection> {
    connection: &'connection rusqlite::Connection,
}

impl<'connection> ProjectIssueSourceRepository<'connection> {
    pub fn new(connection: &'connection rusqlite::Connection) -> Self {
        Self { connection }
    }

    pub fn get(&self, project_id: i64) -> rusqlite::Result<Option<ProjectIssueSourceSettings>> {
        let Some(settings) = self
            .connection
            .query_row(
                // allow-removed-projects: 按显式 project_id 读写项目设置（含已移除项目回显场景）
                "SELECT issue_source_mode, issue_sync_scope, issue_sync_label, issue_sync_enabled,
                    issue_sync_interval_seconds, issue_writeback_close_on_complete,
                    issue_writeback_close_on_pr_merge, issue_writeback_comment, issue_create_source,
                    issue_display_mode, issue_progress_mode
             FROM projects WHERE id = ?1",
                params![project_id],
                |row| {
                    Ok(ProjectIssueSourceSettings {
                        project_id,
                        issue_source_mode: IssueSourceMode::parse(&row.get::<_, String>(0)?)
                            .ok_or(rusqlite::Error::InvalidQuery)?,
                        issue_sync_scope: IssueSyncScope::parse(&row.get::<_, String>(1)?)
                            .ok_or(rusqlite::Error::InvalidQuery)?,
                        issue_sync_label: row.get(2)?,
                        issue_sync_enabled: row.get::<_, i64>(3)? != 0,
                        issue_sync_interval_seconds: row.get(4)?,
                        issue_writeback_close_on_complete: row.get::<_, i64>(5)? != 0,
                        issue_writeback_close_on_pr_merge: row.get::<_, i64>(6)? != 0,
                        issue_writeback_comment: row.get::<_, i64>(7)? != 0,
                        issue_create_source: IssueCreateSource::parse(&row.get::<_, String>(8)?)
                            .ok_or(rusqlite::Error::InvalidQuery)?,
                        issue_display_mode: IssueDisplayMode::parse(&row.get::<_, String>(9)?)
                            .ok_or(rusqlite::Error::InvalidQuery)?,
                        issue_progress_mode: IssueProgressMode::parse(&row.get::<_, String>(10)?)
                            .ok_or(rusqlite::Error::InvalidQuery)?,
                        local_issue_count: 0,
                        remote_issue_count: 0,
                        connection: ProjectIssueConnection::unknown(),
                    })
                },
            )
            .optional()?
        else {
            return Ok(None);
        };

        let connection = self.read_connection(project_id)?;
        let (local_issue_count, remote_issue_count) = self.count_issues(project_id)?;
        Ok(Some(ProjectIssueSourceSettings {
            connection,
            local_issue_count,
            remote_issue_count,
            ..settings
        }))
    }

    pub fn update(
        &self,
        input: UpdateProjectIssueSourceSettings,
    ) -> Result<ProjectIssueSourceSettings, ProjectIssueSourceError> {
        let current = self
            .get(input.project_id)?
            .ok_or(ProjectIssueSourceError::NotFound)?;
        let next = resolve_settings(&current, &input)?;
        let reset_sync_clock = should_reset_issue_sync_clock(&current, &next);
        let updated = with_savepoint(
            self.connection,
            "update_project_issue_source_settings",
            || {
                let updated = self.connection.execute(
                    "UPDATE projects
                 SET issue_source_mode = ?2,
                     issue_sync_scope = ?3,
                     issue_sync_label = ?4,
                     issue_sync_enabled = ?5,
                     issue_sync_interval_seconds = ?6,
                     issue_writeback_close_on_complete = ?7,
                     issue_writeback_close_on_pr_merge = ?8,
                     issue_writeback_comment = ?9,
                     issue_create_source = ?10,
                     issue_display_mode = ?11,
                     issue_progress_mode = ?12,
                     last_issue_synced_at = CASE WHEN ?13 != 0 THEN NULL ELSE last_issue_synced_at END
                 WHERE id = ?1",
                    params![
                        next.project_id,
                        next.issue_source_mode.as_str(),
                        next.issue_sync_scope.as_str(),
                        next.issue_sync_label,
                        bool_to_int(next.issue_sync_enabled),
                        next.issue_sync_interval_seconds,
                        bool_to_int(next.issue_writeback_close_on_complete),
                        bool_to_int(next.issue_writeback_close_on_pr_merge),
                        bool_to_int(next.issue_writeback_comment),
                        next.issue_create_source.as_str(),
                        next.issue_display_mode.as_str(),
                        next.issue_progress_mode.as_str(),
                        bool_to_int(reset_sync_clock),
                    ],
                )?;
                if updated > 0 {
                    self.sync_default_source_from_settings(&next)?;
                }
                Ok(updated)
            },
        )?;
        if updated == 0 {
            return Err(ProjectIssueSourceError::NotFound);
        }
        self.get(input.project_id)?
            .ok_or(ProjectIssueSourceError::NotFound)
    }

    pub fn sync_default_source_from_settings(
        &self,
        settings: &ProjectIssueSourceSettings,
    ) -> rusqlite::Result<()> {
        let now = current_unix_timestamp(self.connection)?;
        let enabled =
            settings.issue_source_mode != IssueSourceMode::Local && settings.issue_sync_enabled;
        let filter_json = settings
            .issue_sync_label
            .as_deref()
            .map(|label| serde_json::json!({ "label": label }).to_string())
            .unwrap_or_else(|| "{}".to_string());
        let create_default = settings.issue_create_source == IssueCreateSource::Remote;

        if let (Some(provider), Some(scope)) = (
            settings.connection.provider,
            settings
                .connection
                .repo_path
                .as_deref()
                .map(str::trim)
                .filter(|path| !path.is_empty()),
        ) {
            let default_host = match provider {
                ForgeProvider::Github => "github.com",
                ForgeProvider::Gitlab => "gitlab.com",
            };
            let instance = settings
                .connection
                .host_url
                .as_deref()
                .map(normalize_forge_host)
                .filter(|host| !host.is_empty())
                .unwrap_or_else(|| default_host.to_string());
            self.connection.execute(
                "INSERT INTO project_issue_sources (
                    project_id, tracker_kind, tracker_instance, scope, enabled, sync_scope,
                    sync_filter_json, sync_interval_seconds, create_default,
                    writeback_close_on_complete, writeback_close_on_pr_merge, writeback_comment,
                    default_progress_mode, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)
                 ON CONFLICT(project_id, tracker_kind, tracker_instance, scope) DO UPDATE SET
                    enabled = excluded.enabled,
                    sync_scope = excluded.sync_scope,
                    sync_filter_json = excluded.sync_filter_json,
                    sync_interval_seconds = excluded.sync_interval_seconds,
                    create_default = excluded.create_default,
                    writeback_close_on_complete = excluded.writeback_close_on_complete,
                    writeback_close_on_pr_merge = excluded.writeback_close_on_pr_merge,
                    writeback_comment = excluded.writeback_comment,
                    default_progress_mode = excluded.default_progress_mode,
                    updated_at = excluded.updated_at",
                params![
                    settings.project_id,
                    provider.as_str(),
                    instance,
                    scope,
                    bool_to_int(enabled),
                    settings.issue_sync_scope.as_str(),
                    filter_json,
                    settings.issue_sync_interval_seconds,
                    bool_to_int(create_default),
                    bool_to_int(settings.issue_writeback_close_on_complete),
                    bool_to_int(settings.issue_writeback_close_on_pr_merge),
                    bool_to_int(settings.issue_writeback_comment),
                    settings.issue_progress_mode.as_str(),
                    now,
                ],
            )?;
        }

        self.connection.execute(
            "UPDATE project_issue_sources
             SET default_progress_mode = ?2, updated_at = ?3
             WHERE project_id = ?1 AND tracker_kind IN ('github', 'gitlab')",
            params![
                settings.project_id,
                settings.issue_progress_mode.as_str(),
                now
            ],
        )?;
        Ok(())
    }

    pub fn has_complete_connection_identity(connection: &ProjectIssueConnection) -> bool {
        let host_ok = connection
            .host_url
            .as_deref()
            .map(normalize_forge_host)
            .is_some_and(|host| !host.is_empty());
        let repo_ok = connection
            .repo_path
            .as_deref()
            .map(str::trim)
            .is_some_and(|repo| !repo.is_empty());
        connection.provider.is_some() && host_ok && repo_ok
    }

    pub fn seed_connection_identity_if_missing(
        &self,
        project_id: i64,
        provider: ForgeProvider,
        host_url: &str,
        repo_path: &str,
        checked_at: i64,
    ) -> rusqlite::Result<bool> {
        let trimmed_host = host_url.trim();
        let trimmed_repo = repo_path.trim();
        if normalize_forge_host(trimmed_host).is_empty() || trimmed_repo.is_empty() {
            return Ok(false);
        }
        let current = self.read_connection(project_id)?;
        if Self::has_complete_connection_identity(&current) {
            return Ok(false);
        }
        with_savepoint(self.connection, "seed_project_forge_connection", || {
            self.connection.execute(
                "INSERT INTO project_forge_connections (
                    project_id, provider, host_url, repo_path, login, auth_kind, auth_status,
                    scopes_json, cli_installed, cli_authenticated, checked_at
                 ) VALUES (?1, ?2, ?3, ?4, NULL, 'cli', 'unknown', '[]', 0, 0, ?5)
                 ON CONFLICT(project_id) DO UPDATE SET
                    provider = excluded.provider,
                    host_url = excluded.host_url,
                    repo_path = excluded.repo_path,
                    login = NULL,
                    auth_kind = 'cli',
                    auth_status = 'unknown',
                    scopes_json = '[]',
                    cli_installed = 0,
                    cli_authenticated = 0,
                    checked_at = excluded.checked_at",
                params![
                    project_id,
                    provider.as_str(),
                    trimmed_host,
                    trimmed_repo,
                    checked_at,
                ],
            )?;
            if let Some(settings) = self.get(project_id)? {
                self.sync_default_source_from_settings(&settings)?;
            }
            Ok(true)
        })
    }

    fn read_connection(&self, project_id: i64) -> rusqlite::Result<ProjectIssueConnection> {
        let row = self
            .connection
            .query_row(
                "SELECT provider, host_url, repo_path, login, cli_installed, cli_authenticated,
                        auth_status, checked_at
                 FROM project_forge_connections
                 WHERE project_id = ?1",
                params![project_id],
                |row| {
                    let provider = match row.get::<_, Option<String>>(0)? {
                        Some(value) => Some(
                            ForgeProvider::parse(&value).ok_or(rusqlite::Error::InvalidQuery)?,
                        ),
                        None => None,
                    };
                    let auth_status = ForgeAuthStatus::parse(&row.get::<_, String>(6)?)
                        .ok_or(rusqlite::Error::InvalidQuery)?;
                    Ok(ProjectIssueConnection {
                        provider,
                        host_url: row.get(1)?,
                        repo_path: row.get(2)?,
                        login: row.get(3)?,
                        cli_installed: row.get::<_, i64>(4)? != 0,
                        cli_authenticated: row.get::<_, i64>(5)? != 0,
                        auth_status,
                        checked_at: row.get(7)?,
                    })
                },
            )
            .optional()?;
        Ok(row.unwrap_or_else(ProjectIssueConnection::unknown))
    }

    fn count_issues(&self, project_id: i64) -> rusqlite::Result<(i64, i64)> {
        self.connection.query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN source = 'local' AND del = 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN source = 'remote' AND del = 0 THEN 1 ELSE 0 END), 0)
             FROM issues
             WHERE project_id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
    }
}

fn bool_to_int(value: bool) -> i64 {
    if value {
        1
    } else {
        0
    }
}

fn should_reset_issue_sync_clock(
    current: &ProjectIssueSourceSettings,
    next: &ProjectIssueSourceSettings,
) -> bool {
    current.issue_sync_scope != next.issue_sync_scope
        || current.issue_sync_label != next.issue_sync_label
        || (current.issue_source_mode == IssueSourceMode::Local
            && next.issue_source_mode != IssueSourceMode::Local)
}

pub(crate) fn resolve_settings(
    current: &ProjectIssueSourceSettings,
    input: &UpdateProjectIssueSourceSettings,
) -> Result<ProjectIssueSourceSettings, ProjectIssueSourceError> {
    let mut next = current.clone();
    if let Some(mode) = input.issue_source_mode {
        next.issue_source_mode = mode;
        match mode {
            IssueSourceMode::Local => next.issue_create_source = IssueCreateSource::Local,
            IssueSourceMode::Remote => next.issue_create_source = IssueCreateSource::Remote,
            IssueSourceMode::Mixed => {
                if let Some(create_source) = input.issue_create_source {
                    next.issue_create_source = create_source;
                }
            }
        }
    } else if next.issue_source_mode == IssueSourceMode::Mixed {
        if let Some(create_source) = input.issue_create_source {
            next.issue_create_source = create_source;
        }
    }

    if let Some(scope) = input.issue_sync_scope {
        next.issue_sync_scope = scope;
    }
    if let Some(display_mode) = input.issue_display_mode {
        next.issue_display_mode = display_mode;
    }
    if next.issue_sync_scope == IssueSyncScope::Label {
        if let Some(label) = &input.issue_sync_label {
            let trimmed = label.trim();
            if trimmed.is_empty() {
                return Err(ProjectIssueSourceError::Validation(
                    "issueSyncLabelRequired",
                ));
            }
            next.issue_sync_label = Some(trimmed.to_string());
        } else if next
            .issue_sync_label
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .is_empty()
        {
            return Err(ProjectIssueSourceError::Validation(
                "issueSyncLabelRequired",
            ));
        }
    } else {
        next.issue_sync_label = None;
    }

    if let Some(enabled) = input.issue_sync_enabled {
        next.issue_sync_enabled = enabled;
    }
    if let Some(interval) = input.issue_sync_interval_seconds {
        if interval < 60 {
            return Err(ProjectIssueSourceError::Validation(
                "issueSyncIntervalInvalid",
            ));
        }
        next.issue_sync_interval_seconds = interval;
    }
    if let Some(enabled) = input.issue_writeback_close_on_complete {
        next.issue_writeback_close_on_complete = enabled;
    }
    if let Some(enabled) = input.issue_writeback_close_on_pr_merge {
        next.issue_writeback_close_on_pr_merge = enabled;
    }
    if let Some(enabled) = input.issue_writeback_comment {
        next.issue_writeback_comment = enabled;
    }
    if let Some(progress_mode) = input.issue_progress_mode {
        next.issue_progress_mode = progress_mode;
    }
    Ok(next)
}

#[cfg(test)]
#[path = "project_issue_source_repository_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "project_issue_source_sync_clock_tests.rs"]
mod sync_clock_tests;
