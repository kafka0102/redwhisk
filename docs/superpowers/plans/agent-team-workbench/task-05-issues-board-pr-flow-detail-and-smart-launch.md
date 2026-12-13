# 任务 05：Issues 双模式看板、全宽 PR 详情流、精简详情与智能启动弹窗

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成 |
| GitHub Issue | [#18](https://github.com/kafka0102/redwhisk/issues/18) |
| 前置依赖 | [任务 01（`#14`）](./task-01-global-all-issue-bugfix-and-7-stage-model.md)、[任务 04（`#17`）](./task-04-global-teams-workflows-and-multi-link-labels.md) |
| 直接后续 | [任务 06（`#19`）](./task-06-execution-workbench-tabs-rail-and-unified-composer.md)、[任务 07（`#20`）](./task-07-deterministic-workflow-engine-mvp-and-bridges.md)、[任务 09（`#22`）](./task-09-unified-issue-links-tracker-port-and-outbox-sync.md) |
| 总计划 | [README](./README.md) |

---

## 目标

1. 将 Issues 主视图升级为与全局 7 阶段同步的 **看板 / 列表双模式**（去掉来源筛选条、列头角色文案与「需介入」冗余信息，右上角设置 PR 图标入口与同步状态刷新）。
2. 将 PR 入口改造为 **全宽 PR 列表 → 点击跳转独立 PR 详情页**，全站返回按钮统一只显示「返回」。
3. 精简 Issue 详情页（无内嵌 Team 聊天室、评论与动态每条左侧带人/Agent/系统头像、顶栏仅留纯状态名常驻下拉含「已取消」、全页仅右侧卡片保留唯一启动/前往执行页入口、关联远端收进右侧卡片）。
4. 重构 **「启动执行」弹窗**（小队工作流与单 Agent 双模式：小队默认折叠分阶段智能体与模型覆写、单 Agent 恢复可选技能，且均按 Issue 所打标签多关联的工作流/技能顺序优先排前并默认命中首项）。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入代码与前序任务完成记录为唯一基准。
- **承接任务 01（`#14`）**：
  - 全局看板阶段裁剪配置契约已由 `get_issue_board_stage_settings`、`update_issue_board_stage_settings` 与事件 `issue-board-stage-settings-changed`（DTO 定义于 `src-tauri/src/types/issue_board_stage.rs`）落地，偏好键为 `enable_planning_stage` / `enable_blocked_stage` / `enable_cancelled_stage`（默认全 `true`）。
  - 前端跨 feature 共享层已落于 `src/shared/issues/issue-stages.ts`（导出 `ISSUE_STAGES`、`ISSUE_STAGE_ORDER`、`ISSUE_STAGE_RANK`、`DEFAULT_ISSUE_BOARD_STAGE_SETTINGS`、`getEnabledStages`、`getIssueStageLabel`、`isTerminalIssueStatus`）、`src/shared/issues/issue-board-stage-commands.ts`（`getIssueBoardStageSettings`、`updateIssueBoardStageSettings`、`ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT`）与 `src/shared/issues/use-issue-board-stage-settings.ts`（`useIssueBoardStageSettings`）；配套 4–7 列横向自适应样式已落在 `src/shared/styles/issues-board.css` 与 `src/shared/styles/global-responsive.css`，状态流转校验/确认辅助位于 `src/features/issues/issue-detail/issue-status-transition-helpers.ts`（`isIssueStatusOptionDisabled`、`confirmIssueStatusTransition`），新建可选初始阶段组件为 `src/features/issues/issue-detail/issue-initial-stage-field.tsx`（`IssueInitialStageField`）。
  - `All` 看板远端可见性修复与跨项目同步工具栏已由 `src/app/single-window/single-window-global-issues-board.tsx`（`SingleWindowGlobalIssuesCreateButton`、`SingleWindowGlobalIssuesBoard`）、`src/features/issues/use-all-projects-issue-sync.ts`（`useAllProjectsIssueSync`）及 `src/app/single-window/single-window-issues-view.tsx`（`SingleWindowIssuesView`）交付；T05 改造双模式看板/列表、全宽 PR 列表→详情与精简 Issue 详情时，直接复用上述共享 `getEnabledStages`、`useIssueBoardStageSettings`、`useAllProjectsIssueSync` 与 7 态受控流转语义（含 `blocked` 保留 `stopped` Session 可续接、`cancelled` 只读终态与隐藏列表过滤规则），避免在 feature 内重复造轮子。
- **承接任务 03（`#16`）**：
  - `StartAgentSessionInput`（`src-tauri/src/types/agent_session.rs` ↔ `src/features/issues/issue-commands.ts`）与 `StartStandaloneAgentSessionInput`（`src-tauri/src/types/agent_session_standalone.rs` ↔ `src/shared/commands/standalone-agent-session-commands.ts`）已新增可选 `skillIds?: number[]`，启动 `WorkspaceMode::Worktree` 会话时自动执行指针式优先物化并写入 `skill_delivery_receipts`。
  - `list_agent_profile_models`（`ListAgentProfileModelsInput`）已支持 `projectId?: number | null`（`None + Global` 放行、`None + Project` 拒绝为 `profileScopeMismatch`），前端共享命令位于 `src/shared/commands/studio-agent-commands.ts`（`discoverLocalAgentClis`、`getAgentProfileDeleteImpact`）、`src/shared/commands/agent-profile-commands.ts`（`listAgentProfiles` 等）与 `src/shared/agent-skills/managed-skill-commands.ts`（`listSavedAgentSkills`、`SavedAgentSkillRecord` 含 `sourceKind` 与 `summary`）。
  - **T04/T03 审查交接关注点**：① `resume_tui_agent_session` 与 `relaunch_tui` 暂未对称重建技能注入（及结构化续接/重拉 `start_provider_session` 失败暂未清理新建控制目录）；② 结构化兜底会话 `running` 期间触发完成流程时 `read_git_snapshot` 暂未携带 `core.excludesFile`。
- **承接任务 04（`#17`）**：
  - **纯全局数据层与内置播种（`src-tauri/migrations/0076_agent_teams_workflows_and_multi_link_labels.sql`）**：已落盘 `agent_teams`、`team_members`、`team_member_skills`、`workflow_definitions`、`label_workflows`、`label_skills` 6 张表及 `projects.default_workflow_id INTEGER REFERENCES workflow_definitions(id) ON DELETE SET NULL`；空库首次升级默认播种「默认研发小队」（含 4 名成员）与 3 套内置工作流（「标准研发交付」[默认]、「Bug 快速修复」、「单步直出」，节点 `maxReworks = 1` 且仅含 `interactive` / `agent` / `script` / `approval` 四类原语），另提供 4 套新建模板（`fullstack` / `bugfix` / `single` / `blank`）。
  - **小队、工作流与多关联标签后端命令与共享 TS Wrapper**：
    - 小队命令入口位于 `src-tauri/src/features/agent_team/commands.rs`，前端 wrapper 位于 `src/shared/commands/agent-team-commands.ts`（`listAgentTeams`、`getAgentTeam` 等，DTO `AgentTeamRecord`、`TeamMemberRecord`）。
    - 工作流命令入口位于 `src-tauri/src/features/workflow/commands.rs`，前端 wrapper 位于 `src/shared/commands/workflow-commands.ts`（`listWorkflowDefinitions`、`listWorkflowTemplates`、`getWorkflowDefinition`、`getWorkflowExecutionSnapshot` 等，DTO `WorkflowDefinitionRecord`、`WorkflowNodeConfig`）。
    - 标签命令 `list_project_labels`（`src/shared/commands/label-commands.ts` 的 `listProjectLabels`）已忽略 `scope`/`projectId` 统一返回全部全局标签；`ProjectLabelRecord`（`src-tauri/src/types/project_label.rs`）与 `IssueLabelRecord`（`src-tauri/src/types/issue.rs` ↔ `src/features/issues/issue-commands.ts`）均返回必选有序数组 `workflowIds: number[]` 与 `skillIds: number[]`，并保留兼容派生字段 `workflowSkill: string | null`。
  - **下游衔接必做提醒**：
    - ① **`issue-run-dialog` 过渡改造**：当前 `src/features/issues/issue-run/issue-run-dialog.tsx` 仍消费 `workflowSkill` 匹配单技能；T05 重构启动弹窗时须改为消费 Issue 标签的有序 `workflowIds` 与 `skillIds`（按多关联排序优先排前并默认命中首项），不再依赖单技能 `workflowSkill` 作为唯一来源。
    - ② **`projects.default_workflow_id` 项目设置 UI**：`0076` 已预置数据库列及删除工作流自动置空逻辑，但 `ProjectSummary` 与项目设置界面尚未暴露该选择器；T05 须同步补齐项目默认工作流读写入口，启动弹窗在 Issue 标签未命中工作流时优先回退项目默认工作流（仍为空时回退全局 `isDefault` 工作流）。
    - ③ **废弃全局/项目覆盖符号清理完毕**：原 `ScopeFilterBar`（`src/shared/layout/scope-filter-bar.tsx`）与 `isGlobalLabelOverridden` 已移除，`src/features/issues/use-issue-label-catalog.ts` 已收口为单次 `listProjectLabels()` 全局读取。
- 遵循 [远程 Issue 与 PR 工作台设计](../../specs/2026-10-31-remote-issue-and-pr-workbench-design.md) 与 [统一来源设计 §七](../../specs/2026-12-11-unified-issue-source-and-progress-sync-design.md) 关于单人本地工作台的精简边界。

---

## 范围与设计要求

### 1. Issues 看板 / 列表双模式与全宽 PR 列表详情流
- 顶部栏保留：标题与数量、同步状态指示 + 刷新按钮、标题/编号检索框、**看板/列表**双模式切换、`+ 新建 Issue`、最右侧 **PR 图标按钮**（带未合并角标）。
- 移除「看全部 / 本地 / GitHub」无用来源筛选、列头「人工 / AI Agent」文案以及卡片「需介入」标签；看板固定渲染全局已启用的 4～7 列，支持跨列拖拽改状态。
- PR 视图改为先展示全宽列表（含编号、标题、项目、分支 `branch → base`、Checks、状态与摘要），点击任一行跳转到完整 PR 详情页，详情页左上角点击「返回」回 PR 列表，PR 列表点击「返回」回 Issues。

### 2. Issue 详情页去冗余与评论头像
- 顶栏左侧：纯「返回」按钮 + 来源标记 + 编号 + 标题 + 当前状态徽标；顶栏右侧：**只保留常驻的状态切换下拉框**（直接列状态纯名称如 `待规划`、`待办`、`进行中`、`待验收`、`已阻塞`、`已完成`、`已取消`，不带「移至：」前缀；移除独立红色「取消」和顶栏「推送/关联」与重复启动按钮）。
- 左主体：正文卡片 + 「评论与动态」卡片——每条评论左侧渲染对应**头像**（用户首字母、小队成员/智能体标识、工作流引擎/系统图标），正文支持 Markdown；底部保留评论输入框。
- 右侧边栏：「执行状态」卡片提供唯一主动作按钮（`待办`/`待规划` 时为「启动执行」，已有执行记录时为「前往执行页处理 →」）；「项目与关联」卡片右上角收口 `+ 关联远端` 入口（弹窗逻辑在任务 09 接通真实远端，本任务保留入口与现有本地关联/只读刷新）；关联 PR 卡片支持跳转对应 PR 详情。

### 3. 智能精简「启动执行」弹窗
- 双模式切换：`小队工作流` | `单 Agent`。
- **小队工作流模式**：首屏展示 `工作流` 与 `执行小队` 两列 + 紧凑节点预览条；「工作流」列表把 Issue 标签关联的工作流排在最前并标记 `标签推荐`，默认命中首个匹配工作流（无标签命中则走项目默认）；「高级配置 · 分阶段智能体与模型」默认折叠，点击展开后按需覆盖单步智能体或模型并支持恢复默认。
- **单 Agent 模式**：展示 `智能体`、`模型` 与 **`执行技能（可选）`** 下拉；技能列表同样按 Issue 标签关联顺序优先排前（标 `标签推荐`）并默认选中首个匹配技能（无命中则不预选），下方附 1 行选中技能摘要。

### 不做项（边界）
- 本任务「启动小队工作流」在任务 07 完成确定性引擎之前可先复用单次执行入口或过渡占位（但单 Agent 选技能直接接通现有单会话启动链）；多关联持久化 `issue_links` 与 Outbox 在任务 09 落地。

---

## 原型对照

以 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) 以下页面为准：
- **看板 / 列表**、**PR 列表 → PR 详情页**；
- **Issue 详情页**（顶栏精简 + 评论头像 + 右侧唯一执行按钮）；
- **「启动执行」弹窗**（小队高级配置折叠 + 单 Agent 技能与标签推荐排序）。

