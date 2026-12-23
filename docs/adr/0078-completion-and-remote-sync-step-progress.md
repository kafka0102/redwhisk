# 0078. 任务完成流程与变更页远端操作采用动态多步进度弹窗

## 状态

采纳（已执行）。

## 背景

在 Issue / 独立 Agent Session 完成流程以及变更 Activity 推送/拉取/同步操作中，单次阻塞 Tauri command 内部会串行执行多个可能耗时明显的步骤（例如 Worktree 变基合并、大目录清理、远端推送、PR/MR 创建、同步关闭远端 Issue、以及安全推送前的远端 fetch 与可选快进合并）。当前前端均仅展示单行加载弹窗（`LoadingDialog`），用户既无法得知本次是否需要合并代码，也无法判断长等待卡在哪一环节。

同时，启动准备阶段已沉淀基于 Tauri 事件驱动真实阶段推进的 `StepProgressDialog`（见 [ADR-0037](./0037-issue-session-start-progress-event.md)），可在同一阻塞调用内精确呈现总步数与当前进展。

## 决定

1. **覆盖范围与单步回退**：统一升级「任务完成流程（Issue 完成与独立 Agent Session 完成）」与「变更页有 upstream 的远端操作（安全推送、双向同步、单向拉取）」为动态多步进度弹窗（复用 `src/components/ui/step-progress-dialog.tsx` 的 `StepProgressDialog` 样式）；无 upstream 的单次推送/拉取、无 Session 且无需关闭远端的纯本地完成、以及无 Worktree 的独立 Session 单步归档均维持单行 `LoadingDialog`（`src/components/ui/loading-dialog.tsx`），避免无意义的多步包装。
2. **单次命令 + 实时事件动态步骤清单**：不将原子完成或远端同步命令拆成多次前端 RPC；后端在单次阻塞命令内完成路由探测后，经 Tauri 进度事件下发本轮真实步骤计划并单调推进阶段，不展示假进度或「已跳过」占位行：
   - **Issue 完成 · 合并到目标分支（Worktree 有新提交）**：检测工作区状态 →（仅跳过未提交改动时含：丢弃未提交改动）→ 变基并合并到目标分支 → 清理 Worktree 与分支 →（按需：关闭远端 Issue）→ 归档会话并标记完成。
   - **Issue 完成 · 无需合并代码**：沿用 [ADR-0075](./0075-completion-no-commit-worktree-direct-cleanup.md) 与 [ADR-0077](./0077-sync-remote-close-retry-on-completion-and-closed-reconciliation.md)，在「检测工作区状态」旁用副信息标明「无需合并」。Worktree 无新增提交时仅保留清理 Worktree 与分支及按需丢弃改动/关闭远端/归档；当前分支或保留外部 Worktree 时直接进入按需关闭远端与归档；无 Session 且需关闭远端时展示「关闭远端 Issue → 标记为已完成」两步。
   - **Issue 完成 · 创建或关联 PR/MR**：检测工作区状态 → 推送工作分支 → 创建或关联 PR/MR → 归档会话并标记完成。
   - **独立 Session 完成**：有 Worktree 时按是否有新增提交走「检测 → [丢弃] → 合并 → 清理 → 归档」或「检测（无需合并）→ [丢弃] → 清理 → 归档」。
   - **变更页有 upstream 远端操作**：沿用 [ADR-0031](./0031-changes-safe-push-ff-only.md) 安全推送语义。安全推送按真实分支关系展示「拉取远端状态 →（仅 behind 可快进时含：快进合并上游）→ 推送提交到远端」；单向拉取展示「拉取远端更新 → 整合本地提交」；双向同步合并为连续三步「拉取远端更新 → 整合本地提交 → 推送提交到远端」，不将内部重复 fetch 拆成四步。
3. **分级阻塞策略与让位不变量**：
   - 后端命令执行期间严格阻塞、不可手动关闭（与启动期 `StepProgressDialog` 及变更页既有行为一致）；
   - 唯独完成流程进入等待 Agent 自动提交（`waiting_auto_commit`）阶段时，开放进度弹窗右上角关闭按钮，允许用户收起遮罩查看 Agent 会话进展；
   - 遇任意人工决策弹窗（dirty 三选、完成方式选择、外部 Worktree 清理确认、远端关闭失败重试）或失败/阻塞态（合并冲突、目标分支脏、拉取冲突中止、推送分叉、远端关闭失败等）时立即收起进度弹窗，由既有交互/冲突交接/报错弹窗接管，严禁双层遮罩叠加；决策提交后按新路径恢复精准步骤弹窗。
   - Issues 看板从 `running` 直接标记完成（先将状态置为 `review` 再进完成流程）时需避免两个加载弹窗闪烁切换。
4. **先出原型再落地实现**：下游实现前先交付覆盖上述全部典型路径的交互原型（重点展示无需合并直接完成、Worktree 无新提交直清、合并到目标分支、创建 PR/MR、等待自动提交可关闭态，以及变更页安全推送/双向同步与无 upstream 对照）。

## 后果

