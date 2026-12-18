# Worktree 与 Git 生命周期

本文档约束 Issue 在当前分支或隔离 worktree 中执行及其完成流程。实现入口为 `src-tauri/src/git/worktree.rs`、`src-tauri/src/git/{worktree_create,worktree_include,worktree_include_io,worktree_include_matcher}.rs`、`features/agent_session/{service,launch,multi_session_launch,start_progress,worktree_cleanup_gate,standalone_delete,workspace_remote_ops}.rs`、`db/worktree_refcount_repository.rs`、`features/issue/service.rs`、`types/issue_completion.rs` 与 `src/features/project/project-details-form.tsx`。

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

## `.worktreeinclude` 自动拷贝

托管 Worktree 建盘后、执行 `run_worktree_setup_command` 前，可通过 `.worktreeinclude` 自动复制本地已被 Git 忽略的文件与空目录（如 `.env`、本地密钥或缓存），避免新 Worktree 缺少运行依赖。

1. **执行时机与建盘入口（复用不触发）**：
   - **3 处带进度回调建盘/重建入口（`src-tauri/src/git/worktree_create.rs`）**：各入口在 `git worktree add` 成功后，若传入进度回调则先通过 `has_effective_worktree_include_file`（`src-tauri/src/git/worktree_include.rs`）检查并触发 `CopyingWorktreeIncludes` 进度回调，再调用 `copy_worktree_includes`（`src-tauri/src/git/worktree_include.rs`），且早于 `run_worktree_setup_command` 执行：
     - `create_worktree_for_branch_with_progress`：由 `src-tauri/src/features/agent_session/standalone_prepare.rs` 直接调用（独立 Agent Session 新建），同时也是同文件 `create_worktree_for_issue_with_progress` 内部委托的底层实现。
     - `create_worktree_for_issue_with_progress`：由 `src-tauri/src/features/agent_session/launch.rs` 直接调用（Issue 新建）。
     - `recreate_issue_worktree_from_base_with_progress`：由 `src-tauri/src/features/agent_session/service.rs` 直接调用（`resume_agent_session` 重建已清理的 Issue 托管 worktree 时上报启动进度）。
   - **无回调包装与第 4 处托管恢复入口（`src-tauri/src/git/worktree.rs`）**：
     - `create_worktree_for_branch`、`create_worktree_for_issue` 与 `recreate_issue_worktree_from_base` 为对应 `*_with_progress` 入口的同名无回调包装（向 `src-tauri/src/git/worktree_create.rs` 传入 `None`）。
     - `restore_worktree_for_branch` 仍在 `src-tauri/src/git/worktree.rs` 内实现，供 `src-tauri/src/features/agent_session/service.rs` 用于已删除托管 worktree 的恢复路径；在 `git worktree add` 成功后直接调用 `copy_worktree_includes`（早于 `run_worktree_setup_command`），无进度回调。
   - **复用不触发**：当目标 `workspace_path` 已在磁盘存在目录时，`restore_worktree_for_branch`（`src-tauri/src/git/worktree.rs`）与 `recreate_issue_worktree_from_base_with_progress`（`src-tauri/src/git/worktree_create.rs`，及其无回调包装 `recreate_issue_worktree_from_base`）直接早退；多会话启动复用既有托管 worktree 时亦跳过建盘入口，均不会触发 `.worktreeinclude` 拷贝或覆盖已有工作区文件。
2. **规则读取优先级**：
   - 优先检查主仓库 `<repo_path>/.worktreeinclude`：仅当返回 `NotFound` 时才回退读取 `<worktree_path>/.worktreeinclude`；两处同时存在且内容不同时，仅以主仓库 `.worktreeinclude` 为准。
   - 若主仓库 `.worktreeinclude` 存在但 `canonicalize()` 逃逸出主仓库根边界或不可读，记录 `info_kv`（operation `"worktree_include"`）日志并立即阻断本次拷贝，绝不静默回退到 worktree 的 `.worktreeinclude`；回退读取的 `<worktree_path>/.worktreeinclude` 同样校验不得逃逸目标 worktree 根边界。
   - 当两处均不存在、为空文件或无任何有效正向规则（`WorktreeIncludeMatcher::has_positive_rules` 为 `false`）时，直接返回空 `WorktreeIncludeCopyReport`，不启动 `git` 子进程。