---

## 下游衔接

- **交付给任务 06**：从 Issue 看板/详情「前往执行页」跳转直达目标执行记录的导航协议与选中态清除逻辑。
- **交付给任务 07**：标准化启动执行载荷 `{ mode, workflowId, teamId, overrides }` / `{ mode, agentId, model, skillId }`。
- **交付给任务 09**：Issue 详情评论时间轴头像容器（供远程评论、本地进度卡共用）及「项目与关联」卡片中的关联入口挂点。

---

## 验收标准

- [x] 看板/列表双模式、PR 全宽列表→详情流与全站纯「返回」按钮均与原型一致，无废弃筛选芯片或列头角色文案。
- [x] Issue 详情顶栏只留常驻纯状态下拉（不含「移至：」，含「已取消」且无重复启动/取消按钮）；评论与动态每条均有清晰左置头像。
- [x] 启动弹窗支持单 Agent 选择技能与默认折叠小队分步覆写；带标签 Issue 启动时按关联顺序排前并默认命中首个工作流/技能，单测全覆盖。
- [x] 全量前端与 Rust 门禁（含浏览器测试如涉及导航/交互）全部通过。

---

## 计划校准

1. **无关联会话 `backlog` / `planning` Issue 保留编辑页路径（`IssueEditablePage`）与只读详情分离**：
   - 原计划：Issue 详情顶栏仅保留常驻纯状态下拉与更多菜单，全页仅在右侧边栏「执行状态」保留唯一启动按钮。
   - 实际调整：通过 `isDirectEditableBacklog`（`src/features/issues/issue-detail/issue-detail-mode.ts`）识别无关联会话的 `backlog` / `planning`（含 `local` 与 `remote`）Issue，保持直进编辑页 `IssueEditablePage`（`src/features/issues/issue-detail/issue-editable-page.tsx`，无右侧边栏），仍保留编辑态运行按钮；已有会话或非直接编辑态则进入只读详情页 `IssueReadOnlyPage`（`src/features/issues/issue-detail/issue-read-only-page.tsx`），顶栏仅留常驻纯状态下拉 `IssueStatusMenu` + `IssueMoreMenu`，全页唯一执行主按钮（`▶ 启动执行` 或 `前往执行页处理 →`）与 `+ 关联远端` 均收口至常驻右侧边栏 `IssueDetailSideCards`。
   - 原因与下游影响：保留 `backlog` / `planning` 新建后直接改稿并启动的连贯体验，同时不破坏只读详情页与原型布局；任务 06 与任务 09 承接只读详情页时间轴与右侧「项目与关联」挂点即可。
