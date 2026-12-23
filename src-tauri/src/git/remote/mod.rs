use std::path::{Path, PathBuf};

use super::command::{self, GitCommandError};
use super::operation_state::{detect_operation_state, GitOperationState};
use crate::types::workspace_remote_progress::WorkspaceRemoteProgressPhase;

/// 有 upstream 且相对远端分叉/无法快进时，`push` 返回的稳定 reason 文案（service 映射用）。
pub const PUSH_REQUIRES_MANUAL_SYNC: &str = "pushRequiresManualSync";

/// 拉取产生合并或变基冲突并已自动中止、工作区保持干净时返回的稳定 reason。
pub const PULL_ABORTED_DUE_TO_CONFLICT: &str = "pullAbortedDueToConflict";

/// 远端操作进度回调载荷（`detail` 为纯 ASCII 命令摘要）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteProgressUpdate {
    pub phase: WorkspaceRemoteProgressPhase,
    pub steps: Vec<WorkspaceRemoteProgressPhase>,
    pub detail: Option<String>,
}

/// 在指定仓库路径拉取主上游。
///
/// 有 `@{upstream}` 时：只 fetch 主上游 tracking ref，再对单个
/// `<remote>/<branch>` rebase/merge。不调用 `git pull`。
/// `git pull` 会读取 FETCH_HEAD 里全部 for-merge；`pull.rebase=true`
/// 且存在多个 `branch.*.merge`，或变更页后台 `fetch --all` 与拉取竞态时，
/// 会 `fatal: Cannot rebase onto multiple branches`。
#[cfg(test)]
pub fn pull(repo_path: impl AsRef<Path>) -> Result<(), GitCommandError> {
    pull_with_progress(repo_path, None)
}

/// 在指定仓库路径拉取主上游，并按真实阶段发射纯 ASCII 进度事件。
/// 无 `@{upstream}` 时不发射任何事件。
pub fn pull_with_progress(
    repo_path: impl AsRef<Path>,
    on_progress: Option<&dyn Fn(RemoteProgressUpdate)>,
) -> Result<(), GitCommandError> {
    let repo_path = repo_path.as_ref();
    match resolve_primary_upstream(repo_path)? {
        Some(upstream) => {
            let steps = vec![
                WorkspaceRemoteProgressPhase::FetchingRemote,
                WorkspaceRemoteProgressPhase::IntegratingRemote,
            ];
            emit_remote_progress(
                on_progress,
                WorkspaceRemoteProgressPhase::FetchingRemote,
                &steps,
                Some(format!("git fetch {} {}", upstream.remote, upstream.branch)),
            );
            fetch_primary_upstream(repo_path, &upstream)?;
            run_pull_with_conflict_abort(repo_path, || {
                let use_rebase = rebase_configured(repo_path)?;
                let onto = tracking_ref(&upstream);
                let detail = if use_rebase {
                    format!("git rebase {onto}")
                } else {
                    format!("git merge --no-edit {onto}")
                };
                emit_remote_progress(
                    on_progress,
                    WorkspaceRemoteProgressPhase::IntegratingRemote,
                    &steps,
                    Some(detail),
                );
                integrate_primary_upstream_with_mode(repo_path, &upstream, use_rebase)
            })
        }
        None => run_pull_with_conflict_abort(repo_path, || {
            command::run_git(repo_path, &["pull"]).map(|_| ())
        }),
    }
}

/// 在指定仓库路径安全推送当前分支。
///
/// - 无 `@{upstream}`：`git push -u origin HEAD`
/// - 有 upstream：先 fetch 上游远程；可快进 behind 则 `merge --ff-only <remote>/<branch>` 再
///   `push <remote> HEAD:<branch>`；ahead-only 直接 push 显式 refspec；
///   分叉/无法快进返回 `PUSH_REQUIRES_MANUAL_SYNC`，不进入 merge/rebase。
///
/// 显式 remote/branch 避免多 `branch.*.merge` 时裸 `git push` 报
/// `multiple upstream branches`。
#[cfg(test)]
pub fn push(repo_path: impl AsRef<Path>) -> Result<(), GitCommandError> {
    push_with_progress(repo_path, None)
}

