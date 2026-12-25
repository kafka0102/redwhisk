//! 已提交历史读取：分页日志、worktree 自身提交，以及是否已推送。

use std::collections::HashSet;
use std::path::Path;

use crate::git::command::GitCommandError;
use crate::types::errors::CommandError;
use crate::types::session_workspace::{
    ProjectWorktreeCommitHistoryResponse, WorkspaceCommitChangedFile, WorkspaceCommitRecord,
};

use super::workspace::{hash_string, map_git_command_error, run_git, run_git_bytes};
use super::workspace_diff_commit::parse_name_status_z_entry;

const COMMIT_RECORD_SENTINEL: &[u8] = b"\x1e";
const HEAD_AND_WORKTREE_ARGS: &[&str] = &[
    "rev-parse",
    "--path-format=absolute",
    "--git-dir",
    "--git-common-dir",
    "--symbolic-full-name",
    "HEAD",
];
const REFS_PROBE_ARGS: &[&str] = &[
    "for-each-ref",
    "--format=%(HEAD)%09%(refname)%09%(refname:short)%09%(upstream:short)%09%(upstream:track)",
    "refs/heads",
    "refs/remotes",
];

struct HeadAndWorktree {
    branch_name: Option<String>,
    is_worktree: bool,
}

#[derive(Default)]
struct RefsSnapshot {
    upstream: Option<String>,
    has_remote: bool,
    candidate_refs: HashSet<String>,
}

const PRIMARY_BRANCHES: &[&str] = &["main", "master"];
pub(super) const DEFAULT_COMMIT_HISTORY_LIMIT: usize = 50;
const BASE_BRANCH_CANDIDATES: &[&str] = &[
    "origin/devlop",
    "devlop",
    "origin/develop",
    "develop",
    "origin/main",
    "main",
    "origin/master",
    "master",
];

struct CommitLogEntry {
    hash: String,
    short_hash: String,
    author_name: String,
    author_email: Option<String>,
    committed_at_seconds: i64,
    message: String,
    files: Vec<WorkspaceCommitChangedFile>,
}

trait CommitHistoryGit {
    fn run_git(&self, root: &Path, args: &[&str]) -> Result<String, CommandError>;

    fn run_git_bytes(&self, root: &Path, args: &[&str]) -> Result<Vec<u8>, CommandError>;

    fn run_git_bytes_owned(&self, root: &Path, args: &[String]) -> Result<Vec<u8>, CommandError> {
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        self.run_git_bytes(root, &refs)
    }
}

struct WorkspaceGit;

impl CommitHistoryGit for WorkspaceGit {
    fn run_git(&self, root: &Path, args: &[&str]) -> Result<String, CommandError> {
        run_git(root, args)
    }

    fn run_git_bytes(&self, root: &Path, args: &[&str]) -> Result<Vec<u8>, CommandError> {
        run_git_bytes(root, args)
    }
}

pub(super) fn read_workspace_commit_history(
    root: &Path,
    base_branch: Option<&str>,
    limit: Option<usize>,
    offset: Option<usize>,
) -> Result<ProjectWorktreeCommitHistoryResponse, CommandError> {
    read_workspace_commit_history_with(&WorkspaceGit, root, base_branch, limit, offset)
}

