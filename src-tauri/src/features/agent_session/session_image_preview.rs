//! 受控会话图片预览读取：仅放行当前工作区与当前会话附件目录内的图片文件（上限 20 MiB）。

use std::fs;
use std::path::{Component, Path, PathBuf};

use base64::Engine;

use super::workspace::{workspace_persistence_error, SessionWorkspaceService};
use crate::db::issue_repository::IssueRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::session_workspace::{ReadSessionImagePreviewInput, SessionImagePreviewResponse};

pub(crate) use super::session_image_dimensions::probe_image_dimensions;

const MAX_SESSION_IMAGE_PREVIEW_BYTES: u64 = 20 * 1024 * 1024;
const AGENT_ATTACHMENTS_DIR_NAME: &str = "agent-attachments";
const ISSUES_DIR_NAME: &str = "issues";
const ISSUE_ATTACHMENTS_DIR_NAME: &str = "attachments";

impl<'connection> SessionWorkspaceService<'connection> {
    pub fn read_session_image_preview(
        &self,
        data_dir: &Path,
        input: ReadSessionImagePreviewInput,
    ) -> Result<SessionImagePreviewResponse, CommandError> {
        let session = self
            .agent_session_repository
            .find_by_id(input.session_id)
            .map_err(workspace_persistence_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::IssueNotFound, "Agent session not found.")
                    .with_reason("sessionNotFound")
                    .with_detail(
                        ErrorDetail::new("AgentSession").with_value("sessionId", input.session_id),
                    )
            })?;

        if session.project_id != input.project_id {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Agent session does not belong to the current project.",
            )
            .with_reason("sessionNotInProject")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", input.session_id))
            .with_detail(ErrorDetail::new("Project").with_value("projectId", input.project_id)));
        }

        let workspace_root =
            self.resolve_workspace_root(input.project_id, Some(input.session_id), None)?;
        let attachment_dir = data_dir
            .join(AGENT_ATTACHMENTS_DIR_NAME)
            .join(input.session_id.to_string());
        let issue_attachment_dir = match session.issue_id {
            Some(issue_id) => IssueRepository::new(self.project_repository.connection())
                .find_by_id(issue_id)
                .map_err(workspace_persistence_error)?
                .filter(|issue| issue.project_id == session.project_id)
                .map(|issue| {
                    data_dir
                        .join(ISSUES_DIR_NAME)
                        .join(issue.number.to_string())
                        .join(ISSUE_ATTACHMENTS_DIR_NAME)
                }),
            None => None,
        };

        read_session_image_preview_in_roots(
            &workspace_root,
            &attachment_dir,
            issue_attachment_dir.as_deref(),
            &input.path,
        )
    }
}

pub(crate) fn read_session_image_preview_in_roots(
    workspace_root: &Path,
    attachment_dir: &Path,
    issue_attachment_dir: Option<&Path>,
    raw_path: &str,
) -> Result<SessionImagePreviewResponse, CommandError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || raw_path.contains('\0') {
        return Err(unsupported_type_error(raw_path));
    }

    if contains_parent_traversal(trimmed) {
        return Err(path_denied_error(raw_path));
    }

    let canonical_workspace_root = workspace_root
        .canonicalize()
        .map_err(|_| path_denied_error(raw_path))?;
    let normalized_attachment_dir = normalize_allowing_missing(attachment_dir);
    let normalized_issue_attachment_dir = issue_attachment_dir.and_then(normalize_allowing_missing);

    let candidate_path = if Path::new(trimmed).is_absolute() {
        PathBuf::from(trimmed)
    } else {
        canonical_workspace_root.join(trimmed)
    };

    let canonical_target = resolve_within_roots(
        &candidate_path,
        &canonical_workspace_root,
        normalized_attachment_dir.as_deref(),
        normalized_issue_attachment_dir.as_deref(),
        raw_path,
    )?;

    if let Ok(metadata) = fs::metadata(&canonical_target) {
        if metadata.is_dir() {
            return Err(not_found_error(raw_path));
        }
    }

    let (extension, mime_type) = image_mime_from_path(&canonical_target, raw_path)?;

    let metadata = fs::metadata(&canonical_target).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            not_found_error(raw_path)
        } else {
            path_denied_error(raw_path)
        }
    })?;
    if !metadata.is_file() {
        return Err(not_found_error(raw_path));
    }
    let size_bytes = metadata.len();
    if size_bytes > MAX_SESSION_IMAGE_PREVIEW_BYTES {
        return Err(too_large_error(raw_path, size_bytes));
    }

    let bytes = fs::read(&canonical_target).map_err(|_| not_found_error(raw_path))?;
    let (width, height) = probe_image_dimensions(&extension, &bytes);
    let display_name = canonical_target
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| trimmed.to_string());

    Ok(SessionImagePreviewResponse {
        resolved_path: canonical_target.to_string_lossy().to_string(),
        display_name,
        mime_type: mime_type.to_string(),
        bytes_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        size_bytes: bytes.len() as u64,
        width,
        height,
    })
}

