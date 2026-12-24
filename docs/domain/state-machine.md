# 领域状态机

本文档汇总会改变用户可见业务流程的稳定状态。字段定义和真实校验以 `src-tauri/src/types/`、feature service（`src-tauri/src/features/**/service.rs`）和 migration 为准。

## Issue 与 Agent Session

| 实体          | 状态                             | 允许的核心迁移                                                               | 不变量                                                    |
| ------------- | -------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------- |
| Issue         | `planning`                       | 全局启用时可作新建初始态或由非终态退回；`advance_issue_status` → `backlog` / `running` / `review` / `blocked` / `cancelled` / 无 Session 时 `completed` | 仅 `enable_planning_stage = true` 可达；不可 `start_agent_session`（`onlyBacklogCanStart`）；带关联 Session 切入 `planning` 时关闭全部运行中 Session（`reason: "status_menu_planning_return"`）、软删除全部未删 Session、清理日志/附件并释放全部 Worktree 租约；无 Session 时支持直接编辑、删除与切状态 |
| Issue         | `backlog`                        | 创建默认态；`start_agent_session` → `running`；或经 `advance_issue_status` 切至已启用阶段 | 默认单执行 `start_agent_session` 仅 `backlog` 允许（启动失败仍保持 `backlog`）；带关联 Session 退回 `backlog` 或全局关闭 `planning`/`blocked` 批量迁移时遍历关闭全部运行中 Session、软删全部未删 Session、清理日志/附件并释放全部 Worktree 租约 |
| Issue         | `running`                        | `mark_issue_review` → `review`；`advance_issue_status` → `blocked` / `backlog` / `planning` / `cancelled`；多会话 `start_agent_session` 保持 `running`；或经完成流 → `completed` | 支持同 Issue 关联多条并发或历史会话（传统单执行默认调用仍 1:1 排重；`workflow_node` 按 `(issue_id, workflow_run_node_id)` 对 `del = 0 AND status != 'closed'` 排重；带 `parentSessionId` 须匹配同项目同 Issue）；切入 `blocked` 保留全部 Session 与租约；切入 `cancelled` 将全部非 `closed` 会话标 `closed` 并释放租约 |
| Issue         | `review`                         | 经统一 completion flow → `completed`；多会话 `start_agent_session` → `running`（记录真实 `fromStatus`）；或经 `advance_issue_status` → `blocked` / `backlog` / `planning` / `cancelled` / `running` | 常规继续给既有 Agent 发消息不退回 `running`、不创建新 Session；多会话扩展（`sessionKind != single_execution` / `parentSessionId` / `workflowRunNodeId` / `reuseExistingWorktree`）启动新会话后将 Issue 迁回 `running`；默认单执行启动仍返回 `onlyBacklogCanStart`；完成流事务关闭全部未关闭关联会话并在对账前校验无其他活跃 Worktree 租约 |
| Issue         | `blocked`                        | 全局启用时可由非终态切入；解阻后经 `advance_issue_status` → `running` / `review` / `backlog` / `planning` / `cancelled`，或经 `resume_agent_session` 续接并推进 `running` | 切入 `blocked` 时将全部运行中关联 Session 标 `stopped`（各写 `SessionExited` `reason: "status_menu_blocked"`）并停活运行时，**保留全部 Session 记录、运行日志与 Worktree 租约（`ref_count` 不变）**；退回 `backlog`/`planning` 或全局关闭 `blocked` 迁移时再全量软删清理与释放租约；不可直接 `start_agent_session`（`onlyBacklogCanStart`） |
| Issue         | `completed`                      | 仅可回退到 `backlog`（或持可续接 Session 经 `resume_agent_session(reopenCompleted: true)` 重开为 `running`） | 不可直接切至 `planning`/`review`/`blocked`/`cancelled`（`completedCanOnlyReturnToBacklog`）；不可直接 `start_agent_session`（`onlyBacklogCanStart`）/再次完成；可 summary、日志、诊断、打开原始会话与退回待办 |
| Issue         | `cancelled`                      | 全局启用时可由非终态切入；仅可重开退回 `backlog`（或开启时的 `planning`） | 终态；切入时将全部非 `closed` 关联 Session 标为 `closed`（各写 `SessionClosed` `reason: "status_menu_cancelled"`）并停活运行时，保留记录不软删、不走合并流，同时释放全部 Worktree 租约（`ref_count` 降至 0 后标为 `released` 但不自动删盘）；禁止直接 `start_agent_session`、禁止切入 `running`/`review`/`blocked`/`completed`（`cancelledCanOnlyReturnToBacklog`）及触发完成流（`alreadyCancelled`） |
| Agent Session | `running`                        | provider 正常关闭 → `closed`；异常退出 → `crashed`；重启无法恢复或关联 Issue 切入 `blocked` → `stopped`；独立完成归档 → `closed`（`archive/`）；`delete_agent_session` → 软删 | worktree 模式 `running` / `stopped` / `crashed` 持有租约；`closed` 或 `del = 1` 释放租约并重算 `ref_count`；`delete_agent_session` 仅在 `issue_id IS NOT NULL && session_kind == single_execution && status != closed && sibling_non_deleted_count == 0` 时拒删（`linkedSessionCannotDelete`），其余（独立会话、`workflow_node`、`subagent`、`closed` 或存在兄弟未删会话）允许单删自身且不波及兄弟会话或 Issue 状态 |
| Agent Session | 未归档 `closed` / `crashed` / `stopped` | 进程退出后仍保留 `session-logs/runtime/` 运行日志；关联 `running` / `review` / `blocked` Issue（`blocked` 续接同步推回 `running`；或显式 `reopenCompleted` 重开 `completed` Issue）与独立会话均可经 `resume_agent_session` → `running` | 不自动完成关联 Issue；`resume_agent_session` 若关联 worktree 记录存在则重新获取租约；`planning` / `backlog` / `cancelled` Issue 拒绝续接；`switch_agent_session_display_mode` 仅放行 `running` / `review` / `blocked` 与未归档独立会话；未归档独立会话不可「打开原始会话」 |
| Agent Session | 已完成归档独立会话（`closed` + `archive/`） | `complete_standalone_agent_session` 写入终态，不可回退或重开 | 须同时满足 `issue_id IS NULL`、`status = 'closed'` 与 `log_path` 位于 `session-logs/archive/`（`is_completed_standalone_session` / `isCompletedStandaloneSession`）；只读归档回看，禁止自动或手动续接（`completedStandaloneSessionCannotRun`）、禁止切换展示形式（`standaloneSessionNotSwitchable`）与重复完成（`standaloneSessionAlreadyCompleted`），支持「打开原始会话」 |
| Managed Worktree | `active` / `released` / `cleaned` | 获取租约（`ref_count > 0`）→ `active`；全部租约释放（`ref_count == 0`）→ `released`；显式清理或完成对账清盘成功 → `cleaned`；同路径复用/重启恢复获取租约 → 重新激活为 `active` | `released` 仅解除清理门禁，**不自动删盘**；`delete_issue_worktree` / `delete_worktree` 需 `ref_count == 0`（否则 `worktreeInUse`）；`delete_agent_session(deleteWorktree = true)` 与 `delete_issue` 仅在剩余 `ref_count == 0` 且无 running turn 时删盘并标 `cleaned` |
| Attention     | `none` / `requested`             | `set_agent_session_attention`                                                | 仅会话提示状态，不是 Issue 状态                           |

