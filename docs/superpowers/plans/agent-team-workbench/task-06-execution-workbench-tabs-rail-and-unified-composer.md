# 任务 06：「执行」工作区重构、对齐卡片、多 Tab、右固定工具栏与统一输入框

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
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

- [ ] 执行卡片第 1 行无项目点且三色图标+右置时间，第 3 行左对齐真实 Agent 图标+阶段/Worktree+右置 `#ID`，银白色扫光柔顺且可随点击消退。
- [ ] `All 项目` 点 `+` 弹出选项目下拉、具体项目直接新建对话。
- [ ] 右侧 38px 工具栏与抽屉、中间多 Tab 开合关闭、点击成员/Subagent 小卡片新开实时 Tab 均完整可用并有前端集成/交互测试。
- [ ] 全场景统一 Composer 保留 `+` 附件、切模型、带信号柱阶梯图标推理等级、用量环及运行中停止/发送，原有 Composer 测试全绿且补齐新图标等级覆盖。
- [ ] 全量前端与 Rust 门禁全部通过。

---

## 计划校准

（待开工校准；已同步任务 05 `#18` 实际交付的 `openLinkedSession` / `handleRunStarted` → `onOpenAgentsActivity(sessionId)` → `workbench.openSessionById(sessionId)` 跳转链、`submitIssueRunLaunch` `skillIds` 透传回执与共享 `BackButton`，见「上游承接」）

## 完成记录

（尚未开始）