fn contains_parent_traversal(raw_path: &str) -> bool {
    if Path::new(raw_path)
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return true;
    }
    raw_path.split(['/', '\\']).any(|segment| segment == "..")
}

fn resolve_within_roots(
    candidate_path: &Path,
    workspace_root: &Path,
    attachment_dir: Option<&Path>,
    issue_attachment_dir: Option<&Path>,
    raw_path: &str,
) -> Result<PathBuf, CommandError> {
    if let Ok(symlink_meta) = fs::symlink_metadata(candidate_path) {
        if symlink_meta.file_type().is_symlink() {
            let resolved = candidate_path
                .canonicalize()
                .map_err(|_| path_denied_error(raw_path))?;
            return ensure_in_allowed_roots(
                resolved,
                workspace_root,
                attachment_dir,
                issue_attachment_dir,
                raw_path,
            );
        }
    }

    if let Ok(canonical) = candidate_path.canonicalize() {
        return ensure_in_allowed_roots(
            canonical,
            workspace_root,
            attachment_dir,
            issue_attachment_dir,
            raw_path,
        );
    }

    let normalized =
        normalize_allowing_missing(candidate_path).ok_or_else(|| path_denied_error(raw_path))?;
    ensure_in_allowed_roots(
        normalized,
        workspace_root,
        attachment_dir,
        issue_attachment_dir,
        raw_path,
    )
}

fn ensure_in_allowed_roots(
    resolved: PathBuf,
    workspace_root: &Path,
    attachment_dir: Option<&Path>,
    issue_attachment_dir: Option<&Path>,
    raw_path: &str,
) -> Result<PathBuf, CommandError> {
    let in_workspace = resolved.starts_with(workspace_root);
    let in_attachments = attachment_dir.is_some_and(|dir| resolved.starts_with(dir));
    let in_issue_attachments = issue_attachment_dir.is_some_and(|dir| resolved.starts_with(dir));
    if in_workspace || in_attachments || in_issue_attachments {
        Ok(resolved)
    } else {
        Err(path_denied_error(raw_path))
    }
}

fn normalize_allowing_missing(path: &Path) -> Option<PathBuf> {
    if let Ok(canonical) = path.canonicalize() {
        return Some(canonical);
    }
    let mut current = path.to_path_buf();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    loop {
        if let Ok(canonical_ancestor) = current.canonicalize() {
            let mut result = canonical_ancestor;
            for component in tail.into_iter().rev() {
                result.push(component);
            }
            return Some(result);
        }
        let name = current.file_name()?.to_os_string();
        tail.push(name);
        if !current.pop() {
            return None;
        }
    }
}

fn image_mime_from_path(
    path: &Path,
    raw_path: &str,
) -> Result<(String, &'static str), CommandError> {
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .ok_or_else(|| unsupported_type_error(raw_path))?;
    let mime = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        _ => return Err(unsupported_type_error(raw_path)),
    };
    Ok((extension, mime))
}

fn path_denied_error(raw_path: &str) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionValidationFailed,
        "Image preview path is outside allowed session roots.",
    )
    .with_reason("imagePreviewPathDenied")
    .with_detail(ErrorDetail::new("WorkspacePath").with_value("filePath", raw_path.to_string()))
}

fn unsupported_type_error(raw_path: &str) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionValidationFailed,
        "Unsupported image preview file type.",
    )
    .with_reason("imagePreviewUnsupportedType")
    .with_detail(ErrorDetail::new("WorkspacePath").with_value("filePath", raw_path.to_string()))
}

fn not_found_error(raw_path: &str) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionValidationFailed,
        "Image preview file not found.",
    )
    .with_reason("imagePreviewNotFound")
    .with_detail(ErrorDetail::new("WorkspacePath").with_value("filePath", raw_path.to_string()))
}

fn too_large_error(raw_path: &str, size_bytes: u64) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionValidationFailed,
        "Image preview file exceeds size limit.",
    )
    .with_reason("imagePreviewTooLarge")
    .with_detail(ErrorDetail::new("WorkspacePath").with_value("filePath", raw_path.to_string()))
    .with_detail(ErrorDetail::new("FileSize").with_value("sizeBytes", size_bytes))
}

#[cfg(test)]
#[path = "session_image_preview_tests.rs"]
mod extra_tests;

#[cfg(test)]
mod tests {
    use std::fs;

    use super::extra_tests::{sample_png, setup_service_db};
    use super::MAX_SESSION_IMAGE_PREVIEW_BYTES;
    use crate::db::agent_session_repository::AgentSessionRepository;
    use crate::db::project_repository::ProjectRepository;
    use crate::features::agent_session::workspace::SessionWorkspaceService;
    use crate::types::session_workspace::ReadSessionImagePreviewInput;

