# 任务 06：「执行」工作区重构、对齐卡片、多 Tab、右固定工具栏与统一输入框

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成 |
| GitHub Issue | [#19](https://github.com/kafka0102/redwhisk/issues/19) |
| 前置依赖 | [任务 02（`#15`）](./task-02-loosen-issue-session-1to1-and-worktree-refcount.md)、[任务 03（`#16`）](./task-03-studio-nav-global-agents-and-dual-track-skills.md)、[任务 05（`#18`）](./task-05-issues-board-pr-flow-detail-and-smart-launch.md) |
| 直接后续 | [任务 07（`#20`）](./task-07-deterministic-workflow-engine-mvp-and-bridges.md)、[任务 08（`#21`）](./task-08-team-collab-streaming-steer-and-auto-fold.md) |
| 总计划 | [README](./README.md) |

---

## 目标

将原「会话」工作区升级为正式的 **「执行」** 工作区（统一收纳小队任务、单 Agent 任务与自由对话三种执行形态）：落地左导航角标与银白色低调扫光提醒、T3 Code 双折叠左栏与 3 行左对齐卡片、中间精简标题栏 + 统一拆分按钮 + 多 Tab 栏、右侧固定 38px 窄工具栏与按需抽屉，以及全场景共用的 **统一 Composer 组件**（复刻并升级现有一切输入能力）。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入代码与前序任务完成记录为唯一基准。
- **承接任务 02（`#15`）**：
  - 单 Issue 多会话只读查询命令 `list_issue_agent_sessions` 已在 `src-tauri/src/features/agent_session/issue_sessions_commands.rs` 注册并在前端 `src/features/agents/agent-session-commands.ts` 提供 `listIssueAgentSessions`（入参 `ListIssueAgentSessionsInput { projectId, issueId, includeClosed?, includeDeleted? }`，出参 `ListIssueAgentSessionsResponse { sessions, sharedWorktree }`）。
  - `AgentSessionListItem`（`src-tauri/src/types/agent_session.rs` ↔ `src/features/agents/agent-session-commands.ts`）已新增 `sessionKind`（`"single_execution" | "standalone" | "workflow_node" | "subagent"`）、`parentSessionId`、`workflowRunNodeId`；`IssueSharedWorktreeInfo`（`src-tauri/src/types/agent_session_multi.rs`）提供 `workspacePath`、`workspaceBranch`、`targetBranch`、`worktreeOwner`、`refCount`、`status`（`"active" | "released" | "cleaned"`）与按 `session_id ASC` 排列的 `activeSessionIds`。
  - 主会话兼容查询已统一为确定性排序（非 `subagent` > `subagent` → `running > stopped > crashed > closed` → `started_at DESC` → `id DESC`）；`delete_agent_session` 已放行 `standalone` / `subagent` / `workflow_node` / `closed` 与同 Issue 存在兄弟未删会话时的单条删除（仅独活 `SingleExecution` 且非 `closed` 时仍拦截为 `linkedSessionCannotDelete`），且在仍有其他活跃租约时跳过物理删盘、不波及兄弟会话与 Issue 状态。
- **承接任务 03（`#16`）**：
  - 纯全局智能体列表与 CLI 状态探测接口位于 `src/shared/commands/agent-profile-commands.ts`（`listAgentProfiles`）与 `src/shared/commands/studio-agent-commands.ts`（`discoverLocalAgentClis`）；`list_agent_profile_models`（`src/shared/commands/standalone-agent-session-commands.ts`）已支持可空 `projectId` 查询全局智能体运行时可用模型列表。
  - 品牌 SVG 图标、展示顺序、可见性与展示形式判断已下沉至 `src/shared/agents/`（`agent-visuals.ts`、`agent-profile-order.ts`、`agent-profile-visibility.ts`、`agent-display-mode.ts`）；单 Agent 启动与任务信息抽屉可通过 `listSessionSkillReceipts`（`src/shared/agent-skills/managed-skill-commands.ts`，查询 `skill_delivery_receipts` 返回 `SessionSkillReceiptsResponse`）核查本次会话实际物化与校验的技能回执。
- **承接任务 05（`#18`）**：
  - **执行页直达跳转协议**：看板/列表快捷启动与只读详情页 `IssueReadonlySessionPanel`（「前往执行页处理 →」）经 `useIssueRunDialog`（`src/features/issues/use-issue-run-dialog.ts`）的 `openLinkedSession`，以及 `IssueRunDialog` 提交成功后经 `handleRunStarted`，统一调用 `onOpenAgentsActivity(sessionId)`（`src/features/issues/issues-activity.tsx`）→ `SingleWindowIssuesView`（`src/app/single-window/single-window-issues-view.tsx`）→ `SingleWindowWorkbenchApp`（`src/app/single-window/single-window-workbench-app.tsx`）透传至 `workbench.openSessionById(sessionId)`（`src/app/single-window/use-single-window-session-lifecycle.ts`）定位并切入目标会话；
  - **技能透传与物化回执**：`submitIssueRunLaunch`（`src/features/issues/issue-run/issue-run-submit.ts`）在单 Agent 模式与小队工作流过渡模式启动 `startAgentSession` 时均已透传 `skillIds`（落盘 `skill_delivery_receipts`），T06 可在右侧「当前执行任务信息」抽屉中直接调用 `listSessionSkillReceipts` 展示实际物化与校验回执；
  - **全站纯「返回」**：共享 `BackButton`（`src/shared/layout/back-button.tsx`）已落地，`SessionSubagentTabView`（`src/features/agents/session-workspace/session-subagent-tab-view.tsx`）返回主会话按钮已统一收敛为纯「返回」。
- 忠实复用并扩展现有 [Composer 主组件](../../../../src/features/agents/composer/agent-composer.tsx) 与 [Composer 控制行](../../../../src/features/agents/composer/composer-controls.tsx) 全部既有能力，绝不丢失已有功能。

---

## 范围与设计要求

### 1. 待确认角标、银白扫光与 T3 Code 双折叠左栏
- 左侧 48px 主导航「执行」图标显示未处理的待确认任务数字角标（状态由「运行中」转为「需用户确认」时累加）；去掉项目栏右侧冗余的独立「待确认」按钮。
- 左侧执行列表顶行不展示冗余大标题，采用 T3 Code 上下双折叠面板：上半默认展开（`全部 / 待确认 / 运行中` + `+` 新建对话按钮），下半默认收起为底栏 `已完成`（点击展开并折叠上半，反向点击上半恢复）。
- **新建对话项目感知逻辑**：顶部已选具体项目时点 `+` 直接新建对话；处于 `All 项目` 时点 `+` 先弹出项目选择下拉，选定项目后再创建。
- 待处理卡片叠加低调**银白色**从左到右扫光动画（严格兼容 `prefers-reduced-motion`），点击选中或处理后角标减一并消除扫光。

### 2. 三行左对齐执行卡片
- 统一三行左侧 `15px` 图标垂直对齐，零多余左缩进：
  - **第 1 行**：去掉项目前彩色圆点，最左展示三色任务类型图标（小队/单 Agent/自由对话）+ 项目名；最右仅展示时间。
  - **第 2 行**：状态点 + 纯实际标题（不拼编号前缀）。
  - **第 3 行**：最左固定展示当前 **Agent 真实品牌矢量图标**；随后单 Agent/对话有 Worktree 时展示截断分支名，小队展示当前阶段与截断 Worktree 分支名（避免与右侧重合）；最右仅展示 `#ID`（不显示模型名）。

### 3. 中间多 Tab 工作区与右侧固定 38px 窄工具栏
- 标题行只保留纯实际标题 + 轻量标识（不展示模型名）+ 右侧统一拆分操作按钮（主动作与 `▾` 下拉，含查看 Issue / TUI 切换 / 标记完成 / 转为工作流入口）。
- 多 Tab 栏：小队模式首 Tab 为「小队协作」，单 Agent/对话首 Tab 为「主会话」；右侧支持可关闭的成员会话、Subagent、文件预览、Diff 对比、终端与预览浏览器 Tab，并支持 `+` 新建工具 Tab。
- 最右侧新增固定 `38px` 窄工具图标列：`当前执行任务信息`（单 Agent 带 `skillId` 时在此展示执行技能）、`代码目录`、`变更`、`小队成员或 Subagent`（带未完成角标，抽屉按运行中/已完成分层列出含开始时间与时长的小卡片，点击直接在中间打开对应实时交互 Tab）。

### 4. 全场景共用统一 Composer 组件
- 确保单 Agent 主会话、自由对话、小队协作 Tab 与 Subagent/成员 Tab 共用同一个底栏 Composer 组件：
  - 附件按钮图标升级为 **`+` 号**，完整保留多附件添加/删除/提交与 `@` 触发上下文菜单；
  - 保留 Agent + 模型分组切换及模型可用性只读回退；
  - **推理等级（Effort）枚举视觉升级**：`低 / 中 / 高 / 极高` 选项及触发器前均展示 **4 格渐进信号柱阶梯图标**；
  - 保留上下文窗口用量微环、运行中**停止**按钮与发送按钮（小队运行中支持上方插话提示条）。

### 不做项（边界）
- 本任务优先保证单 Agent、自由对话、Subagent 真实 Tab 与统一 Composer 在壳层内完整跑通；小队协作的确定性引擎调度与 Multica+LoopForge 融合流式重排分别在任务 07 与任务 08 落地。

---

## 原型对照

以 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) **执行** 页全部结构为准：
- 左导航角标 + 银白扫光 + 3 行左对齐卡片 + T3 Code 双折叠 + `All` 项目新建对话下拉；
- 中间标题行/拆分动作/多 Tab 栏 + 右侧 38px 窄栏与抽屉；
- 底部统一 `.rw-composer` 组件（`+` 号附件、带品牌图标切模型、带阶梯图标推理等级、用量环与停止/发送）。

