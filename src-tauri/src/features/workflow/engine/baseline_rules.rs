use std::path::Path;

use crate::git::command::run_git;

pub(super) fn is_valid_git_sha(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

pub(super) fn resolve_git_head_sha(repo_path: &str) -> Option<String> {
    let trimmed = repo_path.trim();
    if !Path::new(trimmed).is_dir() {
        return None;
    }
    let sha = run_git(Path::new(trimmed), &["rev-parse", "HEAD"]).ok()?;
    let sha = sha.trim().to_string();
    is_valid_git_sha(&sha).then_some(sha)
}