fn read_workspace_commit_history_with(
    git: &dyn CommitHistoryGit,
    root: &Path,
    base_branch: Option<&str>,
    limit: Option<usize>,
    offset: Option<usize>,
) -> Result<ProjectWorktreeCommitHistoryResponse, CommandError> {
    let limit = match limit {
        Some(value) if value > 0 => value,
        _ => DEFAULT_COMMIT_HISTORY_LIMIT,
    };
    let offset = offset.unwrap_or(0);
    let head = probe_head_and_worktree(git, root)?;
    let branch_name = head.branch_name;
    let is_worktree = head.is_worktree;
    let refs = if branch_name.is_some() {
        probe_refs(git, root)
    } else {
        RefsSnapshot::default()
    };
    let upstream = refs.upstream;

    // worktree 与非 worktree 都展示该分支最近 50 条全历史，不再用 base..HEAD 过滤。
    // worktree 场景下，落在分叉基 base..HEAD 范围内的提交属于“当前 worktree 创建”，
    // 通过 is_created_in_worktree 标记给前端做蓝/橘黄区分，其余为从 base 继承的历史。
    // 仅当 worktree 处于非主分支且能解出 base 时才计算该集合；主分支或 base 解析失败
    // 时全部视为 worktree 自身（保持主分支不过滤的现状，避免主分支历史被误判为他处
    // 提交）。base_branch 来自 session 记录的 target_branch（worktree 创建时的真实基
    // 分支），缺失时回退到 find_branch_base 的启发式。非 worktree 不计算该集合，
    // is_created_in_worktree 恒为 false。
    //
    // base_resolution 记录解出的 (merge-base hash, base 分支名)：name 来自 preferred
    // 或 upstream 或启发式候选；仅 worktree 且非主分支且成功解出时回填到响应的
    // base_branch，供前端渲染黄色 base Tag。
    let (worktree_own_commits, base_resolution): (
        Option<HashSet<String>>,
        Option<(String, String)>,
    ) = if is_worktree {
        match branch_name.as_deref() {
            Some(branch) if !PRIMARY_BRANCHES.contains(&branch) => {
                let resolved = find_branch_base(
                    git,
                    root,
                    branch,
                    base_branch,
                    upstream.as_deref(),
                    &refs.candidate_refs,
                );
                let own = resolved.as_ref().and_then(|(base_hash, _)| {
                    rev_list_range(git, root, &format!("{base_hash}..HEAD"))
                });
                (own, resolved)
            }
            _ => (None, None),
        }
    } else {
        (None, None)
    };
    let base_branch_name = base_resolution.as_ref().map(|(_, name)| name.clone());

    // 单次 git log --name-status -z 按 limit/offset 分页取提交与其变更文件，替代旧实现
    // 「每条提交一次 diff-tree」。--root 让初始提交也按新增展示，与旧 diff-tree --root
    // 行为一致；-M -C 保留重命名/复制检测；-z 避免 core.quotePath 转义中文与特殊字符。
    let log_output = git.run_git_bytes_owned(
        root,
        &[
            "log".to_string(),
            "--date-order".to_string(),
            format!("--max-count={limit}"),
            format!("--skip={offset}"),
            "--root".to_string(),
            "--name-status".to_string(),
            "-M".to_string(),
            "-C".to_string(),
            "-z".to_string(),
            "--format=tformat:%x1e%x00%H%x00%h%x00%an%x00%ae%x00%ct%x00%s".to_string(),
        ],
    )?;

    // 有 upstream 时只查 `<upstream>..HEAD` 的极小未推送集合；没有 upstream 的主 checkout
    // 分支先探测是否存在本地远端引用，有则查 `HEAD --not --remotes`，无则直接跳过。
    // linked worktree 与游离 HEAD、以及任一探测/rev-list 失败均返回 None（全判未推送）。
    let unpushed_set = unpushed_commit_hashes(
        git,
        root,
        upstream.as_deref(),
        is_worktree,
        branch_name.as_deref(),
        refs.has_remote,
    );

    let entries = parse_commit_log_z(&log_output);

    let mut commits = Vec::new();
    for entry in entries {
        let is_pushed = unpushed_set
            .as_ref()
            .is_some_and(|unpushed| !unpushed.contains(&entry.hash));
        // 有 own 集合时按成员判定；无集合时 worktree 场景（主分支 / base 解析失败）
        // 视为全部自身（true），非 worktree 恒为 false。
        let is_created_in_worktree = match &worktree_own_commits {
            Some(own) => own.contains(&entry.hash),
            None => is_worktree,
        };
        commits.push(WorkspaceCommitRecord {
            hash: entry.hash,
            short_hash: entry.short_hash,
            message: entry.message,
            author_name: entry.author_name,
            author_email: entry.author_email,
            committed_at: entry.committed_at_seconds.saturating_mul(1_000),
            files: entry.files,
            pushed_to: if is_pushed { upstream.clone() } else { None },
            is_pushed,
            is_created_in_worktree,
        });
    }

    let has_more = commits.len() >= limit;
    let signature = hash_string(&format!("{commits:?}"));
    Ok(ProjectWorktreeCommitHistoryResponse {
        commits,
        signature,
        is_worktree,
        base_branch: base_branch_name,
        has_more,
    })
}

