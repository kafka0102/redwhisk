# 任务 2：单窗口主壳、左侧边栏、Draft 流程与 Agent/Model 联合下拉

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成 |
| 依赖 | [任务 1](./task-01-window-mode-and-unified-settings.md) |
| 直接后续 | [任务 3](./task-03-session-topbar-and-subagent-tabs.md)、[任务 4](./task-04-global-issues-prs-and-workspace.md) |
| 最近更新 | 2026-12-05 |
| 总计划 | [README](./README.md) |

---

## 目标

1. 落地**方案 A 单窗口工作台主壳**，并将 `window_mode` 未配置时的默认值正式切为 `'single'`（保留 `'multi'` 经统一设置页切换并重启生效）。
2. 实现左侧边栏完整交互：顶部低调 `All ▾` 项目下拉 + 右侧 `+` 下方项目选择下拉（搜索框在列表下方）+ `运行中 / Review / 已完成` 三态 Tab + 跨项目 Session 列表 + 底部 4 个平级入口（`Issues / PRs / 工作区 / 设置`）。
3. 实现**未运行的新建 Session（Draft）不出现在左侧列表**的流程，发送首条消息启动运行后再入列。
4. 将 Session 底部 Composer 的 Agent/模型选择升级为**对标 T3 Code 的双栏联合下拉选择器**（一期：Draft 态全放开选任意 Agent + Model；已有会话放开同 Agent 切模型）。

---

## 当前基线

> 开工前务必核对任务 1 的「完成记录」「计划校准」以及本节最新更新内容。

