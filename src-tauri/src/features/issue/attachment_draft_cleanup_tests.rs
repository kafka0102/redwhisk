use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime};

use super::attachment::save_issue_attachment_draft_in_data_dir;
use super::attachment_draft_cleanup::{
    cleanup_consumed_attachment_drafts, purge_expired_attachment_drafts, ATTACHMENT_DRAFT_TTL_SECS,
    ISSUE_ATTACHMENT_DRAFTS_DIR_NAME,
};
use super::child_issue_service::create_child_issue_in_data_dir;
use super::service::IssueService;
use crate::features::project::ProjectService;
use crate::types::issue::{
    CreateChildIssueInput, CreateIssueInput, IssueAttachmentInput, SaveIssueAttachmentDraftInput,
    UpdateIssueInput,
};
use crate::types::project::{
    CreateProjectInput, ProjectCompletionAction, ProjectPrTarget, ProjectWorktreeLocation,
};

fn create_test_project(temp: &tempfile::TempDir, data_dir: &Path) -> i64 {
    let repo = temp.path().join("cleanup-repo");
    fs::create_dir_all(&repo).expect("repo");
    let git = |args: &[&str]| {
        let status = std::process::Command::new("git")
            .args(args)
            .current_dir(&repo)
            .status()
            .expect("git");
        assert!(status.success());
    };
    git(&["init"]);
    git(&["config", "user.email", "redwhisk@example.test"]);
    git(&["config", "user.name", "RedWhisk Test"]);
    fs::write(repo.join("base.txt"), "base\n").expect("base");
    git(&["add", "base.txt"]);
    git(&["commit", "-m", "initial"]);
    ProjectService::create_project_in_data_dir(
        data_dir,
        CreateProjectInput {
            name: "CleanupApp".to_string(),
            repo_path: repo.to_string_lossy().to_string(),
            worktree_location: ProjectWorktreeLocation::RepoSibling,
            worktree_setup_command: String::new(),
            completion_action: Some(ProjectCompletionAction::MergeToBase),
            pr_target: Some(ProjectPrTarget::RepoDefault),
            pr_draft: Some(true),
            confirm_completion_action: Some(false),
            issue_source: Default::default(),
        },
    )
    .expect("project")
    .id
}

#[test]
fn cleanup_consumed_attachment_drafts_removes_only_regular_files_in_draft_dir() {
    let temp = tempfile::tempdir().expect("temp");
    let data_dir = temp.path().join("data");
    cleanup_consumed_attachment_drafts(&data_dir, &[temp.path().join("missing.txt")]);

    let draft_dir = data_dir.join(ISSUE_ATTACHMENT_DRAFTS_DIR_NAME);
    let subdir = draft_dir.join("nested");
    fs::create_dir_all(&subdir).expect("subdir");
    let inside = draft_dir.join("draft.txt");
    let nested_file = subdir.join("inner.txt");
    let outside = temp.path().join("outside.txt");
    fs::write(&inside, b"inside").expect("inside");
    fs::write(&nested_file, b"nested").expect("nested");
    fs::write(&outside, b"outside").expect("outside");

    cleanup_consumed_attachment_drafts(
        &data_dir,
        &[
            inside.clone(),
            outside.clone(),
            subdir.clone(),
            nested_file.clone(),
        ],
    );

    assert!(!inside.exists(), "草稿目录内普通文件必须被删除");
    assert!(outside.exists(), "草稿目录外文件绝不能被删除");
    assert!(subdir.exists(), "草稿目录内子目录绝不能被删除");
    assert!(nested_file.exists(), "草稿目录子目录内文件绝不能被删除");
}

