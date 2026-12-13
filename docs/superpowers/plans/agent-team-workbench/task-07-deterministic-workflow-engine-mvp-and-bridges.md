# 任务 07：Rust 确定性工作流引擎 MVP、持久暂停、`submit_gate_result` 与双向桥

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
| GitHub Issue | [#20](https://github.com/kafka0102/redwhisk/issues/20) |
| 前置依赖 | [任务 02（`#15`）](./task-02-loosen-issue-session-1to1-and-worktree-refcount.md)、[任务 03（`#16`）](./task-03-studio-nav-global-agents-and-dual-track-skills.md)、[任务 04（`#17`）](./task-04-global-teams-workflows-and-multi-link-labels.md)、[任务 05（`#18`）](./task-05-issues-board-pr-flow-detail-and-smart-launch.md)、[任务 06（`#19`）](./task-06-execution-workbench-tabs-rail-and-unified-composer.md) |
| 直接后续 | [任务 08（`#21`）](./task-08-team-collab-streaming-steer-and-auto-fold.md)、[任务 09（`#22`）](./task-09-unified-issue-links-tracker-port-and-outbox-sync.md) |
| 总计划 | [README](./README.md) |

---

## 目标

自研落地 Rust 确定性工作流状态机 MVP（仅编排 Issue「进行中」内部阶段）：启动时冻结「工作流 + 小队 + 临时覆盖」快照，按 4 类原语与 DAG 边、`rejectTo` 严格上游返工（默认上限 `1` 轮）自动调度节点会话或脚本门禁，实现持久暂停与重启恢复、一次一会话独立 stdio MCP `submit_gate_result`，以及「自由对话 → 工作流」和「节点 → 真实 Session」双向桥。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入代码与前序任务完成记录为唯一基准。
- **承接任务 02（`#15`）**：
  - `start_agent_session`（`StartAgentSessionInput` 定义于 `src-tauri/src/types/agent_session.rs` ↔ `src/features/issues/issue-commands.ts`）已新增 4 个可选字段：`sessionKind`（`AgentSessionKind`）、`parentSessionId`、`workflowRunNodeId`、`reuseExistingWorktree`；命中任一多会话信号时放行 `backlog` / `running` / `review` 并在启动后迁回或维持 `running`（`planning` / `blocked` / `cancelled` / `completed` 仍拒绝为 `onlyBacklogCanStart`）。
  - `src-tauri/src/features/agent_session/multi_session_launch.rs` 已内置父会话同项目同 Issue 校验（`parentSessionNotFound` / `parentSessionMismatch`）、同 `(issue_id, workflow_run_node_id)` 仅对 `del = 0 AND status != 'closed'` 的活跃排重（节点结束置为 `closed` 后返工重跑可重开），以及 `WorkspaceMode::Worktree` 优先复用同 Issue 已登记有效 RedWhisk 托管 Worktree（跳过重建与 `setup_command` 并递增租约引用计数，未知残留目录仍报 `IssueWorktreeOccupied`）。
  - Worktree 租约（`managed_worktrees` + `worktree_session_refs`）在 `ref_count` 归零时仅标记 `'released'` 而**不自动删盘**（保护节点交接、待验收与打回返工复用），仅显式清理或 `complete_issue_flow` 对账清盘前校验无其他活跃租约（否则返回 `worktreeInUse`）。
  - `list_issue_agent_sessions`（`ListIssueAgentSessionsResponse`）提供节点会话列表与 `IssueSharedWorktreeInfo`（含 `activeSessionIds` 与 `refCount`），可直接用于节点 ↔ 真实 Session 映射与工作流运行态关联。
- **承接任务 03（`#16`）**：
  - 任务级指针式/兜底物化与回滚核心位于 `src-tauri/src/agent_skill/materialization/mod.rs`（`materialize_session_skills`、`rollback_session_materialization`）及服务层衔接 `src-tauri/src/features/agent_session/skill_materialization.rs`（与 `skill_materialization_launch.rs`），按 Claude `--plugin-dir`（`pointer_cli`）、Codex 隔离 `CODEX_HOME`（`codex_home`）及兜底发现目录 + 进程级 `GIT_CONFIG_COUNT=1` / `core.excludesFile` 防污染 + Worktree 级引用清单安全回滚注入 `skillIds`。
  - 每次物化经 `SkillDeliveryReceiptRepository`（`src-tauri/src/db/skill_delivery_receipt_repository.rs`）持久化至 `skill_delivery_receipts`（外键 `ON DELETE CASCADE` 到 `agent_sessions`），并暴露 `list_session_skill_receipts`（`src-tauri/src/features/agent_session/skill_materialization_commands.rs`）供节点/回执校验。
  - **审查交接关注点**：① `resume_tui_agent_session` 与 `relaunch_tui` 暂未对称重建技能注入（及结构化续接/重拉失败控制目录清理），工作流节点续接/重拉如携带技能需同步补齐；② 结构化兜底会话 `running` 期间触发完成流程时 `read_git_snapshot` 暂未携带 `core.excludesFile`。
- **承接任务 04（`#17`）**：
  - **已落盘 Schema（`src-tauri/migrations/0076_agent_teams_workflows_and_multi_link_labels.sql`）**：`agent_teams`（含 `is_default` 全局单默认偏索引、`enable_leader`、`leader_member_id`、`max_dispatch_rounds >= 1`）、`team_members`（含 `agent_profile_id`、`default_model`、`tool_permission`、`instructions`、`sort_order`）、`team_member_skills`（`requirement_kind`: `'required' | 'available'`）、`workflow_definitions`（含 `default_team_id`、`template_key`、`is_default` 全局单默认偏索引、`nodes_json`）、`label_workflows`、`label_skills` 及 `projects.default_workflow_id`（`ON DELETE SET NULL`）。
  - **只读冻结快照接口（`get_workflow_execution_snapshot`）**：Rust 命令位于 `src-tauri/src/features/workflow/commands.rs`（仓储查询位于 `src-tauri/src/db/workflow_snapshot_query.rs`），TS wrapper 为 `src/shared/commands/workflow-commands.ts` 的 `getWorkflowExecutionSnapshot`。入参可选 `GetWorkflowExecutionSnapshotInput { workflowId?: number }`（`None` 时自动取全局默认 `is_default = 1` 工作流），返回 `WorkflowExecutionSnapshot { workflow, team, members }`，其中每项 `WorkflowSnapshotMember`（`src-tauri/src/types/workflow.rs`）已聚合 `member: TeamMemberRecord`、`agentProfile: WorkflowSnapshotAgentProfile | null`、`requiredSkills: WorkflowSnapshotSkill[]` 与 `availableSkills: WorkflowSnapshotSkill[]`（含 `sourceKind`、`summary`、`managedPath`），供 T07 创建 `workflow_runs` 时一次性冻结快照。
  - **原语与删除引用不变量**：`WorkflowNodeConfig` 仅含 4 类原语（`interactive` / `agent` / `script` / `approval`），`maxReworks` 默认 `1`、`timeoutSec` 默认 `300`；`save_workflow_definition` 已严格校验 `rejectToNodeId` 必须指向严格上游节点（`j < i`）且 `teamMemberId` 属于 `defaultTeamId` 活跃成员；小队/成员/工作流/技能删除均已接入删前影响查询与级联清理（不会在未确认时保留悬空成员引用）。
- **承接任务 05（`#18`）**：
  - **标准化启动载荷与 T07 替换点**：`src/features/issues/issue-run/smart-launch-model.ts` 已正式导出 `WorkflowNodeOverride`、`WorkflowLaunchPayload`（`{ mode: "workflow", workflowId, teamId, overrides }`）、`DirectLaunchPayload`（`{ mode: "direct", agentProfileId, model, skillId }`）与 `SmartLaunchPayload`；当前 `submitIssueRunLaunch`（`src/features/issues/issue-run/issue-run-submit.ts`）通过 `resolveWorkflowTransitionLaunch` 过渡调用 `startAgentSession` 启动首个启用 AI 节点会话，T07 可直接替换为确定性工作流引擎启动入口。
  - **后端 `planning` 启动放行**：`validate_issue_session_launch_policy`（`src-tauri/src/features/agent_session/multi_session_launch.rs`）已放行 `IssueStatus::Planning` 与 `IssueStatus::Backlog` 的单会话及多会话启动，T07 调度工作流首节点或直接会话时无需重复放宽 `planning` 策略。
  - **项目默认工作流与本地评论基础设施**：`ProjectSummary`、`ProjectListItem`（`src-tauri/src/types/project.rs`）与 `ProjectRecord` 已包含 `defaultWorkflowId`，`UpdateProjectSettingsInput` 支持三态 `default_workflow_id`；`add_issue_comment`（`src-tauri/src/features/issue/comment_commands.rs`）与 `issue-timeline-changed` 已提供标准本地评论写入与广播范式。
- **承接任务 06（`#19`）**：
  - **工作台壳层与待确认/卡片元信息注入点**：`UseSingleWindowWorkbenchOptions`（`src/app/single-window/use-single-window-workbench.ts`）已提供 `externalWaitingConfirmSessionIds?: ReadonlySet<number>` 透传至 `useExecutionAttention`（`src/app/single-window/use-execution-attention.ts`）与 `execution-attention.ts`（`isSessionWaitingConfirmation`、`reconcileAttentionSnapshot`），T07 只需在 `SingleWindowWorkbenchApp`（`src/app/single-window/single-window-workbench-app.tsx`，已支持 `executionMetaBySessionId?: Readonly<Record<number, ExecutionDisplayMeta>>`）补充透传等待确认会话集合，即可驱动左导航「执行」角标与 `.exec-item--attention` 银白扫光；`ExecutionDisplayMeta`（`src/features/agents/single-window/execution-card-model.ts`）支持 `kind`（`"team" | "agent" | "chat"`）、`stageLabel`、`teamName`、`activeMemberAgentType`、`activeNodeStatus`（为 `"waiting_approval"` 时自动映射卡片确认红点与顶栏门禁主动作）。
  - **双向桥与右栏/多 Tab 宿主契约**：`SingleWindowSessionsPaneProps`（`src/features/agents/single-window/single-window-sessions-pane.tsx`）已定义 `executionMetaBySessionId`、`teamCollabContent`、`memberTabsBySessionId`（`SessionWorkspaceMemberTab[]`）、`teamMembersBySessionId`（`TeamMemberCardItem[]`）、`onOpenIssue`、`onPromoteToWorkflow`、`onApproveTeamGate`、`onRerunTeamUpstream`（注意当前 `SingleWindowWorkbenchApp` 尚未向上透传这组 `team*` / `onPromoteToWorkflow` / `onApproveTeamGate` / `onRerunTeamUpstream` props，T07 需在 `SingleWindowWorkbenchApp` 接入工作流态并透传）；未传 `onPromoteToWorkflow` 时拆分菜单与右抽屉默认条件隐去空壳按钮，传入后即时启用「转为工作流 / 升级为小队工作流」入口。
  - **右抽屉成员卡直开保活 Tab**：`ExecutionRightDock`（`src/features/agents/session-side-panel/execution-right-dock.tsx`）、`SessionSidePanel`（`src/features/agents/session-side-panel/session-side-panel.tsx`）与 `SessionSubagentPanel`（`src/features/agents/session-side-panel/session-subagent-panel.tsx`）均暴露 `onOpenMemberTab?: (member: TeamMemberCardItem) => void`，其中 `SingleWindowSessionsPane` 已将其桥接至 `workspaceCache.selectWorkspaceTabForSession(selectedSession.sessionId, makeMemberWorkspaceTab(member.sessionId))`（`makeMemberWorkspaceTab` 生成 `SessionWorkspaceTabs` 的 `member:${number}` 保活 Tab）；右栏「当前执行任务信息」抽屉已通过 `SessionSkillReceiptsSection`（`src/features/agents/session-side-panel/session-skill-receipts-section.tsx`）调用 `listSessionSkillReceipts` 展示技能物化回执。

---

## 范围与设计要求

### 1. Run 快照表与确定性状态机
- 新增 SQLite 迁移落盘 `workflow_runs` 与 `workflow_run_nodes`（含冻结的 JSON 快照、版本、`status` 含 `pending / running / waiting_approval / succeeded / skipped / stale / failed`、当前返工计数、开始与完成时间、关联 `session_id`）。
- 严格遵循设计约束：启动即冻结快照，编辑全局工作流或小队不影响在途 Run；所有等待态（`waiting_approval`、`interactive` 等待人点击完成）持久化落库，应用重启后可原样恢复等待。
- 全部启用节点成功后自动将 Issue 状态推进至 `review`（待验收）并通知执行列表状态流转；人工在待验收阶段打回时可回到指定节点重跑。

### 2. 四类原语执行与 `submit_gate_result` 通道
- **`interactive`（交互会话）**：开启真实 Session 与用户多轮对齐，仅当用户显式点击「完成本阶段」按钮才推进下游。
- **`agent`（AI 自动）**：订阅现有事件广播（参考 [事件广播器](../../../../src-tauri/src/agent/agent_event_broadcaster.rs)），并向该会话独立注入受控的一次性 stdio MCP 工具 `submit_gate_result(decision = pass | rework | fail | human, summary, artifacts)`：
  - `pass`：标记成功并自动启动下一启用节点（或等待 `require_confirm_after`）；
  - `rework`：若未超节点 `max_reworks`（默认 `1`），自动将中间下游节点标 `stale` 并打回 `reject_to_node_id` 重开新会话附带打回理由；超限则转 `waiting_approval` 升至人工仲裁；
  - `human` / `fail`：停泊等待人工决策，触发待确认通知。
- **`script`（脚本门禁）**：继承交互式 `PATH` 在 Worktree 中执行校验命令，退出码 `0` 自动推进，非 `0` 按返工设置打回对应上游节点附带截断错误摘要，超限停泊人工。
- **`approval`（人工关口）**：直接进入 `waiting_approval` 并支持「批准继续 / 补充重跑 / 退回上游」。

### 3. 双向桥接与进度事实事件
- **会话 → SOP（提升为工作流）**：自由对话或单 Agent 执行顶部菜单「转为工作流」可一键创建或关联本地 Issue 并带上当前摘要启动 `workflow_runs`。
- **节点 ↔ 真实 Session**：工作区右栏小队成员小卡片可直接打开对应节点 Session 进行实操或继续对话，TUI 与结构化双模式完整可用。
- 向内部总线广播标准化领域事件（节点启动、节点完成、需人工介入、流程完成），供任务 08 实时渲染和任务 09 异步 Outbox 回写消费。

### 不做项（边界）
- 本任务 MVP 先聚焦线性顺序 + `skipped` + `approval` + 单次/可配 `rejectTo` 返工，**不做**复杂条件表达式分支或跨节点并行屏障（子工作流/子 Issue 留待任务 10）。
- 本任务**不做**小队协作的流式评论折叠界面与 `↳ 插话` UI（留待任务 08）。

---

## 原型对照

以 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) 以下交互为准：
- 启动小队工作流后步骤条节点状态流转、`approval` 停泊、批准推进与「退回上游」弹窗选择严格祖先并附原因；
- 自由对话/单 Agent 「转为工作流」弹窗；右侧「小队成员」卡片展示每个阶段开始时间、耗时与一键在中间 Tab 打开会话。