3. **语法匹配、双重命中与重型目录裁剪**：
   - `WorktreeIncludeMatcher`（`src-tauri/src/git/worktree_include_matcher.rs`）在纯内存解析标准 `.gitignore` 语法（空行、`#` 注释、`\#` / `\!` / `\ ` 转义、尾部未转义空格剥离、`!` 取反、`/` 根锚定与路径锚定、尾部 `/` 仅匹配目录、单段通配 `*`/`?`/`[...]`/`[!...]`、跨目录 `**`，以及父目录继承与后规则覆盖/再包含）。
   - **双重命中原则**：通过 `run_git_bytes`（`src-tauri/src/git/command.rs`）执行 `git ls-files --others --ignored --exclude-standard --directory -z` 获取主仓库已被 Git 忽略的条目列表（支持 UTF-8 中文/空格路径），仅复制同时满足「已被 Git 忽略」且「匹配 `.worktreeinclude` 规则」的文件与空目录；已跟踪或未忽略文件绝不复制，目标 worktree 已存在同名条目时绝不覆盖，确保新 worktree 的 `git status` 不被污染。
   - **重型目录遍历裁剪**（`WorktreeIncludeMatcher::should_descend_ignored_dir`）：对 `node_modules`、`target`、`.git`、`.pnpm-store`、`.venv`、`venv`、`__pycache__`、`.next`、`.nuxt`、`.turbo`、`.cache`、`dist`、`build`、`out`、`.gradle`、`Pods`、`DerivedData` 等重型构建/依赖目录，仅在对该目录有显式正向匹配或首段非 `**` 的锚定前缀子规则时才下钻展开，宽规则（如 `**/.env`、`*.local`）不触发深度扫描；普通忽略目录正常展开。
4. **路径与符号链接安全边界**：
   - 拒绝 `.git`、含 `..` 或绝对路径组件的相对路径以及非 UTF-8 路径项。
   - 拒绝落入目标 worktree 自身或其子路径的源条目，防止 `repo_internal` 模式下 `.worktrees/<name>` 自递归拷贝。
   - 损坏符号链接或 `canonicalize()` 后越界逃逸出主仓库根的符号链接一律跳过并计入 `WorktreeIncludeCopyReport.skipped_entries`（写 `info_kv` 日志）；仓内合法文件符号链接在确认目标位于主仓库内且为常规文件后，将其目标内容作为常规文件写入目标 worktree；目录遍历按 canonical 路径去重以防符号链接环路死循环。
5. **硬上限、APFS `clonefile` 与软降级日志**：
   - 默认单次上限为 `DEFAULT_MAX_COPY_BYTES`（`2 GiB`，即 `2 * 1024 * 1024 * 1024` 字节）与 `DEFAULT_MAX_COPY_ENTRIES`（`50_000` 个条目），支持通过 `WorktreeIncludeLimits` 与 `copy_worktree_includes_with_limits` 注入测试边界。即将超出上限时将 `WorktreeIncludeCopyReport.limit_reached` 置为 `true`，记录 `info_kv` 并立即终止后续拷贝，保留已完成条目。
   - macOS（`#[cfg(target_os = "macos")]`）优先调用 `clonefile`（`flags = 0`）实现 APFS 写时复制，路径含 NUL 字节或系统调用失败时自动回退 `std::fs::copy`；非 macOS 平台直接使用 `std::fs::copy`。
   - 全路径软降级：`copy_worktree_includes` 始终返回 `WorktreeIncludeCopyReport` 而不向上返回错误；`git ls-files` 失败、单文件读写失败、安全拦截或上限命中等情况均通过 `info_kv`（`src-tauri/src/logging/mod.rs`，operation `"worktree_include"`）记录日志，绝不阻断 Worktree 创建与会话启动。