#[test]
fn cleanup_consumed_attachment_drafts_rejects_parent_traversal_and_symlinks() {
    let temp = tempfile::tempdir().expect("temp");
    let data_dir = temp.path().join("data");
    let draft_dir = data_dir.join(ISSUE_ATTACHMENT_DRAFTS_DIR_NAME);
    fs::create_dir_all(&draft_dir).expect("draft dir");

    let sibling = data_dir.join("sibling.txt");
    fs::write(&sibling, b"sibling").expect("sibling");
    let traversal = draft_dir.join("..").join("sibling.txt");

    let mut targets = vec![traversal];
    #[cfg(unix)]
    let (outside, inside_target, ext_link, in_link) = {
        let outside = temp.path().join("outside.txt");
        let inside_target = draft_dir.join("target.txt");
        fs::write(&outside, b"outside").expect("outside");
        fs::write(&inside_target, b"target").expect("target");
        let ext_link = draft_dir.join("ext-link.txt");
        let in_link = draft_dir.join("in-link.txt");
        std::os::unix::fs::symlink(&outside, &ext_link).expect("ext symlink");
        std::os::unix::fs::symlink(&inside_target, &in_link).expect("in symlink");
        targets.push(ext_link.clone());
        targets.push(in_link.clone());
        (outside, inside_target, ext_link, in_link)
    };

    cleanup_consumed_attachment_drafts(&data_dir, &targets);

    assert!(sibling.exists(), "含 ../ 穿越路径绝不能被删除");
    #[cfg(unix)]
    {
        assert!(outside.exists(), "符号链接指向的外部文件绝不能被删除");
        assert!(
            inside_target.exists(),
            "符号链接指向的草稿内文件绝不能被删除"
        );
        assert!(
            fs::symlink_metadata(&ext_link).is_ok(),
            "外部符号链接本身绝不能被删除"
        );
        assert!(
            fs::symlink_metadata(&in_link).is_ok(),
            "草稿内符号链接本身绝不能被删除"
        );
    }
}

#[test]
fn purge_expired_attachment_drafts_handles_missing_dir_and_ttl_boundaries() {
    let temp = tempfile::tempdir().expect("temp");
    let data_dir = temp.path().join("data");
    let now = SystemTime::now();
    let max_age = Duration::from_secs(ATTACHMENT_DRAFT_TTL_SECS);
    assert_eq!(purge_expired_attachment_drafts(&data_dir, now, max_age), 0);

    let draft_dir = data_dir.join(ISSUE_ATTACHMENT_DRAFTS_DIR_NAME);
    let subdir = draft_dir.join("sub");
    fs::create_dir_all(&subdir).expect("subdir");

    let expired_time = now - Duration::from_secs(25 * 3600);
    let fresh_time = now - Duration::from_secs(23 * 3600);
    let write_with_mtime = |path: &Path, mtime: SystemTime| {
        let file = fs::File::create(path).expect("create file");
        std::io::Write::write_all(&mut &file, b"draft").expect("write");
        file.set_modified(mtime).expect("set_modified");
    };

    let expired = draft_dir.join("expired.txt");
    let fresh = draft_dir.join("fresh.txt");
    let sub_file = subdir.join("old-in-sub.txt");
    write_with_mtime(&expired, expired_time);
    write_with_mtime(&fresh, fresh_time);
    write_with_mtime(&sub_file, expired_time);

    #[cfg(unix)]
    let (outside_old, expired_link) = {
        let outside_old = temp.path().join("outside-old.txt");
        write_with_mtime(&outside_old, expired_time);
        let expired_link = draft_dir.join("expired-link.txt");
        std::os::unix::fs::symlink(&outside_old, &expired_link).expect("symlink");
        (outside_old, expired_link)
    };

    assert_eq!(
        purge_expired_attachment_drafts(&data_dir, SystemTime::UNIX_EPOCH, max_age),
        0,
        "时间下溢时不应删除任何文件"
    );
    assert!(expired.exists());

    let removed = purge_expired_attachment_drafts(&data_dir, now, max_age);
    assert_eq!(removed, 1, "仅应删除 1 个过期常规文件");
    assert!(!expired.exists(), "超过 24h 的草稿文件必须被删除");
    assert!(fresh.exists(), "未超过 24h 的草稿文件必须保留");
    assert!(subdir.exists(), "子目录必须跳过");
    assert!(sub_file.exists(), "子目录内文件必须跳过");
    #[cfg(unix)]
    {
        assert!(outside_old.exists(), "符号链接指向的外部旧文件必须保留");
        assert!(
            fs::symlink_metadata(&expired_link).is_ok(),
            "符号链接本身必须跳过"
        );
    }
}