---

## 下游衔接

- **交付给任务 07**：小队执行条目的真实运行中状态变更推送点（驱动角标与扫光）、右栏「小队成员」卡片数据源及「转为工作流 / 提升为工作流」动作接口。
- **交付给任务 08**：「小队协作」默认 Tab 槽位与统一 Composer 的 `steer / send` 回调及成员日志 `📄` 打开独立 Tab 方法。

---

## 验收标准

- [x] 执行卡片第 1 行无项目点且三色图标+右置时间，第 3 行左对齐真实 Agent 图标+阶段/Worktree+右置 `#ID`，银白色扫光柔顺且可随点击消退。
- [x] `All 项目` 点 `+` 弹出选项目下拉、具体项目直接新建对话。
- [x] 右侧 38px 工具栏与抽屉、中间多 Tab 开合关闭、点击成员/Subagent 小卡片新开实时 Tab 均完整可用并有前端集成/交互测试。
- [x] 全场景统一 Composer 保留 `+` 附件、切模型、带信号柱阶梯图标推理等级、用量环及运行中停止/发送，原有 Composer 测试全绿且补齐新图标等级覆盖。
- [x] 全量前端与 Rust 门禁全部通过。

---

## 计划校准

1. **待确认采用纯前端全局聚合 + `externalWaitingConfirmSessionIds` 挂点，不改 Rust DB Schema**：
   - 原计划：左导航「执行」角标在状态由运行中转为需用户确认时累加，左栏重构为双折叠与待确认筛选。
   - 实际调整：在 `src/features/agents/single-window/execution-attention.ts` 与 `src/app/single-window/use-execution-attention.ts` 实现纯前端待确认聚合（覆盖 `pendingPermissionSessionIds`、`session.attention === "requested"`、`session.issueStatus === "review"` 与外部工作流注入挂点 `externalWaitingConfirmSessionIds`），全局订阅 `AGENT_SESSION_STREAM_EVENT` 驱动角标及 `.exec-item--attention` 银白扫光，并在 `UseSingleWindowWorkbenchOptions`（`src/app/single-window/use-single-window-workbench.ts`）预留 `externalWaitingConfirmSessionIds` 可选参数（待任务 07 接入工作流运行态时由 `SingleWindowWorkbenchApp` 传入）。
   - 原因与下游影响：零侵入 SQLite Schema 与既有会话命令即可稳定聚合跨会话权限/等待状态；任务 07 只需把处于 `waiting_approval` / `interactive` 等待态的节点会话 ID 集合传入 `externalWaitingConfirmSessionIds` 即可联动角标与扫光。
