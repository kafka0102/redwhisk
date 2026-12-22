# 0077. 完成期同步关闭远端重试与已关闭状态对账

## 状态

采纳（已执行）。

## 背景

[ADR-0073](./0073-unified-issue-links-tracker-port-and-outbox.md) 将完成关闭与交付摘要一并迁入 `issue_sync_outbox` 异步退避投递后，出现两类与用户预期不一致的问题：

1. **主动完成期关单静默失败**：无 Session 推进至 `completed` 或带 Session `MergeToBase` 完成时，本地立刻标为完成而远端关闭在后台排队；网络中断、未认证、权限不足或限流发生时，用户无法在完成当下获知并决策是重试还是跳过关单。
2. **远端已关闭 Issue 与本地长期脱节**：非 `All` 同步范围（如 `open` 或标签筛选）在远端关闭后不再出现在主列表返回中，导致本地长期滞留 `planning` / `backlog` / `review` / `blocked`（或 `running` 未标记）；Multica `AllOpen` 同步与 `"done"` 状态、单条刷新探活、重试恢复及手动关联也存在漏对账或事件未广播缺口；存量数据库同样残留远端已关而本地未完成的记录。

需要在保持交付摘要评论与 PR/MR 合并写回继续异步化、且不误导新导入范围的前提下，补齐完成期同步关单重试闭环与已关闭状态对账机制。

## 决定

本决策对 [ADR-0073](./0073-unified-issue-links-tracker-port-and-outbox.md) 中「完成关闭异步入队 Outbox」语义做**定向演进**，其余部分（`issue_links`、`TrackerPort`、进展卡、交付摘要评论与 PR/MR 合并写回的 Outbox 模型及双写兼容）保持不变：

1. **主动完成前同步关闭远端，不再双入关闭 Outbox**：
   - 新增同步关闭编排模块 `src-tauri/src/features/issue/completion/remote_close.rs`，复用 `src-tauri/src/features/issue/outbox_state_ops.rs`（`handle_set_state`）与 `src-tauri/src/features/issue/outbox_tracker.rs`（`resolve_tracker_port_for_link_with_secrets`），支持 GitHub / GitLab / Multica；部分关联失败时继续尝试其余目标并汇总 `RemoteCloseErrorInfo`。
   - **无 Session `advance_issue_status`**：校验无关联 Session 且 `targetStatus = "completed"`、`skipRemoteClose != true` 时，在写事务前同步关远端；失败时不改本地状态并返回 `ForgeUnavailable`（`reason = "remoteCloseFailed"`，detail 含 `@type = "RemoteClose"` 与 `@type = "Cause"`，对应 `errors.FORGE_UNAVAILABLE.remoteCloseFailed`）。内部桥接路径调用 `IssueService::advance_issue_status_without_remote_close`（`src-tauri/src/features/workflow/engine/runtime_effects.rs`）。
   - **带 Session `complete_issue_flow`**：`MergeToBase` 路径在 Git 合并与 Worktree 清理之后、提交本地完成事务之前同步关远端；失败时不提交本地完成，持久化 `phase = prompting_remote_close_retry` 与序列化的 `failure_reason`，返回 `action = prompt_remote_close_retry` 与 `remoteCloseError`。`OpenPullRequest` 设为 `RemoteCloseMode::Skip`，仍待 PR/MR 合并后异步写回关闭。
   - 主动完成路径成功、无目标或显式跳过并提交本地完成后，调用 `after_local_completion_with_options(..., false)`（`src-tauri/src/features/issue/completion/writeback_store.rs`），**不再入队关闭 Outbox**，仅按需入队交付摘要评论 Outbox；完成提交后广播 `emit_issue_detail_changed` 并唤醒 `outbox_worker.notify()`。
