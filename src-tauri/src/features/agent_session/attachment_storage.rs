use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::features::issue::{
    analyze_attachment, cleanup_consumed_attachment_drafts, sanitize_attachment_file_name,
};
use crate::types::agent_session::{SaveAgentAttachmentResult, StandaloneInitialAttachmentInput};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

use super::log_path::remove_session_attachments_dir;
use super::service::agent_session_database_error;

const AGENT_ATTACHMENTS_DIR: &str = "agent-attachments";

fn candidate_attachment_name(sanitized: &str, index: usize) -> String {
    if index <= 1 {
        return sanitized.to_string();
    }
    let path = Path::new(sanitized);
    match (
        path.file_stem().and_then(|value| value.to_str()),
        path.extension()
            .and_then(|value| value.to_str())
            .filter(|ext| !ext.is_empty()),
    ) {
        (Some(stem), Some(ext)) => format!("{stem}-{index}.{ext}"),
        _ => format!("{sanitized}-{index}"),
    }
}

fn resolve_unique_attachment_destination(dir: &Path, sanitized: &str) -> (PathBuf, String) {
    let mut index = 1usize;
    loop {
        let file_name = candidate_attachment_name(sanitized, index);
        let candidate = dir.join(&file_name);
        if !candidate.exists() {
            return (candidate, file_name);
        }
        index += 1;
    }
}

fn copy_session_attachment_file(
    data_dir: &Path,
    session_id: i64,
    source_path: &str,
    display_name: &str,
) -> Result<SaveAgentAttachmentResult, CommandError> {
    let sanitized = sanitize_attachment_file_name(display_name);
    let analysis = analyze_attachment(display_name, None);
    let attachment_dir = data_dir
        .join(AGENT_ATTACHMENTS_DIR)
        .join(session_id.to_string());
    fs::create_dir_all(&attachment_dir).map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to create attachment directory.",
        )
        .with_reason("attachmentDirCreateFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    let (dest, unique_name) = resolve_unique_attachment_destination(&attachment_dir, &sanitized);
    fs::copy(source_path, &dest).map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to copy attachment.",
        )
        .with_reason("attachmentCopyFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        .with_detail(ErrorDetail::new("Source").with_value("path", source_path.to_string()))
    })?;

    Ok(SaveAgentAttachmentResult {
        path: dest.to_string_lossy().to_string(),
        display_name: unique_name,
        kind: analysis.kind.into(),
    })
}

/// 将源附件落盘至 `data_dir/agent-attachments/{session_id}/`，并在重名时自动追加 `-2`、`-3` 后缀；成功后清理对应草稿源。
pub(crate) fn save_session_attachment_file(
    data_dir: &Path,
    session_id: i64,
    source_path: &str,
    display_name: &str,
) -> Result<SaveAgentAttachmentResult, CommandError> {
    let result = copy_session_attachment_file(data_dir, session_id, source_path, display_name)?;
    cleanup_consumed_attachment_drafts(data_dir, &[PathBuf::from(source_path)]);
    Ok(result)
}

/// 批量落盘独立 TUI 会话初始附件；任一失败即清理该会话附件目录并保留全部草稿源，全部成功后返回已落盘结果与源路径由提交点统一清理。
pub(crate) fn save_tui_initial_attachments(
    data_dir: &Path,
    session_id: i64,
    attachments: &[StandaloneInitialAttachmentInput],
) -> Result<(Vec<SaveAgentAttachmentResult>, Vec<PathBuf>), CommandError> {
    let mut saved = Vec::with_capacity(attachments.len());
    let mut source_paths = Vec::with_capacity(attachments.len());
    for attachment in attachments {
        match copy_session_attachment_file(
            data_dir,
            session_id,
            &attachment.source_path,
            &attachment.display_name,
        ) {
            Ok(item) => {
                saved.push(item);
                source_paths.push(PathBuf::from(&attachment.source_path));
            }
            Err(error) => {
                remove_session_attachments_dir(data_dir, session_id);
                return Err(error);
            }
        }
    }
    Ok((saved, source_paths))
}

/// 将已保存附件按 `[Attachment] {display_name}: {path}` 追加到 TUI 首条提示词末尾；提示词为空或全空白时不加前导换行。
pub(crate) fn append_tui_initial_attachments_to_prompt(
    prompt: &str,
    saved: &[SaveAgentAttachmentResult],
) -> String {
    if saved.is_empty() {
        return prompt.to_string();
    }
    let mut combined = if prompt.trim().is_empty() {
        String::new()
    } else {
        String::from(prompt)
    };
    for item in saved {
        if !combined.is_empty() {
            combined.push('\n');
        }
        combined.push_str(&format!(
            "[Attachment] {}: {}",
            item.display_name, item.path
        ));
    }
    combined
}

