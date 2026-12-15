use tempfile::TempDir;

use super::issue_source_multi_commands::{
    clear_multica_pat_in_data_dir, create_multica_issue_source_in_data_dir,
    create_multica_issue_source_with_emit, list_project_issue_sources_in_data_dir,
    sync_project_issue_source_in_data_dir, sync_project_issue_source_with_emit,
    test_multica_connection_with_secrets, update_multica_issue_source_in_data_dir,
};
use super::issue_source_multi_commands_tests::{create_project, spawn_mock_server};
use crate::secret_store::InMemorySecretStore;
use crate::types::errors::CommandErrorCode;
use crate::types::project_issue_source::{
    CreateMulticaIssueSourceInput, IssueProgressMode, IssueSyncScope, TestMulticaConnectionInput,
    UpdateMulticaIssueSourceInput,
};

fn base_create_input(project_id: i64, base_url: String) -> CreateMulticaIssueSourceInput {
    CreateMulticaIssueSourceInput {
        project_id,
        base_url,
        pat: Some("mul_live_secret".into()),
        workspace_id: "ws-1".into(),
        workspace_name: Some("Acme".into()),
        remote_project_id: "p-1".into(),
        remote_project_name: Some("Core".into()),
        enabled: Some(true),
        sync_scope: Some(IssueSyncScope::Project),
        sync_filter_json: None,
        sync_interval_seconds: Some(90),
        create_default: Some(false),
        writeback_close_on_complete: Some(true),
        writeback_close_on_pr_merge: Some(true),
        writeback_comment: Some(true),
        default_progress_mode: Some(IssueProgressMode::CardPlusMilestones),
        account_login: Some("Alice".into()),
    }
}

#[test]
fn multica_commands_validate_failure_paths_and_test_connection_and_sync() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let project_id = create_project(data_dir.path(), &repos, "app");
    let secrets = InMemorySecretStore::new();

    let missing_pat_err = test_multica_connection_with_secrets(
        data_dir.path(),
        &secrets,
        TestMulticaConnectionInput {
            project_id: Some(project_id),
            source_id: None,
            base_url: "https://multica.example.com".into(),
            pat: None,
        },
    )
    .expect_err("missing pat");
    assert_eq!(missing_pat_err.reason.as_deref(), Some("multicaPatMissing"));

    let mut bad_url_in = base_create_input(project_id, "not-a-url".into());
    bad_url_in.pat = Some("mul_tok".into());
    let bad_url_err =
        create_multica_issue_source_in_data_dir(data_dir.path(), &secrets, bad_url_in)
            .expect_err("invalid url");
    assert_eq!(bad_url_err.reason.as_deref(), Some("multicaBaseUrlInvalid"));

    let mut bad_interval = base_create_input(project_id, "https://multica.example.com".into());
    bad_interval.sync_interval_seconds = Some(10);
    assert_eq!(
        create_multica_issue_source_in_data_dir(data_dir.path(), &secrets, bad_interval)
            .expect_err("interval < 60")
            .reason
            .as_deref(),
        Some("issueSyncIntervalInvalid")
    );

    let missing_src_err =
        sync_project_issue_source_in_data_dir(data_dir.path(), &secrets, project_id, 999_999)
            .expect_err("missing source");
    assert_eq!(
        missing_src_err.reason.as_deref(),
        Some("issueSourceNotFound")
    );

    let missing_proj_err =
        list_project_issue_sources_in_data_dir(data_dir.path(), &secrets, 999_999)
            .expect_err("missing project");
    assert_eq!(missing_proj_err.code, CommandErrorCode::ProjectNotFound);

    let missing_upd_err = update_multica_issue_source_in_data_dir(
        data_dir.path(),
        &secrets,
        UpdateMulticaIssueSourceInput {
            project_id,
            source_id: 999_999,
            base_url: None,
            pat: None,
            workspace_id: None,
            workspace_name: None,
            remote_project_id: None,
            remote_project_name: None,
            enabled: None,
            sync_scope: None,
            sync_filter_json: None,
            sync_interval_seconds: None,
            create_default: None,
            writeback_close_on_complete: None,
            writeback_close_on_pr_merge: None,
            writeback_comment: None,
            default_progress_mode: None,
            account_login: None,
        },
    )
    .expect_err("missing update source");
    assert_eq!(
        missing_upd_err.reason.as_deref(),
        Some("issueSourceNotFound")
    );

    let missing_clear_err =
        clear_multica_pat_in_data_dir(data_dir.path(), &secrets, project_id, 999_999)
            .expect_err("missing clear pat source");
    assert_eq!(
        missing_clear_err.reason.as_deref(),
        Some("issueSourceNotFound")
    );

    let (base_url, handle) = spawn_mock_server(vec![
        (
            200,
            r#"{"id":"u-1","name":"Alice","email":"a@x.dev"}"#.into(),
        ),
        (200, r#"[{"id":"ws-1","name":"Acme","slug":"acme"}]"#.into()),
        (
            200,
            r#"{"items":[{"id":"p-1","name":"Core","key":"MUL"}]}"#.into(),
        ),
        (
            200,
            r#"{"items":[],"next_cursor":"cur-done","has_next":false}"#.into(),
        ),
    ]);
    let conn_resp = test_multica_connection_with_secrets(
        data_dir.path(),
        &secrets,
        TestMulticaConnectionInput {
            project_id: Some(project_id),
            source_id: None,
            base_url: base_url.clone(),
            pat: Some("mul_live_secret".into()),
        },
    )
    .expect("test connection");
    assert_eq!(conn_resp.account_login.as_deref(), Some("a@x.dev"));
    assert_eq!(conn_resp.viewer_name.as_deref(), Some("Alice"));
    assert_eq!(conn_resp.workspaces.len(), 1);
    assert_eq!(conn_resp.workspaces[0].projects.len(), 1);
    assert!(!serde_json::to_string(&conn_resp)
        .unwrap()
        .contains("mul_live_secret"));

    let mut emitted = Vec::new();
    let created = create_multica_issue_source_with_emit(
        data_dir.path(),
        &secrets,
        base_create_input(project_id, base_url.clone()),
        |pid, reason| emitted.push((pid, reason.to_string())),
    )
    .expect("create");
    assert_eq!(
        emitted,
        vec![(project_id, "issue_source_settings".to_string())]
    );
    assert_eq!(
        create_multica_issue_source_in_data_dir(
            data_dir.path(),
            &secrets,
            base_create_input(project_id, base_url),
        )
        .expect_err("dup source")
        .reason
        .as_deref(),
        Some("issueSourceAlreadyExists")
    );

    let mut sync_events = Vec::new();
    let sync_out = sync_project_issue_source_with_emit(
        data_dir.path(),
        &secrets,
        project_id,
        created.id,
        |pid, _| sync_events.push(pid),
    )
    .expect("sync");
    assert_eq!(sync_events, vec![project_id]);
    assert_eq!(sync_out.outcome, "synced");
    assert_eq!(sync_out.sync_cursor.as_deref(), Some("cur-done"));
    assert!(sync_out.last_synced_at.is_some());

    let mut failed_sync_events = Vec::new();
    let _ = sync_project_issue_source_with_emit(
        data_dir.path(),
        &secrets,
        project_id,
        999_999,
        |pid, _| failed_sync_events.push(pid),
    )
    .expect_err("missing source must fail");
    assert!(failed_sync_events.is_empty());
    let _ = handle.join();
}