6. **前端帮助提示、只读探测与启动进度衔接**：
   - `ProjectDetailsForm`（`src/features/project/project-details-form.tsx`）通过可选属性 `worktreeSetupCommandHint` 与 `worktreeSetupCommandHintLabel` 在初始化命令标签旁渲染可点击 `HelpCircle` `Popover` 提示 `.worktreeinclude` 用法（不触发表单提交）；由 `GeneralSettingsPanel`（`src/features/settings/settings-general-panel.tsx`）与 `CreateProjectDialog`（`src/features/project/create-project-dialog.tsx`）透传中英文提示文案（`src/shared/i18n/locales/{zh,en}.json` 中的 `settings.worktreeSetupHelpLabel` 与 `settings.worktreeSetupWorktreeIncludeHint`）。
   - **只读探测与 `copying_worktree_includes` 阶段**：`get_project_git_branches` 经 `has_repo_worktree_include_file`（`src-tauri/src/git/worktree_include.rs`，内部复用 `worktree_include_io::inspect_scoped_include_file`）纯只读探测主仓是否存在合规 `.worktreeinclude` 并在 `ProjectGitBranchListResult` 可选返回 `hasWorktreeInclude: true`（缺省省略，不写轮询日志），供前端预置步骤进度；实际建盘/重建（涵盖 `src-tauri/src/features/agent_session/launch.rs`、`src-tauri/src/features/agent_session/standalone_prepare.rs` 与 `src-tauri/src/features/agent_session/service.rs` 中 `resume_agent_session` 重建已清理 worktree）在 `git worktree add` 后、拷贝前，仅当 `has_effective_worktree_include_file` 为 `true` 时发射 `copying_worktree_includes`（`command: ".worktreeinclude"`，位于 `creating_worktree` 后、`running_setup_command` 前；主仓规则越界/不可读阻断或复用已有目录早退均不发射）。
   - **不新增配置开关或 SQLite 列**：仍不新增项目级或全局 `.worktreeinclude` 开关配置项或 SQLite 列，仅复用上述只读探测字段与启动进度事件载荷衔接步骤展示。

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

- **无新增提交直接清理（[ADR-0075](../adr/0075-completion-no-commit-worktree-direct-cleanup.md)）**：Issue 与独立 Agent Session 完成流在 `src-tauri/src/git/worktree.rs` 的 `worktree_has_no_new_commits` 确认工作分支与 worktree 当前 `HEAD` 均已是目标分支祖先时，对账入口 `reconcile_worktree` 跳过主仓库干净校验、rebase、切分支与快进合并，仅在确认 worktree 自身干净（或已选 `Skip` 丢弃未提交改动）后直接删除 worktree 目录与工作分支、`prune` 并失效列表缓存；Issue 完成流同时通过 `src-tauri/src/features/issue/completion/closeout.rs` 的 `route_closeout` 与 `applied_saved_closeout` 跳过完成方式选择弹窗与自动创建空 PR/MR，照常执行远程完成写回；Git 探测异常保守回退原对账路径。

## Git 安全边界

- 变基或 fast-forward 前必须检查 target 与 workspace 均干净；无新增提交走直接清理路径时不校验主仓库干净度（不触发 `target_worktree_dirty` 阻断），但仍对 worktree 自身未提交改动执行 dirty 三选与 `workspace_worktree_dirty` 保护，并保留外部/漂移 worktree 删除确认、Git 操作状态拦截与引用计数归零门禁。
- 检测到 merge、rebase、cherry-pick、revert、sequencer 或未合并状态时，流程进入阻断/需人工处理路径。
- `rebase_and_fast_forward` 只能在干净的 RedWhisk 管理路径上执行；失败不可自动掩盖或改写历史。
- workspace inspector 读取文件时必须使用仓库内相对路径、canonical path 检查和符号链接越界防护；不要把用户传入路径直接交给文件系统。
- Issue 删除仅对 RedWhisk 所有且存在的 worktree 做 best-effort 清理；保留删除结果给 UI 反馈。

## 修改检查清单

- 新状态是否加入 Rust enum、migration CHECK、repository、UI action 和审计记录？
- 是否区分实际执行路径、启动快照和 worktree owner？
- 是否覆盖 dirty、冲突、Git operation、外部 worktree、清理取消与重试？
- 是否从不执行广泛暂存或无提示的 destructive Git 操作？