Issue 状态变化由 Rust 后端 编排；前端不得直接写 SQLite 或伪造状态。新增状态变更必须同时写入 `issue_actions`、`session_events` 或完成记录中的适当审计事实。

GitHub / GitLab Issue 镜像另有一条远端开/关轴，不替代本地工作流状态（初次导入 `created_at` 优先取 `remote.created_at > 0`，缺失时依次回退 `remote.updated_at > 0` 与 `now_ms`；`updated_at` 与初始 `status_changed_at` 优先取 `remote.updated_at > 0` 且不早于 `created_at`，缺失时回退 `created_at`；本地编辑/改态不改变 `created_at`，存量 `source = 'remote'` 镜像在后续同步或单条探测获得 `remote.created_at > 0` 时纠偏为远端创建时间，Multica 仅限 `role = 'origin'`）。同步规则：

| 远端事实 | 本地状态 | 结果 |
| --- | --- | --- |
| 首次 open | 无 | 新建 `source=remote`，状态 `backlog` |
| 首次 closed | 无 | 新建 `source=remote`，状态 `completed`，不创建 Session |
| 远端关闭 | `planning` / `backlog` / `review` / `blocked` | 改为 `completed`，新增一条 `actor_kind=remote` 的 `issue_status_changed` |
| 远端关闭 | `running` | 状态不变，不写完成动作，列表标记远端已关闭 |
| 远端关闭 | `completed` / `cancelled` | 状态不变（`cancelled` 不被远端覆盖），不新增状态动作 |
| 远端重开 | `completed` 且无关联 Session（且此前 `remote_state = 'closed'` 或 Multica `remote_lifecycle` / `remote_status_raw` 为 `"closed"` / `"done"`） | 改为 `backlog`，新增一条状态动作 |
| 远端重开 | `completed` 且有关联 Session | 保持 `completed`，列表标记远端已重开 |
| 远端仍 open 或变为 open | `planning` / `backlog` / `running` / `review` / `blocked` / `cancelled` | 本地状态不变（`cancelled` 不被远端覆盖） |
| `del=1` | 任意 | 不清除删除标记，不更新可见内容，看板不显示 |

