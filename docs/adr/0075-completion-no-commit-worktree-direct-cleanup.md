# 0075. 完成流无新增提交时直接清理 Worktree 与工作分支

## 状态

采纳（已执行）。

## 背景

Session 页与 Issue 看板/详情的完成入口分别路由到关联 Issue 完成流与独立 Agent Session 完成流。两条完成流在隔离 worktree 收尾时共用 `src-tauri/src/git/worktree.rs` 的 `reconcile_worktree`，当前无条件调用 `rebase_and_fast_forward`（校验主仓库与 worktree 均干净、在 worktree 执行 `git rebase`、在主仓库来回切换目标分支并执行 `git merge --ff-only`）。

同时，在已识别 GitHub / GitLab 宿主的项目中，Issue 完成流进入对账前仍会按项目配置弹出完成方式选择窗或直接尝试创建 PR/MR。当工作分支在 worktree 内自基线创建后根本没有新增提交时，系统不仅耗费切出与合并开销，还可能因主仓库存在未提交改动而被误阻断，或触发无意义的空 PR/MR 流程。

## 决定

1. **双流统一生效与双重祖先判定**：关联 Issue 完成流与独立 Agent Session 完成流统一应用无提交优化。当且仅当工作分支与 worktree 当前 `HEAD` 均已是目标分支的祖先（通过 `src-tauri/src/git/worktree.rs` 的 `is_branch_merged` 对工作分支及 worktree `HEAD` 分别判定，覆盖建盘后零提交、目标分支前进但工作分支零提交、以及提交已被手动合入目标分支的场景）时，判定为相对目标分支无新增提交，直接跳过 rebase、目标分支检出与合并，仅执行 worktree 目录与工作分支清理；探测异常（如分支元数据缺失）时保守回退原对账路径。
2. **跳过完成方式弹窗与空 PR/MR**：在 Issue 完成流中，当已识别 GitHub / GitLab 宿主项目的隔离 worktree 判定为无新增提交时，直接跳过完成方式选择弹窗与已保存的自动创建 PR/MR 动作，直接进入清理与完成收尾；若项目启用了远程 Issue 完成写回仍照常执行。
3. **主仓库脏放行、Worktree 自身脏仍受保护**：无新增提交路径不会检出或改写主仓库，因此不校验目标分支工作区干净度（不触发 `target_worktree_dirty` 阻断）；但 Agent worktree 自身存在未提交改动时，仍须先经过既有 dirty 三选（自动提交 / 不提交并丢弃 / 取消，沿用 [ADR-0026](./0026-completion-skip-discards-worktree-dirty.md)），仅在用户选择 `Skip` 丢弃未提交改动后进入免合并直接清理；未选 `Skip` 且 worktree 仍脏时继续以 `workspace_worktree_dirty` 阻断，严禁静默强删未提交修改。
4. **守住外部 Worktree 与共享租约安全边界**：外部或漂移 worktree 仍须弹确认框由用户决定是否清理（沿用 `CONTEXT.md`「Worktree 所有权」与 [ADR-0010](./0010-worktree-lifecycle-deep-module.md) 对账 API 中性原则），用户确认删除后复用同一免合并直接清理路径，选保留则直接完成不删盘；Git 进行中操作前置拦截、Worktree 引用计数归零门禁与技能物化兜底守卫保持不变；本次为纯后端优化，不新增前端弹窗或改动 Tauri DTO。

## 后果

- 零提交 worktree 标记「完成」不再触发主仓库来回切分支与 rebase，完成耗时显著下降且不受主仓库未提交改动影响。
- 已识别 GitHub / GitLab 宿主项目在零提交时不再弹出无意义的完成方式弹窗或自动发起空 PR/MR，本地与远程 Issue 写回仍一致完成。
- 同时校验工作分支与 worktree 当前 `HEAD` 均为目标分支祖先，并保留 worktree dirty 三选与外部 worktree 删除确认，避免孤立提交或未提交改动被静默丢弃。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 仅当工作分支与目标分支 commit SHA 完全一致时跳过合并 | 若期间目标分支有新提交前进，零提交 worktree 仍会触发耗时 rebase 与切分支合并 |
| 无新增提交时仍保留完成方式弹窗与自动 PR/MR 动作 | GitHub / GitLab 项目零提交时体验割裂，或发起空 PR/MR 直接报错阻断 |
| 只要无新增提交就跳过 worktree dirty 三选或跳过外部 worktree 删除确认 | 会静默破坏 worktree 中尚未提交的改动，或未经确认删除用户自有工作区 |

## 代码事实来源

- `CONTEXT.md`（「完成后是否确认合并方式」「Worktree 对账」「Worktree 所有权」「Worktree 引用计数」）
- 相关：[ADR-0010](./0010-worktree-lifecycle-deep-module.md)、[ADR-0026](./0026-completion-skip-discards-worktree-dirty.md)
- `src-tauri/src/git/worktree.rs` 的 `worktree_has_no_new_commits`、`reconcile_worktree`、`is_branch_merged`、`rebase_and_fast_forward`、`cleanup_worktree`、`discard_worktree_changes`
- `src-tauri/src/features/issue/completion/closeout.rs` 的 `route_closeout`、`applied_saved_closeout`
- `src-tauri/src/features/issue/completion/state_machine.rs` 的 `advance`、`CompletionWorld`
- `src-tauri/src/features/agent_session/standalone_complete.rs` 的 `complete_standalone_agent_session`
