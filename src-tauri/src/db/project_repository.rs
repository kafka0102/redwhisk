#[path = "project_management_repository.rs"]
mod project_management_repository;
#[path = "project_terminal_config_repository.rs"]
mod project_terminal_config_repository;

use rusqlite::{params, Connection, OptionalExtension};

use crate::types::project::{
    ProjectCompletionAction, ProjectPrTarget, ProjectSummary, ProjectWorktreeLocation,
};

const DEFAULT_FORGE_HOST: &str = "other";

pub struct ProjectRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> ProjectRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn connection(&self) -> &'connection Connection {
        self.connection
    }

    pub fn find_by_repo_path(&self, repo_path: &str) -> rusqlite::Result<Option<ProjectSummary>> {
        self.connection
            .query_row(
                "SELECT id, name, repo_path, worktree_location, worktree_setup_command, created_at, last_opened_at, removed_at, completion_action, pr_target, pr_draft, confirm_completion_action, hidden_in_all, pinned_at, last_issue_activity_at, default_workflow_id
                 FROM projects
                 WHERE repo_path = ?1
                   AND removed_at IS NULL",
                params![repo_path],
                project_from_row,
            )
            .optional()
    }

    pub fn find_by_repo_path_including_removed(
        &self,
        repo_path: &str,
    ) -> rusqlite::Result<Option<ProjectSummary>> {
        self.connection
            .query_row(
                "SELECT id, name, repo_path, worktree_location, worktree_setup_command, created_at, last_opened_at, removed_at, completion_action, pr_target, pr_draft, confirm_completion_action, hidden_in_all, pinned_at, last_issue_activity_at, default_workflow_id
                 FROM projects
                 WHERE repo_path = ?1",
                params![repo_path],
                project_from_row,
            )
            .optional()
    }

    pub fn find_by_id(&self, id: i64) -> rusqlite::Result<Option<ProjectSummary>> {
        self.connection
            .query_row(
                "SELECT id, name, repo_path, worktree_location, worktree_setup_command, created_at, last_opened_at, removed_at, completion_action, pr_target, pr_draft, confirm_completion_action, hidden_in_all, pinned_at, last_issue_activity_at, default_workflow_id
                 FROM projects
                 WHERE id = ?1
                   AND removed_at IS NULL",
                params![id],
                project_from_row,
            )
            .optional()
    }

    pub fn list_recent(&self) -> rusqlite::Result<Vec<ProjectSummary>> {
        let mut statement = self.connection.prepare(
            "SELECT id, name, repo_path, worktree_location, worktree_setup_command, created_at, last_opened_at, removed_at, completion_action, pr_target, pr_draft, confirm_completion_action, hidden_in_all, pinned_at, last_issue_activity_at, default_workflow_id
             FROM projects
             WHERE removed_at IS NULL
             ORDER BY CASE WHEN pinned_at IS NOT NULL THEN 0 ELSE 1 END ASC, pinned_at DESC, COALESCE(last_issue_activity_at, created_at) DESC, created_at DESC, name ASC",
        )?;

        let projects = statement
            .query_map([], project_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        Ok(projects)
    }

    pub fn delete_project(&self, id: i64) -> rusqlite::Result<()> {
        let tx = self.connection.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM project_labels WHERE project_id = ?1",
            params![id],
        )?;
        tx.execute(
            "DELETE FROM saved_agent_skills WHERE project_id = ?1",
            params![id],
        )?;
        let deleted = tx.execute("DELETE FROM projects WHERE id = ?1", params![id])?;
        if deleted == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        tx.commit()?;
        Ok(())
    }

    pub fn mark_removed(&self, id: i64) -> rusqlite::Result<ProjectSummary> {
        let updated = self.connection.execute(
            "UPDATE projects
             SET removed_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
             WHERE id = ?1
               AND removed_at IS NULL",
            params![id],
        )?;
        if updated == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        // 刚标记移除后 find_by_id 会过滤；用 including id 查询。
        self.find_by_id_including_removed(id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn find_by_id_including_removed(
        &self,
        id: i64,
    ) -> rusqlite::Result<Option<ProjectSummary>> {
        self.connection
            .query_row(
                "SELECT id, name, repo_path, worktree_location, worktree_setup_command, created_at, last_opened_at, removed_at, completion_action, pr_target, pr_draft, confirm_completion_action, hidden_in_all, pinned_at, last_issue_activity_at, default_workflow_id
                 FROM projects
                 WHERE id = ?1",
                params![id],
                project_from_row,
            )
            .optional()
    }

    pub fn restore_removed_with_settings(
        &self,
        id: i64,
        name: &str,
        repo_path: &str,
        worktree_location: ProjectWorktreeLocation,
        worktree_setup_command: &str,
        completion_action: Option<ProjectCompletionAction>,
        pr_target: Option<ProjectPrTarget>,
        pr_draft: Option<bool>,
        confirm_completion_action: Option<bool>,
        forge_host: &str,
    ) -> rusqlite::Result<ProjectSummary> {
        let completion_action = completion_action.map(project_completion_action_to_str);
        let pr_target = pr_target.map(project_pr_target_to_str);
        let pr_draft = pr_draft.map(|value| if value { 1 } else { 0 });
        let confirm_completion_action =
            confirm_completion_action.map(|value| if value { 1 } else { 0 });
        let updated = self.connection.execute(
            "UPDATE projects
             SET name = ?1,
                 repo_path = ?2,
                 worktree_location = ?3,
                 worktree_setup_command = ?4,
                 completion_action = COALESCE(?5, completion_action),
                 pr_target = COALESCE(?6, pr_target),
                 pr_draft = COALESCE(?7, pr_draft),
                 confirm_completion_action = COALESCE(?8, confirm_completion_action),
                 forge_host = ?9,
                 removed_at = NULL,
                 hidden_in_all = 0,
                 pinned_at = NULL,
                 last_opened_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
             WHERE id = ?10",
            params![
                name,
                repo_path,
                project_worktree_location_to_str(&worktree_location),
                worktree_setup_command,
                completion_action,
                pr_target,
                pr_draft,
                confirm_completion_action,
                forge_host,
                id
            ],
        )?;
        if updated == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        self.find_by_id(id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn insert(&self, name: &str, repo_path: &str) -> rusqlite::Result<ProjectSummary> {
        self.connection.execute(
            "INSERT INTO projects (name, repo_path, created_at, last_opened_at, worktree_location, worktree_setup_command)
             VALUES (?1, ?2, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), 'repo_sibling', '')",
            params![name, repo_path],
        )?;

        self.find_by_repo_path(repo_path)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn insert_or_get_existing(
        &self,
        name: &str,
        repo_path: &str,
    ) -> rusqlite::Result<ProjectSummary> {
        self.insert_or_get_existing_with_settings(
            name,
            repo_path,
            ProjectWorktreeLocation::RepoSibling,
            "",
            None,
            None,
            None,
            None,
            DEFAULT_FORGE_HOST,
        )
    }

    pub fn insert_or_get_existing_with_settings(
        &self,
        name: &str,
        repo_path: &str,
        worktree_location: ProjectWorktreeLocation,
        worktree_setup_command: &str,
        completion_action: Option<ProjectCompletionAction>,
        pr_target: Option<ProjectPrTarget>,
        pr_draft: Option<bool>,
        confirm_completion_action: Option<bool>,
        forge_host: &str,
    ) -> rusqlite::Result<ProjectSummary> {
        let completion_action = completion_action.map(project_completion_action_to_str);
        let pr_target = pr_target.map(project_pr_target_to_str);
        let pr_draft = pr_draft.map(|value| if value { 1 } else { 0 });
        let confirm_completion_action =
            confirm_completion_action.map(|value| if value { 1 } else { 0 });
        self.connection.execute(
            "INSERT OR IGNORE INTO projects (
                name, repo_path, created_at, last_opened_at, worktree_location, worktree_setup_command,
                completion_action, pr_target, pr_draft, confirm_completion_action, forge_host
             )
             VALUES (
                ?1, ?2,
                CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
                CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
                ?3, ?4,
                COALESCE(?5, 'merge_to_base'),
                COALESCE(?6, 'issue_base'),
                COALESCE(?7, 1),
                COALESCE(?8, 0),
                ?9
             )",
            params![
                name,
                repo_path,
                project_worktree_location_to_str(&worktree_location),
                worktree_setup_command,
                completion_action,
                pr_target,
                pr_draft,
                confirm_completion_action,
                forge_host,
            ],
        )?;

        self.find_by_repo_path(repo_path)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn insert_or_get_existing_for_path(
        &self,
        name: &str,
        repo_path: &std::path::Path,
        worktree_location: ProjectWorktreeLocation,
        worktree_setup_command: &str,
    ) -> rusqlite::Result<ProjectSummary> {
        let repo_path = repo_path.to_string_lossy().to_string();

        if let Some(project) = self.find_by_repo_path(&repo_path)? {
            return Ok(project);
        }

        self.insert_or_get_existing_with_settings(
            name,
            &repo_path,
            worktree_location,
            worktree_setup_command,
            None,
            None,
            None,
            None,
            DEFAULT_FORGE_HOST,
        )
    }

    pub fn update_last_opened_at(&self, id: i64) -> rusqlite::Result<ProjectSummary> {
        self.connection.execute(
            "UPDATE projects
             SET last_opened_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
             WHERE id = ?1",
            params![id],
        )?;

        self.find_by_id(id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn update_settings(
        &self,
        id: i64,
        name: &str,
        repo_path: &str,
        worktree_location: ProjectWorktreeLocation,
        worktree_setup_command: &str,
        completion_action: Option<ProjectCompletionAction>,
        pr_target: Option<ProjectPrTarget>,
        pr_draft: Option<bool>,
        confirm_completion_action: Option<bool>,
        forge_host: &str,
        default_workflow_id: Option<Option<i64>>,
    ) -> rusqlite::Result<ProjectSummary> {
        let completion_action = completion_action.map(project_completion_action_to_str);
        let pr_target = pr_target.map(project_pr_target_to_str);
        let pr_draft = pr_draft.map(|value| if value { 1 } else { 0 });
        let confirm_completion_action =
            confirm_completion_action.map(|value| if value { 1 } else { 0 });
        let update_default_workflow = i64::from(default_workflow_id.is_some());
        let next_default_workflow_id = default_workflow_id.flatten();
        self.connection.execute(
            "UPDATE projects
             SET name = ?1,
                 repo_path = ?2,
                 worktree_location = ?3,
                 worktree_setup_command = ?4,
                 completion_action = COALESCE(?5, completion_action),
                 pr_target = COALESCE(?6, pr_target),
                 pr_draft = COALESCE(?7, pr_draft),
                 confirm_completion_action = COALESCE(?8, confirm_completion_action),
                 forge_host = ?9,
                 default_workflow_id = CASE WHEN ?10 = 1 THEN ?11 ELSE default_workflow_id END,
                 removed_at = NULL
             WHERE id = ?12",
            params![
                name,
                repo_path,
                project_worktree_location_to_str(&worktree_location),
                worktree_setup_command,
                completion_action,
                pr_target,
                pr_draft,
                confirm_completion_action,
                forge_host,
                update_default_workflow,
                next_default_workflow_id,
                id
            ],
        )?;

        self.find_by_id(id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    /// 同类完成后建议只读已保存类别，排除正在填写的路径和已移除项目。
    pub fn latest_same_host_completion(
        &self,
        repo_path: &str,
        forge_host: &str,
    ) -> rusqlite::Result<Option<(ProjectCompletionAction, bool)>> {
        self.connection
            .query_row(
                "SELECT completion_action, confirm_completion_action
                 FROM projects
                 WHERE removed_at IS NULL
                   AND repo_path != ?1
                   AND forge_host = ?2
                 ORDER BY last_opened_at DESC, created_at DESC, name ASC
                 LIMIT 1",
                params![repo_path, forge_host],
                |row| {
                    Ok((
                        project_completion_action_from_str(&row.get::<_, String>(0)?)?,
                        row.get::<_, i64>(1)? != 0,
                    ))
                },
            )
            .optional()
    }
}

fn project_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProjectSummary> {
    Ok(ProjectSummary {
        id: row.get(0)?,
        name: row.get(1)?,
        repo_path: row.get(2)?,
        worktree_location: project_worktree_location_from_str(&row.get::<_, String>(3)?)?,
        worktree_setup_command: row.get(4)?,
        created_at: row.get(5)?,
        last_opened_at: row.get(6)?,
        removed_at: row.get(7)?,
        completion_action: project_completion_action_from_str(&row.get::<_, String>(8)?)?,
        pr_target: project_pr_target_from_str(&row.get::<_, String>(9)?)?,
        pr_draft: row.get::<_, i64>(10)? != 0,
        confirm_completion_action: row.get::<_, i64>(11)? != 0,
        hidden_in_all: row.get::<_, i64>(12)? != 0,
        pinned_at: row.get(13)?,
        last_issue_activity_at: row.get(14)?,
        default_workflow_id: row.get(15)?,
        code_workspaces: Vec::new(),
    })
}

pub fn project_worktree_location_from_str(
    value: &str,
) -> rusqlite::Result<ProjectWorktreeLocation> {
    match value {
        "repo_sibling" => Ok(ProjectWorktreeLocation::RepoSibling),
        "repo_internal" => Ok(ProjectWorktreeLocation::RepoInternal),
        "user_home" => Ok(ProjectWorktreeLocation::UserHome),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

pub fn project_completion_action_from_str(
    value: &str,
) -> rusqlite::Result<ProjectCompletionAction> {
    match value {
        "merge_to_base" => Ok(ProjectCompletionAction::MergeToBase),
        "open_pull_request" => Ok(ProjectCompletionAction::OpenPullRequest),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

pub fn project_completion_action_to_str(value: ProjectCompletionAction) -> &'static str {
    match value {
        ProjectCompletionAction::MergeToBase => "merge_to_base",
        ProjectCompletionAction::OpenPullRequest => "open_pull_request",
    }
}

pub fn project_pr_target_from_str(value: &str) -> rusqlite::Result<ProjectPrTarget> {
    match value {
        "issue_base" => Ok(ProjectPrTarget::IssueBase),
        "repo_default" => Ok(ProjectPrTarget::RepoDefault),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

pub fn project_pr_target_to_str(value: ProjectPrTarget) -> &'static str {
    match value {
        ProjectPrTarget::IssueBase => "issue_base",
        ProjectPrTarget::RepoDefault => "repo_default",
    }
}

pub fn project_worktree_location_to_str(value: &ProjectWorktreeLocation) -> &'static str {
    match value {
        ProjectWorktreeLocation::RepoSibling => "repo_sibling",
        ProjectWorktreeLocation::RepoInternal => "repo_internal",
        ProjectWorktreeLocation::UserHome => "user_home",
    }
}