    #[test]
    fn read_session_image_preview_rejects_traversal_symlink_cross_session_type_size_and_missing() {
        let dir = tempfile::tempdir().expect("tempdir");
        let data_dir = dir.path().join("data");
        let workspace_root = dir.path().join("workspace");
        let other_attach_dir = data_dir.join("agent-attachments").join("99");
        let outside_dir = dir.path().join("outside");
        fs::create_dir_all(workspace_root.join("subdir")).expect("create subdir");
        fs::create_dir_all(&other_attach_dir).expect("create other attach");
        fs::create_dir_all(&outside_dir).expect("create outside");

        let outside_img = outside_dir.join("secret.png");
        fs::write(&outside_img, sample_png(4, 4)).expect("write outside img");
        let other_attach_img = other_attach_dir.join("other.png");
        fs::write(&other_attach_img, sample_png(4, 4)).expect("write other attach");
        fs::write(workspace_root.join("notes.txt"), b"plain text").expect("write txt");

        let huge_img = workspace_root.join("huge.png");
        let huge_file = fs::File::create(&huge_img).expect("create sparse png");
        huge_file
            .set_len(MAX_SESSION_IMAGE_PREVIEW_BYTES + 1)
            .expect("set sparse length");

        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside_img, workspace_root.join("escape.png"))
            .expect("create escaping symlink");

        let conn = setup_service_db(&workspace_root);
        let service = SessionWorkspaceService::new(
            ProjectRepository::new(&conn),
            AgentSessionRepository::new(&conn),
        );

        let traversal_err = service
            .read_session_image_preview(
                &data_dir,
                ReadSessionImagePreviewInput {
                    project_id: 1,
                    session_id: 10,
                    path: "../outside/secret.png".to_string(),
                },
            )
            .expect_err("reject path traversal");
        assert_eq!(
            traversal_err.reason.as_deref(),
            Some("imagePreviewPathDenied")
        );

        #[cfg(unix)]
        {
            let symlink_err = service
                .read_session_image_preview(
                    &data_dir,
                    ReadSessionImagePreviewInput {
                        project_id: 1,
                        session_id: 10,
                        path: "escape.png".to_string(),
                    },
                )
                .expect_err("reject escaping symlink");
            assert_eq!(
                symlink_err.reason.as_deref(),
                Some("imagePreviewPathDenied")
            );
        }

        let cross_session_err = service
            .read_session_image_preview(
                &data_dir,
                ReadSessionImagePreviewInput {
                    project_id: 1,
                    session_id: 10,
                    path: other_attach_img.to_string_lossy().to_string(),
                },
            )
            .expect_err("reject cross-session attachment");
        assert_eq!(
            cross_session_err.reason.as_deref(),
            Some("imagePreviewPathDenied")
        );

        for invalid_path in ["notes.txt", "", "bad\0name.png"] {
            let type_err = service
                .read_session_image_preview(
                    &data_dir,
                    ReadSessionImagePreviewInput {
                        project_id: 1,
                        session_id: 10,
                        path: invalid_path.to_string(),
                    },
                )
                .expect_err("reject unsupported type");
            assert_eq!(
                type_err.reason.as_deref(),
                Some("imagePreviewUnsupportedType"),
                "{invalid_path}"
            );
        }

        let too_large_err = service
            .read_session_image_preview(
                &data_dir,
                ReadSessionImagePreviewInput {
                    project_id: 1,
                    session_id: 10,
                    path: "huge.png".to_string(),
                },
            )
            .expect_err("reject oversized image");
        assert_eq!(
            too_large_err.reason.as_deref(),
            Some("imagePreviewTooLarge")
        );

        for missing_or_dir in ["missing.png", "subdir"] {
            let not_found_err = service
                .read_session_image_preview(
                    &data_dir,
                    ReadSessionImagePreviewInput {
                        project_id: 1,
                        session_id: 10,
                        path: missing_or_dir.to_string(),
                    },
                )
                .expect_err("reject missing or directory");
            assert_eq!(
                not_found_err.reason.as_deref(),
                Some("imagePreviewNotFound"),
                "{missing_or_dir}"
            );
        }

        let wrong_project_err = service
            .read_session_image_preview(
                &data_dir,
                ReadSessionImagePreviewInput {
                    project_id: 2,
                    session_id: 10,
                    path: "sample.png".to_string(),
                },
            )
            .expect_err("reject session from another project");
        assert_eq!(
            wrong_project_err.reason.as_deref(),
            Some("sessionNotInProject")
        );
    }

    #[test]
    fn read_session_image_preview_allows_linked_issue_attachments_and_denies_invalid_scopes() {
        super::extra_tests::assert_linked_issue_attachment_preview_scopes();
    }
}
