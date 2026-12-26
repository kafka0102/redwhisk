use tauri::State;

use super::workspace_commands::{prepare_workspace_data_dir, run_workspace_blocking};
use crate::app_state::AppState;
use crate::types::errors::CommandError;
use crate::types::session_workspace::{
    StatProjectWorktreeFilesInput, WorkspaceFileExistenceBatchResponse,
};

#[tauri::command]
pub async fn stat_project_worktree_files(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: StatProjectWorktreeFilesInput,
) -> Result<WorkspaceFileExistenceBatchResponse, CommandError> {
    let data_dir = prepare_workspace_data_dir(&app, &state)?;
    run_workspace_blocking(data_dir, move |service| service.stat_files_existence(input)).await
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use rusqlite::{params, Connection};
    use tempfile::tempdir;

    use super::super::workspace::tests::init_git_repo;
    use super::super::workspace::SessionWorkspaceService;
    use crate::db::agent_session_repository::AgentSessionRepository;
    use crate::db::migrations::MigrationRunner;
    use crate::db::project_repository::ProjectRepository;
    use crate::types::errors::CommandErrorCode;
    use crate::types::session_workspace::{
        StatProjectWorktreeFilesInput, WorkspaceFileExistenceEntry,
    };

    fn seed_project_db(repo_path: &Path) -> Connection {
        let connection = Connection::open_in_memory().expect("open db");
        MigrationRunner::default()
            .run(&connection)
            .expect("run migrations");
        connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'RedWhisk', ?1, 1, 1)",
                params![repo_path.to_string_lossy().to_string()],
            )
            .expect("insert project");
        connection
    }

    #[test]
    fn stat_project_worktree_files_preserves_order_and_rejects_invalid_entries_softly() {
        let dir = tempdir().expect("tempdir");
        let repo = dir.path().join("repo");
        let outside = dir.path().join("outside");
        fs::create_dir_all(repo.join("src")).expect("create repo src");
        fs::create_dir_all(&outside).expect("create outside");
        fs::write(repo.join("src/a.ts"), "export const a = 1;").expect("write a.ts");
        fs::write(outside.join("secret.ts"), "secret").expect("write secret.ts");

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("secret.ts"), repo.join("escape.ts"))
                .expect("create escaping symlink");
            std::os::unix::fs::symlink(repo.join("src/a.ts"), repo.join("inside-link.ts"))
                .expect("create inside symlink");
        }

        let abs_path = repo.join("src/a.ts").to_string_lossy().to_string();
        let mut paths = vec![
            "src/a.ts".to_string(),
            "src/missing.ts".to_string(),
            "src".to_string(),
            "../outside/secret.ts".to_string(),
            String::new(),
            abs_path.clone(),
        ];
        #[cfg(unix)]
        {
            paths.push("escape.ts".to_string());
            paths.push("inside-link.ts".to_string());
        }

        let connection = seed_project_db(&repo);
        let service = SessionWorkspaceService::new(
            ProjectRepository::new(&connection),
            AgentSessionRepository::new(&connection),
        );

        let response = service
            .stat_files_existence(StatProjectWorktreeFilesInput {
                project_id: 1,
                session_id: None,
                workspace_path: None,
                file_paths: paths,
            })
            .expect("stat_project_worktree_files should succeed");

        let mut expected = vec![
            WorkspaceFileExistenceEntry {
                file_path: "src/a.ts".to_string(),
                exists: true,
            },
            WorkspaceFileExistenceEntry {
                file_path: "src/missing.ts".to_string(),
                exists: false,
            },
            WorkspaceFileExistenceEntry {
                file_path: "src".to_string(),
                exists: false,
            },
            WorkspaceFileExistenceEntry {
                file_path: "../outside/secret.ts".to_string(),
                exists: false,
            },
            WorkspaceFileExistenceEntry {
                file_path: String::new(),
                exists: false,
            },
            WorkspaceFileExistenceEntry {
                file_path: abs_path,
                exists: false,
            },
        ];
        #[cfg(unix)]
        {
            expected.push(WorkspaceFileExistenceEntry {
                file_path: "escape.ts".to_string(),
                exists: false,
            });
            expected.push(WorkspaceFileExistenceEntry {
                file_path: "inside-link.ts".to_string(),
                exists: true,
            });
        }
        assert_eq!(response.entries, expected);

        let empty = service
            .stat_files_existence(StatProjectWorktreeFilesInput {
                project_id: 1,
                session_id: None,
                workspace_path: None,
                file_paths: Vec::new(),
            })
            .expect("empty list should succeed");
        assert!(empty.entries.is_empty());
    }

    #[test]
    fn stat_project_worktree_files_rejects_missing_project_and_inaccessible_workspace() {
        let dir = tempdir().expect("tempdir");
        let repo = dir.path().join("repo");
        fs::create_dir_all(&repo).expect("create repo");
        init_git_repo(&repo);
        let connection = seed_project_db(&repo);
        let service = SessionWorkspaceService::new(
            ProjectRepository::new(&connection),
            AgentSessionRepository::new(&connection),
        );

        let missing_project = service
            .stat_files_existence(StatProjectWorktreeFilesInput {
                project_id: 999,
                session_id: None,
                workspace_path: None,
                file_paths: vec!["src/a.ts".to_string()],
            })
            .expect_err("stat_project_worktree_files must reject missing project");
        assert_eq!(missing_project.code, CommandErrorCode::ProjectNotFound);

        let bad_workspace = service
            .stat_files_existence(StatProjectWorktreeFilesInput {
                project_id: 1,
                session_id: None,
                workspace_path: Some(dir.path().join("missing-wt").to_string_lossy().to_string()),
                file_paths: vec!["src/a.ts".to_string()],
            })
            .expect_err("stat_project_worktree_files must reject unknown workspace");
        assert_eq!(
            bad_workspace.code,
            CommandErrorCode::AgentSessionValidationFailed
        );
        assert_eq!(
            bad_workspace.reason.as_deref(),
            Some("codeWorkspaceNotFound")
        );

        fs::remove_dir_all(&repo).expect("remove repo");
        let removed_repo = service
            .stat_files_existence(StatProjectWorktreeFilesInput {
                project_id: 1,
                session_id: None,
                workspace_path: None,
                file_paths: vec!["src/a.ts".to_string()],
            })
            .expect_err("stat_project_worktree_files must reject inaccessible repo");
        assert_eq!(
            removed_repo.code,
            CommandErrorCode::AgentSessionValidationFailed
        );
        assert_eq!(removed_repo.reason.as_deref(), Some("repoPathInaccessible"));
    }
}