fn take_commit_header<'a, I>(tokens: &mut I) -> Option<CommitLogEntry>
where
    I: Iterator<Item = &'a [u8]>,
{
    // 禁止提前过滤空 NUL token：空 %ae 或空 %s 均会产生合法的空字段。
    // 必须按位置消耗全部 6 个 header token 后再校验 hash，避免后续字段错位。
    let hash_bytes = tokens.next()?;
    let short_hash_bytes = tokens.next()?;
    let author_name_bytes = tokens.next()?;
    let author_email_bytes = tokens.next()?;
    let committed_at_bytes = tokens.next()?;
    let message_bytes = tokens.next()?;

    if hash_bytes.is_empty() {
        return None;
    }
    let hash = String::from_utf8_lossy(hash_bytes).to_string();
    let short_hash = String::from_utf8_lossy(short_hash_bytes).to_string();
    let author_name = String::from_utf8_lossy(author_name_bytes).to_string();
    let trimmed_email = String::from_utf8_lossy(author_email_bytes)
        .trim()
        .to_string();
    let author_email = (!trimmed_email.is_empty()).then_some(trimmed_email);
    let committed_at_seconds = String::from_utf8_lossy(committed_at_bytes)
        .parse::<i64>()
        .unwrap_or(0);
    let message = String::from_utf8_lossy(message_bytes).to_string();

    Some(CommitLogEntry {
        hash,
        short_hash,
        author_name,
        author_email,
        committed_at_seconds,
        message,
        files: Vec::new(),
    })
}

fn parse_commit_log_z(output: &[u8]) -> Vec<CommitLogEntry> {
    let mut tokens = output.split(|byte| *byte == b'\0');
    let mut entries = Vec::new();
    let mut current: Option<CommitLogEntry> = None;
    while let Some(token) = tokens.next() {
        if token == COMMIT_RECORD_SENTINEL {
            if let Some(entry) = current.take() {
                entries.push(entry);
            }
            current = take_commit_header(&mut tokens);
            continue;
        }
        if let Some(entry) = current.as_mut() {
            if let Some(file) = parse_name_status_z_entry(token, &mut tokens) {
                entry.files.push(file);
            }
        }
    }
    if let Some(entry) = current.take() {
        entries.push(entry);
    }
    entries
}

fn unpushed_commit_hashes(
    git: &dyn CommitHistoryGit,
    root: &Path,
    upstream: Option<&str>,
    is_worktree: bool,
    branch_name: Option<&str>,
    has_remote: bool,
) -> Option<HashSet<String>> {
    if let Some(upstream_ref) = upstream {
        let range = format!("{upstream_ref}..HEAD");
        return rev_list_hashes(git, root, &["rev-list", &range]);
    }
    if !is_worktree && branch_name.is_some() && has_remote {
        return rev_list_hashes(git, root, &["rev-list", "HEAD", "--not", "--remotes"]);
    }
    None
}