2. **小队工作流模式的 T07 前过渡启动解析（`resolveWorkflowTransitionLaunch`）**：
   - 原计划：弹窗提交「小队工作流」在任务 07 确定性工作流引擎落地前可先占位或复用单次执行入口。
   - 实际调整：在 `src/features/issues/issue-run/smart-launch-model.ts` 正式落地 `WorkflowNodeOverride`、`WorkflowLaunchPayload`、`DirectLaunchPayload`、`SmartLaunchPayload` 与 `resolveWorkflowTransitionLaunch`，并在 `src/features/issues/issue-run/issue-run-submit.ts`（`submitIssueRunLaunch`）中取工作流首个启用 AI 节点（优先 `overrides[nodeId]`，否则回退小队成员或已启用智能体），组装工作流上下文提示词并调用 `startAgentSession`（透传 `model` 与 `skillIds`）启动真实会话及跳转执行页；同步放行后端 `validate_issue_session_launch_policy`（`src-tauri/src/features/agent_session/multi_session_launch.rs`）对 `IssueStatus::Planning` 的单/多会话启动。
   - 原因与下游影响：T05 即可端到端跑通小队选择、分阶段覆写与带技能启动并跳转执行页；任务 07 落地确定性工作流引擎时只需替换 `submitIssueRunLaunch` 中的 `resolveWorkflowTransitionLaunch` 过渡分支。