#[test]
fn test_multica_connection_reuses_stored_pat_and_writes_back_auth_status() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let project_id = create_project(data_dir.path(), &repos, "app");
    let secrets = InMemorySecretStore::new();
    let (base_url, handle) = spawn_mock_server(vec![
        (401, r#"{"error":"expired"}"#.into()),
        (
            200,
            r#"{"id":"u-1","name":"Alice","email":"a@x.dev"}"#.into(),
        ),
        (200, r#"[{"id":"ws-1","name":"Acme","slug":"acme"}]"#.into()),
        (
            200,
            r#"{"items":[{"id":"p-1","name":"Core","key":"MUL"}]}"#.into(),
        ),
        (200, r#"{"id":"u-1","name":"Alice"}"#.into()),
        (200, r#"[]"#.into()),
    ]);
    let mut input = base_create_input(project_id, base_url.clone());
    input.account_login = Some("stale-login".into());
    let created = create_multica_issue_source_in_data_dir(data_dir.path(), &secrets, input)
        .expect("create source");

    let expired_err = test_multica_connection_with_secrets(
        data_dir.path(),
        &secrets,
        TestMulticaConnectionInput {
            project_id: Some(project_id),
            source_id: Some(created.id),
            base_url: base_url.clone(),
            pat: None,
        },
    )
    .expect_err("401 should fail");
    assert_eq!(expired_err.reason.as_deref(), Some("credentialExpired"));
    let after_fail = list_project_issue_sources_in_data_dir(data_dir.path(), &secrets, project_id)
        .expect("list after fail");
    assert_eq!(after_fail[0].auth_status, "expired");

    let ok_resp = test_multica_connection_with_secrets(
        data_dir.path(),
        &secrets,
        TestMulticaConnectionInput {
            project_id: Some(project_id),
            source_id: Some(created.id),
            base_url: base_url.clone(),
            pat: Some("   ".into()),
        },
    )
    .expect("empty pat reuses stored secret");
    assert_eq!(ok_resp.account_login.as_deref(), Some("a@x.dev"));
    assert_eq!(ok_resp.viewer_name.as_deref(), Some("Alice"));
    let after_ok = list_project_issue_sources_in_data_dir(data_dir.path(), &secrets, project_id)
        .expect("list after ok");
    assert_eq!(after_ok[0].auth_status, "ready");
    assert_eq!(after_ok[0].account_login.as_deref(), Some("a@x.dev"));

    let no_email_resp = test_multica_connection_with_secrets(
        data_dir.path(),
        &secrets,
        TestMulticaConnectionInput {
            project_id: Some(project_id),
            source_id: Some(created.id),
            base_url,
            pat: None,
        },
    )
    .expect("fallback to viewer name when email absent");
    assert_eq!(no_email_resp.account_login.as_deref(), Some("Alice"));
    assert_eq!(no_email_resp.viewer_name.as_deref(), Some("Alice"));
    let _ = handle.join();
}
