use tauri::State;

use super::commands::{
    build_agent_session_service, open_initialized_agent_session_database,
    prepare_agent_session_data_dir,
};
use crate::app_state::AppState;
use crate::logging::CommandResultExt;
use crate::types::agent_session_original::{
    OpenOriginalAgentSessionInput, OpenOriginalAgentSessionResult,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::original_session::{
    GetOriginalSessionAvailabilityInput, OriginalSessionAvailabilityResponse,
};

#[tauri::command]
pub async fn get_original_session_availability(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetOriginalSessionAvailabilityInput,
) -> Result<OriginalSessionAvailabilityResponse, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    get_original_session_availability_blocking(data_dir, input)
        .await
        .log_if_error("get_original_session_availability")
}

pub(super) async fn get_original_session_availability_blocking(
    data_dir: std::path::PathBuf,
    input: GetOriginalSessionAvailabilityInput,
) -> Result<OriginalSessionAvailabilityResponse, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;
        let service = build_agent_session_service(&database.connection);
        super::original_session::get_original_session_availability(&service, &data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to probe original Agent session availability.",
        )
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub async fn open_original_agent_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: OpenOriginalAgentSessionInput,
) -> Result<OpenOriginalAgentSessionResult, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;
        let service = build_agent_session_service(&database.connection);
        service.open_original_agent_session(&data_dir, input, &project_terminals, &pty_sessions)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Failed to open the original Agent session.",
        )
        .with_reason("originalSessionSpawnFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("open_original_agent_session")
}

#[cfg(test)]
mod tests {
    use std::fs;

    use rusqlite::params;
    use tempfile::tempdir;

    use super::{get_original_session_availability, get_original_session_availability_blocking};
    use crate::features::agent_session::build_standalone_archive_log_path;
    use crate::features::agent_session::commands::open_initialized_agent_session_database;
    use crate::local_data_service::LocalDataService;
    use crate::types::agent_session_original::OriginalSessionUnavailableReason;
    use crate::types::errors::{CommandError, CommandErrorCode};
    use crate::types::original_session::{
        GetOriginalSessionAvailabilityInput, OriginalSessionAvailabilityResponse,
    };

    fn assert_async_command<'a, F, Fut>(_: F)
    where
        F: FnOnce(
            tauri::AppHandle,
            tauri::State<'a, crate::app_state::AppState>,
            GetOriginalSessionAvailabilityInput,
        ) -> Fut,
        Fut:
            std::future::Future<Output = Result<OriginalSessionAvailabilityResponse, CommandError>>,
    {
    }