#[test]
fn issue_create_update_and_child_create_delete_draft_only_after_commit() {
    let temp = tempfile::tempdir().expect("temp");
    let data_dir = temp.path().join("data");
    let project_id = create_test_project(&temp, &data_dir);
    let make_draft = |name: &str, bytes: &[u8]| {
        let src = temp.path().join(name);
        fs::write(&src, bytes).expect("write src");
        save_issue_attachment_draft_in_data_dir(
            &data_dir,
            SaveIssueAttachmentDraftInput {
                source_path: src.to_string_lossy().to_string(),
                display_name: name.to_string(),
            },
        )
        .expect("save draft")
    };

    let draft_rollback = make_draft("rollback.txt", b"rb");
    let err = IssueService::create_issue_in_data_dir(
        &data_dir,
        CreateIssueInput {
            project_id,
            title: "rollback create".to_string(),
            description: "missing marker".to_string(),
            attachments: vec![IssueAttachmentInput {
                attachment_id: None,
                temp_token: Some("T1".to_string()),
                source_path: Some(draft_rollback.path.clone()),
                display_name: "rollback.txt".to_string(),
                mime_type: None,
            }],
            label_ids: Vec::new(),
            status: None,
        },
    )
    .expect_err("missing marker must roll back");
    assert_eq!(
        err.reason.as_deref(),
        Some("descriptionMissingAttachmentMarker")
    );
    assert!(
        Path::new(&draft_rollback.path).exists(),
        "创建事务回滚时绝不能删除草稿源"
    );

    let draft_ok = make_draft("create-ok.txt", b"ok");
    let draft_untouched = make_draft("untouched.txt", b"keep");
    let external_src = temp.path().join("external.txt");
    fs::write(&external_src, b"ext").expect("external");
    let issue = IssueService::create_issue_in_data_dir(
        &data_dir,
        CreateIssueInput {
            project_id,
            title: "commit create".to_string(),
            description: "{{issue-attachment-temp:T1}} {{issue-attachment-temp:T2}}".to_string(),
            attachments: vec![
                IssueAttachmentInput {
                    attachment_id: None,
                    temp_token: Some("T1".to_string()),
                    source_path: Some(draft_ok.path.clone()),
                    display_name: "create-ok.txt".to_string(),
                    mime_type: None,
                },
                IssueAttachmentInput {
                    attachment_id: None,
                    temp_token: Some("T2".to_string()),
                    source_path: Some(external_src.to_string_lossy().to_string()),
                    display_name: "external.txt".to_string(),
                    mime_type: None,
                },
                IssueAttachmentInput {
                    attachment_id: None,
                    temp_token: None,
                    source_path: Some(draft_untouched.path.clone()),
                    display_name: "untouched.txt".to_string(),
                    mime_type: None,
                },
            ],
            label_ids: Vec::new(),
            status: None,
        },
    )
    .expect("create ok");
    assert!(!Path::new(&draft_ok.path).exists(), "创建提交后应删草稿源");
    assert!(external_src.exists(), "外部源文件绝不能删除");
    assert!(
        Path::new(&draft_untouched.path).exists(),
        "未带 temp_token 的未消费草稿绝不能删除"
    );

    let draft_update_rb = make_draft("upd-rb.txt", b"urb");
    let upd_err = IssueService::update_issue_in_data_dir(
        &data_dir,
        UpdateIssueInput {
            project_id,
            issue_id: issue.id,
            title: "upd rb".to_string(),
            description: "missing marker".to_string(),
            attachments: vec![IssueAttachmentInput {
                attachment_id: None,
                temp_token: Some("U1".to_string()),
                source_path: Some(draft_update_rb.path.clone()),
                display_name: "upd-rb.txt".to_string(),
                mime_type: None,
            }],
            label_ids: Vec::new(),
            skip_remote_sync: false,
        },
    )
    .expect_err("update missing marker must roll back");
    assert_eq!(
        upd_err.reason.as_deref(),
        Some("descriptionMissingAttachmentMarker")
    );
    assert!(
        Path::new(&draft_update_rb.path).exists(),
        "更新事务回滚时绝不能删除草稿源"
    );

    let draft_update_ok = make_draft("upd-ok.txt", b"uok");
    IssueService::update_issue_in_data_dir(
        &data_dir,
        UpdateIssueInput {
            project_id,
            issue_id: issue.id,
            title: "upd ok".to_string(),
            description: "{{issue-attachment-temp:U2}}".to_string(),
            attachments: vec![IssueAttachmentInput {
                attachment_id: None,
                temp_token: Some("U2".to_string()),
                source_path: Some(draft_update_ok.path.clone()),
                display_name: "upd-ok.txt".to_string(),
                mime_type: None,
            }],
            label_ids: Vec::new(),
            skip_remote_sync: false,
        },
    )
    .expect("update ok");
    assert!(
        !Path::new(&draft_update_ok.path).exists(),
        "更新提交后应删草稿源"
    );

    let draft_child_rb = make_draft("child-rb.txt", b"crb");
    let child_err = create_child_issue_in_data_dir(
        &data_dir,
        CreateChildIssueInput {
            project_id,
            parent_issue_id: issue.id,
            title: "child rb".to_string(),
            description: "missing marker".to_string(),
            stage: 0,
            attachments: vec![IssueAttachmentInput {
                attachment_id: None,
                temp_token: Some("C1".to_string()),
                source_path: Some(draft_child_rb.path.clone()),
                display_name: "child-rb.txt".to_string(),
                mime_type: None,
            }],
            label_ids: Vec::new(),
            status: None,
        },
    )
    .expect_err("child missing marker must roll back");
    assert_eq!(
        child_err.reason.as_deref(),
        Some("descriptionMissingAttachmentMarker")
    );
    assert!(
        Path::new(&draft_child_rb.path).exists(),
        "子 Issue 回滚时绝不能删除草稿源"
    );

    let draft_child_ok = make_draft("child-ok.txt", b"cok");
    create_child_issue_in_data_dir(
        &data_dir,
        CreateChildIssueInput {
            project_id,
            parent_issue_id: issue.id,
            title: "child ok".to_string(),
            description: "{{issue-attachment-temp:C2}}".to_string(),
            stage: 0,
            attachments: vec![IssueAttachmentInput {
                attachment_id: None,
                temp_token: Some("C2".to_string()),
                source_path: Some(draft_child_ok.path.clone()),
                display_name: "child-ok.txt".to_string(),
                mime_type: None,
            }],
            label_ids: Vec::new(),
            status: None,
        },
    )
    .expect("child ok");
    assert!(
        !Path::new(&draft_child_ok.path).exists(),
        "子 Issue 提交后应删草稿源"
    );
}

