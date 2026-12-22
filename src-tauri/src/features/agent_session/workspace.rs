use std::cmp::Ordering;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::project_repository::ProjectRepository;
use crate::git::branch_sync::read_branch_sync_status;
use crate::git::command::{self, GitCommandError};
use crate::git::worktree::list_code_workspaces;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::session_workspace::{
    CodeWorkspaceRootsResponse, ProjectWorkspaceInput, ProjectWorkspacePathInput,
    ProjectWorkspaceWriteFileInput, ProjectWorktreeChangesResponse,
    ProjectWorktreeCommitHistoryResponse, ProjectWorktreeFileTreeResponse, WorkspaceChangeKind,
    WorkspaceChangedFile, WorkspaceCommitChangedFile, WorkspaceContentSearchInput,
    WorkspaceContentSearchResponse, WorkspaceDiffContent, WorkspaceFileContent, WorkspaceFileStat,
    WorkspaceFileTreeNode, WorkspaceFileTreeNodeKind,
};

use super::workspace_commit_history::read_workspace_commit_history;
use super::workspace_diff::{read_workspace_commit_diff, read_workspace_diff};

pub(super) const MAX_TEXT_FILE_BYTES: u64 = 1_000_000;

pub(super) use super::workspace_preview::read_workspace_file;
const HIDDEN_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".turbo",
    ".vite",
];
pub struct SessionWorkspaceService<'connection> {
    pub(super) project_repository: ProjectRepository<'connection>,
    pub(super) agent_session_repository: AgentSessionRepository<'connection>,
}

impl<'connection> SessionWorkspaceService<'connection> {
    pub fn new(
        project_repository: ProjectRepository<'connection>,
        agent_session_repository: AgentSessionRepository<'connection>,
    ) -> Self {
        Self {
            project_repository,
            agent_session_repository,
        }
    }

    pub fn get_changes(
        &self,
        input: ProjectWorkspaceInput,
    ) -> Result<ProjectWorktreeChangesResponse, CommandError> {
        let root = self.resolve_workspace_root(
            input.project_id,
            input.session_id,
            input.workspace_path.as_deref(),
        )?;
        read_workspace_changes(&root)
    }

    pub fn get_file_tree(
        &self,
        input: ProjectWorkspaceInput,
    ) -> Result<ProjectWorktreeFileTreeResponse, CommandError> {
        let root = self.resolve_workspace_root(
            input.project_id,
            input.session_id,
            input.workspace_path.as_deref(),
        )?;
        read_workspace_file_tree(&root, input.directory_path.as_deref())
    }

    pub fn search_content(
        &self,
        input: WorkspaceContentSearchInput,
    ) -> Result<WorkspaceContentSearchResponse, CommandError> {
        let root = self.resolve_workspace_root(
            input.project_id,
            input.session_id,
            input.workspace_path.as_deref(),
        )?;
        super::content_search::search_workspace_content(&root, &input)
    }

    pub fn get_commit_history(
        &self,
        input: ProjectWorkspaceInput,
    ) -> Result<ProjectWorktreeCommitHistoryResponse, CommandError> {
        let root = self.resolve_workspace_root(
            input.project_id,
            input.session_id,
            input.workspace_path.as_deref(),
        )?;
        let base_branch = self.resolve_session_base_branch(
            input.project_id,
            input.session_id,
            input.workspace_path.as_deref(),
        );
        read_workspace_commit_history(&root, base_branch.as_deref(), input.limit, input.offset)
    }

    // 读取 session 创建 worktree 时记录的 target_branch，作为 commit history 的精确
    // 分叉基，避免 find_branch_base 落到固定候选列表里更旧的分支。session 不存在、不
    // 属于本 project、未记录 target_branch，或读取失败时返回 None，交由调用方回退到
    // 启发式。
    //
    // 两条解析路径：
    // - `session_id=Some`：直接查该 session 的 target_branch（session 侧栏路径）。
    // - `session_id=None` 且 `workspace_path=Some`：code 变更页无 sessionId，按
    //   workspace_path 反查最新 session 取其 target_branch（与 session 侧栏语义对齐）。
    fn resolve_session_base_branch(
        &self,
        project_id: i64,
        session_id: Option<i64>,
        workspace_path: Option<&str>,
    ) -> Option<String> {
        let session = if let Some(session_id) = session_id {
            self.agent_session_repository
                .find_by_id(session_id)
                .ok()
                .flatten()?
        } else if let Some(workspace_path) = workspace_path {
            self.agent_session_repository
                .find_latest_by_workspace_path(project_id, workspace_path)
                .ok()
                .flatten()?
        } else {
            return None;
        };
        if session.project_id != project_id {
            return None;
        }
        session
            .target_branch
            .map(|branch| branch.trim().to_string())
            .filter(|branch| !branch.is_empty())
    }

    pub fn read_file(
        &self,
        input: ProjectWorkspacePathInput,
    ) -> Result<WorkspaceFileContent, CommandError> {
        let root = self.resolve_workspace_root(
            input.project_id,
            input.session_id,
            input.workspace_path.as_deref(),
        )?;
        read_workspace_file(&root, &input.file_path)
    }

    pub fn write_file(
        &self,
        input: ProjectWorkspaceWriteFileInput,
    ) -> Result<WorkspaceFileContent, CommandError> {
        let root = self.resolve_workspace_root(
            input.project_id,
            input.session_id,
            input.workspace_path.as_deref(),
        )?;
        write_workspace_file(&root, &input.file_path, &input.content)
    }

    pub fn stat_file(
        &self,
        input: ProjectWorkspacePathInput,
    ) -> Result<WorkspaceFileStat, CommandError> {
        let root = self.resolve_workspace_root(
            input.project_id,
            input.session_id,
            input.workspace_path.as_deref(),
        )?;
        stat_workspace_file(&root, &input.file_path)
    }

    pub fn list_code_workspace_roots(
        &self,
        project_id: i64,
    ) -> Result<CodeWorkspaceRootsResponse, CommandError> {
        let root = self.resolve_workspace_root(project_id, None, None)?;
        list_code_workspace_roots(&root)
    }

    pub fn read_diff(
        &self,
        input: ProjectWorkspacePathInput,
    ) -> Result<WorkspaceDiffContent, CommandError> {
        let root = self.resolve_workspace_root(
            input.project_id,
            input.session_id,
            input.workspace_path.as_deref(),
        )?;
        if let Some(commit_hash) = input.commit_hash {
            read_workspace_commit_diff(&root, &commit_hash, &input.file_path)
        } else {
            read_workspace_diff(&root, &input.file_path)
        }
    }

    pub(super) fn resolve_workspace_root(
        &self,
        project_id: i64,
        session_id: Option<i64>,
        workspace_path: Option<&str>,
    ) -> Result<PathBuf, CommandError> {
        let project = self
            .project_repository
            .find_by_id(project_id)
            .map_err(workspace_persistence_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::ProjectNotFound, "Project 不存在。")
                    .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id))
            })?;

        if let Some(workspace_path) = workspace_path {
            let roots = list_code_workspace_roots(Path::new(&project.repo_path))?.roots;
            if roots.iter().any(|root| root.path == workspace_path) {
                return canonical_workspace_root(workspace_path);
            }
            return Err(
                workspace_validation_error("代码工作区不存在。", workspace_path)
                    .with_reason("codeWorkspaceNotFound"),
            );
        }
        if let Some(session_id) = session_id {
            if let Some(session) = self
                .agent_session_repository
                .find_by_id(session_id)
                .map_err(workspace_persistence_error)?
            {
                if session.project_id == project_id {
                    if let Some(workspace_path) = session.workspace_path {
                        return canonical_workspace_root(&workspace_path);
                    }
                }
            }
        }

        canonical_workspace_root(&project.repo_path)
    }
}

pub fn resolve_workspace_relative_path(
    root: &Path,
    file_path: &str,
) -> Result<PathBuf, CommandError> {
    let canonical_root = root.canonicalize().map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "仓库路径不可访问。",
        )
        .with_reason("repoPathInaccessible")
        .with_detail(
            ErrorDetail::new("WorkspaceRoot")
                .with_value("path", root.to_string_lossy().to_string()),
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;
    let relative_path = validate_workspace_relative_path(file_path)?;

    let joined_path = root.join(relative_path);
    let parent = joined_path.parent().unwrap_or(root);
    let canonical_parent = parent.canonicalize().map_err(|error| {
        workspace_validation_error(&format!("文件路径不可访问：{error}"), file_path)
            .with_reason("filePathInaccessible")
    })?;

    if !canonical_parent.starts_with(&canonical_root) {
        return Err(
            workspace_validation_error("文件路径不能离开仓库目录。", file_path)
                .with_reason("filePathOutsideRepo"),
        );
    }

    if joined_path.exists() {
        let canonical_path = joined_path.canonicalize().map_err(|error| {
            workspace_validation_error(&format!("文件路径不可访问：{error}"), file_path)
                .with_reason("filePathInaccessible")
        })?;
        if !canonical_path.starts_with(&canonical_root) {
            return Err(
                workspace_validation_error("文件路径不能离开仓库目录。", file_path)
                    .with_reason("filePathOutsideRepo"),
            );
        }
    }

    Ok(joined_path)
}

pub(super) fn validate_workspace_relative_path(file_path: &str) -> Result<&Path, CommandError> {
    let relative_path = Path::new(file_path);
    if file_path.is_empty()
        || relative_path.is_absolute()
        || relative_path.components().any(|component| {
            matches!(
                component,
                Component::ParentDir | Component::Prefix(_) | Component::RootDir
            )
        })
    {
        return Err(
            workspace_validation_error("路径必须是仓库内相对路径。", file_path)
                .with_reason("pathMustBeRelative"),
        );
    }

    Ok(relative_path)
}

/// git 的 pathspec 默认按 glob 解释，`a[1].txt` 这类路径会被当成通配符。用
/// `:(literal)` magic 把它按字面量匹配，保证定向查询命中的就是这一个文件。
pub(super) fn literal_pathspec(file_path: &str) -> String {
    format!(":(literal){file_path}")
}

