use std::path::Path;

use tauri::State;

use super::commands::{
    build_agent_session_service, open_initialized_agent_session_database,
    prepare_agent_session_data_dir,
};
use crate::app_state::AppState;
use crate::logging::CommandResultExt;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::managed_skill::{ListSessionSkillReceiptsInput, SessionSkillReceiptsResponse};

pub(super) fn execute_list_session_skill_receipts(
    data_dir: &Path,
    input: ListSessionSkillReceiptsInput,
) -> Result<SessionSkillReceiptsResponse, CommandError> {
    let database = open_initialized_agent_session_database(data_dir)?;
    let service = build_agent_session_service(&database.connection);
    service.list_session_skill_receipts(input.session_id)
}

#[tauri::command]
pub async fn list_session_skill_receipts(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListSessionSkillReceiptsInput,
) -> Result<SessionSkillReceiptsResponse, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        execute_list_session_skill_receipts(&data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to query session skill delivery receipts.",
        )
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("list_session_skill_receipts")
}

#[cfg(test)]
mod tests {
    use rusqlite::params;
    use tempfile::tempdir;

    use super::execute_list_session_skill_receipts;
    use crate::db::connection::DatabaseConfig;
    use crate::db::migrations::MigrationRunner;
    use crate::db::skill_delivery_receipt_repository::{
        NewSkillDeliveryReceipt, SkillDeliveryMode, SkillDeliveryReceiptRepository,
    };
    use crate::types::errors::CommandErrorCode;
    use crate::types::managed_skill::ListSessionSkillReceiptsInput;
    use crate::types::saved_agent_skill::SkillSourceKind;

    #[test]
    fn list_session_skill_receipts_returns_rows_and_rejects_missing_session() {
        let dir = tempdir().expect("tempdir");
        let db = DatabaseConfig::new(dir.path()).open().expect("open db");
        MigrationRunner::default()
            .run(&db.connection)
            .expect("migrate");
        db.connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'RedWhisk', ?1, 1, 1)",
                params![dir.path().join("repo").to_string_lossy().to_string()],
            )
            .expect("project");
        db.connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope)
                 VALUES (1, 'Claude', 'claude', 'claude', 'global')",
                [],
            )
            .expect("profile");
        db.connection
            .execute(
                "INSERT INTO agent_sessions (
                    id, project_id, issue_id, agent_profile_id, status, attention,
                    working_dir, command_snapshot, prompt_snapshot, log_path,
                    last_active_at, started_at, number
                 ) VALUES (11, 1, NULL, 1, 'running', 'none', '/tmp', 'claude', '', '/tmp/s.log', 1, 1, 1)",
                [],
            )
            .expect("session");
        SkillDeliveryReceiptRepository::new(&db.connection)
            .insert_receipts(
                11,
                &[NewSkillDeliveryReceipt {
                    skill_id: Some(3),
                    source_kind: SkillSourceKind::Managed,
                    skill_name: "alpha",
                    delivery_mode: SkillDeliveryMode::PointerCli,
                    materialized_path: Some("/tmp/claude-plugin/skills/alpha"),
                    byte_size: 42,
                    content_sha256: "abc123",
                    verified: true,
                }],
                1000,
            )
            .expect("insert receipt");

        let ok = execute_list_session_skill_receipts(
            dir.path(),
            ListSessionSkillReceiptsInput { session_id: 11 },
        )
        .expect("list receipts");
        assert_eq!(ok.receipts.len(), 1);
        assert_eq!(ok.receipts[0].skill_name, "alpha");
        assert_eq!(ok.receipts[0].delivery_mode, SkillDeliveryMode::PointerCli);
        assert!(ok.receipts[0].verified);

        let err = execute_list_session_skill_receipts(
            dir.path(),
            ListSessionSkillReceiptsInput { session_id: 999 },
        )
        .expect_err("list_session_skill_receipts must reject missing session");
        assert_eq!(err.code, CommandErrorCode::IssueNotFound);
        assert_eq!(err.reason.as_deref(), Some("sessionNotFound"));
    }
}
