use std::fs;
use std::path::Path;

use base64::Engine;
use rusqlite::{params, Connection};

use super::{probe_image_dimensions, read_session_image_preview_in_roots};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::workspace::SessionWorkspaceService;
use crate::types::session_workspace::ReadSessionImagePreviewInput;

pub(super) fn sample_png(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = vec![
        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H', b'D',
        b'R',
    ];
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes.extend_from_slice(&[0x08, 0x06, 0x00, 0x00, 0x00]);
    bytes
}

pub(super) fn setup_service_db(workspace_root: &Path) -> Connection {
    let connection = Connection::open_in_memory().expect("open in-memory db");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'p1', ?1, 0, 0), (2, 'p2', '/tmp/other-project-repo', 0, 0)",
            params![workspace_root.to_string_lossy()],
        )
        .expect("insert projects");
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, log_path,
               last_active_at, started_at, workspace_path, target_branch, del
             ) VALUES (
               10, 1, 1, 100, 'running', 'none',
               ?1, 'codex', '', '/tmp/s10.log',
               1000, 1000, ?1, 'main', 0
             )",
            params![workspace_root.to_string_lossy()],
        )
        .expect("insert session");
    connection
}

#[test]
fn reads_workspace_png_with_dimensions_and_rejects_traversal() {
    let dir = tempfile::tempdir().expect("create tempdir");
    let workspace_root = dir.path().join("workspace");
    let attachment_dir = dir.path().join("attachments");
    fs::create_dir_all(&workspace_root).expect("create workspace");
    fs::create_dir_all(&attachment_dir).expect("create attachments");

    let png_bytes = sample_png(2, 3);
    assert_eq!(
        probe_image_dimensions("png", &png_bytes),
        (Some(2), Some(3))
    );
    fs::write(workspace_root.join("sample.png"), &png_bytes).expect("write png");

    let response =
        read_session_image_preview_in_roots(&workspace_root, &attachment_dir, "sample.png")
            .expect("read workspace png");
    assert_eq!(response.width, Some(2));
    assert_eq!(response.height, Some(3));
    assert_eq!(response.mime_type, "image/png");
    assert_eq!(response.display_name, "sample.png");
    assert_eq!(response.size_bytes, png_bytes.len() as u64);
    assert_eq!(
        response.bytes_base64,
        base64::engine::general_purpose::STANDARD.encode(&png_bytes)
    );

    let err =
        read_session_image_preview_in_roots(&workspace_root, &attachment_dir, "../outside.png")
            .expect_err("reject traversal");
    assert_eq!(err.reason.as_deref(), Some("imagePreviewPathDenied"));
}

#[test]
fn read_session_image_preview_reads_workspace_absolute_and_current_attachments() {
    let dir = tempfile::tempdir().expect("tempdir");
    let data_dir = dir.path().join("data");
    let workspace_root = dir.path().join("workspace");
    let current_attach_dir = data_dir.join("agent-attachments").join("10");
    fs::create_dir_all(workspace_root.join("assets")).expect("create assets");
    fs::create_dir_all(&current_attach_dir).expect("create attachment dir");

    let png = sample_png(12, 8);
    let rel_file = workspace_root.join("assets/diagram.PNG");
    fs::write(&rel_file, &png).expect("write workspace image");

    let attach_file = current_attach_dir.join("shot.gif");
    let gif = b"GIF89a\x10\x00\x20\x00\x00";
    fs::write(&attach_file, gif).expect("write attachment");

    let conn = setup_service_db(&workspace_root);
    let service = SessionWorkspaceService::new(
        ProjectRepository::new(&conn),
        AgentSessionRepository::new(&conn),
    );

    let rel_resp = service
        .read_session_image_preview(
            &data_dir,
            ReadSessionImagePreviewInput {
                project_id: 1,
                session_id: 10,
                path: "assets/diagram.PNG".to_string(),
            },
        )
        .expect("read relative workspace image");
    assert_eq!(rel_resp.mime_type, "image/png");
    assert_eq!((rel_resp.width, rel_resp.height), (Some(12), Some(8)));

    let abs_resp = service
        .read_session_image_preview(
            &data_dir,
            ReadSessionImagePreviewInput {
                project_id: 1,
                session_id: 10,
                path: rel_file.to_string_lossy().to_string(),
            },
        )
        .expect("read absolute workspace image");
    assert_eq!(abs_resp.display_name, "diagram.PNG");

    let attach_resp = service
        .read_session_image_preview(
            &data_dir,
            ReadSessionImagePreviewInput {
                project_id: 1,
                session_id: 10,
                path: attach_file.to_string_lossy().to_string(),
            },
        )
        .expect("read current session attachment");
    assert_eq!(attach_resp.mime_type, "image/gif");
    assert_eq!(
        (attach_resp.width, attach_resp.height),
        (Some(16), Some(32))
    );

    let cases = [
        ("a.jpg", "image/jpeg"),
        ("a.jpeg", "image/jpeg"),
        ("a.webp", "image/webp"),
        ("a.bmp", "image/bmp"),
        ("a.ico", "image/x-icon"),
        ("a.avif", "image/avif"),
        ("a.svg", "image/svg+xml"),
    ];
    for (name, expected_mime) in cases {
        fs::write(
            workspace_root.join(name),
            b"<svg width=\"4\" height=\"5\"></svg>",
        )
        .expect("write ext image");
        let res = service
            .read_session_image_preview(
                &data_dir,
                ReadSessionImagePreviewInput {
                    project_id: 1,
                    session_id: 10,
                    path: name.to_string(),
                },
            )
            .expect("read supported extension");
        assert_eq!(res.mime_type, expected_mime, "{name}");
    }
}