2. **T07 落地前未传 `onPromoteToWorkflow` 时条件隐去空壳工作流按钮**：
   - 原计划：中区顶栏拆分菜单与右侧抽屉提供「转为工作流 / 升级为小队工作流」入口。
   - 实际调整：`buildSessionTopbarMenuItems`（`src/features/agents/session-pane/session-topbar-menu-model.ts`）、`SessionTopbarActions`（`src/features/agents/session-pane/session-topbar-actions.tsx`）、`SessionSidePanel`（`src/features/agents/session-side-panel/session-side-panel.tsx`）与 `SingleWindowSessionsPane`（`src/features/agents/single-window/single-window-sessions-pane.tsx`）均完整实现并单测覆盖 `canPromoteToWorkflow` / `onPromoteToWorkflow` 及 `onApproveTeamGate` / `onRerunTeamUpstream`，但未传入真实 `onPromoteToWorkflow` 回调时条件隐去对应按钮，避免渲染无效空壳操作。
   - 原因与下游影响：保证线上界面无不可用按钮；任务 07 传入 `onPromoteToWorkflow`、`onApproveTeamGate`、`onRerunTeamUpstream` 即可直接点亮对应菜单与抽屉按钮。
3. **无独立 `sessionId` 的内嵌 Subagent 投影 Tab 维持纯只读流**：
   - 原计划：全场景共用统一 Composer，成员与 Subagent Tab 可直接交互。
   - 实际调整：抽离 `UnifiedComposerShell`（`src/features/agents/composer/unified-composer-shell.tsx`）供 `AgentComposer`（`src/features/agents/composer/agent-composer.tsx`）、`SingleWindowDraftView`（`src/features/agents/single-window/single-window-draft-view.tsx`）、`member:${number}` 独立成员会话 Tab 与小队协作槽位共用；而无独立后端 `sessionId` 的内嵌 Subagent 投影 Tab（`src/features/agents/session-workspace/session-subagent-tab-view.tsx`）继续保持纯只读消息流，不渲染假输入框。
   - 原因与下游影响：只对拥有真实后端 `sessionId` 的会话提供实时发送与插话能力，避免无宿主进程下的交互误导；任务 08 落地真实小队成员会话时直接复用 `member:${number}` Tab 与 `steerTargetName` / `onCustomSubmit` 接口即可。