2. **持久化重试阶段与无损续接状态机**：
   - 迁移 `src-tauri/migrations/0087_remote_close_retry_and_closed_sync_backfill.sql` 重建 `issue_completion_flows`（保留全部 14 列及唯一索引 `idx_issue_completion_flows_issue_id`），在 `phase` CHECK 约束中新增 `'prompting_remote_close_retry'`。
   - `src-tauri/src/features/issue/completion/state_machine.rs` 禁止在 `PromptingRemoteCloseRetry` 上走通用 `Begin` 或 `Cancel`，仅接受重试/跳过决策继续；恢复时跳过 git 快照、worktree 缺失报错、dirty 检测与合并/清理（避免重复合并），`remoteCloseDecision = "skip"` → `RemoteCloseMode::Skip`，`"retry"` 或 `null`（含重启/刷新续接）→ `RemoteCloseMode::Attempt`；`worktree_already_reconciled` 收紧为 `world.workspace_missing && state.worktree_cleanup_decision != Some(false)`，避免 External worktree 选择保留后被误标 `cleaned`。
3. **交付摘要评论与 PR/MR 合并写回继续走 Outbox**：
   - `completion_summary:<issue_id>` 交付摘要评论与 `apply_change_request_merge_writeback`（修正读取 `issue_writeback_close_on_pr_merge`）仍保持异步退避投递；关闭判定同时识别 `"closed"` 与 `"done"`。
4. **非 `All` 范围区分「已跟踪对账 vs 新导入范围」与多入口闭环**：
   - GitHub / GitLab 非 `All` 范围增量同步拉取 `[Open, Closed]` 但仅对本地已存在关闭单调用 `apply_remote`（新关闭单跳过不导）；全量同步主列表拉 `Open` 后由 `src-tauri/src/features/issue/github_issue_mirror/sync_reconcile.rs` 对 `IssueExternalRefRepository::list_tracked_open_numbers` 未见条目逐条 `forge.get_issue`（全局认证/CLI 缺失/离线/限流失败终止本次同步，单条不可达/权限/解析失败跳过继续）；收尾读取 `IssueExternalRefRepository::list_closed_ref_active_issues` 做零网络自愈纠偏。`All` 范围新导关闭单仍直接落 `completed`。
   - Multica 同步（`src-tauri/src/features/issue/multica/sync.rs`、`src-tauri/src/features/issue/multica/sync_upsert.rs`）仅在 `AllOpen` 范围对 `IssueLinkRepository::find_by_external_id` 已存在的本地关联豁免范围过滤进入 `upsert_multica_issue`（`Label` 范围与新关闭单仍按范围过滤）；`previously_closed` 双字段均识别 `"closed"` 与 `"done"`。
   - 单条刷新（`refresh_issue_remote_availability`）与重试恢复（`apply_issue_recovery` 的 `Retry` 分支）经 `view_remote_issue`（`src-tauri/src/features/issue/github_issue_mirror/cli.rs`）保留响应文本，经 `parse_remote_issue_view` 严格按 JSON 解析为有效 `RemoteIssue`（非法 JSON 返回 `Err(ForgeIssueError::Unparseable)`），再由 `apply_probe_remote_issue_if_active`（`src-tauri/src/features/issue/unavailable_recovery_probe.rs`）在解析返回 `Err` 时跳过状态迁移并返回 `Ok(false)`（兼容极简非 JSON 输出并保留探测可用结论），正常解析时应用状态迁移；状态变更时广播 `issue-sync-changed`、`issue-detail-changed` 与 `project-list-changed`（`reason="issue_activity"`）。
   - 手动关联（`src-tauri/src/features/issue/link_existing_service.rs`）在 `with_savepoint` 内按 `decide` 推进本地状态、写入 `remote_closed_while_running` / `remote_reopened` 与 `actor_kind='remote'` 动作；状态变更时无论 `pull` 或 `manual_push` 均广播 `issue-sync-changed` 与 `project-list-changed`（`reason="issue_activity"`）。
5. **迁移 `0087` 存量纠偏**：
   - 在 `0087_remote_close_retry_and_closed_sync_backfill.sql` 中，对 `del = 0 AND status IN ('planning', 'backlog', 'review', 'blocked')` 且存在未 `kept_local` / `unlinked` 的 `issue_external_refs(remote_state = 'closed')` 或 `issue_links(remote_lifecycle IN ('closed', 'done'))` 的存量 Issue，先写 `issue_actions(action_type = 'issue_status_changed', actor_kind = 'remote')`（保留原 `from` → `completed`）再迁入 `completed` 并单调更新时间戳；`running` 仅置位 `remote_closed_while_running = 1`；排除 `cancelled`、`completed`、`del = 1`、`kept_local` 与 `unlinked`。