pull request 不导入。仅本地模式跳过同步。凭据过期、命令失败或无法解析时保留已有 Issue。Multica 同步的 `remote_lifecycle` 中 `"done"` 与 `"closed"` 等价（关闭迁移与重开 `previously_closed` 判定均同时识别 `"closed"` 与 `"done"`）。

补充对账与存量纠偏规则（区分「已跟踪对账 vs 新导入范围」）：

- **GitHub / GitLab 非 `All` 范围**：增量同步拉取 `[Open, Closed]`，仅对本地已存在的关闭条目应用状态对账，新关闭单跳过不导入；全量同步主列表拉 `Open` 后，经 `src-tauri/src/features/issue/github_issue_mirror/sync_reconcile.rs` 对未见的本地已跟踪 `open` 单（`IssueExternalRefRepository::list_tracked_open_numbers`）逐条调用 `forge.get_issue`（认证失败、CLI 缺失、离线、限流按同步失败返回，单条 `NotFound` / `Gone` / `Forbidden` / `CommandFailed` / `Unparseable` 跳过继续）；同步收尾读取 `IssueExternalRefRepository::list_closed_ref_active_issues` 执行零网络自愈纠偏。`All` 范围新导关闭单仍直接落 `completed`。
- **Multica `AllOpen` 范围**：`src-tauri/src/features/issue/multica/sync.rs` 仅在 `AllOpen` 范围下对 `IssueLinkRepository::find_by_external_id` 已命中的本地关联豁免范围过滤并进入 `upsert_multica_issue`；`Label` 范围与新关闭单仍按范围过滤。
- **单条刷新与恢复重试**：`refresh_issue_remote_availability` 与 `apply_issue_recovery`（`Retry`）经 `view_remote_issue`（`src-tauri/src/features/issue/github_issue_mirror/cli.rs`）保留响应文本，再由 `parse_remote_issue_view` 严格按 JSON 解析为有效 `RemoteIssue`（非法 JSON 返回 `Err(ForgeIssueError::Unparseable)`）；由 `apply_probe_remote_issue_if_active`（`src-tauri/src/features/issue/unavailable_recovery_probe.rs`）在未变为 `kept_local` / `unlinked` 时应用状态迁移，并在解析返回 `Err` 时跳过状态迁移、返回 `Ok(false)`（兼容极简非 JSON 输出并保留探测可用结论）。状态变更时广播 `issue-sync-changed`、`issue-detail-changed` 与 `project-list-changed`（`reason="issue_activity"`）。
- **手动关联**：`link_existing_remote_issue`（命令入口 `src-tauri/src/features/issue/link_commands.rs`，事务实现 `src-tauri/src/features/issue/link_existing_service.rs`）在 `with_savepoint` 内按 `decide` 推进本地状态、更新 `remote_closed_while_running` / `remote_reopened` 并写入 `actor_kind='remote'` 的动作；状态变化时无论 `pull` 或 `manual_push` 均广播 `issue-sync-changed` 与 `project-list-changed`（`reason="issue_activity"`）。
- **迁移 `0087` 存量纠偏**：`src-tauri/migrations/0087_remote_close_retry_and_closed_sync_backfill.sql` 对 `del = 0 AND status IN ('planning', 'backlog', 'review', 'blocked')` 且关联未 `kept_local` / `unlinked` 的 `issue_external_refs(remote_state = 'closed')` 或 `issue_links(remote_lifecycle IN ('closed', 'done'))` 先写入 `issue_actions(action_type = 'issue_status_changed', actor_kind = 'remote')`（保留原 `from` 至 `completed`）再迁入 `completed` 并单调更新时间戳；`running` 仅置位 `remote_closed_while_running = 1`；排除 `cancelled`、`completed`、`del = 1`、`kept_local` 与 `unlinked`。