## 完成记录

### 分票交付与 Commit 清单（分支 `issue-516-redwhisk`，基线 `d77a10db`）

1. **Ticket 01（Commit `e89c7a1984df827ef2f462e8c07225f42d7c54df`）**：升级单窗口执行左栏双折叠与待确认角标
   - 新增 `src/features/agents/single-window/execution-attention.ts`（`ExecutionActiveFilter`、`ExecutionCategory`、`ExecutionPanelFocus`、`ExecutionAttentionContext`、`isSessionWaitingConfirmation`、`getExecutionSessionCategory`、`countExecutionSessions`、`filterExecutionSessions`、`reconcileAttentionSnapshot`、`countUnreadAttentionForScope`）与 `src/app/single-window/use-execution-attention.ts`（`useExecutionAttention`），全局订阅 `AGENT_SESSION_STREAM_EVENT`；
   - 更新 `src/features/agents/single-window/single-window-session-grouping.ts`、`src/app/single-window/single-window-activity-bar.tsx`（`SingleWindowActivityBar` 渲染 `executionAttentionCount` 角标）、`src/app/single-window/single-window-sidebar.tsx`（T3 Code 上下双折叠互斥面板 + `NewSessionTrigger` 项目感知 `+` 弹窗）、`src/app/single-window/use-single-window-workbench.ts`、`src/app/single-window/use-single-window-session-lifecycle.ts` 与 `src/app/single-window/single-window-workbench-app.tsx`。