pub(super) fn canonical_workspace_root(path: &str) -> Result<PathBuf, CommandError> {
    let root = Path::new(path).canonicalize().map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "仓库路径不可访问。",
        )
        .with_reason("repoPathInaccessible")
        .with_detail(ErrorDetail::new("WorkspaceRoot").with_value("path", path.to_string()))
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    if !root.is_dir() {
        return Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "仓库路径不是目录。",
        )
        .with_reason("repoPathNotDir")
        .with_detail(ErrorDetail::new("WorkspaceRoot").with_value("path", path.to_string())));
    }

    Ok(root)
}

fn read_workspace_changes(root: &Path) -> Result<ProjectWorktreeChangesResponse, CommandError> {
    if crate::git::worktree_cleanup_state::is_worktree_cleaning(root) {
        let files = Vec::new();
        let branch_sync = None;
        let signature = hash_string(&format!("{files:?}:{branch_sync:?}"));
        return Ok(ProjectWorktreeChangesResponse {
            files,
            signature,
            branch_sync,
        });
    }
    // `--untracked-files=all` 让 git 递归展开未跟踪目录，逐个列出叶子文件，
    // 而不是把整个新增目录折叠成单条 `?? newdir/`。这样未提交变更面板才能
    // 展示新增目录下的全部文件（含多层级叶子文件），且点击单文件 diff 时
    // 能在变更列表中按 file_path 命中。
    let status_output = run_git_bytes(
        root,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?;
    let entries = parse_status_entries(&status_output)?;
    // 增删行数用一次 `git diff --numstat` 批量取回：逐文件为每个改动文件起一次
    // git 子进程在 macOS 上实测每次约 100–160ms，改动文件多时单次调用即数秒
    // （见 docs/standards/performance.md「批量取数，禁止 N+1 子进程」），而本命令在
    // 代码 / 变更页按秒轮询。
    let numstat_by_path = read_numstat_map(root);
    let mut files = Vec::new();

    for entry in entries {
        let (additions, deletions, is_binary) = numstat_by_path
            .get(&entry.path)
            .copied()
            .unwrap_or_else(|| read_untracked_numstat(root, &entry.path));
        let metadata_signature = file_metadata_signature(root, &entry.path);
        let content_hash = hash_string(&format!(
            "{}:{}:{}:{}:{}",
            entry.status, entry.path, additions, deletions, metadata_signature
        ));

        files.push(WorkspaceChangedFile {
            file_name: file_name_from_path(&entry.path),
            file_path: entry.path,
            old_path: entry.old_path,
            kind: entry.kind,
            status: entry.status,
            additions,
            deletions,
            is_binary,
            content_hash,
            metadata_signature,
        });
    }

    files.sort_by(|left, right| left.file_path.cmp(&right.file_path));
    let branch_sync = read_branch_sync_status(root);
    // signature 纳入 branch_sync，ahead/behind 变化能驱动前端 signature 去重刷新。
    let signature = hash_string(&format!("{files:?}:{branch_sync:?}"));

    Ok(ProjectWorktreeChangesResponse {
        files,
        signature,
        branch_sync,
    })
}

/// 单次 `git log --name-status` 解析出的一条提交：表头字段 + 该提交的变更文件。
pub(super) fn parse_commit_changed_file(line: &str) -> Option<WorkspaceCommitChangedFile> {
    let mut parts = line.split('\t');
    let raw_status = parts.next()?;
    let status = raw_status.chars().next()?.to_string();
    let (old_path, file_path) = if matches!(status.as_str(), "R" | "C") {
        let old_path = parts.next()?.to_string();
        let file_path = parts.next()?.to_string();
        (Some(old_path), file_path)
    } else {
        (None, parts.next()?.to_string())
    };

    Some(WorkspaceCommitChangedFile {
        file_name: file_name_from_path(&file_path),
        file_path,
        old_path,
        kind: change_kind_from_commit_status(&status),
        status,
    })
}

fn change_kind_from_commit_status(status: &str) -> WorkspaceChangeKind {
    match status {
        "A" => WorkspaceChangeKind::Added,
        "D" => WorkspaceChangeKind::Deleted,
        "R" => WorkspaceChangeKind::Renamed,
        "C" => WorkspaceChangeKind::Copied,
        _ => WorkspaceChangeKind::Modified,
    }
}

#[derive(Debug, Clone)]
pub(super) struct StatusEntry {
    pub(super) status: String,
    pub(super) path: String,
    pub(super) old_path: Option<String>,
    pub(super) kind: WorkspaceChangeKind,
}

pub(super) fn parse_status_entries(output: &[u8]) -> Result<Vec<StatusEntry>, CommandError> {
    let mut records = output
        .split(|byte| *byte == b'\0')
        .filter(|record| !record.is_empty());
    let mut entries = Vec::new();

    while let Some(record) = records.next() {
        if record.len() < 4 || record[2] != b' ' {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Git status 输出无法解析。",
            )
            .with_reason("gitStatusUnparseable"));
        }

        let status = String::from_utf8_lossy(&record[..2]).to_string();
        let path = String::from_utf8_lossy(&record[3..]).to_string();
        let old_path = if status.bytes().any(|byte| matches!(byte, b'R' | b'C')) {
            records
                .next()
                .map(|value| String::from_utf8_lossy(value).to_string())
        } else {
            None
        };
        let kind = change_kind_from_status(&status);

        entries.push(StatusEntry {
            status,
            path,
            old_path,
            kind,
        });
    }

    Ok(entries)
}

pub(super) fn change_kind_from_status(status: &str) -> WorkspaceChangeKind {
    let bytes = status.as_bytes();
    if bytes.contains(&b'R') {
        WorkspaceChangeKind::Renamed
    } else if bytes.contains(&b'C') {
        WorkspaceChangeKind::Copied
    } else if bytes.contains(&b'D') {
        WorkspaceChangeKind::Deleted
    } else if status == "??" {
        WorkspaceChangeKind::Untracked
    } else if bytes.contains(&b'A') {
        WorkspaceChangeKind::Added
    } else {
        WorkspaceChangeKind::Modified
    }
}

/// 单次 `git diff --numstat` 取回全部改动文件的增删行数：工作区相对路径 →
/// (新增行, 删除行, 是否二进制)。
///
/// `--no-renames` 保留逐文件查询时的既有语义：重命名按新路径整体计为新增，而不是
/// 把增删摊到旧路径。`-z` 让含空格 / 制表符 / 非 ASCII 的路径无需解析 git 的引号转义。
fn read_numstat_map(root: &Path) -> HashMap<String, (i64, i64, bool)> {
    let output = run_git_bytes(root, &["diff", "--numstat", "-z", "--no-renames", "HEAD"])
        .unwrap_or_default();

    parse_numstat_records(&output)
}

/// 解析 `--numstat -z` 输出。每条记录形如 `added\tdeleted\tpath`，记录之间以 NUL 分隔。
pub(super) fn parse_numstat_records(output: &[u8]) -> HashMap<String, (i64, i64, bool)> {
    let mut stats = HashMap::new();

    for record in output
        .split(|byte| *byte == b'\0')
        .filter(|record| !record.is_empty())
    {
        let Some(added_separator) = record.iter().position(|byte| *byte == b'\t') else {
            continue;
        };
        let rest = &record[added_separator + 1..];
        let Some(deleted_separator) = rest.iter().position(|byte| *byte == b'\t') else {
            continue;
        };
        let path = String::from_utf8_lossy(&rest[deleted_separator + 1..]).to_string();
        if path.is_empty() {
            continue;
        }

        let added = &record[..added_separator];
        let deleted = &rest[..deleted_separator];
        // 二进制文件的增删计数是字面量 `-`，沿用既有「(0, 0, true)」表达。
        if added == b"-" || deleted == b"-" {
            stats.insert(path, (0, 0, true));
            continue;
        }

        stats.insert(
            path,
            (
                parse_numstat_count(added),
                parse_numstat_count(deleted),
                false,
            ),
        );
    }

    stats
}

fn parse_numstat_count(bytes: &[u8]) -> i64 {
    std::str::from_utf8(bytes)
        .ok()
        .and_then(|value| value.trim().parse::<i64>().ok())
        .unwrap_or(0)
}

/// `git diff` 不含未跟踪文件，沿用既有语义按文件内容回退估算新增行数。
pub(super) fn read_untracked_numstat(root: &Path, path: &str) -> (i64, i64, bool) {
    if let Ok(workspace_file) = resolve_workspace_file(root, path) {
        if workspace_file.metadata.len() > MAX_TEXT_FILE_BYTES {
            return (0, 0, false);
        }
        if let Ok(bytes) = fs::read(&workspace_file.absolute_path) {
            if is_binary_bytes(&bytes) {
                return (0, 0, true);
            }
            let additions = std::str::from_utf8(&bytes)
                .map(|content| content.lines().count() as i64)
                .unwrap_or(0);
            return (additions, 0, false);
        }
    }

    (0, 0, false)
}

fn read_workspace_file_tree(
    root: &Path,
    directory_path: Option<&str>,
) -> Result<ProjectWorktreeFileTreeResponse, CommandError> {
    // canonicalize 失败时仍用 root 做前缀守卫，避免因软链/权限问题直接空白整树。
    let canonical_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let dir = resolve_file_tree_directory(root, directory_path)?;
    let mut nodes = read_directory_nodes(root, &canonical_root, &dir)?;
    nodes.sort_by(compare_tree_nodes);
    let signature = hash_string(&format!("{nodes:?}"));

    Ok(ProjectWorktreeFileTreeResponse { nodes, signature })
}

fn resolve_file_tree_directory(
    root: &Path,
    directory_path: Option<&str>,
) -> Result<PathBuf, CommandError> {
    let trimmed = directory_path
        .map(str::trim)
        .filter(|path| !path.is_empty() && *path != ".");
    let Some(relative) = trimmed else {
        return Ok(root.to_path_buf());
    };
    let resolved = resolve_workspace_relative_path(root, relative)?;
    let metadata = fs::metadata(&resolved).map_err(workspace_io_error)?;
    if !metadata.is_dir() {
        return Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "文件树读取失败。",
        )
        .with_reason("fileTreeReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", "not a directory")));
    }
    Ok(resolved)
}

pub(super) fn list_code_workspace_roots(
    root: &Path,
) -> Result<CodeWorkspaceRootsResponse, CommandError> {
    let roots = list_code_workspaces(root).map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "代码工作区读取失败。",
        )
        .with_reason("codeWorkspaceReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;
    Ok(CodeWorkspaceRootsResponse { roots })
}