6. **前端统一重试弹窗与全入口接线**：
   - 在 `src/shared/issues/` 抽离共享类型（`src/shared/issues/remote-close-types.ts`）、单确认按钮防误关弹窗（`RemoteCloseRetryDialog`，默认勾选且按 `attemptId` 重置，展示原因/详情/`failedTargets`）与 Hook / 辅助函数（`useRemoteCloseRetryPrompt`、`extractRemoteCloseRetryPromptFromError`、`extractRemoteCloseRetryPromptFromFlowResult`、`advanceIssueStatusWithRemoteCloseRetry`）；新增 `completionRemoteClose.*` 双语文案。
   - 在 `src/features/issues/issue-completion/completion-flow-client.ts` 将 `requestRemoteCloseRetryDecision` 设为可选且缺省显式抛错，`remoteCloseDecision` 一次性消费条件展开；单项目 Issues、Session 任务页（弹窗期间压制 `isCompletionLoadingDialogOpen`）与 All 态全局看板（加防重入与卸载守卫）三处统一接线，并清洗 `promptRemoteCloseRetry` 占位消息与失败目标列表。

## 后果

- **用户可控且不再静默失步**：主动完成遇到远端关单失败时即时可见、可勾选重试或显式跳过；刷新或重启后仍停留在 `prompting_remote_close_retry`，续接不重复合并代码。
- **不双发也不误删**：主动完成不入队关闭 Outbox，避免用户显式跳过后后台又悄悄关掉远端；`worktree_already_reconciled` 收紧避免保留的 External worktree 被误标 `cleaned`。
- **存量与增量对账收敛**：非 `All` 范围、Multica `AllOpen` / `"done"`、单条刷新、手动关联与迁移 `0087` 补齐全部已关闭同步盲区，同时严格不扩大新导入范围。
- **受控代价**：主动完成关单会短暂等待 Forge / Tracker CLI 网络响应；仅关单本身同步化，交付摘要评论与 PR/MR 合并写回仍保持离线韧性。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 继续完全异步入队关闭 Outbox，仅在失败后弹出 toast | 无法在完成当下阻止状态失步，也难以让用户决定「重试关单还是跳过完成」 |
| 将交付摘要评论与 PR/MR 合并写回一并改为同步阻塞 | 扩大阻塞面与失败回滚复杂度，摘要评论和 PR 合并后写回本就适合 Outbox 退避投递 |
| 非 `All` 范围直接把主列表改成拉取 `[Open, Closed]` 并全量导入 | 会把大量历史已关闭远端 Issue 误导入本地看板，违背用户同步范围配置 |
| 跳过关单时仍保留关闭 Outbox 或复用旧通用 `Begin`/`Cancel` 恢复 | 会违背用户跳过意图，或导致重启续接误重入 git 检查与重复合并 |
| 允许 `PromptRemoteCloseRetry` 通过遮罩/Esc 关闭 | 用户可能误以为完成已完成或关单已取消，导致流程悬挂在等待态 |

## 代码事实来源