- 用户在耗时完成或推送场景可直观看到总步数、当前卡点与「是否需要合并代码」，消除「正在推送…」长等待焦虑。
- 维持既有原子命令边界与 [ADR-0012](./0012-completion-effect-interpreter-deep-module.md) 的 effect 解释执行结构，不扩大跨端失败回滚面。
- 实现期需在 `docs/architecture-design/tauri-contract.md` 登记新进度事件契约，并在前端 `StepProgressDialog` 增加可选的受控可关闭能力（默认仍不可关闭，仅 `waiting_auto_commit` 开启）。
- 变更页双向同步由两段串行调用合并为统一的 3 步进度展示，需确保 pull 成功 push 失败时仍立即收起进度并刷新本地计数与冲突弹窗。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 将完成流程或安全推送拆成多个前端串行 Tauri command | 扩大跨端事务与失败回滚面，且更容易产生状态漂移与重复探测 |
| 固定展示全量步骤骨架并将未执行步骤标为「已跳过」 | 视觉噪音大、右上角总步数无法反映真实工作量，且与现有 `StepProgressDialog` 动态口径不一致 |
| 仅改造任务完成流程、变更页维持单行「正在推送…」 | 未覆盖截图反馈的「正在推送…」长等待入口，也未能区分卡在 fetch 还是 push |
| 所有阶段均允许手动关闭，或所有阶段均禁止关闭 | 全禁关闭会导致等待 Agent 自动提交期间无法收起遮罩看输出；全开放关闭易让用户在 Git 写盘/删盘期间误以为可取消操作 |

## 代码事实来源

- 相关决策：[ADR-0012](./0012-completion-effect-interpreter-deep-module.md)、[ADR-0031](./0031-changes-safe-push-ff-only.md)、[ADR-0037](./0037-issue-session-start-progress-event.md)、[ADR-0075](./0075-completion-no-commit-worktree-direct-cleanup.md)、[ADR-0077](./0077-sync-remote-close-retry-on-completion-and-closed-reconciliation.md)
- 现有进度与加载组件：`src/components/ui/step-progress-dialog.tsx`（`StepProgressDialog`）、`src/components/ui/loading-dialog.tsx`（`LoadingDialog`）、`src/shared/agents/session-start-progress.ts`（`buildSessionStartSteps`）
- 完成流程前端：`src/features/issues/issues-activity.tsx`、`src/features/issues/use-issue-completion-flow.ts`（`useIssueCompletionFlow`）、`src/features/issues/issue-completion/completion-flow-client.ts`（`runCompletionFlow`）、`src/features/issues/use-issues-completion-dialog-state.ts`（`useIssuesCompletionDialogState`）、`src/shared/issues/completion-progress-types.ts`（`COMPLETION_PROGRESS_EVENT`、`isCompletionProgressEvent`）、`src/shared/issues/completion-progress-model.ts`（`reduceCompletionProgress`、`buildCompletionProgressView`）、`src/shared/issues/use-completion-progress.ts`（`useCompletionProgress`）、`src/shared/issues/completion-progress-dialog.tsx`（`CompletionProgressDialog`）、`src/app/single-window/single-window-global-issues-board.tsx`（`SingleWindowGlobalIssuesBoard`）、`src/features/agents/session-pane/session-action-dialogs.tsx`（`SessionActionDialogs`）、`src/features/agents/use-agent-issue-completion-progress.ts`（`useAgentIssueCompletionProgress`）、`src/features/agents/use-agent-session-completion-flow.ts`（`useAgentSessionCompletionFlow`）、`src/features/agents/use-standalone-completion-progress.ts`（`useStandaloneCompletionProgress`）、`src/features/agents/use-standalone-session-completion.ts`（`useStandaloneSessionCompletion`）
- 变更页远端操作前端：`src/features/changes/changes-branch-more-menu.tsx`（`ChangesBranchMoreMenu`）、`src/features/changes/use-sync-changes-action.tsx`（`useSyncChangesAction`）、`src/shared/workspace/workspace-remote-progress-types.ts`（`WORKSPACE_REMOTE_PROGRESS_EVENT`、`isWorkspaceRemoteProgressEvent`）、`src/features/changes/workspace-remote-progress-model.ts`（`reduceWorkspaceRemoteProgress`、`buildWorkspaceRemoteProgressView`）、`src/features/changes/use-workspace-remote-progress.ts`（`useWorkspaceRemoteProgress`）、`src/shared/workspace/workspace-commands.ts`（`BranchSyncStatus`）
- 完成流程与远端操作后端：`src-tauri/src/types/completion_progress.rs`（`CompletionProgressEvent`）、`src-tauri/src/types/workspace_remote_progress.rs`（`WorkspaceRemoteProgressEvent`）、`src-tauri/src/features/issue/commands.rs`（`complete_issue_flow`）、`src-tauri/src/features/issue/completion/state_machine.rs`（`Effect`、`advance`）、`src-tauri/src/features/issue/completion/effect_interpreter.rs`、`src-tauri/src/features/issue/completion/progress.rs`（`COMPLETION_PROGRESS_EVENT`）、`src-tauri/src/git/worktree.rs`（`reconcile_worktree`、`rebase_and_fast_forward`、`cleanup_worktree`、`discard_worktree_changes`）、`src-tauri/src/git/worktree_reconcile.rs`（`reconcile_worktree_with_progress`）、`src-tauri/src/git/change_request.rs`（`publish_change_request`、`publish_change_request_with_progress`）、`src-tauri/src/features/agent_session/standalone_complete.rs`、`src-tauri/src/features/agent_session/workspace_commands.rs`（`pull_project_worktree`、`push_project_worktree`）、`src-tauri/src/features/agent_session/workspace_remote_progress.rs`（`WORKSPACE_REMOTE_PROGRESS_EVENT`）、`src-tauri/src/git/remote/mod.rs`（`pull_with_progress`、`push_with_progress`）