3. **双模式启动弹窗子模块拆分、Allowlist 收敛与浏览器布局溢出修复**：
   - 原计划：在 `src/features/issues/issue-run/issue-run-dialog.tsx` 内改造双模式与标签推荐排序。
   - 实际调整：拆出 `launch-workflow-panel.tsx`、`launch-direct-panel.tsx`、`use-issue-run-dialog-state.ts`、`use-launch-profile-models-cache.ts`、`issue-run-context-loader.ts`、`issue-run-submit.ts` 与 `issues-activity-run-slot.tsx`，使 `issue-run-dialog.tsx` 降至 379 行并清除 `scripts/frontend-file-size-allowlist.txt` 中的对应条目，同时从 `scripts/frontend-feature-boundary-allowlist.txt` 移除 `-> ../../settings/settings-commands` 条目；但出于兼容既定会话资格与重开启动链，仍保留 `-> ../../agents/agent-launch-eligibility` 与 `-> ../../agents/agent-session-commands` 两条既有跨边界豁免。在 Ticket 06 真实浏览器布局实测中修复 `.issue-dialog__status-popup` 右对齐（`right: 0; left: auto;`）、`SelectTrigger`（`src/components/ui/select.tsx`）收缩链与技能摘要 Badge 长文本截断溢出。
   - 原因与下游影响：消除 `issue-run-dialog.tsx` 体积超限与部分跨边界历史债务，将剩余 `-> ../../agents/agent-launch-eligibility` 与 `-> ../../agents/agent-session-commands` 两条既有跨边界豁免记为后续迁移至 `src/shared/` 的遗留差异；确保窄视口与 `.activity-keep-alive-host[hidden]` 跨宿主 Portal 场景无遮挡或横向溢出。

