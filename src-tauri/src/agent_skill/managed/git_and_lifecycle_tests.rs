use std::fs;
use std::path::{Path, PathBuf};

use super::installer::{install_skill_from_git_in_data_dir, install_skill_from_zip_in_data_dir};
use crate::agent::provider_spawn::build_provider_command;
use crate::types::errors::CommandError;
use crate::types::managed_skill::{
    InstallSkillFromGitInput, InstallSkillFromZipInput, InstallSkillOutcome, InstallSkillResult,
    SkillInstallConflictPolicy,
};
use crate::types::saved_agent_skill::SkillSourceKind;

pub(super) fn run_git(cwd: &Path, args: &[&str]) {
    let owned: Vec<String> = args.iter().map(|s| (*s).to_string()).collect();
    let out = build_provider_command("git", &owned)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("run git");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

pub(super) fn init_git_repo(files: &[(&str, &str)]) -> tempfile::TempDir {
    let repo = tempfile::tempdir().expect("repo dir");
    run_git(repo.path(), &["init", "-b", "main"]);
    run_git(
        repo.path(),
        &["config", "user.email", "test@redwhisk.local"],
    );
    run_git(repo.path(), &["config", "user.name", "RedWhisk Test"]);
    for (rel, body) in files {
        let target = repo.path().join(rel);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).expect("mkdir");
        }
        fs::write(&target, body).expect("write file");
    }
    run_git(repo.path(), &["add", "."]);
    run_git(repo.path(), &["commit", "-m", "init"]);
    repo
}

pub(super) fn commit_file(repo: &Path, rel: &str, body: &str) {
    fs::write(repo.join(rel), body).expect("write update");
    run_git(repo, &["add", "."]);
    run_git(repo, &["commit", "-m", "update"]);
}

pub(super) fn git_install(
    data: &Path,
    url: &str,
    policy: Option<SkillInstallConflictPolicy>,
) -> Result<InstallSkillResult, CommandError> {
    install_skill_from_git_in_data_dir(
        data,
        InstallSkillFromGitInput {
            source_url: url.into(),
            conflict_policy: policy,
        },
    )
}

pub(super) fn zip_install(data: &Path, path: &str) -> Result<InstallSkillResult, CommandError> {
    install_skill_from_zip_in_data_dir(
        data,
        InstallSkillFromZipInput {
            zip_path: path.into(),
            conflict_policy: None,
        },
    )
}

#[test]
fn install_skill_from_git_rejects_invalid_urls_missing_repos_and_symlinks() {
    let data = tempfile::tempdir().expect("data");
    for bad in ["-oProxyCommand=evil", "ext::sh -c id", ""] {
        let err = git_install(data.path(), bad, None)
            .expect_err("install_skill_from_git must reject unsafe URL");
        assert_eq!(err.reason.as_deref(), Some("skillGitUrlInvalid"));
    }

    let missing = data.path().join("does-not-exist-repo");
    let fetch_err = git_install(data.path(), &missing.to_string_lossy(), None)
        .expect_err("install_skill_from_git missing repo must fail");
    assert_eq!(fetch_err.reason.as_deref(), Some("skillGitFetchFailed"));

    #[cfg(unix)]
    {
        let repo = init_git_repo(&[(
            "SKILL.md",
            "---\nname: sym-skill\ndescription: link\n---\nbody\n",
        )]);
        std::os::unix::fs::symlink("/etc/passwd", repo.path().join("escape")).expect("symlink");
        run_git(repo.path(), &["add", "."]);
        run_git(repo.path(), &["commit", "-m", "add symlink"]);

        let sym_err = git_install(data.path(), &repo.path().to_string_lossy(), None)
            .expect_err("install_skill_from_git symlink must fail");
        assert_eq!(
            sym_err.reason.as_deref(),
            Some("skillArchiveSymlinkNotAllowed")
        );
    }
}

#[test]
fn install_skill_from_git_handles_tree_subpath_and_all_conflict_policies() {
    let data = tempfile::tempdir().expect("data");
    let repo = init_git_repo(&[(
        "skills/demo/SKILL.md",
        "---\nname: git-demo\ndescription: Git demo v1\n---\n# V1\n",
    )]);
    let tree_url = format!("{}/tree/main/skills/demo", repo.path().display());

    let first = git_install(data.path(), &tree_url, None).expect("install first");
    assert_eq!(first.outcome, InstallSkillOutcome::Installed);
    let first_skill = first.skill.expect("installed skill");
    assert_eq!(first_skill.source_kind, SkillSourceKind::Managed);
    assert_eq!(first_skill.source_origin, "git");
    assert_eq!(first_skill.summary, "Git demo v1");
    let sha_v1 = first_skill.content_sha256.clone().expect("sha v1");
    assert!(PathBuf::from(first_skill.managed_path.as_ref().expect("path")).is_dir());

    commit_file(
        repo.path(),
        "skills/demo/SKILL.md",
        "---\nname: git-demo\ndescription: Git demo v2\n---\n# V2\n",
    );

    let skipped = git_install(
        data.path(),
        &tree_url,
        Some(SkillInstallConflictPolicy::Skip),
    )
    .expect("skip");
    assert_eq!(skipped.outcome, InstallSkillOutcome::Skipped);
    assert!(skipped.skill.is_none());

    let overwritten = git_install(
        data.path(),
        &tree_url,
        Some(SkillInstallConflictPolicy::Overwrite),
    )
    .expect("overwrite");
    assert_eq!(overwritten.outcome, InstallSkillOutcome::Overwritten);
    let ov_skill = overwritten.skill.expect("overwritten skill");
    assert_eq!(ov_skill.id, first_skill.id);
    assert_eq!(ov_skill.summary, "Git demo v2");
    assert_ne!(ov_skill.content_sha256.as_deref(), Some(sha_v1.as_str()));

    let renamed = git_install(
        data.path(),
        &tree_url,
        Some(SkillInstallConflictPolicy::Rename),
    )
    .expect("rename");
    assert_eq!(renamed.outcome, InstallSkillOutcome::Renamed);
    let rn_skill = renamed.skill.expect("renamed skill");
    assert_ne!(rn_skill.id, first_skill.id);
    assert_eq!(rn_skill.name, "git-demo-2");
}