/// 在指定仓库路径安全推送当前分支，并按真实分支关系发射纯 ASCII 进度事件。
/// 无 `@{upstream}` 时不发射任何事件。
pub fn push_with_progress(
    repo_path: impl AsRef<Path>,
    on_progress: Option<&dyn Fn(RemoteProgressUpdate)>,
) -> Result<(), GitCommandError> {
    let repo_path = repo_path.as_ref();
    let Some(upstream) = resolve_primary_upstream(repo_path)? else {
        return command::run_git(repo_path, &["push", "-u", "origin", "HEAD"]).map(|_| ());
    };

    let initial_steps = vec![
        WorkspaceRemoteProgressPhase::FetchingRemote,
        WorkspaceRemoteProgressPhase::PushingRemote,
    ];
    emit_remote_progress(
        on_progress,
        WorkspaceRemoteProgressPhase::FetchingRemote,
        &initial_steps,
        Some(format!("git fetch {}", upstream.remote)),
    );
    command::run_git(repo_path, &["fetch", &upstream.remote]).map(|_| ())?;
    let push_refspec = format!("HEAD:{}", upstream.branch);
    let push_detail = format!("git push {} {push_refspec}", upstream.remote);

    match classify_upstream_relation(repo_path)? {
        UpstreamRelation::Equal | UpstreamRelation::AheadOnly => {
            emit_remote_progress(
                on_progress,
                WorkspaceRemoteProgressPhase::PushingRemote,
                &initial_steps,
                Some(push_detail),
            );
            command::run_git(repo_path, &["push", &upstream.remote, &push_refspec]).map(|_| ())
        }
        UpstreamRelation::BehindOnly => {
            let ff_steps = vec![
                WorkspaceRemoteProgressPhase::FetchingRemote,
                WorkspaceRemoteProgressPhase::FastForwarding,
                WorkspaceRemoteProgressPhase::PushingRemote,
            ];
            let onto = tracking_ref(&upstream);
            emit_remote_progress(
                on_progress,
                WorkspaceRemoteProgressPhase::FastForwarding,
                &ff_steps,
                Some(format!("git merge --ff-only {onto}")),
            );
            command::run_git(repo_path, &["merge", "--ff-only", &onto]).map(|_| ())?;
            emit_remote_progress(
                on_progress,
                WorkspaceRemoteProgressPhase::PushingRemote,
                &ff_steps,
                Some(push_detail),
            );
            command::run_git(repo_path, &["push", &upstream.remote, &push_refspec]).map(|_| ())
        }
        UpstreamRelation::Diverged => Err(GitCommandError::Failed {
            command: "git push".to_string(),
            message: PUSH_REQUIRES_MANUAL_SYNC.to_string(),
        }),
    }
}