## 完成记录

### 分票交付与 Commit 清单（分支 `issue-513-redwhisk`，基线 `494bf099`）

1. **Ticket 01（Commit `c6172746797cd927f364e810b734c1b8a1f8dad3`）**：放行 `planning` 启动并新增用户评论命令与默认工作流设置
   - 后端放行 `IssueStatus::Planning` 启动：`src-tauri/src/features/agent_session/multi_session_launch.rs`（`validate_issue_session_launch_policy` 单会话放行 `Planning | Backlog`，多会话放行 `Planning | Backlog | Running | Review`）及 `planning_launch_tests.rs` 等；
   - 新增本地评论命令：`src-tauri/src/types/issue.rs` 新增 `AddIssueCommentInput`，`src-tauri/src/features/issue/service.rs` 新增 `add_user_issue_comment` / `add_issue_comment_in_data_dir`，`src-tauri/src/features/issue/comment_commands.rs` 暴露 `add_issue_comment`（于 `src-tauri/src/lib.rs` 注册），成功后广播 `issue-timeline-changed`（`IssueTimelineChangedEvent`）与 `project-list-changed`（`reason = "issue_activity"`）；前端 `src/features/issues/issue-timeline-commands.ts` 导出 `AddIssueCommentInput` 与 `addIssueComment`；
   - 补齐项目默认工作流读写：`src-tauri/src/types/project.rs`（`ProjectSummary`、`ProjectListItem` 新增 `default_workflow_id`，`UpdateProjectSettingsInput` 新增三态 `default_workflow_id` 校验 `workflowNotFound`）及 `src-tauri/src/db/project_repository.rs`、`src-tauri/src/features/project/service.rs`；前端 `ProjectRecord` / `ProjectSummary`、`src/features/project/project-details-form.tsx`（`ProjectDetailsForm` `afterWorktreeLocation` 插槽）与 `src/features/settings/settings-general-panel.tsx`（`GeneralSettingsPanel`）接入选择器；同步 `docs/architecture-design/tauri-contract.md` 与 `src/shared/commands/__parity__/rust-dto-signatures.json`。