2. **Ticket 02（Commit `08e09b89c6322446b74f9fe946e6369dae13593c`）**：重构三行左对齐执行卡片并支持待确认银白扫光
   - 新增 `src/features/agents/single-window/execution-card-model.ts`（`ExecutionKind`、`ExecutionDisplayMeta`、`ExecutionCardViewModel`、`resolveExecutionKind`、`resolveExecutionCardViewModel`）；
   - 更新 `src/app/single-window/single-window-sidebar-session-row.tsx`（`SingleWindowSidebarSessionRow` 三行 15px 图标左对齐、`team` / `agent` / `chat` 类型图标、`getAgentLogoSrc` / `getAgentAbbr` 回退与 `.exec-item--attention` 扫光）与 `src/app/single-window/single-window-workbench.css`（`@keyframes execShimmerSweep` 与 `@media (prefers-reduced-motion: reduce)`），删除冗余 `single-window-project-icon.tsx`。
3. **Ticket 03（Commit `c5836e84e4efc108d2ca7d5b3acd9d80214af3e1`）**：新增中区纯标题行、拆分动作菜单与多 Tab 成员槽位
   - 新增 `src/features/agents/session-pane/execution-titlebar.tsx`（`ExecutionTitlebar`，三色类型图标 + 纯标题 + 可选小队徽章 + 可点 `#ID` + 右侧拆分操作）；
   - 更新 `src/features/agents/session-pane/session-topbar-menu-model.ts`（`buildSessionTopbarMenuItems`）、`src/features/agents/session-pane/session-topbar-actions.tsx`（`SessionTopbarActions`）、`src/features/agents/session-workspace/session-workspace-types.ts`（`SessionWorkspaceMemberTabKind` / `makeMemberWorkspaceTab` / `isMemberWorkspaceTab` / `parseMemberTabSessionId`）、`src/features/agents/session-workspace/session-workspace-tabs.tsx`（`SessionWorkspaceTabs`、`SessionWorkspaceMemberTab`，支持 `executionKind`、`teamCollabContent`、`memberTabs`）、`src/features/agents/session-pane/session-workspace-pane.tsx`、`src/features/agents/session-pane/agents-session-pane.tsx` 与 `src/features/agents/single-window/single-window-sessions-pane.tsx`（`SingleWindowSessionsPane`）。
4. **Ticket 04（Commit `6d64b1e819cc9734b1258feb710c780285b25a71`）**：新增右侧 38px 工具栏、技能回执与成员分层抽屉
   - 新增 `src/features/agents/session-side-panel/execution-right-rail.tsx`（`ExecutionRightRail` 固定 38px 4 入口窄栏与角标）、`src/features/agents/session-side-panel/execution-right-dock.tsx`（`ExecutionRightDock` 组合分隔条、`SessionSidePanel` 与 `ExecutionRightRail`）与 `src/features/agents/session-side-panel/session-skill-receipts-section.tsx`（`SessionSkillReceiptsSection` 调用 `listSessionSkillReceipts`）；
   - 更新 `src/features/agents/session-side-panel/session-side-panel.tsx`（`variant="drawer"`）、`src/features/agents/session-side-panel/session-issue-panel.tsx`、`src/features/agents/session-side-panel/session-subagent-panel.tsx`（`TeamMemberCardStatus` / `TeamMemberCardItem` 与 `onOpenMemberTab` 分层小卡片）、`src/features/agents/single-window/single-window-sessions-pane.tsx`（传 `canRenderSidePanelToggle={false}` 并接入 `ExecutionRightDock`），删除临时 Dock 组件。