- **任务 1 已落地基线（已验证并提交：`91c1cc17`、`53d90560`、`a171c3b8`）**：
  - **SQLite 与后端命令**：
    - 迁移 [`src-tauri/migrations/0070_app_preferences.sql`](../../../../src-tauri/migrations/0070_app_preferences.sql) 与仓储 [`src-tauri/src/db/app_preferences_repository.rs`](../../../../src-tauri/src/db/app_preferences_repository.rs)（`app_preferences` 表，`window_mode` 键）。
    - DTO [`src-tauri/src/types/window_mode.rs`](../../../../src-tauri/src/types/window_mode.rs)（`WindowMode`、`WindowModeState`、`SetWindowModeInput`）与命令 [`src-tauri/src/features/settings/window_mode_commands.rs`](../../../../src-tauri/src/features/settings/window_mode_commands.rs)（`get_window_mode`、`set_window_mode`、`restart_app`、`read_saved_window_mode_for_startup`）。
    - **任务 2 默认值切为 `'single'` 的精确改动点**：
      1. `src-tauri/src/features/settings/window_mode_commands.rs`：`get_window_mode_in_data_dir` 与 `read_saved_window_mode_for_startup` 中未配置记录的 `.unwrap_or(WindowMode::Multi)` 切为 `WindowMode::Single`；
      2. `src-tauri/src/app_state.rs`：`AppState::new` 默认 `running_window_mode` 与 `setup` 回退保持对齐；
      3. `src/shared/commands/app-commands.ts`：`getInitialWindowMode()` 缺省回退由 `"multi"` 切为 `"single"`；
      4. `src/shared/window-mode/use-window-mode.ts`：`DEFAULT_WINDOW_MODE_CONTEXT` 按需对齐。
    - 后端单窗口运行态保护（`open_project` 切项目不杀其他项目运行态、`WindowEvent::Destroyed` 仅 `"main"` 销毁清理全部运行态、`open_monitored_agent_session` 直指 `"main"` 窗口）及多窗口项目保存越权校验（`projectWindowScopeMismatch`）均已到位。
  - **前端窗口模式状态与命令**：
    - 命令与镜像 [`src/shared/commands/app-commands.ts`](../../../../src/shared/commands/app-commands.ts)：导出 `WindowMode`、`WindowModeState`、`SetWindowModeInput`、`WINDOW_MODE_STORAGE_KEY`（`"redwhisk.window-mode"`）、`getWindowMode`、`setWindowMode`、`restartApp`、`getInitialWindowMode`、`writeWindowModeMirror`。
    - 共享 Context [`src/shared/window-mode/window-mode-context.tsx`](../../../../src/shared/window-mode/window-mode-context.tsx) 与 [`src/shared/window-mode/use-window-mode.ts`](../../../../src/shared/window-mode/use-window-mode.ts)：`WindowModeProvider` 已挂载在 [`src/app/app.tsx`](../../../../src/app/app.tsx) 顶层（位于 `<I18nProvider>` 内、`ProjectApp` 外）；`useWindowMode()` 返回 `{ runningWindowMode, savedWindowMode, hasPendingRestart, isSaving, errorMessage, selectWindowMode, undoWindowMode, restartApplication }`。任务 2 可直接在 `App` 顶层读取 `runningWindowMode` 分流 `SingleWindowWorkbenchApp` / `LegacyProjectApp`。
  - **统一设置页与共享组件**：
    - 入口组件 [`src/features/settings/unified-settings-activity.tsx`](../../../../src/features/settings/unified-settings-activity.tsx)，类型见 [`src/features/settings/unified-settings-types.ts`](../../../../src/features/settings/unified-settings-types.ts)：
      ```ts
      interface UnifiedSettingsActivityProps {
        activeSection?: UnifiedSettingsSection; // 默认 "general"
        onSectionChange?: (section: UnifiedSettingsSection) => void;
        activeProject?: ProjectSummary | null;  // 默认 null，完整支持无项目空态
        projects?: ProjectSummary[];            // 单窗口模式用于项目组顶部下拉切换
        onProjectUpdated?: (project: ProjectSummary) => void;
        runningWindowMode?: WindowMode;         // 缺省自动读取 useWindowMode().runningWindowMode
      }
      ```
    - 旧 `global-settings-activity.tsx` 与 `project-settings-activity.tsx` 已删除；多窗口 `AppShell` 已收敛为底部单一 `Bolt` 设置入口并支持 `hasPendingRestart` 圆点提示；项目色点纯函数已下沉至 [`src/shared/project/project-icon-color.ts`](../../../../src/shared/project/project-icon-color.ts) 供跨 feature 复用。
    - 任务 1 确认 `ProjectHome` 保持多窗口原有流程不加设置入口，单窗口无项目启动直接进入工作台并点击左下角 `Bolt` 打开 `UnifiedSettingsActivity`（无项目空态已就绪，任务 2 无顺延遗留项）。
- 现有入口与会话源码：
  - [`src/app/app.tsx`](../../../../src/app/app.tsx)（`ProjectApp`、项目列表加载、URL `?projectId=`）
  - [`src/features/agents/agents-activity.tsx`](../../../../src/features/agents/agents-activity.tsx)（单项目会话列表、LRU 缓存池 `MAX_CACHED_SESSION_VIEWS = 5`）
  - [`src/features/agents/session-list/agents-session-list.tsx`](../../../../src/features/agents/session-list/agents-session-list.tsx)
  - [`src/features/agents/composer/composer-controls.tsx`](../../../../src/features/agents/composer/composer-controls.tsx)
  - [`src/shared/agent-models/agent-model-combobox.tsx`](../../../../src/shared/agent-models/agent-model-combobox.tsx)（既有 `ModelCatalog`、OpenCode `costTier` 筛选、强制刷新、手动输入）
  - [`src-tauri/src/features/agent_session/commands.rs`](../../../../src-tauri/src/features/agent_session/commands.rs)（`list_agent_sessions`、独立会话创建与首条消息启动）
  - [`src-tauri/src/features/agent_session/session_monitor_commands.rs`](../../../../src-tauri/src/features/agent_session/session_monitor_commands.rs)（参考跨项目聚合查询实现）