2. **Ticket 02（Commit `8e3b8e07d9386c2670d8c62faa24018e712d61f1`）**：收敛全站纯「返回」按钮并改造全宽 PR 列表详情流
   - 新增 `src/shared/layout/back-button.tsx`（`BackButton`，`ChevronLeft` + 纯「返回」/「Back」），统一收敛 Issue 详情、PR 列表、PR 详情、Studio 小队/工作流详情、All 态代码/变更返回项目列表、Subagent 返回主会话（保留向导「上一步」）；
   - 修改 `src/features/issues/issue-board-header.tsx`、`src/features/issues/issues-activity-board.tsx`、`src/app/single-window/single-window-issues-view.tsx`、`src/features/issues/change-request-list.tsx` 与 `src/features/issues/change-request-detail-header.tsx`，移除 `Issues | Pull requests` 双 Tab，改由顶栏最右侧 PR 图标按钮进入全宽 `ChangeRequestList` → 独立 `ChangeRequestDetailPage`。
3. **Ticket 03（Commit `15965020b7242774d7cb9490009f13b8c80dd730`）**：统一 Issues 双模式看板列表顶栏并清理来源筛选与需介入标记
   - 统一单项目与 `All` 态顶栏排布（同步+刷新 → 标题/`#number`/`externalNumber` 检索 → 看板/列表切换 → `+ 新建 Issue` → PR 图标），新增 `src/app/single-window/use-global-issues-board-data.ts` 补齐 `All` 态列表模式与 `开放中` / `已关闭` 分桶（遵循 `isTerminalIssueStatus` 与 `enableCancelledStage`），卡片/列表仅无会话 `backlog` 显示快捷 `▶ 启动`；
   - 删除废弃 `src/features/issues/issue-source-filter.tsx` 及看板卡片 `.issue-card__attention` 标记并清理相关 i18n 键与 allowlist 条目。
4. **Ticket 04（Commit `562b742019cc5b32c5f998c09061e4c9efb11a69`）**：精简 Issue 详情顶栏并重构右侧执行卡片与评论区头像
   - 精简 `IssueReadOnlyPage`（`src/features/issues/issue-detail/issue-read-only-page.tsx`）顶栏，右侧仅留常驻纯状态下拉 `IssueStatusMenu`（`src/features/issues/issue-detail/issue-status-menu.tsx`）+ `IssueMoreMenu`；
   - 重构 `IssueDetailSideCards`（`src/features/issues/issue-detail/issue-detail-side-cards.tsx`）对所有只读 Issue 常驻：「执行状态」提供全页唯一启动/跳转按钮（`IssueReadonlySessionPanel` 底部「前往执行页处理 →」调用 `onOpenLinkedSession`），「项目与关联」右上角收口 `+ 关联远端` 入口与内部 Portal 弹窗，「关联 PR」支持跳转 PR 详情；
   - 拆出 `src/features/issues/issue-detail/issue-timeline-avatar.tsx`（`IssueTimelineAvatar`，区分 `system` / `agent` / `user` 3 类 `24×24` 头像）与 `src/features/issues/issue-detail/issue-comment-composer.tsx`（`IssueCommentComposer`，接入 `addIssueComment`、`Cmd/Ctrl+Enter` 快捷提交与空态提示），`IssueReadOnlyPage` 与 `IssueTimeline` 均带 `key` 与异步代际保护。
5. **Ticket 05（Commit `2c24ba087324e3205bd01c27a53cd958ce8c0146`）**：重构双模式智能启动执行弹窗并接入标签推荐排序
   - 新增 `src/features/issues/issue-run/smart-launch-model.ts`（导出 `WorkflowNodeOverride`、`WorkflowLaunchPayload`、`DirectLaunchPayload`、`SmartLaunchPayload`、`rankWorkflowsByLabels`、`rankSkillsByLabels`、`resolveInitialWorkflowId`、`resolveInitialSkillId`、`resolveWorkflowTransitionLaunch`）；
   - 拆分 `launch-workflow-panel.tsx`、`launch-direct-panel.tsx`、`use-issue-run-dialog-state.ts`、`use-launch-profile-models-cache.ts`、`issue-run-context-loader.ts`、`issue-run-submit.ts` 与 `issues-activity-run-slot.tsx`，`src/features/issues/issue-run/issue-run-dialog.tsx` 降至 379 行并清除 `scripts/frontend-file-size-allowlist.txt` 对应条目、从 `scripts/frontend-feature-boundary-allowlist.txt` 移除 `-> ../../settings/settings-commands` 条目（出于兼容既定会话资格与重开启动链，仍保留 `-> ../../agents/agent-launch-eligibility` 与 `-> ../../agents/agent-session-commands` 两条既有跨边界豁免）；单 Agent 与过渡小队模式均支持透传 `skillIds` 至 `startAgentSession` 写入 `skill_delivery_receipts`。