fn read_directory_nodes(
    root: &Path,
    canonical_root: &Path,
    dir: &Path,
) -> Result<Vec<WorkspaceFileTreeNode>, CommandError> {
    let mut nodes = Vec::new();
    let entries = fs::read_dir(dir).map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "文件树读取失败。",
        )
        .with_reason("fileTreeReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    for entry in entries {
        let entry = entry.map_err(workspace_io_error)?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let file_type = entry.file_type().map_err(workspace_io_error)?;

        // 目录软链（如 .claude/skills/<skill> 指向仓库内共享 skill）需要展开；
        // 文件软链（如 CLAUDE.md -> AGENTS.md）按文件展示。
        // 越出工作区的软链一律跳过，避免把外部敏感文件暴露在树中。
        let is_directory = if file_type.is_symlink() {
            let Ok(target_meta) = fs::metadata(&path) else {
                continue;
            };
            target_meta.is_dir()
        } else {
            file_type.is_dir()
        };

        if is_directory && HIDDEN_DIRS.contains(&name.as_str()) {
            continue;
        }

        let relative_path = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        // 逐条启动 `git check-ignore` 会在大型仓库创建海量子进程并阻塞 command。
        let is_ignored = false;

        if is_directory {
            let Ok(canonical_dir) = path.canonicalize() else {
                continue;
            };
            if !canonical_dir.starts_with(canonical_root) {
                continue;
            }

            let metadata = fs::metadata(&path).map_err(workspace_io_error)?;
            nodes.push(WorkspaceFileTreeNode {
                id: relative_path.clone(),
                name,
                path: relative_path,
                kind: WorkspaceFileTreeNodeKind::Directory,
                children: Vec::new(),
                size_bytes: None,
                modified_at: modified_at_millis(&metadata),
                is_ignored,
            });
        } else if file_type.is_file() || file_type.is_symlink() {
            if file_type.is_symlink() {
                let Ok(canonical_file) = path.canonicalize() else {
                    continue;
                };
                if !canonical_file.starts_with(canonical_root) {
                    continue;
                }
            }
            let metadata = fs::metadata(&path).map_err(workspace_io_error)?;
            if !metadata.is_file() {
                continue;
            }
            nodes.push(WorkspaceFileTreeNode {
                id: relative_path.clone(),
                name,
                path: relative_path,
                kind: WorkspaceFileTreeNodeKind::File,
                children: Vec::new(),
                size_bytes: Some(metadata.len()),
                modified_at: modified_at_millis(&metadata),
                is_ignored,
            });
        }
    }

    Ok(nodes)
}

fn stat_workspace_file(root: &Path, file_path: &str) -> Result<WorkspaceFileStat, CommandError> {
    let workspace_file = resolve_workspace_file(root, file_path)?;
    Ok(WorkspaceFileStat {
        file_path: file_path.to_string(),
        size_bytes: workspace_file.metadata.len(),
        modified_at: modified_at_millis(&workspace_file.metadata),
    })
}

fn write_workspace_file(
    root: &Path,
    file_path: &str,
    content: &str,
) -> Result<WorkspaceFileContent, CommandError> {
    let workspace_file = resolve_workspace_file(root, file_path)?;
    let content_bytes = content.as_bytes();
    if content_bytes.len() as u64 > MAX_TEXT_FILE_BYTES {
        return Err(
            workspace_validation_error("文件内容过大，无法写入。", file_path)
                .with_reason("fileContentTooLarge"),
        );
    }
    if content_bytes.contains(&0) {
        return Err(
            workspace_validation_error("不能写入二进制内容。", file_path)
                .with_reason("fileContentBinary"),
        );
    }

    let existing = fs::read(&workspace_file.absolute_path).map_err(workspace_io_error)?;
    if is_binary_bytes(&existing) {
        return Err(
            workspace_validation_error("二进制文件不可编辑。", file_path)
                .with_reason("fileIsBinary"),
        );
    }
    if existing.len() as u64 > MAX_TEXT_FILE_BYTES {
        return Err(
            workspace_validation_error("文件过大，不可编辑。", file_path)
                .with_reason("fileIsTooLarge"),
        );
    }

    fs::write(&workspace_file.absolute_path, content_bytes).map_err(workspace_io_error)?;
    read_workspace_file(root, file_path)
}

pub(super) struct WorkspaceFile {
    pub(super) absolute_path: PathBuf,
    pub(super) metadata: fs::Metadata,
}

pub(super) fn resolve_workspace_file(
    root: &Path,
    file_path: &str,
) -> Result<WorkspaceFile, CommandError> {
    let absolute_path = resolve_workspace_relative_path(root, file_path)?;
    // 跟随仓库内文件软链（如 CLAUDE.md -> AGENTS.md）；越界目标已在
    // resolve_workspace_relative_path 用 canonicalize 拒绝。
    let metadata = fs::metadata(&absolute_path).map_err(workspace_io_error)?;
    if !metadata.is_file() {
        return Err(
            workspace_validation_error("路径不是文件。", file_path).with_reason("pathNotFile")
        );
    }

    Ok(WorkspaceFile {
        absolute_path,
        metadata,
    })
}

pub(super) enum HeadFileRead {
    Content(String),
    Binary,
    TooLarge,
    /// 图片 / PDF：可预览字节，以及 ≤1MB 且 UTF-8 时保留的文本（SVG / ASCII PDF）。
    Preview {
        bytes: Vec<u8>,
        text: Option<String>,
    },
}

/// 读取某个 revision 下该路径的文件内容（HEAD / 提交 / 父提交），供单文件差异取原始
/// 与修改后内容使用。
pub(super) fn read_head_file(root: &Path, path: &str) -> Result<HeadFileRead, CommandError> {
    read_git_file(root, "HEAD", path)
}

pub(super) fn read_git_file(
    root: &Path,
    treeish: &str,
    path: &str,
) -> Result<HeadFileRead, CommandError> {
    validate_workspace_relative_path(path)?;
    let object_spec = format!("{treeish}:{path}");
    let size_output = match run_git(root, &["cat-file", "-s", &object_spec]) {
        Ok(output) => output,
        Err(_) => return Ok(HeadFileRead::Content(String::new())),
    };
    let size = size_output.trim().parse::<u64>().map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "Git blob 大小无法解析。",
        )
        .with_reason("gitBlobSizeUnparseable")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;
    if super::workspace_preview::preview_kind_from_path(path).is_some() {
        if size > super::workspace_preview::MAX_PREVIEW_FILE_BYTES {
            return Ok(HeadFileRead::TooLarge);
        }
        let bytes = run_git_bytes(root, &["show", &object_spec])?;
        let text = if size <= MAX_TEXT_FILE_BYTES && !is_binary_bytes(&bytes) {
            Some(String::from_utf8_lossy(&bytes).into_owned())
        } else {
            None
        };
        return Ok(HeadFileRead::Preview { bytes, text });
    }

    if size > MAX_TEXT_FILE_BYTES {
        return Ok(HeadFileRead::TooLarge);
    }

    let bytes = run_git_bytes(root, &["show", &object_spec])?;
    if is_binary_bytes(&bytes) {
        return Ok(HeadFileRead::Binary);
    }

    String::from_utf8(bytes)
        .map(HeadFileRead::Content)
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Git 输出不是 UTF-8。",
            )
            .with_reason("gitOutputNotUtf8")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })
}

pub(super) fn resolve_commit_hash(root: &Path, commit_hash: &str) -> Result<String, CommandError> {
    let commit_hash = commit_hash.trim();
    if commit_hash.is_empty()
        || commit_hash.len() > 64
        || !commit_hash
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    {
        return Err(
            workspace_validation_error("提交哈希格式无效。", commit_hash)
                .with_reason("commitHashInvalid"),
        );
    }

    let output = run_git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("{commit_hash}^{{commit}}"),
        ],
    )?;
    let resolved_hash = output.trim();
    if resolved_hash.is_empty() {
        return Err(
            workspace_validation_error("提交不存在。", commit_hash).with_reason("commitNotFound")
        );
    }

    Ok(resolved_hash.to_string())
}

pub(super) fn is_binary_bytes(bytes: &[u8]) -> bool {
    bytes.contains(&0) || std::str::from_utf8(bytes).is_err()
}

pub(super) fn run_git(root: &Path, args: &[&str]) -> Result<String, CommandError> {
    command::run_git(root, args).map_err(map_git_command_error)
}

pub(super) fn run_git_owned(root: &Path, args: &[String]) -> Result<String, CommandError> {
    let args = args.iter().map(String::as_str).collect::<Vec<_>>();
    run_git(root, &args)
}

pub(super) fn run_git_bytes(root: &Path, args: &[&str]) -> Result<Vec<u8>, CommandError> {
    command::run_git_bytes(root, args).map_err(map_git_command_error)
}

// 把 git/command adapter 的低层错误映射到 workspace 对外的 CommandError，保持
// ADR-0010 收敛前的 reason / message 契约：执行失败（spawn 失败或非零退出）走
// gitCommandFailed，输出非 UTF-8 走 gitOutputNotUtf8。adapter 的 command 字段
// 不回传前端，仅保留 message 作为 Cause 详情。镜像 git/worktree、git/status 的
// From<GitCommandError> 收敛方式；CommandError 是跨 feature 通用类型，故用局部
// 映射函数而非 impl From，避免给通用错误类型绑 git 专属转换。
pub(super) fn map_git_command_error(error: GitCommandError) -> CommandError {
    match error {
        GitCommandError::Failed { message, .. } => CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            format!("Git command failed: {message}"),
        )
        .with_reason("gitCommandFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", message.clone())),
        GitCommandError::OutputInvalid { message, .. } => CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            format!("Git output is not UTF-8: {message}"),
        )
        .with_reason("gitOutputNotUtf8")
        .with_detail(ErrorDetail::new("Cause").with_value("message", message.clone())),
    }
}