---

## 本任务范围

### 1. 跨项目 Session 列表后端接口与默认单窗口模式激活

- 将 `window_mode` 默认值正式设为 `'single'`（老用户已显式存过 `'multi'` 的保持不变）。
- 扩展/新增跨项目 Session 列表命令（支持 `projectId?: number | null`，传 `null` 返回所有未移除项目的 Session 聚合列表，每条附带 `projectId`、`projectName`、`projectColor`、`issueStatus`、`sessionStatus`、`agentType`、`model`、`title`、最新更新时间），与现有单项目查询共用同一底层投影逻辑；同步更新 Rust/TS DTO 与 [`tauri-contract.md`](../../../architecture-design/tauri-contract.md)。
- 单窗口模式下，收到 `open-agent-session`（如从 Session Monitor 浮窗或通知点击跳转）时，主窗口直接切到 `sessions` 视图、按状态切到对应三态 Tab 并选中目标 Session。

### 2. 单窗口主壳（`SingleWindowWorkbenchApp`）与左侧边栏

在 [`src/app/app.tsx`](../../../../src/app/app.tsx) 顶层按启动期 `runningWindowMode` 分流：`'multi'` 走既有 `LegacyProjectApp`，`'single'` 走新建 `SingleWindowWorkbenchApp`。

左侧边栏（默认宽度 `260px`，支持拖拽调宽）严格对齐原型：

- **顶部项目选择器（`All ▾`）**：
  - 默认展示 `All`，视觉呈低调按钮态（无厚重下拉边框，Hover 显 `--color-surface-muted`）；
  - 点击展开 Popover 下拉菜单：上方为 `All` + 全部未移除项目（带项目色点）+ 「添加项目…」，底部为项目搜索框；
  - 选中单个项目后同步更新 `anchoredProjectId`（供工作区与设置页默认锚定）。
- **右侧 `+` 新建 Session 图标**：
  - 若当前选中单个项目：直接在中区打开该项目的本地 Draft 新建视图；
  - 若当前选中 `All`：**不弹居中模态框**，直接在 `+` 正下方展开轻量 Popover 下拉菜单：**上方从上往下直接展示项目列表，项目列表最下方提供关键词搜索框**（输入即过滤，支持上下键与回车选择），选定后中区打开该项目的本地 Draft 视图。
- **三态状态 Tab（替代「运行中 / 已归档」折叠分组）**：
  - 项目选择器正下方放置三态分段 Tab：**`运行中` · `Review` · `已完成`**（配状态微点 `--color-lane-{running,review,completed}-marker` 与当前过滤范围内的数量）；
  - 状态映射规则清晰一致：
    - 关联 Issue 的 Session：跟随 Issue 状态（`running` → 运行中、`review` → Review、`completed` → 已完成）；
    - 独立 Session（`issue_id IS NULL`）：活跃/运行/等待归入 `运行中`，已结束/归档归入 `已完成`（如支持独立 Session 标记完成则同步归位，保持与现有状态机一致）。
  - `All` 态下每条 Session 展示极简项目色点与项目短名；选中单个项目时隐藏冗余项目名。
- **底部 4 个纯图标主入口（对齐 T3 Code）**：
  - `Issues`、`PRs`、`工作区`、`设置` 在最底部**同一行等距排列为 4 个纯图标按钮**，无文字、无数量角标（左侧不显示 Issue/PR 数量），仅用 `title`/`aria-label` 提供名称，选中态为底色高亮；`工作区` 的锚定项目名只放在悬停提示里：
    - `设置` 图标必须沿用 `app-shell.tsx` 现有项目设置的 lucide `Bolt`（六边形+圆心），禁止使用太阳/齿轮形图标；
    - 点击 `设置` 直接渲染任务 1 完成的 `UnifiedSettingsActivity`（存在待重启窗口模式变更时仅在设置图标右上角显示一个小圆点）；
    - 点击 `Issues` / `PRs` / `工作区` 切入对应主区视图（任务 2 阶段可先挂载现有单项目组件配合当前锚定项目作为可运行过渡，完整全局 Issues、独立 PRs 拆出与工作区三合一由**任务 4** 深化）。