## Turn 与权限

| 事实                   | 写入方                        | 前端职责                                                           |
| ---------------------- | ----------------------------- | ------------------------------------------------------------------ |
| `is_turn_running`      | Rust 后端                     | 根据 stream event 显示处理中；不自行置位                           |
| turn 完成/失败/取消    | provider → `AgentStreamEvent` | reducer 更新消息流与控件可用性                                     |
| `permission_requested` | Codex provider                | 展示动作，调用 `respond_agent_permission`；Claude 不假定存在该事件 |
| `seq` / `epoch`        | Rust broadcaster              | 用于去重、顺序和重建对齐                                           |

## Issue 完成 flow

`issue_completion_flows.phase` 的值为 `detecting_workspace`、`prompting_dirty_decision`、`auto_committing`、`confirming_continue_after_commit`、`prompting_closeout_action`、`reconciling_worktree`、`confirming_worktree_cleanup`、`prompting_remote_close_retry`、`completed`、`cancelled`、`blocked`。其中 `completed`、`cancelled` 是 flow 终态；`blocked` 需要显示原因并允许业务规定的恢复路径；`prompting_remote_close_retry` 为同步关闭远端失败后的持久等待态，不接受通用 `Begin` 或 `Cancel`，仅接受重试或跳过决策继续。

完成的对外 action 为 `completed`、`prompt_dirty_decision`、`waiting_auto_commit`、`confirm_continue_after_commit`、`prompt_closeout_action`、`confirm_worktree_cleanup`、`prompt_remote_close_retry`、`blocked`、`cancelled`。UI 以 action 驱动弹框，不根据局部猜测跳过 flow。

完成期同步关闭远端与重试不变量（详见 [ADR-0077](../adr/0077-sync-remote-close-retry-on-completion-and-closed-reconciliation.md)）：