/// 当初始附件非空时（含 `initial_prompt` 为 `None` 或全空白）落盘附件、拼接最终 prompt 并同步 `prompt_snapshot`，延后返回已消费草稿源路径供提交点清理。
pub(crate) fn prepare_tui_prompt_with_attachments(
    data_dir: &Path,
    connection: &Connection,
    session_id: i64,
    initial_prompt: Option<&str>,
    initial_attachments: Option<&[StandaloneInitialAttachmentInput]>,
) -> Result<(Option<String>, Vec<PathBuf>), CommandError> {
    let prompt = initial_prompt.unwrap_or("");
    let Some(attachments) = initial_attachments.filter(|items| !items.is_empty()) else {
        return Ok((initial_prompt.map(str::to_string), Vec::new()));
    };
    let (saved, source_paths) = save_tui_initial_attachments(data_dir, session_id, attachments)?;
    let effective_prompt = append_tui_initial_attachments_to_prompt(prompt, &saved);
    if let Err(error) = AgentSessionStandaloneRepository::new(connection)
        .update_prompt_snapshot(session_id, &effective_prompt)
        .map_err(agent_session_database_error)
    {
        remove_session_attachments_dir(data_dir, session_id);
        return Err(error);
    }
    Ok((Some(effective_prompt), source_paths))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use tempfile::tempdir;

    use super::{
        append_tui_initial_attachments_to_prompt, save_session_attachment_file,
        save_tui_initial_attachments,
    };
    use crate::types::agent_session::{
        AgentAttachmentKind, SaveAgentAttachmentResult, StandaloneInitialAttachmentInput,
        StartStandaloneAgentSessionInput,
    };

    #[test]
    fn save_session_attachment_file_writes_and_deduplicates_collisions() {
        let temp = tempdir().expect("tempdir");
        let data_dir = temp.path().join("data");
        let source_dir = temp.path().join("src");
        fs::create_dir_all(&source_dir).expect("create source dir");

        let img1 = source_dir.join("first.png");
        let img2 = source_dir.join("second.png");
        let img3 = source_dir.join("third.png");
        fs::write(&img1, b"png-1").expect("write img1");
        fs::write(&img2, b"png-2").expect("write img2");
        fs::write(&img3, b"png-3").expect("write img3");

        let r1 = save_session_attachment_file(&data_dir, 7, &img1.to_string_lossy(), "a.png")
            .expect("save first a.png");
        let r2 = save_session_attachment_file(&data_dir, 7, &img2.to_string_lossy(), "a.png")
            .expect("save second a.png");
        let r3 = save_session_attachment_file(&data_dir, 7, &img3.to_string_lossy(), "a.png")
            .expect("save third a.png");

        assert_eq!(r1.display_name, "a.png");
        assert_eq!(r1.kind, AgentAttachmentKind::Image);
        assert!(
            r1.path.ends_with("agent-attachments/7/a.png"),
            "{}",
            r1.path
        );
        assert_eq!(fs::read(&r1.path).expect("read r1"), b"png-1");

        assert_eq!(r2.display_name, "a-2.png");
        assert!(
            r2.path.ends_with("agent-attachments/7/a-2.png"),
            "{}",
            r2.path
        );
        assert_eq!(fs::read(&r2.path).expect("read r2"), b"png-2");

        assert_eq!(r3.display_name, "a-3.png");
        assert!(
            r3.path.ends_with("agent-attachments/7/a-3.png"),
            "{}",
            r3.path
        );
        assert_eq!(fs::read(&r3.path).expect("read r3"), b"png-3");

        let readme1 = source_dir.join("r1");
        let readme2 = source_dir.join("r2");
        fs::write(&readme1, b"doc-1").expect("write readme1");
        fs::write(&readme2, b"doc-2").expect("write readme2");

        let d1 = save_session_attachment_file(&data_dir, 7, &readme1.to_string_lossy(), "README")
            .expect("save first README");
        let d2 = save_session_attachment_file(&data_dir, 7, &readme2.to_string_lossy(), "README")
            .expect("save second README");

        assert_eq!(d1.display_name, "README");
        assert_eq!(d1.kind, AgentAttachmentKind::Generic);
        assert!(
            d1.path.ends_with("agent-attachments/7/README"),
            "{}",
            d1.path
        );
        assert_eq!(d2.display_name, "README-2");
        assert!(
            d2.path.ends_with("agent-attachments/7/README-2"),
            "{}",
            d2.path
        );
        assert_eq!(fs::read(&d2.path).expect("read d2"), b"doc-2");
    }

    #[test]
    fn save_session_attachment_file_reports_copy_failed_for_missing_source() {
        let temp = tempdir().expect("tempdir");
        let data_dir = temp.path().join("data");
        let missing = temp.path().join("does-not-exist.txt");

        let err = save_session_attachment_file(
            &data_dir,
            9,
            &missing.to_string_lossy(),
            "does-not-exist.txt",
        )
        .expect_err("missing source must fail");
        assert_eq!(err.reason.as_deref(), Some("attachmentCopyFailed"));
    }

    #[test]
    fn save_session_attachment_file_reports_dir_create_failed_when_data_dir_is_file() {
        let temp = tempdir().expect("tempdir");
        let file_as_dir = temp.path().join("not-a-dir");
        fs::write(&file_as_dir, b"file").expect("write file");
        let src = temp.path().join("src.txt");
        fs::write(&src, b"hello").expect("write src");

        let err = save_session_attachment_file(&file_as_dir, 9, &src.to_string_lossy(), "src.txt")
            .expect_err("file as data_dir must fail");
        assert_eq!(err.reason.as_deref(), Some("attachmentDirCreateFailed"));
    }

    #[test]
    fn save_tui_initial_attachments_cleans_dir_when_later_file_fails() {
        let temp = tempdir().expect("tempdir");
        let data_dir = temp.path().join("data");
        let ok_src = temp.path().join("ok.txt");
        let missing_src = temp.path().join("missing.txt");
        fs::write(&ok_src, b"ok").expect("write ok");

        let err = save_tui_initial_attachments(
            &data_dir,
            11,
            &[
                StandaloneInitialAttachmentInput {
                    source_path: ok_src.to_string_lossy().to_string(),
                    display_name: "ok.txt".to_string(),
                },
                StandaloneInitialAttachmentInput {
                    source_path: missing_src.to_string_lossy().to_string(),
                    display_name: "missing.txt".to_string(),
                },
            ],
        )
        .expect_err("second missing attachment must fail");
        assert_eq!(err.reason.as_deref(), Some("attachmentCopyFailed"));
        assert!(!data_dir.join("agent-attachments").join("11").exists());
    }

    #[test]
    fn append_tui_initial_attachments_to_prompt_formats_empty_and_non_empty() {
        assert_eq!(
            append_tui_initial_attachments_to_prompt("Fix bug", &[]),
            "Fix bug"
        );

        let saved = vec![
            SaveAgentAttachmentResult {
                path: "/tmp/agent-attachments/1/spec.png".to_string(),
                display_name: "spec.png".to_string(),
                kind: AgentAttachmentKind::Image,
            },
            SaveAgentAttachmentResult {
                path: "/tmp/agent-attachments/1/spec-2.png".to_string(),
                display_name: "spec-2.png".to_string(),
                kind: AgentAttachmentKind::Image,
            },
        ];
        assert_eq!(
            append_tui_initial_attachments_to_prompt("Fix bug", &saved),
            "Fix bug\n[Attachment] spec.png: /tmp/agent-attachments/1/spec.png\n[Attachment] spec-2.png: /tmp/agent-attachments/1/spec-2.png"
        );
    }

    #[test]
    fn start_standalone_input_deserializes_with_omitted_or_present_initial_attachments() {
        let omitted: StartStandaloneAgentSessionInput = serde_json::from_value(serde_json::json!({
            "projectId": 1,
            "agentProfileId": 201
        }))
        .expect("deserialize without initialAttachments");
        assert_eq!(omitted.initial_attachments, None);

        let provided: StartStandaloneAgentSessionInput =
            serde_json::from_value(serde_json::json!({
                "projectId": 1,
                "agentProfileId": 201,
                "initialPrompt": "hello",
                "initialAttachments": [{ "sourcePath": "/tmp/a.png", "displayName": "a.png" }]
            }))
            .expect("deserialize with initialAttachments");
        assert_eq!(
            provided.initial_attachments,
            Some(vec![StandaloneInitialAttachmentInput {
                source_path: "/tmp/a.png".to_string(),
                display_name: "a.png".to_string(),
            }])
        );
    }

    #[test]
    fn save_session_attachment_file_deletes_consumed_draft_only_on_success() {
        let temp = tempdir().expect("tempdir");
        let data_dir = temp.path().join("data");
        let draft_dir = data_dir.join("issue-attachment-drafts");
        fs::create_dir_all(&draft_dir).expect("create draft dir");
        let draft_src = draft_dir.join("draft-1-a.png");
        fs::write(&draft_src, b"draft-bytes").expect("write draft");
        let external_src = temp.path().join("external.png");
        fs::write(&external_src, b"external-bytes").expect("write external");

        let saved_draft =
            save_session_attachment_file(&data_dir, 21, &draft_src.to_string_lossy(), "a.png")
                .expect("save draft attachment");
        assert_eq!(fs::read(&saved_draft.path).expect("read"), b"draft-bytes");
        assert!(
            !draft_src.exists(),
            "draft source in draft dir must be deleted after copy succeeds"
        );

        let saved_external =
            save_session_attachment_file(&data_dir, 21, &external_src.to_string_lossy(), "ext.png")
                .expect("save external attachment");
        assert_eq!(
            fs::read(&saved_external.path).expect("read"),
            b"external-bytes"
        );
        assert!(
            external_src.exists(),
            "external source outside draft dir must be kept"
        );
    }

    #[test]
    fn save_session_attachment_file_keeps_draft_source_when_copy_fails() {
        let temp = tempdir().expect("tempdir");
        let data_dir = temp.path().join("data");
        let draft_dir = data_dir.join("issue-attachment-drafts");
        fs::create_dir_all(&draft_dir).expect("create draft dir");
        let draft_src = draft_dir.join("draft-2-b.png");
        fs::write(&draft_src, b"draft-keep").expect("write draft");

        let session_file = data_dir.join("agent-attachments").join("22");
        fs::create_dir_all(session_file.parent().expect("parent")).expect("create parent");
        fs::write(&session_file, b"block-dir").expect("block dir");

        let err =
            save_session_attachment_file(&data_dir, 22, &draft_src.to_string_lossy(), "b.png")
                .expect_err("dir create failure must return Err");
        assert_eq!(err.reason.as_deref(), Some("attachmentDirCreateFailed"));
        assert!(
            draft_src.exists(),
            "draft source must be kept when dir creation fails"
        );

        #[cfg(unix)]
        {
            let session_dir = data_dir.join("agent-attachments").join("23");
            fs::create_dir_all(&session_dir).expect("create session dir");
            let dangling = session_dir.join("b.png");
            std::os::unix::fs::symlink(
                temp.path().join("missing-dir").join("target.png"),
                &dangling,
            )
            .expect("create dangling symlink");
            let copy_err =
                save_session_attachment_file(&data_dir, 23, &draft_src.to_string_lossy(), "b.png")
                    .expect_err("copy to dangling symlink in missing dir must fail");
            assert_eq!(copy_err.reason.as_deref(), Some("attachmentCopyFailed"));
            assert!(
                draft_src.exists(),
                "draft source must be kept when copy fails"
            );
        }
    }

    #[test]
    fn save_tui_initial_attachments_keeps_earlier_draft_when_later_file_fails(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let temp = tempdir()?;
        let data_dir = temp.path().join("data");
        let draft_dir = data_dir.join("issue-attachment-drafts");
        fs::create_dir_all(&draft_dir)?;
        let draft_src = draft_dir.join("draft-1-keep.txt");
        let missing_src = temp.path().join("missing.txt");
        fs::write(&draft_src, b"keep-me")?;

        let result = save_tui_initial_attachments(
            &data_dir,
            24,
            &[
                StandaloneInitialAttachmentInput {
                    source_path: draft_src.to_string_lossy().to_string(),
                    display_name: "draft-1-keep.txt".to_string(),
                },
                StandaloneInitialAttachmentInput {
                    source_path: missing_src.to_string_lossy().to_string(),
                    display_name: "missing.txt".to_string(),
                },
            ],
        );
        let err = match result {
            Ok(_) => return Err("second missing attachment must fail".into()),
            Err(error) => error,
        };
        assert_eq!(err.reason.as_deref(), Some("attachmentCopyFailed"));
        assert!(!data_dir.join("agent-attachments").join("24").exists());
        assert!(
            draft_src.exists(),
            "earlier draft source must be kept when a later attachment fails"
        );
        Ok(())
    }
}

#[cfg(test)]
#[path = "attachment_storage_tests.rs"]
mod tui_prompt_tests;