### 3. 本地 Draft 流程（未运行前绝不入左侧列表）

- 新建 Session 未发送首条消息前仅作为前端内存态 `draftSession`（含 `projectId`、`agentProfileId`、`model`、`worktreeMode: "worktree" | "current"`、`baseBranch`），**绝不插入左侧 Session 列表，也不提前写入 SQLite `agent_sessions`**。
- Draft 态中区顶栏仅展示目标项目徽标 + 工作目录模式切换（`Worktree` / `当前分支`），不展示空右侧抽屉。
- 用户在底部 Composer 输入并发送首条消息时，调用后端创建并启动独立 Session、发送首条消息，成功后清除 `draftSession`、将新 Session 插入左侧「运行中」顶部并切入标准 Session 视图。
- 若未发消息即点击左侧已有 Session，平滑切走且不污染左侧列表。

### 4. Composer 双栏「Agent + 模型」联合下拉选择器（一期）

- 复刻 T3 Code `ProviderModelPicker` 交互体验，融合现有 `AgentProfile` 选择与 [`AgentModelCombobox`](../../../../src/shared/agent-models/agent-model-combobox.tsx)：
  - 触发器位于 Composer 左下角：`[ 图标 Agent名称 · modelId ▾ ]`；
  - 向上弹出双栏 Popover：
    - **左栏**：按全应用「智能体显示顺序」列出全部已启用的 Agent Profile；
    - **右栏**：模型搜索框 + OpenCode 等 `costTier` 筛选（全部/免费/收费）+ 刷新目录按钮 + 模型 ID 原文列表（严格遵守 `ADR-0042` 展示模型 ID 原文）+ 支持手动输入自定义模型 ID；
  - **一期行为边界**：
    - Draft 草稿态：自由同时选择任意已启用 Agent Profile 与任意 Model；
    - 已有会话态：允许在当前 Agent 下切换模型（复用既有会话内切模型能力）；其余不同 Agent Profile 显示为不可跨切态并 Tooltip 说明原因（跨 Provider Handoff 属后续独立计划，不在本 5 任务范围内）。

---

## 原型外既有功能保真清单（必须 100% 保留）

1. **多窗口旧版完全不受破坏**：`window_mode === "multi"` 时仍完整运行既有 `LegacyProjectApp` + 统一设置页。
2. **添加/打开项目流程**：项目下拉中的「添加项目…」必须复用既有 `CreateProjectDialog`（含仓库路径校验、Worktree 位置/初始化命令、Issue 来源模式）。
3. **独立 Session 全部既有能力**：列表中标题内联改名与锁定（`title_source = 'user'`）、删除确认框（默认勾选清理托管 Worktree + running turn 拒绝删除保护）、Session 输入草稿按 Session 隔离保留。
4. **消息流与 Composer 既有能力**：Turn 插入（Codex/Antigravity/Grok）与排队追问（Claude/OpenCode/DeepSeek）、权限审批卡片（`PermissionCard`）、附件上传与粘贴、消息流与 TUI 返回滚动位置记忆、LRU 实例保活池（running 会话免疫淘汰，切 Session 不卸载 xterm 或重放消息流）。
5. **模型目录规则（`CONTEXT.md`「模型目录」）**：5 家 Agent 探测、120s TTL 缓存、`forceRefresh`、内置回退目录与 `wireModel`/原文 ID 展示规则不得破坏。

---

## 非目标

- 不在本任务重构 Session 顶部单行工作区控制栏或实现 Subagent 中区开 Tab（留给任务 3）。
- 不在本任务实现跨项目全局 Issues/PRs 聚合查询与工作区三合一完整改造（留给任务 4）。
- 不在本任务实现已有会话的跨 Provider（Codex ↔ Claude）Handoff 切换。