6. **Ticket 06（Commit `dc78f517d3f5acdb6ccded9fcfa1f10994714a08`）**：补充 T05 工作台与启动弹窗真实浏览器布局验证并修复溢出现象
   - 新增 `src/features/issues/issues-t05-workbench.browser.test.tsx`、`src/features/issues/issues-t05-detail.browser.test.tsx` 与 `src/features/issues/issues-t05-launch-dialog.browser.test.tsx`；
   - 修复 `.issue-dialog__status-popup`（`src/shared/styles/issue-detail.css`）右对齐越界、`SelectTrigger`（`src/components/ui/select.tsx`）与 `run-model-select.tsx` / `launch-workflow-panel.tsx` / `launch-direct-panel.tsx` 长文本截断溢出。
7. **Ticket 07（纯文档校准与下游交接）**：
   - 核实 Ticket 01–06 真实提交与符号边界，同步更新本任务文档、`docs/superpowers/plans/agent-team-workbench/README.md` 及下游 `task-06` / `task-07` / `task-09` 计划文档，核对 `docs/architecture-design/tauri-contract.md` 契约一致，运行 `node scripts/check-doc-links.mjs` 通过。

### 与原型对照

对照 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) 四大区块核验结果如下：

- **已落地实现**：
  1. **Issues 看板 / 列表双模式与顶栏收敛**：单项目与 `All` 态统一收口为「标题与数量 + 同步状态与刷新 + 检索框 + 看板/列表切换 + `+ 新建 Issue` + 最右侧 PR 图标」，移除来源筛选、列头角色文案与「需介入」标记，看板同步 4–7 阶段全局配置并补齐 `All` 态列表视图。
  2. **全宽 PR 列表 → 详情流与全站纯「返回」**：移除 `Issues | Pull requests` 双 Tab，经顶栏 PR 图标进入全宽 `ChangeRequestList` 并跳转独立 `ChangeRequestDetailPage`；全站详情与子视图返回按钮统一收敛为 `BackButton`（纯「返回」/「Back」）。
  3. **精简 Issue 只读详情、3 类头像、右侧唯一按钮与本地评论**：`IssueReadOnlyPage` 顶栏仅保留常驻纯状态下拉 `IssueStatusMenu`（含「已取消」，无「移至：」）与 `IssueMoreMenu`；`IssueTimelineAvatar` 区分 `system` / `agent` / `user` 3 类 `24×24` 头像；右侧 `IssueDetailSideCards` 对齐「执行状态」唯一启动/跳转按钮、「项目与关联」收口 `+ 关联远端` 及「关联 PR」跳转；`IssueCommentComposer` 接入 `addIssueComment` 支持本地评论提交。
  4. **双模式智能启动弹窗与标签推荐排序**：支持 `小队工作流`（默认折叠分步智能体与模型覆写）与 `单 Agent`（恢复可选技能与选中摘要）切换，并通过 `rankWorkflowsByLabels` / `rankSkillsByLabels` 按 Issue 标签关联顺序优先排前并默认命中首项（无命中时工作流回退项目默认或全局默认）。
- **实际架构差异（已登记校准）**：
  1. **编辑态保留顶栏运行入口**：无关联会话的 `backlog` / `planning` Issue 仍走 `IssueEditablePage`（无右侧边栏），保留编辑态顶栏运行按钮；其余状态或已关联会话进入 `IssueReadOnlyPage` 对齐原型布局。
  2. **「小队工作流」T07 前过渡执行**：在任务 07 确定性工作流引擎落地前，由 `resolveWorkflowTransitionLaunch` 解析首个启用 AI 节点并走单会话启动链，待任务 07 替换为完整多节点编排引擎。
  3. **`+ 关联远端` 先落地 Portal 说明挂点**：右侧卡片已收口 `+ 关联远端` 入口并弹出项目/托管设置说明弹窗，真实多关联 `issue_links` 绑定与 Outbox 同步留待任务 09 接通。