---

## 下游衔接

- **交付给任务 08**：实时的节点步骤事件流（thinking/tool/output 原始结构化流）、Run 阶段完成/门禁暂停信号及成员独立 Session 跳转 ID。
- **交付给任务 09**：标准化的领域进度事件（解耦 Tracker，仅表达本地节点/Run 阶段事实），供 Outbox 订阅写回远端。

---

## 验收标准

- [ ] 启动工作流后在 SQLite 冻结快照；修改原模板或小队不影响在途 Run；应用重启后 `waiting_approval` / `interactive` 等待态完好恢复。
- [ ] 四类原语端到端跑通：`submit_gate_result(pass / rework / human)` 与脚本非 0 退出码均按预期流转或单次返工，返工超上限后准确升级至人工确认并联动左栏角标与扫光。
- [ ] 「自由对话/单 Agent 转为工作流」与「点击小队成员在 Tab 打开真实 Session」双向桥打通。
- [ ] Rust 引擎单元测试、重启恢复测试与全量前后端门禁全部通过。

---

## 计划校准

（待开工校准；已同步任务 04 `#17` 实际落盘的 `0076` 六张配置表、`WorkflowNodeConfig` 四原语与 `get_workflow_execution_snapshot` 冻结快照契约，任务 05 `#18` 交付的 `SmartLaunchPayload`、`resolveWorkflowTransitionLaunch` 替换点与 `planning` 启动放行，以及任务 06 `#19` 交付的 `externalWaitingConfirmSessionIds`、`ExecutionDisplayMeta`、`SingleWindowSessionsPaneProps` 门禁/工作流回调与 `member:${number}` 保活 Tab 契约，见「上游承接」。注意前端 500 行近阈值热点文件：`src/features/agents/composer/use-agent-composer.ts`（494）、`src/features/agents/composer/agent-model-picker.tsx`（492）、`src/features/agents/single-window/use-single-window-draft.ts`（488）、`src/features/agents/single-window/single-window-sessions-pane.tsx`（487）、`src/app/single-window/use-single-window-workbench.ts`（482）、`src/features/agents/session-workspace/session-workspace-tabs.tsx`（481）、`src/app/single-window/single-window-sidebar.tsx`（477），开工涉及这些宿主时先抽离独立工作流编排 hook 再接入）

## 完成记录

（尚未开始）