---

## 原型对照

主原型：[2026-12-05-single-window-workbench.prototype.html](../../specs/2026-12-05-single-window-workbench.prototype.html)

| 原型位置 | 核对要点 |
| --- | --- |
| 左上角 `All ▾` 按钮与下拉 | 低调无厚重边框、Hover 显底色、下拉包含 `All` + 项目列表 + 底部搜索框 |
| 右上角 `+` 下拉与 Draft 流程 | `All` 态在 `+` 正下方弹出（列表在上、搜索框在下）；选中项目进入 Draft 时左侧列表**不出现**占位项；发消息后立刻入列「运行中」顶部 |
| 三态 Tab + 底部 4 项 | `运行中 / Review / 已完成` 带状态点与计数；底部 `Issues / PRs / 工作区 / 设置` 为同一行 4 个纯图标按钮，无文字与数量 |
| Composer 左下角联合下拉 | 向上弹出双栏 Popover（左 Agent / 右模型搜索与列表），选用后触发器实时更新 |

---

## 验收标准

1. Rust 测试覆盖跨项目 Session 列表查询（`projectId = None` 排除已移除项目、`projectId = Some(id)` 行为不变）、`window_mode` 默认 `'single'`。
2. 前端测试覆盖：`All` / 单项目切换过滤、`+` 下方下拉搜索选项目、Draft 未发送不出现在左侧列表且发送后入列、三态 Tab 过滤、双栏 `Agent + Model` 联合下拉在 Draft 与已有会话态的行为。
3. 跑通 `bash scripts/check-rust-gates.sh`、`bash scripts/check-frontend-gates.sh`、`node scripts/check-doc-links.mjs`。

---

## 完成前必做的核对与校准清单

1. 对照本任务文档逐条检查差异，填写下方 `## 完成记录` 与 `## 计划校准`。
2. 同步更新 [任务 3 文档](./task-03-session-topbar-and-subagent-tabs.md) 与 [任务 4 文档](./task-04-global-issues-prs-and-workspace.md) 的 `## 当前基线`（写入实际的单窗口 Shell 组件路径、跨项目 Session 状态管理方式、锚定项目上下文 `anchoredProjectId` 传递方式及任何遗留项）。
3. 更新 [README.md](./README.md) 状态表：任务 2 标为 `已完成`，任务 3 标为 `可开始`。
4. 跑 `node scripts/check-doc-links.mjs` 与 `git status --short`。

---

## 计划校准

> 按 `README.md` §5 记录与原计划存在调整的 4 项事实与决策。

1. **跨项目 `list_agent_sessions` 与 `projectColor` 归属**
   - **原计划**：扩展或新增跨项目 Session 列表命令，返回字段包含 `projectId`、`projectName`、`projectColor` 等。
   - **实际情况**：直接扩展既有 `list_agent_sessions` 接受 `project_id: Option<i64>`（`Some(id)` 行为不变，`None` 聚合全部未移除项目并按 `list_inserted_at DESC, session_id DESC` 全局排序），仅补充 `AgentSessionListItem.project_name` / `projectName`（不新起独立命令）；项目色点在前端统一复用 [`src/shared/project/project-icon-color.ts`](../../../../src/shared/project/project-icon-color.ts) 的 `getProjectIconColor` 计算，不在 SQLite 与 Rust DTO 中冗余存色或传色。
   - **原因**：既有多项目与单项目投影逻辑同源，前端已有确定性项目色点函数且任务 1 已将其下沉至共享层；复用同一命令与纯函数可避免 DTO 与持久化冗余。
   - **决策**：采用扩展 `list_agent_sessions(project_id: Option<i64>)` + `projectName` 字段 + 前端 `getProjectIconColor` 计算方案，并同步更新 [`tauri-contract.md`](../../../architecture-design/tauri-contract.md) 与 DTO parity 快照。