pub(super) fn workspace_persistence_error(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionPersistenceFailed,
        "工作区查询失败。",
    )
    .with_reason("workspaceQueryFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

pub(super) fn workspace_io_error(error: std::io::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionValidationFailed,
        "工作区文件读取失败。",
    )
    .with_reason("workspaceFileReadFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

pub(super) fn workspace_validation_error(message: &str, file_path: &str) -> CommandError {
    CommandError::new(CommandErrorCode::AgentSessionValidationFailed, message).with_detail(
        ErrorDetail::new("WorkspacePath").with_value("filePath", file_path.to_string()),
    )
}

fn file_name_from_path(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string())
}

fn file_metadata_signature(root: &Path, path: &str) -> String {
    resolve_workspace_file(root, path)
        .map(|metadata| {
            format!(
                "{}:{}",
                metadata.metadata.len(),
                modified_at_millis(&metadata.metadata).unwrap_or_default()
            )
        })
        .unwrap_or_else(|_| "missing".to_string())
}

pub(super) fn modified_at_millis(metadata: &fs::Metadata) -> Option<i64> {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
}

fn compare_tree_nodes(left: &WorkspaceFileTreeNode, right: &WorkspaceFileTreeNode) -> Ordering {
    match (&left.kind, &right.kind) {
        (WorkspaceFileTreeNodeKind::Directory, WorkspaceFileTreeNodeKind::File) => Ordering::Less,
        (WorkspaceFileTreeNodeKind::File, WorkspaceFileTreeNodeKind::Directory) => {
            Ordering::Greater
        }
        _ => left.name.to_lowercase().cmp(&right.name.to_lowercase()),
    }
}

pub(super) fn hash_string(value: &str) -> String {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

pub(super) fn language_from_path(path: &str) -> Option<String> {
    // 返回 Monaco / VS Code language id；前端只读查看器据此启用语法高亮。
    // 扩展名大小写不敏感；无匹配时返回 None，Monaco 退化为纯文本。
    let path = Path::new(path);
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    match file_name.as_str() {
        "dockerfile" | "containerfile" => return Some("dockerfile".to_string()),
        _ => {}
    }
    if file_name.starts_with("dockerfile.") || file_name.starts_with("containerfile.") {
        return Some("dockerfile".to_string());
    }

    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())?;

    match extension.as_str() {
        "bat" | "cmd" => Some("bat".to_string()),
        "bicep" => Some("bicep".to_string()),
        "c" | "h" => Some("c".to_string()),
        "cake" | "cs" | "csx" => Some("csharp".to_string()),
        "cc" | "cpp" | "cxx" | "c++" | "hh" | "hpp" | "hxx" | "h++" => Some("cpp".to_string()),
        "clj" | "cljc" | "cljs" | "edn" => Some("clojure".to_string()),
        "coffee" => Some("coffeescript".to_string()),
        "conf" | "cfg" | "gitconfig" | "ini" | "properties" | "toml" => Some("ini".to_string()),
        "cshtml" | "razor" => Some("razor".to_string()),
        "css" => Some("css".to_string()),
        "dart" => Some("dart".to_string()),
        "dockerfile" => Some("dockerfile".to_string()),
        "ex" | "exs" => Some("elixir".to_string()),
        "fs" | "fsi" | "fsx" | "fsscript" => Some("fsharp".to_string()),
        "go" => Some("go".to_string()),
        "gql" | "graphql" => Some("graphql".to_string()),
        "handlebars" | "hbs" => Some("handlebars".to_string()),
        "hcl" | "tf" | "tfvars" => Some("hcl".to_string()),
        "htm" | "html" | "astro" | "svelte" | "vue" => Some("html".to_string()),
        "jade" | "pug" => Some("pug".to_string()),
        "java" => Some("java".to_string()),
        "jl" => Some("julia".to_string()),
        "js" | "cjs" | "jsx" | "mjs" => Some("javascript".to_string()),
        "json" | "jsonc" => Some("json".to_string()),
        "kt" | "kts" => Some("kotlin".to_string()),
        "less" => Some("less".to_string()),
        "lua" => Some("lua".to_string()),
        "m" | "mm" => Some("objective-c".to_string()),
        "markdown" | "md" => Some("markdown".to_string()),
        "mdx" => Some("mdx".to_string()),
        "perl" | "pl" | "pm" => Some("perl".to_string()),
        "php" => Some("php".to_string()),
        "prisma" => Some("prisma".to_string()),
        "proto" => Some("proto".to_string()),
        "ps1" | "psd1" | "psm1" => Some("powershell".to_string()),
        "py" | "pyi" | "pyw" => Some("python".to_string()),
        "r" | "rmd" => Some("r".to_string()),
        "rb" => Some("ruby".to_string()),
        "rs" => Some("rust".to_string()),
        "sass" | "scss" => Some("scss".to_string()),
        "sbt" | "sc" | "scala" => Some("scala".to_string()),
        "sh" | "bash" | "fish" | "ksh" | "zsh" => Some("shell".to_string()),
        "sol" => Some("sol".to_string()),
        "sql" => Some("sql".to_string()),
        "sv" | "svh" => Some("systemverilog".to_string()),
        "svg" | "xml" | "xsl" | "xslt" | "plist" => Some("xml".to_string()),
        "swift" => Some("swift".to_string()),
        "ts" | "cts" | "mts" | "tsx" => Some("typescript".to_string()),
        "tsp" => Some("typespec".to_string()),
        "twig" => Some("twig".to_string()),
        "v" | "vh" => Some("verilog".to_string()),
        "vb" => Some("vb".to_string()),
        "wgsl" => Some("wgsl".to_string()),
        "yaml" | "yml" => Some("yaml".to_string()),
        _ => None,
    }
}

#[cfg(test)]
// 同 feature 的 workspace_diff 单测复用这里的临时 git 仓库助手。
pub(super) mod tests {
    use super::super::workspace_commit_history::DEFAULT_COMMIT_HISTORY_LIMIT;
    use super::*;
    use crate::db::agent_session_repository::AgentSessionRepository;
    use crate::db::migrations::MigrationRunner;
    use crate::db::project_repository::ProjectRepository;
    use rusqlite::params;
    use std::fs;
    use std::process::Command;

    #[test]
    fn language_from_path_maps_supported_extensions() {
        // 返回的 language id 与 Monaco / VS Code 内核一致（prisma 由前端注册）。
        assert_eq!(language_from_path("main.c"), Some("c".to_string()));
        assert_eq!(language_from_path("include/util.h"), Some("c".to_string()));
        assert_eq!(language_from_path("main.cpp"), Some("cpp".to_string()));
        assert_eq!(language_from_path("lib.cxx"), Some("cpp".to_string()));
        assert_eq!(
            language_from_path("App.mm"),
            Some("objective-c".to_string())
        );
        assert_eq!(
            language_from_path("ViewController.m"),
            Some("objective-c".to_string())
        );
        assert_eq!(language_from_path("schema.sql"), Some("sql".to_string()));
        assert_eq!(
            language_from_path("schema.prisma"),
            Some("prisma".to_string())
        );
        assert_eq!(language_from_path("Main.cs"), Some("csharp".to_string()));
        assert_eq!(language_from_path("script.sh"), Some("shell".to_string()));
        assert_eq!(language_from_path("deploy.bash"), Some("shell".to_string()));
        assert_eq!(
            language_from_path("Dockerfile"),
            Some("dockerfile".to_string())
        );
        assert_eq!(
            language_from_path("Dockerfile.prod"),
            Some("dockerfile".to_string()),
        );
        assert_eq!(language_from_path("main.py"), Some("python".to_string()));
        assert_eq!(language_from_path("App.java"), Some("java".to_string()));
        assert_eq!(language_from_path("main.go"), Some("go".to_string()));
        assert_eq!(
            language_from_path("ContentView.swift"),
            Some("swift".to_string()),
        );
        assert_eq!(language_from_path("Lib.kt"), Some("kotlin".to_string()));
        assert_eq!(
            language_from_path("build.gradle.kts"),
            Some("kotlin".to_string()),
        );
        assert_eq!(language_from_path("pom.xml"), Some("xml".to_string()));
        assert_eq!(language_from_path("index.php"), Some("php".to_string()));
        assert_eq!(language_from_path("app.rb"), Some("ruby".to_string()));
        assert_eq!(
            language_from_path("query.graphql"),
            Some("graphql".to_string())
        );
        assert_eq!(language_from_path("main.proto"), Some("proto".to_string()));
        assert_eq!(language_from_path("main.tf"), Some("hcl".to_string()));
        assert_eq!(language_from_path("styles.scss"), Some("scss".to_string()));
        assert_eq!(
            language_from_path("Component.jsx"),
            Some("javascript".to_string())
        );
        assert_eq!(
            language_from_path("mod.mts"),
            Some("typescript".to_string())
        );
        assert_eq!(language_from_path("Main.SQL"), Some("sql".to_string()));

        // 已有映射回归
        assert_eq!(language_from_path("main.rs"), Some("rust".to_string()));
        assert_eq!(language_from_path("a.ts"), Some("typescript".to_string()),);
        assert_eq!(language_from_path("a.tsx"), Some("typescript".to_string()),);
        assert_eq!(language_from_path("a.js"), Some("javascript".to_string()),);
        assert_eq!(language_from_path("a.json"), Some("json".to_string()));
        assert_eq!(language_from_path("a.yaml"), Some("yaml".to_string()));
        assert_eq!(language_from_path("a.yml"), Some("yaml".to_string()));

        // 未识别扩展名 / 无扩展名 → None，Monaco 退化为纯文本
        assert_eq!(language_from_path("README.txt"), None);
        assert_eq!(language_from_path("Makefile"), None);
    }

    #[test]
    fn safe_relative_path_rejects_absolute_and_parent_segments() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();

        assert!(resolve_workspace_relative_path(root, "/etc/passwd").is_err());
        assert!(resolve_workspace_relative_path(root, "../outside.txt").is_err());
        assert!(resolve_workspace_relative_path(root, "nested/../../outside.txt").is_err());
    }

    #[test]
    fn safe_relative_path_allows_files_inside_workspace() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::create_dir_all(root.join("src")).expect("create src");
        fs::write(root.join("src/main.rs"), "fn main() {}\n").expect("write file");

        let resolved = resolve_workspace_relative_path(root, "src/main.rs").expect("resolve");

        assert_eq!(resolved, root.join("src/main.rs"));
    }

    #[cfg(unix)]
    #[test]
    fn file_tree_includes_directory_symlink_children_inside_workspace() {
        // 复现：.claude/skills/<skill> 常是指向仓库内 .agents/skills 的目录软链；
        // 按层展开后应能列出软链目录下的文件。
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::create_dir_all(root.join(".agents/skills/eos-ontology")).expect("create target");
        fs::write(
            root.join(".agents/skills/eos-ontology/SKILL.md"),
            "# skill\n",
        )
        .expect("write skill");
        fs::create_dir_all(root.join(".claude/skills")).expect("create skills dir");
        std::os::unix::fs::symlink(
            root.join(".agents/skills/eos-ontology"),
            root.join(".claude/skills/eos-ontology"),
        )
        .expect("symlink skill dir");

        let tree = read_workspace_file_tree(root, None).expect("read file tree");
        let claude = tree
            .nodes
            .iter()
            .find(|node| node.name == ".claude")
            .expect(".claude directory");
        assert!(claude.children.is_empty(), "root listing is one level");
        let skills_listing =
            read_workspace_file_tree(root, Some(".claude/skills")).expect("list skills");
        let linked = skills_listing
            .nodes
            .iter()
            .find(|node| node.name == "eos-ontology")
            .expect("symlinked skill directory should appear");
        assert_eq!(linked.kind, WorkspaceFileTreeNodeKind::Directory);
        let linked_listing = read_workspace_file_tree(root, Some(".claude/skills/eos-ontology"))
            .expect("list symlink dir");
        assert!(
            linked_listing
                .nodes
                .iter()
                .any(|node| node.name == "SKILL.md" && node.kind == WorkspaceFileTreeNodeKind::File),
            "expected SKILL.md under directory symlink, got {:?}",
            linked_listing.nodes
        );
    }

    #[test]
    fn file_tree_lists_only_immediate_children() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::create_dir_all(root.join("src/nested")).expect("create nested");
        fs::write(root.join("README.md"), "hello\n").expect("write readme");
        fs::write(root.join("src/main.rs"), "fn main() {}\n").expect("write main");
        fs::write(root.join("src/nested/lib.rs"), "pub fn lib() {}\n").expect("write lib");

        let tree = read_workspace_file_tree(root, None).expect("read root");
        let names: Vec<&str> = tree.nodes.iter().map(|node| node.name.as_str()).collect();
        assert!(names.contains(&"README.md"));
        assert!(names.contains(&"src"));
        assert!(!names.contains(&"main.rs"));
        let src = tree
            .nodes
            .iter()
            .find(|node| node.name == "src")
            .expect("src");
        assert_eq!(src.kind, WorkspaceFileTreeNodeKind::Directory);
        assert!(src.children.is_empty());

        let src_listing = read_workspace_file_tree(root, Some("src")).expect("read src");
        let src_names: Vec<&str> = src_listing
            .nodes
            .iter()
            .map(|node| node.name.as_str())
            .collect();
        assert!(src_names.contains(&"main.rs"));
        assert!(src_names.contains(&"nested"));
        assert!(!src_names.contains(&"lib.rs"));
    }

    #[test]
    fn file_tree_rejects_file_as_directory_path() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::write(root.join("README.md"), "hello\n").expect("write readme");
        let err = read_workspace_file_tree(root, Some("README.md")).expect_err("file path");
        assert_eq!(err.reason.as_deref(), Some("fileTreeReadFailed"));
    }

    #[cfg(unix)]
    #[test]
    fn file_tree_includes_in_workspace_file_symlink() {
        // 复现：CLAUDE.md -> AGENTS.md 这类仓库内文件软链应出现在 code 文件树。
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::write(root.join("AGENTS.md"), "# agents\n").expect("write agents");
        std::os::unix::fs::symlink("AGENTS.md", root.join("CLAUDE.md")).expect("symlink claude");

        let tree = read_workspace_file_tree(root, None).expect("read file tree");
        let claude = tree
            .nodes
            .iter()
            .find(|node| node.name == "CLAUDE.md")
            .expect("in-workspace file symlink should appear");
        assert_eq!(claude.kind, WorkspaceFileTreeNodeKind::File);
        assert_eq!(claude.path, "CLAUDE.md");
    }

    #[cfg(unix)]
    #[test]
    fn read_file_through_in_workspace_file_symlink() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::write(root.join("AGENTS.md"), "# agents\n").expect("write agents");
        std::os::unix::fs::symlink("AGENTS.md", root.join("CLAUDE.md")).expect("symlink claude");

        let content =
            read_workspace_file(root, "CLAUDE.md").expect("read through in-workspace file symlink");
        assert_eq!(content.content, "# agents\n");
        assert!(!content.is_binary);
    }

    #[cfg(unix)]
    #[test]
    fn file_tree_skips_file_symlink_escaping_workspace() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path().join("workspace");
        let outside = temp_dir.path().join("secret.txt");
        fs::create_dir_all(&root).expect("create root");
        fs::write(&outside, "secret").expect("write outside");
        std::os::unix::fs::symlink(&outside, root.join("CLAUDE.md")).expect("symlink");

        let tree = read_workspace_file_tree(&root, None).expect("read file tree");
        assert!(
            tree.nodes.iter().all(|node| node.name != "CLAUDE.md"),
            "escaping file symlink must not appear in file tree, got {:?}",
            tree.nodes
        );
    }

    #[cfg(unix)]
    #[test]
    fn read_file_rejects_escaping_file_symlink() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path().join("workspace");
        let outside = temp_dir.path().join("secret.txt");
        fs::create_dir_all(&root).expect("create root");
        fs::write(&outside, "secret").expect("write outside");
        std::os::unix::fs::symlink(&outside, root.join("CLAUDE.md")).expect("symlink");

        let err = read_workspace_file(&root, "CLAUDE.md").expect_err("escape read");
        assert_eq!(err.reason.as_deref(), Some("filePathOutsideRepo"));
    }

    #[test]
    fn stat_workspace_file_returns_size_and_mtime_without_reading_content() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::write(root.join("note.txt"), "hello").expect("write file");

        let stat = stat_workspace_file(root, "note.txt").expect("stat file");

        assert_eq!(stat.file_path, "note.txt");
        assert_eq!(stat.size_bytes, 5);
        assert!(stat.modified_at.is_some());
        assert_eq!(
            format!(
                "{}:{}",
                stat.size_bytes,
                stat.modified_at.unwrap_or_default()
            ),
            file_metadata_signature(root, "note.txt")
        );
    }

    #[test]
    fn stat_workspace_file_missing_path_matches_read_error_category() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();

        let stat_err = stat_workspace_file(root, "missing.txt").expect_err("missing stat");
        let read_err = read_workspace_file(root, "missing.txt").expect_err("missing read");

        assert_eq!(stat_err.code, read_err.code);
        assert_eq!(stat_err.reason, read_err.reason);
    }

    #[test]
    fn write_workspace_file_overwrites_utf8_text_and_returns_metadata() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::write(root.join("note.txt"), "hello\n").expect("seed file");

        let written = write_workspace_file(root, "note.txt", "hello world\n").expect("write");

        assert_eq!(written.file_path, "note.txt");
        assert_eq!(written.content, "hello world\n");
        assert_eq!(written.size_bytes, "hello world\n".len() as u64);
        assert!(!written.is_binary);
        assert!(!written.is_too_large);
        assert!(written.modified_at.is_some());
        assert_eq!(
            fs::read_to_string(root.join("note.txt")).expect("read disk"),
            "hello world\n"
        );
    }

    #[test]
    fn write_workspace_file_rejects_path_escape_like_read() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::write(root.join("note.txt"), "hello\n").expect("seed file");

        let write_err =
            write_workspace_file(root, "../outside.txt", "x").expect_err("escape write");
        let read_err = read_workspace_file(root, "../outside.txt").expect_err("escape read");

        assert_eq!(write_err.code, read_err.code);
        assert_eq!(write_err.reason, read_err.reason);
    }

    #[test]
    fn write_workspace_file_rejects_binary_target_and_nul_content() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::write(root.join("payload.bin"), b"hello\0world\n").expect("seed binary");
        fs::write(root.join("note.txt"), "hello\n").expect("seed text");

        let binary_err =
            write_workspace_file(root, "payload.bin", "text").expect_err("binary write");
        assert_eq!(binary_err.reason.as_deref(), Some("fileIsBinary"));

        let nul_err = write_workspace_file(root, "note.txt", "has\0nul").expect_err("nul content");
        assert_eq!(nul_err.reason.as_deref(), Some("fileContentBinary"));
    }

    #[test]
    fn write_workspace_file_rejects_oversized_content() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::write(root.join("note.txt"), "hello\n").expect("seed file");
        let oversized = "a".repeat((MAX_TEXT_FILE_BYTES + 1) as usize);

        let err = write_workspace_file(root, "note.txt", &oversized).expect_err("too large");
        assert_eq!(err.reason.as_deref(), Some("fileContentTooLarge"));
        assert_eq!(
            fs::read_to_string(root.join("note.txt")).expect("unchanged"),
            "hello\n"
        );
    }

    #[cfg(unix)]
    #[test]
    fn read_file_through_in_workspace_directory_symlink() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        fs::create_dir_all(root.join(".agents/skills/eos-ontology")).expect("create target");
        fs::write(
            root.join(".agents/skills/eos-ontology/SKILL.md"),
            "# skill body\n",
        )
        .expect("write skill");
        fs::create_dir_all(root.join(".claude/skills")).expect("create skills dir");
        std::os::unix::fs::symlink(
            root.join(".agents/skills/eos-ontology"),
            root.join(".claude/skills/eos-ontology"),
        )
        .expect("symlink skill dir");

        let content = read_workspace_file(root, ".claude/skills/eos-ontology/SKILL.md")
            .expect("read through directory symlink");
        assert!(
            content.content.contains("skill body"),
            "got {:?}",
            content.content
        );
        assert!(!content.is_binary);
    }

    #[cfg(unix)]
    #[test]
    fn file_tree_skips_directory_symlink_escaping_workspace() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path().join("workspace");
        let outside = temp_dir.path().join("outside");
        fs::create_dir_all(&root).expect("create root");
        fs::create_dir_all(&outside).expect("create outside");
        fs::write(outside.join("secret.txt"), "secret").expect("write outside");
        std::os::unix::fs::symlink(&outside, root.join("linked")).expect("symlink");

        let tree = read_workspace_file_tree(&root, None).expect("read file tree");
        assert!(
            tree.nodes.iter().all(|node| node.name != "linked"),
            "escaping directory symlink must not appear in file tree, got {:?}",
            tree.nodes
        );
    }

    #[cfg(unix)]
    #[test]
    fn safe_relative_path_rejects_symlink_escape() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path().join("workspace");
        let outside = temp_dir.path().join("outside");
        fs::create_dir_all(&root).expect("create root");
        fs::create_dir_all(&outside).expect("create outside");
        fs::write(outside.join("secret.txt"), "secret").expect("write outside");
        std::os::unix::fs::symlink(&outside, root.join("linked")).expect("symlink");

        let result = resolve_workspace_relative_path(&root, "linked/secret.txt");

        assert!(result.is_err());
    }

    #[cfg(unix)]
    #[test]
    fn changes_do_not_read_untracked_symlink_target_outside_workspace() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path().join("workspace");
        let outside = temp_dir.path().join("outside.txt");
        fs::create_dir_all(&root).expect("create root");
        init_git_repo(&root);
        fs::write(&outside, "one\ntwo\nthree\n").expect("write outside");
        std::os::unix::fs::symlink(&outside, root.join("linked.txt")).expect("symlink");

        let changes = read_workspace_changes(&root).expect("read changes");
        let linked = changes
            .files
            .iter()
            .find(|file| file.file_path == "linked.txt")
            .expect("linked change");

        assert_eq!(linked.additions, 0);
        assert_eq!(linked.deletions, 0);
        assert_ne!(
            linked.metadata_signature,
            file_metadata_signature_for_test(&outside)
        );
    }

    #[test]
    fn changes_expand_untracked_directory_into_leaf_files() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        fs::write(root.join("tracked.txt"), "base\n").expect("write tracked");
        git(root, &["add", "tracked.txt"]);
        git(root, &["commit", "-m", "base"]);
        fs::create_dir_all(root.join("newdir/sub")).expect("create nested dir");
        fs::write(root.join("newdir/a.txt"), "a\n").expect("write a");
        fs::write(root.join("newdir/sub/b.txt"), "b\n").expect("write b");

        let changes = read_workspace_changes(root).expect("read changes");
        let paths: Vec<&str> = changes
            .files
            .iter()
            .map(|file| file.file_path.as_str())
            .collect();

        assert!(
            paths.iter().any(|path| *path == "newdir/a.txt"),
            "expected leaf file newdir/a.txt, got {paths:?}"
        );
        assert!(
            paths.iter().any(|path| *path == "newdir/sub/b.txt"),
            "expected nested leaf file newdir/sub/b.txt, got {paths:?}"
        );
        assert!(
            !paths
                .iter()
                .any(|path| *path == "newdir" || *path == "newdir/"),
            "untracked directory should not appear as a collapsed entry, got {paths:?}"
        );

        let leaf = changes
            .files
            .iter()
            .find(|file| file.file_path == "newdir/sub/b.txt")
            .expect("leaf change");
        assert_eq!(leaf.kind, WorkspaceChangeKind::Untracked);
    }

    #[test]
    fn changes_mark_untracked_nul_file_as_binary() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        fs::write(root.join("payload.bin"), b"hello\0world\n").expect("write binary");

        let changes = read_workspace_changes(root).expect("read changes");
        let binary = changes
            .files
            .iter()
            .find(|file| file.file_path == "payload.bin")
            .expect("binary change");

        assert!(binary.is_binary);
        assert_eq!(binary.additions, 0);
        assert_eq!(binary.deletions, 0);
    }

    #[test]
    fn parse_numstat_records_reads_nul_delimited_paths_and_binary_markers() {
        let stats = parse_numstat_records(b"3\t1\tsrc/a b.ts\x00-\t-\tlogo.png\x00");

        assert_eq!(stats.get("src/a b.ts").copied(), Some((3, 1, false)));
        assert_eq!(stats.get("logo.png").copied(), Some((0, 0, true)));
    }

    #[test]
    fn changes_report_numstat_in_one_batch_call() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        fs::write(root.join("modified.txt"), "one\ntwo\n").expect("write modified");
        fs::create_dir_all(root.join("nested dir")).expect("create nested dir");
        fs::write(root.join("nested dir/spaced name.txt"), "a\nb\n").expect("write spaced");
        fs::write(root.join("renamed-old.txt"), "r1\nr2\n").expect("write rename source");
        git(root, &["add", "."]);
        git(root, &["commit", "-m", "base"]);

        fs::write(root.join("modified.txt"), "one\ntwo\nthree\nfour\n").expect("modify");
        fs::write(root.join("nested dir/spaced name.txt"), "a\nb\nc\n").expect("modify spaced");
        fs::write(root.join("staged.txt"), "s1\ns2\n").expect("write staged");
        git(root, &["add", "staged.txt"]);
        git(root, &["mv", "renamed-old.txt", "renamed-new.txt"]);
        fs::write(root.join("untracked.txt"), "u1\nu2\nu3\n").expect("write untracked");

        let changes = read_workspace_changes(root).expect("read changes");
        let stat_for = |path: &str| {
            let file = changes
                .files
                .iter()
                .find(|file| file.file_path == path)
                .unwrap_or_else(|| panic!("missing change for {path}"));
            (file.additions, file.deletions, file.is_binary)
        };

        assert_eq!(stat_for("modified.txt"), (2, 0, false));
        assert_eq!(stat_for("nested dir/spaced name.txt"), (1, 0, false));
        assert_eq!(stat_for("staged.txt"), (2, 0, false));
        // 重命名与逐文件查询语义一致：按新路径整体计为新增，不摊到旧路径。
        assert_eq!(stat_for("renamed-new.txt"), (2, 0, false));
        // 未跟踪文件不在 `git diff` 里，回退成「读文件数行」。
        assert_eq!(stat_for("untracked.txt"), (3, 0, false));
    }

    #[test]
    fn commit_history_reads_trimmed_author_email_and_omits_blank_email() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);

        let commit_with_email = |message: &str, name: &str, email: &str| {
            let output = Command::new("git")
                .args(["commit", "--allow-empty", "-m", message])
                .current_dir(root)
                .env("GIT_AUTHOR_NAME", name)
                .env("GIT_AUTHOR_EMAIL", email)
                .env("GIT_COMMITTER_NAME", name)
                .env("GIT_COMMITTER_EMAIL", "committer@example.com")
                .output()
                .expect("run git commit");
            assert!(
                output.status.success(),
                "git commit failed: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        };

        commit_with_email("blank email commit", "Alice", "   ");
        commit_with_email("valid email commit", "Alice", " alice@example.com ");

        let history =
            read_workspace_commit_history(root, None, None, None).expect("read commit history");
        assert_eq!(history.commits.len(), 2);
        assert_eq!(history.commits[0].message, "valid email commit");
        assert_eq!(
            history.commits[0].author_email.as_deref(),
            Some("alice@example.com")
        );
        let valid_json = serde_json::to_value(&history.commits[0]).expect("serialize valid commit");
        assert_eq!(
            valid_json.get("authorEmail").and_then(|v| v.as_str()),
            Some("alice@example.com")
        );

        assert_eq!(history.commits[1].message, "blank email commit");
        assert_eq!(history.commits[1].author_email, None);
        let blank_json = serde_json::to_value(&history.commits[1]).expect("serialize blank commit");
        assert!(
            blank_json.get("authorEmail").is_none(),
            "blank authorEmail must be omitted from JSON: {blank_json}"
        );
    }

    #[test]
    fn commit_history_lists_recent_commits_in_non_worktree_branch() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        fs::write(root.join("base.txt"), "base\n").expect("write base");
        git(root, &["add", "base.txt"]);
        git(root, &["commit", "-m", "base"]);
        git(root, &["branch", "-M", "main"]);
        git(root, &["checkout", "-b", "feature"]);
        fs::write(root.join("feature.txt"), "one\n").expect("write feature");
        git(root, &["add", "feature.txt"]);
        git(root, &["commit", "-m", "feature one"]);
        fs::write(root.join("feature.txt"), "one\ntwo\n").expect("modify feature");
        git(root, &["add", "feature.txt"]);
        git(root, &["commit", "-m", "feature two"]);

        let history =
            read_workspace_commit_history(root, None, None, None).expect("read commit history");

        // 非 work tree 不再用 base..HEAD 过滤：返回最近 50 条全历史（base + 2 条
        // feature，共 3 条），顺序为 date-order（新→旧）。
        assert!(!history.is_worktree);
        assert_eq!(history.commits.len(), 3);
        assert_eq!(history.commits[0].message, "feature two");
        assert_eq!(history.commits[1].message, "feature one");
        assert_eq!(history.commits[2].message, "base");
        // 该测试仓库无 upstream，所有提交视为本地未 push。
        for commit in &history.commits {
            assert!(!commit.is_pushed);
            assert!(commit.pushed_to.is_none());
        }
        // feature one 引入 feature.txt，status 仍可正确解析。
        let feature_one = &history.commits[1];
        assert_eq!(feature_one.files[0].status, "A");
        assert_eq!(feature_one.files[0].file_path, "feature.txt");
    }

    #[test]
    fn commit_history_marks_local_upstream_commits_as_pushed() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        fs::write(root.join("base.txt"), "base\n").expect("write base");
        git(root, &["add", "base.txt"]);
        git(root, &["commit", "-m", "base"]);
        git(root, &["branch", "-M", "base-for-session"]);
        git(root, &["checkout", "-b", "session-worktree"]);
        // 用本地分支模拟 upstream：base-for-session 当前指向 base commit。
        git(root, &["branch", "--set-upstream-to=base-for-session"]);
        fs::write(root.join("session.txt"), "session\n").expect("write session");
        git(root, &["add", "session.txt"]);
        git(root, &["commit", "-m", "session change"]);

        let history =
            read_workspace_commit_history(root, None, None, None).expect("read commit history");

        // 非 work tree 不再过滤 base，返回最近 50 条全历史（base + session change）。
        assert_eq!(history.commits.len(), 2);
        assert_eq!(history.commits[0].message, "session change");
        assert_eq!(history.commits[1].message, "base");

        // base commit 是 upstream (base-for-session) 的祖先 → 已 push；
        // session change 在 upstream 之外 → 未 push。
        assert!(!history.commits[0].is_pushed);
        assert!(history.commits[0].pushed_to.is_none());
        assert!(history.commits[1].is_pushed);
        assert_eq!(
            history.commits[1].pushed_to.as_deref(),
            Some("base-for-session")
        );
    }

    #[test]
    fn commit_history_defaults_to_first_page_of_fifty_with_has_more() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        for index in 0..(DEFAULT_COMMIT_HISTORY_LIMIT + 2) {
            let file_name = format!("file{index}.txt");
            fs::write(root.join(&file_name), format!("content {index}\n")).expect("write file");
            git(root, &["add", &file_name]);
            git(root, &["commit", "-m", &format!("commit {index}")]);
        }

        // 缺省 limit/offset ≡ 首页 50 条；满页则 has_more=true。
        let history =
            read_workspace_commit_history(root, None, None, None).expect("read commit history");

        assert_eq!(history.commits.len(), DEFAULT_COMMIT_HISTORY_LIMIT);
        assert!(history.has_more);
        // 最新提交排在最前。
        assert_eq!(
            history.commits[0].message,
            format!("commit {}", DEFAULT_COMMIT_HISTORY_LIMIT + 1)
        );
    }

    #[test]
    fn commit_history_offset_returns_next_page() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        for index in 0..(DEFAULT_COMMIT_HISTORY_LIMIT + 2) {
            let file_name = format!("file{index}.txt");
            fs::write(root.join(&file_name), format!("content {index}\n")).expect("write file");
            git(root, &["add", &file_name]);
            git(root, &["commit", "-m", &format!("commit {index}")]);
        }

        let page2 = read_workspace_commit_history(
            root,
            None,
            Some(DEFAULT_COMMIT_HISTORY_LIMIT),
            Some(DEFAULT_COMMIT_HISTORY_LIMIT),
        )
        .expect("read commit history page 2");

        assert_eq!(page2.commits.len(), 2);
        assert!(!page2.has_more);
        // date-order 新→旧：第 51 条是 commit 1，第 52 条是 commit 0。
        assert_eq!(page2.commits[0].message, "commit 1");
        assert_eq!(page2.commits[1].message, "commit 0");
    }

    #[test]
    fn commit_history_has_more_false_when_page_not_full() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        for index in 0..3 {
            let file_name = format!("file{index}.txt");
            fs::write(root.join(&file_name), format!("content {index}\n")).expect("write file");
            git(root, &["add", &file_name]);
            git(root, &["commit", "-m", &format!("commit {index}")]);
        }

        let history = read_workspace_commit_history(root, None, Some(50), Some(0))
            .expect("read commit history");

        assert_eq!(history.commits.len(), 3);
        assert!(!history.has_more);
    }

    #[test]
    fn commit_history_allows_limit_above_default_for_window_refresh() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        for index in 0..12 {
            let file_name = format!("file{index}.txt");
            fs::write(root.join(&file_name), format!("content {index}\n")).expect("write file");
            git(root, &["add", &file_name]);
            git(root, &["commit", "-m", &format!("commit {index}")]);
        }

        // 已加载 100 条时整窗刷新会传 limit>50；本仓库只有 12 条。
        let history = read_workspace_commit_history(root, None, Some(100), Some(0))
            .expect("read commit history");

        assert_eq!(history.commits.len(), 12);
        assert!(!history.has_more);
        assert_eq!(history.commits[0].message, "commit 11");
    }

    #[test]
    fn commit_history_marks_origin_remote_pushed_commits() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        fs::write(root.join("base.txt"), "base\n").expect("write base");
        git(root, &["add", "base.txt"]);
        git(root, &["commit", "-m", "base"]);
        git(root, &["branch", "-M", "main"]);
        git(root, &["checkout", "-b", "dev"]);
        fs::write(root.join("a.txt"), "a\n").expect("write a");
        git(root, &["add", "a.txt"]);
        git(root, &["commit", "-m", "pushed commit"]);
        let pushed_hash = run_git(root, &["rev-parse", "HEAD"]).expect("read pushed head");
        let pushed_hash = pushed_hash.trim();

        // 构造本地领先的一个未 push commit。
        fs::write(root.join("b.txt"), "b\n").expect("write b");
        git(root, &["add", "b.txt"]);
        git(root, &["commit", "-m", "local commit"]);

        // 模拟远端 origin/dev 指向 pushed commit（等价于已 push 到 origin/dev），
        // 并把本地 dev 分支跟踪该远端 ref。先加一个 origin remote（git 校验
        // branch.<name>.remote 时要求 remote 存在），再 update-ref 写入远端 ref，
        // 最后配置 branch.dev.remote/merge 让 `@{upstream}` 解析为 origin/dev。
        git(
            root,
            &["remote", "add", "origin", "https://example.com/fake.git"],
        );
        git(
            root,
            &["update-ref", "refs/remotes/origin/dev", pushed_hash],
        );
        git(root, &["config", "branch.dev.remote", "origin"]);
        git(root, &["config", "branch.dev.merge", "refs/heads/dev"]);

        let history =
            read_workspace_commit_history(root, None, None, None).expect("read commit history");

        // 非 work tree 的 dev 分支：返回最近 50 条全历史（base + pushed + local = 3）。
        assert_eq!(history.commits.len(), 3);
        assert_eq!(history.commits[0].message, "local commit");
        assert_eq!(history.commits[1].message, "pushed commit");
        assert_eq!(history.commits[2].message, "base");

        // local commit 未 push（蓝色），pushed commit 与 base 已 push（紫色 +
        // origin/dev tag）。
        assert!(!history.commits[0].is_pushed);
        assert!(history.commits[0].pushed_to.is_none());
        assert!(history.commits[1].is_pushed);
        assert_eq!(history.commits[1].pushed_to.as_deref(), Some("origin/dev"));
        assert!(history.commits[2].is_pushed);
        assert_eq!(history.commits[2].pushed_to.as_deref(), Some("origin/dev"));
    }

    #[test]
    fn marks_remote_tracking_commits_pushed_without_upstream_name() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        fs::write(root.join("base.txt"), "base\n").expect("write base");
        git(root, &["add", "base.txt"]);
        git(root, &["commit", "-m", "tracked earlier"]);
        git(root, &["branch", "-M", "main"]);
        let earlier_hash = run_git(root, &["rev-parse", "HEAD"]).expect("read earlier head");
        let earlier_hash = earlier_hash.trim();

        // 远端跟踪分支包含更早的提交，但当前分支不设置 upstream。
        git(
            root,
            &["remote", "add", "origin", "https://example.com/fake.git"],
        );
        git(
            root,
            &["update-ref", "refs/remotes/origin/master", earlier_hash],
        );

        fs::write(root.join("local.txt"), "local\n").expect("write local");
        git(root, &["add", "local.txt"]);
        git(root, &["commit", "-m", "untracked newer"]);

        let history =
            read_workspace_commit_history(root, None, None, None).expect("read commit history");

        assert!(!history.is_worktree);
        assert_eq!(history.commits.len(), 2);
        assert_eq!(history.commits[0].message, "untracked newer");
        assert_eq!(history.commits[1].message, "tracked earlier");
        // 不在任何远端跟踪分支上：未推送，且没有远端名。
        assert!(!history.commits[0].is_pushed);
        assert!(history.commits[0].pushed_to.is_none());
        // 已在远端跟踪分支上：已推送，但不填远端名。
        assert!(history.commits[1].is_pushed);
        assert!(history.commits[1].pushed_to.is_none());
    }

    #[test]
    fn keeps_upstream_name_when_commit_is_only_on_another_remote() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        fs::write(root.join("base.txt"), "base\n").expect("write base");
        git(root, &["add", "base.txt"]);
        git(root, &["commit", "-m", "on upstream"]);
        git(root, &["branch", "-M", "feature"]);
        let upstream_hash = run_git(root, &["rev-parse", "HEAD"]).expect("read upstream head");
        let upstream_hash = upstream_hash.trim();

        git(
            root,
            &["remote", "add", "origin", "https://example.com/fake.git"],
        );
        git(
            root,
            &["update-ref", "refs/remotes/origin/dev", upstream_hash],
        );
        git(root, &["config", "branch.feature.remote", "origin"]);
        git(root, &["config", "branch.feature.merge", "refs/heads/dev"]);

        fs::write(root.join("other.txt"), "other\n").expect("write other");
        git(root, &["add", "other.txt"]);
        git(root, &["commit", "-m", "only on other remote"]);
        let other_hash = run_git(root, &["rev-parse", "HEAD"]).expect("read other head");
        git(
            root,
            &["update-ref", "refs/remotes/origin/other", other_hash.trim()],
        );

        let history =
            read_workspace_commit_history(root, None, None, None).expect("read commit history");

        assert!(!history.is_worktree);
        assert_eq!(history.commits[0].message, "only on other remote");
        assert!(!history.commits[0].is_pushed);
        assert!(history.commits[0].pushed_to.is_none());
        assert_eq!(history.commits[1].message, "on upstream");
        assert!(history.commits[1].is_pushed);
        assert_eq!(history.commits[1].pushed_to.as_deref(), Some("origin/dev"));
    }

    #[test]
    fn leaves_linked_worktree_unpushed_without_upstream_despite_remote_tracking() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let repo_root = temp_dir.path().join("repo");
        let worktree_path = temp_dir.path().join("worktrees").join("issue");
        fs::create_dir_all(&repo_root).expect("create repo dir");
        init_git_repo(&repo_root);
        fs::write(repo_root.join("base.txt"), "base\n").expect("write base");
        git(&repo_root, &["add", "base.txt"]);
        git(&repo_root, &["commit", "-m", "on remote"]);
        git(&repo_root, &["branch", "-M", "main"]);
        let head = run_git(&repo_root, &["rev-parse", "HEAD"]).expect("read head");
        git(
            &repo_root,
            &["remote", "add", "origin", "https://example.com/fake.git"],
        );
        git(
            &repo_root,
            &["update-ref", "refs/remotes/origin/master", head.trim()],
        );
        git(
            &repo_root,
            &[
                "worktree",
                "add",
                "-B",
                "feature",
                worktree_path.to_string_lossy().as_ref(),
                "main",
            ],
        );

        let history = read_workspace_commit_history(&worktree_path, Some("main"), None, None)
            .expect("read commit history");

        assert!(history.is_worktree);
        assert_eq!(history.commits[0].message, "on remote");
        assert!(!history.commits[0].is_pushed);
        assert!(history.commits[0].pushed_to.is_none());
    }

    #[test]
    fn leaves_detached_head_unpushed_without_upstream_despite_remote_tracking() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path();
        init_git_repo(root);
        fs::write(root.join("base.txt"), "base\n").expect("write base");
        git(root, &["add", "base.txt"]);
        git(root, &["commit", "-m", "on remote"]);
        git(root, &["branch", "-M", "main"]);
        let head = run_git(root, &["rev-parse", "HEAD"]).expect("read head");
        git(
            root,
            &["remote", "add", "origin", "https://example.com/fake.git"],
        );
        git(
            root,
            &["update-ref", "refs/remotes/origin/master", head.trim()],
        );
        git(root, &["checkout", "--detach"]);

        let history =
            read_workspace_commit_history(root, None, None, None).expect("read commit history");

        assert!(!history.is_worktree);
        assert_eq!(history.commits[0].message, "on remote");
        assert!(!history.commits[0].is_pushed);
        assert!(history.commits[0].pushed_to.is_none());
    }

    #[test]
    fn does_not_fetch_when_deciding_remote_tracking_commits_are_pushed() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let root = temp_dir.path().join("repo");
        let bare = temp_dir.path().join("origin.git");
        fs::create_dir_all(&root).expect("create repo");
        fs::create_dir_all(&bare).expect("create bare");
        init_git_repo(&root);
        git(&bare, &["init", "--bare"]);
        fs::write(root.join("base.txt"), "base\n").expect("write base");
        git(&root, &["add", "base.txt"]);
        git(&root, &["commit", "-m", "tracked earlier"]);
        git(&root, &["branch", "-M", "main"]);
        let earlier = run_git(&root, &["rev-parse", "HEAD"])
            .expect("read earlier head")
            .trim()
            .to_string();
        fs::write(root.join("local.txt"), "local\n").expect("write local");
        git(&root, &["add", "local.txt"]);
        git(&root, &["commit", "-m", "untracked newer"]);
        git(
            &root,
            &["remote", "add", "origin", bare.to_str().expect("bare path")],
        );
        git(&root, &["push", "origin", "HEAD:refs/heads/main"]);
        if run_git(&root, &["rev-parse", "--abbrev-ref", "@{upstream}"]).is_ok() {
            git(&root, &["branch", "--unset-upstream"]);
        }
        // 本地跟踪停在更早的提交，远端其实已经有更新的提交。读取若去 fetch，
        // 跟踪引用会前进，更新的提交也会被标成已推送。
        git(&root, &["update-ref", "refs/remotes/origin/main", &earlier]);

        let history =
            read_workspace_commit_history(&root, None, None, None).expect("read commit history");
        let tracking =
            run_git(&root, &["rev-parse", "refs/remotes/origin/main"]).expect("read tracking ref");

        assert!(!history.is_worktree);
        assert_eq!(history.commits[0].message, "untracked newer");
        assert!(!history.commits[0].is_pushed);
        assert!(history.commits[0].pushed_to.is_none());
        assert_eq!(history.commits[1].message, "tracked earlier");
        assert!(history.commits[1].is_pushed);
        assert!(history.commits[1].pushed_to.is_none());
        assert_eq!(tracking.trim(), earlier);
    }

    #[test]
    fn commit_history_in_worktree_marks_own_commits_via_target_branch_base() {
        // 模拟真实仓库场景：worktree 从 main 创建，但本地还存在落后于 main 的 devlop
        // 分支。固定候选列表里 devlop 排在 main 之前，若不传入 target_branch，会误选
        // devlop 作为 base，把 main 相对 devlop 的历史全部计入 worktree 历史。
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let repo_root = temp_dir.path().join("repo");
        let worktree_path = temp_dir.path().join("worktrees").join("issue-7");
        fs::create_dir_all(&repo_root).expect("create repo dir");
        init_git_repo(&repo_root);

        // main 上先放一个提交，随后基于该提交创建更旧的 devlop 分支。
        fs::write(repo_root.join("main.txt"), "m1\n").expect("write main one");
        git(&repo_root, &["add", "main.txt"]);
        git(&repo_root, &["commit", "-m", "main one"]);
        git(&repo_root, &["branch", "-M", "main"]);
        git(&repo_root, &["branch", "devlop"]);

        // main 继续前进，使 devlop 落后于 main。
        fs::write(repo_root.join("main2.txt"), "m2\n").expect("write main two");
        git(&repo_root, &["add", "main2.txt"]);
        git(&repo_root, &["commit", "-m", "main two"]);

        // 以 main 为基创建 issue worktree，并在其上提交自己的改动。
        git(
            &repo_root,
            &[
                "worktree",
                "add",
                "-B",
                "issue-7",
                worktree_path.to_string_lossy().as_ref(),
                "main",
            ],
        );
        fs::write(worktree_path.join("feature.txt"), "f\n").expect("write feature");
        git(&worktree_path, &["add", "feature.txt"]);
        git(&worktree_path, &["commit", "-m", "issue seven change"]);

        // 传入 target_branch=main：worktree 现在展示该分支最近 50 条全历史（main
        // one / main two / issue seven change 共 3 条，date-order 新→旧），不再用
        // base..HEAD 过滤。其中只有 issue seven change 落在 base..HEAD 范围内，标记
        // 为当前 worktree 自身提交；从 main 继承下来的两条标记为他处提交。
        let history = read_workspace_commit_history(&worktree_path, Some("main"), None, None)
            .expect("read commit history");
        assert!(history.is_worktree);
        assert_eq!(history.commits.len(), 3);
        assert_eq!(history.commits[0].message, "issue seven change");
        assert!(history.commits[0].is_created_in_worktree);
        assert_eq!(history.commits[1].message, "main two");
        assert!(!history.commits[1].is_created_in_worktree);
        assert_eq!(history.commits[2].message, "main one");
        assert!(!history.commits[2].is_created_in_worktree);
        // target_branch=main 作为 preferred base 命中，base_branch 回填为分支名 main，
        // 供前端在首条黄色提交右侧渲染黄色 base Tag。
        assert_eq!(history.base_branch.as_deref(), Some("main"));
    }

    #[test]
    fn commit_history_via_workspace_path_resolves_session_target_branch() {
        // 锁定用户报告的 bug：code 变更页请求 commit history 时 session_id=None，
        // 按 workspace_path 反查最新 session 的 target_branch 作 base，使 base 分支提交
        // 显示为黄色（is_created_in_worktree=false）并在响应回填 base_branch。这条路径
        // 经过 public get_commit_history -> resolve_session_base_branch ->
        // find_latest_by_workspace_path，是 session 侧栏之外的第二条入口。
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let repo_root = temp_dir.path().join("repo");
        let worktree_path = temp_dir.path().join("worktrees").join("issue-9");
        fs::create_dir_all(&repo_root).expect("create repo dir");
        init_git_repo(&repo_root);

        fs::write(repo_root.join("main.txt"), "m1\n").expect("write main one");
        git(&repo_root, &["add", "main.txt"]);
        git(&repo_root, &["commit", "-m", "main one"]);
        git(&repo_root, &["branch", "-M", "main"]);
        fs::write(repo_root.join("main2.txt"), "m2\n").expect("write main two");
        git(&repo_root, &["add", "main2.txt"]);
        git(&repo_root, &["commit", "-m", "main two"]);

        git(
            &repo_root,
            &[
                "worktree",
                "add",
                "-B",
                "issue-9",
                worktree_path.to_string_lossy().as_ref(),
                "main",
            ],
        );
        fs::write(worktree_path.join("feature.txt"), "f\n").expect("write feature");
        git(&worktree_path, &["add", "feature.txt"]);
        git(&worktree_path, &["commit", "-m", "issue nine change"]);

        // macOS 上临时目录经由 /var -> /private/var 符号链接，git worktree list 报告
        // 规范化路径。resolve_workspace_root 按 git 报告的路径字符串逐字比对，故 DB 与
        // 请求入参都须用规范形式，与 session launch 落盘时一致。
        let worktree_canonical = worktree_path
            .canonicalize()
            .expect("canonicalize worktree path")
            .to_string_lossy()
            .to_string();

        // DB：project.repo_path 指向主仓；session 记录 target_branch=main +
        // workspace_path=该 worktree（与 session launch 创建 worktree 时记录一致）。
        let connection = rusqlite::Connection::open_in_memory().expect("open in-memory database");
        MigrationRunner::default()
            .run(&connection)
            .expect("run all migrations");
        connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'p1', ?1, 0, 0)",
                params![repo_root.to_string_lossy()],
            )
            .expect("insert project");
        connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, agent_profile_id, status, attention,
                   working_dir, command_snapshot, prompt_snapshot, log_path,
                   last_active_at, started_at, workspace_path, target_branch, del
                 ) VALUES (
                   1, 1, 1, 100, 'closed', 'none',
                   '/tmp/repo', 'codex', '', '/tmp/s.log',
                   1000, 1000, ?1, 'main', 0
                 )",
                params![&worktree_canonical],
            )
            .expect("insert session");

        let service = SessionWorkspaceService::new(
            ProjectRepository::new(&connection),
            AgentSessionRepository::new(&connection),
        );
        let history = service
            .get_commit_history(ProjectWorkspaceInput {
                project_id: 1,
                session_id: None,
                workspace_path: Some(worktree_canonical.clone()),
                limit: None,
                offset: None,
                directory_path: None,
            })
            .expect("read commit history via workspace path");

        assert!(history.is_worktree);
        assert_eq!(history.base_branch.as_deref(), Some("main"));
        assert_eq!(history.commits.len(), 3);
        assert_eq!(history.commits[0].message, "issue nine change");
        assert!(history.commits[0].is_created_in_worktree);
        assert_eq!(history.commits[1].message, "main two");
        assert!(!history.commits[1].is_created_in_worktree);
        assert_eq!(history.commits[2].message, "main one");
        assert!(!history.commits[2].is_created_in_worktree);
    }

    pub(crate) fn init_git_repo(root: &Path) {
        git(root, &["init"]);
        git(root, &["config", "user.email", "test@example.com"]);
        git(root, &["config", "user.name", "Test User"]);
    }

    pub(crate) fn git(root: &Path, args: &[&str]) {
        let output = Command::new("git")
            .args(args)
            .current_dir(root)
            .output()
            .expect("run git");
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn file_metadata_signature_for_test(path: &Path) -> String {
        fs::metadata(path)
            .map(|metadata| {
                format!(
                    "{}:{}",
                    metadata.len(),
                    modified_at_millis(&metadata).unwrap_or_default()
                )
            })
            .unwrap_or_else(|_| "missing".to_string())
    }
}