    fn seed_fixture(data_dir: &std::path::Path, ws_exists: &std::path::Path) {
        LocalDataService::new()
            .initialize(data_dir)
            .expect("init data dir");
        let db = open_initialized_agent_session_database(data_dir).expect("open db");
        let conn = &db.connection;
        let missing_repo = data_dir.join("missing-repo");
        conn.execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'P1', ?1, 1, 1), (2, 'P2', ?2, 1, 1)",
            params![ws_exists.to_string_lossy(), missing_repo.to_string_lossy()],
        )
        .expect("projects");
        conn.execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (101, 'Codex', 'codex', 'codex', 'global', NULL, 'auto', 0, '', '', 0, 'tui', 1)",
            [],
        )
        .expect("profile");
        conn.execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (11, 1, 1, 'Done 1', '', 'completed', 1, 1, 0),
                    (22, 2, 1, 'Done 2', '', 'completed', 1, 1, 0)",
            [],
        )
        .expect("issues");
        let missing_ws = data_dir.join("missing-ws");
        let archive_path = build_standalone_archive_log_path(data_dir, 2, 1).expect("archive");
        fs::write(&archive_path, "done").expect("write archive");
        conn.execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, agent_profile_id, provider_session_id,
               status, attention, working_dir, workspace_path, command_snapshot,
               prompt_snapshot, log_path, last_active_at, started_at, del
             ) VALUES
               (1, 1, 1, 11, 101, 'c-1', 'closed', 'none', ?1, ?1, 'codex', '', '/tmp/s1.log', 1, 1, 0),
               (2, 2, 1, 22, 101, 'c-2', 'closed', 'none', ?2, ?2, 'codex', '', '/tmp/s2.log', 1, 1, 0),
               (3, 2, 2, NULL, 101, 'c-3', 'closed', 'none', ?2, ?2, 'codex', '', ?3, 1, 1, 0)",
            params![
                ws_exists.to_string_lossy(),
                missing_ws.to_string_lossy(),
                archive_path,
            ],
        )
        .expect("sessions");
    }

    #[test]
    fn get_original_session_availability_probes_dirs_for_issue_and_standalone() {
        assert_async_command(get_original_session_availability);
        let temp = tempdir().expect("tempdir");
        let data_dir = temp.path().join("data");
        let ws_dir = temp.path().join("ws");
        fs::create_dir_all(&ws_dir).expect("ws dir");
        seed_fixture(&data_dir, &ws_dir);

        let ok = tauri::async_runtime::block_on(get_original_session_availability_blocking(
            data_dir.clone(),
            GetOriginalSessionAvailabilityInput {
                project_id: 1,
                session_id: 1,
            },
        ))
        .expect("existing ws should succeed");
        assert_eq!(ok.session_id, 1);
        assert_eq!(ok.unavailable_reason, None);

        let missing_issue_dir =
            tauri::async_runtime::block_on(get_original_session_availability_blocking(
                data_dir.clone(),
                GetOriginalSessionAvailabilityInput {
                    project_id: 2,
                    session_id: 2,
                },
            ))
            .expect("missing dir should return reason");
        assert_eq!(
            missing_issue_dir.unavailable_reason,
            Some(OriginalSessionUnavailableReason::ProjectDirMissing)
        );

        let missing_standalone_dir =
            tauri::async_runtime::block_on(get_original_session_availability_blocking(
                data_dir,
                GetOriginalSessionAvailabilityInput {
                    project_id: 2,
                    session_id: 3,
                },
            ))
            .expect("completed standalone missing dir should return reason");
        assert_eq!(
            missing_standalone_dir.unavailable_reason,
            Some(OriginalSessionUnavailableReason::ProjectDirMissing)
        );
    }

    #[test]
    fn get_original_session_availability_rejects_missing_and_cross_project_inputs() {
        assert_async_command(get_original_session_availability);
        let temp = tempdir().expect("tempdir");
        let data_dir = temp.path().join("data");
        let ws_dir = temp.path().join("ws");
        fs::create_dir_all(&ws_dir).expect("ws dir");
        seed_fixture(&data_dir, &ws_dir);

        let missing_project =
            tauri::async_runtime::block_on(get_original_session_availability_blocking(
                data_dir.clone(),
                GetOriginalSessionAvailabilityInput {
                    project_id: 999,
                    session_id: 1,
                },
            ))
            .expect_err("missing project must fail");
        assert_eq!(missing_project.code, CommandErrorCode::ProjectNotFound);

        let missing_session =
            tauri::async_runtime::block_on(get_original_session_availability_blocking(
                data_dir.clone(),
                GetOriginalSessionAvailabilityInput {
                    project_id: 1,
                    session_id: 999,
                },
            ))
            .expect_err("missing session must fail");
        assert_eq!(missing_session.code, CommandErrorCode::IssueNotFound);
        assert_eq!(missing_session.reason.as_deref(), Some("sessionNotFound"));

        let cross_project =
            tauri::async_runtime::block_on(get_original_session_availability_blocking(
                data_dir,
                GetOriginalSessionAvailabilityInput {
                    project_id: 1,
                    session_id: 2,
                },
            ))
            .expect_err("cross-project session must fail");
        assert_eq!(
            cross_project.code,
            CommandErrorCode::AgentSessionValidationFailed
        );
        assert_eq!(cross_project.reason.as_deref(), Some("sessionNotInProject"));
    }

    #[test]
    fn compute_original_session_unavailable_reason_returns_none_when_incomplete_and_dirs_missing() {
        use crate::features::agent_session::original_session::compute_original_session_unavailable_reason;
        use crate::types::agent_profile::AgentType;
        use crate::types::issue::IssueStatus;

        let temp = tempdir().expect("tempdir");
        let missing_ws = temp.path().join("missing-ws");
        let missing_repo = temp.path().join("missing-repo");
        assert!(!missing_ws.exists());
        assert!(!missing_repo.exists());
        let ws = missing_ws.to_string_lossy();
        let repo = missing_repo.to_string_lossy();

        assert_eq!(
            compute_original_session_unavailable_reason(
                Some(&IssueStatus::Running),
                false,
                &AgentType::Codex,
                Some("c-1"),
                Some(&ws),
                &ws,
                &repo,
            ),
            None
        );
        assert_eq!(
            compute_original_session_unavailable_reason(
                None,
                false,
                &AgentType::Codex,
                Some("c-1"),
                Some(&ws),
                &ws,
                &repo,
            ),
            None
        );
    }
}