5. **Ticket 05（Commit `6bb6327171845122c7ea410bc2c5b95259556556`）**：抽离全场景统一 Composer 外壳并升级四格信号柱推理等级
   - 新增 `src/features/agents/composer/effort-level-meta.ts`（`EffortTone`、`EffortLevelMeta`、`getEffortLevelMeta`）、`src/features/agents/composer/effort-level-icon.tsx`（`EffortSignalIcon`）与 `src/features/agents/composer/unified-composer-shell.tsx`（`UnifiedComposerShell`）；
   - 更新 `src/features/agents/composer/composer-types.ts`（`AgentComposerProps` 新增 `steerTargetName` 与 `onCustomSubmit`）、`src/features/agents/composer/use-agent-composer.ts`、`src/features/agents/composer/composer-controls.tsx`（`Plus` 附件图标 + 4 格渐进信号柱推理等级 +「极高」文案）、`src/features/agents/composer/agent-composer.tsx` 与 `src/features/agents/single-window/single-window-draft-view.tsx`（`SingleWindowDraftView` 复用 `UnifiedComposerShell`）。
6. **Ticket 06（真实浏览器验证、计划文档与下游契约同步，收尾提交于当前工作区提交）**：
   - 新增 `src/app/single-window/single-window-execution-workbench.browser.test.tsx`，在真实 Chromium 常规（`1280x800`）与窄（`780x720`）视口下验证左导航角标与扫光消退、双折叠面板互斥切换、3 行左对齐卡片、`All` 项目 `+` 下拉进草稿、`.exec-titlebar` + 多 Tab + `38px` 右窄栏抽屉开合、统一 Composer `+` 与 4 格信号柱下拉，零横向溢出；
   - 同步校准本任务文档、`docs/superpowers/plans/agent-team-workbench/README.md` 及下游 `task-07` / `task-08` 文档「上游承接」，通过 `bash scripts/check-frontend-gates.sh --with-browser`、`bash scripts/check-frontend-file-size.sh` 与 `node scripts/check-doc-links.mjs`（本票仅改前端与文档，未改 Rust 代码）。

### 与原型对照

对照 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) **执行** 页核验结果如下：

- **已落地实现**：
  1. 左导航「执行」未读角标与 `.exec-item--attention` 银白左→右扫光（含 `prefers-reduced-motion` 降级）及点击消退；
  2. T3 Code 上下双折叠互斥左栏（`全部 / 待确认 / 运行中` + `已完成` 底栏）、`All` 项目感知 `+` 下拉与 3 行 15px 垂直对齐执行卡片；
  3. 中区 `.exec-titlebar` 纯标题行 + 拆分动作菜单 + 多 Tab 栏（含「小队协作」/「主会话」首 Tab 与 `member:${number}` / `subagent:${string}` / 文件 / Diff / 终端 / 浏览器 Tab）；
  4. 最右侧固定 `38px` `ExecutionRightRail` 与按需抽屉（含 `listSessionSkillReceipts` 技能回执与小队成员/Subagent 分层卡点击直开 Tab）；
  5. 全场景共用 `UnifiedComposerShell`（`+` 号附件、Agent+模型切换与只读回退、4 格渐进信号柱推理等级、`steerTargetName` 插话提示条与 `onCustomSubmit`）。
- **实际架构差异（已登记校准）**：
  1. 待确认聚合采用纯前端多源聚合 + `externalWaitingConfirmSessionIds` 注入挂点，不改 Rust DB；
  2. T07 确定性引擎就位前未传 `onPromoteToWorkflow` 时条件隐去空壳工作流按钮；
  3. 无独立 `sessionId` 的内嵌 Subagent 投影 Tab（`SessionSubagentTabView`）维持纯只读流。