- **带 Session `MergeToBase`**：在 Git 合并与 Worktree 清理之后、提交本地完成事务之前同步关闭符合条件且未关闭的远端关联（`src-tauri/src/features/issue/completion/remote_close.rs`）；失败时不提交完成事务，持久化 `phase = prompting_remote_close_retry` 与序列化的 `failure_reason`，返回 `action = prompt_remote_close_retry` 与 `remoteCloseError`。
- **重试与跳过续接**：从 `prompting_remote_close_retry` 恢复时跳过 git 快照、worktree 缺失报错、dirty 校验与 rebase/清理（不重复合并）；`remoteCloseDecision = "skip"` 对应 `RemoteCloseMode::Skip`，`"retry"` 或 `null`（含重启/刷新续接）对应 `RemoteCloseMode::Attempt`；`worktree_already_reconciled` 仅在工作区已缺失且未选择保留 External worktree 时置为真，避免误标 `cleaned`。`OpenPullRequest` 设 `RemoteCloseMode::Skip`，仍等待 PR/MR 合并后由 Outbox 异步写回关闭。
- **不双入关闭 Outbox**：本地完成事务提交后调用 `after_local_completion_with_options(..., false)`（不入队关闭 Outbox，仅按需入队交付摘要评论 Outbox）。
- **无 Session `advance_issue_status`**：目标为 `completed` 且 `skipRemoteClose` 不为 `true` 时，在写事务前同步关远端；失败返回 `ForgeUnavailable`（`reason = "remoteCloseFailed"`）且不修改本地状态。内部自动桥接（`src-tauri/src/features/workflow/engine/runtime_effects.rs`）走 `advance_issue_status_without_remote_close`。

## 独立 Agent Session 完成 flow

独立 Agent Session（`issue_id IS NULL`）完成流由 `complete_standalone_agent_session` 与 `detect_standalone_agent_commit_completion`（`src-tauri/src/features/agent_session/standalone_complete*.rs`）以无状态多轮请求编排，**不建立 `issue_completion_flows` 持久化表**。

- **分支与动作范围**：`current_branch` 模式直接进入收尾归档；`worktree` 模式按 `resolve_standalone_target_branch`（`target_branch.or(origin_branch)`）解析合入目标分支，仅走合并清理路径，不提供 `prompt_closeout_action`（创建 PR/MR）。
- **对外 action 与跨轮状态**：复用 `CompleteIssueFlowAction` 返回 `completed`、`prompt_dirty_decision`、`waiting_auto_commit`、`confirm_worktree_cleanup`、`blocked`、`cancelled`。进入 `waiting_auto_commit` 后由前端轮询 `detect_standalone_agent_commit_completion`（返回 `git_operation_blocked` / `commit_detected` / `commit_turn_finished_dirty` / `no_commit_detected`）并经用户确认后以 `continueAfterCommit` 透传推进；经 `Skip`、`continueAfterCommit = true` 或 `ignoreDirty = true` 跨过 dirty 检查进入 `confirm_worktree_cleanup` 时返回 `ignoreDirty = true`，调用方下一轮须透传 `ignoreDirty: true`（仅 `effective_owner == External` 且 `worktreeCleanupDecision == false` 时允许绕过 dirty 检查并保留 worktree 关闭）。
- **事务归档与清理**：进入 `finish_standalone_completion` 后，先关停活 PTY、structured handle 与关联临时项目终端并构建 `session-logs/archive/` 归档文件；再在同一 SQLite 事务中调用 `AgentSessionRepository::mark_completed_in_transaction`（更新 `status = 'closed'`、`closed_at = COALESCE(closed_at, completed_at)`、`is_turn_running = 0`、`turn_started_at = NULL`、`turn_ended_at = NULL`、`log_path = archive_path`、`latest_output` 与单调 `last_active_at`）并写入 `SessionEventType::SessionClosed`（`reason = "standalone_session_completed"`），提交后清理原 runtime 日志（失败则回滚临时归档文件）。返回 `completed` 时广播 `agent-session-list-changed`（`reason = "session_closed"`），若清理了 worktree 并广播 `code-workspace-roots-updated`。

## 新增状态的最小改动集

1. 定义 Rust enum 与 serde 字符串值。
2. 更新 SQLite CHECK / migration、repository 映射及历史数据策略。
3. 在 feature service 显式校验迁移合法性，并写审计记录。
4. 同步前端 union、显示文本、i18n、命令/事件处理。
5. 覆盖成功、非法迁移、重启/失败和数据回读。