fn parse_non_empty_lines(output: &str) -> HashSet<String> {
    output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

fn rev_list_hashes(
    git: &dyn CommitHistoryGit,
    root: &Path,
    args: &[&str],
) -> Option<HashSet<String>> {
    let output = git.run_git(root, args).ok()?;
    Some(parse_non_empty_lines(&output))
}

fn probe_head_and_worktree(
    git: &dyn CommitHistoryGit,
    root: &Path,
) -> Result<HeadAndWorktree, CommandError> {
    let output = git.run_git(root, HEAD_AND_WORKTREE_ARGS)?;
    let lines: Vec<&str> = output.lines().map(str::trim).collect();
    match lines.as_slice() {
        [git_dir, common_dir, head_ref] if !git_dir.is_empty() && !common_dir.is_empty() => {
            Ok(HeadAndWorktree {
                branch_name: head_ref
                    .strip_prefix("refs/heads/")
                    .filter(|name| !name.is_empty())
                    .map(ToOwned::to_owned),
                is_worktree: git_dir != common_dir,
            })
        }
        _ => Err(map_git_command_error(GitCommandError::Failed {
            command: "git rev-parse".to_string(),
            message: "Failed to parse git rev-parse HEAD and worktree output.".to_string(),
        })),
    }
}

fn probe_refs(git: &dyn CommitHistoryGit, root: &Path) -> RefsSnapshot {
    let Ok(output) = git.run_git(root, REFS_PROBE_ARGS) else {
        return RefsSnapshot::default();
    };
    let mut has_remote = false;
    let mut candidate_refs = HashSet::new();
    let mut current_upstream = None;
    for line in output.lines().filter(|line| !line.is_empty()) {
        let mut fields = line.splitn(5, '\t');
        let (Some(head_marker), Some(refname), Some(short_name)) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let upstream_short = fields.next().unwrap_or("").trim();
        let upstream_track = fields.next().unwrap_or("").trim();
        if refname.trim().starts_with("refs/remotes/") {
            has_remote = true;
        }
        let short_name = short_name.trim();
        if !short_name.is_empty() {
            candidate_refs.insert(short_name.to_string());
        }
        if head_marker.trim() == "*"
            && !upstream_short.is_empty()
            && !upstream_track.contains("[gone]")
        {
            current_upstream = Some(upstream_short.to_string());
        }
    }
    RefsSnapshot {
        upstream: current_upstream.filter(|name| candidate_refs.contains(name)),
        has_remote,
        candidate_refs,
    }
}

// 列出某个 revision 范围（如 `base..HEAD`）内的全部 commit hash，用于标记 worktree
// 自身创建的提交。范围解析失败或无提交时返回 None，不阻断整体读取。
fn rev_list_range(git: &dyn CommitHistoryGit, root: &Path, range: &str) -> Option<HashSet<String>> {
    rev_list_hashes(git, root, &["rev-list", range])
}

fn compute_merge_base(git: &dyn CommitHistoryGit, root: &Path, ref_name: &str) -> Option<String> {
    let base = git.run_git(root, &["merge-base", "HEAD", ref_name]).ok()?;
    let base = base.trim();
    (!base.is_empty()).then(|| base.to_string())
}

fn find_branch_base(
    git: &dyn CommitHistoryGit,
    root: &Path,
    current_branch: &str,
    preferred_base: Option<&str>,
    upstream: Option<&str>,
    available_refs: &HashSet<String>,
) -> Option<(String, String)> {
    // 优先使用调用方指定的 base（worktree 创建时记录的 target_branch）。它是该 worktree
    // 分支真正的分叉点，避免落到固定候选列表里更旧的分支——例如仓库里存在落后于 main
    // 的 devlop 时，按候选顺序会先命中 devlop，导致 base 过旧、把 main 上继承下来的
    // 提交全部计入 worktree 自身历史。
    if let Some(preferred) = preferred_base {
        if preferred != current_branch {
            if let Some(base) = compute_merge_base(git, root, preferred) {
                return Some((base, preferred.to_string()));
            }
        }
    }

    if let Some(upstream_ref) = upstream {
        if let Some(base) = compute_merge_base(git, root, upstream_ref) {
            return Some((base, upstream_ref.to_string()));
        }
    }

    for candidate in BASE_BRANCH_CANDIDATES {
        if *candidate == current_branch {
            continue;
        }
        if !available_refs.contains(*candidate) {
            continue;
        }
        if let Some(base) = compute_merge_base(git, root, candidate) {
            return Some((base, (*candidate).to_string()));
        }
    }

    None
}

#[cfg(test)]
#[path = "workspace_commit_history_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "workspace_commit_history_utf8_tests.rs"]
mod utf8_tests;