2. **Draft 态选中 TUI Profile 发送首条消息**
   - **原计划**：Draft 态发送首条消息时调用后端创建并启动独立 Session、发送首条消息。
   - **实际情况**：经与用户确认，扩展 `StartStandaloneAgentSessionInput.initial_prompt`（[`src-tauri/src/types/agent_session_standalone.rs`](../../../../src-tauri/src/types/agent_session_standalone.rs)），在 [`src-tauri/src/features/agent_session/standalone_launch.rs`](../../../../src-tauri/src/features/agent_session/standalone_launch.rs) 复用 `plan_tui_initial_prompt` 与 `SessionTitleSource::Prompt`，使 JSON/TUI 双模式在 Draft 态发首条消息均可直接启动并生成标题；`initial_prompt` 为 `None` 或空白时完全保持既有零 prompt 启动行为。
   - **原因**：默认单窗口 Draft 流程下用户可能选择 TUI 模式 Profile 并直接键入首条任务，若只支持 JSON 模式会导致 TUI 体验割裂。
   - **决策**：统一扩展 `initial_prompt` 并补齐 `standalone_tui_prompt_tests.rs` 全量回归覆盖。
3. **双栏 `Agent + Model` 联合下拉作用域**
   - **原计划**：将 Session 底部 Composer 的 Agent/模型选择升级为双栏联合下拉选择器（一期 Draft 态全放开、已有会话态仅放开同 Agent 切模型）。
   - **实际情况**：经与用户确认，直接在 [`AgentComposer`](../../../../src/features/agents/composer/agent-composer.tsx) / [`ComposerControls`](../../../../src/features/agents/composer/composer-controls.tsx) 统一升级为 [`AgentModelPicker`](../../../../src/features/agents/composer/agent-model-picker.tsx)，单窗口与多窗口共用一套交互：Draft 态放开左栏任意已启用 Agent Profile 与右栏模型选择；已有会话态放开当前 Agent 下搜索、OpenCode `costTier` 筛选、目录刷新与自定义模型 ID 输入切换，其余 Agent 置灰并附 Tooltip 说明跨 Agent Handoff 规划中。
   - **原因**：避免单/多窗口维护两套 Composer 模型选择器，保证双轨模式体验与模型目录规则一致。
   - **决策**：在 `AgentComposer` 统一落地双栏联合选择器，单/多窗口共用；已有会话跨 Agent Handoff 维持非目标，留待后续独立计划。
4. **模块边界、单文件行数与跨 feature 棘轮**
   - **原计划**：未细化单窗口新增源码的跨模块分层与测试文件拆分方式。
   - **实际情况**：
     - Rust 侧将跨项目列表逻辑与单测拆为 [`src-tauri/src/features/agent_session/cross_project_list.rs`](../../../../src-tauri/src/features/agent_session/cross_project_list.rs)、[`cross_project_list_tests.rs`](../../../../src-tauri/src/features/agent_session/cross_project_list_tests.rs) 与 [`standalone_tui_prompt_tests.rs`](../../../../src-tauri/src/features/agent_session/standalone_tui_prompt_tests.rs)，守住 `service.rs` 7095 行白名单上限（当前 7057 行）；
     - 前端会话层落于 `src/features/agents/single-window/`（`single-window-session-grouping.ts`、`use-single-window-draft.ts`、`single-window-draft-view.tsx`、`use-single-window-session-actions.tsx`、`single-window-sessions-pane.tsx`），并通过回调 `onOpenIssue` 与 render prop `renderCompletionPrompts` 由上层壳注入 `IssueCompletionPrompts`，保持 0 新增跨 feature 依赖；
     - 单窗口主壳、左侧边栏与过渡视图落于 `src/app/single-window/`（`single-window-workbench-app.tsx`、`use-single-window-workbench.ts`、`single-window-sidebar.tsx`、`single-window-sidebar-popovers.tsx`、`single-window-transitional-views.tsx`、`single-window-types.ts`、`single-window-workbench.css`）。
   - **原因**：严格满足 `AGENTS.md` §5 后端单文件大小棘轮、前端 500 行上限与跨 feature 边界门禁。
   - **决策**：采用 `src/app/single-window/`（壳编排）+ `src/features/agents/single-window/`（会话宿主与 Draft）+ Rust 独立子模块分层，作为任务 3、4 的直接基线。