fn emit_remote_progress(
    on_progress: Option<&dyn Fn(RemoteProgressUpdate)>,
    phase: WorkspaceRemoteProgressPhase,
    steps: &[WorkspaceRemoteProgressPhase],
    detail: Option<String>,
) {
    if let Some(callback) = on_progress {
        callback(RemoteProgressUpdate {
            phase,
            steps: steps.to_vec(),
            detail,
        });
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UpstreamRelation {
    Equal,
    AheadOnly,
    BehindOnly,
    Diverged,
}

fn upstream_remote_name(repo_path: &Path) -> Result<String, GitCommandError> {
    let branch = command::run_git(repo_path, &["branch", "--show-current"])?;
    let branch = branch.trim();
    if branch.is_empty() {
        return Err(GitCommandError::Failed {
            command: "git branch --show-current".to_string(),
            message: "detached HEAD has no upstream remote".to_string(),
        });
    }
    let key = format!("branch.{branch}.remote");
    let remote = command::run_git(repo_path, &["config", "--get", &key])?;
    let remote = remote.trim();
    if remote.is_empty() {
        return Err(GitCommandError::Failed {
            command: format!("git config --get {key}"),
            message: "upstream remote is empty".to_string(),
        });
    }
    Ok(remote.to_string())
}

fn tracking_ref(upstream: &PrimaryUpstream) -> String {
    format!("{}/{}", upstream.remote, upstream.branch)
}

fn fetch_primary_upstream(
    repo_path: &Path,
    upstream: &PrimaryUpstream,
) -> Result<(), GitCommandError> {
    let refspec = format!(
        "+refs/heads/{}:refs/remotes/{}/{}",
        upstream.branch, upstream.remote, upstream.branch
    );
    command::run_git(repo_path, &["fetch", &upstream.remote, &refspec]).map(|_| ())
}

fn integrate_primary_upstream_with_mode(
    repo_path: &Path,
    upstream: &PrimaryUpstream,
    use_rebase: bool,
) -> Result<(), GitCommandError> {
    let onto = tracking_ref(upstream);
    if use_rebase {
        command::run_git(repo_path, &["rebase", &onto]).map(|_| ())
    } else {
        command::run_git(repo_path, &["merge", "--no-edit", &onto]).map(|_| ())
    }
}

fn resolve_git_dir(repo_path: &Path) -> Result<PathBuf, GitCommandError> {
    let git_dir = command::run_git(repo_path, &["rev-parse", "--git-dir"])?;
    let git_dir_path = Path::new(&git_dir);
    if git_dir_path.is_absolute() {
        Ok(git_dir_path.to_path_buf())
    } else {
        Ok(repo_path.join(git_dir_path))
    }
}

fn detect_pull_conflict_state(
    repo_path: &Path,
) -> Result<Option<GitOperationState>, GitCommandError> {
    let git_dir = resolve_git_dir(repo_path)?;
    Ok(match detect_operation_state(git_dir) {
        state @ (GitOperationState::MergeInProgress | GitOperationState::RebaseInProgress) => {
            Some(state)
        }
        _ => None,
    })
}

fn abort_pull_conflict_state(
    repo_path: &Path,
    state: GitOperationState,
) -> Result<(), GitCommandError> {
    match state {
        GitOperationState::MergeInProgress => {
            command::run_git(repo_path, &["merge", "--abort"]).map(|_| ())
        }
        GitOperationState::RebaseInProgress => {
            command::run_git(repo_path, &["rebase", "--abort"]).map(|_| ())
        }
        _ => Ok(()),
    }
}

fn run_pull_with_conflict_abort(
    repo_path: &Path,
    run: impl FnOnce() -> Result<(), GitCommandError>,
) -> Result<(), GitCommandError> {
    let state_before = detect_pull_conflict_state(repo_path)?;
    match run() {
        Ok(()) => Ok(()),
        Err(error) => {
            if state_before.is_none() {
                if let Some(conflict_state) = detect_pull_conflict_state(repo_path)? {
                    abort_pull_conflict_state(repo_path, conflict_state)?;
                    return Err(GitCommandError::Failed {
                        command: "git pull".to_string(),
                        message: PULL_ABORTED_DUE_TO_CONFLICT.to_string(),
                    });
                }
            }
            Err(error)
        }
    }
}

fn rebase_configured(repo_path: &Path) -> Result<bool, GitCommandError> {
    let branch = command::run_git(repo_path, &["branch", "--show-current"])?;
    let branch = branch.trim();
    if !branch.is_empty() {
        if let Some(value) = git_config_get(repo_path, &format!("branch.{branch}.rebase"))? {
            return Ok(is_enabled_rebase_value(&value));
        }
    }
    if let Some(value) = git_config_get(repo_path, "pull.rebase")? {
        return Ok(is_enabled_rebase_value(&value));
    }
    Ok(false)
}

fn git_config_get(repo_path: &Path, key: &str) -> Result<Option<String>, GitCommandError> {
    let output = command::run_git_raw(repo_path, &["config", "--get", key])?;
    if output.status.success() {
        let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
        return Ok((!value.is_empty()).then_some(value));
    }
    if output.status.code() == Some(1) {
        return Ok(None);
    }
    Err(GitCommandError::Failed {
        command: format!("git config --get {key}"),
        message: String::from_utf8_lossy(&output.stderr).trim().to_string(),
    })
}

fn is_enabled_rebase_value(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "true" | "1" | "yes" | "on" | "merges" | "interactive" | "i"
    )
}

fn classify_upstream_relation(repo_path: &Path) -> Result<UpstreamRelation, GitCommandError> {
    let head_is_ancestor_of_upstream = is_ancestor(repo_path, "HEAD", "@{upstream}")?;
    let upstream_is_ancestor_of_head = is_ancestor(repo_path, "@{upstream}", "HEAD")?;
    Ok(
        match (head_is_ancestor_of_upstream, upstream_is_ancestor_of_head) {
            (true, true) => UpstreamRelation::Equal,
            (true, false) => UpstreamRelation::BehindOnly,
            (false, true) => UpstreamRelation::AheadOnly,
            (false, false) => UpstreamRelation::Diverged,
        },
    )
}

fn is_ancestor(
    repo_path: &Path,
    maybe_ancestor: &str,
    maybe_descendant: &str,
) -> Result<bool, GitCommandError> {
    let output = command::run_git_raw(
        repo_path,
        &[
            "merge-base",
            "--is-ancestor",
            maybe_ancestor,
            maybe_descendant,
        ],
    )?;
    Ok(output.status.success())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PrimaryUpstream {
    remote: String,
    /// 不含 `refs/heads/` 前缀的分支名（可含 `/`，如 `feature/foo`）。
    branch: String,
}

/// 解析 `@{upstream}` 对应的主上游 remote + branch。
///
/// 多 `branch.<name>.merge` 时 `@{upstream}` 仍指向主（首个）上游；
/// 这里用它而不是 `git config --get`（后者取最后一个 merge 值）。
fn resolve_primary_upstream(repo_path: &Path) -> Result<Option<PrimaryUpstream>, GitCommandError> {
    let upstream_abbrev =
        match command::run_git(repo_path, &["rev-parse", "--abbrev-ref", "@{upstream}"]) {
            Ok(value) => {
                let value = value.trim();
                if value.is_empty() {
                    return Ok(None);
                }
                value.to_string()
            }
            Err(GitCommandError::Failed { .. }) => return Ok(None),
            Err(error) => return Err(error),
        };

    let remote = upstream_remote_name(repo_path)?;
    let prefix = format!("{remote}/");
    let Some(branch) = upstream_abbrev.strip_prefix(&prefix) else {
        return Err(GitCommandError::Failed {
            command: "git rev-parse --abbrev-ref @{upstream}".to_string(),
            message: format!(
                "upstream '{upstream_abbrev}' does not start with remote prefix '{prefix}'"
            ),
        });
    };
    if branch.is_empty() {
        return Err(GitCommandError::Failed {
            command: "git rev-parse --abbrev-ref @{upstream}".to_string(),
            message: "upstream branch name is empty".to_string(),
        });
    }

    Ok(Some(PrimaryUpstream {
        remote,
        branch: branch.to_string(),
    }))
}

#[cfg(test)]
#[path = "conflict_tests.rs"]
mod conflict_tests;
#[cfg(test)]
mod tests;
