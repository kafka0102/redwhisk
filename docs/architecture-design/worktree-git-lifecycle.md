# Worktree 与 Git 生命周期

本文档约束 Issue 在当前分支或隔离 worktree 中执行及其完成流程。实现入口为 `src-tauri/src/git/worktree.rs`、`features/agent_session/{service,launch,multi_session_launch,worktree_cleanup_gate,standalone_delete,workspace_remote_ops}.rs`、`db/worktree_refcount_repository.rs`、`features/issue/service.rs` 与 `types/issue_completion.rs`。

## 执行空间

| 模式              | 工作目录                                       | 分支/所有权                                           | 适用情况                       |
| ----------------- | ---------------------------------------------- | ----------------------------------------------------- | ------------------------------ |
| `current_branch`  | 项目仓库                                       | 当前分支，非 RedWhisk 管理 worktree                   | 用户选择直接在现有工作区执行   |
| `worktree`        | 由 `projects.worktree_location` 决定的独立目录 | 默认 `issue-{issueNumber}-{repoSlug}`（见 ADR-0021）；`worktree_owner=redwhisk` | 隔离执行 Issue                 |
| external worktree | provider 实际 cwd 或已存在 worktree            | `worktree_owner=external`                             | 检测到执行路径漂移或外部工作区 |

`id` 仍是跨边界寻址键；项目内 `number` 只用于展示、日志与 worktree 命名，必须保持不可逆且项目内唯一。

## 创建与清理

1. 创建隔离会话前确定 target branch、worktree root 和 setup command。
2. `git worktree add -B issue-{issueNumber}-{repoSlug}` 创建工作区（`repoSlug` 由仓库路径 basename 规范化，最长 20；空则省略）；目录冲突会产生明确阻断（`IssueWorktreeOccupied`），不得静默复用未知目录。多会话启动（`sessionKind != single_execution` / `parentSessionId` / `workflowRunNodeId` / `reuseExistingWorktree`）在 `WorkspaceMode::Worktree` 时优先查找同 Issue 已登记 `managed_worktrees`（`worktree_owner = 'redwhisk'` 且 `status != 'cleaned'`）或历史最近 RedWhisk worktree 会话，确认路径在磁盘存在且为本仓库有效 git worktree 后直接复用（跳过 `create_worktree_for_issue` 与 `run_worktree_setup_command`）并获取引用租约；未知未托管残留目录仍按冲突阻断。
3. 已删除的 RedWhisk worktree 在重启时按同一规则重建：Session 上的工作分支名做 `-B`，弹窗所选目标分支只做起点。目标分支已在主工作区检出时不得再次检出。目标分支有上游且本地是其祖先时，先 fetch 该上游，新 worktree 使用上游提交，不移动主工作区。
4. 仅 `worktree_owner=redwhisk` 的工作区可由应用执行 `worktree remove --force`、删除分支和 `worktree prune`。
5. 创建 worktree 后、Agent 会话完整启动前的任意失败（初始化命令、provider 进程启动、DB 写入、参数校验等）都会自动删除该新建 worktree（目录 + 工作分支）：启动入口持有 `OwnedWorktreeCleanupGuard`，成功启动才 disarm，清理为 best-effort 且不阻塞错误返回；若本次属于复用既有 Worktree（`reused_existing_worktree = true`）或回滚后仍有其他活跃租约（`remaining_ref_count > 0`），守卫 Drop 时绝不删盘，避免误伤共享或历史工作区。
6. 外部工作区必须通过完成 flow 明示确认；不得删除用户拥有的目录或分支。

## 持久化引用计数与清理门禁

自 `0074_multi_session_and_worktree_refcount` 起，所有受管及外部 Worktree 的共享生命周期由 `managed_worktrees` 与 `worktree_session_refs` 持久化管理（`PRIMARY KEY (worktree_id, session_id)`）：

1. **租约获取与释放**：
   - `del = 0 AND status IN ('running', 'stopped', 'crashed')` 的 `worktree` 模式会话持有租约；新建、复用、独立启动与 `resume_agent_session` 均在事务内获取租约并重算 `ref_count`（`status = 'active'`）。
   - Issue 切入 `blocked` 时将运行中会话标为 `stopped`，保留会话记录与租约（`ref_count` 不变）。
   - 会话进入 `closed`（包括 `cancelled`、完成收尾或工作流节点结束）或 `del = 1` 软删时在事务内释放租约并同步重算 `ref_count`；当 `ref_count == 0` 且未物理删盘时状态落为 `'released'`。
2. **归零不自动删盘**：`ref_count` 降至 `0` 仅解除清理门禁，不触发磁盘目录或分支删除，从而保护工作流多节点交接、待验收检查与打回返工复用。
3. **显式清理统一过门禁**（`features/agent_session/worktree_cleanup_gate.rs`）：
   - `delete_agent_session(deleteWorktree = true)`：先停活目标会话并释放自身租约；若为 `Redwhisk` 托管 worktree 且剩余 `other_active_refs == 0` 且同 `workspace_path` 无 running turn，才清理目录与分支并标为 `'cleaned'`；仍有其他会话持有租约时跳过删盘且不报错，保护兄弟会话。
   - `delete_issue_worktree` 与 `delete_code_workspace_worktree`：若 `ref_count > 0` 返回 `AgentSessionValidationFailed`（`reason = "worktreeInUse"`，detail `@type = Worktree` 含 `workspacePath` / `refCount`）；仅 `ref_count == 0`、无 running turn 且非主仓库根时删盘并标 `'cleaned'`。
   - `delete_issue`：关闭并软删该 Issue 下全部未删会话、释放全部租约；仅当对应 `Redwhisk` 托管 worktree 剩余 `ref_count == 0` 时才执行删盘并标 `'cleaned'`。
   - `complete_issue_flow`（`reconcile_session_worktree`）：对账合入清盘前校验除本 Issue 正在收尾会话外 `other_active_refs == 0`，否则返回 `worktreeInUse` 阻断；完成事务关闭本 Issue 全部未关闭会话并释放租约，对账清盘成功后标 `'cleaned'`。

## 完成 flow

完成不再由 `completion_policy` 决定。当前 `IssueCompletionPhase` 是：

```text
detecting_workspace
  → prompting_dirty_decision → auto_committing → confirming_continue_after_commit
  → reconciling_worktree → confirming_worktree_cleanup → completed
  └→ cancelled
  └→ blocked
```

未提交改动的选择为 `auto_commit`、`skip`、`cancel`。自动提交是向关联 Agent 注入明确 completion 指令并检测 Git 结果，不是应用执行 `git add .` 或静默提交。

## Git 安全边界

- 变基或 fast-forward 前必须检查 target 与 workspace 均干净。
- 检测到 merge、rebase、cherry-pick、revert、sequencer 或未合并状态时，流程进入阻断/需人工处理路径。
- `rebase_and_fast_forward` 只能在干净的 RedWhisk 管理路径上执行；失败不可自动掩盖或改写历史。
- workspace inspector 读取文件时必须使用仓库内相对路径、canonical path 检查和符号链接越界防护；不要把用户传入路径直接交给文件系统。
- Issue 删除仅对 RedWhisk 所有且存在的 worktree 做 best-effort 清理；保留删除结果给 UI 反馈。

## 修改检查清单

- 新状态是否加入 Rust enum、migration CHECK、repository、UI action 和审计记录？
- 是否区分实际执行路径、启动快照和 worktree owner？
- 是否覆盖 dirty、冲突、Git operation、外部 worktree、清理取消与重试？
- 是否从不执行广泛暂存或无提示的 destructive Git 操作？