#[cfg(unix)]
#[test]
fn purge_expired_attachment_drafts_keeps_file_and_returns_zero_when_remove_fails(
) -> Result<(), Box<dyn std::error::Error>> {
    use std::os::unix::fs::PermissionsExt;

    struct DirModeGuard<'a> {
        path: &'a Path,
        original_mode: u32,
    }
    impl Drop for DirModeGuard<'_> {
        fn drop(&mut self) {
            let _ = fs::set_permissions(self.path, fs::Permissions::from_mode(self.original_mode));
        }
    }

    let temp = tempfile::tempdir()?;
    let data_dir = temp.path().join("data");
    let draft_dir = data_dir.join(ISSUE_ATTACHMENT_DRAFTS_DIR_NAME);
    fs::create_dir_all(&draft_dir)?;

    let now = SystemTime::now();
    let max_age = Duration::from_secs(ATTACHMENT_DRAFT_TTL_SECS);
    let expired_time = now - Duration::from_secs(25 * 3600);
    let expired = draft_dir.join("expired-readonly.txt");
    let mut file = fs::File::create(&expired)?;
    std::io::Write::write_all(&mut file, b"draft")?;
    file.set_modified(expired_time)?;
    drop(file);

    let original_mode = fs::metadata(&draft_dir)?.permissions().mode();
    let _guard = DirModeGuard {
        path: &draft_dir,
        original_mode,
    };
    fs::set_permissions(&draft_dir, fs::Permissions::from_mode(0o555))?;

    // 特权环境（如 root）可能绕过目录只读权限，探测可写时显式跳过断言。
    let probe = draft_dir.join("probe.txt");
    if fs::File::create(&probe).is_ok() {
        let _ = fs::remove_file(&probe);
        return Ok(());
    }

    let removed = purge_expired_attachment_drafts(&data_dir, now, max_age);
    assert_eq!(removed, 0, "删除失败时应返回 0");
    assert!(expired.exists(), "删除失败时过期草稿文件必须保留");
    Ok(())
}
