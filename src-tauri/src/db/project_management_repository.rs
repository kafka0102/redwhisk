use rusqlite::params;

use super::ProjectRepository;
use crate::types::project::ProjectSummary;

impl ProjectRepository<'_> {
    pub fn set_hidden_in_all(
        &self,
        project_id: i64,
        hidden_in_all: bool,
    ) -> rusqlite::Result<ProjectSummary> {
        let updated = self.connection.execute(
            "UPDATE projects
             SET hidden_in_all = ?1
             WHERE id = ?2
               AND removed_at IS NULL",
            params![i64::from(hidden_in_all), project_id],
        )?;
        if updated == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }

        self.find_by_id(project_id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn set_pinned(&self, project_id: i64, pinned: bool) -> rusqlite::Result<ProjectSummary> {
        let updated = if pinned {
            self.connection.execute(
                "UPDATE projects
                 SET pinned_at = MAX(
                     CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
                     COALESCE((SELECT MAX(pinned_at) FROM projects), 0) + 1
                 )
                 WHERE id = ?1
                   AND removed_at IS NULL",
                params![project_id],
            )?
        } else {
            self.connection.execute(
                "UPDATE projects
                 SET pinned_at = NULL
                 WHERE id = ?1
                   AND removed_at IS NULL",
                params![project_id],
            )?
        };

        if updated == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }

        self.find_by_id(project_id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn touch_issue_activity(&self, project_id: i64, timestamp_ms: i64) -> rusqlite::Result<()> {
        self.connection.execute(
            "UPDATE projects
             SET last_issue_activity_at = MAX(COALESCE(last_issue_activity_at, ?1), ?1)
             WHERE id = ?2
               AND removed_at IS NULL",
            params![timestamp_ms, project_id],
        )?;
        Ok(())
    }
}
