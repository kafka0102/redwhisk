use rusqlite::params;

use super::child_issue_service::{create_child_issue_record, list_child_issues_for_parent};
use super::link_commands_tests::{seed_issue, seed_project_and_source, setup_db};
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::types::issue::CreateChildIssueInput;

#[test]
fn create_child_issue_validates_parent_and_stage_and_orders_list() {
    let conn = setup_db();
    let (project_id, _) = seed_project_and_source(&conn, false, false);

    let err_missing = create_child_issue_record(
        &conn,
        CreateChildIssueInput {
            project_id,
            parent_issue_id: 99999,
            title: "Orphan".into(),
            description: String::new(),
            stage: 0,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect_err("missing parent");
    assert_eq!(err_missing.reason.as_deref(), Some("issueNotFound"));

    let parent_id = seed_issue(&conn, project_id, "backlog", "Parent", "desc");
    let err_stage = create_child_issue_record(
        &conn,
        CreateChildIssueInput {
            project_id,
            parent_issue_id: parent_id,
            title: "Negative stage".into(),
            description: String::new(),
            stage: -1,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect_err("negative stage");
    assert_eq!(err_stage.reason.as_deref(), Some("childIssueStageInvalid"));

    let c1 = create_child_issue_record(
        &conn,
        CreateChildIssueInput {
            project_id,
            parent_issue_id: parent_id,
            title: "Stage 2".into(),
            description: String::new(),
            stage: 2,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect("create c1");
    let c0 = create_child_issue_record(
        &conn,
        CreateChildIssueInput {
            project_id,
            parent_issue_id: parent_id,
            title: "Stage 0".into(),
            description: String::new(),
            stage: 0,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect("create c0");

    assert_eq!(c1.parent_issue_id, Some(parent_id));
    assert_eq!(c1.stage, 2);
    let listed = list_child_issues_for_parent(&conn, project_id, parent_id).expect("list");
    let ids: Vec<i64> = listed.iter().map(|i| i.id).collect();
    assert_eq!(ids, vec![c0.id, c1.id]);

    assert!(IssueOutboxRepository::new(&conn)
        .list_for_issue(c0.id)
        .expect("outbox")
        .is_empty());
}

#[test]
fn create_child_issue_enqueues_outbox_only_when_parent_link_supports_parent_child() {
    let conn = setup_db();
    let (project_id, _) = seed_project_and_source(&conn, false, false);

    let github_parent = seed_issue(&conn, project_id, "running", "GH Parent", "");
    conn.execute(
        "INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number, external_key, external_url, role, capabilities_snapshot, sync_status, created_at, updated_at)
         VALUES (?1, ?2, 'github', 'github.com', 'acme/redwhisk', 'GH_10', 10, '#10', 'https://github.com/acme/redwhisk/issues/10', 'origin', '{\"supportsParentChild\":false}', 'synced', 1, 1)",
        params![github_parent, project_id],
    )
    .expect("gh link");
    let gh_child = create_child_issue_record(
        &conn,
        CreateChildIssueInput {
            project_id,
            parent_issue_id: github_parent,
            title: "GH Child".into(),
            description: String::new(),
            stage: 0,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect("gh child");
    assert!(IssueOutboxRepository::new(&conn)
        .list_for_issue(gh_child.id)
        .expect("gh outbox")
        .is_empty());

    let multica_parent = seed_issue(&conn, project_id, "running", "Multica Parent", "");
    conn.execute(
        "INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number, external_key, external_url, role, capabilities_snapshot, sync_status, created_at, updated_at)
         VALUES (?1, ?2, 'multica', 'multica.example.com', 'ws-1/proj-1', 'uuid-parent-1', NULL, 'MUL-1', 'https://multica.example.com/issues/uuid-parent-1', 'origin', '{\"supportsParentChild\":true}', 'synced', 1, 1)",
        params![multica_parent, project_id],
    )
    .expect("multica link");
    let multica_child = create_child_issue_record(
        &conn,
        CreateChildIssueInput {
            project_id,
            parent_issue_id: multica_parent,
            title: "Multica Child".into(),
            description: "body".into(),
            stage: 1,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect("multica child");
    let outbox_items = IssueOutboxRepository::new(&conn)
        .list_for_issue(multica_child.id)
        .expect("multica outbox");
    let ops: Vec<&str> = outbox_items.iter().map(|i| i.op.as_str()).collect();
    assert_eq!(ops, vec!["create_issue", "set_parent"]);
    assert!(outbox_items[0].payload_json.contains("uuid-parent-1"));
    assert!(outbox_items[0].payload_json.contains("\"stage\":1"));
    assert!(outbox_items[1].payload_json.contains("uuid-parent-1"));
}

#[test]
fn create_and_list_child_issues_in_data_dir_roundtrip_and_reject_deleted_parent() {
    let temp = tempfile::tempdir().expect("tempdir");
    let data_dir = temp.path();
    let db = crate::db::connection::DatabaseConfig::new(data_dir)
        .open()
        .expect("open db");
    crate::db::migrations::MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    let (project_id, _) = seed_project_and_source(&db.connection, false, false);
    let parent_id = seed_issue(&db.connection, project_id, "backlog", "Dir Parent", "");

    let created = super::child_issue_service::create_child_issue_in_data_dir(
        data_dir,
        CreateChildIssueInput {
            project_id,
            parent_issue_id: parent_id,
            title: "Dir Child".into(),
            description: "details".into(),
            stage: 1,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect("create in data_dir");
    assert_eq!(created.parent_issue_id, Some(parent_id));
    assert_eq!(created.stage, 1);

    let listed = super::child_issue_service::list_child_issues_in_data_dir(
        data_dir,
        crate::types::issue::ListChildIssuesInput {
            project_id,
            parent_issue_id: parent_id,
        },
    )
    .expect("list in data_dir");
    assert_eq!(listed.issues.len(), 1);
    assert_eq!(listed.issues[0].id, created.id);

    db.connection
        .execute(
            "UPDATE issues SET del = 1 WHERE id = ?1",
            params![parent_id],
        )
        .expect("soft delete parent");
    let err_deleted = super::child_issue_service::create_child_issue_in_data_dir(
        data_dir,
        CreateChildIssueInput {
            project_id,
            parent_issue_id: parent_id,
            title: "After Delete".into(),
            description: String::new(),
            stage: 0,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect_err("deleted parent must fail");
    assert_eq!(err_deleted.reason.as_deref(), Some("issueNotFound"));
}

#[test]
fn create_child_issue_rejects_cross_project_parent_and_persists_attachments() {
    let temp = tempfile::tempdir().expect("tempdir");
    let data_dir = temp.path();
    let db = crate::db::connection::DatabaseConfig::new(data_dir)
        .open()
        .expect("open db");
    crate::db::migrations::MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    let (project_a, _) = seed_project_and_source(&db.connection, false, false);
    db.connection
        .execute(
            "INSERT INTO projects (name, repo_path, created_at, last_opened_at) VALUES ('Project B', '/tmp/project-b', 1, 1)",
            [],
        )
        .expect("insert project b");
    let project_b = db.connection.last_insert_rowid();
    let parent_in_a = seed_issue(&db.connection, project_a, "backlog", "Parent A", "");

    let err_cross = super::child_issue_service::create_child_issue_in_data_dir(
        data_dir,
        CreateChildIssueInput {
            project_id: project_b,
            parent_issue_id: parent_in_a,
            title: "Cross Project".into(),
            description: String::new(),
            stage: 0,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect_err("cross-project parent must fail");
    assert_eq!(err_cross.reason.as_deref(), Some("issueNotInProject"));

    let src_file = temp.path().join("child-spec.txt");
    std::fs::write(&src_file, b"child attachment bytes").expect("write source file");

    let err_missing_token = super::child_issue_service::create_child_issue_in_data_dir(
        data_dir,
        CreateChildIssueInput {
            project_id: project_a,
            parent_issue_id: parent_in_a,
            title: "Missing Token".into(),
            description: "No token in description".into(),
            stage: 0,
            attachments: vec![crate::types::issue::IssueAttachmentInput {
                attachment_id: None,
                temp_token: Some("T_MISSING".into()),
                source_path: Some(src_file.to_string_lossy().into_owned()),
                display_name: "child-spec.txt".into(),
                mime_type: Some("text/plain".into()),
            }],
            label_ids: vec![],
            status: None,
        },
    )
    .expect_err("missing attachment token in description must fail");
    assert_eq!(
        err_missing_token.reason.as_deref(),
        Some("descriptionMissingAttachmentMarker")
    );
    assert!(
        list_child_issues_for_parent(&db.connection, project_a, parent_in_a)
            .expect("list after rollback")
            .is_empty()
    );

    let with_att = super::child_issue_service::create_child_issue_in_data_dir(
        data_dir,
        CreateChildIssueInput {
            project_id: project_a,
            parent_issue_id: parent_in_a,
            title: "With Attachment".into(),
            description: "See {{issue-attachment-temp:T1}}".into(),
            stage: 0,
            attachments: vec![crate::types::issue::IssueAttachmentInput {
                attachment_id: None,
                temp_token: Some("T1".into()),
                source_path: Some(src_file.to_string_lossy().into_owned()),
                display_name: "child-spec.txt".into(),
                mime_type: Some("text/plain".into()),
            }],
            label_ids: vec![],
            status: None,
        },
    )
    .expect("create child with attachment");
    assert_eq!(with_att.attachments.len(), 1);
    let att_id = with_att.attachments[0].id;
    assert_eq!(
        with_att.description,
        format!("See {{{{issue-attachment:{att_id}}}}}")
    );
    assert_eq!(
        std::fs::read(&with_att.attachments[0].absolute_path).expect("read persisted file"),
        b"child attachment bytes"
    );
}