## 完成记录

```text
日期：2026-12-05
状态：已完成
提交：
  - 0e91b2e1ba0585e3cc1059e6c35b8cd2eeaa6723（feat: 切换默认单窗口模式并扩展跨项目会话查询与独立 TUI 首条指令）
  - 60b0df45461ea70f480f4cebe3fce40e1a9698ea（feat: 新增 Composer 双栏 Agent 与模型联合下拉选择器）
  - bd88e39ca69fb75fdea12a39b1be9e00f1442667（feat: 新增单窗口三态分组、本地 Draft 流程与跨项目会话宿主）
  - 39637f3c68946f3963341a464829c9dd063694f6（feat: 新增单窗口工作台主壳、左侧边栏与顶层模式分流）
  - 后续紧跟本轮双向文档校准 docs 提交
实际改动：
  - 后端：window_mode 未配置默认值在 window_mode_commands.rs 与 app_state.rs 切为 WindowMode::Single；list_agent_sessions 扩展支持 project_id: Option<i64> 并在 cross_project_list.rs 实现跨项目聚合排序与运行态清理；AgentSessionListItem 补充 project_name；StartStandaloneAgentSessionInput 扩展 initial_prompt 并在 standalone_launch.rs 复用 plan_tui_initial_prompt 与 SessionTitleSource::Prompt；同步更新 tauri-contract.md 与 rust-dto-signatures.json；补齐 cross_project_list_tests.rs 与 standalone_tui_prompt_tests.rs。
  - 前端（默认模式与 Composer）：app-commands.ts 与 use-window-mode.ts 缺省回退切为 "single"；新增 src/features/agents/composer/{agent-model-picker.tsx,agent-model-picker-types.ts,agent-model-picker.test.tsx}，升级 use-agent-models.ts、composer-controls.tsx、agent-composer.tsx 与 src/shared/styles/composer.css 实现双栏 Agent+Model 联合下拉（单/多窗口共用）。
  - 前端（跨项目会话宿主与 Draft）：新增 src/features/agents/single-window/{single-window-session-grouping.ts,use-single-window-draft.ts,single-window-draft-view.tsx,single-window-draft.css,use-single-window-session-actions.tsx,single-window-sessions-pane.tsx} 及全套单测；扩展 SessionWorkspaceEntry.projectId?、useSessionWorkspaceCache.resolveProjectIdForSession?、useSessionToolTabs 与 useAgentSessionCompletionFlow/Resolution 按 Session 自身 projectId 路由。
  - 前端（单窗口主壳与边栏）：新增 src/app/single-window/{single-window-workbench-app.tsx,use-single-window-workbench.ts,single-window-sidebar.tsx,single-window-sidebar-popovers.tsx,single-window-transitional-views.tsx,single-window-types.ts,single-window-workbench.css} 及单测；src/app/app.tsx 顶层经 WindowModeRouter 按 runningWindowMode 分流 SingleWindowWorkbenchApp / ProjectApp（原计划称作 LegacyProjectApp）；补齐双语 i18n 文案。
验证命令与结果：
  - bash scripts/check-rust-gates.sh --from b016e7d6：通过（12/12 项，含 rustfmt、file-size、compile、command-failure-tests、command-dto、dto-parity）
  - cd src-tauri && env -u REDWHISK_SESSION_ID -u REDWHISK_AGENT_KIND -u REDWHISK_HOOK_SOCKET -u REDWHISK_HOOK_TOKEN cargo test --offline --lib -- --test-threads=4：通过（1928 passed, 0 failed, 1 ignored）
  - bash scripts/check-frontend-gates.sh --with-build：通过（format、lint 含跨 feature 边界 107 存量 0 新增、typecheck、file-size 无违规、test-case-deletions、全量 pnpm test 247 test files / 2901 tests passed、Vite pnpm build 通过）
  - node scripts/check-doc-links.mjs：通过（161 个文件，0 断链）
原型场景对照：
  - 左上角 All ▾ 按钮与下拉：低调无厚重边框、Hover 显底色，下拉含 All + 项目列表（带项目色点）+ 「添加项目…」+ 底部搜索框，对齐原型。
  - 右上角 + 下拉与 Draft 流程：All 态在 + 正下方展开 Popover（项目列表在上、搜索框在下，支持方向键/回车）；选中项目进入 Draft 时左侧列表不出现占位项，发首条消息创建启动后即刻入列「运行中」顶部，未发消息切走不污染左栏，对齐原型。
  - 三态 Tab + 底部 4 图标：运行中 / Review / 已完成三态 Tab 带状态色点与数量；底部 Issues / PRs / 工作区 / 设置同排 4 个纯图标按钮（无文字与数量，设置沿用 Bolt 图标并支持待重启小圆点），对齐原型。
  - Composer 左下角联合下拉：向上弹出双栏 Popover（左栏已启用 Agent Profile，右栏模型搜索、costTier 筛选、刷新目录、原文 ID 列表与自定义模型输入），Draft 全放开、已有会话同 Agent 切模型且其他 Agent 置灰并附 Tooltip，对齐原型。
与原计划的差异：
  - 详见上方「计划校准」4 条（复用 list_agent_sessions + 前端算色点；扩展独立 TUI initial_prompt；双栏选择器在 AgentComposer 单/多窗口统一升级；Rust 与前端按边界/行数棘轮拆分）。
对后续任务的影响：
  - 任务 3：需基于 src/app/single-window/ 主壳与 src/features/agents/single-window/SingleWindowSessionsPane 推进单行顶栏与 Subagent 中区 Tab；注意 agent-model-picker.tsx 现为 500 行（触及单文件上限），若任务 3 改动需先拆分；旧 outputSource 下拉位于 composer-controls.tsx / agent-composer.tsx。
  - 任务 4：过渡视图已独立落于 src/app/single-window/single-window-transitional-views.tsx，useSingleWindowWorkbench 内部维护 anchoredProjectId / draftSession，对外返回并向子视图透传派生后的 anchoredProject: ProjectSummary | null / draftProject 以及 projectScope / activeView / openSettingsSection，并落实冷启动未选项目不调用 ensureProjectTerminals 的前置约束；后端 cross_project_list.rs 可作为 list_issues / list_change_requests 跨项目查询参考。
已同步更新的后续文档：
  - docs/superpowers/plans/single-window-workbench/README.md（任务 2 → 已完成，任务 3 → 可开始，更新顶部状态与阶段核对）
  - docs/superpowers/plans/single-window-workbench/task-03-session-topbar-and-subagent-tabs.md（状态 → 可开始，更新当前基线）
  - docs/superpowers/plans/single-window-workbench/task-04-global-issues-prs-and-workspace.md（更新当前基线）
  - docs/architecture-design/tauri-contract.md（已随 0e91b2e1 同步更新）
未完成项及承接任务：
  - 无任务 2 遗留项；Session 单行顶栏与 Subagent 独立 Tab 由任务 3 承接，全局 Issues / 独立 PRs / 工作区三合一深化由任务 4 承接，已有会话跨 Agent Handoff 留待后续独立计划。
```