- 迁移与测试：`src-tauri/migrations/0087_remote_close_retry_and_closed_sync_backfill.sql`、`src-tauri/src/db/migration_0087_tests.rs`、`src-tauri/src/db/migration_0087_guards_tests.rs`、`src-tauri/src/db/issue_external_ref_repository.rs`（`list_tracked_open_numbers`、`list_closed_ref_active_issues`）、`src-tauri/src/db/issue_link_repository.rs`（`find_by_external_id`）
- 跨端 DTO：`src-tauri/src/types/issue_completion.rs`（`IssueCompletionPhase`、`RemoteCloseDecision`、`RemoteCloseErrorInfo`、`CompleteIssueFlowInput`、`CompleteIssueFlowAction`、`CompleteIssueFlowResult`）、`src-tauri/src/types/issue.rs`（`AdvanceIssueStatusInput`）、`src/shared/issues/remote-close-types.ts`、`src/features/issues/issue-commands.ts`、`src/shared/commands/__parity__/rust-dto-signatures.json`
- 完成期同步关单与状态机：`src-tauri/src/features/issue/completion/remote_close.rs`（`RemoteCloseOutcome`、`close_remote_links_before_completion`、`try_close_before_commit_completion`、`serialize_remote_close_error`、`apply_remote_close_retry_state`、`remote_close_failed_command_error`）、`src-tauri/src/features/issue/completion/writeback_store.rs`（`after_local_completion_with_options`）、`src-tauri/src/features/issue/completion/state_machine.rs`（`RemoteCloseMode`）、`src-tauri/src/features/issue/completion/flow.rs`、`src-tauri/src/features/issue/completion/use_case.rs`、`src-tauri/src/features/issue/completion/effect_interpreter.rs`、`src-tauri/src/features/issue/outbox_state_ops.rs`（`handle_set_state`）、`src-tauri/src/features/issue/outbox_tracker.rs`（`resolve_tracker_port_for_link_with_secrets`）、`src-tauri/src/features/issue/stage_transition_execution.rs`、`src-tauri/src/features/issue/service.rs`（`advance_issue_status_without_remote_close`）、`src-tauri/src/features/issue/commands.rs`、`src-tauri/src/features/agent_session/service.rs`、`src-tauri/src/features/workflow/engine/runtime_effects.rs`
- 远端已关闭对账、刷新与手动关联：`src-tauri/src/features/issue/github_issue_mirror/sync.rs`、`src-tauri/src/features/issue/github_issue_mirror/sync_upsert.rs`、`src-tauri/src/features/issue/github_issue_mirror/sync_reconcile.rs`、`src-tauri/src/features/issue/github_issue_mirror/cli.rs`（`view_remote_issue`、`parse_remote_issue_view`）、`src-tauri/src/features/issue/multica/sync.rs`、`src-tauri/src/features/issue/multica/sync_upsert.rs`、`src-tauri/src/features/issue/unavailable_recovery.rs`（`refresh_issue_remote_availability`、`apply_issue_recovery`）、`src-tauri/src/features/issue/unavailable_recovery_probe.rs`（`apply_probe_remote_issue_if_active`）、`src-tauri/src/features/issue/link_existing_service.rs`、`src-tauri/src/features/issue/link_commands.rs`
- 前端共享件、入口接线与文案：`src/shared/issues/remote-close-retry-dialog.tsx`（`RemoteCloseRetryDialog`）、`src/shared/issues/use-remote-close-retry-prompt.ts`（`useRemoteCloseRetryPrompt`、`extractRemoteCloseRetryPromptFromError`、`extractRemoteCloseRetryPromptFromFlowResult`、`advanceIssueStatusWithRemoteCloseRetry`）、`src/features/issues/issue-completion/completion-flow-client.ts`（`runCompletionFlow`）、`src/features/issues/issue-completion/issue-completion-prompts.tsx`（`IssueCompletionPrompts`）、`src/features/issues/use-issue-completion-flow.ts`（`useIssueCompletionFlow`）、`src/features/issues/use-issue-completion-resolution.ts`（`useIssueCompletionResolution`）、`src/features/issues/issues-activity.tsx`、`src/features/agents/use-agent-session-completion-flow.ts`（`useAgentSessionCompletionFlow`）、`src/features/agents/use-agent-session-completion-resolution.ts`（`useAgentSessionCompletionResolution`）、`src/features/agents/use-session-lifecycle-actions.ts`、`src/features/agents/single-window/single-window-sessions-pane-props.ts`（`buildCompletionPromptsRenderProps`）、`src/features/agents/single-window/single-window-sessions-pane.tsx`、`src/app/single-window/single-window-workbench-app.tsx`、`src/app/single-window/use-global-issues-board-data.ts`（`useGlobalIssuesBoardData`）、`src/app/single-window/single-window-global-issues-board.tsx`（`SingleWindowGlobalIssuesBoard`）、`src/shared/i18n/locales/zh.json`、`src/shared/i18n/locales/en.json`
- 聚焦测试：`src/features/issues/issue-completion-remote-close.test.tsx`、`src/features/agents/session-completion-remote-close.test.tsx`、`src/app/single-window/global-issues-board-remote-close.test.tsx`、`src/app/single-window/single-window-workbench-completion-prompts.test.tsx`
- 相关决策：[0073](./0073-unified-issue-links-tracker-port-and-outbox.md)
- 领域语言、状态机与契约：`CONTEXT.md`（「Issue 完成写回」「远端状态」）、`docs/domain/state-machine.md`、`docs/architecture-design/tauri-contract.md`
