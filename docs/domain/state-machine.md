# 领域状态机

本文档汇总会改变用户可见业务流程的稳定状态。字段定义和真实校验以 `src-tauri/src/types/`、feature service（`src-tauri/src/features/**/service.rs`）和 migration 为准。

## Issue 与 Agent Session

| 实体          | 状态                             | 允许的核心迁移                                                               | 不变量                                                    |
| ------------- | -------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------- |
| Issue         | `backlog`                        | 创建；成功启动关联会话后进入 `running`                                       | 启动失败仍保持 `backlog`                                  |
| Issue         | `running`                        | `mark_issue_review` → `review`                                               | 同一活动 Issue 最多一个未软删除的关联 session             |
| Issue         | `review`                         | 经统一 completion flow → `completed`                                         | 继续给 Agent 发消息不退回 `running`，不创建第二个 session |
| Issue         | `completed`                      | 仅可回退到 `backlog`                                                         | 不可进入 `running`/`review`；不提供 Run/再次完成主路径；可 summary、日志、诊断与退回待办 |
| Agent Session | `running`                        | provider 正常关闭 → `closed`；异常退出 → `crashed`；重启无法恢复 → `stopped`；独立完成归档 → `closed`（`archive/`） | session 状态不等同 Issue `review`                         |
| Agent Session | 未归档 `closed` / `crashed` / `stopped` | 进程退出后仍保留 `session-logs/runtime/` 运行日志；关联 `running`/`review` Issue（或显式重开 `completed` Issue）与独立会话均可经 `resume_agent_session` → `running` | 不自动完成关联 Issue；未归档独立会话可续接、可切展示形式、可触发独立完成，不可「打开原始会话」 |
| Agent Session | 已完成归档独立会话（`closed` + `archive/`） | `complete_standalone_agent_session` 写入终态，不可回退或重开 | 须同时满足 `issue_id IS NULL`、`status = 'closed'` 与 `log_path` 位于 `session-logs/archive/`（`is_completed_standalone_session` / `isCompletedStandaloneSession`）；只读归档回看，禁止自动或手动续接（`completedStandaloneSessionCannotRun`）、禁止切换展示形式（`standaloneSessionNotSwitchable`）与重复完成（`standaloneSessionAlreadyCompleted`），支持「打开原始会话」 |
| Attention     | `none` / `requested`             | `set_agent_session_attention`                                                | 仅会话提示状态，不是 Issue 状态                           |

Issue 状态变化由 Rust 后端 编排；前端不得直接写 SQLite 或伪造状态。新增状态变更必须同时写入 `issue_actions`、`session_events` 或完成记录中的适当审计事实。

GitHub Issue 镜像另有一条远端开/关轴，不替代本地工作流状态。同步规则：

| 远端事实 | 本地状态 | 结果 |
| --- | --- | --- |
| 首次 open | 无 | 新建 `source=remote`，状态 `backlog` |
| 首次 closed | 无 | 新建 `source=remote`，状态 `completed`，不创建 Session |
| 远端关闭 | `backlog` / `review` | 改为 `completed`，新增一条 `actor_kind=remote` 的 `issue_status_changed` |
| 远端关闭 | `running` | 状态不变，不写完成动作，列表标记远端已关闭 |
| 远端关闭 | `completed` | 不新增状态动作 |
| 远端重开 | `completed` 且无关联 Session | 改为 `backlog`，新增一条状态动作 |
| 远端重开 | `completed` 且有关联 Session | 保持 `completed`，列表标记远端已重开 |
| 远端仍 open 或变为 open | `backlog` / `running` / `review` | 本地状态不变 |
| `del=1` | 任意 | 不清除删除标记，不更新可见内容，看板不显示 |

pull request 不导入。仅本地模式跳过同步。凭据过期、命令失败或无法解析时保留已有 Issue。

## Turn 与权限

| 事实                   | 写入方                        | 前端职责                                                           |
| ---------------------- | ----------------------------- | ------------------------------------------------------------------ |
| `is_turn_running`      | Rust 后端                     | 根据 stream event 显示处理中；不自行置位                           |
| turn 完成/失败/取消    | provider → `AgentStreamEvent` | reducer 更新消息流与控件可用性                                     |
| `permission_requested` | Codex provider                | 展示动作，调用 `respond_agent_permission`；Claude 不假定存在该事件 |
| `seq` / `epoch`        | Rust broadcaster              | 用于去重、顺序和重建对齐                                           |

## Issue 完成 flow

`issue_completion_flows.phase` 的值为 `detecting_workspace`、`prompting_dirty_decision`、`auto_committing`、`confirming_continue_after_commit`、`reconciling_worktree`、`confirming_worktree_cleanup`、`completed`、`cancelled`、`blocked`。其中 `completed`、`cancelled` 是 flow 终态；`blocked` 需要显示原因并允许业务规定的恢复路径。

完成的对外 action 为 `completed`、`prompt_dirty_decision`、`waiting_auto_commit`、`confirm_continue_after_commit`、`confirm_worktree_cleanup`、`blocked`、`cancelled`。UI 以 action 驱动弹框，不根据局部猜测跳过 flow。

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
