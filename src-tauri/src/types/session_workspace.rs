use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceChangeKind {
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    Untracked,
    Binary,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorkspaceInput {
    pub project_id: i64,
    pub session_id: Option<i64>,
    #[serde(default)]
    pub workspace_path: Option<String>,
    /// 已提交历史分页：每页条数。仅 `get_project_worktree_commit_history` 使用；
    /// 缺省等价 50。允许 >50 以支撑前端整窗刷新。
    #[serde(default)]
    pub limit: Option<usize>,
    /// 已提交历史分页：跳过条数。仅 `get_project_worktree_commit_history` 使用；
    /// 缺省等价 0。
    #[serde(default)]
    pub offset: Option<usize>,
    /// 文件树按层读取：相对工作区根的目录路径。仅 `get_project_worktree_file_tree`
    /// 使用；缺省 / 空 / `.` 表示工作区根。
    #[serde(default)]
    pub directory_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorkspacePathInput {
    pub project_id: i64,
    pub session_id: Option<i64>,
    pub file_path: String,
    pub commit_hash: Option<String>,
    #[serde(default)]
    pub workspace_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorkspaceTransferPathInput {
    pub project_id: i64,
    pub session_id: Option<i64>,
    pub source_path: String,
    pub destination_path: String,
    #[serde(default)]
    pub workspace_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorkspaceWriteFileInput {
    pub project_id: i64,
    pub session_id: Option<i64>,
    pub file_path: String,
    #[serde(default)]
    pub workspace_path: Option<String>,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChangedFile {
    pub file_path: String,
    pub old_path: Option<String>,
    pub file_name: String,
    pub kind: WorkspaceChangeKind,
    pub status: String,
    pub additions: i64,
    pub deletions: i64,
    pub is_binary: bool,
    pub content_hash: String,
    pub metadata_signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchSyncStatus {
    /// 展示用的 upstream 名。有跟踪分支时是该 upstream；没有时是 `origin/` 加当前分支名。
    pub upstream: String,
    /// 有 upstream 时是相对该 upstream 的超前数；没有时是不在任何远端跟踪分支上的提交数。
    pub ahead: u64,
    /// 有 upstream 时是相对该 upstream 的落后数；没有时为 0。
    pub behind: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorktreeChangesResponse {
    pub files: Vec<WorkspaceChangedFile>,
    pub signature: String,
    /// 本地同步状态。没有可同步的提交、游离 HEAD 或解析失败时为 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch_sync: Option<BranchSyncStatus>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCommitChangedFile {
    pub file_path: String,
    pub old_path: Option<String>,
    pub file_name: String,
    pub kind: WorkspaceChangeKind,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCommitRecord {
    pub hash: String,
    pub short_hash: String,
    pub message: String,
    pub author_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author_email: Option<String>,
    pub committed_at: i64,
    pub files: Vec<WorkspaceCommitChangedFile>,
    pub is_pushed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pushed_to: Option<String>,
    // 是否由当前 worktree 创建（即落在 worktree 分叉基 base..HEAD 范围内）。
    // 仅在 worktree 场景有意义：前端用它把 worktree 自身提交（蓝）与从 base 继承
    // 下来的历史提交（橘黄）区分开。非 worktree 场景恒为 false，前端不使用。
    pub is_created_in_worktree: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorktreeCommitHistoryResponse {
    pub commits: Vec<WorkspaceCommitRecord>,
    pub signature: String,
    // 当前 workspace root 是否为额外 worktree。前端据此切换圆点着色规则：
    // worktree 场景按 is_created_in_worktree 区分蓝/橘黄；非 worktree 场景按
    // is_pushed 区分紫/蓝。
    pub is_worktree: bool,
    // worktree 场景下解析出的分叉基分支名（来自 session 的 target_branch 或启发式
    // 候选），仅 worktree 且非主分支且成功解出 base 时为 Some。前端用它渲染首条
    // 黄色提交右侧的黄色 base Tag。非 worktree / 主分支 / base 解析失败时为 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
    // 是否可能还有更早的提交：本页返回条数 >= 本次 limit 则为 true。
    // 恰好整页倍数时下一页可能为空，由调用方再请求一次收敛。
    pub has_more: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceFileTreeNodeKind {
    Directory,
    File,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileTreeNode {
    pub id: String,
    pub name: String,
    pub path: String,
    pub kind: WorkspaceFileTreeNodeKind,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<WorkspaceFileTreeNode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_at: Option<i64>,
    pub is_ignored: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeWorkspaceRoot {
    pub branch: String,
    pub path: String,
    pub is_project_root: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeWorkspaceRootsResponse {
    pub roots: Vec<CodeWorkspaceRoot>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorktreeFileTreeResponse {
    pub nodes: Vec<WorkspaceFileTreeNode>,
    pub signature: String,
}

/// 可视文件预览类别。省略或 `null` 表示不可视预览。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WorkspacePreviewKind {
    Image,
    Pdf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileContent {
    pub file_path: String,
    pub language: Option<String>,
    pub content: String,
    pub modified_at: Option<i64>,
    pub size_bytes: u64,
    pub is_binary: bool,
    pub is_too_large: bool,
    /// 扩展名判定的预览类别；非图片、非 PDF 时为 `null`。
    pub preview_kind: Option<WorkspacePreviewKind>,
    /// 可预览字节的标准 base64；无预览时为空字符串。
    pub preview_bytes_base64: String,
    /// 按原 1MB 文本规则判断，供差异对比保持旧行为。不进入前端契约。
    #[serde(skip)]
    pub legacy_diff_binary: bool,
    #[serde(skip)]
    pub legacy_diff_too_large: bool,
    /// 公开 `content` 为空时，差异对比仍使用的旧正文。不进入前端契约。
    #[serde(skip)]
    pub legacy_diff_content: String,
}

/// 工作区单文件轻量元数据（不读正文），供前端构造 size:mtime 签名。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileStat {
    pub file_path: String,
    pub size_bytes: u64,
    pub modified_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDiffContent {
    pub file_path: String,
    pub old_path: Option<String>,
    pub kind: WorkspaceChangeKind,
    pub language: Option<String>,
    pub original_content: String,
    pub modified_content: String,
    pub is_binary: bool,
    pub is_too_large: bool,
    /// 扩展名判定的预览类别；非图片、非 PDF 时为 `null`。
    pub preview_kind: Option<WorkspacePreviewKind>,
    /// 变更前可预览字节；该侧不存在或整份过大时为空字符串。
    pub original_preview_bytes_base64: String,
    /// 变更后可预览字节；该侧不存在或整份过大时为空字符串。
    pub modified_preview_bytes_base64: String,
}

/// 工作区内容搜索入参：在当前代码根内按查询串做行级匹配。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceContentSearchInput {
    pub project_id: i64,
    pub session_id: Option<i64>,
    #[serde(default)]
    pub workspace_path: Option<String>,
    pub query: String,
    #[serde(default)]
    pub match_case: bool,
    #[serde(default)]
    pub match_whole_word: bool,
    #[serde(default)]
    pub use_regex: bool,
    /// 包含 glob 列表（多条 OR）；空 = 全部合格文件。v1 可先由前端传空，完整过滤见后续票。
    #[serde(default)]
    pub include: Vec<String>,
    /// 排除 glob 列表（多条 OR，优先于 include）；空 = 不额外排除。
    #[serde(default)]
    pub exclude: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceContentSearchMatch {
    /// 1-based 行号。
    pub line_number: u32,
    pub line_text: String,
    /// 行内首个匹配的起始列（0-based，按 UTF-8 字节偏移近似字符列）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub match_start: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub match_end: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceContentSearchFileGroup {
    pub file_path: String,
    pub file_name: String,
    pub match_count: u32,
    pub matches: Vec<WorkspaceContentSearchMatch>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceContentSearchResponse {
    pub files: Vec<WorkspaceContentSearchFileGroup>,
    pub file_count: u32,
    pub match_count: u32,
    pub truncated: bool,
}

/// workspace 远程解析出的 github.com owner/repo（仅公共 github.com）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGithubRemote {
    pub owner: String,
    pub repo: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveWorkspaceGithubRemoteResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote: Option<WorkspaceGithubRemote>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeGithubCommitInput {
    pub owner: String,
    pub repo: String,
    pub commit_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GithubCommitProbeStatus {
    Exists,
    NotFound,
    NetworkError,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeGithubCommitResponse {
    pub status: GithubCommitProbeStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit_url: Option<String>,
}

/// 签出弹窗中的单条分支（本地或远程 tracking）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutBranchItem {
    pub name: String,
    pub author_name: String,
    pub short_hash: String,
    pub message: String,
    /// 最后提交时间，epoch 毫秒。
    pub committed_at: i64,
}

/// `list_project_checkout_branches` 响应。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCheckoutBranchesResponse {
    pub current_branch: String,
    pub has_uncommitted_changes: bool,
    pub local_branches: Vec<CheckoutBranchItem>,
    pub remote_branches: Vec<CheckoutBranchItem>,
}

/// 签出目标分支类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckoutBranchKind {
    Local,
    Remote,
}

/// `checkout_project_branch` 入参。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCheckoutBranchInput {
    pub project_id: i64,
    pub session_id: Option<i64>,
    #[serde(default)]
    pub workspace_path: Option<String>,
    pub kind: CheckoutBranchKind,
    /// 本地分支短名，或完整 remote-tracking 名（如 `origin/feature/foo`）。
    pub name: String,
}

/// `checkout_project_branch` 响应：实际签出的本地分支名。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCheckoutBranchResponse {
    pub branch: String,
}

/// `create_project_branch` 入参：基于当前 HEAD 创建并签出本地分支。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCreateBranchInput {
    pub project_id: i64,
    pub session_id: Option<i64>,
    #[serde(default)]
    pub workspace_path: Option<String>,
    /// 新分支名（无前端格式校验，空/非法由 Git 拒绝）。
    pub name: String,
}

/// `create_project_branch` 响应：新创建并签出的本地分支名。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCreateBranchResponse {
    pub branch: String,
}

/// `merge_project_branch` 入参：把指定分支合入当前分支。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMergeBranchInput {
    pub project_id: i64,
    pub session_id: Option<i64>,
    #[serde(default)]
    pub workspace_path: Option<String>,
    pub kind: CheckoutBranchKind,
    /// 本地分支短名，或完整 remote-tracking 名（如 `origin/feature/foo`）。
    pub name: String,
}

/// `merge_project_branch` 响应：合并后仍停留的当前分支名。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMergeBranchResponse {
    pub branch: String,
    /// 当前分支已包含对方全部提交，HEAD 未变。
    pub already_up_to_date: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadSessionImagePreviewInput {
    pub project_id: i64,
    pub session_id: i64,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionImagePreviewResponse {
    pub resolved_path: String,
    pub display_name: String,
    pub mime_type: String,
    pub bytes_base64: String,
    pub size_bytes: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatProjectWorktreeFilesInput {
    pub project_id: i64,
    pub session_id: Option<i64>,
    #[serde(default)]
    pub workspace_path: Option<String>,
    pub file_paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileExistenceEntry {
    pub file_path: String,
    pub exists: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileExistenceBatchResponse {
    pub entries: Vec<WorkspaceFileExistenceEntry>,
}
